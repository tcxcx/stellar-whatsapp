import { expect, test } from 'bun:test';
import {
  createD1HarnessStore,
  ensureD1Schema,
  type CustomerWalletRecord,
} from '@stellar-whatsapp/db';
import { CANONICAL_TOOL_CATALOG } from '@stellar-whatsapp/harness';
import type { RustMemoryClient, RustScopeKey } from '@stellar-whatsapp/intelligence';
import {
  bytesToBase64Url,
  computeIntentHash,
  evaluateWalletPolicy,
  type CanonicalTransferIntent,
} from '@stellar-whatsapp/wallet-core';
import {
  generatePasskeyFixture,
  signWebAuthnChallenge,
} from '../../../../packages/wallet-stellar/src/testing/passkeys';
import { createSqliteBackedD1Shim } from '../../../../packages/db/src/d1-test-shim';
import { createApiApp, type ApiWorkerEnv, type CreateApiAppDeps } from '../app';
import { assertFiatCustomerCopy, extractVisibleHtmlText } from '../approval/pages';
import { savingsRpc } from '../testing/savings-rpc';
import { testMcpToken } from '../testing/mcp-client';
import { walletLoginIssuer, walletSessionConfig } from '../wallet-session';
import type { CustomerAccount } from './erase-customer';
import { walletIdentity } from './identity';

const origin = 'https://wallet.example';
const rpId = 'wallet.example';
const anaPhone = '15550100091';
const betoPhone = '15550100092';
const anaAddress = 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S';
const betoAddress = 'CBZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4T';
const emptyMoney = async (): Promise<readonly string[]> => [];

interface HarnessContext {
  readonly app: ReturnType<typeof createApiApp>;
  readonly env: ApiWorkerEnv;
  readonly store: ReturnType<typeof createD1HarnessStore>;
  readonly sqlite: ReturnType<typeof createSqliteBackedD1Shim>['sqlite'];
  readonly ana: {
    readonly customerId: string;
    readonly workspaceId: string;
    readonly phone: string;
    readonly credentialId: string;
    readonly privateKey: CryptoKey;
  };
  readonly beto: {
    readonly customerId: string;
    readonly workspaceId: string;
    readonly phone: string;
  };
  readonly cookie: string;
  readonly erasedScopes: RustScopeKey[];
  readonly setMoney: (fn: (account: CustomerAccount) => Promise<readonly string[]>) => void;
  readonly close: () => void;
}

