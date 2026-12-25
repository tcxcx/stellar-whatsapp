import { StrKey } from '@stellar/stellar-sdk';
import type { StellarNetwork } from './constants';

export type VerifiedAnchorSep = 'SEP-6' | 'SEP-10' | 'SEP-24' | 'SEP-31' | 'SEP-45';
export type VerifiedAnchorRegion = 'testnet' | 'global' | 'europe' | 'latam';

export interface VerifiedStellarAnchorEntry {
  readonly id: string;
  readonly name: string;
  readonly domain: string;
  readonly network: StellarNetwork;
  readonly region: VerifiedAnchorRegion;
  readonly seps: readonly VerifiedAnchorSep[];
  readonly assets: readonly string[];
  readonly verificationTag: 'testnet' | 'raven-verified-mainnet';
}

export const STELLAR_VERIFIED_ANCHOR_DIRECTORY: readonly VerifiedStellarAnchorEntry[] = [
  {
    id: 'stellar-test-anchor',
    name: 'Stellar Reference Test Anchor',
    domain: 'testanchor.stellar.org',
    network: 'stellar-testnet',
    region: 'testnet',
    seps: ['SEP-24', 'SEP-10', 'SEP-45'],
    assets: ['USDC', 'SRT'],
    verificationTag: 'testnet',
  },
  {
    id: 'moneygram-global',
    name: 'MoneyGram Access',
    domain: 'stellar.moneygram.com',
    network: 'stellar-mainnet',
    region: 'global',
    seps: ['SEP-24', 'SEP-10'],
    assets: ['USDC'],
    verificationTag: 'raven-verified-mainnet',
  },
  {
    id: 'mykobo-europe',
    name: 'MYKOBO',
    domain: 'mykobo.co',
    network: 'stellar-mainnet',
    region: 'europe',
    seps: ['SEP-6', 'SEP-24', 'SEP-31', 'SEP-10'],
    assets: ['EURC'],
    verificationTag: 'raven-verified-mainnet',
  },
  {
    id: 'anclap-latam',
    name: 'Anclap',
    domain: 'anclap.com',
    network: 'stellar-mainnet',
    region: 'latam',
    seps: ['SEP-6', 'SEP-24', 'SEP-10'],
    assets: ['ARS', 'PEN'],
    verificationTag: 'raven-verified-mainnet',
  },
  {
    id: 'clpx-chile',
    name: 'CLPX',
    domain: 'clpx.finance',
    network: 'stellar-mainnet',
    region: 'latam',
    seps: ['SEP-6', 'SEP-24', 'SEP-31', 'SEP-10'],
    assets: ['CLPX'],
    verificationTag: 'raven-verified-mainnet',
  },
  {
    id: 'etherfuse-mexico',
    name: 'Etherfuse',
    domain: 'etherfuse.com',
    network: 'stellar-mainnet',
    region: 'latam',
    seps: ['SEP-24', 'SEP-10'],
    assets: ['USDC', 'CETES'],
    verificationTag: 'raven-verified-mainnet',
  },
] as const;

export function listVerifiedStellarAnchors(
  network?: StellarNetwork
): readonly VerifiedStellarAnchorEntry[] {
  if (!network) {
    return STELLAR_VERIFIED_ANCHOR_DIRECTORY;
  }
  return STELLAR_VERIFIED_ANCHOR_DIRECTORY.filter((entry) => entry.network === network);
}

export interface ParsedStellarTomlCurrency {
  readonly code: string;
  readonly issuer?: string;
  readonly name?: string;
  readonly desc?: string;
  readonly status?: string;
  readonly isAssetAnchored?: boolean;
  readonly anchorAssetType?: string;
  readonly anchorAsset?: string;
  readonly displayDecimals?: number;
}

export interface ParsedStellarToml {
  readonly networkPassphrase?: string;
  readonly signingKey?: string;
  readonly webAuthEndpoint?: string;
  readonly webAuthForContractsEndpoint?: string;
  readonly transferServerSep24?: string;
  readonly directPaymentServer?: string;
  readonly federationServer?: string;
  readonly orgName?: string;
  readonly currencies: readonly ParsedStellarTomlCurrency[];
}

