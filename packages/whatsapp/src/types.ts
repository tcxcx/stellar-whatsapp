import type { WalletDraft } from './payment-flow';
import type { PasilloFlowKey, WhatsAppListMenuSpec, WhatsAppTemplatePayload } from './catalog';
import type { WhatsAppDeliveryErrorClassification } from './delivery-errors';

export type ChannelType = 'whatsapp';

export type ChannelReactionOutcome =
  | 'done'
  | 'pending_approval'
  | 'celebrate'
  | 'clarify'
  | 'error';

export type ChannelAttachmentKind = 'audio' | 'image' | 'pdf' | 'file';

export interface ChannelAttachment {
  readonly kind: ChannelAttachmentKind;
  readonly url?: string;
  readonly mimeType?: string;
  readonly filename?: string;
  readonly mediaId?: string;
  readonly isVoiceNote?: boolean;
}

export type WhatsAppVoiceLocale = string;

export interface OutboundVoiceNote {
  readonly text: string;
  readonly language?: string;
  readonly locale?: WhatsAppVoiceLocale;
  readonly voiceId?: string;
}

export interface WorkersAiRunner {
  run(
    model: string,
    inputs: Record<string, unknown>,
    options?: { readonly returnRawResponse?: boolean }
  ): Promise<unknown>;
}

export interface WhatsAppAudioConfig {
  readonly googleApiKey?: string;
  readonly googleSttModel?: string;
  readonly openaiApiKey?: string;
  readonly elevenLabsApiKey?: string;
  readonly elevenLabsVoiceId?: string;
  readonly workersAi?: WorkersAiRunner;
  readonly fetchImpl?: typeof fetch;
}

export interface WhatsAppVisionConfig {
  readonly googleApiKey?: string;
  readonly googleVisionModel?: string;
  readonly openaiApiKey?: string;
  readonly openaiVisionModel?: string;
  readonly fetchImpl?: typeof fetch;
}

export interface PasilloFlowIdsConfig {
  readonly walletSend?: string;
  readonly fxConvert?: string;
  readonly mode?: 'draft' | 'published';
}

export interface WhatsAppFlowLaunchSpec {
  readonly flowKey: PasilloFlowKey;
  readonly flowId: string;
  readonly flowToken: string;
  readonly locale?: string;
  readonly mode?: 'draft' | 'published';
  readonly initialScreenData?: Readonly<Record<string, unknown>>;
}

/** Someone else wrote the name. `phones` is empty when the card has no number that is safe to use. */
export interface SharedContact {
  readonly name: string;
  readonly phones: readonly string[];
}

export type UnreadableMessage = 'sticker' | 'location' | 'video' | 'contact' | 'other';

export interface InboundChannelMessage {
  readonly walletDraft?: WalletDraft | null;
  readonly channel: ChannelType;
  readonly receivingPhoneNumberId?: string;
  readonly externalUserId: string;
  readonly externalMessageId: string;
  readonly threadId: string;
  readonly displayName?: string;
  readonly text: string;
  readonly interactiveActionId?: string;
  readonly attachments: readonly ChannelAttachment[];
  readonly sharedContacts?: readonly SharedContact[];
  readonly unreadable?: UnreadableMessage;
  readonly timestamp: string;
  readonly raw?: unknown;
}

export type ChannelAction =
  | {
      readonly kind: 'url';
      readonly label: string;
      readonly url: string;
      readonly miniApp?: boolean;
    }
  | {
      readonly kind: 'reply';
      readonly id: string;
      readonly label: string;
      readonly value?: string;
    };

export interface ChannelCardField {
  readonly label: string;
  readonly value: string;
}

export interface ChannelCard {
  readonly title: string;
  readonly subtitle?: string;
  readonly body: string;
  readonly footer?: string;
  readonly locale?: string;
  readonly fields?: readonly ChannelCardField[];
  readonly actions?: readonly ChannelAction[];
  readonly severity?: 'info' | 'warning' | 'success' | 'danger';
}

export interface OutboundChannelReply {
  readonly channel: ChannelType;
  readonly threadId: string;
  readonly text: string;
  readonly locale?: string;
  readonly card?: ChannelCard;
  readonly cards?: readonly ChannelCard[];
  readonly listMenu?: WhatsAppListMenuSpec;
  readonly imageUrl?: string;
  readonly imageMediaId?: string;
  readonly imageCaption?: string;
  readonly flowLaunch?: WhatsAppFlowLaunchSpec;
  readonly templatePayload?: WhatsAppTemplatePayload;
  readonly followUpTexts?: readonly string[];
  readonly receiveReactionEmoji?: string;
  readonly outcomeReaction?: ChannelReactionOutcome;
  readonly outcomeReactionEmoji?: string;
  readonly traceId?: string;
  readonly approvalUrls?: readonly string[];
  readonly voiceNote?: OutboundVoiceNote;
}

export type ChannelWebhookVerificationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly status: number; readonly reason: string };

export type ChannelParsedWebhook =
  | { readonly kind: 'challenge'; readonly response: Response }
  | { readonly kind: 'message'; readonly message: InboundChannelMessage }
  | { readonly kind: 'ignored'; readonly reason: string };

export interface ChannelAdapterConfig {
  readonly whatsappAppSecret?: string;
  readonly whatsappVerifyToken?: string;
  readonly whatsappAccessToken?: string;
  readonly whatsappPhoneNumberId?: string;
  readonly nowSeconds?: number;
  readonly replayToleranceSeconds?: number;
}

export interface OutboundDeliveryResult {
  readonly delivered: boolean;
  readonly messageId?: string;
  readonly error?: string;
  readonly classification?: WhatsAppDeliveryErrorClassification;
  readonly voiceDelivered?: boolean;
}

export interface ChannelUiAdapter<TPayload = unknown> {
  readonly channel: ChannelType;
  verifyRequest(
    request: Request,
    rawBody: string,
    config: ChannelAdapterConfig
  ): Promise<ChannelWebhookVerificationResult>;
  parseWebhook(
    request: Request,
    rawBody: string,
    config: ChannelAdapterConfig
  ): Promise<ChannelParsedWebhook>;
  renderReply(reply: OutboundChannelReply): TPayload;
}
