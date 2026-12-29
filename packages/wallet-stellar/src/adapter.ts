import {
  Account,
  Address,
  authorizeEntry,
  BASE_FEE,
  Keypair,
  MuxedAccount,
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
  type SubmittedTransactionResult,
  type SupportedWalletNetwork,
  type TransactionStatusResult,
  verifyIntentIntegrity,
  verifyPasskeyAssertionForIntent,
  type WalletAccountRecord,
  type WalletAdapter,
} from '@stellar-whatsapp/wallet-core';
import {
  ALLOWED_SAC_ASSETS,
  assertAdminRuleSurvival,
  assertApprovedAccountWasmHash,
  assertSafeSessionRuleRemoval,
  findPinnedStellarYieldVault,
  STELLAR_LEDGERS_PER_DAY,
  STELLAR_PINNED_CONTRACTS,
  STELLAR_USDC_DECIMALS,
  type StellarNetwork,
  type StellarYieldVaultAction,
} from './constants';
import { callSorobanJsonRpc, type StellarFetch } from './stellar-rpc';
import type { BeforeStellarBroadcast, StellarRelayerProxy } from './relayer-proxy';
import {
  buildStellarExchangeAuthEntry,
  type StellarExchange,
  stellarExchangeCall,
} from './exchange';
import {
  bytesToHex,
  maxResourceFeeStroops,
  type RelayerSubmissionResult,
  stellarSubmissionReceipt,
  stellarTransactionHash,
} from './submission';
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
  passkeyRuleIds,
  type SmartAccountSignerInput,
  spkiBase64UrlToUncompressedP256,
} from './soroban-xdr';

export type { StellarFetch } from './stellar-rpc';
export type { StellarRelayerProxy } from './relayer-proxy';

export interface StellarWalletAdapterConfig {
  readonly testnetRpcUrl?: string;
  readonly testnetHorizonUrl?: string;
  readonly mainnetRpcUrl?: string;
  readonly mainnetHorizonUrl?: string;
  readonly deployerPublicKey?: string;
  readonly deployerSecret?: string;
  readonly defaultSignatureExpirationLedger?: number;
  readonly relayerProxy?: StellarRelayerProxy;
  readonly fetchImpl?: StellarFetch;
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
  readonly beforeBroadcast?: BeforeStellarBroadcast;
  readonly account: WalletAccountRecord;
  readonly passkey: PasskeyPublicCredential;
}

