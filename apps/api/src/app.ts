import {
  type AgentTurnRunner,
  type ChannelAdapterConfig,
  ChannelOnboardingCore,
  createMemoryWebhookReplayStore,
  createWhatsAppBot,
  type OtpDeliveryPayload,
  type PasilloFlowIdsConfig,
  sendWhatsAppCloudReply,
  type sendWhatsAppImageMessage,
  type sendWhatsAppTemplateMessage,
  sendWhatsAppTextReceipt,
  type WebhookReplayStore,
  type WhatsAppAudioConfig,
  type WhatsAppVisionConfig,
  type WorkersAiRunner,
} from '@stellar-whatsapp/whatsapp';
import {
  createD1HarnessStore,
  createMemoryHarnessStore,
  type D1DatabaseLike,
  DEMO_USER_ID,
  DEMO_WORKSPACE_ID,
  ensureD1Schema,
  type HarnessStore,
  hashSecretToken,
} from '@stellar-whatsapp/db';
import {
  constantTimeEqualHex,
  extractOrCreateTraceContext,
  HARNESS_SIGNATURE_HEADER,
  type HarnessChannel,
  type HarnessScope,
  issueMcpBearerToken,
  isKnownToolset,
  KNOWN_TOOLSETS,
  type TraceContext,
  verifyHmacPayload,
} from '@stellar-whatsapp/harness';
import {
  formatTemplate,
  getMessages,
  isolateLtr,
  normalizeSupportedLanguage,
  resolveLanguageCode,
} from '@stellar-whatsapp/i18n';
import {
  createRustMemoryClient,
  createRustPersonalWalletStore,
  createRustTurnMemoryBackend,
  isAiProviderNotConfiguredError,
  type ModelConfig,
  normalizeStellarPathAsset,
  type PersonalWalletMemoryStore,
  runAgentTurn,
  type RustMemoryClient,
  type TurnMemoryBackend,
} from '@stellar-whatsapp/intelligence';
import { CURRENCY_USD_REFERENCE_RATES } from '@stellar-whatsapp/stablefx-client';
import {
  createStellarRavenKnowledgeProvider,
  type StellarRavenKnowledgeProvider,
} from '@stellar-whatsapp/stellar-raven';
import type { scanArcInboundDeposits } from '@stellar-whatsapp/wallet-evm';
import {
  createStellarWalletAdapter,
  quoteNativeStellarPath,
  type scanStellarInboundDeposits,
  type StellarNetwork,
  type StellarWalletAdapter,
} from '@stellar-whatsapp/wallet-stellar';
import { Hono } from 'hono';
import { createFactory } from 'hono/factory';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import {
  type CodeModeDispatchContext,
  CodeModeDispatchError,
  type CodeModeProviderConfig,
  dispatchCodeModeTool,
  searchCodeModeCatalog,
} from './codemode-dispatch';
import {
  centsToAmountMinor,
  constantTimeEqualSecret,
  minorToDisplayCents,
  type ParsedExternalDeposit,
  parseGoldskyDepositWebhookPayload,
  parseStellarPushWebhookPayload,
  processInboundDepositNotification,
  type ProcessInboundDepositNotificationResult,
  reconcileInboundDeposits,
  resolveDepositAssetMeta,
} from './deposits';
import {
  createPasilloChannelHooks,
  createPasilloWalletPortfolioProvider,
  createUrlServiceFetcher,
} from './pasillo-wiring';
import {
  buildSettlementReceiptImageInput,
  deliverSettlementReceiptNotification,
  renderReceiptImageArtifact,
} from './receipts';

export const DEV_DEFAULT_HMAC_SECRET = 'dev-local-hmac-secret-change-in-production';
export const DEFAULT_APPROVAL_INTENT_TTL_SECONDS = 300;
const BUFI_HARNESS_SIGNATURE_HEADER = 'x-bufi-harness-signature';

export interface ServiceBindingFetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface ApiWorkerEnv {
  readonly DB?: D1DatabaseLike;
  readonly AI?: WorkersAiRunner;
  readonly MEMORY?: ServiceBindingFetcher;
  readonly MEMORY_API_KEY?: string;
  readonly MEMORY_HMAC_SECRET?: string;
  readonly MEMORY_BRAIN_URL?: string;
  readonly APPROVAL?: ServiceBindingFetcher;
  readonly APPROVAL_BASE_URL?: string;
  readonly APPROVAL_PUBLIC_URL?: string;
  readonly FX?: ServiceBindingFetcher;
  readonly FX_BASE_URL?: string;
  readonly RAMP?: ServiceBindingFetcher;
  readonly RAMP_BASE_URL?: string;
  readonly AUTH_SESSION_SECRET?: string;
  readonly HARNESS_HMAC_SECRET?: string;
  readonly NEXT_PUBLIC_APP_URL?: string;
  readonly WHATSAPP_APP_SECRET?: string;
  readonly WHATSAPP_VERIFY_TOKEN?: string;
  readonly WHATSAPP_ACCESS_TOKEN?: string;
  readonly WHATSAPP_PHONE_NUMBER_ID?: string;
  readonly WHATSAPP_FLOW_SEND_ID?: string;
  readonly WHATSAPP_FLOW_FX_ID?: string;
  readonly WHATSAPP_FLOW_MODE?: string;
  readonly STELLAR_LIVE_RPC?: string;
  readonly STELLAR_NETWORK?: string;
  readonly STELLAR_SOROBAN_RPC_URL?: string;
  readonly STELLAR_HORIZON_URL?: string;
  readonly STELLAR_RAVEN_OAUTH_TOKEN?: string;
  readonly STELLAR_RAVEN_MCP_URL?: string;
  readonly STELLAR_DEFAULT_TREASURY_ADDRESS?: string;
  readonly ARC_RPC_URL?: string;
  readonly PASILLO_PASSKEY_ONBOARDING?: string;
  readonly GOLDSKY_EDGE_API_KEY?: string;
  readonly STELLAR_WEBHOOK_SECRET?: string;
  readonly AI_PROVIDER?: string;
  readonly AI_DEFAULT_MODEL?: string;
  readonly GOOGLE_GENERATIVE_AI_API_KEY?: string;
  readonly GOOGLE_VISION_MODEL?: string;
  readonly OPENAI_API_KEY?: string;
  readonly OPENAI_VISION_MODEL?: string;
  readonly ANTHROPIC_API_KEY?: string;
  readonly ELEVENLABS_API_KEY?: string;
  readonly ELEVEN_LABS_KEY?: string;
  readonly ELEVENLABS_VOICE_ID?: string;
  readonly DIDIT_API_KEY?: string;
  readonly DIDIT_WORKFLOW_ID?: string;
  readonly DIDIT_CALLBACK_URL?: string;
}

export interface CreateApiAppDeps {
  readonly store?: HarnessStore;
  readonly hmacSecret?: string;
  readonly authSessionSecret?: string;
  readonly appBaseUrl?: string;
  readonly adapterConfig?: ChannelAdapterConfig;
  readonly audioConfig?: WhatsAppAudioConfig;
  readonly visionConfig?: WhatsAppVisionConfig;
  readonly flowIds?: PasilloFlowIdsConfig;
  readonly rustMemoryClient?: RustMemoryClient;
  readonly memoryBackend?: TurnMemoryBackend;
  readonly personalWalletStore?: PersonalWalletMemoryStore;
  readonly deliverOtp?: (payload: OtpDeliveryPayload) => Promise<void> | void;
  readonly now?: () => Date;
  readonly runTurn?: AgentTurnRunner;
  readonly modelConfig?: ModelConfig;
  readonly replayStore?: WebhookReplayStore;
  readonly approvalService?: ServiceBindingFetcher;
  readonly approvalPublicUrl?: string;
  readonly fxService?: ServiceBindingFetcher;
  readonly rampService?: ServiceBindingFetcher;
  readonly providers?: CodeModeProviderConfig;
  readonly ravenProvider?: StellarRavenKnowledgeProvider | null;
  readonly stellarAdapter?: StellarWalletAdapter;
  readonly dispatchOutboundWhatsApp?: boolean;
  readonly sendWhatsAppReplyImpl?: typeof sendWhatsAppCloudReply;
  readonly sendWhatsAppReceiptImpl?: typeof sendWhatsAppTextReceipt;
  readonly sendWhatsAppImageImpl?: typeof sendWhatsAppImageMessage;
  readonly sendWhatsAppTemplateImpl?: typeof sendWhatsAppTemplateMessage;
  readonly scanStellarDepositsImpl?: typeof scanStellarInboundDeposits;
  readonly scanArcDepositsImpl?: typeof scanArcInboundDeposits;
  readonly fetchImpl?: typeof fetch;
}

interface ApiAppVariables {
  readonly trace: TraceContext;
}

const OpsStatusEnum = z.enum(['draft', 'open', 'approved', 'executed', 'rejected']);
const ApprovalStatusEnum = z.enum(['pending', 'approved', 'rejected', 'expired', 'cancelled']);
const ChannelKindEnum = z.enum(['whatsapp']);
const HarnessScopeEnum = z.enum(['personal', 'workspace']);
const HarnessChannelEnum = z.enum(['web', 'whatsapp', 'mcp', 'cli', 'api']);

const ListOpsQuerySchema = z.object({
  workspaceId: z.string().min(1).optional(),
  status: OpsStatusEnum.optional(),
});

