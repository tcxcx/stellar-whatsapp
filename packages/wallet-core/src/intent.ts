import type {
  AssetBalance,
  CanonicalTransferIntent,
  CustomerDisplayCurrency,
  CustomerFiatBalanceSummary,
  ForeignCurrencyHolding,
  MulticurrencyWalletNetwork,
  PasskeyAssertionProof,
  UnderlyingStableAsset,
  UnifiedCurrencyBalance,
  UnifiedMulticurrencyPortfolio,
} from './types';

export const WALLET_INTENT_DOMAIN = 'pasillo:wallet-intent:v1';

const SECRET_PATTERNS: readonly RegExp[] = [
  /\bS[A-Z2-7]{55}\b/,
  /\b0x[a-fA-F0-9]{64}\b/,
  /"privateKey"\s*:/i,
  /"secretSeed"\s*:/i,
  /"mnemonic"\s*:/i,
];

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function base64UrlToBytes(input: string): Uint8Array<ArrayBuffer> {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + '='.repeat(padLen);
  const binary = atob(padded);
  const buffer = new ArrayBuffer(binary.length);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function assertNoRawPrivateKeys(payload: unknown): void {
  const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload);
  for (const pattern of SECRET_PATTERNS) {
    if (pattern.test(serialized)) {
      throw new Error('SECURITY_VIOLATION: raw private key or seed detected in wallet payload.');
    }
  }
}

export function canonicalizeIntentForHashing(intent: CanonicalTransferIntent): string {
  return JSON.stringify({
    domain: WALLET_INTENT_DOMAIN,
    intentId: intent.intentId,
    customerId: intent.customerId,
    lane: intent.lane,
    actionKind: intent.actionKind,
    family: intent.family,
    network: intent.network,
    walletAddress: intent.walletAddress,
    asset: intent.asset,
    assetDecimals: intent.assetDecimals,
    recipientAddress: intent.recipientAddress,
    recipientMemo: intent.recipientMemo ?? null,
    beneficiaryId: intent.beneficiaryId,
    amountMinor: intent.amountMinor,
    feeMinor: intent.feeMinor,
    displayCurrency: intent.displayCurrency,
    displayAmountCents: intent.displayAmountCents,
    displayFeeCents: intent.displayFeeCents,
    nonce: intent.nonce,
    expiresAt: intent.expiresAt,
  });
}

export async function computeIntentHash(intent: CanonicalTransferIntent): Promise<string> {
  const canonical = canonicalizeIntentForHashing(intent);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  return bytesToHex(new Uint8Array(digest));
}

export async function verifyIntentIntegrity(
  intent: CanonicalTransferIntent,
  expectedIntentHash: string
): Promise<boolean> {
  const computed = await computeIntentHash(intent);
  if (computed.length !== expectedIntentHash.length) return false;
  let diff = 0;
  for (let i = 0; i < computed.length; i += 1) {
    diff |= computed.charCodeAt(i) ^ expectedIntentHash.charCodeAt(i);
  }
  return diff === 0;
}

export function scaleStablecoinDecimals(input: {
  readonly amountMinor: string;
  readonly fromDecimals: 6 | 7;
  readonly toDecimals: 6 | 7;
}): string {
  if (!/^\d+$/.test(input.amountMinor)) {
    throw new Error(`Invalid unsigned integer minor amount "${input.amountMinor}".`);
  }
  const value = BigInt(input.amountMinor);
  if (input.fromDecimals === input.toDecimals) {
    return value.toString();
  }
  if (input.fromDecimals === 6 && input.toDecimals === 7) {
    return (value * 10n).toString();
  }
  if (value % 10n !== 0n) {
    throw new Error(
      'Lossy Stellar 7-decimal to EVM 6-decimal conversion refused; truncate explicitly at quote boundary.'
    );
  }
  return (value / 10n).toString();
}

export function underlyingAssetToFiatCurrency(
  asset: UnderlyingStableAsset
): CustomerDisplayCurrency {
  return asset === 'EURC' ? 'EUR' : 'USD';
}

