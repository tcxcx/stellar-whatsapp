import { Address, Keypair, StrKey, TransactionBuilder } from '@stellar/stellar-sdk';
import { payFromAccount, type StellarNodeEnv, stellarNodes } from './account-payment';
import {
  ALLOWED_SAC_ASSETS,
  getStellarNetworkContracts,
  STELLAR_PINNED_CONTRACTS,
  type StellarNetwork,
} from './constants';
import type { FeePayerDatabase } from './fee-payer-turns';
import { buildUsdcSacTransferHostFunction } from './soroban-xdr';
import type { StellarFetch, Wait } from './stellar-rpc';
import { bytesToHex, type StellarSubmissionReceipt, stellarTransactionHash } from './submission';

export interface StellarClaimEscrowEnv extends StellarNodeEnv {
  readonly STELLAR_CLAIM_ESCROW_SECRET?: string;
  readonly STELLAR_CLAIM_ESCROW_ADDRESS?: string;
  readonly DB?: FeePayerDatabase;
}

export interface StellarClaimPayoutInput {
  readonly claimId: string;
  readonly funding: {
    readonly status: 'confirmed';
    readonly network: StellarNetwork;
    readonly txHash: string;
    readonly escrowAddress: string;
    readonly senderAddress?: string;
    readonly asset: 'USDC' | 'EURC';
    readonly amountMinor: string;
  };
  readonly recipientAddress: string;
  readonly beforeBroadcast: (txHash: string) => Promise<void>;
}

function escrowSigner(env: StellarClaimEscrowEnv): Keypair | undefined {
  const seed = env.STELLAR_CLAIM_ESCROW_SECRET?.trim();
  if (!seed) return undefined;
  if (!StrKey.isValidEd25519SecretSeed(seed))
    throw new Error('Invalid Stellar claim escrow secret.');
  const signer = Keypair.fromSecret(seed);
  const expected = env.STELLAR_CLAIM_ESCROW_ADDRESS?.trim();
  if (
    (expected && expected !== signer.publicKey()) ||
    signer.publicKey() === STELLAR_PINNED_CONTRACTS.sharedDeployerAddress
  ) {
    throw new Error('Invalid Stellar claim escrow account.');
  }
  return signer;
}

export function resolveStellarClaimEscrowAddress(env: StellarClaimEscrowEnv): string | undefined {
  return escrowSigner(env)?.publicKey();
}

async function verifyFunding(
  fetchImpl: StellarFetch,
  horizon: string,
  funding: StellarClaimPayoutInput['funding']
): Promise<void> {
  const txHash = stellarTransactionHash(funding.txHash);
  const response = await fetchImpl(horizon + '/transactions/' + txHash, {
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error('Stellar claim funding unavailable.');
  const receipt = (await response.json()) as {
    hash?: string;
    successful?: boolean;
    envelope_xdr?: string;
    ledger?: number;
  };
  if (
    receipt.successful !== true ||
    !receipt.envelope_xdr ||
    stellarTransactionHash(receipt.hash) !== txHash ||
    !Number.isSafeInteger(receipt.ledger) ||
    (receipt.ledger ?? 0) <= 0
  ) {
    throw new Error('Unconfirmed Stellar claim funding.');
  }
  const tx = TransactionBuilder.fromXdr(
    receipt.envelope_xdr,
    getStellarNetworkContracts(funding.network).networkPassphrase
  );
  const payment = 'innerTransaction' in tx ? tx.innerTransaction : tx;
  const [operation] = payment.operations;
  if (
    bytesToHex(tx.hash()) !== txHash ||
    payment.operations.length !== 1 ||
    operation?.type !== 'invokeHostFunction' ||
    operation.func.type !== 'hostFunctionTypeInvokeContract'
  ) {
    throw new Error('Invalid Stellar claim funding envelope.');
  }
  const source = operation.func.invokeContract.args[0];
  if (source?.type !== 'scvAddress' || source.address.type !== 'scAddressTypeContract') {
    throw new Error('Stellar claim funding must come from a smart wallet.');
  }
  const fromAddress = Address.fromScAddress(source.address).toString();
  const expected = buildUsdcSacTransferHostFunction({
    tokenContract: ALLOWED_SAC_ASSETS[funding.network][funding.asset].contractId,
    fromAddress,
    toAddress: funding.escrowAddress,
    amountStroops: funding.amountMinor,
  });
  if (
    (funding.senderAddress !== undefined && funding.senderAddress !== fromAddress) ||
    expected.toXdr('base64') !== operation.func.toXdr('base64')
  ) {
    throw new Error('Stellar claim funding does not match the approved transfer.');
  }
}

export async function submitStellarClaimPayout(
  env: StellarClaimEscrowEnv,
  input: StellarClaimPayoutInput,
  options: { readonly fetchImpl?: StellarFetch; readonly wait?: Wait } = {}
): Promise<StellarSubmissionReceipt> {
  const signer = escrowSigner(env);
  if (!signer) throw new Error('STELLAR_CLAIM_ESCROW_NOT_CONFIGURED');
  const funding = { ...input.funding };
  const { recipientAddress, beforeBroadcast } = input;
  const { network, asset, escrowAddress, amountMinor } = funding;
  if (
    !input.claimId.trim() ||
    funding.status !== 'confirmed' ||
    (network !== 'stellar-testnet' && network !== 'stellar-mainnet') ||
    (asset !== 'USDC' && asset !== 'EURC') ||
    escrowAddress !== signer.publicKey() ||
    typeof amountMinor !== 'string' ||
    !/^[1-9]\d{0,18}$/.test(amountMinor) ||
    BigInt(amountMinor) > 0x7fff_ffff_ffff_ffffn
  ) {
    throw new Error('Invalid Stellar claim funding.');
  }
  const token = ALLOWED_SAC_ASSETS[network][asset];
  if (
    (!StrKey.isValidContract(recipientAddress) &&
      !StrKey.isValidEd25519PublicKey(recipientAddress)) ||
    recipientAddress === escrowAddress ||
    recipientAddress === token.issuer ||
    recipientAddress === token.contractId
  ) {
    throw new Error('Invalid Stellar claim recipient.');
  }

  const { horizon } = stellarNodes(env, network);
  const fetchImpl = options.fetchImpl ?? ((url, init) => globalThis.fetch(url, init));
  await verifyFunding(fetchImpl, horizon, funding);
  return payFromAccount(
    env,
    { signer, network, asset, amountMinor, recipientAddress, beforeBroadcast },
    options
  );
}
