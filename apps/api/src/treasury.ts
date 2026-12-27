import { minorUnitsToDecimal } from './fx/stablefx/providers';
import { workerStore } from './worker-store';
import {
  authorizedTreasuryTerms,
  axelarGasLimit,
  layerZeroQuoteEndpoint,
  configuredTreasuryRoutes,
  submitTreasuryTransfer,
  treasuryRoute,
  treasuryTermsHash,
  treasuryApprovalPayload,
  type TreasuryTerms,
} from './treasury-submission';
import { approvalOrigin as resolveApprovalOrigin } from './public-origin';
import { sealValue } from './approval/finality';
import {
  createMemoryHarnessStore,
  type D1DatabaseLike,
  canManageTreasury,
  effectiveTreasuryDailySpentUsdCents,
  effectiveTreasuryWeeklySpentUsdCents,
  type HarnessStore,
  hashSecretToken,
  type PendingApprovalRecord,
  type TreasuryBridgeRailDb,
  type TreasuryPolicyStoreRecord,
  type TreasuryTransferStatusDb,
  type TreasuryTransferStoreRecord,
} from '@stellar-whatsapp/db';
import {
  buildCanonicalHmacEnvelope,
  canonicalizeJsonValue,
  HARNESS_SIGNATURE_HEADER,
  verifyHmacPayload,
} from '@stellar-whatsapp/harness';
import {
  buildTreasuryApprovalUiSpec,
  buildTreasuryQuoteUiSpec,
  buildTreasuryStatusUiSpec,
  buildTreasuryTrackUiSpec,
  formatTreasuryWhatsAppCard,
  isProviderNotConfiguredError,
  ProviderNotConfiguredError,
  ToolExecutionError,
  type ToolExecutorCapabilities,
  TREASURY_PLAN_UI_RESOURCE_URI,
  type TreasuryPolicyChangeRow,
  type TreasuryRailReadinessView,
} from '@stellar-whatsapp/intelligence';
import {
  type AxelarPolicyCheck,
  buildCctpForwarderHookData,
  type Bytes32Hex,
  type CanonicalTransferIntent,
  canTransitionTreasuryTransferStatus,
  type CctpPolicyCheck,
  computeIntentHash,
  contractStrkeyToBytes32,
  decodeCctpForwarderHookData,
  encodeLayerZeroPeerBytes32,
  evaluateTreasuryPolicy,
  isBytes32Hex,
  isPolicyLooseningChange,
  type LayerZeroPolicyCheck,
  normalizeTreasuryAddress,
  type PasskeyAssertionProof,
  type PreparedTransaction,
  scaleTokenDecimals,
  selectTreasuryBridgeRail,
  toUtcDay,
  toUtcIsoWeek,
  TREASURY_ASSET_SYMBOLS,
  TREASURY_BRIDGE_RAILS,
  TREASURY_CHAIN_IDS,
  TREASURY_CHAIN_REGISTRY,
  TREASURY_TRANSFER_STATUSES,
  type TreasuryAssetSymbol,
  type TreasuryBridgeRail,
  type TreasuryChainId,
  type TreasuryChainSpec,
  type TreasuryEnvironment,
  type TreasuryPolicyConfig,
  type TreasuryPolicyDecision,
  type TreasuryPolicyDenialCode,
  type TreasuryTransferMode,
  type TreasuryTransferStatus,
  validateAxelarChainId,
  verifyPasskeyAssertionForIntent,
} from '@stellar-whatsapp/wallet-core';
import {
  assertSafeStellarHttpsUrl,
  fetchSafeStellarHttps,
  getStellarNetworkContracts,
  type StellarNetwork,
} from '@stellar-whatsapp/wallet-stellar';
import { type Context, Hono } from 'hono';
import type { BlankSchema, Schema } from 'hono/types';
import { z } from 'zod';
import { assertFiatCustomerCopy, type ParsedApprovalSession } from './approval/pages';
import { applyTreasuryEvent, treasuryWebhook, walletTreasuryEvent } from './treasury-receipts';
import type { ConfirmedWalletTransfer, WalletTransferRemoval } from './cashflow';
import { verifyMcpGrant } from './mcp/grants';

export interface TreasuryWorkerEnv {
  readonly TREASURY_ROUTES?: string;
  readonly TREASURY_WEBHOOK_SECRET?: string;
  readonly TREASURY_SOURCE_SUBMITTER?: { fetch(request: Request): Promise<Response> };
  readonly DB?: D1DatabaseLike;
  readonly ENVIRONMENT?: string;
  readonly HARNESS_HMAC_SECRET?: string;
  readonly APPROVAL_CONTINUATION_SECRET?: string;
  readonly AUTH_SESSION_SECRET?: string;
  readonly APPROVAL_ORIGIN?: string;
  readonly APPROVAL_PUBLIC_URL?: string;
  readonly NEXT_PUBLIC_APP_URL?: string;
  readonly STELLAR_NETWORK?: string;
  readonly STELLAR_LIVE_RPC?: string;
  readonly STELLAR_SOROBAN_RPC_URL?: string;
  readonly STELLAR_HORIZON_URL?: string;
  readonly IRIS_API_BASE_URL?: string;
  readonly LAYERZERO_METADATA_URL?: string;
  readonly LAYERZERO_SCAN_URL?: string;
  readonly AXELAR_GMP_API_URL?: string;
  readonly AXELAR_GAS_LIMITS?: string;
  readonly AXELAR_STELLAR_TESTNET_CHAIN_ID?: string;
}

export interface TreasuryHealthPayload {
  readonly ok: true;
  readonly service: 'stellar-whatsapp-treasury';
  readonly rails: readonly TreasuryBridgeRail[];
  readonly passkeyRequired: true;
}

export interface TreasurySourceSubmitResult {
  readonly status?: 'submitted' | 'confirmed' | 'failed';
  readonly logIndex?: number;
  readonly blockHash?: string | null;
  readonly sourceTxHash: string;
  readonly externalMessageId?: string | null;
  readonly blockOrLedger?: number | null;
}

export type TreasurySourceSubmitter = (input: {
  readonly termsHash: string;
  readonly intentHash: string;
  readonly approvalId: string;
  readonly approvalIntentId: string;
  readonly transfer: TreasuryTransferStoreRecord;
  readonly policy: TreasuryPolicyStoreRecord;
  readonly env?: TreasuryWorkerEnv;
  readonly now: Date;
}) => Promise<TreasurySourceSubmitResult>;

export interface MountTreasuryRoutesOptions {
  readonly store?: HarnessStore;
  readonly resolveStore?: (env?: TreasuryWorkerEnv) => Promise<HarnessStore> | HarnessStore;
  readonly hmacSecret?: string;
  readonly authSessionSecret?: string;
  readonly approvalPublicUrl?: string;
  readonly submitTreasurySourceImpl?: TreasurySourceSubmitter;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => Date;
  readonly skipSharedRoutes?: boolean;
}

export type CreateTreasuryAppOptions = MountTreasuryRoutesOptions;

export interface TreasuryRequestAuthContext {
  readonly workspaceId: string;
  readonly actorId: string;
  readonly readOnly: boolean;
  readonly authKind: 'bearer' | 'hmac';
}

export type VerifyTreasuryRequestAuthResult =
  | { readonly ok: true; readonly auth: TreasuryRequestAuthContext }
  | {
      readonly ok: false;
      readonly status: 401 | 403 | 503;
      readonly code:
        | 'FORBIDDEN'
        | 'TREASURY_AUTH_NOT_CONFIGURED'
        | 'UNAUTHORIZED'
        | 'WORKSPACE_SCOPE_MISMATCH'
        | 'READ_ONLY_TOKEN';
      readonly error: string;
    };

export interface TreasuryLiveQuoteResult {
  readonly quoteId: string;
  readonly executionAvailable?: boolean;
  readonly selectedRail: TreasuryBridgeRail;
  readonly mode: TreasuryTransferMode;
  readonly sourceChain: TreasuryChainId;
  readonly destinationChain: TreasuryChainId;
  readonly asset: TreasuryAssetSymbol;
  readonly sourceAddress: string;
  readonly destinationAddress: string;
  readonly isOwnTreasuryDestination: boolean;
  readonly amountSourceMinor: string;
  readonly expectedDestinationMinor: string;
  readonly dustRetainedSourceMinor: string;
  readonly amountUsdCents: number;
  readonly bridgeFeeUsdCents: number;
  readonly slippageBps: number;
  readonly nativeGasFeeStroopsOrWei: string | null;
  readonly estimatedSeconds: number | null;
  readonly expiresAt: string;
  readonly warnings: readonly string[];
  readonly preparedPayload: Record<string, unknown>;
  readonly railDetails: Record<string, unknown>;
  readonly cctpCheck?: CctpPolicyCheck;
  readonly layerZeroCheck?: LayerZeroPolicyCheck;
  readonly axelarCheck?: AxelarPolicyCheck;
}

export interface TreasuryLiveTrackResult {
  readonly status: TreasuryTransferStatus;
  readonly destinationTxHash: string | null;
  readonly externalMessageId: string | null;
  readonly explorerUrl: string | null;
  readonly rawStatus: string;
  readonly details: Record<string, unknown>;
}

const DEFAULT_LZ_SCAN_MAINNET_URL = 'https://scan.layerzero-api.com/v1';
const DEFAULT_LZ_SCAN_TESTNET_URL = 'https://scan-testnet.layerzero-api.com/v1';
const DEFAULT_AXELAR_GMP_MAINNET_URL = 'https://api.gmp.axelarscan.io';
const DEFAULT_AXELAR_GMP_TESTNET_URL = 'https://testnet.api.gmp.axelarscan.io';
const STELLAR_USDT0_MAINNET_ISSUER = 'GATISXX6BZ6NC7IKQBY37CJD4SOZL3CYZJWXEDG6JVIY4WBS6KXJHN6Q';
const MIN_SOROBAN_CONTRACT_TTL_LEDGERS = 17_280;
const DEFAULT_QUOTE_TTL_MS = 10 * 60 * 1_000;
const UNSIGNED_INT_RE = /^\d+$/;
const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const BYTES32_HEX_RE = /^0x[0-9a-fA-F]{64}$/;
const ZERO_BYTES32_HEX = `0x${'00'.repeat(32)}`;
const DEAD_DVN_RE = /deaddvn/i;

const PasskeyProofInputSchema = z.object({
  credentialId: z.string().min(1).max(256),
  clientDataJSONBase64Url: z.string().min(1),
  authenticatorDataBase64Url: z.string().min(1),
  signatureBase64Url: z.string().min(1),
  expectedOrigin: z.string().url().optional(),
  expectedRpId: z.string().min(1).max(255).optional(),
});

const PutTreasuryPolicyBodySchema = z
  .object({
    workspaceId: z.string().trim().min(1).max(120).optional(),
    customerId: z.string().trim().min(1).max(120).optional(),
    expectedPolicyVersion: z.number().int().nonnegative().optional(),
    environment: z.enum(['testnet', 'mainnet']).optional(),
    enabled: z.boolean().optional(),
    killSwitchEngaged: z.boolean().optional(),
    allowedRails: z.array(z.enum(TREASURY_BRIDGE_RAILS)).optional(),
    allowedChains: z.array(z.enum(TREASURY_CHAIN_IDS)).optional(),
    allowedAssets: z.array(z.enum(TREASURY_ASSET_SYMBOLS)).optional(),
    allowedDestinationAddresses: z.array(z.string().trim().min(1).max(160)).optional(),
    allowedDestinations: z.array(z.string().trim().min(1).max(160)).optional(),
    requireOwnTreasuryDestination: z.boolean().optional(),
    maxSingleTransferUsdCents: z.number().int().min(0).optional(),
    maxDailyVolumeUsdCents: z.number().int().min(0).optional(),
    maxWeeklyVolumeUsdCents: z.number().int().min(0).optional(),
    maxSlippageBps: z.number().int().min(0).max(1000).optional(),
    maxBridgeFeeUsdCents: z.number().int().min(0).optional(),
    maxNativeGasStroops: z.string().trim().regex(UNSIGNED_INT_RE).optional(),
    minLayerZeroDvnCount: z.number().int().min(1).max(10).optional(),
    requiredLayerZeroDvns: z.array(z.string().trim().min(1).max(160)).optional(),
    allowedAxelarItsTokenIds: z.array(z.string().trim().min(1).max(160)).optional(),
    cooldownSeconds: z.number().int().min(0).optional(),
    summary: z.string().trim().min(1).max(400).optional(),
    locale: z.string().trim().min(2).max(32).optional(),
    passkeyProof: PasskeyProofInputSchema.optional(),
  })
  .strict();

const TreasuryPolicyTermsSchema = z.strictObject({
  workspaceId: z.string().min(1),
  customerId: z.string().min(1),
  currentPolicyVersion: z.number().int().nonnegative(),
  proposedPolicy: PutTreasuryPolicyBodySchema.omit({
    customerId: true,
    expectedPolicyVersion: true,
    allowedDestinations: true,
    summary: true,
    locale: true,
    passkeyProof: true,
  }).required(),
});

interface TreasuryPolicyTerms {
  readonly workspaceId: string;
  readonly customerId: string;
  readonly currentPolicyVersion: number;
  readonly proposedPolicy: TreasuryPolicyConfig;
}

const treasuryPolicyChanged = {
  ok: false,
  status: 409,
  code: 'TREASURY_POLICY_CHANGED',
  error: 'The treasury policy changed. Review it before trying again.',
} as const;

const TreasuryQuoteBodySchema = z
  .object({
    workspaceId: z.string().trim().min(1).max(120).optional(),
    customerId: z.string().trim().min(1).max(120).optional(),
    sourceChain: z.enum(TREASURY_CHAIN_IDS),
    destinationChain: z.enum(TREASURY_CHAIN_IDS),
    asset: z.enum(TREASURY_ASSET_SYMBOLS),
    amountMinor: z.string().trim().regex(UNSIGNED_INT_RE).optional(),
    amountUsdCents: z.number().int().positive().optional(),
    sourceAddress: z.string().trim().min(1).max(160).optional(),
    destinationAddress: z.string().trim().min(1).max(160),
    isOwnTreasuryDestination: z.boolean().optional(),
    preferredRail: z.enum(['auto', ...TREASURY_BRIDGE_RAILS]).optional(),
    mode: z.enum(['token_transfer', 'its_transfer', 'gmp_contract_call']).optional(),
    itsTokenId: z.string().trim().min(1).max(160).optional(),
    finalityPreference: z.enum(['fast', 'standard']).optional(),
    sourceDecimals: z.number().int().min(0).max(36).optional(),
    destinationDecimals: z.number().int().min(0).max(36).optional(),
    gmpSourceChain: z.string().trim().min(1).max(120).optional(),
    gmpSourceAddress: z.string().trim().min(1).max(160).optional(),
  })
  .strict();

const StageTreasuryTransferBodySchema = TreasuryQuoteBodySchema.extend({
  idempotencyKey: z.string().trim().min(1).max(160),
  summary: z.string().trim().min(1).max(400).optional(),
  locale: z.string().trim().min(2).max(32).optional(),
}).strict();

export function getTreasuryHealthPayload(): TreasuryHealthPayload {
  return {
    ok: true,
    service: 'stellar-whatsapp-treasury',
    rails: TREASURY_BRIDGE_RAILS,
    passkeyRequired: true,
  };
}

export function buildTreasuryHmacMessage(
  method: string,
  pathname: string,
  search: string,
  rawBody: string,
  identity: { readonly workspaceId: string; readonly actorId: string }
): string {
  return buildCanonicalHmacEnvelope({
    method,
    path: pathname + search,
    body: rawBody,
    ...identity,
    scope: 'workspace',
  });
}

export function computeTreasuryPolicyIntentHash(terms: TreasuryPolicyTerms): Promise<string> {
  return sha256Hex(`pasillo:treasury-policy:v2:${canonicalizeJsonValue(terms)}`);
}

