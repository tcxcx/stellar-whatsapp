import { Address, nativeToScVal, scValToNative, StrKey, type xdr } from '@stellar/stellar-sdk';
import {
  findPinnedStellarYieldVault,
  getStellarNetworkContracts,
  STELLAR_YIELD_VAULTS,
  type StellarNetwork,
  type StellarYieldVaultDescriptor,
} from './constants';
import { readStellarContract, readStellarTransfer, type StellarFetch } from './stellar-rpc';

export interface ReadStellarVaultBalanceInput {
  readonly network: StellarNetwork;
  readonly vaultAddress: string;
  readonly ownerAddress: string;
  readonly sorobanRpcUrl?: string;
  readonly fetchImpl?: StellarFetch;
}

type VaultOwner = Pick<ReadStellarVaultBalanceInput, 'network' | 'vaultAddress' | 'ownerAddress'>;

export type ReadStellarVaultBalanceResult = VaultOwner &
  (
    | {
        readonly ok: true;
        readonly deployed: true;
        readonly sharesRaw: string;
        readonly underlyingRaw: string;
        readonly decimals: 7;
      }
    | { readonly ok: false; readonly deployed: false; readonly reason: string }
  );

const BLEND_V2_RATE_SCALAR = 1_000_000_000_000n;

export function listStellarYieldVaults(
  network: StellarNetwork
): readonly StellarYieldVaultDescriptor[] {
  return STELLAR_YIELD_VAULTS[network];
}

export function getStellarYieldVault(
  network: StellarNetwork,
  vaultIdOrProtocol: string
): StellarYieldVaultDescriptor | undefined {
  const needle = vaultIdOrProtocol.trim();
  if (!needle) return undefined;
  const lower = needle.toLowerCase();
  return STELLAR_YIELD_VAULTS[network].find(
    (vault) =>
      vault.contractId === needle ||
      vault.id.toLowerCase() === lower ||
      vault.protocol.toLowerCase() === lower
  );
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonNegative(value: unknown): value is bigint {
  return typeof value === 'bigint' && value >= 0n;
}

export async function readStellarVaultBalance(
  input: ReadStellarVaultBalanceInput
): Promise<ReadStellarVaultBalanceResult> {
  const { network } = input;
  const vaultAddress = input.vaultAddress.trim();
  const ownerAddress = input.ownerAddress.trim();
  const owner = { network, vaultAddress, ownerAddress };
  const failure = (reason: string) => ({ ...owner, ok: false, deployed: false, reason }) as const;
  const pinned = findPinnedStellarYieldVault(network, vaultAddress);
  if (!pinned) return failure('unpinned_vault_contract');
  if (!StrKey.isValidContract(ownerAddress) && !StrKey.isValidEd25519PublicKey(ownerAddress))
    return failure('invalid_owner_address');

  const { contractId } = pinned;
  const address = new Address(ownerAddress).toScVal();
  let ledger: number | undefined;
  async function read(method: string, ...args: xdr.ScVal[]): Promise<unknown> {
    const answer = await readStellarContract(input, contractId, method, ...args);
    if (!answer) throw new Error('vault_not_deployed_or_reverted');
    if (ledger !== undefined && ledger !== answer.ledger) throw new Error('inconsistent_ledger');
    ledger = answer.ledger;
    return scValToNative(answer.value);
  }

  try {
    let shares: bigint, underlying: bigint;
    if (pinned.abiKind === 'defindex_vault') {
      const [balance, assets] = await Promise.all([read('balance', address), read('get_assets')]);
      if (
        !nonNegative(balance) ||
        !Array.isArray(assets) ||
        assets.length !== 1 ||
        !record(assets[0]) ||
        assets[0]['address'] !== pinned.assetContractId
      )
        return failure('malformed_balance_response');
      shares = balance;
      underlying = 0n;
      if (shares > 0n) {
        const amounts = await read(
          'get_asset_amounts_per_shares',
          nativeToScVal(shares, { type: 'i128' })
        );
        if (!Array.isArray(amounts) || amounts.length !== 1 || !nonNegative(amounts[0]))
          return failure('malformed_balance_response');
        underlying = amounts[0];
      }
    } else {
      const [positions, reserve] = await Promise.all([
        read('get_positions', address),
        read('get_reserve', new Address(pinned.assetContractId).toScVal()),
      ]);
      const data = record(reserve) && reserve['data'];
      const config = record(reserve) && reserve['config'];
      const supply = record(positions) && positions['supply'];
      if (
        !record(reserve) ||
        reserve['asset'] !== pinned.assetContractId ||
        !record(data) ||
        !record(config) ||
        config['decimals'] !== pinned.decimals ||
        config['enabled'] !== true ||
        !record(supply)
      )
        return failure('malformed_balance_response');
      const index = config['index'],
        bRate = data['b_rate'];
      if (
        typeof index !== 'number' ||
        !Number.isSafeInteger(index) ||
        index < 0 ||
        !nonNegative(bRate) ||
        bRate === 0n
      )
        return failure('malformed_balance_response');
      const bTokens = Object.hasOwn(supply, index) ? supply[String(index)] : 0n;
      if (!nonNegative(bTokens)) return failure('malformed_balance_response');
      shares = bTokens;
      underlying = (shares * bRate) / BLEND_V2_RATE_SCALAR;
    }
    return {
      ...owner,
      ok: true,
      deployed: true,
      sharesRaw: shares.toString(),
      underlyingRaw: underlying.toString(),
      decimals: pinned.decimals,
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : '';
    return failure(
      [
        'vault_not_deployed_or_reverted',
        'inconsistent_ledger',
        'malformed_contract_response',
        'invalid_rpc_url',
      ].includes(reason)
        ? reason
        : 'rpc_unavailable'
    );
  }
}

export async function readStellarVaultTransfer(
  input: ReadStellarVaultBalanceInput & {
    readonly txHash: string;
    readonly ledger?: number;
    readonly action: 'deposit' | 'withdraw';
  }
): Promise<{ amountMinor: string; ledger: number } | null> {
  const vault = findPinnedStellarYieldVault(input.network, input.vaultAddress);
  if (vault?.assetContractId !== getStellarNetworkContracts(input.network).usdcSac) return null;
  const [from, to] =
    input.action === 'deposit'
      ? [input.ownerAddress, vault.contractId]
      : [vault.contractId, input.ownerAddress];
  return readStellarTransfer({ ...input, token: vault.assetContractId, from, to });
}
