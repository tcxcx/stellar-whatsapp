import {
  Account,
  Address,
  hash,
  MuxedAccount,
  nativeToScVal,
  StrKey,
  xdr,
} from '@stellar/stellar-sdk';
import {
  base64UrlToBytes,
  bytesToBase64Url,
  normalizeEcdsaP256SignatureToRaw,
} from '@stellar-whatsapp/wallet-core';
import {
  computeEntryAuthDigest,
  createDelegatedSigner,
  createEd25519Signer,
  createWebAuthnSigner,
  signerToScVal,
} from 'smart-account-kit';
import {
  assertAdminRuleSurvival,
  assertApprovedAccountWasmHash,
  assertSafeSessionRuleRemoval,
  BLEND_V2_REQUEST_TYPE,
  findPinnedStellarYieldVault,
  getStellarNetworkContracts,
  STELLAR_LEDGERS_PER_DAY,
  STELLAR_PINNED_CONTRACTS,
  type StellarNetwork,
  type StellarYieldVaultAction,
} from './constants';

const SECP256R1_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const SECP256R1_HALF_ORDER = SECP256R1_ORDER >> 1n;
const UNCOMPRESSED_P256_LENGTH = 65;
const UNCOMPRESSED_P256_PREFIX = 0x04;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const EVM_ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/;

export interface CreateSmartAccountArtifact {
  readonly contractAddress: string;
  readonly saltHex: string;
  readonly wasmHash: string;
  readonly deployerPublicKey: string;
  readonly webAuthnVerifier: string;
  readonly publicKeyUncompressedHex: string;
  readonly credentialIdHex: string;
  readonly keyDataHex: string;
  readonly hostFunction: xdr.HostFunction;
  readonly hostFunctionXdrBase64: string;
}

export interface BuildCreateContractV2Input {
  readonly credentialId: string | Uint8Array;
  readonly publicKeyUncompressed65: Uint8Array;
  readonly deployerPublicKey?: string;
  readonly networkPassphrase: string;
  readonly webAuthnVerifier: string;
  readonly wasmHash?: string;
  readonly policies?: ReadonlyMap<string, xdr.ScVal>;
  readonly remainingDefaultAdminRules?: number;
  readonly remainingActiveAdminSigners?: number;
}

export interface BuildUsdcSacTransferInput {
  readonly tokenContract: string;
  readonly fromAddress: string;
  readonly toAddress: string;
  readonly amountStroops: bigint | string;
}

export interface BuildUsdcSacApproveInput {
  readonly tokenContract: string;
  readonly fromAddress: string;
  readonly spenderAddress: string;
  readonly amountStroops: bigint | string;
  readonly expirationLedger: number;
}

export interface BuildUnsignedApproveAuthEntryInput {
  readonly smartAccountAddress: string;
  readonly tokenContract: string;
  readonly spenderAddress: string;
  readonly amountStroops: bigint | string;
  readonly expirationLedger: number;
  readonly nonce: bigint | string;
  readonly signatureExpirationLedger: number;
}

export interface BuildCctpDepositForBurnInput {
  readonly network: StellarNetwork;
  readonly tokenMessengerMinterAddress?: string;
  readonly callerAddress: string;
  readonly amountStroops: bigint | string;
  readonly destinationDomain: number;
  readonly mintRecipientEvmAddress: string;
  readonly burnToken?: string;
  readonly destinationCallerBytes32?: Uint8Array;
  readonly maxFeeStroops?: bigint | string;
  readonly minFinalityThreshold?: 1000 | 2000;
}

export interface BuildUnsignedDepositForBurnAuthEntryInput {
  readonly network: StellarNetwork;
  readonly smartAccountAddress: string;
  readonly tokenMessengerMinterAddress?: string;
  readonly amountStroops: bigint | string;
  readonly destinationDomain: number;
  readonly mintRecipientEvmAddress: string;
  readonly burnToken?: string;
  readonly destinationCallerBytes32?: Uint8Array;
  readonly maxFeeStroops?: bigint | string;
  readonly minFinalityThreshold?: 1000 | 2000;
  readonly nonce: bigint | string;
  readonly signatureExpirationLedger: number;
}

export interface BuildRemoveSessionContextRuleInput {
  readonly smartAccountAddress: string;
  readonly contextRuleId: number;
  readonly remainingDefaultAdminRules: number;
  readonly remainingActiveAdminSigners: number;
}

export interface BuildUnsignedTransferAuthEntryInput {
  readonly smartAccountAddress: string;
  readonly tokenContract: string;
  readonly toAddress: string;
  readonly amountStroops: bigint | string;
  readonly nonce: bigint | string;
  readonly signatureExpirationLedger: number;
}

export interface BuildUnsignedRemoveContextRuleAuthEntryInput {
  readonly smartAccountAddress: string;
  readonly contextRuleId: number;
  readonly nonce: bigint | string;
  readonly signatureExpirationLedger: number;
}

export interface PreimageV1AuthDigestResult {
  readonly scheme: 'preimage-v1';
  readonly signaturePayloadHex: string;
  readonly authDigestHex: string;
  readonly authDigestBytes: Uint8Array;
  readonly authDigestBase64Url: string;
  readonly preimageXdrBase64: string;
}

export interface AttachWebAuthnSignatureInput {
  readonly authEntry: xdr.SorobanAuthorizationEntry | string;
  readonly webAuthnVerifier: string;
  readonly publicKeyUncompressed65: Uint8Array;
  readonly credentialIdBytes: Uint8Array;
  readonly expirationLedger: number;
  readonly contextRuleIds: readonly number[];
  readonly authenticatorData: Uint8Array;
  readonly clientDataJSON: Uint8Array;
  readonly signature: Uint8Array;
}

export interface SignedWebAuthnAuthEntryResult {
  readonly signedAuthEntry: xdr.SorobanAuthorizationEntry;
  readonly signedAuthEntryXdrBase64: string;
  readonly lowSSignatureHex: string;
}

export interface BuildCctpForwarderMintAndForwardInput {
  readonly network: StellarNetwork;
  readonly cctpForwarderAddress?: string;
  readonly message: Uint8Array;
  readonly attestation: Uint8Array;
}

export interface BuildCctpReceiveMessageInput {
  readonly network: StellarNetwork;
  readonly messageTransmitterAddress?: string;
  readonly callerAddress: string;
  readonly message: Uint8Array;
  readonly attestation: Uint8Array;
}

export type SmartAccountSignerInput =
  | { readonly kind: 'delegated'; readonly address: string }
  | {
      readonly kind: 'webauthn';
      readonly webAuthnVerifier: string;
      readonly publicKeyUncompressed65: Uint8Array;
      readonly credentialId: string | Uint8Array;
    }
  | {
      readonly kind: 'ed25519';
      readonly ed25519Verifier: string;
      readonly publicKeyBytes32: Uint8Array;
    };

