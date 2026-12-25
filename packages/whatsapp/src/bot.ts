import type { HarnessStore, PendingApprovalRecord } from '@stellar-whatsapp/db';
import {
  runAgentTurn,
  type RunAgentTurnInput,
  type TurnReactionOutcome,
} from '@stellar-whatsapp/intelligence';
import {
  extractWhatsAppMessageId,
  sendWhatsAppCloudReply,
  type SendWhatsAppCloudReplyOptions,
  sendWhatsAppReaction,
  sendWhatsAppTypingAndReadReceipt,
  sendWhatsAppVoiceNote,
  whatsappAdapter,
  type WhatsAppInteractiveReplyPayload,
} from './adapters/whatsapp';
import {
  AUDIO_PLACEHOLDER_TEXT_RE,
  downloadWhatsAppMedia,
  shouldReplyWithWhatsAppVoice,
  synthesizeWhatsAppVoiceNote,
  transcribeWhatsAppAudio,
} from './audio';
import { buildPasilloActionListMenu, PASILLO_ACTION_IDS, type PasilloLocale } from './catalog';
import {
  ChannelOnboardingCore,
  type MintedApprovalIntent,
  type OtpDeliveryPayload,
} from './onboarding';
import { classifyInboundReaction, OUTCOME_EMOJI_MAP } from './reactions';
import { createMemoryWebhookReplayStore, type WebhookReplayStore } from './replay';
import type {
  ChannelAdapterConfig,
  ChannelAttachment,
  ChannelCard,
  ChannelReactionOutcome,
  ChannelType,
  ChannelUiAdapter,
  InboundChannelMessage,
  OutboundChannelReply,
  OutboundDeliveryResult,
  OutboundVoiceNote,
  WhatsAppAudioConfig,
  WhatsAppVoiceLocale,
} from './types';

export interface ChannelAgentTurnResult {
  readonly text: string;
  readonly followUpTexts?: readonly string[];
  readonly toolCalls?: readonly unknown[];
  readonly stagedApprovals?: readonly PendingApprovalRecord[];
  readonly uiSpecs?: readonly unknown[];
  readonly reactionOutcome?: TurnReactionOutcome | ChannelReactionOutcome;
  readonly injectionFlagged?: boolean;
  readonly traceId?: string;
  readonly voiceReplyText?: string;
  readonly personalProfile?: {
    readonly language?: WhatsAppVoiceLocale;
    readonly locale?: string;
    readonly voiceId?: string;
    readonly responseMode?: 'mirror' | 'text' | 'audio' | 'both';
    readonly responseStyle?: 'concise' | 'detailed' | 'casual' | 'formal';
    readonly displayCurrency?: string;
  };
}

export type AgentTurnResult = ChannelAgentTurnResult;

export interface InboundAudioTranscriptionInput {
  readonly message: InboundChannelMessage;
  readonly attachment: ChannelAttachment;
  readonly adapterConfig: ChannelAdapterConfig;
  readonly audioConfig?: WhatsAppAudioConfig;
}

export type InboundAudioTranscriptionOutcome =
  | {
      readonly ok: true;
      readonly transcript: string;
      readonly provider?: string;
    }
  | {
      readonly ok: false;
      readonly reason:
        | 'missing_credentials'
        | 'too_large'
        | 'ssrf_blocked'
        | 'download_failed'
        | 'empty_audio'
        | 'unconfigured'
        | 'transcription_failed';
      readonly error: string;
    };

export type InboundAudioTranscriber = (
  input: InboundAudioTranscriptionInput
) => Promise<InboundAudioTranscriptionOutcome>;

export type AgentTurnRunner = (input: RunAgentTurnInput) => Promise<ChannelAgentTurnResult>;

export type PasilloOnboardingOutcome =
  | {
      readonly kind: 'ready';
      readonly workspaceId: string;
      readonly userId: string;
      readonly customerId: string;
    }
  | {
      readonly kind: 'needs_onboarding';
      readonly reply: OutboundChannelReply;
    };

