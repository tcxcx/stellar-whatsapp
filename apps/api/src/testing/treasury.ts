import {
  type ApprovalStatus,
  DEMO_USER_ID,
  DEMO_WORKSPACE_ID,
  type HarnessStore,
  type UpsertTreasuryPolicyInput,
} from '@stellar-whatsapp/db';
import { createSqliteHarnessStore } from '@stellar-whatsapp/db/sqlite';
import { HARNESS_SIGNATURE_HEADER, signHmacPayload } from '@stellar-whatsapp/harness';
import { bytesToBase64Url } from '@stellar-whatsapp/wallet-core';
import { buildTreasuryHmacMessage } from '../treasury';
import type { TreasuryRunEnv } from '../treasury-run';
import { openCctp, treasuryKeys } from './cctp';
import { serviceClient } from './service-client';

export const HMAC_SECRET = 'treasury-test-hmac-secret-0123456789';
export const AUTH_SECRET = 'treasury-test-bearer-secret-9876543210';
export const APPROVAL_ORIGIN = 'https://approve.pasillo.app';
export const ownerWallet = {
  stellar: 'GAAH4OT36RRCCAGKARGPN2HLHT2NOBVFHO4GUHA6CF7UKQ4MMV24WQ4N',
  evm: '0x2222222222222222222222222222222222222222',
  phone: '593980668984',
} as const;

export async function createPasskeyFixture() {
  const keyPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ]);
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', keyPair.publicKey));
  return {
    credentialId: 'cred_treasury_op_1',
    publicKeySpkiBase64Url: bytesToBase64Url(spki),
    rpId: new URL(APPROVAL_ORIGIN).hostname,
    origin: APPROVAL_ORIGIN,
    privateKey: keyPair.privateKey,
  };
}

export type PasskeyFixture = Awaited<ReturnType<typeof createPasskeyFixture>>;

export async function signWebAuthnIntent(input: {
  readonly fixture: PasskeyFixture;
  readonly intentHash: string;
  readonly signCount: number;
}) {
  const challenge = bytesToBase64Url(new TextEncoder().encode(input.intentHash));
  const clientDataBytes = new TextEncoder().encode(
    JSON.stringify({ type: 'webauthn.get', challenge, origin: input.fixture.origin })
  );
  const rpHash = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input.fixture.rpId))
  );
  const authData = new Uint8Array(37);
  authData.set(rpHash, 0);
  authData[32] = 0x05;
  new DataView(authData.buffer).setUint32(33, input.signCount, false);

  const clientDataHash = new Uint8Array(await crypto.subtle.digest('SHA-256', clientDataBytes));
  const signedData = new Uint8Array(authData.length + clientDataHash.length);
  signedData.set(authData, 0);
  signedData.set(clientDataHash, authData.length);

  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      input.fixture.privateKey,
      signedData
    )
  );
  return {
    credentialId: input.fixture.credentialId,
    clientDataJSONBase64Url: bytesToBase64Url(clientDataBytes),
    authenticatorDataBase64Url: bytesToBase64Url(authData),
    signatureBase64Url: bytesToBase64Url(signature),
    expectedOrigin: input.fixture.origin,
    expectedRpId: input.fixture.rpId,
  };
}

export async function registerOperatorWallet(
  store: HarnessStore,
  fixture: PasskeyFixture,
  network: 'stellar-testnet' | 'stellar-mainnet' = 'stellar-testnet'
) {
  await store.upsertCustomerWallet({
    customerId: DEMO_USER_ID,
    workspaceId: DEMO_WORKSPACE_ID,
    whatsappUserId: ownerWallet.phone,
    displayName: 'Treasury Operator',
    locale: 'en',
    stellarNetwork: network,
    stellarAddress: ownerWallet.stellar,
    stellarDeployed: true,
    arcNetwork: network === 'stellar-mainnet' ? 'arc-mainnet' : 'arc-testnet',
    arcAddress: ownerWallet.evm,
    arcDeployed: true,
    passkeyCredentialId: fixture.credentialId,
    passkeyPublicKeySpki: fixture.publicKeySpkiBase64Url,
    passkeyRpId: fixture.rpId,
    passkeyCounter: 1,
    holdings: [],
  });
}

export async function signedTreasuryRequest(
  app: { fetch: (req: Request, env?: object) => Response | Promise<Response> },
  input: {
    readonly method: 'GET' | 'PUT' | 'POST';
    readonly path: string;
    readonly body?: unknown;
    readonly secret?: string;
    readonly actorId?: string;
    readonly headers?: Record<string, string>;
    readonly now?: Date;
    readonly env?: object;
  }
) {
  const rawBody = input.body === undefined ? '' : JSON.stringify(input.body);
  const url = new URL(`http://localhost${input.path}`);
  const actorId = input.actorId ?? DEMO_USER_ID;
  const identity = { workspaceId: DEMO_WORKSPACE_ID, actorId };
  const canonical = buildTreasuryHmacMessage(
    input.method,
    url.pathname,
    url.search,
    rawBody,
    identity
  );
  const seconds = Math.floor((input.now ?? new Date()).getTime() / 1000);
  const sig = await signHmacPayload(canonical, input.secret ?? HMAC_SECRET, seconds);
  return app.fetch(
    new Request(url.toString(), {
      method: input.method,
      headers: {
        ...(input.body !== undefined ? { 'content-type': 'application/json' } : {}),
        [HARNESS_SIGNATURE_HEADER]: sig.header,
        'x-workspace-id': DEMO_WORKSPACE_ID,
        'x-actor-id': actorId,
        ...input.headers,
      },
      ...(input.body !== undefined ? { body: rawBody } : {}),
    }),
    input.env
  );
}

