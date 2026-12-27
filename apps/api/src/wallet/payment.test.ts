import { test, expect } from 'bun:test';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { createMemoryHarnessStore } from '@stellar-whatsapp/db';
import { resolveWalletPayment } from './payment';

async function setup() {
  const store = createMemoryHarnessStore();
  const address = () => StrKey.encodeContract(crypto.getRandomValues(new Uint8Array(32)));
  const add = (id: string, phone: string) =>
    store.upsertCustomerWallet({
      customerId: id,
      workspaceId: 'ws_' + id,
      whatsappUserId: phone,
      displayName: id,
      stellarNetwork: 'stellar-testnet',
      stellarAddress: address(),
      stellarDeployed: true,
      arcNetwork: 'arc-testnet',
      arcAddress: '',
      arcDeployed: false,
      passkeyCredentialId: 'cred_' + id,
      passkeyPublicKeySpki: '',
      passkeyRpId: 'wallet.example',
      passkeyCounter: 0,
      holdings: [],
    });
  const wallet = await add('sender', '15550100001');
  const now = new Date();
  const resolve = async (
    payload: Record<string, unknown>,
    actionType = 'whatsapp.execute_transfer',
    claimEscrowAddress?: string
  ) => {
    const approval = await store.stageApproval({
      workspaceId: wallet.workspaceId,
      createdByUserId: wallet.customerId,
      summary: 'Pay someone',
      amountCents: 199,
      currency: 'EUR',
      sourceChannel: 'whatsapp',
      actionType,
      payload,
      now,
    });
    return resolveWalletPayment({ store, wallet, approval, now, claimEscrowAddress });
  };
  return { add, wallet, resolve, store };
}

test('a name or conflicting destinations never turns into a payment to a default account', async () => {
  const { resolve, wallet } = await setup();
  const recipientAddress = Keypair.random().publicKey();
  await expect(resolve({ recipientName: 'Alex' })).rejects.toThrow('RECIPIENT_REQUIRED');
  await expect(resolve({ recipientAddress, recipientPhone: '+15550100002' })).rejects.toThrow(
    'RECIPIENT_AMBIGUOUS'
  );
  await expect(resolve({ recipientAddress: wallet.stellarAddress })).rejects.toThrow(
    'SELF_PAYMENT'
  );
  await expect(resolve({ recipientAddress: 'G' + 'A'.repeat(55) })).rejects.toThrow(
    'INVALID_ADDRESS'
  );
  expect(await resolve({ recipientAddress })).toMatchObject({
    sessionKind: 'transfer',
    recipientAddress,
    asset: 'EURC',
    amountMinor: '19900000',
    actionKind: 'p2p_fiat_transfer',
  });
});
test('a phone maps to its wallet or a funded, phone-bound claim', async () => {
  const { add, resolve } = await setup();
  const payload = { recipientPhone: '+15550100002' };
  const escrow = Keypair.random().publicKey();
  await expect(resolve(payload)).rejects.toThrow('CLAIM_ESCROW_NOT_CONFIGURED');
  expect(await resolve(payload, undefined, escrow)).toMatchObject({
    recipientAddress: escrow,
    sessionKind: 'claimable_link',
    actionMetadata: { recipientHint: '15550100002' },
  });
  const peer = await add('recipient', '15550100002');
  expect(await resolve(payload)).toMatchObject({
    recipientAddress: peer.stellarAddress,
    beneficiaryId: peer.customerId,
    sessionKind: 'transfer',
  });
});
test('a request creates no debit and only the intended recipient can pay the original amount', async () => {
  const { add, resolve, store, wallet } = await setup();
  expect(await resolve({ payerWaId: '+15550100002' }, 'wallet.payment_request')).toMatchObject({
    sessionKind: 'payment_request',
    recipientAddress: wallet.stellarAddress,
    actionMetadata: { mode: 'create', recipientHint: '15550100002' },
  });
  const peer = await add('recipient', '15550100002');
  const request = await store.saveClaimablePaymentLink({
    senderCustomerId: peer.customerId,
    workspaceId: peer.workspaceId,
    amountCents: 199,
    currency: 'EUR',
    assetCode: 'EURC',
    kind: 'payment_request',
    claimCodeHash: '',
    recipientHint: '15550100001',
    expiresAt: new Date(Date.now() + 60000).toISOString(),
    status: 'open',
  });
  const pay = () => resolve({ requestId: request.id }, 'wallet.pay_request');
  expect(await pay()).toMatchObject({
    sessionKind: 'payment_request',
    recipientAddress: peer.stellarAddress,
    actionMetadata: { mode: 'pay', requestId: request.id },
  });
  await store.updateClaimablePaymentLinkStatus(request.id, { status: 'cancelled' });
  await expect(pay()).rejects.toThrow('REQUEST_UNAVAILABLE');
});
