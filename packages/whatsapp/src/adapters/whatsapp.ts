import { parseWalletFlow } from '../payment-flow';
import type { WhatsAppStatusEvent } from '../replay';
import { getMessages, SUPPORTED_LANGUAGE_CODES } from '@stellar-whatsapp/i18n';
import {
  buildPasilloFlowInteractivePayload,
  type BuildPasilloFlowInteractivePayloadInput,
  WHATSAPP_META_LIMITS,
  type WhatsAppFlowInteractivePayload,
  type WhatsAppListMenuSpec,
  type WhatsAppTemplatePayload,
} from '../catalog';
import {
  classifyWhatsAppDeliveryError,
  type WhatsAppDeliveryErrorClassification,
} from '../delivery-errors';
import {
  formatWhatsAppMarkdown,
  splitWhatsAppMessage,
  stripDuplicateCtaUrlFromText,
  waBold,
} from '../formatting';
import type {
  ChannelAdapterConfig,
  ChannelAttachment,
  ChannelParsedWebhook,
  ChannelUiAdapter,
  ChannelWebhookVerificationResult,
  InboundChannelMessage,
  OutboundChannelReply,
  SharedContact,
  UnreadableMessage,
} from '../types';
import { computeHmacSha256Hex, constantTimeEqualString } from './crypto';

export const WHATSAPP_MAX_REPLY_BUTTONS = 3;
export const WHATSAPP_MAX_BUTTON_LABEL_LENGTH = 20;
export const DEFAULT_WHATSAPP_GRAPH_API_VERSION = 'v25.0';
const MAX_CLOCK_SKEW_SECONDS = 300;

export interface WhatsAppInteractiveReplyPayload {
  readonly messaging_product: 'whatsapp';
  readonly recipient_type?: 'individual';
  readonly to: string;
  readonly type: 'text' | 'interactive' | 'image' | 'template';
  readonly text?: { readonly body: string; readonly preview_url?: boolean };
  readonly image?:
    | { readonly link: string; readonly caption?: string }
    | { readonly id: string; readonly caption?: string };
  readonly template?: WhatsAppTemplatePayload['template'];
  readonly interactive?:
    | {
        readonly type: 'cta_url';
        readonly header?: { readonly type: 'text'; readonly text: string };
        readonly body: { readonly text: string };
        readonly footer?: { readonly text: string };
        readonly action: {
          readonly name: 'cta_url';
          readonly parameters: { readonly display_text: string; readonly url: string };
        };
      }
    | {
        readonly type: 'button';
        readonly header?: { readonly type: 'text'; readonly text: string };
        readonly body: { readonly text: string };
        readonly footer?: { readonly text: string };
        readonly action: {
          readonly buttons: ReadonlyArray<{
            readonly type: 'reply';
            readonly reply: { readonly id: string; readonly title: string };
          }>;
        };
      }
    | {
        readonly type: 'list';
        readonly header?: { readonly type: 'text'; readonly text: string };
        readonly body: { readonly text: string };
        readonly footer?: { readonly text: string };
        readonly action: {
          readonly button: string;
          readonly sections: ReadonlyArray<{
            readonly title: string;
            readonly rows: ReadonlyArray<{
              readonly id: string;
              readonly title: string;
              readonly description?: string;
            }>;
          }>;
        };
      }
    | WhatsAppFlowInteractivePayload['interactive'];
}

interface WhatsAppWebhookContact {
  wa_id?: string;
  profile?: { name?: string };
}

interface WhatsAppWebhookMessage {
  id?: string;
  from?: string;
  from_user_id?: string;
  timestamp?: string;
  type?: string;
  text?: { body?: string };
  interactive?: {
    type?: string;
    button_reply?: { id?: string; title?: string };
    list_reply?: { id?: string; title?: string; description?: string };
    nfm_reply?: { response_json?: string; body?: string; name?: string };
  };
  audio?: { id?: string; mime_type?: string; voice?: boolean };
  voice?: { id?: string; mime_type?: string };
  image?: { id?: string; caption?: string; mime_type?: string };
  document?: { id?: string; caption?: string; filename?: string; mime_type?: string };
  contacts?: unknown;
}

interface WhatsAppWebhookBody {
  entry?: Array<{
    changes?: Array<{
      value?: {
        metadata?: { phone_number_id?: string };
        contacts?: WhatsAppWebhookContact[];
        messages?: WhatsAppWebhookMessage[];
        statuses?: WhatsAppStatusEvent[];
      };
    }>;
  }>;
}

export type ParseAllInboundMessagesResult =
  | {
      readonly ok: true;
      readonly messages: readonly InboundChannelMessage[];
      readonly statuses?: readonly WhatsAppStatusEvent[];
    }
  | { readonly ok: false; readonly reason: 'invalid_json' };

export type WhatsAppParsedWebhookBatch =
  | { readonly kind: 'challenge'; readonly response: Response }
  | {
      readonly kind: 'messages';
      readonly messages: readonly InboundChannelMessage[];
      readonly statuses?: readonly WhatsAppStatusEvent[];
    }
  | { readonly kind: 'ignored'; readonly reason: string };

