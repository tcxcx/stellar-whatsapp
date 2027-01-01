import { stellarNetwork, walletOnNetwork } from './chain-config';
import { publicOrigin } from './public-origin';
import {
  type CustomerWalletRecord,
  type D1DatabaseLike,
  type HarnessStore,
  hashSecretToken,
} from '@stellar-whatsapp/db';
import { constantTimeEqualHex } from '@stellar-whatsapp/harness';
import { resolveLanguageCode } from '@stellar-whatsapp/i18n';
import { unavailableAccounts } from '@stellar-whatsapp/intelligence';
import type { ChannelBotDeps, InboundChannelMessage } from '@stellar-whatsapp/whatsapp';
import type { Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { resolveLiveCustomerBalances, type ResolveLiveCustomerBalancesInput } from './balances';
import { reportFailure } from './failures';
import { findWalletByPhone } from './wallet/payment';

const minute = 60;
const hour = 60 * minute;
const day = 24 * hour;
const codeTtl = 5 * minute;
/** In seconds. `idle` ends a session nobody uses. `longest` ends every session, used or not. */
export const sessionLimits = {
  browser: { idle: 30 * minute, longest: 12 * hour },
  phone: { idle: 7 * day, longest: 30 * day },
} as const;
/** How the phone app's network libraries name themselves. A browser starts with Mozilla. */
const phoneAgent = /^(?:okhttp|Pasillo)\/|\bCFNetwork\//;
export const walletCookie = '__Host-pasillo-wallet';
const cookieOptions = { httpOnly: true, secure: true, path: '/', sameSite: 'Strict' } as const;
const loginCodeFormat = /^[0-9A-Fa-f]{16}$/;
const redemption = z.strictObject({ code: z.string().regex(loginCodeFormat) });
const sessionRow = z.object({
  customer_id: z.string(),
  binding_hash: z.string(),
  expires_at: z.number().int(),
  ends_at: z.number().int().nullable(),
  idle_seconds: z.number().int(),
});
const sessionColumns = 'customer_id, binding_hash, expires_at, ends_at, idle_seconds';

function parseReviewerAccess(env?: {
  readonly APP_REVIEW_LOGIN_CODE?: string;
  readonly APP_REVIEW_CUSTOMER_ID?: string;
}) {
  const code = env?.APP_REVIEW_LOGIN_CODE?.trim();
  const customerId = env?.APP_REVIEW_CUSTOMER_ID?.trim();
  if (!code || !customerId || !loginCodeFormat.test(code)) return undefined;
  return { code: code.toUpperCase(), customerId } as const;
}

export function generateRandomTokenHex(byteLength: number) {
  return Array.from(crypto.getRandomValues(new Uint8Array(byteLength)), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
}

export function walletSessionConfig(env?: {
  readonly DB?: D1DatabaseLike;
  readonly PASILLO_WALLET_ORIGIN?: string;
  readonly ENVIRONMENT?: string;
  readonly STELLAR_NETWORK?: string;
  readonly APP_REVIEW_LOGIN_CODE?: string;
  readonly APP_REVIEW_CUSTOMER_ID?: string;
}) {
  const db = env?.DB;
  const origin = publicOrigin(env?.PASILLO_WALLET_ORIGIN, env?.ENVIRONMENT === 'production');
  if (!db || !origin) return null;
  const network =
    env?.STELLAR_NETWORK || env?.ENVIRONMENT === 'production' ? stellarNetwork(env) : undefined;
  return { db, origin, network, reviewerAccess: parseReviewerAccess(env) };
}

type Config = NonNullable<ReturnType<typeof walletSessionConfig>>;

export function walletStatement(
  db: D1DatabaseLike,
  sql: string,
  ...params: (string | number | null | ArrayBuffer)[]
) {
  return db.prepare(sql.replace(/\s+/g, ' ').trim()).bind(...params) as ReturnType<
    D1DatabaseLike['prepare']
  >;
}

function hashBinding(origin: string, wallet: CustomerWalletRecord) {
  return hashSecretToken(
    JSON.stringify([
      origin,
      wallet.customerId,
      wallet.workspaceId,
      wallet.whatsappUserId,
      wallet.passkeyCredentialId,
      wallet.stellarNetwork,
      wallet.stellarAddress,
      wallet.arcNetwork,
      wallet.arcAddress,
    ]),
    'wallet-browser:binding:v1'
  );
}

export function walletLoginIssuer(
  config: Config,
  store: HarnessStore,
  now: () => Date
): NonNullable<ChannelBotDeps['issueWalletLogin']> {
  return async ({ customerId, workspaceId, whatsappUserId, messageId }) => {
    const wallet = await store.getCustomerWallet(customerId);
    if (
      !wallet ||
      !walletOnNetwork(wallet, config.network) ||
      wallet.workspaceId !== workspaceId ||
      wallet.whatsappUserId !== whatsappUserId
    )
      return null;
    const code = generateRandomTokenHex(8).toUpperCase();
    const seconds = Math.floor(now().getTime() / 1000);
    const { db, origin } = config;
    await walletStatement(
      db,
      'DELETE FROM wallet_browser_sessions WHERE expires_at < ?',
      seconds - 86400
    ).run();
    const issued = await walletStatement(
      db,
      `INSERT INTO wallet_browser_sessions
      (message_hash, customer_id, binding_hash, credential_hash, kind, expires_at)
      VALUES (?, ?, ?, ?, 'code', ?) ON CONFLICT(message_hash) DO NOTHING RETURNING customer_id`,
      await hashSecretToken(messageId, 'wallet-browser:message:v1'),
      customerId,
      await hashBinding(origin, wallet),
      await hashSecretToken(code, 'wallet-browser:code:v1'),
      seconds + codeTtl
    ).first();
    return issued ? code : null;
  };
}

/**
 * Codes end too, because one that was just sent could still open a session. So do connected
 * assistants, because a lost phone can have one that reads the balance.
 */
async function endSessions(db: D1DatabaseLike, customerId: string) {
  await db.batch([
    walletStatement(
      db,
      `UPDATE wallet_browser_sessions SET kind = 'revoked'
      WHERE customer_id = ? AND kind IN ('session', 'code')`,
      customerId
    ),
    walletStatement(
      db,
      'UPDATE mcp_tokens SET revoked_at = unixepoch() WHERE actor_id = ? AND revoked_at IS NULL',
      customerId
    ),
  ]);
}

const signedOut = {
  en: '*You are signed out on every device.* To use Pasillo again, ask for a new sign-in code.',
  es: '*Cerramos tu sesión en todos tus dispositivos.* Para volver a usar Pasillo, pide un código de acceso nuevo.',
  pt: '*Encerramos sua sessão em todos os seus dispositivos.* Para voltar a usar o Pasillo, peça um novo código de acesso.',
  ar: '*سجّلنا خروجك من جميع أجهزتك.* لاستخدام Pasillo من جديد، اطلب رمز دخول جديدًا.',
};

/** Answers "Pasillo logout", because someone who lost their phone still has WhatsApp. */
export async function receiveLogout(
  input: { config: Config; store: HarnessStore; changed: (customerId: string) => void },
  message: InboundChannelMessage
) {
  const command = /^pasillo logout(?: (en|es|pt|ar))?$/.exec(message.text.trim().toLowerCase());
  const wallet = command && (await findWalletByPhone(input.store, message.externalUserId));
  if (!wallet) return null;
  await endSessions(input.config.db, wallet.customerId);
  input.changed(wallet.customerId);
  return signedOut[resolveLanguageCode(command[1] ?? wallet.locale, 'es')];
}

type BalanceOptions = Pick<
  ResolveLiveCustomerBalancesInput,
  'store' | 'liveRpc' | 'stellarAdapter' | 'fetchImpl' | 'now'
>;

export async function authenticateWalletSessionCookie(
  c: Context,
  config: Config,
  options: Pick<BalanceOptions, 'store' | 'now'>
): Promise<
  | {
      readonly ok: true;
      readonly wallet: CustomerWalletRecord;
      /** When the session ends if nobody uses it again. */
      readonly expiresAt: string;
      /** When it ends however much it is used. */
      readonly endsAt: string;
      readonly sessionHash: string;
    }
  | { readonly ok: false; readonly status: 401 | 403 }
> {
  const { db, origin } = config;
  const requestOrigin = c.req.header('origin');
  if (requestOrigin !== undefined && requestOrigin !== origin) {
    return { ok: false, status: 403 };
  }
  const now = Math.floor((options.now?.().getTime() ?? Date.now()) / 1000);
  const token = getCookie(c, walletCookie);
  const digest =
    token && /^[a-f0-9]{64}$/.test(token)
      ? await hashSecretToken(token, 'wallet-browser:session:v1')
      : null;
  if (!token || !digest) return { ok: false, status: 401 };
  const row = await walletStatement(
    db,
    `SELECT ${sessionColumns} FROM wallet_browser_sessions
    WHERE kind = 'session' AND credential_hash = ? AND expires_at > ?`,
    digest,
    now
  ).first();
  if (!row) return { ok: false, status: 401 };
  const session = sessionRow.parse(row);
  const wallet = await options.store.getCustomerWallet(session.customer_id);
  if (
    !wallet?.whatsappUserId ||
    !walletOnNetwork(wallet, config.network) ||
    (await hashBinding(origin, wallet)) !== session.binding_hash
  ) {
    return { ok: false, status: 401 };
  }
  const endsAt = session.ends_at ?? session.expires_at;
  const renewed = Math.min(now + session.idle_seconds, endsAt);
  let expiresAt = session.expires_at;
  // A screen makes many requests a minute. Waiting for a thirtieth of the idle time saves writes.
  if (renewed - expiresAt >= session.idle_seconds / 30) {
    try {
      await walletStatement(
        db,
        `UPDATE wallet_browser_sessions SET expires_at = ?
        WHERE kind = 'session' AND credential_hash = ? AND expires_at < ?`,
        renewed,
        digest,
        renewed
      ).run();
      expiresAt = renewed;
    } catch (error) {
      reportFailure('session_not_renewed', {}, error);
    }
  }
  return {
    ok: true,
    wallet,
    sessionHash: digest,
    expiresAt: new Date(expiresAt * 1000).toISOString(),
    endsAt: new Date(endsAt * 1000).toISOString(),
  };
}

/** `DELETE /v1/wallet/session` ends this session. `/v1/wallet/sessions` ends them all. */
export async function handleWalletSession(
  c: Context,
  config: Config,
  options: BalanceOptions & { changed: (customerId: string) => void }
) {
  const { db, origin } = config;
  const requestOrigin = c.req.header('origin');
  const { method } = c.req;
  if ((method !== 'GET' || requestOrigin !== undefined) && requestOrigin !== origin) {
    return c.json({ connected: false }, 403);
  }
  const now = Math.floor((options.now?.().getTime() ?? Date.now()) / 1000);
  const disconnected = () => c.json({ connected: false }, 401);
  const token = method === 'POST' ? generateRandomTokenHex(32) : getCookie(c, walletCookie);
  const digest =
    token && /^[a-f0-9]{64}$/.test(token)
      ? await hashSecretToken(token, 'wallet-browser:session:v1')
      : null;

  if (method === 'DELETE') {
    if (c.req.path.endsWith('/sessions')) {
      const auth = await authenticateWalletSessionCookie(c, config, options);
      if (!auth.ok) return c.json({ connected: false, code: 'NOT_CONNECTED' }, auth.status);
      const { customerId } = auth.wallet;
      await endSessions(db, customerId);
      options.changed(customerId);
    } else if (digest) {
      await walletStatement(
        db,
        "UPDATE wallet_browser_sessions SET kind = 'revoked' WHERE kind = 'session' AND credential_hash = ?",
        digest
      ).run();
    }
    setCookie(c, walletCookie, '', { ...cookieOptions, maxAge: 0 });
    return c.json({ connected: false });
  }
  if (!token || !digest) return disconnected();
  const { idle, longest } =
    sessionLimits[phoneAgent.test(c.req.header('user-agent') ?? '') ? 'phone' : 'browser'];
  let row: unknown;
  if (method === 'POST') {
    if (c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json')
      return disconnected();
    const input = redemption.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return disconnected();
    const codeHash = await hashSecretToken(input.data.code.toUpperCase(), 'wallet-browser:code:v1');
    row = await walletStatement(
      db,
      `UPDATE wallet_browser_sessions
      SET kind = 'session', credential_hash = ?, expires_at = ?, ends_at = ?, idle_seconds = ?
      WHERE kind = 'code' AND credential_hash = ? AND expires_at > ?
      RETURNING ${sessionColumns}`,
      digest,
      now + idle,
      now + longest,
      idle,
      codeHash,
      now
    ).first();
    if (!row && config.reviewerAccess) {
      const expectedHash = await hashSecretToken(
        config.reviewerAccess.code,
        'wallet-browser:code:v1'
      );
      if (constantTimeEqualHex(codeHash, expectedHash)) {
        const reviewWallet = await options.store.getCustomerWallet(
          config.reviewerAccess.customerId
        );
        if (reviewWallet?.whatsappUserId && walletOnNetwork(reviewWallet, config.network)) {
          row = await walletStatement(
            db,
            `INSERT INTO wallet_browser_sessions
            (message_hash, customer_id, binding_hash, credential_hash, kind, expires_at, ends_at, idle_seconds)
            VALUES (?, ?, ?, ?, 'session', ?, ?, ?)
            RETURNING ${sessionColumns}`,
            await hashSecretToken(generateRandomTokenHex(16), 'wallet-browser:review:v1'),
            reviewWallet.customerId,
            await hashBinding(origin, reviewWallet),
            digest,
            now + idle,
            now + longest,
            idle
          ).first();
        }
      }
    }
  } else {
    row = await walletStatement(
      db,
      `SELECT ${sessionColumns} FROM wallet_browser_sessions
      WHERE kind = 'session' AND credential_hash = ? AND expires_at > ?`,
      digest,
      now
    ).first();
  }
  if (!row) return disconnected();
  const session = sessionRow.parse(row);
  const wallet = await options.store.getCustomerWallet(session.customer_id);
  if (
    !wallet?.whatsappUserId ||
    !walletOnNetwork(wallet, config.network) ||
    (await hashBinding(origin, wallet)) !== session.binding_hash
  )
    return disconnected();
  if (method === 'POST') {
    setCookie(c, walletCookie, token, { ...cookieOptions, maxAge: longest });
    return c.json({ connected: true });
  }
  const live =
    options.liveRpc === false
      ? null
      : await resolveLiveCustomerBalances({
          ...options,
          stellarNetwork: config.network,
          workspaceId: wallet.workspaceId,
          actorId: wallet.customerId,
          customerId: wallet.customerId,
          scope: 'personal',
          liveOnly: true,
        }).catch(() => null);
  if (live && (!live.wallet || (await hashBinding(origin, live.wallet)) !== session.binding_hash))
    return disconnected();
  const balances =
    !live || unavailableAccounts(live).includes('primary')
      ? null
      : live.balances.map(({ currency, availableCents, assetCode, network }) => ({
          currency,
          availableCents,
          assetCode,
          network,
        }));
  return c.json({
    connected: true,
    expiresAt: new Date(session.expires_at * 1000).toISOString(),
    balances,
  });
}
