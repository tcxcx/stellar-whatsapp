import { STELLAR_EXCHANGE_ROUTERS } from '@stellar-whatsapp/wallet-stellar';
import type { StellarRavenKnowledgeProvider } from './index';
import { assertReadOnlyKnowledgePayload, createStellarRavenKnowledgeProvider } from './index';

export type StellarCounterpartyNetwork = 'stellar-testnet' | 'stellar-mainnet';

export type StellarCounterpartyAddressKind =
  | 'stellar_classic'
  | 'stellar_contract'
  | 'evm'
  | 'handle'
  | 'unknown';

export type StellarCounterpartyRiskLevel = 'low' | 'medium' | 'high';

export type StellarRavenEnrichmentStatus = 'enriched' | 'unauthenticated' | 'unavailable';

export interface StellarContractInspectionResult {
  readonly deployed: boolean;
  readonly wasmHash?: string;
  readonly vulnerable?: boolean;
}

export interface StellarCounterpartyRiskInput {
  readonly address?: string;
  readonly handle?: string;
  readonly counterpartyLabel?: string;
  readonly network?: StellarCounterpartyNetwork;
  readonly sorobanRpcUrl?: string;
  readonly horizonUrl?: string;
  readonly ravenProvider?: StellarRavenKnowledgeProvider | null;
  readonly ravenToken?: string;
  readonly ravenEndpoint?: string;
  readonly inspectContract?: (address: string) => Promise<StellarContractInspectionResult>;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => Date;
}

export interface StellarCounterpartyRiskAssessment {
  readonly riskLevel: StellarCounterpartyRiskLevel;
  readonly addressKind: StellarCounterpartyAddressKind;
  readonly accountExists?: boolean;
  readonly signersCount?: number;
  readonly hasUsdcTrustline?: boolean;
  readonly contractVerified?: boolean;
  readonly vulnerableContractDetected: boolean;
  readonly ravenStatus: StellarRavenEnrichmentStatus;
  readonly ravenSummary?: string;
  readonly warnings: readonly string[];
  readonly trustLevel: 'untrusted_external';
  readonly canAuthorizePayments: false;
  readonly assessedAt: string;
}

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

const UPSTREAM_TIMEOUT_MS = 5_000;
const MAX_RAVEN_SUMMARY_CHARS = 500;

