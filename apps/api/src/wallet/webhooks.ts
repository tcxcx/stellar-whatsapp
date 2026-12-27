import { bytesToBase64Url, verifyPasskeyAssertionForIntent } from '@stellar-whatsapp/wallet-core';
import { z } from 'zod';
import { openValue, sealValue } from '../approval/finality';
import { merchantEndpoint, webhookEvents, webhookKeyBinding } from '../merchant/webhooks';
import { generateRandomTokenHex, walletStatement } from '../wallet-session';
import type { WalletContext } from './context';
import {
  webhookSummary,
  webhookChange,
  walletProof,
  type WebhookChange,
  type WebhookSettings,
} from './contract';
import { walletIdentity } from './identity';
import { WalletFailure } from './operations';

type SettingsOwner = Pick<WalletContext, 'db' | 'wallet' | 'origin' | 'store'>;
const maxEndpoints = 10;
const ticket = z.strictObject({
  change: webhookChange,
  id: z.string(),
  expiresAt: z.iso.datetime(),
});
const confirm = z.strictObject({
  op: z.literal('confirm'),
  ticket: z.string().min(48).max(9000),
  proof: walletProof,
});
const accessDenied = () => new WalletFailure('MERCHANT_ACCESS_REQUIRED', 403);
const changed = () => new WalletFailure('WEBHOOK_CHANGED', 409);

async function merchantOperator({ wallet, store }: SettingsOwner, personalOnly: boolean) {
  if (
    !wallet.whatsappUserId ||
    !wallet.stellarDeployed ||
    !wallet.passkeyCredentialId ||
    !wallet.passkeyPublicKeySpki
  )
    return null;
  const owner = await walletIdentity(wallet.whatsappUserId);
  const personal =
    owner.customerId === wallet.customerId && owner.workspaceId === wallet.workspaceId;
  if (personalOnly && !personal) return null;
  const membership = (await store.listUserWorkspaces(wallet.customerId)).find(
    (row) => row.workspaceId === wallet.workspaceId
  );
  if (!membership || !(membership.role === 'owner' || (!personal && membership.role === 'admin')))
    return null;
  return { name: wallet.displayName?.trim() || membership.workspaceName, role: membership.role };
}

const scope = 'workspace_id=? AND merchant_customer_id=? AND revoked_at IS NULL';
async function list({ db, wallet }: SettingsOwner) {
  const rows = (await walletStatement(
    db,
    `SELECT id,url,events_json,revision,active,last_delivery_json
    FROM merchant_webhooks WHERE ${scope} ORDER BY created_at DESC,id DESC LIMIT ?`,
    wallet.workspaceId,
    wallet.customerId,
    maxEndpoints
  ).all()) as {
    results: {
      id: string;
      url: string;
      events_json: string;
      revision: number;
      active: number;
      last_delivery_json: string | null;
    }[];
  };
  return rows.results.map((row) =>
    webhookSummary.parse({
      id: row.id,
      url: row.url,
      events: JSON.parse(row.events_json),
      revision: row.revision,
      active: row.active === 1,
      lastDelivery: row.last_delivery_json ? JSON.parse(row.last_delivery_json) : null,
    })
  );
}

export async function merchantSettings(ctx: SettingsOwner, personalOnly: boolean) {
  if (!(await merchantOperator(ctx, personalOnly))) return null;
  const rows = await list(ctx);
  const active = rows.filter((row) => row.active).length;
  return { origin: ctx.origin, active, paused: rows.length - active };
}

export async function webhookAccess(ctx: WalletContext) {
  return Boolean(
    ctx.env.APPROVAL_CONTINUATION_SECRET?.trim() &&
    ctx.passkeyMatchesSite &&
    ctx.approvalOrigin === ctx.origin &&
    (await merchantOperator(ctx, false))
  );
}