export interface WhatsAppChannelUiAdapter extends ChannelUiAdapter<WhatsAppInteractiveReplyPayload> {
  renderFollowUps(reply: OutboundChannelReply): readonly WhatsAppInteractiveReplyPayload[];
  parseInboundMessages(
    request: Request,
    rawBody: string,
    config: ChannelAdapterConfig
  ): Promise<WhatsAppParsedWebhookBatch>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const wasForwarded = (raw: Record<string, unknown>) =>
  isRecord(raw.context) && Boolean(raw.context.forwarded || raw.context.frequently_forwarded);

/**
 * Whether the sender typed, tapped or spoke everything in a message. A forwarded message, a photo, a
 * file and a contact card hold what somebody else wrote. Text that was copied and pasted cannot be
 * told apart from typed text.
 */
export function isInOwnWords({ raw, attachments }: InboundChannelMessage): boolean {
  return (
    isRecord(raw) &&
    typeof raw.type === 'string' &&
    ['text', 'interactive', 'audio'].includes(raw.type) &&
    !wasForwarded(raw) &&
    attachments.every(({ isVoiceNote }) => isVoiceNote === true)
  );
}

export function walletLoginLocale(message: InboundChannelMessage) {
  const raw = message.raw;
  if (
    !isRecord(raw) ||
    raw.type !== 'text' ||
    !isRecord(raw.text) ||
    raw.text.body !== message.text ||
    raw.id !== message.externalMessageId ||
    !raw.timestamp ||
    raw.interactive ||
    message.attachments.length ||
    wasForwarded(raw)
  )
    return undefined;
  return SUPPORTED_LANGUAGE_CODES.find((locale) => message.text === `Pasillo login ${locale}`);
}

function collectRawWhatsAppMessages(
  payload: unknown,
  statuses?: WhatsAppStatusEvent[]
): ReadonlyArray<{
  readonly msg: WhatsAppWebhookMessage;
  readonly receivingPhoneNumberId?: string;
  readonly contacts: readonly WhatsAppWebhookContact[] | undefined;
}> {
  if (!isRecord(payload) || !Array.isArray(payload.entry)) {
    return [];
  }

  const collected: Array<{
    readonly msg: WhatsAppWebhookMessage;
    readonly receivingPhoneNumberId?: string;
    readonly contacts: readonly WhatsAppWebhookContact[] | undefined;
  }> = [];

  for (const entry of payload.entry) {
    if (!isRecord(entry) || !Array.isArray(entry.changes)) continue;
    for (const change of entry.changes) {
      if (!isRecord(change) || !isRecord(change.value)) continue;
      const value = change.value as NonNullable<
        NonNullable<NonNullable<WhatsAppWebhookBody['entry']>[number]['changes']>[number]['value']
      >;
      if (statuses && Array.isArray(value.statuses)) {
        for (const row of value.statuses) {
          if (
            !isRecord(row) ||
            !['sent', 'delivered', 'read', 'failed', 'deleted'].includes(row.status)
          )
            continue;
          statuses.push({
            id: row.id,
            status: row.status,
            timestamp: row.timestamp,
            ...(typeof row['recipient_id'] === 'string' && row['recipient_id'].length <= 128
              ? { recipientId: row['recipient_id'] }
              : {}),
            ...(typeof row['biz_opaque_callback_data'] === 'string' &&
            row['biz_opaque_callback_data'].length <= 512
              ? { callbackData: row['biz_opaque_callback_data'] }
              : {}),
            receivingPhoneNumberId: value.metadata?.phone_number_id,
          });
        }
      }
      if (!Array.isArray(value.messages)) continue;
      const contacts = Array.isArray(value.contacts) ? value.contacts : undefined;
      for (const msg of value.messages) {
        if (!isRecord(msg)) continue;
        collected.push({
          msg: msg as WhatsAppWebhookMessage,
          contacts,
          receivingPhoneNumberId: value.metadata?.phone_number_id,
        });
      }
    }
  }

  return collected;
}

/**
 * WhatsApp's id is the account that would be paid, so it counts only when it agrees with the number
 * people see. A forged card can show one number and carry another.
 */
function cardPhone(entry: unknown): string | undefined {
  if (!isRecord(entry)) return undefined;
  const shown = typeof entry.phone === 'string' ? entry.phone.trim() : '';
  const id = typeof entry.wa_id === 'string' ? entry.wa_id : '';
  const international = /^(?:\+|00)/.test(shown);
  const digits = shown.replace(/\D/g, '').replace(/^0+/, '');
  const agrees =
    !digits ||
    (digits.slice(-7) === id.slice(-7) &&
      (!international || digits.slice(0, 2) === id.slice(0, 2)));
  const phone = id ? (agrees ? id : '') : international ? digits : '';
  return /^[1-9]\d{6,14}$/.test(phone) ? '+' + phone : undefined;
}

function readSharedContacts(cards: unknown): SharedContact[] {
  if (!Array.isArray(cards)) return [];
  return cards.filter(isRecord).map((card) => {
    const name = isRecord(card.name) ? card.name.formatted_name : undefined;
    const phones = Array.isArray(card.phones) ? card.phones.map(cardPhone) : [];
    return {
      name:
        typeof name === 'string'
          ? name
              .replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ')
              .trim()
              .slice(0, 80)
          : '',
      phones: [...new Set(phones.filter((phone) => phone !== undefined))],
    };
  });
}

function unreadableMessage(type: string | undefined): UnreadableMessage {
  switch (type) {
    case 'sticker':
    case 'location':
    case 'video':
      return type;
    case 'contacts':
      return 'contact';
    default:
      return 'other';
  }
}

function toInboundChannelMessage(
  msg: WhatsAppWebhookMessage,
  contacts: readonly WhatsAppWebhookContact[] | undefined
): InboundChannelMessage | null {
  const senderId = msg.from || msg.from_user_id;
  if (!senderId || typeof msg.id !== 'string' || !msg.id.trim()) {
    return null;
  }
  // The customer said nothing: one marks a message, the other reports a changed number.
  if (msg.type === 'reaction' || msg.type === 'system') return null;

  const attachments: ChannelAttachment[] = [];
  let text = msg.text?.body ?? '';
  let interactiveActionId: string | undefined;
  let walletDraft: InboundChannelMessage['walletDraft'];

  if (msg.interactive?.button_reply) {
    interactiveActionId = msg.interactive.button_reply.id;
    text = msg.interactive.button_reply.title ?? msg.interactive.button_reply.id ?? '';
  } else if (msg.interactive?.list_reply) {
    interactiveActionId = msg.interactive.list_reply.id;
    text = msg.interactive.list_reply.title ?? msg.interactive.list_reply.id ?? '';
  } else if (msg.interactive?.nfm_reply) {
    interactiveActionId = 'nfm_reply';
    walletDraft = parseWalletFlow(msg.interactive.nfm_reply.response_json);
    text = walletDraft?.kind === 'swap' ? 'Pasillo FX' : 'Pasillo';
  }
  if (msg.audio) {
    attachments.push({
      kind: 'audio',
      ...(msg.audio.id ? { mediaId: msg.audio.id } : {}),
      ...(msg.audio.mime_type ? { mimeType: msg.audio.mime_type } : {}),
      ...(msg.audio.voice !== undefined ? { isVoiceNote: msg.audio.voice } : {}),
    });
  } else if (msg.voice) {
    attachments.push({
      kind: 'audio',
      ...(msg.voice.id ? { mediaId: msg.voice.id } : {}),
      ...(msg.voice.mime_type ? { mimeType: msg.voice.mime_type } : {}),
      isVoiceNote: true,
    });
  }
  if (msg.image) {
    attachments.push({
      kind: 'image',
      ...(msg.image.id ? { mediaId: msg.image.id } : {}),
      ...(msg.image.mime_type ? { mimeType: msg.image.mime_type } : {}),
    });
    if (!text && msg.image.caption) text = msg.image.caption;
  }
  if (msg.document) {
    const isPdf =
      msg.document.mime_type === 'application/pdf' ||
      (msg.document.filename?.toLowerCase().endsWith('.pdf') ?? false);
    attachments.push({
      kind: isPdf ? 'pdf' : 'file',
      ...(msg.document.id ? { mediaId: msg.document.id } : {}),
      ...(msg.document.mime_type ? { mimeType: msg.document.mime_type } : {}),
      ...(msg.document.filename ? { filename: msg.document.filename } : {}),
    });
    if (!text && msg.document.caption) text = msg.document.caption;
  }

  const sharedContacts = readSharedContacts(msg.contacts);
  const reachable = sharedContacts.some((contact) => contact.phones.length);
  const readable = text.trim() || attachments.length || reachable || walletDraft !== undefined;

  const contactName = contacts?.find((c) => c.wa_id === senderId)?.profile?.name;
  const timestamp = msg.timestamp
    ? new Date(Number.parseInt(msg.timestamp, 10) * 1000).toISOString()
    : new Date().toISOString();

  return {
    channel: 'whatsapp',
    externalUserId: senderId,
    externalMessageId: msg.id,
    threadId: senderId,
    displayName: contactName,
    text,
    ...(interactiveActionId ? { interactiveActionId } : {}),
    ...(walletDraft !== undefined ? { walletDraft } : {}),
    attachments,
    ...(reachable ? { sharedContacts } : {}),
    ...(readable ? {} : { unreadable: unreadableMessage(msg.type) }),
    timestamp,
    raw: msg,
  };
}

export function extractInboundMessages(
  payload: unknown,
  statuses?: WhatsAppStatusEvent[]
): InboundChannelMessage[] {
  const rawMessages = collectRawWhatsAppMessages(payload, statuses);
  const messages: InboundChannelMessage[] = [];
  for (let i = 0; i < rawMessages.length; i += 1) {
    const entry = rawMessages[i]!;
    const inbound = toInboundChannelMessage(entry.msg, entry.contacts);
    if (inbound)
      messages.push(
        entry.receivingPhoneNumberId
          ? { ...inbound, receivingPhoneNumberId: entry.receivingPhoneNumberId }
          : inbound
      );
  }
  return messages;
}

export function parseAllInboundMessages(rawBody: string): ParseAllInboundMessagesResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return { ok: false, reason: 'invalid_json' };
  }
  const statuses: WhatsAppStatusEvent[] = [];
  const messages = extractInboundMessages(parsed, statuses);
  return { ok: true, messages, ...(statuses.length ? { statuses } : {}) };
}

