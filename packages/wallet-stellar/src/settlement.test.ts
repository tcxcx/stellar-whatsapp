import { describe, expect, test } from 'bun:test';
import { Account, Keypair, type rpc, SorobanDataBuilder, StrKey, xdr } from '@stellar/stellar-sdk';
import {
  buildUsdcSacTransferHostFunction,
  createOpenZeppelinChannelsRelayerProxy,
  createSorobanRpcRelayerProxy,
  STELLAR_PINNED_CONTRACTS,
  StellarRelayRefused,
} from './index';

const wallet = StrKey.encodeContract(new Uint8Array(32).fill(0x31));
const recipient = StrKey.encodeContract(new Uint8Array(32).fill(0x32));
const network = 'stellar-testnet' as const;
const funcXdr = buildUsdcSacTransferHostFunction({
  tokenContract: STELLAR_PINNED_CONTRACTS.testnet.usdcSac,
  fromAddress: wallet,
  toAddress: recipient,
  amountStroops: '123400000',
}).toXdr('base64');
const request = {
  network,
  contractAddress: wallet,
  intentHash: '4'.repeat(64),
  unsignedPayload: JSON.stringify({ hostFunctionXdr: funcXdr }),
  authMethod: 'passkey_webauthn' as const,
};

function testSimulation(): rpc.Api.SimulateTransactionSuccessResponse {
  return {
    id: '1',
    _parsed: true,
    latestLedger: 6_423_901,
    minResourceFee: '100000',
    events: [],
    transactionData: new SorobanDataBuilder().setResourceFee('100000'),
    result: { auth: [], retval: xdr.ScVal.scvVoid() },
  };
}

describe('Stellar relay receipts', () => {
  test.each([
    ['confirmed', 'confirmed'],
    ['SUCCESS', 'confirmed'],
    ['pending', 'submitted'],
    ['sent', 'submitted'],
    ['unknown', 'submitted'],
    [null, 'submitted'],
    ['failed', 'submitted'],
    ['ERROR', 'submitted'],
    ['expired', 'submitted'],
  ])('Channels status %s yields %s without a simulation ledger', async (providerStatus, status) => {
    let requests = 0;
    let skipWait = false;
    const proxy = createOpenZeppelinChannelsRelayerProxy({
      channelsClient: {
        async submitSorobanTransaction(payload) {
          skipWait = payload.skipWait === true;
          requests++;
          return {
            transactionId: 'oz_1',
            hash: 'A'.repeat(64),
            status: providerStatus,
            latestLedger: 6_423_901,
          };
        },
      },
    });
    const result = await proxy.submitSorobanAuth(request);
    expect(result).toEqual({ txHash: 'a'.repeat(64), status, transactionId: 'oz_1' });
    expect(requests).toBe(1);
    expect(skipWait).toBe(true);
  });

  test.each(['WAIT_TIMEOUT', 'ONCHAIN_FAILED'])(
    'retains known hash after %s without inferring failure',
    async (code) => {
      let params: unknown;
      const proxy = createOpenZeppelinChannelsRelayerProxy({
        baseUrl: 'https://channels.example.org',
        apiKey: 'test',
        fetchImpl: (async (_url, init) => {
          params = JSON.parse(String(init?.body)).params;
          return Response.json(
            {
              success: false,
              data: { code, details: { id: 'relay_1', hash: 'b'.repeat(64), status: 'failed' } },
            },
            { status: 504 }
          );
        }) as typeof fetch,
      });
      expect(await proxy.submitSorobanAuth(request)).toMatchObject({
        txHash: 'b'.repeat(64),
        status: 'submitted',
      });
      expect(params).toMatchObject({ skipWait: true });
    }
  );

  test.each([
    ['POOL_CAPACITY', true],
    ['SIMULATION_SIGNED_AUTH_VALIDATION_FAILED', true],
    ['WAIT_TIMEOUT', false],
    ['ONCHAIN_FAILED', false],
    ['SOMETHING_NEW', false],
  ] as const)(
    'treats %s as never sent only when the relayer stops before the network (%s)',
    async (code, neverSent) => {
      const proxy = createOpenZeppelinChannelsRelayerProxy({
        baseUrl: 'https://channels.example.org',
        apiKey: 'test',
        fetchImpl: (async () =>
          Response.json(
            { success: false, data: { code, details: {} } },
            { status: 503 }
          )) as unknown as typeof fetch,
      });
      const error = await proxy.submitSorobanAuth(request).catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(Error);
      expect(error instanceof StellarRelayRefused).toBe(neverSent);
    }
  );

  test('a required anchor memo cannot silently disappear on a function-only sponsor', async () => {
    const proxy = createOpenZeppelinChannelsRelayerProxy({
      channelsClient: {
        async submitSorobanTransaction() {
          throw new Error('unexpected submission');
        },
      },
    });
    await expect(
      proxy.submitSorobanAuth({ ...request, recipientMemo: 'id:12345' })
    ).rejects.toThrow('MEMO_UNSUPPORTED');
  });

  test.each([null, '', 'oz_1', 'z'.repeat(64)])(
    'rejects invalid Channels transaction hash %s',
    async (hash) => {
      const proxy = createOpenZeppelinChannelsRelayerProxy({
        channelsClient: {
          async submitSorobanTransaction() {
            return { transactionId: 'oz_1', hash, status: 'confirmed' };
          },
        },
      });
      await expect(proxy.submitSorobanAuth(request)).rejects.toThrow('transaction hash');
    }
  );

  test.each([
    ['PENDING', 'submitted'],
    ['DUPLICATE', 'submitted'],
    ['TIMEOUT', 'submitted'],
    ['MISMATCH', 'submitted'],
    ['ERROR', 'failed'],
    ['TRY_AGAIN_LATER', 'failed'],
  ] as const)(
    'sponsor RPC %s makes a single submission and returns %s',
    async (providerStatus, status) => {
      const sponsor = Keypair.random();
      const hashes: string[] = [];
      let journaled: string | undefined;
      const server = {
        async getAccount(address: string) {
          return new Account(address, '7');
        },
        async simulateTransaction() {
          return testSimulation();
        },
        async sendTransaction(tx: Parameters<rpc.Server['sendTransaction']>[0]) {
          const hash = Buffer.from(tx.hash()).toString('hex');
          hashes.push(hash);
          expect(journaled).toBe(hash);
          if (providerStatus === 'TIMEOUT') throw new Error('Network timeout');
          if (providerStatus === 'MISMATCH') {
            return {
              status: 'ERROR' as const,
              hash: 'f'.repeat(64),
              latestLedger: 6_423_901,
              latestLedgerCloseTime: 1,
            };
          }
          return {
            status: providerStatus,
            hash,
            latestLedger: 6_423_901,
            latestLedgerCloseTime: 1,
          };
        },
        async getTransaction(): Promise<never> {
          throw new Error('Unexpected transaction lookup');
        },
      };
      const proxy = createSorobanRpcRelayerProxy({
        feePayerSecret: sponsor.secret(),
        rpcServer: server,
      });
      await expect(
        proxy.submitSorobanAuth({ ...request, recipientMemo: 'pos_' + '1'.repeat(24) })
      ).rejects.toThrow('MEMO_UNSUPPORTED');
      const result = await proxy.submitSorobanAuth({
        ...request,
        beforeBroadcast: async (_digest, hash) => {
          journaled = hash;
        },
      });
      expect(journaled).toBe(result.txHash);
      expect(hashes).toHaveLength(1);
      expect([result.txHash]).toEqual(hashes);
      expect(result.status).toBe(status);
      expect(result.ledger).toBeUndefined();
    }
  );
});
