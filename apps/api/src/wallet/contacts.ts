import { addressedPhone } from '../approval/claims';
import { walletStatement } from '../wallet-session';
import type { WalletAction, WalletContact } from './contract';
import type { WalletContext } from './context';
import { WalletFailure } from './operations';

type ContactDb = Pick<WalletContext, 'db' | 'wallet'>;

const contactsWithVisibility = `FROM wallet_contacts c
   LEFT JOIN customer_wallets w ON w.stellar_deployed=1 AND w.customer_id=coalesce(
     (SELECT customer_id FROM customer_wallets WHERE whatsapp_user_id=c.phone),
     (SELECT customer_id FROM customer_wallets WHERE whatsapp_user_id='+'||c.phone))
   LEFT JOIN wallet_contacts back ON back.customer_id=w.customer_id AND back.workspace_id=w.workspace_id AND back.phone=?
   LEFT JOIN wallet_profile_images p ON p.customer_id=back.customer_id AND p.content_type='image/webp'
   WHERE c.workspace_id=? AND c.customer_id=?`;

function visibility(wallet: ContactDb['wallet']) {
  return [addressedPhone(wallet.whatsappUserId), wallet.workspaceId, wallet.customerId];
}

export async function notifyPhotoViewers(
  { db, wallet }: ContactDb,
  changed: (customerId: string) => void
) {
  const audience = (await walletStatement(
    db,
    `SELECT back.customer_id AS id ${contactsWithVisibility}
   AND back.customer_id IS NOT NULL`,
    ...visibility(wallet)
  ).all()) as { results: Array<{ id: string }> };
  for (const contact of audience.results) changed(contact.id);
}

export async function readPaymentContacts({ db, wallet }: ContactDb) {
  const rows = (await walletStatement(
    db,
    'SELECT id,name,phone FROM wallet_contacts WHERE workspace_id=? AND customer_id=? ORDER BY updated_at DESC,id',
    wallet.workspaceId,
    wallet.customerId
  ).all()) as { results: Array<{ id: string; name: string; phone: string }> };
  return rows.results;
}

export async function readContacts({ db, wallet }: ContactDb) {
  const rows = (await walletStatement(
    db,
    `SELECT c.id,c.name,c.phone,p.updated_at as avatar
   ${contactsWithVisibility} ORDER BY c.updated_at DESC, c.id`,
    ...visibility(wallet)
  ).all()) as {
    results: Array<{ id: string; name: string; phone: string; avatar: string | null }>;
  };
  const own = (await walletStatement(
    db,
    "SELECT updated_at FROM wallet_profile_images WHERE customer_id=? AND content_type='image/webp'",
    wallet.customerId
  ).first()) as { updated_at: string } | null;
  const contacts: WalletContact[] = rows.results.map(({ id, name, phone, avatar }) => ({
    id,
    name,
    phone,
    avatarUrl: avatar ? avatarUrl(id, avatar) : null,
  }));
  return { contacts, avatarUrl: own ? avatarUrl('me', own.updated_at) : null };
}

function avatarUrl(id: string, version: string) {
  return '/v1/wallet/avatars/' + encodeURIComponent(id) + '?v=' + encodeURIComponent(version);
}

export async function getAvatar({ db, wallet }: ContactDb, id: string, version?: string) {
  if (!version) throw new WalletFailure('IMAGE_UNAVAILABLE', 404);
  const row = (await (
    id === 'me'
      ? walletStatement(
          db,
          "SELECT image FROM wallet_profile_images WHERE customer_id=? AND updated_at=? AND content_type='image/webp'",
          wallet.customerId,
          version
        )
      : walletStatement(
          db,
          `SELECT p.image ${contactsWithVisibility} AND c.id=? AND p.updated_at=?`,
          ...visibility(wallet),
          id,
          version
        )
  ).first()) as { image: ArrayBuffer | number[] } | null;
  if (!row) throw new WalletFailure('IMAGE_UNAVAILABLE', 404);
  return new Response(new Uint8Array(row.image), {
    headers: {
      'Content-Type': 'image/webp',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
    },
  });
}

export async function editContact(
  ctx: Pick<WalletContext, 'db' | 'wallet' | 'now' | 'changed'>,
  action: Extract<WalletAction, { kind: 'save_contact' | 'remove_contact' }>
) {
  const {
    db,
    wallet: { customerId, workspaceId },
    now,
  } = ctx;
  let changedPhone: string | null = null;
  if (action.kind === 'save_contact') {
    const phone = addressedPhone(action.phone);
    if (!phone || phone === addressedPhone(ctx.wallet.whatsappUserId))
      throw new WalletFailure('INVALID_PHONE', 400);
    const id = crypto.randomUUID();
    const row = (await walletStatement(
      db,
      `INSERT INTO wallet_contacts(id,workspace_id,customer_id,phone,name,updated_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(workspace_id,customer_id,phone) DO UPDATE SET name=excluded.name,updated_at=excluded.updated_at RETURNING id`,
      id,
      workspaceId,
      customerId,
      phone,
      action.name,
      now.toISOString()
    ).first()) as { id: string };
    if (id === row.id) changedPhone = phone;
  } else {
    const row = (await walletStatement(
      db,
      'DELETE FROM wallet_contacts WHERE workspace_id=? AND customer_id=? AND id=? RETURNING phone',
      workspaceId,
      customerId,
      action.id
    ).first()) as { phone: string } | null;
    if (!row) throw new WalletFailure('CONTACT_NOT_FOUND', 404);
    changedPhone = row.phone;
  }
  ctx.changed();
  if (changedPhone) {
    const peer = (await walletStatement(
      db,
      `SELECT w.customer_id AS id FROM customer_wallets w
    JOIN wallet_contacts back ON back.workspace_id=w.workspace_id AND back.customer_id=w.customer_id AND back.phone=?
    JOIN wallet_profile_images mine ON mine.customer_id=? AND mine.content_type='image/webp'
    WHERE w.stellar_deployed=1 AND w.whatsapp_user_id IN (?,'+'||?)
    ORDER BY w.whatsapp_user_id DESC LIMIT 1`,
      addressedPhone(ctx.wallet.whatsappUserId),
      customerId,
      changedPhone,
      changedPhone
    ).first()) as { id: string } | null;
    if (peer) ctx.changed(peer.id);
  }
  return { ok: true } as const;
}
