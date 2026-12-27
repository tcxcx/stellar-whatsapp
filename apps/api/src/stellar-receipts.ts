import { StrKey } from '@stellar/stellar-sdk';
import type { HarnessStore } from '@stellar-whatsapp/db';
import {
  assertSafeStellarHttpsUrl,
  getStellarNetworkContracts,
  stellarEnvelopeDetails,
  stellarReceiptAccounts,
  type StellarNetwork,
} from '@stellar-whatsapp/wallet-stellar';
import { z } from 'zod';
import type { FinalityMessage } from './approval/finality';
import type { WalletTransferRemoval } from './cashflow';

const hash = z
  .string()
  .regex(/^[a-f\d]{64}$/i)
  .toLowerCase();
const gAddress = z
  .string()
  .length(56)
  .refine((value) => StrKey.isValidEd25519PublicKey(value));
const transactionRow = z
  .object({
    kind: z.literal('stellar_tx'),
    network: z.enum(['stellar-testnet', 'stellar-mainnet']),
    transaction_hash: hash,
    inner_transaction_hash: hash.or(z.literal('')).nullish(),
    account: gAddress,
    fee_account: gAddress.or(z.literal('')).nullish(),
    successful: z.boolean(),
    ledger_sequence: z.number().int().positive().max(0xffffffff),
    ledger_hash: hash,
    _gs_op: z.enum(['i', 'd', 'u']),
  })
  .strict()
  .refine(
    (row) =>
      Boolean(row.inner_transaction_hash) === Boolean(row.fee_account) &&
      row.inner_transaction_hash !== row.transaction_hash
  );
const horizonRecord = z.object({
  hash,
  successful: z.boolean(),
  ledger: z.number().int().positive(),
  envelope_xdr: z.string().min(4).max(140_000),
});

export type VerifiedStellarEnvelope = NonNullable<ReturnType<typeof stellarEnvelopeDetails>>;
export type FinalityEvent = Omit<FinalityMessage, 'blockOrLedger'> & {
  blockOrLedger?: number;
  stellarProof?: Pick<VerifiedStellarEnvelope, 'invocationHash' | 'innerHash'>;
  projectionOnly?: true;
};
type StellarReceiptPush =
  | { kind: 'receipt'; event: FinalityEvent }
  | { kind: 'removed'; location: WalletTransferRemoval }
  | { kind: 'ignored' }
  | { kind: 'error'; code: string; status: 400 | 403 | 409 | 503 };