export function summarizeBalancesAsFiat(
  customerId: string,
  balances: readonly AssetBalance[],
  primaryCurrency: CustomerDisplayCurrency = 'USD',
  now = new Date()
): CustomerFiatBalanceSummary {
  const byCurrency = new Map<CustomerDisplayCurrency, number>();
  for (const b of balances) {
    byCurrency.set(
      b.displayCurrency,
      (byCurrency.get(b.displayCurrency) ?? 0) + b.displayAmountCents
    );
  }
  const currencies = [...byCurrency.entries()].map(([currency, availableCents]) => ({
    currency,
    availableCents,
  }));
  const totalAvailableCents = byCurrency.get(primaryCurrency) ?? 0;
  return {
    customerId,
    primaryCurrency,
    totalAvailableCents,
    currencies,
    updatedAt: now.toISOString(),
  };
}

const ALLOWED_MULTICURRENCY_NETWORKS: ReadonlySet<MulticurrencyWalletNetwork> = new Set([
  'stellar-testnet',
  'stellar-mainnet',
  'arc-testnet',
  'arc-mainnet',
]);

const ZERO_DECIMAL_FIAT_CURRENCIES: ReadonlySet<string> = new Set(['JPY', 'KRW']);

const FORBIDDEN_CHAIN_OR_CRYPTO_CODES: ReadonlySet<string> = new Set([
  'ARC',
  'EVM',
  'XLM',
  'ETH',
  'SOL',
  'BTC',
]);

function formatScaledRawAsFiatDisplay(
  totalScaledRaw: bigint,
  rawDecimals: number,
  currencyCode: string
): string {
  const fiatDecimals = ZERO_DECIMAL_FIAT_CURRENCIES.has(currencyCode) ? 0 : 2;
  const minorUnits =
    rawDecimals >= fiatDecimals
      ? totalScaledRaw / 10n ** BigInt(rawDecimals - fiatDecimals)
      : totalScaledRaw * 10n ** BigInt(fiatDecimals - rawDecimals);
  if (fiatDecimals === 0) {
    return minorUnits.toString();
  }
  const divisor = 10n ** BigInt(fiatDecimals);
  const whole = minorUnits / divisor;
  const frac = (minorUnits % divisor).toString().padStart(fiatDecimals, '0');
  return `${whole.toString()}.${frac}`;
}