export function truncateWhatsAppLabel(label: string): string {
  const cleaned = label.trim();
  if (cleaned.length <= WHATSAPP_MAX_BUTTON_LABEL_LENGTH) {
    return cleaned;
  }
  return `${cleaned.slice(0, WHATSAPP_MAX_BUTTON_LABEL_LENGTH - 1).trimEnd()}…`;
}

export async function signWhatsAppPayload(rawBody: string, appSecret: string): Promise<string> {
  const hex = await computeHmacSha256Hex(appSecret, rawBody);
  return `sha256=${hex}`;
}

export const whatsappAdapter: WhatsAppChannelUiAdapter = {
  channel: 'whatsapp',

  async verifyRequest(
    request: Request,
    rawBody: string,
    config: ChannelAdapterConfig
  ): Promise<ChannelWebhookVerificationResult> {
    if (request.method.toUpperCase() === 'GET') {
      const url = new URL(request.url);
      const mode = url.searchParams.get('hub.mode');
      const token = url.searchParams.get('hub.verify_token');
      const expected = config.whatsappVerifyToken;
      if (!expected) {
        return { ok: false, status: 403, reason: 'missing_whatsapp_verify_token' };
      }
      if (mode !== 'subscribe' || !token || !constantTimeEqualString(token, expected)) {
        return { ok: false, status: 403, reason: 'invalid_verify_token' };
      }
      return { ok: true };
    }

    const secret = config.whatsappAppSecret;
    if (!secret) {
      return { ok: false, status: 401, reason: 'missing_whatsapp_app_secret' };
    }
    const header = request.headers.get('x-hub-signature-256');
    if (!header || !header.startsWith('sha256=')) {
      return { ok: false, status: 401, reason: 'missing_signature_header' };
    }
    const expected = await signWhatsAppPayload(rawBody, secret);
    if (!constantTimeEqualString(header.toLowerCase(), expected.toLowerCase())) {
      return { ok: false, status: 401, reason: 'signature_mismatch' };
    }

    if (config.replayToleranceSeconds !== undefined && config.replayToleranceSeconds > 0) {
      let parsedBody: unknown;
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        return { ok: false, status: 400, reason: 'invalid_json_payload' };
      }
      const nowSeconds = config.nowSeconds ?? Math.floor(Date.now() / 1000);
      const statuses: WhatsAppStatusEvent[] = [];
      const messages = collectRawWhatsAppMessages(parsedBody, statuses);
      const configured = config.whatsappPhoneNumberId?.trim();
      if (
        configured &&
        [...messages, ...statuses].some(
          (entry) =>
            entry.receivingPhoneNumberId !== undefined &&
            entry.receivingPhoneNumberId !== configured
        )
      ) {
        return { ok: false, status: 403, reason: 'wrong_receiving_account' };
      }
      for (const msg of [...messages.map((entry) => entry.msg), ...statuses]) {
        if (typeof msg.id !== 'string' || !msg.id.trim() || msg.id.length > 512)
          return { ok: false, status: 400, reason: 'missing_or_invalid_id' };
        const stamped =
          typeof msg.timestamp === 'string' && /^\d{1,12}$/.test(msg.timestamp)
            ? Number(msg.timestamp)
            : Number.NaN;
        if (!Number.isFinite(stamped) || stamped <= 0) {
          return { ok: false, status: 401, reason: 'missing_or_invalid_timestamp' };
        }
        if (stamped - nowSeconds > MAX_CLOCK_SKEW_SECONDS) {
          return { ok: false, status: 401, reason: 'future_webhook_timestamp' };
        }
        if (nowSeconds - stamped > config.replayToleranceSeconds) {
          return { ok: false, status: 401, reason: 'stale_webhook_timestamp' };
        }
      }
    }
    return { ok: true };
  },

  async parseInboundMessages(
    request: Request,
    rawBody: string
  ): Promise<WhatsAppParsedWebhookBatch> {
    if (request.method.toUpperCase() === 'GET') {
      const url = new URL(request.url);
      const challenge = url.searchParams.get('hub.challenge') ?? '';
      return {
        kind: 'challenge',
        response: new Response(challenge, {
          status: 200,
          headers: { 'content-type': 'text/plain; charset=utf-8' },
        }),
      };
    }

    const parsed = parseAllInboundMessages(rawBody);
    if (!parsed.ok) {
      return { kind: 'ignored', reason: 'invalid_json' };
    }
    if (parsed.messages.length === 0 && !parsed.statuses?.length) {
      return { kind: 'ignored', reason: 'no_inbound_message' };
    }

    return {
      kind: 'messages',
      messages: parsed.messages,
      statuses: parsed.statuses,
    };
  },

  async parseWebhook(
    request: Request,
    rawBody: string,
    config: ChannelAdapterConfig
  ): Promise<ChannelParsedWebhook> {
    const batch = await whatsappAdapter.parseInboundMessages(request, rawBody, config);
    if (batch.kind === 'challenge') {
      return batch;
    }
    if (batch.kind === 'ignored') {
      return batch;
    }
    if (!batch.messages.length) return { kind: 'ignored', reason: 'no_inbound_message' };
    return {
      kind: 'message',
      message: batch.messages[0]!,
    };
  },

  renderFollowUps(reply) {
    const { channel, threadId, locale } = reply;
    const cards = reply.cards?.slice(1) ?? [];
    const texts = reply.followUpTexts ?? [];
    return [
      ...cards.map((card) =>
        whatsappAdapter.renderReply({ channel, threadId, locale, text: card.body, card })
      ),
      ...texts.map((text) => whatsappAdapter.renderReply({ channel, threadId, locale, text })),
    ];
  },

  renderReply(reply: OutboundChannelReply): WhatsAppInteractiveReplyPayload {
    if (reply.templatePayload) {
      return {
        ...reply.templatePayload,
        to: reply.templatePayload.to.trim() || reply.threadId,
      };
    }

    if (reply.flowLaunch) {
      return buildPasilloFlowInteractivePayload({
        to: reply.threadId,
        flowKey: reply.flowLaunch.flowKey,
        flowId: reply.flowLaunch.flowId,
        flowToken: reply.flowLaunch.flowToken,
        locale: reply.flowLaunch.locale ?? reply.locale,
        mode: reply.flowLaunch.mode,
        initialScreenData: reply.flowLaunch.initialScreenData,
      });
    }

    const imageUrl = reply.imageUrl?.trim();
    const imageMediaId = reply.imageMediaId?.trim();
    if (imageUrl || imageMediaId) {
      const rawCaption = reply.imageCaption ?? reply.text;
      const formattedCaption = rawCaption
        ? formatWhatsAppMarkdown(rawCaption).slice(0, WHATSAPP_META_LIMITS.maxBodyChars)
        : '';
      return {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: reply.threadId,
        type: 'image',
        image: imageMediaId
          ? {
              id: imageMediaId,
              ...(formattedCaption ? { caption: formattedCaption } : {}),
            }
          : {
              link: imageUrl!,
              ...(formattedCaption ? { caption: formattedCaption } : {}),
            },
      };
    }

    if (reply.listMenu) {
      return renderWhatsAppListMenuPayload(reply.threadId, reply.listMenu);
    }

    const primaryCard = reply.card ?? reply.cards?.[0];
    const actions = primaryCard?.actions ?? [];
    const urlAction = actions.find((action) => action.kind === 'url');

    if (primaryCard && urlAction && urlAction.kind === 'url') {
      const fieldsText = (primaryCard.fields ?? [])
        .map((field) => `${field.label}: ${waBold(field.value)}`)
        .join('\n');
      const cleanedCardBody = stripDuplicateCtaUrlFromText(
        formatWhatsAppMarkdown(primaryCard.body),
        urlAction.url
      );
      const cleanedReplyText = stripDuplicateCtaUrlFromText(
        formatWhatsAppMarkdown(reply.text),
        urlAction.url
      );
      const bodyText =
        [cleanedCardBody, fieldsText].filter(Boolean).join('\n\n') || cleanedReplyText;
      const defaultFooter = getMessages(reply.locale ?? primaryCard.locale, 'es').whatsapp
        .ctaFooter;
      const footerText = (primaryCard.footer ?? defaultFooter).slice(
        0,
        WHATSAPP_META_LIMITS.maxFooterChars
      );
      return {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: reply.threadId,
        type: 'interactive',
        interactive: {
          type: 'cta_url',
          header: {
            type: 'text',
            text: primaryCard.title.slice(0, WHATSAPP_META_LIMITS.maxHeaderChars),
          },
          body: { text: bodyText.slice(0, WHATSAPP_META_LIMITS.maxBodyChars) },
          ...(footerText ? { footer: { text: footerText } } : {}),
          action: {
            name: 'cta_url',
            parameters: {
              display_text: truncateWhatsAppLabel(urlAction.label),
              url: urlAction.url,
            },
          },
        },
      };
    }

    const replyActions = actions
      .filter(
        (action): action is Extract<typeof action, { kind: 'reply' }> => action.kind === 'reply'
      )
      .slice(0, WHATSAPP_MAX_REPLY_BUTTONS);

    if (primaryCard && replyActions.length > 0) {
      const fieldsText = (primaryCard.fields ?? [])
        .map((field) => `${field.label}: ${waBold(field.value)}`)
        .join('\n');
      const formattedCardBody = formatWhatsAppMarkdown(primaryCard.body || reply.text);
      const bodyText = [formattedCardBody, fieldsText].filter(Boolean).join('\n\n');
      const footerText = primaryCard.footer?.slice(0, WHATSAPP_META_LIMITS.maxFooterChars);
      return {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: reply.threadId,
        type: 'interactive',
        interactive: {
          type: 'button',
          header: {
            type: 'text',
            text: primaryCard.title.slice(0, WHATSAPP_META_LIMITS.maxHeaderChars),
          },
          body: { text: bodyText.slice(0, WHATSAPP_META_LIMITS.maxBodyChars) },
          ...(footerText ? { footer: { text: footerText } } : {}),
          action: {
            buttons: replyActions.map((action) => ({
              type: 'reply',
              reply: {
                id: action.id.slice(0, 256),
                title: truncateWhatsAppLabel(action.label),
              },
            })),
          },
        },
      };
    }

    const formattedText = /^https:\/\/\S+$/.test(reply.text)
      ? reply.text
      : formatWhatsAppMarkdown(reply.text);
    return {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: reply.threadId,
      type: 'text',
      text: { body: formattedText.slice(0, 4096), preview_url: false },
    };
  },
};

