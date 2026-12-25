import type {
  CustomerWalletRecord,
  HarnessStore,
  InboundDepositNetwork,
  InboundDepositRecord,
  InboundDepositSource,
} from '@stellar-whatsapp/db';
import { constantTimeEqualHex } from '@stellar-whatsapp/harness';
import type { WalletPortfolioSummary } from '@stellar-whatsapp/intelligence';
import {
  type ArcNetwork,
  EVM_PINNED_CONTRACTS,
  scanArcInboundDeposits,
} from '@stellar-whatsapp/wallet-evm';
import {
  decodeSorobanSacDepositEvent,
  type RawSorobanContractEvent,
  scanStellarInboundDeposits,
  type StellarNetwork,
} from '@stellar-whatsapp/wallet-stellar';
import {
  type ChannelAdapterConfig,
  type SendWhatsAppCloudReplyResult,
  sendWhatsAppTextReceipt,
} from '@stellar-whatsapp/whatsapp';

export interface DepositNetworkMeta {
  readonly label: string;
  readonly explorerTxBaseUrl: string;
}

export interface DepositAssetMeta {
  readonly asset: string;
  readonly currency: string;
  readonly decimals: number;
  readonly prefix: string;
}

export type DepositNotificationLocale = 'es' | 'en';

export interface FormatInboundDepositMessageInput {
  readonly network: InboundDepositNetwork;
  readonly asset: string;
  readonly amountDisplayCents: number;
  readonly currency: string;
  readonly txHash: string;
  readonly senderAddress?: string | null;
  readonly newBalanceText?: string | null;
  readonly locale?: DepositNotificationLocale;
}

export interface ParsedExternalDeposit {
  readonly network: InboundDepositNetwork;
  readonly asset: string;
  readonly currency: string;
  readonly amountMinor: string;
  readonly amountDisplayCents: number;
  readonly txHash: string;
  readonly logIndex: number;
  readonly senderAddress: string | null;
  readonly recipientAddress: string;
  readonly source: InboundDepositSource;
}

export type AlchemySignatureVerificationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string };

export interface RegisterAlchemyWebhookAddressesInput {
  readonly authToken: string;
  readonly webhookId: string;
  readonly addressesToAdd: ReadonlyArray<string>;
  readonly fetchImpl?: typeof fetch;
}

export type RegisterAlchemyWebhookAddressesResult =
  | {
      readonly ok: true;
      readonly status: number;
      readonly syncedAddresses: ReadonlyArray<string>;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly error: string;
    };

export type WalletPortfolioProviderFn = (query: {
  readonly workspaceId: string;
  readonly actorId: string;
  readonly customerId?: string;
}) => Promise<WalletPortfolioSummary | null>;

export interface ProcessInboundDepositNotificationInput {
  readonly store: HarnessStore;
  readonly wallet: CustomerWalletRecord;
  readonly network: InboundDepositNetwork;
  readonly asset: string;
  readonly amountMinor: string;
  readonly amountDisplayCents: number;
  readonly currency: string;
  readonly txHash: string;
  readonly logIndex?: number;
  readonly senderAddress?: string | null;
  readonly source: InboundDepositSource;
  readonly locale?: DepositNotificationLocale;
  readonly adapterConfig: ChannelAdapterConfig;
  readonly walletPortfolioProvider?: WalletPortfolioProviderFn | null;
  readonly sendWhatsAppReceiptImpl?: typeof sendWhatsAppTextReceipt;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => Date;
}

export interface ProcessInboundDepositNotificationResult {
  readonly deposit: InboundDepositRecord;
  readonly duplicate: boolean;
  readonly notified: boolean;
  readonly reason?: string;
  readonly delivery?: SendWhatsAppCloudReplyResult;
}

export interface ReconcileInboundDepositsInput {
  readonly store: HarnessStore;
  readonly adapterConfig: ChannelAdapterConfig;
  readonly customerId?: string;
  readonly address?: string;
  readonly lookbackLedgers?: number;
  readonly lookbackBlocks?: number;
  readonly locale?: DepositNotificationLocale;
  readonly stellarRpcUrl?: string;
  readonly stellarMainnetRpcUrl?: string;
  readonly arcRpcUrl?: string;
  readonly arcMainnetRpcUrl?: string;
  readonly walletPortfolioProvider?: WalletPortfolioProviderFn | null;
  readonly sendWhatsAppReceiptImpl?: typeof sendWhatsAppTextReceipt;
  readonly scanStellarDepositsImpl?: typeof scanStellarInboundDeposits;
  readonly scanArcDepositsImpl?: typeof scanArcInboundDeposits;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => Date;
}

export interface ReconcileInboundDepositsSummary {
  readonly checkedWallets: number;
  readonly scannedEvents: number;
  readonly notified: number;
  readonly duplicates: number;
  readonly failed: number;
  readonly errors: ReadonlyArray<{ readonly network: string; readonly error: string }>;
  readonly deposits: ReadonlyArray<ProcessInboundDepositNotificationResult>;
}

export const DEPOSIT_NETWORK_META: Readonly<Record<InboundDepositNetwork, DepositNetworkMeta>> = {
  'stellar-testnet': {
    label: 'Stellar Testnet',
    explorerTxBaseUrl: 'https://stellar.expert/explorer/testnet/tx/',
  },
  'stellar-mainnet': {
    label: 'Stellar',
    explorerTxBaseUrl: 'https://stellar.expert/explorer/public/tx/',
  },
  'arc-testnet': {
    label: 'Arc Testnet',
    explorerTxBaseUrl: 'https://testnet.arcscan.app/tx/',
  },
  'arc-mainnet': {
    label: 'Arc',
    explorerTxBaseUrl: 'https://arcscan.app/tx/',
  },
};

export const ALCHEMY_NETWORK_MAP: Readonly<Record<string, InboundDepositNetwork>> = {
  ARC_TESTNET: 'arc-testnet',
  ARC_MAINNET: 'arc-mainnet',
};

