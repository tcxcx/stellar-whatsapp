import { testMcpToken } from './testing/mcp-client';
import { createSqliteHarnessStore } from '@stellar-whatsapp/db/sqlite';
import { serviceClient } from './testing/service-client';
import { describe, expect, test } from 'bun:test';
import {
  createMemoryHarnessStore,
  DEMO_USER_ID,
  DEMO_WORKSPACE_ID,
  type HarnessStore,
} from '@stellar-whatsapp/db';
import { HARNESS_SIGNATURE_HEADER, signHmacPayload } from '@stellar-whatsapp/harness';
import { MCP_APP_HTML_MIME_TYPE } from '@stellar-whatsapp/ui/mcp-app-html';
import {
  bytesToBase64Url,
  contractStrkeyToBytes32,
  decodeCctpForwarderHookData,
  TREASURY_CHAIN_REGISTRY,
  type TreasuryPolicyConfig,
} from '@stellar-whatsapp/wallet-core';

import { assertFiatCustomerCopy, extractVisibleHtmlText } from './approval/pages';
import {
  buildTreasuryHmacMessage,
  computeTreasuryPolicyIntentHash,
  createTreasuryApp,
} from './treasury';

const HMAC_SECRET = 'treasury-test-hmac-secret-0123456789';
const AUTH_SECRET = 'treasury-test-bearer-secret-9876543210';
const APPROVAL_ORIGIN = 'https://approve.pasillo.app';
const APPROVAL_RP_ID = 'approve.pasillo.app';
const FIXED_NOW = new Date('2026-12-26T15:00:00.000Z');
const FIXED_NOW_SECS = Math.floor(FIXED_NOW.getTime() / 1000);

const STELLAR_G_ADDR = 'GAAH4OT36RRCCAGKARGPN2HLHT2NOBVFHO4GUHA6CF7UKQ4MMV24WQ4N';
const STELLAR_C_ADDR = 'CBOWOLFSDM5PZXNFIVDMP5NZ7U2GSIHED6H6R446QOHF266XINKUMMF6';
const STELLAR_M_ADDR = 'MAAAAAAAAAAAAAB7BQ2L7E5NBWMXDUCMZSIPOBKRDSBYVLMXGSSKF6YNPIB7Y77ITLVL6';
const EVM_DEST_ADDR = '0x1111111111111111111111111111111111111111';
const EVM_SRC_ADDR = '0x2222222222222222222222222222222222222222';
const VALID_ITS_TOKEN_ID = `0x${'ab'.repeat(32)}`;
const UNAPPROVED_ITS_TOKEN_ID = `0x${'cd'.repeat(32)}`;

async function createPasskeyFixture() {
  const keyPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ]);
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', keyPair.publicKey));
  return {
    credentialId: 'cred_treasury_op_1',
    publicKeySpkiBase64Url: bytesToBase64Url(spki),
    rpId: APPROVAL_RP_ID,
    origin: APPROVAL_ORIGIN,
    privateKey: keyPair.privateKey,
  };
}

async function signWebAuthnIntent(input: {
  readonly fixture: Awaited<ReturnType<typeof createPasskeyFixture>>;
  readonly intentHash: string;
  readonly signCount: number;
}) {
  const challenge = bytesToBase64Url(new TextEncoder().encode(input.intentHash));
  const clientDataBytes = new TextEncoder().encode(
    JSON.stringify({
      type: 'webauthn.get',
      challenge,
      origin: input.fixture.origin,
    })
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

async function registerOperatorWallet(
  store: HarnessStore,
  fixture: Awaited<ReturnType<typeof createPasskeyFixture>>,
  network: 'stellar-testnet' | 'stellar-mainnet' = 'stellar-testnet'
) {
  await store.upsertCustomerWallet({
    customerId: DEMO_USER_ID,
    workspaceId: DEMO_WORKSPACE_ID,
    whatsappUserId: '593980668984',
    displayName: 'Treasury Operator',
    stellarNetwork: network,
    stellarAddress: STELLAR_G_ADDR,
    stellarDeployed: true,
    arcNetwork: network === 'stellar-mainnet' ? 'arc-mainnet' : 'arc-testnet',
    arcAddress: EVM_SRC_ADDR,
    arcDeployed: true,
    passkeyCredentialId: fixture.credentialId,
    passkeyPublicKeySpki: fixture.publicKeySpkiBase64Url,
    passkeyRpId: fixture.rpId,
    passkeyCounter: 1,
    holdings: [],
  });
}

async function signedTreasuryRequest(
  app: { fetch: (req: Request) => Response | Promise<Response> },
  input: {
    readonly method: 'GET' | 'PUT' | 'POST';
    readonly path: string;
    readonly body?: unknown;
    readonly secret?: string;
    readonly actorId?: string;
    readonly headers?: Record<string, string>;
  }
) {
  const rawBody = input.body === undefined ? '' : JSON.stringify(input.body);
  const url = new URL(`http://localhost${input.path}`);
  const canonical = buildTreasuryHmacMessage(input.method, url.pathname, url.search, rawBody, {
    workspaceId: DEMO_WORKSPACE_ID,
    actorId: input.actorId ?? DEMO_USER_ID,
  });
  const sig = await signHmacPayload(canonical, input.secret ?? HMAC_SECRET, FIXED_NOW_SECS);
  return app.fetch(
    new Request(url.toString(), {
      method: input.method,
      headers: {
        ...(input.body !== undefined ? { 'content-type': 'application/json' } : {}),
        [HARNESS_SIGNATURE_HEADER]: sig.header,
        'x-workspace-id': DEMO_WORKSPACE_ID,
        'x-actor-id': input.actorId ?? DEMO_USER_ID,
        ...input.headers,
      },
      ...(input.body !== undefined ? { body: rawBody } : {}),
    })
  );
}

async function stagePolicy(store: HarnessStore, patch: Record<string, unknown>) {
  await store.seedDemoWorkspace();
  const passkey = await createPasskeyFixture();
  await registerOperatorWallet(store, passkey);
  const app = serviceClient({
    store,
    hmacSecret: HMAC_SECRET,
    authSessionSecret: AUTH_SECRET,
    approvalPublicUrl: APPROVAL_ORIGIN,
    liveRpc: false,
    now: () => FIXED_NOW,
  });
  const put = (body: Record<string, unknown>) =>
    signedTreasuryRequest(app, { method: 'PUT', path: '/v1/treasury/policy', body });
  const staged = await put(patch);
  expect(staged.status).toBe(202);
  const { approval, elicitation, proposedPolicy } = (await staged.json()) as {
    approval: { id: string };
    elicitation: { url: string; intentId: string };
    proposedPolicy: TreasuryPolicyConfig;
  };
  const url = new URL(elicitation.url);
  const record = (await store.getWalletApprovalSession(elicitation.intentId))!;
  const authorize = async () =>
    app.request('/v1/approvals/' + record.intentId + '/authorize', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: DEMO_USER_ID,
        decision: 'approved',
        token: url.searchParams.get('token'),
        passkeyProof: await signWebAuthnIntent({
          fixture: passkey,
          signCount: 2,
          intentHash: String(record.prepared['intentHash']),
        }),
      }),
    });
  return { app, put, authorize, url, record, approval, proposedPolicy, passkey };
}

