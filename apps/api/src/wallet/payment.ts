import { StrKey } from '@stellar/stellar-sdk';
import {
  hashSecretToken,
  type HarnessStore,
  type CustomerWalletRecord,
  type PendingApprovalRecord,
} from '@stellar-whatsapp/db';
import { partsOf, preparedSplit } from '@stellar-whatsapp/intelligence';
import { addressedPhone } from '../approval/claims';

function value(input: unknown) {
  return typeof input === 'string' && input.trim() ? input.trim() : undefined;
}

function requireAddress(address: string, wallet: CustomerWalletRecord) {
  if (address === wallet.stellarAddress) throw new Error('SELF_PAYMENT');
  if (
    !StrKey.isValidEd25519PublicKey(address) &&
    !StrKey.isValidContract(address) &&
    !StrKey.isValidMed25519PublicKey(address)
  )
    throw new Error('INVALID_ADDRESS');
  return address;
}

export async function findWalletByPhone(store: HarnessStore, phone: string) {
  const canonical = addressedPhone(phone);
  if (!canonical) return null;
  const peer =
    (await store.getCustomerWalletByWhatsApp(canonical)) ??
    (await store.getCustomerWalletByWhatsApp('+' + canonical));
  return peer?.stellarDeployed ? peer : null;
}

export async function getPayableRequest(
  store: HarnessStore,
  wallet: CustomerWalletRecord,
  id: string,
  now: Date
) {
  const link = await store.getClaimablePaymentLink(id);
  const hint = addressedPhone(link?.recipientHint);
  if (
    !link ||
    link.kind !== 'payment_request' ||
    link.status !== 'open' ||
    link.expiresAt <= now.toISOString() ||
    link.senderCustomerId === wallet.customerId ||
    (hint && hint !== addressedPhone(wallet.whatsappUserId))
  )
    return null;
  const requester = await store.getCustomerWallet(link.senderCustomerId);
  if (
    !requester?.stellarDeployed ||
    requester.stellarNetwork !== wallet.stellarNetwork ||
    link.workspaceId !== requester.workspaceId
  )
    return null;
  return { link, requester };
}

