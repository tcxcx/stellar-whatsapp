import { hasPickupReference } from '@stellar-whatsapp/intelligence';
import type {
  AnchorNetwork,
  AnchorSessionRecord,
  AnchorSettlement,
  HarnessStore,
  WalletCashflowLocation,
} from '@stellar-whatsapp/db';
import type { CanonicalTransferIntent } from '@stellar-whatsapp/wallet-core';
import {
  anchorDisplayName,
  stellarRecipientAccount,
  isSep24Recipient,
  isMoneyGramAnchorDomain,
  STELLAR_PINNED_CONTRACTS,
} from '@stellar-whatsapp/wallet-stellar';
import { z } from 'zod';
import {
  recordProtocolCashflowEvent,
  type ConfirmedWalletTransfer,
  type WalletTransferRemoval,
} from '../cashflow';
import { openValue, sealValue } from '../approval/finality';
import { anchorAmountCents } from './domain';
import { AnchorError, findAnchorTransaction } from './provider';

export { rampConfig } from './provider';

const hashPattern = /^[a-fA-F0-9]{64}$/;
const transaction = z.object({
  id: z.string().min(1).max(256),
  kind: z.enum(['deposit', 'withdraw', 'withdrawal']),
  status: z.enum([
    'incomplete',
    'pending_anchor',
    'pending_external',
    'pending_stellar',
    'pending_trust',
    'pending_user',
    'pending_user_transfer_start',
    'pending_user_transfer_complete',
    'pending_customer_info_update',
    'pending_transaction_info_update',
    'pending_sender',
    'pending_receiver',
    'pending_market',
    'pending_restoration',
    'completed',
    'refunded',
    'expired',
    'error',
    'no_market',
    'too_small',
    'too_large',
    'canceled',
    'cancelled',
  ]),
  network: z.string().nullish(),
  amount_in: z.string().nullish(),
  amount_out: z.string().nullish(),
  amount_in_asset: z.string().nullish(),
  amount_out_asset: z.string().nullish(),
  from: z.string().nullish(),
  to: z.string().nullish(),
  external_transaction_id: z.string().trim().max(256).nullish(),
  stellar_transaction_id: z.string().regex(hashPattern).nullish(),
  withdraw_anchor_account: z.string().nullish(),
  withdraw_memo: z.string().max(256).nullish(),
  withdraw_memo_type: z.string().nullish(),
  updated_at: z.iso
    .datetime({ offset: true })
    .refine((s) => Number.isFinite(Date.parse(s)))
    .nullish(),
});
type Transaction = z.infer<typeof transaction>;
type Anchor = AnchorSessionRecord & {
  network: AnchorNetwork;
  walletAddress: string;
  assetCode: 'USDC' | 'EURC';
  kind: 'deposit' | 'withdraw';
  externalTxId: string;
};
type Receipt = Pick<WalletCashflowLocation, 'txHash' | 'blockHash' | 'blockOrLedger'> & {
  logIndex?: number;
  occurredAtMs: number;
  counterparty?: string;
};
const failed = new Set([
  'expired',
  'error',
  'no_market',
  'too_small',
  'too_large',
  'canceled',
  'cancelled',
  'refunded',
]);

async function bound(
  store: HarnessStore,
  session: AnchorSessionRecord | null,
  customerId?: string
): Promise<Anchor | null> {
  if (
    !session?.network ||
    !session.walletAddress ||
    !session.externalTxId ||
    !Number.isSafeInteger(session.amountCents) ||
    session.amountCents <= 0 ||
    (session.assetCode !== 'USDC' && session.assetCode !== 'EURC') ||
    (session.kind !== 'deposit' && session.kind !== 'withdraw') ||
    (customerId !== undefined && session.customerId !== customerId)
  )
    return null;
  const wallet = await store.getCustomerWallet(session.customerId);
  if (
    !wallet?.stellarDeployed ||
    wallet.workspaceId !== session.workspaceId ||
    wallet.stellarNetwork !== session.network ||
    wallet.stellarAddress !== session.walletAddress
  )
    return null;
  return session as Anchor;
}