export interface BuildAddSpendingLimitRuleInput {
  readonly network: StellarNetwork;
  readonly smartAccountAddress: string;
  readonly name?: string;
  readonly spendingLimitStroops: bigint | string;
  readonly periodLedgers?: number;
  readonly signers: readonly SmartAccountSignerInput[];
  readonly targetContractAddress?: string;
  readonly validUntilLedger?: number;
  readonly remainingDefaultAdminRules?: number;
  readonly remainingActiveAdminSigners?: number;
}

export interface BuildAddGuardianThresholdRuleInput {
  readonly network: StellarNetwork;
  readonly smartAccountAddress: string;
  readonly name?: string;
  readonly guardianSigners: readonly SmartAccountSignerInput[];
  readonly threshold: number;
  readonly validUntilLedger?: number;
  readonly remainingDefaultAdminRules: number;
  readonly remainingActiveAdminSigners: number;
}

export interface BuildUnsignedAddContextRuleAuthEntryInput {
  readonly smartAccountAddress: string;
  readonly hostFunction: xdr.HostFunction;
  readonly nonce: bigint | string;
  readonly signatureExpirationLedger: number;
}

export interface BuildYieldVaultActionInput {
  readonly network: StellarNetwork;
  readonly vaultAddress: string;
  readonly action: StellarYieldVaultAction;
  readonly fromAddress: string;
  readonly amountStroops: bigint | string;
  readonly minAmountStroops?: bigint | string;
  readonly invest?: boolean;
}

export interface BuildUnsignedYieldVaultAuthEntryInput extends BuildYieldVaultActionInput {
  readonly smartAccountAddress: string;
  readonly nonce: bigint | string;
  readonly signatureExpirationLedger: number;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().toLowerCase();
  if (clean.length === 0 || clean.length % 2 !== 0 || !/^[0-9a-f]+$/.test(clean)) {
    throw new Error(`Invalid hex string "${hex}".`);
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (av !== bv) return av < bv ? -1 : 1;
  }
  return a.length - b.length;
}

function parseI128Stroops(value: bigint | string, label: string): bigint {
  if (typeof value === 'bigint') {
    return value;
  }
  const trimmed = value.trim();
  if (!/^-?\d+$/.test(trimmed)) {
    throw new Error(`Invalid ${label}: expected integer stroops string.`);
  }
  return BigInt(trimmed);
}

function parsePositiveAmountStroops(
  amountStroops: bigint | string,
  label = 'Transfer amountStroops'
): bigint {
  const value = parseI128Stroops(amountStroops, label);
  if (value <= 0n) {
    throw new Error(`${label} must be positive.`);
  }
  return value;
}

function parseNonNegativeAmountStroops(amountStroops: bigint | string, label: string): bigint {
  const value = parseI128Stroops(amountStroops, label);
  if (value < 0n) {
    throw new Error(`${label} must be non-negative.`);
  }
  return value;
}

function assertValidU32(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
    throw new Error(`${label} must be an unsigned 32-bit integer.`);
  }
  return value;
}

function assertNotMuxedContract(address: string, field: string): void {
  if (StrKey.isValidMuxedContract(address)) {
    throw new Error(
      `SECURITY_BLOCK: CAP-84 muxed contract address "${address}" is rejected for ${field}.`
    );
  }
}

function assertContractAddress(address: string, field: string): void {
  assertNotMuxedContract(address, field);
  if (!StrKey.isValidContract(address)) {
    throw new Error(`Invalid ${field}: expected a Soroban contract (C...) address.`);
  }
}

function assertAccountOrContractAddress(address: string, field: string): void {
  assertNotMuxedContract(address, field);
  if (!StrKey.isValidEd25519PublicKey(address) && !StrKey.isValidContract(address)) {
    throw new Error(
      `Invalid ${field}: expected a Stellar account (G...) or contract (C...) address.`
    );
  }
}

function toTransferRecipientScAddress(address: string): xdr.ScAddress {
  assertNotMuxedContract(address, 'toAddress');
  if (
    !StrKey.isValidEd25519PublicKey(address) &&
    !StrKey.isValidContract(address) &&
    !StrKey.isValidMed25519PublicKey(address)
  ) {
    throw new Error(
      'Invalid toAddress: expected a Stellar account (G...), contract (C...), or muxed account (M...) address.'
    );
  }
  return Address.fromString(address).toScAddress();
}

export function credentialIdToBytes(credentialId: string | Uint8Array): Uint8Array {
  if (credentialId instanceof Uint8Array) {
    if (credentialId.length === 0) {
      throw new Error('credentialId bytes must not be empty.');
    }
    return new Uint8Array(credentialId);
  }
  if (!credentialId) {
    throw new Error('credentialId must not be empty.');
  }
  if (BASE64URL_PATTERN.test(credentialId) && credentialId.length % 4 !== 1) {
    const decoded = base64UrlToBytes(credentialId);
    if (decoded.length > 0) {
      return new Uint8Array(decoded);
    }
  }
  return new TextEncoder().encode(credentialId);
}

export async function spkiBase64UrlToUncompressedP256(spkiBase64Url: string): Promise<Uint8Array> {
  const bytes = base64UrlToBytes(spkiBase64Url);
  if (bytes.length === UNCOMPRESSED_P256_LENGTH && bytes[0] === UNCOMPRESSED_P256_PREFIX) {
    await crypto.subtle.importKey('raw', bytes, { name: 'ECDSA', namedCurve: 'P-256' }, false, [
      'verify',
    ]);
    return new Uint8Array(bytes);
  }
  const imported = await crypto.subtle.importKey(
    'spki',
    bytes,
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['verify']
  );
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', imported));
  if (raw.length !== UNCOMPRESSED_P256_LENGTH || raw[0] !== UNCOMPRESSED_P256_PREFIX) {
    throw new Error('Exported P-256 public key is not a 65-byte uncompressed point.');
  }
  return raw;
}

export function buildWebAuthnKeyData(
  publicKeyUncompressed65: Uint8Array,
  credentialIdBytes: Uint8Array
): Uint8Array {
  if (
    publicKeyUncompressed65.length !== UNCOMPRESSED_P256_LENGTH ||
    publicKeyUncompressed65[0] !== UNCOMPRESSED_P256_PREFIX
  ) {
    throw new Error(
      'publicKeyUncompressed65 must be a 65-byte uncompressed P-256 key (0x04 || X || Y).'
    );
  }
  if (credentialIdBytes.length === 0) {
    throw new Error('credentialIdBytes must not be empty.');
  }
  const out = new Uint8Array(publicKeyUncompressed65.length + credentialIdBytes.length);
  out.set(publicKeyUncompressed65, 0);
  out.set(credentialIdBytes, publicKeyUncompressed65.length);
  return out;
}

