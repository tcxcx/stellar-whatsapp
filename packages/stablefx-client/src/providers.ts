import { z } from 'zod';
import {
  createStableFxClient,
  isStableFxAsset,
  type StableFxClient,
  type StableFxClientConfig,
} from './client';
import {
  type ArcChainId,
  type ArcFxChainRegistry,
  type ArcFxPair,
  type EvmAddress,
  findSupportedFxPair,
  getCanonicalArcRegistry,
  resolveAssetUsdReferenceRate,
  validateArcContractAddress,
} from './registry';

export type FxProviderId = 'lifi' | 'arc-dex' | 'stablefx' | 'simulated-rfq';
export type FxProviderPreference = FxProviderId | 'auto';
export type FxExecutionMode = 'institutional_rfq' | 'permissionless_dex' | 'simulated_rfq';
export type FxWalletMode = 'customer_owned' | 'institutional_principal';
export type FxQuoteMetadata = Readonly<Record<string, string | number | boolean>>;

export type FxProviderErrorCode =
  | 'UNSUPPORTED_PAIR'
  | 'INVALID_AMOUNT'
  | 'PROVIDER_UNAVAILABLE'
  | 'KYB_REQUIRED'
  | 'BONDED_MODE_DENIED'
  | 'QUOTE_EXPIRED'
  | 'QUOTE_NOT_FOUND'
  | 'SLIPPAGE_EXCEEDED'
  | 'UPSTREAM_ERROR';

export interface FxQuoteRequest {
  readonly fromAsset: string;
  readonly toAsset: string;
  readonly fromAmount: string;
  readonly chainId?: ArcChainId;
  readonly fromAddress?: EvmAddress;
  readonly tenor?: 'instant' | 'hourly' | 'daily';
  readonly spreadBps?: number;
  readonly maxSlippageBps?: number;
  readonly bridgeFeeUsd?: number;
  readonly walletMode?: FxWalletMode;
  readonly institutionalPrincipalAuthorized?: boolean;
}

export interface FxQuoteResult {
  readonly quoteId: string;
  readonly providerId: FxProviderId;
  readonly executionMode: FxExecutionMode;
  readonly simulated: boolean;
  readonly mock: boolean;
  readonly chainId: ArcChainId;
  readonly settlementNetwork: 'arc-testnet' | 'arc-mainnet';
  readonly fromAsset: string;
  readonly toAsset: string;
  readonly fromAssetAddress: EvmAddress;
  readonly toAssetAddress: EvmAddress;
  readonly fromAmount: string;
  readonly toAmount: string;
  readonly minReceiveAmount: string;
  readonly maxSlippageBps: number;
  readonly rate: string;
  readonly executionFeeAmount: string;
  readonly bridgeFeeAmount: string;
  readonly feeAmount: string;
  readonly feeAsset: string;
  readonly expiresAt: string;
  readonly metadata?: FxQuoteMetadata;
}

export interface FxExecuteRequest {
  readonly quoteId: string;
  readonly idempotencyKey: string;
  readonly recipientAddress?: EvmAddress;
  readonly minReceiveAmount?: string;
  readonly expectedQuote?: FxQuoteResult;
  readonly walletMode?: FxWalletMode;
  readonly institutionalPrincipalAuthorized?: boolean;
}

export interface FxTradeResult {
  readonly tradeId: string;
  readonly quoteId: string;
  readonly providerId: FxProviderId;
  readonly executionMode: FxExecutionMode;
  readonly simulated: boolean;
  readonly mock: boolean;
  readonly status: 'pending' | 'settled' | 'failed';
  readonly chainId: ArcChainId;
  readonly fromAsset?: string;
  readonly toAsset?: string;
  readonly fromAmount?: string;
  readonly receivedAmount?: string;
  readonly minReceiveAmount?: string;
  readonly settlementTxHash?: string;
}

export interface FxProviderFailure {
  readonly ok: false;
  readonly providerId: FxProviderId;
  readonly code: FxProviderErrorCode;
  readonly providerUnavailable: boolean;
  readonly message: string;
}

export type FxQuoteOutcome =
  | { readonly ok: true; readonly quote: FxQuoteResult }
  | FxProviderFailure;

export type FxExecuteOutcome =
  | { readonly ok: true; readonly trade: FxTradeResult }
  | FxProviderFailure;

export interface FxExecutionProvider {
  readonly id: FxProviderId;
  readonly label: string;
  readonly executionMode: FxExecutionMode;
  readonly requiresInstitutionalKyb: boolean;
  readonly supportsCustomerOwnedWallet: boolean;
  listPairs(chainId: ArcChainId): Promise<readonly ArcFxPair[]>;
  quote(req: FxQuoteRequest): Promise<FxQuoteOutcome>;
  execute(req: FxExecuteRequest): Promise<FxExecuteOutcome>;
}

export interface FxProviderAttempt {
  readonly providerId: FxProviderId;
  readonly ok: boolean;
  readonly code?: FxProviderErrorCode;
  readonly providerUnavailable?: boolean;
  readonly message?: string;
}

export type FxRouterQuoteOutcome =
  | {
      readonly ok: true;
      readonly providerId: FxProviderId;
      readonly quote: FxQuoteResult;
      readonly attempts: readonly FxProviderAttempt[];
    }
  | {
      readonly ok: false;
      readonly providerId?: FxProviderId;
      readonly code: FxProviderErrorCode;
      readonly providerUnavailable: boolean;
      readonly message: string;
      readonly attempts: readonly FxProviderAttempt[];
    };

export type FxRouterExecuteOutcome =
  | {
      readonly ok: true;
      readonly providerId: FxProviderId;
      readonly trade: FxTradeResult;
    }
  | {
      readonly ok: false;
      readonly providerId?: FxProviderId;
      readonly code: FxProviderErrorCode;
      readonly providerUnavailable: boolean;
      readonly message: string;
    };

export interface FxRouterQuoteRequest extends FxQuoteRequest {
  readonly provider?: FxProviderPreference;
}

export interface FxRouterExecuteRequest extends FxExecuteRequest {
  readonly provider?: FxProviderPreference;
}

const POSITIVE_DECIMAL_RE = /^\d+(?:\.\d{1,18})?$/;

export function compareDecimalStrings(left: string, right: string): -1 | 0 | 1 {
  const cleanLeft = left.trim();
  const cleanRight = right.trim();
  if (!POSITIVE_DECIMAL_RE.test(cleanLeft) || !POSITIVE_DECIMAL_RE.test(cleanRight)) {
    throw new Error(`Cannot compare non-decimal values "${left}" and "${right}".`);
  }
  const [lInt = '0', lFrac = ''] = cleanLeft.split('.');
  const [rInt = '0', rFrac = ''] = cleanRight.split('.');
  const scale = Math.max(lFrac.length, rFrac.length);
  const lScaled = BigInt(`${lInt}${lFrac.padEnd(scale, '0')}`);
  const rScaled = BigInt(`${rInt}${rFrac.padEnd(scale, '0')}`);
  if (lScaled < rScaled) return -1;
  if (lScaled > rScaled) return 1;
  return 0;
}

function formatAssetAmount(value: number, decimals: number): string {
  const precision = decimals === 8 ? 8 : value > 0 && value < 0.01 && decimals >= 6 ? 6 : 2;
  return value.toFixed(Math.min(precision, decimals));
}

function arcDexUnavailable(): FxProviderFailure {
  return {
    ok: false,
    providerId: 'arc-dex',
    code: 'PROVIDER_UNAVAILABLE',
    providerUnavailable: true,
    message: 'Arc DEX provider unavailable because dexApiUrl is not configured.',
  };
}

function computeMinReceiveAmount(
  quotedOutAmount: string,
  maxSlippageBps: number,
  decimals: number
): string {
  if (maxSlippageBps === 0) return quotedOutAmount;
  const parsed = Number.parseFloat(quotedOutAmount);
  const rawMin = parsed * (1 - maxSlippageBps / 10_000);
  const formatted = formatAssetAmount(Math.max(0, rawMin), decimals);
  return compareDecimalStrings(formatted, quotedOutAmount) > 0 ? quotedOutAmount : formatted;
}

