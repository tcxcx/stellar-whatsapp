import type { D1DatabaseLike, HarnessStore } from '@stellar-whatsapp/db';
import { isolateLtr, resolveLanguageCode } from '@stellar-whatsapp/i18n';
import {
  downloadWhatsAppMedia,
  type ChannelAdapterConfig,
  type InboundChannelMessage,
} from '@stellar-whatsapp/whatsapp';
import { z } from 'zod';
import { walletStatement } from '../wallet-session';
import { findWalletByPhone } from './payment';
import { notifyPhotoViewers } from './contacts';

export interface AvatarImages {
  input(body: ReadableStream<Uint8Array>): {
    transform(options: { width: number; height: number; fit: 'cover'; anim: false }): {
      output(options: { format: 'image/webp'; quality: number }): Promise<{ response(): Response }>;
    };
  };
}

interface Dependencies {
  db: D1DatabaseLike | undefined;
  store: HarnessStore;
  config: ChannelAdapterConfig;
  images?: AvatarImages;
  fetchImpl?: typeof fetch;
  changed: (customerId: string) => void;
}

const upload = z.object({
  id: z.string().regex(/^\d{1,32}$/),
  caption: z
    .string()
    .trim()
    .regex(/^\u2066?\/avatar\u2069?$/i),
  mime_type: z.enum(['image/jpeg', 'image/png']),
  sha256: z.string().regex(/^(?:[a-zA-Z0-9+/]{43}=|[a-fA-F0-9]{64})$/),
});

const command = z
  .object({
    id: z.string().min(1).max(512),
    from: z.string().regex(/^[1-9]\d{6,14}$/),
    context: z
      .object({
        forwarded: z.literal(false).optional(),
        frequently_forwarded: z.literal(false).optional(),
      })
      .optional(),
    timestamp: z.string().regex(/^\d{10}$/),
  })
  .and(
    z.discriminatedUnion('type', [
      z.object({ type: z.literal('image'), image: upload }),
      z.object({
        type: z.literal('text'),
        text: z.object({
          body: z
            .string()
            .trim()
            .regex(/^\u2066?\/avatar remove\u2069?$/i),
        }),
      }),
    ])
  );

const copy = {
  es: {
    saved:
      'Foto actualizada. Solo tus contactos mutuos de Pasillo pueden verla. Envía /avatar remove para quitarla.',
    removed: 'Quitaste tu foto de Pasillo.',
    help: 'Envía una foto JPG o PNG con el texto /avatar. Se mostrará a tus contactos mutuos de Pasillo. Para quitarla, envía /avatar remove.',
    error: 'No se pudo guardar la foto. Inténtalo de nuevo con una foto JPG o PNG de hasta 5 MB.',
  },
  en: {
    saved:
      'Photo updated. Only mutual Pasillo contacts can see it. Send /avatar remove to remove it.',
    removed: 'Your Pasillo photo has been removed.',
    help: 'Send a JPG or PNG photo with the caption /avatar. Only mutual Pasillo contacts will see it. Send /avatar remove to remove it.',
    error: 'Couldn’t save your photo. Try sending a JPG or PNG up to 5 MB.',
  },
  pt: {
    saved:
      'Foto atualizada. Só seus contatos mútuos do Pasillo podem vê-la. Envie /avatar remove para removê-la.',
    removed: 'Sua foto do Pasillo foi removida.',
    help: 'Envie uma foto JPG ou PNG com a legenda /avatar. Só seus contatos mútuos do Pasillo poderão vê-la. Para remover a foto, envie /avatar remove.',
    error: 'Não foi possível salvar a foto. Tente enviar uma foto JPG ou PNG de até 5 MB.',
  },
  ar: {
    saved:
      'تم تحديث صورتك. يراها فقط الأشخاص الذين حفظت أرقامهم وحفظوا رقمك في Pasillo. لإزالتها أرسل ' +
      isolateLtr('/avatar remove', 'ar'),
    removed: 'تمت إزالة صورتك من Pasillo.',
    help: `أرسل صورة JPG أو PNG مع التعليق ${isolateLtr('/avatar', 'ar')}. يراها فقط الأشخاص الذين حفظت أرقامهم وحفظوا رقمك في Pasillo. لإزالتها أرسل ${isolateLtr('/avatar remove', 'ar')}`,
    error: 'تعذر حفظ الصورة. حاول إرسال صورة JPG أو PNG بحجم لا يتجاوز 5 ميغابايت.',
  },
};

