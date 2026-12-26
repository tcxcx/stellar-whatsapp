import {
  type AnchorSessionRecord,
  type ClaimablePaymentLinkRecord,
  createD1HarnessStore,
  createMemoryHarnessStore,
  type CustomerWalletRecord,
  type D1DatabaseLike,
  DEMO_WORKSPACE_ID,
  ensureD1Schema,
  type HarnessStore,
  hashSecretToken,
  type ReferralRecord,
  type RemittanceSettlementRecord,
  type SessionDelegationRecord,
  type SessionDelegationScopeKind,
  type WalletApprovalSessionRecord,
  type WalletGuardianRecord,
  type YieldPositionRecord,
} from '@stellar-whatsapp/db';
import {
  createDiditKycClient,
  type DiditKycClient,
  type DiditTransactionScreeningResult,
} from '@stellar-whatsapp/didit';
import { renderRemittanceReceiptPng, renderRemittanceReceiptSvg } from '@stellar-whatsapp/harness';
import { isolateLtr, normalizeSupportedLocale, t } from '@stellar-whatsapp/i18n';
import {
  assessStellarCounterpartyRisk,
  type StellarRavenKnowledgeProvider,
} from '@stellar-whatsapp/stellar-raven';
import {
  bytesToBase64Url,
  type CanonicalTransferIntent,
  type ForeignCurrencyHolding,
  type MulticurrencyWalletNetwork,
  type PasskeyAssertionProof,
  type PasskeyPublicCredential,
  type PreparedTransaction,
  type SubmittedTransactionResult,
  type TransactionSimulationResult,
  verifyIntentIntegrity,
  verifyPasskeyAssertionForIntent,
  type WalletAdapter,
} from '@stellar-whatsapp/wallet-core';
import { createEvmWalletAdapter } from '@stellar-whatsapp/wallet-evm';
import { evaluateWalletPolicy, type WalletPolicyConfig } from '@stellar-whatsapp/wallet-policy';
import {
  createStellarRelayerFromEnv,
  createStellarWalletAdapter,
  type DeployStellarAccountResult,
  getStellarNetworkContracts,
  type PreparedSorobanStep,
  STELLAR_PINNED_CONTRACTS,
  type StellarWalletAdapter,
  type SubmitSignedSorobanStepResult,
} from '@stellar-whatsapp/wallet-stellar';
import {
  type ChannelAdapterConfig,
  type SendWhatsAppCloudReplyResult,
  sendWhatsAppTextReceipt,
} from '@stellar-whatsapp/whatsapp';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  APPROVAL_SESSION_KINDS,
  type ApprovalSessionKind,
  assertFiatCustomerCopy,
  type ConversionMetadata,
  formatCents,
  type ParsedApprovalSession,
  renderApprovalPageHtml,
  renderClaimPageHtml,
  renderErrorPageHtml,
  renderLegalPageHtml,
  renderOnboardingPageHtml,
  renderPayPageHtml,
  resolveActiveLocale,
  type RiskLevel,
  sanitizeCustomerWarningText,
  SESSION_KIND_CONFIG,
} from './pages';

import {
  buildApprovalReceiptImageInput,
  inferCorridorFromDestination,
  mapNetworkToSourceChain,
  maskAccountForReceipt,
  parseDeliveryRail,
} from './receipts';

export { assertFiatCustomerCopy };
export type { ConversionMetadata };

export interface ServiceFetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface WalletApprovalEnv {
  readonly DB?: D1DatabaseLike;
  readonly ENVIRONMENT?: string;
  readonly APPROVAL_ORIGIN?: string;
  readonly APPROVAL_RP_ID?: string;
  readonly ARC_RPC_URL?: string;
  readonly STELLAR_LIVE_RPC?: string;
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
  readonly DIDIT_MOCK?: string;
  readonly DIDIT_TX_MONITORING?: string;
  readonly FX?: ServiceFetcher;
  readonly FX_BASE_URL?: string;
  readonly RAMP?: ServiceFetcher;
  readonly RAMP_BASE_URL?: string;
  readonly WHATSAPP_ACCESS_TOKEN?: string;
  readonly WHATSAPP_PHONE_NUMBER_ID?: string;
  readonly STABLEFX_HMAC_SECRET?: string;
}

const MOTORA_FX_SIGNATURE_HEADER = 'X-Bufi-Motora-Fx-Signature';
const MOTORA_FX_MAC_PURPOSE = 'motora-fx:corridor-engine:v1';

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

const ASSET_HOLDING_METADATA: Readonly<
  Record<string, { readonly currencyCode: string; readonly decimals: number }>
> = {
  USDC: { currencyCode: 'USD', decimals: 6 },
  EURC: { currencyCode: 'EUR', decimals: 6 },
  EURAU: { currencyCode: 'EUR', decimals: 6 },
  GBPA: { currencyCode: 'GBP', decimals: 6 },
  AUDD: { currencyCode: 'AUD', decimals: 6 },
  AUDF: { currencyCode: 'AUD', decimals: 6 },
  CHFAU: { currencyCode: 'CHF', decimals: 6 },
  QCAD: { currencyCode: 'CAD', decimals: 6 },
  MXNB: { currencyCode: 'MXN', decimals: 6 },
  SEKAU: { currencyCode: 'SEK', decimals: 6 },
  PHPC: { currencyCode: 'PHP', decimals: 6 },
  JPYC: { currencyCode: 'JPY', decimals: 18 },
  BRLA: { currencyCode: 'BRL', decimals: 18 },
  KRW1: { currencyCode: 'KRW', decimals: 18 },
  ZARU: { currencyCode: 'ZAR', decimals: 18 },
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

const ConversionMetadataSchema = z.object({
  fromAsset: z.string().trim().min(2).max(16),
  toAsset: z.string().trim().min(2).max(16),
  fromAmount: z.string().regex(/^\d+(?:\.\d{1,18})?$/),
  arcWalletAddress: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  chainId: z.union([z.literal(5042002), z.literal(5042)]).optional(),
});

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
  workspaceId: z.string().min(1).max(120).default(DEMO_WORKSPACE_ID),
  whatsappUserId: z.string().trim().min(1).max(64).optional(),
  displayName: z.string().trim().min(1).max(120).optional(),
  locale: z.string().trim().min(2).max(32).optional(),
  ttlSeconds: z.number().int().min(60).max(3600).default(600),
});

const CompleteOnboardingSchema = z.object({
  token: z.string().min(16).max(256),
  passkey: PasskeyCredentialInputSchema,
  stellarNetwork: z.enum(['stellar-testnet', 'stellar-mainnet']).default('stellar-testnet'),
  arcNetwork: z.enum(['arc-testnet', 'arc-mainnet']).default('arc-testnet'),
  recoveryGuardianIds: z.array(z.string().min(1)).max(5).default([]),
});