function resolveRegistryForChain(
  chainId: ArcChainId,
  registries: Partial<Record<ArcChainId, ArcFxChainRegistry>> | undefined,
  nowFn: () => Date
): ArcFxChainRegistry {
  return registries?.[chainId] ?? getCanonicalArcRegistry(chainId, nowFn);
}

function parsePositiveAmount(raw: string): number | null {
  const trimmed = raw.trim();
  if (!POSITIVE_DECIMAL_RE.test(trimmed)) return null;
  const parsed = Number.parseFloat(trimmed);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export interface StableFxProviderConfig {
  readonly client?: StableFxClient;
  readonly clientConfig?: StableFxClientConfig;
  readonly registries?: Partial<Record<ArcChainId, ArcFxChainRegistry>>;
  readonly defaultChainId?: ArcChainId;
  readonly institutionalKybApproved?: boolean;
  readonly allowInstitutionalPrincipalFlow?: boolean;
  readonly now?: () => Date;
}

export function createStableFxProvider(config: StableFxProviderConfig = {}): FxExecutionProvider {
  const defaultChainId: ArcChainId = config.defaultChainId ?? 5042002;
  const nowFn = config.now ?? (() => new Date());
  const client =
    config.client ??
    createStableFxClient({
      ...config.clientConfig,
      defaultChainId: config.clientConfig?.defaultChainId ?? defaultChainId,
      now: nowFn,
    });
  const quoteCache = new Map<string, FxQuoteResult>();

  function checkBondedModePolicy(input: {
    readonly walletMode?: FxWalletMode;
    readonly institutionalPrincipalAuthorized?: boolean;
  }): FxProviderFailure | null {
    if (config.institutionalKybApproved !== true) {
      return {
        ok: false,
        providerId: 'stablefx',
        code: 'KYB_REQUIRED',
        providerUnavailable: false,
        message:
          'Circle StableFX requires approved institutional KYB and is denied by default in bonded mode.',
      };
    }
    const walletMode = input.walletMode ?? 'customer_owned';
    const principalAuthorized =
      input.institutionalPrincipalAuthorized === true ||
      config.allowInstitutionalPrincipalFlow === true;
    if (walletMode !== 'institutional_principal' || !principalAuthorized) {
      return {
        ok: false,
        providerId: 'stablefx',
        code: 'BONDED_MODE_DENIED',
        providerUnavailable: false,
        message:
          'Circle StableFX does not support direct customer-owned wallet settlement without explicit institutional principal authorization.',
      };
    }
    return null;
  }

  return {
    id: 'stablefx',
    label: 'Circle StableFX Institutional RFQ',
    executionMode: 'institutional_rfq',
    requiresInstitutionalKyb: true,
    supportsCustomerOwnedWallet: false,

    async listPairs(chainId) {
      const registry = resolveRegistryForChain(chainId, config.registries, nowFn);
      return registry.pairs.filter(
        (pair) => isStableFxAsset(pair.fromAsset) && isStableFxAsset(pair.toAsset)
      );
    },

    async quote(req) {
      const denied = checkBondedModePolicy(req);
      if (denied) return denied;

      const chainId = req.chainId ?? defaultChainId;
      const registry = resolveRegistryForChain(chainId, config.registries, nowFn);
      const fromSymbol = req.fromAsset.trim().toUpperCase();
      const toSymbol = req.toAsset.trim().toUpperCase();
      const pair = findSupportedFxPair(registry, fromSymbol, toSymbol);
      if (!pair || !isStableFxAsset(fromSymbol) || !isStableFxAsset(toSymbol)) {
        return {
          ok: false,
          providerId: 'stablefx',
          code: 'UNSUPPORTED_PAIR',
          providerUnavailable: false,
          message: `StableFX does not support pair ${fromSymbol}/${toSymbol} on chain ${chainId}.`,
        };
      }

      const fromAmountNum = parsePositiveAmount(req.fromAmount);
      if (fromAmountNum === null) {
        return {
          ok: false,
          providerId: 'stablefx',
          code: 'INVALID_AMOUNT',
          providerUnavailable: false,
          message: `Invalid fromAmount "${req.fromAmount}".`,
        };
      }

      const fromAssetEntry = registry.assets[fromSymbol];
      const toAssetEntry = registry.assets[toSymbol];
      if (!fromAssetEntry || !toAssetEntry) {
        return {
          ok: false,
          providerId: 'stablefx',
          code: 'UNSUPPORTED_PAIR',
          providerUnavailable: false,
          message: `Asset metadata missing for ${fromSymbol}/${toSymbol} on chain ${chainId}.`,
        };
      }

      try {
        const rawQuote = await client.quote({
          fromAsset: fromSymbol,
          toAsset: toSymbol,
          fromAmount: req.fromAmount,
          chainId,
          tenor: req.tenor,
          spreadBps: req.spreadBps,
        });
        const maxSlippageBps = req.maxSlippageBps ?? 50;
        const minReceiveAmount = computeMinReceiveAmount(
          rawQuote.toAmount,
          maxSlippageBps,
          toAssetEntry.decimals
        );
        const quote: FxQuoteResult = {
          quoteId: rawQuote.quoteId,
          providerId: 'stablefx',
          executionMode: 'institutional_rfq',
          simulated: rawQuote.mock,
          mock: rawQuote.mock,
          chainId: rawQuote.chainId,
          settlementNetwork: rawQuote.settlementNetwork,
          fromAsset: rawQuote.fromAsset,
          toAsset: rawQuote.toAsset,
          fromAssetAddress: fromAssetEntry.address,
          toAssetAddress: toAssetEntry.address,
          fromAmount: rawQuote.fromAmount,
          toAmount: rawQuote.toAmount,
          minReceiveAmount,
          maxSlippageBps,
          rate: rawQuote.rate,
          executionFeeAmount: rawQuote.feeAmount,
          bridgeFeeAmount: '0.00',
          feeAmount: rawQuote.feeAmount,
          feeAsset: rawQuote.feeAsset,
          expiresAt: rawQuote.expiresAt,
        };
        quoteCache.set(quote.quoteId, quote);
        return { ok: true, quote };
      } catch (err) {
        return {
          ok: false,
          providerId: 'stablefx',
          code: 'UPSTREAM_ERROR',
          providerUnavailable: true,
          message: err instanceof Error ? err.message : String(err),
        };
      }
    },

    async execute(req) {
      const denied = checkBondedModePolicy(req);
      if (denied) return denied;

      const knownQuote = req.expectedQuote ?? quoteCache.get(req.quoteId);
      if (knownQuote && nowFn().getTime() > Date.parse(knownQuote.expiresAt)) {
        return {
          ok: false,
          providerId: 'stablefx',
          code: 'QUOTE_EXPIRED',
          providerUnavailable: false,
          message: `Quote ${req.quoteId} expired at ${knownQuote.expiresAt}.`,
        };
      }

      try {
        const trade = await client.execute({
          quoteId: req.quoteId,
          idempotencyKey: req.idempotencyKey,
          recipientAddress: req.recipientAddress,
        });
        const effectiveMin = req.minReceiveAmount ?? knownQuote?.minReceiveAmount;
        const receivedAmount = knownQuote?.toAmount;
        if (
          effectiveMin &&
          receivedAmount &&
          compareDecimalStrings(receivedAmount, effectiveMin) < 0
        ) {
          return {
            ok: false,
            providerId: 'stablefx',
            code: 'SLIPPAGE_EXCEEDED',
            providerUnavailable: false,
            message: `Received amount ${receivedAmount} is below minReceiveAmount ${effectiveMin}.`,
          };
        }

        return {
          ok: true,
          trade: {
            tradeId: trade.tradeId,
            quoteId: trade.quoteId,
            providerId: 'stablefx',
            executionMode: 'institutional_rfq',
            simulated: trade.mock,
            mock: trade.mock,
            status: trade.status,
            chainId: trade.chainId,
            fromAsset: knownQuote?.fromAsset,
            toAsset: knownQuote?.toAsset,
            fromAmount: knownQuote?.fromAmount,
            receivedAmount,
            minReceiveAmount: effectiveMin,
            settlementTxHash: trade.settlementTxHash,
          },
        };
      } catch (err) {
        return {
          ok: false,
          providerId: 'stablefx',
          code: 'UPSTREAM_ERROR',
          providerUnavailable: true,
          message: err instanceof Error ? err.message : String(err),
        };
      }
    },
  };
}

const DexQuoteResponseSchema = z.object({
  quoteId: z.string().min(1),
  toAmount: z.string().regex(POSITIVE_DECIMAL_RE),
  minAmountOut: z.string().regex(POSITIVE_DECIMAL_RE).optional(),
  rate: z.string().regex(POSITIVE_DECIMAL_RE).optional(),
  feeAmount: z.string().regex(POSITIVE_DECIMAL_RE).optional(),
  expiresAt: z.string().min(1).optional(),
});

const DexSwapResponseSchema = z.object({
  tradeId: z.string().min(1),
  status: z.enum(['pending', 'settled', 'failed']).default('settled'),
  amountOut: z.string().regex(POSITIVE_DECIMAL_RE),
  txHash: z.string().min(1).optional(),
});

export interface ArcDexProviderConfig {
  readonly dexApiUrl?: string;
  readonly apiKey?: string;
  readonly fetchImpl?: typeof fetch;
  readonly registries?: Partial<Record<ArcChainId, ArcFxChainRegistry>>;
  readonly defaultChainId?: ArcChainId;
  readonly now?: () => Date;
}

export function createArcDexProvider(config: ArcDexProviderConfig = {}): FxExecutionProvider {
  const defaultChainId: ArcChainId = config.defaultChainId ?? 5042002;
  const nowFn = config.now ?? (() => new Date());
  const fetchFn =
    config.fetchImpl ?? (((input, init) => globalThis.fetch(input, init)) as typeof fetch);
  const dexApiUrl = config.dexApiUrl?.trim().replace(/\/+$/, '');
  const quoteCache = new Map<string, FxQuoteResult>();

  return {
    id: 'arc-dex',
    label: 'Arc Permissionless DEX',
    executionMode: 'permissionless_dex',
    requiresInstitutionalKyb: false,
    supportsCustomerOwnedWallet: true,

    async listPairs(chainId) {
      const registry = resolveRegistryForChain(chainId, config.registries, nowFn);
      return registry.pairs;
    },

    async quote(req) {
      if (!dexApiUrl) return arcDexUnavailable();

      const chainId = req.chainId ?? defaultChainId;
      const registry = resolveRegistryForChain(chainId, config.registries, nowFn);
      const fromSymbol = req.fromAsset.trim().toUpperCase();
      const toSymbol = req.toAsset.trim().toUpperCase();
      const pair = findSupportedFxPair(registry, fromSymbol, toSymbol);
      const fromAssetEntry = registry.assets[fromSymbol];
      const toAssetEntry = registry.assets[toSymbol];
      if (!pair || !fromAssetEntry || !toAssetEntry) {
        return {
          ok: false,
          providerId: 'arc-dex',
          code: 'UNSUPPORTED_PAIR',
          providerUnavailable: false,
          message: `Arc DEX does not support pair ${fromSymbol}/${toSymbol} on chain ${chainId}.`,
        };
      }

      const fromAmountNum = parsePositiveAmount(req.fromAmount);
      if (fromAmountNum === null) {
        return {
          ok: false,
          providerId: 'arc-dex',
          code: 'INVALID_AMOUNT',
          providerUnavailable: false,
          message: `Invalid fromAmount "${req.fromAmount}".`,
        };
      }

      const maxSlippageBps = req.maxSlippageBps ?? 50;
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        accept: 'application/json',
      };
      if (config.apiKey) {
        headers['authorization'] = `Bearer ${config.apiKey}`;
      }

      try {
        const response = await fetchFn(`${dexApiUrl}/quote`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            chainId,
            fromAsset: fromSymbol,
            toAsset: toSymbol,
            fromTokenAddress: fromAssetEntry.address,
            toTokenAddress: toAssetEntry.address,
            fromAmount: req.fromAmount,
            maxSlippageBps,
          }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) {
          return {
            ok: false,
            providerId: 'arc-dex',
            code: 'UPSTREAM_ERROR',
            providerUnavailable: true,
            message: `Arc DEX quote failed with HTTP ${response.status}.`,
          };
        }

        const rawJson: unknown = await response.json();
        const parsed = DexQuoteResponseSchema.safeParse(rawJson);
        if (!parsed.success) {
          return {
            ok: false,
            providerId: 'arc-dex',
            code: 'UPSTREAM_ERROR',
            providerUnavailable: true,
            message: `Invalid Arc DEX quote payload: ${parsed.error.message}`,
          };
        }

        const enforcedMinOut = computeMinReceiveAmount(
          parsed.data.toAmount,
          maxSlippageBps,
          toAssetEntry.decimals
        );
        const minReceiveAmount =
          parsed.data.minAmountOut &&
          compareDecimalStrings(parsed.data.minAmountOut, enforcedMinOut) >= 0
            ? parsed.data.minAmountOut
            : enforcedMinOut;

        if (compareDecimalStrings(parsed.data.toAmount, minReceiveAmount) < 0) {
          return {
            ok: false,
            providerId: 'arc-dex',
            code: 'SLIPPAGE_EXCEEDED',
            providerUnavailable: false,
            message: `Arc DEX quoted ${parsed.data.toAmount}, below minAmountOut ${minReceiveAmount}.`,
          };
        }

        const computedRate =
          parsed.data.rate ?? (Number.parseFloat(parsed.data.toAmount) / fromAmountNum).toFixed(6);
        const feeAmount = parsed.data.feeAmount ?? '0.00';
        const quote: FxQuoteResult = {
          quoteId: parsed.data.quoteId.startsWith('sfx_q_')
            ? parsed.data.quoteId
            : `sfx_q_dex_${parsed.data.quoteId}`,
          providerId: 'arc-dex',
          executionMode: 'permissionless_dex',
          simulated: false,
          mock: false,
          chainId,
          settlementNetwork: chainId === 5042 ? 'arc-mainnet' : 'arc-testnet',
          fromAsset: fromSymbol,
          toAsset: toSymbol,
          fromAssetAddress: fromAssetEntry.address,
          toAssetAddress: toAssetEntry.address,
          fromAmount: req.fromAmount,
          toAmount: parsed.data.toAmount,
          minReceiveAmount,
          maxSlippageBps,
          rate: computedRate,
          executionFeeAmount: feeAmount,
          bridgeFeeAmount: '0.00',
          feeAmount,
          feeAsset: fromSymbol,
          expiresAt: parsed.data.expiresAt ?? new Date(nowFn().getTime() + 60_000).toISOString(),
        };
        quoteCache.set(quote.quoteId, quote);
        return { ok: true, quote };
      } catch (err) {
        return {
          ok: false,
          providerId: 'arc-dex',
          code: 'UPSTREAM_ERROR',
          providerUnavailable: true,
          message: err instanceof Error ? err.message : String(err),
        };
      }
    },

    async execute(req) {
      if (!dexApiUrl) return arcDexUnavailable();

      const knownQuote = req.expectedQuote ?? quoteCache.get(req.quoteId);
      if (knownQuote && nowFn().getTime() > Date.parse(knownQuote.expiresAt)) {
        return {
          ok: false,
          providerId: 'arc-dex',
          code: 'QUOTE_EXPIRED',
          providerUnavailable: false,
          message: `Arc DEX quote ${req.quoteId} expired at ${knownQuote.expiresAt}.`,
        };
      }

      const minAmountOut = req.minReceiveAmount ?? knownQuote?.minReceiveAmount;
      if (!minAmountOut) {
        return {
          ok: false,
          providerId: 'arc-dex',
          code: 'QUOTE_NOT_FOUND',
          providerUnavailable: false,
          message: 'Arc DEX swap requires minAmountOut from a valid quote.',
        };
      }

      if (req.recipientAddress) {
        const validRecipient = validateArcContractAddress(req.recipientAddress);
        if (!validRecipient.ok) {
          return {
            ok: false,
            providerId: 'arc-dex',
            code: 'INVALID_AMOUNT',
            providerUnavailable: false,
            message: validRecipient.reason,
          };
        }
      }

      const headers: Record<string, string> = {
        'content-type': 'application/json',
        accept: 'application/json',
      };
      if (config.apiKey) {
        headers['authorization'] = `Bearer ${config.apiKey}`;
      }

      try {
        const response = await fetchFn(`${dexApiUrl}/swap`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            quoteId: req.quoteId,
            idempotencyKey: req.idempotencyKey,
            minAmountOut,
            recipientAddress: req.recipientAddress,
            chainId: knownQuote?.chainId ?? defaultChainId,
          }),
          signal: AbortSignal.timeout(15_000),
        });
        if (!response.ok) {
          return {
            ok: false,
            providerId: 'arc-dex',
            code: 'UPSTREAM_ERROR',
            providerUnavailable: true,
            message: `Arc DEX swap failed with HTTP ${response.status}.`,
          };
        }

        const rawJson: unknown = await response.json();
        const parsed = DexSwapResponseSchema.safeParse(rawJson);
        if (!parsed.success) {
          return {
            ok: false,
            providerId: 'arc-dex',
            code: 'UPSTREAM_ERROR',
            providerUnavailable: true,
            message: `Invalid Arc DEX swap payload: ${parsed.error.message}`,
          };
        }

        if (compareDecimalStrings(parsed.data.amountOut, minAmountOut) < 0) {
          return {
            ok: false,
            providerId: 'arc-dex',
            code: 'SLIPPAGE_EXCEEDED',
            providerUnavailable: false,
            message: `Arc DEX output ${parsed.data.amountOut} fell below minAmountOut ${minAmountOut}.`,
          };
        }

        return {
          ok: true,
          trade: {
            tradeId: parsed.data.tradeId,
            quoteId: req.quoteId,
            providerId: 'arc-dex',
            executionMode: 'permissionless_dex',
            simulated: false,
            mock: false,
            status: parsed.data.status,
            chainId: knownQuote?.chainId ?? defaultChainId,
            fromAsset: knownQuote?.fromAsset,
            toAsset: knownQuote?.toAsset,
            fromAmount: knownQuote?.fromAmount,
            receivedAmount: parsed.data.amountOut,
            minReceiveAmount: minAmountOut,
            settlementTxHash: parsed.data.txHash,
          },
        };
      } catch (err) {
        return {
          ok: false,
          providerId: 'arc-dex',
          code: 'UPSTREAM_ERROR',
          providerUnavailable: true,
          message: err instanceof Error ? err.message : String(err),
        };
      }
    },
  };
}