export interface PasilloChannelHooks {
  readonly ensureCustomerOnboarded?: (input: {
    readonly externalUserId: string;
    readonly displayName?: string;
    readonly messageText: string;
  }) => Promise<PasilloOnboardingOutcome>;
  readonly mintPasskeyApprovalCard?: (input: {
    readonly approval: PendingApprovalRecord;
    readonly userId: string;
    readonly customerId: string;
    readonly channel: ChannelType;
    readonly threadId: string;
  }) => Promise<MintedApprovalIntent | null>;
}

export interface ChannelBotDeps {
  readonly store: HarnessStore;
  readonly appBaseUrl?: string;
  readonly adapterConfig?: ChannelAdapterConfig;
  readonly audioConfig?: WhatsAppAudioConfig;
  readonly deliverOtp?: (payload: OtpDeliveryPayload) => Promise<void> | void;
  readonly now?: () => Date;
  readonly runTurn?: AgentTurnRunner;
  readonly replayStore?: WebhookReplayStore;
  readonly replayTtlSeconds?: number;
  readonly dispatchOutboundReply?: boolean;
  readonly sendReplyImpl?: typeof sendWhatsAppCloudReply;
  readonly transcribeInboundAudioImpl?: InboundAudioTranscriber;
  readonly synthesizeVoiceNoteImpl?: typeof synthesizeWhatsAppVoiceNote;
  readonly sendVoiceNoteImpl?: typeof sendWhatsAppVoiceNote;
  readonly pasilloHooks?: PasilloChannelHooks;
}

export const CHANNEL_ADAPTERS: Readonly<
  Record<ChannelType, ChannelUiAdapter<WhatsAppInteractiveReplyPayload>>
> = {
  whatsapp: whatsappAdapter,
};

export function getChannelAdapter(
  channel: ChannelType
): ChannelUiAdapter<WhatsAppInteractiveReplyPayload> {
  return CHANNEL_ADAPTERS[channel];
}

function mapTurnOutcomeToChannelReaction(
  outcome: TurnReactionOutcome | ChannelReactionOutcome | undefined,
  hasStagedApprovals: boolean
): ChannelReactionOutcome {
  if (hasStagedApprovals) return 'pending_approval';
  switch (outcome) {
    case 'done':
    case 'pending_approval':
    case 'celebrate':
    case 'clarify':
    case 'error':
      return outcome;
    case 'completed':
      return 'done';
    case 'approval_staged':
      return 'pending_approval';
    case 'refused_unsafe':
      return 'clarify';
    default:
      return 'done';
  }
}

interface ResolvedChannelCaller {
  readonly workspaceId: string;
  readonly userId: string;
  readonly customerId?: string;
  readonly displayName?: string;
}

export interface ChannelBot {
  readonly onboarding: ChannelOnboardingCore;
  handleMessage(message: InboundChannelMessage): Promise<{
    readonly reply: OutboundChannelReply;
    readonly rendered: WhatsAppInteractiveReplyPayload;
  }>;
  handleWebhookRequest(channel: ChannelType, request: Request): Promise<Response>;
}

const MENU_COMMAND_RE = /^[¿¡\s]*(?:men[uú]|ayuda|help|acciones|opciones|start|inicio)[!?\s]*$/iu;
const ENGLISH_MENU_RE = /\b(?:help|start|menu)\b/i;
const PORTUGUESE_VOICE_RE =
  /[ãõç]|\b(?:voc[eê]|obrigad[oa]|em\s+[aá]udio|um\s+[aá]udio|resumo|meu|minha|reais|preciso|fazer|n[aã]o)\b/iu;
const SPANISH_VOICE_RE =
  /[¿¡ñáéíóú]|\b(?:hola|ayuda|men[uú]|saldo|enviar|env[ií]a|cambia|cambiar|d[oó]lares|euros|dime|quiero|necesito|pesos|cuenta|en\s+audio|nota\s+de\s+voz|resumen|gracias|cu[aá]nto|mis|mi)\b/iu;
const ENGLISH_VOICE_RE =
  /\b(?:the|what|how|my|balance|send|convert|exchange|swap|dollars|euros|voice|audio|reply|please|help|start|menu|check|transfer|wallet|deposit|money|summary|briefing)\b/i;

function detectSimpleLocale(text: string): PasilloLocale {
  return ENGLISH_MENU_RE.test(text) && !/[¿¡áéíóúñ]|ayuda|menú|saldo|enviar/iu.test(text)
    ? 'en'
    : 'es';
}

