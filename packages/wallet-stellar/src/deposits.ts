import { Address, extractBaseAddress, scValToNative, StrKey, xdr } from '@stellar/stellar-sdk';
import { ALLOWED_SAC_ASSETS, type StellarNetwork } from './constants';
import { encodeMuxedAccountAddress } from './soroban-xdr';

export type StellarTransferAsset = keyof (typeof ALLOWED_SAC_ASSETS)[StellarNetwork];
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

export interface DecodeSorobanSacTransferEventInput {
  readonly network: StellarNetwork;
  readonly rawEvent: RawSorobanContractEvent;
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

const DIGITS_ONLY_RE = /^\d+$/;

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