export function renderWhatsAppListMenuPayload(
  to: string,
  menu: WhatsAppListMenuSpec
): WhatsAppInteractiveReplyPayload {
  let remainingRows: number = WHATSAPP_META_LIMITS.maxListRowsTotal;
  const sections = menu.sections
    .slice(0, WHATSAPP_META_LIMITS.maxListSections)
    .map((section) => {
      const rows = section.rows.slice(0, remainingRows).map((row) => {
        const entry: { id: string; title: string; description?: string } = {
          id: row.id.slice(0, WHATSAPP_META_LIMITS.maxListRowIdChars),
          title: row.title.slice(0, WHATSAPP_META_LIMITS.maxListRowTitleChars),
        };
        if (row.description) {
          entry.description = row.description.slice(
            0,
            WHATSAPP_META_LIMITS.maxListRowDescriptionChars
          );
        }
        return entry;
      });
      remainingRows = Math.max(0, remainingRows - rows.length);
      return {
        title: section.title.slice(0, WHATSAPP_META_LIMITS.maxListSectionTitleChars),
        rows,
      };
    })
    .filter((section) => section.rows.length > 0);

  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'interactive',
    interactive: {
      type: 'list',
      ...(menu.header
        ? {
            header: {
              type: 'text',
              text: menu.header.slice(0, WHATSAPP_META_LIMITS.maxHeaderChars),
            },
          }
        : {}),
      body: { text: formatWhatsAppMarkdown(menu.body).slice(0, WHATSAPP_META_LIMITS.maxBodyChars) },
      ...(menu.footer
        ? {
            footer: {
              text: menu.footer.slice(0, WHATSAPP_META_LIMITS.maxFooterChars),
            },
          }
        : {}),
      action: {
        button: truncateWhatsAppLabel(menu.buttonText),
        sections,
      },
    },
  };
}

