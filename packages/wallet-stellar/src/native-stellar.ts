import { StrKey } from '@stellar/stellar-sdk';
import type { StellarFetch } from './adapter';
import { getStellarNetworkContracts, type StellarNetwork } from './constants';

export type StellarPathAsset = 'USDC' | 'XLM' | 'EURC';

export interface QuoteNativeStellarPathInput {
  readonly network: StellarNetwork;
  readonly sourceAsset: StellarPathAsset;
  readonly destinationAsset: StellarPathAsset;
  readonly sourceAmount: string;
  readonly eurcIssuer?: string;
  readonly horizonUrl?: string;
  readonly fetchImpl?: StellarFetch;
}

export interface NativeStellarPathQuote {
  readonly ok: boolean;
  readonly routeKind: 'stellar_native_path';
  readonly network: StellarNetwork;
  readonly sourceAsset: StellarPathAsset;
  readonly destinationAsset: StellarPathAsset;
  readonly sourceAmount: string;
  readonly destinationAmount: string;
  readonly effectiveRate: string;
  readonly pathAssets: readonly string[];
  readonly hopCount: number;
  readonly settlementSeconds: 5;
  readonly reason?: string;
}

interface HorizonPathHop {
  readonly asset_type?: string;
  readonly asset_code?: string;
  readonly asset_issuer?: string;
}

interface HorizonStrictSendRecord {
  readonly destination_amount?: string;
  readonly path?: ReadonlyArray<HorizonPathHop>;
}

interface HorizonStrictSendResponse {
  readonly _embedded?: {
    readonly records?: ReadonlyArray<HorizonStrictSendRecord>;
  };
}

const POSITIVE_DECIMAL_RE = /^\d+(?:\.\d{1,7})?$/;
const HORIZON_TIMEOUT_MS = 10_000;

function trimTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return url.slice(0, end);
}

function buildEmptyPathQuote(
  input: QuoteNativeStellarPathInput,
  reason: string
): NativeStellarPathQuote {
  return {
    ok: false,
    routeKind: 'stellar_native_path',
    network: input.network,
    sourceAsset: input.sourceAsset,
    destinationAsset: input.destinationAsset,
    sourceAmount: input.sourceAmount.trim(),
    destinationAmount: '0',
    effectiveRate: '0',
    pathAssets: [],
    hopCount: 0,
    settlementSeconds: 5,
    reason,
  };
}

function resolveClassicAssetDescriptor(
  network: StellarNetwork,
  asset: StellarPathAsset,
  eurcIssuer?: string
):
  | { readonly type: 'native' }
  | { readonly type: 'credit_alphanum4'; readonly code: string; readonly issuer: string } {
  if (asset === 'XLM') {
    return { type: 'native' };
  }
  const net = getStellarNetworkContracts(network);
  if (asset === 'USDC') {
    return {
      type: 'credit_alphanum4',
      code: 'USDC',
      issuer: net.usdcClassicIssuer,
    };
  }
  const resolvedEurcIssuer = (eurcIssuer ?? net.eurcClassicIssuer).trim();
  if (!StrKey.isValidEd25519PublicKey(resolvedEurcIssuer)) {
    throw new Error(`Invalid EURC classic issuer "${resolvedEurcIssuer}".`);
  }
  return {
    type: 'credit_alphanum4',
    code: 'EURC',
    issuer: resolvedEurcIssuer,
  };
}

function formatDestinationAssetParam(
  descriptor: ReturnType<typeof resolveClassicAssetDescriptor>
): string {
  return descriptor.type === 'native' ? 'native' : `${descriptor.code}:${descriptor.issuer}`;
}

function parseHopLabel(hop: HorizonPathHop): string {
  if (hop.asset_type === 'native') {
    return 'XLM';
  }
  return hop.asset_code?.trim() || 'UNKNOWN';
}

