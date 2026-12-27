import { StrKey } from '@stellar/stellar-sdk';
import { normalizeSafeAnchorDomain } from './sep-anchor';

export type Sep7MemoType = 'MEMO_TEXT' | 'MEMO_ID' | 'MEMO_HASH' | 'MEMO_RETURN';

export interface Sep7PayUriInput {
  readonly destination: string;
  readonly amount?: string;
  readonly assetCode?: string;
  readonly assetIssuer?: string;
  readonly memo?: string;
  readonly memoType?: Sep7MemoType;
  readonly msg?: string;
  readonly networkPassphrase?: string;
  readonly originDomain?: string;
}

export interface ParsedSep7PayUri extends Sep7PayUriInput {
  readonly operation: 'pay';
  readonly rawUri: string;
  readonly signature?: string;
}

const SEP7_SCHEME_PREFIX = 'web+stellar:';
const SEP7_PAY_PREFIX = 'web+stellar:pay?';
const POSITIVE_DECIMAL_RE = /^(?:0|[1-9]\d*)(?:\.(\d{1,7}))?$/;
const MAX_STELLAR_STROOPS = 9_223_372_036_854_775_807n;
const ASSET_CODE_RE = /^[A-Za-z0-9]{1,12}$/;
const UINT64_RE = /^\d+$/;
const MAX_UINT64 = 18_446_744_073_709_551_615n;
const HEX_32_BYTES_RE = /^[0-9a-fA-F]{64}$/;
const MAX_MEMO_TEXT_BYTES = 28;
const MAX_MSG_CHARS = 300;
const ALLOWED_MEMO_TYPES: ReadonlySet<string> = new Set<Sep7MemoType>([
  'MEMO_TEXT',
  'MEMO_ID',
  'MEMO_HASH',
  'MEMO_RETURN',
]);
const UTF8_ENCODER = new TextEncoder();

function isValidSep7Destination(address: string): boolean {
  return StrKey.isValidEd25519PublicKey(address) || StrKey.isValidContract(address);
}

function validatePositiveDecimalAmount(rawAmount: string): string {
  const trimmed = rawAmount.trim();
  const match = POSITIVE_DECIMAL_RE.exec(trimmed);
  if (!match) {
    throw new Error(
      `INVALID_SEP7_AMOUNT: Amount "${rawAmount}" must be a positive decimal with at most 7 decimal places.`
    );
  }
  const [wholePart = '0', fracPart = ''] = trimmed.split('.');
  const stroops = BigInt(wholePart) * 10_000_000n + BigInt(fracPart.padEnd(7, '0'));
  if (stroops <= 0n) {
    throw new Error(`INVALID_SEP7_AMOUNT: Amount "${rawAmount}" must be greater than zero.`);
  }
  if (stroops > MAX_STELLAR_STROOPS) {
    throw new Error(
      `INVALID_SEP7_AMOUNT: Amount "${rawAmount}" exceeds Stellar int64 max stroops.`
    );
  }
  return trimmed;
}

function isValidBase64Bytes32(raw: string): boolean {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw) || raw.length % 4 !== 0) {
    return false;
  }
  try {
    return atob(raw).length === 32;
  } catch {
    return false;
  }
}

function validateSep7Memo(memo: string, memoType: Sep7MemoType): void {
  switch (memoType) {
    case 'MEMO_TEXT': {
      const byteLength = UTF8_ENCODER.encode(memo).byteLength;
      if (byteLength > MAX_MEMO_TEXT_BYTES) {
        throw new Error(
          `INVALID_SEP7_MEMO: MEMO_TEXT exceeds ${MAX_MEMO_TEXT_BYTES} UTF-8 bytes (${byteLength} bytes).`
        );
      }
      return;
    }
    case 'MEMO_ID': {
      if (!UINT64_RE.test(memo) || BigInt(memo) > MAX_UINT64) {
        throw new Error(`INVALID_SEP7_MEMO: MEMO_ID "${memo}" must be an unsigned 64-bit integer.`);
      }
      return;
    }
    case 'MEMO_HASH':
    case 'MEMO_RETURN': {
      if (!isValidBase64Bytes32(memo) && !HEX_32_BYTES_RE.test(memo)) {
        throw new Error(
          `INVALID_SEP7_MEMO: ${memoType} must be a base64-encoded 32-byte hash or 64-char hex string.`
        );
      }
      return;
    }
  }
}

