import type { CrossChainBridgeAdapter } from '../fx/stablefx';
import { decimalToMinorUnits } from '../fx/stablefx/providers';

export function createTestBridgeAdapter(): CrossChainBridgeAdapter {
  let seq = 0;
  return {
    async submitBurn(input) {
      seq += 1;
      const forward = input.direction === 'stellar_to_arc_fx';
      const txHash =
        input.existingTxHash ??
        (forward ? String(seq).padStart(64, 'd') : '0x' + String(seq).padStart(64, 'a'));
      return {
        status: 'confirmed',
        txHash,
        proof: {
          network: forward
            ? input.chainId === 5042
              ? 'stellar-mainnet'
              : 'stellar-testnet'
            : input.chainId === 5042
              ? 'arc-mainnet'
              : 'arc-testnet',
          txHash,
          blockOrLedger: 100,
          logIndex: 1,
          asset: 'USDC',
          senderAddress: input.sourceAddress,
          recipientAddress: null,
          amountMinor: decimalToMinorUnits(input.amountUsdc, forward ? 7 : 6)!.toString(),
        },
      };
    },
    async fetchAttestation() {
      seq += 1;
      return { attestationHash: '0x' + String(seq).padStart(64, 'b'), cctpNonce: String(seq) };
    },
    async mintDestination(input) {
      seq += 1;
      const forward = input.direction === 'stellar_to_arc_fx';
      const txHash = forward ? '0x' + String(seq).padStart(64, 'c') : String(seq).padStart(64, 'd');
      return {
        status: 'confirmed',
        txHash,
        proof: {
          network: forward
            ? input.chainId === 5042
              ? 'arc-mainnet'
              : 'arc-testnet'
            : input.chainId === 5042
              ? 'stellar-mainnet'
              : 'stellar-testnet',
          txHash,
          blockOrLedger: 101,
          logIndex: 2,
          asset: 'USDC',
          senderAddress: forward ? null : input.cctpForwarderAddress,
          recipientAddress: input.destinationAddress,
          amountMinor: decimalToMinorUnits(input.amountUsdc, forward ? 6 : 7)!.toString(),
        },
      };
    },
    async unwindToSource(input) {
      seq += 1;
      const hash = String(seq).padStart(64, 'd');
      return {
        status: 'confirmed',
        txHash: input.direction === 'stellar_to_arc_fx' ? hash : '0x' + hash,
      };
    },
  };
}
