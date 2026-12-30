import {
  buildCctpForwarderHookData,
  contractStrkeyToBytes32,
  decodeCctpForwarderHookData,
  isValidStellarStrkey,
  scaleStablecoinDecimals,
} from '@stellar-whatsapp/wallet-core';
import { EVM_PINNED_CONTRACTS, type EvmSupportedNetwork } from './constants';

const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const HEX_BYTES_RE = /^0x(?:[0-9a-fA-F]{2})+$/;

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

export interface ReadIrisCctpV2AttestationInput {
  readonly irisApiBaseUrl: string;
  readonly sourceDomain: number;
  readonly transactionHash: string;
  readonly fetchImpl?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

export interface IrisCctpV2AttestationResult {
  readonly status: 'complete';
  readonly message: `0x${string}`;
  readonly attestation: `0x${string}`;
  readonly eventNonce: string;
  readonly sourceDomain: number;
  readonly destinationDomain: number | undefined;
  /** Set once Circle has seen the mint on the destination network. */
  readonly mintTxHash?: string;
  /** Circle was asked to mint and gave up. It does not try again. */
  readonly deliveryFailed?: true;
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

export function decodeStellarContractStrkeyToBytes32(contractStrkey: string): `0x${string}` {
  return contractStrkeyToBytes32(contractStrkey);
}

export function encodeStellarCctpForwarderHookData(recipientStrkey: string): `0x${string}` {
  return buildCctpForwarderHookData(recipientStrkey);
}

export function decodeStellarCctpForwarderHookData(
  hookDataHex: string
): DecodedStellarCctpForwarderHookData {
  return decodeCctpForwarderHookData(hookDataHex);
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
    if (!strkey || !isValidStellarStrkey(strkey)) {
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

export async function readIrisCctpV2Attestation(
  input: ReadIrisCctpV2AttestationInput
): Promise<IrisCctpV2AttestationResult | null> {
  if (!Number.isInteger(input.sourceDomain) || input.sourceDomain < 0) {
    throw new Error('Invalid CCTP sourceDomain.');
  }
  const txHash = input.transactionHash.trim();
  if (!/^(?:0x)?(?!0{64}$)[a-f0-9]{64}$/i.test(txHash)) {
    throw new Error('A transaction hash is required to read a Circle Iris v2 attestation.');
  }
  const fetchImpl = input.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const baseUrl = input.irisApiBaseUrl.trim().replace(/\/+$/, '');
  const url =
    baseUrl +
    '/v2/messages/' +
    input.sourceDomain +
    '?transactionHash=' +
    encodeURIComponent(txHash);
  const response = await fetchImpl(url, {
    method: 'GET',
    redirect: 'manual',
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error('Circle Iris v2 attestation request failed with HTTP ' + response.status + '.');
  }

  const payload: unknown = await response.json();
  if (!isRecord(payload) || !Array.isArray(payload.messages)) {
    throw new Error('Invalid Circle Iris messages response.');
  }
  if (payload.messages.length === 0) return null;
  const first: unknown = payload.messages[0];
  if (payload.messages.length !== 1 || !isRecord(first)) {
    throw new Error('Expected exactly one Circle Iris message for this burn.');
  }
  if (first.status === 'pending_confirmations' || first.status === 'pending') return null;
  const message = typeof first.message === 'string' ? parseHexBytes(first.message) : null;
  const attestation =
    typeof first.attestation === 'string' ? parseHexBytes(first.attestation) : null;
  const decoded = isRecord(first.decodedMessage) ? first.decodedMessage : undefined;
  const eventNonce = first.eventNonce ?? decoded?.nonce;
  const sourceDomain = parseOptionalDomain(first.sourceDomain ?? decoded?.sourceDomain);
  if (
    first.status !== 'complete' ||
    !message ||
    !attestation ||
    typeof eventNonce !== 'string' ||
    !eventNonce.trim() ||
    sourceDomain !== input.sourceDomain
  ) {
    throw new Error('Invalid Circle Iris attestation for the requested source domain.');
  }
  return {
    status: 'complete',
    message,
    attestation,
    eventNonce: eventNonce.trim(),
    sourceDomain,
    destinationDomain: parseOptionalDomain(first.destinationDomain ?? decoded?.destinationDomain),
    ...(typeof first.destinationMintTxHash === 'string' &&
    /^(?:0x)?(?!0{64}$)[0-9a-f]{64}$/i.test(first.destinationMintTxHash)
      ? { mintTxHash: first.destinationMintTxHash }
      : {}),
    ...(first.forwardState === 'FAILED' ? { deliveryFailed: true as const } : {}),
  };
}
