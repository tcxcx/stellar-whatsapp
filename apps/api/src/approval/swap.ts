import type { CustomerWalletRecord } from '@stellar-whatsapp/db';
import type { PreparedTransaction } from '@stellar-whatsapp/wallet-core';
import {
  createStellarWalletAdapter,
  type PreparedSorobanStep,
} from '@stellar-whatsapp/wallet-stellar';
import { buildStellarAccountRecord } from '../balances';
import { preservesSwapTerms, swapNonce, type WalletSwapTerms, walletSwapTerms } from '../fx/quote';
import { decimalToMinorUnits } from '../fx/stablefx/providers';

export async function matchesSwapApproval(
  wallet: CustomerWalletRecord | null,
  prepared: PreparedTransaction,
  steps: readonly PreparedSorobanStep[],
  terms?: WalletSwapTerms
) {
  if (!terms || !wallet || steps.length !== 2 || !steps[0]?.expirationLedger) return false;
  const { intent } = prepared;
  const network = terms.chainId === 5042 ? 'stellar-mainnet' : 'stellar-testnet';
  const arc = terms.chainId === 5042 ? 'arc-mainnet' : 'arc-testnet';
  if (
    network !== wallet.stellarNetwork ||
    arc !== wallet.arcNetwork ||
    arc !== terms.settlementNetwork ||
    terms.arcWalletAddress.toLowerCase() !== wallet.arcAddress.toLowerCase() ||
    intent.customerId !== wallet.customerId ||
    intent.network !== network ||
    intent.walletAddress !== wallet.stellarAddress ||
    intent.displayCurrency !== 'USD' ||
    intent.actionKind !== 'cross_chain_cctp_rebalance' ||
    intent.asset !== 'USDC' ||
    intent.assetDecimals !== 7 ||
    intent.amountMinor !== decimalToMinorUnits(terms.fromAmount, 7)?.toString() ||
    intent.displayAmountCents !== Number(decimalToMinorUnits(terms.fromAmount, 2)) ||
    !(Date.parse(intent.expiresAt) <= Date.parse(terms.expiresAt)) ||
    (await swapNonce(intent.intentId, terms)) !== intent.nonce
  )
    return false;
  const expected = await createStellarWalletAdapter({
    defaultSignatureExpirationLedger: steps[0].expirationLedger,
  }).prepareCctpBurnSteps({
    account: buildStellarAccountRecord(wallet, network),
    intent,
    arcRecipientAddress: terms.arcWalletAddress,
  });
  return (
    expected.intentHash === prepared.intentHash &&
    expected.steps.every((expectedStep, index) => {
      const step = steps[index];
      return (
        step?.kind === expectedStep.kind &&
        step.smartAccount === expectedStep.smartAccount &&
        step.intentHash === expected.intentHash &&
        step.authDigestBase64Url === expectedStep.authDigestBase64Url &&
        step.authDigestHex === expectedStep.authDigestHex &&
        step.authEntryXdr === expectedStep.authEntryXdr &&
        step.hostFunctionXdr === expectedStep.hostFunctionXdr &&
        step.networkPassphrase === expectedStep.networkPassphrase &&
        step.expirationLedger === expectedStep.expirationLedger &&
        step.nonce === expectedStep.nonce &&
        step.expiresAt === expectedStep.expiresAt
      );
    })
  );
}

export function protectedQuote(approved: WalletSwapTerms, raw: unknown, now: Date) {
  if (!raw || typeof raw !== 'object') return false;
  const quote = walletSwapTerms.safeParse({
    ...raw,
    toCurrency: approved.toCurrency,
    toDecimals: approved.toDecimals,
    arcWalletAddress: approved.arcWalletAddress,
  });
  return (
    quote.success &&
    Date.parse(approved.expiresAt) > now.getTime() &&
    Date.parse(quote.data.expiresAt) > now.getTime() &&
    preservesSwapTerms(approved, quote.data)
  );
}
