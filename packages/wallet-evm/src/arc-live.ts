import { formatUnits } from 'viem';
import { EVM_PINNED_CONTRACTS } from './constants';
import { assertEvmChain, callEvmJsonRpc } from './rpc';

export type ArcNetwork = 'arc-testnet' | 'arc-mainnet';

const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const HEX_QUANTITY_RE = /^0x[0-9a-fA-F]+$/;
const DECIMAL_UINT_RE = /^\d+$/;
const BALANCE_OF_SELECTOR = '0x70a08231';

export const GOLDSKY_EDGE_BALANCES_URL = 'https://edge.goldsky.com/data/feeds/wallets/balances';

export type ArcFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface ReadArcErc20BalanceInput {
  readonly rpcUrl: string;
  readonly tokenAddress: `0x${string}`;
  readonly ownerAddress: `0x${string}`;
  readonly fetchImpl?: ArcFetch;
}

export interface ArcBalanceAssetDescriptor {
  readonly symbol: string;
  readonly address: `0x${string}`;
  readonly decimals: number;
}

export interface ReadArcMulticurrencyBalancesInput {
  readonly network: ArcNetwork;
  readonly ownerAddress: `0x${string}`;
  readonly assets: ReadonlyArray<ArcBalanceAssetDescriptor>;
  readonly rpcUrl?: string;
  readonly requireBalanceResult?: boolean;
  readonly goldskyEdgeApiKey?: string;
  readonly goldskyEdgeBaseUrl?: string;
  readonly fetchImpl?: ArcFetch;
}

export interface ReadArcBalancesViaGoldskyEdgeInput {
  readonly ownerAddress: `0x${string}`;
  readonly assets: ReadonlyArray<ArcBalanceAssetDescriptor>;
  readonly apiKey: string;
  readonly baseUrl?: string;
  readonly fetchImpl?: ArcFetch;
}

export interface ArcLiveAssetBalance {
  readonly symbol: string;
  readonly address: `0x${string}`;
  readonly decimals: number;
  readonly rawAmount: string;
  readonly formattedAmount: string;
  readonly synthetic: false;
}

interface GoldskyEdgeBalanceEntry {
  readonly token_address?: unknown;
  readonly balance_raw?: unknown;
  readonly token_decimals?: unknown;
}

interface GoldskyEdgeBalancesResponse {
  readonly data?: ReadonlyArray<GoldskyEdgeBalanceEntry>;
}

function assertValidEvmAddress(address: string, field: string): `0x${string}` {
  const trimmed = address.trim();
  if (!EVM_ADDRESS_RE.test(trimmed)) {
    throw new Error(`Invalid ${field}: expected 0x followed by 40 hex characters.`);
  }
  return `0x${trimmed.slice(2)}`;
}

export async function readArcErc20Balance(input: ReadArcErc20BalanceInput): Promise<bigint> {
  const rpcUrl = input.rpcUrl.trim();
  if (!rpcUrl) {
    throw new Error('rpcUrl is required to read an Arc ERC-20 balance.');
  }
  const tokenAddress = assertValidEvmAddress(input.tokenAddress, 'tokenAddress');
  const ownerAddress = assertValidEvmAddress(input.ownerAddress, 'ownerAddress');
  const fetchImpl: ArcFetch = input.fetchImpl ?? ((u, init) => globalThis.fetch(u, init));

  const calldata = `${BALANCE_OF_SELECTOR}${ownerAddress.slice(2).toLowerCase().padStart(64, '0')}`;
  const result = await callEvmJsonRpc(fetchImpl, rpcUrl, 'eth_call', [
    { to: tokenAddress, data: calldata },
    'latest',
  ]);
  if (typeof result !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(result)) {
    throw new Error('Arc RPC balanceOf requires an encoded uint256.');
  }
  return BigInt(result);
}

