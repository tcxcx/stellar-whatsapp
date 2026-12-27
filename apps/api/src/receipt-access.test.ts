import { expect, test } from 'bun:test';
import { createMemoryHarnessStore } from '@stellar-whatsapp/db';
import { createApiApp } from './app';
import { receiptLinks, renderSavedReceipt } from './receipts';

test('a receipt is private to its owner or a short-lived grant for that exact settlement and version', async () => {
  const store = createMemoryHarnessStore();
  const now = new Date('2026-12-16T15:04:00Z');
  const secret = crypto.randomUUID();
  const app = createApiApp({ store, authSessionSecret: secret, now: () => now });
  const owner = { customerId: 'c_alex', workspaceId: 'ws_personal' };
  await store.upsertCustomerWallet({
    ...owner,
    whatsappUserId: '15550001111',
    displayName: 'Alex',
    stellarNetwork: 'stellar-testnet',
    stellarAddress: 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S',
    stellarDeployed: true,
    arcNetwork: 'arc-testnet',
    arcAddress: '0x' + '1'.repeat(40),
    arcDeployed: true,
    passkeyCredentialId: 'cred_test',
    passkeyPublicKeySpki: 'fixture',
    passkeyRpId: 'pasillo.example',
    passkeyCounter: 1,
    holdings: [],
  });
  const record = await store.saveRemittanceSettlement({
    ...owner,
    settlementId: 'stl_private',
    quoteId: 'q_1',
    corridor: 'USD-USD',
    deliveryRail: 'mobile_wallet',
    sendCurrency: 'USD',
    receiveCurrency: 'USD',
    sendAmountCents: 2500,
    receiveAmountCents: 2500,
    feeCents: 0,
    fxRate: '1',
    sourceChain: 'XLM',
    walletTxHash: 'c'.repeat(64),
    idempotencyKey: 'settled_1',
    status: 'paid',
    referenceCode: 'PAS-QZ04A8DN',
    providerName: 'Pasillo',
    updatedAt: now.toISOString(),
  });
  const file = record.referenceCode + '.svg';
  const path = '/v1/receipts/' + file;
  expect((await app.request(path)).status).toBe(404);
  expect(
    (await renderSavedReceipt({ store, now, file, owner: { ...owner, customerId: 'c_jesse' } }))
      .status
  ).toBe(404);
  expect(
    (await renderSavedReceipt({ store, now, file, owner: { ...owner, workspaceId: 'ws_public' } }))
      .status
  ).toBe(404);
  expect((await renderSavedReceipt({ store, now, file, owner })).status).toBe(200);
  const links = await receiptLinks(record, secret, now);
  expect((await app.request(links.receiptPngUrl + 'h')).status).toBe(404);
  const receipt = await app.request(links.receiptSvgUrl);
  expect(receipt.status).toBe(200);
  expect(receipt.headers.get('cache-control')).toContain('no-store');
  expect(await receipt.text()).toContain(record.referenceCode);
  now.setMinutes(now.getMinutes() + 16);
  expect((await app.request(links.receiptSvgUrl)).status).toBe(404);
  const refreshed = await receiptLinks(record, secret, now);
  await store.updateRemittanceSettlement(record.settlementId, {
    status: 'reversed',
    updatedAt: now.toISOString(),
  });
  expect((await app.request(refreshed.receiptPngUrl)).status).toBe(404);
  expect((await renderSavedReceipt({ store, now, file, owner })).status).toBe(404);
});
