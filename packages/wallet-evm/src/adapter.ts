import {
  assertNoRawPrivateKeys,
  type AssetBalance,
  computeIntentHash,
  type PasskeyPublicCredential,
  type PreparedTransaction,
  type RecoveryPlanRequest,
  type RecoveryPlanResult,
  type SubmittedTransactionResult,
  type SupportedWalletNetwork,
  type TransactionStatusResult,
  verifyIntentIntegrity,
  verifyPasskeyAssertionForIntent,
  type WalletAdapter,
} from '@stellar-whatsapp/wallet-core';
import { readArcErc20Balance } from './arc-live';
import {
  assertSafeEvmConfiguration,
  EVM_PINNED_CONTRACTS,
  type EvmSupportedNetwork,
  type EvmWalletEngine,
} from './constants';

export type EvmTransactionAuthorization = Parameters<
  WalletAdapter['submitTransaction']
>[0]['authorization'];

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
  readonly mode?: 'rpc' | 'deterministic';
  readonly rpcUrl?: string;
  readonly fetchImpl?: typeof fetch;
  readonly submitter?: EvmTransactionSubmitter;
  readonly now?: () => Date;
}

interface EvmTrackedToken {
  readonly asset: 'USDC' | 'EURC';
  readonly address: `0x${string}`;
  readonly decimals: 6;
  readonly displayCurrency: 'USD' | 'EUR';
}

const RPC_TIMEOUT_MS = 10_000;
const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const TX_HASH_RE = /^0x[0-9a-fA-F]{64}$/;
const HEX_QUANTITY_RE = /^0x[0-9a-fA-F]+$/;
const HEX_BYTES_RE = /^0x(?:[0-9a-fA-F]{2})+$/;

function isEvmNetwork(network: SupportedWalletNetwork): network is EvmSupportedNetwork {
  return (
    network === 'arc-testnet' ||
    network === 'arc-mainnet' ||
    network === 'avalanche-fuji' ||
    network === 'avalanche-mainnet'
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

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

function getTrackedTokensForNetwork(network: EvmSupportedNetwork): readonly EvmTrackedToken[] {
  const net = EVM_PINNED_CONTRACTS.networks[network];
  const tokens: EvmTrackedToken[] = [
    {
      asset: 'USDC',
      address: net.usdcAddress,
      decimals: 6,
      displayCurrency: 'USD',
    },
  ];
  if ('eurcAddress' in net) {
    tokens.push({
      asset: 'EURC',
      address: net.eurcAddress,
      decimals: 6,
      displayCurrency: 'EUR',
    });
  }
  return tokens;
}

function resolveTokenAddressForIntent(
  network: EvmSupportedNetwork,
  asset: PreparedTransaction['intent']['asset']
): `0x${string}` {
  const net = EVM_PINNED_CONTRACTS.networks[network];
  if (asset === 'USDC') {
    return net.usdcAddress;
  }
  if (asset === 'EURC' && 'eurcAddress' in net) {
    return net.eurcAddress;
  }
  throw new Error(`Unsupported EVM asset "${asset}" on network "${network}".`);
}

function minor6ToDisplayCents(rawAmount: bigint): number {
  const cents = rawAmount / 10_000n;
  if (cents > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(`ERC-20 balance "${rawAmount.toString()}" exceeds safe display cents range.`);
  }
  return Number(cents);
}

function parseHexSafeNonNegativeInt(raw: unknown): number | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!HEX_QUANTITY_RE.test(trimmed)) {
    return null;
  }
  const value = BigInt(trimmed);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    return null;
  }
  return Number(value);
}

async function callEvmJsonRpc(
  fetchImpl: typeof fetch,
  rpcUrl: string,
  method: string,
  params: readonly unknown[]
): Promise<unknown> {
  const response = await fetchImpl(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method,
      params,
    }),
    signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`EVM RPC "${method}" returned HTTP ${response.status}.`);
  }
  const payload: unknown = await response.json();
  if (!isRecord(payload)) {
    throw new Error(`EVM RPC "${method}" returned a non-object JSON payload.`);
  }
  if (payload['error'] !== undefined) {
    const errObj = isRecord(payload['error']) ? payload['error'] : undefined;
    const message =
      typeof errObj?.['message'] === 'string'
        ? errObj['message']
        : errObj?.['code'] !== undefined
          ? String(errObj['code'])
          : 'unknown';
    throw new Error(`EVM RPC "${method}" error: ${message}`);
  }
  if (!('result' in payload)) {
    throw new Error(`EVM RPC "${method}" response is missing result.`);
  }
  return payload['result'];
}