async function operator(ctx: WalletContext) {
  const actor = await merchantOperator(ctx, false);
  if (!actor) throw accessDenied();
  const secret = ctx.env.APPROVAL_CONTINUATION_SECRET?.trim();
  if (!secret || !ctx.sessionHash || !ctx.passkeyMatchesSite || ctx.approvalOrigin !== ctx.origin)
    throw new WalletFailure('WEBHOOK_UNAVAILABLE', 503);
  return { ...actor, secret };
}

export async function webhookSettings(ctx: WalletContext): Promise<WebhookSettings> {
  const { name } = await operator(ctx);
  return { name, webhooks: await list(ctx) };
}

function normalize(change: WebhookChange) {
  if (change.op !== 'create') return change;
  try {
    const url = merchantEndpoint(change.url);
    if (url.length > 2048) throw new Error('INVALID_WEBHOOK');
    return { ...change, url, events: webhookEvents(change.events) };
  } catch {
    throw new WalletFailure('INVALID_WEBHOOK', 400);
  }
}

async function current(ctx: WalletContext, change: WebhookChange) {
  const rows = await list(ctx);
  if (change.op === 'create') {
    if (rows.length >= maxEndpoints) throw new WalletFailure('WEBHOOK_LIMIT', 409);
    if (rows.some((row) => row.url === change.url)) throw changed();
    return change;
  }
  const row = rows.find((row) => row.id === change.id && row.revision === change.revision);
  if (!row || (!row.active && change.op === 'pause') || (row.active && change.op === 'resume'))
    throw changed();
  return row;
}

async function digest(sealed: string) {
  return bytesToBase64Url(
    new Uint8Array(
      await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode('merchant:confirmation:v1:' + sealed)
      )
    )
  );
}

