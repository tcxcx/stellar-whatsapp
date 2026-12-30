import { type FeeBumpTransaction, Keypair, StrKey, type Transaction } from '@stellar/stellar-sdk';
import {
  createD1HarnessStore,
  createMemoryHarnessStore,
  type D1DatabaseLike,
  type HarnessStore,
} from '@stellar-whatsapp/db';
import type { CanonicalTransferIntent } from '@stellar-whatsapp/wallet-core';
import {
  createSorobanRpcRelayerProxy,
  createStellarWalletAdapter,
  STELLAR_PINNED_CONTRACTS,
} from '@stellar-whatsapp/wallet-stellar';
import { expect, setSystemTime } from 'bun:test';
import type { CreateApiAppDeps } from '../app';
import { ClaimReturns, type ClaimReturnBindings } from '../approval/claim-expiry';
import { PaymentWatcher } from '../approval/payment-checks';
import { enrollmentBody } from '../approval/registration-fixture';
import { testPasskey } from './passkey';
import { serviceClient } from './service-client';
import { stellarNode } from './stellar-node';

export const origin = 'https://approve.pasillo.app';
export const network = 'stellar-testnet';
export const address = (seed: number) => StrKey.encodeContract(new Uint8Array(32).fill(seed));
export const hashOf = (tx: Transaction | FeeBumpTransaction) =>
  Buffer.from(tx.hash()).toString('hex');
export const minutes = 60_000;

interface HandRun {
  fetch(request: Request): Promise<Response>;
  alarm(): Promise<void>;
}

function objectState(setAlarm: (at: number) => Promise<void>) {
  const kv = new Map();
  const get = (key: string) => kv.get(key);
  const put = (key: string, value: unknown) => void kv.set(key, value);
  return { storage: { kv: { get, put }, setAlarm } };
}

/** Runs durable objects by hand, with the clock moved to the moment of each alarm. */
function handRun() {
  const alarms = new Map<HandRun, number>();
  const first = () => [...alarms].sort(([, a], [, b]) => a - b)[0];
  return {
    namespace(create: (state: ReturnType<typeof objectState>) => HandRun) {
      const objects = new Map<unknown, HandRun>();
      return {
        idFromName: (name: string) => name,
        get(id: unknown) {
          const object: HandRun =
            objects.get(id) ?? create(objectState(async (at) => void alarms.set(object, at)));
          objects.set(id, object);
          return object;
        },
      };
    },
    /** Milliseconds until the next alarm, or null when nothing is left to do. */
    next() {
      const due = first();
      return due ? due[1] - Date.now() : null;
    },
    async fire() {
      const due = first();
      if (!due) throw new Error('No alarm is set.');
      const [object, at] = due;
      setSystemTime(new Date(Math.max(Date.now(), at)));
      alarms.delete(object);
      await object.alarm();
    },
    async fireUntil(at: number) {
      while (this.next() !== null && Date.now() + this.next()! <= at) await this.fire();
    },
  };
}

interface Setup {
  relay?: 'sponsor' | 'channels';
  node?: ReturnType<typeof stellarNode>;
  /** With a database, links come back by themselves at their deadline. */
  DB?: D1DatabaseLike;
  store?: HarnessStore;
  whatsapp?: CreateApiAppDeps['sendWhatsAppReceiptImpl'];
}

export async function pasillo({
  relay = 'sponsor',
  node = stellarNode(),
  DB,
  store = DB ? createD1HarnessStore(DB) : createMemoryHarnessStore(),
  whatsapp,
}: Setup = {}) {
  const passkey = await testPasskey(Buffer.from('ana-key').toString('base64url'));
  const adapter = createStellarWalletAdapter({
    fetchImpl: node.fetchImpl,
    relayerProxy: createSorobanRpcRelayerProxy({
      feePayerSecret: Keypair.random().secret(),
      rpcServer: node.rpcServer,
    }),
  });
  const app = serviceClient({
    store,
    ...(relay === 'sponsor' ? { stellarAdapter: adapter } : {}),
    fetchImpl: node.fetchImpl,
    liveRpc: false,
    approvalPublicUrl: origin,
    sendWhatsAppReceiptImpl: whatsapp,
  });
  const escrow = Keypair.random();
  const bindings = {
    STELLAR_HORIZON_URL: 'https://horizon.example',
    STELLAR_CLAIM_ESCROW_SECRET: escrow.secret(),
    STELLAR_CLAIM_ESCROW_ADDRESS: escrow.publicKey(),
    APPROVAL_CONTINUATION_SECRET: 'local-payment-checks',
    ...(relay === 'channels'
      ? { OZ_CHANNELS_API_KEY: 'local', OZ_CHANNELS_BASE_URL: 'https://relay.example' }
      : {}),
  };
  class Watcher extends PaymentWatcher<object> {
    protected readonly check = app.runPaymentCheck;
  }
  const watcher = handRun();
  const env: ClaimReturnBindings = {
    ...bindings,
    PAYMENT_CHECKS: watcher.namespace((state) => new Watcher(state, env)),
    ...(DB && {
      DB,
      CLAIM_RETURNS: watcher.namespace((state) => new ClaimReturns(state, env)),
    }),
  };
  const wallet = {
    stellarNetwork: network,
    stellarDeployed: true,
    arcNetwork: 'arc-testnet',
    arcAddress: '',
    arcDeployed: false,
    passkeyRpId: 'approve.pasillo.app',
    passkeyCounter: 0,
    holdings: [],
  };
  await store.upsertCustomerWallet({
    ...wallet,
    customerId: 'ana',
    workspaceId: 'ws_ana',
    whatsappUserId: '15550100001',
    displayName: 'Ana',
    stellarAddress: address(1),
    passkeyCredentialId: passkey.credentialId,
    passkeyPublicKeySpki: passkey.spki,
  });
  await store.upsertCustomerWallet({
    ...wallet,
    customerId: 'beto',
    workspaceId: 'ws_beto',
    whatsappUserId: '15550100002',
    displayName: 'Beto',
    stellarAddress: address(2),
    passkeyCredentialId: 'beto-key',
    passkeyPublicKeySpki: 'beto',
  });
  const lastSent = () => node.sent.at(-1) as Transaction;
  return { node, store, passkey, adapter, app, escrow, watcher, env, lastSent };
}

