import { describe, expect, test } from 'bun:test';
import {
  detectMessageLocale,
  formatLocaleMoney,
  formatMoneyWithCode,
  formatQuoteAmount,
  getLocaleBundle,
  getMessages,
  getTextDirection,
  isolateLtr,
  LOCALE_CATALOG,
  MESSAGES_BY_LANGUAGE,
  normalizeSupportedLocale,
  parseAcceptLanguageHeader,
  SUPPORTED_LANGUAGE_CODES,
  t,
} from './index';

const CRYPTO_JARGON_RE =
  /\b(usdc|eurc|xlm|soroban|evm|gas|wei|gwei|cctp|passkey_hash|0x[a-f0-9]{16,}|G[A-Z2-7]{55}|C[A-Z2-7]{55})\b/i;

function flattenStrings(obj: unknown, prefix = ''): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  if (typeof obj === 'string') {
    return [[prefix, obj]];
  }
  if (typeof obj === 'object' && obj !== null) {
    for (const [key, val] of Object.entries(obj)) {
      const next = prefix ? `${prefix}.${key}` : key;
      out.push(...flattenStrings(val, next));
    }
  }
  return out;
}

describe('@stellar-whatsapp/i18n', () => {
  test('covers all 4 core languages (en, es, pt, ar) with complete non-empty message keys', () => {
    expect(SUPPORTED_LANGUAGE_CODES).toEqual(['en', 'es', 'pt', 'ar']);
    const englishEntries = flattenStrings(MESSAGES_BY_LANGUAGE.en);
    const englishKeys = englishEntries.map(([k]) => k).sort();

    for (const code of SUPPORTED_LANGUAGE_CODES) {
      expect(LOCALE_CATALOG[code]).toBeDefined();
      const pack = MESSAGES_BY_LANGUAGE[code];
      expect(pack).toBeDefined();
      const entries = flattenStrings(pack);
      expect(entries.map(([k]) => k).sort()).toEqual(englishKeys);
      for (const [key, value] of entries) {
        expect(value.trim().length, `${code}.${key} must be non-empty`).toBeGreaterThan(0);
      }
      if (code !== 'en') {
        expect(
          pack.whatsapp.onboardingActionLabel,
          `${code} must be translated, not copied from en`
        ).not.toBe(MESSAGES_BY_LANGUAGE.en.whatsapp.onboardingActionLabel);
        expect(pack.web.yellowTrayTitle, `${code} web UI must be translated`).not.toBe(
          MESSAGES_BY_LANGUAGE.en.web.yellowTrayTitle
        );
      }
    }
  });

  test('obeys Meta WhatsApp character limits across all 4 core languages', () => {
    for (const code of SUPPORTED_LANGUAGE_CODES) {
      const m = getMessages(code);
      const max20: Array<[string, string]> = [
        ['onboardingActionLabel', m.whatsapp.onboardingActionLabel],
        ['menu.buttonText', m.whatsapp.menu.buttonText],
        ['flowSend.ctaLabel', m.whatsapp.flowSend.ctaLabel],
        ['flowFx.ctaLabel', m.whatsapp.flowFx.ctaLabel],
        ['remittance.reviewAction', m.whatsapp.remittance.reviewAction],
        ['remittance.viewReceiptAction', m.whatsapp.remittance.viewReceiptAction],
        ['approvalCards.confirmButton', m.whatsapp.approvalCards.confirmButton],
        ['otp.myWorkspacesAction', m.whatsapp.otp.myWorkspacesAction],
        ['otp.approvalReviewAction', m.whatsapp.otp.approvalReviewAction],
      ];
      for (const [field, value] of max20) {
        expect(value.length, `${code}.${field}="${value}" exceeds 20 chars`).toBeLessThanOrEqual(
          20
        );
      }

      const max24: Array<[string, string]> = [
        ['menu.sectionWallet', m.whatsapp.menu.sectionWallet],
        ['menu.sectionTransfers', m.whatsapp.menu.sectionTransfers],
        ['menu.rowBalanceTitle', m.whatsapp.menu.rowBalanceTitle],
        ['menu.rowWalletTitle', m.whatsapp.menu.rowWalletTitle],
        ['menu.rowSendTitle', m.whatsapp.menu.rowSendTitle],
        ['menu.rowFxTitle', m.whatsapp.menu.rowFxTitle],
        ['menu.rowApprovalsTitle', m.whatsapp.menu.rowApprovalsTitle],
      ];
      for (const [field, value] of max24) {
        expect(value.length, `${code}.${field}="${value}" exceeds 24 chars`).toBeLessThanOrEqual(
          24
        );
      }

      const max60: Array<[string, string]> = [
        ['ctaFooter', m.whatsapp.ctaFooter],
        ['menu.header', m.whatsapp.menu.header],
        ['menu.footer', m.whatsapp.menu.footer],
        ['flowSend.header', m.whatsapp.flowSend.header],
        ['flowSend.footer', m.whatsapp.flowSend.footer],
        ['flowFx.header', m.whatsapp.flowFx.header],
        ['flowFx.footer', m.whatsapp.flowFx.footer],
      ];
      for (const [field, value] of max60) {
        expect(value.length, `${code}.${field}="${value}" exceeds 60 chars`).toBeLessThanOrEqual(
          60
        );
      }

      const max72: Array<[string, string]> = [
        ['menu.rowBalanceDesc', m.whatsapp.menu.rowBalanceDesc],
        ['menu.rowWalletDesc', m.whatsapp.menu.rowWalletDesc],
        ['menu.rowSendDesc', m.whatsapp.menu.rowSendDesc],
        ['menu.rowFxDesc', m.whatsapp.menu.rowFxDesc],
        ['menu.rowApprovalsDesc', m.whatsapp.menu.rowApprovalsDesc],
      ];
      for (const [field, value] of max72) {
        expect(value.length, `${code}.${field}="${value}" exceeds 72 chars`).toBeLessThanOrEqual(
          72
        );
      }
    }
  });

  test('keeps customer-facing WhatsApp and approval copy free of crypto jargon across all 4 core languages', () => {
    for (const code of SUPPORTED_LANGUAGE_CODES) {
      const m = getMessages(code);
      const customerTexts: Array<[string, string]> = [
        ['whatsapp.onboardingText', m.whatsapp.onboardingText],
        ['whatsapp.onboardingCardTitle', m.whatsapp.onboardingCardTitle],
        ['whatsapp.onboardingCardBody', m.whatsapp.onboardingCardBody],
        ['whatsapp.onboardingActionLabel', m.whatsapp.onboardingActionLabel],
        ['whatsapp.ctaFooter', m.whatsapp.ctaFooter],
        ...flattenStrings(m.whatsapp.remittance, 'whatsapp.remittance'),
        ...flattenStrings(m.whatsapp.approvalCards, 'whatsapp.approvalCards'),
        ...flattenStrings(m.approval, 'approval'),
      ];
      for (const [key, value] of customerTexts) {
        expect(
          CRYPTO_JARGON_RE.test(value),
          `${code}.${key} leaked crypto jargon: "${value}"`
        ).toBe(false);
      }
    }
  });

  test('supports Arabic RTL direction, BiDi isolation, regional locales, Accept-Language, money formatting, and script detection', () => {
    expect(getTextDirection('ar')).toBe('rtl');
    expect(getTextDirection('ar-SA')).toBe('rtl');
    expect(getTextDirection('es-EC')).toBe('ltr');
    expect(getTextDirection('pt-BR')).toBe('ltr');
    expect(getLocaleBundle('ar-SA').dir).toBe('rtl');
    expect(normalizeSupportedLocale('en-US')).toBe('en-US');
    expect(normalizeSupportedLocale('es-EC')).toBe('es-EC');
    expect(normalizeSupportedLocale('es-MX')).toBe('es-MX');
    expect(normalizeSupportedLocale('es-AR')).toBe('es-AR');
    expect(normalizeSupportedLocale('pt-BR')).toBe('pt-BR');
    expect(normalizeSupportedLocale('ar-SA')).toBe('ar-SA');
    expect(isolateLtr('+$50.00 USD', 'ar')).toBe('\u2066+$50.00 USD\u2069');
    expect(isolateLtr('+$50.00 USD', 'en')).toBe('+$50.00 USD');
    expect(parseAcceptLanguageHeader('pt-BR,pt;q=0.9,en;q=0.8')).toBe('pt');
    expect(parseAcceptLanguageHeader('fr-CA,fr;q=0.9,en;q=0.8')).toBe('en');
    expect(parseAcceptLanguageHeader('ar-EG,ar;q=0.9')).toBe('ar');
    expect(parseAcceptLanguageHeader('fr-CA,fr;q=0.9')).toBeUndefined();
    expect(detectMessageLocale('مرحبا كم رصيدي')).toBe('ar');
    expect(detectMessageLocale('Olá, qual é o meu saldo?')).toBe('pt');
    expect(detectMessageLocale('Olá')).toBe('pt');
    expect(detectMessageLocale('Cambia 5 dólares a euros')).toBe('es');
    expect(detectMessageLocale('Dime mi saldo en audio')).toBe('es');
    expect(detectMessageLocale('send $50 to mom')).toBe('en');
    for (const mine of ['es', 'pt', 'en'] as const)
      expect(detectMessageLocale('Divide 100 euros', mine)).toBe(mine);
    expect(detectMessageLocale('12345', 'en')).toBe('en');
    expect(formatLocaleMoney(20000, 'USD', 'ar-SA')).toMatch(/200/);
    expect(t('Hello {name}', { name: 'Ana' })).toBe('Hello Ana');
  });
});

