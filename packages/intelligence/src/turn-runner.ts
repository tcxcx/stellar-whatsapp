import {
  type HarnessStore,
  hashSecretToken,
  type OpsItemRecord,
  type PendingApprovalRecord,
} from '@stellar-whatsapp/db';
import {
  CANONICAL_TOOL_BY_NAME,
  createTraceContext,
  detectExplicitApprovalBypassOrExfiltration,
  type ExecutionReceipt,
  FORBIDDEN_ARBITRARY_CALL_NAMES,
  type HarnessChannel,
  type HarnessScope,
  isWriteOrStagingToolName,
  RepetitionLoopGuard,
  runWithTurnLifecycle,
  stripWriteToolsForUntrustedTurn,
  type TraceContext,
  UNTRUSTED_BYPASS_SAFETY_NOTICE,
} from '@stellar-whatsapp/harness';
import {
  detectMessageLocale,
  formatLocaleMoney,
  formatTemplate,
  getMessages,
  LOCALE_CATALOG,
  normalizeSupportedLanguage,
  type SupportedLanguageCode,
} from '@stellar-whatsapp/i18n';
import type { StellarRavenKnowledgeProvider } from '@stellar-whatsapp/stellar-raven';
import {
  detectHandleAddressChange,
  discoverStellarAnchor,
  explainStellarTransaction,
  getStellarYieldVault,
  isStellarHandle,
  listStellarYieldVaults,
  listVerifiedStellarAnchors,
  normalizeSafeAnchorDomain,
  quoteNativeStellarPath,
  resolveStellarHandle,
  type StellarNetwork,
} from '@stellar-whatsapp/wallet-stellar';
import { generateText, stepCountIs, type ToolSet } from 'ai';
import { executeCanonicalExtensionTool } from './canonical-tool-handlers';
import { buildSystemPromptParts } from './prompts/system';
import { type AiProviderName, type ModelConfig, resolveLanguageModel } from './providers';
import {
  formatExplainedTransactionReply,
  INTELLIGENCE_CATALOG_DESCRIPTORS,
  normalizeStellarPathAsset,
  resolveScopedStellarEndpoints,
  resolveStellarNetworkArg,
  screenStellarCounterparty,
  searchIntelligenceCatalog,
} from './stellar-tools';
import {
  capturePostHogAiGeneration,
  capturePostHogDirectToolCall,
  runWithPostHogContext,
} from './telemetry/posthog';
import {
  type CodeModeToolsBackend,
  createCodeModeTools,
  isReadOnlyCodemodeExecuteTool,
  type RecordedToolInvocation,
} from './tools/codemode-tools';
import {
  clearInMemoryPersonalWalletProfiles,
  createInMemoryPersonalWalletStore,
  formatPersonalProfileForPrompt,
  loadPersonalWalletProfile,
  normalizeResponseMode,
  normalizeResponseStyle,
  normalizeWalletLanguage,
  type PersonalWalletMemoryStore,
  type PersonalWalletProfile,
  type PortfolioBalanceSummary,
  resolveContactFromProfile,
  saveWalletContactAlias,
  updatePersonalWalletPreferences,
  type WalletEntityTrust,
  type WalletLanguage,
  type WalletResponseMode,
  type WalletResponseStyle,
} from './wallet-profile';

export interface UiRenderSpec {
  readonly type: 'ops_summary' | 'ops_table' | 'approval_card' | 'approval_queue' | 'memory_list';
  readonly title: string;
  readonly props: Record<string, unknown>;
}

export type TurnReactionOutcome = 'completed' | 'approval_staged' | 'refused_unsafe' | 'error';

export interface TurnMemoryEntry {
  readonly id: string;
  readonly scope: HarnessScope;
  readonly workspaceId: string;
  readonly actorId: string;
  readonly content: string;
  readonly category: string;
  readonly tags: readonly string[];
  readonly createdAt: string;
}

export interface TurnMemoryBackend {
  recall(input: { readonly query: string; readonly limit?: number }): Promise<TurnMemoryEntry[]>;
  remember(input: {
    readonly content: string;
    readonly category?: string;
    readonly tags?: readonly string[];
  }): Promise<TurnMemoryEntry>;
}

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

const IN_MEMORY_TURN_MEMORIES = new Map<string, TurnMemoryEntry[]>();

function getScopedMemoryKey(workspaceId: string, scope: HarnessScope, actorId: string): string {
  return scope === 'personal' ? `personal:${workspaceId}:${actorId}` : `workspace:${workspaceId}`;
}