const StageApprovalSessionSchema = z.object({
  customerId: z.string().min(1).max(120),
  approvalId: z.string().min(1).max(120).optional(),
  workspaceId: z.string().min(1).max(120).default(DEMO_WORKSPACE_ID),
  channelThreadId: z.string().trim().min(1).max(120).optional(),
  locale: z.string().trim().min(2).max(32).optional(),
  sessionKind: z.enum(APPROVAL_SESSION_KINDS).default('transfer'),
  recipientDisplayName: z.string().min(1).max(120),
  bankDisplayName: z.string().min(1).max(120),
  destinationCity: z.string().min(1).max(120).default('Quito, Ecuador'),
  ttlSeconds: z.number().int().min(60).max(300).default(300),
  prepared: z.object({
    intent: z.custom<CanonicalTransferIntent>(),
    intentHash: z.string().regex(/^[0-9a-f]{64}$/),
    unsignedPayload: z.string().min(2),
    payloadEncoding: z.enum(['soroban-auth-xdr', 'erc4337-userop-json', 'cctp-v2-burn-json']),
    sponsorMode: z.enum(['oz-channels', 'arc-usdc-paymaster', 'treasury-bridge']),
  }),
  simulation: z.object({
    ok: z.boolean(),
    intentHash: z.string().regex(/^[0-9a-f]{64}$/),
    estimatedFeeStroopsOrWei: z.string(),
    sponsorAbsorbsGas: z.boolean(),
    expectedBalanceDeltaMinor: z.string(),
    warnings: z.array(z.string()),
    error: z.string().optional(),
    simulatedAt: z.string(),
  }),
  steps: z.array(PreparedSorobanStepSchema).max(8).optional(),
  conversionMetadata: ConversionMetadataSchema.optional(),
  actionMetadata: z.record(z.string(), z.unknown()).optional(),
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

const RedeemClaimSchema = z.object({
  customerId: z.string().trim().min(1).max(120),
  code: z.string().trim().min(8).max(256),
});

const StartKycProxySchema = z.object({
  customerId: z.string().trim().min(1).max(120),
  callbackUrl: z.string().url().optional(),
});

const RecoverySchema = z.object({
  customerId: z.string().min(1).max(120),
  family: z.enum(['stellar', 'evm']).default('stellar'),
  accountAddress: z.string().min(16).max(128),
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
  newPasskey: PasskeyCredentialInputSchema,
  guardianApprovals: z.array(z.string().min(1)).min(1),
  timelockSeconds: z.number().int().min(86_400).default(86_400),
  reason: z.enum(['lost_device', 'phone_reassignment', 'compromised_passkey']),
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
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

function parseDelegationScopeKind(value: unknown): SessionDelegationScopeKind {
  if (value === 'remittance' || value === 'fx_convert' || value === 'all_bounded') {
    return value;
  }
  return 'all_bounded';
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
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

function decimalStringToRawMinor(amount: string, decimals: number): string {
  const cleaned = amount.trim().replace(/^\+/, '');
  const [wholeRaw = '0', fracRaw = ''] = cleaned.split('.');
  const whole = /^\d+$/.test(wholeRaw) ? wholeRaw : '0';
  const digitsFrac = fracRaw.replace(/\D/g, '');
  const frac = digitsFrac.padEnd(decimals, '0').slice(0, decimals);
  const combined = `${whole}${frac}`.replace(/^0+(?=\d)/, '');
  return combined || '0';
}

function formatRawMinorForDisplay(
  rawAmount: bigint,
  decimals: number,
  currencyCode: string
): string {
  const fiatDecimals = currencyCode === 'JPY' || currencyCode === 'KRW' ? 0 : 2;
  const scaled =
    decimals >= fiatDecimals
      ? rawAmount / 10n ** BigInt(decimals - fiatDecimals)
      : rawAmount * 10n ** BigInt(fiatDecimals - decimals);
  if (fiatDecimals === 0) return scaled.toString();
  const divisor = 10n ** BigInt(fiatDecimals);
  const whole = scaled / divisor;
  const frac = (scaled % divisor).toString().padStart(fiatDecimals, '0');
  return `${whole.toString()}.${frac}`;
}

function resolveAssetHoldingMetadata(symbol: string): {
  readonly currencyCode: string;
  readonly decimals: number;
} {
  const normalized = symbol.trim().toUpperCase();
  const known = ASSET_HOLDING_METADATA[normalized];
  if (known) return known;
  return { currencyCode: normalized.slice(0, 3), decimals: 6 };
}

function mergeNonSyntheticArcHolding(input: {
  readonly existingHoldings: ReadonlyArray<Record<string, unknown>>;
  readonly tokenSymbol: string;
  readonly network: MulticurrencyWalletNetwork;
  readonly receivedAmount: string;
  readonly usdEquivalentCents: number;
}): {
  readonly holdings: ReadonlyArray<Record<string, unknown>>;
  readonly addedHolding: ForeignCurrencyHolding;
} {
  const normalizedSymbol = input.tokenSymbol.trim().toUpperCase();
  const { currencyCode, decimals } = resolveAssetHoldingMetadata(normalizedSymbol);
  const deltaRaw = BigInt(decimalStringToRawMinor(input.receivedAmount, decimals));
  const deltaUsdCents = Math.max(0, Math.round(input.usdEquivalentCents));
  const addedDisplay = formatRawMinorForDisplay(deltaRaw, decimals, currencyCode);

  const addedHolding: ForeignCurrencyHolding = {
    currencyCode,
    tokenSymbol: normalizedSymbol,
    network: input.network,
    decimals,
    rawAmount: deltaRaw.toString(),
    displayAmount: addedDisplay,
    usdEquivalentCents: deltaUsdCents,
    synthetic: false,
  };

  let merged = false;
  const nextHoldings: Record<string, unknown>[] = input.existingHoldings.map((entry) => {
    if (
      !merged &&
      entry['currencyCode'] === currencyCode &&
      entry['tokenSymbol'] === normalizedSymbol &&
      entry['network'] === input.network &&
      entry['synthetic'] === false &&
      typeof entry['rawAmount'] === 'string' &&
      /^\d+$/.test(entry['rawAmount'])
    ) {
      merged = true;
      const prevRaw = BigInt(entry['rawAmount']);
      const prevUsd =
        typeof entry['usdEquivalentCents'] === 'number' &&
        Number.isSafeInteger(entry['usdEquivalentCents'])
          ? entry['usdEquivalentCents']
          : 0;
      const totalRaw = prevRaw + deltaRaw;
      const totalUsd = prevUsd + deltaUsdCents;
      const updated: ForeignCurrencyHolding = {
        currencyCode,
        tokenSymbol: normalizedSymbol,
        network: input.network,
        decimals,
        rawAmount: totalRaw.toString(),
        displayAmount: formatRawMinorForDisplay(totalRaw, decimals, currencyCode),
        usdEquivalentCents: totalUsd,
        synthetic: false,
      };
      return { ...updated };
    }
    return { ...entry };
  });

  if (!merged) {
    nextHoldings.push({ ...addedHolding });
  }

  return { holdings: nextHoldings, addedHolding };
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
    if (!isRecord(parsed) || parsed['scheme'] !== 'cctp-v2-stellar-bundle') return [];
    const rawSteps = parsed['steps'];
    if (!Array.isArray(rawSteps)) return [];
    const result = z.array(PreparedSorobanStepSchema).safeParse(rawSteps);
    return result.success ? result.data : [];
  } catch {
    return [];
  }
}

function parseStoredApprovalSession(
  record: WalletApprovalSessionRecord
): ParsedApprovalSession | null {
  const preparedRaw = record.prepared;
  if (
    !isRecord(preparedRaw) ||
    !isRecord(preparedRaw['intent']) ||
    typeof preparedRaw['intentHash'] !== 'string' ||
    typeof preparedRaw['unsignedPayload'] !== 'string' ||
    typeof preparedRaw['payloadEncoding'] !== 'string' ||
    typeof preparedRaw['sponsorMode'] !== 'string'
  ) {
    return null;
  }

  const prepared: PreparedTransaction = {
    intent: preparedRaw['intent'] as unknown as CanonicalTransferIntent,
    intentHash: preparedRaw['intentHash'],
    unsignedPayload: preparedRaw['unsignedPayload'],
    payloadEncoding: preparedRaw['payloadEncoding'] as PreparedTransaction['payloadEncoding'],
    sponsorMode: preparedRaw['sponsorMode'] as PreparedTransaction['sponsorMode'],
  };

  const simulationRaw = record.simulation;
  if (!isRecord(simulationRaw) || typeof simulationRaw['ok'] !== 'boolean') {
    return null;
  }
  const simulation = simulationRaw as unknown as TransactionSimulationResult;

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
  const simWarnings = Array.isArray(simulation.warnings)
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

export interface CreateWalletApprovalAppOptions {
  readonly stellarAdapter?: WalletAdapter | StellarWalletAdapter;
  readonly evmAdapter?: WalletAdapter;
  readonly origin?: string;
  readonly rpId?: string;
  readonly policy?: WalletPolicyConfig;
  readonly now?: () => Date;
  readonly store?: HarnessStore;
  readonly diditClient?: DiditKycClient;
  readonly enableTransactionMonitoring?: boolean;
  readonly fxService?: ServiceFetcher;
  readonly rampService?: ServiceFetcher;
  readonly ravenProvider?: StellarRavenKnowledgeProvider | null;
  readonly whatsappConfig?: ChannelAdapterConfig;
  readonly sendWhatsAppReceiptImpl?: typeof sendWhatsAppTextReceipt;
  readonly fetchImpl?: typeof fetch;
}

const DEFAULT_POLICY: WalletPolicyConfig = {
  maxSingleTransferCents: 250_000,
  maxDailyVolumeCents: 1_000_000,
  dailySpentCents: 0,
  requirePasskeyAboveCents: 5_000,
  allowedNetworks: ['stellar-testnet', 'arc-testnet', 'avalanche-fuji'],
};

async function hydrateCustomerPasskey(input: {
  readonly wallet: CustomerWalletRecord | null;
  readonly stellarAdapter: WalletAdapter;
  readonly evmAdapter: WalletAdapter;
  readonly targetAddress?: string;
  readonly family: 'stellar' | 'evm';
  readonly network: CanonicalTransferIntent['network'];
  readonly fallbackRpId: string;
}): Promise<PasskeyPublicCredential | undefined> {
  const { wallet, stellarAdapter, evmAdapter, targetAddress, family, network, fallbackRpId } =
    input;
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

  if (family === 'evm') {
    await evmAdapter.createAccount({
      customerId: wallet.customerId,
      network,
      passkey: storedPasskey,
    });
  }

  return storedPasskey;
}

export function createWalletApprovalApp(options: CreateWalletApprovalAppOptions = {}) {
  const app = new Hono<{ Bindings: WalletApprovalEnv }>();
  const policy = options.policy ?? DEFAULT_POLICY;
  const nowFn = options.now ?? (() => new Date());
  const sendWhatsAppReceiptImpl = options.sendWhatsAppReceiptImpl ?? sendWhatsAppTextReceipt;
  const defaultMemoryStore = createMemoryHarnessStore();
  const d1StoreCache = new WeakMap<D1DatabaseLike, Promise<HarnessStore>>();
  const stellarAdapterCache = new Map<string, StellarWalletAdapter>();
  const evmAdapterCache = new Map<string, WalletAdapter>();
  const secretSlotMap = new Map<string, number>();
  let nextSecretSlot = 1;
  const consumedNonces = new Set<string>();

  function resolveEvmAdapter(env: WalletApprovalEnv | undefined): WalletAdapter {
    if (options.evmAdapter) return options.evmAdapter;
    const rpcUrl = env?.ARC_RPC_URL?.trim() ?? '';
    const mode: 'rpc' | 'deterministic' = rpcUrl ? 'rpc' : 'deterministic';
    const cacheKey = `${mode}:${rpcUrl}`;
    const cached = evmAdapterCache.get(cacheKey);
    if (cached) return cached;
    const adapter = createEvmWalletAdapter({
      mode,
      ...(rpcUrl ? { rpcUrl } : {}),
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      now: nowFn,
    });
    evmAdapterCache.set(cacheKey, adapter);
    return adapter;
  }

  function hasRampBinding(env: WalletApprovalEnv | undefined): boolean {
    return Boolean(options.rampService ?? env?.RAMP ?? env?.RAMP_BASE_URL?.trim());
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
    if (options.store) return options.store;
    if (env?.DB) {
      const dbBinding = env.DB;
      let cached = d1StoreCache.get(dbBinding);
      if (!cached) {
        cached = (async () => {
          await ensureD1Schema(dbBinding);
          return createD1HarnessStore(dbBinding);
        })();
        cached.catch(() => {
          d1StoreCache.delete(dbBinding);
        });
        d1StoreCache.set(dbBinding, cached);
      }
      return cached;
    }
    return defaultMemoryStore;
  }

  function resolveStellarAdapter(env: WalletApprovalEnv | undefined): WalletAdapter {
    if (options.stellarAdapter) return options.stellarAdapter;
    const relayerProxy = createStellarRelayerFromEnv(
      env ?? {},
      options.fetchImpl ? { fetchImpl: options.fetchImpl } : undefined
    );
    const liveRpc = env?.STELLAR_LIVE_RPC === 'true' || relayerProxy !== undefined;
    const rpcUrl = env?.STELLAR_SOROBAN_RPC_URL?.trim() ?? '';
    const cacheKey = JSON.stringify({
      liveRpc,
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
      mode: liveRpc ? 'rpc' : 'deterministic',
      ...(relayerProxy ? { relayerProxy } : {}),
      ...(deployerSecret ? { deployerSecret } : {}),
      ...(rpcUrl ? { testnetRpcUrl: rpcUrl } : {}),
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
    const mockDisabled = env?.DIDIT_MOCK?.trim().toLowerCase() !== 'true';
    return Boolean(apiKey) && mockDisabled;
  }

  function resolveDiditClient(env: WalletApprovalEnv | undefined): DiditKycClient {
    if (options.diditClient) return options.diditClient;
    const rawMock = env?.DIDIT_MOCK?.trim().toLowerCase();
    const mock =
      rawMock === 'true' ? true : rawMock === 'false' ? false : !env?.DIDIT_API_KEY?.trim();
    return createDiditKycClient({
      apiKey: env?.DIDIT_API_KEY,
      workflowId: env?.DIDIT_WORKFLOW_ID,
      mock,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    });
  }

  function resolveOrigin(env?: WalletApprovalEnv): string {
    return (options.origin ?? env?.APPROVAL_ORIGIN ?? 'https://approve.pasillo.app').replace(
      /\/+$/,
      ''
    );
  }

  function resolveRpId(env?: WalletApprovalEnv): string {
    return options.rpId ?? env?.APPROVAL_RP_ID ?? 'approve.pasillo.app';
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
  }): Promise<{
    readonly ok: boolean;
    readonly status: number;
    readonly data: Record<string, unknown> | null;
  }> {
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

  async function callRampServiceJson(input: {
    readonly env?: WalletApprovalEnv;
    readonly path: string;
    readonly body: Record<string, unknown>;
  }): Promise<{
    readonly ok: boolean;
    readonly status: number;
    readonly data: Record<string, unknown> | null;
  }> {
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

  app.use('*', async (c, next) => {
    await next();
    c.header('x-frame-options', 'DENY');
    c.header(
      'content-security-policy',
      "default-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
    );
    c.header('referrer-policy', 'no-referrer');
    c.header('cache-control', 'no-store');
  });

  app.get('/health', (c) =>
    c.json({
      ok: true,
      service: 'stellar-whatsapp-approval',
      passkeyRequired: true,
      frameAncestors: 'none',
    })
  );

  app.get('/privacy', (c) => {
    const queryLang = c.req.query('lang');
    const bundle = resolveActiveLocale({ queryLang, fallback: 'en' });
    return c.html(renderLegalPageHtml('privacy', bundle, queryLang), 200);
  });

  app.get('/terms', (c) => {
    const queryLang = c.req.query('lang');
    const bundle = resolveActiveLocale({ queryLang, fallback: 'en' });
    return c.html(renderLegalPageHtml('terms', bundle, queryLang), 200);
  });

  app.get('/data-deletion', (c) => {
    const queryLang = c.req.query('lang');
    const bundle = resolveActiveLocale({ queryLang, fallback: 'en' });
    return c.html(renderLegalPageHtml('data-deletion', bundle, queryLang), 200);
  });

  app.post('/v1/onboarding/sessions', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = CreateOnboardingSessionSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }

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
      workspaceId: parsed.data.workspaceId,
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
        workspaceId: parsed.data.workspaceId,
        whatsappUserId: parsed.data.whatsappUserId ?? null,
        displayName: parsed.data.displayName ?? null,
        locale: normalizedLocale,
        challengeBase64Url,
      },
      simulation: { ok: true },
      steps: [],
      executionResult: null,
      locale: normalizedLocale,
      expiresAt,
      consumedAt: null,
      createdAt: nowIso,
    });

    const origin = resolveOrigin(c.env);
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
      return c.html(
        renderErrorPageHtml({ bundle, title: msgs.errorExpiredTitle, body: msgs.errorExpiredBody }),
        409
      );
    }

    const challengeBase64Url =
      typeof session.prepared['challengeBase64Url'] === 'string' &&
      session.prepared['challengeBase64Url'].length > 0
        ? session.prepared['challengeBase64Url']
        : bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));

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
      return c.json({ ok: false, error: 'Onboarding session expired or already consumed' }, 409);
    }

    const stellarAdapter = resolveStellarAdapter(c.env);
    const evmAdapter = resolveEvmAdapter(c.env);
    const passkey: PasskeyPublicCredential = {
      ...parsed.data.passkey,
      createdAt: parsed.data.passkey.createdAt ?? nowIso,
    };

    let stellarAccount;
    let arcAccount;
    let deployment: DeployStellarAccountResult;
    try {
      stellarAccount = await stellarAdapter.createAccount({
        customerId: session.customerId,
        network: parsed.data.stellarNetwork,
        passkey,
        recoveryGuardianIds: parsed.data.recoveryGuardianIds,
      });
      arcAccount = await evmAdapter.createAccount({
        customerId: session.customerId,
        network: parsed.data.arcNetwork,
        passkey,
        recoveryGuardianIds: parsed.data.recoveryGuardianIds,
      });
      deployment = isStellarWalletAdapter(stellarAdapter)
        ? await stellarAdapter.deployAccount({ account: stellarAccount, passkey })
        : { deployed: stellarAccount.deployed };
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Failed to create or deploy customer account';
      console.error('[onboarding.complete] account provisioning failed:', message);
      return c.json({ ok: false, error: message }, 400);
    }

    const consumed = await store.consumeWalletApprovalSession({
      intentId: sessionId,
      tokenHash: providedHash,
      nowIso,
    });
    if (!consumed) {
      return c.json({ ok: false, error: 'Onboarding session expired or already consumed' }, 409);
    }

    const existingWallet = await store.getCustomerWallet(session.customerId);
    const sessionWhatsapp =
      session.channelThreadId ??
      (typeof session.prepared['whatsappUserId'] === 'string'
        ? session.prepared['whatsappUserId']
        : null);
    const whatsappUserId = sessionWhatsapp ?? existingWallet?.whatsappUserId ?? null;
    const displayName =
      (typeof session.prepared['displayName'] === 'string'
        ? session.prepared['displayName']
        : null) ??
      existingWallet?.displayName ??
      null;
    const resolvedLocale =
      session.locale ??
      normalizeSupportedLocale(readNonEmptyString(session.prepared['locale'])) ??
      existingWallet?.locale ??
      null;

    const wallet = await store.upsertCustomerWallet({
      customerId: session.customerId,
      workspaceId: session.workspaceId,
      whatsappUserId,
      displayName,
      stellarNetwork: stellarAccount.network,
      stellarAddress: stellarAccount.address,
      stellarDeployed: deployment.deployed || stellarAccount.deployed,
      arcNetwork: arcAccount.network,
      arcAddress: arcAccount.address,
      arcDeployed: arcAccount.deployed,
      passkeyCredentialId: passkey.credentialId,
      passkeyPublicKeySpki: passkey.publicKeySpkiBase64Url,
      passkeyRpId: passkey.rpId,
      passkeyCounter: Math.max(existingWallet?.passkeyCounter ?? 0, passkey.counter),
      holdings: existingWallet?.holdings ?? [],
      locale: resolvedLocale,
    });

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

    let whatsappReceipt: SendWhatsAppCloudReplyResult | undefined;
    const waConfig = resolveWhatsAppConfig(c.env);
    if (whatsappUserId && waConfig) {
      const welcomeBundle = resolveActiveLocale({
        sessionLocale: session.locale,
        walletLocale: wallet.locale,
        fallback: 'es',
      });
      const baseWelcome = welcomeBundle.messages.approval.welcomeWhatsApp;
      const welcomeBody = displayName ? `${displayName} · ${baseWelcome}` : baseWelcome;
      assertFiatCustomerCopy(welcomeBody);
      whatsappReceipt = await sendWhatsAppReceiptImpl({
        to: whatsappUserId,
        body: welcomeBody,
        config: waConfig,
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      });
    }

    await store.updateWalletApprovalSessionExecution(sessionId, {
      status: 'completed',
      wallet,
      deployment,
      ...(whatsappReceipt ? { whatsappReceipt } : {}),
      completedAt: nowIso,
    });

    return c.json(
      {
        ok: true,
        wallet,
        deployment,
        ...(whatsappReceipt ? { whatsappReceipt } : {}),
      },
      200
    );
  });

  app.post('/v1/accounts/register', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = RegisterAccountSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }
    const store = await resolveStore(c.env);
    const stellarAdapter = resolveStellarAdapter(c.env);
    const evmAdapter = resolveEvmAdapter(c.env);
    const adapter = parsed.data.family === 'evm' ? evmAdapter : stellarAdapter;
    const passkey: PasskeyPublicCredential = {
      ...parsed.data.passkey,
      createdAt: parsed.data.passkey.createdAt ?? nowFn().toISOString(),
    };
    const account = await adapter.createAccount({
      customerId: parsed.data.customerId,
      network: parsed.data.network,
      passkey,
      recoveryGuardianIds: parsed.data.recoveryGuardianIds,
    });

    const existing = await store.getCustomerWallet(parsed.data.customerId);
    const resolvedLocale = normalizeSupportedLocale(parsed.data.locale) ?? existing?.locale ?? null;
    await store.upsertCustomerWallet({
      customerId: parsed.data.customerId,
      workspaceId: parsed.data.workspaceId ?? existing?.workspaceId ?? DEMO_WORKSPACE_ID,
      whatsappUserId: parsed.data.whatsappUserId ?? existing?.whatsappUserId ?? null,
      displayName: parsed.data.displayName ?? existing?.displayName ?? null,
      stellarNetwork:
        parsed.data.family === 'stellar'
          ? account.network
          : (existing?.stellarNetwork ?? 'stellar-testnet'),
      stellarAddress:
        parsed.data.family === 'stellar' ? account.address : (existing?.stellarAddress ?? ''),
      stellarDeployed:
        parsed.data.family === 'stellar' ? account.deployed : (existing?.stellarDeployed ?? false),
      arcNetwork:
        parsed.data.family === 'evm' ? account.network : (existing?.arcNetwork ?? 'arc-testnet'),
      arcAddress: parsed.data.family === 'evm' ? account.address : (existing?.arcAddress ?? ''),
      arcDeployed:
        parsed.data.family === 'evm' ? account.deployed : (existing?.arcDeployed ?? false),
      passkeyCredentialId: passkey.credentialId,
      passkeyPublicKeySpki: passkey.publicKeySpkiBase64Url,
      passkeyRpId: passkey.rpId,
      passkeyCounter: Math.max(existing?.passkeyCounter ?? 0, passkey.counter),
      holdings: existing?.holdings ?? [],
      locale: resolvedLocale,
    });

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
        `${parsed.data.recipientDisplayName} ${parsed.data.bankDisplayName} ${parsed.data.destinationCity}`
      );
    } catch (err) {
      return c.json(
        { ok: false, error: err instanceof Error ? err.message : 'Invalid customer-facing copy.' },
        400
      );
    }

    const { prepared, simulation } = parsed.data;
    if (!simulation.ok || simulation.intentHash !== prepared.intentHash) {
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

    for (const step of resolvedSteps) {
      const requiresExactIntentHash =
        step.kind === 'usdc_approve' || step.kind === 'cctp_deposit_for_burn';
      if (requiresExactIntentHash && step.intentHash !== prepared.intentHash) {
        return c.json(
          { ok: false, error: 'Prepared Soroban step intentHash does not match prepared intent.' },
          400
        );
      }
      if (step.smartAccount !== prepared.intent.walletAddress) {
        return c.json(
          {
            ok: false,
            error: 'Prepared Soroban step smartAccount does not match intent walletAddress.',
          },
          400
        );
      }
    }

    const policyCheck = evaluateWalletPolicy({
      intent: prepared.intent,
      authMethod: 'passkey_webauthn',
      policy,
      seenNonces: consumedNonces,
      now: nowFn(),
    });
    if (!policyCheck.allowed) {
      return c.json({ ok: false, code: policyCheck.code, error: policyCheck.reason }, 403);
    }

    const store = await resolveStore(c.env);
    const normalizedLocale = normalizeSupportedLocale(parsed.data.locale) ?? null;
    const customerWallet = await store.getCustomerWallet(parsed.data.customerId);
    const activeBundle = resolveActiveLocale({
      sessionLocale: normalizedLocale,
      walletLocale: customerWallet?.locale,
      fallback: 'es',
    });

    const combinedWarnings: string[] = [
      ...(parsed.data.riskWarnings ?? []),
      ...simulation.warnings,
    ];
    let resolvedRiskLevel: RiskLevel =
      parsed.data.riskLevel ?? (combinedWarnings.length > 0 ? 'medium' : 'low');

    const ravenToken = c.env?.STELLAR_RAVEN_OAUTH_TOKEN?.trim();
    const ravenConfigured = Boolean(options.ravenProvider?.isConfigured() || ravenToken);
    const liveRpcChecksEnabled =
      c.env?.STELLAR_LIVE_RPC?.trim().toLowerCase() === 'true' || ravenConfigured;
    if (
      liveRpcChecksEnabled &&
      parsed.data.sessionKind !== 'policy_update' &&
      parsed.data.sessionKind !== 'session_delegation'
    ) {
      const targetAddress =
        parsed.data.sessionKind === 'guardian_update'
          ? (readNonEmptyString(parsed.data.actionMetadata?.['signerKey']) ??
            prepared.intent.recipientAddress)
          : parsed.data.sessionKind === 'yield_deposit' ||
              parsed.data.sessionKind === 'yield_withdraw'
            ? (readNonEmptyString(parsed.data.actionMetadata?.['vaultAddress']) ??
              resolvedSteps[0]?.contractAddress ??
              prepared.intent.recipientAddress)
            : prepared.intent.recipientAddress;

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

    const dedupedRiskWarnings = dedupeStrings(combinedWarnings);
    if (dedupedRiskWarnings.length > 0 && resolvedRiskLevel === 'low') {
      resolvedRiskLevel = 'medium';
    }

    const token = randomTokenHex(24);
    const tokenHash = await sha256Hex(token);
    const nowIso = nowFn().toISOString();
    const expiresAt = new Date(nowFn().getTime() + parsed.data.ttlSeconds * 1000).toISOString();

    await store.saveWalletApprovalSession({
      intentId: prepared.intent.intentId,
      approvalId: parsed.data.approvalId ?? null,
      workspaceId: parsed.data.workspaceId,
      customerId: parsed.data.customerId,
      sessionKind: parsed.data.sessionKind,
      tokenHash,
      channelThreadId: parsed.data.channelThreadId ?? null,
      recipientDisplayName: parsed.data.recipientDisplayName,
      bankDisplayName: parsed.data.bankDisplayName,
      destinationCity: parsed.data.destinationCity,
      prepared: {
        ...prepared,
        ...(parsed.data.conversionMetadata
          ? { conversionMetadata: parsed.data.conversionMetadata }
          : {}),
        ...(parsed.data.actionMetadata ? { actionMetadata: parsed.data.actionMetadata } : {}),
        ...(dedupedRiskWarnings.length > 0 ? { riskWarnings: dedupedRiskWarnings } : {}),
        riskLevel: resolvedRiskLevel,
      },
      simulation: {
        ...simulation,
        warnings: dedupedRiskWarnings,
      },
      steps: resolvedSteps as unknown as ReadonlyArray<Record<string, unknown>>,
      executionResult: null,
      locale: normalizedLocale,
      expiresAt,
      consumedAt: null,
      createdAt: nowIso,
    });

    const origin = resolveOrigin(c.env);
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

  app.get('/v1/approvals/:intentId/prepare', async (c) => {
    const intentId = c.req.param('intentId');
    const token = c.req.query('token')?.trim() ?? '';
    const store = await resolveStore(c.env);
    const record = await store.getWalletApprovalSession(intentId);
    if (!record || record.sessionKind === 'onboarding') {
      return c.json({ ok: false, error: 'Approval intent not found' }, 404);
    }
    const providedHash = await sha256Hex(token);
    if (!constantTimeEqual(providedHash, record.tokenHash)) {
      return c.json({ ok: false, error: 'Invalid approval token' }, 401);
    }
    if (record.consumedAt || record.expiresAt <= nowFn().toISOString()) {
      return c.json({ ok: false, error: 'Approval link expired or already consumed' }, 409);
    }

    const parsedSession = parseStoredApprovalSession(record);
    if (!parsedSession) {
      return c.json({ ok: false, error: 'Stored approval session payload is malformed' }, 500);
    }

    const { prepared, simulation, steps, riskLevel, riskWarnings } = parsedSession;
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
    const receiveCents = Math.max(
      0,
      prepared.intent.displayAmountCents - prepared.intent.displayFeeCents
    );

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
      simulationVerified: simulation.ok,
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
        feeAmountCents: prepared.intent.displayFeeCents,
        receiveAmountCents: receiveCents,
        currency: prepared.intent.displayCurrency,
      },
    });
  });

  app.get('/approve/:intentId', async (c) => {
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

    if (!record || record.sessionKind === 'onboarding') {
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
    if (record.consumedAt || record.expiresAt <= nowFn().toISOString()) {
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

    return c.html(renderApprovalPageHtml(parsedSession, bundle), 200);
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
    if (!record || record.sessionKind === 'onboarding') {
      return c.json({ ok: false, error: 'Approval intent not found' }, 404);
    }
    const providedHash = await sha256Hex(parsed.data.token);
    if (!constantTimeEqual(providedHash, record.tokenHash)) {
      return c.json({ ok: false, error: 'Invalid approval token' }, 401);
    }
    if (record.customerId !== parsed.data.customerId) {
      return c.json({ ok: false, error: 'Approval intent is bound to a different customer' }, 403);
    }
    const nowIso = nowFn().toISOString();
    if (record.consumedAt || record.expiresAt <= nowIso) {
      return c.json({ ok: false, error: 'Approval intent expired or already consumed' }, 409);
    }

    if (parsed.data.decision === 'rejected') {
      const consumed = await store.consumeWalletApprovalSession({
        intentId,
        tokenHash: providedHash,
        nowIso,
        executionResult: { status: 'rejected', decidedAt: nowIso },
      });
      if (!consumed) {
        return c.json({ ok: false, error: 'Approval intent expired or already consumed' }, 409);
      }
      if (record.approvalId) {
        await store.decideApproval({
          approvalId: record.approvalId,
          workspaceId: record.workspaceId,
          actorUserId: record.customerId,
          decision: 'rejected',
        });
      }
      const rejectedParsedSession = parseStoredApprovalSession(record);
      const rejectedMeta = rejectedParsedSession?.actionMetadata;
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

    const parsedSession = parseStoredApprovalSession(record);
    if (!parsedSession) {
      return c.json({ ok: false, error: 'Stored approval session payload is malformed' }, 500);
    }
    const { prepared, simulation, steps, conversionMetadata, actionMetadata } = parsedSession;
    const sessionKind = (
      record.sessionKind in SESSION_KIND_CONFIG ? record.sessionKind : 'transfer'
    ) as ApprovalSessionKind;
    const hasSorobanSteps = steps.length > 0;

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

    const policyCheck = evaluateWalletPolicy({
      intent: prepared.intent,
      authMethod: 'passkey_webauthn',
      policy,
      seenNonces: consumedNonces,
      now: nowFn(),
    });
    if (!policyCheck.allowed) {
      return c.json({ ok: false, code: policyCheck.code, error: policyCheck.reason }, 403);
    }

    const wallet = await store.getCustomerWallet(record.customerId);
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
        console.error(
          '[wallet-approval.didit_screening_error]',
          intentId,
          err instanceof Error ? err.message : String(err)
        );
        return c.json(
          {
            ok: false,
            code: 'DIDIT_SCREENING_UNAVAILABLE',
            error: 'Compliance monitoring service is unavailable.',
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
          mock: screening.mock,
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
    const hydratedPasskey = await hydrateCustomerPasskey({
      wallet,
      stellarAdapter,
      evmAdapter,
      targetAddress: prepared.intent.walletAddress,
      family: prepared.intent.family,
      network: prepared.intent.network,
      fallbackRpId: expectedRpId,
    });

    let submitted: SubmittedTransactionResult;
    let stepSubmissions: SubmitSignedSorobanStepResult[] | undefined;
    let fxConversion: Record<string, unknown> | undefined;
    let convertedHoldingSummary: string | undefined;
    let updatedBalancesSummary: string | undefined;
    let updatedOnchainPolicy: Record<string, unknown> | undefined;
    let persistedGuardian: WalletGuardianRecord | undefined;
    let persistedYieldPosition: YieldPositionRecord | undefined;
    let persistedClaimableLink: ClaimablePaymentLinkRecord | undefined;
    let generatedClaimUrl: string | undefined;
    let persistedAnchorSession: AnchorSessionRecord | undefined;
    let persistedSettlement: RemittanceSettlementRecord | undefined;
    let qualifiedReferral: ReferralRecord | null = null;
    let persistedSessionDelegation: SessionDelegationRecord | undefined;

    if (hasSorobanSteps) {
      if (!isStellarWalletAdapter(stellarAdapter)) {
        return c.json(
          { ok: false, error: 'Stellar adapter does not support multi-step Soroban signing.' },
          500
        );
      }
      const registeredPasskey =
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

      const submitSorobanSteps = async (
        index: number,
        currentCounter: number,
        acc: SubmitSignedSorobanStepResult[]
      ): Promise<{
        readonly submittedSteps: SubmitSignedSorobanStepResult[];
        readonly latestCounter: number;
      }> => {
        if (index >= steps.length) {
          return { submittedSteps: acc, latestCounter: currentCounter };
        }
        const step = steps[index]!;
        const rawStepProof = stepProofInputs![index]!;
        const stepProof: PasskeyAssertionProof = {
          ...rawStepProof,
          expectedOrigin,
          expectedRpId,
        };
        const stepResult = await stellarAdapter.submitSignedSorobanStep({
          network: prepared.intent.network as 'stellar-testnet' | 'stellar-mainnet',
          accountAddress: prepared.intent.walletAddress,
          intentHash: step.intentHash,
          step,
          passkey: {
            ...registeredPasskey,
            counter: currentCounter,
          },
          proof: stepProof,
          estimatedResourceFeeStroops: /^\d+$/.test(simulation.estimatedFeeStroopsOrWei)
            ? simulation.estimatedFeeStroopsOrWei
            : undefined,
        });
        acc.push(stepResult);
        const nextCounter =
          stepResult.signCount !== undefined && stepResult.signCount > currentCounter
            ? stepResult.signCount
            : currentCounter;
        return submitSorobanSteps(index + 1, nextCounter, acc);
      };

      let submittedSteps: SubmitSignedSorobanStepResult[];
      let latestCounter: number;
      try {
        const outcome = await submitSorobanSteps(0, registeredPasskey.counter, []);
        submittedSteps = outcome.submittedSteps;
        latestCounter = outcome.latestCounter;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Passkey step authorization failed';
        console.error(
          '[wallet-approval.authorize]',
          'submitSorobanSteps_failed',
          intentId,
          message
        );
        return c.json({ ok: false, error: message }, 401);
      }

      if (wallet && latestCounter > wallet.passkeyCounter) {
        await store.updateCustomerWalletPasskeyCounter(record.customerId, latestCounter);
      }

      stepSubmissions = submittedSteps;
      const primaryStep =
        sessionKind === 'cctp_convert'
          ? (submittedSteps.find((s) => s.kind === 'cctp_deposit_for_burn') ??
            submittedSteps[submittedSteps.length - 1]!)
          : submittedSteps[submittedSteps.length - 1]!;
      submitted = {
        intentId: prepared.intent.intentId,
        intentHash: prepared.intentHash,
        network: primaryStep.network,
        txHash: primaryStep.txHash,
        ledgerOrBlock: primaryStep.ledger,
        status: primaryStep.status,
        explorerUrl: primaryStep.explorerUrl,
        submittedAt: primaryStep.submittedAt,
      };
    } else if (
      sessionKind === 'transfer' ||
      sessionKind === 'cctp_convert' ||
      Boolean(extractSorobanAuthDigestChallenge(prepared.unsignedPayload))
    ) {
      const proof: PasskeyAssertionProof = {
        ...parsed.data.passkeyProof!,
        expectedOrigin,
        expectedRpId,
      };
      const adapter = prepared.intent.family === 'evm' ? evmAdapter : stellarAdapter;
      try {
        submitted = await adapter.submitTransaction({
          prepared,
          simulation,
          authorization: {
            method: 'passkey_webauthn',
            proof,
          },
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Passkey authorization failed';
        console.error('[wallet-approval.authorize]', 'submitTransaction_failed', intentId, message);
        return c.json({ ok: false, error: message }, 401);
      }

      if (
        wallet &&
        prepared.intent.family === 'stellar' &&
        isStellarWalletAdapter(stellarAdapter)
      ) {
        const updatedPasskey = stellarAdapter.getRegisteredPasskey(prepared.intent.walletAddress);
        if (updatedPasskey && updatedPasskey.counter > wallet.passkeyCounter) {
          await store.updateCustomerWalletPasskeyCounter(record.customerId, updatedPasskey.counter);
        }
      }
    } else {
      const registeredPasskey =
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
      if (proof.credentialId !== registeredPasskey.credentialId) {
        return c.json(
          { ok: false, error: 'Passkey assertion credentialId does not match registered passkey.' },
          401
        );
      }
      const verified = await verifyPasskeyAssertionForIntent({
        proof,
        expectedIntentHash: prepared.intentHash,
        publicKeySpkiBase64Url: registeredPasskey.publicKeySpkiBase64Url,
        previousCounter: registeredPasskey.counter,
      });
      if (!verified.ok) {
        return c.json(
          { ok: false, error: `WebAuthn passkey verification failed: ${verified.reason}` },
          401
        );
      }
      if (
        wallet &&
        verified.signCount !== undefined &&
        verified.signCount > wallet.passkeyCounter
      ) {
        await store.updateCustomerWalletPasskeyCounter(record.customerId, verified.signCount);
      }
      const txHash = await sha256Hex(`pasillo:authorized:${prepared.intentHash}:${nowIso}`);
      const explorerBase =
        prepared.intent.network === 'stellar-mainnet'
          ? STELLAR_PINNED_CONTRACTS.mainnet.explorerTxBaseUrl
          : STELLAR_PINNED_CONTRACTS.testnet.explorerTxBaseUrl;
      submitted = {
        intentId: prepared.intent.intentId,
        intentHash: prepared.intentHash,
        network: prepared.intent.network,
        txHash,
        status: 'confirmed',
        explorerUrl: `${explorerBase}${txHash}`,
        submittedAt: nowIso,
      };
    }

    if (sessionKind === 'cctp_convert' && hasSorobanSteps) {
      const hasFxTarget = Boolean(options.fxService ?? c.env?.FX ?? c.env?.FX_BASE_URL?.trim());
      const arcWalletAddress = conversionMetadata?.arcWalletAddress ?? wallet?.arcAddress;
      if (hasFxTarget && arcWalletAddress && /^0x[0-9a-fA-F]{40}$/.test(arcWalletAddress)) {
        const fromAsset = conversionMetadata?.fromAsset ?? prepared.intent.asset;
        const toAsset = conversionMetadata?.toAsset ?? 'EURC';
        const fromAmount =
          conversionMetadata?.fromAmount ??
          formatMinorUnitsDecimal(prepared.intent.amountMinor, prepared.intent.assetDecimals);
        const chainId =
          conversionMetadata?.chainId ??
          (prepared.intent.network === 'stellar-mainnet' ? 5042 : 5042002);

        try {
          const createRes = await callFxServiceJson({
            env: c.env,
            path: '/v1/fx/conversions',
            body: {
              direction: 'stellar_to_arc_fx',
              fromAsset,
              toAsset,
              fromAmount,
              idempotencyKey: `conv_${intentId}`,
              stellarWalletAddress: prepared.intent.walletAddress,
              arcWalletAddress,
              chainId,
              authorizationRef: intentId,
              sourceBurnTxHash: submitted.txHash,
            },
          });

          if (!createRes.ok) {
            console.error(
              '[wallet-approval.authorize]',
              'fx_create_failed',
              intentId,
              createRes.status,
              typeof createRes.data?.['error'] === 'string' ? createRes.data['error'] : 'unknown'
            );
          }

          const createdConv =
            createRes.ok && isRecord(createRes.data?.['conversion'])
              ? createRes.data['conversion']
              : null;
          const conversionId =
            createdConv && typeof createdConv['conversionId'] === 'string'
              ? createdConv['conversionId']
              : undefined;

          if (conversionId) {
            const advanceRes = await callFxServiceJson({
              env: c.env,
              path: `/v1/fx/conversions/${encodeURIComponent(conversionId)}/advance`,
              body: { action: 'run_to_completion' },
            });
            if (!advanceRes.ok) {
              console.error(
                '[wallet-approval.authorize]',
                'fx_advance_failed',
                intentId,
                conversionId,
                advanceRes.status,
                typeof advanceRes.data?.['error'] === 'string'
                  ? advanceRes.data['error']
                  : 'unknown'
              );
            }
            const advancedConv = isRecord(advanceRes.data?.['conversion'])
              ? advanceRes.data['conversion']
              : createdConv;
            fxConversion = advancedConv ?? undefined;

            if (advanceRes.ok && advancedConv) {
              const receivedAmount =
                typeof advancedConv['actualReceivedAmount'] === 'string'
                  ? advancedConv['actualReceivedAmount']
                  : isRecord(advancedConv['quote']) &&
                      typeof advancedConv['quote']['toAmount'] === 'string'
                    ? advancedConv['quote']['toAmount']
                    : undefined;
              const resolvedToAsset =
                typeof advancedConv['toAsset'] === 'string' ? advancedConv['toAsset'] : toAsset;
              const arcNetwork: MulticurrencyWalletNetwork =
                advancedConv['arcNetwork'] === 'arc-mainnet' ? 'arc-mainnet' : 'arc-testnet';

              if (receivedAmount) {
                const latestWallet = await store.getCustomerWallet(record.customerId);
                const { holdings, addedHolding } = mergeNonSyntheticArcHolding({
                  existingHoldings: latestWallet?.holdings ?? [],
                  tokenSymbol: resolvedToAsset,
                  network: arcNetwork,
                  receivedAmount,
                  usdEquivalentCents: Math.max(
                    0,
                    prepared.intent.displayAmountCents - prepared.intent.displayFeeCents
                  ),
                });
                if (latestWallet) {
                  await store.updateCustomerWalletHoldings(record.customerId, holdings);
                }
                const symbolPrefix =
                  addedHolding.currencyCode === 'EUR'
                    ? '€'
                    : addedHolding.currencyCode === 'GBP'
                      ? '£'
                      : '$';
                convertedHoldingSummary = `${symbolPrefix}${addedHolding.displayAmount} ${addedHolding.currencyCode}`;

                const balanceLines: string[] = [];
                if (latestWallet) {
                  try {
                    const stellarBalances = await stellarAdapter.getBalances({
                      account: {
                        accountId: `swa_${latestWallet.customerId}`,
                        customerId: latestWallet.customerId,
                        lane: 'customer_self_custody',
                        family: 'stellar',
                        network:
                          latestWallet.stellarNetwork === 'stellar-mainnet'
                            ? 'stellar-mainnet'
                            : 'stellar-testnet',
                        address: latestWallet.stellarAddress,
                        contractVersion: 'oz-stellar-accounts@0.8.0',
                        codeHashOrWasmHash: '',
                        primaryPasskeyId: latestWallet.passkeyCredentialId,
                        recoveryGuardianIds: [],
                        deployed: latestWallet.stellarDeployed,
                        createdAt: latestWallet.createdAt,
                      },
                    });
                    const usdc = stellarBalances.find((entry) => entry.asset === 'USDC');
                    if (usdc) {
                      balanceLines.push(formatCents(Math.max(0, usdc.displayAmountCents), 'USD'));
                    }
                  } catch {}
                }
                for (const entry of holdings) {
                  const code =
                    typeof entry['currencyCode'] === 'string'
                      ? entry['currencyCode'].trim().toUpperCase()
                      : '';
                  const display =
                    typeof entry['displayAmount'] === 'string' ? entry['displayAmount'].trim() : '';
                  if (!code || !display || entry['synthetic'] !== false) continue;
                  const pref = code === 'EUR' ? '€' : code === 'GBP' ? '£' : '$';
                  balanceLines.push(`${pref}${display} ${code}`);
                }
                if (balanceLines.length > 0) {
                  updatedBalancesSummary = balanceLines.join(' · ');
                }
              }
            }
          } else if (createRes.data) {
            fxConversion = createRes.data;
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error('[wallet-approval.authorize]', 'fx_service_error', intentId, message);
          fxConversion = { ok: false, error: message };
        }
      }
    } else if (sessionKind === 'policy_update') {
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
      updatedOnchainPolicy = {
        ...wallet?.onchainPolicy,
        dailyLimitCents,
        ...(singleTxLimitCents !== undefined ? { singleTxLimitCents } : {}),
        spendingLimitStroops,
        periodLedgers,
        currency: policyCurrency,
        txHash: submitted.txHash,
        updatedAt: nowIso,
      };
      await store.updateCustomerWalletOnchainPolicy(record.customerId, updatedOnchainPolicy);
    } else if (sessionKind === 'guardian_update') {
      const guardianId = readNonEmptyString(actionMetadata?.['guardianId']);
      const guardianLabel =
        readNonEmptyString(actionMetadata?.['guardianLabel']) ?? record.recipientDisplayName;
      const guardianWaId = readNonEmptyString(actionMetadata?.['guardianWaId']) ?? null;
      const signerKey =
        readNonEmptyString(actionMetadata?.['signerKey']) ?? prepared.intent.recipientAddress;
      const policyType = readNonEmptyString(actionMetadata?.['policyType']) ?? 'threshold';
      const contextRuleId = readNonNegativeInt(actionMetadata?.['contextRuleId']) ?? null;
      const weight = readPositiveInt(actionMetadata?.['weight']) ?? 1;
      const status = readNonEmptyString(actionMetadata?.['status']) ?? 'active';
      persistedGuardian = await store.upsertWalletGuardian({
        ...(guardianId ? { id: guardianId } : {}),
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
    } else if (sessionKind === 'yield_deposit' || sessionKind === 'yield_withdraw') {
      const vaultAddress =
        readNonEmptyString(actionMetadata?.['vaultAddress']) ??
        steps[0]?.contractAddress ??
        prepared.intent.recipientAddress;
      const protocol =
        readNonEmptyString(actionMetadata?.['protocol']) ??
        readNonEmptyString(steps[0]?.args['protocol']) ??
        record.bankDisplayName;
      const assetCode =
        readNonEmptyString(actionMetadata?.['assetCode']) ??
        readNonEmptyString(steps[0]?.args['asset']) ??
        prepared.intent.asset;
      const existingPositions = await store.listYieldPositions(record.customerId);
      const existingPos = existingPositions.find((p) => p.vaultAddress === vaultAddress);
      const apyBps = readNonNegativeInt(actionMetadata?.['apyBps']) ?? existingPos?.apyBps ?? 0;
      const deltaUnits = BigInt(
        readDigitsString(actionMetadata?.['amountStroops']) ??
          readDigitsString(steps[0]?.args['amountStroops']) ??
          prepared.intent.amountMinor ??
          '0'
      );
      const deltaCents =
        readNonNegativeInt(actionMetadata?.['amountCents']) ?? prepared.intent.displayAmountCents;
      const prevPrincipal = BigInt(existingPos?.principalUnits ?? '0');
      const prevShares = BigInt(existingPos?.sharesUnits ?? '0');
      const prevUsdCents = existingPos?.usdEquivalentCents ?? 0;
      const isDeposit = sessionKind === 'yield_deposit';
      const nextPrincipal = isDeposit
        ? prevPrincipal + deltaUnits
        : prevPrincipal > deltaUnits
          ? prevPrincipal - deltaUnits
          : 0n;
      const nextShares = isDeposit
        ? prevShares + deltaUnits
        : prevShares > deltaUnits
          ? prevShares - deltaUnits
          : 0n;
      const nextUsdCents = isDeposit
        ? prevUsdCents + deltaCents
        : Math.max(0, prevUsdCents - deltaCents);

      persistedYieldPosition = await store.upsertYieldPosition({
        customerId: record.customerId,
        protocol,
        vaultAddress,
        assetCode,
        principalUnits: nextPrincipal.toString(),
        sharesUnits: nextShares.toString(),
        usdEquivalentCents: nextUsdCents,
        apyBps,
        lastTxHash: submitted.txHash,
        updatedAt: nowIso,
      });
    } else if (sessionKind === 'claimable_link') {
      const existingId =
        readNonEmptyString(actionMetadata?.['claimId']) ??
        readNonEmptyString(actionMetadata?.['linkId']);
      const existingLink = existingId ? await store.getClaimablePaymentLink(existingId) : null;
      const onchainEscrowId = readNonEmptyString(actionMetadata?.['onchainEscrowId']) ?? null;
      if (existingLink) {
        const updated = await store.updateClaimablePaymentLinkStatus(existingLink.id, {
          status: existingLink.kind === 'payment_request' ? 'open' : 'funded',
          txHash: submitted.txHash,
          ...(onchainEscrowId ? { onchainEscrowId } : {}),
          updatedAt: nowIso,
        });
        persistedClaimableLink = updated ?? existingLink;
        generatedClaimUrl =
          persistedClaimableLink.kind === 'payment_request'
            ? `${expectedOrigin}/pay/${persistedClaimableLink.id}`
            : `${expectedOrigin}/claim/${persistedClaimableLink.id}`;
      } else {
        const linkKind = readNonEmptyString(actionMetadata?.['kind']) ?? 'claimable_link';
        const explicitCodeHash = readNonEmptyString(actionMetadata?.['claimCodeHash']);
        const rawCode = explicitCodeHash
          ? undefined
          : (readNonEmptyString(actionMetadata?.['claimCode']) ?? randomTokenHex(16));
        const claimCodeHash =
          explicitCodeHash ?? (await hashSecretToken(rawCode!, 'pasillo:claim-link:v1'));
        const ttlSeconds = readPositiveInt(actionMetadata?.['ttlSeconds']) ?? 7 * 86_400;
        const linkExpiresAt =
          readNonEmptyString(actionMetadata?.['expiresAt']) ??
          new Date(nowFn().getTime() + ttlSeconds * 1000).toISOString();
        persistedClaimableLink = await store.saveClaimablePaymentLink({
          ...(existingId ? { id: existingId } : {}),
          workspaceId: record.workspaceId,
          senderCustomerId: record.customerId,
          kind: linkKind,
          claimCodeHash,
          recipientHint:
            readNonEmptyString(actionMetadata?.['recipientHint']) ?? record.recipientDisplayName,
          assetCode: readNonEmptyString(actionMetadata?.['assetCode']) ?? prepared.intent.asset,
          amountCents:
            readPositiveInt(actionMetadata?.['amountCents']) ?? prepared.intent.displayAmountCents,
          currency:
            readNonEmptyString(actionMetadata?.['currency']) ?? prepared.intent.displayCurrency,
          escrowMode: readNonEmptyString(actionMetadata?.['escrowMode']) ?? 'soroban_escrow',
          onchainEscrowId,
          status: linkKind === 'payment_request' ? 'open' : 'funded',
          txHash: submitted.txHash,
          expiresAt: linkExpiresAt,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        generatedClaimUrl =
          linkKind === 'payment_request'
            ? `${expectedOrigin}/pay/${persistedClaimableLink.id}`
            : rawCode
              ? `${expectedOrigin}/claim/${persistedClaimableLink.id}?code=${encodeURIComponent(rawCode)}`
              : `${expectedOrigin}/claim/${persistedClaimableLink.id}`;
      }
    } else if (sessionKind === 'anchor_cashout') {
      const anchorDomain =
        readNonEmptyString(actionMetadata?.['anchorDomain']) ?? record.bankDisplayName;
      const anchorKind = readNonEmptyString(actionMetadata?.['kind']) ?? 'withdraw';
      const assetCode =
        readNonEmptyString(actionMetadata?.['assetCode']) ?? prepared.intent.displayCurrency;
      const amountCents =
        readNonNegativeInt(actionMetadata?.['amountCents']) ?? prepared.intent.displayAmountCents;
      const amountStr =
        readNonEmptyString(actionMetadata?.['amount']) ?? (amountCents / 100).toFixed(2);
      const authToken = readNonEmptyString(actionMetadata?.['authToken']);
      const anchorSessionId = readNonEmptyString(actionMetadata?.['anchorSessionId']);
      const hasRampTarget = Boolean(
        options.rampService ?? c.env?.RAMP ?? c.env?.RAMP_BASE_URL?.trim()
      );
      let rampSessionData: Record<string, unknown> | null = null;

      if (hasRampTarget) {
        try {
          const rampRes = await callRampServiceJson({
            env: c.env,
            path: '/v1/ramp/anchors/sep24/session',
            body: {
              customerId: record.customerId,
              workspaceId: record.workspaceId,
              anchorDomain,
              kind: anchorKind,
              assetCode,
              amount: amountStr,
              account: wallet?.stellarAddress ?? prepared.intent.walletAddress,
              ...(authToken ? { authToken } : {}),
            },
          });
          if (rampRes.ok && isRecord(rampRes.data?.['session'])) {
            rampSessionData = rampRes.data['session'];
          }
        } catch (err) {
          console.error(
            '[wallet-approval.authorize]',
            'ramp_anchor_session_error',
            intentId,
            err instanceof Error ? err.message : String(err)
          );
        }
      }

      const resolvedAnchorId = readNonEmptyString(rampSessionData?.['id']) ?? anchorSessionId;
      persistedAnchorSession = await store.saveAnchorSession({
        ...(resolvedAnchorId ? { id: resolvedAnchorId } : {}),
        customerId: record.customerId,
        workspaceId: record.workspaceId,
        anchorDomain: readNonEmptyString(rampSessionData?.['anchorDomain']) ?? anchorDomain,
        kind: readNonEmptyString(rampSessionData?.['kind']) ?? anchorKind,
        externalTxId:
          readNonEmptyString(rampSessionData?.['externalTxId']) ??
          readNonEmptyString(actionMetadata?.['externalTxId']) ??
          null,
        interactiveUrl:
          readNonEmptyString(rampSessionData?.['interactiveUrl']) ??
          readNonEmptyString(actionMetadata?.['interactiveUrl']) ??
          null,
        assetCode: readNonEmptyString(rampSessionData?.['assetCode']) ?? assetCode,
        amountCents: readNonNegativeInt(rampSessionData?.['amountCents']) ?? amountCents,
        status:
          readNonEmptyString(rampSessionData?.['status']) ??
          readNonEmptyString(actionMetadata?.['status']) ??
          'initiated',
        memo:
          readNonEmptyString(rampSessionData?.['memo']) ??
          readNonEmptyString(actionMetadata?.['memo']) ??
          null,
        stellarTxHash: submitted.txHash,
        expiresAt:
          readNonEmptyString(rampSessionData?.['expiresAt']) ??
          readNonEmptyString(actionMetadata?.['expiresAt']) ??
          new Date(nowFn().getTime() + 3_600_000).toISOString(),
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    } else if (sessionKind === 'transfer') {
      const sourceChain = mapNetworkToSourceChain(prepared.intent.network);
      const quoteId = readNonEmptyString(actionMetadata?.['quoteId']) ?? `quote_${record.intentId}`;
      const settlementIdHash = await sha256Hex(`pasillo:stl:${record.intentId}`);
      const settlementId = `stl_${settlementIdHash.slice(0, 14)}`;
      const refHash = await sha256Hex(`pasillo:ref:${record.intentId}:${submitted.txHash}`);
      const referenceCode = `PAS-${refHash.slice(0, 8).toUpperCase()}`;
      const beneficiaryId =
        readNonEmptyString(actionMetadata?.['beneficiaryId']) ??
        (readNonEmptyString(prepared.intent.beneficiaryId) || null);
      const sendCurrency = prepared.intent.displayCurrency.trim().toUpperCase();
      const receiveCurrency =
        readNonEmptyString(actionMetadata?.['receiveCurrency'])?.toUpperCase() ?? sendCurrency;
      const sendAmountCents = prepared.intent.displayAmountCents;
      const feeCents = prepared.intent.displayFeeCents;
      const receiveAmountCents =
        readNonNegativeInt(actionMetadata?.['receiveAmountCents']) ??
        Math.max(0, sendAmountCents - feeCents);
      const corridor =
        readNonEmptyString(actionMetadata?.['corridor']) ??
        inferCorridorFromDestination(record.destinationCity, sendCurrency);
      const deliveryRail = parseDeliveryRail(actionMetadata?.['deliveryRail']);
      const fxRate = readNonEmptyString(actionMetadata?.['fxRate']) ?? '1.000000';
      const maskedAccount =
        readNonEmptyString(actionMetadata?.['maskedAccount']) ??
        maskAccountForReceipt(readNonEmptyString(actionMetadata?.['accountNumber']));
      const receiptPngPath = `/v1/receipts/${referenceCode}.png`;

      persistedSettlement = await store.saveRemittanceSettlement({
        settlementId,
        workspaceId: record.workspaceId,
        customerId: record.customerId,
        quoteId,
        beneficiaryId,
        corridor,
        deliveryRail,
        sendCurrency,
        receiveCurrency,
        sendAmountCents,
        feeCents,
        receiveAmountCents,
        fxRate,
        sourceChain,
        walletTxHash: submitted.txHash,
        idempotencyKey: `approval:${record.intentId}`,
        status: 'paid',
        referenceCode,
        providerName: record.bankDisplayName,
        providerReference: submitted.txHash,
        receiptUrl: receiptPngPath,
        metadata: {
          intentId: record.intentId,
          intentHash: prepared.intentHash,
          recipientDisplayName: record.recipientDisplayName,
          bankDisplayName: record.bankDisplayName,
          destinationCity: record.destinationCity,
          ...(maskedAccount ? { maskedAccount } : {}),
        },
        createdAt: nowIso,
        updatedAt: nowIso,
      });

      if (beneficiaryId) {
        const existingBeneficiary = await store.getBeneficiary(beneficiaryId);
        if (existingBeneficiary) {
          await store.touchBeneficiaryUsed(beneficiaryId, nowIso);
        }
      }

      qualifiedReferral = await store.qualifyReferral(
        record.customerId,
        persistedSettlement.settlementId,
        1000
      );
    } else if (sessionKind === 'session_delegation') {
      const delegationId =
        readNonEmptyString(actionMetadata?.['delegationId']) ??
        readNonEmptyString(actionMetadata?.['id']);
      const contextRuleId =
        readNonNegativeInt(actionMetadata?.['contextRuleId']) ??
        readNonNegativeInt(steps[0]?.args['contextRuleId']) ??
        (steps[0] && steps[0].contextRuleIds.length > 0 ? steps[0].contextRuleIds[0] : undefined);

      let targetDelegation = delegationId ? await store.getSessionDelegation(delegationId) : null;
      if (targetDelegation && targetDelegation.customerId !== record.customerId) {
        return c.json(
          { ok: false, error: 'Session delegation belongs to a different customer' },
          403
        );
      }
      if (!targetDelegation && !delegationId) {
        const delegateLabel =
          readNonEmptyString(actionMetadata?.['delegateLabel']) ?? record.recipientDisplayName;
        const customerDelegations = await store.listSessionDelegations(record.customerId);
        targetDelegation =
          customerDelegations.find(
            (item) => item.status === 'staged' && item.delegateLabel === delegateLabel
          ) ??
          customerDelegations.find((item) => item.status === 'staged') ??
          null;
      }

      if (targetDelegation) {
        persistedSessionDelegation =
          (await store.updateSessionDelegation(targetDelegation.id, {
            status: 'active',
            ...(contextRuleId !== undefined ? { contextRuleId } : {}),
            updatedAt: nowIso,
          })) ?? targetDelegation;
      } else {
        const delegateLabel =
          readNonEmptyString(actionMetadata?.['delegateLabel']) ?? record.recipientDisplayName;
        const delegatePublicKey =
          readNonEmptyString(actionMetadata?.['delegatePublicKey']) ??
          `ed25519:active_${record.intentId}`;
        const maxPerTxCents =
          readPositiveInt(actionMetadata?.['maxPerTxCents']) ??
          Math.max(100, prepared.intent.displayAmountCents);
        const maxDailyCents =
          readPositiveInt(actionMetadata?.['maxDailyCents']) ?? Math.max(maxPerTxCents, 10_000);
        const expiresAt =
          readNonEmptyString(actionMetadata?.['expiresAt']) ??
          new Date(nowFn().getTime() + 7 * 86_400_000).toISOString();
        persistedSessionDelegation = await store.saveSessionDelegation({
          ...(delegationId ? { id: delegationId } : {}),
          workspaceId: record.workspaceId,
          customerId: record.customerId,
          delegateLabel,
          delegatePublicKey,
          scopeKind: parseDelegationScopeKind(actionMetadata?.['scopeKind']),
          maxPerTxCents,
          maxDailyCents,
          allowedCorridors: readStringArray(
            actionMetadata?.['allowedCorridors'] ?? actionMetadata?.['allowedRecipients']
          ),
          contextRuleId: contextRuleId ?? null,
          status: 'active',
          expiresAt,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      }
    } else if (sessionKind === 'payment_request') {
      const requestId =
        readNonEmptyString(actionMetadata?.['requestId']) ??
        readNonEmptyString(actionMetadata?.['linkId']) ??
        readNonEmptyString(actionMetadata?.['claimId']);
      const existingRequest = requestId ? await store.getClaimablePaymentLink(requestId) : null;
      if (actionMetadata?.['mode'] === 'pay' && existingRequest) {
        persistedClaimableLink =
          (await store.updateClaimablePaymentLinkStatus(existingRequest.id, {
            status: 'claimed',
            claimedByCustomerId: record.customerId,
            claimTxHash: submitted.txHash,
            updatedAt: nowIso,
          })) ?? existingRequest;
        const settlementIdHash = await sha256Hex(`pasillo:stl:${record.intentId}`);
        const settlementId = `stl_${settlementIdHash.slice(0, 14)}`;
        const refHash = await sha256Hex(`pasillo:ref:${record.intentId}:${submitted.txHash}`);
        const referenceCode = `PAS-${refHash.slice(0, 8).toUpperCase()}`;
        const sendCurrency = prepared.intent.displayCurrency.trim().toUpperCase();
        persistedSettlement = await store.saveRemittanceSettlement({
          settlementId,
          workspaceId: record.workspaceId,
          customerId: record.customerId,
          quoteId: `payreq_${existingRequest.id}`,
          corridor: inferCorridorFromDestination(record.destinationCity, sendCurrency),
          deliveryRail: 'mobile_wallet',
          sendCurrency,
          receiveCurrency: sendCurrency,
          sendAmountCents: prepared.intent.displayAmountCents,
          feeCents: prepared.intent.displayFeeCents,
          receiveAmountCents: Math.max(
            0,
            prepared.intent.displayAmountCents - prepared.intent.displayFeeCents
          ),
          fxRate: '1.000000',
          sourceChain: mapNetworkToSourceChain(prepared.intent.network),
          walletTxHash: submitted.txHash,
          idempotencyKey: `approval:${record.intentId}`,
          status: 'paid',
          referenceCode,
          providerName: record.bankDisplayName,
          providerReference: submitted.txHash,
          receiptUrl: `/v1/receipts/${referenceCode}.png`,
          metadata: {
            intentId: record.intentId,
            paymentRequestId: existingRequest.id,
            recipientDisplayName: record.recipientDisplayName,
            bankDisplayName: record.bankDisplayName,
            destinationCity: record.destinationCity,
          },
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        qualifiedReferral = await store.qualifyReferral(
          record.customerId,
          persistedSettlement.settlementId,
          1000
        );
      } else if (existingRequest) {
        persistedClaimableLink =
          (await store.updateClaimablePaymentLinkStatus(existingRequest.id, {
            status: 'open',
            txHash: submitted.txHash,
            updatedAt: nowIso,
          })) ?? existingRequest;
        generatedClaimUrl = `${expectedOrigin}/pay/${persistedClaimableLink.id}`;
      } else {
        const rawCode = randomTokenHex(16);
        const claimCodeHash = await hashSecretToken(rawCode, 'pasillo:payment-request:v1');
        const ttlSeconds = readPositiveInt(actionMetadata?.['ttlSeconds']) ?? 72 * 3_600;
        const linkExpiresAt =
          readNonEmptyString(actionMetadata?.['expiresAt']) ??
          new Date(nowFn().getTime() + ttlSeconds * 1000).toISOString();
        persistedClaimableLink = await store.saveClaimablePaymentLink({
          ...(requestId ? { id: requestId } : {}),
          workspaceId: record.workspaceId,
          senderCustomerId: record.customerId,
          kind: 'payment_request',
          claimCodeHash,
          recipientHint:
            readNonEmptyString(actionMetadata?.['payerName']) ?? record.recipientDisplayName,
          assetCode: prepared.intent.asset,
          amountCents:
            readPositiveInt(actionMetadata?.['amountCents']) ?? prepared.intent.displayAmountCents,
          currency:
            readNonEmptyString(actionMetadata?.['currency']) ?? prepared.intent.displayCurrency,
          status: 'open',
          txHash: submitted.txHash,
          expiresAt: linkExpiresAt,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        generatedClaimUrl = `${expectedOrigin}/pay/${persistedClaimableLink.id}`;
      }
    }

    const senderReferral = await store.getOrCreateReferralCode(
      record.workspaceId,
      record.customerId
    );
    const referralCode = senderReferral.referralCode;
    const referenceCode = persistedSettlement?.referenceCode;
    const receiptPngUrl = referenceCode ? `/v1/receipts/${referenceCode}.png` : undefined;
    const receiptSvgUrl = referenceCode ? `/v1/receipts/${referenceCode}.svg` : undefined;

    const baseExecutionResult: Record<string, unknown> = {
      status: 'approved',
      submission: submitted,
      ...(complianceScreening ? { complianceScreening } : {}),
      ...(stepSubmissions ? { stepSubmissions } : {}),
      ...(fxConversion ? { fxConversion } : {}),
      ...(updatedOnchainPolicy ? { onchainPolicy: updatedOnchainPolicy } : {}),
      ...(persistedGuardian ? { guardian: persistedGuardian } : {}),
      ...(persistedYieldPosition ? { yieldPosition: persistedYieldPosition } : {}),
      ...(persistedClaimableLink ? { claimableLink: persistedClaimableLink } : {}),
      ...(generatedClaimUrl ? { claimUrl: generatedClaimUrl } : {}),
      ...(persistedAnchorSession ? { anchorSession: persistedAnchorSession } : {}),
      ...(persistedSettlement ? { settlement: persistedSettlement } : {}),
      ...(referenceCode ? { referenceCode } : {}),
      ...(receiptPngUrl ? { receiptPngUrl } : {}),
      ...(receiptSvgUrl ? { receiptSvgUrl } : {}),
      ...(referralCode ? { referralCode } : {}),
      ...(qualifiedReferral ? { qualifiedReferral } : {}),
      ...(persistedSessionDelegation ? { sessionDelegation: persistedSessionDelegation } : {}),
      decidedAt: nowIso,
    };

    const consumed = await store.consumeWalletApprovalSession({
      intentId,
      tokenHash: providedHash,
      nowIso,
      executionResult: baseExecutionResult,
    });
    if (!consumed) {
      return c.json({ ok: false, error: 'Approval intent expired or already consumed' }, 409);
    }

    consumedNonces.add(prepared.intent.nonce);

    if (record.approvalId) {
      await store.decideApproval({
        approvalId: record.approvalId,
        workspaceId: record.workspaceId,
        actorUserId: record.customerId,
        decision: 'approved',
      });
    }

    await store.recordAuditEvent({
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
        ...(fxConversion && typeof fxConversion['conversionId'] === 'string'
          ? { conversionId: fxConversion['conversionId'] }
          : {}),
        ...(persistedGuardian ? { guardianId: persistedGuardian.id } : {}),
        ...(persistedYieldPosition ? { yieldPositionId: persistedYieldPosition.id } : {}),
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

    let whatsappReceipt: SendWhatsAppCloudReplyResult | undefined;
    const waConfig = resolveWhatsAppConfig(c.env);
    if (record.channelThreadId && waConfig) {
      const receiptBundle = resolveActiveLocale({
        sessionLocale: record.locale,
        walletLocale: wallet?.locale,
        fallback: 'es',
      });
      const rMsgs = receiptBundle.messages.approval;
      const sMsgs = receiptBundle.messages.stellar;
      const sendLabel = isolateLtr(
        formatCents(prepared.intent.displayAmountCents, prepared.intent.displayCurrency),
        receiptBundle.language
      );

      let receiptBody: string;
      if (sessionKind === 'cctp_convert') {
        const targetLabel = convertedHoldingSummary
          ? isolateLtr(convertedHoldingSummary, receiptBundle.language)
          : record.recipientDisplayName;
        const confirmedLine = t(rMsgs.receiptConfirmedFx, {
          summary: `${sendLabel} → ${targetLabel}`,
        });
        receiptBody =
          convertedHoldingSummary && updatedBalancesSummary
            ? `${confirmedLine}\n${rMsgs.receiptUpdatedBalanceLabel} ${isolateLtr(updatedBalancesSummary, receiptBundle.language)}`
            : confirmedLine;
      } else if (sessionKind === 'transfer') {
        const receiveCents = Math.max(
          0,
          prepared.intent.displayAmountCents - prepared.intent.displayFeeCents
        );
        const receiveLabel = isolateLtr(
          formatCents(receiveCents, prepared.intent.displayCurrency),
          receiptBundle.language
        );
        receiptBody = t(rMsgs.receiptConfirmedTransfer, {
          summary: `${receiveLabel} · ${record.recipientDisplayName} (${record.bankDisplayName}, ${record.destinationCity})`,
        });
      } else if (sessionKind === 'policy_update') {
        const limitCents =
          readNonNegativeInt(updatedOnchainPolicy?.['dailyLimitCents']) ??
          prepared.intent.displayAmountCents;
        const limitCurrency =
          readNonEmptyString(updatedOnchainPolicy?.['currency']) ?? prepared.intent.displayCurrency;
        const limitLabel = isolateLtr(
          formatCents(limitCents, limitCurrency),
          receiptBundle.language
        );
        receiptBody = t(rMsgs.receiptConfirmedAction, {
          summary: t(sMsgs.spendingLimitSummary, { limit: limitLabel }),
        });
      } else if (sessionKind === 'guardian_update') {
        receiptBody = t(rMsgs.receiptConfirmedAction, {
          summary: t(sMsgs.guardianAddedSummary, {
            name: persistedGuardian?.guardianLabel ?? record.recipientDisplayName,
          }),
        });
      } else if (sessionKind === 'yield_deposit' || sessionKind === 'yield_withdraw') {
        const apyPct = `${((persistedYieldPosition?.apyBps ?? 0) / 100).toFixed(2)}%`;
        receiptBody = t(rMsgs.receiptConfirmedAction, {
          summary: t(sMsgs.savingsSummary, {
            vault: record.recipientDisplayName,
            amount: sendLabel,
            apy: isolateLtr(apyPct, receiptBundle.language),
          }),
        });
      } else if (sessionKind === 'claimable_link' || sessionKind === 'payment_request') {
        const linkSummary = generatedClaimUrl
          ? t(sMsgs.paymentLinkCreated, { amount: sendLabel, url: generatedClaimUrl })
          : `${sendLabel} · ${record.recipientDisplayName}`;
        receiptBody = t(rMsgs.receiptConfirmedAction, { summary: linkSummary });
      } else if (sessionKind === 'session_delegation') {
        receiptBody = t(rMsgs.receiptConfirmedAction, {
          summary: persistedSessionDelegation?.delegateLabel ?? record.recipientDisplayName,
        });
      } else {
        receiptBody = t(rMsgs.receiptConfirmedAction, {
          summary: t(sMsgs.anchorReadySummary, { anchor: record.bankDisplayName }),
        });
      }

      const safeReceiptBody = sanitizeCustomerWarningText(receiptBody);
      assertFiatCustomerCopy(safeReceiptBody);
      whatsappReceipt = await sendWhatsAppReceiptImpl({
        to: record.channelThreadId,
        body: safeReceiptBody,
        config: waConfig,
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      });
      await store.updateWalletApprovalSessionExecution(intentId, {
        ...baseExecutionResult,
        whatsappReceipt,
      });
    }

    return c.json(
      {
        ok: true,
        status: 'approved',
        intentId,
        submission: submitted,
        ...(complianceScreening ? { complianceScreening } : {}),
        ...(fxConversion ? { fxConversion } : {}),
        ...(convertedHoldingSummary ? { convertedHoldingSummary } : {}),
        ...(updatedBalancesSummary ? { updatedBalancesSummary } : {}),
        ...(updatedOnchainPolicy ? { onchainPolicy: updatedOnchainPolicy } : {}),
        ...(persistedGuardian ? { guardian: persistedGuardian } : {}),
        ...(persistedYieldPosition ? { yieldPosition: persistedYieldPosition } : {}),
        ...(persistedClaimableLink ? { claimableLink: persistedClaimableLink } : {}),
        ...(generatedClaimUrl ? { claimUrl: generatedClaimUrl } : {}),
        ...(persistedAnchorSession ? { anchorSession: persistedAnchorSession } : {}),
        ...(persistedSettlement ? { settlement: persistedSettlement } : {}),
        ...(referenceCode ? { referenceCode } : {}),
        ...(receiptPngUrl ? { receiptPngUrl } : {}),
        ...(receiptSvgUrl ? { receiptSvgUrl } : {}),
        ...(referralCode ? { referralCode } : {}),
        ...(qualifiedReferral ? { qualifiedReferral } : {}),
        ...(persistedSessionDelegation ? { sessionDelegation: persistedSessionDelegation } : {}),
        ...(stepSubmissions ? { stepSubmissions } : {}),
        ...(whatsappReceipt ? { whatsappReceipt } : {}),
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

    const receiptInput = buildApprovalReceiptImageInput({
      settlement,
      beneficiary,
      referralCode: referral.referralCode,
    });

    if (isPng) {
      const pngBytes = renderRemittanceReceiptPng(receiptInput);
      return new Response(new Uint8Array(pngBytes), {
        status: 200,
        headers: {
          'content-type': 'image/png',
          'cache-control': 'private, max-age=300',
        },
      });
    }

    const svg = renderRemittanceReceiptSvg(receiptInput);
    return new Response(svg, {
      status: 200,
      headers: {
        'content-type': 'image/svg+xml; charset=utf-8',
        'cache-control': 'private, max-age=300',
      },
    });
  });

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
      const saltedHash = await hashSecretToken(code, 'pasillo:claim-link:v1');
      const rawHash = await sha256Hex(code);
      if (
        !constantTimeEqual(saltedHash, link.claimCodeHash) &&
        !constantTimeEqual(rawHash, link.claimCodeHash)
      ) {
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
      link.status === 'expired' ||
      link.status === 'cancelled' ||
      link.expiresAt <= nowFn().toISOString()
    ) {
      return c.html(
        renderErrorPageHtml({ bundle, title: msgs.errorExpiredTitle, body: msgs.errorExpiredBody }),
        409
      );
    }

    return c.html(
      renderClaimPageHtml({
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
    const saltedCodeHash = await hashSecretToken(parsed.data.code, 'pasillo:claim-link:v1');
    const rawCodeHash = await sha256Hex(parsed.data.code);
    if (
      !constantTimeEqual(saltedCodeHash, link.claimCodeHash) &&
      !constantTimeEqual(rawCodeHash, link.claimCodeHash)
    ) {
      return c.json({ ok: false, error: 'Invalid claim code' }, 401);
    }
    const nowIso = nowFn().toISOString();
    if (
      link.status === 'claimed' ||
      link.status === 'expired' ||
      link.status === 'cancelled' ||
      link.expiresAt <= nowIso
    ) {
      return c.json({ ok: false, error: 'Claimable payment link expired or already claimed' }, 409);
    }
    if (link.status !== 'funded') {
      return c.json({ ok: false, error: 'Claimable payment link is not funded yet' }, 409);
    }

    const claimantWallet = await store.getCustomerWallet(parsed.data.customerId);
    if (!claimantWallet) {
      return c.json(
        { ok: false, error: 'Claimant must complete biometric onboarding before claiming funds' },
        403
      );
    }

    const claimTxHash = await sha256Hex(
      `pasillo:claim:${link.id}:${claimantWallet.customerId}:${nowIso}`
    );
    const updated = await store.updateClaimablePaymentLinkStatus(link.id, {
      status: 'claimed',
      claimedByCustomerId: claimantWallet.customerId,
      claimTxHash,
      updatedAt: nowIso,
    });
    if (!updated) {
      return c.json({ ok: false, error: 'Claimable payment link not found' }, 404);
    }

    await store.recordAuditEvent({
      workspaceId: link.workspaceId,
      actorUserId: claimantWallet.customerId,
      category: 'claimable_link',
      action: 'claimable_link.claimed',
      targetType: 'claimable_payment_link',
      targetId: link.id,
      metadata: {
        senderCustomerId: link.senderCustomerId,
        amountCents: link.amountCents,
        currency: link.currency,
        claimTxHash,
      },
    });

    return c.json({ ok: true, claim: updated }, 200);
  });

  app.get('/pay/:requestId', async (c) => {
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
    if (
      requestLink.status === 'expired' ||
      requestLink.status === 'cancelled' ||
      requestLink.expiresAt <= nowFn().toISOString()
    ) {
      return c.html(
        renderErrorPageHtml({ bundle, title: msgs.errorExpiredTitle, body: msgs.errorExpiredBody }),
        409
      );
    }

    const challengeBase64Url = bytesToBase64Url(new TextEncoder().encode(requestLink.id));
    return c.html(
      renderPayPageHtml({
        requestLink,
        requesterName: requesterWallet?.displayName ?? bundle.messages.whatsapp.defaultCustomerName,
        bundle,
        rpId: resolveRpId(c.env),
        challengeBase64Url,
      }),
      200
    );
  });

  app.post('/v1/recovery/initiate', async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = RecoverySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }
    const stellarAdapter = resolveStellarAdapter(c.env);
    const evmAdapter = resolveEvmAdapter(c.env);
    const adapter = parsed.data.family === 'evm' ? evmAdapter : stellarAdapter;
    const plan = await adapter.initiateRecovery({
      customerId: parsed.data.customerId,
      accountAddress: parsed.data.accountAddress,
      network: parsed.data.network,
      newPasskey: {
        ...parsed.data.newPasskey,
        createdAt: parsed.data.newPasskey.createdAt ?? nowFn().toISOString(),
      },
      guardianApprovals: parsed.data.guardianApprovals,
      timelockSeconds: parsed.data.timelockSeconds,
      reason: parsed.data.reason,
    });
    return c.json({ ok: true, recovery: plan }, 201);
  });

  return app;
}
