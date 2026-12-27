import { applyReceiptStatus } from '../whatsapp-receipts';
import { chargeView } from '../wallet/overview';
import { enableReceipts } from '../testing/receipts';
import { describe, expect, test } from 'bun:test';
import {
  Account,
  Asset,
  BASE_FEE,
  Keypair,
  Operation,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { computeIntentHash } from '@stellar-whatsapp/wallet-core';
import {
  buildUsdcSacTransferHostFunction,
  getStellarNetworkContracts,
} from '@stellar-whatsapp/wallet-stellar';
import {
  createD1HarnessStore,
  createMemoryHarnessStore,
  ensureD1Schema,
  type HarnessStore,
  type MerchantChargeRecord,
} from '@stellar-whatsapp/db';
import type { CanonicalTransferIntent } from '@stellar-whatsapp/wallet-core';
import { createSqliteBackedD1Shim } from '../../../../packages/db/src/d1-test-shim';
import { createApiApp } from '../app';
import { processGoldskyCashflowWebhookBatch } from '../cashflow';
import { createMerchantLedger, ledgerMerchant } from './ledger.fixture';
import { createMerchantApp, createWalletMerchantCharge, stageWalletMerchantRefund } from './routes';

async function fixture(liveRpc = true) {
  const store = createMemoryHarnessStore();
  const ledger = createMerchantLedger();
  const app = createMerchantApp({
    store,
    liveRpc,
    requireAuth: false,
    defaultDestinationAddress: ledgerMerchant.publicKey(),
    fetchImpl: ledger.fetchImpl,
  });
  const charge = await store.createMerchantCharge({
    id: 'mchg_proof',
    mode: 'dynamic_qr',
    merchantCustomerId: 'merchant',
    workspaceId: 'merchant_ws',
    concept: 'Panadería',
    currency: 'USD',
    amountCents: 1350,
    stellarUri: '',
    payUrl: '/pay/m/mchg_proof',
    metadata: { network: 'stellar-testnet', destination: ledgerMerchant.publicKey() },
  });
  const pay = (txHash: string, extras: Record<string, unknown> = {}) =>
    app.request('/v1/merchant/charges/' + charge.id + '/pay', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ txHash, ...extras }),
    });
  return { store, ledger, charge, pay };
}
describe('Merchant receipt matching', () => {
  test('disabling live settlement cannot turn a supplied hash into a paid charge', async () => {
    const { pay, store, charge } = await fixture(false);
    expect((await pay('a'.repeat(64))).status).toBe(503);
    expect((await store.getMerchantCharge(charge.id))?.status).toBe('open');
  });
  test('a short memo only settles a pre-existing QR that actually advertised it', async () => {
    const { store, ledger } = await fixture();
    const app = createMerchantApp({
      store,
      liveRpc: true,
      requireAuth: false,
      fetchImpl: ledger.fetchImpl,
    });
    const memo = '12345678-abc';
    const charge = await store.createMerchantCharge({
      id: 'mchg_' + memo,
      mode: 'dynamic_qr',
      merchantCustomerId: 'merchant',
      workspaceId: 'merchant_ws',
      concept: 'Panadería',
      currency: 'USD',
      amountCents: 1350,
      stellarUri: 'web+stellar:pay?memo=' + memo,
      payUrl: '/pay/m/mchg_' + memo,
      metadata: { network: 'stellar-testnet', destination: ledgerMerchant.publicKey() },
    });
    const pay = (memo: string) =>
      app.request('/v1/merchant/charges/' + charge.id + '/pay', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ txHash: ledger.transfer(charge, { memo }) }),
      });
    expect((await pay(memo.slice(0, -1))).status).toBe(422);
    expect((await pay(memo)).status).toBe(200);
    expect((await store.getMerchantCharge(charge.id))?.status).toBe('paid');
  });
  test('checks exact signed envelope, memo, amount, operation count, payer, asset, issuer and network', async () => {
    const { pay, store, charge, ledger } = await fixture();
    const other = Keypair.random().publicKey();
    for (const args of [
      { memo: 'mchg_other' },
      { timestamp: '2000-01-01T00:00:00.000Z' },
      { currency: 'EUR' },
      { amountCents: 1349 },
      { issuer: other },
      { destination: other },
      { network: 'stellar-mainnet' as const },
      { successful: false },
      { extraPayment: true },
    ]) {
      expect((await pay(ledger.transfer(charge, args))).status).toBe(422);
    }
    const missingTime = ledger.transfer(charge);
    delete ledger.receipts.get(missingTime)!['created_at'];
    expect((await pay(missingTime)).status).toBe(422);
    const hash = ledger.transfer(charge);
    expect((await pay(hash, { payerAddress: other })).status).toBe(422);
    expect((await pay(hash, { payerCustomerId: 'unverified' })).status).toBe(422);
    ledger.receipts.set('a'.repeat(64), { ...ledger.receipts.get(hash)!, hash: 'a'.repeat(64) });
    expect((await pay('a'.repeat(64))).status).toBe(422);
    expect((await store.getMerchantCharge(charge.id))?.status).toBe('open');
    const response = await pay(hash.toUpperCase());
    expect(response.status).toBe(200);
    expect(((await response.json()) as { charge: MerchantChargeRecord }).charge).toMatchObject({
      status: 'paid',
      txHash: hash,
      payerAddress: ledger.payer.publicKey(),
      payerCustomerId: null,
    });
  });
});