export async function resolveWalletPayment(input: {
  store: HarnessStore;
  wallet: CustomerWalletRecord;
  approval: PendingApprovalRecord;
  now: Date;
  claimEscrowAddress?: string;
}) {
  const { store, wallet, approval, now, claimEscrowAddress } = input;
  const { actionType, payload, amountCents, currency } = approval;
  if (approval.workspaceId !== wallet.workspaceId || approval.createdByUserId !== wallet.customerId)
    throw new Error('WALLET_MISMATCH');
  if (currency !== 'USD' && currency !== 'EUR') throw new Error('UNSUPPORTED_CURRENCY');
  if (
    !Number.isSafeInteger(amountCents) ||
    amountCents <= 0 ||
    (payload['amountCents'] !== undefined && payload['amountCents'] !== amountCents)
  )
    throw new Error('INVALID_AMOUNT');
  if (payload['currency'] !== undefined && payload['currency'] !== currency)
    throw new Error('UNSUPPORTED_CURRENCY');
  const asset: 'USDC' | 'EURC' = currency === 'USD' ? 'USDC' : 'EURC';
  const base = {
    amountMinor: (BigInt(amountCents) * 100_000n).toString(),
    asset,
    displayCurrency: currency,
  } as const;
  const sender = addressedPhone(wallet.whatsappUserId);
  const transfer = (
    recipientAddress: string,
    beneficiaryId: string,
    label: string,
    actionMetadata: Record<string, unknown> = {}
  ) =>
    ({
      ...base,
      sessionKind: 'transfer',
      actionKind: 'p2p_fiat_transfer',
      recipientAddress: requireAddress(recipientAddress, wallet),
      beneficiaryId,
      label,
      actionMetadata,
    }) as const;
  if (actionType === 'wallet.merchant_refund' || actionType === 'wallet.pay_charge') {
    const id = value(payload['chargeId']);
    const charge = id ? await store.getMerchantCharge(id) : null;
    const merchant = charge ? await store.getCustomerWallet(charge.merchantCustomerId) : null;
    if (
      !charge ||
      charge.currency !== currency ||
      !merchant?.stellarDeployed ||
      merchant.stellarAddress !== charge.metadata['destination'] ||
      merchant.workspaceId !== charge.workspaceId ||
      wallet.stellarNetwork !== charge.metadata['network'] ||
      merchant.stellarNetwork !== wallet.stellarNetwork
    )
      throw new Error('CHARGE_UNAVAILABLE');
    if (actionType === 'wallet.merchant_refund') {
      if (
        charge.merchantCustomerId !== wallet.customerId ||
        charge.status !== 'refund_pending' ||
        charge.refundApprovalId !== approval.id ||
        charge.paidAmountCents !== amountCents ||
        !charge.payerAddress
      )
        throw new Error('CHARGE_NOT_REFUNDABLE');
      return transfer(charge.payerAddress, charge.id, charge.concept, {
        merchantRefundChargeId: charge.id,
      });
    }
    if (
      charge.status !== 'open' ||
      (charge.fixedAmount && charge.amountCents !== amountCents) ||
      (charge.paymentCodeExpiresAt && charge.paymentCodeExpiresAt <= now.toISOString())
    )
      throw new Error('CHARGE_UNAVAILABLE');
    return transfer(merchant.stellarAddress, charge.id, merchant.displayName || charge.concept, {
      merchantChargeId: charge.id,
      concept: charge.concept,
    });
  }
  if (actionType === 'wallet.pay_request') {
    const id = value(payload['requestId']);
    const request = id ? await getPayableRequest(store, wallet, id, now) : null;
    if (
      !request ||
      request.link.amountCents !== amountCents ||
      request.link.currency !== currency ||
      request.link.assetCode !== asset
    )
      throw new Error('REQUEST_UNAVAILABLE');
    return {
      ...transfer(
        request.requester.stellarAddress,
        request.link.id,
        request.requester.displayName ||
          request.requester.whatsappUserId ||
          request.requester.stellarAddress.slice(-6)
      ),
      sessionKind: 'payment_request',
      actionMetadata: {
        requestId: request.link.id,
        mode: 'pay',
        ...(request.link.note ? { note: request.link.note } : {}),
      },
    } as const;
  }
  if (actionType === 'wallet.split_bill') {
    const split = preparedSplit.parse(payload['split']);
    if (partsOf(split).askedCents !== amountCents || split.bill.currency !== currency)
      throw new Error('INVALID_AMOUNT');
    return {
      ...base,
      sessionKind: 'payment_request',
      actionKind: 'claimable_payment_link',
      recipientAddress: wallet.stellarAddress,
      beneficiaryId: await hashSecretToken(
        JSON.stringify([approval.id, split]),
        'pasillo:split-beneficiary:v1'
      ),
      label: split.guests
        .map(({ name }) => name)
        .join(', ')
        .slice(0, 120),
      actionMetadata: { mode: 'create', split },
    } as const;
  }
  const note = value(payload['note'])?.slice(0, 140);
  const nearbyCustomerId = value(payload['nearbyCustomerId']);
  if (nearbyCustomerId) {
    const peer = await store.getCustomerWallet(nearbyCustomerId);
    if (!peer?.stellarDeployed) throw new Error('RECIPIENT_REQUIRED');
    if (peer.stellarNetwork !== wallet.stellarNetwork) throw new Error('WALLET_NETWORK_MISMATCH');
    const phoneEnding = '•• ' + addressedPhone(peer.whatsappUserId)?.slice(-2);
    return transfer(peer.stellarAddress, peer.customerId, peer.displayName || phoneEnding, {
      note,
      nearbyCustomerId,
      phoneEnding,
    });
  }
  const explicitPhone = value(payload['recipientPhone']) ?? value(payload['payerWaId']);
  const phone = addressedPhone(
    explicitPhone ?? value(payload['recipientHint']) ?? value(payload['counterparty'])
  );
  if (explicitPhone && !phone) throw new Error('INVALID_PHONE');
  if (phone && phone === sender) throw new Error('SELF_PAYMENT');
  const address = value(payload['recipientAddress']) ?? value(payload['destinationAddress']);
  const linked =
    actionType === 'wallet.claimable_payment_link' || actionType === 'wallet.payment_request';
  if (
    address &&
    (phone ||
      linked ||
      (value(payload['destinationAddress']) && address !== value(payload['destinationAddress'])))
  )
    throw new Error('RECIPIENT_AMBIGUOUS');
  if (address) {
    return transfer(address, address, address.slice(0, 7) + '…' + address.slice(-6), { note });
  }
  if (actionType === 'wallet.passkey_remittance' || payload['kind'] === 'remittance_send_usd')
    throw new Error('PAYOUT_INSTRUCTIONS_REQUIRED');
  if (!phone && !linked) throw new Error('RECIPIENT_REQUIRED');
  if (phone && !linked) {
    const peer = await findWalletByPhone(store, phone);
    if (peer) {
      if (peer.stellarNetwork !== wallet.stellarNetwork) throw new Error('WALLET_NETWORK_MISMATCH');
      return transfer(peer.stellarAddress, peer.customerId, peer.displayName || '+' + phone, {
        note,
        recipientPhone: phone,
        recipientCustomerId: peer.customerId,
      });
    }
  }
  const request = actionType === 'wallet.payment_request';
  if (!request && !claimEscrowAddress) throw new Error('CLAIM_ESCROW_NOT_CONFIGURED');
  const beneficiaryId = await hashSecretToken(
    JSON.stringify([approval.id, phone, note, request]),
    'pasillo:link-beneficiary:v1'
  );
  return {
    ...base,
    sessionKind: request ? 'payment_request' : 'claimable_link',
    actionKind: 'claimable_payment_link',
    recipientAddress: request ? wallet.stellarAddress : requireAddress(claimEscrowAddress!, wallet),
    beneficiaryId,
    label: phone ? '+' + phone : undefined,
    actionMetadata: {
      ...(phone ? { recipientHint: phone } : {}),
      mode: request ? 'create' : 'fund',
      ...(note ? { note } : {}),
    },
  } as const;
}