/** Caro opens a wallet, which the network has heard of and not included yet. */
export async function openWallet({ app, env, store }: Awaited<ReturnType<typeof pasillo>>) {
  const headers = { 'content-type': 'application/json' };
  const start = await app.request('/v1/onboarding/sessions', {
    method: 'POST',
    headers,
    body: JSON.stringify({ customerId: 'caro', workspaceId: 'ws_caro' }),
  });
  const { sessionId, token } = (await start.json()) as { sessionId: string; token: string };
  const { credentialId, spki } = await testPasskey(Buffer.from('caro-key').toString('base64url'));
  const passkey = {
    credentialId,
    publicKeySpkiBase64Url: spki,
    rpId: 'approve.pasillo.app',
  };
  const body = await enrollmentBody(app, sessionId, { token, passkey });
  const path = '/v1/onboarding/' + sessionId + '/complete';
  const complete = await app.request(path, { method: 'POST', headers, body }, env);
  expect(complete.status, await complete.clone().text()).toBe(202);
  return async () =>
    (await store.getWalletApprovalSession(sessionId))?.executionResult as {
      status: string;
      profile: { stellarAddress: string };
    };
}

/** Ana approves Beto's request of 25 dollars, and no outside event ever reports the result. */
export async function request(setup?: Setup) {
  const f = await pasillo(setup);
  const { store, app, adapter, passkey, env } = f;
  const expiresAt = new Date(Date.now() + 5 * minutes).toISOString();
  await store.saveClaimablePaymentLink({
    id: 'dinner',
    senderCustomerId: 'beto',
    workspaceId: 'ws_beto',
    kind: 'payment_request',
    claimCodeHash: 'hash',
    amountCents: 2_500,
    currency: 'USD',
    assetCode: 'USDC',
    status: 'open',
    expiresAt,
  });
  const intent: CanonicalTransferIntent = {
    intentId: 'pay_dinner',
    customerId: 'ana',
    lane: 'customer_self_custody',
    actionKind: 'p2p_fiat_transfer',
    family: 'stellar',
    network,
    walletAddress: address(1),
    asset: 'USDC',
    assetDecimals: 7,
    recipientAddress: address(2),
    beneficiaryId: 'beto',
    amountMinor: '250000000',
    feeMinor: '0',
    displayCurrency: 'USD',
    displayAmountCents: 2_500,
    displayFeeCents: 0,
    nonce: 'dinner',
    expiresAt,
    createdAt: new Date().toISOString(),
  };
  const prepared = await adapter.prepareTransaction({
    intent,
    account: {
      accountId: 'swa_ana',
      customerId: 'ana',
      lane: 'customer_self_custody',
      family: 'stellar',
      network,
      address: address(1),
      contractVersion: 'oz-stellar-accounts@0.8.0',
      codeHashOrWasmHash: STELLAR_PINNED_CONTRACTS.accountWasmHashV080,
      primaryPasskeyId: passkey.credentialId,
      recoveryGuardianIds: [],
      deployed: true,
      createdAt: intent.createdAt,
    },
  });
  const staged = await app.request(
    '/v1/approvals/intents',
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-workspace-id': 'ws_ana',
        'x-actor-id': 'ana',
      },
      body: JSON.stringify({
        customerId: 'ana',
        sessionKind: 'payment_request',
        actionMetadata: { mode: 'pay', requestId: 'dinner' },
        recipientDisplayName: 'Beto',
        bankDisplayName: 'Pasillo',
        destinationCity: 'Quito',
        prepared,
        simulation: await adapter.simulateTransaction({ prepared }),
      }),
    },
    env
  );
  expect(staged.status, await staged.clone().text()).toBe(201);
  const { token } = (await staged.json()) as { token: string };
  return {
    ...f,
    async approve(extra: object = {}) {
      const bindings = { ...env, ...extra };
      const path = '/v1/approvals/pay_dinner/';
      const review = await app.request(path + 'prepare?token=' + token, {}, bindings);
      const { webAuthnChallenge } = (await review.json()) as { webAuthnChallenge: string };
      const passkeyProof = await passkey.sign(webAuthnChallenge, origin);
      return app.request(
        path + 'authorize',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ token, customerId: 'ana', decision: 'approved', passkeyProof }),
        },
        bindings
      );
    },
    async status() {
      const session = await store.getWalletApprovalSession('pay_dinner');
      const link = await store.getClaimablePaymentLink('dinner');
      return { payment: session?.executionResult?.['status'] ?? 'waiting', request: link?.status };
    },
  };
}
