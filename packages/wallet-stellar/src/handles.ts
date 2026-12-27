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
  getStellarNetworkContracts,
  SOROBAN_DOMAINS_REGISTRIES,
  type StellarNetwork,
} from './constants';
import {
  assertSafeStellarHttpsUrl,
  fetchSafeStellarHttps,
  normalizeSafeAnchorDomain,
  parseStellarToml,
} from './sep-anchor';

export type StellarHandleKind = 'sep2_federation' | 'soroban_domain';

export type ParsedStellarHandle =
  | {
      readonly kind: 'sep2_federation';
      readonly name: string;
      readonly domain: string;
      readonly normalized: string;
    }
  | {
      readonly kind: 'soroban_domain';
      readonly labels: readonly string[];
      readonly tld: 'xlm';
      readonly normalized: string;
    };

export interface ResolveStellarHandleInput {
  readonly handle: string;
  readonly network?: StellarNetwork;
  readonly registryContractId?: string;
  readonly sorobanRpcUrl?: string;
  readonly fetchImpl?: typeof fetch;
}

export type ResolvedStellarHandle =
  | {
      readonly ok: true;
      readonly kind: 'sep2_federation';
      readonly handle: string;
      readonly accountId: string;
      readonly memoType?: string;
      readonly memo?: string;
      readonly federationServer: string;
    }
  | {
      readonly ok: true;
      readonly kind: 'soroban_domain';
      readonly handle: string;
      readonly accountId: string;
      readonly registryContractId: string;
    }
  | {
      readonly ok: false;
      readonly kind: StellarHandleKind | 'invalid';
      readonly handle: string;
      readonly reason: string;
    };

export interface DetectHandleAddressChangeInput {
  readonly handle: string;
  readonly previousAddress?: string | null;
  readonly resolvedAddress: string;
}

export interface HandleAddressChangeResult {
  readonly changed: boolean;
  readonly handle: string;
  readonly previousAddress?: string;
  readonly resolvedAddress: string;
  readonly warningCode?: 'HANDLE_DESTINATION_CHANGED';
}

const SEP2_HANDLE_RE = /^([^*\s@]+)\*([a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+)$/;
const SOROBAN_DOMAIN_RE =
  /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*)\.xlm$/i;
const READ_ONLY_DUMMY_PUBLIC_KEY = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const HANDLE_FETCH_TIMEOUT_MS = 10_000;

const KECCAK_RC: readonly bigint[] = [
  0x0000000000000001n,
  0x0000000000008082n,
  0x800000000000808an,
  0x8000000080008000n,
  0x000000000000808bn,
  0x0000000080000001n,
  0x8000000080008081n,
  0x8000000000008009n,
  0x000000000000008an,
  0x0000000000000088n,
  0x0000000080008009n,
  0x000000008000000an,
  0x000000008000808bn,
  0x800000000000008bn,
  0x8000000000008089n,
  0x8000000000008003n,
  0x8000000000008002n,
  0x8000000000000080n,
  0x000000000000800an,
  0x800000008000000an,
  0x8000000080008081n,
  0x8000000000008080n,
  0x0000000080000001n,
  0x8000000080008008n,
];

const KECCAK_ROTC: readonly number[] = [
  1, 3, 6, 10, 15, 21, 28, 36, 45, 55, 2, 14, 27, 41, 56, 8, 25, 43, 62, 18, 39, 61, 20, 44,
];

const KECCAK_PILN: readonly number[] = [
  10, 7, 11, 17, 18, 3, 5, 16, 8, 21, 24, 4, 15, 23, 19, 13, 12, 2, 20, 14, 22, 9, 6, 1,
];

const U64_MASK = 0xffffffffffffffffn;

function rotl64(x: bigint, shift: number): bigint {
  const s = BigInt(shift);
  return ((x << s) | (x >> (64n - s))) & U64_MASK;
}