const KNOWN_DEPOSIT_ASSETS: Readonly<
  Record<string, (network: InboundDepositNetwork) => DepositAssetMeta>
> = {
  USDC: (network) => ({
    asset: 'USDC',
    currency: 'USD',
    decimals: network.startsWith('stellar-') ? 7 : 6,
    prefix: '$',
  }),
  EURC: () => ({
    asset: 'EURC',
    currency: 'EUR',
    decimals: 6,
    prefix: '€',
  }),
  XLM: () => ({
    asset: 'XLM',
    currency: 'XLM',
    decimals: 7,
    prefix: '',
  }),
};

const CURRENCY_PREFIX_TABLE: Readonly<Record<string, string>> = {
  USD: '$',
  EUR: '€',
  GBP: '£',
  XLM: '',
};

const TEXT_ENCODER = new TextEncoder();
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const POSITIVE_DIGITS_RE = /^\d+$/;
const INTEGER_WITH_ZERO_FRAC_RE = /^(\d+)\.0+$/;
const DECIMAL_INPUT_RE = /^(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/;
const HEX_QUANTITY_RE = /^0x[0-9a-fA-F]+$/;
const EVENT_ID_LOG_INDEX_RE = /(?:-event-|[_-])(\d+)$/;
const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const STELLAR_ADDRESS_RE = /^[GC][A-Z2-7]{55}$/;
const ZERO_EVM_ADDRESS = '0x0000000000000000000000000000000000000000';
const ALCHEMY_UPDATE_WEBHOOK_ADDRESSES_URL =
  'https://dashboard.alchemy.com/api/update-webhook-addresses';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isArcNetwork(network: InboundDepositNetwork): network is ArcNetwork {
  return network === 'arc-testnet' || network === 'arc-mainnet';
}

function isStellarNetwork(value: unknown): value is StellarNetwork {
  return value === 'stellar-testnet' || value === 'stellar-mainnet';
}

function parseInboundDepositNetwork(value: unknown): InboundDepositNetwork | null {
  const raw = asNonEmptyString(value)?.toLowerCase();
  if (
    raw === 'stellar-testnet' ||
    raw === 'stellar-mainnet' ||
    raw === 'arc-testnet' ||
    raw === 'arc-mainnet'
  ) {
    return raw;
  }
  return null;
}

export function parseEventLogIndexFromId(eventId: string | undefined): number {
  if (typeof eventId !== 'string') {
    return 0;
  }
  const trimmed = eventId.trim();
  const match = EVENT_ID_LOG_INDEX_RE.exec(trimmed);
  if (!match?.[1]) {
    return 0;
  }
  const parsed = BigInt(match[1]);
  return parsed <= MAX_SAFE_BIGINT ? Number(parsed) : 0;
}

function parseOptionalHexOrDecimalNonNegativeInt(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  }
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (HEX_QUANTITY_RE.test(trimmed)) {
    const parsed = BigInt(trimmed);
    return parsed <= MAX_SAFE_BIGINT ? Number(parsed) : null;
  }
  if (POSITIVE_DIGITS_RE.test(trimmed)) {
    const parsed = BigInt(trimmed);
    return parsed <= MAX_SAFE_BIGINT ? Number(parsed) : null;
  }
  return null;
}

function resolveEntryLogIndex(entry: Record<string, unknown>): number {
  const explicit =
    parseOptionalHexOrDecimalNonNegativeInt(entry['logIndex']) ??
    parseOptionalHexOrDecimalNonNegativeInt(entry['log_index']);
  if (explicit !== null) {
    return explicit;
  }
  const eventId = asNonEmptyString(entry['eventId'] ?? entry['event_id'] ?? entry['id']);
  return parseEventLogIndexFromId(eventId ?? undefined);
}

function parseIntegerMinorValue(value: unknown): string | null {
  if (typeof value === 'bigint') {
    return value > 0n ? value.toString() : null;
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value <= 0) {
      return null;
    }
    return BigInt(value).toString();
  }
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (POSITIVE_DIGITS_RE.test(trimmed) || HEX_QUANTITY_RE.test(trimmed)) {
    const parsed = BigInt(trimmed);
    return parsed > 0n ? parsed.toString() : null;
  }
  const zeroFrac = INTEGER_WITH_ZERO_FRAC_RE.exec(trimmed);
  if (zeroFrac?.[1]) {
    const parsed = BigInt(zeroFrac[1]);
    return parsed > 0n ? parsed.toString() : null;
  }
  return null;
}

function parseGoldskyAmountMinor(entry: Record<string, unknown>, decimals: number): string | null {
  const explicitMinor = entry['amountMinor'] ?? entry['amount_minor'];
  if (explicitMinor !== undefined && explicitMinor !== null) {
    return parseIntegerMinorValue(explicitMinor);
  }
  const rawAmount = entry['amount'];
  if (rawAmount === undefined || rawAmount === null) {
    return null;
  }
  if (typeof rawAmount === 'string') {
    const trimmed = rawAmount.trim();
    if (POSITIVE_DIGITS_RE.test(trimmed) || HEX_QUANTITY_RE.test(trimmed)) {
      const parsed = BigInt(trimmed);
      return parsed > 0n ? parsed.toString() : null;
    }
    return decimalAmountToMinor(trimmed, decimals);
  }
  if (typeof rawAmount === 'number') {
    if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
      return null;
    }
    if (Number.isSafeInteger(rawAmount)) {
      return BigInt(rawAmount).toString();
    }
    return decimalAmountToMinor(rawAmount, decimals);
  }
  return null;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return out;
}

async function computeHmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    TEXT_ENCODER.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const digest = await crypto.subtle.sign('HMAC', key, TEXT_ENCODER.encode(message));
  return bytesToHex(new Uint8Array(digest));
}

function scaleMinorUnits(raw: bigint, fromDecimals: number, toDecimals: number): bigint {
  if (raw <= 0n) {
    return 0n;
  }
  if (fromDecimals === toDecimals) {
    return raw;
  }
  if (fromDecimals < toDecimals) {
    return raw * 10n ** BigInt(toDecimals - fromDecimals);
  }
  const divisor = 10n ** BigInt(fromDecimals - toDecimals);
  return (raw + divisor / 2n) / divisor;
}

