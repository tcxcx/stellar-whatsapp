import { Asset, Networks, type Transaction, TransactionBuilder } from '@stellar/stellar-sdk';
import { createD1HarnessStore, ensureD1Schema } from '@stellar-whatsapp/db';
import {
  readStellarOutcome,
  STELLAR_PINNED_CONTRACTS,
  STELLAR_SIGNATURE_LEDGERS,
} from '@stellar-whatsapp/wallet-stellar';
import { afterEach, beforeEach, expect, mock, setSystemTime, spyOn, test } from 'bun:test';
import { createSqliteBackedD1Shim } from '../../../../packages/db/src/d1-test-shim';
import { signServiceRequest } from '../service-auth';
import { testPasskey } from '../testing/passkey';
import { enableReceipts } from '../testing/receipts';
import { address, hashOf, minutes, network, origin, pasillo, request } from '../testing/payment';
import { stellarNode } from '../testing/stellar-node';
import { bundledWorker } from '../testing/worker';
import { scheduleClaimReturn } from './claim-expiry';
import { redeemClaim } from './claims';
import { enrollmentBody } from './registration-fixture';

beforeEach(() => {
  setSystemTime(new Date('2026-10-12T12:00:00.000Z'));
});
afterEach(() => {
  mock.restore();
  setSystemTime();
});

const paid = { payment: 'approved', request: 'claimed' };
const pending = { payment: 'submitted', request: 'paying' };
const uncertain = { payment: 'broadcast_uncertain', request: 'paying' };
const released = { payment: 'failed', request: 'open' };

test('a payment reaches its end when no outside event reports it', async () => {
  const f = await request();
  expect((await f.approve()).status).toBe(202);
  expect(await f.status()).toEqual(pending);
  expect(f.watcher.next()).toBeWithin(1, 5_000);
  await f.watcher.fire();
  expect(await f.status()).toEqual(pending);

  const txHash = f.node.include(f.lastSent());
  await f.watcher.fire();
  expect(await f.status()).toEqual(paid);
  expect(f.watcher.next()).toBeNull();
  expect(f.node.sent).toHaveLength(1);
  expect(
    await f.store.findRemittanceSettlement({ workspaceId: 'ws_ana', customerId: 'ana', txHash })
  ).toMatchObject({ status: 'paid', sendAmountCents: 2_500 });
});

/** Ana's payment to Beto, who asked for a message about each payment. */
async function betoListens() {
  const phone = { reachable: true, messages: [] as string[] };
  const f = await request({
    async whatsapp({ to, body }) {
      expect(to).toEndWith('15550100002');
      if (!phone.reachable) return { ok: false, status: 503, error: 'Unavailable' };
      phone.messages.push(body);
      return { ok: true, status: 200, messageId: 'test', responseBody: {} };
    },
  });
  await enableReceipts(f.store, 'beto');
  expect((await f.approve()).status).toBe(202);
  const txHash = f.node.include(f.lastSent());
  return { ...f, phone, txHash };
}
const received = [expect.stringContaining('$25,00 USD')];

test('whoever was paid hears about it when no outside event reports it', async () => {
  const { watcher, phone, status } = await betoListens();
  await watcher.fire();
  expect(await status()).toEqual(paid);
  expect(phone.messages).toEqual(received);
  expect(watcher.next()).toBeNull();
});

test('a message that cannot go out yet is tried again although the payment is over', async () => {
  const { watcher, phone, status } = await betoListens();
  phone.reachable = false;
  await watcher.fire();
  await watcher.fire();
  expect(await status()).toEqual(paid);
  expect(phone.messages).toEqual([]);

  phone.reachable = true;
  await watcher.fire();
  expect(phone.messages).toEqual(received);
  expect(watcher.next()).toBeNull();
});