export interface Sep24AssetInfo {
  readonly enabled: boolean;
  readonly minAmount?: number;
  readonly maxAmount?: number;
  readonly feeFixed?: number;
  readonly feePercent?: number;
}

export interface Sep24InfoResponse {
  readonly deposit: Readonly<Record<string, Sep24AssetInfo>>;
  readonly withdraw: Readonly<Record<string, Sep24AssetInfo>>;
}

export interface DiscoverStellarAnchorInput {
  readonly domain: string;
  readonly fetchImpl?: typeof fetch;
}

export interface DiscoveredStellarAnchor {
  readonly ok: boolean;
  readonly domain: string;
  readonly tomlUrl?: string;
  readonly signingKey?: string;
  readonly webAuthEndpoint?: string;
  readonly webAuthForContractsEndpoint?: string;
  readonly transferServerSep24?: string;
  readonly directPaymentServer?: string;
  readonly federationServer?: string;
  readonly currencies: readonly ParsedStellarTomlCurrency[];
  readonly sep24Info?: Sep24InfoResponse;
  readonly capabilities: {
    readonly sep2: boolean;
    readonly sep10: boolean;
    readonly sep24: boolean;
    readonly sep31: boolean;
    readonly sep45: boolean;
  };
  readonly reason?: string;
}

export interface StartSep24InteractiveSessionInput {
  readonly anchorDomain: string;
  readonly kind: 'deposit' | 'withdraw';
  readonly assetCode: string;
  readonly amount?: string;
  readonly account: string;
  readonly authToken?: string;
  readonly lang?: string;
  readonly fetchImpl?: typeof fetch;
}

export interface Sep24InteractiveSessionResult {
  readonly ok: boolean;
  readonly status:
    | 'interactive_ready'
    | 'auth_required'
    | 'anchor_unavailable'
    | 'sep24_unsupported'
    | 'invalid_request'
    | 'anchor_error';
  readonly authRequired: boolean;
  readonly anchorDomain: string;
  readonly kind: 'deposit' | 'withdraw';
  readonly assetCode: string;
  readonly transferServer?: string;
  readonly webAuthEndpoint?: string;
  readonly webAuthForContractsEndpoint?: string;
  readonly signingKey?: string;
  readonly interactiveUrl?: string;
  readonly transactionId?: string;
  readonly reason?: string;
}

const DOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4_LITERAL_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const ANCHOR_TIMEOUT_MS = 10_000;

function isIpLiteral(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (lower.startsWith('[') || lower.includes(':')) {
    return true;
  }
  return IPV4_LITERAL_RE.test(lower);
}

function isDisallowedHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase().replace(/\.$/, '');
  if (!lower) return true;
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower.endsWith('.arpa')
  ) {
    return true;
  }
  if (isIpLiteral(lower)) {
    return true;
  }
  const labels = lower.split('.');
  if (labels.length < 2) {
    return true;
  }
  return !labels.every((label) => DOMAIN_LABEL_RE.test(label));
}

export function normalizeSafeAnchorDomain(rawDomain: string): string {
  const trimmed = rawDomain.trim().toLowerCase();
  if (!trimmed) {
    throw new Error('SECURITY_BLOCK: Anchor domain must not be empty.');
  }
  if (
    trimmed.includes('://') ||
    trimmed.includes('/') ||
    trimmed.includes('@') ||
    trimmed.includes(':')
  ) {
    throw new Error(`SECURITY_BLOCK: Anchor domain "${rawDomain}" must be a bare public hostname.`);
  }
  if (isDisallowedHostname(trimmed)) {
    throw new Error(`SECURITY_BLOCK: Anchor domain "${rawDomain}" is rejected by SSRF policy.`);
  }
  return trimmed;
}

export function assertSafeStellarHttpsUrl(rawUrl: string, label: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`SECURITY_BLOCK: Invalid ${label} URL.`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`SECURITY_BLOCK: ${label} must use HTTPS.`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`SECURITY_BLOCK: ${label} must not embed credentials.`);
  }
  if (isDisallowedHostname(parsed.hostname)) {
    throw new Error(
      `SECURITY_BLOCK: ${label} host "${parsed.hostname}" is rejected by SSRF policy.`
    );
  }
  return parsed.toString();
}

function trimTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return url.slice(0, end);
}

