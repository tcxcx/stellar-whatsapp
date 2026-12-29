import {
  type WalletDraft,
  contactAmountReply,
  walletDraftFailure,
  localizedFlowId,
} from './payment-flow';
import type { PaymentContactChoice, RecentTransferAmount } from '@stellar-whatsapp/intelligence';
import type { HarnessStore, PendingApprovalRecord } from '@stellar-whatsapp/db';
import {
  detectMessageLocale,
  formatTemplate,
  getMessages,
  resolveLanguageCode,
  type SupportedLanguageCode,
} from '@stellar-whatsapp/i18n';
import {
  runAgentTurn,
  type RecordedToolInvocation,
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
  walletLoginLocale,
  whatsappAdapter,
  type WhatsAppChannelUiAdapter,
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
  buildPaymentContactActionId,
  getFelixInteractiveCopy,
  getPasilloFlowCopy,
  parsePasilloInteractiveAction,
  type ParsedPasilloAction,
  type PasilloFlowKey,
} from './catalog';
import { classifyWhatsAppDeliveryError } from './delivery-errors';
import { limitReachedText, type TakeWhatsAppUse, type WhatsAppUse } from './limits';
import { formatFiatMinorUnits } from './money';
import { waBold } from './formatting';
import {
  ChannelOnboardingCore,
  type MintedApprovalIntent,
  type OtpDeliveryPayload,
} from './onboarding';
import { classifyInboundReaction, OUTCOME_EMOJI_MAP } from './reactions';
import {
  buildEditQuoteCard,
  buildQuickAmountButtonsCard,
  buildPaymentContactsListMenu,
  formatDeliveryRailLabel,
} from './remittance-card';
import {
  createMemoryWebhookReplayStore,
  replayLeaseSeconds,
  type WebhookReplayStore,
  type DurableWebhookReplayStore,
  type WhatsAppStatusEvent,
  type WhatsAppWebhookLease,
} from './replay';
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
  SharedContact,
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
  readonly walletSections?: readonly string[];
  readonly text: string;
  readonly followUpTexts?: readonly string[];
  readonly toolCalls?: readonly RecordedToolInvocation[];
  readonly stagedApprovals?: readonly PendingApprovalRecord[];
  readonly approvalCards?: ReadonlyMap<string, MintedApprovalIntent>;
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

export type AgentTurnRunner = (
  input: RunAgentTurnInput & { walletDraft?: WalletDraft }
) => Promise<ChannelAgentTurnResult>;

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
      /** Opens a session, so call it only when the invitation will be sent. */
      readonly invite: () => Promise<OutboundChannelReply>;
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
  readonly swapPairs?: (owner: {
    workspaceId: string;
    customerId: string;
  }) => Promise<
    readonly { fromCurrency: string; toCurrency: string; toAsset: string; issuer: string }[]
  >;
  readonly recentTransferAmounts?: (owner: {
    workspaceId: string;
    customerId: string;
    contactId: string;
  }) => Promise<readonly RecentTransferAmount[]>;
  readonly paymentContacts?: (owner: {
    workspaceId: string;
    customerId: string;
  }) => Promise<readonly PaymentContactChoice[]>;
  readonly deliverOtp?: (payload: OtpDeliveryPayload) => Promise<void> | void;
  readonly now?: () => Date;
  readonly runTurn?: AgentTurnRunner;
  readonly replayStore?: WebhookReplayStore | DurableWebhookReplayStore;
  /** Meta can repeat a status. `first` is true once, so a reply to it is never sent twice. */
  readonly handleStatus?: (event: WhatsAppStatusEvent, first: boolean) => Promise<void>;
  /** Without it nothing is limited. */
  readonly takeUse?: TakeWhatsAppUse;
  readonly dispatchOutboundReply?: boolean;
  readonly privateWebhookAck?: boolean;
  readonly sendReplyImpl?: typeof sendWhatsAppCloudReply;
  readonly transcribeInboundAudioImpl?: InboundAudioTranscriber;
  readonly extractInboundVisionImpl?: InboundVisionExtractor;
  readonly synthesizeVoiceNoteImpl?: typeof synthesizeWhatsAppVoiceNote;
  readonly sendVoiceNoteImpl?: typeof sendWhatsAppVoiceNote;
  readonly pasilloHooks?: PasilloChannelHooks;
  readonly receiveNoticeCommand?: (message: InboundChannelMessage) => Promise<string | null>;
  readonly handleAvatar?: (message: InboundChannelMessage) => Promise<string | null>;
  readonly issueWalletLogin?: (input: {
    readonly customerId: string;
    readonly workspaceId: string;
    readonly whatsappUserId: string;
    readonly messageId: string;
  }) => Promise<string | null>;
}

const walletLoginCopy = {
  en: 'Your Pasillo sign-in code expires in 5 minutes. Do not share it with anyone.',
  es: 'Tu código de acceso a Pasillo vence en 5 minutos. No lo compartas con nadie.',
  pt: 'Seu código de acesso ao Pasillo expira em 5 minutos. Não o compartilhe com ninguém.',
  ar: 'تنتهي صلاحية رمز الدخول إلى Pasillo خلال 5 دقائق. لا تشاركه مع أي شخص.',
};

