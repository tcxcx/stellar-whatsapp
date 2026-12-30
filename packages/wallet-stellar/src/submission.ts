import { StrKey, rpc, hash, TransactionBuilder, type Transaction } from '@stellar/stellar-sdk';
import type { SubmittedTransactionResult } from '@stellar-whatsapp/wallet-core';
import {
  getStellarNetworkContracts,
  MAX_RESOURCE_FEE_STROOPS,
  type StellarNetwork,
} from './constants';

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function assembleSorobanSubmission(
  transaction: Transaction,
  simulation: rpc.Api.SimulateTransactionResponse
): Transaction {
  if (rpc.Api.isSimulationError(simulation)) {
    throw new Error(`Soroban RPC simulation failed: ${simulation.error}`);
  }
  if (rpc.Api.isSimulationRestore(simulation) || !simulation.result) {
    throw new Error('Soroban RPC simulation did not produce an executable invocation.');
  }
  const fee = BigInt(simulation.minResourceFee);
  if (fee < 0n || fee > MAX_RESOURCE_FEE_STROOPS) {
    throw new Error('SECURITY_BLOCK: Invalid Soroban simulation resource fee.');
  }
  const assembled = rpc.assembleTransaction(transaction, simulation).build();
  const resourceFee = BigInt(assembled.fee) - BigInt(transaction.fee);
  if (resourceFee < fee || resourceFee > MAX_RESOURCE_FEE_STROOPS) {
    throw new Error('SECURITY_BLOCK: Invalid assembled Soroban resource fee.');
  }
  return assembled;
}

export interface RelayerSubmissionResult {
  readonly txHash: string;
  readonly ledger?: number;
  readonly transactionId?: string;
  readonly status?: string;
}

export interface StellarSubmissionReceipt extends RelayerSubmissionResult {
  readonly status: SubmittedTransactionResult['status'];
}

export function stellarReceiptAccounts(value?: string): string[] {
  if (!value?.trim()) return [];
  const accounts = [...new Set(value.split(',').map((source) => source.trim()))];
  if (accounts.length > 100 || accounts.some((account) => !StrKey.isValidEd25519PublicKey(account)))
    throw new Error(
      'STELLAR_RECEIPT_ACCOUNTS requires a comma-separated list of public G addresses.'
    );
  return accounts;
}

export function stellarTransactionHash(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-fA-F0-9]{64}$/.test(value)) {
    throw new Error('Expected a Stellar transaction hash.');
  }
  return value.toLowerCase();
}

export function stellarSubmissionReceipt(input: RelayerSubmissionResult): StellarSubmissionReceipt {
  const txHash = stellarTransactionHash(input.txHash);
  const state = typeof input.status === 'string' ? input.status.trim().toLowerCase() : '';
  let status: StellarSubmissionReceipt['status'] = 'submitted';
  switch (state) {
    case 'confirmed':
    case 'success':
      status = 'confirmed';
      break;
    case 'failed':
    case 'error':
    case 'rejected':
    case 'expired':
    case 'cancelled':
    case 'canceled':
    case 'try_again_later':
      status = 'failed';
      break;
  }
  return {
    txHash,
    status,
    ...(typeof input.transactionId === 'string' && input.transactionId
      ? { transactionId: input.transactionId }
      : {}),
    ...(status !== 'submitted' &&
    input.ledger &&
    Number.isSafeInteger(input.ledger) &&
    input.ledger > 0
      ? { ledger: input.ledger }
      : {}),
  };
}

/** What puts an end to a signed broadcast that no ledger has included. */
export interface StellarBroadcastLimit {
  /** Only ledgers that close by this time, in unix seconds, can include the envelope. */
  readonly maxTime?: number;
  /** The signed approval inside the envelope. It works once, and never after its ledger. */
  readonly authorization?: {
    readonly address: string;
    readonly nonce: string;
    readonly expirationLedger: number;
  };
}

export type BeforeStellarBroadcast = (
  invocationHash: string,
  expectedHash?: string,
  limit?: StellarBroadcastLimit
) => Promise<void>;

export function stellarInvocationHash(input: {
  network: StellarNetwork;
  funcXdr: string;
  authXdrs: readonly string[];
}) {
  return bytesToHex(hash(JSON.stringify([input.network, input.funcXdr, input.authXdrs])));
}

export function stellarEnvelopeDetails(
  network: StellarNetwork,
  txHash: string,
  envelopeXdr: string
) {
  try {
    const tx = TransactionBuilder.fromXdr(
      envelopeXdr,
      getStellarNetworkContracts(network).networkPassphrase
    );
    if (bytesToHex(tx.hash()) !== stellarTransactionHash(txHash)) return null;
    const inner = 'innerTransaction' in tx ? tx.innerTransaction : tx;
    const [op] = inner.operations;
    const invocationHash =
      inner.operations.length === 1 && op?.type === 'invokeHostFunction'
        ? stellarInvocationHash({
            network,
            funcXdr: op.func.toXdr('base64'),
            authXdrs: (op.auth ?? []).map((entry) => entry.toXdr('base64')),
          })
        : null;
    return {
      invocationHash,
      account: inner.source,
      feeAccount: 'innerTransaction' in tx ? tx.feeSource : null,
      innerHash: 'innerTransaction' in tx ? bytesToHex(inner.hash()) : null,
    };
  } catch {
    return null;
  }
}

export function stellarEnvelopeInvocation(
  network: StellarNetwork,
  txHash: string,
  envelopeXdr: string
): string | null {
  return stellarEnvelopeDetails(network, txHash, envelopeXdr)?.invocationHash ?? null;
}
