import {
  erc20Abi,
  hexToString,
  parseAbi,
  parseEventLogs,
  TransactionReceiptNotFoundError,
} from 'viem';
import { connectEvm } from './cctp-transport';

type Hex = `0x${string}`;

/** https://github.com/axelarnetwork/interchain-token-service/blob/main/contracts/interfaces/IInterchainTokenService.sol */
const TOKEN_SERVICE = parseAbi([
  'event InterchainTransferReceived(bytes32 indexed commandId, bytes32 indexed tokenId, string sourceChain, bytes sourceAddress, address indexed destinationAddress, uint256 amount, bytes32 dataHash)',
]);

/**
 * Whether a transaction in a final block brought exactly this money. The last final block is read
 * first, so a receipt found inside it cannot be dropped.
 */
export async function hasAxelarArrived(
  rpcUrl: string,
  arrival: {
    readonly txHash: Hex;
    readonly tokenService: string;
    readonly tokenId: string;
    readonly sender: string;
    readonly recipient: string;
    /** In the token's own units. */
    readonly amount: bigint;
  }
): Promise<boolean> {
  const client = connectEvm({ rpcUrl });
  const final = await client.getBlock({ blockTag: 'finalized' });
  const receipt = await client
    .getTransactionReceipt({ hash: arrival.txHash })
    .catch((error: unknown) => {
      if (error instanceof TransactionReceiptNotFoundError) return null;
      throw error;
    });
  if (receipt?.status !== 'success' || receipt.blockNumber > final.number) return false;
  const same = (one: string, other: string) => one.toLowerCase() === other.toLowerCase();
  return parseEventLogs({ abi: TOKEN_SERVICE, logs: receipt.logs }).some(
    ({ address, args }) =>
      same(address, arrival.tokenService) &&
      same(args.tokenId, arrival.tokenId) &&
      same(args.destinationAddress, arrival.recipient) &&
      hexToString(args.sourceAddress) === arrival.sender &&
      args.amount === arrival.amount
  );
}

export function readEvmTokenBalance(rpcUrl: string, token: string, owner: string): Promise<bigint> {
  return connectEvm({ rpcUrl }).readContract({
    address: token as Hex,
    abi: erc20Abi,
    functionName: 'balanceOf',
    args: [owner as Hex],
  });
}