export const DEFAULT_LIFI_API_URL = 'https://li.quest/v1';
export const DEFAULT_LIFI_INTEGRATOR = 'pasillo-stellar-arc';
export const DEFAULT_LIFI_FROM_ADDRESS: EvmAddress = '0xffd5a2b49c784341d0e4f083c2f771ce4ddda3e1';

const DIGITS_RE = /^\d+$/;
const EVM_HEX_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const HEX_DATA_RE = /^0x[0-9a-fA-F]*$/;

const LiFiTransactionRequestSchema = z.object({
  to: z.string().regex(EVM_HEX_ADDRESS_RE),
  data: z.string().regex(HEX_DATA_RE),
  value: z.string().min(1).optional(),
  from: z.string().regex(EVM_HEX_ADDRESS_RE).optional(),
  chainId: z.number().int().positive().optional(),
  gasPrice: z.string().min(1).optional(),
  gasLimit: z.string().min(1).optional(),
});

const LiFiFeeCostSchema = z.object({
  name: z.string().optional(),
  amount: z.string().regex(DIGITS_RE).optional(),
  amountUSD: z.string().optional(),
  token: z
    .object({
      address: z.string().optional(),
      symbol: z.string().optional(),
      decimals: z.number().int().min(0).max(36).optional(),
    })
    .optional(),
});

