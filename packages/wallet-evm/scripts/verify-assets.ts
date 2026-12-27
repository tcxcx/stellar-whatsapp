import { createPublicClient, erc20Abi, http } from 'viem';
import { getCanonicalArcRegistry } from '../../../apps/api/src/fx/stablefx/registry';
import { EVM_PINNED_CONTRACTS } from '../src/constants';

for (const network of ['arc-testnet', 'arc-mainnet'] as const) {
  const { chainId, rpcUrl } = EVM_PINNED_CONTRACTS.networks[network];
  const registry = getCanonicalArcRegistry(chainId);
  const client = createPublicClient({
    transport: http(rpcUrl, { retryCount: 0, fetchOptions: { redirect: 'error' } }),
  });
  const [reported, blockNumber] = await Promise.all([client.getChainId(), client.getBlockNumber()]);
  if (reported !== chainId || blockNumber <= 0n) throw new Error(`${network} RPC mismatch`);
  const tokens = registry.assetList;
  if (new Set(tokens.map((t) => t.address.toLowerCase())).size !== tokens.length)
    throw new Error(`${network} has duplicate token addresses`);
  const results = await client.multicall({
    contracts: tokens.flatMap(({ address }) =>
      (['symbol', 'decimals'] as const).map((functionName) => ({
        address,
        abi: erc20Abi,
        functionName,
      }))
    ),
    blockNumber,
    deployless: true,
  });
  for (const [index, asset] of tokens.entries()) {
    const symbol = results[2 * index]?.result;
    const decimals = results[2 * index + 1]?.result;
    const expected = asset.contractSymbol ?? asset.symbol;
    if (
      typeof symbol !== 'string' ||
      symbol.toUpperCase() !== expected.toUpperCase() ||
      decimals !== asset.decimals
    ) {
      console.error(
        `${network} ${asset.address} expected ${expected} with ${asset.decimals} decimals, received ${symbol} with ${decimals}`
      );
      process.exitCode = 1;
    }
  }
  console.log(`${network} checked ${tokens.length} contracts at block ${blockNumber}`);
}
