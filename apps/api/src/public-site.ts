import {
  landingCopy,
  LOCALE_CATALOG,
  resolveLanguageCode,
  startWhatsapp,
  SUPPORTED_LANGUAGE_CODES,
  type SupportedLanguageCode,
} from '@stellar-whatsapp/i18n';
import { html, raw } from 'hono/html';
import { publicOrigin, type PublicOrigins } from './public-origin';

type Site = PublicOrigins & {
  readonly ASSETS?: { fetch(input: Request): Promise<Response> };
  readonly PASILLO_WHATSAPP_NUMBER?: string;
};

const path = (lang: SupportedLanguageCode) => '/wallet/?lang=' + lang;
const alternates = [...SUPPORTED_LANGUAGE_CODES, 'x-default'] as const;
const locale = (lang: SupportedLanguageCode) =>
  LOCALE_CATALOG[lang].defaultLocale.replace('-', '_');

function metadata(origin: string, lang: SupportedLanguageCode) {
  const page = landingCopy[lang];
  const title = 'Pasillo · ' + page.headline.join(' ');
  const url = origin + path(lang);
  const share = origin + '/wallet/media/share.png';
  const schema = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: 'Pasillo',
    url,
    inLanguage: lang,
    description: page.intro,
    image: share,
  }).replaceAll('<', '\\u003c');
  return html`<title>${title}</title>
    <meta name="description" content="${page.intro}" />
    <link rel="canonical" href="${url}" />
    ${alternates.map((code) => html`<link rel="alternate" hreflang="${code}" href="${origin + path(code === 'x-default' ? 'es' : code)}" />`)}
    <link rel="manifest" href="/manifest.webmanifest?lang=${lang}" />
    <meta name="application-name" content="Pasillo" />
    <meta name="apple-mobile-web-app-title" content="Pasillo" />
    <meta property="og:site_name" content="Pasillo" />
    <meta property="og:type" content="website" />
    <meta property="og:title" content="${title}" />
    <meta property="og:description" content="${page.intro}" />
    <meta property="og:locale" content="${locale(lang)}" />
    ${SUPPORTED_LANGUAGE_CODES.filter((code) => lang !== code).map((code) => html`<meta property="og:locale:alternate" content="${locale(code)}" />`)}
    <meta property="og:url" content="${url}" />
    <meta property="og:image" content="${share}" />
    <meta property="og:image:type" content="image/png" />
    <meta property="og:image:alt" content="Pasillo" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${title}" />
    <meta name="twitter:description" content="${page.intro}" />
    <meta name="twitter:image" content="${share}" />
    <script type="application/ld+json">
      ${raw(schema)}
    </script>`;
}

function fallback(lang: SupportedLanguageCode, phone?: string) {
  const t = landingCopy[lang];
  const { send } = startWhatsapp(lang, phone);
  return html`<noscript
    ><main class="static-intro">
      <h1>${t.headline.join(' ')}</h1>
      <p>${t.intro}</p>
      ${send.href === '#message' ? html`<p id="message">${send.text}</p>` : html`<a rel="noreferrer" href="${send.href}"><img width="22" height="22" src="/wallet/media/whatsapp.svg" alt="" />${t.start}</a>`}
      <h2>${t.how}</h2>
      <ol>
        ${t.steps.map(
          ([title, text]) =>
            html`<li>
              <strong>${title}</strong>
              <p>${text}</p>
            </li>`
        )}
      </ol>
      <h2>${t.magnetic.title}</h2>
      <p>${t.magnetic.body}</p>
      <p>${t.magnetic.soon} <bdi>App Store</bdi> · <bdi>Google Play</bdi></p>
      <h2>${t.trailer.title}</h2>
      <video
        controls
        playsinline
        preload="none"
        style="width:100%"
        poster="/wallet/media/launch-v1.webp"
        src="/wallet/media/launch-v1.mp4"
        aria-label="${t.trailer.title}"
      >
        <a href="/wallet/media/launch-v1.mp4">${t.trailer.fallback}</a>
      </video>
      <h2>${t.safetyTitle}</h2>
      <p>${t.safety}</p>
      <nav>
        ${SUPPORTED_LANGUAGE_CODES.map((code) => html`<a lang="${code}" href="${path(code)}">${LOCALE_CATALOG[code].nativeName}</a>`)}
      </nav>
    </main></noscript
  >`;
}