function formatCentsUnsigned(amountDisplayCents: number, currency: string): string {
  const code = currency.trim().toUpperCase();
  const prefix = CURRENCY_PREFIX_TABLE[code] ?? '';
  const safeCents =
    Number.isFinite(amountDisplayCents) && amountDisplayCents > 0
      ? BigInt(Math.trunc(amountDisplayCents))
      : 0n;
  const whole = safeCents / 100n;
  const frac = (safeCents % 100n).toString().padStart(2, '0');
  return `${prefix}${whole.toString()}.${frac} ${code}`;
}

function maskAddress(address: string): string {
  const trimmed = address.trim();
  if (trimmed.length <= 13) {
    return trimmed;
  }
  return `${trimmed.slice(0, 6)}...${trimmed.slice(-4)}`;
}

function parseHexOrDecimalNonNegativeInt(value: unknown): number {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? value : 0;
  }
  if (typeof value !== 'string') {
    return 0;
  }
  const trimmed = value.trim();
  if (HEX_QUANTITY_RE.test(trimmed)) {
    const parsed = BigInt(trimmed);
    return parsed <= MAX_SAFE_BIGINT ? Number(parsed) : 0;
  }
  if (POSITIVE_DIGITS_RE.test(trimmed)) {
    const parsed = Number.parseInt(trimmed, 10);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
  }
  return 0;
}

function parseOptionalInt(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) {
    return value;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (POSITIVE_DIGITS_RE.test(trimmed)) {
      const parsed = Number.parseInt(trimmed, 10);
      if (Number.isSafeInteger(parsed) && parsed >= 0) {
        return parsed;
      }
    }
  }
  return undefined;
}

function normalizeEvmAddressList(addresses: ReadonlyArray<string>): string[] {
  const unique = new Set<string>();
  for (const raw of addresses) {
    const trimmed = raw.trim();
    if (EVM_ADDRESS_RE.test(trimmed)) {
      unique.add(trimmed.toLowerCase());
    }
  }
  return Array.from(unique);
}

function extractPortfolioBalanceText(
  portfolio: WalletPortfolioSummary,
  currency: string
): string | null {
  const targetCurrency = currency.trim().toUpperCase();
  const matched = portfolio.balances.find(
    (entry) => entry.currency.trim().toUpperCase() === targetCurrency
  );
  if (matched && matched.formattedAmount.trim().length > 0) {
    const formatted = matched.formattedAmount.trim();
    return formatted.toUpperCase().endsWith(` ${targetCurrency}`)
      ? formatted
      : `${formatted} ${targetCurrency}`;
  }
  if (
    typeof portfolio.totalDisplayUsdCents === 'number' &&
    Number.isFinite(portfolio.totalDisplayUsdCents) &&
    portfolio.totalDisplayUsdCents >= 0
  ) {
    return formatCentsUnsigned(portfolio.totalDisplayUsdCents, 'USD');
  }
  return null;
}

export function resolveDepositAssetMeta(
  network: InboundDepositNetwork,
  asset: string
): DepositAssetMeta {
  const normalized = asset.trim().toUpperCase();
  const resolver = KNOWN_DEPOSIT_ASSETS[normalized];
  if (resolver) {
    return resolver(network);
  }
  return {
    asset: normalized,
    currency: normalized,
    decimals: 6,
    prefix: '',
  };
}

export function minorToDisplayCents(amountMinor: string, decimals: number): number {
  if (!Number.isInteger(decimals) || decimals < 0) {
    return 0;
  }
  const trimmed = amountMinor.trim();
  if (!POSITIVE_DIGITS_RE.test(trimmed)) {
    return 0;
  }
  const raw = BigInt(trimmed);
  if (raw <= 0n) {
    return 0;
  }
  const cents = scaleMinorUnits(raw, decimals, 2);
  return Number(cents > MAX_SAFE_BIGINT ? MAX_SAFE_BIGINT : cents);
}

export function centsToAmountMinor(amountCents: number, decimals: number): string {
  if (
    !Number.isFinite(amountCents) ||
    amountCents <= 0 ||
    !Number.isInteger(decimals) ||
    decimals < 0
  ) {
    return '0';
  }
  const cents = BigInt(Math.trunc(amountCents));
  return scaleMinorUnits(cents, 2, decimals).toString();
}

export function decimalAmountToMinor(value: string | number, decimals: number): string | null {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) {
    return null;
  }
  let raw: string;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) {
      return null;
    }
    raw = String(value);
  } else if (typeof value === 'string') {
    raw = value.trim();
  } else {
    return null;
  }
  if (raw.startsWith('+')) {
    raw = raw.slice(1).trim();
  }
  const match = DECIMAL_INPUT_RE.exec(raw);
  if (!match) {
    return null;
  }
  const intPart = match[1] ?? '0';
  const fracPart = match[2] ?? match[3] ?? '';
  const exp = match[4] !== undefined ? Number.parseInt(match[4], 10) : 0;
  if (!Number.isSafeInteger(exp) || Math.abs(exp) > 72) {
    return null;
  }
  const digits = `${intPart}${fracPart}`;
  if (!POSITIVE_DIGITS_RE.test(digits)) {
    return null;
  }
  const magnitude = BigInt(digits);
  if (magnitude <= 0n) {
    return null;
  }
  const shift = decimals + exp - fracPart.length;
  let minor: bigint;
  if (shift >= 0) {
    minor = magnitude * 10n ** BigInt(shift);
  } else {
    const divisor = 10n ** BigInt(-shift);
    minor = (magnitude + divisor / 2n) / divisor;
  }
  return minor > 0n ? minor.toString() : null;
}

export function formatDepositAmountText(amountDisplayCents: number, currency: string): string {
  return `+${formatCentsUnsigned(amountDisplayCents, currency)}`;
}

