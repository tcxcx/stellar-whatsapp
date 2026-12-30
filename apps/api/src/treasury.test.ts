import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  createMemoryHarnessStore,
  DEMO_USER_ID,
  DEMO_WORKSPACE_ID,
  type HarnessStore,
} from '@stellar-whatsapp/db';
import { createSqliteHarnessStore } from '@stellar-whatsapp/db/sqlite';
import { HARNESS_SIGNATURE_HEADER, signHmacPayload } from '@stellar-whatsapp/harness';
import { MCP_APP_HTML_MIME_TYPE } from '@stellar-whatsapp/ui/mcp-app-html';
import { TREASURY_CHAIN_REGISTRY, type TreasuryPolicyConfig } from '@stellar-whatsapp/wallet-core';
import { assertFiatCustomerCopy, extractVisibleHtmlText } from './approval/pages';
import { testMcpToken } from './testing/mcp-client';
import { serviceClient } from './testing/service-client';
import {
  APPROVAL_ORIGIN,
  AUTH_SECRET,
  createPasskeyFixture,
  HMAC_SECRET,
  openTreasury,
  ownerWallet,
  registerOperatorWallet,
  signedTreasuryRequest as signedRequest,
  signWebAuthnIntent,
} from './testing/treasury';
import { computeTreasuryPolicyIntentHash, createTreasuryApp } from './treasury';

const FIXED_NOW = new Date('2026-12-26T15:00:00.000Z');
const FIXED_NOW_SECS = Math.floor(FIXED_NOW.getTime() / 1000);

const STELLAR_G_ADDR = ownerWallet.stellar;
const EVM_DEST_ADDR = '0x1111111111111111111111111111111111111111';
const EVM_SRC_ADDR = ownerWallet.evm;
const VALID_ITS_TOKEN_ID = `0x${'ab'.repeat(32)}`;

const signedTreasuryRequest: typeof signedRequest = (app, input) =>
  signedRequest(app, { now: FIXED_NOW, ...input });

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

describe('the treasury API', () => {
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
            const dollars = (amount: string) =>
              ({
                en: `$${amount} USD`,
                es: `$${amount.replace('.', ',')} USD`,
                pt: `$${amount.replace('.', ',')} USD`,
                ar: `$${amount} USD`,
              })[lang];
            for (const value of [
              weekly,
              freeze,
              destinations,
              outside,
              dollars('25.00'),
              dollars('50.00'),
              dollars('150.00'),
              '1.25%',
              dollars('0.42'),
              '934561',
              '135',
              'Circle',
              'LayerZero',
              'Axelar',
              'Stellar · ',
              'Base Sepolia · ',
              'Circle USD',
              'Circle EUR',
              '111111',
              '24WQ4N',
              'first-verifier',
              'second-verifier',
              'ababab',
            ])
              expect(visible).toContain(value);
            expect(visible).not.toMatch(/0x[a-f\d]{16}/i);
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
});

