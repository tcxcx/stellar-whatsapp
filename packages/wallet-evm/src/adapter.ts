import {
  assertNoRawPrivateKeys,
  type AssetBalance,
  type PasskeyPublicCredential,
  type PreparedTransaction,
  type SubmittedTransactionResult,
  verifyPasskeyAssertionForIntent,
  type WalletAdapter,
} from '@stellar-whatsapp/wallet-core';
import { keccak256 } from 'viem';
import {
  assertEvmChain,
  callEvmJsonRpc,
  HEX_QUANTITY_RE,
  isRecord,
  parseHexSafeNonNegativeInt,
  TransferRejected,
} from './rpc';
import { ERC20_TRANSFER_EVENT_TOPIC } from './deposits';
import { readArcErc20Balance } from './arc-live';
import {
  evmTransfer,
  InvalidTransfer,
  isEvmNetwork,
  passkeyVerifiedSubmissions,
  trackedTokens,
} from './transfer';
import type { ArcSubmitter } from './arc-submitter';
import {
  assertSafeEvmConfiguration,
  EVM_PINNED_CONTRACTS,
  type EvmSupportedNetwork,
  type EvmWalletEngine,
} from './constants';

export type EvmTransactionAuthorization = Extract<
  Parameters<WalletAdapter['submitTransaction']>[0]['authorization'],
  { method: 'passkey_webauthn' }
>;

export interface EvmTransactionSubmitInput {
  readonly prepared: PreparedTransaction;
  readonly authorization: EvmTransactionAuthorization;
  readonly network: EvmSupportedNetwork;
  readonly rpcUrl: string;
}

export interface EvmTransactionSubmitResult {
  readonly txHash: string;
  readonly ledgerOrBlock?: number;
  readonly status: 'pending' | 'confirmed' | 'failed';
}

export type EvmTransactionSubmitter = (
  input: EvmTransactionSubmitInput
) => Promise<EvmTransactionSubmitResult>;

export interface EvmWalletAdapterConfig {
  readonly engine?: EvmWalletEngine;
  readonly rpcUrl?: string;
  readonly fetchImpl?: typeof fetch;
  readonly submitter?: EvmTransactionSubmitter & Partial<Pick<ArcSubmitter, 'resolveAccount'>>;
  readonly resolveAccount?: (input: {
    readonly network: EvmSupportedNetwork;
    readonly customerId: string;
    readonly passkey: PasskeyPublicCredential;
  }) => Promise<`0x${string}`>;
  readonly now?: () => Date;
}

const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const TX_HASH_RE = /^0x(?!0{64}$)[0-9a-fA-F]{64}$/;
const HEX_BYTES_RE = /^0x(?:[0-9a-fA-F]{2})+$/;

function assertValidEvmAddress(address: string, field: string): `0x${string}` {
  const trimmed = address.trim();
  if (!EVM_ADDRESS_RE.test(trimmed)) {
    throw new Error(`Invalid ${field}: expected 0x followed by 40 hex characters.`);
  }
  return `0x${trimmed.slice(2)}`;
}

function resolveRpcUrl(network: EvmSupportedNetwork, config: EvmWalletAdapterConfig): string {
  const rpcUrl = (config.rpcUrl ?? EVM_PINNED_CONTRACTS.networks[network].rpcUrl).trim();
  if (!rpcUrl) {
    throw new Error(`Missing RPC URL for EVM network "${network}".`);
  }
  return rpcUrl;
}

function minor6ToDisplayCents(rawAmount: bigint): number {
  const cents = rawAmount / 10_000n;
  if (cents > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(`ERC-20 balance "${rawAmount.toString()}" exceeds safe display cents range.`);
  }
  return Number(cents);
}

function credentialKey(network: EvmSupportedNetwork, customerId: string, address: string) {
  return JSON.stringify([network, customerId, address.toLowerCase()]);
}