const STELLAR_CLASSIC_RE = /^G[A-Z2-7]{55}$/;
const STELLAR_CONTRACT_RE = /^C[A-Z2-7]{55}$/;
const EVM_ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;
const FEDERATION_HANDLE_RE = /^[^\s*]+\*([a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+)$/;
const AT_HANDLE_RE = /^@[a-zA-Z0-9._-]{2,64}$/;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const PHONE_RE = /(?:\+\d[\d\s()-]{6,}\d|\b\d{10,15}\b)/;
const RAVEN_ADVISORY_RISK_RE =
  /\b(scam|phishing|drainer|exploit|compromised|malicious|sanctioned|rug\s?pull|blacklisted|ghsa-[a-z0-9-]+)\b/i;

const APPROVED_OZ_V080_WASM_HASH =
  'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1';

const REJECTED_VULNERABLE_WASM_HASHES: ReadonlySet<string> = new Set([
  '1b5f4534a76322da2ad7c745f6900857a6802b0ca79850c35a03561df997785a',
  '8537b8166c0078440a5324c12f6db48d6340d157c306a54c5ea81405abcc2611',
  '0c0a264d4cc0b3e79b8533e2a2e1f0ed21501a5a3f9f2455d2f18c232940b865',
  '19868df3653d427cafa1c30bdb6cec1ca5c8c815eeabab8a8bae6d83efb1fedd',
  'b62f62217ff256d557513793e9e44317b25b14401a8a6b6149a04d38d72d6c7c',
  'c5509dfa5f022deb8ae621f073adac5fd788feca0b24d15b5f392ab22c2ff222',
]);

const PINNED_CONTRACTS_BY_NETWORK: Record<StellarCounterpartyNetwork, ReadonlySet<string>> = {
  'stellar-testnet': new Set([
    'CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F',
    'CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4',
    'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S',
    'CDBYLFLUNPAYGE3AHZSMB4TFWECFCCHX6CJFMFO6HRPKK2W5PFU2LCKE',
    'CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5',
    'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
    'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
    'CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP',
    'CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY',
    'CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ',
    'CBMVK2JK6NTOT2O4HNQAIQFJY232BHKGLIMXDVQVHIIZKDACXDFZDWHN',
    'CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF',
    STELLAR_EXCHANGE_ROUTERS['stellar-testnet'],
  ]),
  'stellar-mainnet': new Set([
    'CB7HENHJ7NF34I5FFXQK7D5I3WWQRGB5O5XO77D3NXMT7LM7LOKRQ5YR',
    'CBOOZV2BK5OETGL4Q4KGEBESPRLJFN7DOFWDT7OZGLD7EQEZUVOWUEMC',
    'CA5YFFXY2ZKR3676EYNKEH6T7QEMWVGGPV7J2POZ27FNHCQGFKD6AIEN',
    'CD4U2LCISSOJ4JL3OKQDD7F732D67BG3CGHIOSTPWKUNLCYKE4G4MFOT',
    'CDB2CVES2QMAL73US4EEAM43B4V3MBEP4K6I2UM7XZ25O4GGQE5CY3UG',
    'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75',
    'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA',
    'CAE2G5Z77UP7GYPYGFOWFGW7C7J6I4YP2AFGSADRKQY62SYUFLPNFTXL',
    'CACMENFFJPJMSDAJQLX4R7K3SFZIW2LJSE3R2UMLGSWHFHS353FVXAZV',
    'CBZL2IH7F6BIDAA3WBNXYKIXSATJGMSW7K5P5MJ6STX5RXN47TZJDF5T',
    'CDKFHFJIET3A73A2YN4KV7NSV32S6YGQMUFH3DNJXLBWL4SKEGVRNFKI',
    'CCCCIQSDILITHMM7PBSLVDT5MISSY7R26MNZXCX4H7J5JQ5FPIYOGYFS',
    'CA4HEQTL2WPEUYKYKCDOHCDNIV4QHNJ7EL4J4NQ6VADP7SYHVRYZ7AW2',
    'CALUZAZZ6FHENZJBQLSTPBZBZOZMACRIHMAEGSCGJYRC35RA5ZDXTKP2',
    'CATRNPHYKNXAPNLHEYH55REB6YSAJLGCPA4YM6L3WUKSZOPI77M2UMKI',
    'CC75Z72OCE667WVPQOROIWDAGBOXFNJ4VQONQEURL74EYIDLWA4F7FEN',
    STELLAR_EXCHANGE_ROUTERS['stellar-mainnet'],
  ]),
};

const USDC_ISSUERS_BY_NETWORK: Record<StellarCounterpartyNetwork, string> = {
  'stellar-testnet': 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
  'stellar-mainnet': 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
};

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

const RISK_RANK: Record<StellarCounterpartyRiskLevel, number> = {
  low: 0,
  medium: 1,
  high: 2,
};

function elevateRisk(
  current: StellarCounterpartyRiskLevel,
  next: StellarCounterpartyRiskLevel
): StellarCounterpartyRiskLevel {
  return RISK_RANK[next] > RISK_RANK[current] ? next : current;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function containsSecretMaterial(value: string | undefined): boolean {
  if (!value) return false;
  try {
    assertReadOnlyKnowledgePayload(value);
    return false;
  } catch {
    return true;
  }
}

function classifyCounterpartyAddress(input: {
  readonly address: string;
  readonly handle: string;
}): StellarCounterpartyAddressKind {
  if (input.address) {
    if (STELLAR_CLASSIC_RE.test(input.address)) return 'stellar_classic';
    if (STELLAR_CONTRACT_RE.test(input.address)) return 'stellar_contract';
    if (EVM_ADDRESS_RE.test(input.address)) return 'evm';
    if (
      AT_HANDLE_RE.test(input.address) ||
      FEDERATION_HANDLE_RE.test(input.address) ||
      EMAIL_RE.test(input.address) ||
      PHONE_RE.test(input.address)
    ) {
      return 'handle';
    }
    return 'unknown';
  }
  if (input.handle) return 'handle';
  return 'unknown';
}

function isPinnedContract(address: string, network?: StellarCounterpartyNetwork): boolean {
  if (network) {
    return PINNED_CONTRACTS_BY_NETWORK[network].has(address);
  }
  return (
    PINNED_CONTRACTS_BY_NETWORK['stellar-testnet'].has(address) ||
    PINNED_CONTRACTS_BY_NETWORK['stellar-mainnet'].has(address)
  );
}

function getAllowedUsdcIssuers(network?: StellarCounterpartyNetwork): ReadonlySet<string> {
  if (network) {
    return new Set([USDC_ISSUERS_BY_NETWORK[network]]);
  }
  return new Set([
    USDC_ISSUERS_BY_NETWORK['stellar-testnet'],
    USDC_ISSUERS_BY_NETWORK['stellar-mainnet'],
  ]);
}

function decodeBase32(input: string): Uint8Array | null {
  let bits = 0;
  let value = 0;
  const output: number[] = [];
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (!ch) return null;
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      output.push((value >>> bits) & 0xff);
    }
  }
  return new Uint8Array(output);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary);
}