export function deriveSmartAccountContractId(input: {
  readonly credentialId: string | Uint8Array;
  readonly deployerPublicKey: string;
  readonly networkPassphrase: string;
}): string {
  assertAccountOrContractAddress(input.deployerPublicKey, 'deployerPublicKey');
  const credentialIdBytes = credentialIdToBytes(input.credentialId);
  const salt = hash(credentialIdBytes);
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(new TextEncoder().encode(input.networkPassphrase)),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({
          address: Address.fromString(input.deployerPublicKey).toScAddress(),
          salt,
        })
      ),
    })
  );
  return StrKey.encodeContract(hash(preimage.toXdr()));
}

export function buildCreateContractV2HostFunction(
  input: BuildCreateContractV2Input
): CreateSmartAccountArtifact {
  const wasmHash = (input.wasmHash ?? STELLAR_PINNED_CONTRACTS.accountWasmHashV080)
    .trim()
    .toLowerCase();
  assertApprovedAccountWasmHash(wasmHash);
  assertAdminRuleSurvival({
    remainingDefaultAdminRules: input.remainingDefaultAdminRules ?? 1,
    remainingActiveAdminSigners: input.remainingActiveAdminSigners ?? 1,
  });

  const deployerPublicKey =
    input.deployerPublicKey ?? STELLAR_PINNED_CONTRACTS.sharedDeployerAddress;
  if (!StrKey.isValidEd25519PublicKey(deployerPublicKey)) {
    throw new Error('Invalid deployerPublicKey: expected a Stellar account (G...) address.');
  }
  assertContractAddress(input.webAuthnVerifier, 'webAuthnVerifier');

  const credentialIdBytes = credentialIdToBytes(input.credentialId);
  const keyData = buildWebAuthnKeyData(input.publicKeyUncompressed65, credentialIdBytes);
  const signer = createWebAuthnSigner(
    input.webAuthnVerifier,
    input.publicKeyUncompressed65,
    credentialIdBytes
  );
  const signerScVal = signerToScVal(signer);

  const policyEntries: xdr.ScMapEntry[] = [];
  if (input.policies) {
    for (const [policyAddress, installParam] of input.policies.entries()) {
      assertContractAddress(policyAddress, 'policyAddress');
      policyEntries.push(
        new xdr.ScMapEntry({
          key: Address.fromString(policyAddress).toScVal(),
          val: installParam,
        })
      );
    }
    policyEntries.sort((a, b) => compareBytes(a.key.toXdr(), b.key.toXdr()));
  }

  const salt = hash(credentialIdBytes);
  const contractAddress = deriveSmartAccountContractId({
    credentialId: credentialIdBytes,
    deployerPublicKey,
    networkPassphrase: input.networkPassphrase,
  });

  const hostFunction = xdr.HostFunction.hostFunctionTypeCreateContractV2(
    new xdr.CreateContractArgsV2({
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({
          address: Address.fromString(deployerPublicKey).toScAddress(),
          salt,
        })
      ),
      executable: xdr.ContractExecutable.contractExecutableWasm(hexToBytes(wasmHash)),
      constructorArgs: [xdr.ScVal.scvVec([signerScVal]), xdr.ScVal.scvMap(policyEntries)],
    })
  );

  return {
    contractAddress,
    saltHex: bytesToHex(salt),
    wasmHash,
    deployerPublicKey,
    webAuthnVerifier: input.webAuthnVerifier,
    publicKeyUncompressedHex: bytesToHex(input.publicKeyUncompressed65),
    credentialIdHex: bytesToHex(credentialIdBytes),
    keyDataHex: bytesToHex(keyData),
    hostFunction,
    hostFunctionXdrBase64: hostFunction.toXdr('base64'),
  };
}

export function encodeMuxedAccountAddress(accountAddress: string, memoId: string | bigint): string {
  if (!StrKey.isValidEd25519PublicKey(accountAddress)) {
    throw new Error('encodeMuxedAccountAddress requires a classic G... Ed25519 public key.');
  }
  const memoStr = typeof memoId === 'bigint' ? memoId.toString() : memoId.trim();
  if (!/^\d+$/.test(memoStr)) {
    throw new Error(`Invalid uint64 muxed memo ID "${memoStr}".`);
  }
  const muxed = new MuxedAccount(new Account(accountAddress, '0'), memoStr);
  return muxed.accountId();
}

export function buildUsdcSacTransferHostFunction(
  input: BuildUsdcSacTransferInput
): xdr.HostFunction {
  assertContractAddress(input.tokenContract, 'tokenContract');
  assertAccountOrContractAddress(input.fromAddress, 'fromAddress');
  const recipientScAddress = toTransferRecipientScAddress(input.toAddress);
  const amount = parsePositiveAmountStroops(input.amountStroops);

  return xdr.HostFunction.hostFunctionTypeInvokeContract(
    new xdr.InvokeContractArgs({
      contractAddress: Address.fromString(input.tokenContract).toScAddress(),
      functionName: 'transfer',
      args: [
        xdr.ScVal.scvAddress(Address.fromString(input.fromAddress).toScAddress()),
        xdr.ScVal.scvAddress(recipientScAddress),
        nativeToScVal(amount, { type: 'i128' }),
      ],
    })
  );
}

export function encodeEvmAddressToBytes32(evmAddress: string): Uint8Array {
  if (!EVM_ADDRESS_PATTERN.test(evmAddress)) {
    throw new Error(`Invalid EVM address "${evmAddress}": expected 0x followed by 40 hex chars.`);
  }
  const out = new Uint8Array(32);
  out.set(hexToBytes(evmAddress.slice(2)), 12);
  return out;
}

export function buildUsdcSacApproveHostFunction(input: BuildUsdcSacApproveInput): xdr.HostFunction {
  assertContractAddress(input.tokenContract, 'tokenContract');
  assertAccountOrContractAddress(input.fromAddress, 'fromAddress');
  assertAccountOrContractAddress(input.spenderAddress, 'spenderAddress');
  const amount = parseNonNegativeAmountStroops(input.amountStroops, 'Approve amountStroops');
  const expirationLedger = assertValidU32(input.expirationLedger, 'expirationLedger');

  return xdr.HostFunction.hostFunctionTypeInvokeContract(
    new xdr.InvokeContractArgs({
      contractAddress: Address.fromString(input.tokenContract).toScAddress(),
      functionName: 'approve',
      args: [
        xdr.ScVal.scvAddress(Address.fromString(input.fromAddress).toScAddress()),
        xdr.ScVal.scvAddress(Address.fromString(input.spenderAddress).toScAddress()),
        nativeToScVal(amount, { type: 'i128' }),
        xdr.ScVal.scvU32(expirationLedger),
      ],
    })
  );
}

