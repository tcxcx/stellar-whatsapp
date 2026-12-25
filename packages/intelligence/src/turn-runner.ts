import type { HarnessStore, OpsItemRecord, PendingApprovalRecord } from '@stellar-whatsapp/db';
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
import { generateText, stepCountIs, type ToolSet } from 'ai';
import { buildSystemPromptParts } from './prompts/system';
import { type AiProviderName, type ModelConfig, resolveLanguageModel } from './providers';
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
  evaluateTransferAgainstPersonalSecurity,
  formatPersonalProfileForPrompt,
  loadPersonalWalletProfile,
  normalizeResponseMode,
  normalizeResponseStyle,
  normalizeWalletLanguage,
  type PersonalWalletMemoryStore,
  type PersonalWalletProfile,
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

export interface WalletPortfolioSummary {
  readonly totalDisplayUsdCents: number;
  readonly balances: ReadonlyArray<{
    readonly currency: string;
    readonly formattedAmount: string;
  }>;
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

const CATALOG_DESCRIPTORS = [
  {
    name: 'whatsapp.list_threads',
    toolset: 'whatsapp',
    readOnly: true,
    description: 'List linked WhatsApp threads and identities for the workspace.',
  },
  {
    name: 'whatsapp.list_items',
    toolset: 'whatsapp',
    readOnly: true,
    description: 'List workspace WhatsApp payment requests and message drafts.',
  },
  {
    name: 'whatsapp.get_summary',
    toolset: 'whatsapp',
    readOnly: true,
    description: 'Aggregate workspace linked WhatsApp threads, items, and pending approvals.',
  },
  {
    name: 'whatsapp.get_wallet',
    toolset: 'whatsapp',
    readOnly: true,
    description:
      'Get customer Pasillo wallet account details, Stellar smart account deposit address (C...), Arc address (0x...), explorer URLs, deployment status, and funding/receive info.',
  },
  {
    name: 'whatsapp.get_balance',
    toolset: 'whatsapp',
    readOnly: true,
    description:
      'Read customer multicurrency wallet balances (USD, EUR, etc.) and account summary.',
  },
  {
    name: 'whatsapp.draft_message',
    toolset: 'whatsapp',
    readOnly: false,
    description: 'Create a non-sending WhatsApp message draft item.',
  },
  {
    name: 'whatsapp.stage_transfer',
    toolset: 'whatsapp',
    readOnly: false,
    description:
      'Stage a remittance or Stellar payment over WhatsApp for HITL biometric approval. Args: amountCents (or amount), currency, recipientDisplayName, bankDisplayName?, destinationCity?, recipientAddress?, kind?.',
  },
  {
    name: 'whatsapp.stage_fx_convert',
    toolset: 'whatsapp',
    readOnly: false,
    description:
      'Stage a multicurrency FX conversion (e.g. USD to EUR/MXN) for HITL biometric approval. Args: amountCents (or amount), fromCurrency, toCurrency.',
  },
  {
    name: 'whatsapp.stage_outbound',
    toolset: 'whatsapp',
    readOnly: false,
    description: 'Stage an outbound WhatsApp Cloud API message for HITL approval.',
  },
  {
    name: 'approvals.list_pending',
    toolset: 'approvals',
    readOnly: true,
    description: 'List pending workspace approvals.',
  },
  {
    name: 'approvals.get_status',
    toolset: 'approvals',
    readOnly: true,
    description: 'Check one approval record status.',
  },
  {
    name: 'approvals.cancel_own',
    toolset: 'approvals',
    readOnly: false,
    description: 'Cancel a pending approval you created.',
  },
  {
    name: 'memory.recall',
    toolset: 'memory',
    readOnly: true,
    description: 'Recall scoped memories.',
  },
  {
    name: 'memory.remember',
    toolset: 'memory',
    readOnly: false,
    description: 'Store scoped memory.',
  },
  {
    name: 'wallet.get_preferences',
    toolset: 'memory',
    readOnly: true,
    description:
      'Read the user personal agent wallet profile (language, locale, voice/text reply mode, tone, familiar contacts/addresses, and adversary security guardrails) from Rust memory.',
  },
  {
    name: 'wallet.set_preference',
    toolset: 'memory',
    readOnly: false,
    description:
      'Update personal agent wallet preferences in Rust memory with owner-correction superseding. Args: language?, locale?, responseMode?, responseStyle?, displayCurrency?, warnOnUnfamiliarAddress?, requireExplicitConfirmAboveCents?, communicationNote?, guardrailLabel?, guardrailRule?, blockTermOrAddress?, unblockTermOrAddress?, removeSlotKey?.',
  },
  {
    name: 'wallet.save_contact',
    toolset: 'memory',
    readOnly: false,
    description:
      'Save or update a familiar recipient alias, address, or watched/blocked counterparty in Rust memory and entity graph. Args: alias, displayName?, trust?, bankDisplayName?, destinationCity?, stellarAddress?, arcAddress?, notes?.',
  },
  {
    name: 'session.context',
    toolset: 'session',
    readOnly: true,
    description: 'Inspect caller context.',
  },
  {
    name: 'session.self_test',
    toolset: 'session',
    readOnly: true,
    description: 'Zero-side-effect check.',
  },
] as const;

const CATALOG_DESCRIPTOR_MAP = new Map<string, (typeof CATALOG_DESCRIPTORS)[number]>(
  CATALOG_DESCRIPTORS.map((entry) => [entry.name, entry])
);

const SPANISH_HINT_RE =
  /[¿¡áéíóúñ]|(?:^|[\s,.;:])(?:saldos?|cuanto\s+tengo|mi\s+saldo|mi\s+dinero|quiero|envia|enviar|envio|manda|mandar|convierte|convierta|convertir|cambiar|cambia|cambio|intercambiar|remesa|mama|papa|euros|dolares|hola|gracias|por\s+favor|prepara|pagar|cuenta)(?=$|[\s.,!?;:])/iu;

const BALANCE_INTENT_RE =
  /(?:^|[\s¿¡,.;:])(?:saldos?|mi\s+saldo|cu[aá]nto\s+tengo|balances?|my\s+money|wallet)(?=$|[\s.,!?;:])/iu;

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
}