function detectVoiceLocale(text: string): WhatsAppVoiceLocale {
  if (
    PORTUGUESE_VOICE_RE.test(text) &&
    !/[¿¡ñ]|\b(?:dime|cambia|d[oó]lares|en\s+audio|nota\s+de\s+voz)\b/iu.test(text)
  ) {
    return 'pt';
  }
  if (SPANISH_VOICE_RE.test(text)) {
    return 'es';
  }
  if (ENGLISH_VOICE_RE.test(text)) {
    return 'en';
  }
  return 'es';
}

async function defaultTranscribeInboundAudio(
  input: InboundAudioTranscriptionInput
): Promise<InboundAudioTranscriptionOutcome> {
  const accessToken = input.adapterConfig.whatsappAccessToken?.trim();
  const mediaId = input.attachment.mediaId?.trim();
  if (!accessToken || !mediaId) {
    return {
      ok: false,
      reason: 'missing_credentials',
      error: 'Missing WhatsApp access token or audio mediaId.',
    };
  }

  const downloaded = await downloadWhatsAppMedia({
    mediaId,
    accessToken,
    fetchImpl: input.audioConfig?.fetchImpl,
  });
  if (!downloaded.ok) {
    return downloaded;
  }

  return transcribeWhatsAppAudio({
    bytes: downloaded.bytes,
    mimeType: downloaded.mimeType || input.attachment.mimeType,
    config: input.audioConfig,
  });
}

function mapActionIdToTurnMessage(actionId: string | undefined, fallbackText: string): string {
  switch (actionId) {
    case PASILLO_ACTION_IDS.balance:
      return '¿Cuál es mi saldo?';
    case PASILLO_ACTION_IDS.wallet:
      return '¿Cuál es mi dirección para depositar?';
    case PASILLO_ACTION_IDS.approvals:
      return 'Muestra mis aprobaciones pendientes.';
    default:
      return fallbackText;
  }
}