export function formatInboundDepositWhatsAppMessage(
  input: FormatInboundDepositMessageInput
): string {
  const locale = input.locale ?? 'es';
  const networkMeta = DEPOSIT_NETWORK_META[input.network];
  const amountText = formatDepositAmountText(input.amountDisplayCents, input.currency);
  const receiptUrl = `${networkMeta.explorerTxBaseUrl}${encodeURIComponent(input.txHash.trim())}`;
  const sender = input.senderAddress ? asNonEmptyString(input.senderAddress) : null;
  const newBalance = input.newBalanceText ? asNonEmptyString(input.newBalanceText) : null;

  if (locale === 'en') {
    const details: string[] = [];
    if (newBalance) {
      details.push(`*New balance:* ${newBalance}`);
    }
    details.push(`*Network:* ${networkMeta.label}`);
    if (sender) {
      details.push(`*From:* ${maskAddress(sender)}`);
    }
    details.push(`*Receipt:* ${receiptUrl}`);
    return [
      '*You just received money on Pasillo!* 🎉',
      '',
      `You just received *${amountText}* in your account.`,
      '',
      ...details,
      '',
      'You can check your balance, send it, or convert to euros right here in chat.',
    ].join('\n');
  }

  const details: string[] = [];
  if (newBalance) {
    details.push(`*Nuevo saldo:* ${newBalance}`);
  }
  details.push(`*Red:* ${networkMeta.label}`);
  if (sender) {
    details.push(`*Origen:* ${maskAddress(sender)}`);
  }
  details.push(`*Comprobante:* ${receiptUrl}`);
  return [
    '*¡Recibiste dinero en Pasillo!* 🎉',
    '',
    `Te acaban de depositar *${amountText}* en tu cuenta.`,
    '',
    ...details,
    '',
    'Ya puedes consultarlo, enviarlo o cambiarlo a euros desde este chat.',
  ].join('\n');
}

export function constantTimeEqualSecret(a: string, b: string): boolean {
  const left = TEXT_ENCODER.encode(a);
  const right = TEXT_ENCODER.encode(b);
  const maxLen = Math.max(left.length, right.length);
  let diff = left.length ^ right.length;
  for (let i = 0; i < maxLen; i += 1) {
    diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  }
  return diff === 0;
}

export async function signAlchemyWebhookPayload(
  rawBody: string,
  signingKey: string
): Promise<string> {
  return computeHmacSha256Hex(signingKey, rawBody);
}

export async function verifyAlchemyWebhookSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  signingKey: string | undefined
): Promise<AlchemySignatureVerificationResult> {
  const normalizedKey = signingKey?.trim();
  if (!normalizedKey) {
    return { ok: false, reason: 'missing_alchemy_signing_key' };
  }
  const normalizedSignature = signatureHeader?.trim();
  if (!normalizedSignature) {
    return { ok: false, reason: 'missing_alchemy_signature' };
  }
  const expected = await computeHmacSha256Hex(normalizedKey, rawBody);
  if (!constantTimeEqualHex(expected, normalizedSignature)) {
    return { ok: false, reason: 'alchemy_signature_mismatch' };
  }
  return { ok: true };
}

function parseAlchemyActivityAmountMinor(input: {
  readonly rawContract: Record<string, unknown> | null;
  readonly value: unknown;
  readonly targetDecimals: number;
  readonly defaultRawDecimals: number;
}): string | null {
  const rawValueStr = asNonEmptyString(input.rawContract?.['rawValue']);
  if (rawValueStr) {
    let rawBigInt: bigint | null = null;
    if (HEX_QUANTITY_RE.test(rawValueStr)) {
      rawBigInt = BigInt(rawValueStr);
    } else if (POSITIVE_DIGITS_RE.test(rawValueStr)) {
      rawBigInt = BigInt(rawValueStr);
    }
    if (rawBigInt !== null && rawBigInt > 0n) {
      const explicitDecimals = parseOptionalInt(input.rawContract?.['decimals']);
      const fromDecimals = explicitDecimals ?? input.defaultRawDecimals;
      const scaled = scaleMinorUnits(rawBigInt, fromDecimals, input.targetDecimals);
      return scaled > 0n ? scaled.toString() : null;
    }
  }
  if (typeof input.value === 'string' || typeof input.value === 'number') {
    return decimalAmountToMinor(input.value, input.targetDecimals);
  }
  return null;
}