export function buildRemoveSessionContextRuleHostFunction(
  input: BuildRemoveSessionContextRuleInput
): xdr.HostFunction {
  assertSafeSessionRuleRemoval('remove_context_rule');
  assertAdminRuleSurvival({
    remainingDefaultAdminRules: input.remainingDefaultAdminRules,
    remainingActiveAdminSigners: input.remainingActiveAdminSigners,
  });
  assertContractAddress(input.smartAccountAddress, 'smartAccountAddress');
  const ruleId = assertValidU32(input.contextRuleId, 'contextRuleId');

  return xdr.HostFunction.hostFunctionTypeInvokeContract(
    new xdr.InvokeContractArgs({
      contractAddress: Address.fromString(input.smartAccountAddress).toScAddress(),
      functionName: 'remove_context_rule',
      args: [xdr.ScVal.scvU32(ruleId)],
    })
  );
}

export function deriveSorobanAuthNonce(nonce: bigint | string): bigint {
  if (typeof nonce === 'bigint') {
    const minI64 = -(1n << 63n);
    const maxI64 = (1n << 63n) - 1n;
    if (nonce < minI64 || nonce > maxI64) {
      throw new Error('Soroban auth entry nonce must fit in signed 64-bit integer range.');
    }
    return nonce;
  }
  const trimmed = nonce.trim();
  if (/^-?\d+$/.test(trimmed)) {
    const parsed = BigInt(trimmed);
    const minI64 = -(1n << 63n);
    const maxI64 = (1n << 63n) - 1n;
    if (parsed >= minI64 && parsed <= maxI64) {
      return parsed;
    }
  }
  const digest = hash(new TextEncoder().encode(trimmed));
  const view = new DataView(digest.buffer, digest.byteOffset, 8);
  return view.getBigInt64(0, false);
}

export function buildUnsignedContractInvokeAuthEntry(input: {
  readonly smartAccountAddress: string;
  readonly invokeContractArgs: xdr.InvokeContractArgs;
  readonly nonce: bigint | string;
  readonly signatureExpirationLedger: number;
  readonly subInvocations?: readonly xdr.SorobanAuthorizedInvocation[];
}): xdr.SorobanAuthorizationEntry {
  assertContractAddress(input.smartAccountAddress, 'smartAccountAddress');
  const expiration = assertValidU32(input.signatureExpirationLedger, 'signatureExpirationLedger');
  const authNonce = deriveSorobanAuthNonce(input.nonce);

  const credentials = xdr.SorobanCredentials.sorobanCredentialsAddress(
    new xdr.SorobanAddressCredentials({
      address: Address.fromString(input.smartAccountAddress).toScAddress(),
      nonce: authNonce,
      signatureExpirationLedger: expiration,
      signature: xdr.ScVal.scvVoid(),
    })
  );

  const rootInvocation = new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      input.invokeContractArgs
    ),
    subInvocations: input.subInvocations ? [...input.subInvocations] : [],
  });

  return new xdr.SorobanAuthorizationEntry({
    credentials,
    rootInvocation,
  });
}

export function buildUnsignedTransferAuthEntry(
  input: BuildUnsignedTransferAuthEntryInput
): xdr.SorobanAuthorizationEntry {
  const hostFn = buildUsdcSacTransferHostFunction({
    tokenContract: input.tokenContract,
    fromAddress: input.smartAccountAddress,
    toAddress: input.toAddress,
    amountStroops: input.amountStroops,
  });
  if (hostFn.type !== 'hostFunctionTypeInvokeContract') {
    throw new Error('Expected invokeContract host function for USDC SAC transfer.');
  }
  return buildUnsignedContractInvokeAuthEntry({
    smartAccountAddress: input.smartAccountAddress,
    invokeContractArgs: hostFn.invokeContract,
    nonce: input.nonce,
    signatureExpirationLedger: input.signatureExpirationLedger,
  });
}

export function buildUnsignedApproveAuthEntry(
  input: BuildUnsignedApproveAuthEntryInput
): xdr.SorobanAuthorizationEntry {
  const hostFn = buildUsdcSacApproveHostFunction({
    tokenContract: input.tokenContract,
    fromAddress: input.smartAccountAddress,
    spenderAddress: input.spenderAddress,
    amountStroops: input.amountStroops,
    expirationLedger: input.expirationLedger,
  });
  if (hostFn.type !== 'hostFunctionTypeInvokeContract') {
    throw new Error('Expected invokeContract host function for USDC SAC approve.');
  }
  return buildUnsignedContractInvokeAuthEntry({
    smartAccountAddress: input.smartAccountAddress,
    invokeContractArgs: hostFn.invokeContract,
    nonce: input.nonce,
    signatureExpirationLedger: input.signatureExpirationLedger,
  });
}

export function buildUnsignedRemoveContextRuleAuthEntry(
  input: BuildUnsignedRemoveContextRuleAuthEntryInput
): xdr.SorobanAuthorizationEntry {
  assertContractAddress(input.smartAccountAddress, 'smartAccountAddress');
  const ruleId = assertValidU32(input.contextRuleId, 'contextRuleId');
  const invokeArgs = new xdr.InvokeContractArgs({
    contractAddress: Address.fromString(input.smartAccountAddress).toScAddress(),
    functionName: 'remove_context_rule',
    args: [xdr.ScVal.scvU32(ruleId)],
  });
  return buildUnsignedContractInvokeAuthEntry({
    smartAccountAddress: input.smartAccountAddress,
    invokeContractArgs: invokeArgs,
    nonce: input.nonce,
    signatureExpirationLedger: input.signatureExpirationLedger,
  });
}

/**
 * The account checks one rule for each call it authorizes, nested calls included, and refuses any
 * other count. Rule 0 is the customer's own passkey.
 */
export function passkeyRuleIds(entry: xdr.SorobanAuthorizationEntry): number[] {
  const count = ({ subInvocations }: xdr.SorobanAuthorizedInvocation): number =>
    subInvocations.reduce((total, nested) => total + count(nested), 1);
  return Array.from({ length: count(entry.rootInvocation) }, () => 0);
}

