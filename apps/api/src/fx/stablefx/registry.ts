import { z } from 'zod';

export type ArcChainId = 5042002 | 5042;
export type EvmAddress = `0x${string}`;

export const ARC_NATIVE_GAS_PRECOMPILE: EvmAddress = '0x1800000000000000000000000000000000000000';
export const ARC_ZERO_ADDRESS: EvmAddress = '0x0000000000000000000000000000000000000000';
export const ARC_PERMIT2_ADDRESS: EvmAddress = '0x000000000022D473030F116dDEE9F6B43aC78BA3';
export const ARC_TESTNET_FX_ESCROW: EvmAddress = '0xd68256f4D69C6BbEcB873D8588AE0Dc6B8E22E10';
export const ARC_MAINNET_FX_ESCROW: EvmAddress = '0xe2E5F173576B513d994073CCbDaCBE027d43DFe6';

const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const SYMBOL_RE = /^[A-Z0-9]{2,16}$/;
const CURRENCY_RE = /^[A-Z]{3,5}$/;

export interface ArcFxAsset extends SeedAssetSpec {
  readonly issuer?: string;
  readonly chainId: ArcChainId;
  readonly source: 'canonical' | 'upstream' | 'overlay';
}

export interface ArcFxPair {
  readonly id: string;
  readonly fromAsset: string;
  readonly toAsset: string;
  readonly fromCurrency: string;
  readonly toCurrency: string;
  readonly chainId: ArcChainId;
  readonly source: 'canonical' | 'upstream' | 'overlay';
}

export type RegistryRejectionCode =
  | 'INVALID_ADDRESS'
  | 'ZERO_ADDRESS_REJECTED'
  | 'NATIVE_GAS_PRECOMPILE_REJECTED'
  | 'INVALID_ASSET_SCHEMA'
  | 'INVALID_PAIR_SCHEMA'
  | 'CHAIN_MISMATCH'
  | 'SELF_PAIR_REJECTED'
  | 'UNSUPPORTED_PAIR_REJECTED'
  | 'UNKNOWN_ASSET_PAIR_REJECTED'
  | 'UNPINNED_CONTRACT'
  | 'PAIR_ADDRESS_MISMATCH';

export interface RegistryRejection {
  readonly kind: 'asset' | 'pair' | 'contract';
  readonly identifier: string;
  readonly code: RegistryRejectionCode;
  readonly reason: string;
}

export interface ArcFxChainRegistry {
  readonly chainId: ArcChainId;
  readonly network: 'arc-testnet' | 'arc-mainnet';
  readonly fxEscrow: EvmAddress;
  readonly permit2: EvmAddress;
  readonly assets: Readonly<Record<string, ArcFxAsset>>;
  readonly assetList: readonly ArcFxAsset[];
  readonly pairs: readonly ArcFxPair[];
  readonly source: 'canonical' | 'discovered';
  readonly upstreamStatus: 'not_configured' | 'merged' | 'unavailable';
  readonly upstreamError?: string;
  readonly discoveredAt: string;
  readonly rejectedEntries: readonly RegistryRejection[];
}

export interface ArcFxOverlayAssetInput {
  readonly symbol: string;
  readonly address: string;
  readonly decimals: number;
  readonly currency: string;
  readonly chainId?: number;
}

export interface ArcFxOverlayPairInput {
  readonly fromAsset?: string;
  readonly toAsset?: string;
  readonly baseAsset?: string;
  readonly quoteAsset?: string;
  readonly base?: string;
  readonly quote?: string;
  readonly fromAddress?: string;
  readonly toAddress?: string;
  readonly chainId?: number;
  readonly supported?: boolean;
  readonly enabled?: boolean;
}

export interface ArcFxRegistryOverlay {
  readonly fxEscrow?: string;
  readonly permit2?: string;
  readonly assets?: readonly ArcFxOverlayAssetInput[];
  readonly tokens?: readonly ArcFxOverlayAssetInput[];
  readonly pairs?: readonly ArcFxOverlayPairInput[];
}

