import { hashSecretToken } from '@stellar-whatsapp/db';
import type { Context } from 'hono';
import { getCookie } from 'hono/cookie';
import { reportFailure } from './failures';
import { walletCookie } from './wallet-session';

/** The `REQUEST_LIMITS` rate limiting binding. */
export interface RequestLimiter {
  limit(input: { key: string; delta: number }): Promise<{ success: boolean }>;
}

/**
 * How often one caller may use each group of routes in a minute. A caller is one session or token.
 * Without either it is one address on one link.
 */
export const requestLimits = {
  approvals: {
    perMinute: 30,
    paths: [
      '/v1/onboarding/:sessionId/complete',
      '/v1/approvals/:intentId/prepare',
      '/v1/approvals/:intentId/authorize',
      '/v1/claims/:claimId/redeem',
      '/message/:intentId',
    ],
  },
  sockets: {
    perMinute: 30,
    paths: ['/v1/wallet/events', '/v1/merchant/charges/:id/events', '/v1/ceremonies/:id/events'],
  },
  quotes: {
    perMinute: 120,
    paths: [
      '/v1/fx/*',
      '/v1/treasury/*',
      '/v1/wallet/preview',
      '/v1/wallet/cash-estimate',
      '/v1/wallet/cash-reference',
    ],
  },
  mcp: { perMinute: 120, paths: ['/mcp'] },
  pages: {
    perMinute: 120,
    paths: [
      '/health',
      '/approve/:intentId',
      '/onboard/:sessionId',
      '/claim/:claimId',
      '/pay/:requestId',
      '/pay/m/:id',
      '/v1/merchant/charges/:id',
      '/v1/merchant/charges/:id/qr.svg',
      '/v1/ceremonies/:id/status',
    ],
  },
  wallet: { perMinute: 300, paths: ['/v1/wallet/*'] },
} as const;

/**
 * What the binding in `wrangler.jsonc` allows a key in a minute. Everyone behind one address shares
 * this in each group, which is generous because a shop or a phone company can have a single address.
 */
const perAddress = 3000;

/** One IPv6 customer holds a whole /64, so the rest of the address says nothing. */
function networkOf(address: string) {
  if (!address.includes(':')) return address;
  const [start = '', end = ''] = address.split('::');
  const [head, tail] = [start, end].map((part) => part.split(':').filter(Boolean));
  const gap = Math.max(0, 8 - head!.length - tail!.length);
  return [...head!, ...Array<string>(gap).fill('0'), ...tail!].slice(0, 4).join(':');
}

/** False whenever the limiter itself fails, so that an outage never stops a customer's approval. */
export async function overRequestLimit(c: Context, group: keyof typeof requestLimits) {
  const limiter: RequestLimiter | undefined = c.env?.REQUEST_LIMITS;
  if (!limiter && c.env?.ENVIRONMENT !== 'production') return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (!limiter) throw new Error('REQUEST_LIMITS is not bound.');
    const network = networkOf(c.req.header('cf-connecting-ip') ?? '');
    const credential = c.req.header('authorization') ?? getCookie(c, walletCookie);
    const caller = credential
      ? await hashSecretToken(credential, 'request-limit')
      : network + c.req.path;
    const answers = await Promise.race([
      Promise.all([
        limiter.limit({
          key: `${group} ${caller}`,
          delta: perAddress / requestLimits[group].perMinute,
        }),
        limiter.limit({ key: `${group} from ${network}`, delta: 1 }),
      ]),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('The limiter did not answer.')), 500);
      }),
    ]);
    return answers.some(({ success }) => !success);
  } catch (error) {
    reportFailure('request_limit_unavailable', { group }, error);
    return false;
  } finally {
    clearTimeout(timer);
  }
}