test.each(['push first', 'check first'])(
  'a push and a check that report the same transfer tell and count it once, %s',
  async (order) => {
    const { app, env, store, watcher, phone, txHash } = await betoListens();
    const ledger = 6_500_000;
    const push = async () => {
      const row = {
        network,
        id: `${ledger}-${txHash}-op-0-event-0`,
        contract_id: STELLAR_PINNED_CONTRACTS.testnet.usdcSac,
        transaction_hash: txHash,
        transaction_successful: true,
        in_successful_contract_call: true,
        ledger_sequence: ledger,
        ledger_hash: 'c'.repeat(64),
        ledger_closed_at: new Date().toISOString(),
        topics: JSON.stringify([
          { symbol: 'transfer' },
          { address: address(1) },
          { address: address(2) },
        ]),
        data: JSON.stringify({ i128: '250000000' }),
        _gs_op: 'i',
      };
      const response = await app.request(
        '/v1/webhooks/stellar-events',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-webhook-secret': 'local-events' },
          body: JSON.stringify([row]),
        },
        { ...env, STELLAR_WEBHOOK_SECRET: 'local-events' }
      );
      expect(response.status, await response.clone().text()).toBe(200);
    };
    const reports = [push, () => watcher.fire()];
    if (order === 'check first') reports.reverse();
    for (const report of reports) await report();
    expect(phone.messages).toEqual(received);
    const legs = await store.listWalletCashflowByTransaction({ network, txHash });
    expect(legs.map(({ customerId, direction }) => [customerId, direction]).sort()).toEqual([
      ['ana', 'outflow'],
      ['beto', 'inflow'],
    ]);
    expect(watcher.next()).toBeNull();
  }
);

test('a payment that no ledger can include any more fails and frees the request', async () => {
  const f = await request();
  await f.approve();
  const waits: number[] = [];
  while (f.watcher.next() !== null) {
    waits.push(f.watcher.next()!);
    const valid = Date.now() < Number(f.lastSent().timeBounds!.maxTime) * 1000;
    if (valid) expect(await f.status()).toEqual(pending);
    await f.watcher.fire();
  }
  expect(await f.status()).toEqual(released);
  expect(waits).toEqual([...waits].sort((a, b) => a - b));
  expect(waits.at(-1)!).toBeGreaterThan(waits[0]!);
  expect(f.node.sent).toHaveLength(1);
});

test('a payment that the network rejected frees the request', async () => {
  const f = await request();
  await f.approve();
  f.node.include(f.lastSent(), 'FAILED');
  await f.watcher.fire();
  expect(await f.status()).toEqual(released);
  expect(f.watcher.next()).toBeNull();
});

test('a node that is unreachable or has lost its history cannot decide a payment', async () => {
  const f = await request();
  await f.approve();
  f.node.offline = true;
  for (let i = 0; i < 12; i++) await f.watcher.fire();
  expect(await f.status()).toEqual(pending);
  f.node.offline = false;
  f.node.oldestLedgerCloseTime = Math.floor(Date.now() / 1000);
  await f.watcher.fire();
  expect(await f.status()).toEqual(pending);
  f.node.include(f.lastSent());
  await f.watcher.fire();
  expect(await f.status()).toEqual(paid);
});

test.each(['event first', 'check first'])(
  'an event and a check that report the same payment record it once, %s',
  async (order) => {
    const f = await request();
    await f.approve();
    const event = {
      network,
      txHash: f.node.include(f.lastSent()),
      status: 'confirmed',
      blockOrLedger: 6_500_000,
      blockHash: 'c'.repeat(64),
      envelopeXdr: f.lastSent().toXdr(),
    } as const;
    const report = async () => {
      const push = new Request(origin + '/v1/webhooks/transactions', {
        method: 'POST',
        body: JSON.stringify(event),
      });
      const signed = await signServiceRequest(push, 'local-receipts', new Date());
      const env = { ...f.env, TRANSACTION_RECEIPT_SECRET: 'local-receipts' };
      expect((await f.app.fetch(signed, env)).status).toBe(200);
    };
    if (order === 'event first') await report();
    else await f.watcher.fire();
    const audit = await f.store.listAuditEvents('ws_ana');
    const spending = await f.store.listWalletCashflowByTransaction(event);
    expect(await f.status()).toEqual(paid);
    expect(spending.length).toBeGreaterThan(0);

    if (order === 'event first') await f.watcher.fire();
    else await report();
    expect(await f.status()).toEqual(paid);
    expect(await f.store.listAuditEvents('ws_ana')).toEqual(audit);
    expect(await f.store.listWalletCashflowByTransaction(event)).toHaveLength(spending.length);
    expect(f.watcher.next()).toBeNull();
  }
);