export function createChannelBot(deps: ChannelBotDeps): ChannelBot {
  const appBaseUrl = (deps.appBaseUrl ?? 'http://localhost:3000').replace(/\/+$/, '');
  const onboarding = new ChannelOnboardingCore({
    store: deps.store,
    appBaseUrl,
    deliverOtp: deps.deliverOtp,
    now: deps.now,
  });
  const adapterConfig: ChannelAdapterConfig = deps.adapterConfig ?? {};
  const runTurn: AgentTurnRunner = deps.runTurn ?? ((input) => runAgentTurn(input));
  const nowFn = deps.now ?? (() => new Date());
  const replayStore = deps.replayStore ?? createMemoryWebhookReplayStore();
  const replayTtlSeconds = deps.replayTtlSeconds ?? 86_400;
  const sendReply = deps.sendReplyImpl ?? sendWhatsAppCloudReply;
  const transcribeInboundAudio = deps.transcribeInboundAudioImpl ?? defaultTranscribeInboundAudio;
  const synthesizeVoiceNote = deps.synthesizeVoiceNoteImpl ?? synthesizeWhatsAppVoiceNote;
  const sendVoiceNote = deps.sendVoiceNoteImpl ?? sendWhatsAppVoiceNote;
  const pasilloHooks = deps.pasilloHooks;

  async function handleMessage(message: InboundChannelMessage): Promise<{
    readonly reply: OutboundChannelReply;
    readonly rendered: WhatsAppInteractiveReplyPayload;
  }> {
    const adapter = getChannelAdapter(message.channel);
    const reactionPlan = classifyInboundReaction({
      text: message.text,
      attachments: message.attachments,
    });

    let caller: ResolvedChannelCaller;
    if (pasilloHooks?.ensureCustomerOnboarded) {
      const pasilloStep = await pasilloHooks.ensureCustomerOnboarded({
        externalUserId: message.externalUserId,
        displayName: message.displayName,
        messageText: message.text,
      });
      if (pasilloStep.kind === 'needs_onboarding') {
        const outcome = pasilloStep.reply.outcomeReaction ?? 'clarify';
        const reply: OutboundChannelReply = {
          ...pasilloStep.reply,
          receiveReactionEmoji: pasilloStep.reply.receiveReactionEmoji ?? reactionPlan.receiveEmoji,
          outcomeReaction: outcome,
          outcomeReactionEmoji:
            pasilloStep.reply.outcomeReactionEmoji ?? OUTCOME_EMOJI_MAP[outcome],
        };
        return {
          reply,
          rendered: adapter.renderReply(reply),
        };
      }
      caller = {
        workspaceId: pasilloStep.workspaceId,
        userId: pasilloStep.userId,
        customerId: pasilloStep.customerId,
        displayName: message.displayName,
      };
    } else {
      const step = await onboarding.handleInbound(message);
      if (step.kind === 'handled') {
        const outcome = step.reply.outcomeReaction ?? 'done';
        const reply: OutboundChannelReply = {
          ...step.reply,
          receiveReactionEmoji: reactionPlan.receiveEmoji,
          outcomeReaction: outcome,
          outcomeReactionEmoji: OUTCOME_EMOJI_MAP[outcome],
        };
        return {
          reply,
          rendered: adapter.renderReply(reply),
        };
      }
      caller = {
        workspaceId: step.identity.workspaceId,
        userId: step.identity.userId,
        displayName: step.identity.displayName ?? message.displayName,
      };
    }

    const audioAttachment = message.attachments.find((att) => att.kind === 'audio');
    const hasInboundAudio = Boolean(audioAttachment);
    let inboundText = message.text;
    const trimmedInboundText = inboundText.trim();

    if (
      audioAttachment &&
      (!trimmedInboundText || AUDIO_PLACEHOLDER_TEXT_RE.test(trimmedInboundText))
    ) {
      const transcribed = await transcribeInboundAudio({
        message,
        attachment: audioAttachment,
        adapterConfig,
        audioConfig: deps.audioConfig,
      });

      if (!transcribed.ok || !transcribed.transcript.trim()) {
        const locale = detectSimpleLocale(inboundText);
        const errorText =
          !transcribed.ok && transcribed.reason === 'too_large'
            ? locale === 'en'
              ? 'Your voice note exceeds the 4 MB limit. Send a shorter audio or type what you need.'
              : 'Tu nota de voz supera el límite de 4 MB. Envía un audio más corto o escríbeme lo que necesitas.'
            : locale === 'en'
              ? 'I could not clearly hear your voice note. Please send it again or type what you need.'
              : 'No pude escuchar bien tu nota de voz. Envíala de nuevo o escríbeme lo que necesitas.';
        const errorReply: OutboundChannelReply = {
          channel: message.channel,
          threadId: message.threadId,
          text: errorText,
          receiveReactionEmoji: reactionPlan.receiveEmoji,
          outcomeReaction: 'error',
          outcomeReactionEmoji: OUTCOME_EMOJI_MAP.error,
        };
        return {
          reply: errorReply,
          rendered: adapter.renderReply(errorReply),
        };
      }

      inboundText = transcribed.transcript.trim();
    }

    if (MENU_COMMAND_RE.test(inboundText) && !message.interactiveActionId) {
      const locale = detectSimpleLocale(inboundText);
      const listMenu = buildPasilloActionListMenu(locale);
      const reply: OutboundChannelReply = {
        channel: message.channel,
        threadId: message.threadId,
        text: listMenu.body,
        listMenu,
        receiveReactionEmoji: reactionPlan.receiveEmoji,
        outcomeReaction: 'done',
        outcomeReactionEmoji: OUTCOME_EMOJI_MAP.done,
      };
      return {
        reply,
        rendered: adapter.renderReply(reply),
      };
    }

    if (message.interactiveActionId === PASILLO_ACTION_IDS.sendGuide) {
      const guideText =
        '*Enviar dinero con Pasillo*\nDime monto, destinatario y banco o dirección Stellar.\n- Ejemplo banco: "Envía $50 a Mamá en Produbanco"\n- Ejemplo Stellar: "Envía 20 USDC a G..."\nConfirmarás el envío con tu huella o Face ID.';
      const reply: OutboundChannelReply = {
        channel: message.channel,
        threadId: message.threadId,
        text: guideText,
        receiveReactionEmoji: '💸',
        outcomeReaction: 'done',
        outcomeReactionEmoji: OUTCOME_EMOJI_MAP.done,
      };
      return { reply, rendered: adapter.renderReply(reply) };
    }

    if (message.interactiveActionId === PASILLO_ACTION_IDS.fxGuide) {
      const guideText =
        '*Cambiar divisa en Pasillo*\nDime cuánto y a qué moneda quieres cambiar (USD, EUR, MXN o BRL).\n- Ejemplo: "Cambia $20 USD a euros"\nConfirmarás la conversión con tu huella o Face ID.';
      const reply: OutboundChannelReply = {
        channel: message.channel,
        threadId: message.threadId,
        text: guideText,
        receiveReactionEmoji: '💱',
        outcomeReaction: 'done',
        outcomeReactionEmoji: OUTCOME_EMOJI_MAP.done,
      };
      return { reply, rendered: adapter.renderReply(reply) };
    }

    const effectiveMessageText = mapActionIdToTurnMessage(message.interactiveActionId, inboundText);

    const turn = await runTurn({
      message: effectiveMessageText,
      store: deps.store,
      workspaceId: caller.workspaceId,
      actorId: caller.userId,
      ...(caller.customerId ? { customerId: caller.customerId } : {}),
      actorDisplayName: caller.displayName,
      scope: 'workspace',
      channel: message.channel,
      sessionId: `${message.channel}:${message.threadId}`,
      threadId: message.threadId,
    });

    const stagedList = turn.stagedApprovals ?? [];
    const mintErrors: string[] = [];
    const mintedIntents = await Promise.all(
      stagedList.map(async (approval) => {
        const resolved =
          approval && typeof approval.id === 'string'
            ? ((await deps.store.getPendingApproval(approval.id)) ?? approval)
            : null;
        if (!resolved) return null;
        if (pasilloHooks?.mintPasskeyApprovalCard) {
          try {
            const minted = await pasilloHooks.mintPasskeyApprovalCard({
              approval: resolved,
              userId: caller.userId,
              customerId: caller.customerId ?? caller.userId,
              channel: message.channel,
              threadId: message.threadId,
            });
            if (minted) return minted;
          } catch (err) {
            const errMsg = err instanceof Error ? err.message : String(err);
            console.error('[whatsapp.mint_card] failed:', errMsg);
            mintErrors.push(errMsg);
            return null;
          }
        }
        return onboarding.createApprovalIntentCard({
          approval: resolved,
          userId: caller.userId,
          channel: message.channel,
          threadId: message.threadId,
        });
      })
    );
    const cards: ChannelCard[] = [];
    const approvalUrls: string[] = [];
    for (const minted of mintedIntents) {
      if (!minted) continue;
      cards.push(minted.card);
      approvalUrls.push(minted.approvalUrl);
    }

    const outcome = mapTurnOutcomeToChannelReaction(turn.reactionOutcome, cards.length > 0);
    let replyText = turn.text.trim();
    if (mintErrors.length > 0 && cards.length === 0) {
      const note =
        'No pudimos preparar la confirmación en red en este momento (verifica que tengas saldo suficiente en tu cuenta Pasillo).';
      replyText = replyText ? `${replyText}\n\n${note}` : note;
    }
    if (!replyText) {
      replyText =
        cards[0]?.body ??
        'Recibí tu mensaje. Pregúntame por tu saldo, tus direcciones de depósito, un envío o un cambio de divisa.';
    }

    const trimmedVoiceHint = turn.voiceReplyText?.trim();
    const detectedReplyLocale = detectVoiceLocale(replyText || effectiveMessageText);
    const voiceLanguage = turn.personalProfile?.language;
    const voiceLocale =
      turn.personalProfile?.locale ?? turn.personalProfile?.language ?? detectedReplyLocale;
    const explicitVoiceId =
      turn.personalProfile?.voiceId?.trim() || deps.audioConfig?.elevenLabsVoiceId?.trim();
    const voiceNote: OutboundVoiceNote | undefined = shouldReplyWithWhatsAppVoice({
      hasInboundAudio,
      userText: effectiveMessageText,
      hasVoiceHint: Boolean(trimmedVoiceHint),
      preferredResponseMode: turn.personalProfile?.responseMode,
    })
      ? {
          text: trimmedVoiceHint || replyText,
          ...(voiceLanguage ? { language: voiceLanguage } : {}),
          locale: voiceLocale,
          ...(explicitVoiceId ? { voiceId: explicitVoiceId } : {}),
        }
      : undefined;

    const reply: OutboundChannelReply = {
      channel: message.channel,
      threadId: message.threadId,
      text: replyText,
      ...(cards.length === 1 ? { card: cards[0] } : {}),
      ...(cards.length > 0 ? { cards } : {}),
      ...(approvalUrls.length > 0 ? { approvalUrls } : {}),
      ...(turn.followUpTexts && turn.followUpTexts.length > 0
        ? { followUpTexts: turn.followUpTexts }
        : {}),
      ...(voiceNote ? { voiceNote } : {}),
      receiveReactionEmoji: reactionPlan.receiveEmoji,
      outcomeReaction: outcome,
      outcomeReactionEmoji: OUTCOME_EMOJI_MAP[outcome],
      traceId: turn.traceId,
    };

    return {
      reply,
      rendered: adapter.renderReply(reply),
    };
  }

  function resolveDispatchOptions(): SendWhatsAppCloudReplyOptions | null {
    const hasCredentials = Boolean(
      adapterConfig.whatsappAccessToken?.trim() && adapterConfig.whatsappPhoneNumberId?.trim()
    );
    const shouldDispatch =
      deps.dispatchOutboundReply !== undefined ? deps.dispatchOutboundReply : hasCredentials;
    if (!shouldDispatch) {
      return null;
    }
    return {
      ...adapterConfig,
      accessToken: adapterConfig.whatsappAccessToken,
      phoneNumberId: adapterConfig.whatsappPhoneNumberId,
    };
  }

  async function dispatchReplyIfConfigured(
    rendered: WhatsAppInteractiveReplyPayload,
    followUpTexts?: readonly string[]
  ): Promise<OutboundDeliveryResult | undefined> {
    const options = resolveDispatchOptions();
    if (!options) {
      return undefined;
    }

    try {
      const result = await sendReply(rendered, options);
      if (result.ok) {
        if (followUpTexts && followUpTexts.length > 0) {
          await followUpTexts.reduce<Promise<void>>(async (prev, rawFollowUp) => {
            await prev;
            const body = rawFollowUp.trim();
            if (!body) return;
            await sendReply(
              {
                messaging_product: 'whatsapp',
                recipient_type: 'individual',
                to: rendered.to,
                type: 'text',
                text: { body: body.slice(0, 4096), preview_url: false },
              },
              options
            ).catch(() => undefined);
          }, Promise.resolve());
        }
        const messageId = result.messageId ?? extractWhatsAppMessageId(result.responseBody);
        return {
          delivered: true,
          ...(messageId ? { messageId } : {}),
        };
      }
      return {
        delivered: false,
        error: result.error,
        ...(result.classification ? { classification: result.classification } : {}),
      };
    } catch (err) {
      return {
        delivered: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async function handleWebhookRequest(channel: ChannelType, request: Request): Promise<Response> {
    const adapter = getChannelAdapter(channel);
    const rawBody = request.method.toUpperCase() === 'GET' ? '' : await request.text();

    const verified = await adapter.verifyRequest(request, rawBody, adapterConfig);
    if (!verified.ok) {
      return new Response(JSON.stringify({ ok: false, channel, error: verified.reason }), {
        status: verified.status,
        headers: { 'content-type': 'application/json' },
      });
    }

    const parsed = await adapter.parseWebhook(request, rawBody, adapterConfig);
    if (parsed.kind === 'challenge') {
      return parsed.response;
    }
    if (parsed.kind === 'ignored') {
      return new Response(
        JSON.stringify({ ok: true, channel, ignored: true, reason: parsed.reason }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }
      );
    }

    const isFresh = await replayStore.markIfFresh(
      parsed.message.externalMessageId,
      replayTtlSeconds,
      nowFn().getTime()
    );
    if (!isFresh) {
      return new Response(
        JSON.stringify({
          ok: true,
          channel,
          ignored: true,
          duplicate: true,
          replayBlocked: true,
          reason: 'duplicate_message_replay',
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }
      );
    }

    const liveFeedbackOptions = !deps.sendReplyImpl ? resolveDispatchOptions() : null;
    if (liveFeedbackOptions && parsed.message.externalMessageId) {
      const initialReaction = classifyInboundReaction({
        text: parsed.message.text,
        attachments: parsed.message.attachments,
      });
      await Promise.allSettled([
        sendWhatsAppTypingAndReadReceipt(
          { messageId: parsed.message.externalMessageId },
          liveFeedbackOptions
        ),
        sendWhatsAppReaction(
          {
            to: parsed.message.threadId,
            messageId: parsed.message.externalMessageId,
            emoji: initialReaction.receiveEmoji,
          },
          liveFeedbackOptions
        ),
      ]);
    }

    const { reply, rendered } = await handleMessage(parsed.message);
    const baseDelivery = await dispatchReplyIfConfigured(rendered, reply.followUpTexts);
    let voiceDelivered = false;
    let voiceProvider: string | null = null;
    let voiceLocaleUsed: string | null = null;
    const voiceDispatchOptions = resolveDispatchOptions();
    if (voiceDispatchOptions && reply.voiceNote && baseDelivery?.delivered) {
      try {
        const synthesized = await synthesizeVoiceNote({
          text: reply.voiceNote.text,
          language: reply.voiceNote.language,
          locale: reply.voiceNote.locale,
          voiceId: reply.voiceNote.voiceId,
          config: deps.audioConfig,
        });
        if (synthesized) {
          voiceProvider = synthesized.provider;
          voiceLocaleUsed = synthesized.locale ?? reply.voiceNote.locale ?? null;
          const voiceResult = await sendVoiceNote(
            {
              to: reply.threadId,
              bytes: synthesized.bytes,
              mimeType: synthesized.mimeType,
            },
            {
              ...voiceDispatchOptions,
              ...(deps.audioConfig?.fetchImpl ? { fetchImpl: deps.audioConfig.fetchImpl } : {}),
            }
          );
          voiceDelivered = voiceResult.ok;
        }
      } catch {
        voiceDelivered = false;
      }
    }
    const delivery: OutboundDeliveryResult | undefined =
      baseDelivery && reply.voiceNote ? { ...baseDelivery, voiceDelivered } : baseDelivery;

    if (liveFeedbackOptions && parsed.message.externalMessageId && reply.outcomeReactionEmoji) {
      await sendWhatsAppReaction(
        {
          to: parsed.message.threadId,
          messageId: parsed.message.externalMessageId,
          emoji: delivery && !delivery.delivered ? '⚠️' : reply.outcomeReactionEmoji,
        },
        liveFeedbackOptions
      ).catch(() => undefined);
    }
    if (delivery && !delivery.delivered) {
      console.error(
        '[whatsapp.delivery] failed:',
        delivery.classification ? JSON.stringify(delivery.classification) : delivery.error
      );
    }
    console.log(
      '[whatsapp.webhook]',
      JSON.stringify({
        replyType: rendered.type,
        textLen: reply.text.length,
        followUps: reply.followUpTexts?.length ?? 0,
        hasCard: Boolean(reply.card || (reply.cards && reply.cards.length > 0)),
        delivered: delivery?.delivered ?? null,
        voiceDelivered,
        voiceProvider,
        voiceLocale: voiceLocaleUsed,
        errorCode: delivery?.classification?.code ?? null,
      })
    );
    return new Response(
      JSON.stringify({
        ok: true,
        channel,
        reply,
        rendered,
        ...(delivery ? { delivery } : {}),
      }),
      {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }
    );
  }

  return {
    onboarding,
    handleMessage,
    handleWebhookRequest,
  };
}

export async function handleChannelWebhookRequest(
  channel: ChannelType,
  request: Request,
  deps: ChannelBotDeps
): Promise<Response> {
  const bot = createChannelBot(deps);
  return bot.handleWebhookRequest(channel, request);
}

export const createWhatsAppBot = createChannelBot;

export async function handleWhatsAppWebhookRequest(
  request: Request,
  deps: ChannelBotDeps
): Promise<Response> {
  return handleChannelWebhookRequest('whatsapp', request, deps);
}