export interface DiscoverFxRegistryInput {
  readonly chainId: ArcChainId;
  readonly upstreamPairsUrl?: string;
  readonly overlay?: ArcFxRegistryOverlay;
  readonly fetchImpl?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  readonly now?: () => Date;
  readonly strictUpstream?: boolean;
}

export type AddressValidationResult =
  | { readonly ok: true; readonly address: EvmAddress }
  | {
      readonly ok: false;
      readonly code: 'INVALID_ADDRESS' | 'ZERO_ADDRESS_REJECTED' | 'NATIVE_GAS_PRECOMPILE_REJECTED';
      readonly reason: string;
    };

interface SeedAssetSpec {
  readonly contractSymbol?: string;
  readonly symbol: string;
  readonly address: EvmAddress;
  readonly decimals: number;
  readonly currency: string;
}

const CANONICAL_ARC_TESTNET_SEEDS = [
  {
    symbol: 'USDC',
    address: '0x3600000000000000000000000000000000000000',
    decimals: 6,
    currency: 'USD',
  },
  {
    symbol: 'EURC',
    address: '0x89B50855Aa3bE2F677cD6303Cec089B5F319D72a',
    decimals: 6,
    currency: 'EUR',
  },
  {
    symbol: 'EURAU',
    address: '0xEE71C05494349c0347eBB35068e908C3F5E2fa21',
    decimals: 6,
    currency: 'EUR',
  },
  {
    symbol: 'GBPA',
    address: '0xa42e82b5D25E84d107Cd8549CA432ef489CbaD32',
    decimals: 6,
    currency: 'GBP',
  },
  {
    symbol: 'AUDD',
    address: '0x6856556931795072899f83493B1253133A15b04b',
    decimals: 6,
    currency: 'AUD',
  },
  {
    symbol: 'AUDF',
    address: '0xd2a530170D71a9Cfe1651Fb468E2B98F7Ed7456b',
    decimals: 6,
    currency: 'AUD',
  },
  {
    symbol: 'CHFAU',
    contractSymbol: 'devCHFAU',
    address: '0x74ef206336F87843485E5f3fdaEA13ba4ec309E7',
    decimals: 6,
    currency: 'CHF',
  },
  {
    symbol: 'QCAD',
    address: '0x23d7CFFd0876f3ABb6B074287ba2aeefBc83825d',
    decimals: 6,
    currency: 'CAD',
  },
  {
    symbol: 'MXNB',
    address: '0x836F73Fbc370A9329Ba4957E47912DfDBA6BA461',
    decimals: 6,
    currency: 'MXN',
  },
  {
    symbol: 'SEKAU',
    contractSymbol: 'devSEKAU',
    address: '0xD35141583f374d401fee1BFdDc35910E1D33a588',
    decimals: 6,
    currency: 'SEK',
  },
  {
    symbol: 'JPYC',
    address: '0xE7C3D8C9a439feDe00D2600032D5dB0Be71C3c29',
    decimals: 18,
    currency: 'JPY',
  },
  {
    symbol: 'BRLA',
    address: '0x8629020763F6239643a02e664a25BF4AD7787254',
    decimals: 18,
    currency: 'BRL',
  },
  {
    symbol: 'KRW1',
    contractSymbol: 'tKRW1',
    address: '0xC5bD9EBB09446F5F94E3b3D899072fC2eC5d3a1a',
    decimals: 18,
    currency: 'KRW',
  },
  {
    symbol: 'ZARU',
    address: '0x47b025D6002234a5038bCD94767bd82b27C2b96F',
    decimals: 18,
    currency: 'ZAR',
  },
] as const satisfies readonly SeedAssetSpec[];