const network = 'stellar-testnet';
async function linked(store: HarnessStore, reusable = false) {
  const ledger = createMerchantLedger();
  const notices: string[] = [];
  const now = () => new Date();
  const app = createMerchantApp({
    store,
    now,
    fetchImpl: ledger.fetchImpl,
    liveRpc: true,
    sendWhatsAppReceiptImpl: async ({ body }) => {
      notices.push(body);
      return { ok: true, status: 200, messageId: 'wamid.receipt', responseBody: {} };
    },
  });
  const merchant = ledgerMerchant.publicKey(),
    buyer = ledger.payer.publicKey();
  for (const [id, address] of [
    ['buyer', buyer],
    ['merchant', merchant],
  ] as const) {
    await store.upsertCustomerWallet({
      customerId: id,
      workspaceId: 'ws_' + id,
      whatsappUserId: id === 'buyer' ? '15555550101' : '15555550102',
      displayName: id,
      stellarAddress: address,
      stellarNetwork: network,
      stellarDeployed: true,
      arcNetwork: 'arc-testnet',
      arcAddress: '0x' + (id === 'buyer' ? '1' : '2').repeat(40),
      arcDeployed: false,
      passkeyCredentialId: 'key_' + id,
      passkeyPublicKeySpki: 'passkey-spki',
      passkeyRpId: 'pos.example',
      passkeyCounter: 0,
      holdings: [],
    });
    await enableReceipts(store, id);
  }
  const { charge } = await createWalletMerchantCharge({
    store,
    customerId: 'merchant',
    origin: 'https://pos.example',
    mode: reusable ? 'static_qr' : 'dynamic_qr',
    amountCents: reusable ? null : 1234,
    concept: 'Café',
    currency: 'USD',
    now: now(),
  });
  const request = async (id: string, approvalId: string | null = null) => {
    const customerId = approvalId ? 'merchant' : 'buyer';
    const intent: CanonicalTransferIntent = {
      intentId: id,
      customerId,
      lane: 'customer_self_custody',
      actionKind: 'p2p_fiat_transfer',
      family: 'stellar',
      network,
      walletAddress: approvalId ? merchant : buyer,
      recipientAddress: approvalId ? buyer : merchant,
      asset: 'USDC',
      assetDecimals: 7,
      beneficiaryId: charge.id,
      amountMinor: '123400000',
      feeMinor: '0',
      displayCurrency: 'USD',
      displayAmountCents: 1234,
      displayFeeCents: 0,
      nonce: id,
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      createdAt: now().toISOString(),
    };
    const actionMetadata = approvalId ? {} : { merchantChargeId: charge.id };
    const intentHash = await computeIntentHash(intent);
    const record = await store.saveWalletApprovalSession({
      intentId: id,
      approvalId,
      workspaceId: 'ws_' + customerId,
      customerId,
      sessionKind: 'transfer',
      tokenHash: 'token_' + id,
      channelThreadId: null,
      recipientDisplayName: 'Café',
      bankDisplayName: 'Pasillo',
      destinationCity: '',
      prepared: {
        intent,
        intentHash,
        actionMetadata,
        unsignedPayload: 'submitted',
        payloadEncoding: 'soroban-auth-xdr',
        sponsorMode: 'oz-channels',
      },
      simulation: {
        ok: true,
        intentHash,
        estimatedFeeStroopsOrWei: '100',
        sponsorAbsorbsGas: true,
        expectedBalanceDeltaMinor: '-' + intent.amountMinor,
        warnings: [],
        simulatedAt: intent.createdAt,
      },
      steps: [],
      executionResult: null,
      consumedAt: null,
      expiresAt: intent.expiresAt,
    });
    return { record, intent, actionMetadata, intentHash };
  };
  const batch = (payload: unknown[]) =>
    processGoldskyCashflowWebhookBatch({
      store,
      payload,
      onTransfer: app.onTransfer,
      onRemoval: app.onRemoval,
    });
  const row = (hash: string, refund = false, ledger = 200) => ({
    network,
    asset: 'USDC',
    sender_address: refund ? merchant : buyer,
    recipient_address: refund ? buyer : merchant,
    amount_minor: '123400000',
    tx_hash: hash,
    log_index: 9,
    block_number: ledger,
    occurred_at_ms: Date.now(),
  });
  return { app, charge, request, notices, ledger, batch, row };
}