function minor(session: Anchor) {
  return (BigInt(session.amountCents) * 100000n).toString();
}

function checkNotification(session: Anchor, event: Transaction) {
  const deposit = session.kind === 'deposit';
  const asset = deposit ? event.amount_out_asset : event.amount_in_asset;
  const amount = deposit ? event.amount_out : event.amount_in;
  const owner = deposit ? event.to : event.from;
  const pins =
    session.network === 'stellar-mainnet'
      ? STELLAR_PINNED_CONTRACTS.mainnet
      : STELLAR_PINNED_CONTRACTS.testnet;
  const issuer = session.assetCode === 'USDC' ? pins.usdcClassicIssuer : pins.eurcClassicIssuer;
  const destination = event.withdraw_anchor_account;
  if (
    (event.network !== null &&
      event.network !== undefined &&
      event.network !== session.network &&
      event.network !== 'stellar' &&
      event.network !== 'STELLAR') ||
    (event.kind === 'withdrawal' ? 'withdraw' : event.kind) !== session.kind ||
    (amount != null && anchorAmountCents(amount) !== session.amountCents) ||
    (asset != null &&
      asset !== session.assetCode &&
      asset !== 'stellar:' + session.assetCode + ':' + issuer) ||
    (owner != null && owner !== session.walletAddress) ||
    (event.stellar_transaction_id &&
      session.stellarTxHash &&
      session.stellarTxHash !== event.stellar_transaction_id.toLowerCase()) ||
    (destination != null &&
      (deposit ||
        !isSep24Recipient(destination) ||
        stellarRecipientAccount(destination) === session.walletAddress ||
        (session.settlement.counterparty && destination !== session.settlement.counterparty))) ||
    (session.memo && event.withdraw_memo && session.memo !== event.withdraw_memo)
  ) {
    throw new AnchorError('ANCHOR_TRANSACTION_MISMATCH', 409);
  }
  return !!amount && !!asset && !!owner;
}

async function knownReceipt(
  store: HarnessStore,
  session: Anchor,
  txHash: string,
  counterparty?: string
): Promise<Receipt | undefined> {
  const leg = session.kind === 'deposit' ? 'inflow' : 'outflow';
  const rows = await store.listWalletCashflowByTransaction({
    network: session.network,
    txHash,
    customerId: session.customerId,
    workspaceId: session.workspaceId,
  });
  const matches = rows.filter(
    (row) =>
      row.direction === leg &&
      row.asset === session.assetCode &&
      row.amountMinor === minor(session) &&
      (!counterparty || row.counterpartyAddress === counterparty)
  );
  if (rows.length && matches.length !== 1) throw new AnchorError('ANCHOR_RECEIPT_MISMATCH', 409);
  const row = matches[0];
  if (!row) return;
  return {
    txHash,
    logIndex: row.logIndex,
    blockHash: row.blockHash,
    blockOrLedger: row.blockOrLedger,
    occurredAtMs: row.occurredAtMs,
    counterparty: row.counterpartyAddress ?? undefined,
  };
}

function statusOf(
  session: Anchor,
  settlement: AnchorSettlement,
  hash: string | null,
  memo: string | null
) {
  const status = settlement.providerStatus ?? 'interactive_ready';
  if (failed.has(status)) return status;
  if (settlement.confirmedAt) {
    if (session.kind === 'deposit' || status === 'completed') return 'completed';
    return status === 'pending_user_transfer_complete' ? status : 'pending_anchor';
  }
  const waiting = status === 'completed' || status === 'pending_user_transfer_complete' || !!hash;
  if (session.kind === 'withdraw' && (waiting || status === 'pending_user_transfer_start')) {
    if (memo) return 'memo_unsupported';
    if (!settlement.counterparty) return 'pending_instructions';
    if (!waiting && settlement.intentId) return 'pending_approval';
  }
  if (waiting) return 'pending_confirmation';
  return status;
}

