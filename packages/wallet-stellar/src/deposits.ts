import { Address, extractBaseAddress, scValToNative, StrKey, xdr } from '@stellar/stellar-sdk';
import { ALLOWED_SAC_ASSETS, getStellarNetworkContracts, type StellarNetwork } from './constants';
import { encodeMuxedAccountAddress } from './soroban-xdr';

export type StellarTransferAsset = keyof (typeof ALLOWED_SAC_ASSETS)[StellarNetwork];
export type StellarInboundDepositAsset = StellarTransferAsset;
export type StellarTransferEventKind = 'transfer' | 'mint' | 'burn' | 'clawback';

export interface StellarTransferEvent {
  readonly network: StellarNetwork;
  readonly asset: StellarTransferAsset;
  readonly decimals: 7;
  readonly contractId: string;
  readonly senderAddress: string | null;
  readonly recipientAddress: string | null;
  readonly amountMinor: string;
  readonly txHash: string;
  readonly logIndex: number;
  readonly ledger: number;
  readonly eventKind: StellarTransferEventKind;
  readonly ledgerClosedAt?: string;
  readonly memo?: string;
}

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

export interface DecodeSorobanSacTransferEventInput {
  readonly network: StellarNetwork;
  readonly rawEvent: RawSorobanContractEvent;
  readonly expectedSender?: string;
  readonly expectedRecipient?: string;
}

export interface ScanStellarWalletTransfersInput {
  readonly network: StellarNetwork;
  readonly walletAddresses: ReadonlyArray<string>;
  readonly rpcUrl?: string;
  readonly lookbackLedgers?: number;
  readonly limitPerAddress?: number;
  readonly fetchImpl?: typeof fetch;
}

