import { hashSecretToken } from '@stellar-whatsapp/db';
import { arcIssuer, isStableFxAsset } from './stablefx/registry';
import { z } from 'zod';
import { compareDecimalStrings, decimalToMinorUnits } from './stablefx/providers';
import type { ArcFxChainRegistry, FxQuoteResult } from './stablefx';

const decimal = z
  .string()
  .max(78)
  .regex(/^\d+(?:\.\d{1,18})?$/);
const positive = decimal.refine((value) => /[1-9]/.test(value));
const address = z
  .string()
  .regex(/^0x(?!0{40}$)[a-fA-F0-9]{40}$/)
  .transform((value) => value as `0x${string}`);

export const walletSwapTerms = z.object({
  quoteId: z.string().min(1).max(120),
  providerId: z.enum(['arc-dex', 'lifi']),
  executionMode: z.literal('permissionless_dex'),
  chainId: z.union([z.literal(5042), z.literal(5042002)]),
  settlementNetwork: z.enum(['arc-mainnet', 'arc-testnet']),
  arcWalletAddress: address,
  fromAsset: z.literal('USDC'),
  toAsset: z.string().regex(/^[A-Z0-9]{2,16}$/),
  fromAssetAddress: address,
  toAssetAddress: address,
  fromAmount: positive,
  toAmount: positive,
  minReceiveAmount: positive,
  toCurrency: z.string().regex(/^[A-Z]{3}$/),
  toDecimals: z.number().int().min(0).max(18),
  maxSlippageBps: z.number().int().min(0).max(1000),
  rate: positive,
  executionFeeAmount: decimal,
  bridgeFeeAmount: decimal,
  feeAmount: decimal,
  feeAsset: z.literal('USDC'),
  expiresAt: z.iso.datetime({ offset: true }),
});

export type WalletSwapTerms = z.infer<typeof walletSwapTerms>;

export function quotedCurrency({ toCurrency, toAsset }: WalletSwapTerms) {
  const issuer = arcIssuer(toAsset);
  return issuer ? toCurrency + ' · ' + issuer : toCurrency;
}

export function swapAmounts(terms: WalletSwapTerms) {
  const cents = 10n ** 16n;
  const floor = (amount: string) => Number((decimalToMinorUnits(amount, 18) ?? 0n) / cents);
  return {
    amountCents: Number(decimalToMinorUnits(terms.fromAmount, 2)),
    receiveCents: floor(terms.toAmount),
    feeCents: Number(((decimalToMinorUnits(terms.feeAmount, 18) ?? 0n) + cents - 1n) / cents),
    minimumReceiveCents: floor(terms.minReceiveAmount),
  };
}

export function swapNonce(intentId: string, terms: WalletSwapTerms) {
  return hashSecretToken(
    JSON.stringify([intentId, walletSwapTerms.parse(terms)]),
    'pasillo:swap-terms:v1'
  );
}

export function supportedTerms(terms: WalletSwapTerms, registry: ArcFxChainRegistry) {
  const source = registry.assets[terms.fromAsset],
    target = registry.assets[terms.toAsset];
  if (
    !Object.values(swapAmounts(terms)).every(Number.isSafeInteger) ||
    !source ||
    !target ||
    !isStableFxAsset(terms.toAsset) ||
    terms.chainId !== registry.chainId ||
    terms.settlementNetwork !== registry.network ||
    terms.toDecimals !== target.decimals ||
    terms.toCurrency !== target.currency ||
    terms.toCurrency === source.currency ||
    source.address.toLowerCase() !== terms.fromAssetAddress.toLowerCase() ||
    target.address.toLowerCase() !== terms.toAssetAddress.toLowerCase() ||
    !registry.pairs.some((p) => p.fromAsset === terms.fromAsset && p.toAsset === terms.toAsset) ||
    !decimalToMinorUnits(terms.fromAmount, 2)
  )
    return false;
  const minimum = decimalToMinorUnits(terms.minReceiveAmount, target.decimals);
  const output = decimalToMinorUnits(terms.toAmount, target.decimals);
  return Boolean(
    minimum &&
    output &&
    minimum <= output &&
    minimum * 10000n >= output * BigInt(10000 - terms.maxSlippageBps)
  );
}

export function preservesSwapTerms(approved: WalletSwapTerms, quote: FxQuoteResult) {
  return (
    quote.providerId === approved.providerId &&
    quote.chainId === approved.chainId &&
    quote.settlementNetwork === approved.settlementNetwork &&
    quote.fromAsset === approved.fromAsset &&
    quote.toAsset === approved.toAsset &&
    quote.feeAsset === approved.feeAsset &&
    quote.fromAssetAddress.toLowerCase() === approved.fromAssetAddress.toLowerCase() &&
    quote.toAssetAddress.toLowerCase() === approved.toAssetAddress.toLowerCase() &&
    compareDecimalStrings(quote.fromAmount, approved.fromAmount) === 0 &&
    quote.maxSlippageBps <= approved.maxSlippageBps &&
    compareDecimalStrings(quote.minReceiveAmount, approved.minReceiveAmount) >= 0 &&
    compareDecimalStrings(quote.feeAmount, approved.feeAmount) <= 0
  );
}
