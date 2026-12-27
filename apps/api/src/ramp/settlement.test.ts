import { expect, test } from 'bun:test';
import { Account, Keypair, MuxedAccount } from '@stellar/stellar-sdk';
import {
  createMemoryHarnessStore,
  type AnchorSessionRecord,
  type HarnessStore,
} from '@stellar-whatsapp/db';
import type { CanonicalTransferIntent } from '@stellar-whatsapp/wallet-core';
import { STELLAR_PINNED_CONTRACTS } from '@stellar-whatsapp/wallet-stellar';
import { Hono } from 'hono';
import { createSqliteHarnessStore } from '@stellar-whatsapp/db/sqlite';
import {
  processGoldskyCashflowWebhookBatch,
  processStellarSacCashflowWebhookBatch,
} from '../cashflow';
import { savingsRpc } from '../testing/savings-rpc';
import {
  readAnchorWithdrawal,
  readPickupReference,
  confirmAnchorWithdrawal,
  reserveAnchorWithdrawal,
  releaseAnchorWithdrawal,
} from './settlement';
import { mountRampRoutes, type RampWorkerEnv } from './routes';

const now = new Date('2026-12-25T12:00:00Z');
const owner = { customerId: 'cust_1', workspaceId: 'ws_1' };
const network = 'stellar-testnet';
const walletAddress = STELLAR_PINNED_CONTRACTS.testnet.usdcSac;
const txHash = 'ac'.repeat(32);
const anchor = Keypair.random();
const destination = Keypair.random().publicKey();
const origin = 'https://api.pasillo.app';

async function setup(
  opts: {
    store?: HarnessStore;
    partnerToken?: string;
    signerAccount?: string;
    registeredDomain?: string;
    anchorDomain?: string;
    liquid?: bigint | null;
    depositTerms?: Record<string, unknown>;
  } = {}
) {
  const store = opts.store ?? createMemoryHarnessStore();
  const anchorDomain = opts.anchorDomain ?? 'extmgxanchor.moneygram.com';
  const moneyGram = anchorDomain.includes('moneygram');
  const env: RampWorkerEnv = {
    STELLAR_NETWORK: network,
    APPROVAL_CONTINUATION_SECRET: crypto.randomUUID(),
    RAMP_AUTH_URL: 'https://issuer.example.org/authorize',
    RAMP_AUTH_TOKEN: 'partner-key',
    RAMP_CALLBACK_ORIGIN: origin,
    ...(moneyGram
      ? {
          MONEYGRAM_WEBHOOK_PUBLIC_KEY: anchor.publicKey(),
          MONEYGRAM_ANCHOR_DOMAIN: anchorDomain,
          MONEYGRAM_CONTRACT_ACCOUNTS_ENABLED: 'true',
        }
      : { SEP24_WEBHOOK_KEYS: JSON.stringify({ [anchorDomain]: anchor.publicKey() }) }),
  };
  await store.upsertCustomerWallet({
    ...owner,
    whatsappUserId: null,
    displayName: 'Sol',
    stellarAddress: walletAddress,
    stellarNetwork: network,
    stellarDeployed: true,
    arcAddress: '',
    arcDeployed: false,
    arcNetwork: 'arc-testnet',
    passkeyCredentialId: 'credential',
    passkeyCounter: 0,
    passkeyPublicKeySpki: 'spki',
    passkeyRpId: 'pasillo.app',
    holdings: [],
  });
  const calls: string[] = [];
  const fetchImpl = Object.assign(
    async (req: RequestInfo | URL, init?: RequestInit) => {
      const url = String(req);
      if (url === STELLAR_PINNED_CONTRACTS.testnet.sorobanRpcUrl) {
        if (opts.liquid === null) return new Response(null, { status: 503 });
        return savingsRpc({ liquid: opts.liquid ?? 105_000_000n })(req, init);
      }
      calls.push(url);
      if (url === env.RAMP_AUTH_URL) {
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer partner-key');
        expect(JSON.parse(String(init?.body))).toMatchObject({
          account: walletAddress,
          anchorDomain,
          network,
        });
        return Response.json({
          account: opts.signerAccount ?? walletAddress,
          network,
          anchorDomain: opts.registeredDomain ?? anchorDomain,
          authToken: opts.partnerToken ?? 'provider-token',
          expiresAt: '2026-12-25T13:00:00Z',
        });
      }
      if (url === `https://${anchorDomain}/.well-known/stellar.toml`)
        return new Response(
          `TRANSFER_SERVER_SEP0024 = "https://${anchorDomain}/sep24"\nSIGNING_KEY = "${anchor.publicKey()}"`
        );
      if (url === `https://${anchorDomain}/sep24/info`)
        return Response.json({
          deposit: { USDC: opts.depositTerms ?? { enabled: true } },
          withdraw: { USDC: { enabled: true } },
        });
      if (url.match(/\/sep24\/transactions\/(deposit|withdraw)\/interactive$/)) {
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer provider-token');
        expect(JSON.parse(String(init?.body))).toMatchObject({
          asset_code: 'USDC',
          account: walletAddress,
          amount: '10.50',
        });
        return Response.json({
          type: 'interactive_customer_info_needed',
          id: 'external-123',
          url: `https://${anchorDomain}/open?client=123`,
        });
      }
      throw Error('unexpected request');
    },
    { preconnect: fetch.preconnect }
  );
  const app = new Hono<{ Bindings: RampWorkerEnv }>();
  const hooks = mountRampRoutes(app, { store, fetchImpl, now: () => now });
  const launch = (
    kind: 'deposit' | 'withdraw',
    override: Record<string, unknown> = {},
    settings = env
  ) =>
    app.request(
      moneyGram ? '/v1/ramp/moneygram/session' : '/v1/ramp/anchors/sep24/session',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...owner,
          network,
          kind,
          amount: '10.50',
          ...(!moneyGram ? { anchorDomain, assetCode: 'USDC' } : {}),
          ...override,
        }),
      },
      settings
    );
  const webhook = (
    tx: Record<string, unknown>,
    options: {
      clock?: number;
      tamper?: boolean;
      key?: ReturnType<typeof Keypair.random>;
      host?: string;
    } = {}
  ) => {
    const raw = JSON.stringify(moneyGram ? { transaction: tx } : tx);
    const timestamp = options.clock ?? now.getTime() / 1000;
    const signature = (options.key ?? anchor).sign(
      new TextEncoder().encode(`${timestamp}.${options.host ?? new URL(origin).hostname}.${raw}`)
    );
    const path = moneyGram ? '/v1/webhooks/moneygram' : '/v1/webhooks/ramp?anchor=' + anchorDomain;
    return app.request(
      path,
      {
        method: 'POST',
        body: raw + (options.tamper ? ' ' : ''),
        headers: {
          'Content-Type': 'application/json',
          Signature: 't=' + timestamp + ',s=' + btoa(String.fromCharCode(...signature)),
        },
      },
      env
    );
  };
  return { env, app, hooks, store, launch, webhook, calls, anchorDomain };
}

