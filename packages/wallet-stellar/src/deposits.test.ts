import { describe, expect, test } from 'bun:test';
import { Address, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import {
  decodeSorobanSacDepositEvent,
  getStellarNetworkContracts,
  scanStellarInboundDeposits,
  STELLAR_PINNED_CONTRACTS,
} from './index';

const RECIPIENT_CONTRACT = 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S';
const SECOND_RECIPIENT = 'CDBYLFLUNPAYGE3AHZSMB4TFWECFCCHX6CJFMFO6HRPKK2W5PFU2LCKE';
const SENDER_ACCOUNT = 'GAAH4OT36RRCCAGKARGPN2HLHT2NOBVFHO4GUHA6CF7UKQ4MMV24WQ4N';
const ADMIN_ACCOUNT = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const OTHER_ACCOUNT = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
const UNKNOWN_CONTRACT = 'CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5';

function symXdr(symbol: string): string {
  return xdr.ScVal.scvSymbol(symbol).toXdr('base64');
}

function addrXdr(address: string): string {
  return Address.fromString(address).toScVal().toXdr('base64');
}

function strXdr(value: string): string {
  return xdr.ScVal.scvString(value).toXdr('base64');
}

function i128Xdr(amount: bigint): string {
  return nativeToScVal(amount, { type: 'i128' }).toXdr('base64');
}

function muxedAmountXdr(amount: bigint, muxedId: bigint): string {
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('amount'),
      val: nativeToScVal(amount, { type: 'i128' }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('to_muxed_id'),
      val: nativeToScVal(muxedId, { type: 'u64' }),
    }),
  ]).toXdr('base64');
}

