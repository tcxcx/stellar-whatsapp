import { describe, expect, test } from 'bun:test';
import {
  Address,
  hash,
  Keypair,
  nativeToScVal,
  scValToNative,
  StrKey,
  xdr,
} from '@stellar/stellar-sdk';
import { bytesToBase64Url, type CanonicalTransferIntent } from '@stellar-whatsapp/wallet-core';
import {
  assertAdminRuleSurvival,
  assertApprovedAccountWasmHash,
  assertSafeSessionRuleRemoval,
  attachWebAuthnSignatureToAuthEntry,
  buildCctpForwarderMintAndForwardHostFunction,
  buildCctpReceiveMessageHostFunction,
  buildCreateContractV2HostFunction,
  buildRemoveSessionContextRuleHostFunction,
  buildUnsignedTransferAuthEntry,
  buildUsdcSacTransferHostFunction,
  buildWebAuthnKeyData,
  computePreimageV1AuthDigest,
  createOpenZeppelinChannelsRelayerProxy,
  createSorobanRpcRelayerProxy,
  createStellarWalletAdapter,
  credentialIdToBytes,
  deriveSmartAccountContractId,
  encodeMuxedAccountAddress,
  MAX_RESOURCE_FEE_STROOPS,
  normalizeP256SignatureLowS,
  spkiBase64UrlToUncompressedP256,
  STELLAR_PINNED_CONTRACTS,
  validateRelayerHostFunction,
} from './index';

const SECP256R1_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const SECP256R1_HALF_ORDER = SECP256R1_ORDER >> 1n;

function encodeDerInteger(bytes: Uint8Array): Uint8Array {
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0x00) {
    start += 1;
  }
  const trimmed = bytes.subarray(start);
  const needsLeadingZero = ((trimmed[0] ?? 0) & 0x80) !== 0;
  const out = new Uint8Array(2 + (needsLeadingZero ? 1 : 0) + trimmed.length);
  out[0] = 0x02;
  out[1] = (needsLeadingZero ? 1 : 0) + trimmed.length;
  if (needsLeadingZero) {
    out[2] = 0x00;
    out.set(trimmed, 3);
  } else {
    out.set(trimmed, 2);
  }
  return out;
}

function encodeRawP256SignatureToDer(raw64: Uint8Array): Uint8Array {
  const rDer = encodeDerInteger(raw64.subarray(0, 32));
  const sDer = encodeDerInteger(raw64.subarray(32, 64));
  const seq = new Uint8Array(2 + rDer.length + sDer.length);
  seq[0] = 0x30;
  seq[1] = rDer.length + sDer.length;
  seq.set(rDer, 2);
  seq.set(sDer, 2 + rDer.length);
  return seq;
}

async function generatePasskeyFixture() {
  const keyPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ]);
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', keyPair.publicKey));
  return { keyPair, spkiBase64Url: bytesToBase64Url(spki) };
}

async function signWebAuthnChallenge(input: {
  readonly privateKey: CryptoKey;
  readonly challengeBase64Url: string;
  readonly rpId: string;
  readonly origin: string;
  readonly signCount?: number;
  readonly asDer?: boolean;
}) {
  const clientDataBytes = new TextEncoder().encode(
    JSON.stringify({
      type: 'webauthn.get',
      challenge: input.challengeBase64Url,
      origin: input.origin,
    })
  );
  const rpHash = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input.rpId))
  );
  const authData = new Uint8Array(37);
  authData.set(rpHash, 0);
  authData[32] = 0x05;
  authData[36] = input.signCount ?? 1;
  const clientDataHash = new Uint8Array(await crypto.subtle.digest('SHA-256', clientDataBytes));
  const signedData = new Uint8Array(authData.length + clientDataHash.length);
  signedData.set(authData, 0);
  signedData.set(clientDataHash, authData.length);
  const rawSig = new Uint8Array(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, input.privateKey, signedData)
  );
  const sig = input.asDer ? encodeRawP256SignatureToDer(rawSig) : rawSig;
  return {
    clientDataBytes,
    authData,
    sig,
    rawSig,
  };
}

