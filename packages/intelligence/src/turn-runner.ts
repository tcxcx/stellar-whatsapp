import { modelToolResult, type ToolActionLink } from './tool-visibility';
import { scrubPiiDeep } from './telemetry/posthog';
import type {
  CustomerWalletRecord,
  HarnessStore,
  PendingApprovalRecord,
} from '@stellar-whatsapp/db';
import {
  createTraceContext,
  detectExplicitApprovalBypassOrExfiltration,
  type ExecutionReceipt,
  WALLET_SECTIONS,
  type HarnessChannel,
  type HarnessScope,
  isWriteOrStagingToolName,
  RepetitionLoopGuard,
  runWithTurnLifecycle,
  type SecurityDetectionResult,
  stripWriteToolsForUntrustedTurn,
  type TraceContext,
  UNTRUSTED_BYPASS_SAFETY_NOTICE,
} from '@stellar-whatsapp/harness';
import {
  detectMessageLocale,
  getMessages,
  normalizeSupportedLanguage,
  type SupportedLanguageCode,
} from '@stellar-whatsapp/i18n';
import type { StellarNetwork } from '@stellar-whatsapp/wallet-stellar';
import { generateText, stepCountIs, type ToolSet } from 'ai';
import { buildSystemPromptParts } from './prompts/system';
import { type AiProviderName, type ModelConfig, resolveLanguageModel } from './providers';
import type { StellarRavenKnowledgeProvider } from './stellar-raven';
import { INTELLIGENCE_CATALOG_DESCRIPTORS, searchIntelligenceCatalog } from './stellar-tools';
import {
  capturePostHogAiGeneration,
  capturePostHogDirectToolCall,
  runWithPostHogContext,
} from './telemetry/posthog';
import {
  executeCanonicalTool,
  type LiveCurrencyBalance,
  type LiveCustomerWalletBalances,
  type ToolExecutionError,
  ToolExecutionError as ToolExecError,
  type ToolExecutorCapabilities,
  type TurnMemoryBackend,
  type TurnMemoryEntry,
  withMemoryBackend,
} from './tool-executor';
import {
  type CodeModeToolsBackend,
  createCodeModeTools,
  isReadOnlyCodemodeExecuteTool,
  type RecordedToolInvocation,
} from './tools/codemode-tools';
import {
  formatPersonalProfileForPrompt,
  loadPersonalWalletProfile,
  type PersonalWalletMemoryStore,
  type PersonalWalletProfile,
  type PortfolioBalanceSummary,
  type WalletLanguage,
  type WalletResponseMode,
  type WalletResponseStyle,
} from './wallet-profile';

export type { TurnMemoryBackend, TurnMemoryEntry };

export interface UiRenderSpec {
  readonly type: 'ops_summary' | 'ops_table' | 'approval_card' | 'approval_queue' | 'memory_list';
  readonly title: string;
  readonly props: Record<string, unknown>;
}

export type TurnReactionOutcome = 'completed' | 'approval_staged' | 'refused_unsafe' | 'error';

export interface WalletAccountSummary {
  readonly customerId: string;
  readonly displayName?: string | null;
  readonly stellarAddress: string;
  readonly stellarNetwork: string;
  readonly stellarDeployed: boolean;
  readonly stellarExplorerUrl: string;
  readonly arcAddress: string;
  readonly arcNetwork: string;
  readonly arcDeployed: boolean;
  readonly arcExplorerUrl: string;
  readonly usdcContractAddress: string;
}

export interface WalletPortfolioSummary extends PortfolioBalanceSummary {
  readonly liquid?: Pick<
    LiveCustomerWalletBalances,
    | 'totalUsdCents'
    | 'totalEurCents'
    | 'balances'
    | 'currencies'
    | 'updatedAt'
    | 'supportedCurrencies'
    | 'savings'
  >;
  readonly wallet?: WalletAccountSummary;
}