describe('Cross-Chain Treasury API (CCTP V2, LayerZero V2, Axelar ITS+GMP)', () => {
  test('enforces fail-closed auth (503 unconfigured, 401 unsigned, 403 workspace mismatch and readOnly token)', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();

    const unconfiguredApp = createTreasuryApp({ store, now: () => FIXED_NOW });
    const unconfRes = await unconfiguredApp.request('/v1/treasury/policy');
    expect(unconfRes.status).toBe(503);
    expect(await unconfRes.json()).toMatchObject({
      ok: false,
      code: 'TREASURY_AUTH_NOT_CONFIGURED',
    });

    const app = createTreasuryApp({
      approvalPublicUrl: APPROVAL_ORIGIN,
      store,
      hmacSecret: HMAC_SECRET,
      authSessionSecret: AUTH_SECRET,
      now: () => FIXED_NOW,
    });

    const unsignedRes = await app.request('/v1/treasury/policy');
    expect(unsignedRes.status).toBe(401);
    expect(await unsignedRes.json()).toMatchObject({ ok: false, code: 'UNAUTHORIZED' });
    const invalidBearer = await signedTreasuryRequest(app, {
      method: 'GET',
      path: '/v1/treasury/policy',
      headers: { authorization: 'Bearer' },
    });
    expect(invalidBearer.status).toBe(401);

    const roToken = await testMcpToken(
      store,
      {
        sub: DEMO_USER_ID,
        workspaceId: DEMO_WORKSPACE_ID,
        scope: 'workspace',
        readOnly: true,
        ttlSeconds: 300,
      },
      AUTH_SECRET,
      FIXED_NOW_SECS
    );

    const roGet = await app.request('/v1/treasury/policy', {
      headers: { authorization: `Bearer ${roToken.token}` },
    });
    expect(roGet.status).toBe(200);
    expect(await roGet.json()).toMatchObject({
      ok: true,
      configured: false,
      rails: ['cctp', 'layerzero', 'axelar'],
    });

    const nonMember = await signedTreasuryRequest(app, {
      method: 'GET',
      path: '/v1/treasury/policy',
      actorId: 'non-member',
    });
    expect(nonMember.status).toBe(403);
    const wrongWsRes = await app.request('/v1/treasury/policy?workspaceId=ws_other_tenant', {
      headers: { authorization: `Bearer ${roToken.token}` },
    });
    expect(wrongWsRes.status).toBe(403);
    expect(await wrongWsRes.json()).toMatchObject({
      ok: false,
      code: 'WORKSPACE_SCOPE_MISMATCH',
    });

    const roPut = await app.request('/v1/treasury/policy', {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${roToken.token}`,
      },
      body: JSON.stringify({ killSwitchEngaged: true }),
    });
    expect(roPut.status).toBe(403);
    expect(await roPut.json()).toMatchObject({ ok: false, code: 'READ_ONLY_TOKEN' });

    const roStage = await app.request('/v1/treasury/transfers', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${roToken.token}`,
      },
      body: JSON.stringify({
        idempotencyKey: 'idem_ro_blocked',
        sourceChain: 'stellar-testnet',
        destinationChain: 'base-sepolia',
        asset: 'USDC',
        amountUsdCents: 1_000,
        destinationAddress: EVM_DEST_ADDR,
      }),
    });
    expect(roStage.status).toBe(403);
    expect(await roStage.json()).toMatchObject({ ok: false, code: 'READ_ONLY_TOKEN' });

    const roExec = await app.request('/v1/treasury/transfers/trf_any/execute', {
      method: 'POST',
      headers: { authorization: `Bearer ${roToken.token}` },
    });
    expect(roExec.status).toBe(403);
    expect(await roExec.json()).toMatchObject({ ok: false, code: 'READ_ONLY_TOKEN' });

    const hmacGet = await signedTreasuryRequest(app, {
      method: 'GET',
      path: '/v1/treasury/policy',
    });
    expect(hmacGet.status).toBe(200);
    await Promise.all(
      ['x-workspace-id', 'x-actor-id'].map(async (field) => {
        const headers = { [field]: 'other' };
        const changed = await signedTreasuryRequest(app, {
          method: 'GET',
          path: '/v1/treasury/policy',
          headers,
        });
        expect(changed.status).toBe(401);
      })
    );
    await Promise.all(
      [
        { sub: DEMO_USER_ID, scope: 'personal' as const },
        { sub: DEMO_USER_ID, scope: 'workspace' as const, toolsets: ['memory'] as const },
      ].map(async (claims) => {
        const denied = await testMcpToken(
          store,
          { ...claims, workspaceId: DEMO_WORKSPACE_ID, readOnly: false, ttlSeconds: 300 },
          AUTH_SECRET,
          FIXED_NOW_SECS
        );
        const deniedGet = await app.request('/v1/treasury/policy', {
          headers: { authorization: 'Bearer ' + denied.token },
        });
        expect(deniedGet.status).toBe(403);
      })
    );
  });

  test('a treasury release signed before a repeated freeze cannot clear it with a counterless passkey', async () => {
    const store = createMemoryHarnessStore();
    const freeze = {
      workspaceId: DEMO_WORKSPACE_ID,
      actorId: DEMO_USER_ID,
      nowIso: FIXED_NOW.toISOString(),
      environment: 'testnet' as const,
    };
    await store.engageTreasuryKillSwitch(freeze);
    const { put, passkey, proposedPolicy } = await stagePolicy(store, { killSwitchEngaged: false });
    const sign = async (currentPolicyVersion: number) =>
      signWebAuthnIntent({
        fixture: passkey,
        intentHash: await computeTreasuryPolicyIntentHash({
          workspaceId: DEMO_WORKSPACE_ID,
          customerId: DEMO_USER_ID,
          currentPolicyVersion,
          proposedPolicy,
        }),
        signCount: 0,
      });
    const previous = await sign(1);
    const frozen = await store.engageTreasuryKillSwitch(freeze);
    const stale = await put({ killSwitchEngaged: false, passkeyProof: previous });
    expect(stale.status).toBe(401);
    expect(await stale.json()).toMatchObject({ code: 'INVALID_PASSKEY_PROOF' });
    expect(await store.getTreasuryPolicy(DEMO_WORKSPACE_ID)).toEqual(frozen);
    const released = await put({ killSwitchEngaged: false, passkeyProof: await sign(2) });
    expect(released.status).toBe(200);
    expect((await store.getTreasuryPolicy(DEMO_WORKSPACE_ID))?.killSwitchEngaged).toBe(false);
  });

  test('a treasury approval cannot display or commit a changed destination under the original signature', async () => {
    const store = createMemoryHarnessStore();
    const { app, record, url, authorize, proposedPolicy } = await stagePolicy(store, {
      allowedDestinationAddresses: [EVM_DEST_ADDR],
    });
    const tampered = {
      ...(record.prepared['actionMetadata'] as Record<string, unknown>),
      proposedPolicy: { ...proposedPolicy, allowedDestinationAddresses: [EVM_SRC_ADDR] },
    };
    await store.saveWalletApprovalSession({
      ...record,
      prepared: {
        ...record.prepared,
        actionMetadata: tampered,
        unsignedPayload: JSON.stringify(tampered),
      },
    });
    expect((await app.request(url.pathname + url.search)).status).toBe(409);
    const prepare = await app.request('/v1/approvals/' + record.intentId + '/prepare' + url.search);
    expect(prepare.status).toBe(409);
    const refused = await authorize();
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: 'TREASURY_APPROVAL_MISMATCH' });
    expect(await store.getTreasuryPolicy(DEMO_WORKSPACE_ID)).toBeNull();
  });

  for (const [label, createStore] of [
    ['memory', createMemoryHarnessStore],
    ['D1', createSqliteHarnessStore],
  ] as const) {
    test(`${label}: a freeze at commit wins against an already verified passkey and a direct tightening`, async () => {
      const store = createStore();
      try {
        await store.upsertTreasuryPolicy({
          workspaceId: DEMO_WORKSPACE_ID,
          customerId: DEMO_USER_ID,
          updatedByUserId: DEMO_USER_ID,
          expectedPolicyVersion: 0,
          maxDailyVolumeUsdCents: 5_000,
          maxWeeklyVolumeUsdCents: 15_000,
          maxSingleTransferUsdCents: 1_000,
        });
        const racing: HarnessStore = {
          ...store,
          async upsertTreasuryPolicy(edit) {
            await store.engageTreasuryKillSwitch({
              workspaceId: edit.workspaceId,
              actorId: DEMO_USER_ID,
              nowIso: FIXED_NOW.toISOString(),
              environment: 'testnet',
            });
            return store.upsertTreasuryPolicy(edit);
          },
        };
        const { put, authorize, app, url, record, approval } = await stagePolicy(racing, {
          maxDailyVolumeUsdCents: 10_000,
        });
        const page = await app.request(url.pathname + url.search);
        const visible = extractVisibleHtmlText(await page.text());
        expect(visible).toContain('Previously');
        expect(visible).toContain('$50.00 USD');
        expect(visible).toContain('$100.00 USD');
        const refused = await authorize();
        expect(refused.status).toBe(409);
        expect(await refused.json()).toMatchObject({ code: 'TREASURY_POLICY_CHANGED' });
        expect(
          (await store.getWalletApprovalSession(record.intentId))?.executionResult
        ).toMatchObject({
          status: 'failed',
          code: 'TREASURY_POLICY_CHANGED',
        });
        expect((await store.getPendingApproval(approval.id))?.status).not.toBe('approved');
        const direct = await put({ maxDailyVolumeUsdCents: 4_000 });
        expect(direct.status).toBe(409);
        expect(await direct.json()).toMatchObject({ code: 'TREASURY_POLICY_CHANGED' });
        expect(await store.getTreasuryPolicy(DEMO_WORKSPACE_ID)).toMatchObject({
          policyVersion: 3,
          killSwitchEngaged: true,
          maxDailyVolumeUsdCents: 5_000,
        });
      } finally {
        if ('close' in store && typeof store.close === 'function') store.close();
      }
    });

    test(`${label}: a renewed treasury freeze invalidates prior approvals and direct edits`, async () => {
      const store = createStore();
      try {
        const { put, authorize, approval } = await stagePolicy(store, {
          maxDailyVolumeUsdCents: 10_000,
        });
        expect((await put({ killSwitchEngaged: true })).status).toBe(200);
        const refused = await authorize();
        expect(refused.status).toBe(409);
        expect(await refused.json()).toMatchObject({ code: 'TREASURY_POLICY_CHANGED' });
        expect((await store.getPendingApproval(approval.id))?.status).not.toBe('approved');
        const stale = await put({ expectedPolicyVersion: 0, enabled: false });
        expect(stale.status).toBe(409);
        expect(await stale.json()).toMatchObject({ code: 'TREASURY_POLICY_CHANGED' });
        expect(await store.getTreasuryPolicy(DEMO_WORKSPACE_ID)).toMatchObject({
          policyVersion: 1,
          enabled: false,
          killSwitchEngaged: true,
          maxDailyVolumeUsdCents: 0,
        });
      } finally {
        if ('close' in store && typeof store.close === 'function') store.close();
      }
    });

    test(`${label}: the treasury passkey page shows the signed limits and permissions in each language`, async () => {
      const store = createStore();
      try {
        const { app, url, authorize, approval } = await stagePolicy(store, {
          enabled: true,
          killSwitchEngaged: false,
          allowedRails: ['cctp', 'layerzero', 'axelar'],
          allowedChains: ['stellar-testnet', 'base-sepolia'],
          allowedAssets: ['USDC', 'EURC'],
          allowedDestinationAddresses: [EVM_DEST_ADDR, STELLAR_G_ADDR],
          requireOwnTreasuryDestination: false,
          maxSingleTransferUsdCents: 2_500,
          maxDailyVolumeUsdCents: 5_000,
          maxWeeklyVolumeUsdCents: 15_000,
          maxSlippageBps: 125,
          maxBridgeFeeUsdCents: 42,
          maxNativeGasStroops: '934561',
          minLayerZeroDvnCount: 3,
          requiredLayerZeroDvns: ['first-verifier', 'second-verifier'],
          allowedAxelarItsTokenIds: [VALID_ITS_TOKEN_ID],
          cooldownSeconds: 135,
        });
        await Promise.all(
          (
            [
              [
                'en',
                'Weekly limit',
                'Emergency freeze',
                'Allowed destinations',
                'Other accounts allowed',
              ],
              [
                'es',
                'Límite semanal',
                'Bloqueo de emergencia',
                'Destinos permitidos',
                'Se permiten otras cuentas',
              ],
              [
                'pt',
                'Limite semanal',
                'Bloqueio de emergência',
                'Destinos permitidos',
                'Outras contas permitidas',
              ],
              ['ar', 'الحد الأسبوعي', 'التجميد الطارئ', 'الوجهات المسموح بها', 'يُسمح بحسابات أخرى'],
            ] as const
          ).map(async ([lang, weekly, freeze, destinations, outside]) => {
            const page = await app.request(url.pathname + url.search + '&lang=' + lang);
            expect(page.status).toBe(200);
            const visible = extractVisibleHtmlText(await page.text());
            assertFiatCustomerCopy(visible);
            for (const value of [
              weekly,
              freeze,
              destinations,
              outside,
              '$25.00 USD',
              '$50.00 USD',
              '$150.00 USD',
              '1.25%',
              '$0.42 USD',
              '934561',
              '135',
              'Circle',
              'LayerZero',
              'Axelar',
              '84532',
              'Circle USD',
              'Circle EUR',
              '111111',
              '24WQ4N',
              'first-verifier',
              'second-verifier',
              'ababab',
            ])
              expect(visible).toContain(value);
            expect(visible).not.toMatch(/stellar|sepolia|0x[a-f\d]{16}/i);
          })
        );
        expect((await authorize()).status).toBe(200);
        expect((await store.getPendingApproval(approval.id))?.status).toBe('approved');
        expect(await store.getTreasuryPolicy(DEMO_WORKSPACE_ID)).toMatchObject({
          policyVersion: 1,
          updatedByApprovalId: approval.id,
          allowedDestinations: [EVM_DEST_ADDR, STELLAR_G_ADDR],
          requireOwnTreasuryDestination: false,
          maxWeeklyVolumeUsdCents: 15_000,
          requiredLayerzeroDvns: ['first-verifier', 'second-verifier'],
          allowedAxelarItsTokenIds: [VALID_ITS_TOKEN_ID],
        });
      } finally {
        if ('close' in store && typeof store.close === 'function') store.close();
      }
    });
  }

  test('enforces policy ratchet, Yellow Tray approval commit preserving spent counters, kill switch, and inline WebAuthn passkey proof', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const passkey = await createPasskeyFixture();
    await registerOperatorWallet(store, passkey);

    const app = serviceClient({
      store,
      hmacSecret: HMAC_SECRET,
      authSessionSecret: AUTH_SECRET,
      approvalPublicUrl: APPROVAL_ORIGIN,
      liveRpc: false,
      now: () => FIXED_NOW,
    });

    const stageRes = await signedTreasuryRequest(app, {
      method: 'PUT',
      path: '/v1/treasury/policy',
      body: {
        environment: 'testnet',
        enabled: true,
        killSwitchEngaged: false,
        allowedRails: ['cctp', 'axelar'],
        allowedChains: ['stellar-testnet', 'base-sepolia'],
        allowedAssets: ['USDC', 'XLM'],
        allowedDestinationAddresses: [EVM_DEST_ADDR, STELLAR_G_ADDR],
        maxSingleTransferUsdCents: 10_000,
        maxDailyVolumeUsdCents: 50_000,
        maxWeeklyVolumeUsdCents: 150_000,
      },
    });
    expect(stageRes.status).toBe(202);
    const staged = (await stageRes.json()) as {
      mode: string;
      requiresPasskey: boolean;
      elicitation: { url: string; intentId: string };
      approval: { id: string; actionType: string };
    };
    expect(staged.mode).toBe('approval_staged');
    expect(staged.requiresPasskey).toBe(true);
    expect(staged.approval.actionType).toBe('wallet.update_treasury_policy');
    expect(await store.getTreasuryPolicy(DEMO_WORKSPACE_ID)).toBeNull();

    const decideRes = await app.request(`/v1/approvals/${staged.approval.id}/decide`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'approved' }),
    });
    expect(decideRes.status).toBe(409);
    expect((await store.getPendingApproval(staged.approval.id))?.status).toBe('pending');
    const { url, intentId } = staged.elicitation;
    const challenge = await app.request(
      '/v1/approvals/' + intentId + '/prepare' + new URL(url).search
    );
    expect(challenge.status).toBe(200);
    const record = await store.getWalletApprovalSession(intentId);
    expect(record?.approvalId).toBe(staged.approval.id);
    const approvalProof = await signWebAuthnIntent({
      fixture: passkey,
      signCount: 2,
      intentHash: String(record!.prepared['intentHash']),
    });
    const authorization = await app.request('/v1/approvals/' + intentId + '/authorize', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: DEMO_USER_ID,
        decision: 'approved',
        token: new URL(url).searchParams.get('token'),
        passkeyProof: approvalProof,
      }),
    });
    const result = await authorization.json();
    expect([authorization.status, result]).toEqual([
      200,
      expect.objectContaining({ ok: true, status: 'approved' }),
    ]);
    expect((await store.getCustomerWallet(DEMO_USER_ID))?.onchainPolicy).toEqual({});
    const committed = await store.getTreasuryPolicy(DEMO_WORKSPACE_ID);
    expect(committed).not.toBeNull();
    expect(committed?.updatedByApprovalId).toBe(staged.approval.id);
    expect(committed?.maxDailyVolumeUsdCents).toBe(50_000);

    await store.upsertTreasuryPolicy({
      expectedPolicyVersion: 1,
      workspaceId: DEMO_WORKSPACE_ID,
      customerId: DEMO_USER_ID,
      maxSingleTransferUsdCents: 10_000,
      maxDailyVolumeUsdCents: 50_000,
      maxWeeklyVolumeUsdCents: 150_000,
      dailySpentUsdCents: 12_500,
      spentDayUtcIso: '2026-12-26',
      weeklySpentUsdCents: 25_000,
      spentWeekUtcIso: '2026-W52',
      updatedByUserId: DEMO_USER_ID,
    });

    const killRes = await signedTreasuryRequest(app, {
      method: 'PUT',
      path: '/v1/treasury/policy',
      body: { killSwitchEngaged: true },
    });
    expect(killRes.status).toBe(200);
    expect(await killRes.json()).toMatchObject({
      ok: true,
      mode: 'kill_switch_engaged',
      policy: { killSwitchEngaged: true },
    });

    const proposedLift: TreasuryPolicyConfig = {
      workspaceId: DEMO_WORKSPACE_ID,
      environment: 'testnet',
      enabled: true,
      killSwitchEngaged: false,
      allowedRails: ['cctp', 'axelar'],
      allowedChains: ['stellar-testnet', 'base-sepolia'],
      allowedAssets: ['USDC', 'XLM'],
      allowedDestinationAddresses: [EVM_DEST_ADDR, STELLAR_G_ADDR],
      requireOwnTreasuryDestination: true,
      maxSingleTransferUsdCents: 20_000,
      maxDailyVolumeUsdCents: 80_000,
      maxWeeklyVolumeUsdCents: 200_000,
      maxSlippageBps: 50,
      maxBridgeFeeUsdCents: 500,
      maxNativeGasStroops: '50000000',
      cooldownSeconds: 0,
      minLayerZeroDvnCount: 2,
      requiredLayerZeroDvns: [],
      allowedAxelarItsTokenIds: [],
    };
    const badProof = await signWebAuthnIntent({
      fixture: passkey,
      intentHash: 'a'.repeat(64),
      signCount: 2,
    });
    const badProofRes = await signedTreasuryRequest(app, {
      method: 'PUT',
      path: '/v1/treasury/policy',
      body: {
        killSwitchEngaged: false,
        maxSingleTransferUsdCents: 20_000,
        maxDailyVolumeUsdCents: 80_000,
        maxWeeklyVolumeUsdCents: 200_000,
        passkeyProof: badProof,
      },
    });
    expect(badProofRes.status).toBe(401);
    expect(await badProofRes.json()).toMatchObject({ ok: false, code: 'INVALID_PASSKEY_PROOF' });

    const validIntentHash = await computeTreasuryPolicyIntentHash({
      workspaceId: DEMO_WORKSPACE_ID,
      customerId: DEMO_USER_ID,
      currentPolicyVersion: 3,
      proposedPolicy: proposedLift,
    });
    const validProof = await signWebAuthnIntent({
      fixture: passkey,
      intentHash: validIntentHash,
      signCount: 3,
    });
    const liftRes = await signedTreasuryRequest(app, {
      method: 'PUT',
      path: '/v1/treasury/policy',
      body: {
        killSwitchEngaged: false,
        maxSingleTransferUsdCents: 20_000,
        maxDailyVolumeUsdCents: 80_000,
        maxWeeklyVolumeUsdCents: 200_000,
        passkeyProof: validProof,
      },
    });
    expect(liftRes.status).toBe(200);
    expect(await liftRes.json()).toMatchObject({
      ok: true,
      mode: 'applied_with_passkey',
      policy: { killSwitchEngaged: false, maxDailyVolumeUsdCents: 80_000 },
    });

    const afterLift = await store.getTreasuryPolicy(DEMO_WORKSPACE_ID);
    expect(afterLift?.dailySpentUsdCents).toBe(12_500);
    expect(afterLift?.weeklySpentUsdCents).toBe(25_000);
  });

  test('quotes and tracks CCTP V2 outbound (finality 2000 + 7->6 dust truncation), inbound CctpForwarder invariant, and fails closed on upstream 500', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    await store.upsertTreasuryPolicy({
      expectedPolicyVersion: 0,
      workspaceId: DEMO_WORKSPACE_ID,
      customerId: DEMO_USER_ID,
      environment: 'testnet',
      enabled: true,
      killSwitchEngaged: false,
      allowedRails: ['cctp'],
      allowedChains: ['stellar-testnet', 'base-sepolia'],
      allowedAssets: ['USDC'],
      allowedDestinations: [EVM_DEST_ADDR, STELLAR_G_ADDR],
      maxSingleTransferUsdCents: 50_000,
      maxDailyVolumeUsdCents: 100_000,
      maxWeeklyVolumeUsdCents: 300_000,
      updatedByUserId: DEMO_USER_ID,
    });

    let irisDown = false;
    let fees: unknown = [
      { finalityThreshold: 1000, minimumFee: 1 },
      { finalityThreshold: 2000, minimumFee: 0 },
    ];
    let irisDestHash: string | undefined;
    let providerReads = 0;

    const app = createTreasuryApp({
      approvalPublicUrl: APPROVAL_ORIGIN,
      store,
      hmacSecret: HMAC_SECRET,
      now: () => FIXED_NOW,
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (irisDown) {
          return new Response('upstream unavailable', { status: 500 });
        }
        if (url.includes('/v2/burn/USDC/fees/')) {
          return Response.json(fees);
        }
        if (url.includes('/v2/messages/27?transactionHash=')) {
          providerReads += 1;
          return Response.json({
            messages: [
              {
                status: 'complete',
                eventNonce: '42',
                attestation: `0x${'ee'.repeat(65)}`,
                ...(irisDestHash ? { destinationTxHash: irisDestHash } : {}),
              },
            ],
          });
        }
        return new Response('not found', { status: 404 });
      }) as unknown as typeof fetch,
    });

    const outboundRes = await signedTreasuryRequest(app, {
      method: 'POST',
      path: '/v1/treasury/quote',
      body: {
        sourceChain: 'stellar-testnet',
        destinationChain: 'base-sepolia',
        asset: 'USDC',
        amountMinor: '100000007',
        destinationAddress: EVM_DEST_ADDR,
        finalityPreference: 'fast',
      },
    });
    expect(outboundRes.status).toBe(200);
    const outbound = (await outboundRes.json()) as {
      quote: {
        selectedRail: string;
        expectedDestinationMinor: string;
        dustRetainedSourceMinor: string;
        bridgeFeeUsdCents: number;
        railDetails: { effectiveFinalityThreshold: number };
      };
    };
    expect(outbound.quote.selectedRail).toBe('cctp');
    expect(outbound.quote.railDetails.effectiveFinalityThreshold).toBe(2000);
    expect(outbound.quote.bridgeFeeUsdCents).toBe(0);
    expect(outbound.quote).toMatchObject({
      amountSourceMinor: '100000000',
      expectedDestinationMinor: '10000000',
      preparedPayload: {
        amountSourceMinor: '100000000',
        amountMinor6Decimals: '10000000',
        maxFeeMinor6Decimals: '0',
      },
    });
    expect(outbound.quote.dustRetainedSourceMinor).toBe('7');

    const inboundRes = await signedTreasuryRequest(app, {
      method: 'POST',
      path: '/v1/treasury/quote',
      body: {
        sourceChain: 'base-sepolia',
        destinationChain: 'stellar-testnet',
        asset: 'USDC',
        amountMinor: '25000000',
        destinationAddress: STELLAR_G_ADDR,
        finalityPreference: 'fast',
      },
    });
    expect(inboundRes.status).toBe(200);
    const inbound = (await inboundRes.json()) as {
      quote: {
        expectedDestinationMinor: string;
        preparedPayload: {
          mintRecipientBytes32: string;
          destinationCallerBytes32: string;
          hookDataHex: string;
        };
      };
    };
    const expectedForwarderBytes32 = contractStrkeyToBytes32(
      TREASURY_CHAIN_REGISTRY['stellar-testnet'].cctp!.cctpForwarder!
    );
    expect(inbound.quote).toMatchObject({
      amountSourceMinor: '25000000',
      expectedDestinationMinor: '249975000',
      bridgeFeeUsdCents: 1,
      preparedPayload: {
        expectedDestinationMinor: '249975000',
        amountMinor6Decimals: '25000000',
        maxFeeMinor6Decimals: '2500',
      },
    });
    const readTier = (tiers: unknown, stellarSource = false, preference = 'fast') => {
      fees = tiers;
      return signedTreasuryRequest(app, {
        method: 'POST',
        path: '/v1/treasury/quote',
        body: {
          sourceChain: stellarSource ? 'stellar-testnet' : 'base-sepolia',
          destinationChain: stellarSource ? 'base-sepolia' : 'stellar-testnet',
          asset: 'USDC',
          amountUsdCents: 2500,
          destinationAddress: stellarSource ? EVM_DEST_ADDR : STELLAR_G_ADDR,
          finalityPreference: preference,
        },
      });
    };
    const tier = (minimumFee: unknown, finalityThreshold = 1000) => ({
      finalityThreshold,
      minimumFee,
    });
    const fractional = await readTier([tier(1.3), tier(0, 2000)]);
    expect(await fractional.json()).toMatchObject({
      quote: {
        estimatedSeconds: null,
        expectedDestinationMinor: '249967500',
        bridgeFeeUsdCents: 1,
        preparedPayload: {
          maxFeeMinor6Decimals: '3250',
          feeBps: 1.3,
          effectiveFinalityThreshold: 1000,
        },
      },
    });
    const standard = await readTier([tier(0, 2000)]);
    expect(await standard.json()).toMatchObject({
      quote: {
        expectedDestinationMinor: '250000000',
        bridgeFeeUsdCents: 0,
        preparedPayload: { maxFeeMinor6Decimals: '0', feeBps: 0, effectiveFinalityThreshold: 2000 },
        railDetails: { effectiveFinalityThreshold: 2000 },
      },
    });
    const outboundPriced = await readTier([tier(5, 2000)], true);
    expect(await outboundPriced.json()).toMatchObject({
      quote: {
        expectedDestinationMinor: '24987500',
        bridgeFeeUsdCents: 2,
        preparedPayload: { maxFeeMinor6Decimals: '12500', effectiveFinalityThreshold: 2000 },
      },
    });
    for (const invalid of [
      [tier(null)],
      [tier('')],
      [tier(false)],
      [tier(-1)],
      [tier(10000)],
      [tier(0.001)],
      [tier(0), tier(1)],
      [tier(0, 1001)],
      [],
      null,
    ]) {
      const bad = await readTier(invalid);
      expect(bad.status).toBe(503);
      expect(await bad.json()).toMatchObject({ code: 'PROVIDER_NOT_CONFIGURED' });
    }
    expect((await readTier([tier(1)], false, 'standard')).status).toBe(503);
    expect((await readTier([tier(1)], true)).status).toBe(503);
    expect(inbound.quote.preparedPayload.mintRecipientBytes32).toBe(expectedForwarderBytes32);
    expect(inbound.quote.preparedPayload.destinationCallerBytes32).toBe(expectedForwarderBytes32);
    expect(decodeCctpForwarderHookData(inbound.quote.preparedPayload.hookDataHex)).toEqual({
      version: 0,
      recipientStrkey: STELLAR_G_ADDR,
    });

    const tracked = await store.saveTreasuryTransfer({
      workspaceId: DEMO_WORKSPACE_ID,
      customerId: DEMO_USER_ID,
      idempotencyKey: 'idem_cctp_track_1',
      rail: 'cctp',
      status: 'source_submitted',
      sourceChain: 'stellar-testnet',
      destinationChain: 'base-sepolia',
      asset: 'USDC',
      sourceAddress: STELLAR_G_ADDR,
      destinationAddress: EVM_DEST_ADDR,
      amountSourceMinor: '100000000',
      expectedDestinationMinor: '10000000',
      amountUsdCents: 1_000,
      sourceTxHash: '0xcctp_src_tx_1',
      quote: {},
      preparedPayload: {},
      quoteExpiresAt: '2026-12-26T16:00:00.000Z',
    });

    const snapshot = await signedTreasuryRequest(app, {
      method: 'GET',
      path: `/v1/treasury/transfers/${tracked.transferId}`,
    });
    expect(await snapshot.json()).toMatchObject({
      transfer: { status: 'source_submitted' },
      liveTracking: null,
    });
    expect(providerReads).toBe(0);
    const relayTrackRes = await signedTreasuryRequest(app, {
      method: 'GET',
      path: `/v1/treasury/transfers/${tracked.transferId}?provider=true`,
    });
    expect(relayTrackRes.status).toBe(200);
    expect(await relayTrackRes.json()).toMatchObject({
      ok: true,
      liveTrackingAvailable: true,
      transfer: { status: 'source_submitted' },
      liveTracking: { status: 'destination_pending_relay' },
    });
    expect((await store.getTreasuryTransfer(tracked.transferId))?.status).toBe('source_submitted');

    irisDestHash = '0xcctp_dst_tx_1';
    const completeTrackRes = await signedTreasuryRequest(app, {
      method: 'GET',
      path: `/v1/treasury/transfers/${tracked.transferId}?provider=true`,
    });
    expect(completeTrackRes.status).toBe(200);
    expect(await completeTrackRes.json()).toMatchObject({
      ok: true,
      transfer: { status: 'source_submitted', destinationTxHash: null },
      liveTracking: { status: 'completed', destinationTxHash: '0xcctp_dst_tx_1' },
    });

    irisDown = true;
    const downRes = await signedTreasuryRequest(app, {
      method: 'POST',
      path: '/v1/treasury/quote',
      body: {
        sourceChain: 'stellar-testnet',
        destinationChain: 'base-sepolia',
        asset: 'USDC',
        amountUsdCents: 1_000,
        destinationAddress: EVM_DEST_ADDR,
      },
    });
    expect(downRes.status).toBe(503);
    expect(await downRes.json()).toMatchObject({ ok: false, code: 'PROVIDER_NOT_CONFIGURED' });
  });

  test('enforces LayerZero V2 testnet/deprecated guards, DVN filtering, Horizon USDT0 trustline & Soroban C... TTL prechecks, and LayerZero Scan tracking', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    await store.upsertTreasuryPolicy({
      expectedPolicyVersion: 0,
      workspaceId: DEMO_WORKSPACE_ID,
      customerId: DEMO_USER_ID,
      environment: 'mainnet',
      enabled: true,
      killSwitchEngaged: false,
      allowedRails: ['layerzero', 'cctp'],
      allowedChains: ['stellar-mainnet', 'ethereum-mainnet'],
      allowedAssets: ['USDT0', 'USDC'],
      allowedDestinations: [STELLAR_G_ADDR, STELLAR_C_ADDR, EVM_DEST_ADDR],
      maxSingleTransferUsdCents: 50_000,
      maxDailyVolumeUsdCents: 100_000,
      maxWeeklyVolumeUsdCents: 300_000,
      minLayerzeroDvnCount: 2,
      updatedByUserId: DEMO_USER_ID,
    });

    let hasUsdt0Trustline = true;
    let contractTtlMargin = 25_000;
    let lzDeprecatedOnly = false;
    let override: Record<string, unknown> = {};
    let lzScanStatus = 'DELIVERED';
    let requested: URLSearchParams | null = null;
    const service = createTreasuryApp({
      approvalPublicUrl: APPROVAL_ORIGIN,
      store,
      hmacSecret: HMAC_SECRET,
      now: () => FIXED_NOW,
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes('quotes.example.com/layerzero')) {
          requested = new URL(url).searchParams;
          const pathway = {
            dstEid: 30600,
            amountSourceMinor: '50000000',
            asset: 'USDT0',
            recipientBytes32: requested.get('recipientBytes32'),
          };
          if (lzDeprecatedOnly) {
            return Response.json({
              ethereum: {
                ...pathway,
                deployments: [{ eid: '30101', version: 2 }],
                selectedDvns: ['0xdead000000000000000000000000000000000001'],
                dvns: {
                  '0xdead000000000000000000000000000000000001': {
                    canonicalName: 'deadDVN',
                    deprecated: true,
                  },
                },
              },
            });
          }
          return Response.json({
            ethereum: {
              ...pathway,
              selectedDvns: [
                '0x589dedbd617e0cbcb916a9223f4d1300c294236b',
                '0xa59ba433ac34d2927232918ef5b2eaafcf130ba5',
              ],
              deployments: [{ eid: '30101', version: 2 }],
              dvns: {
                '0x589dedbd617e0cbcb916a9223f4d1300c294236b': { canonicalName: 'LayerZero Labs' },
                '0xa59ba433ac34d2927232918ef5b2eaafcf130ba5': { canonicalName: 'USDT0 DVN' },
                '0x9999999999999999999999999999999999999999': {
                  canonicalName: 'deadDVN',
                  deprecated: true,
                },
              },
              nativeFee: '250000',
              oftFeeBps: 5,
              ...override,
            },
          });
        }
        if (url.includes(`/accounts/${STELLAR_G_ADDR}`)) {
          return Response.json({
            balances: hasUsdt0Trustline
              ? [
                  {
                    asset_code: 'USDT0',
                    asset_issuer: 'GATISXX6BZ6NC7IKQBY37CJD4SOZL3CYZJWXEDG6JVIY4WBS6KXJHN6Q',
                    is_authorized: true,
                    balance: '10.0000000',
                  },
                ]
              : [{ asset_type: 'native', balance: '5.0000000' }],
          });
        }
        if (url.includes('soroban') || url.includes('mainnet.sorobanrpc.com')) {
          const rpcBody = JSON.parse(String(init?.body ?? '{}')) as { method?: string };
          if (rpcBody.method === 'getLatestLedger') {
            return Response.json({ jsonrpc: '2.0', id: 1, result: { sequence: 100_000 } });
          }
          if (rpcBody.method === 'getLedgerEntries') {
            return Response.json({
              jsonrpc: '2.0',
              id: 2,
              result: {
                entries: [{ liveUntilLedgerSeq: 100_000 + contractTtlMargin }],
              },
            });
          }
        }
        if (url.includes('scan.layerzero-api.com/v1/messages/tx/')) {
          return Response.json({
            data: [
              {
                guid: `0x${'12'.repeat(32)}`,
                status: { name: lzScanStatus },
                destination: { tx: { txHash: '0xlz_dst_tx_1' } },
              },
            ],
          });
        }
        return new Response('not found', { status: 404 });
      }) as unknown as typeof fetch,
    });

    const app = {
      fetch: (req: Request) =>
        service.fetch(req, { LAYERZERO_METADATA_URL: 'https://quotes.example.com/layerzero' }),
    };
    const muxedRes = await signedTreasuryRequest(app, {
      method: 'POST',
      path: '/v1/treasury/quote',
      body: {
        sourceChain: 'ethereum-mainnet',
        destinationChain: 'stellar-mainnet',
        asset: 'USDT0',
        amountMinor: '50000000',
        destinationAddress: STELLAR_M_ADDR,
      },
    });
    expect(muxedRes.status).toBe(400);
    expect(await muxedRes.json()).toMatchObject({
      ok: false,
      code: 'DENY_LZ_MUXED_RECIPIENT_UNSUPPORTED',
    });

    const validGRes = await signedTreasuryRequest(app, {
      method: 'POST',
      path: '/v1/treasury/quote',
      body: {
        sourceChain: 'ethereum-mainnet',
        destinationChain: 'stellar-mainnet',
        asset: 'USDT0',
        amountMinor: '50000000',
        destinationAddress: STELLAR_G_ADDR,
      },
    });
    expect(validGRes.status).toBe(200);
    expect(Object.fromEntries(requested!)).toMatchObject({
      srcEid: '30101',
      dstEid: '30600',
      minAmountLD: '0',
      asset: 'USDT0',
      amountSourceMinor: '50000000',
      recipientBytes32: expect.stringMatching(/^0x[0-9a-f]{64}$/),
    });
    const validG = (await validGRes.json()) as {
      quote: {
        selectedRail: string;
        railDetails: {
          activeDvnCount: number;
          configuredDvns: string[];
          messagingFee: { payInZro: boolean; nativeFee: string };
          oftTokenFee: { feeMinor: string; asset: string };
        };
      };
    };
    expect(validG.quote.selectedRail).toBe('layerzero');
    expect(validG.quote.railDetails.activeDvnCount).toBe(2);
    expect(validG.quote.railDetails.configuredDvns).toHaveLength(2);
    expect(validG.quote.railDetails.configuredDvns.every((d) => /^0x[0-9a-f]{64}$/.test(d))).toBe(
      true
    );
    expect(validG.quote.railDetails.messagingFee.payInZro).toBe(false);
    expect(validG.quote.railDetails.oftTokenFee.asset).toBe('USDT0');

    for (override of [
      { dstEid: 30101 },
      { amountSourceMinor: '1' },
      { recipientBytes32: 'x' },
      { selectedDvns: undefined },
      { selectedDvns: ['0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'] },
      { oftFeeBps: 10_001 },
      { oftFeeBps: 0.45 },
      { oftFeeBps: undefined },
      { nativeFee: undefined },
      { deployments: [{ eid: '30000', version: 2 }] },
    ]) {
      const res = await signedTreasuryRequest(app, {
        method: 'POST',
        path: '/v1/treasury/quote',
        body: {
          sourceChain: 'ethereum-mainnet',
          destinationChain: 'stellar-mainnet',
          asset: 'USDT0',
          amountMinor: '50000000',
          destinationAddress: STELLAR_G_ADDR,
        },
      });
      expect(res.status).toBe(503);
    }
    override = {};
    hasUsdt0Trustline = false;
    const noTrustlineRes = await signedTreasuryRequest(app, {
      method: 'POST',
      path: '/v1/treasury/quote',
      body: {
        sourceChain: 'ethereum-mainnet',
        destinationChain: 'stellar-mainnet',
        asset: 'USDT0',
        amountMinor: '50000000',
        destinationAddress: STELLAR_G_ADDR,
      },
    });
    expect(noTrustlineRes.status).toBe(403);
    expect(await noTrustlineRes.json()).toMatchObject({
      ok: false,
      code: 'DENY_LZ_RECIPIENT_PRECHECK_FAILED',
    });
    hasUsdt0Trustline = true;

    const validCRes = await signedTreasuryRequest(app, {
      method: 'POST',
      path: '/v1/treasury/quote',
      body: {
        sourceChain: 'ethereum-mainnet',
        destinationChain: 'stellar-mainnet',
        asset: 'USDT0',
        amountMinor: '50000000',
        destinationAddress: STELLAR_C_ADDR,
      },
    });
    expect(validCRes.status).toBe(200);

    contractTtlMargin = 1_000;
    const lowTtlRes = await signedTreasuryRequest(app, {
      method: 'POST',
      path: '/v1/treasury/quote',
      body: {
        sourceChain: 'ethereum-mainnet',
        destinationChain: 'stellar-mainnet',
        asset: 'USDT0',
        amountMinor: '50000000',
        destinationAddress: STELLAR_C_ADDR,
      },
    });
    expect(lowTtlRes.status).toBe(403);
    expect(await lowTtlRes.json()).toMatchObject({
      ok: false,
      code: 'DENY_LZ_RECIPIENT_PRECHECK_FAILED',
    });
    contractTtlMargin = 25_000;

    lzDeprecatedOnly = true;
    const deadDvnRes = await signedTreasuryRequest(app, {
      method: 'POST',
      path: '/v1/treasury/quote',
      body: {
        sourceChain: 'ethereum-mainnet',
        destinationChain: 'stellar-mainnet',
        asset: 'USDT0',
        amountMinor: '50000000',
        destinationAddress: STELLAR_G_ADDR,
      },
    });
    expect(deadDvnRes.status).toBe(403);
    expect(await deadDvnRes.json()).toMatchObject({
      ok: false,
      code: 'DENY_LZ_DEPRECATED_DVN_CONFIG',
    });
    lzDeprecatedOnly = false;

    const lzTransfer = await store.saveTreasuryTransfer({
      workspaceId: DEMO_WORKSPACE_ID,
      customerId: DEMO_USER_ID,
      idempotencyKey: 'idem_lz_track_1',
      rail: 'layerzero',
      status: 'source_submitted',
      sourceChain: 'ethereum-mainnet',
      destinationChain: 'stellar-mainnet',
      asset: 'USDT0',
      sourceAddress: EVM_SRC_ADDR,
      destinationAddress: STELLAR_G_ADDR,
      amountSourceMinor: '50000000',
      expectedDestinationMinor: '500000000',
      amountUsdCents: 5_000,
      sourceTxHash: '0xlz_src_tx_1',
      quote: {},
      preparedPayload: {},
      quoteExpiresAt: '2026-12-26T16:00:00.000Z',
    });

    const deliveredRes = await signedTreasuryRequest(app, {
      method: 'GET',
      path: `/v1/treasury/transfers/${lzTransfer.transferId}?provider=true`,
    });
    expect(deliveredRes.status).toBe(200);
    expect(await deliveredRes.json()).toMatchObject({
      ok: true,
      liveTracking: { status: 'completed', destinationTxHash: '0xlz_dst_tx_1' },
    });

    lzScanStatus = 'PAYLOAD_STORED';
    const strandedRes = await signedTreasuryRequest(app, {
      method: 'GET',
      path: `/v1/treasury/transfers/${lzTransfer.transferId}?provider=true`,
    });
    expect(strandedRes.status).toBe(200);
    expect(await strandedRes.json()).toMatchObject({
      ok: true,
      liveTracking: { status: 'failed_stranded' },
    });
  });

  test('enforces Axelar ITS+GMP chain names, pay_gas ordering, ITS token allowlist, flow limits, and L2 asymmetric finality', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    await store.upsertTreasuryPolicy({
      expectedPolicyVersion: 0,
      workspaceId: DEMO_WORKSPACE_ID,
      customerId: DEMO_USER_ID,
      environment: 'testnet',
      enabled: true,
      killSwitchEngaged: false,
      allowedRails: ['axelar'],
      allowedChains: ['stellar-testnet', 'base-sepolia'],
      allowedAssets: ['ITS_TOKEN', 'XLM'],
      allowedDestinations: [EVM_DEST_ADDR, STELLAR_G_ADDR],
      allowedAxelarItsTokenIds: [VALID_ITS_TOKEN_ID],
      maxSingleTransferUsdCents: 50_000,
      maxDailyVolumeUsdCents: 100_000,
      maxWeeklyVolumeUsdCents: 300_000,
      updatedByUserId: DEMO_USER_ID,
    });

    let flowExceeded = false;
    let gmpTrackStatus = 'confirming';
    let lastGasRequest: Record<string, unknown> | null = null;

    const service = createTreasuryApp({
      approvalPublicUrl: APPROVAL_ORIGIN,
      store,
      hmacSecret: HMAC_SECRET,
      now: () => FIXED_NOW,
      fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        if (body['method'] === 'estimateGasFee') {
          lastGasRequest = body;
          return Response.json({
            result: '1500000',
            flowLimitExceeded: flowExceeded,
          });
        }
        if (body['method'] === 'searchGMP') {
          return Response.json({
            data: [
              {
                id: 'gmp_msg_1',
                status: gmpTrackStatus,
                ...(gmpTrackStatus === 'executed'
                  ? { executed: { transactionHash: '0xaxl_dst_1' } }
                  : {}),
              },
            ],
          });
        }
        return new Response('not found', { status: 404 });
      }) as unknown as typeof fetch,
    });

    const limits = {
      'stellar-testnet:base-sepolia:its_transfer': 243201,
      'base-sepolia:stellar-testnet:its_transfer': 572113,
    };
    const app = {
      fetch: (req: Request) => service.fetch(req, { AXELAR_GAS_LIMITS: JSON.stringify(limits) }),
    };
    const missing = await signedTreasuryRequest(service, {
      method: 'POST',
      path: '/v1/treasury/quote',
      body: {
        sourceChain: 'stellar-testnet',
        destinationChain: 'base-sepolia',
        asset: 'ITS_TOKEN',
        mode: 'its_transfer',
        itsTokenId: VALID_ITS_TOKEN_ID,
        amountMinor: '100000000',
        destinationAddress: EVM_DEST_ADDR,
      },
    });
    expect(missing.status).toBe(503);
    expect(lastGasRequest).toBeNull();
    const outboundItsRes = await signedTreasuryRequest(app, {
      method: 'POST',
      path: '/v1/treasury/quote',
      body: {
        sourceChain: 'stellar-testnet',
        destinationChain: 'base-sepolia',
        asset: 'ITS_TOKEN',
        mode: 'its_transfer',
        itsTokenId: VALID_ITS_TOKEN_ID,
        amountMinor: '100000000',
        destinationAddress: EVM_DEST_ADDR,
      },
    });
    expect(outboundItsRes.status).toBe(200);
    const outboundIts = (await outboundItsRes.json()) as {
      quote: {
        selectedRail: string;
        estimatedSeconds: number | null;
        expectedDestinationMinor: string;
        preparedPayload: {
          sourceChainAxelarId: string;
          destinationChainAxelarId: string;
          payGasBeforeCallEnforced: boolean;
          operations: Array<{ method: string }>;
        };
      };
    };
    expect(outboundIts.quote.selectedRail).toBe('axelar');
    expect(outboundIts.quote.estimatedSeconds).toBeNull();
    expect(outboundIts.quote.expectedDestinationMinor).toBe('10000000');
    expect(outboundIts.quote.preparedPayload.sourceChainAxelarId).toBe('stellar-2026-q1-2');
    expect(outboundIts.quote.preparedPayload.destinationChainAxelarId).toBe('base-sepolia');
    expect(outboundIts.quote.preparedPayload.payGasBeforeCallEnforced).toBe(true);
    expect(outboundIts.quote.preparedPayload.operations.map((o) => o.method)).toEqual([
      'pay_gas',
      'interchain_transfer',
    ]);
    expect(lastGasRequest).toMatchObject({
      method: 'estimateGasFee',
      sourceChain: 'stellar-2026-q1-2',
      destinationChain: 'base-sepolia',
      gasLimit: 243201,
    });

    const unapprovedTokenRes = await signedTreasuryRequest(app, {
      method: 'POST',
      path: '/v1/treasury/quote',
      body: {
        sourceChain: 'stellar-testnet',
        destinationChain: 'base-sepolia',
        asset: 'ITS_TOKEN',
        mode: 'its_transfer',
        itsTokenId: UNAPPROVED_ITS_TOKEN_ID,
        amountMinor: '100000000',
        destinationAddress: EVM_DEST_ADDR,
      },
    });
    expect(unapprovedTokenRes.status).toBe(403);
    expect(await unapprovedTokenRes.json()).toMatchObject({
      ok: false,
      code: 'DENY_AXELAR_ITS_TOKEN_UNAPPROVED',
    });

    flowExceeded = true;
    const flowDeniedRes = await signedTreasuryRequest(app, {
      method: 'POST',
      path: '/v1/treasury/quote',
      body: {
        sourceChain: 'stellar-testnet',
        destinationChain: 'base-sepolia',
        asset: 'ITS_TOKEN',
        mode: 'its_transfer',
        itsTokenId: VALID_ITS_TOKEN_ID,
        amountMinor: '100000000',
        destinationAddress: EVM_DEST_ADDR,
      },
    });
    expect(flowDeniedRes.status).toBe(403);
    expect(await flowDeniedRes.json()).toMatchObject({
      ok: false,
      code: 'DENY_AXELAR_FLOW_LIMIT_EXCEEDED',
    });
    flowExceeded = false;

    const l2InboundRes = await signedTreasuryRequest(app, {
      method: 'POST',
      path: '/v1/treasury/quote',
      body: {
        sourceChain: 'base-sepolia',
        destinationChain: 'stellar-testnet',
        asset: 'ITS_TOKEN',
        mode: 'its_transfer',
        itsTokenId: VALID_ITS_TOKEN_ID,
        amountMinor: '10000000',
        destinationAddress: STELLAR_G_ADDR,
      },
    });
    expect(l2InboundRes.status).toBe(200);
    const l2Inbound = (await l2InboundRes.json()) as {
      quote: { estimatedSeconds: number | null; warnings: string[] };
    };
    expect(l2Inbound.quote.estimatedSeconds).toBeNull();
    expect(lastGasRequest).toMatchObject({ gasLimit: 572113 });
    expect(l2Inbound.quote.warnings.some((w) => w.includes('awaiting_l1_finality'))).toBe(true);

    const axlTransfer = await store.saveTreasuryTransfer({
      workspaceId: DEMO_WORKSPACE_ID,
      customerId: DEMO_USER_ID,
      idempotencyKey: 'idem_axl_l2_1',
      rail: 'axelar',
      status: 'source_submitted',
      sourceChain: 'base-sepolia',
      destinationChain: 'stellar-testnet',
      asset: 'ITS_TOKEN',
      sourceAddress: EVM_SRC_ADDR,
      destinationAddress: STELLAR_G_ADDR,
      amountSourceMinor: '10000000',
      expectedDestinationMinor: '100000000',
      amountUsdCents: 1_000,
      sourceTxHash: '0xaxl_l2_src_1',
      quote: {},
      preparedPayload: {},
      quoteExpiresAt: '2026-12-26T16:00:00.000Z',
    });

    const awaitingRes = await signedTreasuryRequest(app, {
      method: 'GET',
      path: `/v1/treasury/transfers/${axlTransfer.transferId}?provider=true`,
    });
    expect(awaitingRes.status).toBe(200);
    expect(await awaitingRes.json()).toMatchObject({
      ok: true,
      liveTracking: { status: 'awaiting_l1_finality' },
    });

    gmpTrackStatus = 'executed';
    const executedRes = await signedTreasuryRequest(app, {
      method: 'GET',
      path: `/v1/treasury/transfers/${axlTransfer.transferId}?provider=true`,
    });
    expect(executedRes.status).toBe(200);
    expect(await executedRes.json()).toMatchObject({
      ok: true,
      liveTracking: { status: 'completed', destinationTxHash: '0xaxl_dst_1' },
    });
  });

  const sourceAddress = 'GAYF33NNNMI2Z6VNRFXQ64D4E4SF77PM46NW3ZUZEEU5X7FCHAZCMHKU';
  const sourceTxHash = 'a1'.repeat(32);
  const destinationTxHash = '0x' + 'b1'.repeat(32);
  const webhookSecret = 'dedicated-treasury-receipt-secret';
  const route = {
    workspaceId: DEMO_WORKSPACE_ID,
    customerId: DEMO_USER_ID,
    sourceChain: 'stellar-testnet',
    sourceAddress,
    destinationChain: 'base-sepolia',
    rail: 'cctp',
    asset: 'USDC',
  };
  const stageInput = {
    method: 'POST' as const,
    path: '/v1/treasury/transfers',
    body: {
      idempotencyKey: 'idem_e2e_rebal_1',
      sourceChain: 'stellar-testnet',
      destinationChain: 'base-sepolia',
      asset: 'USDC',
      amountMinor: '150000000',
      destinationAddress: EVM_DEST_ADDR,
    },
  };

  async function treasuryWorkspace(
    store: HarnessStore,
    submit: (request: Request) => Promise<Response>
  ) {
    await store.seedDemoWorkspace();
    const passkey = await createPasskeyFixture();
    await registerOperatorWallet(store, passkey);

    await store.upsertTreasuryPolicy({
      expectedPolicyVersion: 0,
      workspaceId: DEMO_WORKSPACE_ID,
      customerId: DEMO_USER_ID,
      environment: 'testnet',
      enabled: true,
      killSwitchEngaged: false,
      allowedRails: ['cctp', 'axelar'],
      allowedChains: ['stellar-testnet', 'base-sepolia'],
      allowedAssets: ['USDC'],
      allowedDestinations: [EVM_DEST_ADDR, STELLAR_G_ADDR],
      maxSingleTransferUsdCents: 25_000,
      maxDailyVolumeUsdCents: 50_000,
      maxWeeklyVolumeUsdCents: 150_000,
      updatedByUserId: DEMO_USER_ID,
    });

    const liveFetch = (async (input: RequestInfo | URL) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/v2/burn/USDC/fees/')) {
        return Response.json([
          { finalityThreshold: 1000, minimumFee: 4 },
          { finalityThreshold: 2000, minimumFee: 0 },
        ]);
      }
      if (url.includes('/v2/messages/27?transactionHash=')) {
        return Response.json({
          messages: [{ status: 'complete', eventNonce: '99', destinationTxHash: '0xdst_final_99' }],
        });
      }
      return new Response('not found', { status: 404 });
    }) as unknown as typeof fetch;

    const appNoSubmitter = serviceClient({
      store,
      hmacSecret: HMAC_SECRET,
      authSessionSecret: AUTH_SECRET,
      approvalPublicUrl: APPROVAL_ORIGIN,
      liveRpc: false,
      fetchImpl: liveFetch,
      now: () => FIXED_NOW,
    });

    const env = {
      TREASURY_SOURCE_SUBMITTER: {
        fetch: async (req: Request) => {
          if (new URL(req.url).pathname !== '/v1/estimates') return submit(req);
          const estimate = (await req.json()) as { requestHash: string };
          return Response.json({
            requestHash: estimate.requestHash,
            nativeGasFeeMinor: '24700',
            gasCostStroops: '24700',
            estimatedSeconds: 73,
          });
        },
      },
      TREASURY_WEBHOOK_SECRET: webhookSecret,
      TREASURY_ROUTES: JSON.stringify([route]),
    };
    const appWithSubmitter = {
      fetch: (request: Request) => appNoSubmitter.fetch(request, env),
      request: (path: string, init?: RequestInit) => appNoSubmitter.request(path, init, env),
    };
    return { appWithSubmitter, appNoSubmitter, passkey, env };
  }

  test('treasury staging binds operator costs and refuses unavailable, stale or excessive estimates', async () => {
    const store = createMemoryHarnessStore();
    const { appWithSubmitter, appNoSubmitter, env } = await treasuryWorkspace(store, async () => {
      throw Error('no broadcast expected');
    });
    const before = await store.listPendingApprovals(DEMO_WORKSPACE_ID, 'pending');
    const { idempotencyKey: _key, ...body } = stageInput.body;
    const request = { ...stageInput, path: '/v1/treasury/quote', body };
    const indicative = await signedTreasuryRequest(appNoSubmitter, request);
    const preview = await indicative.json();
    expect(preview).toMatchObject({
      quote: { nativeGasFeeStroopsOrWei: null, executionAvailable: false, estimatedSeconds: null },
      policyDecision: null,
    });
    expect(JSON.stringify(preview)).not.toMatch(/Live settlement|Policy check: .*Allowed/);
    const verified = await signedTreasuryRequest(appWithSubmitter, request);
    expect(await verified.json()).toMatchObject({
      quote: { nativeGasFeeStroopsOrWei: '24700', executionAvailable: true, estimatedSeconds: 73 },
      policyDecision: { allowed: true },
    });
    const capped = await signedTreasuryRequest(appNoSubmitter, {
      ...request,
      body: {
        ...body,
        sourceChain: 'base-sepolia',
        destinationChain: 'stellar-testnet',
        amountMinor: '250009999',
        destinationAddress: STELLAR_G_ADDR,
      },
    });
    expect(capped.status).toBe(400);
    const fetchEstimate = env.TREASURY_SOURCE_SUBMITTER.fetch;
    for (const override of [
      null,
      { requestHash: 'old' },
      { gasCostStroops: '0' },
      { nativeGasFeeMinor: '10' },
      { estimatedSeconds: -1 },
      { gasCostStroops: '90000000', nativeGasFeeMinor: '90000000' },
    ]) {
      env.TREASURY_SOURCE_SUBMITTER.fetch = async (req: Request) =>
        override === null
          ? new Response(null, { status: 503 })
          : Response.json({
              ...((await (await fetchEstimate(req)).json()) as object),
              ...override,
            });
      const res = await signedTreasuryRequest(appWithSubmitter, stageInput);
      expect(res.status).toBe(override?.gasCostStroops === '90000000' ? 403 : 503);
    }
    expect(await store.listTreasuryTransfers(DEMO_WORKSPACE_ID)).toHaveLength(0);
    expect(await store.listPendingApprovals(DEMO_WORKSPACE_ID, 'pending')).toEqual(before);
  });

  test('only offers approvals for a configured operator treasury route', async () => {
    const store = createMemoryHarnessStore();
    const { appNoSubmitter, appWithSubmitter } = await treasuryWorkspace(store, async () => {
      throw Error('must never submit');
    });
    const unconfigured = await signedTreasuryRequest(appNoSubmitter, stageInput);
    expect(unconfigured.status).toBe(503);
    expect(await unconfigured.json()).toMatchObject({ code: 'PROVIDER_NOT_CONFIGURED' });
    const policy = await signedTreasuryRequest(appNoSubmitter, {
      method: 'GET',
      path: '/v1/treasury/policy',
    });
    expect(await policy.json()).toMatchObject({
      railReadiness: [
        { rail: 'cctp', ready: false },
        { rail: 'layerzero', ready: false },
        { rail: 'axelar', ready: false },
      ],
    });
    await Promise.all(
      [
        { amountUsdCents: 1 },
        { sourceAddress: STELLAR_G_ADDR },
        { sourceDecimals: 2 },
        { customerId: 'other' },
      ].map(async (tampered) => {
        const refused = await signedTreasuryRequest(appWithSubmitter, {
          ...stageInput,
          body: { ...stageInput.body, ...tampered },
        });
        expect([400, 403]).toContain(refused.status);
      })
    );
    expect(await store.listTreasuryTransfers(DEMO_WORKSPACE_ID)).toHaveLength(0);
  });

  test('a service address linked to customer wallets is never an available operator route', async () => {
    const store = createMemoryHarnessStore();
    const { appWithSubmitter } = await treasuryWorkspace(store, async () => {
      throw Error('must never submit');
    });
    const wallet = (await store.getCustomerWallet(DEMO_USER_ID))!;
    async function linkAndCheck(customerId: string) {
      await store.upsertCustomerWallet({
        ...wallet,
        customerId,
        whatsappUserId: null,
        stellarAddress: sourceAddress,
      });
      const policy = await signedTreasuryRequest(appWithSubmitter, {
        method: 'GET',
        path: '/v1/treasury/policy',
      });
      expect(await policy.json()).toMatchObject({
        railReadiness: [
          { rail: 'cctp', ready: false },
          { rail: 'layerzero', ready: false },
          { rail: 'axelar', ready: false },
        ],
      });
      expect((await signedTreasuryRequest(appWithSubmitter, stageInput)).status).toBe(503);
    }
    await linkAndCheck('customer1');
    await linkAndCheck('customer2');
    expect(await store.listTreasuryTransfers(DEMO_WORKSPACE_ID)).toHaveLength(0);
  });

  async function approvedTransfer(
    store: HarnessStore,
    submit: (request: Request) => Promise<Response>,
    inbound = false,
    finalityPreference: 'standard' | 'fast' = 'standard'
  ) {
    const { appWithSubmitter, appNoSubmitter, passkey, env } = await treasuryWorkspace(
      store,
      submit
    );
    const inboundRoute = {
      ...route,
      sourceChain: 'base-sepolia',
      destinationChain: 'stellar-testnet',
      sourceAddress: EVM_DEST_ADDR,
    };
    if (inbound) env.TREASURY_ROUTES = JSON.stringify([inboundRoute]);
    const input = inbound
      ? {
          ...stageInput,
          body: {
            ...stageInput.body,
            sourceChain: inboundRoute.sourceChain,
            destinationChain: inboundRoute.destinationChain,
            amountMinor: '15000000',
            destinationAddress: STELLAR_G_ADDR,
            finalityPreference,
          },
        }
      : stageInput;
    const stageRes = await signedTreasuryRequest(appWithSubmitter, input);
    expect(stageRes.status).toBe(201);
    const staged = (await stageRes.json()) as {
      transferId: string;
      approval: { id: string; actionType: string; status: string };
      elicitation: { url: string; intentId: string };
    };
    expect(staged.approval.actionType).toBe('wallet.execute_treasury_transfer');
    expect(staged.approval.status).toBe('pending');
    expect((await store.getTreasuryPolicy(DEMO_WORKSPACE_ID))?.dailySpentUsdCents).toBe(0);

    const replayRes = await signedTreasuryRequest(appWithSubmitter, input);
    expect(replayRes.status).toBe(200);
    expect(await replayRes.json()).toMatchObject({
      ok: true,
      idempotentReplay: true,
      transferId: staged.transferId,
    });

    const parsedApprovalUrl = new URL(staged.elicitation.url);
    const approvePageRes = await appNoSubmitter.request(
      `${parsedApprovalUrl.pathname}${parsedApprovalUrl.search}`
    );
    expect(approvePageRes.status).toBe(200);
    expect(approvePageRes.headers.get('x-frame-options')).toBe('DENY');
    const approveHtml = await approvePageRes.text();
    expect(approveHtml).toContain('Confirm treasury rebalance');
    if (inbound && finalityPreference === 'fast') {
      expect(approveHtml).toContain('14.994');
      expect(approveHtml).toContain('0.006');
    }
    expect(approveHtml).toContain('Account ending ' + input.body.destinationAddress.slice(-6));
    expect(() => assertFiatCustomerCopy(extractVisibleHtmlText(approveHtml))).not.toThrow();

    const prematureExec = await signedTreasuryRequest(appNoSubmitter, {
      method: 'POST',
      path: `/v1/treasury/transfers/${staged.transferId}/execute`,
    });
    expect(prematureExec.status).toBe(409);
    expect(await prematureExec.json()).toMatchObject({
      ok: false,
      code: 'TREASURY_TRANSFER_NOT_APPROVED',
    });

    const token = parsedApprovalUrl.searchParams.get('token')!;
    const storedSession = await store.getWalletApprovalSession(staged.elicitation.intentId);
    const intentHash = String(storedSession!.prepared['intentHash']);
    const passkeyProof = await signWebAuthnIntent({
      fixture: passkey,
      intentHash,
      signCount: 5,
    });
    const authorizeRes = await appNoSubmitter.request(
      `/v1/approvals/${staged.elicitation.intentId}/authorize`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          token,
          customerId: DEMO_USER_ID,
          decision: 'approved',
          passkeyProof,
        }),
      }
    );
    expect(authorizeRes.status, await authorizeRes.clone().text()).toBe(200);
    expect((await store.getTreasuryTransfer(staged.transferId))?.status).toBe('approved');

    const execute = () =>
      signedTreasuryRequest(appWithSubmitter, {
        method: 'POST',
        path: '/v1/treasury/transfers/' + staged.transferId + '/execute',
      });
    return { appWithSubmitter, appNoSubmitter, execute, staged, env, intentHash };
  }

  test('an operator signs exact treasury terms and submitted funds stay pending until confirmation', async () => {
    const store = createMemoryHarnessStore();
    const submissions: Request[] = [];
    const { appNoSubmitter, appWithSubmitter, execute, staged, intentHash } =
      await approvedTransfer(store, async (request) => {
        submissions.push(request);
        const cmd = (await request.clone().json()) as Record<string, unknown>;
        return Response.json({
          status: 'submitted',
          transferId: cmd['transferId'],
          termsHash: cmd['termsHash'],
          sourceTxHash,
          externalMessageId: 'msg_01',
        });
      });
    expect(submissions).toHaveLength(0);
    const failClosedExec = await signedTreasuryRequest(appNoSubmitter, {
      method: 'POST',
      path: `/v1/treasury/transfers/${staged.transferId}/execute`,
    });
    expect(failClosedExec.status).toBe(503);
    expect(await failClosedExec.json()).toMatchObject({
      ok: false,
      code: 'PROVIDER_NOT_CONFIGURED',
      budgetConsumed: false,
    });
    expect((await store.getTreasuryPolicy(DEMO_WORKSPACE_ID))?.dailySpentUsdCents).toBe(0);
    expect((await store.getTreasuryTransfer(staged.transferId))?.budgetConsumed).toBe(false);

    const concurrent = await Promise.all([execute(), execute()]);
    expect(new Set(concurrent.map((r) => r.status))).toEqual(new Set([200, 409]));
    expect(submissions).toHaveLength(1);
    expect(submissions[0]!.headers.get('Idempotency-Key')).toBe(staged.transferId);
    expect(await submissions[0]!.json()).toMatchObject({
      ...route,
      transferId: staged.transferId,
      intentHash,
      approvalId: staged.approval.id,
      idempotencyKey: stageInput.body.idempotencyKey,
      amountSourceMinor: '150000000',
      expectedDestinationMinor: '15000000',
      destinationAddress: EVM_DEST_ADDR,
      preparedPayload: { sourceDomain: 27 },
    });
    const execRes = concurrent.find((r) => r.ok)!;
    expect(await execRes.json()).toMatchObject({
      ok: true,
      sourceTxHash,
      transfer: { status: 'source_submitted', budgetConsumed: true },
    });
    const postBurnRelease = await store.releaseTreasuryPolicyBudgetPreBurn({
      workspaceId: DEMO_WORKSPACE_ID,
      transferId: staged.transferId,
      nowIso: FIXED_NOW.toISOString(),
    });
    expect(postBurnRelease).toBe(false);
    expect((await store.getTreasuryPolicy(DEMO_WORKSPACE_ID))?.dailySpentUsdCents).toBe(1_500);

    const cashflowEvents = await store.listWalletCashflowEvents({
      customerId: DEMO_USER_ID,
      fromMs: FIXED_NOW.getTime() - 60_000,
      toMs: FIXED_NOW.getTime() + 60_000,
    });

    expect(cashflowEvents.filter((e) => e.txHash === sourceTxHash)).toHaveLength(0);
    const webhookBody = JSON.stringify({
      network: 'stellar-testnet',
      events: [
        {
          txHash: '0xaxelar_inbound_01',
          asset: 'USDC',
          amountMinor: '50000000',
          senderAddress: 'CC7LAC4S7KAPIM26WKWFSOXWLNLSG7EXTC2EVY2H2UPKSTX3Z2A7M5YP',
          recipientAddress: STELLAR_G_ADDR,
          timestamp: FIXED_NOW.toISOString(),
        },
        {
          txHash: '0xlz_inbound_01',
          asset: 'USDC',
          amountMinor: '50000000',
          senderAddress: 'CBOWOLFSDM5PZXNFIVDMP5NZ7U2GSIHED6H6R446QOHF266XINKUMMF6',
          recipientAddress: STELLAR_G_ADDR,
          timestamp: FIXED_NOW.toISOString(),
        },
      ],
    });
    const webhookSig = await signHmacPayload(webhookBody, HMAC_SECRET, FIXED_NOW_SECS);
    const webhookRes = await appWithSubmitter.request('/v1/webhooks/stellar-events', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [HARNESS_SIGNATURE_HEADER]: webhookSig.header,
      },
      body: webhookBody,
    });
    expect(webhookRes.status).toBe(200);
    const updatedCashflow = await store.listWalletCashflowEvents({
      customerId: DEMO_USER_ID,
      fromMs: FIXED_NOW.getTime() - 60_000,
      toMs: FIXED_NOW.getTime() + 60_000,
    });
    expect(updatedCashflow.find((e) => e.txHash === '0xaxelar_inbound_01')?.kind).toBe(
      'swap_neutral'
    );
    expect(updatedCashflow.find((e) => e.txHash === '0xlz_inbound_01')?.kind).toBe('swap_neutral');

    const rwToken = await testMcpToken(
      store,
      {
        sub: DEMO_USER_ID,
        workspaceId: DEMO_WORKSPACE_ID,
        scope: 'workspace',
        readOnly: false,
        ttlSeconds: 300,
      },
      AUTH_SECRET,
      FIXED_NOW_SECS
    );

    const mcpQuoteRes = await appWithSubmitter.request('/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${rwToken.token}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'execute_read',
          arguments: {
            tool: 'wallet.treasury_read',
            argsJson: JSON.stringify({
              action: 'quote',
              sourceChain: 'stellar-testnet',
              destinationChain: 'base-sepolia',
              asset: 'USDC',
              amountMinor: '100000000',
              destinationAddress: EVM_DEST_ADDR,
            }),
          },
        },
      }),
    });
    expect(mcpQuoteRes.status).toBe(200);
    const mcpQuoteJson = (await mcpQuoteRes.json()) as {
      result: { isError: boolean; content: Array<{ text: string }> };
    };
    expect(mcpQuoteJson.result.isError).toBe(false);
    expect(JSON.parse(mcpQuoteJson.result.content[0]!.text)).toMatchObject({
      action: 'quote',
      selectedRail: 'cctp',
    });

    const mcpPolicyRes = await appWithSubmitter.request('/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${rwToken.token}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'resources/read',
        params: { uri: 'pasillo://treasury/policy' },
      }),
    });
    expect(mcpPolicyRes.status).toBe(200);
    const mcpPolicyBody = (await mcpPolicyRes.json()) as {
      result: { contents: Array<{ mimeType: string; text: string }> };
    };
    expect(mcpPolicyBody.result.contents[0]!.mimeType).toBe('application/json');
    expect(JSON.parse(mcpPolicyBody.result.contents[0]!.text)).toMatchObject({
      configured: true,
      usage: { dailySpentUsdCents: 1_500 },
    });

    const mcpPlanHtmlRes = await appWithSubmitter.request('/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${rwToken.token}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'resources/read',
        params: { uri: 'ui://pasillo/treasury-plan' },
      }),
    });
    expect(mcpPlanHtmlRes.status).toBe(200);
    const mcpPlanBody = (await mcpPlanHtmlRes.json()) as {
      result: { contents: Array<{ mimeType: string; text: string }> };
    };
    expect(mcpPlanBody.result.contents[0]!.mimeType).toBe(MCP_APP_HTML_MIME_TYPE);
    expect(mcpPlanBody.result.contents[0]!.text).toContain('Cross-Chain Treasury Status');
  });

  async function webhook(
    app: { request: (path: string, init: RequestInit) => Promise<Response> | Response },
    payload: unknown,
    secret = webhookSecret,
    path = '/v1/webhooks/treasury'
  ) {
    const body = JSON.stringify(payload);
    const { header } = await signHmacPayload(body, secret, FIXED_NOW_SECS);
    return app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [HARNESS_SIGNATURE_HEADER]: header },
      body,
    });
  }

  function operatorReceipt(
    transferId: string,
    termsHash: string,
    leg: 'source' | 'destination' = 'source'
  ) {
    const source = leg === 'source';
    return {
      workspaceId: DEMO_WORKSPACE_ID,
      transferId,
      termsHash,
      leg,
      sourceTxHash,
      status: 'confirmed',
      network: source ? 'stellar-testnet' : 'base-sepolia',
      asset: 'USDC',
      address: source ? sourceAddress : EVM_DEST_ADDR,
      amountMinor: source ? '150000000' : '15000000',
      txHash: source ? sourceTxHash : destinationTxHash,
      blockOrLedger: source ? 51 : 91,
      logIndex: 3,
      blockHash: source ? 'c1'.repeat(32) : '0x' + 'd1'.repeat(32),
      occurredAtMs: FIXED_NOW.getTime(),
    };
  }

  async function eventRows(store: HarnessStore) {
    return store.listWalletCashflowByTransaction({
      network: 'stellar-testnet',
      txHash: sourceTxHash,
      customerId: DEMO_USER_ID,
    });
  }

  for (const [label, createStore] of [
    ['memory', createMemoryHarnessStore],
    ['D1', createSqliteHarnessStore],
  ] as const) {
    test(
      label +
        ' uses the destination amount within a signed fast fee cap through replay and re-inclusion',
      async () => {
        const store = createStore();
        try {
          let termsHash = '';
          const { execute, staged, appWithSubmitter } = await approvedTransfer(
            store,
            async (req) => {
              const command = (await req.json()) as { transferId: string; termsHash: string };
              termsHash = command.termsHash;
              return Response.json({
                status: 'confirmed',
                sourceTxHash: destinationTxHash,
                transferId: command.transferId,
                termsHash,
                blockOrLedger: 71,
              });
            },
            true,
            'fast'
          );
          expect((await execute()).status).toBe(200);
          const record = () => store.getTreasuryTransfer(staged.transferId);
          expect(await record()).toMatchObject({ expectedDestinationMinor: '149940000' });
          const arrival = {
            ...operatorReceipt(staged.transferId, termsHash),
            leg: 'destination',
            address: STELLAR_G_ADDR,
            sourceTxHash: destinationTxHash,
            amountMinor: '149940000',
          };
          const push = (override: object = {}) =>
            webhook(appWithSubmitter, { ...arrival, ...override }).then((r) => r.status);
          for (const amountMinor of ['149939990', '149940001', '150000010'])
            expect(await push({ amountMinor })).toBe(409);
          expect(await push()).toBe(200);
          expect(await push()).toBe(200);
          expect(await record()).toMatchObject({
            status: 'completed',
            actualDestinationMinor: '149940000',
          });
          expect(await eventRows(store)).toMatchObject([
            { amountMinor: '149940000', amountDisplayCents: 1499, amountUsdCents: 1499 },
          ]);
          expect(await push({ amountMinor: '150000000' })).toBe(409);
          expect(await push({ status: 'removed' })).toBe(200);
          expect(await push()).toBe(200);
          expect(await record()).toMatchObject({
            status: 'destination_pending_relay',
            actualDestinationMinor: null,
          });
          expect(await eventRows(store)).toHaveLength(0);
          const cheaper = {
            amountMinor: '149990000',
            blockOrLedger: 52,
            blockHash: 'c2'.repeat(32),
          };
          expect(await push(cheaper)).toBe(200);
          expect(await push({ status: 'removed' })).toBe(200);
          expect(await record()).toMatchObject({
            status: 'completed',
            expectedDestinationMinor: '149940000',
            actualDestinationMinor: '149990000',
          });
          expect(await eventRows(store)).toMatchObject([
            { amountMinor: '149990000', amountDisplayCents: 1500, amountUsdCents: 1500 },
          ]);
        } finally {
          if ('close' in store && typeof store.close === 'function') store.close();
        }
      }
    );
    test(
      label + ' holds an uncertain submission and reconciles only exact signed receipts',
      async () => {
        const store = createStore();
        try {
          let termsHash = '';
          let calls = 0;
          const { execute, staged, appWithSubmitter } = await approvedTransfer(
            store,
            async (request) => {
              calls += 1;
              termsHash = ((await request.json()) as { termsHash: string }).termsHash;
              throw Error('private signer details');
            }
          );
          const first = await execute();
          expect(first.status, await first.clone().text()).toBe(502);
          expect(await first.json()).toMatchObject({
            code: 'TREASURY_SUBMISSION_UNCERTAIN',
            budgetConsumed: true,
          });
          expect((await execute()).status).toBe(409);
          expect(calls).toBe(1);
          const transferId = staged.transferId;
          const locked = () => store.getTreasuryTransfer(transferId);
          expect(
            await store.releaseTreasuryPolicyBudgetPreBurn({
              transferId,
              workspaceId: DEMO_WORKSPACE_ID,
            })
          ).toBe(false);
          expect((await store.getTreasuryPolicy(DEMO_WORKSPACE_ID))?.dailySpentUsdCents).toBe(1500);
          const source = operatorReceipt(transferId, termsHash);
          const destination = operatorReceipt(transferId, termsHash, 'destination');
          expect((await webhook(appWithSubmitter, source, HMAC_SECRET)).status).toBe(401);
          await Promise.all(
            [
              { workspaceId: 'other' },
              { amountMinor: '1' },
              { address: STELLAR_G_ADDR },
              { termsHash: 'f'.repeat(64) },
              { asset: 'EURC' },
              { network: 'stellar-mainnet' },
            ].map(async (mismatch) => {
              expect((await webhook(appWithSubmitter, { ...source, ...mismatch })).status).toBe(
                409
              );
            })
          );
          expect(await eventRows(store)).toHaveLength(0);
          expect((await webhook(appWithSubmitter, destination)).status).toBe(200);
          expect(await locked()).toMatchObject({ status: 'source_submitted', completedAt: null });
          expect(await eventRows(store)).toHaveLength(0);
          const deliveries = await Promise.all([
            webhook(appWithSubmitter, source),
            webhook(appWithSubmitter, source),
          ]);
          expect(deliveries.map((r) => r.status)).toEqual([200, 200]);
          expect(await locked()).toMatchObject({
            status: 'completed',
            actualDestinationMinor: '15000000',
            sourceTxHash,
            destinationTxHash,
          });
          const settled = await locked();
          expect(await eventRows(store)).toMatchObject([
            {
              kind: 'swap_neutral',
              provenance: 'treasury_rebalance',
              amountUsdCents: 1500,
              logIndex: 3,
            },
          ]);
          expect((await webhook(appWithSubmitter, source)).status).toBe(200);
          expect(await locked()).toEqual(settled);
          expect(
            (await webhook(appWithSubmitter, { ...destination, status: 'removed' })).status
          ).toBe(200);
          expect(await locked()).toMatchObject({
            status: 'destination_pending_relay',
            actualDestinationMinor: null,
            completedAt: null,
          });
          expect((await webhook(appWithSubmitter, destination)).status).toBe(200);
          expect((await locked())?.status).toBe('destination_pending_relay');
          expect(
            (
              await webhook(appWithSubmitter, {
                ...destination,
                blockOrLedger: 92,
                blockHash: '0x' + 'e1'.repeat(32),
              })
            ).status
          ).toBe(200);
          expect((await locked())?.status).toBe('completed');
          expect((await webhook(appWithSubmitter, { ...source, status: 'removed' })).status).toBe(
            200
          );
          expect(await eventRows(store)).toHaveLength(0);
          expect(await locked()).toMatchObject({
            status: 'source_submitted',
            errorCode: 'TREASURY_SOURCE_REMOVED',
            completedAt: null,
          });
          expect((await webhook(appWithSubmitter, source)).status).toBe(200);
          expect(await eventRows(store)).toHaveLength(0);
          expect(
            (
              await webhook(appWithSubmitter, {
                ...source,
                blockOrLedger: 52,
                blockHash: 'c2'.repeat(32),
              })
            ).status
          ).toBe(200);
          expect(await eventRows(store)).toMatchObject([{ blockOrLedger: 52 }]);
          expect((await webhook(appWithSubmitter, { ...source, status: 'removed' })).status).toBe(
            200
          );
          expect((await locked())?.status).toBe('completed');
          expect((await execute()).status).toBe(409);
          expect(calls).toBe(1);
        } finally {
          if ('close' in store && typeof store.close === 'function') store.close();
        }
      }
    );
  }

  test('Stellar notifications verify the operator, bridge, amount and exact log before changing confirmed cashflow', async () => {
    const store = createMemoryHarnessStore();
    const { execute, staged, appWithSubmitter } = await approvedTransfer(store, async (request) => {
      const { transferId, termsHash } = (await request.json()) as {
        transferId: string;
        termsHash: string;
      };
      return Response.json({ status: 'submitted', sourceTxHash, transferId, termsHash });
    });
    expect((await execute()).status).toBe(200);
    const event = {
      senderAddress: sourceAddress,
      recipientAddress: TREASURY_CHAIN_REGISTRY['stellar-testnet'].cctp!.tokenMessenger,
      txHash: sourceTxHash,
      ledger: 89,
      logIndex: 1,
      asset: 'USDC',
      amountMinor: '150000000',
      timestamp: FIXED_NOW.toISOString(),
    };
    const push = (changes: Record<string, unknown>) =>
      webhook(
        appWithSubmitter,
        {
          network: 'stellar-testnet',
          events: [{ ...event, ...changes }],
        },
        HMAC_SECRET,
        '/v1/webhooks/stellar-events'
      );
    await Promise.all(
      [
        { amountMinor: '1' },
        { senderAddress: STELLAR_C_ADDR },
        { recipientAddress: STELLAR_C_ADDR },
        { asset: 'EURC' },
      ].map(async (wrong) => {
        expect((await push(wrong)).status).toBe(200);
      })
    );
    expect(await eventRows(store)).toHaveLength(0);
    expect((await push({})).status).toBe(200);
    expect((await store.getTreasuryTransfer(staged.transferId))?.status).toBe(
      'attesting_or_verifying'
    );
    expect((await push({})).status).toBe(200);
    expect(await eventRows(store)).toMatchObject([{ blockOrLedger: 89, logIndex: 1 }]);
    expect((await push({ removed: true, logIndex: 2 })).status).toBe(200);
    expect(await eventRows(store)).toHaveLength(1);
    expect((await push({ removed: true })).status).toBe(200);
    expect(await eventRows(store)).toHaveLength(0);
    expect((await store.getTreasuryTransfer(staged.transferId))?.errorCode).toBe(
      'TREASURY_SOURCE_REMOVED'
    );
    expect((await push({})).status).toBe(200);
    expect(await eventRows(store)).toHaveLength(0);
    expect((await push({ ledger: 90 })).status).toBe(200);
    expect(await eventRows(store)).toMatchObject([{ blockOrLedger: 90 }]);
  });

  test('explicit source confirmation with ledger evidence posts one neutral entry but does not imply destination delivery', async () => {
    const store = createMemoryHarnessStore();
    const { execute, staged } = await approvedTransfer(store, async (request) => {
      const { transferId, termsHash } = (await request.json()) as {
        transferId: string;
        termsHash: string;
      };
      return Response.json({
        status: 'confirmed',
        sourceTxHash,
        transferId,
        termsHash,
        blockOrLedger: 71,
        logIndex: 2,
      });
    });
    expect((await execute()).status).toBe(200);
    expect(await store.getTreasuryTransfer(staged.transferId)).toMatchObject({
      status: 'attesting_or_verifying',
      completedAt: null,
    });
    expect(await eventRows(store)).toMatchObject([
      { blockOrLedger: 71, logIndex: 2, kind: 'swap_neutral', direction: 'self' },
    ]);
  });

  test('indexed evidence refines a signer receipt and unrelated log removals are ignored', async () => {
    const store = createMemoryHarnessStore();
    const { execute, staged, appWithSubmitter } = await approvedTransfer(store, async (request) => {
      const { transferId, termsHash } = (await request.json()) as {
        transferId: string;
        termsHash: string;
      };
      return Response.json({
        status: 'confirmed',
        sourceTxHash,
        transferId,
        termsHash,
        blockOrLedger: 71,
      });
    });
    expect((await execute()).status).toBe(200);
    expect(await eventRows(store)).toMatchObject([{ blockOrLedger: 71, logIndex: -1 }]);
    const push = (changes: Record<string, unknown>) =>
      webhook(
        appWithSubmitter,
        {
          network: 'stellar-testnet',
          events: [
            {
              senderAddress: sourceAddress,
              recipientAddress: TREASURY_CHAIN_REGISTRY['stellar-testnet'].cctp!.tokenMessenger,
              txHash: sourceTxHash,
              ledger: 71,
              logIndex: 2,
              asset: 'USDC',
              amountMinor: '150000000',
              timestamp: FIXED_NOW.toISOString(),
              ...changes,
            },
          ],
        },
        HMAC_SECRET,
        '/v1/webhooks/stellar-events'
      );
    expect((await push({})).status).toBe(200);
    expect(await eventRows(store)).toMatchObject([{ blockOrLedger: 71, logIndex: 2 }]);
    expect((await push({ removed: true, logIndex: 3 })).status).toBe(200);
    expect(await eventRows(store)).toHaveLength(1);
    expect((await store.getTreasuryTransfer(staged.transferId))?.status).toBe(
      'attesting_or_verifying'
    );
    expect((await push({ removed: true })).status).toBe(200);
    expect(await eventRows(store)).toHaveLength(0);
  });

  test('confirmation delivered before the submit response stays authoritative', async () => {
    const store = createMemoryHarnessStore();
    const { execute, staged, appWithSubmitter } = await approvedTransfer(store, async (request) => {
      const { transferId, termsHash } = (await request.json()) as {
        transferId: string;
        termsHash: string;
      };
      expect((await webhook(appWithSubmitter, operatorReceipt(transferId, termsHash))).status).toBe(
        200
      );
      return Response.json({ status: 'submitted', sourceTxHash, transferId, termsHash });
    });
    const response = await execute();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ transfer: { status: 'attesting_or_verifying' } });
    expect((await store.getTreasuryTransfer(staged.transferId))?.status).toBe(
      'attesting_or_verifying'
    );
    expect(await eventRows(store)).toHaveLength(1);
  });

  test('a transfer into Stellar uses only its verified destination receipt for the wallet ledger', async () => {
    const store = createMemoryHarnessStore();
    let termsHash = '';
    const { execute, staged, appWithSubmitter } = await approvedTransfer(
      store,
      async (request) => {
        const command = (await request.json()) as { transferId: string; termsHash: string };
        termsHash = command.termsHash;
        return Response.json({
          status: 'confirmed',
          sourceTxHash: destinationTxHash,
          transferId: command.transferId,
          termsHash,
          blockOrLedger: 71,
        });
      },
      true
    );
    expect((await execute()).status).toBe(200);
    expect(await eventRows(store)).toHaveLength(0);
    const arrival = {
      ...operatorReceipt(staged.transferId, termsHash),
      leg: 'destination',
      address: STELLAR_G_ADDR,
      sourceTxHash: destinationTxHash,
    };
    expect((await webhook(appWithSubmitter, arrival)).status).toBe(200);
    expect((await store.getTreasuryTransfer(staged.transferId))?.status).toBe('completed');
    expect(await eventRows(store)).toMatchObject([
      { kind: 'swap_neutral', amountMinor: '150000000', referenceId: staged.transferId },
    ]);
    expect((await webhook(appWithSubmitter, { ...arrival, status: 'removed' })).status).toBe(200);
    expect(await eventRows(store)).toHaveLength(0);
  });

  test('passkey approval cannot be reused with different provider instructions', async () => {
    const store = createMemoryHarnessStore();
    let submitted = false;
    const { execute, staged } = await approvedTransfer(store, async () => {
      submitted = true;
      throw Error('Unexpected submit');
    });
    const transfer = (await store.getTreasuryTransfer(staged.transferId))!;
    await store.saveTreasuryTransfer({
      ...transfer,
      preparedPayload: { ...transfer.preparedPayload, destinationDomain: 42 },
    });
    const refusal = await execute();
    expect(refusal.status).toBe(409);
    expect(await refusal.json()).toMatchObject({ code: 'TREASURY_APPROVAL_MISMATCH' });
    expect(submitted).toBe(false);
    expect((await store.getTreasuryPolicy(DEMO_WORKSPACE_ID))?.dailySpentUsdCents).toBe(0);
  });

  test('a model credential cannot execute a signed transfer and stale policy approval cannot spend', async () => {
    const store = createMemoryHarnessStore();
    let calls = 0;
    const { staged, execute, appWithSubmitter } = await approvedTransfer(store, async () => {
      calls += 1;
      throw Error('unexpected submission');
    });
    const { token } = await testMcpToken(
      store,
      {
        sub: DEMO_USER_ID,
        workspaceId: DEMO_WORKSPACE_ID,
        scope: 'workspace',
        readOnly: false,
        ttlSeconds: 300,
      },
      AUTH_SECRET,
      FIXED_NOW_SECS
    );
    const path = '/v1/treasury/transfers/' + staged.transferId + '/execute';
    const blocked = await appWithSubmitter.request(path, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token },
    });
    expect(blocked.status).toBe(403);
    expect(
      (
        await signedTreasuryRequest(appWithSubmitter, {
          method: 'POST',
          path,
          body: { amountSourceMinor: '1' },
        })
      ).status
    ).toBe(400);
    const mismatch = await signedTreasuryRequest(appWithSubmitter, {
      ...stageInput,
      body: { ...stageInput.body, amountMinor: '250000000' },
    });
    expect(mismatch.status).toBe(409);
    await store.upsertTreasuryPolicy({
      expectedPolicyVersion: 1,
      ...(await store.getTreasuryPolicy(DEMO_WORKSPACE_ID))!,
      allowedDestinations: [],
    });
    const stale = await execute();
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: 'TREASURY_POLICY_CHANGED' });
    expect(calls).toBe(0);
    expect((await store.getTreasuryPolicy(DEMO_WORKSPACE_ID))?.dailySpentUsdCents).toBe(0);
  });

  test('a failed source receipt never reports a successful transfer', async () => {
    const store = createMemoryHarnessStore();
    const { execute, staged } = await approvedTransfer(store, async (request) => {
      const { transferId, termsHash } = (await request.json()) as {
        transferId: string;
        termsHash: string;
      };
      return Response.json({
        status: 'failed',
        sourceTxHash,
        transferId,
        termsHash,
        blockOrLedger: 71,
        logIndex: 2,
      });
    });
    const response = await execute();
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ ok: false, code: 'TREASURY_SOURCE_FAILED' });
    expect(await store.getTreasuryTransfer(staged.transferId)).toMatchObject({
      status: 'failed',
      completedAt: null,
    });
    expect(await eventRows(store)).toHaveLength(0);
    expect((await execute()).status).toBe(409);
  });

  for (const invalid of [
    { blockOrLedger: null },
    { termsHash: 'ff'.repeat(32) },
    { sourceTxHash: 'not-a-hash' },
    { transferId: 'different_transfer' },
    { status: 'complete' },
  ]) {
    test(
      'invalid signer ' +
        Object.keys(invalid)[0] +
        ' keeps the budget locked without posting cash flow',
      async () => {
        const store = createMemoryHarnessStore();
        let submissions = 0;
        const { execute, staged } = await approvedTransfer(store, async (request) => {
          submissions += 1;
          const { transferId, termsHash } = (await request.json()) as {
            transferId: string;
            termsHash: string;
          };
          return Response.json({
            status: 'confirmed',
            sourceTxHash,
            transferId,
            termsHash,
            blockOrLedger: 71,
            logIndex: 2,
            ...invalid,
          });
        });
        expect((await execute()).status).toBe(502);
        expect((await execute()).status).toBe(409);
        expect(submissions).toBe(1);
        expect(await store.getTreasuryTransfer(staged.transferId)).toMatchObject({
          budgetConsumed: true,
          errorCode: 'TREASURY_SUBMISSION_UNCERTAIN',
        });
        expect(await eventRows(store)).toHaveLength(0);
      }
    );
  }
});
