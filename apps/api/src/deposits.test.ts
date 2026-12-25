import { describe, expect, test } from 'bun:test';
import { Address, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import {
  createMemoryHarnessStore,
  DEMO_WORKSPACE_ID,
  type HarnessStore,
} from '@stellar-whatsapp/db';
import { HARNESS_SIGNATURE_HEADER, signHmacPayload } from '@stellar-whatsapp/harness';
import { EVM_PINNED_CONTRACTS } from '@stellar-whatsapp/wallet-evm';
import {
  createStellarWalletAdapter,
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
  parseAlchemyAddressActivityPayload,
  parseEventLogIndexFromId,
  parseGoldskyDepositWebhookPayload,
  processInboundDepositNotification,
  signAlchemyWebhookPayload,
} from './deposits';
import { createPasilloWalletPortfolioProvider } from './pasillo-wiring';

const TEST_HMAC_SECRET = 'test-deposit-hmac-secret-0123456789';
const TEST_ALCHEMY_SIGNING_KEY = 'whsec_alchemy_signing_key_test_1234';
const TEST_STELLAR_WEBHOOK_SECRET = 'WhSec_StellarGoldsky_MixedCase_9876';
const STELLAR_CUSTOMER_ADDRESS = 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S';
const STELLAR_SENDER_ADDRESS = 'GAAH4OT36RRCCAGKARGPN2HLHT2NOBVFHO4GUHA6CF7UKQ4MMV24WQ4N';
const ARC_CUSTOMER_ADDRESS = '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01';
const ARC_SECOND_ADDRESS = '0x111122223333444455556666777788889999aAaA';
const ARC_SENDER_ADDRESS = '0x9999888877776666555544443333222211110000';
const ARC_UNKNOWN_ADDRESS = '0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef';
const FIXED_NOW = () => new Date('2026-12-25T20:00:00.000Z');
const FIXED_NOW_SECONDS = Math.floor(FIXED_NOW().getTime() / 1000);
const DETERMINISTIC_ENV: ApiWorkerEnv = { STELLAR_LIVE_RPC: 'false' };

function createDeterministicStellarAdapter() {
  return createStellarWalletAdapter({ mode: 'deterministic', now: FIXED_NOW });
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
  return store.upsertCustomerWallet({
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
}

describe('deposit helpers and formatting', () => {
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
    expect(esMsg).toContain('*Nuevo saldo:* $20.00 USD');
    expect(esMsg).toContain('*Red:* Stellar Testnet');
    expect(esMsg).toContain('*Origen:* GAAH4O...WQ4N');
    expect(esMsg).toContain('*Comprobante:* https://stellar.expert/explorer/testnet/tx/abcd1234');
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
    expect(enMsg).toContain('*New balance:* €50.00 EUR');
    expect(enMsg).toContain('*Network:* Arc Testnet');
    expect(enMsg).toContain('*From:* 0x9999...0000');
    expect(enMsg).toContain('*Receipt:* https://testnet.arcscan.app/tx/0x998877');
    expect(enMsg).not.toContain('**');
  });

  test('parses Arc native external USDC transfers by scaling 18-decimal gas units to 6-decimal minor units', () => {
    const parsed = parseAlchemyAddressActivityPayload({
      type: 'ADDRESS_ACTIVITY',
      event: {
        network: 'ARC_TESTNET',
        activity: [
          {
            fromAddress: ARC_SENDER_ADDRESS,
            toAddress: ARC_CUSTOMER_ADDRESS,
            hash: '0xAAAABBBB',
            asset: 'USDC',
            category: 'external',
            value: 25,
            rawContract: {
              rawValue: '0x15af1d78b58c40000',
              decimals: 18,
            },
          },
          {
            fromAddress: ARC_CUSTOMER_ADDRESS,
            toAddress: ARC_CUSTOMER_ADDRESS.toLowerCase(),
            hash: '0xSELF0001',
            asset: 'USDC',
            category: 'external',
            value: 10,
          },
          {
            fromAddress: '0x0000000000000000000000000000000000000000',
            toAddress: ARC_CUSTOMER_ADDRESS,
            hash: '0xMINT0001',
            category: 'external',
            value: 12.5,
          },
        ],
      },
    });

    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toEqual({
      network: 'arc-testnet',
      asset: 'USDC',
      currency: 'USD',
      amountMinor: '25000000',
      amountDisplayCents: 2500,
      txHash: '0xaaaabbbb',
      logIndex: 0,
      senderAddress: ARC_SENDER_ADDRESS.toLowerCase(),
      recipientAddress: ARC_CUSTOMER_ADDRESS.toLowerCase(),
      source: 'alchemy_webhook',
    });
    expect(parsed[1]).toEqual({
      network: 'arc-testnet',
      asset: 'USDC',
      currency: 'USD',
      amountMinor: '12500000',
      amountDisplayCents: 1250,
      txHash: '0xmint0001',
      logIndex: 0,
      senderAddress: null,
      recipientAddress: ARC_CUSTOMER_ADDRESS.toLowerCase(),
      source: 'alchemy_webhook',
    });
  });

  test('extracts event log indices from Goldsky Stellar, Soroban, and Goldsky Arc event IDs', () => {
    expect(parseEventLogIndexFromId('6199694-abcdef0123456789-op-0-event-3')).toBe(3);
    expect(parseEventLogIndexFromId('0027660456969641985-0000000001')).toBe(1);
    expect(parseEventLogIndexFromId('log_0xdeadbeef1234_7')).toBe(7);
    expect(parseEventLogIndexFromId('no-trailing-digits-here')).toBe(0);
    expect(parseEventLogIndexFromId(undefined)).toBe(0);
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
        source: 'webhook',
      },
    ]);
  });
});