export async function changeWebhook(ctx: WalletContext, body: unknown) {
  const { role, secret } = await operator(ctx);
  const { db, wallet, origin, sessionHash, now } = ctx;
  const { workspaceId, customerId, passkeyCredentialId: credentialId, passkeyRpId: rpId } = wallet;
  const binding = JSON.stringify([
    'merchant:webhook-change:v1',
    origin,
    sessionHash,
    workspaceId,
    customerId,
    credentialId,
    role,
  ]);
  const action = webhookChange.safeParse(body);
  if (action.success) {
    const change = normalize(action.data);
    const target = await current(ctx, change);
    const id = change.op === 'create' ? 'mwh_' + crypto.randomUUID() : change.id;
    const expiresAt = new Date(
      Math.min(now.getTime() + 120_000, Date.parse(ctx.expiresAt))
    ).toISOString();
    const sealed = await sealValue(secret, binding, { change, id, expiresAt });
    return {
      ticket: sealed,
      rpId,
      credentialId,
      expiresAt,
      challenge: await digest(sealed),
      url: target.url,
      events: target.events,
      op: change.op,
    };
  }
  const confirmation = confirm.safeParse(body);
  if (!confirmation.success) throw new WalletFailure('INVALID_WEBHOOK', 400);
  const proof = confirmation.data.proof;
  const sealed = confirmation.data.ticket;
  const decoded = ticket.safeParse(await openValue(secret, binding, sealed).catch(() => null));
  if (!decoded.success || Date.parse(decoded.data.expiresAt) <= now.getTime()) throw changed();
  const { change, id } = decoded.data;
  const target = await current(ctx, change);
  const challenge = await digest(sealed);
  const verified = await verifyPasskeyAssertionForIntent({
    proof: { ...proof, expectedOrigin: origin, expectedRpId: rpId },
    expectedIntentHash: challenge,
    expectedChallengeBase64Url: challenge,
    expectedCredentialId: credentialId,
    publicKeySpkiBase64Url: wallet.passkeyPublicKeySpki,
    previousCounter: wallet.passkeyCounter,
  });
  if (!verified.ok || verified.signCount === undefined)
    throw new WalletFailure('PASSKEY_INVALID', 403);
  const signingSecret =
    change.op === 'create' || change.op === 'rotate'
      ? 'whsec_' + generateRandomTokenHex(32)
      : undefined;
  const wrapped = signingSecret
    ? await sealValue(
        secret,
        webhookKeyBinding({ id, merchantCustomerId: customerId, workspaceId, url: target.url }),
        signingSecret
      )
    : null;
  const at = now.toISOString();
  const changeId = crypto.randomUUID();
  const allowed = `EXISTS(SELECT 1 FROM customer_wallets w JOIN workspace_members m ON m.user_id=w.customer_id AND m.workspace_id=w.workspace_id
    JOIN wallet_browser_sessions b ON b.customer_id=w.customer_id WHERE w.customer_id=? AND w.workspace_id=? AND w.whatsapp_user_id=?
    AND w.stellar_deployed=1 AND w.stellar_network=? AND w.stellar_address=? AND w.passkey_credential_id=? AND w.passkey_public_key_spki=?
    AND w.passkey_rp_id=? AND w.passkey_counter=? AND m.role=? AND b.kind='session' AND b.credential_hash=? AND b.expires_at>?)`;
  const owner = [
    customerId,
    workspaceId,
    wallet.whatsappUserId,
    wallet.stellarNetwork,
    wallet.stellarAddress,
    credentialId,
    wallet.passkeyPublicKeySpki,
    rpId,
    wallet.passkeyCounter,
    role,
    sessionHash,
    Math.floor(now.getTime() / 1000),
  ];
  const write =
    change.op === 'create'
      ? walletStatement(
          db,
          `INSERT INTO merchant_webhooks
      (id,workspace_id,merchant_customer_id,url,events_json,signing_secret,created_at,updated_at,last_change_id)
      SELECT ?,?,?,?,?,?,?,?,? WHERE ${allowed} AND (SELECT count(*) FROM merchant_webhooks WHERE ${scope})<?
      ON CONFLICT DO NOTHING RETURNING revision`,
          id,
          workspaceId,
          customerId,
          change.url,
          JSON.stringify(change.events),
          wrapped,
          at,
          at,
          changeId,
          ...owner,
          workspaceId,
          customerId,
          maxEndpoints
        )
      : walletStatement(
          db,
          `UPDATE merchant_webhooks SET revision=revision+1,last_change_id=?,updated_at=?,last_delivery_json=NULL,
      signing_secret=COALESCE(?,signing_secret),active=COALESCE(?,active),revoked_at=?
      WHERE id=? AND revision=? AND ${scope} AND ${allowed} RETURNING revision`,
          changeId,
          at,
          change.op === 'revoke' ? '' : wrapped,
          change.op === 'rotate' ? null : change.op === 'resume' ? 1 : 0,
          change.op === 'revoke' ? at : null,
          id,
          change.revision,
          workspaceId,
          customerId,
          ...owner
        );
  const advance = walletStatement(
    db,
    `UPDATE customer_wallets SET passkey_counter=? WHERE customer_id=? AND workspace_id=?
     AND passkey_counter<? AND EXISTS(SELECT 1 FROM merchant_webhooks WHERE id=? AND last_change_id=?)`,
    verified.signCount,
    customerId,
    workspaceId,
    verified.signCount,
    id,
    changeId
  );
  const [result] = (await db.batch([write, advance])) as [{ results: { revision: number }[] }];
  const revision = result.results[0]?.revision;
  if (!revision) throw changed();
  ctx.changed();
  await ctx.store
    .recordAuditEvent({
      workspaceId,
      actorUserId: customerId,
      category: 'merchant',
      action: 'webhook.' + change.op,
      targetType: 'merchant_webhook',
      targetId: id,
      metadata: { revision },
    })
    .catch(() => console.error('MERCHANT_AUDIT_UNAVAILABLE'));
  return { id, revision, ...(signingSecret ? { signingSecret } : {}) };
}
