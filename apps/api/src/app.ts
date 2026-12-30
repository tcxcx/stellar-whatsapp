import { cashProviders, cashAvailability } from './ramp/estimate';
import { moneyGramClientToml, rampConfig } from './ramp/provider';
import { UNCONFIRMED_RECEIPT } from './whatsapp-template';
import { receiveNoticeCommand } from './whatsapp-notices';
import { applyReceiptStatus, receiptCallback } from './whatsapp-receipts';
import { workerStore } from './worker-store';
import {
  LimitFailure,
  walletPolicy,
  resolveEffectiveWalletPolicy,
  limitView,
} from './approval/limits';
import { liveFxRates } from './fx/prices';
import { evaluateActiveFxRateAlerts, fxAlertConfig, fxRecipient, readRateEvent } from './fx/alerts';
export {
  evaluateActiveFxRateAlerts,
  type EvaluatedFxRateAlertOutcome,
  type EvaluateFxRateAlertsInput,
  type EvaluateFxRateAlertsResult,
} from './fx/alerts';
import { merchantSettings } from './wallet/webhooks';
import { merchantReportStatus } from './merchant/reports';
import { publicSite } from './public-site';
import { whatsappNumber } from '@stellar-whatsapp/i18n';
import type { Receipt } from '@stellar-whatsapp/nearby';
import {
  activeNetwork,
  canRelay,
  stellarNetwork as configuredStellarNetwork,
  stellarRpcOptions,
} from './chain-config';
import { publicOrigin } from './public-origin';
import { editContact, readPaymentContacts } from './wallet/contacts';
import { readSavings } from './savings';
import { walletSwapRuntime } from './wallet/swap';
import { walletNetwork } from './wallet/context';
import { respondToWallet } from './wallet/routes';
import { WalletFailure } from './wallet/operations';
import { MAX_RECEIPT_BYTES } from './wallet/receipt';
import { paidFor, walletOpened } from './wallet/split';
import { joinByMessage, tableGreeting, type TableChat } from './wallet/split-chat';
import { fundingAddress } from './approval/claim-expiry';
import { whatsAppMessages } from './message-approval';
import { d1WhatsAppReplay, d1WhatsAppUsage } from './whatsapp-replay';
import { overRequestLimit, requestLimits, type RequestLimiter } from './request-limits';
import { requiresServiceAccess, serviceRequestPayload, signServiceRequest } from './service-auth';
import {
  createMemoryHarnessStore,
  type CustomerWalletRecord,
  type D1DatabaseLike,
  type HarnessStore,
  type PendingApprovalRecord,
  hashSecretToken,
  normalizeOperationCurrency,
  deployedArcAddress,
} from '@stellar-whatsapp/db';
import {
  CANONICAL_TOOL_CATALOG,
  constantTimeEqualHex,
  extractOrCreateTraceContext,
  HARNESS_SIGNATURE_HEADER,
  type HarnessChannel,
  type HarnessScope,
  KNOWN_TOOLSETS,
  WALLET_SECTIONS,
  parseCodeModeBatch,
  parseCodeModeExecution,
  parseCodeModeSearch,
  searchCanonicalCatalog,
  type TraceContext,
  verifyHmacPayload,
} from '@stellar-whatsapp/harness';
import { normalizeSupportedLanguage } from '@stellar-whatsapp/i18n';
import {
  createRustMemoryClient,
  createRustPersonalWalletStore,
  createRustTurnMemoryBackend,
  createStellarRavenKnowledgeProvider,
  executeCanonicalTool,
  paymentContactChoices,
  recentTransferAmounts,
  isAiProviderNotConfiguredError,
  isProviderNotConfiguredError,
  ToolExecutionError,
  isToolExecutionError,
  type ModelConfig,
  type PersonalWalletMemoryStore,
  runAgentTurn,
  type RustMemoryClient,
  type StellarRavenKnowledgeProvider,
  type ToolExecutorCapabilities,
  type TurnMemoryBackend,
  type WalletInsightsFocus,
} from '@stellar-whatsapp/intelligence';
import { buildToolUiSpec } from './tool-ui';
import type { WalletAdapter } from '@stellar-whatsapp/wallet-core';
import {
  createStellarWalletAdapter,
  type StellarWalletAdapter,
} from '@stellar-whatsapp/wallet-stellar';
import {
  type AgentTurnRunner,
  walletDraftFailure,
  type ChannelAdapterConfig,
  ChannelOnboardingCore,
  createMemoryWebhookReplayStore,
  createWhatsAppBot,
  type MintedApprovalIntent,
  type OtpDeliveryPayload,
  type PasilloFlowIdsConfig,
  sendWhatsAppCloudReply,
  type sendWhatsAppImageMessage,
  type sendWhatsAppTemplateMessage,
  sendWhatsAppTextReceipt,
  whatsappAdapter,
  type WebhookReplayStore,
  WHATSAPP_REDELIVERY_SECONDS,
  type WhatsAppAudioConfig,
  type WhatsAppVisionConfig,
  type WorkersAiRunner,
} from '@stellar-whatsapp/whatsapp';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createFactory } from 'hono/factory';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { subscribeToChanges, WalletChanges, type WalletEventRooms } from './wallet-events';
import {
  getApprovalHealthPayload,
  mountApprovalRoutes,
  type WalletApprovalEnv,
} from './approval/routes';
import { finalityMessage } from './approval/finality';
import { STUCK_AFTER_MS, type WatchedPayment } from './approval/payment-checks';
import { reportFailedRequest, reportFailure } from './failures';
import { isStellarTransactionRow, readStellarReceipt } from './stellar-receipts';
import { parseLiveRpcFlag, resolveLiveCustomerBalances } from './balances';
import {
  type ConfirmedWalletTransfer,
  type WalletTransferRemoval,
  processGoldskyCashflowWebhookBatch,
  processStellarSacCashflowWebhookBatch,
  readCustomerWalletInsights,
  recordProtocolCashflowEvent,
} from './cashflow';
import {
  filterActiveDepositNotifications,
  constantTimeEqualSecret,
  type ParsedExternalDeposit,
  processInboundDepositNotification,
  type ProcessInboundDepositNotificationResult,
  isNotifiableDeposit,
} from './deposits';
import { type DiditKycClient } from './didit';
import { type FxWorkerEnv, mountFxRoutes } from './fx/routes';
import { MOTORA_FX_SIGNATURE_HEADER, signMotoraFxRequest } from './fx/stablefx';
import { getMcpHealthPayload, type McpRouteEnv, mountMcpRoutes } from './mcp/routes';
import { issueMcpGrant, mcpAccess, verifyMcpGrant } from './mcp/grants';
import type { WorkerLoaderBinding } from './mcp/sandbox';
import type { McpProviderConfig } from './mcp/server';
import {
  getMerchantHealthPayload,
  type MerchantWorkerEnv,
  mountMerchantRoutes,
} from './merchant/routes';
import {
  createPasilloChannelHooks,
  createPasilloWalletPortfolioProvider,
  createUrlServiceFetcher,
} from './pasillo-wiring';
import { extractLiveFxRate } from './ramp/domain';
import { getRampHealthPayload, mountRampRoutes, type RampWorkerEnv } from './ramp/routes';
import {
  confirmedReceipt,
  configuredReferralReward,
  receiptLinks,
  deliverSettlementReceiptNotification,
  renderSavedReceipt,
} from './receipts';
import {
  applyTreasuryApprovalDecision,
  createTreasuryCapabilities,
  getTreasuryHealthPayload,
  mountTreasuryRoutes,
  type TreasurySourceSubmitter,
  type TreasuryWorkerEnv,
} from './treasury';
import {
  authenticateWalletSessionCookie,
  generateRandomTokenHex,
  handleWalletSession,
  receiveLogout,
  walletLoginIssuer,
  walletSessionConfig,
} from './wallet-session';
import { handleWalletAvatar, type AvatarImages } from './wallet/avatar';

import { isUiSpec } from '@stellar-whatsapp/ui/json-render';
import { handleDesk, existingPasskeyLink, requiresWalletPasskey } from './desk';

export const DEFAULT_APPROVAL_INTENT_TTL_SECONDS = 300;
const BUFI_HARNESS_SIGNATURE_HEADER = 'x-bufi-harness-signature';
function signedIdentity(...values: (string | undefined)[]) {
  const identities = new Set(values.map((v) => v?.trim()).filter((v): v is string => Boolean(v)));
  if (!identities.size)
    throw new HTTPException(400, {
      res: Response.json({ ok: false, code: 'IDENTITY_REQUIRED' }, { status: 400 }),
    });
  if (identities.size !== 1)
    throw new HTTPException(403, {
      res: Response.json({ ok: false, code: 'IDENTITY_CONFLICT' }, { status: 403 }),
    });
  return [...identities][0]!;
}
const HTML_CEREMONY_CSP =
  "default-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const API_DEFAULT_CSP = "frame-ancestors 'none'";
const NOINDEX_ROBOTS_HEADER = 'noindex, nofollow, nosnippet, noimageindex';
const PUBLIC_LEGAL_PATHS = new Set(['/privacy', '/terms', '/data-deletion']);

export interface CodeModeProviderConfig extends McpProviderConfig {
  readonly diditApiKey?: string;
  readonly diditWorkflowId?: string;
  readonly diditCallbackUrl?: string;
}

export interface ServiceBindingFetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

const walletChanges = Symbol('wallet changes');
const internalRequest = Symbol('local dispatch');

