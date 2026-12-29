import { hashSecretToken } from '@stellar-whatsapp/db';
import type { LiveFxRateLookup } from '@stellar-whatsapp/intelligence';
import { quoteStellarExchange, type StellarExchangeQuote } from '@stellar-whatsapp/wallet-stellar';
import { z } from 'zod';
import { type ChainConfig, stellarNetwork, stellarRpcOptions } from '../chain-config';
import { decimalToMinorUnits, minorUnitsToDecimal } from './stablefx/providers';

/** The currencies a customer can change into each other, with the token that holds each one. */
export const EXCHANGE_ASSETS = { USD: 'USDC', EUR: 'EURC' } as const;

const QUOTE_LIFETIME_MS = 5 * 60_000;
const ALLOWED_PRICE_MOVE_BPS = 50n;
const MAX_COST_BPS = 200n;

export const exchangeCurrency = z.enum(['USD', 'EUR']);
const decimal = z
  .string()
  .max(40)
  .regex(/^\d+(?:\.\d{1,7})?$/);
const positive = decimal.refine((value) => /[1-9]/.test(value));

/** What the customer reviewed. The fee is in the currency that leaves. */
export const exchangeTerms = z
  .strictObject({
    network: z.enum(['stellar-testnet', 'stellar-mainnet']),
    walletAddress: z.string().regex(/^C[A-Z2-7]{55}$/),
    fromCurrency: exchangeCurrency,
    toCurrency: exchangeCurrency,
    poolIndex: z.string().regex(/^[a-f0-9]{64}$/),
    fromAmount: positive,
    toAmount: positive,
    minReceiveAmount: positive,
    rate: positive,
    feeAmount: decimal,
    expiresAt: z.iso.datetime({ offset: true }),
  })
  .refine((terms) => terms.fromCurrency !== terms.toCurrency);
export type ExchangeTerms = z.infer<typeof exchangeTerms>;

export const exchangePair = z
  .object({ fromCurrency: exchangeCurrency, toCurrency: exchangeCurrency })
  .refine((pair) => pair.fromCurrency !== pair.toCurrency);

const stroops = (amount: string) => decimalToMinorUnits(amount, 7) ?? 0n;

export function exchangeStroops({ fromAmount, minReceiveAmount }: ExchangeTerms) {
  return { amountStroops: stroops(fromAmount), minimumStroops: stroops(minReceiveAmount) };
}

/** Whole cents for the screens. What arrives is rounded down and what it costs is rounded up. */
export function exchangeCents(terms: ExchangeTerms) {
  return {
    amountCents: wholeCents(terms.fromAmount),
    receiveCents: wholeCents(terms.toAmount),
    feeCents: Number((stroops(terms.feeAmount) + 99_999n) / 100_000n),
    minimumReceiveCents: wholeCents(terms.minReceiveAmount),
  };
}

export const wholeCents = (amount: string) => Number(stroops(amount) / 100_000n);

/** Ties the passkey signature to these exact terms. */
export function exchangeNonce(intentId: string, terms: ExchangeTerms) {
  return hashSecretToken(
    JSON.stringify([intentId, exchangeTerms.parse(terms)]),
    'pasillo:swap-terms:v1'
  );
}

/** Where this deployment reads prices, or null when its network settings do not fit together. */
export function exchangeNode(
  env: (ChainConfig & { readonly STELLAR_SOROBAN_RPC_URL?: string }) | undefined,
  fetchImpl?: typeof fetch
) {
  try {
    const network = stellarNetwork(env);
    const sorobanRpcUrl = env?.STELLAR_SOROBAN_RPC_URL?.trim() || undefined;
    stellarRpcOptions(network, sorobanRpcUrl);
    return { network, sorobanRpcUrl, fetchImpl };
  } catch {
    return null;
  }
}

/** The pool's middle price, in millionths of the bought currency for one unit of the sold one. */
function rateMicros({ receiveStroops, costStroops }: StellarExchangeQuote, amountStroops: bigint) {
  const priced = amountStroops - costStroops;
  return (receiveStroops * 2_000_000n + priced) / (priced * 2n);
}

/**
 * What one unit of a currency is worth in another. It prices one unit whatever the amount is,
 * because a large amount would move the pool and look cheaper than it is to a spending limit.
 */
export function exchangeRates(node: ReturnType<typeof exchangeNode>): LiveFxRateLookup {
  return async ({ fromCurrency, toCurrency }) => {
    const pair = exchangePair.safeParse({ fromCurrency, toCurrency });
    if (!node || !pair.success) return undefined;
    const amountStroops = 10_000_000n;
    const fromAsset = EXCHANGE_ASSETS[pair.data.fromCurrency];
    const offer = await quoteStellarExchange({ ...node, fromAsset, amountStroops }).catch(
      () => null
    );
    return offer ? Number(rateMicros(offer, amountStroops)) / 1_000_000 : undefined;
  };
}

/** What euros would pay out in dollars right now, for an estimate that nobody approves. */
export async function estimateEuros(node: ReturnType<typeof exchangeNode>, fromAmount: string) {
  const amountStroops = stroops(fromAmount);
  const offer = node && (await quoteStellarExchange({ ...node, fromAsset: 'EURC', amountStroops }));
  if (!offer) throw new Error('No pool changes euros into dollars.');
  return {
    fromAsset: 'EURC',
    toAsset: 'USDC',
    fromAmount,
    toAmount: minorUnitsToDecimal(offer.receiveStroops.toString(), 7),
    rate: minorUnitsToDecimal(rateMicros(offer, amountStroops).toString(), 6),
    settlementNetwork: node.network,
    expiresAt: null,
  } as const;
}

/**
 * The price of one exchange right now. Null when no pool can make it and also undo it, and
 * `too_costly` when it would lose more than 2%.
 */
export async function priceExchange(
  input: Omit<Parameters<typeof quoteStellarExchange>[0], 'fromAsset' | 'amountStroops'> &
    Pick<ExchangeTerms, 'network' | 'walletAddress' | 'fromCurrency' | 'toCurrency'> & {
      amountCents: number;
      now: Date;
    }
): Promise<ExchangeTerms | 'too_costly' | null> {
  const { walletAddress, fromCurrency, toCurrency, amountCents, now, ...node } = input;
  const amountStroops = BigInt(amountCents) * 100_000n;
  const offer = await quoteStellarExchange({
    ...node,
    fromAsset: EXCHANGE_ASSETS[fromCurrency],
    amountStroops,
  });
  if (!offer) return null;
  const { poolIndex, receiveStroops, costStroops } = offer;
  if (costStroops * 10_000n > amountStroops * MAX_COST_BPS) return 'too_costly';
  const amount = (units: bigint) => minorUnitsToDecimal(units.toString(), 7);
  const terms = exchangeTerms.safeParse({
    network: node.network,
    walletAddress,
    fromCurrency,
    toCurrency,
    poolIndex,
    fromAmount: amount(amountStroops),
    toAmount: amount(receiveStroops),
    minReceiveAmount: amount((receiveStroops * (10_000n - ALLOWED_PRICE_MOVE_BPS)) / 10_000n),
    rate: minorUnitsToDecimal(rateMicros(offer, amountStroops).toString(), 6),
    feeAmount: amount(costStroops),
    expiresAt: new Date(now.getTime() + QUOTE_LIFETIME_MS).toISOString(),
  });
  return terms.success ? terms.data : null;
}
