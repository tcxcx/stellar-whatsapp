import type { CustomerWalletRecord, HarnessStore } from '@stellar-whatsapp/db';
import type { PreparedTransaction } from '@stellar-whatsapp/wallet-core';
import {
  createStellarWalletAdapter,
  findPinnedStellarYieldVault,
  readStellarVaultTransfer,
  type PreparedSorobanStep,
} from '@stellar-whatsapp/wallet-stellar';
import { buildStellarAccountRecord, parseLiveRpcFlag } from '../balances';
import { stellarNetwork, stellarRpcOptions, walletOnNetwork } from '../chain-config';
import { savingsTerms, type SavingsSettings } from '../savings';
import { minorToDisplayCents, type WalletTransferRemoval } from '../deposits';
import { recordProtocolCashflowEvent } from '../cashflow';
import { findObservedTransfer, savingsAmountMatches } from './finality';
import type { ParsedApprovalSession } from './pages';
import type { WalletApprovalEnv } from './routes';

export function savingsSettings(
  env: WalletApprovalEnv | undefined,
  fetchImpl?: typeof fetch
): SavingsSettings {
  return {
    stellarNetwork: stellarNetwork(env),
    savingsVaults: env?.STELLAR_SAVINGS_VAULTS,
    liveRpc: parseLiveRpcFlag(env?.STELLAR_LIVE_RPC),
    sorobanRpcUrl: env?.STELLAR_SOROBAN_RPC_URL,
    fetchImpl,
  };
}

export async function matchesSavingsApproval(
  wallet: CustomerWalletRecord | null,
  prepared: PreparedTransaction,
  steps: readonly PreparedSorobanStep[],
  settings: SavingsSettings
): Promise<boolean> {
  const { intent } = prepared;
  const step = steps[0];
  if (
    !wallet ||
    !walletOnNetwork(wallet, settings.stellarNetwork) ||
    !step?.expirationLedger ||
    steps.length !== 1 ||
    intent.customerId !== wallet.customerId ||
    intent.network !== wallet.stellarNetwork ||
    intent.walletAddress !== wallet.stellarAddress ||
    intent.family !== 'stellar' ||
    intent.lane !== 'customer_self_custody' ||
    (intent.actionKind !== 'yield_deposit' && intent.actionKind !== 'yield_withdraw') ||
    intent.displayCurrency !== 'USD' ||
    intent.asset !== 'USDC' ||
    intent.assetDecimals !== 7 ||
    !Number.isSafeInteger(intent.displayAmountCents) ||
    intent.displayAmountCents <= 0 ||
    intent.amountMinor !== (BigInt(intent.displayAmountCents) * 100_000n).toString() ||
    intent.feeMinor !== '0' ||
    intent.displayFeeCents !== 0 ||
    step.intentHash !== prepared.intentHash
  )
    return false;
  const vault = findPinnedStellarYieldVault(wallet.stellarNetwork, intent.recipientAddress);
  if (!vault || step.contractAddress !== vault.contractId || step.kind !== intent.actionKind)
    return false;
  const units = step.args['amountStroops'];
  if (typeof units !== 'string' || !/^[1-9]\d{0,38}$/.test(units)) return false;
  try {
    const terms = await savingsTerms(
      wallet,
      vault,
      intent.actionKind === 'yield_deposit' ? 'deposit' : 'withdraw',
      intent.displayAmountCents,
      settings,
      units
    );
    const expected = await createStellarWalletAdapter().prepareYieldVaultStep({
      account: buildStellarAccountRecord(wallet, vault.network),
      ...terms,
      nonce: intent.nonce,
      expiresAt: intent.expiresAt,
      expirationLedger: step.expirationLedger,
    });
    return (
      step.smartAccount === expected.smartAccount &&
      step.verifierContract === expected.verifierContract &&
      step.sacContract === expected.sacContract &&
      step.functionName === expected.functionName &&
      step.nonce === expected.nonce &&
      step.expiresAt === expected.expiresAt &&
      step.networkPassphrase === expected.networkPassphrase &&
      step.authEntryXdr === expected.authEntryXdr &&
      step.hostFunctionXdr === expected.hostFunctionXdr &&
      step.authDigestHex === expected.authDigestHex &&
      step.authDigestBase64Url === expected.authDigestBase64Url &&
      step.authNonce === expected.authNonce &&
      step.accountWasmHash === expected.accountWasmHash &&
      step.signaturePayloadHex === expected.signaturePayloadHex &&
      step.authDigestPreimageXdr === expected.authDigestPreimageXdr &&
      step.contextRuleIds.length === expected.contextRuleIds.length &&
      expected.contextRuleIds.every((rule, i) => step.contextRuleIds[i] === rule) &&
      Object.keys(step.args).length === Object.keys(expected.args).length &&
      Object.entries(expected.args).every(([key, value]) => step.args[key] === value)
    );
  } catch {
    return false;
  }
}

