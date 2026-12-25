import {
  createPublicClient,
  createWalletClient,
  defineChain,
  encodeFunctionData,
  formatUnits,
  http,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { EVM_PINNED_CONTRACTS } from './constants';

export type ArcNetwork = 'arc-testnet' | 'arc-mainnet';

const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const HEX_BYTES_RE = /^0x(?:[0-9a-fA-F]{2})+$/;
const HEX_QUANTITY_RE = /^0x[0-9a-fA-F]+$/;
const PRIVATE_KEY_RE = /^0x[0-9a-fA-F]{64}$/;
const ZERO_PRIVATE_KEY = `0x${'00'.repeat(32)}`;
const BALANCE_OF_SELECTOR = '0x70a08231';

export const MESSAGE_TRANSMITTER_V2_ABI = [
  {
    type: 'function',
    name: 'receiveMessage',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'message', type: 'bytes' },
      { name: 'attestation', type: 'bytes' },
    ],
    outputs: [{ name: 'success', type: 'bool' }],
  },
] as const;

export interface ReadArcErc20BalanceInput {
  readonly rpcUrl: string;
  readonly tokenAddress: `0x${string}`;
  readonly ownerAddress: `0x${string}`;
  readonly fetchImpl?: typeof fetch;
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
  readonly alchemyApiKey?: string;
  readonly fetchImpl?: typeof fetch;
}

export interface ReadArcBalancesViaAlchemyTokenApiInput {
  readonly rpcUrl: string;
  readonly ownerAddress: `0x${string}`;
  readonly assets: ReadonlyArray<ArcBalanceAssetDescriptor>;
  readonly fetchImpl?: typeof fetch;
}

export interface ArcLiveAssetBalance {
  readonly symbol: string;
  readonly address: `0x${string}`;
  readonly decimals: number;
  readonly rawAmount: string;
  readonly formattedAmount: string;
  readonly synthetic: false;
}

export interface EncodeReceiveMessageCalldataInput {
  readonly message: `0x${string}`;
  readonly attestation: `0x${string}`;
}

export interface SubmitArcReceiveMessageInput {
  readonly network: ArcNetwork;
  readonly message: `0x${string}`;
  readonly attestation: `0x${string}`;
  readonly sponsorPrivateKey: `0x${string}`;
  readonly rpcUrl?: string;
  readonly messageTransmitterAddress?: `0x${string}`;
  readonly fetchImpl?: typeof fetch;
}

export interface SubmitArcReceiveMessageResult {
  readonly txHash: `0x${string}`;
  readonly blockNumber?: number;
  readonly explorerUrl: string;
}

interface EvmJsonRpcResponse<T> {
  readonly result?: T;
  readonly error?: { readonly code?: number; readonly message?: string };
}

interface AlchemyTokenBalanceEntry {
  readonly contractAddress?: unknown;
  readonly tokenBalance?: unknown;
  readonly error?: unknown;
}

interface AlchemyTokenBalancesResult {
  readonly address?: unknown;
  readonly tokenBalances?: ReadonlyArray<AlchemyTokenBalanceEntry>;
}

export function resolveAlchemyArcRpcUrl(
  network: ArcNetwork,
  alchemyApiKey: string | undefined
): string | undefined {
  const trimmed = alchemyApiKey?.trim();
  if (!trimmed) {
    return undefined;
  }
  return `https://${network}.g.alchemy.com/v2/${trimmed}`;
}

function assertValidEvmAddress(address: string, field: string): `0x${string}` {
  const trimmed = address.trim();
  if (!EVM_ADDRESS_RE.test(trimmed)) {
    throw new Error(`Invalid ${field}: expected 0x followed by 40 hex characters.`);
  }
  return `0x${trimmed.slice(2)}`;
}

function assertValidHexBytes(value: string, field: string): `0x${string}` {
  const trimmed = value.trim();
  if (!HEX_BYTES_RE.test(trimmed)) {
    throw new Error(`Invalid ${field}: expected non-empty even-length 0x hex bytes.`);
  }
  return `0x${trimmed.slice(2)}`;
}