for (const backend of ['memory', 'd1'] as const) {
  for (const leg of ['payment', 'reusable', 'refund'] as const) {
    const scenarios = [
      'rpt',
      'rtp',
      'ptr',
      'trp',
      'prt',
      'tpr',
      'occupied',
      'interrupted',
      'wrong amount',
    ];
    test.each(scenarios)(
      backend + ' ' + leg + ' follows a proven fee bump, event order %s',
      async (order) => {
        const db = createSqliteBackedD1Shim();
        try {
          await ensureD1Schema(db.d1);
          const store =
            backend === 'memory' ? createMemoryHarnessStore() : createD1HarnessStore(db.d1);
          const { app, charge, request } = await linked(store, leg === 'reusable');
          const isRefund = leg === 'refund';
          let approvalId: string | null = null;
          if (isRefund) {
            const original = await request('intent_sale');
            expect(await app.reserve(original)).toBe(true);
            expect(
              await app.confirm({
                ...original,
                submission: {
                  network,
                  status: 'confirmed',
                  txHash: '5'.repeat(64),
                  ledgerOrBlock: 189,
                },
              })
            ).toBeTruthy();
            const { approval } = await stageWalletMerchantRefund({
              store,
              customerId: 'merchant',
              chargeId: charge.id,
            });
            approvalId = approval.id;
          }
          const signed = await request('intent_bump', approvalId);
          expect(await app.reserve(signed)).toBe(true);
          const { record, intent, intentHash } = signed;
          const { intentId, tokenHash } = record;
          const at = new Date().toISOString();
          expect(
            await store.consumeWalletApprovalSession({ intentId, tokenHash, nowIso: at })
          ).toBeTruthy();
          if (approvalId)
            await store.decideApproval({
              workspaceId: 'ws_merchant',
              approvalId,
              actorUserId: 'merchant',
              decision: 'approved',
            });
          const sponsor = Keypair.random(),
            feeAccount = Keypair.random();
          const net = getStellarNetworkContracts(network);
          const contract = new Asset('USDC', net.usdcClassicIssuer).contractId(
            net.networkPassphrase
          );
          const from = intent.walletAddress,
            to = intent.recipientAddress!;
          const inner = new TransactionBuilder(new Account(sponsor.publicKey(), '2'), {
            fee: BASE_FEE,
            networkPassphrase: net.networkPassphrase,
          })
            .addOperation(
              Operation.invokeHostFunction({
                func: buildUsdcSacTransferHostFunction({
                  tokenContract: contract,
                  fromAddress: from,
                  toAddress: to,
                  amountStroops: intent.amountMinor,
                }),
                auth: [],
              })
            )
            .setTimeout(90)
            .build();
          inner.sign(sponsor);
          const txHash = Buffer.from(inner.hash()).toString('hex');
          const outer = TransactionBuilder.buildFeeBumpTransaction(
            feeAccount.publicKey(),
            '300',
            inner,
            net.networkPassphrase
          );
          outer.sign(feeAccount);
          const nextHash = Buffer.from(outer.hash()).toString('hex');
          const submission = {
            network,
            status: 'confirmed',
            txHash,
            ledgerOrBlock: 200,
            intentId,
            intentHash,
            submittedAt: at,
          };
          const settled = await app.confirm({ ...signed, submission });
          expect(settled?.status).toBe(isRefund ? 'refunded' : 'paid');
          const id = settled!.id;
          if (leg === 'reusable') expect(id).not.toEqual(charge.id);
          const key = isRefund ? 'refundTxHash' : 'txHash';
          await store.updateWalletApprovalSessionExecution(intentId, {
            network,
            status: 'approved',
            txHash,
            blockOrLedger: 200,
            submission,
          });
          const ledger = order.startsWith('r') ? 200 : 201;
          const api = createApiApp({
            store,
            liveRpc: false,
            sendWhatsAppReceiptImpl: async () => ({
              ok: true,
              status: 200,
              messageId: 'wamid.' + crypto.randomUUID(),
              responseBody: {},
            }),
            fetchImpl: Object.assign(
              async (url: RequestInfo | URL) => {
                if (String(url).endsWith('/transactions/' + nextHash))
                  return Response.json({
                    successful: true,
                    hash: nextHash,
                    ledger,
                    envelope_xdr: outer.toXDR(),
                  });
                throw Error('Unexpected request');
              },
              { preconnect: fetch.preconnect }
            ),
          });
          const env = {
            STELLAR_WEBHOOK_SECRET: 'stellar-receipt-test',
            STELLAR_NETWORK: network,
            STELLAR_RECEIPT_ACCOUNTS: sponsor.publicKey(),
          };
          let failure = false;
          const push = async (body: object) => {
            const res = await api.request(
              '/v1/webhooks/stellar-events',
              {
                method: 'POST',
                headers: {
                  'content-type': 'application/json',
                  'x-webhook-secret': env.STELLAR_WEBHOOK_SECRET,
                },
                body: JSON.stringify(body),
              },
              env
            );
            if (failure) expect(res.status).toBeGreaterThanOrEqual(500);
            else expect(res.status, await res.text()).toBe(200);
          };
          const transfer = (hash: string, removed = false, extra = {}) =>
            push({
              network,
              events: [
                {
                  txHash: hash,
                  contractId: contract,
                  asset: 'USDC',
                  from,
                  to,
                  amountMinor: intent.amountMinor,
                  logIndex: hash === nextHash ? 4 : 0,
                  ledger: hash === nextHash ? ledger : 200,
                  ledgerHash: (hash === nextHash ? 'f' : 'e').repeat(64),
                  removed,
                  ...extra,
                },
              ],
            });
          const events = {
            r: () => transfer(txHash, true),
            p: () =>
              push({
                kind: 'stellar_tx',
                network,
                transaction_hash: nextHash,
                inner_transaction_hash: txHash,
                account: sponsor.publicKey(),
                fee_account: feeAccount.publicKey(),
                successful: true,
                ledger_sequence: ledger,
                ledger_hash: 'f'.repeat(64),
                _gs_op: 'i',
              }),
            t: () => transfer(nextHash),
          };
          await transfer(txHash);
          await transfer(txHash, true, { logIndex: 3 });
          expect((await store.getMerchantCharge(id))?.[key]).toBe(txHash);
          if (order === 'occupied' || order === 'wrong amount') {
            await events.r();
            if (order === 'occupied') {
              const competing = await request('other_owner');
              await store.consumeWalletApprovalSession({
                intentId: 'other_owner',
                tokenHash: competing.record.tokenHash,
                nowIso: at,
                executionResult: { status: 'approved', network, txHash: nextHash },
              });
              await events.t();
            } else await transfer(nextHash, false, { amountMinor: '10000000' });
            await events.p();
            expect(await store.getMerchantCharge(id)).toMatchObject({
              [key]: txHash,
              status: isRefund ? 'refund_pending' : 'reversed',
            });
            expect((await store.getWalletApprovalSession(intentId))?.executionResult).toMatchObject(
              { status: 'reversed', txHash }
            );
            expect(
              (await store.listWalletCashflowByTransaction({ network, txHash: nextHash })).some(
                (r) => r.referenceId === id
              )
            ).toBe(false);
            return;
          }
          if (order === 'interrupted') {
            await events.r();
            await events.t();
            const transition = store.transitionMerchantReceipt;
            let hit = false;
            store.transitionMerchantReceipt = async (e) => {
              if (e.kind === 'observe' && e.txHash === nextHash && !hit) {
                hit = true;
                throw new Error('Projection interrupted');
              }
              return transition(e);
            };
            failure = true;
            await events.p();
            failure = false;
            expect(hit).toBe(true);
            expect((await store.getMerchantCharge(id))?.[key]).toBe(nextHash);
            await events.p();
          } else for (const op of order) await events[op as keyof typeof events]();
          const check = async () => {
            expect(await store.getMerchantCharge(id)).toMatchObject({
              [key]: nextHash,
              status: isRefund ? 'refunded' : 'paid',
              paidAt: settled!.paidAt,
              refundedAt: settled!.refundedAt,
            });
            expect((await store.getWalletApprovalSession(intentId))?.executionResult).toMatchObject(
              {
                status: 'approved',
                txHash: nextHash,
                logIndex: 4,
                submission: { txHash: nextHash, intentId, intentHash },
              }
            );
            expect(await store.walletSpendSince(record.customerId, new Date(0).toISOString())).toBe(
              1234
            );
            expect(await store.listWalletCashflowByTransaction({ network, txHash })).toHaveLength(
              0
            );
            const rows = await store.listWalletCashflowByTransaction({ network, txHash: nextHash });
            expect(rows).toHaveLength(2);
            for (const row of rows)
              expect(row).toMatchObject({
                logIndex: 4,
                referenceId: id,
                provenance: 'merchant_pos',
              });
            if (leg === 'reusable')
              expect(
                (await store.listMerchantCharges(charge.workspaceId, {})).filter(
                  (c) => c.parentStaticChargeId === charge.id
                )
              ).toHaveLength(1);
          };
          await check();
          await events.p();
          await events.r();
          await events.t();
          await check();
        } finally {
          db.close();
        }
      }
    );
  }

  test.each(['unused', 'orphan', 'consumed', 'uncertain', 'live', 'reserved', 'reversed'] as const)(
    backend + ' refund restaging guards the %s attempt',
    async (scenario) => {
      const db = createSqliteBackedD1Shim();
      try {
        await ensureD1Schema(db.d1);
        const store =
          backend === 'memory' ? createMemoryHarnessStore() : createD1HarnessStore(db.d1);
        const { app, charge, ledger, row, batch, request } = await linked(store);
        const txHash = ledger.transfer(charge, { ledger: 200 });
        await batch([row(txHash)]);
        const start = new Date();
        const stage = (now: Date) =>
          stageWalletMerchantRefund({ store, customerId: 'merchant', chargeId: charge.id, now });
        const { approval } = await stage(start);
        const later = new Date(Date.parse(approval.expiresAt) + 10);
        if (scenario !== 'orphan') {
          const original = await request('first_refund', approval.id);
          const { record } = original;
          const consume = (nowIso: string) =>
            store.consumeWalletApprovalSession({
              intentId: record.intentId,
              tokenHash: record.tokenHash,
              nowIso,
              executionResult:
                scenario === 'uncertain' ? { status: 'broadcast_uncertain' } : undefined,
            });
          if (scenario === 'consumed' || scenario === 'uncertain')
            expect(await consume(start.toISOString())).toBeTruthy();
          if (scenario === 'reserved') expect(await app.reserve(original)).toBe(true);
          if (scenario === 'live')
            await store.saveWalletApprovalSession({
              ...record,
              expiresAt: new Date(later.getTime() + 1000).toISOString(),
            });
          if (scenario === 'reversed') await batch([{ ...row(txHash), _gs_op: 'd' }]);
          if (scenario === 'unused') expect(await consume(record.expiresAt)).toBeNull();
        }
        await expect(stage(start)).rejects.toThrow('CHARGE_NOT_REFUNDABLE');
        const results = await Promise.allSettled([stage(later), stage(later)]);
        const allowed = scenario === 'unused' || scenario === 'orphan';
        const approved = results.filter((r) => r.status === 'fulfilled');
        expect(approved).toHaveLength(allowed ? 1 : 0);
        expect((await store.getPendingApproval(approval.id))?.status).toBe(
          allowed ? 'cancelled' : 'pending'
        );
        const current = await store.getMerchantCharge(charge.id);
        expect(current?.refundApprovalId).toBe(approved[0]?.value.approval.id ?? approval.id);
        if (allowed) {
          expect(
            (await store.listPendingApprovals('ws_merchant', 'pending')).map((a) => a.id)
          ).toEqual([current!.refundApprovalId!]);
          if (scenario === 'unused')
            expect(
              await store.consumeWalletApprovalSession({
                intentId: 'first_refund',
                tokenHash: 'token_first_refund',
                nowIso: start.toISOString(),
              })
            ).toBeNull();
        }
      } finally {
        db.close();
      }
    }
  );

  test(
    backend +
      ' an indexed tombstone arriving before promotion reverses the direct checkout and refund',
    async () => {
      const db = createSqliteBackedD1Shim();
      try {
        await ensureD1Schema(db.d1);
        const store =
          backend === 'memory' ? createMemoryHarnessStore() : createD1HarnessStore(db.d1);
        const { app, charge, request, batch, row } = await linked(store);
        const sale = await request('first_sale');
        const txHash = 'f'.repeat(64);
        const submit = (txHash: string) => ({
          network,
          txHash,
          status: 'confirmed',
          ledgerOrBlock: 200,
        });
        expect(await app.reserve(sale)).toBe(true);
        expect(
          await store.consumeWalletApprovalSession({
            intentId: sale.record.intentId,
            tokenHash: sale.record.tokenHash,
            nowIso: new Date().toISOString(),
          })
        ).toBeTruthy();
        expect(await app.confirm({ ...sale, submission: submit(txHash) })).toMatchObject({
          status: 'paid',
        });
        const state = () => store.getMerchantCharge(charge.id);
        const stage = () =>
          stageWalletMerchantRefund({ store, customerId: 'merchant', chargeId: charge.id });
        const remove = { ...row(txHash), _gs_op: 'd' };
        await batch([{ ...remove, block_number: 199 }]);
        expect((await state())?.status).toBe('paid');
        await batch([remove, remove]);
        expect(await store.listWalletCashflowByTransaction({ network, txHash })).toHaveLength(0);
        expect((await state())?.status).toBe('reversed');
        await expect(stage()).rejects.toThrow('CHARGE_NOT_REFUNDABLE');
        await batch([row(txHash, false, 201)]);
        expect((await state())?.status).toBe('paid');
        const { approval } = await stage();
        const refund = await request('first_refund', approval.id);
        const refundHash = 'e'.repeat(64);
        expect(await app.reserve(refund)).toBe(true);
        await store.decideApproval({
          workspaceId: 'ws_merchant',
          approvalId: approval.id,
          actorUserId: 'merchant',
          decision: 'approved',
        });
        expect(await app.confirm({ ...refund, submission: submit(refundHash) })).toMatchObject({
          status: 'refunded',
        });
        await batch([{ ...row(refundHash, true), _gs_op: 'd' }]);
        expect(
          await store.listWalletCashflowByTransaction({ network, txHash: refundHash })
        ).toHaveLength(0);
        expect((await state())?.status).toBe('refund_pending');
        await batch([row(refundHash, true, 202)]);
        expect((await state())?.status).toBe('refunded');
      } finally {
        db.close();
      }
    }
  );

  test(
    backend +
      ' rejecting a refund while its sale is reversed does not leave a pending refund on re-inclusion',
    async () => {
      const db = createSqliteBackedD1Shim();
      try {
        await ensureD1Schema(db.d1);
        const store =
          backend === 'memory' ? createMemoryHarnessStore() : createD1HarnessStore(db.d1);
        const { app, charge, ledger, request, batch, row } = await linked(store);
        const txHash = ledger.transfer(charge, { ledger: 200 });
        await batch([row(txHash)]);
        const stage = () =>
          stageWalletMerchantRefund({ store, customerId: 'merchant', chargeId: charge.id });
        const { approval } = await stage();
        const rejected = await request('unsettled_refund', approval.id);
        await batch([{ ...row(txHash), _gs_op: 'd' }]);
        expect((await store.getMerchantCharge(charge.id))?.status).toBe('reversed');
        expect(await app.reserve(rejected)).toBe(false);
        await store.decideApproval({
          workspaceId: 'ws_merchant',
          approvalId: approval.id,
          actorUserId: 'merchant',
          decision: 'rejected',
        });
        await app.release(rejected);
        expect(await store.getMerchantCharge(charge.id)).toMatchObject({
          status: 'reversed',
          refundApprovalId: null,
        });
        await batch([row(txHash, false, 202)]);
        expect(await store.getMerchantCharge(charge.id)).toMatchObject({
          status: 'paid',
          refundApprovalId: null,
        });
        const next = await stage();
        await app.release(rejected);
        expect((await store.getMerchantCharge(charge.id))?.refundApprovalId).toBe(next.approval.id);
      } finally {
        db.close();
      }
    }
  );
  test(
    backend +
      ' merchant approval, dual ledger projection, duplicate pushes, refund, removal and re-inclusion are idempotent',
    async () => {
      const db = createSqliteBackedD1Shim();
      try {
        await ensureD1Schema(db.d1);
        const store =
          backend === 'memory' ? createMemoryHarnessStore() : createD1HarnessStore(db.d1);
        const { app, request, charge, notices, batch, row } = await linked(store);
        const sale = await request('intent_sale');
        const other = await request('intent_other');
        const txHash = 'a'.repeat(64);
        const submission = { status: 'confirmed', txHash, network, ledgerOrBlock: 200 };
        const saleLocation = { network, txHash } as const;
        expect(await app.reserve({ ...other, actionMetadata: undefined })).toBe(true);
        expect(await app.reserve({ ...other, intent: { ...other.intent, amountMinor: '1' } })).toBe(
          false
        );
        expect(
          await app.reserve({
            ...other,
            intent: { ...other.intent, beneficiaryId: 'wrong_charge' },
          })
        ).toBe(false);
        expect(
          await app.reserve({
            ...other,
            intent: { ...other.intent, recipientAddress: other.intent.walletAddress },
          })
        ).toBe(false);
        expect(await app.confirm({ ...sale, submission })).toBeNull();
        expect(await app.reserve(sale)).toBe(true);
        expect(await app.reserve(other)).toBe(false);
        expect(
          await store.cancelMerchantChargeAtomic(charge.id, new Date().toISOString())
        ).toBeNull();
        expect(
          await app.confirm({ ...sale, submission: { ...submission, status: 'submitted' } })
        ).toBeNull();
        const consumed = await store.consumeWalletApprovalSession({
          intentId: sale.record.intentId,
          tokenHash: sale.record.tokenHash,
          nowIso: new Date().toISOString(),
        });
        expect(consumed).toBeTruthy();
        expect(await app.reserve({ ...sale, record: consumed! })).toBe(true);
        expect(await app.confirm({ ...sale, submission })).toMatchObject({
          status: 'paid',
          payerCustomerId: 'buyer',
        });
        expect(await app.confirm({ ...sale, submission })).toMatchObject({ id: charge.id });
        expect(await app.confirm({ ...other, submission })).toBeNull();
        expect(await store.listWalletCashflowByTransaction(saleLocation)).toHaveLength(2);
        expect(notices).toHaveLength(1);
        await batch([row(txHash), row(txHash)]);
        const promoted = await store.listWalletCashflowByTransaction(saleLocation);
        expect(promoted).toHaveLength(2);
        expect(
          promoted.every((item) => item.logIndex === 9 && item.referenceId === charge.id)
        ).toBe(true);
        const stage = (customerId = 'merchant') =>
          stageWalletMerchantRefund({ store, customerId, chargeId: charge.id });
        await expect(stage('buyer')).rejects.toThrow('CHARGE_NOT_FOUND');
        const first = await stage();
        expect(first.approval.payload).toMatchObject({
          recipientAddress: sale.intent.walletAddress,
          originalTxHash: txHash,
          requiresPasskey: true,
        });
        const rejected = await request('rejected', first.approval.id);
        await store.decideApproval({
          workspaceId: 'ws_merchant',
          approvalId: first.approval.id,
          actorUserId: 'merchant',
          decision: 'rejected',
        });
        await app.release(rejected);
        expect((await store.getMerchantCharge(charge.id))?.status).toBe('paid');
        const { approval } = await stage();
        const refund = await request('intent_refund', approval.id);
        const refundTxHash = 'b'.repeat(64);
        const refundSubmission = { ...submission, txHash: refundTxHash };
        const refundLocation = { network, txHash: refundTxHash } as const;
        expect(await app.reserve(rejected)).toBe(false);
        expect(await app.reserve(refund)).toBe(true);
        expect(await app.confirm({ ...refund, submission: refundSubmission })).toBeNull();
        await store.decideApproval({
          workspaceId: 'ws_merchant',
          approvalId: approval.id,
          actorUserId: 'merchant',
          decision: 'approved',
        });
        expect(await app.confirm({ ...refund, submission })).toBeNull();
        expect(await app.confirm({ ...refund, submission: refundSubmission })).toMatchObject({
          status: 'refunded',
          refundTxHash,
        });
        expect(await store.listWalletCashflowByTransaction(refundLocation)).toHaveLength(2);
        expect(notices).toHaveLength(2);
        expect(notices[1]).toContain('Reembolso');
        await batch([row(refundTxHash, true), row(refundTxHash, true)]);
        const remove = { ...row(refundTxHash, true), _gs_op: 'd' };
        await batch([{ ...remove, log_index: 8 }]);
        expect((await store.getMerchantCharge(charge.id))?.status).toBe('refunded');
        await batch([remove, remove]);
        expect((await store.getMerchantCharge(charge.id))?.status).toBe('refund_pending');
        expect(await store.listWalletCashflowByTransaction(refundLocation)).toHaveLength(0);
        expect(await store.listWalletCashflowByTransaction(saleLocation)).toHaveLength(2);
        await batch([row(refundTxHash, true)]);
        expect((await store.getMerchantCharge(charge.id))?.status).toBe('refund_pending');
        await batch([row(refundTxHash, true, 201)]);
        expect((await store.getMerchantCharge(charge.id))?.status).toBe('refunded');
        expect(await store.listWalletCashflowByTransaction(refundLocation)).toHaveLength(2);
        await batch([{ ...row(txHash), _gs_op: 'd' }]);
        expect((await store.getMerchantCharge(charge.id))?.status).toBe('reversed');
        expect(await store.listWalletCashflowByTransaction(saleLocation)).toHaveLength(0);
        expect(await store.listWalletCashflowByTransaction(refundLocation)).toHaveLength(2);
        expect(notices).toHaveLength(5);
        expect(notices[2]).toContain('Reembolso revertido');
        expect(notices[3]).toContain('Reembolso confirmado de nuevo');
        expect(notices[4]).toContain('Pago revertido');
      } finally {
        db.close();
      }
    }
  );
}

