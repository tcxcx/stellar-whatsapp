import { expect, test } from 'bun:test';
import { createMemoryHarnessStore, type RemittanceSettlementRecord } from '@stellar-whatsapp/db';
import { buildSettlementReceiptImageInput, deliverSettlementReceiptNotification } from './receipts';

const settlement: RemittanceSettlementRecord = {
  settlementId: 'stl_1',
  workspaceId: 'my_workspace',
  customerId: 'wa_15550199000',
  beneficiaryId: null,
  quoteId: 'q_1',
  corridor: 'US-EC',
  deliveryRail: 'bank_deposit',
  sendAmountCents: 123_450,
  sendCurrency: 'USD',
  feeCents: 40,
  fxRate: '1.000000',
  receiveAmountCents: 123_410,
  receiveCurrency: 'USD',
  sourceChain: 'stellar-testnet',
  walletTxHash: null,
  idempotencyKey: 'idem_1',
  status: 'paid',
  providerName: 'MoneyGram',
  providerReference: 'MG-1',
  referenceCode: 'PAS-1',
  receiptUrl: null,
  errorCode: null,
  errorMessage: null,
  metadata: { recipientName: 'Ana' },
  createdAt: '2026-01-15T12:00:00.000Z',
  updatedAt: '2026-01-15T12:00:00.000Z',
};

test('a receipt writes its amounts in Spanish on the picture and in the customer’s language beside it', async () => {
  expect(buildSettlementReceiptImageInput({ settlement, beneficiary: null })).toMatchObject({
    sendDisplay: '$1.234,50 USD',
    feeDisplay: '$0,40 USD',
    fxRateDisplay: '1 USD = 1,00 USD',
    receiveDisplay: '$1.234,10 USD',
  });
  for (const [locale, received] of [
    ['en', '*$1,234.10 USD*'],
    ['es', '*$1.234,10 USD*'],
  ] as const) {
    const { caption } = await deliverSettlementReceiptNotification({
      store: createMemoryHarnessStore(),
      settlement,
      locale,
      adapterConfig: { whatsappAccessToken: 'tok', whatsappPhoneNumberId: '123' },
    });
    expect(caption).toContain(received);
  }
});