async function checkContractDeployedOnChain(input: {
  readonly fetchImpl: typeof fetch;
  readonly rpcUrl: string;
  readonly address: `0x${string}`;
}): Promise<boolean> {
  const result = await callEvmJsonRpc(input.fetchImpl, input.rpcUrl, 'eth_getCode', [
    input.address,
    'latest',
  ]);
  if (typeof result !== 'string') {
    throw new Error('EVM RPC "eth_getCode" returned a non-string bytecode result.');
  }
  const trimmed = result.trim();
  if (trimmed === '0x' || trimmed === '0x0') {
    return false;
  }
  if (!HEX_BYTES_RE.test(trimmed)) {
    throw new Error(`EVM RPC "eth_getCode" returned malformed bytecode "${result}".`);
  }
  return true;
}

function parseTransactionReceiptStatus(
  rawReceipt: unknown,
  network: EvmSupportedNetwork,
  txHash: string,
  nowFn: () => Date
): TransactionStatusResult {
  if (rawReceipt === null) {
    return {
      txHash,
      network,
      status: 'pending',
    };
  }
  if (!isRecord(rawReceipt)) {
    throw new Error('EVM RPC "eth_getTransactionReceipt" returned an invalid receipt payload.');
  }

  let ledgerOrBlock: number | undefined;
  if (rawReceipt['blockNumber'] !== undefined && rawReceipt['blockNumber'] !== null) {
    const parsedBlock = parseHexSafeNonNegativeInt(rawReceipt['blockNumber']);
    if (parsedBlock === null) {
      throw new Error(
        `EVM RPC "eth_getTransactionReceipt" returned malformed blockNumber "${String(rawReceipt['blockNumber'])}".`
      );
    }
    ledgerOrBlock = parsedBlock;
  }

  const rawStatus = rawReceipt['status'];
  if (rawStatus === null || rawStatus === undefined) {
    return {
      txHash,
      network,
      status: 'pending',
      ...(ledgerOrBlock !== undefined ? { ledgerOrBlock } : {}),
    };
  }
  if (typeof rawStatus !== 'string' || !HEX_QUANTITY_RE.test(rawStatus.trim())) {
    throw new Error(
      `EVM RPC "eth_getTransactionReceipt" returned malformed status "${String(rawStatus)}".`
    );
  }
  const statusValue = BigInt(rawStatus.trim());
  if (statusValue === 1n) {
    return {
      txHash,
      network,
      status: 'confirmed',
      ...(ledgerOrBlock !== undefined ? { ledgerOrBlock } : {}),
      confirmedAt: nowFn().toISOString(),
    };
  }
  if (statusValue === 0n) {
    return {
      txHash,
      network,
      status: 'failed',
      ...(ledgerOrBlock !== undefined ? { ledgerOrBlock } : {}),
      failureReason: 'EVM_TRANSACTION_REVERTED',
    };
  }
  throw new Error(`EVM RPC "eth_getTransactionReceipt" returned unexpected status "${rawStatus}".`);
}

async function deriveDeterministicEvmAddress(seed: string): Promise<`0x${string}`> {
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`pasillo:evm-sca:${seed}`))
  );
  const hex = Array.from(digest.slice(0, 20))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `0x${hex}`;
}

