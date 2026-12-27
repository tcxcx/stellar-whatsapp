import type { HarnessStore } from '@stellar-whatsapp/db';
import type { CanonicalTransferIntent } from '@stellar-whatsapp/wallet-core';
import { processAnchorNotification } from '../ramp/settlement';

export async function stageWithdrawalInstruction(
  store: HarnessStore,
  intent: CanonicalTransferIntent,
  now: Date
) {
  const wallet = await store.getCustomerWallet(intent.customerId);
  if (!wallet || intent.network !== 'stellar-testnet') throw new Error('Missing testnet wallet');
  await store.upsertCustomerWallet({ ...wallet, stellarDeployed: true });
  const binding = { network: intent.network, anchorDomain: 'testanchor.stellar.org' } as const;
  const externalTxId = 'ext_' + intent.intentId;
  await store.saveAnchorSession({
    ...binding,
    id: intent.beneficiaryId,
    kind: 'withdraw',
    walletAddress: intent.walletAddress,
    customerId: wallet.customerId,
    workspaceId: wallet.workspaceId,
    externalTxId,
    interactiveUrl: 'https://testanchor.stellar.org/sep24/interactive?tx=1',
    amountCents: intent.displayAmountCents,
    assetCode: intent.asset,
    expiresAt: intent.expiresAt,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  });
  await processAnchorNotification(
    store,
    binding,
    JSON.stringify({
      id: externalTxId,
      kind: 'withdrawal',
      status: 'pending_user_transfer_start',
      from: intent.walletAddress,
      withdraw_anchor_account: intent.recipientAddress,
      amount_in_asset: intent.asset,
      amount_in: (intent.displayAmountCents / 100).toFixed(2),
    }),
    now
  );
}
