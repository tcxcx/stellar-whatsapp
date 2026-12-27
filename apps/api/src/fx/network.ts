import { parseArcChainId, type ArcChainId } from './stablefx/registry';

export interface FxNetworkEnv {
  readonly ENVIRONMENT?: string;
  readonly STABLEFX_ENVIRONMENT?: string;
  readonly STABLEFX_CHAIN_ID?: string;
  readonly STELLAR_NETWORK?: string;
  readonly CCTP_LIVE?: string;
  readonly STELLAR_ALLOW_CCTP_CONTRACTS?: string;
  readonly STELLAR_LIVE_RPC?: string;
}

export function fxChain(env?: FxNetworkEnv, override?: ArcChainId) {
  const id =
    override ??
    parseArcChainId(
      env?.STABLEFX_CHAIN_ID ?? (env?.ENVIRONMENT === 'production' ? undefined : '5042002')
    );
  if (!id) return null;
  const stellar = id === 5042 ? 'stellar-mainnet' : 'stellar-testnet';
  if (env?.STELLAR_NETWORK !== undefined && env.STELLAR_NETWORK !== stellar) return null;
  const stage = env?.STABLEFX_ENVIRONMENT;
  if (stage !== undefined && stage !== (id === 5042 ? 'production' : 'sandbox')) return null;
  return id;
}

function enabled(flag?: string) {
  return flag === undefined || flag.trim().toLowerCase() === 'true';
}

export function nativePathEnabled(env?: FxNetworkEnv) {
  return enabled(env?.STELLAR_LIVE_RPC);
}

export function bridgeEnabled(env?: FxNetworkEnv) {
  return (
    nativePathEnabled(env) &&
    enabled(env?.STELLAR_ALLOW_CCTP_CONTRACTS) &&
    (env?.ENVIRONMENT !== 'production' || !!env.CCTP_LIVE) &&
    enabled(env?.CCTP_LIVE)
  );
}
