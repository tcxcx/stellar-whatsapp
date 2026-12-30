import {
  type ClaimablePaymentLinkRecord,
  type CustomerWalletRecord,
  type HarnessStore,
  type WalletApprovalSessionRecord,
  type IndexedReceiptReplacement,
} from '@stellar-whatsapp/db';
import {
  resolveStellarClaimEscrowAddress,
  type StellarClaimEscrowEnv,
  submitStellarClaimPayout,
} from '@stellar-whatsapp/wallet-stellar';
import {
  type ConfirmedWalletTransfer,
  recordProtocolCashflowEvent,
  type WalletTransferRemoval,
} from '../cashflow';
import { activeNetwork } from '../chain-config';
import { centsToAmountMinor } from '../deposits';
import { type PaymentCheckBindings, watchPayment } from './payment-checks';

interface ClaimReceipt extends WalletTransferRemoval {
  readonly innerHash?: string | null;
  readonly priorTxHash?: string;
  readonly status: 'failed' | 'confirmed';
  readonly transfer?: ConfirmedWalletTransfer;
}

function paymentAsset(link: ClaimablePaymentLinkRecord) {
  if (link.currency === 'USD' && link.assetCode === 'USDC') return 'USDC';
  if (link.currency === 'EUR' && link.assetCode === 'EURC') return 'EURC';
  return null;
}

export function addressedPhone(hint: string | null | undefined) {
  const value = hint?.trim().replace(/[(). -]/g, '');
  return value && /^\+?[1-9]\d{6,14}$/.test(value) ? value.replace(/^\+/, '') : null;
}

export async function recordClaimFunding(
  store: HarnessStore,
  link: ClaimablePaymentLinkRecord,
  location: WalletTransferRemoval & { occurredAtMs?: number },
  now: Date
) {
  const row = await recordProtocolCashflowEvent({
    store,
    network: location.network,
    txHash: location.txHash,
    logIndex: location.logIndex,
    blockOrLedger: location.blockOrLedger,
    blockHash: location.blockHash,
    customerId: link.senderCustomerId,
    workspaceId: link.workspaceId,
    asset: link.assetCode,
    currency: link.currency,
    amountMinor: centsToAmountMinor(link.amountCents, 7),
    amountDisplayCents: link.amountCents,
    direction: 'outflow',
    kind: 'swap_neutral',
    category: 'peer_transfer',
    provenance: 'claimable_link',
    referenceId: link.id,
    counterpartyAddress: link.onchainEscrowId,
    occurredAtMs: location.occurredAtMs ?? now.getTime(),
    nowIso: now.toISOString(),
  });
  return (
    !row.reorgedAt &&
    row.referenceId === link.id &&
    !(await store.isWalletCashflowRemoved(location))
  );
}

export async function fundingReplacement(
  store: HarnessStore,
  record: WalletApprovalSessionRecord,
  id: string,
  priorTxHash: string,
  transfer: ConfirmedWalletTransfer,
  now: Date
): Promise<Extract<IndexedReceiptReplacement, { kind: 'funding' }> | null> {
  const link = await store.getClaimablePaymentLink(id);
  if (
    !link ||
    link.kind !== 'claimable_link' ||
    link.status !== 'funding_reversed' ||
    link.txHash !== priorTxHash ||
    link.senderCustomerId !== record.customerId ||
    link.workspaceId !== record.workspaceId ||
    !link.onchainEscrowId ||
    transfer.recipientAddress !== link.onchainEscrowId ||
    link.assetCode !== transfer.asset ||
    link.currency !== transfer.currency ||
    transfer.amountMinor !== centsToAmountMinor(link.amountCents, 7)
  )
    return null;
  const sender = await store.getCustomerWallet(record.customerId);
  if (
    sender?.workspaceId !== link.workspaceId ||
    sender.stellarNetwork !== transfer.network ||
    sender.stellarAddress !== transfer.senderAddress
  )
    return null;
  return {
    kind: 'funding',
    customerId: sender.customerId,
    priorTxHash,
    transfer,
    link,
    updatedAt: now.toISOString(),
  };
}

