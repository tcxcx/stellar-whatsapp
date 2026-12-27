import { walletSwapTerms, swapNonce, type WalletSwapTerms } from './quote';
import type { HarnessStore } from '@stellar-whatsapp/db';
import { z } from 'zod';
import { compareDecimalStrings, type CreateConversionInput } from './stablefx';
import { decimalToMinorUnits } from './stablefx/providers';

const SessionSchema = z.object({
  sessionKind: z.literal('cctp_convert'),
  consumedAt: z.iso.datetime(),
  prepared: z.object({
    intentHash: z.string().min(1),
    intent: z.object({
      intentId: z.string().min(1),
      customerId: z.string().min(1),
      nonce: z.string().min(1),
      actionKind: z.literal('cross_chain_cctp_rebalance'),
      network: z.string(),
      walletAddress: z.string(),
      asset: z.literal('USDC'),
      assetDecimals: z.literal(7),
      amountMinor: z.string().regex(/^[1-9]\d*$/),
    }),
    conversionMetadata: walletSwapTerms,
  }),
  executionResult: z.object({
    status: z.enum(['approved', 'submitted', 'confirmed', 'awaiting_conversion']),
    txHash: z.string().optional(),
    submission: z.object({
      intentId: z.string(),
      intentHash: z.string(),
      network: z.string(),
      txHash: z.string().regex(/^(?:0x)?(?!0{64}$)[a-f0-9]{64}$/i),
      status: z.enum(['confirmed', 'submitted']),
    }),
  }),
});

export async function authorizedSource(
  store: HarnessStore,
  input: CreateConversionInput
): Promise<{ status: 'submitted' | 'confirmed'; terms: WalletSwapTerms } | null> {
  if (
    !input.authorizationRef ||
    input.direction !== 'stellar_to_arc_fx' ||
    input.idempotencyKey !== 'conv_' + input.authorizationRef ||
    input.walletMode !== 'customer_owned' ||
    input.institutionalPrincipalAuthorized ||
    !input.sourceBurnTxHash
  )
    return null;
  const session = await store.getWalletApprovalSession(input.authorizationRef);
  const parsed = SessionSchema.safeParse(session);
  if (
    !session ||
    !parsed.success ||
    session.intentId !== input.authorizationRef ||
    !(Date.parse(parsed.data.consumedAt) <= Date.parse(session.expiresAt))
  )
    return null;
  const { intent, intentHash, conversionMetadata } = parsed.data.prepared;
  const { submission, txHash } = parsed.data.executionResult;
  const wallet = await store.getCustomerWallet(session.customerId);
  const expectedArcNetwork = input.chainId === 5042 ? 'arc-mainnet' : 'arc-testnet';
  const expectedStellarNetwork = input.chainId === 5042 ? 'stellar-mainnet' : 'stellar-testnet';
  const arcAddress = input.arcWalletAddress.toLowerCase();
  if (
    !wallet ||
    wallet.workspaceId !== session.workspaceId ||
    wallet.arcNetwork !== expectedArcNetwork ||
    wallet.stellarNetwork !== expectedStellarNetwork ||
    wallet.arcAddress.toLowerCase() !== arcAddress ||
    wallet.stellarAddress !== input.stellarWalletAddress ||
    conversionMetadata.arcWalletAddress.toLowerCase() !== arcAddress ||
    conversionMetadata.chainId !== input.chainId ||
    conversionMetadata.fromAsset !== input.fromAsset ||
    conversionMetadata.toAsset !== input.toAsset ||
    compareDecimalStrings(conversionMetadata.fromAmount, input.fromAmount) !== 0 ||
    (input.maxSlippageBps ?? 50) !== conversionMetadata.maxSlippageBps ||
    (input.provider &&
      input.provider !== 'auto' &&
      input.provider !== conversionMetadata.providerId) ||
    input.bridgeFeeUsd !== undefined ||
    input.spreadBps !== undefined ||
    conversionMetadata.settlementNetwork !== expectedArcNetwork ||
    !(Date.parse(parsed.data.consumedAt) < Date.parse(conversionMetadata.expiresAt)) ||
    intent.nonce !== (await swapNonce(intent.intentId, conversionMetadata)) ||
    intent.intentId !== input.authorizationRef ||
    intent.customerId !== wallet.customerId ||
    intent.network !== expectedStellarNetwork ||
    intent.walletAddress !== wallet.stellarAddress ||
    intent.asset !== input.fromAsset ||
    decimalToMinorUnits(input.fromAmount, intent.assetDecimals) !== BigInt(intent.amountMinor) ||
    submission.intentId !== intent.intentId ||
    submission.intentHash !== intentHash ||
    submission.network !== intent.network ||
    (txHash !== undefined && txHash.toLowerCase() !== submission.txHash.toLowerCase()) ||
    submission.txHash.toLowerCase() !== input.sourceBurnTxHash.toLowerCase()
  )
    return null;
  return { status: submission.status, terms: conversionMetadata };
}
