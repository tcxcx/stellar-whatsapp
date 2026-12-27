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
        acceptLanguage: 'pt-BR,pt;q=0.9',
      }).language
    ).toBe('ar');

    expect(
      resolveServerWebLocale({
        searchParamLang: ['pt', 'es'],
        cookieLang: 'es',
        acceptLanguage: 'ar-SA',
      }).language
    ).toBe('pt');

    expect(
      resolveServerWebLocale({
        searchParamLang: 'invalid-xx',
        cookieLang: 'es',
        acceptLanguage: 'pt-BR,pt;q=0.9',
      }).language
    ).toBe('es');

    expect(
      resolveServerWebLocale({
        cookieLang: undefined,
        acceptLanguage: 'pt-BR,pt;q=0.9,en;q=0.8',
      }).language
    ).toBe('pt');

    expect(resolveServerWebLocale({}).language).toBe('en');
  });

  test('resolves all 4 core locales with RTL exclusively on Arabic', () => {
    expect(SUPPORTED_LANGUAGE_CODES).toEqual(['en', 'es', 'pt', 'ar']);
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
    const req = new Request('http://localhost:3000/api/chat?lang=pt', {
      headers: {
        cookie: `${PASILLO_LOCALE_COOKIE}=es`,
        'accept-language': 'en-US,en;q=0.9',
      },
    });
    expect(resolveRequestLocale(req, 'ar-SA').language).toBe('ar');
    expect(resolveRequestLocale(req).language).toBe('pt');

    const cookieReq = new Request('http://localhost:3000/api/chat', {
      headers: {
        cookie: `${PASILLO_LOCALE_COOKIE}=es`,
        'accept-language': 'pt-BR,pt;q=0.9',
      },
    });
    expect(resolveRequestLocale(cookieReq).language).toBe('es');

    const headerReq = new Request('http://localhost:3000/api/chat', {
      headers: {
        'accept-language': 'ar-SA,ar;q=0.9',
      },
    });
    expect(resolveRequestLocale(headerReq).language).toBe('ar');
  });

  test('formatMoneyCents delegates to formatLocaleMoney across locales', () => {
    const arMoney = formatMoneyCents(12550, 'USD', 'ar');
    expect(arMoney).toContain('125');
    const jpyMoney = formatMoneyCents(12500, 'JPY', 'en');
    expect(jpyMoney).not.toContain('.00');
  });

  test('Desk keeps mixed operations separate in both Code Mode calls and summary cards', () => {
    const localeBundle = getLocaleBundle('es', 'en');
    const options = {
      injectionFlagged: false,
      stagedApprovals: [],
      localeBundle,
      defaultCurrency: 'USD',
    };
    const summary = {
      formattedTotal: null,
      byCurrency: [
        { currency: 'EUR', totalAmountCents: 300, count: 1 },
        { currency: 'USD', totalAmountCents: 200, count: 1 },
      ],
    };
    for (const spec of [
      adaptIntelligenceToUiSpec([], {
        ...options,
        toolCalls: [
          {
            toolName: 'codemode_execute',
            ok: true,
            durationMs: 1,
            args: { tool: 'whatsapp.get_summary' },
            output: summary,
          },
        ],
      }),
      adaptIntelligenceToUiSpec(
        [{ type: 'ops_summary', title: 'Ledger', props: summary }],
        options
      ),
    ]) {
      expect(spec?.blocks).toEqual([
        {
          type: 'MetricGrid',
          title: localeBundle.messages.web.ledgerTitle,
          items: [
            { label: 'EUR', value: formatMoneyCents(300, 'EUR', localeBundle.locale) },
            { label: 'USD', value: formatMoneyCents(200, 'USD', localeBundle.locale) },
          ],
        },
      ]);
    }
  });

  test('Chat requires a live operator before provider access and adapts localized blocks', async () => {
    const res = await chatPost(
      new Request('https://desk.example/api/chat', {
        method: 'POST',
        headers: { origin: 'https://desk.example', 'content-type': 'application/json' },
        body: JSON.stringify({ message: 'Show workspace ledger summary', locale: 'ar-SA' }),
      })
    );
    expect(res.status).toBe(401);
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
    expect(summarySpec?.blocks.some((b) => 'title' in b && b.title === 'المعاملات')).toBe(true);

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

  test('/api/approve/[intentId]/complete rejects missing authorization without reaching the Worker', async () => {
    const req = new Request('http://localhost:3000/api/approve/missing-id/complete?lang=ar');
    const res = await approveCompleteGet(req, {
      params: Promise.resolve({ intentId: 'missing-id' }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toBe('INVALID_APPROVAL_REQUEST');
  });
});