async function setupDeletionHarness(
  options: {
    readonly deps?: CreateApiAppDeps;
    readonly envOverrides?: Partial<ApiWorkerEnv>;
    readonly passkeyRpId?: string;
    readonly includeRustMemory?: boolean;
    readonly failMemoryErase?: boolean;
    readonly useDefaultMoneyReader?: boolean;
    readonly nowIso?: string;
  } = {}
): Promise<HarnessContext> {
  const { d1, sqlite, close } = createSqliteBackedD1Shim();
  await ensureD1Schema(d1);
  const store = createD1HarnessStore(d1);
  const nowDate = new Date(options.nowIso ?? '2026-12-20T12:00:00.000Z');
  const anaIds = await walletIdentity(anaPhone);
  const betoIds = await walletIdentity(betoPhone);
  const passkey = await generatePasskeyFixture();
  const credentialId = 'cred_synth_ana_91';

  await store.createWorkspace({
    id: anaIds.workspaceId,
    name: 'Ana Synthetic',
    ownerUserId: anaIds.customerId,
  });
  await store.upsertCustomerWallet({
    customerId: anaIds.customerId,
    workspaceId: anaIds.workspaceId,
    whatsappUserId: anaPhone,
    displayName: 'Ana Synthetic',
    stellarNetwork: 'stellar-testnet',
    stellarAddress: anaAddress,
    stellarDeployed: true,
    arcNetwork: 'arc-testnet',
    arcAddress: '',
    arcDeployed: false,
    passkeyCredentialId: credentialId,
    passkeyPublicKeySpki: passkey.spkiBase64Url,
    passkeyRpId: options.passkeyRpId ?? rpId,
    passkeyCounter: 0,
    holdings: [],
    locale: 'en',
  });
  await store.createWorkspace({
    id: betoIds.workspaceId,
    name: 'Beto Synthetic',
    ownerUserId: betoIds.customerId,
  });
  await store.upsertCustomerWallet({
    customerId: betoIds.customerId,
    workspaceId: betoIds.workspaceId,
    whatsappUserId: betoPhone,
    displayName: 'Beto Synthetic',
    stellarNetwork: 'stellar-testnet',
    stellarAddress: betoAddress,
    stellarDeployed: true,
    arcNetwork: 'arc-testnet',
    arcAddress: '',
    arcDeployed: false,
    passkeyCredentialId: 'beto_cred',
    passkeyPublicKeySpki: 'beto_spki',
    passkeyRpId: rpId,
    passkeyCounter: 0,
    holdings: [],
    locale: 'es',
  });

  const erasedScopes: RustScopeKey[] = [];
  const rustMemoryClient: RustMemoryClient | undefined = options.includeRustMemory
    ? ({
        async eraseMemories(scope: RustScopeKey) {
          if (options.failMemoryErase) throw new Error('MEMORY_DOWN');
          erasedScopes.push(scope);
          return { ok: true };
        },
      } as unknown as RustMemoryClient)
    : undefined;

  let moneyReader: (account: CustomerAccount) => Promise<readonly string[]> = emptyMoney;
  const env: ApiWorkerEnv = {
    DB: d1,
    PASILLO_WALLET_ORIGIN: origin,
    APPROVAL_ORIGIN: origin,
    APPROVAL_PUBLIC_URL: origin,
    APPROVAL_RP_ID: rpId,
    AUTH_SESSION_SECRET: 'synth_auth_session_secret_0001',
    APPROVAL_CONTINUATION_SECRET: 'synth_continuation_secret_0001',
    HARNESS_HMAC_SECRET: 'synth_hmac_secret_0001',
    STELLAR_NETWORK: 'stellar-testnet',
    ...options.envOverrides,
  };

  const app = createApiApp({
    now: () => nowDate,
    liveRpc: false,
    approvalPublicUrl: origin,
    approvalRpId: rpId,
    ...(rustMemoryClient ? { rustMemoryClient } : {}),
    ...(options.useDefaultMoneyReader
      ? {}
      : { checkDeletionMoney: (account) => moneyReader(account) }),
    ...options.deps,
  });

  const sessionConfig = walletSessionConfig(env)!;
  const issueLogin = walletLoginIssuer(sessionConfig, store, () => nowDate);
  const login = await issueLogin({
    customerId: anaIds.customerId,
    workspaceId: anaIds.workspaceId,
    whatsappUserId: anaPhone,
    messageId: 'wamid_synth_login_1',
  });
  expect(login).toBeTruthy();
  const redeemRes = await app.request(
    '/v1/wallet/session',
    {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ code: login! }),
    },
    env
  );
  expect(redeemRes.status).toBe(200);
  const setCookie = redeemRes.headers.get('set-cookie') ?? '';
  const cookie = setCookie.split(';')[0]!;
  expect(cookie).toStartWith('__Host-pasillo-wallet=');

  return {
    app,
    env,
    store,
    sqlite,
    ana: {
      customerId: anaIds.customerId,
      workspaceId: anaIds.workspaceId,
      phone: anaPhone,
      credentialId,
      privateKey: passkey.keyPair.privateKey,
    },
    beto: {
      customerId: betoIds.customerId,
      workspaceId: betoIds.workspaceId,
      phone: betoPhone,
    },
    cookie,
    erasedScopes,
    setMoney(fn) {
      moneyReader = fn;
    },
    close,
  };
}

async function signProof(input: {
  readonly privateKey: CryptoKey;
  readonly credentialId: string;
  readonly challengeBase64Url: string;
  readonly origin: string;
  readonly rpId: string;
  readonly signCount: number;
}) {
  const signed = await signWebAuthnChallenge({
    privateKey: input.privateKey,
    challengeBase64Url: input.challengeBase64Url,
    origin: input.origin,
    rpId: input.rpId,
    signCount: input.signCount,
    asDer: true,
  });
  return {
    credentialId: input.credentialId,
    clientDataJSONBase64Url: bytesToBase64Url(signed.clientDataBytes),
    authenticatorDataBase64Url: bytesToBase64Url(signed.authData),
    signatureBase64Url: bytesToBase64Url(signed.sig),
  };
}

function stageDelete(ctx: HarnessContext, key = 'del_key_' + crypto.randomUUID().slice(0, 16)) {
  return ctx.app.request(
    '/v1/wallet/actions',
    {
      method: 'POST',
      headers: {
        origin,
        cookie: ctx.cookie,
        'content-type': 'application/json',
        'idempotency-key': key,
      },
      body: JSON.stringify({ kind: 'delete_account' }),
    },
    ctx.env
  );
}

