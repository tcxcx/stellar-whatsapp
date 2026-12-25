import {
  createD1HarnessStore,
  createMemoryHarnessStore,
  type CustomerWalletRecord,
  type D1DatabaseLike,
  DEMO_WORKSPACE_ID,
  ensureD1Schema,
  type HarnessStore,
  type WalletApprovalSessionRecord,
} from '@stellar-whatsapp/db';
import {
  createDiditKycClient,
  type DiditKycClient,
  type DiditTransactionScreeningResult,
} from '@stellar-whatsapp/didit';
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
  type WalletAdapter,
} from '@stellar-whatsapp/wallet-core';
import { createEvmWalletAdapter } from '@stellar-whatsapp/wallet-evm';
import { evaluateWalletPolicy, type WalletPolicyConfig } from '@stellar-whatsapp/wallet-policy';
import {
  createStellarRelayerFromEnv,
  createStellarWalletAdapter,
  type DeployStellarAccountResult,
  type PreparedSorobanStep,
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

export interface ServiceFetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface WalletApprovalEnv {
  readonly DB?: D1DatabaseLike;
  readonly ENVIRONMENT?: string;
  readonly APPROVAL_ORIGIN?: string;
  readonly APPROVAL_RP_ID?: string;
  readonly STELLAR_LIVE_RPC?: string;
  readonly STELLAR_SOROBAN_RPC_URL?: string;
  readonly STELLAR_SPONSOR_SECRET?: string;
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

export interface ConversionMetadata {
  readonly fromAsset: string;
  readonly toAsset: string;
  readonly fromAmount: string;
  readonly arcWalletAddress: string;
  readonly chainId?: 5042002 | 5042;
}

interface ParsedApprovalSession {
  readonly record: WalletApprovalSessionRecord;
  readonly prepared: PreparedTransaction;
  readonly simulation: TransactionSimulationResult;
  readonly steps: readonly PreparedSorobanStep[];
  readonly conversionMetadata?: ConversionMetadata;
}

const MOTORA_FX_SIGNATURE_HEADER = 'X-Bufi-Motora-Fx-Signature';
const MOTORA_FX_MAC_PURPOSE = 'motora-fx:corridor-engine:v1';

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
  kind: z.enum(['usdc_approve', 'cctp_deposit_for_burn']),
  scheme: z.literal('preimage-v1'),
  networkPassphrase: z.string().min(1),
  smartAccount: z.string().min(1),
  accountWasmHash: z.string().min(1),
  verifierContract: z.string().min(1),
  contractAddress: z.string().min(1),
  sacContract: z.string().min(1),
  functionName: z.enum(['approve', 'deposit_for_burn']),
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
  sessionKind: z.enum(['transfer', 'cctp_convert']).default('transfer'),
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
});

