import { receiptCallback, applyReceiptStatus } from './whatsapp-receipts';
import { renderTurbo } from '../../../infra/stellar/render';
import { enableReceipts } from './testing/receipts';
import { processGoldskyCashflowWebhookBatch } from './cashflow';
import { serviceClient } from './testing/service-client';
import { Database } from 'bun:sqlite';
import { createSqliteHarnessStore } from '@stellar-whatsapp/db/sqlite';
import { describe, expect, test } from 'bun:test';
import { Address, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import {
  createMemoryHarnessStore,
  DEMO_WORKSPACE_ID,
  type HarnessStore,
  type InboundDepositNetwork,
} from '@stellar-whatsapp/db';
import { HARNESS_SIGNATURE_HEADER, signHmacPayload } from '@stellar-whatsapp/harness';
import { getCanonicalArcRegistry } from './fx/stablefx/registry';
import { EVM_PINNED_CONTRACTS, GOLDSKY_EDGE_BALANCES_URL } from '@stellar-whatsapp/wallet-evm';
import {
  ALLOWED_SAC_ASSETS,
  createStellarWalletAdapter,
  encodeMuxedAccountAddress,
  STELLAR_PINNED_CONTRACTS,
} from '@stellar-whatsapp/wallet-stellar';
import type { SendWhatsAppTextReceiptInput } from '@stellar-whatsapp/whatsapp';
import { type ApiWorkerEnv, createApiApp } from './app';
import {
  centsToAmountMinor,
  decimalAmountToMinor,
  formatDepositAmountText,
  formatInboundDepositWhatsAppMessage,
  minorToDisplayCents,
  parseEventLogIndexFromId,
  parseGoldskyDepositWebhookPayload,
  parseWalletTransferWebhook,
  processInboundDepositNotification,
} from './deposits';
import { createPasilloWalletPortfolioProvider } from './pasillo-wiring';

const TEST_HMAC_SECRET = 'test-deposit-hmac-secret-0123456789';
const TEST_STELLAR_WEBHOOK_SECRET = 'WhSec_StellarGoldsky_MixedCase_9876';
const STELLAR_CUSTOMER_ADDRESS = 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S';
const STELLAR_SENDER_ADDRESS = 'GAAH4OT36RRCCAGKARGPN2HLHT2NOBVFHO4GUHA6CF7UKQ4MMV24WQ4N';
const ARC_CUSTOMER_ADDRESS = '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01';
const ARC_SENDER_ADDRESS = '0x9999888877776666555544443333222211110000';
const ARC_UNKNOWN_ADDRESS = '0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef';
/** Arc logs every dollar movement here with 18 decimals, and repeats some in the token contract. */
const ARC_SYSTEM_LOG = '0xffffFFFfFFffffffffffffffFfFFFfffFFFfFFfE';
const FIXED_NOW = () => new Date('2026-12-25T20:00:00.000Z');
const FIXED_NOW_SECONDS = Math.floor(FIXED_NOW().getTime() / 1000);
const DETERMINISTIC_ENV: ApiWorkerEnv = { STELLAR_LIVE_RPC: 'false' };

function signDelivery(body: string) {
  return signHmacPayload(body, TEST_HMAC_SECRET, FIXED_NOW_SECONDS, {
    envelope: { method: 'POST', path: '/v1/webhooks/deposits' },
  });
}

async function receiveCredit(store: HarnessStore, body: string) {
  const data = JSON.parse(body);
  const arc = data.network === 'arc-testnet';
  const result = await processGoldskyCashflowWebhookBatch({
    store,
    now: FIXED_NOW,
    payload: [
      {
        network: data.network,
        txHash: data.txHash,
        asset: data.asset,
        logIndex: data.logIndex ?? 0,
        senderAddress: data.senderAddress ?? (arc ? ARC_SENDER_ADDRESS : STELLAR_SENDER_ADDRESS),
        recipientAddress: arc ? ARC_CUSTOMER_ADDRESS : STELLAR_CUSTOMER_ADDRESS,
        amountMinor: data.amountMinor ?? centsToAmountMinor(data.amountCents, arc ? 6 : 7),
      },
    ],
  });
  expect(result.recorded).toBe(1);
}

function createTestStellarAdapter() {
  return createStellarWalletAdapter({
    defaultSignatureExpirationLedger: 6_500_000,
    fetchImpl: async () =>
      Response.json({ jsonrpc: '2.0', id: 1, result: { results: [{ xdr: i128Xdr(0n) }] } }),
    now: FIXED_NOW,
  });
}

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

async function seedCustomerWallet(
  store: HarnessStore,
  overrides?: Partial<{
    readonly customerId: string;
    readonly whatsappUserId: string | null;
    readonly stellarAddress: string;
    readonly arcAddress: string;
    readonly stellarNetwork: string;
    readonly arcNetwork: string;
  }>
) {
  await store.seedDemoWorkspace();
  const seeded = await store.upsertCustomerWallet({
    customerId: overrides?.customerId ?? 'cust_pasillo_1',
    workspaceId: DEMO_WORKSPACE_ID,
    whatsappUserId:
      overrides?.whatsappUserId === undefined ? '593991234567' : overrides.whatsappUserId,
    displayName: 'Maria Pasillo',
    stellarNetwork: overrides?.stellarNetwork ?? 'stellar-testnet',
    stellarAddress: overrides?.stellarAddress ?? STELLAR_CUSTOMER_ADDRESS,
    stellarDeployed: true,
    arcNetwork: overrides?.arcNetwork ?? 'arc-testnet',
    arcAddress: overrides?.arcAddress ?? ARC_CUSTOMER_ADDRESS,
    arcDeployed: true,
    passkeyCredentialId: 'cred_test_1',
    passkeyPublicKeySpki: 'spki_test_1',
    passkeyRpId: 'pasillo.example',
    passkeyCounter: 1,
    holdings: [],
  });
  if (seeded.whatsappUserId) await enableReceipts(store, seeded.customerId, FIXED_NOW());
  return seeded;
}

describe('deposit helpers and formatting', () => {
  test('a routed SAC transfer rejects conflicting recipient or memo evidence and keeps the full ID', () => {
    const network = 'stellar-testnet';
    const base = STELLAR_SENDER_ADDRESS;
    const routed = encodeMuxedAccountAddress(base, '9007199254740993');
    const wrong = encodeMuxedAccountAddress(base, '9007199254740992');
    const txHash = 'de'.repeat(32);
    const row = {
      network,
      txHash,
      ledger: 34,
      logIndex: 3,
      contractId: STELLAR_PINNED_CONTRACTS.testnet.usdcSac,
      topics: [{ symbol: 'transfer' }, { address: STELLAR_CUSTOMER_ADDRESS }, { address: base }],
      data: {
        map: [
          { key: { symbol: 'amount' }, val: { i128: '10000000' } },
          { key: { symbol: 'to_muxed_id' }, val: { u64: '9007199254740993' } },
        ],
      },
    };
    const parse = (entry: Record<string, unknown>) =>
      parseWalletTransferWebhook([entry], network, true, 0);
    for (const recipient of [base, routed]) {
      expect(parse({ ...row, recipient })).toMatchObject([
        { kind: 'transfer', transfer: { recipientAddress: routed } },
      ]);
    }
    expect(parse({ ...row, recipient: wrong })).toEqual([]);
    expect(parse({ ...row, memo_type: 'id', memo: '9007199254740993' })).toEqual([]);
    expect(parse({ ...row, memo: 'order-12' })).toEqual([]);
    const flat = {
      network,
      txHash,
      asset: 'USDC',
      amountMinor: '10000000',
      sender: STELLAR_CUSTOMER_ADDRESS,
      recipient: routed,
    };
    expect(parse(flat)).toMatchObject([
      { kind: 'transfer', transfer: { recipientAddress: routed } },
    ]);
    expect(parse({ ...flat, memo: 'order-12' })).toEqual([]);
    expect(parse({ ...flat, recipient: routed.slice(0, -1) + '0' })).toEqual([]);
    expect(
      parse({ ...flat, recipient: base, memo_type: 'id', memo: '9007199254740993' })
    ).toMatchObject([{ kind: 'transfer', transfer: { recipientAddress: base } }]);
  });
  test('SAC transfers expose only valid text memos and never widen malformed removals to a whole transaction', () => {
    const row = {
      network: 'stellar-mainnet',
      txHash: 'df'.repeat(32),
      recipient: STELLAR_CUSTOMER_ADDRESS,
      asset: 'USDC',
      amountMinor: '10000000',
      memo: 'order-5',
      memo_type: 'text',
    };
    const ops = parseWalletTransferWebhook(
      [
        row,
        { ...row, log_index: 1, memo: 'あ'.repeat(10) },
        { ...row, log_index: 2, memo_type: 'hash' },
        { ...row, log_index: 3, status: 'failed' },
        { ...row, log_index: 4, removed: 1 },
        { ...row, event_id: 'invalid', _gs_op: 'd' },
        { ...row, log_index: 6, removed: 'maybe' },
      ],
      'stellar-mainnet',
      true,
      0
    );
    expect(ops).toHaveLength(4);
    expect(ops.map((op) => (op.kind === 'transfer' ? op.transfer.memo : 'removed'))).toEqual([
      'order-5',
      undefined,
      undefined,
      'removed',
    ]);
    expect(ops[3]).toMatchObject({ kind: 'tombstone', removal: { logIndex: 4 } });
  });

  for (const [environment, chainId] of [
    ['testnet', 5042002],
    ['mainnet', 5042],
  ] as const) {
    test(`Goldsky ${environment} SQL preserves event identity and each allowed asset through the decoder`, async () => {
      const origin = 'https://hooks.example';
      const pipeline = Bun.YAML.parse(renderTurbo(environment, origin)) as {
        transforms: {
          pasillo_stellar_deposits: { sql: string };
          pasillo_arc_deposits: { sql: string };
        };
        sinks: Record<string, { url: string; one_row_per_request: boolean }>;
      };
      for (const [name, sink] of Object.entries(pipeline.sinks)) {
        expect(sink.url).toBe(
          origin +
            (name === 'pasillo_arc_webhook'
              ? '/v1/webhooks/goldsky'
              : '/v1/webhooks/stellar-events')
        );
        expect(sink.one_row_per_request).toBe(false);
      }
      using database = new Database(':memory:');
      const stellarTable = `stellar_${environment}_transfers`;
      const arcTable = `arc_${environment}_erc20_transfers`;
      const tx = 'bc'.repeat(32);
      const hash = 'da'.repeat(32);
      const stellar = `stellar-${environment}` as const;
      database.run(`CREATE TABLE ${stellarTable} (id, contract_id, transfer_type, sender, recipient, amount,
        transaction_hash, ledger_sequence, ledger_hash, ledger_closed_at, transaction_successful,
        in_successful_contract_call, _gs_op, topics,data)`);
      const sac = database.prepare(`INSERT INTO ${stellarTable} VALUES (?, ?, ?, ?, ?, 10000000,
        ?, 75, ?, ?, true, ?, ?, ?, '{"i128":"10000000"}')`);
      const tokens = Object.values(ALLOWED_SAC_ASSETS[stellar]);
      for (const [i, token] of tokens.entries()) {
        sac.run(
          `75-${tx}-op-1-event-${i}`,
          token.contractId,
          'transfer',
          STELLAR_CUSTOMER_ADDRESS,
          STELLAR_SENDER_ADDRESS,
          tx,
          hash,
          FIXED_NOW_SECONDS,
          1,
          'i',
          JSON.stringify([
            { symbol: 'transfer' },
            { address: STELLAR_CUSTOMER_ADDRESS },
            { address: STELLAR_SENDER_ADDRESS },
            { string: token.native ? 'native' : token.asset + ':' + token.issuer },
          ])
        );
      }
      for (const [success, op] of [
        [1, 'd'],
        [0, 'i'],
      ] as const) {
        sac.run(
          `75-${tx}-op-1-event-0`,
          ALLOWED_SAC_ASSETS[stellar].USDC.contractId,
          'burn',
          STELLAR_CUSTOMER_ADDRESS,
          null,
          tx,
          hash,
          FIXED_NOW_SECONDS,
          success,
          op,
          JSON.stringify([
            { symbol: 'burn' },
            { address: STELLAR_CUSTOMER_ADDRESS },
            { string: 'USDC:' + ALLOWED_SAC_ASSETS[stellar].USDC.issuer },
          ])
        );
      }
      const stellarRows = database.query(pipeline.transforms.pasillo_stellar_deposits.sql).all();
      const operations = parseWalletTransferWebhook(stellarRows, stellar, false, 0);
      expect(operations).toHaveLength(tokens.length + 1);
      for (const [i, token] of tokens.entries()) {
        expect(operations[i]).toMatchObject({
          kind: 'transfer',
          transfer: {
            network: stellar,
            asset: token.asset,
            logIndex: 2 ** 32 + i,
            blockOrLedger: 75,
            blockHash: hash,
            occurredAtMs: FIXED_NOW().getTime(),
            recipientAddress: STELLAR_SENDER_ADDRESS,
            amountDisplayCents: 100,
          },
        });
      }
      expect(operations.at(-1)).toMatchObject({
        kind: 'tombstone',
        removal: { logIndex: 2 ** 32, blockHash: hash },
      });

      database.run(`CREATE TABLE ${arcTable} (id, address, sender, recipient, amount, transaction_hash,
        log_index, block_number, block_hash, block_timestamp, _gs_op)`);
      const erc20 = database.prepare(
        `INSERT INTO ${arcTable} VALUES (?, ?, ?, ?, ?, ?, ?, 100, ?, ?, 'i')`
      );
      const assets = getCanonicalArcRegistry(chainId).assetList;
      const log = (i: number, address: string, amount: bigint) =>
        erc20.run(
          `log_0x${tx}_${i}`,
          address,
          ARC_SENDER_ADDRESS,
          ARC_CUSTOMER_ADDRESS,
          amount.toString(),
          '0x' + tx,
          i,
          '0x' + hash,
          FIXED_NOW_SECONDS
        );
      for (const [i, { symbol, address, decimals }] of assets.entries())
        if (symbol === 'USDC') {
          log(i, ARC_SYSTEM_LOG, 10n ** 18n);
          log(100, address, 10n ** 6n);
        } else log(i, address, 10n ** BigInt(decimals));
      const arcRows = database.query(pipeline.transforms.pasillo_arc_deposits.sql).all();
      const deposits = parseGoldskyDepositWebhookPayload(arcRows);
      expect(deposits).toHaveLength(assets.length);
      for (const [i, asset] of assets.entries()) {
        expect(deposits[i]).toMatchObject({
          network: `arc-${environment}`,
          asset: asset.symbol,
          amountDisplayCents: 100,
          logIndex: i,
          blockOrLedger: 100,
          blockHash: '0x' + hash,
        });
      }
    });
  }

  test('converts minor units, cents, and decimal inputs with exact BigInt arithmetic', () => {
    expect(minorToDisplayCents('200000000', 7)).toBe(2000);
    expect(minorToDisplayCents('20000000', 6)).toBe(2000);
    expect(minorToDisplayCents('15000', 6)).toBe(2);
    expect(minorToDisplayCents('14999', 6)).toBe(1);
    expect(minorToDisplayCents('999999999999999999999999999999', 6)).toBe(Number.MAX_SAFE_INTEGER);

    expect(centsToAmountMinor(2000, 7)).toBe('200000000');
    expect(centsToAmountMinor(2000, 6)).toBe('20000000');
    expect(centsToAmountMinor(2000, 2)).toBe('2000');

    expect(decimalAmountToMinor('20', 6)).toBe('20000000');
    expect(decimalAmountToMinor('20.50', 7)).toBe('205000000');
    expect(decimalAmountToMinor(1e-6, 6)).toBe('1');
    expect(decimalAmountToMinor(0, 6)).toBeNull();
    expect(decimalAmountToMinor('-5', 6)).toBeNull();
    expect(decimalAmountToMinor('not-a-number', 6)).toBeNull();

    expect(formatDepositAmountText(2000, 'USD')).toBe('+$20.00 USD');
    expect(formatDepositAmountText(5000, 'EUR')).toBe('+€50.00 EUR');
    expect(formatDepositAmountText(10000, 'XLM')).toBe('+100.00 XLM');
  });

  test('a deposit message shows yen, won and Chilean pesos without cents', () => {
    for (const [cents, currency, amount] of [
      [500_000, 'JPY', '¥5,000 JPY'],
      [500_000, 'KRW', '₩5,000 KRW'],
      [100_000_000, 'CLP', '$1,000,000 CLP'],
      [500_050, 'MXN', '$5,000.50 MXN'],
    ] as const) {
      const message = formatInboundDepositWhatsAppMessage({
        network: 'arc-mainnet',
        asset: currency,
        amountDisplayCents: cents,
        currency,
        txHash: '0x998877',
        locale: 'es',
      });
      expect(message).toContain(`*+${amount}*`);
    }
  });

  test('formats clean WhatsApp deposit notifications in Spanish and English', () => {
    const esMsg = formatInboundDepositWhatsAppMessage({
      network: 'stellar-testnet',
      asset: 'USDC',
      amountDisplayCents: 2000,
      currency: 'USD',
      txHash: 'abcd1234',
      senderAddress: STELLAR_SENDER_ADDRESS,
      newBalanceText: '$20.00 USD',
      locale: 'es',
    });
    expect(esMsg).toContain('*¡Recibiste dinero en Pasillo!* 🎉');
    expect(esMsg).toContain('Te acaban de depositar *+$20.00 USD* en tu cuenta.');
    expect(esMsg).toContain('Nuevo saldo: *$20.00 USD*');
    expect(esMsg).not.toMatch(/Stellar|Testnet|GAAH4O|abcd1234|USDC|https:/i);
    expect(esMsg).not.toContain('*Nuevo saldo:*');
    expect(esMsg).not.toContain('**');
    expect(esMsg).not.toContain('##');

    const enMsg = formatInboundDepositWhatsAppMessage({
      network: 'arc-testnet',
      asset: 'EURC',
      amountDisplayCents: 5000,
      currency: 'EUR',
      txHash: '0x998877',
      senderAddress: ARC_SENDER_ADDRESS,
      newBalanceText: '€50.00 EUR',
      locale: 'en',
    });
    expect(enMsg).toContain('*You just received money on Pasillo!* 🎉');
    expect(enMsg).toContain('You just received *+€50.00 EUR* in your account.');
    expect(enMsg).toContain('New balance: *€50.00 EUR*');
    expect(enMsg).not.toMatch(/\bArc\b|Testnet|0x9999|0x998877|EURC|https:/i);
    expect(enMsg).not.toContain('*New balance:*');
    expect(enMsg).not.toContain('**');
  });

  test('a deposit message offers to send only money that Pasillo can send', () => {
    const footer = (network: InboundDepositNetwork, currency: string, locale: string) =>
      formatInboundDepositWhatsAppMessage({
        network,
        asset: 'USDC',
        amountDisplayCents: 500,
        currency,
        txHash: 'footer',
        locale,
      })
        .split('\n')
        .at(-1)!;
    for (const [locale, canSend, viewOnly] of [
      ['en', 'You can check your balance or send it', 'Pasillo cannot send or exchange it yet'],
      ['es', 'Ya puedes consultarlo o enviarlo', 'Pasillo todavía no puede enviarlo ni cambiarlo'],
      ['pt', 'consultar seu saldo ou enviar', 'O Pasillo ainda não consegue enviá-lo nem trocá-lo'],
      ['ar', 'يمكنك مراجعة رصيدك أو إرسال المبلغ', 'لا يستطيع Pasillo إرساله أو صرفه بعد'],
    ] as const) {
      for (const currency of ['USD', 'EUR'])
        expect(footer('stellar-testnet', currency, locale)).toContain(canSend);
      expect(footer('arc-testnet', 'USD', locale)).toContain(viewOnly);
      expect(footer('arc-mainnet', 'MXN', locale)).toContain(viewOnly);
      expect(footer('stellar-testnet', 'XLM', locale)).toContain(viewOnly);
    }
  });

  test('extracts event log indices from Goldsky Stellar, Soroban, and Goldsky Arc event IDs', () => {
    expect(parseEventLogIndexFromId('6199694-abcdef0123456789-op-0-event-3')).toBe(3);
    expect(parseEventLogIndexFromId('0027660456969641985-0000000001')).toBe(1);
    expect(parseEventLogIndexFromId('log_0xdeadbeef1234_7')).toBe(7);
    expect(parseEventLogIndexFromId('no-trailing-digits-here')).toBe(0);
    expect(parseEventLogIndexFromId(undefined)).toBe(0);
  });

  test('dollars sent plainly on the second network arrive once, in the amount that was sent', () => {
    const { usdcAddress } = EVM_PINNED_CONTRACTS.networks['arc-testnet'];
    const received = (rows: { address: string; amount_minor: string; tx: string }[]) =>
      parseGoldskyDepositWebhookPayload(
        rows.map(({ tx, ...row }, i) => ({
          event_id: 'log_0x' + tx.repeat(32) + '_' + i,
          network: 'arc-testnet',
          recipient_address: ARC_CUSTOMER_ADDRESS.toLowerCase(),
          sender_address: ARC_SENDER_ADDRESS,
          tx_hash: '0x' + tx.repeat(32),
          _gs_op: 'i',
          ...row,
        }))
      ).map(({ asset, amountMinor, amountDisplayCents }) => [
        asset,
        amountMinor,
        amountDisplayCents,
      ]);
    const system = ARC_SYSTEM_LOG.toLowerCase();
    const plain = { address: system, amount_minor: '12500000999999999999', tx: 'a1' };
    expect(received([plain])).toEqual([['USDC', '12500000', 1250]]);
    // A transfer through the token contract is logged twice.
    expect(
      received([
        { address: system, amount_minor: '3000000000000000000', tx: 'a2' },
        { address: usdcAddress.toLowerCase(), amount_minor: '3000000', tx: 'a2' },
      ])
    ).toEqual([['USDC', '3000000', 300]]);
    expect(received([{ address: system, amount_minor: '999999999999', tx: 'a3' }])).toEqual([]);
  });

  test('parses Goldsky Turbo payloads across data wrappers, Arc contract addresses, zero senders, decimals, and reorg deletions', () => {
    const arcNet = EVM_PINNED_CONTRACTS.networks['arc-testnet'];
    const parsed = parseGoldskyDepositWebhookPayload({
      data: [
        {
          event_id: 'log_0x1234abcd_9',
          network: 'arc-testnet',
          address: arcNet.eurcAddress,
          recipient: ARC_CUSTOMER_ADDRESS,
          sender: '0x0000000000000000000000000000000000000000',
          amount: '42.50',
          transaction_hash: '0xAABBCCDD',
          _gs_op: 'i',
        },
        {
          event_id: 'log_0x1234abcd_10',
          network: 'arc-testnet',
          address: arcNet.usdcAddress,
          recipient: ARC_CUSTOMER_ADDRESS,
          sender: ARC_CUSTOMER_ADDRESS.toLowerCase(),
          amount: '10000000',
          transaction_hash: '0xSELFARC01',
          _gs_op: 'i',
        },
        {
          event_id: 'log_0x1234abcd_11',
          network: 'arc-testnet',
          address: arcNet.usdcAddress,
          recipient: ARC_CUSTOMER_ADDRESS,
          sender: ARC_SENDER_ADDRESS,
          amount: '0',
          transaction_hash: '0xZEROARC01',
          _gs_op: 'i',
        },
        {
          event_id: 'log_0x1234abcd_12',
          network: 'arc-testnet',
          address: arcNet.usdcAddress,
          recipient: ARC_CUSTOMER_ADDRESS,
          sender: ARC_SENDER_ADDRESS,
          amount: '50000000',
          transaction_hash: '0xREORGARC01',
          _gs_op: 'd',
        },
      ],
    });

    expect(parsed).toEqual([
      {
        network: 'arc-testnet',
        asset: 'EURC',
        currency: 'EUR',
        amountMinor: '42500000',
        amountDisplayCents: 4250,
        txHash: '0xaabbccdd',
        logIndex: 9,
        senderAddress: null,
        recipientAddress: ARC_CUSTOMER_ADDRESS.toLowerCase(),
        source: 'goldsky_webhook',
      },
    ]);
  });
});

describe('event-driven deposit webhook and receipt endpoints', () => {
  test('receipt delivery requires a matching network, recipient and original deposit owner', async () => {
    const store = createMemoryHarnessStore();
    const wallet = await seedCustomerWallet(store);
    const other = await seedCustomerWallet(store, {
      customerId: 'other',
      whatsappUserId: '10001',
      arcAddress: ARC_UNKNOWN_ADDRESS,
      stellarAddress: STELLAR_SENDER_ADDRESS,
    });
    const deliveries: string[] = [];
    const request = {
      store,
      wallet,
      network: 'arc-testnet',
      asset: 'USDC',
      amountMinor: '1000000',
      amountDisplayCents: 100,
      currency: 'USD',
      txHash: '0x' + '7'.repeat(64),
      recipientAddress: ARC_CUSTOMER_ADDRESS.toLowerCase(),
      source: 'goldsky_webhook',
      now: FIXED_NOW,
      adapterConfig: {},
      sendWhatsAppReceiptImpl: async ({ to }: SendWhatsAppTextReceiptInput) => {
        deliveries.push(to);
        return { ok: false as const, status: 503, error: 'try later' };
      },
    } as const;
    expect(
      (await processInboundDepositNotification({ ...request, network: 'arc-mainnet' })).ignored
    ).toBe(true);
    expect((await processInboundDepositNotification({ ...request, wallet: other })).ignored).toBe(
      true
    );
    await processInboundDepositNotification(request);
    expect(
      (
        await processInboundDepositNotification({
          ...request,
          wallet: other,
          recipientAddress: ARC_UNKNOWN_ADDRESS,
        })
      ).ignored
    ).toBe(true);
    expect(deliveries).toEqual([wallet.whatsappUserId!]);
    expect(await store.listInboundDeposits(other.customerId)).toHaveLength(0);
  });

  test('POST /v1/webhooks/stellar-events authenticates via webhook secret or HMAC, decodes Soroban XDR transfer & mint with zero RPC calls plus pre-decoded JSON, and suppresses duplicates', async () => {
    const store = createMemoryHarnessStore();
    await seedCustomerWallet(store);
    const sentMessages: SendWhatsAppTextReceiptInput[] = [];

    const app = createApiApp({
      store,
      hmacSecret: TEST_HMAC_SECRET,
      stellarAdapter: createTestStellarAdapter(),
      now: FIXED_NOW,
      fetchImpl: (async () => {
        throw new Error('Zero RPC calls allowed on Soroban push webhook');
      }) as unknown as typeof fetch,
      sendWhatsAppReceiptImpl: async (input) => {
        sentMessages.push(input);
        return {
          ok: true,
          status: 200,
          messageId: `wamid.xlm.${sentMessages.length}`,
          responseBody: { messages: [{ id: `wamid.xlm.${sentMessages.length}` }] },
        };
      },
    });

    const env: ApiWorkerEnv = {
      ...DETERMINISTIC_ENV,
      STELLAR_WEBHOOK_SECRET: TEST_STELLAR_WEBHOOK_SECRET,
    };

    const testnet = STELLAR_PINNED_CONTRACTS.testnet;
    const xdrPayload = JSON.stringify({
      network: 'stellar-testnet',
      events: [
        {
          id: '0027660456969641985-0000000004',
          txHash: 'AA11BB22CC33',
          contractId: testnet.usdcSac,
          ledger: 50_100,
          topic: [
            symXdr('transfer'),
            addrXdr(STELLAR_SENDER_ADDRESS),
            addrXdr(STELLAR_CUSTOMER_ADDRESS),
            strXdr(`USDC:${testnet.usdcClassicIssuer}`),
          ],
          value: i128Xdr(200_000_000n),
        },
        {
          id: '0027660456969641985-0000000007',
          txHash: 'DD44EE55FF66',
          contractId: testnet.usdcSac,
          ledger: 50_101,
          topic: [
            symXdr('mint'),
            addrXdr(STELLAR_CUSTOMER_ADDRESS),
            strXdr(`USDC:${testnet.usdcClassicIssuer}`),
          ],
          value: i128Xdr(150_000_000n),
        },
      ],
    });

    const unauthRes = await app.request(
      '/v1/webhooks/stellar-events',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: xdrPayload,
      },
      env
    );
    expect(unauthRes.status).toBe(401);

    const wrongSecretRes = await app.request(
      '/v1/webhooks/stellar-events',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-webhook-secret': TEST_STELLAR_WEBHOOK_SECRET.toLowerCase(),
        },
        body: xdrPayload,
      },
      env
    );
    expect(wrongSecretRes.status).toBe(401);

    const secretAuthRes = await app.request(
      '/v1/webhooks/stellar-events',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-webhook-secret': TEST_STELLAR_WEBHOOK_SECRET,
        },
        body: xdrPayload,
      },
      env
    );
    expect(secretAuthRes.status).toBe(200);
    const secretBody = (await secretAuthRes.json()) as {
      ok: boolean;
      processed: number;
      notified: number;
      duplicates: number;
    };
    expect(secretBody.ok).toBe(true);
    expect(secretBody.processed).toBe(2);
    expect(secretBody.notified).toBe(2);
    expect(secretBody.duplicates).toBe(0);
    expect(sentMessages).toHaveLength(2);
    expect(sentMessages[0]?.body).toContain('*+$20.00 USD*');
    expect(sentMessages[0]?.body).not.toMatch(/Stellar|aa11bb22cc33|https:/i);
    expect(sentMessages[1]?.body).toContain('*+$15.00 USD*');

    const replayRes = await app.request(
      '/v1/webhooks/stellar-events',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goldsky-secret': TEST_STELLAR_WEBHOOK_SECRET,
        },
        body: xdrPayload,
      },
      env
    );
    expect(replayRes.status).toBe(200);
    const replayBody = (await replayRes.json()) as { notified: number; duplicates: number };
    expect(replayBody.notified).toBe(0);
    expect(replayBody.duplicates).toBe(2);
    expect(sentMessages).toHaveLength(2);

    const preDecodedPayload = JSON.stringify({
      recipientAddress: STELLAR_CUSTOMER_ADDRESS,
      asset: 'XLM',
      amountMinor: '1000000000',
      txHash: 'PREDEC001122',
      logIndex: 3,
      senderAddress: STELLAR_SENDER_ADDRESS,
      network: 'stellar-testnet',
    });
    const hmacSig = await signHmacPayload(preDecodedPayload, TEST_HMAC_SECRET, FIXED_NOW_SECONDS);

    const hmacRes = await app.request(
      '/v1/webhooks/stellar-events',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'X-Bufi-Harness-Signature': hmacSig.header,
        },
        body: preDecodedPayload,
      },
      env
    );
    expect(hmacRes.status).toBe(200);
    const hmacBody = (await hmacRes.json()) as { processed: number; notified: number };
    expect(hmacBody.processed).toBe(1);
    expect(hmacBody.notified).toBe(1);
    expect(sentMessages).toHaveLength(3);
    expect(sentMessages[2]?.body).toContain('*+100.00 XLM*');
  });

  test('POST /v1/webhooks/goldsky enforces fail-closed auth, processes batched Stellar + Arc Turbo rows, skips _gs_op deletions, and deduplicates replays', async () => {
    const store = createMemoryHarnessStore();
    await seedCustomerWallet(store);
    const sentMessages: SendWhatsAppTextReceiptInput[] = [];

    const app = createApiApp({
      store,
      hmacSecret: TEST_HMAC_SECRET,
      stellarAdapter: createTestStellarAdapter(),
      now: FIXED_NOW,
      fetchImpl: (async () => {
        throw new Error('Zero RPC calls allowed on Goldsky push webhook');
      }) as unknown as typeof fetch,
      sendWhatsAppReceiptImpl: async (input) => {
        sentMessages.push(input);
        return {
          ok: true,
          status: 200,
          messageId: `wamid.gs.${sentMessages.length}`,
          responseBody: { messages: [{ id: `wamid.gs.${sentMessages.length}` }] },
        };
      },
    });

    const env: ApiWorkerEnv = {
      ...DETERMINISTIC_ENV,
      STELLAR_WEBHOOK_SECRET: TEST_STELLAR_WEBHOOK_SECRET,
    };

    const camelBatchBody = JSON.stringify([
      {
        eventId: '6440722-aa11bb22cc33-op-0-event-2',
        network: 'stellar-testnet',
        asset: 'USDC',
        recipientAddress: STELLAR_CUSTOMER_ADDRESS,
        senderAddress: STELLAR_SENDER_ADDRESS,
        amountMinor: '250000000',
        txHash: 'GSSTELLAR001122',
      },
      {
        eventId: 'log_0xgsarc001_4',
        network: 'arc-testnet',
        asset: 'EURC',
        recipientAddress: ARC_CUSTOMER_ADDRESS,
        senderAddress: ARC_SENDER_ADDRESS,
        amountMinor: '35000000',
        txHash: '0xGSARC001122',
        logIndex: 4,
      },
    ]);

    const unsignedRes = await app.request(
      '/v1/webhooks/goldsky',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: camelBatchBody,
      },
      env
    );
    expect(unsignedRes.status).toBe(401);

    const wrongSecretRes = await app.request(
      '/v1/webhooks/goldsky',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goldsky-secret': 'wrong-secret',
        },
        body: camelBatchBody,
      },
      env
    );
    expect(wrongSecretRes.status).toBe(401);

    const firstRes = await app.request(
      '/v1/webhooks/goldsky',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goldsky-secret': TEST_STELLAR_WEBHOOK_SECRET,
        },
        body: camelBatchBody,
      },
      env
    );
    expect(firstRes.status).toBe(200);
    const firstBody = (await firstRes.json()) as {
      ok: boolean;
      processed: number;
      notified: number;
      duplicates: number;
      ignored: number;
      failed: number;
      results: Array<{ deposit: { network: string; logIndex: number; source: string } }>;
    };
    expect(firstBody.ok).toBe(true);
    expect(firstBody.processed).toBe(2);
    expect(firstBody.notified).toBe(2);
    expect(firstBody.duplicates).toBe(0);
    expect(firstBody.ignored).toBe(0);
    expect(firstBody.failed).toBe(0);
    expect(
      firstBody.results.map((r) => [r.deposit.network, r.deposit.logIndex, r.deposit.source])
    ).toEqual([
      ['stellar-testnet', 2, 'goldsky_webhook'],
      ['arc-testnet', 4, 'goldsky_webhook'],
    ]);
    const bodies = sentMessages.map(({ body }) => body);
    expect(bodies).toHaveLength(2);
    expect(bodies).toContainEqual(expect.stringContaining('*+$25.00 USD*'));
    expect(bodies).toContainEqual(expect.stringContaining('*+€35.00 EUR*'));
    for (const body of bodies)
      expect(body).not.toMatch(/Stellar|\bArc\b|gsstellar001122|gsarc001122|https:/i);

    const replayRes = await app.request(
      '/v1/webhooks/goldsky',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-webhook-secret': TEST_STELLAR_WEBHOOK_SECRET,
        },
        body: camelBatchBody,
      },
      env
    );
    expect(replayRes.status).toBe(200);
    const replayBody = (await replayRes.json()) as {
      ok: boolean;
      processed: number;
      notified: number;
      duplicates: number;
    };
    expect(replayBody.ok).toBe(true);
    expect(replayBody.processed).toBe(2);
    expect(replayBody.notified).toBe(0);
    expect(replayBody.duplicates).toBe(2);
    expect(sentMessages).toHaveLength(2);

    const snakeCaseTurboBody = JSON.stringify([
      {
        event_id: '6440800-deadbeef-op-1-event-5',
        network: 'stellar-testnet',
        asset: 'USDC',
        recipient_address: STELLAR_CUSTOMER_ADDRESS,
        sender_address: STELLAR_SENDER_ADDRESS,
        amount_minor: '120000000',
        tx_hash: 'TURBOSNAKE001',
        _gs_op: 'i',
      },
      {
        event_id: 'log_0xturbosnake002_6',
        network: 'arc-testnet',
        asset: 'USDC',
        recipient_address: ARC_CUSTOMER_ADDRESS.toLowerCase(),
        sender_address: ARC_SENDER_ADDRESS.toLowerCase(),
        amount_minor: '18500000',
        tx_hash: '0xTURBOSNAKE002',
        log_index: 6,
        _gs_op: 'i',
      },
      {
        event_id: 'log_0xturboreorg003_8',
        network: 'arc-testnet',
        asset: 'EURC',
        recipient_address: ARC_CUSTOMER_ADDRESS.toLowerCase(),
        sender_address: ARC_SENDER_ADDRESS.toLowerCase(),
        amount_minor: '99000000',
        tx_hash: '0xTURBOREORG003',
        log_index: 8,
        _gs_op: 'd',
      },
    ]);

    const snakeRes = await app.request(
      '/v1/webhooks/goldsky',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goldsky-secret': TEST_STELLAR_WEBHOOK_SECRET,
        },
        body: snakeCaseTurboBody,
      },
      env
    );
    expect(snakeRes.status).toBe(200);
    const snakeBody = (await snakeRes.json()) as {
      ok: boolean;
      processed: number;
      notified: number;
      duplicates: number;
      results: Array<{
        deposit: { network: string; txHash: string; logIndex: number; amountDisplayCents: number };
      }>;
    };
    expect(snakeBody.ok).toBe(true);
    expect(snakeBody.processed).toBe(2);
    expect(snakeBody.notified).toBe(2);
    expect(snakeBody.duplicates).toBe(0);
    expect(
      snakeBody.results.map((r) => [
        r.deposit.network,
        r.deposit.txHash,
        r.deposit.logIndex,
        r.deposit.amountDisplayCents,
      ])
    ).toEqual([
      ['stellar-testnet', 'turbosnake001', 2 ** 32 + 5, 1200],
      ['arc-testnet', '0xturbosnake002', 6, 1850],
    ]);
    expect(sentMessages).toHaveLength(4);
    const later = sentMessages.slice(2).map(({ body }) => body);
    expect(later).toContainEqual(expect.stringContaining('*+$12.00 USD*'));
    expect(later).toContainEqual(expect.stringContaining('*+$18.50 USD*'));

    const hmacGoldskyBody = JSON.stringify({
      eventId: '6440999-cafe0001-op-0-event-7',
      network: 'stellar-testnet',
      asset: 'USDC',
      recipientAddress: STELLAR_CUSTOMER_ADDRESS,
      senderAddress: STELLAR_SENDER_ADDRESS,
      amountMinor: '50000000',
      txHash: 'GSSTELLARHMAC77',
    });
    const hmacGoldskySig = await signHmacPayload(
      hmacGoldskyBody,
      TEST_HMAC_SECRET,
      FIXED_NOW_SECONDS
    );
    const hmacGoldskyRes = await app.request(
      '/v1/webhooks/goldsky',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'X-Bufi-Harness-Signature': hmacGoldskySig.header,
        },
        body: hmacGoldskyBody,
      },
      env
    );
    expect(hmacGoldskyRes.status).toBe(200);
    const hmacGoldskyJson = (await hmacGoldskyRes.json()) as {
      ok: boolean;
      notified: number;
      results: Array<{ deposit: { logIndex: number } }>;
    };
    expect(hmacGoldskyJson.ok).toBe(true);
    expect(hmacGoldskyJson.notified).toBe(1);
    expect(hmacGoldskyJson.results[0]?.deposit.logIndex).toBe(7);

    const stellarEventsWithEventIdBody = JSON.stringify([
      {
        eventId: '6199694-beef1234-op-0-event-3',
        network: 'stellar-testnet',
        asset: 'USDC',
        recipientAddress: STELLAR_CUSTOMER_ADDRESS,
        senderAddress: STELLAR_SENDER_ADDRESS,
        amountMinor: '80000000',
        txHash: 'STELLAREVENTID33',
      },
    ]);
    const stellarEventsRes = await app.request(
      '/v1/webhooks/stellar-events',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goldsky-secret': TEST_STELLAR_WEBHOOK_SECRET,
        },
        body: stellarEventsWithEventIdBody,
      },
      env
    );
    expect(stellarEventsRes.status).toBe(200);
    const stellarEventsJson = (await stellarEventsRes.json()) as {
      ok: boolean;
      notified: number;
      results: Array<{ deposit: { logIndex: number; source: string } }>;
    };
    expect(stellarEventsJson.ok).toBe(true);
    expect(stellarEventsJson.notified).toBe(1);
    expect(stellarEventsJson.results[0]?.deposit.logIndex).toBe(3);
    expect(stellarEventsJson.results[0]?.deposit.source).toBe('stellar_webhook');
  });

  test('createPasilloWalletPortfolioProvider forwards goldskyEdgeApiKey to single-call Goldsky Edge Data Feeds on arc-mainnet', async () => {
    const store = createMemoryHarnessStore();
    await seedCustomerWallet(store, {
      stellarNetwork: 'stellar-mainnet',
      arcNetwork: 'arc-mainnet',
    });
    const arcMainnetEurc = getCanonicalArcRegistry(5042).assets['EURC'];
    if (!arcMainnetEurc) {
      throw new Error('Expected EURC in canonical Arc Mainnet registry');
    }
    const observedCalls: Array<{
      readonly url: string;
      readonly method: string;
      readonly apiKey: string | null;
    }> = [];

    const provider = createPasilloWalletPortfolioProvider({
      store,
      stellarAdapter: createTestStellarAdapter(),
      arcRpcUrl: 'https://rpc.mainnet.arc.io',
      goldskyEdgeApiKey: 'portfolio-goldsky-edge-key',
      now: FIXED_NOW,
      fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const headers = new Headers(init?.headers);
        observedCalls.push({
          url,
          method: init?.method ?? 'GET',
          apiKey: headers.get('X-API-Key'),
        });
        return new Response(
          JSON.stringify({
            data: [
              {
                token_address: arcMainnetEurc.address,
                balance_raw: '30000000',
                token_decimals: 6,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }) as typeof fetch,
    });

    const summary = await provider({
      workspaceId: DEMO_WORKSPACE_ID,
      actorId: 'cust_pasillo_1',
      customerId: 'cust_pasillo_1',
    });

    expect(summary).not.toBeNull();
    expect(observedCalls).toEqual([
      {
        url: `${GOLDSKY_EDGE_BALANCES_URL}?address=${encodeURIComponent(ARC_CUSTOMER_ADDRESS)}&chains=arc&page_size=100`,
        method: 'GET',
        apiKey: 'portfolio-goldsky-edge-key',
      },
    ]);
    expect(summary?.liquid?.balances).toMatchObject([
      { network: 'arc-mainnet', currency: 'EUR', availableCents: 3000 },
    ]);
  });

  test('POST /v1/webhooks/deposits enforces HMAC, resolves wallets by customerId/whatsappUserId/address, formats ES & EN copy, and converges on retry after Meta failure', async () => {
    const store = createMemoryHarnessStore();
    await seedCustomerWallet(store);
    const sentMessages: SendWhatsAppTextReceiptInput[] = [];
    let shouldFailNextDelivery = false;

    const app = serviceClient({
      store,
      hmacSecret: TEST_HMAC_SECRET,
      stellarAdapter: createTestStellarAdapter(),
      now: FIXED_NOW,
      sendWhatsAppReceiptImpl: async (input) => {
        sentMessages.push(input);
        if (shouldFailNextDelivery) {
          shouldFailNextDelivery = false;
          return {
            ok: false,
            status: 500,
            error: 'Meta transient error',
          };
        }
        return {
          ok: true,
          status: 200,
          messageId: `wamid.canon.${sentMessages.length}`,
          responseBody: { messages: [{ id: `wamid.canon.${sentMessages.length}` }] },
        };
      },
    });

    const badSigRes = await app.request(
      '/v1/webhooks/deposits',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'X-Bufi-Harness-Signature': 't=123,v1=' + 'a'.repeat(64),
        },
        body: JSON.stringify({
          customerId: 'cust_pasillo_1',
          network: 'stellar-testnet',
          asset: 'USDC',
          amountCents: 2000,
          txHash: 'bad-sig-tx',
        }),
      },
      DETERMINISTIC_ENV
    );
    expect(badSigRes.status).toBe(401);

    const missingWalletBody = JSON.stringify({
      customerId: 'cust_missing',
      network: 'stellar-testnet',
      asset: 'USDC',
      amountCents: 2000,
      txHash: 'missing-wallet-tx',
    });
    const missingWalletSig = await signDelivery(missingWalletBody);
    const missingWalletRes = await app.request(
      '/v1/webhooks/deposits',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [HARNESS_SIGNATURE_HEADER]: missingWalletSig.header,
        },
        body: missingWalletBody,
      },
      DETERMINISTIC_ENV
    );
    expect(missingWalletRes.status).toBe(404);

    const byCustomerBody = JSON.stringify({
      customerId: 'cust_pasillo_1',
      network: 'stellar-testnet',
      asset: 'USDC',
      amountCents: 2000,
      txHash: 'tx-by-customer',
      senderAddress: STELLAR_SENDER_ADDRESS,
      locale: 'es',
    });
    await receiveCredit(store, byCustomerBody);
    const byCustomerSig = await signDelivery(byCustomerBody);
    const byCustomerRes = await app.request(
      '/v1/webhooks/deposits',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'X-Bufi-Harness-Signature': byCustomerSig.header,
        },
        body: byCustomerBody,
      },
      DETERMINISTIC_ENV
    );
    expect(byCustomerRes.status).toBe(200);
    const byCustomerJson = (await byCustomerRes.json()) as {
      ok: boolean;
      notified: boolean;
      duplicate: boolean;
      deposit: { notifiedAt: string | null; whatsappMessageId: string | null };
    };
    expect(byCustomerJson.ok).toBe(true);
    expect(byCustomerJson.notified).toBe(true);
    expect(byCustomerJson.duplicate).toBe(false);
    expect(byCustomerJson.deposit.notifiedAt).not.toBeNull();
    expect(sentMessages[0]?.body).toContain('*¡Recibiste dinero en Pasillo!* 🎉');
    expect(sentMessages[0]?.body).not.toContain('Nuevo saldo: *');
    expect(sentMessages[0]?.body).not.toContain('*Nuevo saldo:*');
    expect(sentMessages[0]?.body).not.toContain('**');

    const byWaBody = JSON.stringify({
      whatsappUserId: '593991234567',
      network: 'arc-testnet',
      asset: 'EURC',
      amountMinor: '50000000',
      txHash: '0xtx-by-wa',
      locale: 'en',
    });
    await receiveCredit(store, byWaBody);
    const byWaSig = await signDelivery(byWaBody);
    const byWaRes = await app.request(
      '/v1/webhooks/deposits',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'X-Bufi-Harness-Signature': byWaSig.header,
        },
        body: byWaBody,
      },
      DETERMINISTIC_ENV
    );
    expect(byWaRes.status).toBe(200);
    expect(sentMessages[1]?.body).toContain('*You just received money on Pasillo!* 🎉');
    expect(sentMessages[1]?.body).toContain('*+€50.00 EUR*');

    const byArcAddrBody = JSON.stringify({
      address: ARC_CUSTOMER_ADDRESS.toUpperCase().replace('0X', '0x'),
      network: 'arc-testnet',
      asset: 'USDC',
      amountCents: 3500,
      txHash: '0xtx-by-arc-addr',
    });
    await receiveCredit(store, byArcAddrBody);
    const byArcAddrSig = await signDelivery(byArcAddrBody);
    const byArcAddrRes = await app.request(
      '/v1/webhooks/deposits',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'X-Bufi-Harness-Signature': byArcAddrSig.header,
        },
        body: byArcAddrBody,
      },
      DETERMINISTIC_ENV
    );
    expect(byArcAddrRes.status).toBe(200);

    shouldFailNextDelivery = true;
    const retryBody = JSON.stringify({
      address: STELLAR_CUSTOMER_ADDRESS,
      network: 'stellar-testnet',
      asset: 'USDC',
      amountMinor: '75000000',
      txHash: 'tx-retry-convergence',
    });
    await receiveCredit(store, retryBody);
    const retrySig = await signDelivery(retryBody);
    const failedRes = await app.request(
      '/v1/webhooks/deposits',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'X-Bufi-Harness-Signature': retrySig.header,
        },
        body: retryBody,
      },
      DETERMINISTIC_ENV
    );
    expect(failedRes.status).toBe(200);
    const failedJson = (await failedRes.json()) as {
      ok: boolean;
      notified: boolean;
      deposit: { notifiedAt: string | null };
    };
    expect(failedJson.ok).toBe(true);
    expect(failedJson.notified).toBe(false);
    expect(failedJson.deposit.notifiedAt).toBeNull();

    const retryOkRes = await app.request(
      '/v1/webhooks/deposits',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'X-Bufi-Harness-Signature': retrySig.header,
        },
        body: retryBody,
      },
      DETERMINISTIC_ENV
    );
    expect(retryOkRes.status).toBe(200);
    const retryOkJson = (await retryOkRes.json()) as {
      ok: boolean;
      duplicate: boolean;
      notified: boolean;
      deposit: { notifiedAt: string | null; whatsappMessageId: string | null };
    };
    expect(retryOkJson.ok).toBe(true);
    expect(retryOkJson.duplicate).toBe(true);
    expect(retryOkJson.notified).toBe(true);
    expect(retryOkJson.deposit.notifiedAt).not.toBeNull();
    expect(retryOkJson.deposit.whatsappMessageId).not.toBeNull();

    const countBeforeThirdAttempt = sentMessages.length;
    const thirdRes = await app.request(
      '/v1/webhooks/deposits',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'X-Bufi-Harness-Signature': retrySig.header,
        },
        body: retryBody,
      },
      DETERMINISTIC_ENV
    );
    expect(thirdRes.status).toBe(200);
    const thirdJson = (await thirdRes.json()) as { duplicate: boolean; notified: boolean };
    expect(thirdJson.duplicate).toBe(true);
    expect(thirdJson.notified).toBe(false);
    expect(sentMessages).toHaveLength(countBeforeThirdAttempt);
  });

  test('rejects chain scans and ignores a signed retry until a matching push is confirmed', async () => {
    const store = createMemoryHarnessStore();
    await seedCustomerWallet(store);
    let calls = 0;
    const app = createApiApp({
      store,
      hmacSecret: TEST_HMAC_SECRET,
      now: FIXED_NOW,
      fetchImpl: Object.assign(
        async () => {
          calls++;
          throw Error('Unexpected network request');
        },
        { preconnect: fetch.preconnect }
      ),
      sendWhatsAppReceiptImpl: async () => {
        calls++;
        throw Error('Unexpected WhatsApp message');
      },
    });
    expect(
      (await app.request('/v1/deposits/reconcile', { method: 'POST', body: '{}' })).status
    ).toBe(404);
    const event = {
      customerId: 'cust_pasillo_1',
      network: 'stellar-testnet',
      asset: 'USDC',
      amountCents: 100,
      txHash: 'b'.repeat(64),
    };
    const retry = async (fields: Partial<typeof event> = {}) => {
      const body = JSON.stringify({ ...event, ...fields });
      const sig = await signDelivery(body);
      return app.request(
        '/v1/webhooks/deposits',
        { method: 'POST', headers: { [HARNESS_SIGNATURE_HEADER]: sig.header }, body },
        DETERMINISTIC_ENV
      );
    };
    expect((await retry()).status).toBe(409);
    expect(await store.listInboundDeposits(event.customerId)).toEqual([]);
    await receiveCredit(store, JSON.stringify(event));
    expect((await retry({ amountCents: 999 })).status).toBe(409);
    await store.tombstoneWalletCashflowEvents({
      network: 'stellar-testnet',
      txHash: event.txHash,
      logIndex: 0,
      reorgedAtIso: FIXED_NOW().toISOString(),
    });
    expect((await retry()).status).toBe(409);
    expect(await store.listInboundDeposits(event.customerId)).toEqual([]);
    expect(calls).toBe(0);
  });

  test('GET /v1/deposits lists persisted deposits by customerId, whatsappUserId, and address', async () => {
    const store = createMemoryHarnessStore();
    await seedCustomerWallet(store);

    const app = serviceClient({
      store,
      hmacSecret: TEST_HMAC_SECRET,
      stellarAdapter: createTestStellarAdapter(),
      now: FIXED_NOW,
      sendWhatsAppReceiptImpl: async () => ({
        ok: true,
        status: 200,
        messageId: 'wamid.list.1',
        responseBody: { messages: [{ id: 'wamid.list.1' }] },
      }),
    });

    const missingQuery = await app.request('/v1/deposits', undefined, DETERMINISTIC_ENV);
    expect(missingQuery.status).toBe(400);

    const payload1 = JSON.stringify({
      customerId: 'cust_pasillo_1',
      network: 'stellar-testnet',
      asset: 'USDC',
      amountCents: 2000,
      txHash: 'list-tx-1',
    });
    await receiveCredit(store, payload1);
    const sig1 = await signDelivery(payload1);
    await app.request(
      '/v1/webhooks/deposits',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'X-Bufi-Harness-Signature': sig1.header,
        },
        body: payload1,
      },
      DETERMINISTIC_ENV
    );

    const payload2 = JSON.stringify({
      customerId: 'cust_pasillo_1',
      network: 'arc-testnet',
      asset: 'EURC',
      amountCents: 4500,
      txHash: '0xlist-tx-2',
    });
    await receiveCredit(store, payload2);
    const sig2 = await signDelivery(payload2);
    await app.request(
      '/v1/webhooks/deposits',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'X-Bufi-Harness-Signature': sig2.header,
        },
        body: payload2,
      },
      DETERMINISTIC_ENV
    );

    const byCustomer = await app.request('/v1/deposits?customerId=cust_pasillo_1');
    expect(byCustomer.status).toBe(200);
    const byCustomerBody = (await byCustomer.json()) as {
      ok: boolean;
      customerId: string;
      count: number;
      deposits: Array<{ txHash: string }>;
    };
    expect(byCustomerBody.ok).toBe(true);
    expect(byCustomerBody.customerId).toBe('cust_pasillo_1');
    expect(byCustomerBody.count).toBe(2);

    const byWa = await app.request('/v1/deposits?whatsappUserId=593991234567&limit=1');
    expect(byWa.status).toBe(200);
    const byWaBody = (await byWa.json()) as { count: number; customerId: string };
    expect(byWaBody.customerId).toBe('cust_pasillo_1');
    expect(byWaBody.count).toBe(1);

    const byAddr = await app.request(
      `/v1/deposits?address=${encodeURIComponent(ARC_CUSTOMER_ADDRESS.toLowerCase())}`
    );
    expect(byAddr.status).toBe(200);
    const byAddrBody = (await byAddr.json()) as { count: number; customerId: string };
    expect(byAddrBody.customerId).toBe('cust_pasillo_1');
    expect(byAddrBody.count).toBe(2);

    const unknownAddr = await app.request(
      `/v1/deposits?address=${encodeURIComponent(ARC_UNKNOWN_ADDRESS)}`
    );
    expect(unknownAddr.status).toBe(404);
  });

  test('ignores internal CCTP swap bridge mints, formats full multi-currency deposit balances, and avoids double-counting Arc bridge USDC', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const wallet = await seedCustomerWallet(store);

    await store.updateCustomerWalletHoldings(wallet.customerId, [
      {
        currencyCode: 'EUR',
        tokenSymbol: 'EURC',
        network: 'arc-testnet',
        decimals: 6,
        rawAmount: '5060122',
        displayAmount: '5.06',
        usdEquivalentCents: 500,
        synthetic: false,
      },
    ]);

    const bridgeTxHash = '0xab6ae114dd637be30151b301ab27f3f9c0122e86ddbd8bc41bfd5923242ebd8e';
    await store.saveFxConversion({
      conversionId: 'conv_bridge_1',
      idempotencyKey: 'conv_wint_fx_1',
      payload: {
        conversionId: 'conv_bridge_1',
        status: 'completed',
        arcWalletAddress: wallet.arcAddress,
        bridgeAmountUsdc: '5.00',
        destinationMintTxHash: bridgeTxHash,
      },
      createdAt: FIXED_NOW().toISOString(),
      updatedAt: FIXED_NOW().toISOString(),
    });

    const sent: Array<{ to: string; body: string }> = [];
    const bridgeResult = await processInboundDepositNotification({
      store,
      wallet: (await store.getCustomerWallet(wallet.customerId))!,
      network: 'arc-testnet',
      asset: 'USDC',
      amountMinor: '5000000',
      amountDisplayCents: 500,
      currency: 'USD',
      txHash: bridgeTxHash,
      logIndex: 2,
      senderAddress: null,
      source: 'goldsky_webhook',
      adapterConfig: {
        whatsappAccessToken: 'tok_test',
        whatsappPhoneNumberId: 'phone_test',
      },
      sendWhatsAppReceiptImpl: async (input) => {
        sent.push({ to: input.to, body: input.body });
        return { ok: true, status: 200, messageId: 'wamid.should.not.send', responseBody: {} };
      },
      now: FIXED_NOW,
    });
    expect(bridgeResult.ignored).toBe(true);
    expect(bridgeResult.notified).toBe(false);
    expect(bridgeResult.reason).toBe('internal_fx_bridge_mint');
    expect(sent).toHaveLength(0);
    expect(await store.listInboundDeposits(wallet.customerId)).toHaveLength(0);

    const externalResult = await processInboundDepositNotification({
      store,
      wallet: (await store.getCustomerWallet(wallet.customerId))!,
      network: 'stellar-testnet',
      asset: 'USDC',
      amountMinor: '100000000',
      amountDisplayCents: 1000,
      currency: 'USD',
      txHash: 'stellar-ext-multi-1',
      logIndex: 0,
      senderAddress: 'GAYF33NNNMI2Z6VNRFXQ64D4E4SF77PM46NW3ZUZEEU5X7FCHAZCMHKU',
      source: 'goldsky_webhook',
      adapterConfig: {
        whatsappAccessToken: 'tok_test',
        whatsappPhoneNumberId: 'phone_test',
      },
      walletPortfolioProvider: async () => ({
        totalDisplayUsdCents: 2000,
        balances: [
          { currency: 'USD', formattedAmount: '$15.00' },
          { currency: 'EUR', formattedAmount: '€5.06' },
        ],
      }),
      sendWhatsAppReceiptImpl: async (input) => {
        sent.push({ to: input.to, body: input.body });
        return { ok: true, status: 200, messageId: 'wamid.multi.1', responseBody: {} };
      },
      now: FIXED_NOW,
    });
    expect(externalResult.notified).toBe(true);
    expect(sent[0]?.body).toContain('Nuevo saldo: *$15.00 USD · €5.06 EUR*');
    expect(sent[0]?.body).not.toContain('*Nuevo saldo:*');
    expect(sent[0]?.body).not.toContain('**');

    const stellarStub = {
      async getBalances() {
        return [
          {
            asset: 'USDC',
            decimals: 7,
            rawAmount: '150000000',
            displayAmountCents: 1500,
          },
        ];
      },
    } as unknown as Parameters<typeof createPasilloWalletPortfolioProvider>[0]['stellarAdapter'];

    const arcUsdcHex = `0x${5_000_000n.toString(16).padStart(64, '0')}`;
    const zeroHex = `0x${'0'.repeat(64)}`;
    const portfolioProvider = createPasilloWalletPortfolioProvider({
      store,
      stellarAdapter: stellarStub,
      arcRpcUrl: 'https://rpc.testnet.arc.io',
      fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          method?: string;
          params?: Array<{ to?: string }>;
        };
        if (body.method === 'eth_chainId')
          return Response.json({ jsonrpc: '2.0', id: 1, result: '0x4cef52' });
        const target = body.params?.[0]?.to?.toLowerCase() ?? '';
        const isUsdc = target === '0x3600000000000000000000000000000000000000';
        return new Response(
          JSON.stringify({ jsonrpc: '2.0', id: 1, result: isUsdc ? arcUsdcHex : zeroHex }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }) as typeof fetch,
      now: FIXED_NOW,
    });

    const summary = await portfolioProvider({
      workspaceId: wallet.workspaceId,
      actorId: wallet.customerId,
      customerId: wallet.customerId,
    });
    expect(summary?.totalDisplayUsdCents).toBe(1500);
    expect(summary?.balances).toEqual([{ currency: 'USD', formattedAmount: '$15.00' }]);
    const wrongWorkspace = await portfolioProvider({
      workspaceId: 'unrelated',
      actorId: wallet.customerId,
    });
    expect(wrongWorkspace).toBeNull();
  });

  test('renders multi-locale deposit notifications (pt, ar with BiDi LRI/PDI), honors persisted wallet.locale, rejects unknown locale codes, and keeps unverified savings out of totals', async () => {
    const ptMsg = formatInboundDepositWhatsAppMessage({
      network: 'stellar-testnet',
      asset: 'USDC',
      amountDisplayCents: 2000,
      currency: 'USD',
      txHash: 'pttx1234',
      senderAddress: STELLAR_SENDER_ADDRESS,
      newBalanceText: '$20.00 USD',
      locale: 'pt',
    });
    expect(ptMsg).toContain('*Você acabou de receber dinheiro no Pasillo!* 🎉');
    expect(ptMsg).toContain('*+$20.00 USD*');
    expect(ptMsg).toContain('Novo saldo: *$20.00 USD*');
    expect(ptMsg).not.toMatch(/Stellar|pttx1234|https:/i);
    expect(ptMsg).not.toContain('*Novo saldo:*');
    expect(ptMsg).not.toContain('**');

    const arMsg = formatInboundDepositWhatsAppMessage({
      network: 'stellar-testnet',
      asset: 'USDC',
      amountDisplayCents: 3000,
      currency: 'USD',
      txHash: 'artx1234',
      senderAddress: STELLAR_SENDER_ADDRESS,
      newBalanceText: '$30.00 USD',
      locale: 'ar',
    });
    expect(arMsg).toContain('*لقد استلمت أموالًا عبر Pasillo!* 🎉');
    expect(arMsg).toContain('*\u2066+$30.00 USD\u2069*');
    expect(arMsg).toContain('*\u2066$30.00 USD\u2069*');
    expect(arMsg).not.toMatch(/Stellar|GAAH4O|artx1234|https:/i);
    expect(arMsg).not.toContain('**');

    const store = createMemoryHarnessStore();
    const wallet = await seedCustomerWallet(store);
    await store.updateCustomerWalletLocale(wallet.customerId, 'ar-SA');

    const sent: SendWhatsAppTextReceiptInput[] = [];
    const app = createApiApp({
      store,
      hmacSecret: TEST_HMAC_SECRET,
      stellarAdapter: createTestStellarAdapter(),
      now: FIXED_NOW,
      sendWhatsAppReceiptImpl: async (input) => {
        sent.push(input);
        return {
          ok: true,
          status: 200,
          messageId: `wamid.i18n.${sent.length}`,
          responseBody: { messages: [{ id: `wamid.i18n.${sent.length}` }] },
        };
      },
    });

    const goldskyBody = JSON.stringify([
      {
        eventId: '6440999-ar001-op-0-event-1',
        network: 'stellar-testnet',
        asset: 'USDC',
        recipientAddress: STELLAR_CUSTOMER_ADDRESS,
        senderAddress: STELLAR_SENDER_ADDRESS,
        amountMinor: '150000000',
        txHash: 'gsarlocale01',
      },
    ]);
    const goldskyRes = await app.request(
      '/v1/webhooks/goldsky',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goldsky-secret': TEST_STELLAR_WEBHOOK_SECRET,
        },
        body: goldskyBody,
      },
      { ...DETERMINISTIC_ENV, STELLAR_WEBHOOK_SECRET: TEST_STELLAR_WEBHOOK_SECRET }
    );
    expect(goldskyRes.status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toContain('*لقد استلمت أموالًا عبر Pasillo!* 🎉');

    const badLocaleBody = JSON.stringify({
      customerId: wallet.customerId,
      network: 'stellar-testnet',
      asset: 'USDC',
      amountCents: 1000,
      txHash: 'bad-locale-tx',
      locale: 'zz-INVALID',
    });
    const badLocaleSig = await signDelivery(badLocaleBody);
    const badLocaleRes = await app.request(
      '/v1/webhooks/deposits',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'X-Bufi-Harness-Signature': badLocaleSig.header,
        },
        body: badLocaleBody,
      },
      DETERMINISTIC_ENV
    );
    expect(badLocaleRes.status).toBe(400);

    const validPtBody = JSON.stringify({
      customerId: wallet.customerId,
      network: 'stellar-testnet',
      asset: 'USDC',
      amountCents: 1000,
      txHash: 'valid-pt-tx',
      locale: 'pt-BR',
    });
    await receiveCredit(store, validPtBody);
    const validPtSig = await signDelivery(validPtBody);
    const validPtRes = await app.request(
      '/v1/webhooks/deposits',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'X-Bufi-Harness-Signature': validPtSig.header,
        },
        body: validPtBody,
      },
      DETERMINISTIC_ENV
    );
    expect(validPtRes.status).toBe(200);
    expect(sent[1]?.body).toContain('*Você acabou de receber dinheiro no Pasillo!* 🎉');

    await store.upsertYieldPosition({
      customerId: wallet.customerId,
      protocol: 'defindex',
      vaultAddress: 'CBMVK2JK6NTOT2O4HNQAIQFJY232BHKGLIMXDVQVHIIZKDACXDFZDWHN',
      assetCode: 'USDC',
      principalUnits: '1000000000',
      sharesUnits: '1000000000',
      usdEquivalentCents: 10_000,
      apyBps: 480,
    });

    const provider = createPasilloWalletPortfolioProvider({
      store,
      stellarAdapter: createTestStellarAdapter(),
      liveRpc: true,
      fetchImpl: Object.assign(
        async (_: RequestInfo | URL, init?: RequestInit) =>
          Response.json({
            jsonrpc: '2.0',
            id: 1,
            result:
              JSON.parse(String(init?.body)).method === 'eth_chainId'
                ? '0x4cef52'
                : '0x' + '0'.repeat(64),
          }),
        { preconnect: () => {} }
      ),
      now: FIXED_NOW,
    });
    const withSavings = await provider({
      workspaceId: wallet.workspaceId,
      actorId: wallet.customerId,
      customerId: wallet.customerId,
    });
    expect(withSavings?.totalDisplayUsdCents).toBeNull();
    expect(withSavings?.liquid?.savings).toEqual({ vaults: [], unavailableSavings: ['DeFindex'] });
    expect(withSavings?.balances).not.toContainEqual({
      currency: 'USD (Savings)',
      formattedAmount: '$100.00',
    });
  });

  test('INV-30: acquires atomic notification lease across concurrent deposit events, reserves an ambiguous handoff, and scopes FX bridge suppression per customer', async () => {
    const store = createMemoryHarnessStore();
    const wallet = await seedCustomerWallet(store);
    const otherWallet = await seedCustomerWallet(store, {
      customerId: 'cust_other_2',
      whatsappUserId: '593990009999',
      stellarAddress: 'GAAH4OT36RRCCAGKARGPN2HLHT2NOBVFHO4GUHA6CF7UKQ4MMV24WQ4N',
      arcAddress: '0x2222333344445555666677778888999900001111',
    });

    const sent: SendWhatsAppTextReceiptInput[] = [];
    let releaseFirstSend!: () => void;
    const firstSendGate = new Promise<void>((resolve) => {
      releaseFirstSend = resolve;
    });

    const concurrentDeposit = {
      store,
      wallet,
      network: 'stellar-testnet' as const,
      asset: 'USDC',
      amountMinor: '250000000',
      amountDisplayCents: 2500,
      currency: 'USD',
      txHash: 'tx-inv30-concurrent-race',
      logIndex: 0,
      senderAddress: STELLAR_SENDER_ADDRESS,
      source: 'goldsky_webhook' as const,
      adapterConfig: { whatsappAccessToken: 'tok', whatsappPhoneNumberId: 'phone' },
      now: FIXED_NOW,
      sendWhatsAppReceiptImpl: async (input: SendWhatsAppTextReceiptInput) => {
        sent.push(input);
        await firstSendGate;
        return {
          ok: true as const,
          status: 200,
          messageId: `wamid.inv30.${sent.length}`,
          responseBody: { messages: [{ id: `wamid.inv30.${sent.length}` }] },
        };
      },
    };

    const p1 = processInboundDepositNotification(concurrentDeposit);
    const p2 = processInboundDepositNotification(concurrentDeposit);
    releaseFirstSend();
    const [r1, r2] = await Promise.all([p1, p2]);

    expect(sent).toHaveLength(1);
    const notifiedResults = [r1, r2].filter((r) => r.notified);
    const duplicateResults = [r1, r2].filter((r) => !r.notified && r.duplicate);
    expect(notifiedResults).toHaveLength(1);
    expect(duplicateResults).toHaveLength(1);

    let handoffs = 0;
    const throwingInput = {
      ...concurrentDeposit,
      txHash: 'tx-inv30-throw-recovery',
      sendWhatsAppReceiptImpl: async () => {
        handoffs++;
        throw new Error('Connection interrupted after dispatch');
      },
    };
    const uncertain = await processInboundDepositNotification(throwingInput);
    expect(uncertain).toMatchObject({ notified: false, reason: 'delivery_unconfirmed' });
    expect(await processInboundDepositNotification(throwingInput)).toMatchObject({
      duplicate: true,
      notified: false,
    });
    expect(handoffs).toBe(1);

    const ownBridgeTx = '0xinv30ownbridgetx0000000000000000000000000000000000000000000001';
    await store.saveFxConversion({
      conversionId: 'conv_inv30_owner',
      idempotencyKey: 'idem_inv30_owner',
      payload: {
        customerId: wallet.customerId,
        arcWalletAddress: wallet.arcAddress,
        status: 'completed',
        bridgeAmountUsdc: '15.00',
        destinationMintTxHash: ownBridgeTx,
      },
      createdAt: FIXED_NOW().toISOString(),
      updatedAt: FIXED_NOW().toISOString(),
    });

    await Promise.all(
      Array.from({ length: 60 }, (_, i) => {
        const ts = new Date(FIXED_NOW().getTime() + (i + 1) * 1000).toISOString();
        return store.saveFxConversion({
          conversionId: `conv_inv30_noise_${i}`,
          idempotencyKey: `idem_inv30_noise_${i}`,
          payload: {
            customerId: otherWallet.customerId,
            arcWalletAddress: otherWallet.arcAddress,
            status: 'completed',
            bridgeAmountUsdc: '15.00',
            destinationMintTxHash: `0xnoise${String(i).padStart(58, '0')}`,
          },
          createdAt: ts,
          updatedAt: ts,
        });
      })
    );

    const ownSuppressed = await processInboundDepositNotification({
      store,
      wallet,
      network: 'arc-testnet',
      asset: 'USDC',
      amountMinor: '15000000',
      amountDisplayCents: 1500,
      currency: 'USD',
      txHash: ownBridgeTx,
      logIndex: 0,
      senderAddress: null,
      source: 'goldsky_webhook',
      adapterConfig: {},
      sendWhatsAppReceiptImpl: async () => {
        throw new Error('Own bridge mint must be suppressed even past 50 other conversions');
      },
      now: FIXED_NOW,
    });
    expect(ownSuppressed.ignored).toBe(true);
    expect(ownSuppressed.reason).toBe('internal_fx_bridge_mint');

    const otherNotSuppressed = await processInboundDepositNotification({
      store,
      wallet: otherWallet,
      network: 'arc-testnet',
      asset: 'USDC',
      amountMinor: '15000000',
      amountDisplayCents: 1500,
      currency: 'USD',
      txHash: ownBridgeTx,
      logIndex: 1,
      senderAddress: ARC_SENDER_ADDRESS,
      source: 'goldsky_webhook',
      adapterConfig: {},
      sendWhatsAppReceiptImpl: async () => ({
        ok: true,
        status: 200,
        messageId: 'wamid.other.ok',
        responseBody: { messages: [{ id: 'wamid.other.ok' }] },
      }),
      now: FIXED_NOW,
    });
    expect(otherNotSuppressed.notified).toBe(true);
  });
});

