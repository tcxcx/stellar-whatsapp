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
const BLEND_V2_RATE_SCALAR = 1_000_000_000_000n;

type SimulateContractReadOutcome =
  | { readonly ok: true; readonly retvalXdr?: string }
  | { readonly ok: false; readonly reason: string };

function readRecordField(container: unknown, key: string): unknown {
  if (container instanceof Map) {
    return container.get(key);
  }
  if (container !== null && typeof container === 'object') {
    return Reflect.get(container, key);
  }
  return undefined;
}

function toBigIntStrict(value: unknown): bigint | undefined {
  if (typeof value === 'bigint') {
    return value;
  }
  if (typeof value === 'number' && Number.isInteger(value)) {
    return BigInt(value);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^-?\d+$/.test(trimmed)) {
      return BigInt(trimmed);
    }
  }
  return undefined;
}

function toNonNegativeInteger(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) {
    return value;
  }
  if (typeof value === 'bigint' && value >= 0n && value <= BigInt(Number.MAX_SAFE_INTEGER)) {
    return Number(value);
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    if (Number.isSafeInteger(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return undefined;
}

function readBlendSupplyBTokens(supply: unknown, reserveIndex: number): bigint | undefined {
  if (supply instanceof Map) {
    const candidates: readonly unknown[] = [
      reserveIndex,
      BigInt(reserveIndex),
      String(reserveIndex),
    ];
    for (const candidate of candidates) {
      if (supply.has(candidate)) {
        return toBigIntStrict(supply.get(candidate));
      }
    }
    return 0n;
  }
  if (supply !== null && typeof supply === 'object' && !Array.isArray(supply)) {
    const key = String(reserveIndex);
    if (!Object.prototype.hasOwnProperty.call(supply, key)) {
      return 0n;
    }
    return toBigIntStrict(Reflect.get(supply, key));
  }
  return undefined;
}

async function simulateContractRead(input: {
  readonly fetchFn: typeof fetch;
  readonly rpcUrl: string;
  readonly networkPassphrase: string;
  readonly contractId: string;
  readonly functionName: string;
  readonly args: readonly xdr.ScVal[];
}): Promise<SimulateContractReadOutcome> {
  const tx = new TransactionBuilder(new Account(READ_ONLY_DUMMY_PUBLIC_KEY, '0'), {
    fee: BASE_FEE,
    networkPassphrase: input.networkPassphrase,
  })
    .addOperation(
      Operation.invokeHostFunction({
        func: xdr.HostFunction.hostFunctionTypeInvokeContract(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(input.contractId).toScAddress(),
            functionName: input.functionName,
            args: [...input.args],
          })
        ),
        auth: [],
      })
    )
    .setTimeout(30)
    .build();

  let response: Response;
  try {
    response = await input.fetchFn(input.rpcUrl, {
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
    return { ok: false, reason: 'rpc_unavailable' };
  }

  if (!response.ok) {
    return { ok: false, reason: `rpc_http_${response.status}` };
  }

  const json = (await response.json().catch(() => null)) as {
    readonly error?: unknown;
    readonly result?: {
      readonly error?: string;
      readonly results?: ReadonlyArray<{ readonly xdr?: string }>;
    };
  } | null;

  if (!json || json.error || !json.result) {
    return { ok: false, reason: 'rpc_error' };
  }

  if (json.result.error) {
    return { ok: false, reason: 'vault_not_deployed_or_reverted' };
  }

  return { ok: true, retvalXdr: json.result.results?.[0]?.xdr };
}

function buildBalanceFailure(
  network: StellarNetwork,
  vaultAddress: string,
  ownerAddress: string,
  reason: string
): ReadStellarVaultBalanceResult {
  return {
    ok: false,
    deployed: false,
    network,
    vaultAddress,
    ownerAddress,
    sharesRaw: '0',
    decimals: 7,
    reason,
  };
}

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
    return buildBalanceFailure(
      input.network,
      vaultAddress,
      ownerAddress,
      'unpinned_vault_contract'
    );
  }

  if (
    StrKey.isValidMuxedContract(ownerAddress) ||
    (!StrKey.isValidContract(ownerAddress) && !StrKey.isValidEd25519PublicKey(ownerAddress))
  ) {
    return buildBalanceFailure(input.network, vaultAddress, ownerAddress, 'invalid_owner_address');
  }

  const net = getStellarNetworkContracts(input.network);
  const rpcUrl = (input.sorobanRpcUrl ?? net.sorobanRpcUrl).trim();
  const fetchFn: typeof fetch =
    input.fetchImpl ?? (((u, init) => globalThis.fetch(u, init)) as typeof fetch);

  switch (pinned.abiKind) {
    case 'defindex_vault': {
      const sim = await simulateContractRead({
        fetchFn,
        rpcUrl,
        networkPassphrase: net.networkPassphrase,
        contractId: pinned.contractId,
        functionName: 'balance',
        args: [xdr.ScVal.scvAddress(Address.fromString(ownerAddress).toScAddress())],
      });
      if (!sim.ok) {
        return buildBalanceFailure(input.network, pinned.contractId, ownerAddress, sim.reason);
      }
      if (!sim.retvalXdr) {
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
        const raw: unknown = scValToNative(xdr.ScVal.fromXdr(sim.retvalXdr, 'base64'));
        const balance = toBigIntStrict(raw);
        if (balance === undefined) {
          return buildBalanceFailure(
            input.network,
            pinned.contractId,
            ownerAddress,
            'malformed_balance_response'
          );
        }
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
        return buildBalanceFailure(
          input.network,
          pinned.contractId,
          ownerAddress,
          'malformed_balance_response'
        );
      }
    }
    case 'blend_v2_pool': {
      const [positionsSim, reserveSim] = await Promise.all([
        simulateContractRead({
          fetchFn,
          rpcUrl,
          networkPassphrase: net.networkPassphrase,
          contractId: pinned.contractId,
          functionName: 'get_positions',
          args: [xdr.ScVal.scvAddress(Address.fromString(ownerAddress).toScAddress())],
        }),
        simulateContractRead({
          fetchFn,
          rpcUrl,
          networkPassphrase: net.networkPassphrase,
          contractId: pinned.contractId,
          functionName: 'get_reserve',
          args: [xdr.ScVal.scvAddress(Address.fromString(pinned.assetContractId).toScAddress())],
        }),
      ]);

      if (!positionsSim.ok) {
        return buildBalanceFailure(
          input.network,
          pinned.contractId,
          ownerAddress,
          positionsSim.reason
        );
      }
      if (!reserveSim.ok) {
        return buildBalanceFailure(
          input.network,
          pinned.contractId,
          ownerAddress,
          reserveSim.reason
        );
      }
      if (!reserveSim.retvalXdr) {
        return buildBalanceFailure(
          input.network,
          pinned.contractId,
          ownerAddress,
          'malformed_balance_response'
        );
      }
      if (!positionsSim.retvalXdr) {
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
        const reserve: unknown = scValToNative(xdr.ScVal.fromXdr(reserveSim.retvalXdr, 'base64'));
        const positions: unknown = scValToNative(
          xdr.ScVal.fromXdr(positionsSim.retvalXdr, 'base64')
        );

        const reserveIndex = toNonNegativeInteger(
          readRecordField(readRecordField(reserve, 'config'), 'index')
        );
        const bRate = toBigIntStrict(readRecordField(readRecordField(reserve, 'data'), 'b_rate'));
        const supply = readRecordField(positions, 'supply');

        if (reserveIndex === undefined || bRate === undefined || bRate < 0n) {
          return buildBalanceFailure(
            input.network,
            pinned.contractId,
            ownerAddress,
            'malformed_balance_response'
          );
        }
        const bTokens = readBlendSupplyBTokens(supply, reserveIndex);
        if (bTokens === undefined) {
          return buildBalanceFailure(
            input.network,
            pinned.contractId,
            ownerAddress,
            'malformed_balance_response'
          );
        }

        const underlying = bTokens > 0n ? (bTokens * bRate) / BLEND_V2_RATE_SCALAR : 0n;
        return {
          ok: true,
          deployed: true,
          network: input.network,
          vaultAddress: pinned.contractId,
          ownerAddress,
          sharesRaw: underlying.toString(),
          decimals: 7,
        };
      } catch {
        return buildBalanceFailure(
          input.network,
          pinned.contractId,
          ownerAddress,
          'malformed_balance_response'
        );
      }
    }
    default: {
      const exhaustive: never = pinned.abiKind;
      return buildBalanceFailure(
        input.network,
        pinned.contractId,
        ownerAddress,
        `unsupported_vault_abi_${String(exhaustive)}`
      );
    }
  }
}
