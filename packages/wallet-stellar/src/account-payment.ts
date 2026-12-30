import {
  Account,
  BASE_FEE,
  type Keypair,
  Operation,
  rpc,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import {
  ALLOWED_SAC_ASSETS,
  getStellarNetworkContracts,
  STELLAR_ENVELOPE_SECONDS,
  type StellarNetwork,
} from './constants';
import { type FeePayerDatabase, sendInTurn } from './fee-payer-turns';
import { assertSafeStellarHttpsUrl } from './sep-anchor';
import { buildUsdcSacTransferHostFunction } from './soroban-xdr';
import { callSorobanJsonRpc, type StellarFetch, type Wait } from './stellar-rpc';
import { assembleSorobanSubmission, bytesToHex, type StellarSubmissionReceipt } from './submission';

export interface StellarNodeEnv {
  readonly STELLAR_HORIZON_URL?: string;
  readonly STELLAR_SOROBAN_RPC_URL?: string;
}

export function stellarNodes(env: StellarNodeEnv, network: StellarNetwork) {
  const { horizonUrl, sorobanRpcUrl } = getStellarNetworkContracts(network);
  return {
    horizon: assertSafeStellarHttpsUrl(
      env.STELLAR_HORIZON_URL?.trim() || horizonUrl,
      'Horizon'
    ).replace(/\/$/, ''),
    rpcUrl: assertSafeStellarHttpsUrl(
      env.STELLAR_SOROBAN_RPC_URL?.trim() || sorobanRpcUrl,
      'Soroban RPC'
    ),
  };
}

export interface AccountPayment {
  readonly signer: Keypair;
  readonly network: StellarNetwork;
  readonly asset: 'USDC' | 'EURC';
  readonly amountMinor: string;
  readonly recipientAddress: string;
  /** Keep the hash here. Nothing is sent when it rejects. */
  readonly beforeBroadcast: (txHash: string) => Promise<void>;
}

/** Pays from an account whose key this server holds. Rejects only when nothing was sent. */
export async function payFromAccount(
  env: StellarNodeEnv & { readonly DB?: FeePayerDatabase },
  payment: AccountPayment,
  options: { readonly fetchImpl?: StellarFetch; readonly wait?: Wait } = {}
): Promise<StellarSubmissionReceipt> {
  const { signer, network, asset, amountMinor, recipientAddress, beforeBroadcast } = payment;
  const address = signer.publicKey();
  const { horizon, rpcUrl } = stellarNodes(env, network);
  const fetchImpl = options.fetchImpl ?? ((url, init) => globalThis.fetch(url, init));
  const readAccount = async () => {
    const response = await fetchImpl(horizon + '/accounts/' + address, {
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error('Stellar paying account unavailable.');
    const account = (await response.json()) as { account_id?: string; sequence?: string };
    if (
      account.account_id !== address ||
      typeof account.sequence !== 'string' ||
      !/^\d{1,19}$/.test(account.sequence)
    ) {
      throw new Error('Invalid Stellar paying account.');
    }
    return new Account(address, account.sequence);
  };
  const func = buildUsdcSacTransferHostFunction({
    tokenContract: ALLOWED_SAC_ASSETS[network][asset].contractId,
    fromAddress: address,
    toAddress: recipientAddress,
    amountStroops: amountMinor,
  });
  if (func.type !== 'hostFunctionTypeInvokeContract') throw new Error('Invalid transfer.');
  const auth = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        func.invokeContract
      ),
      subInvocations: [],
    }),
  });
  const { networkPassphrase } = getStellarNetworkContracts(network);
  const build = async () =>
    new TransactionBuilder(await readAccount(), { networkPassphrase, fee: BASE_FEE })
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