const CreateOpsItemBodySchema = z.object({
  workspaceId: z.string().min(1).optional(),
  userId: z.string().min(1).optional(),
  kind: z.string().min(1).max(64).default('expense'),
  title: z.string().min(1).max(200),
  counterparty: z.string().max(160).nullable().optional(),
  amountCents: z.number().int().min(0),
  currency: z.string().min(3).max(8).default('USD'),
  status: OpsStatusEnum.default('draft'),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const ListApprovalsQuerySchema = z.object({
  workspaceId: z.string().min(1).optional(),
  status: ApprovalStatusEnum.optional(),
});

const StageApprovalBodySchema = z.object({
  workspaceId: z.string().min(1).optional(),
  userId: z.string().min(1).optional(),
  actionType: z.string().min(1).max(120),
  summary: z.string().min(1).max(500),
  amountCents: z.number().int().min(0),
  currency: z.string().min(3).max(8).default('USD'),
  payload: z.record(z.string(), z.unknown()).default({}),
  sourceChannel: z.string().min(1).max(40).default('api'),
  ttlSeconds: z.number().int().min(60).max(86_400).optional(),
});

const ApprovalIdParamSchema = z.object({
  id: z.string().min(1).max(120),
});

const DecideApprovalBodySchema = z.object({
  workspaceId: z.string().min(1).optional(),
  userId: z.string().min(1).optional(),
  decision: z.enum(['approved', 'rejected', 'cancelled']),
});

const CreateApprovalIntentBodySchema = z.object({
  workspaceId: z.string().min(1).optional(),
  userId: z.string().min(1).optional(),
  channel: z.string().min(1).max(40).default('web'),
  channelThreadId: z.string().max(160).nullable().optional(),
  ttlSeconds: z.number().int().min(60).max(900).default(DEFAULT_APPROVAL_INTENT_TTL_SECONDS),
});

const IntentIdParamSchema = z.object({
  intentId: z.string().min(1).max(120),
});

const PrepareIntentQuerySchema = z.object({
  token: z.string().min(1).max(256),
});

const CompleteIntentBodySchema = z.object({
  token: z.string().min(1).max(256),
  decision: z.enum(['approved', 'rejected']),
});

const OtpStartBodySchema = z.object({
  channel: ChannelKindEnum,
  externalUserId: z.string().min(1).max(160),
  email: z.string().email().max(254),
});

const OtpVerifyBodySchema = z.object({
  channel: ChannelKindEnum,
  externalUserId: z.string().min(1).max(160),
  code: z.string().regex(/^\d{6}$/, 'OTP code must be 6 digits'),
  displayName: z.string().max(120).optional(),
});

const ChatBodySchema = z
  .object({
    message: z.string().min(1).max(16_000).optional(),
    userText: z.string().min(1).max(16_000).optional(),
    workspaceId: z.string().min(1).optional(),
    userId: z.string().min(1).optional(),
    actorId: z.string().min(1).optional(),
    scope: HarnessScopeEnum.default('workspace'),
    channel: HarnessChannelEnum.default('web'),
    sessionId: z.string().min(1).max(200).optional(),
    threadId: z.string().min(1).max(200).optional(),
    readOnly: z.boolean().optional(),
    appBaseUrl: z.string().url().optional(),
    history: z
      .array(
        z.object({
          role: z.enum(['user', 'assistant']),
          content: z.string().max(16_000),
        })
      )
      .max(50)
      .optional(),
  })
  .refine((data) => Boolean(data.message?.trim() || data.userText?.trim()), {
    message: 'Either "message" or "userText" is required.',
  });

const CodeModeSearchBodySchema = z.object({
  query: z.string().max(500).default(''),
  toolsets: z.array(z.string().min(1).max(40)).max(10).optional(),
  limit: z.number().int().min(1).max(100).optional(),
  readOnly: z.boolean().optional(),
});

const IssueMcpTokenBodySchema = z
  .object({
    sub: z.string().trim().min(1).max(160).optional(),
    actorId: z.string().trim().min(1).max(160).optional(),
    userId: z.string().trim().min(1).max(160).optional(),
    workspaceId: z.string().trim().min(1).max(160).optional(),
    scope: HarnessScopeEnum.default('workspace'),
    readOnly: z.boolean().default(false),
    toolsets: z.array(z.enum(KNOWN_TOOLSETS)).min(1).max(KNOWN_TOOLSETS.length).optional(),
    ttlSeconds: z.number().int().min(60).max(86_400).optional(),
    jti: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

const SettlementNotificationBodySchema = z
  .object({
    settlementId: z.string().trim().min(1).max(160).optional(),
    referenceCode: z.string().trim().min(1).max(160).optional(),
    recipientWaId: z.string().trim().min(1).max(64).optional(),
    recipientName: z.string().trim().min(1).max(160).optional(),
    bankName: z.string().trim().min(1).max(160).optional(),
    locale: z.string().trim().min(2).max(16).optional(),
    etaMinutes: z.number().int().min(1).max(1440).optional(),
    status: z.string().trim().min(1).max(40).optional(),
    rewardCents: z.number().int().min(0).max(50_000).optional(),
  })
  .refine((data) => Boolean(data.settlementId || data.referenceCode), {
    message: 'Either settlementId or referenceCode is required.',
  });

const CodeModeExecuteBodySchema = z.object({
  tool: z.string().min(1).max(120),
  args: z.record(z.string(), z.unknown()).default({}),
  readOnly: z.boolean().default(false),
});

const CodeModeBatchBodySchema = z.object({
  calls: z
    .array(
      z.object({
        tool: z.string().min(1).max(120),
        args: z.record(z.string(), z.unknown()).default({}),
      })
    )
    .min(1)
    .max(25),
  readOnly: z.boolean().default(false),
});

const AuditQuerySchema = z.object({
  workspaceId: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

const ChannelParamSchema = z.object({
  channel: z.literal('whatsapp'),
});

const InboundDepositNetworkEnum = z.enum([
  'stellar-testnet',
  'stellar-mainnet',
  'arc-testnet',
  'arc-mainnet',
]);

const DepositLocaleEnum = z
  .string()
  .min(2)
  .max(16)
  .refine((value) => normalizeSupportedLanguage(value) !== undefined, {
    message: 'Unsupported locale code.',
  });

const CanonicalDepositWebhookBodySchema = z
  .object({
    customerId: z.string().min(1).max(160).optional(),
    whatsappUserId: z.string().min(1).max(160).optional(),
    address: z.string().min(1).max(160).optional(),
    network: InboundDepositNetworkEnum,
    asset: z.string().min(1).max(32),
    amountMinor: z
      .string()
      .regex(/^\d+$/, 'amountMinor must be a positive integer string')
      .optional(),
    amountCents: z.number().int().positive().optional(),
    txHash: z.string().min(1).max(200),
    logIndex: z.number().int().min(0).optional(),
    senderAddress: z.string().min(1).max(160).nullable().optional(),
    locale: DepositLocaleEnum.optional(),
  })
  .refine((data) => Boolean(data.customerId || data.whatsappUserId || data.address), {
    message: 'At least one of customerId, whatsappUserId, or address is required.',
  })
  .refine(
    (data) =>
      (data.amountMinor !== undefined && BigInt(data.amountMinor) > 0n) ||
      (data.amountCents !== undefined && data.amountCents > 0),
    {
      message: 'A positive amountMinor or amountCents is required.',
    }
  );

const ReconcileDepositsBodySchema = z.object({
  customerId: z.string().min(1).max(160).optional(),
  address: z.string().min(1).max(160).optional(),
  lookbackLedgers: z.number().int().min(1).max(5_000).optional(),
  lookbackBlocks: z.number().int().min(1).max(10_000).optional(),
  locale: DepositLocaleEnum.optional(),
});

const ListDepositsQuerySchema = z.object({
  customerId: z.string().min(1).max(160).optional(),
  whatsappUserId: z.string().min(1).max(160).optional(),
  address: z.string().min(1).max(160).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

type StringEnvKey =
  | 'APPROVAL_BASE_URL'
  | 'APPROVAL_PUBLIC_URL'
  | 'FX_BASE_URL'
  | 'RAMP_BASE_URL'
  | 'AUTH_SESSION_SECRET'
  | 'HARNESS_HMAC_SECRET'
  | 'NEXT_PUBLIC_APP_URL'
  | 'WHATSAPP_APP_SECRET'
  | 'WHATSAPP_VERIFY_TOKEN'
  | 'WHATSAPP_ACCESS_TOKEN'
  | 'WHATSAPP_PHONE_NUMBER_ID'
  | 'WHATSAPP_FLOW_SEND_ID'
  | 'WHATSAPP_FLOW_FX_ID'
  | 'WHATSAPP_FLOW_MODE'
  | 'STELLAR_LIVE_RPC'
  | 'STELLAR_NETWORK'
  | 'STELLAR_SOROBAN_RPC_URL'
  | 'STELLAR_HORIZON_URL'
  | 'STELLAR_RAVEN_OAUTH_TOKEN'
  | 'STELLAR_RAVEN_MCP_URL'
  | 'STELLAR_DEFAULT_TREASURY_ADDRESS'
  | 'ARC_RPC_URL'
  | 'PASILLO_PASSKEY_ONBOARDING'
  | 'GOLDSKY_EDGE_API_KEY'
  | 'STELLAR_WEBHOOK_SECRET'
  | 'MEMORY_API_KEY'
  | 'MEMORY_HMAC_SECRET'
  | 'MEMORY_BRAIN_URL'
  | 'GOOGLE_GENERATIVE_AI_API_KEY'
  | 'GOOGLE_VISION_MODEL'
  | 'OPENAI_API_KEY'
  | 'OPENAI_VISION_MODEL'
  | 'ELEVENLABS_API_KEY'
  | 'ELEVEN_LABS_KEY'
  | 'ELEVENLABS_VOICE_ID'
  | 'DIDIT_API_KEY'
  | 'DIDIT_WORKFLOW_ID'
  | 'DIDIT_CALLBACK_URL';

function generateRandomTokenHex(byteLength = 24): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

function readEnvValue(env: ApiWorkerEnv | undefined, key: StringEnvKey): string | undefined {
  const rawBinding = env?.[key];
  if (typeof rawBinding === 'string' && rawBinding.trim().length > 0) {
    return rawBinding.trim();
  }
  const fromProcess = typeof process !== 'undefined' && process.env ? process.env[key] : undefined;
  return typeof fromProcess === 'string' && fromProcess.trim().length > 0
    ? fromProcess.trim()
    : undefined;
}

function resolveModelConfigFromEnv(env: ApiWorkerEnv | undefined): ModelConfig | undefined {
  if (!env) return undefined;
  const hasAny = Boolean(
    env.AI_PROVIDER ||
    env.AI_DEFAULT_MODEL ||
    env.GOOGLE_GENERATIVE_AI_API_KEY ||
    env.OPENAI_API_KEY ||
    env.ANTHROPIC_API_KEY
  );
  if (!hasAny) return undefined;
  return {
    env: {
      AI_PROVIDER: env.AI_PROVIDER,
      AI_DEFAULT_MODEL: env.AI_DEFAULT_MODEL,
      GOOGLE_GENERATIVE_AI_API_KEY: env.GOOGLE_GENERATIVE_AI_API_KEY,
      OPENAI_API_KEY: env.OPENAI_API_KEY,
      ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY,
    },
  };
}

function readDepositHarnessSignature(getHeader: (name: string) => string | undefined) {
  return getHeader(BUFI_HARNESS_SIGNATURE_HEADER) ?? getHeader(HARNESS_SIGNATURE_HEADER);
}

export interface EvaluateFxRateAlertsInput {
  readonly store: HarnessStore;
  readonly adapterConfig: ChannelAdapterConfig;
  readonly fxService?: ServiceBindingFetcher;
  readonly horizonUrl?: string;
  readonly allowLiveHorizon?: boolean;
  readonly stellarNetwork?: StellarNetwork;
  readonly sendWhatsAppReceiptImpl?: typeof sendWhatsAppTextReceipt;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => Date;
}

export interface EvaluatedFxRateAlertOutcome {
  readonly alertId: string;
  readonly pair: string;
  readonly currentRate: number;
  readonly targetRate: number;
  readonly locale: string;
  readonly notified: boolean;
}

export interface EvaluateFxRateAlertsResult {
  readonly ok: true;
  readonly checked: number;
  readonly triggered: number;
  readonly alerts: readonly EvaluatedFxRateAlertOutcome[];
}

const FX_ALERT_ASSET_CODE_MAP: Readonly<Record<string, string>> = {
  USD: 'USDC',
  EUR: 'EURC',
  MXN: 'MXNB',
  BRL: 'BRLA',
  GBP: 'GBPA',
  JPY: 'JPYC',
  CAD: 'QCAD',
  AUD: 'AUDD',
  CHF: 'CHFAU',
  SEK: 'SEKAU',
  KRW: 'KRW1',
  ZAR: 'ZARU',
  PHP: 'PHPC',
};

function mapCurrencyToFxServiceAsset(currency: string): string {
  const upper = currency.trim().toUpperCase();
  return FX_ALERT_ASSET_CODE_MAP[upper] ?? upper;
}

function parsePositiveRateNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value;
  }
  if (typeof value === 'string') {
    const parsed = Number.parseFloat(value.trim());
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return null;
}

async function quoteFxAlertRate(input: {
  readonly baseCurrency: string;
  readonly quoteCurrency: string;
  readonly fxService?: ServiceBindingFetcher;
  readonly horizonUrl?: string;
  readonly allowLiveHorizon?: boolean;
  readonly stellarNetwork: StellarNetwork;
  readonly fetchImpl?: typeof fetch;
}): Promise<number | null> {
  const base = input.baseCurrency.trim().toUpperCase();
  const quote = input.quoteCurrency.trim().toUpperCase();
  if (base === quote) return 1;

  const sourcePathAsset = normalizeStellarPathAsset(base);
  const destPathAsset = normalizeStellarPathAsset(quote);
  if (
    sourcePathAsset &&
    destPathAsset &&
    sourcePathAsset !== destPathAsset &&
    (input.horizonUrl || input.allowLiveHorizon)
  ) {
    try {
      const pathQuote = await quoteNativeStellarPath({
        network: input.stellarNetwork,
        sourceAsset: sourcePathAsset,
        destinationAsset: destPathAsset,
        sourceAmount: '100',
        ...(input.horizonUrl ? { horizonUrl: input.horizonUrl } : {}),
        ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
      });
      const rate = pathQuote.ok ? parsePositiveRateNumber(pathQuote.effectiveRate) : null;
      if (rate !== null) {
        return rate;
      }
    } catch {}
  }

  if (input.fxService) {
    try {
      const fromAsset = mapCurrencyToFxServiceAsset(base);
      const toAsset = mapCurrencyToFxServiceAsset(quote);
      const res = await input.fxService.fetch(
        new Request('http://fx.internal/v1/fx/quote', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            fromAsset,
            toAsset,
            fromAmount: '100.00',
            preferStellarNative: false,
          }),
        })
      );
      if (res.ok) {
        const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
        const quoteObj =
          body && typeof body['quote'] === 'object' && body['quote'] !== null
            ? (body['quote'] as Record<string, unknown>)
            : null;
        const directRate =
          parsePositiveRateNumber(quoteObj?.['rate']) ??
          parsePositiveRateNumber(quoteObj?.['effectiveRate']);
        if (directRate !== null) {
          return directRate;
        }
        const toAmount =
          parsePositiveRateNumber(quoteObj?.['toAmount']) ??
          parsePositiveRateNumber(body?.['minReceiveAmount']);
        if (toAmount !== null) {
          return toAmount / 100;
        }
      }
    } catch {}
  }

  const baseUsd = CURRENCY_USD_REFERENCE_RATES[base];
  const quoteUsd = CURRENCY_USD_REFERENCE_RATES[quote];
  if (baseUsd && quoteUsd && baseUsd > 0 && quoteUsd > 0) {
    return baseUsd / quoteUsd;
  }

  return null;
}

export async function evaluateActiveFxRateAlerts(
  input: EvaluateFxRateAlertsInput
): Promise<EvaluateFxRateAlertsResult> {
  const activeAlerts = await input.store.listFxRateAlerts({ status: 'active' });
  if (activeAlerts.length === 0) {
    return { ok: true, checked: 0, triggered: 0, alerts: [] };
  }

  const nowFn = input.now ?? (() => new Date());
  const nowIso = nowFn().toISOString();
  const stellarNetwork: StellarNetwork = input.stellarNetwork ?? 'stellar-testnet';
  const sendReceipt = input.sendWhatsAppReceiptImpl ?? sendWhatsAppTextReceipt;

  const eligibleAlerts = activeAlerts.filter(
    (alert) => !alert.cooldownUntil || alert.cooldownUntil <= nowIso
  );

  const distinctPairs = new Map<string, { readonly base: string; readonly quote: string }>();
  for (const alert of eligibleAlerts) {
    const base = alert.baseCurrency.trim().toUpperCase();
    const quote = alert.quoteCurrency.trim().toUpperCase();
    const pairKey = `${base}/${quote}`;
    if (!distinctPairs.has(pairKey)) {
      distinctPairs.set(pairKey, { base, quote });
    }
  }

  const quotedEntries = await Promise.all(
    Array.from(distinctPairs.entries()).map(async ([pairKey, { base, quote }]) => {
      const rate = await quoteFxAlertRate({
        baseCurrency: base,
        quoteCurrency: quote,
        fxService: input.fxService,
        horizonUrl: input.horizonUrl,
        allowLiveHorizon: input.allowLiveHorizon,
        stellarNetwork,
        fetchImpl: input.fetchImpl,
      });
      return [pairKey, rate] as const;
    })
  );
  const rateByPair = new Map<string, number | null>(quotedEntries);

  const triggeredOutcomes = await Promise.all(
    eligibleAlerts.map(async (alert): Promise<EvaluatedFxRateAlertOutcome | null> => {
      const base = alert.baseCurrency.trim().toUpperCase();
      const quote = alert.quoteCurrency.trim().toUpperCase();
      const pairKey = `${base}/${quote}`;
      const currentRate = rateByPair.get(pairKey) ?? null;
      if (currentRate === null) {
        return null;
      }

      const targetRate = alert.targetRateMicros / 1_000_000;
      const isTriggered =
        alert.direction === 'below' ? currentRate <= targetRate : currentRate >= targetRate;
      if (!isTriggered) {
        return null;
      }

      const wallet = await input.store.getCustomerWallet(alert.customerId);
      const locale = resolveLanguageCode(wallet?.locale, 'es');
      const recipientWaId = alert.whatsappUserId?.trim() || wallet?.whatsappUserId?.trim() || '';
      const body = formatTemplate(getMessages(locale, 'es').stellar.rateAlertTriggered, {
        pair: isolateLtr(pairKey, locale),
        current: isolateLtr(currentRate.toFixed(4), locale),
        target: isolateLtr(targetRate.toFixed(4), locale),
      });

      let notified = false;
      if (recipientWaId) {
        const delivery = await sendReceipt({
          to: recipientWaId,
          body,
          config: input.adapterConfig,
          fetchImpl: input.fetchImpl,
        });
        notified = delivery.ok;
      }

      await Promise.all([
        input.store.updateFxRateAlert(alert.id, {
          status: 'triggered',
          lastTriggeredAt: nowIso,
          updatedAt: nowIso,
        }),
        input.store.recordAuditEvent({
          workspaceId: alert.workspaceId,
          actorUserId: alert.customerId,
          category: 'alerts',
          action: 'alerts.fx_rate_triggered',
          targetType: 'fx_rate_alert',
          targetId: alert.id,
          metadata: {
            pair: pairKey,
            direction: alert.direction,
            currentRate,
            targetRate,
            locale,
            notified,
          },
        }),
      ]);

      return {
        alertId: alert.id,
        pair: pairKey,
        currentRate,
        targetRate,
        locale,
        notified,
      };
    })
  );

  const triggeredAlerts = triggeredOutcomes.filter(
    (entry): entry is EvaluatedFxRateAlertOutcome => entry !== null
  );

  return {
    ok: true,
    checked: activeAlerts.length,
    triggered: triggeredAlerts.length,
    alerts: triggeredAlerts,
  };
}

interface ApiAppEnv {
  readonly Bindings: ApiWorkerEnv;
  readonly Variables: ApiAppVariables;
}

const apiFactory = createFactory<ApiAppEnv>();
const defineApiHandler = apiFactory.defineHandler;

export function createApiApp(deps?: CreateApiAppDeps) {
  const app = new Hono<ApiAppEnv>();
  const nowFn = deps?.now ?? (() => new Date());
  const replayStore = deps?.replayStore ?? createMemoryWebhookReplayStore();

  const d1StoreCache = new WeakMap<D1DatabaseLike, Promise<HarnessStore>>();
  const stellarAdapterCache = new Map<string, StellarWalletAdapter>();
  let defaultMemoryStorePromise: Promise<HarnessStore> | null = null;
  let customStoreSeeded = false;

  async function resolveStore(env: ApiWorkerEnv | undefined): Promise<HarnessStore> {
    if (deps?.store) {
      if (!customStoreSeeded) {
        customStoreSeeded = true;
        const existing = await deps.store.getWorkspace(DEMO_WORKSPACE_ID);
        if (!existing) {
          await deps.store.seedDemoWorkspace();
        }
      }
      return deps.store;
    }

    if (env?.DB) {
      let cached = d1StoreCache.get(env.DB);
      if (!cached) {
        const dbBinding = env.DB;
        cached = (async () => {
          await ensureD1Schema(dbBinding);
          const d1Store = createD1HarnessStore(dbBinding);
          await d1Store.seedDemoWorkspace();
          return d1Store;
        })();
        d1StoreCache.set(dbBinding, cached);
      }
      return cached;
    }

    if (!defaultMemoryStorePromise) {
      defaultMemoryStorePromise = (async () => {
        const memStore = createMemoryHarnessStore();
        await memStore.seedDemoWorkspace();
        return memStore;
      })();
    }
    return defaultMemoryStorePromise;
  }

  function resolveHmacSecret(env: ApiWorkerEnv | undefined): string {
    return deps?.hmacSecret ?? readEnvValue(env, 'HARNESS_HMAC_SECRET') ?? DEV_DEFAULT_HMAC_SECRET;
  }

  function resolveMcpTokenSecret(env: ApiWorkerEnv | undefined): string | undefined {
    return (
      deps?.authSessionSecret ??
      readEnvValue(env, 'AUTH_SESSION_SECRET') ??
      deps?.hmacSecret ??
      readEnvValue(env, 'HARNESS_HMAC_SECRET')
    );
  }

  function resolveAppBaseUrl(env: ApiWorkerEnv | undefined): string {
    const raw =
      deps?.appBaseUrl ?? readEnvValue(env, 'NEXT_PUBLIC_APP_URL') ?? 'http://localhost:3000';
    return raw.replace(/\/+$/, '');
  }

  function resolveAdapterConfig(env: ApiWorkerEnv | undefined): ChannelAdapterConfig {
    if (deps?.adapterConfig) return deps.adapterConfig;
    return {
      whatsappAppSecret: readEnvValue(env, 'WHATSAPP_APP_SECRET'),
      whatsappVerifyToken: readEnvValue(env, 'WHATSAPP_VERIFY_TOKEN'),
      whatsappAccessToken: readEnvValue(env, 'WHATSAPP_ACCESS_TOKEN'),
      whatsappPhoneNumberId: readEnvValue(env, 'WHATSAPP_PHONE_NUMBER_ID'),
    };
  }

  function resolveAudioConfig(env: ApiWorkerEnv | undefined): WhatsAppAudioConfig | undefined {
    if (deps?.audioConfig) return deps.audioConfig;
    const googleApiKey = readEnvValue(env, 'GOOGLE_GENERATIVE_AI_API_KEY');
    const openaiApiKey = readEnvValue(env, 'OPENAI_API_KEY');
    const elevenLabsApiKey =
      readEnvValue(env, 'ELEVENLABS_API_KEY') ?? readEnvValue(env, 'ELEVEN_LABS_KEY');
    const elevenLabsVoiceId = readEnvValue(env, 'ELEVENLABS_VOICE_ID');
    const workersAi = env?.AI;
    if (!googleApiKey && !openaiApiKey && !elevenLabsApiKey && !workersAi) {
      return undefined;
    }
    return {
      ...(googleApiKey ? { googleApiKey } : {}),
      ...(openaiApiKey ? { openaiApiKey } : {}),
      ...(elevenLabsApiKey ? { elevenLabsApiKey } : {}),
      ...(elevenLabsVoiceId ? { elevenLabsVoiceId } : {}),
      ...(workersAi ? { workersAi } : {}),
      ...(deps?.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    };
  }

  function resolveVisionConfig(env: ApiWorkerEnv | undefined): WhatsAppVisionConfig | undefined {
    if (deps?.visionConfig) return deps.visionConfig;
    const googleApiKey = readEnvValue(env, 'GOOGLE_GENERATIVE_AI_API_KEY');
    const openaiApiKey = readEnvValue(env, 'OPENAI_API_KEY');
    if (!googleApiKey && !openaiApiKey) {
      return undefined;
    }
    const googleVisionModel = readEnvValue(env, 'GOOGLE_VISION_MODEL');
    const openaiVisionModel = readEnvValue(env, 'OPENAI_VISION_MODEL');
    return {
      ...(googleApiKey ? { googleApiKey } : {}),
      ...(googleVisionModel ? { googleVisionModel } : {}),
      ...(openaiApiKey ? { openaiApiKey } : {}),
      ...(openaiVisionModel ? { openaiVisionModel } : {}),
      ...(deps?.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    };
  }

  function resolveFlowIds(env: ApiWorkerEnv | undefined): PasilloFlowIdsConfig | undefined {
    if (deps?.flowIds) return deps.flowIds;
    const sendMoney = readEnvValue(env, 'WHATSAPP_FLOW_SEND_ID');
    const fxConvert = readEnvValue(env, 'WHATSAPP_FLOW_FX_ID');
    if (!sendMoney && !fxConvert) {
      return undefined;
    }
    const rawMode = readEnvValue(env, 'WHATSAPP_FLOW_MODE')?.toLowerCase();
    const mode: 'draft' | 'published' | undefined =
      rawMode === 'draft' ? 'draft' : rawMode === 'published' ? 'published' : undefined;
    return {
      ...(sendMoney ? { sendMoney } : {}),
      ...(fxConvert ? { fxConvert } : {}),
      ...(mode ? { mode } : {}),
    };
  }

  function resolveRampService(env: ApiWorkerEnv | undefined): ServiceBindingFetcher | undefined {
    if (deps?.rampService) return deps.rampService;
    if (env?.RAMP) return env.RAMP;
    const baseUrl = readEnvValue(env, 'RAMP_BASE_URL');
    if (baseUrl) {
      return createUrlServiceFetcher(baseUrl, deps?.fetchImpl);
    }
    return undefined;
  }

  function resolveFxService(env: ApiWorkerEnv | undefined): ServiceBindingFetcher | undefined {
    if (deps?.fxService) return deps.fxService;
    if (env?.FX) return env.FX;
    const baseUrl = readEnvValue(env, 'FX_BASE_URL');
    if (baseUrl) {
      return createUrlServiceFetcher(baseUrl, deps?.fetchImpl);
    }
    return undefined;
  }

  function resolveCodeModeProviders(env: ApiWorkerEnv | undefined): CodeModeProviderConfig {
    if (deps?.providers) return deps.providers;
    return {
      diditApiKey: readEnvValue(env, 'DIDIT_API_KEY'),
      diditWorkflowId: readEnvValue(env, 'DIDIT_WORKFLOW_ID'),
      diditCallbackUrl: readEnvValue(env, 'DIDIT_CALLBACK_URL'),
    };
  }

  function buildCodeModeDispatchContext(params: {
    readonly env: ApiWorkerEnv | undefined;
    readonly store: HarnessStore;
    readonly workspaceId: string;
    readonly actorId: string;
    readonly scope: HarnessScope;
    readonly readOnly: boolean;
  }): CodeModeDispatchContext {
    const { env, store, workspaceId, actorId, scope, readOnly } = params;
    const audioConfig = resolveAudioConfig(env);
    const visionConfig = resolveVisionConfig(env);
    const personalWalletStore = resolvePersonalWalletStoreForActor(env, actorId, workspaceId);
    const rustMemoryClient = resolveRustMemoryClient(env);
    const memoryBackend =
      deps?.memoryBackend ??
      (rustMemoryClient
        ? createRustTurnMemoryBackend(rustMemoryClient, {
            workspaceId,
            actorId,
            scope,
            nowSecs: () => Math.floor(nowFn().getTime() / 1000),
          })
        : undefined);
    const raven = resolveRavenRuntime(env);
    const rampService = resolveRampService(env);
    const fxService = resolveFxService(env);
    const approvalService = resolveApprovalService(env);
    const approvalPublicUrl = resolveApprovalPublicUrl(env);
    const arcRpcUrl = readEnvValue(env, 'ARC_RPC_URL');
    const goldskyEdgeApiKey = readEnvValue(env, 'GOLDSKY_EDGE_API_KEY');
    const rawLiveRpc = readEnvValue(env, 'STELLAR_LIVE_RPC');
    const liveRpc = rawLiveRpc === 'true' ? true : rawLiveRpc === 'false' ? false : undefined;

    return {
      store,
      workspaceId,
      actorId,
      scope,
      channel: 'mcp',
      readOnly,
      adapterConfig: resolveAdapterConfig(env),
      ...(audioConfig ? { audioConfig } : {}),
      ...(visionConfig ? { visionConfig } : {}),
      ...(memoryBackend ? { memoryBackend } : {}),
      ...(personalWalletStore ? { personalWalletStore } : {}),
      stellarNetwork: raven.stellarNetwork,
      ...(raven.sorobanRpcUrl ? { sorobanRpcUrl: raven.sorobanRpcUrl } : {}),
      ...(raven.horizonUrl ? { horizonUrl: raven.horizonUrl } : {}),
      ...(arcRpcUrl ? { arcRpcUrl } : {}),
      ...(goldskyEdgeApiKey ? { goldskyEdgeApiKey } : {}),
      ...(liveRpc !== undefined ? { liveRpc } : {}),
      ...(raven.ravenProvider !== undefined ? { ravenProvider: raven.ravenProvider } : {}),
      ...(raven.ravenToken ? { ravenToken: raven.ravenToken } : {}),
      ...(rampService ? { rampService } : {}),
      ...(fxService ? { fxService } : {}),
      ...(approvalService ? { approvalService } : {}),
      ...(approvalPublicUrl ? { approvalPublicUrl } : {}),
      publicAppUrl: resolveAppBaseUrl(env),
      providers: resolveCodeModeProviders(env),
      ...(deps?.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    };
  }

  function resolveRustMemoryClient(env: ApiWorkerEnv | undefined): RustMemoryClient | null {
    if (deps?.rustMemoryClient) return deps.rustMemoryClient;
    const apiKey = readEnvValue(env, 'MEMORY_API_KEY');
    const hmacSecret = readEnvValue(env, 'MEMORY_HMAC_SECRET');
    if (!apiKey || !hmacSecret) return null;
    if (env?.MEMORY) {
      return createRustMemoryClient({
        apiKey,
        hmacSecret,
        serviceBinding: env.MEMORY,
        nowSecs: () => Math.floor(nowFn().getTime() / 1000),
      });
    }
    const baseUrl = readEnvValue(env, 'MEMORY_BRAIN_URL');
    if (baseUrl && !baseUrl.includes('localhost')) {
      return createRustMemoryClient({
        apiKey,
        hmacSecret,
        baseUrl,
        fetchImpl: deps?.fetchImpl,
        nowSecs: () => Math.floor(nowFn().getTime() / 1000),
      });
    }
    return null;
  }

  function resolvePersonalWalletStoreForActor(
    env: ApiWorkerEnv | undefined,
    actorId: string,
    workspaceId: string
  ): PersonalWalletMemoryStore | undefined {
    if (deps?.personalWalletStore) return deps.personalWalletStore;
    const client = resolveRustMemoryClient(env);
    if (!client) return undefined;
    return createRustPersonalWalletStore(client, {
      userId: actorId,
      workspaceId,
      nowSecs: () => Math.floor(nowFn().getTime() / 1000),
    });
  }

  function resolveApprovalService(
    env: ApiWorkerEnv | undefined
  ): ServiceBindingFetcher | undefined {
    if (deps?.approvalService) return deps.approvalService;
    if (env?.APPROVAL) return env.APPROVAL;
    const baseUrl = readEnvValue(env, 'APPROVAL_BASE_URL');
    if (baseUrl) {
      return createUrlServiceFetcher(baseUrl, deps?.fetchImpl);
    }
    return undefined;
  }

  function resolveApprovalPublicUrl(env: ApiWorkerEnv | undefined): string | undefined {
    const raw = deps?.approvalPublicUrl ?? readEnvValue(env, 'APPROVAL_PUBLIC_URL');
    return raw ? raw.replace(/\/+$/, '') : undefined;
  }

  function resolveStellarAdapter(env: ApiWorkerEnv | undefined): StellarWalletAdapter {
    if (deps?.stellarAdapter) return deps.stellarAdapter;
    const testnetRpcUrl = readEnvValue(env, 'STELLAR_SOROBAN_RPC_URL') ?? '';
    const cacheKey = testnetRpcUrl;
    const cached = stellarAdapterCache.get(cacheKey);
    if (cached) return cached;
    const adapter = createStellarWalletAdapter({
      ...(testnetRpcUrl ? { testnetRpcUrl } : {}),
      ...(deps?.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      now: nowFn,
    });
    stellarAdapterCache.set(cacheKey, adapter);
    return adapter;
  }

  function resolveRavenRuntime(env: ApiWorkerEnv | undefined) {
    const ravenToken = readEnvValue(env, 'STELLAR_RAVEN_OAUTH_TOKEN');
    const ravenEndpoint = readEnvValue(env, 'STELLAR_RAVEN_MCP_URL');
    const ravenProvider =
      deps?.ravenProvider !== undefined
        ? deps.ravenProvider
        : ravenToken
          ? createStellarRavenKnowledgeProvider({
              bearerToken: ravenToken,
              ...(ravenEndpoint ? { endpoint: ravenEndpoint } : {}),
              ...(deps?.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
              now: nowFn,
            })
          : undefined;
    const sorobanRpcUrl = readEnvValue(env, 'STELLAR_SOROBAN_RPC_URL');
    const horizonUrl = readEnvValue(env, 'STELLAR_HORIZON_URL');
    const configuredNetwork = readEnvValue(env, 'STELLAR_NETWORK');
    const stellarNetwork: StellarNetwork =
      configuredNetwork === 'stellar-mainnet' ? 'stellar-mainnet' : 'stellar-testnet';
    return { ravenToken, ravenProvider, sorobanRpcUrl, horizonUrl, stellarNetwork };
  }

  function resolveWalletPortfolioProvider(store: HarnessStore, env: ApiWorkerEnv | undefined) {
    const stellarAdapter = resolveStellarAdapter(env);
    const arcRpcUrl = readEnvValue(env, 'ARC_RPC_URL');
    const goldskyEdgeApiKey = readEnvValue(env, 'GOLDSKY_EDGE_API_KEY');
    return createPasilloWalletPortfolioProvider({
      store,
      stellarAdapter,
      arcRpcUrl,
      goldskyEdgeApiKey,
      fetchImpl: deps?.fetchImpl,
      now: nowFn,
    });
  }

  function resolvePasilloRuntime(store: HarnessStore, env: ApiWorkerEnv | undefined) {
    const approvalService = resolveApprovalService(env);
    if (!approvalService) return null;
    const stellarAdapter = resolveStellarAdapter(env);
    const arcRpcUrl = readEnvValue(env, 'ARC_RPC_URL');
    const goldskyEdgeApiKey = readEnvValue(env, 'GOLDSKY_EDGE_API_KEY');
    const passkeyOnboardingEnabled = readEnvValue(env, 'PASILLO_PASSKEY_ONBOARDING') !== 'false';
    const hooks = passkeyOnboardingEnabled
      ? createPasilloChannelHooks({
          store,
          approvalService,
          approvalPublicUrl: resolveApprovalPublicUrl(env),
          stellarAdapter,
          arcRpcUrl,
          goldskyEdgeApiKey,
          defaultTreasuryAddress: readEnvValue(env, 'STELLAR_DEFAULT_TREASURY_ADDRESS'),
          fetchImpl: deps?.fetchImpl,
          now: nowFn,
        })
      : undefined;
    const walletPortfolioProvider = resolveWalletPortfolioProvider(store, env);
    return { hooks, walletPortfolioProvider };
  }

  function resolveSendWhatsAppReply(): typeof sendWhatsAppCloudReply | undefined {
    if (deps?.sendWhatsAppReplyImpl) return deps.sendWhatsAppReplyImpl;
    if (deps?.fetchImpl) {
      const fetchImpl = deps.fetchImpl;
      return (payload, options) => sendWhatsAppCloudReply(payload, { ...options, fetchImpl });
    }
    return undefined;
  }

  const onboardingCache = new WeakMap<HarnessStore, ChannelOnboardingCore>();
  function getOnboarding(
    store: HarnessStore,
    env: ApiWorkerEnv | undefined
  ): ChannelOnboardingCore {
    let instance = onboardingCache.get(store);
    if (!instance) {
      instance = new ChannelOnboardingCore({
        store,
        appBaseUrl: resolveAppBaseUrl(env),
        deliverOtp: deps?.deliverOtp,
        now: nowFn,
      });
      onboardingCache.set(store, instance);
    }
    return instance;
  }

  app.use('*', async (c, next) => {
    const trace = extractOrCreateTraceContext(c.req.raw.headers);
    c.set('trace', trace);
    await next();
    c.header('traceparent', trace.traceparent);
    c.header('x-trace-id', trace.traceId);
  });

  app.onError((err, c) => {
    if (err instanceof HTTPException) {
      return err.getResponse();
    }
    const trace = c.get('trace');
    if (isAiProviderNotConfiguredError(err)) {
      return c.json(
        {
          ok: false,
          code: err.code,
          provider: err.provider,
          missingEnvVars: err.missingEnvVars,
          error: err.message,
          ...(trace ? { traceId: trace.traceId } : {}),
        },
        503
      );
    }
    const message = err instanceof Error ? err.message : String(err);
    return c.json(
      {
        ok: false,
        error: message,
        ...(trace ? { traceId: trace.traceId } : {}),
      },
      500
    );
  });

  app.get('/health', (c) =>
    c.json({
      ok: true,
      service: 'stellar-whatsapp-api',
      channel: 'whatsapp',
      runtime: 'hono-v5',
    })
  );

  app.get(
    '/v1/ops/items',
    defineApiHandler({ query: ListOpsQuerySchema })(async (c, { query }) => {
      const store = await resolveStore(c.env);
      const workspaceId = query.workspaceId ?? c.req.header('x-workspace-id') ?? DEMO_WORKSPACE_ID;
      const items = await store.listOpsItems(workspaceId, query.status);
      return c.json({ ok: true, workspaceId, items, count: items.length }, 200);
    })
  );

  app.post(
    '/v1/ops/items',
    defineApiHandler({ json: CreateOpsItemBodySchema })(async (c, { json }) => {
      const store = await resolveStore(c.env);
      const workspaceId = json.workspaceId ?? c.req.header('x-workspace-id') ?? DEMO_WORKSPACE_ID;
      const actorId = json.userId ?? c.req.header('x-actor-id') ?? DEMO_USER_ID;

      const item = await store.createOpsItem({
        workspaceId,
        createdByUserId: actorId,
        kind: json.kind,
        title: json.title,
        counterparty: json.counterparty ?? null,
        amountCents: json.amountCents,
        currency: json.currency,
        status: json.status,
        metadata: json.metadata,
      });
      await store.recordAuditEvent({
        workspaceId,
        actorUserId: actorId,
        category: 'ops',
        action: 'ops.item_created',
        targetType: 'ops_item',
        targetId: item.id,
        metadata: { kind: item.kind, amountCents: item.amountCents },
      });
      return c.json({ ok: true, item }, 201);
    })
  );

  app.get(
    '/v1/approvals',
    defineApiHandler({ query: ListApprovalsQuerySchema })(async (c, { query }) => {
      const store = await resolveStore(c.env);
      const workspaceId = query.workspaceId ?? c.req.header('x-workspace-id') ?? DEMO_WORKSPACE_ID;
      const approvals = await store.listPendingApprovals(workspaceId, query.status);
      return c.json({ ok: true, workspaceId, approvals, count: approvals.length }, 200);
    })
  );

  app.post(
    '/v1/approvals/stage',
    defineApiHandler({ json: StageApprovalBodySchema })(async (c, { json }) => {
      const store = await resolveStore(c.env);
      const workspaceId = json.workspaceId ?? c.req.header('x-workspace-id') ?? DEMO_WORKSPACE_ID;
      const actorId = json.userId ?? c.req.header('x-actor-id') ?? DEMO_USER_ID;

      const approval = await store.stageApproval({
        workspaceId,
        createdByUserId: actorId,
        actionType: json.actionType,
        summary: json.summary,
        amountCents: json.amountCents,
        currency: json.currency,
        payload: json.payload,
        sourceChannel: json.sourceChannel,
        ttlSeconds: json.ttlSeconds,
      });
      await store.recordAuditEvent({
        workspaceId,
        actorUserId: actorId,
        category: 'approval',
        action: 'approval.staged',
        targetType: 'pending_approval',
        targetId: approval.id,
        metadata: { actionType: approval.actionType, sourceChannel: approval.sourceChannel },
      });
      return c.json({ ok: true, approval }, 201);
    })
  );

  app.post(
    '/v1/approvals/:id/decide',
    defineApiHandler({ param: ApprovalIdParamSchema, json: DecideApprovalBodySchema })(
      async (c, { param, json }) => {
        const store = await resolveStore(c.env);
        const existing = await store.getPendingApproval(param.id);
        if (!existing) {
          return c.json({ ok: false, error: 'Approval not found' }, 404);
        }
        const workspaceId =
          json.workspaceId ?? c.req.header('x-workspace-id') ?? existing.workspaceId;
        const actorId = json.userId ?? c.req.header('x-actor-id') ?? DEMO_USER_ID;

        if (existing.workspaceId !== workspaceId) {
          return c.json({ ok: false, error: 'Approval does not belong to workspace' }, 403);
        }
        if (existing.status !== 'pending') {
          return c.json(
            { ok: false, error: `Approval already resolved with status "${existing.status}"` },
            409
          );
        }

        const updated = await store.decideApproval({
          approvalId: param.id,
          workspaceId,
          actorUserId: actorId,
          decision: json.decision,
        });
        if (!updated) {
          return c.json({ ok: false, error: 'Approval could not be updated' }, 409);
        }
        await store.recordAuditEvent({
          workspaceId,
          actorUserId: actorId,
          category: 'approval',
          action: `approval.${json.decision}`,
          targetType: 'pending_approval',
          targetId: updated.id,
        });
        return c.json({ ok: true, approval: updated }, 200);
      }
    )
  );

  app.post(
    '/v1/approvals/:id/intent',
    defineApiHandler({ param: ApprovalIdParamSchema, json: CreateApprovalIntentBodySchema })(
      async (c, { param, json }) => {
        const store = await resolveStore(c.env);
        const approval = await store.getPendingApproval(param.id);
        if (!approval) {
          return c.json({ ok: false, error: 'Approval not found' }, 404);
        }
        const workspaceId =
          json.workspaceId ?? c.req.header('x-workspace-id') ?? approval.workspaceId;
        if (approval.workspaceId !== workspaceId) {
          return c.json({ ok: false, error: 'Approval does not belong to workspace' }, 403);
        }
        if (approval.status !== 'pending') {
          return c.json({ ok: false, error: `Approval is already ${approval.status}` }, 409);
        }

        const actorId = json.userId ?? c.req.header('x-actor-id') ?? DEMO_USER_ID;
        const token = generateRandomTokenHex(24);
        const tokenHash = await hashSecretToken(token);
        const intent = await store.createApprovalIntent({
          approvalId: approval.id,
          workspaceId,
          userId: actorId,
          tokenHash,
          channel: json.channel,
          channelThreadId: json.channelThreadId ?? null,
          ttlSeconds: json.ttlSeconds,
        });

        const baseUrl = resolveAppBaseUrl(c.env);
        const approvalUrl = `${baseUrl}/approve/${intent.id}?token=${encodeURIComponent(token)}`;
        return c.json(
          {
            ok: true,
            intentId: intent.id,
            approvalId: approval.id,
            token,
            approvalUrl,
            expiresAt: intent.expiresAt,
          },
          201
        );
      }
    )
  );

  app.get(
    '/v1/approve/:intentId/prepare',
    defineApiHandler({ param: IntentIdParamSchema, query: PrepareIntentQuerySchema })(
      async (c, { param, query }) => {
        const store = await resolveStore(c.env);
        const intent = await store.getApprovalIntent(param.intentId);
        if (!intent) {
          return c.json({ ok: false, error: 'Approval intent not found' }, 404);
        }

        const providedHash = await hashSecretToken(query.token);
        if (!constantTimeEqualHex(providedHash, intent.tokenHash)) {
          return c.json({ ok: false, error: 'Invalid approval token' }, 401);
        }

        const nowIso = nowFn().toISOString();
        const expired = intent.expiresAt < nowIso;
        const consumed = Boolean(intent.consumedAt);
        if (consumed || expired) {
          return c.json(
            {
              ok: false,
              error: consumed ? 'Approval link has already been used' : 'Approval link has expired',
              consumed,
              expired,
            },
            409
          );
        }

        const [approval, workspace] = await Promise.all([
          store.getPendingApproval(intent.approvalId),
          store.getWorkspace(intent.workspaceId),
        ]);
        if (!approval) {
          return c.json({ ok: false, error: 'Underlying approval missing' }, 404);
        }

        return c.json(
          {
            ok: true,
            intent: {
              id: intent.id,
              approvalId: intent.approvalId,
              workspaceId: intent.workspaceId,
              channel: intent.channel,
              expiresAt: intent.expiresAt,
              consumedAt: intent.consumedAt,
              consumed,
              expired,
            },
            approval,
            workspace: workspace ? { id: workspace.id, name: workspace.name } : null,
          },
          200
        );
      }
    )
  );

  app.post(
    '/v1/approve/:intentId/complete',
    defineApiHandler({ param: IntentIdParamSchema, json: CompleteIntentBodySchema })(
      async (c, { param, json }) => {
        const store = await resolveStore(c.env);
        const tokenHash = await hashSecretToken(json.token);
        const nowIso = nowFn().toISOString();
        const consumed = await store.consumeApprovalIntent(param.intentId, tokenHash, nowIso);
        if (!consumed) {
          return c.json(
            { ok: false, error: 'Approval token is invalid, expired, or already consumed' },
            409
          );
        }

        const updated = await store.decideApproval({
          approvalId: consumed.approvalId,
          workspaceId: consumed.workspaceId,
          actorUserId: consumed.userId,
          decision: json.decision,
        });
        if (!updated) {
          return c.json(
            { ok: false, error: 'Approval was already resolved outside this link' },
            409
          );
        }

        const trace = c.get('trace');
        const auditEvent = await store.recordAuditEvent({
          workspaceId: consumed.workspaceId,
          actorUserId: consumed.userId,
          category: 'approval',
          action: `approval.one_tap_${json.decision}`,
          targetType: 'pending_approval',
          targetId: updated.id,
          metadata: {
            intentId: consumed.id,
            channel: consumed.channel,
            traceId: trace.traceId,
          },
        });

        return c.json(
          {
            ok: true,
            receipt: {
              receiptId: `rcpt_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
              intentId: consumed.id,
              approvalId: updated.id,
              workspaceId: consumed.workspaceId,
              actorUserId: consumed.userId,
              decision: json.decision,
              decidedAt: updated.decidedAt ?? nowIso,
              auditEventId: auditEvent.id,
              traceId: trace.traceId,
            },
            approval: updated,
            auditEvent,
          },
          200
        );
      }
    )
  );

  app.post(
    '/v1/channels/otp/start',
    defineApiHandler({ json: OtpStartBodySchema })(async (c, { json }) => {
      const store = await resolveStore(c.env);
      const onboarding = getOnboarding(store, c.env);
      const result = await onboarding.startEmailOtp({
        channel: json.channel,
        externalUserId: json.externalUserId,
        email: json.email,
      });
      if (!result.ok) {
        const status = result.reason === 'rate_limited' ? 429 : 400;
        return c.json({ ok: false, error: result.reason }, status);
      }
      return c.json(
        {
          ok: true,
          expiresAt: result.expiresAt,
          message:
            'If that email can access a workspace, a 6-digit verification code has been issued.',
        },
        200
      );
    })
  );

  app.post(
    '/v1/channels/otp/verify',
    defineApiHandler({ json: OtpVerifyBodySchema })(async (c, { json }) => {
      const store = await resolveStore(c.env);
      const onboarding = getOnboarding(store, c.env);
      const result = await onboarding.verifyEmailOtp({
        channel: json.channel,
        externalUserId: json.externalUserId,
        code: json.code,
        displayName: json.displayName,
      });
      if (!result.ok) {
        const status = result.reason === 'too_many_attempts' ? 429 : 401;
        return c.json({ ok: false, error: result.reason }, status);
      }
      return c.json(
        {
          ok: true,
          identity: result.identity,
          workspaceName: result.workspaceName,
        },
        200
      );
    })
  );

  const handleChannelWebhook = defineApiHandler({ param: ChannelParamSchema })(async (
    c,
    { param }
  ) => {
    const store = await resolveStore(c.env);
    const pasillo = resolvePasilloRuntime(store, c.env);
    const modelConfig = deps?.modelConfig ?? resolveModelConfigFromEnv(c.env);
    const audioConfig = resolveAudioConfig(c.env);
    const visionConfig = resolveVisionConfig(c.env);
    const flowIds = resolveFlowIds(c.env);
    const rustMemoryClient = resolveRustMemoryClient(c.env);
    const raven = resolveRavenRuntime(c.env);
    const baseRunner = deps?.runTurn ?? runAgentTurn;
    const turnRunner: AgentTurnRunner = async (turnInput) => {
      const profileUserId = turnInput.customerId ?? turnInput.actorId;
      const personalWalletStore =
        turnInput.personalWalletStore ??
        deps?.personalWalletStore ??
        (rustMemoryClient
          ? createRustPersonalWalletStore(rustMemoryClient, {
              userId: profileUserId,
              workspaceId: turnInput.workspaceId,
              nowSecs: () => Math.floor(nowFn().getTime() / 1000),
            })
          : undefined);
      const memoryBackend =
        turnInput.memoryBackend ??
        (rustMemoryClient
          ? createRustTurnMemoryBackend(rustMemoryClient, {
              workspaceId: turnInput.workspaceId,
              actorId: profileUserId,
              scope: turnInput.scope ?? 'workspace',
              nowSecs: () => Math.floor(nowFn().getTime() / 1000),
            })
          : undefined);
      const codemodeBackend =
        turnInput.codemodeBackend ??
        (() => {
          const dispatchCtx = buildCodeModeDispatchContext({
            env: c.env,
            store,
            workspaceId: turnInput.workspaceId,
            actorId: profileUserId,
            scope: turnInput.scope ?? 'workspace',
            readOnly: turnInput.readOnly === true,
          });
          const API_DELEGATED_TOOLS = new Set([
            'whatsapp.transcribe_audio',
            'whatsapp.parse_media_document',
            'wallet.quote_remittance',
            'wallet.prepare_remittance',
            'wallet.simulate_remittance',
            'wallet.get_transfer_status',
            'wallet.list_corridors',
            'wallet.list_beneficiaries',
            'wallet.save_beneficiary',
            'wallet.delete_beneficiary',
            'wallet.get_kyc_status',
            'wallet.start_kyc',
            'wallet.stage_payment_request',
            'wallet.get_receipt',
            'wallet.get_referral_summary',
            'wallet.stage_session_delegation',
            'wallet.list_session_delegations',
            'wallet.revoke_session_delegation',
          ]);
          return {
            async search(input: {
              readonly query: string;
              readonly toolsets?: readonly string[];
              readonly limit?: number;
            }) {
              const validToolsets = input.toolsets?.filter(isKnownToolset);
              return searchCodeModeCatalog({
                query: input.query,
                readOnly: turnInput.readOnly === true,
                ...(validToolsets && validToolsets.length > 0 ? { toolsets: validToolsets } : {}),
                ...(input.limit !== undefined ? { limit: input.limit } : {}),
              });
            },
            async execute(input: {
              readonly tool: string;
              readonly args: Record<string, unknown>;
              readonly readOnly: boolean;
            }) {
              if (!API_DELEGATED_TOOLS.has(input.tool.trim().toLowerCase())) {
                return undefined;
              }
              const ctxForCall =
                input.readOnly === dispatchCtx.readOnly
                  ? dispatchCtx
                  : { ...dispatchCtx, readOnly: input.readOnly };
              return dispatchCodeModeTool(ctxForCall, input.tool, input.args);
            },
          };
        })();
      const result = await baseRunner({
        ...turnInput,
        codemodeBackend,
        ...(pasillo
          ? {
              walletPortfolioProvider:
                turnInput.walletPortfolioProvider ?? pasillo.walletPortfolioProvider,
            }
          : {}),
        ...(modelConfig ? { modelConfig: turnInput.modelConfig ?? modelConfig } : {}),
        ...(personalWalletStore ? { personalWalletStore } : {}),
        ...(memoryBackend ? { memoryBackend } : {}),
        ...(raven.ravenToken ? { ravenToken: turnInput.ravenToken ?? raven.ravenToken } : {}),
        ...(raven.ravenProvider !== undefined
          ? { ravenProvider: turnInput.ravenProvider ?? raven.ravenProvider }
          : {}),
        ...(raven.sorobanRpcUrl
          ? { sorobanRpcUrl: turnInput.sorobanRpcUrl ?? raven.sorobanRpcUrl }
          : {}),
        ...(raven.horizonUrl ? { horizonUrl: turnInput.horizonUrl ?? raven.horizonUrl } : {}),
        stellarNetwork: turnInput.stellarNetwork ?? raven.stellarNetwork,
        ...(deps?.fetchImpl ? { fetchImpl: turnInput.fetchImpl ?? deps.fetchImpl } : {}),
      });
      const detectedLocale = result.personalProfile?.locale ?? result.personalProfile?.language;
      if (detectedLocale && profileUserId) {
        const persistPromise = store
          .updateCustomerWalletLocale(profileUserId, detectedLocale)
          .catch(() => undefined);
        try {
          c.executionCtx.waitUntil(persistPromise);
        } catch {
          void persistPromise;
        }
      }
      return result;
    };
    const sendReplyImpl = resolveSendWhatsAppReply();

    const bot = createWhatsAppBot({
      store,
      appBaseUrl: resolveAppBaseUrl(c.env),
      adapterConfig: resolveAdapterConfig(c.env),
      ...(audioConfig ? { audioConfig } : {}),
      ...(visionConfig ? { visionConfig } : {}),
      ...(flowIds ? { flowIds } : {}),
      deliverOtp: deps?.deliverOtp,
      now: nowFn,
      runTurn: turnRunner,
      replayStore,
      ...(deps?.dispatchOutboundWhatsApp !== undefined
        ? { dispatchOutboundReply: deps.dispatchOutboundWhatsApp }
        : {}),
      ...(sendReplyImpl ? { sendReplyImpl } : {}),
      ...(pasillo?.hooks ? { pasilloHooks: pasillo.hooks } : {}),
    });
    return bot.handleWebhookRequest(param.channel, c.req.raw);
  });

  app.get('/v1/channels/:channel/webhook', handleChannelWebhook);
  app.post('/v1/channels/:channel/webhook', handleChannelWebhook);

  app.post(
    '/v1/chat',
    defineApiHandler({ json: ChatBodySchema })(async (c, { json }) => {
      const store = await resolveStore(c.env);
      const trace = c.get('trace');
      const workspaceId = json.workspaceId ?? c.req.header('x-workspace-id') ?? DEMO_WORKSPACE_ID;
      const actorId = json.actorId ?? json.userId ?? c.req.header('x-actor-id') ?? DEMO_USER_ID;
      const message = (json.message ?? json.userText ?? '').trim();
      const channel: HarnessChannel = json.channel;
      const scope: HarnessScope = json.scope;
      const pasillo = resolvePasilloRuntime(store, c.env);
      const modelConfig = deps?.modelConfig ?? resolveModelConfigFromEnv(c.env);
      const rustMemoryClient = resolveRustMemoryClient(c.env);
      const raven = resolveRavenRuntime(c.env);
      const personalWalletStore = resolvePersonalWalletStoreForActor(c.env, actorId, workspaceId);
      const memoryBackend = rustMemoryClient
        ? createRustTurnMemoryBackend(rustMemoryClient, {
            workspaceId,
            actorId,
            scope,
            nowSecs: () => Math.floor(nowFn().getTime() / 1000),
          })
        : undefined;

      const runner = deps?.runTurn ?? runAgentTurn;
      const result = await runner({
        message,
        store,
        workspaceId,
        actorId,
        scope,
        channel,
        sessionId: json.sessionId ?? `${channel}:${actorId}`,
        threadId: json.threadId,
        readOnly: json.readOnly,
        history: json.history,
        trace,
        ...(pasillo ? { walletPortfolioProvider: pasillo.walletPortfolioProvider } : {}),
        ...(modelConfig ? { modelConfig } : {}),
        ...(personalWalletStore ? { personalWalletStore } : {}),
        ...(memoryBackend ? { memoryBackend } : {}),
        ...(raven.ravenToken ? { ravenToken: raven.ravenToken } : {}),
        ...(raven.ravenProvider !== undefined ? { ravenProvider: raven.ravenProvider } : {}),
        ...(raven.sorobanRpcUrl ? { sorobanRpcUrl: raven.sorobanRpcUrl } : {}),
        ...(raven.horizonUrl ? { horizonUrl: raven.horizonUrl } : {}),
        stellarNetwork: raven.stellarNetwork,
        ...(deps?.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      });

      const detectedLocale = result.personalProfile?.locale ?? result.personalProfile?.language;
      if (detectedLocale && actorId) {
        const persistPromise = store
          .updateCustomerWalletLocale(actorId, detectedLocale)
          .catch(() => undefined);
        try {
          c.executionCtx.waitUntil(persistPromise);
        } catch {
          void persistPromise;
        }
      }

      return c.json(
        {
          ok: true,
          text: result.text,
          toolCalls: result.toolCalls ?? [],
          stagedApprovals: result.stagedApprovals ?? [],
          uiSpecs: result.uiSpecs ?? [],
          reactionOutcome: result.reactionOutcome ?? 'completed',
          injectionFlagged: result.injectionFlagged ?? false,
          traceId: result.traceId ?? trace.traceId,
          ...(result.personalProfile ? { personalProfile: result.personalProfile } : {}),
        },
        200
      );
    })
  );

  app.post('/v1/mcp/token', async (c) => {
    const secret = resolveMcpTokenSecret(c.env);
    if (!secret) {
      return c.json(
        {
          ok: false,
          code: 'PROVIDER_NOT_CONFIGURED',
          error: 'AUTH_SESSION_SECRET or HARNESS_HMAC_SECRET is required to issue MCP tokens.',
          missingEnvVars: ['AUTH_SESSION_SECRET', 'HARNESS_HMAC_SECRET'],
        },
        503
      );
    }

    const rawBody = await c.req.text();
    const verification = await verifyInternalHmacRequest(
      rawBody,
      c.req.header(HARNESS_SIGNATURE_HEADER),
      c.env
    );
    if (!verification.ok) {
      return c.json({ ok: false, error: verification.reason }, 401);
    }

    let rawJson: unknown = {};
    if (rawBody.trim().length > 0) {
      try {
        rawJson = JSON.parse(rawBody);
      } catch {
        return c.json({ ok: false, error: 'Invalid JSON body' }, 400);
      }
    }

    const parsedBody = IssueMcpTokenBodySchema.safeParse(rawJson);
    if (!parsedBody.success) {
      return c.json({ ok: false, error: parsedBody.error.message }, 400);
    }
    const json = parsedBody.data;

    const store = await resolveStore(c.env);
    const workspaceId = json.workspaceId ?? c.req.header('x-workspace-id') ?? DEMO_WORKSPACE_ID;
    const workspace = await store.getWorkspace(workspaceId);
    if (!workspace) {
      return c.json({ ok: false, error: 'Workspace not found' }, 404);
    }

    const sub =
      json.sub ?? json.actorId ?? json.userId ?? c.req.header('x-actor-id') ?? DEMO_USER_ID;
    const toolsets = json.toolsets ? [...new Set(json.toolsets)] : undefined;
    const jti = json.jti ?? `mcp_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;

    const issued = await issueMcpBearerToken(
      {
        sub,
        workspaceId,
        scope: json.scope,
        readOnly: json.readOnly,
        ...(toolsets ? { toolsets } : {}),
        ...(json.ttlSeconds !== undefined ? { ttlSeconds: json.ttlSeconds } : {}),
        jti,
      },
      secret,
      Math.floor(nowFn().getTime() / 1000)
    );

    await store.recordAuditEvent({
      workspaceId,
      actorUserId: sub,
      category: 'mcp',
      action: 'mcp.token_issued',
      targetType: 'mcp_bearer_token',
      targetId: jti,
      metadata: {
        scope: issued.claims.scope,
        readOnly: issued.claims.readOnly,
        ...(issued.claims.toolsets ? { toolsets: issued.claims.toolsets } : {}),
        expiresAt: issued.expiresAt,
      },
    });

    c.header('cache-control', 'no-store');
    return c.json(
      {
        ok: true,
        token: issued.token,
        expiresAt: issued.expiresAt,
        claims: issued.claims,
      },
      200
    );
  });

  app.get('/v1/receipts/:receiptFile', async (c) => {
    const receiptFile = c.req.param('receiptFile').trim();
    const isPng = receiptFile.endsWith('.png');
    const isSvg = receiptFile.endsWith('.svg');
    if (!isPng && !isSvg) {
      return c.json(
        { ok: false, error: 'Unsupported receipt format. Expected .png or .svg.' },
        404
      );
    }

    const referenceCode = receiptFile.slice(0, -4).trim();
    if (!referenceCode) {
      return c.json({ ok: false, error: 'Receipt reference code is required.' }, 404);
    }

    const store = await resolveStore(c.env);
    const settlement = await store.getRemittanceSettlementByReference(referenceCode);
    if (!settlement || settlement.status === 'quoted') {
      return c.json({ ok: false, error: 'Receipt not found.' }, 404);
    }

    const [beneficiary, referral] = await Promise.all([
      settlement.beneficiaryId
        ? store.getBeneficiary(settlement.beneficiaryId)
        : Promise.resolve(null),
      store.getOrCreateReferralCode(settlement.workspaceId, settlement.customerId),
    ]);

    const receiptInput = buildSettlementReceiptImageInput({
      settlement,
      beneficiary,
      referralCode: referral.referralCode,
    });
    return renderReceiptImageArtifact(receiptInput, isPng ? 'png' : 'svg');
  });

  app.post('/v1/internal/notifications/settlement', async (c) => {
    const rawBody = await c.req.text();
    const verification = await verifyInternalHmacRequest(
      rawBody,
      readDepositHarnessSignature((name) => c.req.header(name)),
      c.env
    );
    if (!verification.ok) {
      return c.json({ ok: false, error: verification.reason }, 401);
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(rawBody);
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON body' }, 400);
    }

    const parsed = SettlementNotificationBodySchema.safeParse(rawJson);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }

    const store = await resolveStore(c.env);
    let settlement =
      (parsed.data.settlementId
        ? await store.getRemittanceSettlement(parsed.data.settlementId)
        : null) ??
      (parsed.data.referenceCode
        ? await store.getRemittanceSettlementByReference(parsed.data.referenceCode)
        : null);

    if (!settlement || settlement.status === 'quoted') {
      return c.json({ ok: false, error: 'Settlement not found' }, 404);
    }

    if (parsed.data.status && parsed.data.status !== settlement.status) {
      const updated = await store.updateRemittanceSettlement(settlement.settlementId, {
        status: parsed.data.status,
        updatedAt: nowFn().toISOString(),
      });
      if (updated) {
        settlement = updated;
      }
    }

    const result = await deliverSettlementReceiptNotification({
      store,
      settlement,
      adapterConfig: resolveAdapterConfig(c.env),
      ...(parsed.data.recipientWaId ? { recipientWaId: parsed.data.recipientWaId } : {}),
      ...(parsed.data.recipientName ? { recipientName: parsed.data.recipientName } : {}),
      ...(parsed.data.bankName ? { bankName: parsed.data.bankName } : {}),
      ...(parsed.data.locale ? { locale: parsed.data.locale } : {}),
      ...(parsed.data.etaMinutes !== undefined ? { etaMinutes: parsed.data.etaMinutes } : {}),
      receiptPublicBaseUrl: resolveAppBaseUrl(c.env),
      ...(parsed.data.rewardCents !== undefined
        ? { qualifyReferralRewardCents: parsed.data.rewardCents }
        : {}),
      ...(deps?.sendWhatsAppImageImpl ? { sendWhatsAppImageImpl: deps.sendWhatsAppImageImpl } : {}),
      ...(deps?.sendWhatsAppTemplateImpl
        ? { sendWhatsAppTemplateImpl: deps.sendWhatsAppTemplateImpl }
        : {}),
      ...(deps?.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    });

    return c.json({ ...result }, 200);
  });

  app.get(
    '/v1/audit',
    defineApiHandler({ query: AuditQuerySchema })(async (c, { query }) => {
      const store = await resolveStore(c.env);
      const workspaceId = query.workspaceId ?? c.req.header('x-workspace-id') ?? DEMO_WORKSPACE_ID;
      const events = await store.listAuditEvents(workspaceId, query.limit ?? 50);
      return c.json({ ok: true, workspaceId, events, count: events.length }, 200);
    })
  );

  async function verifyInternalHmacRequest(
    rawBody: string,
    signatureHeader: string | undefined,
    env: ApiWorkerEnv | undefined
  ) {
    const secret = resolveHmacSecret(env);
    return verifyHmacPayload(rawBody, signatureHeader, secret, {
      nowSeconds: Math.floor(nowFn().getTime() / 1000),
    });
  }

  async function processExternalDepositBatch(
    events: ReadonlyArray<ParsedExternalDeposit>,
    store: HarnessStore,
    env: ApiWorkerEnv | undefined
  ) {
    const adapterConfig = resolveAdapterConfig(env);
    const walletPortfolioProvider = resolveWalletPortfolioProvider(store, env);
    const outcomes = await Promise.all(
      events.map(async (event) => {
        const wallet = await store.getCustomerWalletByAddress(event.recipientAddress);
        if (!wallet) {
          return { kind: 'ignored' as const };
        }
        const result = await processInboundDepositNotification({
          store,
          wallet,
          network: event.network,
          asset: event.asset,
          amountMinor: event.amountMinor,
          amountDisplayCents: event.amountDisplayCents,
          currency: event.currency,
          txHash: event.txHash,
          logIndex: event.logIndex,
          senderAddress: event.senderAddress,
          source: event.source,
          locale: wallet.locale ?? 'es',
          adapterConfig,
          walletPortfolioProvider,
          sendWhatsAppReceiptImpl: deps?.sendWhatsAppReceiptImpl,
          fetchImpl: deps?.fetchImpl,
          now: nowFn,
        });
        return { kind: 'processed' as const, result };
      })
    );

    let processed = 0;
    let notified = 0;
    let duplicates = 0;
    let ignored = 0;
    let failed = 0;
    const results: ProcessInboundDepositNotificationResult[] = [];

    for (const outcome of outcomes) {
      if (outcome.kind === 'ignored' || outcome.result.ignored) {
        ignored += 1;
        continue;
      }
      processed += 1;
      results.push(outcome.result);
      if (outcome.result.notified) {
        notified += 1;
      } else if (outcome.result.duplicate) {
        duplicates += 1;
      } else {
        failed += 1;
      }
    }

    return { processed, notified, duplicates, ignored, failed, results };
  }

  async function verifyGoldskyOrHmacRequest(
    rawBody: string,
    getHeader: (name: string) => string | undefined,
    env: ApiWorkerEnv | undefined
  ): Promise<boolean> {
    const sigHeader = readDepositHarnessSignature(getHeader);
    const hmacCheck = sigHeader
      ? await verifyInternalHmacRequest(rawBody, sigHeader, env)
      : { ok: false as const, reason: 'missing_header' };

    const configuredSecret = readEnvValue(env, 'STELLAR_WEBHOOK_SECRET');
    const providedSecret =
      getHeader('x-webhook-secret') ??
      getHeader('x-goldsky-secret') ??
      getHeader('goldsky-webhook-secret');
    const secretValid = Boolean(
      configuredSecret &&
      providedSecret &&
      constantTimeEqualSecret(providedSecret.trim(), configuredSecret)
    );

    return hmacCheck.ok || secretValid;
  }

  app.post('/v1/webhooks/stellar-events', async (c) => {
    const rawBody = await c.req.text();
    const authorized = await verifyGoldskyOrHmacRequest(
      rawBody,
      (name) => c.req.header(name),
      c.env
    );
    if (!authorized) {
      return c.json({ ok: false, error: 'unauthorized' }, 401);
    }

    let payload: unknown;
    try {
      payload = rawBody ? JSON.parse(rawBody) : {};
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON body' }, 400);
    }

    const events = parseStellarPushWebhookPayload(payload);
    const store = await resolveStore(c.env);
    const summary = await processExternalDepositBatch(events, store, c.env);
    return c.json({ ok: true, ...summary }, 200);
  });

  app.post('/v1/webhooks/goldsky', async (c) => {
    const rawBody = await c.req.text();
    const authorized = await verifyGoldskyOrHmacRequest(
      rawBody,
      (name) => c.req.header(name),
      c.env
    );
    if (!authorized) {
      return c.json({ ok: false, error: 'unauthorized' }, 401);
    }

    let payload: unknown;
    try {
      payload = rawBody ? JSON.parse(rawBody) : {};
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON body' }, 400);
    }

    const events = parseGoldskyDepositWebhookPayload(payload);
    const store = await resolveStore(c.env);
    const summary = await processExternalDepositBatch(events, store, c.env);
    return c.json({ ok: true, ...summary }, 200);
  });

  app.post('/v1/webhooks/deposits', async (c) => {
    const rawBody = await c.req.text();
    const verification = await verifyInternalHmacRequest(
      rawBody,
      readDepositHarnessSignature((name) => c.req.header(name)),
      c.env
    );
    if (!verification.ok) {
      return c.json({ ok: false, error: verification.reason }, 401);
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(rawBody);
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON body' }, 400);
    }

    const parsed = CanonicalDepositWebhookBodySchema.safeParse(rawJson);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }

    const store = await resolveStore(c.env);
    const wallet =
      (parsed.data.customerId ? await store.getCustomerWallet(parsed.data.customerId) : null) ??
      (parsed.data.whatsappUserId
        ? await store.getCustomerWalletByWhatsApp(parsed.data.whatsappUserId)
        : null) ??
      (parsed.data.address ? await store.getCustomerWalletByAddress(parsed.data.address) : null);

    if (!wallet) {
      return c.json({ ok: false, error: 'Customer wallet not found' }, 404);
    }

    const assetMeta = resolveDepositAssetMeta(parsed.data.network, parsed.data.asset);
    const amountMinor =
      parsed.data.amountMinor ??
      (parsed.data.amountCents !== undefined
        ? centsToAmountMinor(parsed.data.amountCents, assetMeta.decimals)
        : '0');
    const amountDisplayCents =
      parsed.data.amountCents ?? minorToDisplayCents(amountMinor, assetMeta.decimals);

    const result = await processInboundDepositNotification({
      store,
      wallet,
      network: parsed.data.network,
      asset: assetMeta.asset,
      amountMinor,
      amountDisplayCents,
      currency: assetMeta.currency,
      txHash: parsed.data.txHash,
      logIndex: parsed.data.logIndex ?? 0,
      senderAddress: parsed.data.senderAddress ?? null,
      source: 'webhook',
      locale: parsed.data.locale,
      adapterConfig: resolveAdapterConfig(c.env),
      walletPortfolioProvider: resolveWalletPortfolioProvider(store, c.env),
      sendWhatsAppReceiptImpl: deps?.sendWhatsAppReceiptImpl,
      fetchImpl: deps?.fetchImpl,
      now: nowFn,
    });

    return c.json(
      {
        ok: true,
        deposit: result.deposit,
        duplicate: result.duplicate,
        notified: result.notified,
        ...(result.reason ? { reason: result.reason } : {}),
        ...(result.delivery ? { delivery: result.delivery } : {}),
      },
      200
    );
  });

  app.post('/v1/deposits/reconcile', async (c) => {
    const rawBody = await c.req.text();
    const verification = await verifyInternalHmacRequest(
      rawBody,
      readDepositHarnessSignature((name) => c.req.header(name)),
      c.env
    );
    if (!verification.ok) {
      return c.json({ ok: false, error: verification.reason }, 401);
    }

    let rawJson: unknown = {};
    if (rawBody.trim().length > 0) {
      try {
        rawJson = JSON.parse(rawBody);
      } catch {
        return c.json({ ok: false, error: 'Invalid JSON body' }, 400);
      }
    }

    const parsed = ReconcileDepositsBodySchema.safeParse(rawJson);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }

    const store = await resolveStore(c.env);
    const summary = await reconcileInboundDeposits({
      store,
      adapterConfig: resolveAdapterConfig(c.env),
      customerId: parsed.data.customerId,
      address: parsed.data.address,
      lookbackLedgers: parsed.data.lookbackLedgers,
      lookbackBlocks: parsed.data.lookbackBlocks,
      locale: parsed.data.locale,
      stellarRpcUrl: readEnvValue(c.env, 'STELLAR_SOROBAN_RPC_URL'),
      arcRpcUrl: readEnvValue(c.env, 'ARC_RPC_URL'),
      walletPortfolioProvider: resolveWalletPortfolioProvider(store, c.env),
      sendWhatsAppReceiptImpl: deps?.sendWhatsAppReceiptImpl,
      scanStellarDepositsImpl: deps?.scanStellarDepositsImpl,
      scanArcDepositsImpl: deps?.scanArcDepositsImpl,
      fetchImpl: deps?.fetchImpl,
      now: nowFn,
    });

    return c.json({ ok: true, ...summary }, 200);
  });

  app.get(
    '/v1/deposits',
    defineApiHandler({ query: ListDepositsQuerySchema })(async (c, { query }) => {
      const store = await resolveStore(c.env);
      let resolvedCustomerId = query.customerId;
      if (!resolvedCustomerId && query.whatsappUserId) {
        const wallet = await store.getCustomerWalletByWhatsApp(query.whatsappUserId);
        if (!wallet) {
          return c.json({ ok: false, error: 'Customer wallet not found' }, 404);
        }
        resolvedCustomerId = wallet.customerId;
      } else if (!resolvedCustomerId && query.address) {
        const wallet = await store.getCustomerWalletByAddress(query.address);
        if (!wallet) {
          return c.json({ ok: false, error: 'Customer wallet not found' }, 404);
        }
        resolvedCustomerId = wallet.customerId;
      }

      if (!resolvedCustomerId) {
        return c.json(
          {
            ok: false,
            error: 'At least one of customerId, whatsappUserId, or address is required',
          },
          400
        );
      }

      const deposits = await store.listInboundDeposits(resolvedCustomerId, query.limit ?? 50);
      return c.json(
        {
          ok: true,
          customerId: resolvedCustomerId,
          deposits,
          count: deposits.length,
        },
        200
      );
    })
  );

  app.post('/internal/codemode/search', async (c) => {
    const rawBody = await c.req.text();
    const verification = await verifyInternalHmacRequest(
      rawBody,
      c.req.header(HARNESS_SIGNATURE_HEADER),
      c.env
    );
    if (!verification.ok) {
      return c.json({ success: false, ok: false, error: verification.reason }, 401);
    }

    let rawJson: unknown;
    try {
      rawJson = rawBody ? JSON.parse(rawBody) : {};
    } catch {
      return c.json({ success: false, ok: false, error: 'Invalid JSON body' }, 400);
    }

    const parsed = CodeModeSearchBodySchema.safeParse(rawJson);
    if (!parsed.success) {
      return c.json({ success: false, ok: false, error: parsed.error.message }, 400);
    }

    const tools = searchCodeModeCatalog(parsed.data);
    const trace = c.get('trace');
    return c.json({ success: true, ok: true, data: { tools }, tools, traceId: trace.traceId }, 200);
  });

  app.post('/internal/codemode/execute', async (c) => {
    const rawBody = await c.req.text();
    const verification = await verifyInternalHmacRequest(
      rawBody,
      c.req.header(HARNESS_SIGNATURE_HEADER),
      c.env
    );
    if (!verification.ok) {
      return c.json({ success: false, ok: false, error: verification.reason }, 401);
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(rawBody);
    } catch {
      return c.json({ success: false, ok: false, error: 'Invalid JSON body' }, 400);
    }

    const parsed = CodeModeExecuteBodySchema.safeParse(rawJson);
    if (!parsed.success) {
      return c.json({ success: false, ok: false, error: parsed.error.message }, 400);
    }

    const store = await resolveStore(c.env);
    const workspaceId = c.req.header('x-workspace-id') ?? DEMO_WORKSPACE_ID;
    const actorId = c.req.header('x-actor-id') ?? DEMO_USER_ID;
    const rawScope = c.req.header('x-harness-scope');
    const scope: HarnessScope = rawScope === 'personal' ? 'personal' : 'workspace';
    const trace = c.get('trace');

    const dispatchCtx = buildCodeModeDispatchContext({
      env: c.env,
      store,
      workspaceId,
      actorId,
      scope,
      readOnly: parsed.data.readOnly,
    });

    try {
      const data = await dispatchCodeModeTool(dispatchCtx, parsed.data.tool, parsed.data.args);
      return c.json({ success: true, ok: true, data, traceId: trace.traceId }, 200);
    } catch (err) {
      if (err instanceof CodeModeDispatchError) {
        return c.json(
          {
            success: false,
            ok: false,
            error: {
              code: err.code,
              message: err.message,
              ...err.details,
            },
          },
          err.status
        );
      }
      throw err;
    }
  });

  app.post('/internal/codemode/execute-batch', async (c) => {
    const rawBody = await c.req.text();
    const verification = await verifyInternalHmacRequest(
      rawBody,
      c.req.header(HARNESS_SIGNATURE_HEADER),
      c.env
    );
    if (!verification.ok) {
      return c.json({ success: false, ok: false, error: verification.reason }, 401);
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(rawBody);
    } catch {
      return c.json({ success: false, ok: false, error: 'Invalid JSON body' }, 400);
    }

    const parsed = CodeModeBatchBodySchema.safeParse(rawJson);
    if (!parsed.success) {
      return c.json({ success: false, ok: false, error: parsed.error.message }, 400);
    }

    const store = await resolveStore(c.env);
    const workspaceId = c.req.header('x-workspace-id') ?? DEMO_WORKSPACE_ID;
    const actorId = c.req.header('x-actor-id') ?? DEMO_USER_ID;
    const rawScope = c.req.header('x-harness-scope');
    const scope: HarnessScope = rawScope === 'personal' ? 'personal' : 'workspace';
    const trace = c.get('trace');

    const dispatchCtx = buildCodeModeDispatchContext({
      env: c.env,
      store,
      workspaceId,
      actorId,
      scope,
      readOnly: parsed.data.readOnly,
    });

    const results = await Promise.all(
      parsed.data.calls.map(async (call) => {
        try {
          const data = await dispatchCodeModeTool(dispatchCtx, call.tool, call.args);
          return { tool: call.tool, ok: true, data };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const code = err instanceof CodeModeDispatchError ? err.code : 'TOOL_ERROR';
          const details = err instanceof CodeModeDispatchError ? err.details : undefined;
          return {
            tool: call.tool,
            ok: false,
            error: { code, message, ...details },
          };
        }
      })
    );

    return c.json(
      { success: true, ok: true, data: { results }, results, traceId: trace.traceId },
      200
    );
  });

  app.post('/internal/alerts/evaluate', async (c) => {
    const rawBody = await c.req.text();
    const verification = await verifyInternalHmacRequest(
      rawBody,
      readDepositHarnessSignature((name) => c.req.header(name)),
      c.env
    );
    if (!verification.ok) {
      return c.json({ ok: false, error: verification.reason }, 401);
    }

    const store = await resolveStore(c.env);
    const raven = resolveRavenRuntime(c.env);
    const result = await evaluateActiveFxRateAlerts({
      store,
      adapterConfig: resolveAdapterConfig(c.env),
      fxService: deps?.fxService ?? c.env?.FX,
      horizonUrl: raven.horizonUrl,
      allowLiveHorizon: readEnvValue(c.env, 'STELLAR_LIVE_RPC') === 'true',
      stellarNetwork: raven.stellarNetwork,
      sendWhatsAppReceiptImpl: deps?.sendWhatsAppReceiptImpl,
      fetchImpl: deps?.fetchImpl,
      now: nowFn,
    });

    return c.json(result, 200);
  });

  return app;
}

export type ApiAppType = ReturnType<typeof createApiApp>;