function stripTomlComment(line: string): string {
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inDouble) {
      escaped = true;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '#' && !inDouble && !inSingle) {
      return line.slice(0, i);
    }
  }
  return line;
}

function parseTomlScalar(rawValue: string): string | boolean | number {
  const trimmed = rawValue.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1);
  }
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isFinite(num)) {
      return num;
    }
  }
  return trimmed;
}

function asStringScalar(value: string | boolean | number | undefined): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function parseStellarToml(tomlText: string): ParsedStellarToml {
  const root: Record<string, string | boolean | number> = {};
  const rawCurrencies: Array<Record<string, string | boolean | number>> = [];
  let section: 'root' | 'currency' | 'other' = 'root';
  let currentCurrency: Record<string, string | boolean | number> | null = null;

  const lines = tomlText.split(/\r?\n/);
  for (const rawLine of lines) {
    const clean = stripTomlComment(rawLine).trim();
    if (!clean) {
      continue;
    }
    if (clean.startsWith('[[')) {
      const match = /^\[\[([^\]]+)\]\]$/.exec(clean);
      const tableName = match?.[1]?.trim();
      if (tableName === 'CURRENCIES') {
        currentCurrency = {};
        rawCurrencies.push(currentCurrency);
        section = 'currency';
      } else {
        currentCurrency = null;
        section = 'other';
      }
      continue;
    }
    if (clean.startsWith('[')) {
      currentCurrency = null;
      section = 'other';
      continue;
    }
    const eqIdx = clean.indexOf('=');
    if (eqIdx === -1) {
      continue;
    }
    const key = clean.slice(0, eqIdx).trim();
    const rawVal = clean.slice(eqIdx + 1).trim();
    if (!key || !rawVal) {
      continue;
    }
    const parsedVal = parseTomlScalar(rawVal);
    if (section === 'root') {
      root[key] = parsedVal;
    } else if (section === 'currency' && currentCurrency) {
      currentCurrency[key] = parsedVal;
    }
  }

  const currencies: ParsedStellarTomlCurrency[] = [];
  for (const item of rawCurrencies) {
    const code = asStringScalar(item['code']);
    if (!code) {
      continue;
    }
    const issuer = asStringScalar(item['issuer']);
    const name = asStringScalar(item['name']);
    const desc = asStringScalar(item['desc']);
    const status = asStringScalar(item['status']);
    const anchorAssetType = asStringScalar(item['anchor_asset_type']);
    const anchorAsset = asStringScalar(item['anchor_asset']);
    const isAssetAnchored =
      typeof item['is_asset_anchored'] === 'boolean' ? item['is_asset_anchored'] : undefined;
    const displayDecimals =
      typeof item['display_decimals'] === 'number' && Number.isInteger(item['display_decimals'])
        ? item['display_decimals']
        : undefined;
    currencies.push({
      code,
      ...(issuer ? { issuer } : {}),
      ...(name ? { name } : {}),
      ...(desc ? { desc } : {}),
      ...(status ? { status } : {}),
      ...(isAssetAnchored !== undefined ? { isAssetAnchored } : {}),
      ...(anchorAssetType ? { anchorAssetType } : {}),
      ...(anchorAsset ? { anchorAsset } : {}),
      ...(displayDecimals !== undefined ? { displayDecimals } : {}),
    });
  }

  return {
    ...(asStringScalar(root['NETWORK_PASSPHRASE'])
      ? { networkPassphrase: asStringScalar(root['NETWORK_PASSPHRASE']) }
      : {}),
    ...(asStringScalar(root['SIGNING_KEY'])
      ? { signingKey: asStringScalar(root['SIGNING_KEY']) }
      : {}),
    ...(asStringScalar(root['WEB_AUTH_ENDPOINT'])
      ? { webAuthEndpoint: asStringScalar(root['WEB_AUTH_ENDPOINT']) }
      : {}),
    ...(asStringScalar(root['WEB_AUTH_FOR_CONTRACTS_ENDPOINT'])
      ? { webAuthForContractsEndpoint: asStringScalar(root['WEB_AUTH_FOR_CONTRACTS_ENDPOINT']) }
      : {}),
    ...(asStringScalar(root['TRANSFER_SERVER_SEP0024'])
      ? { transferServerSep24: asStringScalar(root['TRANSFER_SERVER_SEP0024']) }
      : {}),
    ...(asStringScalar(root['DIRECT_PAYMENT_SERVER'])
      ? { directPaymentServer: asStringScalar(root['DIRECT_PAYMENT_SERVER']) }
      : {}),
    ...(asStringScalar(root['FEDERATION_SERVER'])
      ? { federationServer: asStringScalar(root['FEDERATION_SERVER']) }
      : {}),
    ...(asStringScalar(root['ORG_NAME']) ? { orgName: asStringScalar(root['ORG_NAME']) } : {}),
    currencies,
  };
}