function keccakF1600(state: BigUint64Array): void {
  const bc = new BigUint64Array(5);
  for (let round = 0; round < 24; round += 1) {
    for (let i = 0; i < 5; i += 1) {
      bc[i] =
        (state[i] ?? 0n) ^
        (state[i + 5] ?? 0n) ^
        (state[i + 10] ?? 0n) ^
        (state[i + 15] ?? 0n) ^
        (state[i + 20] ?? 0n);
    }
    for (let i = 0; i < 5; i += 1) {
      const t = (bc[(i + 4) % 5] ?? 0n) ^ rotl64(bc[(i + 1) % 5] ?? 0n, 1);
      for (let j = 0; j < 25; j += 5) {
        state[j + i] = ((state[j + i] ?? 0n) ^ t) & U64_MASK;
      }
    }

    let t = state[1] ?? 0n;
    for (let i = 0; i < 24; i += 1) {
      const j = KECCAK_PILN[i] ?? 0;
      bc[0] = state[j] ?? 0n;
      state[j] = rotl64(t, KECCAK_ROTC[i] ?? 0);
      t = bc[0] ?? 0n;
    }

    for (let j = 0; j < 25; j += 5) {
      for (let i = 0; i < 5; i += 1) {
        bc[i] = state[j + i] ?? 0n;
      }
      for (let i = 0; i < 5; i += 1) {
        state[j + i] =
          ((bc[i] ?? 0n) ^ (~(bc[(i + 1) % 5] ?? 0n) & (bc[(i + 2) % 5] ?? 0n))) & U64_MASK;
      }
    }

    state[0] = ((state[0] ?? 0n) ^ (KECCAK_RC[round] ?? 0n)) & U64_MASK;
  }
}

export function keccak256Bytes(input: Uint8Array): Uint8Array {
  const rate = 136;
  const state = new BigUint64Array(25);
  const blockCount = Math.floor(input.length / rate) + 1;
  const padded = new Uint8Array(blockCount * rate);
  padded.set(input, 0);
  padded[input.length] = 0x01;
  padded[padded.length - 1] = (padded[padded.length - 1] ?? 0) | 0x80;

  const view = new DataView(padded.buffer, padded.byteOffset, padded.byteLength);
  for (let offset = 0; offset < padded.length; offset += rate) {
    for (let lane = 0; lane < rate / 8; lane += 1) {
      const word = view.getBigUint64(offset + lane * 8, true);
      state[lane] = ((state[lane] ?? 0n) ^ word) & U64_MASK;
    }
    keccakF1600(state);
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let lane = 0; lane < 4; lane += 1) {
    outView.setBigUint64(lane * 8, state[lane] ?? 0n, true);
  }
  return out;
}

export function computeSorobanDomainNode(domain: string): Uint8Array {
  const encoder = new TextEncoder();
  const parts = domain.trim().toLowerCase().split('.').reverse();
  const tld = parts.shift();
  const rootLabel = parts.shift();
  if (!tld || !rootLabel) {
    throw new Error(`Invalid Soroban domain "${domain}".`);
  }
  const combined = new Uint8Array(64);
  combined.set(keccak256Bytes(encoder.encode(tld)), 0);
  combined.set(keccak256Bytes(encoder.encode(rootLabel)), 32);
  let node = keccak256Bytes(combined);
  for (const sub of parts) {
    const next = new Uint8Array(64);
    next.set(keccak256Bytes(node), 0);
    next.set(keccak256Bytes(encoder.encode(sub)), 32);
    node = keccak256Bytes(next);
  }
  return node;
}

export function parseStellarHandle(input: string): ParsedStellarHandle | null {
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > 255) {
    return null;
  }

  const sep2Match = SEP2_HANDLE_RE.exec(trimmed);
  if (sep2Match) {
    const name = sep2Match[1];
    const domain = sep2Match[2]?.toLowerCase();
    if (!name || !domain) return null;
    return {
      kind: 'sep2_federation',
      name,
      domain,
      normalized: `${name}*${domain}`,
    };
  }

  const domainMatch = SOROBAN_DOMAIN_RE.exec(trimmed);
  if (domainMatch) {
    const lower = trimmed.toLowerCase();
    const labels = lower.split('.');
    return {
      kind: 'soroban_domain',
      labels: labels.slice(0, -1),
      tld: 'xlm',
      normalized: lower,
    };
  }

  return null;
}

export function isStellarHandle(input: string): boolean {
  return parseStellarHandle(input) !== null;
}

function isValidResolvedStellarAccountId(accountId: string): boolean {
  if (StrKey.isValidMuxedContract(accountId)) {
    return false;
  }
  return StrKey.isValidEd25519PublicKey(accountId) || StrKey.isValidContract(accountId);
}

function extractSorobanDomainAddress(decoded: unknown): string | null {
  if (typeof decoded === 'string' && isValidResolvedStellarAccountId(decoded)) {
    return decoded;
  }
  if (Array.isArray(decoded)) {
    for (const item of decoded) {
      const found = extractSorobanDomainAddress(item);
      if (found) return found;
    }
    return null;
  }
  if (decoded && typeof decoded === 'object') {
    const record = decoded as Record<string, unknown>;
    if (
      typeof record['address'] === 'string' &&
      isValidResolvedStellarAccountId(record['address'])
    ) {
      return record['address'];
    }
  }
  return null;
}