describe('a treasury that can send', () => {
  let lab: Awaited<ReturnType<typeof openTreasury>>;
  beforeEach(async () => {
    lab = await openTreasury();
  });
  afterEach(() => lab.close());

  const route = { sourceChain: 'stellar-testnet', destinationChain: 'arc-testnet', asset: 'USDC' };
  const back = { sourceChain: 'arc-testnet', destinationChain: 'stellar-testnet' };
  const quote = (change: Record<string, unknown> = {}) =>
    lab.request('POST', '/v1/treasury/quote', { ...route, amountUsdCents: 1_500, ...change });
  const broadcasts = () =>
    (['stellar-testnet', 'arc-testnet'] as const).flatMap(
      (network) => lab.world.network(network).broadcasts
    );
  const untouched = async () => {
    expect(await lab.store.listTreasuryTransfers(DEMO_WORKSPACE_ID)).toHaveLength(0);
    expect(broadcasts()).toHaveLength(0);
    expect(await lab.spent()).toBe(0);
  };

  test('is priced both ways from what the networks charge now, and a quote changes nothing', async () => {
    const outbound = await quote();
    expect(outbound.status).toBe(200);
    expect(await outbound.json()).toMatchObject({
      quote: {
        executionAvailable: true,
        selectedRail: 'cctp',
        sourceAddress: lab.accounts.stellar,
        destinationAddress: lab.accounts.evm,
        amountMinor: '150000000',
        expectedDestinationMinor: '14981862',
        bridgeFeeUsdCents: 2,
        nativeGasFeeStroopsOrWei: '1000000',
        warnings: [],
      },
      policyDecision: { allowed: true },
    });
    expect(await (await quote(back)).json()).toMatchObject({
      quote: {
        executionAvailable: true,
        amountMinor: '15000000',
        expectedDestinationMinor: '150000000',
        bridgeFeeUsdCents: 4,
        warnings: [],
      },
    });
    await untouched();
  });

  test('still gives the real cost without its keys, and says it cannot be sent', async () => {
    Object.assign(lab.env, { TREASURY_STELLAR_SECRET: undefined });
    const response = await quote({ destinationAddress: lab.accounts.evm });
    const body = (await response.json()) as { whatsappCard: string };
    expect(body).toMatchObject({
      quote: {
        executionAvailable: false,
        sourceAddress: null,
        expectedDestinationMinor: '14981862',
        warnings: [expect.stringContaining('TREASURY_STELLAR_SECRET')],
      },
    });
    expect(body.whatsappCard).toContain('- Quote only. The treasury of workspace ');
    await untouched();
  });

  test('offers nothing for approval while a cost cannot be read', async () => {
    const networks = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes('/fees/')
        ? new Response('unavailable', { status: 500 })
        : networks(input, init)) as typeof fetch;
    for (const asked of [quote(), lab.ask()]) {
      const response = await asked;
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ code: 'TREASURY_QUOTE_UNAVAILABLE' });
    }
    globalThis.fetch = networks;
    await untouched();
  });

  test.each([
    ['DENY_POLICY_DISABLED', { enabled: false }, {}],
    ['DENY_KILL_SWITCH_ENGAGED', { killSwitchEngaged: true }, {}],
    ['DENY_RAIL_NOT_ALLOWED', { allowedRails: ['axelar'] }, {}],
    ['DENY_CHAIN_NOT_ALLOWED', { allowedChains: ['stellar-testnet'] }, {}],
    ['DENY_ASSET_NOT_ALLOWED', { allowedAssets: ['EURC'] }, {}],
    ['DENY_DESTINATION_NOT_ALLOWLISTED', { allowedDestinations: [ownerWallet.stellar] }, {}],
    ['DENY_SINGLE_TX_LIMIT', { maxSingleTransferUsdCents: 1_499 }, {}],
    ['DENY_BRIDGE_FEE_EXCEEDED', { maxBridgeFeeUsdCents: 1 }, {}],
    ['DENY_BRIDGE_FEE_EXCEEDED', { maxBridgeFeeUsdCents: 3 }, back],
    ['DENY_NATIVE_GAS_EXCEEDED', { maxNativeGasStroops: '999999' }, {}],
    ['DENY_ENVIRONMENT_MISMATCH', { environment: 'mainnet' }, {}],
  ] as const)('is refused with %s when the policy says so', async (code, policy, change) => {
    await lab.setPolicy(policy as Parameters<typeof lab.setPolicy>[0]);
    for (const asked of [quote(change), lab.ask(change)]) {
      const response = await asked;
      expect(await response.json()).toMatchObject({ ok: false, code });
      expect(response.status).toBe(403);
    }
    await untouched();
  });

  test('counts what already moved today against the daily limit', async () => {
    await lab.setPolicy({ maxDailyVolumeUsdCents: 6_000 });
    const first = await lab.stage({ amountUsdCents: 5_000 });
    await lab.decide(first);
    await lab.pass(first.transferId, 60);
    expect((await lab.record(first.transferId)).status).toBe('completed');
    const second = await lab.ask({ amountUsdCents: 1_001 });
    expect(await second.json()).toMatchObject({ code: 'DENY_DAILY_LIMIT' });
    expect((await lab.ask({ amountUsdCents: 1_000 })).status).toBe(201);
  });

  test('has no route where none exists, and says so before anyone approves it', async () => {
    await lab.setPolicy({
      allowedRails: ['cctp', 'layerzero', 'axelar'],
      allowedAssets: ['USDC', 'ITS_TOKEN'],
    });
    for (const [preferredRail, code] of [
      ['layerzero', 'DENY_LZ_PATHWAY_DEPRECATED'],
      ['axelar', 'DENY_RAIL_UNSUPPORTED_FOR_ROUTE'],
    ]) {
      const response = await lab.ask({ preferredRail });
      expect(await response.json()).toMatchObject({ code });
      expect(response.status).toBe(403);
    }
    const policy = await lab.request('GET', '/v1/treasury/policy');
    expect(await policy.json()).toMatchObject({
      railReadiness: [
        { rail: 'cctp', ready: true },
        {
          rail: 'layerzero',
          ready: false,
          reason: expect.stringContaining('Not available on the test network'),
        },
        {
          rail: 'axelar',
          ready: false,
          reason: expect.stringContaining('only from Stellar to Ethereum Sepolia'),
        },
      ],
    });
    await untouched();
  });

  test('carries dollars only, whatever else the policy allows', async () => {
    const ethereum = 'ethereum-sepolia';
    await lab.setPolicy({
      allowedRails: ['cctp', 'axelar'],
      allowedChains: ['stellar-testnet', 'arc-testnet', ethereum],
      allowedAssets: ['USDC', 'XLM', 'EURC'],
      allowedAxelarItsTokenIds: [TREASURY_CHAIN_REGISTRY[ethereum].axelar!.usdc.tokenId],
    });
    for (const asset of ['XLM', 'EURC'])
      for (const change of [
        { destinationChain: ethereum, preferredRail: 'axelar' },
        { destinationChain: ethereum },
        {},
      ]) {
        const response = await lab.ask({ ...change, asset });
        expect([400, 403], JSON.stringify({ asset, ...change })).toContain(response.status);
      }
    await untouched();
  });

  test('takes its accounts, its owner and its instructions from nobody', async () => {
    for (const change of [
      { sourceAddress: ownerWallet.stellar },
      { customerId: 'someone_else' },
      { mode: 'gmp_contract_call' },
      { summary: 'Payroll for July' },
      { amountUsdCents: 0 },
      { amountUsdCents: 1_500, amountMinor: '10000000' },
    ]) {
      const response = await lab.ask(change);
      expect(response.status).toBe(400);
    }
    await untouched();
  });

  test('an agent can ask for a rebalance, and only the passkey of the owner can start it', async () => {
    const { token } = await testMcpToken(
      lab.store,
      {
        sub: DEMO_USER_ID,
        workspaceId: DEMO_WORKSPACE_ID,
        scope: 'workspace',
        readOnly: false,
        ttlSeconds: 300,
      },
      AUTH_SECRET
    );
    const rpc = async (method: string, params: object) => {
      const response = await lab.app.request(
        '/mcp',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        },
        lab.env
      );
      return ((await response.json()) as { result: Record<string, unknown> }).result;
    };
    const call = async (name: string, tool: string, args: object) => {
      const result = (await rpc('tools/call', {
        name,
        arguments: { tool, argsJson: JSON.stringify(args) },
      })) as {
        isError: boolean;
        content: [{ text: string }];
        _meta?: { 'pasillo.app/actions'?: { url: string; intentId: string }[] };
      };
      expect(result.isError).toBe(false);
      const [link] = result._meta?.['pasillo.app/actions'] ?? [];
      return { told: JSON.parse(result.content[0].text) as Record<string, unknown>, link };
    };
    const request = { ...route, amountUsdCents: 1_500 };
    const quoted = await call('execute_read', 'wallet.treasury_read', {
      action: 'quote',
      ...request,
    });
    expect(quoted.told).toMatchObject({ action: 'quote', quote: { selectedRail: 'cctp' } });
    const { told, link } = await call('execute', 'wallet.stage_treasury', {
      action: 'transfer',
      idempotencyKey: 'agent_1',
      ...request,
    });
    expect(link?.url).toStartWith(APPROVAL_ORIGIN + '/approve/');
    expect(JSON.stringify(told)).not.toContain('token=');
    const staged = { transferId: String(told['transferId']), elicitation: link! };
    const execute = '/v1/treasury/transfers/' + staged.transferId + '/execute';
    const headers = { authorization: 'Bearer ' + token };
    expect((await lab.app.request(execute, { method: 'POST', headers }, lab.env)).status).toBe(404);
    await lab.pass(staged.transferId, 60);
    expect(broadcasts()).toHaveLength(0);

    await lab.decide(staged);
    await lab.pass(staged.transferId, 60);
    expect((await lab.record(staged.transferId)).status).toBe('completed');
    const read = async (uri: string) =>
      (
        (await rpc('resources/read', { uri }))['contents'] as [{ mimeType: string; text: string }]
      )[0];
    const policy = await read('pasillo://treasury/policy');
    expect(JSON.parse(policy.text)).toMatchObject({
      configured: true,
      usage: { dailySpentUsdCents: 1_500 },
    });
    const plan = await read('ui://pasillo/treasury-plan');
    expect(plan.mimeType).toBe(MCP_APP_HTML_MIME_TYPE);
    expect(plan.text).toContain('Cross-Chain Treasury Status');
  });
});