export interface DeployStellarAccountResult {
  readonly status?: SubmittedTransactionResult['status'];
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
  | 'yield_withdraw'
  | 'currency_exchange';

export type PreparedSorobanStepFunctionName =
  | 'approve'
  | 'deposit_for_burn'
  | 'add_context_rule'
  | 'deposit'
  | 'withdraw'
  | 'submit'
  | 'swap_chained';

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

export interface PrepareExchangeStepInput extends Pick<
  StellarExchange,
  'fromAsset' | 'poolIndex' | 'amountStroops' | 'minimumStroops'
> {
  readonly account: WalletAccountRecord;
  readonly nonce: string;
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
  readonly beforeBroadcast?: BeforeStellarBroadcast;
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
  readonly status: SubmittedTransactionResult['status'];
  readonly explorerUrl: string;
  readonly signedAuthEntryXdrBase64: string;
  readonly signCount?: number;
  readonly submittedAt: string;
}

export interface StellarWalletAdapter extends WalletAdapter {
  submitTransaction(
    input: Parameters<WalletAdapter['submitTransaction']>[0] & {
      readonly beforeBroadcast?: BeforeStellarBroadcast;
    }
  ): Promise<SubmittedTransactionResult>;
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
  prepareExchangeStep(input: PrepareExchangeStepInput): Promise<PreparedSorobanStep>;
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

interface SorobanSimulateRpcResult {
  readonly error?: string;
  readonly minResourceFee?: string;
  readonly restorePreamble?: unknown;
  readonly latestLedger?: number;
  readonly results?: ReadonlyArray<{ readonly xdr?: string; readonly auth?: readonly string[] }>;
}

const READ_ONLY_DUMMY_PUBLIC_KEY = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

function createReadOnlyDummyAccount(): Account {
  return new Account(READ_ONLY_DUMMY_PUBLIC_KEY, '0');
}
const SIGNATURE_EXPIRATION_LEDGER_WINDOW = 720;
const ARC_CCTP_DESTINATION_DOMAIN = 26;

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

function stellarBalance(asset: AssetBalance['asset'], amount: bigint): AssetBalance {
  const displayAmountCents = asset === 'XLM' ? 0 : Number(amount / 100_000n);
  if (!Number.isSafeInteger(displayAmountCents)) throw new Error('Invalid Stellar balance amount.');
  return {
    asset,
    decimals: STELLAR_USDC_DECIMALS,
    rawAmount: amount.toString(),
    displayCurrency: asset === 'EURC' ? 'EUR' : 'USD',
    displayAmountCents,
  };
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

function assertEncodedMemo({ recipientAddress, recipientMemo }: CanonicalTransferIntent) {
  if (recipientMemo === undefined) return;
  if (
    !StrKey.isValidMed25519PublicKey(recipientAddress) ||
    MuxedAccount.fromAddress(recipientAddress, '0').id() !== recipientMemo
  ) {
    throw new Error(
      'STELLAR_MEMO_UNSUPPORTED: Soroban transfers require a destination that already encodes the memo ID.'
    );
  }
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

function transferEnvelope(
  intent: CanonicalTransferIntent,
  intentHash: string,
  expirationLedger: number,
  accountWasmHash: string
): PreparedSorobanEnvelope {
  assertApprovedAccountWasmHash(accountWasmHash);
  if (intent.network !== 'stellar-testnet' && intent.network !== 'stellar-mainnet')
    throw new Error('NETWORK_MISMATCH');
  assertEncodedMemo(intent);
  const net = getNetworkConfig(intent.network);
  const token = ALLOWED_SAC_ASSETS[intent.network][intent.asset];
  if (!token?.contractId) throw new Error('Unsupported Stellar transfer asset.');

  const authNonce = deriveSorobanAuthNonce(intent.nonce);
  const contextRuleIds = [0] as const;

  const hostFunction = buildUsdcSacTransferHostFunction({
    tokenContract: token.contractId,
    fromAddress: intent.walletAddress,
    toAddress: intent.recipientAddress,
    amountStroops: intent.amountMinor,
  });
  const authEntry = buildUnsignedTransferAuthEntry({
    smartAccountAddress: intent.walletAddress,
    tokenContract: token.contractId,
    toAddress: intent.recipientAddress,
    amountStroops: intent.amountMinor,
    nonce: authNonce,
    signatureExpirationLedger: expirationLedger,
  });
  const digest = computePreimageV1AuthDigest({
    networkPassphrase: net.networkPassphrase,
    authEntry,
    expirationLedger,
    contextRuleIds,
  });

  return {
    scheme: 'preimage-v1',
    networkPassphrase: net.networkPassphrase,
    smartAccount: intent.walletAddress,
    accountWasmHash: accountWasmHash,
    verifierContract: net.webAuthnVerifier,
    sacContract: token.contractId,
    functionName: 'transfer',
    args: {
      from: intent.walletAddress,
      to: intent.recipientAddress,
      amountStroops: intent.amountMinor,
      muxedMemoId: intent.recipientMemo ?? null,
    },
    intentHash,
    nonce: intent.nonce,
    authNonce: authNonce.toString(),
    expiresAt: intent.expiresAt,
    expirationLedger,
    contextRuleIds,
    hostFunctionXdr: hostFunction.toXdr('base64'),
    authEntryXdr: authEntry.toXdr('base64'),
    authDigestPreimageXdr: digest.preimageXdrBase64,
    signaturePayloadHex: digest.signaturePayloadHex,
    authDigestHex: digest.authDigestHex,
    authDigestBase64Url: digest.authDigestBase64Url,
  };
}

export function verifiedStellarTransfer(prepared: PreparedTransaction) {
  const envelope = parsePreparedEnvelope(prepared.unsignedPayload);
  if (!envelope || prepared.payloadEncoding !== 'soroban-auth-xdr') return null;
  try {
    const expected = transferEnvelope(
      prepared.intent,
      prepared.intentHash,
      envelope.expirationLedger,
      envelope.accountWasmHash
    );
    if (
      expected.authEntryXdr !== envelope.authEntryXdr ||
      expected.hostFunctionXdr !== envelope.hostFunctionXdr ||
      expected.verifierContract !== envelope.verifierContract ||
      expected.smartAccount !== envelope.smartAccount ||
      expected.intentHash !== envelope.intentHash ||
      expected.networkPassphrase !== envelope.networkPassphrase ||
      expected.authDigestBase64Url !== envelope.authDigestBase64Url ||
      expected.authDigestHex !== envelope.authDigestHex ||
      expected.authDigestPreimageXdr !== envelope.authDigestPreimageXdr
    )
      return null;
    return expected;
  } catch {
    return null;
  }
}

export function createStellarWalletAdapter(
  config: StellarWalletAdapterConfig = {}
): StellarWalletAdapter {
  const fetchImpl: StellarFetch =
    config.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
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

  const passkeysByAccount = new Map<string, PasskeyPublicCredential>();
  const uncompressedPubKeysByAccount = new Map<string, Uint8Array>();
  const deploymentArtifactsByAccount = new Map<string, CreateSmartAccountArtifact>();
  const submittedStatuses = new Map<string, TransactionStatusResult>();

  async function resolveExpirationLedger(network: StellarNetwork): Promise<number> {
    if (config.defaultSignatureExpirationLedger !== undefined) {
      return config.defaultSignatureExpirationLedger;
    }
    const rpcUrl = resolveRpcUrl(network, config);
    const latest = await callSorobanJsonRpc<{ readonly sequence?: number }>(
      fetchImpl,
      rpcUrl,
      'getLatestLedger'
    );
    if (typeof latest.sequence !== 'number' || !Number.isInteger(latest.sequence)) {
      throw new Error('Soroban RPC "getLatestLedger" returned an invalid sequence.');
    }
    return latest.sequence + SIGNATURE_EXPIRATION_LEDGER_WINDOW;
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

  async function simulateInvocation(
    network: StellarNetwork,
    funcXdr: string,
    authXdrs: readonly string[],
    expirationLedger?: number
  ) {
    const net = getNetworkConfig(network);
    const func = xdr.HostFunction.fromXdr(funcXdr, 'base64');
    const tx = new TransactionBuilder(createReadOnlyDummyAccount(), {
      fee: BASE_FEE,
      networkPassphrase: net.networkPassphrase,
    })
      .addOperation(
        Operation.invokeHostFunction({
          func,
          auth: authXdrs.map((value) => xdr.SorobanAuthorizationEntry.fromXdr(value, 'base64')),
        })
      )
      .setTimeout(30)
      .build();
    const result = await callSorobanJsonRpc<SorobanSimulateRpcResult>(
      fetchImpl,
      resolveRpcUrl(network, config),
      'simulateTransaction',
      { transaction: tx.toXdr(), authMode: authXdrs.length ? 'enforce' : 'record' }
    );
    const value = result.results?.[0]?.xdr;
    if (
      result.error !== undefined ||
      result.restorePreamble ||
      (expirationLedger !== undefined &&
        result.latestLedger !== undefined &&
        result.latestLedger >= expirationLedger)
    )
      throw new Error('SOROBAN_SIMULATION_REJECTED');
    if (
      !result.latestLedger ||
      !Number.isSafeInteger(result.latestLedger) ||
      result.latestLedger < 1 ||
      typeof result.minResourceFee !== 'string' ||
      !/^\d{1,20}$/.test(result.minResourceFee) ||
      !Array.isArray(result.results) ||
      result.results.length !== 1 ||
      !value ||
      xdr.ScVal.fromXdr(value, 'base64').toXdr('base64') !== value
    )
      throw new Error('SOROBAN_SIMULATION_UNAVAILABLE');
    const fee = BigInt(result.minResourceFee);
    if (fee > maxResourceFeeStroops(func)) throw new Error('SOROBAN_SIMULATION_REJECTED');
    return fee;
  }

  async function simulateSacBalance(
    network: StellarNetwork,
    sacContract: string,
    ownerAddress: string
  ): Promise<bigint | null> {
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
    if (!resultXdr) return null;
    const value = xdr.ScVal.fromXdr(resultXdr, 'base64');
    if (value.type !== 'scvI128') throw new Error('Invalid SAC balance type.');
    const balance = scValToNative(value);
    if (typeof balance !== 'bigint' || balance < 0n) throw new Error('Invalid SAC balance.');
    return balance;
  }

  function rememberReceipt(
    network: SupportedWalletNetwork,
    relay: RelayerSubmissionResult,
    submittedAt: string
  ) {
    const receipt = stellarSubmissionReceipt(relay);
    const { status, txHash, ledger } = receipt;
    if (status !== 'submitted') {
      submittedStatuses.set(network + ':' + txHash, {
        txHash,
        network,
        status,
        ledgerOrBlock: ledger,
        ...(status === 'confirmed' ? { confirmedAt: submittedAt } : {}),
      });
    }
    return receipt;
  }

  async function inspectContractInstance(
    input: InspectContractInstanceInput
  ): Promise<ContractInstanceInspectionResult> {
    if (StrKey.isValidMuxedContract(input.contractAddress)) {
      throw new Error('SECURITY_BLOCK: CAP-84 muxed contract addresses are rejected.');
    }
    if (!StrKey.isValidContract(input.contractAddress)) {
      throw new Error('Invalid contractAddress: expected a C... Soroban contract.');
    }
    const ledgerKey = xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: Address.fromString(input.contractAddress).toScAddress(),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.persistent,
      })
    );
    const result = await callSorobanJsonRpc<{
      readonly entries?: ReadonlyArray<{ readonly xdr?: string }> | null;
    }>(fetchImpl, resolveRpcUrl(input.network, config), 'getLedgerEntries', {
      keys: [ledgerKey.toXdr('base64')],
    });
    if (!result.entries?.length) {
      return { deployed: false, isApprovedOzV080: false, isKnownVulnerable: false };
    }
    let entry: xdr.LedgerEntryData;
    try {
      entry = xdr.LedgerEntryData.fromXdr(result.entries[0]?.xdr ?? '', 'base64');
    } catch {
      throw new Error('Invalid Stellar contract instance XDR.');
    }
    if (
      result.entries.length !== 1 ||
      entry.type !== 'contractData' ||
      Address.fromScAddress(entry.contractData.contract).toString() !== input.contractAddress ||
      entry.contractData.key.type !== 'scvLedgerKeyContractInstance' ||
      entry.contractData.val.type !== 'scvContractInstance'
    ) {
      throw new Error('Mismatched Stellar contract instance.');
    }
    const executable = entry.contractData.val.instance.executable;
    const wasmHash =
      executable.type === 'contractExecutableWasm'
        ? bytesToHex(executable.wasmHash.toBytes())
        : undefined;
    return {
      deployed: true,
      wasmHash,
      isApprovedOzV080: wasmHash === STELLAR_PINNED_CONTRACTS.accountWasmHashV080,
      isKnownVulnerable: STELLAR_PINNED_CONTRACTS.rejectedVulnerableWasmHashes.some(
        (hash) => hash === wasmHash
      ),
    };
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

      if (!config.relayerProxy) {
        return { deployed: false };
      }

      if (!config.relayerProxy.submitHostFunction) {
        throw new Error(
          'Relayer proxy does not implement submitHostFunction required for CreateContractV2 deployment.'
        );
      }

      const existing = await inspectContractInstance({
        network: input.account.network,
        contractAddress: artifact.contractAddress,
      });
      if (existing.deployed) {
        assertApprovedAccountWasmHash(existing.wasmHash ?? '');
        return { deployed: true, alreadyDeployed: true, status: 'confirmed' };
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

      const relayed = await config.relayerProxy.submitHostFunction({
        beforeBroadcast: input.beforeBroadcast,
        network: input.account.network,
        funcXdr: artifact.hostFunctionXdrBase64,
        authXdrs,
        estimatedResourceFeeStroops: await simulateInvocation(
          input.account.network,
          artifact.hostFunctionXdrBase64,
          authXdrs
        ),
        allowedSmartAccountAddress: artifact.contractAddress,
      });
      const { status, txHash, ledger } = rememberReceipt(
        input.account.network,
        relayed,
        nowFn().toISOString()
      );
      return {
        deployed: status === 'confirmed',
        status,
        txHash,
        ledger,
        alreadyDeployed: false,
      };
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
        recoveryGuardianIds: [],
        deployed: false,
        createdAt: nowFn().toISOString(),
      };
    },

    async getBalances(input) {
      const { address, network } = input.account;
      if (network !== 'stellar-testnet' && network !== 'stellar-mainnet') {
        throw new Error('Unsupported Stellar balance network.');
      }
      const tokens = ALLOWED_SAC_ASSETS[network];
      const stablecoins = [tokens.USDC, tokens.EURC];
      if (address.startsWith('C')) {
        const balances = await Promise.all(
          stablecoins.map(async ({ asset, contractId }) => {
            const amount = await simulateSacBalance(network, contractId, address);
            if (amount === null) throw new Error('Incomplete Stellar balance result.');
            return stellarBalance(asset, amount);
          })
        );
        if (input.includeXlm) {
          const xlm = await simulateSacBalance(network, tokens.XLM.contractId, address);
          if (xlm !== null && xlm > 0n) balances.push(stellarBalance('XLM', xlm));
        }
        return balances;
      }
      if (!address.startsWith('G')) return [];
      const net = getNetworkConfig(network);
      const horizon =
        network === 'stellar-testnet'
          ? (config.testnetHorizonUrl ?? net.horizonUrl)
          : (config.mainnetHorizonUrl ?? net.horizonUrl);
      const response = await fetchImpl(horizon + '/accounts/' + address, {
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) return [];
      const account = (await response.json()) as {
        balances?: Array<{
          asset_type?: string;
          asset_code?: string;
          asset_issuer?: string;
          balance?: string;
        }>;
      };
      const balances: AssetBalance[] = [];
      const assets = input.includeXlm ? [...stablecoins, tokens.XLM] : stablecoins;
      for (const token of assets) {
        const line = account.balances?.find((item) =>
          token.native
            ? item.asset_type === 'native'
            : item.asset_code === token.asset && item.asset_issuer === token.issuer
        );
        if (!line) continue;
        if (typeof line.balance !== 'string' || !/^\d+(?:\.\d{1,7})?$/.test(line.balance)) {
          throw new Error('Invalid Stellar balance amount.');
        }
        const [whole, fraction = ''] = line.balance.split('.');
        const amount = BigInt(whole + fraction.padEnd(7, '0'));
        if (!token.native || amount > 0n) balances.push(stellarBalance(token.asset, amount));
      }
      return balances;
    },

    async prepareTransaction(input) {
      assertNoRawPrivateKeys(input.intent);
      assertEncodedMemo(input.intent);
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

      if (
        input.account.family !== 'stellar' ||
        input.account.network !== input.intent.network ||
        input.account.customerId !== input.intent.customerId ||
        input.account.address !== input.intent.walletAddress
      ) {
        throw new Error('Stellar account does not match the transfer intent.');
      }
      const intentHash = await computeIntentHash(input.intent);
      const expirationLedger = await resolveExpirationLedger(input.intent.network);
      const sorobanAuthEnvelope = transferEnvelope(
        input.intent,
        intentHash,
        expirationLedger,
        input.account.codeHashOrWasmHash
      );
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

    async prepareExchangeStep(input) {
      const { account, nonce, fromAsset, poolIndex, amountStroops, minimumStroops } = input;
      assertApprovedAccountWasmHash(account.codeHashOrWasmHash);
      const { network, address: owner } = account;
      if (network !== 'stellar-testnet' && network !== 'stellar-mainnet')
        throw new Error(`Unsupported Stellar network "${network}".`);
      const net = getNetworkConfig(network);
      const exchange = { network, owner, fromAsset, poolIndex, amountStroops, minimumStroops };
      const call = stellarExchangeCall(exchange);
      const expirationLedger = input.expirationLedger ?? (await resolveExpirationLedger(network));
      const authNonce = deriveSorobanAuthNonce(nonce);
      const authEntry = buildStellarExchangeAuthEntry(exchange, {
        nonce: authNonce,
        signatureExpirationLedger: expirationLedger,
      });
      const contextRuleIds = passkeyRuleIds(authEntry);
      const digest = computePreimageV1AuthDigest({
        networkPassphrase: net.networkPassphrase,
        authEntry,
        expirationLedger,
        contextRuleIds,
      });
      const args = {
        fromAsset,
        poolIndex,
        amountStroops: amountStroops.toString(),
        minimumStroops: minimumStroops.toString(),
      };
      const kind = 'currency_exchange';
      return {
        kind,
        scheme: 'preimage-v1',
        networkPassphrase: net.networkPassphrase,
        smartAccount: owner,
        accountWasmHash: account.codeHashOrWasmHash,
        verifierContract: net.webAuthnVerifier,
        contractAddress: Address.fromScAddress(call.contractAddress).toString(),
        sacContract: ALLOWED_SAC_ASSETS[network][fromAsset].contractId,
        functionName: 'swap_chained',
        args,
        intentHash: await computeStepIntentHash({ kind, network, owner, ...args, nonce }),
        nonce,
        authNonce: authNonce.toString(),
        expiresAt: input.expiresAt ?? new Date(nowFn().getTime() + 5 * 60 * 1000).toISOString(),
        expirationLedger,
        contextRuleIds,
        hostFunctionXdr: xdr.HostFunction.hostFunctionTypeInvokeContract(call).toXdr('base64'),
        authEntryXdr: authEntry.toXdr('base64'),
        authDigestPreimageXdr: digest.preimageXdrBase64,
        signaturePayloadHex: digest.signaturePayloadHex,
        authDigestHex: digest.authDigestHex,
        authDigestBase64Url: digest.authDigestBase64Url,
      };
    },

    inspectContractInstance,

    async submitSignedSorobanStep(input) {
      assertNoRawPrivateKeys(input);
      if (input.step.kind === 'add_guardian_rule') throw new Error('RECOVERY_UNAVAILABLE');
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
        expectedCredentialId: input.passkey.credentialId,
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

      if (
        input.estimatedResourceFeeStroops !== undefined &&
        (!/^\d+$/.test(input.estimatedResourceFeeStroops) ||
          BigInt(input.estimatedResourceFeeStroops) >
            maxResourceFeeStroops(xdr.HostFunction.fromXdr(input.step.hostFunctionXdr, 'base64')))
      ) {
        throw new Error('Estimated Soroban resource fee exceeds relayer safety ceiling.');
      }
      const net = getNetworkConfig(input.network);
      if (!config.relayerProxy) {
        throw new Error(
          'STELLAR_RELAYER_NOT_CONFIGURED: Configure an OpenZeppelin Channels or Soroban RPC relayer proxy to broadcast Stellar transactions.'
        );
      }

      const estimatedFee = await simulateInvocation(
        input.network,
        input.step.hostFunctionXdr,
        [signed.signedAuthEntryXdrBase64],
        input.step.expirationLedger
      );
      let relayed: RelayerSubmissionResult;
      if (config.relayerProxy.submitHostFunction) {
        relayed = await config.relayerProxy.submitHostFunction({
          beforeBroadcast: input.beforeBroadcast,
          network: input.network,
          funcXdr: input.step.hostFunctionXdr,
          authXdrs: [signed.signedAuthEntryXdrBase64],
          estimatedResourceFeeStroops: estimatedFee,
          allowedSmartAccountAddress: input.accountAddress,
          allowCctpContracts: true,
        });
      } else {
        relayed = await config.relayerProxy.submitSorobanAuth({
          beforeBroadcast: input.beforeBroadcast,
          network: input.network,
          contractAddress: input.accountAddress,
          intentHash: input.intentHash,
          unsignedPayload: JSON.stringify(input.step),
          authMethod: 'passkey_webauthn',
          funcXdr: input.step.hostFunctionXdr,
          authXdrs: [signed.signedAuthEntryXdrBase64],
          estimatedResourceFeeStroops: estimatedFee,
        });
      }

      const nowIso = nowFn().toISOString();
      const { status, txHash, ledger } = rememberReceipt(input.network, relayed, nowIso);
      return {
        kind: input.step.kind,
        network: input.network,
        accountAddress: input.accountAddress,
        intentHash: input.intentHash,
        txHash,
        ledger,
        status,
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

    async simulateTransaction({ prepared }) {
      const { intent, intentHash, unsignedPayload } = prepared;
      const result = {
        intentHash,
        sponsorAbsorbsGas: true,
        warnings: [],
        simulatedAt: nowFn().toISOString(),
      };
      const failure = (error: string) => ({
        ...result,
        ok: false,
        error,
        estimatedFeeStroopsOrWei: '0',
        expectedBalanceDeltaMinor: '0',
      });
      if (!(await verifyIntentIntegrity(intent, intentHash)))
        return failure('INTENT_HASH_MISMATCH: intent payload was altered after preparation.');
      if (intent.network !== 'stellar-testnet' && intent.network !== 'stellar-mainnet')
        return failure('NETWORK_MISMATCH');
      if (intent.actionKind === 'manage_signers' || intent.actionKind === 'initiate_recovery')
        return failure('RECOVERY_UNAVAILABLE');
      const permission = intent.actionKind === 'update_spending_policy';
      if (BigInt(intent.amountMinor) <= 0n && !permission)
        return failure('Transfer amount must be positive.');
      try {
        const parsed = JSON.parse(unsignedPayload);
        const isBundle =
          parsed?.scheme === 'cctp-v2-stellar-bundle' || parsed?.scheme === 'soroban-action-bundle';
        const bundle = isBundle && Array.isArray(parsed.steps) ? parsed.steps : null;
        if (
          isBundle &&
          ![
            'update_spending_policy',
            'cross_chain_cctp_rebalance',
            'yield_deposit',
            'yield_withdraw',
            'currency_exchange',
          ].includes(intent.actionKind)
        )
          return failure('INVALID_SOROBAN_INVOCATION');
        const invocation = bundle
          ? parsePreparedEnvelope(JSON.stringify(bundle[0]))
          : verifiedStellarTransfer(prepared);
        if (
          !invocation ||
          invocation.smartAccount !== intent.walletAddress ||
          invocation.intentHash !== intentHash ||
          invocation.networkPassphrase !== getNetworkConfig(intent.network).networkPassphrase
        )
          return failure('INVALID_SOROBAN_INVOCATION');
        const fee = await simulateInvocation(
          intent.network,
          invocation.hostFunctionXdr,
          [],
          invocation.expirationLedger
        );
        const staged = bundle && bundle.length > 1;
        const credit = intent.actionKind === 'yield_withdraw';
        return {
          ...result,
          ok: true,
          coverage: staged ? 'first_step' : 'transaction',
          estimatedFeeStroopsOrWei: fee.toString(),
          expectedBalanceDeltaMinor:
            permission || staged ? '0' : credit ? intent.amountMinor : '-' + intent.amountMinor,
        };
      } catch (error) {
        if (error instanceof SyntaxError) return failure('INVALID_SOROBAN_INVOCATION');
        return failure(
          error instanceof Error && error.message === 'SOROBAN_SIMULATION_REJECTED'
            ? error.message
            : 'SOROBAN_SIMULATION_UNAVAILABLE'
        );
      }
    },

    async submitTransaction(input) {
      assertEncodedMemo(input.prepared.intent);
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

      const envelope = verifiedStellarTransfer(input.prepared);
      if (!envelope) throw new Error('STELLAR_TRANSFER_MISMATCH');
      const net = getNetworkConfig(input.prepared.intent.network);
      if (!config.relayerProxy) {
        throw new Error(
          'STELLAR_RELAYER_NOT_CONFIGURED: Configure an OpenZeppelin Channels or Soroban RPC relayer proxy to broadcast Stellar transactions.'
        );
      }

      if (input.authorization.method !== 'passkey_webauthn') throw new Error('PASSKEY_REQUIRED');
      const registered = passkeysByAccount.get(input.prepared.intent.walletAddress);
      if (!registered) {
        throw new Error('Passkey credential not registered for target Stellar smart account.');
      }

      const verified = await verifyPasskeyAssertionForIntent({
        proof: input.authorization.proof,
        expectedIntentHash: input.prepared.intentHash,
        expectedChallengeBase64Url: envelope.authDigestBase64Url,
        expectedCredentialId: registered.credentialId,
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
        authenticatorData: base64UrlToBytes(input.authorization.proof.authenticatorDataBase64Url),
        clientDataJSON: base64UrlToBytes(input.authorization.proof.clientDataJSONBase64Url),
        signature: base64UrlToBytes(input.authorization.proof.signatureBase64Url),
      });
      const signedAuthXdrs = [signed.signedAuthEntryXdrBase64];
      const transfer = input.prepared.intent;
      if (transfer.network !== 'stellar-mainnet' && transfer.network !== 'stellar-testnet')
        throw new Error('NETWORK_MISMATCH');
      const estimatedFee = await simulateInvocation(
        transfer.network,
        envelope.hostFunctionXdr,
        signedAuthXdrs,
        envelope.expirationLedger
      );
      const relayed = await config.relayerProxy.submitSorobanAuth({
        beforeBroadcast: input.beforeBroadcast,
        network: input.prepared.intent.network as StellarNetwork,
        contractAddress: input.prepared.intent.walletAddress,
        intentHash: input.prepared.intentHash,
        unsignedPayload: input.prepared.unsignedPayload,
        authMethod: input.authorization.method,
        funcXdr: envelope.hostFunctionXdr,
        authXdrs: signedAuthXdrs,
        estimatedResourceFeeStroops: estimatedFee,
      });
      const nowIso = nowFn().toISOString();
      const { status, txHash, ledger } = rememberReceipt(
        input.prepared.intent.network,
        relayed,
        nowIso
      );
      const result: SubmittedTransactionResult = {
        intentId: input.prepared.intent.intentId,
        intentHash: input.prepared.intentHash,
        network: input.prepared.intent.network,
        txHash,
        ledgerOrBlock: ledger,
        status,
        explorerUrl: `${net.explorerTxBaseUrl}${txHash}`,
        submittedAt: nowIso,
      };
      return result;
    },

    async getTransactionStatus(input) {
      const txHash = stellarTransactionHash(input.txHash);
      const local = submittedStatuses.get(input.network + ':' + txHash);
      if (local) return local;
      const net = getNetworkConfig(input.network);
      const horizon =
        input.network === 'stellar-testnet'
          ? (config.testnetHorizonUrl ?? net.horizonUrl)
          : (config.mainnetHorizonUrl ?? net.horizonUrl);
      const res = await fetchImpl(`${horizon}/transactions/${txHash}`, {
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) {
        const tx = (await res.json()) as {
          hash?: string;
          successful?: boolean;
          ledger?: number;
          created_at?: string;
        };
        if (
          stellarTransactionHash(tx.hash) !== txHash ||
          typeof tx.successful !== 'boolean' ||
          !Number.isSafeInteger(tx.ledger) ||
          (tx.ledger ?? 0) <= 0
        ) {
          throw new Error('Invalid Stellar transaction receipt.');
        }
        return {
          txHash,
          network: input.network,
          status: tx.successful ? 'confirmed' : 'failed',
          ledgerOrBlock: tx.ledger,
          ...(tx.successful ? { confirmedAt: tx.created_at } : {}),
        };
      }
      if (res.status !== 404) {
        throw new Error('Stellar transaction lookup failed with HTTP ' + res.status + '.');
      }
      return {
        txHash,
        network: input.network,
        status: 'pending',
      };
    },
  };
}