const deposit = {
  id: 'external-123',
  kind: 'deposit',
  status: 'completed',
  amount_out: '10.5000000',
  amount_out_asset: 'USDC',
  to: walletAddress,
  stellar_transaction_id: txHash,
};

test('MoneyGram rechecks provider limits and enabled assets before opening a session', async () => {
  for (const [depositTerms, status] of [
    [{ enabled: true, min_amount: 10.51 }, 422],
    [{ enabled: true, max_amount: 10.49 }, 422],
    [{ enabled: false }, 503],
    [{ enabled: true, min_amount: -1 }, 503],
    [{ enabled: true, min_amount: 10.5, max_amount: 10.5 }, 201],
  ] as const) {
    const { calls, launch, store } = await setup({ depositTerms });
    expect((await launch('deposit')).status).toBe(status);
    expect(calls.some((url) => url.endsWith('/interactive'))).toBe(status === 201);
    expect(await store.listAnchorSessions(owner.customerId)).toHaveLength(status === 201 ? 1 : 0);
  }
});

test('MoneyGram can still settle an open session after switching to the current anchor domain', async () => {
  const { launch, env, app, webhook, store } = await setup({
    anchorDomain: 'extstellar.moneygram.com',
  });
  expect((await launch('deposit')).status).toBe(201);
  Object.assign(env, { MONEYGRAM_ANCHOR_DOMAIN: 'extmgxanchor.moneygram.com' });
  expect(
    (
      await app.request(
        '/v1/ramp/moneygram/transactions/external-123?customerId=' + owner.customerId,
        {},
        env
      )
    ).status
  ).toBe(200);
  expect((await webhook(deposit)).status).toBe(200);
  expect((await store.listAnchorSessions(owner.customerId))[0]?.status).toBe('completed');
});

