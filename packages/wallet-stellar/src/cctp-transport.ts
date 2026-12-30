import { nativeToScVal, StrKey } from '@stellar/stellar-sdk';
import { getStellarNetworkContracts } from './constants';
import {
  nodeUrl,
  readContract,
  readTokenBalance,
  scAddress,
  scBytes,
  scI128,
  sendStellarTransaction,
  signContractCall,
  type SignedStellarCall,
  stellarAddress,
  type StellarNode,
} from './contract-call';
import { callSorobanJsonRpc } from './stellar-rpc';
import { bytesToHex } from './submission';

/** Amounts carry 6 decimals, as Circle's messages do. Stellar's USDC has 7. */
export interface StellarCctpBurn {
  readonly amount: bigint;
  readonly destinationDomain: number;
  readonly mintRecipient: string;
  readonly destinationCaller: string;
  readonly maxFee: bigint;
  readonly finality: 1000 | 2000;
  readonly hookData: string;
}

/** A burn and its allowance cost about 21,500 stroops together on the test network. */
export const STELLAR_BURN_MAX_COST = 500_000n;

const ALLOWANCE_LEDGERS = 720;
const u32 = (value: number) => nativeToScVal(value, { type: 'u32' });

/** The 32 bytes Circle's messages use for a G or C address. */
export function stellarAddressBytes32(address: string): `0x${string}` {
  const bytes = address.startsWith('C')
    ? StrKey.decodeContract(address)
    : StrKey.decodeEd25519PublicKey(address);
  return `0x${bytesToHex(bytes)}`;
}

/**
 * Signs the burn without sending it. Raising the allowance moves no money, so ask again after it.
 * https://developers.circle.com/cctp/references/stellar-contracts.md
 */
export async function signStellarBurn(
  at: StellarNode,
  secret: string,
  burn: StellarCctpBurn,
  maxCost?: bigint
): Promise<SignedStellarCall | 'allowance_raised' | 'balance_too_low' | 'cost_too_high'> {
  const owner = scAddress(stellarAddress(secret));
  const { usdcSac, tokenMessengerMinter } = getStellarNetworkContracts(at.network);
  const minter = scAddress(tokenMessengerMinter);
  const amount = burn.amount * 10n;
  const [balance, allowance] = await Promise.all([
    readTokenBalance(at, usdcSac, stellarAddress(secret)),
    readContract(at, usdcSac, { method: 'allowance', args: [owner, minter] }),
  ]);
  if (balance < amount) return 'balance_too_low';
  const tooHigh = ({ cost }: SignedStellarCall) => maxCost !== undefined && cost > maxCost;
  if (BigInt(allowance as bigint) < amount) {
    const { sequence } = await callSorobanJsonRpc<{ readonly sequence: number }>(
      globalThis.fetch,
      nodeUrl(at),
      'getLatestLedger'
    );
    const args = [owner, minter, scI128(amount), u32(sequence + ALLOWANCE_LEDGERS)];
    const raised = await signContractCall(at, secret, usdcSac, { method: 'approve', args });
    if (tooHigh(raised)) return 'cost_too_high';
    await sendStellarTransaction(at, raised.raw);
    return 'allowance_raised';
  }
  const signed = await signContractCall(at, secret, tokenMessengerMinter, {
    method: 'deposit_for_burn_with_hook',
    args: [
      owner,
      scI128(amount),
      u32(burn.destinationDomain),
      scBytes(burn.mintRecipient),
      scAddress(usdcSac),
      scBytes(burn.destinationCaller),
      scI128(burn.maxFee * 10n),
      u32(burn.finality),
      scBytes(burn.hookData),
    ],
  });
  return tooHigh(signed) ? 'cost_too_high' : signed;
}

/** Circle lets each message be used once, so a used nonce means the money was minted. */
export async function isStellarMessageUsed(at: StellarNode, nonce: string): Promise<boolean> {
  const { messageTransmitter } = getStellarNetworkContracts(at.network);
  const used = await readContract(at, messageTransmitter, {
    method: 'is_nonce_used',
    args: [scBytes(nonce)],
  });
  if (typeof used !== 'boolean') throw new Error('STELLAR_READ_FAILED');
  return used;
}