const walletUnavailableCopy = {
  en: 'Sign-in is unavailable right now. Try again later.',
  es: 'El acceso no está disponible en este momento. Inténtalo más tarde.',
  pt: 'O acesso não está disponível no momento. Tente mais tarde.',
  ar: 'تسجيل الدخول غير متاح الآن. حاول لاحقًا.',
};

const partialApprovalCopy = {
  en: 'You can review {ready} of {total} requests. The rest are unavailable. Each card needs your approval.',
  es: 'Puedes revisar {ready} de {total} solicitudes. Las demás no están disponibles. Cada tarjeta requiere tu aprobación.',
  pt: 'Você pode revisar {ready} de {total} solicitações. As demais estão indisponíveis. Cada cartão precisa da sua aprovação.',
  ar: 'يمكنك مراجعة {ready} من أصل {total} طلبات. البقية غير متاحة. تحتاج كل بطاقة إلى موافقتك.',
};

const reviewUnavailableCopy = {
  en: 'No requests are available for review. Please try again.',
  es: 'No pude preparar ninguna solicitud para revisión. Inténtalo de nuevo.',
  pt: 'Não consegui preparar nenhuma solicitação para revisão. Tente novamente.',
  ar: 'تعذّر تجهيز أي طلب للمراجعة. حاول مرة أخرى.',
};

const failedStepCopy = {
  en: 'A step failed. Review each card separately before you confirm.',
  es: 'Un paso falló. Revisa cada tarjeta por separado antes de confirmar.',
  pt: 'Uma etapa falhou. Revise cada cartão separadamente antes de confirmar.',
  ar: 'تعذّر إتمام إحدى الخطوات. راجع كل بطاقة على حدة قبل التأكيد.',
};

function approvalNotice(
  turn: ChannelAgentTurnResult,
  locale: SupportedLanguageCode,
  ready: number,
  total: number
) {
  if (!total) return;
  if (!ready) return reviewUnavailableCopy[locale];
  if (ready < total) return formatTemplate(partialApprovalCopy[locale], { ready, total });
  if (
    turn.reactionOutcome === 'error' ||
    turn.toolCalls?.some((call) => call.toolName === 'codemode_execute' && !call.ok)
  )
    return failedStepCopy[locale];
}

function withoutReviewLink(value?: string) {
  const text = value?.trim();
  return text && !/\/(?:approve|message)\//i.test(text) ? text : undefined;
}

