import type { BeneficiaryRecord, HarnessStore, PendingApprovalRecord } from '@stellar-whatsapp/db';
import {
  detectMessageLocale,
  formatTemplate,
  getMessages,
  resolveLanguageCode,
  type SupportedLanguageCode,
} from '@stellar-whatsapp/i18n';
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
import {
  buildPasilloActionListMenu,
  getFelixInteractiveCopy,
  getPasilloFlowCopy,
  parsePasilloInteractiveAction,
  type ParsedPasilloAction,
  type PasilloFlowKey,
} from './catalog';
import { formatFiatMinorUnits } from './money';
import {
  ChannelOnboardingCore,
  type MintedApprovalIntent,
  type OtpDeliveryPayload,
} from './onboarding';
import { classifyInboundReaction, OUTCOME_EMOJI_MAP } from './reactions';
import {
  buildEditQuoteCard,
  buildQuickAmountButtonsCard,
  buildSavedBeneficiariesListMenu,
  formatDeliveryRailLabel,
} from './remittance-card';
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
  PasilloFlowIdsConfig,
  WhatsAppAudioConfig,
  WhatsAppVisionConfig,
  WhatsAppVoiceLocale,
} from './types';
import {
  extractWhatsAppMediaVision,
  type ExtractWhatsAppVisionResult,
  formatVisionExtractionContext,
} from './vision';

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

export interface InboundVisionExtractionInput {
  readonly message: InboundChannelMessage;
  readonly attachment: ChannelAttachment;
  readonly adapterConfig: ChannelAdapterConfig;
  readonly visionConfig?: WhatsAppVisionConfig;
}

export type InboundVisionExtractor = (
  input: InboundVisionExtractionInput
) => Promise<ExtractWhatsAppVisionResult>;

export type AgentTurnRunner = (input: RunAgentTurnInput) => Promise<ChannelAgentTurnResult>;

export type PasilloOnboardingOutcome =
  | {
      readonly kind: 'ready';
      readonly workspaceId: string;
      readonly userId: string;
      readonly customerId: string;
      readonly locale?: string;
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
    readonly locale?: string;
  }) => Promise<PasilloOnboardingOutcome>;
  readonly mintPasskeyApprovalCard?: (input: {
    readonly approval: PendingApprovalRecord;
    readonly userId: string;
    readonly customerId: string;
    readonly channel: ChannelType;
    readonly threadId: string;
    readonly locale?: string;
  }) => Promise<MintedApprovalIntent | null>;
}

export interface ChannelBotDeps {
  readonly store: HarnessStore;
  readonly appBaseUrl?: string;
  readonly adapterConfig?: ChannelAdapterConfig;
  readonly audioConfig?: WhatsAppAudioConfig;
  readonly visionConfig?: WhatsAppVisionConfig;
  readonly flowIds?: PasilloFlowIdsConfig;
  readonly deliverOtp?: (payload: OtpDeliveryPayload) => Promise<void> | void;
  readonly now?: () => Date;
  readonly runTurn?: AgentTurnRunner;
  readonly replayStore?: WebhookReplayStore;
  readonly replayTtlSeconds?: number;
  readonly dispatchOutboundReply?: boolean;
  readonly sendReplyImpl?: typeof sendWhatsAppCloudReply;
  readonly transcribeInboundAudioImpl?: InboundAudioTranscriber;
  readonly extractInboundVisionImpl?: InboundVisionExtractor;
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
  readonly locale?: string;
}

export interface ChannelBot {
  readonly onboarding: ChannelOnboardingCore;
  handleMessage(message: InboundChannelMessage): Promise<{
    readonly reply: OutboundChannelReply;
    readonly rendered: WhatsAppInteractiveReplyPayload;
  }>;
  handleWebhookRequest(channel: ChannelType, request: Request): Promise<Response>;
}