test('classic refund pushes resolve the merchant as sender only after approval', async () => {
  const db = createSqliteBackedD1Shim();
  try {
    await ensureD1Schema(db.d1);
    const store = createD1HarnessStore(db.d1);
    const { charge, ledger, batch, row, notices } = await linked(store);
    const txHash = ledger.transfer(charge, { ledger: 200 });
    await batch([row(txHash)]);
    const { approval } = await stageWalletMerchantRefund({
      store,
      customerId: 'merchant',
      chargeId: charge.id,
    });
    const refundHash = ledger.transfer(charge, { refund: true, ledger: 201 });
    await batch([row(refundHash, true, 201)]);
    expect((await store.getMerchantCharge(charge.id))?.status).toBe('refund_pending');
    await store.decideApproval({
      workspaceId: 'ws_merchant',
      approvalId: approval.id,
      actorUserId: 'merchant',
      decision: 'approved',
    });
    const approvedHash = ledger.transfer(charge, { refund: true, ledger: 202 });
    await batch([row(approvedHash, true, 202), row(approvedHash, true, 202)]);
    expect(await store.getMerchantCharge(charge.id)).toMatchObject({
      status: 'refunded',
      refundTxHash: approvedHash,
    });
    const legs = await store.listWalletCashflowByTransaction({ network, txHash: approvedHash });
    expect(legs).toHaveLength(2);
    expect(legs.every((leg) => leg.referenceId === charge.id)).toBe(true);
    expect(notices).toHaveLength(2);
  } finally {
    db.close();
  }
});