async function record(store: HarnessStore, session: Anchor) {
  const { network, stellarTxHash: txHash, settlement } = session;
  if (!txHash || !settlement.confirmedAt || session.status === 'reversed') return;
  const deposit = session.kind === 'deposit';
  const row = await recordProtocolCashflowEvent({
    store,
    customerId: session.customerId,
    workspaceId: session.workspaceId,
    network,
    txHash,
    logIndex: settlement.logIndex,
    blockHash: settlement.blockHash,
    blockOrLedger: settlement.blockOrLedger,
    direction: deposit ? 'inflow' : 'outflow',
    kind: deposit ? 'income_inflow' : 'spending_outflow',
    category: deposit ? 'cash_in' : 'cash_out',
    provenance: 'anchor_ramp',
    asset: session.assetCode,
    amountMinor: minor(session),
    amountDisplayCents: session.amountCents,
    counterpartyAddress: settlement.counterparty,
    counterpartyLabel: anchorDisplayName(network, session.anchorDomain),
    referenceId: session.id,
    occurredAtMs: Date.parse(settlement.confirmedAt),
  });
  if (row.reorgedAt) {
    await store.updateAnchorSessionStatus(session.id, {
      expectedRevision: session.revision,
      status: 'reversed',
      updatedAt: row.reorgedAt,
    });
  }
}

function pickupBinding(session: Anchor) {
  return JSON.stringify([
    'cash-pickup',
    session.network,
    session.anchorDomain,
    session.id,
    session.externalTxId,
    session.customerId,
    session.workspaceId,
    session.walletAddress,
  ]);
}

const pickupReference = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 -]{0,63}$/);

export async function readPickupReference(
  store: HarnessStore,
  customerId: string,
  sessionId: string,
  secret: string
) {
  const session = await bound(store, await store.getAnchorSession(sessionId), customerId);
  if (
    !session ||
    !hasPickupReference(session) ||
    !session.stellarTxHash ||
    !session.settlement.sealedPickup
  )
    return null;
  const { logIndex, blockHash, blockOrLedger } = session.settlement;
  if (
    await store.isWalletCashflowRemoved({
      network: session.network,
      txHash: session.stellarTxHash,
      logIndex,
      blockHash,
      blockOrLedger,
    })
  )
    return null;
  const value = await openValue(
    secret,
    pickupBinding(session),
    session.settlement.sealedPickup
  ).catch(() => null);
  return pickupReference.safeParse(value).data ?? null;
}

// MoneyGram includes microseconds. JavaScript Date alone would order distinct updates as ties.
function providerTime(iso: string) {
  const fraction = iso.match(/\.(\d+)/)?.[1] ?? '';
  return new Date(iso).toISOString().slice(0, 19) + '.' + fraction.replace(/0+$/, '');
}

function staleSnapshot(state: AnchorSettlement, event: Transaction) {
  if (!state.providerUpdatedAt || !Number.isFinite(Date.parse(state.providerUpdatedAt)))
    return false;
  if (event.updated_at) {
    const previous = providerTime(state.providerUpdatedAt);
    const incoming = providerTime(event.updated_at);
    if (incoming !== previous) return incoming < previous;
    if (state.providerStatus === event.status) return false;
  }
  if (failed.has(event.status)) return false;
  return !(
    state.providerStatus === 'pending_user_transfer_start' &&
    [
      'pending_customer_info_update',
      'pending_transaction_info_update',
      'pending_restoration',
      'pending_user',
      'incomplete',
    ].includes(event.status)
  );
}

interface Change {
  readonly pickupSecret?: string;
  readonly provider?: Transaction;
  readonly receipt?: Receipt;
  readonly approvedIntent?: CanonicalTransferIntent;
}

