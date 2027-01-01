import privacyPages from './generated-pages.json';

export type LegalVariant = 'default' | 'en' | 'es' | 'pt' | 'ar';

const PRIVACY_PAGE_HTML: Readonly<Record<LegalVariant, string>> = privacyPages;
const CSP_HEADER =
  "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'; img-src 'self'";
const NOINDEX_HEADER = 'noindex, nofollow, nosnippet, noimageindex';
const SUPPORTED_LANGS = new Set<Exclude<LegalVariant, 'default'>>(['en', 'es', 'pt', 'ar']);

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

  if (path === '/privacy') {
    const headers = securityHeaders(true);
    headers.set('content-type', 'text/html; charset=UTF-8');
    const html = PRIVACY_PAGE_HTML[variant];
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
