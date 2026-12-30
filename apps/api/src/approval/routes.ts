import { stellarReplacement, type FinalityEvent } from '../stellar-receipts';
import { HTTPException } from 'hono/http-exception';
import {
  submitStellarApproval,
  recordQueuedRelay,
  withStepReceipt,
  matchUnconfirmedBroadcast,
  reopenApproval,
} from './broadcast';
import { recordPaymentCashflow } from './payment-cashflow';
import {
  CREATION_ENDS_AFTER_MS,
  openApproval,
  type PaymentCheckBindings,
  readOutcome,
  type SentPayment,
  settledApproval,
  STALLED_AFTER_MS,
  type WatchedPayment,
  watchPayment,
} from './payment-checks';
import {
  receiptChannel,
  sendActivityReceipt,
  UNCONFIRMED_RECEIPT,
  type ReceiptChannel,
} from '../whatsapp-template';
import { receiptCallback } from '../whatsapp-receipts';
import { workerStore } from '../worker-store';
import { walletPolicy, resolveEffectiveWalletPolicy, walletCharge } from './limits';
import { liveFxRates } from '../fx/prices';
import { publicPermission, verifyPermission, resolvePreparation } from './permission';
import { matchesAccountRule } from './account-rule';
import {
  matchesSavingsApproval,
  recordSavingsReceipt,
  savingsReceipt,
  savingsSettings,
  type SavingsReceipt,
} from './savings';
import { claimCode, claimCodeHash as hashClaim, claimUrl, matchesClaimCode } from './claim-code';
import {
  claimDays,
  fundingAddress,
  scheduleClaimReturn,
  type ClaimReturnBindings,
} from './claim-expiry';
import {
  activeNetwork,
  canRelay,
  walletOnNetwork,
  stellarNetwork as selectedStellarNetwork,
  stellarRpcOptions,
} from '../chain-config';
import { ceremonyCopy } from './ceremony';
import { ceremonyStatus, issueCeremonyAccess, readCeremony } from './ceremony-status';
import type { WalletEventRooms } from '../wallet-events';
import { reportFailure } from '../failures';
import { canonicalIntent, intentProblem, authorizationOnly } from './intent';
import { approvalOrigin, relyingPartyId } from '../public-origin';
import { bridgeEnabled, fxChain, type FxNetworkEnv } from '../fx/network';
import { swapAmounts, walletSwapTerms, swapNonce } from '../fx/quote';
import { matchesSwapApproval, protectedQuote } from './swap';
import { configuredReferralReward, renderSavedReceipt, receiptLinks } from '../receipts';
import { sealValue, approvalCardCopy } from './finality';
import { connectWalletOwner } from '../wallet/identity';
import { answerHost, openPrepared, type HostContext } from '../wallet/split';
import {
  confirmAnchorWithdrawal,
  reserveAnchorWithdrawal,
  releaseAnchorWithdrawal,
} from '../ramp/settlement';
import {
  canManageTreasury,
  type AnchorSessionRecord,
  type ClaimablePaymentLinkRecord,
  restoredFundingLink,
  type ApprovalReceiptEffect,
  type PaymentReceiptTransition,
  createMemoryHarnessStore,
  type CustomerWalletRecord,
  type UpsertCustomerWalletInput,
  type D1DatabaseLike,
  type HarnessStore,
  hashSecretToken,
  type ReferralRecord,
  type RemittanceSettlementRecord,
  type SessionDelegationRecord,
  type WalletApprovalSessionRecord,
  type WalletGuardianRecord,
} from '@stellar-whatsapp/db';
import {} from '@stellar-whatsapp/harness';
import {
  isolateLtr,
  normalizeSupportedLocale,
  t,
  resolveLanguageCode,
} from '@stellar-whatsapp/i18n';
import {
  assessStellarCounterpartyRisk,
  splitIn,
  type StellarRavenKnowledgeProvider,
} from '@stellar-whatsapp/intelligence';
import {
  bytesToBase64Url,
  type CanonicalTransferIntent,
  evaluateWalletPolicy,
  type PasskeyAssertionProof,
  type PasskeyPublicCredential,
  type PreparedTransaction,
  type SubmittedTransactionResult,
  type SupportedWalletNetwork,
  type TransactionSimulationResult,
  verifyIntentIntegrity,
  verifyPasskeyAssertionForIntent,
  type WalletAdapter,
  type WalletPolicyConfig,
} from '@stellar-whatsapp/wallet-core';
import { RegistrationSchema, readRegisteredPasskey } from './registration';
import {
  createArcSubmitter,
  isVerifiedArcAccount,
  createEvmWalletAdapter,
} from '@stellar-whatsapp/wallet-evm';
import {
  createStellarRelayerFromEnv,
  createStellarWalletAdapter,
  type DeployStellarAccountResult,
  stellarEnvelopeDetails,
  getStellarNetworkContracts,
  findPinnedStellarYieldVault,
  type PreparedSorobanStep,
  type BeforeStellarBroadcast,
  type StellarOutcome,
  StellarRelayRefused,
  type StellarWalletAdapter,
  STELLAR_ENVELOPE_SECONDS,
} from '@stellar-whatsapp/wallet-stellar';
import {
  type ChannelAdapterConfig,
  classifyWhatsAppDeliveryError,
  formatWhatsAppMarkdown,
  sendWhatsAppTextReceipt,
  waBold,
} from '@stellar-whatsapp/whatsapp';
import {
  type ApprovalStepReceipt,
  type ConfirmedApproval,
  type Submission,
  approvalReceiptLocation,
  matchingReceiptLocation,
  openValue,
  sameAddress,
  isApprovalReceiptRemoved,
  projectDeployment,
  transferMatchesApproval,
  findObservedTransfer,
  sealAssertions,
  openAssertions,
} from './finality';
import { minorToDisplayCents } from '../deposits';
import type { ConversionReceipt } from '../fx/stablefx';
import { compareDecimalStrings, decimalToMinorUnits } from '../fx/stablefx/providers';
import { authenticateWalletSessionCookie, walletSessionConfig } from '../wallet-session';
import {
  fundingReplacement,
  recordClaimFunding,
  redeemClaim,
  settleClaim,
  reverseClaim,
  addressedPhone,
} from './claims';
import { type Context, Hono, type Schema } from 'hono';
import type { BlankSchema } from 'hono/types';
import { z } from 'zod';
import {
  type ConfirmedWalletTransfer,
  type WalletTransferRemoval,
  recordProtocolCashflowEvent,
  toCashflowNetwork,
} from '../cashflow';
import type { MerchantHooks } from '../merchant/routes';
import {
  applyTreasuryApprovalDecision,
  commitTreasuryPolicyApproval,
  reviewTreasuryPolicy,
} from '../treasury';
import {
  createDiditKycClient,
  type DiditKycClient,
  type DiditTransactionScreeningResult,
} from '../didit';
import {
  APPROVAL_SESSION_KINDS,
  type ApprovalSessionKind,
  assertFiatCustomerCopy,
  type ConversionMetadata,
  formatCents,
  type ParsedApprovalSession,
  renderApprovalPageHtml,
  renderClaimPageHtml,
  renderClosedLinkHtml,
  renderErrorPageHtml,
  renderLegalPageHtml,
  renderOnboardingPageHtml,
  renderPayPageHtml,
  resolveActiveLocale,
  type RiskLevel,
  sanitizeCustomerWarningText,
  SESSION_KIND_CONFIG,
  treasuryPolicyPreview,
} from './pages';

export { assertFiatCustomerCopy };
export type { ConversionMetadata };

export interface ServiceFetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface InProcessJsonRequest {
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly body?: Record<string, unknown>;
  readonly env?: WalletApprovalEnv;
}

export interface InProcessJsonResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly data: Record<string, unknown> | null;
}

export type InProcessServiceRequestHandler = (
  input: InProcessJsonRequest
) => Promise<InProcessJsonResponse | Response>;

export interface WalletApprovalEnv extends ClaimReturnBindings, PaymentCheckBindings, FxNetworkEnv {
  readonly WALLET_LIMITS?: unknown;
  readonly WALLET_EVENTS?: WalletEventRooms;
  readonly PASILLO_WALLET_ORIGIN?: string;
  readonly DB?: D1DatabaseLike;
  readonly APPROVAL_ORIGIN?: string;
  readonly APPROVAL_PUBLIC_URL?: string;
  readonly NEXT_PUBLIC_APP_URL?: string;
  readonly APPROVAL_RP_ID?: string;
  readonly REFERRAL_REWARD_CENTS?: string;
  readonly AUTH_SESSION_SECRET?: string;
  readonly APPROVAL_CONTINUATION_SECRET?: string;
  readonly ARC_RPC_URL?: string;
  readonly ARC_SUBMITTER_TOKEN?: string;
  readonly ARC_SUBMITTER_URL?: string;
  readonly STELLAR_SAVINGS_VAULTS?: string;
  readonly STELLAR_SOROBAN_RPC_URL?: string;
  readonly STELLAR_HORIZON_URL?: string;
  readonly STELLAR_SPONSOR_SECRET?: string;
  readonly STELLAR_RAVEN_OAUTH_TOKEN?: string;
  readonly STELLAR_RAVEN_MCP_URL?: string;
  readonly CHANNELS_API_KEY?: string;
  readonly OZ_CHANNELS_API_KEY?: string;
  readonly OZ_CHANNELS_BASE_URL?: string;
  readonly OZ_CHANNELS_PLUGIN_ID?: string;
  readonly DIDIT_API_KEY?: string;
  readonly DIDIT_WORKFLOW_ID?: string;
  readonly DIDIT_TX_MONITORING?: string;
  readonly FX?: ServiceFetcher;
  readonly FX_BASE_URL?: string;
  readonly RAMP?: ServiceFetcher;
  readonly RAMP_BASE_URL?: string;
  readonly WHATSAPP_ACTIVITY_TEMPLATE?: string;
  readonly WHATSAPP_ACCESS_TOKEN?: string;
  readonly WHATSAPP_PHONE_NUMBER_ID?: string;
  readonly STABLEFX_HMAC_SECRET?: string;
}

export interface ApprovalHealthPayload {
  readonly ok: true;
  readonly service: 'stellar-whatsapp-approval';
  readonly passkeyRequired: true;
  readonly frameAncestors: 'none';
}

export function getApprovalHealthPayload(): ApprovalHealthPayload {
  return {
    ok: true,
    service: 'stellar-whatsapp-approval',
    passkeyRequired: true,
    frameAncestors: 'none',
  };
}

const MOTORA_FX_SIGNATURE_HEADER = 'X-Bufi-Motora-Fx-Signature';
const MOTORA_FX_MAC_PURPOSE = 'motora-fx:corridor-engine:v1';
const APPROVAL_CSP_HEADER =
  "default-src 'self' 'unsafe-inline'; frame-ancestors 'none'; connect-src 'self'; base-uri 'none'; form-action 'self'";
const PUBLIC_LEGAL_PAGES = ['privacy', 'terms', 'data-deletion'] as const;
const NOINDEX_ROBOTS_HEADER = 'noindex, nofollow, nosnippet, noimageindex';
const CLAIM_REDEEM_LOCK_PREFIX = 'claim_redeem:';
const NONCE_STORE_KEY_PREFIX = 'wallet_nonce:';

function nonceStoreKey(customerId: string, nonce: string): string {
  return `${NONCE_STORE_KEY_PREFIX}${customerId}:${nonce}`;
}

function isInternalLockSession(record: WalletApprovalSessionRecord): boolean {
  return (
    record.intentId.startsWith(CLAIM_REDEEM_LOCK_PREFIX) ||
    record.prepared['kind'] === 'claim_redemption_lock'
  );
}

function isCollected({ status }: ClaimablePaymentLinkRecord) {
  return status === 'redeeming' || status === 'claimed';
}

function applyApprovalSecurityHeaders(c: Context, isPublicLegal = false): void {
  if (!isPublicLegal && !PUBLIC_LEGAL_PAGES.some((slug) => c.req.path === `/${slug}`)) {
    c.header('x-robots-tag', NOINDEX_ROBOTS_HEADER);
  }
  c.header('x-frame-options', 'DENY');
  c.header('content-security-policy', APPROVAL_CSP_HEADER);
  c.header('referrer-policy', 'no-referrer');
  c.header('cache-control', 'no-store');
}

const RISK_LEVEL_RANK: Readonly<Record<RiskLevel, number>> = {
  low: 0,
  medium: 1,
  high: 2,
};

const RAVEN_WARNING_DETAILS: Readonly<Record<string, string>> = {
  secret_material_detected: 'sensitive secret material was detected in the recipient field',
  unfunded_account: 'destination account has no prior on-chain activity',
  vulnerable_contract_wasm: 'destination contract matched a known vulnerable implementation',
  contract_not_deployed: 'destination contract is not deployed on this network',
  unverified_contract_wasm: 'destination contract code is unverified',
  raven_advisory_flagged: 'security advisory matched this counterparty',
};

const PasskeyCredentialInputSchema = z.object({
  credentialId: z.string().min(1).max(256),
  publicKeySpkiBase64Url: z.string().min(16).max(512),
  rpId: z.string().min(1).max(255),
  counter: z.number().int().min(0).default(0),
  createdAt: z.string().optional(),
});

const PasskeyProofInputSchema = z.object({
  credentialId: z.string().min(1),
  clientDataJSONBase64Url: z.string().min(1),
  authenticatorDataBase64Url: z.string().min(1),
  signatureBase64Url: z.string().min(1),
});

const PreparedSorobanStepSchema = z.object({
  kind: z.enum([
    'usdc_approve',
    'cctp_deposit_for_burn',
    'add_spending_limit_rule',
    'add_guardian_rule',
    'yield_deposit',
    'yield_withdraw',
  ]),
  scheme: z.literal('preimage-v1'),
  networkPassphrase: z.string().min(1),
  smartAccount: z.string().min(1),
  accountWasmHash: z.string().min(1),
  verifierContract: z.string().min(1),
  contractAddress: z.string().min(1),
  sacContract: z.string().min(1),
  functionName: z.enum([
    'approve',
    'deposit_for_burn',
    'add_context_rule',
    'deposit',
    'withdraw',
    'submit',
  ]),
  args: z.record(z.string(), z.union([z.string(), z.number(), z.null()])),
  intentHash: z.string().regex(/^[0-9a-f]{64}$/),
  nonce: z.string().min(1),
  authNonce: z.string().min(1),
  expiresAt: z.string().min(1),
  expirationLedger: z.number().int().positive(),
  contextRuleIds: z.array(z.number().int().min(0)),
  hostFunctionXdr: z.string().min(1),
  authEntryXdr: z.string().min(1),
  authDigestPreimageXdr: z.string().min(1),
  signaturePayloadHex: z.string().min(1),
  authDigestHex: z.string().regex(/^[0-9a-fA-F]{64}$/),
  authDigestBase64Url: z.string().min(1),
});

const ConversionMetadataSchema = walletSwapTerms;
const recoveryUnavailable = { ok: false, code: 'RECOVERY_UNAVAILABLE' } as const;

const RegisterAccountSchema = z.object({
  customerId: z.string().min(1).max(120),
  workspaceId: z.string().min(1).max(120).optional(),
  whatsappUserId: z.string().trim().min(1).max(64).optional(),
  displayName: z.string().trim().min(1).max(120).optional(),
  locale: z.string().trim().min(2).max(32).optional(),
  family: z.enum(['stellar', 'evm']).default('stellar'),
  network: z
    .enum([
      'stellar-testnet',
      'stellar-mainnet',
      'arc-testnet',
      'arc-mainnet',
      'avalanche-fuji',
      'avalanche-mainnet',
    ])
    .default('stellar-testnet'),
  passkey: PasskeyCredentialInputSchema,
  recoveryGuardianIds: z.array(z.string().min(1)).max(5).default([]),
});

const CreateOnboardingSessionSchema = z.object({
  customerId: z.string().min(1).max(120),
  workspaceId: z.string().min(1).max(120).optional(),
  whatsappUserId: z.string().trim().min(1).max(64).optional(),
  displayName: z.string().trim().min(1).max(120).optional(),
  locale: z.string().trim().min(2).max(32).optional(),
  ttlSeconds: z.number().int().min(60).max(3600).default(600),
});

const CompleteOnboardingSchema = z.strictObject({
  token: z.string().min(16).max(256),
  registration: RegistrationSchema,
});

const StageApprovalSessionSchema = z.object({
  customerId: z.string().min(1).max(120),
  approvalId: z.string().min(1).max(120).optional(),
  workspaceId: z.string().min(1).max(120).optional(),
  channelThreadId: z.string().trim().min(1).max(120).optional(),
  locale: z.string().trim().min(2).max(32).optional(),
  sessionKind: z.enum(APPROVAL_SESSION_KINDS).default('transfer'),
  recipientDisplayName: z.string().min(1).max(120),
  bankDisplayName: z.string().min(1).max(120),
  destinationCity: z.string().min(1).max(120).optional(),
  ttlSeconds: z.number().int().min(60).max(300).default(300),
  prepared: z.object({
    intent: canonicalIntent,
    intentHash: z.string().regex(/^[0-9a-f]{64}$/),
    unsignedPayload: z.string().min(2),
    payloadEncoding: z.enum([
      'soroban-auth-xdr',
      'erc4337-userop-json',
      'cctp-v2-burn-json',
      'local-action-json',
    ]),
    sponsorMode: z.enum(['oz-channels', 'arc-usdc-paymaster', 'treasury-bridge', 'none']),
  }),
  simulation: z
    .object({
      coverage: z.enum(['transaction', 'first_step']).optional(),
      ok: z.boolean(),
      intentHash: z.string().regex(/^[0-9a-f]{64}$/),
      estimatedFeeStroopsOrWei: z.string(),
      sponsorAbsorbsGas: z.boolean(),
      expectedBalanceDeltaMinor: z.string(),
      warnings: z.array(z.string()),
      error: z.string().optional(),
      simulatedAt: z.string(),
    })
    .optional(),
  steps: z.array(PreparedSorobanStepSchema).max(8).optional(),
  conversionMetadata: ConversionMetadataSchema.optional(),
  actionMetadata: z.record(z.string(), z.unknown()).optional(),
  cardCopy: approvalCardCopy.optional(),
  riskWarnings: z.array(z.string().trim().min(1).max(500)).max(20).optional(),
  riskLevel: z.enum(['low', 'medium', 'high']).optional(),
});

const AuthorizeIntentSchema = z.object({
  token: z.string().min(16).max(256),
  customerId: z.string().min(1).max(120),
  decision: z.enum(['approved', 'rejected']),
  passkeyProof: PasskeyProofInputSchema.optional(),
  stepProofs: z.array(PasskeyProofInputSchema).min(1).max(8).optional(),
});

const RedeemClaimSchema = z.strictObject({
  code: z.string().trim().min(8).max(256),
});

const StartKycProxySchema = z.object({
  customerId: z.string().trim().min(1).max(120),
  callbackUrl: z.string().url().optional(),
});

function plainWhatsAppFieldLabel(label: string): string {
  return label.replace(/^\*+|\*+$/g, '').trim();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

const receiptSummary = z.object({
  referenceCode: z.string().optional(),
  savings: z.object({ amountDisplayCents: z.number() }).optional(),
  settlement: z.object({ receiveAmountCents: z.number() }).optional(),
  onchainPolicy: z.record(z.string(), z.unknown()).optional(),
  guardian: z.object({ guardianLabel: z.string() }).optional(),
  sessionDelegation: z.object({ delegateLabel: z.string().nullable() }).optional(),
  claimableLink: z.object({ id: z.string() }).optional(),
});

function conversionOwnsReceipt(record: WalletApprovalSessionRecord) {
  const conversion = record.executionResult?.['fxConversion'];
  return (
    record.sessionKind === 'cctp_convert' &&
    isRecord(conversion) &&
    (conversion['status'] === 'completed' || conversion['status'] === 'reversed')
  );
}

async function approvalSettlementId(intentId: string) {
  return 'stl_' + (await sha256Hex('pasillo:stl:' + intentId)).slice(0, 14);
}

async function paymentReceiptTransition(
  store: HarnessStore,
  record: WalletApprovalSessionRecord,
  status: PaymentReceiptTransition['status'],
  now: Date
): Promise<PaymentReceiptTransition | undefined> {
  const txHash = readNonEmptyString(record.executionResult?.['txHash']);
  if (!txHash || (record.sessionKind !== 'transfer' && record.sessionKind !== 'payment_request'))
    return;
  const metadata = record.prepared['actionMetadata'];
  const requestId =
    record.sessionKind === 'payment_request' && isRecord(metadata) && metadata['mode'] === 'pay'
      ? readNonEmptyString(metadata['requestId'])
      : undefined;
  const link = requestId && (await store.getClaimablePaymentLink(requestId));
  const request =
    link && link.kind === 'payment_request'
      ? { id: link.id, senderCustomerId: link.senderCustomerId }
      : undefined;
  return {
    settlementId: await approvalSettlementId(record.intentId),
    customerId: record.customerId,
    txHash,
    request,
    status,
    updatedAt: now.toISOString(),
  };
}

function readNonNegativeInt(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.round(value);
  }
  return undefined;
}

function readPositiveInt(value: unknown): number | undefined {
  const n = readNonNegativeInt(value);
  return n !== undefined && n > 0 ? n : undefined;
}

function readDigitsString(value: unknown): string | undefined {
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    return value.trim();
  }
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return String(value);
  }
  return undefined;
}

function maxRiskLevel(a: RiskLevel, b: RiskLevel): RiskLevel {
  return RISK_LEVEL_RANK[b] > RISK_LEVEL_RANK[a] ? b : a;
}

function parseRiskLevel(value: unknown): RiskLevel | undefined {
  if (value === 'low' || value === 'medium' || value === 'high') return value;
  return undefined;
}