test('a withdrawal checks current main-account funds before opening MoneyGram, while deposits need no balance', async () => {
  const empty = await setup({ liquid: 104_999_999n });
  const insufficient = await empty.launch('withdraw');
  expect(insufficient.status).toBe(422);
  expect(await insufficient.json()).toMatchObject({ code: 'INSUFFICIENT_BALANCE' });
  expect(empty.calls).toEqual([]);
  expect(await empty.store.listAnchorSessions(owner.customerId)).toHaveLength(0);
  const offline = await setup({ liquid: null });
  expect((await offline.launch('withdraw')).status).toBe(503);
  expect(offline.calls).toEqual([]);
  expect((await offline.launch('deposit')).status).toBe(201);
  const funded = await setup({ liquid: 105_000_000n });
  expect((await funded.launch('withdraw')).status).toBe(201);
});

test('MoneyGram launch uses owner-bound partner credentials and returns no provider auth token', async () => {
  const { env, store, calls, launch, anchorDomain } = await setup();
  expect((await launch('deposit', {}, {})).status).toBe(503);
  expect((await launch('deposit', { workspaceId: 'other' })).status).toBe(403);
  expect((await launch('deposit', { network: 'stellar-mainnet' })).status).toBe(409);
  expect((await launch('deposit', { amount: '10.500001' })).status).toBe(400);
  expect((await launch('deposit', { account: destination, authToken: 'ignored' })).status).toBe(
    400
  );
  expect(
    (await launch('deposit', {}, { ...env, MONEYGRAM_CONTRACT_ACCOUNTS_ENABLED: 'false' })).status
  ).toBe(503);
  expect(calls).toHaveLength(0);
  const response = await launch('deposit');
  expect(response.status).toBe(201);
  const json = (await response.json()) as { anchorSession: AnchorSessionRecord };
  expect(JSON.stringify(json)).not.toContain('provider-token');
  expect(json.anchorSession).toMatchObject({
    ...owner,
    network,
    walletAddress,
    anchorDomain,
    amountCents: 1050,
    status: 'interactive_ready',
    externalTxId: 'external-123',
  });
  expect(await store.getAnchorSession(json.anchorSession.id)).toEqual(json.anchorSession);
  expect(calls).toHaveLength(4);
  const wrong = await setup({ signerAccount: destination });
  expect((await wrong.launch('deposit')).status).toBe(502);
  expect(wrong.calls).toHaveLength(1);
  const mismatched = await setup({
    partnerToken:
      'hdr.' + btoa(JSON.stringify({ sub: destination, exp: now.getTime() / 1000 + 200 })) + '.sig',
  });
  expect((await mismatched.launch('deposit')).status).toBe(502);
  expect(mismatched.calls).toHaveLength(1);
});

test('signed deposit notifications require the pinned key, fresh timestamp, exact owner, network, id, amount, issuer and hash', async () => {
  const { app, env, store, launch, webhook, calls } = await setup();
  const { anchorSession } = (await (await launch('deposit')).json()) as {
    anchorSession: AnchorSessionRecord;
  };
  for (const options of [
    { key: Keypair.random() },
    { tamper: true },
    { host: 'else.example.org' },
    { clock: now.getTime() / 1000 - 60 * 70 },
  ]) {
    expect((await webhook(deposit, options)).status).toBe(401);
  }
  expect((await webhook({ ...deposit, id: 'different' })).status).toBe(404);
  for (const invalid of [
    { kind: 'withdraw' },
    { network: 'SOL' },
    { amount_out_asset: 'EURC' },
    { amount_out_asset: 'stellar:USDC:' + destination },
    { amount_out: '10.5000001' },
    { to: destination },
    { stellar_transaction_id: 'not-a-hash' },
  ]) {
    expect((await webhook({ ...deposit, ...invalid })).status).toBeGreaterThanOrEqual(400);
  }
  expect((await store.getAnchorSession(anchorSession.id))?.revision).toBe(0);
  const responses = await Promise.all([webhook(deposit), webhook(deposit)]);
  expect(responses.map((r) => r.status)).toEqual([200, 200]);
  expect((await webhook({ ...deposit, stellar_transaction_id: 'fb'.repeat(32) })).status).toBe(409);
  expect((await webhook({ ...deposit, status: 'pending_anchor' })).status).toBe(200);
  expect(await store.getAnchorSession(anchorSession.id)).toMatchObject({
    status: 'completed',
    stellarTxHash: txHash,
    interactiveUrl: null,
  });
  const ledger = await store.listWalletCashflowByTransaction({ network, txHash });
  expect(ledger).toHaveLength(1);
  expect(ledger[0]).toMatchObject({
    ...owner,
    asset: 'USDC',
    amountMinor: '105000000',
    kind: 'income_inflow',
    category: 'cash_in',
    direction: 'inflow',
    provenance: 'anchor_ramp',
    referenceId: anchorSession.id,
  });
  expect(
    (await app.request('/v1/ramp/moneygram/transactions/external-123?customerId=other', {}, env))
      .status
  ).toBe(404);
  expect(
    (await app.request('/v1/ramp/moneygram/transactions/external-123?customerId=cust_1', {}, env))
      .status
  ).toBe(200);
  expect(calls).toHaveLength(4);
});