const CANONICAL_ARC_MAINNET_SEEDS = [
  {
    symbol: 'USDC',
    address: '0x3600000000000000000000000000000000000000',
    decimals: 6,
    currency: 'USD',
  },
  {
    symbol: 'EURC',
    address: '0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1',
    decimals: 6,
    currency: 'EUR',
  },
  {
    symbol: 'KRW1',
    address: '0x303dBB88BA14626c7a927E983b73267C575315f7',
    decimals: 18,
    currency: 'KRW',
  },
  {
    symbol: 'WARS',
    address: '0x0DC4F92879B7670e5f4e4e6e3c801D229129D90D',
    decimals: 18,
    currency: 'ARS',
  },
  {
    symbol: 'WBRL',
    address: '0xD76f5Faf6888e24D9F04Bf92a0c8B921FE4390e0',
    decimals: 18,
    currency: 'BRL',
  },
  {
    symbol: 'WMXN',
    address: '0x337E7456B420bD3481e7FA61fA9850343d610d34',
    decimals: 18,
    currency: 'MXN',
  },
  {
    symbol: 'WCOP',
    address: '0x8a1D45e102e886510e891d2Ec656a708991e2D76',
    decimals: 18,
    currency: 'COP',
  },
  {
    symbol: 'WPEN',
    address: '0x4F34c8b3b5FB6D98Da888F0feA543d4d9C9F2eBE',
    decimals: 18,
    currency: 'PEN',
  },
  {
    symbol: 'WCLP',
    address: '0x61D450a098b6a7f69fC4b98CE68198fe59768651',
    decimals: 18,
    currency: 'CLP',
  },
  {
    symbol: 'WUYU',
    address: '0x0b16F64948468A54aB3736A5Da1A8eB83d46D602',
    decimals: 18,
    currency: 'UYU',
  },
  {
    symbol: 'CADD',
    address: '0x24Bf8ae7B8E073d766A3509C25b45a6Ad30e9046',
    decimals: 18,
    currency: 'CAD',
  },
  {
    symbol: 'CHFAU',
    address: '0xc6df1B92a6ae61a27059C41e541A91CE8DCb1605',
    decimals: 6,
    currency: 'CHF',
  },
  {
    symbol: 'SEKAU',
    address: '0xf8524b5AB17d5eca2F78abE8377ceFfD323b1dc1',
    decimals: 6,
    currency: 'SEK',
  },
  {
    symbol: 'AUDF',
    address: '0xd2a530170D71a9Cfe1651Fb468E2B98F7Ed7456b',
    decimals: 6,
    currency: 'AUD',
  },
  {
    symbol: 'GBPA',
    address: '0xbBe6aAB0Ed76e90AeA0d1cd978EC231c8AdCDF8b',
    decimals: 6,
    currency: 'GBP',
  },
  {
    symbol: 'EURAU',
    address: '0x4933A85b5b5466Fbaf179F72D3DE273c287EC2c2',
    decimals: 6,
    currency: 'EUR',
  },
  {
    symbol: 'CIRBTC',
    address: '0x171A4217b86A807A64eB94757Db6849fb4bDbAA0',
    decimals: 8,
    currency: 'BTC',
  },
] as const satisfies readonly SeedAssetSpec[];

const contracts = [...CANONICAL_ARC_MAINNET_SEEDS, ...CANONICAL_ARC_TESTNET_SEEDS] as const;
const issuers = {
  USDC: 'Circle',
  EURC: 'Circle',
  CIRBTC: 'Circle',
  EURAU: 'AllUnity',
  CHFAU: 'AllUnity',
  SEKAU: 'AllUnity',
  KRW1: 'BDACS',
  AUDD: 'AUDD Digital',
  AUDF: 'Forte',
  GBPA: 'Agant',
  CADD: 'Tetra Digital Group',
  QCAD: 'Stablecorp',
  MXNB: 'Bitso',
  BRLA: 'Avenia',
  JPYC: 'JPYC Inc',
  ZARU: 'ZAR Universal Network',
  WBRL: 'Ripio',
  WARS: 'Ripio',
  WMXN: 'Ripio',
  WCOP: 'Ripio',
  WPEN: 'Ripio',
  WCLP: 'Ripio',
  WUYU: 'Ripio',
} satisfies Record<(typeof contracts)[number]['symbol'], string>;
export function arcIssuer(symbol: StableFxAsset): string;
export function arcIssuer(symbol: string): string | undefined;
export function arcIssuer(symbol: string) {
  return Object.hasOwn(issuers, symbol) ? issuers[symbol as keyof typeof issuers] : undefined;
}
type ArcStablecoin = Exclude<(typeof contracts)[number], { currency: 'BTC' }>;
export type StableFxAsset = ArcStablecoin['symbol'];
export const STABLEFX_SUPPORTED_ASSETS = Object.freeze([
  ...new Set(contracts.filter((asset) => asset.currency !== 'BTC').map((asset) => asset.symbol)),
]);
const stablecoins: ReadonlySet<string> = new Set(STABLEFX_SUPPORTED_ASSETS);
export function isStableFxAsset(symbol: string): symbol is StableFxAsset {
  return stablecoins.has(symbol);
}

