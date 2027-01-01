import legalPages from './generated-pages.json';

export type LegalSlug = 'privacy' | 'terms' | 'data-deletion';
export type LegalVariant = 'default' | 'en' | 'es' | 'pt' | 'ar';

const LEGAL_PAGE_HTML: Readonly<Record<LegalSlug, Readonly<Record<LegalVariant, string>>>> =
  legalPages;

const CSP_HEADER =
  "default-src 'self' 'unsafe-inline'; frame-ancestors 'none'; connect-src 'self'; base-uri 'none'; form-action 'self'";
const NOINDEX_HEADER = 'noindex, nofollow, nosnippet, noimageindex';
const SUPPORTED_LANGS = new Set<Exclude<LegalVariant, 'default'>>(['en', 'es', 'pt', 'ar']);
const SLUGS = new Set<LegalSlug>(['privacy', 'terms', 'data-deletion']);

function securityHeaders(isPublicLegal: boolean): Headers {
  const headers = new Headers({
    'x-frame-options': 'DENY',
    'content-security-policy': CSP_HEADER,
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
  });
  if (!isPublicLegal) {
    headers.set('x-robots-tag', NOINDEX_HEADER);
  }
  return headers;
}

function parseVariant(rawLang: string | null): LegalVariant {
  if (!rawLang) return 'default';
  const normalized = rawLang.trim().toLowerCase().split(/[-_]/)[0] ?? '';
  if (SUPPORTED_LANGS.has(normalized as Exclude<LegalVariant, 'default'>)) {
    return normalized as Exclude<LegalVariant, 'default'>;
  }
  return 'default';
}

function normalizePath(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith('/')) {
    return pathname.slice(0, -1);
  }
  return pathname;
}

export function handlePrivacyWorkerRequest(request: Request): Response {
  const { method } = request;
  if (method !== 'GET' && method !== 'HEAD') {
    const headers = securityHeaders(false);
    headers.set('allow', 'GET, HEAD');
    return new Response('Method Not Allowed', { status: 405, headers });
  }

  const url = new URL(request.url);
  const path = normalizePath(url.pathname);
  const variant = parseVariant(url.searchParams.get('lang'));

  if (path === '/') {
    const headers = securityHeaders(false);
    const location = variant === 'default' ? '/privacy' : `/privacy?lang=${variant}`;
    headers.set('location', location);
    return new Response(null, { status: 302, headers });
  }

  if (path === '/health') {
    const headers = securityHeaders(false);
    headers.set('content-type', 'application/json; charset=UTF-8');
    const body = JSON.stringify({ ok: true, service: 'pasillo-privacy', static: true });
    return new Response(method === 'HEAD' ? null : body, { status: 200, headers });
  }

  const slug = path.slice(1) as LegalSlug;
  if (SLUGS.has(slug)) {
    const headers = securityHeaders(true);
    headers.set('content-type', 'text/html; charset=UTF-8');
    const html = LEGAL_PAGE_HTML[slug][variant];
    return new Response(method === 'HEAD' ? null : html, { status: 200, headers });
  }

  const headers = securityHeaders(false);
  headers.set('content-type', 'text/plain; charset=UTF-8');
  return new Response(method === 'HEAD' ? null : 'Not Found', { status: 404, headers });
}

export default {
  fetch(request: Request): Response {
    return handlePrivacyWorkerRequest(request);
  },
};
