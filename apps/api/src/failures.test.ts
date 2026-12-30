import {
  createD1HarnessStore,
  createMemoryHarnessStore,
  ensureD1Schema,
  type HarnessStore,
  hashSecretToken,
} from '@stellar-whatsapp/db';
import { Keypair } from '@stellar/stellar-sdk';
import { afterEach, beforeEach, expect, type Mock, spyOn, test } from 'bun:test';
import { createSqliteBackedD1Shim } from '../../../packages/db/src/d1-test-shim';
import { createApiApp } from './app';
import { reportFailure } from './failures';

let logged: Mock<typeof console.error>;
beforeEach(() => {
  logged = spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  logged.mockRestore();
});
const lines = () => logged.mock.calls.map((call) => String(call[0]));

const secrets = {
  phone: '+593991234567',
  email: 'ana@example.com',
  seed: Keypair.random().secret(),
  bearer: 'Bearer abcdef0123456789abcdef',
  link: 'https://approve.example/approve/int_1?token=feedface01',
};

test('an unexpected failure leaves one searchable line without customer data', async () => {
  const store = createMemoryHarnessStore();
  store.getMerchantCharge = async () => {
    throw new Error('Refused:\n' + Object.values(secrets).join(' '), {
      cause: new Error('Socket closed for ' + secrets.phone),
    });
  };
  const app = createApiApp({ store, liveRpc: false });
  const res = await app.request('/v1/merchant/charges/private-charge-id');
  expect(res.status).toBe(500);
  const traceId = res.headers.get('x-trace-id');
  expect(traceId).toMatch(/^[0-9a-f]{32}$/);
  expect(await res.json()).toMatchObject({ ok: false, code: 'INTERNAL_ERROR', traceId });

  expect(lines()).toHaveLength(1);
  const [line = ''] = lines();
  expect(line).not.toContain('\n');
  expect(JSON.parse(line)).toMatchObject({
    event: 'request_failed',
    traceId,
    method: 'GET',
    route: '/v1/merchant/charges/:id',
    status: 500,
    code: 'INTERNAL_ERROR',
    error: { name: 'Error', cause: { name: 'Error' } },
  });
  expect(line).toContain('Refused');
  expect(line).toContain('failures.test.ts');
  for (const secret of [...Object.values(secrets), 'feedface01', 'private-charge-id'])
    expect(line).not.toContain(secret);
});

test('a failure that a route answers by itself is logged with its cause', async () => {
  const { d1, sqlite, close } = createSqliteBackedD1Shim();
  try {
    await ensureD1Schema(d1);
    const store: HarnessStore = createD1HarnessStore(d1);
    store.getCustomerWallet = async () => {
      throw new TypeError('Wallet read failed');
    };
    const now = new Date('2026-12-29T12:00:00Z');
    const token = 'a'.repeat(64);
    sqlite.run(
      `INSERT INTO wallet_browser_sessions (message_hash,customer_id,binding_hash,credential_hash,kind,expires_at)
       VALUES ('message','ana','binding',?,'session',?)`,
      [await hashSecretToken(token, 'wallet-browser:session:v1'), now.getTime() / 1000 + 60]
    );
    const app = createApiApp({ store, liveRpc: false, now: () => now });
    const env = { DB: d1, PASILLO_WALLET_ORIGIN: 'https://wallet.example' };
    const headers = { cookie: '__Host-pasillo-wallet=' + token };
    for (const path of ['/v1/wallet/overview', '/v1/wallet/session']) {
      logged.mockClear();
      const res = await app.request('https://wallet.example' + path, { headers }, env);
      expect(res.status).toBe(503);
      expect(lines().map((line) => JSON.parse(line))).toMatchObject([
        {
          event: 'request_failed',
          route: path,
          status: 503,
          error: { name: 'TypeError', message: 'Wallet read failed' },
        },
      ]);
    }
  } finally {
    close();
  }
});

test('an unavailable database is logged with the reason and the caller gets the request id', async () => {
  const app = createApiApp();
  const broken = {
    prepare() {
      throw new Error('D1_ERROR: no such column: sealed_outcome');
    },
  };
  const res = await app.request('/v1/merchant/charges/any', {}, { DB: broken as never });
  expect(res.status).toBe(503);
  const [line = '{}'] = lines();
  expect(JSON.parse(line)).toMatchObject({
    traceId: res.headers.get('x-trace-id'),
    status: 503,
    error: {
      message: 'Storage unavailable',
      cause: { message: 'D1_ERROR: no such column: sealed_outcome' },
    },
  });
});

test('the health page answers while the database is down, and says that it cannot count', async () => {
  const res = await createApiApp().request('/health');
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ ok: true, stuckPayments: null });
  expect(lines().map((line) => JSON.parse(line).event)).toEqual(['stuck_payments_unknown']);
});

test('a refused request is not a failure', async () => {
  const app = createApiApp({ store: createMemoryHarnessStore(), liveRpc: false });
  expect((await app.request('/v1/merchant/charges/missing')).status).toBe(404);
  expect((await app.request('/v1/ops/items')).status).toBe(401);
  expect(lines()).toEqual([]);
});

test('a parser error never repeats the text it was given', () => {
  try {
    JSON.parse('mi clave es 1234');
  } catch (error) {
    reportFailure('import_failed', {}, error);
  }
  expect(lines()).toHaveLength(1);
  expect(lines()[0]).toContain('SyntaxError');
  expect(lines()[0]).not.toContain('clave');
});
