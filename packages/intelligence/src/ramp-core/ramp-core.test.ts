import { describe, expect, test } from 'bun:test';
import {
  CORRIDOR_CATALOG,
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
  cashLimits,
  priceCashWithdrawal,
  validateEcuadorCedulaOrRuc,
  validateMexicanClabe,
  type OfframpSettlementState,
  type RemittanceCountryCode,
} from './index';

describe('@stellar-whatsapp/ramp-core', () => {
  const usd = { sendAmountCents: 20_000, sendCurrency: 'USD' } as const;
  const eur = { ...usd, sendCurrency: 'EUR' } as const;
  const fees = { enabled: true, feeFixed: 0.25, feePercent: 0.5 };
  const displayed = { fromAmount: '200', toAmount: '217.007', rate: '1.085035' };

  test('the confirmed conversion amount sets the USD fee base, with exact rounding at whole cents', () => {
    expect(priceCashWithdrawal(usd, fees)).toEqual({
      ok: true,
      feeCents: 125,
      receiveAmountCents: 19875,
      fxRate: '1',
    });
    expect(priceCashWithdrawal(eur, fees, displayed)).toEqual({
      ok: true,
      feeCents: 134,
      receiveAmountCents: 21566,
      fxRate: '1.085035',
    });
    expect(priceCashWithdrawal(usd, { enabled: true, feeFixed: 0 })).toMatchObject({
      ok: true,
      feeCents: 0,
      receiveAmountCents: 20000,
    });
    expect(priceCashWithdrawal(usd, { ...fees, feeMinimum: 1.25001 })).toMatchObject({
      ok: true,
      feeCents: 126,
    });
    expect(centsToDollarString(dollarStringToCents('199.20'))).toBe('199.20');
    expect(centsToDollarString(dollarStringToCents('-42.05'))).toBe('-42.05');
    expect(() => dollarStringToCents('')).toThrow('Invalid dollar string');
    expect(() => dollarStringToCents('.')).toThrow('Invalid dollar string');
  });

  test('enforces INV-18 strict dollar/cent parsing, safe integer bounds, and exact round-trips', () => {
    for (const invalid of [
      '',
      '   ',
      '.',
      '-',
      '.50',
      '-.50',
      '10.',
      '+10.00',
      '1,000.00',
      '1.-5',
      '10.999',
      '1.2.3',
      '1e2',
      'NaN',
      'Infinity',
      '90071992547409.92',
      '-90071992547409.92',
      '99999999999999999999999.99',
    ]) {
      expect(() => dollarStringToCents(invalid)).toThrow('Invalid dollar string');
    }

    expect(dollarStringToCents('0')).toBe(0);
    expect(dollarStringToCents('0.0')).toBe(0);
    expect(Object.is(dollarStringToCents('-0.00'), 0)).toBe(true);
    expect(dollarStringToCents(' 12.5 ')).toBe(1_250);
    expect(dollarStringToCents('12')).toBe(1_200);
    expect(dollarStringToCents('-42.05')).toBe(-4_205);
    expect(dollarStringToCents('90071992547409.91')).toBe(Number.MAX_SAFE_INTEGER);
    expect(dollarStringToCents('-90071992547409.91')).toBe(-Number.MAX_SAFE_INTEGER);

    for (const invalidCents of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      -0.5,
      10.5,
      Number.MAX_SAFE_INTEGER + 1,
      -Number.MAX_SAFE_INTEGER - 1,
      1e25,
    ]) {
      expect(() => centsToDollarString(invalidCents)).toThrow('safe integer');
    }

    for (const safeCents of [
      0,
      1,
      -1,
      5,
      -5,
      100,
      19_920,
      -4_205,
      9_007_199_254_740_899,
      Number.MAX_SAFE_INTEGER,
      -Number.MAX_SAFE_INTEGER,
    ]) {
      const formatted = centsToDollarString(safeCents);
      expect(dollarStringToCents(formatted)).toBe(safeCents);
    }
    expect(centsToDollarString(-0)).toBe('0.00');
  });

  test('INV-19 rejects unpriced, out-of-range and unsafe cash estimates', () => {
    for (const sendAmountCents of [
      0,
      -100,
      1,
      25,
      99,
      10.5,
      NaN,
      Infinity,
      Number.MAX_SAFE_INTEGER + 1,
      1e25,
    ]) {
      expect(priceCashWithdrawal({ ...usd, sendAmountCents }, fees)).toEqual({
        ok: false,
        reason: 'invalid_amount',
      });
    }
    for (const terms of [
      { enabled: false, feeFixed: 0 },
      { enabled: true },
      { ...fees, feePercent: 101 },
      { ...fees, feeFixed: NaN },
      { ...fees, feeMinimum: -1 },
    ]) {
      expect(priceCashWithdrawal(usd, terms)).toEqual({ ok: false, reason: 'missing_fees' });
    }
    expect(cashLimits({ ...fees, minAmount: 10.500001, maxAmount: 12.99999 })).toEqual({
      minimumCents: 1051,
      maximumCents: 1299,
    });
    expect(cashLimits({ ...fees, minAmount: 1.004, maxAmount: 1.009 })).toBeNull();
    expect(priceCashWithdrawal(usd, { ...fees, maxAmount: 199.999 })).toEqual({
      ok: false,
      reason: 'outside_limits',
    });
    expect(priceCashWithdrawal(eur, { ...fees, minAmount: 217.01 }, displayed)).toEqual({
      ok: false,
      reason: 'outside_limits',
    });
    expect(priceCashWithdrawal(usd, { ...fees, feeFixed: 201 })).toEqual({
      ok: false,
      reason: 'below_fee',
    });
    for (const invalid of [
      { fromAmount: '199.99' },
      { toAmount: '-1' },
      { toAmount: '1e25' },
      { toAmount: '0.00001' },
    ]) {
      expect(priceCashWithdrawal(eur, fees, { ...displayed, ...invalid })).toEqual({
        ok: false,
        reason: 'invalid_conversion',
      });
    }
  });

  test('EUR withdrawals never infer or substitute a live rate', () => {
    for (const rate of [undefined, '0', '-1.08', 'NaN', 'Infinity', '1e3', '']) {
      let caught: unknown;
      try {
        priceCashWithdrawal(eur, fees, rate === undefined ? undefined : { ...displayed, rate });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ProviderNotConfiguredError);
      expect(isProviderNotConfiguredError(caught)).toBe(true);
      expect(caught).toMatchObject({ provider: 'FX_RATE_EUR_USD' });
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

  test('the regional directory describes address formats without inventing provider availability', () => {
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

    for (const country of expectedCountries) {
      const entry = getCorridorSpec(country);
      expect(entry).toEqual(CORRIDOR_CATALOG[country]);
      expect(entry.countryCode).toBe(country);
      expect(entry.deliveryRails.length).toBeGreaterThan(0);
      expect(Object.keys(entry).sort()).toEqual([
        'countryCode',
        'countryName',
        'deliveryRails',
        'receiveCurrency',
      ]);
    }
  });
});
