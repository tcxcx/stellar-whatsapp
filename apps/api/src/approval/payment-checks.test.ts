import {
  Asset,
  type FeeBumpTransaction,
  Keypair,
  Networks,
  StrKey,
  type Transaction,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import {
  createD1HarnessStore,
  createMemoryHarnessStore,
  ensureD1Schema,
  type HarnessStore,
} from '@stellar-whatsapp/db';
import type { CanonicalTransferIntent } from '@stellar-whatsapp/wallet-core';
import {
  createSorobanRpcRelayerProxy,
  createStellarWalletAdapter,
  STELLAR_PINNED_CONTRACTS,
  STELLAR_SIGNATURE_LEDGERS,
} from '@stellar-whatsapp/wallet-stellar';
import { afterEach, beforeEach, expect, setSystemTime, spyOn, test } from 'bun:test';
import { signServiceRequest } from '../service-auth';
import { testPasskey } from '../testing/passkey';
import { serviceClient } from '../testing/service-client';
import { stellarNode } from '../testing/stellar-node';
import { bundledWorker } from '../testing/worker';
import { redeemClaim } from './claims';
import { PaymentWatcher } from './payment-checks';
import { enrollmentBody } from './registration-fixture';

const origin = 'https://approve.pasillo.app';
const network = 'stellar-testnet';
const address = (seed: number) => StrKey.encodeContract(new Uint8Array(32).fill(seed));
const hashOf = (tx: Transaction | FeeBumpTransaction) => Buffer.from(tx.hash()).toString('hex');
const minutes = 60_000;

beforeEach(() => {
  setSystemTime(new Date('2026-10-12T12:00:00.000Z'));
});
afterEach(() => {
  setSystemTime();
});

/** Runs the durable object by hand, with the clock moved to the moment of each alarm. */
function paymentWatcher(app: ReturnType<typeof serviceClient>, env: () => object) {
  const watched = new Map<string, { at: number | null; object: PaymentWatcher<object> }>();
  class Watcher extends PaymentWatcher<object> {
    protected readonly check = app.runPaymentCheck;
  }
  return {
    namespace: {
      idFromName: (name: string) => name,
      get(id: unknown) {
        const name = String(id);
        const known = watched.get(name);
        if (known) return known.object;
        const kv = new Map();
        const setAlarm = async (at: number) => {
          entry.at = at;
        };
        const entry: { at: number | null; object: PaymentWatcher<object> } = {
          at: null,
          object: new Watcher(
            {
              storage: {
                kv: { get: (key) => kv.get(key), put: (key, value) => void kv.set(key, value) },
                setAlarm,
              },
            },
            env()
          ),
        };
        watched.set(name, entry);
        return entry.object;
      },
    },
    /** Milliseconds until the next check, or null when nothing is left to watch. */
    next() {
      const at = [...watched.values()].flatMap((entry) => entry.at ?? []);
      return at.length ? Math.min(...at) - Date.now() : null;
    },
    async fire() {
      const due = [...watched.values()].find((entry) => entry.at !== null);
      if (!due?.at) throw new Error('No check is scheduled.');
      setSystemTime(new Date(Math.max(Date.now(), due.at)));
      due.at = null;
      await due.object.alarm();
    },
    async fireUntil(at: number) {
      while (this.next() !== null && Date.now() + this.next()! <= at) await this.fire();
    },
  };
}

interface Setup {
  relay?: 'sponsor' | 'channels';
  node?: ReturnType<typeof stellarNode>;
  store?: HarnessStore;
}

async function pasillo({
  relay = 'sponsor',
  node = stellarNode(),
  store = createMemoryHarnessStore(),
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
  const watcher = paymentWatcher(app, () => bindings);
  const env = { ...bindings, PAYMENT_CHECKS: watcher.namespace };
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

/** Ana approves Beto's request of 25 dollars, and no outside event ever reports the result. */
async function request(setup?: Setup) {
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

test('a relay job whose approval was used is never declared failed', async () => {
  const f = await request({ relay: 'channels' });
  await f.approve();
  const { auth } = f.node.jobs.get('job-1')!.tx.operations[0] as {
    auth: { credentials: { address: { nonce: bigint } } }[];
  };
  f.node.usedNonces.add(String(auth[0]!.credentials.address.nonce));
  await f.watcher.fireUntil(Date.now() + 9 * 24 * 60 * minutes);
  expect(await f.status()).toEqual(uncertain);
  expect(f.watcher.next()).toBeNull();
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

test.each(['confirmed', 'impossible'])(
  'a claim payout ends as %s without an event',
  async (end) => {
    const f = await pasillo();
    const usdc = new Asset('USDC', STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer);
    expect(usdc.contractId(Networks.TESTNET)).toBe(STELLAR_PINNED_CONTRACTS.testnet.usdcSac);
    const funding = f.node.transfer(address(1), f.escrow.publicKey(), 80_000_000n);
    const link = await f.store.saveClaimablePaymentLink({
      id: 'gift',
      senderCustomerId: 'ana',
      workspaceId: 'ws_ana',
      kind: 'claimable_link',
      claimCodeHash: 'hash',
      amountCents: 800,
      currency: 'USD',
      assetCode: 'USDC',
      onchainEscrowId: f.escrow.publicKey(),
      status: 'funded',
      txHash: f.node.include(funding),
      expiresAt: new Date(Date.now() + 60 * minutes).toISOString(),
    });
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

test.each(['confirmed', 'impossible'])('a new account ends as %s without an event', async (end) => {
  const f = await pasillo();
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
  if (end === 'confirmed') f.node.include(f.lastSent());
  while (f.watcher.next() !== null) await f.watcher.fire();
  const session = await f.store.getWalletApprovalSession(sessionId);
  expect(session?.executionResult?.['status']).toBe(
    end === 'confirmed' ? 'completed' : 'deploy_failed'
  );
  expect(Boolean(await f.store.getCustomerWallet('caro'))).toBe(end === 'confirmed');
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
    const deadline = Date.now() + 15_000;
    while ((await f.status()).payment !== 'approved' && Date.now() < deadline) await Bun.sleep(100);
    expect(await f.status()).toEqual(paid);
    expect(node.sent).toHaveLength(1);
  } finally {
    await mf.dispose();
  }
}, 30_000);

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