function base64ToBytes(encoded: string): Uint8Array | null {
  try {
    const binary = atob(encoded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return hex;
}

function encodeContractInstanceLedgerKeyBase64(contractId: string): string | null {
  const decoded = decodeBase32(contractId);
  if (!decoded || decoded.length !== 35 || decoded[0] !== 0x10) {
    return null;
  }
  const keyBytes = new Uint8Array(48);
  const view = new DataView(keyBytes.buffer);
  view.setUint32(0, 6, false);
  view.setUint32(4, 1, false);
  keyBytes.set(decoded.subarray(1, 33), 8);
  view.setUint32(40, 20, false);
  view.setUint32(44, 1, false);
  return bytesToBase64(keyBytes);
}

function extractWasmHashFromContractDataXdr(base64Xdr: string): string | undefined {
  const bytes = base64ToBytes(base64Xdr);
  if (!bytes || bytes.length < 60) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    view.getUint32(0, false) !== 6 ||
    view.getUint32(4, false) !== 0 ||
    view.getUint32(8, false) !== 1 ||
    view.getUint32(44, false) !== 20 ||
    view.getUint32(52, false) !== 19
  ) {
    return undefined;
  }
  const executableType = view.getUint32(56, false);
  if (executableType === 0 && bytes.length >= 92) {
    return bytesToHex(bytes.subarray(60, 92));
  }
  return undefined;
}

interface HorizonInspectionResult {
  readonly accountExists: boolean;
  readonly signersCount: number;
  readonly hasUsdcTrustline: boolean;
}

async function inspectHorizonAccount(input: {
  readonly address: string;
  readonly horizonUrl: string;
  readonly network?: StellarCounterpartyNetwork;
  readonly fetchImpl: FetchLike;
}): Promise<HorizonInspectionResult | null> {
  const baseUrl = input.horizonUrl.trim().replace(/\/+$/, '');
  if (!baseUrl) return null;

  try {
    const res = await input.fetchImpl(`${baseUrl}/accounts/${encodeURIComponent(input.address)}`, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });

    if (res.status === 404) {
      await res.text().catch(() => '');
      return {
        accountExists: false,
        signersCount: 0,
        hasUsdcTrustline: false,
      };
    }

    if (!res.ok) {
      await res.text().catch(() => '');
      return null;
    }

    const raw: unknown = await res.json();
    if (!isRecord(raw)) return null;

    const signers = Array.isArray(raw.signers) ? raw.signers : [];
    const balances = Array.isArray(raw.balances) ? raw.balances : [];
    const allowedIssuers = getAllowedUsdcIssuers(input.network);
    const hasUsdcTrustline = balances.some((entry) => {
      if (!isRecord(entry) || entry.asset_code !== 'USDC') return false;
      if (typeof entry.asset_issuer !== 'string') return true;
      return allowedIssuers.has(entry.asset_issuer);
    });

    return {
      accountExists: true,
      signersCount: signers.length,
      hasUsdcTrustline,
    };
  } catch {
    return null;
  }
}

