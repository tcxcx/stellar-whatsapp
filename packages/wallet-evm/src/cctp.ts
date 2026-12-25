import { scaleStablecoinDecimals } from '@stellar-whatsapp/wallet-core';
import { EVM_PINNED_CONTRACTS, type EvmSupportedNetwork } from './constants';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STELLAR_STRKEY_RE = /^[GMC][A-Z2-7]{55,}$/;
const STELLAR_CONTRACT_STRKEY_RE = /^C[A-Z2-7]{55}$/;
const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const HEX_BYTES_RE = /^0x(?:[0-9a-fA-F]{2})+$/;

const STELLAR_CONTRACT_VERSION_BYTE = 0x10;
const CCTP_FORWARDER_HOOK_HEADER_BYTES = 32;
const CCTP_FORWARDER_HOOK_VERSION = 0;
const CCTP_FORWARDER_MIN_HOOK_BYTES = 88;

export interface CctpV2TransferPlan {
  readonly direction: 'evm_to_stellar' | 'stellar_to_evm' | 'evm_to_evm';
  readonly sourceNetwork: EvmSupportedNetwork | 'stellar-testnet' | 'stellar-mainnet';
  readonly destinationNetwork: EvmSupportedNetwork | 'stellar-testnet' | 'stellar-mainnet';
  readonly sourceDomain: number;
  readonly destinationDomain: number;
  readonly tokenMessenger: string;
  readonly messageTransmitter: string;
  readonly usdcContract: string;
  readonly amountMinor6Decimals: string;
  readonly stellarAmountMinor7Decimals?: string;
  readonly mintRecipient: string;
  readonly destinationCaller: string;
  readonly finalRecipientStrkey?: string;
  readonly hookData?: `0x${string}`;
  readonly finalityThreshold: 1000 | 2000;
  readonly irisApiBaseUrl: string;
}

export interface DecodedStellarCctpForwarderHookData {
  readonly version: number;
  readonly recipientStrkey: string;
}

export interface ArcDepositForBurnWithHookArgs {
  readonly amount: bigint;
  readonly destinationDomain: number;
  readonly mintRecipientBytes32: `0x${string}`;
  readonly burnToken: `0x${string}`;
  readonly destinationCallerBytes32: `0x${string}`;
  readonly maxFee: bigint;
  readonly minFinalityThreshold: 1000 | 2000;
  readonly hookData: `0x${string}`;
}

export interface PollIrisCctpV2AttestationInput {
  readonly irisApiBaseUrl: string;
  readonly sourceDomain: number;
  readonly transactionHash: string;
  readonly maxAttempts?: number;
  readonly intervalMs?: number;
  readonly fetchImpl?: typeof fetch;
}