const AuthorizeIntentSchema = z.object({
  token: z.string().min(16).max(256),
  customerId: z.string().min(1).max(120),
  decision: z.enum(['approved', 'rejected']),
  passkeyProof: PasskeyProofInputSchema.optional(),
  stepProofs: z.array(PasskeyProofInputSchema).min(1).max(8).optional(),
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
  return typeof value === 'object' && value !== null;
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

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatCents(cents: number, currency: string): string {
  const symbol = currency === 'EUR' ? '€' : '$';
  return `${symbol}${(cents / 100).toFixed(2)} ${currency}`;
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

const CRYPTO_JARGON_RE =
  /\b(usdc|eurc|xlm|soroban|evm|gas|wei|gwei|cctp|passkey_hash|0x[a-f0-9]{16,}|G[A-Z2-7]{55}|C[A-Z2-7]{55})\b/i;

export function assertFiatCustomerCopy(text: string): void {
  if (CRYPTO_JARGON_RE.test(text)) {
    throw new Error(
      `Customer-facing approval copy leaked blockchain jargon or raw address: "${text.slice(0, 120)}"`
    );
  }
}

function extractVisibleHtmlText(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function safeJsonForInlineScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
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

  return {
    record,
    prepared,
    simulation,
    steps,
    conversionMetadata,
  };
}

function renderOnboardingPageHtml(input: {
  readonly sessionId: string;
  readonly customerId: string;
  readonly displayName: string;
  readonly challengeBase64Url: string;
  readonly rpId: string;
}): string {
  const sessionIdJson = safeJsonForInlineScript(input.sessionId);
  const customerIdJson = safeJsonForInlineScript(input.customerId);
  const displayNameJson = safeJsonForInlineScript(input.displayName);
  const challengeJson = safeJsonForInlineScript(input.challengeBase64Url);
  const rpIdJson = safeJsonForInlineScript(input.rpId);

  const html = `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Pasillo · Crear cuenta</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; background:#F5F5F2; color:#171717; margin:0; padding:24px; display:flex; justify-content:center; }
    .card { width:100%; max-width:420px; background:#fff; border:1px solid #E5E5E0; border-radius:16px; padding:24px; }
    .badge { display:inline-block; font-size:12px; font-weight:600; color:#0B5D3B; background:#E7F6EE; padding:4px 10px; border-radius:999px; }
    h1 { font-size:20px; margin:12px 0 8px; }
    h2 { font-size:18px; margin:0 0 8px; }
    p { font-size:15px; line-height:1.45; color:#333; }
    .actions { margin-top:20px; display:flex; flex-direction:column; gap:10px; }
    .cta { width:100%; padding:14px; border:0; border-radius:12px; background:#0B5D3B; color:#fff; font-size:16px; font-weight:600; cursor:pointer; }
    .cta:disabled { opacity:0.55; cursor:not-allowed; }
    .sub { font-size:12px; color:#666; margin-top:12px; line-height:1.45; }
    .status { color:#0B5D3B; background:#F0FAF4; border:1px solid #C6EBD5; border-radius:10px; padding:10px 12px; font-size:13px; margin-top:12px; }
    .error { color:#9B1C1C; background:#FEF2F2; border:1px solid #FECACA; border-radius:10px; padding:10px 12px; font-size:13px; margin-top:12px; }
    .receipt { margin-top:16px; background:#E7F6EE; border:1px solid #B7E4CC; border-radius:12px; padding:14px; color:#0B5D3B; }
  </style>
</head>
<body>
  <main class="card">
    <span class="badge">Cuenta protegida · Acceso biométrico</span>
    <h1>Activa tu cuenta Pasillo, ${escapeHtml(input.displayName)}</h1>
    <p>Configura tu huella o Face ID una sola vez para autorizar envíos de dinero y cambios de divisa con seguridad.</p>
    <div class="actions">
      <button id="create-btn" class="cta" type="button">Activar con huella o Face ID</button>
    </div>
    <p id="error-box" class="error" hidden role="alert"></p>
    <section id="done-box" class="receipt" hidden aria-live="polite">
      <h2>Cuenta activada</h2>
      <p>Tu cuenta Pasillo quedó protegida con huella o Face ID. Puedes cerrar esta ventana y volver a WhatsApp.</p>
    </section>
    <p class="sub">Tu número de WhatsApp nunca autoriza pagos por sí solo. Este enlace es de un solo uso.</p>
  </main>
  <script>
    (function () {
      const sessionId = ${sessionIdJson};
      const customerId = ${customerIdJson};
      const displayName = ${displayNameJson};
      const challengeBase64Url = ${challengeJson};
      const rpId = ${rpIdJson};
      const createBtn = document.getElementById('create-btn');
      const errorBox = document.getElementById('error-box');
      const doneBox = document.getElementById('done-box');

      function base64UrlToUint8Array(value) {
        const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
        const padLen = (4 - (normalized.length % 4)) % 4;
        const binary = atob(normalized + '='.repeat(padLen));
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) {
          bytes[i] = binary.charCodeAt(i);
        }
        return bytes;
      }

      function uint8ArrayToBase64Url(bytes) {
        let binary = '';
        for (let i = 0; i < bytes.length; i += 1) {
          binary += String.fromCharCode(bytes[i]);
        }
        return btoa(binary).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/g, '');
      }

      function showError(message) {
        errorBox.textContent = message;
        errorBox.hidden = false;
      }

      function clearError() {
        errorBox.textContent = '';
        errorBox.hidden = true;
      }

      createBtn.addEventListener('click', async function () {
        clearError();
        if (!window.PublicKeyCredential || !navigator.credentials) {
          showError('Tu dispositivo o navegador no soporta huella o Face ID.');
          return;
        }
        const token = new URLSearchParams(window.location.search).get('token') || '';
        if (!token) {
          showError('Falta el código de seguridad del enlace.');
          return;
        }
        createBtn.disabled = true;
        try {
          const created = await navigator.credentials.create({
            publicKey: {
              challenge: base64UrlToUint8Array(challengeBase64Url),
              rp: { id: rpId, name: 'Pasillo' },
              user: {
                id: new TextEncoder().encode(customerId),
                name: customerId,
                displayName: displayName,
              },
              pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
              authenticatorSelection: {
                residentKey: 'required',
                requireResidentKey: true,
                userVerification: 'required',
              },
              timeout: 60000,
            },
          });
          if (!created || !created.response || typeof created.response.getPublicKey !== 'function') {
            throw new Error('No pudimos activar tu acceso biométrico.');
          }
          const spkiBuffer = created.response.getPublicKey();
          if (!spkiBuffer) {
            throw new Error('Tu navegador no devolvió la llave de acceso.');
          }
          const credentialId = uint8ArrayToBase64Url(new Uint8Array(created.rawId));
          const publicKeySpkiBase64Url = uint8ArrayToBase64Url(new Uint8Array(spkiBuffer));
          const res = await fetch('/v1/onboarding/' + encodeURIComponent(sessionId) + '/complete', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              token: token,
              passkey: {
                credentialId: credentialId,
                publicKeySpkiBase64Url: publicKeySpkiBase64Url,
                rpId: rpId,
              },
            }),
          });
          const data = await res.json().catch(function () { return null; });
          if (!res.ok || !data || !data.ok) {
            throw new Error('No pudimos completar la activación. Intenta de nuevo.');
          }
          doneBox.hidden = false;
        } catch (err) {
          showError(err instanceof Error ? err.message : 'No pudimos completar la activación.');
          createBtn.disabled = false;
        }
      });
    })();
  </script>
</body>
</html>`;

  assertFiatCustomerCopy(extractVisibleHtmlText(html));
  return html;
}

function renderApprovalPageHtml(session: ParsedApprovalSession): string {
  const { record, prepared, steps } = session;
  const isConvert = record.sessionKind === 'cctp_convert';
  const receiveCents = Math.max(
    0,
    prepared.intent.displayAmountCents - prepared.intent.displayFeeCents
  );
  const currency = prepared.intent.displayCurrency;
  const sendFormatted = formatCents(prepared.intent.displayAmountCents, currency);
  const feeFormatted = formatCents(prepared.intent.displayFeeCents, currency);
  const receiveFormatted = formatCents(receiveCents, 'USD');
  const destinationLabel = record.destinationCity
    ? `${record.bankDisplayName} · ${record.destinationCity}`
    : record.bankDisplayName;
  const intentIdJson = safeJsonForInlineScript(record.intentId);

  const pageTitle = isConvert
    ? 'Pasillo · Confirmar cambio de divisa'
    : 'Pasillo · Confirmar envío';
  const heading = isConvert
    ? `Confirmar cambio a ${escapeHtml(record.recipientDisplayName)}`
    : `Confirmar envío a ${escapeHtml(record.recipientDisplayName)}`;
  const primaryRowLabel = isConvert ? 'Conviertes' : 'Envías';
  const thirdRowHtml = isConvert
    ? `<div class="row"><span>Destino</span><strong>${escapeHtml(record.recipientDisplayName)}</strong></div>`
    : `<div class="row"><span>${escapeHtml(record.recipientDisplayName)} recibe</span><strong>${escapeHtml(receiveFormatted)}</strong></div>`;
  const fourthRowLabel = isConvert ? 'Cuenta' : 'Banco destino';
  const cancelLabel = isConvert ? 'Cancelar operación' : 'Cancelar envío';
  const stepNoteHtml =
    steps.length > 1
      ? `<p class="sub">Esta operación requiere ${steps.length} confirmaciones biométricas consecutivas.</p>`
      : '';
  const receiptTitle = isConvert ? 'Cambio confirmado' : 'Liquidación confirmada';
  const receiptText = isConvert
    ? `Tu cambio de ${escapeHtml(sendFormatted)} hacia ${escapeHtml(record.recipientDisplayName)} fue confirmado. Actualizaremos tu saldo en tu cuenta Pasillo.`
    : `Tu envío de ${escapeHtml(receiveFormatted)} para ${escapeHtml(record.recipientDisplayName)} en ${escapeHtml(destinationLabel)} fue confirmado. Estamos acreditando el depósito bancario.`;
  const cancelledTitle = isConvert ? 'Operación cancelada' : 'Envío cancelado';

  const html = `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${pageTitle}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; background:#F5F5F2; color:#171717; margin:0; padding:24px; display:flex; justify-content:center; }
    .card { width:100%; max-width:420px; background:#fff; border:1px solid #E5E5E0; border-radius:16px; padding:24px; }
    .badge { display:inline-block; font-size:12px; font-weight:600; color:#0B5D3B; background:#E7F6EE; padding:4px 10px; border-radius:999px; }
    h1 { font-size:20px; margin:12px 0 8px; }
    h2 { font-size:18px; margin:0 0 8px; }
    .row { display:flex; justify-content:space-between; gap:12px; padding:10px 0; border-bottom:1px solid #F0EFEA; font-size:15px; }
    .row strong { font-weight:600; text-align:right; }
    .actions { margin-top:20px; display:flex; flex-direction:column; gap:10px; }
    .cta { width:100%; padding:14px; border:0; border-radius:12px; background:#0B5D3B; color:#fff; font-size:16px; font-weight:600; cursor:pointer; }
    .cta:disabled, .secondary:disabled { opacity:0.55; cursor:not-allowed; }
    .secondary { width:100%; padding:12px; border:1px solid #D4D4CE; border-radius:12px; background:#fff; color:#333; font-size:15px; font-weight:600; cursor:pointer; }
    .sub { font-size:12px; color:#666; margin-top:12px; line-height:1.45; }
    .status { color:#0B5D3B; background:#F0FAF4; border:1px solid #C6EBD5; border-radius:10px; padding:10px 12px; font-size:13px; margin-top:12px; }
    .error { color:#9B1C1C; background:#FEF2F2; border:1px solid #FECACA; border-radius:10px; padding:10px 12px; font-size:13px; margin-top:12px; }
    .receipt { margin-top:16px; background:#E7F6EE; border:1px solid #B7E4CC; border-radius:12px; padding:14px; color:#0B5D3B; }
    .cancelled { margin-top:16px; background:#F5F5F2; border:1px solid #D4D4CE; border-radius:12px; padding:14px; color:#333; }
  </style>
</head>
<body>
  <main class="card">
    <span class="badge">Simulación verificada · Passkey</span>
    <h1>${heading}</h1>
    <div class="row"><span>${primaryRowLabel}</span><strong>${escapeHtml(sendFormatted)}</strong></div>
    <div class="row"><span>Comisión estimada</span><strong>${escapeHtml(feeFormatted)}</strong></div>
    ${thirdRowHtml}
    <div class="row"><span>${fourthRowLabel}</span><strong>${escapeHtml(destinationLabel)}</strong></div>
    ${stepNoteHtml}
    <div class="actions">
      <button id="approve-btn" class="cta" type="button">Confirmar con huella o Face ID</button>
      <button id="cancel-btn" class="secondary" type="button">${cancelLabel}</button>
    </div>
    <p id="status-box" class="status" hidden aria-live="polite"></p>
    <p id="error-box" class="error" hidden role="alert"></p>
    <section id="receipt-box" class="receipt" hidden aria-live="polite">
      <h2>${receiptTitle}</h2>
      <p id="receipt-summary">${receiptText}</p>
    </section>
    <section id="cancelled-box" class="cancelled" hidden aria-live="polite">
      <h2>${cancelledTitle}</h2>
      <p>No se realizó ningún cargo. Puedes cerrar esta ventana y volver a WhatsApp.</p>
    </section>
    <p class="sub">Tu número de WhatsApp nunca autoriza envíos por sí solo. Esta confirmación es de un solo uso.</p>
  </main>
  <script>
    (function () {
      const intentId = ${intentIdJson};
      const approveBtn = document.getElementById('approve-btn');
      const cancelBtn = document.getElementById('cancel-btn');
      const statusBox = document.getElementById('status-box');
      const errorBox = document.getElementById('error-box');
      const receiptBox = document.getElementById('receipt-box');
      const receiptSummary = document.getElementById('receipt-summary');
      const cancelledBox = document.getElementById('cancelled-box');
      const defaultApproveLabel = approveBtn.textContent || 'Confirmar con huella o Face ID';
      let cachedPrepared = null;
      let cachedAllowCredentials = null;
      let cachedStepProofs = [];

      function base64UrlToUint8Array(value) {
        const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
        const padLen = (4 - (normalized.length % 4)) % 4;
        const binary = atob(normalized + '='.repeat(padLen));
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) {
          bytes[i] = binary.charCodeAt(i);
        }
        return bytes;
      }

      function uint8ArrayToBase64Url(bytes) {
        let binary = '';
        for (let i = 0; i < bytes.length; i += 1) {
          binary += String.fromCharCode(bytes[i]);
        }
        return btoa(binary).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/g, '');
      }

      function formatFiatAmount(cents, currency) {
        const symbol = currency === 'EUR' ? '€' : '$';
        return symbol + (cents / 100).toFixed(2) + ' ' + currency;
      }

      function setBusy(busy) {
        approveBtn.disabled = busy;
        cancelBtn.disabled = busy;
      }

      function setStatus(message) {
        statusBox.textContent = message || '';
        statusBox.hidden = !message;
      }

      function showError(message) {
        errorBox.textContent = message;
        errorBox.hidden = false;
      }

      function clearError() {
        errorBox.textContent = '';
        errorBox.hidden = true;
      }

      function formatAuthorizeError(status, authData) {
        const code = authData && typeof authData.code === 'string' ? authData.code : '';
        if (code === 'DIDIT_TRANSACTION_DECLINED') {
          return 'Esta operación fue rechazada por los controles de seguridad y cumplimiento.';
        }
        if (code === 'DIDIT_SCREENING_UNAVAILABLE') {
          return 'El servicio de verificación de cumplimiento no está disponible temporalmente. Intenta de nuevo en unos segundos.';
        }
        if (status === 409) {
          return 'Este enlace ya fue usado o expiró. Solicita uno nuevo en WhatsApp.';
        }
        if (status === 401) {
          return 'No pudimos verificar tu firma biométrica. Intenta confirmar con Face ID de nuevo.';
        }
        if (status === 403) {
          return 'Esta operación no pudo autorizarse por políticas de seguridad de tu cuenta.';
        }
        if (status === 404) {
          return 'No encontramos esta operación. Solicita un nuevo enlace en WhatsApp.';
        }
        return 'No pudimos confirmar la operación. Intenta de nuevo.';
      }

      function getToken() {
        return new URLSearchParams(window.location.search).get('token') || '';
      }

      async function loadPrepared(token) {
        const res = await fetch(
          '/v1/approvals/' + encodeURIComponent(intentId) + '/prepare?token=' + encodeURIComponent(token),
          { method: 'GET', headers: { accept: 'application/json' } }
        );
        const data = await res.json().catch(function () { return null; });
        if (!res.ok || !data || !data.ok) {
          throw new Error('Este enlace ya fue usado, expiró o no es válido.');
        }
        return data;
      }

      async function signChallenge(challengeBase64Url, rpId, allowCredentials) {
        const assertion = await navigator.credentials.get({
          publicKey: {
            challenge: base64UrlToUint8Array(challengeBase64Url),
            rpId: rpId,
            userVerification: 'required',
            allowCredentials: allowCredentials,
            timeout: 60000,
          },
        });
        if (!assertion || !assertion.response) {
          throw new Error('No se completó la verificación biométrica.');
        }
        return {
          credentialId: uint8ArrayToBase64Url(new Uint8Array(assertion.rawId)),
          clientDataJSONBase64Url: uint8ArrayToBase64Url(new Uint8Array(assertion.response.clientDataJSON)),
          authenticatorDataBase64Url: uint8ArrayToBase64Url(new Uint8Array(assertion.response.authenticatorData)),
          signatureBase64Url: uint8ArrayToBase64Url(new Uint8Array(assertion.response.signature)),
        };
      }

      approveBtn.addEventListener('click', async function () {
        clearError();
        if (!window.PublicKeyCredential || !navigator.credentials) {
          showError('Tu dispositivo o navegador no soporta huella o Face ID.');
          return;
        }
        const token = getToken();
        if (!token) {
          showError('Falta el código de seguridad del enlace.');
          return;
        }
        setBusy(true);
        try {
          let prepared = cachedPrepared;
          let allowCredentials = cachedAllowCredentials;
          if (!prepared) {
            setStatus('Preparando operación...');
            prepared = await loadPrepared(token);
            allowCredentials = Array.isArray(prepared.allowCredentials)
              ? prepared.allowCredentials.map(function (cred) {
                  return { id: base64UrlToUint8Array(cred.id), type: 'public-key' };
                })
              : [];

            if (!prepared.hasRegisteredPasskey || allowCredentials.length === 0) {
              setStatus('Activando acceso biométrico...');
              const challenge = base64UrlToUint8Array(prepared.webAuthnChallenge);
              const created = await navigator.credentials.create({
                publicKey: {
                  challenge: challenge,
                  rp: { id: prepared.rpId, name: 'Pasillo' },
                  user: {
                    id: new TextEncoder().encode(prepared.customerId),
                    name: prepared.customerId,
                    displayName: 'Cliente Pasillo',
                  },
                  pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
                  authenticatorSelection: {
                    residentKey: 'required',
                    requireResidentKey: true,
                    userVerification: 'required',
                  },
                  timeout: 60000,
                },
              });
              if (!created || !created.response || typeof created.response.getPublicKey !== 'function') {
                throw new Error('No pudimos activar tu acceso biométrico.');
              }
              const spkiBuffer = created.response.getPublicKey();
              if (!spkiBuffer) {
                throw new Error('Tu navegador no devolvió la llave de acceso.');
              }
              const newCredentialId = uint8ArrayToBase64Url(new Uint8Array(created.rawId));
              const regRes = await fetch('/v1/accounts/register', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                  customerId: prepared.customerId,
                  family: prepared.family,
                  network: prepared.network,
                  passkey: {
                    credentialId: newCredentialId,
                    publicKeySpkiBase64Url: uint8ArrayToBase64Url(new Uint8Array(spkiBuffer)),
                    rpId: prepared.rpId,
                    counter: 0,
                  },
                }),
              });
              if (!regRes.ok) {
                throw new Error('No pudimos registrar tu huella o Face ID.');
              }
              allowCredentials = [{ id: new Uint8Array(created.rawId), type: 'public-key' }];
              prepared.hasRegisteredPasskey = true;
            }
            cachedPrepared = prepared;
            cachedAllowCredentials = allowCredentials;
          }

          let passkeyProof;
          let stepProofs;
          if (Array.isArray(prepared.steps) && prepared.steps.length > 0) {
            const totalSteps = prepared.steps.length;
            for (let i = cachedStepProofs.length; i < totalSteps; i += 1) {
              const step = prepared.steps[i];
              setStatus(
                totalSteps > 1
                  ? 'Confirmando paso ' + (i + 1) + ' de ' + totalSteps + ' con Face ID...'
                  : 'Confirmando con Face ID...'
              );
              try {
                const proof = await signChallenge(
                  step.challengeBase64Url,
                  prepared.rpId,
                  allowCredentials
                );
                cachedStepProofs.push(proof);
              } catch (stepErr) {
                if (cachedStepProofs.length > 0 && cachedStepProofs.length < totalSteps) {
                  const completed = cachedStepProofs.length;
                  const nextStep = completed + 1;
                  setStatus(
                    'Paso ' +
                      completed +
                      ' de ' +
                      totalSteps +
                      ' confirmado. Toca de nuevo para confirmar el paso ' +
                      nextStep +
                      ' de ' +
                      totalSteps +
                      ' con Face ID.'
                  );
                  approveBtn.textContent =
                    'Confirmar paso ' + nextStep + ' de ' + totalSteps + ' con Face ID';
                  setBusy(false);
                  return;
                }
                if (stepErr && stepErr.name === 'NotAllowedError') {
                  throw new Error(
                    'No se completó la verificación con Face ID. Toca el botón para intentar de nuevo.'
                  );
                }
                throw stepErr;
              }
            }
            stepProofs = cachedStepProofs.slice();
            passkeyProof = stepProofs[0];
          } else {
            setStatus('Confirmando con Face ID...');
            passkeyProof = await signChallenge(
              prepared.webAuthnChallenge,
              prepared.rpId,
              allowCredentials
            );
          }

          setStatus(
            prepared.sessionKind === 'cctp_convert'
              ? 'Ejecutando cambio en Stellar y Arc (puede tardar 15-30 segundos)...'
              : 'Confirmando envío...'
          );

          const payload = {
            token: token,
            customerId: prepared.customerId,
            decision: 'approved',
            passkeyProof: passkeyProof,
          };
          if (stepProofs) {
            payload.stepProofs = stepProofs;
          }

          const authRes = await fetch(
            '/v1/approvals/' + encodeURIComponent(intentId) + '/authorize',
            {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(payload),
            }
          );
          const authData = await authRes.json().catch(function () { return null; });
          if (!authRes.ok || !authData || !authData.ok) {
            if (authRes.status === 401 || authRes.status === 409) {
              cachedStepProofs = [];
              cachedPrepared = null;
              cachedAllowCredentials = null;
              approveBtn.textContent = defaultApproveLabel;
            }
            throw new Error(formatAuthorizeError(authRes.status, authData));
          }

          cachedStepProofs = [];
          setStatus('');
          const view = prepared.customerView;
          if (prepared.sessionKind === 'cctp_convert') {
            const sentLabel = formatFiatAmount(view.sendAmountCents, view.currency);
            const receivedLabel =
              typeof authData.convertedHoldingSummary === 'string' &&
              authData.convertedHoldingSummary.trim()
                ? authData.convertedHoldingSummary.trim()
                : view.recipientName;
            const balanceSuffix =
              typeof authData.updatedBalancesSummary === 'string' &&
              authData.updatedBalancesSummary.trim()
                ? ' Saldo actualizado: ' + authData.updatedBalancesSummary.trim() + '.'
                : ' Tu saldo actualizado ya está disponible en tu cuenta Pasillo.';
            receiptSummary.textContent =
              'Tu cambio de ' +
              sentLabel +
              ' a ' +
              receivedLabel +
              ' fue confirmado.' +
              balanceSuffix;
          } else {
            const netFormatted = formatFiatAmount(view.receiveAmountCents, 'USD');
            receiptSummary.textContent =
              'Tu envío de ' +
              netFormatted +
              ' para ' +
              view.recipientName +
              ' en ' +
              view.bankName +
              ' · ' +
              view.destinationCity +
              ' fue confirmado. Estamos acreditando el depósito bancario.';
          }
          receiptBox.hidden = false;
          setBusy(true);
        } catch (err) {
          setStatus('');
          showError(err instanceof Error ? err.message : 'No pudimos completar la confirmación.');
          setBusy(false);
        }
      });

      cancelBtn.addEventListener('click', async function () {
        clearError();
        setStatus('');
        const token = getToken();
        if (!token) {
          showError('Falta el código de seguridad del enlace.');
          return;
        }
        setBusy(true);
        try {
          const prepared = cachedPrepared || (await loadPrepared(token));
          const rejectRes = await fetch(
            '/v1/approvals/' + encodeURIComponent(intentId) + '/authorize',
            {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                token: token,
                customerId: prepared.customerId,
                decision: 'rejected',
              }),
            }
          );
          const rejectData = await rejectRes.json().catch(function () { return null; });
          if (!rejectRes.ok || !rejectData || !rejectData.ok) {
            throw new Error(
              rejectRes.status === 409
                ? 'Este enlace ya fue usado o expiró.'
                : 'No pudimos cancelar la operación.'
            );
          }
          cachedStepProofs = [];
          cancelledBox.hidden = false;
          setBusy(true);
        } catch (err) {
          showError(err instanceof Error ? err.message : 'No pudimos cancelar la operación.');
          setBusy(false);
        }
      });
    })();
  </script>
</body>
</html>`;

  assertFiatCustomerCopy(extractVisibleHtmlText(html));
  return html;
}

interface LegalPageSection {
  readonly heading: string;
  readonly paragraphs: readonly string[];
}

interface LegalPageSpec {
  readonly title: string;
  readonly updated: string;
  readonly summary: string;
  readonly sections: readonly LegalPageSection[];
}

const LEGAL_PAGES: Readonly<Record<'privacy' | 'terms' | 'data-deletion', LegalPageSpec>> = {
  privacy: {
    title: 'Pasillo Privacy Policy',
    updated: 'December 25, 2026',
    summary:
      'Pasillo provides WhatsApp-based multicurrency account and transfer workflows protected by biometric passkeys.',
    sections: [
      {
        heading: 'Information We Process',
        paragraphs: [
          'When you message Pasillo on WhatsApp, we process your WhatsApp phone number, profile display name, and message content solely to respond to your requests and stage account operations you explicitly initiate.',
          'When you activate your account, we store your WebAuthn public passkey credential, smart account addresses, and short-lived approval session metadata. Private passkey material remains on your device.',
        ],
      },
      {
        heading: 'Compliance and Telemetry',
        paragraphs: [
          'Identity verification and transaction risk screening are performed through Didit when required. Operational telemetry hashes phone numbers with SHA-256 and redacts tokens and secrets before storage.',
          'We do not sell personal data or share WhatsApp message content with advertisers.',
        ],
      },
      {
        heading: 'Your Rights and Contact',
        paragraphs: [
          'You may request access to or deletion of off-chain account metadata at any time by emailing tomas@bufi.tech from an email associated with your request or by following our Data Deletion instructions.',
        ],
      },
    ],
  },
  terms: {
    title: 'Pasillo Terms of Service',
    updated: 'December 25, 2026',
    summary:
      'These terms govern your use of the Pasillo WhatsApp assistant and passkey approval web pages.',
    sections: [
      {
        heading: 'Self-Custody Authorization',
        paragraphs: [
          'Pasillo never executes a transfer or currency conversion without explicit human confirmation through your device passkey (Face ID, Touch ID, or platform authenticator).',
          'You are responsible for maintaining access to your WhatsApp account and device passkeys.',
        ],
      },
      {
        heading: 'Testnet and Compliance Controls',
        paragraphs: [
          'Sandbox and testnet deployments are provided for evaluation and development. Transactions may be blocked or delayed when automated compliance screening flags elevated risk.',
        ],
      },
      {
        heading: 'Contact',
        paragraphs: ['Questions about these terms may be sent to tomas@bufi.tech.'],
      },
    ],
  },
  'data-deletion': {
    title: 'Pasillo User Data Deletion Instructions',
    updated: 'December 25, 2026',
    summary: 'Follow these steps to request deletion of your off-chain Pasillo and WhatsApp data.',
    sections: [
      {
        heading: 'How to Request Deletion',
        paragraphs: [
          'Send an email to tomas@bufi.tech with the subject line "Pasillo Data Deletion" and include the WhatsApp phone number used with Pasillo.',
          'Within 7 calendar days we delete your off-chain WhatsApp mapping, pending approval sessions, conversion history, and local compliance cache from our database and confirm completion by email.',
        ],
      },
      {
        heading: 'On-Chain Records',
        paragraphs: [
          'Transactions already broadcast to public networks cannot be altered or erased, but all off-chain links between your WhatsApp identity and those records are removed upon deletion.',
        ],
      },
    ],
  },
};

function renderLegalPageHtml(slug: keyof typeof LEGAL_PAGES): string {
  const page = LEGAL_PAGES[slug];
  const sectionsHtml = page.sections
    .map(
      (section) =>
        `<section><h2>${escapeHtml(section.heading)}</h2>${section.paragraphs
          .map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`)
          .join('')}</section>`
    )
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(page.title)}</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #f8fafc; color: #0f172a; line-height: 1.6; }
    main { max-width: 720px; margin: 40px auto; padding: 32px 24px; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; }
    h1 { margin: 0 0 8px; font-size: 28px; }
    h2 { margin: 24px 0 8px; font-size: 18px; }
    p { margin: 0 0 12px; color: #334155; }
    .meta { font-size: 14px; color: #64748b; margin-bottom: 20px; }
    nav { margin-top: 28px; padding-top: 16px; border-top: 1px solid #e2e8f0; font-size: 14px; display: flex; gap: 16px; flex-wrap: wrap; }
    nav a { color: #0f766e; text-decoration: none; font-weight: 600; }
  </style>
</head>
<body>
  <main>
    <h1>${escapeHtml(page.title)}</h1>
    <p class="meta">Effective date: ${escapeHtml(page.updated)} · Contact: tomas@bufi.tech</p>
    <p>${escapeHtml(page.summary)}</p>
    ${sectionsHtml}
    <nav>
      <a href="/privacy">Privacy Policy</a>
      <a href="/terms">Terms of Service</a>
      <a href="/data-deletion">Data Deletion</a>
    </nav>
  </main>
</body>
</html>`;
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

export function createWalletApprovalApp(options: CreateWalletApprovalAppOptions = {}) {
  const app = new Hono<{ Bindings: WalletApprovalEnv }>();
  const evmAdapter = options.evmAdapter ?? createEvmWalletAdapter({ mode: 'deterministic' });
  const policy = options.policy ?? DEFAULT_POLICY;
  const nowFn = options.now ?? (() => new Date());
  const sendWhatsAppReceiptImpl = options.sendWhatsAppReceiptImpl ?? sendWhatsAppTextReceipt;
  const defaultMemoryStore = createMemoryHarnessStore();
  const d1StoreCache = new WeakMap<D1DatabaseLike, Promise<HarnessStore>>();
  const stellarAdapterCache = new Map<string, StellarWalletAdapter>();
  const secretSlotMap = new Map<string, number>();
  let nextSecretSlot = 1;
  const consumedNonces = new Set<string>();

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

  async function hydrateCustomerPasskey(input: {
    readonly wallet: CustomerWalletRecord | null;
    readonly stellarAdapter: WalletAdapter;
    readonly targetAddress?: string;
    readonly family: 'stellar' | 'evm';
    readonly network: CanonicalTransferIntent['network'];
    readonly fallbackRpId: string;
  }): Promise<PasskeyPublicCredential | undefined> {
    const { wallet, stellarAdapter, targetAddress, family, network, fallbackRpId } = input;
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

  app.get('/privacy', (c) => c.html(renderLegalPageHtml('privacy'), 200));
  app.get('/terms', (c) => c.html(renderLegalPageHtml('terms'), 200));
  app.get('/data-deletion', (c) => c.html(renderLegalPageHtml('data-deletion'), 200));

  app.post('/v1/onboarding/sessions', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = CreateOnboardingSessionSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }

    const displayName = parsed.data.displayName ?? 'Cliente Pasillo';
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
        challengeBase64Url,
      },
      simulation: { ok: true },
      steps: [],
      executionResult: null,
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
    const store = await resolveStore(c.env);
    const session = await store.getWalletApprovalSession(sessionId);
    if (!session || session.sessionKind !== 'onboarding') {
      return c.html('<h1>Enlace no encontrado</h1>', 404);
    }
    const providedHash = await sha256Hex(token);
    if (!constantTimeEqual(providedHash, session.tokenHash)) {
      return c.html('<h1>Enlace inválido</h1>', 401);
    }
    if (session.consumedAt || session.expiresAt <= nowFn().toISOString()) {
      return c.html('<h1>Este enlace ya fue usado o expiró</h1>', 409);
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
        displayName: session.recipientDisplayName || 'Cliente Pasillo',
        challengeBase64Url,
        rpId: resolveRpId(c.env),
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
      },
    });

    let whatsappReceipt: SendWhatsAppCloudReplyResult | undefined;
    const waConfig = resolveWhatsAppConfig(c.env);
    if (whatsappUserId && waConfig) {
      const greeting = displayName ? `Hola ${displayName}, tu` : 'Tu';
      const welcomeBody = `${greeting} cuenta Pasillo quedó activa y protegida con tu huella o Face ID. Ya puedes consultar tu saldo, enviar dinero o cambiar divisas desde este chat.`;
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
      if (step.intentHash !== prepared.intentHash) {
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
      },
      simulation: { ...simulation },
      steps: resolvedSteps as unknown as ReadonlyArray<Record<string, unknown>>,
      executionResult: null,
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

    const { prepared, simulation, steps } = parsedSession;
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
    const store = await resolveStore(c.env);
    const record = await store.getWalletApprovalSession(intentId);
    if (!record || record.sessionKind === 'onboarding') {
      return c.html('<h1>Enlace no encontrado</h1>', 404);
    }
    const providedHash = await sha256Hex(token);
    if (!constantTimeEqual(providedHash, record.tokenHash)) {
      return c.html('<h1>Enlace inválido</h1>', 401);
    }
    if (record.consumedAt || record.expiresAt <= nowFn().toISOString()) {
      return c.html('<h1>Este enlace ya fue usado o expiró</h1>', 409);
    }

    const parsedSession = parseStoredApprovalSession(record);
    if (!parsedSession) {
      return c.html('<h1>Enlace inválido</h1>', 500);
    }

    return c.html(renderApprovalPageHtml(parsedSession), 200);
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
    const { prepared, simulation, steps, conversionMetadata } = parsedSession;
    const isMultiStepCctp = record.sessionKind === 'cctp_convert' && steps.length > 0;

    let stepProofInputs: ReadonlyArray<z.infer<typeof PasskeyProofInputSchema>> | undefined;
    if (isMultiStepCctp) {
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
    const hydratedPasskey = await hydrateCustomerPasskey({
      wallet,
      stellarAdapter,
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

    if (isMultiStepCctp) {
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
          intentHash: prepared.intentHash,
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
        return c.json(
          {
            ok: false,
            error: message,
          },
          401
        );
      }

      if (wallet && latestCounter > wallet.passkeyCounter) {
        await store.updateCustomerWalletPasskeyCounter(record.customerId, latestCounter);
      }

      stepSubmissions = submittedSteps;
      const burnStep =
        submittedSteps.find((s) => s.kind === 'cctp_deposit_for_burn') ??
        submittedSteps[submittedSteps.length - 1]!;
      submitted = {
        intentId: prepared.intent.intentId,
        intentHash: prepared.intentHash,
        network: burnStep.network,
        txHash: burnStep.txHash,
        ledgerOrBlock: burnStep.ledger,
        status: burnStep.status,
        explorerUrl: burnStep.explorerUrl,
        submittedAt: burnStep.submittedAt,
      };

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
              sourceBurnTxHash: burnStep.txHash,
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
    } else {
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
        return c.json(
          {
            ok: false,
            error: message,
          },
          401
        );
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
    }

    const baseExecutionResult: Record<string, unknown> = {
      status: 'approved',
      submission: submitted,
      ...(complianceScreening ? { complianceScreening } : {}),
      ...(stepSubmissions ? { stepSubmissions } : {}),
      ...(fxConversion ? { fxConversion } : {}),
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
      action:
        record.sessionKind === 'cctp_convert'
          ? 'approval.cctp_convert.approved'
          : 'approval.transfer.approved',
      targetType: 'wallet_approval_session',
      targetId: intentId,
      metadata: {
        approvalId: record.approvalId,
        intentHash: prepared.intentHash,
        txHash: submitted.txHash,
        ...(fxConversion && typeof fxConversion['conversionId'] === 'string'
          ? { conversionId: fxConversion['conversionId'] }
          : {}),
      },
    });

    let whatsappReceipt: SendWhatsAppCloudReplyResult | undefined;
    const waConfig = resolveWhatsAppConfig(c.env);
    if (record.channelThreadId && waConfig) {
      const sendLabel = formatCents(
        prepared.intent.displayAmountCents,
        prepared.intent.displayCurrency
      );
      let receiptBody: string;
      if (record.sessionKind === 'cctp_convert') {
        receiptBody = convertedHoldingSummary
          ? updatedBalancesSummary
            ? `Tu cambio de ${sendLabel} a ${convertedHoldingSummary} fue confirmado con tu huella o Face ID.\n*Saldo actualizado:* ${updatedBalancesSummary}`
            : `Tu cambio de ${sendLabel} a ${convertedHoldingSummary} fue confirmado con tu huella o Face ID. Tu saldo actualizado ya está disponible en tu cuenta Pasillo.`
          : `Tu cambio de ${sendLabel} hacia ${record.recipientDisplayName} fue confirmado con tu huella o Face ID. Tu saldo se acreditará en breve.`;
      } else {
        const receiveCents = Math.max(
          0,
          prepared.intent.displayAmountCents - prepared.intent.displayFeeCents
        );
        const receiveLabel = formatCents(receiveCents, prepared.intent.displayCurrency);
        receiptBody = `Tu envío de ${receiveLabel} para ${record.recipientDisplayName} en ${record.bankDisplayName} (${record.destinationCity}) fue confirmado con tu huella o Face ID.`;
      }
      assertFiatCustomerCopy(receiptBody);
      whatsappReceipt = await sendWhatsAppReceiptImpl({
        to: record.channelThreadId,
        body: receiptBody,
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
        ...(stepSubmissions ? { stepSubmissions } : {}),
        ...(whatsappReceipt ? { whatsappReceipt } : {}),
      },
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
