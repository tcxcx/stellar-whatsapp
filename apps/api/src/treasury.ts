import { minorUnitsToDecimal } from './fx/amounts';
import { workerStore } from './worker-store';
import { approvalOrigin as resolveApprovalOrigin } from './public-origin';
import { sealValue } from './approval/finality';
import {
  canManageTreasury,
  createMemoryHarnessStore,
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
import { formatMoneyWithCode } from '@stellar-whatsapp/i18n';
import {
  formatQuoteAmount,
  getMessages,
  isolateLtr,
  resolveLanguageCode,
  type SupportedLanguageCode,
} from '@stellar-whatsapp/i18n';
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
  type TreasuryHoldingView,
  type TreasuryPolicyChangeRow,
  type TreasuryRailReadinessView,
  type TreasuryTransferRequest,
} from '@stellar-whatsapp/intelligence';
import {
  type CanonicalTransferIntent,
  computeIntentHash,
  evaluateTreasuryPolicy,
  isPolicyLooseningChange,
  normalizeTreasuryAddress,
  type PasskeyAssertionProof,
  type PreparedTransaction,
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
  treasuryPlace,
  type TreasuryPolicyConfig,
  type TreasuryPolicyDecision,
  type TreasuryTransferMode,
  type TreasuryTransferStatus,
  verifyPasskeyAssertionForIntent,
} from '@stellar-whatsapp/wallet-core';
import { type Context, Hono } from 'hono';
import type { BlankSchema, Schema } from 'hono/types';
import { z } from 'zod';
import { ceremonyCopy } from './approval/ceremony';
import { assertFiatCustomerCopy, type ParsedApprovalSession } from './approval/pages';
import {
  axelarRoute,
  axelarSeconds,
  type AxelarTerms,
  quoteAxelar,
  readAxelarBalance,
} from './axelar';
import {
  cctpDeliveryCost,
  cctpSeconds,
  cctpStatus,
  type CctpTerms,
  cctpTerms,
  isCctpRoute,
  quoteCctp,
  quoteCctpNetworkCost,
  readCctpBalances,
  readCctpTransfer,
  startCctpTransfer,
} from './cctp';
import { verifyMcpGrant } from './mcp/grants';
import {
  arrivalDecimals,
  missingTreasurySettings,
  treasuryAccount,
  type TreasuryRunEnv,
  type TreasuryTerms,
  treasuryTermsHash,
} from './treasury-run';

export { applyTreasuryApprovalDecision } from './treasury-run';

export interface TreasuryWorkerEnv extends TreasuryRunEnv {
  readonly ENVIRONMENT?: string;
  readonly HARNESS_HMAC_SECRET?: string;
  readonly APPROVAL_CONTINUATION_SECRET?: string;
  readonly AUTH_SESSION_SECRET?: string;
  readonly APPROVAL_ORIGIN?: string;
  readonly APPROVAL_PUBLIC_URL?: string;
  readonly NEXT_PUBLIC_APP_URL?: string;
}

export interface TreasuryHealthPayload {
  readonly ok: true;
  readonly service: 'stellar-whatsapp-treasury';
  readonly rails: readonly TreasuryBridgeRail[];
  readonly passkeyRequired: true;
}

export interface MountTreasuryRoutesOptions {
  readonly store?: HarnessStore;
  readonly resolveStore?: (env?: TreasuryWorkerEnv) => Promise<HarnessStore> | HarnessStore;
  readonly hmacSecret?: string;
  readonly authSessionSecret?: string;
  readonly approvalPublicUrl?: string;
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

/** What a rebalance costs right now, and what is certain to arrive. */
export interface TreasuryQuote {
  readonly quoteId: string;
  readonly executionAvailable: boolean;
  readonly selectedRail: TreasuryBridgeRail;
  readonly mode: TreasuryTransferMode;
  readonly sourceChain: TreasuryChainId;
  readonly destinationChain: TreasuryChainId;
  readonly asset: TreasuryAssetSymbol;
  readonly sourceAddress: string | null;
  readonly destinationAddress: string;
  readonly amountMinor: string;
  readonly expectedDestinationMinor: string;
  readonly amountUsdCents: number;
  readonly bridgeFeeUsdCents: number;
  /** The most the source network can charge, in the smallest unit of its own coin. */
  readonly nativeGasFeeStroopsOrWei: string;
  readonly estimatedSeconds: number;
  readonly expiresAt: string;
  readonly warnings: readonly string[];
}

/** How long the owner has to approve. The transfer waits a little longer, so the last second counts. */
const APPROVE_WITHIN_MS = 10 * 60_000;
const SEND_WITHIN_MS = 12 * 60_000;
const UNSIGNED_INT_RE = /^\d+$/;
/** https://docs.tenet.network/technical-documentation/deployments.md lists no test network. */
const LAYERZERO_UNAVAILABLE =
  'Not available on the test network. LayerZero carries USDT0, and no test version of it exists.';
const AXELAR_CARRIES =
  'Axelar goes only from Stellar to Ethereum Sepolia, and what arrives is its own version of the dollar.';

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

const TreasuryQuoteBodySchema = z.strictObject({
  workspaceId: z.string().trim().min(1).max(120).optional(),
  sourceChain: z.enum(TREASURY_CHAIN_IDS),
  destinationChain: z.enum(TREASURY_CHAIN_IDS),
  asset: z.enum(TREASURY_ASSET_SYMBOLS),
  amountMinor: z.string().trim().regex(UNSIGNED_INT_RE).optional(),
  amountUsdCents: z.number().int().positive().optional(),
  destinationAddress: z.string().trim().min(1).max(160).optional(),
  preferredRail: z.enum(['auto', ...TREASURY_BRIDGE_RAILS]).optional(),
});

const StageTreasuryTransferBodySchema = TreasuryQuoteBodySchema.extend({
  idempotencyKey: z.string().trim().min(1).max(160),
  locale: z.string().trim().min(2).max(32).optional(),
});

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

function formatTreasuryTransferView(record: TreasuryTransferStoreRecord, late = false) {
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
    submissionUncertain: late,
    sourceTxHash: record.sourceTxHash,
    externalMessageId: record.externalMessageId,
    destinationTxHash: record.destinationTxHash,
    quoteExpiresAt: record.quoteExpiresAt,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    completedAt: record.completedAt,
  };
}

