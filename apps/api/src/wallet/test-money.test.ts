import { Address, Keypair, type Transaction } from '@stellar/stellar-sdk';
import { ensureD1Schema } from '@stellar-whatsapp/db';
import { walletActivity } from '@stellar-whatsapp/intelligence';
import { sendTestDollars, testBankAddress } from '@stellar-whatsapp/wallet-stellar';
import { afterEach, beforeEach, expect, setSystemTime, spyOn, test } from 'bun:test';
import { createSqliteBackedD1Shim } from '../../../../packages/db/src/d1-test-shim';
import { address, minutes, openWallet, pasillo } from '../testing/payment';
import { enableReceipts } from '../testing/receipts';
import { walletPeople } from '../testing/wallet-people';
import type { WalletView } from './contract';
import { askForTestMoney, testMoney } from './test-money';

beforeEach(() => {
  setSystemTime(new Date('2026-10-12T12:00:00.000Z'));
});
afterEach(() => {
  setSystemTime();
});

const offered = { amountCents: 2_500, state: 'offered' as const };
const coming = { amountCents: 2_500, state: 'coming' as const };

/** Who a transaction pays, and how much of the smallest unit. */
function paidBy(tx: Transaction) {
  const [operation] = tx.operations;
  if (
    operation?.type !== 'invokeHostFunction' ||
    operation.func.type !== 'hostFunctionTypeInvokeContract'
  )
    throw new Error('Not a payment.');
  const [from, to, amount] = operation.func.invokeContract.args.map((arg) =>
    arg.type === 'scvI128' ? String(arg.i128.lo) : Address.fromScVal(arg).toString()
  );
  return { from, to, amount };
}

/** Ana has a wallet, and the test bank has money. */
async function trial() {
  const { d1: db } = createSqliteBackedD1Shim();
  await ensureD1Schema(db);
  const messages: string[] = [];
  const f = await pasillo({
    DB: db,
    async whatsapp({ body }) {
      messages.push(body);
      return { ok: true, status: 200, messageId: 'test', responseBody: {} };
    },
  });
  await enableReceipts(f.store, 'ana');
  const bank = Keypair.random();
  const env = Object.assign(f.env, {
    STELLAR_NETWORK: 'stellar-testnet',
    STELLAR_TEST_BANK_SECRET: bank.secret(),
  });
  const wallet = (await f.store.getCustomerWallet('ana'))!;
  const asker = (changed = {}) => ({ db, env, wallet: { ...wallet, ...changed }, now: new Date() });
  return {
    ...f,
    env,
    bank,
    messages,
    ask: (changed?: object) => askForTestMoney(asker(changed)),
    see: (changed?: object) => testMoney(asker(changed)),
  };
}

test('a new customer asks once, and the money arrives with its own message and history', async () => {
  const { ask, see, watcher, node, lastSent, bank, messages, store } = await trial();
  expect(await see()).toEqual(offered);
  expect(await ask()).toBe(true);
  expect(await see()).toEqual(coming);
  expect(node.sent).toHaveLength(0);

  await watcher.fire();
  expect(node.sent.map(paidBy)).toEqual([
    { from: bank.publicKey(), to: address(1), amount: '250000000' },
  ]);
  expect(await see()).toEqual(coming);
  expect(messages).toEqual([]);

  node.include(lastSent());
  await watcher.fire();
  expect(await see()).toBeNull();
  expect(watcher.next()).toBeNull();
  expect(node.sent).toHaveLength(1);
  expect(messages).toEqual([expect.stringContaining('Tienes $25,00 USD para probar Pasillo')]);
  const wallet = (await store.getCustomerWallet('ana'))!;
  const history = await walletActivity({ store, wallet, now: new Date(), contacts: [] });
  expect(history!.activity).toMatchObject([
    { flow: 'in', amountCents: 2_500, currency: 'USD', party: 'Pasillo' },
  ]);
});

