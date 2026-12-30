import { hashSecretToken, type D1DatabaseLike } from '@stellar-whatsapp/db';
import {
  WHATSAPP_LIMITS,
  type DurableWebhookReplayStore,
  type TakeWhatsAppUse,
  type WhatsAppInteractiveReplyPayload,
} from '@stellar-whatsapp/whatsapp';
import { openValue, sealValue } from './approval/finality';
import { walletStatement } from './wallet-session';

const LEASE_MS = 120_000;

export function d1WhatsAppUsage(db: D1DatabaseLike, clock: () => Date): TakeWhatsAppUse {
  return async (use, whatsappUserId) => {
    const { times, hours } = WHATSAPP_LIMITS[use];
    const ms = clock().getTime();
    const row = (await walletStatement(
      db,
      `INSERT INTO whatsapp_usage(usage_hash,used,resets_at_ms) VALUES (?,1,?)
       ON CONFLICT(usage_hash) DO UPDATE SET
         used=CASE WHEN resets_at_ms<=? THEN 1 ELSE used+1 END,
         resets_at_ms=CASE WHEN resets_at_ms<=? THEN excluded.resets_at_ms ELSE resets_at_ms END
       RETURNING used,resets_at_ms`,
      await hashSecretToken(JSON.stringify(['whatsapp', use, whatsappUserId])),
      ms + hours * 3_600_000,
      ms,
      ms
    ).first()) as { used: number; resets_at_ms: number };
    if (row.used === 1)
      await walletStatement(
        db,
        `DELETE FROM whatsapp_usage WHERE usage_hash IN
         (SELECT usage_hash FROM whatsapp_usage WHERE resets_at_ms<=? ORDER BY resets_at_ms LIMIT 16)`,
        ms
      ).run();
    return row.used > times
      ? { until: new Date(row.resets_at_ms), silent: row.used > 2 * times }
      : null;
  };
}

export function d1WhatsAppReplay(
  db: D1DatabaseLike,
  secret: string | undefined,
  clock: () => Date
): DurableWebhookReplayStore {
  const now = () => clock().getTime();
  function eventHash(source: string, id: string, kind: string) {
    if (!source || !id) throw new Error('Missing WhatsApp event key');
    return hashSecretToken(JSON.stringify(['whatsapp', source, id, kind]));
  }
  async function prune(ms: number, hash: string) {
    await walletStatement(
      db,
      `DELETE FROM whatsapp_replay WHERE (event_hash=? AND expires_at_ms<=?) OR event_hash IN
     (SELECT event_hash FROM whatsapp_replay WHERE expires_at_ms<=? ORDER BY expires_at_ms LIMIT 16)`,
      hash,
      ms,
      ms
    ).run();
  }
  return {
    async status(source, id, status, ttl) {
      const hash = await eventHash(source, id, status);
      const ms = now();
      await prune(ms, hash);
      const fresh = await walletStatement(
        db,
        `INSERT INTO whatsapp_replay(event_hash,event_kind,state,lease_until_ms,expires_at_ms,updated_at_ms)
        VALUES (?,?,'done',0,?,?) ON CONFLICT(event_hash) DO NOTHING RETURNING event_hash`,
        hash,
        status,
        ms + ttl * 1000,
        ms
      ).first();
      return Boolean(fresh);
    },
    async claim(source, id, ttl) {
      if (!secret) throw new Error('WhatsApp replay secret unavailable');
      const hash = await eventHash(source, id, 'message');
      const binding = 'whatsapp:reply:v1:' + hash;
      const lease = crypto.randomUUID();
      const ms = now();
      await prune(ms, hash);
      const row = (await walletStatement(
        db,
        `INSERT INTO whatsapp_replay(event_hash,event_kind,state,lease_id,lease_until_ms,expires_at_ms,updated_at_ms)
       VALUES (?,'message','processing',?,?,?,?)
       ON CONFLICT(event_hash) DO UPDATE SET state='processing',lease_id=excluded.lease_id,
         lease_until_ms=excluded.lease_until_ms,updated_at_ms=excluded.updated_at_ms
       WHERE state IN ('retry','processing') AND lease_until_ms<=excluded.updated_at_ms
       RETURNING sealed_reply`,
        hash,
        lease,
        ms + LEASE_MS,
        ms + ttl * 1000,
        ms
      ).first()) as { sealed_reply: string | null } | null;
      if (!row) {
        const active = (await walletStatement(
          db,
          `SELECT state FROM whatsapp_replay WHERE event_hash=?`,
          hash
        ).first()) as { state: string } | null;
        return active?.state === 'done' || active?.state === 'terminal'
          ? { kind: 'duplicate' }
          : { kind: 'busy' };
      }
      const pending = row.sealed_reply
        ? ((await openValue(
            secret,
            binding,
            row.sealed_reply
          )) as WhatsAppInteractiveReplyPayload[])
        : undefined;
      return {
        kind: 'claimed',
        pending,
        async save(replies) {
          const sealed = await sealValue(secret, binding, replies);
          const stamp = now();
          const saved = await walletStatement(
            db,
            `UPDATE whatsapp_replay SET sealed_reply=?,lease_until_ms=?,updated_at_ms=?
             WHERE event_hash=? AND lease_id=? AND state='processing' RETURNING event_hash`,
            sealed,
            stamp + LEASE_MS,
            stamp,
            hash,
            lease
          ).first();
          if (!saved) throw new Error('Lost WhatsApp message lease');
        },
        async finish(state) {
          await walletStatement(
            db,
            `UPDATE whatsapp_replay SET state=?,lease_id=NULL,lease_until_ms=0,updated_at_ms=?,
            sealed_reply=CASE WHEN ?='retry' THEN sealed_reply ELSE NULL END
            WHERE event_hash=? AND lease_id=? AND state='processing'`,
            state,
            now(),
            state,
            hash,
            lease
          ).run();
        },
      };
    },
  };
}
