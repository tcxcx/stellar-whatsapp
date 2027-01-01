import type { SupportLanguageCode } from '../../../apps/api/src/support/faq';
import {
  renderSupportPageHtml,
  STANDALONE_UNCONFIGURED_CSP,
  supportPageCsp,
} from '../../../apps/api/src/support/page';
import {
  resolveReplyUsPublicConfig,
  type SupportPublicEnv,
} from '../../../apps/api/src/support/public-config';

const NOINDEX_HEADER = 'noindex, nofollow, nosnippet, noimageindex';
const SUPPORTED_LANGS = new Set<SupportLanguageCode>(['en', 'es', 'pt', 'ar']);

function parseLanguageTag(raw: string | null | undefined): SupportLanguageCode | null {
  if (!raw) return null;
  const primary = raw.trim().toLowerCase().split(/[-_]/)[0] ?? '';
  return SUPPORTED_LANGS.has(primary as SupportLanguageCode)
    ? (primary as SupportLanguageCode)
    : null;
}

function parseAcceptLanguage(header: string | null): SupportLanguageCode | null {
  if (!header) return null;
  for (const part of header.split(',')) {
    const tag = part.split(';')[0]?.trim();
    const matched = parseLanguageTag(tag);
    if (matched) return matched;
  }
  return null;
}

function normalizePath(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith('/')) {
    return pathname.slice(0, -1);
  }
  return pathname;
}

function resolveSupportRoute(url: URL, acceptLanguage: string | null): SupportLanguageCode | null {
  const path = normalizePath(url.pathname);
  if (path === '/support') {
    return (
      parseLanguageTag(url.searchParams.get('lang')) ?? parseAcceptLanguage(acceptLanguage) ?? 'en'
    );
  }
  if (path.startsWith('/support/')) {
    const suffix = path.slice('/support/'.length);
    if (!suffix.includes('/')) {
      return parseLanguageTag(suffix);
    }
  }
  return null;
}

function securityHeaders(csp: string, isPublicSupport: boolean): Headers {
  const headers = new Headers({
    'x-frame-options': 'DENY',
    'content-security-policy': csp,
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
  });
  if (!isPublicSupport) {
    headers.set('x-robots-tag', NOINDEX_HEADER);
  }
  return headers;
}

export function handleSupportWorkerRequest(
  request: Request,
  env?: SupportPublicEnv
): Response {
  const { method } = request;
  if (method !== 'GET' && method !== 'HEAD') {
    const headers = securityHeaders(STANDALONE_UNCONFIGURED_CSP, false);
    headers.set('allow', 'GET, HEAD');
    return new Response('Method Not Allowed', { status: 405, headers });
  }

  const url = new URL(request.url);
  const language = resolveSupportRoute(url, request.headers.get('accept-language'));
  if (!language) {
    const headers = securityHeaders(STANDALONE_UNCONFIGURED_CSP, false);
    headers.set('content-type', 'text/plain; charset=UTF-8');
    return new Response(method === 'HEAD' ? null : 'Not Found', { status: 404, headers });
  }

  const widget = resolveReplyUsPublicConfig(env);
  const csp = supportPageCsp(widget, 'standalone') ?? STANDALONE_UNCONFIGURED_CSP;
  const html = renderSupportPageHtml({ language, widget, mode: 'standalone' });
  const headers = securityHeaders(csp, true);
  headers.set('content-type', 'text/html; charset=UTF-8');
  return new Response(method === 'HEAD' ? null : html, { status: 200, headers });
}

export default {
  fetch(request: Request, env?: SupportPublicEnv): Response {
    return handleSupportWorkerRequest(request, env);
  },
};