export function computePreimageV1AuthDigest(input: {
  readonly networkPassphrase: string;
  readonly authEntry: xdr.SorobanAuthorizationEntry | string;
  readonly expirationLedger: number;
  readonly contextRuleIds: readonly number[];
}): PreimageV1AuthDigestResult {
  if (input.contextRuleIds.length === 0) {
    throw new Error('contextRuleIds must contain at least one context rule ID.');
  }
  const expiration = assertValidU32(input.expirationLedger, 'expirationLedger');
  const computed = computeEntryAuthDigest(
    input.networkPassphrase,
    input.authEntry,
    expiration,
    [...input.contextRuleIds],
    'preimage-v1'
  );
  const preimage = computed.delegatedAuthArgs[0];
  if (!preimage) {
    throw new Error('computeEntryAuthDigest did not return a preimage-v1 AuthDigestPreimage.');
  }
  const authDigestBytes = new Uint8Array(computed.authDigest);
  const signaturePayloadBytes = new Uint8Array(computed.signaturePayload);
  return {
    scheme: 'preimage-v1',
    signaturePayloadHex: bytesToHex(signaturePayloadBytes),
    authDigestHex: bytesToHex(authDigestBytes),
    authDigestBytes,
    authDigestBase64Url: bytesToBase64Url(authDigestBytes),
    preimageXdrBase64: preimage.toXdr('base64'),
  };
}

export function normalizeP256SignatureLowS(signatureBytes: Uint8Array): Uint8Array {
  const raw = normalizeEcdsaP256SignatureToRaw(signatureBytes);
  if (!raw) {
    throw new Error('Invalid ECDSA P-256 signature encoding (expected DER or 64-byte raw r||s).');
  }
  const rBytes = raw.subarray(0, 32);
  const sBytes = raw.subarray(32, 64);
  const r = BigInt(`0x${bytesToHex(rBytes)}`);
  let s = BigInt(`0x${bytesToHex(sBytes)}`);

  if (r < 1n || r >= SECP256R1_ORDER) {
    throw new Error('ECDSA P-256 signature scalar r is out of curve order range.');
  }
  if (s < 1n || s >= SECP256R1_ORDER) {
    throw new Error('ECDSA P-256 signature scalar s is out of curve order range.');
  }

  if (s > SECP256R1_HALF_ORDER) {
    s = SECP256R1_ORDER - s;
  }

  const normalized = new Uint8Array(64);
  normalized.set(hexToBytes(r.toString(16).padStart(64, '0')), 0);
  normalized.set(hexToBytes(s.toString(16).padStart(64, '0')), 32);
  return normalized;
}

function compareScValHostOrder(a: xdr.ScVal, b: xdr.ScVal): number {
  const aType = xdr.ScValType[a.type].value;
  const bType = xdr.ScValType[b.type].value;
  if (aType !== bType) {
    return aType < bType ? -1 : 1;
  }
  if (a.type === 'scvVec' && b.type === 'scvVec') {
    const av = a.vec ?? [];
    const bv = b.vec ?? [];
    const len = Math.min(av.length, bv.length);
    for (let i = 0; i < len; i += 1) {
      const aItem = av[i];
      const bItem = bv[i];
      if (!aItem || !bItem) continue;
      const cmp = compareScValHostOrder(aItem, bItem);
      if (cmp !== 0) return cmp;
    }
    return av.length - bv.length;
  }
  if (a.type === 'scvSymbol' && b.type === 'scvSymbol') {
    return compareBytes(
      new TextEncoder().encode(a.sym.toString()),
      new TextEncoder().encode(b.sym.toString())
    );
  }
  if (a.type === 'scvBytes' && b.type === 'scvBytes') {
    return compareBytes(a.bytes.toBytes(), b.bytes.toBytes());
  }
  return compareBytes(a.toXdr(), b.toXdr());
}

export function attachWebAuthnSignatureToAuthEntry(
  input: AttachWebAuthnSignatureInput
): SignedWebAuthnAuthEntryResult {
  if (input.contextRuleIds.length === 0) {
    throw new Error('contextRuleIds must contain at least one context rule ID.');
  }
  assertContractAddress(input.webAuthnVerifier, 'webAuthnVerifier');
  const expiration = assertValidU32(input.expirationLedger, 'expirationLedger');
  const lowSSignature = normalizeP256SignatureLowS(input.signature);

  const webAuthnSigDataXdr = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('authenticator_data'),
      val: xdr.ScVal.scvBytes(input.authenticatorData),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('client_data'),
      val: xdr.ScVal.scvBytes(input.clientDataJSON),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('signature'),
      val: xdr.ScVal.scvBytes(lowSSignature),
    }),
  ]).toXdr();

  const signer = createWebAuthnSigner(
    input.webAuthnVerifier,
    input.publicKeyUncompressed65,
    input.credentialIdBytes
  );
  const signerKey = signerToScVal(signer);

  const entry =
    typeof input.authEntry === 'string'
      ? xdr.SorobanAuthorizationEntry.fromXdr(input.authEntry, 'base64')
      : xdr.SorobanAuthorizationEntry.fromXdr(input.authEntry.toXdr());

  const currentCreds =
    entry.credentials.type === 'sorobanCredentialsAddress'
      ? entry.credentials.address
      : entry.credentials.type === 'sorobanCredentialsAddressV2'
        ? entry.credentials.addressV2
        : null;
  if (!currentCreds) {
    throw new Error(
      `Unsupported Soroban credentials variant "${entry.credentials.type}" for WebAuthn signing.`
    );
  }

  const signerEntries: xdr.ScMapEntry[] = [];
  if (currentCreds.signature.type === 'scvMap') {
    for (const field of currentCreds.signature.map ?? []) {
      if (
        field.key.type === 'scvSymbol' &&
        field.key.sym.toString() === 'signers' &&
        field.val.type === 'scvMap'
      ) {
        for (const existing of field.val.map ?? []) {
          if (compareBytes(existing.key.toXdr(), signerKey.toXdr()) !== 0) {
            signerEntries.push(existing);
          }
        }
      }
    }
  }

  signerEntries.push(
    new xdr.ScMapEntry({
      key: signerKey,
      val: xdr.ScVal.scvBytes(webAuthnSigDataXdr),
    })
  );
  signerEntries.sort((a, b) => compareScValHostOrder(a.key, b.key));

  const authPayload = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('context_rule_ids'),
      val: xdr.ScVal.scvVec(
        input.contextRuleIds.map((ruleId) =>
          xdr.ScVal.scvU32(assertValidU32(ruleId, 'contextRuleId'))
        )
      ),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('signers'),
      val: xdr.ScVal.scvMap(signerEntries),
    }),
  ]);

  const updatedAddressCreds = new xdr.SorobanAddressCredentials({
    address: currentCreds.address,
    nonce: currentCreds.nonce,
    signatureExpirationLedger: expiration,
    signature: authPayload,
  });

  const nextCredentials =
    entry.credentials.type === 'sorobanCredentialsAddressV2'
      ? xdr.SorobanCredentials.sorobanCredentialsAddressV2(updatedAddressCreds)
      : xdr.SorobanCredentials.sorobanCredentialsAddress(updatedAddressCreds);

  const signedAuthEntry = new xdr.SorobanAuthorizationEntry({
    credentials: nextCredentials,
    rootInvocation: entry.rootInvocation,
  });

  return {
    signedAuthEntry,
    signedAuthEntryXdrBase64: signedAuthEntry.toXdr('base64'),
    lowSSignatureHex: bytesToHex(lowSSignature),
  };
}