const LiFiQuoteResponseSchema = z.object({
  id: z.string().min(1),
  tool: z.string().min(1),
  action: z.object({
    fromAmount: z.string().regex(DIGITS_RE),
    fromChainId: z.number().int().positive().optional(),
    toChainId: z.number().int().positive().optional(),
  }),
  estimate: z.object({
    toAmount: z.string().regex(DIGITS_RE),
    toAmountMin: z.string().regex(DIGITS_RE),
    approvalAddress: z.string().regex(EVM_HEX_ADDRESS_RE).optional(),
    feeCosts: z.array(LiFiFeeCostSchema).optional(),
  }),
  transactionRequest: LiFiTransactionRequestSchema.optional(),
});

export interface LiFiTransactionRequest {
  readonly to: EvmAddress;
  readonly data: `0x${string}`;
  readonly value?: string;
  readonly from?: EvmAddress;
  readonly chainId?: number;
  readonly gasPrice?: string;
  readonly gasLimit?: string;
}

export interface LiFiExecutionContext {
  readonly quote: FxQuoteResult;
  readonly idempotencyKey: string;
  readonly recipientAddress?: EvmAddress;
}

export interface LiFiSubmitTransactionResult {
  readonly txHash: string;
  readonly status?: 'pending' | 'settled' | 'failed';
  readonly receivedAmount?: string;
}

export interface LiFiFxProviderConfig {
  readonly apiUrl?: string;
  readonly apiKey?: string;
  readonly integrator?: string;
  readonly enabled?: boolean;
  readonly registries?: Partial<Record<ArcChainId, ArcFxChainRegistry>>;
  readonly defaultChainId?: ArcChainId;
  readonly defaultFromAddress?: EvmAddress;
  readonly quoteTtlMs?: number;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => Date;
  readonly submitTransaction?: (
    transactionRequest: LiFiTransactionRequest,
    context: LiFiExecutionContext
  ) => Promise<LiFiSubmitTransactionResult>;
  readonly allowQuotedExecutionFallback?: boolean;
}

function pow10BigInt(exponent: number): bigint {
  return 10n ** BigInt(exponent);
}

function decimalToMinorUnits(raw: string, decimals: number): bigint | null {
  const trimmed = raw.trim();
  if (!POSITIVE_DECIMAL_RE.test(trimmed)) return null;
  const [wholePart = '0', rawFrac = ''] = trimmed.split('.');
  const trimmedFrac = rawFrac.replace(/0+$/, '');
  if (trimmedFrac.length > decimals) return null;
  const paddedFrac = trimmedFrac.padEnd(decimals, '0');
  const scaled = BigInt(wholePart) * pow10BigInt(decimals) + BigInt(paddedFrac || '0');
  return scaled > 0n ? scaled : null;
}

function minorUnitsToDecimal(rawMinor: string, decimals: number): string {
  const value = BigInt(rawMinor);
  if (decimals <= 0) return value.toString();
  const factor = pow10BigInt(decimals);
  const whole = value / factor;
  const remainder = value % factor;
  const fullFrac = remainder.toString().padStart(decimals, '0').slice(0, 18);
  const stripped = fullFrac.replace(/0+$/, '');
  const minDigits = Math.min(2, decimals);
  const frac = stripped.length >= minDigits ? stripped : fullFrac.slice(0, minDigits);
  return `${whole.toString()}.${frac}`;
}

function computeRateDecimal(
  fromMinor: bigint,
  fromDecimals: number,
  toMinor: bigint,
  toDecimals: number
): string {
  const numerator = toMinor * pow10BigInt(fromDecimals + 6);
  const denominator = fromMinor * pow10BigInt(toDecimals);
  const scaled = denominator > 0n ? numerator / denominator : 0n;
  const whole = scaled / 1_000_000n;
  const frac = (scaled % 1_000_000n).toString().padStart(6, '0');
  return `${whole.toString()}.${frac}`;
}

function extractErrorMessageFromBody(body: unknown, fallback: string): string {
  if (
    body &&
    typeof body === 'object' &&
    'message' in body &&
    typeof body.message === 'string' &&
    body.message.trim().length > 0
  ) {
    return body.message.trim();
  }
  return fallback;
}

interface CachedLiFiQuote {
  readonly quote: FxQuoteResult;
  readonly transactionRequest?: LiFiTransactionRequest;
}