async function resolveSep2FederationHandle(
  parsed: Extract<ParsedStellarHandle, { readonly kind: 'sep2_federation' }>,
  fetchFn: typeof fetch
): Promise<ResolvedStellarHandle> {
  let safeDomain: string;
  try {
    safeDomain = normalizeSafeAnchorDomain(parsed.domain);
  } catch (err) {
    return {
      ok: false,
      kind: 'sep2_federation',
      handle: parsed.normalized,
      reason: err instanceof Error ? err.message : 'invalid_federation_domain',
    };
  }

  const tomlUrl = `https://${safeDomain}/.well-known/stellar.toml`;
  let tomlRes: Response;
  try {
    tomlRes = await fetchSafeStellarHttps(
      fetchFn,
      tomlUrl,
      {
        method: 'GET',
        headers: { accept: 'text/plain, */*' },
        signal: AbortSignal.timeout(HANDLE_FETCH_TIMEOUT_MS),
      },
      'SEP-2 stellar.toml'
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    return {
      ok: false,
      kind: 'sep2_federation',
      handle: parsed.normalized,
      reason: message.startsWith('SECURITY_BLOCK:') ? message : 'stellar_toml_unreachable',
    };
  }

  if (!tomlRes.ok) {
    return {
      ok: false,
      kind: 'sep2_federation',
      handle: parsed.normalized,
      reason: `stellar_toml_http_${tomlRes.status}`,
    };
  }

  const toml = parseStellarToml(await tomlRes.text());
  if (!toml.federationServer) {
    return {
      ok: false,
      kind: 'sep2_federation',
      handle: parsed.normalized,
      reason: 'federation_server_not_configured',
    };
  }

  let federationServer: string;
  try {
    federationServer = assertSafeStellarHttpsUrl(toml.federationServer, 'FEDERATION_SERVER');
  } catch (err) {
    return {
      ok: false,
      kind: 'sep2_federation',
      handle: parsed.normalized,
      reason: err instanceof Error ? err.message : 'unsafe_federation_server',
    };
  }

  const queryUrl = new URL(federationServer);
  queryUrl.searchParams.set('q', parsed.normalized);
  queryUrl.searchParams.set('type', 'name');

  let fedRes: Response;
  try {
    fedRes = await fetchSafeStellarHttps(
      fetchFn,
      queryUrl.toString(),
      {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(HANDLE_FETCH_TIMEOUT_MS),
      },
      'FEDERATION_SERVER'
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    return {
      ok: false,
      kind: 'sep2_federation',
      handle: parsed.normalized,
      reason: message.startsWith('SECURITY_BLOCK:') ? message : 'federation_server_unreachable',
    };
  }

  if (fedRes.status === 404) {
    return {
      ok: false,
      kind: 'sep2_federation',
      handle: parsed.normalized,
      reason: 'not_found',
    };
  }
  if (!fedRes.ok) {
    return {
      ok: false,
      kind: 'sep2_federation',
      handle: parsed.normalized,
      reason: `federation_http_${fedRes.status}`,
    };
  }

  const json = (await fedRes.json().catch(() => null)) as Record<string, unknown> | null;
  const accountId = typeof json?.['account_id'] === 'string' ? json['account_id'].trim() : '';
  if (!accountId || !isValidResolvedStellarAccountId(accountId)) {
    return {
      ok: false,
      kind: 'sep2_federation',
      handle: parsed.normalized,
      reason: 'invalid_account_id',
    };
  }

  const memoType = typeof json?.['memo_type'] === 'string' ? json['memo_type'].trim() : undefined;
  const memo =
    typeof json?.['memo'] === 'string'
      ? json['memo'].trim()
      : typeof json?.['memo'] === 'number'
        ? String(json['memo'])
        : undefined;

  return {
    ok: true,
    kind: 'sep2_federation',
    handle: parsed.normalized,
    accountId,
    ...(memoType ? { memoType } : {}),
    ...(memo ? { memo } : {}),
    federationServer,
  };
}

async function resolveSorobanDomainHandle(
  parsed: Extract<ParsedStellarHandle, { readonly kind: 'soroban_domain' }>,
  network: StellarNetwork,
  registryContractIdOverride: string | undefined,
  sorobanRpcUrl: string | undefined,
  fetchFn: typeof fetch
): Promise<ResolvedStellarHandle> {
  const net = getStellarNetworkContracts(network);
  const registry = SOROBAN_DOMAINS_REGISTRIES[network];
  const contractId = registryContractIdOverride?.trim() || registry.registryContractId;
  if (!contractId || !StrKey.isValidContract(contractId)) {
    return {
      ok: false,
      kind: 'soroban_domain',
      handle: parsed.normalized,
      reason: 'soroban_domains_registry_unconfigured',
    };
  }
  const rpcUrl = (sorobanRpcUrl ?? net.sorobanRpcUrl).trim();
  const node = computeSorobanDomainNode(parsed.normalized);
  const recordVariant = parsed.labels.length > 1 ? 'SubDomain' : 'Domain';

  const simTx = new TransactionBuilder(new Account(READ_ONLY_DUMMY_PUBLIC_KEY, '0'), {
    fee: BASE_FEE,
    networkPassphrase: net.networkPassphrase,
  })
    .addOperation(
      Operation.invokeHostFunction({
        func: xdr.HostFunction.hostFunctionTypeInvokeContract(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(contractId).toScAddress(),
            functionName: registry.recordMethod,
            args: [
              xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(recordVariant), xdr.ScVal.scvBytes(node)]),
            ],
          })
        ),
        auth: [],
      })
    )
    .setTimeout(30)
    .build();

  let rpcRes: Response;
  try {
    rpcRes = await fetchFn(rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'simulateTransaction',
        params: { transaction: simTx.toXdr() },
      }),
      signal: AbortSignal.timeout(HANDLE_FETCH_TIMEOUT_MS),
    });
  } catch {
    return {
      ok: false,
      kind: 'soroban_domain',
      handle: parsed.normalized,
      reason: 'rpc_unavailable',
    };
  }

  if (!rpcRes.ok) {
    return {
      ok: false,
      kind: 'soroban_domain',
      handle: parsed.normalized,
      reason: 'rpc_unavailable',
    };
  }

  const json = (await rpcRes.json().catch(() => null)) as {
    readonly error?: unknown;
    readonly result?: {
      readonly error?: string;
      readonly results?: ReadonlyArray<{ readonly xdr?: string }>;
    };
  } | null;

  if (!json || json.error || !json.result) {
    return {
      ok: false,
      kind: 'soroban_domain',
      handle: parsed.normalized,
      reason: 'rpc_unavailable',
    };
  }

  if (json.result.error) {
    return {
      ok: false,
      kind: 'soroban_domain',
      handle: parsed.normalized,
      reason: 'not_found',
    };
  }

  const retvalXdr = json.result.results?.[0]?.xdr;
  if (!retvalXdr) {
    return {
      ok: false,
      kind: 'soroban_domain',
      handle: parsed.normalized,
      reason: 'not_found',
    };
  }

  try {
    const decoded = scValToNative(xdr.ScVal.fromXdr(retvalXdr, 'base64'));
    const accountId = extractSorobanDomainAddress(decoded);
    if (!accountId) {
      return {
        ok: false,
        kind: 'soroban_domain',
        handle: parsed.normalized,
        reason: 'not_found',
      };
    }
    return {
      ok: true,
      kind: 'soroban_domain',
      handle: parsed.normalized,
      accountId,
      registryContractId: contractId,
    };
  } catch {
    return {
      ok: false,
      kind: 'soroban_domain',
      handle: parsed.normalized,
      reason: 'not_found',
    };
  }
}