export interface StagedRebalance {
  readonly transferId: string;
  readonly approval: { readonly id: string; readonly status: ApprovalStatus };
  readonly elicitation: { readonly url: string; readonly intentId: string };
}

/**
 * A company whose treasury can send, on simulated networks, a real D1 store and a clock the test
 * moves. Its owner has a passkey, gets receipts on WhatsApp and allows Stellar and Arc.
 */
export async function openTreasury(extra: object = {}) {
  const store = createSqliteHarnessStore();
  const lab = openCctp({
    DB: store.d1,
    TREASURY_WORKSPACE_ID: DEMO_WORKSPACE_ID,
    WHATSAPP_ACCESS_TOKEN: 'test-token',
    WHATSAPP_PHONE_NUMBER_ID: '10001',
    ...extra,
  });
  const env: TreasuryRunEnv = lab.env;
  const accounts = {
    stellar: treasuryKeys.stellar.publicKey(),
    evm: treasuryKeys.evm.address,
  };
  const messages: string[] = [];
  const networks = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname !== 'graph.facebook.com') return networks(input, init);
    const sent = (await new Request(input, init).json()) as { text?: { body?: string } };
    messages.push(sent.text?.body ?? '');
    return Response.json({ messages: [{ id: `wamid.${messages.length}` }] });
  }) as typeof fetch;

  const passkey = await createPasskeyFixture();
  await store.seedDemoWorkspace();
  await registerOperatorWallet(store, passkey);
  const identity = await store.linkChannelIdentity({
    workspaceId: DEMO_WORKSPACE_ID,
    userId: DEMO_USER_ID,
    channel: 'whatsapp',
    externalUserId: ownerWallet.phone,
    setActive: true,
  });
  const link = { id: identity.id, workspaceId: DEMO_WORKSPACE_ID, userId: DEMO_USER_ID };
  const at = new Date().toISOString();
  await store.updateWhatsAppNotices({ ...link, source: 'whatsapp', action: 'inbound', at });
  await store.updateWhatsAppNotices({ ...link, source: 'whatsapp', action: 'enable', at });

  async function setPolicy(change: Partial<UpsertTreasuryPolicyInput> = {}) {
    const current = await store.getTreasuryPolicy(DEMO_WORKSPACE_ID);
    await store.upsertTreasuryPolicy({
      workspaceId: DEMO_WORKSPACE_ID,
      customerId: DEMO_USER_ID,
      updatedByUserId: DEMO_USER_ID,
      expectedPolicyVersion: current?.policyVersion ?? 0,
      environment: 'testnet',
      enabled: true,
      killSwitchEngaged: false,
      allowedRails: ['cctp'],
      allowedChains: ['stellar-testnet', 'arc-testnet'],
      allowedAssets: ['USDC'],
      allowedDestinations: [accounts.stellar, accounts.evm],
      maxSingleTransferUsdCents: 5_000,
      maxDailyVolumeUsdCents: 10_000,
      maxWeeklyVolumeUsdCents: 20_000,
      ...change,
    });
  }
  await setPolicy();
  lab.world.fund('stellar-testnet', accounts.stellar, 80_000_000n);
  lab.world.fund('arc-testnet', accounts.evm, 80_000_000n);

  const app = serviceClient({
    store,
    hmacSecret: HMAC_SECRET,
    authSessionSecret: AUTH_SECRET,
    approvalPublicUrl: APPROVAL_ORIGIN,
    liveRpc: false,
  });
  const request = (method: 'GET' | 'PUT' | 'POST', path: string, body?: unknown) =>
    signedTreasuryRequest(app, { method, path, body, env });

  let asked = 0;
  /** Asks for $15.00 from Stellar to Arc unless told otherwise. */
  const ask = (change: Record<string, unknown> = {}) =>
    request('POST', '/v1/treasury/transfers', {
      idempotencyKey: `ask_${++asked}`,
      sourceChain: 'stellar-testnet',
      destinationChain: 'arc-testnet',
      asset: 'USDC',
      amountUsdCents: 1_500,
      ...change,
    });

  async function stage(change?: Record<string, unknown>): Promise<StagedRebalance> {
    const response = await ask(change);
    if (response.status !== 201) throw new Error(await response.text());
    return (await response.json()) as StagedRebalance;
  }

  let signCount = 1;
  async function decide(
    { elicitation }: Pick<StagedRebalance, 'elicitation'>,
    decision: 'approved' | 'rejected' = 'approved'
  ) {
    const session = await store.getWalletApprovalSession(elicitation.intentId);
    signCount += 1;
    return app.request(
      `/v1/approvals/${elicitation.intentId}/authorize`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          token: new URL(elicitation.url).searchParams.get('token'),
          customerId: DEMO_USER_ID,
          decision,
          ...(decision === 'approved'
            ? {
                passkeyProof: await signWebAuthnIntent({
                  fixture: passkey,
                  intentHash: String(session?.prepared['intentHash']),
                  signCount,
                }),
              }
            : {}),
        }),
      },
      env
    );
  }

  async function record(transferId: string) {
    const transfer = await store.getTreasuryTransfer(transferId);
    if (!transfer) throw new Error(`No rebalance ${transferId}`);
    return transfer;
  }

  /** What the policy says was spent today. */
  const spent = async () =>
    (await store.getTreasuryPolicy(DEMO_WORKSPACE_ID))?.dailySpentUsdCents ?? 0;

  return {
    ...lab,
    env,
    store,
    app,
    accounts,
    passkey,
    messages,
    request,
    ask,
    stage,
    decide,
    record,
    spent,
    setPolicy,
    close() {
      lab.restore();
      store.close();
    },
  };
}