/** Looking at a rebalance that is on its way also has the networks asked again. */
async function viewTreasuryTransfer(
  env: TreasuryWorkerEnv | undefined,
  record: TreasuryTransferStoreRecord
) {
  const live = ['approved', 'source_submitted', 'attesting_or_verifying'].includes(record.status)
    ? await readCctpTransfer(env, record.transferId).catch(() => null)
    : null;
  const late = live && live.progress.at !== 'signing' && cctpStatus(live) === 'checking';
  return formatTreasuryTransferView(record, Boolean(late));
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
  const [cctp, axelar] = await Promise.all([
    railObstacle(deps, policy, 'cctp'),
    railObstacle(deps, policy, 'axelar'),
  ]);
  const testnet = resolveDefaultEnvironment(deps.env) === 'testnet';
  return [
    { rail: 'cctp', ready: !cctp, reason: cctp ?? 'Ready. A quote shows the cost.' },
    {
      rail: 'layerzero',
      ready: false,
      reason: testnet ? LAYERZERO_UNAVAILABLE : 'Not connected.',
    },
    {
      rail: 'axelar',
      ready: testnet && !axelar,
      reason: testnet ? `${axelar ?? 'Ready.'} ${AXELAR_CARRIES}` : 'Not connected.',
    },
  ];
}

/** The amount Axelar delivers is its own version of the dollar, so the policy judges that asset. */
const railAsset = (rail: TreasuryBridgeRail) => (rail === 'axelar' ? 'ITS_TOKEN' : 'USDC');

function isOpenRoute(rail: TreasuryBridgeRail, from: TreasuryChainId, to: TreasuryChainId) {
  return rail === 'axelar' ? axelarRoute({ from, to }) !== null : isCctpRoute(from, to);
}

/** Why this workspace cannot rebalance this way yet, or null when it can. */
async function railObstacle(
  deps: TreasuryCoreDeps,
  policy: TreasuryPolicyStoreRecord | null,
  rail: 'cctp' | 'axelar'
): Promise<string | null> {
  const { store, env } = deps;
  if (!policy?.enabled || policy.killSwitchEngaged) return 'Treasury transfers are disabled.';
  const owner = await store.getCustomerWallet(policy.customerId);
  if (!hasOwnerPasskey(owner, policy)) return 'The owner of this policy needs a passkey first.';
  const places =
    policy.allowedRails.includes(rail) && policy.allowedAssets.includes(railAsset(rail))
      ? policy.allowedChains.filter(isTreasuryChainId)
      : [];
  const routes = places.flatMap((from) =>
    places.filter((to) => isOpenRoute(rail, from, to)).map((to) => ({ from, to }))
  );
  if (!routes.length) return 'The spending policy allows no route.';
  const missing = routes
    .map((route) => missingTreasurySettings(env, policy.workspaceId, route))
    .reduce((fewest, names) => (names.length < fewest.length ? names : fewest));
  return missing.length ? notConfigured(deps, policy.workspaceId, missing).message : null;
}

function hasOwnerPasskey(
  owner: Awaited<ReturnType<HarnessStore['getCustomerWallet']>>,
  policy: TreasuryPolicyStoreRecord
): boolean {
  return Boolean(
    owner?.passkeyCredentialId &&
    owner.workspaceId === policy.workspaceId &&
    owner.stellarNetwork === 'stellar-' + policy.environment
  );
}