export function summarizeUnifiedMulticurrencyPortfolio(
  customerId: string,
  holdings: readonly ForeignCurrencyHolding[],
  now = new Date()
): UnifiedMulticurrencyPortfolio {
  const grouped = new Map<
    string,
    { maxDecimals: number; totalScaledRaw: bigint; usdEquivalentCents: number }
  >();
  let totalUsdEquivalentCents = 0;

  for (const holding of holdings) {
    if (holding.synthetic !== false) {
      throw new Error(
        'SECURITY_BLOCK: Synthetic tokens are forbidden in unified multicurrency portfolios.'
      );
    }
    if (!ALLOWED_MULTICURRENCY_NETWORKS.has(holding.network)) {
      throw new Error(`Unsupported multicurrency holding network "${String(holding.network)}".`);
    }
    const currencyCode = holding.currencyCode.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currencyCode) || FORBIDDEN_CHAIN_OR_CRYPTO_CODES.has(currencyCode)) {
      throw new Error(`Invalid fiat currencyCode "${holding.currencyCode}".`);
    }
    if (!Number.isInteger(holding.decimals) || holding.decimals < 0 || holding.decimals > 18) {
      throw new Error(`Invalid token decimals "${String(holding.decimals)}" for ${currencyCode}.`);
    }
    if (!/^\d+$/.test(holding.rawAmount)) {
      throw new Error(
        `Invalid unsigned integer rawAmount "${holding.rawAmount}" for ${currencyCode}.`
      );
    }
    if (!Number.isSafeInteger(holding.usdEquivalentCents) || holding.usdEquivalentCents < 0) {
      throw new Error(
        `Invalid usdEquivalentCents "${String(holding.usdEquivalentCents)}" for ${currencyCode}.`
      );
    }

    const raw = BigInt(holding.rawAmount);
    const existing = grouped.get(currencyCode);
    if (!existing) {
      grouped.set(currencyCode, {
        maxDecimals: holding.decimals,
        totalScaledRaw: raw,
        usdEquivalentCents: holding.usdEquivalentCents,
      });
    } else {
      if (holding.decimals > existing.maxDecimals) {
        const factor = 10n ** BigInt(holding.decimals - existing.maxDecimals);
        existing.totalScaledRaw = existing.totalScaledRaw * factor + raw;
        existing.maxDecimals = holding.decimals;
      } else {
        const factor = 10n ** BigInt(existing.maxDecimals - holding.decimals);
        existing.totalScaledRaw += raw * factor;
      }
      existing.usdEquivalentCents += holding.usdEquivalentCents;
    }
    totalUsdEquivalentCents += holding.usdEquivalentCents;
  }

  const balances: UnifiedCurrencyBalance[] = [...grouped.entries()].map(
    ([currencyCode, bucket]) => {
      const displayAmount = formatScaledRawAsFiatDisplay(
        bucket.totalScaledRaw,
        bucket.maxDecimals,
        currencyCode
      );
      return {
        currencyCode,
        displayAmount,
        usdEquivalentCents: bucket.usdEquivalentCents,
        displayLabel: `${displayAmount} ${currencyCode}`,
      };
    }
  );

  balances.sort((a, b) => {
    if (a.currencyCode === 'USD' && b.currencyCode !== 'USD') return -1;
    if (b.currencyCode === 'USD' && a.currencyCode !== 'USD') return 1;
    if (b.usdEquivalentCents !== a.usdEquivalentCents) {
      return b.usdEquivalentCents - a.usdEquivalentCents;
    }
    return a.currencyCode.localeCompare(b.currencyCode);
  });

  return {
    customerId,
    totalUsdEquivalentCents,
    balances,
    updatedAt: now.toISOString(),
  };
}

export interface PasskeyVerificationResult {
  readonly ok: boolean;
  readonly reason?: string;
  readonly signCount?: number;
}

function trimLeadingZeroAndPad32(intBytes: Uint8Array): Uint8Array | null {
  let start = 0;
  while (start < intBytes.length - 1 && intBytes[start] === 0x00) {
    start += 1;
  }
  const stripped = intBytes.subarray(start);
  if (stripped.length > 32) return null;
  const out = new Uint8Array(32);
  out.set(stripped, 32 - stripped.length);
  return out;
}

function parseDerEcdsaP256ToRaw(sig: Uint8Array): Uint8Array<ArrayBuffer> | null {
  if (sig.length < 8 || sig[0] !== 0x30) return null;
  const seqLen = sig[1] ?? 0;
  if (seqLen >= 0x80 || seqLen !== sig.length - 2) return null;
  if (sig[2] !== 0x02) return null;
  const rLen = sig[3] ?? 0;
  if (rLen < 1 || rLen > 33 || 4 + rLen + 2 > sig.length) return null;
  const rBytes = sig.subarray(4, 4 + rLen);
  const sTagOffset = 4 + rLen;
  if (sig[sTagOffset] !== 0x02) return null;
  const sLen = sig[sTagOffset + 1] ?? 0;
  if (sLen < 1 || sLen > 33 || sTagOffset + 2 + sLen !== sig.length) return null;
  const sBytes = sig.subarray(sTagOffset + 2);
  const r32 = trimLeadingZeroAndPad32(rBytes);
  const s32 = trimLeadingZeroAndPad32(sBytes);
  if (!r32 || !s32) return null;
  const raw = new Uint8Array(new ArrayBuffer(64));
  raw.set(r32, 0);
  raw.set(s32, 32);
  return raw;
}

