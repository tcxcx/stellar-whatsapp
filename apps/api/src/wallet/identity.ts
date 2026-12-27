import {
  hashSecretToken,
  type HarnessStore,
  type CustomerWalletRecord,
} from '@stellar-whatsapp/db';
import { addressedPhone } from '../approval/claims';

export async function walletIdentity(phone: string) {
  const canonical = addressedPhone(phone);
  if (!canonical) throw new Error('INVALID_PHONE');
  const digest = await hashSecretToken(canonical, 'pasillo:whatsapp-owner:v1');
  return { customerId: 'wa_' + digest.slice(0, 32), workspaceId: 'ws_' + digest.slice(32) };
}

export async function connectWalletOwner(store: HarnessStore, wallet: CustomerWalletRecord) {
  if (!wallet.whatsappUserId || !wallet.stellarDeployed) return;
  const { customerId, workspaceId } = await walletIdentity(wallet.whatsappUserId);
  if (wallet.customerId !== customerId || wallet.workspaceId !== workspaceId) return;
  await store.ensurePersonalWorkspace({
    workspaceId,
    customerId,
    displayName: wallet.displayName ?? 'Pasillo',
    whatsappUserId: wallet.whatsappUserId,
  });
}
