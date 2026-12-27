import { test, expect } from 'bun:test';
import { createD1HarnessStore, ensureD1Schema } from '@stellar-whatsapp/db';
import { createSqliteBackedD1Shim } from '../../../../packages/db/src/d1-test-shim';
import { walletIdentity, connectWalletOwner } from './identity';

test('a verified phone has one personal workspace under concurrent registration and no embedded phone in IDs', async () => {
  const { d1, close } = createSqliteBackedD1Shim();
  try {
    await ensureD1Schema(d1);
    const store = createD1HarnessStore(d1);
    const phone = '15550100001';
    const identity = await walletIdentity(phone);
    expect(identity).toEqual(await walletIdentity('+1 555 010 0001'));
    expect(identity.customerId).not.toContain(phone);
    const peer = await walletIdentity('15550100002');
    expect(identity.workspaceId).not.toBe(peer.workspaceId);
    const wallet = await store.upsertCustomerWallet({
      ...identity,
      whatsappUserId: phone,
      displayName: 'A',
      stellarNetwork: 'stellar-testnet',
      stellarAddress: 'C1',
      stellarDeployed: true,
      arcNetwork: 'arc-testnet',
      arcAddress: '',
      arcDeployed: false,
      passkeyCredentialId: 'cred',
      passkeyPublicKeySpki: 'spki',
      passkeyRpId: 'wallet.example',
      passkeyCounter: 0,
      holdings: [],
    });
    await Promise.all([connectWalletOwner(store, wallet), connectWalletOwner(store, wallet)]);
    expect(await store.listUserWorkspaces(identity.customerId)).toMatchObject([
      { role: 'owner', workspaceId: identity.workspaceId },
    ]);
    expect(await store.listUserWorkspaces(peer.customerId)).toHaveLength(0);
    expect((await store.getActiveChannelIdentity('whatsapp', phone))?.userId).toBe(
      identity.customerId
    );
    await connectWalletOwner(store, { ...wallet, workspaceId: peer.workspaceId });
    expect(await store.getWorkspace(peer.workspaceId)).toBeNull();
  } finally {
    close();
  }
});
