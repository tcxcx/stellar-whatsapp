import type {
  ChannelAdapterConfig,
  ChannelAttachment,
  ChannelParsedWebhook,
  ChannelUiAdapter,
  ChannelWebhookVerificationResult,
  OutboundChannelReply,
} from '../types';
import { computeHmacSha256Hex, constantTimeEqualString } from './crypto';

export const WHATSAPP_MAX_REPLY_BUTTONS = 3;
export const WHATSAPP_MAX_BUTTON_LABEL_LENGTH = 20;

export interface WhatsAppInteractiveReplyPayload {
  readonly messaging_product: 'whatsapp';
  readonly to: string;
  readonly type: 'text' | 'interactive';
  readonly text?: { readonly body: string };
  readonly interactive?:
    | {
        readonly type: 'cta_url';
        readonly header?: { readonly type: 'text'; readonly text: string };
        readonly body: { readonly text: string };
        readonly action: {
          readonly name: 'cta_url';
          readonly parameters: { readonly display_text: string; readonly url: string };
        };
      }
    | {
        readonly type: 'button';
        readonly header?: { readonly type: 'text'; readonly text: string };
        readonly body: { readonly text: string };
        readonly action: {
          readonly buttons: ReadonlyArray<{
            readonly type: 'reply';
            readonly reply: { readonly id: string; readonly title: string };
          }>;
        };
      };
}