function hasImageSignature(bytes: Uint8Array, type: z.infer<typeof upload>['mime_type']) {
  const prefix = type === 'image/jpeg' ? [255, 216, 255] : [137, 80, 78, 71, 13, 10, 26, 10];
  return prefix.every((byte, i) => bytes[i] === byte);
}

async function thumbnail(
  input: Dependencies,
  media: z.infer<typeof upload>,
  phoneNumberId: string
) {
  const accessToken = input.config.whatsappAccessToken?.trim();
  if (!input.images || !accessToken) return null;
  const result = await downloadWhatsAppMedia({
    mediaId: media.id,
    accessToken,
    phoneNumberId,
    fetchImpl: input.fetchImpl,
    normalizeMime: 'raw',
    mediaLabel: 'Photo',
    maxBytes: 5_000_000,
  });
  if (
    !result.ok ||
    result.mimeType !== media.mime_type ||
    !hasImageSignature(result.bytes, media.mime_type)
  )
    return null;
  const source = new Uint8Array(result.bytes);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', source));
  const expected =
    media.sha256.length === 64
      ? Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('')
      : btoa(String.fromCharCode(...digest));
  if (expected !== (media.sha256.length === 64 ? media.sha256.toLowerCase() : media.sha256))
    return null;
  const output = await input.images
    .input(new Response(source).body!)
    .transform({ width: 256, height: 256, fit: 'cover', anim: false })
    .output({ format: 'image/webp', quality: 84 });
  const response = output.response();
  if (!response.ok || response.headers.get('content-type') !== 'image/webp') return null;
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength < 20 || bytes.byteLength > 256 * 1024) return null;
  const data = new DataView(bytes);
  const tag = (index: number) => String.fromCharCode(...new Uint8Array(bytes, index, 4));
  if (tag(0) !== 'RIFF' || data.getUint32(4, true) !== bytes.byteLength - 8 || tag(8) !== 'WEBP')
    return null;
  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const kind = tag(offset);
    const length = data.getUint32(offset + 4, true);
    if (!length) return null;
    offset += 8 + length + (length % 2);
    if (kind === 'VP8 ' || kind === 'VP8L') return offset === bytes.byteLength ? bytes : null;
    if (kind !== 'VP8X' && kind !== 'ALPH') return null;
  }
  return null;
}

export async function handleWalletAvatar(input: Dependencies, message: InboundChannelMessage) {
  const { config, db, store } = input;
  const phoneNumberId = config.whatsappPhoneNumberId?.trim();
  if (!phoneNumberId || phoneNumberId !== message.receivingPhoneNumberId) return null;
  const wallet = await findWalletByPhone(store, message.externalUserId);
  if (!wallet) return 'Abre tu billetera de Pasillo para configurar tu foto.';
  const words = copy[resolveLanguageCode(wallet.locale)];
  const parsed = command.safeParse(message.raw);
  if (
    !parsed.success ||
    parsed.data.from !== message.externalUserId ||
    parsed.data.id !== message.externalMessageId
  )
    return words.help;
  if (!db) return words.error;
  const { customerId, workspaceId, whatsappUserId } = wallet;
  const eventTime = message.timestamp;
  const incoming = parsed.data;
  if (
    incoming.type === 'image' &&
    (await walletStatement(
      db,
      'SELECT 1 FROM wallet_profile_images WHERE customer_id=? AND updated_at>=?',
      customerId,
      eventTime
    ).first())
  )
    return null;
  const photo =
    incoming.type === 'image'
      ? await thumbnail(input, incoming.image, phoneNumberId).catch(() => null)
      : null;
  if (incoming.type === 'image' && !photo) return words.error;
  const changed = await walletStatement(
    db,
    `INSERT INTO wallet_profile_images(customer_id,content_type,image,updated_at)
  SELECT customer_id,?,coalesce(?,zeroblob(0)),? FROM customer_wallets
  WHERE customer_id=? AND workspace_id=? AND whatsapp_user_id=? AND stellar_deployed=1
  ON CONFLICT(customer_id) DO UPDATE SET content_type=excluded.content_type,image=excluded.image,updated_at=excluded.updated_at
  WHERE wallet_profile_images.updated_at<excluded.updated_at OR
    (wallet_profile_images.updated_at=excluded.updated_at AND excluded.content_type='' AND wallet_profile_images.content_type!='')
  RETURNING customer_id`,
    photo ? 'image/webp' : '',
    photo,
    eventTime,
    customerId,
    workspaceId,
    whatsappUserId
  ).first();
  if (!changed) return null;
  input.changed(customerId);
  await notifyPhotoViewers({ db, wallet }, input.changed);
  return photo ? words.saved : words.removed;
}
