import type { HarnessStore, WalletApprovalSessionRecord } from '@stellar-whatsapp/db';
import {
  base64UrlToBytes,
  bytesToBase64Url,
  type PasskeyAssertionProof,
  type SubmittedTransactionResult,
} from '@stellar-whatsapp/wallet-core';
import {
  findPinnedStellarYieldVault,
  type SubmitSignedSorobanStepResult,
} from '@stellar-whatsapp/wallet-stellar';
import { z } from 'zod';
import {
  type ConfirmedWalletTransfer,
  type WalletTransferRemoval,
  toCashflowNetwork,
} from '../cashflow';
import type { DiditTransactionScreeningResult } from '../didit';
import { EXCHANGE_ASSETS, exchangeStroops } from '../fx/exchange';
import type { ParsedApprovalSession } from './pages';

export type AuthorizedAction = Pick<
  SubmittedTransactionResult,
  'intentHash' | 'intentId' | 'network' | 'submittedAt'
> & {
  readonly status: 'authorized';
  readonly txHash?: never;
  readonly ledgerOrBlock?: never;
};
export type Submission = SubmittedTransactionResult | AuthorizedAction;
export type ApprovalStepReceipt = Omit<SubmitSignedSorobanStepResult, 'signedAuthEntryXdrBase64'>;
export interface ConfirmedApproval {
  readonly store: HarnessStore;
  readonly session: ParsedApprovalSession;
  readonly submitted:
    | (SubmittedTransactionResult & { readonly status: 'confirmed' })
    | AuthorizedAction;
  readonly stepSubmissions?: readonly ApprovalStepReceipt[];
  readonly complianceScreening?: DiditTransactionScreeningResult;
  readonly now: Date;
  readonly location?: WalletTransferRemoval;
}

export const approvalCardCopy = z
  .object({
    title: z.string().min(1).max(256),
    body: z.string().min(1).max(8192),
    fields: z
      .array(z.object({ label: z.string().max(256), value: z.string().max(2048) }).strict())
      .max(24),
  })
  .strict();

export const finalityMessage = z
  .object({
    network: z.enum(['stellar-testnet', 'stellar-mainnet', 'arc-testnet', 'arc-mainnet']),
    txHash: z.string().regex(/^(?:0x)?[a-f0-9]{64}$/i),
    status: z.enum(['confirmed', 'failed']),
    envelopeXdr: z.string().min(4).max(140_000).optional(),
    relayTransactionId: z
      .string()
      .regex(/^[A-Za-z0-9:_-]{1,128}$/)
      .optional(),
    blockOrLedger: z.number().int().positive(),
    blockHash: z
      .string()
      .regex(/^(?:0x)?[0-9a-f]{64}$/i)
      .optional(),
  })
  .strict()
  .refine(
    (value) =>
      (!value.envelopeXdr || value.network.startsWith('stellar-')) &&
      (!value.relayTransactionId || Boolean(value.envelopeXdr))
  );
export type FinalityMessage = z.infer<typeof finalityMessage>;

export function sameAddress(a: string | null | undefined, b: string | null | undefined) {
  if (!a || !b) return false;
  return a.startsWith('0x') ? a.toLowerCase() === b.toLowerCase() : a === b;
}

export function savingsAmountMatches(session: ParsedApprovalSession, amountMinor: string) {
  const { intent } = session.prepared;
  if (
    (intent.network !== 'stellar-testnet' && intent.network !== 'stellar-mainnet') ||
    !/^[1-9]\d{0,38}$/.test(amountMinor)
  )
    return false;
  const vault = findPinnedStellarYieldVault(intent.network, intent.recipientAddress);
  if (
    !vault ||
    vault.asset !== intent.asset ||
    intent.assetDecimals !== vault.decimals ||
    BigInt(amountMinor) / 100_000n > BigInt(Number.MAX_SAFE_INTEGER)
  )
    return false;
  if (intent.actionKind === 'yield_deposit') return amountMinor === intent.amountMinor;
  if (intent.actionKind !== 'yield_withdraw') return false;
  return vault.abiKind === 'defindex_vault'
    ? BigInt(amountMinor) >= BigInt(intent.amountMinor)
    : BigInt(amountMinor) <= BigInt(intent.amountMinor);
}