export async function settleClaim(
  store: HarnessStore,
  receipt: ClaimReceipt,
  now: Date,
  beforeRelease?: (link: ClaimablePaymentLinkRecord) => Promise<void>
) {
  if (!receipt.network.startsWith('stellar-')) return;
  let link = await store.getClaimablePaymentLinkByTransaction(
    receipt.priorTxHash ?? receipt.txHash
  );
  if (receipt.priorTxHash && (receipt.status !== 'confirmed' || !link)) return;
  if (!link && receipt.innerHash && receipt.status === 'confirmed') {
    const held = await store.getClaimablePaymentLinkByTransaction(receipt.innerHash);
    if (
      held?.kind !== 'claimable_link' ||
      held.claimTxHash !== receipt.innerHash ||
      (held.status !== 'redeeming' && held.status !== 'returning')
    )
      return;
    const owner = await store.getCustomerWallet(held.senderCustomerId);
    if (
      owner?.stellarNetwork !== receipt.network ||
      owner.workspaceId !== held.workspaceId ||
      (await store.isWalletCashflowRemoved(receipt))
    )
      return;
    link =
      (await store.updateClaimablePaymentLinkStatus(held.id, {
        expectedStatus: held.status,
        expectedClaimTxHash: held.claimTxHash,
        claimTxHash: receipt.txHash,
        updatedAt: now.toISOString(),
      })) ?? (await store.getClaimablePaymentLinkByTransaction(receipt.txHash));
  }
  if (!link || link.kind !== 'claimable_link') return;
  const sender = await store.getCustomerWallet(link.senderCustomerId);
  if (
    !sender ||
    sender.workspaceId !== link.workspaceId ||
    sender.stellarNetwork !== receipt.network ||
    !link.onchainEscrowId
  )
    return;
  const matchesFunding =
    link.txHash?.toLowerCase() === (receipt.priorTxHash ?? receipt.txHash).toLowerCase();
  const transfer = receipt.transfer;
  const amountMinor = centsToAmountMinor(link.amountCents, 7);
  if (transfer && (transfer.asset !== link.assetCode || transfer.amountMinor !== amountMinor))
    return;
  const nowIso = now.toISOString();
  if (matchesFunding) {
    if (
      receipt.priorTxHash ||
      receipt.status !== 'confirmed' ||
      !transfer ||
      transfer.senderAddress !== sender.stellarAddress ||
      transfer.recipientAddress !== link.onchainEscrowId ||
      !(await recordClaimFunding(store, link, transfer, now))
    )
      return;
    if (link.status === 'funded') return link;
    if (link.status !== 'funding_reversed') return;
    return store.updateClaimablePaymentLinkStatus(link.id, {
      expectedStatus: 'funding_reversed',
      expectedTxHash: link.txHash ?? undefined,
      txHash: receipt.txHash,
      expectedClaimTxHash: link.claimTxHash,
      status: link.claimTxHash ? 'review_required' : 'funded',
      updatedAt: nowIso,
    });
  }
  if (link.claimTxHash?.toLowerCase() !== (receipt.priorTxHash ?? receipt.txHash).toLowerCase())
    return;
  if (receipt.priorTxHash && !['reversed', 'return_reversed'].includes(link.status)) return;
  const returning = ['returning', 'returned', 'return_reversed'].includes(link.status);
  if (!returning && !['redeeming', 'reversed', 'claimed'].includes(link.status)) return;
  const claimant = returning
    ? sender
    : link.claimedByCustomerId && (await store.getCustomerWallet(link.claimedByCustomerId));
  if (!claimant || claimant.stellarNetwork !== receipt.network) return;
  if (receipt.status === 'failed') {
    if (link.status === 'redeeming' || link.status === 'returning') {
      await beforeRelease?.(link);
      await store.updateClaimablePaymentLinkStatus(link.id, {
        expectedStatus: link.status,
        expectedTxHash: link.txHash ?? undefined,
        expectedClaimTxHash: link.claimTxHash,
        status: 'funded',
        claimedByCustomerId: null,
        claimTxHash: null,
        updatedAt: nowIso,
      });
    }
    return;
  }
  if (
    transfer &&
    (transfer.senderAddress !== link.onchainEscrowId ||
      transfer.recipientAddress !== claimant.stellarAddress)
  )
    return;
  if (await store.isWalletCashflowRemoved(receipt)) return;
  const common = {
    store,
    network: receipt.network,
    txHash: receipt.txHash,
    logIndex: receipt.logIndex,
    blockOrLedger: receipt.blockOrLedger,
    blockHash: receipt.blockHash,
    asset: link.assetCode,
    currency: link.currency,
    amountMinor,
    amountDisplayCents: link.amountCents,
    provenance: 'claimable_link',
    referenceId: link.id,
    occurredAtMs: transfer?.occurredAtMs ?? now.getTime(),
    nowIso,
  } as const;
  if (returning) {
    await recordProtocolCashflowEvent({
      ...common,
      customerId: sender.customerId,
      workspaceId: sender.workspaceId,
      direction: 'inflow',
      kind: 'swap_neutral',
      category: 'peer_transfer',
      counterpartyAddress: link.onchainEscrowId,
      counterpartyLabel: null,
    });
  } else {
    await recordProtocolCashflowEvent({
      ...common,
      customerId: sender.customerId,
      workspaceId: sender.workspaceId,
      direction: 'outflow',
      kind: 'spending_outflow',
      category: 'peer_transfer',
      counterpartyAddress: claimant.stellarAddress,
      counterpartyLabel: claimant.displayName,
    });
    await recordProtocolCashflowEvent({
      ...common,
      customerId: claimant.customerId,
      workspaceId: claimant.workspaceId,
      direction: 'inflow',
      kind: 'income_inflow',
      category: 'peer_transfer',
      counterpartyAddress: link.onchainEscrowId,
      counterpartyLabel: sender.displayName,
    });
  }
  const status = returning ? 'returned' : 'claimed';
  if (link.status === status || (await store.isWalletCashflowRemoved(receipt))) return;
  const updated = await store.updateClaimablePaymentLinkStatus(link.id, {
    expectedStatus: link.status,
    expectedClaimTxHash: link.claimTxHash,
    claimTxHash: receipt.txHash,
    status,
    updatedAt: nowIso,
  });
  if (updated) {
    await store.recordAuditEvent({
      workspaceId: link.workspaceId,
      actorUserId: claimant.customerId,
      category: 'claimable_link',
      action: 'claimable_link.' + status,
      idempotencyKey: link.id,
      targetType: 'claimable_payment_link',
      targetId: link.id,
      metadata: {
        amountCents: link.amountCents,
        currency: link.currency,
        claimTxHash: receipt.txHash,
      },
    });
  }
}