async function deployedCodeHash(input: {
  readonly fetchImpl: typeof fetch;
  readonly rpcUrl: string;
  readonly address: `0x${string}`;
  readonly network: EvmSupportedNetwork;
}): Promise<string | null> {
  await assertEvmChain(input.fetchImpl, input.rpcUrl, input.network);
  const result = await callEvmJsonRpc(input.fetchImpl, input.rpcUrl, 'eth_getCode', [
    input.address,
    'latest',
  ]);
  if (typeof result !== 'string') {
    throw new Error('EVM RPC "eth_getCode" returned a non-string bytecode result.');
  }
  if (result === '0x') return null;
  if (!HEX_BYTES_RE.test(result)) {
    throw new Error('EVM RPC "eth_getCode" returned malformed bytecode.');
  }
  return keccak256(`0x${result.slice(2)}`);
}

async function readTransactionReceipt(
  fetchImpl: typeof fetch,
  rpcUrl: string,
  network: EvmSupportedNetwork,
  txHash: string
) {
  await assertEvmChain(fetchImpl, rpcUrl, network);
  const receipt = await callEvmJsonRpc(fetchImpl, rpcUrl, 'eth_getTransactionReceipt', [txHash]);
  if (receipt === null) return null;
  if (!isRecord(receipt)) throw new Error('EVM RPC returned an invalid transaction receipt.');
  const ledgerOrBlock = parseHexSafeNonNegativeInt(receipt.blockNumber);
  if (
    !ledgerOrBlock ||
    typeof receipt.transactionHash !== 'string' ||
    receipt.transactionHash.toLowerCase() !== txHash.toLowerCase() ||
    typeof receipt.blockHash !== 'string' ||
    !TX_HASH_RE.test(receipt.blockHash)
  ) {
    throw new Error('EVM receipt identity does not match a mined transaction.');
  }
  if (receipt.status !== '0x1' && receipt.status !== '0x0') {
    throw new Error('EVM RPC returned an invalid transaction status.');
  }
  return {
    ledgerOrBlock,
    blockHash: receipt.blockHash,
    logs: receipt.logs,
    success: receipt.status === '0x1',
    txHash: txHash.toLowerCase(),
  };
}

function matchedTransfer(
  receipt: NonNullable<Awaited<ReturnType<typeof readTransactionReceipt>>>,
  transfer: Awaited<ReturnType<typeof evmTransfer>>
) {
  if (!Array.isArray(receipt.logs)) return null;
  const {
    call,
    transaction: { intent },
  } = transfer;
  const sender = '0x' + call.from.slice(2).toLowerCase().padStart(64, '0');
  const recipient = '0x' + intent.recipientAddress.slice(2).toLowerCase().padStart(64, '0');
  const amount = '0x' + BigInt(intent.amountMinor).toString(16).padStart(64, '0');
  let match: number | null = null;
  for (const log of receipt.logs) {
    if (
      !isRecord(log) ||
      typeof log.address !== 'string' ||
      log.address.toLowerCase() !== call.to.toLowerCase() ||
      !Array.isArray(log.topics) ||
      log.topics.length !== 3
    )
      continue;
    const topics = log.topics.map((topic) =>
      typeof topic === 'string' ? topic.toLowerCase() : null
    );
    if (
      topics[0] !== ERC20_TRANSFER_EVENT_TOPIC ||
      topics[1] !== sender ||
      topics[2] !== recipient ||
      typeof log.data !== 'string' ||
      log.data.toLowerCase() !== amount
    )
      continue;
    if (
      match !== null ||
      (log.removed !== undefined && log.removed !== false) ||
      typeof log.transactionHash !== 'string' ||
      log.transactionHash.toLowerCase() !== receipt.txHash ||
      typeof log.blockHash !== 'string' ||
      log.blockHash.toLowerCase() !== receipt.blockHash.toLowerCase() ||
      parseHexSafeNonNegativeInt(log.blockNumber) !== receipt.ledgerOrBlock
    )
      return null;
    match = parseHexSafeNonNegativeInt(log.logIndex);
    if (match === null) return null;
  }
  return match;
}

