import { receiptChannel, sendActivityReceipt, UNCONFIRMED_RECEIPT } from './whatsapp-template';
import { receiptCallback } from './whatsapp-receipts';
import type {
  CustomerWalletRecord,
  HarnessStore,
  InboundDepositNetwork,
  InboundDepositRecord,
  InboundDepositSource,
  WalletCashflowEventRecord,
  WalletTransferFact,
} from '@stellar-whatsapp/db';
import { formatTemplate, getMessages, isolateLtr } from '@stellar-whatsapp/i18n';
import type { WalletPortfolioSummary } from '@stellar-whatsapp/intelligence';
import { getCanonicalArcRegistry } from './fx/stablefx/registry';
import { type ArcNetwork } from '@stellar-whatsapp/wallet-evm';
import {
  ALLOWED_SAC_ASSETS,
  decodeSorobanSacTransferEvent,
  stellarRecipientAccount,
  unpackSorobanContractEvents,
  type StellarNetwork,
} from '@stellar-whatsapp/wallet-stellar';
import {
  type ChannelAdapterConfig,
  formatWhatsAppMarkdown,
  type SendWhatsAppCloudReplyResult,
  sendWhatsAppTextReceipt,
  waBold,
} from '@stellar-whatsapp/whatsapp';

export interface DepositAssetMeta {
  readonly asset: string;
  readonly currency: string;
  readonly decimals: number;
  readonly prefix: string;
}

export type DepositNotificationLocale = string;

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
  readonly blockOrLedger?: number;
  readonly blockHash?: string;
}

export type ConfirmedWalletTransfer = WalletTransferFact;

export interface WalletTransferRemoval {
  readonly network: InboundDepositNetwork;
  readonly txHash: string;
  readonly logIndex?: number;
  readonly blockOrLedger?: number | null;
  readonly blockHash?: string | null;
}

export type WalletWebhookOperation =
  | { readonly kind: 'tombstone'; readonly removal: WalletTransferRemoval }
  | { readonly kind: 'transfer'; readonly transfer: ConfirmedWalletTransfer };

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
  readonly recipientAddress?: string;
  readonly source: InboundDepositSource;
  readonly locale?: DepositNotificationLocale;
  readonly adapterConfig: ChannelAdapterConfig;
  readonly walletPortfolioProvider?: WalletPortfolioProviderFn | null;
  /** What to say when Pasillo knows what the money was for. Null for an ordinary deposit. */
  readonly paidFor?: () => Promise<string | null>;
  readonly callbackSecret?: string;
  readonly activityTemplate?: string;
  readonly sendWhatsAppReceiptImpl?: typeof sendWhatsAppTextReceipt;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => Date;
}

export interface ProcessInboundDepositNotificationResult {
  readonly deposit: InboundDepositRecord | null;
  readonly duplicate: boolean;
  readonly ignored?: boolean;
  readonly notified: boolean;
  readonly reason?: string;
  readonly delivery?: SendWhatsAppCloudReplyResult;
}

const ARC_ASSETS = {
  'arc-testnet': getCanonicalArcRegistry(5042002).assetList,
  'arc-mainnet': getCanonicalArcRegistry(5042).assetList,
};