const MENU_COMMAND_RE =
  /^[¿¡\s]*(?:men[uú]|ayuda|help|acciones|opciones|start|inicio|ajuda|op[cç][oõ]es|aide|hilfe|aiuto|hulp|yard[iı]m|pomoc|hj[aä]lp|hjelp|hj[aæ]lp|apu|seg[ií]ts[eé]g|ajutor|pomo[cć]|bantuan|tulong|tr[oợ]\s+gi[uú]p|메뉴|도움|도움말|メニュー|ヘルプ|菜单|幫助|帮助|مساعدة|القائمة|меню|помощь|допомога|помощ|βοήθεια|μενού|मदद|मेनू|உதவி|மெனு)[!?\u061F\uFF1F\uFF01\s]*$/iu;

const STRICT_COLLISION_PATTERNS: Readonly<Partial<Record<SupportedLanguageCode, RegExp>>> = {
  pl: /[ąćęłńśźż]|\b(?:cze[sś][cć]|wy[sś]lij|przelicz|pomoc|dzi[eę]kuj[eę])\b/iu,
  it: /\b(?:ciao|invia|converti|aiuto|grazie|il\s+mio\s+conto|valuta)\b/iu,
  fr: /\b(?:bonjour|salut|solde|envoyer|aide|merci|mon\s+compte|devises)\b/iu,
  da: /\b(?:hej|veksel|hj[aæ]lp|tak|min\s+konto)\b/iu,
};

const SPANISH_DISAMBIGUATE_RE =
  /[¿¡ñ]|\b(?:hola|ayuda|men[uú]|enviar|env[ií]a|env[ií]o|cambia|cambiar|d[oó]lares|dime|quiero|necesito|cuenta|en\s+audio|nota\s+de\s+voz|gracias|cu[aá]l|cu[aá]nto|mi\s+saldo|tu\s+saldo|disponible|prepar[eé]|confirma|confirmaci[oó]n|dep[oó]sito|direcci[oó]n|comisi[oó]n|c[oó]digo)\b/iu;

const ENGLISH_DISAMBIGUATE_RE =
  /\b(?:hello|hi|the|what|how|my|your|to|me|balance|dollars|voice|audio|reply|please|help|start|check|transfer|wallet|deposit|money|summary)\b/i;