function isSep7MemoType(value: string): value is Sep7MemoType {
  return ALLOWED_MEMO_TYPES.has(value);
}

interface NormalizedSep7PayFields {
  readonly destination: string;
  readonly amount?: string;
  readonly assetCode?: string;
  readonly assetIssuer?: string;
  readonly memo?: string;
  readonly memoType?: Sep7MemoType;
  readonly msg?: string;
  readonly networkPassphrase?: string;
  readonly originDomain?: string;
}

function validateSep7PayInput(input: Sep7PayUriInput): NormalizedSep7PayFields {
  const destination = input.destination.trim();
  if (!isValidSep7Destination(destination)) {
    throw new Error(
      `INVALID_SEP7_DESTINATION: Destination "${input.destination}" must be a valid Stellar G... account or C... contract.`
    );
  }

  let amount: string | undefined;
  if (input.amount !== undefined) {
    const trimmedAmount = input.amount.trim();
    if (trimmedAmount.length === 0) {
      throw new Error('INVALID_SEP7_AMOUNT: Amount must not be empty when provided.');
    }
    amount = validatePositiveDecimalAmount(trimmedAmount);
  }

  let assetCode = input.assetCode?.trim();
  let assetIssuer = input.assetIssuer?.trim();
  if (assetCode === '') assetCode = undefined;
  if (assetIssuer === '') assetIssuer = undefined;

  if (!assetCode && assetIssuer) {
    throw new Error('INVALID_SEP7_ASSET: assetCode is required when assetIssuer is provided.');
  }

  if (assetCode) {
    if (!ASSET_CODE_RE.test(assetCode)) {
      throw new Error(
        `INVALID_SEP7_ASSET: Asset code "${assetCode}" must be 1 to 12 ASCII alphanumeric characters.`
      );
    }
    if (assetCode === 'XLM') {
      if (assetIssuer) {
        throw new Error('INVALID_SEP7_ASSET: Native XLM must not specify an assetIssuer.');
      }
      assetCode = undefined;
    } else {
      if (!assetIssuer || !StrKey.isValidEd25519PublicKey(assetIssuer)) {
        throw new Error(
          `INVALID_SEP7_ASSET: Non-native asset "${assetCode}" requires a valid Ed25519 assetIssuer.`
        );
      }
    }
  }

  const memo = input.memo;
  const memoType = input.memoType;
  if (memoType !== undefined) {
    if (!isSep7MemoType(memoType)) {
      throw new Error(`INVALID_SEP7_MEMO: Unsupported memoType "${String(memoType)}".`);
    }
    if (memo === undefined) {
      throw new Error('INVALID_SEP7_MEMO: memo is required when memoType is specified.');
    }
  }
  if (memo !== undefined) {
    validateSep7Memo(memo, memoType ?? 'MEMO_TEXT');
  }

  let msg: string | undefined;
  if (input.msg !== undefined) {
    if (input.msg.length > MAX_MSG_CHARS) {
      throw new Error(`INVALID_SEP7_MSG: msg exceeds ${MAX_MSG_CHARS} characters.`);
    }
    msg = input.msg;
  }

  let networkPassphrase: string | undefined;
  if (input.networkPassphrase !== undefined) {
    const trimmedPassphrase = input.networkPassphrase.trim();
    if (!trimmedPassphrase) {
      throw new Error(
        'INVALID_SEP7_NETWORK_PASSPHRASE: networkPassphrase must not be empty when provided.'
      );
    }
    networkPassphrase = trimmedPassphrase;
  }

  let originDomain: string | undefined;
  if (input.originDomain !== undefined) {
    originDomain = normalizeSafeAnchorDomain(input.originDomain);
  }

  return {
    destination,
    ...(amount !== undefined ? { amount } : {}),
    ...(assetCode !== undefined ? { assetCode } : {}),
    ...(assetIssuer !== undefined ? { assetIssuer } : {}),
    ...(memo !== undefined ? { memo } : {}),
    ...(memoType !== undefined ? { memoType } : {}),
    ...(msg !== undefined ? { msg } : {}),
    ...(networkPassphrase !== undefined ? { networkPassphrase } : {}),
    ...(originDomain !== undefined ? { originDomain } : {}),
  };
}