export async function reverseClaim(store: HarnessStore, removal: WalletTransferRemoval, now: Date) {
  if (!removal.network.startsWith('stellar-')) return;
  const link = await store.getClaimablePaymentLinkByTransaction(removal.txHash);
  if (!link || link.kind !== 'claimable_link') return;
  const sender = await store.getCustomerWallet(link.senderCustomerId);
  if (sender?.stellarNetwork !== removal.network) return;
  const isFunding = link.txHash?.toLowerCase() === removal.txHash.toLowerCase();
  const active = await store.listWalletCashflowByTransaction({
    network: removal.network,
    txHash: removal.txHash,
  });
  if (active.some((row) => row.referenceId === link.id)) return;
  const returning = link.status === 'returning' || link.status === 'returned';
  if (!isFunding && !returning && !['redeeming', 'claimed'].includes(link.status)) return;
  await store.updateClaimablePaymentLinkStatus(link.id, {
    expectedStatus: link.status,
    expectedTxHash: link.txHash ?? undefined,
    expectedClaimTxHash: link.claimTxHash,
    status: isFunding ? 'funding_reversed' : returning ? 'return_reversed' : 'reversed',
    updatedAt: now.toISOString(),
  });
}

interface PayoutContext {
  store: HarnessStore;
  env: StellarClaimEscrowEnv & PaymentCheckBindings & { readonly STELLAR_NETWORK?: string };
  now: () => Date;
  fetchImpl?: typeof fetch;
}

const unavailable = () => Response.json({ ok: false, code: 'CLAIM_UNAVAILABLE' }, { status: 409 });

export async function returnExpiredClaim(
  input: PayoutContext & { linkId: string }
): Promise<Response> {
  const link = await input.store.getClaimablePaymentLink(input.linkId);
  if (!link) return unavailable();
  return payEscrow(input, link, null);
}

export async function redeemClaim(
  input: PayoutContext & {
    claimant: CustomerWalletRecord;
    link: ClaimablePaymentLinkRecord;
  }
): Promise<Response> {
  const { claimant, link } = input;
  const recipient = addressedPhone(link.recipientHint);
  if (
    !claimant.whatsappUserId ||
    (recipient && recipient !== addressedPhone(claimant.whatsappUserId)) ||
    claimant.customerId === link.senderCustomerId
  ) {
    return Response.json({ ok: false, code: 'WRONG_RECIPIENT' }, { status: 403 });
  }
  return payEscrow(input, link, claimant);
}