/** What the treasury holds in each place its policy allows, or in its two main ones without a policy. */
async function readTreasuryHoldings(
  { store, env }: TreasuryCoreDeps,
  workspaceId: string
): Promise<readonly TreasuryHoldingView[]> {
  const policy = await store.getTreasuryPolicy(workspaceId);
  const environment = resolveDefaultEnvironment(env);
  const allowed = policy?.allowedChains.filter(isTreasuryChainId) ?? [];
  const places: readonly TreasuryChainId[] = allowed.length
    ? allowed
    : [`stellar-${environment}`, `arc-${environment}`];
  const cents = (micros: string) => Number(BigInt(micros) / 10_000n);
  const read = async (network: TreasuryChainId): Promise<TreasuryHoldingView[]> => {
    const account = treasuryAccount(env, workspaceId, network);
    if (!account) return [];
    const [circle, axelar] = await Promise.all([
      readCctpBalances(env, network, account).then(
        ({ usdc }) => cents(usdc),
        () => null
      ),
      readAxelarBalance(env, network, account).then(
        (held) => (held === null ? 0 : cents(held)),
        () => null
      ),
    ]);
    return [
      { network, asset: 'USDC', usdCents: circle },
      ...(axelar === 0 ? [] : [{ network, asset: 'ITS_TOKEN', usdCents: axelar } as const]),
    ];
  };
  return (await Promise.all(places.map(read))).flat();
}