test.each(['withdrawn', 'unknown_ack', 'closed_window'] as const)(
  'deposit receipt respects %s after the account balance returns',
  async (mode) => {
    const store = createSqliteHarnessStore();
    const wallet = await seedCustomerWallet(store);
    const secret = crypto.randomUUID();
    const origin = '10303';
    const to = wallet.whatsappUserId!;
    let callbackData: string | undefined;
    let now = FIXED_NOW();
    let sends = 0;
    const input = {
      store,
      wallet,
      network: 'stellar-testnet' as const,
      asset: 'USDC',
      amountMinor: '250000000',
      amountDisplayCents: 2500,
      currency: 'USD',
      txHash: 'b1'.repeat(32),
      source: 'stellar_webhook' as const,
      logIndex: 0,
      callbackSecret: secret,
      adapterConfig: { whatsappAccessToken: 'test', whatsappPhoneNumberId: origin },
      now: () => now,
      walletPortfolioProvider: async () => {
        if (mode === 'withdrawn') {
          const identity = await store.getActiveChannelIdentity('whatsapp', to);
          await store.updateWhatsAppNotices({
            id: identity!.id,
            userId: wallet.customerId,
            workspaceId: wallet.workspaceId,
            source: 'whatsapp',
            action: 'stop',
            at: now.toISOString(),
          });
        }
        if (mode === 'closed_window') now = new Date(now.getTime() + 24 * 3600_000);
        return null;
      },
      sendWhatsAppReceiptImpl: async (data: SendWhatsAppTextReceiptInput) => {
        sends++;
        callbackData = data.callbackData;
        return { ok: true as const, status: 200, responseBody: {} };
      },
    };
    const result = await processInboundDepositNotification(input);
    expect(result.notified).toBe(false);
    if (mode === 'unknown_ack') {
      expect(result.reason).toBe('delivery_unconfirmed');
      expect(callbackData).toMatch(/^pasillo:v1:/);
      expect(await processInboundDepositNotification(input)).toMatchObject({
        duplicate: true,
        notified: false,
      });
      expect(sends).toBe(1);
      await applyReceiptStatus(store, secret, origin, {
        id: 'wamid.delayed',
        receivingPhoneNumberId: origin,
        recipientId: to,
        status: 'delivered',
        callbackData,
        timestamp: String(FIXED_NOW_SECONDS),
      });
      expect((await processInboundDepositNotification(input)).deposit).toMatchObject({
        whatsappStatus: 'delivered',
        whatsappMessageId: 'wamid.delayed',
      });
      expect(sends).toBe(1);
    } else {
      if (mode === 'withdrawn') expect(result.reason).toBe('receipts_off');
      if (mode === 'closed_window')
        expect(result.delivery).toMatchObject({ error: 'WHATSAPP_TEMPLATE_UNAVAILABLE' });
      expect(sends).toBe(0);
    }
  }
);
test('the person who is paid hears about it unless they turned receipts off, and templates need consent', async () => {
  const hoursAgo = (hours: number) => new Date(FIXED_NOW().getTime() - hours * 3_600_000);
  const cases: Array<{
    name: string;
    wroteHoursAgo?: number;
    choice?: 'enable' | 'disable' | 'stop';
    paidHoursAgo?: number;
    metaClosed?: boolean;
    sent: string[];
  }> = [
    { name: 'never chose, open chat', wroteHoursAgo: 1, sent: ['text'] },
    { name: 'never chose, closed chat', wroteHoursAgo: 25, sent: [] },
    { name: 'never chose, never wrote', sent: [] },
    {
      name: 'never chose, Meta closed the chat',
      wroteHoursAgo: 1,
      metaClosed: true,
      sent: ['text'],
    },
    { name: 'never chose, old payment', wroteHoursAgo: 1, paidHoursAgo: 30, sent: [] },
    { name: 'turned off, open chat', wroteHoursAgo: 1, choice: 'disable', sent: [] },
    { name: 'typed STOP, open chat', wroteHoursAgo: 1, choice: 'stop', sent: [] },
    { name: 'turned on, open chat', wroteHoursAgo: 1, choice: 'enable', sent: ['text'] },
    { name: 'turned on, closed chat', wroteHoursAgo: 25, choice: 'enable', sent: ['template'] },
    {
      name: 'turned on, Meta closed the chat',
      wroteHoursAgo: 1,
      choice: 'enable',
      metaClosed: true,
      sent: ['text', 'template'],
    },
  ];
  for (const { name, wroteHoursAgo, choice, paidHoursAgo, metaClosed, sent } of cases) {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const wallet = await store.upsertCustomerWallet({
      customerId: 'cust_paid',
      workspaceId: DEMO_WORKSPACE_ID,
      whatsappUserId: '593991234567',
      displayName: 'Maya',
      stellarNetwork: 'stellar-testnet',
      stellarAddress: STELLAR_CUSTOMER_ADDRESS,
      stellarDeployed: true,
      arcNetwork: 'arc-testnet',
      arcAddress: ARC_CUSTOMER_ADDRESS,
      arcDeployed: true,
      passkeyCredentialId: 'cred_paid',
      passkeyPublicKeySpki: 'spki_paid',
      passkeyRpId: 'pasillo.example',
      passkeyCounter: 1,
      holdings: [],
    });
    const identity = await store.linkChannelIdentity({
      channel: 'whatsapp',
      externalUserId: wallet.whatsappUserId!,
      workspaceId: wallet.workspaceId,
      userId: wallet.customerId,
      setActive: true,
    });
    const notice = { id: identity.id, workspaceId: wallet.workspaceId, userId: wallet.customerId };
    if (choice)
      await store.updateWhatsAppNotices({
        ...notice,
        action: choice,
        source: 'whatsapp',
        at: hoursAgo(48).toISOString(),
      });
    if (wroteHoursAgo)
      await store.updateWhatsAppNotices({
        ...notice,
        action: 'inbound',
        source: 'whatsapp',
        at: hoursAgo(wroteHoursAgo).toISOString(),
      });
    const kinds: string[] = [];
    const input = {
      store,
      wallet,
      network: 'stellar-testnet' as const,
      asset: 'USDC',
      amountMinor: '250000000',
      amountDisplayCents: 2_500,
      currency: 'USD',
      txHash: 'b7'.repeat(32),
      source: 'stellar_webhook' as const,
      activityTemplate: 'account_activity',
      adapterConfig: { whatsappAccessToken: 'test', whatsappPhoneNumberId: '10303' },
      fetchImpl: (async (_url: RequestInfo | URL, init?: RequestInit) => {
        const { type } = JSON.parse(String(init?.body)) as { type: string };
        kinds.push(type);
        return metaClosed && type === 'text'
          ? Response.json({ error: { code: 131047 } }, { status: 400 })
          : Response.json({ messages: [{ id: 'wamid.paid' }] });
      }) as typeof fetch,
    };
    if (paidHoursAgo) {
      await processInboundDepositNotification({
        ...input,
        adapterConfig: {},
        wallet: { ...wallet, whatsappUserId: null },
        now: () => hoursAgo(paidHoursAgo),
      });
    }
    const result = await processInboundDepositNotification({ ...input, now: FIXED_NOW });
    expect(kinds, name).toEqual(sent);
    expect(result.notified, name).toBe(sent.length > 0 && !(metaClosed && !choice));
  }
});
test('an oversized legacy receipt reference cannot break payment completion', async () => {
  for (const id of ['a'.repeat(160), '🚲'.repeat(68)]) {
    expect(
      await receiptCallback('test', 'provider', '12345', {
        kind: 'settlement',
        id,
        attempt: crypto.randomUUID(),
      })
    ).toBeUndefined();
  }
});
