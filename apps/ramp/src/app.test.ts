import { describe, expect, test } from 'bun:test';
import { signDiditWebhookV2 } from '@stellar-whatsapp/didit';
import { createRampApp } from './app';

describe('stellar-whatsapp-ramp Worker', () => {
  test('enforces Didit KYC approval before settling Ecuador USD bank payout', async () => {
    const webhookSecret = 'didit-ramp-secret-32-chars-minimum!!';
    const nowSec = 1_760_002_000;
    const app = createRampApp({
      mockCircleMint: true,
      mockBank: true,
      mockDidit: true,
      mockStableFx: true,
      diditWebhookSecret: webhookSecret,
      now: () => new Date(nowSec * 1000),
    });

    const quoteRes = await app.request('/v1/ramp/quote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sendAmountCents: 20_000, sendCurrency: 'USD' }),
    });
    expect(quoteRes.status).toBe(200);
    const { quote } = (await quoteRes.json()) as {
      quote: { quoteId: string; feeCents: number; receiveAmountCents: number };
    };
    expect(quote.feeCents).toBe(80);
    expect(quote.receiveAmountCents).toBe(19_920);

    const bankRes = await app.request('/v1/customers/bank-accounts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_quito_1',
        bankId: 'produbanco',
        accountType: 'savings',
        accountNumber: '2201984712',
        holderName: 'María Vera',
        cedulaOrRuc: '1719843210',
        city: 'Quito',
      }),
    });
    expect(bankRes.status).toBe(201);
    const { bankAccount } = (await bankRes.json()) as { bankAccount: { id: string } };

    const blockedSettle = await app.request('/v1/settle/offramp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_quito_1',
        quoteId: quote.quoteId,
        bankAccountId: bankAccount.id,
        chain: 'XLM',
        walletTxHash: 'a'.repeat(64),
        idempotencyKey: 'idem_blocked_kyc',
      }),
    });
    expect(blockedSettle.status).toBe(403);

    const kycSessionRes = await app.request('/v1/kyc/didit/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ customerId: 'cust_quito_1' }),
    });
    expect(kycSessionRes.status).toBe(201);
    const { session } = (await kycSessionRes.json()) as {
      session: { sessionId: string; vendorData: string };
    };

    const webhookBody = {
      session_id: session.sessionId,
      status: 'Approved',
      vendor_data: session.vendorData,
    };
    const sig = await signDiditWebhookV2({ body: webhookBody, secret: webhookSecret });
    const webhookRes = await app.request('/v1/kyc/didit/webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-signature-v2': sig,
        'x-timestamp': String(nowSec),
      },
      body: JSON.stringify(webhookBody),
    });
    expect(webhookRes.status).toBe(200);

    const settledRes = await app.request('/v1/settle/offramp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_quito_1',
        quoteId: quote.quoteId,
        bankAccountId: bankAccount.id,
        chain: 'XLM',
        walletTxHash: 'b'.repeat(64),
        idempotencyKey: 'idem_paid_ec_1',
      }),
    });
    expect(settledRes.status).toBe(201);
    const settledJson = (await settledRes.json()) as {
      ok: boolean;
      settlement: { state: { status: string; bankReference?: string } };
    };
    expect(settledJson.ok).toBe(true);
    expect(settledJson.settlement.state.status).toBe('paid');
    expect(settledJson.settlement.state.bankReference).toStartWith('PB-');
  });
});