const UpstreamAssetSchema = z.object({
  symbol: z.string().trim().min(1),
  address: z.string().trim().min(1),
  decimals: z.number().int().min(0).max(18),
  currency: z.string().trim().min(1),
  chainId: z.number().int().optional(),
});

const UpstreamPairSchema = z.object({
  fromAsset: z.string().trim().min(1).optional(),
  toAsset: z.string().trim().min(1).optional(),
  baseAsset: z.string().trim().min(1).optional(),
  quoteAsset: z.string().trim().min(1).optional(),
  base: z.string().trim().min(1).optional(),
  quote: z.string().trim().min(1).optional(),
  fromAddress: z.string().trim().optional(),
  toAddress: z.string().trim().optional(),
  chainId: z.number().int().optional(),
  supported: z.boolean().optional(),
  enabled: z.boolean().optional(),
});

const FeedSchema = z.object({
  chainId: z.number().int().optional(),
  fxEscrow: z.string().trim().optional(),
  permit2: z.string().trim().optional(),
  assets: z.array(z.unknown()).max(500).optional(),
  tokens: z.array(z.unknown()).max(500).optional(),
  pairs: z.array(z.unknown()).max(2000),
});
const UpstreamPayloadSchema = z.union([
  z.object({ data: FeedSchema, chainId: z.number().int().optional() }),
  FeedSchema,
]);

export function parseArcChainId(raw: unknown): ArcChainId | null {
  if (raw === 5042002 || raw === '5042002') return 5042002;
  if (raw === 5042 || raw === '5042') return 5042;
  return null;
}

export function validateArcContractAddress(raw: string): AddressValidationResult {
  const trimmed = raw.trim();
  if (!EVM_ADDRESS_RE.test(trimmed)) {
    return {
      ok: false,
      code: 'INVALID_ADDRESS',
      reason: `Address "${raw}" is not a valid 20-byte 0x hex address.`,
    };
  }
  const normalized = trimmed.toLowerCase();
  if (normalized === ARC_ZERO_ADDRESS.toLowerCase()) {
    return {
      ok: false,
      code: 'ZERO_ADDRESS_REJECTED',
      reason: 'Zero address 0x0000000000000000000000000000000000000000 is forbidden.',
    };
  }
  // Arc's native gas precompile is not an ERC-20 Permit2-compatible token contract.
  if (normalized === ARC_NATIVE_GAS_PRECOMPILE.toLowerCase()) {
    return {
      ok: false,
      code: 'NATIVE_GAS_PRECOMPILE_REJECTED',
      reason: `Arc native gas precompile ${ARC_NATIVE_GAS_PRECOMPILE} is forbidden in FX registries.`,
    };
  }
  return { ok: true, address: `0x${trimmed.slice(2)}` };
}

function makePairKey(fromAsset: string, toAsset: string): string {
  return `${fromAsset}/${toAsset}`;
}

function buildCanonicalAssets(chainId: ArcChainId): Map<string, ArcFxAsset> {
  const seeds = chainId === 5042 ? CANONICAL_ARC_MAINNET_SEEDS : CANONICAL_ARC_TESTNET_SEEDS;
  const map = new Map<string, ArcFxAsset>();
  for (const seed of seeds) {
    map.set(seed.symbol, {
      ...seed,
      issuer: issuers[seed.symbol],
      chainId,
      source: 'canonical',
    });
  }
  return map;
}