describe('event-driven deposit webhook and reconcile endpoints', () => {
  test('POST /v1/webhooks/alchemy verifies signature, notifies USDC & EURC once, ignores removed/unknown, and suppresses duplicates', async () => {
    const store = createMemoryHarnessStore();
    await seedCustomerWallet(store);
    const sentMessages: SendWhatsAppTextReceiptInput[] = [];

    const app = createApiApp({
      store,
      hmacSecret: TEST_HMAC_SECRET,
      stellarAdapter: createDeterministicStellarAdapter(),
      now: FIXED_NOW,
      sendWhatsAppReceiptImpl: async (input) => {
        sentMessages.push(input);
        return {
          ok: true,
          status: 200,
          messageId: `wamid.alc.${sentMessages.length}`,
          responseBody: { messages: [{ id: `wamid.alc.${sentMessages.length}` }] },
        };
      },
    });

    const env: ApiWorkerEnv = {
      ...DETERMINISTIC_ENV,
      ALCHEMY_WEBHOOK_SIGNING_KEY: TEST_ALCHEMY_SIGNING_KEY,
    };

    const arcNet = EVM_PINNED_CONTRACTS.networks['arc-testnet'];
    const payload = {
      webhookId: 'wh_arc_test',
      id: 'whevt_1',
      type: 'ADDRESS_ACTIVITY',
      event: {
        network: 'ARC_TESTNET',
        activity: [
          {
            fromAddress: ARC_SENDER_ADDRESS,
            toAddress: ARC_CUSTOMER_ADDRESS,
            hash: '0x1111aaaa',
            asset: 'USDC',
            category: 'token',
            rawContract: {
              address: arcNet.usdcAddress,
              rawValue: '0x1312d00',
              decimals: 6,
            },
            log: { logIndex: '0x2', removed: false },
          },
          {
            fromAddress: ARC_SENDER_ADDRESS,
            toAddress: ARC_CUSTOMER_ADDRESS.toLowerCase(),
            hash: '0x2222bbbb',
            asset: 'EURC',
            category: 'token',
            rawContract: {
              address: arcNet.eurcAddress,
              rawValue: '0x2faf080',
              decimals: 6,
            },
            log: { logIndex: '0x5', removed: false },
          },
          {
            fromAddress: ARC_SENDER_ADDRESS,
            toAddress: ARC_CUSTOMER_ADDRESS,
            hash: '0x3333cccc',
            asset: 'USDC',
            category: 'token',
            rawContract: {
              address: arcNet.usdcAddress,
              rawValue: '0x989680',
              decimals: 6,
            },
            log: { logIndex: '0x1', removed: true },
          },
          {
            fromAddress: ARC_SENDER_ADDRESS,
            toAddress: ARC_UNKNOWN_ADDRESS,
            hash: '0x4444dddd',
            asset: 'USDC',
            category: 'token',
            rawContract: {
              address: arcNet.usdcAddress,
              rawValue: '0x989680',
              decimals: 6,
            },
            log: { logIndex: '0x3', removed: false },
          },
        ],
      },
    };
    const rawBody = JSON.stringify(payload);

    const missingSigRes = await app.request(
      '/v1/webhooks/alchemy',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: rawBody,
      },
      env
    );
    expect(missingSigRes.status).toBe(401);

    const badSigRes = await app.request(
      '/v1/webhooks/alchemy',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-alchemy-signature': '0'.repeat(64),
        },
        body: rawBody,
      },
      env
    );
    expect(badSigRes.status).toBe(401);

    const validSig = await signAlchemyWebhookPayload(rawBody, TEST_ALCHEMY_SIGNING_KEY);
    const firstRes = await app.request(
      '/v1/webhooks/alchemy',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-alchemy-signature': validSig,
        },
        body: rawBody,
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
    };
    expect(firstBody.ok).toBe(true);
    expect(firstBody.processed).toBe(2);
    expect(firstBody.notified).toBe(2);
    expect(firstBody.duplicates).toBe(0);
    expect(firstBody.ignored).toBe(1);
    expect(firstBody.failed).toBe(0);
    expect(sentMessages).toHaveLength(2);
    expect(sentMessages[0]?.to).toBe('593991234567');
    expect(sentMessages[0]?.body).toContain('*+$20.00 USD*');
    expect(sentMessages[0]?.body).toContain('https://testnet.arcscan.app/tx/0x1111aaaa');
    expect(sentMessages[1]?.body).toContain('*+€50.00 EUR*');
    expect(sentMessages[1]?.body).toContain('https://testnet.arcscan.app/tx/0x2222bbbb');

    const replayRes = await app.request(
      '/v1/webhooks/alchemy',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-alchemy-signature': validSig,
        },
        body: rawBody,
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

    const nonActivityBody = JSON.stringify({
      type: 'MINED_TRANSACTION',
      event: { network: 'ARC_TESTNET' },
    });
    const nonActivitySig = await signAlchemyWebhookPayload(
      nonActivityBody,
      TEST_ALCHEMY_SIGNING_KEY
    );
    const nonActivityRes = await app.request(
      '/v1/webhooks/alchemy',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-alchemy-signature': nonActivitySig,
        },
        body: nonActivityBody,
      },
      env
    );
    expect(nonActivityRes.status).toBe(200);
    const nonActivityJson = (await nonActivityRes.json()) as {
      ok: boolean;
      processed: number;
      notified: number;
    };
    expect(nonActivityJson.ok).toBe(true);
    expect(nonActivityJson.processed).toBe(0);
    expect(nonActivityJson.notified).toBe(0);
  });

  test('POST /v1/webhooks/stellar-events authenticates via webhook secret or HMAC, decodes Soroban XDR transfer & mint with zero RPC calls plus pre-decoded JSON, and suppresses duplicates', async () => {
    const store = createMemoryHarnessStore();
    await seedCustomerWallet(store);
    const sentMessages: SendWhatsAppTextReceiptInput[] = [];

    const app = createApiApp({
      store,
      hmacSecret: TEST_HMAC_SECRET,
      stellarAdapter: createDeterministicStellarAdapter(),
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
    expect(sentMessages[0]?.body).toContain(
      'https://stellar.expert/explorer/testnet/tx/aa11bb22cc33'
    );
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
      stellarAdapter: createDeterministicStellarAdapter(),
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
    expect(firstBody.results.map((r) => [r.deposit.network, r.deposit.logIndex])).toEqual([
      ['stellar-testnet', 2],
      ['arc-testnet', 4],
    ]);
    expect(sentMessages).toHaveLength(2);
    expect(sentMessages[0]?.body).toContain('*+$25.00 USD*');
    expect(sentMessages[0]?.body).toContain(
      'https://stellar.expert/explorer/testnet/tx/gsstellar001122'
    );
    expect(sentMessages[1]?.body).toContain('*+€35.00 EUR*');
    expect(sentMessages[1]?.body).toContain('https://testnet.arcscan.app/tx/0xgsarc001122');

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
      ['stellar-testnet', 'turbosnake001', 5, 1200],
      ['arc-testnet', '0xturbosnake002', 6, 1850],
    ]);
    expect(sentMessages).toHaveLength(4);
    expect(sentMessages[2]?.body).toContain('*+$12.00 USD*');
    expect(sentMessages[3]?.body).toContain('*+$18.50 USD*');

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
      results: Array<{ deposit: { logIndex: number } }>;
    };
    expect(stellarEventsJson.ok).toBe(true);
    expect(stellarEventsJson.notified).toBe(1);
    expect(stellarEventsJson.results[0]?.deposit.logIndex).toBe(3);
  });

  test('createPasilloWalletPortfolioProvider forwards alchemyApiKey to single-call alchemy_getTokenBalances', async () => {
    const store = createMemoryHarnessStore();
    await seedCustomerWallet(store);
    const arcNet = EVM_PINNED_CONTRACTS.networks['arc-testnet'];
    const rpcCalls: Array<{ readonly url: string; readonly method?: string }> = [];

    const provider = createPasilloWalletPortfolioProvider({
      store,
      stellarAdapter: createDeterministicStellarAdapter(),
      liveRpc: true,
      arcRpcUrl: 'https://rpc.testnet.arc.io',
      alchemyApiKey: 'portfolio-alchemy-key',
      now: FIXED_NOW,
      fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const body = JSON.parse(String(init?.body ?? '{}')) as { method?: string };
        rpcCalls.push({ url, method: body.method });
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: {
              address: ARC_CUSTOMER_ADDRESS,
              tokenBalances: [
                {
                  contractAddress: arcNet.eurcAddress,
                  tokenBalance: `0x${30_000_000n.toString(16)}`,
                  error: null,
                },
              ],
            },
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
    expect(rpcCalls).toEqual([
      {
        url: 'https://arc-testnet.g.alchemy.com/v2/portfolio-alchemy-key',
        method: 'alchemy_getTokenBalances',
      },
    ]);
    expect(summary?.balances).toContainEqual({
      currency: 'EUR',
      formattedAmount: '€30.00',
    });
  });

  test('POST /v1/webhooks/deposits enforces HMAC, resolves wallets by customerId/whatsappUserId/address, formats ES & EN copy, and converges on retry after Meta failure', async () => {
    const store = createMemoryHarnessStore();
    await seedCustomerWallet(store);
    const sentMessages: SendWhatsAppTextReceiptInput[] = [];
    let shouldFailNextDelivery = false;

    const app = createApiApp({
      store,
      hmacSecret: TEST_HMAC_SECRET,
      stellarAdapter: createDeterministicStellarAdapter(),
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
    const missingWalletSig = await signHmacPayload(
      missingWalletBody,
      TEST_HMAC_SECRET,
      FIXED_NOW_SECONDS
    );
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
    const byCustomerSig = await signHmacPayload(
      byCustomerBody,
      TEST_HMAC_SECRET,
      FIXED_NOW_SECONDS
    );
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
    expect(sentMessages[0]?.body).toContain('*Nuevo saldo:*');

    const byWaBody = JSON.stringify({
      whatsappUserId: '593991234567',
      network: 'arc-testnet',
      asset: 'EURC',
      amountMinor: '50000000',
      txHash: '0xtx-by-wa',
      locale: 'en',
    });
    const byWaSig = await signHmacPayload(byWaBody, TEST_HMAC_SECRET, FIXED_NOW_SECONDS);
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
    const byArcAddrSig = await signHmacPayload(byArcAddrBody, TEST_HMAC_SECRET, FIXED_NOW_SECONDS);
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
    const retrySig = await signHmacPayload(retryBody, TEST_HMAC_SECRET, FIXED_NOW_SECONDS);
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

  test('POST /v1/deposits/reconcile enforces HMAC, scans Stellar and Arc on-demand, and deduplicates already-webhooked deposits', async () => {
    const store = createMemoryHarnessStore();
    await seedCustomerWallet(store);
    const sentMessages: SendWhatsAppTextReceiptInput[] = [];
    const testnet = STELLAR_PINNED_CONTRACTS.testnet;
    const arcNet = EVM_PINNED_CONTRACTS.networks['arc-testnet'];

    const app = createApiApp({
      store,
      hmacSecret: TEST_HMAC_SECRET,
      stellarAdapter: createDeterministicStellarAdapter(),
      now: FIXED_NOW,
      sendWhatsAppReceiptImpl: async (input) => {
        sentMessages.push(input);
        return {
          ok: true,
          status: 200,
          messageId: `wamid.rec.${sentMessages.length}`,
          responseBody: { messages: [{ id: `wamid.rec.${sentMessages.length}` }] },
        };
      },
      scanStellarDepositsImpl: async () => [
        {
          network: 'stellar-testnet',
          asset: 'USDC',
          decimals: 7,
          contractId: testnet.usdcSac,
          recipientAddress: STELLAR_CUSTOMER_ADDRESS,
          senderAddress: STELLAR_SENDER_ADDRESS,
          amountMinor: '200000000',
          txHash: 'already-webhooked-tx',
          logIndex: 0,
          ledger: 50_000,
          eventKind: 'transfer',
        },
        {
          network: 'stellar-testnet',
          asset: 'XLM',
          decimals: 7,
          contractId: testnet.xlmSac,
          recipientAddress: STELLAR_CUSTOMER_ADDRESS,
          senderAddress: STELLAR_SENDER_ADDRESS,
          amountMinor: '300000000',
          txHash: 'missed-stellar-tx',
          logIndex: 1,
          ledger: 50_005,
          eventKind: 'transfer',
        },
      ],
      scanArcDepositsImpl: async () => [
        {
          network: 'arc-testnet',
          asset: 'EURC',
          decimals: 6,
          tokenAddress: arcNet.eurcAddress,
          recipientAddress: ARC_CUSTOMER_ADDRESS.toLowerCase() as `0x${string}`,
          senderAddress: ARC_SENDER_ADDRESS.toLowerCase() as `0x${string}`,
          amountMinor: '40000000',
          txHash: '0xmissed_arc_tx',
          logIndex: 2,
          blockNumber: 12_000,
        },
      ],
    });

    const unauthRes = await app.request('/v1/deposits/reconcile', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(unauthRes.status).toBe(401);

    const webhookBody = JSON.stringify({
      customerId: 'cust_pasillo_1',
      network: 'stellar-testnet',
      asset: 'USDC',
      amountMinor: '200000000',
      txHash: 'already-webhooked-tx',
      logIndex: 0,
    });
    const webhookSig = await signHmacPayload(webhookBody, TEST_HMAC_SECRET, FIXED_NOW_SECONDS);
    const webhookRes = await app.request(
      '/v1/webhooks/deposits',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'X-Bufi-Harness-Signature': webhookSig.header,
        },
        body: webhookBody,
      },
      DETERMINISTIC_ENV
    );
    expect(webhookRes.status).toBe(200);
    expect(sentMessages).toHaveLength(1);

    const reconcileBody = JSON.stringify({ customerId: 'cust_pasillo_1' });
    const reconcileSig = await signHmacPayload(reconcileBody, TEST_HMAC_SECRET, FIXED_NOW_SECONDS);
    const reconcileRes = await app.request(
      '/v1/deposits/reconcile',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'X-Bufi-Harness-Signature': reconcileSig.header,
        },
        body: reconcileBody,
      },
      DETERMINISTIC_ENV
    );
    expect(reconcileRes.status).toBe(200);
    const summary = (await reconcileRes.json()) as {
      ok: boolean;
      checkedWallets: number;
      scannedEvents: number;
      notified: number;
      duplicates: number;
      failed: number;
      errors: unknown[];
    };
    expect(summary.ok).toBe(true);
    expect(summary.checkedWallets).toBe(1);
    expect(summary.scannedEvents).toBe(3);
    expect(summary.notified).toBe(2);
    expect(summary.duplicates).toBe(1);
    expect(summary.failed).toBe(0);
    expect(summary.errors).toEqual([]);
    expect(sentMessages).toHaveLength(3);
  });

  test('isolates per-network reconcile errors and delivers WhatsApp alerts even when portfolio RPC fails', async () => {
    const store = createMemoryHarnessStore();
    const wallet = await seedCustomerWallet(store);
    const sentMessages: SendWhatsAppTextReceiptInput[] = [];
    const testnet = STELLAR_PINNED_CONTRACTS.testnet;

    const directResult = await processInboundDepositNotification({
      store,
      wallet,
      network: 'stellar-testnet',
      asset: 'USDC',
      amountMinor: '200000000',
      amountDisplayCents: 2000,
      currency: 'USD',
      txHash: 'tx-rpc-portfolio-fails',
      source: 'stellar_webhook',
      adapterConfig: {},
      walletPortfolioProvider: async () => {
        throw new Error('Soroban RPC unavailable');
      },
      sendWhatsAppReceiptImpl: async (input) => {
        sentMessages.push(input);
        return {
          ok: true,
          status: 200,
          messageId: 'wamid.fallback.1',
          responseBody: { messages: [{ id: 'wamid.fallback.1' }] },
        };
      },
      now: FIXED_NOW,
    });
    expect(directResult.notified).toBe(true);
    expect(sentMessages[0]?.body).toContain('*+$20.00 USD*');
    expect(sentMessages[0]?.body).not.toContain('*Nuevo saldo:*');

    const app = createApiApp({
      store,
      hmacSecret: TEST_HMAC_SECRET,
      stellarAdapter: createDeterministicStellarAdapter(),
      now: FIXED_NOW,
      sendWhatsAppReceiptImpl: async (input) => {
        sentMessages.push(input);
        return {
          ok: true,
          status: 200,
          messageId: `wamid.iso.${sentMessages.length}`,
          responseBody: { messages: [{ id: `wamid.iso.${sentMessages.length}` }] },
        };
      },
      scanStellarDepositsImpl: async () => [
        {
          network: 'stellar-testnet',
          asset: 'USDC',
          decimals: 7,
          contractId: testnet.usdcSac,
          recipientAddress: STELLAR_CUSTOMER_ADDRESS,
          senderAddress: STELLAR_SENDER_ADDRESS,
          amountMinor: '100000000',
          txHash: 'stellar-survives-arc-error',
          logIndex: 0,
          ledger: 50_123,
          eventKind: 'transfer',
        },
      ],
      scanArcDepositsImpl: async () => {
        throw new Error('Arc RPC 503');
      },
    });

    const sig = await signHmacPayload('{}', TEST_HMAC_SECRET, FIXED_NOW_SECONDS);
    const res = await app.request(
      '/v1/deposits/reconcile',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'X-Bufi-Harness-Signature': sig.header,
        },
        body: '{}',
      },
      DETERMINISTIC_ENV
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      notified: number;
      errors: Array<{ network: string; error: string }>;
    };
    expect(body.ok).toBe(true);
    expect(body.notified).toBe(1);
    expect(body.errors).toEqual([{ network: 'arc-testnet', error: 'Arc RPC 503' }]);
  });

  test('POST /v1/webhooks/alchemy/sync enforces HMAC, returns 503 when unconfigured, and patches Alchemy webhook addresses', async () => {
    const store = createMemoryHarnessStore();
    await seedCustomerWallet(store, {
      customerId: 'cust_sync_1',
      whatsappUserId: '593991111111',
      arcAddress: ARC_CUSTOMER_ADDRESS,
    });
    await seedCustomerWallet(store, {
      customerId: 'cust_sync_2',
      whatsappUserId: '593992222222',
      stellarAddress: 'CDBYLFLUNPAYGE3AHZSMB4TFWECFCCHX6CJFMFO6HRPKK2W5PFU2LCKE',
      arcAddress: ARC_SECOND_ADDRESS,
    });

    const recordedCalls: Array<{
      readonly url: string;
      readonly method: string;
      readonly token: string | null;
      readonly body: unknown;
    }> = [];

    const app = createApiApp({
      store,
      hmacSecret: TEST_HMAC_SECRET,
      now: FIXED_NOW,
      fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const headers = new Headers(init?.headers);
        recordedCalls.push({
          url,
          method: init?.method ?? 'GET',
          token: headers.get('X-Alchemy-Token'),
          body: init?.body ? JSON.parse(String(init.body)) : null,
        });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as unknown as typeof fetch,
    });

    const unauthRes = await app.request('/v1/webhooks/alchemy/sync', {
      method: 'POST',
      body: '',
    });
    expect(unauthRes.status).toBe(401);

    const syncSig = await signHmacPayload('', TEST_HMAC_SECRET, FIXED_NOW_SECONDS);
    const unconfiguredRes = await app.request(
      '/v1/webhooks/alchemy/sync',
      {
        method: 'POST',
        headers: { 'X-Bufi-Harness-Signature': syncSig.header },
        body: '',
      },
      {}
    );
    expect(unconfiguredRes.status).toBe(503);

    const configuredRes = await app.request(
      '/v1/webhooks/alchemy/sync',
      {
        method: 'POST',
        headers: { 'X-Bufi-Harness-Signature': syncSig.header },
        body: '',
      },
      {
        ALCHEMY_AUTH_TOKEN: 'alchemy-token-xyz',
        ALCHEMY_ARC_WEBHOOK_ID: 'wh_arc_12345',
      }
    );
    expect(configuredRes.status).toBe(200);
    const syncedJson = (await configuredRes.json()) as {
      ok: boolean;
      syncedCount: number;
      addresses: string[];
    };
    expect(syncedJson.ok).toBe(true);
    expect(syncedJson.syncedCount).toBe(2);
    expect(syncedJson.addresses).toEqual([
      ARC_CUSTOMER_ADDRESS.toLowerCase(),
      ARC_SECOND_ADDRESS.toLowerCase(),
    ]);
    expect(recordedCalls).toHaveLength(1);
    expect(recordedCalls[0]).toEqual({
      url: 'https://dashboard.alchemy.com/api/update-webhook-addresses',
      method: 'PATCH',
      token: 'alchemy-token-xyz',
      body: {
        webhook_id: 'wh_arc_12345',
        addresses_to_add: [ARC_CUSTOMER_ADDRESS.toLowerCase(), ARC_SECOND_ADDRESS.toLowerCase()],
        addresses_to_remove: [],
      },
    });
  });

  test('GET /v1/deposits lists persisted deposits by customerId, whatsappUserId, and address', async () => {
    const store = createMemoryHarnessStore();
    await seedCustomerWallet(store);

    const app = createApiApp({
      store,
      hmacSecret: TEST_HMAC_SECRET,
      stellarAdapter: createDeterministicStellarAdapter(),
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
    const sig1 = await signHmacPayload(payload1, TEST_HMAC_SECRET, FIXED_NOW_SECONDS);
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
    const sig2 = await signHmacPayload(payload2, TEST_HMAC_SECRET, FIXED_NOW_SECONDS);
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
});