export interface SendWhatsAppCloudReplyOptions {
  readonly callbackData?: string;
  readonly accessToken?: string;
  readonly phoneNumberId?: string;
  readonly whatsappAccessToken?: string;
  readonly whatsappPhoneNumberId?: string;
  readonly apiVersion?: string;
  readonly fetchImpl?: typeof fetch;
}

export type SendWhatsAppCloudReplyResult =
  | {
      readonly ok: true;
      readonly status: number;
      readonly messageId?: string;
      readonly responseBody: unknown;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly error: string;
      readonly classification?: WhatsAppDeliveryErrorClassification;
    };

export interface SendWhatsAppTextReceiptInput {
  readonly callbackData?: string;
  readonly to: string;
  readonly body: string;
  readonly config: ChannelAdapterConfig;
  readonly apiVersion?: string;
  readonly fetchImpl?: typeof fetch;
}

export function extractWhatsAppMessageId(responseBody: unknown): string | undefined {
  if (typeof responseBody !== 'object' || responseBody === null) return undefined;
  if (!('messages' in responseBody) || !Array.isArray(responseBody.messages)) return undefined;
  const first: unknown = responseBody.messages[0];
  if (typeof first !== 'object' || first === null || !('id' in first)) return undefined;
  return typeof first.id === 'string' && first.id.length > 0 ? first.id : undefined;
}