export function createEvmWalletAdapter(config: EvmWalletAdapterConfig = {}): WalletAdapter {
  const engine: EvmWalletEngine = config.engine ?? 'circle-msca';
  const nowFn = config.now ?? (() => new Date());
  const fetchImpl: typeof fetch =
    config.fetchImpl ?? (((u, init) => globalThis.fetch(u, init)) as typeof fetch);

  assertSafeEvmConfiguration({ engine });

  const passkeysByAccount = new Map<string, PasskeyPublicCredential>();

  const simulateTransaction: WalletAdapter['simulateTransaction'] = async ({ prepared }) => {
    const { intentHash } = prepared;
    const result = {
      intentHash,
      warnings: [],
      simulatedAt: nowFn().toISOString(),
      sponsorAbsorbsGas: false,
    };
    const failure = (error: string) => ({
      ...result,
      ok: false,
      estimatedFeeStroopsOrWei: '0',
      expectedBalanceDeltaMinor: '0',
      error,
    });

    try {
      const { network, call, transaction } = await evmTransfer(prepared, engine, nowFn());
      const rpcUrl = resolveRpcUrl(network, config);
      await assertEvmChain(fetchImpl, rpcUrl, network);
      const success = await callEvmJsonRpc(fetchImpl, rpcUrl, 'eth_call', [call, 'latest']);
      if (typeof success !== 'string' || !/^0x0{63}[01]$/.test(success))
        return failure('EVM_SIMULATION_UNAVAILABLE');
      if (success.endsWith('0')) return failure('EVM_SIMULATION_REJECTED');
      const [gas, price] = await Promise.all([
        callEvmJsonRpc(fetchImpl, rpcUrl, 'eth_estimateGas', [call]),
        callEvmJsonRpc(fetchImpl, rpcUrl, 'eth_gasPrice', []),
      ]);
      if (
        typeof gas !== 'string' ||
        typeof price !== 'string' ||
        !HEX_QUANTITY_RE.test(gas) ||
        !HEX_QUANTITY_RE.test(price) ||
        BigInt(gas) === 0n ||
        BigInt(price) === 0n
      )
        return failure('EVM_SIMULATION_UNAVAILABLE');

      return {
        ...result,
        ok: true,
        coverage: 'first_step',
        estimatedFeeStroopsOrWei: (BigInt(gas) * BigInt(price)).toString(),
        expectedBalanceDeltaMinor: '-' + transaction.intent.amountMinor,
      };
    } catch (error) {
      if (error instanceof InvalidTransfer) return failure(error.message);
      return failure(
        error instanceof TransferRejected ? 'EVM_SIMULATION_REJECTED' : 'EVM_SIMULATION_UNAVAILABLE'
      );
    }
  };

  return {
    family: 'evm',
    supportedNetworks: ['arc-testnet', 'arc-mainnet', 'avalanche-fuji', 'avalanche-mainnet'],

    async createAccount(input) {
      assertNoRawPrivateKeys(input);
      if (!isEvmNetwork(input.network)) {
        throw new Error(`Unsupported EVM network "${input.network}".`);
      }
      const address = config.resolveAccount
        ? await config.resolveAccount({ ...input, network: input.network })
        : config.submitter?.resolveAccount &&
            (input.network === 'arc-mainnet' || input.network === 'arc-testnet')
          ? await config.submitter.resolveAccount({ ...input, network: input.network })
          : '';
      if (address !== '' && (!EVM_ADDRESS_RE.test(address) || /^0x0+$/.test(address))) {
        throw new Error('EVM account resolver returned an invalid address.');
      }
      const runtimeHash = address
        ? await deployedCodeHash({
            fetchImpl,
            rpcUrl: resolveRpcUrl(input.network, config),
            network: input.network,
            address,
          })
        : null;
      if (address) {
        const key = credentialKey(input.network, input.customerId, address);
        const existing = passkeysByAccount.get(key);
        if (
          !existing ||
          existing.credentialId !== input.passkey.credentialId ||
          existing.counter < input.passkey.counter
        ) {
          passkeysByAccount.set(key, input.passkey);
        }
      }

      return {
        accountId: `ewa_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
        customerId: input.customerId,
        lane: 'customer_self_custody',
        family: 'evm',
        network: input.network,
        address,
        addressVerified: Boolean(address),
        contractVersion:
          engine === 'circle-msca'
            ? 'circle-erc6900-msca@v0.7'
            : 'safe-v1.4.1+4337-v0.3.0+passkey-v0.2.1',
        codeHashOrWasmHash:
          runtimeHash ??
          (address && engine === 'circle-msca'
            ? EVM_PINNED_CONTRACTS.circleMsca.proxyRuntimeCodeHash
            : ''),
        primaryPasskeyId: input.passkey.credentialId,
        recoveryGuardianIds: [],
        deployed: runtimeHash !== null,
        createdAt: nowFn().toISOString(),
      };
    },

    async getBalances(input) {
      if (!isEvmNetwork(input.account.network)) {
        throw new Error(`Unsupported EVM network "${input.account.network}".`);
      }
      if (!input.account.address) return [];
      const ownerAddress = assertValidEvmAddress(input.account.address, 'account.address');
      const rpcUrl = resolveRpcUrl(input.account.network, config);
      await assertEvmChain(fetchImpl, rpcUrl, input.account.network);
      const tokens = trackedTokens(input.account.network);

      const rawAmounts = await Promise.all(
        tokens.map((token) =>
          readArcErc20Balance({
            rpcUrl,
            tokenAddress: token.address,
            ownerAddress,
            fetchImpl,
          })
        )
      );

      const balances: AssetBalance[] = [];
      for (let i = 0; i < tokens.length; i += 1) {
        const token = tokens[i];
        const rawAmount = rawAmounts[i];
        if (!token || rawAmount === undefined || rawAmount <= 0n) {
          continue;
        }
        balances.push({
          asset: token.asset,
          decimals: token.decimals,
          rawAmount: rawAmount.toString(),
          displayCurrency: token.displayCurrency,
          displayAmountCents: minor6ToDisplayCents(rawAmount),
        });
      }
      return balances;
    },

    async prepareTransaction({ account, intent }) {
      if (
        !account.address ||
        account.family !== 'evm' ||
        account.network !== intent.network ||
        account.customerId !== intent.customerId ||
        account.lane !== intent.lane ||
        account.address.toLowerCase() !== intent.walletAddress.toLowerCase()
      ) {
        throw new Error('EVM_ACCOUNT_NOT_LINKED: A matching wallet is required.');
      }
      return (await evmTransfer(intent, engine, nowFn())).transaction;
    },

    simulateTransaction,

    async submitTransaction(input) {
      if (!input.simulation.ok) {
        throw new Error('Cannot submit EVM UserOp that failed simulation.');
      }
      const transfer = await evmTransfer(input.prepared, engine, nowFn());
      const { network, transaction: prepared } = transfer;
      if (
        input.simulation.intentHash !== prepared.intentHash ||
        input.simulation.coverage !== 'first_step' ||
        input.simulation.expectedBalanceDeltaMinor !== '-' + prepared.intent.amountMinor
      ) {
        throw new Error('EVM_SIMULATION_MISMATCH');
      }
      if (!config.submitter) {
        throw new Error(
          'EVM_SUBMITTER_NOT_CONFIGURED: Configure an Arc/EVM UserOp bundler or sponsor submitter to broadcast transactions.'
        );
      }

      if (input.authorization.method !== 'passkey_webauthn')
        throw new Error('EVM_PASSKEY_REQUIRED');
      const proof = { ...input.authorization.proof };
      const accountKey = credentialKey(
        network,
        prepared.intent.customerId,
        prepared.intent.walletAddress
      );
      const registered = passkeysByAccount.get(accountKey);
      if (!registered) {
        throw new Error('Passkey credential not registered for EVM smart account.');
      }
      if (proof.credentialId !== registered.credentialId) {
        throw new Error(
          'SECURITY_BLOCK: Passkey credentialId mismatch for registered EVM smart account.'
        );
      }
      if (proof.expectedRpId !== registered.rpId) throw new Error('EVM_RP_ID_MISMATCH');
      const verified = await verifyPasskeyAssertionForIntent({
        proof,
        expectedIntentHash: prepared.intentHash,
        expectedCredentialId: registered.credentialId,
        publicKeySpkiBase64Url: registered.publicKeySpkiBase64Url,
        previousCounter: registered.counter,
      });
      if (!verified.ok) {
        throw new Error(`WebAuthn verification failed: ${verified.reason}`);
      }

      const rpcUrl = resolveRpcUrl(network, config);
      const finalCheck = await simulateTransaction({ prepared });
      if (!finalCheck.ok) throw new Error(finalCheck.error);
      if (Date.parse(prepared.intent.expiresAt) <= nowFn().getTime())
        throw new Error('EVM_INTENT_EXPIRED');
      if (passkeysByAccount.get(accountKey) !== registered)
        throw new Error('EVM_CREDENTIAL_CHANGED');
      if (verified.signCount && verified.signCount > registered.counter)
        passkeysByAccount.set(accountKey, { ...registered, counter: verified.signCount });
      const request: EvmTransactionSubmitInput = {
        prepared,
        authorization: { method: 'passkey_webauthn', proof },
        network,
        rpcUrl,
      };
      let submitted: EvmTransactionSubmitResult;
      passkeyVerifiedSubmissions.add(request);
      try {
        submitted = await config.submitter(request);
        if (
          !TX_HASH_RE.test(submitted.txHash) ||
          !['pending', 'confirmed', 'failed'].includes(submitted.status)
        )
          throw new Error('Invalid EVM submitter response.');
      } catch (cause) {
        throw new Error('EVM_SUBMISSION_UNAVAILABLE', { cause });
      } finally {
        passkeyVerifiedSubmissions.delete(request);
      }
      const { txHash } = submitted;

      const result: SubmittedTransactionResult = {
        intentId: prepared.intent.intentId,
        intentHash: prepared.intentHash,
        network,
        txHash,
        status: 'submitted',
        explorerUrl: EVM_PINNED_CONTRACTS.networks[network].explorerTxBaseUrl + txHash,
        submittedAt: nowFn().toISOString(),
      };
      if (submitted.status === 'pending') return result;
      const receipt = await readTransactionReceipt(fetchImpl, rpcUrl, network, txHash).catch(
        () => null
      );
      if (!receipt) return result;
      const { ledgerOrBlock, blockHash } = receipt;
      if (!receipt.success) return { ...result, status: 'failed', ledgerOrBlock, blockHash };
      const logIndex = matchedTransfer(receipt, transfer);
      if (logIndex === null) return result;
      return { ...result, status: 'confirmed', ledgerOrBlock, blockHash, logIndex };
    },

    async getTransactionStatus(input) {
      if (!isEvmNetwork(input.network)) {
        throw new Error(`Unsupported EVM network "${input.network}".`);
      }
      const txHash = input.txHash.trim();
      if (!TX_HASH_RE.test(txHash)) {
        throw new Error(
          `Invalid EVM transaction hash "${input.txHash}": expected 0x followed by 64 hex characters.`
        );
      }
      const rpcUrl = resolveRpcUrl(input.network, config);
      const receipt = await readTransactionReceipt(fetchImpl, rpcUrl, input.network, txHash);
      const result = { txHash, network: input.network };
      if (!receipt) return { ...result, status: 'pending' };
      const { ledgerOrBlock } = receipt;
      if (receipt.success) return { ...result, status: 'confirmed', ledgerOrBlock };
      return {
        ...result,
        status: 'failed',
        ledgerOrBlock,
        failureReason: 'EVM_TRANSACTION_REVERTED',
      };
    },
  };
}