export function buildCctpDepositForBurnHostFunction(
  input: BuildCctpDepositForBurnInput
): xdr.HostFunction {
  const net = getStellarNetworkContracts(input.network);
  const contractId = input.tokenMessengerMinterAddress ?? net.tokenMessengerMinter;
  assertContractAddress(contractId, 'tokenMessengerMinterAddress');
  assertAccountOrContractAddress(input.callerAddress, 'callerAddress');

  const amount = parsePositiveAmountStroops(input.amountStroops, 'CCTP deposit_for_burn amount');
  const destinationDomain = assertValidU32(input.destinationDomain, 'destinationDomain');
  const mintRecipientBytes32 = encodeEvmAddressToBytes32(input.mintRecipientEvmAddress);
  if (mintRecipientBytes32.every((byte) => byte === 0)) {
    throw new Error('mintRecipientEvmAddress must not be the zero address.');
  }

  const burnToken = input.burnToken ?? net.usdcSac;
  assertContractAddress(burnToken, 'burnToken');

  const destinationCallerBytes32 = input.destinationCallerBytes32
    ? new Uint8Array(input.destinationCallerBytes32)
    : new Uint8Array(32);
  if (destinationCallerBytes32.length !== 32) {
    throw new Error(
      `destinationCallerBytes32 must be exactly 32 bytes (got ${destinationCallerBytes32.length}).`
    );
  }

  const maxFee =
    input.maxFeeStroops === undefined
      ? 0n
      : parseNonNegativeAmountStroops(input.maxFeeStroops, 'CCTP deposit_for_burn maxFeeStroops');
  if (maxFee >= amount) {
    throw new Error(
      'CCTP deposit_for_burn maxFeeStroops must be strictly less than amountStroops.'
    );
  }

  const minFinalityThreshold = input.minFinalityThreshold ?? 1000;
  if (minFinalityThreshold !== 1000 && minFinalityThreshold !== 2000) {
    throw new Error(
      `CCTP minFinalityThreshold must be 1000 or 2000 (got ${String(minFinalityThreshold)}).`
    );
  }

  return xdr.HostFunction.hostFunctionTypeInvokeContract(
    new xdr.InvokeContractArgs({
      contractAddress: Address.fromString(contractId).toScAddress(),
      functionName: 'deposit_for_burn',
      args: [
        xdr.ScVal.scvAddress(Address.fromString(input.callerAddress).toScAddress()),
        nativeToScVal(amount, { type: 'i128' }),
        xdr.ScVal.scvU32(destinationDomain),
        xdr.ScVal.scvBytes(mintRecipientBytes32),
        xdr.ScVal.scvAddress(Address.fromString(burnToken).toScAddress()),
        xdr.ScVal.scvBytes(destinationCallerBytes32),
        nativeToScVal(maxFee, { type: 'i128' }),
        xdr.ScVal.scvU32(minFinalityThreshold),
      ],
    })
  );
}

export function buildUnsignedDepositForBurnAuthEntry(
  input: BuildUnsignedDepositForBurnAuthEntryInput
): xdr.SorobanAuthorizationEntry {
  const hostFn = buildCctpDepositForBurnHostFunction({
    network: input.network,
    tokenMessengerMinterAddress: input.tokenMessengerMinterAddress,
    callerAddress: input.smartAccountAddress,
    amountStroops: input.amountStroops,
    destinationDomain: input.destinationDomain,
    mintRecipientEvmAddress: input.mintRecipientEvmAddress,
    burnToken: input.burnToken,
    destinationCallerBytes32: input.destinationCallerBytes32,
    maxFeeStroops: input.maxFeeStroops,
    minFinalityThreshold: input.minFinalityThreshold,
  });
  if (hostFn.type !== 'hostFunctionTypeInvokeContract') {
    throw new Error('Expected invokeContract host function for CCTP deposit_for_burn.');
  }
  return buildUnsignedContractInvokeAuthEntry({
    smartAccountAddress: input.smartAccountAddress,
    invokeContractArgs: hostFn.invokeContract,
    nonce: input.nonce,
    signatureExpirationLedger: input.signatureExpirationLedger,
  });
}

export function buildCctpForwarderMintAndForwardHostFunction(
  input: BuildCctpForwarderMintAndForwardInput
): xdr.HostFunction {
  const net = getStellarNetworkContracts(input.network);
  const contractId = input.cctpForwarderAddress ?? net.cctpForwarder;
  assertContractAddress(contractId, 'cctpForwarderAddress');
  if (input.message.length === 0 || input.attestation.length === 0) {
    throw new Error('CCTP message and attestation bytes must not be empty.');
  }

  return xdr.HostFunction.hostFunctionTypeInvokeContract(
    new xdr.InvokeContractArgs({
      contractAddress: Address.fromString(contractId).toScAddress(),
      functionName: 'mint_and_forward',
      args: [xdr.ScVal.scvBytes(input.message), xdr.ScVal.scvBytes(input.attestation)],
    })
  );
}

export function buildCctpReceiveMessageHostFunction(
  input: BuildCctpReceiveMessageInput
): xdr.HostFunction {
  const net = getStellarNetworkContracts(input.network);
  const contractId = input.messageTransmitterAddress ?? net.messageTransmitter;
  assertContractAddress(contractId, 'messageTransmitterAddress');
  assertAccountOrContractAddress(input.callerAddress, 'callerAddress');
  if (input.message.length === 0 || input.attestation.length === 0) {
    throw new Error('CCTP message and attestation bytes must not be empty.');
  }

  return xdr.HostFunction.hostFunctionTypeInvokeContract(
    new xdr.InvokeContractArgs({
      contractAddress: Address.fromString(contractId).toScAddress(),
      functionName: 'receive_message',
      args: [
        xdr.ScVal.scvAddress(Address.fromString(input.callerAddress).toScAddress()),
        xdr.ScVal.scvBytes(input.message),
        xdr.ScVal.scvBytes(input.attestation),
      ],
    })
  );
}