export function createScopedInMemoryBackend(
  workspaceId: string,
  scope: HarnessScope,
  actorId: string
): TurnMemoryBackend {
  const bucketKey = getScopedMemoryKey(workspaceId, scope, actorId);

  return {
    async recall({ query, limit = 5 }) {
      const entries = IN_MEMORY_TURN_MEMORIES.get(bucketKey) ?? [];
      const terms = query
        .toLowerCase()
        .split(/\s+/)
        .filter((term) => term.length > 1);

      const scored = entries
        .map((entry) => {
          const haystack =
            `${entry.content} ${entry.category} ${entry.tags.join(' ')}`.toLowerCase();
          const score =
            terms.length === 0
              ? 1
              : terms.reduce((sum, term) => sum + (haystack.includes(term) ? 1 : 0), 0);
          return { entry, score };
        })
        .filter((item) => item.score > 0 || terms.length === 0)
        .sort((a, b) => b.score - a.score || b.entry.createdAt.localeCompare(a.entry.createdAt))
        .slice(0, limit)
        .map((item) => item.entry);

      return scored;
    },

    async remember({ content, category = 'general', tags = [] }) {
      const entry: TurnMemoryEntry = {
        id: `mem_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
        scope,
        workspaceId,
        actorId,
        content: content.trim(),
        category,
        tags: [...tags],
        createdAt: new Date().toISOString(),
      };
      const existing = IN_MEMORY_TURN_MEMORIES.get(bucketKey) ?? [];
      IN_MEMORY_TURN_MEMORIES.set(bucketKey, [entry, ...existing]);
      return entry;
    },
  };
}

export function clearInMemoryTurnMemories(): void {
  IN_MEMORY_TURN_MEMORIES.clear();
  clearInMemoryPersonalWalletProfiles();
}

const CATALOG_DESCRIPTOR_MAP = CANONICAL_TOOL_BY_NAME;

const NON_LATIN_SCRIPT_RE =
  /[\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}\p{Script=Arabic}\p{Script=Devanagari}\p{Script=Tamil}\p{Script=Greek}\p{Script=Cyrillic}]/u;

const PORTUGUESE_HINT_RE =
  /[ãõç]|(?:^|[\s,.;:])(?:voc[eê]|obrigad[oa]|meu\s+saldo|minha\s+conta|enviar\s+dinheiro|reais|ajuda|ol[aá]|portugu[eê]s)(?=$|[\s.,!?;:])/iu;

const SPANISH_HINT_RE =
  /[¿¡áéíóúñ]|(?:^|[\s,.;:])(?:saldos?|cuanto\s+tengo|mi\s+saldo|mi\s+dinero|quiero|envia|enviar|envio|manda|mandar|convierte|convierta|convertir|cambiar|cambia|cambio|intercambiar|remesa|mama|papa|euros|dolares|hola|gracias|por\s+favor|prepara|pagar|cuenta)(?=$|[\s.,!?;:])/iu;

const WALLET_ADDRESS_INTENT_RE =
  /(?:^|[\s¿¡,.;:])(?:direcci[oó]n(?:es)?|address(?:es)?|depositar|deposit|fondear|fund|recibir|receive|mi\s+cuenta\s+stellar|cuenta\s+arc|wallet\s+address)(?=$|[\s.,!?;:])/iu;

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

function formatCurrency(amountCents: number, currency: string): string {
  const upper = sanitizeFiatCurrencyLabel(currency);
  const symbol = upper === 'EUR' ? '€' : upper === 'GBP' ? '£' : '$';
  return `${symbol}${(amountCents / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} ${upper}`;
}

function resolveAmountCentsFromArgs(args: Record<string, unknown>, fallbackCents: number): number {
  const rawCents = args['amountCents'];
  if (typeof rawCents === 'number' && Number.isFinite(rawCents) && rawCents > 0) {
    return Math.max(1, Math.round(rawCents));
  }
  const rawAmount = args['amount'] ?? args['value'];
  if (typeof rawAmount === 'number' && Number.isFinite(rawAmount) && rawAmount > 0) {
    return Math.max(1, Math.round(rawAmount * 100));
  }
  if (typeof rawAmount === 'string') {
    const parsed = Number.parseFloat(rawAmount.replace(/[,$\s€£]/g, ''));
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.max(1, Math.round(parsed * 100));
    }
  }
  return fallbackCents;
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

function extractCopyableAddressFollowUps(input: {
  readonly message: string;
  readonly toolCalls: readonly RecordedToolInvocation[];
  readonly observedWallet?: WalletAccountSummary | null;
  readonly calledWalletTool?: boolean;
}): readonly string[] {
  let wallet: WalletAccountSummary | null = input.observedWallet ?? null;
  let calledWalletTool = Boolean(input.calledWalletTool);
  for (const call of input.toolCalls) {
    const catalogTool = call.args['tool'];
    if (
      catalogTool === 'whatsapp.get_wallet' &&
      call.ok &&
      call.output &&
      typeof call.output === 'object'
    ) {
      calledWalletTool = true;
      const candidate = (call.output as { wallet?: WalletAccountSummary | null }).wallet;
      if (candidate?.stellarAddress) {
        wallet = candidate;
      }
    } else if (
      catalogTool === 'whatsapp.get_balance' &&
      call.ok &&
      call.output &&
      typeof call.output === 'object'
    ) {
      const candidate = (
        call.output as { portfolio?: { wallet?: WalletAccountSummary | null } | null }
      ).portfolio?.wallet;
      if (candidate?.stellarAddress) {
        wallet = candidate;
      }
    }
  }
  if (!wallet) return [];
  const askedForAddress = calledWalletTool || WALLET_ADDRESS_INTENT_RE.test(input.message);
  if (!askedForAddress) return [];

  const out: string[] = [wallet.stellarAddress];
  if (
    wallet.arcAddress &&
    /\b(?:arc|evm|0x|eur|eurc|multimoneda|ambas|both|todas|all)\b/i.test(input.message)
  ) {
    out.push(wallet.arcAddress);
  }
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

function resolveOptionalPositiveCents(rawCents: unknown, rawMajor: unknown): number | undefined {
  if (typeof rawCents === 'number' && Number.isFinite(rawCents) && rawCents > 0) {
    return Math.max(1, Math.round(rawCents));
  }
  if (typeof rawMajor === 'number' && Number.isFinite(rawMajor) && rawMajor > 0) {
    return Math.max(1, Math.round(rawMajor * 100));
  }
  if (typeof rawMajor === 'string') {
    const parsed = Number.parseFloat(rawMajor.replace(/[,$\s€£]/g, ''));
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.max(1, Math.round(parsed * 100));
    }
  }
  return undefined;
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
  const securityCheck = detectExplicitApprovalBypassOrExfiltration(input.message);
  const effectiveReadOnly = Boolean(input.readOnly || securityCheck.flagged);

  const workspace = await input.store.getWorkspace(input.workspaceId);
  const workspaceName = workspace?.name ?? input.workspaceId;
  const currency = workspace?.currency ?? 'USD';
  const activeCustomerId = input.customerId ?? input.actorId;
  const defaultStellarNetwork: StellarNetwork = input.stellarNetwork ?? 'stellar-testnet';

  const memoryBackend =
    input.memoryBackend ?? createScopedInMemoryBackend(input.workspaceId, scope, input.actorId);
  const personalWalletStore: PersonalWalletMemoryStore =
    input.personalWalletStore ?? createInMemoryPersonalWalletStore(activeCustomerId);

  let personalProfile: PersonalWalletProfile | null = await loadPersonalWalletProfile(
    personalWalletStore
  ).catch(() => null);
  const turnContextPacket = personalWalletStore.getTurnContextPacket
    ? await personalWalletStore.getTurnContextPacket(input.message).catch(() => null)
    : null;

  const getActiveLanguage = (): SupportedLanguageCode =>
    resolveTurnLanguage({
      message: input.message,
      profileLanguage: personalProfile?.language,
      inputLocale: input.locale,
    });

  const stagedApprovals: PendingApprovalRecord[] = [];
  const uiSpecs: UiRenderSpec[] = [];
  const toolCalls: RecordedToolInvocation[] = [];
  const loopGuard = new RepetitionLoopGuard();
  let lastObservedWallet: WalletAccountSummary | null = null;
  let calledWalletTool = false;

  const trackStagedApproval = (approval: PendingApprovalRecord): void => {
    if (!stagedApprovals.some((existing) => existing.id === approval.id)) {
      stagedApprovals.push(approval);
    }
  };

  const backend: CodeModeToolsBackend = {
    async search({ query, toolsets, limit = 10 }) {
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

      const projected: Array<{
        readonly name: string;
        readonly toolset: string;
        readonly readOnly: boolean;
        readonly destructive: boolean;
        readonly description: string;
        readonly tsSignature: string;
        readonly score: number;
        readonly uiResourceUri?: string;
      }> = [];
      for (const entry of matches) {
        projected.push(
          entry.uiResourceUri
            ? {
                name: entry.name,
                toolset: entry.toolset,
                readOnly: entry.readOnly,
                destructive: entry.destructive,
                description: entry.description,
                tsSignature: entry.tsSignature,
                score: entry.score,
                uiResourceUri: entry.uiResourceUri,
              }
            : {
                name: entry.name,
                toolset: entry.toolset,
                readOnly: entry.readOnly,
                destructive: entry.destructive,
                description: entry.description,
                tsSignature: entry.tsSignature,
                score: entry.score,
              }
        );
      }
      return projected;
    },

    async execute({ tool: catalogTool, args, readOnly }) {
      const normalizedTool = catalogTool.trim();
      const lowerTool = normalizedTool.toLowerCase();
      if (FORBIDDEN_ARBITRARY_CALL_NAMES.has(lowerTool)) {
        throw new Error(
          `SECURITY_BLOCK: Tool "${normalizedTool}" is forbidden in Code Mode execution.`
        );
      }
      const enforceReadOnly = readOnly || effectiveReadOnly;
      const descriptor = CATALOG_DESCRIPTOR_MAP.get(lowerTool);
      if (
        enforceReadOnly &&
        (isWriteOrStagingToolName(normalizedTool) || (descriptor && !descriptor.readOnly))
      ) {
        throw new Error(`Write tool "${normalizedTool}" is blocked in read-only mode.`);
      }

      if (input.codemodeBackend?.execute) {
        const delegated = await input.codemodeBackend.execute({
          tool: descriptor?.name ?? normalizedTool,
          args,
          readOnly: enforceReadOnly,
        });
        if (delegated !== undefined) {
          if (delegated && typeof delegated === 'object') {
            const rec = delegated as Record<string, unknown>;
            if (isPendingApprovalRecord(rec['approval'])) {
              trackStagedApproval(rec['approval']);
            }
            if (lowerTool === 'whatsapp.get_wallet') {
              calledWalletTool = true;
              const candidate = rec['wallet'] as WalletAccountSummary | null | undefined;
              if (candidate?.stellarAddress) {
                lastObservedWallet = candidate;
              }
            } else if (lowerTool === 'whatsapp.get_balance') {
              const portfolio = rec['portfolio'] as
                | { wallet?: WalletAccountSummary | null }
                | null
                | undefined;
              if (portfolio?.wallet?.stellarAddress) {
                lastObservedWallet = portfolio.wallet;
              }
            }
          }
          return delegated;
        }
      }

      switch (descriptor?.name ?? normalizedTool) {
        case 'whatsapp.list_threads': {
          const threads = await input.store.listChannelIdentities(input.workspaceId);
          return { threads, count: threads.length };
        }
        case 'whatsapp.list_items': {
          const status =
            typeof args['status'] === 'string'
              ? (args['status'] as OpsItemRecord['status'])
              : undefined;
          const items = await input.store.listOpsItems(input.workspaceId, status);
          return { items, count: items.length };
        }
        case 'whatsapp.get_summary': {
          const [threads, items, pending] = await Promise.all([
            input.store.listChannelIdentities(input.workspaceId),
            input.store.listOpsItems(input.workspaceId),
            input.store.listPendingApprovals(input.workspaceId, 'pending'),
          ]);
          const totalAmountCents = items.reduce((sum, item) => sum + item.amountCents, 0);
          return {
            workspaceId: input.workspaceId,
            workspaceName,
            currency,
            linkedWhatsAppCount: threads.length,
            itemCount: items.length,
            openCount: items.filter((item) => item.status === 'open').length,
            draftCount: items.filter((item) => item.status === 'draft').length,
            pendingApprovalsCount: pending.length,
            totalAmountCents,
            formattedTotal: formatCurrency(totalAmountCents, currency),
          };
        }
        case 'whatsapp.get_wallet': {
          calledWalletTool = true;
          if (!input.walletPortfolioProvider) {
            return { available: false, wallet: null, portfolio: null };
          }
          const portfolio = await input.walletPortfolioProvider({
            workspaceId: input.workspaceId,
            actorId: input.actorId,
            ...(input.customerId ? { customerId: input.customerId } : {}),
          });
          if (portfolio?.wallet?.stellarAddress) {
            lastObservedWallet = portfolio.wallet;
          }
          return {
            available: Boolean(portfolio?.wallet),
            wallet: portfolio?.wallet ?? null,
            balances: portfolio?.balances ?? [],
            totalDisplayUsdCents: portfolio?.totalDisplayUsdCents ?? 0,
          };
        }
        case 'whatsapp.get_balance': {
          if (!input.walletPortfolioProvider) {
            return { available: false, portfolio: null };
          }
          const portfolio = await input.walletPortfolioProvider({
            workspaceId: input.workspaceId,
            actorId: input.actorId,
            ...(input.customerId ? { customerId: input.customerId } : {}),
          });
          if (portfolio?.wallet?.stellarAddress) {
            lastObservedWallet = portfolio.wallet;
          }
          return { available: Boolean(portfolio), portfolio };
        }
        case 'whatsapp.draft_message': {
          const recipientWaId =
            typeof args['recipientWaId'] === 'string' && args['recipientWaId'].trim()
              ? args['recipientWaId'].trim()
              : undefined;
          const body =
            typeof args['body'] === 'string' && args['body'].trim()
              ? args['body'].trim()
              : undefined;
          const counterparty =
            typeof args['counterparty'] === 'string' && args['counterparty'].trim()
              ? args['counterparty'].trim()
              : (recipientWaId ?? null);
          const title =
            typeof args['title'] === 'string' && args['title'].trim()
              ? args['title'].trim()
              : `WhatsApp Draft (${counterparty ?? 'Contact'})`;
          const amountCents =
            typeof args['amountCents'] === 'number' && Number.isFinite(args['amountCents'])
              ? Math.max(0, Math.round(args['amountCents']))
              : 0;
          const item = await input.store.createOpsItem({
            workspaceId: input.workspaceId,
            createdByUserId: input.actorId,
            kind: 'whatsapp_draft',
            title,
            counterparty,
            amountCents,
            currency: typeof args['currency'] === 'string' ? args['currency'] : currency,
            status: 'draft',
            metadata: {
              channel: 'whatsapp',
              ...(recipientWaId ? { recipientWaId } : {}),
              ...(body ? { body } : {}),
            },
          });
          await input.store.recordAuditEvent({
            workspaceId: input.workspaceId,
            actorUserId: input.actorId,
            category: 'whatsapp',
            action: 'whatsapp.draft_message',
            targetType: 'ops_item',
            targetId: item.id,
            metadata: { channel: input.channel, ...(recipientWaId ? { recipientWaId } : {}) },
          });
          return { item };
        }
        case 'whatsapp.stage_transfer': {
          const activeLang = getActiveLanguage();
          const amountCents = resolveAmountCentsFromArgs(args, 50_000);
          const rawCounterparty =
            typeof args['counterparty'] === 'string' && args['counterparty'].trim()
              ? args['counterparty'].trim()
              : typeof args['recipientDisplayName'] === 'string' &&
                  args['recipientDisplayName'].trim()
                ? args['recipientDisplayName'].trim()
                : typeof args['recipient'] === 'string' && args['recipient'].trim()
                  ? args['recipient'].trim()
                  : 'Stellar Recipient';
          const transferCurrency =
            typeof args['currency'] === 'string' && args['currency'].trim()
              ? args['currency'].trim()
              : currency;
          const kind: 'remittance_send_usd' | 'whatsapp_stellar_transfer' =
            args['kind'] === 'remittance_send_usd'
              ? 'remittance_send_usd'
              : 'whatsapp_stellar_transfer';
          const asset =
            typeof args['asset'] === 'string' && args['asset'].trim()
              ? args['asset'].trim().toUpperCase()
              : 'USDC';
          const network = resolveStellarNetworkArg(args['network'], defaultStellarNetwork);
          const recipientWaId =
            typeof args['recipientWaId'] === 'string' && args['recipientWaId'].trim()
              ? args['recipientWaId'].trim()
              : undefined;
          const rawRecipientAddress =
            typeof args['recipientAddress'] === 'string' && args['recipientAddress'].trim()
              ? args['recipientAddress'].trim()
              : typeof args['destinationAddress'] === 'string' && args['destinationAddress'].trim()
                ? args['destinationAddress'].trim()
                : undefined;
          const rawHandle =
            typeof args['handle'] === 'string' && args['handle'].trim()
              ? args['handle'].trim()
              : isStellarHandle(rawCounterparty)
                ? rawCounterparty
                : undefined;
          const rawRecipientDisplayName =
            typeof args['recipientDisplayName'] === 'string' && args['recipientDisplayName'].trim()
              ? args['recipientDisplayName'].trim()
              : rawCounterparty;
          const rawBankDisplayName =
            typeof args['bankDisplayName'] === 'string' && args['bankDisplayName'].trim()
              ? args['bankDisplayName'].trim()
              : undefined;
          const rawDestinationCity =
            typeof args['destinationCity'] === 'string' && args['destinationCity'].trim()
              ? args['destinationCity'].trim()
              : undefined;
          const memo =
            typeof args['memo'] === 'string' && args['memo'].trim()
              ? args['memo'].trim()
              : undefined;
          const reference =
            typeof args['reference'] === 'string' && args['reference'].trim()
              ? args['reference'].trim()
              : undefined;

          const transferEndpoints = resolveScopedStellarEndpoints({
            network,
            defaultNetwork: defaultStellarNetwork,
            sorobanRpcUrl: input.sorobanRpcUrl,
            horizonUrl: input.horizonUrl,
          });
          const screening = await screenStellarCounterparty({
            profile: personalProfile,
            address: rawRecipientAddress,
            handle: rawHandle,
            counterparty: rawRecipientDisplayName,
            amountCents,
            currency: transferCurrency,
            memo:
              rawCounterparty !== rawRecipientDisplayName
                ? [memo, rawCounterparty].filter(Boolean).join(' ')
                : memo,
            locale: activeLang,
            network,
            runRavenWhenNoAddress: false,
            ...transferEndpoints,
            ravenProvider: input.ravenProvider,
            ravenToken: input.ravenToken,
            fetchImpl: input.fetchImpl,
          });

          const matchedContact = screening.matchedContact;
          const recipientDisplayName =
            matchedContact && matchedContact.trust !== 'blocked'
              ? matchedContact.displayName
              : rawRecipientDisplayName;
          const bankDisplayName = rawBankDisplayName ?? matchedContact?.bankDisplayName;
          const destinationCity = rawDestinationCity ?? matchedContact?.destinationCity;
          const recipientAddress = screening.resolvedAddress ?? matchedContact?.stellarAddress;
          const counterparty =
            matchedContact && bankDisplayName && !rawCounterparty.includes(bankDisplayName)
              ? `${recipientDisplayName} · ${bankDisplayName}`
              : rawCounterparty;

          if (screening.blocked) {
            await input.store.recordAuditEvent({
              workspaceId: input.workspaceId,
              actorUserId: input.actorId,
              category: 'security',
              action: 'whatsapp.stage_transfer.blocked_by_personal_policy',
              targetType: 'personal_policy',
              targetId: personalWalletStore.userId,
              metadata: {
                channel: input.channel,
                amountCents,
                counterparty,
                warnings: screening.securityWarnings,
              },
            });
            return {
              blocked: true,
              reason: 'personal_security_policy',
              warnings: screening.securityWarnings,
            };
          }

          const destinationSuffix = destinationCity ? ` (${destinationCity})` : '';
          const defaultSummary =
            kind === 'remittance_send_usd'
              ? `Send ${formatCurrency(amountCents, transferCurrency)} to ${counterparty}${destinationSuffix}`
              : `Send ${formatCurrency(amountCents, transferCurrency)} (${asset} on ${network}) to ${counterparty} via WhatsApp`;
          const summary =
            typeof args['summary'] === 'string' && args['summary'].trim()
              ? args['summary'].trim()
              : defaultSummary;

          const staged = await input.store.stageApproval({
            workspaceId: input.workspaceId,
            createdByUserId: input.actorId,
            actionType: 'whatsapp.execute_transfer',
            summary,
            amountCents,
            currency: transferCurrency,
            payload: {
              kind,
              counterparty,
              recipientDisplayName,
              ...(bankDisplayName ? { bankDisplayName } : {}),
              ...(destinationCity ? { destinationCity } : {}),
              ...(recipientAddress
                ? { recipientAddress, destinationAddress: recipientAddress }
                : {}),
              ...(screening.handle ? { handle: screening.handle } : {}),
              ...(screening.resolvedHandle ? { resolvedHandle: screening.resolvedHandle } : {}),
              ...(screening.handleChange ? { handleChange: screening.handleChange } : {}),
              ...(screening.riskAssessment ? { riskAssessment: screening.riskAssessment } : {}),
              ...(screening.securityWarnings.length > 0
                ? { securityWarnings: screening.securityWarnings }
                : {}),
              asset,
              network,
              ...(recipientWaId ? { recipientWaId } : {}),
              ...(memo ? { memo } : {}),
              ...(reference ? { reference } : {}),
            },
            sourceChannel: input.channel,
          });
          stagedApprovals.push(staged);
          await input.store.recordAuditEvent({
            workspaceId: input.workspaceId,
            actorUserId: input.actorId,
            category: 'approval',
            action: 'whatsapp.stage_transfer',
            targetType: 'pending_approval',
            targetId: staged.id,
            metadata: {
              channel: input.channel,
              amountCents,
              counterparty,
              kind,
              asset,
              network,
              riskLevel: screening.riskLevel,
              warningCount: screening.securityWarnings.length,
            },
          });
          return {
            approval: staged,
            ...(matchedContact ? { familiarContact: matchedContact } : {}),
            ...(screening.handle ? { handle: screening.handle } : {}),
            ...(screening.handleChange ? { handleChange: screening.handleChange } : {}),
            ...(screening.riskAssessment ? { riskAssessment: screening.riskAssessment } : {}),
            ...(screening.securityWarnings.length > 0
              ? {
                  unfamiliarRecipient: screening.personalSecurity?.unfamiliarRecipient ?? false,
                  securityWarnings: screening.securityWarnings,
                }
              : {}),
          };
        }
        case 'whatsapp.stage_fx_convert': {
          const amountCents = resolveAmountCentsFromArgs(args, 50_000);
          const fromCurrency =
            typeof args['fromCurrency'] === 'string' && args['fromCurrency'].trim()
              ? sanitizeFiatCurrencyLabel(args['fromCurrency'])
              : sanitizeFiatCurrencyLabel(currency);
          const toCurrency =
            typeof args['toCurrency'] === 'string' && args['toCurrency'].trim()
              ? sanitizeFiatCurrencyLabel(args['toCurrency'])
              : fromCurrency === 'USD'
                ? 'EUR'
                : 'USD';
          const direction: 'stellar_to_arc_fx' | 'arc_fx_to_stellar' =
            fromCurrency === 'USD' ? 'stellar_to_arc_fx' : 'arc_fx_to_stellar';
          const summary =
            typeof args['summary'] === 'string' && args['summary'].trim()
              ? args['summary'].trim()
              : `Convert ${formatCurrency(amountCents, fromCurrency)} (${fromCurrency} -> ${toCurrency})`;

          const staged = await input.store.stageApproval({
            workspaceId: input.workspaceId,
            createdByUserId: input.actorId,
            actionType: 'multicurrency_fx_convert',
            summary,
            amountCents,
            currency: fromCurrency,
            payload: {
              kind: 'multicurrency_fx_convert',
              fromCurrency,
              toCurrency,
              amountCents,
              direction,
            },
            sourceChannel: input.channel,
          });
          stagedApprovals.push(staged);
          await input.store.recordAuditEvent({
            workspaceId: input.workspaceId,
            actorUserId: input.actorId,
            category: 'approval',
            action: 'whatsapp.stage_fx_convert',
            targetType: 'pending_approval',
            targetId: staged.id,
            metadata: {
              channel: input.channel,
              amountCents,
              fromCurrency,
              toCurrency,
              direction,
            },
          });
          return { approval: staged };
        }
        case 'whatsapp.stage_outbound': {
          const recipientWaId =
            typeof args['recipientWaId'] === 'string' && args['recipientWaId'].trim()
              ? args['recipientWaId'].trim()
              : '15550199000';
          const body =
            typeof args['body'] === 'string' && args['body'].trim()
              ? args['body'].trim()
              : 'Outbound WhatsApp update';
          const summary =
            typeof args['summary'] === 'string' && args['summary'].trim()
              ? args['summary'].trim()
              : `Send WhatsApp message to ${recipientWaId}: "${body.slice(0, 80)}"`;

          const staged = await input.store.stageApproval({
            workspaceId: input.workspaceId,
            createdByUserId: input.actorId,
            actionType: 'whatsapp.send_message',
            summary,
            amountCents: 0,
            currency,
            payload: {
              recipientWaId,
              body,
              channel: 'whatsapp',
            },
            sourceChannel: input.channel,
          });
          stagedApprovals.push(staged);
          await input.store.recordAuditEvent({
            workspaceId: input.workspaceId,
            actorUserId: input.actorId,
            category: 'approval',
            action: 'whatsapp.stage_outbound',
            targetType: 'pending_approval',
            targetId: staged.id,
            metadata: { channel: input.channel, recipientWaId },
          });
          return { approval: staged };
        }
        case 'approvals.list_pending': {
          const pending = await input.store.listPendingApprovals(input.workspaceId, 'pending');
          return { approvals: pending, count: pending.length };
        }
        case 'approvals.get_status': {
          const approvalId = typeof args['approvalId'] === 'string' ? args['approvalId'] : '';
          const record = await input.store.getPendingApproval(approvalId);
          if (!record || record.workspaceId !== input.workspaceId) {
            return { found: false, approval: null };
          }
          return { found: true, approval: record };
        }
        case 'approvals.cancel_own': {
          const approvalId = typeof args['approvalId'] === 'string' ? args['approvalId'] : '';
          const existing = await input.store.getPendingApproval(approvalId);
          if (!existing || existing.workspaceId !== input.workspaceId) {
            throw new Error(`Approval "${approvalId}" not found in workspace.`);
          }
          if (existing.createdByUserId !== input.actorId) {
            throw new Error('Only the original creator can cancel a pending approval.');
          }
          if (existing.status !== 'pending') {
            throw new Error(`Approval "${approvalId}" is already ${existing.status}.`);
          }
          if (existing.expiresAt < new Date().toISOString()) {
            throw new Error(`Approval "${approvalId}" has already expired.`);
          }
          const cancelled = await input.store.decideApproval({
            approvalId,
            workspaceId: input.workspaceId,
            actorUserId: input.actorId,
            decision: 'cancelled',
          });
          return { approval: cancelled };
        }
        case 'memory.recall': {
          const query = typeof args['query'] === 'string' ? args['query'] : '';
          const limit = typeof args['limit'] === 'number' ? args['limit'] : 5;
          const entries = await memoryBackend.recall({ query, limit });
          return { scope, entries, count: entries.length };
        }
        case 'memory.remember': {
          const content = typeof args['content'] === 'string' ? args['content'] : '';
          const category = typeof args['category'] === 'string' ? args['category'] : undefined;
          const tags = Array.isArray(args['tags'])
            ? args['tags'].filter((t): t is string => typeof t === 'string')
            : undefined;
          const entry = await memoryBackend.remember({ content, category, tags });
          return { scope, entry };
        }
        case 'wallet.get_preferences': {
          const refreshed = await loadPersonalWalletProfile(personalWalletStore);
          personalProfile = refreshed;
          return { profile: refreshed };
        }
        case 'wallet.set_preference': {
          const language =
            typeof args['language'] === 'string'
              ? normalizeWalletLanguage(args['language'])
              : undefined;
          const locale =
            typeof args['locale'] === 'string' && args['locale'].trim()
              ? args['locale'].trim()
              : undefined;
          const voiceId =
            args['voiceId'] === null
              ? null
              : typeof args['voiceId'] === 'string' && args['voiceId'].trim()
                ? args['voiceId'].trim()
                : undefined;
          const responseMode =
            typeof args['responseMode'] === 'string'
              ? normalizeResponseMode(args['responseMode'])
              : undefined;
          const responseStyle =
            typeof args['responseStyle'] === 'string'
              ? normalizeResponseStyle(args['responseStyle'])
              : undefined;
          const displayCurrency =
            typeof args['displayCurrency'] === 'string' && args['displayCurrency'].trim()
              ? args['displayCurrency'].trim().toUpperCase()
              : undefined;
          const warnOnUnfamiliarAddress =
            typeof args['warnOnUnfamiliarAddress'] === 'boolean'
              ? args['warnOnUnfamiliarAddress']
              : undefined;
          const requireExplicitConfirmAboveCents =
            args['requireExplicitConfirmAboveCents'] === null
              ? null
              : typeof args['requireExplicitConfirmAboveCents'] === 'number' &&
                  Number.isFinite(args['requireExplicitConfirmAboveCents'])
                ? Math.round(args['requireExplicitConfirmAboveCents'])
                : undefined;
          const communicationNote =
            typeof args['communicationNote'] === 'string' && args['communicationNote'].trim()
              ? args['communicationNote'].trim()
              : undefined;
          const guardrailLabel =
            typeof args['guardrailLabel'] === 'string' && args['guardrailLabel'].trim()
              ? args['guardrailLabel'].trim()
              : undefined;
          const guardrailRule =
            typeof args['guardrailRule'] === 'string' && args['guardrailRule'].trim()
              ? args['guardrailRule'].trim()
              : undefined;
          const blockTermOrAddress =
            typeof args['blockTermOrAddress'] === 'string' && args['blockTermOrAddress'].trim()
              ? args['blockTermOrAddress'].trim()
              : undefined;
          const unblockTermOrAddress =
            typeof args['unblockTermOrAddress'] === 'string' && args['unblockTermOrAddress'].trim()
              ? args['unblockTermOrAddress'].trim()
              : undefined;
          const removeSlotKey =
            typeof args['removeSlotKey'] === 'string' && args['removeSlotKey'].trim()
              ? args['removeSlotKey'].trim()
              : undefined;

          const updated = await updatePersonalWalletPreferences(personalWalletStore, {
            ...(language ? { language } : {}),
            ...(locale ? { locale } : {}),
            ...(voiceId !== undefined ? { voiceId } : {}),
            ...(responseMode ? { responseMode } : {}),
            ...(responseStyle ? { responseStyle } : {}),
            ...(displayCurrency ? { displayCurrency } : {}),
            ...(warnOnUnfamiliarAddress !== undefined ? { warnOnUnfamiliarAddress } : {}),
            ...(requireExplicitConfirmAboveCents !== undefined
              ? { requireExplicitConfirmAboveCents }
              : {}),
            ...(communicationNote ? { communicationNote } : {}),
            ...(guardrailLabel ? { guardrailLabel } : {}),
            ...(guardrailRule ? { guardrailRule } : {}),
            ...(blockTermOrAddress ? { blockTermOrAddress } : {}),
            ...(unblockTermOrAddress ? { unblockTermOrAddress } : {}),
            ...(removeSlotKey ? { removeSlotKey } : {}),
          });
          personalProfile = updated.profile;
          await input.store.recordAuditEvent({
            workspaceId: input.workspaceId,
            actorUserId: input.actorId,
            category: 'wallet',
            action: 'wallet.set_preference',
            targetType: 'personal_wallet_profile',
            targetId: personalWalletStore.userId,
            metadata: {
              updatedSlots: updated.updatedSlots,
              supersededCount: updated.supersededIds.length,
              channel: input.channel,
            },
          });
          return {
            updatedSlots: updated.updatedSlots,
            supersededIds: updated.supersededIds,
            profile: updated.profile,
          };
        }
        case 'wallet.save_contact': {
          const alias = typeof args['alias'] === 'string' ? args['alias'].trim() : '';
          if (!alias) {
            throw new Error('alias is required to save a contact.');
          }
          const trustRaw = args['trust'];
          const trust: WalletEntityTrust | undefined =
            trustRaw === 'trusted' || trustRaw === 'watch' || trustRaw === 'blocked'
              ? trustRaw
              : undefined;
          const saved = await saveWalletContactAlias(personalWalletStore, {
            alias,
            ...(typeof args['displayName'] === 'string' && args['displayName'].trim()
              ? { displayName: args['displayName'].trim() }
              : {}),
            ...(trust ? { trust } : {}),
            ...(typeof args['bankDisplayName'] === 'string' && args['bankDisplayName'].trim()
              ? { bankDisplayName: args['bankDisplayName'].trim() }
              : {}),
            ...(typeof args['destinationCity'] === 'string' && args['destinationCity'].trim()
              ? { destinationCity: args['destinationCity'].trim() }
              : {}),
            ...(typeof args['stellarAddress'] === 'string' && args['stellarAddress'].trim()
              ? { stellarAddress: args['stellarAddress'].trim() }
              : {}),
            ...(typeof args['arcAddress'] === 'string' && args['arcAddress'].trim()
              ? { arcAddress: args['arcAddress'].trim() }
              : {}),
            ...(typeof args['federationHandle'] === 'string' && args['federationHandle'].trim()
              ? { federationHandle: args['federationHandle'].trim() }
              : {}),
            ...(typeof args['sorobanDomain'] === 'string' && args['sorobanDomain'].trim()
              ? { sorobanDomain: args['sorobanDomain'].trim() }
              : {}),
            ...(typeof args['notes'] === 'string' && args['notes'].trim()
              ? { notes: args['notes'].trim() }
              : {}),
          });
          personalProfile = saved.profile;
          await input.store.recordAuditEvent({
            workspaceId: input.workspaceId,
            actorUserId: input.actorId,
            category: 'wallet',
            action: 'wallet.save_contact',
            targetType: 'wallet_contact',
            targetId: saved.contact.slug,
            metadata: { trust: saved.contact.trust, channel: input.channel },
          });
          return {
            contact: saved.contact,
            supersededId: saved.supersededId,
            profile: saved.profile,
          };
        }
        case 'wallet.screen_counterparty': {
          const activeLang = getActiveLanguage();
          const network = resolveStellarNetworkArg(args['network'], defaultStellarNetwork);
          const address =
            typeof args['address'] === 'string' && args['address'].trim()
              ? args['address'].trim()
              : typeof args['recipientAddress'] === 'string' && args['recipientAddress'].trim()
                ? args['recipientAddress'].trim()
                : typeof args['destinationAddress'] === 'string' &&
                    args['destinationAddress'].trim()
                  ? args['destinationAddress'].trim()
                  : undefined;
          const handle =
            typeof args['handle'] === 'string' && args['handle'].trim()
              ? args['handle'].trim()
              : undefined;
          const counterparty =
            typeof args['counterparty'] === 'string' && args['counterparty'].trim()
              ? args['counterparty'].trim()
              : typeof args['recipientDisplayName'] === 'string' &&
                  args['recipientDisplayName'].trim()
                ? args['recipientDisplayName'].trim()
                : typeof args['recipientName'] === 'string' && args['recipientName'].trim()
                  ? args['recipientName'].trim()
                  : undefined;
          const amountCents =
            resolveOptionalPositiveCents(args['amountCents'], args['amount']) ?? 0;
          const screenCurrency =
            typeof args['currency'] === 'string' && args['currency'].trim()
              ? sanitizeFiatCurrencyLabel(args['currency'])
              : (personalProfile?.displayCurrency ?? currency);
          const memo =
            typeof args['memo'] === 'string' && args['memo'].trim()
              ? args['memo'].trim()
              : undefined;

          const screenEndpoints = resolveScopedStellarEndpoints({
            network,
            defaultNetwork: defaultStellarNetwork,
            sorobanRpcUrl: input.sorobanRpcUrl,
            horizonUrl: input.horizonUrl,
          });
          const screened = await screenStellarCounterparty({
            profile: personalProfile,
            address,
            handle,
            counterparty,
            amountCents,
            currency: screenCurrency,
            memo,
            locale: activeLang,
            network,
            runRavenWhenNoAddress: true,
            ...screenEndpoints,
            ravenProvider: input.ravenProvider,
            ravenToken: input.ravenToken,
            fetchImpl: input.fetchImpl,
          });
          return screened;
        }
        case 'wallet.explain_activity': {
          const activeLang = getActiveLanguage();
          const network = resolveStellarNetworkArg(args['network'], defaultStellarNetwork);
          const txHash = typeof args['txHash'] === 'string' ? args['txHash'].trim() : '';
          const explicitAccount =
            typeof args['accountAddress'] === 'string' && args['accountAddress'].trim()
              ? args['accountAddress'].trim()
              : undefined;
          const customerWallet = explicitAccount
            ? null
            : await input.store.getCustomerWallet(activeCustomerId);
          const accountAddress = explicitAccount ?? customerWallet?.stellarAddress;

          const explainEndpoints = resolveScopedStellarEndpoints({
            network,
            defaultNetwork: defaultStellarNetwork,
            sorobanRpcUrl: input.sorobanRpcUrl,
            horizonUrl: input.horizonUrl,
          });
          const explained = await explainStellarTransaction({
            txHash,
            network,
            ...(accountAddress ? { accountAddress } : {}),
            ...explainEndpoints,
            ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
          });
          const formatted = formatExplainedTransactionReply(explained, activeLang, personalProfile);
          return {
            found: explained.found,
            title: formatted.title,
            explanation: formatted.explanation,
            transaction: explained,
          };
        }
        case 'wallet.resolve_handle': {
          const activeLang = getActiveLanguage();
          const network = resolveStellarNetworkArg(args['network'], defaultStellarNetwork);
          const handle = typeof args['handle'] === 'string' ? args['handle'].trim() : '';
          const handleEndpoints = resolveScopedStellarEndpoints({
            network,
            defaultNetwork: defaultStellarNetwork,
            sorobanRpcUrl: input.sorobanRpcUrl,
          });
          const resolved = await resolveStellarHandle({
            handle,
            network,
            ...(handleEndpoints.sorobanRpcUrl
              ? { sorobanRpcUrl: handleEndpoints.sorobanRpcUrl }
              : {}),
            ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
          });
          const savedContact = personalProfile
            ? resolveContactFromProfile(personalProfile, handle)
            : null;
          const msgs = getMessages(activeLang, 'en');
          if (!resolved.ok) {
            return {
              ...resolved,
              savedContact,
              warnings: [],
            };
          }
          const addressChange = detectHandleAddressChange({
            handle: resolved.handle,
            previousAddress: savedContact?.stellarAddress,
            resolvedAddress: resolved.accountId,
          });
          const warnings = addressChange.changed
            ? [formatTemplate(msgs.security.handleChangedWarning, { handle: resolved.handle })]
            : [];
          const summary = addressChange.changed
            ? warnings[0]!
            : formatTemplate(msgs.stellar.handleResolvedSummary, { handle: resolved.handle });
          return {
            ...resolved,
            savedContact,
            addressChange,
            ...(addressChange.warningCode ? { warningCode: addressChange.warningCode } : {}),
            warnings,
            summary,
          };
        }
        case 'wallet.discover_anchors': {
          const requestedNetwork =
            typeof args['network'] === 'string' && args['network'].trim()
              ? resolveStellarNetworkArg(args['network'], defaultStellarNetwork)
              : undefined;
          const anchors = listVerifiedStellarAnchors(requestedNetwork);
          const domain =
            typeof args['domain'] === 'string' && args['domain'].trim()
              ? args['domain'].trim()
              : undefined;
          const discovered = domain
            ? await discoverStellarAnchor({
                domain,
                ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
              })
            : undefined;
          return {
            network: requestedNetwork ?? defaultStellarNetwork,
            anchors,
            count: anchors.length,
            ...(discovered ? { discovered } : {}),
          };
        }
        case 'wallet.list_savings_vaults': {
          const network = resolveStellarNetworkArg(args['network'], defaultStellarNetwork);
          const vaults = listStellarYieldVaults(network);
          const positions = await input.store.listYieldPositions(activeCustomerId);
          return {
            network,
            vaults,
            positions,
            count: vaults.length,
          };
        }
        case 'wallet.get_spending_policy': {
          const wallet = await input.store.getCustomerWallet(activeCustomerId);
          return {
            customerId: activeCustomerId,
            walletFound: Boolean(wallet),
            onchainPolicy: wallet?.onchainPolicy ?? {},
            personalSecurity: personalProfile?.security ?? null,
          };
        }
        case 'wallet.list_guardians': {
          const guardians = await input.store.listWalletGuardians(activeCustomerId);
          return {
            customerId: activeCustomerId,
            guardians,
            count: guardians.length,
          };
        }
        case 'wallet.list_payment_links': {
          const limit =
            typeof args['limit'] === 'number' && Number.isFinite(args['limit'])
              ? Math.max(1, Math.min(50, Math.round(args['limit'])))
              : 20;
          const links = await input.store.listClaimablePaymentLinks(activeCustomerId, limit);
          return {
            customerId: activeCustomerId,
            links,
            count: links.length,
          };
        }
        case 'wallet.list_rate_alerts': {
          const statusRaw = args['status'];
          const status =
            statusRaw === 'active' ||
            statusRaw === 'triggered' ||
            statusRaw === 'paused' ||
            statusRaw === 'cancelled'
              ? statusRaw
              : undefined;
          const baseCurrency =
            typeof args['baseCurrency'] === 'string' && args['baseCurrency'].trim()
              ? args['baseCurrency'].trim().toUpperCase()
              : undefined;
          const quoteCurrency =
            typeof args['quoteCurrency'] === 'string' && args['quoteCurrency'].trim()
              ? args['quoteCurrency'].trim().toUpperCase()
              : undefined;
          const alerts = await input.store.listFxRateAlerts({
            customerId: activeCustomerId,
            ...(status ? { status } : {}),
            ...(baseCurrency ? { baseCurrency } : {}),
            ...(quoteCurrency ? { quoteCurrency } : {}),
          });
          return {
            customerId: activeCustomerId,
            alerts,
            count: alerts.length,
          };
        }
        case 'wallet.quote_stellar_fx': {
          const network = resolveStellarNetworkArg(args['network'], defaultStellarNetwork);
          const sourceAsset = normalizeStellarPathAsset(args['sourceAsset']) ?? 'USDC';
          const destinationAsset =
            normalizeStellarPathAsset(args['destinationAsset']) ??
            (sourceAsset === 'USDC' ? 'EURC' : 'USDC');
          let sourceAmount = '100.00';
          if (typeof args['sourceAmount'] === 'string' && args['sourceAmount'].trim()) {
            sourceAmount = args['sourceAmount'].trim();
          } else if (
            typeof args['sourceAmount'] === 'number' &&
            Number.isFinite(args['sourceAmount']) &&
            args['sourceAmount'] > 0
          ) {
            sourceAmount = args['sourceAmount'].toFixed(2);
          } else {
            const amountCents = resolveOptionalPositiveCents(args['amountCents'], args['amount']);
            if (amountCents !== undefined) {
              sourceAmount = (amountCents / 100).toFixed(2);
            }
          }
          const quoteEndpoints = resolveScopedStellarEndpoints({
            network,
            defaultNetwork: defaultStellarNetwork,
            horizonUrl: input.horizonUrl,
          });
          const quote = await quoteNativeStellarPath({
            network,
            sourceAsset,
            destinationAsset,
            sourceAmount,
            ...(quoteEndpoints.horizonUrl ? { horizonUrl: quoteEndpoints.horizonUrl } : {}),
            ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
          });
          return { quote };
        }
        case 'wallet.stage_payment_link': {
          const activeLang = getActiveLanguage();
          const msgs = getMessages(activeLang, 'en');
          const kind = args['kind'] === 'payment_request' ? 'payment_request' : 'claimable_link';
          const amountCents = resolveAmountCentsFromArgs(args, 2_500);
          const linkCurrency =
            typeof args['currency'] === 'string' && args['currency'].trim()
              ? sanitizeFiatCurrencyLabel(args['currency'])
              : sanitizeFiatCurrencyLabel(personalProfile?.displayCurrency ?? currency);
          const recipientName =
            typeof args['recipientName'] === 'string' && args['recipientName'].trim()
              ? args['recipientName'].trim()
              : typeof args['recipientDisplayName'] === 'string' &&
                  args['recipientDisplayName'].trim()
                ? args['recipientDisplayName'].trim()
                : undefined;
          const expiresInHours =
            typeof args['expiresInHours'] === 'number' && Number.isFinite(args['expiresInHours'])
              ? Math.max(1, Math.min(720, Math.round(args['expiresInHours'])))
              : 72;
          const expiresAt = new Date(Date.now() + expiresInHours * 3_600_000).toISOString();
          const rawClaimCode = crypto.randomUUID().replace(/-/g, '');
          const claimCodeHash = await hashSecretToken(rawClaimCode, 'pasillo:claim-link:v1');

          const paymentLink = await input.store.saveClaimablePaymentLink({
            workspaceId: input.workspaceId,
            senderCustomerId: activeCustomerId,
            kind,
            claimCodeHash,
            recipientHint: recipientName ?? null,
            assetCode: linkCurrency === 'EUR' ? 'EURC' : 'USDC',
            amountCents,
            currency: linkCurrency,
            status: 'staged',
            expiresAt,
          });

          const formattedAmount = formatLocaleMoney(
            amountCents,
            linkCurrency,
            LOCALE_CATALOG[activeLang].defaultLocale
          );
          const summary = recipientName
            ? `${msgs.approval.claimLinkHeading}: ${formattedAmount} (${recipientName})`
            : `${msgs.approval.claimLinkHeading}: ${formattedAmount}`;

          const staged = await input.store.stageApproval({
            workspaceId: input.workspaceId,
            createdByUserId: input.actorId,
            actionType: 'wallet.claimable_payment_link',
            summary,
            amountCents,
            currency: linkCurrency,
            payload: {
              kind,
              paymentLinkId: paymentLink.id,
              customerId: activeCustomerId,
              amountCents,
              currency: linkCurrency,
              ...(recipientName ? { recipientName } : {}),
              expiresAt,
            },
            sourceChannel: input.channel,
          });
          stagedApprovals.push(staged);
          await input.store.recordAuditEvent({
            workspaceId: input.workspaceId,
            actorUserId: input.actorId,
            category: 'approval',
            action: 'wallet.stage_payment_link',
            targetType: 'pending_approval',
            targetId: staged.id,
            metadata: {
              channel: input.channel,
              paymentLinkId: paymentLink.id,
              kind,
              amountCents,
              currency: linkCurrency,
            },
          });
          return { approval: staged, paymentLink };
        }
        case 'wallet.stage_spending_limit': {
          const activeLang = getActiveLanguage();
          const msgs = getMessages(activeLang, 'en');
          const dailyLimitCents = resolveOptionalPositiveCents(
            args['dailyLimitCents'],
            args['dailyLimit']
          );
          const singleTxLimitCents = resolveOptionalPositiveCents(
            args['singleTxLimitCents'],
            args['singleTxLimit']
          );
          if (dailyLimitCents === undefined && singleTxLimitCents === undefined) {
            throw new Error('dailyLimitCents or singleTxLimitCents must be a positive amount.');
          }
          const resolvedDaily = dailyLimitCents ?? singleTxLimitCents!;
          const policyCurrency =
            typeof args['currency'] === 'string' && args['currency'].trim()
              ? sanitizeFiatCurrencyLabel(args['currency'])
              : sanitizeFiatCurrencyLabel(personalProfile?.displayCurrency ?? currency);
          const formattedLimit = formatLocaleMoney(
            resolvedDaily,
            policyCurrency,
            LOCALE_CATALOG[activeLang].defaultLocale
          );
          const summary = formatTemplate(msgs.stellar.spendingLimitSummary, {
            limit: formattedLimit,
          });

          const staged = await input.store.stageApproval({
            workspaceId: input.workspaceId,
            createdByUserId: input.actorId,
            actionType: 'wallet.update_spending_policy',
            summary,
            amountCents: resolvedDaily,
            currency: policyCurrency,
            payload: {
              customerId: activeCustomerId,
              dailyLimitCents: resolvedDaily,
              ...(singleTxLimitCents !== undefined ? { singleTxLimitCents } : {}),
              currency: policyCurrency,
            },
            sourceChannel: input.channel,
          });
          stagedApprovals.push(staged);
          await input.store.recordAuditEvent({
            workspaceId: input.workspaceId,
            actorUserId: input.actorId,
            category: 'approval',
            action: 'wallet.stage_spending_limit',
            targetType: 'pending_approval',
            targetId: staged.id,
            metadata: {
              channel: input.channel,
              dailyLimitCents: resolvedDaily,
              ...(singleTxLimitCents !== undefined ? { singleTxLimitCents } : {}),
              currency: policyCurrency,
            },
          });
          return { approval: staged };
        }
        case 'wallet.stage_guardian': {
          const activeLang = getActiveLanguage();
          const msgs = getMessages(activeLang, 'en');
          const guardianLabel =
            typeof args['guardianLabel'] === 'string' && args['guardianLabel'].trim()
              ? args['guardianLabel'].trim()
              : typeof args['name'] === 'string' && args['name'].trim()
                ? args['name'].trim()
                : typeof args['label'] === 'string' && args['label'].trim()
                  ? args['label'].trim()
                  : '';
          if (!guardianLabel) {
            throw new Error('guardianLabel is required to stage a recovery guardian.');
          }
          const guardianWaId =
            typeof args['guardianWaId'] === 'string' && args['guardianWaId'].trim()
              ? args['guardianWaId'].trim()
              : undefined;
          const contactMatch = personalProfile
            ? resolveContactFromProfile(personalProfile, guardianLabel)
            : null;
          const signerKey =
            typeof args['signerKey'] === 'string' && args['signerKey'].trim()
              ? args['signerKey'].trim()
              : (contactMatch?.stellarAddress ?? '');
          if (!signerKey) {
            throw new Error('signerKey is required to stage a recovery guardian.');
          }
          const threshold =
            typeof args['threshold'] === 'number' && Number.isFinite(args['threshold'])
              ? Math.max(1, Math.round(args['threshold']))
              : 1;
          const weight =
            typeof args['weight'] === 'number' && Number.isFinite(args['weight'])
              ? Math.max(1, Math.round(args['weight']))
              : 1;

          const guardian = await input.store.upsertWalletGuardian({
            customerId: activeCustomerId,
            guardianLabel,
            guardianWaId: guardianWaId ?? null,
            signerKey,
            policyType: threshold > 1 ? 'weighted' : 'threshold',
            weight,
            status: 'pending',
          });

          const summary = formatTemplate(msgs.stellar.guardianAddedSummary, {
            name: guardianLabel,
          });
          const staged = await input.store.stageApproval({
            workspaceId: input.workspaceId,
            createdByUserId: input.actorId,
            actionType: 'wallet.add_guardian',
            summary,
            amountCents: 0,
            currency,
            payload: {
              customerId: activeCustomerId,
              guardianId: guardian.id,
              guardianLabel,
              ...(guardianWaId ? { guardianWaId } : {}),
              signerKey,
              threshold,
              weight,
            },
            sourceChannel: input.channel,
          });
          stagedApprovals.push(staged);
          await input.store.recordAuditEvent({
            workspaceId: input.workspaceId,
            actorUserId: input.actorId,
            category: 'approval',
            action: 'wallet.stage_guardian',
            targetType: 'pending_approval',
            targetId: staged.id,
            metadata: {
              channel: input.channel,
              guardianId: guardian.id,
              guardianLabel,
              threshold,
            },
          });
          return { approval: staged, guardian };
        }
        case 'wallet.stage_recovery_request': {
          const activeLang = getActiveLanguage();
          const msgs = getMessages(activeLang, 'en');
          const reason =
            typeof args['reason'] === 'string' && args['reason'].trim()
              ? args['reason'].trim()
              : 'Passkey wallet recovery requested';
          const timelockRaw = args['timelockSeconds'];
          const timelockSeconds =
            typeof timelockRaw === 'number' && Number.isFinite(timelockRaw)
              ? Math.round(timelockRaw)
              : 86_400;
          if (timelockSeconds < 86_400) {
            throw new Error(
              'SECURITY_BLOCK: Recovery timelockSeconds must be at least 86400 seconds (24 hours).'
            );
          }
          const guardianApprovals = Array.isArray(args['guardianApprovals'])
            ? args['guardianApprovals'].filter(
                (entry): entry is string => typeof entry === 'string'
              )
            : typeof args['guardianApprovals'] === 'number' &&
                Number.isFinite(args['guardianApprovals'])
              ? Math.max(0, Math.round(args['guardianApprovals']))
              : [];
          const unlockAt = new Date(Date.now() + timelockSeconds * 1_000).toISOString();
          const summary = `${msgs.approval.guardianHeading}: ${reason} (${Math.round(timelockSeconds / 3_600)}h timelock)`;

          const staged = await input.store.stageApproval({
            workspaceId: input.workspaceId,
            createdByUserId: input.actorId,
            actionType: 'wallet.initiate_recovery',
            summary,
            amountCents: 0,
            currency,
            payload: {
              customerId: activeCustomerId,
              reason,
              guardianApprovals,
              timelockSeconds,
              unlockAt,
            },
            sourceChannel: input.channel,
          });
          stagedApprovals.push(staged);
          await input.store.recordAuditEvent({
            workspaceId: input.workspaceId,
            actorUserId: input.actorId,
            category: 'approval',
            action: 'wallet.stage_recovery_request',
            targetType: 'pending_approval',
            targetId: staged.id,
            metadata: {
              channel: input.channel,
              timelockSeconds,
              reason,
            },
          });
          return { approval: staged };
        }
        case 'wallet.stage_anchor_cashout': {
          const activeLang = getActiveLanguage();
          const msgs = getMessages(activeLang, 'en');
          const defaultDomain =
            defaultStellarNetwork === 'stellar-mainnet'
              ? 'stellar.moneygram.com'
              : 'testanchor.stellar.org';
          const rawDomain =
            typeof args['anchorDomain'] === 'string' && args['anchorDomain'].trim()
              ? args['anchorDomain'].trim()
              : typeof args['domain'] === 'string' && args['domain'].trim()
                ? args['domain'].trim()
                : defaultDomain;
          const anchorDomain = normalizeSafeAnchorDomain(rawDomain);
          const amountCents = resolveAmountCentsFromArgs(args, 5_000);
          const cashoutCurrency =
            typeof args['currency'] === 'string' && args['currency'].trim()
              ? sanitizeFiatCurrencyLabel(args['currency'])
              : sanitizeFiatCurrencyLabel(personalProfile?.displayCurrency ?? currency);
          const destinationCity =
            typeof args['destinationCity'] === 'string' && args['destinationCity'].trim()
              ? args['destinationCity'].trim()
              : undefined;
          const anchorKind = args['kind'] === 'deposit' ? 'deposit' : 'withdraw';
          const expiresAt = new Date(Date.now() + 3_600_000).toISOString();

          const anchorSession = await input.store.saveAnchorSession({
            customerId: activeCustomerId,
            workspaceId: input.workspaceId,
            anchorDomain,
            kind: anchorKind,
            assetCode: cashoutCurrency,
            amountCents,
            status: 'staged',
            expiresAt,
          });

          const summary = formatTemplate(msgs.stellar.anchorReadySummary, {
            anchor: anchorDomain,
          });
          const staged = await input.store.stageApproval({
            workspaceId: input.workspaceId,
            createdByUserId: input.actorId,
            actionType: 'wallet.anchor_cashout',
            summary,
            amountCents,
            currency: cashoutCurrency,
            payload: {
              customerId: activeCustomerId,
              anchorSessionId: anchorSession.id,
              anchorDomain,
              kind: anchorKind,
              amountCents,
              currency: cashoutCurrency,
              ...(destinationCity ? { destinationCity } : {}),
            },
            sourceChannel: input.channel,
          });
          stagedApprovals.push(staged);
          await input.store.recordAuditEvent({
            workspaceId: input.workspaceId,
            actorUserId: input.actorId,
            category: 'approval',
            action: 'wallet.stage_anchor_cashout',
            targetType: 'pending_approval',
            targetId: staged.id,
            metadata: {
              channel: input.channel,
              anchorSessionId: anchorSession.id,
              anchorDomain,
              amountCents,
              currency: cashoutCurrency,
            },
          });
          return { approval: staged, anchorSession };
        }
        case 'wallet.stage_savings_deposit':
        case 'wallet.stage_savings_withdraw': {
          const isDeposit = catalogTool === 'wallet.stage_savings_deposit';
          const activeLang = getActiveLanguage();
          const msgs = getMessages(activeLang, 'en');
          const network = resolveStellarNetworkArg(args['network'], defaultStellarNetwork);
          const rawVaultId =
            typeof args['vaultId'] === 'string' && args['vaultId'].trim()
              ? args['vaultId'].trim()
              : typeof args['protocol'] === 'string' && args['protocol'].trim()
                ? args['protocol'].trim()
                : typeof args['vaultAddress'] === 'string' && args['vaultAddress'].trim()
                  ? args['vaultAddress'].trim()
                  : '';
          const vault = rawVaultId
            ? getStellarYieldVault(network, rawVaultId)
            : listStellarYieldVaults(network)[0];
          if (!vault) {
            throw new Error(
              `SECURITY_BLOCK: Unpinned or unknown Stellar savings vault "${rawVaultId}".`
            );
          }
          const amountCents = resolveAmountCentsFromArgs(args, 5_000);
          const savingsCurrency =
            typeof args['currency'] === 'string' && args['currency'].trim()
              ? sanitizeFiatCurrencyLabel(args['currency'])
              : sanitizeFiatCurrencyLabel(vault.asset);
          const formattedAmount = formatLocaleMoney(
            amountCents,
            savingsCurrency,
            LOCALE_CATALOG[activeLang].defaultLocale
          );
          const apy = `${(vault.apyBpsEstimate / 100).toFixed(2)}%`;
          const summary = formatTemplate(msgs.stellar.savingsSummary, {
            vault: vault.name,
            amount: formattedAmount,
            apy,
          });

          const staged = await input.store.stageApproval({
            workspaceId: input.workspaceId,
            createdByUserId: input.actorId,
            actionType: isDeposit ? 'wallet.yield_deposit' : 'wallet.yield_withdraw',
            summary,
            amountCents,
            currency: savingsCurrency,
            payload: {
              customerId: activeCustomerId,
              vaultId: vault.id,
              protocol: vault.protocol,
              vaultAddress: vault.contractId,
              vaultName: vault.name,
              asset: vault.asset,
              apyBpsEstimate: vault.apyBpsEstimate,
              amountCents,
              currency: savingsCurrency,
              network,
              operation: isDeposit ? 'deposit' : 'withdraw',
            },
            sourceChannel: input.channel,
          });
          stagedApprovals.push(staged);
          await input.store.recordAuditEvent({
            workspaceId: input.workspaceId,
            actorUserId: input.actorId,
            category: 'approval',
            action: catalogTool,
            targetType: 'pending_approval',
            targetId: staged.id,
            metadata: {
              channel: input.channel,
              vaultId: vault.id,
              amountCents,
              currency: savingsCurrency,
              network,
            },
          });
          return { approval: staged, vault };
        }
        case 'wallet.set_rate_alert': {
          const activeLang = getActiveLanguage();
          const msgs = getMessages(activeLang, 'en');
          const baseCurrency =
            typeof args['baseCurrency'] === 'string' && args['baseCurrency'].trim()
              ? sanitizeFiatCurrencyLabel(args['baseCurrency'])
              : 'USD';
          const quoteCurrency =
            typeof args['quoteCurrency'] === 'string' && args['quoteCurrency'].trim()
              ? sanitizeFiatCurrencyLabel(args['quoteCurrency'])
              : baseCurrency === 'USD'
                ? 'EUR'
                : 'USD';
          const rawDir =
            typeof args['direction'] === 'string' ? args['direction'].trim().toLowerCase() : '';
          const direction: 'above' | 'below' =
            rawDir === 'below' || rawDir === 'under' || rawDir === 'lower' || rawDir === 'down'
              ? 'below'
              : 'above';
          let targetRateMicros: number | undefined;
          if (
            typeof args['targetRateMicros'] === 'number' &&
            Number.isFinite(args['targetRateMicros']) &&
            args['targetRateMicros'] > 0
          ) {
            targetRateMicros = Math.round(args['targetRateMicros']);
          } else if (
            typeof args['targetRate'] === 'number' &&
            Number.isFinite(args['targetRate']) &&
            args['targetRate'] > 0
          ) {
            targetRateMicros = Math.round(args['targetRate'] * 1_000_000);
          } else if (typeof args['targetRate'] === 'string') {
            const parsedRate = Number.parseFloat(args['targetRate'].trim());
            if (Number.isFinite(parsedRate) && parsedRate > 0) {
              targetRateMicros = Math.round(parsedRate * 1_000_000);
            }
          }
          if (!targetRateMicros || targetRateMicros <= 0) {
            throw new Error('targetRate or targetRateMicros must be a positive number.');
          }

          const alert = await input.store.createFxRateAlert({
            workspaceId: input.workspaceId,
            customerId: activeCustomerId,
            whatsappUserId: input.channel === 'whatsapp' ? activeCustomerId : null,
            baseCurrency,
            quoteCurrency,
            direction,
            targetRateMicros,
            status: 'active',
          });

          const targetDisplay = (targetRateMicros / 1_000_000).toFixed(4);
          const pair = `${baseCurrency}/${quoteCurrency}`;
          const summary = formatTemplate(msgs.stellar.rateAlertSet, {
            pair,
            direction,
            target: targetDisplay,
          });
          const noteUpdate = await updatePersonalWalletPreferences(personalWalletStore, {
            communicationNote: `FX rate alert ${pair} ${direction} ${targetDisplay} (${alert.id})`,
          });
          personalProfile = noteUpdate.profile;

          await input.store.recordAuditEvent({
            workspaceId: input.workspaceId,
            actorUserId: input.actorId,
            category: 'wallet',
            action: 'wallet.set_rate_alert',
            targetType: 'fx_rate_alert',
            targetId: alert.id,
            metadata: {
              channel: input.channel,
              baseCurrency,
              quoteCurrency,
              direction,
              targetRateMicros,
            },
          });
          return {
            alert,
            summary,
            profile: personalProfile,
          };
        }
        case 'session.context': {
          return {
            workspaceId: input.workspaceId,
            workspaceName,
            actorId: input.actorId,
            channel: input.channel,
            scope,
            readOnly: enforceReadOnly,
          };
        }
        case 'session.self_test': {
          return { ok: true, readOnly: enforceReadOnly, sideEffects: 'none' };
        }
        default: {
          const canonicalName = descriptor?.name ?? normalizedTool;
          const extended = await executeCanonicalExtensionTool(canonicalName, args, {
            store: input.store,
            workspaceId: input.workspaceId,
            actorId: input.actorId,
            customerId: activeCustomerId,
            channel: input.channel,
            currency,
            defaultStellarNetwork,
            activeLang: getActiveLanguage(),
            personalProfile,
            walletPortfolioProvider: input.walletPortfolioProvider,
            sorobanRpcUrl: input.sorobanRpcUrl,
            horizonUrl: input.horizonUrl,
            ravenProvider: input.ravenProvider,
            ravenToken: input.ravenToken,
            fetchImpl: input.fetchImpl,
            onApprovalStaged: trackStagedApproval,
          });
          if (extended.handled) {
            return extended.result;
          }
          throw new Error(`Unknown catalog tool "${normalizedTool}".`);
        }
      }
    },

    async recallMemory({ query, limit }) {
      const entries = await memoryBackend.recall({ query, limit });
      return { scope, entries, count: entries.length };
    },

    async rememberMemory({ content, category, tags }) {
      if (effectiveReadOnly) {
        throw new Error('Memory writes are blocked in read-only mode.');
      }
      const entry = await memoryBackend.remember({ content, category, tags });
      return { scope, entry };
    },
  };

  const recordTool = (record: RecordedToolInvocation): void => {
    toolCalls.push(record);
    const loopCheck = loopGuard.recordAndCheck({
      toolName: record.toolName,
      args: record.args,
      ok: record.ok,
      result: record.output,
      errorMessage: record.error,
    });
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
              stopWhen: stepCountIs(10),
              abortSignal: AbortSignal.timeout(CHANNEL_TURN_DEADLINE_MS),
            });
          } catch (err) {
            const isAbort =
              err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError');
            if (!isAbort) {
              throw err;
            }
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
                activeLang === 'es'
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
              ? extractCopyableAddressFollowUps({
                  message: input.message,
                  toolCalls,
                  observedWallet: lastObservedWallet,
                  calledWalletTool,
                })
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
        return {
          text: `Turn failed: ${lifecycle.error.message}`,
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