export function parseAlchemyAddressActivityPayload(
  payload: unknown
): ReadonlyArray<ParsedExternalDeposit> {
  if (!isRecord(payload) || payload['type'] !== 'ADDRESS_ACTIVITY') {
    return [];
  }
  const event = payload['event'];
  if (!isRecord(event)) {
    return [];
  }
  const rawNetwork = asNonEmptyString(event['network']);
  if (!rawNetwork) {
    return [];
  }
  const mappedNetwork = ALCHEMY_NETWORK_MAP[rawNetwork.toUpperCase()];
  if (!mappedNetwork || !isArcNetwork(mappedNetwork)) {
    return [];
  }
  const activity = event['activity'];
  if (!Array.isArray(activity)) {
    return [];
  }

  const netContracts = EVM_PINNED_CONTRACTS.networks[mappedNetwork];
  const assetByContract = new Map<string, 'USDC' | 'EURC'>([
    [netContracts.usdcAddress.toLowerCase(), 'USDC'],
    [netContracts.eurcAddress.toLowerCase(), 'EURC'],
  ]);

  const deduped = new Map<string, ParsedExternalDeposit>();

  for (const item of activity) {
    if (!isRecord(item)) {
      continue;
    }
    const log = isRecord(item['log']) ? item['log'] : null;
    if (log?.['removed'] === true) {
      continue;
    }

    const toRaw = asNonEmptyString(item['toAddress']);
    if (!toRaw || !EVM_ADDRESS_RE.test(toRaw)) {
      continue;
    }
    const recipientAddress = toRaw.toLowerCase();

    const fromRaw = asNonEmptyString(item['fromAddress']);
    const fromNormalized = fromRaw && EVM_ADDRESS_RE.test(fromRaw) ? fromRaw.toLowerCase() : null;
    if (fromNormalized === recipientAddress) {
      continue;
    }
    const senderAddress =
      fromNormalized && fromNormalized !== ZERO_EVM_ADDRESS ? fromNormalized : null;

    const hashRaw = asNonEmptyString(item['hash']);
    if (!hashRaw) {
      continue;
    }
    const txHash = hashRaw.toLowerCase();
    const logIndex = parseHexOrDecimalNonNegativeInt(log?.['logIndex']);

    const category = asNonEmptyString(item['category'])?.toLowerCase() ?? '';
    const itemAsset = asNonEmptyString(item['asset'])?.toUpperCase() ?? '';
    const rawContract = isRecord(item['rawContract']) ? item['rawContract'] : null;
    const rawContractAddress = asNonEmptyString(rawContract?.['address'])?.toLowerCase() ?? null;

    let resolvedAsset: 'USDC' | 'EURC' | null = rawContractAddress
      ? (assetByContract.get(rawContractAddress) ?? null)
      : null;
    let isNativeExternal = false;

    if (
      !resolvedAsset &&
      category === 'external' &&
      (itemAsset === 'USDC' || !rawContractAddress)
    ) {
      resolvedAsset = 'USDC';
      isNativeExternal = true;
    }

    if (!resolvedAsset) {
      continue;
    }

    const assetMeta = resolveDepositAssetMeta(mappedNetwork, resolvedAsset);
    const amountMinor = parseAlchemyActivityAmountMinor({
      rawContract,
      value: item['value'],
      targetDecimals: assetMeta.decimals,
      defaultRawDecimals: isNativeExternal ? netContracts.nativeGasDecimals : assetMeta.decimals,
    });
    if (!amountMinor) {
      continue;
    }

    const amountDisplayCents = minorToDisplayCents(amountMinor, assetMeta.decimals);
    const dedupeKey = `${mappedNetwork}:${txHash}:${logIndex}`;
    if (!deduped.has(dedupeKey)) {
      deduped.set(dedupeKey, {
        network: mappedNetwork,
        asset: assetMeta.asset,
        currency: assetMeta.currency,
        amountMinor,
        amountDisplayCents,
        txHash,
        logIndex,
        senderAddress,
        recipientAddress,
        source: 'alchemy_webhook',
      });
    }
  }

  return Array.from(deduped.values());
}

