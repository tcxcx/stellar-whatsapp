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
import { computeEntryAuthDigest, createWebAuthnSigner, signerToScVal } from 'smart-account-kit';
import {
  assertAdminRuleSurvival,
  assertApprovedAccountWasmHash,
  assertSafeSessionRuleRemoval,
  getStellarNetworkContracts,
  STELLAR_PINNED_CONTRACTS,
  type StellarNetwork,
} from './constants';

const SECP256R1_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const SECP256R1_HALF_ORDER = SECP256R1_ORDER >> 1n;
const UNCOMPRESSED_P256_LENGTH = 65;
const UNCOMPRESSED_P256_PREFIX = 0x04;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;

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

function parsePositiveAmountStroops(amountStroops: bigint | string): bigint {
  const value = typeof amountStroops === 'bigint' ? amountStroops : BigInt(amountStroops);
  if (value <= 0n) {
    throw new Error('Transfer amountStroops must be positive.');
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

function buildUnsignedContractInvokeAuthEntry(input: {
  readonly smartAccountAddress: string;
  readonly invokeContractArgs: xdr.InvokeContractArgs;
  readonly nonce: bigint | string;
  readonly signatureExpirationLedger: number;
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
    subInvocations: [],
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
  // Soroban metered_map requires keys in host ScVal order rather than length-prefixed XDR order.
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