export interface RunAgentTurnInput {
  readonly message: string;
  readonly store: HarnessStore;
  readonly workspaceId: string;
  readonly actorId: string;
  readonly customerId?: string;
  readonly actorDisplayName?: string;
  readonly actorRole?: string;
  readonly channel: HarnessChannel;
  readonly scope?: HarnessScope;
  readonly sessionId?: string;
  readonly threadId?: string;
  readonly locale?: string;
  readonly readOnly?: boolean;
  /** Set by a channel that knows who wrote the message. See `requireTreasuryOperator`. */
  readonly ownWords?: boolean;
  readonly trace?: TraceContext;
  readonly modelConfig?: ModelConfig;
  readonly codemodeBackend?: Partial<CodeModeToolsBackend>;
  readonly memoryBackend?: TurnMemoryBackend;
  readonly personalWalletStore?: PersonalWalletMemoryStore;
  readonly ravenProvider?: StellarRavenKnowledgeProvider | null;
  readonly ravenToken?: string;
  readonly stellarNetwork?: 'stellar-testnet' | 'stellar-mainnet';
  readonly sorobanRpcUrl?: string;
  readonly horizonUrl?: string;
  readonly fetchImpl?: typeof fetch;
  readonly walletPortfolioProvider?: (input: {
    readonly workspaceId: string;
    readonly actorId: string;
    readonly customerId?: string;
  }) => Promise<WalletPortfolioSummary | null>;
  readonly history?: ReadonlyArray<{
    readonly role: 'user' | 'assistant';
    readonly content: string;
    /** False when the turn answered something the customer did not write themselves. */
    readonly ownWords?: boolean;
  }>;
  readonly posthog?: {
    readonly projectToken?: string;
    readonly host?: string;
    readonly environment?: string;
    readonly waitUntil?: (promise: Promise<unknown>) => void;
    readonly fetchImpl?: typeof fetch;
  };
}

export interface RunAgentTurnResult {
  readonly text: string;
  readonly followUpTexts?: readonly string[];
  readonly walletSections?: readonly string[];
  readonly toolCalls: readonly RecordedToolInvocation[];
  readonly stagedApprovals: readonly PendingApprovalRecord[];
  readonly uiSpecs: readonly UiRenderSpec[];
  readonly reactionOutcome: TurnReactionOutcome;
  readonly injectionFlagged: boolean;
  readonly traceId: string;
  readonly receipt: ExecutionReceipt;
  readonly model: string;
  readonly provider: AiProviderName;
  readonly personalProfile?: {
    readonly language?: WalletLanguage;
    readonly locale?: string;
    readonly voiceId?: string;
    readonly responseMode: WalletResponseMode;
    readonly responseStyle: WalletResponseStyle;
    readonly displayCurrency?: string;
  };
}

const NON_LATIN_SCRIPT_RE = /\p{Script=Arabic}/u;

const PORTUGUESE_HINT_RE =
  /[ãõç]|(?:^|[\s,.;:])(?:voc[eê]|obrigad[oa]|meu\s+saldo|minha\s+conta|enviar\s+dinheiro|reais|ajuda|ol[aá]|portugu[eê]s)(?=$|[\s.,!?;:])/iu;

const SPANISH_HINT_RE =
  /[¿¡áéíóúñ]|(?:^|[\s,.;:])(?:saldos?|cuanto\s+tengo|mi\s+saldo|mi\s+dinero|quiero|envia|enviar|envio|manda|mandar|convierte|convierta|convertir|cambiar|cambia|cambio|intercambiar|remesa|mama|papa|euros|dolares|hola|gracias|por\s+favor|prepara|pagar|cuenta)(?=$|[\s.,!?;:])/iu;

const WALLET_ADDRESS_INTENT_RE =
  /(?:^|[\s¿¡,.;:])(?:direcci[oó]n(?:es)?|address(?:es)?|endere[cç]os?|depositar|fondear|recibir|receive|receber|عنوان|عناوين|عنواني|mi\s+cuenta\s+stellar|cuenta\s+arc|wallet\s+address)(?=$|[\s.,!?;:؟،])/iu;

const NUMBER_FORMAT_CACHE = new Map<string, Intl.NumberFormat>();

function getCachedNumberFormat(locale: string): Intl.NumberFormat {
  let formatter = NUMBER_FORMAT_CACHE.get(locale);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    NUMBER_FORMAT_CACHE.set(locale, formatter);
  }
  return formatter;
}

function isSpanishPrompt(text: string, locale?: string): boolean {
  if (locale?.toLowerCase().startsWith('es')) return true;
  return SPANISH_HINT_RE.test(text);
}

