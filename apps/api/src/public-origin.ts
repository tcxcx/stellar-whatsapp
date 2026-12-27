import { HTTPException } from 'hono/http-exception';

export interface PublicOrigins {
  readonly APPROVAL_ORIGIN?: string;
  readonly APPROVAL_PUBLIC_URL?: string;
  readonly PASILLO_WALLET_ORIGIN?: string;
  readonly NEXT_PUBLIC_APP_URL?: string;
  readonly ENVIRONMENT?: string;
}

export function publicOrigin(raw: string | undefined, production = false): string | undefined {
  const value = raw?.trim().replace(/\/+$/, '');
  if (!value || !URL.canParse(value)) return;
  const { protocol, origin, hostname } = new URL(value);
  if (origin !== value) return;
  if (['localhost', '127.0.0.1', '[::1]'].includes(hostname))
    return !production && ['https:', 'http:'].includes(protocol) ? origin : undefined;
  return protocol === 'https:' ? origin : undefined;
}

export function approvalOrigin(env: PublicOrigins | undefined, explicit?: string) {
  const raw =
    explicit ??
    env?.APPROVAL_ORIGIN ??
    env?.APPROVAL_PUBLIC_URL ??
    env?.PASILLO_WALLET_ORIGIN ??
    env?.NEXT_PUBLIC_APP_URL;
  const origin = publicOrigin(raw, env?.ENVIRONMENT === 'production');
  if (!origin) throw new HTTPException(503, { message: 'APPROVAL_ORIGIN_NOT_CONFIGURED' });
  return origin;
}

export function relyingPartyId(origin: string, rpId?: string) {
  const host = new URL(origin).hostname;
  const id = rpId?.trim().toLowerCase() || host;
  if (id !== host && !host.endsWith('.' + id))
    throw new HTTPException(503, { message: 'APPROVAL_RP_ID_MISMATCH' });
  return id;
}