function encodeSmartAccountSigners(
  signers: readonly SmartAccountSignerInput[],
  smartAccountAddress: string
): xdr.ScVal[] {
  if (signers.length < 1 || signers.length > 15) {
    throw new Error('Smart account context rule requires between 1 and 15 signers.');
  }
  const seenHex = new Set<string>();
  const encoded: xdr.ScVal[] = [];
  for (const item of signers) {
    let scVal: xdr.ScVal;
    if (item.kind === 'delegated') {
      assertNotMuxedContract(item.address, 'signer.address');
      if (item.address === smartAccountAddress) {
        throw new Error('SECURITY_BLOCK: A smart account cannot delegate authorization to itself.');
      }
      if (StrKey.isValidEd25519PublicKey(item.address)) {
        scVal = signerToScVal(createDelegatedSigner(item.address));
      } else if (StrKey.isValidContract(item.address)) {
        scVal = xdr.ScVal.scvVec([
          xdr.ScVal.scvSymbol('Delegated'),
          xdr.ScVal.scvAddress(Address.fromString(item.address).toScAddress()),
        ]);
      } else {
        throw new Error(
          `Invalid delegated signer address "${item.address}": expected G... or C... address.`
        );
      }
    } else if (item.kind === 'webauthn') {
      assertContractAddress(item.webAuthnVerifier, 'signer.webAuthnVerifier');
      const credBytes = credentialIdToBytes(item.credentialId);
      scVal = signerToScVal(
        createWebAuthnSigner(item.webAuthnVerifier, item.publicKeyUncompressed65, credBytes)
      );
    } else {
      assertContractAddress(item.ed25519Verifier, 'signer.ed25519Verifier');
      if (item.publicKeyBytes32.length !== 32) {
        throw new Error('Ed25519 signer publicKeyBytes32 must be exactly 32 bytes.');
      }
      scVal = signerToScVal(createEd25519Signer(item.ed25519Verifier, item.publicKeyBytes32));
    }
    const fingerprint = bytesToHex(scVal.toXdr());
    if (seenHex.has(fingerprint)) {
      throw new Error('Duplicate signer in smart account context rule.');
    }
    seenHex.add(fingerprint);
    encoded.push(scVal);
  }
  return encoded;
}

function encodeContextRuleTypeScVal(targetContractAddress?: string): xdr.ScVal {
  if (targetContractAddress) {
    assertContractAddress(targetContractAddress, 'targetContractAddress');
    return xdr.ScVal.scvVec([
      xdr.ScVal.scvSymbol('CallContract'),
      Address.fromString(targetContractAddress).toScVal(),
    ]);
  }
  return xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Default')]);
}

function encodeValidUntilScVal(validUntilLedger?: number): xdr.ScVal {
  if (validUntilLedger === undefined) {
    return xdr.ScVal.scvVoid();
  }
  return xdr.ScVal.scvU32(assertValidU32(validUntilLedger, 'validUntilLedger'));
}

function normalizeRuleName(name: string | undefined, fallback: string): string {
  const trimmed = (name ?? fallback).trim();
  if (trimmed.length === 0 || trimmed.length > 64) {
    throw new Error('Context rule name must be between 1 and 64 characters.');
  }
  return trimmed;
}

export function buildAddSpendingLimitRuleHostFunction(
  input: BuildAddSpendingLimitRuleInput
): xdr.HostFunction {
  assertAdminRuleSurvival({
    remainingDefaultAdminRules: input.remainingDefaultAdminRules ?? 1,
    remainingActiveAdminSigners: input.remainingActiveAdminSigners ?? 1,
  });
  assertContractAddress(input.smartAccountAddress, 'smartAccountAddress');
  const limitStroops = parsePositiveAmountStroops(
    input.spendingLimitStroops,
    'Spending limit stroops'
  );
  const periodLedgers = assertValidU32(
    input.periodLedgers ?? STELLAR_LEDGERS_PER_DAY,
    'periodLedgers'
  );
  if (periodLedgers < 1) {
    throw new Error('periodLedgers must be at least 1 ledger.');
  }

  const net = getStellarNetworkContracts(input.network);
  const ruleName = normalizeRuleName(input.name, 'Daily Spending Limit');
  const contextTypeScVal = encodeContextRuleTypeScVal(input.targetContractAddress);
  const validUntilScVal = encodeValidUntilScVal(input.validUntilLedger);
  const signersScVal = xdr.ScVal.scvVec(
    encodeSmartAccountSigners(input.signers, input.smartAccountAddress)
  );

  const policyInstallParam = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('period_ledgers'),
      val: xdr.ScVal.scvU32(periodLedgers),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('spending_limit'),
      val: nativeToScVal(limitStroops, { type: 'i128' }),
    }),
  ]);

  const policyEntries = [
    new xdr.ScMapEntry({
      key: Address.fromString(net.spendingLimitPolicy).toScVal(),
      val: policyInstallParam,
    }),
  ];
  policyEntries.sort((a, b) => compareScValHostOrder(a.key, b.key));

  return xdr.HostFunction.hostFunctionTypeInvokeContract(
    new xdr.InvokeContractArgs({
      contractAddress: Address.fromString(input.smartAccountAddress).toScAddress(),
      functionName: 'add_context_rule',
      args: [
        contextTypeScVal,
        xdr.ScVal.scvString(ruleName),
        validUntilScVal,
        signersScVal,
        xdr.ScVal.scvMap(policyEntries),
      ],
    })
  );
}

export function buildAddGuardianThresholdRuleHostFunction(
  input: BuildAddGuardianThresholdRuleInput
): xdr.HostFunction {
  assertAdminRuleSurvival({
    remainingDefaultAdminRules: input.remainingDefaultAdminRules,
    remainingActiveAdminSigners: input.remainingActiveAdminSigners,
  });
  assertContractAddress(input.smartAccountAddress, 'smartAccountAddress');

  const signersScVals = encodeSmartAccountSigners(input.guardianSigners, input.smartAccountAddress);
  const threshold = assertValidU32(input.threshold, 'threshold');
  if (threshold < 1 || threshold > signersScVals.length) {
    throw new Error(
      `Guardian threshold ${threshold} must be between 1 and guardianSigners.length (${signersScVals.length}).`
    );
  }

  const net = getStellarNetworkContracts(input.network);
  const ruleName = normalizeRuleName(input.name, 'Guardian Recovery Quorum');
  const contextTypeScVal = encodeContextRuleTypeScVal();
  const validUntilScVal = encodeValidUntilScVal(input.validUntilLedger);

  const thresholdInstallParam = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('threshold'),
      val: xdr.ScVal.scvU32(threshold),
    }),
  ]);

  const policyEntries = [
    new xdr.ScMapEntry({
      key: Address.fromString(net.thresholdPolicy).toScVal(),
      val: thresholdInstallParam,
    }),
  ];
  policyEntries.sort((a, b) => compareScValHostOrder(a.key, b.key));

  return xdr.HostFunction.hostFunctionTypeInvokeContract(
    new xdr.InvokeContractArgs({
      contractAddress: Address.fromString(input.smartAccountAddress).toScAddress(),
      functionName: 'add_context_rule',
      args: [
        contextTypeScVal,
        xdr.ScVal.scvString(ruleName),
        validUntilScVal,
        xdr.ScVal.scvVec(signersScVals),
        xdr.ScVal.scvMap(policyEntries),
      ],
    })
  );
}

