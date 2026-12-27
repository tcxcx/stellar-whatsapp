import type { CustomerWalletRecord, HarnessStore } from '@stellar-whatsapp/db';
import { ProviderNotConfiguredError, type WalletSavings } from '@stellar-whatsapp/intelligence';
import {
  findPinnedStellarYieldVault,
  getStellarNetworkContracts,
  listStellarYieldVaults,
  readStellarVaultBalance,
  type StellarFetch,
  type StellarNetwork,
  type StellarYieldVaultDescriptor,
} from '@stellar-whatsapp/wallet-stellar';
import { stellarRpcOptions, walletOnNetwork } from './chain-config';

export interface SavingsSettings {
  readonly stellarNetwork?: StellarNetwork;
  readonly savingsVaults?: string;
  readonly sorobanRpcUrl?: string;
  readonly liveRpc?: boolean;
  readonly fetchImpl?: StellarFetch;
}

function configuredVaults(network: StellarNetwork, settings: SavingsSettings) {
  const ids = new Set(
    settings.savingsVaults
      ?.split(',')
      .map((id) => id.trim())
      .filter(Boolean)
  );
  return listStellarYieldVaults(network).filter((vault) => ids.has(vault.id));
}

async function readVault(
  wallet: CustomerWalletRecord,
  vault: StellarYieldVaultDescriptor,
  settings: SavingsSettings
) {
  if (
    settings.liveRpc === false ||
    !walletOnNetwork(wallet, settings.stellarNetwork) ||
    wallet.stellarNetwork !== vault.network ||
    !wallet.stellarDeployed ||
    vault.asset !== 'USDC' ||
    vault.assetContractId !== getStellarNetworkContracts(vault.network).usdcSac
  )
    return null;
  try {
    stellarRpcOptions(vault.network, settings.sorobanRpcUrl);
  } catch {
    return null;
  }
  const balance = await readStellarVaultBalance({
    network: vault.network,
    ownerAddress: wallet.stellarAddress,
    vaultAddress: vault.contractId,
    sorobanRpcUrl: settings.sorobanRpcUrl,
    fetchImpl: settings.fetchImpl,
  });
  if (!balance.ok) return null;
  const underlying = BigInt(balance.underlyingRaw);
  const balanceCents = Number(underlying / 100_000n);
  if (!Number.isSafeInteger(balanceCents)) return null;
  return { balanceCents, underlying, shares: BigInt(balance.sharesRaw) };
}

export async function readSavings(
  store: HarnessStore,
  wallet: CustomerWalletRecord,
  settings: SavingsSettings
): Promise<WalletSavings> {
  if (!walletOnNetwork(wallet)) return { vaults: [], unavailableSavings: ['Pasillo'] };
  const { customerId, workspaceId, stellarNetwork: network } = wallet;
  const configured = configuredVaults(network, settings);
  const [legacy, deposits, balances] = await Promise.all([
    store.listYieldPositions(customerId).catch(() => null),
    store.listSavingsDepositVaults({ customerId, workspaceId, network }).catch(() => null),
    Promise.all(configured.map((vault) => readVault(wallet, vault, settings))),
  ]);
  const unknown = new Set(deposits);
  for (const position of legacy ?? []) {
    if (
      position.sharesUnits !== '0' ||
      position.principalUnits !== '0' ||
      position.usdEquivalentCents > 0
    )
      unknown.add(position.vaultAddress);
  }
  const vaults: WalletSavings['vaults'] = [];
  for (const [index, vault] of configured.entries()) {
    const balance = balances[index];
    if (!balance) {
      unknown.add(vault.contractId);
      continue;
    }
    unknown.delete(vault.contractId);
    vaults.push({
      id: vault.id,
      name: vault.name,
      currency: 'USD',
      balanceCents: balance.balanceCents,
    });
  }
  const unavailableSavings = [
    ...new Set(
      [...unknown].map((address) => {
        const pinned = findPinnedStellarYieldVault(network, address);
        if (pinned) return pinned.name;
        const old = legacy?.find((item) => item.vaultAddress === address);
        if (old?.protocol === 'defindex') return 'DeFindex';
        if (old?.protocol === 'blend') return 'Blend';
        return 'Pasillo';
      })
    ),
  ];
  if ((!legacy || !deposits) && !unavailableSavings.includes('Pasillo'))
    unavailableSavings.push('Pasillo');
  return { vaults, unavailableSavings };
}

export async function savingsTerms(
  wallet: CustomerWalletRecord,
  vault: StellarYieldVaultDescriptor,
  action: 'deposit' | 'withdraw',
  amountCents: number,
  settings: SavingsSettings,
  reviewedShares?: string
) {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw new Error('INVALID_AMOUNT');
  if (!configuredVaults(vault.network, settings).includes(vault))
    throw new ProviderNotConfiguredError('STELLAR_SAVINGS', ['STELLAR_SAVINGS_VAULTS']);
  const balance = await readVault(wallet, vault, settings);
  if (!balance) throw new Error('SAVINGS_UNAVAILABLE');
  const requested = BigInt(amountCents) * 100_000n;
  if (action === 'withdraw' && requested > balance.underlying)
    throw new Error('INSUFFICIENT_BALANCE');
  let units = requested;
  if (action === 'withdraw' && vault.abiKind === 'defindex_vault') {
    // DeFindex burns shares and enforces a minimum payout in the underlying asset.
    units =
      reviewedShares === undefined
        ? (requested * balance.shares + balance.underlying - 1n) / balance.underlying
        : BigInt(reviewedShares);
    if (
      units <= 0n ||
      units > balance.shares ||
      (units * balance.underlying) / balance.shares / 100_000n !== BigInt(amountCents)
    )
      throw new Error('QUOTE_MISMATCH');
  }
  return {
    vaultAddress: vault.contractId,
    action,
    amountStroops: units.toString(),
    ...(vault.abiKind === 'defindex_vault' ? { minAmountStroops: requested.toString() } : {}),
  };
}