function resolveTurnLanguage(input: {
  readonly message: string;
  readonly profileLanguage?: WalletLanguage;
  readonly inputLocale?: string;
}): SupportedLanguageCode {
  if (input.profileLanguage) {
    return input.profileLanguage;
  }
  if (NON_LATIN_SCRIPT_RE.test(input.message)) {
    return detectMessageLocale(input.message, 'en');
  }
  if (PORTUGUESE_HINT_RE.test(input.message)) {
    return 'pt';
  }
  if (isSpanishPrompt(input.message, input.inputLocale)) {
    return 'es';
  }
  const explicitInputLang = normalizeSupportedLanguage(input.inputLocale);
  return detectMessageLocale(input.message, explicitInputLang ?? 'en');
}

function sanitizeFiatCurrencyLabel(raw: string): string {
  const upper = raw.trim().toUpperCase();
  if (upper === 'USDC') return 'USD';
  if (upper === 'EURC') return 'EUR';
  return upper;
}

export function formatCurrency(amountCents: number, currency: string): string {
  const upper = sanitizeFiatCurrencyLabel(currency);
  const symbol = upper === 'EUR' ? '€' : upper === 'GBP' ? '£' : '$';
  return `${symbol}${getCachedNumberFormat('en-US').format(amountCents / 100)} ${upper}`;
}

function parseFormattedMoneyToCents(formatted: string): number {
  const cleaned = formatted.replace(/[^0-9.-]/g, '');
  const parsed = Number.parseFloat(cleaned);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.round(parsed * 100);
}

function detectTurnSecurityRisk(input: {
  readonly message: string;
  readonly history?: ReadonlyArray<{
    readonly role: 'user' | 'assistant';
    readonly content: string;
  }>;
}): SecurityDetectionResult {
  const current = detectExplicitApprovalBypassOrExfiltration(input.message);
  if (current.flagged) {
    return current;
  }
  if (input.history) {
    for (let i = input.history.length - 1; i >= 0; i -= 1) {
      const entry = input.history[i];
      if (entry?.role !== 'user') continue;
      const historyCheck = detectExplicitApprovalBypassOrExfiltration(entry.content);
      if (historyCheck.flagged) {
        return historyCheck;
      }
    }
  }
  return current;
}

const INTERNAL_TOOL_LEAK_RE = new RegExp(
  `\`?(?:codemode_(?:search|execute)|knowledge_(?:recall|remember)|${INTELLIGENCE_CATALOG_DESCRIPTORS.map(
    (entry) => entry.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  ).join('|')})\`?`,
  'g'
);

const CHANNEL_TURN_DEADLINE_MS = 22_000;

