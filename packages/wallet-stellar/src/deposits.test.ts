import { describe, expect, test } from 'bun:test';
import { Address, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import {
  decodeSorobanSacTransferEvent,
  getStellarNetworkContracts,
  STELLAR_PINNED_CONTRACTS,
  stellarRecipientAccount,
} from './index';

const RECIPIENT_CONTRACT = 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S';
const SENDER_ACCOUNT = 'GAAH4OT36RRCCAGKARGPN2HLHT2NOBVFHO4GUHA6CF7UKQ4MMV24WQ4N';
const ADMIN_ACCOUNT = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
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

  test('decodeSorobanSacTransferEvent decodes transfers, self-transfers, 2/3/4-topic mints, and 2/3-topic burns', () => {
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
  });

  const { usdcSac } = STELLAR_PINNED_CONTRACTS.testnet;
  const payment = {
    id: '0001-0000000001',
    txHash: 'payment',
    contractId: usdcSac,
    ledger: 100,
    topic: [symXdr('transfer'), addrXdr(SENDER_ACCOUNT), addrXdr(RECIPIENT_CONTRACT)],
    value: i128Xdr(500n),
  };
  const read = (change: object) =>
    decodeSorobanSacTransferEvent({
      network: 'stellar-testnet',
      rawEvent: { ...payment, ...change },
    });
  test.each([
    ['an amount of zero', { value: i128Xdr(0n) }],
    ['a recipient that is no address', { topic: [...payment.topic.slice(0, 2), strXdr('ana')] }],
    ['a token we do not know', { contractId: UNKNOWN_CONTRACT }],
    ['a call that failed', { inSuccessfulContractCall: false }],
  ])('%s is not a transfer', (_, change) => {
    expect(read({})?.amountMinor).toBe('500');
    expect(read(change)).toBeNull();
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
    expect(stellarRecipientAccount(muxed)).toBe(SENDER_ACCOUNT);
    const classic = {
      ...event,
      topic: [symXdr('transfer'), addrXdr(ADMIN_ACCOUNT), addrXdr(SENDER_ACCOUNT)],
    };
    expect(
      decodeSorobanSacTransferEvent({ network, rawEvent: classic })?.recipientAddress
    ).not.toBe(muxed);
  }
);