test('enforces authentication, origin checks, strong passkey policy, and excludes account deletion from MCP tools', async () => {
  const ctx = await setupDeletionHarness();
  try {
    expect(CANONICAL_TOOL_CATALOG.some((tool) => /delete_account|erase/i.test(tool.name))).toBe(
      false
    );

    const noAuthCheck = await ctx.app.request('/v1/wallet/deletion-check', {}, ctx.env);
    expect(noAuthCheck.status).toBe(401);

    const wrongOriginStage = await ctx.app.request(
      '/v1/wallet/actions',
      {
        method: 'POST',
        headers: {
          origin: 'https://evil.example',
          cookie: ctx.cookie,
          'content-type': 'application/json',
          'idempotency-key': 'del_wrong_origin_0001',
        },
        body: JSON.stringify({ kind: 'delete_account' }),
      },
      ctx.env
    );
    expect(wrongOriginStage.status).toBe(403);

    const sampleIntent: CanonicalTransferIntent = {
      intentId: 'wint_del_policy_check',
      customerId: ctx.ana.customerId,
      lane: 'customer_self_custody',
      actionKind: 'delete_account',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: anaAddress,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: anaAddress,
      beneficiaryId: 'self_delete',
      amountMinor: '0',
      feeMinor: '0',
      displayCurrency: 'USD',
      displayAmountCents: 0,
      displayFeeCents: 0,
      nonce: 'nonce_policy_1',
      expiresAt: '2026-12-20T13:00:00.000Z',
      createdAt: '2026-12-20T12:00:00.000Z',
    };
    const basePolicy = {
      maxSingleTransferCents: 10_000,
      maxDailyVolumeCents: 50_000,
      dailySpentCents: 0,
      requirePasskeyAboveCents: 0,
      allowedNetworks: ['stellar-testnet' as const],
    };
    const phoneOnly = evaluateWalletPolicy({
      intent: sampleIntent,
      authMethod: 'whatsapp_phone_only',
      policy: basePolicy,
      now: new Date('2026-12-20T12:00:00.000Z'),
    });
    expect(phoneOnly).toMatchObject({ allowed: false, code: 'DENY_PHONE_ONLY_AUTH' });

    const delegated = evaluateWalletPolicy({
      intent: sampleIntent,
      authMethod: 'scoped_session_key',
      policy: basePolicy,
      now: new Date('2026-12-20T12:00:00.000Z'),
    });
    expect(delegated).toMatchObject({ allowed: false, code: 'DENY_STRONG_AUTH_REQUIRED' });

    const passkeyDecision = evaluateWalletPolicy({
      intent: sampleIntent,
      authMethod: 'passkey_webauthn',
      policy: basePolicy,
      now: new Date('2026-12-20T12:00:00.000Z'),
    });
    expect(passkeyDecision).toEqual({ allowed: true, requiredAuth: 'passkey_webauthn' });

    const intentHash = await computeIntentHash(sampleIntent);
    const badInternalStage = await ctx.app.request(
      '/v1/approvals/intents',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          customerId: ctx.ana.customerId,
          approvalId: 'apr_should_be_rejected',
          workspaceId: ctx.ana.workspaceId,
          sessionKind: 'account_deletion',
          recipientDisplayName: 'Pasillo',
          bankDisplayName: 'Pasillo',
          prepared: {
            intent: sampleIntent,
            intentHash,
            unsignedPayload: '{}',
            payloadEncoding: 'local-action-json',
            sponsorMode: 'none',
          },
        }),
      },
      ctx.env
    );
    expect(badInternalStage.status).toBe(401);
  } finally {
    ctx.close();
  }
});

test('fails closed when live balance verification is disabled without an injected reader', async () => {
  const ctx = await setupDeletionHarness({ useDefaultMoneyReader: true });
  try {
    const checkRes = await ctx.app.request(
      '/v1/wallet/deletion-check',
      { headers: { cookie: ctx.cookie } },
      ctx.env
    );
    expect(checkRes.status).toBe(200);
    const body = (await checkRes.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      ok: true,
      eligible: false,
      blockers: [{ code: 'BALANCE_UNAVAILABLE' }],
    });

    const stageRes = await stageDelete(ctx);
    expect(stageRes.status).toBe(503);
    expect(await stageRes.json()).toEqual({ ok: false, code: 'BALANCE_UNAVAILABLE' });
  } finally {
    ctx.close();
  }
});