async function transition(
  store: HarnessStore,
  session: Anchor,
  change: Change,
  now: Date,
  retry = true
): Promise<AnchorSessionRecord> {
  const { approvedIntent } = change;
  const provider =
    change.provider && !staleSnapshot(session.settlement, change.provider)
      ? change.provider
      : undefined;
  if (change.provider && !provider && !change.receipt && !approvedIntent) return session;
  const proof = provider ? checkNotification(session, provider) : false;
  if (
    approvedIntent &&
    (!matchesIntent(session, approvedIntent) ||
      session.settlement.intentId !== approvedIntent.intentId)
  )
    throw new AnchorError('ANCHOR_NOT_RESERVED', 409);
  const hash =
    change.receipt?.txHash ??
    provider?.stellar_transaction_id?.toLowerCase() ??
    session.stellarTxHash;
  if (
    hash &&
    (!hashPattern.test(hash) || (session.stellarTxHash && hash !== session.stellarTxHash))
  )
    throw new AnchorError('ANCHOR_HASH_MISMATCH', 409);
  const next = { ...session.settlement };
  let memo = session.memo;
  if (provider) {
    const previous = next.providerStatus;
    const late =
      (previous === 'completed' && provider.status !== 'refunded') ||
      (previous && failed.has(previous)) ||
      (previous === 'pending_user_transfer_complete' &&
        provider.status !== 'completed' &&
        !failed.has(provider.status));
    if (
      provider.status === 'pending_user_transfer_complete' &&
      session.kind === 'withdraw' &&
      isMoneyGramAnchorDomain(session.network, session.anchorDomain) &&
      (!late || previous === provider.status) &&
      provider.external_transaction_id
    ) {
      if (!change.pickupSecret) throw new AnchorError('PICKUP_STORAGE_UNAVAILABLE', 503);
      const reference = pickupReference.safeParse(provider.external_transaction_id);
      if (!reference.success) throw new AnchorError('INVALID_ANCHOR_NOTIFICATION', 400);
      const binding = pickupBinding(session);
      if (next.sealedPickup) {
        const saved = await openValue(change.pickupSecret, binding, next.sealedPickup).catch(
          () => null
        );
        if (saved !== reference.data) throw new AnchorError('ANCHOR_TRANSACTION_MISMATCH', 409);
      } else next.sealedPickup = await sealValue(change.pickupSecret, binding, reference.data);
    }
    if (!late) {
      if (provider.status === 'completed' || failed.has(provider.status)) delete next.sealedPickup;
      next.providerStatus = provider.status;
      if (provider.updated_at) next.providerUpdatedAt = provider.updated_at;
    }
    if (session.kind === 'withdraw') {
      if (
        provider.withdraw_memo ||
        (provider.withdraw_memo_type && provider.withdraw_memo_type !== 'none')
      ) {
        if (next.confirmedAt) throw new AnchorError('ANCHOR_TRANSACTION_MISMATCH', 409);
        memo = provider.withdraw_memo || 'required';
      }
      if (!next.confirmedAt && provider.withdraw_anchor_account && proof)
        next.counterparty = provider.withdraw_anchor_account;
    }
  }
  const hasInstructions = session.kind === 'deposit' || (!!next.counterparty && !memo);
  const indexed =
    hash && hasInstructions
      ? await knownReceipt(store, session, hash, next.counterparty)
      : undefined;
  const receipt =
    indexed ??
    change.receipt ??
    (provider?.status === 'completed' && proof && hash && session.kind === 'deposit'
      ? { txHash: hash, occurredAtMs: now.getTime() }
      : undefined);
  if (hasInstructions && receipt) {
    next.confirmedAt ??= new Date(receipt.occurredAtMs).toISOString();
    if (receipt.logIndex !== undefined && receipt.logIndex >= 0) next.logIndex = receipt.logIndex;
    if (receipt.blockHash) next.blockHash = receipt.blockHash;
    if (receipt.blockOrLedger != null) next.blockOrLedger = receipt.blockOrLedger;
    if (receipt.counterparty) next.counterparty = receipt.counterparty;
  }
  const removed =
    hash &&
    (await store.isWalletCashflowRemoved({
      network: session.network,
      txHash: hash,
      logIndex: next.logIndex,
      blockHash: next.blockHash,
      blockOrLedger: next.blockOrLedger,
    }));
  const status = removed ? 'reversed' : statusOf(session, next, hash, memo);
  const interactiveUrl =
    hash || status === 'completed' || failed.has(status) || status === 'memo_unsupported'
      ? null
      : session.interactiveUrl;
  if (
    session.status === status &&
    session.stellarTxHash === hash &&
    session.memo === memo &&
    JSON.stringify(session.settlement) === JSON.stringify(next)
  ) {
    await record(store, session);
    return session;
  }
  const updated = await store.updateAnchorSessionStatus(session.id, {
    expectedRevision: session.revision,
    status,
    stellarTxHash: hash,
    settlement: next,
    memo,
    interactiveUrl,
    updatedAt: now.toISOString(),
  });
  if (!updated) {
    const latest = retry ? await bound(store, await store.getAnchorSession(session.id)) : null;
    if (latest) return transition(store, latest, change, now, false);
    throw new AnchorError('ANCHOR_CONCURRENT_UPDATE', 503);
  }
  await record(store, updated as Anchor);
  return updated;
}

