import { array } from '@stellar/js-xdr';
import {
  Account,
  Address,
  BASE_FEE,
  Keypair,
  Operation,
  StrKey,
  TransactionBuilder,
  authorizeEntry,
  buildAuthorizationEntryPreimage,
  hash,
  xdr,
} from '@stellar/stellar-sdk';
import {
  base64UrlToBytes,
  verifyPasskeyAssertionForIntent,
  type PasskeyAssertionProof,
  type PasskeyPublicCredential,
} from '@stellar-whatsapp/wallet-core';

import { getStellarNetworkContracts, type StellarNetwork } from './constants';
import { assertSafeStellarHttpsUrl, discoverStellarAnchor } from './sep-anchor';
import {
  attachWebAuthnSignatureToAuthEntry,
  computePreimageV1AuthDigest,
  credentialIdToBytes,
  spkiBase64UrlToUncompressedP256,
} from './soroban-xdr';
import { callSorobanJsonRpc } from './stellar-rpc';

export interface Sep45Binding {
  readonly network: StellarNetwork;
  readonly account: string;
  readonly anchorDomain: string;
  readonly webAuthContractId: string;
  readonly clientDomain: string;
  readonly clientSigningKey: string;
}

interface LoginOptions {
  readonly binding: Sep45Binding;
  readonly rpcUrl?: string;
  readonly fetchImpl?: typeof fetch;
}

export interface PendingSep45Login {
  readonly endpoint: string;
  readonly serverKey: string;
  readonly encoded: string;
  readonly issuedAtLedger: number;
  readonly challenge: string;
}

const authEntries = array(xdr.SorobanAuthorizationEntry.schema, 3);
const loginRule = [0] as const;
const loginLedgerWindow = 24;

function requireLogin(ok: unknown): asserts ok {
  if (!ok) throw new Error('SEP45_CHALLENGE_REJECTED');
}

function asSigner(entry: xdr.SorobanAuthorizationEntry) {
  const creds = entry.credentials;
  requireLogin(creds.type === 'sorobanCredentialsAddress');
  return creds.address;
}

function verifyServerEntry(entry: xdr.SorobanAuthorizationEntry, key: string, network: string) {
  const { signature, signatureExpirationLedger } = asSigner(entry);
  requireLogin(signature.type === 'scvVec' && signature.vec?.length === 1);
  const item = signature.vec[0]!;
  requireLogin(item.type === 'scvMap' && item.map?.length === 2);
  const p = item.map[0]!,
    s = item.map[1]!;
  requireLogin(
    p.key.type === 'scvSymbol' &&
      p.key.sym.toStringStrict() === 'public_key' &&
      p.val.type === 'scvBytes' &&
      StrKey.encodeEd25519PublicKey(p.val.bytes.toBytes()) === key &&
      s.key.type === 'scvSymbol' &&
      s.key.sym.toStringStrict() === 'signature' &&
      s.val.type === 'scvBytes'
  );
  const payload = buildAuthorizationEntryPreimage(entry, signatureExpirationLedger, network);
  requireLogin(Keypair.fromPublicKey(key).verify(hash(payload.toXdr()), s.val.bytes.toBytes()));
}

