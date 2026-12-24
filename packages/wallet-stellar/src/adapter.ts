import {
  assertNoRawPrivateKeys,
  type AssetBalance,
  computeIntentHash,
  type PasskeyPublicCredential,
  type RecoveryPlanRequest,
  type RecoveryPlanResult,
  type SubmittedTransactionResult,
  type SupportedWalletNetwork,
  type TransactionStatusResult,
  verifyIntentIntegrity,
  verifyPasskeyAssertionForIntent,
  type WalletAdapter,
} from '@stellar-whatsapp/wallet-core';
import {
  assertApprovedAccountWasmHash,
  MAX_REL_RESOURCE_FEE_STROOPS,
  STELLAR_PINNED_CONTRACTS,
  STELLAR_USDC_DECIMALS,
} from './constants';

export interface StellarRelayerProxy {
  submitSorobanAuth(input: {
    readonly network: 'stellar-testnet' | 'stellar-mainnet';
    readonly contractAddress: string;
    readonly intentHash: string;
    readonly unsignedPayload: string;
    readonly authMethod: 'passkey_webauthn' | 'scoped_session_key';
  }): Promise<{ readonly txHash: string; readonly ledger?: number }>;
}

export interface StellarWalletAdapterConfig {
  readonly mode?: 'rpc' | 'deterministic';
  readonly testnetRpcUrl?: string;
  readonly testnetHorizonUrl?: string;
  readonly mainnetRpcUrl?: string;
  readonly mainnetHorizonUrl?: string;
  readonly relayerProxy?: StellarRelayerProxy;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => Date;
}

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

async function deriveDeterministicContractId(seed: string): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`pasillo:soroban-c:${seed}`))
  );
  let out = 'C';
  for (let i = 0; i < 55; i += 1) {
    const byte = digest[i % digest.length] ?? 0;
    out += BASE32_ALPHABET[(byte + i * 7) % 32];
  }
  return out;
}

function getNetworkConfig(network: SupportedWalletNetwork) {
  if (network === 'stellar-testnet') return STELLAR_PINNED_CONTRACTS.testnet;
  if (network === 'stellar-mainnet') return STELLAR_PINNED_CONTRACTS.mainnet;
  throw new Error(`Unsupported Stellar network "${network}".`);
}