export function createLiFiFxProvider(config: LiFiFxProviderConfig = {}): FxExecutionProvider {
  const defaultChainId: ArcChainId = config.defaultChainId ?? 5042002;
  const nowFn = config.now ?? (() => new Date());
  const fetchFn =
    config.fetchImpl ?? (((input, init) => globalThis.fetch(input, init)) as typeof fetch);
  const apiUrl = (config.apiUrl?.trim() || DEFAULT_LIFI_API_URL).replace(/\/+$/, '');
  const integrator = config.integrator?.trim() || DEFAULT_LIFI_INTEGRATOR;
  const defaultFromAddress = config.defaultFromAddress ?? DEFAULT_LIFI_FROM_ADDRESS;
  const quoteTtlMs = config.quoteTtlMs ?? 60_000;
  const quoteCache = new Map<string, CachedLiFiQuote>();
  const idempotentTrades = new Map<string, FxTradeResult>();

  return {
    id: 'lifi',
    label: 'LI.FI Arc DEX Aggregator',
    executionMode: 'permissionless_dex',
    requiresInstitutionalKyb: false,
    supportsCustomerOwnedWallet: true,

    async listPairs(chainId) {
      const registry = resolveRegistryForChain(chainId, config.registries, nowFn);
      return registry.pairs;
    },

    async quote(req) {
      if (config.enabled === false) {
        return {
          ok: false,
          providerId: 'lifi',
          code: 'PROVIDER_UNAVAILABLE',
          providerUnavailable: true,
          message: 'LI.FI provider is disabled by configuration.',
        };
      }

      const chainId = req.chainId ?? defaultChainId;
      const registry = resolveRegistryForChain(chainId, config.registries, nowFn);
      const fromSymbol = req.fromAsset.trim().toUpperCase();
      const toSymbol = req.toAsset.trim().toUpperCase();
      const pair = findSupportedFxPair(registry, fromSymbol, toSymbol);
      const fromAssetEntry = registry.assets[fromSymbol];
      const toAssetEntry = registry.assets[toSymbol];
      if (!pair || !fromAssetEntry || !toAssetEntry) {
        return {
          ok: false,
          providerId: 'lifi',
          code: 'UNSUPPORTED_PAIR',
          providerUnavailable: false,
          message: `LI.FI does not support pair ${fromSymbol}/${toSymbol} on chain ${chainId}.`,
        };
      }

      const rawFromAmount = decimalToMinorUnits(req.fromAmount, fromAssetEntry.decimals);
      if (rawFromAmount === null) {
        return {
          ok: false,
          providerId: 'lifi',
          code: 'INVALID_AMOUNT',
          providerUnavailable: false,
          message: `Invalid fromAmount "${req.fromAmount}" for ${fromSymbol} (${fromAssetEntry.decimals} decimals).`,
        };
      }

      const maxSlippageBps = req.maxSlippageBps ?? 50;
      if (maxSlippageBps < 0 || maxSlippageBps > 10_000) {
        return {
          ok: false,
          providerId: 'lifi',
          code: 'INVALID_AMOUNT',
          providerUnavailable: false,
          message: `Invalid maxSlippageBps "${maxSlippageBps}".`,
        };
      }

      const fromAddressCandidate = req.fromAddress ?? defaultFromAddress;
      const validFromAddress = validateArcContractAddress(fromAddressCandidate);
      if (!validFromAddress.ok) {
        return {
          ok: false,
          providerId: 'lifi',
          code: 'INVALID_AMOUNT',
          providerUnavailable: false,
          message: validFromAddress.reason,
        };
      }

      const slippageDecimal = (maxSlippageBps / 10_000).toString();
      const query = new URLSearchParams({
        fromChain: String(chainId),
        toChain: String(chainId),
        fromToken: fromAssetEntry.address,
        toToken: toAssetEntry.address,
        fromAmount: rawFromAmount.toString(),
        fromAddress: validFromAddress.address,
        slippage: slippageDecimal,
        integrator,
      });

      const headers: Record<string, string> = {
        accept: 'application/json',
      };
      const apiKey = config.apiKey?.trim();
      if (apiKey) {
        headers['x-lifi-api-key'] = apiKey;
      }

      try {
        const response = await fetchFn(`${apiUrl}/quote?${query.toString()}`, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(10_000),
        });

        if (response.status === 400 || response.status === 404) {
          const errBody: unknown = await response.json().catch(() => null);
          return {
            ok: false,
            providerId: 'lifi',
            code: 'PROVIDER_UNAVAILABLE',
            providerUnavailable: true,
            message: extractErrorMessageFromBody(
              errBody,
              `LI.FI has no available quote for ${fromSymbol}/${toSymbol} on chain ${chainId} (HTTP ${response.status}).`
            ),
          };
        }

        if (!response.ok) {
          const errBody: unknown = await response.json().catch(() => null);
          return {
            ok: false,
            providerId: 'lifi',
            code: 'UPSTREAM_ERROR',
            providerUnavailable: true,
            message: extractErrorMessageFromBody(
              errBody,
              `LI.FI quote failed with HTTP ${response.status}.`
            ),
          };
        }

        const rawJson: unknown = await response.json();
        const parsed = LiFiQuoteResponseSchema.safeParse(rawJson);
        if (!parsed.success) {
          return {
            ok: false,
            providerId: 'lifi',
            code: 'UPSTREAM_ERROR',
            providerUnavailable: true,
            message: `Invalid LI.FI quote payload: ${parsed.error.message}`,
          };
        }

        if (
          (parsed.data.action.fromChainId !== undefined &&
            parsed.data.action.fromChainId !== chainId) ||
          (parsed.data.action.toChainId !== undefined && parsed.data.action.toChainId !== chainId)
        ) {
          return {
            ok: false,
            providerId: 'lifi',
            code: 'UPSTREAM_ERROR',
            providerUnavailable: true,
            message: `LI.FI returned mismatched chain IDs for requested chain ${chainId}.`,
          };
        }

        const toAmountRaw = BigInt(parsed.data.estimate.toAmount);
        const toAmountMinRaw = BigInt(parsed.data.estimate.toAmountMin);
        if (toAmountRaw <= 0n || toAmountMinRaw <= 0n || toAmountMinRaw > toAmountRaw) {
          return {
            ok: false,
            providerId: 'lifi',
            code: 'UPSTREAM_ERROR',
            providerUnavailable: true,
            message: 'LI.FI returned invalid zero or inconsistent output amounts.',
          };
        }

        const enforcedMinRaw = (toAmountRaw * BigInt(10_000 - maxSlippageBps)) / 10_000n;
        const toAmount = minorUnitsToDecimal(toAmountRaw.toString(), toAssetEntry.decimals);
        const minReceiveAmount = minorUnitsToDecimal(
          toAmountMinRaw.toString(),
          toAssetEntry.decimals
        );
        if (toAmountMinRaw < enforcedMinRaw) {
          const enforcedDecimal = minorUnitsToDecimal(
            enforcedMinRaw.toString(),
            toAssetEntry.decimals
          );
          return {
            ok: false,
            providerId: 'lifi',
            code: 'SLIPPAGE_EXCEEDED',
            providerUnavailable: false,
            message: `LI.FI minReceiveAmount ${minReceiveAmount} ${toSymbol} falls below maxSlippageBps floor ${enforcedDecimal}.`,
          };
        }

        let transactionRequest: LiFiTransactionRequest | undefined;
        if (parsed.data.transactionRequest) {
          const validTo = validateArcContractAddress(parsed.data.transactionRequest.to);
          if (!validTo.ok) {
            return {
              ok: false,
              providerId: 'lifi',
              code: 'UPSTREAM_ERROR',
              providerUnavailable: true,
              message: `LI.FI transactionRequest.to rejected: ${validTo.reason}`,
            };
          }
          transactionRequest = {
            to: validTo.address,
            data: parsed.data.transactionRequest.data as `0x${string}`,
            ...(parsed.data.transactionRequest.value !== undefined
              ? { value: parsed.data.transactionRequest.value }
              : {}),
            ...(parsed.data.transactionRequest.from !== undefined
              ? { from: parsed.data.transactionRequest.from as EvmAddress }
              : {}),
            ...(parsed.data.transactionRequest.chainId !== undefined
              ? { chainId: parsed.data.transactionRequest.chainId }
              : {}),
            ...(parsed.data.transactionRequest.gasPrice !== undefined
              ? { gasPrice: parsed.data.transactionRequest.gasPrice }
              : {}),
            ...(parsed.data.transactionRequest.gasLimit !== undefined
              ? { gasLimit: parsed.data.transactionRequest.gasLimit }
              : {}),
          };
        }

        let totalFeeRaw = 0n;
        for (const fee of parsed.data.estimate.feeCosts ?? []) {
          if (!fee.amount) continue;
          const feeSymbol = fee.token?.symbol?.trim().toUpperCase();
          const feeAddress = fee.token?.address?.trim().toLowerCase();
          if (feeSymbol === fromSymbol || feeAddress === fromAssetEntry.address.toLowerCase()) {
            totalFeeRaw += BigInt(fee.amount);
          }
        }
        const executionFeeAmount =
          totalFeeRaw > 0n
            ? minorUnitsToDecimal(totalFeeRaw.toString(), fromAssetEntry.decimals)
            : '0.00';

        const effectiveFromRaw = BigInt(parsed.data.action.fromAmount);
        const normalizedFromRaw = effectiveFromRaw > 0n ? effectiveFromRaw : rawFromAmount;
        const rate = computeRateDecimal(
          normalizedFromRaw,
          fromAssetEntry.decimals,
          toAmountRaw,
          toAssetEntry.decimals
        );

        const quoteId = parsed.data.id.startsWith('sfx_q_')
          ? parsed.data.id.slice(0, 120)
          : `sfx_q_lifi_${parsed.data.id.slice(0, 100)}`;

        const quote: FxQuoteResult = {
          quoteId,
          providerId: 'lifi',
          executionMode: 'permissionless_dex',
          simulated: false,
          mock: false,
          chainId,
          settlementNetwork: chainId === 5042 ? 'arc-mainnet' : 'arc-testnet',
          fromAsset: fromSymbol,
          toAsset: toSymbol,
          fromAssetAddress: fromAssetEntry.address,
          toAssetAddress: toAssetEntry.address,
          fromAmount: minorUnitsToDecimal(normalizedFromRaw.toString(), fromAssetEntry.decimals),
          toAmount,
          minReceiveAmount,
          maxSlippageBps,
          rate,
          executionFeeAmount,
          bridgeFeeAmount: '0.00',
          feeAmount: executionFeeAmount,
          feeAsset: fromSymbol,
          expiresAt: new Date(nowFn().getTime() + quoteTtlMs).toISOString(),
          metadata: {
            tool: parsed.data.tool,
            transactionRequestPresent: Boolean(transactionRequest),
            ...(parsed.data.estimate.approvalAddress
              ? { approvalAddress: parsed.data.estimate.approvalAddress }
              : {}),
          },
        };
        quoteCache.set(quote.quoteId, { quote, transactionRequest });
        return { ok: true, quote };
      } catch (err) {
        return {
          ok: false,
          providerId: 'lifi',
          code: 'UPSTREAM_ERROR',
          providerUnavailable: true,
          message: err instanceof Error ? err.message : String(err),
        };
      }
    },

    async execute(req) {
      const cachedTrade = idempotentTrades.get(req.idempotencyKey);
      if (cachedTrade) {
        return { ok: true, trade: cachedTrade };
      }

      const cachedEntry = quoteCache.get(req.quoteId);
      const knownQuote = cachedEntry?.quote ?? req.expectedQuote;
      if (!knownQuote) {
        return {
          ok: false,
          providerId: 'lifi',
          code: 'QUOTE_NOT_FOUND',
          providerUnavailable: false,
          message: `LI.FI quote "${req.quoteId}" was not found.`,
        };
      }

      if (nowFn().getTime() > Date.parse(knownQuote.expiresAt)) {
        return {
          ok: false,
          providerId: 'lifi',
          code: 'QUOTE_EXPIRED',
          providerUnavailable: false,
          message: `LI.FI quote ${req.quoteId} expired at ${knownQuote.expiresAt}.`,
        };
      }

      if (req.recipientAddress) {
        const validRecipient = validateArcContractAddress(req.recipientAddress);
        if (!validRecipient.ok) {
          return {
            ok: false,
            providerId: 'lifi',
            code: 'INVALID_AMOUNT',
            providerUnavailable: false,
            message: validRecipient.reason,
          };
        }
      }

      const effectiveMin = req.minReceiveAmount ?? knownQuote.minReceiveAmount;
      if (compareDecimalStrings(knownQuote.toAmount, effectiveMin) < 0) {
        return {
          ok: false,
          providerId: 'lifi',
          code: 'SLIPPAGE_EXCEEDED',
          providerUnavailable: false,
          message: `LI.FI quoted output ${knownQuote.toAmount} ${knownQuote.toAsset} is below minReceiveAmount ${effectiveMin}.`,
        };
      }

      if (config.submitTransaction && cachedEntry?.transactionRequest) {
        try {
          const submitted = await config.submitTransaction(cachedEntry.transactionRequest, {
            quote: knownQuote,
            idempotencyKey: req.idempotencyKey,
            recipientAddress: req.recipientAddress,
          });
          const txHash = submitted.txHash.trim();
          if (!txHash) {
            return {
              ok: false,
              providerId: 'lifi',
              code: 'UPSTREAM_ERROR',
              providerUnavailable: true,
              message: 'LI.FI submitTransaction returned an empty txHash.',
            };
          }
          const receivedAmount = submitted.receivedAmount ?? knownQuote.toAmount;
          if (compareDecimalStrings(receivedAmount, effectiveMin) < 0) {
            return {
              ok: false,
              providerId: 'lifi',
              code: 'SLIPPAGE_EXCEEDED',
              providerUnavailable: false,
              message: `LI.FI executed output ${receivedAmount} ${knownQuote.toAsset} fell below minReceiveAmount ${effectiveMin}.`,
            };
          }
          const suffix = crypto.randomUUID().replace(/-/g, '').slice(0, 14);
          const trade: FxTradeResult = {
            tradeId: `sfx_t_lifi_${suffix}`,
            quoteId: req.quoteId,
            providerId: 'lifi',
            executionMode: 'permissionless_dex',
            simulated: false,
            mock: false,
            status: submitted.status ?? 'settled',
            chainId: knownQuote.chainId,
            fromAsset: knownQuote.fromAsset,
            toAsset: knownQuote.toAsset,
            fromAmount: knownQuote.fromAmount,
            receivedAmount,
            minReceiveAmount: effectiveMin,
            settlementTxHash: txHash,
          };
          idempotentTrades.set(req.idempotencyKey, trade);
          return { ok: true, trade };
        } catch (err) {
          return {
            ok: false,
            providerId: 'lifi',
            code: 'UPSTREAM_ERROR',
            providerUnavailable: true,
            message: err instanceof Error ? err.message : String(err),
          };
        }
      }

      if (config.allowQuotedExecutionFallback === false) {
        return {
          ok: false,
          providerId: 'lifi',
          code: 'PROVIDER_UNAVAILABLE',
          providerUnavailable: true,
          message:
            'LI.FI on-chain execution requires a configured submitTransaction signer and cached transactionRequest.',
        };
      }

      const suffix = crypto.randomUUID().replace(/-/g, '').slice(0, 14);
      const trade: FxTradeResult = {
        tradeId: `sfx_t_lifi_${suffix}`,
        quoteId: req.quoteId,
        providerId: 'lifi',
        executionMode: 'simulated_rfq',
        simulated: true,
        mock: false,
        status: 'settled',
        chainId: knownQuote.chainId,
        fromAsset: knownQuote.fromAsset,
        toAsset: knownQuote.toAsset,
        fromAmount: knownQuote.fromAmount,
        receivedAmount: knownQuote.toAmount,
        minReceiveAmount: effectiveMin,
      };
      idempotentTrades.set(req.idempotencyKey, trade);
      return { ok: true, trade };
    },
  };
}

