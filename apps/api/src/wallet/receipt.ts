import type { D1DatabaseLike } from '@stellar-whatsapp/db';
import type { receiptReply } from '@stellar-whatsapp/nearby';
import {
  extractWhatsAppMediaVision,
  extractWhatsAppVisionFromBytes,
  type InboundVisionExtractor,
} from '@stellar-whatsapp/whatsapp';
import type { z } from 'zod';
import { walletStatement } from '../wallet-session';
import type { WalletContext } from './context';
import { walletIdentity } from './identity';
import { WalletFailure } from './operations';

/** The phone sends about 300 KB. */
export const MAX_RECEIPT_BYTES = 2 * 1024 * 1024;
const SCANS_A_DAY = 30;
const DAY_MS = 24 * 60 * 60_000;

/** What the file is, whatever the sender calls it. */
function photoType(bytes: Uint8Array) {
  const start = Array.from(bytes.subarray(0, 12), (byte) => String.fromCharCode(byte)).join('');
  if (start.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (start.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  return start.startsWith('RIFF') && start.endsWith('WEBP') ? 'image/webp' : null;
}

/** Every photo costs a call to a provider, so it counts before the call and whatever comes back. */
async function countScan(db: D1DatabaseLike, customerId: string, now: Date) {
  const counted = await walletStatement(
    db,
    `INSERT INTO receipt_scans (customer_id, day, scans) VALUES (?, ?, 1)
     ON CONFLICT (customer_id) DO UPDATE SET
       scans = CASE WHEN day = excluded.day THEN scans + 1 ELSE 1 END, day = excluded.day
     WHERE day <> excluded.day OR scans < ? RETURNING scans`,
    customerId,
    Math.floor(now.getTime() / DAY_MS),
    SCANS_A_DAY
  ).first();
  return counted !== null;
}

export async function scanReceipt(
  ctx: WalletContext,
  bytes: Uint8Array
): Promise<z.infer<typeof receiptReply>> {
  const mimeType = photoType(bytes);
  if (!mimeType) throw new WalletFailure('PHOTO_UNSUPPORTED', 415);
  if (!ctx.vision) throw new WalletFailure('READER_NOT_CONFIGURED', 503);
  if (!(await countScan(ctx.db, ctx.wallet.customerId, ctx.now)))
    throw new WalletFailure('SCAN_LIMIT', 429);
  const read = await extractWhatsAppVisionFromBytes({ bytes, mimeType, config: ctx.vision });
  if (!read.ok) throw new WalletFailure('READER_UNAVAILABLE', 503);
  if (!read.extraction.receipt) throw new WalletFailure('NOT_A_RECEIPT', 422);
  return { ok: true, receipt: read.extraction.receipt };
}

/** Photos sent on WhatsApp count against the same limit. */
export const readInboundPhoto =
  (db: D1DatabaseLike, now: () => Date): InboundVisionExtractor =>
  async ({ message, attachment, adapterConfig, visionConfig }) => {
    const { customerId } = await walletIdentity(message.externalUserId);
    if (!(await countScan(db, customerId, now())))
      return { ok: false, reason: 'vision_failed', error: 'Daily photo limit reached.' };
    return extractWhatsAppMediaVision({
      mediaId: attachment.mediaId ?? '',
      accessToken: adapterConfig.whatsappAccessToken ?? '',
      mimeType: attachment.mimeType,
      filename: attachment.filename,
      config: visionConfig,
    });
  };