interface WhatsAppWebhookBody {
  entry?: Array<{
    changes?: Array<{
      value?: {
        contacts?: Array<{ wa_id?: string; profile?: { name?: string } }>;
        messages?: Array<{
          id?: string;
          from?: string;
          timestamp?: string;
          type?: string;
          text?: { body?: string };
          interactive?: {
            button_reply?: { id?: string; title?: string };
            list_reply?: { id?: string; title?: string };
          };
          audio?: { id?: string; mime_type?: string };
          image?: { id?: string; caption?: string; mime_type?: string };
          document?: { id?: string; caption?: string; filename?: string; mime_type?: string };
        }>;
      };
    }>;
  }>;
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

export const whatsappAdapter: ChannelUiAdapter<WhatsAppInteractiveReplyPayload> = {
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
      let parsedBody: WhatsAppWebhookBody;
      try {
        parsedBody = JSON.parse(rawBody) as WhatsAppWebhookBody;
      } catch {
        return { ok: false, status: 400, reason: 'invalid_json_payload' };
      }
      const msg = parsedBody.entry?.[0]?.changes?.[0]?.value?.messages?.[0];
      if (msg) {
        const stamped = msg.timestamp ? Number.parseInt(msg.timestamp, 10) : Number.NaN;
        if (!Number.isFinite(stamped) || stamped <= 0) {
          return { ok: false, status: 401, reason: 'missing_or_invalid_timestamp' };
        }
        const nowSeconds = config.nowSeconds ?? Math.floor(Date.now() / 1000);
        if (Math.abs(nowSeconds - stamped) > config.replayToleranceSeconds) {
          return { ok: false, status: 401, reason: 'stale_webhook_timestamp' };
        }
      }
    }
    return { ok: true };
  },

  async parseWebhook(request: Request, rawBody: string): Promise<ChannelParsedWebhook> {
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

    let parsed: WhatsAppWebhookBody;
    try {
      parsed = JSON.parse(rawBody) as WhatsAppWebhookBody;
    } catch {
      return { kind: 'ignored', reason: 'invalid_json' };
    }

    const value = parsed.entry?.[0]?.changes?.[0]?.value;
    const msg = value?.messages?.[0];
    if (!msg || !msg.from) {
      return { kind: 'ignored', reason: 'no_inbound_message' };
    }

    const attachments: ChannelAttachment[] = [];
    let text = msg.text?.body ?? '';

    if (msg.interactive?.button_reply) {
      text = msg.interactive.button_reply.title ?? msg.interactive.button_reply.id ?? '';
    } else if (msg.interactive?.list_reply) {
      text = msg.interactive.list_reply.title ?? msg.interactive.list_reply.id ?? '';
    }
    if (msg.audio) {
      attachments.push({ kind: 'audio', mimeType: msg.audio.mime_type });
    }
    if (msg.image) {
      attachments.push({ kind: 'image', mimeType: msg.image.mime_type });
      if (!text && msg.image.caption) text = msg.image.caption;
    }
    if (msg.document) {
      const isPdf =
        msg.document.mime_type === 'application/pdf' ||
        (msg.document.filename?.toLowerCase().endsWith('.pdf') ?? false);
      attachments.push({
        kind: isPdf ? 'pdf' : 'file',
        mimeType: msg.document.mime_type,
        filename: msg.document.filename,
      });
      if (!text && msg.document.caption) text = msg.document.caption;
    }

    const contactName = value?.contacts?.find((c) => c.wa_id === msg.from)?.profile?.name;
    const timestamp = msg.timestamp
      ? new Date(Number.parseInt(msg.timestamp, 10) * 1000).toISOString()
      : new Date().toISOString();

    return {
      kind: 'message',
      message: {
        channel: 'whatsapp',
        externalUserId: msg.from,
        externalMessageId: msg.id ?? `wa_${Date.now()}`,
        threadId: msg.from,
        displayName: contactName,
        text,
        attachments,
        timestamp,
        raw: msg,
      },
    };
  },

  renderReply(reply: OutboundChannelReply): WhatsAppInteractiveReplyPayload {
    const primaryCard = reply.card ?? reply.cards?.[0];
    const actions = primaryCard?.actions ?? [];
    const urlAction = actions.find((action) => action.kind === 'url');

    if (primaryCard && urlAction && urlAction.kind === 'url') {
      const fieldsText = (primaryCard.fields ?? [])
        .map((field) => `${field.label}: ${field.value}`)
        .join('\n');
      const bodyText = [primaryCard.body, fieldsText].filter(Boolean).join('\n\n') || reply.text;
      return {
        messaging_product: 'whatsapp',
        to: reply.threadId,
        type: 'interactive',
        interactive: {
          type: 'cta_url',
          header: { type: 'text', text: primaryCard.title.slice(0, 60) },
          body: { text: bodyText.slice(0, 1024) },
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
      return {
        messaging_product: 'whatsapp',
        to: reply.threadId,
        type: 'interactive',
        interactive: {
          type: 'button',
          header: { type: 'text', text: primaryCard.title.slice(0, 60) },
          body: { text: (primaryCard.body || reply.text).slice(0, 1024) },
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

    return {
      messaging_product: 'whatsapp',
      to: reply.threadId,
      type: 'text',
      text: { body: reply.text.slice(0, 4096) },
    };
  },
};

export interface SendWhatsAppCloudReplyOptions {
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
  | { readonly ok: false; readonly status: number; readonly error: string };

export interface SendWhatsAppTextReceiptInput {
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

export async function sendWhatsAppCloudReply(
  payload: WhatsAppInteractiveReplyPayload,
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

  const apiVersion = options.apiVersion?.trim() || 'v22.0';
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const endpoint = `https://graph.facebook.com/${encodeURIComponent(apiVersion)}/${encodeURIComponent(phoneNumberId)}/messages`;

  const response = await fetchImpl(endpoint, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${accessToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(payload),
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

  const messageId = extractWhatsAppMessageId(parsed);
  return {
    ok: true,
    status: response.status,
    ...(messageId ? { messageId } : {}),
    responseBody: parsed,
  };
}

export async function sendWhatsAppTextReceipt(
  input: SendWhatsAppTextReceiptInput
): Promise<SendWhatsAppCloudReplyResult> {
  const to = input.to.trim();
  const body = input.body.trim();
  if (!to || !body) {
    return {
      ok: false,
      status: 400,
      error: 'Both recipient "to" and message "body" are required for WhatsApp receipt delivery.',
    };
  }

  const payload: WhatsAppInteractiveReplyPayload = {
    messaging_product: 'whatsapp',
    to,
    type: 'text',
    text: { body: body.slice(0, 4096) },
  };

  return sendWhatsAppCloudReply(payload, {
    accessToken: input.config.whatsappAccessToken,
    phoneNumberId: input.config.whatsappPhoneNumberId,
    apiVersion: input.apiVersion,
    fetchImpl: input.fetchImpl,
  });
}
