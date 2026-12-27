import type { HarnessStore, RemittanceSettlementRecord } from '@stellar-whatsapp/db';
import { recordProtocolCashflowEvent, type WalletTransferRemoval } from '../cashflow';
import type { ParsedApprovalSession } from './pages';

export async function recordPaymentCashflow(input: {
  store: HarnessStore;
  session: ParsedApprovalSession;
  settlement: RemittanceSettlementRecord;
  location: WalletTransferRemoval;
  occurredAtMs: number;
  now: Date;
}) {
  const { store, session, settlement, location, now, occurredAtMs } = input;
  const {
    record,
    prepared: { intent },
    actionMetadata,
  } = session;
  if (
    settlement.walletTxHash?.toLowerCase() !== location.txHash.toLowerCase() ||
    settlement.customerId !== record.customerId ||
    settlement.workspaceId !== record.workspaceId ||
    settlement.metadata['intentId'] !== record.intentId
  )
    throw new Error('SETTLEMENT_MISMATCH');
  const request = settlement.metadata['paymentRequestId'];
  const [sender, recipient] = await Promise.all([
    store.getCustomerWallet(record.customerId),
    store.getCustomerWalletByAddress(intent.recipientAddress, location.network),
  ]);
  const self = recipient?.customerId === record.customerId;
  const rate = Number(actionMetadata?.['fxRate']);
  const normalized =
    record.sessionKind === 'transfer' &&
    settlement.sendCurrency !== 'USD' &&
    actionMetadata?.['receiveCurrency'] === 'USD' &&
    Number.isFinite(rate) &&
    rate > 0
      ? {
          amountUsdCents: Math.round(intent.displayAmountCents * rate),
          fxRateMicros: Math.round(rate * 1_000_000),
          fxSource: 'settlement_quote' as const,
        }
      : {};
  const common = {
    store,
    network: location.network,
    txHash: location.txHash,
    logIndex: location.logIndex,
    blockHash: location.blockHash,
    blockOrLedger: location.blockOrLedger,
    asset: intent.asset,
    currency: settlement.sendCurrency,
    amountMinor: intent.amountMinor,
    amountDisplayCents: intent.displayAmountCents,
    ...normalized,
    provenance: 'approval_execution',
    referenceId: typeof request === 'string' ? request : settlement.settlementId,
    occurredAtMs,
    nowIso: now.toISOString(),
  } as const;
  await recordProtocolCashflowEvent({
    ...common,
    customerId: record.customerId,
    workspaceId: record.workspaceId,
    direction: self ? 'self' : 'outflow',
    kind: self ? 'swap_neutral' : 'spending_outflow',
    category: self ? 'fx_swap' : 'peer_transfer',
    counterpartyAddress: self ? null : intent.recipientAddress,
    counterpartyLabel: record.recipientDisplayName,
  });
  if (recipient && !self)
    await recordProtocolCashflowEvent({
      ...common,
      customerId: recipient.customerId,
      workspaceId: recipient.workspaceId,
      direction: 'inflow',
      kind: 'income_inflow',
      category: 'peer_transfer',
      counterpartyAddress: intent.walletAddress,
      counterpartyLabel: sender?.displayName ?? null,
    });
}
