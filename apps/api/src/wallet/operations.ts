import type { PendingSep45Login } from '@stellar-whatsapp/wallet-stellar';
import { isProviderNotConfiguredError } from '@stellar-whatsapp/intelligence';
import { AnchorError } from '../ramp/provider';
import type { MerchantReportSchedule } from '../merchant/reports';
import { hashSecretToken, type D1DatabaseLike } from '@stellar-whatsapp/db';
import type { WalletAction, WalletCharge, WalletQuote } from './contract';
import { sealValue, openValue } from '../approval/finality';
import { walletStatement } from '../wallet-session';

export type ActionSuccess = {
  ok: true;
  reportSchedule?: MerchantReportSchedule | null;
  intentId?: string;
  approvalUrl?: string;
  status?: string;
  url?: string;
  linkUrl?: string;
  charge?: WalletCharge;
  quote?: WalletQuote;
  cashLogin?: { challenge: string; credentialId: string; rpId: string; expiresAt: string };
};
export type Execution = ActionSuccess & { privateLogin?: PendingSep45Login };
export type ActionResult =
  | { status: 200; body: ActionSuccess; privateLogin?: PendingSep45Login }
  | {
      status: 400 | 403 | 404 | 409 | 410 | 415 | 422 | 429 | 503;
      body: { ok: false; code: string };
    };
export class WalletFailure extends Error {
  constructor(
    readonly code: string,
    readonly status: Exclude<ActionResult['status'], 200> = 409
  ) {
    super(code);
  }
}
interface Command {
  db: D1DatabaseLike;
  owner: { customerId: string; workspaceId: string };
  key: string;
  action: WalletAction;
  now: Date;
  secret: string;
}
const resultTtlMs = 24 * 60 * 60 * 1000;
async function commandIdentity(owner: Command['owner'], key: string, action: WalletAction) {
  const id = await hashSecretToken(
    JSON.stringify([owner.workspaceId, owner.customerId, key]),
    'pasillo:wallet-command:v1'
  );
  const fingerprint = await hashSecretToken(JSON.stringify(action), 'pasillo:wallet-action:v1');
  return { id, fingerprint, binding: 'command:' + id + ':' + fingerprint };
}

export async function runWalletCommand(
  input: Command,
  execute: (pending?: PendingSep45Login) => Promise<Execution>
): Promise<ActionResult> {
  const { db, owner, action, secret, now } = input;
  let key = input.key;
  let pending: PendingSep45Login | undefined;
  if (action.kind === 'ramp' && action.login) {
    const { login, ...requested } = action;
    const request = await commandIdentity(owner, login.requestId, requested);
    const prior = (await walletStatement(
      db,
      'SELECT result FROM wallet_commands WHERE command_id=? AND fingerprint=?',
      request.id,
      request.fingerprint
    ).first()) as { result: string | null } | null;
    const issued = prior?.result
      ? ((await openValue(secret, request.binding, prior.result).catch(
          () => null
        )) as ActionResult | null)
      : null;
    if (issued?.status !== 200 || !issued.privateLogin || !issued.body.cashLogin)
      return { status: 409, body: { ok: false, code: 'LOGIN_MISMATCH' } };
    if (Date.parse(issued.body.cashLogin.expiresAt) <= now.getTime())
      return { status: 410, body: { ok: false, code: 'LOGIN_EXPIRED' } };
    pending = issued.privateLogin;
    key = 'contract-login:' + pending.challenge;
  }
  const { id, fingerprint, binding } = await commandIdentity(owner, key, action);
  const reserved = await walletStatement(
    db,
    'INSERT INTO wallet_commands(command_id,fingerprint,created_at) VALUES(?,?,?) ON CONFLICT(command_id) DO NOTHING RETURNING command_id',
    id,
    fingerprint,
    now.getTime()
  ).first();
  if (!reserved) {
    const prior = (await walletStatement(
      db,
      'SELECT fingerprint,created_at,result FROM wallet_commands WHERE command_id=?',
      id
    ).first()) as { fingerprint: string; created_at: number; result: string | null } | null;
    if (!prior || prior.fingerprint !== fingerprint)
      return { status: 409, body: { ok: false, code: 'IDEMPOTENCY_CONFLICT' } };
    if (prior.created_at + resultTtlMs <= now.getTime())
      return { status: 410, body: { ok: false, code: 'ACTION_EXPIRED' } };
    if (!prior.result) return { status: 409, body: { ok: false, code: 'ACTION_IN_PROGRESS' } };
    const saved = (await openValue(secret, binding, prior.result)) as ActionResult;
    const retry =
      !pending &&
      saved.status === 503 &&
      (action.kind === 'quote' || saved.body.code === 'PROVIDER_NOT_READY');
    if (!retry) return saved;
    const resumed = await walletStatement(
      db,
      `UPDATE wallet_commands SET result=NULL
     WHERE command_id=? AND fingerprint=? AND result=? RETURNING command_id`,
      id,
      fingerprint,
      prior.result
    ).first();
    if (!resumed) return { status: 409, body: { ok: false, code: 'ACTION_IN_PROGRESS' } };
  }
  let result: ActionResult;
  try {
    const { privateLogin, ...body } = await execute(pending);
    result = { status: 200, body, ...(privateLogin ? { privateLogin } : {}) };
  } catch (error) {
    const unavailable =
      (action.kind === 'kyc' || action.kind === 'ramp') &&
      (isProviderNotConfiguredError(error) ||
        (error instanceof AnchorError &&
          ['ANCHOR_AUTH_UNAVAILABLE', 'ANCHOR_AUTH_BINDING_MISMATCH'].includes(error.code)));
    if (unavailable) result = { status: 503, body: { ok: false, code: 'PROVIDER_NOT_READY' } };
    else if (error instanceof WalletFailure)
      result = { status: error.status, body: { ok: false, code: error.code } };
    else
      result = {
        status: 503,
        body: {
          ok: false,
          code: action.kind === 'quote' ? 'QUOTE_UNAVAILABLE' : 'ACTION_UNAVAILABLE',
        },
      };
  }
  const encrypted = await sealValue(secret, binding, result);
  await walletStatement(
    db,
    'UPDATE wallet_commands SET result=? WHERE command_id=? AND result IS NULL',
    encrypted,
    id
  ).run();
  return result;
}
