import type { LiveFxRateLookup } from '@stellar-whatsapp/intelligence';
import type { StellarNetwork } from '@stellar-whatsapp/wallet-stellar';
import { z } from 'zod';
import { compareDecimalStrings, getCanonicalArcRegistry, parseArcChainId } from './stablefx';

export const StellarPathAssetSchema = z.enum(['USDC', 'XLM', 'EURC']);
export const DecimalAmountSchema = z
  .string()
  .max(78)
  .regex(/^\d+(?:\.\d{1,18})?$/)
  .refine((v) => /[1-9]/.test(v));
const response = z.union([
  z.object({
    ok: z.literal(true),
    quote: z.object({
      chainId: z.number().int(),
      settlementNetwork: z.string(),
      providerId: z.enum(['arc-dex', 'lifi', 'stablefx']),
      fromAsset: z.string(),
      toAsset: z.string(),
      fromAmount: DecimalAmountSchema,
      toAmount: DecimalAmountSchema,
      rate: DecimalAmountSchema,
      expiresAt: z.iso.datetime({ offset: true }),
    }),
  }),
  z.object({
    ok: z.literal(true),
    providerId: z.literal('stellar-native-dex'),
    stellarNativePath: z.object({
      ok: z.literal(true),
      network: z.string(),
      sourceAsset: StellarPathAssetSchema,
      destinationAsset: StellarPathAssetSchema,
      sourceAmount: DecimalAmountSchema,
      destinationAmount: DecimalAmountSchema,
      effectiveRate: DecimalAmountSchema,
    }),
  }),
]);

export function liveFxRates(
  network: StellarNetwork | undefined,
  request: (body: Record<string, unknown>) => Promise<Response>,
  now: () => Date = () => new Date(),
  configuredChain?: string
): LiveFxRateLookup {
  const chainId = network === 'stellar-mainnet' ? 5042 : 5042002;
  const registry = getCanonicalArcRegistry(chainId, now);
  return async ({ fromCurrency, fromAsset: heldAsset, fromAddress, toCurrency, amountMajor }) => {
    if (
      !network ||
      (configuredChain && parseArcChainId(configuredChain) !== chainId) ||
      !DecimalAmountSchema.safeParse(amountMajor).success
    )
      return undefined;
    const pair = registry.pairs.find(
      (p) =>
        p.fromCurrency === fromCurrency &&
        p.toCurrency === toCurrency &&
        (heldAsset === undefined || p.fromAsset === heldAsset)
    );
    if (!pair) return undefined;
    const { fromAsset, toAsset } = pair;
    try {
      const res = await request({
        fromAsset,
        ...(fromAddress ? { fromAddress } : {}),
        toAsset,
        fromAmount: amountMajor,
        chainId,
        preferStellarNative: false,
      });
      if (!res.ok) return undefined;
      const parsed = response.safeParse(await res.json());
      if (!parsed.success) return undefined;
      const data = parsed.data;
      let rate: number;
      let output: string;
      if ('quote' in data) {
        const quote = data.quote;
        if (
          quote.chainId !== chainId ||
          quote.settlementNetwork !== registry.network ||
          quote.fromAsset !== fromAsset ||
          quote.toAsset !== toAsset ||
          compareDecimalStrings(quote.fromAmount, amountMajor) !== 0 ||
          !(Date.parse(quote.expiresAt) > now().getTime())
        )
          return undefined;
        rate = Number(quote.rate);
        output = quote.toAmount;
      } else {
        const path = data.stellarNativePath;
        if (
          path.network !== network ||
          path.sourceAsset !== fromAsset ||
          path.destinationAsset !== toAsset ||
          compareDecimalStrings(path.sourceAmount, amountMajor) !== 0
        )
          return undefined;
        rate = Number(path.effectiveRate);
        output = path.destinationAmount;
      }
      const effectiveRate = Number(output) / Number(amountMajor);
      if (Math.abs(effectiveRate - rate) >= 0.000001) return undefined;
      const micros = Math.round(effectiveRate * 1_000_000);
      return Number.isSafeInteger(micros) && micros > 0 ? effectiveRate : undefined;
    } catch {
      return undefined;
    }
  };
}
