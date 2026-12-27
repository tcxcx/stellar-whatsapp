import {
  type PasskeyPublicCredential,
  verifyIntentIntegrity,
  type WalletAccountRecord,
} from '@stellar-whatsapp/wallet-core';
import type { EvmTransactionSubmitter } from './adapter';
import type { ArcFetch, ArcNetwork } from './arc-live';
import { EVM_PINNED_CONTRACTS } from './constants';
import { passkeyVerifiedSubmissions } from './transfer';

export interface ArcSubmitterConfig {
  readonly url: string;
  readonly token: string;
  readonly fetchImpl?: ArcFetch;
  readonly now?: () => Date;
}

export interface ArcAccountRequest {
  readonly network: ArcNetwork;
  readonly customerId: string;
  readonly passkey: PasskeyPublicCredential;
}

interface ArcSwapRequest {
  readonly authorizationRef: string;
  readonly idempotencyKey: string;
  readonly network: ArcNetwork;
  readonly walletAddress: string;
  readonly quoteId: string;
  readonly fromAssetAddress: string;
  readonly toAssetAddress: string;
  readonly fromAmount: string;
  readonly minReceiveAmount: string;
  readonly expiresAt: string;
  readonly transactionRequest: {
    readonly chainId?: number;
    readonly to: string;
    readonly from?: string;
    readonly data: string;
    readonly value?: string;
  };
}

export interface ArcSubmitter extends EvmTransactionSubmitter {
  resolveAccount(input: ArcAccountRequest): Promise<`0x${string}`>;
  submitSwap(
    input: ArcSwapRequest
  ): Promise<{ readonly txHash: string; readonly status: 'pending' }>;
}

function isArcAddress(value: unknown): value is `0x${string}` {
  return typeof value === 'string' && /^0x(?!0{40}$)[A-Fa-f0-9]{40}$/.test(value);
}

export function isVerifiedArcAccount(account: WalletAccountRecord): boolean {
  return (
    account.family === 'evm' &&
    account.lane === 'customer_self_custody' &&
    (account.network === 'arc-mainnet' || account.network === 'arc-testnet') &&
    'addressVerified' in account &&
    account.addressVerified === true &&
    isArcAddress(account.address)
  );
}

function readBroadcastHash(response: Record<string, unknown>): string {
  const { txHash, status } = response;
  if (
    typeof txHash !== 'string' ||
    !/^0x(?!0{64}$)[A-Fa-f0-9]{64}$/.test(txHash) ||
    (status !== 'pending' && status !== 'submitted' && status !== 'confirmed')
  ) {
    throw new Error('Arc relay did not return an accepted transaction.');
  }
  return txHash;
}

export function createArcSubmitter(config: ArcSubmitterConfig): ArcSubmitter {
  const url = new URL(config.url);
  const token = config.token.trim();
  if (url.protocol !== 'https:' || url.username || url.password || !token) {
    throw new Error('EVM_SUBMITTER_NOT_CONFIGURED: Arc relay requires HTTPS and a bearer token.');
  }
  const fetchImpl = config.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const now = config.now ?? (() => new Date());

  async function request(
    action: 'resolve_account' | 'submit_transaction' | 'submit_swap',
    network: ArcNetwork,
    input: object,
    idempotencyKey?: string
  ): Promise<Record<string, unknown>> {
    const response = await fetchImpl(url, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
      headers: {
        authorization: 'Bearer ' + token,
        'content-type': 'application/json',
        ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
      },
      body: JSON.stringify({
        ...input,
        action,
        network,
        chainId: EVM_PINNED_CONTRACTS.networks[network].chainId,
      }),
    });
    if (!response.ok) throw new Error('Arc relay returned HTTP ' + response.status + '.');
    const result: unknown = await response.json();
    if (
      !result ||
      typeof result !== 'object' ||
      !('network' in result) ||
      result.network !== network
    ) {
      throw new Error('Arc relay response network mismatch.');
    }
    return result;
  }

  const submit: EvmTransactionSubmitter = async (input) => {
    if (!passkeyVerifiedSubmissions.delete(input)) throw new Error('EVM_PASSKEY_REQUIRED');
    const { prepared, network, authorization } = input;
    const { intent, intentHash } = prepared;
    if (
      (network !== 'arc-mainnet' && network !== 'arc-testnet') ||
      intent.network !== network ||
      intent.family !== 'evm' ||
      intent.actionKind === 'raw_contract_call' ||
      !(Date.parse(intent.expiresAt) > now().getTime()) ||
      !isArcAddress(intent.walletAddress) ||
      !isArcAddress(intent.recipientAddress) ||
      !(await verifyIntentIntegrity(intent, intentHash))
    ) {
      throw new Error('Arc intent mismatch.');
    }
    const response = await request(
      'submit_transaction',
      network,
      { intent, intentHash, authorization },
      intentHash
    );
    if (response.intentHash !== intentHash) throw new Error('Arc relay intent mismatch.');
    return {
      txHash: readBroadcastHash(response),
      status: response.status === 'confirmed' ? 'confirmed' : 'pending',
    };
  };

  return Object.assign(submit, {
    async resolveAccount({ network, customerId, passkey }: ArcAccountRequest) {
      const response = await request('resolve_account', network, { customerId, passkey });
      const { address } = response;
      if (
        response.customerId !== customerId ||
        response.credentialId !== passkey.credentialId ||
        !isArcAddress(address)
      ) {
        throw new Error('Arc relay account mismatch.');
      }
      return address;
    },
    async submitSwap(input: ArcSwapRequest) {
      const tx = input.transactionRequest;
      if (
        !input.authorizationRef.trim() ||
        !input.quoteId.trim() ||
        !input.idempotencyKey.trim() ||
        !(Date.parse(input.expiresAt) > now().getTime()) ||
        !isArcAddress(input.fromAssetAddress) ||
        !isArcAddress(input.toAssetAddress) ||
        input.fromAssetAddress.toLowerCase() === input.toAssetAddress.toLowerCase() ||
        [input.fromAmount, input.minReceiveAmount].some(
          (amount) => !/^\d+(?:\.\d{1,18})?$/.test(amount) || !/[1-9]/.test(amount)
        ) ||
        !isArcAddress(input.walletAddress) ||
        !isArcAddress(tx.to) ||
        tx.from?.toLowerCase() !== input.walletAddress.toLowerCase() ||
        tx.chainId !== EVM_PINNED_CONTRACTS.networks[input.network].chainId ||
        !/^0x(?:[a-f0-9]{2}){4,}$/i.test(tx.data) ||
        (tx.value !== undefined && !/^(?:0x)?0+$/i.test(tx.value))
      ) {
        throw new Error('Arc swap authorization mismatch.');
      }
      const response = await request('submit_swap', input.network, input, input.idempotencyKey);
      if (
        response.authorizationRef !== input.authorizationRef ||
        response.quoteId !== input.quoteId ||
        response.idempotencyKey !== input.idempotencyKey
      ) {
        throw new Error('Arc relay swap mismatch.');
      }
      return { txHash: readBroadcastHash(response), status: 'pending' as const };
    },
  });
}
