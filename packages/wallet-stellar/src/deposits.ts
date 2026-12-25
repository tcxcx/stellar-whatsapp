import { Address, scValToNative, StrKey, xdr } from '@stellar/stellar-sdk';
import { getStellarNetworkContracts, type StellarNetwork } from './constants';

export type StellarInboundDepositAsset = 'USDC' | 'XLM';

export interface StellarInboundDepositEvent {
  readonly network: StellarNetwork;
  readonly asset: StellarInboundDepositAsset;
  readonly decimals: 7;
  readonly contractId: string;
  readonly recipientAddress: string;
  readonly senderAddress: string | null;
  readonly amountMinor: string;
  readonly txHash: string;
  readonly logIndex: number;
  readonly ledger: number;
  readonly eventKind: 'transfer' | 'mint';
  readonly ledgerClosedAt?: string;
}

export interface RawSorobanContractEvent {
  readonly id?: string;
  readonly txHash?: string;
  readonly contractId?: string;
  readonly ledger?: number;
  readonly ledgerClosedAt?: string;
  readonly topic?: ReadonlyArray<string>;
  readonly value?: string;
  readonly inSuccessfulContractCall?: boolean;
}

export interface ScanStellarInboundDepositsInput {
  readonly network: StellarNetwork;
  readonly recipientAddresses: ReadonlyArray<string>;
  readonly rpcUrl?: string;
  readonly lookbackLedgers?: number;
  readonly limitPerAddress?: number;
  readonly fetchImpl?: typeof fetch;
}

interface SorobanJsonRpcResponse<T> {
  readonly result?: T;
  readonly error?: { readonly code?: number; readonly message?: string };
}

interface SorobanLatestLedgerResult {
  readonly sequence?: number;
}

interface SorobanGetEventsResult {
  readonly events?: ReadonlyArray<RawSorobanContractEvent> | null;
}

const STELLAR_ADDRESS_RE = /^[GC][A-Z2-7]{55}$/;
const INTEGER_STRING_RE = /^-?\d+$/;
const DIGITS_ONLY_RE = /^\d+$/;
const DEFAULT_LOOKBACK_LEDGERS = 1000;
const MAX_LOOKBACK_LEDGERS = 5_000;
const DEFAULT_LIMIT_PER_ADDRESS = 50;
const MAX_LIMIT_PER_ADDRESS = 200;
const RPC_TIMEOUT_MS = 10_000;

function clampPositiveInt(value: number | undefined, fallback: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(Math.max(1, Math.trunc(value)), max);
}

function isValidStellarAddress(address: string): boolean {
  return (
    STELLAR_ADDRESS_RE.test(address) &&
    (StrKey.isValidEd25519PublicKey(address) || StrKey.isValidContract(address))
  );
}

function normalizeStellarRecipients(addresses: ReadonlyArray<string>): string[] {
  const unique = new Set<string>();
  for (const raw of addresses) {
    if (typeof raw !== 'string') {
      continue;
    }
    const trimmed = raw.trim();
    if (!isValidStellarAddress(trimmed)) {
      continue;
    }
    unique.add(trimmed);
  }
  return Array.from(unique);
}

