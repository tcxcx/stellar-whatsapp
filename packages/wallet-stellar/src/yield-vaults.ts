import {
  Account,
  Address,
  BASE_FEE,
  Operation,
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

export interface ReadStellarVaultBalanceInput {
  readonly network: StellarNetwork;
  readonly vaultAddress: string;
  readonly ownerAddress: string;
  readonly sorobanRpcUrl?: string;
  readonly fetchImpl?: typeof fetch;
}

export interface ReadStellarVaultBalanceResult {
  readonly ok: boolean;
  readonly deployed: boolean;
  readonly network: StellarNetwork;
  readonly vaultAddress: string;
  readonly ownerAddress: string;
  readonly sharesRaw: string;
  readonly decimals: 7;
  readonly reason?: string;
}

const READ_ONLY_DUMMY_PUBLIC_KEY = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const RPC_TIMEOUT_MS = 10_000;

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

export async function readStellarVaultBalance(
  input: ReadStellarVaultBalanceInput
): Promise<ReadStellarVaultBalanceResult> {
  const vaultAddress = input.vaultAddress.trim();
  const ownerAddress = input.ownerAddress.trim();

  const pinned = findPinnedStellarYieldVault(input.network, vaultAddress);
  if (!pinned) {
    return {
      ok: false,
      deployed: false,
      network: input.network,
      vaultAddress,
      ownerAddress,
      sharesRaw: '0',
      decimals: 7,
      reason: 'unpinned_vault_contract',
    };
  }

  if (
    StrKey.isValidMuxedContract(ownerAddress) ||
    (!StrKey.isValidContract(ownerAddress) && !StrKey.isValidEd25519PublicKey(ownerAddress))
  ) {
    return {
      ok: false,
      deployed: false,
      network: input.network,
      vaultAddress,
      ownerAddress,
      sharesRaw: '0',
      decimals: 7,
      reason: 'invalid_owner_address',
    };
  }

  const net = getStellarNetworkContracts(input.network);
  const rpcUrl = (input.sorobanRpcUrl ?? net.sorobanRpcUrl).trim();
  const fetchFn: typeof fetch =
    input.fetchImpl ?? (((u, init) => globalThis.fetch(u, init)) as typeof fetch);

  const tx = new TransactionBuilder(new Account(READ_ONLY_DUMMY_PUBLIC_KEY, '0'), {
    fee: BASE_FEE,
    networkPassphrase: net.networkPassphrase,
  })
    .addOperation(
      Operation.invokeHostFunction({
        func: xdr.HostFunction.hostFunctionTypeInvokeContract(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(pinned.contractId).toScAddress(),
            functionName: 'balance',
            args: [xdr.ScVal.scvAddress(Address.fromString(ownerAddress).toScAddress())],
          })
        ),
        auth: [],
      })
    )
    .setTimeout(30)
    .build();

  let response: Response;
  try {
    response = await fetchFn(rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'simulateTransaction',
        params: { transaction: tx.toXdr() },
      }),
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });
  } catch {
    return {
      ok: false,
      deployed: false,
      network: input.network,
      vaultAddress: pinned.contractId,
      ownerAddress,
      sharesRaw: '0',
      decimals: 7,
      reason: 'rpc_unavailable',
    };
  }

  if (!response.ok) {
    return {
      ok: false,
      deployed: false,
      network: input.network,
      vaultAddress: pinned.contractId,
      ownerAddress,
      sharesRaw: '0',
      decimals: 7,
      reason: `rpc_http_${response.status}`,
    };
  }

  const json = (await response.json().catch(() => null)) as {
    readonly error?: unknown;
    readonly result?: {
      readonly error?: string;
      readonly results?: ReadonlyArray<{ readonly xdr?: string }>;
    };
  } | null;

  if (!json || json.error || !json.result) {
    return {
      ok: false,
      deployed: false,
      network: input.network,
      vaultAddress: pinned.contractId,
      ownerAddress,
      sharesRaw: '0',
      decimals: 7,
      reason: 'rpc_error',
    };
  }

  if (json.result.error) {
    return {
      ok: false,
      deployed: false,
      network: input.network,
      vaultAddress: pinned.contractId,
      ownerAddress,
      sharesRaw: '0',
      decimals: 7,
      reason: 'vault_not_deployed_or_reverted',
    };
  }

  const retvalXdr = json.result.results?.[0]?.xdr;
  if (!retvalXdr) {
    return {
      ok: true,
      deployed: true,
      network: input.network,
      vaultAddress: pinned.contractId,
      ownerAddress,
      sharesRaw: '0',
      decimals: 7,
    };
  }

  try {
    const raw = scValToNative(xdr.ScVal.fromXdr(retvalXdr, 'base64')) as bigint | number | string;
    const balance = BigInt(raw);
    return {
      ok: true,
      deployed: true,
      network: input.network,
      vaultAddress: pinned.contractId,
      ownerAddress,
      sharesRaw: (balance >= 0n ? balance : 0n).toString(),
      decimals: 7,
    };
  } catch {
    return {
      ok: false,
      deployed: false,
      network: input.network,
      vaultAddress: pinned.contractId,
      ownerAddress,
      sharesRaw: '0',
      decimals: 7,
      reason: 'malformed_balance_response',
    };
  }
}