export interface IrisCctpV2AttestationResult {
  readonly status: 'complete';
  readonly message: `0x${string}`;
  readonly attestation: `0x${string}`;
  readonly eventNonce: string;
  readonly sourceDomain: number;
  readonly destinationDomain: number | undefined;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) {
    out += b.toString(16).padStart(2, '0');
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array {
  if (!HEX_BYTES_RE.test(hex)) {
    throw new Error('Expected non-empty even-length 0x-prefixed hex string.');
  }
  const byteLen = (hex.length - 2) / 2;
  const out = new Uint8Array(byteLen);
  for (let i = 0; i < byteLen; i += 1) {
    out[i] = Number.parseInt(hex.slice(2 + i * 2, 4 + i * 2), 16);
  }
  return out;
}

function parseHexBytes(value: string): `0x${string}` | null {
  if (!HEX_BYTES_RE.test(value)) return null;
  return `0x${value.slice(2)}`;
}

function parseEvmAddress(address: string): `0x${string}` {
  const trimmed = address.trim();
  if (!EVM_ADDRESS_RE.test(trimmed)) {
    throw new Error(`Expected valid 0x EVM address, received "${address}".`);
  }
  return `0x${trimmed.slice(2)}`;
}

function crc16Xmodem(data: Uint8Array): number {
  let crc = 0x0000;
  for (const byte of data) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

function decodeBase32Unpadded(encoded: string): Uint8Array {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of encoded) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) {
      throw new Error(`Invalid RFC 4648 base32 character "${ch}" in Stellar strkey.`);
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  if (bits > 0 && (value & ((1 << bits) - 1)) !== 0) {
    throw new Error('Non-zero trailing bits in Stellar strkey base32 payload.');
  }
  return new Uint8Array(out);
}

export function decodeStellarContractStrkeyToBytes32(contractStrkey: string): `0x${string}` {
  const trimmed = contractStrkey.trim();
  if (!STELLAR_CONTRACT_STRKEY_RE.test(trimmed)) {
    throw new Error(
      `Expected valid 56-character Stellar C... contract strkey, got "${contractStrkey}".`
    );
  }
  const raw = decodeBase32Unpadded(trimmed);
  if (raw.length !== 35 || raw[0] !== STELLAR_CONTRACT_VERSION_BYTE) {
    throw new Error('Invalid Stellar contract strkey version byte or length.');
  }
  const expectedCrc = crc16Xmodem(raw.subarray(0, 33));
  const actualCrc = (raw[33] ?? 0) | ((raw[34] ?? 0) << 8);
  if (expectedCrc !== actualCrc) {
    throw new Error('Stellar contract strkey CRC16-XMODEM checksum mismatch.');
  }
  return `0x${bytesToHex(raw.subarray(1, 33))}`;
}

export function encodeStellarCctpForwarderHookData(recipientStrkey: string): `0x${string}` {
  const trimmed = recipientStrkey.trim();
  if (!STELLAR_STRKEY_RE.test(trimmed)) {
    throw new Error(
      'CCTP v2 CctpForwarder hookData requires a valid G..., M..., or C... Stellar strkey.'
    );
  }
  const strkeyBytes = new TextEncoder().encode(trimmed);
  const out = new Uint8Array(CCTP_FORWARDER_HOOK_HEADER_BYTES + strkeyBytes.length);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  view.setUint32(24, CCTP_FORWARDER_HOOK_VERSION, false);
  view.setUint32(28, strkeyBytes.length, false);
  out.set(strkeyBytes, CCTP_FORWARDER_HOOK_HEADER_BYTES);
  return `0x${bytesToHex(out)}`;
}

export function decodeStellarCctpForwarderHookData(
  hookDataHex: string
): DecodedStellarCctpForwarderHookData {
  const bytes = hexToBytes(hookDataHex.trim());
  if (bytes.length < CCTP_FORWARDER_MIN_HOOK_BYTES) {
    throw new Error(
      `CctpForwarder hookData too short (${bytes.length} bytes); minimum required is ${CCTP_FORWARDER_MIN_HOOK_BYTES} bytes.`
    );
  }
  for (let i = 0; i < 24; i += 1) {
    if (bytes[i] !== 0) {
      throw new Error(`Expected zero reserved prefix in hookData byte ${i}.`);
    }
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint32(24, false);
  const strkeyLen = view.getUint32(28, false);
  if (CCTP_FORWARDER_HOOK_HEADER_BYTES + strkeyLen !== bytes.length) {
    throw new Error(
      `CctpForwarder hookData length mismatch: header declares ${strkeyLen} strkey bytes, found ${bytes.length - CCTP_FORWARDER_HOOK_HEADER_BYTES}.`
    );
  }
  const recipientStrkey = new TextDecoder('utf-8', { fatal: true }).decode(
    bytes.subarray(CCTP_FORWARDER_HOOK_HEADER_BYTES)
  );
  if (!STELLAR_STRKEY_RE.test(recipientStrkey)) {
    throw new Error(
      `Decoded CctpForwarder recipient "${recipientStrkey}" is not a valid Stellar strkey.`
    );
  }
  return { version, recipientStrkey };
}

export function buildCctpV2StellarBridgePlan(input: {
  readonly direction: 'evm_to_stellar' | 'stellar_to_evm';
  readonly evmNetwork: EvmSupportedNetwork;
  readonly stellarNetwork: 'stellar-testnet' | 'stellar-mainnet';
  readonly amountUsdcMinor6: string;
  readonly stellarRecipientStrkey?: string;
  readonly evmRecipientAddress?: `0x${string}`;
  readonly fastTransfer?: boolean;
}): CctpV2TransferPlan {
  const evmNet = EVM_PINNED_CONTRACTS.networks[input.evmNetwork];
  const isTestnet = evmNet.testnet;
  if (isTestnet !== (input.stellarNetwork === 'stellar-testnet')) {
    throw new Error('CCTP v2 bridge requires matching testnet or mainnet environments.');
  }

  const evmCctp = isTestnet
    ? EVM_PINNED_CONTRACTS.cctpV2.evmTestnet
    : EVM_PINNED_CONTRACTS.cctpV2.evmMainnet;
  const stellarCctp = isTestnet
    ? EVM_PINNED_CONTRACTS.cctpV2.stellarTestnet
    : EVM_PINNED_CONTRACTS.cctpV2.stellarMainnet;
  const irisApiBaseUrl = isTestnet
    ? EVM_PINNED_CONTRACTS.cctpV2.irisSandboxUrl
    : EVM_PINNED_CONTRACTS.cctpV2.irisMainnetUrl;
  const stellarMinor7 = scaleStablecoinDecimals({
    amountMinor: input.amountUsdcMinor6,
    fromDecimals: 6,
    toDecimals: 7,
  });

  if (input.direction === 'evm_to_stellar') {
    const strkey = input.stellarRecipientStrkey?.trim();
    if (!strkey || !STELLAR_STRKEY_RE.test(strkey)) {
      throw new Error(
        'CCTP v2 transfer to Stellar requires a valid G..., M..., or C... strkey encoded in CctpForwarder hookData.'
      );
    }
    return {
      direction: 'evm_to_stellar',
      sourceNetwork: input.evmNetwork,
      destinationNetwork: input.stellarNetwork,
      sourceDomain: evmNet.cctpDomain,
      destinationDomain: 27,
      tokenMessenger: evmCctp.tokenMessengerV2,
      messageTransmitter: stellarCctp.messageTransmitter,
      usdcContract: evmNet.usdcAddress,
      amountMinor6Decimals: input.amountUsdcMinor6,
      stellarAmountMinor7Decimals: stellarMinor7,
      mintRecipient: stellarCctp.cctpForwarder,
      destinationCaller: stellarCctp.cctpForwarder,
      finalRecipientStrkey: strkey,
      hookData: encodeStellarCctpForwarderHookData(strkey),
      finalityThreshold: input.fastTransfer === false ? 2000 : 1000,
      irisApiBaseUrl,
    };
  }

  const evmRecipient = input.evmRecipientAddress?.trim();
  if (!evmRecipient || !EVM_ADDRESS_RE.test(evmRecipient)) {
    throw new Error('CCTP v2 transfer to EVM requires a valid 0x recipient address.');
  }
  return {
    direction: 'stellar_to_evm',
    sourceNetwork: input.stellarNetwork,
    destinationNetwork: input.evmNetwork,
    sourceDomain: 27,
    destinationDomain: evmNet.cctpDomain,
    tokenMessenger: stellarCctp.tokenMessengerMinter,
    messageTransmitter: evmCctp.messageTransmitterV2,
    usdcContract: evmNet.usdcAddress,
    amountMinor6Decimals: input.amountUsdcMinor6,
    stellarAmountMinor7Decimals: stellarMinor7,
    mintRecipient: evmRecipient,
    destinationCaller: evmRecipient,
    finalityThreshold: input.fastTransfer === false ? 2000 : 1000,
    irisApiBaseUrl,
  };
}

export function buildArcDepositForBurnWithHookArgs(
  plan: CctpV2TransferPlan,
  options: { readonly maxFee?: bigint } = {}
): ArcDepositForBurnWithHookArgs {
  if (plan.direction !== 'evm_to_stellar') {
    throw new Error(
      `buildArcDepositForBurnWithHookArgs requires an evm_to_stellar plan, got "${plan.direction}".`
    );
  }
  if (!/^\d+$/.test(plan.amountMinor6Decimals)) {
    throw new Error(`Invalid unsigned minor amount "${plan.amountMinor6Decimals}".`);
  }
  const amount = BigInt(plan.amountMinor6Decimals);
  if (amount <= 0n) {
    throw new Error('CCTP v2 burn amount must be greater than zero.');
  }
  if (plan.mintRecipient !== plan.destinationCaller) {
    throw new Error(
      'CCTP v2 Stellar invariant violated: mintRecipient and destinationCaller must both equal CctpForwarder.'
    );
  }
  if (!plan.hookData) {
    throw new Error('CCTP v2 Stellar transfer plan is missing binary hookData.');
  }
  decodeStellarCctpForwarderHookData(plan.hookData);

  const mintRecipientBytes32 = decodeStellarContractStrkeyToBytes32(plan.mintRecipient);
  const destinationCallerBytes32 = decodeStellarContractStrkeyToBytes32(plan.destinationCaller);
  const burnToken = parseEvmAddress(plan.usdcContract);
  const maxFee = options.maxFee ?? 0n;
  if (maxFee < 0n || maxFee >= amount) {
    throw new Error(`Invalid CCTP v2 maxFee ${maxFee.toString()} for amount ${amount.toString()}.`);
  }

  return {
    amount,
    destinationDomain: plan.destinationDomain,
    mintRecipientBytes32,
    burnToken,
    destinationCallerBytes32,
    maxFee,
    minFinalityThreshold: plan.finalityThreshold,
    hookData: plan.hookData,
  };
}

function parseOptionalDomain(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) {
    return value;
  }
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    return Number.parseInt(value, 10);
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export async function pollIrisCctpV2Attestation(
  input: PollIrisCctpV2AttestationInput
): Promise<IrisCctpV2AttestationResult> {
  if (!Number.isInteger(input.sourceDomain) || input.sourceDomain < 0) {
    throw new Error(`Invalid CCTP sourceDomain "${input.sourceDomain}".`);
  }
  const txHash = input.transactionHash.trim();
  if (!txHash) {
    throw new Error('transactionHash is required to poll Circle Iris v2 attestation.');
  }
  const maxAttempts = input.maxAttempts ?? 30;
  const intervalMs = input.intervalMs ?? 2_000;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new Error(`maxAttempts must be a positive integer, got ${maxAttempts}.`);
  }
  if (!Number.isInteger(intervalMs) || intervalMs < 0) {
    throw new Error(`intervalMs must be a non-negative integer, got ${intervalMs}.`);
  }

  const fetchImpl: typeof fetch =
    input.fetchImpl ?? (((u, init) => globalThis.fetch(u, init)) as typeof fetch);
  const baseUrl = input.irisApiBaseUrl.replace(/\/+$/, '');
  const url = `${baseUrl}/v2/messages/${input.sourceDomain}?transactionHash=${encodeURIComponent(txHash)}`;

  async function pollAttempt(
    attempt: number,
    lastStatus: string
  ): Promise<IrisCctpV2AttestationResult> {
    if (attempt > maxAttempts) {
      throw new Error(
        `Timed out waiting for Circle Iris v2 attestation after ${maxAttempts} attempt(s) for domain ${input.sourceDomain} tx ${txHash} (last status: ${lastStatus}).`
      );
    }

    const response = await fetchImpl(url, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 404) {
      if (attempt < maxAttempts && intervalMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, intervalMs));
      }
      return pollAttempt(attempt + 1, 'not_indexed_yet');
    }
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new Error(
        `Circle Iris v2 attestation request failed with HTTP ${response.status} for domain ${input.sourceDomain} tx ${txHash}: ${body.slice(0, 200)}`
      );
    }

    const payload: unknown = await response.json();
    const messages =
      isRecord(payload) && Array.isArray(payload.messages) ? payload.messages : undefined;
    const first = messages?.[0];

    let nextStatus = 'no_messages';
    if (isRecord(first)) {
      const status = typeof first.status === 'string' ? first.status : 'unknown';
      nextStatus = status;
      const messageHex = typeof first.message === 'string' ? parseHexBytes(first.message) : null;
      const attestationHex =
        typeof first.attestation === 'string' ? parseHexBytes(first.attestation) : null;
      const decoded = isRecord(first.decodedMessage) ? first.decodedMessage : undefined;

      if (status === 'complete' && messageHex && attestationHex) {
        const eventNonce =
          typeof first.eventNonce === 'string'
            ? first.eventNonce
            : typeof decoded?.nonce === 'string'
              ? decoded.nonce
              : '';
        return {
          status: 'complete',
          message: messageHex,
          attestation: attestationHex,
          eventNonce,
          sourceDomain:
            parseOptionalDomain(first.sourceDomain) ??
            parseOptionalDomain(decoded?.sourceDomain) ??
            input.sourceDomain,
          destinationDomain:
            parseOptionalDomain(first.destinationDomain) ??
            parseOptionalDomain(decoded?.destinationDomain),
        };
      }
    }

    if (attempt < maxAttempts && intervalMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
    return pollAttempt(attempt + 1, nextStatus);
  }

  return pollAttempt(1, 'no_messages');
}