export async function readArcBalancesViaGoldskyEdge(
  input: ReadArcBalancesViaGoldskyEdgeInput
): Promise<ReadonlyArray<ArcLiveAssetBalance>> {
  const apiKey = input.apiKey.trim();
  if (!apiKey) {
    throw new Error('apiKey is required to read Arc balances via Goldsky Edge Data Feeds.');
  }
  const ownerAddress = assertValidEvmAddress(input.ownerAddress, 'ownerAddress');
  const validAssets: ArcBalanceAssetDescriptor[] = [];
  const seenAddresses = new Set<string>();
  for (const asset of input.assets) {
    if (!Number.isInteger(asset.decimals) || asset.decimals < 0 || asset.decimals > 18) {
      continue;
    }
    if (!EVM_ADDRESS_RE.test(asset.address.trim())) {
      continue;
    }
    const normalizedAddress = asset.address.trim().toLowerCase();
    if (!seenAddresses.has(normalizedAddress)) {
      seenAddresses.add(normalizedAddress);
      validAssets.push(asset);
    }
  }
  if (validAssets.length === 0) {
    return [];
  }

  const baseUrl = (input.baseUrl ?? GOLDSKY_EDGE_BALANCES_URL).trim().replace(/\/+$/, '');
  if (!baseUrl) {
    throw new Error('baseUrl is required to read Arc balances via Goldsky Edge Data Feeds.');
  }

  const fetchFn: ArcFetch = input.fetchImpl ?? ((u, init) => globalThis.fetch(u, init));

  const url = `${baseUrl}?address=${encodeURIComponent(ownerAddress)}&chains=arc&page_size=100`;
  const response = await fetchFn(url, {
    method: 'GET',
    headers: { 'X-API-Key': apiKey },
    signal: AbortSignal.timeout(10_000),
  });

  if (!response.ok) {
    throw new Error(`Goldsky Edge Data Feeds returned HTTP ${response.status}.`);
  }

  const json = (await response.json()) as GoldskyEdgeBalancesResponse;
  if (!Array.isArray(json?.data) || json.data.length >= 100) {
    throw new Error('Goldsky Edge Data Feeds returned an invalid data payload.');
  }

  const rawByAddress = new Map<string, bigint>();
  for (const entry of json.data) {
    if (!entry || typeof entry.token_address !== 'string')
      throw new Error('Missing token address in Edge balances.');
    const address = entry.token_address.trim().toLowerCase();
    const asset = validAssets.find((candidate) => candidate.address.toLowerCase() === address);
    if (!asset) continue;
    const raw = typeof entry.balance_raw === 'string' ? entry.balance_raw.trim() : '';
    if (
      rawByAddress.has(address) ||
      raw.length > 78 ||
      (!DECIMAL_UINT_RE.test(raw) && !HEX_QUANTITY_RE.test(raw)) ||
      (entry.token_decimals !== undefined && entry.token_decimals !== asset.decimals)
    )
      throw new Error('Invalid token amount in Edge balances.');
    rawByAddress.set(address, BigInt(raw));
  }

  return validAssets.map((asset) => {
    const raw = rawByAddress.get(asset.address.trim().toLowerCase()) ?? 0n;
    return {
      symbol: asset.symbol,
      address: asset.address,
      decimals: asset.decimals,
      rawAmount: raw.toString(),
      formattedAmount: formatUnits(raw, asset.decimals),
      synthetic: false,
    };
  });
}

export async function readArcMulticurrencyBalances(
  input: ReadArcMulticurrencyBalancesInput
): Promise<ReadonlyArray<ArcLiveAssetBalance>> {
  const net = EVM_PINNED_CONTRACTS.networks[input.network];
  const rpcUrl = (input.rpcUrl ?? net.rpcUrl).trim();
  const ownerAddress = assertValidEvmAddress(input.ownerAddress, 'ownerAddress');
  const validAssets = input.assets.filter(
    (asset) => Number.isInteger(asset.decimals) && asset.decimals >= 0 && asset.decimals <= 18
  );

  if (validAssets.length === 0) {
    return [];
  }

  const goldskyEdgeApiKey = input.goldskyEdgeApiKey?.trim();
  if (!input.requireBalanceResult && input.network === 'arc-mainnet' && goldskyEdgeApiKey) {
    const goldskyBalances = await readArcBalancesViaGoldskyEdge({
      ownerAddress,
      assets: validAssets,
      apiKey: goldskyEdgeApiKey,
      baseUrl: input.goldskyEdgeBaseUrl,
      fetchImpl: input.fetchImpl,
    }).catch(() => null);
    if (goldskyBalances !== null) {
      return goldskyBalances;
    }
  }

  await assertEvmChain(input.fetchImpl ?? globalThis.fetch.bind(globalThis), rpcUrl, input.network);
  let firstError: unknown = null;
  const results = await Promise.all(
    validAssets.map(async (asset): Promise<ArcLiveAssetBalance | null> => {
      try {
        const raw = await readArcErc20Balance({
          rpcUrl,
          tokenAddress: asset.address,
          ownerAddress,
          fetchImpl: input.fetchImpl,
        });
        return {
          symbol: asset.symbol,
          address: asset.address,
          decimals: asset.decimals,
          rawAmount: raw.toString(),
          formattedAmount: formatUnits(raw, asset.decimals),
          synthetic: false,
        };
      } catch (error) {
        if (firstError === null) {
          firstError = error;
        }
        return null;
      }
    })
  );

  const populated = results.filter((entry): entry is ArcLiveAssetBalance => entry !== null);
  if (populated.length === 0 && firstError !== null) {
    throw firstError;
  }
  return populated;
}
