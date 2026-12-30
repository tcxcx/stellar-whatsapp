import { nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { getStellarNetworkContracts } from './constants';
import {
  readContract,
  readTokenBalance,
  scAddress,
  scBytes,
  scI128,
  signContractCall,
  type SignedStellarCall,
  stellarAddress,
  type StellarNode,
} from './contract-call';

/** Amounts carry 6 decimals, like every other transfer here. Stellar's USDC has 7. */
export interface StellarAxelarSend {
  readonly tokenService: string;
  readonly tokenId: string;
  /** Axelar's own name for the destination network. */
  readonly destination: string;
  readonly recipient: string;
  readonly amount: bigint;
  /** Stroops of XLM that leave with the money and pay Axelar to deliver it. */
  readonly gas: bigint;
}

/** One transaction, which cost 172,962 stroops on the test network. */
export const STELLAR_AXELAR_MAX_COST = 500_000n;

const text = (value: string) => nativeToScVal(value, { type: 'string' });

/** Axelar's token service sends only to networks its operators trust. */
export async function trustsAxelarNetwork(
  at: StellarNode,
  tokenService: string,
  destination: string
): Promise<boolean> {
  const args = [text(destination)];
  return (await readContract(at, tokenService, { method: 'is_trusted_chain', args })) === true;
}

/**
 * Signs the send without sending it. The dollars stay locked in Axelar's token service, which has
 * its own version of them issued on the destination.
 * https://docs.axelar.dev/its/integrations/stellar/its-contracts
 */
export async function signAxelarSend(
  at: StellarNode,
  secret: string,
  send: StellarAxelarSend,
  maxCost?: bigint
): Promise<SignedStellarCall | 'balance_too_low' | 'cost_too_high'> {
  const { usdcSac, xlmSac } = getStellarNetworkContracts(at.network);
  const owner = stellarAddress(secret);
  const amount = send.amount * 10n;
  if ((await readTokenBalance(at, usdcSac, owner)) < amount) return 'balance_too_low';
  const signed = await signContractCall(at, secret, send.tokenService, {
    method: 'interchain_transfer',
    args: [
      scAddress(owner),
      scBytes(send.tokenId),
      text(send.destination),
      scBytes(send.recipient),
      scI128(amount),
      // Data here would call a contract at the recipient.
      xdr.ScVal.scvVoid(),
      nativeToScVal(
        { address: xlmSac, amount: send.gas },
        { type: { address: ['symbol', 'address'], amount: ['symbol', 'i128'] } }
      ),
    ],
  });
  return maxCost !== undefined && signed.cost > maxCost ? 'cost_too_high' : signed;
}