export async function registerAlchemyWebhookAddresses(
  input: RegisterAlchemyWebhookAddressesInput
): Promise<RegisterAlchemyWebhookAddressesResult> {
  const addresses = normalizeEvmAddressList(input.addressesToAdd);
  if (addresses.length === 0) {
    return { ok: true, status: 200, syncedAddresses: [] };
  }

  const fetchFn: typeof fetch =
    input.fetchImpl ?? (((u, init) => globalThis.fetch(u, init)) as typeof fetch);

  const response = await fetchFn(ALCHEMY_UPDATE_WEBHOOK_ADDRESSES_URL, {
    method: 'PATCH',
    headers: {
      'content-type': 'application/json',
      'X-Alchemy-Token': input.authToken,
    },
    body: JSON.stringify({
      webhook_id: input.webhookId,
      addresses_to_add: addresses,
      addresses_to_remove: [],
    }),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    return {
      ok: false,
      status: response.status,
      error: errorText || `Alchemy API returned HTTP ${response.status}`,
    };
  }

  return {
    ok: true,
    status: response.status,
    syncedAddresses: addresses,
  };
}

function toRawSorobanContractEvent(entry: Record<string, unknown>): RawSorobanContractEvent {
  const id = asNonEmptyString(entry['id'] ?? entry['eventId'] ?? entry['event_id']) ?? undefined;
  const txHash =
    asNonEmptyString(entry['txHash'] ?? entry['tx_hash'] ?? entry['transaction_hash']) ?? undefined;
  const contractId = asNonEmptyString(entry['contractId'] ?? entry['contract_id']) ?? undefined;
  const ledgerRaw = entry['ledger'];
  const ledger = ledgerRaw === undefined ? 0 : parseOptionalInt(ledgerRaw);
  const ledgerClosedAt =
    asNonEmptyString(entry['ledgerClosedAt'] ?? entry['ledger_closed_at']) ?? undefined;
  const rawTopic = entry['topic'];
  const topic = Array.isArray(rawTopic)
    ? rawTopic.filter((item): item is string => typeof item === 'string')
    : undefined;
  const value = asNonEmptyString(entry['value']) ?? undefined;
  const inSuccessfulRaw = entry['inSuccessfulContractCall'] ?? entry['in_successful_contract_call'];
  const inSuccessfulContractCall =
    typeof inSuccessfulRaw === 'boolean' ? inSuccessfulRaw : undefined;

  return {
    id,
    txHash,
    contractId,
    ledger,
    ledgerClosedAt,
    topic,
    value,
    inSuccessfulContractCall,
  };
}

function parsePreDecodedStellarDeposit(
  entry: Record<string, unknown>,
  network: StellarNetwork
): ParsedExternalDeposit | null {
  const recipientAddress = asNonEmptyString(
    entry['recipientAddress'] ?? entry['recipient_address'] ?? entry['recipient']
  );
  if (!recipientAddress || !STELLAR_ADDRESS_RE.test(recipientAddress)) {
    return null;
  }
  const assetRaw = asNonEmptyString(entry['asset'] ?? entry['asset_code']);
  const txHashRaw = asNonEmptyString(
    entry['txHash'] ?? entry['tx_hash'] ?? entry['transaction_hash']
  );
  if (!assetRaw || !txHashRaw) {
    return null;
  }
  const assetMeta = resolveDepositAssetMeta(network, assetRaw);
  const amountMinor = parseGoldskyAmountMinor(entry, assetMeta.decimals);
  if (!amountMinor) {
    return null;
  }
  const senderAddress = asNonEmptyString(
    entry['senderAddress'] ?? entry['sender_address'] ?? entry['sender']
  );
  if (senderAddress === recipientAddress) {
    return null;
  }
  const logIndex = resolveEntryLogIndex(entry);
  return {
    network,
    asset: assetMeta.asset,
    currency: assetMeta.currency,
    amountMinor,
    amountDisplayCents: minorToDisplayCents(amountMinor, assetMeta.decimals),
    txHash: txHashRaw.toLowerCase(),
    logIndex,
    senderAddress,
    recipientAddress,
    source: 'stellar_webhook',
  };
}

function parsePreDecodedArcDeposit(
  entry: Record<string, unknown>,
  network: ArcNetwork
): ParsedExternalDeposit | null {
  const recipientRaw = asNonEmptyString(
    entry['recipientAddress'] ?? entry['recipient_address'] ?? entry['recipient']
  );
  if (!recipientRaw || !EVM_ADDRESS_RE.test(recipientRaw)) {
    return null;
  }
  const recipientAddress = recipientRaw.toLowerCase();

  const senderRaw = asNonEmptyString(
    entry['senderAddress'] ?? entry['sender_address'] ?? entry['sender']
  );
  const senderNormalized =
    senderRaw && EVM_ADDRESS_RE.test(senderRaw) ? senderRaw.toLowerCase() : null;
  if (senderNormalized === recipientAddress) {
    return null;
  }
  const senderAddress =
    senderNormalized && senderNormalized !== ZERO_EVM_ADDRESS ? senderNormalized : null;

  const netContracts = EVM_PINNED_CONTRACTS.networks[network];
  const assetByContract = new Map<string, 'USDC' | 'EURC'>([
    [netContracts.usdcAddress.toLowerCase(), 'USDC'],
    [netContracts.eurcAddress.toLowerCase(), 'EURC'],
  ]);

  const contractAddressRaw = asNonEmptyString(
    entry['address'] ??
      entry['contractAddress'] ??
      entry['contract_address'] ??
      entry['tokenAddress'] ??
      entry['token_address']
  )?.toLowerCase();
  const assetFieldRaw = asNonEmptyString(entry['asset'] ?? entry['asset_code']);
  const resolvedAsset =
    (assetFieldRaw
      ? (assetByContract.get(assetFieldRaw.toLowerCase()) ?? assetFieldRaw.toUpperCase())
      : null) ?? (contractAddressRaw ? (assetByContract.get(contractAddressRaw) ?? null) : null);

  if (!resolvedAsset) {
    return null;
  }

  const txHashRaw = asNonEmptyString(
    entry['txHash'] ?? entry['tx_hash'] ?? entry['transaction_hash']
  );
  if (!txHashRaw) {
    return null;
  }

  const assetMeta = resolveDepositAssetMeta(network, resolvedAsset);
  const amountMinor = parseGoldskyAmountMinor(entry, assetMeta.decimals);
  if (!amountMinor) {
    return null;
  }

  const logIndex = resolveEntryLogIndex(entry);
  return {
    network,
    asset: assetMeta.asset,
    currency: assetMeta.currency,
    amountMinor,
    amountDisplayCents: minorToDisplayCents(amountMinor, assetMeta.decimals),
    txHash: txHashRaw.toLowerCase(),
    logIndex,
    senderAddress,
    recipientAddress,
    source: 'webhook',
  };
}

export function parseGoldskyDepositWebhookPayload(
  payload: unknown,
  defaultNetwork: InboundDepositNetwork = 'stellar-testnet'
): ReadonlyArray<ParsedExternalDeposit> {
  let wrapperNetwork: InboundDepositNetwork = defaultNetwork;
  let rawEntries: ReadonlyArray<unknown>;

  if (Array.isArray(payload)) {
    rawEntries = payload;
  } else if (isRecord(payload)) {
    const parsedWrapperNetwork = parseInboundDepositNetwork(payload['network']);
    if (parsedWrapperNetwork) {
      wrapperNetwork = parsedWrapperNetwork;
    }
    if (Array.isArray(payload['events'])) {
      rawEntries = payload['events'];
    } else if (Array.isArray(payload['data'])) {
      rawEntries = payload['data'];
    } else {
      rawEntries = [payload];
    }
  } else {
    return [];
  }

  const deduped = new Map<string, ParsedExternalDeposit>();

  for (const item of rawEntries) {
    if (!isRecord(item)) {
      continue;
    }
    const gsOp = asNonEmptyString(item['_gs_op'])?.toLowerCase();
    if (gsOp === 'd' || item['removed'] === true) {
      continue;
    }

    const rawItemNetwork = asNonEmptyString(item['network']);
    let eventNetwork: InboundDepositNetwork;
    if (rawItemNetwork) {
      const parsedNet = parseInboundDepositNetwork(rawItemNetwork);
      if (!parsedNet) {
        continue;
      }
      eventNetwork = parsedNet;
    } else {
      eventNetwork = wrapperNetwork;
    }

    let parsed: ParsedExternalDeposit | null = null;
    if (isStellarNetwork(eventNetwork)) {
      const decodedXdr = decodeSorobanSacDepositEvent({
        network: eventNetwork,
        event: toRawSorobanContractEvent(item),
      });
      if (decodedXdr) {
        const assetMeta = resolveDepositAssetMeta(decodedXdr.network, decodedXdr.asset);
        const logIndex =
          parseOptionalHexOrDecimalNonNegativeInt(item['logIndex']) ??
          parseOptionalHexOrDecimalNonNegativeInt(item['log_index']) ??
          (decodedXdr.logIndex ||
            parseEventLogIndexFromId(
              asNonEmptyString(item['eventId'] ?? item['event_id'] ?? item['id']) ?? undefined
            ));
        parsed = {
          network: decodedXdr.network,
          asset: assetMeta.asset,
          currency: assetMeta.currency,
          amountMinor: decodedXdr.amountMinor,
          amountDisplayCents: minorToDisplayCents(decodedXdr.amountMinor, assetMeta.decimals),
          txHash: decodedXdr.txHash,
          logIndex,
          senderAddress: decodedXdr.senderAddress,
          recipientAddress: decodedXdr.recipientAddress,
          source: 'stellar_webhook',
        };
      } else {
        parsed = parsePreDecodedStellarDeposit(item, eventNetwork);
      }
    } else if (isArcNetwork(eventNetwork)) {
      parsed = parsePreDecodedArcDeposit(item, eventNetwork);
    }

    if (!parsed) {
      continue;
    }
    const key = `${parsed.network}:${parsed.txHash}:${parsed.logIndex}`;
    if (!deduped.has(key)) {
      deduped.set(key, parsed);
    }
  }

  return Array.from(deduped.values());
}

export function parseStellarPushWebhookPayload(
  payload: unknown,
  defaultNetwork: StellarNetwork = 'stellar-testnet'
): ReadonlyArray<ParsedExternalDeposit> {
  return parseGoldskyDepositWebhookPayload(payload, defaultNetwork).filter((event) =>
    isStellarNetwork(event.network)
  );
}

export async function processInboundDepositNotification(
  input: ProcessInboundDepositNotificationInput
): Promise<ProcessInboundDepositNotificationResult> {
  const nowFn = input.now ?? (() => new Date());
  const { record, created } = await input.store.recordInboundDepositIfNew({
    customerId: input.wallet.customerId,
    workspaceId: input.wallet.workspaceId,
    network: input.network,
    asset: input.asset,
    amountMinor: input.amountMinor,
    amountDisplayCents: input.amountDisplayCents,
    currency: input.currency,
    txHash: input.txHash,
    logIndex: input.logIndex ?? 0,
    senderAddress: input.senderAddress ?? null,
    source: input.source,
    createdAt: nowFn().toISOString(),
  });

  if (!created && record.notifiedAt !== null) {
    return {
      deposit: record,
      duplicate: true,
      notified: false,
    };
  }

  const recipientWaId = input.wallet.whatsappUserId?.trim();
  if (!recipientWaId) {
    return {
      deposit: record,
      duplicate: !created,
      notified: false,
      reason: 'missing_whatsapp_user_id',
    };
  }

  let newBalanceText: string | null = null;
  if (input.walletPortfolioProvider) {
    try {
      const portfolio = await input.walletPortfolioProvider({
        workspaceId: input.wallet.workspaceId,
        actorId: input.wallet.customerId,
        customerId: input.wallet.customerId,
      });
      if (portfolio) {
        newBalanceText = extractPortfolioBalanceText(portfolio, record.currency);
      }
    } catch {
      newBalanceText = null;
    }
  }

  const body = formatInboundDepositWhatsAppMessage({
    network: record.network,
    asset: record.asset,
    amountDisplayCents: record.amountDisplayCents,
    currency: record.currency,
    txHash: record.txHash,
    senderAddress: record.senderAddress,
    newBalanceText,
    locale: input.locale ?? 'es',
  });

  const sendReceipt = input.sendWhatsAppReceiptImpl ?? sendWhatsAppTextReceipt;
  const delivery = await sendReceipt({
    to: recipientWaId,
    body,
    config: input.adapterConfig,
    fetchImpl: input.fetchImpl,
  });

  if (!delivery.ok) {
    return {
      deposit: record,
      duplicate: !created,
      notified: false,
      delivery,
    };
  }

  const updated =
    (await input.store.markInboundDepositNotified(record.id, {
      notifiedAt: nowFn().toISOString(),
      whatsappMessageId: delivery.messageId ?? null,
    })) ?? record;

  await input.store.recordAuditEvent({
    workspaceId: input.wallet.workspaceId,
    actorUserId: input.wallet.customerId,
    category: 'deposit',
    action: 'deposit.received',
    targetType: 'inbound_deposit',
    targetId: updated.id,
    metadata: {
      network: updated.network,
      asset: updated.asset,
      amountDisplayCents: updated.amountDisplayCents,
      currency: updated.currency,
      txHash: updated.txHash,
      logIndex: updated.logIndex,
      source: updated.source,
      whatsappMessageId: delivery.messageId ?? null,
    },
  });

  return {
    deposit: updated,
    duplicate: !created,
    notified: true,
    delivery,
  };
}

export async function reconcileInboundDeposits(
  input: ReconcileInboundDepositsInput
): Promise<ReconcileInboundDepositsSummary> {
  const allWallets = await input.store.listCustomerWallets();
  const filterCustomerId = input.customerId?.trim();
  const filterAddress = input.address?.trim();
  const filterAddressLower = filterAddress?.toLowerCase();

  const wallets = allWallets.filter((wallet) => {
    if (filterCustomerId && wallet.customerId !== filterCustomerId) {
      return false;
    }
    if (
      filterAddress &&
      wallet.stellarAddress !== filterAddress &&
      wallet.arcAddress.toLowerCase() !== filterAddressLower
    ) {
      return false;
    }
    return true;
  });

  if (wallets.length === 0) {
    return {
      checkedWallets: 0,
      scannedEvents: 0,
      notified: 0,
      duplicates: 0,
      failed: 0,
      errors: [],
      deposits: [],
    };
  }

  const walletByStellarAddress = new Map<string, CustomerWalletRecord>();
  const walletByArcAddress = new Map<string, CustomerWalletRecord>();
  const stellarGroups = new Map<StellarNetwork, string[]>();
  const arcGroups = new Map<ArcNetwork, string[]>();

  for (const wallet of wallets) {
    const stellarAddress = wallet.stellarAddress.trim();
    if (STELLAR_ADDRESS_RE.test(stellarAddress)) {
      walletByStellarAddress.set(stellarAddress, wallet);
      const stellarNet: StellarNetwork =
        wallet.stellarNetwork === 'stellar-mainnet' ? 'stellar-mainnet' : 'stellar-testnet';
      const list = stellarGroups.get(stellarNet) ?? [];
      list.push(stellarAddress);
      stellarGroups.set(stellarNet, list);
    }

    const arcAddress = wallet.arcAddress.trim();
    if (EVM_ADDRESS_RE.test(arcAddress)) {
      const lowered = arcAddress.toLowerCase();
      walletByArcAddress.set(lowered, wallet);
      const arcNet: ArcNetwork =
        wallet.arcNetwork === 'arc-mainnet' ? 'arc-mainnet' : 'arc-testnet';
      const list = arcGroups.get(arcNet) ?? [];
      list.push(lowered);
      arcGroups.set(arcNet, list);
    }
  }

  const scanStellar = input.scanStellarDepositsImpl ?? scanStellarInboundDeposits;
  const scanArc = input.scanArcDepositsImpl ?? scanArcInboundDeposits;

  interface ReconcileCandidate {
    readonly wallet: CustomerWalletRecord;
    readonly network: InboundDepositNetwork;
    readonly asset: string;
    readonly amountMinor: string;
    readonly amountDisplayCents: number;
    readonly currency: string;
    readonly txHash: string;
    readonly logIndex: number;
    readonly senderAddress: string | null;
    readonly source: InboundDepositSource;
  }

  const errors: Array<{ readonly network: string; readonly error: string }> = [];
  const candidatesByKey = new Map<string, ReconcileCandidate>();
  let scannedEvents = 0;

  const stellarScanResults = await Promise.all(
    Array.from(stellarGroups.entries()).map(async ([network, recipientAddresses]) => {
      try {
        const rpcUrl =
          network === 'stellar-testnet' ? input.stellarRpcUrl : input.stellarMainnetRpcUrl;
        const events = await scanStellar({
          network,
          recipientAddresses,
          ...(rpcUrl ? { rpcUrl } : {}),
          ...(input.lookbackLedgers !== undefined
            ? { lookbackLedgers: input.lookbackLedgers }
            : {}),
          fetchImpl: input.fetchImpl,
        });
        return { ok: true as const, network, events };
      } catch (err) {
        return {
          ok: false as const,
          network,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    })
  );

  const arcScanResults = await Promise.all(
    Array.from(arcGroups.entries()).map(async ([network, recipientAddresses]) => {
      try {
        const rpcUrl = network === 'arc-testnet' ? input.arcRpcUrl : input.arcMainnetRpcUrl;
        const events = await scanArc({
          network,
          recipientAddresses,
          ...(rpcUrl ? { rpcUrl } : {}),
          ...(input.lookbackBlocks !== undefined ? { lookbackBlocks: input.lookbackBlocks } : {}),
          fetchImpl: input.fetchImpl,
        });
        return { ok: true as const, network, events };
      } catch (err) {
        return {
          ok: false as const,
          network,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    })
  );

  for (const outcome of stellarScanResults) {
    if (!outcome.ok) {
      errors.push({ network: outcome.network, error: outcome.error });
      continue;
    }
    scannedEvents += outcome.events.length;
    for (const event of outcome.events) {
      const wallet = walletByStellarAddress.get(event.recipientAddress);
      if (!wallet) {
        continue;
      }
      const assetMeta = resolveDepositAssetMeta(event.network, event.asset);
      const key = `${event.network}:${event.txHash}:${event.logIndex}`;
      if (!candidatesByKey.has(key)) {
        candidatesByKey.set(key, {
          wallet,
          network: event.network,
          asset: assetMeta.asset,
          amountMinor: event.amountMinor,
          amountDisplayCents: minorToDisplayCents(event.amountMinor, assetMeta.decimals),
          currency: assetMeta.currency,
          txHash: event.txHash,
          logIndex: event.logIndex,
          senderAddress: event.senderAddress,
          source: 'stellar_rpc_poll',
        });
      }
    }
  }

  for (const outcome of arcScanResults) {
    if (!outcome.ok) {
      errors.push({ network: outcome.network, error: outcome.error });
      continue;
    }
    scannedEvents += outcome.events.length;
    for (const event of outcome.events) {
      const wallet = walletByArcAddress.get(event.recipientAddress.toLowerCase());
      if (!wallet) {
        continue;
      }
      const assetMeta = resolveDepositAssetMeta(event.network, event.asset);
      const key = `${event.network}:${event.txHash}:${event.logIndex}`;
      if (!candidatesByKey.has(key)) {
        candidatesByKey.set(key, {
          wallet,
          network: event.network,
          asset: assetMeta.asset,
          amountMinor: event.amountMinor,
          amountDisplayCents: minorToDisplayCents(event.amountMinor, assetMeta.decimals),
          currency: assetMeta.currency,
          txHash: event.txHash,
          logIndex: event.logIndex,
          senderAddress: event.senderAddress,
          source: 'arc_rpc_poll',
        });
      }
    }
  }

  const deposits = await Promise.all(
    Array.from(candidatesByKey.values()).map((candidate) =>
      processInboundDepositNotification({
        store: input.store,
        wallet: candidate.wallet,
        network: candidate.network,
        asset: candidate.asset,
        amountMinor: candidate.amountMinor,
        amountDisplayCents: candidate.amountDisplayCents,
        currency: candidate.currency,
        txHash: candidate.txHash,
        logIndex: candidate.logIndex,
        senderAddress: candidate.senderAddress,
        source: candidate.source,
        locale: input.locale,
        adapterConfig: input.adapterConfig,
        walletPortfolioProvider: input.walletPortfolioProvider,
        sendWhatsAppReceiptImpl: input.sendWhatsAppReceiptImpl,
        fetchImpl: input.fetchImpl,
        now: input.now,
      })
    )
  );

  let notified = 0;
  let duplicates = 0;
  let failed = 0;
  for (const result of deposits) {
    if (result.notified) {
      notified += 1;
    } else if (result.duplicate) {
      duplicates += 1;
    } else {
      failed += 1;
    }
  }

  return {
    checkedWallets: wallets.length,
    scannedEvents,
    notified,
    duplicates,
    failed,
    errors,
    deposits,
  };
}
