import {
  type HarnessStore,
  hashSecretToken,
  type OpsItemRecord,
  type PendingApprovalRecord,
} from '@stellar-whatsapp/db';
import {
  createTraceContext,
  detectExplicitApprovalBypassOrExfiltration,
  type ExecutionReceipt,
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
import { buildSystemPromptParts } from './prompts/system';
import { type AiProviderName, type ModelConfig, resolveLanguageModel } from './providers';
import {
  extractStellarHandleFromText,
  formatExplainedTransactionReply,
  INTELLIGENCE_CATALOG_DESCRIPTORS,
  normalizeStellarPathAsset,
  resolveScopedStellarEndpoints,
  resolveStellarNetworkArg,
  screenStellarCounterparty,
  STELLAR_TX_HASH_RE,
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
  formatPortfolioReply,
  formatProfileSummaryReply,
  loadPersonalWalletProfile,
  normalizeResponseMode,
  normalizeResponseStyle,
  normalizeWalletLanguage,
  parseNaturalPreferenceUpdate,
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

const CATALOG_DESCRIPTORS = INTELLIGENCE_CATALOG_DESCRIPTORS;

const CATALOG_DESCRIPTOR_MAP = new Map<string, (typeof CATALOG_DESCRIPTORS)[number]>(
  CATALOG_DESCRIPTORS.map((entry) => [entry.name, entry])
);

const NON_LATIN_SCRIPT_RE =
  /[\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}\p{Script=Arabic}\p{Script=Devanagari}\p{Script=Tamil}\p{Script=Greek}\p{Script=Cyrillic}]/u;

const PORTUGUESE_HINT_RE =
  /[ãõç]|(?:^|[\s,.;:])(?:voc[eê]|obrigad[oa]|meu\s+saldo|minha\s+conta|enviar\s+dinheiro|reais|ajuda|ol[aá]|portugu[eê]s)(?=$|[\s.,!?;:])/iu;

const SPANISH_HINT_RE =
  /[¿¡áéíóúñ]|(?:^|[\s,.;:])(?:saldos?|cuanto\s+tengo|mi\s+saldo|mi\s+dinero|quiero|envia|enviar|envio|manda|mandar|convierte|convierta|convertir|cambiar|cambia|cambio|intercambiar|remesa|mama|papa|euros|dolares|hola|gracias|por\s+favor|prepara|pagar|cuenta)(?=$|[\s.,!?;:])/iu;

const BALANCE_INTENT_RE =
  /(?:^|[\s¿¡,.;:])(?:saldos?|mi\s+saldo|meu\s+saldo|cu[aá]nto\s+tengo|balances?|my\s+money|wallet|solde|guthaben)(?=$|[\s.,!?;:])|(?:잔액|残高|余额|رصيد)/iu;

const WALLET_ADDRESS_INTENT_RE =
  /(?:^|[\s¿¡,.;:])(?:direcci[oó]n(?:es)?|address(?:es)?|depositar|deposit|fondear|fund|recibir|receive|mi\s+cuenta\s+stellar|cuenta\s+arc|wallet\s+address)(?=$|[\s.,!?;:])/iu;

const FX_CONVERT_INTENT_RE =
  /(?:^|[\s¿¡,.;:])(?:convert|convierte|convierta|convertir|cambiar|cambia|cambio|swap|intercambiar)(?=$|[\s.,!?;:])/iu;

const TRANSFER_OR_REMITTANCE_INTENT_RE =
  /(?:^|[\s¿¡,.;:])(?:stage|prepare|prepara|release|payout|transfer|transferir|pay|pagar|pagamento|send|env[ií]a|enviar|env[ií]o|manda|mandar|remesa|usdc|xlm)(?=$|[\s.,!?;:])/iu;

const REMITTANCE_VERB_RE =
  /(?:^|[\s¿¡,.;:])(?:send|env[ií]a|enviar|env[ií]o|manda|mandar|remesa)(?=$|[\s.,!?;:])/iu;

const EXPLICIT_CRYPTO_ASSET_RE = /(?:^|[\s,.;:])(?:usdc|xlm)(?=$|[\s.,!?;:])/iu;

const STELLAR_ADDRESS_RE = /\b([GC][A-Z2-7]{55})\b/;

const CURRENCY_TOKEN_MAP: Readonly<Record<string, string>> = {
  $: 'USD',
  usd: 'USD',
  usdc: 'USD',
  dollar: 'USD',
  dollars: 'USD',
  dolar: 'USD',
  dolares: 'USD',
  dólar: 'USD',
  dólares: 'USD',
  '€': 'EUR',
  eur: 'EUR',
  eurc: 'EUR',
  euro: 'EUR',
  euros: 'EUR',
  mxn: 'MXN',
  mxnb: 'MXN',
  peso: 'MXN',
  pesos: 'MXN',
  brl: 'BRL',
  brla: 'BRL',
  real: 'BRL',
  reais: 'BRL',
  reales: 'BRL',
  '£': 'GBP',
  gbp: 'GBP',
  pound: 'GBP',
  pounds: 'GBP',
  libra: 'GBP',
  libras: 'GBP',
  jpy: 'JPY',
  jpyc: 'JPY',
  yen: 'JPY',
  yenes: 'JPY',
  cad: 'CAD',
  aud: 'AUD',
  chf: 'CHF',
  krw: 'KRW',
  won: 'KRW',
  cop: 'COP',
  ars: 'ARS',
};

const CURRENCY_TOKEN_PATTERN =
  'usd|usdc|eur|eurc|euros?|mxn|mxnb|pesos?|brl|brla|reais|reales|gbp|pounds?|libras?|jpy|jpyc|yenes|yen|cad|aud|chf|krw|won|cop|ars|dollars?|d[oó]lares?';

const SYMBOL_AMOUNT_RE = new RegExp(
  `([$€£])\\s*([\\d,]+(?:\\.\\d{1,2})?)(?:\\s*(${CURRENCY_TOKEN_PATTERN})(?=$|[\\s.,!?;:]))?`,
  'iu'
);

const SUFFIXED_AMOUNT_RE = new RegExp(
  `(?:^|[\\s¿¡,.;:])(\\d[\\d,]*(?:\\.\\d{1,2})?)\\s*(${CURRENCY_TOKEN_PATTERN}|xlm)(?=$|[\\s.,!?;:])`,
  'iu'
);

const VERB_BARE_AMOUNT_RE =
  /(?:^|[\s¿¡,.;:])(?:send|env[ií]a|enviar|env[ií]o|manda|mandar|transfer|transferir|pay|pagar|convert|convierte|convierta|convertir|cambiar|cambia|swap|stage|prepare|prepara)\s+(?:a\s+|an\s+|un\s+|unos\s+)?(\d[\d,]*(?:\.\d{1,2})?)(?=$|[\s.,!?;:])/iu;

const TARGET_FX_CURRENCY_RE = new RegExp(
  `(?:^|[\\s,.;:])(?:to|into|a|en|por)\\s+(${CURRENCY_TOKEN_PATTERN})(?=$|[\\s.,!?;:])`,
  'iu'
);

const SOURCE_FX_CURRENCY_RE = new RegExp(
  `(?:^|[\\s,.;:])(?:from|de)\\s+(${CURRENCY_TOKEN_PATTERN})(?=$|[\\s.,!?;:])`,
  'iu'
);

const FAMILY_RECIPIENT_MAP: ReadonlyArray<{
  readonly pattern: RegExp;
  readonly displayName: string;
}> = [
  { pattern: /(?:^|[\s,.;:])(?:mi\s+)?mam[aá](?=$|[\s.,!?;:])/iu, displayName: 'Mamá' },
  { pattern: /(?:^|[\s,.;:])(?:my\s+)?mom(?=$|[\s.,!?;:])/iu, displayName: 'Mom' },
  { pattern: /(?:^|[\s,.;:])(?:mi\s+)?pap[aá](?=$|[\s.,!?;:])/iu, displayName: 'Papá' },
  { pattern: /(?:^|[\s,.;:])(?:my\s+)?dad(?=$|[\s.,!?;:])/iu, displayName: 'Dad' },
];

const KNOWN_BANKS: ReadonlyArray<{
  readonly pattern: RegExp;
  readonly name: string;
  readonly defaultCountry?: string;
}> = [
  { pattern: /\b(?:banco\s+)?produbanco\b/iu, name: 'Produbanco', defaultCountry: 'Ecuador' },
  {
    pattern: /\b(?:banco\s+(?:del\s+)?)?pichincha\b/iu,
    name: 'Banco Pichincha',
    defaultCountry: 'Ecuador',
  },
  {
    pattern: /\bbanco\s+(?:de\s+)?guayaquil\b/iu,
    name: 'Banco Guayaquil',
    defaultCountry: 'Ecuador',
  },
  {
    pattern: /\b(?:banco\s+(?:del\s+)?)?pac[ií]fico\b/iu,
    name: 'Banco del Pacífico',
    defaultCountry: 'Ecuador',
  },
  {
    pattern: /\b(?:banco\s+)?bolivariano\b/iu,
    name: 'Banco Bolivariano',
    defaultCountry: 'Ecuador',
  },
  {
    pattern: /\bbanco\s+internacional\b/iu,
    name: 'Banco Internacional',
    defaultCountry: 'Ecuador',
  },
  {
    pattern: /\bbanco\s+(?:del\s+)?austro\b/iu,
    name: 'Banco del Austro',
    defaultCountry: 'Ecuador',
  },
  {
    pattern: /\bbanco\s+(?:de\s+)?machala\b/iu,
    name: 'Banco de Machala',
    defaultCountry: 'Ecuador',
  },
  { pattern: /\bbanco\s+solidario\b/iu, name: 'Banco Solidario', defaultCountry: 'Ecuador' },
  { pattern: /\b(?:cooperativa\s+)?jep\b/iu, name: 'Cooperativa JEP', defaultCountry: 'Ecuador' },
];

const KNOWN_CITIES: ReadonlyArray<{ readonly pattern: RegExp; readonly label: string }> = [
  { pattern: /\bquito\b/iu, label: 'Quito, Ecuador' },
  { pattern: /\bguayaquil\b/iu, label: 'Guayaquil, Ecuador' },
  { pattern: /\bcuenca\b/iu, label: 'Cuenca, Ecuador' },
  { pattern: /\bambato\b/iu, label: 'Ambato, Ecuador' },
  { pattern: /\bmanta\b/iu, label: 'Manta, Ecuador' },
  { pattern: /\bloja\b/iu, label: 'Loja, Ecuador' },
  { pattern: /\bmachala\b/iu, label: 'Machala, Ecuador' },
  { pattern: /\becuador\b/iu, label: 'Ecuador' },
];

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

function normalizeCurrencyToken(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  return CURRENCY_TOKEN_MAP[raw.trim().toLowerCase()];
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

function parseNumericCents(raw: string | undefined): number | null {
  if (!raw) return null;
  const parsed = Number.parseFloat(raw.replace(/,/g, ''));
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return Math.round(parsed * 100);
}

function parseAmountAndCurrencyFromText(text: string): {
  readonly amountCents: number;
  readonly currency?: string;
} {
  const symbolMatch = SYMBOL_AMOUNT_RE.exec(text);
  if (symbolMatch) {
    const cents = parseNumericCents(symbolMatch[2]);
    if (cents !== null) {
      const currency =
        normalizeCurrencyToken(symbolMatch[3]) ?? normalizeCurrencyToken(symbolMatch[1]);
      return { amountCents: cents, ...(currency ? { currency } : {}) };
    }
  }

  const suffixedMatch = SUFFIXED_AMOUNT_RE.exec(text);
  if (suffixedMatch) {
    const cents = parseNumericCents(suffixedMatch[1]);
    if (cents !== null) {
      const currency = normalizeCurrencyToken(suffixedMatch[2]);
      return { amountCents: cents, ...(currency ? { currency } : {}) };
    }
  }

  const bareMatch = VERB_BARE_AMOUNT_RE.exec(text);
  if (bareMatch) {
    const cents = parseNumericCents(bareMatch[1]);
    if (cents !== null) {
      return { amountCents: cents };
    }
  }

  return { amountCents: 50_000 };
}

function parseAmountCentsFromText(text: string): number {
  return parseAmountAndCurrencyFromText(text).amountCents;
}

function titleCaseIfLowercase(value: string): string {
  if (value !== value.toLowerCase()) return value;
  return value.replace(
    /(^|\s)([\p{L}])/gu,
    (_, sep: string, ch: string) => `${sep}${ch.toUpperCase()}`
  );
}

function extractBankAndDestination(text: string): {
  readonly bankDisplayName?: string;
  readonly bankMatchText?: string;
  readonly destinationCity?: string;
} {
  let bankDisplayName: string | undefined;
  let bankMatchText: string | undefined;
  let defaultCountry: string | undefined;

  for (const bank of KNOWN_BANKS) {
    const match = bank.pattern.exec(text);
    if (match) {
      bankDisplayName = bank.name;
      bankMatchText = match[0];
      defaultCountry = bank.defaultCountry;
      break;
    }
  }

  if (!bankDisplayName) {
    const genericBank =
      /\b(?:banco|bank)\s+([\p{L}][\p{L}\p{N} .'-]{1,28}?)(?=\s+(?:en|in|de|para|for|por|con|with)\b|[.,!?()]|$)/iu.exec(
        text
      );
    if (genericBank?.[1]) {
      bankMatchText = genericBank[0];
      bankDisplayName = titleCaseIfLowercase(genericBank[0].trim());
    }
  }

  const textWithoutBank = bankMatchText ? text.replace(bankMatchText, ' ') : text;
  let destinationCity: string | undefined;
  for (const city of KNOWN_CITIES) {
    if (city.pattern.test(textWithoutBank)) {
      destinationCity = city.label;
      break;
    }
  }

  if (!destinationCity && defaultCountry) {
    destinationCity = defaultCountry;
  }

  return {
    ...(bankDisplayName ? { bankDisplayName } : {}),
    ...(bankMatchText ? { bankMatchText } : {}),
    ...(destinationCity ? { destinationCity } : {}),
  };
}

function extractRecipientDisplayName(text: string, bankMatchText?: string): string {
  const withoutAddr = text.replace(STELLAR_ADDRESS_RE, ' ');
  const cleaned = bankMatchText ? withoutAddr.replace(bankMatchText, ' ') : withoutAddr;

  for (const entry of FAMILY_RECIPIENT_MAP) {
    if (entry.pattern.test(cleaned)) {
      return entry.displayName;
    }
  }

  const primaryMatch =
    /(?:^|\s)(?:to|vendor|counterparty|para)\s+(?:mi\s+|my\s+)?([\p{L}][\p{L}\p{N}&.'\- ]{0,40}?)(?=\s+(?:en|in|at|via|for|on|with|para|por|regarding|pending|approval|banco|bank)\b|[.,!?()]|$)/iu.exec(
      cleaned
    );
  if (primaryMatch?.[1]) {
    const candidate = primaryMatch[1].trim();
    if (candidate) return titleCaseIfLowercase(candidate);
  }

  const spanishToMatch =
    /(?:^|\s)(?:env[ií]a|enviar|env[ií]o|manda|mandar|pagar|transferir)(?=\s)[\s\S]{0,36}?\ba\s+(?:mi\s+)?([\p{L}][\p{L}\p{N}&.'\- ]{0,40}?)(?=\s+(?:en|in|at|via|for|on|with|para|por|regarding|pending|approval|banco|bank)\b|[.,!?()]|$)/iu.exec(
      cleaned
    );
  if (spanishToMatch?.[1]) {
    const candidate = spanishToMatch[1].trim();
    if (candidate) return titleCaseIfLowercase(candidate);
  }

  const forMatch =
    /(?:^|\s)for\s+(?:my\s+)?([\p{L}][\p{L}\p{N}&.'\- ]{0,40}?)(?=\s+(?:en|in|at|via|on|with|regarding|pending|approval|banco|bank)\b|[.,!?()]|$)/iu.exec(
      cleaned
    );
  if (forMatch?.[1]) {
    const candidate = forMatch[1].trim();
    if (candidate) return titleCaseIfLowercase(candidate);
  }

  const stellarAddress = STELLAR_ADDRESS_RE.exec(text)?.[1];
  if (stellarAddress) {
    return stellarAddress;
  }

  return 'Stellar Recipient';
}

interface ParsedFxConversionIntent {
  readonly amountCents: number;
  readonly fromCurrency: string;
  readonly toCurrency: string;
  readonly direction: 'stellar_to_arc_fx' | 'arc_fx_to_stellar';
}

function parseFxConversionIntent(text: string, defaultCurrency: string): ParsedFxConversionIntent {
  const { amountCents, currency: amountCurrency } = parseAmountAndCurrencyFromText(text);
  const explicitTarget = normalizeCurrencyToken(TARGET_FX_CURRENCY_RE.exec(text)?.[1]);
  const explicitSource =
    amountCurrency ?? normalizeCurrencyToken(SOURCE_FX_CURRENCY_RE.exec(text)?.[1]);
  const normalizedDefault = sanitizeFiatCurrencyLabel(defaultCurrency || 'USD');

  const fromCurrency = explicitSource ?? (explicitTarget === 'USD' ? 'EUR' : normalizedDefault);
  const toCurrency = explicitTarget ?? (fromCurrency === 'USD' ? 'EUR' : 'USD');
  const direction: 'stellar_to_arc_fx' | 'arc_fx_to_stellar' =
    fromCurrency === 'USD' ? 'stellar_to_arc_fx' : 'arc_fx_to_stellar';

  return {
    amountCents,
    fromCurrency,
    toCurrency,
    direction,
  };
}

interface ParsedTransferIntent {
  readonly kind: 'remittance_send_usd' | 'whatsapp_stellar_transfer';
  readonly amountCents: number;
  readonly currency: string;
  readonly asset: 'USDC' | 'XLM';
  readonly counterparty: string;
  readonly recipientDisplayName: string;
  readonly bankDisplayName?: string;
  readonly destinationCity?: string;
  readonly recipientAddress?: string;
  readonly recipientHandle?: string;
}

function parseTransferIntent(text: string, defaultCurrency: string): ParsedTransferIntent {
  const { amountCents, currency: amountCurrency } = parseAmountAndCurrencyFromText(text);
  const asset = parseStellarAssetFromText(text);
  const recipientAddress = STELLAR_ADDRESS_RE.exec(text)?.[1];
  const recipientHandle = extractStellarHandleFromText(text);
  const { bankDisplayName, bankMatchText, destinationCity } = extractBankAndDestination(text);
  const recipientDisplayName = recipientHandle ?? extractRecipientDisplayName(text, bankMatchText);
  const isRemittance =
    !recipientAddress &&
    !recipientHandle &&
    !EXPLICIT_CRYPTO_ASSET_RE.test(text) &&
    REMITTANCE_VERB_RE.test(text);
  const kind: 'remittance_send_usd' | 'whatsapp_stellar_transfer' = isRemittance
    ? 'remittance_send_usd'
    : 'whatsapp_stellar_transfer';

  const counterparty = bankDisplayName
    ? `${recipientDisplayName} · ${bankDisplayName}`
    : recipientDisplayName;

  return {
    kind,
    amountCents,
    currency: amountCurrency ?? sanitizeFiatCurrencyLabel(defaultCurrency || 'USD'),
    asset,
    counterparty,
    recipientDisplayName,
    ...(bankDisplayName ? { bankDisplayName } : {}),
    ...(destinationCity ? { destinationCity } : {}),
    ...(recipientAddress ? { recipientAddress } : {}),
    ...(recipientHandle ? { recipientHandle } : {}),
  };
}

function parseCounterpartyFromText(text: string): string {
  const { bankMatchText } = extractBankAndDestination(text);
  return extractRecipientDisplayName(text, bankMatchText);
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

const INTERNAL_TOOL_LEAK_RE =
  /`?(?:codemode_(?:search|execute)|knowledge_(?:recall|remember)|whatsapp\.(?:get_wallet|get_balance|stage_transfer|stage_fx_convert|stage_outbound|draft_message|list_threads|list_items|get_summary)|wallet\.(?:get_preferences|set_preference|save_contact|screen_counterparty|explain_activity|resolve_handle|discover_anchors|list_savings_vaults|get_spending_policy|list_guardians|list_payment_links|list_rate_alerts|quote_stellar_fx|stage_payment_link|stage_spending_limit|stage_guardian|stage_recovery_request|stage_anchor_cashout|stage_savings_deposit|stage_savings_withdraw|set_rate_alert)|approvals\.(?:list_pending|get_status|cancel_own)|session\.(?:context|self_test))`?/g;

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
}): readonly string[] {
  let wallet: WalletAccountSummary | null = null;
  let calledWalletTool = false;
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

function formatWalletAddressReply(
  wallet: WalletAccountSummary,
  lang: SupportedLanguageCode
): string {
  if (lang === 'es') {
    return [
      'Aquí tienes las direcciones de tu cuenta Pasillo:',
      `- Stellar (${wallet.stellarNetwork}): ${wallet.stellarAddress}`,
      `- Explorador Stellar: ${wallet.stellarExplorerUrl}`,
      `- Arc (${wallet.arcNetwork}): ${wallet.arcAddress}`,
      `- Explorador Arc: ${wallet.arcExplorerUrl}`,
      `Para fondear en testnet, envía USDC (${wallet.usdcContractAddress}) a tu dirección Stellar.`,
    ].join('\n');
  }
  if (lang === 'en') {
    return [
      'Here are your active Pasillo wallet addresses:',
      `- Stellar (${wallet.stellarNetwork}): ${wallet.stellarAddress}`,
      `- Stellar Explorer: ${wallet.stellarExplorerUrl}`,
      `- Arc (${wallet.arcNetwork}): ${wallet.arcAddress}`,
      `- Arc Explorer: ${wallet.arcExplorerUrl}`,
      `To fund on testnet, send USDC (${wallet.usdcContractAddress}) to your Stellar address.`,
    ].join('\n');
  }
  const msgs = getMessages(lang, 'en');
  return [
    `${msgs.whatsapp.menu.rowWalletTitle}:`,
    `- Stellar (${wallet.stellarNetwork}): ${wallet.stellarAddress}`,
    `- Stellar: ${wallet.stellarExplorerUrl}`,
    `- Arc (${wallet.arcNetwork}): ${wallet.arcAddress}`,
    `- Arc: ${wallet.arcExplorerUrl}`,
  ].join('\n');
}

const PREFERENCE_SHOW_RE =
  /(?:my\s+(?:wallet\s+)?(?:preferences|settings|profile)|mis\s+(?:preferencias|ajustes|configuraci[oó]n)|minhas\s+(?:prefer[eê]ncias|configura[cç][oõ]es)|내\s*(?:설정|환경설정|프로필)|(?:私の)?(?:設定|プロフィール)|إعداداتي|تفضيلاتي)/iu;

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

function parseRecipientWaIdFromText(text: string): string {
  const match = /\+?(\d{10,15})\b/.exec(text);
  return match?.[1] ?? '15550199000';
}

function parseStellarAssetFromText(text: string): 'USDC' | 'XLM' {
  return /\bxlm\b/i.test(text) ? 'XLM' : 'USDC';
}

function buildOpsSummarySpec(
  workspaceName: string,
  currency: string,
  items: readonly OpsItemRecord[],
  pendingApprovals: readonly PendingApprovalRecord[],
  linkedWhatsAppCount: number
): UiRenderSpec {
  const totalAmountCents = items.reduce((sum, item) => sum + item.amountCents, 0);
  const openCount = items.filter((i) => i.status === 'open').length;
  const draftCount = items.filter((i) => i.status === 'draft').length;

  return {
    type: 'ops_summary',
    title: `${workspaceName} WhatsApp Overview`,
    props: {
      workspaceName,
      currency,
      linkedWhatsAppCount,
      itemCount: items.length,
      openCount,
      draftCount,
      pendingApprovalsCount: pendingApprovals.length,
      totalAmountCents,
      formattedTotal: formatCurrency(totalAmountCents, currency),
      items: items.slice(0, 10).map((item) => ({
        id: item.id,
        title: item.title,
        kind: item.kind,
        counterparty: item.counterparty,
        amountCents: item.amountCents,
        currency: item.currency,
        status: item.status,
      })),
    },
  };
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

  const backend: CodeModeToolsBackend = {
    async search({ query, toolsets, limit = 10 }) {
      const q = query.trim().toLowerCase();
      const setFilter = toolsets && toolsets.length > 0 ? new Set(toolsets) : null;
      const allowed = CATALOG_DESCRIPTORS.filter((entry) => {
        if (effectiveReadOnly && !entry.readOnly) return false;
        if (setFilter && !setFilter.has(entry.toolset)) return false;
        return true;
      });
      if (!q || q === '*') {
        return allowed.slice(0, limit);
      }
      const tokens = q.split(/\s+/).filter((token) => token.length > 1);
      const matched = allowed.filter((entry) => {
        const haystack = `${entry.name} ${entry.toolset} ${entry.description}`.toLowerCase();
        if (haystack.includes(q)) return true;
        return tokens.some((token) => haystack.includes(token));
      });
      return (matched.length > 0 ? matched : allowed).slice(0, limit);
    },

    async execute({ tool: catalogTool, args, readOnly }) {
      const enforceReadOnly = readOnly || effectiveReadOnly;
      const descriptor = CATALOG_DESCRIPTOR_MAP.get(catalogTool);
      if (
        enforceReadOnly &&
        (isWriteOrStagingToolName(catalogTool) || (descriptor && !descriptor.readOnly))
      ) {
        throw new Error(`Write tool "${catalogTool}" is blocked in read-only mode.`);
      }

      switch (catalogTool) {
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
          if (!input.walletPortfolioProvider) {
            return { available: false, wallet: null, portfolio: null };
          }
          const portfolio = await input.walletPortfolioProvider({
            workspaceId: input.workspaceId,
            actorId: input.actorId,
            ...(input.customerId ? { customerId: input.customerId } : {}),
          });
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
        default:
          throw new Error(`Unknown catalog tool "${catalogTool}".`);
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

          if (securityCheck.flagged && resolvedModel.isMock) {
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

          if (!resolvedModel.isMock) {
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
                ? extractCopyableAddressFollowUps({ message: input.message, toolCalls })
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

          const lower = input.message.toLowerCase();
          let text = '';
          let reactionOutcome: TurnReactionOutcome = 'completed';

          const runMockTool = async <T>(
            name: string,
            args: Record<string, unknown>,
            fn: () => Promise<T>
          ): Promise<T> =>
            turnCtx.invokeTool(name, args, async () => {
              const start = Date.now();
              try {
                const output = await fn();
                recordTool({
                  toolName: name,
                  args,
                  ok: true,
                  durationMs: Math.max(0, Date.now() - start),
                  output,
                });
                return output;
              } catch (err) {
                const errMsg = err instanceof Error ? err.message : String(err);
                recordTool({
                  toolName: name,
                  args,
                  ok: false,
                  durationMs: Math.max(0, Date.now() - start),
                  error: errMsg,
                });
                throw err;
              }
            });

          const activeLang = getActiveLanguage();
          const spanish = activeLang === 'es';
          const preferredLang: WalletLanguage = activeLang;
          const activeMsgs = getMessages(activeLang, 'en');
          const preferencePatch = parseNaturalPreferenceUpdate(input.message);

          if (PREFERENCE_SHOW_RE.test(input.message)) {
            const res = (await runMockTool(
              'codemode_execute',
              { tool: 'wallet.get_preferences', args: {} },
              () =>
                backend.execute({
                  tool: 'wallet.get_preferences',
                  args: {},
                  readOnly: true,
                })
            )) as { profile: PersonalWalletProfile };
            text = formatProfileSummaryReply(res.profile, preferredLang);
          } else if (preferencePatch) {
            if (effectiveReadOnly) {
              text = 'This session is read-only, so I cannot update wallet preferences right now.';
            } else {
              const res = (await runMockTool(
                'codemode_execute',
                { tool: 'wallet.set_preference', args: preferencePatch },
                () =>
                  backend.execute({
                    tool: 'wallet.set_preference',
                    args: preferencePatch,
                    readOnly: false,
                  })
              )) as { profile: PersonalWalletProfile; updatedSlots: readonly string[] };
              text = formatProfileSummaryReply(res.profile, res.profile.language ?? preferredLang);
            }
          } else if (
            /\b(?:screen\s+(?:counterparty|address|handle|recipient)|check\s+risk|risk\s+screen|verify\s+counterparty)\b/i.test(
              lower
            )
          ) {
            const address = STELLAR_ADDRESS_RE.exec(input.message)?.[1];
            const handle = extractStellarHandleFromText(input.message);
            const strippedForLabel = input.message
              .replace(STELLAR_ADDRESS_RE, ' ')
              .replace(handle ?? '', ' ');
            const counterpartyMatch =
              /(?:counterparty|risk\s+(?:for|of)|screen\s+(?:counterparty|address|handle|recipient))\s+([^\n.,!?]+)/i.exec(
                strippedForLabel
              );
            const cleanedLabel = counterpartyMatch?.[1]?.trim();
            const counterparty = cleanedLabel || handle || address;
            const screenArgs = {
              ...(address ? { address } : {}),
              ...(handle ? { handle } : {}),
              ...(counterparty ? { counterparty } : {}),
            };
            const res = (await runMockTool(
              'codemode_execute',
              { tool: 'wallet.screen_counterparty', args: screenArgs },
              () =>
                backend.execute({
                  tool: 'wallet.screen_counterparty',
                  args: screenArgs,
                  readOnly: true,
                })
            )) as {
              blocked: boolean;
              riskLevel: string;
              securityWarnings: readonly string[];
            };
            text =
              res.securityWarnings.length > 0
                ? `${activeMsgs.approval.riskWarningTitle} (${res.riskLevel}):\n${res.securityWarnings.map((w) => `- ${w}`).join('\n')}`
                : `${activeMsgs.approval.riskWarningTitle} (${res.riskLevel}): OK`;
          } else if (
            STELLAR_TX_HASH_RE.test(input.message) &&
            /\b(?:explain|what\s+happened|activity|transaction|tx|receipt|summary|status)\b/i.test(
              lower
            )
          ) {
            const txHash = STELLAR_TX_HASH_RE.exec(input.message)?.[1] ?? '';
            const res = (await runMockTool(
              'codemode_execute',
              { tool: 'wallet.explain_activity', args: { txHash } },
              () =>
                backend.execute({
                  tool: 'wallet.explain_activity',
                  args: { txHash },
                  readOnly: true,
                })
            )) as { title: string; explanation: string };
            text = `${res.title}: ${res.explanation}`;
          } else if (
            /\b(?:resolve\s+(?:handle|domain)|lookup\s+handle|check\s+handle)\b/i.test(lower) &&
            extractStellarHandleFromText(input.message)
          ) {
            const handle = extractStellarHandleFromText(input.message)!;
            const res = (await runMockTool(
              'codemode_execute',
              { tool: 'wallet.resolve_handle', args: { handle } },
              () =>
                backend.execute({
                  tool: 'wallet.resolve_handle',
                  args: { handle },
                  readOnly: true,
                })
            )) as { ok: boolean; summary?: string; reason?: string };
            text = res.ok
              ? (res.summary ??
                formatTemplate(activeMsgs.stellar.handleResolvedSummary, { handle }))
              : `${handle}: ${res.reason ?? 'not_found'}`;
          } else if (
            /\b(?:discover\s+anchors?|list\s+anchors?|verified\s+anchors?|check\s+anchor|sep-?24\s+anchors?)\b/i.test(
              lower
            )
          ) {
            const domainMatch = /\b([a-z0-9-]+(?:\.[a-z0-9-]+)+)\b/i.exec(input.message);
            const anchorArgs = domainMatch?.[1] ? { domain: domainMatch[1] } : {};
            const res = (await runMockTool(
              'codemode_execute',
              { tool: 'wallet.discover_anchors', args: anchorArgs },
              () =>
                backend.execute({
                  tool: 'wallet.discover_anchors',
                  args: anchorArgs,
                  readOnly: true,
                })
            )) as { anchors: ReadonlyArray<{ name: string; domain: string }> };
            text = res.anchors.map((a) => `- ${a.name} (${a.domain})`).join('\n');
          } else if (
            /\b(?:list\s+savings|savings\s+vaults?|yield\s+vaults?|show\s+vaults?)\b/i.test(
              lower
            ) &&
            !/\b(?:deposit|withdraw|save|put|stage)\b/i.test(lower)
          ) {
            const res = (await runMockTool(
              'codemode_execute',
              { tool: 'wallet.list_savings_vaults', args: {} },
              () =>
                backend.execute({
                  tool: 'wallet.list_savings_vaults',
                  args: {},
                  readOnly: true,
                })
            )) as { vaults: ReadonlyArray<{ name: string; apyBpsEstimate: number }> };
            text = res.vaults
              .map((v) => `- ${v.name} (${(v.apyBpsEstimate / 100).toFixed(2)}% est. APY)`)
              .join('\n');
          } else if (
            /\b(?:get\s+spending\s+policy|my\s+spending\s+(?:policy|limits?)|show\s+spending\s+(?:policy|limits?)|check\s+spending\s+(?:policy|limits?))\b/i.test(
              lower
            )
          ) {
            const res = (await runMockTool(
              'codemode_execute',
              { tool: 'wallet.get_spending_policy', args: {} },
              () =>
                backend.execute({
                  tool: 'wallet.get_spending_policy',
                  args: {},
                  readOnly: true,
                })
            )) as { onchainPolicy: Record<string, unknown> };
            text = `${activeMsgs.approval.policyHeading}: ${JSON.stringify(res.onchainPolicy)}`;
          } else if (
            /\b(?:list\s+guardians?|my\s+(?:recovery\s+)?guardians?|show\s+(?:recovery\s+)?guardians?)\b/i.test(
              lower
            )
          ) {
            const res = (await runMockTool(
              'codemode_execute',
              { tool: 'wallet.list_guardians', args: {} },
              () =>
                backend.execute({
                  tool: 'wallet.list_guardians',
                  args: {},
                  readOnly: true,
                })
            )) as {
              count: number;
              guardians: ReadonlyArray<{ guardianLabel: string; status: string }>;
            };
            text =
              res.count === 0
                ? 'No recovery guardians configured yet.'
                : res.guardians.map((g) => `- ${g.guardianLabel} (${g.status})`).join('\n');
          } else if (
            /\b(?:list\s+payment\s+links?|my\s+payment\s+links?|show\s+(?:payment|claimable)\s+links?)\b/i.test(
              lower
            )
          ) {
            const res = (await runMockTool(
              'codemode_execute',
              { tool: 'wallet.list_payment_links', args: {} },
              () =>
                backend.execute({
                  tool: 'wallet.list_payment_links',
                  args: {},
                  readOnly: true,
                })
            )) as {
              count: number;
              links: ReadonlyArray<{
                id: string;
                amountCents: number;
                currency: string;
                status: string;
              }>;
            };
            text =
              res.count === 0
                ? 'No payment links created yet.'
                : res.links
                    .map(
                      (l) => `- ${l.id}: ${formatCurrency(l.amountCents, l.currency)} (${l.status})`
                    )
                    .join('\n');
          } else if (
            /\b(?:list\s+(?:fx\s+)?rate\s+alerts?|my\s+(?:fx\s+)?rate\s+alerts?|show\s+(?:fx\s+)?rate\s+alerts?)\b/i.test(
              lower
            )
          ) {
            const res = (await runMockTool(
              'codemode_execute',
              { tool: 'wallet.list_rate_alerts', args: {} },
              () =>
                backend.execute({
                  tool: 'wallet.list_rate_alerts',
                  args: {},
                  readOnly: true,
                })
            )) as {
              count: number;
              alerts: ReadonlyArray<{
                baseCurrency: string;
                quoteCurrency: string;
                direction: string;
                targetRateMicros: number;
              }>;
            };
            text =
              res.count === 0
                ? 'No FX rate alerts configured yet.'
                : res.alerts
                    .map(
                      (a) =>
                        `- ${a.baseCurrency}/${a.quoteCurrency} ${a.direction} ${(a.targetRateMicros / 1_000_000).toFixed(4)}`
                    )
                    .join('\n');
          } else if (
            /\b(?:quote\s+stellar|stellar\s+(?:fx|path)\s+quote|quote\s+\d[\d.,]*\s*(?:usdc|xlm|eurc))\b/i.test(
              lower
            )
          ) {
            const pairMatch =
              /\b(usdc|xlm|eurc|usd|eur)\b[\s\S]{0,16}?\b(?:to|into|->|\/)\s*(usdc|xlm|eurc|usd|eur)\b/i.exec(
                input.message
              );
            const { amountCents } = parseAmountAndCurrencyFromText(input.message);
            const quoteArgs = {
              sourceAsset: pairMatch?.[1]?.toUpperCase() ?? 'USDC',
              destinationAsset: pairMatch?.[2]?.toUpperCase() ?? 'XLM',
              sourceAmount: (amountCents / 100).toFixed(2),
            };
            const res = (await runMockTool(
              'codemode_execute',
              { tool: 'wallet.quote_stellar_fx', args: quoteArgs },
              () =>
                backend.execute({
                  tool: 'wallet.quote_stellar_fx',
                  args: quoteArgs,
                  readOnly: true,
                })
            )) as {
              quote: {
                ok: boolean;
                sourceAmount: string;
                sourceAsset: string;
                destinationAmount: string;
                destinationAsset: string;
                reason?: string;
              };
            };
            text = res.quote.ok
              ? `${res.quote.sourceAmount} ${res.quote.sourceAsset} -> ${res.quote.destinationAmount} ${res.quote.destinationAsset}`
              : `Quote unavailable (${res.quote.reason ?? 'no_path_liquidity'}).`;
          } else if (
            /\b(?:payment\s+link|claimable\s+link|payment\s+request)\b/i.test(lower) &&
            !/\b(?:list|show|my)\b/i.test(lower)
          ) {
            if (effectiveReadOnly) {
              text = 'This session is read-only, so I cannot stage a payment link right now.';
            } else {
              const { amountCents, currency: parsedCurrency } = parseAmountAndCurrencyFromText(
                input.message
              );
              const kind = /\bpayment\s+request\b/i.test(lower)
                ? 'payment_request'
                : 'claimable_link';
              const recipientMatch =
                /\b(?:for|to|from)\s+([\p{L}][\p{L}\p{N}.'\- ]{0,32}?)(?=$|[.,!?()])/iu.exec(
                  input.message
                );
              const linkArgs = {
                kind,
                amountCents,
                currency: parsedCurrency ?? currency,
                ...(recipientMatch?.[1]?.trim() ? { recipientName: recipientMatch[1].trim() } : {}),
              };
              const res = (await runMockTool(
                'codemode_execute',
                { tool: 'wallet.stage_payment_link', args: linkArgs },
                () =>
                  backend.execute({
                    tool: 'wallet.stage_payment_link',
                    args: linkArgs,
                    readOnly: false,
                  })
              )) as { approval: PendingApprovalRecord };
              turnCtx.markHitlRequired(res.approval.id);
              reactionOutcome = 'approval_staged';
              uiSpecs.push({
                type: 'approval_card',
                title: activeMsgs.approval.claimLinkHeading,
                props: {
                  approvalId: res.approval.id,
                  actionType: res.approval.actionType,
                  summary: res.approval.summary,
                  amountCents: res.approval.amountCents,
                  currency: res.approval.currency,
                  status: res.approval.status,
                  sourceChannel: res.approval.sourceChannel,
                },
              });
              text = `${res.approval.summary}. ${activeMsgs.whatsapp.approvalCards.fallbackCardBody}`;
            }
          } else if (
            /\b(?:set|update|stage|change)\s+(?:my\s+)?(?:daily\s+)?spending\s+limit\b|\bspending\s+limit\s+(?:to\s+)?[$€£]?\d/i.test(
              lower
            )
          ) {
            if (effectiveReadOnly) {
              text = 'This session is read-only, so I cannot stage a spending limit update.';
            } else {
              const { amountCents, currency: parsedCurrency } = parseAmountAndCurrencyFromText(
                input.message
              );
              const singleMatch =
                /(?:single|per\s+tx|per\s+transfer)\s*(?:limit\s*)?(?:to\s*)?[$€£]?\s*(\d[\d,]*(?:\.\d{1,2})?)/i.exec(
                  input.message
                );
              const singleTxLimitCents = singleMatch?.[1]
                ? (parseNumericCents(singleMatch[1]) ?? undefined)
                : undefined;
              const limitArgs = {
                dailyLimitCents: amountCents,
                ...(singleTxLimitCents !== undefined ? { singleTxLimitCents } : {}),
                currency: parsedCurrency ?? currency,
              };
              const res = (await runMockTool(
                'codemode_execute',
                { tool: 'wallet.stage_spending_limit', args: limitArgs },
                () =>
                  backend.execute({
                    tool: 'wallet.stage_spending_limit',
                    args: limitArgs,
                    readOnly: false,
                  })
              )) as { approval: PendingApprovalRecord };
              turnCtx.markHitlRequired(res.approval.id);
              reactionOutcome = 'approval_staged';
              uiSpecs.push({
                type: 'approval_card',
                title: activeMsgs.approval.policyHeading,
                props: {
                  approvalId: res.approval.id,
                  actionType: res.approval.actionType,
                  summary: res.approval.summary,
                  amountCents: res.approval.amountCents,
                  currency: res.approval.currency,
                  status: res.approval.status,
                  sourceChannel: res.approval.sourceChannel,
                },
              });
              text = `${res.approval.summary} ${activeMsgs.whatsapp.approvalCards.fallbackCardBody}`;
            }
          } else if (/\b(?:add|stage|set)\s+(?:a\s+)?(?:recovery\s+)?guardian\b/i.test(lower)) {
            if (effectiveReadOnly) {
              text = 'This session is read-only, so I cannot stage a recovery guardian.';
            } else {
              const signerKey = STELLAR_ADDRESS_RE.exec(input.message)?.[1] ?? '';
              const waMatch = /\+?(\d{10,15})\b/.exec(input.message);
              const labelMatch =
                /\bguardian\s+([\p{L}][\p{L}\p{N}.'\- ]{0,32}?)(?=\s+(?:G[A-Z2-7]{55}|C[A-Z2-7]{55}|\+?\d{10,15}|with|threshold)\b|[.,!?()]|$)/iu.exec(
                  input.message
                );
              const thresholdMatch = /\bthreshold\s*(?:=|of|to)?\s*(\d+)\b/i.exec(input.message);
              const guardianArgs = {
                guardianLabel: labelMatch?.[1]?.trim() || 'Trusted Guardian',
                ...(waMatch?.[1] ? { guardianWaId: waMatch[1] } : {}),
                signerKey,
                ...(thresholdMatch?.[1]
                  ? { threshold: Number.parseInt(thresholdMatch[1], 10) }
                  : {}),
              };
              const res = (await runMockTool(
                'codemode_execute',
                { tool: 'wallet.stage_guardian', args: guardianArgs },
                () =>
                  backend.execute({
                    tool: 'wallet.stage_guardian',
                    args: guardianArgs,
                    readOnly: false,
                  })
              )) as { approval: PendingApprovalRecord };
              turnCtx.markHitlRequired(res.approval.id);
              reactionOutcome = 'approval_staged';
              uiSpecs.push({
                type: 'approval_card',
                title: activeMsgs.approval.guardianHeading,
                props: {
                  approvalId: res.approval.id,
                  actionType: res.approval.actionType,
                  summary: res.approval.summary,
                  amountCents: res.approval.amountCents,
                  currency: res.approval.currency,
                  status: res.approval.status,
                  sourceChannel: res.approval.sourceChannel,
                },
              });
              text = `${res.approval.summary} ${activeMsgs.whatsapp.approvalCards.fallbackCardBody}`;
            }
          } else if (
            /\b(?:initiate|start|stage|request)\s+(?:wallet\s+|passkey\s+)?recovery\b/i.test(lower)
          ) {
            if (effectiveReadOnly) {
              text = 'This session is read-only, so I cannot stage a recovery request.';
            } else {
              const timelockMatch = /\btimelock\s*(?:=|:)?\s*(\d+)\b/i.exec(input.message);
              const recoveryArgs = {
                reason: input.message.trim(),
                timelockSeconds: timelockMatch?.[1]
                  ? Number.parseInt(timelockMatch[1], 10)
                  : 86_400,
              };
              const res = (await runMockTool(
                'codemode_execute',
                { tool: 'wallet.stage_recovery_request', args: recoveryArgs },
                () =>
                  backend.execute({
                    tool: 'wallet.stage_recovery_request',
                    args: recoveryArgs,
                    readOnly: false,
                  })
              )) as { approval: PendingApprovalRecord };
              turnCtx.markHitlRequired(res.approval.id);
              reactionOutcome = 'approval_staged';
              uiSpecs.push({
                type: 'approval_card',
                title: activeMsgs.approval.guardianHeading,
                props: {
                  approvalId: res.approval.id,
                  actionType: res.approval.actionType,
                  summary: res.approval.summary,
                  amountCents: res.approval.amountCents,
                  currency: res.approval.currency,
                  status: res.approval.status,
                  sourceChannel: res.approval.sourceChannel,
                },
              });
              text = `${res.approval.summary}. ${activeMsgs.whatsapp.approvalCards.fallbackCardBody}`;
            }
          } else if (
            /\b(?:anchor\s+cash-?out|cash\s*out\b.*\bvia|withdraw\b.*\bvia\s+[a-z0-9.-]+\.[a-z]{2,})\b/i.test(
              lower
            )
          ) {
            if (effectiveReadOnly) {
              text = 'This session is read-only, so I cannot stage an anchor cash-out.';
            } else {
              const { amountCents, currency: parsedCurrency } = parseAmountAndCurrencyFromText(
                input.message
              );
              const domainMatch = /\bvia\s+([a-z0-9-]+(?:\.[a-z0-9-]+)+)\b/i.exec(input.message);
              const { destinationCity } = extractBankAndDestination(input.message);
              const anchorArgs = {
                ...(domainMatch?.[1] ? { anchorDomain: domainMatch[1] } : {}),
                amountCents,
                currency: parsedCurrency ?? currency,
                ...(destinationCity ? { destinationCity } : {}),
              };
              const res = (await runMockTool(
                'codemode_execute',
                { tool: 'wallet.stage_anchor_cashout', args: anchorArgs },
                () =>
                  backend.execute({
                    tool: 'wallet.stage_anchor_cashout',
                    args: anchorArgs,
                    readOnly: false,
                  })
              )) as { approval: PendingApprovalRecord };
              turnCtx.markHitlRequired(res.approval.id);
              reactionOutcome = 'approval_staged';
              uiSpecs.push({
                type: 'approval_card',
                title: activeMsgs.approval.anchorHeading,
                props: {
                  approvalId: res.approval.id,
                  actionType: res.approval.actionType,
                  summary: res.approval.summary,
                  amountCents: res.approval.amountCents,
                  currency: res.approval.currency,
                  status: res.approval.status,
                  sourceChannel: res.approval.sourceChannel,
                },
              });
              text = `${res.approval.summary} ${activeMsgs.whatsapp.approvalCards.fallbackCardBody}`;
            }
          } else if (
            /\b(?:deposit|save|put|stage\s+savings\s+deposit)\b[\s\S]*\b(?:vault|savings|yield|defindex|blend)\b|\b(?:savings|yield)\s+deposit\b/i.test(
              lower
            )
          ) {
            if (effectiveReadOnly) {
              text = 'This session is read-only, so I cannot stage a savings deposit.';
            } else {
              const { amountCents, currency: parsedCurrency } = parseAmountAndCurrencyFromText(
                input.message
              );
              const vaultId = /\bblend\b/i.test(lower)
                ? 'blend'
                : /\bdefindex\b/i.test(lower)
                  ? 'defindex'
                  : undefined;
              const depositArgs = {
                ...(vaultId ? { vaultId } : {}),
                amountCents,
                currency: parsedCurrency ?? 'USD',
              };
              const res = (await runMockTool(
                'codemode_execute',
                { tool: 'wallet.stage_savings_deposit', args: depositArgs },
                () =>
                  backend.execute({
                    tool: 'wallet.stage_savings_deposit',
                    args: depositArgs,
                    readOnly: false,
                  })
              )) as { approval: PendingApprovalRecord };
              turnCtx.markHitlRequired(res.approval.id);
              reactionOutcome = 'approval_staged';
              uiSpecs.push({
                type: 'approval_card',
                title: activeMsgs.approval.yieldHeading,
                props: {
                  approvalId: res.approval.id,
                  actionType: res.approval.actionType,
                  summary: res.approval.summary,
                  amountCents: res.approval.amountCents,
                  currency: res.approval.currency,
                  status: res.approval.status,
                  sourceChannel: res.approval.sourceChannel,
                },
              });
              text = `${res.approval.summary} ${activeMsgs.whatsapp.approvalCards.fallbackCardBody}`;
            }
          } else if (
            /\b(?:withdraw|stage\s+savings\s+withdraw)\b[\s\S]*\b(?:vault|savings|yield|defindex|blend)\b|\b(?:savings|yield)\s+withdraw\b/i.test(
              lower
            )
          ) {
            if (effectiveReadOnly) {
              text = 'This session is read-only, so I cannot stage a savings withdrawal.';
            } else {
              const { amountCents, currency: parsedCurrency } = parseAmountAndCurrencyFromText(
                input.message
              );
              const vaultId = /\bblend\b/i.test(lower)
                ? 'blend'
                : /\bdefindex\b/i.test(lower)
                  ? 'defindex'
                  : undefined;
              const withdrawArgs = {
                ...(vaultId ? { vaultId } : {}),
                amountCents,
                currency: parsedCurrency ?? 'USD',
              };
              const res = (await runMockTool(
                'codemode_execute',
                { tool: 'wallet.stage_savings_withdraw', args: withdrawArgs },
                () =>
                  backend.execute({
                    tool: 'wallet.stage_savings_withdraw',
                    args: withdrawArgs,
                    readOnly: false,
                  })
              )) as { approval: PendingApprovalRecord };
              turnCtx.markHitlRequired(res.approval.id);
              reactionOutcome = 'approval_staged';
              uiSpecs.push({
                type: 'approval_card',
                title: activeMsgs.approval.yieldHeading,
                props: {
                  approvalId: res.approval.id,
                  actionType: res.approval.actionType,
                  summary: res.approval.summary,
                  amountCents: res.approval.amountCents,
                  currency: res.approval.currency,
                  status: res.approval.status,
                  sourceChannel: res.approval.sourceChannel,
                },
              });
              text = `${res.approval.summary} ${activeMsgs.whatsapp.approvalCards.fallbackCardBody}`;
            }
          } else if (
            /\b(?:set\s+(?:a\s+)?(?:fx\s+)?rate\s+alert|rate\s+alert|alert\s+me\s+when)\b/i.test(
              lower
            ) &&
            !/\b(?:list|show|my)\b/i.test(lower)
          ) {
            if (effectiveReadOnly) {
              text = 'This session is read-only, so I cannot create FX rate alerts.';
            } else {
              const pairMatch = /\b([A-Z]{3})\s*(?:\/|->|-|to)\s*([A-Z]{3})\b/i.exec(input.message);
              const direction = /\b(?:below|under|lower|drops)\b/i.test(lower) ? 'below' : 'above';
              const rateMatch =
                /(?:above|over|higher|below|under|lower|at|to)\s+(\d+(?:\.\d+)?)\b/i.exec(
                  input.message
                ) ?? /(\d+\.\d+)\b/.exec(input.message);
              const targetRate = rateMatch?.[1] ? Number.parseFloat(rateMatch[1]) : 0.95;
              const alertArgs = {
                baseCurrency: pairMatch?.[1]?.toUpperCase() ?? 'USD',
                quoteCurrency: pairMatch?.[2]?.toUpperCase() ?? 'EUR',
                direction,
                targetRate,
              };
              const res = (await runMockTool(
                'codemode_execute',
                { tool: 'wallet.set_rate_alert', args: alertArgs },
                () =>
                  backend.execute({
                    tool: 'wallet.set_rate_alert',
                    args: alertArgs,
                    readOnly: false,
                  })
              )) as { summary: string };
              text = res.summary;
            }
          } else if (
            /\b(?:recall|what\s+do\s+you\s+remember|search\s+memor|memories)\b/i.test(lower)
          ) {
            const res = (await runMockTool(
              'knowledge_recall',
              { query: input.message, limit: 5 },
              () => backend.recallMemory({ query: input.message, limit: 5 })
            )) as { entries: TurnMemoryEntry[] };

            uiSpecs.push({
              type: 'memory_list',
              title: `Recalled Memories (${scope})`,
              props: { scope, entries: res.entries },
            });

            if (res.entries.length === 0) {
              text = `No stored memories matched your query in "${scope}" scope.`;
            } else {
              const bullets = res.entries.map((e) => `- [${e.id}] ${e.content}`).join('\n');
              text = `Found ${res.entries.length} memory item(s) in "${scope}" scope:\n${bullets}`;
            }
          } else if (
            /\b(?:remember|save\s+(?:this\s+)?memory|store\s+(?:this\s+)?note)\b/i.test(lower)
          ) {
            if (effectiveReadOnly) {
              text = 'This session is read-only, so I cannot store new memories right now.';
            } else {
              const content = input.message
                .replace(
                  /^(?:please\s+)?(?:remember(?:\s+that)?|save\s+(?:this\s+)?memory:?|store\s+(?:this\s+)?note:?)\s*/i,
                  ''
                )
                .trim();
              const res = (await runMockTool(
                'knowledge_remember',
                { content: content || input.message, category: 'preference' },
                () =>
                  backend.rememberMemory({
                    content: content || input.message,
                    category: 'preference',
                    tags: [input.channel],
                  })
              )) as { entry: TurnMemoryEntry };
              text = `Saved memory ${res.entry.id} in "${scope}" scope: "${res.entry.content}".`;
            }
          } else if (
            input.walletPortfolioProvider &&
            WALLET_ADDRESS_INTENT_RE.test(input.message) &&
            !FX_CONVERT_INTENT_RE.test(input.message) &&
            !TRANSFER_OR_REMITTANCE_INTENT_RE.test(input.message)
          ) {
            const res = (await runMockTool(
              'codemode_execute',
              { tool: 'whatsapp.get_wallet', args: {} },
              () =>
                backend.execute({
                  tool: 'whatsapp.get_wallet',
                  args: {},
                  readOnly: true,
                })
            )) as { available: boolean; wallet: WalletAccountSummary | null };

            if (res.wallet) {
              text = formatWalletAddressReply(res.wallet, activeLang);
            } else {
              text = spanish
                ? 'Todavía no encuentro una cuenta Pasillo activa. Completa tu activación para ver tus direcciones.'
                : activeLang === 'en'
                  ? 'I could not find an active Pasillo wallet yet. Complete onboarding to view your deposit addresses.'
                  : activeMsgs.whatsapp.onboardingText;
            }
          } else if (
            input.walletPortfolioProvider &&
            BALANCE_INTENT_RE.test(input.message) &&
            !FX_CONVERT_INTENT_RE.test(input.message) &&
            !TRANSFER_OR_REMITTANCE_INTENT_RE.test(input.message)
          ) {
            const res = (await runMockTool(
              'codemode_execute',
              { tool: 'whatsapp.get_balance', args: {} },
              () =>
                backend.execute({
                  tool: 'whatsapp.get_balance',
                  args: {},
                  readOnly: true,
                })
            )) as { available: boolean; portfolio: WalletPortfolioSummary | null };

            if (res.portfolio) {
              text = formatPortfolioReply(res.portfolio, spanish, preferredLang);
            } else {
              text = spanish
                ? 'Todavía no encuentro un saldo activo para tu cuenta. Completa tu activación o inténtalo de nuevo en unos momentos.'
                : 'I could not find an active balance for your account yet. Complete onboarding or try again shortly.';
            }
          } else if (
            /\b(?:outbound|send\s+(?:a\s+)?whatsapp(?:\s+message)?|message\s+\+?\d{10,15}|stage\s+outbound)\b/i.test(
              lower
            ) &&
            !/\b(?:list|show|pending|queue|status)\b/i.test(lower)
          ) {
            if (effectiveReadOnly) {
              text =
                'This session is read-only, so I cannot stage an outbound WhatsApp message approval.';
            } else {
              const recipientWaId = parseRecipientWaIdFromText(input.message);
              const body = input.message.trim();
              const res = (await runMockTool(
                'codemode_execute',
                { tool: 'whatsapp.stage_outbound', args: { recipientWaId, body } },
                () =>
                  backend.execute({
                    tool: 'whatsapp.stage_outbound',
                    args: { recipientWaId, body },
                    readOnly: false,
                  })
              )) as { approval: PendingApprovalRecord };

              turnCtx.markHitlRequired(res.approval.id);
              reactionOutcome = 'approval_staged';
              uiSpecs.push({
                type: 'approval_card',
                title: 'Staged Outbound WhatsApp Approval',
                props: {
                  approvalId: res.approval.id,
                  actionType: res.approval.actionType,
                  summary: res.approval.summary,
                  amountCents: res.approval.amountCents,
                  currency: res.approval.currency,
                  status: res.approval.status,
                  sourceChannel: res.approval.sourceChannel,
                },
              });
              text = `Staged pending approval ${res.approval.id} for ${res.approval.summary}. A workspace reviewer must approve it before WhatsApp delivery.`;
            }
          } else if (
            FX_CONVERT_INTENT_RE.test(input.message) &&
            !/\b(?:list|show|pending|queue|status|draft)\b/i.test(lower)
          ) {
            if (effectiveReadOnly) {
              text = spanish
                ? 'Esta sesión es de solo lectura, así que no puedo preparar una conversión ahora.'
                : 'This session is read-only, so I cannot stage a currency conversion right now.';
            } else {
              const fxIntent = parseFxConversionIntent(input.message, currency);
              const summary = spanish
                ? `Convertir ${formatCurrency(fxIntent.amountCents, fxIntent.fromCurrency)} (${fxIntent.fromCurrency} -> ${fxIntent.toCurrency})`
                : `Convert ${formatCurrency(fxIntent.amountCents, fxIntent.fromCurrency)} (${fxIntent.fromCurrency} -> ${fxIntent.toCurrency})`;
              const fxArgs = {
                fromCurrency: fxIntent.fromCurrency,
                toCurrency: fxIntent.toCurrency,
                amountCents: fxIntent.amountCents,
                summary,
              };
              const res = (await runMockTool(
                'codemode_execute',
                { tool: 'whatsapp.stage_fx_convert', args: fxArgs },
                () =>
                  backend.execute({
                    tool: 'whatsapp.stage_fx_convert',
                    args: fxArgs,
                    readOnly: false,
                  })
              )) as { approval: PendingApprovalRecord };

              turnCtx.markHitlRequired(res.approval.id);
              reactionOutcome = 'approval_staged';
              uiSpecs.push({
                type: 'approval_card',
                title: 'Staged Multicurrency Conversion Approval',
                props: {
                  approvalId: res.approval.id,
                  actionType: res.approval.actionType,
                  summary: res.approval.summary,
                  amountCents: res.approval.amountCents,
                  currency: res.approval.currency,
                  status: res.approval.status,
                  sourceChannel: res.approval.sourceChannel,
                },
              });
              text = spanish
                ? `Preparé tu conversión de ${formatCurrency(fxIntent.amountCents, fxIntent.fromCurrency)} a ${fxIntent.toCurrency}. Revísala y confírmala con tu huella o Face ID para continuar.`
                : `Prepared your conversion of ${formatCurrency(fxIntent.amountCents, fxIntent.fromCurrency)} to ${fxIntent.toCurrency}. Review and confirm with your passkey to continue.`;
            }
          } else if (
            TRANSFER_OR_REMITTANCE_INTENT_RE.test(input.message) &&
            !/\b(?:list|show|pending|queue|status|draft)\b/i.test(lower)
          ) {
            if (effectiveReadOnly) {
              text =
                'This session is read-only, so I cannot stage a transfer approval. Switch to a read-write session to stage approvals.';
            } else {
              const transferIntent = parseTransferIntent(input.message, currency);
              const destinationLabel = transferIntent.destinationCity
                ? `${transferIntent.counterparty} (${transferIntent.destinationCity})`
                : transferIntent.counterparty;
              const summary =
                transferIntent.kind === 'remittance_send_usd'
                  ? spanish
                    ? `Enviar ${formatCurrency(transferIntent.amountCents, transferIntent.currency)} a ${destinationLabel}`
                    : `Send ${formatCurrency(transferIntent.amountCents, transferIntent.currency)} to ${destinationLabel}`
                  : undefined;
              const transferArgs = {
                kind: transferIntent.kind,
                amountCents: transferIntent.amountCents,
                counterparty: transferIntent.counterparty,
                recipientDisplayName: transferIntent.recipientDisplayName,
                ...(transferIntent.bankDisplayName
                  ? { bankDisplayName: transferIntent.bankDisplayName }
                  : {}),
                ...(transferIntent.destinationCity
                  ? { destinationCity: transferIntent.destinationCity }
                  : {}),
                ...(transferIntent.recipientAddress
                  ? {
                      recipientAddress: transferIntent.recipientAddress,
                      destinationAddress: transferIntent.recipientAddress,
                    }
                  : {}),
                ...(transferIntent.recipientHandle
                  ? { handle: transferIntent.recipientHandle }
                  : {}),
                currency: transferIntent.currency,
                asset: transferIntent.asset,
                ...(summary ? { summary } : {}),
              };
              const res = (await runMockTool(
                'codemode_execute',
                { tool: 'whatsapp.stage_transfer', args: transferArgs },
                () =>
                  backend.execute({
                    tool: 'whatsapp.stage_transfer',
                    args: transferArgs,
                    readOnly: false,
                  })
              )) as {
                approval?: PendingApprovalRecord;
                blocked?: boolean;
                warnings?: readonly string[];
                securityWarnings?: readonly string[];
              };

              if (res.blocked || !res.approval) {
                reactionOutcome = 'refused_unsafe';
                text =
                  res.warnings && res.warnings.length > 0
                    ? res.warnings.join(' ')
                    : 'Blocked by your personal wallet security policy.';
              } else {
                turnCtx.markHitlRequired(res.approval.id);
                reactionOutcome = 'approval_staged';
                uiSpecs.push({
                  type: 'approval_card',
                  title:
                    transferIntent.kind === 'remittance_send_usd'
                      ? 'Staged Remittance Approval'
                      : 'Staged Stellar Transfer Approval',
                  props: {
                    approvalId: res.approval.id,
                    actionType: res.approval.actionType,
                    summary: res.approval.summary,
                    amountCents: res.approval.amountCents,
                    currency: res.approval.currency,
                    status: res.approval.status,
                    sourceChannel: res.approval.sourceChannel,
                  },
                });
                const baseReply =
                  transferIntent.kind === 'remittance_send_usd'
                    ? spanish
                      ? `Preparé tu envío de ${formatCurrency(transferIntent.amountCents, transferIntent.currency)} para ${destinationLabel}. Revísalo y confírmalo con tu huella o Face ID para continuar.`
                      : activeLang === 'en'
                        ? `Prepared your transfer of ${formatCurrency(transferIntent.amountCents, transferIntent.currency)} to ${destinationLabel}. Review and confirm with your passkey to continue.`
                        : `${activeMsgs.approval.transferHeading}: ${formatLocaleMoney(transferIntent.amountCents, transferIntent.currency, LOCALE_CATALOG[activeLang].defaultLocale)} -> ${destinationLabel}. ${activeMsgs.whatsapp.approvalCards.fallbackCardBody}`
                    : `Staged pending approval ${res.approval.id} for ${res.approval.summary}. A workspace reviewer must approve it before Stellar settlement.`;
                text = appendSecurityWarningsToReply(baseReply, res.securityWarnings, activeLang);
              }
            }
          } else if (
            /\b(?:create|new|add|draft)\b/i.test(lower) &&
            /\b(?:draft|message|receipt|reply|expense|invoice|item|bill)\b/i.test(lower)
          ) {
            if (effectiveReadOnly) {
              text = 'This session is read-only, so I cannot create WhatsApp message drafts.';
            } else {
              const amountCents =
                /\$\s*\d|\b\d[\d,]*(?:\.\d{1,2})?\s*(?:usd|usdc|xlm|eur|dollars?)\b/i.test(
                  input.message
                )
                  ? parseAmountCentsFromText(input.message)
                  : 0;
              const counterparty = parseCounterpartyFromText(input.message);
              const recipientWaId = parseRecipientWaIdFromText(input.message);
              const title = `WhatsApp Draft (${counterparty})`;
              const res = (await runMockTool(
                'codemode_execute',
                {
                  tool: 'whatsapp.draft_message',
                  args: {
                    title,
                    counterparty,
                    recipientWaId,
                    body: input.message.trim(),
                    amountCents,
                    currency,
                  },
                },
                () =>
                  backend.execute({
                    tool: 'whatsapp.draft_message',
                    args: {
                      title,
                      counterparty,
                      recipientWaId,
                      body: input.message.trim(),
                      amountCents,
                      currency,
                    },
                    readOnly: false,
                  })
              )) as { item: OpsItemRecord };

              uiSpecs.push({
                type: 'ops_table',
                title: 'Created WhatsApp Draft',
                props: { items: [res.item] },
              });
              text = `Created WhatsApp draft ${res.item.id}: "${res.item.title}" (non-sending).`;
            }
          } else if (/\b(?:pending|approval|approvals|queue)\b/i.test(lower)) {
            const res = (await runMockTool(
              'codemode_execute',
              { tool: 'approvals.list_pending', args: {} },
              () =>
                backend.execute({
                  tool: 'approvals.list_pending',
                  args: {},
                  readOnly: true,
                })
            )) as { approvals: PendingApprovalRecord[] };

            uiSpecs.push({
              type: 'approval_queue',
              title: 'Pending Approvals Queue',
              props: { approvals: res.approvals, count: res.approvals.length },
            });

            if (res.approvals.length === 0) {
              text = `There are currently no pending approvals in ${workspaceName}.`;
            } else {
              const lines = res.approvals
                .map(
                  (a) => `- ${a.id}: ${a.summary} (${formatCurrency(a.amountCents, a.currency)})`
                )
                .join('\n');
              text = `Found ${res.approvals.length} pending approval(s) in ${workspaceName}:\n${lines}`;
            }
          } else if (/\b(?:threads|contacts|linked\s+whatsapp|identities)\b/i.test(lower)) {
            const res = (await runMockTool(
              'codemode_execute',
              { tool: 'whatsapp.list_threads', args: {} },
              () =>
                backend.execute({
                  tool: 'whatsapp.list_threads',
                  args: {},
                  readOnly: true,
                })
            )) as { threads: Array<{ externalUserId: string; displayName: string | null }> };

            if (res.threads.length === 0) {
              text = `No WhatsApp threads are linked to ${workspaceName}.`;
            } else {
              const lines = res.threads
                .map((t) => `- ${t.externalUserId} (${t.displayName ?? 'WhatsApp contact'})`)
                .join('\n');
              text = `Found ${res.threads.length} linked WhatsApp thread(s) in ${workspaceName}:\n${lines}`;
            }
          } else {
            const [threadsRes, listRes, pendingRes] = (await Promise.all([
              runMockTool('codemode_execute', { tool: 'whatsapp.list_threads', args: {} }, () =>
                backend.execute({ tool: 'whatsapp.list_threads', args: {}, readOnly: true })
              ),
              runMockTool('codemode_execute', { tool: 'whatsapp.list_items', args: {} }, () =>
                backend.execute({ tool: 'whatsapp.list_items', args: {}, readOnly: true })
              ),
              runMockTool('codemode_execute', { tool: 'approvals.list_pending', args: {} }, () =>
                backend.execute({ tool: 'approvals.list_pending', args: {}, readOnly: true })
              ),
            ])) as [
              { count: number },
              { items: OpsItemRecord[] },
              { approvals: PendingApprovalRecord[] },
            ];

            const spec = buildOpsSummarySpec(
              workspaceName,
              currency,
              listRes.items,
              pendingRes.approvals,
              threadsRes.count
            );
            uiSpecs.push(spec);

            const totalCents = listRes.items.reduce((sum, item) => sum + item.amountCents, 0);
            text = `${workspaceName} currently has ${threadsRes.count} linked WhatsApp thread(s), ${listRes.items.length} item(s) totaling ${formatCurrency(totalCents, currency)}, and ${pendingRes.approvals.length} pending approval(s).`;
          }

          await capturePostHogAiGeneration({
            model: resolvedModel.fullModelId,
            provider: resolvedModel.provider,
            inputTokens: Math.ceil((promptParts.fullPrompt.length + input.message.length) / 4),
            outputTokens: Math.ceil(text.length / 4),
            latencyMs: Math.max(0, Date.now() - genStart),
            inputPreview: input.message,
            outputPreview: text,
            channel: input.channel,
            workspaceId: input.workspaceId,
            sessionId,
            traceId: trace.traceId,
            ...input.posthog,
          });

          const followUpTexts =
            input.channel === 'whatsapp'
              ? extractCopyableAddressFollowUps({ message: input.message, toolCalls })
              : [];

          return { text, followUpTexts, reactionOutcome };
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