test('blocks deletion precheck and staging when balance remains, RPC fails, activity is pending, workspace is shared, passkey RP mismatches, or production memory is unconfigured', async () => {
  const ctx = await setupDeletionHarness();
  try {
    ctx.setMoney(async () => ['12.30 USDC', '5.00 USDC in DeFindex']);
    const balanceCheck = await ctx.app.request(
      '/v1/wallet/deletion-check',
      { headers: { cookie: ctx.cookie } },
      ctx.env
    );
    expect(balanceCheck.status).toBe(200);
    const balanceBody = (await balanceCheck.json()) as Record<string, unknown>;
    expect(balanceBody).toMatchObject({
      ok: true,
      eligible: false,
      passkeyAvailable: true,
      blockers: [
        {
          code: 'BALANCE_REMAINING',
          balances: ['12.30 USD', '5.00 USD (savings)'],
        },
      ],
    });
    expect(JSON.stringify(balanceBody)).not.toMatch(/USDC|EURC|DeFindex|15550100091/);
    const balanceStage = await stageDelete(ctx);
    expect(balanceStage.status).toBe(409);
    expect(await balanceStage.json()).toEqual({ ok: false, code: 'BALANCE_REMAINING' });

    ctx.setMoney(async () => {
      throw new Error('RPC timeout');
    });
    const rpcDownStage = await stageDelete(ctx);
    expect(rpcDownStage.status).toBe(503);
    expect(await rpcDownStage.json()).toEqual({ ok: false, code: 'BALANCE_UNAVAILABLE' });

    ctx.setMoney(async () => []);
    await ctx.store.saveClaimablePaymentLink({
      id: 'cpl_open_synth_1',
      workspaceId: ctx.ana.workspaceId,
      senderCustomerId: ctx.ana.customerId,
      kind: 'claimable_link',
      claimCodeHash: 'hash_synth_1',
      recipientHint: null,
      note: null,
      assetCode: 'USDC',
      amountCents: 1_500,
      currency: 'USD',
      escrowMode: 'stellar_escrow',
      onchainEscrowId: anaAddress,
      status: 'funded',
      txHash: 'a'.repeat(64),
      expiresAt: '2026-12-25T12:00:00.000Z',
      createdAt: '2026-12-20T11:00:00.000Z',
      updatedAt: '2026-12-20T11:00:00.000Z',
    });
    const pendingCheck = await ctx.app.request(
      '/v1/wallet/deletion-check',
      { headers: { cookie: ctx.cookie } },
      ctx.env
    );
    expect(await pendingCheck.json()).toMatchObject({
      ok: true,
      eligible: false,
      blockers: [{ code: 'PENDING_ACTIVITY', count: 1, areas: ['link'] }],
    });
    const pendingStage = await stageDelete(ctx);
    expect(pendingStage.status).toBe(409);
    expect(await pendingStage.json()).toEqual({ ok: false, code: 'PENDING_ACTIVITY' });

    ctx.sqlite.exec("UPDATE claimable_payment_links SET status = 'claimed'");
    ctx.sqlite
      .query(
        'INSERT INTO workspace_members(id, workspace_id, user_id, role, created_at) VALUES(?, ?, ?, ?, ?)'
      )
      .run(
        'wm_shared_1',
        ctx.ana.workspaceId,
        ctx.beto.customerId,
        'member',
        '2026-12-20T11:00:00.000Z'
      );
    const sharedCheck = await ctx.app.request(
      '/v1/wallet/deletion-check',
      { headers: { cookie: ctx.cookie } },
      ctx.env
    );
    expect(await sharedCheck.json()).toMatchObject({
      ok: true,
      eligible: false,
      blockers: [{ code: 'SHARED_WORKSPACE' }],
    });
    const sharedStage = await stageDelete(ctx);
    expect(sharedStage.status).toBe(409);
    expect(await sharedStage.json()).toEqual({ ok: false, code: 'SHARED_WORKSPACE' });
  } finally {
    ctx.close();
  }

  const wrongRp = await setupDeletionHarness({ passkeyRpId: 'old-approval.example' });
  try {
    const check = await wrongRp.app.request(
      '/v1/wallet/deletion-check',
      { headers: { cookie: wrongRp.cookie } },
      wrongRp.env
    );
    expect(await check.json()).toMatchObject({
      ok: true,
      eligible: true,
      passkeyAvailable: false,
    });
    const stage = await stageDelete(wrongRp);
    expect(stage.status).toBe(409);
    expect(await stage.json()).toEqual({ ok: false, code: 'PASSKEY_SITE' });
  } finally {
    wrongRp.close();
  }

  const prodNoMemory = await setupDeletionHarness({
    envOverrides: {
      ENVIRONMENT: 'production',
      REQUEST_LIMITS: { limit: async () => ({ success: true }) },
    },
    includeRustMemory: false,
  });
  try {
    const check = await prodNoMemory.app.request(
      '/v1/wallet/deletion-check',
      { headers: { cookie: prodNoMemory.cookie } },
      prodNoMemory.env
    );
    expect(await check.json()).toMatchObject({
      ok: true,
      eligible: false,
      blockers: [{ code: 'MEMORY_UNAVAILABLE' }],
    });
    const stage = await stageDelete(prodNoMemory);
    expect(stage.status).toBe(503);
    expect(await stage.json()).toEqual({ ok: false, code: 'MEMORY_UNAVAILABLE' });
  } finally {
    prodNoMemory.close();
  }
});