const instruction = {
  id: 'external-123',
  kind: 'withdrawal',
  status: 'pending_user_transfer_start',
  amount_in: '10.50',
  amount_in_asset: 'USDC',
  from: walletAddress,
  withdraw_anchor_account: destination,
};
function intentFor(session: AnchorSessionRecord): CanonicalTransferIntent {
  return {
    intentId: 'intent-1',
    customerId: session.customerId,
    lane: 'customer_self_custody',
    actionKind: 'anchor_cashout',
    family: 'stellar',
    network,
    walletAddress,
    asset: 'USDC',
    assetDecimals: 7,
    amountMinor: '105000000',
    feeMinor: '0',
    recipientAddress: destination,
    beneficiaryId: session.id,
    displayCurrency: 'USD',
    displayAmountCents: 1050,
    displayFeeCents: 0,
    nonce: 'nonce',
    expiresAt: session.expiresAt,
    createdAt: session.createdAt,
  };
}

test('an older provider snapshot cannot restore spending instructions or replace newer pickup details', async () => {
  const { store, launch, webhook, env } = await setup();
  const { anchorSession: s } = (await (await launch('withdraw')).json()) as {
    anchorSession: AnchorSessionRecord;
  };
  const current = () => store.getAnchorSession(s.id);
  const read = () => readAnchorWithdrawal(store, owner.customerId, s.id, now);
  const updated = '2026-02-02T13:00:00.123456Z';
  const stale = '2026-02-02T08:00:00.123455-05:00';
  const newer = '2026-02-02T13:00:00.123457Z';
  const { withdraw_anchor_account, ...details } = instruction;
  expect(
    (await webhook({ ...details, status: 'pending_customer_info_update', updated_at: updated }))
      .status
  ).toBe(200);
  const snapshot = await current();
  expect(await read()).toBeNull();
  for (const push of [
    { ...instruction, updated_at: stale },
    { ...instruction, updated_at: updated },
    { ...instruction },
    { ...instruction, updated_at: stale, withdraw_memo: 'stale' },
    {
      ...instruction,
      updated_at: stale,
      status: 'pending_user_transfer_complete',
      stellar_transaction_id: txHash,
      external_transaction_id: 'old',
    },
  ]) {
    expect((await webhook(push)).status).toBe(200);
    expect(await read()).toBeNull();
    expect(await current()).toEqual(snapshot);
  }
  expect((await webhook({ ...instruction, updated_at: 'invalid' })).status).toBe(400);
  expect((await webhook({ ...instruction, updated_at: newer })).status).toBe(200);
  expect(await read()).toMatchObject({ recipientAddress: withdraw_anchor_account });
  expect(
    (await webhook({ ...details, status: 'pending_customer_info_update', updated_at: newer }))
      .status
  ).toBe(200);
  expect(await read()).toBeNull();
  expect((await webhook({ ...instruction, updated_at: '2026-02-02T13:00:01Z' })).status).toBe(200);
  const input = { store, sessionId: s.id, now, intent: intentFor(s) };
  expect(await reserveAnchorWithdrawal(input)).toBe(true);
  const pickup = {
    ...instruction,
    status: 'pending_user_transfer_complete',
    stellar_transaction_id: txHash,
    external_transaction_id: 'current',
    updated_at: '2026-02-02T13:01:00Z',
  };
  expect((await webhook(pickup)).status).toBe(200);
  expect(
    (await webhook({ ...pickup, updated_at: updated, external_transaction_id: 'old' })).status
  ).toBe(200);
  await confirmAnchorWithdrawal({ ...input, txHash, blockOrLedger: 36 });
  expect(
    await readPickupReference(store, owner.customerId, s.id, env.APPROVAL_CONTINUATION_SECRET!)
  ).toBe('current');
});

