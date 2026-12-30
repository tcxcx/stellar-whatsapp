import { resolveLanguageCode } from '@stellar-whatsapp/i18n';
import {
  extractWhatsAppMessageId,
  sendWhatsAppTemplateMessage,
  sendWhatsAppTextReceipt,
  type SendWhatsAppCloudReplyResult,
} from '@stellar-whatsapp/whatsapp';
import type { CustomerWalletRecord, HarnessStore } from '@stellar-whatsapp/db';
import { z } from 'zod';
import { addressedPhone } from './approval/claims';

export const templateConfig = z.object({
  WHATSAPP_ACCESS_TOKEN: z.string().trim().min(1),
  WHATSAPP_PHONE_NUMBER_ID: z.string().trim().regex(/^\d+$/),
  template: z
    .string()
    .trim()
    .regex(/^[a-z0-9_]{1,512}$/),
  language: z.enum([
    'ar',
    'ar_EG',
    'ar_AE',
    'ar_LB',
    'ar_MA',
    'ar_QA',
    'en',
    'en_GB',
    'en_US',
    'en_AE',
    'en_AU',
    'en_CA',
    'en_GH',
    'en_IE',
    'en_IN',
    'en_JM',
    'en_MY',
    'en_NZ',
    'en_QA',
    'en_SG',
    'en_UG',
    'en_ZA',
    'pt_BR',
    'pt_PT',
    'es',
    'es_AR',
    'es_CL',
    'es_CO',
    'es_CR',
    'es_DO',
    'es_EC',
    'es_HN',
    'es_MX',
    'es_PA',
    'es_PE',
    'es_ES',
    'es_UY',
  ]),
});

export const templateSubmission = z.object({
  messages: z
    .array(
      z.object({
        id: z.string().trim().min(1),
        message_status: z.literal('accepted').optional(),
      })
    )
    .length(1),
});

export async function linkedWhatsAppIdentity(store: HarnessStore, wallet: CustomerWalletRecord) {
  const phone = addressedPhone(wallet.whatsappUserId);
  if (!phone || !wallet.whatsappUserId) return null;
  const [identity, alternate] = await Promise.all([
    store.getActiveChannelIdentity('whatsapp', wallet.whatsappUserId),
    store.getCustomerWalletByWhatsApp(wallet.whatsappUserId === phone ? '+' + phone : phone),
  ]);
  if (
    !identity?.isActiveWorkspace ||
    identity.userId !== wallet.customerId ||
    identity.workspaceId !== wallet.workspaceId ||
    (alternate && alternate.customerId !== wallet.customerId)
  )
    return null;
  return identity;
}

export async function linkedWhatsAppRecipient(store: HarnessStore, wallet: CustomerWalletRecord) {
  const identity = await linkedWhatsAppIdentity(store, wallet);
  return identity && !identity.optedOutAt ? addressedPhone(identity.externalUserId) : null;
}

export const META_WINDOW_EXPIRED_CODE = 131047;
export type ReceiptChannel = {
  kind: 'chat' | 'template';
  to: string;
  locale: ReturnType<typeof resolveLanguageCode>;
  /** They asked for receipts before this happened, so a template may start the conversation. */
  consented: boolean;
};

const CHAT_WINDOW_MS = 24 * 60 * 60_000 - 60_000;

export async function receiptChannel(
  store: HarnessStore,
  wallet: CustomerWalletRecord | undefined | null,
  to: string,
  now: Date,
  occurredAt = now.toISOString()
): Promise<ReceiptChannel | null> {
  if (
    !wallet?.stellarDeployed ||
    !wallet.whatsappUserId ||
    addressedPhone(wallet.whatsappUserId) !== addressedPhone(to)
  )
    return null;
  const identity = await linkedWhatsAppIdentity(store, wallet);
  if (!identity || identity.optedOutAt) return null;
  const { receiptOptIn, receiptChoiceAt, lastInboundAt } = identity;
  if (receiptChoiceAt && !receiptOptIn) return null;
  const happenedAt = Date.parse(occurredAt);
  const consented = receiptChoiceAt !== null && Date.parse(receiptChoiceAt) <= happenedAt;
  const age = lastInboundAt ? now.getTime() - Date.parse(lastInboundAt) : Infinity;
  const open = age >= 0 && age < CHAT_WINDOW_MS;
  const recent = now.getTime() - happenedAt < CHAT_WINDOW_MS;
  if (!consented && !(open && recent)) return null;
  return {
    kind: open ? 'chat' : 'template',
    to: addressedPhone(to)!,
    locale: resolveLanguageCode(wallet.locale, 'es'),
    consented,
  };
}

export const UNCONFIRMED_RECEIPT = 'WHATSAPP_ACTIVITY_UNCONFIRMED';
export async function receiptHandoff(
  send: Promise<SendWhatsAppCloudReplyResult>
): Promise<SendWhatsAppCloudReplyResult> {
  const result = await send.catch(() => null);
  if (result && !result.ok) return result;
  const messageId =
    result?.messageId?.trim() || extractWhatsAppMessageId(result?.responseBody)?.trim();
  if (result && messageId) return { ...result, messageId };
  return { ok: false, status: 502, error: UNCONFIRMED_RECEIPT };
}

export async function sendActivityReceipt(
  channel: ReceiptChannel,
  input: Parameters<typeof sendWhatsAppTextReceipt>[0],
  options: {
    text?: typeof sendWhatsAppTextReceipt;
    template?: string;
    at: Date;
  }
): Promise<SendWhatsAppCloudReplyResult> {
  if (channel.kind === 'chat') {
    const result = await receiptHandoff(
      (options.text ?? sendWhatsAppTextReceipt)({ ...input, to: channel.to })
    );
    if (result.ok || !channel.consented || result.classification?.code !== META_WINDOW_EXPIRED_CODE)
      return result;
  }
  const name = templateConfig.shape.template.safeParse(options.template);
  if (!name.success) return { ok: false, status: 503, error: 'WHATSAPP_TEMPLATE_UNAVAILABLE' };
  const { config, callbackData, fetchImpl } = input;
  const timestamp = options.at.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  return receiptHandoff(
    sendWhatsAppTemplateMessage(
      {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: channel.to,
        type: 'template',
        template: {
          name: name.data,
          language: { code: channel.locale === 'pt' ? 'pt_BR' : channel.locale },
          components: [{ type: 'body', parameters: [{ type: 'text', text: timestamp }] }],
        },
      },
      {
        callbackData,
        fetchImpl,
        phoneNumberId: config.whatsappPhoneNumberId,
        accessToken: config.whatsappAccessToken,
      }
    )
  );
}