test('renders jargon-free, framed-denied passkey page and preserves data when cancelled, missing passkey proof, TOCTOU balance arrives, or Rust memory fails', async () => {
  const ctx = await setupDeletionHarness({
    includeRustMemory: true,
    failMemoryErase: false,
    envOverrides: { POSTHOG_PROJECT_TOKEN: 'phc_synthetic_token' },
  });
  try {
    const stageRes = await stageDelete(ctx);
    expect(stageRes.status).toBe(200);
    const staged = (await stageRes.json()) as {
      ok: true;
      intentId: string;
      approvalUrl: string;
    };
    const parsedUrl = new URL(staged.approvalUrl);
    const token = parsedUrl.searchParams.get('token')!;
    expect(parsedUrl.origin).toBe(origin);
    expect(parsedUrl.pathname).toBe(`/approve/${staged.intentId}`);

    await Promise.all(
      (['en', 'es', 'pt', 'ar'] as const).map(async (lang) => {
        const pageRes = await ctx.app.request(
          `${parsedUrl.pathname}?token=${encodeURIComponent(token)}&lang=${lang}`,
          {},
          ctx.env
        );
        expect(pageRes.status).toBe(200);
        expect(pageRes.headers.get('x-frame-options')).toBe('DENY');
        expect(pageRes.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
        expect(pageRes.headers.get('x-robots-tag')).toContain('noindex');
        const html = await pageRes.text();
        const visible = extractVisibleHtmlText(html);
        assertFiatCustomerCopy(visible);
        expect(visible).not.toMatch(/7\s*days|7\s*días|7\s*dias/i);
      })
    );

    const overviewRes = await ctx.app.request(
      '/v1/wallet/overview?locale=en',
      { headers: { cookie: ctx.cookie } },
      ctx.env
    );
    expect(overviewRes.status).toBe(200);
    const overview = (await overviewRes.json()) as { approvals: { id: string }[] };
    expect(overview.approvals.some((row) => row.id === staged.intentId)).toBe(false);

    const noProofRes = await ctx.app.request(
      `/v1/approvals/${staged.intentId}/authorize`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          token,
          customerId: ctx.ana.customerId,
          decision: 'approved',
        }),
      },
      ctx.env
    );
    expect(noProofRes.status).toBe(401);

    const prepareRes = await ctx.app.request(
      `/v1/approvals/${staged.intentId}/prepare?token=${encodeURIComponent(token)}`,
      {},
      ctx.env
    );
    expect(prepareRes.status).toBe(200);
    const prepared = (await prepareRes.json()) as { webAuthnChallenge: string };
    const badProof = await signProof({
      privateKey: ctx.ana.privateKey,
      credentialId: ctx.ana.credentialId,
      challengeBase64Url: prepared.webAuthnChallenge,
      origin: 'https://wrong.example',
      rpId,
      signCount: 1,
    });
    const wrongOriginProofRes = await ctx.app.request(
      `/v1/approvals/${staged.intentId}/authorize`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          token,
          customerId: ctx.ana.customerId,
          decision: 'approved',
          passkeyProof: badProof,
        }),
      },
      ctx.env
    );
    expect(wrongOriginProofRes.status).toBe(401);

    const rejectRes = await ctx.app.request(
      `/v1/approvals/${staged.intentId}/authorize`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          token,
          customerId: ctx.ana.customerId,
          decision: 'rejected',
        }),
      },
      ctx.env
    );
    expect(rejectRes.status).toBe(200);
    expect(await ctx.store.getCustomerWallet(ctx.ana.customerId)).not.toBeNull();

    const toctouStageRes = await stageDelete(ctx);
    const toctouStaged = (await toctouStageRes.json()) as {
      intentId: string;
      approvalUrl: string;
    };
    const toctouToken = new URL(toctouStaged.approvalUrl).searchParams.get('token')!;
    const toctouPrep = (await (
      await ctx.app.request(
        `/v1/approvals/${toctouStaged.intentId}/prepare?token=${encodeURIComponent(toctouToken)}`,
        {},
        ctx.env
      )
    ).json()) as { webAuthnChallenge: string };
    const toctouProof = await signProof({
      privateKey: ctx.ana.privateKey,
      credentialId: ctx.ana.credentialId,
      challengeBase64Url: toctouPrep.webAuthnChallenge,
      origin,
      rpId,
      signCount: 2,
    });
    ctx.setMoney(async () => ['1.00 USDC']);
    const toctouAuthRes = await ctx.app.request(
      `/v1/approvals/${toctouStaged.intentId}/authorize`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          token: toctouToken,
          customerId: ctx.ana.customerId,
          decision: 'approved',
          passkeyProof: toctouProof,
        }),
      },
      ctx.env
    );
    expect(toctouAuthRes.status).toBe(409);
    expect(await toctouAuthRes.json()).toEqual({ ok: false, code: 'BALANCE_REMAINING' });
    expect(await ctx.store.getCustomerWallet(ctx.ana.customerId)).not.toBeNull();
    expect(ctx.erasedScopes).toEqual([]);
    const failedSession = await ctx.store.getWalletApprovalSession(toctouStaged.intentId);
    expect(failedSession?.executionResult?.['status']).toBe('failed');
  } finally {
    ctx.close();
  }

  const memFail = await setupDeletionHarness({
    includeRustMemory: true,
    failMemoryErase: true,
  });
  try {
    const staged = (await (await stageDelete(memFail)).json()) as {
      intentId: string;
      approvalUrl: string;
    };
    const token = new URL(staged.approvalUrl).searchParams.get('token')!;
    const prep = (await (
      await memFail.app.request(
        `/v1/approvals/${staged.intentId}/prepare?token=${encodeURIComponent(token)}`,
        {},
        memFail.env
      )
    ).json()) as { webAuthnChallenge: string };
    const proof = await signProof({
      privateKey: memFail.ana.privateKey,
      credentialId: memFail.ana.credentialId,
      challengeBase64Url: prep.webAuthnChallenge,
      origin,
      rpId,
      signCount: 1,
    });
    const authRes = await memFail.app.request(
      `/v1/approvals/${staged.intentId}/authorize`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          token,
          customerId: memFail.ana.customerId,
          decision: 'approved',
          passkeyProof: proof,
        }),
      },
      memFail.env
    );
    expect(authRes.status).toBe(503);
    expect(await authRes.json()).toEqual({ ok: false, code: 'MEMORY_ERASE_FAILED' });
    expect(await memFail.store.getCustomerWallet(memFail.ana.customerId)).not.toBeNull();
  } finally {
    memFail.close();
  }
});

