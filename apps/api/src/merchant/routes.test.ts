import { enableCashier } from '../testing/receipts';
import { chargeView } from '../wallet/overview';
import { describe, expect, test } from 'bun:test';
import {
  createMemoryHarnessStore,
  DEMO_WORKSPACE_ID,
  type MerchantChargeRecord,
} from '@stellar-whatsapp/db';
import { signHmacPayload, verifyHmacPayload } from '@stellar-whatsapp/harness';
import { parseSep7PayUri, STELLAR_PINNED_CONTRACTS } from '@stellar-whatsapp/wallet-stellar';
import type { SendWhatsAppTextReceiptInput } from '@stellar-whatsapp/whatsapp';
import { Hono } from 'hono';
import {
  createMerchantApp,
  getMerchantHealthPayload,
  type MerchantWorkerEnv,
  mountMerchantRoutes,
  merchantSignaturePayload,
} from './routes';

import { createMerchantLedger, ledgerMerchant } from './ledger.fixture';

const MERCHANT_STELLAR_ADDRESS = ledgerMerchant.publicKey();
const defaults = {
  defaultNetwork: 'stellar-testnet',
  defaultDestinationAddress: MERCHANT_STELLAR_ADDRESS,
  defaultWorkspaceId: DEMO_WORKSPACE_ID,
  requireAuth: false,
  liveRpc: true,
} as const;

function makeFetch(
  handler: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
): typeof fetch {
  return Object.assign(handler, {
    preconnect: globalThis.fetch.preconnect,
  });
}