test('a request is freed even when the server stopped between the failure and the release', async () => {
  const f = await request();
  await f.approve();
  f.node.include(f.lastSent(), 'FAILED');
  spyOn(f.store, 'updateClaimablePaymentLinkStatus').mockRejectedValueOnce(new Error('stopped'));
  await f.watcher.fire();
  expect(await f.status()).toEqual({ payment: 'failed', request: 'paying' });
  await f.watcher.fire();
  expect(await f.status()).toEqual(released);
  expect(f.watcher.next()).toBeNull();
});

test('an approval that takes almost two minutes to send still pays', async () => {
  const f = await request();
  const slow = Promise.withResolvers<void>();
  f.node.slow = slow.promise;
  const approval = f.approve();
  while (f.watcher.next() === null || (await f.status()).request !== 'paying') await Bun.sleep(1);
  const takenAt = Date.now();
  while (Date.now() + f.watcher.next()! - takenAt < 2 * minutes) await f.watcher.fire();

  slow.resolve();
  expect((await approval).status).toBe(202);
  f.node.include(f.lastSent());
  while (f.watcher.next() !== null) await f.watcher.fire();
  expect(await f.status()).toEqual(paid);
});

test('an approval that was taken up but never sent fails, and cannot be sent later', async () => {
  const f = await request();
  const slow = Promise.withResolvers<void>();
  f.node.slow = slow.promise;
  const approval = f.approve();
  while (f.watcher.next() === null || (await f.status()).request !== 'paying') await Bun.sleep(1);
  while (f.watcher.next() !== null) await f.watcher.fire();
  expect(await f.status()).toEqual(released);

  slow.resolve();
  expect(await (await approval).json()).toMatchObject({ status: 'processing' });
  expect(f.node.sent).toHaveLength(0);
  expect(await f.status()).toEqual(released);
});

test.each([
  ['envelope', 'SUCCESS'],
  ['envelope', 'FAILED'],
  ['fee bump', 'SUCCESS'],
  ['fee bump', 'FAILED'],
  ['inner transaction', 'SUCCESS'],
  ['inner transaction', 'FAILED'],
] as const)('a relay job ends once the relay names its %s, %s', async (named, result) => {
  const f = await request({ relay: 'channels' });
  expect((await f.approve()).status).toBe(202);
  await f.watcher.fire();
  expect(await f.status()).toEqual(uncertain);
  const job = f.node.jobs.get('job-1')!;
  const envelope =
    named === 'envelope'
      ? job.tx
      : TransactionBuilder.buildFeeBumpTransaction(
          f.escrow.publicKey(),
          '200',
          job.tx,
          Networks.TESTNET
        );
  job.hash = hashOf(named === 'fee bump' ? envelope : job.tx);
  await f.watcher.fire();
  expect(await f.status()).toEqual(uncertain);
  f.node.include(envelope, result);
  await f.watcher.fire();
  expect(await f.status()).toEqual(result === 'SUCCESS' ? paid : released);
  expect(f.watcher.next()).toBeNull();
  expect(f.node.sent).toHaveLength(1);
});

test('a relay job fails only after its approval expired unused', async () => {
  const f = await request({ relay: 'channels' });
  const signedAt = Date.now();
  await f.approve();
  const job = f.node.jobs.get('job-1')!;
  job.status = 'failed';
  const expiry = signedAt + STELLAR_SIGNATURE_LEDGERS * 5_000;
  await f.watcher.fireUntil(expiry);
  expect(await f.status()).toEqual(uncertain);
  while (f.watcher.next() !== null) await f.watcher.fire();
  expect(await f.status()).toEqual(released);
  expect(Date.now() - expiry).toBeWithin(0, 30 * minutes);
  expect(f.node.sent).toHaveLength(1);
});

