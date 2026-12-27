import { enableReceipts } from './testing/receipts';
import { testMcpToken } from './testing/mcp-client';
import { savingsRpc } from './testing/savings-rpc';
import { stageWithdrawalInstruction } from './testing/anchor-instruction';
import { settleClaim } from './approval/claims';
import { serviceClient } from './testing/service-client';
import { describe, expect, test } from 'bun:test';
import { Keypair, Address, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import {
  createD1HarnessStore,
  createMemoryHarnessStore,
  DEMO_WORKSPACE_ID,
  ensureD1Schema,
  type HarnessStore,
} from '@stellar-whatsapp/db';
import { HARNESS_SIGNATURE_HEADER, signHmacPayload } from '@stellar-whatsapp/harness';
import { MCP_APP_HTML_MIME_TYPE } from '@stellar-whatsapp/ui/mcp-app-html';
import {
  bytesToBase64Url,
  type CanonicalTransferIntent,
  computeIntentHash,
} from '@stellar-whatsapp/wallet-core';
import { EVM_PINNED_CONTRACTS } from '@stellar-whatsapp/wallet-evm';
import {
  createStellarWalletAdapter,
  STELLAR_PINNED_CONTRACTS,
  STELLAR_YIELD_VAULTS,
  type StellarRelayerProxy,
} from '@stellar-whatsapp/wallet-stellar';
import {
  signWhatsAppPayload,
  type WhatsAppInteractiveReplyPayload,
} from '@stellar-whatsapp/whatsapp';
import { createSqliteBackedD1Shim } from '../../../packages/db/src/d1-test-shim';
import { type ApiWorkerEnv, createApiApp } from './app';
import {
  processGoldskyCashflowWebhookBatch,
  processStellarSacCashflowWebhookBatch,
  recordMerchantPaymentCashflow,
  recordMerchantRefundCashflow,
  recordProtocolCashflowEvent,
} from './cashflow';
import { parseGoldskyDepositWebhookPayload } from './deposits';
import { ARC_TESTNET_FX_ESCROW } from './fx/stablefx';

const TEST_HMAC_SECRET = 'cashflow-test-hmac-secret-0123456789';
const TEST_AUTH_SECRET = 'cashflow-test-auth-secret-0123456789';
const TEST_WEBHOOK_SECRET = 'cashflow-goldsky-secret-987654321';
const TEST_WA_SECRET = 'cashflow-wa-app-secret-0123456789';
const APPROVAL_ORIGIN = 'https://approve.pasillo.app';
const APPROVAL_RP_ID = 'approve.pasillo.app';

const ALICE_STELLAR = 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S';
const BOB_STELLAR = 'CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4';
const EXTERNAL_STELLAR = 'GAAH4OT36RRCCAGKARGPN2HLHT2NOBVFHO4GUHA6CF7UKQ4MMV24WQ4N';
const ALICE_ARC = '0x1111111111111111111111111111111111111111';
const BOB_ARC = '0x2222222222222222222222222222222222222222';
const EXTERNAL_ARC = '0x9999888877776666555544443333222211110000';
const DEFINDEX_VAULT = STELLAR_YIELD_VAULTS['stellar-testnet'][0]!.contractId;

const ANCHOR_DATE = new Date('2026-12-26T18:00:00.000Z');
const ANCHOR_NOW = () => ANCHOR_DATE;
const ANCHOR_MS = ANCHOR_DATE.getTime();
const DAY_MS = 86_400_000;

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

function createZeroRpcFetch(): typeof fetch {
  return (async () => {
    throw new Error('Zero RPC calls allowed during event-driven cashflow test');
  }) as unknown as typeof fetch;
}

function remove(row: object) {
  return { ...row, _gs_op: 'd' };
}

function createMockStellarAdapter(
  nowFn: () => Date,
  beforeReturn?: (txHash: string, ledger: number) => Promise<boolean>
) {
  let seq = 0;
  const relayerProxy: StellarRelayerProxy = {
    async submitSorobanAuth(input) {
      seq += 1;
      const hash = `${input.intentHash.slice(0, 48)}${String(seq).padStart(16, '0')}`;
      return { txHash: hash, status: 'confirmed', ledger: 6_500_000 + seq };
    },
    async submitHostFunction() {
      seq += 1;
      const txHash = String(seq).padStart(64, 'a');
      const ledger = 6_500_000 + seq;
      if (await beforeReturn?.(txHash, ledger)) return { txHash, status: 'submitted' };
      return { txHash, status: 'confirmed', ledger };
    },
  };
  return createStellarWalletAdapter({
    defaultSignatureExpirationLedger: 6_500_000,
    relayerProxy,
    now: nowFn,
    fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { method?: string };
      if (body.method === 'getLatestLedger') {
        return Response.json({ jsonrpc: '2.0', id: 1, result: { sequence: 6_500_000 } });
      }
      if (body.method === 'simulateTransaction') {
        return Response.json({
          jsonrpc: '2.0',
          id: 1,
          result: {
            latestLedger: 6_499_900,
            minResourceFee: '145000',
            results: [{ xdr: 'AAAAAQ==' }],
          },
        });
      }
      return Response.json({ jsonrpc: '2.0', id: 1, result: { entries: [] } });
    }) as unknown as typeof fetch,
  });
}

async function signPasskeyAssertion(input: {
  readonly privateKey: CryptoKey;
  readonly challenge: string;
  readonly origin: string;
  readonly rpId: string;
  readonly signCount: number;
}) {
  const clientDataBytes = new TextEncoder().encode(
    JSON.stringify({
      type: 'webauthn.get',
      challenge: input.challenge,
      origin: input.origin,
    })
  );
  const rpHash = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input.rpId))
  );
  const authData = new Uint8Array(37);
  authData.set(rpHash, 0);
  authData[32] = 0x05;
  new DataView(authData.buffer).setUint32(33, input.signCount, false);
  const clientDataHash = new Uint8Array(await crypto.subtle.digest('SHA-256', clientDataBytes));
  const signedData = new Uint8Array(authData.length + clientDataHash.length);
  signedData.set(authData, 0);
  signedData.set(clientDataHash, authData.length);
  const rawSig = new Uint8Array(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, input.privateKey, signedData)
  );
  return {
    clientDataJSONBase64Url: bytesToBase64Url(clientDataBytes),
    authenticatorDataBase64Url: bytesToBase64Url(authData),
    signatureBase64Url: bytesToBase64Url(rawSig),
  };
}

async function seedWallets(store: HarnessStore) {
  await store.seedDemoWorkspace();
  const alice = await store.upsertCustomerWallet({
    customerId: 'cust_alice',
    workspaceId: DEMO_WORKSPACE_ID,
    whatsappUserId: '593991111111',
    displayName: 'Alice Pasillo',
    stellarNetwork: 'stellar-testnet',
    stellarAddress: ALICE_STELLAR,
    stellarDeployed: true,
    arcNetwork: 'arc-testnet',
    arcAddress: ALICE_ARC,
    arcDeployed: true,
    passkeyCredentialId: 'cred_alice',
    passkeyPublicKeySpki: 'spki_alice',
    passkeyRpId: APPROVAL_RP_ID,
    passkeyCounter: 1,
    holdings: [
      {
        synthetic: false,
        currencyCode: 'USD',
        tokenSymbol: 'USDC',
        network: 'stellar-testnet',
        rawAmount: '2500000000',
        decimals: 7,
      },
    ],
    locale: 'en',
  });
  const bob = await store.upsertCustomerWallet({
    customerId: 'cust_bob',
    workspaceId: DEMO_WORKSPACE_ID,
    whatsappUserId: '593992222222',
    displayName: 'Bob Pasillo',
    stellarNetwork: 'stellar-testnet',
    stellarAddress: BOB_STELLAR,
    stellarDeployed: true,
    arcNetwork: 'arc-testnet',
    arcAddress: BOB_ARC,
    arcDeployed: true,
    passkeyCredentialId: 'cred_bob',
    passkeyPublicKeySpki: 'spki_bob',
    passkeyRpId: APPROVAL_RP_ID,
    passkeyCounter: 1,
    holdings: [
      {
        synthetic: false,
        currencyCode: 'USD',
        tokenSymbol: 'USDC',
        network: 'stellar-testnet',
        rawAmount: '1000000000',
        decimals: 7,
      },
    ],
    locale: 'es',
  });
  await enableReceipts(store, alice.customerId, ANCHOR_DATE);
  await enableReceipts(store, bob.customerId, ANCHOR_DATE);
  return { alice, bob };
}