async function postWhatsAppGraphJson(
  payload: unknown,
  options: SendWhatsAppCloudReplyOptions
): Promise<SendWhatsAppCloudReplyResult> {
  const accessToken = (options.accessToken ?? options.whatsappAccessToken)?.trim();
  const phoneNumberId = (options.phoneNumberId ?? options.whatsappPhoneNumberId)?.trim();
  if (!accessToken || !phoneNumberId) {
    return {
      ok: false,
      status: 503,
      error: 'WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID are required for live delivery.',
    };
  }

  const apiVersion = options.apiVersion?.trim() || DEFAULT_WHATSAPP_GRAPH_API_VERSION;
  const fetchImpl: typeof fetch =
    options.fetchImpl ?? (((input, init) => globalThis.fetch(input, init)) as typeof fetch);
  const endpoint = `https://graph.facebook.com/${encodeURIComponent(apiVersion)}/${encodeURIComponent(phoneNumberId)}/messages`;

  const response = await fetchImpl(endpoint, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${accessToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(
      options.callbackData && isRecord(payload)
        ? { ...payload, biz_opaque_callback_data: options.callbackData }
        : payload
    ),
  });

  const rawText = await response.text();
  let parsed: unknown = null;
  if (rawText) {
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = rawText;
    }
  }

  if (!response.ok) {
    const errorText = typeof parsed === 'string' ? parsed : JSON.stringify(parsed);
    return {
      ok: false,
      status: response.status,
      error: errorText,
      classification: classifyWhatsAppDeliveryError({
        status: response.status,
        error: errorText,
        responseBody: parsed,
      }),
    };
  }

  const messageId = extractWhatsAppMessageId(parsed);
  return {
    ok: true,
    status: response.status,
    ...(messageId ? { messageId } : {}),
    responseBody: parsed,
  };
}