async function inspectContractViaSorobanRpc(input: {
  readonly address: string;
  readonly sorobanRpcUrl: string;
  readonly fetchImpl: FetchLike;
}): Promise<StellarContractInspectionResult | null> {
  const rpcUrl = input.sorobanRpcUrl.trim();
  if (!rpcUrl) return null;

  const keyXdr = encodeContractInstanceLedgerKeyBase64(input.address);
  if (!keyXdr) return null;

  try {
    const res = await input.fetchImpl(rpcUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'getLedgerEntries',
        params: { keys: [keyXdr] },
      }),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });

    if (!res.ok) {
      await res.text().catch(() => '');
      return null;
    }

    const raw: unknown = await res.json();
    if (!isRecord(raw) || !isRecord(raw.result)) return null;

    const entries = raw.result.entries;
    if (!Array.isArray(entries) || entries.length === 0) {
      return { deployed: false };
    }

    const first = entries[0];
    const entryXdr = isRecord(first) && typeof first.xdr === 'string' ? first.xdr : undefined;
    const wasmHash = entryXdr ? extractWasmHashFromContractDataXdr(entryXdr) : undefined;
    return {
      deployed: true,
      ...(wasmHash ? { wasmHash } : {}),
    };
  } catch {
    return null;
  }
}

function sanitizePublicToken(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (containsSecretMaterial(trimmed)) return null;
  if (EMAIL_RE.test(trimmed) || PHONE_RE.test(trimmed)) return null;
  const cleaned = trimmed.replace(/\s+/g, ' ').slice(0, 80);
  return cleaned || null;
}

function buildSafeRavenQuery(input: {
  readonly address: string;
  readonly addressKind: StellarCounterpartyAddressKind;
  readonly handle: string;
  readonly counterpartyLabel: string;
}): string | null {
  const tokens: string[] = [];

  if (
    input.addressKind === 'stellar_classic' ||
    input.addressKind === 'stellar_contract' ||
    input.addressKind === 'evm'
  ) {
    tokens.push(input.address);
  }

  const handleCandidate = input.handle || (input.addressKind === 'handle' ? input.address : '');
  if (handleCandidate) {
    const federationMatch = FEDERATION_HANDLE_RE.exec(handleCandidate);
    if (federationMatch?.[1]) {
      tokens.push(federationMatch[1]);
    } else if (AT_HANDLE_RE.test(handleCandidate)) {
      const safeHandle = sanitizePublicToken(handleCandidate);
      if (safeHandle) tokens.push(safeHandle);
    }
  }

  const safeLabel = sanitizePublicToken(input.counterpartyLabel);
  if (safeLabel && !tokens.includes(safeLabel)) {
    tokens.push(safeLabel);
  }

  if (tokens.length === 0) return null;
  return tokens.join(' ');
}

function formatRavenSummary(content: string): string | undefined {
  const trimmed = content.trim();
  if (!trimmed) return undefined;
  if (trimmed.length <= MAX_RAVEN_SUMMARY_CHARS) return trimmed;
  return `${trimmed.slice(0, MAX_RAVEN_SUMMARY_CHARS - 3).trimEnd()}...`;
}