test('a dropped relay job ends even when the node is down for most of the time that can prove it', async () => {
  const f = await request({ relay: 'channels' });
  const signedAt = Date.now();
  await f.approve();
  f.node.jobs.get('job-1')!.status = 'failed';
  while (f.watcher.next() !== null) {
    f.node.offline = Date.now() + f.watcher.next()! < signedAt + 45 * minutes;
    await f.watcher.fire();
  }
  expect(await f.status()).toEqual(released);
});

const approvalNonce = (tx: Transaction) =>
  (tx.operations[0] as { auth: { credentials: { address: { nonce: bigint } } }[] }).auth[0]!
    .credentials.address.nonce;

test('a relay job whose approval was used is never declared failed', async () => {
  const f = await request({ relay: 'channels' });
  await f.approve();
  f.node.useApproval(approvalNonce(f.node.jobs.get('job-1')!.tx));
  await f.watcher.fireUntil(Date.now() + 9 * 24 * 60 * minutes);
  expect(await f.status()).toEqual(uncertain);
  expect(f.watcher.next()).toBeNull();
});

test.each([
  ['paid', paid],
  ['used but never named', uncertain],
  ['never used', released],
] as const)(
  'a payment that the relay refused is approved again, sent once and ends right, %s',
  async (end, expected) => {
    const f = await request({ relay: 'channels' });
    f.node.refusal = 'POOL_CAPACITY';
    for (let attempt = 0; attempt < 3; attempt++) {
      expect(await (await f.approve()).json()).toMatchObject({ ok: false, retry: true });
      expect(await f.status()).toEqual({ payment: 'waiting', request: 'open' });
    }
    await f.watcher.fire();
    expect(await f.status()).toEqual({ payment: 'waiting', request: 'open' });
    expect(f.node.sent).toHaveLength(0);

    f.node.refusal = undefined;
    expect((await f.approve()).status).toBe(202);
    const job = f.node.jobs.get('job-1')!;
    if (end === 'paid') job.hash = f.node.include(job.tx);
    if (end === 'used but never named') f.node.useApproval(approvalNonce(job.tx));
    await f.watcher.fireUntil(Date.now() + 9 * 24 * 60 * minutes);
    expect(await f.status()).toEqual(expected);
    expect(f.node.sent).toHaveLength(1);
  }
);

test('a used approval is never called unused, whenever the ledger is asked', async () => {
  const node = stellarNode();
  const signedAt = node.latestLedger();
  const startedAt = Date.now();
  const used = 7n;
  node.useApproval(used);
  const ask = async (nonce: bigint, extended: number) => {
    const expirationLedger = signedAt + STELLAR_SIGNATURE_LEDGERS + extended;
    const authorization = { address: address(1), nonce: nonce.toString(), expirationLedger };
    const broadcast = { startedAt: new Date(startedAt).toISOString(), authorization };
    const { fetchImpl } = node;
    return (await readStellarOutcome({ network, broadcast, fetchImpl })).kind;
  };
  const settled: number[] = [];
  for (let age = STELLAR_SIGNATURE_LEDGERS; age < 2.5 * STELLAR_SIGNATURE_LEDGERS; age++) {
    setSystemTime(new Date(startedAt + age * 5_000));
    expect(await ask(used, 1)).toBe('unknown');
    if ((await ask(8n, 0)) === 'impossible') settled.push(age);
  }
  // The checks of the first hour are at most five minutes apart, so several fall into this span.
  expect((settled.at(-1)! - settled[0]!) * 5_000).toBeGreaterThan(20 * minutes);
  expect(settled.at(-1)! * 5_000).toBeLessThan(60 * minutes);
});