test('Goldsky settlement without memo performs one exact Horizon read, then reuses the verified charge and one cashier message', async () => {
  const store = createMemoryHarnessStore();
  const { charge, ledger, row } = await linked(store);
  const txHash = ledger.transfer(charge, { ledger: 200 });
  const calls: string[] = [];
  const notices: string[] = [];
  const app = createApiApp({
    store,
    liveRpc: true,
    fetchImpl: Object.assign(
      async (input: URL | RequestInfo, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        calls.push(url.pathname);
        return ledger.fetchImpl(input, init);
      },
      { preconnect: globalThis.fetch.preconnect }
    ),
    sendWhatsAppReceiptImpl: async ({ body }) => {
      notices.push(body);
      return { ok: true, status: 200, messageId: 'wamid.merchant', responseBody: {} };
    },
  });
  const secret = 'merchant-goldsky-fixture-secret';
  const send = (payload: unknown, signature = secret) =>
    app.request(
      '/v1/webhooks/goldsky',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goldsky-secret': signature },
        body: JSON.stringify([payload]),
      },
      { GOLDSKY_WEBHOOK_SECRET: secret }
    );
  expect((await send(row(txHash), 'wrong')).status).toBe(401);
  expect(calls).toEqual([]);
  expect((await send(row(txHash))).status).toBe(200);
  expect((await send(row(txHash))).status).toBe(200);
  expect((await store.getMerchantCharge(charge.id))?.status).toBe('paid');
  expect(calls).toEqual(['/transactions/' + txHash]);
  const legs = await store.listWalletCashflowByTransaction({ network, txHash });
  expect(legs).toHaveLength(2);
  expect(legs.every((e) => e.category === 'merchant_pos' && e.referenceId === charge.id)).toBe(
    true
  );
  expect(notices).toHaveLength(1);
  expect(notices[0]).toContain('Pago recibido');
  const details = await app.request('/v1/merchant/charges/' + charge.id);
  const body = await details.text();
  expect(body).not.toContain('payer');
  expect(body).not.toContain('metadata');
  expect(body).not.toContain(ledger.payer.publicKey());
});