async function payEscrow(
  input: PayoutContext,
  link: ClaimablePaymentLinkRecord,
  recipient: CustomerWalletRecord | null
) {
  const { store, env, now } = input;
  const returning = recipient === null;
  const expires = Date.parse(link.expiresAt);
  const inWindow = () => Number.isFinite(expires) && now().getTime() >= expires === returning;
  if (link.kind !== 'claimable_link' || link.status !== 'funded' || !inWindow() || link.claimTxHash)
    return unavailable();
  const escrowAddress = resolveStellarClaimEscrowAddress(env);
  if (!escrowAddress || link.onchainEscrowId !== escrowAddress || !link.txHash)
    return Response.json({ ok: false, code: 'CLAIM_ESCROW_UNAVAILABLE' }, { status: 503 });
  const sender = await store.getCustomerWallet(link.senderCustomerId);
  const claimant = recipient ?? sender;
  const network = sender?.stellarNetwork;
  const asset = paymentAsset(link);
  if (
    !sender ||
    !asset ||
    sender.workspaceId !== link.workspaceId ||
    (network !== 'stellar-mainnet' && network !== 'stellar-testnet') ||
    !activeNetwork(env, network) ||
    !claimant ||
    claimant.stellarNetwork !== network ||
    !claimant.stellarDeployed
  ) {
    return Response.json({ ok: false, code: 'WALLET_UNAVAILABLE' }, { status: 409 });
  }
  const funding = { network, txHash: link.txHash } as const;
  if (
    (await store.isWalletCashflowRemoved(funding)) &&
    !(
      await store.listWalletCashflowByTransaction({ ...funding, customerId: sender.customerId })
    ).some(
      (row) =>
        row.referenceId === link.id &&
        row.provenance === 'claimable_link' &&
        row.direction === 'outflow' &&
        row.workspaceId === link.workspaceId &&
        row.counterpartyAddress === link.onchainEscrowId &&
        row.asset === asset &&
        row.amountMinor === centsToAmountMinor(link.amountCents, 7)
    )
  )
    return unavailable();
  const amountMinor = centsToAmountMinor(link.amountCents, 7);
  let conflict = false;
  let reserved = false;
  try {
    const result = await submitStellarClaimPayout(
      env,
      {
        claimId: link.id,
        recipientAddress: claimant.stellarAddress,
        funding: {
          status: 'confirmed',
          txHash: link.txHash,
          senderAddress: sender.stellarAddress,
          network,
          asset,
          amountMinor,
          escrowAddress,
        },
        async beforeBroadcast(claimTxHash) {
          await watchPayment(env, { kind: 'claim', id: link.id });
          const updatedAt = now().toISOString();
          const held =
            inWindow() &&
            (await store.updateClaimablePaymentLinkStatus(link.id, {
              status: returning ? 'returning' : 'redeeming',
              expectedClaimTxHash: null,
              expectedStatus: 'funded',
              expectedTxHash: link.txHash ?? undefined,
              claimedByCustomerId: returning ? null : claimant.customerId,
              claimTxHash,
              updatedAt,
            }));
          if (!held) {
            conflict = true;
            throw new Error('CLAIM_UNAVAILABLE');
          }
          reserved = true;
        },
      },
      { fetchImpl: input.fetchImpl }
    );
    if (result.status !== 'submitted')
      await settleClaim(
        store,
        { network, txHash: result.txHash, status: result.status, blockOrLedger: result.ledger },
        now()
      );
    if (result.status === 'failed')
      return Response.json({ ok: false, code: 'PAYOUT_FAILED' }, { status: 422 });
  } catch {
    if (conflict) return Response.json({ ok: false, code: 'CLAIM_UNAVAILABLE' }, { status: 409 });
    if (!reserved) return Response.json({ ok: false, code: 'PAYOUT_UNAVAILABLE' }, { status: 503 });
  }
  const current = await store.getClaimablePaymentLink(link.id);
  const terminal = returning ? 'returned' : 'claimed';
  const settled = current?.status === terminal;
  const status = settled ? terminal : 'submitted';
  return Response.json(
    {
      ok: true,
      status,
      claim: { id: link.id, status, amountCents: link.amountCents, currency: link.currency },
    },
    { status: settled ? 200 : 202 }
  );
}
