import { describe, expect, test } from 'bun:test';
import {
  centsToDollarString,
  createCircleMintProvider,
  createEcuadorBankAdapter,
  dollarStringToCents,
  quoteEcuadorOfframp,
} from './index';

describe('@stellar-whatsapp/ramp-core', () => {
  test('quotes US-EC ($200 -> $0.80 fee -> $199.20) and EU-EC corridors accurately', () => {
    const usdQuote = quoteEcuadorOfframp({ sendAmountCents: 20_000, sendCurrency: 'USD' });
    expect(usdQuote.corridor).toBe('US-EC');
    expect(usdQuote.feeCents).toBe(80);
    expect(usdQuote.receiveAmountCents).toBe(19_920);
    expect(usdQuote.requiresStableFx).toBe(false);

    const eurQuote = quoteEcuadorOfframp({
      sendAmountCents: 20_000,
      sendCurrency: 'EUR',
      eurToUsdRate: 1.085,
    });
    expect(eurQuote.corridor).toBe('EU-EC');
    expect(eurQuote.requiresStableFx).toBe(true);
    expect(eurQuote.receiveAmountCents).toBeGreaterThan(20_000);
    expect(centsToDollarString(dollarStringToCents('199.20'))).toBe('199.20');
  });

  test('Circle Mint provider rejects direct C... Soroban payouts and supports classic G... with memo', async () => {
    const cm = createCircleMintProvider({
      apiUrl: 'https://api-sandbox.circle.com',
      mock: true,
    });
    expect(await cm.healthCheck()).toBe(true);

    await expect(
      cm.transferAsset({
        destinationAddress: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75',
        chain: 'XLM',
        amountCents: 20_000,
        currency: 'USD',
        idempotencyKey: 'idem_bad_c_addr',
      })
    ).rejects.toThrow('classic G... treasury address');

    const transfer = await cm.transferAsset({
      destinationAddress: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
      chain: 'XLM',
      addressTag: '1048291',
      amountCents: 20_000,
      currency: 'USD',
      idempotencyKey: 'idem_good_g_addr',
    });
    expect(transfer.status).toBe('completed');

    const redeem = await cm.redeemToUsdWire({
      amountCents: 19_920,
      currency: 'USD',
      idempotencyKey: 'idem_redeem_ec',
    });
    expect(redeem.status).toBe('completed');
  });

  test('Ecuador bank adapters parse Produbanco/Pichincha webhooks and simulate USD release', async () => {
    const produbanco = createEcuadorBankAdapter({ bankId: 'produbanco', mock: true });
    const pichincha = createEcuadorBankAdapter({ bankId: 'pichincha', mock: true });

    const pbRelease = await produbanco.releaseUsd({
      releaseId: 'rel_quito_001',
      bankId: 'produbanco',
      amountCents: 19_920,
      recipientName: 'María Vera',
      recipientCedulaOrRuc: '1719843210',
      recipientAccountNumber: '2201984712',
      reference: 'PASILLO-QUITO-001',
    });
    expect(pbRelease.status).toBe('completed');
    expect(pbRelease.bankReference).toStartWith('PB-');

    const bpDeposit = pichincha.parseDepositWebhook({
      id: 'bp_tx_99',
      monto: 200,
      nombre_emisor: 'Carlos Andrade',
      cedula: '0912345678',
      referencia: 'PASILLO-DEP-1',
    });
    expect(bpDeposit.amountCents).toBe(20_000);
    expect(bpDeposit.bankId).toBe('pichincha');
  });
});
