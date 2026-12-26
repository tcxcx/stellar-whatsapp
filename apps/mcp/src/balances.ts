import type { CustomerWalletRecord, HarnessStore } from '@stellar-whatsapp/db';
import type { HarnessScope } from '@stellar-whatsapp/harness';
import type { WalletAccountRecord } from '@stellar-whatsapp/wallet-core';
import {
  type ArcBalanceAssetDescriptor,
  type ArcNetwork,
  EVM_PINNED_CONTRACTS,
  readArcMulticurrencyBalances,
} from '@stellar-whatsapp/wallet-evm';
import {
  createStellarWalletAdapter,
  getStellarNetworkContracts,
  STELLAR_PINNED_CONTRACTS,
  type StellarNetwork,
} from '@stellar-whatsapp/wallet-stellar';

const STELLAR_STRKEY_RE = /^[GC][A-Z2-7]{55}$/;
const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

export interface LiveCurrencyBalance {
  readonly currency: string;
  readonly availableCents: number;
  readonly assetCode: string;
  readonly network: string;
}

export interface LiveCustomerWalletBalances {
  readonly walletLinked: boolean;
  readonly wallet: CustomerWalletRecord | null;
  readonly stellarNetwork: StellarNetwork;
  readonly stellarExplorerUrl?: string;
  readonly totalUsdCents: number;
  readonly totalEurCents: number;
  readonly currencies: ReadonlyArray<{
    readonly currency: 'USD' | 'EUR';
    readonly availableCents: number;
  }>;
  readonly balances: readonly LiveCurrencyBalance[];
  readonly rpcErrors?: ReadonlyArray<{ readonly network: string; readonly reason: string }>;
  readonly updatedAt: string;
}

export interface ResolveLiveBalancesOptions {
  readonly store: HarnessStore;
  readonly workspaceId: string;
  readonly actorId: string;
  readonly scope: HarnessScope;
  readonly stellarNetwork?: StellarNetwork;
  readonly sorobanRpcUrl?: string;
  readonly horizonUrl?: string;
  readonly arcRpcUrl?: string;
  readonly goldskyEdgeApiKey?: string;
  readonly fetchImpl?: typeof fetch;
}

function resolveStellarNetwork(raw: string | undefined, fallback: StellarNetwork): StellarNetwork {
  if (raw === 'stellar-mainnet') return 'stellar-mainnet';
  if (raw === 'stellar-testnet') return 'stellar-testnet';
  return fallback;
}

function resolveArcNetwork(raw: string | undefined): ArcNetwork {
  return raw === 'arc-mainnet' ? 'arc-mainnet' : 'arc-testnet';
}

