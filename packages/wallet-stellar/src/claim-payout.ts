import {
  Account,
  Address,
  BASE_FEE,
  Keypair,
  Operation,
  rpc,
  StrKey,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import {
  ALLOWED_SAC_ASSETS,
  getStellarNetworkContracts,
  STELLAR_ENVELOPE_SECONDS,
  STELLAR_PINNED_CONTRACTS,
  type StellarNetwork,
} from './constants';
import { type FeePayerDatabase, sendInTurn } from './fee-payer-turns';
import { assertSafeStellarHttpsUrl } from './sep-anchor';
import { buildUsdcSacTransferHostFunction } from './soroban-xdr';
import { callSorobanJsonRpc, type StellarFetch, type Wait } from './stellar-rpc';
import {
  assembleSorobanSubmission,
  bytesToHex,
  type StellarSubmissionReceipt,
  stellarTransactionHash,
} from './submission';

export interface StellarClaimEscrowEnv {
  readonly STELLAR_CLAIM_ESCROW_SECRET?: string;
  readonly STELLAR_CLAIM_ESCROW_ADDRESS?: string;
  readonly STELLAR_HORIZON_URL?: string;
  readonly STELLAR_SOROBAN_RPC_URL?: string;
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

  const net = getStellarNetworkContracts(network);
  const horizon = assertSafeStellarHttpsUrl(
    env.STELLAR_HORIZON_URL?.trim() || net.horizonUrl,
    'Horizon'
  ).replace(/\/$/, '');
  const rpcUrl = assertSafeStellarHttpsUrl(
    env.STELLAR_SOROBAN_RPC_URL?.trim() || net.sorobanRpcUrl,
    'Soroban RPC'
  );
  const fetchImpl = options.fetchImpl ?? ((url, init) => globalThis.fetch(url, init));
  await verifyFunding(fetchImpl, horizon, funding);
  const escrowAccount = async () => {
    const response = await fetchImpl(horizon + '/accounts/' + escrowAddress, {
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error('Stellar claim escrow account unavailable.');
    const account = (await response.json()) as { account_id?: string; sequence?: string };
    if (
      account.account_id !== escrowAddress ||
      typeof account.sequence !== 'string' ||
      !/^\d{1,19}$/.test(account.sequence)
    ) {
      throw new Error('Invalid Stellar claim escrow account.');
    }
    return new Account(escrowAddress, account.sequence);
  };
  const func = buildUsdcSacTransferHostFunction({
    tokenContract: token.contractId,
    fromAddress: escrowAddress,
    toAddress: recipientAddress,
    amountStroops: amountMinor,
  });
  if (func.type !== 'hostFunctionTypeInvokeContract') throw new Error('Invalid claim transfer.');
  const auth = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        func.invokeContract
      ),
      subInvocations: [],
    }),
  });
  const build = async () =>
    new TransactionBuilder(await escrowAccount(), {
      networkPassphrase: net.networkPassphrase,
      fee: BASE_FEE,
    })
      .addOperation(Operation.invokeHostFunction({ func, auth: [auth] }))
      .setTimeout(STELLAR_ENVELOPE_SECONDS)
      .build();

  // The wallet page gives this request 30 seconds. 18 of them may pass while others are paid.
  return sendInTurn({ db: env.DB, wait: options.wait, tries: 10 }, build, async (tx) => {
    const raw = await callSorobanJsonRpc<rpc.Api.RawSimulateTransactionResponse>(
      fetchImpl,
      rpcUrl,
      'simulateTransaction',
      { transaction: tx.toXdr() }
    );
    const signed = assembleSorobanSubmission(tx, rpc.parseRawSimulation(raw));
    signed.sign(signer);
    const txHash = bytesToHex(signed.hash());
    const body = new URLSearchParams({ tx: signed.toXdr() });
    await beforeBroadcast(txHash);

    // A dropped Horizon response can follow inclusion. Keep this exact hash for reconciliation.
    try {
      const response = await fetchImpl(horizon + '/transactions', {
        method: 'POST',
        redirect: 'manual',
        body,
        signal: AbortSignal.timeout(30_000),
      });
      const result = (await response.json()) as {
        hash?: string;
        successful?: boolean;
        ledger?: number;
        extras?: { result_codes?: { transaction?: string } };
      };
      if (response.status === 400 && result.extras?.result_codes?.transaction === 'tx_failed') {
        return { status: 'failed', txHash };
      }
      if (
        response.ok &&
        result.hash?.toLowerCase() === txHash &&
        typeof result.successful === 'boolean' &&
        Number.isSafeInteger(result.ledger) &&
        (result.ledger ?? 0) > 0
      ) {
        return {
          status: result.successful ? 'confirmed' : 'failed',
          txHash,
          ledger: result.ledger,
        };
      }
    } catch {}
    return { status: 'submitted', txHash };
  });
}