/** Every customer owns a workspace, so an operator has to read which one the keys are for. */
function notConfigured(
  { channel }: TreasuryCoreDeps,
  workspaceId: string,
  missing: readonly string[]
) {
  return new ProviderNotConfiguredError(
    'TREASURY',
    missing,
    channel === 'whatsapp'
      ? 'The treasury cannot move money yet. Whoever runs Pasillo still has to finish its setup.'
      : `The treasury of workspace ${workspaceId} cannot send yet. This deploy still needs ${missing.join(', ')}.`
  );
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

function resolveAmount(
  request: Pick<TreasuryTransferRequest, 'amountMinor' | 'amountUsdCents'>,
  decimals: number
): number {
  const invalid = (reason: string) => new ToolExecutionError(reason, 400, 'INVALID_ARGS');
  const { amountMinor, amountUsdCents } = request;
  if (amountMinor === undefined) {
    if (amountUsdCents === undefined)
      throw invalid('Provide either "amountMinor" or "amountUsdCents".');
    return amountUsdCents;
  }
  const unitsPerCent = 10n ** BigInt(decimals - 2);
  const cents = Number(BigInt(amountMinor) / unitsPerCent);
  if (BigInt(amountMinor) % unitsPerCent || !Number.isSafeInteger(cents) || cents <= 0)
    throw invalid('Enter an exact number of cents.');
  if (amountUsdCents !== undefined && amountUsdCents !== cents)
    throw invalid('The amount and USD value disagree.');
  return cents;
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

interface TreasuryCoreDeps {
  readonly store: HarnessStore;
  readonly env?: TreasuryWorkerEnv;
  readonly approvalPublicUrl?: string;
  readonly channel: string;
  readonly now: () => Date;
}

interface BridgePrice {
  readonly terms:
    | Omit<CctpTerms, 'id' | 'purpose' | 'hookData' | 'sender'>
    | Omit<AxelarTerms, 'id' | 'purpose' | 'sender'>;
  /** The most the bridge keeps, in USDC with 6 decimals. */
  readonly fee: bigint;
  /** The most the whole transfer costs on the source network, in its own coin. */
  readonly networkCost: bigint;
  /** The most it costs on the destination if this Worker has to deliver it, in the coin there. */
  readonly deliveryCost: bigint;
  readonly seconds: number;
}

interface PricedTreasuryRequest extends BridgePrice {
  readonly policy: TreasuryPolicyStoreRecord;
  readonly decision: Extract<TreasuryPolicyDecision, { allowed: true }>;
  readonly quote: TreasuryQuote;
  readonly isOwnDestination: boolean;
  /** Why it cannot be sent yet, as the error that staging it answers with. */
  readonly problem: Error | null;
}

const ceilDiv = (value: bigint, by: bigint) => (value + by - 1n) / by;

async function priceBridge(
  env: TreasuryWorkerEnv | undefined,
  rail: TreasuryBridgeRail,
  route: Pick<CctpTerms, 'from' | 'to' | 'recipient' | 'amount'>
): Promise<BridgePrice> {
  if (rail === 'axelar') {
    const { gas, maxNetworkCost } = await quoteAxelar(env, route);
    return {
      terms: { over: 'axelar', ...route, gas, maxNetworkCost },
      fee: 0n,
      networkCost: BigInt(gas) + BigInt(maxNetworkCost),
      deliveryCost: 0n,
      seconds: axelarSeconds(route.to),
    };
  }
  const [{ maxFee, finality }, maxNetworkCost] = await Promise.all([
    quoteCctp(route),
    quoteCctpNetworkCost(env, route.from),
  ]);
  return {
    terms: { ...route, maxFee, finality, maxNetworkCost },
    fee: BigInt(maxFee),
    // Raising the allowance is a transaction of its own, so a burn can take two.
    networkCost: 2n * BigInt(maxNetworkCost),
    deliveryCost: cctpDeliveryCost(route.to),
    seconds: cctpSeconds(route.to),
  };
}

/**
 * Prices a rebalance from what the networks say now. It throws when the policy refuses it, first
 * before asking any network and then again with the real cost.
 */
async function priceTreasuryRequest(
  deps: TreasuryCoreDeps,
  request: TreasuryTransferRequest
): Promise<PricedTreasuryRequest> {
  const { store, env } = deps;
  const { workspaceId, sourceChain: from, destinationChain: to, preferredRail } = request;
  const asset =
    preferredRail === 'axelar' && request.asset === 'USDC' ? railAsset('axelar') : request.asset;
  const now = deps.now();
  const expiresAt = new Date(now.getTime() + SEND_WITHIN_MS).toISOString();
  const quoteId = `quote_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
  const source = TREASURY_CHAIN_REGISTRY[from];
  const decimals = assetDecimals(source);
  const amountUsdCents = resolveAmount(request, decimals);
  const policy = await store.getTreasuryPolicy(workspaceId);
  const rules = policy && storePolicyToCorePolicy(policy);
  const missing = missingTreasurySettings(env, workspaceId, { from, to });
  const own = treasuryAccount(env, workspaceId, to);
  const destination = request.destinationAddress
    ? normalizeTreasuryAddress(request.destinationAddress, TREASURY_CHAIN_REGISTRY[to].family)
    : own;
  // Without its settings the treasury cannot name its own accounts, and cannot send either.
  const isOwnDestination =
    missing.length > 0 ||
    destination === own ||
    (!!destination &&
      (await store.getCustomerWalletByAddress(destination))?.workspaceId === workspaceId);
  const evaluate = (bridgeFeeUsdCents: number, estimatedNativeGasStroops: string) =>
    evaluateTreasuryPolicy({
      policy: rules,
      usage: {
        dailySpentUsdCents: policy?.dailySpentUsdCents ?? 0,
        dailySpentUtcDay: policy?.spentDayUtcIso ?? toUtcDay(now),
        weeklySpentUsdCents: policy?.weeklySpentUsdCents ?? 0,
        weeklySpentUtcWeek: policy?.spentWeekUtcIso ?? toUtcIsoWeek(now),
        lastExecutedAtIso: policy?.lastExecutedAt ?? null,
      },
      authMethod: 'passkey_webauthn',
      sourceChain: from,
      destinationChain: to,
      asset,
      preferredRail,
      destinationAddress: destination ?? '',
      isOwnTreasuryDestination: isOwnDestination,
      amountUsdCents,
      slippageBps: 0,
      bridgeFeeUsdCents,
      estimatedNativeGasStroops,
      axelarCheck: { itsTokenId: axelarRoute({ from, to })?.destination.usdc.tokenId },
      nonce: quoteId,
      expiresAt,
      quoteExpiresAt: expiresAt,
      now,
    });
  const refusal = ({ reason, code }: Extract<TreasuryPolicyDecision, { allowed: false }>) =>
    new ToolExecutionError(reason, 403, code);

  const rail =
    rules?.enabled &&
    !rules.killSwitchEngaged &&
    selectTreasuryBridgeRail({
      sourceChain: from,
      destinationChain: to,
      asset,
      preferredRail,
      policy: rules,
    });
  if (rail && rail.ok && (!isOpenRoute(rail.rail, from, to) || asset !== railAsset(rail.rail)))
    throw new ToolExecutionError(
      `This is not available between ${treasuryPlace(from)} and ${treasuryPlace(to)}.`,
      400,
      'DENY_RAIL_UNSUPPORTED_FOR_ROUTE'
    );
  const asked = evaluate(0, '0');
  if (!asked.allowed && (destination || asked.code !== 'DENY_DESTINATION_NOT_ALLOWLISTED'))
    throw refusal(asked);
  if (!asked.allowed || !destination || !policy) throw notConfigured(deps, workspaceId, missing);

  const amount = (BigInt(amountUsdCents) * 10_000n).toString();
  const { selectedRail, selectedMode } = asked;
  const price = await priceBridge(env, selectedRail, {
    from,
    to,
    recipient: destination,
    amount,
  }).catch(() => {
    throw new ToolExecutionError(
      'The cost of this transfer cannot be read right now. Try again in a minute.',
      503,
      'TREASURY_QUOTE_UNAVAILABLE'
    );
  });
  const { fee, networkCost, deliveryCost } = price;
  if (fee >= BigInt(amount))
    throw new ToolExecutionError(
      'The fee would take all of this amount. Move a larger one.',
      400,
      'AMOUNT_TOO_SMALL'
    );
  const paysInUsd = source.nativeGasAsset === 'USDC';
  const bridgeFeeUsdCents = Number(ceilDiv(fee, 10_000n)) + coinUsdCents(from, networkCost);
  const decision = evaluate(
    bridgeFeeUsdCents + coinUsdCents(to, deliveryCost),
    source.family === 'stellar' ? networkCost.toString() : '0'
  );
  if (!decision.allowed) throw refusal(decision);

  const account = treasuryAccount(env, workspaceId, from);
  const accountThere = treasuryAccount(env, workspaceId, to);
  const problem =
    missing.length || !account || !accountThere
      ? notConfigured(deps, workspaceId, missing)
      : await accountProblem(deps, {
          from,
          to,
          account,
          destination,
          accountThere,
          usdc: BigInt(amount),
          coin: networkCost + (paysInUsd ? BigInt(amount) * 10n ** 12n : 0n),
          deliveryCost,
        });
  return {
    ...price,
    policy,
    decision,
    isOwnDestination,
    problem,
    quote: {
      quoteId,
      executionAvailable: !problem,
      selectedRail,
      mode: selectedMode,
      sourceChain: from,
      destinationChain: to,
      asset,
      sourceAddress: account,
      destinationAddress: destination,
      amountMinor: (BigInt(amountUsdCents) * 10n ** BigInt(decimals - 2)).toString(),
      expectedDestinationMinor: (
        (BigInt(amount) - fee) *
        10n ** BigInt(arrivalDecimals(selectedRail, to) - 6)
      ).toString(),
      amountUsdCents,
      bridgeFeeUsdCents,
      nativeGasFeeStroopsOrWei: networkCost.toString(),
      estimatedSeconds: price.seconds,
      expiresAt,
      warnings: problem ? [`Quote only. ${problem.message}`] : [],
    },
  };
}

/** Finds out before the owner signs, not after, that an account cannot send or receive. */
async function accountProblem(
  { store, env }: TreasuryCoreDeps,
  transfer: {
    readonly from: TreasuryChainId;
    readonly to: TreasuryChainId;
    readonly account: string;
    readonly destination: string;
    readonly accountThere: string;
    readonly usdc: bigint;
    readonly coin: bigint;
    readonly deliveryCost: bigint;
  }
): Promise<Error | null> {
  const { from, to, account, destination, accountThere, usdc, coin, deliveryCost } = transfer;
  const notReady = (reason: string) => new ToolExecutionError(reason, 409, 'TREASURY_NOT_READY');
  if (await store.isTreasurySourceLinked(account))
    return new ToolExecutionError(
      'The treasury key also opens a customer wallet. Give the treasury a key of its own.',
      409,
      'TREASURY_ACCOUNT_SHARED'
    );
  const intoStellar = TREASURY_CHAIN_REGISTRY[to].family === 'stellar';
  const [held, heldThere] = await Promise.all([
    readCctpBalances(env, from, account).catch(() => null),
    // Money sent to a Stellar account that cannot hold it would wait there, unminted. Money sent
    // anywhere else would wait if Circle gave up on it and the treasury could not pay the network.
    readCctpBalances(env, to, intoStellar ? destination : accountThere).catch(() => null),
  ]);
  const [place, placeThere] = [treasuryPlace(from), treasuryPlace(to)];
  const unread = (where: string) =>
    notReady(`The treasury account on ${where} cannot be read right now.`);
  if (!held) return unread(place);
  if (BigInt(held.usdc) < usdc)
    return notReady(
      `The treasury account on ${place} holds ${formatMoneyWithCode(Number(BigInt(held.usdc) / 10_000n), 'USD', 'en')}. That is not enough.`
    );
  if (BigInt(held.coin) < coin)
    return notReady(`The treasury account on ${place} cannot pay the network fee.`);
  if (!heldThere)
    return intoStellar
      ? notReady(`The account on ${placeThere} cannot receive this money yet.`)
      : unread(placeThere);
  return BigInt(heldThere.coin) < deliveryCost
    ? notReady(
        `The treasury account on ${placeThere} needs ${coinLabel(to, deliveryCost)} to deliver the money itself if Circle does not.`
      )
    : null;
}

/** What an amount of a network's own coin is worth in cents, where that coin is the dollar itself. */
function coinUsdCents(network: TreasuryChainId, amount: bigint): number {
  const { nativeGasAsset, nativeGasDecimals } = TREASURY_CHAIN_REGISTRY[network];
  return nativeGasAsset === 'USDC'
    ? Number(ceilDiv(amount, 10n ** BigInt(nativeGasDecimals - 2)))
    : 0;
}

function coinLabel(network: TreasuryChainId, amount: bigint): string {
  const { nativeGasAsset, nativeGasDecimals } = TREASURY_CHAIN_REGISTRY[network];
  return nativeGasAsset === 'USDC'
    ? formatMoneyWithCode(coinUsdCents(network, amount), 'USD', 'en')
    : `${minorUnitsToDecimal(amount.toString(), nativeGasDecimals)} ${nativeGasAsset}`;
}

function assetDecimals(spec: TreasuryChainSpec): number {
  return spec.cctp?.usdcDecimals ?? 6;
}

function treasuryQuoteCards(quote: TreasuryQuote) {
  const shown = { ...quote, policyDecision: { allowed: true, reasons: [] } };
  return {
    uiSpec: buildTreasuryQuoteUiSpec(shown),
    whatsappCard: formatTreasuryWhatsAppCard({ kind: 'quote', quote: shown }),
  };
}

function treasuryApprovalPayload(terms: TreasuryTerms, termsHash: string) {
  return {
    transferId: terms.transferId,
    termsHash,
    idempotencyKey: terms.idempotencyKey,
    rail: terms.rail,
    mode: terms.quote['mode'],
    sourceChain: terms.sourceChain,
    destinationChain: terms.destinationChain,
    asset: terms.asset,
    amountSourceMinor: terms.amountSourceMinor,
    expectedDestinationMinor: terms.expectedDestinationMinor,
    amountUsdCents: terms.amountUsdCents,
    bridgeFeeUsdCents: terms.bridgeFeeUsdCents,
    destinationAddress: terms.destinationAddress,
    isOwnTreasuryRebalance: terms.isOwnTreasuryRebalance,
    requiresPasskey: true,
  };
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
  /** What the chat says above the link, in the words of the page behind it. */
  readonly card: (language: SupportedLanguageCode) => {
    readonly title: string;
    readonly about: readonly string[];
    readonly fields: readonly { readonly label: string; readonly value: string }[];
  };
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
  const locale = input.locale ?? wallet?.locale ?? 'en';
  const language = resolveLanguageCode(locale, 'en');
  const { title, about, fields } = input.card(language);
  const { fallbackCardBody } = getMessages(language).whatsapp.approvalCards;
  const cardCopy = { title, body: [...about, fallbackCardBody].join('\n'), fields };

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
        cardCopy,
        actionMetadata: input.actionMetadata,
        riskLevel: 'low',
      },
      simulation,
      steps: [],
      executionResult: null,
      locale,
      expiresAt: sessionExpiresAt,
      consumedAt: null,
      createdAt: nowIso,
    }),
    deps.store.createApprovalIntent({
      approvalId: approval.id,
      workspaceId: approval.workspaceId,
      userId: input.customerId,
      tokenHash: intentTokenHash,
      channel: deps.channel,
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
  input: TreasuryTransferRequest & {
    readonly actorId: string;
    readonly idempotencyKey: string;
    readonly locale?: string;
  }
): Promise<{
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
}> {
  const { store, env, channel } = deps;
  const { actorId, idempotencyKey, locale, ...request } = input;
  const { workspaceId } = request;
  const requestHash = await sha256Hex(canonicalizeJsonValue(request));
  const existing = await store.getTreasuryTransferByIdempotencyKey(workspaceId, idempotencyKey);
  if (existing) {
    if (existing.customerId !== actorId || existing.quote['requestHash'] !== requestHash) {
      throw new ToolExecutionError(
        'This key belongs to a different treasury request.',
        409,
        'IDEMPOTENCY_CONFLICT'
      );
    }
    const approval = existing.approvalId
      ? await store.getPendingApproval(existing.approvalId)
      : null;
    return { idempotentReplay: true, transfer: existing, approval };
  }

  const { policy, quote, fee, deliveryCost, problem, isOwnDestination, ...price } =
    await priceTreasuryRequest(deps, request);
  if (problem) throw problem;
  const customerId = policy.customerId;
  const sender = quote.sourceAddress;
  const owner = await store.getCustomerWallet(customerId);
  if (actorId !== customerId || !sender || !hasOwnerPasskey(owner, policy))
    throw new ToolExecutionError(
      'Only the owner of the spending policy can move this money, with their passkey.',
      403,
      'OPERATOR_REQUIRED'
    );
  resolveApprovalOrigin(env, deps.approvalPublicUrl);

  const now = deps.now();
  const nowIso = now.toISOString();
  const transferId = `trf_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
  const priced = { ...price.terms, id: transferId, purpose: 'treasury', sender } as const;
  const carried = 'over' in priced ? priced : await cctpTerms(priced);
  const terms: TreasuryTerms = {
    transferId,
    workspaceId,
    customerId,
    idempotencyKey,
    rail: quote.selectedRail,
    sourceChain: quote.sourceChain,
    destinationChain: quote.destinationChain,
    asset: quote.asset,
    sourceAddress: sender,
    destinationAddress: quote.destinationAddress,
    isOwnTreasuryRebalance: isOwnDestination,
    amountSourceMinor: quote.amountMinor,
    expectedDestinationMinor: quote.expectedDestinationMinor,
    amountUsdCents: quote.amountUsdCents,
    bridgeFeeUsdCents: quote.bridgeFeeUsdCents,
    nativeGasFeeMinor: quote.nativeGasFeeStroopsOrWei,
    quoteExpiresAt: quote.expiresAt,
    quote: {
      quoteId: quote.quoteId,
      policyVersion: policy.policyVersion,
      requestHash,
      mode: quote.mode,
      estimatedSeconds: quote.estimatedSeconds,
    },
    preparedPayload: { [quote.selectedRail]: carried },
  };
  const termsHash = await treasuryTermsHash(terms);
  // It starts now and waits for the approval, so nobody has to remember to send it afterwards.
  await startCctpTransfer(env, carried, { by: 'worker', before: Date.parse(quote.expiresAt) });

  const source = TREASURY_CHAIN_REGISTRY[quote.sourceChain];
  const route = `${treasuryPlace(quote.sourceChain)} → ${treasuryPlace(quote.destinationChain)}`;
  const approval = await store.stageApproval({
    now,
    ttlSeconds: APPROVE_WITHIN_MS / 1000,
    workspaceId,
    createdByUserId: actorId,
    actionType: 'wallet.execute_treasury_transfer',
    summary: `Treasury rebalance of ${formatUsdCentsLabel(quote.amountUsdCents)}, ${route}`,
    amountCents: quote.amountUsdCents,
    currency: 'USD',
    payload: treasuryApprovalPayload(terms, termsHash),
    sourceChannel: channel,
  });

  const minimumReceived = minorUnitsToDecimal((BigInt(carried.amount) - fee).toString(), 6);
  const maximumTransferFee = minorUnitsToDecimal(fee.toString(), 6);
  const session = await createTreasuryApprovalSession({
    deps,
    approval,
    customerId,
    sessionKind: 'treasury_transfer',
    termsHash,
    recipientDisplayName: 'Account ending ' + quote.destinationAddress.slice(-6),
    bankDisplayName: route,
    destinationCity: '',
    amountUsdCents: quote.amountUsdCents,
    feeUsdCents: quote.bridgeFeeUsdCents,
    environment: source.environment,
    sourceAddress: sender,
    destinationAddress: quote.destinationAddress,
    actionMetadata: {
      transferId,
      rail: quote.selectedRail,
      sourceChain: quote.sourceChain,
      destinationChain: quote.destinationChain,
      asset: quote.asset,
      amountUsdCents: quote.amountUsdCents,
      minimumReceived,
      maximumTransferFee,
      maximumNetworkFee: minorUnitsToDecimal(
        quote.nativeGasFeeStroopsOrWei,
        source.nativeGasDecimals
      ),
      networkFeeCoin: source.nativeGasAsset,
      ...(deliveryCost > 0n
        ? {
            maximumDeliveryFee: minorUnitsToDecimal(
              deliveryCost.toString(),
              TREASURY_CHAIN_REGISTRY[quote.destinationChain].nativeGasDecimals
            ),
            deliveryFeeCoin: TREASURY_CHAIN_REGISTRY[quote.destinationChain].nativeGasAsset,
          }
        : {}),
    },
    card(language) {
      const words = ceremonyCopy(language);
      const usd = (amount: string) => `$${formatQuoteAmount(amount, language)} USD`;
      return {
        title: words.treasuryTitle,
        about: [
          isolateLtr(route, language),
          ...(quote.selectedRail === 'axelar'
            ? [words.axelarArrival.replace('{place}', treasuryPlace(quote.destinationChain))]
            : []),
        ],
        fields: [
          {
            label: getMessages(language).whatsapp.approvalCards.fieldAmount,
            value: usd(minorUnitsToDecimal(carried.amount, 6)),
          },
          { label: words.arrives, value: usd(minimumReceived) },
          { label: words.fee, value: usd(maximumTransferFee) },
        ],
      };
    },
    locale,
  });

  const transfer = await store.saveTreasuryTransfer({
    ...terms,
    status: 'staged_approval',
    approvalId: approval.id,
    approvalIntentId: session.intentId,
    history: [
      {
        status: 'staged_approval',
        at: nowIso,
        actorId,
        approvalId: approval.id,
        approvalIntentId: session.intentId,
      },
    ],
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  await store.recordAuditEvent({
    workspaceId,
    actorUserId: actorId,
    category: 'treasury',
    action: 'treasury.transfer_staged',
    targetType: 'treasury_transfer',
    targetId: transferId,
    metadata: {
      approvalId: approval.id,
      approvalIntentId: session.intentId,
      rail: transfer.rail,
      sourceChain: transfer.sourceChain,
      destinationChain: transfer.destinationChain,
      amountUsdCents: transfer.amountUsdCents,
      channel,
    },
  });

  return {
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
  };
}

async function applyOrStageTreasuryPolicyCore(
  deps: TreasuryCoreDeps,
  input: {
    readonly workspaceId: string;
    readonly actorId: string;
    readonly customerId?: string;
    readonly patch: z.infer<typeof PutTreasuryPolicyBodySchema>;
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
      metadata: { policyVersion: policy.policyVersion, channel: deps.channel },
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

  // The treasury's own accounts are what a rebalance moves money between, so a place comes with its
  // account. Only for places this change opens, or a tightening would need an approval.
  const known = currentCore?.allowedDestinationAddresses ?? [];
  const opened = (patch.allowedChains ?? []).filter(
    (chain) => !known.length || !currentCore?.allowedChains.includes(chain)
  );
  const destinations = patch.allowedDestinationAddresses ??
    patch.allowedDestinations ?? [
      ...new Set([
        ...known,
        ...opened.flatMap((chain) => treasuryAccount(deps.env, input.workspaceId, chain) ?? []),
      ]),
    ];

  // Allowing Axelar's asset means the only one this Worker can send, so nobody has to know its id.
  const axelarDollars = patch.allowedAssets?.includes('ITS_TOKEN')
    ? TREASURY_CHAIN_IDS.flatMap((id) => TREASURY_CHAIN_REGISTRY[id].axelar?.usdc.tokenId ?? [])
    : [];

  const proposedCore: TreasuryPolicyConfig = {
    workspaceId: input.workspaceId,
    environment: patch.environment ?? currentCore?.environment ?? defaultEnv,
    enabled: patch.enabled ?? currentCore?.enabled ?? !patch.killSwitchEngaged,
    killSwitchEngaged: patch.killSwitchEngaged ?? currentCore?.killSwitchEngaged ?? false,
    allowedRails: patch.allowedRails ?? currentCore?.allowedRails ?? ['cctp'],
    allowedChains: patch.allowedChains ?? currentCore?.allowedChains ?? [],
    allowedAssets: patch.allowedAssets ?? currentCore?.allowedAssets ?? ['USDC'],
    allowedDestinationAddresses: destinations,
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
    allowedAxelarItsTokenIds: patch.allowedAxelarItsTokenIds ?? [
      ...new Set([...(currentCore?.allowedAxelarItsTokenIds ?? []), ...axelarDollars]),
    ],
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
    sourceChannel: deps.channel,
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
    card(language) {
      const { treasuryPolicyTitle, perPayment, dailyLimit } = ceremonyCopy(language);
      const limits = [
        [perPayment, 'maxSingleTransferUsdCents'],
        [dailyLimit, 'maxDailyVolumeUsdCents'],
      ] as const;
      return {
        title: treasuryPolicyTitle,
        about: [],
        fields: limits
          .filter(([, limit]) => proposedCore[limit] !== currentCore?.[limit])
          .map(([label, limit]) => ({
            label,
            value: formatMoneyWithCode(proposedCore[limit], 'USD', language),
          })),
      };
    },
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
      channel: deps.channel,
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
  readonly now?: () => Date;
}): Pick<
  ToolExecutorCapabilities,
  | 'treasuryWorkspaceId'
  | 'resolveTreasuryHoldings'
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
    channel: input.channel ?? 'mcp',
    now: input.now ?? (() => new Date()),
  };

  return {
    treasuryWorkspaceId: input.env?.TREASURY_WORKSPACE_ID?.trim(),

    resolveTreasuryHoldings: ({ workspaceId }) => readTreasuryHoldings(deps, workspaceId),

    async resolveTreasuryRailReadiness({ workspaceId }) {
      return buildRailReadiness(deps, await deps.store.getTreasuryPolicy(workspaceId));
    },

    async quoteTreasuryTransfer(args) {
      const { quote, decision } = await priceTreasuryRequest(deps, args);
      return {
        quote: { ...quote, policyDecision: decision },
        ...treasuryQuoteCards(quote),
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
          sourceTxHash: args.sourceTxHash.toLowerCase(),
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

      const snapshot = { transfer: await viewTreasuryTransfer(deps.env, transfer) };
      return {
        ...snapshot,
        uiSpec: buildTreasuryTrackUiSpec(snapshot),
        whatsappCard: formatTreasuryWhatsAppCard({ kind: 'track', ...snapshot }),
        _meta: { ui: { resourceUri: TREASURY_PLAN_UI_RESOURCE_URI } },
      };
    },

    async stageTreasuryTransfer(args) {
      const staged = await stageTreasuryTransferCore(deps, args);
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
      channel: 'api',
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
      const { quote, decision } = await priceTreasuryRequest(makeDeps(store, env), {
        ...parsed.data,
        workspaceId: authRes.auth.workspaceId,
      });
      return c.json(
        { ok: true, quote, policyDecision: decision, ...treasuryQuoteCards(quote) },
        200
      );
    } catch (error) {
      return refused(c, error);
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
        transfers: await Promise.all(transfers.map((entry) => viewTreasuryTransfer(env, entry))),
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
        ...parsed.data,
        workspaceId: authRes.auth.workspaceId,
        actorId: authRes.auth.actorId,
      });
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
    } catch (error) {
      return refused(c, error);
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

    return c.json({ ok: true, transfer: await viewTreasuryTransfer(env, transfer) }, 200);
  });
}

function refused(c: Context, error: unknown) {
  if (isProviderNotConfiguredError(error))
    return c.json(
      {
        ok: false,
        code: 'PROVIDER_NOT_CONFIGURED',
        provider: error.provider,
        missingEnvVars: [...error.missingEnvVars],
        error: error.message,
      },
      503
    );
  if (error instanceof ToolExecutionError)
    return c.json({ ok: false, code: error.code, error: error.message }, error.status);
  throw error;
}

export function createTreasuryApp(options: CreateTreasuryAppOptions = {}) {
  const app = new Hono<{ Bindings: TreasuryWorkerEnv }>();
  mountTreasuryRoutes(app, options);
  return app;
}
