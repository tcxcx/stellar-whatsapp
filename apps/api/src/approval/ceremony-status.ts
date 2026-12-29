import { approvalState as ceremonyStatus } from '@stellar-whatsapp/intelligence';
import type { HarnessStore, WalletApprovalSessionRecord } from '@stellar-whatsapp/db';
import type { Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { receiptLinks } from '../receipts';
import { subscribeToChanges, type WalletEventRooms } from '../wallet-events';
import { sealValue, openValue } from './finality';
import { receivedInExchange } from './swap';

const cookie = '__Secure-pasillo-ceremony';
const grantSchema = z.strictObject({ exp: z.number().int(), hash: z.string() });
const lifetimeSeconds = 30 * 60;
const idPattern = /^[A-Za-z0-9_-]{1,120}$/;
const binding = (id: string) => 'ceremony-read:' + id;

export async function issueCeremonyAccess(
  c: Context,
  record: WalletApprovalSessionRecord,
  secret: string | undefined,
  now: Date
) {
  if (!secret || !idPattern.test(record.intentId)) return;
  const grant = await sealValue(secret, binding(record.intentId), {
    hash: record.tokenHash,
    exp: now.getTime() + lifetimeSeconds * 1000,
  });
  setCookie(c, cookie, grant, {
    secure: true,
    httpOnly: true,
    sameSite: 'Strict',
    maxAge: lifetimeSeconds,
    path: '/v1/ceremonies/' + record.intentId + '/',
  });
}

export { ceremonyStatus };

const delivery = z.object({ ok: z.boolean() });
const linkRef = z.object({ id: z.string() });

async function publicResult(
  store: HarnessStore,
  record: WalletApprovalSessionRecord,
  secret: string,
  now: Date
) {
  const status = ceremonyStatus(record, now);
  const result = record.executionResult;
  if (!result || !(status === 'approved' || status === 'completed')) return { ok: true, status };
  const receipt = delivery.safeParse(result['whatsappReceipt']);
  const whatsappReceipt = receipt.success
    ? receipt.data
    : typeof result['receiptDelivered'] === 'boolean'
      ? { ok: result['receiptDelivered'] }
      : undefined;
  const { workspaceId, customerId, intentId } = record;
  const code = result['referenceCode'];
  const settlement =
    typeof code === 'string'
      ? await store.findRemittanceSettlement({ workspaceId, customerId, referenceOrId: code })
      : null;
  const links =
    settlement?.status === 'paid' && settlement.metadata['intentId'] === intentId
      ? {
          referenceCode: settlement.referenceCode,
          ...(await receiptLinks(settlement, secret, now)),
        }
      : {};
  const ref = linkRef.safeParse(result['claimableLink']);
  let claimUrl: string | undefined;
  if (ref.success && typeof result['wrappedLink'] === 'string') {
    const link = await store.getClaimablePaymentLink(ref.data.id);
    if (
      link &&
      link.senderCustomerId === customerId &&
      link.workspaceId === workspaceId &&
      link.expiresAt > now.toISOString() &&
      (link.status === 'open' || link.status === 'funded')
    ) {
      const value = await openValue(
        secret,
        'wallet-link:' + customerId + ':' + link.id,
        result['wrappedLink']
      ).catch(() => null);
      if (typeof value === 'string') claimUrl = value;
    }
  }
  return {
    ok: true,
    status,
    ...links,
    claimUrl,
    whatsappReceipt,
    received: receivedInExchange(result),
    referralCode: typeof result['referralCode'] === 'string' ? result['referralCode'] : undefined,
  };
}

export async function readCeremony(
  c: Context,
  options: {
    store: HarnessStore;
    secret: string | undefined;
    now: Date;
    origin: string;
    rooms: WalletEventRooms | undefined;
  }
) {
  const { store, secret, now, origin, rooms } = options;
  const id = c.req.param('id') ?? '';
  const raw = getCookie(c, cookie);
  const unauthorized = () => c.json({ ok: false, code: 'UNAUTHORIZED' }, 401);
  if (!secret || !raw || raw.length > 1024 || !idPattern.test(id)) return unauthorized();
  const grant = grantSchema.safeParse(await openValue(secret, binding(id), raw).catch(() => null));
  if (!grant.success || grant.data.exp <= now.getTime()) return unauthorized();
  const record = await store.getWalletApprovalSession(id);
  if (!record || record.tokenHash !== grant.data.hash) return unauthorized();
  if (c.req.path.endsWith('/events')) {
    if (c.req.header('origin') !== origin) return c.json({ ok: false }, 403);
    if (c.req.header('upgrade')?.toLowerCase() !== 'websocket') return c.json({ ok: false }, 426);
    if (!rooms) return c.json({ ok: false, code: 'EVENTS_UNAVAILABLE' }, 503);
    return subscribeToChanges(rooms, `ceremony:${id}`, grant.data.exp);
  }
  return c.json(await publicResult(store, record, secret, now));
}