function buildStellarAccountRecord(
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

function minorToCents(rawAmount: string, decimals: number): number {
  if (!/^\d+$/.test(rawAmount)) return 0;
  const raw = BigInt(rawAmount);
  if (raw <= 0n) return 0;
  if (decimals >= 2) {
    const cents = raw / 10n ** BigInt(decimals - 2);
    return Number.isSafeInteger(Number(cents)) ? Number(cents) : 0;
  }
  const scaled = raw * 10n ** BigInt(2 - decimals);
  return Number.isSafeInteger(Number(scaled)) ? Number(scaled) : 0;
}

export async function lookupCustomerWalletForCaller(input: {
  readonly store: HarnessStore;
  readonly workspaceId: string;
  readonly actorId: string;
  readonly scope: HarnessScope;
}): Promise<CustomerWalletRecord | null> {
  const byId = await input.store.getCustomerWallet(input.actorId);
  if (byId && byId.workspaceId === input.workspaceId) {
    return byId;
  }

  const byWa = await input.store.getCustomerWalletByWhatsApp(input.actorId);
  if (byWa && byWa.workspaceId === input.workspaceId) {
    return byWa;
  }

  if (input.scope === 'workspace') {
    const workspaceWallets = (await input.store.listCustomerWallets()).filter(
      (wallet) => wallet.workspaceId === input.workspaceId
    );
    const directMatch = workspaceWallets.find(
      (wallet) => wallet.customerId === input.actorId || wallet.whatsappUserId === input.actorId
    );
    if (directMatch) return directMatch;
    if (workspaceWallets.length === 1) {
      return workspaceWallets[0] ?? null;
    }
  }

  return null;
}

export async function resolveLiveCustomerBalances(
  options: ResolveLiveBalancesOptions
): Promise<LiveCustomerWalletBalances> {
  const updatedAt = new Date().toISOString();
  const defaultNetwork = options.stellarNetwork ?? 'stellar-testnet';
  const wallet = await lookupCustomerWalletForCaller({
    store: options.store,
    workspaceId: options.workspaceId,
    actorId: options.actorId,
    scope: options.scope,
  });

  if (!wallet) {
    return {
      walletLinked: false,
      wallet: null,
      stellarNetwork: defaultNetwork,
      totalUsdCents: 0,
      totalEurCents: 0,
      currencies: [],
      balances: [],
      updatedAt,
    };
  }

  const stellarNetwork = resolveStellarNetwork(wallet.stellarNetwork, defaultNetwork);
  const netContracts = getStellarNetworkContracts(stellarNetwork);
  const explorerBase = netContracts.explorerTxBaseUrl.replace(/\/tx\/?$/, '/account/');
  const stellarExplorerUrl = STELLAR_STRKEY_RE.test(wallet.stellarAddress)
    ? `${explorerBase}${wallet.stellarAddress}`
    : undefined;

  const rpcErrors: Array<{ readonly network: string; readonly reason: string }> = [];
  const balancesByKey = new Map<string, LiveCurrencyBalance>();

  if (STELLAR_STRKEY_RE.test(wallet.stellarAddress)) {
    const stellarAdapter = createStellarWalletAdapter({
      mode: 'rpc',
      ...(stellarNetwork === 'stellar-testnet' && options.sorobanRpcUrl
        ? { testnetRpcUrl: options.sorobanRpcUrl }
        : {}),
      ...(stellarNetwork === 'stellar-mainnet' && options.sorobanRpcUrl
        ? { mainnetRpcUrl: options.sorobanRpcUrl }
        : {}),
      ...(stellarNetwork === 'stellar-testnet' && options.horizonUrl
        ? { testnetHorizonUrl: options.horizonUrl }
        : {}),
      ...(stellarNetwork === 'stellar-mainnet' && options.horizonUrl
        ? { mainnetHorizonUrl: options.horizonUrl }
        : {}),
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    });

    try {
      const stellarBalances = await stellarAdapter.getBalances({
        account: buildStellarAccountRecord(wallet, stellarNetwork),
      });
      for (const bal of stellarBalances) {
        const cents = Math.max(0, Math.round(bal.displayAmountCents));
        balancesByKey.set(`${stellarNetwork}:${bal.asset}`, {
          currency: bal.displayCurrency,
          availableCents: cents,
          assetCode: bal.asset,
          network: stellarNetwork,
        });
      }
    } catch (error) {
      rpcErrors.push({
        network: stellarNetwork,
        reason: error instanceof Error ? error.message : 'stellar_rpc_unavailable',
      });
    }
  }

  if (EVM_ADDRESS_RE.test(wallet.arcAddress)) {
    const arcNetwork = resolveArcNetwork(wallet.arcNetwork);
    const arcConfig = EVM_PINNED_CONTRACTS.networks[arcNetwork];
    const arcAssets: ArcBalanceAssetDescriptor[] = [
      { symbol: 'USDC', address: arcConfig.usdcAddress, decimals: 6 },
      { symbol: 'EURC', address: arcConfig.eurcAddress, decimals: 6 },
    ];

    try {
      const liveArc = await readArcMulticurrencyBalances({
        network: arcNetwork,
        ownerAddress: `0x${wallet.arcAddress.slice(2)}`,
        assets: arcAssets,
        ...(options.arcRpcUrl ? { rpcUrl: options.arcRpcUrl } : {}),
        ...(options.goldskyEdgeApiKey ? { goldskyEdgeApiKey: options.goldskyEdgeApiKey } : {}),
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      });
      for (const entry of liveArc) {
        const cents = minorToCents(entry.rawAmount, entry.decimals);
        const currency = entry.symbol === 'EURC' ? 'EUR' : 'USD';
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

  for (const rawHolding of wallet.holdings) {
    if (rawHolding['synthetic'] !== false) continue;
    const currencyCode =
      typeof rawHolding['currencyCode'] === 'string'
        ? rawHolding['currencyCode'].trim().toUpperCase()
        : '';
    const tokenSymbol =
      typeof rawHolding['tokenSymbol'] === 'string'
        ? rawHolding['tokenSymbol'].trim().toUpperCase()
        : '';
    const network = typeof rawHolding['network'] === 'string' ? rawHolding['network'].trim() : '';
    const rawAmount =
      typeof rawHolding['rawAmount'] === 'string' ? rawHolding['rawAmount'].trim() : '';
    const decimals = typeof rawHolding['decimals'] === 'number' ? rawHolding['decimals'] : -1;
    if (!currencyCode || !tokenSymbol || !network || decimals < 0) continue;
    const key = `${network}:${tokenSymbol}`;
    if (balancesByKey.has(key)) continue;
    const cents = minorToCents(rawAmount, decimals);
    if (cents > 0) {
      balancesByKey.set(key, {
        currency: currencyCode,
        availableCents: cents,
        assetCode: tokenSymbol,
        network,
      });
    }
  }

  const balances = [...balancesByKey.values()];
  let totalUsdCents = 0;
  let totalEurCents = 0;
  for (const entry of balances) {
    if (entry.currency === 'USD') {
      totalUsdCents += entry.availableCents;
    } else if (entry.currency === 'EUR') {
      totalEurCents += entry.availableCents;
    }
  }

  const currencies: Array<{ readonly currency: 'USD' | 'EUR'; readonly availableCents: number }> = [
    { currency: 'USD', availableCents: totalUsdCents },
    { currency: 'EUR', availableCents: totalEurCents },
  ];

  return {
    walletLinked: true,
    wallet,
    stellarNetwork,
    ...(stellarExplorerUrl ? { stellarExplorerUrl } : {}),
    totalUsdCents,
    totalEurCents,
    currencies,
    balances,
    ...(rpcErrors.length > 0 ? { rpcErrors } : {}),
    updatedAt,
  };
}