export interface RawSorobanContractEvent {
  readonly id?: string;
  readonly txHash?: string;
  readonly contractId?: string;
  readonly ledger?: number;
  readonly ledgerClosedAt?: string;
  readonly topic?: unknown;
  readonly value?: unknown;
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

export function unpackSorobanContractEvents(receipt: Record<string, unknown>) {
  const result: Array<{
    txHash: string;
    ledger: number;
    ledgerHash?: string;
    createdAt: string | number;
    operationIndex: number;
    eventIndex: number;
    contractId: string;
    topic: xdr.ScVal[];
    value: xdr.ScVal;
  }> = [];
  const { status, txHash, ledger, ledgerHash, createdAt, events: body } = receipt;
  if (
    status !== 'SUCCESS' ||
    typeof txHash !== 'string' ||
    !/^[a-f\d]{64}$/i.test(txHash) ||
    typeof ledger !== 'number' ||
    (ledgerHash !== undefined && typeof ledgerHash !== 'string') ||
    (typeof createdAt !== 'string' && typeof createdAt !== 'number') ||
    !body ||
    typeof body !== 'object' ||
    !('contractEventsXdr' in body)
  )
    return result;
  const operations = body.contractEventsXdr;
  if (!Array.isArray(operations)) return result;
  for (const [operationIndex, events] of operations.entries()) {
    if (!Array.isArray(events)) continue;
    for (const [eventIndex, raw] of events.entries()) {
      if (typeof raw !== 'string') continue;
      try {
        const event = xdr.ContractEvent.fromXdr(raw, 'base64');
        if (event.type.name !== 'contract' || !event.contractId || event.toXdr('base64') !== raw)
          continue;
        result.push({
          txHash,
          ledger,
          ledgerHash,
          createdAt,
          operationIndex,
          eventIndex,
          contractId: StrKey.encodeContract(event.contractId.toBytes()),
          topic: event.body.v0.topics,
          value: event.body.v0.data,
        });
      } catch {
        continue;
      }
    }
  }
  return result;
}

function eventScVal(value: unknown): xdr.ScVal {
  if (value instanceof xdr.ScVal) return value as xdr.ScVal;
  if (value && typeof value === 'object' && 'xdr' in value && typeof value.xdr === 'string') {
    value = value.xdr;
  }
  if (typeof value !== 'string') return xdr.ScVal.fromJson(value as xdr.JsonValue);
  const val = xdr.ScVal.fromXdr(value, 'base64');
  if (val.toXdr('base64') !== value) throw new Error('Invalid event XDR');
  return val;
}

function sacAmount(data: xdr.ScVal) {
  let amount: xdr.ScVal | undefined;
  let memo: string | undefined;
  let routingId: bigint | undefined;
  if (data.type === 'scvMap') {
    const fields = data.map;
    if (!fields || fields.length > 2) return null;
    for (const { key, val } of fields) {
      if (key.type !== 'scvSymbol') return null;
      if (key.value === 'amount' && !amount) amount = val;
      else if (key.value === 'to_muxed_id') {
        if (val.type === 'scvString') memo = val.str.toStringStrict();
        else if (val.type === 'scvU64') routingId = val.u64;
        else if (val.type !== 'scvBytes') return null;
      } else return null;
    }
  } else amount = data;
  if (amount?.type !== 'scvI128') return null;
  const minor: unknown = scValToNative(amount);
  if (typeof minor !== 'bigint' || minor <= 0n) return null;
  return { amountMinor: minor.toString(), routingId, ...(memo && { memo }) };
}

export function stellarRecipientAccount(address: string) {
  return address.startsWith('M') && StrKey.isValidMed25519PublicKey(address)
    ? extractBaseAddress(address)
    : address;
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

export function decodeSorobanSacTransferEvent(
  input: DecodeSorobanSacTransferEventInput
): StellarTransferEvent | null {
  const { network, rawEvent } = input;
  if (rawEvent.inSuccessfulContractCall === false) {
    return null;
  }
  const contractId = asNonEmptyString(rawEvent.contractId);
  if (!contractId) {
    return null;
  }
  const token = Object.values(ALLOWED_SAC_ASSETS[network]).find((a) => a.contractId === contractId);
  if (!token) {
    return null;
  }
  const txHash = asNonEmptyString(rawEvent.txHash)?.toLowerCase();
  if (!txHash) {
    return null;
  }
  const ledger = rawEvent.ledger;
  if (typeof ledger !== 'number' || !Number.isInteger(ledger) || ledger < 0) {
    return null;
  }
  let topics: xdr.ScVal[];
  let amount: ReturnType<typeof sacAmount>;
  try {
    const rawTopics =
      typeof rawEvent.topic === 'string' ? JSON.parse(rawEvent.topic) : rawEvent.topic;
    if (!Array.isArray(rawTopics) || rawTopics.length < 2 || rawTopics.length > 4) return null;
    topics = rawTopics.map(eventScVal);
    const value = rawEvent.value;
    const data =
      typeof value === 'string' && value.trimStart().startsWith('{') ? JSON.parse(value) : value;
    amount = sacAmount(eventScVal(data));
  } catch {
    return null;
  }
  if (!amount || topics[0]?.type !== 'scvSymbol') return null;
  const eventKind = topics[0].value;
  if (
    eventKind !== 'transfer' &&
    eventKind !== 'mint' &&
    eventKind !== 'burn' &&
    eventKind !== 'clawback'
  ) {
    return null;
  }

  const last = topics.at(-1);
  if (last?.type === 'scvString') {
    if (last.value !== (token.native ? 'native' : `${token.asset}:${token.issuer}`)) return null;
    topics.pop();
  }
  const parties: string[] = [];
  for (const topic of topics.slice(1)) {
    if (topic.type !== 'scvAddress') return null;
    if (
      topic.address.type === 'scAddressTypeMuxedAccount' ||
      topic.address.type === 'scAddressTypeMuxedContract'
    )
      return null;
    parties.push(Address.fromScVal(topic).toString());
  }
  if (parties.length < 1 || parties.length > 2) return null;
  if (eventKind === 'transfer' && parties.length !== 2) return null;
  if (eventKind === 'burn' && parties.length !== 1) return null;
  const holder = parties.at(-1)!;
  const senderAddress =
    eventKind === 'clawback'
      ? holder
      : eventKind === 'mint' && parties.length === 1
        ? null
        : parties[0]!;
  const { routingId, ...value } = amount;
  let recipientAddress = eventKind === 'burn' || eventKind === 'clawback' ? null : holder;
  // CAP-67 also encodes classic MEMO_ID as u64. A contract sender rules out a classic payment.
  if (
    routingId !== undefined &&
    eventKind === 'transfer' &&
    senderAddress?.startsWith('C') &&
    recipientAddress?.startsWith('G')
  ) {
    recipientAddress = encodeMuxedAccountAddress(recipientAddress, routingId);
  }

  const expectedSender =
    input.expectedSender !== undefined ? input.expectedSender.trim() : undefined;
  if (expectedSender !== undefined && senderAddress !== expectedSender) {
    return null;
  }

  const expectedRecipient =
    input.expectedRecipient !== undefined ? input.expectedRecipient.trim() : undefined;
  if (expectedRecipient !== undefined && recipientAddress !== expectedRecipient) {
    return null;
  }

  const ledgerClosedAt = asNonEmptyString(rawEvent.ledgerClosedAt);
  return {
    network,
    asset: token.asset,
    decimals: 7,
    contractId,
    senderAddress,
    recipientAddress,
    ...value,
    txHash,
    logIndex: parseEventLogIndex(rawEvent.id),
    ledger,
    eventKind,
    ...(ledgerClosedAt ? { ledgerClosedAt } : {}),
  };
}

export function decodeSorobanSacDepositEvent(input: {
  readonly network: StellarNetwork;
  readonly event: RawSorobanContractEvent;
  readonly expectedRecipient?: string;
}): StellarInboundDepositEvent | null {
  const decoded = decodeSorobanSacTransferEvent({
    network: input.network,
    rawEvent: input.event,
  });
  if (
    !decoded ||
    decoded.eventKind === 'burn' ||
    decoded.eventKind === 'clawback' ||
    !decoded.recipientAddress
  ) {
    return null;
  }
  const recipientAddress = stellarRecipientAccount(decoded.recipientAddress);
  if (input.expectedRecipient !== undefined && input.expectedRecipient.trim() !== recipientAddress)
    return null;
  if (decoded.eventKind === 'transfer' && decoded.senderAddress === recipientAddress) {
    return null;
  }
  return {
    network: decoded.network,
    asset: decoded.asset,
    decimals: decoded.decimals,
    contractId: decoded.contractId,
    recipientAddress,
    senderAddress: decoded.senderAddress,
    amountMinor: decoded.amountMinor,
    txHash: decoded.txHash,
    logIndex: decoded.logIndex,
    ledger: decoded.ledger,
    eventKind: decoded.eventKind,
    ...(decoded.ledgerClosedAt ? { ledgerClosedAt: decoded.ledgerClosedAt } : {}),
  };
}

export async function scanStellarWalletTransfers(
  input: ScanStellarWalletTransfersInput
): Promise<ReadonlyArray<StellarTransferEvent>> {
  const wallets = normalizeStellarRecipients(input.walletAddresses);
  if (wallets.length === 0) {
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
  const burnB64 = xdr.ScVal.scvSymbol('burn').toXdr('base64');

  const batches = await Promise.all(
    wallets.map(async (walletAddress) => {
      const addrB64 = Address.fromString(walletAddress).toScVal().toXdr('base64');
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
                [mintB64, '*', addrB64],
              ],
            },
            {
              type: 'contract',
              contractIds: [contracts.usdcSac, contracts.xlmSac],
              topics: [
                [transferB64, addrB64, '*', '*'],
                [transferB64, addrB64, '*'],
                [burnB64, addrB64, '*'],
                [burnB64, addrB64],
              ],
            },
          ],
          pagination: { limit },
        }
      );

      const rawEvents = Array.isArray(result.events) ? result.events : [];
      const transfers: StellarTransferEvent[] = [];
      for (const rawEvent of rawEvents) {
        const decoded = decodeSorobanSacTransferEvent({
          network: input.network,
          rawEvent,
        });
        if (!decoded) {
          continue;
        }
        const relevant =
          decoded.eventKind === 'mint'
            ? decoded.recipientAddress === walletAddress
            : decoded.eventKind === 'burn' || decoded.eventKind === 'clawback'
              ? decoded.senderAddress === walletAddress
              : decoded.senderAddress === walletAddress ||
                (decoded.recipientAddress !== null &&
                  stellarRecipientAccount(decoded.recipientAddress) === walletAddress);
        if (relevant) {
          transfers.push(decoded);
        }
      }
      return transfers;
    })
  );

  const deduped = new Map<string, StellarTransferEvent>();
  for (const batch of batches) {
    for (const transfer of batch) {
      const key = `${transfer.txHash}:${transfer.logIndex}`;
      if (!deduped.has(key)) {
        deduped.set(key, transfer);
      }
    }
  }

  const sorted = Array.from(deduped.values());
  sorted.sort(
    (a, b) => a.ledger - b.ledger || a.logIndex - b.logIndex || a.txHash.localeCompare(b.txHash)
  );
  return sorted;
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