test('money that comes back through a bridge contract is not counted as income', async () => {
  const store = createMemoryHarnessStore();
  await store.seedDemoWorkspace();
  await registerOperatorWallet(store, await createPasskeyFixture());
  const app = serviceClient({
    store,
    hmacSecret: HMAC_SECRET,
    liveRpc: false,
    now: () => FIXED_NOW,
  });
  const body = JSON.stringify({
    network: 'stellar-testnet',
    events: [
      TREASURY_CHAIN_REGISTRY['stellar-testnet'].axelar!.its,
      TREASURY_CHAIN_REGISTRY['stellar-mainnet'].layerZero!.usdt0Oft,
    ].map((senderAddress, index) => ({
      txHash: '0xbridge_inbound_' + index,
      asset: 'USDC',
      amountMinor: '50000000',
      senderAddress,
      recipientAddress: ownerWallet.stellar,
      timestamp: FIXED_NOW.toISOString(),
    })),
  });
  const { header } = await signHmacPayload(body, HMAC_SECRET, FIXED_NOW_SECS);
  const response = await app.request('/v1/webhooks/stellar-events', {
    method: 'POST',
    headers: { 'content-type': 'application/json', [HARNESS_SIGNATURE_HEADER]: header },
    body,
  });
  expect(response.status).toBe(200);
  const events = await store.listWalletCashflowEvents({
    customerId: DEMO_USER_ID,
    fromMs: FIXED_NOW.getTime() - 60_000,
    toMs: FIXED_NOW.getTime() + 60_000,
  });
  expect(events.filter(({ txHash }) => txHash.startsWith('0xbridge')).map((e) => e.kind)).toEqual([
    'swap_neutral',
    'swap_neutral',
  ]);
});
