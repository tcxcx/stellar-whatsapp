import {
  DEFAULT_OZ_CHANNELS_TESTNET_URL,
  type StellarNetwork,
  type StellarRelayerEnv,
} from '@stellar-whatsapp/wallet-stellar';
import type { CustomerWalletRecord } from '@stellar-whatsapp/db';
import { HTTPException } from 'hono/http-exception';

export type ChainConfig = StellarRelayerEnv & {
  readonly STELLAR_NETWORK?: string;
  readonly ENVIRONMENT?: string;
};

export function stellarNetwork(env?: ChainConfig): StellarNetwork {
  const selected = env?.STELLAR_NETWORK?.trim();
  if (selected === 'stellar-mainnet' || selected === 'stellar-testnet') return selected;
  if (!selected && env?.ENVIRONMENT !== 'production') return 'stellar-testnet';
  throw new HTTPException(503, { message: 'STELLAR_NETWORK_NOT_CONFIGURED' });
}

export function walletOnNetwork(
  wallet: CustomerWalletRecord,
  expected?: StellarNetwork
): wallet is CustomerWalletRecord & { stellarNetwork: StellarNetwork } {
  const network = wallet.stellarNetwork;
  if (network !== 'stellar-mainnet' && network !== 'stellar-testnet') return false;
  return (
    (!expected || expected === network) &&
    (!wallet.arcDeployed ||
      wallet.arcNetwork === (network === 'stellar-mainnet' ? 'arc-mainnet' : 'arc-testnet'))
  );
}

export function activeNetwork(env: ChainConfig | undefined, network: string) {
  if (!env?.STELLAR_NETWORK && env?.ENVIRONMENT !== 'production') return true;
  const stellar = stellarNetwork(env);
  return (
    network === stellar ||
    network === (stellar === 'stellar-mainnet' ? 'arc-mainnet' : 'arc-testnet')
  );
}

export function stellarRpcOptions(network: StellarNetwork, raw: string | undefined) {
  const rpc = raw?.trim();
  if (!rpc) return {};
  if (
    !URL.canParse(rpc) ||
    new URL(rpc).protocol !== 'https:' ||
    (network === 'stellar-mainnet' && /testnet/i.test(rpc))
  )
    throw new HTTPException(503, { message: 'STELLAR_RPC_MISMATCH' });
  return network === 'stellar-mainnet' ? { mainnetRpcUrl: rpc } : { testnetRpcUrl: rpc };
}

export function canRelay(env: ChainConfig | undefined, network: string) {
  if (!env || !activeNetwork(env, network)) return false;
  const channels = env.OZ_CHANNELS_API_KEY?.trim() || env.CHANNELS_API_KEY?.trim();
  if (!channels) return Boolean(env.STELLAR_SPONSOR_SECRET?.trim());
  const url = env.OZ_CHANNELS_BASE_URL?.trim() || DEFAULT_OZ_CHANNELS_TESTNET_URL;
  return (
    URL.canParse(url) &&
    new URL(url).protocol === 'https:' &&
    !(network === 'stellar-mainnet' && /testnet/i.test(url))
  );
}
