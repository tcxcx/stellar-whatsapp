import { getCanonicalArcRegistry } from '../fx/stablefx';
import type { WalletSwapTerms } from '../fx/quote';

export function testEurSwap(
  arcWalletAddress: string,
  amount: number,
  now = new Date()
): WalletSwapTerms {
  const registry = getCanonicalArcRegistry(5042002);
  return {
    quoteId: 'sfx_q_dex_test',
    providerId: 'arc-dex',
    executionMode: 'permissionless_dex',
    chainId: 5042002,
    settlementNetwork: 'arc-testnet',
    arcWalletAddress: arcWalletAddress as `0x${string}`,
    fromAsset: 'USDC',
    toAsset: 'EURC',
    fromAssetAddress: registry.assets.USDC!.address,
    toAssetAddress: registry.assets.EURC!.address,
    fromAmount: amount.toFixed(2),
    toAmount: (amount * 0.92).toFixed(2),
    minReceiveAmount: (amount * 0.9154).toFixed(4),
    toCurrency: 'EUR',
    toDecimals: registry.assets.EURC!.decimals,
    maxSlippageBps: 50,
    rate: '0.920000',
    feeAmount: (amount * 0.0015).toFixed(5),
    feeAsset: 'USDC',
    bridgeFeeAmount: '0',
    executionFeeAmount: (amount * 0.0015).toFixed(5),
    expiresAt: new Date(now.getTime() + 300000).toISOString(),
  };
}

export function testQuoteReply(terms: WalletSwapTerms) {
  return { ok: true, status: 200, data: { ok: true, quote: terms } };
}
