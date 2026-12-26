import { describe, expect, test } from 'bun:test';
import {
  CORRIDOR_CATALOG,
  CORRIDOR_FEE_BPS,
  ProviderNotConfiguredError,
  SUPPORTED_REMITTANCE_COUNTRIES,
  centsToDollarString,
  dollarStringToCents,
  getCorridorSpec,
  isProviderNotConfiguredError,
  isRemittanceCountryCode,
  isValidEcuadorCedulaOrRuc,
  isValidMexicanClabe,
  listCorridors,
  quoteEcuadorOfframp,
  quoteRemittanceCorridor,
  validateEcuadorCedulaOrRuc,
  validateMexicanClabe,
  type CorridorSettlementMode,
  type OfframpSettlementState,
  type RemittanceCountryCode,
} from './index';

describe('@stellar-whatsapp/ramp-core', () => {
  test('quotes US-EC, EC-EC, and EU-EC corridors through quoteEcuadorOfframp and converts dollar amounts', () => {
    const fixedNow = new Date('2026-12-25T18:00:00.000Z');
    const usdQuote = quoteEcuadorOfframp({
      sendAmountCents: 20_000,
      sendCurrency: 'USD',
      now: fixedNow,
    });
    expect(usdQuote.corridor).toBe('US-EC');
    expect(usdQuote.feeBps).toBe(CORRIDOR_FEE_BPS['US-EC']);
    expect(usdQuote.feeCents).toBe(80);
    expect(usdQuote.receiveAmountCents).toBe(19_920);
    expect(usdQuote.requiresStableFx).toBe(false);
    expect(usdQuote.expiresAt).toBe('2026-12-25T18:05:00.000Z');

    const domesticQuote = quoteEcuadorOfframp({
      sendAmountCents: 1_000,
      sendCurrency: 'USD',
      corridor: 'EC-EC',
      now: fixedNow,
    });
    expect(domesticQuote.corridor).toBe('EC-EC');
    expect(domesticQuote.feeCents).toBe(25);
    expect(domesticQuote.receiveAmountCents).toBe(975);

    const eurQuote = quoteEcuadorOfframp({
      sendAmountCents: 20_000,
      sendCurrency: 'EUR',
      eurToUsdRate: 1.085,
      now: fixedNow,
    });
    expect(eurQuote.corridor).toBe('EU-EC');
    expect(eurQuote.feeBps).toBe(CORRIDOR_FEE_BPS['EU-EC']);
    expect(eurQuote.feeCents).toBe(130);
    expect(eurQuote.fxRate).toBe('1.085000');
    expect(eurQuote.requiresStableFx).toBe(true);
    expect(eurQuote.receiveAmountCents).toBe(Math.round((20_000 - 130) * 1.085));

    expect(centsToDollarString(dollarStringToCents('199.20'))).toBe('199.20');
    expect(centsToDollarString(dollarStringToCents('-42.05'))).toBe('-42.05');
    expect(() => dollarStringToCents('')).toThrow('Invalid dollar string');
    expect(() => dollarStringToCents('.')).toThrow('Invalid dollar string');
    expect(() => quoteEcuadorOfframp({ sendAmountCents: 0, sendCurrency: 'USD' })).toThrow(
      'sendAmountCents must be a positive integer.'
    );
    expect(() => quoteEcuadorOfframp({ sendAmountCents: 10.5, sendCurrency: 'USD' })).toThrow(
      'sendAmountCents must be a positive integer.'
    );
  });

  test('fails closed with ProviderNotConfiguredError when EU-EC quote lacks a live positive EUR/USD rate', () => {
    for (const invalidRate of [undefined, 0, -1.08, Number.NaN, Number.POSITIVE_INFINITY]) {
      let caught: unknown;
      try {
        quoteEcuadorOfframp({
          sendAmountCents: 20_000,
          sendCurrency: 'EUR',
          ...(invalidRate !== undefined ? { eurToUsdRate: invalidRate } : {}),
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ProviderNotConfiguredError);
      expect(isProviderNotConfiguredError(caught)).toBe(true);
      if (isProviderNotConfiguredError(caught)) {
        expect(caught.code).toBe('PROVIDER_NOT_CONFIGURED');
        expect(caught.provider).toBe('FX_RATE_EUR_USD');
        expect(caught.missingEnvVars).toEqual(['FX_SERVICE', 'STELLAR_HORIZON_URL']);
      }
    }

    expect(isProviderNotConfiguredError(new Error('unrelated'))).toBe(false);
  });

  test('models Stellar-native OfframpSettlementState transitions without bank partner states', () => {
    const states: readonly OfframpSettlementState[] = [
      { status: 'quoted', quoteId: 'q_ec_1', expiresAt: '2026-12-25T18:05:00.000Z' },
      {
        status: 'anchor_pending',
        quoteId: 'q_ec_1',
        anchorDomain: 'stellar.moneygram.com',
        anchorReference: 'sep24_tx_01',
      },
      {
        status: 'paid',
        quoteId: 'q_ec_1',
        anchorDomain: 'mykobo.co',
        settlementReference: 'xlm_tx_hash_01',
        settledAt: '2026-12-25T18:04:00.000Z',
      },
      {
        status: 'paid',
        quoteId: 'q_ec_2',
        settlementReference: 'xlm_direct_hash_02',
        settledAt: '2026-12-25T18:04:30.000Z',
      },
    ];
    expect(states.map((s) => s.status)).toEqual(['quoted', 'anchor_pending', 'paid', 'paid']);
  });

  test('validates real Ecuadorian cédula and RUC Modulo-10 / Modulo-11 check digits', () => {
    const cedula = validateEcuadorCedulaOrRuc('1710034065');
    expect(cedula).toEqual({
      ok: true,
      normalized: '1710034065',
      kind: 'cedula',
      provinceCode: '17',
    });

    const cedulaZeroCheck = validateEcuadorCedulaOrRuc('1710034560');
    expect(cedulaZeroCheck.ok).toBe(true);

    const abroadCedula = validateEcuadorCedulaOrRuc('3010034068');
    expect(abroadCedula).toEqual({
      ok: true,
      normalized: '3010034068',
      kind: 'cedula',
      provinceCode: '30',
    });

    const naturalRuc = validateEcuadorCedulaOrRuc('1710034065001');
    expect(naturalRuc).toEqual({
      ok: true,
      normalized: '1710034065001',
      kind: 'ruc_natural',
      provinceCode: '17',
    });

    const sriPublicRuc = validateEcuadorCedulaOrRuc('1760013210001');
    expect(sriPublicRuc).toEqual({
      ok: true,
      normalized: '1760013210001',
      kind: 'ruc_public',
      provinceCode: '17',
    });

    const privateRucA = validateEcuadorCedulaOrRuc('1790010937001');
    expect(privateRucA).toEqual({
      ok: true,
      normalized: '1790010937001',
      kind: 'ruc_private',
      provinceCode: '17',
    });

    const privateRucB = validateEcuadorCedulaOrRuc('1790368718001');
    expect(privateRucB).toEqual({
      ok: true,
      normalized: '1790368718001',
      kind: 'ruc_private',
      provinceCode: '17',
    });

    expect(isValidEcuadorCedulaOrRuc('1710034064')).toBe(false);
    expect(isValidEcuadorCedulaOrRuc('1760013220001')).toBe(false);
    expect(isValidEcuadorCedulaOrRuc('1790010938001')).toBe(false);
    expect(isValidEcuadorCedulaOrRuc('2510034065')).toBe(false);
    expect(isValidEcuadorCedulaOrRuc('0010034065')).toBe(false);
    expect(isValidEcuadorCedulaOrRuc('1710034065000')).toBe(false);
    expect(isValidEcuadorCedulaOrRuc('1760013210000')).toBe(false);
    expect(isValidEcuadorCedulaOrRuc('1790010937000')).toBe(false);
    expect(isValidEcuadorCedulaOrRuc('1770034065001')).toBe(false);
    expect(isValidEcuadorCedulaOrRuc('171003406')).toBe(false);
    expect(isValidEcuadorCedulaOrRuc('171003406X')).toBe(false);
  });

  test('validates real 18-digit Mexican CLABE check digits', () => {
    const valid = validateMexicanClabe('032180000118359719');
    expect(valid).toEqual({
      ok: true,
      normalized: '032180000118359719',
      bankCode: '032',
      branchCode: '180',
      accountNumber: '00011835971',
      checkDigit: '9',
    });

    expect(isValidMexicanClabe('002010077777777771')).toBe(true);
    expect(isValidMexicanClabe('032180000118359010')).toBe(true);

    expect(isValidMexicanClabe('032180000118359718')).toBe(false);
    expect(isValidMexicanClabe('000000000000000000')).toBe(false);
    expect(isValidMexicanClabe('03218000011835971')).toBe(false);
    expect(isValidMexicanClabe('0321800001183597190')).toBe(false);
    expect(isValidMexicanClabe('03218000011835971A')).toBe(false);
  });

  test('exposes all 11 LATAM corridors with crypto-native settlement modes and enforces liveFxRate on cross-currency quotes', () => {
    const expectedCountries: readonly RemittanceCountryCode[] = [
      'EC',
      'MX',
      'CO',
      'BR',
      'GT',
      'HN',
      'SV',
      'DO',
      'NI',
      'PE',
      'CR',
    ];
    expect(SUPPORTED_REMITTANCE_COUNTRIES).toEqual(expectedCountries);
    expect(listCorridors()).toHaveLength(11);
    expect(isRemittanceCountryCode('EC')).toBe(true);
    expect(isRemittanceCountryCode('ZZ')).toBe(false);

    const verifiedAnchorDomains = new Set([
      'stellar.moneygram.com',
      'etherfuse.com',
      'anclap.com',
      'clpx.finance',
      'mykobo.co',
    ]);
    const allowedSettlementModes = new Set<CorridorSettlementMode>([
      'stellar_usdc_1to1',
      'stellar_sep24_anchor',
      'arc_fx_bridge',
    ]);
    for (const country of expectedCountries) {
      const spec = getCorridorSpec(country);
      expect(spec).toEqual(CORRIDOR_CATALOG[country]);
      expect(spec.deliveryRails.length).toBeGreaterThan(0);
      expect(spec.supportedBanksOrWallets.length).toBeGreaterThan(0);
      expect(spec.feeBps).toBeGreaterThan(0);
      expect(allowedSettlementModes.has(spec.settlementMode)).toBe(true);
      for (const domain of spec.anchorDomains) {
        expect(verifiedAnchorDomains.has(domain)).toBe(true);
      }
    }

    const fixedNow = new Date('2026-12-25T18:00:00.000Z');
    const ecQuote = quoteRemittanceCorridor({
      sendAmountCents: 20_000,
      sendCurrency: 'USD',
      destinationCountry: 'EC',
      deliveryRail: 'bank_deposit',
      now: fixedNow,
    });
    expect(ecQuote.corridor).toBe('US-EC');
    expect(ecQuote.receiveCurrency).toBe('USD');
    expect(ecQuote.requiresFxConversion).toBe(false);
    expect(ecQuote.fxRate).toBe('1.000000');
    expect(ecQuote.feeCents).toBe(80);
    expect(ecQuote.receiveAmountCents).toBe(19_920);
    expect(ecQuote.settlementMode).toBe('stellar_usdc_1to1');
    expect(ecQuote.supportedBanksOrWallets).toEqual([
      'Stellar USDC Wallet',
      'MoneyGram Access',
      'Deuna',
      'MYKOBO SEP-24',
    ]);
    expect(ecQuote.expiresAt).toBe('2026-12-25T18:05:00.000Z');

    const svQuote = quoteRemittanceCorridor({
      sendAmountCents: 10_000,
      sendCurrency: 'USD',
      destinationCountry: 'SV',
      now: fixedNow,
    });
    expect(svQuote.requiresFxConversion).toBe(false);
    expect(svQuote.settlementMode).toBe('stellar_usdc_1to1');
    expect(svQuote.receiveAmountCents).toBe(9_960);

    const mxQuote = quoteRemittanceCorridor({
      sendAmountCents: 20_000,
      sendCurrency: 'USD',
      destinationCountry: 'MX',
      deliveryRail: 'bank_deposit',
      liveFxRate: 17.25,
      now: fixedNow,
    });
    expect(mxQuote.corridor).toBe('US-MX');
    expect(mxQuote.receiveCurrency).toBe('MXN');
    expect(mxQuote.requiresFxConversion).toBe(true);
    expect(mxQuote.feeCents).toBe(100);
    expect(mxQuote.receiveAmountCents).toBe(343_275);
    expect(mxQuote.settlementMode).toBe('arc_fx_bridge');
    expect(mxQuote.anchorDomains).toContain('etherfuse.com');

    for (const country of ['MX', 'CO', 'BR', 'GT', 'HN', 'DO', 'NI', 'PE', 'CR'] as const) {
      expect(() =>
        quoteRemittanceCorridor({
          sendAmountCents: 10_000,
          sendCurrency: 'USD',
          destinationCountry: country,
        })
      ).toThrow('liveFxRate must be a positive finite number');
    }

    expect(() =>
      quoteRemittanceCorridor({
        sendAmountCents: 10_000,
        sendCurrency: 'EUR',
        destinationCountry: 'EC',
      })
    ).toThrow('liveFxRate must be a positive finite number');

    expect(() =>
      quoteRemittanceCorridor({
        sendAmountCents: 10_000,
        sendCurrency: 'USD',
        destinationCountry: 'BR',
        liveFxRate: 0,
      })
    ).toThrow('liveFxRate must be a positive finite number');

    expect(() =>
      quoteRemittanceCorridor({
        sendAmountCents: 10_000,
        sendCurrency: 'USD',
        destinationCountry: 'GT',
        deliveryRail: 'mobile_wallet',
        liveFxRate: 7.75,
      })
    ).toThrow('Delivery rail "mobile_wallet" is not supported for GT');
  });
});