function assertValidSponsorPrivateKey(privateKey: string): `0x${string}` {
  const trimmed = privateKey.trim();
  if (!PRIVATE_KEY_RE.test(trimmed) || trimmed.toLowerCase() === ZERO_PRIVATE_KEY) {
    throw new Error(
      'Invalid sponsorPrivateKey: expected non-zero 0x followed by 64 hex characters.'
    );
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
  const fetchImpl: typeof fetch =
    input.fetchImpl ?? (((u, init) => globalThis.fetch(u, init)) as typeof fetch);

  const calldata = `${BALANCE_OF_SELECTOR}${ownerAddress.slice(2).toLowerCase().padStart(64, '0')}`;
  const response = await fetchImpl(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'eth_call',
      params: [{ to: tokenAddress, data: calldata }, 'latest'],
    }),
    signal: AbortSignal.timeout(10_000),
  });

  if (!response.ok) {
    throw new Error(`Arc RPC eth_call balanceOf returned HTTP ${response.status}.`);
  }

  const json = (await response.json()) as EvmJsonRpcResponse<string>;
  if (json.error) {
    throw new Error(
      `Arc RPC eth_call balanceOf error: ${json.error.message ?? String(json.error.code ?? 'unknown')}`
    );
  }
  if (typeof json.result !== 'string') {
    throw new Error('Arc RPC eth_call balanceOf returned an empty result.');
  }
  if (json.result === '0x') {
    return 0n;
  }
  if (!HEX_QUANTITY_RE.test(json.result)) {
    throw new Error(`Arc RPC eth_call balanceOf returned malformed hex "${json.result}".`);
  }
  return BigInt(json.result);
}

export async function readArcBalancesViaAlchemyTokenApi(
  input: ReadArcBalancesViaAlchemyTokenApiInput
): Promise<ReadonlyArray<ArcLiveAssetBalance>> {
  const rpcUrl = input.rpcUrl.trim();
  if (!rpcUrl) {
    throw new Error('rpcUrl is required to read Arc balances via Alchemy Token API.');
  }
  const ownerAddress = assertValidEvmAddress(input.ownerAddress, 'ownerAddress');
  const validAssets: ArcBalanceAssetDescriptor[] = [];
  const assetByAddress = new Map<string, ArcBalanceAssetDescriptor>();
  for (const asset of input.assets) {
    if (!Number.isInteger(asset.decimals) || asset.decimals < 0 || asset.decimals > 18) {
      continue;
    }
    if (!EVM_ADDRESS_RE.test(asset.address.trim())) {
      continue;
    }
    const normalizedAddress = asset.address.trim().toLowerCase();
    if (!assetByAddress.has(normalizedAddress)) {
      assetByAddress.set(normalizedAddress, asset);
      validAssets.push(asset);
    }
  }
  if (validAssets.length === 0) {
    return [];
  }

  const fetchFn: typeof fetch =
    input.fetchImpl ?? (((u, init) => globalThis.fetch(u, init)) as typeof fetch);

  const response = await fetchFn(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'alchemy_getTokenBalances',
      params: [ownerAddress, validAssets.map((asset) => asset.address)],
    }),
    signal: AbortSignal.timeout(10_000),
  });

  if (response.status !== 200) {
    throw new Error(`Alchemy alchemy_getTokenBalances returned HTTP ${response.status}.`);
  }

  const json = (await response.json()) as EvmJsonRpcResponse<AlchemyTokenBalancesResult>;
  if (json.error) {
    throw new Error(
      `Alchemy alchemy_getTokenBalances error: ${json.error.message ?? String(json.error.code ?? 'unknown')}`
    );
  }
  if (!Array.isArray(json.result?.tokenBalances)) {
    throw new Error('Alchemy alchemy_getTokenBalances returned an invalid tokenBalances result.');
  }

  const balances: ArcLiveAssetBalance[] = [];
  const seen = new Set<string>();
  for (const entry of json.result.tokenBalances) {
    if (!entry || typeof entry !== 'object') {
      continue;
    }
    if (entry.error !== undefined && entry.error !== null && entry.error !== '') {
      continue;
    }
    if (typeof entry.contractAddress !== 'string' || typeof entry.tokenBalance !== 'string') {
      continue;
    }
    const normalizedAddress = entry.contractAddress.trim().toLowerCase();
    if (seen.has(normalizedAddress)) {
      continue;
    }
    const asset = assetByAddress.get(normalizedAddress);
    if (!asset) {
      continue;
    }
    const trimmedBalance = entry.tokenBalance.trim();
    if (!HEX_QUANTITY_RE.test(trimmedBalance)) {
      continue;
    }
    const raw = BigInt(trimmedBalance);
    seen.add(normalizedAddress);
    balances.push({
      symbol: asset.symbol,
      address: asset.address,
      decimals: asset.decimals,
      rawAmount: raw.toString(),
      formattedAmount: formatUnits(raw, asset.decimals),
      synthetic: false,
    });
  }

  return balances;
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

  const alchemyUrl = resolveAlchemyArcRpcUrl(input.network, input.alchemyApiKey);
  if (alchemyUrl) {
    const alchemyBalances = await readArcBalancesViaAlchemyTokenApi({
      rpcUrl: alchemyUrl,
      ownerAddress,
      assets: validAssets,
      fetchImpl: input.fetchImpl,
    }).catch(() => null);
    if (alchemyBalances !== null) {
      return alchemyBalances;
    }
  }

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
      } catch {
        return null;
      }
    })
  );

  return results.filter((entry): entry is ArcLiveAssetBalance => entry !== null);
}