function parseSep24AssetMap(raw: unknown): Record<string, Sep24AssetInfo> {
  const out: Record<string, Sep24AssetInfo> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return out;
  }
  for (const [assetCode, value] of Object.entries(raw)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      continue;
    }
    const rec = value as Record<string, unknown>;
    const enabled = rec['enabled'] === true;
    const minAmount = typeof rec['min_amount'] === 'number' ? rec['min_amount'] : undefined;
    const maxAmount = typeof rec['max_amount'] === 'number' ? rec['max_amount'] : undefined;
    const feeFixed = typeof rec['fee_fixed'] === 'number' ? rec['fee_fixed'] : undefined;
    const feePercent = typeof rec['fee_percent'] === 'number' ? rec['fee_percent'] : undefined;
    out[assetCode] = {
      enabled,
      ...(minAmount !== undefined ? { minAmount } : {}),
      ...(maxAmount !== undefined ? { maxAmount } : {}),
      ...(feeFixed !== undefined ? { feeFixed } : {}),
      ...(feePercent !== undefined ? { feePercent } : {}),
    };
  }
  return out;
}

function tryNormalizeSafeUrl(raw: string | undefined, label: string): string | undefined {
  if (!raw) return undefined;
  try {
    return assertSafeStellarHttpsUrl(raw, label);
  } catch {
    return undefined;
  }
}