function verifiedChallenge(
  binding: Sep45Binding,
  endpoint: string,
  serverKey: string,
  encoded: string,
  latest: number
) {
  requireLogin(
    Number.isSafeInteger(latest) &&
      latest > 0 &&
      typeof encoded === 'string' &&
      encoded.length <= 16_384
  );
  const { networkPassphrase } = getStellarNetworkContracts(binding.network);
  const where = new URL(assertSafeStellarHttpsUrl(endpoint, 'contract login'));
  requireLogin(where.hostname === binding.anchorDomain && !where.search && !where.hash);
  const expected: Record<string, string> = {
    account: binding.account,
    home_domain: binding.anchorDomain,
    web_auth_domain: where.host,
    web_auth_domain_account: serverKey,
    client_domain: binding.clientDomain,
    client_domain_account: binding.clientSigningKey,
  };
  const signers = [binding.account, serverKey, binding.clientSigningKey];
  requireLogin(
    StrKey.isValidContract(binding.account) &&
      StrKey.isValidContract(binding.webAuthContractId) &&
      binding.account !== binding.webAuthContractId &&
      serverKey !== binding.clientSigningKey &&
      StrKey.isValidEd25519PublicKey(binding.clientSigningKey)
  );
  const raw = Buffer.from(encoded, 'base64');
  requireLogin(raw.toString('base64') === encoded);
  const entries = authEntries
    .decode(raw)
    .map((wire) => xdr.SorobanAuthorizationEntry.fromXdrObject(wire));
  requireLogin(entries.length === signers.length);
  const invocation = entries[0]!.rootInvocation;
  requireLogin(
    invocation.subInvocations.length === 0 &&
      invocation.function.type === 'sorobanAuthorizedFunctionTypeContractFn'
  );
  const fn = invocation.function.contractFn;
  const args = fn.args[0];
  requireLogin(
    Address.fromScAddress(fn.contractAddress).toString() === binding.webAuthContractId &&
      fn.functionName.toStringStrict() === 'web_auth_verify' &&
      fn.args.length === 1 &&
      args?.type === 'scvMap' &&
      args.map
  );
  const names = [...Object.keys(expected), 'nonce'].sort();
  requireLogin(args.map.length === names.length);
  for (const [index, { key, val }] of args.map.entries()) {
    const field = names[index]!;
    requireLogin(
      key.type === 'scvSymbol' && key.sym.toStringStrict() === field && val.type === 'scvString'
    );
    const text = val.str.toStringStrict();
    requireLogin(
      field === 'nonce' ? text.length > 0 && text.length <= 512 : text === expected[field]
    );
  }
  const byAddress = new Map<string, xdr.SorobanAuthorizationEntry>();
  for (const entry of entries) {
    const creds = asSigner(entry);
    const address = Address.fromScAddress(creds.address).toString();
    requireLogin(
      entry.rootInvocation.equals(invocation) &&
        signers.includes(address) &&
        !byAddress.has(address)
    );
    if (address === serverKey) {
      requireLogin(creds.signatureExpirationLedger > latest);
      verifyServerEntry(entry, address, networkPassphrase);
    } else requireLogin(creds.signature.type === 'scvVoid');
    byAddress.set(address, entry);
  }
  const expiration = Math.min(
    latest + loginLedgerWindow,
    asSigner(byAddress.get(serverKey)!).signatureExpirationLedger
  );
  const walletEntry = byAddress.get(binding.account)!;
  const digest = computePreimageV1AuthDigest({
    networkPassphrase,
    authEntry: walletEntry,
    expirationLedger: expiration,
    contextRuleIds: loginRule,
  });
  return {
    entries,
    walletEntry,
    clientEntry: byAddress.get(binding.clientSigningKey)!,
    expiration,
    digest,
    fn,
  };
}

async function authRequest(fetcher: typeof fetch, url: URL, body?: string) {
  const response = await fetcher(url, {
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
    headers: {
      accept: 'application/json',
      'cache-control': 'no-store',
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { method: 'POST', body } : {}),
  });
  if (!response.ok || response.redirected) throw new Error('SEP45_ANCHOR_UNAVAILABLE');
  const json = await response.json();
  requireLogin(json && typeof json === 'object' && !Array.isArray(json));
  return json as Record<string, unknown>;
}

export async function prepareSep45Challenge(input: LoginOptions): Promise<PendingSep45Login> {
  const { binding, fetchImpl = fetch } = input;
  const net = getStellarNetworkContracts(binding.network);
  const provider = await discoverStellarAnchor({ domain: binding.anchorDomain, fetchImpl });
  const endpoint = provider.webAuthForContractsEndpoint;
  const serverKey = provider.signingKey;
  requireLogin(
    provider.ok &&
      provider.endpointSource === 'stellar_toml' &&
      provider.domain === binding.anchorDomain &&
      provider.webAuthContractId === binding.webAuthContractId &&
      endpoint &&
      serverKey &&
      provider.capabilities.sep45 &&
      (!provider.networkPassphrase || provider.networkPassphrase === net.networkPassphrase)
  );
  const url = new URL(endpoint);
  requireLogin(url.hostname === binding.anchorDomain && !url.search && !url.hash);
  url.searchParams.set('account', binding.account);
  url.searchParams.set('home_domain', binding.anchorDomain);
  url.searchParams.set('client_domain', binding.clientDomain);
  const [reply, latest] = await Promise.all([
    authRequest(fetchImpl, url),
    callSorobanJsonRpc<{ sequence: number }>(
      fetchImpl,
      input.rpcUrl ?? net.sorobanRpcUrl,
      'getLatestLedger'
    ),
  ]);
  const encoded = reply.authorization_entries;
  requireLogin(
    typeof encoded === 'string' &&
      (reply.network_passphrase === undefined || reply.network_passphrase === net.networkPassphrase)
  );
  const checked = verifiedChallenge(binding, endpoint, serverKey, encoded, latest.sequence);
  return {
    endpoint,
    serverKey,
    encoded,
    issuedAtLedger: latest.sequence,
    challenge: checked.digest.authDigestBase64Url,
  };
}

interface LoginReply extends LoginOptions {
  readonly pending: PendingSep45Login;
  readonly clientSecret: string;
  readonly passkey: PasskeyPublicCredential;
  readonly proof: PasskeyAssertionProof;
}

interface LoginSimulation {
  latestLedger: number;
  transactionData: string;
  results?: { xdr: string }[];
  error?: unknown;
  restorePreamble?: unknown;
}