describe('event-driven cashflow ingestion, insights endpoint, and MCP App resources', () => {
  for (const backend of ['memory', 'd1'] as const) {
    test(`${backend} competing inclusions survive separate pushes, restarts and receipt throttling`, async () => {
      const database = backend === 'd1' ? createSqliteBackedD1Shim() : null;
      try {
        if (database) await ensureD1Schema(database.d1);
        const store = database ? createD1HarnessStore(database.d1) : createMemoryHarnessStore();
        const { alice, bob } = await seedWallets(store);
        const deliveries: string[] = [];
        let paused = false;
        const push = async (...events: object[]) => {
          const app = serviceClient({
            store: database ? createD1HarnessStore(database.d1) : store,
            hmacSecret: TEST_HMAC_SECRET,
            now: ANCHOR_NOW,
            liveRpc: false,
            fetchImpl: createZeroRpcFetch(),
            sendWhatsAppReceiptImpl: async ({ to }) => {
              if (paused && to === bob.whatsappUserId)
                return { ok: false, status: 429, error: 'throttled' };
              deliveries.push(to);
              return {
                ok: true,
                status: 200,
                messageId: 'wamid.' + deliveries.length,
                responseBody: {},
              };
            },
          });
          const body = JSON.stringify(events);
          const sig = await signHmacPayload(body, TEST_HMAC_SECRET, ANCHOR_MS / 1000);
          const response = await app.request('/v1/webhooks/goldsky', {
            method: 'POST',
            headers: {
              [HARNESS_SIGNATURE_HEADER]: sig.header,
              'content-type': 'application/json',
            },
            body,
          });
          return { status: response.status, ...((await response.json()) as object) };
        };
        const first = {
          network: 'arc-testnet' as const,
          tx_hash: '0x' + 'af'.repeat(32),
          log_index: 4,
          block_number: 500,
          block_hash: '0x' + '11'.repeat(32),
          asset: 'USDC',
          amount_minor: '1000000',
          from: EXTERNAL_ARC,
          to: ALICE_ARC,
        };
        const second = {
          ...first,
          to: BOB_ARC,
          amount_minor: '1250000',
          block_hash: '0x' + '22'.repeat(32),
        };
        const third = { ...second, amount_minor: '2000000', block_hash: '0x' + '33'.repeat(32) };
        const leg = { network: first.network, txHash: first.tx_hash, logIndex: first.log_index };
        const active = () => store.listWalletCashflowByTransaction(leg);
        const ack = await push(first);
        expect(ack).toMatchObject({ status: 200, notified: 1 });
        expect(await push({ ...first, to: BOB_ARC, amount_minor: '9990000' })).toMatchObject({
          status: 200,
          notified: 0,
        });
        expect(await active()).toMatchObject([
          { customerId: alice.customerId, amountMinor: '1000000' },
        ]);
        expect(JSON.stringify(ack)).not.toMatch(
          /customerId|workspaceId|notifiedAt|senderAddress|whatsappMessageId|wamid\.|responseBody/
        );
        expect(await push(second)).toMatchObject({ status: 200, notified: 0 });
        expect(await push(second, third)).toMatchObject({ status: 200, notified: 0 });
        expect(await active()).toMatchObject([
          { customerId: alice.customerId, blockHash: first.block_hash },
        ]);
        expect(await push(remove(third))).toMatchObject({ status: 200, notified: 0 });
        paused = true;
        expect(await push(remove(first))).toMatchObject({
          status: 503,
          code: 'DEPOSIT_DELIVERY_RETRY',
        });
        expect(await active()).toMatchObject([
          { customerId: bob.customerId, blockHash: second.block_hash, amountMinor: '1250000' },
        ]);
        paused = false;
        expect(await push(remove(first))).toMatchObject({ status: 200, notified: 1 });
        expect(await push(remove(first), first, third)).toMatchObject({ status: 200, notified: 0 });
        expect(await active()).toMatchObject([
          { customerId: bob.customerId, blockHash: second.block_hash },
        ]);
        expect(deliveries).toEqual([alice.whatsappUserId!, bob.whatsappUserId!]);
        paused = true;
        const other = { ...first, tx_hash: '0x' + 'ef'.repeat(32) };
        const pair = [other, { ...other, log_index: 8, to: BOB_ARC }];
        expect(await push(...pair)).toMatchObject({ status: 503, code: 'DEPOSIT_DELIVERY_RETRY' });
        expect(await push(...pair)).toMatchObject({ status: 503 });
        paused = false;
        expect(await push(...pair)).toMatchObject({ status: 200, notified: 1, duplicates: 1 });
        expect(deliveries.slice(2)).toEqual([alice.whatsappUserId!, bob.whatsappUserId!]);
        const left = { ...first, tx_hash: '0x' + '1b'.repeat(32) };
        const right = { ...second, tx_hash: left.tx_hash };
        await Promise.all([push(left), push(right)]);
        const race = () => store.listWalletCashflowByTransaction({ ...leg, txHash: left.tx_hash });
        const heads = await race();
        expect(heads).toHaveLength(1);
        const [original, replacement] =
          heads[0]!.blockHash === left.block_hash ? [left, right] : [right, left];
        await push(remove(original));
        expect(await race()).toMatchObject([{ blockHash: replacement.block_hash }]);
      } finally {
        database?.close();
      }
    });
    test(`${backend} signed reorgs update deposit history and notify only the current credit`, async () => {
      const database = backend === 'd1' ? createSqliteBackedD1Shim() : null;
      try {
        if (database) await ensureD1Schema(database.d1);
        const store = database ? createD1HarnessStore(database.d1) : createMemoryHarnessStore();
        const { alice, bob } = await seedWallets(store);
        const sent: Array<{ to: string; body: string }> = [];
        const app = serviceClient({
          store,
          hmacSecret: TEST_HMAC_SECRET,
          now: ANCHOR_NOW,
          liveRpc: false,
          fetchImpl: createZeroRpcFetch(),
          sendWhatsAppReceiptImpl: async ({ to, body }) => {
            sent.push({ to, body });
            return { ok: true, status: 200, messageId: `wamid.${sent.length}`, responseBody: {} };
          },
        });
        const push = async (...events: object[]) => {
          const body = JSON.stringify(events);
          const signature = await signHmacPayload(body, TEST_HMAC_SECRET, ANCHOR_MS / 1000);
          const response = await app.request('/v1/webhooks/goldsky', {
            method: 'POST',
            headers: {
              [HARNESS_SIGNATURE_HEADER]: signature.header,
              'content-type': 'application/json',
            },
            body,
          });
          expect(response.status).toBe(200);
          return response.json();
        };
        const history = async (customerId: string) => {
          const response = await app.request('/v1/deposits?customerId=' + customerId);
          expect(response.status).toBe(200);
          return response.json();
        };
        const first = {
          network: 'arc-testnet',
          tx_hash: '0x' + 'ab'.repeat(32),
          log_index: 4,
          block_number: 500,
          block_hash: '0x' + '11'.repeat(32),
          asset: 'USDC',
          amount_minor: '1000000',
          from: EXTERNAL_ARC,
          to: ALICE_ARC,
        };
        const second = { ...first, block_hash: '0x' + '22'.repeat(32), amount_minor: '1250000' };
        const third = { ...second, block_hash: '0x' + '33'.repeat(32), to: BOB_ARC };
        expect(await push(first)).toMatchObject({ notified: 1 });
        await push(remove(first));
        expect(await history(alice.customerId)).toMatchObject({ count: 0, deposits: [] });
        expect(await push(first, second)).toMatchObject({ notified: 1 });
        expect(await push(first)).toMatchObject({ notified: 0 });
        expect(await push(second)).toMatchObject({ duplicates: 1, notified: 0 });
        expect(await history(alice.customerId)).toMatchObject({
          count: 1,
          deposits: [
            { amountDisplayCents: 125, amountMinor: '1250000', whatsappMessageId: 'wamid.2' },
          ],
        });
        expect(await push(remove(second), third)).toMatchObject({ notified: 1 });
        expect(await history(alice.customerId)).toMatchObject({ count: 0 });
        expect(await history(bob.customerId)).toMatchObject({
          count: 1,
          deposits: [{ amountDisplayCents: 125, whatsappMessageId: 'wamid.3' }],
        });
        expect(await push(remove(second), third)).toMatchObject({ duplicates: 1, notified: 0 });
        const sameCredit = { ...third, block_hash: '0x' + '44'.repeat(32) };
        expect(await push(remove(third), sameCredit)).toMatchObject({ duplicates: 1, notified: 0 });
        expect(await history(bob.customerId)).toMatchObject({
          count: 1,
          deposits: [{ amountDisplayCents: 125, whatsappMessageId: 'wamid.3' }],
        });
        await push(remove(sameCredit));
        expect(await history(bob.customerId)).toMatchObject({ count: 0 });
        expect(sent.map((entry) => entry.to)).toEqual([
          alice.whatsappUserId!,
          alice.whatsappUserId!,
          bob.whatsappUserId!,
        ]);
        expect(sent[1]?.body).toContain('1.25 USD');
      } finally {
        database?.close();
      }
    });
  }

  test('callbacks only confirm the active inclusion and preserve distinct same-log removals', async () => {
    const store = createMemoryHarnessStore();
    await seedWallets(store);
    const first = {
      network: 'arc-testnet',
      tx_hash: '0x' + 'ac'.repeat(32),
      block_number: 500,
      log_index: 4,
      block_hash: '0x' + '11'.repeat(32),
      asset: 'USDC',
      amount_minor: '1000000',
      from: EXTERNAL_ARC,
      to: ALICE_ARC,
    };
    const second = { ...first, block_hash: '0x' + '22'.repeat(32), amount_minor: '1250000' };
    const third = { ...second, block_hash: '0x' + '33'.repeat(32), block_number: 502 };
    async function deliver(...payload: object[]) {
      const calls: string[] = [];
      await processGoldskyCashflowWebhookBatch({
        store,
        now: ANCHOR_NOW,
        payload,
        onTransfer(event) {
          calls.push('confirmed ' + event.blockHash);
        },
        onRemoval(event) {
          calls.push('removed ' + event.blockHash);
        },
      });
      return calls;
    }
    expect(await deliver(first)).toEqual(['confirmed ' + first.block_hash]);
    expect(await deliver(second, remove(first))).toEqual([
      'removed ' + first.block_hash,
      'confirmed ' + second.block_hash,
    ]);
    expect(await deliver(first, remove(first))).toEqual([]);
    expect(await deliver(first, second)).toEqual(['confirmed ' + second.block_hash]);
    expect(await deliver(remove(first), remove(second), third)).toEqual([
      'removed ' + first.block_hash,
      'removed ' + second.block_hash,
      'confirmed ' + third.block_hash,
    ]);
    expect(
      await deliver({ ...second, block_number: 501, block_hash: '0x' + '44'.repeat(32) })
    ).toEqual([]);
    expect(
      await deliver({
        ...first,
        block_number: 501,
        block_hash: '0x' + '55'.repeat(32),
        to: BOB_ARC,
      })
    ).toEqual([]);
    expect(
      await store.listWalletCashflowByTransaction({
        network: 'arc-testnet',
        txHash: first.tx_hash,
      })
    ).toMatchObject([{ blockOrLedger: 502, blockHash: third.block_hash, amountMinor: '1250000' }]);
  });

  test('merchant legs require the verified network, actual payer and amount, even across sibling logs', async () => {
    const store = createMemoryHarnessStore();
    await seedWallets(store);
    const nowIso = ANCHOR_DATE.toISOString();
    const txHash = 'a'.repeat(64);
    const network = 'stellar-testnet';
    const created = await store.createMerchantCharge({
      workspaceId: DEMO_WORKSPACE_ID,
      merchantCustomerId: 'cust_bob',
      mode: 'dynamic_qr',
      concept: 'Cafe',
      currency: 'EUR',
      amountCents: 500,
      stellarUri: 'web+stellar:pay',
      payUrl: 'https://example.test/pay',
      metadata: { network, destination: BOB_STELLAR },
    });
    const payment = await store.payMerchantChargeAtomic({
      id: created.id,
      paidAmountCents: 500,
      payerCustomerId: 'cust_alice',
      payerAddress: ALICE_STELLAR,
      txHash,
      nowIso,
    });
    if (!payment.ok) throw new Error(payment.reason);
    const charge = payment.charge;
    const input = { store, charge, occurredAtMs: ANCHOR_MS, nowIso, txHash, blockOrLedger: 51 };
    await recordMerchantPaymentCashflow({
      ...input,
      charge: { ...charge, metadata: { ...charge.metadata, network: 'stellar-mainnet' } },
    });
    expect(
      await store.listWalletCashflowByTransaction({ network: 'stellar-mainnet', txHash })
    ).toEqual([]);
    await recordMerchantPaymentCashflow(input);
    const row = {
      network,
      txHash,
      asset: 'EURC',
      sender: ALICE_STELLAR,
      recipient: BOB_STELLAR,
      ledger: 51,
    };
    await processGoldskyCashflowWebhookBatch({
      store,
      now: ANCHOR_NOW,
      payload: [
        { ...row, amountMinor: '50000001', logIndex: 0 },
        { ...row, amountMinor: '50000000', logIndex: 1 },
        { ...row, sender: EXTERNAL_STELLAR, amountMinor: '50000000', logIndex: 2 },
      ],
    });
    const legs = await store.listWalletCashflowByTransaction({ network, txHash });
    expect(legs).toHaveLength(5);
    expect(legs.filter((leg) => leg.referenceId === charge.id).map((leg) => leg.logIndex)).toEqual([
      1, 1,
    ]);
    expect(legs.every((leg) => leg.amountUsdCents === null)).toBe(true);
    const refundTxHash = 'b'.repeat(64);
    await recordMerchantRefundCashflow({ ...input, refundTxHash, blockOrLedger: 56 });
    const refund = await store.listWalletCashflowByTransaction({ network, txHash: refundTxHash });
    expect(refund).toHaveLength(2);
    expect(refund.every((leg) => leg.blockOrLedger === 56)).toBe(true);
    const mismatched = { ...charge, payerAddress: EXTERNAL_STELLAR };
    await recordMerchantRefundCashflow({
      ...input,
      charge: mismatched,
      refundTxHash: 'c'.repeat(64),
    });
    expect(
      await store.listWalletCashflowByTransaction({
        network,
        txHash: 'c'.repeat(64),
        customerId: 'cust_alice',
      })
    ).toEqual([]);
  });

  test('direct receipts reject malformed units and keep foreign amounts unquoted', async () => {
    const store = createMemoryHarnessStore();
    const request = {
      store,
      network: 'stellar-testnet',
      customerId: 'cust_alice',
      workspaceId: DEMO_WORKSPACE_ID,
      txHash: 'd'.repeat(64),
      amountDisplayCents: 150,
      amountMinor: '15000000',
      asset: 'EURC',
      currency: 'EUR',
      direction: 'inflow',
      kind: 'income_inflow',
      category: 'peer_transfer',
      provenance: 'approval_execution',
      occurredAtMs: ANCHOR_MS,
      amountUsdCents: 150,
      fxSource: 'identity_usd',
      fxRateMicros: 1_000_000,
    } as const;
    await expect(recordProtocolCashflowEvent({ ...request, amountMinor: '1.5' })).rejects.toThrow();
    const direct = await recordProtocolCashflowEvent(request);
    expect(direct).toMatchObject({
      amountUsdCents: null,
      fxSource: 'unquoted',
      fxRateMicros: null,
    });
  });

  test('ledger and receipt use the same verified Turbo row and ignore failed, removed or cross-network legs', async () => {
    const store = createMemoryHarnessStore();
    await seedWallets(store);
    const row = {
      network: 'arc-testnet',
      transaction_hash: '0x' + 'ab'.repeat(32),
      log_index: '0x5',
      block_number: 500,
      block_timestamp: ANCHOR_MS / 1000,
      address: EVM_PINNED_CONTRACTS.networks['arc-testnet'].usdcAddress,
      from: ALICE_ARC,
      to: BOB_ARC,
      amount_minor: '1500000',
      _gs_op: 'i',
    };
    const removal = { ...row, _gs_op: 'd' };
    const payload = {
      data: [
        row,
        { ...row, log_index: 6, amount_minor: '2000000' },
        { ...row, log_index: 7, transaction_successful: false },
        { ...row, log_index: 8, asset: 'EURC' },
        { ...row, log_index: 9, address: EXTERNAL_ARC },
        { ...row, log_index: -1 },
        removal,
      ],
    };
    const accepted: number[] = [];
    const removed: number[] = [];
    await processGoldskyCashflowWebhookBatch({
      store,
      payload,
      now: ANCHOR_NOW,
      onTransfer(event) {
        accepted.push(event.logIndex);
      },
      onRemoval(event) {
        if (event.logIndex !== undefined) removed.push(event.logIndex);
      },
    });
    expect(accepted).toEqual([6]);
    expect(removed).toEqual([5]);
    expect(parseGoldskyDepositWebhookPayload(payload).map((event) => event.logIndex)).toEqual([6]);
    await processGoldskyCashflowWebhookBatch({
      store,
      now: ANCHOR_NOW,
      payload: [row, { ...row, network: 'arc-mainnet', log_index: 12 }],
      onTransfer(event) {
        if (event.network === 'arc-testnet') accepted.push(event.logIndex);
      },
    });
    expect(accepted).toEqual([6]);
    const walletEvents = await Promise.all(
      ['cust_alice', 'cust_bob'].map((customerId) =>
        store.listWalletCashflowEvents({
          customerId,
          fromMs: 0,
          toMs: ANCHOR_MS,
        })
      )
    );
    for (const events of walletEvents) {
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        logIndex: 6,
        blockOrLedger: 500,
        amountDisplayCents: 200,
        occurredAtMs: ANCHOR_MS,
      });
    }
    await processGoldskyCashflowWebhookBatch({
      store,
      now: ANCHOR_NOW,
      payload: [{ ...row, block_number: 501 }],
      onTransfer(event) {
        accepted.push(event.logIndex);
      },
    });
    expect(accepted).toEqual([6, 5]);
  });

  test('SAC RPC result envelopes keep equal event indexes in distinct operations and reject failed calls', async () => {
    const store = createMemoryHarnessStore();
    await seedWallets(store);
    const row = {
      id: '0027660456969641984-0000000001',
      txHash: 'bc'.repeat(32),
      contractId: STELLAR_PINNED_CONTRACTS.testnet.usdcSac,
      ledger: 500,
      ledgerClosedAt: ANCHOR_DATE.toISOString(),
      operationIndex: 0,
      topic: [symXdr('transfer'), addrXdr(EXTERNAL_STELLAR), addrXdr(ALICE_STELLAR)],
      value: i128Xdr(300_000_000n),
    };
    const payload = {
      result: {
        events: [
          row,
          { ...row, id: '0027660456969641985-0000000001', operationIndex: 1 },
          {
            ...row,
            logIndex: 9,
            inSuccessfulContractCall: false,
            asset: 'USDC',
            recipient: ALICE_STELLAR,
            amount_minor: '1000000',
          },
          {
            ...row,
            logIndex: 10,
            topic: ['bad'],
            asset: 'USDC',
            recipient: ALICE_STELLAR,
            amount_minor: '1000000',
          },
        ],
      },
    };
    const summary = await processStellarSacCashflowWebhookBatch({
      store,
      payload,
      now: ANCHOR_NOW,
    });
    expect(summary.recorded).toBe(2);
    const events = await store.listWalletCashflowEvents({
      customerId: 'cust_alice',
      fromMs: 0,
      toMs: ANCHOR_MS,
    });
    expect(new Set(events.map((e) => e.logIndex))).toEqual(new Set([1, 2 ** 32 + 1]));
  });

  test('Goldsky Turbo push records inbound income, outbound spend, Pasillo-to-Pasillo dual-side, yield vault savings, swap/self neutral, and _gs_op reorg tombstones with zero RPC calls', async () => {
    const store = createMemoryHarnessStore();
    await seedWallets(store);
    const app = createApiApp({
      store,
      hmacSecret: TEST_HMAC_SECRET,
      authSessionSecret: TEST_AUTH_SECRET,
      liveRpc: false,
      now: ANCHOR_NOW,
      fetchImpl: createZeroRpcFetch(),
      sendWhatsAppReceiptImpl: async () => ({
        ok: true,
        status: 200,
        messageId: 'wamid.gs.1',
        responseBody: {},
      }),
    });
    const env: ApiWorkerEnv = {
      STELLAR_LIVE_RPC: 'false',
      STELLAR_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
    };

    const goldskyPayload = [
      {
        event_id: 'gs-income-0',
        network: 'stellar-testnet',
        asset: 'USDC',
        sender_address: EXTERNAL_STELLAR,
        recipient_address: ALICE_STELLAR,
        amount_minor: '5000000000',
        tx_hash: 'aa0001',
        occurred_at_ms: ANCHOR_MS - 2 * DAY_MS,
        _gs_op: 'i',
      },
      {
        event_id: 'gs-spend-1',
        network: 'stellar-testnet',
        asset: 'USDC',
        sender_address: ALICE_STELLAR,
        recipient_address: EXTERNAL_STELLAR,
        amount_minor: '1200000000',
        tx_hash: 'aa0002',
        occurred_at_ms: ANCHOR_MS - DAY_MS,
        _gs_op: 'i',
      },
      {
        event_id: 'gs-p2p-2',
        network: 'stellar-testnet',
        asset: 'USDC',
        sender_address: ALICE_STELLAR,
        recipient_address: BOB_STELLAR,
        amount_minor: '800000000',
        tx_hash: 'aa0003',
        occurred_at_ms: ANCHOR_MS - DAY_MS,
        _gs_op: 'i',
      },
      {
        event_id: 'gs-vault-dep-3',
        network: 'stellar-testnet',
        asset: 'USDC',
        sender_address: ALICE_STELLAR,
        recipient_address: DEFINDEX_VAULT,
        amount_minor: '1500000000',
        tx_hash: 'aa0004',
        occurred_at_ms: ANCHOR_MS - DAY_MS,
        _gs_op: 'i',
      },
      {
        event_id: 'gs-vault-wd-4',
        network: 'stellar-testnet',
        asset: 'USDC',
        sender_address: DEFINDEX_VAULT,
        recipient_address: ALICE_STELLAR,
        amount_minor: '500000000',
        tx_hash: 'aa0005',
        occurred_at_ms: ANCHOR_MS,
        _gs_op: 'i',
      },
      {
        event_id: 'gs-self-5',
        network: 'stellar-testnet',
        asset: 'USDC',
        sender_address: ALICE_STELLAR,
        recipient_address: ALICE_STELLAR,
        amount_minor: '900000000',
        tx_hash: 'aa0006',
        occurred_at_ms: ANCHOR_MS,
        _gs_op: 'i',
      },
      {
        event_id: 'gs-arc-swap-6',
        network: 'arc-testnet',
        address: EVM_PINNED_CONTRACTS.networks['arc-testnet'].usdcAddress,
        from: ALICE_ARC,
        to: ARC_TESTNET_FX_ESCROW,
        amount: '300.00',
        transaction_hash: '0xarcswap0007',
        log_index: 6,
        occurred_at_ms: ANCHOR_MS,
        _gs_op: 'i',
      },
    ];

    const pushRes = await app.request(
      '/v1/webhooks/goldsky',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goldsky-secret': TEST_WEBHOOK_SECRET,
        },
        body: JSON.stringify(goldskyPayload),
      },
      env
    );
    expect(pushRes.status).toBe(200);
    const pushBody = (await pushRes.json()) as {
      ok: boolean;
      cashflow: { recorded: number; updated: number; ignored: number; tombstoned: number };
    };
    expect(pushBody.ok).toBe(true);
    expect(pushBody.cashflow.recorded).toBe(8);
    expect(pushBody.cashflow.tombstoned).toBe(0);

    const aliceEvents = await store.listWalletCashflowEvents({
      customerId: 'cust_alice',
      fromMs: ANCHOR_MS - 10 * DAY_MS,
      toMs: ANCHOR_MS + DAY_MS,
    });
    expect(aliceEvents).toHaveLength(7);
    expect(aliceEvents.find((e) => e.txHash === 'aa0001')?.kind).toBe('income_inflow');
    expect(aliceEvents.find((e) => e.txHash === 'aa0002')?.kind).toBe('spending_outflow');
    expect(aliceEvents.find((e) => e.txHash === 'aa0003')?.kind).toBe('spending_outflow');
    expect(aliceEvents.find((e) => e.txHash === 'aa0004')?.kind).toBe('savings_deposit');
    expect(aliceEvents.find((e) => e.txHash === 'aa0005')?.kind).toBe('savings_withdraw');
    expect(aliceEvents.find((e) => e.txHash === 'aa0006')?.kind).toBe('swap_neutral');
    expect(aliceEvents.find((e) => e.txHash === '0xarcswap0007')?.kind).toBe('swap_neutral');

    const bobEvents = await store.listWalletCashflowEvents({
      customerId: 'cust_bob',
      fromMs: ANCHOR_MS - 10 * DAY_MS,
      toMs: ANCHOR_MS + DAY_MS,
    });
    expect(bobEvents).toHaveLength(1);
    expect(bobEvents[0]?.kind).toBe('income_inflow');
    expect(bobEvents[0]?.amountUsdCents).toBe(8_000);

    const queryPath = '/v1/wallet/insights?focus=overview&locale=en';
    const sig = await signHmacPayload('', TEST_HMAC_SECRET, Math.floor(ANCHOR_MS / 1000), {
      envelope: {
        method: 'GET',
        path: queryPath,
        workspaceId: DEMO_WORKSPACE_ID,
        actorId: 'cust_alice',
        scope: 'personal',
      },
    });
    const beforeReorgRes = await app.request(
      queryPath,
      {
        headers: {
          [HARNESS_SIGNATURE_HEADER]: sig.header,
          'x-workspace-id': DEMO_WORKSPACE_ID,
          'x-actor-id': 'cust_alice',
          'x-harness-scope': 'personal',
        },
      },
      env
    );
    expect(beforeReorgRes.status).toBe(200);
    const beforeReorg = (await beforeReorgRes.json()) as {
      insights: {
        current7d: {
          netSpendingUsdCents: number;
          incomeUsdCents: number;
          netSavedUsdCents: number;
          savingsRateBps: number;
        };
      };
    };
    expect(beforeReorg.insights.current7d.netSpendingUsdCents).toBe(20_000);
    expect(beforeReorg.insights.current7d.incomeUsdCents).toBe(50_000);
    expect(beforeReorg.insights.current7d.netSavedUsdCents).toBe(10_000);
    expect(beforeReorg.insights.current7d.savingsRateBps).toBe(2_000);

    const reorgRes = await app.request(
      '/v1/webhooks/goldsky',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goldsky-secret': TEST_WEBHOOK_SECRET,
        },
        body: JSON.stringify([
          {
            event_id: 'gs-p2p-2',
            network: 'stellar-testnet',
            tx_hash: 'aa0003',
            _gs_op: 'd',
          },
          {
            event_id: 'gs-vault-dep-3',
            network: 'stellar-testnet',
            tx_hash: 'aa0004',
            removed: true,
          },
        ]),
      },
      env
    );
    expect(reorgRes.status).toBe(200);
    const reorgBody = (await reorgRes.json()) as {
      cashflow: { tombstoned: number };
    };
    expect(reorgBody.cashflow.tombstoned).toBe(3);

    const afterReorgRes = await app.request(
      queryPath,
      {
        headers: {
          [HARNESS_SIGNATURE_HEADER]: sig.header,
          'x-workspace-id': DEMO_WORKSPACE_ID,
          'x-actor-id': 'cust_alice',
          'x-harness-scope': 'personal',
        },
      },
      env
    );
    expect(afterReorgRes.status).toBe(200);
    const afterReorg = (await afterReorgRes.json()) as {
      insights: {
        current7d: {
          netSpendingUsdCents: number;
          netSavedUsdCents: number;
          savingsRateBps: number;
        };
      };
    };
    expect(afterReorg.insights.current7d.netSpendingUsdCents).toBe(12_000);
    expect(afterReorg.insights.current7d.netSavedUsdCents).toBe(-5_000);
    expect(afterReorg.insights.current7d.savingsRateBps).toBe(-1_000);

    const bobAfterReorg = await store.listWalletCashflowEvents({
      customerId: 'cust_bob',
      fromMs: ANCHOR_MS - 10 * DAY_MS,
      toMs: ANCHOR_MS + DAY_MS,
    });
    expect(bobAfterReorg).toHaveLength(0);
  });

  test('Soroban SAC push webhook decodes bidirectional transfer, mint, and burn XDR events with zero RPC calls', async () => {
    const store = createMemoryHarnessStore();
    await seedWallets(store);
    const burnHash = 'b3'.repeat(32);
    await store.saveFxConversion({
      conversionId: 'fx_burn_test_1',
      idempotencyKey: 'idem_burn_test_1',
      payload: {
        conversionId: 'fx_burn_test_1',
        idempotencyKey: 'idem_burn_test_1',
        revision: 1,
        history: [],
        direction: 'stellar_to_arc_fx',
        chainId: 5042002,
        stellarNetwork: 'stellar-testnet',
        arcNetwork: 'arc-testnet',
        bridgeAmountUsdc: '5',
        sourceConfirmedAt: ANCHOR_DATE.toISOString(),
        status: 'source_leg_submitted',
        customerId: 'cust_alice',
        stellarWalletAddress: ALICE_STELLAR,
        arcWalletAddress: ALICE_ARC,
        sourceBurnTxHash: burnHash,
      },
      updatedAt: ANCHOR_DATE.toISOString(),
    });

    const app = createApiApp({
      store,
      hmacSecret: TEST_HMAC_SECRET,
      liveRpc: false,
      now: () => ANCHOR_DATE,
      fetchImpl: createZeroRpcFetch(),
      sendWhatsAppReceiptImpl: async () => ({
        ok: true,
        status: 200,
        messageId: 'wamid.sac.1',
        responseBody: {},
      }),
    });
    const env: ApiWorkerEnv = {
      STELLAR_LIVE_RPC: 'false',
      STELLAR_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
    };

    const testnet = STELLAR_PINNED_CONTRACTS.testnet;
    const xdrBatch = {
      network: 'stellar-testnet',
      events: [
        {
          id: '0027660456969641985-0000000001',
          txHash: 'SACIN0001',
          contractId: testnet.usdcSac,
          ledger: 50_100,
          ledgerClosedAt: new Date(ANCHOR_MS - DAY_MS).toISOString(),
          topic: [
            symXdr('transfer'),
            addrXdr(EXTERNAL_STELLAR),
            addrXdr(ALICE_STELLAR),
            strXdr(`USDC:${testnet.usdcClassicIssuer}`),
          ],
          value: i128Xdr(300_000_000n),
        },
        {
          id: '0027660456969641985-0000000002',
          txHash: 'SACOUT0002',
          contractId: testnet.usdcSac,
          ledger: 50_101,
          ledgerClosedAt: new Date(ANCHOR_MS - 3_600_000).toISOString(),
          topic: [
            symXdr('transfer'),
            addrXdr(ALICE_STELLAR),
            addrXdr(EXTERNAL_STELLAR),
            strXdr(`USDC:${testnet.usdcClassicIssuer}`),
          ],
          value: i128Xdr(75_000_000n),
        },
        {
          id: '0027660456969641985-0000000003',
          txHash: burnHash.toUpperCase(),
          contractId: testnet.usdcSac,
          ledger: 50_102,
          ledgerClosedAt: ANCHOR_DATE.toISOString(),
          topic: [
            symXdr('burn'),
            addrXdr(ALICE_STELLAR),
            strXdr(`USDC:${testnet.usdcClassicIssuer}`),
          ],
          value: i128Xdr(50_000_000n),
        },
        {
          id: '0027660456969641985-0000000004',
          txHash: 'SACMINT0004',
          contractId: testnet.usdcSac,
          ledger: 50_103,
          ledgerClosedAt: ANCHOR_DATE.toISOString(),
          topic: [
            symXdr('mint'),
            addrXdr(ALICE_STELLAR),
            strXdr(`USDC:${testnet.usdcClassicIssuer}`),
          ],
          value: i128Xdr(100_000_000n),
        },
      ],
    };

    const res = await app.request(
      '/v1/webhooks/stellar-events',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-webhook-secret': TEST_WEBHOOK_SECRET,
        },
        body: JSON.stringify(xdrBatch),
      },
      env
    );
    expect(res.status, await res.clone().text()).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      cashflow: { recorded: number; updated: number; ignored: number; tombstoned: number };
    };
    expect(body.ok).toBe(true);
    expect(body.cashflow.recorded).toBe(4);

    const events = await store.listWalletCashflowEvents({
      customerId: 'cust_alice',
      fromMs: ANCHOR_MS - 5 * DAY_MS,
      toMs: ANCHOR_MS + DAY_MS,
    });
    expect(events).toHaveLength(4);
    expect(events.find((e) => e.txHash === 'sacin0001')).toMatchObject({
      direction: 'inflow',
      kind: 'income_inflow',
      amountUsdCents: 3_000,
      logIndex: 1,
      provenance: 'stellar_webhook',
    });
    expect(events.find((e) => e.txHash === 'sacout0002')).toMatchObject({
      direction: 'outflow',
      kind: 'spending_outflow',
      amountUsdCents: 750,
      logIndex: 2,
      provenance: 'stellar_webhook',
    });
    expect(events.find((e) => e.txHash === burnHash)).toMatchObject({
      direction: 'outflow',
      kind: 'swap_neutral',
      category: 'fx_swap',
      amountUsdCents: 500,
      logIndex: 3,
    });
    expect(events.find((e) => e.txHash === 'sacmint0004')).toMatchObject({
      direction: 'inflow',
      kind: 'income_inflow',
      amountUsdCents: 1_000,
      logIndex: 4,
    });
  });

  test('protocol hooks (logIndex=-1) promote in-place when Goldsky delivers (logIndex>=0) across transfer, yield_deposit, claimable_link, merchant payment, and merchant refund with zero double-counting', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    let currentTimeMs = ANCHOR_MS;
    const nowFn = () => new Date(currentTimeMs);
    const stellarAdapter = createMockStellarAdapter(nowFn);
    const escrow = Keypair.random();

    const app = serviceClient({
      store,
      hmacSecret: TEST_HMAC_SECRET,
      authSessionSecret: TEST_AUTH_SECRET,
      approvalPublicUrl: APPROVAL_ORIGIN,
      approvalRpId: APPROVAL_RP_ID,
      stellarAdapter,
      fetchImpl: savingsRpc({
        receipt: () => ({
          owner: aliceAddr,
          action: 'deposit',
          amount: 1_500_000_000n,
          ledger: 6_500_002,
        }),
      }),
      now: nowFn,
      sendWhatsAppReceiptImpl: async () => ({
        ok: true,
        status: 200,
        messageId: 'wamid.hook.1',
        responseBody: {},
      }),
    });
    const env: ApiWorkerEnv = {
      STELLAR_SAVINGS_VAULTS: 'defindex-usdc-testnet',
      STELLAR_CLAIM_ESCROW_SECRET: escrow.secret(),
      STELLAR_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
    };

    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );

    const regRes = await app.request(
      '/v1/accounts/register',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          customerId: 'cust_alice',
          workspaceId: DEMO_WORKSPACE_ID,
          whatsappUserId: '593991111111',
          displayName: 'Alice Pasillo',
          family: 'stellar',
          network: 'stellar-testnet',
          passkey: {
            credentialId: 'cred_alice_live',
            publicKeySpkiBase64Url: spki,
            rpId: APPROVAL_RP_ID,
            counter: 0,
          },
        }),
      },
      env
    );
    expect(regRes.status).toBe(201);
    const regJson = (await regRes.json()) as {
      account: import('@stellar-whatsapp/wallet-core').WalletAccountRecord;
    };
    const aliceAddr = regJson.account.address;
    await store.upsertCustomerWallet({
      ...(await store.getCustomerWallet('cust_alice'))!,
      stellarDeployed: true,
    });

    await store.upsertCustomerWallet({
      customerId: 'cust_bob',
      workspaceId: DEMO_WORKSPACE_ID,
      whatsappUserId: '593992222222',
      displayName: 'Bob Merchant',
      stellarNetwork: 'stellar-testnet',
      stellarAddress: BOB_STELLAR,
      stellarDeployed: true,
      arcNetwork: 'arc-testnet',
      arcAddress: BOB_ARC,
      arcDeployed: true,
      passkeyCredentialId: 'cred_bob',
      passkeyPublicKeySpki: 'spki_bob',
      passkeyRpId: APPROVAL_RP_ID,
      passkeyCounter: 1,
      holdings: [],
      locale: 'en',
    });

    let signCounter = 0;

    async function stageAndApprove(input: {
      readonly sessionKind: 'transfer' | 'yield_deposit' | 'claimable_link';
      readonly recipientAddress: string;
      readonly recipientDisplayName: string;
      readonly bankDisplayName: string;
      readonly amountCents: number;
      readonly nonce: string;
      readonly actionMetadata?: Record<string, unknown>;
    }) {
      const intent: CanonicalTransferIntent = {
        intentId: `int_${input.nonce}`,
        customerId: 'cust_alice',
        lane: 'customer_self_custody',
        family: 'stellar',
        network: 'stellar-testnet',
        walletAddress: aliceAddr,
        actionKind:
          input.sessionKind === 'transfer'
            ? 'p2p_fiat_transfer'
            : input.sessionKind === 'yield_deposit'
              ? 'yield_deposit'
              : 'claimable_payment_link',
        asset: 'USDC',
        assetDecimals: 7,
        amountMinor: String(input.amountCents * 100_000),
        feeMinor: '0',
        displayCurrency: 'USD',
        displayAmountCents: input.amountCents,
        displayFeeCents: 0,
        recipientAddress: input.recipientAddress,
        beneficiaryId:
          typeof input.actionMetadata?.['merchantChargeId'] === 'string'
            ? input.actionMetadata['merchantChargeId']
            : `ben_${input.nonce}`,
        nonce: input.nonce,
        expiresAt: new Date(currentTimeMs + 300_000).toISOString(),
        createdAt: nowFn().toISOString(),
      };
      const intentHash = await computeIntentHash(intent);
      const step =
        input.sessionKind === 'yield_deposit'
          ? await stellarAdapter.prepareYieldVaultStep({
              account: regJson.account,
              vaultAddress: DEFINDEX_VAULT,
              action: 'deposit',
              amountStroops: intent.amountMinor,
              minAmountStroops: intent.amountMinor,
              nonce: intent.nonce,
              expiresAt: intent.expiresAt,
            })
          : null;
      const stageRes = await app.request(
        '/v1/approvals/intents',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            customerId: 'cust_alice',
            workspaceId: DEMO_WORKSPACE_ID,
            sessionKind: input.sessionKind,
            ...(step ? { steps: [{ ...step, intentHash }] } : {}),
            recipientDisplayName: input.recipientDisplayName,
            bankDisplayName: input.bankDisplayName,
            destinationCity: 'Quito, Ecuador',
            prepared: {
              intent,
              intentHash,
              unsignedPayload: step
                ? JSON.stringify({
                    scheme: 'soroban-action-bundle',
                    steps: [{ ...step, intentHash }],
                  })
                : (await stellarAdapter.prepareTransaction({ intent, account: regJson.account }))
                    .unsignedPayload,
              payloadEncoding: 'soroban-auth-xdr',
              sponsorMode: 'oz-channels',
            },
            simulation: {
              ok: true,
              intentHash,
              estimatedFeeStroopsOrWei: '145000',
              sponsorAbsorbsGas: true,
              expectedBalanceDeltaMinor: `-${input.amountCents * 100_000}`,
              warnings: [],
              simulatedAt: nowFn().toISOString(),
            },
            ...(input.actionMetadata ? { actionMetadata: input.actionMetadata } : {}),
          }),
        },
        env
      );
      expect(stageRes.status).toBe(201);
      const staged = (await stageRes.json()) as { intentId: string; token: string };

      const prepRes = await app.request(
        `/v1/approvals/${staged.intentId}/prepare?token=${encodeURIComponent(staged.token)}`,
        {},
        env
      );
      expect(prepRes.status).toBe(200);
      const prep = (await prepRes.json()) as { webAuthnChallenge: string };

      signCounter += 1;
      const assertion = await signPasskeyAssertion({
        privateKey: kp.privateKey,
        challenge: prep.webAuthnChallenge,
        origin: APPROVAL_ORIGIN,
        rpId: APPROVAL_RP_ID,
        signCount: signCounter,
      });

      const authRes = await app.request(
        `/v1/approvals/${staged.intentId}/authorize`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            token: staged.token,
            customerId: 'cust_alice',
            decision: 'approved',
            passkeyProof: {
              credentialId: 'cred_alice_live',
              ...assertion,
            },
          }),
        },
        env
      );
      expect(authRes.status).toBe(200);
      return (await authRes.json()) as {
        submission: { txHash: string };
        claimableLink?: { id: string };
        claimUrl?: string;
      };
    }

    const transferOut = await stageAndApprove({
      sessionKind: 'transfer',
      recipientAddress: EXTERNAL_STELLAR,
      recipientDisplayName: 'Mama Quito',
      bankDisplayName: 'Banco Pichincha',
      amountCents: 10_000,
      nonce: 'nonce_transfer_1',
    });

    const yieldOut = await stageAndApprove({
      sessionKind: 'yield_deposit',
      recipientAddress: DEFINDEX_VAULT,
      recipientDisplayName: 'DeFindex Savings',
      bankDisplayName: 'DeFindex',
      amountCents: 15_000,
      nonce: 'nonce_yield_1',
      actionMetadata: { vaultAddress: DEFINDEX_VAULT, protocol: 'defindex', apyBps: 480 },
    });

    const claimOut = await stageAndApprove({
      sessionKind: 'claimable_link',
      recipientAddress: escrow.publicKey(),
      recipientDisplayName: 'Bob Friend',
      bankDisplayName: 'Pasillo',
      amountCents: 4_000,
      nonce: 'nonce_claim_1',
      actionMetadata: { claimCode: 'secret_claim_code_1234' },
    });

    const beforeClaimEvents = await store.listWalletCashflowEvents({
      customerId: 'cust_alice',
      fromMs: ANCHOR_MS - DAY_MS,
      toMs: ANCHOR_MS + DAY_MS,
    });
    expect(beforeClaimEvents).toHaveLength(3);
    expect(beforeClaimEvents.find((e) => e.txHash === claimOut.submission.txHash)).toMatchObject({
      kind: 'swap_neutral',
      direction: 'outflow',
      logIndex: -1,
      referenceId: claimOut.claimableLink!.id,
      amountUsdCents: 4000,
    });
    expect(beforeClaimEvents.find((e) => e.txHash === transferOut.submission.txHash)).toMatchObject(
      {
        logIndex: -1,
        kind: 'spending_outflow',
        category: 'peer_transfer',
        amountUsdCents: 10_000,
      }
    );
    expect(beforeClaimEvents.find((e) => e.txHash === yieldOut.submission.txHash)).toMatchObject({
      logIndex: -1,
      kind: 'savings_deposit',
      category: 'savings',
      amountUsdCents: 15_000,
    });

    const goldskyPromoteRes = await app.request(
      '/v1/webhooks/goldsky',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goldsky-secret': TEST_WEBHOOK_SECRET,
        },
        body: JSON.stringify([
          {
            event_id: 'promote-transfer-5',
            network: 'stellar-testnet',
            asset: 'USDC',
            sender_address: aliceAddr,
            recipient_address: EXTERNAL_STELLAR,
            amount_minor: '1000000000',
            tx_hash: transferOut.submission.txHash,
            occurred_at_ms: ANCHOR_MS,
          },
          {
            event_id: 'promote-yield-7',
            network: 'stellar-testnet',
            asset: 'USDC',
            sender_address: aliceAddr,
            recipient_address: DEFINDEX_VAULT,
            amount_minor: '1500000000',
            tx_hash: yieldOut.submission.txHash,
            occurred_at_ms: ANCHOR_MS,
          },
          {
            event_id: 'escrow-fund-9',
            network: 'stellar-testnet',
            asset: 'USDC',
            sender_address: aliceAddr,
            recipient_address: escrow.publicKey(),
            amount_minor: '400000000',
            tx_hash: claimOut.submission.txHash,
            occurred_at_ms: ANCHOR_MS,
          },
        ]),
      },
      env
    );
    expect(goldskyPromoteRes.status).toBe(200);

    const afterPromoteEvents = await store.listWalletCashflowEvents({
      customerId: 'cust_alice',
      fromMs: ANCHOR_MS - DAY_MS,
      toMs: ANCHOR_MS + DAY_MS,
    });
    expect(afterPromoteEvents).toHaveLength(3);
    expect(
      afterPromoteEvents.find((e) => e.txHash === transferOut.submission.txHash)?.logIndex
    ).toBe(5);
    expect(afterPromoteEvents.find((e) => e.txHash === yieldOut.submission.txHash)?.logIndex).toBe(
      7
    );
    expect(afterPromoteEvents.find((e) => e.txHash === claimOut.submission.txHash)).toMatchObject({
      kind: 'swap_neutral',
      direction: 'outflow',
      logIndex: 9,
      referenceId: claimOut.claimableLink!.id,
    });

    const claimTxHash = '9'.repeat(64);
    const link = await store.updateClaimablePaymentLinkStatus(claimOut.claimableLink!.id, {
      expectedStatus: 'funded',
      status: 'redeeming',
      claimedByCustomerId: 'cust_bob',
      claimTxHash,
      updatedAt: nowFn().toISOString(),
    });
    expect(link?.onchainEscrowId).toBe(escrow.publicKey());
    await settleClaim(
      store,
      { network: 'stellar-testnet', txHash: claimTxHash, status: 'confirmed' },
      nowFn()
    );

    const afterRedeemAlice = await store.listWalletCashflowEvents({
      customerId: 'cust_alice',
      fromMs: ANCHOR_MS - DAY_MS,
      toMs: ANCHOR_MS + DAY_MS,
    });
    expect(afterRedeemAlice).toHaveLength(4);
    expect(
      afterRedeemAlice.filter(
        (e) => e.provenance === 'claimable_link' && e.kind === 'spending_outflow'
      )
    ).toHaveLength(1);
    expect(afterRedeemAlice.find((e) => e.txHash === claimTxHash)).toMatchObject({
      logIndex: -1,
      direction: 'outflow',
      kind: 'spending_outflow',
      category: 'peer_transfer',
      provenance: 'claimable_link',
      amountUsdCents: 4_000,
    });

    const afterRedeemBob = await store.listWalletCashflowEvents({
      customerId: 'cust_bob',
      fromMs: ANCHOR_MS - DAY_MS,
      toMs: ANCHOR_MS + DAY_MS,
    });
    expect(afterRedeemBob.find((e) => e.txHash === claimTxHash)).toMatchObject({
      logIndex: -1,
      direction: 'inflow',
      kind: 'income_inflow',
      category: 'peer_transfer',
      provenance: 'claimable_link',
      amountUsdCents: 4_000,
    });

    const createChargePayload = JSON.stringify({
      mode: 'dynamic_qr',
      amountCents: 2_500,
      currency: 'USD',
      concept: 'Cafe Quito',
      merchantCustomerId: 'cust_bob',
      workspaceId: DEMO_WORKSPACE_ID,
    });
    const createChargeSig = await signHmacPayload(
      'POST\n/v1/merchant/charges\n' + createChargePayload,
      TEST_HMAC_SECRET,
      Math.floor(currentTimeMs / 1000)
    );
    const createChargeRes = await app.request(
      '/v1/merchant/charges',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [HARNESS_SIGNATURE_HEADER]: createChargeSig.header,
        },
        body: createChargePayload,
      },
      env
    );
    expect(createChargeRes.status).toBe(201);
    const { charge } = (await createChargeRes.json()) as { charge: { id: string } };

    const checkout = await stageAndApprove({
      sessionKind: 'transfer',
      recipientAddress: BOB_STELLAR,
      recipientDisplayName: 'Cafe Quito',
      bankDisplayName: 'Pasillo',
      amountCents: 2500,
      nonce: 'nonce_merchant_sale_1',
      actionMetadata: { merchantChargeId: charge.id },
    });
    const merchantPayTx = checkout.submission.txHash;
    expect(await store.getMerchantCharge(charge.id)).toMatchObject({
      status: 'paid',
      payerCustomerId: 'cust_alice',
      payerAddress: aliceAddr,
      txHash: merchantPayTx,
    });

    const stageRefundPayload = JSON.stringify({ reason: 'duplicate order' });
    const stageRefundSig = await signHmacPayload(
      'POST\n/v1/merchant/charges/' + charge.id + '/refund\n' + stageRefundPayload,
      TEST_HMAC_SECRET,
      Math.floor(currentTimeMs / 1000)
    );
    const stageRefundRes = await app.request(
      `/v1/merchant/charges/${charge.id}/refund`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [HARNESS_SIGNATURE_HEADER]: stageRefundSig.header,
        },
        body: stageRefundPayload,
      },
      env
    );
    expect(stageRefundRes.status).toBe(202);
    const { approval } = (await stageRefundRes.json()) as { approval: { id: string } };

    await store.decideApproval({
      approvalId: approval.id,
      workspaceId: DEMO_WORKSPACE_ID,
      actorUserId: 'cust_bob',
      decision: 'approved',
    });

    const merchantRefundTx = 'c'.repeat(64);
    await app.request(
      '/v1/webhooks/goldsky',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goldsky-secret': TEST_WEBHOOK_SECRET,
        },
        body: JSON.stringify([
          {
            event_id: 'merchant-pay-11',
            network: 'stellar-testnet',
            asset: 'USDC',
            sender_address: aliceAddr,
            recipient_address: BOB_STELLAR,
            amount_minor: '250000000',
            tx_hash: merchantPayTx,
            occurred_at_ms: ANCHOR_MS,
          },
          {
            event_id: 'merchant-refund-12',
            memo: charge.id,
            network: 'stellar-testnet',
            asset: 'USDC',
            sender_address: BOB_STELLAR,
            recipient_address: aliceAddr,
            amount_minor: '250000000',
            tx_hash: merchantRefundTx,
            occurred_at_ms: ANCHOR_MS,
          },
        ]),
      },
      env
    );

    const finalAliceEvents = await store.listWalletCashflowEvents({
      customerId: 'cust_alice',
      fromMs: ANCHOR_MS - DAY_MS,
      toMs: ANCHOR_MS + DAY_MS,
    });
    expect(finalAliceEvents).toHaveLength(6);
    expect(finalAliceEvents.find((e) => e.txHash === merchantPayTx)).toMatchObject({
      logIndex: 11,
      kind: 'spending_outflow',
      category: 'merchant_pos',
      amountUsdCents: 2_500,
    });
    expect(finalAliceEvents.find((e) => e.txHash === merchantRefundTx)).toMatchObject({
      logIndex: 12,
      kind: 'refund_inflow',
      category: 'merchant_pos',
      amountUsdCents: 2_500,
    });

    const finalBobEvents = await store.listWalletCashflowEvents({
      customerId: 'cust_bob',
      fromMs: ANCHOR_MS - DAY_MS,
      toMs: ANCHOR_MS + DAY_MS,
    });
    expect(finalBobEvents.find((e) => e.txHash === merchantPayTx)).toMatchObject({
      logIndex: 11,
      kind: 'income_inflow',
      category: 'merchant_pos',
      amountUsdCents: 2_500,
    });
    expect(finalBobEvents.find((e) => e.txHash === merchantRefundTx)).toMatchObject({
      logIndex: 12,
      kind: 'spending_outflow',
      category: 'merchant_pos',
      amountUsdCents: 2_500,
    });

    const insightsPath = '/v1/wallet/insights?focus=overview&locale=en';
    const insightsSig = await signHmacPayload(
      '',
      TEST_HMAC_SECRET,
      Math.floor(currentTimeMs / 1000),
      {
        envelope: {
          method: 'GET',
          path: insightsPath,
          workspaceId: DEMO_WORKSPACE_ID,
          actorId: 'cust_alice',
          scope: 'personal',
        },
      }
    );
    const insightsRes = await app.request(
      insightsPath,
      {
        headers: {
          [HARNESS_SIGNATURE_HEADER]: insightsSig.header,
          'x-workspace-id': DEMO_WORKSPACE_ID,
          'x-actor-id': 'cust_alice',
          'x-harness-scope': 'personal',
        },
      },
      env
    );
    expect(insightsRes.status).toBe(200);
    const insightsJson = (await insightsRes.json()) as {
      insights: {
        current7d: {
          grossSpendingUsdCents: number;
          refundInflowUsdCents: number;
          netSpendingUsdCents: number;
          savingsDepositedUsdCents: number;
        };
      };
    };
    expect(insightsJson.insights.current7d.grossSpendingUsdCents).toBe(16_500);
    expect(insightsJson.insights.current7d.refundInflowUsdCents).toBe(2_500);
    expect(insightsJson.insights.current7d.netSpendingUsdCents).toBe(14_000);
    expect(insightsJson.insights.current7d.savingsDepositedUsdCents).toBe(15_000);
  });

  test('GET /v1/wallet/insights enforces fail-closed auth (503/401/HMAC/Bearer/wallet cookie), handles unquoted EUR zero-mock, and returns 503 on strictUsd=true', async () => {
    const prevHmac = process.env.HARNESS_HMAC_SECRET;
    const prevAuth = process.env.AUTH_SESSION_SECRET;
    delete process.env.HARNESS_HMAC_SECRET;
    delete process.env.AUTH_SESSION_SECRET;
    try {
      const unconfiguredApp = createApiApp({ liveRpc: false, now: () => ANCHOR_DATE });
      const unconfiguredRes = await unconfiguredApp.request(
        '/v1/wallet/insights',
        {},
        { STELLAR_LIVE_RPC: 'false' }
      );
      expect(unconfiguredRes.status).toBe(503);
    } finally {
      if (prevHmac !== undefined) process.env.HARNESS_HMAC_SECRET = prevHmac;
      if (prevAuth !== undefined) process.env.AUTH_SESSION_SECRET = prevAuth;
    }

    const { d1, close } = createSqliteBackedD1Shim();
    try {
      await ensureD1Schema(d1);
      const d1Store = createD1HarnessStore(d1);
      await seedWallets(d1Store);

      const walletOrigin = 'https://wallet.pasillo.example';
      const sentReplies: WhatsAppInteractiveReplyPayload[] = [];
      const app = createApiApp({
        hmacSecret: TEST_HMAC_SECRET,
        authSessionSecret: TEST_AUTH_SECRET,
        liveRpc: false,
        now: () => ANCHOR_DATE,
        adapterConfig: {
          whatsappAppSecret: TEST_WA_SECRET,
          whatsappAccessToken: 'wa-token',
          whatsappPhoneNumberId: 'wa-phone',
        },
        fetchImpl: createZeroRpcFetch(),
        sendWhatsAppReplyImpl: async (payload) => {
          sentReplies.push(payload);
          return { ok: true, status: 200, responseBody: {} };
        },
      });
      const env: ApiWorkerEnv = {
        DB: d1,
        PASILLO_WALLET_ORIGIN: walletOrigin,
        STELLAR_LIVE_RPC: 'false',
        STELLAR_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
      };

      const goldskyRes = await app.request(
        '/v1/webhooks/goldsky',
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-goldsky-secret': TEST_WEBHOOK_SECRET,
          },
          body: JSON.stringify([
            {
              event_id: 'eur-spend-1',
              network: 'arc-testnet',
              address: EVM_PINNED_CONTRACTS.networks['arc-testnet'].eurcAddress,
              from: ALICE_ARC,
              to: EXTERNAL_ARC,
              amount: '50.00',
              transaction_hash: '0xeurspend01',
              log_index: 1,
              occurred_at_ms: ANCHOR_MS,
            },
            {
              event_id: 'usd-spend-2',
              network: 'stellar-testnet',
              asset: 'USDC',
              sender_address: ALICE_STELLAR,
              recipient_address: EXTERNAL_STELLAR,
              amount_minor: '300000000',
              tx_hash: 'usdspend02',
              occurred_at_ms: ANCHOR_MS,
            },
          ]),
        },
        env
      );
      expect(goldskyRes.status).toBe(200);

      const unauthRes = await app.request('/v1/wallet/insights', {}, env);
      expect(unauthRes.status).toBe(401);

      const hmacPath = '/v1/wallet/insights?focus=spending&locale=en';
      const hmacSig = await signHmacPayload('', TEST_HMAC_SECRET, Math.floor(ANCHOR_MS / 1000), {
        envelope: {
          method: 'GET',
          path: hmacPath,
          workspaceId: DEMO_WORKSPACE_ID,
          actorId: 'cust_alice',
          scope: 'personal',
        },
      });
      const hmacRes = await app.request(
        hmacPath,
        {
          headers: {
            [HARNESS_SIGNATURE_HEADER]: hmacSig.header,
            'x-workspace-id': DEMO_WORKSPACE_ID,
            'x-actor-id': 'cust_alice',
            'x-harness-scope': 'personal',
          },
        },
        env
      );
      expect(hmacRes.status).toBe(200);
      const hmacBody = (await hmacRes.json()) as {
        ok: boolean;
        walletLinked: boolean;
        focus: string;
        insights: {
          current7d: { netSpendingUsdCents: number };
          fxNormalization: { status: string; unquotedCurrencies: string[] };
        };
        uiSpec: { blocks: Array<{ type: string; unquotedNote?: string }> };
        whatsappCard: string;
      };
      expect(hmacBody.ok).toBe(true);
      expect(hmacBody.walletLinked).toBe(true);
      expect(hmacBody.focus).toBe('spending');
      expect(hmacBody.insights.current7d.netSpendingUsdCents).toBe(3_000);
      expect(hmacBody.insights.fxNormalization).toEqual({
        status: 'partial_unquoted',
        unquotedCurrencies: ['EUR'],
      });
      expect(hmacBody.uiSpec.blocks[0]?.type).toBe('WalletInsightsCard');
      expect(hmacBody.uiSpec.blocks[0]?.unquotedNote).toContain('EUR');
      expect(hmacBody.whatsappCard).toContain('*Weekly summary*');

      const strictPath = '/v1/wallet/insights?strictUsd=true';
      const strictSig = await signHmacPayload('', TEST_HMAC_SECRET, Math.floor(ANCHOR_MS / 1000), {
        envelope: {
          method: 'GET',
          path: strictPath,
          workspaceId: DEMO_WORKSPACE_ID,
          actorId: 'cust_alice',
          scope: 'personal',
        },
      });
      const strictRes = await app.request(
        strictPath,
        {
          headers: {
            [HARNESS_SIGNATURE_HEADER]: strictSig.header,
            'x-workspace-id': DEMO_WORKSPACE_ID,
            'x-actor-id': 'cust_alice',
            'x-harness-scope': 'personal',
          },
        },
        env
      );
      expect(strictRes.status).toBe(503);
      const strictBody = (await strictRes.json()) as { ok: boolean; code: string };
      expect(strictBody.ok).toBe(false);
      expect(strictBody.code).toBe('PROVIDER_NOT_CONFIGURED');

      const bearer = await testMcpToken(
        d1Store,
        {
          sub: 'cust_alice',
          workspaceId: DEMO_WORKSPACE_ID,
          scope: 'personal',
          readOnly: true,
        },
        TEST_AUTH_SECRET,
        Math.floor(ANCHOR_MS / 1000)
      );
      const bearerRes = await app.request(
        '/v1/wallet/insights?focus=savings&locale=es',
        {
          headers: { authorization: `Bearer ${bearer.token}` },
        },
        env
      );
      expect(bearerRes.status).toBe(200);
      const bearerBody = (await bearerRes.json()) as { ok: boolean; focus: string };
      expect(bearerBody.ok).toBe(true);
      expect(bearerBody.focus).toBe('savings');

      const loginBody = JSON.stringify({
        entry: [
          {
            changes: [
              {
                value: {
                  messages: [
                    {
                      id: 'wamid.login.insights.1',
                      type: 'text',
                      text: { body: 'Pasillo login en' },
                      timestamp: String(Math.floor(ANCHOR_MS / 1000)),
                      from: '593991111111',
                    },
                  ],
                },
              },
            ],
          },
        ],
      });
      const waWebhookRes = await app.request(
        '/v1/channels/whatsapp/webhook',
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-hub-signature-256': await signWhatsAppPayload(loginBody, TEST_WA_SECRET),
          },
          body: loginBody,
        },
        env
      );
      expect(waWebhookRes.status).toBe(200);
      const loginCode = sentReplies[0]?.text?.body.match(/[0-9A-F]{16}/)?.[0];
      expect(loginCode).toBeTruthy();

      const redeemRes = await app.request(
        '/v1/wallet/session',
        {
          method: 'POST',
          headers: {
            origin: walletOrigin,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ code: loginCode }),
        },
        env
      );
      expect(redeemRes.status).toBe(200);
      const sessionCookie = redeemRes.headers.get('set-cookie')!.split(';')[0]!;
      expect(sessionCookie).toMatch(/^__Host-pasillo-wallet=[0-9a-f]{64}$/);

      const cookieRes = await app.request(
        '/v1/wallet/insights?tzOffsetMinutes=-300',
        {
          headers: { cookie: sessionCookie },
        },
        env
      );
      expect(cookieRes.status).toBe(200);
      const cookieBody = (await cookieRes.json()) as {
        ok: boolean;
        walletLinked: boolean;
        insights: { tzOffsetMinutes: number };
      };
      expect(cookieBody.ok).toBe(true);
      expect(cookieBody.walletLinked).toBe(true);
      expect(cookieBody.insights.tzOffsetMinutes).toBe(-300);

      const persistedEur = (
        await d1Store.listWalletCashflowEvents({
          customerId: 'cust_alice',
          fromMs: ANCHOR_MS - DAY_MS,
          toMs: ANCHOR_MS + DAY_MS,
        })
      ).find((e) => e.txHash === '0xeurspend01');
      expect(persistedEur?.amountUsdCents).toBeNull();
      expect(persistedEur?.fxSource).toBe('unquoted');

      let invalidRate = true;
      const quoteRequests: unknown[] = [];
      const liveFxApp = createApiApp({
        hmacSecret: TEST_HMAC_SECRET,
        authSessionSecret: TEST_AUTH_SECRET,
        liveRpc: false,
        now: () => ANCHOR_DATE,
        fxService: {
          async fetch(input, init) {
            const request = await new Request(input, init).json();
            quoteRequests.push(request);
            return Response.json({
              ok: true,
              quote: {
                providerId: 'arc-dex',
                chainId: 5042002,
                settlementNetwork: 'arc-testnet',
                fromAsset: 'EURC',
                toAsset: 'USDC',
                fromAmount: '50',
                toAmount: '55.00',
                rate: invalidRate ? '1.10oops' : '1.10',
                expiresAt: new Date(ANCHOR_MS + 60_000).toISOString(),
              },
            });
          },
        },
      });
      const readWithQuote = () =>
        liveFxApp.request(
          strictPath,
          {
            headers: {
              [HARNESS_SIGNATURE_HEADER]: strictSig.header,
              'x-workspace-id': DEMO_WORKSPACE_ID,
              'x-actor-id': 'cust_alice',
              'x-harness-scope': 'personal',
            },
          },
          env
        );
      expect((await readWithQuote()).status).toBe(503);
      invalidRate = false;
      const liveStrictRes = await readWithQuote();
      expect(quoteRequests[0]).toMatchObject({
        chainId: 5042002,
        fromAsset: 'EURC',
        toAsset: 'USDC',
        fromAmount: '50.00',
      });
      expect(liveStrictRes.status).toBe(200);
      const liveStrictBody = (await liveStrictRes.json()) as {
        insights: {
          current7d: { netSpendingUsdCents: number };
          fxNormalization: { status: string; unquotedCurrencies: string[] };
        };
      };
      expect(liveStrictBody.insights.fxNormalization).toEqual({
        status: 'complete',
        unquotedCurrencies: [],
      });
      expect(liveStrictBody.insights.current7d.netSpendingUsdCents).toBe(8_500);

      const persistedEurAfterLiveRead = (
        await d1Store.listWalletCashflowEvents({
          customerId: 'cust_alice',
          fromMs: ANCHOR_MS - DAY_MS,
          toMs: ANCHOR_MS + DAY_MS,
        })
      ).find((e) => e.txHash === '0xeurspend01');
      expect(persistedEurAfterLiveRead?.amountUsdCents).toBeNull();
      expect(persistedEurAfterLiveRead?.fxSource).toBe('unquoted');
    } finally {
      close();
    }
  });

  test('MCP execute_read wallet.get_spending_and_savings and resources/read ui://pasillo/wallet-insights return live insights, _meta.ui.resourceUri, and HTML MCP App', async () => {
    const store = createMemoryHarnessStore();
    await seedWallets(store);
    const app = createApiApp({
      store,
      hmacSecret: TEST_HMAC_SECRET,
      authSessionSecret: TEST_AUTH_SECRET,
      liveRpc: false,
      now: () => ANCHOR_DATE,
      fetchImpl: createZeroRpcFetch(),
    });
    const env: ApiWorkerEnv = {
      STELLAR_LIVE_RPC: 'false',
      STELLAR_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
    };

    await app.request(
      '/v1/webhooks/goldsky',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goldsky-secret': TEST_WEBHOOK_SECRET,
        },
        body: JSON.stringify([
          {
            event_id: 'mcp-in-1',
            network: 'stellar-testnet',
            asset: 'USDC',
            sender_address: EXTERNAL_STELLAR,
            recipient_address: ALICE_STELLAR,
            amount_minor: '4000000000',
            tx_hash: 'mcpin0001',
            occurred_at_ms: ANCHOR_MS - DAY_MS,
          },
          {
            event_id: 'mcp-out-2',
            network: 'stellar-testnet',
            asset: 'USDC',
            sender_address: ALICE_STELLAR,
            recipient_address: EXTERNAL_STELLAR,
            amount_minor: '1000000000',
            tx_hash: 'mcpout0002',
            occurred_at_ms: ANCHOR_MS,
          },
        ]),
      },
      env
    );

    const bearer = await testMcpToken(
      store,
      {
        sub: 'cust_alice',
        workspaceId: DEMO_WORKSPACE_ID,
        scope: 'personal',
        readOnly: true,
      },
      TEST_AUTH_SECRET,
      Math.floor(ANCHOR_MS / 1000)
    );

    const toolRes = await app.request(
      '/mcp',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${bearer.token}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'execute_read',
            arguments: {
              tool: 'wallet.get_spending_and_savings',
              argsJson: JSON.stringify({ tzOffsetMinutes: -300, focus: 'overview', locale: 'en' }),
            },
          },
        }),
      },
      env
    );
    expect(toolRes.status).toBe(200);
    const toolJson = (await toolRes.json()) as {
      result: {
        isError: boolean;
        _meta?: { ui?: { resourceUri?: string } };
        content: Array<{ text: string }>;
      };
    };
    expect(toolJson.result.isError).toBe(false);
    expect(toolJson.result['_meta']).toEqual({
      ui: { resourceUri: 'ui://pasillo/wallet-insights' },
    });
    const payload = JSON.parse(toolJson.result.content[0]!.text) as {
      walletLinked: boolean;
      weeklySpendingCents: number;
      savingsRatePct: number;
      uiSpec: { blocks: Array<{ type: string }> };
      whatsappCard: string;
    };
    expect(payload.walletLinked).toBe(true);
    expect(payload.weeklySpendingCents).toBe(10_000);
    expect(payload.savingsRatePct).toBe(75);
    expect(payload.uiSpec.blocks[0]?.type).toBe('WalletInsightsCard');
    expect(payload.whatsappCard).toContain('$100.00');

    const htmlRes = await app.request(
      '/mcp',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${bearer.token}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'resources/read',
          params: {
            uri: 'ui://pasillo/wallet-insights?tzOffsetMinutes=-300&focus=overview&locale=es',
          },
        }),
      },
      env
    );
    expect(htmlRes.status).toBe(200);
    const htmlJson = (await htmlRes.json()) as {
      result: { contents: Array<{ mimeType: string; text: string }> };
    };
    expect(htmlJson.result.contents[0]?.mimeType).toBe(MCP_APP_HTML_MIME_TYPE);
    expect(htmlJson.result.contents[0]?.text).toContain('data-block-type="WalletInsightsCard"');
    expect(htmlJson.result.contents[0]?.text).toContain('Gastos y Ahorro');

    const jsonRes = await app.request(
      '/mcp',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${bearer.token}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'resources/read',
          params: { uri: 'pasillo://wallet/insights?focus=savings&locale=en' },
        }),
      },
      env
    );
    expect(jsonRes.status).toBe(200);
    const jsonResource = (await jsonRes.json()) as {
      result: { contents: Array<{ mimeType: string; text: string }> };
    };
    expect(jsonResource.result.contents[0]?.mimeType).toBe('application/json');
    const parsedResource = JSON.parse(jsonResource.result.contents[0]!.text) as {
      walletLinked: boolean;
      focus: string;
      insights: { current7d: { savingsRateBps: number } };
    };
    expect(parsedResource.walletLinked).toBe(true);
    expect(parsedResource.focus).toBe('savings');
    expect(parsedResource.insights.current7d.savingsRateBps).toBe(7_500);
  });

  test('approval execution records withdrawal, cash-out and refund and blocks an unverified swap', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    let pushBeforeReturn = false;
    let receiptLookups = 0;
    const stellarAdapter = createMockStellarAdapter(ANCHOR_NOW, async (hash, ledger) => {
      if (!pushBeforeReturn) return false;
      await pushWithdrawal(hash, ledger, '100000007');
      return true;
    });
    const app = serviceClient({
      store,
      hmacSecret: TEST_HMAC_SECRET,
      approvalPublicUrl: APPROVAL_ORIGIN,
      approvalRpId: APPROVAL_RP_ID,
      stellarAdapter,
      fetchImpl: savingsRpc({
        receipt: () =>
          ++receiptLookups === 1
            ? {
                owner: merchantAcc.address,
                action: 'withdraw',
                amount: 600_000_000n,
                ledger: 6_500_001,
              }
            : null,
      }),
      now: ANCHOR_NOW,
    });
    const env: ApiWorkerEnv = {
      STELLAR_SAVINGS_VAULTS: 'defindex-usdc-testnet',
      STELLAR_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
    };
    async function pushWithdrawal(
      hash: string,
      ledger: number,
      amountMinor: string,
      removed = false
    ) {
      const response = await app.request(
        '/v1/webhooks/goldsky',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goldsky-secret': TEST_WEBHOOK_SECRET },
          body: JSON.stringify([
            {
              network: 'stellar-testnet',
              asset: 'USDC',
              tx_hash: hash,
              log_index: 7,
              ledger,
              sender_address: DEFINDEX_VAULT,
              recipient_address: merchantAcc.address,
              amount_minor: amountMinor,
              occurred_at_ms: ANCHOR_MS,
              removed,
            },
          ]),
        },
        env
      );
      expect(response.status).toBe(200);
    }

    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );
    const regRes = await app.request(
      '/v1/accounts/register',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          customerId: 'cust_merchant_1',
          workspaceId: DEMO_WORKSPACE_ID,
          displayName: 'Merchant One',
          family: 'stellar',
          network: 'stellar-testnet',
          passkey: {
            credentialId: 'cred_merchant_1',
            publicKeySpkiBase64Url: spki,
            rpId: APPROVAL_RP_ID,
            counter: 0,
          },
        }),
      },
      env
    );
    expect(regRes.status).toBe(201);
    const { account: merchantAcc } = (await regRes.json()) as {
      account: import('@stellar-whatsapp/wallet-core').WalletAccountRecord;
    };
    await store.upsertCustomerWallet({
      ...(await store.getCustomerWallet('cust_merchant_1'))!,
      stellarDeployed: true,
    });

    await store.upsertCustomerWallet({
      customerId: 'cust_payer_1',
      workspaceId: DEMO_WORKSPACE_ID,
      whatsappUserId: '593993333333',
      displayName: 'Payer One',
      stellarNetwork: 'stellar-testnet',
      stellarAddress: ALICE_STELLAR,
      stellarDeployed: true,
      arcNetwork: 'arc-testnet',
      arcAddress: ALICE_ARC,
      arcDeployed: true,
      passkeyCredentialId: 'cred_payer_1',
      passkeyPublicKeySpki: 'spki_payer_1',
      passkeyRpId: APPROVAL_RP_ID,
      passkeyCounter: 1,
      holdings: [],
    });

    const charge = await store.createMerchantCharge({
      id: 'mchg_passkey_ref_1',
      workspaceId: DEMO_WORKSPACE_ID,
      merchantCustomerId: 'cust_merchant_1',
      mode: 'dynamic_qr',
      concept: 'Panaderia',
      currency: 'USD',
      amountCents: 3_500,
      fixedAmount: true,
      stellarUri: 'web+stellar:pay',
      payUrl: 'https://approve.pasillo.app/pay/m/mchg_passkey_ref_1',
      metadata: { network: 'stellar-testnet', destination: merchantAcc.address },
      createdAt: ANCHOR_DATE.toISOString(),
      updatedAt: ANCHOR_DATE.toISOString(),
    });
    await store.payMerchantChargeAtomic({
      id: charge.id,
      paidAmountCents: 3_500,
      payerCustomerId: 'cust_payer_1',
      payerAddress: ALICE_STELLAR,
      txHash: 'd'.repeat(64),
      nowIso: ANCHOR_DATE.toISOString(),
    });
    const refundApproval = await store.stageApproval({
      now: ANCHOR_DATE,
      workspaceId: DEMO_WORKSPACE_ID,
      createdByUserId: 'cust_merchant_1',
      actionType: 'wallet.merchant_refund',
      summary: 'Refund Panaderia',
      amountCents: 3_500,
      currency: 'USD',
      payload: {
        chargeId: charge.id,
        merchantCustomerId: charge.merchantCustomerId,
        payerAddress: ALICE_STELLAR,
        originalTxHash: 'd'.repeat(64),
      },
      sourceChannel: 'api',
    });
    await store.markMerchantChargeRefundPending(
      charge.id,
      refundApproval.id,
      ANCHOR_DATE.toISOString()
    );

    let counter = 0;
    async function runApproval(input: {
      readonly sessionKind: 'yield_withdraw' | 'cctp_convert' | 'anchor_cashout' | 'transfer';
      readonly deferred?: boolean;
      readonly recipientAddress: string;
      readonly amountCents: number;
      readonly nonce: string;
      readonly approvalId?: string;
    }) {
      const intent: CanonicalTransferIntent = {
        intentId: `int_${input.nonce}`,
        customerId: 'cust_merchant_1',
        lane: 'customer_self_custody',
        family: 'stellar',
        network: 'stellar-testnet',
        walletAddress: merchantAcc.address,
        actionKind:
          input.sessionKind === 'transfer'
            ? 'p2p_fiat_transfer'
            : input.sessionKind === 'yield_withdraw'
              ? 'yield_withdraw'
              : input.sessionKind === 'cctp_convert'
                ? 'cross_chain_cctp_rebalance'
                : 'anchor_cashout',
        asset: 'USDC',
        assetDecimals: 7,
        amountMinor: String(input.amountCents * 100_000),
        feeMinor: '0',
        displayCurrency: 'USD',
        displayAmountCents: input.amountCents,
        displayFeeCents: 0,
        recipientAddress: input.recipientAddress,
        beneficiaryId: input.approvalId === refundApproval.id ? charge.id : `ben_${input.nonce}`,
        nonce: input.nonce,
        expiresAt: new Date(ANCHOR_MS + 300_000).toISOString(),
        createdAt: ANCHOR_DATE.toISOString(),
      };
      const intentHash = await computeIntentHash(intent);
      const step =
        input.sessionKind === 'yield_withdraw'
          ? await stellarAdapter.prepareYieldVaultStep({
              account: merchantAcc,
              vaultAddress: DEFINDEX_VAULT,
              action: 'withdraw',
              amountStroops: intent.amountMinor,
              minAmountStroops: intent.amountMinor,
              nonce: intent.nonce,
              expiresAt: intent.expiresAt,
            })
          : null;
      if (input.sessionKind === 'anchor_cashout')
        await stageWithdrawalInstruction(store, intent, ANCHOR_DATE);
      const stageRes = await app.request(
        '/v1/approvals/intents',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            customerId: 'cust_merchant_1',
            workspaceId: DEMO_WORKSPACE_ID,
            ...(input.approvalId ? { approvalId: input.approvalId } : {}),
            sessionKind: input.sessionKind,
            ...(step ? { steps: [{ ...step, intentHash }] } : {}),
            ...(input.sessionKind === 'anchor_cashout'
              ? { actionMetadata: { anchorSessionId: intent.beneficiaryId } }
              : {}),
            recipientDisplayName: 'Customer',
            bankDisplayName: 'Pasillo',
            destinationCity: 'Quito, Ecuador',
            prepared: {
              intent,
              intentHash,
              unsignedPayload: step
                ? JSON.stringify({
                    scheme: 'soroban-action-bundle',
                    steps: [{ ...step, intentHash }],
                  })
                : input.sessionKind === 'cctp_convert'
                  ? '{}'
                  : (await stellarAdapter.prepareTransaction({ intent, account: merchantAcc }))
                      .unsignedPayload,
              payloadEncoding: 'soroban-auth-xdr',
              sponsorMode: 'oz-channels',
            },
            simulation: {
              ok: true,
              intentHash,
              estimatedFeeStroopsOrWei: '145000',
              sponsorAbsorbsGas: true,
              expectedBalanceDeltaMinor: `-${input.amountCents * 100_000}`,
              warnings: [],
              simulatedAt: ANCHOR_DATE.toISOString(),
            },
          }),
        },
        env
      );
      if (input.sessionKind === 'cctp_convert') {
        expect(stageRes.status).toBe(400);
        expect(await stageRes.json()).toMatchObject({ code: 'ACTION_STEPS_MISMATCH' });
        return null;
      }
      expect(stageRes.status).toBe(201);
      const staged = (await stageRes.json()) as { intentId: string; token: string };
      const prep = (await (
        await app.request(`/v1/approvals/${staged.intentId}/prepare?token=${staged.token}`, {}, env)
      ).json()) as { webAuthnChallenge: string };
      counter += 1;
      const assertion = await signPasskeyAssertion({
        privateKey: kp.privateKey,
        challenge: prep.webAuthnChallenge,
        origin: APPROVAL_ORIGIN,
        rpId: APPROVAL_RP_ID,
        signCount: counter,
      });
      const authRes = await app.request(
        `/v1/approvals/${staged.intentId}/authorize`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            token: staged.token,
            customerId: 'cust_merchant_1',
            decision: 'approved',
            passkeyProof: { credentialId: 'cred_merchant_1', ...assertion },
          }),
        },
        env
      );
      expect(authRes.status).toBe(input.deferred ? 202 : 200);
      return (await authRes.json()) as { submission: { txHash: string } };
    }

    const wd = await runApproval({
      sessionKind: 'yield_withdraw',
      recipientAddress: DEFINDEX_VAULT,
      amountCents: 6_000,
      nonce: 'nonce_wd_1',
    });
    const cctp = await runApproval({
      sessionKind: 'cctp_convert',
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.tokenMessengerMinter,
      amountCents: 8_000,
      nonce: 'nonce_cctp_1',
    });
    const cashout = await runApproval({
      sessionKind: 'anchor_cashout',
      recipientAddress: EXTERNAL_STELLAR,
      amountCents: 5_000,
      nonce: 'nonce_cashout_1',
    });
    const passkeyRefund = await runApproval({
      sessionKind: 'transfer',
      recipientAddress: ALICE_STELLAR,
      amountCents: 3_500,
      nonce: 'nonce_mrefund_1',
      approvalId: refundApproval.id,
    });

    const merchantEvents = await store.listWalletCashflowEvents({
      customerId: 'cust_merchant_1',
      fromMs: ANCHOR_MS - DAY_MS,
      toMs: ANCHOR_MS + DAY_MS,
    });
    expect(merchantEvents.find((e) => e.txHash === wd!.submission.txHash)).toMatchObject({
      kind: 'savings_withdraw',
      category: 'savings',
      provenance: 'yield_vault',
      amountUsdCents: 6_000,
    });
    expect(cctp).toBeNull();
    expect(merchantEvents.some((row) => row.kind === 'swap_neutral')).toBe(false);
    expect(merchantEvents.find((e) => e.txHash === cashout!.submission.txHash)).toMatchObject({
      kind: 'spending_outflow',
      category: 'cash_out',
      provenance: 'anchor_ramp',
      amountUsdCents: 5_000,
    });
    expect(merchantEvents.find((e) => e.txHash === passkeyRefund!.submission.txHash)).toMatchObject(
      {
        direction: 'outflow',
        kind: 'spending_outflow',
        category: 'merchant_pos',
        provenance: 'merchant_pos',
        amountUsdCents: 3_500,
      }
    );

    const payerEvents = await store.listWalletCashflowEvents({
      customerId: 'cust_payer_1',
      fromMs: ANCHOR_MS - DAY_MS,
      toMs: ANCHOR_MS + DAY_MS,
    });
    expect(payerEvents.find((e) => e.txHash === passkeyRefund!.submission.txHash)).toMatchObject({
      direction: 'inflow',
      kind: 'refund_inflow',
      category: 'merchant_pos',
      provenance: 'merchant_pos',
      amountUsdCents: 3_500,
    });

    const withdrawal = {
      sessionKind: 'yield_withdraw',
      recipientAddress: DEFINDEX_VAULT,
      amountCents: 1000,
    } as const;
    const delayed = await runApproval({ ...withdrawal, nonce: 'later', deferred: true });
    const hash = delayed!.submission.txHash;
    const check = async () => (await store.getWalletApprovalSession('int_later'))?.executionResult;
    const rows = () =>
      store.listWalletCashflowByTransaction({ network: 'stellar-testnet', txHash: hash });
    expect(await check()).toMatchObject({ status: 'submitted' });
    expect(await rows()).toEqual([]);
    expect(receiptLookups).toBe(2);
    await pushWithdrawal(hash, 6_500_004, '100000003');
    await pushWithdrawal(hash, 6_500_004, '100000003');
    expect(await check()).toMatchObject({
      status: 'approved',
      savings: { amountMinor: '100000003' },
    });
    expect(await rows()).toHaveLength(1);
    await pushWithdrawal(hash, 6_500_004, '100000003', true);
    expect(await check()).toMatchObject({ status: 'reversed' });
    expect(await rows()).toEqual([]);
    await pushWithdrawal(hash, 6_500_005, '100200003');
    expect(await check()).toMatchObject({
      status: 'approved',
      savings: { amountMinor: '100200003', amountDisplayCents: 1002 },
    });
    expect(await rows()).toMatchObject([
      { kind: 'savings_withdraw', amountMinor: '100200003', referenceId: 'int_later' },
    ]);
    expect(receiptLookups).toBe(2);
    pushBeforeReturn = true;
    const early = await runApproval({ ...withdrawal, nonce: 'early' });
    expect(
      await store.listWalletCashflowByTransaction({
        network: 'stellar-testnet',
        txHash: early!.submission.txHash,
      })
    ).toMatchObject([{ kind: 'savings_withdraw', amountMinor: '100000007', logIndex: 7 }]);
    expect((await store.getWalletApprovalSession('int_early'))?.executionResult).toMatchObject({
      status: 'approved',
      savings: { amountMinor: '100000007' },
    });
    expect(await store.listYieldPositions('cust_merchant_1')).toEqual([]);
    expect(receiptLookups).toBe(2);
  });
});