export async function quoteNativeStellarPath(
  input: QuoteNativeStellarPathInput
): Promise<NativeStellarPathQuote> {
  const sourceAmount = input.sourceAmount.trim();
  if (!POSITIVE_DECIMAL_RE.test(sourceAmount)) {
    return buildEmptyPathQuote(input, 'invalid_source_amount');
  }
  const sourceNumeric = Number(sourceAmount);
  if (!Number.isFinite(sourceNumeric) || sourceNumeric <= 0) {
    return buildEmptyPathQuote(input, 'invalid_source_amount');
  }

  if (input.sourceAsset === input.destinationAsset) {
    return {
      ok: true,
      routeKind: 'stellar_native_path',
      network: input.network,
      sourceAsset: input.sourceAsset,
      destinationAsset: input.destinationAsset,
      sourceAmount,
      destinationAmount: sourceAmount,
      effectiveRate: '1.0000000',
      pathAssets: [],
      hopCount: 0,
      settlementSeconds: 5,
    };
  }

  let sourceDesc: ReturnType<typeof resolveClassicAssetDescriptor>;
  let destDesc: ReturnType<typeof resolveClassicAssetDescriptor>;
  try {
    sourceDesc = resolveClassicAssetDescriptor(input.network, input.sourceAsset, input.eurcIssuer);
    destDesc = resolveClassicAssetDescriptor(
      input.network,
      input.destinationAsset,
      input.eurcIssuer
    );
  } catch {
    return buildEmptyPathQuote(input, 'invalid_asset_issuer');
  }

  const net = getStellarNetworkContracts(input.network);
  const horizonBase = trimTrailingSlashes((input.horizonUrl ?? net.horizonUrl).trim());
  const params = new URLSearchParams();
  params.set('source_asset_type', sourceDesc.type);
  if (sourceDesc.type !== 'native') {
    params.set('source_asset_code', sourceDesc.code);
    params.set('source_asset_issuer', sourceDesc.issuer);
  }
  params.set('source_amount', sourceAmount);
  params.set('destination_assets', formatDestinationAssetParam(destDesc));

  const fetchFn: StellarFetch = input.fetchImpl ?? ((u, init) => globalThis.fetch(u, init));

  let response: Response;
  try {
    response = await fetchFn(`${horizonBase}/paths/strict-send?${params.toString()}`, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(HORIZON_TIMEOUT_MS),
    });
  } catch {
    return buildEmptyPathQuote(input, 'horizon_unreachable');
  }

  if (!response.ok) {
    return buildEmptyPathQuote(input, `horizon_http_${response.status}`);
  }

  const payload = (await response.json().catch(() => null)) as HorizonStrictSendResponse | null;
  const records = payload?._embedded?.records;
  if (!Array.isArray(records) || records.length === 0) {
    return buildEmptyPathQuote(input, 'no_path_liquidity');
  }

  let bestRecord: HorizonStrictSendRecord | null = null;
  let bestAmount = -1;
  for (const record of records) {
    const rawDest = record.destination_amount?.trim();
    if (!rawDest || !POSITIVE_DECIMAL_RE.test(rawDest)) {
      continue;
    }
    const parsed = Number(rawDest);
    if (Number.isFinite(parsed) && parsed > 0 && parsed > bestAmount) {
      bestAmount = parsed;
      bestRecord = record;
    }
  }

  if (!bestRecord || !bestRecord.destination_amount || bestAmount <= 0) {
    return buildEmptyPathQuote(input, 'no_path_liquidity');
  }

  const pathAssets = Array.isArray(bestRecord.path) ? bestRecord.path.map(parseHopLabel) : [];
  const effectiveRate = (bestAmount / sourceNumeric).toFixed(7);

  return {
    ok: true,
    routeKind: 'stellar_native_path',
    network: input.network,
    sourceAsset: input.sourceAsset,
    destinationAsset: input.destinationAsset,
    sourceAmount,
    destinationAmount: bestRecord.destination_amount.trim(),
    effectiveRate,
    pathAssets,
    hopCount: pathAssets.length,
    settlementSeconds: 5,
  };
}