test('MoneyGram pickup references require signed readiness, confirmed funding and the same owner', async () => {
  const { store, launch, webhook, env, app } = await setup();
  const s = ((await (await launch('withdraw')).json()) as { anchorSession: AnchorSessionRecord })
    .anchorSession;
  const secret = env.APPROVAL_CONTINUATION_SECRET!;
  const read = (customerId = owner.customerId, key = secret) =>
    readPickupReference(store, customerId, s.id, key);
  expect((await webhook(instruction)).status).toBe(200);
  const input = { store, sessionId: s.id, now, intent: intentFor(s) };
  expect(await reserveAnchorWithdrawal(input)).toBe(true);
  const reference = '00048719';
  const ready = {
    ...instruction,
    status: 'pending_user_transfer_complete',
    stellar_transaction_id: txHash,
    external_transaction_id: reference,
  };
  expect((await webhook(ready, { tamper: true })).status).toBe(401);
  expect((await webhook(ready)).status).toBe(200);
  expect((await store.getAnchorSession(s.id))?.status).toBe('pending_confirmation');
  expect(await read()).toBeNull();
  expect(await confirmAnchorWithdrawal({ ...input, txHash, blockOrLedger: 36 })).toMatchObject({
    status: 'pending_user_transfer_complete',
  });
  expect(await read('other')).toBeNull();
  expect(await read(owner.customerId, crypto.randomUUID())).toBeNull();
  expect(await read()).toBe(reference);
  const current = await store.getAnchorSession(s.id);
  expect(JSON.stringify(current)).not.toContain(reference);
  const response = await app.request(
    '/v1/ramp/moneygram/transactions/external-123?customerId=' + owner.customerId,
    {},
    env
  );
  const payload = await response.text();
  expect(payload).not.toContain(reference);
  expect(payload).not.toContain('sealedPickup');
  expect((await webhook(ready)).status).toBe(200);
  expect((await store.getAnchorSession(s.id))?.revision).toBe(current?.revision);
  expect((await webhook({ ...ready, external_transaction_id: '99999999' })).status).toBe(409);
  expect((await webhook({ ...ready, status: 'completed' })).status).toBe(200);
  expect(await read()).toBeNull();
  expect((await webhook(ready)).status).toBe(200);
  expect((await store.getAnchorSession(s.id))?.settlement).not.toHaveProperty('sealedPickup');
});

test('withdrawal signs only persisted instructions, reserves once and separates confirmed payment from pickup', async () => {
  const { store, launch, webhook } = await setup();
  const { anchorSession: s } = (await (await launch('withdraw')).json()) as {
    anchorSession: AnchorSessionRecord;
  };
  expect(await readAnchorWithdrawal(store, owner.customerId, s.id, now)).toBeNull();
  expect((await webhook(instruction)).status).toBe(200);
  expect(await readAnchorWithdrawal(store, 'other', s.id, now)).toBeNull();
  expect(
    await readAnchorWithdrawal(store, owner.customerId, s.id, new Date(s.expiresAt))
  ).toBeNull();
  expect(await readAnchorWithdrawal(store, owner.customerId, s.id, now)).toMatchObject({
    asset: 'USDC',
    network,
    amountCents: 1050,
    amountMinor: '105000000',
    recipientAddress: destination,
  });
  const intent = intentFor(s);
  const input = { store, sessionId: s.id, now, intent };
  for (const change of [
    { recipientAddress: walletAddress },
    { amountMinor: '105000001' },
    { beneficiaryId: 'other' },
    { recipientMemo: '123' },
  ]) {
    expect(await reserveAnchorWithdrawal({ ...input, intent: { ...intent, ...change } })).toBe(
      false
    );
  }
  expect(await reserveAnchorWithdrawal(input)).toBe(true);
  expect(await readAnchorWithdrawal(store, owner.customerId, s.id, now)).toBeNull();
  await releaseAnchorWithdrawal({ ...input, intent: { ...intent, intentId: 'other' } });
  expect(await readAnchorWithdrawal(store, owner.customerId, s.id, now)).toBeNull();
  await releaseAnchorWithdrawal(input);
  const reservations = await Promise.all([
    reserveAnchorWithdrawal(input),
    reserveAnchorWithdrawal({ ...input, intent: { ...intent, intentId: 'other' } }),
  ]);
  expect(reservations).toEqual([true, false]);
  await expect(
    confirmAnchorWithdrawal({ ...input, txHash, intent: { ...intent, amountMinor: '10000000' } })
  ).rejects.toThrow();
  await expect(confirmAnchorWithdrawal({ ...input, txHash: 'fake' })).rejects.toThrow();
  expect(await confirmAnchorWithdrawal({ ...input, txHash, blockOrLedger: 35 })).toMatchObject({
    status: 'pending_anchor',
    stellarTxHash: txHash,
  });
  expect(await confirmAnchorWithdrawal({ ...input, txHash, blockOrLedger: 35 })).toMatchObject({
    status: 'pending_anchor',
  });
  expect(
    (
      await webhook({
        ...instruction,
        status: 'pending_user_transfer_complete',
        stellar_transaction_id: txHash,
      })
    ).status
  ).toBe(200);
  expect((await store.getAnchorSession(s.id))?.status).toBe('pending_user_transfer_complete');
  expect(
    (await webhook({ ...instruction, status: 'completed', stellar_transaction_id: txHash })).status
  ).toBe(200);
  expect((await store.getAnchorSession(s.id))?.status).toBe('completed');
  const rows = await store.listWalletCashflowByTransaction({ network, txHash });
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    category: 'cash_out',
    direction: 'outflow',
    counterpartyAddress: destination,
    referenceId: s.id,
    amountMinor: '105000000',
  });
});