interface HorizonSource {
  horizonUrl?: string;
  fetchImpl?: typeof fetch;
}
export async function readStellarEnvelope(
  event: {
    network: StellarNetwork;
    txHash: string;
    blockOrLedger?: number;
    status: FinalityMessage['status'];
  },
  source: HorizonSource
) {
  const { network, txHash, status, blockOrLedger } = event;
  const horizon = assertSafeStellarHttpsUrl(
    source.horizonUrl?.trim() || getStellarNetworkContracts(network).horizonUrl,
    'Horizon'
  );
  const url = new URL(horizon);
  url.pathname = url.pathname.replace(/\/+$/, '') + '/transactions/' + txHash;
  const response = await (source.fetchImpl ?? fetch)(url.toString(), {
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error('STELLAR_EVIDENCE_UNAVAILABLE');
  const record = horizonRecord.safeParse(await response.json());
  if (
    !record.success ||
    record.data.successful !== (status === 'confirmed') ||
    record.data.hash !== txHash ||
    (blockOrLedger !== undefined && record.data.ledger !== blockOrLedger)
  )
    throw new Error('STELLAR_EVIDENCE_MISMATCH');
  const envelopeXdr = record.data.envelope_xdr;
  const details = stellarEnvelopeDetails(network, txHash, envelopeXdr);
  if (!details) throw new Error('STELLAR_EVIDENCE_MISMATCH');
  return details;
}

export function isStellarTransactionRow(value: unknown): boolean {
  return (
    typeof value === 'object' && value !== null && 'kind' in value && value.kind === 'stellar_tx'
  );
}

export async function readStellarReceipt(
  payload: unknown,
  input: HorizonSource & {
    store: HarnessStore;
    network: StellarNetwork;
    accounts?: string;
  }
): Promise<StellarReceiptPush> {
  const parsed = transactionRow.safeParse(payload);
  if (!parsed.success) return { kind: 'error', status: 400, code: 'INVALID_STELLAR_RECEIPT' };
  const row = parsed.data;
  if (row.network !== input.network)
    return { kind: 'error', status: 409, code: 'NETWORK_MISMATCH' };
  let accounts: string[];
  try {
    accounts = stellarReceiptAccounts(input.accounts);
  } catch {
    accounts = [];
  }
  if (!accounts.length)
    return { kind: 'error', status: 503, code: 'STELLAR_RECEIPT_ACCOUNTS_NOT_CONFIGURED' };
  if (!accounts.includes(row.account) && (!row.fee_account || !accounts.includes(row.fee_account)))
    return { kind: 'error', status: 403, code: 'UNEXPECTED_STELLAR_SPONSOR' };
  const { network, transaction_hash: txHash, inner_transaction_hash: inner } = row;
  const location = {
    network,
    txHash,
    blockOrLedger: row.ledger_sequence,
    blockHash: row.ledger_hash,
  };
  if (row._gs_op === 'd') return { kind: 'removed', location };
  const { store } = input;
  const event = {
    ...location,
    status: row.successful ? ('confirmed' as const) : ('failed' as const),
  };
  const ownsTransaction = async (hash: string) =>
    (await store.listWalletApprovalSessionsByTransaction(network, hash)).length > 0 ||
    Boolean(await store.getClaimablePaymentLinkByTransaction(hash));
  if (await store.isWalletCashflowRemoved(location)) return { kind: 'ignored' };
  const direct = await ownsTransaction(txHash);
  if (direct && (!inner || !row.successful)) return { kind: 'receipt', event };
  const family = row.successful
    ? await store.getStellarReceiptFamily(network, inner || txHash)
    : null;
  if (direct && family?.innerHash === inner && family?.txHashes.includes(txHash))
    return { kind: 'receipt', event };
  const related =
    row.successful && (Boolean(family) || Boolean(inner && (await ownsTransaction(inner))));
  if (!direct && !related && !(await store.findUnconfirmedStellarApproval(network)))
    return { kind: 'ignored' };
  let proof: Awaited<ReturnType<typeof readStellarEnvelope>>;
  try {
    proof = await readStellarEnvelope(event, input);
    const { account, feeAccount, innerHash } = proof;
    if (
      account !== row.account ||
      feeAccount !== (row.fee_account || null) ||
      innerHash !== (inner || null)
    )
      throw new Error('STELLAR_EVIDENCE_MISMATCH');
  } catch {
    return { kind: 'error', code: 'STELLAR_EVIDENCE_UNAVAILABLE', status: 503 };
  }
  const { invocationHash } = proof;
  if (
    !direct &&
    !related &&
    !(
      invocationHash && (await store.findUnconfirmedStellarApproval(network, { invocationHash }))
    ) &&
    !(await ownsTransaction(txHash))
  )
    return { kind: 'ignored' };
  return { kind: 'receipt', event: { ...event, stellarProof: proof } };
}

export async function stellarReplacement(store: HarnessStore, event: WalletTransferRemoval) {
  const { network } = event;
  if (network !== 'stellar-testnet' && network !== 'stellar-mainnet') return;
  const family = await store.getStellarReceiptFamily(network, event.txHash);
  if (!family) return;
  const hashes = [...new Set([...family.txHashes, family.innerHash])];
  if (hashes.length < 2) return;
  const receipts = await Promise.all(
    hashes.map(async (hash) => {
      const row = await store.getChainReceipt(network, hash);
      if (row?.status !== 'confirmed' || (await store.isWalletCashflowRemoved(row))) return null;
      return row;
    })
  );
  const winner = receipts
    .filter((row) => row !== null)
    .sort((a, b) => b.blockOrLedger - a.blockOrLedger || a.txHash.localeCompare(b.txHash))[0];
  if (!winner) return;
  const prior = hashes.filter(
    (hash, i) =>
      !receipts[i] &&
      hash !== winner.txHash &&
      (event.logIndex === undefined || hash === event.txHash)
  );
  if (!prior.length) return;
  return { prior, receipt: { ...winner, network } };
}