test('signed memo settles directly while a missing receipt or mismatched amount leaves the charge open', async () => {
  const store = createMemoryHarnessStore();
  const { app, request, charge, ledger, batch, row, notices } = await linked(store);
  const unbound = await request('non_merchant');
  const unrelated = await store.stageApproval({
    workspaceId: 'ws_buyer',
    createdByUserId: 'buyer',
    actionType: 'wallet.passkey_remittance',
    summary: 'transfer',
    amountCents: 1234,
    payload: {},
    sourceChannel: 'web',
  });
  expect(
    await app.reserve({
      ...unbound,
      record: { ...unbound.record, approvalId: unrelated.id },
      actionMetadata: {},
    })
  ).toBe(true);
  const txHash = '9'.repeat(64);
  expect(ledger.receipts.size).toBe(0);
  await batch([{ ...row(txHash), memo: 'mchg_missing' }]);
  await batch([{ ...row('3'.repeat(64)), memo: charge.id, amount_minor: '123400001' }]);
  expect((await store.getMerchantCharge(charge.id))?.status).toBe('open');
  await batch([{ ...row(txHash), memo: charge.id }]);
  expect(await store.getMerchantCharge(charge.id)).toMatchObject({
    status: 'paid',
    payerCustomerId: 'buyer',
    txHash,
  });
  expect(notices).toHaveLength(1);
});