function buildCanonicalPairs(
  chainId: ArcChainId,
  assets: ReadonlyMap<string, ArcFxAsset>
): Map<string, ArcFxPair> {
  const pairs = new Map<string, ArcFxPair>();
  const usdc = assets.get('USDC');
  if (!usdc) return pairs;

  for (const asset of assets.values()) {
    if (asset.symbol === 'USDC') continue;
    const forwardId = makePairKey('USDC', asset.symbol);
    pairs.set(forwardId, {
      id: forwardId,
      fromAsset: 'USDC',
      toAsset: asset.symbol,
      fromCurrency: usdc.currency,
      toCurrency: asset.currency,
      chainId,
      source: 'canonical',
    });
    const reverseId = makePairKey(asset.symbol, 'USDC');
    pairs.set(reverseId, {
      id: reverseId,
      fromAsset: asset.symbol,
      toAsset: 'USDC',
      fromCurrency: asset.currency,
      toCurrency: usdc.currency,
      chainId,
      source: 'canonical',
    });
  }
  return pairs;
}

function freezeRegistry(input: {
  readonly chainId: ArcChainId;
  readonly fxEscrow: EvmAddress;
  readonly permit2: EvmAddress;
  readonly assetMap: ReadonlyMap<string, ArcFxAsset>;
  readonly pairMap: ReadonlyMap<string, ArcFxPair>;
  readonly source: 'canonical' | 'discovered';
  readonly upstreamStatus: 'not_configured' | 'merged' | 'unavailable';
  readonly upstreamError?: string;
  readonly discoveredAt: string;
  readonly rejectedEntries: readonly RegistryRejection[];
}): ArcFxChainRegistry {
  const assetRecord: Record<string, ArcFxAsset> = {};
  const assetList: ArcFxAsset[] = [];
  for (const [symbol, asset] of input.assetMap.entries()) {
    assetRecord[symbol] = asset;
    assetList.push(asset);
  }
  return {
    chainId: input.chainId,
    network: input.chainId === 5042 ? 'arc-mainnet' : 'arc-testnet',
    fxEscrow: input.fxEscrow,
    permit2: input.permit2,
    assets: assetRecord,
    assetList,
    pairs: Array.from(input.pairMap.values()),
    source: input.source,
    upstreamStatus: input.upstreamStatus,
    upstreamError: input.upstreamError,
    discoveredAt: input.discoveredAt,
    rejectedEntries: input.rejectedEntries,
  };
}

export function getCanonicalArcRegistry(
  chainId: ArcChainId,
  now: () => Date = () => new Date()
): ArcFxChainRegistry {
  const assetMap = buildCanonicalAssets(chainId);
  const pairMap = buildCanonicalPairs(chainId, assetMap);
  return freezeRegistry({
    chainId,
    fxEscrow: chainId === 5042 ? ARC_MAINNET_FX_ESCROW : ARC_TESTNET_FX_ESCROW,
    permit2: ARC_PERMIT2_ADDRESS,
    assetMap,
    pairMap,
    source: 'canonical',
    upstreamStatus: 'not_configured',
    discoveredAt: now().toISOString(),
    rejectedEntries: [],
  });
}

