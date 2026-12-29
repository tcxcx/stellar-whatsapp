import { walletOnNetwork } from './chain-config';
import { readSavings } from './savings';
import {
  deployedArcAddress,
  type CustomerWalletRecord,
  type HarnessStore,
} from '@stellar-whatsapp/db';
import type { HarnessScope } from '@stellar-whatsapp/harness';
import {
  lookupCustomerWalletForContext,
  ProviderNotConfiguredError,
  ToolExecutionError,
  type LiveCurrencyBalance,
  type LiveCustomerWalletBalances,
} from '@stellar-whatsapp/intelligence';
import type { WalletAccountRecord } from '@stellar-whatsapp/wallet-core';
import { type ArcNetwork, readArcMulticurrencyBalances } from '@stellar-whatsapp/wallet-evm';
import {
  createStellarWalletAdapter,
  getStellarNetworkContracts,
  STELLAR_PINNED_CONTRACTS,
  type StellarFetch,
  type StellarNetwork,
  type StellarWalletAdapter,
} from '@stellar-whatsapp/wallet-stellar';

import { getCanonicalArcRegistry, isStableFxAsset } from './fx/stablefx/registry';

const STELLAR_STRKEY_RE = /^[GC][A-Z2-7]{55}$/;

export interface ResolveLiveCustomerBalancesInput {
  readonly store: HarnessStore;
  readonly workspaceId: string;
  readonly actorId: string;
  readonly customerId?: string;
  readonly scope: HarnessScope;
  readonly stellarNetwork?: StellarNetwork;
  readonly sorobanRpcUrl?: string;
  readonly savingsVaults?: string;
  readonly horizonUrl?: string;
  readonly arcRpcUrl?: string;
  readonly goldskyEdgeApiKey?: string;
  readonly liveRpc?: boolean;
  readonly liveOnly?: boolean;
  readonly stellarAdapter?: StellarWalletAdapter;
  readonly fetchImpl?: StellarFetch;
  readonly now?: () => Date;
}

export interface LiveCustomerBalancesResult extends LiveCustomerWalletBalances {
  readonly primaryCurrency: string;
  readonly totalAvailableCents: number;
}

export function parseLiveRpcFlag(raw: string | undefined): boolean | undefined {
  if (typeof raw !== 'string') return undefined;
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  return undefined;
}

function minorToCents(rawAmount: string, decimals: number): number | null {
  if (!/^\d+$/.test(rawAmount)) return null;
  const raw = BigInt(rawAmount);
  const cents = Number(
    decimals >= 2 ? raw / 10n ** BigInt(decimals - 2) : raw * 10n ** BigInt(2 - decimals)
  );
  return Number.isSafeInteger(cents) ? cents : null;
}

export function buildStellarAccountRecord(
  wallet: CustomerWalletRecord,
  network: StellarNetwork
): WalletAccountRecord {
  return {
    accountId: `swa_${wallet.customerId}`,
    customerId: wallet.customerId,
    lane: 'customer_self_custody',
    family: 'stellar',
    network,
    address: wallet.stellarAddress,
    contractVersion: `oz-stellar-accounts@${STELLAR_PINNED_CONTRACTS.ozAccountsVersion}`,
    codeHashOrWasmHash: STELLAR_PINNED_CONTRACTS.accountWasmHashV080,
    primaryPasskeyId: wallet.passkeyCredentialId,
    recoveryGuardianIds: [],
    deployed: wallet.stellarDeployed,
    createdAt: wallet.createdAt,
  };
}

async function readMainAccount(
  wallet: CustomerWalletRecord,
  network: StellarNetwork,
  adapter: StellarWalletAdapter
): Promise<LiveCurrencyBalance[]> {
  const entries = await adapter.getBalances({
    account: buildStellarAccountRecord(wallet, network),
  });
  if (!entries.length) throw new Error('No Stellar balance result');
  const seen = new Set<string>();
  return entries.map(({ asset, displayAmountCents }) => {
    if ((asset !== 'USDC' && asset !== 'EURC') || seen.has(asset))
      throw new Error('Unsupported or duplicate Stellar balance asset');
    if (!Number.isSafeInteger(displayAmountCents) || displayAmountCents < 0)
      throw new Error('Invalid Stellar balance amount');
    seen.add(asset);
    return {
      currency: asset === 'EURC' ? 'EUR' : 'USD',
      availableCents: displayAmountCents,
      assetCode: asset,
      network,
    };
  });
}