export interface ApiWorkerEnv
  extends
    FxWorkerEnv,
    Omit<RampWorkerEnv, 'FX'>,
    Omit<WalletApprovalEnv, 'FX' | 'RAMP'>,
    McpRouteEnv,
    MerchantWorkerEnv,
    TreasuryWorkerEnv {
  readonly DB?: D1DatabaseLike;
  readonly WALLET_EVENTS?: WalletEventRooms;
  readonly IMAGES?: AvatarImages;
  readonly REQUEST_LIMITS?: RequestLimiter;
  readonly [walletChanges]?: WalletChanges;
  readonly [internalRequest]?: Request;
  readonly AI?: WorkersAiRunner;
  readonly ASSETS?: { fetch(input: Request): Promise<Response> };
  readonly MEMORY?: ServiceBindingFetcher;
  readonly CODE_LOADER?: WorkerLoaderBinding;
  readonly ENVIRONMENT?: string;
  readonly MEMORY_API_KEY?: string;
  readonly MEMORY_HMAC_SECRET?: string;
  readonly MEMORY_BRAIN_URL?: string;
  readonly APPROVAL_ORIGIN?: string;
  readonly APPROVAL_RP_ID?: string;
  readonly APPROVAL_BASE_URL?: string;
  readonly APPROVAL_PUBLIC_URL?: string;
  readonly FX_BASE_URL?: string;
  readonly FX_RATES_PAIRS?: string;
  readonly WHATSAPP_RECEIPT_TEMPLATE?: string;
  readonly WHATSAPP_FX_ALERT_TEMPLATE?: string;
  readonly WHATSAPP_FX_ALERT_LANGUAGE?: string;
  readonly RAMP_BASE_URL?: string;
  readonly AUTH_SESSION_SECRET?: string;
  readonly HARNESS_HMAC_SECRET?: string;
  readonly NEXT_PUBLIC_APP_URL?: string;
  readonly PASILLO_WALLET_ORIGIN?: string;
  readonly PASILLO_WHATSAPP_NUMBER?: string;
  readonly WHATSAPP_APP_SECRET?: string;
  readonly WHATSAPP_VERIFY_TOKEN?: string;
  readonly WHATSAPP_ACCESS_TOKEN?: string;
  readonly WHATSAPP_PHONE_NUMBER_ID?: string;
  readonly WHATSAPP_FLOW_WALLET_SEND_ID?: string;
  readonly WHATSAPP_FLOW_FX_ID?: string;
  readonly WHATSAPP_FLOW_MODE?: string;
  readonly STELLAR_LIVE_RPC?: string;
  readonly STELLAR_NETWORK?: string;
  readonly STELLAR_SOROBAN_RPC_URL?: string;
  readonly STELLAR_HORIZON_URL?: string;
  readonly STELLAR_SPONSOR_SECRET?: string;
  readonly STELLAR_RAVEN_OAUTH_TOKEN?: string;
  readonly STELLAR_RAVEN_MCP_URL?: string;
  readonly STELLAR_DEFAULT_TREASURY_ADDRESS?: string;
  readonly CHANNELS_API_KEY?: string;
  readonly OZ_CHANNELS_API_KEY?: string;
  readonly OZ_CHANNELS_BASE_URL?: string;
  readonly OZ_CHANNELS_PLUGIN_ID?: string;
  readonly ARC_RPC_URL?: string;
  readonly ARC_FX_PAIRS_URL?: string;
  readonly ARC_DEX_API_URL?: string;
  readonly ARC_DEX_API_KEY?: string;
  readonly ARC_SPONSOR_PRIVATE_KEY?: string;
  readonly STABLEFX_ENVIRONMENT?: string;
  readonly STABLEFX_CHAIN_ID?: string;
  readonly STABLEFX_BASE_URL?: string;
  readonly STABLEFX_API_KEY?: string;
  readonly STABLEFX_HMAC_SECRET?: string;
  readonly STABLEFX_INSTITUTIONAL_KYB_APPROVED?: string;
  readonly STABLEFX_ALLOW_PRINCIPAL_FLOW?: string;
  readonly STABLEFX_PRINCIPAL_ADDRESS?: string;
  readonly CCTP_LIVE?: string;
  readonly IRIS_API_BASE_URL?: string;
  readonly LIFI_API_URL?: string;
  readonly LIFI_API_KEY?: string;
  readonly LIFI_ENABLED?: string;
  readonly POSTHOG_HOST?: string;
  readonly POSTHOG_PROJECT_TOKEN?: string;
  readonly POSTHOG_API_KEY?: string;
  readonly PASILLO_PASSKEY_ONBOARDING?: string;
  readonly GOLDSKY_EDGE_API_KEY?: string;
  readonly STELLAR_WEBHOOK_SECRET?: string;
  readonly STELLAR_RECEIPT_ACCOUNTS?: string;
  readonly TRANSACTION_RECEIPT_SECRET?: string;
  readonly GOLDSKY_WEBHOOK_SECRET?: string;
  readonly APPROVAL_CONTINUATION_SECRET?: string;
  readonly STELLAR_CLAIM_ESCROW_SECRET?: string;
  readonly STELLAR_CLAIM_ESCROW_ADDRESS?: string;
  readonly ARC_SUBMITTER_URL?: string;
  readonly ARC_SUBMITTER_TOKEN?: string;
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
  readonly DIDIT_WEBHOOK_SECRET?: string;
  readonly DIDIT_TX_MONITORING?: string;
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
  readonly approvalRpId?: string;
  readonly fxBridgeAdapter?: NonNullable<Parameters<typeof mountFxRoutes>[1]>['bridgeAdapter'];
  readonly fxService?: ServiceBindingFetcher;
  readonly rampService?: ServiceBindingFetcher;
  readonly providers?: CodeModeProviderConfig;
  readonly diditClient?: DiditKycClient;
  readonly ravenProvider?: StellarRavenKnowledgeProvider | null;
  readonly stellarAdapter?: StellarWalletAdapter;
  readonly evmAdapter?: WalletAdapter;
  readonly liveRpc?: boolean;
  readonly dispatchOutboundWhatsApp?: boolean;
  readonly sendWhatsAppReplyImpl?: typeof sendWhatsAppCloudReply;
  readonly sendWhatsAppReceiptImpl?: typeof sendWhatsAppTextReceipt;
  readonly sendWhatsAppImageImpl?: typeof sendWhatsAppImageMessage;
  readonly sendWhatsAppTemplateImpl?: typeof sendWhatsAppTemplateMessage;
  readonly submitTreasurySourceImpl?: TreasurySourceSubmitter;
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
  currency: z.string().transform(normalizeOperationCurrency).pipe(z.string()).optional(),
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

const turnToolMetadata = z.object({
  toolName: z.string(),
  ok: z.boolean(),
  durationMs: z.number(),
  output: z.unknown().optional(),
});

const ChatBodySchema = z
  .object({
    message: z.string().min(1).max(16_000).optional(),
    userText: z.string().min(1).max(16_000).optional(),
    locale: z.string().trim().min(1).max(32).optional(),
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

const McpTokenId = z
  .string()
  .trim()
  .regex(/^[\w.-]{1,120}$/);
const RevokeMcpTokenBodySchema = z.strictObject({ jti: McpTokenId });
const IssueMcpTokenBodySchema = z
  .object({
    sub: z.string().trim().min(1).max(160).optional(),
    actorId: z.string().trim().min(1).max(160).optional(),
    userId: z.string().trim().min(1).max(160).optional(),
    workspaceId: z.string().trim().min(1).max(160).optional(),
    scope: HarnessScopeEnum.optional(),
    readOnly: z.boolean().default(true),
    toolsets: z.array(z.enum(KNOWN_TOOLSETS)).min(1).max(KNOWN_TOOLSETS.length).optional(),
    ttlSeconds: z.number().int().min(60).max(86_400).optional(),
    jti: McpTokenId.optional(),
  })
  .strict();

const SettlementNotificationBodySchema = z
  .strictObject({
    settlementId: z.string().trim().min(1).max(160).optional(),
    referenceCode: z.string().trim().min(1).max(160).optional(),
  })
  .refine((data) => Boolean(data.settlementId) !== Boolean(data.referenceCode), {
    message: 'Choose one settlement ID or reference.',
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

const ListDepositsQuerySchema = z.object({
  customerId: z.string().min(1).max(160).optional(),
  whatsappUserId: z.string().min(1).max(160).optional(),
  address: z.string().min(1).max(160).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

type StringEnvKey =
  | 'APPROVAL_ORIGIN'
  | 'APPROVAL_RP_ID'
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
  | 'WHATSAPP_FLOW_WALLET_SEND_ID'
  | 'WHATSAPP_FLOW_FX_ID'
  | 'WHATSAPP_FLOW_MODE'
  | 'STELLAR_LIVE_RPC'
  | 'STELLAR_NETWORK'
  | 'STELLAR_SOROBAN_RPC_URL'
  | 'STELLAR_HORIZON_URL'
  | 'STELLAR_RAVEN_OAUTH_TOKEN'
  | 'STELLAR_RAVEN_MCP_URL'
  | 'STELLAR_DEFAULT_TREASURY_ADDRESS'
  | 'STABLEFX_HMAC_SECRET'
  | 'ARC_RPC_URL'
  | 'PASILLO_PASSKEY_ONBOARDING'
  | 'GOLDSKY_EDGE_API_KEY'
  | 'STELLAR_WEBHOOK_SECRET'
  | 'GOLDSKY_WEBHOOK_SECRET'
  | 'STELLAR_CLAIM_ESCROW_ADDRESS'
  | 'STELLAR_CLAIM_ESCROW_SECRET'
  | 'ARC_SUBMITTER_URL'
  | 'ARC_SUBMITTER_TOKEN'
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

function isHtmlCeremonyPath(pathname: string): boolean {
  return (
    PUBLIC_LEGAL_PATHS.has(pathname) ||
    pathname === '/onboard' ||
    pathname.startsWith('/onboard/') ||
    pathname.startsWith('/message/') ||
    pathname === '/approve' ||
    pathname.startsWith('/approve/') ||
    pathname === '/claim' ||
    pathname.startsWith('/claim/') ||
    pathname === '/pay' ||
    pathname.startsWith('/pay/m/') ||
    pathname.startsWith('/pay/')
  );
}

function readEnvValue(env: ApiWorkerEnv | undefined, key: StringEnvKey): string | undefined {
  const value = env?.[key];
  return typeof value === 'string' ? value.trim() || undefined : undefined;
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

interface ApiAppEnv {
  readonly Bindings: ApiWorkerEnv;
  readonly Variables: ApiAppVariables;
}

const apiFactory = createFactory<ApiAppEnv>();
const defineApiHandler = apiFactory.defineHandler;

export function createApiApp(deps?: CreateApiAppDeps) {
  const app = new Hono<ApiAppEnv>();
  const nowFn = deps?.now ?? (() => new Date());
  const localReplayStore = deps
    ? (deps.replayStore ?? createMemoryWebhookReplayStore())
    : undefined;

  const stellarAdapterCache = new Map<string, StellarWalletAdapter>();
  let defaultMemoryStorePromise: Promise<HarnessStore> | null = null;

  function createInProcessFetcher(env: ApiWorkerEnv | undefined): ServiceBindingFetcher {
    return {
      fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
        const req = input instanceof Request ? input : new Request(input, init);
        return Promise.resolve(app.fetch(req, { ...env, [internalRequest]: req }));
      },
    };
  }

  async function resolveStore(env: ApiWorkerEnv | undefined): Promise<HarnessStore> {
    const store = await baseStore(env);
    return env?.[walletChanges]?.observe(store) ?? store;
  }

  async function baseStore(env: ApiWorkerEnv | undefined): Promise<HarnessStore> {
    if (deps?.store) return deps.store;

    if (env?.DB || env?.ENVIRONMENT === 'production') return workerStore(env?.DB);

    if (!deps) throw new HTTPException(503, { message: 'Storage unavailable' });
    defaultMemoryStorePromise ??= Promise.resolve(createMemoryHarnessStore());
    return defaultMemoryStorePromise;
  }

  function resolveHmacSecret(env: ApiWorkerEnv | undefined): string | undefined {
    return deps?.hmacSecret ?? readEnvValue(env, 'HARNESS_HMAC_SECRET');
  }

  function bearerSigningKey(env: ApiWorkerEnv | undefined): string | undefined {
    return deps?.authSessionSecret?.trim() || readEnvValue(env, 'AUTH_SESSION_SECRET');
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
    return (
      publicOrigin(
        deps?.appBaseUrl ??
          env?.NEXT_PUBLIC_APP_URL ??
          env?.PASILLO_WALLET_ORIGIN ??
          deps?.approvalPublicUrl ??
          env?.APPROVAL_PUBLIC_URL ??
          env?.APPROVAL_ORIGIN,
        env?.ENVIRONMENT === 'production'
      ) ?? ''
    );
  }

  function resolveLiveRpc(env: ApiWorkerEnv | undefined): boolean | undefined {
    if (deps?.liveRpc !== undefined) return deps.liveRpc;
    return parseLiveRpcFlag(readEnvValue(env, 'STELLAR_LIVE_RPC'));
  }

  function resolveAdapterConfig(env: ApiWorkerEnv | undefined): ChannelAdapterConfig {
    const base = deps?.adapterConfig ?? {
      whatsappAppSecret: readEnvValue(env, 'WHATSAPP_APP_SECRET'),
      whatsappVerifyToken: readEnvValue(env, 'WHATSAPP_VERIFY_TOKEN'),
      whatsappAccessToken: readEnvValue(env, 'WHATSAPP_ACCESS_TOKEN'),
      whatsappPhoneNumberId: readEnvValue(env, 'WHATSAPP_PHONE_NUMBER_ID'),
    };
    return {
      ...base,
      replayToleranceSeconds: base.replayToleranceSeconds ?? WHATSAPP_REDELIVERY_SECONDS,
      nowSeconds: base.nowSeconds ?? Math.floor(nowFn().getTime() / 1000),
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
    const walletSend = readEnvValue(env, 'WHATSAPP_FLOW_WALLET_SEND_ID');
    const fxConvert = readEnvValue(env, 'WHATSAPP_FLOW_FX_ID');
    if (!walletSend && !fxConvert) {
      return undefined;
    }
    const rawMode = readEnvValue(env, 'WHATSAPP_FLOW_MODE')?.toLowerCase();
    const mode: 'draft' | 'published' | undefined =
      rawMode === 'draft' ? 'draft' : rawMode === 'published' ? 'published' : undefined;
    return {
      ...(walletSend ? { walletSend } : {}),
      ...(fxConvert ? { fxConvert } : {}),
      ...(mode ? { mode } : {}),
    };
  }

  function privateService(baseUrl: string, env?: ApiWorkerEnv): ServiceBindingFetcher {
    const transport = createUrlServiceFetcher(baseUrl, deps?.fetchImpl);
    return {
      async fetch(input, init) {
        const secret = resolveHmacSecret(env);
        if (!secret)
          return Response.json({ ok: false, code: 'HMAC_NOT_CONFIGURED' }, { status: 503 });
        return transport.fetch(await signServiceRequest(new Request(input, init), secret, nowFn()));
      },
    };
  }

  function resolveApprovalService(env: ApiWorkerEnv | undefined): ServiceBindingFetcher {
    if (deps?.approvalService) return deps.approvalService;
    const baseUrl = env?.APPROVAL_BASE_URL?.trim();
    if (baseUrl) {
      return privateService(baseUrl, env);
    }
    return createInProcessFetcher(env);
  }

  function resolveFxService(env: ApiWorkerEnv | undefined): ServiceBindingFetcher {
    if (deps?.fxService) return deps.fxService;
    const baseUrl = env?.FX_BASE_URL?.trim();
    if (baseUrl) {
      return createUrlServiceFetcher(baseUrl, deps?.fetchImpl);
    }
    return createInProcessFetcher(env);
  }

  function resolveRampService(env: ApiWorkerEnv | undefined): ServiceBindingFetcher {
    if (deps?.rampService) return deps.rampService;
    const baseUrl = env?.RAMP_BASE_URL?.trim();
    if (baseUrl) {
      return privateService(baseUrl, env);
    }
    return createInProcessFetcher(env);
  }

  function resolveApprovalPublicUrl(env: ApiWorkerEnv | undefined): string | undefined {
    return publicOrigin(
      deps?.approvalPublicUrl ??
        env?.APPROVAL_PUBLIC_URL ??
        env?.APPROVAL_ORIGIN ??
        resolveAppBaseUrl(env),
      env?.ENVIRONMENT === 'production'
    );
  }

  function resolveCodeModeProviders(env: ApiWorkerEnv | undefined): CodeModeProviderConfig {
    if (deps?.providers) return deps.providers;
    const liveRpc = resolveLiveRpc(env);
    return {
      diditApiKey: readEnvValue(env, 'DIDIT_API_KEY'),
      diditWorkflowId: readEnvValue(env, 'DIDIT_WORKFLOW_ID'),
      diditCallbackUrl: readEnvValue(env, 'DIDIT_CALLBACK_URL'),
      approvalPublicUrl: resolveApprovalPublicUrl(env),
      publicAppUrl: resolveAppBaseUrl(env),
      arcRpcUrl: liveRpc === false ? undefined : readEnvValue(env, 'ARC_RPC_URL'),
      goldskyEdgeApiKey: liveRpc === false ? undefined : readEnvValue(env, 'GOLDSKY_EDGE_API_KEY'),
      ...(liveRpc !== undefined ? { liveRpc } : {}),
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

  function resolveStellarAdapter(env: ApiWorkerEnv | undefined): StellarWalletAdapter {
    if (deps?.stellarAdapter) return deps.stellarAdapter;
    const network = configuredStellarNetwork(env);
    const rpc = stellarRpcOptions(network, readEnvValue(env, 'STELLAR_SOROBAN_RPC_URL'));
    const cacheKey = JSON.stringify([network, rpc]);
    const cached = stellarAdapterCache.get(cacheKey);
    if (cached) return cached;
    const adapter = createStellarWalletAdapter({
      ...rpc,
      ...(deps?.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      now: nowFn,
    });
    stellarAdapterCache.set(cacheKey, adapter);
    return adapter;
  }

  function resolveRavenRuntime(env: ApiWorkerEnv | undefined) {
    const liveRpc = resolveLiveRpc(env);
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
    const sorobanRpcUrl =
      liveRpc === false ? undefined : readEnvValue(env, 'STELLAR_SOROBAN_RPC_URL');
    const horizonUrl = liveRpc === false ? undefined : readEnvValue(env, 'STELLAR_HORIZON_URL');
    const stellarNetwork = configuredStellarNetwork(env);
    return { liveRpc, ravenToken, ravenProvider, sorobanRpcUrl, horizonUrl, stellarNetwork };
  }

  async function requestFxJson(
    path: string,
    body: Record<string, unknown> | undefined,
    env: ApiWorkerEnv | undefined
  ): Promise<Response> {
    const method = body === undefined ? 'GET' : 'POST';
    const rawBody = body === undefined ? '' : JSON.stringify(body);
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json',
    };
    const hmacSecret = env?.STABLEFX_HMAC_SECRET?.trim();
    if (hmacSecret) {
      headers[MOTORA_FX_SIGNATURE_HEADER] = await signMotoraFxRequest({
        secret: hmacSecret,
        method,
        path,
        body: rawBody,
        timestampSeconds: Math.floor(nowFn().getTime() / 1000),
      });
    }
    return resolveFxService(env).fetch(
      new Request(`https://fx.internal${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : rawBody,
      })
    );
  }

  function canSubmitStellar(env: ApiWorkerEnv | undefined, network: string) {
    return Boolean(deps?.stellarAdapter) || canRelay(env, network);
  }

  function swaps(
    store: HarnessStore,
    env: ApiWorkerEnv | undefined,
    wallet: Parameters<typeof walletSwapRuntime>[0]['wallet'],
    db = env?.DB
  ) {
    return walletSwapRuntime({
      store,
      db,
      wallet,
      env,
      now: nowFn,
      fetchImpl: deps?.fetchImpl,
      requestFxJson,
      stellarAdapter: resolveLiveRpc(env) === false ? null : resolveStellarAdapter(env),
      evmAdapter: deps?.evmAdapter,
      canSubmit: canSubmitStellar(env, wallet.stellarNetwork),
    });
  }

  function messagesFor(store: HarnessStore, env: ApiWorkerEnv | undefined) {
    return whatsAppMessages({
      store,
      now: nowFn,
      origin: resolveApprovalPublicUrl(env),
      config: resolveAdapterConfig(env),
      callbackSecret: env?.APPROVAL_CONTINUATION_SECRET?.trim() || resolveMcpTokenSecret(env),
      send: resolveSendWhatsAppReply(),
    });
  }

  function buildUnifiedToolCapabilities(params: {
    readonly approvalCards?: Map<string, MintedApprovalIntent>;
    readonly env: ApiWorkerEnv | undefined;
    readonly store: HarnessStore;
    readonly workspaceId: string;
    readonly actorId: string;
    readonly scope: HarnessScope;
    readonly channel: string;
  }): ToolExecutorCapabilities {
    const { env, store, workspaceId, actorId, channel } = params;
    const providers = resolveCodeModeProviders(env);
    const liveRpc = providers.liveRpc ?? resolveLiveRpc(env);
    const raven = resolveRavenRuntime(env);
    const approvalPublicUrl = providers.approvalPublicUrl ?? resolveApprovalPublicUrl(env);
    const diditApiKey = providers.diditApiKey?.trim();
    const diditWorkflowId = providers.diditWorkflowId?.trim();

    const resolveBalances: NonNullable<ToolExecutorCapabilities['resolveBalances']> = async ({
      store: activeStore,
      workspaceId: wsId,
      actorId: reqActorId,
      customerId,
      scope: reqScope,
      network,
    }) =>
      resolveLiveCustomerBalances({
        store: activeStore,
        workspaceId: wsId,
        actorId: reqActorId,
        customerId,
        scope: reqScope,
        stellarNetwork: network ?? raven.stellarNetwork,
        sorobanRpcUrl: raven.sorobanRpcUrl,
        savingsVaults: env?.STELLAR_SAVINGS_VAULTS ?? '',
        horizonUrl: raven.horizonUrl,
        arcRpcUrl: liveRpc === false ? undefined : providers.arcRpcUrl,
        goldskyEdgeApiKey: liveRpc === false ? undefined : providers.goldskyEdgeApiKey,
        liveRpc,
        stellarAdapter: deps?.stellarAdapter,
        fetchImpl: deps?.fetchImpl,
        now: nowFn,
      });

    const hasLiveFxProvider = Boolean(
      deps?.fxService ||
      readEnvValue(env, 'FX_BASE_URL') ||
      env?.STABLEFX_API_KEY?.trim() ||
      env?.ARC_DEX_API_URL?.trim() ||
      env?.LIFI_API_KEY?.trim() ||
      env?.LIFI_ENABLED === 'true' ||
      liveRpc !== false
    );

    const fetchLiveFxRate = hasLiveFxProvider
      ? liveFxRates(
          raven.stellarNetwork,
          (body) => requestFxJson('/v1/fx/quote', body, env),
          nowFn,
          env?.STABLEFX_CHAIN_ID
        )
      : undefined;

    const createApprovalElicitation: NonNullable<
      ToolExecutorCapabilities['createApprovalElicitation']
    > = async ({ approval, locale }) => {
      if (approval.workspaceId !== workspaceId || approval.createdByUserId !== actorId) {
        throw new ToolExecutionError(
          'This approval belongs to a different account.',
          403,
          'OWNER_MISMATCH'
        );
      }
      const { hooks } = resolvePasilloRuntime(store, env);
      const wallet = await store.getCustomerWallet(actorId);
      if (!wallet || wallet.workspaceId !== workspaceId || !wallet.whatsappUserId)
        throw new ToolExecutionError(
          'Connect your wallet to authorize this request.',
          409,
          'WALLET_NOT_LINKED'
        );
      const card = await hooks
        ?.mintPasskeyApprovalCard?.({
          approval,
          userId: actorId,
          customerId: actorId,
          channel: 'whatsapp',
          threadId: wallet.whatsappUserId,
          locale,
        })
        .catch((err: unknown) => {
          if (err instanceof LimitFailure)
            throw new ToolExecutionError(err.message, err.status, err.code);
          if (isToolExecutionError(err) && err.code === 'INSUFFICIENT_BALANCE') throw err;
          if (isProviderNotConfiguredError(err) && err.provider === 'WALLET_BALANCES')
            throw new ToolExecutionError(
              'Your main account balance is unavailable. Try again later.',
              503,
              'PROVIDER_NOT_CONFIGURED'
            );
          if (err instanceof Error && err.message === 'DELEGATION_UNAVAILABLE') {
            throw new ToolExecutionError(
              'This draft is outside the selected permission. Review its limits or recipients.',
              409,
              'DELEGATION_UNAVAILABLE'
            );
          }
          return null;
        });
      if (!card) {
        throw new ToolExecutionError(
          'The authorization could not be prepared. No funds moved.',
          503,
          'APPROVAL_UNAVAILABLE'
        );
      }
      params.approvalCards?.set(approval.id, card);
      return {
        mode: 'url',
        url: card.approvalUrl,
        ceremony: 'webauthn_passkey',
        expiresAt: card.expiresAt,
        intentId: card.intentId,
      };
    };

    const startKycSession: ToolExecutorCapabilities['startKycSession'] =
      deps?.diditClient || (diditApiKey && diditWorkflowId && env?.DIDIT_WEBHOOK_SECRET?.trim())
        ? async ({ customerId, countryCode, callbackUrl }) => {
            if (
              customerId !== actorId ||
              (callbackUrl && callbackUrl !== providers.diditCallbackUrl)
            ) {
              throw new ToolExecutionError(
                'The verification request does not match your account.',
                403,
                'VERIFICATION_NOT_ALLOWED'
              );
            }
            const session = await ramp.startKycSession(
              { customerId, countryCode },
              {
                ...env,
                APPROVAL_CONTINUATION_SECRET:
                  env?.APPROVAL_CONTINUATION_SECRET?.trim() || resolveMcpTokenSecret(env),
                DIDIT_API_KEY: diditApiKey,
                DIDIT_WORKFLOW_ID: diditWorkflowId,
                DIDIT_CALLBACK_URL: providers.diditCallbackUrl,
              }
            );
            return {
              sessionId: session.sessionId,
              verificationUrl: session.verificationUrl,
              status: session.status,
              elicitation: {
                mode: 'url',
                url: session.verificationUrl,
                ceremony: 'didit_kyc',
                sessionId: session.sessionId,
              },
            };
          }
        : undefined;

    const treasuryCapabilities = createTreasuryCapabilities({
      store,
      env,
      approvalPublicUrl,
      channel,
      submitTreasurySourceImpl: deps?.submitTreasurySourceImpl,
      fetchImpl: deps?.fetchImpl,
      now: nowFn,
    });

    const walletOrigin = params.scope === 'personal' ? walletSessionConfig(env)?.origin : undefined;
    const cashConfig = rampConfig(env);
    const eligibleCash: NonNullable<ToolExecutorCapabilities['cashProviders']> = (wallet) => {
      if (
        !env ||
        !walletOrigin ||
        wallet.workspaceId !== workspaceId ||
        wallet.customerId !== actorId ||
        !wallet.stellarDeployed ||
        wallet.stellarNetwork !== cashConfig.network ||
        !(env.APPROVAL_CONTINUATION_SECRET?.trim() || resolveMcpTokenSecret(env))
      )
        return [];
      const canWithdraw =
        liveRpc !== false &&
        canSubmitStellar(env, wallet.stellarNetwork) &&
        !!resolvePasilloRuntime(store, env).hooks?.mintPasskeyApprovalCard;
      const canLogin =
        liveRpc !== false &&
        wallet.stellarAddress.startsWith('C') &&
        (approvalPublicUrl ?? walletOrigin) === walletOrigin &&
        env.RAMP_CALLBACK_ORIGIN === walletOrigin &&
        approvalRoutes.passkeyMatchesSite(wallet, walletOrigin, env);
      return cashProviders(env, canWithdraw, canLogin);
    };
    return {
      cashProviders: eligibleCash,
      cashAvailability: (wallet) =>
        cashAvailability(eligibleCash(wallet), env ?? {}, deps?.fetchImpl),
      ...(cashConfig.requiresPasskey
        ? {
            contractLoginUrl: (wallet, kind) => {
              if (
                !walletOrigin ||
                !eligibleCash(wallet).some((p) => p.id === 'moneygram' && p.modes.includes(kind))
              )
                return null;
              return new URL('/wallet/?view=cash', walletOrigin).href;
            },
          }
        : {}),
      ...(channel === 'web' ? { walletOrigin: walletSessionConfig(env)?.origin } : {}),
      ...(walletOrigin
        ? { walletOrigin, cashPickupUrl: new URL('/wallet/?view=cash', walletOrigin).href }
        : {}),
      resolveBalances,
      fetchLiveFxRate,
      createApprovalElicitation,
      stageWhatsAppMessage: messagesFor(store, env).stage({
        workspaceId,
        actorId,
        channel,
        approvalCards: params.approvalCards,
      }),
      paymentContacts: async (wallet) => {
        if (!env?.DB || wallet.customerId !== actorId || wallet.workspaceId !== workspaceId)
          return [];
        return readPaymentContacts({ db: env.DB, wallet });
      },
      savePaymentContact: async (wallet, contact) => {
        if (!env?.DB || wallet.customerId !== actorId || wallet.workspaceId !== workspaceId)
          throw new ToolExecutionError('Contacts are unavailable.', 503, 'CONTACTS_UNAVAILABLE');
        await editContact(
          {
            db: env.DB,
            wallet,
            now: nowFn(),
            changed: (id = actorId) => env[walletChanges]?.customer(id),
          },
          { kind: 'save_contact', ...contact }
        );
      },
      walletSettings: async (wallet) => {
        const policy = await resolveEffectiveWalletPolicy({
          store,
          customerId: wallet.customerId,
          wallet,
          basePolicy: walletPolicy(env),
          now: nowFn(),
        });
        return limitView(policy);
      },
      notifyMerchantChange: (charge, event) => merchant.notify({ charge, event, env }),
      merchantSettings: async (wallet) => {
        const origin = walletSessionConfig(env)?.origin;
        if (
          !origin ||
          !env?.DB ||
          wallet.workspaceId !== workspaceId ||
          wallet.customerId !== actorId ||
          !env.APPROVAL_CONTINUATION_SECRET?.trim() ||
          !approvalRoutes.passkeyMatchesSite(wallet, origin, env)
        )
          return null;
        return merchantSettings({ store, db: env.DB, wallet, origin }, params.scope === 'personal');
      },
      resolveMerchantDelivery: async (wallet) => {
        if (!env || wallet.workspaceId !== workspaceId || wallet.customerId !== actorId)
          return { available: false, schedule: null };
        const origin = walletSessionConfig(env)?.origin;
        return {
          ...(await merchantReportStatus({ wallet, env })),
          ...(origin ? { manageUrl: new URL('/wallet/?view=reports', origin).href } : {}),
        };
      },
      canSubmitStellar: (wallet) => canSubmitStellar(env, wallet.stellarNetwork),
      resolveSavings: (wallet) =>
        readSavings(store, wallet, {
          stellarNetwork: raven.stellarNetwork,
          savingsVaults: env?.STELLAR_SAVINGS_VAULTS,
          sorobanRpcUrl: raven.sorobanRpcUrl,
          liveRpc,
          fetchImpl: deps?.fetchImpl,
        }),
      swapPairs: async (wallet) => (await swaps(store, env, wallet)).swapPairs,
      receiptLinks: async (row) => {
        if (
          row.customerId !== actorId ||
          row.workspaceId !== workspaceId ||
          !(await confirmedReceipt(store, row))
        )
          throw new ToolExecutionError('Receipt unavailable.', 404, 'NOT_FOUND');
        return receiptLinks(
          row,
          env?.APPROVAL_CONTINUATION_SECRET?.trim() || resolveMcpTokenSecret(env),
          nowFn(),
          resolveAppBaseUrl(env)
        );
      },
      resolveFxAlerts: async (wallet) => {
        if (
          !env ||
          wallet.workspaceId !== workspaceId ||
          wallet.customerId !== actorId ||
          !(env.APPROVAL_CONTINUATION_SECRET?.trim() || resolveMcpTokenSecret(env))
        )
          return null;
        const config = fxAlertConfig(env, resolveAdapterConfig(env), resolveHmacSecret(env));
        const origin = walletSessionConfig(env)?.origin;
        if (!config || !origin || !(await fxRecipient(store, wallet, config))) return null;
        return { pairs: config.pairs, manageUrl: new URL('/wallet/?view=alerts', origin).href };
      },
      quoteRemittance: (input) => ramp.quoteRemittance(input, env),
      startMoneyGramRamp: (input: unknown) => ramp.startMoneyGramRamp(input, env),
      startSep24Ramp: (input: unknown) => ramp.startSep24Ramp(input, env),
      ...(startKycSession ? { startKycSession } : {}),
      buildUiSpec: buildToolUiSpec,
      ...treasuryCapabilities,
    };
  }

  async function signedMcpPrincipal(
    request: Request,
    env: ApiWorkerEnv | undefined,
    readOnly = false
  ) {
    const workspaceId = signedIdentity(request.headers.get('x-workspace-id') ?? undefined);
    const actorId = signedIdentity(request.headers.get('x-actor-id') ?? undefined);
    const scope = request.headers.get('x-harness-scope') ?? 'workspace';
    if (scope !== 'workspace' && scope !== 'personal') {
      throw new HTTPException(400, {
        res: Response.json({ ok: false, code: 'INVALID_SCOPE' }, { status: 400 }),
      });
    }
    const store = await resolveStore(env);
    const access = await mcpAccess(store, { workspaceId, actorId, scope }, env);
    if (!access) {
      throw new HTTPException(403, {
        res: Response.json({ ok: false, code: 'WORKSPACE_ACCESS_DENIED' }, { status: 403 }),
      });
    }
    return {
      store,
      workspaceId,
      actorId: access.actorId,
      scope,
      readOnly: readOnly || access.role === 'viewer',
    } as const;
  }

  function buildCanonicalToolContext(params: {
    readonly approvalCards?: Map<string, MintedApprovalIntent>;
    readonly locale?: string;
    readonly memoryBackend?: TurnMemoryBackend;
    readonly personalWalletStore?: PersonalWalletMemoryStore;
    readonly scannedBill?: Receipt;
    readonly env: ApiWorkerEnv | undefined;
    readonly store: HarnessStore;
    readonly workspaceId: string;
    readonly actorId: string;
    readonly scope: HarnessScope;
    readonly channel: string;
    readonly readOnly: boolean;
  }) {
    const { env, store, workspaceId, actorId, scope, channel, readOnly } = params;
    const personalWalletStore =
      params.personalWalletStore ?? resolvePersonalWalletStoreForActor(env, actorId, workspaceId);
    const rustMemoryClient = resolveRustMemoryClient(env);
    const memoryBackend =
      params.memoryBackend ??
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
    const approvalPublicUrl = resolveApprovalPublicUrl(env);

    return {
      store,
      workspaceId,
      actorId,
      customerId: actorId,
      scope,
      channel,
      readOnly,
      locale: params.locale,
      ...(memoryBackend ? { memoryBackend } : {}),
      ...(personalWalletStore ? { personalWalletStore } : {}),
      stellarNetwork: raven.stellarNetwork,
      ...(raven.sorobanRpcUrl ? { sorobanRpcUrl: raven.sorobanRpcUrl } : {}),
      ...(raven.horizonUrl ? { horizonUrl: raven.horizonUrl } : {}),
      ...(raven.ravenProvider !== undefined ? { ravenProvider: raven.ravenProvider } : {}),
      ...(raven.ravenToken ? { ravenToken: raven.ravenToken } : {}),
      ...(approvalPublicUrl ? { approvalPublicUrl } : {}),
      publicAppUrl: resolveAppBaseUrl(env),
      ...(deps?.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      ...(params.scannedBill ? { scannedBill: params.scannedBill } : {}),
      capabilities: buildUnifiedToolCapabilities({
        ...(params.approvalCards ? { approvalCards: params.approvalCards } : {}),
        env,
        store,
        workspaceId,
        actorId,
        scope,
        channel,
      }),
      now: nowFn,
    };
  }

  function turnBackend(ctx: ReturnType<typeof buildCanonicalToolContext>) {
    return {
      async search(input: {
        readonly query: string;
        readonly toolsets?: readonly string[];
        readonly limit?: number;
      }) {
        const parsed = parseCodeModeSearch(input);
        if (!parsed.ok) {
          throw new ToolExecutionError(parsed.error.message, parsed.status, parsed.error.code);
        }
        return searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
          ...parsed.data,
          readOnly: ctx.readOnly,
        });
      },
      async execute(input: {
        readonly tool: string;
        readonly args: Record<string, unknown>;
        readonly readOnly: boolean;
      }) {
        const scoped = input.readOnly && !ctx.readOnly ? { ...ctx, readOnly: true } : ctx;
        return executeCanonicalTool(scoped, input.tool, input.args);
      },
    };
  }

  function resolveWalletPortfolioProvider(store: HarnessStore, env: ApiWorkerEnv | undefined) {
    const liveRpc = resolveLiveRpc(env);
    const stellarAdapter = resolveStellarAdapter(env);
    const arcRpcUrl = liveRpc === false ? undefined : readEnvValue(env, 'ARC_RPC_URL');
    const goldskyEdgeApiKey =
      liveRpc === false ? undefined : readEnvValue(env, 'GOLDSKY_EDGE_API_KEY');
    return createPasilloWalletPortfolioProvider({
      store,
      stellarNetwork: configuredStellarNetwork(env),
      savingsVaults: env?.STELLAR_SAVINGS_VAULTS,
      sorobanRpcUrl: env?.STELLAR_SOROBAN_RPC_URL,
      stellarAdapter,
      arcRpcUrl,
      goldskyEdgeApiKey,
      liveRpc,
      fetchImpl: deps?.fetchImpl,
      now: nowFn,
    });
  }

  function resolvePasilloRuntime(store: HarnessStore, env: ApiWorkerEnv | undefined) {
    const liveRpc = resolveLiveRpc(env);
    const approvalService = resolveApprovalService(env);
    const stellarAdapter = resolveStellarAdapter(env);
    const arcRpcUrl = liveRpc === false ? undefined : readEnvValue(env, 'ARC_RPC_URL');
    const goldskyEdgeApiKey =
      liveRpc === false ? undefined : readEnvValue(env, 'GOLDSKY_EDGE_API_KEY');
    const passkeyOnboardingEnabled = readEnvValue(env, 'PASILLO_PASSKEY_ONBOARDING') !== 'false';
    const hooks = passkeyOnboardingEnabled
      ? createPasilloChannelHooks({
          store,
          stellarNetwork: configuredStellarNetwork(env),
          savingsVaults: env?.STELLAR_SAVINGS_VAULTS,
          sorobanRpcUrl: env?.STELLAR_SOROBAN_RPC_URL,
          approvalService,
          approvalPublicUrl: resolveApprovalPublicUrl(env),
          stellarAdapter,
          arcRpcUrl,
          goldskyEdgeApiKey,
          liveRpc,
          claimEscrowAddress: fundingAddress(env),
          resolveSwapQuote: async ({ wallet, approval }) =>
            (await swaps(store, env, wallet)).forApproval(approval),
          secret: env?.APPROVAL_CONTINUATION_SECRET?.trim() || resolveMcpTokenSecret(env),
          tableGreeting: async (message) => {
            const chat = tableChat(store, env);
            return (
              chat &&
              tableGreeting(chat, message).catch(() => {
                console.error('TABLE_GREETING_UNAVAILABLE');
                return null;
              })
            );
          },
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

  function chatSender(env: ApiWorkerEnv | undefined): TableChat['send'] {
    const { whatsappAccessToken, whatsappPhoneNumberId } = resolveAdapterConfig(env);
    if (!whatsappAccessToken?.trim() || !whatsappPhoneNumberId?.trim()) return undefined;
    const send = deps?.sendWhatsAppReplyImpl ?? sendWhatsAppCloudReply;
    const request = deps?.fetchImpl ?? fetch;
    const fetchImpl = ((url: string, init?: RequestInit) =>
      request(url, { ...init, signal: AbortSignal.timeout(5_000) })) as typeof fetch;
    return async (reply) => {
      const payload = whatsappAdapter.renderReply(reply);
      return (await send(payload, { whatsappAccessToken, whatsappPhoneNumberId, fetchImpl })).ok;
    };
  }

  function tableChat(store: HarnessStore, env: ApiWorkerEnv | undefined): TableChat | undefined {
    const config = walletSessionConfig(env);
    if (!env || !config) return undefined;
    return {
      db: config.db,
      origin: config.origin,
      store,
      env,
      now: nowFn(),
      send: chatSender(env),
      changed: (id) => env[walletChanges]?.customer(id),
    };
  }

  function splitPayment(
    store: HarnessStore,
    env: ApiWorkerEnv | undefined,
    wallet: CustomerWalletRecord,
    { network, txHash }: Pick<ParsedExternalDeposit, 'network' | 'txHash'>
  ) {
    const chat = tableChat(store, env);
    return async () => (chat ? paidFor({ ...chat, wallet }, network, txHash) : null);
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
    const changes =
      c.env?.WALLET_EVENTS && !c.env[walletChanges]
        ? new WalletChanges(c.env.WALLET_EVENTS, c.env.DB)
        : undefined;
    if (changes) c.env = { ...c.env, [walletChanges]: changes };
    try {
      await next();
    } finally {
      await changes?.publish();
    }
    await reportFailedRequest(c, trace.traceId);
    if (c.res.status === 101) return;
    c.header('traceparent', trace.traceparent);
    c.header('x-trace-id', trace.traceId);
    c.header('x-frame-options', 'DENY');
    c.header('referrer-policy', 'no-referrer');
    const pathname = new URL(c.req.url).pathname;
    if (isHtmlCeremonyPath(pathname)) {
      if (!c.res.headers.has('content-security-policy')) {
        c.header('content-security-policy', HTML_CEREMONY_CSP);
      }
      if (!PUBLIC_LEGAL_PATHS.has(pathname) && !c.res.headers.has('x-robots-tag')) {
        c.header('x-robots-tag', NOINDEX_ROBOTS_HEADER);
      }
    } else if (!c.res.headers.has('content-security-policy')) {
      c.header('content-security-policy', API_DEFAULT_CSP);
    }
    if (!c.res.headers.has('cache-control')) {
      c.header('cache-control', 'no-store');
    }
  });

  app.use('*', async (c, next) => {
    const feedSecret = c.env?.FX_RATES_WEBHOOK_SECRET?.trim();
    if (
      feedSecret &&
      ((c.req.header(HARNESS_SIGNATURE_HEADER) &&
        feedSecret === resolveHmacSecret(c.env)?.trim()) ||
        (c.req.header('authorization') && feedSecret === bearerSigningKey(c.env)?.trim()))
    )
      return c.json({ ok: false, code: 'HMAC_NOT_CONFIGURED' }, 503);
    if (c.env?.[internalRequest] === c.req.raw || !requiresServiceAccess(c.req.method, c.req.path))
      return next();
    if (c.req.path === '/v1/mcp/token' && c.req.method === 'POST' && !bearerSigningKey(c.env))
      return c.json({ ok: false, code: 'PROVIDER_NOT_CONFIGURED' }, 503);
    const signature = c.req.header(HARNESS_SIGNATURE_HEADER);
    if (!signature) return c.json({ ok: false, success: false, code: 'UNAUTHORIZED' }, 401);
    const auth = await verifyInternalHmacRequest(
      serviceRequestPayload(c.req.raw, await c.req.text()),
      signature,
      c.env
    );
    if (!auth.ok)
      return c.json(
        { ok: false, success: false, code: auth.code, error: auth.reason },
        auth.status
      );
    return next();
  });

  for (const [group, { paths }] of Object.entries(requestLimits))
    for (const path of paths)
      app.use(path, async (c, next) => {
        if (
          c.env?.[internalRequest] === c.req.raw ||
          !(await overRequestLimit(c, group as keyof typeof requestLimits))
        )
          return next();
        c.header('retry-after', '60');
        // There is no `code`. The phone app takes one as the final answer and forgets the key that
        // makes it safe to send the same payment request again.
        return c.json(
          { ok: false, error: 'Too many requests. Please wait a minute and try again.' },
          429
        );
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
    if (isProviderNotConfiguredError(err)) {
      return c.json(
        {
          ok: false,
          code: 'PROVIDER_NOT_CONFIGURED' as const,
          provider: err.provider,
          missingEnvVars: err.missingEnvVars,
          error: err.message,
          ...(trace ? { traceId: trace.traceId } : {}),
        },
        503
      );
    }
    return c.json(
      {
        ok: false,
        code: 'INTERNAL_ERROR',
        error: 'This request could not be completed.',
        ...(trace ? { traceId: trace.traceId } : {}),
      },
      500
    );
  });

  const fxRoutes = mountFxRoutes(app, {
    bridgeAdapter: deps?.fxBridgeAdapter,
    onConfirmed: async (input) =>
      approvalRoutes.onConversionReceipt(input, false, input.env as ApiWorkerEnv),
    onReversed: async (input) =>
      approvalRoutes.onConversionReceipt(input, true, input.env as ApiWorkerEnv),
    resolveStore: (env) => resolveStore(env as ApiWorkerEnv | undefined),
    ...(deps?.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    now: nowFn,
  });

  const ramp = mountRampRoutes(app, {
    pickupSecret: (env) =>
      env?.APPROVAL_CONTINUATION_SECRET?.trim() ||
      resolveMcpTokenSecret(env as ApiWorkerEnv | undefined),
    balanceAdapter: (env) =>
      resolveLiveRpc(env) === false || !canSubmitStellar(env, configuredStellarNetwork(env))
        ? null
        : resolveStellarAdapter(env),
    resolveStore: (env) => resolveStore(env as ApiWorkerEnv | undefined),
    skipSharedRoutes: true,
    ...(deps?.diditClient ? { diditClient: deps.diditClient } : {}),
    ...(deps?.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    now: nowFn,
    async resolveLiveFxRate({ fromAsset, toAsset, fromAmount, env }) {
      const response = await requestFxJson(
        '/v1/fx/quote',
        { fromAsset, toAsset, fromAmount },
        env as ApiWorkerEnv | undefined
      );
      if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw new Error(`StableFX request failed (${response.status}): ${text.slice(0, 200)}`);
      }
      const fxQuote: unknown = await response.json();
      return extractLiveFxRate(fxQuote);
    },
  });

  const merchant = mountMerchantRoutes(app, {
    async createRefundReview({ store, approval, charge, env: bindings }) {
      const env = bindings as ApiWorkerEnv | undefined;
      const actorId = charge.merchantCustomerId;
      const { workspaceId } = charge;
      const origin = resolveApprovalPublicUrl(env);
      const secret = env?.APPROVAL_CONTINUATION_SECRET?.trim() || resolveMcpTokenSecret(env);
      const wallet = await store.getCustomerWallet(actorId);
      if (
        !wallet ||
        !wallet.stellarDeployed ||
        !wallet.whatsappUserId ||
        wallet.workspaceId !== workspaceId ||
        wallet.stellarNetwork !== charge.metadata['network'] ||
        wallet.stellarAddress !== charge.metadata['destination']
      )
        return { ok: false, code: 'WALLET_NOT_LINKED', status: 409 };
      if (
        !secret ||
        !origin ||
        !canSubmitStellar(env, wallet.stellarNetwork) ||
        !approvalRoutes.passkeyMatchesSite(wallet, origin, env)
      )
        return { ok: false, code: 'APPROVAL_UNAVAILABLE', status: 503 };
      const tools = buildUnifiedToolCapabilities({
        env,
        store,
        workspaceId,
        actorId,
        scope: 'personal',
        channel: 'api',
      });
      try {
        const card = await tools.createApprovalElicitation?.({
          approval,
          sessionKind: 'transfer',
          locale: wallet.locale ?? undefined,
        });
        const review =
          card && (await existingPasskeyLink(store, approval, actorId, secret, origin, nowFn()));
        if (!review || review.intentId !== card?.intentId)
          return { ok: false, code: 'APPROVAL_UNAVAILABLE', status: 503 };
        return { ok: true };
      } catch (error) {
        if (isToolExecutionError(error) && error.status === 422)
          return { ok: false, status: 422, code: error.code };
        return { ok: false, status: 503, code: 'APPROVAL_UNAVAILABLE' };
      }
    },
    receiptSecret: (env) =>
      (env as ApiWorkerEnv | undefined)?.APPROVAL_CONTINUATION_SECRET?.trim() ||
      resolveMcpTokenSecret(env as ApiWorkerEnv | undefined),
    resolveStore: (env) => resolveStore(env as ApiWorkerEnv | undefined),
    skipSharedRoutes: true,
    ...(deps?.approvalPublicUrl ? { publicOrigin: deps.approvalPublicUrl } : {}),
    ...(deps?.hmacSecret ? { hmacSecret: deps.hmacSecret } : {}),
    ...(deps?.authSessionSecret ? { authSessionSecret: deps.authSessionSecret } : {}),
    ...(deps?.liveRpc !== undefined ? { liveRpc: deps.liveRpc } : {}),
    ...(deps?.adapterConfig ? { whatsappConfig: deps.adapterConfig } : {}),
    ...(deps?.sendWhatsAppReceiptImpl
      ? { sendWhatsAppReceiptImpl: deps.sendWhatsAppReceiptImpl }
      : {}),
    ...(deps?.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    now: nowFn,
  });

  const approvalRoutes = mountApprovalRoutes(app, {
    merchant,
    sessionSecret: (env) =>
      env?.APPROVAL_CONTINUATION_SECRET?.trim() ||
      resolveMcpTokenSecret(env as ApiWorkerEnv | undefined),
    resolveStore: (env) => resolveStore(env as ApiWorkerEnv | undefined),
    skipSharedRoutes: true,
    async onWalletOpened(wallet, env) {
      const { DB: db, [walletChanges]: changes } = (env ?? {}) as ApiWorkerEnv;
      if (db) await walletOpened({ db, changed: (id) => changes?.customer(id) }, wallet);
    },
    onTransaction: (transaction, env) =>
      recordTransfers(transaction, 'stellar', env as ApiWorkerEnv | undefined),
    async tableOf(wallet, env) {
      const chat = tableChat(await resolveStore(env as ApiWorkerEnv), env as ApiWorkerEnv);
      return chat && { ...chat, wallet };
    },
    ...((deps?.approvalPublicUrl ?? deps?.appBaseUrl)
      ? { origin: deps?.approvalPublicUrl ?? deps?.appBaseUrl }
      : {}),
    ...(deps?.approvalRpId ? { rpId: deps.approvalRpId } : {}),
    ...(deps?.stellarAdapter ? { stellarAdapter: deps.stellarAdapter } : {}),
    ...(deps?.evmAdapter ? { evmAdapter: deps.evmAdapter } : {}),
    ...(deps?.diditClient ? { diditClient: deps.diditClient } : {}),
    ...(deps?.ravenProvider !== undefined ? { ravenProvider: deps.ravenProvider } : {}),
    ...(deps?.adapterConfig ? { whatsappConfig: deps.adapterConfig } : {}),
    ...(deps?.sendWhatsAppReceiptImpl
      ? { sendWhatsAppReceiptImpl: deps.sendWhatsAppReceiptImpl }
      : {}),
    ...(deps?.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    now: nowFn,
    async onFxRequest({ method, path, body, env }) {
      const apiEnv = env as ApiWorkerEnv | undefined;
      return requestFxJson(path, method === 'POST' ? (body ?? {}) : undefined, apiEnv);
    },
    async onRampRequest({ method, path, body, env }) {
      const apiEnv = env as ApiWorkerEnv | undefined;
      return resolveRampService(apiEnv).fetch(
        new Request(`https://ramp.internal${path}`, {
          method,
          ...(body !== undefined
            ? {
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(body),
              }
            : {}),
        })
      );
    },
  });

  mountMcpRoutes(app, {
    resolveStore: (env) => resolveStore(env as ApiWorkerEnv | undefined),
    ...(deps?.authSessionSecret ? { authSecret: deps.authSessionSecret } : {}),
    ...(deps?.hmacSecret ? { hmacSecret: deps.hmacSecret } : {}),
    ...(deps?.memoryBackend ? { memoryBackend: deps.memoryBackend } : {}),
    ...(deps?.personalWalletStore ? { personalWalletStore: deps.personalWalletStore } : {}),
    resolveRustMemoryClient: (env) => resolveRustMemoryClient(env as ApiWorkerEnv | undefined),
    ...(deps?.providers ? { providers: deps.providers } : {}),
    ...(deps?.ravenProvider !== undefined ? { ravenProvider: deps.ravenProvider } : {}),
    ...(deps?.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    now: nowFn,
    resolveCapabilities: ({ env, store, workspaceId, actorId, scope, channel }) =>
      buildUnifiedToolCapabilities({
        env: env as ApiWorkerEnv | undefined,
        store,
        workspaceId,
        actorId,
        scope,
        channel,
      }),
  });

  const treasury = mountTreasuryRoutes(app, {
    resolveStore: (env) => resolveStore(env as ApiWorkerEnv | undefined),
    skipSharedRoutes: true,
    ...(deps?.approvalPublicUrl ? { approvalPublicUrl: deps.approvalPublicUrl } : {}),
    ...(deps?.hmacSecret ? { hmacSecret: deps.hmacSecret } : {}),
    ...(deps?.authSessionSecret ? { authSessionSecret: deps.authSessionSecret } : {}),
    ...(deps?.submitTreasurySourceImpl
      ? { submitTreasurySourceImpl: deps.submitTreasurySourceImpl }
      : {}),
    ...(deps?.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    now: nowFn,
  });

  app.get('/', (c) => publicSite(c.req.raw, c.env));
  app.on(
    'GET',
    [
      '/wallet',
      '/wallet/',
      '/wallet/index.html',
      '/robots.txt',
      '/sitemap.xml',
      '/manifest.webmanifest',
    ],
    (c) => publicSite(c.req.raw, c.env)
  );

  async function countStuckPayments(env: ApiWorkerEnv | undefined) {
    try {
      const store = await resolveStore(env);
      return await store.countOpenPayments(
        new Date(nowFn().getTime() - STUCK_AFTER_MS).toISOString()
      );
    } catch (error) {
      reportFailure('stuck_payments_unknown', {}, error);
      return null;
    }
  }

  app.get('/health', async (c) => {
    const mcpHealth = getMcpHealthPayload();
    const approvalHealth = getApprovalHealthPayload();
    const [fxHealth, rampHealth, stuckPayments] = await Promise.all([
      fxRoutes.getHealthPayload(c.env),
      Promise.resolve(getRampHealthPayload(c.env, { diditClient: deps?.diditClient })),
      countStuckPayments(c.env),
    ]);
    return c.json({
      ok: true,
      stuckPayments,
      service: 'stellar-whatsapp-api',
      channel: 'whatsapp',
      runtime: 'hono-v5',
      toolsets: mcpHealth.toolsets,
      protocolVersion: mcpHealth.protocolVersion,
      toolCount: mcpHealth.toolCount,
      passkeyRequired: approvalHealth.passkeyRequired,
      frameAncestors: approvalHealth.frameAncestors,
      fx: fxHealth,
      ramp: rampHealth,
      merchant: getMerchantHealthPayload(),
      treasury: getTreasuryHealthPayload(),
    });
  });

  app.get(
    '/v1/ops/items',
    defineApiHandler({ query: ListOpsQuerySchema })(async (c, { query }) => {
      const store = await resolveStore(c.env);
      const workspaceId = signedIdentity(query.workspaceId, c.req.header('x-workspace-id'));
      const items = await store.listOpsItems(workspaceId, query.status);
      return c.json({ ok: true, workspaceId, items, count: items.length }, 200);
    })
  );

  app.post(
    '/v1/ops/items',
    defineApiHandler({ json: CreateOpsItemBodySchema })(async (c, { json }) => {
      const store = await resolveStore(c.env);
      const workspaceId = signedIdentity(json.workspaceId, c.req.header('x-workspace-id'));
      const actorId = signedIdentity(json.userId, c.req.header('x-actor-id'));

      const currency =
        json.currency ??
        normalizeOperationCurrency((await store.getWorkspace(workspaceId))?.currency);
      if (!currency) return c.json({ ok: false, error: 'WORKSPACE_CURRENCY_UNAVAILABLE' }, 422);
      const item = await store.createOpsItem({
        workspaceId,
        createdByUserId: actorId,
        kind: json.kind,
        title: json.title,
        counterparty: json.counterparty ?? null,
        amountCents: json.amountCents,
        currency,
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
        metadata: { kind: item.kind, amountCents: item.amountCents, currency: item.currency },
      });
      return c.json({ ok: true, item }, 201);
    })
  );

  app.on(['GET', 'POST'], '/message/:intentId', async (c) =>
    messagesFor(await resolveStore(c.env), c.env).page(c.req.raw, c.req.param('intentId'))
  );

  app.get(
    '/v1/approvals',
    defineApiHandler({ query: ListApprovalsQuerySchema })(async (c, { query }) => {
      const store = await resolveStore(c.env);
      const workspaceId = signedIdentity(query.workspaceId, c.req.header('x-workspace-id'));
      const approvals = (await store.listPendingApprovals(workspaceId, query.status)).filter(
        (item) =>
          item.actionType !== 'whatsapp.send_message' ||
          item.createdByUserId === c.req.header('x-actor-id')
      );
      return c.json({ ok: true, workspaceId, approvals, count: approvals.length }, 200);
    })
  );

  app.post(
    '/v1/approvals/stage',
    defineApiHandler({ json: StageApprovalBodySchema })(async (c, { json }) => {
      const store = await resolveStore(c.env);
      const workspaceId = signedIdentity(json.workspaceId, c.req.header('x-workspace-id'));
      const actorId = signedIdentity(json.userId, c.req.header('x-actor-id'));

      if (json.actionType === 'wallet.add_guardian')
        return c.json({ ok: false, code: 'RECOVERY_UNAVAILABLE' }, 503);
      if (json.actionType === 'whatsapp.send_message') {
        const { recipientWaId, body } = json.payload;
        if (
          json.amountCents !== 0 ||
          json.payload['channel'] !== 'whatsapp' ||
          typeof recipientWaId !== 'string' ||
          typeof body !== 'string' ||
          Object.keys(json.payload).length !== 3
        ) {
          return c.json({ ok: false, code: 'INVALID_MESSAGE' }, 400);
        }
        try {
          const result = await messagesFor(store, c.env).stage({
            actorId,
            workspaceId,
            channel: json.sourceChannel,
          })({ recipientWaId, body });
          return c.json({ ok: true, ...result }, 201);
        } catch (error) {
          if (!isToolExecutionError(error)) throw error;
          return c.json({ ok: false, code: error.code }, error.status);
        }
      }
      const approval = await store.stageApproval({
        now: nowFn(),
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
        const workspaceId = signedIdentity(json.workspaceId, c.req.header('x-workspace-id'));
        const actorId = signedIdentity(json.userId, c.req.header('x-actor-id'));

        if (existing.workspaceId !== workspaceId) {
          return c.json({ ok: false, error: 'Approval does not belong to workspace' }, 403);
        }
        if (existing.createdByUserId !== actorId)
          return c.json({ ok: false, code: 'OWNER_MISMATCH' }, 403);
        const now = nowFn();
        if (!(Date.parse(existing.expiresAt) > now.getTime()))
          return c.json({ ok: false, code: 'APPROVAL_EXPIRED' }, 409);
        if (existing.actionType === 'whatsapp.send_message') {
          const outcome = await messagesFor(store, c.env).decide(
            existing,
            { workspaceId, actorId },
            json.decision
          );
          return c.json(outcome, outcome.status);
        }
        if (requiresWalletPasskey(existing))
          return c.json({ ok: false, code: 'PASSKEY_REQUIRED' }, 409);
        if (existing.status !== 'pending') {
          return c.json(
            { ok: false, error: `Approval already resolved with status "${existing.status}"` },
            409
          );
        }

        const updated = await store.decideApproval({
          now,
          approvalId: param.id,
          workspaceId,
          actorUserId: actorId,
          decision: json.decision,
        });
        if (!updated) {
          return c.json({ ok: false, error: 'Approval could not be updated' }, 409);
        }
        const treasuryOutcome = await applyTreasuryApprovalDecision({
          store,
          approval: updated,
          decision: json.decision,
          actorId,
          nowIso: nowFn().toISOString(),
        });
        await store.recordAuditEvent({
          workspaceId,
          actorUserId: actorId,
          category: 'approval',
          action: `approval.${json.decision}`,
          targetType: 'pending_approval',
          targetId: updated.id,
        });
        return c.json(
          {
            ok: true,
            approval: updated,
            ...(treasuryOutcome.treasuryPolicy
              ? { treasuryPolicy: treasuryOutcome.treasuryPolicy }
              : {}),
            ...(treasuryOutcome.treasuryTransfer
              ? { treasuryTransfer: treasuryOutcome.treasuryTransfer }
              : {}),
          },
          200
        );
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
        const workspaceId = signedIdentity(json.workspaceId, c.req.header('x-workspace-id'));
        if (approval.workspaceId !== workspaceId) {
          return c.json({ ok: false, error: 'Approval does not belong to workspace' }, 403);
        }
        const actorId = signedIdentity(json.userId, c.req.header('x-actor-id'));
        if (approval.createdByUserId !== actorId)
          return c.json({ ok: false, code: 'OWNER_MISMATCH' }, 403);
        if (!(Date.parse(approval.expiresAt) > nowFn().getTime()))
          return c.json({ ok: false, code: 'APPROVAL_EXPIRED' }, 409);
        if (requiresWalletPasskey(approval)) {
          const link = await existingPasskeyLink(
            store,
            approval,
            actorId,
            c.env?.APPROVAL_CONTINUATION_SECRET?.trim() || resolveMcpTokenSecret(c.env),
            resolveApprovalPublicUrl(c.env),
            nowFn()
          );
          return link ? c.json(link, 200) : c.json({ ok: false, code: 'PASSKEY_REQUIRED' }, 409);
        }
        if (approval.status !== 'pending') {
          return c.json({ ok: false, error: `Approval is already ${approval.status}` }, 409);
        }

        if (approval.actionType === 'whatsapp.send_message') {
          try {
            const { intentId, token, approvalUrl, expiresAt } = await messagesFor(
              store,
              c.env
            ).mint(approval, undefined, json.ttlSeconds);
            return c.json(
              { ok: true, intentId, approvalId: approval.id, token, approvalUrl, expiresAt },
              201
            );
          } catch (error) {
            if (!isToolExecutionError(error)) throw error;
            return c.json({ ok: false, code: error.code }, error.status);
          }
        }
        const token = generateRandomTokenHex(24);
        const tokenHash = await hashSecretToken(token);
        const baseUrl = resolveAppBaseUrl(c.env);
        if (!baseUrl) return c.json({ ok: false, code: 'PUBLIC_ORIGIN_REQUIRED' }, 503);
        const intent = await store.createApprovalIntent({
          now: nowFn(),
          approvalId: approval.id,
          workspaceId,
          userId: actorId,
          tokenHash,
          channel: json.channel,
          channelThreadId: json.channelThreadId ?? null,
          ttlSeconds: json.ttlSeconds,
        });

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

        if (
          intent.userId !== c.req.header('x-actor-id') ||
          intent.workspaceId !== c.req.header('x-workspace-id')
        ) {
          return c.json({ ok: false, code: 'OWNER_MISMATCH' }, 403);
        }
        const providedHash = await hashSecretToken(query.token);
        if (!constantTimeEqualHex(providedHash, intent.tokenHash)) {
          return c.json({ ok: false, error: 'Invalid approval token' }, 401);
        }

        const nowIso = nowFn().toISOString();
        const expired = intent.expiresAt <= nowIso;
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
        if (
          !approval ||
          approval.workspaceId !== intent.workspaceId ||
          approval.createdByUserId !== intent.userId ||
          approval.status !== 'pending' ||
          approval.expiresAt <= nowIso ||
          requiresWalletPasskey(approval)
        ) {
          return c.json({ ok: false, code: 'APPROVAL_UNAVAILABLE' }, 409);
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
        const intent = await store.getApprovalIntent(param.intentId);
        if (!intent || !constantTimeEqualHex(intent.tokenHash, tokenHash))
          return c.json({ ok: false, code: 'APPROVAL_UNAVAILABLE' }, 409);
        if (
          intent.userId !== c.req.header('x-actor-id') ||
          intent.workspaceId !== c.req.header('x-workspace-id')
        ) {
          return c.json({ ok: false, code: 'OWNER_MISMATCH' }, 403);
        }
        const item = await store.getPendingApproval(intent.approvalId);
        if (
          !item ||
          item.workspaceId !== intent.workspaceId ||
          item.createdByUserId !== intent.userId ||
          item.expiresAt <= nowIso ||
          requiresWalletPasskey(item)
        ) {
          return c.json({ ok: false, code: 'APPROVAL_UNAVAILABLE' }, 409);
        }
        if (item.actionType === 'whatsapp.send_message') {
          const outcome = await messagesFor(store, c.env).decide(
            item,
            { actorId: intent.userId, workspaceId: intent.workspaceId },
            json.decision,
            { id: intent.id, tokenHash }
          );
          return c.json(outcome, outcome.status);
        }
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
        const treasuryOutcome = await applyTreasuryApprovalDecision({
          store,
          approval: updated,
          decision: json.decision,
          actorId: consumed.userId,
          nowIso,
        });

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
            ...(treasuryOutcome.treasuryPolicy
              ? { treasuryPolicy: treasuryOutcome.treasuryPolicy }
              : {}),
            ...(treasuryOutcome.treasuryTransfer
              ? { treasuryTransfer: treasuryOutcome.treasuryTransfer }
              : {}),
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
    const raven = resolveRavenRuntime(c.env);
    const baseRunner = deps?.runTurn ?? runAgentTurn;
    const turnRunner: AgentTurnRunner = async (turnInput) => {
      const approvalCards = new Map<string, MintedApprovalIntent>();
      const profileUserId = turnInput.customerId ?? turnInput.actorId;
      const context = buildCanonicalToolContext({
        approvalCards,
        env: c.env,
        store,
        workspaceId: turnInput.workspaceId,
        actorId: profileUserId,
        scope: turnInput.scope ?? 'workspace',
        channel: 'whatsapp',
        readOnly: turnInput.readOnly === true,
        locale: turnInput.locale,
        memoryBackend: turnInput.memoryBackend,
        personalWalletStore: turnInput.personalWalletStore,
        scannedBill: turnInput.scannedBill,
      });
      if (turnInput.walletDraft) {
        const stagedApprovals: PendingApprovalRecord[] = [];
        if (!turnInput.customerId || context.scope !== 'personal')
          return { text: walletDraftFailure(turnInput.locale), reactionOutcome: 'error' };
        const { kind, ...args } = turnInput.walletDraft;
        try {
          await executeCanonicalTool(
            { ...context, onApprovalStaged: (approval) => stagedApprovals.push(approval) },
            kind === 'send' ? 'whatsapp.stage_transfer' : 'whatsapp.stage_fx_convert',
            args
          );
        } catch (error) {
          return {
            text: walletDraftFailure(
              turnInput.locale,
              isToolExecutionError(error) ? error.code : undefined
            ),
            reactionOutcome: 'error',
          };
        }
        return { text: '', approvalCards, stagedApprovals, reactionOutcome: 'pending_approval' };
      }
      const { personalWalletStore, memoryBackend } = context;
      const codemodeBackend = turnInput.codemodeBackend ?? turnBackend(context);
      const result = await baseRunner({
        ...turnInput,
        codemodeBackend,
        walletPortfolioProvider:
          turnInput.walletPortfolioProvider ?? pasillo.walletPortfolioProvider,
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
      return { ...result, approvalCards };
    };
    const sendReplyImpl = resolveSendWhatsAppReply();
    const walletConfig = walletSessionConfig(c.env);

    const adapterConfig = resolveAdapterConfig(c.env);
    const replayStore = c.env?.DB
      ? d1WhatsAppReplay(
          c.env.DB,
          c.env.APPROVAL_CONTINUATION_SECRET?.trim() || adapterConfig.whatsappAppSecret,
          nowFn
        )
      : localReplayStore;
    if (!replayStore) return c.json({ ok: false, code: 'STORAGE_UNAVAILABLE' }, 503);
    const bot = createWhatsAppBot({
      store,
      async swapPairs({ workspaceId, customerId }) {
        const wallet = await store.getCustomerWallet(customerId);
        if (!wallet || wallet.workspaceId !== workspaceId || !wallet.stellarDeployed) return [];
        return (await swaps(store, c.env, wallet)).swapPairs;
      },
      async recentTransferAmounts({ workspaceId, customerId, contactId }) {
        const context = buildCanonicalToolContext({
          store,
          workspaceId,
          actorId: customerId,
          scope: 'personal',
          channel: 'whatsapp',
          readOnly: true,
          env: c.env,
        });
        return recentTransferAmounts(context, contactId);
      },
      async paymentContacts({ workspaceId, customerId }) {
        const context = buildCanonicalToolContext({
          store,
          workspaceId,
          actorId: customerId,
          scope: 'personal',
          channel: 'whatsapp',
          readOnly: true,
          env: c.env,
        });
        return (await paymentContactChoices(context)).contacts;
      },
      handleStatus: (event, first) =>
        applyReceiptStatus(
          store,
          c.env?.APPROVAL_CONTINUATION_SECRET?.trim() || resolveMcpTokenSecret(c.env),
          adapterConfig.whatsappPhoneNumberId,
          event,
          first ? messagesFor(store, c.env).reportUndelivered : undefined
        ),
      privateWebhookAck: !deps || c.env?.ENVIRONMENT === 'production',
      appBaseUrl: resolveAppBaseUrl(c.env),
      adapterConfig,
      async receiveNoticeCommand(message) {
        const changed = (id: string) => c.env?.[walletChanges]?.customer(id);
        const input = { store, env: c.env, now: nowFn(), changed };
        const chat = tableChat(store, c.env);
        return (
          (await receiveNoticeCommand(input, message)) ??
          (walletConfig &&
            (await receiveLogout({ config: walletConfig, store, changed }, message))) ??
          (chat ? joinByMessage(chat, message) : null)
        );
      },
      handleAvatar: (message) =>
        handleWalletAvatar(
          {
            store,
            config: adapterConfig,
            db: c.env?.DB,
            images: c.env?.IMAGES,
            fetchImpl: deps?.fetchImpl,
            changed: (id) => c.env?.[walletChanges]?.customer(id),
          },
          message
        ),
      ...(audioConfig ? { audioConfig } : {}),
      ...(visionConfig ? { visionConfig } : {}),
      ...(flowIds ? { flowIds } : {}),
      deliverOtp: deps?.deliverOtp,
      now: nowFn,
      runTurn: turnRunner,
      issueWalletLogin: walletConfig ? walletLoginIssuer(walletConfig, store, nowFn) : undefined,
      replayStore,
      ...(c.env?.DB ? { takeUse: d1WhatsAppUsage(c.env.DB, nowFn) } : {}),
      ...(deps?.dispatchOutboundWhatsApp !== undefined
        ? { dispatchOutboundReply: deps.dispatchOutboundWhatsApp }
        : {}),
      ...(sendReplyImpl ? { sendReplyImpl } : {}),
      ...(pasillo.hooks ? { pasilloHooks: pasillo.hooks } : {}),
    });
    return bot.handleWebhookRequest(param.channel, c.req.raw);
  });

  app.get('/v1/channels/:channel/webhook', handleChannelWebhook);
  app.post('/v1/channels/:channel/webhook', handleChannelWebhook);

  app.get('/.well-known/stellar.toml', (c) => {
    const toml = moneyGramClientToml(c.env ?? {}, new URL(c.req.url).origin);
    if (!toml) return c.notFound();
    c.header('Access-Control-Allow-Origin', '*');
    c.header('Content-Type', 'text/plain; charset=utf-8');
    return c.body(toml);
  });

  app.get('/v1/pasillo/config', (c) =>
    c.json({ ok: true, whatsappNumber: whatsappNumber(c.env?.PASILLO_WHATSAPP_NUMBER) })
  );

  const walletHandler = defineApiHandler(async (c) => {
    c.header('Cache-Control', 'private, no-store');
    c.header('X-Robots-Tag', NOINDEX_ROBOTS_HEADER);
    const env = c.env;
    const config = walletSessionConfig(env);
    if (!config) return c.json({ ok: false, code: 'WALLET_UNAVAILABLE' }, 503);
    if (c.req.method === 'POST' && c.req.header('origin') !== config.origin)
      return c.json({ ok: false, code: 'INVALID_ORIGIN' }, 403);
    try {
      const store = await resolveStore(env);
      const auth = await authenticateWalletSessionCookie(c, config, { store, now: nowFn });
      if (!auth.ok) return c.json({ ok: false, code: 'NOT_CONNECTED' }, auth.status);
      const { wallet, expiresAt } = auth;
      const { customerId, workspaceId } = wallet;
      const network = walletNetwork(wallet);
      const canSubmit = canSubmitStellar(env, network);
      const { hooks } = resolvePasilloRuntime(store, env);
      const tools = buildUnifiedToolCapabilities({
        workspaceId,
        actorId: customerId,
        scope: 'personal',
        store,
        env,
        channel: 'web',
      });
      const approvalOrigin = resolveApprovalPublicUrl(env) ?? config.origin;
      let exchange: ReturnType<typeof swaps> | undefined;
      return await respondToWallet(c, {
        wallet,
        network,
        expiresAt,
        store,
        env,
        now: nowFn(),
        db: config.db,
        sessionHash: auth.sessionHash,
        origin: config.origin,
        hooks,
        approvalOrigin,
        passkeyMatchesSite: approvalRoutes.passkeyMatchesSite(wallet, approvalOrigin, env),
        secret: env.APPROVAL_CONTINUATION_SECRET?.trim() || resolveMcpTokenSecret(env),
        stellarAdapter: resolveStellarAdapter(env),
        liveRpc: resolveLiveRpc(env),
        vision: resolveVisionConfig(env),
        fetchImpl: deps?.fetchImpl,
        tools,
        changed: (id = customerId) => env[walletChanges]?.customer(id),
        send: chatSender(env),
        canSubmit,
        canFundClaim: !!fundingAddress(env),
        swaps: () => (exchange ??= swaps(store, env, wallet, config.db)),
        reject: (intentId, token) =>
          resolveApprovalService(env).fetch(
            'https://approval.internal/v1/approvals/' + encodeURIComponent(intentId) + '/authorize',
            {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ token, customerId, decision: 'rejected' }),
            }
          ),
      });
    } catch (error) {
      if (error instanceof WalletFailure)
        return c.json({ ok: false, code: error.code }, error.status);
      c.error = error as Error;
      return c.json({ ok: false, code: 'WALLET_UNAVAILABLE' }, 503);
    }
  });
  app.on(
    'GET',
    [
      '/v1/wallet/overview',
      '/v1/wallet/cash-terms',
      '/v1/wallet/reports',
      '/v1/wallet/webhooks',
      '/v1/wallet/charges',
      '/v1/wallet/activity',
      '/v1/wallet/activity.csv',
      '/v1/wallet/cash',
      '/v1/wallet/preview',
      '/v1/wallet/avatars/:id',
      '/v1/wallet/receipts/:file',
      '/v1/wallet/splits',
      '/v1/wallet/splits/:id',
    ],
    walletHandler
  );
  app.post('/v1/wallet/preview', walletHandler);
  app.post('/v1/wallet/cash-estimate', walletHandler);
  app.post('/v1/wallet/cash-reference', walletHandler);
  app.post('/v1/wallet/webhooks', walletHandler);
  app.post('/v1/wallet/actions', walletHandler);
  app.post('/v1/wallet/nearby', walletHandler);
  app.get('/v1/wallet/nearby/:id', walletHandler);
  app.post('/v1/wallet/splits', walletHandler);
  app.post(
    '/v1/wallet/receipts',
    bodyLimit({
      maxSize: MAX_RECEIPT_BYTES,
      onError: (c) => c.json({ ok: false, code: 'PHOTO_TOO_LARGE' }, 413),
    }),
    walletHandler
  );

  app.get('/v1/wallet/events', async (c) => {
    const config = walletSessionConfig(c.env);
    if (!config) return c.json({ ok: false }, 503);
    if (c.req.header('origin') !== config.origin) return c.json({ ok: false }, 403);
    if (c.req.header('upgrade')?.toLowerCase() !== 'websocket') return c.json({ ok: false }, 426);
    const auth = await authenticateWalletSessionCookie(c, config, {
      store: await resolveStore(c.env),
      now: nowFn,
    });
    if (!auth.ok) return c.json({ ok: false }, auth.status);
    if (!c.env?.WALLET_EVENTS) return c.json({ ok: false }, 503);
    return subscribeToChanges(
      c.env.WALLET_EVENTS,
      `customer:${auth.wallet.customerId}`,
      Date.parse(auth.endsAt)
    );
  });

  app.get('/v1/merchant/charges/:id/events', async (c) => {
    if (!c.env?.WALLET_EVENTS) return c.json({ ok: false }, 503);
    if (c.req.header('origin') !== new URL(c.req.url).origin) return c.json({ ok: false }, 403);
    if (c.req.header('upgrade')?.toLowerCase() !== 'websocket') return c.json({ ok: false }, 426);
    const charge = await (await resolveStore(c.env)).getMerchantCharge(c.req.param('id'));
    if (!charge) return c.json({ ok: false }, 404);
    return subscribeToChanges(
      c.env.WALLET_EVENTS,
      `charge:${charge.id}`,
      nowFn().getTime() + 30 * 60_000
    );
  });

  app.on('GET', ['/v1/desk', '/v1/desk/session', '/v1/desk/events'], async (c) =>
    handleDesk(c, await resolveStore(c.env), nowFn)
  );

  const sessionHandler = defineApiHandler(async (c) => {
    const config = walletSessionConfig(c.env);
    if (!config) return c.json({ connected: false }, 503);
    try {
      return await handleWalletSession(c, config, {
        store: await resolveStore(c.env),
        liveRpc: resolveLiveRpc(c.env),
        stellarAdapter: deps?.stellarAdapter,
        fetchImpl: deps?.fetchImpl,
        now: nowFn,
        changed: (id) => c.env?.[walletChanges]?.customer(id),
      });
    } catch (error) {
      c.error = error as Error;
      return c.json({ connected: false }, 503);
    }
  });
  app.on(['GET', 'POST', 'DELETE'], '/v1/wallet/session', sessionHandler);
  app.delete('/v1/wallet/sessions', sessionHandler);

  app.get('/v1/wallet/insights', async (c) => {
    const walletCfg = walletSessionConfig(c.env);
    const hmacSecret = resolveHmacSecret(c.env);
    const bearerSecret = bearerSigningKey(c.env);

    if (!walletCfg && !hmacSecret && !bearerSecret) {
      return c.json(
        {
          ok: false,
          code: 'AUTH_NOT_CONFIGURED',
          error: 'Wallet insights require a configured session, Bearer secret, or HMAC secret.',
        },
        503
      );
    }

    const nowSeconds = Math.floor(nowFn().getTime() / 1000);
    const authHeader = c.req.header('authorization');
    const sigHeader = readDepositHarnessSignature((name) => c.req.header(name));

    let store: HarnessStore;
    let workspaceId: string;
    let actorId: string;
    let customerId: string | undefined;
    let scope: HarnessScope;

    if (authHeader !== undefined) {
      if (!bearerSecret) {
        return c.json(
          { ok: false, code: 'UNAUTHORIZED', error: 'Bearer authentication is not configured.' },
          401
        );
      }
      store = await resolveStore(c.env);
      const verified = await verifyMcpGrant(store, authHeader, bearerSecret, nowSeconds, c.env);
      if (!verified.ok) {
        return c.json({ ok: false, code: 'UNAUTHORIZED', error: verified.reason }, verified.status);
      }
      if (verified.claims.toolsets && !verified.claims.toolsets.includes('wallet'))
        return c.json({ ok: false, code: 'INSUFFICIENT_SCOPE' }, 403);
      workspaceId = verified.claims.workspaceId;
      actorId = verified.claims.sub;
      customerId = verified.claims.sub;
      scope = verified.claims.scope;
    } else if (sigHeader) {
      const verification = await verifyInternalHmacRequest(
        serviceRequestPayload(c.req.raw, ''),
        sigHeader,
        c.env
      );
      if (!verification.ok) {
        return c.json(
          { ok: false, code: verification.code, error: verification.reason },
          verification.status
        );
      }
      ({ store, workspaceId, actorId, scope } = await signedMcpPrincipal(c.req.raw, c.env, true));
      customerId = actorId;
    } else if (walletCfg) {
      const cookieStore = await resolveStore(c.env);
      const cookieAuth = await authenticateWalletSessionCookie(c, walletCfg, {
        store: cookieStore,
        now: nowFn,
      });
      if (!cookieAuth.ok) {
        return c.json(
          { ok: false, code: 'UNAUTHORIZED', error: 'Authentication required' },
          cookieAuth.status
        );
      }
      store = cookieStore;
      workspaceId = cookieAuth.wallet.workspaceId;
      actorId = cookieAuth.wallet.customerId;
      customerId = cookieAuth.wallet.customerId;
      scope = 'personal';
    } else {
      return c.json({ ok: false, code: 'UNAUTHORIZED', error: 'Authentication required' }, 401);
    }

    const rawTz = c.req.query('tzOffsetMinutes');
    let tzOffsetMinutes = 0;
    if (rawTz !== undefined && rawTz.trim().length > 0) {
      if (!/^-?\d+$/.test(rawTz.trim())) {
        return c.json(
          {
            ok: false,
            code: 'INVALID_ARGS',
            error: 'tzOffsetMinutes must be an integer between -840 and 840.',
          },
          400
        );
      }
      const parsedTz = Number.parseInt(rawTz.trim(), 10);
      if (!Number.isSafeInteger(parsedTz) || parsedTz < -840 || parsedTz > 840) {
        return c.json(
          {
            ok: false,
            code: 'INVALID_ARGS',
            error: 'tzOffsetMinutes must be an integer between -840 and 840.',
          },
          400
        );
      }
      tzOffsetMinutes = parsedTz;
    }

    const rawFocus = c.req.query('focus')?.trim();
    let focus: WalletInsightsFocus = 'overview';
    if (rawFocus !== undefined && rawFocus.length > 0) {
      if (rawFocus !== 'overview' && rawFocus !== 'spending' && rawFocus !== 'savings') {
        return c.json(
          {
            ok: false,
            code: 'INVALID_ARGS',
            error: `Unsupported focus "${rawFocus}". Expected "overview", "spending", or "savings".`,
          },
          400
        );
      }
      focus = rawFocus;
    }

    const rawStrictUsd = c.req.query('strictUsd')?.trim().toLowerCase();
    let strictUsd = false;
    if (rawStrictUsd !== undefined && rawStrictUsd.length > 0) {
      if (rawStrictUsd !== 'true' && rawStrictUsd !== 'false') {
        return c.json(
          { ok: false, code: 'INVALID_ARGS', error: 'strictUsd must be "true" or "false".' },
          400
        );
      }
      strictUsd = rawStrictUsd === 'true';
    }

    const rawLocale = c.req.query('locale')?.trim();
    const locale = rawLocale && rawLocale.length <= 32 ? rawLocale : undefined;

    const providers = resolveCodeModeProviders(c.env);
    const liveRpc = providers.liveRpc ?? resolveLiveRpc(c.env);
    const raven = resolveRavenRuntime(c.env);
    const capabilities = buildUnifiedToolCapabilities({
      env: c.env,
      store,
      workspaceId,
      actorId,
      scope,
      channel: 'api',
    });

    const result = await readCustomerWalletInsights({
      store,
      workspaceId,
      actorId,
      customerId,
      scope,
      tzOffsetMinutes,
      focus,
      locale,
      strictUsd,
      savingsVaults: c.env?.STELLAR_SAVINGS_VAULTS ?? '',
      stellarNetwork: raven.stellarNetwork,
      sorobanRpcUrl: raven.sorobanRpcUrl,
      horizonUrl: raven.horizonUrl,
      arcRpcUrl: liveRpc === false ? undefined : providers.arcRpcUrl,
      goldskyEdgeApiKey: liveRpc === false ? undefined : providers.goldskyEdgeApiKey,
      liveRpc,
      stellarAdapter: deps?.stellarAdapter,
      fetchImpl: deps?.fetchImpl,
      fetchLiveFxRate: capabilities.fetchLiveFxRate,
      now: nowFn,
    });

    return c.json(result, 200);
  });

  app.post(
    '/v1/chat',
    defineApiHandler({ json: ChatBodySchema })(async (c, { json }) => {
      const store = await resolveStore(c.env);
      const trace = c.get('trace');
      const workspaceId = signedIdentity(json.workspaceId, c.req.header('x-workspace-id'));
      const actorId = signedIdentity(json.actorId, json.userId, c.req.header('x-actor-id'));
      const membership = (await store.listUserWorkspaces(actorId)).find(
        (m) => m.workspaceId === workspaceId
      );
      if (!membership) return c.json({ ok: false, code: 'WORKSPACE_ACCESS_DENIED' }, 403);
      const readOnly = membership.role === 'viewer' || json.readOnly === true;
      const message = (json.message ?? json.userText ?? '').trim();
      const channel: HarnessChannel = json.channel;
      const scope: HarnessScope = json.scope;
      const pasillo = resolvePasilloRuntime(store, c.env);
      const modelConfig = deps?.modelConfig ?? resolveModelConfigFromEnv(c.env);
      const raven = resolveRavenRuntime(c.env);

      const baseChatCtx = buildCanonicalToolContext({
        env: c.env,
        store,
        workspaceId,
        actorId,
        scope,
        channel,
        readOnly,
        locale: json.locale,
      });
      const { memoryBackend, personalWalletStore } = baseChatCtx;
      const codemodeBackend = turnBackend(baseChatCtx);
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
        readOnly,
        actorRole: membership.role,
        locale: json.locale,
        history: json.history,
        trace,
        codemodeBackend,
        walletPortfolioProvider: pasillo.walletPortfolioProvider,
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
          currency: membership.currency,
          ...(channel === 'web' && !result.injectionFlagged && result.walletSections?.length
            ? {
                walletSections: WALLET_SECTIONS.filter((name) =>
                  result.walletSections!.includes(name)
                ),
              }
            : {}),
          ...('provider' in result && typeof result.provider === 'string'
            ? { provider: result.provider }
            : {}),
          ...('model' in result && typeof result.model === 'string' ? { model: result.model } : {}),
          toolCalls: (result.toolCalls ?? []).flatMap((call) => {
            const meta = turnToolMetadata.safeParse(call);
            if (!meta.success) return [];
            const { output: raw, ...details } = meta.data;
            const spec = raw && typeof raw === 'object' && 'uiSpec' in raw ? raw.uiSpec : raw;
            const output =
              details.ok && isUiSpec(spec)
                ? {
                    version: spec.version,
                    title: spec.title,
                    subtitle: spec.subtitle,
                    blocks: spec.blocks,
                  }
                : undefined;
            return [{ ...details, args: {}, output }];
          }),
          stagedApprovals: (result.stagedApprovals ?? [])
            .filter((a) => a.workspaceId === workspaceId && a.createdByUserId === actorId)
            .map(
              ({
                id,
                actionType,
                summary,
                amountCents,
                currency,
                status,
                sourceChannel,
                expiresAt,
              }) => ({
                id,
                actionType,
                summary,
                amountCents,
                currency,
                status,
                sourceChannel,
                expiresAt,
              })
            ),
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
    const secret = bearerSigningKey(c.env);
    if (!secret) {
      return c.json(
        {
          ok: false,
          code: 'PROVIDER_NOT_CONFIGURED',
          error: 'AUTH_SESSION_SECRET is required to issue MCP tokens.',
          missingEnvVars: ['AUTH_SESSION_SECRET'],
        },
        503
      );
    }

    const rawBody = await c.req.text();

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
    const workspaceId = signedIdentity(json.workspaceId, c.req.header('x-workspace-id'));
    const workspace = await store.getWorkspace(workspaceId);
    if (!workspace) {
      return c.json({ ok: false, error: 'Workspace not found' }, 404);
    }

    const actorId = signedIdentity(json.sub, json.actorId, json.userId, c.req.header('x-actor-id'));
    const rawScope = c.req.header('x-harness-scope');
    if (rawScope && json.scope && rawScope !== json.scope)
      return c.json({ ok: false, code: 'IDENTITY_CONFLICT' }, 403);
    const scope = json.scope ?? rawScope ?? 'workspace';
    if (scope !== 'workspace' && scope !== 'personal')
      return c.json({ ok: false, code: 'INVALID_SCOPE' }, 400);
    const result = await issueMcpGrant(
      store,
      {
        sub: actorId,
        workspaceId,
        scope,
        readOnly: json.readOnly,
        toolsets: json.toolsets,
        ttlSeconds: json.ttlSeconds,
        jti: json.jti,
      },
      secret,
      Math.floor(nowFn().getTime() / 1000),
      c.env
    );
    if (!result.ok) return c.json({ ok: false, code: result.code }, result.status);
    const { issued, jti } = result;
    const { sub } = issued.claims;
    c.env?.[walletChanges]?.customer(sub);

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

  app.delete('/v1/mcp/token', async (c) => {
    const body = RevokeMcpTokenBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ ok: false, code: 'INVALID_TOKEN_ID' }, 400);
    const store = await resolveStore(c.env);
    const workspaceId = signedIdentity(c.req.header('x-workspace-id'));
    const actorId = signedIdentity(c.req.header('x-actor-id'));
    const scope = c.req.header('x-harness-scope');
    if (scope !== 'workspace' && scope !== 'personal')
      return c.json({ ok: false, code: 'INVALID_SCOPE' }, 400);
    const access = await mcpAccess(store, { workspaceId, actorId, scope }, c.env);
    if (!access) return c.json({ ok: false, code: 'WORKSPACE_ACCESS_DENIED' }, 403);
    const { jti } = body.data;
    const now = Math.floor(nowFn().getTime() / 1000);
    const revoked = await store.revokeMcpToken(jti, workspaceId, access.actorId, now);
    if (!revoked) return c.json({ ok: false, code: 'MCP_TOKEN_NOT_FOUND' }, 404);
    c.env?.[walletChanges]?.customer(access.actorId);
    await store.recordAuditEvent({
      workspaceId,
      actorUserId: access.actorId,
      category: 'mcp',
      action: 'mcp.token_revoked',
      targetType: 'mcp_bearer_token',
      targetId: jti,
      metadata: {},
    });
    return c.json({ ok: true, revoked: true });
  });

  app.get('/v1/receipts/:receiptFile', async (c) =>
    renderSavedReceipt({
      file: c.req.param('receiptFile'),
      store: await resolveStore(c.env),
      now: nowFn(),
      grant: c.req.query('grant'),
      secret: c.env?.APPROVAL_CONTINUATION_SECRET?.trim() || resolveMcpTokenSecret(c.env),
    })
  );

  app.post('/v1/internal/notifications/settlement', async (c) => {
    const rawBody = await c.req.text();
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
    const settlement = parsed.data.settlementId
      ? await store.getRemittanceSettlement(parsed.data.settlementId)
      : await store.getRemittanceSettlementByReference(parsed.data.referenceCode!);
    if (!settlement) return c.json({ ok: false, code: 'NOT_FOUND' }, 404);
    const proof = await confirmedReceipt(store, settlement);
    if (!proof) return c.json({ ok: false, code: 'UNCONFIRMED_SETTLEMENT' }, 409);
    if (proof.origin === 'approval') {
      if (proof.whatsappReceipt?.ok === true) return c.json({ ok: true, duplicate: true });
      return c.json(
        {
          ok: false,
          code: proof.whatsappReceipt?.pending ? 'RECEIPT_PENDING' : 'DELIVERY_UNCONFIRMED',
        },
        409
      );
    }
    const { network: settlementNetwork, txHash, wallet } = proof;
    if (!wallet.whatsappUserId) return c.json({ ok: false, code: 'WHATSAPP_UNAVAILABLE' }, 503);
    const receiptState = settlement.metadata['whatsappNotice'];
    if (receiptState === 'skipped') return c.json({ ok: true, accepted: false, duplicate: true });
    if (
      typeof receiptState === 'string' &&
      ['accepted', 'sent', 'delivered', 'read'].includes(receiptState)
    )
      return c.json({ ok: true, duplicate: true });
    if (receiptState !== undefined && receiptState !== 'retryable')
      return c.json({ ok: false, code: 'DELIVERY_UNCONFIRMED' }, 409);
    const sendCurrency = settlement.sendCurrency;
    const parsedFxRate = Number(settlement.fxRate);
    const fxOverride =
      sendCurrency === 'EUR' && settlement.receiveCurrency === 'USD'
        ? {
            amountUsdCents: Math.round(settlement.sendAmountCents * parsedFxRate),
            fxRateMicros: Math.round(parsedFxRate * 1_000_000),
            fxSource: 'settlement_quote' as const,
          }
        : {};
    const occurredAtMs = Date.parse(settlement.updatedAt);
    await recordProtocolCashflowEvent({
      store,
      customerId: settlement.customerId,
      workspaceId: settlement.workspaceId,
      network: settlementNetwork,
      txHash,
      direction: 'outflow',
      kind: 'spending_outflow',
      category: 'remittance',
      provenance: 'remittance_settlement',
      asset: sendCurrency === 'EUR' ? 'EURC' : 'USDC',
      currency: sendCurrency,
      amountDisplayCents: settlement.sendAmountCents,
      ...fxOverride,
      counterpartyLabel:
        typeof settlement.metadata['recipientName'] === 'string'
          ? settlement.metadata['recipientName']
          : null,
      referenceId: settlement.settlementId,
      occurredAtMs,
      nowIso: nowFn().toISOString(),
    });

    const adapterConfig = resolveAdapterConfig(c.env);
    if (!adapterConfig.whatsappAccessToken || !adapterConfig.whatsappPhoneNumberId)
      return c.json({ ok: false, code: 'WHATSAPP_UNAVAILABLE' }, 503);
    const attemptId = crypto.randomUUID();
    const callbackData = await receiptCallback(
      c.env?.APPROVAL_CONTINUATION_SECRET?.trim() || resolveMcpTokenSecret(c.env),
      adapterConfig.whatsappPhoneNumberId,
      wallet.whatsappUserId,
      { kind: 'settlement', id: settlement.settlementId, attempt: attemptId }
    );
    const claimed = await store.updateRemittanceSettlement(settlement.settlementId, {
      expected: settlement,
      updatedAt: settlement.updatedAt,
      metadata: {
        ...settlement.metadata,
        whatsappNotice: 'sending',
        whatsappReceipt: { attemptId },
      },
    });
    if (!claimed) return c.json({ ok: false, code: 'SETTLEMENT_CHANGED' }, 409);
    const result = await deliverSettlementReceiptNotification({
      callbackData,
      receiptTemplate: c.env?.WHATSAPP_RECEIPT_TEMPLATE,
      expectedRecipient: wallet.whatsappUserId,
      store,
      settlement,
      adapterConfig,
      receiptSecret: c.env?.APPROVAL_CONTINUATION_SECRET?.trim() || resolveMcpTokenSecret(c.env),
      now: nowFn(),
      receiptPublicBaseUrl: resolveAppBaseUrl(c.env),
      qualifyReferralRewardCents: configuredReferralReward(c.env?.REFERRAL_REWARD_CENTS),
      ...(deps?.sendWhatsAppImageImpl ? { sendWhatsAppImageImpl: deps.sendWhatsAppImageImpl } : {}),
      ...(deps?.sendWhatsAppTemplateImpl
        ? { sendWhatsAppTemplateImpl: deps.sendWhatsAppTemplateImpl }
        : {}),
      ...(deps?.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    });

    await store.updateRemittanceSettlement(settlement.settlementId, {
      expected: claimed,
      updatedAt: claimed.updatedAt,
      metadata: {
        ...claimed.metadata,
        whatsappNotice:
          result.error === 'RECEIPTS_OFF'
            ? 'skipped'
            : result.accepted
              ? 'accepted'
              : result.error === UNCONFIRMED_RECEIPT
                ? 'unconfirmed'
                : result.retryable
                  ? 'retryable'
                  : 'failed',
        whatsappReceipt:
          result.error === 'RECEIPTS_OFF'
            ? { skipped: true }
            : {
                attemptId,
                ok: result.accepted,
                ...(result.messageId
                  ? { messageHash: await hashSecretToken(result.messageId) }
                  : {}),
              },
      },
    });
    return c.json(
      { ...result },
      result.ok ? 200 : result.error === 'WHATSAPP_TEMPLATE_UNAVAILABLE' ? 503 : 502
    );
  });

  app.get(
    '/v1/audit',
    defineApiHandler({ query: AuditQuerySchema })(async (c, { query }) => {
      const store = await resolveStore(c.env);
      const workspaceId = signedIdentity(query.workspaceId, c.req.header('x-workspace-id'));
      const events = await store.listAuditEvents(workspaceId, query.limit ?? 50);
      return c.json({ ok: true, workspaceId, events, count: events.length }, 200);
    })
  );

  async function verifyInternalHmacRequest(
    rawBody: string,
    signatureHeader: string | undefined,
    env: ApiWorkerEnv | undefined
  ): Promise<
    | { readonly ok: true }
    | {
        readonly ok: false;
        readonly status: 401 | 503;
        readonly code: 'UNAUTHORIZED' | 'HMAC_NOT_CONFIGURED';
        readonly reason: string;
      }
  > {
    const secret = resolveHmacSecret(env);
    if (!secret) {
      return {
        ok: false,
        status: 503,
        code: 'HMAC_NOT_CONFIGURED',
        reason: 'HARNESS_HMAC_SECRET is not configured.',
      };
    }
    const verified = await verifyHmacPayload(rawBody, signatureHeader, secret, {
      nowSeconds: Math.floor(nowFn().getTime() / 1000),
    });
    if (!verified.ok) {
      return {
        ok: false,
        status: 401,
        code: 'UNAUTHORIZED',
        reason: verified.reason,
      };
    }
    return { ok: true };
  }

  function publicDeposit(deposit: NonNullable<ProcessInboundDepositNotificationResult['deposit']>) {
    const { whatsappAttempt: _attempt, notifiedAt, ...record } = deposit;
    return { ...record, notifiedAt: notifiedAt?.startsWith('lease:') ? null : notifiedAt };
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
        const wallet = await store.getCustomerWalletByAddress(
          event.recipientAddress,
          event.network
        );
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
          recipientAddress: event.recipientAddress,
          source: event.source,
          locale: wallet.locale ?? 'es',
          adapterConfig,
          walletPortfolioProvider,
          paidFor: splitPayment(store, env, wallet, event),
          activityTemplate: env?.WHATSAPP_ACTIVITY_TEMPLATE,
          callbackSecret: env?.APPROVAL_CONTINUATION_SECRET?.trim() || resolveMcpTokenSecret(env),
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
      } else if (outcome.result.reason === 'receipts_off') {
        ignored += 1;
      } else if (outcome.result.duplicate) {
        duplicates += 1;
      } else {
        failed += 1;
      }
    }

    return { processed, notified, duplicates, ignored, failed, results };
  }

  async function verifyGoldskyOrHmacRequest(
    provider: 'goldsky' | 'stellar',
    rawBody: string,
    getHeader: (name: string) => string | undefined,
    env: ApiWorkerEnv | undefined
  ): Promise<
    | { readonly ok: true }
    | {
        readonly ok: false;
        readonly status: 401 | 503;
        readonly code: 'UNAUTHORIZED' | 'HMAC_NOT_CONFIGURED';
        readonly reason: string;
      }
  > {
    const configuredSecret =
      provider === 'stellar'
        ? readEnvValue(env, 'STELLAR_WEBHOOK_SECRET')
        : (readEnvValue(env, 'GOLDSKY_WEBHOOK_SECRET') ??
          (env?.ENVIRONMENT === 'production'
            ? undefined
            : readEnvValue(env, 'STELLAR_WEBHOOK_SECRET')));
    const providedSecret =
      getHeader('x-webhook-secret') ??
      getHeader('x-goldsky-secret') ??
      getHeader('goldsky-webhook-secret');
    if (
      configuredSecret &&
      providedSecret &&
      constantTimeEqualSecret(providedSecret.trim(), configuredSecret)
    ) {
      return { ok: true };
    }

    const sigHeader = readDepositHarnessSignature(getHeader);
    if (sigHeader && env?.ENVIRONMENT !== 'production') {
      return verifyInternalHmacRequest(rawBody, sigHeader, env);
    }

    if (!configuredSecret && (!resolveHmacSecret(env) || env?.ENVIRONMENT === 'production')) {
      return {
        ok: false,
        status: 503,
        code: 'HMAC_NOT_CONFIGURED',
        reason: 'No authentication secret configured for this event source.',
      };
    }

    return {
      ok: false,
      status: 401,
      code: 'UNAUTHORIZED',
      reason: 'unauthorized',
    };
  }

  function receiptHandlers(env?: ApiWorkerEnv) {
    return {
      async onTransfer(event: ConfirmedWalletTransfer) {
        await approvalRoutes.onConfirmedTransfer(event, env);
        await merchant.onTransfer(event, env);
        await ramp.onTransfer(event, env);
        await treasury.onTransfer(event, env);
        await fxRoutes.onTransfer({ ...event, env });
      },
      async onRemoval(event: WalletTransferRemoval) {
        await approvalRoutes.onTransferRemoval(event, env);
        await ramp.onRemoval(event, env);
        await treasury.onRemoval(event, env);
        await fxRoutes.onTransfer({ ...event, removed: true, env });
      },
    };
  }

  /** Files the transfers of a push, or of a transaction that this server looked up by itself. */
  async function recordTransfers(
    payload: unknown,
    provider: 'goldsky' | 'stellar',
    env: ApiWorkerEnv | undefined
  ) {
    const store = await resolveStore(env);
    let summary: Awaited<ReturnType<typeof processExternalDepositBatch>> | undefined;
    const processBatch =
      provider === 'stellar'
        ? processStellarSacCashflowWebhookBatch
        : processGoldskyCashflowWebhookBatch;
    const cashflow = await processBatch({
      payload,
      defaultNetwork: configuredStellarNetwork(env),
      acceptsNetwork: (network) => activeNetwork(env, network),
      store,
      now: nowFn,
      ...receiptHandlers(env),
      async onSurvivingReceipt(event) {
        await approvalRoutes.onTransactionFinality(
          { ...event, status: 'confirmed', projectionOnly: true },
          env
        );
      },
      async onDeposits(events) {
        const active = await filterActiveDepositNotifications(store, events);
        summary = await processExternalDepositBatch(active, store, env);
        for (const { reason, delivery } of summary.results) {
          const retry =
            delivery &&
            !delivery.ok &&
            (delivery.classification?.retryable ??
              (delivery.status === 0 ||
                delivery.status === 408 ||
                delivery.status === 429 ||
                delivery.status >= 500));
          const code =
            reason === 'fx_submission_pending'
              ? 'FX_SUBMISSION_PENDING'
              : retry
                ? 'DEPOSIT_DELIVERY_RETRY'
                : null;
          if (code)
            throw new HTTPException(503, {
              message: code,
              res: Response.json({ ok: false, code }, { status: 503 }),
            });
        }
      },
    });
    if (!summary) throw new HTTPException(503, { message: 'Deposit processing unavailable' });
    return { summary, cashflow };
  }

  function chainWebhook(provider: 'goldsky' | 'stellar') {
    return defineApiHandler(async (c) => {
      const rawBody = await c.req.text();
      const auth = await verifyGoldskyOrHmacRequest(
        provider,
        rawBody,
        (name) => c.req.header(name),
        c.env
      );
      if (!auth.ok) return c.json({ ok: false, code: auth.code, error: auth.reason }, auth.status);
      let payload: unknown;
      try {
        payload = JSON.parse(rawBody);
      } catch {
        return c.json({ ok: false, error: 'Invalid JSON body' }, 400);
      }
      if (!payload || typeof payload !== 'object')
        return c.json({ ok: false, error: 'Expected a webhook event or batch.' }, 400);
      const store = await resolveStore(c.env);
      const stellar = provider === 'stellar';
      const defaultNetwork = configuredStellarNetwork(c.env);
      if (Array.isArray(payload) && payload.some(isStellarTransactionRow))
        return c.json({ ok: false, code: 'EXPECTED_SINGLE_STELLAR_RECEIPT' }, 400);
      if (isStellarTransactionRow(payload)) {
        if (!stellar) return c.json({ ok: false, code: 'UNEXPECTED_STELLAR_RECEIPT' }, 400);
        const push = await readStellarReceipt(payload, {
          store,
          network: defaultNetwork,
          accounts: c.env?.STELLAR_RECEIPT_ACCOUNTS,
          horizonUrl: c.env?.STELLAR_HORIZON_URL,
          fetchImpl: deps?.fetchImpl,
        });
        if (push.kind === 'error') return c.json({ ok: false, code: push.code }, push.status);
        if (push.kind === 'ignored') return c.json({ ok: true, ignored: true });
        if (push.kind === 'receipt') {
          await approvalRoutes.onTransactionFinality(push.event, c.env);
          return c.json({ ok: true });
        }
        const { network, txHash, blockHash, blockOrLedger } = push.location;
        payload = { network, txHash, ledgerHash: blockHash, ledger: blockOrLedger, removed: true };
      }
      const { summary, cashflow } = await recordTransfers(payload, provider, c.env);
      const results = summary.results.map(({ deposit, notified, duplicate, reason }) => ({
        notified,
        duplicate,
        reason,
        deposit: deposit && {
          network: deposit.network,
          txHash: deposit.txHash,
          logIndex: deposit.logIndex,
          asset: deposit.asset,
          currency: deposit.currency,
          amountDisplayCents: deposit.amountDisplayCents,
          source: deposit.source,
        },
      }));
      return c.json({ ok: true, ...summary, results, cashflow }, 200);
    });
  }

  app.post('/v1/webhooks/stellar-events', chainWebhook('stellar'));
  app.post('/v1/webhooks/goldsky', chainWebhook('goldsky'));
  app.post('/v1/webhooks/transactions', async (c) => {
    const secret = c.env?.TRANSACTION_RECEIPT_SECRET?.trim();
    if (!secret) return c.json({ ok: false, code: 'RECEIPT_SECRET_NOT_CONFIGURED' }, 503);
    const body = await c.req.text();
    if (body.length > 144_096) return c.json({ ok: false, code: 'RECEIPT_TOO_LARGE' }, 413);
    const signature = readDepositHarnessSignature((name) => c.req.header(name));
    if (
      !signature ||
      !(
        await verifyHmacPayload(serviceRequestPayload(c.req.raw, body), signature, secret, {
          nowSeconds: Math.floor(nowFn().getTime() / 1000),
        })
      ).ok
    )
      return c.json({ ok: false, code: 'UNAUTHORIZED' }, 401);
    const parsed = finalityMessage.safeParse(
      await Promise.resolve()
        .then(() => JSON.parse(body))
        .catch(() => null)
    );
    if (!parsed.success) return c.json({ ok: false, code: 'INVALID_RECEIPT' }, 400);
    if (!activeNetwork(c.env, parsed.data.network))
      return c.json({ ok: false, code: 'NETWORK_MISMATCH' }, 409);
    await approvalRoutes.onTransactionFinality(parsed.data, c.env);
    return c.json({ ok: true });
  });

  app.post('/v1/webhooks/deposits', async (c) => {
    const rawBody = await c.req.text();
    const verification = await verifyInternalHmacRequest(
      serviceRequestPayload(c.req.raw, rawBody),
      readDepositHarnessSignature((name) => c.req.header(name)),
      c.env
    );
    if (!verification.ok) {
      return c.json(
        { ok: false, code: verification.code, error: verification.reason },
        verification.status
      );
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

    const {
      customerId,
      whatsappUserId,
      address,
      network,
      asset,
      amountMinor,
      amountCents,
      senderAddress,
      txHash,
      logIndex = 0,
      locale,
    } = parsed.data;
    const receiver = network.startsWith('arc-')
      ? deployedArcAddress(wallet)
      : wallet.stellarAddress;
    const addressKey = (value: string) =>
      network.startsWith('arc-') ? value.toLowerCase() : value;
    if (
      !activeNetwork(c.env, network) ||
      !receiver ||
      (customerId && customerId !== wallet.customerId) ||
      (whatsappUserId && whatsappUserId !== wallet.whatsappUserId) ||
      (address && addressKey(address) !== addressKey(receiver))
    ) {
      return c.json({ ok: false, code: 'DEPOSIT_OWNER_MISMATCH' }, 409);
    }
    const rows = await store.listWalletCashflowByTransaction({
      customerId: wallet.customerId,
      workspaceId: wallet.workspaceId,
      network,
      txHash,
      logIndex,
    });
    const credit = rows.find(isNotifiableDeposit);
    if (
      !credit ||
      credit.asset !== asset ||
      (amountMinor !== undefined && credit.amountMinor !== amountMinor) ||
      (amountCents !== undefined && credit.amountDisplayCents !== amountCents) ||
      (senderAddress !== undefined && senderAddress !== credit.counterpartyAddress)
    ) {
      return c.json({ ok: false, code: 'CONFIRMED_DEPOSIT_REQUIRED' }, 409);
    }
    const result = await processInboundDepositNotification({
      store,
      wallet,
      network,
      recipientAddress: receiver,
      asset: credit.asset,
      amountMinor: credit.amountMinor,
      amountDisplayCents: credit.amountDisplayCents,
      currency: credit.currency,
      txHash: credit.txHash,
      logIndex,
      senderAddress: credit.counterpartyAddress,
      source: 'webhook',
      locale: locale ?? wallet.locale ?? undefined,
      adapterConfig: resolveAdapterConfig(c.env),
      walletPortfolioProvider: resolveWalletPortfolioProvider(store, c.env),
      paidFor: splitPayment(store, c.env, wallet, credit),
      activityTemplate: c.env?.WHATSAPP_ACTIVITY_TEMPLATE,
      callbackSecret: c.env?.APPROVAL_CONTINUATION_SECRET?.trim() || resolveMcpTokenSecret(c.env),
      sendWhatsAppReceiptImpl: deps?.sendWhatsAppReceiptImpl,
      fetchImpl: deps?.fetchImpl,
      now: nowFn,
    });

    if (result.reason === 'fx_submission_pending')
      return c.json({ ok: false, code: 'FX_SUBMISSION_PENDING' }, 503);
    return c.json(
      {
        ok: true,
        deposit: result.deposit && publicDeposit(result.deposit),
        duplicate: result.duplicate,
        notified: result.notified,
        ...(result.reason ? { reason: result.reason } : {}),
        ...(result.delivery
          ? { delivery: { ok: result.delivery.ok, status: result.delivery.status } }
          : {}),
      },
      200
    );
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
          deposits: deposits.map(publicDeposit),
          count: deposits.length,
        },
        200
      );
    })
  );

  app.post('/internal/codemode/search', async (c) => {
    const rawBody = await c.req.text();

    let rawJson: unknown;
    try {
      rawJson = rawBody ? JSON.parse(rawBody) : {};
    } catch {
      return c.json({ success: false, ok: false, error: 'Invalid JSON body' }, 400);
    }

    const parsed = parseCodeModeSearch(rawJson);
    if (!parsed.ok) {
      return c.json({ success: false, ok: false, error: parsed.error }, parsed.status);
    }

    const { readOnly } = await signedMcpPrincipal(c.req.raw, c.env, parsed.data.readOnly);
    const tools = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, { ...parsed.data, readOnly });
    const trace = c.get('trace');
    return c.json({ success: true, ok: true, data: { tools }, tools, traceId: trace.traceId }, 200);
  });

  app.post('/internal/codemode/execute', async (c) => {
    const rawBody = await c.req.text();

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(rawBody);
    } catch {
      return c.json({ success: false, ok: false, error: 'Invalid JSON body' }, 400);
    }

    const parsed = parseCodeModeExecution(rawJson);
    if (!parsed.ok) {
      return c.json({ success: false, ok: false, error: parsed.error }, parsed.status);
    }

    const trace = c.get('trace');
    const ctx = buildCanonicalToolContext({
      env: c.env,
      ...(await signedMcpPrincipal(c.req.raw, c.env, parsed.data.readOnly)),
      channel: 'mcp',
    });

    try {
      const data = await executeCanonicalTool(ctx, parsed.data.tool, parsed.data.args);
      return c.json({ success: true, ok: true, data, traceId: trace.traceId }, 200);
    } catch (err) {
      if (isToolExecutionError(err)) {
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
      if (isProviderNotConfiguredError(err)) {
        return c.json(
          {
            success: false,
            ok: false,
            error: {
              code: 'PROVIDER_NOT_CONFIGURED',
              message: err.message,
              provider: err.provider,
              missingEnvVars: [...err.missingEnvVars],
            },
          },
          503
        );
      }
      throw err;
    }
  });

  app.post('/internal/codemode/execute-batch', async (c) => {
    const rawBody = await c.req.text();

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(rawBody);
    } catch {
      return c.json({ success: false, ok: false, error: 'Invalid JSON body' }, 400);
    }

    const parsed = parseCodeModeBatch(rawJson);
    if (!parsed.ok) {
      return c.json({ success: false, ok: false, error: parsed.error }, parsed.status);
    }

    const trace = c.get('trace');
    const ctx = buildCanonicalToolContext({
      env: c.env,
      ...(await signedMcpPrincipal(c.req.raw, c.env, parsed.data.readOnly)),
      channel: 'mcp',
    });

    const results = await Promise.all(
      parsed.data.calls.map(async (call) => {
        try {
          const data = await executeCanonicalTool(ctx, call.tool, call.args);
          return { tool: call.tool, ok: true, data };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const code = isToolExecutionError(err)
            ? err.code
            : isProviderNotConfiguredError(err)
              ? 'PROVIDER_NOT_CONFIGURED'
              : 'TOOL_ERROR';
          const details = isToolExecutionError(err)
            ? err.details
            : isProviderNotConfiguredError(err)
              ? { provider: err.provider, missingEnvVars: [...err.missingEnvVars] }
              : undefined;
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

  app.on('POST', ['/internal/alerts/evaluate', '/v1/webhooks/fx-rates'], async (c) => {
    const adapterConfig = resolveAdapterConfig(c.env);
    const config = fxAlertConfig(c.env, adapterConfig, resolveHmacSecret(c.env));
    if (!config) return c.json({ ok: false, code: 'PROVIDER_NOT_CONFIGURED' }, 503);
    const partner = c.req.path === '/v1/webhooks/fx-rates';
    const now = nowFn();
    if (partner) {
      const raw = await c.req.text();
      if (raw.length > 4096) return c.json({ ok: false, code: 'INVALID_RATE_EVENT' }, 400);
      const auth = await verifyHmacPayload(
        raw,
        c.req.header(HARNESS_SIGNATURE_HEADER),
        config.secret,
        {
          nowSeconds: Math.floor(now.getTime() / 1000),
        }
      );
      if (!auth.ok) return c.json({ ok: false, code: 'UNAUTHORIZED' }, 401);
    }
    const price = readRateEvent(await c.req.json().catch(() => null), config, now);
    if (!price) return c.json({ ok: false, code: 'INVALID_RATE_EVENT' }, 400);
    const result = await evaluateActiveFxRateAlerts({
      store: await resolveStore(c.env),
      config,
      price,
      sendWhatsAppTemplateImpl: deps?.sendWhatsAppTemplateImpl,
      fetchImpl: deps?.fetchImpl,
      now: () => now,
    });
    return c.json(partner ? { ok: true } : result, 200);
  });

  return Object.assign(app, {
    async runPaymentCheck(payment: WatchedPayment, armedAt: number, env: ApiWorkerEnv) {
      const changes = env.WALLET_EVENTS && new WalletChanges(env.WALLET_EVENTS);
      try {
        return await approvalRoutes.checkPayment(payment, armedAt, {
          ...env,
          [walletChanges]: changes,
        } as ApiWorkerEnv);
      } finally {
        await changes?.publish();
      }
    },
  });
}

export type ApiAppType = ReturnType<typeof createApiApp>;
