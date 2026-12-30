import {
  type CustomerWalletRecord,
  type HarnessStore,
  type PendingApprovalRecord,
  type SessionDelegationRecord,
  type WalletApprovalSessionKind,
} from '@stellar-whatsapp/db';
import { permissionHash, permissionTerms, scopeInput } from '@stellar-whatsapp/intelligence';
import type { CanonicalTransferIntent } from '@stellar-whatsapp/wallet-core';
import { STELLAR_EXCHANGE_ROUTERS } from '@stellar-whatsapp/wallet-stellar';
import { walletOnNetwork } from '../chain-config';
import { resolveWalletPayment } from '../wallet/payment';

function ownerMatches(wallet: CustomerWalletRecord, row: SessionDelegationRecord, now: string) {
  return (
    wallet.customerId === row.customerId &&
    wallet.workspaceId === row.workspaceId &&
    wallet.passkeyCredentialId &&
    wallet.passkeyPublicKeySpki &&
    wallet.passkeyPublicKeySpki === row.delegatePublicKey &&
    row.expiresAt > now
  );
}

function sameTerms(row: SessionDelegationRecord, value: Record<string, unknown> | undefined) {
  const terms = permissionTerms(row);
  return (
    !!value &&
    Object.keys(value).length === Object.keys(terms).length &&
    Object.entries(terms).every(
      ([key, field]) => JSON.stringify(field) === JSON.stringify(value[key])
    )
  );
}

export async function verifyPermission(
  store: HarnessStore,
  wallet: CustomerWalletRecord | null,
  approval: PendingApprovalRecord | null,
  intent: CanonicalTransferIntent,
  metadata: Record<string, unknown> | undefined,
  nowIso: string
) {
  if (
    !wallet ||
    !approval ||
    approval.actionType !== 'wallet.session_delegation' ||
    approval.workspaceId !== wallet.workspaceId ||
    approval.createdByUserId !== wallet.customerId ||
    approval.currency !== 'USD' ||
    approval.amountCents !== intent.displayAmountCents ||
    intent.customerId !== wallet.customerId ||
    intent.lane !== 'customer_self_custody' ||
    intent.actionKind !== 'delegate_session_key' ||
    intent.network !== wallet.stellarNetwork ||
    intent.family !== 'stellar' ||
    intent.walletAddress !== wallet.stellarAddress ||
    intent.recipientAddress !== wallet.stellarAddress ||
    intent.asset !== 'USDC' ||
    intent.assetDecimals !== 7 ||
    intent.displayCurrency !== 'USD' ||
    intent.feeMinor !== '0' ||
    intent.displayFeeCents !== 0 ||
    intent.recipientMemo !== undefined ||
    intent.amountMinor !== (BigInt(intent.displayAmountCents) * 100000n).toString()
  )
    return null;
  const row = await store.getSessionDelegation(intent.beneficiaryId, nowIso);
  if (
    !row ||
    !ownerMatches(wallet, row, nowIso) ||
    row.maxDailyCents !== intent.displayAmountCents ||
    !sameTerms(row, metadata) ||
    !sameTerms(row, approval.payload) ||
    (await permissionHash(wallet, row)) !== intent.nonce
  )
    return null;
  const hours = (Date.parse(row.expiresAt) - Date.parse(row.createdAt)) / 3600000;
  if (
    !scopeInput.safeParse({
      delegateLabel: row.delegateLabel,
      maxPerTxCents: row.maxPerTxCents,
      maxDailyCents: row.maxDailyCents,
      expiresInHours: hours,
      allowedActions: [row.scopeKind],
      allowedRecipients: row.allowedCorridors,
      recurrence: row.recurrence,
    }).success
  )
    return null;
  return row;
}

export async function resolvePreparation(input: {
  store: HarnessStore;
  wallet: CustomerWalletRecord | null;
  approval: PendingApprovalRecord;
  intent: CanonicalTransferIntent;
  sessionKind: WalletApprovalSessionKind;
  now: Date;
  claimEscrowAddress?: string;
  metadata?: Record<string, unknown>;
}) {
  const { wallet, approval, intent, sessionKind, store, now, claimEscrowAddress, metadata } = input;
  const id = approval.payload['preparationId'];
  if (
    !wallet ||
    !id ||
    typeof id !== 'string' ||
    approval.workspaceId !== wallet.workspaceId ||
    approval.createdByUserId !== wallet.customerId ||
    approval.status !== 'pending' ||
    approval.expiresAt <= now.toISOString() ||
    approval.amountCents !== intent.displayAmountCents ||
    approval.currency !== 'USD' ||
    intent.displayCurrency !== 'USD' ||
    intent.asset !== 'USDC' ||
    intent.family !== 'stellar' ||
    intent.network !== wallet.stellarNetwork ||
    intent.walletAddress !== wallet.stellarAddress ||
    intent.customerId !== wallet.customerId ||
    intent.amountMinor !== (BigInt(approval.amountCents) * 100000n).toString()
  )
    return null;
  const row = await store.getSessionDelegation(id, now.toISOString());
  if (
    !row ||
    row.status !== 'active' ||
    !ownerMatches(wallet, row, now.toISOString()) ||
    !row.termsHash ||
    row.termsHash !== (await permissionHash(wallet, row)) ||
    row.maxPerTxCents < approval.amountCents
  )
    return null;
  if (row.scopeKind === 'fx_convert') {
    if (
      approval.actionType !== 'multicurrency_fx_convert' ||
      sessionKind !== 'cctp_convert' ||
      row.allowedCorridors.length ||
      intent.actionKind !== 'currency_exchange' ||
      !walletOnNetwork(wallet) ||
      intent.recipientAddress !== STELLAR_EXCHANGE_ROUTERS[wallet.stellarNetwork]
    )
      return null;
  } else if (row.scopeKind === 'remittance') {
    if (
      !['whatsapp.execute_transfer', 'wallet.claimable_payment_link'].includes(approval.actionType)
    )
      return null;
    const payment = await resolveWalletPayment({
      store,
      wallet,
      approval,
      now,
      claimEscrowAddress,
    }).catch(() => null);
    if (
      !payment ||
      payment.sessionKind !== sessionKind ||
      payment.actionKind !== intent.actionKind ||
      payment.beneficiaryId !== intent.beneficiaryId ||
      payment.recipientAddress !== intent.recipientAddress
    )
      return null;
    const hint = payment.sessionKind === 'claimable_link' ? 'recipientHint' : 'recipientPhone';
    const phone: unknown = (payment.actionMetadata as Record<string, unknown>)[hint];
    if (phone !== metadata?.[hint]) return null;
    if (row.allowedCorridors.length) {
      const recipient =
        typeof phone === 'string'
          ? '+' + phone.replace(/^\+/, '')
          : payment.sessionKind === 'transfer'
            ? payment.recipientAddress
            : null;
      if (!recipient || !row.allowedCorridors.includes(recipient)) return null;
    }
  } else return null;
  return {
    id: row.id,
    label: row.delegateLabel,
    termsHash: row.termsHash,
    amountCents: approval.amountCents,
  };
}

export function publicPermission(row: SessionDelegationRecord) {
  return { ...permissionTerms(row), id: row.id, status: row.status };
}
