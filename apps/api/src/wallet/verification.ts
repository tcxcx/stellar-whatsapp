import type { D1DatabaseLike } from '@stellar-whatsapp/db';
import { openValue, sealValue } from '../approval/finality';
import type { DiditSessionResult } from '../didit';
import { walletStatement } from '../wallet-session';
import type { WalletView } from './contract';
import type { WalletContext } from './context';

const binding = (owner: string, session: string, expiry: number) =>
  JSON.stringify(['wallet:didit', owner, session, expiry]);

export async function saveVerificationLink(
  db: D1DatabaseLike,
  secret: string,
  customerId: string,
  session: DiditSessionResult
) {
  if (!session.expiresAt) return;
  const expiry = Date.parse(session.expiresAt);
  const wrapped = await sealValue(
    secret,
    binding(customerId, session.sessionId, expiry),
    session.verificationUrl
  );
  await walletStatement(
    db,
    `INSERT INTO wallet_verification_links(customer_id,session_id,wrapped_url,expires_at)
   SELECT customer_id,didit_session_id,?,? FROM customer_compliance
   WHERE customer_id=? AND didit_session_id=? AND kyc_status IN ('not_started','in_progress')
   ON CONFLICT(customer_id) DO UPDATE SET session_id=excluded.session_id,wrapped_url=excluded.wrapped_url,expires_at=excluded.expires_at`,
    wrapped,
    expiry,
    customerId,
    session.sessionId
  ).run();
}

export async function removeVerificationLink(
  db: D1DatabaseLike,
  customerId: string,
  sessionId: string
) {
  await walletStatement(
    db,
    'DELETE FROM wallet_verification_links WHERE customer_id=? AND session_id=?',
    customerId,
    sessionId
  ).run();
}

export async function readVerification({
  db,
  wallet,
  secret,
  now,
}: Pick<WalletContext, 'db' | 'wallet' | 'secret' | 'now'>): Promise<WalletView['verification']> {
  const row = (await walletStatement(
    db,
    `SELECT c.kyc_status,l.session_id,l.wrapped_url,l.expires_at
    FROM customer_compliance c LEFT JOIN wallet_verification_links l
    ON c.customer_id=l.customer_id AND c.didit_session_id=l.session_id AND c.kyc_status IN ('not_started','in_progress')
    WHERE c.customer_id=?`,
    wallet.customerId
  ).first()) as {
    kyc_status: string;
    session_id: string | null;
    wrapped_url: string | null;
    expires_at: number | null;
  } | null;
  const status = row?.kyc_status ?? 'not_started';
  if (!row?.session_id || !row.wrapped_url || !row.expires_at || !secret) return { status };
  if (row.expires_at <= now.getTime()) return { status: 'expired' };
  const url = await openValue(
    secret,
    binding(wallet.customerId, row.session_id, row.expires_at),
    row.wrapped_url
  ).catch(() => null);
  return typeof url === 'string'
    ? { status, url, expiresAt: new Date(row.expires_at).toISOString() }
    : { status };
}