export async function sendWhatsAppCloudReply(
  payload: WhatsAppInteractiveReplyPayload,
  options: SendWhatsAppCloudReplyOptions
): Promise<SendWhatsAppCloudReplyResult> {
  if (payload.type === 'text' && payload.text?.body && payload.text.body.length > 4096) {
    const chunks = splitWhatsAppMessage(payload.text.body, 4096);
    const sendChunkAt = async (index: number): Promise<SendWhatsAppCloudReplyResult> => {
      const chunk = chunks[index]!;
      const res = await postWhatsAppGraphJson(
        {
          ...payload,
          text: { body: chunk, preview_url: payload.text?.preview_url ?? false },
        },
        options
      );
      if (!res.ok || index + 1 >= chunks.length) return res;
      return sendChunkAt(index + 1);
    };
    return sendChunkAt(0);
  }
  return postWhatsAppGraphJson(payload, options);
}

export async function sendWhatsAppTypingAndReadReceipt(
  input: { readonly messageId: string },
  options: SendWhatsAppCloudReplyOptions
): Promise<SendWhatsAppCloudReplyResult> {
  const messageId = input.messageId.trim();
  if (!messageId) {
    return { ok: false, status: 400, error: 'messageId is required for read/typing feedback.' };
  }
  return postWhatsAppGraphJson(
    {
      messaging_product: 'whatsapp',
      status: 'read',
      message_id: messageId,
      typing_indicator: { type: 'text' },
    },
    options
  );
}

export async function sendWhatsAppReaction(
  input: { readonly to: string; readonly messageId: string; readonly emoji: string },
  options: SendWhatsAppCloudReplyOptions
): Promise<SendWhatsAppCloudReplyResult> {
  const to = input.to.trim();
  const messageId = input.messageId.trim();
  if (!to || !messageId) {
    return { ok: false, status: 400, error: 'to and messageId are required for reactions.' };
  }
  return postWhatsAppGraphJson(
    {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'reaction',
      reaction: { message_id: messageId, emoji: input.emoji },
    },
    options
  );
}

export async function sendWhatsAppTextReceipt(
  input: SendWhatsAppTextReceiptInput
): Promise<SendWhatsAppCloudReplyResult> {
  const to = input.to.trim();
  const body = formatWhatsAppMarkdown(input.body);
  if (!to || !body) {
    return {
      ok: false,
      status: 400,
      error: 'Both recipient "to" and message "body" are required for WhatsApp receipt delivery.',
    };
  }

  const payload: WhatsAppInteractiveReplyPayload = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'text',
    text: { body: body.slice(0, 4096), preview_url: false },
  };

  return sendWhatsAppCloudReply(payload, {
    callbackData: input.callbackData,
    accessToken: input.config.whatsappAccessToken,
    phoneNumberId: input.config.whatsappPhoneNumberId,
    apiVersion: input.apiVersion,
    fetchImpl: input.fetchImpl,
  });
}

export const sendWhatsAppReply = sendWhatsAppCloudReply;

export type SendWhatsAppImageMessageInput =
  | {
      readonly to: string;
      readonly link: string;
      readonly caption?: string;
    }
  | {
      readonly to: string;
      readonly mediaId: string;
      readonly caption?: string;
    }
  | {
      readonly to: string;
      readonly bytes: Uint8Array;
      readonly mimeType?: 'image/png' | 'image/jpeg' | 'image/webp';
      readonly filename?: string;
      readonly caption?: string;
    };

export async function sendWhatsAppImageMessage(
  input: SendWhatsAppImageMessageInput,
  options: SendWhatsAppCloudReplyOptions
): Promise<SendWhatsAppCloudReplyResult> {
  const to = input.to.trim();
  if (!to) {
    return {
      ok: false,
      status: 400,
      error: 'Recipient "to" is required for WhatsApp image delivery.',
    };
  }

  const caption = input.caption
    ? formatWhatsAppMarkdown(input.caption).slice(0, WHATSAPP_META_LIMITS.maxBodyChars)
    : undefined;

  if ('bytes' in input) {
    const upload = await uploadWhatsAppMediaBuffer(
      {
        bytes: input.bytes,
        mimeType: input.mimeType ?? 'image/png',
        filename: input.filename ?? 'pasillo-receipt.png',
      },
      options
    );
    if (!upload.ok) {
      return {
        ok: false,
        status: upload.status,
        error: upload.error,
      };
    }
    return postWhatsAppGraphJson(
      {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to,
        type: 'image',
        image: {
          id: upload.mediaId,
          ...(caption ? { caption } : {}),
        },
      },
      options
    );
  }

  if ('mediaId' in input) {
    const mediaId = input.mediaId.trim();
    if (!mediaId) {
      return {
        ok: false,
        status: 400,
        error: 'Image "mediaId" must be non-empty.',
      };
    }
    return postWhatsAppGraphJson(
      {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to,
        type: 'image',
        image: {
          id: mediaId,
          ...(caption ? { caption } : {}),
        },
      },
      options
    );
  }

  const link = input.link.trim();
  if (!link || !/^https:\/\//i.test(link)) {
    return {
      ok: false,
      status: 400,
      error: 'Image "link" must be a valid HTTPS URL.',
    };
  }

  return postWhatsAppGraphJson(
    {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'image',
      image: {
        link,
        ...(caption ? { caption } : {}),
      },
    },
    options
  );
}

export async function sendWhatsAppTemplateMessage(
  payload: WhatsAppTemplatePayload,
  options: SendWhatsAppCloudReplyOptions
): Promise<SendWhatsAppCloudReplyResult> {
  const to = payload.to.trim();
  const templateName = payload.template.name.trim();
  if (!to || !templateName) {
    return {
      ok: false,
      status: 400,
      error: 'Template message requires non-empty "to" and "template.name".',
    };
  }
  return postWhatsAppGraphJson(payload, options);
}

