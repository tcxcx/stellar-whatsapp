import { type CustomerWalletRecord, hashSecretToken } from '@stellar-whatsapp/db';
import type { PreparedTransaction } from '@stellar-whatsapp/wallet-core';
import {
  createStellarWalletAdapter,
  STELLAR_LEDGERS_PER_DAY,
  type PreparedSorobanStep,
} from '@stellar-whatsapp/wallet-stellar';
import { z } from 'zod';
import { buildStellarAccountRecord } from '../balances';

const limits = z
  .strictObject({
    dailyLimitCents: z.number().int().positive(),
    singleTxLimitCents: z.number().int().positive(),
    currency: z.literal('USD'),
  })
  .refine((data) => data.singleTxLimitCents <= data.dailyLimitCents);

export function accountRuleNonce(intentId: string, rule: z.infer<typeof limits>) {
  const terms = limits.parse(rule);
  return hashSecretToken(JSON.stringify([intentId, terms]), 'pasillo:account-rule:v1');
}

export async function matchesAccountRule(
  wallet: CustomerWalletRecord | null,
  prepared: PreparedTransaction,
  steps: readonly PreparedSorobanStep[],
  metadata: unknown
) {
  const { intent } = prepared;
  const step = steps[0];
  if (
    !wallet ||
    steps.length !== 1 ||
    !step ||
    !step.expirationLedger ||
    intent.customerId !== wallet.customerId ||
    intent.family !== 'stellar' ||
    (intent.network !== 'stellar-testnet' && intent.network !== 'stellar-mainnet') ||
    intent.network !== wallet.stellarNetwork ||
    intent.walletAddress !== wallet.stellarAddress ||
    intent.displayCurrency !== 'USD' ||
    intent.asset !== 'USDC' ||
    intent.assetDecimals !== 7 ||
    intent.feeMinor !== '0' ||
    intent.displayFeeCents !== 0 ||
    intent.recipientMemo !== undefined ||
    intent.amountMinor !== (BigInt(intent.displayAmountCents) * 100000n).toString()
  )
    return false;
  const adapter = createStellarWalletAdapter({
    defaultSignatureExpirationLedger: step.expirationLedger,
  });
  const common = {
    account: buildStellarAccountRecord(wallet, intent.network),
    nonce: intent.nonce,
    expiresAt: intent.expiresAt,
  };
  if (intent.actionKind !== 'update_spending_policy') return false;
  const rule = limits.parse(metadata);
  if (
    rule.dailyLimitCents !== intent.displayAmountCents ||
    intent.recipientAddress !== wallet.stellarAddress ||
    (await accountRuleNonce(intent.intentId, rule)) !== intent.nonce ||
    !wallet.passkeyCredentialId ||
    !wallet.passkeyPublicKeySpki ||
    !wallet.passkeyRpId
  )
    return false;
  await adapter.hydratePasskey(wallet.stellarAddress, {
    credentialId: wallet.passkeyCredentialId,
    publicKeySpkiBase64Url: wallet.passkeyPublicKeySpki,
    rpId: wallet.passkeyRpId,
    counter: wallet.passkeyCounter,
    createdAt: wallet.createdAt,
  });
  const expected = await adapter.prepareSpendingLimitRule({
    ...common,
    spendingLimitStroops: intent.amountMinor,
    periodLedgers: STELLAR_LEDGERS_PER_DAY,
  });
  return (
    step.kind === expected.kind &&
    step.smartAccount === expected.smartAccount &&
    step.intentHash === prepared.intentHash &&
    step.contractAddress === expected.contractAddress &&
    step.functionName === expected.functionName &&
    step.accountWasmHash === expected.accountWasmHash &&
    step.verifierContract === expected.verifierContract &&
    step.sacContract === expected.sacContract &&
    step.networkPassphrase === expected.networkPassphrase &&
    step.authEntryXdr === expected.authEntryXdr &&
    step.hostFunctionXdr === expected.hostFunctionXdr &&
    step.authDigestHex === expected.authDigestHex &&
    step.authDigestBase64Url === expected.authDigestBase64Url &&
    step.authNonce === expected.authNonce &&
    step.nonce === expected.nonce &&
    step.expiresAt === expected.expiresAt &&
    step.contextRuleIds.length === 1 &&
    step.contextRuleIds[0] === expected.contextRuleIds[0]
  );
}