function parseTransferIntent(text: string, defaultCurrency: string): ParsedTransferIntent {
  const { amountCents, currency: amountCurrency } = parseAmountAndCurrencyFromText(text);
  const asset = parseStellarAssetFromText(text);
  const recipientAddress = STELLAR_ADDRESS_RE.exec(text)?.[1];
  const { bankDisplayName, bankMatchText, destinationCity } = extractBankAndDestination(text);
  const recipientDisplayName = extractRecipientDisplayName(text, bankMatchText);
  const isRemittance =
    !recipientAddress && !EXPLICIT_CRYPTO_ASSET_RE.test(text) && REMITTANCE_VERB_RE.test(text);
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
  /`?(?:codemode_(?:search|execute)|knowledge_(?:recall|remember)|whatsapp\.(?:get_wallet|get_balance|stage_transfer|stage_fx_convert|stage_outbound|draft_message|list_threads|list_items|get_summary)|wallet\.(?:get_preferences|set_preference|save_contact)|approvals\.(?:list_pending|get_status|cancel_own)|session\.(?:context|self_test))`?/g;

const CHANNEL_TURN_DEADLINE_MS = 22_000;

function sanitizeUserFacingChannelText(text: string, spanish: boolean): string {
  return text
    .replace(
      /\bLOOP_DETECTED\b/g,
      spanish ? 'se detuvo una repetición automática' : 'stopped a repeated automatic request'
    )
    .replace(
      /\bHITL_YELLOW_TRAY_REQUIRED\b/g,
      spanish ? 'requiere tu confirmación biométrica' : 'requires your biometric confirmation'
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

function formatWalletAddressReply(wallet: WalletAccountSummary, spanish: boolean): string {
  if (spanish) {
    return [
      'Aquí tienes las direcciones de tu cuenta Pasillo:',
      `- Stellar (${wallet.stellarNetwork}): ${wallet.stellarAddress}`,
      `- Explorador Stellar: ${wallet.stellarExplorerUrl}`,
      `- Arc (${wallet.arcNetwork}): ${wallet.arcAddress}`,
      `- Explorador Arc: ${wallet.arcExplorerUrl}`,
      `Para fondear en testnet, envía USDC (${wallet.usdcContractAddress}) a tu dirección Stellar.`,
    ].join('\n');
  }
  return [
    'Here are your active Pasillo wallet addresses:',
    `- Stellar (${wallet.stellarNetwork}): ${wallet.stellarAddress}`,
    `- Stellar Explorer: ${wallet.stellarExplorerUrl}`,
    `- Arc (${wallet.arcNetwork}): ${wallet.arcAddress}`,
    `- Arc Explorer: ${wallet.arcExplorerUrl}`,
    `To fund on testnet, send USDC (${wallet.usdcContractAddress}) to your Stellar address.`,
  ].join('\n');
}

const KOREAN_HINT_RE = /[\uac00-\ud7a3]/;

const PREFERENCE_SHOW_RE =
  /(?:my\s+(?:wallet\s+)?(?:preferences|settings|profile)|mis\s+(?:preferencias|ajustes|configuraci[oó]n)|내\s*(?:설정|환경설정|프로필))/iu;

function parseNaturalPreferenceUpdate(message: string): Record<string, unknown> | null {
  const lower = message.toLowerCase();
  const patch: Record<string, unknown> = {};

  if (
    /(?:talk|speak|reply|answer|switch|change|set|habla|responde|cambia|idioma|language|말해|답해|언어)/iu.test(
      message
    )
  ) {
    if (/(?:\bkorean\b|\bcoreano\b|한국어|한글)/iu.test(message)) {
      patch['language'] = 'ko';
    } else if (/(?:\bspanish\b|\bespañol\b|\bespanol\b|스페인어)/iu.test(message)) {
      patch['language'] = 'es';
    } else if (/(?:\benglish\b|\bingl[eé]s\b|영어)/iu.test(message)) {
      patch['language'] = 'en';
    } else if (/(?:\bportuguese\b|\bportugu[eê]s\b|포르투갈어)/iu.test(message)) {
      patch['language'] = 'pt';
    }
  }

  const localeMatch = /\blocale\s*(?:to|=|:)?\s*([a-z]{2}-[A-Z]{2})\b/.exec(message);
  if (localeMatch?.[1]) {
    patch['locale'] = localeMatch[1];
  }

  if (
    /(?:always\s+(?:reply|answer|respond)\s+(?:with\s+|in\s+)?(?:voice|audio)|siempre\s+(?:resp[oó]nde|contesta)\w*\s+(?:con\s+|en\s+)?(?:audio|voz)|prefer\s+(?:voice|audio)|음성으로\s*(?:답|말)|보이스\s*노트)/iu.test(
      message
    )
  ) {
    patch['responseMode'] = /\b(?:both|ambos|text\s+and\s+audio)\b/i.test(lower) ? 'both' : 'audio';
  } else if (/(?:only\s+text|text\s+only|solo\s+texto|sin\s+audio|텍스트로만)/iu.test(message)) {
    patch['responseMode'] = 'text';
  } else if (/(?:mirror\s+mode|modo\s+espejo)/iu.test(message)) {
    patch['responseMode'] = 'mirror';
  }

  if (
    /(?:block\s+(?:adversary|term|address|recipient)\s+|bloquea\s+(?:el\s+t[eé]rmino|la\s+direcci[oó]n)\s+)/iu.test(
      message
    )
  ) {
    const m =
      /(?:block\s+(?:adversary|term|address|recipient)\s+|bloquea\s+(?:el\s+t[eé]rmino|la\s+direcci[oó]n)\s+)([^\n.,!?]+)/iu.exec(
        message
      );
    if (m?.[1]?.trim()) {
      patch['blockTermOrAddress'] = m[1].trim();
    }
  }

  return Object.keys(patch).length > 0 ? patch : null;
}

function formatProfileSummaryReply(
  profile: PersonalWalletProfile,
  lang: WalletLanguage | undefined
): string {
  const effectiveLang = profile.language ?? lang ?? 'en';
  if (effectiveLang === 'ko') {
    return [
      `개인 지갑 설정 (${profile.locale ?? 'ko-KR'}):`,
      `- 언어: ${profile.language ?? 'auto'}`,
      `- 응답 방식: ${profile.responseMode} (${profile.responseStyle})`,
      `- 저장된 연락처: ${profile.contacts.length}개`,
      `- 낯선 주소 경고: ${profile.security.warnOnUnfamiliarAddress ? '켜짐' : '꺼짐'}`,
    ].join('\n');
  }
  if (effectiveLang === 'es') {
    return [
      `Tus preferencias de billetera personal (${profile.locale ?? 'es-EC'}):`,
      `- Idioma: ${profile.language ?? 'auto'}`,
      `- Modo de respuesta: ${profile.responseMode} (${profile.responseStyle})`,
      `- Contactos familiares: ${profile.contacts.length}`,
      `- Alerta en direcciones desconocidas: ${profile.security.warnOnUnfamiliarAddress ? 'activa' : 'inactiva'}`,
    ].join('\n');
  }
  return [
    `Your personal agent wallet preferences (${profile.locale ?? 'en-US'}):`,
    `- Language: ${profile.language ?? 'auto'}`,
    `- Reply mode: ${profile.responseMode} (${profile.responseStyle})`,
    `- Saved familiar contacts: ${profile.contacts.length}`,
    `- Warn on unfamiliar addresses: ${profile.security.warnOnUnfamiliarAddress ? 'on' : 'off'}`,
  ].join('\n');
}

function formatPortfolioReply(
  portfolio: WalletPortfolioSummary,
  spanish: boolean,
  language?: WalletLanguage
): string {
  const totalFormatted = formatCurrency(portfolio.totalDisplayUsdCents, 'USD');
  const effectiveLang = language ?? (spanish ? 'es' : 'en');
  if (portfolio.balances.length === 0) {
    if (effectiveLang === 'ko') {
      return `현재 사용 가능한 잔액은 ${totalFormatted}입니다.`;
    }
    return effectiveLang === 'es'
      ? `Tu saldo disponible actualmente es de ${totalFormatted}.`
      : `Your available balance is currently ${totalFormatted}.`;
  }
  const lines = portfolio.balances.map(
    (entry) => `- ${sanitizeFiatCurrencyLabel(entry.currency)}: ${entry.formattedAmount}`
  );
  if (effectiveLang === 'ko') {
    return `현재 사용 가능한 총 잔액은 ${totalFormatted}입니다:\n${lines.join('\n')}`;
  }
  return effectiveLang === 'es'
    ? `Tu saldo total disponible es de ${totalFormatted}:\n${lines.join('\n')}`
    : `Your total available balance is ${totalFormatted}:\n${lines.join('\n')}`;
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

  const memoryBackend =
    input.memoryBackend ?? createScopedInMemoryBackend(input.workspaceId, scope, input.actorId);
  const personalWalletStore: PersonalWalletMemoryStore =
    input.personalWalletStore ??
    createInMemoryPersonalWalletStore(input.customerId ?? input.actorId);

  let personalProfile: PersonalWalletProfile | null = await loadPersonalWalletProfile(
    personalWalletStore
  ).catch(() => null);
  const turnContextPacket = personalWalletStore.getTurnContextPacket
    ? await personalWalletStore.getTurnContextPacket(input.message).catch(() => null)
    : null;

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
          const network =
            typeof args['network'] === 'string' && args['network'].trim()
              ? args['network'].trim()
              : 'stellar-testnet';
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

          const matchedContact = personalProfile
            ? ((rawRecipientAddress
                ? resolveContactFromProfile(personalProfile, rawRecipientAddress)
                : null) ?? resolveContactFromProfile(personalProfile, rawRecipientDisplayName))
            : null;
          const recipientDisplayName =
            matchedContact && matchedContact.trust !== 'blocked'
              ? matchedContact.displayName
              : rawRecipientDisplayName;
          const bankDisplayName = rawBankDisplayName ?? matchedContact?.bankDisplayName;
          const destinationCity = rawDestinationCity ?? matchedContact?.destinationCity;
          const recipientAddress = rawRecipientAddress ?? matchedContact?.stellarAddress;
          const counterparty =
            matchedContact && bankDisplayName && !rawCounterparty.includes(bankDisplayName)
              ? `${recipientDisplayName} · ${bankDisplayName}`
              : rawCounterparty;

          const securityAssessment = personalProfile
            ? evaluateTransferAgainstPersonalSecurity(personalProfile, {
                recipientName: recipientDisplayName,
                recipientAddress,
                amountCents,
                memo,
              })
            : null;

          if (securityAssessment?.blocked) {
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
                warnings: securityAssessment.warnings,
              },
            });
            return {
              blocked: true,
              reason: 'personal_security_policy',
              warnings: securityAssessment.warnings,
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
            metadata: { channel: input.channel, amountCents, counterparty, kind, asset, network },
          });
          return {
            approval: staged,
            ...(matchedContact ? { familiarContact: matchedContact } : {}),
            ...(securityAssessment && securityAssessment.warnings.length > 0
              ? {
                  unfamiliarRecipient: securityAssessment.unfamiliarRecipient,
                  securityWarnings: securityAssessment.warnings,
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
            const spanishTurn = isSpanishPrompt(input.message, input.locale);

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
                finalText = spanishTurn
                  ? `Preparé tu operación (${stagedApprovals[0]!.summary}). Confírmala con tu huella o Face ID para continuar.`
                  : `Prepared your operation (${stagedApprovals[0]!.summary}). Confirm with your passkey to continue.`;
              } else {
                finalText = spanishTurn
                  ? 'Consulté tu cuenta Pasillo. Pregúntame por tu saldo, tus direcciones de depósito, un envío o un cambio de divisa.'
                  : 'I checked your Pasillo account. Ask me for your balance, deposit addresses, a transfer, or a currency conversion.';
              }
            }
            if (input.channel === 'whatsapp') {
              finalText = sanitizeUserFacingChannelText(finalText, spanishTurn);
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

          const spanish =
            personalProfile?.language === 'es' ||
            (!personalProfile?.language && isSpanishPrompt(input.message, input.locale));
          const preferredLang: WalletLanguage | undefined =
            personalProfile?.language ??
            (KOREAN_HINT_RE.test(input.message) ? 'ko' : spanish ? 'es' : undefined);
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
              text = formatWalletAddressReply(res.wallet, spanish);
            } else {
              text = spanish
                ? 'Todavía no encuentro una cuenta Pasillo activa. Completa tu activación para ver tus direcciones.'
                : 'I could not find an active Pasillo wallet yet. Complete onboarding to view your deposit addresses.';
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
                if (transferIntent.kind === 'remittance_send_usd') {
                  text = spanish
                    ? `Preparé tu envío de ${formatCurrency(transferIntent.amountCents, transferIntent.currency)} para ${destinationLabel}. Revísalo y confírmalo con tu huella o Face ID para continuar.`
                    : `Prepared your transfer of ${formatCurrency(transferIntent.amountCents, transferIntent.currency)} to ${destinationLabel}. Review and confirm with your passkey to continue.`;
                } else {
                  text = `Staged pending approval ${res.approval.id} for ${res.approval.summary}. A workspace reviewer must approve it before Stellar settlement.`;
                }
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