function dedupeStrings(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function mapNetworkToSourceChain(network: SupportedWalletNetwork): 'XLM' | 'ARC' | 'AVAX' {
  if (network === 'arc-testnet' || network === 'arc-mainnet') return 'ARC';
  if (network === 'avalanche-fuji' || network === 'avalanche-mainnet') return 'AVAX';
  return 'XLM';
}

function isStellarWalletAdapter(adapter: WalletAdapter): adapter is StellarWalletAdapter {
  const candidate = adapter as Partial<StellarWalletAdapter>;
  return (
    typeof candidate.hydratePasskey === 'function' &&
    typeof candidate.deployAccount === 'function' &&
    typeof candidate.submitSignedSorobanStep === 'function' &&
    typeof candidate.getRegisteredPasskey === 'function'
  );
}

async function sha256Hex(raw: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function signFxHmacHeader(input: {
  readonly secret: string;
  readonly method: string;
  readonly path: string;
  readonly body: string;
  readonly timestampSeconds: number;
}): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(input.secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const canonical = `${MOTORA_FX_MAC_PURPOSE}:${input.timestampSeconds}:${input.method.toUpperCase()}:${input.path}:${input.body}`;
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(canonical));
  const mac = Array.from(new Uint8Array(sig))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
  return `t=${input.timestampSeconds},v1=${mac}`;
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function randomTokenHex(byteLen = 24): string {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function formatMinorUnitsDecimal(amountMinor: string, decimals: number): string {
  if (!/^\d+$/.test(amountMinor)) return '0';
  const raw = BigInt(amountMinor);
  const divisor = 10n ** BigInt(decimals);
  const whole = raw / divisor;
  const frac = (raw % divisor).toString().padStart(decimals, '0').replace(/0+$/, '');
  return frac.length > 0 ? `${whole.toString()}.${frac}` : whole.toString();
}

function extractSorobanAuthDigestChallenge(unsignedPayload: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(unsignedPayload);
    if (!isRecord(parsed)) return undefined;
    const scheme = parsed['scheme'];
    const authDigestHex = parsed['authDigestHex'];
    if (scheme !== 'preimage-v1' || typeof authDigestHex !== 'string') return undefined;
    if (!/^[0-9a-fA-F]{64}$/.test(authDigestHex)) return undefined;
    const digestBytes = new Uint8Array(32);
    for (let i = 0; i < 32; i += 1) {
      digestBytes[i] = Number.parseInt(authDigestHex.slice(i * 2, i * 2 + 2), 16);
    }
    return bytesToBase64Url(digestBytes);
  } catch {
    return undefined;
  }
}

function extractBundleStepsFromUnsignedPayload(unsignedPayload: string): PreparedSorobanStep[] {
  try {
    const parsed: unknown = JSON.parse(unsignedPayload);
    if (
      !isRecord(parsed) ||
      (parsed['scheme'] !== 'cctp-v2-stellar-bundle' &&
        parsed['scheme'] !== 'soroban-action-bundle')
    ) {
      return [];
    }
    const rawSteps = parsed['steps'];
    if (!Array.isArray(rawSteps)) return [];
    const result = z.array(PreparedSorobanStepSchema).safeParse(rawSteps);
    return result.success ? result.data : [];
  } catch {
    return [];
  }
}

export function parseStoredApprovalSession(
  record: WalletApprovalSessionRecord
): ParsedApprovalSession | null {
  const preparedRaw = record.prepared;
  const parsedPrepared = StageApprovalSessionSchema.shape.prepared.safeParse(preparedRaw);
  if (!parsedPrepared.success) return null;
  const prepared: PreparedTransaction = parsedPrepared.data;
  let simulation: TransactionSimulationResult | null = null;
  if (!authorizationOnly(record.sessionKind, prepared.intent)) {
    const checked = StageApprovalSessionSchema.shape.simulation.safeParse(record.simulation);
    if (!checked.success || !checked.data?.ok || checked.data.intentHash !== prepared.intentHash)
      return null;
    simulation = checked.data;
  }

  const parsedSteps = z.array(PreparedSorobanStepSchema).safeParse(record.steps);
  const steps: readonly PreparedSorobanStep[] = parsedSteps.success ? parsedSteps.data : [];

  const parsedMeta = ConversionMetadataSchema.safeParse(preparedRaw['conversionMetadata']);
  const conversionMetadata = parsedMeta.success ? parsedMeta.data : undefined;

  const actionMetadata = isRecord(preparedRaw['actionMetadata'])
    ? preparedRaw['actionMetadata']
    : undefined;

  const preparedWarnings = Array.isArray(preparedRaw['riskWarnings'])
    ? preparedRaw['riskWarnings'].filter((w): w is string => typeof w === 'string')
    : [];
  const simWarnings = Array.isArray(simulation?.warnings)
    ? simulation.warnings.filter((w): w is string => typeof w === 'string')
    : [];
  const riskWarnings = dedupeStrings([...preparedWarnings, ...simWarnings]);
  const storedLevel = parseRiskLevel(preparedRaw['riskLevel']);
  const riskLevel: RiskLevel = storedLevel ?? (riskWarnings.length > 0 ? 'medium' : 'low');

  return {
    record,
    prepared,
    simulation,
    steps,
    conversionMetadata,
    actionMetadata,
    riskWarnings,
    riskLevel,
  };
}

function validateStepsBoundToPreparedIntent(
  steps: readonly PreparedSorobanStep[],
  prepared: PreparedTransaction
): { readonly ok: true } | { readonly ok: false; readonly code?: string; readonly error: string } {
  for (const step of steps) {
    if (step.intentHash !== prepared.intentHash) {
      return {
        ok: false,
        code: 'STEP_INTENT_HASH_MISMATCH',
        error: 'Prepared Soroban step intentHash does not match prepared intent.',
      };
    }
    if (step.smartAccount !== prepared.intent.walletAddress) {
      return {
        ok: false,
        error: 'Prepared Soroban step smartAccount does not match intent walletAddress.',
      };
    }
  }
  const kind = prepared.intent.actionKind;
  const expected =
    kind === 'cross_chain_cctp_rebalance'
      ? ['usdc_approve', 'cctp_deposit_for_burn']
      : kind === 'yield_deposit' || kind === 'yield_withdraw'
        ? [kind]
        : kind === 'manage_signers'
          ? ['add_guardian_rule']
          : kind === 'update_spending_policy'
            ? ['add_spending_limit_rule']
            : [];
  if (expected.length !== steps.length || steps.some((step, i) => step.kind !== expected[i]))
    return {
      ok: false,
      code: 'ACTION_STEPS_MISMATCH',
      error: 'Signing steps must match the action.',
    };
  return { ok: true };
}

async function isNonceDurableConsumed(
  store: HarnessStore,
  customerId: string,
  nonce: string
): Promise<boolean> {
  return (
    (await store.hasConsumedWalletNonce(customerId, nonce)) ||
    (await store.getMcpLoopState(nonceStoreKey(customerId, nonce))) !== null
  );
}

async function normalizeInProcessResult(
  result: InProcessJsonResponse | Response
): Promise<InProcessJsonResponse> {
  if (result instanceof Response) {
    const data = (await result.json().catch(() => null)) as Record<string, unknown> | null;
    return { ok: result.ok, status: result.status, data };
  }
  return result;
}

export interface CreateWalletApprovalAppOptions {
  readonly merchant?: MerchantHooks;
  readonly sessionSecret?: (env?: WalletApprovalEnv) => string | undefined;
  readonly stellarAdapter?: WalletAdapter | StellarWalletAdapter;
  readonly evmAdapter?: WalletAdapter;
  readonly origin?: string;
  readonly rpId?: string;
  readonly policy?: WalletPolicyConfig;
  readonly now?: () => Date;
  readonly store?: HarnessStore;
  readonly resolveStore?: (env?: WalletApprovalEnv) => Promise<HarnessStore> | HarnessStore;
  readonly diditClient?: DiditKycClient;
  readonly enableTransactionMonitoring?: boolean;
  readonly onFxRequest?: InProcessServiceRequestHandler;
  readonly onRampRequest?: InProcessServiceRequestHandler;
  readonly onWalletOpened?: (
    wallet: CustomerWalletRecord,
    env?: WalletApprovalEnv
  ) => Promise<void>;
  /** Files what a confirmed transaction moved, like a push that reports it. */
  readonly onTransaction?: (
    transaction: Extract<StellarOutcome, { kind: 'included' }>['transaction'],
    env?: WalletApprovalEnv
  ) => Promise<unknown>;
  /** Where someone who approved a split hosts its table. */
  readonly tableOf?: (
    wallet: CustomerWalletRecord,
    env?: WalletApprovalEnv
  ) => Promise<HostContext | undefined>;
  readonly fxService?: ServiceFetcher;
  readonly rampService?: ServiceFetcher;
  readonly ravenProvider?: StellarRavenKnowledgeProvider | null;
  readonly whatsappConfig?: ChannelAdapterConfig;
  readonly sendWhatsAppReceiptImpl?: typeof sendWhatsAppTextReceipt;
  readonly fetchImpl?: typeof fetch;
  readonly skipSharedRoutes?: boolean;
}

export type MountApprovalRoutesOptions = CreateWalletApprovalAppOptions;

async function hydrateCustomerPasskey(input: {
  readonly wallet: CustomerWalletRecord | null;
  readonly stellarAdapter: WalletAdapter;
  readonly evmAdapter: WalletAdapter;
  readonly targetAddress?: string;
  readonly family: 'stellar' | 'evm';
  readonly network: CanonicalTransferIntent['network'];
  readonly fallbackRpId: string;
}): Promise<PasskeyPublicCredential | undefined> {
  const { wallet, stellarAdapter, targetAddress, family, fallbackRpId } = input;
  if (!wallet || !wallet.passkeyCredentialId || !wallet.passkeyPublicKeySpki) {
    return undefined;
  }
  const storedPasskey: PasskeyPublicCredential = {
    credentialId: wallet.passkeyCredentialId,
    publicKeySpkiBase64Url: wallet.passkeyPublicKeySpki,
    rpId: wallet.passkeyRpId || fallbackRpId,
    counter: wallet.passkeyCounter,
    createdAt: wallet.createdAt,
  };

  if (family === 'stellar' && isStellarWalletAdapter(stellarAdapter)) {
    const addressesToHydrate = new Set<string>();
    if (targetAddress) addressesToHydrate.add(targetAddress);
    if (wallet.stellarAddress) addressesToHydrate.add(wallet.stellarAddress);
    await Promise.all(
      [...addressesToHydrate].map((addr) => {
        const existing = stellarAdapter.getRegisteredPasskey(addr);
        const passkeyToHydrate: PasskeyPublicCredential = existing
          ? {
              ...storedPasskey,
              counter: Math.max(existing.counter, storedPasskey.counter),
            }
          : storedPasskey;
        return stellarAdapter.hydratePasskey(addr, passkeyToHydrate);
      })
    );
    return targetAddress
      ? (stellarAdapter.getRegisteredPasskey(targetAddress) ?? storedPasskey)
      : storedPasskey;
  }

  return storedPasskey;
}

export function mountApprovalRoutes<
  E extends { Bindings: WalletApprovalEnv; Variables?: object } = { Bindings: WalletApprovalEnv },
  S extends Schema = BlankSchema,
>(app: Hono<E, S>, options: MountApprovalRoutesOptions = {}) {
  const nowFn = options.now ?? (() => new Date());
  const sendWhatsAppReceiptImpl = async (
    input: Parameters<typeof sendWhatsAppTextReceipt>[0],
    channel: ReceiptChannel,
    template?: string
  ): ReturnType<typeof sendWhatsAppTextReceipt> => {
    try {
      const result = await sendActivityReceipt(channel, input, {
        text: options.sendWhatsAppReceiptImpl,
        template,
        at: nowFn(),
      });
      if (result.ok) return result;
      if (result.error === UNCONFIRMED_RECEIPT) return result;
      const transient = result.classification ?? classifyWhatsAppDeliveryError(result);
      return {
        ok: false,
        status: result.status,
        error:
          transient.kind === 'retryable' ? 'RECEIPT_DELIVERY_RETRYABLE' : 'RECEIPT_DELIVERY_FAILED',
      };
    } catch {
      return { ok: false, status: 503, error: 'RECEIPT_DELIVERY_UNAVAILABLE' };
    }
  };
  const defaultMemoryStore = createMemoryHarnessStore();
  const stellarAdapterCache = new Map<string, StellarWalletAdapter>();
  const evmAdapterCache = new Map<string, WalletAdapter>();
  const secretSlotMap = new Map<string, number>();
  let nextSecretSlot = 1;

  function hasArcSubmitter(env: WalletApprovalEnv | undefined) {
    if (options.evmAdapter) return true;
    const url = env?.ARC_SUBMITTER_URL?.trim();
    if (!url || !env?.ARC_SUBMITTER_TOKEN?.trim() || !URL.canParse(url)) return false;
    const endpoint = new URL(url);
    return endpoint.protocol === 'https:' && !endpoint.username && !endpoint.password;
  }

  function resolveEvmAdapter(env: WalletApprovalEnv | undefined): WalletAdapter {
    if (options.evmAdapter) return options.evmAdapter;
    const rpcUrl = env?.ARC_RPC_URL?.trim() ?? '';
    const url = env?.ARC_SUBMITTER_URL?.trim();
    const token = env?.ARC_SUBMITTER_TOKEN?.trim();
    const cacheKey = JSON.stringify([rpcUrl, url, getSecretSlot(token)]);
    const cached = evmAdapterCache.get(cacheKey);
    if (cached) return cached;
    const adapter = createEvmWalletAdapter({
      ...(url && token && hasArcSubmitter(env)
        ? {
            submitter: createArcSubmitter({ url, token, fetchImpl: options.fetchImpl, now: nowFn }),
          }
        : {}),
      ...(rpcUrl ? { rpcUrl } : {}),
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      now: nowFn,
    });
    evmAdapterCache.set(cacheKey, adapter);
    return adapter;
  }

  function hasFxTarget(env: WalletApprovalEnv | undefined): boolean {
    return Boolean(options.onFxRequest ?? options.fxService ?? env?.FX ?? env?.FX_BASE_URL?.trim());
  }

  function hasRampBinding(env: WalletApprovalEnv | undefined): boolean {
    return Boolean(
      options.onRampRequest ?? options.rampService ?? env?.RAMP ?? env?.RAMP_BASE_URL?.trim()
    );
  }

  function getSecretSlot(raw: string | undefined): number {
    const trimmed = raw?.trim();
    if (!trimmed) return 0;
    const existing = secretSlotMap.get(trimmed);
    if (existing !== undefined) return existing;
    const assigned = nextSecretSlot;
    nextSecretSlot += 1;
    secretSlotMap.set(trimmed, assigned);
    return assigned;
  }

  async function resolveStore(env: WalletApprovalEnv | undefined): Promise<HarnessStore> {
    if (options.resolveStore) return options.resolveStore(env);
    if (options.store) return options.store;
    if (env?.DB || env?.ENVIRONMENT === 'production') return workerStore(env?.DB);
    return defaultMemoryStore;
  }

  function resolveStellarAdapter(env: WalletApprovalEnv | undefined): WalletAdapter {
    if (options.stellarAdapter) return options.stellarAdapter;
    const network = selectedStellarNetwork(env);
    const relayerProxy = createStellarRelayerFromEnv(
      canRelay(env, network) ? (env ?? {}) : {},
      options.fetchImpl ? { fetchImpl: options.fetchImpl } : undefined
    );
    const rpcUrl = env?.STELLAR_SOROBAN_RPC_URL?.trim() ?? '';
    const cacheKey = JSON.stringify({
      network,
      rpcUrl,
      ozBaseUrl: env?.OZ_CHANNELS_BASE_URL?.trim() ?? '',
      ozPluginId: env?.OZ_CHANNELS_PLUGIN_ID?.trim() ?? '',
      ozKeySlot: getSecretSlot(env?.OZ_CHANNELS_API_KEY?.trim() || env?.CHANNELS_API_KEY?.trim()),
      sponsorSlot: getSecretSlot(env?.STELLAR_SPONSOR_SECRET),
    });
    const cached = stellarAdapterCache.get(cacheKey);
    if (cached) return cached;

    const deployerSecret = env?.STELLAR_SPONSOR_SECRET?.trim();
    const adapter = createStellarWalletAdapter({
      ...(relayerProxy ? { relayerProxy } : {}),
      ...(deployerSecret ? { deployerSecret } : {}),
      ...stellarRpcOptions(network, rpcUrl),
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      now: nowFn,
    });
    stellarAdapterCache.set(cacheKey, adapter);
    return adapter;
  }

  function isTransactionMonitoringEnabled(env: WalletApprovalEnv | undefined): boolean {
    if (options.enableTransactionMonitoring !== undefined) {
      return options.enableTransactionMonitoring;
    }
    if (options.diditClient !== undefined) {
      return true;
    }
    if (env?.DIDIT_TX_MONITORING?.trim().toLowerCase() === 'true') {
      return true;
    }
    const apiKey = env?.DIDIT_API_KEY?.trim();
    return Boolean(apiKey);
  }

  function resolveDiditClient(env: WalletApprovalEnv | undefined): DiditKycClient {
    if (options.diditClient) return options.diditClient;
    return createDiditKycClient({
      apiKey: env?.DIDIT_API_KEY,
      workflowId: env?.DIDIT_WORKFLOW_ID,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    });
  }

  function resolveOrigin(env?: WalletApprovalEnv): string {
    return approvalOrigin(env, options.origin);
  }
  function resolveRpId(env?: WalletApprovalEnv): string {
    return relyingPartyId(resolveOrigin(env), options.rpId ?? env?.APPROVAL_RP_ID);
  }

  function resolveWhatsAppConfig(env?: WalletApprovalEnv): ChannelAdapterConfig | undefined {
    const whatsappAccessToken = (
      options.whatsappConfig?.whatsappAccessToken ?? env?.WHATSAPP_ACCESS_TOKEN
    )?.trim();
    const whatsappPhoneNumberId = (
      options.whatsappConfig?.whatsappPhoneNumberId ?? env?.WHATSAPP_PHONE_NUMBER_ID
    )?.trim();
    if (!whatsappAccessToken || !whatsappPhoneNumberId) {
      return undefined;
    }
    return {
      ...options.whatsappConfig,
      whatsappAccessToken,
      whatsappPhoneNumberId,
    };
  }

  async function callFxServiceJson(input: {
    readonly env?: WalletApprovalEnv;
    readonly path: string;
    readonly body: Record<string, unknown>;
  }): Promise<InProcessJsonResponse> {
    if (options.onFxRequest) {
      return normalizeInProcessResult(
        await options.onFxRequest({
          method: 'POST',
          path: input.path,
          body: input.body,
          env: input.env,
        })
      );
    }
    const fxFetcher = options.fxService ?? input.env?.FX;
    const fxBaseUrl = input.env?.FX_BASE_URL?.trim().replace(/\/+$/, '');
    const rawBody = JSON.stringify(input.body);
    const headers: Record<string, string> = {
      'content-type': 'application/json',
    };
    const hmacSecret = input.env?.STABLEFX_HMAC_SECRET?.trim();
    if (hmacSecret) {
      headers[MOTORA_FX_SIGNATURE_HEADER] = await signFxHmacHeader({
        secret: hmacSecret,
        method: 'POST',
        path: input.path,
        body: rawBody,
        timestampSeconds: Math.floor(nowFn().getTime() / 1000),
      });
    }
    const url = fxFetcher ? `http://fx.internal${input.path}` : `${fxBaseUrl}${input.path}`;
    const request = new Request(url, {
      method: 'POST',
      headers,
      body: rawBody,
    });
    const fetchImpl =
      options.fetchImpl ?? (((reqInput, init) => globalThis.fetch(reqInput, init)) as typeof fetch);
    const response = fxFetcher ? await fxFetcher.fetch(request) : await fetchImpl(request);
    const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    return { ok: response.ok, status: response.status, data };
  }

  async function checkLimits(input: {
    env?: WalletApprovalEnv;
    store: HarnessStore;
    wallet: CustomerWalletRecord | null;
    now: Date;
    sessionKind: ApprovalSessionKind;
    intent: CanonicalTransferIntent;
    metadata?: Record<string, unknown>;
  }) {
    const { env, store, wallet, now, intent } = input;
    const basePolicy = options.policy ?? walletPolicy(env);
    const customerId = intent.customerId;
    const network = selectedStellarNetwork(env);
    const price = liveFxRates(
      network,
      async (body) => {
        const result = await callFxServiceJson({ env, path: '/v1/fx/quote', body });
        return result.ok ? Response.json(result.data) : new Response(null, { status: 503 });
      },
      nowFn,
      env?.STABLEFX_CHAIN_ID
    );
    const [effective, nonceUsed, charge] = await Promise.all([
      resolveEffectiveWalletPolicy({ store, customerId, wallet, now, basePolicy }),
      isNonceDurableConsumed(store, customerId, intent.nonce),
      walletCharge(input, price),
    ]);
    if (
      charge === null ||
      (charge > 0 && (!effective.hasCompleteSpend || !basePolicy.maxDailyVolumeCents))
    )
      return {
        ok: false,
        code: 'LIMIT_PRICING_UNAVAILABLE',
        message: 'Unable to verify the spending limit.',
        status: 503,
      } as const;
    if (
      intent.actionKind === 'update_spending_policy' &&
      (intent.displayAmountCents > basePolicy.maxDailyVolumeCents ||
        (readPositiveInt(input.metadata?.['singleTxLimitCents']) ?? Infinity) >
          basePolicy.maxSingleTransferCents)
    )
      return {
        ok: false,
        code: 'LIMIT_ABOVE_CEILING',
        message: 'Choose a limit within the maximum.',
        status: 403,
      } as const;
    const result = evaluateWalletPolicy({
      intent,
      policyAmountCents: charge,
      authMethod: 'passkey_webauthn',
      policy: effective,
      seenNonces: nonceUsed ? new Set([intent.nonce]) : undefined,
      now,
    });
    if (!result.allowed)
      return { ok: false, code: result.code, message: result.reason, status: 403 } as const;
    return {
      ok: true,
      authorization: {
        sinceIso: effective.sinceIso,
        dailyLimitCents: effective.maxDailyVolumeCents - basePolicy.dailySpentCents,
        ...(charge > 0 && intent.displayCurrency !== 'USD' ? { fxUsdCents: charge } : {}),
      },
    } as const;
  }

  async function recheckSwap(terms: ConversionMetadata, env?: WalletApprovalEnv) {
    if (!bridgeEnabled(env) || fxChain(env) !== terms.chainId) return false;
    const fresh = await callFxServiceJson({
      env,
      path: '/v1/fx/quote',
      body: {
        chainId: terms.chainId,
        provider: terms.providerId,
        fromAsset: terms.fromAsset,
        toAsset: terms.toAsset,
        fromAmount: terms.fromAmount,
        fromAddress: terms.arcWalletAddress,
        maxSlippageBps: terms.maxSlippageBps,
        walletMode: 'customer_owned',
      },
    }).catch(() => null);
    return Boolean(fresh?.ok && protectedQuote(terms, fresh.data?.['quote'], nowFn()));
  }

  async function callRampServiceJson(input: {
    readonly env?: WalletApprovalEnv;
    readonly path: string;
    readonly body: Record<string, unknown>;
  }): Promise<InProcessJsonResponse> {
    if (options.onRampRequest) {
      return normalizeInProcessResult(
        await options.onRampRequest({
          method: 'POST',
          path: input.path,
          body: input.body,
          env: input.env,
        })
      );
    }
    const rampFetcher = options.rampService ?? input.env?.RAMP;
    const rampBaseUrl = input.env?.RAMP_BASE_URL?.trim().replace(/\/+$/, '');
    const url = rampFetcher ? `http://ramp.internal${input.path}` : `${rampBaseUrl}${input.path}`;
    const request = new Request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input.body),
    });
    const fetchImpl =
      options.fetchImpl ?? (((reqInput, init) => globalThis.fetch(reqInput, init)) as typeof fetch);
    const response = rampFetcher ? await rampFetcher.fetch(request) : await fetchImpl(request);
    const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    return { ok: response.ok, status: response.status, data };
  }

  if (!options.skipSharedRoutes) {
    app.use('*', async (c, next) => {
      await next();
      applyApprovalSecurityHeaders(c);
    });

    app.get('/health', (c) => c.json(getApprovalHealthPayload()));
  }

  for (const slug of PUBLIC_LEGAL_PAGES) {
    app.get(`/${slug}`, (c) => {
      const queryLang = c.req.query('lang');
      const bundle = resolveActiveLocale({ queryLang, fallback: 'en' });
      applyApprovalSecurityHeaders(c, true);
      return c.html(renderLegalPageHtml(slug, bundle, queryLang), 200);
    });
  }

  app.post('/v1/onboarding/sessions', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = CreateOnboardingSessionSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }

    const workspaceId = parsed.data.workspaceId ?? c.req.header('x-workspace-id');
    if (!workspaceId) return c.json({ ok: false, code: 'WORKSPACE_REQUIRED' }, 400);
    const origin = resolveOrigin(c.env);
    resolveRpId(c.env);
    const normalizedLocale = normalizeSupportedLocale(parsed.data.locale) ?? null;
    const bundle = resolveActiveLocale({ sessionLocale: normalizedLocale, fallback: 'es' });
    const displayName = parsed.data.displayName ?? bundle.messages.whatsapp.defaultCustomerName;
    try {
      assertFiatCustomerCopy(displayName);
    } catch (err) {
      return c.json(
        { ok: false, error: err instanceof Error ? err.message : 'Invalid customer-facing copy.' },
        400
      );
    }

    const store = await resolveStore(c.env);
    const sessionId = `onb_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const token = randomTokenHex(24);
    const tokenHash = await sha256Hex(token);
    const challengeBase64Url = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
    const nowIso = nowFn().toISOString();
    const expiresAt = new Date(nowFn().getTime() + parsed.data.ttlSeconds * 1000).toISOString();

    await store.saveWalletApprovalSession({
      intentId: sessionId,
      approvalId: null,
      workspaceId,
      customerId: parsed.data.customerId,
      sessionKind: 'onboarding',
      tokenHash,
      channelThreadId: parsed.data.whatsappUserId ?? null,
      recipientDisplayName: displayName,
      bankDisplayName: 'Pasillo',
      destinationCity: '',
      prepared: {
        kind: 'onboarding',
        customerId: parsed.data.customerId,
        workspaceId,
        whatsappUserId: parsed.data.whatsappUserId ?? null,
        displayName: parsed.data.displayName ?? null,
        locale: normalizedLocale,
        challengeBase64Url,
      },
      simulation: { kind: 'registration' },
      steps: [],
      executionResult: null,
      locale: normalizedLocale,
      expiresAt,
      consumedAt: null,
      createdAt: nowIso,
    });

    return c.json(
      {
        ok: true,
        sessionId,
        token,
        onboardingUrl: `${origin}/onboard/${sessionId}?token=${encodeURIComponent(token)}`,
        expiresAt,
      },
      201
    );
  });

  app.get('/onboard/:sessionId', async (c) => {
    applyApprovalSecurityHeaders(c);
    const sessionId = c.req.param('sessionId');
    const token = c.req.query('token')?.trim() ?? '';
    const queryLang = c.req.query('lang');
    const acceptLanguageHeader = c.req.header('accept-language');
    const store = await resolveStore(c.env);
    const session = await store.getWalletApprovalSession(sessionId);
    const wallet = session ? await store.getCustomerWallet(session.customerId) : null;
    const bundle = resolveActiveLocale({
      queryLang,
      sessionLocale: session?.locale,
      walletLocale: wallet?.locale,
      acceptLanguageHeader,
      fallback: 'es',
    });
    const msgs = bundle.messages.approval;

    if (!session || session.sessionKind !== 'onboarding') {
      return c.html(
        renderErrorPageHtml({
          bundle,
          title: msgs.errorNotFoundTitle,
          body: msgs.errorNotFoundBody,
        }),
        404
      );
    }
    const providedHash = await sha256Hex(token);
    if (!constantTimeEqual(providedHash, session.tokenHash)) {
      return c.html(
        renderErrorPageHtml({ bundle, title: msgs.errorInvalidTitle, body: msgs.errorInvalidBody }),
        401
      );
    }
    if (session.consumedAt || session.expiresAt <= nowFn().toISOString()) {
      return c.html(renderClosedLinkHtml(bundle, Boolean(session.consumedAt)), 409);
    }

    const challengeBase64Url =
      typeof session.prepared['challengeBase64Url'] === 'string' &&
      session.prepared['challengeBase64Url'].length > 0
        ? session.prepared['challengeBase64Url']
        : null;
    if (!challengeBase64Url) return c.json({ ok: false, code: 'INVALID_CHALLENGE' }, 409);

    await issueCeremonyAccess(c, session, continuationSecret(c.env), nowFn());
    return c.html(
      renderOnboardingPageHtml({
        sessionId: session.intentId,
        customerId: session.customerId,
        displayName: session.recipientDisplayName || bundle.messages.whatsapp.defaultCustomerName,
        challengeBase64Url,
        rpId: resolveRpId(c.env),
        bundle,
      }),
      200
    );
  });

  app.post('/v1/onboarding/:sessionId/complete', async (c) => {
    const sessionId = c.req.param('sessionId');
    const raw = await c.req.json().catch(() => null);
    const parsed = CompleteOnboardingSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }

    const store = await resolveStore(c.env);
    const session = await store.getWalletApprovalSession(sessionId);
    if (!session || session.sessionKind !== 'onboarding') {
      return c.json({ ok: false, error: 'Onboarding session not found' }, 404);
    }
    const providedHash = await sha256Hex(parsed.data.token);
    if (!constantTimeEqual(providedHash, session.tokenHash)) {
      return c.json({ ok: false, error: 'Invalid onboarding token' }, 401);
    }
    const nowIso = nowFn().toISOString();
    if (session.consumedAt || session.expiresAt <= nowIso) {
      return c.json(
        {
          ok: false,
          code: 'ALREADY_CONSUMED',
          error: 'Onboarding session expired or already consumed',
        },
        409
      );
    }

    const origin = c.req.header('Origin');
    if (origin && origin !== resolveOrigin(c.env))
      return c.json({ ok: false, code: 'ORIGIN_DENIED' }, 403);
    const passkey = await readRegisteredPasskey(
      parsed.data.registration,
      session.prepared['challengeBase64Url'],
      resolveOrigin(c.env),
      resolveRpId(c.env),
      nowIso
    );
    if (!passkey) return c.json({ ok: false, code: 'INVALID_REGISTRATION' }, 401);
    if (await store.getCustomerWallet(session.customerId))
      return c.json({ ok: false, code: 'WALLET_EXISTS' }, 409);
    await watchPayment(c.env, { kind: 'approval', id: sessionId });
    const consumed = await store.consumeWalletApprovalSession({
      intentId: sessionId,
      tokenHash: providedHash,
      nowIso,
      executionResult: { status: 'deploying', startedAt: nowIso },
    });
    if (!consumed) {
      return c.json(
        {
          ok: false,
          code: 'ALREADY_CONSUMED',
          error: 'Onboarding session expired or already consumed',
        },
        409
      );
    }

    const stellarAdapter = resolveStellarAdapter(c.env);
    const evmAdapter = resolveEvmAdapter(c.env);
    const stellarNetwork = selectedStellarNetwork(c.env);
    const arcNetwork = stellarNetwork === 'stellar-mainnet' ? 'arc-mainnet' : 'arc-testnet';
    let stellarAccount;
    let arcAccount;
    let deployment: DeployStellarAccountResult;
    let profile: UpsertCustomerWalletInput;
    let broadcasting = consumed;
    try {
      stellarAccount = await stellarAdapter.createAccount({
        customerId: session.customerId,
        network: stellarNetwork,
        passkey,
      });
      arcAccount = await evmAdapter.createAccount({
        customerId: session.customerId,
        network: arcNetwork,
        passkey,
      });
      if (
        stellarAccount.network !== stellarNetwork ||
        arcAccount.network !== arcNetwork ||
        (arcAccount.address && !isVerifiedArcAccount(arcAccount))
      )
        throw new Error('ACCOUNT_MISMATCH');
      profile = {
        customerId: session.customerId,
        workspaceId: session.workspaceId,
        whatsappUserId:
          session.channelThreadId ?? readNonEmptyString(session.prepared['whatsappUserId']) ?? null,
        displayName: readNonEmptyString(session.prepared['displayName']) ?? null,
        stellarNetwork,
        stellarAddress: stellarAccount.address,
        stellarDeployed: false,
        arcNetwork,
        arcAddress: arcAccount.address,
        arcDeployed: arcAccount.deployed,
        passkeyCredentialId: passkey.credentialId,
        passkeyPublicKeySpki: passkey.publicKeySpkiBase64Url,
        passkeyRpId: passkey.rpId,
        passkeyCounter: passkey.counter,
        holdings: [],
        locale:
          session.locale ??
          normalizeSupportedLocale(readNonEmptyString(session.prepared['locale'])) ??
          null,
      };

      const beforeBroadcast: BeforeStellarBroadcast = async (
        invocationHash,
        expectedHash,
        limit
      ) => {
        const saved = await store.updateWalletApprovalSessionExecution(
          sessionId,
          {
            status: 'broadcast_uncertain',
            invocationHash,
            expectedHash,
            startedAt: nowIso,
            broadcast: { ...limit, startedAt: nowFn().toISOString() },
            network: stellarNetwork,
            profile,
          },
          consumed.executionResult
        );
        if (!saved) throw new Error('DEPLOYMENT_ALREADY_CLAIMED');
        broadcasting = saved;
      };
      deployment = isStellarWalletAdapter(stellarAdapter)
        ? await stellarAdapter.deployAccount({ account: stellarAccount, passkey, beforeBroadcast })
        : { deployed: stellarAccount.deployed };
      if (deployment.status === 'failed' && broadcasting !== consumed) {
        const rejected = await store.updateWalletApprovalSessionExecution(
          sessionId,
          { status: 'deploy_failed', txHash: deployment.txHash, network: stellarNetwork },
          broadcasting.executionResult
        );
        if (!rejected) return c.json({ ok: true, status: 'deploying' }, 202);
        return c.json({ ok: false, code: 'DEPLOYMENT_FAILED' }, 422);
      }
      if (
        deployment.status === 'failed' ||
        (!deployment.deployed && (!deployment.txHash || deployment.status !== 'submitted'))
      )
        throw new Error('DEPLOYMENT_UNAVAILABLE');
    } catch (error) {
      c.error = error as Error;
      const queued =
        broadcasting !== consumed && (await recordQueuedRelay(store, broadcasting, error));
      if (queued) {
        if (queued.receipt) await onTransactionFinality(queued.receipt, c.env);
        return c.json({ ok: true, status: 'deploying' }, 202);
      }
      if (broadcasting !== consumed && !(error instanceof StellarRelayRefused))
        return c.json({ ok: false, code: 'UNVERIFIED_SUBMISSION' }, 503);
      await store.saveWalletApprovalSession({
        ...session,
        consumedAt: null,
        executionResult: { status: 'deploy_failed', failedAt: nowFn().toISOString() },
      });
      return c.json({ ok: false, code: 'DEPLOYMENT_UNAVAILABLE' }, 503);
    }
    const deploying = await store.updateWalletApprovalSessionExecution(
      sessionId,
      {
        status: 'deploying',
        profile,
        deployment,
        network: stellarNetwork,
        txHash: deployment.txHash,
        startedAt: nowIso,
        broadcast: broadcasting.executionResult?.['broadcast'],
      },
      broadcasting.executionResult
    );
    if (!deploying) return c.json({ ok: true, status: 'deploying' }, 202);
    const early = deployment.txHash
      ? await store.getChainReceipt(stellarNetwork, deployment.txHash)
      : null;
    if (!deployment.deployed || deployment.status === 'submitted') {
      if (!early || (await store.isWalletCashflowRemoved(early)))
        return c.json({ ok: true, status: 'deploying' }, 202);
      if (early.status === 'failed') {
        await store.updateWalletApprovalSessionExecution(
          sessionId,
          { status: 'deploy_failed', network: stellarNetwork, txHash: deployment.txHash },
          deploying.executionResult
        );
        return c.json({ ok: false, code: 'DEPLOYMENT_FAILED' }, 422);
      }
    }
    return completeRegistration(
      store,
      deploying,
      c.env,
      early ?? { blockOrLedger: deployment.ledger }
    );
  });

  async function completeRegistration(
    store: HarnessStore,
    session: WalletApprovalSessionRecord,
    env?: WalletApprovalEnv,
    receipt?: Pick<WalletTransferRemoval, 'blockOrLedger' | 'blockHash'>
  ) {
    const sessionId = session.intentId;
    const nowIso = nowFn().toISOString();
    const state = session.executionResult;
    if (
      !state ||
      !['deploying', 'broadcast_uncertain'].includes(String(state['status'])) ||
      !isRecord(state['profile'])
    )
      return Response.json({ ok: false, code: 'INVALID_DEPLOYMENT' }, { status: 409 });
    const profile = state['profile'] as unknown as UpsertCustomerWalletInput;
    const network = state['network'];
    const location: WalletTransferRemoval | undefined =
      typeof state['txHash'] === 'string' &&
      (network === 'stellar-testnet' || network === 'stellar-mainnet')
        ? {
            network,
            txHash: state['txHash'],
            blockOrLedger: receipt?.blockOrLedger,
            blockHash: receipt?.blockHash,
          }
        : undefined;
    if (location && (await store.isWalletCashflowRemoved(location)))
      return Response.json({ ok: true, status: 'deploying' }, { status: 202 });
    const sent = state['deployment'] as Record<string, unknown> | undefined;
    const deployment = { ...sent, status: 'confirmed', deployed: true };
    const { whatsappUserId, displayName } = profile;
    if (
      profile.customerId !== session.customerId ||
      profile.workspaceId !== session.workspaceId ||
      profile.stellarNetwork !== state['network']
    )
      throw new Error('INVALID_DEPLOYMENT');
    let wallet: CustomerWalletRecord;
    try {
      wallet = await store.upsertCustomerWallet(
        { ...profile, stellarDeployed: true },
        'insertOnly'
      );
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'WALLET_EXISTS') throw error;
      const linked = await store.getCustomerWallet(session.customerId);
      if (
        !linked?.stellarDeployed ||
        linked.workspaceId !== profile.workspaceId ||
        linked.whatsappUserId !== profile.whatsappUserId ||
        linked.stellarNetwork !== profile.stellarNetwork ||
        linked.stellarAddress !== profile.stellarAddress ||
        linked.arcNetwork !== profile.arcNetwork ||
        linked.arcAddress !== profile.arcAddress ||
        linked.passkeyCredentialId !== profile.passkeyCredentialId ||
        linked.passkeyPublicKeySpki !== profile.passkeyPublicKeySpki ||
        linked.passkeyRpId !== profile.passkeyRpId
      ) {
        await store.updateWalletApprovalSessionExecution(
          sessionId,
          {
            status: 'registration_conflict',
            network: state['network'],
            txHash: state['txHash'],
          },
          state
        );
        return Response.json({ ok: false, code: 'WALLET_EXISTS' }, { status: 409 });
      }
      wallet = linked;
    }
    await connectWalletOwner(store, wallet, session.createdAt);
    await options
      .onWalletOpened?.(wallet, env)
      .catch(() => console.error('WALLET_INVITATION_UNRECORDED'));
    const completed = await store.updateWalletApprovalSessionExecution(
      sessionId,
      {
        status: 'completed',
        network: wallet.stellarNetwork,
        txHash: state['txHash'],
        blockHash: location?.blockHash,
        blockOrLedger: location?.blockOrLedger,
        credentialId: wallet.passkeyCredentialId,
        stellarAddress: wallet.stellarAddress,
        completedAt: nowIso,
      },
      state
    );
    if (!completed) return Response.json({ ok: false, code: 'ALREADY_CONSUMED' }, { status: 409 });
    if (location && (await store.isWalletCashflowRemoved(location))) {
      await projectDeployment(store, completed, location, 'removed', nowFn());
      return Response.json({ ok: false, status: 'reversed', code: 'CHAIN_REORG' }, { status: 409 });
    }
    await store.recordAuditEvent({
      workspaceId: session.workspaceId,
      actorUserId: session.customerId,
      category: 'wallet_onboarding',
      action: 'onboarding.completed',
      targetType: 'customer_wallet',
      targetId: session.customerId,
      metadata: {
        sessionId,
        stellarNetwork: wallet.stellarNetwork,
        arcNetwork: wallet.arcNetwork,
        stellarDeployed: wallet.stellarDeployed,
        locale: wallet.locale,
      },
    });

    let whatsappReceipt: { ok: boolean } | undefined;
    const waConfig = resolveWhatsAppConfig(env);
    if (whatsappUserId && waConfig) {
      const welcomeBundle = resolveActiveLocale({
        sessionLocale: session.locale,
        walletLocale: wallet.locale,
        fallback: 'es',
      });
      const baseWelcome = welcomeBundle.messages.approval.welcomeWhatsApp;
      const welcomeBody = formatWhatsAppMarkdown(
        displayName ? `${waBold(displayName)} · ${baseWelcome}` : baseWelcome
      );
      assertFiatCustomerCopy(welcomeBody);
      whatsappReceipt = (
        await sendApprovalNotice(store, env, completed, whatsappUserId, welcomeBody, waConfig)
      )?.receipt;
    }

    return Response.json({
      ok: true,
      status: 'completed',
      wallet,
      deployment,
      ...(whatsappReceipt ? { whatsappReceipt: { ok: whatsappReceipt.ok } } : {}),
    });
  }

  app.post('/v1/accounts/register', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = RegisterAccountSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }
    if (parsed.data.recoveryGuardianIds.length) return c.json(recoveryUnavailable, 503);
    const { network, family } = parsed.data;
    if (
      !activeNetwork(c.env, network) ||
      !network.startsWith(family === 'stellar' ? 'stellar-' : 'arc-')
    )
      return c.json({ ok: false, code: 'NETWORK_MISMATCH' }, 409);
    if (family === 'evm' && !hasArcSubmitter(c.env))
      return c.json({ ok: false, code: 'EVM_SUBMITTER_NOT_CONFIGURED' }, 503);
    const stellar = network.endsWith('-mainnet') ? 'stellar-mainnet' : 'stellar-testnet';
    const store = await resolveStore(c.env);
    const existing = await store.getCustomerWallet(parsed.data.customerId);
    if (existing && !walletOnNetwork(existing, stellar))
      return c.json({ ok: false, code: 'NETWORK_MISMATCH' }, 409);
    const workspaceId =
      parsed.data.workspaceId ?? existing?.workspaceId ?? c.req.header('x-workspace-id');
    if (!workspaceId) return c.json({ ok: false, code: 'WORKSPACE_REQUIRED' }, 400);
    if (
      existing &&
      (existing.workspaceId !== workspaceId ||
        existing.passkeyCredentialId !== parsed.data.passkey.credentialId ||
        parsed.data.passkey.counter > existing.passkeyCounter ||
        existing.passkeyPublicKeySpki !== parsed.data.passkey.publicKeySpkiBase64Url ||
        existing.passkeyRpId !== parsed.data.passkey.rpId ||
        (parsed.data.whatsappUserId && existing.whatsappUserId !== parsed.data.whatsappUserId))
    )
      return c.json({ ok: false, code: 'REGISTRATION_CONFLICT' }, 409);
    const stellarAdapter = resolveStellarAdapter(c.env);
    const evmAdapter = resolveEvmAdapter(c.env);
    const adapter = parsed.data.family === 'evm' ? evmAdapter : stellarAdapter;
    const passkey: PasskeyPublicCredential = {
      ...parsed.data.passkey,
      counter: existing?.passkeyCounter ?? parsed.data.passkey.counter,
      createdAt: parsed.data.passkey.createdAt ?? nowFn().toISOString(),
    };
    const account = await adapter
      .createAccount({
        customerId: parsed.data.customerId,
        network: parsed.data.network,
        passkey,
      })
      .catch((error: unknown) => {
        if (family === 'evm') return null;
        throw error;
      });

    if (!account) return c.json({ ok: false, code: 'ACCOUNT_NOT_VERIFIED' }, 503);
    if (account.network !== network || account.family !== family)
      return c.json({ ok: false, code: 'NETWORK_MISMATCH' }, 409);
    if (family === 'evm') {
      if (
        !isVerifiedArcAccount(account) ||
        account.primaryPasskeyId !== passkey.credentialId ||
        account.customerId !== parsed.data.customerId
      )
        return c.json({ ok: false, code: 'ACCOUNT_NOT_VERIFIED' }, 503);
      if (existing?.arcAddress && !sameAddress(existing.arcAddress, account.address))
        return c.json({ ok: false, code: 'REGISTRATION_CONFLICT' }, 409);
    }
    if (
      family === 'stellar' &&
      existing?.stellarAddress &&
      existing.stellarAddress !== account.address
    )
      return c.json({ ok: false, code: 'REGISTRATION_CONFLICT' }, 409);
    const resolvedLocale = normalizeSupportedLocale(parsed.data.locale) ?? existing?.locale ?? null;
    const registration: UpsertCustomerWalletInput = {
      customerId: parsed.data.customerId,
      workspaceId,
      whatsappUserId: parsed.data.whatsappUserId ?? existing?.whatsappUserId ?? null,
      displayName: parsed.data.displayName ?? existing?.displayName ?? null,
      stellarNetwork: parsed.data.family === 'stellar' ? account.network : stellar,
      stellarAddress:
        parsed.data.family === 'stellar' ? account.address : (existing?.stellarAddress ?? ''),
      stellarDeployed: !!existing?.stellarDeployed || (family === 'stellar' && account.deployed),
      arcNetwork:
        parsed.data.family === 'evm'
          ? account.network
          : stellar === 'stellar-mainnet'
            ? 'arc-mainnet'
            : 'arc-testnet',
      arcAddress: parsed.data.family === 'evm' ? account.address : (existing?.arcAddress ?? ''),
      arcDeployed: !!existing?.arcDeployed || (family === 'evm' && account.deployed),
      passkeyCredentialId: passkey.credentialId,
      passkeyPublicKeySpki: passkey.publicKeySpkiBase64Url,
      passkeyRpId: passkey.rpId,
      passkeyCounter: passkey.counter,
      holdings: existing?.holdings ?? [],
      locale: resolvedLocale,
    };
    try {
      await store.upsertCustomerWallet(
        registration,
        existing ? { registration: existing } : 'insertOnly'
      );
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'WALLET_EXISTS') throw error;
      return c.json({ ok: false, code: 'REGISTRATION_CONFLICT' }, 409);
    }

    return c.json({ ok: true, account }, 201);
  });

  app.post('/v1/approvals/intents', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = StageApprovalSessionSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }

    try {
      assertFiatCustomerCopy(
        `${parsed.data.recipientDisplayName} ${parsed.data.bankDisplayName} ${parsed.data.destinationCity ?? ''}`
      );
    } catch (err) {
      return c.json(
        { ok: false, error: err instanceof Error ? err.message : 'Invalid customer-facing copy.' },
        400
      );
    }

    const { prepared, simulation: provided } = parsed.data;
    if (provided && (!provided.ok || provided.intentHash !== prepared.intentHash)) {
      return c.json(
        { ok: false, error: 'Refusing to stage approval without a matching passing simulation.' },
        400
      );
    }

    const integrityOk = await verifyIntentIntegrity(prepared.intent, prepared.intentHash);
    if (!integrityOk) {
      return c.json({ ok: false, error: 'Intent hash does not match canonical payload.' }, 400);
    }

    const resolvedSteps =
      parsed.data.steps && parsed.data.steps.length > 0
        ? parsed.data.steps
        : extractBundleStepsFromUnsignedPayload(prepared.unsignedPayload);

    const stepsValidation = validateStepsBoundToPreparedIntent(resolvedSteps, prepared);
    if (!stepsValidation.ok) {
      return c.json(
        {
          ok: false,
          ...(stepsValidation.code ? { code: stepsValidation.code } : {}),
          error: stepsValidation.error,
        },
        400
      );
    }

    if (
      parsed.data.sessionKind === 'guardian_update' ||
      prepared.intent.actionKind === 'manage_signers' ||
      prepared.intent.actionKind === 'initiate_recovery'
    )
      return c.json(recoveryUnavailable, 503);
    const store = await resolveStore(c.env);
    const now = nowFn();
    const customerWallet = await store.getCustomerWallet(parsed.data.customerId);
    if (!activeNetwork(c.env, prepared.intent.network))
      return c.json({ ok: false, code: 'NETWORK_MISMATCH' }, 409);
    const problem = intentProblem(
      parsed.data.sessionKind,
      prepared.intent,
      parsed.data.customerId,
      parsed.data.actionMetadata?.['mode']
    );
    if (problem)
      return c.json(
        { ok: false, code: problem },
        problem === 'PAYOUT_PROVIDER_REQUIRED' ? 503 : 400
      );
    if (prepared.intent.family === 'evm') {
      if (
        !customerWallet?.arcAddress ||
        customerWallet.arcNetwork !== prepared.intent.network ||
        !sameAddress(customerWallet.arcAddress, prepared.intent.walletAddress)
      )
        return c.json({ ok: false, code: 'WALLET_MISMATCH' }, 403);
      if (!hasArcSubmitter(c.env))
        return c.json({ ok: false, code: 'EVM_SUBMITTER_NOT_CONFIGURED' }, 503);
    }
    if (
      prepared.intent.actionKind === 'update_spending_policy' &&
      !(await matchesAccountRule(
        customerWallet,
        prepared,
        resolvedSteps,
        parsed.data.actionMetadata
      ).catch(() => false))
    )
      return c.json({ ok: false, code: 'RULE_MISMATCH' }, 409);
    if (
      (parsed.data.sessionKind === 'yield_deposit' ||
        parsed.data.sessionKind === 'yield_withdraw') &&
      !(await matchesSavingsApproval(
        customerWallet,
        prepared,
        resolvedSteps,
        savingsSettings(c.env, options.fetchImpl)
      ).catch(() => false))
    )
      return c.json({ ok: false, code: 'SAVINGS_MISMATCH' }, 409);
    const workspaceId =
      parsed.data.workspaceId ?? customerWallet?.workspaceId ?? c.req.header('x-workspace-id');
    if (!workspaceId) return c.json({ ok: false, code: 'WORKSPACE_REQUIRED' }, 400);
    if (customerWallet && customerWallet.workspaceId !== workspaceId)
      return c.json({ ok: false, code: 'WORKSPACE_MISMATCH' }, 403);
    const origin = resolveOrigin(c.env);
    resolveRpId(c.env);
    const touchesSwap =
      resolvedSteps.some(
        (step) => step.kind === 'usdc_approve' || step.kind === 'cctp_deposit_for_burn'
      ) ||
      prepared.intent.actionKind === 'cross_chain_cctp_rebalance' ||
      parsed.data.sessionKind === 'cctp_convert';
    if (
      touchesSwap &&
      (parsed.data.sessionKind !== 'cctp_convert' ||
        !parsed.data.conversionMetadata ||
        !(await matchesSwapApproval(
          customerWallet,
          prepared,
          resolvedSteps,
          parsed.data.conversionMetadata
        ).catch(() => false)))
    ) {
      return c.json({ ok: false, code: 'QUOTE_MISMATCH' }, 409);
    }
    if (
      touchesSwap &&
      (!bridgeEnabled(c.env) || fxChain(c.env) !== parsed.data.conversionMetadata?.chainId)
    )
      return c.json({ ok: false, code: 'CONVERSION_NOT_CONFIGURED' }, 503);
    if (touchesSwap && !(Date.parse(prepared.intent.expiresAt) > now.getTime()))
      return c.json({ ok: false, code: 'QUOTE_EXPIRED' }, 409);
    const limits = await checkLimits({
      env: c.env,
      store,
      now,
      intent: prepared.intent,
      wallet: customerWallet,
      sessionKind: parsed.data.sessionKind,
      metadata: parsed.data.actionMetadata,
    });
    if (!limits.ok)
      return c.json({ ok: false, code: limits.code, error: limits.message }, limits.status);

    let simulation: TransactionSimulationResult | null = null;
    if (authorizationOnly(parsed.data.sessionKind, prepared.intent)) {
      if (resolvedSteps.length || extractSorobanAuthDigestChallenge(prepared.unsignedPayload))
        return c.json({ ok: false, code: 'UNEXPECTED_BROADCAST' }, 409);
    } else {
      const adapter =
        prepared.intent.family === 'evm' ? resolveEvmAdapter(c.env) : resolveStellarAdapter(c.env);
      const input = resolvedSteps.length
        ? {
            ...prepared,
            unsignedPayload: JSON.stringify({
              scheme: touchesSwap ? 'cctp-v2-stellar-bundle' : 'soroban-action-bundle',
              steps: resolvedSteps,
            }),
          }
        : prepared;
      simulation = await adapter.simulateTransaction({ prepared: input }).catch(() => null);
      if (!simulation || (!simulation.ok && simulation.error?.endsWith('_SIMULATION_UNAVAILABLE')))
        return c.json({ ok: false, code: 'SIMULATION_UNAVAILABLE' }, 503);
      if (!simulation.ok || simulation.intentHash !== prepared.intentHash)
        return c.json({ ok: false, code: 'SIMULATION_FAILED' }, 422);
    }
    const normalizedLocale = normalizeSupportedLocale(parsed.data.locale) ?? null;
    const activeBundle = resolveActiveLocale({
      sessionLocale: normalizedLocale,
      walletLocale: customerWallet?.locale,
      fallback: 'es',
    });

    const combinedWarnings: string[] = [
      ...(parsed.data.riskWarnings ?? []),
      ...(simulation?.warnings ?? []),
    ];
    let resolvedRiskLevel: RiskLevel =
      parsed.data.riskLevel ?? (combinedWarnings.length > 0 ? 'medium' : 'low');

    const ravenToken = c.env?.STELLAR_RAVEN_OAUTH_TOKEN?.trim();
    const ravenConfigured = Boolean(options.ravenProvider?.isConfigured() || ravenToken);
    const liveRpcChecksEnabled =
      c.env?.STELLAR_LIVE_RPC?.trim().toLowerCase() === 'true' || ravenConfigured;
    if (
      liveRpcChecksEnabled &&
      !(
        parsed.data.sessionKind === 'payment_request' &&
        parsed.data.actionMetadata?.['mode'] !== 'pay'
      ) &&
      parsed.data.sessionKind !== 'policy_update' &&
      parsed.data.sessionKind !== 'session_delegation' &&
      parsed.data.sessionKind !== 'treasury_transfer'
    ) {
      const targetAddress = prepared.intent.recipientAddress;

      try {
        const targetNetwork =
          prepared.intent.network === 'stellar-mainnet' ? 'stellar-mainnet' : 'stellar-testnet';
        const targetContracts = getStellarNetworkContracts(targetNetwork);
        const envRpcUrl = c.env?.STELLAR_SOROBAN_RPC_URL?.trim();
        const envHorizonUrl = c.env?.STELLAR_HORIZON_URL?.trim();
        const envRpcMatchesNetwork =
          envRpcUrl &&
          (targetNetwork === 'stellar-testnet'
            ? envRpcUrl.includes('testnet')
            : !envRpcUrl.includes('testnet'));
        const envHorizonMatchesNetwork =
          envHorizonUrl &&
          (targetNetwork === 'stellar-testnet'
            ? envHorizonUrl.includes('testnet')
            : !envHorizonUrl.includes('testnet'));
        const sorobanRpcUrl = envRpcMatchesNetwork ? envRpcUrl : targetContracts.sorobanRpcUrl;
        const horizonUrl = envHorizonMatchesNetwork ? envHorizonUrl : targetContracts.horizonUrl;
        const assessment = await assessStellarCounterpartyRisk({
          address: targetAddress,
          counterpartyLabel: parsed.data.recipientDisplayName,
          network: targetNetwork,
          horizonUrl,
          sorobanRpcUrl,
          ...(options.ravenProvider !== undefined ? { ravenProvider: options.ravenProvider } : {}),
          ...(ravenToken ? { ravenToken } : {}),
          ...(c.env?.STELLAR_RAVEN_MCP_URL ? { ravenEndpoint: c.env.STELLAR_RAVEN_MCP_URL } : {}),
          ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
          now: nowFn,
        });
        resolvedRiskLevel = maxRiskLevel(resolvedRiskLevel, assessment.riskLevel);
        for (const code of assessment.warnings) {
          const detail = RAVEN_WARNING_DETAILS[code];
          if (!detail) continue;
          const formattedDetail =
            code === 'raven_advisory_flagged' && assessment.ravenSummary
              ? `${detail} (${assessment.ravenSummary.slice(0, 160)})`
              : detail;
          combinedWarnings.push(
            t(activeBundle.messages.security.ravenRiskWarning, { detail: formattedDetail })
          );
        }
      } catch {}
    }

    const pending = parsed.data.approvalId
      ? await store.getPendingApproval(parsed.data.approvalId)
      : null;
    if (parsed.data.sessionKind === 'session_delegation') {
      const row = await verifyPermission(
        store,
        customerWallet,
        pending,
        prepared.intent,
        parsed.data.actionMetadata,
        now.toISOString()
      );
      if (
        !pending ||
        pending.status !== 'pending' ||
        pending.expiresAt <= now.toISOString() ||
        row?.status !== 'staged' ||
        resolvedSteps.length ||
        prepared.payloadEncoding !== 'local-action-json' ||
        prepared.sponsorMode !== 'none'
      )
        return c.json({ ok: false, code: 'DELEGATION_UNAVAILABLE' }, 409);
    }
    const limited = !!pending && pending.payload['preparationId'] !== undefined;
    const budget = limited
      ? await resolvePreparation({
          store,
          wallet: customerWallet,
          approval: pending,
          intent: prepared.intent,
          sessionKind: parsed.data.sessionKind,
          now,
          claimEscrowAddress: fundingAddress(c.env),
          metadata: parsed.data.actionMetadata,
        })
      : null;
    if (limited && !budget) return c.json({ ok: false, code: 'DELEGATION_UNAVAILABLE' }, 409);
    const savingsVault =
      parsed.data.sessionKind === 'yield_deposit' || parsed.data.sessionKind === 'yield_withdraw'
        ? findPinnedStellarYieldVault(
            selectedStellarNetwork(c.env),
            prepared.intent.recipientAddress
          )
        : undefined;
    const dedupedRiskWarnings = dedupeStrings(combinedWarnings);
    if (dedupedRiskWarnings.length > 0 && resolvedRiskLevel === 'low') {
      resolvedRiskLevel = 'medium';
    }

    const token = randomTokenHex(24);
    const tokenHash = await sha256Hex(token);
    const nowIso = now.toISOString();
    const expiresAt = new Date(
      Math.min(
        now.getTime() + parsed.data.ttlSeconds * 1000,
        touchesSwap || savingsVault || pending?.actionType === 'wallet.merchant_refund'
          ? Date.parse(prepared.intent.expiresAt)
          : Infinity
      )
    ).toISOString();

    const browserSecret = continuationSecret(c.env);
    const wrappedToken = browserSecret
      ? await sealValue(
          browserSecret,
          'wallet-approval:' + parsed.data.customerId + ':' + prepared.intent.intentId,
          token
        )
      : undefined;
    const staged = await store
      .saveWalletApprovalSession(
        {
          ...(budget ? { preparation: budget } : {}),
          intentId: prepared.intent.intentId,
          approvalId: parsed.data.approvalId ?? null,
          workspaceId,
          customerId: parsed.data.customerId,
          sessionKind: parsed.data.sessionKind,
          tokenHash,
          channelThreadId: parsed.data.channelThreadId ?? null,
          recipientDisplayName: savingsVault?.name ?? parsed.data.recipientDisplayName,
          bankDisplayName: savingsVault?.name ?? parsed.data.bankDisplayName,
          destinationCity:
            savingsVault?.name ?? parsed.data.destinationCity ?? parsed.data.recipientDisplayName,
          prepared: {
            ...prepared,
            ...(wrappedToken ? { wrappedToken } : {}),
            ...(budget
              ? {
                  preparationId: budget.id,
                  preparationHash: budget.termsHash,
                  preparationLabel: budget.label,
                }
              : {}),
            ...(!savingsVault && parsed.data.cardCopy ? { cardCopy: parsed.data.cardCopy } : {}),
            ...(!savingsVault && parsed.data.conversionMetadata
              ? { conversionMetadata: parsed.data.conversionMetadata }
              : {}),
            ...(savingsVault
              ? {
                  actionMetadata: {
                    vaultId: savingsVault.id,
                    vaultAddress: savingsVault.contractId,
                    protocol: savingsVault.protocol,
                    assetCode: savingsVault.asset,
                    amountCents: prepared.intent.displayAmountCents,
                  },
                }
              : parsed.data.sessionKind === 'claimable_link'
                ? {
                    actionMetadata: {
                      ...parsed.data.actionMetadata,
                      holdDays: claimDays(c.env?.CLAIM_HOLD_DAYS),
                    },
                  }
                : parsed.data.actionMetadata
                  ? { actionMetadata: parsed.data.actionMetadata }
                  : {}),
            ...(dedupedRiskWarnings.length > 0 ? { riskWarnings: dedupedRiskWarnings } : {}),
            riskLevel: resolvedRiskLevel,
          },
          simulation: simulation
            ? { ...simulation, warnings: dedupedRiskWarnings }
            : { kind: 'authorization_only' },
          steps: resolvedSteps as unknown as ReadonlyArray<Record<string, unknown>>,
          executionResult: null,
          locale: normalizedLocale,
          expiresAt,
          consumedAt: null,
          createdAt: nowIso,
        },
        'insertOnly'
      )
      .catch((err: unknown) => {
        if (err instanceof Error && err.message === 'DELEGATION_UNAVAILABLE') return null;
        throw err;
      });
    if (!staged) return c.json({ ok: false, code: 'DELEGATION_UNAVAILABLE' }, 409);
    if (staged.tokenHash !== tokenHash) return c.json({ ok: false, code: 'INTENT_EXISTS' }, 409);
    return c.json(
      {
        ok: true,
        intentId: prepared.intent.intentId,
        intentHash: prepared.intentHash,
        token,
        approvalUrl: `${origin}/approve/${prepared.intent.intentId}?token=${encodeURIComponent(token)}`,
        expiresAt,
        riskLevel: resolvedRiskLevel,
        ...(dedupedRiskWarnings.length > 0 ? { riskWarnings: dedupedRiskWarnings } : {}),
      },
      201
    );
  });

  const usedApproval = (record: WalletApprovalSessionRecord) => ({
    ok: false,
    code: 'ALREADY_CONSUMED',
    error: 'Approval intent expired or already consumed',
    ...(record.consumedAt ? { status: ceremonyStatus(record, nowFn()) } : {}),
  });

  app.get('/v1/approvals/:intentId/prepare', async (c) => {
    const intentId = c.req.param('intentId');
    const token = c.req.query('token')?.trim() ?? '';
    const store = await resolveStore(c.env);
    const record = await store.getWalletApprovalSession(intentId);
    if (!record || record.sessionKind === 'onboarding' || isInternalLockSession(record)) {
      return c.json({ ok: false, error: 'Approval intent not found' }, 404);
    }
    const providedHash = await sha256Hex(token);
    if (!constantTimeEqual(providedHash, record.tokenHash)) {
      return c.json({ ok: false, error: 'Invalid approval token' }, 401);
    }
    if (record.consumedAt || record.expiresAt <= nowFn().toISOString())
      return c.json(usedApproval(record), 409);
    if (record.sessionKind === 'guardian_update') return c.json(recoveryUnavailable, 503);

    const parsedSession = parseStoredApprovalSession(record);
    if (!parsedSession) {
      return c.json({ ok: false, error: 'Stored approval session payload is malformed' }, 500);
    }

    const { prepared, simulation, steps, riskLevel, riskWarnings } = parsedSession;
    if (prepared.intent.actionKind === 'update_treasury_policy') {
      const review = await reviewTreasuryPolicy(store, parsedSession, nowFn().toISOString());
      if (!review.ok) return c.json({ ok: false, code: review.code }, 409);
    }
    const stepSummaries = steps.map((step, stepIndex) => ({
      stepIndex,
      kind: step.kind,
      challengeBase64Url: step.authDigestBase64Url,
    }));
    const sorobanAuthDigestChallenge =
      steps[0]?.authDigestBase64Url ?? extractSorobanAuthDigestChallenge(prepared.unsignedPayload);
    const challenge =
      sorobanAuthDigestChallenge ?? bytesToBase64Url(new TextEncoder().encode(prepared.intentHash));

    const wallet = await store.getCustomerWallet(record.customerId);
    const allowCredentials =
      wallet && wallet.passkeyCredentialId
        ? [{ id: wallet.passkeyCredentialId, type: 'public-key' as const }]
        : [];
    const terms =
      record.sessionKind === 'cctp_convert' ? parsedSession.conversionMetadata : undefined;
    if (record.sessionKind === 'cctp_convert' && !terms)
      return c.json({ ok: false, code: 'QUOTE_MISMATCH' }, 409);
    const amounts = terms ? swapAmounts(terms) : null;

    return c.json({
      ok: true,
      intentId: record.intentId,
      customerId: record.customerId,
      sessionKind: record.sessionKind,
      family: prepared.intent.family,
      network: prepared.intent.network,
      webAuthnChallenge: challenge,
      ...(sorobanAuthDigestChallenge ? { sorobanAuthDigestChallenge } : {}),
      ...(stepSummaries.length > 0 ? { steps: stepSummaries } : {}),
      rpId: resolveRpId(c.env),
      origin: resolveOrigin(c.env),
      allowCredentials,
      hasRegisteredPasskey: allowCredentials.length > 0,
      expiresAt: record.expiresAt,
      simulationVerified: simulation?.coverage === 'transaction' && simulation.ok,
      validation: simulation ? (simulation.coverage ?? 'unverified') : 'authorization_only',
      ...(record.locale ? { locale: record.locale } : {}),
      riskLevel,
      ...(riskWarnings.length > 0
        ? { riskWarnings: riskWarnings.map(sanitizeCustomerWarningText) }
        : {}),
      customerView: {
        recipientName: record.recipientDisplayName,
        bankName: record.bankDisplayName,
        destinationCity: record.destinationCity,
        sendAmountCents: prepared.intent.displayAmountCents,
        feeAmountCents: amounts?.feeCents ?? prepared.intent.displayFeeCents,
        receiveAmountCents: amounts?.receiveCents ?? prepared.intent.displayAmountCents,
        ...(terms
          ? {
              feeAmount: terms.feeAmount,
              receiveAmount: terms.toAmount,
              rate: terms.rate,
              receiveCurrency: terms.toCurrency,
              minReceiveAmount: terms.minReceiveAmount,
              minimumReceiveCents: amounts?.minimumReceiveCents,
            }
          : {}),
        currency: prepared.intent.displayCurrency,
      },
    });
  });

  for (const path of ['/v1/ceremonies/:id/events', '/v1/ceremonies/:id/status'] as const) {
    app.get(path, async (c) => {
      applyApprovalSecurityHeaders(c);
      return readCeremony(c, {
        store: await resolveStore(c.env),
        secret: continuationSecret(c.env),
        now: nowFn(),
        origin: resolveOrigin(c.env),
        rooms: c.env?.WALLET_EVENTS,
      });
    });
  }

  app.get('/approve/:intentId', async (c) => {
    applyApprovalSecurityHeaders(c);
    const intentId = c.req.param('intentId');
    const token = c.req.query('token')?.trim() ?? '';
    const queryLang = c.req.query('lang');
    const acceptLanguageHeader = c.req.header('accept-language');
    const store = await resolveStore(c.env);
    const record = await store.getWalletApprovalSession(intentId);
    const wallet = record ? await store.getCustomerWallet(record.customerId) : null;
    const bundle = resolveActiveLocale({
      queryLang,
      sessionLocale: record?.locale,
      walletLocale: wallet?.locale,
      acceptLanguageHeader,
      fallback: 'es',
    });
    const msgs = bundle.messages.approval;

    if (!record || record.sessionKind === 'onboarding' || isInternalLockSession(record)) {
      return c.html(
        renderErrorPageHtml({
          bundle,
          title: msgs.errorNotFoundTitle,
          body: msgs.errorNotFoundBody,
        }),
        404
      );
    }
    const providedHash = await sha256Hex(token);
    if (!constantTimeEqual(providedHash, record.tokenHash)) {
      return c.html(
        renderErrorPageHtml({ bundle, title: msgs.errorInvalidTitle, body: msgs.errorInvalidBody }),
        401
      );
    }
    if (record.consumedAt) {
      const { details, signals } = ceremonyCopy(bundle.language);
      const body = signals[ceremonyStatus(record, nowFn())];
      return c.html(renderErrorPageHtml({ bundle, title: details, body }), 409);
    }
    if (record.expiresAt <= nowFn().toISOString()) {
      return c.html(
        renderErrorPageHtml({ bundle, title: msgs.errorExpiredTitle, body: msgs.errorExpiredBody }),
        409
      );
    }

    const parsedSession = parseStoredApprovalSession(record);
    if (!parsedSession) {
      return c.html(
        renderErrorPageHtml({ bundle, title: msgs.errorInvalidTitle, body: msgs.errorGeneric }),
        500
      );
    }

    if (record.sessionKind === 'guardian_update') {
      return c.html(
        renderErrorPageHtml({
          bundle,
          title: msgs.guardianHeading,
          body: msgs.guardianUnavailable,
        }),
        503
      );
    }
    let treasuryPolicy;
    if (parsedSession.prepared.intent.actionKind === 'update_treasury_policy') {
      const review = await reviewTreasuryPolicy(store, parsedSession, nowFn().toISOString());
      if (!review.ok) {
        return c.html(
          renderErrorPageHtml({
            bundle,
            title: msgs.errorInvalidTitle,
            body: msgs.errorInvalidBody,
          }),
          409
        );
      }
      treasuryPolicy = await treasuryPolicyPreview(
        review.currentPolicy,
        review.terms.proposedPolicy,
        review.terms.currentPolicyVersion
      );
    }
    await issueCeremonyAccess(c, record, continuationSecret(c.env), nowFn());
    return c.html(renderApprovalPageHtml({ ...parsedSession, treasuryPolicy }, bundle), 200);
  });

  app.post('/v1/approvals/:intentId/authorize', async (c) => {
    const intentId = c.req.param('intentId');
    const raw = await c.req.json().catch(() => null);
    const parsed = AuthorizeIntentSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }

    const store = await resolveStore(c.env);
    const record = await store.getWalletApprovalSession(intentId);
    if (!record || record.sessionKind === 'onboarding' || isInternalLockSession(record)) {
      return c.json({ ok: false, error: 'Approval intent not found' }, 404);
    }
    const providedHash = await sha256Hex(parsed.data.token);
    if (!constantTimeEqual(providedHash, record.tokenHash)) {
      return c.json({ ok: false, error: 'Invalid approval token' }, 401);
    }
    if (record.customerId !== parsed.data.customerId) {
      return c.json({ ok: false, error: 'Approval intent is bound to a different customer' }, 403);
    }
    const now = nowFn();
    const nowIso = now.toISOString();
    if (record.consumedAt || record.expiresAt <= nowIso) return c.json(usedApproval(record), 409);
    const lostRace = async () =>
      c.json(usedApproval((await store.getWalletApprovalSession(intentId)) ?? record), 409);

    if (parsed.data.decision === 'rejected') {
      const consumed = await store.consumeWalletApprovalSession({
        intentId,
        tokenHash: providedHash,
        nowIso,
        executionResult: { status: 'rejected', decidedAt: nowIso },
      });
      if (!consumed) return lostRace();
      if (record.approvalId) {
        const rejectedItem = await store.decideApproval({
          approvalId: record.approvalId,
          workspaceId: record.workspaceId,
          actorUserId: record.customerId,
          decision: 'rejected',
        });
        if (rejectedItem) {
          await applyTreasuryApprovalDecision({
            store,
            approval: rejectedItem,
            decision: 'rejected',
            actorId: record.customerId,
            nowIso,
          });
        }
      }
      const rejectedParsedSession = parseStoredApprovalSession(record);
      const rejectedMeta = rejectedParsedSession?.actionMetadata;
      if (record.sessionKind === 'transfer')
        await options.merchant?.release({ record, actionMetadata: rejectedMeta, env: c.env });
      if (record.sessionKind === 'treasury_transfer' && !record.approvalId) {
        const transferId = readNonEmptyString(rejectedMeta?.['transferId']);
        if (transferId) {
          const existingTransfer = await store.getTreasuryTransfer(transferId);
          if (
            existingTransfer &&
            existingTransfer.workspaceId === record.workspaceId &&
            existingTransfer.status === 'staged_approval'
          ) {
            await store.saveTreasuryTransfer({
              ...existingTransfer,
              status: 'cancelled',
              history: [
                ...existingTransfer.history,
                { status: 'cancelled', at: nowIso, actorId: record.customerId },
              ],
              updatedAt: nowIso,
            });
          }
        }
      }
      if (record.sessionKind === 'session_delegation') {
        const delegationId =
          readNonEmptyString(rejectedMeta?.['delegationId']) ??
          readNonEmptyString(rejectedMeta?.['id']);
        if (delegationId) {
          const existingDel = await store.getSessionDelegation(delegationId);
          if (
            existingDel &&
            existingDel.customerId === record.customerId &&
            existingDel.status === 'staged'
          ) {
            await store.updateSessionDelegation(existingDel.id, {
              expectedStatus: 'staged',
              expectedUpdatedAt: existingDel.updatedAt,
              status: 'revoked',
              updatedAt: nowIso,
            });
          }
        }
      }
      await store.recordAuditEvent({
        workspaceId: record.workspaceId,
        actorUserId: record.customerId,
        category: 'wallet_approval',
        action: 'approval.rejected',
        targetType: 'wallet_approval_session',
        targetId: intentId,
        metadata: {
          approvalId: record.approvalId,
          sessionKind: record.sessionKind,
        },
      });
      return c.json({ ok: true, status: 'rejected', intentId }, 200);
    }
    if (record.sessionKind === 'guardian_update') return c.json(recoveryUnavailable, 503);

    const parsedSession = parseStoredApprovalSession(record);
    if (!parsedSession) {
      return c.json({ ok: false, error: 'Stored approval session payload is malformed' }, 500);
    }
    const { prepared, simulation, steps, conversionMetadata, actionMetadata } = parsedSession;
    const sessionKind = (
      record.sessionKind in SESSION_KIND_CONFIG ? record.sessionKind : 'transfer'
    ) as ApprovalSessionKind;
    const hasSorobanSteps = steps.length > 0;

    const stepsValidation = validateStepsBoundToPreparedIntent(steps, prepared);
    if (!stepsValidation.ok) {
      return c.json(
        {
          ok: false,
          ...(stepsValidation.code ? { code: stepsValidation.code } : {}),
          error: stepsValidation.error,
        },
        400
      );
    }

    let stepProofInputs: ReadonlyArray<z.infer<typeof PasskeyProofInputSchema>> | undefined;
    if (hasSorobanSteps) {
      if (parsed.data.stepProofs && parsed.data.stepProofs.length > 0) {
        stepProofInputs = parsed.data.stepProofs;
      } else if (parsed.data.passkeyProof && steps.length === 1) {
        stepProofInputs = [parsed.data.passkeyProof];
      } else {
        return c.json(
          { ok: false, error: 'WebAuthn passkey assertions are required for each Soroban step.' },
          401
        );
      }
      if (stepProofInputs.length !== steps.length) {
        return c.json(
          {
            ok: false,
            error: `Expected ${steps.length} WebAuthn passkey assertion(s), received ${stepProofInputs.length}.`,
          },
          401
        );
      }
    } else if (!parsed.data.passkeyProof) {
      return c.json(
        { ok: false, error: 'WebAuthn passkey assertion is required to authorize transfers.' },
        401
      );
    }

    const wallet = await store.getCustomerWallet(record.customerId);
    const limits = await checkLimits({
      env: c.env,
      store,
      now,
      intent: prepared.intent,
      wallet,
      sessionKind: record.sessionKind,
      metadata: actionMetadata,
    });
    if (!limits.ok)
      return c.json({ ok: false, code: limits.code, error: limits.message }, limits.status);

    let complianceScreening: DiditTransactionScreeningResult | undefined;
    if (isTransactionMonitoringEnabled(c.env)) {
      const compliance = await store.getCustomerCompliance(record.customerId);
      const didit = resolveDiditClient(c.env);
      const subjectFullName =
        compliance?.fullName?.trim() || wallet?.displayName?.trim() || record.customerId;
      let screening: DiditTransactionScreeningResult;
      try {
        screening = await didit.screenTransaction({
          transactionId: record.intentId,
          customerId: record.customerId,
          direction: 'outbound',
          amount: Number((prepared.intent.displayAmountCents / 100).toFixed(2)),
          currency: prepared.intent.displayCurrency,
          category: 'finance',
          subjectFullName,
          counterpartyName: record.recipientDisplayName,
          counterpartyWalletAddress: prepared.intent.recipientAddress,
          chain: prepared.intent.network,
        });
      } catch (err) {
        c.error = err as Error;
        return c.json(
          {
            ok: false,
            code: 'DIDIT_SCREENING_UNAVAILABLE',
            error: 'Compliance monitoring service is unavailable.',
            retry: true,
          },
          503
        );
      }
      complianceScreening = screening;
      await store.upsertCustomerCompliance({
        customerId: record.customerId,
        lastTransactionId: screening.transactionId,
        lastTransactionStatus: screening.status,
        lastTransactionScore: screening.score,
        lastTransactionRules: screening.ruleRuns,
        updatedAt: screening.screenedAt,
      });
      await store.recordAuditEvent({
        workspaceId: record.workspaceId,
        actorUserId: record.customerId,
        category: 'compliance',
        action:
          screening.status === 'DECLINED'
            ? 'compliance.transaction_declined'
            : 'compliance.transaction_screened',
        targetType: 'wallet_approval_session',
        targetId: intentId,
        metadata: {
          transactionId: screening.transactionId,
          status: screening.status,
          score: screening.score,
          ruleCount: screening.ruleRuns.length,
        },
      });
      if (screening.status === 'DECLINED') {
        return c.json(
          {
            ok: false,
            code: 'DIDIT_TRANSACTION_DECLINED',
            error: 'Transaction declined by compliance monitoring.',
            screening,
          },
          403
        );
      }
    }

    const expectedOrigin = resolveOrigin(c.env);
    const expectedRpId = resolveRpId(c.env);
    const stellarAdapter = resolveStellarAdapter(c.env);
    const evmAdapter = resolveEvmAdapter(c.env);
    const { intent } = prepared;
    if (!activeNetwork(c.env, intent.network))
      return c.json({ ok: false, code: 'NETWORK_MISMATCH' }, 409);
    const problem = intentProblem(sessionKind, intent, record.customerId, actionMetadata?.['mode']);
    if (problem) return c.json({ ok: false, code: problem }, 409);
    if (
      intent.actionKind === 'update_spending_policy' &&
      !(await matchesAccountRule(wallet, prepared, steps, actionMetadata).catch(() => false))
    )
      return c.json({ ok: false, code: 'RULE_MISMATCH' }, 409);
    if (
      (sessionKind === 'yield_deposit' || sessionKind === 'yield_withdraw') &&
      !(await matchesSavingsApproval(
        wallet,
        prepared,
        steps,
        savingsSettings(c.env, options.fetchImpl)
      ).catch(() => false))
    )
      return c.json({ ok: false, code: 'SAVINGS_MISMATCH' }, 409);
    const isPaying = sessionKind === 'payment_request' && actionMetadata?.['mode'] === 'pay';
    const treasuryPolicy =
      sessionKind === 'policy_update' &&
      intent.actionKind === 'update_treasury_policy' &&
      intent.lane === 'treasury_settlement';
    const localAction = authorizationOnly(sessionKind, intent);
    if (!localAction && !simulation) return c.json({ ok: false, code: 'SIMULATION_REQUIRED' }, 409);
    if (
      !wallet ||
      intent.customerId !== record.customerId ||
      !sameAddress(
        intent.walletAddress,
        intent.family === 'stellar' ? wallet.stellarAddress : wallet.arcAddress
      ) ||
      record.workspaceId !== wallet.workspaceId ||
      intent.network !== (intent.family === 'stellar' ? wallet.stellarNetwork : wallet.arcNetwork)
    ) {
      return c.json({ ok: false, code: 'WALLET_MISMATCH' }, 403);
    }
    const hydratedPasskey = await hydrateCustomerPasskey({
      wallet,
      stellarAdapter,
      evmAdapter,
      targetAddress: prepared.intent.walletAddress,
      family: prepared.intent.family,
      network: prepared.intent.network,
      fallbackRpId: expectedRpId,
    });

    if (!hydratedPasskey) return c.json({ ok: false, code: 'PASSKEY_NOT_REGISTERED' }, 403);
    if (intent.family === 'evm' && !hasArcSubmitter(c.env))
      return c.json({ ok: false, code: 'EVM_SUBMITTER_NOT_CONFIGURED' }, 503);
    if (sessionKind === 'cctp_convert' || intent.family === 'evm') {
      const arc = await evmAdapter
        .createAccount({
          customerId: wallet.customerId,
          network: wallet.stellarNetwork === 'stellar-mainnet' ? 'arc-mainnet' : 'arc-testnet',
          passkey: hydratedPasskey,
        })
        .catch(() => null);
      if (
        !arc ||
        !isVerifiedArcAccount(arc) ||
        arc.network !== wallet.arcNetwork ||
        !sameAddress(arc.address, wallet.arcAddress) ||
        arc.primaryPasskeyId !== wallet.passkeyCredentialId ||
        arc.customerId !== wallet.customerId ||
        (sessionKind === 'cctp_convert' && !arc.deployed)
      ) {
        return c.json({ ok: false, code: 'ACCOUNT_NOT_VERIFIED' }, 503);
      }
    }
    if (
      intent.lane === 'treasury_settlement' &&
      (!record.approvalId || (!treasuryPolicy && sessionKind !== 'treasury_transfer'))
    ) {
      return c.json({ ok: false, code: 'TREASURY_APPROVAL_REQUIRED' }, 409);
    }
    if (treasuryPolicy) {
      if (!(await canManageTreasury(store, record.workspaceId, record.customerId)))
        return c.json({ ok: false, code: 'OPERATOR_REQUIRED' }, 403);
      const review = await reviewTreasuryPolicy(store, parsedSession, nowIso);
      if (!review.ok) return c.json({ ok: false, code: review.code }, 409);
    } else if (record.approvalId) {
      const staged = await store.getPendingApproval(record.approvalId);
      if (
        staged?.payload['preparationId'] !== undefined ||
        record.prepared['preparationId'] !== undefined
      ) {
        const budget =
          staged &&
          (await resolvePreparation({
            store,
            wallet,
            approval: staged,
            intent,
            sessionKind,
            now,
            claimEscrowAddress: fundingAddress(c.env),
            metadata: actionMetadata,
          }));
        if (
          !budget ||
          budget.id !== record.prepared['preparationId'] ||
          budget.termsHash !== record.prepared['preparationHash']
        )
          return c.json({ ok: false, code: 'DELEGATION_UNAVAILABLE' }, 409);
      }
      if (staged && intent.lane === 'treasury_settlement') {
        if (!(await canManageTreasury(store, record.workspaceId, record.customerId)))
          return c.json({ ok: false, code: 'OPERATOR_REQUIRED' }, 403);
        if (
          staged.actionType !== 'wallet.execute_treasury_transfer' ||
          staged.createdByUserId !== record.customerId ||
          intent.beneficiaryId !== staged.id
        ) {
          return c.json({ ok: false, code: 'TREASURY_APPROVAL_MISMATCH' }, 409);
        }
      } else if (staged?.actionType === 'wallet.update_treasury_policy') {
        return c.json({ ok: false, code: 'TREASURY_APPROVAL_MISMATCH' }, 409);
      }
      if (
        !staged ||
        staged.status !== 'pending' ||
        staged.workspaceId !== record.workspaceId ||
        staged.expiresAt <= nowIso
      ) {
        return c.json({ ok: false, code: 'APPROVAL_UNAVAILABLE' }, 409);
      }
    }
    if (sessionKind === 'session_delegation') {
      const request = record.approvalId ? await store.getPendingApproval(record.approvalId) : null;
      const row = await verifyPermission(store, wallet, request, intent, actionMetadata, nowIso);
      if (row?.status !== 'staged')
        return c.json({ ok: false, code: 'DELEGATION_UNAVAILABLE' }, 409);
    }
    if (
      localAction &&
      (hasSorobanSteps || extractSorobanAuthDigestChallenge(prepared.unsignedPayload))
    ) {
      return c.json({ ok: false, code: 'UNEXPECTED_BROADCAST' }, 409);
    }
    if (sessionKind === 'claimable_link') {
      const escrow = fundingAddress(c.env);
      if (
        c.env?.ENVIRONMENT === 'production' &&
        (!walletSessionConfig(c.env) || !continuationSecret(c.env))
      )
        return c.json({ ok: false, code: 'CLAIM_RETURN_UNAVAILABLE' }, 503);
      if (!escrow) return c.json({ ok: false, code: 'CLAIM_ESCROW_NOT_CONFIGURED' }, 503);
      if (
        !wallet ||
        intent.family !== 'stellar' ||
        intent.recipientAddress !== escrow ||
        intent.actionKind !== 'claimable_payment_link' ||
        intent.amountMinor !== (BigInt(intent.displayAmountCents) * 100000n).toString() ||
        !(
          (intent.asset === 'USDC' && intent.displayCurrency === 'USD') ||
          (intent.asset === 'EURC' && intent.displayCurrency === 'EUR')
        )
      ) {
        return c.json({ ok: false, code: 'CLAIM_FUNDING_MISMATCH' }, 409);
      }
    }
    if (steps.length > 1 && !continuationSecret(c.env) && !options.stellarAdapter) {
      return c.json({ ok: false, code: 'CONTINUATION_KEY_REQUIRED' }, 503);
    }
    if (sessionKind === 'cctp_convert') {
      if (
        !conversionMetadata ||
        !hasFxTarget(c.env) ||
        !bridgeEnabled(c.env) ||
        fxChain(c.env) !== conversionMetadata.chainId
      )
        return c.json({ ok: false, code: 'CONVERSION_NOT_CONFIGURED' }, 503);
      if (
        !(await matchesSwapApproval(wallet, prepared, steps, conversionMetadata).catch(() => false))
      )
        return c.json({ ok: false, code: 'QUOTE_MISMATCH' }, 409);
      if (!(await recheckSwap(conversionMetadata, c.env)))
        return c.json({ ok: false, code: 'QUOTE_UNAVAILABLE' }, 409);
    }
    if (
      !localAction &&
      !hasSorobanSteps &&
      ['policy_update', 'yield_deposit', 'yield_withdraw'].includes(sessionKind)
    ) {
      return c.json({ ok: false, code: 'SIGNED_ACTION_REQUIRED' }, 409);
    }
    const isDirectBroadcastBranch = !hasSorobanSteps && !localAction;

    let registeredPasskey: PasskeyPublicCredential | undefined;
    let verifiedOffchainSignCount: number | undefined;

    if (hasSorobanSteps) {
      if (!isStellarWalletAdapter(stellarAdapter)) {
        return c.json(
          { ok: false, error: 'Stellar adapter does not support multi-step Soroban signing.' },
          500
        );
      }
      registeredPasskey =
        stellarAdapter.getRegisteredPasskey(prepared.intent.walletAddress) ?? hydratedPasskey;
      if (!registeredPasskey) {
        return c.json(
          {
            ok: false,
            error: 'Passkey credential not registered for target Stellar smart account.',
          },
          401
        );
      }

      const verifySorobanStepProofs = async (
        index: number,
        simCounter: number
      ): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason?: string }> => {
        if (index >= steps.length) {
          return { ok: true };
        }
        const step = steps[index]!;
        const rawStepProof = stepProofInputs![index]!;
        const verified = await verifyPasskeyAssertionForIntent({
          proof: {
            ...rawStepProof,
            expectedOrigin,
            expectedRpId,
          },
          expectedIntentHash: prepared.intentHash,
          expectedChallengeBase64Url: step.authDigestBase64Url,
          expectedCredentialId: registeredPasskey!.credentialId,
          publicKeySpkiBase64Url: registeredPasskey!.publicKeySpkiBase64Url,
          previousCounter: simCounter,
        });
        if (!verified.ok) {
          return { ok: false, reason: verified.reason };
        }
        const nextCounter =
          verified.signCount !== undefined && verified.signCount > simCounter
            ? verified.signCount
            : simCounter;
        return verifySorobanStepProofs(index + 1, nextCounter);
      };

      const preVerified = await verifySorobanStepProofs(0, registeredPasskey.counter);
      if (!preVerified.ok) {
        return c.json(
          { ok: false, error: `WebAuthn passkey verification failed: ${preVerified.reason}` },
          401
        );
      }
    } else if (isDirectBroadcastBranch) {
      registeredPasskey =
        (prepared.intent.family === 'stellar' && isStellarWalletAdapter(stellarAdapter)
          ? stellarAdapter.getRegisteredPasskey(prepared.intent.walletAddress)
          : undefined) ?? hydratedPasskey;
      if (registeredPasskey) {
        const sorobanChallenge = extractSorobanAuthDigestChallenge(prepared.unsignedPayload);
        const verified = await verifyPasskeyAssertionForIntent({
          proof: {
            ...parsed.data.passkeyProof!,
            expectedOrigin,
            expectedRpId,
          },
          expectedIntentHash: prepared.intentHash,
          ...(sorobanChallenge ? { expectedChallengeBase64Url: sorobanChallenge } : {}),
          expectedCredentialId: registeredPasskey.credentialId,
          publicKeySpkiBase64Url: registeredPasskey.publicKeySpkiBase64Url,
          previousCounter: registeredPasskey.counter,
        });
        if (!verified.ok) {
          return c.json(
            { ok: false, error: `WebAuthn passkey verification failed: ${verified.reason}` },
            401
          );
        }
        if (intent.family === 'evm') verifiedOffchainSignCount = verified.signCount;
      } else {
        return c.json(
          {
            ok: false,
            error:
              prepared.intent.family === 'stellar'
                ? 'Passkey credential not registered for target Stellar smart account.'
                : 'Passkey credential not registered for target customer wallet.',
          },
          401
        );
      }
    } else {
      registeredPasskey =
        (isStellarWalletAdapter(stellarAdapter)
          ? stellarAdapter.getRegisteredPasskey(prepared.intent.walletAddress)
          : undefined) ?? hydratedPasskey;
      if (!registeredPasskey) {
        return c.json(
          {
            ok: false,
            error: 'Passkey credential not registered for target customer wallet.',
          },
          401
        );
      }
      const proof: PasskeyAssertionProof = {
        ...parsed.data.passkeyProof!,
        expectedOrigin,
        expectedRpId,
      };
      const verified = await verifyPasskeyAssertionForIntent({
        proof,
        expectedIntentHash: prepared.intentHash,
        expectedCredentialId: registeredPasskey.credentialId,
        publicKeySpkiBase64Url: registeredPasskey.publicKeySpkiBase64Url,
        previousCounter: registeredPasskey.counter,
      });
      if (!verified.ok) {
        return c.json(
          { ok: false, error: `WebAuthn passkey verification failed: ${verified.reason}` },
          401
        );
      }
      verifiedOffchainSignCount = verified.signCount;
    }

    const broadcastsOnStellar =
      hasSorobanSteps || (isDirectBroadcastBranch && intent.family === 'stellar');
    if (broadcastsOnStellar) await watchPayment(c.env, { kind: 'approval', id: intentId });
    const consumed = await store.consumeWalletApprovalSession({
      intentId,
      tokenHash: providedHash,
      nowIso,
      authorization: limits.authorization,
      executionResult: {
        status: 'executing',
        intentHash: prepared.intentHash,
        nonce: prepared.intent.nonce,
        startedAt: nowIso,
      },
    });
    if (!consumed) return lostRace();

    if (intent.family === 'evm' && isDirectBroadcastBranch) {
      const accepted =
        verifiedOffchainSignCount === 0
          ? (await store.getCustomerWallet(record.customerId))?.passkeyCredentialId ===
            wallet.passkeyCredentialId
          : verifiedOffchainSignCount !== undefined &&
            (await store.updateCustomerWalletPasskeyCounter(
              record.customerId,
              verifiedOffchainSignCount,
              wallet.passkeyCredentialId
            ));
      if (!accepted) {
        await store.updateWalletApprovalSessionExecution(
          intentId,
          { status: 'failed', code: 'PASSKEY_CHANGED' },
          consumed.executionResult
        );
        return c.json({ ok: false, code: 'PASSKEY_CHANGED' }, 409);
      }
    }

    if (isPaying) {
      const requestId = readNonEmptyString(actionMetadata?.['requestId']);
      const request = requestId ? await store.getClaimablePaymentLink(requestId) : null;
      const requester = request ? await store.getCustomerWallet(request.senderCustomerId) : null;
      const phone = addressedPhone(request?.recipientHint);
      if (
        !wallet ||
        !request ||
        !requester ||
        request.kind !== 'payment_request' ||
        request.status !== 'open' ||
        request.expiresAt <= nowIso ||
        request.senderCustomerId === record.customerId ||
        request.currency !== intent.displayCurrency ||
        request.assetCode !== intent.asset ||
        request.amountCents !== intent.displayAmountCents ||
        intent.amountMinor !== (BigInt(request.amountCents) * 100000n).toString() ||
        intent.recipientAddress !== requester.stellarAddress ||
        intent.network !== requester.stellarNetwork ||
        (phone && phone !== addressedPhone(wallet.whatsappUserId)) ||
        !(await store.updateClaimablePaymentLinkStatus(request.id, {
          expectedStatus: 'open',
          status: 'paying',
          claimedByCustomerId: record.customerId,
          updatedAt: nowIso,
        }))
      ) {
        await store.updateWalletApprovalSessionExecution(
          intentId,
          { status: 'failed', code: 'REQUEST_UNAVAILABLE' },
          consumed.executionResult
        );
        return c.json({ ok: false, code: 'REQUEST_UNAVAILABLE' }, 409);
      }
    }
    if (
      sessionKind === 'anchor_cashout' &&
      (actionMetadata?.['anchorSessionId'] !== intent.beneficiaryId ||
        !(await reserveAnchorWithdrawal({
          store,
          sessionId: intent.beneficiaryId,
          intent,
          now: nowFn(),
        })))
    ) {
      await store.updateWalletApprovalSessionExecution(
        intentId,
        { status: 'failed', code: 'WITHDRAWAL_NOT_READY' },
        consumed.executionResult
      );
      return c.json({ ok: false, code: 'WITHDRAWAL_NOT_READY' }, 409);
    }
    if (
      sessionKind === 'transfer' &&
      options.merchant &&
      !(await options.merchant.reserve({ record, intent, actionMetadata, env: c.env }))
    ) {
      await store.updateWalletApprovalSessionExecution(
        intentId,
        { status: 'failed', code: 'CHARGE_UNAVAILABLE' },
        consumed.executionResult
      );
      return c.json({ ok: false, code: 'CHARGE_UNAVAILABLE' }, 409);
    }

    if (broadcastsOnStellar) {
      return submitStellar({
        store,
        env: c.env,
        session: { ...parsedSession, record: consumed },
        complianceScreening,
        stellar: stellarAdapter,
        passkey: registeredPasskey!,
        proof: {
          ...(stepProofInputs?.[0] ?? parsed.data.passkeyProof!),
          expectedOrigin,
          expectedRpId,
        },
        remaining: stepProofInputs?.slice(1),
      });
    }
    let submitted: Submission;
    if (isDirectBroadcastBranch && simulation) {
      const proof: PasskeyAssertionProof = {
        ...parsed.data.passkeyProof!,
        expectedOrigin,
        expectedRpId,
      };

      try {
        submitted = await evmAdapter.submitTransaction({
          prepared,
          simulation,
          authorization: {
            method: 'passkey_webauthn',
            proof,
          },
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Passkey authorization failed';
        if (intent.family === 'evm' && message === 'EVM_SUBMISSION_UNAVAILABLE') {
          await store.updateWalletApprovalSessionExecution(
            intentId,
            { status: 'unverified', code: message },
            consumed.executionResult
          );
          return c.json({ ok: false, code: message }, 503);
        }
        reportFailure('approval_submission_failed', { intentId }, err);
        await store.updateWalletApprovalSessionExecution(intentId, {
          status: 'failed',
          error: message,
          failedAt: nowFn().toISOString(),
        });
        if (intent.family === 'evm') {
          if (message === 'EVM_SIMULATION_UNAVAILABLE')
            return c.json({ ok: false, code: 'SIMULATION_UNAVAILABLE' }, 503);
          if (
            message === 'EVM_SIMULATION_REJECTED' ||
            message === 'EVM_INTENT_EXPIRED' ||
            message === 'EVM_PAYLOAD_MISMATCH' ||
            message === 'EVM_INVALID_TRANSFER'
          )
            return c.json({ ok: false, code: 'SIMULATION_FAILED' }, 422);
          if (message.startsWith('EVM_SUBMITTER_NOT_CONFIGURED'))
            return c.json({ ok: false, code: 'EVM_SUBMITTER_NOT_CONFIGURED' }, 503);
        }
        return c.json({ ok: false, error: message }, 401);
      }
    } else {
      if (
        wallet &&
        verifiedOffchainSignCount !== undefined &&
        verifiedOffchainSignCount > wallet.passkeyCounter
      ) {
        await store.updateCustomerWalletPasskeyCounter(
          record.customerId,
          verifiedOffchainSignCount
        );
      }
      submitted = {
        status: 'authorized',
        intentId: prepared.intent.intentId,
        intentHash: prepared.intentHash,
        network: prepared.intent.network,
        submittedAt: nowIso,
      };
    }

    return await deliverSubmission({
      store,
      env: c.env,
      session: { ...parsedSession, record: consumed },
      submitted,
      complianceScreening,
    });
  });

  type PendingReceipt = {
    store: HarnessStore;
    session: ParsedApprovalSession;
    submitted: Submission;
    stepSubmissions?: readonly ApprovalStepReceipt[];
    complianceScreening?: DiditTransactionScreeningResult;
    env?: WalletApprovalEnv;
    remaining?: readonly z.infer<typeof PasskeyProofInputSchema>[];
    location?: WalletTransferRemoval;
  };

  function continuationSecret(env?: WalletApprovalEnv) {
    return (
      options.sessionSecret?.(env) ||
      env?.APPROVAL_CONTINUATION_SECRET?.trim() ||
      env?.AUTH_SESSION_SECRET?.trim()
    );
  }

  async function submitStellar(
    input: Omit<Parameters<typeof submitStellarApproval>[0], 'secret' | 'now'> & {
      env?: WalletApprovalEnv;
    }
  ) {
    const { store, session, env } = input;
    const { record } = session;
    const outcome = await submitStellarApproval({
      ...input,
      secret: continuationSecret(env),
      now: nowFn,
    });
    if (outcome.kind === 'queued') {
      if (outcome.receipt) await onTransactionFinality(outcome.receipt, env);
      return Response.json(
        { ok: true, status: 'submitted', intentId: record.intentId },
        { status: 202 }
      );
    }
    if (outcome.kind === 'uncertain')
      return Response.json({ ok: false, code: 'UNVERIFIED_SUBMISSION' }, { status: 503 });
    if (outcome.kind === 'preflight') {
      const { code } = outcome;
      const { stepSubmissions } = input;
      const attempt = { ...session, record: outcome.record };
      if (!(await failApproval(store, attempt, { code, stepSubmissions }, env)))
        return Response.json(
          { ok: true, status: 'processing', intentId: record.intentId },
          { status: 202 }
        );
      const retry = !stepSubmissions?.length && (await reopenApproval(store, session, nowFn()));
      reportFailure('approval_not_sent', { intentId: record.intentId, code });
      return Response.json(
        { ok: false, code, retry },
        { status: code === 'SIMULATION_FAILED' ? 422 : 503 }
      );
    }
    return deliverSubmission({
      store,
      env,
      session: { ...session, record: outcome.record },
      complianceScreening: input.complianceScreening,
      submitted: outcome.submitted,
      stepSubmissions: outcome.stepSubmissions,
      remaining: input.remaining,
    });
  }

  async function deliverSubmission(input: PendingReceipt): Promise<Response> {
    const {
      store,
      session,
      submitted: reported,
      stepSubmissions,
      complianceScreening,
      env,
      remaining,
    } = input;
    const { record, prepared } = session;
    const { intentId } = record;
    const now = nowFn();
    const network = toCashflowNetwork(reported.network);
    const evm = prepared.intent.family === 'evm';
    const verifiedLocation =
      evm &&
      reported.status === 'confirmed' &&
      network &&
      reported.ledgerOrBlock !== undefined &&
      Number.isSafeInteger(reported.ledgerOrBlock) &&
      reported.ledgerOrBlock > 0 &&
      reported.logIndex !== undefined &&
      Number.isSafeInteger(reported.logIndex) &&
      reported.logIndex >= 0 &&
      reported.blockHash &&
      /^0x[a-f0-9]{64}$/i.test(reported.blockHash)
        ? {
            network,
            txHash: reported.txHash,
            blockOrLedger: reported.ledgerOrBlock,
            blockHash: reported.blockHash,
            logIndex: reported.logIndex,
          }
        : undefined;
    const submitted =
      evm && reported.status === 'confirmed' && !verifiedLocation
        ? { ...reported, status: 'submitted' as const }
        : reported;
    if (
      submitted.intentId !== intentId ||
      submitted.intentHash !== prepared.intentHash ||
      submitted.network !== prepared.intent.network ||
      (submitted.status !== 'authorized' &&
        (!network || !submitted.txHash || !/^(?:0x)?[a-f0-9]{64}$/i.test(submitted.txHash)))
    ) {
      await store.updateWalletApprovalSessionExecution(
        intentId,
        { status: 'unverified', failedAt: now.toISOString() },
        record.executionResult
      );
      return Response.json(
        { ok: false, code: 'UNVERIFIED_SUBMISSION', error: 'Unverified transaction response.' },
        { status: 502 }
      );
    }
    const secret = continuationSecret(env);
    const sealed =
      remaining?.length &&
      secret &&
      (submitted.status === 'submitted' || submitted.status === 'confirmed')
        ? await sealAssertions(secret, prepared.intentHash + ':' + submitted.txHash, remaining)
        : undefined;
    const state = {
      status: submitted.status === 'failed' ? 'failed' : 'submitted',
      network: submitted.network,
      txHash: submitted.txHash,
      submission: submitted,
      ...(stepSubmissions ? { stepSubmissions } : {}),
      ...(complianceScreening ? { complianceScreening } : {}),
      ...(sealed ? { sealed } : {}),
      broadcast: record.executionResult?.['broadcast'],
    };
    const pending = await store.updateWalletApprovalSessionExecution(
      intentId,
      state,
      record.executionResult
    );
    if (!pending)
      return Response.json({ ok: true, status: 'processing', intentId }, { status: 202 });
    const pendingSession = { ...session, record: pending };
    const early =
      submitted.status === 'submitted' && network
        ? await store.getChainReceipt(network, submitted.txHash)
        : null;
    const activeReceipt = early && !(await store.isWalletCashflowRemoved(early)) ? early : null;
    if (submitted.status === 'failed' || activeReceipt?.status === 'failed') {
      const failure = { ...submitted, status: 'failed' as const };
      if (
        submitted.status !== 'failed' &&
        !(await store.updateWalletApprovalSessionExecution(
          intentId,
          { ...state, status: 'failed', submission: failure, sealed: undefined },
          pending.executionResult
        ))
      )
        return Response.json({ ok: true, status: 'processing', intentId }, { status: 202 });
      await releaseReservation(store, pendingSession, env);
      return Response.json(
        {
          ok: false,
          code: 'TRANSACTION_FAILED',
          retry: false,
          status: 'failed',
          intentId,
          submission: failure,
        },
        { status: 422 }
      );
    }
    if (submitted.status === 'submitted') {
      const first =
        (await findObservedTransfer(store, pendingSession, submitted.txHash)) ??
        (evm ? null : activeReceipt);
      if (first) {
        return applyReceipt({
          ...input,
          session: pendingSession,
          submitted: {
            ...submitted,
            status: 'confirmed',
            ledgerOrBlock: first.blockOrLedger ?? undefined,
          },
          location: first,
        });
      }
      return Response.json(
        { ok: true, status: 'submitted', intentId, submission: submitted },
        { status: 202 }
      );
    }
    return applyReceipt({
      ...input,
      session: pendingSession,
      submitted,
      location: verifiedLocation ?? input.location,
    });
  }

  async function failApproval(
    store: HarnessStore,
    session: ParsedApprovalSession,
    result: Record<string, unknown>,
    env?: WalletApprovalEnv
  ) {
    const failed = await store.updateWalletApprovalSessionExecution(
      session.record.intentId,
      { ...result, status: 'failed', failedAt: nowFn().toISOString() },
      session.record.executionResult
    );
    if (failed) await releaseReservation(store, session, env);
    return failed;
  }

  async function releaseReservation(
    store: HarnessStore,
    session: ParsedApprovalSession,
    env?: WalletApprovalEnv
  ) {
    if (session.record.sessionKind === 'anchor_cashout') {
      const intent = session.prepared.intent;
      await releaseAnchorWithdrawal({
        store,
        sessionId: intent.beneficiaryId,
        intent,
        now: nowFn(),
      });
    }
    if (session.record.sessionKind === 'transfer')
      await options.merchant?.release({
        record: session.record,
        actionMetadata: session.actionMetadata,
        env,
      });
    if (
      session.record.sessionKind === 'payment_request' &&
      session.actionMetadata?.['mode'] === 'pay'
    ) {
      const requestId = readNonEmptyString(session.actionMetadata['requestId']);
      if (requestId && session.record.consumedAt)
        await store.updateClaimablePaymentLinkStatus(requestId, {
          expectedPaymentReservation: {
            customerId: session.record.customerId,
            reservedAt: session.record.consumedAt,
          },
          status: 'open',
          claimedByCustomerId: null,
        });
    }
  }

  async function applyReceipt(input: PendingReceipt): Promise<Response> {
    const { store, session, submitted, env } = input;
    let location = input.location;
    if (submitted.status !== 'confirmed' && submitted.status !== 'authorized')
      throw new Error('Unconfirmed transaction.');
    const { record, prepared, steps } = session;
    const { intentId } = record;
    const network = toCashflowNetwork(submitted.network);
    const now = nowFn();
    let savings: SavingsReceipt | undefined;
    const savingsAction =
      record.sessionKind === 'yield_deposit' || record.sessionKind === 'yield_withdraw';
    if (savingsAction) {
      if (!submitted.txHash || !network) throw new Error('SAVINGS_RECEIPT_REQUIRED');
      const observed = await savingsReceipt(
        store,
        session,
        submitted.txHash,
        location?.blockOrLedger ?? submitted.ledgerOrBlock,
        savingsSettings(env, options.fetchImpl)
      );
      if (observed) {
        savings = observed.savings;
        location = {
          network,
          txHash: submitted.txHash,
          blockOrLedger: observed.ledger ?? null,
          blockHash: observed.blockHash ?? location?.blockHash,
          logIndex: observed.logIndex ?? location?.logIndex,
        };
      }
    }
    if (
      submitted.txHash &&
      network &&
      (await store.isWalletCashflowRemoved({
        network,
        txHash: submitted.txHash,
        logIndex: location?.logIndex,
        blockHash: location?.blockHash,
        blockOrLedger: location?.blockOrLedger ?? submitted.ledgerOrBlock,
      }))
    ) {
      await store.updateWalletApprovalSessionExecution(
        intentId,
        {
          ...record.executionResult,
          status: 'reversed',
          beforeRemoval:
            record.executionResult?.['beforeRemoval'] ?? record.executionResult?.['status'],
          reversedAt: now.toISOString(),
        },
        record.executionResult,
        await paymentReceiptTransition(store, record, 'reversed', now)
      );
      return Response.json({ ok: false, status: 'reversed', intentId }, { status: 409 });
    }
    if (savingsAction && !savings)
      return Response.json(
        {
          ok: true,
          status: 'submitted',
          intentId,
          submission: { ...submitted, status: 'submitted' },
        },
        { status: 202 }
      );
    const stepSubmissions = input.stepSubmissions?.map((step, i) =>
      i === input.stepSubmissions!.length - 1
        ? { ...step, status: 'confirmed' as const, ledger: submitted.ledgerOrBlock ?? step.ledger }
        : step
    );
    const next = stepSubmissions?.length ?? 0;
    const claim = {
      ...record.executionResult,
      submission: submitted,
      stepSubmissions,
      status: 'applying',
      projectionId: crypto.randomUUID(),
      beforeRemoval: undefined,
      reversedAt: undefined,
      startedAt: now.toISOString(),
      blockOrLedger: location?.blockOrLedger ?? submitted.ledgerOrBlock,
      blockHash: location?.blockHash,
      logIndex: location?.logIndex,
    };
    const locked = await store.updateWalletApprovalSessionExecution(
      intentId,
      claim,
      record.executionResult,
      record.executionResult?.['status'] === 'reversed'
        ? await paymentReceiptTransition(store, record, 'paid', now)
        : undefined
    );
    if (!locked)
      return Response.json({ ok: true, status: 'processing', intentId }, { status: 202 });
    try {
      if (next < steps.length) {
        const secret = continuationSecret(env);
        const sealed = record.executionResult?.['sealed'];
        const remaining =
          input.remaining ??
          (secret && typeof sealed === 'string'
            ? await openAssertions(
                secret,
                prepared.intentHash +
                  ':' +
                  (record.executionResult?.['sealBinding'] ?? submitted.txHash),
                sealed
              )
            : undefined);
        const wallet = await store.getCustomerWallet(record.customerId);
        const staleSwap =
          steps[next]?.kind === 'cctp_deposit_for_burn' &&
          (!wallet ||
            !session.conversionMetadata ||
            wallet.workspaceId !== record.workspaceId ||
            !(await matchesSwapApproval(wallet, prepared, steps, session.conversionMetadata).catch(
              () => false
            )) ||
            !(await recheckSwap(session.conversionMetadata, env)));
        if (!remaining?.length || nowFn().toISOString() >= record.expiresAt || staleSwap) {
          await store.updateWalletApprovalSessionExecution(
            intentId,
            { ...claim, status: 'reauthorization_required', sealed: undefined },
            locked.executionResult
          );
          return Response.json(
            { ok: false, code: 'REAUTHORIZATION_REQUIRED', intentId },
            { status: 409 }
          );
        }
        const stellar = resolveStellarAdapter(env);
        const passkey = await hydrateCustomerPasskey({
          wallet,
          stellarAdapter: stellar,
          evmAdapter: resolveEvmAdapter(env),
          targetAddress: prepared.intent.walletAddress,
          family: 'stellar',
          network: prepared.intent.network,
          fallbackRpId: resolveRpId(env),
        });
        if (!isStellarWalletAdapter(stellar) || !passkey) throw new Error('Passkey unavailable.');
        return await submitStellar({
          store,
          env,
          session: { ...session, record: locked },
          stepSubmissions,
          stellar,
          passkey,
          complianceScreening: input.complianceScreening,
          remaining: remaining.slice(1),
          proof: {
            ...remaining[0]!,
            expectedOrigin: resolveOrigin(env),
            expectedRpId: resolveRpId(env),
          },
        });
      }
      return await finishApproval({
        store,
        session: { ...session, record: locked },
        submitted:
          submitted.status === 'authorized' ? submitted : { ...submitted, status: 'confirmed' },
        now,
        env,
        stepSubmissions,
        complianceScreening: input.complianceScreening,
        savings,
        location,
      });
    } catch (error) {
      await store.updateWalletApprovalSessionExecution(
        intentId,
        { ...claim, status: 'retry_projection' },
        locked.executionResult
      );
      throw error;
    }
  }

  async function currentReceipt(store: HarnessStore, event: FinalityEvent) {
    if (!event.blockOrLedger) throw new Error('RECEIPT_LOCATION_REQUIRED');
    if (await store.isWalletCashflowRemoved(event)) return;
    await store.recordChainReceipt(
      {
        network: event.network,
        txHash: event.txHash,
        status: event.status,
        blockOrLedger: event.blockOrLedger,
        blockHash: event.blockHash ?? null,
      },
      event.stellarProof && { ...event.stellarProof, relayTransactionId: event.relayTransactionId }
    );
    const latest = await store.getChainReceipt(event.network, event.txHash);
    if (
      !latest ||
      latest.status !== event.status ||
      latest.blockOrLedger !== event.blockOrLedger ||
      (event.blockHash && latest.blockHash !== event.blockHash)
    )
      return false;
    return true;
  }

  async function bindStellarReceipt(
    store: HarnessStore,
    event: FinalityEvent,
    env?: WalletApprovalEnv,
    transfer?: ConfirmedWalletTransfer
  ) {
    const { network } = event;
    if (network !== 'stellar-mainnet' && network !== 'stellar-testnet') return;
    const match = await matchUnconfirmedBroadcast({
      store,
      event,
      senderAddress: transfer?.senderAddress ?? undefined,
      horizonUrl: env?.STELLAR_HORIZON_URL,
      fetchImpl: options.fetchImpl,
    });
    if (!match) return;
    const { record, proof } = match;
    const state = record.executionResult;
    if (!state || !record.consumedAt) return;
    if (
      transfer &&
      !event.stellarProof &&
      !(await currentReceipt(store, { ...event, stellarProof: proof }))
    )
      return;
    const txHash = event.txHash.toLowerCase();
    const inner = state['txHash'];
    if (typeof inner === 'string') {
      if (event.status !== 'confirmed') return;
      if (
        state['status'] === 'deploying' &&
        record.sessionKind === 'onboarding' &&
        isRecord(state['deployment'])
      )
        return store.updateWalletApprovalSessionExecution(
          record.intentId,
          { ...state, txHash, deployment: { ...state['deployment'], txHash } },
          state
        );
      if (
        state['status'] !== 'submitted' ||
        !isRecord(state['submission']) ||
        state['submission']['txHash'] !== inner
      )
        return;
      const session = parseStoredApprovalSession(record);
      if (
        !session ||
        session.prepared.intent.network !== network ||
        (transfer && !transferMatchesApproval(session, transfer))
      )
        return;
      const explorerUrl = getStellarNetworkContracts(network).explorerTxBaseUrl + txHash;
      const steps = state['stepSubmissions'] as ApprovalStepReceipt[] | undefined;
      return store.updateWalletApprovalSessionExecution(
        record.intentId,
        {
          ...state,
          txHash,
          submission: { ...state['submission'], txHash, explorerUrl },
          stepSubmissions: steps?.map((step) =>
            step.txHash === inner ? { ...step, txHash, explorerUrl } : step
          ),
          sealBinding: state['sealBinding'] ?? inner,
        },
        state
      );
    }
    if (typeof state['invocationHash'] !== 'string' || typeof state['startedAt'] !== 'string')
      return;
    if (record.sessionKind === 'onboarding') {
      return store.updateWalletApprovalSessionExecution(
        record.intentId,
        {
          ...state,
          txHash,
          status: 'deploying',
          deployment: { txHash, status: 'submitted', deployed: false },
        },
        state
      );
    }
    const session = parseStoredApprovalSession(record);
    if (
      !session ||
      session.prepared.intent.network !== network ||
      session.prepared.intent.walletAddress !== state['walletAddress'] ||
      (transfer && !transferMatchesApproval(session, transfer))
    )
      return;
    const { intentHash } = session.prepared;
    const submission: SubmittedTransactionResult = {
      intentId: record.intentId,
      intentHash,
      network,
      txHash,
      status: 'submitted',
      submittedAt: state['startedAt'],
      explorerUrl: getStellarNetworkContracts(network).explorerTxBaseUrl + txHash,
    };
    const signCount = typeof state['signCount'] === 'number' ? state['signCount'] : undefined;
    const previous = state['stepSubmissions'] as ApprovalStepReceipt[] | undefined;
    const stepSubmissions = withStepReceipt(session, submission, previous, signCount);
    if (signCount && typeof state['credentialId'] === 'string')
      await store.updateCustomerWalletPasskeyCounter(
        record.customerId,
        signCount,
        state['credentialId']
      );
    return store.updateWalletApprovalSessionExecution(
      record.intentId,
      {
        status: 'submitted',
        network,
        txHash,
        submission,
        stepSubmissions,
        complianceScreening: state['complianceScreening'],
        sealed: state['sealed'],
        sealBinding: state['invocationHash'],
        broadcast: state['broadcast'],
      },
      state
    );
  }

  async function refreshApproval(
    store: HarnessStore,
    session: ParsedApprovalSession,
    location: WalletTransferRemoval,
    env?: WalletApprovalEnv,
    transfer?: ConfirmedWalletTransfer
  ) {
    const { record } = session;
    const state = record.executionResult;
    if (!state || !isRecord(state['submission'])) return;
    const submission = state['submission'];
    const prior = readNonEmptyString(state['txHash']);
    if (!prior || prior !== submission['txHash'] || state['network'] !== location.network) return;
    const reversed = state['status'] === 'reversed';
    const replaced = prior.toLowerCase() !== location.txHash.toLowerCase();
    const payment =
      isRecord(state['settlement']) &&
      (record.sessionKind === 'transfer' || record.sessionKind === 'payment_request');
    const savingsAction =
      record.sessionKind === 'yield_deposit' || record.sessionKind === 'yield_withdraw';
    const funding = record.sessionKind === 'claimable_link';
    const merchant = record.sessionKind === 'transfer' && !payment;
    if (
      replaced &&
      (!reversed ||
        !(payment || savingsAction || funding || merchant) ||
        state['beforeRemoval'] !== 'approved' ||
        !record.consumedAt ||
        submission['status'] !== 'confirmed' ||
        submission['network'] !== location.network ||
        submission['intentHash'] !== session.prepared.intentHash ||
        submission['intentId'] !== record.intentId)
    )
      return;
    const evidence =
      transfer ?? (await findObservedTransfer(store, session, location.txHash, location));
    const receipt =
      (evidence || payment) && (await approvalReceiptLocation(store, record, evidence ?? location));
    if (!receipt) {
      if (!reversed && matchingReceiptLocation(record, location)) {
        if (!transfer && evidence) {
          if (merchant) await options.merchant?.onTransfer(evidence, env);
          if (funding) {
            const link = await settleClaim(
              store,
              { ...location, status: 'confirmed', transfer: evidence },
              nowFn()
            );
            if (link?.status === 'funded') await scheduleClaimReturn(env, link);
          }
        }
        await notifyApproval(store, session, env);
      }
      return;
    }
    if (await store.isWalletCashflowRemoved(receipt)) return;
    const now = nowFn();
    const savings =
      evidence && savingsAction
        ? { amountMinor: evidence.amountMinor, amountDisplayCents: evidence.amountDisplayCents }
        : undefined;
    if (savings) await recordSavingsReceipt(store, session, savings, receipt, now);
    const { txHash, network } = receipt;
    let effect: ApprovalReceiptEffect | undefined =
      reversed && payment ? await paymentReceiptTransition(store, record, 'paid', now) : undefined;
    let replacement: Record<string, unknown> | undefined;
    if (merchant && replaced) {
      if (!evidence) return;
      effect =
        (await options.merchant?.replacement({
          record,
          intent: session.prepared.intent,
          actionMetadata: session.actionMetadata,
          priorTxHash: prior,
          transfer: evidence,
          env,
        })) ?? undefined;
      if (!effect) return;
    }
    if (funding && replaced) {
      const held = state['claimableLink'];
      if (!evidence || !isRecord(held) || typeof held['id'] !== 'string') return;
      effect =
        (await fundingReplacement(store, record, held['id'], prior, evidence, now)) ?? undefined;
      if (!effect) return;
      replacement = { claimableLink: restoredFundingLink(effect) };
    }
    if (payment) {
      let settlement = await store.getRemittanceSettlement(
        await approvalSettlementId(record.intentId)
      );
      if (!settlement) throw new Error('SETTLEMENT_MISSING');
      if (replaced) {
        if (
          !effect ||
          !('settlementId' in effect) ||
          settlement.walletTxHash !== prior ||
          settlement.status !== 'reversed' ||
          (network !== 'stellar-testnet' && network !== 'stellar-mainnet')
        )
          return;
        effect = { ...effect, priorTxHash: prior, txHash };
        settlement = {
          ...settlement,
          walletTxHash: txHash,
          providerReference: txHash,
          status: 'paid',
          errorCode: null,
          updatedAt: now.toISOString(),
        };
        const link = state['claimableLink'];
        replacement = {
          settlement,
          ...(isRecord(link) && link['claimTxHash'] === prior
            ? { claimableLink: { ...link, claimTxHash: txHash, updatedAt: now.toISOString() } }
            : {}),
        };
      }
      await recordPaymentCashflow({
        store,
        session,
        settlement,
        location: receipt,
        occurredAtMs: evidence?.occurredAtMs ?? Date.parse(settlement.createdAt),
        now,
      });
    }
    if (await store.isWalletCashflowRemoved(receipt)) return;
    const explorer =
      replaced && (network === 'stellar-testnet' || network === 'stellar-mainnet')
        ? { explorerUrl: getStellarNetworkContracts(network).explorerTxBaseUrl + txHash }
        : {};
    const steps = state['stepSubmissions'] as ApprovalStepReceipt[] | undefined;
    const restored = await store.updateWalletApprovalSessionExecution(
      record.intentId,
      {
        ...state,
        ...receipt,
        ...replacement,
        ...(savings ? { savings } : {}),
        submission: {
          ...submission,
          txHash,
          ...explorer,
          ledgerOrBlock: receipt.blockOrLedger ?? undefined,
        },
        stepSubmissions: steps?.map((step) =>
          step.txHash === prior
            ? { ...step, txHash, ...explorer, ledger: receipt.blockOrLedger ?? undefined }
            : step
        ),
        status: 'approved',
        beforeRemoval: undefined,
        reversedAt: undefined,
      },
      state,
      effect
    );
    if (!restored) return;
    if (await store.isWalletCashflowRemoved(receipt)) return onTransferRemoval(receipt, env);
    if (effect && 'kind' in effect) {
      if (effect.kind === 'merchant') await options.merchant?.onTransfer(effect.transfer, env);
      else {
        const link = restoredFundingLink(effect);
        await recordClaimFunding(store, link, effect.transfer, now);
        if (link.status === 'funded') await scheduleClaimReturn(env, link);
      }
    }
    await notifyApproval(store, { ...session, record: restored }, env);
  }

  async function restoreStellarReceipts(
    store: HarnessStore,
    event: WalletTransferRemoval,
    env?: WalletApprovalEnv
  ) {
    const replacement = await stellarReplacement(store, event);
    if (!replacement) return;
    const { receipt, prior } = replacement;
    if (
      (await store.listWalletApprovalSessionsByTransaction(receipt.network, receipt.txHash)).length
    )
      return;
    for (const txHash of prior) {
      const owners = await store.listWalletApprovalSessionsByTransaction(receipt.network, txHash);
      if (!owners.length) {
        await settleClaim(store, { ...receipt, status: 'confirmed', priorTxHash: txHash }, nowFn());
        continue;
      }
      if (owners.length !== 1) continue;
      for (const record of owners) {
        const state = record.executionResult;
        if (state?.['status'] !== 'reversed' || !record.consumedAt) continue;
        if (record.sessionKind === 'onboarding')
          await projectDeployment(store, record, receipt, 'confirmed', nowFn());
        else if (
          record.sessionKind === 'transfer' ||
          record.sessionKind === 'payment_request' ||
          record.sessionKind === 'claimable_link' ||
          record.sessionKind === 'yield_deposit' ||
          record.sessionKind === 'yield_withdraw'
        ) {
          const session = parseStoredApprovalSession(record);
          if (session) await refreshApproval(store, session, receipt, env);
        }
      }
    }
  }

  async function onTransactionFinality(
    event: FinalityEvent,
    env?: WalletApprovalEnv,
    transfer?: ConfirmedWalletTransfer
  ) {
    const store = await resolveStore(env);
    if (
      event.envelopeXdr &&
      (event.network === 'stellar-testnet' || event.network === 'stellar-mainnet')
    ) {
      const stellarProof = stellarEnvelopeDetails(event.network, event.txHash, event.envelopeXdr);
      if (!stellarProof) return;
      event = { ...event, stellarProof };
    }
    if (!transfer && !(await currentReceipt(store, event))) return;
    if (event.status === 'confirmed')
      await restoreStellarReceipts(store, { network: event.network, txHash: event.txHash }, env);
    const funding = await settleClaim(
      store,
      { ...event, transfer, innerHash: event.stellarProof?.innerHash },
      nowFn(),
      (link) => scheduleClaimReturn(env, link, event.txHash)
    );
    if (funding) await scheduleClaimReturn(env, funding);
    let matched = await store.listWalletApprovalSessionsByTransaction(event.network, event.txHash);
    if (
      !matched.length &&
      (event.stellarProof || transfer) &&
      event.network.startsWith('stellar-')
    ) {
      const bound = await bindStellarReceipt(store, event, env, transfer);
      if (bound) matched = [bound];
      else if (bound === null) {
        matched = await store.listWalletApprovalSessionsByTransaction(event.network, event.txHash);
        if (!matched.length) throw new HTTPException(503, { message: 'STELLAR_RECEIPT_RACE' });
      }
    }
    for (const record of matched) {
      const state = record.executionResult;
      if (
        record.sessionKind === 'onboarding' &&
        (state?.['status'] === 'completed' || state?.['status'] === 'reversed') &&
        event.status === 'confirmed' &&
        !transfer
      ) {
        await projectDeployment(store, record, event, 'confirmed', nowFn());
        continue;
      }
      if (
        record.sessionKind === 'onboarding' &&
        state?.['status'] === 'deploying' &&
        !event.projectionOnly &&
        record.consumedAt
      ) {
        if (event.status === 'failed')
          await store.updateWalletApprovalSessionExecution(
            record.intentId,
            { status: 'deploy_failed', network: event.network, txHash: event.txHash },
            state
          );
        else if (!(await store.isWalletCashflowRemoved(event)))
          await completeRegistration(store, record, env, event);
        continue;
      }
      const session = parseStoredApprovalSession(record);
      if (!session || !state || !record.consumedAt || !isRecord(state['submission'])) continue;
      if (conversionOwnsReceipt(record)) continue;
      const submission = state['submission'] as unknown as SubmittedTransactionResult;
      if (
        submission.intentId !== record.intentId ||
        submission.intentHash !== session.prepared.intentHash ||
        submission.network !== event.network ||
        submission.txHash?.toLowerCase() !== event.txHash.toLowerCase()
      )
        continue;
      if (session.prepared.intent.family === 'evm' && !transfer && event.status === 'confirmed')
        continue;
      if (transfer && !transferMatchesApproval(session, transfer)) continue;
      const location: WalletTransferRemoval = {
        network: event.network,
        txHash: event.txHash,
        blockOrLedger: event.blockOrLedger,
        blockHash: event.blockHash,
        logIndex: transfer?.logIndex,
      };
      if (event.status === 'failed') {
        if (
          (state['status'] === 'failed' && submission.status === 'failed') ||
          (state['status'] === 'submitted' &&
            (await store.updateWalletApprovalSessionExecution(
              record.intentId,
              {
                ...state,
                status: 'failed',
                sealed: undefined,
                submission: { ...submission, status: 'failed' },
              },
              state
            )))
        )
          await releaseReservation(store, session, env);
        continue;
      }
      if (await store.isWalletCashflowRemoved(location)) continue;
      const reversed = state['status'] === 'reversed';
      const phase = reversed ? state['beforeRemoval'] : state['status'];
      if (phase === 'awaiting_conversion' && isRecord(state['fxConversion'])) {
        const source = transfer && (await approvalReceiptLocation(store, record, transfer));
        if (source)
          await store.updateWalletApprovalSessionExecution(
            record.intentId,
            {
              ...state,
              ...source,
              status: 'awaiting_conversion',
              beforeRemoval: undefined,
              reversedAt: undefined,
            },
            state
          );
        continue;
      }
      if (phase === 'approved') {
        await refreshApproval(store, session, location, env, transfer);
        continue;
      }
      if (
        !['submitted', 'retry_projection', 'applying', 'awaiting_conversion'].includes(
          String(phase)
        )
      )
        continue;
      const steps = state['stepSubmissions'] as ApprovalStepReceipt[] | undefined;
      if (
        event.projectionOnly &&
        ((steps?.length ?? 0) < session.steps.length ||
          (record.sessionKind !== 'transfer' && record.sessionKind !== 'payment_request'))
      )
        continue;
      if (
        phase === 'applying' &&
        !state['projectionId'] &&
        (steps?.length ?? 0) < session.steps.length
      ) {
        await store.updateWalletApprovalSessionExecution(
          record.intentId,
          { ...state, status: 'broadcast_uncertain', sealed: undefined },
          state
        );
        continue;
      }
      const observed = reversed ? location : matchingReceiptLocation(record, location);
      if (!observed) continue;
      await applyReceipt({
        store,
        env,
        session,
        location: observed,
        submitted: {
          ...submission,
          status: 'confirmed',
          ledgerOrBlock: observed.blockOrLedger ?? undefined,
        },
        stepSubmissions: steps,
        complianceScreening: state['complianceScreening'] as
          | DiditTransactionScreeningResult
          | undefined,
      });
    }
  }

  async function onConfirmedTransfer(event: ConfirmedWalletTransfer, env?: WalletApprovalEnv) {
    await onTransactionFinality(
      {
        ...event,
        status: 'confirmed',
        blockOrLedger: event.blockOrLedger ?? undefined,
        blockHash: event.blockHash ?? undefined,
      },
      env,
      event
    );
  }

  async function onTransferRemoval(event: WalletTransferRemoval, env?: WalletApprovalEnv) {
    const store = await resolveStore(env);
    await options.merchant?.onRemoval(event, env);
    await reverseClaim(store, event, nowFn());
    for (const record of await store.listWalletApprovalSessionsByTransaction(
      event.network,
      event.txHash
    )) {
      const state = record.executionResult;
      if (record.sessionKind === 'onboarding') {
        await projectDeployment(store, record, event, 'removed', nowFn());
        continue;
      }
      if (
        !state ||
        conversionOwnsReceipt(record) ||
        (state['status'] === 'awaiting_conversion' &&
          (event.logIndex === undefined || event.logIndex !== state['logIndex'])) ||
        !['submitted', 'applying', 'approved', 'awaiting_conversion', 'retry_projection'].includes(
          String(state['status'])
        ) ||
        !(await isApprovalReceiptRemoved(store, record, event))
      )
        continue;
      const now = nowFn();
      await store.updateWalletApprovalSessionExecution(
        record.intentId,
        {
          ...state,
          status: 'reversed',
          beforeRemoval: state['status'],
          reversedAt: now.toISOString(),
        },
        state,
        await paymentReceiptTransition(store, record, 'reversed', now)
      );
    }
    await restoreStellarReceipts(store, event, env);
  }

  /**
   * Files a result that this server asked for exactly like one that an event reported. Whoever was
   * paid hears about it from the transfers in the transaction.
   */
  async function fileOutcome(
    sent: SentPayment,
    outcome: Extract<StellarOutcome, { kind: 'included' }>,
    env?: WalletApprovalEnv
  ) {
    const { status, ledger: blockOrLedger, transaction } = outcome;
    const { network, txHash, relayTransactionId } = sent;
    await onTransactionFinality(
      status === 'failed' && txHash
        ? { network, status, blockOrLedger, txHash }
        : {
            network,
            status,
            blockOrLedger,
            txHash: outcome.txHash,
            envelopeXdr: outcome.envelopeXdr,
            relayTransactionId,
          },
      env
    );
    if (status === 'confirmed') await options.onTransaction?.(transaction, env);
  }

  /** A payment can be over before its transfers are filed, or before a message could go out. */
  async function checkSettled(sent: SentPayment, env?: WalletApprovalEnv) {
    const outcome = await readOutcome(sent, env, options.fetchImpl);
    if (outcome.kind !== 'included') return sent.broadcast.startedAt;
    await fileOutcome(sent, outcome, env);
    return null;
  }

  async function accountExists(
    { network }: SentPayment,
    record: WalletApprovalSessionRecord,
    env?: WalletApprovalEnv
  ) {
    const adapter = resolveStellarAdapter(env);
    const profile = record.executionResult?.['profile'];
    if (!isStellarWalletAdapter(adapter) || !isRecord(profile)) return false;
    const contractAddress = String(profile['stellarAddress']);
    const found = await adapter.inspectContractInstance({ network, contractAddress });
    return found.isApprovedOzV080;
  }

  async function checkApproval(store: HarnessStore, id: string, env?: WalletApprovalEnv) {
    const record = await store.getWalletApprovalSession(id);
    if (!record?.consumedAt) return;
    const state = record.executionResult;
    const onboarding = record.sessionKind === 'onboarding';
    const session = onboarding ? null : parseStoredApprovalSession(record);
    if (session && state?.['status'] === 'failed') await releaseReservation(store, session, env);
    const open = openApproval(record);
    if (session && session.prepared.intent.family !== 'stellar') return null;
    const settled = settledApproval(record);
    if (settled) return checkSettled(settled, env);
    if (!open) return null;

    const abandon = async (code: 'NOT_SENT' | 'NOT_INCLUDED') => {
      if (session) await failApproval(store, session, { ...state, code, sealed: undefined }, env);
      else if (onboarding)
        await store.updateWalletApprovalSessionExecution(
          id,
          { status: 'deploy_failed', code, network: state?.['network'], txHash: state?.['txHash'] },
          state
        );
    };
    const { sent, busySince, startedAt } = open;
    const age = (since: string) => nowFn().getTime() - Date.parse(since);
    if (!busySince || age(busySince) > STALLED_AFTER_MS) {
      const outcome = sent && (await readOutcome(sent, env, options.fetchImpl));
      if (!outcome) await abandon('NOT_SENT');
      else if (outcome.kind === 'included') await fileOutcome(sent, outcome, env);
      else if (outcome.kind === 'impossible') await abandon('NOT_INCLUDED');
      else if (onboarding && age(startedAt) > CREATION_ENDS_AFTER_MS) {
        if (await accountExists(sent, record, env)) await completeRegistration(store, record, env);
        else await abandon('NOT_INCLUDED');
      }
    }
    const next = await store.getWalletApprovalSession(id);
    return (next && openApproval(next)?.startedAt) ?? null;
  }

  async function checkClaim(store: HarnessStore, id: string, env?: WalletApprovalEnv) {
    const link = await store.getClaimablePaymentLink(id);
    if (link?.status === 'funded') return;
    const network = link && (await store.getCustomerWallet(link.senderCustomerId))?.stellarNetwork;
    if (!link?.claimTxHash || (network !== 'stellar-testnet' && network !== 'stellar-mainnet'))
      return null;
    const { claimTxHash: txHash, updatedAt: startedAt } = link;
    if (link.status !== 'redeeming' && link.status !== 'returning')
      return checkSettled({ network, txHash, broadcast: { startedAt } }, env);
    const maxTime = Math.floor(Date.parse(startedAt) / 1000) + STELLAR_ENVELOPE_SECONDS;
    const sent: SentPayment = { network, txHash, broadcast: { startedAt, maxTime } };
    const outcome = await readOutcome(sent, env, options.fetchImpl);
    if (outcome.kind === 'included') await fileOutcome(sent, outcome, env);
    if (outcome.kind === 'impossible')
      await settleClaim(store, { network, txHash, status: 'failed' }, nowFn(), (held) =>
        scheduleClaimReturn(env, held, txHash)
      );
    const next = await store.getClaimablePaymentLink(id);
    return next?.status === link.status ? startedAt : null;
  }

  /**
   * The safety net under the event feed. It never sends anything a second time. It asks the network
   * what became of what was sent, and files the answer through `onTransactionFinality`.
   */
  async function checkPayment(payment: WatchedPayment, armedAt: number, env?: WalletApprovalEnv) {
    const store = await resolveStore(env);
    const check = payment.kind === 'claim' ? checkClaim : checkApproval;
    const since = await check(store, payment.id, env);
    if (since === undefined) return nowFn().getTime() - armedAt < STALLED_AFTER_MS ? armedAt : null;
    return since === null ? null : Date.parse(since);
  }

  async function onConversionReceipt(
    input: ConversionReceipt,
    reversed: boolean,
    env?: WalletApprovalEnv
  ) {
    const { conversion, asset, network, txHash, amount } = input;
    const intentId = conversion.authorizationRef;
    if (!intentId) return;
    const store = await resolveStore(env);
    const record = await store.getWalletApprovalSession(intentId);
    const session = record && parseStoredApprovalSession(record);
    const result = record?.executionResult;
    if (
      !record?.consumedAt ||
      !session ||
      !result ||
      record.sessionKind !== 'cctp_convert' ||
      conversion.idempotencyKey !== 'conv_' + intentId ||
      !sameAddress(session.prepared.intent.walletAddress, conversion.stellarWalletAddress) ||
      !sameAddress(session.conversionMetadata?.arcWalletAddress, conversion.arcWalletAddress) ||
      conversion.toAsset !== asset ||
      (!reversed &&
        (!conversion.proofs?.debit || !conversion.proofs.credit || !conversion.proofs.mint)) ||
      session.conversionMetadata?.toAsset !== asset ||
      session.conversionMetadata.settlementNetwork !== network ||
      !conversion.approvedTerms ||
      conversion.status !== (reversed ? 'reversed' : 'completed') ||
      conversion.fxTxHash?.toLowerCase() !== txHash.toLowerCase() ||
      (await swapNonce(intentId, conversion.approvedTerms)) !== session.prepared.intent.nonce ||
      compareDecimalStrings(amount, session.conversionMetadata.minReceiveAmount) < 0 ||
      String(result['txHash']).toLowerCase() !== conversion.sourceBurnTxHash?.toLowerCase()
    ) {
      throw new Error('FX_APPROVAL_MISMATCH');
    }
    const now = nowFn();
    const status = reversed ? 'reversed' : 'approved';
    const previousFx = result['fxConversion'];
    const restored = result['status'] === 'reversed' && !reversed;
    if (
      restored &&
      (!isRecord(previousFx) ||
        previousFx['status'] !== 'reversed' ||
        previousFx['conversionId'] !== conversion.conversionId ||
        previousFx['txHash'] !== txHash ||
        previousFx['actualReceivedAmount'] !== amount)
    )
      return;
    const { toCurrency: currency, toDecimals: decimals } = session.conversionMetadata;
    const units = decimalToMinorUnits(amount, decimals);
    if (!units) throw new Error('INVALID_SETTLEMENT_AMOUNT');
    const amountDisplayCents = minorToDisplayCents(units.toString(), decimals);
    const fxConversion = {
      conversionId: conversion.conversionId,
      status: conversion.status,
      actualReceivedAmount: amount,
      toAsset: asset,
      txHash,
      network,
    };
    await store.recordAuditEvent({
      idempotencyKey: conversion.conversionId,
      workspaceId: record.workspaceId,
      actorUserId: record.customerId,
      category: 'wallet_approval',
      action: reversed
        ? 'approval.cctp_convert.reversed'
        : SESSION_KIND_CONFIG.cctp_convert.auditAction,
      targetType: 'wallet_approval_session',
      targetId: intentId,
      metadata: {
        approvalId: record.approvalId,
        intentHash: session.prepared.intentHash,
        conversionId: conversion.conversionId,
        sourceTxHash: conversion.sourceBurnTxHash,
        txHash,
      },
    });
    if (!reversed && record.approvalId) {
      await store.decideApproval({
        approvalId: record.approvalId,
        actorUserId: record.customerId,
        workspaceId: record.workspaceId,
        decision: 'approved',
      });
    }
    if (
      result['status'] === status &&
      isRecord(result['fxConversion']) &&
      result['fxConversion']['status'] === conversion.status
    )
      return;
    const applied = await store.updateWalletApprovalSessionExecution(
      intentId,
      { ...result, status, fxConversion, decidedAt: now.toISOString() },
      result
    );
    if (!applied) throw new Error('CONVERSION_RECEIPT_CONFLICT');
    if (reversed || restored) return;
    const config = resolveWhatsAppConfig(env);
    if (!config || !record.channelThreadId) return;
    const locale = resolveActiveLocale({ sessionLocale: record.locale, fallback: 'es' });
    const from = formatCents(
      session.prepared.intent.displayAmountCents,
      session.prepared.intent.displayCurrency
    );
    const to = formatCents(amountDisplayCents, currency);
    const body = t(locale.messages.approval.receiptConfirmedFx, {
      summary:
        waBold(isolateLtr(from, locale.language)) + ' → ' + waBold(isolateLtr(to, locale.language)),
    });
    assertFiatCustomerCopy(body);
    await sendApprovalNotice(
      store,
      env,
      applied,
      record.channelThreadId,
      formatWhatsAppMarkdown(body),
      config
    );
  }

  async function sendApprovalNotice(
    store: HarnessStore,
    env: WalletApprovalEnv | undefined,
    record: WalletApprovalSessionRecord,
    to: string,
    body: string,
    config: ChannelAdapterConfig
  ) {
    const { intentId, executionResult: state } = record;
    if (!state) return;
    const owner = await store.getCustomerWallet(record.customerId);
    if (!owner || owner.workspaceId !== record.workspaceId) return;
    const channel =
      record.sessionKind === 'onboarding' && owner.whatsappUserId === to
        ? {
            kind: 'chat' as const,
            to,
            locale: resolveLanguageCode(owner.locale, 'es'),
            consented: false,
          }
        : await receiptChannel(store, owner, to, nowFn(), record.consumedAt ?? undefined);
    if (!channel) {
      await store.updateWalletApprovalSessionExecution(
        intentId,
        { ...state, whatsappReceipt: { skipped: true } },
        state
      );
      return;
    }
    const attemptId = crypto.randomUUID();
    const callbackData = await receiptCallback(
      continuationSecret(env),
      config.whatsappPhoneNumberId,
      to,
      { kind: 'approval', id: intentId, attempt: attemptId }
    );
    const claimed = await store.updateWalletApprovalSessionExecution(
      intentId,
      { ...state, whatsappReceipt: { ok: false, attemptId } },
      state
    );
    if (!claimed) return;
    const result = await sendWhatsAppReceiptImpl(
      { to, body, config, callbackData, fetchImpl: options.fetchImpl },
      channel,
      record.sessionKind === 'onboarding' ? undefined : env?.WHATSAPP_ACTIVITY_TEMPLATE
    );
    const whatsappReceipt = {
      ok: result.ok,
      attemptId,
      status: result.status,
      ...(result.ok && result.messageId
        ? { messageHash: await hashSecretToken(result.messageId) }
        : {}),
      ...(!result.ok && result.error === 'RECEIPT_DELIVERY_RETRYABLE' ? { pending: true } : {}),
    };
    const latest = (await store.getWalletApprovalSession(intentId))?.executionResult;
    const attempt = latest?.['whatsappReceipt'];
    const current = isRecord(attempt) && attempt['attemptId'] === attemptId;
    if (latest && current && !attempt['delivery'])
      await store.updateWalletApprovalSessionExecution(
        intentId,
        { ...latest, whatsappReceipt },
        latest
      );
    return {
      receipt: { ok: current && attempt['delivery'] ? attempt['ok'] === true : result.ok },
      reversed: latest?.['status'] === 'reversed',
    };
  }

  async function notifyApproval(
    store: HarnessStore,
    session: ParsedApprovalSession,
    env?: WalletApprovalEnv,
    generatedClaimUrl?: string
  ) {
    const { record, prepared } = session;
    const { executionResult: state, sessionKind, channelThreadId } = record;
    const queued = state?.['whatsappReceipt'];
    if (
      !state ||
      state['status'] !== 'approved' ||
      !channelThreadId ||
      !isRecord(queued) ||
      queued['pending'] !== true
    )
      return;
    const waConfig = resolveWhatsAppConfig(env);
    if (!waConfig) return;
    const wallet = await store.getCustomerWallet(record.customerId);
    const {
      savings,
      settlement: persistedSettlement,
      referenceCode,
      onchainPolicy: updatedOnchainPolicy,
      guardian: persistedGuardian,
      sessionDelegation: persistedSessionDelegation,
      claimableLink,
    } = receiptSummary.parse(state);
    if (!generatedClaimUrl && claimableLink && typeof state['wrappedLink'] === 'string') {
      const secret = continuationSecret(env);
      if (!secret) return;
      const link = await store.getClaimablePaymentLink(claimableLink.id);
      if (
        !link ||
        link.senderCustomerId !== record.customerId ||
        link.workspaceId !== record.workspaceId ||
        link.expiresAt <= nowFn().toISOString() ||
        (link.status !== 'open' && link.status !== 'funded')
      )
        return;
      const url = await openValue(
        secret,
        'wallet-link:' + record.customerId + ':' + link.id,
        state['wrappedLink']
      ).catch(() => null);
      if (typeof url !== 'string') return;
      generatedClaimUrl = url;
    }
    const receiptBundle = resolveActiveLocale({
      sessionLocale: record.locale,
      walletLocale: wallet?.locale,
      fallback: 'es',
    });
    const rMsgs = receiptBundle.messages.approval;
    const sMsgs = receiptBundle.messages.stellar;
    const sendLabel = isolateLtr(
      formatCents(
        savings?.amountDisplayCents ?? prepared.intent.displayAmountCents,
        prepared.intent.displayCurrency
      ),
      receiptBundle.language
    );
    const sendBold = waBold(sendLabel);
    const notice = (text: string) => {
      const body = formatWhatsAppMarkdown(sanitizeCustomerWarningText(text));
      assertFiatCustomerCopy(body);
      return sendApprovalNotice(store, env, record, channelThreadId, body, waConfig);
    };
    const split = splitIn(session.actionMetadata);
    if (split) {
      const host = wallet && { ...wallet, locale: receiptBundle.language };
      const table = host && (await options.tableOf?.(host, env));
      return table ? answerHost(table, split.id, notice) : undefined;
    }

    let receiptBody: string;
    if (sessionKind === 'transfer') {
      const receiveCents =
        persistedSettlement?.receiveAmountCents ?? prepared.intent.displayAmountCents;
      const receiveLabel = isolateLtr(
        formatCents(receiveCents, prepared.intent.displayCurrency),
        receiptBundle.language
      );
      const confirmedLine = t(rMsgs.receiptConfirmedTransfer, {
        summary: `${waBold(receiveLabel)} · ${waBold(record.recipientDisplayName)} (${record.bankDisplayName}, ${record.destinationCity})`,
      });
      receiptBody = referenceCode
        ? `${confirmedLine}\n${plainWhatsAppFieldLabel(rMsgs.receiptRefLabel)}: ${waBold(isolateLtr(referenceCode, receiptBundle.language))}`
        : confirmedLine;
    } else if (sessionKind === 'policy_update') {
      const limitCents =
        readNonNegativeInt(updatedOnchainPolicy?.['dailyLimitCents']) ??
        prepared.intent.displayAmountCents;
      const limitCurrency =
        readNonEmptyString(updatedOnchainPolicy?.['currency']) ?? prepared.intent.displayCurrency;
      const limitLabel = isolateLtr(formatCents(limitCents, limitCurrency), receiptBundle.language);
      receiptBody = t(rMsgs.receiptConfirmedAction, {
        summary: t(sMsgs.spendingLimitSummary, { limit: waBold(limitLabel) }),
      });
    } else if (sessionKind === 'guardian_update') {
      receiptBody = t(rMsgs.receiptConfirmedAction, {
        summary: t(sMsgs.guardianAddedSummary, {
          name: waBold(persistedGuardian?.guardianLabel ?? record.recipientDisplayName),
        }),
      });
    } else if (sessionKind === 'yield_deposit' || sessionKind === 'yield_withdraw') {
      receiptBody = t(rMsgs.receiptConfirmedAction, {
        summary: t(
          sessionKind === 'yield_deposit' ? sMsgs.savingsSummary : sMsgs.savingsWithdrawalSummary,
          {
            vault: waBold(record.recipientDisplayName),
            amount: sendBold,
          }
        ),
      });
    } else if (sessionKind === 'claimable_link' || sessionKind === 'payment_request') {
      const linkSummary = generatedClaimUrl
        ? t(sMsgs.paymentLinkCreated, { amount: sendBold, url: generatedClaimUrl })
        : `${sendBold} · ${waBold(record.recipientDisplayName)}`;
      receiptBody = t(rMsgs.receiptConfirmedAction, { summary: linkSummary });
    } else if (sessionKind === 'session_delegation') {
      receiptBody = t(rMsgs.receiptConfirmedAction, {
        summary: waBold(persistedSessionDelegation?.delegateLabel ?? record.recipientDisplayName),
      });
    } else if (sessionKind === 'treasury_transfer') {
      receiptBody = t(rMsgs.receiptConfirmedAction, {
        summary: `${sendBold} · ${waBold(record.recipientDisplayName)}`,
      });
    } else {
      receiptBody = t(rMsgs.receiptConfirmedAction, {
        summary: t(sMsgs.anchorReadySummary, { anchor: waBold(record.bankDisplayName) }),
      });
    }

    return notice(receiptBody);
  }

  async function finishApproval({
    env,
    store,
    session,
    submitted,
    stepSubmissions,
    complianceScreening,
    now,
    location,
    savings,
  }: ConfirmedApproval & { env?: WalletApprovalEnv; savings?: SavingsReceipt }): Promise<Response> {
    const { prepared, steps, conversionMetadata, actionMetadata, record } = session;
    const sessionKind = record.sessionKind as ApprovalSessionKind;
    const intentId = record.intentId;
    const wallet = await store.getCustomerWallet(record.customerId);
    const expectedOrigin = resolveOrigin(env);
    const nowIso = now.toISOString();
    let fxConversion: Record<string, unknown> | undefined;
    let updatedOnchainPolicy: Record<string, unknown> | undefined;
    let supersededPolicy = false;
    let persistedGuardian: WalletGuardianRecord | undefined;
    let persistedClaimableLink: ClaimablePaymentLinkRecord | undefined;
    let generatedClaimUrl: string | undefined;
    let persistedAnchorSession: AnchorSessionRecord | undefined;
    let persistedSettlement: RemittanceSettlementRecord | undefined;
    let qualifiedReferral: ReferralRecord | null = null;
    let persistedSessionDelegation: SessionDelegationRecord | undefined;
    const split = splitIn(actionMetadata);
    const merchantSession =
      sessionKind === 'transfer' &&
      (Boolean(
        actionMetadata?.['merchantChargeId'] || actionMetadata?.['merchantRefundChargeId']
      ) ||
        (record.approvalId &&
          (await store.getPendingApproval(record.approvalId))?.actionType ===
            'wallet.merchant_refund'));

    if (sessionKind === 'cctp_convert') {
      if (
        !conversionMetadata ||
        !submitted.txHash ||
        !hasFxTarget(env) ||
        !wallet ||
        !sameAddress(conversionMetadata.arcWalletAddress, wallet.arcAddress)
      ) {
        throw new Error('FX_PROVIDER_OR_ACCOUNT_UNAVAILABLE');
      }
      const { arcWalletAddress, fromAsset, toAsset } = conversionMetadata;
      const network = toCashflowNetwork(submitted.network);
      if (!network) throw new Error('FX_NETWORK_UNSUPPORTED');
      await recordProtocolCashflowEvent({
        store,
        customerId: record.customerId,
        workspaceId: record.workspaceId,
        network,
        txHash: submitted.txHash,
        direction: 'outflow',
        kind: 'swap_neutral',
        category: 'fx_swap',
        provenance: 'fx_conversion',
        asset: prepared.intent.asset,
        currency: prepared.intent.displayCurrency,
        amountMinor: prepared.intent.amountMinor,
        amountDisplayCents: prepared.intent.displayAmountCents,
        counterpartyAddress: prepared.intent.recipientAddress,
        referenceId: intentId,
        blockOrLedger: submitted.ledgerOrBlock,
        occurredAtMs: now.getTime(),
        nowIso,
      });
      const waiting = await store.updateWalletApprovalSessionExecution(
        intentId,
        {
          ...record.executionResult,
          status: 'awaiting_conversion',
          sealed: undefined,
        },
        record.executionResult
      );
      if (!waiting) return Response.json({ ok: false, code: 'ALREADY_PROCESSED' }, { status: 409 });
      let result: InProcessJsonResponse;
      try {
        result = await callFxServiceJson({
          env,
          path: '/v1/fx/conversions',
          body: {
            direction: 'stellar_to_arc_fx',
            fromAsset,
            toAsset,
            fromAmount: formatMinorUnitsDecimal(
              prepared.intent.amountMinor,
              prepared.intent.assetDecimals
            ),
            idempotencyKey: 'conv_' + intentId,
            stellarWalletAddress: prepared.intent.walletAddress,
            arcWalletAddress,
            chainId:
              conversionMetadata.chainId ??
              (prepared.intent.network === 'stellar-mainnet' ? 5042 : 5042002),
            authorizationRef: intentId,
            provider: conversionMetadata.providerId,
            maxSlippageBps: conversionMetadata.maxSlippageBps,
            sourceBurnTxHash: submitted.txHash,
          },
        });
        if (!result.ok || !isRecord(result.data?.['conversion']))
          throw new Error('FX_CREATION_UNAVAILABLE');
        const conversionId = readNonEmptyString(result.data['conversion']['conversionId']);
        if (!conversionId) throw new Error('MISSING_CONVERSION_ID');
        const advance = await callFxServiceJson({
          env,
          path: '/v1/fx/conversions/' + encodeURIComponent(conversionId) + '/advance',
          body: { action: 'run_to_completion' },
        });
        const current = isRecord(advance.data?.['conversion'])
          ? advance.data['conversion']
          : result.data['conversion'];
        fxConversion = { conversionId, status: current['status'], toAsset, fromAsset };
        if (!advance.ok && advance.status !== 503) throw new Error('FX_ADVANCE_UNAVAILABLE');
      } catch (e) {
        await store.updateWalletApprovalSessionExecution(
          intentId,
          { ...waiting.executionResult, status: 'retry_projection' },
          waiting.executionResult
        );
        if (!location)
          return Response.json(
            {
              ok: true,
              status: 'awaiting_conversion',
              intentId,
              submission: submitted,
              stepSubmissions,
            },
            { status: 202 }
          );
        throw e;
      }
      const sent = await store.updateWalletApprovalSessionExecution(
        intentId,
        { ...waiting.executionResult, fxConversion },
        waiting.executionResult
      );
      if (!sent) {
        const fresh = await store.getWalletApprovalSession(intentId);
        if (fresh?.executionResult?.['status'] === 'approved')
          return Response.json({
            ok: true,
            status: 'approved',
            intentId,
            submission: submitted,
            stepSubmissions,
            fxConversion: fresh.executionResult['fxConversion'],
          });
      }
      return Response.json(
        {
          ok: true,
          status: 'awaiting_conversion',
          intentId,
          submission: submitted,
          stepSubmissions,
          fxConversion,
        },
        { status: 202 }
      );
    } else if (
      sessionKind === 'policy_update' &&
      prepared.intent.actionKind === 'update_spending_policy'
    ) {
      const dailyLimitCents =
        readNonNegativeInt(actionMetadata?.['dailyLimitCents']) ??
        prepared.intent.displayAmountCents;
      const singleTxLimitCents = readPositiveInt(actionMetadata?.['singleTxLimitCents']);
      const spendingLimitStroops =
        readDigitsString(actionMetadata?.['spendingLimitStroops']) ??
        readDigitsString(steps[0]?.args['spendingLimitStroops']) ??
        (BigInt(dailyLimitCents) * 100_000n).toString();
      const periodLedgers =
        readPositiveInt(actionMetadata?.['periodLedgers']) ??
        readPositiveInt(steps[0]?.args['periodLedgers']) ??
        17_280;
      const policyCurrency =
        readNonEmptyString(actionMetadata?.['currency'])?.toUpperCase() ??
        prepared.intent.displayCurrency;
      const previous = wallet?.onchainPolicy;
      const priorLedger = readPositiveInt(previous?.['blockOrLedger']);
      const priorApproval = readNonEmptyString(previous?.['approvedAt'] ?? previous?.['updatedAt']);
      const approvedAt = record.consumedAt ?? submitted.submittedAt;
      const ledger = submitted.ledgerOrBlock;
      supersededPolicy =
        priorLedger && ledger && priorLedger !== ledger
          ? priorLedger > ledger
          : !!priorApproval && priorApproval > approvedAt;
      updatedOnchainPolicy = {
        ...previous,
        dailyLimitCents,
        ...(singleTxLimitCents !== undefined ? { singleTxLimitCents } : {}),
        spendingLimitStroops,
        periodLedgers,
        currency: policyCurrency,
        txHash: submitted.txHash,
        blockOrLedger: ledger,
        approvedAt,
        updatedAt: nowIso,
      };
      if (!supersededPolicy && previous?.['txHash'] !== submitted.txHash) {
        const changed = await store.updateCustomerWalletOnchainPolicy(
          record.customerId,
          updatedOnchainPolicy,
          previous
        );
        if (
          !changed &&
          (await store.getCustomerWallet(record.customerId))?.onchainPolicy['txHash'] !==
            submitted.txHash
        )
          throw new Error('POLICY_RECEIPT_CONFLICT');
      }
    } else if (sessionKind === 'guardian_update') {
      const guardianLabel =
        readNonEmptyString(actionMetadata?.['guardianLabel']) ?? record.recipientDisplayName;
      const guardianWaId = readNonEmptyString(actionMetadata?.['guardianWaId']) ?? null;
      const signerKey =
        readNonEmptyString(actionMetadata?.['signerKey']) ?? prepared.intent.recipientAddress;
      const guardians = await store.listWalletGuardians(record.customerId);
      const guardianId =
        guardians.find((guardian) => guardian.signerKey === signerKey)?.id ??
        'grd_' + (await sha256Hex(JSON.stringify([record.customerId, signerKey]))).slice(0, 32);
      const policyType = readNonEmptyString(actionMetadata?.['policyType']) ?? 'threshold';
      const contextRuleId = readNonNegativeInt(actionMetadata?.['contextRuleId']) ?? null;
      const weight = readPositiveInt(actionMetadata?.['weight']) ?? 1;
      const status = readNonEmptyString(actionMetadata?.['status']) ?? 'active';
      persistedGuardian = await store.upsertWalletGuardian({
        id: guardianId,
        customerId: record.customerId,
        guardianLabel,
        guardianWaId,
        signerKey,
        policyType,
        contextRuleId,
        weight,
        status,
        updatedAt: nowIso,
      });
    } else if (sessionKind === 'claimable_link') {
      if (!submitted.txHash) throw new Error('MISSING_FUNDING_RECEIPT');
      const id = 'cpl_' + (await sha256Hex('claim-link:' + intentId)).slice(0, 32);
      const key = continuationSecret(env);
      const rawCode = key
        ? claimCode(key, { id, senderCustomerId: record.customerId, txHash: submitted.txHash })
        : randomTokenHex(24);
      const claimCodeHash = await hashClaim(rawCode);
      const ttlSeconds = claimDays(actionMetadata?.['holdDays']) * 86_400;
      const amountCents = prepared.intent.displayAmountCents;
      const hint = readNonEmptyString(actionMetadata?.['recipientHint']);
      persistedClaimableLink = await store.saveClaimablePaymentLink({
        id,
        workspaceId: record.workspaceId,
        senderCustomerId: record.customerId,
        kind: 'claimable_link',
        claimCodeHash,
        recipientHint: addressedPhone(hint) ?? hint ?? null,
        note: readNonEmptyString(actionMetadata?.['note']),
        assetCode: prepared.intent.asset,
        amountCents,
        currency: prepared.intent.displayCurrency,
        escrowMode: 'stellar_escrow',
        onchainEscrowId: prepared.intent.recipientAddress,
        status: 'funded',
        txHash: submitted.txHash,
        expiresAt: new Date(now.getTime() + ttlSeconds * 1000).toISOString(),
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      const network = toCashflowNetwork(submitted.network);
      if (
        !network ||
        !(await recordClaimFunding(
          store,
          persistedClaimableLink,
          {
            network,
            txHash: submitted.txHash,
            blockOrLedger: location?.blockOrLedger ?? submitted.ledgerOrBlock,
            blockHash: location?.blockHash,
            logIndex: location?.logIndex,
          },
          now
        ))
      )
        throw new Error('MISSING_FUNDING_RECEIPT');
      await scheduleClaimReturn(env, persistedClaimableLink);
      if (persistedClaimableLink.status === 'funded' && persistedClaimableLink.expiresAt > nowIso) {
        if (claimCodeHash !== persistedClaimableLink.claimCodeHash)
          throw new Error('CLAIM_CODE_MISMATCH');
        generatedClaimUrl = claimUrl(
          walletSessionConfig(env)?.origin ?? expectedOrigin,
          id,
          rawCode
        );
      }
    } else if (sessionKind === 'anchor_cashout') {
      if (!submitted.txHash) throw new Error('INVALID_ANCHOR_RECEIPT');
      persistedAnchorSession = await confirmAnchorWithdrawal({
        store,
        sessionId: prepared.intent.beneficiaryId,
        intent: prepared.intent,
        now,
        txHash: submitted.txHash,
        logIndex: location?.logIndex,
        blockHash: location?.blockHash,
        blockOrLedger: location?.blockOrLedger ?? submitted.ledgerOrBlock,
      });
    } else if (sessionKind === 'session_delegation') {
      const request = record.approvalId ? await store.getPendingApproval(record.approvalId) : null;
      const row = await verifyPermission(
        store,
        wallet,
        request,
        prepared.intent,
        actionMetadata,
        nowIso
      );
      if (row?.status === 'staged') {
        persistedSessionDelegation =
          (await store.updateSessionDelegation(row.id, {
            expectedStatus: 'staged',
            expectedUpdatedAt: row.updatedAt,
            status: 'active',
            termsHash: prepared.intent.nonce,
            updatedAt: nowIso,
          })) ?? undefined;
      } else if (row?.status === 'active' && row.termsHash === prepared.intent.nonce)
        persistedSessionDelegation = row;
      if (!persistedSessionDelegation) {
        await store.updateWalletApprovalSessionExecution(
          record.intentId,
          { status: 'failed', code: 'DELEGATION_UNAVAILABLE' },
          record.executionResult
        );
        return Response.json({ ok: false, code: 'DELEGATION_UNAVAILABLE' }, { status: 409 });
      }
    } else if (split) {
      const table = wallet && (await options.tableOf?.(wallet, env));
      if (!table) throw new Error('SPLIT_UNAVAILABLE');
      await openPrepared(table, split);
    } else if (sessionKind === 'payment_request') {
      const requestId =
        readNonEmptyString(actionMetadata?.['requestId']) ??
        readNonEmptyString(actionMetadata?.['linkId']) ??
        readNonEmptyString(actionMetadata?.['claimId']);
      const existingRequest = requestId ? await store.getClaimablePaymentLink(requestId) : null;
      if (actionMetadata?.['mode'] === 'pay' && existingRequest && record.consumedAt) {
        persistedClaimableLink =
          (await store.updateClaimablePaymentLinkStatus(existingRequest.id, {
            expectedPaymentReservation: {
              intentId: record.intentId,
              customerId: record.customerId,
              reservedAt: record.consumedAt,
            },
            status: 'claimed',
            claimTxHash: submitted.txHash,
            updatedAt: nowIso,
          })) ??
          (await store.getClaimablePaymentLink(existingRequest.id)) ??
          undefined;
        if (
          persistedClaimableLink?.status === 'reversed' &&
          persistedClaimableLink.claimTxHash === submitted.txHash
        )
          return Response.json({ ok: false, status: 'reversed', intentId }, { status: 409 });
        if (
          persistedClaimableLink?.kind !== 'payment_request' ||
          persistedClaimableLink.status !== 'claimed' ||
          persistedClaimableLink.claimTxHash !== submitted.txHash ||
          persistedClaimableLink.claimedByCustomerId !== record.customerId
        )
          throw new Error('PAYMENT_REQUEST_CONFLICT');
      } else if (actionMetadata?.['mode'] === 'pay') {
        throw new Error('PAYMENT_REQUEST_UNAVAILABLE');
      } else {
        const rawCode = randomTokenHex(16);
        const claimCodeHash = await hashSecretToken(rawCode, 'pasillo:payment-request:v1');
        const ttlSeconds = readPositiveInt(actionMetadata?.['ttlSeconds']) ?? 72 * 3_600;
        const linkExpiresAt =
          readNonEmptyString(actionMetadata?.['expiresAt']) ??
          new Date(now.getTime() + ttlSeconds * 1000).toISOString();
        persistedClaimableLink = await store.saveClaimablePaymentLink({
          id: 'cpl_' + (await sha256Hex('payment-request:' + intentId)).slice(0, 32),
          workspaceId: record.workspaceId,
          senderCustomerId: record.customerId,
          kind: 'payment_request',
          claimCodeHash,
          recipientHint: readNonEmptyString(actionMetadata?.['recipientHint']),
          note: readNonEmptyString(actionMetadata?.['note']),
          assetCode: prepared.intent.asset,
          amountCents: prepared.intent.displayAmountCents,
          currency: prepared.intent.displayCurrency,
          status: 'open',
          txHash: submitted.txHash,
          expiresAt: linkExpiresAt,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        generatedClaimUrl = `${expectedOrigin}/pay/${persistedClaimableLink.id}`;
      }
    }

    if (
      (sessionKind === 'transfer' && !merchantSession) ||
      (sessionKind === 'payment_request' && actionMetadata?.['mode'] === 'pay')
    ) {
      const { intent } = prepared;
      const settlementId = await approvalSettlementId(record.intentId);
      const refHash = await sha256Hex('pasillo:ref:' + record.intentId + ':' + submitted.txHash);
      const referenceCode = 'PAS-' + refHash.slice(0, 8).toUpperCase();
      const requestId = sessionKind === 'payment_request' ? persistedClaimableLink?.id : undefined;
      const beneficiary = requestId ? null : await store.getBeneficiary(intent.beneficiaryId);
      const savedContact =
        beneficiary &&
        beneficiary.workspaceId === record.workspaceId &&
        beneficiary.customerId === record.customerId
          ? beneficiary
          : null;
      persistedSettlement = await store.saveRemittanceSettlement({
        paymentIntentId: record.intentId,
        settlementId,
        workspaceId: record.workspaceId,
        customerId: record.customerId,
        quoteId: requestId ? 'payreq_' + requestId : record.intentId,
        beneficiaryId: savedContact?.id ?? null,
        corridor: intent.displayCurrency + '-' + intent.displayCurrency,
        deliveryRail: 'mobile_wallet',
        sendCurrency: intent.displayCurrency,
        receiveCurrency: intent.displayCurrency,
        sendAmountCents: intent.displayAmountCents,
        feeCents: intent.displayFeeCents,
        receiveAmountCents: intent.displayAmountCents,
        fxRate: '1',
        sourceChain: mapNetworkToSourceChain(intent.network),
        walletTxHash: submitted.txHash,
        idempotencyKey: 'approval:' + record.intentId,
        status: 'paid',
        referenceCode,
        providerName: 'Pasillo',
        providerReference: submitted.txHash,
        receiptUrl: '/v1/wallet/receipts/' + referenceCode + '.png',
        metadata: {
          intentId: record.intentId,
          ...(record.approvalId ? { approvalId: record.approvalId } : {}),
          ...(requestId ? { paymentRequestId: requestId } : {}),
          recipientName: record.recipientDisplayName,
          recipientDisplayName: record.recipientDisplayName,
          bankDisplayName: 'Pasillo',
        },
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      if (persistedSettlement.status === 'reversed')
        return Response.json({ ok: false, status: 'reversed', intentId }, { status: 409 });
      if (savedContact) await store.touchBeneficiaryUsed(savedContact.id, nowIso);
    }
    const senderReferral = await store.getOrCreateReferralCode(
      record.workspaceId,
      record.customerId
    );
    const referralCode = senderReferral.referralCode;
    const referenceCode = persistedSettlement?.referenceCode;
    const reward = configuredReferralReward(env?.REFERRAL_REWARD_CENTS);
    if (reward && persistedSettlement?.status === 'paid') {
      qualifiedReferral = await store.qualifyReferral(
        record.customerId,
        persistedSettlement.settlementId,
        reward
      );
    }
    const { receiptPngUrl, receiptSvgUrl } =
      persistedSettlement?.status === 'paid'
        ? await receiptLinks(persistedSettlement, continuationSecret(env), now)
        : { receiptPngUrl: undefined, receiptSvgUrl: undefined };

    const baseExecutionResult: Record<string, unknown> = {
      network: submitted.network,
      ...(!supersededPolicy && record.channelThreadId && resolveWhatsAppConfig(env)
        ? { whatsappReceipt: { pending: true } }
        : {}),
      txHash: submitted.txHash,
      logIndex: location?.logIndex,
      blockOrLedger: location?.blockOrLedger ?? submitted.ledgerOrBlock,
      blockHash: location?.blockHash,
      status: 'approved',
      submission: submitted,
      ...(complianceScreening ? { complianceScreening } : {}),
      ...(stepSubmissions ? { stepSubmissions } : {}),
      ...(updatedOnchainPolicy ? { onchainPolicy: updatedOnchainPolicy } : {}),
      ...(persistedGuardian ? { guardian: persistedGuardian } : {}),
      ...(savings ? { savings } : {}),
      ...(persistedClaimableLink ? { claimableLink: persistedClaimableLink } : {}),
      ...(generatedClaimUrl && continuationSecret(env) && persistedClaimableLink
        ? {
            wrappedLink: await sealValue(
              continuationSecret(env)!,
              'wallet-link:' + record.customerId + ':' + persistedClaimableLink.id,
              generatedClaimUrl
            ),
          }
        : {}),
      ...(persistedAnchorSession ? { anchorSession: persistedAnchorSession } : {}),
      ...(persistedSettlement ? { settlement: persistedSettlement } : {}),
      ...(referenceCode ? { referenceCode } : {}),
      ...(referralCode ? { referralCode } : {}),
      ...(qualifiedReferral ? { qualifiedReferral } : {}),
      ...(persistedSessionDelegation
        ? { sessionDelegation: publicPermission(persistedSessionDelegation) }
        : {}),
      decidedAt: nowIso,
    };

    let treasuryOutcome: Awaited<ReturnType<typeof applyTreasuryApprovalDecision>> = {};
    if (prepared.intent.actionKind === 'update_treasury_policy') {
      const result = await commitTreasuryPolicyApproval(store, session, nowIso);
      if (!result.ok) {
        await store.updateWalletApprovalSessionExecution(
          intentId,
          { status: 'failed', code: result.code, decidedAt: nowIso },
          record.executionResult
        );
        return Response.json({ ok: false, code: result.code, intentId }, { status: 409 });
      }
      treasuryOutcome = { treasuryPolicy: result.policy };
    } else if (record.approvalId) {
      const approvedItem = await store.decideApproval({
        approvalId: record.approvalId,
        workspaceId: record.workspaceId,
        actorUserId: record.customerId,
        decision: 'approved',
      });
      if (approvedItem) {
        treasuryOutcome = await applyTreasuryApprovalDecision({
          store,
          approval: approvedItem,
          decision: 'approved',
          actorId: record.customerId,
          nowIso,
        });
      }
    } else if (sessionKind === 'treasury_transfer') {
      const transferId = readNonEmptyString(actionMetadata?.['transferId']);
      if (transferId) {
        const existingTransfer = await store.getTreasuryTransfer(transferId);
        if (
          existingTransfer &&
          existingTransfer.workspaceId === record.workspaceId &&
          existingTransfer.status === 'staged_approval'
        ) {
          const approvedTransfer = await store.saveTreasuryTransfer({
            ...existingTransfer,
            status: 'approved',
            history: [
              ...existingTransfer.history,
              { status: 'approved', at: nowIso, actorId: record.customerId },
            ],
            updatedAt: nowIso,
          });
          treasuryOutcome = { treasuryTransfer: approvedTransfer };
        }
      }
    }

    if (merchantSession) {
      if (submitted.status !== 'confirmed' || !options.merchant)
        throw new Error('CONFIRMED_MERCHANT_PAYMENT_REQUIRED');
      const charge = await options.merchant.confirm({
        record,
        intent: prepared.intent,
        actionMetadata,
        submission: submitted,
        location,
        env,
      });
      if (!charge) throw new Error('CHARGE_RECEIPT_CONFLICT');
    } else if (submitted.txHash) {
      const cashflowNetwork = toCashflowNetwork(submitted.network ?? prepared.intent.network);
      if (cashflowNetwork) {
        if (persistedSettlement) {
          await recordPaymentCashflow({
            store,
            session,
            settlement: persistedSettlement,
            location: {
              network: cashflowNetwork,
              txHash: submitted.txHash,
              blockOrLedger: location?.blockOrLedger ?? submitted.ledgerOrBlock,
              logIndex: location?.logIndex,
              blockHash: location?.blockHash,
            },
            occurredAtMs: now.getTime(),
            now,
          });
        } else if (savings && location) {
          await recordSavingsReceipt(store, session, savings, location, now);
        }
      }
    }

    await store.recordAuditEvent({
      idempotencyKey: intentId,
      workspaceId: record.workspaceId,
      actorUserId: record.customerId,
      category: 'wallet_approval',
      action: SESSION_KIND_CONFIG[sessionKind].auditAction,
      targetType: 'wallet_approval_session',
      targetId: intentId,
      metadata: {
        approvalId: record.approvalId,
        intentHash: prepared.intentHash,
        txHash: submitted.txHash,
        ...(persistedGuardian ? { guardianId: persistedGuardian.id } : {}),
        ...(persistedClaimableLink ? { claimableLinkId: persistedClaimableLink.id } : {}),
        ...(persistedAnchorSession ? { anchorSessionId: persistedAnchorSession.id } : {}),
        ...(persistedSettlement
          ? {
              settlementId: persistedSettlement.settlementId,
              referenceCode: persistedSettlement.referenceCode,
            }
          : {}),
        ...(qualifiedReferral ? { qualifiedReferralId: qualifiedReferral.id } : {}),
        ...(persistedSessionDelegation
          ? { sessionDelegationId: persistedSessionDelegation.id }
          : {}),
      },
    });

    const applied = await store.updateWalletApprovalSessionExecution(
      intentId,
      baseExecutionResult,
      record.executionResult
    );
    if (!applied)
      return Response.json({ ok: true, status: 'processing', intentId }, { status: 202 });
    const network = toCashflowNetwork(submitted.network);
    const observation =
      submitted.txHash &&
      network &&
      matchingReceiptLocation(applied, { network, txHash: submitted.txHash });
    if (observation && (await store.isWalletCashflowRemoved(observation))) {
      await onTransferRemoval(observation, env);
      return Response.json({ ok: false, status: 'reversed', intentId }, { status: 409 });
    }
    const notification = await notifyApproval(
      store,
      { ...session, record: applied },
      env,
      generatedClaimUrl
    );
    if (notification?.reversed)
      return Response.json({ ok: false, status: 'reversed', intentId }, { status: 409 });

    return Response.json(
      {
        ok: true,
        status: 'approved',
        intentId,
        submission: submitted,
        ...(complianceScreening ? { complianceScreening } : {}),
        ...(updatedOnchainPolicy ? { onchainPolicy: updatedOnchainPolicy } : {}),
        ...(persistedGuardian ? { guardian: persistedGuardian } : {}),
        ...(savings ? { savings } : {}),
        ...(persistedClaimableLink ? { claimableLink: persistedClaimableLink } : {}),
        ...(generatedClaimUrl ? { claimUrl: generatedClaimUrl } : {}),
        ...(persistedAnchorSession ? { anchorSession: persistedAnchorSession } : {}),
        ...(persistedSettlement ? { settlement: persistedSettlement } : {}),
        ...(referenceCode ? { referenceCode } : {}),
        ...(receiptPngUrl ? { receiptPngUrl } : {}),
        ...(receiptSvgUrl ? { receiptSvgUrl } : {}),
        ...(referralCode ? { referralCode } : {}),
        ...(qualifiedReferral ? { qualifiedReferral } : {}),
        ...(persistedSessionDelegation
          ? { sessionDelegation: publicPermission(persistedSessionDelegation) }
          : {}),
        ...(treasuryOutcome.treasuryPolicy
          ? { treasuryPolicy: treasuryOutcome.treasuryPolicy }
          : {}),
        ...(treasuryOutcome.treasuryTransfer
          ? { treasuryTransfer: treasuryOutcome.treasuryTransfer }
          : {}),
        ...(stepSubmissions ? { stepSubmissions } : {}),
        ...(notification ? { whatsappReceipt: notification.receipt } : {}),
      },
      { status: 200 }
    );
  }

  if (!options.skipSharedRoutes) {
    app.get('/v1/receipts/:receiptFile', async (c) =>
      renderSavedReceipt({
        file: c.req.param('receiptFile'),
        store: await resolveStore(c.env),
        now: nowFn(),
        grant: c.req.query('grant'),
        secret: continuationSecret(c.env),
      })
    );
  }

  app.post('/v1/kyc/start', async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = StartKycProxySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }
    if (!hasRampBinding(c.env)) {
      return c.json(
        {
          ok: false,
          code: 'PROVIDER_NOT_CONFIGURED',
          provider: 'DIDIT_KYC',
          missingEnvVars: ['RAMP'],
          error: 'KYC service binding (RAMP) is not configured.',
        },
        503
      );
    }
    try {
      const rampRes = await callRampServiceJson({
        env: c.env,
        path: '/v1/kyc/didit/session',
        body: parsed.data,
      });
      return new Response(
        JSON.stringify(
          rampRes.data ?? {
            ok: rampRes.ok,
            ...(rampRes.ok ? {} : { error: 'KYC upstream error.' }),
          }
        ),
        {
          status: rampRes.status,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        }
      );
    } catch (err) {
      return c.json(
        {
          ok: false,
          code: 'PROVIDER_NOT_CONFIGURED',
          provider: 'DIDIT_KYC',
          error: err instanceof Error ? err.message : 'KYC service unavailable.',
        },
        503
      );
    }
  });

  app.get('/claim/:claimId', async (c) => {
    applyApprovalSecurityHeaders(c);
    const claimId = c.req.param('claimId');
    const code = c.req.query('code')?.trim() ?? '';
    const queryLang = c.req.query('lang');
    const acceptLanguageHeader = c.req.header('accept-language');
    const store = await resolveStore(c.env);
    const link = await store.getClaimablePaymentLink(claimId);
    const senderWallet = link ? await store.getCustomerWallet(link.senderCustomerId) : null;
    const bundle = resolveActiveLocale({
      queryLang,
      walletLocale: senderWallet?.locale,
      acceptLanguageHeader,
      fallback: 'es',
    });
    const msgs = bundle.messages.approval;

    if (!link) {
      return c.html(
        renderErrorPageHtml({
          bundle,
          title: msgs.errorNotFoundTitle,
          body: msgs.errorNotFoundBody,
        }),
        404
      );
    }
    if (link.kind !== 'payment_request') {
      if (!code) {
        return c.html(
          renderErrorPageHtml({
            bundle,
            title: msgs.errorInvalidTitle,
            body: msgs.errorInvalidBody,
          }),
          401
        );
      }
      if (!(await matchesClaimCode(code, link.claimCodeHash))) {
        return c.html(
          renderErrorPageHtml({
            bundle,
            title: msgs.errorInvalidTitle,
            body: msgs.errorInvalidBody,
          }),
          401
        );
      }
    }
    if (
      (link.kind === 'payment_request' ? link.status !== 'open' : link.status !== 'funded') ||
      link.expiresAt <= nowFn().toISOString()
    ) {
      return c.html(renderClosedLinkHtml(bundle, isCollected(link)), 409);
    }

    return c.html(
      link.kind === 'payment_request'
        ? renderPayPageHtml({
            requestLink: link,
            requesterName:
              senderWallet?.displayName ?? bundle.messages.whatsapp.defaultCustomerName,
            bundle,
          })
        : renderClaimPageHtml({
            link,
            senderName: senderWallet?.displayName ?? bundle.messages.whatsapp.defaultCustomerName,
            bundle,
          }),
      200
    );
  });

  app.post('/v1/claims/:claimId/redeem', async (c) => {
    const claimId = c.req.param('claimId');
    const raw = await c.req.json().catch(() => null);
    const parsed = RedeemClaimSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }

    const store = await resolveStore(c.env);
    const link = await store.getClaimablePaymentLink(claimId);
    if (!link) {
      return c.json({ ok: false, error: 'Claimable payment link not found' }, 404);
    }
    if (link.kind === 'payment_request') {
      return c.json(
        { ok: false, error: 'Payment requests cannot be redeemed through claim endpoint' },
        400
      );
    }
    if (!(await matchesClaimCode(parsed.data.code, link.claimCodeHash))) {
      return c.json({ ok: false, error: 'Invalid claim code' }, 401);
    }
    const cfg = walletSessionConfig(c.env);
    if (!cfg) return c.json({ ok: false, code: 'WALLET_SESSION_UNAVAILABLE' }, 503);
    if (c.req.header('origin') !== cfg.origin)
      return c.json({ ok: false, code: 'ORIGIN_MISMATCH' }, 403);
    const identity = await authenticateWalletSessionCookie(c, cfg, { store, now: nowFn });
    if (!identity.ok)
      return c.json({ ok: false, code: 'WHATSAPP_LOGIN_REQUIRED' }, identity.status);
    return redeemClaim({
      store,
      link,
      env: c.env,
      claimant: identity.wallet,
      now: nowFn,
      fetchImpl: options.fetchImpl,
    });
  });

  app.get('/pay/:requestId', async (c) => {
    applyApprovalSecurityHeaders(c);
    const requestId = c.req.param('requestId');
    const queryLang = c.req.query('lang');
    const acceptLanguageHeader = c.req.header('accept-language');
    const store = await resolveStore(c.env);
    const requestLink = await store.getClaimablePaymentLink(requestId);
    const requesterWallet = requestLink
      ? await store.getCustomerWallet(requestLink.senderCustomerId)
      : null;
    const bundle = resolveActiveLocale({
      queryLang,
      walletLocale: requesterWallet?.locale,
      acceptLanguageHeader,
      fallback: 'es',
    });
    const msgs = bundle.messages.approval;

    if (!requestLink || requestLink.kind !== 'payment_request') {
      return c.html(
        renderErrorPageHtml({
          bundle,
          title: msgs.errorNotFoundTitle,
          body: msgs.errorNotFoundBody,
        }),
        404
      );
    }
    if (requestLink.status !== 'open' || requestLink.expiresAt <= nowFn().toISOString()) {
      return c.html(renderClosedLinkHtml(bundle, isCollected(requestLink)), 409);
    }

    return c.html(
      renderPayPageHtml({
        requestLink,
        requesterName: requesterWallet?.displayName ?? bundle.messages.whatsapp.defaultCustomerName,
        bundle,
      }),
      200
    );
  });

  app.post('/v1/recovery/initiate', (c) => c.json(recoveryUnavailable, 503));

  return Object.assign(app, {
    passkeyMatchesSite(wallet: CustomerWalletRecord, origin: string, env?: WalletApprovalEnv) {
      try {
        return (
          !!wallet.passkeyCredentialId &&
          !!wallet.passkeyPublicKeySpki &&
          origin === resolveOrigin(env) &&
          wallet.passkeyRpId === resolveRpId(env)
        );
      } catch {
        return false;
      }
    },
    onConfirmedTransfer,
    onTransferRemoval,
    onTransactionFinality,
    onConversionReceipt,
    checkPayment,
  });
}

export function createWalletApprovalApp(options: CreateWalletApprovalAppOptions = {}) {
  const app = new Hono<{ Bindings: WalletApprovalEnv }>();
  return mountApprovalRoutes(app, options);
}
