import { describe, expect, test } from 'bun:test';
import { getLocaleBundle, SUPPORTED_LANGUAGE_CODES } from '@stellar-whatsapp/i18n';
import { GET as approveCompleteGet } from '../app/api/approve/[intentId]/complete/route';
import { POST as chatPost } from '../app/api/chat/route';
import { adaptIntelligenceToUiSpec } from './chat-ui-adapter';
import {
  buildLocaleCookieHeader,
  extractCookieValue,
  PASILLO_LOCALE_COOKIE,
  resolveRequestLocale,
  resolveServerWebLocale,
} from './locale';
import { formatMoneyCents } from './runtime';

describe('web locale resolution', () => {
  test('enforces priority ?lang= > cookie > Accept-Language > en', () => {
    expect(
      resolveServerWebLocale({
        searchParamLang: 'ar',
        cookieLang: 'es',
        acceptLanguage: 'fr-FR,fr;q=0.9',
      }).language
    ).toBe('ar');

    expect(
      resolveServerWebLocale({
        searchParamLang: ['ja', 'ko'],
        cookieLang: 'es',
        acceptLanguage: 'fr-FR',
      }).language
    ).toBe('ja');

    expect(
      resolveServerWebLocale({
        searchParamLang: 'invalid-xx',
        cookieLang: 'ko',
        acceptLanguage: 'de-DE,de;q=0.9',
      }).language
    ).toBe('ko');

    expect(
      resolveServerWebLocale({
        cookieLang: undefined,
        acceptLanguage: 'pt-BR,pt;q=0.9,en;q=0.8',
      }).language
    ).toBe('pt');

    expect(resolveServerWebLocale({}).language).toBe('en');
  });

  test('resolves all 32 supported locales with RTL exclusively on Arabic', () => {
    expect(SUPPORTED_LANGUAGE_CODES.length).toBe(32);
    for (const code of SUPPORTED_LANGUAGE_CODES) {
      const bundle = resolveServerWebLocale({ searchParamLang: code });
      expect(bundle.language).toBe(code);
      expect(bundle.dir).toBe(code === 'ar' ? 'rtl' : 'ltr');
      expect(bundle.messages.web.headerTitle.length).toBeGreaterThan(0);
    }
  });

  test('extracts cookie values and builds pasillo_lang cookie header', () => {
    const header = buildLocaleCookieHeader('ar');
    expect(header).toBe(`${PASILLO_LOCALE_COOKIE}=ar; path=/; max-age=31536000; samesite=lax`);
    expect(
      extractCookieValue(`foo=1; ${PASILLO_LOCALE_COOKIE}=es; bar=2`, PASILLO_LOCALE_COOKIE)
    ).toBe('es');
    expect(extractCookieValue('foo=1; bar=2', PASILLO_LOCALE_COOKIE)).toBeUndefined();
  });

  test('resolves request locale from explicit body, query, cookie, and Accept-Language', () => {
    const req = new Request('http://localhost:3000/api/chat?lang=fr', {
      headers: {
        cookie: `${PASILLO_LOCALE_COOKIE}=de`,
        'accept-language': 'es-EC,es;q=0.9',
      },
    });
    expect(resolveRequestLocale(req, 'ar-SA').language).toBe('ar');
    expect(resolveRequestLocale(req).language).toBe('fr');

    const cookieReq = new Request('http://localhost:3000/api/chat', {
      headers: {
        cookie: `${PASILLO_LOCALE_COOKIE}=tr`,
        'accept-language': 'es-EC,es;q=0.9',
      },
    });
    expect(resolveRequestLocale(cookieReq).language).toBe('tr');

    const headerReq = new Request('http://localhost:3000/api/chat', {
      headers: {
        'accept-language': 'vi-VN,vi;q=0.9',
      },
    });
    expect(resolveRequestLocale(headerReq).language).toBe('vi');
  });

  test('formatMoneyCents delegates to formatLocaleMoney across locales', () => {
    const arMoney = formatMoneyCents(12550, 'USD', 'ar');
    expect(arMoney).toContain('125');
    const jpyMoney = formatMoneyCents(12500, 'JPY', 'ja');
    expect(jpyMoney).not.toContain('.00');
  });

  test('/api/chat fails closed with 503 when no AI key is configured and adaptIntelligenceToUiSpec localizes UiSpec blocks', async () => {
    const prevEnv = {
      AI_PROVIDER: process.env.AI_PROVIDER,
      GOOGLE_GENERATIVE_AI_API_KEY: process.env.GOOGLE_GENERATIVE_AI_API_KEY,
      OPENAI_API_KEY: process.env.OPENAI_API_KEY,
      ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
    };
    delete process.env.AI_PROVIDER;
    delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    try {
      const req = new Request('http://localhost:3000/api/chat', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'accept-language': 'ar-SA,ar;q=0.9',
        },
        body: JSON.stringify({
          message: 'Show workspace ledger summary',
          locale: 'ar-SA',
        }),
      });
      const res = await chatPost(req);
      expect(res.status).toBe(503);
      const data = (await res.json()) as { ok: boolean; code: string; provider: string };
      expect(data.ok).toBe(false);
      expect(data.code).toBe('PROVIDER_NOT_CONFIGURED');
      expect(data.provider).toBe('AI_PROVIDER');
    } finally {
      for (const [key, val] of Object.entries(prevEnv)) {
        if (val === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = val;
        }
      }
    }

    const arBundle = getLocaleBundle('ar', 'en');
    const summarySpec = adaptIntelligenceToUiSpec(
      [
        {
          type: 'ops_summary',
          title: 'Overview',
          props: {
            itemCount: 2,
            openCount: 1,
            draftCount: 1,
            pendingApprovalsCount: 1,
            formattedTotal: '$200.00',
            items: [],
          },
        },
      ],
      {
        injectionFlagged: false,
        stagedApprovals: [],
        localeBundle: arBundle,
        defaultCurrency: 'USD',
      }
    );
    expect(
      summarySpec?.blocks.some((b) => 'title' in b && b.title === 'دفتر Stellar WhatsApp')
    ).toBe(true);

    const esBundle = getLocaleBundle('es', 'en');
    const bypassSpec = adaptIntelligenceToUiSpec([], {
      injectionFlagged: true,
      stagedApprovals: [],
      localeBundle: esBundle,
      defaultCurrency: 'USD',
    });
    const alertBlock = bypassSpec?.blocks.find((b) => b.type === 'AlertBanner');
    expect(alertBlock?.code).toBe('APPROVAL_BYPASS_BLOCKED');
    expect(alertBlock?.title).toBe(esBundle.messages.approval.riskWarningTitle);
  });

  test('/api/approve/[intentId]/complete returns localized errors', async () => {
    const req = new Request('http://localhost:3000/api/approve/missing-id/complete?lang=ar');
    const res = await approveCompleteGet(req, {
      params: Promise.resolve({ intentId: 'missing-id' }),
    });
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toBe(getLocaleBundle('ar', 'en').messages.approval.errorInvalidBody);
  });
});