function matchesReviewLink(minted: MintedApprovalIntent, messageReview: boolean): boolean {
  const { approvalUrl, card, intentId, token } = minted;
  const action = card.actions?.find((item) => item.kind === 'url');
  if (!token || !intentId || action?.url !== approvalUrl) return false;
  const link = new URL(approvalUrl);
  return (
    link.protocol === 'https:' &&
    !link.username &&
    !link.password &&
    link.pathname === (messageReview ? '/message/' : '/approve/') + encodeURIComponent(intentId) &&
    link.searchParams.get('token') === token &&
    link.searchParams.getAll('token').length === 1
  );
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

export interface ChannelBotAnswer {
  readonly reply: OutboundChannelReply;
  readonly rendered: WhatsAppInteractiveReplyPayload;
  /** The reply says what happened but is not delivered. */
  readonly silent?: boolean;
}

export interface ChannelBot {
  readonly onboarding: ChannelOnboardingCore;
  handleMessage(message: InboundChannelMessage): Promise<ChannelBotAnswer>;
  handleWebhookRequest(channel: ChannelType, request: Request): Promise<Response>;
}

const MENU_COMMAND_RE =
  /^[¿¡\s]*(?:men[uú]|ayuda|help|acciones|opciones|start|inicio|ajuda|op[cç][oõ]es|aide|hilfe|aiuto|hulp|yard[iı]m|pomoc|hj[aä]lp|hjelp|hj[aæ]lp|apu|seg[ií]ts[eé]g|ajutor|pomo[cć]|bantuan|tulong|tr[oợ]\s+gi[uú]p|메뉴|도움|도움말|メニュー|ヘルプ|菜单|幫助|帮助|مساعدة|القائمة|меню|помощь|допомога|помощ|βοήθεια|μενού|मदद|मेनू|உதவி|மெனு)[!?\u061F\uFF1F\uFF01\s]*$/iu;

const STRICT_COLLISION_PATTERNS: Readonly<Partial<Record<SupportedLanguageCode, RegExp>>> = {};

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

const MAX_SHARED_CONTACTS = 30;

function sharedContactsText(contacts: readonly SharedContact[]): string {
  const shown = contacts.slice(0, MAX_SHARED_CONTACTS);
  const count = contacts.length > shown.length ? ` (${shown.length} of ${contacts.length})` : '';
  return `Shared contact cards${count}: ${JSON.stringify(shown)}`;
}

const WHATSAPP_HISTORY_LIMIT = 8;
const CONTACT_REPLY_WINDOW_MS = 10 * 60 * 1000;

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

function buildFlowToken(flowKey: PasilloFlowKey): string {
  return flowKey + ':' + crypto.randomUUID();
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
    case 'insights':
      return bot.queryInsights;
    case 'settings':
      return bot.querySettings;
    case 'merchant':
      return bot.queryMerchant;
    case 'moneygram':
      return bot.queryMoneyGram;
    case 'balance':
      return bot.queryBalance;
    case 'wallet':
      return bot.queryDeposit;
    case 'approvals':
      return bot.queryApprovals;
    case 'quick_amount': {
      const formatted =
        formatFiatMinorUnits(parsedAction.amountCents, parsedAction.currency, 'en-US') +
        ' ' +
        parsedAction.currency;
      if (lang === 'es') return 'Quiero enviar ' + formatted + '.';
      if (lang === 'pt') return 'Quero enviar ' + formatted + '.';
      if (lang === 'ar') return 'أريد إرسال ' + formatted + '.';
      return 'I want to send ' + formatted + '.';
    }
    case 'delivery_rail': {
      const railLabel = formatDeliveryRailLabel(parsedAction.rail, lang);
      if (lang === 'es') return `Prefiero entrega por ${railLabel}.`;
      if (lang === 'pt') return `Prefiro entrega por ${railLabel}.`;
      if (lang === 'ar') return `أفضّل الاستلام عن طريق ${railLabel}.`;
      return `I prefer delivery via ${railLabel}.`;
    }
    case 'confirm_quote': {
      if (lang === 'es') {
        return `Sí, confirmo la cotización ${parsedAction.quoteId}. Prepara el envío para mi aprobación.`;
      }
      if (lang === 'pt') {
        return `Sim, confirmo a cotação ${parsedAction.quoteId}. Prepare o envio para minha aprovação.`;
      }
      if (lang === 'ar') return `أوافق على العرض ${parsedAction.quoteId}. حضّر التحويل للمراجعة.`;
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
  const replayTtlSeconds = replayLeaseSeconds(adapterConfig.replayToleranceSeconds);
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

  /** A count that is unavailable costs nobody an answer. */
  async function limitReached(use: WhatsAppUse, message: InboundChannelMessage) {
    try {
      return (await deps.takeUse?.(use, message.externalUserId)) ?? null;
    } catch {
      console.error('[whatsapp.limit] unavailable', { use });
      return null;
    }
  }

  async function answerAtLimit(
    use: Exclude<WhatsAppUse, 'voice'>,
    message: InboundChannelMessage,
    locale: SupportedLanguageCode
  ): Promise<ChannelBotAnswer | null> {
    const limit = await limitReached(use, message);
    if (!limit) return null;
    console.warn('[whatsapp.limit] reached', { use });
    const reply: OutboundChannelReply = {
      channel: message.channel,
      threadId: message.threadId,
      text: limitReachedText(use, limit.until.getTime() - nowFn().getTime(), locale),
      locale,
      outcomeReaction: 'clarify',
      outcomeReactionEmoji: OUTCOME_EMOJI_MAP.clarify,
    };
    const rendered = getChannelAdapter(message.channel).renderReply(reply);
    return { reply, rendered, silent: limit.silent };
  }

  async function handleMessage(message: InboundChannelMessage): Promise<ChannelBotAnswer> {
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
        const limited = await answerAtLimit('invitation', message, preDetectedLocale);
        if (limited) return limited;
        const invitation = await pasilloStep.invite();
        const outcome = invitation.outcomeReaction ?? 'clarify';
        const reply: OutboundChannelReply = {
          ...invitation,
          locale: invitation.locale ?? preDetectedLocale,
          receiveReactionEmoji: invitation.receiveReactionEmoji ?? reactionPlan.receiveEmoji,
          outcomeReaction: outcome,
          outcomeReactionEmoji: invitation.outcomeReactionEmoji ?? OUTCOME_EMOJI_MAP[outcome],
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
    const answerWithoutTurn = (
      text: string,
      locale: SupportedLanguageCode,
      outcomeReaction: ChannelReactionOutcome = 'error'
    ) => {
      const reply: OutboundChannelReply = {
        channel: message.channel,
        threadId: message.threadId,
        text,
        locale,
        receiveReactionEmoji: reactionPlan.receiveEmoji,
        outcomeReaction,
        outcomeReactionEmoji: OUTCOME_EMOJI_MAP[outcomeReaction],
      };
      return { reply, rendered: adapter.renderReply(reply) };
    };

    if (
      audioAttachment &&
      (!trimmedInboundText || AUDIO_PLACEHOLDER_TEXT_RE.test(trimmedInboundText))
    ) {
      const limited = await answerAtLimit('audio', message, defaultCallerLocale);
      if (limited) return limited;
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
        return answerWithoutTurn(
          !transcribed.ok && transcribed.reason === 'too_large'
            ? botCopy.audioTooLarge
            : botCopy.audioUnheard,
          locale
        );
      }

      inboundText = transcribed.transcript.trim();
    }

    const inboundLocale =
      message.walletDraft === undefined
        ? resolveMessageLocale(inboundText, defaultCallerLocale)
        : defaultCallerLocale;
    const { unread } = getMessages(inboundLocale, 'es').whatsapp.bot;

    let scannedBill: RunAgentTurnInput['scannedBill'];
    const visionAttachment = message.attachments.find((att) => att.kind !== 'audio');
    const hasVisionProvider = Boolean(
      deps.extractInboundVisionImpl ||
      effectiveVisionConfig?.googleApiKey?.trim() ||
      effectiveVisionConfig?.openaiApiKey?.trim()
    );
    if (visionAttachment) {
      const canRead = hasVisionProvider && visionAttachment.mediaId?.trim();
      const limited = canRead && (await answerAtLimit('file', message, inboundLocale));
      if (limited) return limited;
      const vision = canRead
        ? await extractInboundVision({
            message,
            attachment: visionAttachment,
            adapterConfig,
            visionConfig: effectiveVisionConfig,
          })
        : undefined;
      if (vision?.ok) {
        scannedBill = vision.extraction.receipt;
        inboundText = formatVisionExtractionContext(vision.extraction, inboundText);
      } else if (inboundText.trim()) inboundText += '\n\n[The attached file could not be read]';
      else if (vision?.reason === 'too_large')
        return answerWithoutTurn(unread.tooLarge, inboundLocale);
      else if (vision?.reason === 'unsupported_mime_type')
        return answerWithoutTurn(unread.fileType, inboundLocale);
      else
        return answerWithoutTurn(
          visionAttachment.kind === 'image' ? unread.photo : unread.document,
          inboundLocale
        );
    }

    const attachedText = message.sharedContacts && sharedContactsText(message.sharedContacts);
    if (!inboundText.trim() && !attachedText)
      return answerWithoutTurn(unread[message.unreadable ?? 'other'], inboundLocale, 'clarify');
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

    let walletDraft = message.walletDraft;
    if (
      walletDraft !== undefined &&
      (!walletDraft ||
        !caller.customerId ||
        !(walletDraft.kind === 'send' ? deps.flowIds?.walletSend : deps.flowIds?.fxConvert))
    ) {
      const reply: OutboundChannelReply = {
        channel: message.channel,
        threadId: message.threadId,
        locale: inboundLocale,
        text: reviewUnavailableCopy[inboundLocale],
        outcomeReaction: 'error',
      };
      return { reply, rendered: adapter.renderReply(reply) };
    }
    const contactId =
      parsedAction?.kind === 'contact_select' || parsedAction?.kind === 'quick_amount'
        ? parsedAction.contactId
        : undefined;
    if (
      parsedAction &&
      (parsedAction.kind === 'send_guide' ||
        parsedAction.kind === 'contact_new' ||
        contactId !== undefined)
    ) {
      const contacts =
        caller.customerId && deps.paymentContacts && parsedAction.kind !== 'contact_new'
          ? await deps
              .paymentContacts({ workspaceId: caller.workspaceId, customerId: caller.customerId })
              .catch(() => [])
          : [];
      const recipient = contacts.find((contact) => contact.contactId === contactId);
      const base = {
        channel: message.channel,
        threadId: message.threadId,
        locale: inboundLocale,
        receiveReactionEmoji: '💸',
        outcomeReaction: 'done' as const,
        outcomeReactionEmoji: OUTCOME_EMOJI_MAP.done,
      };
      if (parsedAction.kind === 'send_guide' && contacts.length) {
        const listMenu = buildPaymentContactsListMenu({ locale: inboundLocale, contacts });
        const reply: OutboundChannelReply = { ...base, text: listMenu.body, listMenu };
        return { reply, rendered: adapter.renderReply(reply) };
      }
      if (
        recipient &&
        caller.customerId &&
        (parsedAction.kind === 'contact_select' || parsedAction.kind === 'quick_amount')
      ) {
        const amounts =
          (await deps
            .recentTransferAmounts?.({
              workspaceId: caller.workspaceId,
              customerId: caller.customerId,
              contactId: recipient.contactId,
            })
            .catch(() => [])) ?? [];
        const selected =
          parsedAction.kind === 'quick_amount' &&
          amounts.find(
            (a) =>
              a.amountCents === parsedAction.amountCents && a.currency === parsedAction.currency
          );
        if (selected) walletDraft = { kind: 'send', ...selected, contactId: recipient.contactId };
        else {
          const card = buildQuickAmountButtonsCard({
            locale: inboundLocale,
            contact: recipient,
            amounts,
          });
          const reply: OutboundChannelReply = {
            ...base,
            text: card.body,
            ...(card.actions?.length ? { card } : {}),
          };
          await persistTurnPairBestEffort({
            workspaceId: caller.workspaceId,
            threadId: message.threadId,
            userContent: 'WhatsApp contactId=' + recipient.contactId,
            assistantContent: reply.text,
            externalMessageId: message.externalMessageId,
            interactiveActionId: buildPaymentContactActionId(recipient.contactId),
          });
          return { reply, rendered: adapter.renderReply(reply) };
        }
      }
      if (!recipient) {
        const flowId = localizedFlowId(deps.flowIds?.walletSend, inboundLocale);
        if (flowId && contactId === undefined) {
          const flowKey = 'pasillo_send_money_v2';
          const reply: OutboundChannelReply = {
            ...base,
            text: getPasilloFlowCopy(flowKey, inboundLocale).body,
            flowLaunch: {
              flowKey,
              flowId,
              flowToken: buildFlowToken(flowKey),
              locale: inboundLocale,
              ...(deps.flowIds?.mode ? { mode: deps.flowIds.mode } : {}),
            },
          };
          return { reply, rendered: adapter.renderReply(reply) };
        }
        const reply: OutboundChannelReply = {
          ...base,
          text: getMessages(inboundLocale, 'es').whatsapp.bot.sendGuide,
          outcomeReaction: 'clarify',
          outcomeReactionEmoji: OUTCOME_EMOJI_MAP.clarify,
        };
        await persistTurnPairBestEffort({
          workspaceId: caller.workspaceId,
          threadId: message.threadId,
          userContent: felixCopy.beneficiariesNewTitle,
          assistantContent: reply.text,
          externalMessageId: message.externalMessageId,
          interactiveActionId: message.interactiveActionId,
        });
        return { reply, rendered: adapter.renderReply(reply) };
      }
    }

    if (parsedAction?.kind === 'fx_guide') {
      const fxFlowId = localizedFlowId(deps.flowIds?.fxConvert, inboundLocale);
      if (fxFlowId && caller.customerId) {
        const pairs = await deps
          .swapPairs?.({ workspaceId: caller.workspaceId, customerId: caller.customerId })
          .catch(() => []);
        const destinations = pairs
          ?.filter((p) => p.fromCurrency === 'USD')
          .map(({ toCurrency, toAsset, issuer }) => ({
            id: toCurrency + ':' + toAsset,
            title: toCurrency + ' · ' + issuer,
          }));
        if (!destinations?.length) {
          const reply: OutboundChannelReply = {
            channel: message.channel,
            threadId: message.threadId,
            locale: inboundLocale,
            text: walletDraftFailure(inboundLocale),
            outcomeReaction: 'error',
          };
          return { reply, rendered: adapter.renderReply(reply) };
        }
        const flowCopy = getPasilloFlowCopy('pasillo_fx_convert_v1', inboundLocale);
        const reply: OutboundChannelReply = {
          channel: message.channel,
          threadId: message.threadId,
          text: flowCopy.body,
          locale: inboundLocale,
          flowLaunch: {
            flowKey: 'pasillo_fx_convert_v1',
            flowId: fxFlowId,
            initialScreenData: { destinations },
            flowToken: buildFlowToken('pasillo_fx_convert_v1'),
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

    const effectiveMessageText =
      mapActionToTurnMessage(parsedAction, inboundText, inboundLocale) +
      (contactId ? ' WhatsApp contactId=' + contactId : '');

    const priorTurns = walletDraft
      ? []
      : await deps.store
          .listWhatsAppTurnHistory(caller.workspaceId, message.threadId, WHATSAPP_HISTORY_LIMIT)
          .catch(() => []);
    const previous = priorTurns.at(-1);
    if (
      !walletDraft &&
      !message.interactiveActionId &&
      caller.customerId &&
      previous?.role === 'assistant'
    ) {
      const age = Date.parse(message.timestamp) - Date.parse(previous.createdAt);
      const id = previous.metadata['interactiveActionId'];
      const picked = typeof id === 'string' ? parsePasilloInteractiveAction(id) : undefined;
      // WhatsApp stamps whole seconds, so a quick answer can look up to a second older.
      if (age > -1000 && age < CONTACT_REPLY_WINDOW_MS && picked?.kind === 'contact_select')
        walletDraft = contactAmountReply(inboundText, picked.contactId);
    }
    const history = walletDraft
      ? []
      : priorTurns.map((turnRecord) => ({
          role: turnRecord.role,
          content: turnRecord.content,
        }));

    const limited = walletDraft ? null : await answerAtLimit('message', message, inboundLocale);
    if (limited) return limited;
    const turn = await runTurn({
      ...(walletDraft ? { walletDraft } : {}),
      message: effectiveMessageText,
      ...(attachedText ? { attachedText } : {}),
      ...(scannedBill ? { scannedBill } : {}),
      locale: inboundLocale,
      store: deps.store,
      workspaceId: caller.workspaceId,
      actorId: caller.userId,
      ...(caller.customerId ? { customerId: caller.customerId } : {}),
      actorDisplayName: caller.displayName,
      scope: caller.customerId ? 'personal' : 'workspace',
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

    const stagedIds = [...new Set(turn.stagedApprovals?.map((item) => item.id))];
    const mintedIntents = await Promise.allSettled(
      stagedIds.map(async (id) => {
        const resolved = await deps.store.getPendingApproval(id);
        if (
          !resolved ||
          resolved.workspaceId !== caller.workspaceId ||
          (resolved.createdByUserId !== caller.userId &&
            resolved.createdByUserId !== caller.customerId) ||
          resolved.status !== 'pending' ||
          !(Date.parse(resolved.expiresAt) > nowFn().getTime())
        )
          return null;
        const messageReview = resolved.actionType === 'whatsapp.send_message';
        let minted: MintedApprovalIntent | null | undefined = turn.approvalCards?.get(id);
        if (!minted && !messageReview) {
          minted = await pasilloHooks?.mintPasskeyApprovalCard?.({
            approval: resolved,
            userId: caller.userId,
            customerId: caller.customerId ?? caller.userId,
            channel: message.channel,
            threadId: message.threadId,
            locale: activeLocale,
          });
        }
        return minted && matchesReviewLink(minted, messageReview) ? minted : null;
      })
    );
    const reviews = new Map<string, ChannelCard>();
    const now = nowFn().getTime();
    for (const result of mintedIntents) {
      if (result.status === 'rejected' || !result.value) continue;
      const { approvalUrl, expiresAt, card } = result.value;
      if (Date.parse(expiresAt) > now && !reviews.has(approvalUrl)) reviews.set(approvalUrl, card);
    }
    const cards = [...reviews.values()];

    const notice = approvalNotice(turn, activeLocale, cards.length, stagedIds.length);
    const turnText = withoutReviewLink(turn.text);
    const outcome =
      !cards.length && (notice || !turnText)
        ? 'error'
        : mapTurnOutcomeToChannelReaction(turn.reactionOutcome, cards.length > 0);
    const followUpTexts = new Set<string>();
    if (notice && cards.length) followUpTexts.add(notice);
    for (const value of turn.followUpTexts ?? []) {
      const text = withoutReviewLink(value);
      if (text) followUpTexts.add(text);
    }
    const summary = cards.map((card) => withoutReviewLink(card.body) ?? card.title);
    if (notice) summary.push(notice);
    const useSummary = Boolean(notice) || cards.length > 1;
    const replyText = useSummary
      ? summary.join('\n\n')
      : turnText || summary[0] || getMessages(activeLocale).whatsapp.bot.unfinished;

    const trimmedVoiceHint = useSummary ? undefined : withoutReviewLink(turn.voiceReplyText);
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
      ...(cards.length > 0 ? { cards, approvalUrls: [...reviews.keys()] } : {}),
      ...(followUpTexts.size ? { followUpTexts: [...followUpTexts] } : {}),
      ...(voiceNote ? { voiceNote } : {}),
      receiveReactionEmoji: reactionPlan.receiveEmoji,
      outcomeReaction: outcome,
      outcomeReactionEmoji: OUTCOME_EMOJI_MAP[outcome],
      traceId: turn.traceId,
    };

    await persistTurnPairBestEffort({
      workspaceId: caller.workspaceId,
      threadId: message.threadId,
      userContent: parsedAction
        ? effectiveMessageText
        : [inboundText.trim() || effectiveMessageText, attachedText].filter(Boolean).join('\n\n'),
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

  async function deliverReplies(
    replies: readonly WhatsAppInteractiveReplyPayload[],
    lease?: WhatsAppWebhookLease
  ): Promise<OutboundDeliveryResult | undefined> {
    const options = resolveDispatchOptions();
    if (!options) return;
    let messageId: string | undefined;
    for (const [index, payload] of replies.entries()) {
      await lease?.save(replies.slice(index));
      const result = await sendReply(payload, options).catch(() => null);
      if (!result) return { delivered: false, error: 'WhatsApp submission unavailable' };
      if (!result.ok)
        return {
          delivered: false,
          error: 'WhatsApp rejected submission',
          ...(result.classification || lease
            ? { classification: result.classification ?? classifyWhatsAppDeliveryError(result) }
            : {}),
        };
      if (index === 0)
        messageId = result.messageId ?? extractWhatsAppMessageId(result.responseBody);
    }
    if (replies.length) await lease?.save([]);
    return { delivered: true, ...(messageId ? { messageId } : {}) };
  }

  async function deliverWalletLogin(
    inbound: InboundChannelMessage,
    locale: SupportedLanguageCode,
    lease?: WhatsAppWebhookLease
  ) {
    const options = resolveDispatchOptions();
    if (!options || !pasilloHooks?.ensureCustomerOnboarded) return { delivered: false };
    const { externalUserId, displayName, text: messageText, externalMessageId } = inbound;
    const customer = await pasilloHooks.ensureCustomerOnboarded({
      externalUserId,
      displayName,
      messageText,
      locale,
    });
    if (customer.kind === 'needs_onboarding') {
      const limited = await answerAtLimit('invitation', inbound, locale);
      if (limited?.silent) return undefined;
      const rendered = limited?.rendered ?? whatsappAdapter.renderReply(await customer.invite());
      return deliverReplies([rendered], lease);
    }
    const code = await deps.issueWalletLogin?.({
      customerId: customer.customerId,
      workspaceId: customer.workspaceId,
      whatsappUserId: externalUserId,
      messageId: externalMessageId,
    });
    if (code === null) return undefined;
    const text = code
      ? `${waBold(code)}\n\n${walletLoginCopy[locale]}`
      : walletUnavailableCopy[locale];
    return deliverReplies(
      [
        {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: externalUserId,
          type: 'text',
          text: { body: text, preview_url: false },
        },
      ],
      lease
    );
  }

  async function processSingleWebhookMessage(inbound: InboundChannelMessage): Promise<
    | {
        readonly duplicate: true;
        readonly externalMessageId: string;
      }
    | {
        readonly duplicate: false;
        readonly externalMessageId: string;
        readonly reply?: OutboundChannelReply;
        readonly rendered?: WhatsAppInteractiveReplyPayload;
        readonly delivery?: OutboundDeliveryResult;
      }
  > {
    const externalMessageId = inbound.externalMessageId;
    if (!('claim' in replayStore)) {
      const fresh = await replayStore.markIfFresh(
        externalMessageId,
        replayTtlSeconds,
        nowFn().getTime()
      );
      if (!fresh) return { duplicate: true, externalMessageId };
      return processInbound(inbound);
    }
    if (deps.dispatchOutboundReply !== false && !resolveDispatchOptions()) {
      throw new Error('WhatsApp dispatch unavailable');
    }
    const source = inbound.receivingPhoneNumberId ?? adapterConfig.whatsappPhoneNumberId ?? '';
    const lease = await replayStore.claim(source, externalMessageId, replayTtlSeconds);
    if (lease.kind === 'duplicate') return { duplicate: true, externalMessageId };
    if (lease.kind === 'busy') throw new Error('In progress');
    try {
      const result = lease.pending
        ? {
            duplicate: false as const,
            externalMessageId,
            delivery: await deliverReplies(lease.pending, lease),
          }
        : await processInbound(inbound, lease);
      if (
        result.delivery?.delivered === false &&
        result.delivery.classification?.retryable !== false
      )
        throw new Error('Retry WhatsApp delivery');
      await lease.finish(result.delivery?.delivered === false ? 'terminal' : 'done');
      return result;
    } catch (error) {
      await lease.finish('retry');
      throw error;
    }
  }

  async function processInbound(
    inbound: InboundChannelMessage,
    lease?: WhatsAppWebhookLease
  ): Promise<{
    duplicate: false;
    externalMessageId: string;
    reply?: OutboundChannelReply;
    rendered?: WhatsAppInteractiveReplyPayload;
    delivery?: OutboundDeliveryResult;
  }> {
    const notice = await deps.receiveNoticeCommand?.(inbound);
    const avatar =
      deps.handleAvatar && /^\u2066?\/avatar/i.test(inbound.text.trim())
        ? deps.handleAvatar
        : undefined;
    if (notice || avatar) {
      const text = notice ?? (await avatar?.(inbound));
      const rendered =
        text &&
        getChannelAdapter(inbound.channel).renderReply({
          channel: inbound.channel,
          threadId: inbound.threadId,
          text,
        });
      return {
        duplicate: false,
        externalMessageId: inbound.externalMessageId,
        ...(rendered ? { delivery: await deliverReplies([rendered], lease) } : {}),
      };
    }

    const loginLocale = walletLoginLocale(inbound);
    if (loginLocale) {
      const delivery = await deliverWalletLogin(inbound, loginLocale, lease);
      return {
        duplicate: false,
        externalMessageId: inbound.externalMessageId,
        delivery,
      };
    }

    const liveFeedbackOptions = !deps.sendReplyImpl ? resolveDispatchOptions() : null;
    if (liveFeedbackOptions && inbound.externalMessageId) {
      const initialReaction = classifyInboundReaction({
        text: inbound.text,
        attachments: inbound.attachments,
      });
      await Promise.allSettled([
        sendWhatsAppTypingAndReadReceipt(
          { messageId: inbound.externalMessageId },
          liveFeedbackOptions
        ),
        sendWhatsAppReaction(
          {
            to: inbound.threadId,
            messageId: inbound.externalMessageId,
            emoji: initialReaction.receiveEmoji,
          },
          liveFeedbackOptions
        ),
      ]);
    }

    const { reply, rendered, silent } = await handleMessage(inbound);
    if (silent) return { duplicate: false, externalMessageId: inbound.externalMessageId };
    const parts = [rendered, ...whatsappAdapter.renderFollowUps(reply)];
    const baseDelivery = await deliverReplies(parts, lease);
    let voiceDelivered = false;
    let voiceProvider: string | null = null;
    let voiceLocaleUsed: string | null = null;
    const voiceDispatchOptions = resolveDispatchOptions();
    if (
      voiceDispatchOptions &&
      reply.voiceNote &&
      baseDelivery?.delivered &&
      !(await limitReached('voice', inbound))
    ) {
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

    if (liveFeedbackOptions && inbound.externalMessageId && reply.outcomeReactionEmoji) {
      await sendWhatsAppReaction(
        {
          to: inbound.threadId,
          messageId: inbound.externalMessageId,
          emoji: delivery && !delivery.delivered ? '⚠️' : reply.outcomeReactionEmoji,
        },
        liveFeedbackOptions
      ).catch(() => undefined);
    }
    if (delivery && !delivery.delivered) {
      console.error('[whatsapp.delivery] failed', {
        kind: delivery.classification?.kind ?? 'unknown',
        code: delivery.classification?.code ?? null,
        status: delivery.classification?.httpStatus ?? null,
      });
    }
    console.log(
      '[whatsapp.webhook]',
      JSON.stringify({
        replyType: rendered.type,
        textLen: reply.text.length,
        followUps: parts.length - 1,
        hasCard: Boolean(reply.card || (reply.cards && reply.cards.length > 0)),
        delivered: delivery?.delivered ?? null,
        voiceDelivered,
        voiceProvider,
        voiceLocale: voiceLocaleUsed,
        errorCode: delivery?.classification?.code ?? null,
      })
    );

    return {
      duplicate: false,
      externalMessageId: inbound.externalMessageId,
      reply,
      rendered,
      ...(delivery ? { delivery } : {}),
    };
  }

  async function handleWebhookRequest(channel: ChannelType, request: Request): Promise<Response> {
    try {
      return await receiveWebhook(channel, request);
    } catch (error) {
      if (!('claim' in replayStore)) throw error;
      return Response.json({ ok: false, code: 'WHATSAPP_REDELIVERY_REQUIRED' }, { status: 503 });
    }
  }
  async function receiveWebhook(channel: ChannelType, request: Request): Promise<Response> {
    const adapter = getChannelAdapter(channel);
    const rawBody = request.method.toUpperCase() === 'GET' ? '' : await request.text();

    const effectiveAdapterConfig =
      adapterConfig.nowSeconds === undefined
        ? { ...adapterConfig, nowSeconds: Math.floor(nowFn().getTime() / 1000) }
        : adapterConfig;
    const verified = await adapter.verifyRequest(request, rawBody, effectiveAdapterConfig);
    if (!verified.ok) {
      return new Response(JSON.stringify({ ok: false, channel, error: verified.reason }), {
        status: verified.status,
        headers: { 'content-type': 'application/json' },
      });
    }

    let processedCount = 0,
      duplicateCount = 0;
    let inboundMessages: readonly InboundChannelMessage[];
    if (
      'parseInboundMessages' in adapter &&
      typeof (adapter as Partial<WhatsAppChannelUiAdapter>).parseInboundMessages === 'function'
    ) {
      const batch = await (adapter as WhatsAppChannelUiAdapter).parseInboundMessages(
        request,
        rawBody,
        adapterConfig
      );
      if (batch.kind === 'challenge') {
        return batch.response;
      }
      if (batch.kind === 'ignored') {
        return new Response(
          JSON.stringify({ ok: true, channel, ignored: true, reason: batch.reason }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }
        );
      }
      for (const event of batch.statuses ?? []) {
        const source = event.receivingPhoneNumberId ?? adapterConfig.whatsappPhoneNumberId ?? '';
        const durable = 'claim' in replayStore;
        const first =
          durable && (await replayStore.status(source, event.id, event.status, replayTtlSeconds));
        if (event.callbackData) await deps.handleStatus?.(event, first);
        if (first) processedCount++;
        else if (durable) duplicateCount++;
      }
      inboundMessages = batch.messages;
    } else {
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
      inboundMessages = [parsed.message];
    }

    if (inboundMessages.length === 1 && !processedCount && !duplicateCount) {
      const single = await processSingleWebhookMessage(inboundMessages[0]!);
      if (deps.privateWebhookAck)
        return Response.json({
          ok: true,
          channel,
          processed: single.duplicate ? 0 : 1,
          duplicates: single.duplicate ? 1 : 0,
        });
      if (single.duplicate) {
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
      return new Response(
        JSON.stringify({
          ok: true,
          channel,
          reply: single.reply,
          rendered: single.rendered,
          ...(single.delivery ? { delivery: single.delivery } : {}),
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }
      );
    }

    const outcomes: Array<
      | {
          readonly externalMessageId: string;
          readonly duplicate: true;
          readonly replayBlocked: true;
        }
      | {
          readonly externalMessageId: string;
          readonly duplicate: false;
          readonly reply?: OutboundChannelReply;
          readonly rendered?: WhatsAppInteractiveReplyPayload;
          readonly delivery?: OutboundDeliveryResult;
        }
    > = [];
    let lastProcessed:
      | {
          readonly reply?: OutboundChannelReply;
          readonly rendered?: WhatsAppInteractiveReplyPayload;
          readonly delivery?: OutboundDeliveryResult;
        }
      | undefined;

    let retry = false;
    await inboundMessages.reduce<Promise<void>>(async (prev, inbound) => {
      await prev;
      const outcome = await processSingleWebhookMessage(inbound).catch((error) => {
        if (!('claim' in replayStore)) throw error;
        retry = true;
        return null;
      });
      if (!outcome) return;
      if (outcome.duplicate) {
        duplicateCount += 1;
        outcomes.push({
          externalMessageId: outcome.externalMessageId,
          duplicate: true,
          replayBlocked: true,
        });
      } else {
        processedCount += 1;
        lastProcessed = outcome;
        outcomes.push({
          externalMessageId: outcome.externalMessageId,
          duplicate: false,
          reply: outcome.reply,
          rendered: outcome.rendered,
          ...(outcome.delivery ? { delivery: outcome.delivery } : {}),
        });
      }
    }, Promise.resolve());

    if (retry) throw new Error('Retry failed WhatsApp messages');
    if (deps.privateWebhookAck)
      return Response.json({
        ok: true,
        channel,
        processed: processedCount,
        duplicates: duplicateCount,
      });
    return new Response(
      JSON.stringify({
        ok: true,
        channel,
        processed: processedCount,
        duplicates: duplicateCount,
        ...(lastProcessed
          ? {
              reply: lastProcessed.reply,
              rendered: lastProcessed.rendered,
              ...(lastProcessed.delivery ? { delivery: lastProcessed.delivery } : {}),
            }
          : {
              ignored: true,
              duplicate: true,
              replayBlocked: true,
              reason: 'duplicate_message_replay',
            }),
        results: outcomes,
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