test('production refuses an approval that nothing would follow, and keeps it usable', async () => {
  const f = await request();
  const production = {
    ENVIRONMENT: 'production',
    STELLAR_NETWORK: network,
    WALLET_LIMITS: { singleUsdCents: 250_000, rolling24hUsdCents: 1_000_000 },
  };
  const refused = await f.approve({ ...production, PAYMENT_CHECKS: undefined });
  expect(await refused.clone().text()).toContain('PAYMENT_CHECKS_UNAVAILABLE');
  expect(refused.status).toBe(503);
  expect(await f.status()).toEqual({ payment: 'waiting', request: 'open' });
  expect(f.node.sent).toHaveLength(0);
  const accepted = await f.approve(production);
  expect(accepted.status, await accepted.clone().text()).toBe(202);
});

/** Ana sent 8 dollars as a link that nobody has opened. It is valid for an hour. */
function gift(f: Awaited<ReturnType<typeof pasillo>>, id = 'gift', amountCents = 800) {
  const usdc = new Asset('USDC', STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer);
  expect(usdc.contractId(Networks.TESTNET)).toBe(STELLAR_PINNED_CONTRACTS.testnet.usdcSac);
  const amount = BigInt(amountCents) * 100_000n;
  const funding = f.node.transfer(address(1), f.escrow.publicKey(), amount);
  return f.store.saveClaimablePaymentLink({
    id,
    senderCustomerId: 'ana',
    workspaceId: 'ws_ana',
    kind: 'claimable_link',
    claimCodeHash: 'hash of ' + id,
    amountCents,
    currency: 'USD',
    assetCode: 'USDC',
    onchainEscrowId: f.escrow.publicKey(),
    status: 'funded',
    txHash: f.node.include(funding),
    expiresAt: new Date(Date.now() + 60 * minutes).toISOString(),
  });
}

/** Links that come back by themselves at their deadline. */
async function expiringLinks() {
  const { d1: DB } = createSqliteBackedD1Shim();
  await ensureD1Schema(DB);
  const f = await pasillo({ DB });
  spyOn(globalThis, 'fetch').mockImplementation(f.node.fetchImpl);
  // Returns take turns, and one that waits for its turn moves the clock like an alarm does.
  const wait = (done: () => void, ms = 0) => {
    setSystemTime(new Date(Date.now() + ms));
    done();
  };
  spyOn(globalThis, 'setTimeout').mockImplementation(wait as typeof setTimeout);
  return {
    ...f,
    async gift(id?: string, amountCents?: number) {
      const link = await gift(f, id, amountCents);
      await scheduleClaimReturn(f.env, link);
      return { ...link, deadline: Date.parse(link.expiresAt) };
    },
    status: async (id = 'gift') => (await f.store.getClaimablePaymentLink(id))?.status,
    async finish() {
      while (f.watcher.next() !== null) await f.watcher.fire();
    },
  };
}

test('an unopened link comes back once, even when the network was down for a day', async () => {
  const f = await expiringLinks();
  const { deadline } = await f.gift();
  const state = async () => {
    const health = await f.app.request('/health', {}, f.env);
    const { stuckPayments } = (await health.json()) as { stuckPayments: number };
    return [await f.status(), stuckPayments];
  };
  expect(await state()).toEqual(['funded', 0]);

  f.node.offline = true;
  await f.watcher.fireUntil(deadline + 24 * 60 * minutes);
  expect(await state()).toEqual(['funded', 1]);
  f.node.offline = false;
  await f.watcher.fire();
  f.node.include(f.lastSent());
  await f.finish();
  expect(await state()).toEqual(['returned', 0]);
  expect(f.node.sent).toHaveLength(1);
});

test('links that expire together all come back, though one account returns them all', async () => {
  const f = await expiringLinks();
  const ids = ['a', 'b', 'c', 'd'];
  for (const [i, id] of ids.entries()) await f.gift(id, 800 + i);
  let landed = 0;
  while (f.watcher.next() !== null) {
    await f.watcher.fire();
    if (f.node.sent[landed]) f.node.include(f.node.sent[landed++]!);
  }
  expect(await Promise.all(ids.map(f.status))).toEqual(ids.map(() => 'returned'));
  expect(f.node.sent).toHaveLength(ids.length);
});