export function encodeReceiveMessageCalldata(
  input: EncodeReceiveMessageCalldataInput
): `0x${string}` {
  const message = assertValidHexBytes(input.message, 'message');
  const attestation = assertValidHexBytes(input.attestation, 'attestation');
  return encodeFunctionData({
    abi: MESSAGE_TRANSMITTER_V2_ABI,
    functionName: 'receiveMessage',
    args: [message, attestation],
  });
}

export async function submitArcReceiveMessage(
  input: SubmitArcReceiveMessageInput
): Promise<SubmitArcReceiveMessageResult> {
  const sponsorPrivateKey = assertValidSponsorPrivateKey(input.sponsorPrivateKey);
  const data = encodeReceiveMessageCalldata({
    message: input.message,
    attestation: input.attestation,
  });

  const net = EVM_PINNED_CONTRACTS.networks[input.network];
  const rpcUrl = (input.rpcUrl ?? net.rpcUrl).trim();
  if (!rpcUrl) {
    throw new Error(`Missing RPC URL for Arc network "${input.network}".`);
  }
  const defaultTransmitter = net.testnet
    ? EVM_PINNED_CONTRACTS.cctpV2.evmTestnet.messageTransmitterV2
    : EVM_PINNED_CONTRACTS.cctpV2.evmMainnet.messageTransmitterV2;
  const messageTransmitter = assertValidEvmAddress(
    input.messageTransmitterAddress ?? defaultTransmitter,
    'messageTransmitterAddress'
  );

  const chain = defineChain({
    id: net.chainId,
    name: input.network === 'arc-mainnet' ? 'Arc Mainnet' : 'Arc Testnet',
    nativeCurrency: {
      name: net.nativeGasToken,
      symbol: net.nativeGasToken,
      decimals: net.nativeGasDecimals,
    },
    rpcUrls: {
      default: { http: [rpcUrl] },
    },
  });

  const transport = http(rpcUrl, input.fetchImpl ? { fetchFn: input.fetchImpl } : undefined);
  const account = privateKeyToAccount(sponsorPrivateKey);
  const walletClient = createWalletClient({ account, chain, transport });
  const publicClient = createPublicClient({ chain, transport });

  const txHash = await walletClient.sendTransaction({
    account,
    chain,
    to: messageTransmitter,
    data,
  });

  const receipt = await publicClient.waitForTransactionReceipt({
    hash: txHash,
    timeout: 60_000,
  });
  if (receipt.status === 'reverted') {
    throw new Error(`Arc MessageTransmitterV2.receiveMessage reverted in transaction ${txHash}.`);
  }

  return {
    txHash,
    blockNumber: Number(receipt.blockNumber),
    explorerUrl: `${net.explorerTxBaseUrl}${txHash}`,
  };
}