test('wallet, chat and passkey review keep every significant decimal of a quoted amount', () => {
  expect(formatQuoteAmount('22.967154000000001111', 'es')).toEqual('22,967154000000001111');
  expect(formatQuoteAmount('0.000000000000000001', 'en')).toEqual('0.000000000000000001');
  expect(formatQuoteAmount('0.010000', 'pt')).toEqual('0,01');
  expect(formatQuoteAmount('10', 'en')).toEqual('10.00');
  expect(formatLocaleMoney(10001, 'JPY', 'en')).toContain('100.01');
});

test('an amount shows the decimals its own currency uses and never hides a fraction', () => {
  const plain = (value: string) => value.replace(/\u00a0/g, ' ');
  expect(formatLocaleMoney(500_000, 'JPY', 'en')).toBe('¥5,000');
  expect(formatLocaleMoney(500_000, 'KRW', 'en')).toBe('₩5,000');
  expect(plain(formatLocaleMoney(100_000_000, 'CLP', 'es'))).toBe('CLP 1.000.000');
  expect(plain(formatLocaleMoney(500_000, 'MXN', 'es'))).toBe('MXN 5.000,00');

  expect(formatMoneyWithCode(500_000, 'JPY')).toBe('¥5,000 JPY');
  expect(formatMoneyWithCode(100_000_000, 'CLP')).toBe('$1,000,000 CLP');
  expect(formatMoneyWithCode(123_456, 'USD')).toBe('$1,234.56 USD');
  expect(formatMoneyWithCode(-500, 'EUR')).toBe('-€5.00 EUR');
  expect(formatMoneyWithCode(10_000, 'CHF')).toBe('100.00 CHF');
  expect(formatMoneyWithCode(10_000, 'XLM')).toBe('100.00 XLM');

  expect(formatMoneyWithCode(10_001, 'JPY')).toBe('¥100.01 JPY');
  expect(formatLocaleMoney(10_001, 'CLP', 'en')).toContain('100.01');
});