test('webhook redelivery retries failed notifications, preserves successful WhatsApp delivery and reuses the merchant idempotency key', async () => {
  const store = createMemoryHarnessStore();
  const { charge, row } = await linked(store);
  await store.upsertMerchantWebhook({
    workspaceId: charge.workspaceId,
    url: 'https://pos.example/notification',
    signingSecret: 'record-signing-secret',
    events: ['charge.paid', 'charge.payment_reversed'],
    notifyWhatsappPhone: '+15555550102',
    active: true,
  });
  let sent = 0;
  const keys: string[] = [];
  const delivered: string[] = [];
  const app = createMerchantApp({
    store,
    sendWhatsAppReceiptImpl: async () => {
      sent++;
      return { ok: true, status: 200, messageId: 'wamid.cashier.' + sent, responseBody: {} };
    },
    fetchImpl: Object.assign(
      async (_: RequestInfo | URL, init?: RequestInit) => {
        keys.push(new Headers(init?.headers).get('idempotency-key')!);
        const body = JSON.parse(String(init?.body));
        delivered.push(body.event + '.' + body.revision);
        expect(body.charge.metadata).toBeUndefined();
        return new Response(null, { status: keys.length === 1 ? 503 : 200 });
      },
      { preconnect: globalThis.fetch.preconnect }
    ),
  });
  const payload = [{ ...row('5'.repeat(64)), memo: charge.id }];
  const event = () =>
    processGoldskyCashflowWebhookBatch({ store, payload, onTransfer: app.onTransfer });
  await event();
  expect((await store.getMerchantCharge(charge.id))?.status).toBe('paid');
  await Promise.all([event(), event()]);
  await event();
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
  expect(sent).toBe(1);
  expect(
    (await store.getMerchantCharge(charge.id))?.metadata.paymentReceipt?.notifiedAt
  ).toBeTruthy();
  const reverse = () =>
    processGoldskyCashflowWebhookBatch({
      store,
      payload: [{ ...payload[0], _gs_op: 'd' }],
      onRemoval: app.onRemoval,
    });
  await Promise.all([reverse(), reverse()]);
  await reverse();
  expect(sent).toBe(2);
  expect(delivered.at(-1)).toBe('charge.payment_reversed.1');
  await processGoldskyCashflowWebhookBatch({
    store,
    payload: [{ ...row('5'.repeat(64), false, 201), memo: charge.id }],
    onTransfer: app.onTransfer,
  });
  expect(sent).toBe(3);
  expect(delivered).toEqual([
    'charge.paid.0',
    'charge.paid.0',
    'charge.payment_reversed.1',
    'charge.paid.2',
  ]);
  expect(new Set(keys).size).toBe(3);
});