async function callSorobanJsonRpc<T>(
  fetchFn: typeof fetch,
  rpcUrl: string,
  method: string,
  params?: Record<string, unknown>
): Promise<T> {
  const response = await fetchFn(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method,
      ...(params ? { params } : {}),
    }),
    signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Soroban RPC "${method}" returned HTTP ${response.status}.`);
  }
  const json = (await response.json()) as SorobanJsonRpcResponse<T>;
  if (json.error) {
    throw new Error(
      `Soroban RPC "${method}" error: ${json.error.message ?? String(json.error.code ?? 'unknown')}`
    );
  }
  if (json.result === undefined || json.result === null) {
    throw new Error(`Soroban RPC "${method}" returned an empty result.`);
  }
  return json.result;
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseBigIntLike(value: unknown): bigint | null {
  if (typeof value === 'bigint') {
    return value;
  }
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) ? BigInt(value) : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return INTEGER_STRING_RE.test(trimmed) ? BigInt(trimmed) : null;
  }
  return null;
}

function parsePositiveScAmount(value: unknown): bigint | null {
  const direct = parseBigIntLike(value);
  if (direct !== null) {
    return direct > 0n ? direct : null;
  }
  if (value instanceof Map) {
    const nested = parseBigIntLike(value.get('amount'));
    return nested !== null && nested > 0n ? nested : null;
  }
  if (value !== null && typeof value === 'object' && 'amount' in value) {
    const nested = parseBigIntLike((value as { readonly amount?: unknown }).amount);
    return nested !== null && nested > 0n ? nested : null;
  }
  return null;
}

function parseEventLogIndex(eventId: string | undefined): number {
  if (typeof eventId !== 'string') {
    return 0;
  }
  const dashIndex = eventId.lastIndexOf('-');
  if (dashIndex === -1) {
    return 0;
  }
  const suffix = eventId.slice(dashIndex + 1).trim();
  if (!DIGITS_ONLY_RE.test(suffix)) {
    return 0;
  }
  const parsed = Number.parseInt(suffix, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
}

function resolveAssetForContract(
  network: StellarNetwork,
  contractId: string
): StellarInboundDepositAsset | null {
  const contracts = getStellarNetworkContracts(network);
  if (contractId === contracts.usdcSac) {
    return 'USDC';
  }
  if (contractId === contracts.xlmSac) {
    return 'XLM';
  }
  return null;
}

export function decodeSorobanSacDepositEvent(input: {
  readonly network: StellarNetwork;
  readonly event: RawSorobanContractEvent;
  readonly expectedRecipient?: string;
}): StellarInboundDepositEvent | null {
  const { network, event } = input;
  if (event.inSuccessfulContractCall === false) {
    return null;
  }
  const contractId = asNonEmptyString(event.contractId);
  if (!contractId) {
    return null;
  }
  const asset = resolveAssetForContract(network, contractId);
  if (!asset) {
    return null;
  }
  const txHash = asNonEmptyString(event.txHash)?.toLowerCase();
  if (!txHash) {
    return null;
  }
  const ledger = event.ledger;
  if (typeof ledger !== 'number' || !Number.isInteger(ledger) || ledger < 0) {
    return null;
  }
  if (!Array.isArray(event.topic) || event.topic.length < 3) {
    return null;
  }
  const rawValue = asNonEmptyString(event.value);
  if (!rawValue) {
    return null;
  }

  let decodedTopics: unknown[];
  let decodedValue: unknown;
  try {
    decodedTopics = event.topic.map((entry) => {
      if (typeof entry !== 'string') {
        throw new Error('Malformed topic entry.');
      }
      return scValToNative(xdr.ScVal.fromXdr(entry, 'base64'));
    });
    decodedValue = scValToNative(xdr.ScVal.fromXdr(rawValue, 'base64'));
  } catch {
    return null;
  }

  const eventKind = decodedTopics[0];
  if (eventKind !== 'transfer' && eventKind !== 'mint') {
    return null;
  }

  let recipientAddress: string | null = null;
  let senderAddress: string | null = null;
  if (eventKind === 'transfer') {
    const sender = asNonEmptyString(decodedTopics[1]);
    const to = asNonEmptyString(decodedTopics[2]);
    if (!to || sender === to) {
      return null;
    }
    recipientAddress = to;
    senderAddress = sender;
  } else if (decodedTopics.length === 3) {
    recipientAddress = asNonEmptyString(decodedTopics[1]);
    senderAddress = null;
  } else {
    recipientAddress = asNonEmptyString(decodedTopics[2]);
    senderAddress = asNonEmptyString(decodedTopics[1]);
  }

  if (!recipientAddress || !isValidStellarAddress(recipientAddress)) {
    return null;
  }

  const expectedRecipient =
    input.expectedRecipient !== undefined ? input.expectedRecipient.trim() : undefined;
  if (expectedRecipient !== undefined && recipientAddress !== expectedRecipient) {
    return null;
  }

  const amount = parsePositiveScAmount(decodedValue);
  if (amount === null) {
    return null;
  }

  const ledgerClosedAt = asNonEmptyString(event.ledgerClosedAt);
  return {
    network,
    asset,
    decimals: 7,
    contractId,
    recipientAddress,
    senderAddress,
    amountMinor: amount.toString(),
    txHash,
    logIndex: parseEventLogIndex(event.id),
    ledger,
    eventKind,
    ...(ledgerClosedAt ? { ledgerClosedAt } : {}),
  };
}

export async function scanStellarInboundDeposits(
  input: ScanStellarInboundDepositsInput
): Promise<ReadonlyArray<StellarInboundDepositEvent>> {
  const recipients = normalizeStellarRecipients(input.recipientAddresses);
  if (recipients.length === 0) {
    return [];
  }

  const fetchFn: typeof fetch =
    input.fetchImpl ?? (((u, init) => globalThis.fetch(u, init)) as typeof fetch);
  const contracts = getStellarNetworkContracts(input.network);
  const rpcUrl = (input.rpcUrl ?? contracts.sorobanRpcUrl).trim();
  if (!rpcUrl) {
    throw new Error(`Missing RPC URL for Stellar network "${input.network}".`);
  }

  const latest = await callSorobanJsonRpc<SorobanLatestLedgerResult>(
    fetchFn,
    rpcUrl,
    'getLatestLedger'
  );
  if (
    typeof latest.sequence !== 'number' ||
    !Number.isInteger(latest.sequence) ||
    latest.sequence < 1
  ) {
    throw new Error('Soroban RPC "getLatestLedger" returned an invalid sequence.');
  }

  const lookbackLedgers = clampPositiveInt(
    input.lookbackLedgers,
    DEFAULT_LOOKBACK_LEDGERS,
    MAX_LOOKBACK_LEDGERS
  );
  const startLedger = Math.max(1, latest.sequence - lookbackLedgers);
  const limit = clampPositiveInt(
    input.limitPerAddress,
    DEFAULT_LIMIT_PER_ADDRESS,
    MAX_LIMIT_PER_ADDRESS
  );

  const transferB64 = xdr.ScVal.scvSymbol('transfer').toXdr('base64');
  const mintB64 = xdr.ScVal.scvSymbol('mint').toXdr('base64');

  const batches = await Promise.all(
    recipients.map(async (recipient) => {
      const addrB64 = Address.fromString(recipient).toScVal().toXdr('base64');
      const result = await callSorobanJsonRpc<SorobanGetEventsResult>(
        fetchFn,
        rpcUrl,
        'getEvents',
        {
          startLedger,
          filters: [
            {
              type: 'contract',
              contractIds: [contracts.usdcSac, contracts.xlmSac],
              topics: [
                [transferB64, '*', addrB64, '*'],
                [transferB64, '*', addrB64],
                [mintB64, addrB64, '*'],
                [mintB64, '*', addrB64, '*'],
              ],
            },
          ],
          pagination: { limit },
        }
      );

      const rawEvents = Array.isArray(result.events) ? result.events : [];
      const deposits: StellarInboundDepositEvent[] = [];
      for (const rawEvent of rawEvents) {
        const deposit = decodeSorobanSacDepositEvent({
          network: input.network,
          event: rawEvent,
          expectedRecipient: recipient,
        });
        if (deposit) {
          deposits.push(deposit);
        }
      }
      return deposits;
    })
  );

  const deduped = new Map<string, StellarInboundDepositEvent>();
  for (const batch of batches) {
    for (const deposit of batch) {
      const key = `${deposit.txHash}:${deposit.logIndex}`;
      if (!deduped.has(key)) {
        deduped.set(key, deposit);
      }
    }
  }

  const sorted = Array.from(deduped.values());
  sorted.sort(
    (a, b) => a.ledger - b.ledger || a.logIndex - b.logIndex || a.txHash.localeCompare(b.txHash)
  );
  return sorted;
}
