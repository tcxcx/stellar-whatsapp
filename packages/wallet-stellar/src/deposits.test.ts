import { describe, expect, test } from 'bun:test';
import { Address, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import {
  decodeSorobanSacDepositEvent,
  decodeSorobanSacTransferEvent,
  getStellarNetworkContracts,
  scanStellarInboundDeposits,
  scanStellarWalletTransfers,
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

  test('decodeSorobanSacTransferEvent decodes transfers, self-transfers, 2/3/4-topic mints, and 2/3-topic burns with sender/recipient filters', () => {
    const testnet = STELLAR_PINNED_CONTRACTS.testnet;

    expect(
      decodeSorobanSacTransferEvent({
        network: 'stellar-testnet',
        rawEvent: {
          id: '0001-0000000005',
          txHash: 'SELF9999',
          contractId: testnet.usdcSac,
          ledger: 50_001,
          ledgerClosedAt: '2026-12-26T01:00:00Z',
          topic: [
            symXdr('transfer'),
            addrXdr(RECIPIENT_CONTRACT),
            addrXdr(RECIPIENT_CONTRACT),
            strXdr(`USDC:${testnet.usdcClassicIssuer}`),
          ],
          value: i128Xdr(30_000_000n),
        },
      })
    ).toEqual({
      network: 'stellar-testnet',
      asset: 'USDC',
      decimals: 7,
      contractId: testnet.usdcSac,
      senderAddress: RECIPIENT_CONTRACT,
      recipientAddress: RECIPIENT_CONTRACT,
      amountMinor: '30000000',
      txHash: 'self9999',
      logIndex: 5,
      ledger: 50_001,
      eventKind: 'transfer',
      ledgerClosedAt: '2026-12-26T01:00:00Z',
    });

    expect(
      decodeSorobanSacTransferEvent({
        network: 'stellar-testnet',
        rawEvent: {
          id: '0001-0000000006',
          txHash: 'BURN0001',
          contractId: testnet.usdcSac,
          ledger: 50_002,
          topic: [
            symXdr('burn'),
            addrXdr(RECIPIENT_CONTRACT),
            strXdr(`USDC:${testnet.usdcClassicIssuer}`),
          ],
          value: i128Xdr(12_500_000n),
        },
        expectedSender: RECIPIENT_CONTRACT,
      })
    ).toEqual({
      network: 'stellar-testnet',
      asset: 'USDC',
      decimals: 7,
      contractId: testnet.usdcSac,
      senderAddress: RECIPIENT_CONTRACT,
      recipientAddress: null,
      amountMinor: '12500000',
      txHash: 'burn0001',
      logIndex: 6,
      ledger: 50_002,
      eventKind: 'burn',
    });

    expect(
      decodeSorobanSacTransferEvent({
        network: 'stellar-testnet',
        rawEvent: {
          id: '0001-0000000007',
          txHash: 'BURN0002',
          contractId: testnet.xlmSac,
          ledger: 50_003,
          topic: [symXdr('burn'), addrXdr(RECIPIENT_CONTRACT)],
          value: i128Xdr(4_000_000n),
        },
      })
    ).toEqual({
      network: 'stellar-testnet',
      asset: 'XLM',
      decimals: 7,
      contractId: testnet.xlmSac,
      senderAddress: RECIPIENT_CONTRACT,
      recipientAddress: null,
      amountMinor: '4000000',
      txHash: 'burn0002',
      logIndex: 7,
      ledger: 50_003,
      eventKind: 'burn',
    });

    expect(
      decodeSorobanSacTransferEvent({
        network: 'stellar-testnet',
        rawEvent: {
          id: '0001-0000000008',
          txHash: 'MINT3SEP41',
          contractId: testnet.usdcSac,
          ledger: 50_004,
          topic: [symXdr('mint'), addrXdr(ADMIN_ACCOUNT), addrXdr(RECIPIENT_CONTRACT)],
          value: i128Xdr(18_000_000n),
        },
        expectedRecipient: RECIPIENT_CONTRACT,
      })
    ).toEqual({
      network: 'stellar-testnet',
      asset: 'USDC',
      decimals: 7,
      contractId: testnet.usdcSac,
      senderAddress: ADMIN_ACCOUNT,
      recipientAddress: RECIPIENT_CONTRACT,
      amountMinor: '18000000',
      txHash: 'mint3sep41',
      logIndex: 8,
      ledger: 50_004,
      eventKind: 'mint',
    });

    expect(
      decodeSorobanSacTransferEvent({
        network: 'stellar-testnet',
        rawEvent: {
          id: '0001-0000000009',
          txHash: 'BURN_FILTERED',
          contractId: testnet.usdcSac,
          ledger: 50_005,
          topic: [symXdr('burn'), addrXdr(RECIPIENT_CONTRACT)],
          value: i128Xdr(1_000_000n),
        },
        expectedRecipient: RECIPIENT_CONTRACT,
      })
    ).toBeNull();

    expect(
      decodeSorobanSacDepositEvent({
        network: 'stellar-testnet',
        event: {
          id: '0001-0000000010',
          txHash: 'BURN_NOT_DEPOSIT',
          contractId: testnet.usdcSac,
          ledger: 50_006,
          topic: [symXdr('burn'), addrXdr(RECIPIENT_CONTRACT)],
          value: i128Xdr(1_000_000n),
        },
      })
    ).toBeNull();
  });

  test('scanStellarWalletTransfers scans bidirectional inbound/outbound SAC events, keeps self-transfers, filters non-participant mints, and deduplicates across wallets', async () => {
    const testnet = STELLAR_PINNED_CONTRACTS.testnet;
    let fetchCalls = 0;

    const emptyFetch = (async () => {
      fetchCalls += 1;
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;

    expect(
      await scanStellarWalletTransfers({
        network: 'stellar-testnet',
        walletAddresses: ['', 'invalid-address'],
        fetchImpl: emptyFetch,
      })
    ).toEqual([]);
    expect(fetchCalls).toBe(0);

    const capturedFilters: unknown[] = [];
    const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        readonly method: string;
        readonly params?: {
          readonly filters?: ReadonlyArray<{
            readonly topics?: ReadonlyArray<ReadonlyArray<string>>;
          }>;
        };
      };

      if (body.method === 'getLatestLedger') {
        return new Response(
          JSON.stringify({ jsonrpc: '2.0', id: 1, result: { sequence: 60_000 } }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      if (body.method === 'getEvents') {
        capturedFilters.push(body.params?.filters);
        const firstInboundAddr = body.params?.filters?.[0]?.topics?.[0]?.[2];
        const isPrimary = firstInboundAddr === addrXdr(RECIPIENT_CONTRACT);
        const events = isPrimary
          ? [
              {
                id: '0001-0000000001',
                ledger: 59_900,
                ledgerClosedAt: '2026-12-26T02:00:01Z',
                contractId: testnet.usdcSac,
                topic: [
                  symXdr('transfer'),
                  addrXdr(SENDER_ACCOUNT),
                  addrXdr(RECIPIENT_CONTRACT),
                  strXdr(`USDC:${testnet.usdcClassicIssuer}`),
                ],
                value: i128Xdr(50_000_000n),
                txHash: 'INBOUND01',
              },
              {
                id: '0001-0000000002',
                ledger: 59_905,
                ledgerClosedAt: '2026-12-26T02:00:02Z',
                contractId: testnet.usdcSac,
                topic: [
                  symXdr('transfer'),
                  addrXdr(RECIPIENT_CONTRACT),
                  addrXdr(OTHER_ACCOUNT),
                  strXdr(`USDC:${testnet.usdcClassicIssuer}`),
                ],
                value: i128Xdr(15_000_000n),
                txHash: 'OUTBOUND01',
              },
              {
                id: '0001-0000000003',
                ledger: 59_906,
                contractId: testnet.xlmSac,
                topic: [symXdr('burn'), addrXdr(RECIPIENT_CONTRACT)],
                value: i128Xdr(3_000_000n),
                txHash: 'BURN01',
              },
              {
                id: '0001-0000000004',
                ledger: 59_907,
                contractId: testnet.usdcSac,
                topic: [
                  symXdr('transfer'),
                  addrXdr(RECIPIENT_CONTRACT),
                  addrXdr(RECIPIENT_CONTRACT),
                ],
                value: i128Xdr(7_000_000n),
                txHash: 'SELF01',
              },
              {
                id: '0001-0000000005',
                ledger: 59_908,
                contractId: testnet.usdcSac,
                topic: [symXdr('transfer'), addrXdr(RECIPIENT_CONTRACT), addrXdr(SECOND_RECIPIENT)],
                value: i128Xdr(20_000_000n),
                txHash: 'BETWEEN01',
              },
              {
                id: '0001-0000000006',
                ledger: 59_909,
                contractId: testnet.usdcSac,
                topic: [
                  symXdr('mint'),
                  addrXdr(RECIPIENT_CONTRACT),
                  addrXdr(OTHER_ACCOUNT),
                  strXdr(`USDC:${testnet.usdcClassicIssuer}`),
                ],
                value: i128Xdr(90_000_000n),
                txHash: 'ADMINMINT01',
              },
            ]
          : [
              {
                id: '0001-0000000005',
                ledger: 59_908,
                contractId: testnet.usdcSac,
                topic: [symXdr('transfer'), addrXdr(RECIPIENT_CONTRACT), addrXdr(SECOND_RECIPIENT)],
                value: i128Xdr(20_000_000n),
                txHash: 'between01',
              },
              {
                id: '0001-0000000001',
                ledger: 59_910,
                contractId: testnet.xlmSac,
                topic: [symXdr('mint'), addrXdr(SECOND_RECIPIENT), strXdr('native')],
                value: i128Xdr(11_000_000n),
                txHash: 'MINT02',
              },
            ];

        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { events } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      throw new Error(`Unexpected RPC method: ${body.method}`);
    }) as unknown as typeof fetch;

    const transfers = await scanStellarWalletTransfers({
      network: 'stellar-testnet',
      walletAddresses: [RECIPIENT_CONTRACT, SECOND_RECIPIENT],
      fetchImpl: mockFetch,
    });

    expect(capturedFilters).toHaveLength(2);
    expect(capturedFilters[0]).toEqual([
      {
        type: 'contract',
        contractIds: [testnet.usdcSac, testnet.xlmSac],
        topics: [
          [symXdr('transfer'), '*', addrXdr(RECIPIENT_CONTRACT), '*'],
          [symXdr('transfer'), '*', addrXdr(RECIPIENT_CONTRACT)],
          [symXdr('mint'), addrXdr(RECIPIENT_CONTRACT), '*'],
          [symXdr('mint'), '*', addrXdr(RECIPIENT_CONTRACT), '*'],
          [symXdr('mint'), '*', addrXdr(RECIPIENT_CONTRACT)],
        ],
      },
      {
        type: 'contract',
        contractIds: [testnet.usdcSac, testnet.xlmSac],
        topics: [
          [symXdr('transfer'), addrXdr(RECIPIENT_CONTRACT), '*', '*'],
          [symXdr('transfer'), addrXdr(RECIPIENT_CONTRACT), '*'],
          [symXdr('burn'), addrXdr(RECIPIENT_CONTRACT), '*'],
          [symXdr('burn'), addrXdr(RECIPIENT_CONTRACT)],
        ],
      },
    ]);

    expect(transfers).toEqual([
      {
        network: 'stellar-testnet',
        asset: 'USDC',
        decimals: 7,
        contractId: testnet.usdcSac,
        senderAddress: SENDER_ACCOUNT,
        recipientAddress: RECIPIENT_CONTRACT,
        amountMinor: '50000000',
        txHash: 'inbound01',
        logIndex: 1,
        ledger: 59_900,
        eventKind: 'transfer',
        ledgerClosedAt: '2026-12-26T02:00:01Z',
      },
      {
        network: 'stellar-testnet',
        asset: 'USDC',
        decimals: 7,
        contractId: testnet.usdcSac,
        senderAddress: RECIPIENT_CONTRACT,
        recipientAddress: OTHER_ACCOUNT,
        amountMinor: '15000000',
        txHash: 'outbound01',
        logIndex: 2,
        ledger: 59_905,
        eventKind: 'transfer',
        ledgerClosedAt: '2026-12-26T02:00:02Z',
      },
      {
        network: 'stellar-testnet',
        asset: 'XLM',
        decimals: 7,
        contractId: testnet.xlmSac,
        senderAddress: RECIPIENT_CONTRACT,
        recipientAddress: null,
        amountMinor: '3000000',
        txHash: 'burn01',
        logIndex: 3,
        ledger: 59_906,
        eventKind: 'burn',
      },
      {
        network: 'stellar-testnet',
        asset: 'USDC',
        decimals: 7,
        contractId: testnet.usdcSac,
        senderAddress: RECIPIENT_CONTRACT,
        recipientAddress: RECIPIENT_CONTRACT,
        amountMinor: '7000000',
        txHash: 'self01',
        logIndex: 4,
        ledger: 59_907,
        eventKind: 'transfer',
      },
      {
        network: 'stellar-testnet',
        asset: 'USDC',
        decimals: 7,
        contractId: testnet.usdcSac,
        senderAddress: RECIPIENT_CONTRACT,
        recipientAddress: SECOND_RECIPIENT,
        amountMinor: '20000000',
        txHash: 'between01',
        logIndex: 5,
        ledger: 59_908,
        eventKind: 'transfer',
      },
      {
        network: 'stellar-testnet',
        asset: 'XLM',
        decimals: 7,
        contractId: testnet.xlmSac,
        senderAddress: null,
        recipientAddress: SECOND_RECIPIENT,
        amountMinor: '11000000',
        txHash: 'mint02',
        logIndex: 1,
        ledger: 59_910,
        eventKind: 'mint',
      },
    ]);
  });
});

test.each([
  ['0', 'MAAH4OT36RRCCAGKARGPN2HLHT2NOBVFHO4GUHA6CF7UKQ4MMV24WAAAAAAAAAAAABGGY'],
  ['18446744073709551615', 'MAAH4OT36RRCCAGKARGPN2HLHT2NOBVFHO4GUHA6CF7UKQ4MMV24X7777777777776W4U'],
] as const)(
  'SAC transfer to account ID %s distinguishes the signed destination from its deposit owner',
  (id, muxed) => {
    const network = 'stellar-testnet';
    const event = {
      txHash: 'a'.repeat(64),
      ledger: 100,
      contractId: STELLAR_PINNED_CONTRACTS.testnet.usdcSac,
      topic: [symXdr('transfer'), addrXdr(RECIPIENT_CONTRACT), addrXdr(SENDER_ACCOUNT)],
      value: muxedAmountXdr(10000000n, BigInt(id)),
    };
    expect(decodeSorobanSacTransferEvent({ network, rawEvent: event })).toMatchObject({
      recipientAddress: muxed,
    });
    expect(
      decodeSorobanSacTransferEvent({ network, rawEvent: event, expectedRecipient: SENDER_ACCOUNT })
    ).toBeNull();
    expect(
      decodeSorobanSacTransferEvent({ network, rawEvent: event, expectedRecipient: muxed })
        ?.recipientAddress
    ).toBe(muxed);
    expect(
      decodeSorobanSacDepositEvent({ network, event, expectedRecipient: SENDER_ACCOUNT })
        ?.recipientAddress
    ).toBe(SENDER_ACCOUNT);
    const classic = {
      ...event,
      topic: [symXdr('transfer'), addrXdr(ADMIN_ACCOUNT), addrXdr(SENDER_ACCOUNT)],
    };
    expect(
      decodeSorobanSacTransferEvent({ network, rawEvent: classic, expectedRecipient: muxed })
    ).toBeNull();
  }
);