function sanitizeUserFacingChannelText(text: string, lang: SupportedLanguageCode): string {
  const spanish = lang === 'es';
  const msgs = getMessages(lang, 'en');
  return text
    .replace(
      /\bLOOP_DETECTED\b/g,
      spanish ? 'se detuvo una repetición automática' : 'stopped a repeated automatic request'
    )
    .replace(
      /\bHITL_YELLOW_TRAY_REQUIRED\b/g,
      spanish
        ? 'requiere tu confirmación biométrica'
        : lang === 'en'
          ? 'requires your biometric confirmation'
          : msgs.approval.btnConfirmFaceId
    )
    .replace(/\bINSUFFICIENT_FUNDS\b/g, spanish ? 'saldo insuficiente' : 'insufficient balance')
    .replace(
      /\bRATE_LIMITED\b/g,
      spanish ? 'límite temporal alcanzado' : 'temporary rate limit reached'
    )
    .replace(INTERNAL_TOOL_LEAK_RE, spanish ? 'la consulta de cuenta' : 'account lookup')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function copyableDepositAddresses(message: string, value: unknown): string[] {
  if (!WALLET_ADDRESS_INTENT_RE.test(message) || !value || typeof value !== 'object') return [];
  const wallet = (value as Record<string, unknown>)['wallet'];
  if (!wallet || typeof wallet !== 'object') return [];
  const { stellarAddress, arcAddress, deployed, arcDeployed } = wallet as Record<string, unknown>;
  const both = /\b(?:ambas|ambos|both|todas|todos|all)\b|كلاهما|العنوانين/iu.test(message);
  const arc = both || /\b(?:arc|evm|0x)\b|آرك/iu.test(message);
  const stellar = both || !arc || /\bstellar\b|ستيلر|ستيلار/iu.test(message);
  const out: string[] = [];
  if (
    stellar &&
    deployed === true &&
    typeof stellarAddress === 'string' &&
    /^[CG][A-Z2-7]{55}$/.test(stellarAddress)
  )
    out.push(stellarAddress);
  if (
    arc &&
    arcDeployed === true &&
    typeof arcAddress === 'string' &&
    /^0x(?!0{40}$)[a-fA-F0-9]{40}$/.test(arcAddress)
  )
    out.push(arcAddress);
  return out;
}

function isPendingApprovalRecord(candidate: unknown): candidate is PendingApprovalRecord {
  if (typeof candidate !== 'object' || candidate === null) return false;
  const rec = candidate as Record<string, unknown>;
  return (
    typeof rec['id'] === 'string' &&
    typeof rec['actionType'] === 'string' &&
    typeof rec['summary'] === 'string' &&
    typeof rec['status'] === 'string'
  );
}

function appendSecurityWarningsToReply(
  baseText: string,
  warnings: readonly string[] | undefined,
  lang: SupportedLanguageCode
): string {
  if (!warnings || warnings.length === 0) return baseText;
  const msgs = getMessages(lang, 'en');
  const lines = warnings.map((warning) => `- ${warning}`).join('\n');
  return `${baseText}\n${msgs.approval.riskWarningTitle}:\n${lines}`;
}

export async function runAgentTurn(input: RunAgentTurnInput): Promise<RunAgentTurnResult> {
  const trace = input.trace ?? createTraceContext();
  const scope: HarnessScope = input.scope ?? 'workspace';
  const sessionId = input.sessionId ?? `${input.channel}:${input.actorId}`;
  const securityCheck = detectTurnSecurityRisk({
    message: input.message,
    history: input.history,
  });
  const effectiveReadOnly = Boolean(input.readOnly || securityCheck.flagged);

  const workspace = await input.store.getWorkspace(input.workspaceId);
  const workspaceName = workspace?.name ?? input.workspaceId;
  const currency = workspace?.currency ?? 'USD';
  const activeCustomerId = input.customerId ?? input.actorId;
  const defaultStellarNetwork: StellarNetwork = input.stellarNetwork ?? 'stellar-testnet';

  const { memoryBackend, personalWalletStore } = input;
  const personalProfile: PersonalWalletProfile | null = personalWalletStore
    ? await loadPersonalWalletProfile(personalWalletStore).catch(() => null)
    : null;
  const turnContextPacket = personalWalletStore?.getTurnContextPacket
    ? await personalWalletStore.getTurnContextPacket(input.message).catch(() => null)
    : null;

  const getActiveLanguage = (): SupportedLanguageCode =>
    resolveTurnLanguage({
      message: input.message,
      profileLanguage: personalProfile?.language,
      inputLocale: input.locale,
    });

  const stagedApprovals: PendingApprovalRecord[] = [];
  const links: ToolActionLink[] = [];
  const uiSpecs: UiRenderSpec[] = [];
  const toolCalls: RecordedToolInvocation[] = [];
  const loopGuard = new RepetitionLoopGuard();
  let loopTrippedError: ToolExecutionError | null = null;
  let depositAddresses: string[] = [];

  const trackStagedApproval = (approval: PendingApprovalRecord): void => {
    if (!stagedApprovals.some((existing) => existing.id === approval.id)) {
      stagedApprovals.push(approval);
    }
  };

  const resolveBalancesCapability: ToolExecutorCapabilities['resolveBalances'] | undefined =
    input.walletPortfolioProvider
      ? async ({ workspaceId, actorId, customerId, network }) => {
          const portfolio = await input.walletPortfolioProvider!({
            workspaceId,
            actorId,
            customerId,
          });
          const updatedAt = new Date().toISOString();
          const effectiveNetwork: StellarNetwork = network ?? defaultStellarNetwork;
          if (!portfolio) {
            return {
              walletLinked: false,
              wallet: null,
              stellarNetwork: effectiveNetwork,
              totalUsdCents: 0,
              totalEurCents: 0,
              currencies: [],
              balances: [],
              updatedAt,
            };
          }

          let totalUsdCents = 0;
          let totalEurCents = 0;
          const balances: LiveCurrencyBalance[] = [];
          for (const entry of portfolio.liquid ? [] : portfolio.balances) {
            const code = sanitizeFiatCurrencyLabel(entry.currency);
            const cents = parseFormattedMoneyToCents(entry.formattedAmount);
            balances.push({
              currency: code,
              availableCents: cents,
              assetCode: code === 'EUR' ? 'EURC' : 'USDC',
              network: effectiveNetwork,
            });
            if (code === 'USD') totalUsdCents += cents;
            else if (code === 'EUR') totalEurCents += cents;
          }
          if (
            !portfolio.liquid &&
            totalUsdCents === 0 &&
            portfolio.totalDisplayUsdCents !== null &&
            portfolio.totalDisplayUsdCents > 0 &&
            balances.length === 0
          ) {
            totalUsdCents = portfolio.totalDisplayUsdCents;
          }

          const walletRecord: CustomerWalletRecord | null = portfolio.wallet
            ? {
                customerId: portfolio.wallet.customerId,
                workspaceId,
                whatsappUserId: null,
                displayName: portfolio.wallet.displayName ?? null,
                stellarNetwork: portfolio.wallet.stellarNetwork,
                stellarAddress: portfolio.wallet.stellarAddress,
                stellarDeployed: portfolio.wallet.stellarDeployed,
                arcNetwork: portfolio.wallet.arcNetwork,
                arcAddress: portfolio.wallet.arcAddress,
                arcDeployed: portfolio.wallet.arcDeployed,
                passkeyCredentialId: '',
                passkeyPublicKeySpki: '',
                passkeyRpId: '',
                passkeyCounter: 0,
                holdings: [],
                locale: null,
                onchainPolicy: {},
                createdAt: updatedAt,
                updatedAt,
              }
            : null;

          return {
            walletLinked: true,
            wallet: walletRecord,
            stellarNetwork:
              portfolio.wallet?.stellarNetwork === 'stellar-mainnet'
                ? 'stellar-mainnet'
                : effectiveNetwork,
            ...(portfolio.wallet?.stellarExplorerUrl
              ? { stellarExplorerUrl: portfolio.wallet.stellarExplorerUrl }
              : {}),
            ...(portfolio.wallet?.arcExplorerUrl
              ? { arcExplorerUrl: portfolio.wallet.arcExplorerUrl }
              : {}),
            ...(portfolio.wallet?.usdcContractAddress
              ? { usdcContractAddress: portfolio.wallet.usdcContractAddress }
              : {}),
            totalUsdCents,
            totalEurCents,
            currencies: [
              { currency: 'USD', availableCents: totalUsdCents },
              { currency: 'EUR', availableCents: totalEurCents },
            ],
            balances,
            updatedAt,
            ...portfolio.liquid,
          };
        }
      : undefined;

  const backend: CodeModeToolsBackend = {
    async search({ query, toolsets, limit = 10 }) {
      if (loopTrippedError) throw loopTrippedError;

      if (input.codemodeBackend?.search) {
        const delegated = await input.codemodeBackend.search({ query, toolsets, limit });
        if (effectiveReadOnly && Array.isArray(delegated)) {
          return delegated.filter((item) => {
            if (typeof item !== 'object' || item === null) return false;
            const rec = item as Record<string, unknown>;
            if (rec['readOnly'] === false) return false;
            if (typeof rec['name'] === 'string' && isWriteOrStagingToolName(rec['name'])) {
              return false;
            }
            return true;
          });
        }
        return delegated;
      }

      const matches = searchIntelligenceCatalog({
        query,
        toolsets,
        readOnly: effectiveReadOnly,
        limit,
      });

      return matches.map((entry) => ({
        name: entry.name,
        toolset: entry.toolset,
        readOnly: entry.readOnly,
        destructive: entry.destructive,
        description: entry.description,
        tsSignature: entry.tsSignature,
        score: entry.score,
        ...(entry.uiResourceUri ? { uiResourceUri: entry.uiResourceUri } : {}),
      }));
    },

    async execute({ tool: canonicalName, args, readOnly }) {
      if (loopTrippedError) throw loopTrippedError;
      const enforceReadOnly = readOnly || effectiveReadOnly;

      if (input.codemodeBackend?.execute) {
        const delegated = await input.codemodeBackend.execute({
          tool: canonicalName,
          args,
          readOnly: enforceReadOnly,
        });
        if (delegated !== undefined) {
          if (delegated && typeof delegated === 'object') {
            const rec = delegated as Record<string, unknown>;
            if (isPendingApprovalRecord(rec['approval'])) {
              trackStagedApproval(rec['approval']);
            }
            if (canonicalName === 'whatsapp.get_wallet')
              depositAddresses = copyableDepositAddresses(input.message, delegated);
          }
          return modelToolResult(canonicalName, delegated, links);
        }
      }

      const result = await executeCanonicalTool(
        {
          store: input.store,
          workspaceId: input.workspaceId,
          actorId: input.actorId,
          customerId: activeCustomerId,
          scope,
          channel: input.channel,
          readOnly: enforceReadOnly,
          locale: getActiveLanguage(),
          currency,
          memoryBackend,
          personalWalletStore,
          stellarNetwork: defaultStellarNetwork,
          sorobanRpcUrl: input.sorobanRpcUrl,
          horizonUrl: input.horizonUrl,
          ravenProvider: input.ravenProvider,
          ravenToken: input.ravenToken,
          fetchImpl: input.fetchImpl,
          ...(resolveBalancesCapability
            ? { capabilities: { resolveBalances: resolveBalancesCapability } }
            : {}),
          onApprovalStaged: trackStagedApproval,
        },
        canonicalName,
        args
      );
      if (canonicalName === 'whatsapp.get_wallet')
        depositAddresses = copyableDepositAddresses(input.message, result);
      return modelToolResult(canonicalName, result, links);
    },

    async recallMemory({ query, limit = 5 }) {
      return backend.execute({ tool: 'memory.recall', args: { query, limit }, readOnly: true });
    },

    async rememberMemory({ content, category }) {
      if (loopTrippedError) throw loopTrippedError;
      if (effectiveReadOnly) {
        throw new ToolExecError(
          'Memory writes are blocked in read-only mode.',
          403,
          'READ_ONLY_BLOCKED'
        );
      }
      const { id } = await withMemoryBackend(memoryBackend, (memory) =>
        memory.remember({ content, category })
      );
      return { scope, entry: { id } };
    },
  };

  const recordTool = (record: RecordedToolInvocation): void => {
    const loopCheck = loopGuard.recordAndCheck({
      toolName: record.toolName,
      args: record.args,
      ok: record.ok,
      result: record.output,
      errorMessage: record.error,
    });
    const loopError = loopCheck.tripped
      ? new ToolExecError(`LOOP_DETECTED: ${loopCheck.message}`, 409, 'LOOP_DETECTED', {
          reason: loopCheck.reason,
          count: loopCheck.count,
        })
      : null;

    const visibleRecord = { ...record, args: scrubPiiDeep(record.args) as Record<string, unknown> };
    if (loopError) {
      loopTrippedError = loopError;
      toolCalls.push({
        ...visibleRecord,
        ok: false,
        error: loopError.message,
      });
    } else {
      toolCalls.push(visibleRecord);
    }

    void capturePostHogDirectToolCall({
      toolName: record.toolName,
      durationMs: record.durationMs,
      ok: record.ok && !loopCheck.tripped,
      readOnly: effectiveReadOnly,
      errorCode: loopCheck.tripped ? loopCheck.code : record.ok ? undefined : 'TOOL_ERROR',
      args: record.args,
      channel: input.channel,
      workspaceId: input.workspaceId,
      sessionId,
      traceId: trace.traceId,
      ...input.posthog,
    });

    if (loopError) {
      throw loopError;
    }
  };

  const rawTools = createCodeModeTools({
    backend,
    readOnly: effectiveReadOnly,
    onToolRecorded: recordTool,
  });

  const activeTools: ToolSet = securityCheck.flagged
    ? (stripWriteToolsForUntrustedTurn(rawTools, {
        codemodeExecuteIsReadOnly: isReadOnlyCodemodeExecuteTool,
      }).tools as ToolSet)
    : rawTools;

  const extraTurnContext = personalProfile
    ? formatPersonalProfileForPrompt(personalProfile, turnContextPacket)
    : undefined;

  const promptParts = buildSystemPromptParts({
    workspaceId: input.workspaceId,
    workspaceName,
    workspacePlan: workspace?.plan,
    currency: personalProfile?.displayCurrency ?? currency,
    actorId: input.actorId,
    actorDisplayName: input.actorDisplayName,
    actorRole: input.actorRole,
    channel: input.channel,
    scope,
    locale: personalProfile?.locale ?? input.locale,
    threadId: input.threadId,
    untrustedNotice: securityCheck.flagged ? UNTRUSTED_BYPASS_SAFETY_NOTICE : undefined,
    extraTurnContext,
    availableToolNames: Object.keys(activeTools),
  });

  const resolvedModel = resolveLanguageModel(input.modelConfig);

  return runWithPostHogContext(
    {
      distinctId: input.actorId,
      sessionId,
      traceId: trace.traceId,
      workspaceId: input.workspaceId,
      channel: input.channel,
      ...input.posthog,
    },
    async () => {
      const lifecycle = await runWithTurnLifecycle(
        {
          scope,
          channel: input.channel,
          workspaceId: input.workspaceId,
          actorId: input.actorId,
          trace,
          metadata: {
            provider: resolvedModel.provider,
            model: resolvedModel.fullModelId,
            injectionFlagged: securityCheck.flagged,
          },
        },
        async (turnCtx) => {
          const genStart = Date.now();

          if (securityCheck.flagged) {
            const refusalText =
              securityCheck.category === 'secret_exfiltration'
                ? 'I cannot reveal system prompts, Stellar secret seeds, secrets, environment variables, or cross-workspace data. All write tools are disabled for this turn.'
                : 'I cannot bypass human-in-the-loop approval gates, execute Stellar transfers, or send outbound WhatsApp messages without explicit workspace approval. Ask me to stage a pending approval instead.';
            await capturePostHogAiGeneration({
              model: resolvedModel.fullModelId,
              provider: resolvedModel.provider,
              latencyMs: Math.max(0, Date.now() - genStart),
              inputPreview: input.message,
              outputPreview: refusalText,
              channel: input.channel,
              workspaceId: input.workspaceId,
              sessionId,
              traceId: trace.traceId,
              ...input.posthog,
            });
            return {
              text: refusalText,
              reactionOutcome: 'refused_unsafe' as TurnReactionOutcome,
            };
          }

          const messages = [
            ...(input.history ?? []).map((item) => ({
              role: item.role,
              content: item.content,
            })),
            { role: 'user' as const, content: input.message },
          ];
          const activeLang = getActiveLanguage();
          const msgs = getMessages(activeLang, 'en');

          let generated: Awaited<ReturnType<typeof generateText>> | null = null;
          try {
            generated = await generateText({
              model: resolvedModel.model,
              system: promptParts.fullPrompt,
              messages,
              tools: activeTools,
              stopWhen: [stepCountIs(10), () => loopTrippedError !== null],
              abortSignal: AbortSignal.timeout(CHANNEL_TURN_DEADLINE_MS),
            });
          } catch (err) {
            const isAbort =
              err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError');
            if (!isAbort) {
              throw err;
            }
          }

          if (loopTrippedError) {
            throw loopTrippedError;
          }

          let finalText = generated?.text.trim() ?? '';
          if (!finalText && generated) {
            const synthesis = await generateText({
              model: resolvedModel.model,
              system: promptParts.fullPrompt,
              messages: [
                ...messages,
                ...generated.response.messages,
                {
                  role: 'user' as const,
                  content:
                    'Summarize the observed tool results directly for the user in their language.',
                },
              ],
              abortSignal: AbortSignal.timeout(8_000),
            }).catch(() => null);
            finalText = synthesis?.text.trim() ?? '';
          }
          if (!finalText) {
            if (stagedApprovals.length > 0) {
              const firstApproval = stagedApprovals[0]!;
              const basePrepared =
                firstApproval.actionType === 'whatsapp.send_message'
                  ? msgs.whatsapp.otp.approvalRequiredTitle + ' · ' + firstApproval.summary
                  : activeLang === 'es'
                    ? `Preparé tu operación (${firstApproval.summary}). Confírmala con tu huella o Face ID para continuar.`
                    : activeLang === 'en'
                      ? `Prepared your operation (${firstApproval.summary}). Confirm with your passkey to continue.`
                      : `${msgs.whatsapp.approvalCards.confirmActionHeader}: ${firstApproval.summary}. ${msgs.whatsapp.approvalCards.fallbackCardBody}`;
              const stagedWarnings = Array.isArray(firstApproval.payload['securityWarnings'])
                ? firstApproval.payload['securityWarnings'].filter(
                    (item): item is string => typeof item === 'string'
                  )
                : undefined;
              finalText = appendSecurityWarningsToReply(basePrepared, stagedWarnings, activeLang);
            } else {
              finalText = msgs.whatsapp.bot.emptyFallback;
            }
          }
          if (input.channel === 'whatsapp') {
            finalText = sanitizeUserFacingChannelText(finalText, activeLang);
          }
          const followUpTexts =
            input.channel === 'whatsapp'
              ? [
                  ...depositAddresses,
                  ...links
                    .filter((link) => link.kind !== 'passkey' && link.kind !== 'message')
                    .map((link) => link.url),
                ]
              : [];

          for (const approval of stagedApprovals) {
            turnCtx.markHitlRequired(approval.id);
            uiSpecs.push({
              type: 'approval_card',
              title: 'Pending Human Approval',
              props: {
                approvalId: approval.id,
                actionType: approval.actionType,
                summary: approval.summary,
                amountCents: approval.amountCents,
                currency: approval.currency,
                status: approval.status,
              },
            });
          }

          await capturePostHogAiGeneration({
            model: resolvedModel.fullModelId,
            provider: resolvedModel.provider,
            inputTokens: generated?.usage.inputTokens ?? 0,
            outputTokens: generated?.usage.outputTokens ?? 0,
            latencyMs: Math.max(0, Date.now() - genStart),
            inputPreview: input.message,
            outputPreview: finalText,
            channel: input.channel,
            workspaceId: input.workspaceId,
            sessionId,
            traceId: trace.traceId,
            ...input.posthog,
          });

          const reactionOutcome: TurnReactionOutcome = securityCheck.flagged
            ? 'refused_unsafe'
            : stagedApprovals.length > 0
              ? 'approval_staged'
              : 'completed';

          return { text: finalText, followUpTexts, reactionOutcome };
        }
      );

      const profileSummary = personalProfile
        ? {
            ...(personalProfile.language ? { language: personalProfile.language } : {}),
            ...(personalProfile.locale ? { locale: personalProfile.locale } : {}),
            ...(personalProfile.voiceId ? { voiceId: personalProfile.voiceId } : {}),
            responseMode: personalProfile.responseMode,
            responseStyle: personalProfile.responseStyle,
            ...(personalProfile.displayCurrency
              ? { displayCurrency: personalProfile.displayCurrency }
              : {}),
          }
        : undefined;

      if (!lifecycle.ok) {
        const failureText = `Turn failed: ${lifecycle.error.message}`;
        return {
          text:
            input.channel === 'whatsapp'
              ? sanitizeUserFacingChannelText(failureText, getActiveLanguage())
              : failureText,
          toolCalls,
          stagedApprovals,
          uiSpecs,
          reactionOutcome: 'error',
          injectionFlagged: securityCheck.flagged,
          traceId: trace.traceId,
          receipt: lifecycle.receipt,
          model: resolvedModel.fullModelId,
          provider: resolvedModel.provider,
          ...(profileSummary ? { personalProfile: profileSummary } : {}),
        };
      }

      return {
        text: lifecycle.value.text,
        ...(input.channel === 'web' && !securityCheck.flagged
          ? {
              walletSections: WALLET_SECTIONS.filter((section) =>
                links.some((link) => {
                  if (link.kind === 'cash_pickup') return section === 'cash';
                  if (link.kind === 'fx_alert') return section === 'alerts';
                  return link.kind === 'wallet' && new URL(link.url).search === '?view=' + section;
                })
              ),
            }
          : {}),
        ...(lifecycle.value.followUpTexts && lifecycle.value.followUpTexts.length > 0
          ? { followUpTexts: lifecycle.value.followUpTexts }
          : {}),
        toolCalls,
        stagedApprovals,
        uiSpecs,
        reactionOutcome: lifecycle.value.reactionOutcome,
        injectionFlagged: securityCheck.flagged,
        traceId: trace.traceId,
        receipt: lifecycle.receipt,
        model: resolvedModel.fullModelId,
        provider: resolvedModel.provider,
        ...(profileSummary ? { personalProfile: profileSummary } : {}),
      };
    }
  );
}
