import type { HarnessStore } from '@stellar-whatsapp/db';

export async function enableReceipts(store: HarnessStore, customerId: string, now = new Date()) {
  const wallet = await store.getCustomerWallet(customerId);
  if (!wallet?.whatsappUserId) throw new Error('Missing WhatsApp wallet for receipt test');
  if (!wallet.stellarDeployed) throw new Error('Enable the Stellar wallet in the fixture first');
  const identity = await store.linkChannelIdentity({
    channel: 'whatsapp',
    workspaceId: wallet.workspaceId,
    userId: wallet.customerId,
    externalUserId: wallet.whatsappUserId,
    setActive: true,
  });
  const updated = await store.updateWhatsAppNotices({
    id: identity.id,
    workspaceId: wallet.workspaceId,
    userId: wallet.customerId,
    action: 'enable',
    source: 'whatsapp',
    at: new Date(now.getTime() - 60_000).toISOString(),
  });
  if (!updated?.receiptOptIn) throw new Error('Could not opt in to receipts');
}

export async function enableCashier(
  store: HarnessStore,
  workspaceId: string,
  whatsappUserId: string,
  now = new Date()
) {
  const wallet = await store.upsertCustomerWallet({
    customerId: 'cashier',
    workspaceId,
    whatsappUserId,
    displayName: 'Cashier',
    stellarNetwork: 'stellar-testnet',
    stellarAddress: 'cashier',
    stellarDeployed: true,
    arcNetwork: 'arc-testnet',
    arcAddress: '',
    arcDeployed: false,
    passkeyCredentialId: 'cashier',
    passkeyPublicKeySpki: 'cashier',
    passkeyRpId: 'merchant.example',
    passkeyCounter: 0,
    holdings: [],
  });
  await enableReceipts(store, wallet.customerId, now);
}