test('executes passkey-confirmed erasure, erases Rust memory, retains de-identified accounting, masks counterparty records, revokes sessions and MCP tokens, and flags external cleanup without PII', async () => {
  const ctx = await setupDeletionHarness({
    includeRustMemory: true,
    envOverrides: { POSTHOG_PROJECT_TOKEN: 'phc_synthetic_token' },
  });
  try {
    await ctx.store.upsertCustomerCompliance({
      customerId: ctx.ana.customerId,
      fullName: 'Ana Synthetic',
      diditSessionId: 'didit_synth_session_91',
      kycStatus: 'approved',
      updatedAt: '2026-12-20T11:00:00.000Z',
    });
    const txHash = 'b'.repeat(64);
    await ctx.store.saveRemittanceSettlement({
      settlementId: 'stl_synth_ana_1',
      workspaceId: ctx.ana.workspaceId,
      customerId: ctx.ana.customerId,
      quoteId: 'q_synth_1',
      beneficiaryId: null,
      corridor: 'USD-USD',
      deliveryRail: 'mobile_wallet',
      sendCurrency: 'USD',
      receiveCurrency: 'USD',
      sendAmountCents: 2_500,
      feeCents: 0,
      receiveAmountCents: 2_500,
      fxRate: '1',
      sourceChain: 'stellar',
      walletTxHash: txHash,
      idempotencyKey: 'idem_stl_synth_1',
      status: 'paid',
      referenceCode: 'PAS-SYNTH001',
      providerName: 'Pasillo',
      providerReference: txHash,
      receiptUrl: '/v1/wallet/receipts/PAS-SYNTH001.png',
      metadata: { recipientName: 'Beto Synthetic' },
      createdAt: '2026-12-20T10:00:00.000Z',
      updatedAt: '2026-12-20T10:05:00.000Z',
    });
    ctx.sqlite
      .query(
        `INSERT INTO wallet_approval_sessions(
          intent_id, workspace_id, customer_id, session_kind, token_hash,
          recipient_display_name, bank_display_name, destination_city,
          prepared_json, simulation_json, steps_json, execution_result_json,
          expires_at, consumed_at, created_at
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        'wint_beto_paid_ana',
        ctx.beto.workspaceId,
        ctx.beto.customerId,
        'transfer',
        'tok_hash_beto',
        'Ana Synthetic',
        'Pasillo',
        'Pasillo',
        JSON.stringify({ intent: { beneficiaryId: ctx.ana.customerId } }),
        '{}',
        '[]',
        JSON.stringify({ status: 'approved', settlement: { recipientName: 'Ana Synthetic' } }),
        '2026-12-20T11:30:00.000Z',
        '2026-12-20T11:00:00.000Z',
        '2026-12-20T10:55:00.000Z'
      );
    ctx.sqlite
      .query(
        'INSERT INTO wallet_contacts(id, workspace_id, customer_id, phone, name, updated_at) VALUES(?, ?, ?, ?, ?, ?)'
      )
      .run(
        'ct_beto_saved_ana',
        ctx.beto.workspaceId,
        ctx.beto.customerId,
        anaPhone,
        'Anita Saved',
        '2026-12-20T11:00:00.000Z'
      );
    const mcpBearer = await testMcpToken(
      ctx.store,
      {
        workspaceId: ctx.ana.workspaceId,
        sub: ctx.ana.customerId,
        scope: 'personal',
        readOnly: true,
        toolsets: ['wallet'],
      },
      ctx.env.AUTH_SESSION_SECRET!
    );

    const checkRes = await ctx.app.request(
      '/v1/wallet/deletion-check',
      { headers: { cookie: ctx.cookie } },
      ctx.env
    );
    expect(checkRes.status).toBe(200);
    const checkBody = (await checkRes.json()) as Record<string, unknown>;
    expect(checkBody).toMatchObject({
      ok: true,
      eligible: true,
      passkeyAvailable: true,
      blockers: [],
      retainedAccountingRows: 1,
      externalCleanupPending: {
        diditSessionCount: 1,
        posthogApplicable: true,
      },
    });
    expect(JSON.stringify(checkBody)).not.toMatch(
      /Ana Synthetic|didit_synth_session_91|15550100091/
    );

    const stageRes = await stageDelete(ctx);
    expect(stageRes.status).toBe(200);
    const staged = (await stageRes.json()) as { intentId: string; approvalUrl: string };
    const token = new URL(staged.approvalUrl).searchParams.get('token')!;
    const prepRes = await ctx.app.request(
      `/v1/approvals/${staged.intentId}/prepare?token=${encodeURIComponent(token)}`,
      {},
      ctx.env
    );
    const prep = (await prepRes.json()) as { webAuthnChallenge: string };
    const proof = await signProof({
      privateKey: ctx.ana.privateKey,
      credentialId: ctx.ana.credentialId,
      challengeBase64Url: prep.webAuthnChallenge,
      origin,
      rpId,
      signCount: 3,
    });

    const authRes = await ctx.app.request(
      `/v1/approvals/${staged.intentId}/authorize`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          token,
          customerId: ctx.ana.customerId,
          decision: 'approved',
          passkeyProof: proof,
        }),
      },
      ctx.env
    );
    expect(authRes.status).toBe(200);
    const authBody = (await authRes.json()) as Record<string, unknown>;
    expect(authBody).toMatchObject({
      ok: true,
      status: 'approved',
      intentId: staged.intentId,
      deleted: true,
      memoryErased: true,
      retainedAccountingRows: 1,
      externalCleanupPending: {
        diditSessionCount: 1,
        posthogApplicable: true,
      },
    });
    expect(JSON.stringify(authBody)).not.toMatch(
      /Ana Synthetic|didit_synth_session_91|15550100091/
    );

    expect(ctx.erasedScopes).toHaveLength(2);
    expect(await ctx.store.getCustomerWallet(ctx.ana.customerId)).toBeNull();
    expect(await ctx.store.getCustomerCompliance(ctx.ana.customerId)).toBeNull();
    expect(await ctx.store.getWalletApprovalSession(staged.intentId)).toBeNull();

    const settlements = ctx.sqlite
      .query(
        'SELECT customer_id, send_amount_cents, status, wallet_tx_hash, metadata_json FROM remittance_settlements'
      )
      .all() as Record<string, unknown>[];
    expect(settlements).toHaveLength(1);
    expect(String(settlements[0]!['customer_id'])).toStartWith('erased_');
    expect(settlements[0]).toMatchObject({
      send_amount_cents: 2_500,
      status: 'paid',
      wallet_tx_hash: txHash,
      metadata_json: '{}',
    });

    const betoSession = await ctx.store.getWalletApprovalSession('wint_beto_paid_ana');
    expect(betoSession?.recipientDisplayName).toBe('•••');
    expect(betoSession?.executionResult).toMatchObject({
      status: 'approved',
      settlement: { recipientName: '•••' },
    });

    const betoContacts = ctx.sqlite
      .query('SELECT phone, name FROM wallet_contacts WHERE customer_id = ?')
      .all(ctx.beto.customerId) as Record<string, unknown>[];
    expect(betoContacts).toEqual([{ phone: anaPhone, name: 'Anita Saved' }]);

    const overviewAfter = await ctx.app.request(
      '/v1/wallet/overview?locale=en',
      { headers: { cookie: ctx.cookie } },
      ctx.env
    );
    expect(overviewAfter.status).toBe(401);

    const sessionAfter = await ctx.app.request(
      '/v1/wallet/session',
      { headers: { cookie: ctx.cookie } },
      ctx.env
    );
    expect(sessionAfter.status).toBe(401);

    const replayAfter = await ctx.app.request(
      `/v1/approvals/${staged.intentId}/authorize`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          token,
          customerId: ctx.ana.customerId,
          decision: 'approved',
          passkeyProof: proof,
        }),
      },
      ctx.env
    );
    expect(replayAfter.status).toBe(404);

    const mcpAfter = await ctx.app.request(
      '/mcp',
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${mcpBearer}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      },
      ctx.env
    );
    expect(mcpAfter.status).toBe(401);

    const betoWallet: CustomerWalletRecord | null = await ctx.store.getCustomerWallet(
      ctx.beto.customerId
    );
    expect(betoWallet?.displayName).toBe('Beto Synthetic');
  } finally {
    ctx.close();
  }
});

test('verifies live Stellar liquid and savings vault balances end to end through deletion-check when liveRpc is enabled', async () => {
  let liquid = 50_000_000n;
  let shares = 0n;
  const ctx = await setupDeletionHarness({
    useDefaultMoneyReader: true,
    deps: {
      liveRpc: true,
      fetchImpl: Object.assign(
        (input: RequestInfo | URL, init?: RequestInit) =>
          savingsRpc({ liquid, shares })(input, init),
        { preconnect() {} }
      ),
    },
  });
  try {
    const funded = await ctx.app.request(
      '/v1/wallet/deletion-check',
      { headers: { cookie: ctx.cookie } },
      ctx.env
    );
    expect(funded.status).toBe(200);
    expect(await funded.json()).toMatchObject({
      ok: true,
      eligible: false,
      blockers: [{ code: 'BALANCE_REMAINING', balances: ['5.00 USD'] }],
    });

    liquid = 0n;
    shares = 25_000_000n;
    const savingsFunded = await ctx.app.request(
      '/v1/wallet/deletion-check',
      { headers: { cookie: ctx.cookie } },
      ctx.env
    );
    expect(await savingsFunded.json()).toMatchObject({
      ok: true,
      eligible: false,
      blockers: [{ code: 'BALANCE_REMAINING', balances: ['2.50 USD (savings)'] }],
    });

    liquid = 99_999n;
    shares = 99_999n;
    const dustOnly = await ctx.app.request(
      '/v1/wallet/deletion-check',
      { headers: { cookie: ctx.cookie } },
      ctx.env
    );
    expect(await dustOnly.json()).toMatchObject({
      ok: true,
      eligible: true,
      blockers: [],
    });
  } finally {
    ctx.close();
  }
});