export interface SavingsReceipt {
  readonly amountMinor: string;
  readonly amountDisplayCents: number;
}

export async function savingsReceipt(
  store: HarnessStore,
  session: ParsedApprovalSession,
  txHash: string,
  ledger: number | undefined,
  settings: SavingsSettings
) {
  const { intent } = session.prepared;
  if (intent.network !== settings.stellarNetwork) return null;
  const transfer = await findObservedTransfer(store, session, txHash);
  let amountMinor: string;
  if (transfer) {
    if (ledger && transfer.blockOrLedger && transfer.blockOrLedger < ledger) return null;
    amountMinor = transfer.amountMinor;
    ledger = transfer.blockOrLedger ?? ledger;
  } else {
    if (settings.liveRpc === false) return null;
    stellarRpcOptions(intent.network, settings.sorobanRpcUrl);
    const observed = await readStellarVaultTransfer({
      network: intent.network,
      ownerAddress: intent.walletAddress,
      vaultAddress: intent.recipientAddress,
      txHash,
      ledger,
      action: intent.actionKind === 'yield_deposit' ? 'deposit' : 'withdraw',
      sorobanRpcUrl: settings.sorobanRpcUrl,
      fetchImpl: settings.fetchImpl,
    });
    if (!observed || !savingsAmountMatches(session, observed.amountMinor)) return null;
    amountMinor = observed.amountMinor;
    ledger = observed.ledger;
  }
  const amountDisplayCents = minorToDisplayCents(amountMinor, intent.assetDecimals);
  if (!Number.isSafeInteger(amountDisplayCents) || amountDisplayCents <= 0) return null;
  return {
    savings: { amountMinor, amountDisplayCents },
    ledger,
    logIndex: transfer?.logIndex,
    blockHash: transfer?.blockHash,
  };
}

export async function recordSavingsReceipt(
  store: HarnessStore,
  session: ParsedApprovalSession,
  savings: SavingsReceipt,
  location: WalletTransferRemoval,
  now: Date
) {
  const {
    record,
    prepared: { intent },
  } = session;
  const deposit = record.sessionKind === 'yield_deposit';
  await recordProtocolCashflowEvent({
    store,
    customerId: record.customerId,
    workspaceId: record.workspaceId,
    ...location,
    direction: deposit ? 'outflow' : 'inflow',
    kind: deposit ? 'savings_deposit' : 'savings_withdraw',
    category: 'savings',
    provenance: 'yield_vault',
    asset: intent.asset,
    currency: intent.displayCurrency,
    amountMinor: savings.amountMinor,
    amountDisplayCents: savings.amountDisplayCents,
    counterpartyAddress: intent.recipientAddress,
    counterpartyLabel: record.recipientDisplayName,
    referenceId: record.intentId,
    occurredAtMs: now.getTime(),
    nowIso: now.toISOString(),
  });
}