export async function discoverStellarAnchor(
  input: DiscoverStellarAnchorInput
): Promise<DiscoveredStellarAnchor> {
  let domain: string;
  try {
    domain = normalizeSafeAnchorDomain(input.domain);
  } catch (err) {
    return {
      ok: false,
      domain: input.domain.trim(),
      currencies: [],
      capabilities: { sep2: false, sep10: false, sep24: false, sep31: false, sep45: false },
      reason: err instanceof Error ? err.message : 'invalid_anchor_domain',
    };
  }

  const tomlUrl = `https://${domain}/.well-known/stellar.toml`;
  const fetchFn: typeof fetch =
    input.fetchImpl ?? (((u, init) => globalThis.fetch(u, init)) as typeof fetch);

  let tomlRes: Response;
  try {
    tomlRes = await fetchFn(tomlUrl, {
      method: 'GET',
      headers: { accept: 'text/plain, */*' },
      signal: AbortSignal.timeout(ANCHOR_TIMEOUT_MS),
    });
  } catch {
    return {
      ok: false,
      domain,
      tomlUrl,
      currencies: [],
      capabilities: { sep2: false, sep10: false, sep24: false, sep31: false, sep45: false },
      reason: 'stellar_toml_unreachable',
    };
  }

  if (!tomlRes.ok) {
    return {
      ok: false,
      domain,
      tomlUrl,
      currencies: [],
      capabilities: { sep2: false, sep10: false, sep24: false, sep31: false, sep45: false },
      reason: `stellar_toml_http_${tomlRes.status}`,
    };
  }

  const contentType = (tomlRes.headers.get('content-type') ?? '').toLowerCase();
  const tomlText = await tomlRes.text();
  const trimmedHead = tomlText.trimStart().slice(0, 64).toLowerCase();
  if (
    contentType.includes('text/html') ||
    trimmedHead.startsWith('<!doctype html') ||
    trimmedHead.startsWith('<html')
  ) {
    return {
      ok: false,
      domain,
      tomlUrl,
      currencies: [],
      capabilities: { sep2: false, sep10: false, sep24: false, sep31: false, sep45: false },
      reason: 'invalid_stellar_toml_html',
    };
  }
  const parsed = parseStellarToml(tomlText);

  const webAuthEndpoint = tryNormalizeSafeUrl(parsed.webAuthEndpoint, 'WEB_AUTH_ENDPOINT');
  const webAuthForContractsEndpoint = tryNormalizeSafeUrl(
    parsed.webAuthForContractsEndpoint,
    'WEB_AUTH_FOR_CONTRACTS_ENDPOINT'
  );
  const transferServerSep24 = tryNormalizeSafeUrl(
    parsed.transferServerSep24,
    'TRANSFER_SERVER_SEP0024'
  );
  const directPaymentServer = tryNormalizeSafeUrl(
    parsed.directPaymentServer,
    'DIRECT_PAYMENT_SERVER'
  );
  const federationServer = tryNormalizeSafeUrl(parsed.federationServer, 'FEDERATION_SERVER');

  let sep24Info: Sep24InfoResponse | undefined;
  if (transferServerSep24) {
    try {
      const infoRes = await fetchFn(`${trimTrailingSlashes(transferServerSep24)}/info`, {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(ANCHOR_TIMEOUT_MS),
      });
      if (infoRes.ok) {
        const infoJson = (await infoRes.json().catch(() => null)) as Record<string, unknown> | null;
        if (infoJson && typeof infoJson === 'object') {
          sep24Info = {
            deposit: parseSep24AssetMap(infoJson['deposit']),
            withdraw: parseSep24AssetMap(infoJson['withdraw']),
          };
        }
      }
    } catch {
      sep24Info = undefined;
    }
  }

  return {
    ok: true,
    domain,
    tomlUrl,
    ...(parsed.signingKey ? { signingKey: parsed.signingKey } : {}),
    ...(webAuthEndpoint ? { webAuthEndpoint } : {}),
    ...(webAuthForContractsEndpoint ? { webAuthForContractsEndpoint } : {}),
    ...(transferServerSep24 ? { transferServerSep24 } : {}),
    ...(directPaymentServer ? { directPaymentServer } : {}),
    ...(federationServer ? { federationServer } : {}),
    currencies: parsed.currencies,
    ...(sep24Info ? { sep24Info } : {}),
    capabilities: {
      sep2: Boolean(federationServer),
      sep10: Boolean(webAuthEndpoint),
      sep24: Boolean(transferServerSep24),
      sep31: Boolean(directPaymentServer),
      sep45: Boolean(webAuthForContractsEndpoint),
    },
  };
}