describe('Deuna-style Merchant POS HTTP APIs and Checkout', () => {
  test('creates dynamic QR charge with real SEP-0007 URI, serves scannable SVG QR, and reports live status', async () => {
    const store = createMemoryHarnessStore();
    let nowMs = Date.parse('2026-06-15T14:00:00.000Z');
    const app = createMerchantApp({
      store,
      publicOrigin: 'https://pos.pasillo.app',
      ...defaults,
      now: () => new Date(nowMs),
    });

    const createRes = await app.request('/v1/merchant/charges', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        mode: 'dynamic_qr',
        amountCents: 2_550,
        currency: 'USD',
        concept: 'Almuerzo ejecutivo',
        detail: 'Mesa 4 · 2 platos',
        branchId: 'sucursal-norte',
        registerId: 'caja-01',
        merchantCustomerId: 'merch_quito_1',
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      ok: boolean;
      charge: MerchantChargeRecord;
      qrSvgUrl: string;
      payUrl: string;
      stellarUri: string;
      paymentCode: string | null;
      paymentCodeExpiresAt: string | null;
    };
    expect(created.ok).toBe(true);
    expect(created.charge.mode).toBe('dynamic_qr');
    expect(created.charge.amountCents).toBe(2_550);
    expect(created.charge.fixedAmount).toBe(true);
    expect(created.paymentCode).toBeNull();
    expect(created.paymentCodeExpiresAt).toBeNull();
    expect(created.payUrl).toBe(`https://pos.pasillo.app/pay/m/${created.charge.id}`);
    expect(created.qrSvgUrl).toBe(
      `https://pos.pasillo.app/v1/merchant/charges/${created.charge.id}/qr.svg`
    );

    const parsedUri = parseSep7PayUri(created.stellarUri);
    expect(parsedUri.destination).toBe(MERCHANT_STELLAR_ADDRESS);
    expect(parsedUri.amount).toBe('25.50');
    expect(parsedUri.assetCode).toBe('USDC');
    expect(parsedUri.assetIssuer).toBe(STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer);

    const statusRes = await app.request(`/v1/merchant/charges/${created.charge.id}`);
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as {
      ok: boolean;
      status: string;
      branchId: string;
      registerId: string;
      concept: string;
      detail: string;
      amountCents: number;
      paidAmountCents: number | null;
      remainingSeconds: number | null;
    };
    expect(statusJson).toMatchObject({
      ok: true,
      status: 'open',
      branchId: 'sucursal-norte',
      registerId: 'caja-01',
      concept: 'Almuerzo ejecutivo',
      detail: 'Mesa 4 · 2 platos',
      amountCents: 2_550,
      paidAmountCents: null,
      remainingSeconds: null,
    });

    const svgRes = await app.request(`/v1/merchant/charges/${created.charge.id}/qr.svg`);
    expect(svgRes.status).toBe(200);
    expect(svgRes.headers.get('content-type')).toBe('image/svg+xml; charset=utf-8');
    const svg = await svgRes.text();
    expect(svg).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
    expect(svg).toContain('<path d="M');
    expect(svg).toContain('Almuerzo ejecutivo');

    nowMs += 5_000;
    const missingSvgRes = await app.request('/v1/merchant/charges/mchg_missing/qr.svg');
    expect(missingSvgRes.status).toBe(404);
  });

  test('supports static open-amount QR omitting SEP-7 amount and accepting multiple customer-entered payments', async () => {
    const store = createMemoryHarnessStore();
    let nowMs = Date.parse('2026-06-15T15:00:00.000Z');
    const ledger = createMerchantLedger();
    const app = createMerchantApp({
      fetchImpl: ledger.fetchImpl,
      store,
      ...defaults,
      now: () => new Date(nowMs),
    });

    const badStaticRes = await app.request('/v1/merchant/charges', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        mode: 'static_qr',
        amountCents: 1_000,
        concept: 'Mostrador principal',
        merchantCustomerId: 'merch_cafe_1',
      }),
    });
    expect(badStaticRes.status).toBe(400);
    expect(await badStaticRes.json()).toMatchObject({
      ok: false,
      code: 'STATIC_QR_AMOUNT_FORBIDDEN',
    });

    const createRes = await app.request('/v1/merchant/charges', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        mode: 'static_qr',
        currency: 'USD',
        concept: 'Mostrador Café Quito',
        branchId: 'sucursal-centro',
        registerId: 'barra-01',
        merchantCustomerId: 'merch_cafe_1',
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      charge: MerchantChargeRecord;
      stellarUri: string;
    };
    expect(created.charge.amountCents).toBeNull();
    expect(created.charge.fixedAmount).toBe(false);
    const parsedUri = parseSep7PayUri(created.stellarUri);
    expect(parsedUri.amount).toBeUndefined();
    expect(parsedUri.destination).toBe(MERCHANT_STELLAR_ADDRESS);

    const htmlRes = await app.request(`/pay/m/${created.charge.id}`);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get('x-frame-options')).toBe('DENY');
    expect(htmlRes.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    const html = await htmlRes.text();
    expect(html).toContain('id="amount-input"');
    expect(html).toContain('new WebSocket');
    expect(html).not.toContain('setInterval');
    expect(html).toContain('<svg xmlns="http://www.w3.org/2000/svg"');

    const pay1Res = await app.request(`/v1/merchant/charges/${created.charge.id}/pay`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        amountCents: 450,
        txHash: ledger.transfer(created.charge, { amountCents: 450 }),
      }),
    });
    expect(pay1Res.status).toBe(200);
    const pay1 = (await pay1Res.json()) as { ok: boolean; charge: MerchantChargeRecord };
    expect(pay1.charge.status).toBe('paid');
    expect(pay1.charge.paidAmountCents).toBe(450);
    expect(pay1.charge.parentStaticChargeId).toBe(created.charge.id);

    nowMs += 30_000;
    const pay2Res = await app.request(`/v1/merchant/charges/${created.charge.id}/pay`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        amountCents: 1_275,
        txHash: ledger.transfer(created.charge, { amountCents: 1275 }),
      }),
    });
    expect(pay2Res.status).toBe(200);
    const pay2 = (await pay2Res.json()) as { ok: boolean; charge: MerchantChargeRecord };
    expect(pay2.charge.status).toBe('paid');
    expect(pay2.charge.paidAmountCents).toBe(1_275);
    expect(pay2.charge.id).not.toBe(pay1.charge.id);
    expect(pay2.charge.parentStaticChargeId).toBe(created.charge.id);
    const walletView = { origin: 'https://wallet.example', now: new Date(nowMs) };
    expect(chargeView(walletView, created.charge)).toMatchObject({
      amountCents: null,
      status: 'open',
    });
    expect(chargeView(walletView, pay1.charge)).toMatchObject({ amountCents: 450, status: 'paid' });
    expect(chargeView(walletView, pay2.charge)).toMatchObject({
      amountCents: 1275,
      status: 'paid',
    });

    const parentStatusRes = await app.request(`/v1/merchant/charges/${created.charge.id}`);
    expect(parentStatusRes.status).toBe(200);
    expect(await parentStatusRes.json()).toMatchObject({ ok: true, status: 'open' });
  });

  test('renders XSS-safe /pay/m/:id checkout page with strict CSP headers and valid inline script', async () => {
    const store = createMemoryHarnessStore();
    const app = createMerchantApp({
      store,
      ...defaults,
    });

    await store.upsertCustomerWallet({
      customerId: 'merch_xss_1',
      workspaceId: DEMO_WORKSPACE_ID,
      whatsappUserId: '15550102010',
      displayName: 'Tienda Sur',
      stellarAddress: MERCHANT_STELLAR_ADDRESS,
      stellarNetwork: 'stellar-testnet',
      stellarDeployed: true,
      arcNetwork: 'arc-testnet',
      arcAddress: '',
      arcDeployed: false,
      passkeyCredentialId: 'cred',
      passkeyPublicKeySpki: 'key',
      passkeyRpId: 'pos.example',
      passkeyCounter: 0,
      holdings: [],
    });
    const createRes = await app.request('/v1/merchant/charges', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        mode: 'payment_link',
        amountCents: 8_900,
        currency: 'EUR',
        concept: 'Pedido <script>alert(1)</script> & Co',
        detail: '<img src=x onerror=alert(2)>',
        branchId: 'sucursal-"sur"',
        registerId: "caja-'02'",
        merchantCustomerId: 'merch_xss_1',
      }),
    });
    expect(createRes.status).toBe(201);
    const { charge } = (await createRes.json()) as { charge: MerchantChargeRecord };

    const htmlRes = await app.request(`/pay/m/${charge.id}`);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get('x-frame-options')).toBe('DENY');
    expect(htmlRes.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(htmlRes.headers.get('x-robots-tag')).toContain('noindex');

    const html = await htmlRes.text();
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toContain('<img src=x onerror=alert(2)>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(2)&gt;');
    expect(html).toContain('€89,00 EUR');
    expect(html).not.toContain('id="amount-input"');
    expect(html).not.toContain(`/v1/merchant/charges/${charge.id}/pay`);
    expect(html).toContain('href="web+stellar:pay?');
    expect(html).toContain('href="/wallet/#charge?id=' + charge.id + '"');
    const ar = await app.request('/pay/m/' + charge.id + '?lang=ar');
    const arabic = await ar.text();
    expect(arabic).toContain('dir="rtl"');
    expect(arabic).toContain('الدفع');
    expect(html).toContain(`/v1/merchant/charges/${charge.id}`);

    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    expect(scriptMatch?.[1]).toBeDefined();
    expect(() => new Function(scriptMatch?.[1] ?? '')).not.toThrow();

    const notFoundRes = await app.request('/pay/m/mchg_nope');
    expect(notFoundRes.status).toBe(404);
    expect(notFoundRes.headers.get('x-frame-options')).toBe('DENY');
    expect(notFoundRes.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  });

  test('a guessed payment code tells a stranger nothing about any sale', async () => {
    const store = createMemoryHarnessStore();
    let now = new Date('2026-06-15T16:00:00.000Z');
    const app = createMerchantApp({ store, ...defaults, now: () => now });
    const sell = async (concept: string) => {
      const res = await app.request('/v1/merchant/charges', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          mode: 'payment_code',
          amountCents: 4_275,
          currency: 'USD',
          concept,
          merchantCustomerId: 'merch_clinic',
        }),
      });
      return (await res.json()) as { charge: MerchantChargeRecord; paymentCode: string };
    };
    const earlier = await sell('Consulta privada');
    now = new Date('2026-06-15T17:00:00.000Z');
    const current = await sell('Vacuna');
    const unused = ['000000', '000001', '000002'].find(
      (code) => code !== earlier.paymentCode && code !== current.paymentCode
    );
    const guess = async (code: string | undefined) => {
      const res = await app.request('/v1/merchant/charges/code/' + code);
      return [res.status, await res.text()];
    };
    const nothing = await guess(unused);
    expect(nothing[0]).toBe(404);
    expect(await guess(earlier.paymentCode)).toEqual(nothing);
    expect(await guess(current.paymentCode)).toEqual(nothing);

    const checkout = await app.request('/pay/m/' + current.charge.id);
    expect(checkout.status).toBe(200);
    expect(await checkout.text()).toContain('Vacuna');
  });

  test('enforces 6-digit payment_code 180s expiry (410), amount immutability (400), and single-use concurrent atomicity (200 + 409)', async () => {
    const store = createMemoryHarnessStore();
    let nowMs = Date.parse('2026-06-15T16:00:00.000Z');
    const ledger = createMerchantLedger();
    const app = createMerchantApp({
      fetchImpl: ledger.fetchImpl,
      store,
      ...defaults,
      now: () => new Date(nowMs),
    });

    const createExpRes = await app.request('/v1/merchant/charges', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        mode: 'payment_code',
        amountCents: 1_500,
        currency: 'USD',
        concept: 'Compra farmacia',
        branchId: 'sucursal-sur',
        registerId: 'caja-03',
        merchantCustomerId: 'merch_pharma_1',
      }),
    });
    expect(createExpRes.status).toBe(201);
    const expCreated = (await createExpRes.json()) as {
      charge: MerchantChargeRecord;
      paymentCode: string;
      paymentCodeExpiresAt: string;
    };
    expect(expCreated.paymentCode).toMatch(/^\d{6}$/);
    expect(Date.parse(expCreated.paymentCodeExpiresAt) - nowMs).toBe(180_000);

    const codeStatusBeforeRes = await app.request(`/v1/merchant/charges/${expCreated.charge.id}`);
    expect(codeStatusBeforeRes.status).toBe(200);
    expect(await codeStatusBeforeRes.json()).toMatchObject({
      ok: true,
      status: 'open',
      remainingSeconds: 180,
    });

    const codePageRes = await app.request(`/pay/m/${expCreated.charge.id}`);
    expect(codePageRes.status).toBe(200);
    const codeHtml = await codePageRes.text();
    expect(codeHtml).toContain(expCreated.paymentCode);
    expect(codeHtml).toContain('03:00');

    const missingTxRes = await app.request('/v1/merchant/pay-code', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        paymentCode: expCreated.paymentCode,
        amountCents: 1_500,
      }),
    });
    expect(missingTxRes.status).toBe(400);
    expect(await missingTxRes.json()).toMatchObject({ ok: false, code: 'MISSING_TX_HASH' });

    const badAmountRes = await app.request('/v1/merchant/pay-code', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        paymentCode: expCreated.paymentCode,
        amountCents: 999,
        txHash: 'a'.repeat(64),
      }),
    });
    expect(badAmountRes.status).toBe(400);
    expect(await badAmountRes.json()).toMatchObject({ ok: false, code: 'AMOUNT_IMMUTABLE' });

    nowMs += 180_000;
    const expiredStatusRes = await app.request(`/v1/merchant/charges/${expCreated.charge.id}`);
    expect(expiredStatusRes.status).toBe(200);
    expect(await expiredStatusRes.json()).toMatchObject({
      ok: true,
      status: 'expired',
      remainingSeconds: 0,
    });

    const expiredPayRes = await app.request('/v1/merchant/pay-code', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        paymentCode: expCreated.paymentCode,
        amountCents: 1_500,
        txHash: 'b'.repeat(64),
      }),
    });
    expect(expiredPayRes.status).toBe(410);
    expect(await expiredPayRes.json()).toMatchObject({ ok: false, code: 'CODE_EXPIRED' });

    const createRaceRes = await app.request('/v1/merchant/charges', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        mode: 'payment_code',
        amountCents: 3_200,
        currency: 'USD',
        concept: 'Panadería orden #42',
        merchantCustomerId: 'merch_bakery_1',
      }),
    });
    expect(createRaceRes.status).toBe(201);
    const raceCreated = (await createRaceRes.json()) as {
      paymentCode: string;
      charge: MerchantChargeRecord;
    };

    const [r1, r2] = await Promise.all([
      app.request('/v1/merchant/pay-code', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          paymentCode: raceCreated.paymentCode,
          amountCents: 3_200,
          txHash: ledger.transfer(raceCreated.charge),
        }),
      }),
      app.request('/v1/merchant/pay-code', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          paymentCode: raceCreated.paymentCode,
          amountCents: 3_200,
          txHash: ledger.transfer(raceCreated.charge),
        }),
      }),
    ]);

    expect(new Set([r1.status, r2.status])).toEqual(new Set([200, 409]));
    const conflictBody = (await (r1.status === 409 ? r1 : r2).json()) as {
      ok: boolean;
      code: string;
    };
    expect(conflictBody).toMatchObject({ ok: false, code: 'CODE_ALREADY_USED' });
  });

  test('blocks SSRF webhook URLs, redacts secrets on GET, delivers HMAC-signed webhooks and Felix-style WhatsApp cashier alerts', async () => {
    const store = createMemoryHarnessStore();
    const nowDate = new Date('2026-06-15T17:00:00.000Z');
    const nowSeconds = Math.floor(nowDate.getTime() / 1000);
    const webhookSecret = 'whsec_merchant_super_secret_0123456789';

    const webhookCalls: Array<{
      readonly url: string;
      readonly signature: string | null;
      readonly event: string | null;
      readonly body: string;
    }> = [];
    const sentWhatsApp: SendWhatsAppTextReceiptInput[] = [];

    const mockFetch = makeFetch(async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      webhookCalls.push({
        url,
        signature: headers.get('x-pasillo-webhook-signature'),
        event: headers.get('x-pasillo-webhook-event'),
        body: typeof init?.body === 'string' ? init.body : '',
      });
      return new Response(JSON.stringify({ received: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const ledger = createMerchantLedger(mockFetch);
    const app = createMerchantApp({
      store,
      ...defaults,
      fetchImpl: ledger.fetchImpl,
      whatsappConfig: {
        whatsappAccessToken: 'wa_test_tok',
        whatsappPhoneNumberId: 'wa_phone_1',
      },
      sendWhatsAppReceiptImpl: async (input) => {
        sentWhatsApp.push(input);
        return {
          ok: true,
          status: 200,
          messageId: `wamid.pos.${sentWhatsApp.length}`,
          responseBody: { messages: [{ id: `wamid.pos.${sentWhatsApp.length}` }] },
        };
      },
      now: () => nowDate,
    });

    const unsafeUrls = [
      'http://merchant.example.com/hook',
      'https://127.0.0.1/hook',
      'https://localhost/hook',
      'https://169.254.169.254/latest/meta-data',
      'https://10.0.0.5/hook',
      'https://merchant.example.com:8443/hook',
    ];
    const blockedResponses = await Promise.all(
      unsafeUrls.map(async (unsafeUrl) => {
        const res = await app.request('/v1/merchant/webhooks', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            url: unsafeUrl,
            signingSecret: webhookSecret,
          }),
        });
        return { status: res.status, body: (await res.json()) as Record<string, unknown> };
      })
    );
    for (const blocked of blockedResponses) {
      expect(blocked.status).toBe(400);
      expect(blocked.body).toMatchObject({ ok: false, code: 'SECURITY_BLOCK' });
    }

    const regRes = await app.request('/v1/merchant/webhooks', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceId: DEMO_WORKSPACE_ID,
        url: 'https://pos-erp.merchant-ecuador.com/webhooks/pasillo',
        signingSecret: webhookSecret,
        events: ['charge.paid'],
        notifyWhatsappPhone: '593991234567',
        notifyEmail: 'caja@merchant-ecuador.com',
      }),
    });
    expect(regRes.status).toBe(201);
    const regRawText = await regRes.text();
    expect(regRawText).not.toContain(webhookSecret);

    const listRes = await app.request(`/v1/merchant/webhooks?workspaceId=${DEMO_WORKSPACE_ID}`);
    expect(listRes.status).toBe(200);
    const listText = await listRes.text();
    expect(listText).not.toContain(webhookSecret);
    const listJson = JSON.parse(listText) as {
      ok: boolean;
      count: number;
      webhooks: Array<{ url: string; signingSecret?: string; signingSecretConfigured: boolean }>;
    };
    expect(listJson.count).toBe(1);
    expect(listJson.webhooks[0]?.signingSecret).toBeUndefined();
    expect(listJson.webhooks[0]?.signingSecretConfigured).toBe(true);
    await enableCashier(store, DEMO_WORKSPACE_ID, '593991234567', nowDate);

    const chargeRes = await app.request('/v1/merchant/charges', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        mode: 'dynamic_qr',
        amountCents: 2_500,
        currency: 'USD',
        concept: 'Café y bolón',
        branchId: 'sucursal-norte',
        registerId: 'caja-01',
        merchantCustomerId: 'merch_notify_1',
      }),
    });
    expect(chargeRes.status).toBe(201);
    const { charge } = (await chargeRes.json()) as { charge: MerchantChargeRecord };

    const txHash = ledger.transfer(charge);
    const payRes = await app.request(`/v1/merchant/charges/${charge.id}/pay`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        amountCents: 2_500,
        txHash,
      }),
    });
    expect(payRes.status).toBe(200);
    expect(await payRes.json()).toMatchObject({ ok: true, charge: { status: 'paid' } });
    expect(webhookCalls).toHaveLength(1);
    const hookCall = webhookCalls[0]!;
    expect(hookCall.url).toBe('https://pos-erp.merchant-ecuador.com/webhooks/pasillo');
    expect(hookCall.event).toBe('charge.paid');
    expect(hookCall.signature).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    const verified = await verifyHmacPayload(hookCall.body, hookCall.signature, webhookSecret, {
      nowSeconds,
    });
    expect(verified).toEqual({ ok: true, timestamp: nowSeconds });

    expect(sentWhatsApp).toHaveLength(1);
    const waAlert = sentWhatsApp[0]!;
    expect(waAlert.to).toBe('593991234567');
    expect(waAlert.body).toContain('Monto: *$25,00 USD*');
    expect(waAlert.body).toContain('Concepto: *Café y bolón*');
    expect(waAlert.body).toContain('Sucursal/Caja: *sucursal-norte/caja-01*');
    expect(waAlert.body).toContain(`Referencia: *${charge.id}*`);
    expect(waAlert.body).not.toContain(txHash);
    expect(waAlert.body).not.toContain('**');
    expect(waAlert.body).not.toContain('*Monto:*');
  });

  test('cancels open charges, rejects cancelling paid charges, and stages paid refunds into HITL pending_approvals without auto-executing', async () => {
    const store = createMemoryHarnessStore();
    const ledger = createMerchantLedger();
    let accepted: string | undefined;
    let allowReview = false;
    const app = createMerchantApp({
      async createRefundReview({ approval, charge }) {
        if (!allowReview) return { ok: false, status: 503, code: 'APPROVAL_UNAVAILABLE' };
        expect(approval.createdByUserId).toBe(charge.merchantCustomerId);
        accepted = approval.id;
        return { ok: true };
      },
      fetchImpl: ledger.fetchImpl,
      store,
      ...defaults,
    });

    const openRes = await app.request('/v1/merchant/charges', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        mode: 'dynamic_qr',
        amountCents: 1_900,
        concept: 'Orden cancelable',
        merchantCustomerId: 'merch_cancel_1',
      }),
    });
    const { charge: openCharge } = (await openRes.json()) as { charge: MerchantChargeRecord };

    const openRefundReject = await app.request(`/v1/merchant/charges/${openCharge.id}/refund`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reason: 'not paid yet' }),
    });
    expect(openRefundReject.status).toBe(409);

    const cancelOpenRes = await app.request(`/v1/merchant/charges/${openCharge.id}/cancel`, {
      method: 'POST',
    });
    expect(cancelOpenRes.status).toBe(200);
    expect(await cancelOpenRes.json()).toMatchObject({
      ok: true,
      charge: { id: openCharge.id, status: 'cancelled' },
    });

    const cancelAgainRes = await app.request(`/v1/merchant/charges/${openCharge.id}/cancel`, {
      method: 'POST',
    });
    expect(cancelAgainRes.status).toBe(409);

    const paidCreateRes = await app.request('/v1/merchant/charges', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        mode: 'dynamic_qr',
        amountCents: 4_500,
        concept: 'Zapatos deportivos',
        branchId: 'sucursal-mall',
        registerId: 'caja-05',
        merchantCustomerId: 'merch_refund_1',
      }),
    });
    const { charge: toPayCharge } = (await paidCreateRes.json()) as {
      charge: MerchantChargeRecord;
    };
    const payRes = await app.request(`/v1/merchant/charges/${toPayCharge.id}/pay`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        amountCents: 4_500,
        txHash: ledger.transfer(toPayCharge),
      }),
    });
    expect(payRes.status).toBe(200);

    const cancelPaidRes = await app.request(`/v1/merchant/charges/${toPayCharge.id}/cancel`, {
      method: 'POST',
    });
    expect(cancelPaidRes.status).toBe(409);
    expect(await cancelPaidRes.json()).toMatchObject({
      ok: false,
      code: 'CHARGE_NOT_CANCELLABLE',
      status: 'paid',
    });

    const issue = () =>
      app.request(`/v1/merchant/charges/${toPayCharge.id}/refund`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reason: 'Talla incorrecta' }),
      });
    expect((await issue()).status).toBe(503);
    expect((await store.getMerchantCharge(toPayCharge.id))?.status).toBe('paid');
    allowReview = true;
    const refundRes = await issue();
    expect(refundRes.status).toBe(202);
    const refundJson = (await refundRes.json()) as {
      ok: boolean;
      status: string;
      approval: { id: string; actionType: string; status: string; amountCents: number };
      charge: MerchantChargeRecord;
    };
    expect(refundJson.ok).toBe(true);
    expect(accepted).toBe(refundJson.approval.id);
    expect(refundJson.status).toBe('refund_pending');
    expect(refundJson.approval.actionType).toBe('wallet.merchant_refund');
    expect(refundJson.approval.status).toBe('pending');
    expect(refundJson.approval.amountCents).toBe(4_500);
    expect(refundJson.charge.status).toBe('refund_pending');
    expect(refundJson.charge.refundApprovalId).toBe(refundJson.approval.id);
    expect(refundJson.charge.refundTxHash).toBeNull();

    const storedApprovals = await store.listPendingApprovals(DEMO_WORKSPACE_ID, 'pending');
    expect(storedApprovals.some((a) => a.id === refundJson.approval.id)).toBe(true);

    const premRefundRes = await app.request(
      `/v1/merchant/charges/${toPayCharge.id}/refund/complete`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refundTxHash: '1'.repeat(64) }),
      }
    );
    expect(premRefundRes.status).toBe(409);
    expect(await premRefundRes.json()).toMatchObject({
      ok: false,
      code: 'REFUND_APPROVAL_REQUIRED',
    });

    await store.decideApproval({
      approvalId: refundJson.approval.id,
      workspaceId: DEMO_WORKSPACE_ID,
      actorUserId: 'merch_refund_1',
      decision: 'approved',
    });

    for (const wrong of [
      { amountCents: 4_499 },
      { memo: 'mchg_unrelated' },
      { payer: ledger.payer },
      { destination: ledgerMerchant.publicKey() },
      { currency: 'EUR' },
    ]) {
      const response = await app.request(`/v1/merchant/charges/${toPayCharge.id}/refund/complete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          refundTxHash: ledger.transfer(toPayCharge, { refund: true, ...wrong }),
        }),
      });
      expect(response.status).toBe(422);
    }
    expect((await store.getMerchantCharge(toPayCharge.id))?.status).toBe('refund_pending');
    const refundTxHash = ledger.transfer(toPayCharge, { refund: true });
    const completeRefundRes = await app.request(
      `/v1/merchant/charges/${toPayCharge.id}/refund/complete`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refundTxHash }),
      }
    );
    expect(completeRefundRes.status).toBe(200);
    expect(await completeRefundRes.json()).toMatchObject({
      ok: true,
      charge: {
        id: toPayCharge.id,
        status: 'refunded',
        refundTxHash,
      },
    });
  });

  test('enforces fail-closed HMAC auth, live Horizon tx verification, and mixed-currency report isolation', async () => {
    const store = createMemoryHarnessStore();
    const secret = 'merchant_auth_test_secret_123456';
    const ledger = createMerchantLedger();
    const missingTx = '8'.repeat(64);

    const app = createMerchantApp({
      store,
      ...defaults,
      requireAuth: true,
      hmacSecret: secret,
      liveRpc: true,
      fetchImpl: ledger.fetchImpl,
    });

    const createPayload = JSON.stringify({
      mode: 'dynamic_qr',
      amountCents: 1_500,
      currency: 'USD',
      concept: 'Auth verified charge',
      merchantCustomerId: 'merch_sec_1',
    });
    const unauthRes = await app.request('/v1/merchant/charges', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: createPayload,
    });
    expect(unauthRes.status).toBe(401);

    const signedCreate = await signHmacPayload(
      merchantSignaturePayload('POST', '/v1/merchant/charges', createPayload),
      secret
    );
    const authedCreateRes = await app.request('/v1/merchant/charges', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-harness-signature': signedCreate.header,
      },
      body: createPayload,
    });
    expect(authedCreateRes.status).toBe(201);
    const { charge: usdCharge } = (await authedCreateRes.json()) as {
      charge: MerchantChargeRecord;
    };

    const replay = await app.request(`/v1/merchant/charges/${usdCharge.id}/cancel`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-harness-signature': signedCreate.header },
      body: createPayload,
    });
    expect(replay.status).toBe(401);
    expect((await store.getMerchantCharge(usdCharge.id))?.status).toBe('open');
    const unverifiedPayPayload = JSON.stringify({ amountCents: 1_500, txHash: missingTx });
    const signedUnverified = await signHmacPayload(
      merchantSignaturePayload(
        'POST',
        `/v1/merchant/charges/${usdCharge.id}/pay`,
        unverifiedPayPayload
      ),
      secret
    );
    const unverifiedPayRes = await app.request(`/v1/merchant/charges/${usdCharge.id}/pay`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-harness-signature': signedUnverified.header,
      },
      body: unverifiedPayPayload,
    });
    expect(unverifiedPayRes.status).toBe(422);
    expect(await unverifiedPayRes.json()).toMatchObject({
      ok: false,
      code: 'TX_NOT_VERIFIED_ON_CHAIN',
    });

    const verifiedPayPayload = JSON.stringify({
      amountCents: 1_500,
      txHash: ledger.transfer(usdCharge),
    });
    const signedVerified = await signHmacPayload(
      merchantSignaturePayload(
        'POST',
        `/v1/merchant/charges/${usdCharge.id}/pay`,
        verifiedPayPayload
      ),
      secret
    );
    const verifiedPayRes = await app.request(`/v1/merchant/charges/${usdCharge.id}/pay`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-harness-signature': signedVerified.header,
      },
      body: verifiedPayPayload,
    });
    expect(verifiedPayRes.status).toBe(200);

    const eurPayload = JSON.stringify({
      mode: 'dynamic_qr',
      amountCents: 2_000,
      currency: 'EUR',
      concept: 'Euro sale',
      merchantCustomerId: 'merch_sec_1',
    });
    const eurCreateRes = await app.request('/v1/merchant/charges', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-harness-signature': (
          await signHmacPayload(
            merchantSignaturePayload('POST', '/v1/merchant/charges', eurPayload),
            secret
          )
        ).header,
      },
      body: eurPayload,
    });
    const { charge: eurCharge } = (await eurCreateRes.json()) as { charge: MerchantChargeRecord };
    const eurPayPayload = JSON.stringify({
      amountCents: 2_000,
      txHash: ledger.transfer(eurCharge),
    });
    await app.request(`/v1/merchant/charges/${eurCharge.id}/pay`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-harness-signature': (
          await signHmacPayload(
            merchantSignaturePayload(
              'POST',
              `/v1/merchant/charges/${eurCharge.id}/pay`,
              eurPayPayload
            ),
            secret
          )
        ).header,
      },
      body: eurPayPayload,
    });

    const reportPath = '/v1/merchant/reports/sales';
    const reportSig = await signHmacPayload(merchantSignaturePayload('GET', reportPath), secret);
    const mixedReportRes = await app.request(reportPath, {
      headers: { 'x-harness-signature': reportSig.header },
    });
    expect(mixedReportRes.status).toBe(200);
    expect(await mixedReportRes.json()).toMatchObject({
      ok: true,
      mixedCurrencies: true,
      totalSalesCents: null,
      byCurrency: {
        USD: { totalSalesCents: 1_500, transactionCount: 1 },
        EUR: { totalSalesCents: 2_000, transactionCount: 1 },
      },
    });
  });

  test('computes branch/register sales reports, rejects arbitrary delivery destinations and consolidates 1-day UTC payouts', async () => {
    const store = createMemoryHarnessStore();
    let nowIso = '2026-06-15T10:00:00.000Z';
    const ledger = createMerchantLedger();
    const app = createMerchantApp({
      fetchImpl: ledger.fetchImpl,
      store,
      ...defaults,
      now: () => new Date(nowIso),
    });

    async function createAndPay(input: {
      readonly amountCents: number;
      readonly branchId: string;
      readonly registerId: string;
      readonly concept: string;
      readonly whenIso: string;
    }) {
      nowIso = input.whenIso;
      const createRes = await app.request('/v1/merchant/charges', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          mode: 'dynamic_qr',
          amountCents: input.amountCents,
          currency: 'USD',
          concept: input.concept,
          branchId: input.branchId,
          registerId: input.registerId,
          merchantCustomerId: 'merch_reports_1',
        }),
      });
      const { charge } = (await createRes.json()) as { charge: MerchantChargeRecord };
      const txHash = ledger.transfer(charge);
      await app.request(`/v1/merchant/charges/${charge.id}/pay`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ amountCents: input.amountCents, txHash }),
      });
    }

    await createAndPay({
      amountCents: 1_000,
      branchId: 'norte',
      registerId: 'caja-1',
      concept: 'Venta 1',
      whenIso: '2026-06-15T10:00:00.000Z',
    });
    await createAndPay({
      amountCents: 2_500,
      branchId: 'norte',
      registerId: 'caja-2',
      concept: 'Venta 2',
      whenIso: '2026-06-15T18:30:00.000Z',
    });
    await createAndPay({
      amountCents: 4_000,
      branchId: 'sur',
      registerId: 'caja-1',
      concept: 'Venta 3',
      whenIso: '2026-06-16T09:15:00.000Z',
    });

    await app.request('/v1/merchant/charges', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        mode: 'dynamic_qr',
        amountCents: 9_999,
        concept: 'Sin pagar',
        branchId: 'norte',
        registerId: 'caja-1',
        merchantCustomerId: 'merch_reports_1',
      }),
    });

    const allSalesRes = await app.request('/v1/merchant/reports/sales');
    expect(allSalesRes.status).toBe(200);
    const allSales = (await allSalesRes.json()) as {
      ok: boolean;
      totalSalesCents: number;
      transactionCount: number;
      byBranch: Record<string, { totalSalesCents: number; transactionCount: number }>;
      byRegister: Record<string, { totalSalesCents: number; transactionCount: number }>;
      transactions: MerchantChargeRecord[];
    };
    expect(allSales).toMatchObject({
      totals: [
        {
          currency: 'USD',
          grossCents: 7500,
          netCents: 7500,
          salesCount: 3,
          refundCents: 0,
          refundCount: 0,
        },
      ],
    });
    expect(allSales.transactions).toHaveLength(3);
    for (const row of allSales.transactions) {
      expect(row.metadata).toBeUndefined();
      expect(row.paymentCode).toBeUndefined();
      expect(row.payerAddress).toBeUndefined();
    }
    for (const endpoint of ['sales', 'payouts']) {
      for (const range of ['from=2026-02-30', 'to=2026-05-02&from=2026-06-02']) {
        expect((await app.request('/v1/merchant/reports/' + endpoint + '?' + range)).status).toBe(
          400
        );
      }
    }
    expect(allSales.totalSalesCents).toBe(7_500);
    expect(allSales.transactionCount).toBe(3);
    expect(allSales.byBranch['norte']).toMatchObject({
      totalSalesCents: 3_500,
      transactionCount: 2,
    });
    expect(allSales.byBranch['sur']).toMatchObject({
      totalSalesCents: 4_000,
      transactionCount: 1,
    });
    expect(allSales.byRegister['norte/caja-2']).toMatchObject({
      totalSalesCents: 2_500,
      transactionCount: 1,
    });

    const filteredRes = await app.request(
      '/v1/merchant/reports/sales?branchId=norte&registerId=caja-1&from=2026-06-15&to=2026-06-15'
    );
    expect(filteredRes.status).toBe(200);
    expect(await filteredRes.json()).toMatchObject({
      ok: true,
      totalSalesCents: 1_000,
      transactionCount: 1,
    });

    const smsScheduleRes = await app.request('/v1/merchant/reports/schedules', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        cadence: 'daily',
        deliveryChannel: 'sms',
        destination: '+593991234567',
      }),
    });
    expect(smsScheduleRes.status).toBe(400);
    expect(await smsScheduleRes.json()).toMatchObject({
      ok: false,
      code: 'SMS_CHANNEL_FORBIDDEN',
    });

    const ssrfScheduleRes = await app.request('/v1/merchant/reports/schedules', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        cadence: 'weekly',
        deliveryChannel: 'webhook',
        destination: 'http://127.0.0.1/report',
      }),
    });
    expect(ssrfScheduleRes.status).toBe(400);
    expect(await ssrfScheduleRes.json()).toMatchObject({ ok: false, code: 'SECURITY_BLOCK' });

    const schedulePayloads = [
      {
        cadence: 'daily',
        deliveryChannel: 'whatsapp',
        destination: '593991234567',
        branchId: 'norte',
      },
      { cadence: 'weekly', deliveryChannel: 'email_export', destination: 'finanzas@tienda.ec' },
      {
        cadence: 'biweekly',
        deliveryChannel: 'webhook',
        destination: 'https://erp.tienda.ec/reports',
      },
      { cadence: 'monthly', deliveryChannel: 'whatsapp', destination: '593998887777' },
    ];
    const scheduleResponses = await Promise.all(
      schedulePayloads.map((entry) =>
        app.request('/v1/merchant/reports/schedules', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(entry),
        })
      )
    );
    for (const [index, res] of scheduleResponses.entries()) {
      const whatsapp = schedulePayloads[index]?.deliveryChannel === 'whatsapp';
      expect(res.status).toBe(whatsapp ? 403 : 400);
      expect(await res.json()).toMatchObject({
        ok: false,
        code: whatsapp ? 'WALLET_SESSION_REQUIRED' : 'UNSUPPORTED_DELIVERY_CHANNEL',
      });
    }

    const listSchedulesRes = await app.request('/v1/merchant/reports/schedules');
    expect(listSchedulesRes.status).toBe(400);
    expect(await listSchedulesRes.json()).toMatchObject({ code: 'MERCHANT_REQUIRED' });
    expect(await store.listMerchantReportSchedules(DEMO_WORKSPACE_ID)).toEqual([]);

    const payoutsRes = await app.request('/v1/merchant/reports/payouts');
    expect(payoutsRes.status).toBe(200);
    const payouts = (await payoutsRes.json()) as {
      ok: boolean;
      totalConsolidatedCents: number;
      dailyPayouts: Array<{
        settlementDayIso: string;
        transactionCount: number;
        grossAmountCents: number;
        currency: string;
        branches: string[];
      }>;
    };
    expect(payouts.ok).toBe(true);
    expect(payouts.totalConsolidatedCents).toBe(7_500);
    expect(payouts.dailyPayouts).toMatchObject([
      {
        settlementDayIso: '2026-06-16',
        transactionCount: 1,
        grossAmountCents: 4_000,
        netPayoutCents: 4_000,
        refundedAmountCents: 0,
        currency: 'USD',
        branches: ['sur'],
      },
      {
        settlementDayIso: '2026-06-15',
        transactionCount: 2,
        grossAmountCents: 3_500,
        currency: 'USD',
        branches: ['norte'],
      },
    ]);
  });

  test('mountMerchantRoutes mounts cleanly on unified Hono host without clobbering /health', async () => {
    interface UnifiedEnv extends MerchantWorkerEnv {
      readonly CUSTOM_FLAG?: string;
    }
    interface UnifiedVars {
      readonly traceId: string;
    }

    const store = createMemoryHarnessStore();
    const host = new Hono<{ Bindings: UnifiedEnv; Variables: UnifiedVars }>();
    host.get('/health', (c) =>
      c.json({ ok: true, owner: 'unified-api', merchant: getMerchantHealthPayload() })
    );
    mountMerchantRoutes(host, {
      store,
      ...defaults,
      skipSharedRoutes: true,
    });

    const healthRes = await host.request('/health');
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toMatchObject({
      ok: true,
      owner: 'unified-api',
      merchant: { ok: true, service: 'stellar-whatsapp-merchant' },
    });

    const chargeRes = await host.request('/v1/merchant/charges', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        mode: 'payment_link',
        amountCents: 500,
        concept: 'Unified mount smoke',
        merchantCustomerId: 'merch_unified_1',
      }),
    });
    expect(chargeRes.status).toBe(201);
  });
});
