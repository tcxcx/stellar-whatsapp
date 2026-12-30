import type { receiptReply } from '@stellar-whatsapp/nearby';
import { extractWhatsAppVisionFromBytes } from '@stellar-whatsapp/whatsapp';
import type { z } from 'zod';
import { d1WhatsAppUsage } from '../whatsapp-replay';
import type { WalletContext } from './context';
import { WalletFailure } from './operations';

/** The phone sends about 300 KB. */
export const MAX_RECEIPT_BYTES = 2 * 1024 * 1024;

/** What the file is, whatever the sender calls it. */
function photoType(bytes: Uint8Array) {
  const start = Array.from(bytes.subarray(0, 12), (byte) => String.fromCharCode(byte)).join('');
  if (start.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (start.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  return start.startsWith('RIFF') && start.endsWith('WEBP') ? 'image/webp' : null;
}

export async function scanReceipt(
  ctx: WalletContext,
  bytes: Uint8Array
): Promise<z.infer<typeof receiptReply>> {
  const mimeType = photoType(bytes);
  if (!mimeType) throw new WalletFailure('PHOTO_UNSUPPORTED', 415);
  if (!ctx.vision) throw new WalletFailure('READER_NOT_CONFIGURED', 503);
  // Photos sent on WhatsApp count against the same limit.
  const { whatsappUserId, customerId } = ctx.wallet;
  const reached = await d1WhatsAppUsage(ctx.db, () => ctx.now)(
    'file',
    whatsappUserId ?? customerId
  );
  if (reached) throw new WalletFailure('SCAN_LIMIT', 429);
  const read = await extractWhatsAppVisionFromBytes({ bytes, mimeType, config: ctx.vision });
  if (!read.ok) throw new WalletFailure('READER_UNAVAILABLE', 503);
  if (!read.extraction.receipt) throw new WalletFailure('NOT_A_RECEIPT', 422);
  return { ok: true, receipt: read.extraction.receipt };
}
