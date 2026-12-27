import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  nativeToScVal,
  scValToNative,
  StrKey,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import {
  findPinnedStellarYieldVault,
  getStellarNetworkContracts,
  STELLAR_YIELD_VAULTS,
  type StellarNetwork,
  type StellarYieldVaultDescriptor,
} from './constants';
import { callSorobanJsonRpc, type StellarFetch } from './stellar-rpc';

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

const READ_ONLY_PUBLIC_KEY = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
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

  const net = getStellarNetworkContracts(network);
  const rpcUrl = input.sorobanRpcUrl?.trim() || net.sorobanRpcUrl;
  if (!URL.canParse(rpcUrl) || new URL(rpcUrl).protocol !== 'https:')
    return failure('invalid_rpc_url');
  const contract = new Contract(pinned.contractId);
  const address = new Address(ownerAddress).toScVal();
  let ledger: number | undefined;
  async function read(method: string, ...args: xdr.ScVal[]): Promise<unknown> {
    const tx = new TransactionBuilder(new Account(READ_ONLY_PUBLIC_KEY, '0'), {
      fee: BASE_FEE,
      networkPassphrase: net.networkPassphrase,
    })
      .addOperation(contract.call(method, ...args))
      .setTimeout(30)
      .build();
    const result = await callSorobanJsonRpc<{
      latestLedger: number;
      error?: unknown;
      restorePreamble?: unknown;
      results?: { xdr: string }[];
    }>(input.fetchImpl ?? fetch, rpcUrl, 'simulateTransaction', { transaction: tx.toXdr() });
    if (result.error || result.restorePreamble) throw new Error('vault_not_deployed_or_reverted');
    if (
      !Number.isSafeInteger(result.latestLedger) ||
      result.latestLedger <= 0 ||
      result.results?.length !== 1 ||
      typeof result.results[0]?.xdr !== 'string'
    )
      throw new Error('malformed_balance_response');
    if (ledger !== undefined && ledger !== result.latestLedger)
      throw new Error('inconsistent_ledger');
    ledger = result.latestLedger;
    return scValToNative(xdr.ScVal.fromXdr(result.results[0].xdr, 'base64'));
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
        'malformed_balance_response',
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
  const net = getStellarNetworkContracts(input.network);
  if (!vault || vault.assetContractId !== net.usdcSac || !/^[a-f0-9]{64}$/i.test(input.txHash))
    return null;
  const rpc = input.sorobanRpcUrl?.trim() || net.sorobanRpcUrl;
  if (!URL.canParse(rpc) || new URL(rpc).protocol !== 'https:') return null;
  try {
    const result = await callSorobanJsonRpc<{
      status: string;
      txHash: string;
      ledger: number;
      resultMetaXdr: string;
    }>(input.fetchImpl ?? fetch, rpc, 'getTransaction', { hash: input.txHash });
    if (
      result.status !== 'SUCCESS' ||
      result.txHash.toLowerCase() !== input.txHash.toLowerCase() ||
      !Number.isSafeInteger(result.ledger) ||
      result.ledger <= 0 ||
      (input.ledger !== undefined && input.ledger !== result.ledger)
    )
      return null;
    const meta = xdr.TransactionMeta.fromXdr(result.resultMetaXdr, 'base64');
    const events =
      meta.type === 'v4'
        ? meta.v4.operations.flatMap((op) => op.events)
        : meta.type === 'v3'
          ? (meta.v3.sorobanMeta?.events ?? [])
          : [];
    const [from, to] =
      input.action === 'deposit'
        ? [input.ownerAddress, vault.contractId]
        : [vault.contractId, input.ownerAddress];
    let amount: bigint | undefined;
    for (const event of events) {
      if (
        event.type.name !== 'contract' ||
        !event.contractId ||
        StrKey.encodeContract(event.contractId.toBytes()) !== vault.assetContractId
      )
        continue;
      const { topics, data } = event.body.v0;
      if (
        topics[0]?.type !== 'scvSymbol' ||
        scValToNative(topics[0]) !== 'transfer' ||
        topics[1]?.type !== 'scvAddress' ||
        scValToNative(topics[1]) !== from ||
        topics[2]?.type !== 'scvAddress' ||
        scValToNative(topics[2]) !== to
      )
        continue;
      const decoded: unknown = scValToNative(data);
      const raw = record(decoded) ? decoded['amount'] : decoded;
      if (amount !== undefined || !nonNegative(raw) || raw === 0n) return null;
      amount = raw;
    }
    return amount ? { amountMinor: amount.toString(), ledger: result.ledger } : null;
  } catch {
    return null;
  }
}