test('required classic withdrawal memo is never silently dropped on Soroban', async () => {
  const { store, launch, webhook } = await setup();
  const { anchorSession: s } = (await (await launch('withdraw')).json()) as {
    anchorSession: AnchorSessionRecord;
  };
  expect(
    (await webhook({ ...instruction, withdraw_memo_type: 'id', withdraw_memo: '12345' })).status
  ).toBe(200);
  expect((await store.getAnchorSession(s.id))?.status).toBe('memo_unsupported');
  expect(await readAnchorWithdrawal(store, owner.customerId, s.id, now)).toBeNull();
  expect(await reserveAnchorWithdrawal({ store, sessionId: s.id, intent: intentFor(s), now })).toBe(
    false
  );
});

test.each(['anchor-first', 'chain-first', 'sparse-first'])(
  'SEP-24 %s and Goldsky share one receipt through removal and replacement',
  async (order) => {
    const db = createSqliteHarnessStore();
    try {
      const { store, hooks, launch, webhook, env, anchorDomain } = await setup({
        store: db,
        anchorDomain: 'testanchor.stellar.org',
      });
      const { session: s } = (await (await launch('deposit')).json()) as {
        session: AnchorSessionRecord;
      };
      expect(new URL(s.interactiveUrl!).searchParams.get('on_change_callback')).toBe(
        origin + '/v1/webhooks/ramp?anchor=' + anchorDomain
      );
      const transfer = {
        network,
        txHash,
        logIndex: 4,
        ledger: 21,
        asset: 'USDC',
        amountMinor: '105000000',
        sender: destination,
        recipient: walletAddress,
      };
      const ingest = (row: Record<string, unknown>) =>
        processGoldskyCashflowWebhookBatch({
          store,
          now: () => now,
          payload: [row],
          onTransfer: (event) => hooks.onTransfer(event, env),
          onRemoval: (event) => hooks.onRemoval(event, env),
        });
      const sparse = {
        id: deposit.id,
        kind: 'deposit',
        status: 'completed',
        stellar_transaction_id: txHash,
      };
      if (order === 'chain-first') await ingest(transfer);
      expect((await webhook(order === 'anchor-first' ? deposit : sparse)).status).toBe(200);
      if (order === 'sparse-first') {
        expect((await store.getAnchorSession(s.id))?.status).toBe('pending_confirmation');
        expect(await store.listWalletCashflowByTransaction({ network, txHash })).toHaveLength(0);
      }
      await ingest(transfer);
      const rows = await store.listWalletCashflowByTransaction({ network, txHash });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        logIndex: 4,
        category: 'cash_in',
        referenceId: s.id,
        blockOrLedger: 21,
      });
      expect((await store.getAnchorSession(s.id))?.status).toBe('completed');
      await ingest({ ...transfer, _gs_op: 'd' });
      expect((await store.getAnchorSession(s.id))?.status).toBe('reversed');
      expect((await webhook(deposit)).status).toBe(200);
      expect((await store.getAnchorSession(s.id))?.status).toBe('reversed');
      expect(await store.listWalletCashflowByTransaction({ network, txHash })).toHaveLength(0);
      await ingest({ ...transfer, ledger: 22 });
      expect((await store.getAnchorSession(s.id))?.status).toBe('completed');
      expect(await store.listWalletCashflowByTransaction({ network, txHash })).toHaveLength(1);
    } finally {
      db.close();
    }
  }
);