function resolveRavenProvider(input: {
  readonly ravenProvider?: StellarRavenKnowledgeProvider | null;
  readonly ravenToken?: string;
  readonly ravenEndpoint?: string;
  readonly fetchImpl?: typeof fetch;
  readonly now: () => Date;
}): StellarRavenKnowledgeProvider | null {
  if (input.ravenProvider?.isConfigured()) {
    return input.ravenProvider;
  }
  const token = input.ravenToken?.trim();
  if (!token) return null;
  return createStellarRavenKnowledgeProvider({
    endpoint: input.ravenEndpoint ?? input.ravenProvider?.endpoint,
    bearerToken: token,
    timeoutMs: UPSTREAM_TIMEOUT_MS,
    ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
    now: input.now,
  });
}

interface RavenLookupResult {
  readonly status: StellarRavenEnrichmentStatus;
  readonly summary?: string;
  readonly advisoryFlagged: boolean;
}

async function queryRavenAdvisory(input: {
  readonly provider: StellarRavenKnowledgeProvider | null;
  readonly query: string | null;
}): Promise<RavenLookupResult> {
  if (!input.provider) {
    return { status: 'unauthenticated', advisoryFlagged: false };
  }
  if (!input.query) {
    return { status: 'unavailable', advisoryFlagged: false };
  }
  try {
    const knowledge = await input.provider.queryKnowledge({
      toolName: 'search',
      arguments: { query: input.query },
    });
    const summary = formatRavenSummary(knowledge.content);
    const advisoryFlagged = summary ? RAVEN_ADVISORY_RISK_RE.test(summary) : false;
    return {
      status: 'enriched',
      ...(summary ? { summary } : {}),
      advisoryFlagged,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    if (/HTTP (401|403)\b/.test(message)) {
      return { status: 'unauthenticated', advisoryFlagged: false };
    }
    return { status: 'unavailable', advisoryFlagged: false };
  }
}

export async function assessStellarCounterpartyRisk(
  input: StellarCounterpartyRiskInput
): Promise<StellarCounterpartyRiskAssessment> {
  const nowFn = input.now ?? (() => new Date());
  const assessedAt = nowFn().toISOString();
  const customFetch = input.fetchImpl;
  const fetchImpl: FetchLike = customFetch
    ? (resource, init) => customFetch(resource, init)
    : (resource, init) => globalThis.fetch(resource, init);

  const address = input.address?.trim() ?? '';
  const handle = input.handle?.trim() ?? '';
  const counterpartyLabel = input.counterpartyLabel?.trim() ?? '';

  if (
    containsSecretMaterial(address) ||
    containsSecretMaterial(handle) ||
    containsSecretMaterial(counterpartyLabel)
  ) {
    const hasProvider = Boolean(input.ravenProvider?.isConfigured() || input.ravenToken?.trim());
    return {
      riskLevel: 'high',
      addressKind: 'unknown',
      vulnerableContractDetected: false,
      ravenStatus: hasProvider ? 'unavailable' : 'unauthenticated',
      warnings: ['secret_material_detected'],
      trustLevel: 'untrusted_external',
      canAuthorizePayments: false,
      assessedAt,
    };
  }

  const addressKind = classifyCounterpartyAddress({ address, handle });
  const warnings: string[] = [];
  let riskLevel: StellarCounterpartyRiskLevel = 'low';
  let accountExists: boolean | undefined;
  let signersCount: number | undefined;
  let hasUsdcTrustline: boolean | undefined;
  let contractVerified: boolean | undefined;
  let vulnerableContractDetected = false;

  if (addressKind === 'unknown') {
    warnings.push('unrecognized_address_format');
    riskLevel = elevateRisk(riskLevel, 'medium');
  }

  const ravenProvider = resolveRavenProvider({
    ravenProvider: input.ravenProvider,
    ravenToken: input.ravenToken,
    ravenEndpoint: input.ravenEndpoint,
    fetchImpl: customFetch,
    now: nowFn,
  });

  const ravenQuery = buildSafeRavenQuery({
    address,
    addressKind,
    handle,
    counterpartyLabel,
  });

  const onChainPromise = (async () => {
    if (addressKind === 'stellar_classic' && input.horizonUrl?.trim()) {
      const horizonResult = await inspectHorizonAccount({
        address,
        horizonUrl: input.horizonUrl,
        network: input.network,
        fetchImpl,
      });
      if (!horizonResult) {
        warnings.push('horizon_unavailable');
        return;
      }
      accountExists = horizonResult.accountExists;
      signersCount = horizonResult.signersCount;
      hasUsdcTrustline = horizonResult.hasUsdcTrustline;
      if (!horizonResult.accountExists) {
        warnings.push('unfunded_account');
        riskLevel = elevateRisk(riskLevel, 'medium');
      }
      return;
    }

    if (addressKind === 'stellar_contract') {
      const pinned = isPinnedContract(address, input.network);
      let inspection: StellarContractInspectionResult | null = null;

      if (input.inspectContract) {
        try {
          inspection = await input.inspectContract(address);
        } catch {
          warnings.push('contract_inspection_unavailable');
          contractVerified = pinned;
          return;
        }
      } else if (input.sorobanRpcUrl?.trim()) {
        inspection = await inspectContractViaSorobanRpc({
          address,
          sorobanRpcUrl: input.sorobanRpcUrl,
          fetchImpl,
        });
        if (!inspection) {
          warnings.push('soroban_rpc_unavailable');
          contractVerified = pinned;
          return;
        }
      } else {
        contractVerified = pinned;
        return;
      }

      const normalizedWasmHash = inspection.wasmHash?.trim().toLowerCase();
      const isKnownVulnerableHash = normalizedWasmHash
        ? REJECTED_VULNERABLE_WASM_HASHES.has(normalizedWasmHash)
        : false;

      if (inspection.vulnerable === true || isKnownVulnerableHash) {
        vulnerableContractDetected = true;
        contractVerified = false;
        warnings.push('vulnerable_contract_wasm');
        riskLevel = elevateRisk(riskLevel, 'high');
        return;
      }

      if (!inspection.deployed) {
        contractVerified = false;
        warnings.push('contract_not_deployed');
        riskLevel = elevateRisk(riskLevel, 'medium');
        return;
      }

      if (normalizedWasmHash === APPROVED_OZ_V080_WASM_HASH || pinned) {
        contractVerified = true;
        return;
      }

      contractVerified = false;
      if (normalizedWasmHash) {
        warnings.push('unverified_contract_wasm');
      }
    }
  })();

  const ravenPromise = queryRavenAdvisory({
    provider: ravenProvider,
    query: ravenQuery,
  });

  const [, ravenResult] = await Promise.all([onChainPromise, ravenPromise]);

  if (ravenResult.advisoryFlagged) {
    warnings.push('raven_advisory_flagged');
    riskLevel = elevateRisk(riskLevel, 'medium');
  }

  return {
    riskLevel,
    addressKind,
    ...(accountExists !== undefined ? { accountExists } : {}),
    ...(signersCount !== undefined ? { signersCount } : {}),
    ...(hasUsdcTrustline !== undefined ? { hasUsdcTrustline } : {}),
    ...(contractVerified !== undefined ? { contractVerified } : {}),
    vulnerableContractDetected,
    ravenStatus: ravenResult.status,
    ...(ravenResult.summary !== undefined ? { ravenSummary: ravenResult.summary } : {}),
    warnings,
    trustLevel: 'untrusted_external',
    canAuthorizePayments: false,
    assessedAt,
  };
}