export interface SimulatedRfqProviderConfig {
  readonly registries?: Partial<Record<ArcChainId, ArcFxChainRegistry>>;
  readonly defaultChainId?: ArcChainId;
  readonly defaultSpreadBps?: number;
  readonly defaultBridgeFeeUsd?: number;
  readonly quoteTtlMs?: number;
  readonly executionSlippageBps?: number;
  readonly now?: () => Date;
}

export function createSimulatedRfqProvider(
  config: SimulatedRfqProviderConfig = {}
): FxExecutionProvider {
  const defaultChainId: ArcChainId = config.defaultChainId ?? 5042002;
  const nowFn = config.now ?? (() => new Date());
  const defaultSpreadBps = config.defaultSpreadBps ?? 15;
  const defaultBridgeFeeUsd = config.defaultBridgeFeeUsd ?? 0;
  const quoteTtlMs = config.quoteTtlMs ?? 60_000;
  const quoteCache = new Map<string, FxQuoteResult>();
  const idempotentTrades = new Map<string, FxTradeResult>();

  return {
    id: 'simulated-rfq',
    label: 'Simulated Arc RFQ (Sandbox/Testnet Fallback)',
    executionMode: 'simulated_rfq',
    requiresInstitutionalKyb: false,
    supportsCustomerOwnedWallet: true,

    async listPairs(chainId) {
      const registry = resolveRegistryForChain(chainId, config.registries, nowFn);
      return registry.pairs;
    },

    async quote(req) {
      const chainId = req.chainId ?? defaultChainId;
      const registry = resolveRegistryForChain(chainId, config.registries, nowFn);
      const fromSymbol = req.fromAsset.trim().toUpperCase();
      const toSymbol = req.toAsset.trim().toUpperCase();
      const pair = findSupportedFxPair(registry, fromSymbol, toSymbol);
      const fromAssetEntry = registry.assets[fromSymbol];
      const toAssetEntry = registry.assets[toSymbol];
      if (!pair || !fromAssetEntry || !toAssetEntry) {
        return {
          ok: false,
          providerId: 'simulated-rfq',
          code: 'UNSUPPORTED_PAIR',
          providerUnavailable: false,
          message: `Pair ${fromSymbol}/${toSymbol} is not supported on Arc chain ${chainId}.`,
        };
      }

      const fromAmountNum = parsePositiveAmount(req.fromAmount);
      if (fromAmountNum === null) {
        return {
          ok: false,
          providerId: 'simulated-rfq',
          code: 'INVALID_AMOUNT',
          providerUnavailable: false,
          message: `Invalid fromAmount "${req.fromAmount}".`,
        };
      }

      const fromUsd = resolveAssetUsdReferenceRate(fromAssetEntry);
      const toUsd = resolveAssetUsdReferenceRate(toAssetEntry);
      if (fromUsd === null || toUsd === null) {
        return {
          ok: false,
          providerId: 'simulated-rfq',
          code: 'UNSUPPORTED_PAIR',
          providerUnavailable: false,
          message: `Missing USD reference rate for ${fromSymbol}/${toSymbol}.`,
        };
      }

      const spreadBps = req.spreadBps ?? defaultSpreadBps;
      const maxSlippageBps = req.maxSlippageBps ?? 50;
      const bridgeFeeUsd = req.bridgeFeeUsd ?? defaultBridgeFeeUsd;
      const bridgeFeeInFromAsset = bridgeFeeUsd > 0 ? bridgeFeeUsd / fromUsd : 0;
      const executionFeeInFromAsset = fromAmountNum * (spreadBps / 10_000);
      const totalFeeInFromAsset = executionFeeInFromAsset + bridgeFeeInFromAsset;
      const netFromAmount = fromAmountNum - totalFeeInFromAsset;
      if (netFromAmount <= 0) {
        return {
          ok: false,
          providerId: 'simulated-rfq',
          code: 'INVALID_AMOUNT',
          providerUnavailable: false,
          message: `fromAmount ${req.fromAmount} ${fromSymbol} does not cover execution and bridge fees.`,
        };
      }

      const rawRate = fromUsd / toUsd;
      const grossOut = netFromAmount * rawRate;
      const effectiveRate = grossOut / fromAmountNum;
      const toAmount = formatAssetAmount(grossOut, toAssetEntry.decimals);
      const minReceiveAmount = computeMinReceiveAmount(
        toAmount,
        maxSlippageBps,
        toAssetEntry.decimals
      );

      const quote: FxQuoteResult = {
        quoteId: `sfx_q_sim_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
        providerId: 'simulated-rfq',
        executionMode: 'simulated_rfq',
        simulated: true,
        mock: true,
        chainId,
        settlementNetwork: chainId === 5042 ? 'arc-mainnet' : 'arc-testnet',
        fromAsset: fromSymbol,
        toAsset: toSymbol,
        fromAssetAddress: fromAssetEntry.address,
        toAssetAddress: toAssetEntry.address,
        fromAmount: formatAssetAmount(fromAmountNum, fromAssetEntry.decimals),
        toAmount,
        minReceiveAmount,
        maxSlippageBps,
        rate: effectiveRate.toFixed(6),
        executionFeeAmount: formatAssetAmount(executionFeeInFromAsset, fromAssetEntry.decimals),
        bridgeFeeAmount: formatAssetAmount(bridgeFeeInFromAsset, fromAssetEntry.decimals),
        feeAmount: formatAssetAmount(totalFeeInFromAsset, fromAssetEntry.decimals),
        feeAsset: fromSymbol,
        expiresAt: new Date(nowFn().getTime() + quoteTtlMs).toISOString(),
      };
      quoteCache.set(quote.quoteId, quote);
      return { ok: true, quote };
    },

    async execute(req) {
      const cachedTrade = idempotentTrades.get(req.idempotencyKey);
      if (cachedTrade) {
        return { ok: true, trade: cachedTrade };
      }

      const knownQuote = req.expectedQuote ?? quoteCache.get(req.quoteId);
      if (knownQuote && nowFn().getTime() > Date.parse(knownQuote.expiresAt)) {
        return {
          ok: false,
          providerId: 'simulated-rfq',
          code: 'QUOTE_EXPIRED',
          providerUnavailable: false,
          message: `Simulated RFQ quote ${req.quoteId} expired at ${knownQuote.expiresAt}.`,
        };
      }

      const effectiveMin = req.minReceiveAmount ?? knownQuote?.minReceiveAmount;
      let receivedAmount = knownQuote?.toAmount;
      if (knownQuote && receivedAmount) {
        const slippageBps = config.executionSlippageBps ?? 0;
        if (slippageBps > 0) {
          const registry = resolveRegistryForChain(knownQuote.chainId, config.registries, nowFn);
          const toEntry = registry.assets[knownQuote.toAsset];
          const decimals = toEntry?.decimals ?? 6;
          const slipped = Number.parseFloat(receivedAmount) * (1 - slippageBps / 10_000);
          receivedAmount = formatAssetAmount(Math.max(0, slipped), decimals);
        }
        if (effectiveMin && compareDecimalStrings(receivedAmount, effectiveMin) < 0) {
          return {
            ok: false,
            providerId: 'simulated-rfq',
            code: 'SLIPPAGE_EXCEEDED',
            providerUnavailable: false,
            message: `Simulated RFQ received ${receivedAmount} ${knownQuote.toAsset}, below minReceiveAmount ${effectiveMin}.`,
          };
        }
      }

      const suffix = crypto.randomUUID().replace(/-/g, '');
      const trade: FxTradeResult = {
        tradeId: `sfx_t_sim_${suffix.slice(0, 14)}`,
        quoteId: req.quoteId,
        providerId: 'simulated-rfq',
        executionMode: 'simulated_rfq',
        simulated: true,
        mock: true,
        status: 'settled',
        chainId: knownQuote?.chainId ?? defaultChainId,
        fromAsset: knownQuote?.fromAsset,
        toAsset: knownQuote?.toAsset,
        fromAmount: knownQuote?.fromAmount,
        receivedAmount,
        minReceiveAmount: effectiveMin,
        settlementTxHash: `0x${suffix}${suffix}`,
      };
      idempotentTrades.set(req.idempotencyKey, trade);
      return { ok: true, trade };
    },
  };
}

export interface FxProviderRouterConfig {
  readonly providers: readonly FxExecutionProvider[];
  readonly defaultPreference?: readonly FxProviderId[];
  readonly registries?: Partial<Record<ArcChainId, ArcFxChainRegistry>>;
  readonly defaultChainId?: ArcChainId;
  readonly now?: () => Date;
}

export interface FxProviderRouter {
  listProviders(): ReadonlyArray<{
    readonly id: FxProviderId;
    readonly label: string;
    readonly executionMode: FxExecutionMode;
    readonly requiresInstitutionalKyb: boolean;
    readonly supportsCustomerOwnedWallet: boolean;
  }>;
  getProvider(id: FxProviderId): FxExecutionProvider | undefined;
  getCachedQuote(quoteId: string): FxQuoteResult | undefined;
  listPairs(chainId: ArcChainId, provider?: FxProviderPreference): Promise<readonly ArcFxPair[]>;
  quote(req: FxRouterQuoteRequest): Promise<FxRouterQuoteOutcome>;
  execute(req: FxRouterExecuteRequest): Promise<FxRouterExecuteOutcome>;
}

const DEFAULT_PROVIDER_PREFERENCE: readonly FxProviderId[] = [
  'lifi',
  'arc-dex',
  'stablefx',
  'simulated-rfq',
];

export function createFxProviderRouter(config: FxProviderRouterConfig): FxProviderRouter {
  const defaultChainId: ArcChainId = config.defaultChainId ?? 5042002;
  const nowFn = config.now ?? (() => new Date());
  const providerMap = new Map<FxProviderId, FxExecutionProvider>();
  for (const provider of config.providers) {
    providerMap.set(provider.id, provider);
  }
  const preferenceOrder = config.defaultPreference ?? DEFAULT_PROVIDER_PREFERENCE;
  const routedQuotes = new Map<string, FxQuoteResult>();

  return {
    listProviders() {
      return Array.from(providerMap.values()).map((provider) => ({
        id: provider.id,
        label: provider.label,
        executionMode: provider.executionMode,
        requiresInstitutionalKyb: provider.requiresInstitutionalKyb,
        supportsCustomerOwnedWallet: provider.supportsCustomerOwnedWallet,
      }));
    },

    getProvider(id) {
      return providerMap.get(id);
    },

    getCachedQuote(quoteId) {
      return routedQuotes.get(quoteId);
    },

    async listPairs(chainId, provider = 'auto') {
      if (provider !== 'auto') {
        const target = providerMap.get(provider);
        if (!target) return [];
        return target.listPairs(chainId);
      }
      const registry = resolveRegistryForChain(chainId, config.registries, nowFn);
      return registry.pairs;
    },

    async quote(req) {
      const chainId = req.chainId ?? defaultChainId;
      const registry = resolveRegistryForChain(chainId, config.registries, nowFn);
      const fromSymbol = req.fromAsset.trim().toUpperCase();
      const toSymbol = req.toAsset.trim().toUpperCase();
      if (!findSupportedFxPair(registry, fromSymbol, toSymbol)) {
        return {
          ok: false,
          code: 'UNSUPPORTED_PAIR',
          providerUnavailable: false,
          message: `Trading pair ${fromSymbol}/${toSymbol} is not supported on Arc chain ${chainId}.`,
          attempts: [],
        };
      }

      const requested = req.provider ?? 'auto';
      if (requested !== 'auto') {
        const provider = providerMap.get(requested);
        if (!provider) {
          return {
            ok: false,
            providerId: requested,
            code: 'PROVIDER_UNAVAILABLE',
            providerUnavailable: true,
            message: `FX provider "${requested}" is not registered.`,
            attempts: [
              {
                providerId: requested,
                ok: false,
                code: 'PROVIDER_UNAVAILABLE',
                providerUnavailable: true,
                message: `FX provider "${requested}" is not registered.`,
              },
            ],
          };
        }

        const outcome = await provider.quote({ ...req, chainId });
        if (outcome.ok) {
          routedQuotes.set(outcome.quote.quoteId, outcome.quote);
          return {
            ok: true,
            providerId: provider.id,
            quote: outcome.quote,
            attempts: [{ providerId: provider.id, ok: true }],
          };
        }
        return {
          ok: false,
          providerId: provider.id,
          code: outcome.code,
          providerUnavailable: outcome.providerUnavailable,
          message: outcome.message,
          attempts: [
            {
              providerId: provider.id,
              ok: false,
              code: outcome.code,
              providerUnavailable: outcome.providerUnavailable,
              message: outcome.message,
            },
          ],
        };
      }

      const orderedProviders = preferenceOrder
        .map((id) => providerMap.get(id))
        .filter((provider): provider is FxExecutionProvider => provider !== undefined);

      async function tryQuoteAt(
        index: number,
        attempts: FxProviderAttempt[],
        lastFailure: FxProviderFailure | undefined
      ): Promise<FxRouterQuoteOutcome> {
        const provider = orderedProviders[index];
        if (!provider) {
          return {
            ok: false,
            providerId: lastFailure?.providerId,
            code: lastFailure?.code ?? 'PROVIDER_UNAVAILABLE',
            providerUnavailable: lastFailure?.providerUnavailable ?? true,
            message: lastFailure?.message ?? 'No FX provider could fulfill the quote request.',
            attempts,
          };
        }
        const outcome = await provider.quote({ ...req, chainId });
        if (outcome.ok) {
          routedQuotes.set(outcome.quote.quoteId, outcome.quote);
          return {
            ok: true,
            providerId: provider.id,
            quote: outcome.quote,
            attempts: [...attempts, { providerId: provider.id, ok: true }],
          };
        }
        const nextAttempts: FxProviderAttempt[] = [
          ...attempts,
          {
            providerId: provider.id,
            ok: false,
            code: outcome.code,
            providerUnavailable: outcome.providerUnavailable,
            message: outcome.message,
          },
        ];
        if (outcome.code === 'INVALID_AMOUNT') {
          return {
            ok: false,
            providerId: outcome.providerId,
            code: outcome.code,
            providerUnavailable: outcome.providerUnavailable,
            message: outcome.message,
            attempts: nextAttempts,
          };
        }
        return tryQuoteAt(index + 1, nextAttempts, outcome);
      }

      return tryQuoteAt(0, [], undefined);
    },

    async execute(req) {
      const cachedQuote = req.expectedQuote ?? routedQuotes.get(req.quoteId);
      const explicitTargetId: FxProviderId | undefined =
        req.provider && req.provider !== 'auto' ? req.provider : cachedQuote?.providerId;

      if (explicitTargetId) {
        const provider = providerMap.get(explicitTargetId);
        if (!provider) {
          return {
            ok: false,
            providerId: explicitTargetId,
            code: 'PROVIDER_UNAVAILABLE',
            providerUnavailable: true,
            message: `FX provider "${explicitTargetId}" is not registered.`,
          };
        }

        const outcome = await provider.execute({
          ...req,
          expectedQuote: cachedQuote,
        });
        if (outcome.ok) {
          return {
            ok: true,
            providerId: provider.id,
            trade: outcome.trade,
          };
        }
        return {
          ok: false,
          providerId: provider.id,
          code: outcome.code,
          providerUnavailable: outcome.providerUnavailable,
          message: outcome.message,
        };
      }

      const orderedProviders = preferenceOrder
        .map((id) => providerMap.get(id))
        .filter((provider): provider is FxExecutionProvider => provider !== undefined);

      async function tryExecuteAt(
        index: number,
        lastFailure: FxProviderFailure | undefined
      ): Promise<FxRouterExecuteOutcome> {
        const provider = orderedProviders[index];
        if (!provider) {
          return {
            ok: false,
            providerId: lastFailure?.providerId,
            code: lastFailure?.code ?? 'PROVIDER_UNAVAILABLE',
            providerUnavailable: lastFailure?.providerUnavailable ?? true,
            message: lastFailure?.message ?? 'No FX provider available to execute trade.',
          };
        }
        const outcome = await provider.execute({
          ...req,
          expectedQuote: cachedQuote,
        });
        if (outcome.ok) {
          return {
            ok: true,
            providerId: provider.id,
            trade: outcome.trade,
          };
        }
        if (
          !outcome.providerUnavailable &&
          outcome.code !== 'KYB_REQUIRED' &&
          outcome.code !== 'BONDED_MODE_DENIED'
        ) {
          return {
            ok: false,
            providerId: outcome.providerId,
            code: outcome.code,
            providerUnavailable: outcome.providerUnavailable,
            message: outcome.message,
          };
        }
        return tryExecuteAt(index + 1, outcome);
      }

      return tryExecuteAt(0, undefined);
    },
  };
}