export async function processAnchorNotification(
  store: HarnessStore,
  binding: { network: AnchorNetwork; anchorDomain: string },
  rawBody: string,
  now: Date,
  pickupSecret?: string
) {
  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    throw new AnchorError('INVALID_ANCHOR_NOTIFICATION', 400);
  }
  const parsed = transaction.safeParse(
    body && typeof body === 'object' && 'transaction' in body ? body.transaction : body
  );
  if (!parsed.success) throw new AnchorError('INVALID_ANCHOR_NOTIFICATION', 400);
  const session = await bound(
    store,
    await findAnchorTransaction(store, { ...binding, externalTxId: parsed.data.id })
  );
  if (!session) throw new AnchorError('UNKNOWN_ANCHOR_SESSION', 404);
  return transition(store, session, { provider: parsed.data, pickupSecret }, now);
}

function validWithdrawal(session: Anchor, now: Date) {
  return (
    session.kind === 'withdraw' &&
    session.status === 'pending_user_transfer_start' &&
    session.settlement.providerStatus === session.status &&
    !session.memo &&
    !session.stellarTxHash &&
    !session.settlement.intentId &&
    !!session.settlement.counterparty &&
    Date.parse(session.expiresAt) > now.getTime()
  );
}

export async function readAnchorWithdrawal(
  store: HarnessStore,
  customerId: string,
  sessionId: string,
  now: Date = new Date()
) {
  const session = await bound(store, await store.getAnchorSession(sessionId), customerId);
  if (!session || !validWithdrawal(session, now)) return null;
  return {
    session,
    network: session.network,
    asset: session.assetCode,
    amountMinor: minor(session),
    amountCents: session.amountCents,
    recipientAddress: session.settlement.counterparty!,
    recipientMemo: undefined,
  };
}

function matchesIntent(session: Anchor, intent: CanonicalTransferIntent) {
  return (
    session.kind === 'withdraw' &&
    !session.memo &&
    intent.recipientMemo === undefined &&
    intent.actionKind === 'anchor_cashout' &&
    intent.lane === 'customer_self_custody' &&
    intent.family === 'stellar' &&
    intent.intentId.length > 0 &&
    session.id === intent.beneficiaryId &&
    session.customerId === intent.customerId &&
    session.network === intent.network &&
    session.walletAddress === intent.walletAddress &&
    session.assetCode === intent.asset &&
    intent.assetDecimals === 7 &&
    minor(session) === intent.amountMinor &&
    intent.displayAmountCents === session.amountCents &&
    intent.displayCurrency === (session.assetCode === 'USDC' ? 'USD' : 'EUR') &&
    intent.feeMinor === '0' &&
    intent.displayFeeCents === 0 &&
    session.settlement.counterparty === intent.recipientAddress
  );
}

