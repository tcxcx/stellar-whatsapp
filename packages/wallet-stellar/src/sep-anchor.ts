import {
  FeeBumpTransaction,
  Keypair,
  StrKey,
  Transaction,
  TransactionBuilder,
  WebAuth,
} from '@stellar/stellar-sdk';
import { STELLAR_PINNED_CONTRACTS, type StellarNetwork } from './constants';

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
  readonly webAuthEndpoint?: string;
  readonly transferServerSep24?: string;
  readonly signingKey?: string;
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
    id: 'moneygram-testnet',
    name: 'MoneyGram Ramps (Testnet)',
    domain: 'extmgxanchor.moneygram.com',
    network: 'stellar-testnet',
    region: 'testnet',
    seps: ['SEP-24', 'SEP-10', 'SEP-45'],
    assets: ['USDC'],
    verificationTag: 'testnet',
    webAuthEndpoint: 'https://extmgxanchor.moneygram.com/stellarsepservice/auth',
    transferServerSep24: 'https://extmgxanchor.moneygram.com/stellarsepservice/sep24',
    signingKey: 'GCUZ6YLL5RQBTYLTTQLPCM73C5XAIUGK2TIMWQH7HPSGWVS2KJ2F3CHS',
  },
  {
    id: 'moneygram-global',
    name: 'MoneyGram Access',
    domain: 'mgxanchor.moneygram.com',
    network: 'stellar-mainnet',
    region: 'global',
    seps: ['SEP-24', 'SEP-10', 'SEP-45'],
    assets: ['USDC'],
    verificationTag: 'raven-verified-mainnet',
    webAuthEndpoint: 'https://mgxanchor.moneygram.com/stellarsepservice/auth',
    transferServerSep24: 'https://mgxanchor.moneygram.com/stellarsepservice/sep24',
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

export function resolveMoneyGramAnchorDomain(
  network: StellarNetwork
): 'extmgxanchor.moneygram.com' | 'mgxanchor.moneygram.com' {
  return network === 'stellar-testnet' ? 'extmgxanchor.moneygram.com' : 'mgxanchor.moneygram.com';
}

export function moneyGramAnchorDomains(network: StellarNetwork): readonly string[] {
  return [
    resolveMoneyGramAnchorDomain(network),
    network === 'stellar-testnet' ? 'extstellar.moneygram.com' : 'stellar.moneygram.com',
  ];
}

export function isMoneyGramAnchorDomain(network: StellarNetwork, domain: string): boolean {
  return moneyGramAnchorDomains(network).includes(domain);
}

export function anchorDisplayName(network: StellarNetwork, domain: string): string {
  if (isMoneyGramAnchorDomain(network, domain)) return 'MoneyGram';
  const anchor = listVerifiedStellarAnchors(network).find((item) => item.domain === domain);
  return anchor?.id === 'stellar-test-anchor' ? 'Test Anchor' : (anchor?.name ?? domain);
}

export function isSep24SigningKey(value: string) {
  return StrKey.isValidEd25519PublicKey(value);
}

export function isSep24Wallet(value: string) {
  return StrKey.isValidEd25519PublicKey(value) || StrKey.isValidContract(value);
}

export function isSep24Recipient(value: string) {
  return isSep24Wallet(value) || StrKey.isValidMed25519PublicKey(value);
}

export function verifySep24Callback(input: {
  readonly signingKey: string;
  readonly signature: string;
  readonly rawBody: string;
  readonly host: string;
  readonly nowSeconds: number;
  readonly moneyGram?: boolean;
}): boolean {
  const parts = /^t=(\d{10}),\s*s=([A-Za-z0-9+/]{86}==)$/.exec(input.signature);
  if (!parts || !isSep24SigningKey(input.signingKey)) return false;
  const age = input.nowSeconds - Number(parts[1]);
  if (!Number.isFinite(age) || age < -120 || age > (input.moneyGram ? 65 * 60 : 120)) return false;
  const body = new TextEncoder().encode(`${parts[1]}.${input.host}.${input.rawBody}`);
  const sig = atob(parts[2]!);
  return (
    btoa(sig) === parts[2] &&
    Keypair.fromPublicKey(input.signingKey).verify(
      body,
      Uint8Array.from(sig, (c) => c.charCodeAt(0))
    )
  );
}

function findVerifiedAnchorFallback(domain: string): VerifiedStellarAnchorEntry | undefined {
  return STELLAR_VERIFIED_ANCHOR_DIRECTORY.find(
    (entry) =>
      entry.domain === domain &&
      (entry.transferServerSep24 !== undefined || entry.webAuthEndpoint !== undefined)
  );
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
  readonly webAuthContractId?: string;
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
  readonly feeMinimum?: number;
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
  readonly webAuthContractId?: string;
  readonly networkPassphrase?: string;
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
  readonly endpointSource?: 'stellar_toml' | 'verified_fallback';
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
  readonly sep24Info?: Sep24InfoResponse;
  readonly reason?: string;
}

export interface AuthenticateSep10Input {
  readonly webAuthEndpoint: string;
  readonly account: string;
  readonly homeDomain?: string;
  readonly memo?: string;
  readonly clientDomain?: string;
  readonly clientSecret?: string;
  readonly clientDomainSecret?: string;
  readonly expectedSigningKey?: string;
  readonly fetchImpl?: typeof fetch;
}

export type Sep10AuthResult =
  | {
      readonly ok: true;
      readonly status: 'authenticated';
      readonly webAuthEndpoint: string;
      readonly account: string;
      readonly token: string;
      readonly expiresAt?: string;
      readonly networkPassphrase: string;
    }
  | {
      readonly ok: false;
      readonly status: 'signature_required';
      readonly webAuthEndpoint: string;
      readonly account: string;
      readonly challengeXdr: string;
      readonly networkPassphrase: string;
    }
  | {
      readonly ok: false;
      readonly status: 'invalid_request' | 'invalid_challenge' | 'auth_error';
      readonly webAuthEndpoint: string;
      readonly account: string;
      readonly reason: string;
    };

export type Sep24TransactionKind = 'deposit' | 'withdraw';

export interface Sep24TransactionRecord {
  readonly id: string;
  readonly kind: Sep24TransactionKind;
  readonly status: string;
  readonly moreInfoUrl?: string;
  readonly amountIn?: string;
  readonly amountOut?: string;
  readonly amountFee?: string;
  readonly withdrawAnchorAccount?: string;
  readonly withdrawMemo?: string;
  readonly withdrawMemoType?: string;
  readonly externalTransactionId?: string;
  readonly stellarTransactionId?: string;
  readonly startedAt?: string;
  readonly completedAt?: string;
  readonly message?: string;
}

export interface GetSep24TransactionInput {
  readonly anchorDomain: string;
  readonly transferServer?: string;
  readonly authToken: string;
  readonly id?: string;
  readonly stellarTransactionId?: string;
  readonly externalTransactionId?: string;
  readonly lang?: string;
  readonly fetchImpl?: typeof fetch;
}

export interface GetSep24TransactionResult {
  readonly ok: boolean;
  readonly status:
    | 'ok'
    | 'auth_required'
    | 'not_found'
    | 'anchor_unavailable'
    | 'sep24_unsupported'
    | 'invalid_request'
    | 'anchor_error';
  readonly anchorDomain: string;
  readonly transferServer?: string;
  readonly transaction?: Sep24TransactionRecord;
  readonly reason?: string;
}

export interface ListSep24TransactionsInput {
  readonly anchorDomain: string;
  readonly transferServer?: string;
  readonly authToken: string;
  readonly assetCode: string;
  readonly kind?: Sep24TransactionKind;
  readonly limit?: number;
  readonly noOlderThan?: string;
  readonly pagingId?: string;
  readonly lang?: string;
  readonly fetchImpl?: typeof fetch;
}

export interface ListSep24TransactionsResult {
  readonly ok: boolean;
  readonly status:
    | 'ok'
    | 'auth_required'
    | 'anchor_unavailable'
    | 'sep24_unsupported'
    | 'invalid_request'
    | 'anchor_error';
  readonly anchorDomain: string;
  readonly transferServer?: string;
  readonly assetCode: string;
  readonly transactions: readonly Sep24TransactionRecord[];
  readonly reason?: string;
}

export interface StartMoneyGramRampSessionInput {
  readonly anchorDomain?: string;
  readonly network: StellarNetwork;
  readonly kind: Sep24TransactionKind;
  readonly account: string;
  readonly amount?: string;
  readonly assetCode?: string;
  readonly authToken?: string;
  readonly clientSecret?: string;
  readonly clientDomain?: string;
  readonly clientDomainSecret?: string;
  readonly lang?: string;
  readonly fetchImpl?: typeof fetch;
}

export interface MoneyGramRampSessionResult extends Sep24InteractiveSessionResult {
  readonly network: StellarNetwork;
  readonly authToken?: string;
  readonly authExpiresAt?: string;
  readonly challengeXdr?: string;
  readonly networkPassphrase?: string;
}

const DOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const NUMERIC_OR_HEX_LABEL_RE = /^(?:\d+|0x[0-9a-f]+)$/i;
const IPV4_MAPPED_IPV6_RE = /^::ffff:/i;
const ANCHOR_TIMEOUT_MS = 10_000;
const MAX_SAFE_REDIRECTS = 3;
const SAFE_REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

function isIpLiteral(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  const unbracketed = lower.startsWith('[') && lower.endsWith(']') ? lower.slice(1, -1) : lower;
  if (
    lower.startsWith('[') ||
    lower.endsWith(']') ||
    unbracketed.includes(':') ||
    IPV4_MAPPED_IPV6_RE.test(unbracketed)
  ) {
    return true;
  }
  const parts = unbracketed.split('.');
  return parts.length >= 1 && parts.every((part) => NUMERIC_OR_HEX_LABEL_RE.test(part));
}

function isDisallowedHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase().replace(/\.+$/, '');
  if (!lower) return true;
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower.endsWith('.localdomain') ||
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
  const tld = labels[labels.length - 1] ?? '';
  if (NUMERIC_OR_HEX_LABEL_RE.test(tld)) {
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
  let parsed: URL;
  try {
    parsed = new URL(`https://${trimmed}/`);
  } catch {
    throw new Error(`SECURITY_BLOCK: Anchor domain "${rawDomain}" is rejected by SSRF policy.`);
  }
  if (parsed.port !== '' || isDisallowedHostname(parsed.hostname)) {
    throw new Error(`SECURITY_BLOCK: Anchor domain "${rawDomain}" is rejected by SSRF policy.`);
  }
  return parsed.hostname.replace(/\.+$/, '');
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
  if (parsed.port !== '') {
    throw new Error(
      `SECURITY_BLOCK: ${label} non-default port "${parsed.port}" is rejected by SSRF policy.`
    );
  }
  if (isDisallowedHostname(parsed.hostname)) {
    throw new Error(
      `SECURITY_BLOCK: ${label} host "${parsed.hostname}" is rejected by SSRF policy.`
    );
  }
  return parsed.toString();
}

export async function fetchSafeStellarHttps(
  fetchFn: typeof fetch,
  url: string,
  init?: RequestInit,
  label = 'Stellar HTTPS endpoint'
): Promise<Response> {
  let currentUrl = assertSafeStellarHttpsUrl(url, label);
  let currentMethod = (init?.method ?? 'GET').toUpperCase();
  let currentBody = init?.body;
  const currentHeaders = new Headers(init?.headers);

  for (let hop = 0; hop <= MAX_SAFE_REDIRECTS; hop += 1) {
    const requestInit: RequestInit = {
      ...init,
      method: currentMethod,
      headers: new Headers(currentHeaders),
      redirect: 'manual',
    };
    if (currentBody !== undefined) {
      requestInit.body = currentBody;
    } else {
      delete requestInit.body;
    }

    const response = await fetchFn(currentUrl, requestInit);
    if (!SAFE_REDIRECT_STATUSES.has(response.status)) {
      return response;
    }

    if (hop === MAX_SAFE_REDIRECTS) {
      throw new Error(
        `SECURITY_BLOCK: ${label} exceeded maximum redirect limit (${MAX_SAFE_REDIRECTS}).`
      );
    }

    const location = response.headers.get('location')?.trim();
    if (!location) {
      throw new Error(
        `SECURITY_BLOCK: ${label} returned redirect HTTP ${response.status} without a Location header.`
      );
    }

    let resolved: URL;
    try {
      resolved = new URL(location, currentUrl);
    } catch {
      throw new Error(`SECURITY_BLOCK: ${label} returned an invalid redirect Location.`);
    }

    const nextUrl = assertSafeStellarHttpsUrl(resolved.toString(), `${label} redirect target`);
    const prevOrigin = new URL(currentUrl).origin;
    const nextOrigin = new URL(nextUrl).origin;
    if (nextOrigin !== prevOrigin) {
      currentHeaders.delete('authorization');
      currentHeaders.delete('cookie');
    }

    if (
      response.status === 303 ||
      ((response.status === 301 || response.status === 302) && currentMethod === 'POST')
    ) {
      currentMethod = 'GET';
      currentBody = undefined;
      currentHeaders.delete('content-type');
      currentHeaders.delete('content-length');
    }

    void response.body?.cancel().catch(() => {});
    currentUrl = nextUrl;
  }

  throw new Error(
    `SECURITY_BLOCK: ${label} exceeded maximum redirect limit (${MAX_SAFE_REDIRECTS}).`
  );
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
    ...(asStringScalar(root['WEB_AUTH_CONTRACT_ID'])
      ? { webAuthContractId: asStringScalar(root['WEB_AUTH_CONTRACT_ID']) }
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

function amountStroops(value: string | number) {
  const text =
    typeof value === 'number' && value > 0 && value < 0.000001 && Number(value.toFixed(7)) === value
      ? value.toFixed(7)
      : String(value);
  if (!/^\d{1,12}(?:\.\d{1,7})?$/.test(text)) return null;
  const [units, decimals = ''] = text.split('.');
  return BigInt(units + decimals.padEnd(7, '0'));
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
    const fields = ['min_amount', 'max_amount', 'fee_fixed', 'fee_percent', 'fee_minimum'];
    if (
      fields.some(
        (key) =>
          key in rec && (typeof rec[key] !== 'number' || !Number.isFinite(rec[key]) || rec[key] < 0)
      )
    )
      continue;
    const enabled = rec['enabled'] === true;
    const minAmount = typeof rec['min_amount'] === 'number' ? rec['min_amount'] : undefined;
    const maxAmount = typeof rec['max_amount'] === 'number' ? rec['max_amount'] : undefined;
    if (
      (minAmount !== undefined && amountStroops(minAmount) === null) ||
      (maxAmount !== undefined &&
        (amountStroops(maxAmount) === null || maxAmount === 0 || maxAmount < (minAmount ?? 0)))
    )
      continue;
    const feeFixed = typeof rec['fee_fixed'] === 'number' ? rec['fee_fixed'] : undefined;
    const feePercent = typeof rec['fee_percent'] === 'number' ? rec['fee_percent'] : undefined;
    const feeMinimum = typeof rec['fee_minimum'] === 'number' ? rec['fee_minimum'] : undefined;
    out[assetCode] = {
      enabled,
      ...(feeMinimum !== undefined ? { feeMinimum } : {}),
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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseSep24InfoPayload(raw: unknown): Sep24InfoResponse | undefined {
  if (!isPlainRecord(raw)) {
    return undefined;
  }
  const hasDeposit = isPlainRecord(raw['deposit']);
  const hasWithdraw = isPlainRecord(raw['withdraw']);
  if (!hasDeposit && !hasWithdraw) {
    return undefined;
  }
  return {
    deposit: parseSep24AssetMap(raw['deposit']),
    withdraw: parseSep24AssetMap(raw['withdraw']),
  };
}

async function fetchLiveSep24Info(
  fetchFn: typeof fetch,
  transferServerSep24: string
): Promise<Sep24InfoResponse | undefined> {
  try {
    const infoRes = await fetchSafeStellarHttps(
      fetchFn,
      `${trimTrailingSlashes(transferServerSep24)}/info`,
      {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(ANCHOR_TIMEOUT_MS),
      },
      'SEP-24 info'
    );
    if (!infoRes.ok) {
      return undefined;
    }
    const infoJson: unknown = await infoRes.json().catch(() => null);
    return parseSep24InfoPayload(infoJson);
  } catch {
    return undefined;
  }
}

function buildVerifiedFallbackCurrencies(
  entry: VerifiedStellarAnchorEntry
): readonly ParsedStellarTomlCurrency[] {
  const usdcIssuer =
    entry.network === 'stellar-testnet'
      ? STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer
      : STELLAR_PINNED_CONTRACTS.mainnet.usdcClassicIssuer;
  return entry.assets.map((code) => ({
    code,
    ...(code === 'USDC' ? { issuer: usdcIssuer } : {}),
  }));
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
    tomlRes = await fetchSafeStellarHttps(
      fetchFn,
      tomlUrl,
      {
        method: 'GET',
        headers: { accept: 'text/plain, */*' },
        signal: AbortSignal.timeout(ANCHOR_TIMEOUT_MS),
      },
      'stellar.toml'
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    return {
      ok: false,
      domain,
      tomlUrl,
      currencies: [],
      capabilities: { sep2: false, sep10: false, sep24: false, sep31: false, sep45: false },
      reason: message.startsWith('SECURITY_BLOCK:') ? message : 'stellar_toml_unreachable',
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
    const verifiedFallback = findVerifiedAnchorFallback(domain);
    const fallbackTransferServer = tryNormalizeSafeUrl(
      verifiedFallback?.transferServerSep24,
      'TRANSFER_SERVER_SEP0024'
    );
    const fallbackWebAuth = tryNormalizeSafeUrl(
      verifiedFallback?.webAuthEndpoint,
      'WEB_AUTH_ENDPOINT'
    );
    if (verifiedFallback && fallbackTransferServer) {
      const liveInfo = await fetchLiveSep24Info(fetchFn, fallbackTransferServer);
      if (liveInfo) {
        return {
          ok: true,
          domain,
          tomlUrl,
          ...(verifiedFallback.signingKey ? { signingKey: verifiedFallback.signingKey } : {}),
          ...(fallbackWebAuth ? { webAuthEndpoint: fallbackWebAuth } : {}),
          transferServerSep24: fallbackTransferServer,
          currencies: buildVerifiedFallbackCurrencies(verifiedFallback),
          sep24Info: liveInfo,
          endpointSource: 'verified_fallback',
          capabilities: {
            sep2: false,
            sep10: Boolean(fallbackWebAuth),
            sep24: true,
            sep31: false,
            sep45: false,
          },
        };
      }
    }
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

  const sep24Info = transferServerSep24
    ? await fetchLiveSep24Info(fetchFn, transferServerSep24)
    : undefined;

  return {
    ok: true,
    domain,
    tomlUrl,
    ...(parsed.signingKey ? { signingKey: parsed.signingKey } : {}),
    ...(parsed.networkPassphrase ? { networkPassphrase: parsed.networkPassphrase } : {}),
    ...(parsed.webAuthContractId ? { webAuthContractId: parsed.webAuthContractId } : {}),
    ...(webAuthEndpoint ? { webAuthEndpoint } : {}),
    ...(webAuthForContractsEndpoint ? { webAuthForContractsEndpoint } : {}),
    ...(transferServerSep24 ? { transferServerSep24 } : {}),
    ...(directPaymentServer ? { directPaymentServer } : {}),
    ...(federationServer ? { federationServer } : {}),
    currencies: parsed.currencies,
    ...(sep24Info ? { sep24Info } : {}),
    endpointSource: 'stellar_toml',
    capabilities: {
      sep2: Boolean(federationServer),
      sep10: Boolean(webAuthEndpoint),
      sep24: Boolean(transferServerSep24),
      sep31: Boolean(directPaymentServer),
      sep45: Boolean(
        webAuthForContractsEndpoint &&
        parsed.webAuthContractId &&
        StrKey.isValidContract(parsed.webAuthContractId) &&
        parsed.signingKey &&
        isSep24SigningKey(parsed.signingKey)
      ),
    },
  };
}

function decodeJwtExpirationIso(token: string): string | undefined {
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) {
    return undefined;
  }
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    const payload: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!isPlainRecord(payload)) {
      return undefined;
    }
    const exp = payload['exp'];
    if (typeof exp === 'number' && Number.isFinite(exp) && exp > 0) {
      return new Date(exp * 1000).toISOString();
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export async function authenticateSep10(input: AuthenticateSep10Input): Promise<Sep10AuthResult> {
  const account = input.account.trim();
  const rawEndpoint = input.webAuthEndpoint.trim();

  let safeEndpoint: string;
  try {
    safeEndpoint = assertSafeStellarHttpsUrl(rawEndpoint, 'SEP-10 web auth endpoint');
  } catch (err) {
    return {
      ok: false,
      status: 'invalid_request',
      webAuthEndpoint: rawEndpoint,
      account,
      reason: err instanceof Error ? err.message : 'invalid_web_auth_endpoint',
    };
  }

  if (!StrKey.isValidEd25519PublicKey(account) && !StrKey.isValidContract(account)) {
    return {
      ok: false,
      status: 'invalid_request',
      webAuthEndpoint: safeEndpoint,
      account,
      reason: 'invalid_stellar_account',
    };
  }

  let homeDomain: string;
  try {
    homeDomain = input.homeDomain?.trim()
      ? normalizeSafeAnchorDomain(input.homeDomain)
      : normalizeSafeAnchorDomain(new URL(safeEndpoint).hostname);
  } catch (err) {
    return {
      ok: false,
      status: 'invalid_request',
      webAuthEndpoint: safeEndpoint,
      account,
      reason: err instanceof Error ? err.message : 'invalid_home_domain',
    };
  }

  let clientDomain: string | undefined;
  if (input.clientDomain?.trim()) {
    try {
      clientDomain = normalizeSafeAnchorDomain(input.clientDomain);
    } catch (err) {
      return {
        ok: false,
        status: 'invalid_request',
        webAuthEndpoint: safeEndpoint,
        account,
        reason: err instanceof Error ? err.message : 'invalid_client_domain',
      };
    }
  }

  const expectedSigningKey = input.expectedSigningKey?.trim();
  if (expectedSigningKey && !StrKey.isValidEd25519PublicKey(expectedSigningKey)) {
    return {
      ok: false,
      status: 'invalid_request',
      webAuthEndpoint: safeEndpoint,
      account,
      reason: 'invalid_expected_signing_key',
    };
  }

  const clientSecret = input.clientSecret?.trim();
  if (clientSecret && !StrKey.isValidEd25519SecretSeed(clientSecret)) {
    return {
      ok: false,
      status: 'invalid_request',
      webAuthEndpoint: safeEndpoint,
      account,
      reason: 'invalid_client_secret',
    };
  }

  if (clientSecret && Keypair.fromSecret(clientSecret).publicKey() !== account) {
    return {
      ok: false,
      status: 'invalid_request',
      webAuthEndpoint: safeEndpoint,
      account,
      reason: 'client_account_mismatch',
    };
  }
  const clientDomainSecret = input.clientDomainSecret?.trim();
  if (clientDomainSecret && !StrKey.isValidEd25519SecretSeed(clientDomainSecret)) {
    return {
      ok: false,
      status: 'invalid_request',
      webAuthEndpoint: safeEndpoint,
      account,
      reason: 'invalid_client_domain_secret',
    };
  }

  const memo = input.memo?.trim();
  if (memo && !/^\d+$/.test(memo)) {
    return {
      ok: false,
      status: 'invalid_request',
      webAuthEndpoint: safeEndpoint,
      account,
      reason: 'invalid_sep10_memo',
    };
  }

  const challengeUrl = new URL(safeEndpoint);
  challengeUrl.searchParams.set('account', account);
  challengeUrl.searchParams.set('home_domain', homeDomain);
  if (clientDomain) {
    challengeUrl.searchParams.set('client_domain', clientDomain);
  }
  if (memo) {
    challengeUrl.searchParams.set('memo', memo);
  }

  const fetchFn: typeof fetch =
    input.fetchImpl ?? (((u, init) => globalThis.fetch(u, init)) as typeof fetch);

  let challengeRes: Response;
  try {
    challengeRes = await fetchSafeStellarHttps(
      fetchFn,
      challengeUrl.toString(),
      {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(ANCHOR_TIMEOUT_MS),
      },
      'SEP-10 challenge endpoint'
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    return {
      ok: false,
      status: 'auth_error',
      webAuthEndpoint: safeEndpoint,
      account,
      reason: message.startsWith('SECURITY_BLOCK:') ? message : 'sep10_challenge_unreachable',
    };
  }

  const challengeBody: unknown = await challengeRes.json().catch(() => null);
  if (!challengeRes.ok || !isPlainRecord(challengeBody)) {
    const errorDetail =
      isPlainRecord(challengeBody) && typeof challengeBody['error'] === 'string'
        ? challengeBody['error']
        : `sep10_challenge_http_${challengeRes.status}`;
    return {
      ok: false,
      status: 'auth_error',
      webAuthEndpoint: safeEndpoint,
      account,
      reason: errorDetail,
    };
  }

  const challengeXdr =
    typeof challengeBody['transaction'] === 'string' ? challengeBody['transaction'].trim() : '';
  const networkPassphrase =
    typeof challengeBody['network_passphrase'] === 'string'
      ? challengeBody['network_passphrase'].trim()
      : '';
  if (!challengeXdr || !networkPassphrase) {
    return {
      ok: false,
      status: 'invalid_challenge',
      webAuthEndpoint: safeEndpoint,
      account,
      reason: !challengeXdr ? 'missing_challenge_transaction' : 'missing_network_passphrase',
    };
  }

  let parsedTx: Transaction | FeeBumpTransaction;
  try {
    parsedTx = TransactionBuilder.fromXdr(challengeXdr, networkPassphrase);
  } catch {
    return {
      ok: false,
      status: 'invalid_challenge',
      webAuthEndpoint: safeEndpoint,
      account,
      reason: 'malformed_challenge_xdr',
    };
  }

  if (parsedTx instanceof FeeBumpTransaction || !(parsedTx instanceof Transaction)) {
    return {
      ok: false,
      status: 'invalid_challenge',
      webAuthEndpoint: safeEndpoint,
      account,
      reason: 'challenge_must_not_be_fee_bump',
    };
  }

  if (parsedTx.sequence !== '0') {
    return {
      ok: false,
      status: 'invalid_challenge',
      webAuthEndpoint: safeEndpoint,
      account,
      reason: 'challenge_sequence_must_be_zero',
    };
  }

  if (
    parsedTx.operations.length === 0 ||
    !parsedTx.operations.every((op) => op.type === 'manageData')
  ) {
    return {
      ok: false,
      status: 'invalid_challenge',
      webAuthEndpoint: safeEndpoint,
      account,
      reason: 'challenge_operations_must_be_manage_data',
    };
  }

  const firstOp = parsedTx.operations[0];
  if (firstOp?.source !== account) {
    return {
      ok: false,
      status: 'invalid_challenge',
      webAuthEndpoint: safeEndpoint,
      account,
      reason: 'challenge_client_account_mismatch',
    };
  }

  if (!expectedSigningKey || !StrKey.isValidEd25519PublicKey(expectedSigningKey)) {
    return {
      ok: false,
      status: 'invalid_challenge',
      webAuthEndpoint: safeEndpoint,
      account,
      reason: 'missing_anchor_signing_key',
    };
  }

  if (
    parsedTx.source !== expectedSigningKey ||
    !WebAuth.verifyTxSignedBy(parsedTx, expectedSigningKey)
  ) {
    return {
      ok: false,
      status: 'invalid_challenge',
      webAuthEndpoint: safeEndpoint,
      account,
      reason: 'challenge_server_signature_mismatch',
    };
  }

  if (!clientSecret) {
    return {
      ok: false,
      status: 'signature_required',
      webAuthEndpoint: safeEndpoint,
      account,
      challengeXdr,
      networkPassphrase,
    };
  }

  parsedTx.sign(Keypair.fromSecret(clientSecret));
  if (clientDomainSecret) {
    parsedTx.sign(Keypair.fromSecret(clientDomainSecret));
  }
  const signedXdr = parsedTx.toXdr();

  let tokenRes: Response;
  try {
    tokenRes = await fetchSafeStellarHttps(
      fetchFn,
      safeEndpoint,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({ transaction: signedXdr }),
        signal: AbortSignal.timeout(ANCHOR_TIMEOUT_MS),
      },
      'SEP-10 token endpoint'
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    return {
      ok: false,
      status: 'auth_error',
      webAuthEndpoint: safeEndpoint,
      account,
      reason: message.startsWith('SECURITY_BLOCK:') ? message : 'sep10_token_unreachable',
    };
  }

  const tokenBody: unknown = await tokenRes.json().catch(() => null);
  if (!tokenRes.ok || !isPlainRecord(tokenBody)) {
    const errorDetail =
      isPlainRecord(tokenBody) && typeof tokenBody['error'] === 'string'
        ? tokenBody['error']
        : `sep10_token_http_${tokenRes.status}`;
    return {
      ok: false,
      status: 'auth_error',
      webAuthEndpoint: safeEndpoint,
      account,
      reason: errorDetail,
    };
  }

  const token = typeof tokenBody['token'] === 'string' ? tokenBody['token'].trim() : '';
  if (!token) {
    return {
      ok: false,
      status: 'auth_error',
      webAuthEndpoint: safeEndpoint,
      account,
      reason: 'missing_sep10_jwt_token',
    };
  }

  const expiresAt = decodeJwtExpirationIso(token);
  return {
    ok: true,
    status: 'authenticated',
    webAuthEndpoint: safeEndpoint,
    account,
    token,
    ...(expiresAt ? { expiresAt } : {}),
    networkPassphrase,
  };
}

function asOptionalTrimmedString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function asOptionalAmountString(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
}

function parseSep24TransactionRecord(raw: unknown): Sep24TransactionRecord | null {
  if (!isPlainRecord(raw)) {
    return null;
  }
  const id = asOptionalTrimmedString(raw['id']);
  const kind = raw['kind'];
  const status = asOptionalTrimmedString(raw['status']);
  if (!id || (kind !== 'deposit' && kind !== 'withdraw') || !status) {
    return null;
  }
  const moreInfoUrl = tryNormalizeSafeUrl(
    asOptionalTrimmedString(raw['more_info_url']),
    'SEP-24 more_info_url'
  );
  const amountIn = asOptionalAmountString(raw['amount_in']);
  const amountOut = asOptionalAmountString(raw['amount_out']);
  const amountFee = asOptionalAmountString(raw['amount_fee']);
  const withdrawAnchorAccount = asOptionalTrimmedString(raw['withdraw_anchor_account']);
  const withdrawMemo = asOptionalTrimmedString(raw['withdraw_memo']);
  const withdrawMemoType = asOptionalTrimmedString(raw['withdraw_memo_type']);
  const externalTransactionId = asOptionalTrimmedString(raw['external_transaction_id']);
  const stellarTransactionId = asOptionalTrimmedString(raw['stellar_transaction_id']);
  const startedAt = asOptionalTrimmedString(raw['started_at']);
  const completedAt = asOptionalTrimmedString(raw['completed_at']);
  const message = asOptionalTrimmedString(raw['message']);

  return {
    id,
    kind,
    status,
    ...(moreInfoUrl ? { moreInfoUrl } : {}),
    ...(amountIn ? { amountIn } : {}),
    ...(amountOut ? { amountOut } : {}),
    ...(amountFee ? { amountFee } : {}),
    ...(withdrawAnchorAccount ? { withdrawAnchorAccount } : {}),
    ...(withdrawMemo ? { withdrawMemo } : {}),
    ...(withdrawMemoType ? { withdrawMemoType } : {}),
    ...(externalTransactionId ? { externalTransactionId } : {}),
    ...(stellarTransactionId ? { stellarTransactionId } : {}),
    ...(startedAt ? { startedAt } : {}),
    ...(completedAt ? { completedAt } : {}),
    ...(message ? { message } : {}),
  };
}

type ResolvedTransferServer =
  | {
      readonly ok: true;
      readonly anchorDomain: string;
      readonly transferServer: string;
    }
  | {
      readonly ok: false;
      readonly status: 'invalid_request' | 'anchor_unavailable' | 'sep24_unsupported';
      readonly anchorDomain: string;
      readonly reason: string;
    };

async function resolveSep24TransferServer(input: {
  readonly anchorDomain: string;
  readonly transferServer?: string;
  readonly fetchImpl?: typeof fetch;
}): Promise<ResolvedTransferServer> {
  if (input.transferServer?.trim()) {
    let domain: string;
    let safeServer: string;
    try {
      domain = normalizeSafeAnchorDomain(input.anchorDomain);
      safeServer = assertSafeStellarHttpsUrl(input.transferServer, 'SEP-24 transfer server');
    } catch (err) {
      return {
        ok: false,
        status: 'invalid_request',
        anchorDomain: input.anchorDomain.trim(),
        reason: err instanceof Error ? err.message : 'invalid_transfer_server',
      };
    }
    return {
      ok: true,
      anchorDomain: domain,
      transferServer: safeServer,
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
      anchorDomain: discovered.domain,
      reason: discovered.reason ?? 'anchor_discovery_failed',
    };
  }
  if (!discovered.transferServerSep24) {
    return {
      ok: false,
      status: 'sep24_unsupported',
      anchorDomain: discovered.domain,
      reason: 'missing_transfer_server_sep0024',
    };
  }
  return {
    ok: true,
    anchorDomain: discovered.domain,
    transferServer: discovered.transferServerSep24,
  };
}

export async function getSep24Transaction(
  input: GetSep24TransactionInput
): Promise<GetSep24TransactionResult> {
  const id = input.id?.trim();
  const stellarTransactionId = input.stellarTransactionId?.trim();
  const externalTransactionId = input.externalTransactionId?.trim();
  if (!id && !stellarTransactionId && !externalTransactionId) {
    return {
      ok: false,
      status: 'invalid_request',
      anchorDomain: input.anchorDomain.trim(),
      reason: 'missing_transaction_identifier',
    };
  }

  const authToken = input.authToken.trim();
  if (!authToken) {
    return {
      ok: false,
      status: 'auth_required',
      anchorDomain: input.anchorDomain.trim(),
      reason: 'missing_auth_token',
    };
  }

  const resolved = await resolveSep24TransferServer({
    anchorDomain: input.anchorDomain,
    ...(input.transferServer !== undefined ? { transferServer: input.transferServer } : {}),
    ...(input.fetchImpl !== undefined ? { fetchImpl: input.fetchImpl } : {}),
  });
  if (!resolved.ok) {
    return {
      ok: false,
      status: resolved.status,
      anchorDomain: resolved.anchorDomain,
      reason: resolved.reason,
    };
  }

  const queryUrl = new URL(`${trimTrailingSlashes(resolved.transferServer)}/transaction`);
  if (id) queryUrl.searchParams.set('id', id);
  if (stellarTransactionId) {
    queryUrl.searchParams.set('stellar_transaction_id', stellarTransactionId);
  }
  if (externalTransactionId) {
    queryUrl.searchParams.set('external_transaction_id', externalTransactionId);
  }
  if (input.lang?.trim()) {
    queryUrl.searchParams.set('lang', input.lang.trim());
  }

  const fetchFn: typeof fetch =
    input.fetchImpl ?? (((u, init) => globalThis.fetch(u, init)) as typeof fetch);

  let response: Response;
  try {
    response = await fetchSafeStellarHttps(
      fetchFn,
      queryUrl.toString(),
      {
        method: 'GET',
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${authToken}`,
        },
        signal: AbortSignal.timeout(ANCHOR_TIMEOUT_MS),
      },
      'SEP-24 transaction endpoint'
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    return {
      ok: false,
      status: 'anchor_error',
      anchorDomain: resolved.anchorDomain,
      transferServer: resolved.transferServer,
      reason: message.startsWith('SECURITY_BLOCK:') ? message : 'sep24_transaction_unreachable',
    };
  }

  if (response.status === 401 || response.status === 403) {
    return {
      ok: false,
      status: 'auth_required',
      anchorDomain: resolved.anchorDomain,
      transferServer: resolved.transferServer,
      reason: `sep24_auth_rejected_http_${response.status}`,
    };
  }

  if (response.status === 404) {
    return {
      ok: false,
      status: 'not_found',
      anchorDomain: resolved.anchorDomain,
      transferServer: resolved.transferServer,
      reason: 'sep24_transaction_not_found',
    };
  }

  const body: unknown = await response.json().catch(() => null);
  if (!response.ok || !isPlainRecord(body)) {
    const errorDetail =
      isPlainRecord(body) && typeof body['error'] === 'string'
        ? body['error']
        : `http_${response.status}`;
    return {
      ok: false,
      status: 'anchor_error',
      anchorDomain: resolved.anchorDomain,
      transferServer: resolved.transferServer,
      reason: errorDetail,
    };
  }

  const transaction = parseSep24TransactionRecord(body['transaction']);
  if (!transaction) {
    return {
      ok: false,
      status: 'anchor_error',
      anchorDomain: resolved.anchorDomain,
      transferServer: resolved.transferServer,
      reason: 'invalid_sep24_transaction_payload',
    };
  }

  return {
    ok: true,
    status: 'ok',
    anchorDomain: resolved.anchorDomain,
    transferServer: resolved.transferServer,
    transaction,
  };
}

export async function listSep24Transactions(
  input: ListSep24TransactionsInput
): Promise<ListSep24TransactionsResult> {
  const assetCode = input.assetCode.trim().toUpperCase();
  if (!assetCode) {
    return {
      ok: false,
      status: 'invalid_request',
      anchorDomain: input.anchorDomain.trim(),
      assetCode,
      transactions: [],
      reason: 'missing_asset_code',
    };
  }

  if (input.limit !== undefined && (!Number.isInteger(input.limit) || input.limit <= 0)) {
    return {
      ok: false,
      status: 'invalid_request',
      anchorDomain: input.anchorDomain.trim(),
      assetCode,
      transactions: [],
      reason: 'invalid_limit',
    };
  }

  const authToken = input.authToken.trim();
  if (!authToken) {
    return {
      ok: false,
      status: 'auth_required',
      anchorDomain: input.anchorDomain.trim(),
      assetCode,
      transactions: [],
      reason: 'missing_auth_token',
    };
  }

  const resolved = await resolveSep24TransferServer({
    anchorDomain: input.anchorDomain,
    ...(input.transferServer !== undefined ? { transferServer: input.transferServer } : {}),
    ...(input.fetchImpl !== undefined ? { fetchImpl: input.fetchImpl } : {}),
  });
  if (!resolved.ok) {
    return {
      ok: false,
      status: resolved.status,
      anchorDomain: resolved.anchorDomain,
      assetCode,
      transactions: [],
      reason: resolved.reason,
    };
  }

  const queryUrl = new URL(`${trimTrailingSlashes(resolved.transferServer)}/transactions`);
  queryUrl.searchParams.set('asset_code', assetCode);
  if (input.kind) queryUrl.searchParams.set('kind', input.kind);
  if (input.limit !== undefined) queryUrl.searchParams.set('limit', String(input.limit));
  if (input.noOlderThan?.trim()) {
    queryUrl.searchParams.set('no_older_than', input.noOlderThan.trim());
  }
  if (input.pagingId?.trim()) {
    queryUrl.searchParams.set('paging_id', input.pagingId.trim());
  }
  if (input.lang?.trim()) {
    queryUrl.searchParams.set('lang', input.lang.trim());
  }

  const fetchFn: typeof fetch =
    input.fetchImpl ?? (((u, init) => globalThis.fetch(u, init)) as typeof fetch);

  let response: Response;
  try {
    response = await fetchSafeStellarHttps(
      fetchFn,
      queryUrl.toString(),
      {
        method: 'GET',
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${authToken}`,
        },
        signal: AbortSignal.timeout(ANCHOR_TIMEOUT_MS),
      },
      'SEP-24 transactions endpoint'
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    return {
      ok: false,
      status: 'anchor_error',
      anchorDomain: resolved.anchorDomain,
      transferServer: resolved.transferServer,
      assetCode,
      transactions: [],
      reason: message.startsWith('SECURITY_BLOCK:') ? message : 'sep24_transactions_unreachable',
    };
  }

  if (response.status === 401 || response.status === 403) {
    return {
      ok: false,
      status: 'auth_required',
      anchorDomain: resolved.anchorDomain,
      transferServer: resolved.transferServer,
      assetCode,
      transactions: [],
      reason: `sep24_auth_rejected_http_${response.status}`,
    };
  }

  const body: unknown = await response.json().catch(() => null);
  if (!response.ok || !isPlainRecord(body) || !Array.isArray(body['transactions'])) {
    const errorDetail =
      isPlainRecord(body) && typeof body['error'] === 'string'
        ? body['error']
        : response.ok
          ? 'invalid_sep24_transactions_payload'
          : `http_${response.status}`;
    return {
      ok: false,
      status: 'anchor_error',
      anchorDomain: resolved.anchorDomain,
      transferServer: resolved.transferServer,
      assetCode,
      transactions: [],
      reason: errorDetail,
    };
  }

  const transactions: Sep24TransactionRecord[] = [];
  for (const item of body['transactions']) {
    const parsed = parseSep24TransactionRecord(item);
    if (parsed) {
      transactions.push(parsed);
    }
  }

  return {
    ok: true,
    status: 'ok',
    anchorDomain: resolved.anchorDomain,
    transferServer: resolved.transferServer,
    assetCode,
    transactions,
  };
}

async function startSep24InteractiveSessionWithDiscovery(
  discovered: DiscoveredStellarAnchor,
  input: StartSep24InteractiveSessionInput
): Promise<Sep24InteractiveSessionResult> {
  const assetCode = input.assetCode.trim().toUpperCase();
  const account = input.account.trim();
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
      ...(discovered.sep24Info ? { sep24Info: discovered.sep24Info } : {}),
      reason: 'missing_transfer_server_sep0024',
    };
  }

  const terms = discovered.sep24Info?.[input.kind][assetCode];
  const unavailable = {
    ok: false,
    authRequired: false,
    anchorDomain: discovered.domain,
    kind: input.kind,
    assetCode,
  };
  if (!terms?.enabled) {
    return { ...unavailable, status: 'sep24_unsupported', reason: 'unsupported_anchor_mode' };
  }
  if (input.amount !== undefined) {
    const amount = amountStroops(input.amount.trim());
    if (!amount) return { ...unavailable, status: 'invalid_request', reason: 'invalid_amount' };
    if (
      (terms.minAmount !== undefined && amount < amountStroops(terms.minAmount)!) ||
      (terms.maxAmount !== undefined && amount > amountStroops(terms.maxAmount)!)
    ) {
      return {
        ...unavailable,
        status: 'invalid_request',
        reason: 'amount_outside_provider_limits',
      };
    }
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
      ...(discovered.sep24Info ? { sep24Info: discovered.sep24Info } : {}),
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
    response = await fetchSafeStellarHttps(
      fetchFn,
      endpoint,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify(requestBody),
        signal: AbortSignal.timeout(ANCHOR_TIMEOUT_MS),
      },
      'SEP-24 interactive endpoint'
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    return {
      ok: false,
      status: 'anchor_error',
      authRequired: false,
      anchorDomain: discovered.domain,
      kind: input.kind,
      assetCode,
      transferServer: discovered.transferServerSep24,
      ...(discovered.sep24Info ? { sep24Info: discovered.sep24Info } : {}),
      reason: message.startsWith('SECURITY_BLOCK:') ? message : 'sep24_interactive_unreachable',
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
      ...(discovered.sep24Info ? { sep24Info: discovered.sep24Info } : {}),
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
      ...(discovered.sep24Info ? { sep24Info: discovered.sep24Info } : {}),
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
      ...(discovered.sep24Info ? { sep24Info: discovered.sep24Info } : {}),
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
    ...(discovered.sep24Info ? { sep24Info: discovered.sep24Info } : {}),
    interactiveUrl: safeInteractiveUrl,
    ...(transactionId ? { transactionId } : {}),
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
  return startSep24InteractiveSessionWithDiscovery(discovered, input);
}

export async function startMoneyGramRampSession(
  input: StartMoneyGramRampSessionInput
): Promise<MoneyGramRampSessionResult> {
  const anchorDomain = input.anchorDomain ?? resolveMoneyGramAnchorDomain(input.network);
  if (!isMoneyGramAnchorDomain(input.network, anchorDomain)) {
    return {
      ok: false,
      status: 'invalid_request',
      authRequired: false,
      network: input.network,
      anchorDomain,
      kind: input.kind,
      assetCode: 'USDC',
      reason: 'invalid_moneygram_domain',
    };
  }
  const assetCode = (input.assetCode ?? 'USDC').trim().toUpperCase();
  const account = input.account.trim();
  if (!assetCode) {
    return {
      ok: false,
      status: 'invalid_request',
      authRequired: false,
      network: input.network,
      anchorDomain,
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
      network: input.network,
      anchorDomain,
      kind: input.kind,
      assetCode,
      reason: 'invalid_stellar_account',
    };
  }

  const discovered = await discoverStellarAnchor({
    domain: anchorDomain,
    fetchImpl: input.fetchImpl,
  });
  if (!discovered.ok) {
    return {
      ok: false,
      status: 'anchor_unavailable',
      authRequired: false,
      network: input.network,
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
      network: input.network,
      anchorDomain: discovered.domain,
      kind: input.kind,
      assetCode,
      ...(discovered.webAuthEndpoint ? { webAuthEndpoint: discovered.webAuthEndpoint } : {}),
      ...(discovered.signingKey ? { signingKey: discovered.signingKey } : {}),
      ...(discovered.sep24Info ? { sep24Info: discovered.sep24Info } : {}),
      reason: 'missing_transfer_server_sep0024',
    };
  }

  let resolvedAuthToken = input.authToken?.trim();
  let authExpiresAt: string | undefined;

  if (!resolvedAuthToken && input.clientSecret?.trim()) {
    if (!discovered.webAuthEndpoint) {
      return {
        ok: false,
        status: 'anchor_error',
        authRequired: true,
        network: input.network,
        anchorDomain: discovered.domain,
        kind: input.kind,
        assetCode,
        transferServer: discovered.transferServerSep24,
        ...(discovered.sep24Info ? { sep24Info: discovered.sep24Info } : {}),
        reason: 'missing_web_auth_endpoint',
      };
    }

    const auth = await authenticateSep10({
      webAuthEndpoint: discovered.webAuthEndpoint,
      account,
      homeDomain: discovered.domain,
      clientSecret: input.clientSecret,
      ...(input.clientDomain !== undefined ? { clientDomain: input.clientDomain } : {}),
      ...(input.clientDomainSecret !== undefined
        ? { clientDomainSecret: input.clientDomainSecret }
        : {}),
      ...(discovered.signingKey ? { expectedSigningKey: discovered.signingKey } : {}),
      ...(input.fetchImpl !== undefined ? { fetchImpl: input.fetchImpl } : {}),
    });

    if (!auth.ok) {
      if (auth.status === 'signature_required') {
        return {
          ok: false,
          status: 'auth_required',
          authRequired: true,
          network: input.network,
          anchorDomain: discovered.domain,
          kind: input.kind,
          assetCode,
          transferServer: discovered.transferServerSep24,
          webAuthEndpoint: discovered.webAuthEndpoint,
          ...(discovered.signingKey ? { signingKey: discovered.signingKey } : {}),
          ...(discovered.sep24Info ? { sep24Info: discovered.sep24Info } : {}),
          challengeXdr: auth.challengeXdr,
          networkPassphrase: auth.networkPassphrase,
          reason: 'sep10_signature_required',
        };
      }
      return {
        ok: false,
        status: auth.status === 'invalid_request' ? 'invalid_request' : 'anchor_error',
        authRequired: false,
        network: input.network,
        anchorDomain: discovered.domain,
        kind: input.kind,
        assetCode,
        transferServer: discovered.transferServerSep24,
        webAuthEndpoint: discovered.webAuthEndpoint,
        ...(discovered.signingKey ? { signingKey: discovered.signingKey } : {}),
        ...(discovered.sep24Info ? { sep24Info: discovered.sep24Info } : {}),
        reason: auth.reason,
      };
    }

    resolvedAuthToken = auth.token;
    authExpiresAt = auth.expiresAt;
  }

  const session = await startSep24InteractiveSessionWithDiscovery(discovered, {
    anchorDomain: discovered.domain,
    kind: input.kind,
    assetCode,
    account,
    ...(input.amount !== undefined ? { amount: input.amount } : {}),
    ...(resolvedAuthToken ? { authToken: resolvedAuthToken } : {}),
    ...(input.lang !== undefined ? { lang: input.lang } : {}),
    ...(input.fetchImpl !== undefined ? { fetchImpl: input.fetchImpl } : {}),
  });

  return {
    ...session,
    network: input.network,
    ...(resolvedAuthToken ? { authToken: resolvedAuthToken } : {}),
    ...(authExpiresAt ? { authExpiresAt } : {}),
  };
}
