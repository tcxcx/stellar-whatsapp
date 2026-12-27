import { formatLocaleMoney } from '@stellar-whatsapp/i18n';

export const formatMoneyCents = formatLocaleMoney;

export const privateHeaders = {
  'cache-control': 'private, no-store',
  'referrer-policy': 'no-referrer',
};

export function deskError(status: number, code: string) {
  return Response.json({ ok: false, code, error: code }, { status, headers: privateHeaders });
}

export async function workerConfig() {
  let mcpUrl = process.env.NEXT_PUBLIC_MCP_URL?.trim();
  let secret = process.env.HARNESS_HMAC_SECRET?.trim();
  let number = process.env.PASILLO_WHATSAPP_NUMBER?.trim();
  if (!mcpUrl || !secret) {
    try {
      const { getCloudflareContext } = await import('@opennextjs/cloudflare');
      const { env } = getCloudflareContext();
      const bindings = env as Record<string, unknown>;
      if (!mcpUrl && typeof bindings.NEXT_PUBLIC_MCP_URL === 'string')
        mcpUrl = bindings.NEXT_PUBLIC_MCP_URL.trim();
      if (!secret && typeof bindings.HARNESS_HMAC_SECRET === 'string')
        secret = bindings.HARNESS_HMAC_SECRET.trim();
      if (!number && typeof bindings.PASILLO_WHATSAPP_NUMBER === 'string')
        number = bindings.PASILLO_WHATSAPP_NUMBER.trim();
    } catch {
      if (!mcpUrl) return null;
    }
  }
  if (!mcpUrl || !URL.canParse(mcpUrl)) return null;
  const url = new URL(mcpUrl);
  const local =
    process.env.NODE_ENV !== 'production' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/mcp'
  )
    return null;
  return { origin: url.origin, mcpUrl: url.href, secret, number };
}
