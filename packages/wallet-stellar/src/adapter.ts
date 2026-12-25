import {
  Account,
  Address,
  authorizeEntry,
  BASE_FEE,
  Keypair,
  Operation,
  scValToNative,
  StrKey,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import {
  assertNoRawPrivateKeys,
  type AssetBalance,
  base64UrlToBytes,
  type CanonicalTransferIntent,
  computeIntentHash,
  type PasskeyAssertionProof,
  type PasskeyPublicCredential,
  type PreparedTransaction,
  type RecoveryPlanRequest,
  type RecoveryPlanResult,
  type SubmittedTransactionResult,
  type SupportedWalletNetwork,
  type TransactionStatusResult,
  verifyIntentIntegrity,
  verifyPasskeyAssertionForIntent,
  type WalletAccountRecord,
  type WalletAdapter,
} from '@stellar-whatsapp/wallet-core';
import {
  assertAdminRuleSurvival,
  assertApprovedAccountWasmHash,
  assertSafeSessionRuleRemoval,
  findPinnedStellarYieldVault,
  MAX_RESOURCE_FEE_STROOPS,
  STELLAR_LEDGERS_PER_DAY,
  STELLAR_PINNED_CONTRACTS,
  STELLAR_USDC_DECIMALS,
  type StellarNetwork,
  type StellarYieldVaultAction,
} from './constants';
import type { StellarRelayerProxy } from './relayer-proxy';
import {
  attachWebAuthnSignatureToAuthEntry,
  buildAddGuardianThresholdRuleHostFunction,
  buildAddSpendingLimitRuleHostFunction,
  buildCctpDepositForBurnHostFunction,
  buildCreateContractV2HostFunction,
  buildRemoveSessionContextRuleHostFunction,
  buildUnsignedAddContextRuleAuthEntry,
  buildUnsignedApproveAuthEntry,
  buildUnsignedDepositForBurnAuthEntry,
  buildUnsignedRemoveContextRuleAuthEntry,
  buildUnsignedTransferAuthEntry,
  buildUnsignedYieldVaultAuthEntry,
  buildUsdcSacApproveHostFunction,
  buildUsdcSacTransferHostFunction,
  buildYieldVaultActionHostFunction,
  computePreimageV1AuthDigest,
  type CreateSmartAccountArtifact,
  credentialIdToBytes,
  deriveSorobanAuthNonce,
  encodeEvmAddressToBytes32,
  type SmartAccountSignerInput,
  spkiBase64UrlToUncompressedP256,
} from './soroban-xdr';

export type { StellarRelayerProxy } from './relayer-proxy';

export interface StellarWalletAdapterConfig {
  readonly mode?: 'rpc' | 'deterministic';
  readonly testnetRpcUrl?: string;
  readonly testnetHorizonUrl?: string;
  readonly mainnetRpcUrl?: string;
  readonly mainnetHorizonUrl?: string;
  readonly deployerPublicKey?: string;
  readonly deployerSecret?: string;
  readonly defaultSignatureExpirationLedger?: number;
  readonly relayerProxy?: StellarRelayerProxy;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => Date;
}

export interface PrepareSessionRuleRemovalInput {
  readonly account: WalletAccountRecord;
  readonly contextRuleId: number;
  readonly remainingDefaultAdminRules: number;
  readonly remainingActiveAdminSigners: number;
  readonly nonce?: string;
  readonly expirationLedger?: number;
}

export interface PreparedSessionRuleRemoval {
  readonly smartAccountAddress: string;
  readonly network: StellarNetwork;
  readonly functionName: 'remove_context_rule';
  readonly contextRuleId: number;
  readonly hostFunctionXdrBase64: string;
  readonly authEntryXdrBase64: string;
  readonly authDigestPreimageXdrBase64: string;
  readonly signaturePayloadHex: string;
  readonly authDigestHex: string;
  readonly authDigestBase64Url: string;
  readonly expirationLedger: number;
}

export interface DeployStellarAccountInput {
  readonly account: WalletAccountRecord;
  readonly passkey: PasskeyPublicCredential;
}

export interface DeployStellarAccountResult {
  readonly deployed: boolean;
  readonly txHash?: string;
  readonly ledger?: number;
  readonly alreadyDeployed?: boolean;
}

export type PreparedSorobanStepKind =
  | 'usdc_approve'
  | 'cctp_deposit_for_burn'
  | 'add_spending_limit_rule'
  | 'add_guardian_rule'
  | 'yield_deposit'
  | 'yield_withdraw';

export type PreparedSorobanStepFunctionName =
  | 'approve'
  | 'deposit_for_burn'
  | 'add_context_rule'
  | 'deposit'
  | 'withdraw'
  | 'submit';

export interface PreparedSorobanStep {
  readonly kind: PreparedSorobanStepKind;
  readonly scheme: 'preimage-v1';
  readonly networkPassphrase: string;
  readonly smartAccount: string;
  readonly accountWasmHash: string;
  readonly verifierContract: string;
  readonly contractAddress: string;
  readonly sacContract: string;
  readonly functionName: PreparedSorobanStepFunctionName;
  readonly args: Readonly<Record<string, string | number | null>>;
  readonly intentHash: string;
  readonly nonce: string;
  readonly authNonce: string;
  readonly expiresAt: string;
  readonly expirationLedger: number;
  readonly contextRuleIds: readonly number[];
  readonly hostFunctionXdr: string;
  readonly authEntryXdr: string;
  readonly authDigestPreimageXdr: string;
  readonly signaturePayloadHex: string;
  readonly authDigestHex: string;
  readonly authDigestBase64Url: string;
}

export interface PrepareSpendingLimitRuleInput {
  readonly account: WalletAccountRecord;
  readonly spendingLimitStroops: bigint | string;
  readonly periodLedgers?: number;
  readonly name?: string;
  readonly signers?: readonly SmartAccountSignerInput[];
  readonly targetContractAddress?: string;
  readonly validUntilLedger?: number;
  readonly nonce?: string;
  readonly expiresAt?: string;
  readonly expirationLedger?: number;
  readonly remainingDefaultAdminRules?: number;
  readonly remainingActiveAdminSigners?: number;
}

export interface PrepareGuardianRuleInput {
  readonly account: WalletAccountRecord;
  readonly guardianSigners: readonly SmartAccountSignerInput[];
  readonly threshold: number;
  readonly name?: string;
  readonly validUntilLedger?: number;
  readonly nonce?: string;
  readonly expiresAt?: string;
  readonly expirationLedger?: number;
  readonly remainingDefaultAdminRules: number;
  readonly remainingActiveAdminSigners: number;
}

export interface PrepareYieldVaultStepInput {
  readonly account: WalletAccountRecord;
  readonly vaultAddress: string;
  readonly action: StellarYieldVaultAction;
  readonly amountStroops: bigint | string;
  readonly minAmountStroops?: bigint | string;
  readonly invest?: boolean;
  readonly nonce?: string;
  readonly expiresAt?: string;
  readonly expirationLedger?: number;
}

export interface InspectContractInstanceInput {
  readonly network: StellarNetwork;
  readonly contractAddress: string;
}

export interface ContractInstanceInspectionResult {
  readonly deployed: boolean;
  readonly wasmHash?: string;
  readonly isApprovedOzV080: boolean;
  readonly isKnownVulnerable: boolean;
}

export interface PrepareCctpBurnStepsInput {
  readonly account: WalletAccountRecord;
  readonly intent: CanonicalTransferIntent;
  readonly arcRecipientAddress: string;
  readonly maxFeeStroops?: string;
}

export interface PreparedCctpBurnStepsResult extends PreparedTransaction {
  readonly steps: readonly [PreparedSorobanStep, PreparedSorobanStep];
  readonly payloadEncoding: 'soroban-auth-xdr';
  readonly sponsorMode: 'oz-channels';
}

export interface SubmitSignedSorobanStepInput {
  readonly network: StellarNetwork;
  readonly accountAddress: string;
  readonly intentHash: string;
  readonly step: PreparedSorobanStep;
  readonly passkey: PasskeyPublicCredential;
  readonly proof: PasskeyAssertionProof;
  readonly estimatedResourceFeeStroops?: string;
}

export interface SubmitSignedSorobanStepResult {
  readonly kind: PreparedSorobanStepKind;
  readonly network: StellarNetwork;
  readonly accountAddress: string;
  readonly intentHash: string;
  readonly txHash: string;
  readonly ledger?: number;
  readonly status: 'confirmed';
  readonly explorerUrl: string;
  readonly signedAuthEntryXdrBase64: string;
  readonly signCount?: number;
  readonly submittedAt: string;
}

export interface StellarWalletAdapter extends WalletAdapter {
  getBalances(input: {
    readonly account: WalletAccountRecord;
    readonly includeXlm?: boolean;
  }): Promise<readonly AssetBalance[]>;
  getRegisteredPasskey(accountAddress: string): PasskeyPublicCredential | undefined;
  getDeploymentArtifact(accountAddress: string): CreateSmartAccountArtifact | undefined;
  hydratePasskey(accountAddress: string, passkey: PasskeyPublicCredential): Promise<void>;
  deployAccount(input: DeployStellarAccountInput): Promise<DeployStellarAccountResult>;
  prepareCctpBurnSteps(input: PrepareCctpBurnStepsInput): Promise<PreparedCctpBurnStepsResult>;
  prepareSpendingLimitRule(input: PrepareSpendingLimitRuleInput): Promise<PreparedSorobanStep>;
  prepareGuardianRule(input: PrepareGuardianRuleInput): Promise<PreparedSorobanStep>;
  prepareYieldVaultStep(input: PrepareYieldVaultStepInput): Promise<PreparedSorobanStep>;
  inspectContractInstance(
    input: InspectContractInstanceInput
  ): Promise<ContractInstanceInspectionResult>;
  submitSignedSorobanStep(
    input: SubmitSignedSorobanStepInput
  ): Promise<SubmitSignedSorobanStepResult>;
  prepareSessionRuleRemoval(
    input: PrepareSessionRuleRemovalInput
  ): Promise<PreparedSessionRuleRemoval>;
}

interface PreparedSorobanEnvelope {
  readonly scheme: 'preimage-v1';
  readonly networkPassphrase: string;
  readonly smartAccount: string;
  readonly accountWasmHash: string;
  readonly verifierContract: string;
  readonly sacContract: string;
  readonly functionName: string;
  readonly args: {
    readonly from: string;
    readonly to: string;
    readonly amountStroops: string;
    readonly muxedMemoId: string | null;
  };
  readonly intentHash: string;
  readonly nonce: string;
  readonly authNonce: string;
  readonly expiresAt: string;
  readonly expirationLedger: number;
  readonly contextRuleIds: readonly number[];
  readonly hostFunctionXdr: string;
  readonly authEntryXdr: string;
  readonly authDigestPreimageXdr: string;
  readonly signaturePayloadHex: string;
  readonly authDigestHex: string;
  readonly authDigestBase64Url: string;
}

interface SorobanJsonRpcResponse<T> {
  readonly result?: T;
  readonly error?: { readonly code?: number; readonly message?: string };
}

interface SorobanSimulateRpcResult {
  readonly error?: string;
  readonly minResourceFee?: string;
  readonly latestLedger?: number;
  readonly results?: ReadonlyArray<{ readonly xdr?: string; readonly auth?: readonly string[] }>;
}

const READ_ONLY_DUMMY_PUBLIC_KEY = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

function createReadOnlyDummyAccount(): Account {
  return new Account(READ_ONLY_DUMMY_PUBLIC_KEY, '0');
}
const DEFAULT_SIGNATURE_EXPIRATION_LEDGER = 6_500_000;
const SIGNATURE_EXPIRATION_LEDGER_WINDOW = 720;
const ARC_CCTP_DESTINATION_DOMAIN = 26;
const DEFAULT_DEPLOY_RESOURCE_FEE_STROOPS = 300_000n;
const DEFAULT_STEP_RESOURCE_FEE_STROOPS = 250_000n;
const CONTRACT_ALREADY_EXISTS_RE = /already\s+exists|existing\s*value|existing\s+contract/i;

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function getNetworkConfig(network: SupportedWalletNetwork) {
  if (network === 'stellar-testnet') return STELLAR_PINNED_CONTRACTS.testnet;
  if (network === 'stellar-mainnet') return STELLAR_PINNED_CONTRACTS.mainnet;
  throw new Error(`Unsupported Stellar network "${network}".`);
}

function resolveRpcUrl(
  network: SupportedWalletNetwork,
  config: StellarWalletAdapterConfig
): string {
  const net = getNetworkConfig(network);
  return network === 'stellar-testnet'
    ? (config.testnetRpcUrl ?? net.sorobanRpcUrl)
    : (config.mainnetRpcUrl ?? net.sorobanRpcUrl);
}

async function callSorobanJsonRpc<T>(
  fetchImpl: typeof fetch,
  rpcUrl: string,
  method: string,
  params?: Record<string, unknown>
): Promise<T> {
  const res = await fetchImpl(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method,
      ...(params ? { params } : {}),
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    throw new Error(`Soroban RPC "${method}" returned HTTP ${res.status}.`);
  }
  const json = (await res.json()) as SorobanJsonRpcResponse<T>;
  if (json.error) {
    throw new Error(
      `Soroban RPC "${method}" error: ${json.error.message ?? String(json.error.code ?? 'unknown')}`
    );
  }
  if (!json.result) {
    throw new Error(`Soroban RPC "${method}" returned an empty result.`);
  }
  return json.result;
}

function parsePreparedEnvelope(unsignedPayload: string): PreparedSorobanEnvelope | null {
  try {
    const parsed = JSON.parse(unsignedPayload) as Partial<PreparedSorobanEnvelope>;
    if (
      parsed &&
      typeof parsed.hostFunctionXdr === 'string' &&
      typeof parsed.authEntryXdr === 'string' &&
      typeof parsed.authDigestBase64Url === 'string' &&
      typeof parsed.expirationLedger === 'number'
    ) {
      return parsed as PreparedSorobanEnvelope;
    }
    return null;
  } catch {
    return null;
  }
}

export function createStellarWalletAdapter(
  config: StellarWalletAdapterConfig = {}
): StellarWalletAdapter {
  const mode = config.mode ?? 'deterministic';
  const fetchImpl: typeof fetch =
    config.fetchImpl ?? (((input, init) => globalThis.fetch(input, init)) as typeof fetch);
  const nowFn = config.now ?? (() => new Date());
  const rawDeployerSecret = config.deployerSecret?.trim();
  let deployerKeypair: Keypair | undefined;
  if (rawDeployerSecret) {
    if (!StrKey.isValidEd25519SecretSeed(rawDeployerSecret)) {
      throw new Error(
        'Invalid deployerSecret: expected a valid Stellar Ed25519 secret seed (S...).'
      );
    }
    deployerKeypair = Keypair.fromSecret(rawDeployerSecret);
  }
  const deployerPublicKey =
    config.deployerPublicKey ??
    deployerKeypair?.publicKey() ??
    STELLAR_PINNED_CONTRACTS.sharedDeployerAddress;
  if (deployerKeypair && deployerPublicKey !== deployerKeypair.publicKey()) {
    throw new Error('deployerSecret public key does not match deployerPublicKey.');
  }
  const fallbackExpirationLedger =
    config.defaultSignatureExpirationLedger ?? DEFAULT_SIGNATURE_EXPIRATION_LEDGER;

  const passkeysByAccount = new Map<string, PasskeyPublicCredential>();
  const uncompressedPubKeysByAccount = new Map<string, Uint8Array>();
  const deploymentArtifactsByAccount = new Map<string, CreateSmartAccountArtifact>();
  const mockBalancesByAccount = new Map<string, AssetBalance[]>();
  const submittedStatuses = new Map<string, TransactionStatusResult>();

  async function resolveExpirationLedger(network: StellarNetwork): Promise<number> {
    if (mode !== 'rpc') {
      return fallbackExpirationLedger;
    }
    try {
      const rpcUrl = resolveRpcUrl(network, config);
      const latest = await callSorobanJsonRpc<{ readonly sequence?: number }>(
        fetchImpl,
        rpcUrl,
        'getLatestLedger'
      );
      if (typeof latest.sequence === 'number' && Number.isInteger(latest.sequence)) {
        return latest.sequence + SIGNATURE_EXPIRATION_LEDGER_WINDOW;
      }
    } catch {
      return fallbackExpirationLedger;
    }
    return fallbackExpirationLedger;
  }

  function assertNoRawPrivateKeysSafe(payload: unknown): void {
    assertNoRawPrivateKeys(
      JSON.stringify(payload, (_key, value: unknown) =>
        typeof value === 'bigint' ? value.toString() : value
      )
    );
  }

  async function computeStepIntentHash(payload: Record<string, unknown>): Promise<string> {
    const bytes = new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(payload)))
    );
    return bytesToHex(bytes);
  }

  async function resolveDefaultWebAuthnSigner(
    account: WalletAccountRecord,
    webAuthnVerifier: string
  ): Promise<SmartAccountSignerInput> {
    const registered = passkeysByAccount.get(account.address);
    if (!registered) {
      throw new Error(
        `No signers provided and no passkey hydrated for Stellar smart account "${account.address}".`
      );
    }
    const pub65 =
      uncompressedPubKeysByAccount.get(account.address) ??
      (await spkiBase64UrlToUncompressedP256(registered.publicKeySpkiBase64Url));
    return {
      kind: 'webauthn',
      webAuthnVerifier,
      publicKeyUncompressed65: pub65,
      credentialId: registered.credentialId,
    };
  }

  async function simulateSacBalance(
    network: StellarNetwork,
    sacContract: string,
    ownerAddress: string
  ): Promise<bigint> {
    const net = getNetworkConfig(network);
    const rpcUrl = resolveRpcUrl(network, config);
    const balanceTx = new TransactionBuilder(createReadOnlyDummyAccount(), {
      fee: BASE_FEE,
      networkPassphrase: net.networkPassphrase,
    })
      .addOperation(
        Operation.invokeHostFunction({
          func: xdr.HostFunction.hostFunctionTypeInvokeContract(
            new xdr.InvokeContractArgs({
              contractAddress: Address.fromString(sacContract).toScAddress(),
              functionName: 'balance',
              args: [xdr.ScVal.scvAddress(Address.fromString(ownerAddress).toScAddress())],
            })
          ),
          auth: [],
        })
      )
      .setTimeout(30)
      .build();

    const sim = await callSorobanJsonRpc<SorobanSimulateRpcResult>(
      fetchImpl,
      rpcUrl,
      'simulateTransaction',
      { transaction: balanceTx.toXdr() }
    );
    if (sim.error) {
      throw new Error(`SAC balance simulation failed for ${sacContract}: ${sim.error}`);
    }
    const resultXdr = sim.results?.[0]?.xdr;
    return resultXdr
      ? BigInt(scValToNative(xdr.ScVal.fromXdr(resultXdr, 'base64')) as bigint | number | string)
      : 0n;
  }

  async function isContractInstanceDeployed(
    network: StellarNetwork,
    contractAddress: string
  ): Promise<boolean> {
    try {
      const rpcUrl = resolveRpcUrl(network, config);
      const ledgerKey = xdr.LedgerKey.contractData(
        new xdr.LedgerKeyContractData({
          contract: Address.fromString(contractAddress).toScAddress(),
          key: xdr.ScVal.scvLedgerKeyContractInstance(),
          durability: xdr.ContractDataDurability.persistent,
        })
      );
      const result = await callSorobanJsonRpc<{
        readonly entries?: ReadonlyArray<unknown> | null;
      }>(fetchImpl, rpcUrl, 'getLedgerEntries', {
        keys: [ledgerKey.toXdr('base64')],
      });
      return Array.isArray(result.entries) && result.entries.length > 0;
    } catch {
      return false;
    }
  }

  return {
    family: 'stellar',
    supportedNetworks: ['stellar-testnet', 'stellar-mainnet'],

    getRegisteredPasskey(accountAddress: string) {
      return passkeysByAccount.get(accountAddress);
    },

    getDeploymentArtifact(accountAddress: string) {
      return deploymentArtifactsByAccount.get(accountAddress);
    },

    async hydratePasskey(accountAddress: string, passkey: PasskeyPublicCredential) {
      const normalizedAddress = accountAddress.trim();
      if (!normalizedAddress) {
        throw new Error('accountAddress is required to hydrate a Stellar passkey.');
      }
      const publicKeyUncompressed65 = await spkiBase64UrlToUncompressedP256(
        passkey.publicKeySpkiBase64Url
      );
      passkeysByAccount.set(normalizedAddress, passkey);
      uncompressedPubKeysByAccount.set(normalizedAddress, publicKeyUncompressed65);
    },

    async deployAccount(input) {
      assertNoRawPrivateKeys(input);
      if (
        input.account.network !== 'stellar-testnet' &&
        input.account.network !== 'stellar-mainnet'
      ) {
        throw new Error(`Unsupported Stellar network "${input.account.network}".`);
      }
      assertApprovedAccountWasmHash(input.account.codeHashOrWasmHash);
      assertApprovedAccountWasmHash(STELLAR_PINNED_CONTRACTS.accountWasmHashV080);

      const net = getNetworkConfig(input.account.network);
      const cachedPasskey = passkeysByAccount.get(input.account.address);
      const publicKeyUncompressed65 =
        cachedPasskey?.publicKeySpkiBase64Url === input.passkey.publicKeySpkiBase64Url &&
        uncompressedPubKeysByAccount.has(input.account.address)
          ? (uncompressedPubKeysByAccount.get(input.account.address) as Uint8Array)
          : await spkiBase64UrlToUncompressedP256(input.passkey.publicKeySpkiBase64Url);

      passkeysByAccount.set(input.account.address, input.passkey);
      uncompressedPubKeysByAccount.set(input.account.address, publicKeyUncompressed65);

      const artifact = buildCreateContractV2HostFunction({
        credentialId: input.passkey.credentialId,
        publicKeyUncompressed65,
        deployerPublicKey,
        networkPassphrase: net.networkPassphrase,
        webAuthnVerifier: net.webAuthnVerifier,
        wasmHash: STELLAR_PINNED_CONTRACTS.accountWasmHashV080,
      });
      if (artifact.contractAddress !== input.account.address) {
        throw new Error(
          `Derived CreateContractV2 address "${artifact.contractAddress}" does not match account address "${input.account.address}".`
        );
      }
      deploymentArtifactsByAccount.set(artifact.contractAddress, artifact);

      if (mode !== 'rpc' || !config.relayerProxy) {
        return { deployed: false };
      }

      if (!config.relayerProxy.submitHostFunction) {
        throw new Error(
          'Relayer proxy does not implement submitHostFunction required for CreateContractV2 deployment.'
        );
      }

      const alreadyExists = await isContractInstanceDeployed(
        input.account.network,
        artifact.contractAddress
      );
      if (alreadyExists) {
        return { deployed: true, alreadyDeployed: true };
      }

      let authXdrs: string[] = [];
      if (deployerKeypair) {
        if (artifact.hostFunction.type !== 'hostFunctionTypeCreateContractV2') {
          throw new Error('Expected CreateContractV2 host function for deployment authorization.');
        }
        const expirationLedger = await resolveExpirationLedger(input.account.network);
        const nonceBytes = new Uint8Array(8);
        crypto.getRandomValues(nonceBytes);
        const nonce = new DataView(nonceBytes.buffer).getBigInt64(0) & 0x7fff_ffff_ffff_ffffn;
        const unsignedEntry = new xdr.SorobanAuthorizationEntry({
          credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
            new xdr.SorobanAddressCredentials({
              address: Address.fromString(deployerPublicKey).toScAddress(),
              nonce: xdr.Int64.fromString(nonce.toString()),
              signatureExpirationLedger: expirationLedger,
              signature: xdr.ScVal.scvVoid(),
            })
          ),
          rootInvocation: new xdr.SorobanAuthorizedInvocation({
            function:
              xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeCreateContractV2HostFn(
                artifact.hostFunction.createContractV2
              ),
            subInvocations: [],
          }),
        });
        const signedEntry = await authorizeEntry(
          unsignedEntry,
          deployerKeypair,
          expirationLedger,
          net.networkPassphrase
        );
        authXdrs = [signedEntry.toXdr('base64')];
      }

      try {
        const relayed = await config.relayerProxy.submitHostFunction({
          network: input.account.network,
          funcXdr: artifact.hostFunctionXdrBase64,
          authXdrs,
          estimatedResourceFeeStroops: DEFAULT_DEPLOY_RESOURCE_FEE_STROOPS,
          allowedSmartAccountAddress: artifact.contractAddress,
        });
        return {
          deployed: true,
          txHash: relayed.txHash,
          ledger: relayed.ledger,
          alreadyDeployed: false,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (CONTRACT_ALREADY_EXISTS_RE.test(message)) {
          return { deployed: true, alreadyDeployed: true };
        }
        throw err;
      }
    },

    async createAccount(input) {
      assertNoRawPrivateKeys(input);
      if (input.network !== 'stellar-testnet' && input.network !== 'stellar-mainnet') {
        throw new Error(`Invalid Stellar network "${input.network}".`);
      }
      assertApprovedAccountWasmHash(STELLAR_PINNED_CONTRACTS.accountWasmHashV080);
      assertAdminRuleSurvival({
        remainingDefaultAdminRules: 1,
        remainingActiveAdminSigners: 1,
      });

      const net = getNetworkConfig(input.network);
      const publicKeyUncompressed65 = await spkiBase64UrlToUncompressedP256(
        input.passkey.publicKeySpkiBase64Url
      );
      const artifact = buildCreateContractV2HostFunction({
        credentialId: input.passkey.credentialId,
        publicKeyUncompressed65,
        deployerPublicKey,
        networkPassphrase: net.networkPassphrase,
        webAuthnVerifier: net.webAuthnVerifier,
        wasmHash: STELLAR_PINNED_CONTRACTS.accountWasmHashV080,
      });

      const address = artifact.contractAddress;
      passkeysByAccount.set(address, input.passkey);
      uncompressedPubKeysByAccount.set(address, publicKeyUncompressed65);
      deploymentArtifactsByAccount.set(address, artifact);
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
      if (mode === 'rpc' && input.account.address.startsWith('C')) {
        if (
          input.account.network !== 'stellar-testnet' &&
          input.account.network !== 'stellar-mainnet'
        ) {
          throw new Error(`Unsupported Stellar network "${input.account.network}".`);
        }
        const net = getNetworkConfig(input.account.network);
        const rawUsdc = await simulateSacBalance(
          input.account.network,
          net.usdcSac,
          input.account.address
        );
        const cents = Number(rawUsdc / 100_000n);
        const balances: AssetBalance[] = [
          {
            asset: 'USDC',
            decimals: STELLAR_USDC_DECIMALS,
            rawAmount: rawUsdc.toString(),
            displayCurrency: 'USD',
            displayAmountCents: Number.isFinite(cents) ? cents : 0,
          },
        ];

        if (input.includeXlm === true) {
          try {
            const rawXlm = await simulateSacBalance(
              input.account.network,
              net.xlmSac,
              input.account.address
            );
            if (rawXlm > 0n) {
              balances.push({
                asset: 'XLM',
                decimals: STELLAR_USDC_DECIMALS,
                rawAmount: rawXlm.toString(),
                displayCurrency: 'USD',
                displayAmountCents: 0,
              });
            }
          } catch {}
        }
        return balances;
      }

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
            balances?: Array<{
              asset_type?: string;
              asset_code?: string;
              asset_issuer?: string;
              balance?: string;
            }>;
          };
          const balances: AssetBalance[] = [];
          const usdc = accountData.balances?.find(
            (b) => b.asset_code === 'USDC' && b.asset_issuer === net.usdcClassicIssuer
          );
          if (usdc?.balance) {
            const [whole = '0', frac = ''] = usdc.balance.split('.');
            const minor = `${whole}${frac.padEnd(7, '0').slice(0, 7)}`.replace(/^0+(?=\d)/, '');
            const cents = Number.parseInt(`${whole}${frac.padEnd(2, '0').slice(0, 2)}`, 10);
            balances.push({
              asset: 'USDC',
              decimals: STELLAR_USDC_DECIMALS,
              rawAmount: minor || '0',
              displayCurrency: 'USD',
              displayAmountCents: Number.isFinite(cents) ? cents : 0,
            });
          }
          if (input.includeXlm === true) {
            const nativeXlm = accountData.balances?.find((b) => b.asset_type === 'native');
            if (nativeXlm?.balance) {
              const [whole = '0', frac = ''] = nativeXlm.balance.split('.');
              const minor = `${whole}${frac.padEnd(7, '0').slice(0, 7)}`.replace(/^0+(?=\d)/, '');
              if (minor && BigInt(minor) > 0n) {
                balances.push({
                  asset: 'XLM',
                  decimals: STELLAR_USDC_DECIMALS,
                  rawAmount: minor,
                  displayCurrency: 'USD',
                  displayAmountCents: 0,
                });
              }
            }
          }
          if (balances.length > 0) {
            return balances;
          }
        }
      }
      return mockBalancesByAccount.get(input.account.address) ?? [];
    },

    async prepareTransaction(input) {
      assertNoRawPrivateKeys(input.intent);
      assertApprovedAccountWasmHash(input.account.codeHashOrWasmHash);
      assertAdminRuleSurvival({
        remainingDefaultAdminRules: 1,
        remainingActiveAdminSigners: 1,
      });
      if (input.intent.family !== 'stellar') {
        throw new Error('StellarWalletAdapter only accepts stellar intents.');
      }
      if (input.intent.actionKind === 'raw_contract_call') {
        throw new Error('Arbitrary Soroban contract calls are forbidden.');
      }
      if (input.intent.assetDecimals !== STELLAR_USDC_DECIMALS) {
        throw new Error('Stellar SAC assets require 7 decimal places.');
      }
      if (
        input.intent.network !== 'stellar-testnet' &&
        input.intent.network !== 'stellar-mainnet'
      ) {
        throw new Error(`Unsupported Stellar network "${input.intent.network}".`);
      }

      const net = getNetworkConfig(input.intent.network);
      const intentHash = await computeIntentHash(input.intent);
      const expirationLedger = await resolveExpirationLedger(input.intent.network);
      const authNonce = deriveSorobanAuthNonce(input.intent.nonce);
      const contextRuleIds = [0] as const;

      const hostFunction = buildUsdcSacTransferHostFunction({
        tokenContract: net.usdcSac,
        fromAddress: input.account.address,
        toAddress: input.intent.recipientAddress,
        amountStroops: input.intent.amountMinor,
      });
      const authEntry = buildUnsignedTransferAuthEntry({
        smartAccountAddress: input.account.address,
        tokenContract: net.usdcSac,
        toAddress: input.intent.recipientAddress,
        amountStroops: input.intent.amountMinor,
        nonce: authNonce,
        signatureExpirationLedger: expirationLedger,
      });
      const digest = computePreimageV1AuthDigest({
        networkPassphrase: net.networkPassphrase,
        authEntry,
        expirationLedger,
        contextRuleIds,
      });

      const sorobanAuthEnvelope: PreparedSorobanEnvelope = {
        scheme: 'preimage-v1',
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
        authNonce: authNonce.toString(),
        expiresAt: input.intent.expiresAt,
        expirationLedger,
        contextRuleIds,
        hostFunctionXdr: hostFunction.toXdr('base64'),
        authEntryXdr: authEntry.toXdr('base64'),
        authDigestPreimageXdr: digest.preimageXdrBase64,
        signaturePayloadHex: digest.signaturePayloadHex,
        authDigestHex: digest.authDigestHex,
        authDigestBase64Url: digest.authDigestBase64Url,
      };

      return {
        intent: input.intent,
        intentHash,
        unsignedPayload: JSON.stringify(sorobanAuthEnvelope),
        payloadEncoding: 'soroban-auth-xdr',
        sponsorMode: 'oz-channels',
      };
    },

    async prepareCctpBurnSteps(input) {
      assertNoRawPrivateKeys(input.intent);
      assertApprovedAccountWasmHash(input.account.codeHashOrWasmHash);
      assertAdminRuleSurvival({
        remainingDefaultAdminRules: 1,
        remainingActiveAdminSigners: 1,
      });
      if (input.intent.family !== 'stellar') {
        throw new Error('StellarWalletAdapter only accepts stellar intents.');
      }
      if (input.intent.actionKind === 'raw_contract_call') {
        throw new Error('Arbitrary Soroban contract calls are forbidden.');
      }
      if (input.intent.asset !== 'USDC') {
        throw new Error('CCTP v2 Stellar burns require native USDC.');
      }
      if (input.intent.assetDecimals !== STELLAR_USDC_DECIMALS) {
        throw new Error('Stellar SAC assets require 7 decimal places.');
      }
      if (
        input.intent.network !== 'stellar-testnet' &&
        input.intent.network !== 'stellar-mainnet'
      ) {
        throw new Error(`Unsupported Stellar network "${input.intent.network}".`);
      }
      if (input.account.network !== input.intent.network) {
        throw new Error(
          `Account network "${input.account.network}" does not match intent network "${input.intent.network}".`
        );
      }

      const net = getNetworkConfig(input.intent.network);
      const mintRecipientBytes32 = encodeEvmAddressToBytes32(input.arcRecipientAddress);
      const maxFeeStroops = input.maxFeeStroops ?? '0';
      const intentHash = await computeIntentHash(input.intent);
      const expirationLedger = await resolveExpirationLedger(input.intent.network);
      const contextRuleIds = [0] as const;

      const approveNonceLabel = `${input.intent.nonce}:approve`;
      const approveAuthNonce = deriveSorobanAuthNonce(approveNonceLabel);
      const approveHostFn = buildUsdcSacApproveHostFunction({
        tokenContract: net.usdcSac,
        fromAddress: input.account.address,
        spenderAddress: net.tokenMessengerMinter,
        amountStroops: input.intent.amountMinor,
        expirationLedger,
      });
      const approveAuthEntry = buildUnsignedApproveAuthEntry({
        smartAccountAddress: input.account.address,
        tokenContract: net.usdcSac,
        spenderAddress: net.tokenMessengerMinter,
        amountStroops: input.intent.amountMinor,
        expirationLedger,
        nonce: approveAuthNonce,
        signatureExpirationLedger: expirationLedger,
      });
      const approveDigest = computePreimageV1AuthDigest({
        networkPassphrase: net.networkPassphrase,
        authEntry: approveAuthEntry,
        expirationLedger,
        contextRuleIds,
      });

      const approveStep: PreparedSorobanStep = {
        kind: 'usdc_approve',
        scheme: 'preimage-v1',
        networkPassphrase: net.networkPassphrase,
        smartAccount: input.account.address,
        accountWasmHash: input.account.codeHashOrWasmHash,
        verifierContract: net.webAuthnVerifier,
        contractAddress: net.usdcSac,
        sacContract: net.usdcSac,
        functionName: 'approve',
        args: {
          from: input.account.address,
          spender: net.tokenMessengerMinter,
          amountStroops: input.intent.amountMinor,
          expirationLedger,
        },
        intentHash,
        nonce: approveNonceLabel,
        authNonce: approveAuthNonce.toString(),
        expiresAt: input.intent.expiresAt,
        expirationLedger,
        contextRuleIds,
        hostFunctionXdr: approveHostFn.toXdr('base64'),
        authEntryXdr: approveAuthEntry.toXdr('base64'),
        authDigestPreimageXdr: approveDigest.preimageXdrBase64,
        signaturePayloadHex: approveDigest.signaturePayloadHex,
        authDigestHex: approveDigest.authDigestHex,
        authDigestBase64Url: approveDigest.authDigestBase64Url,
      };

      const burnNonceLabel = `${input.intent.nonce}:burn`;
      const burnAuthNonce = deriveSorobanAuthNonce(burnNonceLabel);
      const burnHostFn = buildCctpDepositForBurnHostFunction({
        network: input.intent.network,
        callerAddress: input.account.address,
        amountStroops: input.intent.amountMinor,
        destinationDomain: ARC_CCTP_DESTINATION_DOMAIN,
        mintRecipientEvmAddress: input.arcRecipientAddress,
        burnToken: net.usdcSac,
        maxFeeStroops,
        minFinalityThreshold: 1000,
      });
      const burnAuthEntry = buildUnsignedDepositForBurnAuthEntry({
        network: input.intent.network,
        smartAccountAddress: input.account.address,
        amountStroops: input.intent.amountMinor,
        destinationDomain: ARC_CCTP_DESTINATION_DOMAIN,
        mintRecipientEvmAddress: input.arcRecipientAddress,
        burnToken: net.usdcSac,
        maxFeeStroops,
        minFinalityThreshold: 1000,
        nonce: burnAuthNonce,
        signatureExpirationLedger: expirationLedger,
      });
      const burnDigest = computePreimageV1AuthDigest({
        networkPassphrase: net.networkPassphrase,
        authEntry: burnAuthEntry,
        expirationLedger,
        contextRuleIds,
      });

      const burnStep: PreparedSorobanStep = {
        kind: 'cctp_deposit_for_burn',
        scheme: 'preimage-v1',
        networkPassphrase: net.networkPassphrase,
        smartAccount: input.account.address,
        accountWasmHash: input.account.codeHashOrWasmHash,
        verifierContract: net.webAuthnVerifier,
        contractAddress: net.tokenMessengerMinter,
        sacContract: net.usdcSac,
        functionName: 'deposit_for_burn',
        args: {
          caller: input.account.address,
          amountStroops: input.intent.amountMinor,
          destinationDomain: ARC_CCTP_DESTINATION_DOMAIN,
          mintRecipientEvmAddress: input.arcRecipientAddress,
          mintRecipientBytes32Hex: bytesToHex(mintRecipientBytes32),
          burnToken: net.usdcSac,
          maxFeeStroops,
          minFinalityThreshold: 1000,
        },
        intentHash,
        nonce: burnNonceLabel,
        authNonce: burnAuthNonce.toString(),
        expiresAt: input.intent.expiresAt,
        expirationLedger,
        contextRuleIds,
        hostFunctionXdr: burnHostFn.toXdr('base64'),
        authEntryXdr: burnAuthEntry.toXdr('base64'),
        authDigestPreimageXdr: burnDigest.preimageXdrBase64,
        signaturePayloadHex: burnDigest.signaturePayloadHex,
        authDigestHex: burnDigest.authDigestHex,
        authDigestBase64Url: burnDigest.authDigestBase64Url,
      };

      const steps = [approveStep, burnStep] as const;
      return {
        intent: input.intent,
        intentHash,
        steps,
        unsignedPayload: JSON.stringify({
          scheme: 'cctp-v2-stellar-bundle',
          steps,
        }),
        payloadEncoding: 'soroban-auth-xdr',
        sponsorMode: 'oz-channels',
      };
    },

    async prepareSpendingLimitRule(input) {
      assertNoRawPrivateKeysSafe(input);
      assertApprovedAccountWasmHash(input.account.codeHashOrWasmHash);
      if (
        input.account.network !== 'stellar-testnet' &&
        input.account.network !== 'stellar-mainnet'
      ) {
        throw new Error(`Unsupported Stellar network "${input.account.network}".`);
      }

      const net = getNetworkConfig(input.account.network);
      const signers =
        input.signers && input.signers.length > 0
          ? input.signers
          : [await resolveDefaultWebAuthnSigner(input.account, net.webAuthnVerifier)];
      const periodLedgers = input.periodLedgers ?? STELLAR_LEDGERS_PER_DAY;
      const expirationLedger =
        input.expirationLedger ?? (await resolveExpirationLedger(input.account.network));
      const nonce = input.nonce ?? `spending_limit_${nowFn().getTime()}`;
      const authNonce = deriveSorobanAuthNonce(nonce);
      const expiresAt =
        input.expiresAt ?? new Date(nowFn().getTime() + 15 * 60 * 1000).toISOString();
      const contextRuleIds = [0] as const;

      const hostFn = buildAddSpendingLimitRuleHostFunction({
        network: input.account.network,
        smartAccountAddress: input.account.address,
        name: input.name,
        spendingLimitStroops: input.spendingLimitStroops,
        periodLedgers,
        signers,
        targetContractAddress: input.targetContractAddress,
        validUntilLedger: input.validUntilLedger,
        remainingDefaultAdminRules: input.remainingDefaultAdminRules,
        remainingActiveAdminSigners: input.remainingActiveAdminSigners,
      });
      const authEntry = buildUnsignedAddContextRuleAuthEntry({
        smartAccountAddress: input.account.address,
        hostFunction: hostFn,
        nonce: authNonce,
        signatureExpirationLedger: expirationLedger,
      });
      const digest = computePreimageV1AuthDigest({
        networkPassphrase: net.networkPassphrase,
        authEntry,
        expirationLedger,
        contextRuleIds,
      });
      const intentHash = await computeStepIntentHash({
        kind: 'add_spending_limit_rule',
        network: input.account.network,
        smartAccount: input.account.address,
        policy: net.spendingLimitPolicy,
        spendingLimitStroops: input.spendingLimitStroops.toString(),
        periodLedgers,
        nonce,
      });

      return {
        kind: 'add_spending_limit_rule',
        scheme: 'preimage-v1',
        networkPassphrase: net.networkPassphrase,
        smartAccount: input.account.address,
        accountWasmHash: input.account.codeHashOrWasmHash,
        verifierContract: net.webAuthnVerifier,
        contractAddress: input.account.address,
        sacContract: net.usdcSac,
        functionName: 'add_context_rule',
        args: {
          policyContract: net.spendingLimitPolicy,
          spendingLimitStroops: input.spendingLimitStroops.toString(),
          periodLedgers,
          targetContractAddress: input.targetContractAddress ?? null,
          signerCount: signers.length,
        },
        intentHash,
        nonce,
        authNonce: authNonce.toString(),
        expiresAt,
        expirationLedger,
        contextRuleIds,
        hostFunctionXdr: hostFn.toXdr('base64'),
        authEntryXdr: authEntry.toXdr('base64'),
        authDigestPreimageXdr: digest.preimageXdrBase64,
        signaturePayloadHex: digest.signaturePayloadHex,
        authDigestHex: digest.authDigestHex,
        authDigestBase64Url: digest.authDigestBase64Url,
      };
    },

    async prepareGuardianRule(input) {
      assertNoRawPrivateKeysSafe(input);
      assertApprovedAccountWasmHash(input.account.codeHashOrWasmHash);
      if (
        input.account.network !== 'stellar-testnet' &&
        input.account.network !== 'stellar-mainnet'
      ) {
        throw new Error(`Unsupported Stellar network "${input.account.network}".`);
      }

      const net = getNetworkConfig(input.account.network);
      const expirationLedger =
        input.expirationLedger ?? (await resolveExpirationLedger(input.account.network));
      const nonce = input.nonce ?? `guardian_rule_${nowFn().getTime()}`;
      const authNonce = deriveSorobanAuthNonce(nonce);
      const expiresAt =
        input.expiresAt ?? new Date(nowFn().getTime() + 15 * 60 * 1000).toISOString();
      const contextRuleIds = [0] as const;

      const hostFn = buildAddGuardianThresholdRuleHostFunction({
        network: input.account.network,
        smartAccountAddress: input.account.address,
        name: input.name,
        guardianSigners: input.guardianSigners,
        threshold: input.threshold,
        validUntilLedger: input.validUntilLedger,
        remainingDefaultAdminRules: input.remainingDefaultAdminRules,
        remainingActiveAdminSigners: input.remainingActiveAdminSigners,
      });
      const authEntry = buildUnsignedAddContextRuleAuthEntry({
        smartAccountAddress: input.account.address,
        hostFunction: hostFn,
        nonce: authNonce,
        signatureExpirationLedger: expirationLedger,
      });
      const digest = computePreimageV1AuthDigest({
        networkPassphrase: net.networkPassphrase,
        authEntry,
        expirationLedger,
        contextRuleIds,
      });
      const intentHash = await computeStepIntentHash({
        kind: 'add_guardian_rule',
        network: input.account.network,
        smartAccount: input.account.address,
        policy: net.thresholdPolicy,
        threshold: input.threshold,
        guardianCount: input.guardianSigners.length,
        nonce,
      });

      return {
        kind: 'add_guardian_rule',
        scheme: 'preimage-v1',
        networkPassphrase: net.networkPassphrase,
        smartAccount: input.account.address,
        accountWasmHash: input.account.codeHashOrWasmHash,
        verifierContract: net.webAuthnVerifier,
        contractAddress: input.account.address,
        sacContract: net.usdcSac,
        functionName: 'add_context_rule',
        args: {
          policyContract: net.thresholdPolicy,
          threshold: input.threshold,
          guardianCount: input.guardianSigners.length,
        },
        intentHash,
        nonce,
        authNonce: authNonce.toString(),
        expiresAt,
        expirationLedger,
        contextRuleIds,
        hostFunctionXdr: hostFn.toXdr('base64'),
        authEntryXdr: authEntry.toXdr('base64'),
        authDigestPreimageXdr: digest.preimageXdrBase64,
        signaturePayloadHex: digest.signaturePayloadHex,
        authDigestHex: digest.authDigestHex,
        authDigestBase64Url: digest.authDigestBase64Url,
      };
    },

    async prepareYieldVaultStep(input) {
      assertNoRawPrivateKeysSafe(input);
      assertApprovedAccountWasmHash(input.account.codeHashOrWasmHash);
      if (
        input.account.network !== 'stellar-testnet' &&
        input.account.network !== 'stellar-mainnet'
      ) {
        throw new Error(`Unsupported Stellar network "${input.account.network}".`);
      }

      const vault = findPinnedStellarYieldVault(input.account.network, input.vaultAddress);
      if (!vault) {
        throw new Error(
          `SECURITY_BLOCK: Yield vault "${input.vaultAddress}" is not pinned for ${input.account.network}.`
        );
      }

      const net = getNetworkConfig(input.account.network);
      const expirationLedger =
        input.expirationLedger ?? (await resolveExpirationLedger(input.account.network));
      const nonce = input.nonce ?? `yield_${input.action}_${nowFn().getTime()}`;
      const authNonce = deriveSorobanAuthNonce(nonce);
      const expiresAt =
        input.expiresAt ?? new Date(nowFn().getTime() + 15 * 60 * 1000).toISOString();
      const contextRuleIds = [0] as const;

      const hostFn = buildYieldVaultActionHostFunction({
        network: input.account.network,
        vaultAddress: vault.contractId,
        action: input.action,
        fromAddress: input.account.address,
        amountStroops: input.amountStroops,
        minAmountStroops: input.minAmountStroops,
        invest: input.invest,
      });
      const authEntry = buildUnsignedYieldVaultAuthEntry({
        network: input.account.network,
        smartAccountAddress: input.account.address,
        vaultAddress: vault.contractId,
        action: input.action,
        fromAddress: input.account.address,
        amountStroops: input.amountStroops,
        minAmountStroops: input.minAmountStroops,
        invest: input.invest,
        nonce: authNonce,
        signatureExpirationLedger: expirationLedger,
      });
      const digest = computePreimageV1AuthDigest({
        networkPassphrase: net.networkPassphrase,
        authEntry,
        expirationLedger,
        contextRuleIds,
      });
      if (hostFn.type !== 'hostFunctionTypeInvokeContract') {
        throw new Error('Expected invokeContract host function for yield vault step.');
      }
      const rawFunctionName = hostFn.invokeContract.functionName.toString();
      if (
        rawFunctionName !== 'submit' &&
        rawFunctionName !== 'deposit' &&
        rawFunctionName !== 'withdraw'
      ) {
        throw new Error(`Unexpected yield vault host function "${rawFunctionName}".`);
      }
      const functionName: PreparedSorobanStepFunctionName = rawFunctionName;

      const kind: PreparedSorobanStepKind =
        input.action === 'deposit' ? 'yield_deposit' : 'yield_withdraw';
      const intentHash = await computeStepIntentHash({
        kind,
        network: input.account.network,
        smartAccount: input.account.address,
        vaultAddress: vault.contractId,
        action: input.action,
        amountStroops: input.amountStroops.toString(),
        nonce,
      });

      return {
        kind,
        scheme: 'preimage-v1',
        networkPassphrase: net.networkPassphrase,
        smartAccount: input.account.address,
        accountWasmHash: input.account.codeHashOrWasmHash,
        verifierContract: net.webAuthnVerifier,
        contractAddress: vault.contractId,
        sacContract: vault.assetContractId,
        functionName,
        args: {
          vaultId: vault.id,
          protocol: vault.protocol,
          asset: vault.asset,
          amountStroops: input.amountStroops.toString(),
          minAmountStroops:
            input.minAmountStroops !== undefined ? input.minAmountStroops.toString() : '0',
        },
        intentHash,
        nonce,
        authNonce: authNonce.toString(),
        expiresAt,
        expirationLedger,
        contextRuleIds,
        hostFunctionXdr: hostFn.toXdr('base64'),
        authEntryXdr: authEntry.toXdr('base64'),
        authDigestPreimageXdr: digest.preimageXdrBase64,
        signaturePayloadHex: digest.signaturePayloadHex,
        authDigestHex: digest.authDigestHex,
        authDigestBase64Url: digest.authDigestBase64Url,
      };
    },

    async inspectContractInstance(input) {
      if (StrKey.isValidMuxedContract(input.contractAddress)) {
        throw new Error(
          `SECURITY_BLOCK: CAP-84 muxed contract address "${input.contractAddress}" is rejected.`
        );
      }
      if (!StrKey.isValidContract(input.contractAddress)) {
        throw new Error(
          `Invalid contractAddress "${input.contractAddress}": expected a C... Soroban contract.`
        );
      }

      const rpcUrl = resolveRpcUrl(input.network, config);
      const ledgerKey = xdr.LedgerKey.contractData(
        new xdr.LedgerKeyContractData({
          contract: Address.fromString(input.contractAddress).toScAddress(),
          key: xdr.ScVal.scvLedgerKeyContractInstance(),
          durability: xdr.ContractDataDurability.persistent,
        })
      );

      let entries: ReadonlyArray<{ readonly xdr?: string }> | null | undefined;
      try {
        const result = await callSorobanJsonRpc<{
          readonly entries?: ReadonlyArray<{ readonly xdr?: string }> | null;
        }>(fetchImpl, rpcUrl, 'getLedgerEntries', {
          keys: [ledgerKey.toXdr('base64')],
        });
        entries = result.entries;
      } catch {
        return {
          deployed: false,
          isApprovedOzV080: false,
          isKnownVulnerable: false,
        };
      }

      if (!Array.isArray(entries) || entries.length === 0) {
        return {
          deployed: false,
          isApprovedOzV080: false,
          isKnownVulnerable: false,
        };
      }

      const entryXdr = entries[0]?.xdr;
      if (!entryXdr) {
        return {
          deployed: true,
          isApprovedOzV080: false,
          isKnownVulnerable: false,
        };
      }

      try {
        const decoded = xdr.LedgerEntryData.fromXdr(entryXdr, 'base64');
        if (
          decoded.type === 'contractData' &&
          decoded.contractData.val.type === 'scvContractInstance' &&
          decoded.contractData.val.instance.executable.type === 'contractExecutableWasm'
        ) {
          const wasmHash = bytesToHex(
            decoded.contractData.val.instance.executable.wasmHash.toBytes()
          ).toLowerCase();
          const isApprovedOzV080 = wasmHash === STELLAR_PINNED_CONTRACTS.accountWasmHashV080;
          const isKnownVulnerable = (
            STELLAR_PINNED_CONTRACTS.rejectedVulnerableWasmHashes as readonly string[]
          ).includes(wasmHash);
          return {
            deployed: true,
            wasmHash,
            isApprovedOzV080,
            isKnownVulnerable,
          };
        }
      } catch {}

      return {
        deployed: true,
        isApprovedOzV080: false,
        isKnownVulnerable: false,
      };
    },

    async submitSignedSorobanStep(input) {
      assertNoRawPrivateKeys(input);
      if (input.network !== 'stellar-testnet' && input.network !== 'stellar-mainnet') {
        throw new Error(`Unsupported Stellar network "${input.network}".`);
      }
      if (input.step.smartAccount !== input.accountAddress) {
        throw new Error('Prepared Soroban step smartAccount does not match accountAddress.');
      }
      if (input.step.intentHash !== input.intentHash) {
        throw new Error('Prepared Soroban step intentHash does not match intentHash.');
      }
      if (input.proof.credentialId !== input.passkey.credentialId) {
        throw new Error('Passkey assertion credentialId does not match registered passkey.');
      }

      const registered = passkeysByAccount.get(input.accountAddress);
      const previousCounter =
        registered && registered.credentialId === input.passkey.credentialId
          ? Math.max(registered.counter, input.passkey.counter)
          : input.passkey.counter;

      const verified = await verifyPasskeyAssertionForIntent({
        proof: input.proof,
        expectedIntentHash: input.intentHash,
        expectedChallengeBase64Url: input.step.authDigestBase64Url,
        publicKeySpkiBase64Url: input.passkey.publicKeySpkiBase64Url,
        previousCounter,
      });
      if (!verified.ok) {
        throw new Error(`WebAuthn passkey verification failed: ${verified.reason}`);
      }

      const nextCounter = verified.signCount ?? previousCounter;
      const publicKeyUncompressed65 =
        registered?.publicKeySpkiBase64Url === input.passkey.publicKeySpkiBase64Url &&
        uncompressedPubKeysByAccount.has(input.accountAddress)
          ? (uncompressedPubKeysByAccount.get(input.accountAddress) as Uint8Array)
          : await spkiBase64UrlToUncompressedP256(input.passkey.publicKeySpkiBase64Url);

      passkeysByAccount.set(input.accountAddress, {
        ...input.passkey,
        counter: nextCounter,
      });
      uncompressedPubKeysByAccount.set(input.accountAddress, publicKeyUncompressed65);

      const signed = attachWebAuthnSignatureToAuthEntry({
        authEntry: input.step.authEntryXdr,
        webAuthnVerifier: input.step.verifierContract,
        publicKeyUncompressed65,
        credentialIdBytes: credentialIdToBytes(input.passkey.credentialId),
        expirationLedger: input.step.expirationLedger,
        contextRuleIds: input.step.contextRuleIds,
        authenticatorData: base64UrlToBytes(input.proof.authenticatorDataBase64Url),
        clientDataJSON: base64UrlToBytes(input.proof.clientDataJSONBase64Url),
        signature: base64UrlToBytes(input.proof.signatureBase64Url),
      });

      let estimatedFee = DEFAULT_STEP_RESOURCE_FEE_STROOPS;
      if (input.estimatedResourceFeeStroops !== undefined) {
        const trimmed = input.estimatedResourceFeeStroops.trim();
        if (!/^\d+$/.test(trimmed)) {
          throw new Error(
            `Invalid estimatedResourceFeeStroops "${input.estimatedResourceFeeStroops}".`
          );
        }
        estimatedFee = BigInt(trimmed);
      }
      if (estimatedFee > MAX_RESOURCE_FEE_STROOPS) {
        throw new Error('Estimated Soroban resource fee exceeds relayer safety ceiling.');
      }

      const net = getNetworkConfig(input.network);
      let txHash: string;
      let ledger: number | undefined;

      if (config.relayerProxy) {
        if (config.relayerProxy.submitHostFunction) {
          const relayed = await config.relayerProxy.submitHostFunction({
            network: input.network,
            funcXdr: input.step.hostFunctionXdr,
            authXdrs: [signed.signedAuthEntryXdrBase64],
            estimatedResourceFeeStroops: estimatedFee,
            allowedSmartAccountAddress: input.accountAddress,
            allowCctpContracts: true,
          });
          txHash = relayed.txHash;
          ledger = relayed.ledger;
        } else {
          const relayed = await config.relayerProxy.submitSorobanAuth({
            network: input.network,
            contractAddress: input.accountAddress,
            intentHash: input.intentHash,
            unsignedPayload: JSON.stringify(input.step),
            authMethod: 'passkey_webauthn',
            funcXdr: input.step.hostFunctionXdr,
            authXdrs: [signed.signedAuthEntryXdrBase64],
            estimatedResourceFeeStroops: estimatedFee,
          });
          txHash = relayed.txHash;
          ledger = relayed.ledger;
        }
      } else {
        const digestBytes = new Uint8Array(
          await crypto.subtle.digest(
            'SHA-256',
            new TextEncoder().encode(
              `pasillo:soroban-step:${input.network}:${input.intentHash}:${input.step.kind}:${input.step.authDigestHex}`
            )
          )
        );
        txHash = bytesToHex(digestBytes);
        ledger = 1_240_512;
      }

      const nowIso = nowFn().toISOString();
      submittedStatuses.set(txHash, {
        txHash,
        network: input.network,
        status: 'confirmed',
        ledgerOrBlock: ledger,
        confirmedAt: nowIso,
      });

      return {
        kind: input.step.kind,
        network: input.network,
        accountAddress: input.accountAddress,
        intentHash: input.intentHash,
        txHash,
        ledger,
        status: 'confirmed',
        explorerUrl: `${net.explorerTxBaseUrl}${txHash}`,
        signedAuthEntryXdrBase64: signed.signedAuthEntryXdrBase64,
        signCount: verified.signCount,
        submittedAt: nowIso,
      };
    },

    async prepareSessionRuleRemoval(input) {
      assertApprovedAccountWasmHash(input.account.codeHashOrWasmHash);
      assertSafeSessionRuleRemoval('remove_context_rule');
      assertAdminRuleSurvival({
        remainingDefaultAdminRules: input.remainingDefaultAdminRules,
        remainingActiveAdminSigners: input.remainingActiveAdminSigners,
      });
      if (
        input.account.network !== 'stellar-testnet' &&
        input.account.network !== 'stellar-mainnet'
      ) {
        throw new Error(`Unsupported Stellar network "${input.account.network}".`);
      }

      const net = getNetworkConfig(input.account.network);
      const expirationLedger =
        input.expirationLedger ?? (await resolveExpirationLedger(input.account.network));
      const nonce = input.nonce ?? `revoke_rule_${input.contextRuleId}_${nowFn().getTime()}`;
      const contextRuleIds = [0] as const;

      const hostFunction = buildRemoveSessionContextRuleHostFunction({
        smartAccountAddress: input.account.address,
        contextRuleId: input.contextRuleId,
        remainingDefaultAdminRules: input.remainingDefaultAdminRules,
        remainingActiveAdminSigners: input.remainingActiveAdminSigners,
      });
      const authEntry = buildUnsignedRemoveContextRuleAuthEntry({
        smartAccountAddress: input.account.address,
        contextRuleId: input.contextRuleId,
        nonce,
        signatureExpirationLedger: expirationLedger,
      });
      const digest = computePreimageV1AuthDigest({
        networkPassphrase: net.networkPassphrase,
        authEntry,
        expirationLedger,
        contextRuleIds,
      });

      return {
        smartAccountAddress: input.account.address,
        network: input.account.network,
        functionName: 'remove_context_rule',
        contextRuleId: input.contextRuleId,
        hostFunctionXdrBase64: hostFunction.toXdr('base64'),
        authEntryXdrBase64: authEntry.toXdr('base64'),
        authDigestPreimageXdrBase64: digest.preimageXdrBase64,
        signaturePayloadHex: digest.signaturePayloadHex,
        authDigestHex: digest.authDigestHex,
        authDigestBase64Url: digest.authDigestBase64Url,
        expirationLedger,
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

      const envelope = parsePreparedEnvelope(input.prepared.unsignedPayload);
      let estimatedStroops = 145_000n;
      const warnings: string[] = [];

      if (mode === 'rpc') {
        const net = getNetworkConfig(input.prepared.intent.network);
        const rpcUrl = resolveRpcUrl(input.prepared.intent.network, config);

        if (envelope) {
          const func = xdr.HostFunction.fromXdr(envelope.hostFunctionXdr, 'base64');
          const simTx = new TransactionBuilder(createReadOnlyDummyAccount(), {
            fee: BASE_FEE,
            networkPassphrase: net.networkPassphrase,
          })
            .addOperation(Operation.invokeHostFunction({ func, auth: [] }))
            .setTimeout(30)
            .build();

          const sim = await callSorobanJsonRpc<SorobanSimulateRpcResult>(
            fetchImpl,
            rpcUrl,
            'simulateTransaction',
            { transaction: simTx.toXdr() }
          );
          if (sim.error) {
            return {
              ok: false,
              intentHash: input.prepared.intentHash,
              estimatedFeeStroopsOrWei: '0',
              sponsorAbsorbsGas: true,
              expectedBalanceDeltaMinor: '0',
              warnings,
              error: `Soroban simulation failed: ${sim.error}`,
              simulatedAt: nowFn().toISOString(),
            };
          }
          if (sim.minResourceFee) {
            estimatedStroops = BigInt(sim.minResourceFee);
          }
        } else {
          try {
            await callSorobanJsonRpc<Record<string, unknown>>(fetchImpl, rpcUrl, 'getHealth');
          } catch (err) {
            warnings.push(
              err instanceof Error ? err.message : 'Soroban RPC health probe unavailable'
            );
          }
        }
      }

      if (estimatedStroops > MAX_RESOURCE_FEE_STROOPS) {
        return {
          ok: false,
          intentHash: input.prepared.intentHash,
          estimatedFeeStroopsOrWei: estimatedStroops.toString(),
          sponsorAbsorbsGas: true,
          expectedBalanceDeltaMinor: '0',
          warnings,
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
        warnings,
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

      const envelope = parsePreparedEnvelope(input.prepared.unsignedPayload);
      let signedAuthXdrs: string[] = envelope ? [envelope.authEntryXdr] : [];

      if (input.authorization.method === 'passkey_webauthn') {
        const registered = passkeysByAccount.get(input.prepared.intent.walletAddress);
        if (!registered) {
          throw new Error('Passkey credential not registered for target Stellar smart account.');
        }

        const verified = await verifyPasskeyAssertionForIntent({
          proof: input.authorization.proof,
          expectedIntentHash: input.prepared.intentHash,
          ...(envelope ? { expectedChallengeBase64Url: envelope.authDigestBase64Url } : {}),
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

        if (envelope) {
          const publicKeyUncompressed65 =
            uncompressedPubKeysByAccount.get(input.prepared.intent.walletAddress) ??
            (await spkiBase64UrlToUncompressedP256(registered.publicKeySpkiBase64Url));
          const signed = attachWebAuthnSignatureToAuthEntry({
            authEntry: envelope.authEntryXdr,
            webAuthnVerifier: envelope.verifierContract,
            publicKeyUncompressed65,
            credentialIdBytes: credentialIdToBytes(registered.credentialId),
            expirationLedger: envelope.expirationLedger,
            contextRuleIds: envelope.contextRuleIds,
            authenticatorData: base64UrlToBytes(
              input.authorization.proof.authenticatorDataBase64Url
            ),
            clientDataJSON: base64UrlToBytes(input.authorization.proof.clientDataJSONBase64Url),
            signature: base64UrlToBytes(input.authorization.proof.signatureBase64Url),
          });
          signedAuthXdrs = [signed.signedAuthEntryXdrBase64];
        }
      }

      const net = getNetworkConfig(input.prepared.intent.network);
      let txHash: string;
      let ledger: number | undefined;

      if (config.relayerProxy) {
        const estimatedFee = BigInt(input.simulation.estimatedFeeStroopsOrWei);
        const relayed = await config.relayerProxy.submitSorobanAuth({
          network: input.prepared.intent.network as StellarNetwork,
          contractAddress: input.prepared.intent.walletAddress,
          intentHash: input.prepared.intentHash,
          unsignedPayload: input.prepared.unsignedPayload,
          authMethod: input.authorization.method,
          funcXdr: envelope?.hostFunctionXdr,
          authXdrs: signedAuthXdrs,
          estimatedResourceFeeStroops: estimatedFee,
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