export async function startSep24InteractiveSession(
  input: StartSep24InteractiveSessionInput
): Promise<Sep24InteractiveSessionResult> {
  const assetCode = input.assetCode.trim().toUpperCase();
  const account = input.account.trim();
  if (!assetCode) {
    return {
      ok: false,
      status: 'invalid_request',
      authRequired: false,
      anchorDomain: input.anchorDomain.trim(),
      kind: input.kind,
      assetCode,
      reason: 'missing_asset_code',
    };
  }
  if (!StrKey.isValidEd25519PublicKey(account) && !StrKey.isValidContract(account)) {
    return {
      ok: false,
      status: 'invalid_request',
      authRequired: false,
      anchorDomain: input.anchorDomain.trim(),
      kind: input.kind,
      assetCode,
      reason: 'invalid_stellar_account',
    };
  }

  const discovered = await discoverStellarAnchor({
    domain: input.anchorDomain,
    fetchImpl: input.fetchImpl,
  });
  if (!discovered.ok) {
    return {
      ok: false,
      status: 'anchor_unavailable',
      authRequired: false,
      anchorDomain: discovered.domain,
      kind: input.kind,
      assetCode,
      reason: discovered.reason ?? 'anchor_discovery_failed',
    };
  }
  if (!discovered.transferServerSep24) {
    return {
      ok: false,
      status: 'sep24_unsupported',
      authRequired: false,
      anchorDomain: discovered.domain,
      kind: input.kind,
      assetCode,
      ...(discovered.webAuthEndpoint ? { webAuthEndpoint: discovered.webAuthEndpoint } : {}),
      ...(discovered.webAuthForContractsEndpoint
        ? { webAuthForContractsEndpoint: discovered.webAuthForContractsEndpoint }
        : {}),
      ...(discovered.signingKey ? { signingKey: discovered.signingKey } : {}),
      reason: 'missing_transfer_server_sep0024',
    };
  }

  const authToken = input.authToken?.trim();
  if (!authToken) {
    return {
      ok: false,
      status: 'auth_required',
      authRequired: true,
      anchorDomain: discovered.domain,
      kind: input.kind,
      assetCode,
      transferServer: discovered.transferServerSep24,
      ...(discovered.webAuthEndpoint ? { webAuthEndpoint: discovered.webAuthEndpoint } : {}),
      ...(discovered.webAuthForContractsEndpoint
        ? { webAuthForContractsEndpoint: discovered.webAuthForContractsEndpoint }
        : {}),
      ...(discovered.signingKey ? { signingKey: discovered.signingKey } : {}),
      reason: 'sep10_or_sep45_auth_required',
    };
  }

  const fetchFn: typeof fetch =
    input.fetchImpl ?? (((u, init) => globalThis.fetch(u, init)) as typeof fetch);
  const endpoint = `${trimTrailingSlashes(discovered.transferServerSep24)}/transactions/${input.kind}/interactive`;

  const requestBody: Record<string, string> = {
    asset_code: assetCode,
    account,
  };
  if (input.amount?.trim()) {
    requestBody['amount'] = input.amount.trim();
  }
  if (input.lang?.trim()) {
    requestBody['lang'] = input.lang.trim();
  }

  let response: Response;
  try {
    response = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(ANCHOR_TIMEOUT_MS),
    });
  } catch {
    return {
      ok: false,
      status: 'anchor_error',
      authRequired: false,
      anchorDomain: discovered.domain,
      kind: input.kind,
      assetCode,
      transferServer: discovered.transferServerSep24,
      reason: 'sep24_interactive_unreachable',
    };
  }

  if (response.status === 401 || response.status === 403) {
    return {
      ok: false,
      status: 'auth_required',
      authRequired: true,
      anchorDomain: discovered.domain,
      kind: input.kind,
      assetCode,
      transferServer: discovered.transferServerSep24,
      ...(discovered.webAuthEndpoint ? { webAuthEndpoint: discovered.webAuthEndpoint } : {}),
      ...(discovered.webAuthForContractsEndpoint
        ? { webAuthForContractsEndpoint: discovered.webAuthForContractsEndpoint }
        : {}),
      ...(discovered.signingKey ? { signingKey: discovered.signingKey } : {}),
      reason: `sep24_auth_rejected_http_${response.status}`,
    };
  }

  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !body) {
    const errorDetail =
      typeof body?.['error'] === 'string' ? body['error'] : `http_${response.status}`;
    return {
      ok: false,
      status: 'anchor_error',
      authRequired: false,
      anchorDomain: discovered.domain,
      kind: input.kind,
      assetCode,
      transferServer: discovered.transferServerSep24,
      reason: errorDetail,
    };
  }

  const rawInteractiveUrl = typeof body['url'] === 'string' ? body['url'] : '';
  const transactionId = typeof body['id'] === 'string' ? body['id'].trim() : undefined;
  const safeInteractiveUrl = tryNormalizeSafeUrl(rawInteractiveUrl, 'SEP-24 interactive URL');
  if (!safeInteractiveUrl) {
    return {
      ok: false,
      status: 'anchor_error',
      authRequired: false,
      anchorDomain: discovered.domain,
      kind: input.kind,
      assetCode,
      transferServer: discovered.transferServerSep24,
      reason: 'invalid_interactive_url',
    };
  }

  return {
    ok: true,
    status: 'interactive_ready',
    authRequired: false,
    anchorDomain: discovered.domain,
    kind: input.kind,
    assetCode,
    transferServer: discovered.transferServerSep24,
    ...(discovered.webAuthEndpoint ? { webAuthEndpoint: discovered.webAuthEndpoint } : {}),
    ...(discovered.webAuthForContractsEndpoint
      ? { webAuthForContractsEndpoint: discovered.webAuthForContractsEndpoint }
      : {}),
    ...(discovered.signingKey ? { signingKey: discovered.signingKey } : {}),
    interactiveUrl: safeInteractiveUrl,
    ...(transactionId ? { transactionId } : {}),
  };
}