test('a return that the network keeps dropping is sent ever less often until it lands', async () => {
  const f = await expiringLinks();
  const { deadline } = await f.gift();
  const sentAt: number[] = [];
  const nextReturn = async () => {
    while (f.node.sent.length === sentAt.length) await f.watcher.fire();
    sentAt.push(Date.now());
  };
  while (Date.now() < deadline + 3 * 24 * 60 * minutes) await nextReturn();
  const waits = sentAt.slice(1).map((at, i) => at - sentAt[i]!);
  expect(waits).toEqual([...waits].sort((a, b) => a - b));
  expect(waits.at(-1)! / minutes).toBeWithin(6 * 60, 6 * 60 + 5);

  f.node.include(f.lastSent());
  await f.finish();
  expect(await f.status()).toBe('returned');
});

test('money comes back when a claim still under way at the deadline fails', async () => {
  const f = await expiringLinks();
  const { deadline, ...link } = await f.gift();
  setSystemTime(new Date(deadline - 1_000));
  const payout = await redeemClaim({
    store: f.store,
    env: f.env,
    now: () => new Date(),
    claimant: (await f.store.getCustomerWallet('beto'))!,
    link,
    fetchImpl: (async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url) !== 'https://horizon.example/transactions')
        return f.node.fetchImpl(url, init);
      await f.watcher.fireUntil(deadline);
      const extras = { result_codes: { transaction: 'tx_failed' } };
      return Response.json({ extras }, { status: 400 });
    }) as typeof fetch,
  });
  expect(payout.status).toBe(422);
  expect(await f.status()).toBe('funded');

  while (!f.node.sent.length) await f.watcher.fire();
  f.node.include(f.lastSent());
  await f.finish();
  expect(await f.status()).toBe('returned');
});

test.each(['confirmed', 'impossible'])(
  'a claim payout ends as %s without an event',
  async (end) => {
    const f = await pasillo();
    const link = await gift(f);
    const claimant = (await f.store.getCustomerWallet('beto'))!;
    const payout = await redeemClaim({
      store: f.store,
      env: f.env,
      now: () => new Date(),
      fetchImpl: f.node.fetchImpl,
      claimant,
      link,
    });
    expect(payout.status).toBe(202);
    const status = async () => (await f.store.getClaimablePaymentLink('gift'))?.status;
    await f.watcher.fire();
    expect(await status()).toBe('redeeming');
    if (end === 'confirmed') f.node.include(f.lastSent());
    while (f.watcher.next() !== null) await f.watcher.fire();
    expect(await status()).toBe(end === 'confirmed' ? 'claimed' : 'funded');
    expect(f.node.sent).toHaveLength(1);
  }
);

test.each([
  ['sponsor', 'included', 'completed'],
  ['sponsor', 'dropped', 'deploy_failed'],
  ['channels', 'included', 'completed'],
  ['channels', 'dropped', 'deploy_failed'],
] as const)('a new account that the %s relay leaves %s ends as %s', async (relay, fate, end) => {
  const f = await pasillo({ relay });
  const headers = { 'content-type': 'application/json' };
  const start = await f.app.request('/v1/onboarding/sessions', {
    method: 'POST',
    headers,
    body: JSON.stringify({ customerId: 'caro', workspaceId: 'ws_caro' }),
  });
  const { sessionId, token } = (await start.json()) as { sessionId: string; token: string };
  const passkey = await testPasskey(Buffer.from('caro-key').toString('base64url'));
  const body = await enrollmentBody(f.app, sessionId, {
    token,
    passkey: {
      credentialId: passkey.credentialId,
      publicKeySpkiBase64Url: passkey.spki,
      rpId: 'approve.pasillo.app',
    },
  });
  const path = '/v1/onboarding/' + sessionId + '/complete';
  const complete = await f.app.request(path, { method: 'POST', headers, body }, f.env);
  expect(complete.status, await complete.clone().text()).toBe(202);
  const sentAt = Date.now();
  const state = async () =>
    (await f.store.getWalletApprovalSession(sessionId))?.executionResult as {
      status: string;
      profile: { stellarAddress: string };
    };
  if (fate === 'included') {
    f.node.accounts.add((await state()).profile.stellarAddress);
    // Channels never names the transaction, so the account itself is the only evidence.
    if (relay === 'sponsor') f.node.include(f.lastSent());
  }
  while (f.watcher.next() !== null) await f.watcher.fire();
  expect((await state()).status).toBe(end);
  expect(Boolean(await f.store.getCustomerWallet('caro'))).toBe(end === 'completed');
  expect(Date.now() - sentAt).toBeLessThan(2 * 60 * minutes);
  expect(f.node.sent).toHaveLength(1);
});