async function sha256Hex(raw: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function randomTokenHex(byteLen = 24): string {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function isTreasuryBridgeRail(value: string): value is TreasuryBridgeRail {
  return (TREASURY_BRIDGE_RAILS as readonly string[]).includes(value);
}

function isTreasuryChainId(value: string): value is TreasuryChainId {
  return (TREASURY_CHAIN_IDS as readonly string[]).includes(value);
}

function isTreasuryAssetSymbol(value: string): value is TreasuryAssetSymbol {
  return (TREASURY_ASSET_SYMBOLS as readonly string[]).includes(value);
}

function isTreasuryTransferStatus(value: string): value is TreasuryTransferStatus {
  return (TREASURY_TRANSFER_STATUSES as readonly string[]).includes(value);
}

function storePolicyToCorePolicy(record: TreasuryPolicyStoreRecord): TreasuryPolicyConfig {
  return {
    workspaceId: record.workspaceId,
    environment: record.environment,
    enabled: record.enabled,
    killSwitchEngaged: record.killSwitchEngaged,
    allowedRails: record.allowedRails.filter(isTreasuryBridgeRail),
    allowedChains: record.allowedChains.filter(isTreasuryChainId),
    allowedAssets: record.allowedAssets.filter(isTreasuryAssetSymbol),
    allowedDestinationAddresses: [...record.allowedDestinations],
    requireOwnTreasuryDestination: record.requireOwnTreasuryDestination,
    maxSingleTransferUsdCents: record.maxSingleTransferUsdCents,
    maxDailyVolumeUsdCents: record.maxDailyVolumeUsdCents,
    maxWeeklyVolumeUsdCents: record.maxWeeklyVolumeUsdCents,
    maxSlippageBps: record.maxSlippageBps,
    maxBridgeFeeUsdCents: record.maxBridgeFeeUsdCents,
    maxNativeGasStroops: record.maxNativeGasStroops,
    cooldownSeconds: record.cooldownSeconds,
    minLayerZeroDvnCount: record.minLayerzeroDvnCount,
    requiredLayerZeroDvns: [...record.requiredLayerzeroDvns],
    allowedAxelarItsTokenIds: [...record.allowedAxelarItsTokenIds],
  };
}

function formatTreasuryPolicyView(record: TreasuryPolicyStoreRecord) {
  return {
    workspaceId: record.workspaceId,
    customerId: record.customerId,
    policyVersion: record.policyVersion,
    environment: record.environment,
    enabled: record.enabled,
    killSwitchEngaged: record.killSwitchEngaged,
    allowedRails: record.allowedRails.filter(isTreasuryBridgeRail),
    allowedChains: [...record.allowedChains],
    allowedAssets: [...record.allowedAssets],
    allowedDestinationAddresses: [...record.allowedDestinations],
    requireOwnTreasuryDestination: record.requireOwnTreasuryDestination,
    maxSingleTransferUsdCents: record.maxSingleTransferUsdCents,
    maxDailyVolumeUsdCents: record.maxDailyVolumeUsdCents,
    maxWeeklyVolumeUsdCents: record.maxWeeklyVolumeUsdCents,
    maxSlippageBps: record.maxSlippageBps,
    maxBridgeFeeUsdCents: record.maxBridgeFeeUsdCents,
    maxNativeGasStroops: record.maxNativeGasStroops,
    minLayerZeroDvnCount: record.minLayerzeroDvnCount,
    requiredLayerZeroDvns: [...record.requiredLayerzeroDvns],
    allowedAxelarItsTokenIds: [...record.allowedAxelarItsTokenIds],
    cooldownSeconds: record.cooldownSeconds,
    lastExecutedAt: record.lastExecutedAt,
    updatedByUserId: record.updatedByUserId,
    updatedByApprovalId: record.updatedByApprovalId,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function formatTreasuryTransferView(record: TreasuryTransferStoreRecord) {
  return {
    id: record.transferId,
    transferId: record.transferId,
    workspaceId: record.workspaceId,
    customerId: record.customerId,
    idempotencyKey: record.idempotencyKey,
    rail: record.rail,
    status: record.status,
    sourceChain: record.sourceChain,
    destinationChain: record.destinationChain,
    asset: record.asset,
    sourceAddress: record.sourceAddress,
    destinationAddress: record.destinationAddress,
    isOwnTreasuryRebalance: record.isOwnTreasuryRebalance,
    amountMinor: record.amountSourceMinor,
    amountSourceMinor: record.amountSourceMinor,
    expectedDestinationMinor: record.expectedDestinationMinor,
    actualDestinationMinor: record.actualDestinationMinor,
    amountUsdCents: record.amountUsdCents,
    bridgeFeeUsdCents: record.bridgeFeeUsdCents,
    nativeGasFeeMinor: record.nativeGasFeeMinor,
    approvalId: record.approvalId,
    approvalIntentId: record.approvalIntentId,
    budgetConsumed: record.budgetConsumed,
    errorCode: record.errorCode,
    submissionUncertain: record.budgetConsumed && !record.sourceTxHash,
    sourceTxHash: record.sourceTxHash,
    externalMessageId: record.externalMessageId,
    destinationTxHash: record.destinationTxHash,
    quoteExpiresAt: record.quoteExpiresAt,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    completedAt: record.completedAt,
  };
}

function buildUsageSnapshot(policy: TreasuryPolicyStoreRecord | null, nowIso: string) {
  const dailySpentUsdCents = policy ? effectiveTreasuryDailySpentUsdCents(policy, nowIso) : 0;
  const weeklySpentUsdCents = policy ? effectiveTreasuryWeeklySpentUsdCents(policy, nowIso) : 0;
  return {
    dailySpentUsdCents,
    dailyRemainingUsdCents: policy
      ? Math.max(0, policy.maxDailyVolumeUsdCents - dailySpentUsdCents)
      : 0,
    weeklySpentUsdCents,
    weeklyRemainingUsdCents: policy
      ? Math.max(0, policy.maxWeeklyVolumeUsdCents - weeklySpentUsdCents)
      : 0,
  };
}

async function buildRailReadiness(
  deps: TreasuryCoreDeps,
  policy: TreasuryPolicyStoreRecord | null
): Promise<readonly TreasuryRailReadinessView[]> {
  const routes = configuredTreasuryRoutes(deps.env, policy);
  const operator =
    policy && routes.length ? await deps.store.getCustomerWallet(policy.customerId) : null;
  const available =
    operator?.passkeyCredentialId &&
    operator.workspaceId === policy?.workspaceId &&
    operator.stellarNetwork === 'stellar-' + policy.environment
      ? await Promise.all(
          routes.map((r) =>
            treasuryRoute(deps.store, routes, {
              ...r,
              mode: r.rail === 'axelar' ? 'its_transfer' : 'token_transfer',
              itsTokenId: r.usdItsTokenId,
            })
          )
        )
      : [];
  return TREASURY_BRIDGE_RAILS.map((rail) => {
    const ready = available.some((r) => r?.rail === rail);
    const reason = ready
      ? 'Operator route configured. Check the live quote before approval.'
      : !policy?.enabled || policy.killSwitchEngaged
        ? 'Treasury transfers are disabled.'
        : 'No active operator route is configured for this workspace.';
    return { rail, ready, reason };
  });
}

function resolveDefaultEnvironment(env: TreasuryWorkerEnv | undefined): TreasuryEnvironment {
  return env?.STELLAR_NETWORK === 'stellar-mainnet' ? 'mainnet' : 'testnet';
}

function formatUsdCentsLabel(cents: number): string {
  return `$${(cents / 100).toFixed(2)} USD`;
}

function buildPolicyChangeRows(
  current: TreasuryPolicyConfig | null,
  proposed: TreasuryPolicyConfig
): readonly TreasuryPolicyChangeRow[] {
  const rows: TreasuryPolicyChangeRow[] = [];
  const push = (field: string, previous: string, next: string, loosening: boolean) => {
    if (previous !== next) {
      rows.push({ field, previous, next, loosening });
    }
  };
  push(
    'environment',
    current?.environment ?? 'unconfigured',
    proposed.environment,
    !current || current.environment !== proposed.environment
  );
  push(
    'enabled',
    current ? String(current.enabled) : 'unconfigured',
    String(proposed.enabled),
    !current || (!current.enabled && proposed.enabled)
  );
  push(
    'killSwitchEngaged',
    current ? String(current.killSwitchEngaged) : 'unconfigured',
    String(proposed.killSwitchEngaged),
    !current || (current.killSwitchEngaged && !proposed.killSwitchEngaged)
  );
  push(
    'allowedRails',
    current ? current.allowedRails.join(', ') || 'none' : 'unconfigured',
    proposed.allowedRails.join(', ') || 'none',
    !current || proposed.allowedRails.some((r) => !current.allowedRails.includes(r))
  );
  push(
    'maxSingleTransferUsdCents',
    current ? formatUsdCentsLabel(current.maxSingleTransferUsdCents) : 'unconfigured',
    formatUsdCentsLabel(proposed.maxSingleTransferUsdCents),
    !current || proposed.maxSingleTransferUsdCents > current.maxSingleTransferUsdCents
  );
  push(
    'maxDailyVolumeUsdCents',
    current ? formatUsdCentsLabel(current.maxDailyVolumeUsdCents) : 'unconfigured',
    formatUsdCentsLabel(proposed.maxDailyVolumeUsdCents),
    !current || proposed.maxDailyVolumeUsdCents > current.maxDailyVolumeUsdCents
  );
  push(
    'maxWeeklyVolumeUsdCents',
    current ? formatUsdCentsLabel(current.maxWeeklyVolumeUsdCents) : 'unconfigured',
    formatUsdCentsLabel(proposed.maxWeeklyVolumeUsdCents),
    !current || proposed.maxWeeklyVolumeUsdCents > current.maxWeeklyVolumeUsdCents
  );
  return rows;
}

function resolveAssetDecimals(
  spec: TreasuryChainSpec,
  asset: TreasuryAssetSymbol,
  override?: number
): number {
  if (override !== undefined) return override;
  if (asset === 'USDC') return spec.cctp?.usdcDecimals ?? (spec.family === 'stellar' ? 7 : 6);
  if (asset === 'XLM') return 7;
  return spec.family === 'stellar' ? 7 : 6;
}

function resolveAmountAndUsdCents(input: {
  readonly amountMinor?: string;
  readonly amountUsdCents?: number;
  readonly sourceDecimals: number;
  readonly mode: TreasuryTransferMode;
}): { readonly amountSourceMinor: string; readonly amountUsdCents: number } {
  const { sourceDecimals, mode } = input;
  if (input.amountMinor !== undefined) {
    const raw = BigInt(input.amountMinor);
    if (mode !== 'gmp_contract_call' && raw <= 0n) {
      throw new ToolExecutionError('amountMinor must be greater than zero.', 400, 'INVALID_ARGS');
    }
    const unitsPerCent = 10n ** BigInt(Math.max(sourceDecimals - 2, 0));
    if (sourceDecimals > 2 && raw % unitsPerCent !== 0n)
      throw new ToolExecutionError('Enter an exact number of cents.', 400, 'INVALID_ARGS');
    const derivedCentsBig =
      sourceDecimals >= 2 ? raw / unitsPerCent : raw * 10n ** BigInt(2 - sourceDecimals);
    const derivedCents = Number(derivedCentsBig);
    if (input.amountUsdCents !== undefined && input.amountUsdCents !== derivedCents) {
      throw new ToolExecutionError('The amount and USD value disagree.', 400, 'INVALID_ARGS');
    }
    if (
      !Number.isSafeInteger(derivedCents) ||
      (mode !== 'gmp_contract_call' && derivedCents <= 0)
    ) {
      throw new ToolExecutionError(
        'Unable to derive positive USD cents from amountMinor; provide amountUsdCents explicitly.',
        400,
        'INVALID_ARGS'
      );
    }
    return { amountSourceMinor: raw.toString(), amountUsdCents: derivedCents };
  }

  if (input.amountUsdCents !== undefined) {
    if (!Number.isSafeInteger(input.amountUsdCents) || input.amountUsdCents <= 0) {
      throw new ToolExecutionError(
        'amountUsdCents must be a positive integer.',
        400,
        'INVALID_ARGS'
      );
    }
    const minor =
      sourceDecimals >= 2
        ? BigInt(input.amountUsdCents) * 10n ** BigInt(sourceDecimals - 2)
        : BigInt(input.amountUsdCents) / 10n ** BigInt(2 - sourceDecimals);
    return { amountSourceMinor: minor.toString(), amountUsdCents: input.amountUsdCents };
  }

  if (mode === 'gmp_contract_call') {
    return { amountSourceMinor: '0', amountUsdCents: 1 };
  }

  throw new ToolExecutionError(
    'Provide either "amountMinor" or "amountUsdCents".',
    400,
    'INVALID_ARGS'
  );
}

const XDR_LEDGER_KEY_CONTRACT_DATA = 6;
const XDR_SC_ADDRESS_TYPE_CONTRACT = 1;
const XDR_SC_VAL_LEDGER_KEY_CONTRACT_INSTANCE = 20;
const XDR_CONTRACT_DATA_DURABILITY_PERSISTENT = 1;

function u32BeHex(value: number): string {
  return value.toString(16).padStart(8, '0');
}

function encodeSorobanContractInstanceLedgerKeyBase64(contractStrkey: string): string {
  const contractBytes32Hex = contractStrkeyToBytes32(contractStrkey).slice(2);
  const fullHex =
    u32BeHex(XDR_LEDGER_KEY_CONTRACT_DATA) +
    u32BeHex(XDR_SC_ADDRESS_TYPE_CONTRACT) +
    contractBytes32Hex +
    u32BeHex(XDR_SC_VAL_LEDGER_KEY_CONTRACT_INSTANCE) +
    u32BeHex(XDR_CONTRACT_DATA_DURABILITY_PERSISTENT);
  const bytes = new Uint8Array(fullHex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(fullHex.slice(i * 2, i * 2 + 2), 16);
  }
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function normalizeDvnAddressToBytes32(raw: string): Bytes32Hex | null {
  const trimmed = raw.trim();
  if (BYTES32_HEX_RE.test(trimmed)) {
    const lower = trimmed.toLowerCase();
    return lower === ZERO_BYTES32_HEX ? null : (lower as Bytes32Hex);
  }
  if (EVM_ADDRESS_RE.test(trimmed)) {
    try {
      return encodeLayerZeroPeerBytes32(trimmed, 'evm');
    } catch {
      return null;
    }
  }
  if (trimmed.startsWith('C')) {
    try {
      return contractStrkeyToBytes32(trimmed);
    } catch {
      return null;
    }
  }
  return null;
}

function isDeprecatedDvnEntry(key: string, entry: unknown): boolean {
  if (DEAD_DVN_RE.test(key)) return true;
  if (!isRecord(entry)) return false;
  if (entry['deprecated'] === true) return true;
  const canonicalName = asNonEmptyString(entry['canonicalName']) ?? '';
  const id = asNonEmptyString(entry['id']) ?? '';
  const name = asNonEmptyString(entry['name']) ?? '';
  return DEAD_DVN_RE.test(canonicalName) || DEAD_DVN_RE.test(id) || DEAD_DVN_RE.test(name);
}

interface ParsedLayerZeroMetadata {
  readonly pathwayActive: boolean;
  readonly hasDeprecatedDvn: boolean;
  readonly activeDvns: readonly Bytes32Hex[];
  readonly activeDvnCount: number;
  readonly nativeFeeMinor: string;
  readonly oftFeeBps: number;
  readonly rateLimitRemainingMinor?: string;
}

function parseLayerZeroMetadataForChain(
  payload: unknown,
  sourceSpec: TreasuryChainSpec,
  pathway: { dstEid: string; amountSourceMinor: string; asset: string; recipientBytes32: string }
): ParsedLayerZeroMetadata | null {
  if (!isRecord(payload)) return null;

  const sourceEid = String(sourceSpec.layerZero?.eid);
  const sourceDeployment = (dep: unknown) =>
    isRecord(dep) && String(dep['eid']) === sourceEid && String(dep['version']) === '2';
  const preferredKeys = [sourceSpec.chainId, sourceSpec.chainId.replace(/-mainnet$/, '')];

  let matchedChainRecord: Record<string, unknown> | null = null;
  if (payload['dstEid'] !== undefined && String(payload['dstEid']) !== pathway.dstEid) return null;
  if (isRecord(payload['dvns']) || Array.isArray(payload['dvns'])) {
    matchedChainRecord = payload;
  } else {
    for (const key of preferredKeys) {
      const candidate = payload[key];
      if (isRecord(candidate)) {
        matchedChainRecord = candidate;
        break;
      }
    }
    if (!matchedChainRecord) {
      for (const value of Object.values(payload)) {
        if (!isRecord(value)) continue;
        const deployments = Array.isArray(value['deployments']) ? value['deployments'] : [];
        const hasEid = deployments.some(sourceDeployment);
        if (hasEid) {
          matchedChainRecord = value;
          break;
        }
      }
    }
  }

  if (!matchedChainRecord) return null;

  if (
    String(matchedChainRecord['dstEid']) !== pathway.dstEid ||
    matchedChainRecord['asset'] !== pathway.asset ||
    matchedChainRecord['amountSourceMinor'] !== pathway.amountSourceMinor ||
    matchedChainRecord['recipientBytes32'] !== pathway.recipientBytes32
  )
    return null;
  const deployments = Array.isArray(matchedChainRecord['deployments'])
    ? matchedChainRecord['deployments']
    : [];
  if (!deployments.some(sourceDeployment)) return null;
  const pausedDeployment = deployments.some(
    (dep) =>
      isRecord(dep) && sourceDeployment(dep) && (dep['paused'] === true || dep['active'] === false)
  );

  const dvnMap = isRecord(matchedChainRecord['dvns']) ? matchedChainRecord['dvns'] : {};
  const explicitSelectedRaw =
    (Array.isArray(matchedChainRecord['selectedDvns'])
      ? matchedChainRecord['selectedDvns']
      : undefined) ??
    (Array.isArray(matchedChainRecord['requiredDVNs'])
      ? matchedChainRecord['requiredDVNs']
      : undefined) ??
    (isRecord(matchedChainRecord['pathwayConfig']) &&
    Array.isArray(matchedChainRecord['pathwayConfig']['requiredDVNs'])
      ? matchedChainRecord['pathwayConfig']['requiredDVNs']
      : undefined);

  const activeDvns: Bytes32Hex[] = [];
  const seenDvns = new Set<string>();
  let hasDeprecatedDvn = false;
  if (!explicitSelectedRaw?.length) return null;
  for (const item of explicitSelectedRaw) {
    if (typeof item !== 'string') return null;
    const key = item.trim();
    const metaEntry = dvnMap[key] ?? dvnMap[key.toLowerCase()];
    if (!isRecord(metaEntry)) return null;
    if (isDeprecatedDvnEntry(key, metaEntry)) {
      hasDeprecatedDvn = true;
      continue;
    }
    const normalized = normalizeDvnAddressToBytes32(key);
    if (!normalized || seenDvns.has(normalized)) return null;
    seenDvns.add(normalized);
    activeDvns.push(normalized);
  }
  const pathwayPaused =
    pausedDeployment ||
    matchedChainRecord['paused'] === true ||
    matchedChainRecord['active'] === false ||
    (isRecord(matchedChainRecord['pathwayConfig']) &&
      (matchedChainRecord['pathwayConfig']['paused'] === true ||
        matchedChainRecord['pathwayConfig']['active'] === false));

  const rawNativeFee =
    asNonEmptyString(matchedChainRecord['nativeFee']) ??
    (isRecord(matchedChainRecord['messagingFee'])
      ? asNonEmptyString(matchedChainRecord['messagingFee']['nativeFee'])
      : undefined);
  if (hasDeprecatedDvn)
    throw new ToolExecutionError(
      'The selected LayerZero verifiers are deprecated.',
      403,
      'DENY_LZ_DEPRECATED_DVN_CONFIG'
    );
  const oftFeeBps = matchedChainRecord['oftFeeBps'];
  if (
    !rawNativeFee ||
    !positiveCost.safeParse(rawNativeFee).success ||
    typeof oftFeeBps !== 'number' ||
    !Number.isSafeInteger(oftFeeBps) ||
    oftFeeBps < 0 ||
    oftFeeBps >= 10000
  )
    return null;
  const nativeFeeMinor = rawNativeFee;
  const rawRateLimit =
    asNonEmptyString(matchedChainRecord['rateLimitRemaining']) ??
    asNonEmptyString(matchedChainRecord['oftRateLimitRemaining']);
  const rateLimitRemainingMinor =
    rawRateLimit && UNSIGNED_INT_RE.test(rawRateLimit) ? rawRateLimit : undefined;

  return {
    pathwayActive: !pathwayPaused && (activeDvns.length > 0 || hasDeprecatedDvn),
    hasDeprecatedDvn,
    activeDvns,
    activeDvnCount: activeDvns.length,
    nativeFeeMinor,
    oftFeeBps,
    ...(rateLimitRemainingMinor !== undefined ? { rateLimitRemainingMinor } : {}),
  };
}

const irisFeeTiers = z
  .array(
    z.object({
      finalityThreshold: z.union([z.literal(1000), z.literal(2000)]),
      minimumFee: z
        .number()
        .nonnegative()
        .lt(10_000)
        .refine((bps) => Math.round(bps * 100) / 100 === bps),
    })
  )
  .refine((tiers) => new Set(tiers.map((t) => t.finalityThreshold)).size === tiers.length);

async function quoteCctpV2Rail(input: {
  readonly sourceSpec: TreasuryChainSpec;
  readonly destSpec: TreasuryChainSpec;
  readonly sourceAddress: string;
  readonly destinationAddress: string;
  readonly isOwnTreasuryDestination: boolean;
  readonly amountMinor?: string;
  readonly amountUsdCents?: number;
  readonly finalityPreference?: 'fast' | 'standard';
  readonly warnings: readonly string[];
  readonly env?: TreasuryWorkerEnv;
  readonly fetchFn: typeof fetch;
  readonly now: Date;
}): Promise<TreasuryLiveQuoteResult> {
  const { sourceSpec, destSpec } = input;
  if (!sourceSpec.cctp || !destSpec.cctp) {
    throw new ToolExecutionError(
      `CCTP V2 is not configured on ${sourceSpec.chainId} -> ${destSpec.chainId}.`,
      400,
      'DENY_RAIL_UNSUPPORTED_FOR_ROUTE'
    );
  }

  const irisBaseUrl = (
    input.env?.IRIS_API_BASE_URL?.trim() || sourceSpec.cctp.irisApiBaseUrl
  ).replace(/\/+$/, '');
  const feeUrl = assertSafeStellarHttpsUrl(
    `${irisBaseUrl}/v2/burn/USDC/fees/${sourceSpec.cctp.domain}/${destSpec.cctp.domain}`,
    'Circle Iris V2 fee API'
  );

  const requestedThreshold: 1000 | 2000 =
    sourceSpec.family === 'stellar' ? 2000 : input.finalityPreference === 'standard' ? 2000 : 1000;

  let feeRes: Response;
  try {
    feeRes = await fetchSafeStellarHttps(
      input.fetchFn,
      feeUrl,
      { method: 'GET', headers: { accept: 'application/json' } },
      'Circle Iris V2 fee API'
    );
  } catch (err) {
    throw new ProviderNotConfiguredError(
      'CIRCLE_IRIS_V2',
      ['IRIS_API_BASE_URL'],
      `Circle Iris V2 fee lookup failed: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  if (!feeRes.ok) {
    throw new ProviderNotConfiguredError(
      'CIRCLE_IRIS_V2',
      ['IRIS_API_BASE_URL'],
      `Circle Iris V2 fee API returned HTTP ${feeRes.status}.`
    );
  }

  const feePayload: unknown = await feeRes.json().catch(() => null);
  const feeTiers: unknown[] = Array.isArray(feePayload)
    ? feePayload
    : isRecord(feePayload) && Array.isArray(feePayload['fees'])
      ? feePayload['fees']
      : isRecord(feePayload) && Array.isArray(feePayload['data'])
        ? feePayload['data']
        : [];
  const tiers = irisFeeTiers.safeParse(feeTiers);
  const matchedTier = tiers.success
    ? (tiers.data.find((t) => t.finalityThreshold === requestedThreshold) ??
      tiers.data.find((t) => t.finalityThreshold === 2000))
    : undefined;
  if (!matchedTier)
    throw new ProviderNotConfiguredError(
      'CIRCLE_IRIS_V2',
      ['IRIS_API_BASE_URL'],
      'Circle Iris V2 returned no unambiguous fee for this route and finality.'
    );
  const { finalityThreshold: effectiveFinalityThreshold, minimumFee: feeBps } = matchedTier;

  const burn =
    input.amountMinor === undefined
      ? undefined
      : scaleTokenDecimals({
          amountMinor: input.amountMinor,
          fromDecimals: sourceSpec.cctp.usdcDecimals,
          toDecimals: 6,
          mode: 'truncate_dust',
        });
  const { amountSourceMinor: amountMinor6Decimals, amountUsdCents } = resolveAmountAndUsdCents({
    amountMinor: burn?.scaledMinor,
    amountUsdCents: input.amountUsdCents,
    sourceDecimals: 6,
    mode: 'token_transfer',
  });
  const dustRetainedSourceMinor = burn?.dustRetainedSourceMinor ?? '0';
  const amountSourceMinor = scaleTokenDecimals({
    amountMinor: amountMinor6Decimals,
    fromDecimals: 6,
    toDecimals: sourceSpec.cctp.usdcDecimals,
  }).scaledMinor;
  const protocolFee =
    (BigInt(amountMinor6Decimals) * BigInt(Math.round(feeBps * 100))) / 1_000_000n;
  const bridgeFeeUsdCents = Number((protocolFee + 9999n) / 10000n);
  const { scaledMinor: expectedDestinationMinor } = scaleTokenDecimals({
    amountMinor: String(BigInt(amountMinor6Decimals) - protocolFee),
    fromDecimals: 6,
    toDecimals: destSpec.cctp.usdcDecimals,
  });
  const fees = {
    amountMinor6Decimals,
    maxFeeMinor6Decimals: String(protocolFee),
    feeBps,
    effectiveFinalityThreshold,
  };

  const warnings = [...input.warnings];
  if (input.finalityPreference === 'fast' && effectiveFinalityThreshold === 2000)
    warnings.push('Only standard finality is available for this route.');
  if (dustRetainedSourceMinor !== '0') {
    warnings.push(
      `Retained ${dustRetainedSourceMinor} stroop dust on Stellar (7 -> 6 decimal truncation).`
    );
  }

  let cctpCheck: CctpPolicyCheck | undefined;
  let mintRecipientBytes32: string;
  let destinationCallerBytes32: string;
  let hookDataHex: `0x${string}` | undefined;

  if (destSpec.family === 'stellar') {
    if (!destSpec.cctp.cctpForwarder) {
      throw new ToolExecutionError(
        `Missing pinned CctpForwarder for ${destSpec.chainId}.`,
        503,
        'DENY_CCTP_FORWARDER_INVARIANT'
      );
    }
    const forwarderBytes32 = contractStrkeyToBytes32(destSpec.cctp.cctpForwarder);
    mintRecipientBytes32 = forwarderBytes32;
    destinationCallerBytes32 = forwarderBytes32;
    try {
      hookDataHex = buildCctpForwarderHookData(input.destinationAddress);
      const decoded = decodeCctpForwarderHookData(hookDataHex);
      cctpCheck = {
        mintRecipientMatchesForwarder: mintRecipientBytes32 === forwarderBytes32,
        destinationCallerMatchesForwarder: destinationCallerBytes32 === forwarderBytes32,
        hookDataValid: decoded.recipientStrkey === input.destinationAddress.trim(),
      };
    } catch (err) {
      throw new ToolExecutionError(
        err instanceof Error
          ? err.message
          : 'Invalid Stellar recipient for CctpForwarder hookData.',
        400,
        'DENY_CCTP_FORWARDER_INVARIANT'
      );
    }
  } else {
    mintRecipientBytes32 = encodeLayerZeroPeerBytes32(input.destinationAddress, 'evm');
    destinationCallerBytes32 = ZERO_BYTES32_HEX;
  }

  const expiresAt = new Date(input.now.getTime() + DEFAULT_QUOTE_TTL_MS).toISOString();
  const quoteId = `qt_cctp_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;

  const preparedPayload: Record<string, unknown> = {
    rail: 'cctp',
    sourceDomain: sourceSpec.cctp.domain,
    destinationDomain: destSpec.cctp.domain,
    tokenMessenger: sourceSpec.cctp.tokenMessenger,
    messageTransmitter: destSpec.cctp.messageTransmitter,
    usdcContract: sourceSpec.cctp.usdcContract,
    amountSourceMinor,
    expectedDestinationMinor,
    dustRetainedSourceMinor,
    ...fees,
    mintRecipientBytes32,
    destinationCallerBytes32,
    ...(destSpec.cctp.cctpForwarder ? { cctpForwarder: destSpec.cctp.cctpForwarder } : {}),
    ...(hookDataHex ? { hookDataHex } : {}),
    irisBaseUrl,
  };

  return {
    quoteId,
    selectedRail: 'cctp',
    mode: 'token_transfer',
    sourceChain: sourceSpec.chainId,
    destinationChain: destSpec.chainId,
    asset: 'USDC',
    sourceAddress: input.sourceAddress,
    destinationAddress: input.destinationAddress,
    isOwnTreasuryDestination: input.isOwnTreasuryDestination,
    amountSourceMinor,
    expectedDestinationMinor,
    dustRetainedSourceMinor,
    amountUsdCents,
    bridgeFeeUsdCents,
    slippageBps: 0,
    nativeGasFeeStroopsOrWei: null,
    estimatedSeconds: null,
    expiresAt,
    warnings,
    preparedPayload,
    railDetails: {
      sourceDomain: sourceSpec.cctp.domain,
      destinationDomain: destSpec.cctp.domain,
      ...fees,
      dustRetainedSourceMinor,
      ...(hookDataHex ? { hookDataHex, cctpForwarder: destSpec.cctp.cctpForwarder } : {}),
    },
    ...(cctpCheck ? { cctpCheck } : {}),
  };
}

async function runLayerZeroStellarRecipientPrecheck(input: {
  readonly destSpec: TreasuryChainSpec;
  readonly asset: TreasuryAssetSymbol;
  readonly destinationAddress: string;
  readonly env?: TreasuryWorkerEnv;
  readonly fetchFn: typeof fetch;
}): Promise<{ readonly passed: boolean; readonly detail: string }> {
  const { destSpec, destinationAddress, asset } = input;
  const network: StellarNetwork =
    destSpec.chainId === 'stellar-mainnet' ? 'stellar-mainnet' : 'stellar-testnet';
  const contracts = getStellarNetworkContracts(network);

  if (destinationAddress.startsWith('G')) {
    const horizonBase = (input.env?.STELLAR_HORIZON_URL?.trim() || contracts.horizonUrl).replace(
      /\/+$/,
      ''
    );
    const accountUrl = assertSafeStellarHttpsUrl(
      `${horizonBase}/accounts/${encodeURIComponent(destinationAddress)}`,
      'Stellar Horizon account precheck'
    );
    let res: Response;
    try {
      res = await fetchSafeStellarHttps(
        input.fetchFn,
        accountUrl,
        { method: 'GET', headers: { accept: 'application/json' } },
        'Stellar Horizon account precheck'
      );
    } catch (err) {
      throw new ProviderNotConfiguredError(
        'STELLAR_HORIZON',
        ['STELLAR_HORIZON_URL'],
        `Stellar Horizon precheck failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    if (res.status === 404) {
      return { passed: false, detail: 'Stellar G... recipient account does not exist on Horizon.' };
    }
    if (!res.ok) {
      throw new ProviderNotConfiguredError(
        'STELLAR_HORIZON',
        ['STELLAR_HORIZON_URL'],
        `Stellar Horizon returned HTTP ${res.status} during recipient precheck.`
      );
    }
    const data = (await res.json().catch(() => null)) as {
      balances?: Array<{
        asset_code?: string;
        asset_issuer?: string;
        is_authorized?: boolean;
      }>;
    } | null;
    const balances = Array.isArray(data?.balances) ? data.balances : [];
    if (asset === 'USDT0') {
      const expectedIssuer = destSpec.layerZero?.usdt0Issuer ?? STELLAR_USDT0_MAINNET_ISSUER;
      const hasTrustline = balances.some(
        (b) =>
          b.asset_code === 'USDT0' && b.asset_issuer === expectedIssuer && b.is_authorized !== false
      );
      return hasTrustline
        ? { passed: true, detail: 'Verified USDT0 trustline on Horizon.' }
        : {
            passed: false,
            detail: `Recipient lacks an authorized USDT0 trustline for issuer ${expectedIssuer}.`,
          };
    }
    return { passed: true, detail: 'Verified funded Stellar account on Horizon.' };
  }

  if (destinationAddress.startsWith('C')) {
    const sorobanRpcUrl = assertSafeStellarHttpsUrl(
      input.env?.STELLAR_SOROBAN_RPC_URL?.trim() || contracts.sorobanRpcUrl,
      'Stellar Soroban RPC contract precheck'
    );
    const ledgerKeyXdr = encodeSorobanContractInstanceLedgerKeyBase64(destinationAddress);
    const callRpc = async (method: string, params?: Record<string, unknown>) => {
      let res: Response;
      try {
        res = await fetchSafeStellarHttps(
          input.fetchFn,
          sorobanRpcUrl,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: method === 'getLatestLedger' ? 1 : 2,
              method,
              ...(params ? { params } : {}),
            }),
          },
          'Stellar Soroban RPC'
        );
      } catch (err) {
        throw new ProviderNotConfiguredError(
          'STELLAR_SOROBAN_RPC',
          ['STELLAR_SOROBAN_RPC_URL'],
          `Soroban RPC ${method} failed: ${err instanceof Error ? err.message : String(err)}`
        );
      }
      if (!res.ok) {
        throw new ProviderNotConfiguredError(
          'STELLAR_SOROBAN_RPC',
          ['STELLAR_SOROBAN_RPC_URL'],
          `Soroban RPC ${method} returned HTTP ${res.status}.`
        );
      }
      return (await res.json().catch(() => null)) as {
        result?: Record<string, unknown>;
        error?: { message?: string };
      } | null;
    };

    const [latestJson, entriesJson] = await Promise.all([
      callRpc('getLatestLedger'),
      callRpc('getLedgerEntries', { keys: [ledgerKeyXdr] }),
    ]);
    if (!latestJson?.result || latestJson.error || !entriesJson?.result || entriesJson.error) {
      throw new ProviderNotConfiguredError(
        'STELLAR_SOROBAN_RPC',
        ['STELLAR_SOROBAN_RPC_URL'],
        'Soroban RPC returned invalid response during C... contract precheck.'
      );
    }

    const latestSequence = Number(latestJson.result['sequence']);
    const entries = Array.isArray(entriesJson.result['entries'])
      ? entriesJson.result['entries']
      : [];
    const first = isRecord(entries[0]) ? entries[0] : null;
    const liveUntil = first ? Number(first['liveUntilLedgerSeq']) : Number.NaN;
    if (
      !Number.isFinite(latestSequence) ||
      !first ||
      !Number.isFinite(liveUntil) ||
      liveUntil - latestSequence < MIN_SOROBAN_CONTRACT_TTL_LEDGERS
    ) {
      return {
        passed: false,
        detail: `Stellar C... contract instance missing or TTL margin below ${MIN_SOROBAN_CONTRACT_TTL_LEDGERS} ledgers.`,
      };
    }
    return {
      passed: true,
      detail: `Verified Stellar C... contract instance with ${liveUntil - latestSequence} ledgers TTL margin.`,
    };
  }

  return { passed: false, detail: 'Unsupported Stellar recipient strkey for LayerZero V2.' };
}

async function quoteLayerZeroV2Rail(input: {
  readonly sourceSpec: TreasuryChainSpec;
  readonly destSpec: TreasuryChainSpec;
  readonly asset: TreasuryAssetSymbol;
  readonly mode: TreasuryTransferMode;
  readonly sourceAddress: string;
  readonly destinationAddress: string;
  readonly isOwnTreasuryDestination: boolean;
  readonly amountMinor?: string;
  readonly amountUsdCents?: number;
  readonly warnings: readonly string[];
  readonly env?: TreasuryWorkerEnv;
  readonly fetchFn: typeof fetch;
  readonly now: Date;
}): Promise<TreasuryLiveQuoteResult> {
  const { sourceSpec, destSpec, asset, mode } = input;
  if (!sourceSpec.layerZero || !destSpec.layerZero) {
    throw new ToolExecutionError(
      `LayerZero V2 is not active on ${sourceSpec.chainId} -> ${destSpec.chainId}.`,
      400,
      'DENY_RAIL_UNSUPPORTED_FOR_ROUTE'
    );
  }

  let recipientBytes32: Bytes32Hex;
  try {
    recipientBytes32 = encodeLayerZeroPeerBytes32(input.destinationAddress, destSpec.family);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const code = msg.includes('DENY_LZ_MUXED_RECIPIENT_UNSUPPORTED')
      ? 'DENY_LZ_MUXED_RECIPIENT_UNSUPPORTED'
      : 'INVALID_ARGS';
    throw new ToolExecutionError(msg, 400, code);
  }

  const sourceDecimals = resolveAssetDecimals(sourceSpec, asset);
  const destDecimals = resolveAssetDecimals(destSpec, asset);
  const { amountSourceMinor, amountUsdCents } = resolveAmountAndUsdCents({
    amountMinor: input.amountMinor,
    amountUsdCents: input.amountUsdCents,
    sourceDecimals,
    mode,
  });

  const endpoint = layerZeroQuoteEndpoint(input.env?.LAYERZERO_METADATA_URL);
  if (!endpoint)
    throw new ProviderNotConfiguredError(
      'LAYERZERO_V2_METADATA',
      ['LAYERZERO_METADATA_URL'],
      'No pathway quote provider is configured.'
    );
  const url = new URL(endpoint);
  const pathway = {
    srcEid: String(sourceSpec.layerZero.eid),
    dstEid: String(destSpec.layerZero.eid),
    amountSourceMinor,
    asset,
    recipientBytes32,
    minAmountLD: '0',
  };
  for (const [key, value] of Object.entries(pathway)) url.searchParams.set(key, value);
  const metadataUrl = url.href;
  let metaRes: Response;
  try {
    metaRes = await fetchSafeStellarHttps(
      input.fetchFn,
      metadataUrl,
      { method: 'GET', headers: { accept: 'application/json' } },
      'LayerZero V2 Metadata API'
    );
  } catch (err) {
    throw new ProviderNotConfiguredError(
      'LAYERZERO_V2_METADATA',
      ['LAYERZERO_METADATA_URL'],
      `LayerZero metadata fetch failed: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  if (!metaRes.ok) {
    throw new ProviderNotConfiguredError(
      'LAYERZERO_V2_METADATA',
      ['LAYERZERO_METADATA_URL'],
      `LayerZero metadata API returned HTTP ${metaRes.status}.`
    );
  }

  const metaJson: unknown = await metaRes.json().catch(() => null);
  const parsedMeta = parseLayerZeroMetadataForChain(metaJson, sourceSpec, pathway);
  if (!parsedMeta) {
    throw new ProviderNotConfiguredError(
      'LAYERZERO_V2_METADATA',
      ['LAYERZERO_METADATA_URL'],
      'LayerZero metadata API returned no deployment or DVN configuration for this pathway.'
    );
  }

  const scaled = scaleTokenDecimals({
    amountMinor: amountSourceMinor,
    fromDecimals: sourceDecimals,
    toDecimals: destDecimals,
    mode: sourceDecimals > destDecimals ? 'truncate_dust' : 'exact',
  });

  const slippageBps = 0;
  const oftTokenFeeMinor =
    parsedMeta.oftFeeBps > 0
      ? (BigInt(scaled.scaledMinor) * BigInt(parsedMeta.oftFeeBps)) / 10_000n
      : 0n;
  const afterTokenFee = BigInt(scaled.scaledMinor) - oftTokenFeeMinor;
  if (afterTokenFee <= 0n)
    throw new ToolExecutionError('The bridge fee consumes the transfer.', 400, 'INVALID_ARGS');
  const minAmountLd = scaleTokenDecimals({
    amountMinor: String(afterTokenFee),
    fromDecimals: destDecimals,
    toDecimals: sourceDecimals,
    mode: 'truncate_dust',
  }).scaledMinor;
  const bridgeFeeUsdCents =
    parsedMeta.oftFeeBps > 0
      ? Math.max(1, Math.ceil((amountUsdCents * parsedMeta.oftFeeBps) / 10_000))
      : 0;

  let recipientPrecheck: { readonly passed: boolean; readonly detail: string } = {
    passed: true,
    detail: 'EVM recipient encoded as 32-byte peer.',
  };
  if (destSpec.family === 'stellar') {
    recipientPrecheck = await runLayerZeroStellarRecipientPrecheck({
      destSpec,
      asset,
      destinationAddress: input.destinationAddress,
      env: input.env,
      fetchFn: input.fetchFn,
    });
  }

  const withinRateLimit =
    parsedMeta.rateLimitRemainingMinor === undefined
      ? true
      : BigInt(amountSourceMinor) <= BigInt(parsedMeta.rateLimitRemainingMinor);

  const layerZeroCheck: LayerZeroPolicyCheck = {
    pathwayActive: parsedMeta.pathwayActive,
    hasDeprecatedDvn: parsedMeta.hasDeprecatedDvn,
    activeDvnCount: parsedMeta.activeDvnCount,
    configuredDvns: parsedMeta.activeDvns,
    discoveredWithZeroFloor: false,
    recipientPrecheckPassed: recipientPrecheck.passed,
    withinRateLimit,
  };

  const messagingFee = {
    nativeFee: parsedMeta.nativeFeeMinor,
    lzTokenFee: '0',
    payInZro: false,
    asset: sourceSpec.nativeGasAsset,
  } as const;
  const oftTokenFee = {
    feeMinor: oftTokenFeeMinor.toString(),
    feeBps: parsedMeta.oftFeeBps,
    asset,
  } as const;

  const estimatedSeconds = null;
  const expiresAt = new Date(input.now.getTime() + DEFAULT_QUOTE_TTL_MS).toISOString();
  const quoteId = `qt_lz_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;

  const preparedPayload: Record<string, unknown> = {
    rail: 'layerzero',
    srcEid: sourceSpec.layerZero.eid,
    dstEid: destSpec.layerZero.eid,
    endpointV2: sourceSpec.layerZero.endpointV2,
    ...(sourceSpec.layerZero.usdt0Oft ? { oftContract: sourceSpec.layerZero.usdt0Oft } : {}),
    recipientBytes32,
    amountSourceMinor,
    expectedDestinationMinor: afterTokenFee.toString(),
    discoveryStep: { minAmountLD: '0' },
    executionStep: { minAmountLD: minAmountLd, maxSlippageBps: slippageBps },
    messagingFee,
    oftTokenFee,
    configuredDvns: parsedMeta.activeDvns,
    recipientPrecheck,
  };

  return {
    quoteId,
    selectedRail: 'layerzero',
    mode,
    sourceChain: sourceSpec.chainId,
    destinationChain: destSpec.chainId,
    asset,
    sourceAddress: input.sourceAddress,
    destinationAddress: input.destinationAddress,
    isOwnTreasuryDestination: input.isOwnTreasuryDestination,
    amountSourceMinor,
    expectedDestinationMinor: afterTokenFee.toString(),
    dustRetainedSourceMinor: scaled.dustRetainedSourceMinor,
    amountUsdCents,
    bridgeFeeUsdCents,
    slippageBps,
    nativeGasFeeStroopsOrWei: messagingFee.nativeFee,
    estimatedSeconds,
    expiresAt,
    warnings: [...input.warnings],
    preparedPayload,
    railDetails: {
      srcEid: sourceSpec.layerZero.eid,
      dstEid: destSpec.layerZero.eid,
      recipientBytes32,
      activeDvnCount: parsedMeta.activeDvnCount,
      configuredDvns: parsedMeta.activeDvns,
      messagingFee,
      oftTokenFee,
      minAmountLd,
      recipientPrecheck,
    },
    layerZeroCheck,
  };
}

function resolveValidatedAxelarChainId(spec: TreasuryChainSpec, env?: TreasuryWorkerEnv): string {
  if (!spec.axelar) {
    throw new ToolExecutionError(
      `Axelar is not configured for ${spec.chainId}.`,
      400,
      'DENY_AXELAR_CHAIN_NAME_INVALID'
    );
  }
  const candidate =
    spec.chainId === 'stellar-testnet' && env?.AXELAR_STELLAR_TESTNET_CHAIN_ID?.trim()
      ? env.AXELAR_STELLAR_TESTNET_CHAIN_ID.trim()
      : spec.axelar.axelarId;
  return validateAxelarChainId(candidate, spec.environment);
}

function parseAxelarGasFeeResponse(payload: unknown): {
  readonly gasFeeMinor: string;
  readonly flowRemainingMinor?: string;
  readonly flowLimitExceeded?: boolean;
} | null {
  if (typeof payload === 'string' && UNSIGNED_INT_RE.test(payload.trim())) {
    return { gasFeeMinor: payload.trim() };
  }
  if (typeof payload === 'number' && Number.isSafeInteger(payload) && payload >= 0) {
    return { gasFeeMinor: String(payload) };
  }
  if (!isRecord(payload)) return null;

  const rawFee = payload['result'] ?? payload['gasFee'] ?? payload['fee'];
  let gasFeeMinor: string | undefined;
  if (typeof rawFee === 'string' && UNSIGNED_INT_RE.test(rawFee.trim())) {
    gasFeeMinor = rawFee.trim();
  } else if (typeof rawFee === 'number' && Number.isSafeInteger(rawFee) && rawFee >= 0) {
    gasFeeMinor = String(rawFee);
  }
  if (!gasFeeMinor) return null;

  const rawFlowRemaining = asNonEmptyString(payload['flowRemaining']);
  const flowRemainingMinor =
    rawFlowRemaining && UNSIGNED_INT_RE.test(rawFlowRemaining) ? rawFlowRemaining : undefined;
  const flowLimitExceeded = payload['flowLimitExceeded'] === true;

  return {
    gasFeeMinor,
    ...(flowRemainingMinor !== undefined ? { flowRemainingMinor } : {}),
    ...(flowLimitExceeded ? { flowLimitExceeded } : {}),
  };
}

async function quoteAxelarRail(input: {
  readonly sourceSpec: TreasuryChainSpec;
  readonly destSpec: TreasuryChainSpec;
  readonly asset: TreasuryAssetSymbol;
  readonly mode: TreasuryTransferMode;
  readonly sourceAddress: string;
  readonly destinationAddress: string;
  readonly isOwnTreasuryDestination: boolean;
  readonly amountMinor?: string;
  readonly amountUsdCents?: number;
  readonly sourceDecimals?: number;
  readonly destinationDecimals?: number;
  readonly itsTokenId?: string;
  readonly gmpSourceChain?: string;
  readonly gmpSourceAddress?: string;
  readonly warnings: readonly string[];
  readonly env?: TreasuryWorkerEnv;
  readonly fetchFn: typeof fetch;
  readonly now: Date;
}): Promise<TreasuryLiveQuoteResult> {
  const { sourceSpec, destSpec, asset, mode } = input;
  if (!sourceSpec.axelar || !destSpec.axelar) {
    throw new ToolExecutionError(
      `Axelar is not active on ${sourceSpec.chainId} -> ${destSpec.chainId}.`,
      400,
      'DENY_RAIL_UNSUPPORTED_FOR_ROUTE'
    );
  }

  let srcAxelarId: string;
  let dstAxelarId: string;
  let axelarChainNamesValid = true;
  try {
    srcAxelarId = resolveValidatedAxelarChainId(sourceSpec, input.env);
    dstAxelarId = resolveValidatedAxelarChainId(destSpec, input.env);
  } catch (err) {
    axelarChainNamesValid = false;
    throw new ToolExecutionError(
      err instanceof Error ? err.message : 'Invalid Axelar chain name.',
      403,
      'DENY_AXELAR_CHAIN_NAME_INVALID'
    );
  }

  const gmpApiUrl = assertSafeStellarHttpsUrl(
    (
      input.env?.AXELAR_GMP_API_URL?.trim() ||
      (sourceSpec.environment === 'mainnet'
        ? DEFAULT_AXELAR_GMP_MAINNET_URL
        : DEFAULT_AXELAR_GMP_TESTNET_URL)
    ).replace(/\/+$/, ''),
    'Axelarscan GMP API'
  );

  const gasLimit = axelarGasLimit(
    input.env?.AXELAR_GAS_LIMITS,
    sourceSpec.chainId,
    destSpec.chainId,
    mode
  );
  if (!gasLimit)
    throw new ProviderNotConfiguredError(
      'AXELAR_GMP_API',
      ['AXELAR_GAS_LIMITS'],
      'The destination execution gas limit is unavailable.'
    );
  let gasRes: Response;
  try {
    gasRes = await fetchSafeStellarHttps(
      input.fetchFn,
      gmpApiUrl,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          method: 'estimateGasFee',
          sourceChain: srcAxelarId,
          destinationChain: dstAxelarId,
          gasLimit,
        }),
      },
      'Axelarscan GMP API'
    );
  } catch (err) {
    throw new ProviderNotConfiguredError(
      'AXELAR_GMP_API',
      ['AXELAR_GMP_API_URL'],
      `Axelarscan gas estimate failed: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  if (!gasRes.ok) {
    throw new ProviderNotConfiguredError(
      'AXELAR_GMP_API',
      ['AXELAR_GMP_API_URL'],
      `Axelarscan GMP API returned HTTP ${gasRes.status}.`
    );
  }

  const gasJson: unknown = await gasRes.json().catch(() => null);
  const parsedGas = parseAxelarGasFeeResponse(gasJson);
  if (!parsedGas) {
    throw new ProviderNotConfiguredError(
      'AXELAR_GMP_API',
      ['AXELAR_GMP_API_URL'],
      'Axelarscan GMP API returned an invalid gas fee response.'
    );
  }

  const sourceDecimals = resolveAssetDecimals(sourceSpec, asset, input.sourceDecimals);
  const destDecimals = resolveAssetDecimals(destSpec, asset, input.destinationDecimals);
  const { amountSourceMinor, amountUsdCents } = resolveAmountAndUsdCents({
    amountMinor: input.amountMinor,
    amountUsdCents: input.amountUsdCents,
    sourceDecimals,
    mode,
  });

  const scaled = scaleTokenDecimals({
    amountMinor: amountSourceMinor,
    fromDecimals: sourceDecimals,
    toDecimals: destDecimals,
    mode: sourceDecimals > destDecimals ? 'truncate_dust' : 'exact',
  });

  const canonicalItsTokenId =
    input.itsTokenId !== undefined && isBytes32Hex(input.itsTokenId.trim())
      ? input.itsTokenId.trim().toLowerCase()
      : undefined;

  const withinFlowLimit =
    parsedGas.flowLimitExceeded === true
      ? false
      : parsedGas.flowRemainingMinor !== undefined
        ? BigInt(amountSourceMinor) <= BigInt(parsedGas.flowRemainingMinor)
        : true;

  const axelarCheck: AxelarPolicyCheck = {
    axelarChainNamesValid,
    payGasBeforeCallEnforced: true,
    withinFlowLimit,
    ...(canonicalItsTokenId !== undefined
      ? { itsTokenId: canonicalItsTokenId }
      : input.itsTokenId !== undefined
        ? { itsTokenId: '' }
        : {}),
    ...(input.gmpSourceChain ? { gmpSourceChain: input.gmpSourceChain } : {}),
    ...(input.gmpSourceAddress ? { gmpSourceAddress: input.gmpSourceAddress } : {}),
  };

  const warnings = [...input.warnings];
  const isL2ToStellar = sourceSpec.isL2AsymmetricFinality && destSpec.family === 'stellar';
  if (isL2ToStellar) {
    warnings.push(
      `Asymmetric L2 finality: ${sourceSpec.displayName} -> ${destSpec.displayName} over Axelar enters awaiting_l1_finality.`
    );
  }

  const estimatedSeconds = null;
  const expiresAt = new Date(input.now.getTime() + DEFAULT_QUOTE_TTL_MS).toISOString();
  const quoteId = `qt_axl_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;

  // Axelar Stellar GMP requires AxelarGasService.pay_gas strictly before AxelarGateway.call_contract with the same sender.
  const orderedOperations = [
    {
      step: 1,
      contract: sourceSpec.axelar.gasService,
      method: 'pay_gas',
      sender: input.sourceAddress,
      gasAmount: parsedGas.gasFeeMinor,
      gasAsset: sourceSpec.nativeGasAsset,
    },
    mode === 'its_transfer' || asset === 'ITS_TOKEN'
      ? {
          step: 2,
          contract: sourceSpec.axelar.its,
          method: 'interchain_transfer',
          sender: input.sourceAddress,
          tokenId: canonicalItsTokenId ?? null,
          destinationChain: dstAxelarId,
          destinationAddress: input.destinationAddress,
          amount: amountSourceMinor,
        }
      : {
          step: 2,
          contract: sourceSpec.axelar.gateway ?? sourceSpec.axelar.its,
          method: 'call_contract',
          sender: input.sourceAddress,
          destinationChain: dstAxelarId,
          destinationAddress: input.destinationAddress,
        },
  ];

  const preparedPayload: Record<string, unknown> = {
    rail: 'axelar',
    mode,
    sourceChainAxelarId: srcAxelarId,
    destinationChainAxelarId: dstAxelarId,
    gasService: sourceSpec.axelar.gasService,
    its: sourceSpec.axelar.its,
    ...(sourceSpec.axelar.gateway ? { gateway: sourceSpec.axelar.gateway } : {}),
    payGasBeforeCallEnforced: true,
    operations: orderedOperations,
    ...(canonicalItsTokenId ? { itsTokenId: canonicalItsTokenId } : {}),
    sourceDecimals,
    destinationDecimals: destDecimals,
    amountSourceMinor,
    expectedDestinationMinor: scaled.scaledMinor,
    gasLimit,
    nativeGasFeeMinor: parsedGas.gasFeeMinor,
    nativeGasAsset: sourceSpec.nativeGasAsset,
  };

  return {
    quoteId,
    selectedRail: 'axelar',
    mode,
    sourceChain: sourceSpec.chainId,
    destinationChain: destSpec.chainId,
    asset,
    sourceAddress: input.sourceAddress,
    destinationAddress: input.destinationAddress,
    isOwnTreasuryDestination: input.isOwnTreasuryDestination,
    amountSourceMinor,
    expectedDestinationMinor: scaled.scaledMinor,
    dustRetainedSourceMinor: scaled.dustRetainedSourceMinor,
    amountUsdCents,
    bridgeFeeUsdCents: 0,
    slippageBps: 0,
    nativeGasFeeStroopsOrWei: parsedGas.gasFeeMinor,
    estimatedSeconds,
    expiresAt,
    warnings,
    preparedPayload,
    railDetails: {
      sourceChainAxelarId: srcAxelarId,
      destinationChainAxelarId: dstAxelarId,
      payGasBeforeCallEnforced: true,
      withinFlowLimit,
      ...(canonicalItsTokenId ? { itsTokenId: canonicalItsTokenId } : {}),
      nativeGasFeeMinor: parsedGas.gasFeeMinor,
      nativeGasAsset: sourceSpec.nativeGasAsset,
    },
    axelarCheck,
  };
}

async function trackLiveTreasuryTransfer(input: {
  readonly transfer: TreasuryTransferStoreRecord;
  readonly env?: TreasuryWorkerEnv;
  readonly fetchFn: typeof fetch;
}): Promise<TreasuryLiveTrackResult> {
  const { transfer } = input;
  const txHash = transfer.sourceTxHash;
  if (!txHash) {
    return {
      status: transfer.status,
      destinationTxHash: transfer.destinationTxHash,
      externalMessageId: transfer.externalMessageId,
      explorerUrl: null,
      rawStatus: transfer.status,
      details: {},
    };
  }

  const sourceSpec = isTreasuryChainId(transfer.sourceChain)
    ? TREASURY_CHAIN_REGISTRY[transfer.sourceChain]
    : undefined;

  if (transfer.rail === 'cctp') {
    if (!sourceSpec?.cctp) {
      throw new ProviderNotConfiguredError(
        'CIRCLE_IRIS_V2',
        ['IRIS_API_BASE_URL'],
        `Missing CCTP chain config for ${transfer.sourceChain}.`
      );
    }
    const irisBaseUrl = (
      input.env?.IRIS_API_BASE_URL?.trim() || sourceSpec.cctp.irisApiBaseUrl
    ).replace(/\/+$/, '');
    const url = assertSafeStellarHttpsUrl(
      `${irisBaseUrl}/v2/messages/${sourceSpec.cctp.domain}?transactionHash=${encodeURIComponent(txHash)}`,
      'Circle Iris V2 messages API'
    );
    let res: Response;
    try {
      res = await fetchSafeStellarHttps(
        input.fetchFn,
        url,
        { method: 'GET', headers: { accept: 'application/json' } },
        'Circle Iris V2 messages API'
      );
    } catch (err) {
      throw new ProviderNotConfiguredError(
        'CIRCLE_IRIS_V2',
        ['IRIS_API_BASE_URL'],
        `Circle Iris V2 tracking failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    if (!res.ok) {
      throw new ProviderNotConfiguredError(
        'CIRCLE_IRIS_V2',
        ['IRIS_API_BASE_URL'],
        `Circle Iris V2 messages API returned HTTP ${res.status}.`
      );
    }
    const json = (await res.json().catch(() => null)) as {
      messages?: Array<Record<string, unknown>>;
    } | null;
    const msg = Array.isArray(json?.messages) ? json.messages[0] : undefined;
    const rawStatus = asNonEmptyString(msg?.['status'])?.toLowerCase() ?? 'pending';
    const destTxHash =
      asNonEmptyString(msg?.['destinationTxHash']) ??
      asNonEmptyString(msg?.['destTxHash']) ??
      transfer.destinationTxHash;
    const mappedStatus: TreasuryTransferStatus =
      rawStatus === 'complete'
        ? destTxHash
          ? 'completed'
          : 'destination_pending_relay'
        : 'attesting_or_verifying';

    return {
      status: mappedStatus,
      destinationTxHash: destTxHash ?? null,
      externalMessageId: asNonEmptyString(msg?.['eventNonce']) ?? transfer.externalMessageId,
      explorerUrl: null,
      rawStatus,
      details: {
        ...(asNonEmptyString(msg?.['attestation'])
          ? { attestationPresent: true }
          : { attestationPresent: false }),
        ...(asNonEmptyString(msg?.['eventNonce']) ? { eventNonce: msg?.['eventNonce'] } : {}),
      },
    };
  }

  if (transfer.rail === 'layerzero') {
    const isMainnet = sourceSpec?.environment === 'mainnet';
    const scanBaseUrl = (
      input.env?.LAYERZERO_SCAN_URL?.trim() ||
      (isMainnet ? DEFAULT_LZ_SCAN_MAINNET_URL : DEFAULT_LZ_SCAN_TESTNET_URL)
    ).replace(/\/+$/, '');
    const url = assertSafeStellarHttpsUrl(
      `${scanBaseUrl}/messages/tx/${encodeURIComponent(txHash)}`,
      'LayerZero Scan API'
    );
    let res: Response;
    try {
      res = await fetchSafeStellarHttps(
        input.fetchFn,
        url,
        { method: 'GET', headers: { accept: 'application/json' } },
        'LayerZero Scan API'
      );
    } catch (err) {
      throw new ProviderNotConfiguredError(
        'LAYERZERO_SCAN',
        ['LAYERZERO_SCAN_URL'],
        `LayerZero Scan tracking failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    if (!res.ok) {
      throw new ProviderNotConfiguredError(
        'LAYERZERO_SCAN',
        ['LAYERZERO_SCAN_URL'],
        `LayerZero Scan returned HTTP ${res.status}.`
      );
    }
    const json = (await res.json().catch(() => null)) as {
      data?: Array<Record<string, unknown>>;
    } | null;
    const item = Array.isArray(json?.data) ? json.data[0] : undefined;
    const statusObj = isRecord(item?.['status']) ? item['status'] : undefined;
    const rawStatus = (
      asNonEmptyString(statusObj?.['name']) ??
      asNonEmptyString(item?.['status']) ??
      'INFLIGHT'
    ).toUpperCase();
    const destObj = isRecord(item?.['destination']) ? item['destination'] : undefined;
    const destTxObj = isRecord(destObj?.['tx']) ? destObj['tx'] : undefined;
    const dstTxHash =
      asNonEmptyString(destTxObj?.['txHash']) ??
      asNonEmptyString(item?.['dstTxHash']) ??
      transfer.destinationTxHash;
    const guid = asNonEmptyString(item?.['guid']) ?? transfer.externalMessageId;

    let mappedStatus: TreasuryTransferStatus = 'attesting_or_verifying';
    if (rawStatus === 'DELIVERED') {
      mappedStatus = 'completed';
    } else if (
      rawStatus === 'FAILED' ||
      rawStatus === 'BLOCKED' ||
      rawStatus === 'PAYLOAD_STORED'
    ) {
      mappedStatus = 'failed_stranded';
    }

    return {
      status: mappedStatus,
      destinationTxHash: dstTxHash ?? null,
      externalMessageId: guid ?? null,
      explorerUrl: `${isMainnet ? 'https://layerzeroscan.com' : 'https://testnet.layerzeroscan.com'}/tx/${txHash}`,
      rawStatus,
      details: guid ? { guid } : {},
    };
  }

  const isMainnet = sourceSpec?.environment === 'mainnet';
  const gmpApiUrl = assertSafeStellarHttpsUrl(
    (
      input.env?.AXELAR_GMP_API_URL?.trim() ||
      (isMainnet ? DEFAULT_AXELAR_GMP_MAINNET_URL : DEFAULT_AXELAR_GMP_TESTNET_URL)
    ).replace(/\/+$/, ''),
    'Axelarscan GMP API'
  );
  let res: Response;
  try {
    res = await fetchSafeStellarHttps(
      input.fetchFn,
      gmpApiUrl,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ method: 'searchGMP', txHash }),
      },
      'Axelarscan GMP API'
    );
  } catch (err) {
    throw new ProviderNotConfiguredError(
      'AXELAR_GMP_API',
      ['AXELAR_GMP_API_URL'],
      `Axelarscan searchGMP failed: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  if (!res.ok) {
    throw new ProviderNotConfiguredError(
      'AXELAR_GMP_API',
      ['AXELAR_GMP_API_URL'],
      `Axelarscan searchGMP returned HTTP ${res.status}.`
    );
  }

  const json = (await res.json().catch(() => null)) as {
    data?: Array<Record<string, unknown>>;
  } | null;
  const item = Array.isArray(json?.data) ? json.data[0] : undefined;
  const rawStatus = (asNonEmptyString(item?.['status']) ?? 'confirming').toLowerCase();
  const executedObj = isRecord(item?.['executed']) ? item['executed'] : undefined;
  const dstTxHash =
    asNonEmptyString(executedObj?.['transactionHash']) ??
    asNonEmptyString(item?.['dstTxHash']) ??
    transfer.destinationTxHash;
  const externalMessageId =
    asNonEmptyString(item?.['id']) ??
    asNonEmptyString(item?.['message_id']) ??
    transfer.externalMessageId;

  let mappedStatus: TreasuryTransferStatus = 'attesting_or_verifying';
  if (rawStatus === 'executed') {
    mappedStatus = 'completed';
  } else if (rawStatus === 'error' || rawStatus === 'insufficient_fee') {
    mappedStatus = 'failed_stranded';
  } else if (
    (rawStatus === 'confirming' || rawStatus === 'source_gateway_called') &&
    sourceSpec?.isL2AsymmetricFinality
  ) {
    mappedStatus = 'awaiting_l1_finality';
  }

  return {
    status: mappedStatus,
    destinationTxHash: dstTxHash ?? null,
    externalMessageId: externalMessageId ?? null,
    explorerUrl: `${isMainnet ? 'https://axelarscan.io' : 'https://testnet.axelarscan.io'}/gmp/${txHash}`,
    rawStatus,
    details: externalMessageId ? { messageId: externalMessageId } : {},
  };
}

export async function verifyTreasuryRequestAuth(input: {
  readonly resolveStore: () => Promise<HarnessStore>;
  readonly method: string;
  readonly url: string;
  readonly rawBody: string;
  readonly headers: Headers;
  readonly env?: TreasuryWorkerEnv;
  readonly hmacSecret?: string;
  readonly authSessionSecret?: string;
  readonly requestedWorkspaceId?: string;
  readonly mutating: boolean;
  readonly now?: () => Date;
}): Promise<VerifyTreasuryRequestAuthResult> {
  const hmacSecret =
    input.hmacSecret?.trim() || input.env?.HARNESS_HMAC_SECRET?.trim() || undefined;
  const authSessionSecret =
    input.authSessionSecret?.trim() || input.env?.AUTH_SESSION_SECRET?.trim() || undefined;

  if (!hmacSecret && !authSessionSecret) {
    return {
      ok: false,
      status: 503,
      code: 'TREASURY_AUTH_NOT_CONFIGURED',
      error:
        'Cross-chain treasury endpoints require HARNESS_HMAC_SECRET or AUTH_SESSION_SECRET to be configured.',
    };
  }

  const nowSeconds = Math.floor((input.now ? input.now() : new Date()).getTime() / 1000);
  const authHeader = input.headers.get('authorization');
  const sigHeader = input.headers.get(HARNESS_SIGNATURE_HEADER) ?? undefined;
  const headerWorkspaceId = input.headers.get('x-workspace-id')?.trim() || undefined;
  const headerActorId = input.headers.get('x-actor-id')?.trim() || undefined;
  const explicitWorkspaceId = input.requestedWorkspaceId?.trim() || headerWorkspaceId;

  if (authHeader !== null) {
    const bearerSecret = authSessionSecret;
    if (!bearerSecret) {
      return {
        ok: false,
        status: 401,
        code: 'UNAUTHORIZED',
        error: 'Bearer token verification secret is not configured.',
      };
    }
    const verified = await verifyMcpGrant(
      await input.resolveStore(),
      authHeader,
      bearerSecret,
      nowSeconds,
      input.env
    );
    if (!verified.ok) {
      return {
        ok: false,
        status: verified.status,
        code: verified.status === 403 ? 'FORBIDDEN' : 'UNAUTHORIZED',
        error: `Invalid Bearer token (${verified.reason}).`,
      };
    }
    if (explicitWorkspaceId && explicitWorkspaceId !== verified.claims.workspaceId) {
      return {
        ok: false,
        status: 403,
        code: 'WORKSPACE_SCOPE_MISMATCH',
        error: `Bearer token is scoped to workspace "${verified.claims.workspaceId}", not "${explicitWorkspaceId}".`,
      };
    }
    if (
      verified.claims.scope !== 'workspace' ||
      (verified.claims.toolsets && !verified.claims.toolsets.includes('wallet'))
    ) {
      return {
        ok: false,
        status: 403,
        code: 'FORBIDDEN',
        error: 'A workspace token with wallet access is required.',
      };
    }
    if (input.mutating && verified.claims.readOnly) {
      return {
        ok: false,
        status: 403,
        code: 'READ_ONLY_TOKEN',
        error: 'Read-only Bearer tokens cannot mutate treasury policy or transfers.',
      };
    }
    return {
      ok: true,
      auth: {
        workspaceId: verified.claims.workspaceId,
        actorId: verified.claims.sub,
        readOnly: verified.claims.readOnly,
        authKind: 'bearer',
      },
    };
  }

  if (sigHeader && hmacSecret) {
    if (!headerWorkspaceId || !headerActorId || headerWorkspaceId !== explicitWorkspaceId) {
      return {
        ok: false,
        status: 401,
        code: 'UNAUTHORIZED',
        error: 'A matching signed workspace and actor are required.',
      };
    }
    const parsedUrl = new URL(input.url);
    const canonical = buildTreasuryHmacMessage(
      input.method,
      parsedUrl.pathname,
      parsedUrl.search,
      input.rawBody,
      { workspaceId: headerWorkspaceId, actorId: headerActorId }
    );
    const verified = await verifyHmacPayload(canonical, sigHeader, hmacSecret, { nowSeconds });
    if (!verified.ok) {
      return {
        ok: false,
        status: 401,
        code: 'UNAUTHORIZED',
        error: `Invalid HMAC signature (${verified.reason}).`,
      };
    }
    return {
      ok: true,
      auth: {
        workspaceId: headerWorkspaceId,
        actorId: headerActorId,
        readOnly: false,
        authKind: 'hmac',
      },
    };
  }

  return {
    ok: false,
    status: 401,
    code: 'UNAUTHORIZED',
    error: 'Missing valid Authorization Bearer token or x-harness-signature header.',
  };
}

export async function reviewTreasuryPolicy(
  store: HarnessStore,
  session: ParsedApprovalSession,
  nowIso: string
) {
  const { record, prepared, actionMetadata } = session;
  const { intent } = prepared;
  const mismatch = { ok: false, code: 'TREASURY_APPROVAL_MISMATCH' } as const;
  const parsed = TreasuryPolicyTermsSchema.safeParse(actionMetadata);
  if (!parsed.success || !record.approvalId) return mismatch;
  const terms = parsed.data;
  if (
    record.sessionKind !== 'policy_update' ||
    prepared.payloadEncoding !== 'local-action-json' ||
    prepared.unsignedPayload !== JSON.stringify(actionMetadata) ||
    intent.actionKind !== 'update_treasury_policy' ||
    intent.lane !== 'treasury_settlement' ||
    intent.intentId !== record.intentId ||
    intent.beneficiaryId !== record.approvalId ||
    intent.customerId !== record.customerId ||
    terms.customerId !== record.customerId ||
    terms.workspaceId !== record.workspaceId ||
    terms.proposedPolicy.workspaceId !== record.workspaceId ||
    intent.displayAmountCents !== terms.proposedPolicy.maxDailyVolumeUsdCents ||
    intent.expiresAt !== record.expiresAt ||
    intent.nonce !==
      'tr_' + record.intentId + '_' + (await computeTreasuryPolicyIntentHash(terms)) ||
    prepared.intentHash !== (await computeIntentHash(intent))
  )
    return mismatch;
  const [approval, current] = await Promise.all([
    store.getPendingApproval(record.approvalId),
    store.getTreasuryPolicy(record.workspaceId),
  ]);
  if (
    !approval ||
    approval.status !== 'pending' ||
    approval.expiresAt <= nowIso ||
    approval.expiresAt !== record.expiresAt ||
    approval.actionType !== 'wallet.update_treasury_policy' ||
    approval.workspaceId !== terms.workspaceId ||
    approval.createdByUserId !== terms.customerId ||
    approval.payload['workspaceId'] !== terms.workspaceId ||
    approval.payload['customerId'] !== terms.customerId ||
    approval.payload['currentPolicyVersion'] !== terms.currentPolicyVersion ||
    approval.payload['requiresPasskey'] !== true ||
    canonicalizeJsonValue(approval.payload['proposedPolicy']) !==
      canonicalizeJsonValue(terms.proposedPolicy)
  )
    return mismatch;
  if (
    (current?.policyVersion ?? 0) !== terms.currentPolicyVersion ||
    (current && current.customerId !== terms.customerId)
  )
    return treasuryPolicyChanged;
  return {
    ok: true,
    approval,
    terms,
    currentPolicy: current ? storePolicyToCorePolicy(current) : null,
  } as const;
}

export async function commitTreasuryPolicyApproval(
  store: HarnessStore,
  session: ParsedApprovalSession,
  nowIso: string
) {
  const authorization = session.record.executionResult?.['submission'];
  if (
    !session.record.consumedAt ||
    !isRecord(authorization) ||
    authorization['status'] !== 'authorized' ||
    authorization['intentId'] !== session.record.intentId ||
    authorization['intentHash'] !== session.prepared.intentHash
  )
    return { ok: false, code: 'TREASURY_APPROVAL_MISMATCH' } as const;
  const reviewed = await reviewTreasuryPolicy(store, session, nowIso);
  if (!reviewed.ok) return reviewed;
  const policy = await commitTreasuryPolicy({
    store,
    ...reviewed.terms,
    approval: reviewed.approval,
    nowIso,
  });
  return policy ? ({ ok: true, policy } as const) : treasuryPolicyChanged;
}

async function commitTreasuryPolicy(
  input: TreasuryPolicyTerms & {
    readonly store: HarnessStore;
    readonly approval?: PendingApprovalRecord;
    readonly nowIso: string;
  }
): Promise<TreasuryPolicyStoreRecord | null> {
  const committed = await input.store.upsertTreasuryPolicy({
    workspaceId: input.workspaceId,
    customerId: input.customerId,
    expectedPolicyVersion: input.currentPolicyVersion,
    pendingApproval: input.approval,
    enabled: input.proposedPolicy.enabled,
    killSwitchEngaged: input.proposedPolicy.killSwitchEngaged,
    environment: input.proposedPolicy.environment,
    allowedRails: input.proposedPolicy.allowedRails,
    allowedChains: input.proposedPolicy.allowedChains,
    allowedAssets: input.proposedPolicy.allowedAssets,
    allowedDestinations: input.proposedPolicy.allowedDestinationAddresses,
    requireOwnTreasuryDestination: input.proposedPolicy.requireOwnTreasuryDestination,
    maxSingleTransferUsdCents: input.proposedPolicy.maxSingleTransferUsdCents,
    maxDailyVolumeUsdCents: input.proposedPolicy.maxDailyVolumeUsdCents,
    maxWeeklyVolumeUsdCents: input.proposedPolicy.maxWeeklyVolumeUsdCents,
    maxSlippageBps: input.proposedPolicy.maxSlippageBps,
    maxBridgeFeeUsdCents: input.proposedPolicy.maxBridgeFeeUsdCents,
    maxNativeGasStroops: input.proposedPolicy.maxNativeGasStroops,
    minLayerzeroDvnCount: input.proposedPolicy.minLayerZeroDvnCount,
    requiredLayerzeroDvns: input.proposedPolicy.requiredLayerZeroDvns,
    allowedAxelarItsTokenIds: input.proposedPolicy.allowedAxelarItsTokenIds,
    cooldownSeconds: input.proposedPolicy.cooldownSeconds,
    updatedByUserId: input.customerId,
    updatedAt: input.nowIso,
  });
  if (!committed) return null;

  await input.store.recordAuditEvent({
    workspaceId: input.workspaceId,
    actorUserId: input.customerId,
    category: 'treasury',
    action: 'treasury.policy_committed',
    targetType: 'treasury_policy',
    targetId: input.workspaceId,
    metadata: {
      policyVersion: committed.policyVersion,
      approvalId: committed.updatedByApprovalId,
      environment: committed.environment,
      killSwitchEngaged: committed.killSwitchEngaged,
      enabled: committed.enabled,
    },
  });

  return committed;
}

export async function applyTreasuryApprovalDecision(input: {
  readonly store: HarnessStore;
  readonly approval: PendingApprovalRecord;
  readonly decision: 'approved' | 'rejected' | 'cancelled';
  readonly actorId: string;
  readonly nowIso: string;
}): Promise<{
  readonly treasuryPolicy?: TreasuryPolicyStoreRecord;
  readonly treasuryTransfer?: TreasuryTransferStoreRecord;
}> {
  const { store, approval, decision, actorId, nowIso } = input;

  if (approval.actionType === 'wallet.update_treasury_policy' && decision !== 'approved') {
    await store.recordAuditEvent({
      workspaceId: approval.workspaceId,
      actorUserId: actorId,
      category: 'treasury',
      action: `treasury.policy_update_${decision}`,
      targetType: 'pending_approval',
      targetId: approval.id,
    });
    return {};
  }

  if (approval.actionType === 'wallet.execute_treasury_transfer') {
    const transfer = await store.getTreasuryTransferByApprovalId(approval.id);
    if (
      !transfer ||
      transfer.transferId !== approval.payload['transferId'] ||
      transfer.workspaceId !== approval.workspaceId ||
      transfer.customerId !== actorId ||
      approval.createdByUserId !== actorId ||
      approval.status !== decision
    )
      return {};

    const nextStatus: TreasuryTransferStatusDb = decision === 'approved' ? 'approved' : 'cancelled';
    if (!canTransitionTreasuryTransferStatus(transfer.status, nextStatus)) {
      return { treasuryTransfer: transfer };
    }

    const updated = await store.saveTreasuryTransfer({
      ...transfer,
      status: nextStatus,
      history: [
        ...transfer.history,
        {
          status: nextStatus,
          at: nowIso,
          actorId,
          approvalId: approval.id,
          decision,
        },
      ],
      updatedAt: nowIso,
    });

    await store.recordAuditEvent({
      workspaceId: approval.workspaceId,
      actorUserId: actorId,
      category: 'treasury',
      action:
        nextStatus === 'approved' ? 'treasury.transfer_approved' : 'treasury.transfer_cancelled',
      targetType: 'treasury_transfer',
      targetId: updated.transferId,
      metadata: {
        approvalId: approval.id,
        rail: updated.rail,
        amountUsdCents: updated.amountUsdCents,
      },
    });

    return { treasuryTransfer: updated };
  }

  return {};
}

interface TreasuryCoreDeps {
  readonly store: HarnessStore;
  readonly env?: TreasuryWorkerEnv;
  readonly approvalPublicUrl?: string;
  readonly submitTreasurySourceImpl?: TreasurySourceSubmitter;
  readonly fetchFn: typeof fetch;
  readonly now: () => Date;
}

async function resolveOwnTreasuryDestination(input: {
  readonly store: HarnessStore;
  readonly workspaceId: string;
  readonly destinationAddress: string;
  readonly destSpec: TreasuryChainSpec;
  readonly policy: TreasuryPolicyStoreRecord | null;
  readonly explicitOwnFlag?: boolean;
}): Promise<boolean> {
  if (input.explicitOwnFlag === false) return false;
  const walletByDest = await input.store.getCustomerWalletByAddress(input.destinationAddress);
  if (walletByDest) {
    return walletByDest.workspaceId === input.workspaceId;
  }
  if (!input.policy) return input.explicitOwnFlag === true;
  const normalizedDest = normalizeTreasuryAddress(input.destinationAddress, input.destSpec.family);
  const allowed = new Set(
    input.policy.allowedDestinations.map((addr) =>
      addr.trim().startsWith('0x') || addr.trim().startsWith('0X')
        ? addr.trim().toLowerCase()
        : addr.trim().toUpperCase()
    )
  );
  return allowed.has(normalizedDest);
}

const positiveCost = z.string().regex(/^[1-9]\d{0,38}$/);
const sourceEstimate = z.strictObject({
  requestHash: z.string().regex(/^[a-f0-9]{64}$/),
  nativeGasFeeMinor: positiveCost,
  gasCostStroops: positiveCost,
  estimatedSeconds: z.number().int().positive().optional(),
  discoveryMinAmountLD: z.literal('0').optional(),
});
async function estimateTreasurySource(
  binding: TreasuryWorkerEnv['TREASURY_SOURCE_SUBMITTER'],
  policy: TreasuryPolicyStoreRecord,
  quote: TreasuryLiveQuoteResult
) {
  if (!binding) return null;
  const terms = {
    workspaceId: policy.workspaceId,
    customerId: policy.customerId,
    policyVersion: policy.policyVersion,
    quoteId: quote.quoteId,
    expiresAt: quote.expiresAt,
    sourceChain: quote.sourceChain,
    destinationChain: quote.destinationChain,
    sourceAddress: quote.sourceAddress,
    destinationAddress: quote.destinationAddress,
    rail: quote.selectedRail,
    asset: quote.asset,
    amountSourceMinor: quote.amountSourceMinor,
    expectedDestinationMinor: quote.expectedDestinationMinor,
    preparedPayload: quote.preparedPayload,
  };
  const requestHash = await sha256Hex(canonicalizeJsonValue(terms));
  try {
    const response = await binding.fetch(
      new Request('https://treasury.internal/v1/estimates', {
        method: 'POST',
        redirect: 'manual',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestHash, terms }),
      })
    );
    if (!response.ok) return null;
    const { data } = sourceEstimate.safeParse(await response.json());
    if (
      !data ||
      data.requestHash !== requestHash ||
      (quote.sourceChain.startsWith('stellar-') &&
        data.gasCostStroops !== data.nativeGasFeeMinor) ||
      (quote.selectedRail === 'layerzero' && data.discoveryMinAmountLD !== '0') ||
      (quote.nativeGasFeeStroopsOrWei !== null &&
        BigInt(data.nativeGasFeeMinor) < BigInt(quote.nativeGasFeeStroopsOrWei))
    )
      return null;
    return data;
  } catch {
    return null;
  }
}

async function quoteAndEvaluateTreasuryCore(
  deps: TreasuryCoreDeps,
  input: {
    readonly workspaceId: string;
    readonly actorId: string;
    readonly customerId?: string;
    readonly sourceChain: TreasuryChainId;
    readonly destinationChain: TreasuryChainId;
    readonly asset: TreasuryAssetSymbol;
    readonly amountMinor?: string;
    readonly amountUsdCents?: number;
    readonly sourceAddress?: string;
    readonly destinationAddress: string;
    readonly isOwnTreasuryDestination?: boolean;
    readonly preferredRail?: 'auto' | TreasuryBridgeRail;
    readonly mode?: TreasuryTransferMode;
    readonly itsTokenId?: string;
    readonly finalityPreference?: 'fast' | 'standard';
    readonly sourceDecimals?: number;
    readonly destinationDecimals?: number;
    readonly gmpSourceChain?: string;
    readonly gmpSourceAddress?: string;
    readonly staging?: boolean;
  }
): Promise<{
  readonly policy: TreasuryPolicyStoreRecord | null;
  readonly quote: TreasuryLiveQuoteResult | null;
  readonly decision: TreasuryPolicyDecision;
}> {
  const now = deps.now();
  const nowIso = now.toISOString();
  const policyRecord = await deps.store.getTreasuryPolicy(input.workspaceId);
  const corePolicy = policyRecord ? storePolicyToCorePolicy(policyRecord) : null;
  const usage = {
    dailySpentUsdCents: policyRecord?.dailySpentUsdCents ?? 0,
    dailySpentUtcDay: policyRecord?.spentDayUtcIso ?? toUtcDay(now),
    weeklySpentUsdCents: policyRecord?.weeklySpentUsdCents ?? 0,
    weeklySpentUtcWeek: policyRecord?.spentWeekUtcIso ?? toUtcIsoWeek(now),
    lastExecutedAtIso: policyRecord?.lastExecutedAt ?? null,
  };

  if (!corePolicy || !corePolicy.enabled || corePolicy.killSwitchEngaged) {
    const decision = evaluateTreasuryPolicy({
      policy: corePolicy,
      usage,
      authMethod: 'passkey_webauthn',
      sourceChain: input.sourceChain,
      destinationChain: input.destinationChain,
      asset: input.asset,
      mode: input.mode,
      preferredRail: input.preferredRail,
      destinationAddress: input.destinationAddress,
      isOwnTreasuryDestination: false,
      amountUsdCents: input.amountUsdCents ?? 1,
      slippageBps: 0,
      bridgeFeeUsdCents: 0,
      estimatedNativeGasStroops: '0',
      nonce: `quote_${crypto.randomUUID().slice(0, 12)}`,
      expiresAt: new Date(now.getTime() + DEFAULT_QUOTE_TTL_MS).toISOString(),
      quoteExpiresAt: new Date(now.getTime() + DEFAULT_QUOTE_TTL_MS).toISOString(),
      now,
    });
    return { policy: policyRecord, quote: null, decision };
  }

  const selection = selectTreasuryBridgeRail({
    sourceChain: input.sourceChain,
    destinationChain: input.destinationChain,
    asset: input.asset,
    ...(input.mode ? { mode: input.mode } : {}),
    ...(input.preferredRail ? { preferredRail: input.preferredRail } : {}),
    policy: corePolicy,
  });

  if (!selection.ok) {
    const decision = evaluateTreasuryPolicy({
      policy: corePolicy,
      usage,
      authMethod: 'passkey_webauthn',
      sourceChain: input.sourceChain,
      destinationChain: input.destinationChain,
      asset: input.asset,
      mode: input.mode,
      preferredRail: input.preferredRail,
      destinationAddress: input.destinationAddress,
      isOwnTreasuryDestination: true,
      amountUsdCents: input.amountUsdCents ?? 1,
      slippageBps: 0,
      bridgeFeeUsdCents: 0,
      estimatedNativeGasStroops: '0',
      nonce: `quote_${crypto.randomUUID().slice(0, 12)}`,
      expiresAt: new Date(now.getTime() + DEFAULT_QUOTE_TTL_MS).toISOString(),
      quoteExpiresAt: new Date(now.getTime() + DEFAULT_QUOTE_TTL_MS).toISOString(),
      now,
    });
    return { policy: policyRecord, quote: null, decision };
  }

  const sourceSpec = TREASURY_CHAIN_REGISTRY[input.sourceChain];
  const destSpec = TREASURY_CHAIN_REGISTRY[input.destinationChain];
  const route = await treasuryRoute(deps.store, configuredTreasuryRoutes(deps.env, policyRecord), {
    ...input,
    rail: selection.rail,
    mode: selection.mode,
  });
  if (input.staging && !route) {
    throw new ProviderNotConfiguredError(
      'TREASURY_SOURCE_SUBMITTER',
      ['TREASURY_ROUTES', 'TREASURY_SOURCE_SUBMITTER', 'TREASURY_WEBHOOK_SECRET'],
      'No active operator treasury route is configured for this transfer.'
    );
  }
  if (
    input.staging &&
    (input.actorId !== policyRecord?.customerId ||
      (input.customerId && input.customerId !== input.actorId) ||
      (input.sourceAddress &&
        normalizeTreasuryAddress(input.sourceAddress, sourceSpec.family) !== route?.sourceAddress))
  ) {
    throw new ToolExecutionError(
      'Only the signing operator may use this treasury account.',
      403,
      'OPERATOR_REQUIRED'
    );
  }
  if (
    input.staging &&
    (input.sourceDecimals !== undefined ||
      input.destinationDecimals !== undefined ||
      input.gmpSourceAddress !== undefined ||
      input.gmpSourceChain !== undefined)
  ) {
    throw new ToolExecutionError(
      'The selected route determines all transfer parameters.',
      400,
      'INVALID_ARGS'
    );
  }
  const sourceAddress = route?.sourceAddress ?? input.sourceAddress ?? '';
  const isOwnTreasuryDestination = await resolveOwnTreasuryDestination({
    store: deps.store,
    workspaceId: input.workspaceId,
    destinationAddress: input.destinationAddress,
    destSpec,
    policy: policyRecord,
    explicitOwnFlag: input.isOwnTreasuryDestination,
  });

  let quote: TreasuryLiveQuoteResult;
  if (selection.rail === 'cctp') {
    quote = await quoteCctpV2Rail({
      sourceSpec,
      destSpec,
      sourceAddress,
      destinationAddress: input.destinationAddress,
      isOwnTreasuryDestination,
      amountMinor: input.amountMinor,
      amountUsdCents: input.amountUsdCents,
      finalityPreference: input.finalityPreference,
      warnings: selection.warnings,
      env: deps.env,
      fetchFn: deps.fetchFn,
      now,
    });
  } else if (selection.rail === 'layerzero') {
    quote = await quoteLayerZeroV2Rail({
      sourceSpec,
      destSpec,
      asset: input.asset,
      mode: selection.mode,
      sourceAddress,
      destinationAddress: input.destinationAddress,
      isOwnTreasuryDestination,
      amountMinor: input.amountMinor,
      amountUsdCents: input.amountUsdCents,
      warnings: selection.warnings,
      env: deps.env,
      fetchFn: deps.fetchFn,
      now,
    });
  } else {
    quote = await quoteAxelarRail({
      sourceSpec,
      destSpec,
      asset: input.asset,
      mode: selection.mode,
      sourceAddress,
      destinationAddress: input.destinationAddress,
      isOwnTreasuryDestination,
      amountMinor: input.amountMinor,
      amountUsdCents: input.amountUsdCents,
      sourceDecimals: input.sourceDecimals,
      destinationDecimals: input.destinationDecimals,
      itsTokenId: input.itsTokenId,
      gmpSourceChain: input.gmpSourceChain,
      gmpSourceAddress: input.gmpSourceAddress,
      warnings: selection.warnings,
      env: deps.env,
      fetchFn: deps.fetchFn,
      now,
    });
  }

  const estimate =
    route && policyRecord
      ? await estimateTreasurySource(deps.env?.TREASURY_SOURCE_SUBMITTER, policyRecord, quote)
      : null;
  if (input.staging && !estimate)
    throw new ProviderNotConfiguredError(
      'TREASURY_SOURCE_SUBMITTER',
      ['TREASURY_SOURCE_SUBMITTER'],
      'No verified source cost is available for this transfer.'
    );
  if (estimate) {
    quote = {
      ...quote,
      nativeGasFeeStroopsOrWei: estimate.nativeGasFeeMinor,
      estimatedSeconds: estimate.estimatedSeconds ?? null,
      preparedPayload: { ...quote.preparedPayload, sourceEstimate: estimate },
      ...(quote.layerZeroCheck
        ? {
            layerZeroCheck: {
              ...quote.layerZeroCheck,
              discoveredWithZeroFloor: estimate.discoveryMinAmountLD === '0',
            },
          }
        : {}),
    };
  }
  const decision = evaluateTreasuryPolicy({
    policy: corePolicy,
    usage,
    authMethod: 'passkey_webauthn',
    sourceChain: input.sourceChain,
    destinationChain: input.destinationChain,
    asset: input.asset,
    mode: quote.mode,
    preferredRail: quote.selectedRail,
    destinationAddress: input.destinationAddress,
    isOwnTreasuryDestination: quote.isOwnTreasuryDestination,
    amountUsdCents: quote.amountUsdCents,
    slippageBps: quote.slippageBps,
    bridgeFeeUsdCents: quote.bridgeFeeUsdCents,
    estimatedNativeGasStroops: estimate?.gasCostStroops ?? null,
    nonce: `nonce_${quote.quoteId}`,
    expiresAt: quote.expiresAt,
    quoteExpiresAt: quote.expiresAt,
    ...(quote.cctpCheck ? { cctpCheck: quote.cctpCheck } : {}),
    ...(quote.layerZeroCheck ? { layerZeroCheck: quote.layerZeroCheck } : {}),
    ...(quote.axelarCheck ? { axelarCheck: quote.axelarCheck } : {}),
    now: new Date(nowIso),
  });

  quote = {
    ...quote,
    executionAvailable: decision.allowed && !!estimate,
    nativeGasFeeStroopsOrWei: estimate?.nativeGasFeeMinor ?? null,
    warnings: estimate
      ? quote.warnings
      : [
          ...quote.warnings,
          route
            ? 'Quote only. The operator could not verify the cost.'
            : 'Quote only. No operator is configured to submit this route.',
        ],
  };
  return { policy: policyRecord, quote, decision };
}

async function createTreasuryApprovalSession(input: {
  readonly deps: TreasuryCoreDeps;
  readonly approval: PendingApprovalRecord;
  readonly customerId: string;
  readonly sessionKind: 'treasury_transfer' | 'policy_update';
  readonly termsHash: string;
  readonly recipientDisplayName: string;
  readonly bankDisplayName: string;
  readonly destinationCity: string;
  readonly amountUsdCents: number;
  readonly feeUsdCents: number;
  readonly environment: TreasuryEnvironment;
  readonly sourceAddress: string;
  readonly destinationAddress: string;
  readonly actionMetadata: Record<string, unknown>;
  readonly channel: string;
  readonly locale?: string;
}): Promise<{
  readonly intentId: string;
  readonly token: string;
  readonly url: string;
  readonly expiresAt: string;
}> {
  const { deps, approval } = input;
  const baseUrl = resolveApprovalOrigin(deps.env, deps.approvalPublicUrl);
  assertFiatCustomerCopy(
    `${input.recipientDisplayName} ${input.bankDisplayName} ${input.destinationCity}`
  );

  const now = deps.now();
  const nowIso = now.toISOString();
  if (approval.expiresAt <= nowIso) throw new Error('APPROVAL_EXPIRED');
  const sessionExpiresAt = approval.expiresAt;
  const intentId = `int_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const rawToken = randomTokenHex(24);
  const [sessionTokenHash, intentTokenHash] = await Promise.all([
    sha256Hex(rawToken),
    hashSecretToken(rawToken),
  ]);

  const wallet = await deps.store.getCustomerWallet(input.customerId);
  const stellarNetwork: 'stellar-testnet' | 'stellar-mainnet' =
    input.environment === 'mainnet' ? 'stellar-mainnet' : 'stellar-testnet';
  const walletAddress = wallet?.stellarAddress || input.sourceAddress;

  const intent: CanonicalTransferIntent = {
    intentId,
    customerId: input.customerId,
    lane: 'treasury_settlement',
    actionKind:
      input.sessionKind === 'policy_update'
        ? 'update_treasury_policy'
        : 'cross_chain_treasury_transfer',
    family: 'stellar',
    network: stellarNetwork,
    walletAddress,
    asset: 'USDC',
    assetDecimals: 7,
    recipientAddress: input.destinationAddress,
    beneficiaryId: approval.id,
    amountMinor: (BigInt(Math.max(0, input.amountUsdCents)) * 100_000n).toString(),
    feeMinor: (BigInt(Math.max(0, input.feeUsdCents)) * 100_000n).toString(),
    displayCurrency: 'USD',
    displayAmountCents: Math.max(0, input.amountUsdCents),
    displayFeeCents: Math.max(0, input.feeUsdCents),
    nonce: 'tr_' + intentId + '_' + input.termsHash,
    expiresAt: sessionExpiresAt,
    createdAt: nowIso,
  };

  const intentHash = await computeIntentHash(intent);
  const prepared: PreparedTransaction = {
    intent,
    intentHash,
    unsignedPayload: JSON.stringify(input.actionMetadata),
    payloadEncoding: 'local-action-json',
    sponsorMode: 'none',
  };
  const simulation = { kind: 'authorization_only' };

  const secret =
    deps.env?.APPROVAL_CONTINUATION_SECRET?.trim() || deps.env?.AUTH_SESSION_SECRET?.trim();
  const wrappedToken = secret
    ? await sealValue(secret, 'wallet-approval:' + input.customerId + ':' + intentId, rawToken)
    : undefined;
  await Promise.all([
    deps.store.saveWalletApprovalSession({
      intentId,
      approvalId: approval.id,
      workspaceId: approval.workspaceId,
      customerId: input.customerId,
      sessionKind: input.sessionKind,
      tokenHash: sessionTokenHash,
      channelThreadId: null,
      recipientDisplayName: input.recipientDisplayName,
      bankDisplayName: input.bankDisplayName,
      destinationCity: input.destinationCity,
      prepared: {
        ...prepared,
        ...(wrappedToken ? { wrappedToken } : {}),
        actionMetadata: input.actionMetadata,
        riskLevel: 'low',
      },
      simulation,
      steps: [],
      executionResult: null,
      locale: input.locale ?? wallet?.locale ?? 'en',
      expiresAt: sessionExpiresAt,
      consumedAt: null,
      createdAt: nowIso,
    }),
    deps.store.createApprovalIntent({
      approvalId: approval.id,
      workspaceId: approval.workspaceId,
      userId: input.customerId,
      tokenHash: intentTokenHash,
      channel: input.channel,
      ttlSeconds: 900,
    }),
  ]);

  return {
    intentId,
    token: rawToken,
    url: `${baseUrl}/approve/${intentId}?token=${encodeURIComponent(rawToken)}`,
    expiresAt: sessionExpiresAt,
  };
}

async function stageTreasuryTransferCore(
  deps: TreasuryCoreDeps,
  input: {
    readonly workspaceId: string;
    readonly actorId: string;
    readonly customerId?: string;
    readonly idempotencyKey: string;
    readonly sourceChain: TreasuryChainId;
    readonly destinationChain: TreasuryChainId;
    readonly asset: TreasuryAssetSymbol;
    readonly amountMinor?: string;
    readonly amountUsdCents?: number;
    readonly sourceAddress?: string;
    readonly destinationAddress: string;
    readonly isOwnTreasuryDestination?: boolean;
    readonly preferredRail?: 'auto' | TreasuryBridgeRail;
    readonly mode?: TreasuryTransferMode;
    readonly itsTokenId?: string;
    readonly finalityPreference?: 'fast' | 'standard';
    readonly sourceDecimals?: number;
    readonly destinationDecimals?: number;
    readonly gmpSourceChain?: string;
    readonly gmpSourceAddress?: string;
    readonly summary?: string;
    readonly locale?: string;
    readonly channel: string;
  }
): Promise<
  | {
      readonly ok: true;
      readonly idempotentReplay: boolean;
      readonly transfer: TreasuryTransferStoreRecord;
      readonly approval: PendingApprovalRecord | null;
      readonly elicitation?: {
        readonly mode: 'url';
        readonly url: string;
        readonly ceremony: 'webauthn_passkey';
        readonly expiresAt: string;
        readonly intentId: string;
      };
      readonly warnings: readonly string[];
    }
  | {
      readonly ok: false;
      readonly status: 403;
      readonly code: TreasuryPolicyDenialCode;
      readonly error: string;
      readonly decision: TreasuryPolicyDecision;
    }
> {
  const requestHash = await sha256Hex(
    canonicalizeJsonValue({ ...input, channel: undefined, locale: undefined, summary: undefined })
  );
  const existing = await deps.store.getTreasuryTransferByIdempotencyKey(
    input.workspaceId,
    input.idempotencyKey
  );
  if (existing) {
    if (existing.customerId !== input.actorId || existing.quote['requestHash'] !== requestHash) {
      throw new ToolExecutionError(
        'This key belongs to a different treasury request.',
        409,
        'IDEMPOTENCY_CONFLICT'
      );
    }
    const existingApproval = existing.approvalId
      ? await deps.store.getPendingApproval(existing.approvalId)
      : null;
    return {
      ok: true,
      idempotentReplay: true,
      transfer: existing,
      approval: existingApproval,
      warnings: [],
    };
  }

  const evaluated = await quoteAndEvaluateTreasuryCore(deps, { ...input, staging: true });
  if (!evaluated.decision.allowed || !evaluated.quote) {
    const denied = evaluated.decision as Extract<TreasuryPolicyDecision, { allowed: false }>;
    return {
      ok: false,
      status: 403,
      code: denied.code,
      error: denied.reason,
      decision: denied,
    };
  }

  const { quote, policy } = evaluated;
  if (!quote.executionAvailable || !quote.nativeGasFeeStroopsOrWei)
    throw new ProviderNotConfiguredError('TREASURY_SOURCE_SUBMITTER', [
      'TREASURY_SOURCE_SUBMITTER',
    ]);
  if (!policy)
    throw new ToolExecutionError('Treasury policy is missing.', 403, 'DENY_POLICY_UNCONFIGURED');
  const now = deps.now();
  const nowIso = now.toISOString();
  const destSpec = TREASURY_CHAIN_REGISTRY[quote.destinationChain];
  resolveApprovalOrigin(deps.env, deps.approvalPublicUrl);
  const customerId = policy.customerId;
  const signer = await deps.store.getCustomerWallet(customerId);
  if (
    !signer?.passkeyCredentialId ||
    signer.workspaceId !== input.workspaceId ||
    signer.stellarNetwork !== 'stellar-' + policy.environment
  ) {
    throw new ToolExecutionError(
      'An enrolled operator passkey is required.',
      403,
      'OPERATOR_REQUIRED'
    );
  }
  const scale =
    10n **
    BigInt(resolveAssetDecimals(TREASURY_CHAIN_REGISTRY[quote.sourceChain], quote.asset) - 2);
  if (BigInt(quote.amountSourceMinor) !== BigInt(quote.amountUsdCents) * scale) {
    throw new ToolExecutionError(
      'The approval amount must be an exact number of cents.',
      400,
      'INVALID_ARGS'
    );
  }
  const transferId = `trf_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;

  const destinationLabel = 'Account ending ' + quote.destinationAddress.slice(-6);
  const summary =
    'Treasury rebalance of ' +
    formatUsdCentsLabel(quote.amountUsdCents) +
    ' to ' +
    destinationLabel;

  const destinationDecimals = resolveAssetDecimals(destSpec, quote.asset);
  const receiverMinor = BigInt(quote.expectedDestinationMinor);
  const feeMinor =
    BigInt(quote.amountUsdCents) * 10n ** BigInt(destinationDecimals - 2) - receiverMinor;
  const terms: TreasuryTerms = {
    transferId,
    workspaceId: input.workspaceId,
    customerId,
    idempotencyKey: input.idempotencyKey,
    rail: quote.selectedRail,
    sourceChain: quote.sourceChain,
    destinationChain: quote.destinationChain,
    asset: quote.asset,
    sourceAddress: quote.sourceAddress,
    destinationAddress: quote.destinationAddress,
    isOwnTreasuryRebalance: quote.isOwnTreasuryDestination,
    amountSourceMinor: quote.amountSourceMinor,
    expectedDestinationMinor: quote.expectedDestinationMinor,
    amountUsdCents: quote.amountUsdCents,
    bridgeFeeUsdCents: quote.bridgeFeeUsdCents,
    nativeGasFeeMinor: quote.nativeGasFeeStroopsOrWei,
    quoteExpiresAt: quote.expiresAt,
    quote: {
      quoteId: quote.quoteId,
      policyVersion: policy.policyVersion,
      requestHash,
      dustRetainedSourceMinor: quote.dustRetainedSourceMinor,
      selectedRail: quote.selectedRail,
      mode: quote.mode,
      bridgeFeeUsdCents: quote.bridgeFeeUsdCents,
      slippageBps: quote.slippageBps,
      estimatedSeconds: quote.estimatedSeconds,
      railDetails: quote.railDetails,
      warnings: quote.warnings,
    },
    preparedPayload: quote.preparedPayload,
  };
  const termsHash = await treasuryTermsHash(terms);

  const approval = await deps.store.stageApproval({
    now,
    ttlSeconds: Math.floor((Date.parse(quote.expiresAt) - now.getTime()) / 1000),
    workspaceId: input.workspaceId,
    createdByUserId: input.actorId,
    actionType: 'wallet.execute_treasury_transfer',
    summary,
    amountCents: quote.amountUsdCents,
    currency: 'USD',
    payload: treasuryApprovalPayload(terms, termsHash),
    sourceChannel: input.channel,
  });

  const session = await createTreasuryApprovalSession({
    deps,
    approval,
    customerId,
    sessionKind: 'treasury_transfer',
    termsHash,
    recipientDisplayName: destinationLabel,
    bankDisplayName: 'Treasury reserve',
    destinationCity: destSpec.environment === 'mainnet' ? 'Live transfer' : 'Test transfer',
    amountUsdCents: quote.amountUsdCents,
    feeUsdCents: quote.bridgeFeeUsdCents,
    environment: destSpec.environment,
    sourceAddress: quote.sourceAddress,
    destinationAddress: quote.destinationAddress,
    actionMetadata: {
      transferId,
      rail: quote.selectedRail,
      sourceChain: quote.sourceChain,
      destinationChain: quote.destinationChain,
      asset: quote.asset,
      amountUsdCents: quote.amountUsdCents,
      minimumReceived: minorUnitsToDecimal(quote.expectedDestinationMinor, destinationDecimals),
      maximumTransferFee: minorUnitsToDecimal(feeMinor.toString(), destinationDecimals),
    },
    channel: input.channel,
    locale: input.locale,
  });

  const transfer = await deps.store.saveTreasuryTransfer({
    ...terms,
    status: 'staged_approval',
    approvalId: approval.id,
    approvalIntentId: session.intentId,
    history: [
      {
        status: 'staged_approval',
        at: nowIso,
        actorId: input.actorId,
        approvalId: approval.id,
        approvalIntentId: session.intentId,
      },
    ],
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  await deps.store.recordAuditEvent({
    workspaceId: input.workspaceId,
    actorUserId: input.actorId,
    category: 'treasury',
    action: 'treasury.transfer_staged',
    targetType: 'treasury_transfer',
    targetId: transfer.transferId,
    metadata: {
      approvalId: approval.id,
      approvalIntentId: session.intentId,
      rail: transfer.rail,
      sourceChain: transfer.sourceChain,
      destinationChain: transfer.destinationChain,
      amountUsdCents: transfer.amountUsdCents,
      channel: input.channel,
    },
  });

  return {
    ok: true,
    idempotentReplay: false,
    transfer,
    approval,
    elicitation: {
      mode: 'url',
      url: session.url,
      ceremony: 'webauthn_passkey',
      expiresAt: session.expiresAt,
      intentId: session.intentId,
    },
    warnings: quote.warnings,
  };
}

async function applyOrStageTreasuryPolicyCore(
  deps: TreasuryCoreDeps,
  input: {
    readonly workspaceId: string;
    readonly actorId: string;
    readonly customerId?: string;
    readonly patch: z.infer<typeof PutTreasuryPolicyBodySchema>;
    readonly channel: string;
  }
): Promise<
  | {
      readonly ok: true;
      readonly status: 200;
      readonly mode: 'kill_switch_engaged' | 'tightened_immediately' | 'applied_with_passkey';
      readonly policy: TreasuryPolicyStoreRecord;
    }
  | {
      readonly ok: true;
      readonly status: 202;
      readonly mode: 'approval_staged';
      readonly isLooseningChange: boolean;
      readonly proposedPolicy: TreasuryPolicyConfig;
      readonly approval: PendingApprovalRecord;
      readonly elicitation: {
        readonly mode: 'url';
        readonly url: string;
        readonly ceremony: 'webauthn_passkey';
        readonly expiresAt: string;
        readonly intentId: string;
      };
      readonly policyChanges: readonly TreasuryPolicyChangeRow[];
    }
  | {
      readonly ok: false;
      readonly status: 400 | 401 | 409;
      readonly code: string;
      readonly error: string;
    }
> {
  const { patch } = input;
  const now = deps.now();
  const nowIso = now.toISOString();
  const customerId = patch.customerId ?? input.customerId ?? input.actorId;
  if (customerId !== input.actorId)
    return {
      ok: false,
      status: 401,
      code: 'OPERATOR_REQUIRED',
      error: 'Only the signing operator can change this policy.',
    };
  const defaultEnv = resolveDefaultEnvironment(deps.env);
  if (
    patch.killSwitchEngaged === true &&
    Object.keys(patch).every((key) =>
      ['workspaceId', 'customerId', 'killSwitchEngaged', 'locale', 'summary'].includes(key)
    )
  ) {
    const policy = await deps.store.engageTreasuryKillSwitch({
      workspaceId: input.workspaceId,
      actorId: input.actorId,
      environment: defaultEnv,
      nowIso,
    });
    await deps.store.recordAuditEvent({
      workspaceId: input.workspaceId,
      actorUserId: input.actorId,
      category: 'treasury',
      action: 'treasury.kill_switch_engaged',
      targetType: 'treasury_policy',
      targetId: input.workspaceId,
      metadata: { policyVersion: policy.policyVersion, channel: input.channel },
    });
    return { ok: true, status: 200, mode: 'kill_switch_engaged', policy };
  }
  const current = await deps.store.getTreasuryPolicy(input.workspaceId);
  const currentPolicyVersion = current?.policyVersion ?? 0;
  if (
    patch.expectedPolicyVersion !== undefined &&
    patch.expectedPolicyVersion !== currentPolicyVersion
  )
    return treasuryPolicyChanged;
  if (current && current.customerId !== customerId)
    return {
      ok: false,
      status: 401,
      code: 'OPERATOR_REQUIRED',
      error: 'The policy belongs to a different operator.',
    };
  const currentCore = current ? storePolicyToCorePolicy(current) : null;

  const destinationsFromPatch =
    patch.allowedDestinationAddresses ?? patch.allowedDestinations ?? undefined;

  const proposedCore: TreasuryPolicyConfig = {
    workspaceId: input.workspaceId,
    environment: patch.environment ?? currentCore?.environment ?? defaultEnv,
    enabled: patch.enabled ?? currentCore?.enabled ?? !patch.killSwitchEngaged,
    killSwitchEngaged: patch.killSwitchEngaged ?? currentCore?.killSwitchEngaged ?? false,
    allowedRails: patch.allowedRails ?? currentCore?.allowedRails ?? ['cctp'],
    allowedChains: patch.allowedChains ?? currentCore?.allowedChains ?? [],
    allowedAssets: patch.allowedAssets ?? currentCore?.allowedAssets ?? ['USDC'],
    allowedDestinationAddresses:
      destinationsFromPatch ?? currentCore?.allowedDestinationAddresses ?? [],
    requireOwnTreasuryDestination:
      patch.requireOwnTreasuryDestination ?? currentCore?.requireOwnTreasuryDestination ?? true,
    maxSingleTransferUsdCents:
      patch.maxSingleTransferUsdCents ?? currentCore?.maxSingleTransferUsdCents ?? 0,
    maxDailyVolumeUsdCents:
      patch.maxDailyVolumeUsdCents ?? currentCore?.maxDailyVolumeUsdCents ?? 0,
    maxWeeklyVolumeUsdCents:
      patch.maxWeeklyVolumeUsdCents ?? currentCore?.maxWeeklyVolumeUsdCents ?? 0,
    maxSlippageBps: patch.maxSlippageBps ?? currentCore?.maxSlippageBps ?? 50,
    maxBridgeFeeUsdCents: patch.maxBridgeFeeUsdCents ?? currentCore?.maxBridgeFeeUsdCents ?? 500,
    maxNativeGasStroops:
      patch.maxNativeGasStroops ?? currentCore?.maxNativeGasStroops ?? '50000000',
    cooldownSeconds: patch.cooldownSeconds ?? currentCore?.cooldownSeconds ?? 0,
    minLayerZeroDvnCount: patch.minLayerZeroDvnCount ?? currentCore?.minLayerZeroDvnCount ?? 2,
    requiredLayerZeroDvns: patch.requiredLayerZeroDvns ?? currentCore?.requiredLayerZeroDvns ?? [],
    allowedAxelarItsTokenIds:
      patch.allowedAxelarItsTokenIds ?? currentCore?.allowedAxelarItsTokenIds ?? [],
  };

  const terms = {
    workspaceId: input.workspaceId,
    customerId,
    currentPolicyVersion,
    proposedPolicy: proposedCore,
  };
  if (patch.passkeyProof) {
    const wallet = await deps.store.getCustomerWallet(customerId);
    if (
      !wallet ||
      wallet.workspaceId !== input.workspaceId ||
      !wallet.passkeyCredentialId ||
      !wallet.passkeyPublicKeySpki
    ) {
      return {
        ok: false,
        status: 401,
        code: 'PASSKEY_NOT_REGISTERED',
        error: 'No registered WebAuthn passkey found for operator wallet.',
      };
    }
    const expectedOrigin = resolveApprovalOrigin(deps.env, deps.approvalPublicUrl);
    const expectedRpId = wallet.passkeyRpId ?? new URL(expectedOrigin).hostname;
    const expectedIntentHash = await computeTreasuryPolicyIntentHash(terms);
    const proof: PasskeyAssertionProof = {
      credentialId: patch.passkeyProof.credentialId,
      clientDataJSONBase64Url: patch.passkeyProof.clientDataJSONBase64Url,
      authenticatorDataBase64Url: patch.passkeyProof.authenticatorDataBase64Url,
      signatureBase64Url: patch.passkeyProof.signatureBase64Url,
      expectedOrigin,
      expectedRpId,
    };
    const verified = await verifyPasskeyAssertionForIntent({
      proof,
      expectedIntentHash,
      expectedCredentialId: wallet.passkeyCredentialId,
      publicKeySpkiBase64Url: wallet.passkeyPublicKeySpki,
      previousCounter: wallet.passkeyCounter,
    });
    if (!verified.ok) {
      return {
        ok: false,
        status: 401,
        code: 'INVALID_PASSKEY_PROOF',
        error: `WebAuthn passkey verification failed (${verified.reason ?? 'invalid_signature'}).`,
      };
    }
    if (verified.signCount !== undefined && verified.signCount > wallet.passkeyCounter) {
      await deps.store.updateCustomerWalletPasskeyCounter(wallet.customerId, verified.signCount);
    }
  }

  const loosening = isPolicyLooseningChange(currentCore, proposedCore);
  if (patch.passkeyProof || !loosening) {
    const committed = await commitTreasuryPolicy({ store: deps.store, ...terms, nowIso });
    if (!committed) return treasuryPolicyChanged;
    return {
      ok: true,
      status: 200,
      mode: patch.passkeyProof
        ? 'applied_with_passkey'
        : committed.killSwitchEngaged
          ? 'kill_switch_engaged'
          : 'tightened_immediately',
      policy: committed,
    };
  }

  const summary =
    patch.summary ??
    `Update cross-chain treasury policy (${proposedCore.environment}, daily cap $${(proposedCore.maxDailyVolumeUsdCents / 100).toFixed(2)} USD, single cap $${(proposedCore.maxSingleTransferUsdCents / 100).toFixed(2)} USD)`;

  const approval = await deps.store.stageApproval({
    now: deps.now(),
    workspaceId: input.workspaceId,
    createdByUserId: input.actorId,
    actionType: 'wallet.update_treasury_policy',
    summary,
    amountCents: proposedCore.maxDailyVolumeUsdCents,
    currency: 'USD',
    payload: { ...terms, isLooseningChange: loosening, requiresPasskey: true },
    sourceChannel: input.channel,
  });

  const session = await createTreasuryApprovalSession({
    deps,
    approval,
    customerId,
    sessionKind: 'policy_update',
    termsHash: await computeTreasuryPolicyIntentHash(terms),
    recipientDisplayName: 'Treasury Spending Policy',
    bankDisplayName: 'Workspace Guardrails',
    destinationCity: proposedCore.environment === 'mainnet' ? 'Mainnet' : 'Testnet',
    amountUsdCents: proposedCore.maxDailyVolumeUsdCents,
    feeUsdCents: 0,
    environment: proposedCore.environment,
    sourceAddress: 'TREASURY_POLICY',
    destinationAddress: 'TREASURY_POLICY',
    actionMetadata: terms,
    channel: input.channel,
    locale: patch.locale,
  });

  await deps.store.recordAuditEvent({
    workspaceId: input.workspaceId,
    actorUserId: input.actorId,
    category: 'treasury',
    action: 'treasury.policy_update_staged',
    targetType: 'pending_approval',
    targetId: approval.id,
    metadata: {
      isLooseningChange: loosening,
      environment: proposedCore.environment,
      maxDailyVolumeUsdCents: proposedCore.maxDailyVolumeUsdCents,
      approvalIntentId: session.intentId,
      channel: input.channel,
    },
  });

  return {
    ok: true,
    status: 202,
    mode: 'approval_staged',
    isLooseningChange: loosening,
    proposedPolicy: proposedCore,
    approval,
    elicitation: {
      mode: 'url',
      url: session.url,
      ceremony: 'webauthn_passkey',
      expiresAt: session.expiresAt,
      intentId: session.intentId,
    },
    policyChanges: buildPolicyChangeRows(currentCore, proposedCore),
  };
}

export function createTreasuryCapabilities(input: {
  readonly store: HarnessStore;
  readonly env?: TreasuryWorkerEnv;
  readonly approvalPublicUrl?: string;
  readonly channel?: string;
  readonly submitTreasurySourceImpl?: TreasurySourceSubmitter;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => Date;
}): Pick<
  ToolExecutorCapabilities,
  | 'resolveTreasuryRailReadiness'
  | 'quoteTreasuryTransfer'
  | 'trackTreasuryTransfer'
  | 'stageTreasuryTransfer'
  | 'stageTreasuryPolicy'
> {
  const deps: TreasuryCoreDeps = {
    store: input.store,
    env: input.env,
    approvalPublicUrl: input.approvalPublicUrl,
    submitTreasurySourceImpl: input.submitTreasurySourceImpl,
    fetchFn: input.fetchImpl ?? fetch,
    now: input.now ?? (() => new Date()),
  };
  const channel = input.channel ?? 'mcp';

  return {
    async resolveTreasuryRailReadiness({ workspaceId }) {
      return buildRailReadiness(deps, await deps.store.getTreasuryPolicy(workspaceId));
    },

    async quoteTreasuryTransfer(args) {
      const evaluated = await quoteAndEvaluateTreasuryCore(deps, {
        workspaceId: args.workspaceId,
        actorId: args.actorId,
        sourceChain: args.sourceChain,
        destinationChain: args.destinationChain,
        asset: args.asset,
        amountMinor: args.amountMinor,
        amountUsdCents: args.amountUsdCents,
        destinationAddress: args.destinationAddress,
        preferredRail: args.preferredRail,
        mode: args.mode,
        itsTokenId: args.itsTokenId,
        finalityPreference: args.finalityPreference,
      });

      if (
        (!evaluated.decision.allowed &&
          evaluated.decision.code !== 'DENY_SOURCE_ESTIMATE_UNAVAILABLE') ||
        !evaluated.quote
      ) {
        const denied = evaluated.decision as Extract<TreasuryPolicyDecision, { allowed: false }>;
        throw new ToolExecutionError(denied.reason, 403, denied.code);
      }

      const { quote, decision } = evaluated;
      const quoteUiInput = {
        quoteId: quote.quoteId,
        executionAvailable: quote.executionAvailable,
        selectedRail: quote.selectedRail,
        mode: quote.mode,
        sourceChain: quote.sourceChain,
        destinationChain: quote.destinationChain,
        asset: quote.asset,
        amountMinor: quote.amountSourceMinor,
        amountUsdCents: quote.amountUsdCents,
        bridgeFeeUsdCents: quote.bridgeFeeUsdCents,
        nativeGasFeeStroopsOrWei: quote.nativeGasFeeStroopsOrWei,
        estimatedSeconds: quote.estimatedSeconds,
        expiresAt: quote.expiresAt,
        policyDecision: decision.allowed ? { allowed: true, reasons: [] } : null,
        warnings: quote.warnings,
      };

      return {
        quote: {
          quoteId: quote.quoteId,
          executionAvailable: quote.executionAvailable,
          warnings: quote.warnings,
          selectedRail: quote.selectedRail,
          mode: quote.mode,
          sourceChain: quote.sourceChain,
          destinationChain: quote.destinationChain,
          asset: quote.asset,
          amountMinor: quote.amountSourceMinor,
          expectedDestinationMinor: quote.expectedDestinationMinor,
          amountUsdCents: quote.amountUsdCents,
          bridgeFeeUsdCents: quote.bridgeFeeUsdCents,
          nativeGasFeeStroopsOrWei: quote.nativeGasFeeStroopsOrWei,
          estimatedSeconds: quote.estimatedSeconds,
          policyDecision: decision.allowed
            ? {
                allowed: true,
                reasons: [],
                effectiveDailyRemainingUsdCents: decision.effectiveDailyRemainingUsdCents,
                effectiveWeeklyRemainingUsdCents: decision.effectiveWeeklyRemainingUsdCents,
              }
            : null,
          railDetails: quote.railDetails,
          expiresAt: quote.expiresAt,
        },
        uiSpec: buildTreasuryQuoteUiSpec(quoteUiInput),
        whatsappCard: formatTreasuryWhatsAppCard({ kind: 'quote', quote: quoteUiInput }),
        _meta: { ui: { resourceUri: TREASURY_PLAN_UI_RESOURCE_URI } },
      };
    },

    async trackTreasuryTransfer(args) {
      let transfer: TreasuryTransferStoreRecord | null = null;
      if (args.transferId) {
        const found = await deps.store.getTreasuryTransfer(args.transferId);
        if (found && found.workspaceId === args.workspaceId) {
          transfer = found;
        }
      } else if (args.sourceTxHash) {
        const matches = await deps.store.listTreasuryTransfers(args.workspaceId, {
          sourceTxHash: args.sourceTxHash,
          limit: 2,
        });
        if (matches.length === 1) transfer = matches[0] ?? null;
      }

      if (!transfer) {
        throw new ToolExecutionError(
          'Treasury transfer not found in workspace ledger.',
          404,
          'TREASURY_TRANSFER_NOT_FOUND'
        );
      }

      const summary = formatTreasuryTransferView(transfer);
      const snapshot = {
        transfer: summary,
        liveTrackingAvailable: false,
        trackingSource: 'receipts',
      };
      return {
        ...snapshot,
        uiSpec: buildTreasuryTrackUiSpec(snapshot),
        whatsappCard: formatTreasuryWhatsAppCard({ kind: 'track', ...snapshot }),
        _meta: { ui: { resourceUri: TREASURY_PLAN_UI_RESOURCE_URI } },
      };
    },

    async stageTreasuryTransfer(args) {
      const staged = await stageTreasuryTransferCore(deps, {
        ...args,
        channel,
      });
      if (!staged.ok) {
        throw new ToolExecutionError(staged.error, staged.status, staged.code);
      }
      const transferView = formatTreasuryTransferView(staged.transfer);
      const amountDisplay = `$${(staged.transfer.amountUsdCents / 100).toFixed(2)} USD`;
      return {
        transferId: staged.transfer.transferId,
        idempotencyKey: staged.transfer.idempotencyKey,
        idempotentReplay: staged.idempotentReplay,
        rail: staged.transfer.rail,
        transfer: transferView,
        ...(staged.approval ? { approval: staged.approval } : {}),
        ...(staged.elicitation ? { elicitation: staged.elicitation } : {}),
        requiresPasskey: true,
        ...(staged.approval
          ? {
              uiSpec: buildTreasuryApprovalUiSpec({
                approvalId: staged.approval.id,
                actionType: staged.approval.actionType,
                summary: staged.approval.summary,
                amountDisplay,
                sourceChannel: staged.approval.sourceChannel,
                status: staged.approval.status,
                rail: staged.transfer.rail,
                sourceChain: staged.transfer.sourceChain,
                destinationChain: staged.transfer.destinationChain,
                asset: staged.transfer.asset,
                transferId: staged.transfer.transferId,
                warnings: staged.warnings,
              }),
              whatsappCard: formatTreasuryWhatsAppCard({
                kind: 'approval',
                approvalId: staged.approval.id,
                actionType: staged.approval.actionType,
                summary: staged.approval.summary,
                amountDisplay,
                rail: staged.transfer.rail,
                sourceChain: staged.transfer.sourceChain,
                destinationChain: staged.transfer.destinationChain,
                asset: staged.transfer.asset,
                warnings: staged.warnings,
              }),
            }
          : {}),
        _meta: { ui: { resourceUri: 'ui://pasillo/approval-preview' } },
      };
    },

    async stageTreasuryPolicy(args) {
      const parsed = PutTreasuryPolicyBodySchema.safeParse({
        ...args.patch,
        ...(args.locale ? { locale: args.locale } : {}),
      });
      if (!parsed.success) {
        throw new ToolExecutionError(parsed.error.message, 400, 'INVALID_ARGS');
      }
      const outcome = await applyOrStageTreasuryPolicyCore(deps, {
        workspaceId: args.workspaceId,
        actorId: args.actorId,
        patch: parsed.data,
        channel,
      });
      if (!outcome.ok) {
        throw new ToolExecutionError(
          outcome.error,
          outcome.status === 401 ? 403 : outcome.status,
          outcome.code
        );
      }
      if (outcome.status === 200) {
        const policyView = formatTreasuryPolicyView(outcome.policy);
        const nowIso = deps.now().toISOString();
        const usage = buildUsageSnapshot(outcome.policy, nowIso);
        return {
          mode: outcome.mode,
          killSwitchEngaged: outcome.policy.killSwitchEngaged,
          enabled: outcome.policy.enabled,
          policy: policyView,
          uiSpec: buildTreasuryStatusUiSpec({
            policy: policyView,
            usage,
            railReadiness: await buildRailReadiness(deps, outcome.policy),
            recentTransfers: [],
          }),
          whatsappCard: formatTreasuryWhatsAppCard({
            kind: outcome.policy.killSwitchEngaged ? 'kill_switch' : 'policy_frozen',
            policy: policyView,
          }),
        };
      }
      const amountDisplay = `$${(outcome.approval.amountCents / 100).toFixed(2)} USD`;
      return {
        mode: 'approval_staged',
        killSwitchEngaged: outcome.proposedPolicy.killSwitchEngaged,
        isLooseningChange: outcome.isLooseningChange,
        proposedPolicy: outcome.proposedPolicy,
        approval: outcome.approval,
        elicitation: outcome.elicitation,
        requiresPasskey: true,
        uiSpec: buildTreasuryApprovalUiSpec({
          approvalId: outcome.approval.id,
          actionType: outcome.approval.actionType,
          summary: outcome.approval.summary,
          amountDisplay,
          sourceChannel: outcome.approval.sourceChannel,
          status: outcome.approval.status,
          killSwitchEngaged: outcome.proposedPolicy.killSwitchEngaged,
          policyChanges: outcome.policyChanges,
        }),
        whatsappCard: formatTreasuryWhatsAppCard({
          kind: 'approval',
          approvalId: outcome.approval.id,
          actionType: outcome.approval.actionType,
          summary: outcome.approval.summary,
          amountDisplay,
        }),
        _meta: { ui: { resourceUri: 'ui://pasillo/approval-preview' } },
      };
    },
  };
}

export function mountTreasuryRoutes<
  E extends { Bindings?: TreasuryWorkerEnv; Variables?: object },
  S extends Schema = BlankSchema,
  BasePath extends string = '/',
>(app: Hono<E, S, BasePath>, options: MountTreasuryRoutesOptions = {}) {
  const nowFn = options.now ?? (() => new Date());
  const fetchFn = options.fetchImpl ?? fetch;
  let fallbackMemoryStore: Promise<HarnessStore> | null = null;

  async function resolveStore(env: TreasuryWorkerEnv | undefined): Promise<HarnessStore> {
    if (options.resolveStore) return options.resolveStore(env);
    if (options.store) return options.store;
    if (env?.DB || env?.ENVIRONMENT === 'production') return workerStore(env?.DB);
    if (!fallbackMemoryStore) {
      fallbackMemoryStore = Promise.resolve(createMemoryHarnessStore());
    }
    return fallbackMemoryStore;
  }

  function makeDeps(store: HarnessStore, env: TreasuryWorkerEnv | undefined): TreasuryCoreDeps {
    return {
      store,
      env,
      approvalPublicUrl: options.approvalPublicUrl,
      submitTreasurySourceImpl: options.submitTreasurySourceImpl,
      fetchFn,
      now: nowFn,
    };
  }

  async function authenticate(
    c: Context,
    rawBody: string,
    mutating: boolean,
    requestedWorkspaceId?: string
  ): Promise<VerifyTreasuryRequestAuthResult> {
    const env = c.env as TreasuryWorkerEnv | undefined;
    const result = await verifyTreasuryRequestAuth({
      resolveStore: () => resolveStore(env),
      method: c.req.method,
      url: c.req.url,
      rawBody,
      headers: c.req.raw.headers,
      env,
      hmacSecret: options.hmacSecret,
      authSessionSecret: options.authSessionSecret,
      requestedWorkspaceId,
      mutating,
      now: nowFn,
    });
    if (
      result.ok &&
      !(await canManageTreasury(
        await resolveStore(env),
        result.auth.workspaceId,
        result.auth.actorId
      ))
    ) {
      return {
        ok: false,
        status: 403,
        code: 'FORBIDDEN',
        error: 'Treasury access requires a workspace owner or administrator.',
      };
    }
    return result;
  }

  if (!options.skipSharedRoutes) {
    app.get('/health', (c) => c.json(getTreasuryHealthPayload(), 200));
  }

  app.post('/v1/webhooks/treasury', async (c) => {
    const env = c.env as TreasuryWorkerEnv | undefined;
    return treasuryWebhook(
      c.req.raw,
      env?.TREASURY_WEBHOOK_SECRET,
      () => resolveStore(env),
      nowFn()
    );
  });

  app.get('/v1/treasury/policy', async (c) => {
    const queryWorkspaceId = c.req.query('workspaceId')?.trim() || undefined;
    const authRes = await authenticate(c, '', false, queryWorkspaceId);
    if (!authRes.ok) {
      return c.json({ ok: false, code: authRes.code, error: authRes.error }, authRes.status);
    }
    const env = c.env as TreasuryWorkerEnv | undefined;
    const store = await resolveStore(env);
    const nowIso = nowFn().toISOString();
    const policy = await store.getTreasuryPolicy(authRes.auth.workspaceId);
    const environment = policy?.environment ?? resolveDefaultEnvironment(env);
    const usage = buildUsageSnapshot(policy, nowIso);
    const railReadiness = await buildRailReadiness(makeDeps(store, env), policy);
    const policyView = policy ? formatTreasuryPolicyView(policy) : null;
    const uiSpec = buildTreasuryStatusUiSpec({
      policy: policyView,
      usage,
      railReadiness,
      environment,
    });

    return c.json(
      {
        ok: true,
        workspaceId: authRes.auth.workspaceId,
        configured: policy !== null,
        environment,
        rails: TREASURY_BRIDGE_RAILS,
        policy: policyView,
        usage,
        railReadiness,
        uiSpec,
      },
      200
    );
  });

  app.put('/v1/treasury/policy', async (c) => {
    const rawBody = await c.req.text();
    let parsedJson: unknown;
    try {
      parsedJson = rawBody.trim().length > 0 ? JSON.parse(rawBody) : {};
    } catch {
      return c.json({ ok: false, code: 'INVALID_JSON', error: 'Invalid JSON body.' }, 400);
    }
    const bodyWorkspaceId = isRecord(parsedJson)
      ? asNonEmptyString(parsedJson['workspaceId'])
      : undefined;

    const authRes = await authenticate(c, rawBody, true, bodyWorkspaceId);
    if (!authRes.ok) {
      return c.json({ ok: false, code: authRes.code, error: authRes.error }, authRes.status);
    }

    const parsed = PutTreasuryPolicyBodySchema.safeParse(parsedJson);
    if (!parsed.success) {
      return c.json({ ok: false, code: 'INVALID_ARGS', error: parsed.error.message }, 400);
    }

    const env = c.env as TreasuryWorkerEnv | undefined;
    const store = await resolveStore(env);
    const outcome = await applyOrStageTreasuryPolicyCore(makeDeps(store, env), {
      workspaceId: authRes.auth.workspaceId,
      actorId: authRes.auth.actorId,
      patch: parsed.data,
      channel: 'api',
    });

    if (!outcome.ok) {
      return c.json({ ok: false, code: outcome.code, error: outcome.error }, outcome.status);
    }

    if (outcome.status === 200) {
      return c.json(
        {
          ok: true,
          mode: outcome.mode,
          policy: formatTreasuryPolicyView(outcome.policy),
        },
        200
      );
    }

    return c.json(
      {
        ok: true,
        mode: 'approval_staged',
        isLooseningChange: outcome.isLooseningChange,
        proposedPolicy: outcome.proposedPolicy,
        approval: outcome.approval,
        elicitation: outcome.elicitation,
        requiresPasskey: true,
      },
      202
    );
  });

  app.post('/v1/treasury/quote', async (c) => {
    const rawBody = await c.req.text();
    let parsedJson: unknown;
    try {
      parsedJson = rawBody.trim().length > 0 ? JSON.parse(rawBody) : {};
    } catch {
      return c.json({ ok: false, code: 'INVALID_JSON', error: 'Invalid JSON body.' }, 400);
    }
    const bodyWorkspaceId = isRecord(parsedJson)
      ? asNonEmptyString(parsedJson['workspaceId'])
      : undefined;

    const authRes = await authenticate(c, rawBody, false, bodyWorkspaceId);
    if (!authRes.ok) {
      return c.json({ ok: false, code: authRes.code, error: authRes.error }, authRes.status);
    }

    const parsed = TreasuryQuoteBodySchema.safeParse(parsedJson);
    if (!parsed.success) {
      return c.json({ ok: false, code: 'INVALID_ARGS', error: parsed.error.message }, 400);
    }

    const env = c.env as TreasuryWorkerEnv | undefined;
    const store = await resolveStore(env);
    try {
      const evaluated = await quoteAndEvaluateTreasuryCore(makeDeps(store, env), {
        workspaceId: authRes.auth.workspaceId,
        actorId: authRes.auth.actorId,
        ...parsed.data,
      });

      if (
        (!evaluated.decision.allowed &&
          evaluated.decision.code !== 'DENY_SOURCE_ESTIMATE_UNAVAILABLE') ||
        !evaluated.quote
      ) {
        const denied = evaluated.decision as Extract<TreasuryPolicyDecision, { allowed: false }>;
        return c.json(
          {
            ok: false,
            code: denied.code,
            error: denied.reason,
            policyDecision: denied,
            ...(evaluated.quote ? { quote: evaluated.quote } : {}),
          },
          403
        );
      }

      const { quote, decision } = evaluated;
      const quoteUiInput = {
        quoteId: quote.quoteId,
        executionAvailable: quote.executionAvailable,
        selectedRail: quote.selectedRail,
        mode: quote.mode,
        sourceChain: quote.sourceChain,
        destinationChain: quote.destinationChain,
        asset: quote.asset,
        amountMinor: quote.amountSourceMinor,
        amountUsdCents: quote.amountUsdCents,
        bridgeFeeUsdCents: quote.bridgeFeeUsdCents,
        nativeGasFeeStroopsOrWei: quote.nativeGasFeeStroopsOrWei,
        estimatedSeconds: quote.estimatedSeconds,
        expiresAt: quote.expiresAt,
        policyDecision: decision.allowed ? { allowed: true, reasons: [] } : null,
        warnings: quote.warnings,
      };

      return c.json(
        {
          ok: true,
          quote,
          policyDecision: decision.allowed ? decision : null,
          uiSpec: buildTreasuryQuoteUiSpec(quoteUiInput),
          whatsappCard: formatTreasuryWhatsAppCard({ kind: 'quote', quote: quoteUiInput }),
        },
        200
      );
    } catch (err) {
      if (isProviderNotConfiguredError(err)) {
        return c.json(
          {
            ok: false,
            code: 'PROVIDER_NOT_CONFIGURED',
            provider: err.provider,
            missingEnvVars: [...err.missingEnvVars],
            error: err.message,
          },
          503
        );
      }
      if (err instanceof ToolExecutionError) {
        return c.json({ ok: false, code: err.code, error: err.message }, err.status);
      }
      throw err;
    }
  });

  app.get('/v1/treasury/transfers', async (c) => {
    const queryWorkspaceId = c.req.query('workspaceId')?.trim() || undefined;
    const authRes = await authenticate(c, '', false, queryWorkspaceId);
    if (!authRes.ok) {
      return c.json({ ok: false, code: authRes.code, error: authRes.error }, authRes.status);
    }

    const rawRail = c.req.query('rail')?.trim();
    let rail: TreasuryBridgeRailDb | undefined;
    if (rawRail) {
      if (!isTreasuryBridgeRail(rawRail)) {
        return c.json(
          { ok: false, code: 'INVALID_ARGS', error: `Unknown rail "${rawRail}".` },
          400
        );
      }
      rail = rawRail;
    }

    const rawStatus = c.req.query('status')?.trim();
    let status: TreasuryTransferStatusDb | undefined;
    if (rawStatus) {
      if (!isTreasuryTransferStatus(rawStatus)) {
        return c.json(
          { ok: false, code: 'INVALID_ARGS', error: `Unknown status "${rawStatus}".` },
          400
        );
      }
      status = rawStatus;
    }

    const rawLimit = c.req.query('limit');
    const parsedLimit = rawLimit ? Number.parseInt(rawLimit, 10) : 25;
    const limit = Number.isFinite(parsedLimit) ? Math.min(100, Math.max(1, parsedLimit)) : 25;

    const env = c.env as TreasuryWorkerEnv | undefined;
    const store = await resolveStore(env);
    const transfers = await store.listTreasuryTransfers(authRes.auth.workspaceId, {
      ...(rail ? { rail } : {}),
      ...(status ? { status } : {}),
      limit,
    });
    return c.json(
      {
        ok: true,
        workspaceId: authRes.auth.workspaceId,
        transfers: transfers.map(formatTreasuryTransferView),
        count: transfers.length,
      },
      200
    );
  });

  app.post('/v1/treasury/transfers', async (c) => {
    const rawBody = await c.req.text();
    let parsedJson: unknown;
    try {
      parsedJson = rawBody.trim().length > 0 ? JSON.parse(rawBody) : {};
    } catch {
      return c.json({ ok: false, code: 'INVALID_JSON', error: 'Invalid JSON body.' }, 400);
    }
    const bodyWorkspaceId = isRecord(parsedJson)
      ? asNonEmptyString(parsedJson['workspaceId'])
      : undefined;

    const authRes = await authenticate(c, rawBody, true, bodyWorkspaceId);
    if (!authRes.ok) {
      return c.json({ ok: false, code: authRes.code, error: authRes.error }, authRes.status);
    }

    const parsed = StageTreasuryTransferBodySchema.safeParse(parsedJson);
    if (!parsed.success) {
      return c.json({ ok: false, code: 'INVALID_ARGS', error: parsed.error.message }, 400);
    }

    const env = c.env as TreasuryWorkerEnv | undefined;
    const store = await resolveStore(env);
    try {
      const staged = await stageTreasuryTransferCore(makeDeps(store, env), {
        workspaceId: authRes.auth.workspaceId,
        actorId: authRes.auth.actorId,
        ...parsed.data,
        channel: 'api',
      });
      if (!staged.ok) {
        return c.json(
          {
            ok: false,
            code: staged.code,
            error: staged.error,
            policyDecision: staged.decision,
          },
          staged.status
        );
      }

      return c.json(
        {
          ok: true,
          idempotentReplay: staged.idempotentReplay,
          transferId: staged.transfer.transferId,
          idempotencyKey: staged.transfer.idempotencyKey,
          rail: staged.transfer.rail,
          transfer: formatTreasuryTransferView(staged.transfer),
          approval: staged.approval,
          ...(staged.elicitation ? { elicitation: staged.elicitation } : {}),
          requiresPasskey: true,
        },
        staged.idempotentReplay ? 200 : 201
      );
    } catch (err) {
      if (isProviderNotConfiguredError(err)) {
        return c.json(
          {
            ok: false,
            code: 'PROVIDER_NOT_CONFIGURED',
            provider: err.provider,
            missingEnvVars: [...err.missingEnvVars],
            error: err.message,
          },
          503
        );
      }
      if (err instanceof ToolExecutionError) {
        return c.json({ ok: false, code: err.code, error: err.message }, err.status);
      }
      throw err;
    }
  });

  app.get('/v1/treasury/transfers/:id', async (c) => {
    const queryWorkspaceId = c.req.query('workspaceId')?.trim() || undefined;
    const authRes = await authenticate(c, '', false, queryWorkspaceId);
    if (!authRes.ok) {
      return c.json({ ok: false, code: authRes.code, error: authRes.error }, authRes.status);
    }

    const transferId = (c.req.param('id') ?? '').trim();
    const env = c.env as TreasuryWorkerEnv | undefined;
    const store = await resolveStore(env);
    const transfer = await store.getTreasuryTransfer(transferId);
    if (!transfer || transfer.workspaceId !== authRes.auth.workspaceId) {
      return c.json(
        { ok: false, code: 'TREASURY_TRANSFER_NOT_FOUND', error: 'Treasury transfer not found.' },
        404
      );
    }

    if (!transfer.sourceTxHash || c.req.query('provider') !== 'true') {
      return c.json(
        {
          ok: true,
          liveTrackingAvailable: false,
          trackingSource: 'receipts',
          transfer: formatTreasuryTransferView(transfer),
          liveTracking: null,
        },
        200
      );
    }

    try {
      const live = await trackLiveTreasuryTransfer({
        transfer,
        env,
        fetchFn,
      });
      return c.json(
        {
          ok: true,
          liveTrackingAvailable: true,
          transfer: formatTreasuryTransferView(transfer),
          liveTracking: live,
        },
        200
      );
    } catch (err) {
      if (isProviderNotConfiguredError(err)) {
        return c.json(
          {
            ok: false,
            code: 'PROVIDER_NOT_CONFIGURED',
            provider: err.provider,
            missingEnvVars: [...err.missingEnvVars],
            error: err.message,
          },
          503
        );
      }
      throw err;
    }
  });

  app.post('/v1/treasury/transfers/:id/execute', async (c) => {
    const rawBody = await c.req.text();
    let bodyWorkspaceId: string | undefined;
    if (rawBody.trim().length > 0) {
      try {
        const parsedJson: unknown = JSON.parse(rawBody);
        if (
          !isRecord(parsedJson) ||
          Object.keys(parsedJson).some((key) => key !== 'workspaceId') ||
          ('workspaceId' in parsedJson && !asNonEmptyString(parsedJson['workspaceId']))
        ) {
          return c.json(
            {
              ok: false,
              code: 'INVALID_ARGS',
              error: 'Execution uses only the approved transfer.',
            },
            400
          );
        }
        bodyWorkspaceId = asNonEmptyString(parsedJson['workspaceId']);
      } catch {
        return c.json({ ok: false, code: 'INVALID_JSON', error: 'Invalid JSON body.' }, 400);
      }
    }

    const authRes = await authenticate(c, rawBody, true, bodyWorkspaceId);
    if (!authRes.ok) {
      return c.json({ ok: false, code: authRes.code, error: authRes.error }, authRes.status);
    }

    const transferId = (c.req.param('id') ?? '').trim();
    const env = c.env as TreasuryWorkerEnv | undefined;
    const store = await resolveStore(env);
    const now = nowFn();
    const nowIso = now.toISOString();

    const transfer = await store.getTreasuryTransfer(transferId);
    if (!transfer || transfer.workspaceId !== authRes.auth.workspaceId) {
      return c.json(
        { ok: false, code: 'TREASURY_TRANSFER_NOT_FOUND', error: 'Treasury transfer not found.' },
        404
      );
    }

    if (transfer.customerId !== authRes.auth.actorId || authRes.auth.authKind !== 'hmac') {
      return c.json(
        {
          ok: false,
          code: 'OPERATOR_REQUIRED',
          error: 'The signing operator must request execution.',
        },
        403
      );
    }
    if (transfer.budgetConsumed || transfer.sourceTxHash) {
      return c.json(
        {
          ok: false,
          code: 'TREASURY_SUBMISSION_LOCKED',
          transfer: formatTreasuryTransferView(transfer),
        },
        409
      );
    }
    const linkedApproval = transfer.approvalId
      ? await store.getPendingApproval(transfer.approvalId)
      : null;

    if (
      transfer.status !== 'approved' ||
      !linkedApproval ||
      linkedApproval.workspaceId !== transfer.workspaceId ||
      linkedApproval.status !== 'approved'
    ) {
      return c.json(
        {
          ok: false,
          code: 'TREASURY_TRANSFER_NOT_APPROVED',
          error: `Treasury transfer "${transfer.transferId}" requires approved status and approved pending_approvals record before execution.`,
        },
        409
      );
    }

    if (transfer.quoteExpiresAt <= nowIso && !transfer.budgetConsumed) {
      await store.saveTreasuryTransfer({
        ...transfer,
        status: 'expired',
        history: [...transfer.history, { status: 'expired', at: nowIso }],
        updatedAt: nowIso,
      });
      return c.json(
        {
          ok: false,
          code: 'DENY_QUOTE_EXPIRED',
          error: 'Treasury transfer quote has expired; stage a fresh quote before executing.',
        },
        409
      );
    }

    const [policy, approval] = await Promise.all([
      store.getTreasuryPolicy(transfer.workspaceId),
      authorizedTreasuryTerms(store, transfer, linkedApproval, nowIso),
    ]);
    if (!approval) return c.json({ ok: false, code: 'TREASURY_APPROVAL_MISMATCH' }, 409);
    if (!policy?.enabled || policy.killSwitchEngaged)
      return c.json({ ok: false, code: 'DENY_KILL_SWITCH_ENGAGED' }, 403);
    if (
      policy.customerId !== transfer.customerId ||
      policy.policyVersion !== transfer.quote['policyVersion']
    ) {
      return c.json({ ok: false, code: 'TREASURY_POLICY_CHANGED' }, 409);
    }
    const route = await treasuryRoute(store, configuredTreasuryRoutes(env, policy), {
      ...transfer,
      mode: transfer.quote['mode'],
      itsTokenId: transfer.preparedPayload['itsTokenId'],
    });
    if (!route || route.sourceAddress !== transfer.sourceAddress) {
      return c.json(
        {
          ok: false,
          code: 'PROVIDER_NOT_CONFIGURED',
          provider: 'TREASURY_SOURCE_SUBMITTER',
          missingEnvVars: [
            'TREASURY_SOURCE_SUBMITTER',
            'TREASURY_ROUTES',
            'TREASURY_WEBHOOK_SECRET',
          ],
          budgetConsumed: false,
          error: 'The approved treasury route is unavailable. No funds were submitted.',
        },
        503
      );
    }
    const estimate = sourceEstimate.safeParse(transfer.preparedPayload['sourceEstimate']);
    if (
      !estimate.success ||
      estimate.data.nativeGasFeeMinor !== transfer.nativeGasFeeMinor ||
      BigInt(estimate.data.gasCostStroops) > BigInt(policy.maxNativeGasStroops) ||
      (transfer.rail === 'layerzero' && estimate.data.discoveryMinAmountLD !== '0')
    ) {
      return c.json({ ok: false, code: 'TREASURY_REQUOTE_REQUIRED', budgetConsumed: false }, 409);
    }
    const consumed = await store.consumeTreasuryPolicyBudget({
      submission: {
        customerId: transfer.customerId,
        approvalId: approval.approvalId,
        policyVersion: policy.policyVersion,
        termsHash: approval.termsHash,
      },
      workspaceId: transfer.workspaceId,
      transferId: transfer.transferId,
      amountUsdCents: transfer.amountUsdCents,
      nowIso,
    });
    if (!consumed.ok) {
      const status =
        consumed.reason === 'transfer_not_approved'
          ? 409
          : consumed.reason === 'transfer_not_found'
            ? 404
            : 403;
      const code =
        consumed.reason === 'policy_disabled_or_killed'
          ? 'DENY_KILL_SWITCH_ENGAGED'
          : consumed.reason === 'policy_not_found'
            ? 'DENY_POLICY_UNCONFIGURED'
            : consumed.reason === 'limit_or_cooldown_exceeded'
              ? 'DENY_DAILY_LIMIT'
              : 'TREASURY_TRANSFER_NOT_APPROVED';
      return c.json(
        {
          ok: false,
          code,
          error: `Cannot consume treasury policy budget (${consumed.reason}).`,
        },
        status
      );
    }

    if (consumed.alreadyConsumedForTransfer)
      return c.json({ ok: false, code: 'TREASURY_SUBMISSION_LOCKED' }, 409);
    const submitted = await submitTreasuryTransfer({
      transfer,
      policy: consumed.policy,
      env,
      now,
      submitter: options.submitTreasurySourceImpl,
      approval,
    }).catch(() => null);
    let updatedTransfer =
      submitted &&
      (await applyTreasuryEvent(
        store,
        transfer.transferId,
        {
          ...submitted,
          leg: 'source',
          txHash: submitted.sourceTxHash,
          occurredAtMs: now.getTime(),
        },
        now
      ));
    if (!updatedTransfer) {
      const latest = await store.getTreasuryTransfer(transfer.transferId);
      if (latest?.sourceTxHash) updatedTransfer = latest;
      else if (latest) {
        await store.transitionTreasuryTransfer({
          expected: latest,
          next: {
            ...latest,
            errorCode: 'TREASURY_SUBMISSION_UNCERTAIN',
            updatedAt: nowIso,
            history: [...latest.history, { status: 'submission_uncertain', at: nowIso }],
          },
        });
      }
    }
    if (!updatedTransfer) {
      await store.recordAuditEvent({
        workspaceId: transfer.workspaceId,
        actorUserId: transfer.customerId,
        category: 'treasury',
        action: 'treasury.submission_uncertain',
        targetType: 'treasury_transfer',
        targetId: transfer.transferId,
      });
      return c.json(
        {
          ok: false,
          code: 'TREASURY_SUBMISSION_UNCERTAIN',
          budgetConsumed: true,
          error: 'Submission is unverified. Do not submit again. Await a signed receipt.',
        },
        502
      );
    }
    if (updatedTransfer.status === 'failed' || updatedTransfer.status === 'failed_stranded') {
      return c.json(
        {
          ok: false,
          code: updatedTransfer.errorCode,
          transfer: formatTreasuryTransferView(updatedTransfer),
        },
        502
      );
    }

    await store.recordAuditEvent({
      workspaceId: transfer.workspaceId,
      actorUserId: authRes.auth.actorId,
      category: 'treasury',
      action: 'treasury.transfer_submitted',
      targetType: 'treasury_transfer',
      targetId: updatedTransfer.transferId,
      metadata: {
        rail: updatedTransfer.rail,
        sourceTxHash: updatedTransfer.sourceTxHash,
        amountUsdCents: updatedTransfer.amountUsdCents,
      },
    });

    return c.json(
      {
        ok: true,
        transfer: formatTreasuryTransferView(updatedTransfer),
        policy: formatTreasuryPolicyView(consumed.policy),
        sourceTxHash: updatedTransfer.sourceTxHash,
        externalMessageId: updatedTransfer.externalMessageId,
      },
      200
    );
  });

  return {
    async onTransfer(event: ConfirmedWalletTransfer, env?: TreasuryWorkerEnv) {
      await walletTreasuryEvent(await resolveStore(env), event, nowFn());
    },
    async onRemoval(event: WalletTransferRemoval, env?: TreasuryWorkerEnv) {
      await walletTreasuryEvent(await resolveStore(env), event, nowFn());
    },
  };
}

export function createTreasuryApp(options: CreateTreasuryAppOptions = {}) {
  const app = new Hono<{ Bindings: TreasuryWorkerEnv }>();
  mountTreasuryRoutes(app, options);
  return app;
}
