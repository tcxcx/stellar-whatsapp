import { scaleStablecoinDecimals } from '@stellar-whatsapp/wallet-core';
import { EVM_PINNED_CONTRACTS, type EvmSupportedNetwork } from './constants';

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
  readonly hookData?: string;
  readonly finalityThreshold: 1000 | 2000;
  readonly irisApiBaseUrl: string;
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
    if (!strkey || !/^[GMC][A-Z2-7]{55,}$/.test(strkey)) {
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
      hookData: JSON.stringify({ forwarder: stellarCctp.cctpForwarder, recipient: strkey }),
      finalityThreshold: input.fastTransfer === false ? 2000 : 1000,
      irisApiBaseUrl,
    };
  }

  const evmRecipient = input.evmRecipientAddress?.trim();
  if (!evmRecipient || !/^0x[0-9a-fA-F]{40}$/.test(evmRecipient)) {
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