describe('@stellar-whatsapp/wallet-stellar deposits', () => {
  test('pins mainnet native XLM SAC contract ID matching testnet structure', () => {
    expect(STELLAR_PINNED_CONTRACTS.mainnet.xlmSac).toBe(
      'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA'
    );
    expect(getStellarNetworkContracts('stellar-mainnet').xlmSac).toBe(
      'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA'
    );
    expect(getStellarNetworkContracts('stellar-testnet').xlmSac).toBe(
      'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
    );
  });

  test('short-circuits without RPC calls when recipientAddresses is empty or has only invalid addresses', async () => {
    let fetchCalls = 0;
    const mockFetch = (async () => {
      fetchCalls += 1;
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;

    expect(
      await scanStellarInboundDeposits({
        network: 'stellar-testnet',
        recipientAddresses: [],
        fetchImpl: mockFetch,
      })
    ).toEqual([]);

    expect(
      await scanStellarInboundDeposits({
        network: 'stellar-testnet',
        recipientAddresses: [
          '',
          'not-a-stellar-address',
          '0x1234567890abcdef1234567890abcdef12345678',
          `G${'A'.repeat(55)}`,
        ],
        fetchImpl: mockFetch,
      })
    ).toEqual([]);

    expect(fetchCalls).toBe(0);
  });

  test('scans SAC and SEP-41 transfers, 3-topic and 4-topic mints, muxed amounts, filters self-transfers, dedupes, and sorts', async () => {
    const testnet = STELLAR_PINNED_CONTRACTS.testnet;
    const rpcCalls: Array<{ readonly method: string; readonly params?: unknown }> = [];

    const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        readonly method: string;
        readonly params?: Record<string, unknown>;
      };
      rpcCalls.push({ method: body.method, params: body.params });

      if (body.method === 'getLatestLedger') {
        return new Response(
          JSON.stringify({ jsonrpc: '2.0', id: 1, result: { sequence: 50_000 } }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }
        );
      }

      if (body.method === 'getEvents') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: {
              events: [
                {
                  id: '0027660456969641985-0000000004',
                  type: 'contract',
                  ledger: 49_950,
                  ledgerClosedAt: '2026-12-25T19:00:04Z',
                  contractId: testnet.usdcSac,
                  topic: [
                    symXdr('transfer'),
                    addrXdr(SENDER_ACCOUNT),
                    addrXdr(RECIPIENT_CONTRACT),
                    strXdr(`USDC:${testnet.usdcClassicIssuer}`),
                  ],
                  value: i128Xdr(25_000_000n),
                  txHash: 'AAAA1111',
                },
                {
                  id: '0027660456969641985-0000000004',
                  type: 'contract',
                  ledger: 49_950,
                  ledgerClosedAt: '2026-12-25T19:00:04Z',
                  contractId: testnet.usdcSac,
                  topic: [
                    symXdr('transfer'),
                    addrXdr(SENDER_ACCOUNT),
                    addrXdr(RECIPIENT_CONTRACT),
                    strXdr(`USDC:${testnet.usdcClassicIssuer}`),
                  ],
                  value: i128Xdr(25_000_000n),
                  txHash: 'aaaa1111',
                },
                {
                  id: '0027660456969641985-0000000002',
                  type: 'contract',
                  ledger: 49_940,
                  ledgerClosedAt: '2026-12-25T19:00:02Z',
                  contractId: testnet.xlmSac,
                  topic: [symXdr('transfer'), addrXdr(OTHER_ACCOUNT), addrXdr(RECIPIENT_CONTRACT)],
                  value: muxedAmountXdr(150_000_000n, 777n),
                  txHash: 'BBBB2222',
                },
                {
                  id: '0027660456969641985-0000000001',
                  type: 'contract',
                  ledger: 49_940,
                  ledgerClosedAt: '2026-12-25T19:00:01Z',
                  contractId: testnet.usdcSac,
                  topic: [
                    symXdr('mint'),
                    addrXdr(RECIPIENT_CONTRACT),
                    strXdr(`USDC:${testnet.usdcClassicIssuer}`),
                  ],
                  value: i128Xdr(10_000_000n),
                  txHash: 'CCCC3333',
                },
                {
                  id: 'invalid-id-without-digits',
                  type: 'contract',
                  ledger: 49_945,
                  contractId: testnet.xlmSac,
                  topic: [
                    symXdr('mint'),
                    addrXdr(ADMIN_ACCOUNT),
                    addrXdr(RECIPIENT_CONTRACT),
                    strXdr('native'),
                  ],
                  value: i128Xdr(5_000_000n),
                  txHash: 'DDDD4444',
                },
                {
                  id: '0027660456969641985-0000000009',
                  type: 'contract',
                  ledger: 49_941,
                  contractId: testnet.usdcSac,
                  topic: [
                    symXdr('transfer'),
                    addrXdr(RECIPIENT_CONTRACT),
                    addrXdr(RECIPIENT_CONTRACT),
                    strXdr(`USDC:${testnet.usdcClassicIssuer}`),
                  ],
                  value: i128Xdr(99_000_000n),
                  txHash: 'EEEE5555',
                },
                {
                  id: '0027660456969641985-0000000010',
                  type: 'contract',
                  ledger: 49_942,
                  contractId: testnet.usdcSac,
                  topic: [
                    symXdr('mint'),
                    addrXdr(RECIPIENT_CONTRACT),
                    addrXdr(OTHER_ACCOUNT),
                    strXdr(`USDC:${testnet.usdcClassicIssuer}`),
                  ],
                  value: i128Xdr(88_000_000n),
                  txHash: 'FFFF6666',
                },
                {
                  id: '0027660456969641985-0000000011',
                  type: 'contract',
                  ledger: 49_943,
                  contractId: testnet.usdcSac,
                  topic: [symXdr('transfer'), addrXdr(SENDER_ACCOUNT), addrXdr(RECIPIENT_CONTRACT)],
                  value: i128Xdr(0n),
                  txHash: '11117777',
                },
                {
                  id: '0027660456969641985-0000000012',
                  type: 'contract',
                  ledger: 49_944,
                  contractId: UNKNOWN_CONTRACT,
                  topic: [symXdr('transfer'), addrXdr(SENDER_ACCOUNT), addrXdr(RECIPIENT_CONTRACT)],
                  value: i128Xdr(12_000_000n),
                  txHash: '22228888',
                },
                {
                  id: '0027660456969641985-0000000013',
                  type: 'contract',
                  ledger: 49_946,
                  contractId: testnet.usdcSac,
                  inSuccessfulContractCall: false,
                  topic: [symXdr('transfer'), addrXdr(SENDER_ACCOUNT), addrXdr(RECIPIENT_CONTRACT)],
                  value: i128Xdr(12_000_000n),
                  txHash: '33339999',
                },
              ],
            },
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }
        );
      }

      throw new Error(`Unexpected RPC method: ${body.method}`);
    }) as unknown as typeof fetch;

    const deposits = await scanStellarInboundDeposits({
      network: 'stellar-testnet',
      recipientAddresses: [RECIPIENT_CONTRACT, `  ${RECIPIENT_CONTRACT}  `],
      fetchImpl: mockFetch,
    });

    expect(rpcCalls.map((call) => call.method)).toEqual(['getLatestLedger', 'getEvents']);

    const getEventsParams = rpcCalls[1]?.params as {
      readonly startLedger: number;
      readonly filters: ReadonlyArray<{
        readonly type: string;
        readonly contractIds: ReadonlyArray<string>;
        readonly topics: ReadonlyArray<ReadonlyArray<string>>;
      }>;
      readonly pagination: { readonly limit: number };
    };
    expect(getEventsParams.startLedger).toBe(49_000);
    expect(getEventsParams.pagination.limit).toBe(50);
    expect(getEventsParams.filters).toEqual([
      {
        type: 'contract',
        contractIds: [testnet.usdcSac, testnet.xlmSac],
        topics: [
          [symXdr('transfer'), '*', addrXdr(RECIPIENT_CONTRACT), '*'],
          [symXdr('transfer'), '*', addrXdr(RECIPIENT_CONTRACT)],
          [symXdr('mint'), addrXdr(RECIPIENT_CONTRACT), '*'],
          [symXdr('mint'), '*', addrXdr(RECIPIENT_CONTRACT), '*'],
        ],
      },
    ]);

    expect(deposits).toEqual([
      {
        network: 'stellar-testnet',
        asset: 'USDC',
        decimals: 7,
        contractId: testnet.usdcSac,
        recipientAddress: RECIPIENT_CONTRACT,
        senderAddress: null,
        amountMinor: '10000000',
        txHash: 'cccc3333',
        logIndex: 1,
        ledger: 49_940,
        eventKind: 'mint',
        ledgerClosedAt: '2026-12-25T19:00:01Z',
      },
      {
        network: 'stellar-testnet',
        asset: 'XLM',
        decimals: 7,
        contractId: testnet.xlmSac,
        recipientAddress: RECIPIENT_CONTRACT,
        senderAddress: OTHER_ACCOUNT,
        amountMinor: '150000000',
        txHash: 'bbbb2222',
        logIndex: 2,
        ledger: 49_940,
        eventKind: 'transfer',
        ledgerClosedAt: '2026-12-25T19:00:02Z',
      },
      {
        network: 'stellar-testnet',
        asset: 'XLM',
        decimals: 7,
        contractId: testnet.xlmSac,
        recipientAddress: RECIPIENT_CONTRACT,
        senderAddress: ADMIN_ACCOUNT,
        amountMinor: '5000000',
        txHash: 'dddd4444',
        logIndex: 0,
        ledger: 49_945,
        eventKind: 'mint',
      },
      {
        network: 'stellar-testnet',
        asset: 'USDC',
        decimals: 7,
        contractId: testnet.usdcSac,
        recipientAddress: RECIPIENT_CONTRACT,
        senderAddress: SENDER_ACCOUNT,
        amountMinor: '25000000',
        txHash: 'aaaa1111',
        logIndex: 4,
        ledger: 49_950,
        eventKind: 'transfer',
        ledgerClosedAt: '2026-12-25T19:00:04Z',
      },
    ]);
  });

  test('caps lookbackLedgers at 5000 and scans multiple mainnet recipients in parallel', async () => {
    const mainnet = STELLAR_PINNED_CONTRACTS.mainnet;
    const seenStartLedgers: number[] = [];
    const seenLimits: number[] = [];

    const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        readonly method: string;
        readonly params?: {
          readonly startLedger?: number;
          readonly pagination?: { readonly limit?: number };
          readonly filters?: ReadonlyArray<{
            readonly topics?: ReadonlyArray<ReadonlyArray<string>>;
          }>;
        };
      };

      if (body.method === 'getLatestLedger') {
        return new Response(
          JSON.stringify({ jsonrpc: '2.0', id: 1, result: { sequence: 100_000 } }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }
        );
      }

      if (body.method === 'getEvents') {
        seenStartLedgers.push(body.params?.startLedger ?? -1);
        seenLimits.push(body.params?.pagination?.limit ?? -1);
        const targetTopic = body.params?.filters?.[0]?.topics?.[0]?.[2];
        const isFirst = targetTopic === addrXdr(RECIPIENT_CONTRACT);
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: {
              events: [
                {
                  id: isFirst ? '0001-0000000003' : '0001-0000000001',
                  type: 'contract',
                  ledger: 99_990,
                  contractId: isFirst ? mainnet.usdcSac : mainnet.xlmSac,
                  topic: [
                    symXdr('transfer'),
                    addrXdr(SENDER_ACCOUNT),
                    addrXdr(isFirst ? RECIPIENT_CONTRACT : SECOND_RECIPIENT),
                  ],
                  value: i128Xdr(isFirst ? 7_000_000n : 9_000_000n),
                  txHash: isFirst ? 'txfirst' : 'txsecond',
                },
              ],
            },
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }
        );
      }

      throw new Error(`Unexpected RPC method: ${body.method}`);
    }) as unknown as typeof fetch;

    const deposits = await scanStellarInboundDeposits({
      network: 'stellar-mainnet',
      recipientAddresses: [RECIPIENT_CONTRACT, SECOND_RECIPIENT],
      lookbackLedgers: 12_000,
      limitPerAddress: 999,
      fetchImpl: mockFetch,
    });

    expect(seenStartLedgers).toEqual([95_000, 95_000]);
    expect(seenLimits).toEqual([200, 200]);
    expect(
      deposits.map((d) => ({ asset: d.asset, recipient: d.recipientAddress, logIndex: d.logIndex }))
    ).toEqual([
      { asset: 'XLM', recipient: SECOND_RECIPIENT, logIndex: 1 },
      { asset: 'USDC', recipient: RECIPIENT_CONTRACT, logIndex: 3 },
    ]);
  });

  test('decodeSorobanSacDepositEvent decodes transfer, 3-topic mint, 4-topic mint, and muxed map without expectedRecipient', () => {
    const testnet = STELLAR_PINNED_CONTRACTS.testnet;

    expect(
      decodeSorobanSacDepositEvent({
        network: 'stellar-testnet',
        event: {
          id: '0027660456969641985-0000000007',
          txHash: 'ABCD0001',
          contractId: testnet.usdcSac,
          ledger: 12_345,
          ledgerClosedAt: '2026-12-25T19:30:00Z',
          topic: [
            symXdr('transfer'),
            addrXdr(SENDER_ACCOUNT),
            addrXdr(RECIPIENT_CONTRACT),
            strXdr(`USDC:${testnet.usdcClassicIssuer}`),
          ],
          value: muxedAmountXdr(42_500_000n, 1001n),
        },
      })
    ).toEqual({
      network: 'stellar-testnet',
      asset: 'USDC',
      decimals: 7,
      contractId: testnet.usdcSac,
      recipientAddress: RECIPIENT_CONTRACT,
      senderAddress: SENDER_ACCOUNT,
      amountMinor: '42500000',
      txHash: 'abcd0001',
      logIndex: 7,
      ledger: 12_345,
      eventKind: 'transfer',
      ledgerClosedAt: '2026-12-25T19:30:00Z',
    });

    expect(
      decodeSorobanSacDepositEvent({
        network: 'stellar-testnet',
        event: {
          id: '0027660456969641985-0000000002',
          txHash: 'ABCD0002',
          contractId: testnet.usdcSac,
          ledger: 12_346,
          topic: [
            symXdr('mint'),
            addrXdr(SECOND_RECIPIENT),
            strXdr(`USDC:${testnet.usdcClassicIssuer}`),
          ],
          value: i128Xdr(15_000_000n),
        },
      })
    ).toEqual({
      network: 'stellar-testnet',
      asset: 'USDC',
      decimals: 7,
      contractId: testnet.usdcSac,
      recipientAddress: SECOND_RECIPIENT,
      senderAddress: null,
      amountMinor: '15000000',
      txHash: 'abcd0002',
      logIndex: 2,
      ledger: 12_346,
      eventKind: 'mint',
    });

    expect(
      decodeSorobanSacDepositEvent({
        network: 'stellar-testnet',
        event: {
          id: '0027660456969641985-0000000003',
          txHash: 'ABCD0003',
          contractId: testnet.xlmSac,
          ledger: 12_347,
          topic: [
            symXdr('mint'),
            addrXdr(ADMIN_ACCOUNT),
            addrXdr(RECIPIENT_CONTRACT),
            strXdr('native'),
          ],
          value: i128Xdr(8_000_000n),
        },
      })
    ).toEqual({
      network: 'stellar-testnet',
      asset: 'XLM',
      decimals: 7,
      contractId: testnet.xlmSac,
      recipientAddress: RECIPIENT_CONTRACT,
      senderAddress: ADMIN_ACCOUNT,
      amountMinor: '8000000',
      txHash: 'abcd0003',
      logIndex: 3,
      ledger: 12_347,
      eventKind: 'mint',
    });
  });

  test('decodeSorobanSacDepositEvent rejects self-transfers, non-positive amounts, invalid recipients, unknown contracts, and expectedRecipient mismatches', () => {
    const testnet = STELLAR_PINNED_CONTRACTS.testnet;

    expect(
      decodeSorobanSacDepositEvent({
        network: 'stellar-testnet',
        event: {
          id: '0001-0000000001',
          txHash: 'self01',
          contractId: testnet.usdcSac,
          ledger: 100,
          topic: [symXdr('transfer'), addrXdr(RECIPIENT_CONTRACT), addrXdr(RECIPIENT_CONTRACT)],
          value: i128Xdr(100n),
        },
      })
    ).toBeNull();

    expect(
      decodeSorobanSacDepositEvent({
        network: 'stellar-testnet',
        event: {
          id: '0001-0000000001',
          txHash: 'zero01',
          contractId: testnet.usdcSac,
          ledger: 100,
          topic: [symXdr('transfer'), addrXdr(SENDER_ACCOUNT), addrXdr(RECIPIENT_CONTRACT)],
          value: i128Xdr(0n),
        },
      })
    ).toBeNull();

    expect(
      decodeSorobanSacDepositEvent({
        network: 'stellar-testnet',
        event: {
          id: '0001-0000000001',
          txHash: 'badrcp01',
          contractId: testnet.usdcSac,
          ledger: 100,
          topic: [symXdr('transfer'), addrXdr(SENDER_ACCOUNT), strXdr('not-a-valid-address')],
          value: i128Xdr(500n),
        },
      })
    ).toBeNull();

    expect(
      decodeSorobanSacDepositEvent({
        network: 'stellar-testnet',
        event: {
          id: '0001-0000000001',
          txHash: 'wrongrcp01',
          contractId: testnet.usdcSac,
          ledger: 100,
          topic: [symXdr('transfer'), addrXdr(SENDER_ACCOUNT), addrXdr(RECIPIENT_CONTRACT)],
          value: i128Xdr(500n),
        },
        expectedRecipient: SECOND_RECIPIENT,
      })
    ).toBeNull();

    expect(
      decodeSorobanSacDepositEvent({
        network: 'stellar-testnet',
        event: {
          id: '0001-0000000001',
          txHash: 'unknown01',
          contractId: UNKNOWN_CONTRACT,
          ledger: 100,
          topic: [symXdr('transfer'), addrXdr(SENDER_ACCOUNT), addrXdr(RECIPIENT_CONTRACT)],
          value: i128Xdr(500n),
        },
      })
    ).toBeNull();
  });
});