export function normalizeEcdsaP256SignatureToRaw(sig: Uint8Array): Uint8Array<ArrayBuffer> | null {
  if (sig.length >= 8 && sig[0] === 0x30) {
    const der = parseDerEcdsaP256ToRaw(sig);
    if (der) return der;
  }
  if (sig.length === 64) {
    const copy = new Uint8Array(new ArrayBuffer(64));
    copy.set(sig);
    return copy;
  }
  return null;
}

export async function verifyPasskeyAssertionForIntent(input: {
  readonly proof: PasskeyAssertionProof;
  readonly expectedIntentHash: string;
  readonly expectedChallengeBase64Url?: string;
  readonly expectedCredentialId?: string;
  readonly publicKeySpkiBase64Url: string;
  readonly previousCounter: number;
}): Promise<PasskeyVerificationResult> {
  try {
    if (
      input.expectedCredentialId !== undefined &&
      input.proof.credentialId !== input.expectedCredentialId
    ) {
      return { ok: false, reason: 'credential_id_mismatch' };
    }

    const clientDataBytes = base64UrlToBytes(input.proof.clientDataJSONBase64Url);
    const clientDataText = new TextDecoder().decode(clientDataBytes);
    const clientData = JSON.parse(clientDataText) as {
      type?: string;
      challenge?: string;
      origin?: string;
    };

    if (clientData.type !== 'webauthn.get') {
      return { ok: false, reason: 'invalid_webauthn_type' };
    }
    const expectedChallenge =
      input.expectedChallengeBase64Url ??
      bytesToBase64Url(new TextEncoder().encode(input.expectedIntentHash));
    if (clientData.challenge !== expectedChallenge) {
      return { ok: false, reason: 'challenge_intent_mismatch' };
    }
    if (clientData.origin !== input.proof.expectedOrigin) {
      return { ok: false, reason: 'origin_mismatch' };
    }

    const authData = base64UrlToBytes(input.proof.authenticatorDataBase64Url);
    if (authData.length < 37) {
      return { ok: false, reason: 'authenticator_data_too_short' };
    }

    const expectedRpHash = new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input.proof.expectedRpId))
    );
    let rpDiff = 0;
    for (let i = 0; i < 32; i += 1) {
      rpDiff |= (authData[i] ?? 0) ^ (expectedRpHash[i] ?? 0);
    }
    if (rpDiff !== 0) {
      return { ok: false, reason: 'rp_id_hash_mismatch' };
    }

    const flags = authData[32] ?? 0;
    const userPresent = (flags & 0x01) !== 0;
    const userVerified = (flags & 0x04) !== 0;
    if (!userPresent || !userVerified) {
      return { ok: false, reason: 'up_or_uv_flag_missing' };
    }

    const signCount =
      (((authData[33] ?? 0) << 24) |
        ((authData[34] ?? 0) << 16) |
        ((authData[35] ?? 0) << 8) |
        (authData[36] ?? 0)) >>>
      0;
    if (signCount > 0 && signCount <= input.previousCounter) {
      return { ok: false, reason: 'counter_rollback_detected' };
    }

    const clientDataHash = new Uint8Array(await crypto.subtle.digest('SHA-256', clientDataBytes));
    const signedData = new Uint8Array(authData.length + clientDataHash.length);
    signedData.set(authData, 0);
    signedData.set(clientDataHash, authData.length);

    const spkiBytes = base64UrlToBytes(input.publicKeySpkiBase64Url);
    const cryptoKey = await crypto.subtle.importKey(
      'spki',
      spkiBytes,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify']
    );

    const decodedSig = base64UrlToBytes(input.proof.signatureBase64Url);
    const rawSig = normalizeEcdsaP256SignatureToRaw(decodedSig);
    if (!rawSig) {
      return { ok: false, reason: 'invalid_p256_signature_encoding' };
    }
    const verified = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      cryptoKey,
      rawSig,
      signedData
    );
    if (!verified) {
      return { ok: false, reason: 'invalid_p256_signature' };
    }

    return { ok: true, signCount };
  } catch {
    return { ok: false, reason: 'malformed_webauthn_assertion' };
  }
}