export type SendWhatsAppFlowMessageInput =
  | WhatsAppFlowInteractivePayload
  | BuildPasilloFlowInteractivePayloadInput;

export async function sendWhatsAppFlowMessage(
  input: SendWhatsAppFlowMessageInput,
  options: SendWhatsAppCloudReplyOptions
): Promise<SendWhatsAppCloudReplyResult> {
  let payload: WhatsAppFlowInteractivePayload;
  if ('messaging_product' in input) {
    if (!input.to.trim() || !input.interactive.action.parameters.flow_id.trim()) {
      return {
        ok: false,
        status: 400,
        error: 'Flow message requires non-empty "to" and "flow_id".',
      };
    }
    payload = input;
  } else {
    try {
      payload = buildPasilloFlowInteractivePayload(input);
    } catch (err) {
      return {
        ok: false,
        status: 400,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
  return postWhatsAppGraphJson(payload, options);
}

export type WhatsAppVoiceUploadMimeType = 'audio/ogg; codecs=opus' | 'audio/ogg' | 'audio/mpeg';
export type WhatsAppUploadMimeType =
  | WhatsAppVoiceUploadMimeType
  | 'image/png'
  | 'image/jpeg'
  | 'image/webp'
  | 'application/pdf';

export interface UploadWhatsAppMediaBufferInput {
  readonly bytes: Uint8Array;
  readonly mimeType: WhatsAppUploadMimeType;
  readonly filename?: string;
}

export type UploadWhatsAppMediaBufferResult =
  | {
      readonly ok: true;
      readonly status: number;
      readonly mediaId: string;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly error: string;
    };

export async function uploadWhatsAppMediaBuffer(
  input: UploadWhatsAppMediaBufferInput,
  options: SendWhatsAppCloudReplyOptions
): Promise<UploadWhatsAppMediaBufferResult> {
  const accessToken = (options.accessToken ?? options.whatsappAccessToken)?.trim();
  const phoneNumberId = (options.phoneNumberId ?? options.whatsappPhoneNumberId)?.trim();
  if (!accessToken || !phoneNumberId) {
    return {
      ok: false,
      status: 503,
      error: 'WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID are required for media upload.',
    };
  }

  if (input.bytes.byteLength === 0) {
    return {
      ok: false,
      status: 400,
      error: 'Media buffer must not be empty.',
    };
  }

  const copy = new Uint8Array(input.bytes.byteLength);
  copy.set(input.bytes);
  const filename = input.filename?.trim() || 'pasillo-reply.ogg';
  const form = new FormData();
  form.append('messaging_product', 'whatsapp');
  form.append('type', input.mimeType);
  form.append('file', new Blob([copy], { type: input.mimeType }), filename);

  const apiVersion = options.apiVersion?.trim() || DEFAULT_WHATSAPP_GRAPH_API_VERSION;
  const fetchImpl: typeof fetch =
    options.fetchImpl ?? (((u, init) => globalThis.fetch(u, init)) as typeof fetch);
  const endpoint = `https://graph.facebook.com/${encodeURIComponent(apiVersion)}/${encodeURIComponent(phoneNumberId)}/media`;

  const response = await fetchImpl(endpoint, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${accessToken}`,
    },
    body: form,
  });

  const rawText = await response.text();
  let parsed: unknown = null;
  if (rawText) {
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = rawText;
    }
  }

  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      error: typeof parsed === 'string' ? parsed : JSON.stringify(parsed),
    };
  }

  const mediaId =
    typeof parsed === 'object' &&
    parsed !== null &&
    'id' in parsed &&
    typeof parsed.id === 'string' &&
    parsed.id.trim().length > 0
      ? parsed.id.trim()
      : null;

  if (!mediaId) {
    return {
      ok: false,
      status: response.status,
      error: 'WhatsApp media upload did not return a media id.',
    };
  }

  return {
    ok: true,
    status: response.status,
    mediaId,
  };
}

export interface SendWhatsAppVoiceNoteInput {
  readonly to: string;
  readonly bytes: Uint8Array;
  readonly mimeType?: WhatsAppVoiceUploadMimeType;
  readonly filename?: string;
}

export async function sendWhatsAppVoiceNote(
  input: SendWhatsAppVoiceNoteInput,
  options: SendWhatsAppCloudReplyOptions
): Promise<SendWhatsAppCloudReplyResult> {
  const to = input.to.trim();
  if (!to) {
    return {
      ok: false,
      status: 400,
      error: 'Recipient "to" is required for WhatsApp voice note delivery.',
    };
  }

  const upload = await uploadWhatsAppMediaBuffer(
    {
      bytes: input.bytes,
      mimeType: input.mimeType ?? 'audio/ogg; codecs=opus',
      filename: input.filename,
    },
    options
  );
  if (!upload.ok) {
    return {
      ok: false,
      status: upload.status,
      error: upload.error,
    };
  }

  return postWhatsAppGraphJson(
    {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'audio',
      audio: {
        id: upload.mediaId,
        voice: true,
      },
    },
    options
  );
}