const routeId = '9007199254740993';
const muxedDestination = new MuxedAccount(new Account(destination, '0'), routeId).accountId();
const withdrawal = { ...instruction, withdraw_anchor_account: muxedDestination };

function transferEvent(ledger: number, route: Record<string, string> = { u64: routeId }) {
  return {
    network,
    ledger,
    txHash,
    ledger_hash: ledger.toString(16).repeat(32),
    ledger_closed_at: now.toISOString(),
    id: ledger + '-' + txHash + '-op-0-event-4',
    transaction_successful: true,
    in_successful_contract_call: true,
    contractId: STELLAR_PINNED_CONTRACTS.testnet.usdcSac,
    topics: [{ symbol: 'transfer' }, { address: walletAddress }, { address: destination }],
    data: {
      map: [
        { key: { symbol: 'amount' }, val: { i128: '105000000' } },
        { key: { symbol: 'to_muxed_id' }, val: route },
      ],
    },
  };
}

test.each(['indexed', 'approval', 'provider'])(
  'muxed withdrawal with %s first keeps the routed counterparty and credits the base account once',
  async (order) => {
    const store = createSqliteHarnessStore();
    try {
      const { launch, webhook, hooks, env } = await setup({ store });
      const original = await store.getCustomerWallet(owner.customerId);
      if (!original) throw Error('sender missing');
      await store.upsertCustomerWallet({
        ...original,
        customerId: 'recipient',
        stellarAddress: destination,
        passkeyCredentialId: 'recipient-passkey',
      });
      const { anchorSession: s } = (await (await launch('withdraw')).json()) as {
        anchorSession: AnchorSessionRecord;
      };
      expect((await webhook(withdrawal)).status).toBe(200);
      expect(await readAnchorWithdrawal(store, owner.customerId, s.id, now)).toMatchObject({
        recipientAddress: muxedDestination,
      });
      const intent = { ...intentFor(s), recipientAddress: muxedDestination };
      const input = { store, sessionId: s.id, intent, now };
      expect(await reserveAnchorWithdrawal({ ...input, intent: intentFor(s) })).toBe(false);
      expect(
        await reserveAnchorWithdrawal({ ...input, intent: { ...intent, recipientMemo: routeId } })
      ).toBe(false);
      expect(await reserveAnchorWithdrawal(input)).toBe(true);
      const provider = () =>
        webhook({ ...withdrawal, status: 'completed', stellar_transaction_id: txHash });
      const confirm = () => confirmAnchorWithdrawal({ ...input, txHash, blockOrLedger: 35 });
      const recipients: string[] = [];
      const ingest = (row: Record<string, unknown>, goldsky = false) =>
        (goldsky ? processGoldskyCashflowWebhookBatch : processStellarSacCashflowWebhookBatch)({
          store,
          now: () => now,
          payload: [row],
          onTransfer: (event) => hooks.onTransfer(event, env),
          onRemoval: (event) => hooks.onRemoval(event, env),
          onDeposits: async (rows) => {
            for (const depositRow of rows) recipients.push(depositRow.recipientAddress);
          },
        });
      const originalEvent = transferEvent(35);
      if (order === 'approval') {
        await confirm();
        const changed = await webhook({
          ...withdrawal,
          status: 'completed',
          stellar_transaction_id: txHash,
          withdraw_memo_type: 'id',
          withdraw_memo: routeId,
        });
        expect(changed.status).toBe(409);
        expect((await store.getAnchorSession(s.id))?.status).toBe('pending_anchor');
      }
      if (order === 'provider') expect((await provider()).status).toBe(200);
      await ingest(originalEvent);
      expect(recipients).toEqual([destination]);
      if (order === 'provider')
        expect((await store.getAnchorSession(s.id))?.status).toBe('completed');
      await confirm();
      expect((await provider()).status).toBe(200);
      await ingest({ ...originalEvent, _gs_op: 'i' }, true);
      await ingest(transferEvent(35, { u64: '9007199254740992' }));
      const legs = () => store.listWalletCashflowByTransaction({ network, txHash });
      expect(await legs()).toHaveLength(2);
      expect(await legs()).toContainEqual(
        expect.objectContaining({
          direction: 'outflow',
          counterpartyAddress: muxedDestination,
          category: 'cash_out',
          referenceId: s.id,
          logIndex: 4,
        })
      );
      expect(await legs()).toContainEqual(
        expect.objectContaining({
          direction: 'inflow',
          customerId: 'recipient',
          counterpartyAddress: walletAddress,
          logIndex: 4,
        })
      );
      await ingest({ ...originalEvent, _gs_op: 'd' }, true);
      await confirm();
      await ingest(originalEvent);
      expect(await legs()).toHaveLength(0);
      expect((await store.getAnchorSession(s.id))?.status).toBe('reversed');
      await ingest(transferEvent(36));
      await ingest({ ...originalEvent, _gs_op: 'd' }, true);
      expect(await legs()).toHaveLength(2);
      expect(await store.getAnchorSession(s.id)).toMatchObject({
        status: 'completed',
        settlement: { counterparty: muxedDestination, blockOrLedger: 36 },
      });
    } finally {
      store.close();
    }
  }
);

