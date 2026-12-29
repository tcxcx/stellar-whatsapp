import { afterEach, expect, setSystemTime, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import {
  Account,
  type FeeBumpTransaction,
  Keypair,
  SorobanDataBuilder,
  StrKey,
  type Transaction,
  xdr,
} from '@stellar/stellar-sdk';
import {
  buildUsdcSacTransferHostFunction,
  createSorobanRpcRelayerProxy,
  STELLAR_PINNED_CONTRACTS,
} from './index';

const contract = (byte: number) => StrKey.encodeContract(new Uint8Array(32).fill(byte));
const wallet = contract(0x31);
const payment = (amount: string) => ({
  network: 'stellar-testnet' as const,
  contractAddress: wallet,
  intentHash: '4'.repeat(64),
  unsignedPayload: JSON.stringify({
    hostFunctionXdr: buildUsdcSacTransferHostFunction({
      tokenContract: STELLAR_PINNED_CONTRACTS.testnet.usdcSac,
      fromAddress: wallet,
      toAddress: contract(0x32),
      amountStroops: amount,
    }).toXdr('base64'),
  }),
  authMethod: 'passkey_webauthn' as const,
});

const badSequence = xdr.TransactionResult.fromXdr('AAAAAAAAAGT////7AAAAAA==', 'base64');

/** One account on the test network, with the answers its nodes gave when two envelopes met. */
function testNetwork() {
  let sequence = 7n;
  let waiting: Transaction | undefined;
  const included: string[] = [];
  const offered: string[] = [];
  const answers: ('TRY_AGAIN_LATER' | 'BAD_SEQUENCE' | 'LOST')[] = [];
  const hashOf = (tx: Transaction | FeeBumpTransaction) => Buffer.from(tx.hash()).toString('hex');
  return {
    included,
    offered,
    /** What the next nodes say instead of taking the envelope. */
    answers,
    loseWaiting: () => (waiting = undefined),
    closeLedger() {
      if (!waiting) return;
      included.push(hashOf(waiting));
      sequence = BigInt(waiting.sequence);
      waiting = undefined;
    },
    server: {
      getAccount: async (address: string) => new Account(address, String(sequence)),
      simulateTransaction: async () => ({
        id: '1',
        _parsed: true as const,
        latestLedger: 6_510_179,
        minResourceFee: '100000',
        events: [],
        transactionData: new SorobanDataBuilder().setResourceFee('100000'),
        result: { auth: [], retval: xdr.ScVal.scvVoid() },
      }),
      async sendTransaction(tx: Transaction | FeeBumpTransaction) {
        const hash = hashOf(tx);
        const node = { hash, latestLedger: 6_510_179, latestLedgerCloseTime: 1 };
        offered.push(hash);
        const answer = answers.shift();
        if (answer === 'LOST') throw new TypeError('Network connection lost');
        if (answer === 'TRY_AGAIN_LATER') return { ...node, status: answer };
        if (answer === 'BAD_SEQUENCE')
          return { ...node, status: 'ERROR' as const, errorResult: badSequence };
        waiting ??= tx as Transaction;
        return { ...node, status: 'PENDING' as const };
      },
    },
  };
}

async function database() {
  const sqlite = new Database(':memory:');
  const migration = new URL('../../db/migrations/0045_fee_payer_turns.sql', import.meta.url);
  sqlite.exec(await Bun.file(migration).text());
  return {
    prepare: (sql: string) => ({
      bind: (...values: string[]) => ({ first: async () => sqlite.query(sql).get(...values) }),
    }),
  };
}

afterEach(() => void setSystemTime());

test('people who approve at the same moment are all paid', async () => {
  const network = testNetwork();
  const feePayerSecret = Keypair.random().secret();
  const db = await database();
  const worker = () =>
    createSorobanRpcRelayerProxy({
      feePayerSecret,
      rpcServer: network.server,
      db,
      wait: async () => network.closeLedger(),
    });
  const receipts = await Promise.all(
    ['100000000', '200000000', '300000000'].map((amount) =>
      worker().submitSorobanAuth(payment(amount))
    )
  );
  network.closeLedger();
  expect(receipts.map((receipt) => receipt.status)).toEqual(Array(3).fill('submitted'));
  expect(new Set(network.included)).toEqual(new Set(receipts.map((receipt) => receipt.txHash)));
});

test('a payment that cannot get a turn is never recorded as sent, and works later', async () => {
  const network = testNetwork();
  let recorded = 0;
  const relayer = createSorobanRpcRelayerProxy({
    feePayerSecret: Keypair.random().secret(),
    rpcServer: network.server,
    db: await database(),
    wait: async (ms) => void setSystemTime(new Date(Date.now() + ms)),
  });
  setSystemTime(new Date('2026-12-29T12:00:00Z'));
  await relayer.submitSorobanAuth(payment('100000000'));
  network.loseWaiting();

  const next = { ...payment('200000000'), beforeBroadcast: async () => void recorded++ };
  await expect(relayer.submitSorobanAuth(next)).rejects.toThrow('STELLAR_FEE_PAYER_BUSY');
  expect(recorded).toBe(0);

  setSystemTime(new Date('2026-12-29T12:01:01Z'));
  const receipt = await relayer.submitSorobanAuth(next);
  network.closeLedger();
  expect(network.included).toEqual([receipt.txHash]);
});

test('a payment that is not sent gives its turn to the next one at once', async () => {
  const network = testNetwork();
  const relayer = createSorobanRpcRelayerProxy({
    feePayerSecret: Keypair.random().secret(),
    rpcServer: network.server,
    db: await database(),
    wait: async () => {
      throw new Error('Nobody should wait');
    },
  });
  await expect(
    relayer.submitSorobanAuth({
      ...payment('100000000'),
      beforeBroadcast: async () => {
        throw new Error('BROADCAST_ALREADY_CLAIMED');
      },
    })
  ).rejects.toThrow('BROADCAST_ALREADY_CLAIMED');
  const receipt = await relayer.submitSorobanAuth(payment('200000000'));
  network.closeLedger();
  expect(network.included).toEqual([receipt.txHash]);
});

test('an envelope that a node is not ready for is offered again unchanged', async () => {
  const network = testNetwork();
  network.answers.push('TRY_AGAIN_LATER', 'BAD_SEQUENCE');
  let recorded = 0;
  const receipt = await createSorobanRpcRelayerProxy({
    feePayerSecret: Keypair.random().secret(),
    rpcServer: network.server,
    wait: async () => {},
  }).submitSorobanAuth({
    ...payment('100000000'),
    beforeBroadcast: async () => void recorded++,
  });
  network.closeLedger();
  expect(receipt.status).toBe('submitted');
  expect(network.offered).toEqual(Array(3).fill(receipt.txHash));
  expect(network.included).toEqual([receipt.txHash]);
  expect(recorded).toBe(1);
});

test('an envelope whose answer was lost is not offered again', async () => {
  const network = testNetwork();
  network.answers.push('TRY_AGAIN_LATER', 'LOST');
  const receipt = await createSorobanRpcRelayerProxy({
    feePayerSecret: Keypair.random().secret(),
    rpcServer: network.server,
    wait: async () => {},
  }).submitSorobanAuth(payment('100000000'));
  expect(receipt.status).toBe('submitted');
  expect(network.offered).toHaveLength(2);
});

test('an envelope that no node takes has failed, and the next payment has its turn', async () => {
  const network = testNetwork();
  network.answers.push(...Array(100).fill('TRY_AGAIN_LATER'));
  const relayer = createSorobanRpcRelayerProxy({
    feePayerSecret: Keypair.random().secret(),
    rpcServer: network.server,
    db: await database(),
    wait: async () => {},
  });
  expect((await relayer.submitSorobanAuth(payment('100000000'))).status).toBe('failed');
  network.answers.length = 0;
  const receipt = await relayer.submitSorobanAuth(payment('200000000'));
  network.closeLedger();
  expect(network.included).toEqual([receipt.txHash]);
});