describe('@stellar-whatsapp/wallet-stellar', () => {
  test('pins audited OZ v0.8.0 WASM hash, rejects vulnerable hashes, prevents last-admin lockout, and blocks remove_policy', () => {
    expect(() =>
      assertApprovedAccountWasmHash(STELLAR_PINNED_CONTRACTS.accountWasmHashV080)
    ).not.toThrow();
    expect(() =>
      assertApprovedAccountWasmHash(
        '8537b8166c0078440a5324c12f6db48d6340d157c306a54c5ea81405abcc2611'
      )
    ).toThrow('SECURITY_BLOCK');
    expect(() =>
      assertAdminRuleSurvival({ remainingDefaultAdminRules: 0, remainingActiveAdminSigners: 1 })
    ).toThrow('LOCKOUT_BLOCKED');
    expect(() => assertSafeSessionRuleRemoval('remove_policy')).toThrow('SECURITY_BLOCK');
    expect(() => assertSafeSessionRuleRemoval('remove_context_rule')).not.toThrow();
  });

  test('builds real CreateContractV2 XDR and derives valid Soroban C... contract ID matching smart-account-kit', async () => {
    const { spkiBase64Url } = await generatePasskeyFixture();
    const pub65 = await spkiBase64UrlToUncompressedP256(spkiBase64Url);
    expect(pub65.length).toBe(65);
    expect(pub65[0]).toBe(0x04);

    const credentialId = bytesToBase64Url(new Uint8Array(32).fill(0xab));
    const credBytes = credentialIdToBytes(credentialId);
    const keyData = buildWebAuthnKeyData(pub65, credBytes);
    expect(keyData.length).toBe(65 + 32);

    const artifact = buildCreateContractV2HostFunction({
      credentialId,
      publicKeyUncompressed65: pub65,
      deployerPublicKey: STELLAR_PINNED_CONTRACTS.sharedDeployerAddress,
      networkPassphrase: STELLAR_PINNED_CONTRACTS.testnet.networkPassphrase,
      webAuthnVerifier: STELLAR_PINNED_CONTRACTS.testnet.webAuthnVerifier,
    });

    expect(StrKey.isValidContract(artifact.contractAddress)).toBe(true);
    expect(
      deriveSmartAccountContractId({
        credentialId,
        deployerPublicKey: STELLAR_PINNED_CONTRACTS.sharedDeployerAddress,
        networkPassphrase: STELLAR_PINNED_CONTRACTS.testnet.networkPassphrase,
      })
    ).toBe(artifact.contractAddress);

    const decoded = xdr.HostFunction.fromXdr(artifact.hostFunctionXdrBase64, 'base64');
    expect(decoded.type).toBe('hostFunctionTypeCreateContractV2');
    if (decoded.type !== 'hostFunctionTypeCreateContractV2') {
      throw new Error('Expected hostFunctionTypeCreateContractV2');
    }
    const create = decoded.createContractV2;
    expect(create.executable.type).toBe('contractExecutableWasm');
    if (create.executable.type !== 'contractExecutableWasm') {
      throw new Error('Expected contractExecutableWasm');
    }
    expect(Buffer.from(create.executable.wasmHash.toBytes()).toString('hex')).toBe(
      STELLAR_PINNED_CONTRACTS.accountWasmHashV080
    );
    expect(create.constructorArgs.length).toBe(2);

    const signersArg = create.constructorArgs[0];
    expect(signersArg?.type).toBe('scvVec');
    const firstSigner = signersArg?.type === 'scvVec' ? signersArg.vec?.[0] : undefined;
    expect(firstSigner?.type).toBe('scvVec');
    const signerFields = firstSigner?.type === 'scvVec' ? (firstSigner.vec ?? []) : [];
    expect(signerFields[0]?.type === 'scvSymbol' ? signerFields[0].sym.toString() : '').toBe(
      'External'
    );
    expect(
      signerFields[1]?.type === 'scvAddress'
        ? Address.fromScAddress(signerFields[1].address).toString()
        : ''
    ).toBe(STELLAR_PINNED_CONTRACTS.testnet.webAuthnVerifier);
    expect(
      signerFields[2]?.type === 'scvBytes'
        ? Buffer.from(signerFields[2].bytes.toBytes()).toString('hex')
        : ''
    ).toBe(artifact.keyDataHex);
  });

  test('computes preimage-v1 AuthDigestPreimage and packs low-S WebAuthnSigData for both DER and raw signatures', async () => {
    const { keyPair, spkiBase64Url } = await generatePasskeyFixture();
    const pub65 = await spkiBase64UrlToUncompressedP256(spkiBase64Url);
    const credBytes = credentialIdToBytes('cred_preimage_v1_test');
    const smartAccountAddress = deriveSmartAccountContractId({
      credentialId: credBytes,
      deployerPublicKey: STELLAR_PINNED_CONTRACTS.sharedDeployerAddress,
      networkPassphrase: STELLAR_PINNED_CONTRACTS.testnet.networkPassphrase,
    });

    const authEntry = buildUnsignedTransferAuthEntry({
      smartAccountAddress,
      tokenContract: STELLAR_PINNED_CONTRACTS.testnet.usdcSac,
      toAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      amountStroops: 2_000_000_000n,
      nonce: 42n,
      signatureExpirationLedger: 6_500_123,
    });

    const digest = computePreimageV1AuthDigest({
      networkPassphrase: STELLAR_PINNED_CONTRACTS.testnet.networkPassphrase,
      authEntry,
      expirationLedger: 6_500_123,
      contextRuleIds: [0],
    });
    expect(digest.scheme).toBe('preimage-v1');
    expect(digest.authDigestBytes.length).toBe(32);
    expect(digest.signaturePayloadHex).toMatch(/^[0-9a-f]{64}$/);
    expect(digest.authDigestHex).toMatch(/^[0-9a-f]{64}$/);

    const decodedPreimage = xdr.ScVal.fromXdr(digest.preimageXdrBase64, 'base64');
    expect(decodedPreimage.type).toBe('scvMap');
    const preimageKeys =
      decodedPreimage.type === 'scvMap'
        ? (decodedPreimage.map ?? []).map((e) =>
            e.key.type === 'scvSymbol' ? e.key.sym.toString() : ''
          )
        : [];
    expect(preimageKeys).toEqual(['account', 'context_rule_ids', 'signature_payload']);

    const highS = SECP256R1_ORDER - 7n;
    const syntheticHighSRaw = new Uint8Array(64);
    syntheticHighSRaw[31] = 0x05;
    syntheticHighSRaw.set(Buffer.from(highS.toString(16).padStart(64, '0'), 'hex'), 32);
    const lowFromRaw = normalizeP256SignatureLowS(syntheticHighSRaw);
    const lowFromDer = normalizeP256SignatureLowS(encodeRawP256SignatureToDer(syntheticHighSRaw));
    expect(Buffer.from(lowFromRaw).toString('hex')).toBe(Buffer.from(lowFromDer).toString('hex'));
    const normalizedS = BigInt(`0x${Buffer.from(lowFromRaw.subarray(32, 64)).toString('hex')}`);
    expect(normalizedS <= SECP256R1_HALF_ORDER).toBe(true);
    expect(normalizedS).toBe(7n);

    const derWebAuthn = await signWebAuthnChallenge({
      privateKey: keyPair.privateKey,
      challengeBase64Url: digest.authDigestBase64Url,
      rpId: 'approve.pasillo.app',
      origin: 'https://approve.pasillo.app',
      asDer: true,
    });
    const signedDer = attachWebAuthnSignatureToAuthEntry({
      authEntry,
      webAuthnVerifier: STELLAR_PINNED_CONTRACTS.testnet.webAuthnVerifier,
      publicKeyUncompressed65: pub65,
      credentialIdBytes: credBytes,
      expirationLedger: 6_500_123,
      contextRuleIds: [0],
      authenticatorData: derWebAuthn.authData,
      clientDataJSON: derWebAuthn.clientDataBytes,
      signature: derWebAuthn.sig,
    });
    const signedRaw = attachWebAuthnSignatureToAuthEntry({
      authEntry,
      webAuthnVerifier: STELLAR_PINNED_CONTRACTS.testnet.webAuthnVerifier,
      publicKeyUncompressed65: pub65,
      credentialIdBytes: credBytes,
      expirationLedger: 6_500_123,
      contextRuleIds: [0],
      authenticatorData: derWebAuthn.authData,
      clientDataJSON: derWebAuthn.clientDataBytes,
      signature: derWebAuthn.rawSig,
    });
    expect(signedDer.signedAuthEntryXdrBase64).toBe(signedRaw.signedAuthEntryXdrBase64);

    const decodedSigned = xdr.SorobanAuthorizationEntry.fromXdr(
      signedDer.signedAuthEntryXdrBase64,
      'base64'
    );
    expect(decodedSigned.credentials.type).toBe('sorobanCredentialsAddress');
    const authPayload =
      decodedSigned.credentials.type === 'sorobanCredentialsAddress'
        ? decodedSigned.credentials.address.signature
        : undefined;
    expect(authPayload?.type).toBe('scvMap');
    const payloadEntries = authPayload?.type === 'scvMap' ? (authPayload.map ?? []) : [];
    const signersField = payloadEntries.find(
      (e) => e.key.type === 'scvSymbol' && e.key.sym.toString() === 'signers'
    );
    expect(signersField?.val.type).toBe('scvMap');
    const sigBytesVal =
      signersField?.val.type === 'scvMap' ? signersField.val.map?.[0]?.val : undefined;
    expect(sigBytesVal?.type).toBe('scvBytes');
    const decodedWebAuthnSig =
      sigBytesVal?.type === 'scvBytes' ? xdr.ScVal.fromXdr(sigBytesVal.bytes.toBytes()) : undefined;
    expect(decodedWebAuthnSig?.type).toBe('scvMap');
    const sigKeys =
      decodedWebAuthnSig?.type === 'scvMap'
        ? (decodedWebAuthnSig.map ?? []).map((e) =>
            e.key.type === 'scvSymbol' ? e.key.sym.toString() : ''
          )
        : [];
    expect(sigKeys).toEqual(['authenticator_data', 'client_data', 'signature']);
  });

  test('encodes M... muxed recipient addresses in USDC_SAC.transfer and builds CCTP v2 host functions', () => {
    const muxedRecipient = encodeMuxedAccountAddress(
      STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      '200991'
    );
    expect(StrKey.isValidMed25519PublicKey(muxedRecipient)).toBe(true);

    const fromContract = deriveSmartAccountContractId({
      credentialId: 'cred_muxed_test',
      deployerPublicKey: STELLAR_PINNED_CONTRACTS.sharedDeployerAddress,
      networkPassphrase: STELLAR_PINNED_CONTRACTS.testnet.networkPassphrase,
    });
    const hostFn = buildUsdcSacTransferHostFunction({
      tokenContract: STELLAR_PINNED_CONTRACTS.testnet.usdcSac,
      fromAddress: fromContract,
      toAddress: muxedRecipient,
      amountStroops: 1_500_000_000n,
    });
    expect(hostFn.type).toBe('hostFunctionTypeInvokeContract');
    if (hostFn.type !== 'hostFunctionTypeInvokeContract') {
      throw new Error('Expected hostFunctionTypeInvokeContract');
    }
    const invoke = hostFn.invokeContract;
    expect(invoke.functionName.toString()).toBe('transfer');
    const toArg = invoke.args[1];
    expect(toArg?.type).toBe('scvAddress');
    expect(toArg?.type === 'scvAddress' ? toArg.address.type : '').toBe(
      'scAddressTypeMuxedAccount'
    );
    expect(
      toArg?.type === 'scvAddress' ? Address.fromScAddress(toArg.address).toString() : ''
    ).toBe(muxedRecipient);

    const cctpForward = buildCctpForwarderMintAndForwardHostFunction({
      network: 'stellar-testnet',
      message: new Uint8Array([1, 2, 3, 4]),
      attestation: new Uint8Array([5, 6, 7, 8]),
    });
    expect(cctpForward.type).toBe('hostFunctionTypeInvokeContract');
    if (cctpForward.type !== 'hostFunctionTypeInvokeContract') {
      throw new Error('Expected invokeContract for cctpForward');
    }
    expect(cctpForward.invokeContract.functionName.toString()).toBe('mint_and_forward');
    expect(Address.fromScAddress(cctpForward.invokeContract.contractAddress).toString()).toBe(
      STELLAR_PINNED_CONTRACTS.testnet.cctpForwarder
    );

    const cctpReceive = buildCctpReceiveMessageHostFunction({
      network: 'stellar-testnet',
      callerAddress: STELLAR_PINNED_CONTRACTS.testnet.cctpForwarder,
      message: new Uint8Array([1, 2, 3, 4]),
      attestation: new Uint8Array([5, 6, 7, 8]),
    });
    expect(cctpReceive.type).toBe('hostFunctionTypeInvokeContract');
    if (cctpReceive.type !== 'hostFunctionTypeInvokeContract') {
      throw new Error('Expected invokeContract for cctpReceive');
    }
    expect(cctpReceive.invokeContract.functionName.toString()).toBe('receive_message');
    expect(Address.fromScAddress(cctpReceive.invokeContract.contractAddress).toString()).toBe(
      STELLAR_PINNED_CONTRACTS.testnet.messageTransmitter
    );
  });

  test('prepareSessionRuleRemoval calls remove_context_rule, enforces admin survival, and relayer blocks remove_policy', async () => {
    const adapter = createStellarWalletAdapter({ mode: 'deterministic' });
    const { spkiBase64Url } = await generatePasskeyFixture();
    const account = await adapter.createAccount({
      customerId: 'cust_ana',
      network: 'stellar-testnet',
      passkey: {
        credentialId: 'cred_session_revoke',
        publicKeySpkiBase64Url: spkiBase64Url,
        rpId: 'approve.pasillo.app',
        counter: 0,
        createdAt: '2026-12-24T20:00:00.000Z',
      },
    });

    await expect(
      adapter.prepareSessionRuleRemoval({
        account,
        contextRuleId: 1,
        remainingDefaultAdminRules: 0,
        remainingActiveAdminSigners: 1,
      })
    ).rejects.toThrow('LOCKOUT_BLOCKED');

    const preparedRemoval = await adapter.prepareSessionRuleRemoval({
      account,
      contextRuleId: 3,
      remainingDefaultAdminRules: 1,
      remainingActiveAdminSigners: 1,
    });
    expect(preparedRemoval.functionName).toBe('remove_context_rule');
    const decoded = xdr.HostFunction.fromXdr(preparedRemoval.hostFunctionXdrBase64, 'base64');
    expect(decoded.type).toBe('hostFunctionTypeInvokeContract');
    if (decoded.type !== 'hostFunctionTypeInvokeContract') {
      throw new Error('Expected hostFunctionTypeInvokeContract');
    }
    expect(decoded.invokeContract.functionName.toString()).toBe('remove_context_rule');
    expect(
      validateRelayerHostFunction({
        network: 'stellar-testnet',
        funcXdrBase64: preparedRemoval.hostFunctionXdrBase64,
        estimatedResourceFeeStroops: 120_000n,
        allowedSmartAccountAddress: account.address,
      })
    ).toEqual({
      kind: 'invoke_contract',
      contractAddress: account.address,
      functionName: 'remove_context_rule',
    });

    const forbiddenRemovePolicy = xdr.HostFunction.hostFunctionTypeInvokeContract(
      new xdr.InvokeContractArgs({
        contractAddress: Address.fromString(account.address).toScAddress(),
        functionName: 'remove_policy',
        args: [xdr.ScVal.scvU32(3), xdr.ScVal.scvU32(0)],
      })
    ).toXdr('base64');

    expect(() =>
      validateRelayerHostFunction({
        network: 'stellar-testnet',
        funcXdrBase64: forbiddenRemovePolicy,
        estimatedResourceFeeStroops: 120_000n,
        allowedSmartAccountAddress: account.address,
      })
    ).toThrow('SECURITY_BLOCK');
  });

  test('OpenZeppelin Channels relayer proxy enforces strict fail-closed allowlist and fee ceiling before any network call', async () => {
    const { spkiBase64Url } = await generatePasskeyFixture();
    const pub65 = await spkiBase64UrlToUncompressedP256(spkiBase64Url);
    const validCreate = buildCreateContractV2HostFunction({
      credentialId: 'cred_relayer_test',
      publicKeyUncompressed65: pub65,
      networkPassphrase: STELLAR_PINNED_CONTRACTS.testnet.networkPassphrase,
      webAuthnVerifier: STELLAR_PINNED_CONTRACTS.testnet.webAuthnVerifier,
    });

    let fetchCalls = 0;
    let lastRequestBody: unknown = null;
    const authHeaders: Array<string | null> = [];
    const mockFetch: typeof fetch = (async (_input, init) => {
      fetchCalls += 1;
      lastRequestBody = init?.body ? JSON.parse(String(init.body)) : null;
      authHeaders.push(new Headers(init?.headers).get('authorization'));
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            transactionId: 'oz_tx_1',
            hash: 'a'.repeat(64),
            status: 'confirmed',
            latestLedger: 6_423_900,
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }) as typeof fetch;

    const proxy = createOpenZeppelinChannelsRelayerProxy({
      baseUrl: 'https://channels.openzeppelin.com',
      apiKey: 'test_channels_key',
      fetchImpl: mockFetch,
    });

    const deployRes = await proxy.submitHostFunction({
      network: 'stellar-testnet',
      funcXdr: validCreate.hostFunctionXdrBase64,
      authXdrs: [],
      estimatedResourceFeeStroops: 250_000n,
    });
    expect(deployRes.txHash).toBe('a'.repeat(64));
    expect(deployRes.ledger).toBe(6_423_900);
    expect(fetchCalls).toBe(1);
    expect(authHeaders[0]).toBe('Bearer test_channels_key');
    expect(lastRequestBody).toEqual({
      params: { func: validCreate.hostFunctionXdrBase64, auth: [] },
    });

    const transferFn = buildUsdcSacTransferHostFunction({
      tokenContract: STELLAR_PINNED_CONTRACTS.testnet.usdcSac,
      fromAddress: validCreate.contractAddress,
      toAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      amountStroops: 500_000_000n,
    }).toXdr('base64');

    await expect(
      proxy.submitHostFunction({
        network: 'stellar-testnet',
        funcXdr: transferFn,
        authXdrs: [],
        estimatedResourceFeeStroops: MAX_RESOURCE_FEE_STROOPS + 1n,
      })
    ).rejects.toThrow('SECURITY_BLOCK');

    const arbitraryContract = StrKey.encodeContract(new Uint8Array(32).fill(0x42));
    const arbitraryCall = xdr.HostFunction.hostFunctionTypeInvokeContract(
      new xdr.InvokeContractArgs({
        contractAddress: Address.fromString(arbitraryContract).toScAddress(),
        functionName: 'transfer',
        args: [],
      })
    ).toXdr('base64');
    await expect(
      proxy.submitHostFunction({
        network: 'stellar-testnet',
        funcXdr: arbitraryCall,
        authXdrs: [],
        estimatedResourceFeeStroops: 100_000n,
      })
    ).rejects.toThrow('SECURITY_BLOCK');

    const vulnerableCreate = xdr.HostFunction.hostFunctionTypeCreateContractV2(
      new xdr.CreateContractArgsV2({
        contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
          new xdr.ContractIdPreimageFromAddress({
            address: Address.fromString(
              STELLAR_PINNED_CONTRACTS.sharedDeployerAddress
            ).toScAddress(),
            salt: new Uint8Array(32).fill(1),
          })
        ),
        executable: xdr.ContractExecutable.contractExecutableWasm(
          Buffer.from('8537b8166c0078440a5324c12f6db48d6340d157c306a54c5ea81405abcc2611', 'hex')
        ),
        constructorArgs: [],
      })
    ).toXdr('base64');
    await expect(
      proxy.submitHostFunction({
        network: 'stellar-testnet',
        funcXdr: vulnerableCreate,
        authXdrs: [],
        estimatedResourceFeeStroops: 100_000n,
      })
    ).rejects.toThrow('SECURITY_BLOCK');

    const removePolicyCall = xdr.HostFunction.hostFunctionTypeInvokeContract(
      new xdr.InvokeContractArgs({
        contractAddress: Address.fromString(validCreate.contractAddress).toScAddress(),
        functionName: 'remove_policy',
        args: [xdr.ScVal.scvU32(1), xdr.ScVal.scvU32(0)],
      })
    ).toXdr('base64');
    await expect(
      proxy.submitHostFunction({
        network: 'stellar-testnet',
        funcXdr: removePolicyCall,
        authXdrs: [],
        estimatedResourceFeeStroops: 100_000n,
        allowedSmartAccountAddress: validCreate.contractAddress,
      })
    ).rejects.toThrow('SECURITY_BLOCK');

    const muxedContract = StrKey.encodeMuxedContract(new Uint8Array(40).fill(0x11));
    const muxedContractCall = xdr.HostFunction.hostFunctionTypeInvokeContract(
      new xdr.InvokeContractArgs({
        contractAddress: Address.fromString(muxedContract).toScAddress(),
        functionName: 'transfer',
        args: [],
      })
    ).toXdr('base64');
    await expect(
      proxy.submitHostFunction({
        network: 'stellar-testnet',
        funcXdr: muxedContractCall,
        authXdrs: [],
        estimatedResourceFeeStroops: 100_000n,
      })
    ).rejects.toThrow('SECURITY_BLOCK');

    expect(fetchCalls).toBe(1);

    const dedicatedFeePayer = Keypair.random();
    const rpcProxy = createSorobanRpcRelayerProxy({
      feePayerSecret: dedicatedFeePayer.secret(),
    });
    expect(rpcProxy.feePayerPublicKey).toBe(dedicatedFeePayer.publicKey());

    const sharedDeployerKeypair = Keypair.fromRawEd25519Seed(
      hash(new TextEncoder().encode('openzeppelin-smart-account-kit'))
    );
    expect(sharedDeployerKeypair.publicKey()).toBe(STELLAR_PINNED_CONTRACTS.sharedDeployerAddress);
    expect(() =>
      createSorobanRpcRelayerProxy({ feePayerSecret: sharedDeployerKeypair.secret() })
    ).toThrow('SECURITY_BLOCK');

    const cctpForwardXdr = buildCctpForwarderMintAndForwardHostFunction({
      network: 'stellar-testnet',
      message: new Uint8Array([1, 2, 3]),
      attestation: new Uint8Array([4, 5, 6]),
    }).toXdr('base64');
    expect(() =>
      validateRelayerHostFunction({
        network: 'stellar-testnet',
        funcXdrBase64: cctpForwardXdr,
        estimatedResourceFeeStroops: 100_000n,
      })
    ).toThrow('SECURITY_BLOCK');
    expect(
      validateRelayerHostFunction({
        network: 'stellar-testnet',
        funcXdrBase64: cctpForwardXdr,
        estimatedResourceFeeStroops: 100_000n,
        allowCctpContracts: true,
      })
    ).toEqual({
      kind: 'invoke_contract',
      contractAddress: STELLAR_PINNED_CONTRACTS.testnet.cctpForwarder,
      functionName: 'mint_and_forward',
    });

    const pluginEndpoints: string[] = [];
    const pluginApiKeyHeaders: Array<string | null> = [];
    const pluginProxy = createOpenZeppelinChannelsRelayerProxy({
      baseUrl: 'https://relayer.pasillo.internal',
      pluginId: 'channels',
      apiKey: 'relayer_plugin_secret',
      fetchImpl: (async (input, init) => {
        pluginEndpoints.push(String(input));
        pluginApiKeyHeaders.push(new Headers(init?.headers).get('x-api-key'));
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              transactionId: 'oz_plugin_tx_1',
              hash: 'c'.repeat(64),
              status: 'confirmed',
              latestLedger: 6_423_910,
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }) as typeof fetch,
    });
    const pluginRes = await pluginProxy.submitHostFunction({
      network: 'stellar-testnet',
      funcXdr: transferFn,
      authXdrs: [],
      estimatedResourceFeeStroops: 150_000n,
    });
    expect(pluginRes.txHash).toBe('c'.repeat(64));
    expect(pluginEndpoints[0]).toBe(
      'https://relayer.pasillo.internal/api/v1/plugins/channels/call'
    );
    expect(pluginApiKeyHeaders[0]).toBe('relayer_plugin_secret');

    const removeRuleFn = buildRemoveSessionContextRuleHostFunction({
      smartAccountAddress: validCreate.contractAddress,
      contextRuleId: 2,
      remainingDefaultAdminRules: 1,
      remainingActiveAdminSigners: 1,
    }).toXdr('base64');
    expect(
      validateRelayerHostFunction({
        network: 'stellar-testnet',
        funcXdrBase64: removeRuleFn,
        estimatedResourceFeeStroops: 100_000n,
        allowedSmartAccountAddress: validCreate.contractAddress,
      }).kind
    ).toBe('invoke_contract');
  });

  test('executes full vertical slice with real Soroban XDR, preimage-v1 signing, RPC balance read, and relayer submission', async () => {
    const relayedPayloads: Array<{
      funcXdr?: string;
      authXdrs?: readonly string[];
      estimatedResourceFeeStroops?: bigint;
    }> = [];
    const relayerProxy = createOpenZeppelinChannelsRelayerProxy({
      channelsClient: {
        async submitSorobanTransaction(request) {
          relayedPayloads.push({
            funcXdr: request.func,
            authXdrs: request.auth,
          });
          return {
            transactionId: 'tx_oz_slice_1',
            hash: 'b'.repeat(64),
            status: 'confirmed',
            latestLedger: 6_423_950,
          };
        },
      },
    });

    const adapter = createStellarWalletAdapter({
      mode: 'deterministic',
      relayerProxy,
    });
    const { keyPair, spkiBase64Url } = await generatePasskeyFixture();

    const account = await adapter.createAccount({
      customerId: 'cust_ana',
      network: 'stellar-testnet',
      passkey: {
        credentialId: 'cred_stellar_1',
        publicKeySpkiBase64Url: spkiBase64Url,
        rpId: 'approve.pasillo.app',
        counter: 0,
        createdAt: '2026-12-24T20:00:00.000Z',
      },
      recoveryGuardianIds: ['guardian_backup_1'],
    });
    expect(account.address).toMatch(/^C[A-Z2-7]{55}$/);
    expect(StrKey.isValidContract(account.address)).toBe(true);
    expect(account.codeHashOrWasmHash).toBe(STELLAR_PINNED_CONTRACTS.accountWasmHashV080);

    const deploymentArtifact = adapter.getDeploymentArtifact(account.address);
    expect(deploymentArtifact?.contractAddress).toBe(account.address);
    expect(deploymentArtifact?.hostFunctionXdrBase64.length).toBeGreaterThan(32);

    const intent: CanonicalTransferIntent = {
      intentId: 'wint_stellar_200',
      customerId: 'cust_ana',
      lane: 'customer_self_custody',
      actionKind: 'fiat_remittance_payout',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: account.address,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      recipientMemo: '200991',
      beneficiaryId: 'ben_mama_quito',
      amountMinor: '2000000000',
      feeMinor: '8000000',
      displayCurrency: 'USD',
      displayAmountCents: 20_000,
      displayFeeCents: 80,
      nonce: 'stellar_nonce_1',
      expiresAt: '2026-12-25T20:00:00.000Z',
      createdAt: '2026-12-24T20:00:00.000Z',
    };

    const prepared = await adapter.prepareTransaction({ account, intent });
    const parsedEnvelope = JSON.parse(prepared.unsignedPayload) as {
      scheme: string;
      hostFunctionXdr: string;
      authEntryXdr: string;
      authDigestPreimageXdr: string;
      authDigestBase64Url: string;
      contextRuleIds: number[];
    };
    expect(parsedEnvelope.scheme).toBe('preimage-v1');
    expect(parsedEnvelope.contextRuleIds).toEqual([0]);
    expect(xdr.HostFunction.fromXdr(parsedEnvelope.hostFunctionXdr, 'base64').type).toBe(
      'hostFunctionTypeInvokeContract'
    );
    expect(
      xdr.SorobanAuthorizationEntry.fromXdr(parsedEnvelope.authEntryXdr, 'base64').credentials.type
    ).toBe('sorobanCredentialsAddress');

    const sim = await adapter.simulateTransaction({ prepared });
    expect(sim.ok).toBe(true);
    expect(sim.sponsorAbsorbsGas).toBe(true);

    const signed = await signWebAuthnChallenge({
      privateKey: keyPair.privateKey,
      challengeBase64Url: parsedEnvelope.authDigestBase64Url,
      rpId: 'approve.pasillo.app',
      origin: 'https://approve.pasillo.app',
      asDer: true,
    });

    const submitted = await adapter.submitTransaction({
      prepared,
      simulation: sim,
      authorization: {
        method: 'passkey_webauthn',
        proof: {
          credentialId: 'cred_stellar_1',
          clientDataJSONBase64Url: bytesToBase64Url(signed.clientDataBytes),
          authenticatorDataBase64Url: bytesToBase64Url(signed.authData),
          signatureBase64Url: bytesToBase64Url(signed.sig),
          expectedOrigin: 'https://approve.pasillo.app',
          expectedRpId: 'approve.pasillo.app',
        },
      },
    });
    expect(submitted.status).toBe('confirmed');
    expect(submitted.txHash).toBe('b'.repeat(64));
    expect(submitted.explorerUrl).toContain('stellar.expert/explorer/testnet/tx/');
    expect(relayedPayloads.length).toBe(1);
    expect(relayedPayloads[0]?.funcXdr).toBe(parsedEnvelope.hostFunctionXdr);
    expect(relayedPayloads[0]?.authXdrs?.length).toBe(1);

    const relayedSignedEntry = xdr.SorobanAuthorizationEntry.fromXdr(
      relayedPayloads[0]?.authXdrs?.[0] ?? '',
      'base64'
    );
    expect(
      relayedSignedEntry.credentials.type === 'sorobanCredentialsAddress'
        ? relayedSignedEntry.credentials.address.signature.type
        : ''
    ).toBe('scvMap');

    const status = await adapter.getTransactionStatus({
      network: 'stellar-testnet',
      txHash: submitted.txHash,
    });
    expect(status.status).toBe('confirmed');

    const rpcBalanceAdapter = createStellarWalletAdapter({
      mode: 'rpc',
      fetchImpl: (async (_url, init) => {
        const req = JSON.parse(String(init?.body)) as { method: string };
        expect(req.method).toBe('simulateTransaction');
        const retvalXdr = nativeToScVal(123_450_000n, { type: 'i128' }).toXdr('base64');
        expect(scValToNative(xdr.ScVal.fromXdr(retvalXdr, 'base64'))).toBe(123_450_000n);
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: {
              latestLedger: 6_423_960,
              minResourceFee: '100000',
              results: [{ xdr: retvalXdr, auth: [] }],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }) as typeof fetch,
    });
    const rpcBalances = await rpcBalanceAdapter.getBalances({ account });
    expect(rpcBalances).toEqual([
      {
        asset: 'USDC',
        decimals: 7,
        rawAmount: '123450000',
        displayCurrency: 'USD',
        displayAmountCents: 1_234,
      },
    ]);

    const recovery = await adapter.initiateRecovery({
      customerId: 'cust_ana',
      accountAddress: account.address,
      network: 'stellar-testnet',
      newPasskey: {
        credentialId: 'cred_new_device',
        publicKeySpkiBase64Url: spkiBase64Url,
        rpId: 'approve.pasillo.app',
        counter: 0,
        createdAt: '2026-12-24T20:10:00.000Z',
      },
      guardianApprovals: ['guardian_backup_1'],
      timelockSeconds: 86_400,
      reason: 'lost_device',
    });
    expect(recovery.status).toBe('timelocked');
  });
});
