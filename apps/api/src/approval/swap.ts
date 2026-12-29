import type { CustomerWalletRecord, HarnessStore } from '@stellar-whatsapp/db';
import type { PreparedTransaction } from '@stellar-whatsapp/wallet-core';
import {
  ALLOWED_SAC_ASSETS,
  createStellarWalletAdapter,
  type PreparedSorobanStep,
  readStellarTransfer,
  STELLAR_EXCHANGE_ROUTERS,
} from '@stellar-whatsapp/wallet-stellar';
import { z } from 'zod';
import { buildStellarAccountRecord } from '../balances';
import { recordProtocolCashflowEvent, type WalletTransferRemoval } from '../cashflow';
import { minorToDisplayCents } from '../deposits';
import {
  EXCHANGE_ASSETS,
  exchangeCents,
  exchangeCurrency,
  exchangeNonce,
  exchangeStroops,
  type ExchangeTerms,
  wholeCents,
} from '../fx/exchange';
import { minorUnitsToDecimal } from '../fx/stablefx/providers';
import type { SavingsSettings } from '../savings';
import type { ParsedApprovalSession } from './pages';

/** True only when the passkey would sign the exchange in these terms and nothing else. */
export async function matchesSwapApproval(
  wallet: CustomerWalletRecord | null,
  { intent, intentHash }: PreparedTransaction,
  steps: readonly PreparedSorobanStep[],
  terms?: ExchangeTerms
) {
  const [step] = steps;
  if (!terms || !wallet || !step || steps.length !== 1) return false;
  const { network, walletAddress, fromCurrency, poolIndex } = terms;
  const amounts = exchangeStroops(terms);
  if (
    network !== wallet.stellarNetwork ||
    walletAddress !== wallet.stellarAddress ||
    intent.customerId !== wallet.customerId ||
    intent.network !== network ||
    intent.walletAddress !== walletAddress ||
    intent.recipientAddress !== STELLAR_EXCHANGE_ROUTERS[network] ||
    intent.displayCurrency !== fromCurrency ||
    intent.asset !== EXCHANGE_ASSETS[fromCurrency] ||
    intent.amountMinor !== amounts.amountStroops.toString() ||
    intent.displayAmountCents !== exchangeCents(terms).amountCents ||
    step.intentHash !== intentHash ||
    !(Date.parse(intent.expiresAt) <= Date.parse(terms.expiresAt)) ||
    intent.nonce !== (await exchangeNonce(intent.intentId, terms))
  )
    return false;
  const expected = await createStellarWalletAdapter().prepareExchangeStep({
    account: buildStellarAccountRecord(wallet, network),
    fromAsset: EXCHANGE_ASSETS[fromCurrency],
    poolIndex,
    ...amounts,
    nonce: intent.nonce,
    expiresAt: intent.expiresAt,
    expirationLedger: step.expirationLedger,
  });
  const actual: Record<string, unknown> = { ...step };
  return Object.entries({ ...expected, intentHash }).every(
    ([key, value]) => JSON.stringify(value) === JSON.stringify(actual[key])
  );
}

export interface ExchangeReceipt {
  readonly currency: ExchangeTerms['toCurrency'];
  readonly amountMinor: string;
}

/**
 * What the network says the exchange paid the customer. Null while neither a transfer it pushed
 * nor the confirmed transaction shows the money.
 */
export async function exchangeReceipt(
  store: HarnessStore,
  { record, conversionMetadata: terms }: ParsedApprovalSession,
  txHash: string,
  ledger: number | undefined,
  { stellarNetwork, liveRpc, sorobanRpcUrl, fetchImpl }: SavingsSettings
): Promise<ExchangeReceipt | null> {
  if (!terms || terms.network !== stellarNetwork) return null;
  const { network, walletAddress, toCurrency } = terms;
  const asset = EXCHANGE_ASSETS[toCurrency];
  const legs = await store.listWalletCashflowByTransaction({
    network,
    txHash,
    customerId: record.customerId,
    workspaceId: record.workspaceId,
  });
  const paid =
    legs.find((leg) => leg.direction === 'inflow' && leg.asset === asset) ??
    (liveRpc === false
      ? null
      : await readStellarTransfer({
          network,
          token: ALLOWED_SAC_ASSETS[network][asset].contractId,
          to: walletAddress,
          txHash,
          ledger,
          sorobanRpcUrl,
          fetchImpl,
        }));
  if (!paid || BigInt(paid.amountMinor) < exchangeStroops(terms).minimumStroops) return null;
  return { currency: toCurrency, amountMinor: paid.amountMinor };
}

/** Records both sides, so an exchange counts neither as spending nor as income. */
export async function recordExchangeReceipt(
  store: HarnessStore,
  { record, prepared: { intent } }: ParsedApprovalSession,
  received: ExchangeReceipt,
  { network, txHash, blockOrLedger, blockHash }: WalletTransferRemoval,
  now: Date
) {
  const common = {
    store,
    customerId: record.customerId,
    workspaceId: record.workspaceId,
    network,
    txHash,
    blockOrLedger,
    blockHash,
    kind: 'swap_neutral',
    category: 'fx_swap',
    provenance: 'fx_conversion',
    referenceId: record.intentId,
    occurredAtMs: now.getTime(),
    nowIso: now.toISOString(),
  } as const;
  await recordProtocolCashflowEvent({
    ...common,
    direction: 'outflow',
    asset: intent.asset,
    currency: intent.displayCurrency,
    amountMinor: intent.amountMinor,
    amountDisplayCents: intent.displayAmountCents,
    counterpartyAddress: intent.recipientAddress,
  });
  await recordProtocolCashflowEvent({
    ...common,
    direction: 'inflow',
    asset: EXCHANGE_ASSETS[received.currency],
    currency: received.currency,
    amountMinor: received.amountMinor,
    amountDisplayCents: minorToDisplayCents(received.amountMinor, 7),
  });
}

/** The stored result. Activity reads `actualReceivedAmount` by this name. */
export function exchangeResult({ amountMinor, currency }: ExchangeReceipt) {
  return { actualReceivedAmount: minorUnitsToDecimal(amountMinor, 7), currency };
}

const finished = z.object({
  fxConversion: z.object({ actualReceivedAmount: z.string(), currency: exchangeCurrency }),
});

/** What a finished exchange paid, in the whole cents the customer is shown. */
export function receivedInExchange(executionResult: unknown) {
  const result = finished.safeParse(executionResult);
  if (!result.success) return undefined;
  const { actualReceivedAmount, currency } = result.data.fxConversion;
  return { amountCents: wholeCents(actualReceivedAmount), currency };
}