export function createEvmWalletAdapter(config: EvmWalletAdapterConfig = {}): WalletAdapter {
  const engine: EvmWalletEngine = config.engine ?? 'circle-msca';
  const mode = config.mode ?? 'deterministic';
  const nowFn = config.now ?? (() => new Date());
  const fetchImpl: typeof fetch =
    config.fetchImpl ?? (((u, init) => globalThis.fetch(u, init)) as typeof fetch);

  assertSafeEvmConfiguration({ engine });

  const passkeysByAccount = new Map<string, PasskeyPublicCredential>();

  return {
    family: 'evm',
    supportedNetworks: ['arc-testnet', 'arc-mainnet', 'avalanche-fuji', 'avalanche-mainnet'],

    async createAccount(input) {
      assertNoRawPrivateKeys(input);
      if (!isEvmNetwork(input.network)) {
        throw new Error(`Unsupported EVM network "${input.network}".`);
      }
      const address = await deriveDeterministicEvmAddress(
        `${engine}:${input.network}:${input.customerId}:${input.passkey.credentialId}`
      );
      passkeysByAccount.set(address.toLowerCase(), input.passkey);

      const deployed =
        mode === 'rpc'
          ? await checkContractDeployedOnChain({
              fetchImpl,
              rpcUrl: resolveRpcUrl(input.network, config),
              address,
            })
          : false;

      return {
        accountId: `ewa_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
        customerId: input.customerId,
        lane: 'customer_self_custody',
        family: 'evm',
        network: input.network,
        address,
        contractVersion:
          engine === 'circle-msca'
            ? 'circle-erc6900-msca@v0.7'
            : 'safe-v1.4.1+4337-v0.3.0+passkey-v0.2.1',
        codeHashOrWasmHash:
          engine === 'circle-msca'
            ? EVM_PINNED_CONTRACTS.circleMsca.proxyRuntimeCodeHash
            : EVM_PINNED_CONTRACTS.safe.safeL2V141,
        primaryPasskeyId: input.passkey.credentialId,
        recoveryGuardianIds: input.recoveryGuardianIds ?? [],
        deployed,
        createdAt: nowFn().toISOString(),
      };
    },

    async getBalances(input) {
      if (!isEvmNetwork(input.account.network)) {
        throw new Error(`Unsupported EVM network "${input.account.network}".`);
      }
      const ownerAddress = assertValidEvmAddress(input.account.address, 'account.address');
      const rpcUrl = resolveRpcUrl(input.account.network, config);
      const tokens = getTrackedTokensForNetwork(input.account.network);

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

    async prepareTransaction(input) {
      assertNoRawPrivateKeys(input.intent);
      if (!isEvmNetwork(input.intent.network)) {
        throw new Error(`Unsupported EVM network "${input.intent.network}".`);
      }
      if (input.intent.actionKind === 'raw_contract_call') {
        throw new Error('Arbitrary EVM contract calls are forbidden.');
      }
      if (input.intent.assetDecimals !== 6) {
        throw new Error('EVM USDC/EURC intents require 6 decimal places.');
      }

      const net = EVM_PINNED_CONTRACTS.networks[input.intent.network];
      const tokenAddress = resolveTokenAddressForIntent(input.intent.network, input.intent.asset);
      const intentHash = await computeIntentHash(input.intent);
      const userOpPayload = {
        engine,
        chainId: net.chainId,
        entryPoint: EVM_PINNED_CONTRACTS.entryPointV07,
        sender: input.account.address,
        tokenAddress,
        recipient: input.intent.recipientAddress,
        amountMinor6: input.intent.amountMinor,
        p256Precompile: EVM_PINNED_CONTRACTS.rip7212Precompile,
        intentHash,
        nonce: input.intent.nonce,
        expiresAt: input.intent.expiresAt,
      };

      return {
        intent: input.intent,
        intentHash,
        unsignedPayload: JSON.stringify(userOpPayload),
        payloadEncoding:
          input.intent.actionKind === 'cross_chain_cctp_rebalance'
            ? 'cctp-v2-burn-json'
            : 'erc4337-userop-json',
        sponsorMode: 'arc-usdc-paymaster',
      };
    },

    async simulateTransaction(input) {
      const intact = await verifyIntentIntegrity(input.prepared.intent, input.prepared.intentHash);
      if (!intact) {
        return {
          ok: false,
          intentHash: input.prepared.intentHash,
          estimatedFeeStroopsOrWei: '0',
          sponsorAbsorbsGas: true,
          expectedBalanceDeltaMinor: '0',
          warnings: [],
          error: 'INTENT_HASH_MISMATCH',
          simulatedAt: nowFn().toISOString(),
        };
      }
      if (!isEvmNetwork(input.prepared.intent.network)) {
        return {
          ok: false,
          intentHash: input.prepared.intentHash,
          estimatedFeeStroopsOrWei: '0',
          sponsorAbsorbsGas: true,
          expectedBalanceDeltaMinor: '0',
          warnings: [],
          error: `UNSUPPORTED_EVM_NETWORK: ${input.prepared.intent.network}`,
          simulatedAt: nowFn().toISOString(),
        };
      }

      if (mode === 'rpc') {
        const net = EVM_PINNED_CONTRACTS.networks[input.prepared.intent.network];
        const rpcUrl = resolveRpcUrl(input.prepared.intent.network, config);
        try {
          const chainIdRaw = await callEvmJsonRpc(fetchImpl, rpcUrl, 'eth_chainId', []);
          const chainId = parseHexSafeNonNegativeInt(chainIdRaw);
          if (chainId !== net.chainId) {
            return {
              ok: false,
              intentHash: input.prepared.intentHash,
              estimatedFeeStroopsOrWei: '0',
              sponsorAbsorbsGas: true,
              expectedBalanceDeltaMinor: '0',
              warnings: [],
              error: `CHAIN_ID_MISMATCH: expected ${net.chainId}, got ${String(chainIdRaw)}`,
              simulatedAt: nowFn().toISOString(),
            };
          }
        } catch (err) {
          return {
            ok: false,
            intentHash: input.prepared.intentHash,
            estimatedFeeStroopsOrWei: '0',
            sponsorAbsorbsGas: true,
            expectedBalanceDeltaMinor: '0',
            warnings: [],
            error: err instanceof Error ? err.message : 'EVM RPC unavailable',
            simulatedAt: nowFn().toISOString(),
          };
        }
      }

      return {
        ok: true,
        intentHash: input.prepared.intentHash,
        estimatedFeeStroopsOrWei: '0',
        sponsorAbsorbsGas: true,
        expectedBalanceDeltaMinor: `-${input.prepared.intent.amountMinor}`,
        warnings: [],
        simulatedAt: nowFn().toISOString(),
      };
    },

    async submitTransaction(input) {
      if (!input.simulation.ok) {
        throw new Error('Cannot submit EVM UserOp that failed simulation.');
      }
      if (!isEvmNetwork(input.prepared.intent.network)) {
        throw new Error(`Unsupported EVM network "${input.prepared.intent.network}".`);
      }
      const intact = await verifyIntentIntegrity(input.prepared.intent, input.prepared.intentHash);
      if (!intact) {
        throw new Error(
          'INTENT_HASH_MISMATCH: Prepared EVM transaction intent hash does not match intent.'
        );
      }
      if (!config.submitter) {
        throw new Error(
          'EVM_SUBMITTER_NOT_CONFIGURED: Configure an Arc/EVM UserOp bundler or sponsor submitter to broadcast transactions.'
        );
      }

      const network = input.prepared.intent.network;
      if (input.authorization.method === 'passkey_webauthn') {
        const accountKey = input.prepared.intent.walletAddress.toLowerCase();
        const registered = passkeysByAccount.get(accountKey);
        if (!registered) {
          throw new Error('Passkey credential not registered for EVM smart account.');
        }
        const verified = await verifyPasskeyAssertionForIntent({
          proof: input.authorization.proof,
          expectedIntentHash: input.prepared.intentHash,
          publicKeySpkiBase64Url: registered.publicKeySpkiBase64Url,
          previousCounter: registered.counter,
        });
        if (!verified.ok) {
          throw new Error(`WebAuthn verification failed: ${verified.reason}`);
        }
        passkeysByAccount.set(accountKey, {
          ...registered,
          counter: verified.signCount ?? registered.counter,
        });
      }

      const rpcUrl = resolveRpcUrl(network, config);
      const submitted = await config.submitter({
        prepared: input.prepared,
        authorization: input.authorization,
        network,
        rpcUrl,
      });
      const txHash = submitted.txHash.trim();
      if (!txHash) {
        throw new Error('EVM submitter returned an empty txHash.');
      }

      const status: SubmittedTransactionResult['status'] =
        submitted.status === 'pending' ? 'submitted' : submitted.status;
      const net = EVM_PINNED_CONTRACTS.networks[network];

      return {
        intentId: input.prepared.intent.intentId,
        intentHash: input.prepared.intentHash,
        network,
        txHash,
        ...(submitted.ledgerOrBlock !== undefined
          ? { ledgerOrBlock: submitted.ledgerOrBlock }
          : {}),
        status,
        explorerUrl: `${net.explorerTxBaseUrl}${txHash}`,
        submittedAt: nowFn().toISOString(),
      };
    },

    async initiateRecovery(input: RecoveryPlanRequest): Promise<RecoveryPlanResult> {
      assertNoRawPrivateKeys(input);
      if (!isEvmNetwork(input.network)) {
        throw new Error(`Unsupported EVM network "${input.network}".`);
      }
      if (input.guardianApprovals.length < 1) {
        throw new Error('EVM recovery requires at least one guardian approval.');
      }
      const timelockSeconds = Math.max(86_400, input.timelockSeconds);
      const executableAfter = new Date(nowFn().getTime() + timelockSeconds * 1000).toISOString();
      const recoveryId = `rec_evm_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
      return {
        recoveryId,
        status: 'timelocked',
        executableAfter,
        unsignedRecoveryPayload: JSON.stringify({
          recoveryId,
          engine,
          network: input.network,
          accountAddress: input.accountAddress,
          newPasskeyCredentialId: input.newPasskey.credentialId,
          executableAfter,
          reason: input.reason,
        }),
      };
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
      const rawReceipt = await callEvmJsonRpc(fetchImpl, rpcUrl, 'eth_getTransactionReceipt', [
        txHash,
      ]);
      return parseTransactionReceiptStatus(rawReceipt, input.network, txHash, nowFn);
    },
  };
}