function applyOverlayLayer(input: {
  readonly chainId: ArcChainId;
  readonly layerSource: 'upstream' | 'overlay';
  readonly layer: {
    readonly fxEscrow?: string;
    readonly permit2?: string;
    readonly assets?: readonly unknown[];
    readonly tokens?: readonly unknown[];
    readonly pairs?: readonly unknown[];
  };
  readonly assetMap: Map<string, ArcFxAsset>;
  readonly pairMap: Map<string, ArcFxPair>;
  readonly rejectedEntries: RegistryRejection[];
  readonly contracts: { fxEscrow: EvmAddress; permit2: EvmAddress };
}): boolean {
  let mergedAny = false;

  const remote = input.layerSource === 'upstream';
  const invalidAssets = new Set<string>();
  const excludedPairs = new Set<string>();
  for (const identifier of ['fxEscrow', 'permit2'] as const) {
    const address = input.layer[identifier];
    if (address === undefined) continue;
    const valid = validateArcContractAddress(address);
    if (!valid.ok) {
      input.rejectedEntries.push({
        kind: 'contract',
        identifier,
        code: valid.code,
        reason: valid.reason,
      });
    } else if (
      remote &&
      valid.address.toLowerCase() !== input.contracts[identifier].toLowerCase()
    ) {
      input.rejectedEntries.push({
        kind: 'contract',
        identifier,
        code: 'UNPINNED_CONTRACT',
        reason: 'The pair feed cannot change a settlement contract.',
      });
    } else if (!remote) {
      input.contracts[identifier] = valid.address;
      mergedAny = true;
    }
  }

  const rawAssets = [...(input.layer.assets ?? []), ...(input.layer.tokens ?? [])];
  for (let i = 0; i < rawAssets.length; i += 1) {
    const raw = rawAssets[i];
    const parsed = UpstreamAssetSchema.safeParse(raw);
    if (!parsed.success) {
      if (
        remote &&
        raw &&
        typeof raw === 'object' &&
        'symbol' in raw &&
        typeof raw.symbol === 'string'
      )
        invalidAssets.add(raw.symbol.trim().toUpperCase());
      input.rejectedEntries.push({
        kind: 'asset',
        identifier: `asset[${i}]`,
        code: 'INVALID_ASSET_SCHEMA',
        reason: parsed.error.message,
      });
      continue;
    }

    const symbol = parsed.data.symbol.toUpperCase();
    const currency = parsed.data.currency.toUpperCase();
    if (!SYMBOL_RE.test(symbol) || !CURRENCY_RE.test(currency)) {
      invalidAssets.add(symbol);
      input.rejectedEntries.push({
        kind: 'asset',
        identifier: symbol || `asset[${i}]`,
        code: 'INVALID_ASSET_SCHEMA',
        reason: `Invalid asset symbol "${symbol}" or currency "${currency}".`,
      });
      continue;
    }

    if (parsed.data.chainId !== undefined && parsed.data.chainId !== input.chainId) {
      input.rejectedEntries.push({
        kind: 'asset',
        identifier: symbol,
        code: 'CHAIN_MISMATCH',
        reason: `Asset "${symbol}" targets chain ${parsed.data.chainId}, expected ${input.chainId}.`,
      });
      continue;
    }

    const validAddress = validateArcContractAddress(parsed.data.address);
    if (!validAddress.ok) {
      invalidAssets.add(symbol);
      input.rejectedEntries.push({
        kind: 'asset',
        identifier: symbol,
        code: validAddress.code,
        reason: validAddress.reason,
      });
      continue;
    }

    if (remote) {
      const pinned = input.assetMap.get(symbol);
      if (
        !pinned ||
        pinned.currency !== currency ||
        pinned.decimals !== parsed.data.decimals ||
        pinned.address.toLowerCase() !== validAddress.address.toLowerCase()
      ) {
        invalidAssets.add(symbol);
        input.rejectedEntries.push({
          kind: 'asset',
          identifier: symbol,
          code: 'UNPINNED_CONTRACT',
          reason: 'Asset does not match the chain registry.',
        });
      }
      continue;
    }
    input.assetMap.set(symbol, {
      symbol,
      address: validAddress.address,
      decimals: parsed.data.decimals,
      currency,
      chainId: input.chainId,
      source: input.layerSource,
    });
    mergedAny = true;
  }

  const rawPairs = input.layer.pairs ?? [];
  for (let i = 0; i < rawPairs.length; i += 1) {
    const raw = rawPairs[i];
    const parsed = UpstreamPairSchema.safeParse(raw);
    if (!parsed.success) {
      input.rejectedEntries.push({
        kind: 'pair',
        identifier: `pair[${i}]`,
        code: 'INVALID_PAIR_SCHEMA',
        reason: parsed.error.message,
      });
      continue;
    }

    const rawFrom = parsed.data.fromAsset ?? parsed.data.baseAsset ?? parsed.data.base;
    const rawTo = parsed.data.toAsset ?? parsed.data.quoteAsset ?? parsed.data.quote;
    if (!rawFrom || !rawTo) {
      input.rejectedEntries.push({
        kind: 'pair',
        identifier: `pair[${i}]`,
        code: 'INVALID_PAIR_SCHEMA',
        reason: 'Pair entry requires both fromAsset/base and toAsset/quote.',
      });
      continue;
    }

    const fromAsset = rawFrom.toUpperCase();
    const toAsset = rawTo.toUpperCase();
    const pairId = makePairKey(fromAsset, toAsset);

    if (parsed.data.chainId !== undefined && parsed.data.chainId !== input.chainId) {
      input.rejectedEntries.push({
        kind: 'pair',
        identifier: pairId,
        code: 'CHAIN_MISMATCH',
        reason: `Pair "${pairId}" targets chain ${parsed.data.chainId}, expected ${input.chainId}.`,
      });
      continue;
    }

    if (fromAsset === toAsset) {
      input.rejectedEntries.push({
        kind: 'pair',
        identifier: pairId,
        code: 'SELF_PAIR_REJECTED',
        reason: `Self-pair "${pairId}" is unsupported.`,
      });
      continue;
    }

    if (parsed.data.supported === false || parsed.data.enabled === false) {
      excludedPairs.add(pairId);
      input.rejectedEntries.push({
        kind: 'pair',
        identifier: pairId,
        code: 'UNSUPPORTED_PAIR_REJECTED',
        reason: `Pair "${pairId}" is explicitly marked unsupported.`,
      });
      continue;
    }

    const fromEntry = input.assetMap.get(fromAsset);
    const toEntry = input.assetMap.get(toAsset);
    if (!fromEntry || !toEntry || invalidAssets.has(fromAsset) || invalidAssets.has(toAsset)) {
      input.rejectedEntries.push({
        kind: 'pair',
        identifier: pairId,
        code: 'UNKNOWN_ASSET_PAIR_REJECTED',
        reason: `Pair "${pairId}" references unverified asset(s) on chain ${input.chainId}.`,
      });
      continue;
    }

    if (parsed.data.fromAddress !== undefined) {
      const validFrom = validateArcContractAddress(parsed.data.fromAddress);
      if (!validFrom.ok) {
        input.rejectedEntries.push({
          kind: 'pair',
          identifier: pairId,
          code: validFrom.code,
          reason: validFrom.reason,
        });
        continue;
      }
      if (validFrom.address.toLowerCase() !== fromEntry.address.toLowerCase()) {
        input.rejectedEntries.push({
          kind: 'pair',
          identifier: pairId,
          code: 'PAIR_ADDRESS_MISMATCH',
          reason: `Pair "${pairId}" fromAddress does not match registered ${fromAsset} contract.`,
        });
        continue;
      }
    }

    if (parsed.data.toAddress !== undefined) {
      const validTo = validateArcContractAddress(parsed.data.toAddress);
      if (!validTo.ok) {
        input.rejectedEntries.push({
          kind: 'pair',
          identifier: pairId,
          code: validTo.code,
          reason: validTo.reason,
        });
        continue;
      }
      if (validTo.address.toLowerCase() !== toEntry.address.toLowerCase()) {
        input.rejectedEntries.push({
          kind: 'pair',
          identifier: pairId,
          code: 'PAIR_ADDRESS_MISMATCH',
          reason: `Pair "${pairId}" toAddress does not match registered ${toAsset} contract.`,
        });
        continue;
      }
    }

    input.pairMap.set(pairId, {
      id: pairId,
      fromAsset,
      toAsset,
      fromCurrency: fromEntry.currency,
      toCurrency: toEntry.currency,
      chainId: input.chainId,
      source: input.layerSource,
    });
    mergedAny = true;
  }

  for (const id of excludedPairs) input.pairMap.delete(id);
  return mergedAny;
}