export function buildUnsignedAddContextRuleAuthEntry(
  input: BuildUnsignedAddContextRuleAuthEntryInput
): xdr.SorobanAuthorizationEntry {
  assertContractAddress(input.smartAccountAddress, 'smartAccountAddress');
  if (input.hostFunction.type !== 'hostFunctionTypeInvokeContract') {
    throw new Error('Expected invokeContract host function for add_context_rule.');
  }
  const invoke = input.hostFunction.invokeContract;
  if (invoke.functionName.toString() !== 'add_context_rule') {
    throw new Error(
      `Expected add_context_rule host function (got "${invoke.functionName.toString()}").`
    );
  }
  const target = Address.fromScAddress(invoke.contractAddress).toString();
  if (target !== input.smartAccountAddress) {
    throw new Error(
      `add_context_rule target "${target}" does not match smartAccountAddress "${input.smartAccountAddress}".`
    );
  }
  return buildUnsignedContractInvokeAuthEntry({
    smartAccountAddress: input.smartAccountAddress,
    invokeContractArgs: invoke,
    nonce: input.nonce,
    signatureExpirationLedger: input.signatureExpirationLedger,
  });
}

export function buildYieldVaultActionHostFunction(
  input: BuildYieldVaultActionInput
): xdr.HostFunction {
  assertContractAddress(input.vaultAddress, 'vaultAddress');
  assertAccountOrContractAddress(input.fromAddress, 'fromAddress');
  if (input.action !== 'deposit' && input.action !== 'withdraw') {
    throw new Error(`SECURITY_BLOCK: Unsupported yield vault action "${String(input.action)}".`);
  }

  const vault = findPinnedStellarYieldVault(input.network, input.vaultAddress);
  if (!vault) {
    throw new Error(
      `SECURITY_BLOCK: Yield vault "${input.vaultAddress}" is not pinned in STELLAR_YIELD_VAULTS for ${input.network}.`
    );
  }

  const amount = parsePositiveAmountStroops(input.amountStroops, 'Yield vault amountStroops');
  const fromScVal = xdr.ScVal.scvAddress(Address.fromString(input.fromAddress).toScAddress());

  switch (vault.abiKind) {
    case 'defindex_vault': {
      if (!vault.allowedMethods.includes(input.action)) {
        throw new Error(
          `SECURITY_BLOCK: Yield vault method "${input.action}" is not allowed for "${vault.id}".`
        );
      }
      const minAmount =
        input.minAmountStroops === undefined
          ? 0n
          : parseNonNegativeAmountStroops(input.minAmountStroops, 'Yield vault minAmountStroops');
      const args =
        input.action === 'deposit'
          ? [
              xdr.ScVal.scvVec([nativeToScVal(amount, { type: 'i128' })]),
              xdr.ScVal.scvVec([nativeToScVal(minAmount, { type: 'i128' })]),
              fromScVal,
              xdr.ScVal.scvBool(input.invest ?? true),
            ]
          : [
              nativeToScVal(amount, { type: 'i128' }),
              xdr.ScVal.scvVec([nativeToScVal(minAmount, { type: 'i128' })]),
              fromScVal,
            ];
      return xdr.HostFunction.hostFunctionTypeInvokeContract(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(vault.contractId).toScAddress(),
          functionName: input.action,
          args,
        })
      );
    }
    case 'blend_v2_pool': {
      if (!vault.allowedMethods.includes('submit')) {
        throw new Error(
          `SECURITY_BLOCK: Yield vault method "submit" is not allowed for "${vault.id}".`
        );
      }
      assertContractAddress(vault.assetContractId, 'assetContractId');
      const requestType =
        input.action === 'deposit' ? BLEND_V2_REQUEST_TYPE.supply : BLEND_V2_REQUEST_TYPE.withdraw;
      const requestScVal = xdr.ScVal.scvMap([
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol('address'),
          val: xdr.ScVal.scvAddress(Address.fromString(vault.assetContractId).toScAddress()),
        }),
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol('amount'),
          val: nativeToScVal(amount, { type: 'i128' }),
        }),
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol('request_type'),
          val: xdr.ScVal.scvU32(requestType),
        }),
      ]);
      return xdr.HostFunction.hostFunctionTypeInvokeContract(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(vault.contractId).toScAddress(),
          functionName: 'submit',
          args: [fromScVal, fromScVal, fromScVal, xdr.ScVal.scvVec([requestScVal])],
        })
      );
    }
    default: {
      const exhaustive: never = vault.abiKind;
      throw new Error(`Unsupported yield vault ABI kind "${String(exhaustive)}".`);
    }
  }
}

export function buildUnsignedYieldVaultAuthEntry(
  input: BuildUnsignedYieldVaultAuthEntryInput
): xdr.SorobanAuthorizationEntry {
  assertContractAddress(input.smartAccountAddress, 'smartAccountAddress');
  if (input.fromAddress !== input.smartAccountAddress) {
    throw new Error('Yield vault auth entry fromAddress must match smartAccountAddress.');
  }
  const hostFn = buildYieldVaultActionHostFunction(input);
  if (hostFn.type !== 'hostFunctionTypeInvokeContract') {
    throw new Error('Expected invokeContract host function for yield vault action.');
  }
  const vault = findPinnedStellarYieldVault(input.network, input.vaultAddress);
  if (!vault) {
    throw new Error(
      `SECURITY_BLOCK: Yield vault "${input.vaultAddress}" is not pinned in STELLAR_YIELD_VAULTS for ${input.network}.`
    );
  }

  let subInvocations: xdr.SorobanAuthorizedInvocation[] = [];
  if (input.action === 'deposit') {
    const transferHostFn = buildUsdcSacTransferHostFunction({
      tokenContract: vault.assetContractId,
      fromAddress: input.fromAddress,
      toAddress: vault.contractId,
      amountStroops: input.amountStroops,
    });
    if (transferHostFn.type !== 'hostFunctionTypeInvokeContract') {
      throw new Error('Expected invokeContract host function for vault deposit.');
    }
    subInvocations = [
      new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          transferHostFn.invokeContract
        ),
        subInvocations: [],
      }),
    ];
  }

  return buildUnsignedContractInvokeAuthEntry({
    smartAccountAddress: input.smartAccountAddress,
    invokeContractArgs: hostFn.invokeContract,
    nonce: input.nonce,
    signatureExpirationLedger: input.signatureExpirationLedger,
    subInvocations,
  });
}