test.each(['wrong ID', 'text memo', 'unknown account', 'plain account'])(
  'a receipt with %s cannot settle a muxed withdrawal',
  async (mismatch) => {
    const { store, launch, webhook } = await setup();
    const { anchorSession: s } = (await (await launch('withdraw')).json()) as {
      anchorSession: AnchorSessionRecord;
    };
    expect((await webhook(withdrawal)).status).toBe(200);
    const intent = { ...intentFor(s), recipientAddress: muxedDestination };
    const input = { store, sessionId: s.id, intent, now };
    expect(await reserveAnchorWithdrawal(input)).toBe(true);
    const event =
      mismatch === 'wrong ID'
        ? transferEvent(35, { u64: '9007199254740992' })
        : mismatch === 'text memo'
          ? transferEvent(35, { string: routeId })
          : {
              network,
              txHash,
              ledger: 35,
              logIndex: 4,
              asset: 'USDC',
              senderAddress: walletAddress,
              recipientAddress: mismatch === 'unknown account' ? null : destination,
              amountMinor: '105000000',
            };
    await processGoldskyCashflowWebhookBatch({ store, now: () => now, payload: [event] });
    expect(await store.listWalletCashflowByTransaction({ network, txHash })).toHaveLength(1);
    await expect(
      confirmAnchorWithdrawal({ ...input, txHash, blockOrLedger: 35 })
    ).rejects.toThrow();
    expect(
      (await webhook({ ...withdrawal, status: 'completed', stellar_transaction_id: txHash })).status
    ).toBe(409);
    expect((await store.getAnchorSession(s.id))?.settlement.confirmedAt).toBeUndefined();
  }
);

test.each([
  ['missing', { withdraw_anchor_account: undefined }, 'pending_instructions', 'completed'],
  [
    'memo-only',
    { withdraw_memo_type: 'id', withdraw_memo: routeId },
    'memo_unsupported',
    'memo_unsupported',
  ],
] as const)(
  'a completed notification with %s instructions is insufficient for a withdrawal',
  async (_, details, initial, later) => {
    const { store, launch, webhook, hooks, env } = await setup();
    const { anchorSession: s } = (await (await launch('withdraw')).json()) as {
      anchorSession: AnchorSessionRecord;
    };
    const callback = {
      ...instruction,
      ...details,
      status: 'completed',
      stellar_transaction_id: txHash,
    };
    expect((await webhook(callback)).status).toBe(200);
    const event = {
      network,
      txHash,
      ledger: 35,
      logIndex: 4,
      asset: 'USDC',
      senderAddress: walletAddress,
      recipientAddress: destination,
      amountMinor: '105000000',
    };
    await processGoldskyCashflowWebhookBatch({
      store,
      now: () => now,
      payload: [event],
      onTransfer: (row) => hooks.onTransfer(row, env),
    });
    expect((await webhook(callback)).status).toBe(200);
    expect((await store.getAnchorSession(s.id))?.settlement.confirmedAt).toBeUndefined();
    expect((await store.getAnchorSession(s.id))?.status).toBe(initial);
    expect(
      (await store.listWalletCashflowByTransaction({ network, txHash }))[0]?.referenceId
    ).not.toBe(s.id);
    expect(
      (
        await webhook({
          ...callback,
          withdraw_anchor_account: destination,
          withdraw_memo: undefined,
          withdraw_memo_type: undefined,
        })
      ).status
    ).toBe(200);
    expect((await store.getAnchorSession(s.id))?.status).toBe(later);
  }
);