function verifyLoginSimulation(
  sim: LoginSimulation,
  entries: xdr.SorobanAuthorizationEntry[],
  issued: number,
  expiration: number
) {
  if (
    sim.error !== undefined ||
    sim.restorePreamble ||
    !Number.isSafeInteger(sim.latestLedger) ||
    sim.latestLedger < issued ||
    sim.latestLedger >= expiration ||
    sim.results?.length !== 1 ||
    sim.results[0]?.xdr !== xdr.ScVal.scvVoid().toXdr('base64')
  )
    throw new Error('SEP45_SIMULATION_REJECTED');
  const data = xdr.SorobanTransactionData.fromXdr(sim.transactionData, 'base64');
  const remaining = new Map(
    entries.map(asSigner).map((c) => [Address.fromScAddress(c.address).toString(), c.nonce])
  );
  for (const item of data.resources.footprint.readWrite) {
    if (
      item.type !== 'contractData' ||
      item.contractData.key.type !== 'scvLedgerKeyNonce' ||
      item.contractData.durability.name !== 'temporary'
    )
      throw new Error('SEP45_UNEXPECTED_WRITE');
    const owner = Address.fromScAddress(item.contractData.contract).toString();
    if (remaining.get(owner) !== item.contractData.key.nonceKey.nonce)
      throw new Error('SEP45_UNEXPECTED_WRITE');
    remaining.delete(owner);
  }
  if (remaining.size) throw new Error('SEP45_INCOMPLETE_SIMULATION');
}

export async function completeSep45Login(input: LoginReply) {
  const { pending, binding, passkey, proof, fetchImpl = fetch } = input;
  const net = getStellarNetworkContracts(binding.network);
  const { entries, walletEntry, clientEntry, fn, expiration, digest } = verifiedChallenge(
    binding,
    pending.endpoint,
    pending.serverKey,
    pending.encoded,
    pending.issuedAtLedger
  );
  const signingKey = Keypair.fromSecret(input.clientSecret);
  requireLogin(
    signingKey.publicKey() === binding.clientSigningKey &&
      pending.challenge === digest.authDigestBase64Url &&
      passkey.rpId === binding.clientDomain &&
      proof.expectedRpId === passkey.rpId &&
      proof.expectedOrigin === 'https://' + binding.clientDomain
  );
  const verified = await verifyPasskeyAssertionForIntent({
    proof,
    expectedIntentHash: digest.authDigestHex,
    expectedChallengeBase64Url: digest.authDigestBase64Url,
    expectedCredentialId: passkey.credentialId,
    publicKeySpkiBase64Url: passkey.publicKeySpkiBase64Url,
    previousCounter: passkey.counter,
  });
  if (!verified.ok) throw new Error('SEP45_PASSKEY_REJECTED');
  const { signedAuthEntry } = attachWebAuthnSignatureToAuthEntry({
    authEntry: walletEntry,
    webAuthnVerifier: net.webAuthnVerifier,
    publicKeyUncompressed65: await spkiBase64UrlToUncompressedP256(passkey.publicKeySpkiBase64Url),
    credentialIdBytes: credentialIdToBytes(passkey.credentialId),
    expirationLedger: expiration,
    contextRuleIds: loginRule,
    authenticatorData: base64UrlToBytes(proof.authenticatorDataBase64Url),
    clientDataJSON: base64UrlToBytes(proof.clientDataJSONBase64Url),
    signature: base64UrlToBytes(proof.signatureBase64Url),
  });
  entries[entries.indexOf(walletEntry)] = signedAuthEntry;
  entries[entries.indexOf(clientEntry)] = await authorizeEntry(
    clientEntry,
    signingKey,
    expiration,
    net.networkPassphrase
  );
  const tx = new TransactionBuilder(new Account(Keypair.random().publicKey(), '0'), {
    fee: BASE_FEE,
    networkPassphrase: net.networkPassphrase,
  })
    .addOperation(
      Operation.invokeHostFunction({
        func: xdr.HostFunction.hostFunctionTypeInvokeContract(fn),
        auth: entries,
      })
    )
    .setTimeout(30)
    .build();
  const sim = await callSorobanJsonRpc<LoginSimulation>(
    fetchImpl,
    input.rpcUrl ?? net.sorobanRpcUrl,
    'simulateTransaction',
    { transaction: tx.toXdr(), authMode: 'enforce' }
  );
  verifyLoginSimulation(sim, entries, pending.issuedAtLedger, expiration);
  const encoded = authEntries.encode(entries.map((e) => e.toXdrObject()));
  const reply = await authRequest(
    fetchImpl,
    new URL(pending.endpoint),
    JSON.stringify({ authorization_entries: Buffer.from(encoded).toString('base64') })
  );
  if (typeof reply.token !== 'string' || !reply.token || reply.token.length > 8192)
    throw new Error('SEP45_TOKEN_UNAVAILABLE');
  return { token: reply.token, counter: verified.signCount ?? passkey.counter };
}