interface WithdrawalRequest {
  readonly store: HarnessStore;
  readonly sessionId: string;
  readonly intent: CanonicalTransferIntent;
  readonly now?: Date;
}

export async function reserveAnchorWithdrawal({
  store,
  sessionId,
  intent,
  now = new Date(),
}: WithdrawalRequest): Promise<boolean> {
  const session = await bound(store, await store.getAnchorSession(sessionId), intent.customerId);
  if (
    !session ||
    !matchesIntent(session, intent) ||
    !validWithdrawal(session, now) ||
    !(Date.parse(intent.expiresAt) > now.getTime())
  )
    return false;
  return Boolean(
    await store.updateAnchorSessionStatus(session.id, {
      expectedRevision: session.revision,
      status: 'pending_approval',
      settlement: { ...session.settlement, intentId: intent.intentId },
      updatedAt: now.toISOString(),
    })
  );
}

export async function releaseAnchorWithdrawal({
  store,
  sessionId,
  intent,
  now = new Date(),
}: WithdrawalRequest): Promise<void> {
  const session = await bound(store, await store.getAnchorSession(sessionId), intent.customerId);
  if (
    !session ||
    !matchesIntent(session, intent) ||
    session.settlement.intentId !== intent.intentId ||
    session.stellarTxHash ||
    session.status !== 'pending_approval'
  )
    return;
  const { intentId: _, ...settlement } = session.settlement;
  await store.updateAnchorSessionStatus(session.id, {
    expectedRevision: session.revision,
    status: 'pending_user_transfer_start',
    settlement,
    updatedAt: now.toISOString(),
  });
}

export async function confirmAnchorWithdrawal({
  store,
  sessionId,
  intent,
  now = new Date(),
  txHash,
  ...location
}: WithdrawalRequest & {
  readonly txHash: string;
  readonly logIndex?: number;
  readonly blockHash?: string | null;
  readonly blockOrLedger?: number | null;
}): Promise<AnchorSessionRecord> {
  const session = await bound(store, await store.getAnchorSession(sessionId), intent.customerId);
  if (!session || !hashPattern.test(txHash)) throw new AnchorError('INVALID_ANCHOR_RECEIPT', 409);
  return transition(
    store,
    session,
    {
      approvedIntent: intent,
      receipt: {
        ...location,
        txHash: txHash.toLowerCase(),
        occurredAtMs: now.getTime(),
        counterparty: intent.recipientAddress,
      },
    },
    now
  );
}

export async function handleAnchorLedgerEvent(
  store: HarnessStore,
  event: ConfirmedWalletTransfer | WalletTransferRemoval,
  now: Date
): Promise<void> {
  if (event.network !== 'stellar-mainnet' && event.network !== 'stellar-testnet') return;
  const sessions = await store.listAnchorSessionsByTransaction({
    network: event.network,
    txHash: event.txHash,
  });
  for (const candidate of sessions) {
    const session = await bound(store, candidate);
    if (!session) continue;
    if (
      event.logIndex !== undefined &&
      session.settlement.logIndex !== undefined &&
      session.settlement.logIndex !== event.logIndex
    )
      continue;
    if ('amountMinor' in event) {
      const deposit = session.kind === 'deposit';
      const owner = deposit
        ? event.recipientAddress && stellarRecipientAccount(event.recipientAddress)
        : event.senderAddress;
      const counterparty = deposit ? event.senderAddress : event.recipientAddress;
      if (
        event.asset !== session.assetCode ||
        event.amountMinor !== minor(session) ||
        owner !== session.walletAddress ||
        (session.settlement.counterparty && counterparty !== session.settlement.counterparty)
      )
        continue;
      await transition(
        store,
        session,
        { receipt: { ...event, counterparty: counterparty ?? undefined } },
        now
      );
    } else {
      await transition(store, session, {}, now);
    }
  }
}
