import { describe, expect, test } from 'bun:test';
import { ERC20_TRANSFER_EVENT_TOPIC, EVM_PINNED_CONTRACTS, scanArcInboundDeposits } from './index';

const RECIPIENT_A = '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01';
const RECIPIENT_A_LOWER = '0xabcdef0123456789abcdef0123456789abcdef01' as const;
const RECIPIENT_B = '0x1111222233334444555566667777888899990000' as const;
const SENDER_A = '0x9999888877776666555544443333222211110000' as const;
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000' as const;
const UNKNOWN_TOKEN = '0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef' as const;

function padTopicAddress(address: string): string {
  return `0x${address.slice(2).toLowerCase().padStart(64, '0')}`;
}

function encodeUint256Hex(value: bigint): string {
  return `0x${value.toString(16).padStart(64, '0')}`;
}

describe('@stellar-whatsapp/wallet-evm deposits', () => {
  test('short-circuits without RPC calls when recipientAddresses is empty or invalid', async () => {
    let fetchCalls = 0;
    const mockFetch = (async () => {
      fetchCalls += 1;
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;

    expect(
      await scanArcInboundDeposits({
        network: 'arc-testnet',
        recipientAddresses: [],
        fetchImpl: mockFetch,
      })
    ).toEqual([]);

    expect(
      await scanArcInboundDeposits({
        network: 'arc-testnet',
        recipientAddresses: [
          '',
          '0x1234',
          'not-an-address',
          'GAAH4OT36RRCCAGKARGPN2HLHT2NOBVFHO4GUHA6CF7UKQ4MMV24WQ4N',
        ],
        fetchImpl: mockFetch,
      })
    ).toEqual([]);

    expect(fetchCalls).toBe(0);
  });

  test('batches USDC and EURC Transfer logs across recipients, maps zero sender to null, suppresses self-transfers and removed logs', async () => {
    const testnet = EVM_PINNED_CONTRACTS.networks['arc-testnet'];
    const rpcCalls: Array<{ readonly method: string; readonly params: unknown }> = [];
    const txHash1 = `0x${'aa'.repeat(32)}`;
    const txHash2 = `0x${'bb'.repeat(32)}`;
    const txHash3 = `0x${'cc'.repeat(32)}`;
    const txHash4 = `0x${'dd'.repeat(32)}`;
    const txHash5 = `0x${'ee'.repeat(32)}`;
    const txHash6 = `0x${'ff'.repeat(32)}`;

    const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        readonly method: string;
        readonly params: unknown;
      };
      rpcCalls.push({ method: body.method, params: body.params });

      if (body.method === 'eth_blockNumber') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x2710' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      if (body.method === 'eth_getLogs') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: [
              {
                address: testnet.eurcAddress,
                topics: [
                  ERC20_TRANSFER_EVENT_TOPIC,
                  padTopicAddress(SENDER_A),
                  padTopicAddress(RECIPIENT_B),
                ],
                data: encodeUint256Hex(5_500_000n),
                blockNumber: '0x2600',
                transactionHash: txHash2.toUpperCase().replace('0X', '0x'),
                logIndex: '0x3',
                removed: false,
              },
              {
                address: testnet.eurcAddress.toLowerCase(),
                topics: [
                  ERC20_TRANSFER_EVENT_TOPIC,
                  padTopicAddress(SENDER_A),
                  padTopicAddress(RECIPIENT_B),
                ],
                data: encodeUint256Hex(5_500_000n),
                blockNumber: '0x2600',
                transactionHash: txHash2,
                logIndex: '0x3',
                removed: false,
              },
              {
                address: testnet.usdcAddress,
                topics: [
                  ERC20_TRANSFER_EVENT_TOPIC,
                  padTopicAddress(ZERO_ADDRESS),
                  padTopicAddress(RECIPIENT_A),
                ],
                data: encodeUint256Hex(12_000_000n),
                blockNumber: '0x25f0',
                transactionHash: txHash1,
                logIndex: '0x1',
              },
              {
                address: testnet.usdcAddress,
                topics: [
                  ERC20_TRANSFER_EVENT_TOPIC,
                  padTopicAddress(RECIPIENT_A),
                  padTopicAddress(RECIPIENT_A),
                ],
                data: encodeUint256Hex(99_000_000n),
                blockNumber: '0x25f1',
                transactionHash: txHash3,
                logIndex: '0x0',
              },
              {
                address: testnet.usdcAddress,
                topics: [
                  ERC20_TRANSFER_EVENT_TOPIC,
                  padTopicAddress(SENDER_A),
                  padTopicAddress(RECIPIENT_A),
                ],
                data: encodeUint256Hex(4_000_000n),
                blockNumber: '0x25f2',
                transactionHash: txHash4,
                logIndex: '0x2',
                removed: true,
              },
              {
                address: UNKNOWN_TOKEN,
                topics: [
                  ERC20_TRANSFER_EVENT_TOPIC,
                  padTopicAddress(SENDER_A),
                  padTopicAddress(RECIPIENT_A),
                ],
                data: encodeUint256Hex(4_000_000n),
                blockNumber: '0x25f3',
                transactionHash: txHash5,
                logIndex: '0x2',
              },
              {
                address: testnet.usdcAddress,
                topics: [
                  ERC20_TRANSFER_EVENT_TOPIC,
                  padTopicAddress(SENDER_A),
                  padTopicAddress(RECIPIENT_A),
                ],
                data: encodeUint256Hex(0n),
                blockNumber: '0x25f4',
                transactionHash: txHash6,
                logIndex: '0x2',
              },
            ],
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }
        );
      }

      throw new Error(`Unexpected RPC method: ${body.method}`);
    }) as unknown as typeof fetch;

    const deposits = await scanArcInboundDeposits({
      network: 'arc-testnet',
      recipientAddresses: [RECIPIENT_A, RECIPIENT_A_LOWER, RECIPIENT_B],
      fetchImpl: mockFetch,
    });

    expect(rpcCalls.map((call) => call.method)).toEqual(['eth_blockNumber', 'eth_getLogs']);
    expect(rpcCalls[1]?.params).toEqual([
      {
        fromBlock: '0x2328',
        toBlock: 'latest',
        address: [testnet.usdcAddress, testnet.eurcAddress],
        topics: [
          ERC20_TRANSFER_EVENT_TOPIC,
          null,
          [padTopicAddress(RECIPIENT_A_LOWER), padTopicAddress(RECIPIENT_B)],
        ],
      },
    ]);

    expect(deposits).toEqual([
      {
        network: 'arc-testnet',
        asset: 'USDC',
        decimals: 6,
        tokenAddress: testnet.usdcAddress.toLowerCase() as `0x${string}`,
        recipientAddress: RECIPIENT_A_LOWER,
        senderAddress: null,
        amountMinor: '12000000',
        txHash: txHash1 as `0x${string}`,
        logIndex: 1,
        blockNumber: 0x25f0,
      },
      {
        network: 'arc-testnet',
        asset: 'EURC',
        decimals: 6,
        tokenAddress: testnet.eurcAddress.toLowerCase() as `0x${string}`,
        recipientAddress: RECIPIENT_B,
        senderAddress: SENDER_A,
        amountMinor: '5500000',
        txHash: txHash2 as `0x${string}`,
        logIndex: 3,
        blockNumber: 0x2600,
      },
    ]);
  });

  test('clamps lookbackBlocks to 10000 and clamps fromBlock to 0x0 on short chains', async () => {
    const mainnet = EVM_PINNED_CONTRACTS.networks['arc-mainnet'];
    const capturedFromBlocks: string[] = [];

    let latestBlockHex = '0x7530';
    const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        readonly method: string;
        readonly params: ReadonlyArray<{ readonly fromBlock?: string }>;
      };
      if (body.method === 'eth_blockNumber') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: latestBlockHex }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (body.method === 'eth_getLogs') {
        capturedFromBlocks.push(body.params[0]?.fromBlock ?? '');
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`Unexpected RPC method: ${body.method}`);
    }) as unknown as typeof fetch;

    await scanArcInboundDeposits({
      network: 'arc-mainnet',
      recipientAddresses: [RECIPIENT_A],
      lookbackBlocks: 99_999,
      fetchImpl: mockFetch,
    });

    latestBlockHex = '0x64';
    await scanArcInboundDeposits({
      network: 'arc-mainnet',
      recipientAddresses: [RECIPIENT_A],
      lookbackBlocks: 500,
      fetchImpl: mockFetch,
    });

    expect(mainnet.eurcAddress).toBe('0xbEf5947C2D0F13bB79A929209f5e6fF0086521c1');
    expect(capturedFromBlocks).toEqual(['0x4e20', '0x0']);
  });
});