function resolveMessageLocale(
  text: string | undefined | null,
  fallback: SupportedLanguageCode = 'es'
): SupportedLanguageCode {
  const detected = detectMessageLocale(text, fallback);
  const strictPattern = STRICT_COLLISION_PATTERNS[detected];
  if (!strictPattern || !text || strictPattern.test(text)) {
    return detected;
  }
  if (SPANISH_DISAMBIGUATE_RE.test(text)) return 'es';
  if (ENGLISH_DISAMBIGUATE_RE.test(text)) return 'en';
  return detected;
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

const WHATSAPP_HISTORY_LIMIT = 8;

async function defaultExtractInboundVision(
  input: InboundVisionExtractionInput
): Promise<ExtractWhatsAppVisionResult> {
  const accessToken = input.adapterConfig.whatsappAccessToken?.trim();
  const mediaId = input.attachment.mediaId?.trim();
  if (!input.visionConfig?.googleApiKey?.trim() && !input.visionConfig?.openaiApiKey?.trim()) {
    return {
      ok: false,
      reason: 'vision_not_configured',
      error:
        'Vision OCR is not configured (GOOGLE_GENERATIVE_AI_API_KEY or OPENAI_API_KEY required).',
    };
  }
  if (!accessToken || !mediaId) {
    return {
      ok: false,
      reason: 'missing_credentials',
      error: 'Missing WhatsApp access token or mediaId for Vision OCR.',
    };
  }

  return extractWhatsAppMediaVision({
    mediaId,
    accessToken,
    mimeType: input.attachment.mimeType,
    filename: input.attachment.filename,
    config: input.visionConfig,
  });
}

function buildBeneficiaryCorridorLabel(record: BeneficiaryRecord, locale?: string): string {
  const provider =
    record.bankName?.trim() ||
    record.walletProvider?.trim() ||
    record.pickupPartner?.trim() ||
    formatDeliveryRailLabel(record.deliveryRail, locale);
  const location = record.city?.trim()
    ? `${record.city.trim()}, ${record.countryCode.toUpperCase()}`
    : record.countryCode.toUpperCase();
  return `${record.fullName} · ${provider} (${location})`;
}

function buildFlowToken(flowKey: PasilloFlowKey, threadId: string, nowMs: number): string {
  const safeThread = threadId.replace(/[^a-zA-Z0-9_-]/g, '').slice(-16) || 'thread';
  return `${flowKey}:${safeThread}:${nowMs}`;
}

function mapActionToTurnMessage(
  parsedAction: ParsedPasilloAction | null,
  fallbackText: string,
  locale?: string
): string {
  if (!parsedAction) return fallbackText;
  const lang = resolveLanguageCode(locale, 'es');
  const bot = getMessages(lang, 'es').whatsapp.bot;
  switch (parsedAction.kind) {
    case 'balance':
      return bot.queryBalance;
    case 'wallet':
      return bot.queryDeposit;
    case 'approvals':
      return bot.queryApprovals;
    case 'quick_amount': {
      const formatted = formatFiatMinorUnits(parsedAction.amountCents, 'USD', 'en-US');
      if (lang === 'es') return `Quiero enviar ${formatted} USD.`;
      if (lang === 'pt') return `Quero enviar ${formatted} USD.`;
      return `I want to send ${formatted} USD.`;
    }
    case 'delivery_rail': {
      const railLabel = formatDeliveryRailLabel(parsedAction.rail, lang);
      if (lang === 'es') return `Prefiero entrega por ${railLabel}.`;
      if (lang === 'pt') return `Prefiro entrega por ${railLabel}.`;
      return `I prefer delivery via ${railLabel}.`;
    }
    case 'confirm_quote': {
      if (lang === 'es') {
        return `Sí, confirmo la cotización ${parsedAction.quoteId}. Prepara el envío para mi aprobación.`;
      }
      if (lang === 'pt') {
        return `Sim, confirmo a cotação ${parsedAction.quoteId}. Prepare o envio para minha aprovação.`;
      }
      return `Yes, I confirm quote ${parsedAction.quoteId}. Prepare the transfer for my approval.`;
    }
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
  const extractInboundVision = deps.extractInboundVisionImpl ?? defaultExtractInboundVision;
  const synthesizeVoiceNote = deps.synthesizeVoiceNoteImpl ?? synthesizeWhatsAppVoiceNote;
  const sendVoiceNote = deps.sendVoiceNoteImpl ?? sendWhatsAppVoiceNote;
  const pasilloHooks = deps.pasilloHooks;

  const effectiveVisionConfig: WhatsAppVisionConfig | undefined =
    deps.visionConfig !== undefined
      ? deps.visionConfig
      : deps.audioConfig?.googleApiKey?.trim() || deps.audioConfig?.openaiApiKey?.trim()
        ? {
            ...(deps.audioConfig.googleApiKey
              ? { googleApiKey: deps.audioConfig.googleApiKey }
              : {}),
            ...(deps.audioConfig.openaiApiKey
              ? { openaiApiKey: deps.audioConfig.openaiApiKey }
              : {}),
            ...(deps.audioConfig.fetchImpl ? { fetchImpl: deps.audioConfig.fetchImpl } : {}),
          }
        : undefined;

  async function persistTurnPairBestEffort(params: {
    readonly workspaceId: string;
    readonly threadId: string;
    readonly userContent: string;
    readonly assistantContent: string;
    readonly externalMessageId: string;
    readonly interactiveActionId?: string;
  }): Promise<void> {
    const userText = params.userContent.trim();
    const assistantText = params.assistantContent.trim();
    if (!userText && !assistantText) return;
    try {
      const timestampIso = nowFn().toISOString();
      const baseMeta: Record<string, unknown> = {
        externalMessageId: params.externalMessageId,
        ...(params.interactiveActionId ? { interactiveActionId: params.interactiveActionId } : {}),
      };
      if (userText) {
        await deps.store.appendWhatsAppTurn({
          workspaceId: params.workspaceId,
          channelThreadId: params.threadId,
          role: 'user',
          content: userText,
          metadata: baseMeta,
          createdAt: timestampIso,
        });
      }
      if (assistantText) {
        await deps.store.appendWhatsAppTurn({
          workspaceId: params.workspaceId,
          channelThreadId: params.threadId,
          role: 'assistant',
          content: assistantText,
          metadata: baseMeta,
          createdAt: timestampIso,
        });
      }
    } catch {
      return;
    }
  }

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
      const preDetectedLocale =
        message.text.trim() && !AUDIO_PLACEHOLDER_TEXT_RE.test(message.text.trim())
          ? resolveMessageLocale(message.text, 'es')
          : 'es';
      const pasilloStep = await pasilloHooks.ensureCustomerOnboarded({
        externalUserId: message.externalUserId,
        displayName: message.displayName,
        messageText: message.text,
        locale: preDetectedLocale,
      });
      if (pasilloStep.kind === 'needs_onboarding') {
        const outcome = pasilloStep.reply.outcomeReaction ?? 'clarify';
        const reply: OutboundChannelReply = {
          ...pasilloStep.reply,
          locale: pasilloStep.reply.locale ?? preDetectedLocale,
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
        ...(pasilloStep.locale ? { locale: pasilloStep.locale } : {}),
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
    const defaultCallerLocale = resolveLanguageCode(caller.locale, 'es');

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
        const locale =
          trimmedInboundText && !AUDIO_PLACEHOLDER_TEXT_RE.test(trimmedInboundText)
            ? resolveMessageLocale(inboundText, defaultCallerLocale)
            : defaultCallerLocale;
        const botCopy = getMessages(locale, 'es').whatsapp.bot;
        const errorText =
          !transcribed.ok && transcribed.reason === 'too_large'
            ? botCopy.audioTooLarge
            : botCopy.audioUnheard;
        const errorReply: OutboundChannelReply = {
          channel: message.channel,
          threadId: message.threadId,
          text: errorText,
          locale,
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

    const visionAttachment = message.attachments.find(
      (att) =>
        (att.kind === 'image' || att.kind === 'pdf' || att.kind === 'file') &&
        Boolean(att.mediaId?.trim())
    );
    const hasVisionProvider = Boolean(
      deps.extractInboundVisionImpl ||
      effectiveVisionConfig?.googleApiKey?.trim() ||
      effectiveVisionConfig?.openaiApiKey?.trim()
    );
    if (visionAttachment && hasVisionProvider) {
      const visionResult = await extractInboundVision({
        message,
        attachment: visionAttachment,
        adapterConfig,
        visionConfig: effectiveVisionConfig,
      });
      if (visionResult.ok) {
        inboundText = formatVisionExtractionContext(visionResult.extraction, inboundText);
      } else if (visionResult.reason === 'too_large' && !inboundText.trim()) {
        const errorLocale = defaultCallerLocale;
        const tooLargeText =
          errorLocale === 'es'
            ? 'La imagen o documento supera el límite de 5 MB. Envíalo más ligero o escribe los datos directamente.'
            : errorLocale === 'pt'
              ? 'A imagem ou documento excede o limite de 5 MB. Envie um arquivo menor ou digite os dados.'
              : 'That image or document exceeds the 5 MB limit. Send a smaller file or type the details directly.';
        const errorReply: OutboundChannelReply = {
          channel: message.channel,
          threadId: message.threadId,
          text: tooLargeText,
          locale: errorLocale,
          receiveReactionEmoji: reactionPlan.receiveEmoji,
          outcomeReaction: 'error',
          outcomeReactionEmoji: OUTCOME_EMOJI_MAP.error,
        };
        return {
          reply: errorReply,
          rendered: adapter.renderReply(errorReply),
        };
      }
    }

    const inboundLocale = resolveMessageLocale(inboundText, defaultCallerLocale);
    const parsedAction = parsePasilloInteractiveAction(message.interactiveActionId);
    const customerId = caller.customerId ?? caller.userId;
    const felixCopy = getFelixInteractiveCopy(inboundLocale);

    if (MENU_COMMAND_RE.test(inboundText) && !message.interactiveActionId) {
      const listMenu = buildPasilloActionListMenu(inboundLocale);
      const reply: OutboundChannelReply = {
        channel: message.channel,
        threadId: message.threadId,
        text: listMenu.body,
        locale: inboundLocale,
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

    if (parsedAction?.kind === 'send_guide') {
      const sendFlowId = deps.flowIds?.sendMoney?.trim();
      if (sendFlowId) {
        const flowCopy = getPasilloFlowCopy('pasillo_send_money_v1', inboundLocale);
        const reply: OutboundChannelReply = {
          channel: message.channel,
          threadId: message.threadId,
          text: flowCopy.body,
          locale: inboundLocale,
          flowLaunch: {
            flowKey: 'pasillo_send_money_v1',
            flowId: sendFlowId,
            flowToken: buildFlowToken('pasillo_send_money_v1', message.threadId, nowFn().getTime()),
            locale: inboundLocale,
            ...(deps.flowIds?.mode ? { mode: deps.flowIds.mode } : {}),
          },
          receiveReactionEmoji: '💸',
          outcomeReaction: 'done',
          outcomeReactionEmoji: OUTCOME_EMOJI_MAP.done,
        };
        return { reply, rendered: adapter.renderReply(reply) };
      }

      const savedBeneficiaries = await deps.store
        .listBeneficiaries(customerId, caller.workspaceId)
        .catch(() => [] as BeneficiaryRecord[]);
      if (savedBeneficiaries.length > 0) {
        const listMenu = buildSavedBeneficiariesListMenu({
          locale: inboundLocale,
          beneficiaries: savedBeneficiaries,
        });
        const reply: OutboundChannelReply = {
          channel: message.channel,
          threadId: message.threadId,
          text: listMenu.body,
          locale: inboundLocale,
          listMenu,
          receiveReactionEmoji: '💸',
          outcomeReaction: 'done',
          outcomeReactionEmoji: OUTCOME_EMOJI_MAP.done,
        };
        return { reply, rendered: adapter.renderReply(reply) };
      }

      const guideText = getMessages(inboundLocale, 'es').whatsapp.bot.sendGuide;
      const quickAmountCard = buildQuickAmountButtonsCard({ locale: inboundLocale });
      const reply: OutboundChannelReply = {
        channel: message.channel,
        threadId: message.threadId,
        text: guideText,
        locale: inboundLocale,
        card: quickAmountCard,
        receiveReactionEmoji: '💸',
        outcomeReaction: 'done',
        outcomeReactionEmoji: OUTCOME_EMOJI_MAP.done,
      };
      return { reply, rendered: adapter.renderReply(reply) };
    }

    if (parsedAction?.kind === 'fx_guide') {
      const fxFlowId = deps.flowIds?.fxConvert?.trim();
      if (fxFlowId) {
        const flowCopy = getPasilloFlowCopy('pasillo_fx_convert_v1', inboundLocale);
        const reply: OutboundChannelReply = {
          channel: message.channel,
          threadId: message.threadId,
          text: flowCopy.body,
          locale: inboundLocale,
          flowLaunch: {
            flowKey: 'pasillo_fx_convert_v1',
            flowId: fxFlowId,
            flowToken: buildFlowToken('pasillo_fx_convert_v1', message.threadId, nowFn().getTime()),
            locale: inboundLocale,
            ...(deps.flowIds?.mode ? { mode: deps.flowIds.mode } : {}),
          },
          receiveReactionEmoji: '💱',
          outcomeReaction: 'done',
          outcomeReactionEmoji: OUTCOME_EMOJI_MAP.done,
        };
        return { reply, rendered: adapter.renderReply(reply) };
      }

      const guideText = getMessages(inboundLocale, 'es').whatsapp.bot.fxGuide;
      const reply: OutboundChannelReply = {
        channel: message.channel,
        threadId: message.threadId,
        text: guideText,
        locale: inboundLocale,
        receiveReactionEmoji: '💱',
        outcomeReaction: 'done',
        outcomeReactionEmoji: OUTCOME_EMOJI_MAP.done,
      };
      return { reply, rendered: adapter.renderReply(reply) };
    }

    if (parsedAction?.kind === 'request_money') {
      const reply: OutboundChannelReply = {
        channel: message.channel,
        threadId: message.threadId,
        text: felixCopy.requestMoneyPrompt,
        locale: inboundLocale,
        receiveReactionEmoji: '💸',
        outcomeReaction: 'clarify',
        outcomeReactionEmoji: OUTCOME_EMOJI_MAP.clarify,
      };
      await persistTurnPairBestEffort({
        workspaceId: caller.workspaceId,
        threadId: message.threadId,
        userContent: inboundText || felixCopy.welcomeRequestButton,
        assistantContent: reply.text,
        externalMessageId: message.externalMessageId,
        interactiveActionId: message.interactiveActionId,
      });
      return { reply, rendered: adapter.renderReply(reply) };
    }

    if (parsedAction?.kind === 'referral') {
      const referral = await deps.store.getOrCreateReferralCode(caller.workspaceId, customerId);
      const referralText = formatTemplate(felixCopy.referralBodyTemplate, {
        code: referral.referralCode,
      });
      const reply: OutboundChannelReply = {
        channel: message.channel,
        threadId: message.threadId,
        text: referralText,
        locale: inboundLocale,
        receiveReactionEmoji: '🎁',
        outcomeReaction: 'celebrate',
        outcomeReactionEmoji: OUTCOME_EMOJI_MAP.celebrate,
      };
      await persistTurnPairBestEffort({
        workspaceId: caller.workspaceId,
        threadId: message.threadId,
        userContent: inboundText || felixCopy.welcomeReferralButton,
        assistantContent: reply.text,
        externalMessageId: message.externalMessageId,
        interactiveActionId: message.interactiveActionId,
      });
      return { reply, rendered: adapter.renderReply(reply) };
    }

    if (parsedAction?.kind === 'beneficiary_new') {
      const reply: OutboundChannelReply = {
        channel: message.channel,
        threadId: message.threadId,
        text: felixCopy.newBeneficiaryPrompt,
        locale: inboundLocale,
        receiveReactionEmoji: '💸',
        outcomeReaction: 'clarify',
        outcomeReactionEmoji: OUTCOME_EMOJI_MAP.clarify,
      };
      await persistTurnPairBestEffort({
        workspaceId: caller.workspaceId,
        threadId: message.threadId,
        userContent: inboundText || felixCopy.beneficiariesNewTitle,
        assistantContent: reply.text,
        externalMessageId: message.externalMessageId,
        interactiveActionId: message.interactiveActionId,
      });
      return { reply, rendered: adapter.renderReply(reply) };
    }

    if (parsedAction?.kind === 'beneficiary_select') {
      const beneficiary = await deps.store
        .getBeneficiary(parsedAction.beneficiaryId)
        .catch(() => null);
      if (
        beneficiary &&
        beneficiary.workspaceId === caller.workspaceId &&
        beneficiary.customerId === customerId
      ) {
        const corridorLabel = buildBeneficiaryCorridorLabel(beneficiary, inboundLocale);
        const quickAmountCard = buildQuickAmountButtonsCard({
          locale: inboundLocale,
          corridorLabel,
        });
        const reply: OutboundChannelReply = {
          channel: message.channel,
          threadId: message.threadId,
          text: quickAmountCard.body,
          locale: inboundLocale,
          card: quickAmountCard,
          receiveReactionEmoji: '💸',
          outcomeReaction: 'done',
          outcomeReactionEmoji: OUTCOME_EMOJI_MAP.done,
        };
        await persistTurnPairBestEffort({
          workspaceId: caller.workspaceId,
          threadId: message.threadId,
          userContent: `Beneficiary selected: ${corridorLabel} (id=${beneficiary.id})`,
          assistantContent: reply.text,
          externalMessageId: message.externalMessageId,
          interactiveActionId: message.interactiveActionId,
        });
        return { reply, rendered: adapter.renderReply(reply) };
      }
    }

    if (parsedAction?.kind === 'edit_quote') {
      const editCard = buildEditQuoteCard({
        locale: inboundLocale,
        quoteId: parsedAction.quoteId,
      });
      const reply: OutboundChannelReply = {
        channel: message.channel,
        threadId: message.threadId,
        text: editCard.body,
        locale: inboundLocale,
        card: editCard,
        receiveReactionEmoji: '💸',
        outcomeReaction: 'clarify',
        outcomeReactionEmoji: OUTCOME_EMOJI_MAP.clarify,
      };
      await persistTurnPairBestEffort({
        workspaceId: caller.workspaceId,
        threadId: message.threadId,
        userContent: inboundText || `Edit quote ${parsedAction.quoteId}`,
        assistantContent: reply.text,
        externalMessageId: message.externalMessageId,
        interactiveActionId: message.interactiveActionId,
      });
      return { reply, rendered: adapter.renderReply(reply) };
    }

    const effectiveMessageText = mapActionToTurnMessage(parsedAction, inboundText, inboundLocale);

    const priorTurns = await deps.store
      .listWhatsAppTurnHistory(caller.workspaceId, message.threadId, WHATSAPP_HISTORY_LIMIT)
      .catch(() => []);
    const history = priorTurns.map((turnRecord) => ({
      role: turnRecord.role,
      content: turnRecord.content,
    }));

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
      history,
    });

    const profileLocale = turn.personalProfile?.language ?? turn.personalProfile?.locale;
    const activeLocale = resolveLanguageCode(
      profileLocale ??
        resolveMessageLocale(
          effectiveMessageText,
          caller.locale ? defaultCallerLocale : resolveMessageLocale(turn.text, 'es')
        ),
      'es'
    );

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
              locale: activeLocale,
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
          locale: activeLocale,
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

    const activeMessages = getMessages(activeLocale, 'es');
    const outcome = mapTurnOutcomeToChannelReaction(turn.reactionOutcome, cards.length > 0);
    let replyText = turn.text.trim();
    if (mintErrors.length > 0 && cards.length === 0) {
      const note = activeMessages.approval.errorGeneric;
      replyText = replyText ? `${replyText}\n\n${note}` : note;
    }
    if (!replyText) {
      replyText = cards[0]?.body ?? activeMessages.whatsapp.bot.emptyFallback;
    }

    const trimmedVoiceHint = turn.voiceReplyText?.trim();
    const detectedReplyLocale = resolveMessageLocale(
      replyText || effectiveMessageText,
      activeLocale
    );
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
      locale: activeLocale,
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

    await persistTurnPairBestEffort({
      workspaceId: caller.workspaceId,
      threadId: message.threadId,
      userContent: inboundText.trim() || effectiveMessageText,
      assistantContent: replyText,
      externalMessageId: message.externalMessageId,
      interactiveActionId: message.interactiveActionId,
    });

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