const CURRENCY_PREFIX_TABLE: Readonly<Record<string, string>> = {
  USD: '$',
  EUR: '€',
  GBP: '£',
  JPY: '¥',
  MXN: '$',
  BRL: 'R$',
  CAD: 'CA$',
  AUD: 'A$',
  CHF: 'CHF ',
  SEK: 'kr ',
  KRW: '₩',
  ZAR: 'R',
  PHP: '₱',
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

export function toCashflowNetwork(value: unknown): InboundDepositNetwork | null {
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
  return eventLogIndex({ eventId }, true) ?? 0;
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
  const rawAmount = entry['amount'] ?? entry['value'];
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
    return Number.isInteger(rawAmount) ? null : decimalAmountToMinor(rawAmount, decimals);
  }
  return null;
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

function formatBalanceEntry(entry: {
  readonly currency: string;
  readonly formattedAmount: string;
}): string | null {
  const code = entry.currency.trim().toUpperCase();
  const formatted = entry.formattedAmount.trim();
  if (!code || !formatted) {
    return null;
  }
  return formatted.toUpperCase().endsWith(` ${code}`) ? formatted : `${formatted} ${code}`;
}

function extractPortfolioBalanceText(
  portfolio: WalletPortfolioSummary,
  currency: string
): string | null {
  const targetCurrency = currency.trim().toUpperCase();
  const primary: string[] = [];
  const secondary: string[] = [];

  for (const entry of portfolio.balances) {
    const label = formatBalanceEntry(entry);
    if (!label) continue;
    if (entry.currency.trim().toUpperCase() === targetCurrency) {
      primary.push(label);
    } else {
      secondary.push(label);
    }
  }

  const ordered = [...primary, ...secondary];
  if (ordered.length > 0) {
    return ordered.join(' · ');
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
  const symbol = asset.trim().toUpperCase();
  const arc = isArcNetwork(network) ? ARC_ASSETS[network].find((a) => a.symbol === symbol) : null;
  const currency =
    arc?.currency ?? (symbol === 'USDC' ? 'USD' : symbol === 'EURC' ? 'EUR' : symbol);
  return {
    asset: symbol,
    currency,
    decimals: arc?.decimals ?? (isStellarNetwork(network) ? 7 : 6),
    prefix: CURRENCY_PREFIX_TABLE[currency] ?? '',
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

function plainWhatsAppFieldLabel(label: string): string {
  return label.replace(/^\*+|\*+$/g, '').trim();
}

export function formatInboundDepositWhatsAppMessage(
  input: FormatInboundDepositMessageInput
): string {
  const locale = input.locale ?? 'es';
  const depositMsgs = getMessages(locale, 'es').whatsapp.deposit;
  const amountText = isolateLtr(
    formatDepositAmountText(input.amountDisplayCents, input.currency),
    locale
  );
  const balance = asNonEmptyString(input.newBalanceText);
  const lines = [
    depositMsgs.title,
    '',
    formatTemplate(depositMsgs.receivedLine, { amount: amountText }),
  ];
  if (balance) {
    lines.push(
      '',
      `${plainWhatsAppFieldLabel(depositMsgs.newBalanceLabel)} ${waBold(isolateLtr(balance, locale))}`
    );
  }
  lines.push('', depositMsgs.footerCta);
  return formatWhatsAppMarkdown(lines.join('\n'));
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

function eventTimestamp(entry: Record<string, unknown>, fallbackMs: number): number | null {
  const explicit = entry['occurredAtMs'] ?? entry['occurred_at_ms'];
  if (explicit !== undefined) return parseOptionalHexOrDecimalNonNegativeInt(explicit);
  const raw =
    entry['ledgerClosedAt'] ??
    entry['ledger_closed_at'] ??
    entry['blockTimestamp'] ??
    entry['block_timestamp'] ??
    entry['timestamp'] ??
    entry['closedAt'] ??
    entry['closed_at'] ??
    entry['createdAt'] ??
    entry['created_at'];
  if (raw === undefined) return fallbackMs;
  const numeric = typeof raw === 'string' || typeof raw === 'number' ? Number(raw) : NaN;
  if (Number.isFinite(numeric)) {
    const ms = Math.trunc(numeric < 1e12 ? numeric * 1000 : numeric);
    return Number.isSafeInteger(ms) && ms > 0 && ms <= 8.64e15 ? ms : null;
  }
  if (typeof raw !== 'string') return null;
  const ledgerUtc =
    (raw === entry['ledger_closed_at'] || raw === entry['ledgerClosedAt']) &&
    /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(raw);
  const parsed = Date.parse(ledgerUtc ? raw.replace(' ', 'T') + 'Z' : raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function eventLogIndex(
  entry: Record<string, unknown>,
  stellar: boolean
): number | null | undefined {
  const explicit = entry['logIndex'] ?? entry['log_index'];
  if (explicit !== undefined) return parseOptionalHexOrDecimalNonNegativeInt(explicit);
  const id = asNonEmptyString(entry['eventId'] ?? entry['event_id'] ?? entry['id']);
  const suffix = id ? EVENT_ID_LOG_INDEX_RE.exec(id)?.[1] : undefined;
  const raw = entry['eventIndex'] ?? entry['event_index'] ?? suffix;
  if (raw === undefined) return undefined;
  const index = parseOptionalHexOrDecimalNonNegativeInt(raw);
  if (index === null || !stellar) return index;
  const operation =
    entry['operationIndex'] ??
    entry['operation_index'] ??
    (id ? /-op-(\d+)-event-\d+$/.exec(id)?.[1] : undefined);
  if (operation === undefined) return index;
  const op = parseOptionalHexOrDecimalNonNegativeInt(operation);
  if (op === null || op > 4095 || index >= 2 ** 32) return null;
  // SAC event indexes restart in each operation. The 12-bit operation and 32-bit event fit in one safe integer.
  return op * 2 ** 32 + index;
}

function sacEventIndex(
  entry: Record<string, unknown>,
  txHash: string,
  ledger: number | null
): number | null {
  if (!ledger || ledger > 0xffffffff) return null;
  const id = entry['eventId'] ?? entry['event_id'] ?? entry['id'];
  if (id === undefined) {
    if ('_gs_op' in entry || 'transaction_successful' in entry) return null;
    return eventLogIndex(entry, true) ?? null;
  }
  if (typeof id !== 'string') return null;
  const turbo = /^(\d+)-([a-f\d]{64})(?:-op-(\d+))?-event-(\d+)$/i.exec(id);
  const rpc = /^(\d{1,20})-(\d{1,10})$/.exec(id);
  if (!turbo && !rpc) return null;
  if (
    turbo &&
    (Number(turbo[1]) !== ledger ||
      turbo[2]?.toLowerCase() !== txHash ||
      entry['transaction_successful'] === undefined ||
      entry['in_successful_contract_call'] === undefined ||
      !asNonEmptyString(entry['ledger_hash']) ||
      entry['ledger_closed_at'] == null)
  )
    return null;
  const cursor = rpc ? BigInt(rpc[1]!) : null;
  const cursorLedger = cursor !== null && Number(cursor >> 32n) === ledger;
  if (rpc && entry['type'] === 'contract' && (!cursorLedger || !/^[a-f\d]{64}$/.test(txHash)))
    return null;
  const transaction = entry['transactionIndex'] ?? entry['transaction_index'];
  if (
    cursorLedger &&
    transaction !== undefined &&
    parseOptionalHexOrDecimalNonNegativeInt(transaction) !== Number((cursor >> 12n) & 0xfffffn)
  )
    return null;
  const operation = turbo?.[3] ?? (cursorLedger ? Number(cursor & 4095n) : undefined);
  const event = Number(turbo?.[4] ?? rpc?.[2]);
  const explicitOp = entry['operationIndex'] ?? entry['operation_index'];
  const explicitEvent = entry['eventIndex'] ?? entry['event_index'];
  if (
    explicitOp !== undefined &&
    operation !== undefined &&
    parseOptionalHexOrDecimalNonNegativeInt(explicitOp) !== Number(operation)
  )
    return null;
  if (
    explicitEvent !== undefined &&
    parseOptionalHexOrDecimalNonNegativeInt(explicitEvent) !== event
  )
    return null;
  const index = eventLogIndex({ operationIndex: operation ?? explicitOp, eventIndex: event }, true);
  const explicit = entry['logIndex'] ?? entry['log_index'];
  if (explicit !== undefined && parseOptionalHexOrDecimalNonNegativeInt(explicit) !== index)
    return null;
  return index ?? null;
}

function tokenForEntry(
  entry: Record<string, unknown>,
  network: InboundDepositNetwork
): DepositAssetMeta | null {
  const contract = asNonEmptyString(
    entry['contractId'] ??
      entry['contract_id'] ??
      entry['address'] ??
      entry['contractAddress'] ??
      entry['contract_address'] ??
      entry['tokenAddress'] ??
      entry['token_address']
  );
  const raw = asNonEmptyString(
    entry['asset'] ??
      entry['assetCode'] ??
      entry['asset_code'] ??
      entry['tokenSymbol'] ??
      entry['token_symbol']
  );
  if (!raw && !contract) return null;
  if (isStellarNetwork(network)) {
    const issuer = asNonEmptyString(entry['asset_issuer'] ?? entry['assetIssuer']);
    const known = Object.values(ALLOWED_SAC_ASSETS[network]).find(
      (asset) =>
        (!contract || asset.contractId === contract) &&
        (!raw || asset.asset === raw.toUpperCase()) &&
        (!issuer || ('issuer' in asset && asset.issuer === issuer))
    );
    return known ? resolveDepositAssetMeta(network, known.asset) : null;
  }
  const known = ARC_ASSETS[network].find(
    (asset) =>
      (!contract || contract.toLowerCase() === asset.address.toLowerCase()) &&
      (!raw ||
        raw.toUpperCase() === asset.symbol ||
        raw.toLowerCase() === asset.address.toLowerCase())
  );
  return known ? resolveDepositAssetMeta(network, known.symbol) : null;
}

function party(
  value: unknown,
  network: InboundDepositNetwork,
  role: 'sender' | 'recipient'
): string | null | undefined {
  if (value == null || value === '') return null;
  const address = asNonEmptyString(value);
  if (!address) return undefined;
  if (isStellarNetwork(network)) {
    if (role === 'recipient' && stellarRecipientAccount(address) !== address) return address;
    return STELLAR_ADDRESS_RE.test(address) ? address : undefined;
  }
  if (!EVM_ADDRESS_RE.test(address)) return undefined;
  return address.toLowerCase() === ZERO_EVM_ADDRESS ? null : address.toLowerCase();
}

function decodedTransfer(
  entry: Record<string, unknown>,
  network: InboundDepositNetwork,
  txHash: string,
  blockOrLedger: number | null,
  nativeSac: boolean
) {
  const meta = tokenForEntry(entry, network);
  if (!meta) return null;
  const { asset, currency, decimals } = meta;
  let senderAddress: string | null | undefined;
  let recipientAddress: string | null | undefined;
  let amountMinor: string | null;
  let sacMemo: string | undefined;
  const kind = asNonEmptyString(entry['transferType'] ?? entry['transfer_type'])?.toLowerCase();
  if (nativeSac && isStellarNetwork(network)) {
    const decoded = decodeSorobanSacTransferEvent({
      network,
      rawEvent: {
        txHash,
        contractId: asNonEmptyString(entry['contractId'] ?? entry['contract_id']) ?? undefined,
        ledger: blockOrLedger ?? 0,
        topic: entry['topic'] ?? entry['topics'] ?? entry['topicJson'],
        value: entry['value'] ?? entry['data'] ?? entry['valueJson'],
      },
    });
    if (!decoded || decoded.asset !== asset) return null;
    const claim =
      kind === 'claim' &&
      decoded.eventKind === 'transfer' &&
      decoded.senderAddress?.startsWith('B');
    if (kind && kind !== decoded.eventKind && !claim) return null;
    const minor = entry['amountMinor'] ?? entry['amount_minor'];
    if (minor !== undefined && parseIntegerMinorValue(minor) !== decoded.amountMinor) return null;
    if (decoded.memo && entry['memo'] !== undefined && entry['memo'] !== decoded.memo) return null;
    senderAddress = decoded.eventKind === 'mint' ? null : decoded.senderAddress;
    recipientAddress = decoded.recipientAddress;
    const from = entry['senderAddress'] ?? entry['sender_address'] ?? entry['sender'];
    const to = entry['recipientAddress'] ?? entry['recipient_address'] ?? entry['recipient'];
    if (senderAddress && from !== undefined && from !== senderAddress) return null;
    if (
      recipientAddress &&
      to !== undefined &&
      to !== recipientAddress &&
      to !== stellarRecipientAccount(recipientAddress)
    )
      return null;
    amountMinor = decoded.amountMinor;
    sacMemo = decoded.memo;
  } else {
    if (kind && !['transfer', 'mint', 'burn', 'clawback', 'claim'].includes(kind)) return null;
    senderAddress =
      kind === 'mint'
        ? null
        : party(
            entry['senderAddress'] ??
              entry['sender_address'] ??
              entry['sender'] ??
              entry['fromAddress'] ??
              entry['from_address'] ??
              entry['from'],
            network,
            'sender'
          );
    recipientAddress =
      kind === 'burn' || kind === 'clawback'
        ? null
        : party(
            entry['recipientAddress'] ??
              entry['recipient_address'] ??
              entry['recipient'] ??
              entry['toAddress'] ??
              entry['to_address'] ??
              entry['to'],
            network,
            'recipient'
          );
    amountMinor = parseGoldskyAmountMinor(entry, decimals);
  }
  if (recipientAddress?.startsWith('M')) {
    const memoType = entry['memo_type'] ?? entry['memoType'];
    if (
      (entry['memo'] != null && entry['memo'] !== '') ||
      (memoType != null && memoType !== 'none')
    )
      return null;
  }
  if (
    !amountMinor ||
    senderAddress === undefined ||
    recipientAddress === undefined ||
    (!senderAddress && !recipientAddress)
  )
    return null;
  const cents = scaleMinorUnits(BigInt(amountMinor), decimals, 2);
  if (cents > MAX_SAFE_BIGINT) return null;
  return {
    asset,
    currency,
    amountMinor,
    amountDisplayCents: Number(cents),
    senderAddress,
    recipientAddress,
    sacMemo,
  };
}

function successfulWebhookEntry(entry: Record<string, unknown>, stellar: boolean) {
  const status = asNonEmptyString(entry['status'])?.toLowerCase();
  if (status && !['success', 'successful', 'confirmed', 'finalized', '1', '0x1'].includes(status))
    return false;
  return [
    entry['transaction_successful'],
    entry['transactionSuccessful'],
    entry['inSuccessfulContractCall'],
    entry['in_successful_contract_call'],
    entry['success'],
    stellar ? entry['successful'] : undefined,
    typeof entry['status'] === 'number' || (stellar && !status) ? entry['status'] : undefined,
  ].every(
    (flag) => flag === undefined || flag === true || flag === 1 || flag === 'true' || flag === '1'
  );
}

export function parseWalletTransferWebhook(
  payload: unknown,
  defaultNetwork: InboundDepositNetwork,
  stellarOnly: boolean,
  fallbackMs: number
): readonly WalletWebhookOperation[] {
  const wrapper = isRecord(payload) ? payload : {};
  const result = isRecord(wrapper['result']) ? wrapper['result'] : wrapper;
  if (
    stellarOnly &&
    (wrapper['error'] ||
      result['error'] ||
      !successfulWebhookEntry(wrapper, true) ||
      !successfulWebhookEntry(result, true))
  )
    return [];
  const networkHint = result['network'] ?? wrapper['network'];
  const wrapperNetwork =
    networkHint === undefined ? defaultNetwork : toCashflowNetwork(networkHint);
  if (!wrapperNetwork || (stellarOnly && !isStellarNetwork(wrapperNetwork))) return [];
  if (
    stellarOnly &&
    wrapper['network'] !== undefined &&
    toCashflowNetwork(wrapper['network']) !== wrapperNetwork
  )
    return [];
  const entries =
    stellarOnly && isRecord(result['events'])
      ? unpackSorobanContractEvents(result)
      : Array.isArray(payload)
        ? payload
        : Array.isArray(result['events'])
          ? result['events']
          : Array.isArray(result['data'])
            ? result['data']
            : [result];
  const ops: WalletWebhookOperation[] = [];
  for (const entry of entries) {
    if (!isRecord(entry)) continue;
    const network: InboundDepositNetwork | null =
      entry['network'] === undefined ? wrapperNetwork : toCashflowNetwork(entry['network']);
    if (!network || (stellarOnly && !isStellarNetwork(network))) continue;
    if (stellarOnly && networkHint !== undefined && network !== wrapperNetwork) continue;
    const txHash = asNonEmptyString(
      entry['txHash'] ?? entry['tx_hash'] ?? entry['transaction_hash'] ?? entry['transactionHash']
    )?.toLowerCase();
    if (!txHash || !/^[a-z0-9_:-]{1,128}$/.test(txHash)) continue;
    const height =
      entry['ledger'] ??
      entry['ledger_sequence'] ??
      entry['ledgerSequence'] ??
      entry['blockNumber'] ??
      entry['block_number'];
    const blockOrLedger = parseOptionalHexOrDecimalNonNegativeInt(height);
    if (height != null && blockOrLedger === null) continue;
    const nativeSac =
      isStellarNetwork(network) &&
      ('topic' in entry ||
        'topics' in entry ||
        'topicJson' in entry ||
        'valueJson' in entry ||
        'data' in entry);
    if (nativeSac && entry['type'] !== undefined && entry['type'] !== 'contract') continue;
    const index = nativeSac
      ? sacEventIndex(entry, txHash, blockOrLedger)
      : eventLogIndex(entry, isStellarNetwork(network));
    if (index === null) continue;
    const rawHash =
      entry['ledgerHash'] ?? entry['ledger_hash'] ?? entry['blockHash'] ?? entry['block_hash'];
    const blockHash = asNonEmptyString(rawHash)?.toLowerCase() ?? null;
    if (nativeSac && rawHash !== undefined && !blockHash) continue;
    if (blockHash && !/^(?:0x)?[a-f0-9]{64}$/.test(blockHash)) continue;
    const location = { network, txHash, blockOrLedger, blockHash };
    const op = asNonEmptyString(entry['_gs_op'])?.toLowerCase();
    const removed = entry['removed'];
    if (
      op === 'd' ||
      op === 'delete' ||
      removed === true ||
      removed === 'true' ||
      removed === 1 ||
      removed === '1'
    ) {
      if (isStellarNetwork(network)) {
        if (!successfulWebhookEntry(entry, true)) continue;
        if (nativeSac) {
          if (!decodedTransfer(entry, network, txHash, blockOrLedger, true)) continue;
        } else if (
          ('contract_id' in entry || 'contractId' in entry) &&
          !tokenForEntry(entry, network)
        )
          continue;
      }
      if (
        index === undefined &&
        [
          'logIndex',
          'log_index',
          'eventId',
          'event_id',
          'id',
          'eventIndex',
          'event_index',
          'operationIndex',
          'operation_index',
        ].some((key) => key in entry)
      )
        continue;
      ops.push({ kind: 'tombstone', removal: { ...location, logIndex: index } });
      continue;
    }
    if (
      removed !== undefined &&
      removed !== false &&
      removed !== 'false' &&
      removed !== 0 &&
      removed !== '0'
    )
      continue;
    if ('_gs_op' in entry && (!op || !['i', 'u', 'insert', 'update'].includes(op))) continue;
    if (!successfulWebhookEntry(entry, isStellarNetwork(network))) continue;
    const occurredAtMs = eventTimestamp(entry, fallbackMs);
    if (occurredAtMs === null) continue;
    const parsed = decodedTransfer(entry, network, txHash, blockOrLedger, nativeSac);
    if (parsed) {
      const { sacMemo, ...details } = parsed;
      const text = sacMemo ?? entry['memo'];
      const type = entry['memo_type'] ?? entry['memoType'];
      const memo =
        isStellarNetwork(network) &&
        (type === undefined || type === 'text') &&
        typeof text === 'string' &&
        text &&
        TEXT_ENCODER.encode(text).length <= 28 &&
        !text.includes('\0')
          ? text
          : undefined;
      ops.push({
        kind: 'transfer',
        transfer: {
          ...location,
          ...details,
          logIndex: index ?? 0,
          occurredAtMs,
          ...(memo && { memo }),
        },
      });
    }
  }
  return ops;
}

export function activeWebhookTransfers(
  ops: readonly WalletWebhookOperation[]
): readonly ConfirmedWalletTransfer[] {
  const removals = new Map<string, WalletTransferRemoval[]>();
  const active = new Map<string, ConfirmedWalletTransfer[]>();
  for (const op of ops) {
    if (op.kind !== 'tombstone') continue;
    const key = `${op.removal.network}:${op.removal.txHash}`;
    const list = removals.get(key) ?? [];
    list.push(op.removal);
    removals.set(key, list);
  }
  for (const op of ops) {
    if (op.kind !== 'transfer') continue;
    const event = op.transfer;
    const tx = `${event.network}:${event.txHash}`;
    const removed = removals.get(tx)?.some((r) => {
      if (r.logIndex !== undefined && r.logIndex !== event.logIndex) return false;
      if (
        r.blockOrLedger != null &&
        event.blockOrLedger !== null &&
        r.blockOrLedger !== event.blockOrLedger
      ) {
        return r.blockOrLedger > event.blockOrLedger;
      }
      return !r.blockHash || !event.blockHash || r.blockHash === event.blockHash;
    });
    if (removed) continue;
    const key = `${tx}:${event.logIndex}`;
    const candidates = active.get(key) ?? [];
    const previous = candidates[0];
    if (!previous || (event.blockOrLedger ?? -1) > (previous.blockOrLedger ?? -1)) {
      active.set(key, [event]);
    } else if (event.blockOrLedger === previous.blockOrLedger && event.blockHash) {
      if (!previous.blockHash) active.set(key, [event]);
      else if (!candidates.some((row) => row.blockHash === event.blockHash)) candidates.push(event);
    }
  }
  return [...active.values()].flat();
}

function parseDepositWebhookPayload(
  payload: unknown,
  defaultNetwork: InboundDepositNetwork,
  source: InboundDepositSource
): ReadonlyArray<ParsedExternalDeposit> {
  const ops = parseWalletTransferWebhook(
    payload,
    defaultNetwork,
    source === 'stellar_webhook',
    Date.now()
  );
  return depositsForTransfers(activeWebhookTransfers(ops), source);
}

export function depositsForTransfers(
  events: readonly ConfirmedWalletTransfer[],
  source: InboundDepositSource
) {
  const deposits: ParsedExternalDeposit[] = [];
  for (const event of events) {
    const { senderAddress } = event;
    const recipientAddress =
      event.recipientAddress && stellarRecipientAccount(event.recipientAddress);
    if (!recipientAddress || recipientAddress === senderAddress) continue;
    deposits.push({
      network: event.network,
      txHash: event.txHash,
      logIndex: event.logIndex,
      asset: event.asset,
      currency: event.currency,
      amountMinor: event.amountMinor,
      amountDisplayCents: event.amountDisplayCents,
      senderAddress,
      recipientAddress,
      source,
      ...(event.blockOrLedger === null ? {} : { blockOrLedger: event.blockOrLedger }),
      ...(event.blockHash ? { blockHash: event.blockHash } : {}),
    });
  }
  return deposits;
}

export function isNotifiableDeposit(leg: WalletCashflowEventRecord) {
  return (
    !leg.reorgedAt &&
    leg.direction === 'inflow' &&
    ((leg.kind === 'income_inflow' && leg.category !== 'merchant_pos') ||
      leg.kind === 'refund_inflow')
  );
}

export async function filterActiveDepositNotifications(
  store: HarnessStore,
  events: readonly ParsedExternalDeposit[]
): Promise<readonly ParsedExternalDeposit[]> {
  const eligible = await Promise.all(
    events.map(async (event) => {
      const legs = await store.listWalletCashflowByTransaction(event);
      return legs.some(
        (leg) =>
          isNotifiableDeposit(leg) &&
          leg.asset === event.asset &&
          leg.amountMinor === event.amountMinor &&
          leg.counterpartyAddress?.toLowerCase() === event.senderAddress?.toLowerCase() &&
          (!event.blockHash || event.blockHash === leg.blockHash) &&
          (event.blockOrLedger === undefined || leg.blockOrLedger === event.blockOrLedger)
      );
    })
  );
  return events.filter((_, i) => eligible[i]);
}

export function parseGoldskyDepositWebhookPayload(
  payload: unknown,
  defaultNetwork: InboundDepositNetwork = 'stellar-testnet'
): ReadonlyArray<ParsedExternalDeposit> {
  return parseDepositWebhookPayload(payload, defaultNetwork, 'goldsky_webhook');
}

export function parseStellarPushWebhookPayload(
  payload: unknown,
  defaultNetwork: StellarNetwork = 'stellar-testnet'
): ReadonlyArray<ParsedExternalDeposit> {
  return parseDepositWebhookPayload(payload, defaultNetwork, 'stellar_webhook').filter((event) =>
    isStellarNetwork(event.network)
  );
}

export async function matchInternalFxTransfer(
  input: Pick<
    ProcessInboundDepositNotificationInput,
    | 'store'
    | 'wallet'
    | 'network'
    | 'asset'
    | 'amountMinor'
    | 'txHash'
    | 'senderAddress'
    | 'logIndex'
  > & { readonly recipientAddress?: string | null }
): Promise<'bridge' | 'swap' | null> {
  const arc = isArcNetwork(input.network);
  const owner = arc ? input.wallet.arcAddress.toLowerCase() : input.wallet.stellarAddress;
  const outgoing = (arc ? input.senderAddress?.toLowerCase() : input.senderAddress) === owner;
  const key = input.txHash.trim().toLowerCase().replace(/^0x/, '');
  const matches = (value: unknown) =>
    asNonEmptyString(value)?.toLowerCase().replace(/^0x/, '') === key;
  const { decimals } = resolveDepositAssetMeta(input.network, input.asset);
  const sameAmount = (value: unknown) =>
    typeof value === 'string' && decimalAmountToMinor(value, decimals) === input.amountMinor;
  const conversions = await input.store.listFxConversionsByTxHash(input.txHash);
  const matchesByOwner = await Promise.all(
    conversions.map(async ({ payload }): Promise<'bridge' | 'swap' | null> => {
      const customerId = asNonEmptyString(payload['customerId']);
      const wallet = arc
        ? asNonEmptyString(payload['arcWalletAddress'])?.toLowerCase()
        : asNonEmptyString(payload['stellarWalletAddress']);
      const network = payload[arc ? 'arcNetwork' : 'stellarNetwork'];
      if (
        (!wallet && !customerId) ||
        (customerId && customerId !== input.wallet.customerId) ||
        (wallet && wallet !== owner) ||
        (network && network !== input.network)
      )
        return null;
      const swap = arc && matches(payload['fxTxHash']);
      const leg = swap ? (outgoing ? 'debit' : 'credit') : outgoing ? 'burn' : 'mint';
      const proofs = payload['proofs'];
      const proof = isRecord(proofs) && proofs[leg];
      if (isRecord(proof)) {
        const other = outgoing ? input.recipientAddress : input.senderAddress;
        const expected = asNonEmptyString(proof[outgoing ? 'recipientAddress' : 'senderAddress']);
        if (
          !matches(proof['txHash']) ||
          proof['network'] !== input.network ||
          proof['asset'] !== input.asset ||
          proof['amountMinor'] !== input.amountMinor ||
          expected?.toLowerCase() !== other?.toLowerCase()
        )
          return null;
        if (
          input.logIndex !== undefined &&
          input.logIndex !== proof['logIndex'] &&
          (typeof proof['logIndex'] !== 'number' ||
            !(await input.store.isWalletCashflowRemoved({
              network: input.network,
              txHash: input.txHash,
              logIndex: proof['logIndex'],
              blockOrLedger:
                typeof proof['blockOrLedger'] === 'number' ? proof['blockOrLedger'] : undefined,
              blockHash: asNonEmptyString(proof['blockHash']),
            })))
        )
          return null;
        return swap ? 'swap' : 'bridge';
      }
      if (swap) {
        const symbol = outgoing ? payload['fromAsset'] : payload['toAsset'];
        const amount = outgoing
          ? payload['fromAmount']
          : (payload['reportedReceivedAmount'] ?? payload['actualReceivedAmount']);
        const other = outgoing ? input.recipientAddress : input.senderAddress;
        if (!other || other.toLowerCase() === owner || input.asset !== symbol) return null;
        if (sameAmount(amount)) return 'swap';
        if (!outgoing && !amount && isRecord(payload['quote'])) {
          const floor = asNonEmptyString(payload['quote']['minReceiveAmount']);
          const units = floor && decimalAmountToMinor(floor, decimals);
          if (units && BigInt(input.amountMinor) >= BigInt(units)) return 'swap';
        }
        return null;
      }
      if (input.asset !== 'USDC') return null;
      const direction = payload['direction'];
      const expectedDirection = arc === outgoing ? 'arc_fx_to_stellar' : 'stellar_to_arc_fx';
      if (direction && direction !== expectedDirection) return null;
      if (outgoing) {
        if (
          !input.recipientAddress &&
          (matches(payload['sourceBurnTxHash']) || matches(payload['sourceTxHash'])) &&
          sameAmount(payload['bridgeAmountUsdc'])
        )
          return 'bridge';
      } else if (
        matches(payload['destinationMintTxHash']) &&
        (arc ? !input.senderAddress : input.senderAddress === payload['cctpForwarderAddress']) &&
        sameAmount(payload['mintAmountUsdc'] ?? payload['bridgeAmountUsdc'])
      ) {
        return 'bridge';
      }
      return null;
    })
  );
  return matchesByOwner.find((match) => match !== null) ?? null;
}

const FX_SUBMISSION_GRACE_MS = 60_000;

async function awaitsFxHash(input: ProcessInboundDepositNotificationInput, now: Date) {
  if (!isArcNetwork(input.network)) return false;
  const since = new Date(now.getTime() - FX_SUBMISSION_GRACE_MS).toISOString();
  const submissions = await input.store.listSubmittingFxConversions(input.wallet.arcAddress, since);
  const { decimals } = resolveDepositAssetMeta(input.network, input.asset);
  return submissions.some(({ payload }) => {
    if (payload['arcNetwork'] !== input.network || payload['direction'] !== 'stellar_to_arc_fx')
      return false;
    const reorg = payload['reorg'];
    const phase = isRecord(reorg) ? reorg['resume'] : payload['status'];
    if (phase === 'mint_submitting') {
      const amount = asNonEmptyString(payload['mintAmountUsdc']);
      return (
        !input.senderAddress &&
        input.asset === 'USDC' &&
        amount !== null &&
        decimalAmountToMinor(amount, decimals) === input.amountMinor
      );
    }
    const quote = payload['quote'];
    const minimum = isRecord(quote) && asNonEmptyString(quote['minReceiveAmount']);
    const units = minimum && decimalAmountToMinor(minimum, decimals);
    return Boolean(
      input.senderAddress &&
      input.asset === payload['toAsset'] &&
      units &&
      BigInt(input.amountMinor) >= BigInt(units)
    );
  });
}

export async function processInboundDepositNotification(
  input: ProcessInboundDepositNotificationInput
): Promise<ProcessInboundDepositNotificationResult> {
  const nowFn = input.now ?? (() => new Date());
  const nowDate = nowFn();

  const arc = isArcNetwork(input.network);
  const network = arc ? input.wallet.arcNetwork : input.wallet.stellarNetwork;
  const owner = arc ? input.wallet.arcAddress.toLowerCase() : input.wallet.stellarAddress;
  const recipient = arc ? input.recipientAddress?.toLowerCase() : input.recipientAddress;
  const unrelated = {
    deposit: null,
    duplicate: false,
    ignored: true,
    notified: false,
    reason: 'unrelated_wallet',
  };
  if (!owner || network !== input.network || (recipient !== undefined && recipient !== owner)) {
    return unrelated;
  }
  const pending = await awaitsFxHash(input, nowDate);
  if (await matchInternalFxTransfer(input)) {
    return {
      deposit: null,
      duplicate: false,
      ignored: true,
      notified: false,
      reason: 'internal_fx_bridge_mint',
    };
  }
  if (pending)
    return { deposit: null, duplicate: false, notified: false, reason: 'fx_submission_pending' };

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
    createdAt: nowDate.toISOString(),
  });

  if (
    record.customerId !== input.wallet.customerId ||
    record.workspaceId !== input.wallet.workspaceId ||
    record.asset !== input.asset ||
    record.currency !== input.currency ||
    record.amountMinor !== input.amountMinor
  ) {
    return unrelated;
  }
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

  const channel = await receiptChannel(
    input.store,
    input.wallet,
    recipientWaId,
    nowDate,
    record.createdAt
  );
  if (!channel)
    return { deposit: record, duplicate: !created, notified: false, reason: 'receipts_off' };
  const leaseMarker = `lease:${nowDate.getTime()}:${crypto.randomUUID()}`;
  const paidFor = await input.paidFor?.();
  let newBalanceText: string | null = null;
  if (!paidFor && channel.kind === 'chat' && input.walletPortfolioProvider) {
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

  if (await input.store.isWalletCashflowRemoved(record)) {
    const active = await input.store.listWalletCashflowByTransaction(record);
    if (
      !active.some(
        (row) =>
          isNotifiableDeposit(row) &&
          row.customerId === record.customerId &&
          row.workspaceId === record.workspaceId &&
          row.amountMinor === record.amountMinor &&
          row.asset === record.asset &&
          row.counterpartyAddress?.toLowerCase() === record.senderAddress?.toLowerCase()
      )
    ) {
      return { ...unrelated, reason: 'removed_transfer' };
    }
  }
  const body =
    paidFor ??
    formatInboundDepositWhatsAppMessage({
      network: record.network,
      asset: record.asset,
      amountDisplayCents: record.amountDisplayCents,
      currency: record.currency,
      txHash: record.txHash,
      senderAddress: record.senderAddress,
      newBalanceText,
      locale: input.locale ?? input.wallet.locale ?? 'es',
    });

  const callbackData = await receiptCallback(
    input.callbackSecret,
    input.adapterConfig.whatsappPhoneNumberId,
    recipientWaId,
    { kind: 'deposit', id: record.id, attempt: leaseMarker }
  );
  const dispatch = await receiptChannel(
    input.store,
    input.wallet,
    recipientWaId,
    nowFn(),
    record.createdAt
  );
  if (!dispatch)
    return { deposit: record, duplicate: !created, notified: false, reason: 'receipts_off' };
  if (!(await input.store.claimInboundDepositNotification(record.id, leaseMarker)))
    return { deposit: record, duplicate: true, notified: false };
  const delivery = await sendActivityReceipt(
    dispatch,
    {
      callbackData,
      to: recipientWaId,
      body,
      config: input.adapterConfig,
      fetchImpl: input.fetchImpl,
    },
    {
      text: input.sendWhatsAppReceiptImpl,
      template: input.activityTemplate,
      at: new Date(record.createdAt),
    }
  );
  if (!delivery.ok && delivery.error === UNCONFIRMED_RECEIPT)
    return {
      deposit: record,
      duplicate: !created,
      notified: false,
      reason: 'delivery_unconfirmed',
    };

  if (!delivery.ok) {
    await input.store.releaseInboundDepositNotification(record.id, leaseMarker);
    return {
      deposit: { ...record, notifiedAt: null },
      duplicate: !created,
      notified: false,
      delivery,
    };
  }

  const updated =
    (await input.store.markInboundDepositNotified(record.id, {
      notifiedAt: nowFn().toISOString(),
      whatsappMessageId: delivery.messageId ?? null,
      leaseMarker,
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