export async function resolveStellarHandle(
  input: ResolveStellarHandleInput
): Promise<ResolvedStellarHandle> {
  const parsed = parseStellarHandle(input.handle);
  if (!parsed) {
    return {
      ok: false,
      kind: 'invalid',
      handle: input.handle.trim(),
      reason: 'invalid_handle_format',
    };
  }

  const fetchFn: typeof fetch =
    input.fetchImpl ?? (((u, init) => globalThis.fetch(u, init)) as typeof fetch);

  if (parsed.kind === 'sep2_federation') {
    return resolveSep2FederationHandle(parsed, fetchFn);
  }
  return resolveSorobanDomainHandle(
    parsed,
    input.network ?? 'stellar-mainnet',
    input.registryContractId,
    input.sorobanRpcUrl,
    fetchFn
  );
}

export function detectHandleAddressChange(
  input: DetectHandleAddressChangeInput
): HandleAddressChangeResult {
  const handle = input.handle.trim();
  const previous = input.previousAddress?.trim() || undefined;
  const resolved = input.resolvedAddress.trim();

  if (previous && previous !== resolved) {
    return {
      changed: true,
      handle,
      previousAddress: previous,
      resolvedAddress: resolved,
      warningCode: 'HANDLE_DESTINATION_CHANGED',
    };
  }

  return {
    changed: false,
    handle,
    ...(previous ? { previousAddress: previous } : {}),
    resolvedAddress: resolved,
  };
}
