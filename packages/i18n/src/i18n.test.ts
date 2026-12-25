import { describe, expect, test } from 'bun:test';
import {
  detectMessageLocale,
  formatLocaleMoney,
  getLocaleBundle,
  getMessages,
  getTextDirection,
  isolateLtr,
  LOCALE_CATALOG,
  MESSAGES_BY_LANGUAGE,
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
  test('covers all 32 supported languages with complete non-empty message keys', () => {
    expect(SUPPORTED_LANGUAGE_CODES.length).toBe(32);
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

  test('obeys Meta WhatsApp character limits across all 32 languages', () => {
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

  test('keeps customer-facing WhatsApp and approval copy free of crypto jargon across all 32 languages', () => {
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

  test('supports Arabic RTL direction, BiDi isolation, Accept-Language, money formatting, and script detection', () => {
    expect(getTextDirection('ar')).toBe('rtl');
    expect(getTextDirection('ar-SA')).toBe('rtl');
    expect(getTextDirection('es-EC')).toBe('ltr');
    expect(getLocaleBundle('ar-SA').dir).toBe('rtl');
    expect(isolateLtr('+$50.00 USD', 'ar')).toBe('\u2066+$50.00 USD\u2069');
    expect(isolateLtr('+$50.00 USD', 'en')).toBe('+$50.00 USD');
    expect(parseAcceptLanguageHeader('fr-CA,fr;q=0.9,en;q=0.8')).toBe('fr');
    expect(parseAcceptLanguageHeader('ar-EG,ar;q=0.9')).toBe('ar');
    expect(detectMessageLocale('안녕하세요 잔액 알려줘')).toBe('ko');
    expect(detectMessageLocale('مرحبا كم رصيدي')).toBe('ar');
    expect(detectMessageLocale('こんにちは 残高')).toBe('ja');
    expect(detectMessageLocale('Olá, qual é o meu saldo?')).toBe('pt');
    expect(detectMessageLocale('Olá')).toBe('pt');
    expect(detectMessageLocale('Cambia 5 dólares a euros')).toBe('es');
    expect(detectMessageLocale('Dime mi saldo en audio')).toBe('es');
    expect(detectMessageLocale('send $50 to mom')).toBe('en');
    expect(formatLocaleMoney(20000, 'USD', 'ar-SA')).toMatch(/200/);
    expect(t('Hello {name}', { name: 'Ana' })).toBe('Hello Ana');
  });
});