test('opening a wallet is enough to get it', async () => {
  const f = await trial();
  const opening = await openWallet(f);
  const { stellarAddress } = (await opening()).profile;
  f.node.accounts.add(stellarAddress);
  f.node.include(f.lastSent());
  while (f.node.sent.length < 2) await f.watcher.fire();
  expect(paidBy(f.lastSent())).toEqual({
    from: f.bank.publicKey(),
    to: stellarAddress,
    amount: '250000000',
  });
});

test('asking twice at once, and again that day, sends one payment', async () => {
  const { ask, see, watcher, node, lastSent } = await trial();
  expect((await Promise.all([ask(), ask(), ask()])).filter(Boolean)).toHaveLength(1);
  await watcher.fire();
  node.include(lastSent());
  await watcher.fire();
  expect(await ask()).toBe(false);
  expect(watcher.next()).toBeNull();
  expect(node.sent).toHaveLength(1);

  setSystemTime(new Date(Date.now() + 24 * 60 * minutes));
  expect(await see()).toEqual(offered);
  expect(await ask()).toBe(true);
  await watcher.fire();
  expect(node.sent).toHaveLength(2);
});

test('money that never reached the network is offered again, and is not sent twice', async () => {
  const { ask, see, watcher, node, messages } = await trial();
  await ask();
  await watcher.fireUntil(Date.now() + 10 * minutes);
  expect(watcher.next()).toBeNull();
  expect(node.sent).toHaveLength(1);
  expect(await see()).toEqual(offered);
  expect(messages).toEqual([]);
});

test('an empty or unreachable test bank stops trying, and the customer can ask again', async () => {
  const errors = spyOn(console, 'error').mockImplementation(() => {});
  const { ask, see, watcher, node } = await trial();
  await ask();
  node.offline = true;
  await watcher.fireUntil(Date.now() + 10 * minutes);
  expect(watcher.next()).toBeNull();
  expect(node.sent).toHaveLength(0);
  expect(await see()).toEqual(offered);
  expect(errors).toHaveBeenCalled();
  errors.mockRestore();
});

test('there is no test money where money is real, nor without a bank or a wallet', async () => {
  const { ask, see, env, bank, watcher } = await trial();
  for (const wallet of [{ stellarNetwork: 'stellar-mainnet' }, { stellarDeployed: false }]) {
    expect(await see(wallet)).toBeNull();
    expect(await ask(wallet)).toBe(false);
  }
  const mainnet = { ...env, STELLAR_NETWORK: 'stellar-mainnet' };
  expect(testBankAddress(env)).toBe(bank.publicKey());
  expect(testBankAddress(mainnet)).toBeNull();
  const beforeBroadcast = () => Promise.reject(new Error('Too late'));
  const gift = { amountCents: 2_500, recipientAddress: address(1), beforeBroadcast };
  expect(sendTestDollars(mainnet, gift)).rejects.toThrow('STELLAR_TEST_BANK_NOT_CONFIGURED');
  env.STELLAR_TEST_BANK_SECRET = '';
  expect(await see()).toBeNull();
  expect(await ask()).toBe(false);
  expect(watcher.next()).toBeNull();
});

test('the wallet offers it, takes the request and shows that it is on its way', async () => {
  using f = await walletPeople();
  const watched: unknown[] = [];
  Object.assign(f.env, {
    STELLAR_TEST_BANK_SECRET: Keypair.random().secret(),
    PAYMENT_CHECKS: {
      idFromName: (name: string) => name,
      get: () => ({
        async fetch(request: Request) {
          watched.push(await request.json());
          return new Response(null, { status: 204 });
        },
      }),
    },
  });
  const offer = async () =>
    ((await (await f.ana.get('overview')).json()) as WalletView).capabilities.testMoney;
  const ask = () => f.ana.post('actions', { kind: 'test_money' });
  expect(await offer()).toEqual(offered);
  expect((await ask()).status).toBe(200);
  expect(watched).toEqual([{ kind: 'test_money', id: f.ana.wallet.customerId }]);
  expect(await offer()).toEqual(coming);
  const again = await ask();
  expect(again.status).toBe(409);
  expect(await again.json()).toMatchObject({ code: 'TEST_MONEY_UNAVAILABLE' });
});