export function createStellarWalletAdapter(
  config: StellarWalletAdapterConfig = {}
): WalletAdapter & {
  getRegisteredPasskey(accountAddress: string): PasskeyPublicCredential | undefined;
} {
  const mode = config.mode ?? 'deterministic';
  const fetchImpl = config.fetchImpl ?? globalThis.fetch;
  const nowFn = config.now ?? (() => new Date());
  const passkeysByAccount = new Map<string, PasskeyPublicCredential>();
  const mockBalancesByAccount = new Map<string, AssetBalance[]>();
  const submittedStatuses = new Map<string, TransactionStatusResult>();

  return {
    family: 'stellar',
    supportedNetworks: ['stellar-testnet', 'stellar-mainnet'],

    getRegisteredPasskey(accountAddress: string) {
      return passkeysByAccount.get(accountAddress);
    },

    async createAccount(input) {
      assertNoRawPrivateKeys(input);
      if (input.network !== 'stellar-testnet' && input.network !== 'stellar-mainnet') {
        throw new Error(`Invalid Stellar network "${input.network}".`);
      }
      assertApprovedAccountWasmHash(STELLAR_PINNED_CONTRACTS.accountWasmHashV080);

      const address = await deriveDeterministicContractId(
        `${input.network}:${input.customerId}:${input.passkey.credentialId}`
      );
      passkeysByAccount.set(address, input.passkey);
      mockBalancesByAccount.set(address, [
        {
          asset: 'USDC',
          decimals: STELLAR_USDC_DECIMALS,
          rawAmount: '5000000000',
          displayCurrency: 'USD',
          displayAmountCents: 50_000,
        },
      ]);

      return {
        accountId: `swa_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
        customerId: input.customerId,
        lane: 'customer_self_custody',
        family: 'stellar',
        network: input.network,
        address,
        contractVersion: `oz-stellar-accounts@${STELLAR_PINNED_CONTRACTS.ozAccountsVersion}`,
        codeHashOrWasmHash: STELLAR_PINNED_CONTRACTS.accountWasmHashV080,
        primaryPasskeyId: input.passkey.credentialId,
        recoveryGuardianIds: input.recoveryGuardianIds ?? [],
        deployed: mode === 'deterministic',
        createdAt: nowFn().toISOString(),
      };
    },

    async getBalances(input) {
      if (mode === 'rpc' && input.account.address.startsWith('G')) {
        const net = getNetworkConfig(input.account.network);
        const horizon =
          input.account.network === 'stellar-testnet'
            ? (config.testnetHorizonUrl ?? net.horizonUrl)
            : (config.mainnetHorizonUrl ?? net.horizonUrl);
        const response = await fetchImpl(`${horizon}/accounts/${input.account.address}`, {
          signal: AbortSignal.timeout(10_000),
        });
        if (response.ok) {
          const accountData = (await response.json()) as {
            balances?: Array<{ asset_code?: string; asset_issuer?: string; balance?: string }>;
          };
          const usdc = accountData.balances?.find(
            (b) => b.asset_code === 'USDC' && b.asset_issuer === net.usdcClassicIssuer
          );
          if (usdc?.balance) {
            const [whole = '0', frac = ''] = usdc.balance.split('.');
            const minor = `${whole}${frac.padEnd(7, '0').slice(0, 7)}`.replace(/^0+(?=\d)/, '');
            const cents = Number.parseInt(`${whole}${frac.padEnd(2, '0').slice(0, 2)}`, 10);
            return [
              {
                asset: 'USDC',
                decimals: STELLAR_USDC_DECIMALS,
                rawAmount: minor || '0',
                displayCurrency: 'USD',
                displayAmountCents: Number.isFinite(cents) ? cents : 0,
              },
            ];
          }
        }
      }
      return mockBalancesByAccount.get(input.account.address) ?? [];
    },

    async prepareTransaction(input) {
      assertNoRawPrivateKeys(input.intent);
      assertApprovedAccountWasmHash(input.account.codeHashOrWasmHash);
      if (input.intent.family !== 'stellar') {
        throw new Error('StellarWalletAdapter only accepts stellar intents.');
      }
      if (input.intent.actionKind === 'raw_contract_call') {
        throw new Error('Arbitrary Soroban contract calls are forbidden.');
      }
      if (input.intent.assetDecimals !== 7) {
        throw new Error('Stellar SAC assets require 7 decimal places.');
      }

      const net = getNetworkConfig(input.intent.network);
      const intentHash = await computeIntentHash(input.intent);
      const sorobanAuthEnvelope = {
        scheme: STELLAR_PINNED_CONTRACTS.authDigestScheme,
        networkPassphrase: net.networkPassphrase,
        smartAccount: input.account.address,
        accountWasmHash: input.account.codeHashOrWasmHash,
        verifierContract: net.webAuthnVerifier,
        sacContract: net.usdcSac,
        functionName: 'transfer',
        args: {
          from: input.account.address,
          to: input.intent.recipientAddress,
          amountStroops: input.intent.amountMinor,
          muxedMemoId: input.intent.recipientMemo ?? null,
        },
        intentHash,
        nonce: input.intent.nonce,
        expiresAt: input.intent.expiresAt,
      };

      return {
        intent: input.intent,
        intentHash,
        unsignedPayload: JSON.stringify(sorobanAuthEnvelope),
        payloadEncoding: 'soroban-auth-xdr',
        sponsorMode: 'oz-channels',
      };
    },

    async simulateTransaction(input) {
      const validHash = await verifyIntentIntegrity(
        input.prepared.intent,
        input.prepared.intentHash
      );
      if (!validHash) {
        return {
          ok: false,
          intentHash: input.prepared.intentHash,
          estimatedFeeStroopsOrWei: '0',
          sponsorAbsorbsGas: true,
          expectedBalanceDeltaMinor: '0',
          warnings: [],
          error: 'INTENT_HASH_MISMATCH: intent payload was altered after preparation.',
          simulatedAt: nowFn().toISOString(),
        };
      }

      const amountBig = BigInt(input.prepared.intent.amountMinor);
      if (amountBig <= 0n) {
        return {
          ok: false,
          intentHash: input.prepared.intentHash,
          estimatedFeeStroopsOrWei: '0',
          sponsorAbsorbsGas: true,
          expectedBalanceDeltaMinor: '0',
          warnings: [],
          error: 'Transfer amount must be positive.',
          simulatedAt: nowFn().toISOString(),
        };
      }

      let rpcHealthWarning: string | null = null;
      if (mode === 'rpc') {
        const net = getNetworkConfig(input.prepared.intent.network);
        const rpcUrl =
          input.prepared.intent.network === 'stellar-testnet'
            ? (config.testnetRpcUrl ?? net.sorobanRpcUrl)
            : (config.mainnetRpcUrl ?? net.sorobanRpcUrl);
        try {
          const res = await fetchImpl(rpcUrl, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getHealth' }),
            signal: AbortSignal.timeout(8_000),
          });
          if (!res.ok) {
            rpcHealthWarning = `Soroban RPC returned HTTP ${res.status}`;
          }
        } catch (err) {
          rpcHealthWarning =
            err instanceof Error ? err.message : 'Soroban RPC health probe unavailable';
        }
      }

      const estimatedStroops = 145_000n;
      if (estimatedStroops > MAX_REL_RESOURCE_FEE_STROOPS) {
        return {
          ok: false,
          intentHash: input.prepared.intentHash,
          estimatedFeeStroopsOrWei: estimatedStroops.toString(),
          sponsorAbsorbsGas: true,
          expectedBalanceDeltaMinor: '0',
          warnings: [],
          error: 'Simulated Soroban resource fee exceeds relayer safety ceiling.',
          simulatedAt: nowFn().toISOString(),
        };
      }

      return {
        ok: true,
        intentHash: input.prepared.intentHash,
        estimatedFeeStroopsOrWei: estimatedStroops.toString(),
        sponsorAbsorbsGas: true,
        expectedBalanceDeltaMinor: `-${amountBig.toString()}`,
        warnings: rpcHealthWarning ? [rpcHealthWarning] : [],
        simulatedAt: nowFn().toISOString(),
      };
    },

    async submitTransaction(input) {
      if (!input.simulation.ok) {
        throw new Error('Cannot submit transaction that failed simulation.');
      }
      if (input.simulation.intentHash !== input.prepared.intentHash) {
        throw new Error('Simulation intentHash does not match prepared transaction.');
      }
      const integrityOk = await verifyIntentIntegrity(
        input.prepared.intent,
        input.prepared.intentHash
      );
      if (!integrityOk) {
        throw new Error('Intent integrity check failed prior to submission.');
      }

      if (input.authorization.method === 'passkey_webauthn') {
        const registered = passkeysByAccount.get(input.prepared.intent.walletAddress);
        if (!registered) {
          throw new Error('Passkey credential not registered for target Stellar smart account.');
        }
        const verified = await verifyPasskeyAssertionForIntent({
          proof: input.authorization.proof,
          expectedIntentHash: input.prepared.intentHash,
          publicKeySpkiBase64Url: registered.publicKeySpkiBase64Url,
          previousCounter: registered.counter,
        });
        if (!verified.ok) {
          throw new Error(`WebAuthn passkey verification failed: ${verified.reason}`);
        }
        passkeysByAccount.set(input.prepared.intent.walletAddress, {
          ...registered,
          counter: verified.signCount ?? registered.counter,
        });
      }

      const net = getNetworkConfig(input.prepared.intent.network);
      let txHash: string;
      let ledger: number | undefined;

      if (config.relayerProxy) {
        const relayed = await config.relayerProxy.submitSorobanAuth({
          network: input.prepared.intent.network as 'stellar-testnet' | 'stellar-mainnet',
          contractAddress: input.prepared.intent.walletAddress,
          intentHash: input.prepared.intentHash,
          unsignedPayload: input.prepared.unsignedPayload,
          authMethod: input.authorization.method,
        });
        txHash = relayed.txHash;
        ledger = relayed.ledger;
      } else {
        txHash = `${input.prepared.intentHash.slice(0, 48)}${crypto
          .randomUUID()
          .replace(/-/g, '')
          .slice(0, 16)}`;
        ledger = 1_240_512;
      }

      const nowIso = nowFn().toISOString();
      submittedStatuses.set(txHash, {
        txHash,
        network: input.prepared.intent.network,
        status: 'confirmed',
        ledgerOrBlock: ledger,
        confirmedAt: nowIso,
      });

      const result: SubmittedTransactionResult = {
        intentId: input.prepared.intent.intentId,
        intentHash: input.prepared.intentHash,
        network: input.prepared.intent.network,
        txHash,
        ledgerOrBlock: ledger,
        status: 'confirmed',
        explorerUrl: `${net.explorerTxBaseUrl}${txHash}`,
        submittedAt: nowIso,
      };
      return result;
    },

    async initiateRecovery(input: RecoveryPlanRequest): Promise<RecoveryPlanResult> {
      assertNoRawPrivateKeys(input);
      if (input.guardianApprovals.length < 1) {
        throw new Error('Recovery requires at least one verified backup guardian approval.');
      }
      const timelockSeconds = Math.max(86_400, input.timelockSeconds);
      const executableAfter = new Date(nowFn().getTime() + timelockSeconds * 1000).toISOString();
      const recoveryId = `rec_xlm_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
      return {
        recoveryId,
        status: 'timelocked',
        executableAfter,
        unsignedRecoveryPayload: JSON.stringify({
          recoveryId,
          network: input.network,
          accountAddress: input.accountAddress,
          newPasskeyCredentialId: input.newPasskey.credentialId,
          guardianApprovals: input.guardianApprovals,
          executableAfter,
          reason: input.reason,
          note: 'Audited OZ v0.8.0 recovery executes via backup guardian/signer Default rule rotation; v0.9.0-rc.1 social_recovery remains unaudited.',
        }),
      };
    },

    async getTransactionStatus(input) {
      const local = submittedStatuses.get(input.txHash);
      if (local) return local;
      if (mode === 'rpc') {
        const net = getNetworkConfig(input.network);
        const horizon =
          input.network === 'stellar-testnet'
            ? (config.testnetHorizonUrl ?? net.horizonUrl)
            : (config.mainnetHorizonUrl ?? net.horizonUrl);
        const res = await fetchImpl(`${horizon}/transactions/${input.txHash}`, {
          signal: AbortSignal.timeout(10_000),
        });
        if (res.ok) {
          const tx = (await res.json()) as {
            successful?: boolean;
            ledger?: number;
            created_at?: string;
          };
          return {
            txHash: input.txHash,
            network: input.network,
            status: tx.successful ? 'confirmed' : 'failed',
            ledgerOrBlock: tx.ledger,
            confirmedAt: tx.created_at,
          };
        }
      }
      return {
        txHash: input.txHash,
        network: input.network,
        status: 'pending',
      };
    },
  };
}
