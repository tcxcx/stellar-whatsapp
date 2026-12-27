import { ProviderNotConfiguredError } from '@stellar-whatsapp/intelligence';
import {
  contractStrkeyToBytes32,
  decodeCctpForwarderHookData,
} from '@stellar-whatsapp/wallet-core';
import { EVM_PINNED_CONTRACTS, readIrisCctpV2Attestation } from '@stellar-whatsapp/wallet-evm';
import { getStellarNetworkContracts } from '@stellar-whatsapp/wallet-stellar';
import type { StableFxFetch } from './client';
import type {
  BridgeAttestationInput,
  BridgeAttestationResult,
  CrossChainBridgeAdapter,
} from './conversion-orchestrator';
import { decimalToMinorUnits, minorUnitsToDecimal } from './providers';

export interface LiveCctpReceiveMessageInput {
  readonly message: `0x${string}`;
  readonly attestation: `0x${string}`;
  readonly destinationChain: 'arc' | 'stellar';
  readonly destinationAddress: string;
  readonly amountUsdc: string;
}

export interface LiveCctpReceiveMessageResult {
  readonly txHash: string;
  readonly status: 'submitted' | 'confirmed' | 'failed';
}

export interface LiveCctpBridgeAdapterConfig {
  readonly irisApiBaseUrl: string;
  readonly fetchImpl?: StableFxFetch;
  readonly submitArcReceiveMessage?: (
    input: LiveCctpReceiveMessageInput
  ) => Promise<LiveCctpReceiveMessageResult>;
  readonly submitStellarMintAndForward?: (
    input: LiveCctpReceiveMessageInput
  ) => Promise<LiveCctpReceiveMessageResult>;
}

function bytes32(address: string): string {
  if (address.startsWith('C')) return contractStrkeyToBytes32(address).slice(2).toLowerCase();
  if (!/^0x[a-fA-F0-9]{40}$/.test(address))
    throw new Error('Expected a Stellar contract or EVM address.');
  return address.slice(2).toLowerCase().padStart(64, '0');
}