export async function publicSite(request: Request, env?: Site) {
  const url = new URL(request.url);
  const origin = publicOrigin(env?.PASILLO_WALLET_ORIGIN, env?.ENVIRONMENT === 'production');
  const unavailable = () =>
    new Response('Site unavailable', { status: 503, headers: { 'X-Robots-Tag': 'noindex' } });
  if (!origin) return unavailable();
  const lang = resolveLanguageCode(url.searchParams.get('lang'));
  const type = (content: string) => ({
    'Content-Type': content + '; charset=utf-8',
    'Cache-Control': 'public, max-age=300',
    'X-Content-Type-Options': 'nosniff',
  });
  switch (url.pathname) {
    case '/':
    case '/wallet':
    case '/wallet/index.html':
      return Response.redirect(
        origin + (url.searchParams.has('lang') ? path(lang) : '/wallet/'),
        308
      );
    case '/robots.txt':
      return new Response(
        `User-agent: *\nAllow: /\nDisallow: /v1/\nDisallow: /internal/\nSitemap: ${origin}/sitemap.xml\n`,
        { headers: type('text/plain') }
      );
    case '/sitemap.xml': {
      const urls = SUPPORTED_LANGUAGE_CODES.map(
        (code) => '<url><loc>' + origin + path(code) + '</loc></url>'
      );
      return new Response(
        '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
          urls.join('') +
          '</urlset>',
        { headers: type('application/xml') }
      );
    }
    case '/manifest.webmanifest':
      return Response.json(
        {
          id: '/wallet/',
          name: 'Pasillo',
          short_name: 'Pasillo',
          description: landingCopy[lang].intro,
          lang,
          dir: LOCALE_CATALOG[lang].rtl ? 'rtl' : 'ltr',
          scope: '/wallet/',
          start_url: path(lang),
          display: 'standalone',
          theme_color: '#0b0719',
          background_color: '#05030d',
          icons: [192, 512].map((size) => ({
            src: '/icon-' + size + '.png',
            sizes: size + 'x' + size,
            type: 'image/png',
          })),
        },
        { headers: type('application/manifest+json') }
      );
  }
  if (!env?.ASSETS) return unavailable();
  const isPhone = url.pathname === '/wallet/phone';
  const asset = await env.ASSETS.fetch(new Request(origin + (isPhone ? url.pathname : '/wallet/')));
  if (!asset.ok || !asset.headers.get('content-type')?.includes('text/html')) return unavailable();
  const shell = await asset.text();
  const socket = origin.replace(/^http/, 'ws');
  const policy = `default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; script-src 'self'; connect-src 'self' ${socket}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; media-src 'self' data:; manifest-src 'self'`;
  if (isPhone)
    return new Response(shell, {
      headers: {
        ...type('text/html'),
        'Cache-Control': 'no-cache',
        'Content-Security-Policy': policy,
        'X-Robots-Tag': 'noindex',
      },
    });
  const head = String(await metadata(origin, lang));
  const summary = String(await fallback(lang, env.PASILLO_WHATSAPP_NUMBER));
  const document = shell
    .replace(
      '<html lang="es">',
      '<html lang="' + lang + '" dir="' + (LOCALE_CATALOG[lang].rtl ? 'rtl' : 'ltr') + '">'
    )
    .replace(/<title>[^<]+<\/title>\s*<meta name="description"[^>]*>/, () => head)
    .replace(/<noscript>[^<]*<\/noscript>/, () => summary);
  const isPublic = !url.search || url.search === '?lang=' + lang;
  return new Response(document, {
    headers: {
      ...type('text/html'),
      'Cache-Control': isPublic ? 'no-cache' : 'private, no-store',
      'Content-Language': lang,
      'Content-Security-Policy': policy,
      ...(!isPublic ? { 'X-Robots-Tag': 'noindex, nofollow, nosnippet' } : {}),
    },
  });
}