export async function requireMainAccountFunds(
  wallet: CustomerWalletRecord,
  network: StellarNetwork,
  adapter: StellarWalletAdapter | null,
  currency: string,
  amountCents: number
) {
  const balances =
    adapter && wallet.stellarDeployed && walletOnNetwork(wallet, network)
      ? await readMainAccount(wallet, network, adapter).catch(() => null)
      : null;
  if (!balances)
    throw new ProviderNotConfiguredError(
      'WALLET_BALANCES',
      [],
      'Your main account balance is unavailable. Try again later.'
    );
  const available = balances.find((row) => row.currency === currency)?.availableCents ?? 0;
  if (amountCents > available)
    throw new ToolExecutionError(
      'The amount exceeds the available balance in your main account.',
      422,
      'INSUFFICIENT_BALANCE'
    );
}

export async function resolveLiveCustomerBalances(
  input: ResolveLiveCustomerBalancesInput
): Promise<LiveCustomerBalancesResult> {
  const updatedAt = (input.now ? input.now() : new Date()).toISOString();
  const defaultNetwork = input.stellarNetwork ?? 'stellar-testnet';
  const wallet = await lookupCustomerWalletForContext(input);

  if (!wallet) {
    return {
      walletLinked: false,
      wallet: null,
      stellarNetwork: defaultNetwork,
      primaryCurrency: 'USD',
      totalAvailableCents: 0,
      totalUsdCents: 0,
      totalEurCents: 0,
      currencies: [],
      balances: [],
      updatedAt,
    };
  }

  const stellarNetwork: StellarNetwork =
    wallet.stellarNetwork === 'stellar-mainnet'
      ? 'stellar-mainnet'
      : wallet.stellarNetwork === 'stellar-testnet'
        ? 'stellar-testnet'
        : defaultNetwork;
  const arcNetwork: ArcNetwork =
    wallet.arcNetwork === 'arc-mainnet' ? 'arc-mainnet' : 'arc-testnet';
  const hasStellar = STELLAR_STRKEY_RE.test(wallet.stellarAddress);
  const hasArc = !!deployedArcAddress(wallet);

  const netContracts = getStellarNetworkContracts(stellarNetwork);
  const stellarExplorerBase = netContracts.explorerTxBaseUrl.replace(
    /\/tx\/?$/,
    wallet.stellarAddress.startsWith('C') ? '/contract/' : '/account/'
  );
  const stellarExplorerUrl = hasStellar
    ? `${stellarExplorerBase}${wallet.stellarAddress}`
    : undefined;
  const arcExplorerBase =
    arcNetwork === 'arc-mainnet'
      ? 'https://arcscan.app/address/'
      : 'https://testnet.arcscan.app/address/';
  const arcExplorerUrl = hasArc ? `${arcExplorerBase}${wallet.arcAddress}` : undefined;
  const usdcContractAddress =
    stellarNetwork === 'stellar-mainnet'
      ? STELLAR_PINNED_CONTRACTS.mainnet.usdcSac
      : STELLAR_PINNED_CONTRACTS.testnet.usdcSac;

  const allowLiveRpc = input.liveRpc !== false;
  const { sorobanRpcUrl, horizonUrl, arcRpcUrl } =
    input.liveOnly || (input.stellarNetwork && input.stellarNetwork !== stellarNetwork)
      ? {}
      : input;
  const rpcErrors: Array<{ readonly network: string; readonly reason: string }> = [];
  const balancesByKey = new Map<string, LiveCurrencyBalance>();
  const supportedCurrencies = new Set(['USD', 'EUR']);
  const validSource =
    allowLiveRpc &&
    walletOnNetwork(wallet, input.stellarNetwork) &&
    (hasStellar || hasArc) &&
    (!wallet.stellarAddress || (hasStellar && wallet.stellarNetwork === stellarNetwork)) &&
    (!wallet.arcDeployed || (hasArc && wallet.arcNetwork === arcNetwork));
  if (!validSource) {
    if (input.liveOnly) throw new Error('No live balance source');
    rpcErrors.push({ network: 'wallet', reason: 'No live balance source' });
  }

  const savings =
    input.savingsVaults === undefined
      ? undefined
      : readSavings(input.store, wallet, {
          ...input,
          liveRpc: validSource && hasStellar,
          sorobanRpcUrl,
        });

  if (validSource && hasStellar) {
    const stellarAdapter =
      input.stellarAdapter ??
      createStellarWalletAdapter({
        ...(stellarNetwork === 'stellar-testnet'
          ? {
              testnetRpcUrl: sorobanRpcUrl || undefined,
              testnetHorizonUrl: horizonUrl || undefined,
            }
          : {
              mainnetRpcUrl: sorobanRpcUrl || undefined,
              mainnetHorizonUrl: horizonUrl || undefined,
            }),
        ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
        ...(input.now ? { now: input.now } : {}),
      });

    try {
      const stellarBalances = await readMainAccount(wallet, stellarNetwork, stellarAdapter);
      for (const bal of stellarBalances) {
        if (bal.availableCents > 0) balancesByKey.set(`${stellarNetwork}:${bal.assetCode}`, bal);
      }
    } catch (error) {
      rpcErrors.push({
        network: stellarNetwork,
        reason: error instanceof Error ? error.message : 'stellar_rpc_unavailable',
      });
    }
  }

  if (validSource && hasArc) {
    const registry = getCanonicalArcRegistry(
      arcNetwork === 'arc-mainnet' ? 5042 : 5042002,
      input.now
    );
    const arcAssets = registry.assetList.filter((asset) => isStableFxAsset(asset.symbol));
    for (const asset of arcAssets) supportedCurrencies.add(asset.currency);

    try {
      const liveArc = await readArcMulticurrencyBalances({
        network: arcNetwork,
        ownerAddress: `0x${wallet.arcAddress.slice(2)}`,
        assets: arcAssets,
        requireBalanceResult:
          input.liveOnly || !input.goldskyEdgeApiKey?.trim() || arcNetwork !== 'arc-mainnet',
        rpcUrl: arcRpcUrl || undefined,
        goldskyEdgeApiKey: input.goldskyEdgeApiKey,
        ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
      });
      if (liveArc.length !== arcAssets.length) throw new Error('Incomplete Arc balances');
      for (const entry of liveArc) {
        const cents = minorToCents(entry.rawAmount, entry.decimals);
        if (cents === null) throw new Error('Invalid Arc balance amount');
        if (cents <= 0) continue;
        const currency = registry.assets[entry.symbol]?.currency;
        if (!currency) throw new Error('Unknown Arc balance currency');
        balancesByKey.set(`${arcNetwork}:${entry.symbol}`, {
          currency,
          availableCents: cents,
          assetCode: entry.symbol,
          network: arcNetwork,
        });
      }
    } catch (error) {
      rpcErrors.push({
        network: arcNetwork,
        reason: error instanceof Error ? error.message : 'arc_rpc_unavailable',
      });
    }
  }

  let balances = [...balancesByKey.values()];
  const totals = new Map<string, number>([
    ['USD', 0],
    ['EUR', 0],
  ]);
  for (const { currency, availableCents } of balances) {
    const sum = (totals.get(currency) ?? 0) + availableCents;
    if (!Number.isSafeInteger(sum)) {
      rpcErrors.push({ network: 'wallet', reason: 'Balance too large' });
      balances = [];
      totals.clear();
      break;
    }
    totals.set(currency, sum);
  }
  const totalUsdCents = totals.get('USD') ?? 0;
  const totalEurCents = totals.get('EUR') ?? 0;
  // A currency with nothing in the accounts that answered may still be held in one that did not.
  const currencies = Array.from(totals, ([currency, availableCents]) => ({
    currency,
    availableCents,
  })).filter((row) => !rpcErrors.length || row.availableCents > 0);
  const primary = currencies.find((row) => row.availableCents > 0);

  return {
    walletLinked: true,
    ...(savings ? { savings: await savings } : {}),
    wallet: hasArc ? wallet : { ...wallet, arcAddress: '', arcDeployed: false },
    stellarNetwork,
    ...(stellarExplorerUrl ? { stellarExplorerUrl } : {}),
    ...(arcExplorerUrl ? { arcExplorerUrl } : {}),
    usdcContractAddress,
    primaryCurrency: primary?.currency ?? 'USD',
    totalAvailableCents: primary?.availableCents ?? 0,
    supportedCurrencies: [...supportedCurrencies],
    totalUsdCents,
    totalEurCents,
    currencies,
    balances,
    ...(rpcErrors.length > 0 ? { rpcErrors } : {}),
    updatedAt,
  };
}