async function readAttestation(
  config: LiveCctpBridgeAdapterConfig,
  input: BridgeAttestationInput
): Promise<BridgeAttestationResult | null> {
  const fromStellar = input.direction === 'stellar_to_arc_fx';
  const stellar = getStellarNetworkContracts(
    input.chainId === 5042 ? 'stellar-mainnet' : 'stellar-testnet'
  );
  const arc = EVM_PINNED_CONTRACTS.networks[input.chainId === 5042 ? 'arc-mainnet' : 'arc-testnet'];
  const arcMessenger = (
    arc.testnet ? EVM_PINNED_CONTRACTS.cctpV2.evmTestnet : EVM_PINNED_CONTRACTS.cctpV2.evmMainnet
  ).tokenMessengerV2;
  const sourceDomain = fromStellar ? stellar.cctpDomain : arc.cctpDomain;
  const destinationDomain = fromStellar ? arc.cctpDomain : stellar.cctpDomain;
  const result = await readIrisCctpV2Attestation({
    irisApiBaseUrl: config.irisApiBaseUrl,
    sourceDomain,
    transactionHash: input.sourceTxHash,
    fetchImpl: config.fetchImpl,
  });
  if (!result) return null;

  const raw = result.message.slice(2).toLowerCase();
  const field = (offset: number, size = 32) => raw.slice(offset * 2, (offset + size) * 2);
  const uint = (offset: number, size = 32) => BigInt('0x' + field(offset, size));
  const amount = decimalToMinorUnits(input.amountUsdc, 6);
  const attestation = Uint8Array.from(result.attestation.slice(2).match(/../g) ?? [], (byte) =>
    Number.parseInt(byte, 16)
  );
  if (
    !amount ||
    raw.length < 376 * 2 ||
    attestation.length === 0 ||
    attestation.length % 65 !== 0 ||
    !/^(?:0x[0-9a-f]{1,64}|[0-9]{1,78})$/i.test(result.eventNonce) ||
    BigInt(result.eventNonce) !== uint(12) ||
    (result.destinationDomain !== undefined && result.destinationDomain !== destinationDomain) ||
    uint(0, 4) !== 1n ||
    uint(148, 4) !== 1n ||
    uint(4, 4) !== BigInt(sourceDomain) ||
    uint(8, 4) !== BigInt(destinationDomain) ||
    uint(144, 4) < 1000n ||
    uint(144, 4) < uint(140, 4) ||
    field(44) !== bytes32(fromStellar ? stellar.tokenMessengerMinter : arcMessenger) ||
    field(76) !== bytes32(fromStellar ? arcMessenger : stellar.tokenMessengerMinter) ||
    field(108) !== (fromStellar ? '0'.repeat(64) : bytes32(stellar.cctpForwarder)) ||
    field(152) !== bytes32(fromStellar ? stellar.usdcSac : arc.usdcAddress) ||
    field(184) !== bytes32(fromStellar ? input.destinationAddress : stellar.cctpForwarder) ||
    uint(216) !== amount ||
    field(248) !== bytes32(input.sourceAddress) ||
    uint(312) > uint(280) ||
    uint(312) >= amount ||
    (!fromStellar &&
      decodeCctpForwarderHookData(`0x${raw.slice(376 * 2)}`).recipientStrkey !==
        input.destinationAddress)
  ) {
    throw new Error('Circle Iris attestation does not match the authorized CCTP burn.');
  }

  const digest = await crypto.subtle.digest('SHA-256', attestation);
  return {
    attestationHash:
      '0x' + Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, '0')).join(''),
    cctpNonce: '0x' + field(12),
    messageHex: result.message,
    attestationHex: result.attestation,
    mintAmountUsdc: minorUnitsToDecimal((amount - uint(312)).toString(), 6),
  };
}

export function createLiveCctpBridgeAdapter(
  config: LiveCctpBridgeAdapterConfig
): CrossChainBridgeAdapter {
  if (!config.irisApiBaseUrl.trim()) throw new Error('Circle Iris URL is required.');
  return {
    async submitBurn(input) {
      if (!input.existingTxHash?.trim()) {
        throw new Error(
          'LIVE_BURN_REQUIRES_PASSKEY_TX_HASH: A passkey-signed source transaction is required.'
        );
      }
      return { txHash: input.existingTxHash.trim(), status: 'submitted' };
    },
    fetchAttestation: (input) => readAttestation(config, input),
    canMint(direction) {
      return Boolean(
        direction === 'stellar_to_arc_fx'
          ? config.submitArcReceiveMessage
          : config.submitStellarMintAndForward
      );
    },
    async mintDestination(input) {
      const destinationChain = input.direction === 'stellar_to_arc_fx' ? 'arc' : 'stellar';
      const submit =
        destinationChain === 'arc'
          ? config.submitArcReceiveMessage
          : config.submitStellarMintAndForward;
      if (!submit)
        throw new ProviderNotConfiguredError(
          'CCTP_MINT',
          destinationChain === 'arc'
            ? ['ARC_SPONSOR_PRIVATE_KEY']
            : ['OZ_CHANNELS_API_KEY or STELLAR_SPONSOR_SECRET'],
          'Destination mint submission is unavailable.'
        );
      if (!input.messageHex || !input.attestationHex)
        throw new Error('LIVE_MINT_MISSING_ATTESTATION_PAYLOAD');
      return submit({
        message: input.messageHex,
        attestation: input.attestationHex,
        destinationChain,
        destinationAddress: input.destinationAddress,
        amountUsdc: input.amountUsdc,
      });
    },
    async unwindToSource() {
      throw new Error(
        'LIVE_UNWIND_REQUIRES_MANUAL_BRIDGE: A separately approved reverse transfer is required.'
      );
    },
  };
}