export async function discoverFxRegistry(
  input: DiscoverFxRegistryInput
): Promise<ArcFxChainRegistry> {
  const nowFn = input.now ?? (() => new Date());
  const assetMap = buildCanonicalAssets(input.chainId);
  const pairMap = buildCanonicalPairs(input.chainId, assetMap);
  const rejectedEntries: RegistryRejection[] = [];
  const contracts: { fxEscrow: EvmAddress; permit2: EvmAddress } = {
    fxEscrow: input.chainId === 5042 ? ARC_MAINNET_FX_ESCROW : ARC_TESTNET_FX_ESCROW,
    permit2: ARC_PERMIT2_ADDRESS,
  };

  let upstreamStatus: 'not_configured' | 'merged' | 'unavailable' = 'not_configured';
  let upstreamError: string | undefined;
  let mergedDiscovered = false;

  if (input.upstreamPairsUrl) {
    const fetchFn = input.fetchImpl ?? ((reqInput, init) => globalThis.fetch(reqInput, init));
    try {
      const url = new URL(input.upstreamPairsUrl);
      if (url.protocol !== 'https:' || url.username || url.password)
        throw new Error('Invalid pair feed URL');
      if (
        url.searchParams.has('chainId') &&
        url.searchParams.get('chainId') !== String(input.chainId)
      )
        throw new Error('Pair feed network mismatch');
      url.searchParams.set('chainId', String(input.chainId));
      const response = await fetchFn(url.href, {
        method: 'GET',
        redirect: 'manual',
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        throw new Error(`Upstream registry returned HTTP ${response.status}.`);
      }
      const rawPayload: unknown = await response.json();
      const parsed = UpstreamPayloadSchema.safeParse(rawPayload);
      if (!parsed.success) {
        throw new Error(`Invalid upstream registry payload: ${parsed.error.message}`);
      }
      const layer = 'data' in parsed.data ? parsed.data.data : parsed.data;
      if (
        [parsed.data.chainId, layer.chainId].some((id) => id !== undefined && id !== input.chainId)
      )
        throw new Error('Pair feed network mismatch');
      pairMap.clear();
      const changed = applyOverlayLayer({
        chainId: input.chainId,
        layerSource: 'upstream',
        layer,
        assetMap,
        pairMap,
        rejectedEntries,
        contracts,
      });
      upstreamStatus = 'merged';
      if (changed) mergedDiscovered = true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (input.strictUpstream === true) {
        throw new Error(`FX registry upstream discovery failed: ${message}`, { cause: err });
      }
      pairMap.clear();
      upstreamStatus = 'unavailable';
      upstreamError = message;
    }
  }

  if (input.overlay) {
    const changed = applyOverlayLayer({
      chainId: input.chainId,
      layerSource: 'overlay',
      layer: input.overlay,
      assetMap,
      pairMap,
      rejectedEntries,
      contracts,
    });
    if (changed) mergedDiscovered = true;
  }

  return freezeRegistry({
    chainId: input.chainId,
    fxEscrow: contracts.fxEscrow,
    permit2: contracts.permit2,
    assetMap,
    pairMap,
    source: mergedDiscovered || upstreamStatus === 'merged' ? 'discovered' : 'canonical',
    upstreamStatus,
    upstreamError,
    discoveredAt: nowFn().toISOString(),
    rejectedEntries,
  });
}

export function findSupportedFxPair(
  registry: ArcFxChainRegistry,
  fromAsset: string,
  toAsset: string
): ArcFxPair | null {
  const fromNorm = fromAsset.trim().toUpperCase();
  const toNorm = toAsset.trim().toUpperCase();
  if (!fromNorm || !toNorm || fromNorm === toNorm) return null;
  const pairId = makePairKey(fromNorm, toNorm);
  return registry.pairs.find((pair) => pair.id === pairId) ?? null;
}