test.each(['missing_id', 'network', 'accepted', 'rejected', 'early_read'] as const)(
  'D1 keeps cashier receipts separate from merchant webhook retries and removals after %s',
  async (mode) => {
    const { d1, close } = createSqliteBackedD1Shim();
    try {
      await ensureD1Schema(d1);
      const store = createD1HarnessStore(d1);
      const { charge, row } = await linked(store);
      const source = '13579';
      const secret = crypto.randomUUID();
      const attempts: { to: string; callbackData?: string }[] = [];
      const status = async (
        index: number,
        delivery: 'read' | 'delivered' | 'sent',
        other?: string
      ) => {
        const sent = attempts[index]!;
        return applyReceiptStatus(createD1HarnessStore(d1), secret, source, {
          receivingPhoneNumberId: source,
          recipientId: other ?? sent.to,
          callbackData: sent.callbackData,
          id: 'wamid.cashier.' + index,
          status: delivery,
          timestamp: String(Math.floor(Date.now() / 1000)),
        });
      };
      const app = () =>
        createMerchantApp({
          store: createD1HarnessStore(d1),
          receiptSecret: () => secret,
          whatsappConfig: { whatsappPhoneNumberId: source, whatsappAccessToken: 'test' },
          sendWhatsAppReceiptImpl: async (input) => {
            const i = attempts.length;
            attempts.push(input);
            if (i === 0) {
              if (mode === 'early_read') await status(i, 'read');
              if (mode === 'network' || mode === 'early_read') throw new Error('Ack unavailable');
              if (mode === 'missing_id') return { ok: true, status: 200, responseBody: {} };
              if (mode === 'rejected') return { ok: false, status: 429, error: 'retry' };
            }
            return { ok: true, status: 200, messageId: 'wamid.cashier.' + i, responseBody: {} };
          },
        });
      const data = { ...row('8'.repeat(64)), memo: charge.id };
      const dispatch = async (removed = false) => {
        const worker = app();
        return processGoldskyCashflowWebhookBatch({
          store: createD1HarnessStore(d1),
          payload: [removed ? { ...data, _gs_op: 'd' } : data],
          onTransfer: worker.onTransfer,
          onRemoval: worker.onRemoval,
        });
      };
      const view = async () =>
        chargeView(
          { origin: 'https://wallet.example', now: new Date() },
          (await store.getMerchantCharge(charge.id))!
        );
      await dispatch();
      await dispatch();
      const i = mode === 'rejected' ? 1 : 0;
      expect(attempts).toHaveLength(i + 1);
      expect(attempts[i]?.callbackData).toMatch(/^pasillo:v1:/);
      expect(await view()).toMatchObject({
        status: 'paid',
        receiptDelivery:
          mode === 'early_read'
            ? 'read'
            : mode === 'network' || mode === 'missing_id'
              ? 'unconfirmed'
              : 'accepted',
      });
      const before = await view();
      await status(i, 'read', '15555550101');
      expect(await view()).toEqual(before);
      await status(i, 'delivered');
      await status(i, 'sent');
      expect((await view()).receiptDelivery).toBe(mode === 'early_read' ? 'read' : 'delivered');
      expect(JSON.stringify(await view())).not.toMatch(/wamid|callbackData|attemptId|15555550102/);
      await dispatch(true);
      expect(attempts).toHaveLength(i + 2);
      await status(i, 'read');
      expect(await view()).toMatchObject({ status: 'reversed', receiptDelivery: 'accepted' });
      await status(i + 1, 'delivered');
      expect((await view()).receiptDelivery).toBe('delivered');
    } finally {
      close();
    }
  }
);