export function transferMatchesApproval(
  session: ParsedApprovalSession,
  event: ConfirmedWalletTransfer
): boolean {
  const {
    prepared: { intent },
    conversionMetadata: exchange,
    record,
    steps,
  } = session;
  // An exchange pays out in the transaction that takes the money, so either side confirms it.
  if (exchange && sameAddress(event.recipientAddress, exchange.walletAddress))
    return (
      event.network === exchange.network &&
      event.asset === EXCHANGE_ASSETS[exchange.toCurrency] &&
      BigInt(event.amountMinor) >= exchangeStroops(exchange).minimumStroops
    );
  if (
    event.network !== intent.network ||
    event.asset.toUpperCase() !== intent.asset.toUpperCase() ||
    (record.sessionKind === 'yield_deposit' || record.sessionKind === 'yield_withdraw'
      ? !savingsAmountMatches(session, event.amountMinor)
      : event.amountMinor !== intent.amountMinor)
  )
    return false;
  const inbound = record.sessionKind === 'yield_withdraw';
  const counterparty =
    record.sessionKind === 'yield_deposit' || inbound
      ? (steps[0]?.contractAddress ?? intent.recipientAddress)
      : intent.recipientAddress;
  return (
    sameAddress(inbound ? event.recipientAddress : event.senderAddress, intent.walletAddress) &&
    sameAddress(inbound ? event.senderAddress : event.recipientAddress, counterparty)
  );
}

function receiptLocation(record: WalletApprovalSessionRecord) {
  const state = record.executionResult;
  const network = toCashflowNetwork(state?.['network']);
  const txHash = state?.['txHash'];
  if (!state || !network || typeof txHash !== 'string') return null;
  return {
    network,
    txHash,
    logIndex: typeof state['logIndex'] === 'number' ? state['logIndex'] : undefined,
    blockOrLedger: typeof state['blockOrLedger'] === 'number' ? state['blockOrLedger'] : null,
    blockHash: typeof state['blockHash'] === 'string' ? state['blockHash'] : null,
  };
}

function sameObservation(a: WalletTransferRemoval, b: WalletTransferRemoval) {
  return (
    a.network === b.network &&
    a.txHash.toLowerCase() === b.txHash.toLowerCase() &&
    (!a.blockHash || !b.blockHash || a.blockHash.toLowerCase() === b.blockHash.toLowerCase()) &&
    (a.blockOrLedger == null || b.blockOrLedger == null || a.blockOrLedger === b.blockOrLedger) &&
    (a.logIndex === undefined || b.logIndex === undefined || a.logIndex === b.logIndex)
  );
}

export function matchingReceiptLocation(
  record: WalletApprovalSessionRecord,
  observation: WalletTransferRemoval
): WalletTransferRemoval | null {
  const previous = receiptLocation(record);
  if (!previous || !sameObservation(previous, observation)) return null;
  return {
    network: previous.network,
    txHash: previous.txHash,
    logIndex: observation.logIndex ?? previous.logIndex,
    blockOrLedger: observation.blockOrLedger ?? previous.blockOrLedger,
    blockHash: observation.blockHash ?? previous.blockHash,
  };
}

export async function isApprovalReceiptRemoved(
  store: HarnessStore,
  record: WalletApprovalSessionRecord,
  removal: WalletTransferRemoval
) {
  const previous = receiptLocation(record);
  return (
    previous !== null &&
    sameObservation(previous, removal) &&
    store.isWalletCashflowRemoved(previous)
  );
}

export async function projectDeployment(
  store: HarnessStore,
  record: WalletApprovalSessionRecord,
  event: WalletTransferRemoval,
  operation: 'removed' | 'confirmed',
  now: Date
) {
  const { network } = event;
  const state = record.executionResult;
  if (
    record.sessionKind !== 'onboarding' ||
    !state ||
    event.logIndex !== undefined ||
    (network !== 'stellar-testnet' && network !== 'stellar-mainnet') ||
    state['network'] !== network ||
    typeof state['stellarAddress'] !== 'string' ||
    typeof state['credentialId'] !== 'string'
  )
    return;
  const deployed = operation === 'confirmed';
  if (deployed) {
    const wasActive = state['status'] === 'completed';
    const wasSuspended = state['status'] === 'reversed' && state['beforeRemoval'] === 'completed';
    if ((!wasActive && !wasSuspended) || (await store.isWalletCashflowRemoved(event))) return;
    if (state['txHash'] !== event.txHash) {
      if (!wasSuspended) return;
    } else if (!(await approvalReceiptLocation(store, record, event))) return;
  } else if (
    state['status'] !== 'completed' ||
    !(await isApprovalReceiptRemoved(store, record, event))
  )
    return;
  const updatedAt = now.toISOString();
  await store.updateWalletApprovalSessionExecution(
    record.intentId,
    deployed
      ? {
          ...state,
          status: 'completed',
          txHash: event.txHash,
          blockOrLedger: event.blockOrLedger,
          blockHash: event.blockHash,
          beforeRemoval: undefined,
          reversedAt: undefined,
        }
      : { ...state, status: 'reversed', beforeRemoval: 'completed', reversedAt: updatedAt },
    state,
    {
      customerId: record.customerId,
      workspaceId: record.workspaceId,
      network,
      stellarAddress: state['stellarAddress'],
      credentialId: state['credentialId'],
      deployed,
      updatedAt,
    }
  );
}