export function buildSep7PayUri(input: Sep7PayUriInput): string {
  const normalized = validateSep7PayInput(input);
  const pairs: Array<readonly [string, string]> = [['destination', normalized.destination]];
  if (normalized.amount !== undefined) {
    pairs.push(['amount', normalized.amount]);
  }
  if (normalized.assetCode !== undefined && normalized.assetIssuer !== undefined) {
    pairs.push(['asset_code', normalized.assetCode]);
    pairs.push(['asset_issuer', normalized.assetIssuer]);
  }
  if (normalized.memo !== undefined) {
    pairs.push(['memo', normalized.memo]);
  }
  if (normalized.memoType !== undefined) {
    pairs.push(['memo_type', normalized.memoType]);
  }
  if (normalized.msg !== undefined) {
    pairs.push(['msg', normalized.msg]);
  }
  if (normalized.networkPassphrase !== undefined) {
    pairs.push(['network_passphrase', normalized.networkPassphrase]);
  }
  if (normalized.originDomain !== undefined) {
    pairs.push(['origin_domain', normalized.originDomain]);
  }

  const query = pairs
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join('&');
  return `${SEP7_PAY_PREFIX}${query}`;
}

export function parseSep7PayUri(uri: string): ParsedSep7PayUri {
  const rawUri = uri.trim();
  if (
    rawUri.slice(0, SEP7_SCHEME_PREFIX.length).toLowerCase() !== SEP7_SCHEME_PREFIX ||
    !rawUri.startsWith('pay?', SEP7_SCHEME_PREFIX.length)
  ) {
    throw new Error('INVALID_SEP7_URI: URI must begin with "web+stellar:pay?".');
  }

  const queryString = rawUri.slice(SEP7_PAY_PREFIX.length);
  if (!queryString) {
    throw new Error('INVALID_SEP7_URI: Missing query parameters.');
  }

  const seenKeys = new Set<string>();
  const params = new Map<string, string>();
  for (const segment of queryString.split('&')) {
    if (!segment) {
      throw new Error('INVALID_SEP7_URI: Empty query parameter segment.');
    }
    const eqIdx = segment.indexOf('=');
    if (eqIdx <= 0) {
      throw new Error(`INVALID_SEP7_URI: Malformed query parameter "${segment}".`);
    }
    let key: string;
    let value: string;
    try {
      key = decodeURIComponent(segment.slice(0, eqIdx));
      value = decodeURIComponent(segment.slice(eqIdx + 1).replace(/\+/g, '%20'));
    } catch {
      throw new Error(`INVALID_SEP7_URI: Invalid percent-encoding in parameter "${segment}".`);
    }
    if (seenKeys.has(key)) {
      throw new Error(`INVALID_SEP7_URI: Duplicate query parameter "${key}".`);
    }
    seenKeys.add(key);
    params.set(key, value);
  }

  const destination = params.get('destination');
  if (!destination) {
    throw new Error('INVALID_SEP7_URI: Missing required "destination" parameter.');
  }

  const rawMemoType = params.get('memo_type');
  let memoType: Sep7MemoType | undefined;
  if (rawMemoType !== undefined) {
    if (!isSep7MemoType(rawMemoType)) {
      throw new Error(`INVALID_SEP7_MEMO: Unsupported memo_type "${rawMemoType}".`);
    }
    memoType = rawMemoType;
  }

  const amount = params.get('amount');
  const assetCode = params.get('asset_code');
  const assetIssuer = params.get('asset_issuer');
  const memo = params.get('memo');
  const msg = params.get('msg');
  const networkPassphrase = params.get('network_passphrase');
  const originDomain = params.get('origin_domain');
  const signature = params.get('signature');

  const validated = validateSep7PayInput({
    destination,
    ...(amount !== undefined ? { amount } : {}),
    ...(assetCode !== undefined ? { assetCode } : {}),
    ...(assetIssuer !== undefined ? { assetIssuer } : {}),
    ...(memo !== undefined ? { memo } : {}),
    ...(memoType !== undefined ? { memoType } : {}),
    ...(msg !== undefined ? { msg } : {}),
    ...(networkPassphrase !== undefined ? { networkPassphrase } : {}),
    ...(originDomain !== undefined ? { originDomain } : {}),
  });

  return {
    operation: 'pay',
    rawUri,
    ...validated,
    ...(signature !== undefined && signature.trim().length > 0 ? { signature } : {}),
  };
}