test('a customer can still approve while the request limiter is down', async () => {
  const f = await request();
  const REQUEST_LIMITS = { limit: () => Promise.reject(new Error('limiter down')) };
  expect((await f.approve({ REQUEST_LIMITS })).status).toBe(202);
  expect(f.node.sent).toHaveLength(1);
});

test('a real Workers alarm finishes a payment that no event reports', async () => {
  setSystemTime();
  const node = stellarNode();
  const { Miniflare, convertV4MiniflareOptions, script } = await bundledWorker(
    `export { PaymentChecks, default } from '../index';`,
    import.meta.dir
  );
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      cf: false,
      script,
      compatibilityDate: '2026-03-01',
      compatibilityFlags: ['nodejs_compat'],
      bindings: {
        OZ_CHANNELS_API_KEY: 'local',
        OZ_CHANNELS_BASE_URL: 'https://relay.example',
        STELLAR_NETWORK: network,
        APPROVAL_ORIGIN: origin,
        APPROVAL_RP_ID: 'approve.pasillo.app',
      },
      d1Databases: ['DB'],
      durableObjects: { PAYMENT_CHECKS: { className: 'PaymentChecks', useSQLite: true } },
      outboundService: async (req: Request) =>
        node.fetchImpl(req.url, { method: req.method, body: await req.text() }),
    })
  );
  try {
    const db = await mf.getD1Database('DB');
    await ensureD1Schema(db);
    const f = await request({ relay: 'channels', node, store: createD1HarnessStore(db) });
    const checks = await mf.getDurableObjectNamespace('PAYMENT_CHECKS');
    const PAYMENT_CHECKS = {
      idFromName: (name: string) => checks.idFromName(name),
      get: (id: unknown) => ({
        fetch: async (req: Request) =>
          checks.get(id).fetch(req.url, { method: 'POST', body: await req.text() }),
      }),
    };
    expect((await f.approve({ PAYMENT_CHECKS })).status).toBe(202);
    const job = node.jobs.get('job-1')!;
    job.hash = node.include(job.tx);
    const deadline = Date.now() + 60_000;
    while ((await f.status()).payment !== 'approved' && Date.now() < deadline) await Bun.sleep(100);
    expect(await f.status()).toEqual(paid);
    expect(node.sent).toHaveLength(1);
  } finally {
    await mf.dispose();
  }
}, 120_000);

test('the health page counts payments that have waited too long, and names nobody', async () => {
  const f = await request();
  const health = async () => {
    const res = await f.app.request('/health', {}, f.env);
    expect(res.status).toBe(200);
    return res.text();
  };
  const stuck = async () => JSON.parse(await health()).stuckPayments;
  expect(await stuck()).toBe(0);
  await f.approve();
  f.node.offline = true;
  expect(await stuck()).toBe(0);
  await f.watcher.fireUntil(Date.now() + 15 * minutes);
  expect(await stuck()).toBe(1);
  expect(await health()).not.toMatch(/ana|beto|dinner|15550100/i);
  f.node.offline = false;
  f.node.include(f.lastSent());
  await f.watcher.fire();
  expect(await stuck()).toBe(0);
});
