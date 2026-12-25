import {
  assertNoRawPrivateKeys,
  type AssetBalance,
  computeIntentHash,
  type PasskeyPublicCredential,
  type RecoveryPlanRequest,
  type RecoveryPlanResult,
  type SupportedWalletNetwork,
  type TransactionStatusResult,
  verifyIntentIntegrity,
  verifyPasskeyAssertionForIntent,
  type WalletAdapter,
} from '@stellar-whatsapp/wallet-core';
import {
  assertSafeEvmConfiguration,
  EVM_PINNED_CONTRACTS,
  type EvmSupportedNetwork,
  type EvmWalletEngine,
} from './constants';

export interface EvmWalletAdapterConfig {
  readonly engine?: EvmWalletEngine;
  readonly mode?: 'rpc' | 'deterministic';
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => Date;
}

function isEvmNetwork(network: SupportedWalletNetwork): network is EvmSupportedNetwork {
  return (
    network === 'arc-testnet' ||
    network === 'arc-mainnet' ||
    network === 'avalanche-fuji' ||
    network === 'avalanche-mainnet'
  );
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
  const balancesByAccount = new Map<string, AssetBalance[]>();
  const txStatuses = new Map<string, TransactionStatusResult>();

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
      passkeysByAccount.set(address, input.passkey);
      balancesByAccount.set(address, [
        {
          asset: 'USDC',
          decimals: 6,
          rawAmount: '250000000',
          displayCurrency: 'USD',
          displayAmountCents: 25_000,
        },
      ]);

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
        deployed: mode === 'deterministic',
        createdAt: nowFn().toISOString(),
      };
    },

    async getBalances(input) {
      return balancesByAccount.get(input.account.address) ?? [];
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
      const intentHash = await computeIntentHash(input.intent);
      const userOpPayload = {
        engine,
        chainId: net.chainId,
        entryPoint: EVM_PINNED_CONTRACTS.entryPointV07,
        sender: input.account.address,
        tokenAddress:
          input.intent.asset === 'EURC' && 'eurcAddress' in net ? net.eurcAddress : net.usdcAddress,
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
      const warnings: string[] = [];
      if (mode === 'rpc' && isEvmNetwork(input.prepared.intent.network)) {
        const net = EVM_PINNED_CONTRACTS.networks[input.prepared.intent.network];
        try {
          const res = await fetchImpl(net.rpcUrl, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
            signal: AbortSignal.timeout(8_000),
          });
          if (!res.ok) warnings.push(`EVM RPC returned HTTP ${res.status}`);
        } catch (err) {
          warnings.push(err instanceof Error ? err.message : 'EVM RPC unavailable');
        }
      }
      return {
        ok: true,
        intentHash: input.prepared.intentHash,
        estimatedFeeStroopsOrWei: '210000000000000',
        sponsorAbsorbsGas: true,
        expectedBalanceDeltaMinor: `-${input.prepared.intent.amountMinor}`,
        warnings,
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
      if (input.authorization.method === 'passkey_webauthn') {
        const registered = passkeysByAccount.get(input.prepared.intent.walletAddress);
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
        passkeysByAccount.set(input.prepared.intent.walletAddress, {
          ...registered,
          counter: verified.signCount ?? registered.counter,
        });
      }

      const net = EVM_PINNED_CONTRACTS.networks[input.prepared.intent.network];
      const txHash = `0x${input.prepared.intentHash}`;
      const nowIso = nowFn().toISOString();
      txStatuses.set(txHash, {
        txHash,
        network: input.prepared.intent.network,
        status: 'confirmed',
        ledgerOrBlock: 4_821_104,
        confirmedAt: nowIso,
      });

      return {
        intentId: input.prepared.intent.intentId,
        intentHash: input.prepared.intentHash,
        network: input.prepared.intent.network,
        txHash,
        ledgerOrBlock: 4_821_104,
        status: 'confirmed',
        explorerUrl: `${net.explorerTxBaseUrl}${txHash}`,
        submittedAt: nowIso,
      };
    },

    async initiateRecovery(input: RecoveryPlanRequest): Promise<RecoveryPlanResult> {
      assertNoRawPrivateKeys(input);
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
      return (
        txStatuses.get(input.txHash) ?? {
          txHash: input.txHash,
          network: input.network,
          status: 'pending',
        }
      );
    },
  };
}