export async function approvalReceiptLocation(
  store: HarnessStore,
  record: WalletApprovalSessionRecord,
  transfer: WalletTransferRemoval
): Promise<WalletTransferRemoval | null> {
  const previous = receiptLocation(record);
  if (!previous) return null;
  const { network, txHash, logIndex, blockOrLedger, blockHash } = transfer;
  if (sameObservation(previous, transfer)) {
    const morePrecise =
      (previous.logIndex === undefined && logIndex !== undefined) ||
      (previous.blockOrLedger === null && blockOrLedger != null) ||
      (!previous.blockHash && blockHash);
    if (!morePrecise && record.executionResult?.['status'] !== 'reversed') return null;
    return {
      network,
      txHash,
      logIndex: logIndex ?? previous.logIndex,
      blockOrLedger: blockOrLedger ?? previous.blockOrLedger,
      blockHash: blockHash ?? previous.blockHash,
    };
  }
  if ((blockOrLedger ?? -1) < (previous.blockOrLedger ?? -1)) return null;
  const newer =
    (previous.logIndex === undefined || logIndex === undefined || previous.logIndex === logIndex) &&
    (blockOrLedger ?? -1) > (previous.blockOrLedger ?? -1);
  if (!newer && !(await store.isWalletCashflowRemoved(previous))) return null;
  return { network, txHash, logIndex, blockOrLedger, blockHash };
}

export async function findObservedTransfer(
  store: HarnessStore,
  session: ParsedApprovalSession,
  txHash: string,
  receipt?: WalletTransferRemoval
) {
  const { intent } = session.prepared;
  const network = toCashflowNetwork(intent.network);
  if (!network) return;
  const rows = await store.listWalletCashflowByTransaction({
    network,
    txHash,
    customerId: session.record.customerId,
    workspaceId: session.record.workspaceId,
  });
  for (const row of rows) {
    if (row.logIndex < 0 || (receipt && !sameObservation(row, receipt))) continue;
    const event: ConfirmedWalletTransfer = {
      network,
      txHash,
      logIndex: row.logIndex,
      asset: row.asset,
      currency: row.currency,
      blockOrLedger: row.blockOrLedger,
      blockHash: row.blockHash ?? receipt?.blockHash,
      amountMinor: row.amountMinor,
      amountDisplayCents: row.amountDisplayCents,
      occurredAtMs: row.occurredAtMs,
      senderAddress: row.direction === 'inflow' ? row.counterpartyAddress : intent.walletAddress,
      recipientAddress: row.direction === 'inflow' ? intent.walletAddress : row.counterpartyAddress,
    };
    if (transferMatchesApproval(session, event)) return event;
  }
}

export type Assertion = Omit<PasskeyAssertionProof, 'expectedOrigin' | 'expectedRpId'>;
const encoder = new TextEncoder();
async function continuationKey(secret: string) {
  const bytes = await crypto.subtle.digest(
    'SHA-256',
    encoder.encode('pasillo:approval-continuation:v1:' + secret)
  );
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
export async function sealValue(secret: string, binding: string, value: unknown) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(binding) },
    await continuationKey(secret),
    encoder.encode(JSON.stringify(value))
  );
  return bytesToBase64Url(new Uint8Array([...iv, ...new Uint8Array(ciphertext)]));
}

export async function openValue(
  secret: string,
  binding: string,
  ciphertext: string
): Promise<unknown> {
  const bytes = base64UrlToBytes(ciphertext);
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: encoder.encode(binding) },
    await continuationKey(secret),
    bytes.slice(12)
  );
  return JSON.parse(new TextDecoder().decode(plaintext));
}

export async function readApprovalToken(
  secret: string | undefined,
  record: WalletApprovalSessionRecord,
  now: Date
) {
  if (record.sessionKind === 'guardian_update') return null;
  const wrapped = record.prepared['wrappedToken'];
  if (
    !secret ||
    record.consumedAt ||
    record.expiresAt <= now.toISOString() ||
    typeof wrapped !== 'string'
  )
    return null;
  const value = await openValue(
    secret,
    'wallet-approval:' + record.customerId + ':' + record.intentId,
    wrapped
  ).catch(() => null);
  return typeof value === 'string' ? value : null;
}

export function sealAssertions(secret: string, binding: string, assertions: readonly Assertion[]) {
  return sealValue(secret, binding, assertions);
}
export async function openAssertions(secret: string, binding: string, ciphertext: string) {
  return (await openValue(secret, binding, ciphertext)) as Assertion[];
}
