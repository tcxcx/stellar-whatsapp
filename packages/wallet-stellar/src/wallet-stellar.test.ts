import {
  encodeRawP256SignatureToDer,
  generatePasskeyFixture,
  signWebAuthnChallenge,
} from './testing/passkeys';
import { describe, expect, test } from 'bun:test';
import {
  Address,
  Asset,
  hash,
  Keypair,
  nativeToScVal,
  scValToNative,
  StrKey,
  Transaction,
  xdr,
} from '@stellar/stellar-sdk';
import { bytesToBase64Url, type CanonicalTransferIntent } from '@stellar-whatsapp/wallet-core';
import {
  assertAdminRuleSurvival,
  assertApprovedAccountWasmHash,
  assertSafeSessionRuleRemoval,
  attachWebAuthnSignatureToAuthEntry,
  buildCctpDepositForBurnHostFunction,
  buildCctpForwarderMintAndForwardHostFunction,
  buildCctpReceiveMessageHostFunction,
  buildCreateContractV2HostFunction,
  buildRemoveSessionContextRuleHostFunction,
  buildUnsignedApproveAuthEntry,
  buildUnsignedDepositForBurnAuthEntry,
  buildUnsignedTransferAuthEntry,
  buildUsdcSacApproveHostFunction,
  buildUsdcSacTransferHostFunction,
  buildWebAuthnKeyData,
  computePreimageV1AuthDigest,
  createOpenZeppelinChannelsRelayerProxy,
  createSorobanRpcRelayerProxy,
  createStellarRelayerFromEnv,
  createStellarWalletAdapter,
  credentialIdToBytes,
  DEFAULT_OZ_CHANNELS_TESTNET_URL,
  deriveSmartAccountContractId,
  encodeEvmAddressToBytes32,
  encodeMuxedAccountAddress,
  getStellarYieldVault,
  MAX_RESOURCE_FEE_STROOPS,
  normalizeP256SignatureLowS,
  renewStellarAuthorization,
  spkiBase64UrlToUncompressedP256,
  STELLAR_PINNED_CONTRACTS,
  validateRelayerHostFunction,
} from './index';

const SECP256R1_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const SECP256R1_HALF_ORDER = SECP256R1_ORDER >> 1n;

const DEFAULT_TEST_SOROBAN_FETCH: typeof fetch = (async (
  _input: RequestInfo | URL,
  init?: RequestInit
) => {
  if (String(_input).includes('/transactions/')) return new Response(null, { status: 404 });
  const body = JSON.parse(String(init?.body ?? '{}')) as { method?: string };
  if (body.method === 'getLatestLedger') {
    return new Response(
      JSON.stringify({ jsonrpc: '2.0', id: 1, result: { sequence: 6_500_000 } }),
      {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }
    );
  }
  if (body.method === 'simulateTransaction') {
    return new Response(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        result: {
          latestLedger: 6_499_900,
          minResourceFee: '145000',
          results: [{ xdr: 'AAAAAQ==' }],
        },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { entries: [] } }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}) as typeof fetch;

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
    const adapter = createStellarWalletAdapter({ defaultSignatureExpirationLedger: 6_500_000 });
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
    expect(deployRes.status).toBe('confirmed');
    expect(deployRes.ledger).toBeUndefined();
    expect(fetchCalls).toBe(1);
    expect(authHeaders[0]).toBe('Bearer test_channels_key');
    expect(lastRequestBody).toEqual({
      params: { func: validCreate.hostFunctionXdrBase64, auth: [], skipWait: true },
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

  test.each([
    ['confirmed', 'confirmed', 'USDC'],
    ['confirmed', 'confirmed', 'EURC'],
    ['pending', 'submitted', 'EURC'],
    ['failed', 'submitted', 'USDC'],
  ] as const)(
    'passkey transfer %s yields %s for %s',
    async (relayStatus, expectedStatus, asset) => {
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
              status: relayStatus,
              latestLedger: 6_423_950,
            };
          },
        },
      });

      const adapter = createStellarWalletAdapter({
        defaultSignatureExpirationLedger: 6_500_000,
        fetchImpl: DEFAULT_TEST_SOROBAN_FETCH,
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
      });
      expect(account.recoveryGuardianIds).toEqual([]);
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
        asset,
        assetDecimals: 7,
        recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
        beneficiaryId: 'ben_mama_quito',
        amountMinor: '2000000000',
        feeMinor: '8000000',
        displayCurrency: asset === 'EURC' ? 'EUR' : 'USD',
        displayAmountCents: 20_000,
        displayFeeCents: 80,
        nonce: 'stellar_nonce_1',
        expiresAt: '2026-12-25T20:00:00.000Z',
        createdAt: '2026-12-24T20:00:00.000Z',
      };

      await expect(
        adapter.prepareTransaction({
          account,
          intent: { ...intent, network: 'stellar-mainnet' },
        })
      ).rejects.toThrow('account');
      await expect(
        adapter.prepareTransaction({
          account,
          intent: { ...intent, walletAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcSac },
        })
      ).rejects.toThrow('account');

      await expect(
        adapter.prepareTransaction({ account, intent: { ...intent, recipientMemo: '200991' } })
      ).rejects.toThrow('MEMO_UNSUPPORTED');
      const recipientAddress = encodeMuxedAccountAddress(intent.recipientAddress, '200991');
      await expect(
        adapter.prepareTransaction({
          account,
          intent: { ...intent, recipientAddress, recipientMemo: '123' },
        })
      ).rejects.toThrow('MEMO_UNSUPPORTED');
      await expect(
        adapter.prepareTransaction({
          account,
          intent: { ...intent, recipientAddress, recipientMemo: '200991' },
        })
      ).resolves.toBeDefined();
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
      const net = STELLAR_PINNED_CONTRACTS.testnet;
      const tokenContract = new Asset(
        asset,
        asset === 'EURC' ? net.eurcClassicIssuer : net.usdcClassicIssuer
      ).contractId(net.networkPassphrase);
      const transfer = xdr.HostFunction.fromXdr(parsedEnvelope.hostFunctionXdr, 'base64');
      if (transfer.type !== 'hostFunctionTypeInvokeContract')
        throw new Error('Expected a transfer');
      expect(Address.fromScAddress(transfer.invokeContract.contractAddress).toString()).toBe(
        tokenContract
      );
      const signedTransfer = xdr.SorobanAuthorizationEntry.fromXdr(
        parsedEnvelope.authEntryXdr,
        'base64'
      ).rootInvocation.function;
      if (signedTransfer.type !== 'sorobanAuthorizedFunctionTypeContractFn')
        throw new Error('Expected an authorized transfer');
      expect(signedTransfer.contractFn.toXdr('base64')).toBe(
        transfer.invokeContract.toXdr('base64')
      );
      expect(xdr.HostFunction.fromXdr(parsedEnvelope.hostFunctionXdr, 'base64').type).toBe(
        'hostFunctionTypeInvokeContract'
      );
      expect(
        xdr.SorobanAuthorizationEntry.fromXdr(parsedEnvelope.authEntryXdr, 'base64').credentials
          .type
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
      expect(submitted.status).toBe(expectedStatus);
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
      expect(status.status).toBe(expectedStatus === 'submitted' ? 'pending' : expectedStatus);

      const rpcBalanceAdapter = createStellarWalletAdapter({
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
        {
          asset: 'EURC',
          decimals: 7,
          rawAmount: '123450000',
          displayCurrency: 'EUR',
          displayAmountCents: 1_234,
        },
      ]);
    }
  );

  test('encodes EVM addresses to bytes32 and builds passkey-signed USDC_SAC.approve and CCTP deposit_for_burn XDR', async () => {
    const evmRecipient = '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01';
    const recipientBytes32 = encodeEvmAddressToBytes32(evmRecipient);
    expect(recipientBytes32.length).toBe(32);
    expect(Array.from(recipientBytes32.subarray(0, 12))).toEqual(
      Array.from({ length: 12 }, () => 0)
    );
    expect(Buffer.from(recipientBytes32.subarray(12)).toString('hex')).toBe(
      evmRecipient.slice(2).toLowerCase()
    );

    expect(() => encodeEvmAddressToBytes32('1234567890abcdef1234567890abcdef12345678')).toThrow();
    expect(() => encodeEvmAddressToBytes32('0x1234')).toThrow();
    expect(() => encodeEvmAddressToBytes32('0xzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz')).toThrow();
    expect(() => encodeEvmAddressToBytes32(` ${evmRecipient}`)).toThrow();

    const { keyPair, spkiBase64Url } = await generatePasskeyFixture();
    const pub65 = await spkiBase64UrlToUncompressedP256(spkiBase64Url);
    const credBytes = credentialIdToBytes('cred_cctp_burn_passkey');
    const smartAccountAddress = deriveSmartAccountContractId({
      credentialId: credBytes,
      deployerPublicKey: STELLAR_PINNED_CONTRACTS.sharedDeployerAddress,
      networkPassphrase: STELLAR_PINNED_CONTRACTS.testnet.networkPassphrase,
    });
    const muxedContract = StrKey.encodeMuxedContract(new Uint8Array(40).fill(0x22));

    const approveFn = buildUsdcSacApproveHostFunction({
      tokenContract: STELLAR_PINNED_CONTRACTS.testnet.usdcSac,
      fromAddress: smartAccountAddress,
      spenderAddress: STELLAR_PINNED_CONTRACTS.testnet.tokenMessengerMinter,
      amountStroops: 2_500_000_000n,
      expirationLedger: 6_505_000,
    });
    expect(approveFn.type).toBe('hostFunctionTypeInvokeContract');
    if (approveFn.type !== 'hostFunctionTypeInvokeContract') {
      throw new Error('Expected invokeContract for approveFn');
    }
    expect(Address.fromScAddress(approveFn.invokeContract.contractAddress).toString()).toBe(
      STELLAR_PINNED_CONTRACTS.testnet.usdcSac
    );
    expect(approveFn.invokeContract.functionName.toString()).toBe('approve');
    expect(approveFn.invokeContract.args.length).toBe(4);
    expect(
      approveFn.invokeContract.args[0]?.type === 'scvAddress'
        ? Address.fromScAddress(approveFn.invokeContract.args[0].address).toString()
        : ''
    ).toBe(smartAccountAddress);
    expect(
      approveFn.invokeContract.args[1]?.type === 'scvAddress'
        ? Address.fromScAddress(approveFn.invokeContract.args[1].address).toString()
        : ''
    ).toBe(STELLAR_PINNED_CONTRACTS.testnet.tokenMessengerMinter);
    const approveAmountArg = approveFn.invokeContract.args[2];
    if (!approveAmountArg) {
      throw new Error('Expected amount arg in approve host function.');
    }
    expect(scValToNative(approveAmountArg)).toBe(2_500_000_000n);
    expect(
      approveFn.invokeContract.args[3]?.type === 'scvU32'
        ? approveFn.invokeContract.args[3].u32
        : -1
    ).toBe(6_505_000);

    expect(() =>
      buildUsdcSacApproveHostFunction({
        tokenContract: STELLAR_PINNED_CONTRACTS.testnet.usdcSac,
        fromAddress: smartAccountAddress,
        spenderAddress: STELLAR_PINNED_CONTRACTS.testnet.tokenMessengerMinter,
        amountStroops: -1n,
        expirationLedger: 6_505_000,
      })
    ).toThrow();
    expect(() =>
      buildUsdcSacApproveHostFunction({
        tokenContract: STELLAR_PINNED_CONTRACTS.testnet.usdcSac,
        fromAddress: muxedContract,
        spenderAddress: STELLAR_PINNED_CONTRACTS.testnet.tokenMessengerMinter,
        amountStroops: 100n,
        expirationLedger: 6_505_000,
      })
    ).toThrow('SECURITY_BLOCK');

    const approveAuthEntry = buildUnsignedApproveAuthEntry({
      smartAccountAddress,
      tokenContract: STELLAR_PINNED_CONTRACTS.testnet.usdcSac,
      spenderAddress: STELLAR_PINNED_CONTRACTS.testnet.tokenMessengerMinter,
      amountStroops: 2_500_000_000n,
      expirationLedger: 6_505_000,
      nonce: 101n,
      signatureExpirationLedger: 6_500_720,
    });
    const approveDigest = computePreimageV1AuthDigest({
      networkPassphrase: STELLAR_PINNED_CONTRACTS.testnet.networkPassphrase,
      authEntry: approveAuthEntry,
      expirationLedger: 6_500_720,
      contextRuleIds: [0],
    });
    const approveAssertion = await signWebAuthnChallenge({
      privateKey: keyPair.privateKey,
      challengeBase64Url: approveDigest.authDigestBase64Url,
      rpId: 'approve.pasillo.app',
      origin: 'https://approve.pasillo.app',
      asDer: true,
    });
    const signedApprove = attachWebAuthnSignatureToAuthEntry({
      authEntry: approveAuthEntry,
      webAuthnVerifier: STELLAR_PINNED_CONTRACTS.testnet.webAuthnVerifier,
      publicKeyUncompressed65: pub65,
      credentialIdBytes: credBytes,
      expirationLedger: 6_500_720,
      contextRuleIds: [0],
      authenticatorData: approveAssertion.authData,
      clientDataJSON: approveAssertion.clientDataBytes,
      signature: approveAssertion.sig,
    });
    const decodedSignedApprove = xdr.SorobanAuthorizationEntry.fromXdr(
      signedApprove.signedAuthEntryXdrBase64,
      'base64'
    );
    expect(
      decodedSignedApprove.rootInvocation.function.type ===
        'sorobanAuthorizedFunctionTypeContractFn'
        ? decodedSignedApprove.rootInvocation.function.contractFn.functionName.toString()
        : ''
    ).toBe('approve');
    expect(
      decodedSignedApprove.credentials.type === 'sorobanCredentialsAddress'
        ? decodedSignedApprove.credentials.address.signature.type
        : ''
    ).toBe('scvMap');

    const burnFn = buildCctpDepositForBurnHostFunction({
      network: 'stellar-testnet',
      callerAddress: smartAccountAddress,
      amountStroops: 2_500_000_000n,
      destinationDomain: 26,
      mintRecipientEvmAddress: evmRecipient,
    });
    expect(burnFn.type).toBe('hostFunctionTypeInvokeContract');
    if (burnFn.type !== 'hostFunctionTypeInvokeContract') {
      throw new Error('Expected invokeContract for burnFn');
    }
    expect(Address.fromScAddress(burnFn.invokeContract.contractAddress).toString()).toBe(
      STELLAR_PINNED_CONTRACTS.testnet.tokenMessengerMinter
    );
    expect(burnFn.invokeContract.functionName.toString()).toBe('deposit_for_burn');
    expect(burnFn.invokeContract.args.length).toBe(8);
    expect(
      burnFn.invokeContract.args[0]?.type === 'scvAddress'
        ? Address.fromScAddress(burnFn.invokeContract.args[0].address).toString()
        : ''
    ).toBe(smartAccountAddress);
    const burnAmountArg = burnFn.invokeContract.args[1];
    const burnMaxFeeArg = burnFn.invokeContract.args[6];
    if (!burnAmountArg || !burnMaxFeeArg) {
      throw new Error('Expected amount and max_fee args in deposit_for_burn host function.');
    }
    expect(scValToNative(burnAmountArg)).toBe(2_500_000_000n);
    expect(
      burnFn.invokeContract.args[2]?.type === 'scvU32' ? burnFn.invokeContract.args[2].u32 : -1
    ).toBe(26);
    expect(
      burnFn.invokeContract.args[3]?.type === 'scvBytes'
        ? Buffer.from(burnFn.invokeContract.args[3].bytes.toBytes()).toString('hex')
        : ''
    ).toBe(Buffer.from(recipientBytes32).toString('hex'));
    expect(
      burnFn.invokeContract.args[4]?.type === 'scvAddress'
        ? Address.fromScAddress(burnFn.invokeContract.args[4].address).toString()
        : ''
    ).toBe(STELLAR_PINNED_CONTRACTS.testnet.usdcSac);
    expect(
      burnFn.invokeContract.args[5]?.type === 'scvBytes'
        ? Buffer.from(burnFn.invokeContract.args[5].bytes.toBytes()).toString('hex')
        : ''
    ).toBe('00'.repeat(32));
    expect(scValToNative(burnMaxFeeArg)).toBe(0n);
    expect(
      burnFn.invokeContract.args[7]?.type === 'scvU32' ? burnFn.invokeContract.args[7].u32 : -1
    ).toBe(1000);

    const customDestCaller = encodeEvmAddressToBytes32(
      '0x1111111111111111111111111111111111111111'
    );
    const burnAuthEntry = buildUnsignedDepositForBurnAuthEntry({
      network: 'stellar-testnet',
      smartAccountAddress,
      amountStroops: '2500000000',
      destinationDomain: 26,
      mintRecipientEvmAddress: evmRecipient,
      destinationCallerBytes32: customDestCaller,
      maxFeeStroops: '500000',
      minFinalityThreshold: 2000,
      nonce: 102n,
      signatureExpirationLedger: 6_500_720,
    });
    const burnDigest = computePreimageV1AuthDigest({
      networkPassphrase: STELLAR_PINNED_CONTRACTS.testnet.networkPassphrase,
      authEntry: burnAuthEntry,
      expirationLedger: 6_500_720,
      contextRuleIds: [0],
    });
    const burnAssertion = await signWebAuthnChallenge({
      privateKey: keyPair.privateKey,
      challengeBase64Url: burnDigest.authDigestBase64Url,
      rpId: 'approve.pasillo.app',
      origin: 'https://approve.pasillo.app',
      signCount: 2,
      asDer: true,
    });
    const signedBurn = attachWebAuthnSignatureToAuthEntry({
      authEntry: burnAuthEntry,
      webAuthnVerifier: STELLAR_PINNED_CONTRACTS.testnet.webAuthnVerifier,
      publicKeyUncompressed65: pub65,
      credentialIdBytes: credBytes,
      expirationLedger: 6_500_720,
      contextRuleIds: [0],
      authenticatorData: burnAssertion.authData,
      clientDataJSON: burnAssertion.clientDataBytes,
      signature: burnAssertion.sig,
    });
    const decodedSignedBurn = xdr.SorobanAuthorizationEntry.fromXdr(
      signedBurn.signedAuthEntryXdrBase64,
      'base64'
    );
    expect(
      decodedSignedBurn.rootInvocation.function.type === 'sorobanAuthorizedFunctionTypeContractFn'
        ? decodedSignedBurn.rootInvocation.function.contractFn.functionName.toString()
        : ''
    ).toBe('deposit_for_burn');
    expect(
      decodedSignedBurn.credentials.type === 'sorobanCredentialsAddress'
        ? decodedSignedBurn.credentials.address.signature.type
        : ''
    ).toBe('scvMap');

    expect(() =>
      buildCctpDepositForBurnHostFunction({
        network: 'stellar-testnet',
        callerAddress: smartAccountAddress,
        amountStroops: 0n,
        destinationDomain: 26,
        mintRecipientEvmAddress: evmRecipient,
      })
    ).toThrow();
    expect(() =>
      buildCctpDepositForBurnHostFunction({
        network: 'stellar-testnet',
        callerAddress: smartAccountAddress,
        amountStroops: 1_000n,
        destinationDomain: 26,
        mintRecipientEvmAddress: evmRecipient,
        maxFeeStroops: -1n,
      })
    ).toThrow();
    expect(() =>
      buildCctpDepositForBurnHostFunction({
        network: 'stellar-testnet',
        callerAddress: smartAccountAddress,
        amountStroops: 1_000n,
        destinationDomain: 26,
        mintRecipientEvmAddress: evmRecipient,
        maxFeeStroops: 1_000n,
      })
    ).toThrow();
    expect(() =>
      buildCctpDepositForBurnHostFunction({
        network: 'stellar-testnet',
        callerAddress: smartAccountAddress,
        amountStroops: 1_000n,
        destinationDomain: 26,
        mintRecipientEvmAddress: '0x0000000000000000000000000000000000000000',
      })
    ).toThrow();
    expect(() =>
      buildCctpDepositForBurnHostFunction({
        network: 'stellar-testnet',
        callerAddress: muxedContract,
        amountStroops: 1_000n,
        destinationDomain: 26,
        mintRecipientEvmAddress: evmRecipient,
      })
    ).toThrow('SECURITY_BLOCK');
    expect(() =>
      buildCctpDepositForBurnHostFunction({
        network: 'stellar-testnet',
        callerAddress: smartAccountAddress,
        amountStroops: 1_000n,
        destinationDomain: 26,
        mintRecipientEvmAddress: evmRecipient,
        burnToken: muxedContract,
      })
    ).toThrow('SECURITY_BLOCK');
  });

  test('validateRelayerHostFunction gates USDC_SAC.approve by TokenMessengerMinter spender and allowCctpContracts', () => {
    const smartAccountAddress = deriveSmartAccountContractId({
      credentialId: 'cred_relayer_cctp_gate',
      deployerPublicKey: STELLAR_PINNED_CONTRACTS.sharedDeployerAddress,
      networkPassphrase: STELLAR_PINNED_CONTRACTS.testnet.networkPassphrase,
    });
    const evmRecipient = '0x1234567890abcdef1234567890abcdef12345678';

    const validApproveXdr = buildUsdcSacApproveHostFunction({
      tokenContract: STELLAR_PINNED_CONTRACTS.testnet.usdcSac,
      fromAddress: smartAccountAddress,
      spenderAddress: STELLAR_PINNED_CONTRACTS.testnet.tokenMessengerMinter,
      amountStroops: 1_000_000_000n,
      expirationLedger: 6_510_000,
    }).toXdr('base64');

    const rogueContractSpender = StrKey.encodeContract(new Uint8Array(32).fill(0x99));
    const rogueApproveXdr = buildUsdcSacApproveHostFunction({
      tokenContract: STELLAR_PINNED_CONTRACTS.testnet.usdcSac,
      fromAddress: smartAccountAddress,
      spenderAddress: rogueContractSpender,
      amountStroops: 1_000_000_000n,
      expirationLedger: 6_510_000,
    }).toXdr('base64');

    const rogueAccountApproveXdr = buildUsdcSacApproveHostFunction({
      tokenContract: STELLAR_PINNED_CONTRACTS.testnet.usdcSac,
      fromAddress: smartAccountAddress,
      spenderAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      amountStroops: 1_000_000_000n,
      expirationLedger: 6_510_000,
    }).toXdr('base64');

    const validBurnXdr = buildCctpDepositForBurnHostFunction({
      network: 'stellar-testnet',
      callerAddress: smartAccountAddress,
      amountStroops: 1_000_000_000n,
      destinationDomain: 26,
      mintRecipientEvmAddress: evmRecipient,
    }).toXdr('base64');

    const rogueBurnTokenXdr = buildCctpDepositForBurnHostFunction({
      network: 'stellar-testnet',
      callerAddress: smartAccountAddress,
      amountStroops: 1_000_000_000n,
      destinationDomain: 26,
      mintRecipientEvmAddress: evmRecipient,
      burnToken: rogueContractSpender,
    }).toXdr('base64');

    expect(() =>
      validateRelayerHostFunction({
        network: 'stellar-testnet',
        funcXdrBase64: validApproveXdr,
        estimatedResourceFeeStroops: 100_000n,
      })
    ).toThrow('SECURITY_BLOCK');

    expect(() =>
      validateRelayerHostFunction({
        network: 'stellar-testnet',
        funcXdrBase64: validBurnXdr,
        estimatedResourceFeeStroops: 100_000n,
      })
    ).toThrow('SECURITY_BLOCK');

    expect(
      validateRelayerHostFunction({
        network: 'stellar-testnet',
        funcXdrBase64: validApproveXdr,
        estimatedResourceFeeStroops: 100_000n,
        allowCctpContracts: true,
      })
    ).toEqual({
      kind: 'invoke_contract',
      contractAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcSac,
      functionName: 'approve',
    });

    expect(
      validateRelayerHostFunction({
        network: 'stellar-testnet',
        funcXdrBase64: validBurnXdr,
        estimatedResourceFeeStroops: 100_000n,
        allowCctpContracts: true,
      })
    ).toEqual({
      kind: 'invoke_contract',
      contractAddress: STELLAR_PINNED_CONTRACTS.testnet.tokenMessengerMinter,
      functionName: 'deposit_for_burn',
    });

    expect(() =>
      validateRelayerHostFunction({
        network: 'stellar-testnet',
        funcXdrBase64: rogueApproveXdr,
        estimatedResourceFeeStroops: 100_000n,
        allowCctpContracts: true,
      })
    ).toThrow('SECURITY_BLOCK');

    expect(() =>
      validateRelayerHostFunction({
        network: 'stellar-testnet',
        funcXdrBase64: rogueAccountApproveXdr,
        estimatedResourceFeeStroops: 100_000n,
        allowCctpContracts: true,
      })
    ).toThrow('SECURITY_BLOCK');

    expect(() =>
      validateRelayerHostFunction({
        network: 'stellar-testnet',
        funcXdrBase64: rogueBurnTokenXdr,
        estimatedResourceFeeStroops: 100_000n,
        allowCctpContracts: true,
      })
    ).toThrow('SECURITY_BLOCK');

    expect(() =>
      validateRelayerHostFunction({
        network: 'stellar-testnet',
        funcXdrBase64: validBurnXdr,
        estimatedResourceFeeStroops: MAX_RESOURCE_FEE_STROOPS + 1n,
        allowCctpContracts: true,
      })
    ).toThrow('SECURITY_BLOCK');
  });

  test('hydratePasskey rehydrates passkey signing after Worker restart and deployAccount deploys idempotently', async () => {
    const { keyPair, spkiBase64Url } = await generatePasskeyFixture();
    const passkey = {
      credentialId: bytesToBase64Url(new Uint8Array(24).fill(0x5a)),
      publicKeySpkiBase64Url: spkiBase64Url,
      rpId: 'approve.pasillo.app',
      counter: 0,
      createdAt: '2026-12-24T20:00:00.000Z',
    };

    const unconfiguredAdapter = createStellarWalletAdapter({
      defaultSignatureExpirationLedger: 6_500_000,
    });
    const account = await unconfiguredAdapter.createAccount({
      customerId: 'cust_restart',
      network: 'stellar-testnet',
      passkey,
    });
    expect(account.deployed).toBe(false);
    expect(await unconfiguredAdapter.deployAccount({ account, passkey })).toEqual({
      deployed: false,
    });

    const submittedFuncs: string[] = [];
    let ledgerEntryExists = false;
    let providerStatus = 'CONFIRMED';
    let simulateAlreadyExistsError = false;

    const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { method?: string };
      if (body.method === 'simulateTransaction')
        return Response.json({
          jsonrpc: '2.0',
          id: 1,
          result: {
            latestLedger: 6300000,
            minResourceFee: '210000',
            results: [{ xdr: 'AAAAAQ==' }],
          },
        });
      if (body.method === 'getLedgerEntries') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: { entries: ledgerEntryExists ? [{ xdr: 'AAAA' }] : [] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({ jsonrpc: '2.0', id: 1, result: { sequence: 6_500_000 } }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }) as typeof fetch;

    const relayerProxy = createOpenZeppelinChannelsRelayerProxy({
      channelsClient: {
        async submitSorobanTransaction(req) {
          submittedFuncs.push(req.func);
          if (simulateAlreadyExistsError) {
            throw new Error('Simulation failed: contract already exists on ledger');
          }
          return {
            hash: 'a'.repeat(64),
            latestLedger: 6_500_010,
            status: providerStatus,
            transactionId: 'tx_deploy_1',
          };
        },
      },
    });

    const restartedAdapter = createStellarWalletAdapter({
      relayerProxy,
      fetchImpl: mockFetch,
    });
    expect(restartedAdapter.getRegisteredPasskey(account.address)).toBeUndefined();
    await restartedAdapter.hydratePasskey(account.address, passkey);
    expect(restartedAdapter.getRegisteredPasskey(account.address)).toEqual(passkey);

    const deployed = await restartedAdapter.deployAccount({ account, passkey });
    expect(deployed).toEqual({
      deployed: true,
      txHash: 'a'.repeat(64),
      status: 'confirmed',
      alreadyDeployed: false,
    });
    expect(submittedFuncs).toHaveLength(1);
    const decodedDeployFn = xdr.HostFunction.fromXdr(submittedFuncs[0] as string, 'base64');
    expect(decodedDeployFn.type).toBe('hostFunctionTypeCreateContractV2');

    ledgerEntryExists = true;
    await expect(restartedAdapter.deployAccount({ account, passkey })).rejects.toThrow(
      'contract instance'
    );
    expect(submittedFuncs).toHaveLength(1);

    ledgerEntryExists = false;
    simulateAlreadyExistsError = true;
    await expect(restartedAdapter.deployAccount({ account, passkey })).rejects.toThrow(
      'Unable to verify the Channels transaction hash.'
    );
    simulateAlreadyExistsError = false;
    providerStatus = 'PENDING';
    expect(await restartedAdapter.deployAccount({ account, passkey })).toMatchObject({
      deployed: false,
      status: 'submitted',
      txHash: 'a'.repeat(64),
    });
    providerStatus = 'FAILED';
    expect(await restartedAdapter.deployAccount({ account, passkey })).toMatchObject({
      deployed: false,
      status: 'submitted',
      txHash: 'a'.repeat(64),
    });

    const intent: CanonicalTransferIntent = {
      intentId: 'wint_rehydrate_1',
      customerId: 'cust_restart',
      lane: 'customer_self_custody',
      actionKind: 'fiat_remittance_payout',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: account.address,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      beneficiaryId: 'ben_1',
      amountMinor: '100000000',
      feeMinor: '0',
      displayCurrency: 'USD',
      displayAmountCents: 1_000,
      displayFeeCents: 0,
      nonce: 'nonce_rehydrate_1',
      expiresAt: '2026-12-25T20:00:00.000Z',
      createdAt: '2026-12-24T20:00:00.000Z',
    };
    const prepared = await restartedAdapter.prepareTransaction({ account, intent });
    const parsedEnv = JSON.parse(prepared.unsignedPayload) as { authDigestBase64Url: string };
    const assertion = await signWebAuthnChallenge({
      privateKey: keyPair.privateKey,
      challengeBase64Url: parsedEnv.authDigestBase64Url,
      rpId: 'approve.pasillo.app',
      origin: 'https://approve.pasillo.app',
      signCount: 1,
      asDer: true,
    });

    providerStatus = 'CONFIRMED';
    const submitted = await restartedAdapter.submitTransaction({
      prepared,
      simulation: {
        ok: true,
        intentHash: prepared.intentHash,
        estimatedFeeStroopsOrWei: '145000',
        sponsorAbsorbsGas: true,
        expectedBalanceDeltaMinor: '-100000000',
        warnings: [],
        simulatedAt: '2026-12-24T20:01:00.000Z',
      },
      authorization: {
        method: 'passkey_webauthn',
        proof: {
          credentialId: passkey.credentialId,
          clientDataJSONBase64Url: bytesToBase64Url(assertion.clientDataBytes),
          authenticatorDataBase64Url: bytesToBase64Url(assertion.authData),
          signatureBase64Url: bytesToBase64Url(assertion.sig),
          expectedOrigin: 'https://approve.pasillo.app',
          expectedRpId: 'approve.pasillo.app',
        },
      },
    });
    expect(submitted.txHash).toBe('a'.repeat(64));
  });

  test('prepareCctpBurnSteps and submitSignedSorobanStep sign and relay approve + deposit_for_burn for Arc domain 26', async () => {
    const { keyPair, spkiBase64Url } = await generatePasskeyFixture();
    const passkey = {
      credentialId: bytesToBase64Url(new Uint8Array(24).fill(0x7c)),
      publicKeySpkiBase64Url: spkiBase64Url,
      rpId: 'approve.pasillo.app',
      counter: 0,
      createdAt: '2026-12-24T20:00:00.000Z',
    };
    const arcRecipient = '0x1234567890abcdef1234567890abcdef12345678';
    const relayedCalls: Array<{ func: string; auth: string[] }> = [];

    const relayerProxy = createOpenZeppelinChannelsRelayerProxy({
      allowCctpContracts: false,
      channelsClient: {
        async submitSorobanTransaction(req) {
          relayedCalls.push({ func: req.func, auth: [...req.auth] });
          const idx = relayedCalls.length;
          return {
            hash: `${idx}`.repeat(64),
            latestLedger: 6_500_200 + idx,
            status: idx === 1 ? 'CONFIRMED' : 'PENDING',
            transactionId: `cctp_tx_${idx}`,
          };
        },
      },
    });

    const invocations: { xdr: string; auth: number; mode: string }[] = [];
    const adapter = createStellarWalletAdapter({
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        if (body.method !== 'simulateTransaction') throw new Error('Expected simulation');
        const transaction = new Transaction(
          body.params.transaction,
          STELLAR_PINNED_CONTRACTS.testnet.networkPassphrase
        );
        const op = transaction.operations[0];
        if (op?.type !== 'invokeHostFunction') throw new Error('No invocation');
        invocations.push({
          xdr: op.func.toXdr('base64'),
          auth: op.auth?.length ?? 0,
          mode: body.params.authMode,
        });
        return Response.json({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            latestLedger: 6_499_950,
            minResourceFee: '202345',
            results: [{ xdr: xdr.ScVal.scvVoid().toXdr('base64') }],
          },
        });
      },
      defaultSignatureExpirationLedger: 6_500_000,
      relayerProxy,
    });
    const account = await adapter.createAccount({
      customerId: 'cust_cctp',
      network: 'stellar-testnet',
      passkey,
    });

    const intent: CanonicalTransferIntent = {
      intentId: 'wint_cctp_1',
      customerId: 'cust_cctp',
      lane: 'customer_self_custody',
      actionKind: 'cross_chain_cctp_rebalance',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: account.address,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.tokenMessengerMinter,
      beneficiaryId: 'self_arc',
      amountMinor: '2500000000',
      feeMinor: '0',
      displayCurrency: 'USD',
      displayAmountCents: 25_000,
      displayFeeCents: 0,
      nonce: 'nonce_cctp_bundle_1',
      expiresAt: '2026-12-25T20:00:00.000Z',
      createdAt: '2026-12-24T20:00:00.000Z',
    };

    const bundle = await adapter.prepareCctpBurnSteps({
      account,
      intent,
      arcRecipientAddress: arcRecipient,
      maxFeeStroops: '100000',
    });

    expect(bundle.payloadEncoding).toBe('soroban-auth-xdr');
    expect(bundle.sponsorMode).toBe('oz-channels');
    expect(bundle.steps).toHaveLength(2);
    const [approveStep, burnStep] = bundle.steps;
    expect(await adapter.simulateTransaction({ prepared: bundle })).toMatchObject({
      ok: true,
      coverage: 'first_step',
      expectedBalanceDeltaMinor: '0',
      estimatedFeeStroopsOrWei: '202345',
    });
    expect(invocations).toEqual([{ xdr: approveStep.hostFunctionXdr, auth: 0, mode: 'record' }]);
    for (const result of [
      {},
      { latestLedger: 5 },
      { latestLedger: 6, minResourceFee: '1000', results: [] },
      { latestLedger: 5, minResourceFee: '1000', results: [{ xdr: 'not xdr' }] },
      { latestLedger: 5, minResourceFee: '-1', results: [{ xdr: 'AAAAAQ==' }] },
      { latestLedger: 5, minResourceFee: '1000001', results: [{ xdr: 'AAAAAQ==' }] },
      {
        latestLedger: 5,
        minResourceFee: '12',
        results: [{ xdr: 'AAAAAQ==' }],
        restorePreamble: {},
      },
      { error: 'unavailable' },
      { latestLedger: 6500001, minResourceFee: '245', results: [{ xdr: 'AAAAAQ==' }] },
    ]) {
      const broken = createStellarWalletAdapter({
        fetchImpl: async () => Response.json({ jsonrpc: '2.0', id: 1, result }),
      });
      expect((await broken.simulateTransaction({ prepared: bundle })).ok).toBeFalse();
    }
    expect(
      (await adapter.simulateTransaction({ prepared: { ...bundle, unsignedPayload: '{}' } })).ok
    ).toBeFalse();
    expect(approveStep.kind).toBe('usdc_approve');
    expect(approveStep.functionName).toBe('approve');
    expect(approveStep.contractAddress).toBe(STELLAR_PINNED_CONTRACTS.testnet.usdcSac);
    expect(burnStep.kind).toBe('cctp_deposit_for_burn');
    expect(burnStep.functionName).toBe('deposit_for_burn');
    expect(burnStep.contractAddress).toBe(STELLAR_PINNED_CONTRACTS.testnet.tokenMessengerMinter);
    expect(burnStep.args['destinationDomain']).toBe(26);
    expect(burnStep.args['maxFeeStroops']).toBe('100000');
    expect(burnStep.args['minFinalityThreshold']).toBe(1000);
    expect(burnStep.args['mintRecipientBytes32Hex']).toBe(
      Buffer.from(encodeEvmAddressToBytes32(arcRecipient)).toString('hex')
    );
    expect(approveStep.authNonce).not.toBe(burnStep.authNonce);
    expect(approveStep.authDigestBase64Url).not.toBe(burnStep.authDigestBase64Url);

    const parsedBundle = JSON.parse(bundle.unsignedPayload) as {
      scheme: string;
      steps: unknown[];
    };
    expect(parsedBundle.scheme).toBe('cctp-v2-stellar-bundle');
    expect(parsedBundle.steps).toHaveLength(2);

    const approveAssertion = await signWebAuthnChallenge({
      privateKey: keyPair.privateKey,
      challengeBase64Url: approveStep.authDigestBase64Url,
      rpId: 'approve.pasillo.app',
      origin: 'https://approve.pasillo.app',
      signCount: 1,
      asDer: true,
    });
    const approveRes = await adapter.submitSignedSorobanStep({
      network: 'stellar-testnet',
      accountAddress: account.address,
      intentHash: bundle.intentHash,
      step: approveStep,
      passkey,
      proof: {
        credentialId: passkey.credentialId,
        clientDataJSONBase64Url: bytesToBase64Url(approveAssertion.clientDataBytes),
        authenticatorDataBase64Url: bytesToBase64Url(approveAssertion.authData),
        signatureBase64Url: bytesToBase64Url(approveAssertion.sig),
        expectedOrigin: 'https://approve.pasillo.app',
        expectedRpId: 'approve.pasillo.app',
      },
      estimatedResourceFeeStroops: '180000',
    });
    expect(approveRes.txHash).toBe('1'.repeat(64));
    expect(approveRes.status).toBe('confirmed');
    expect(approveRes.kind).toBe('usdc_approve');

    const burnAssertion = await signWebAuthnChallenge({
      privateKey: keyPair.privateKey,
      challengeBase64Url: burnStep.authDigestBase64Url,
      rpId: 'approve.pasillo.app',
      origin: 'https://approve.pasillo.app',
      signCount: 2,
      asDer: false,
    });
    const burnRes = await adapter.submitSignedSorobanStep({
      network: 'stellar-testnet',
      accountAddress: account.address,
      intentHash: bundle.intentHash,
      step: burnStep,
      passkey,
      proof: {
        credentialId: passkey.credentialId,
        clientDataJSONBase64Url: bytesToBase64Url(burnAssertion.clientDataBytes),
        authenticatorDataBase64Url: bytesToBase64Url(burnAssertion.authData),
        signatureBase64Url: bytesToBase64Url(burnAssertion.sig),
        expectedOrigin: 'https://approve.pasillo.app',
        expectedRpId: 'approve.pasillo.app',
      },
    });
    expect(burnRes.txHash).toBe('2'.repeat(64));
    expect(invocations.slice(1)).toEqual([
      { xdr: approveStep.hostFunctionXdr, auth: 1, mode: 'enforce' },
      { xdr: burnStep.hostFunctionXdr, auth: 1, mode: 'enforce' },
    ]);
    expect(burnRes.status).toBe('submitted');
    expect(burnRes.kind).toBe('cctp_deposit_for_burn');
    expect(relayedCalls).toHaveLength(2);
    expect(relayedCalls[0]?.auth).toHaveLength(1);
    expect(relayedCalls[1]?.auth).toHaveLength(1);

    const unconfiguredRelayerAdapter = createStellarWalletAdapter({
      defaultSignatureExpirationLedger: 6_500_000,
    });
    const stubAssertion = await signWebAuthnChallenge({
      privateKey: keyPair.privateKey,
      challengeBase64Url: burnStep.authDigestBase64Url,
      rpId: 'approve.pasillo.app',
      origin: 'https://approve.pasillo.app',
      signCount: 3,
      asDer: true,
    });
    await expect(
      unconfiguredRelayerAdapter.submitSignedSorobanStep({
        network: 'stellar-testnet',
        accountAddress: account.address,
        intentHash: bundle.intentHash,
        step: burnStep,
        passkey,
        proof: {
          credentialId: passkey.credentialId,
          clientDataJSONBase64Url: bytesToBase64Url(stubAssertion.clientDataBytes),
          authenticatorDataBase64Url: bytesToBase64Url(stubAssertion.authData),
          signatureBase64Url: bytesToBase64Url(stubAssertion.sig),
          expectedOrigin: 'https://approve.pasillo.app',
          expectedRpId: 'approve.pasillo.app',
        },
      })
    ).rejects.toThrow('STELLAR_RELAYER_NOT_CONFIGURED');
  });

  test('a renewed authorization is the same operation prepared one ledger later', async () => {
    const { spkiBase64Url } = await generatePasskeyFixture();
    const expiresAt = '2026-12-25T20:00:00.000Z';
    const at = async (defaultSignatureExpirationLedger: number) => {
      const adapter = createStellarWalletAdapter({ defaultSignatureExpirationLedger });
      const account = await adapter.createAccount({
        customerId: 'cust_renewed',
        network: 'stellar-testnet',
        passkey: {
          credentialId: bytesToBase64Url(new Uint8Array(24).fill(0x5d)),
          publicKeySpkiBase64Url: spkiBase64Url,
          rpId: 'approve.pasillo.app',
          counter: 0,
          createdAt: '2026-12-24T20:00:00.000Z',
        },
      });
      const intent: CanonicalTransferIntent = {
        intentId: 'wint_renewed',
        customerId: 'cust_renewed',
        lane: 'customer_self_custody',
        actionKind: 'p2p_fiat_transfer',
        family: 'stellar',
        network: 'stellar-testnet',
        walletAddress: account.address,
        asset: 'USDC',
        assetDecimals: 7,
        recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
        beneficiaryId: 'ben_renewed',
        amountMinor: '250000000',
        feeMinor: '0',
        displayCurrency: 'USD',
        displayAmountCents: 2_500,
        displayFeeCents: 0,
        nonce: 'nonce_renewed',
        expiresAt,
        createdAt: '2026-12-24T20:00:00.000Z',
      };
      const step = { account, nonce: 'step_renewed', expiresAt };
      return {
        transfer: await adapter.prepareTransaction({ account, intent }),
        swap: await adapter.prepareCctpBurnSteps({
          account,
          intent: {
            ...intent,
            actionKind: 'cross_chain_cctp_rebalance',
            recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.tokenMessengerMinter,
          },
          arcRecipientAddress: '0x1234567890abcdef1234567890abcdef12345678',
        }),
        single: [
          await adapter.prepareYieldVaultStep({
            ...step,
            vaultAddress: getStellarYieldVault('stellar-testnet', 'defindex')!.contractId,
            action: 'deposit',
            amountStroops: 250_000_000n,
          }),
          await adapter.prepareSpendingLimitRule({
            ...step,
            name: 'daily',
            spendingLimitStroops: 1_000_000_000n,
          }),
        ],
      };
    };
    const first = await at(6_500_000);
    const later = await at(6_500_001);

    const transfer = renewStellarAuthorization(first.transfer, []);
    expect(transfer.unsignedPayload).toBe(later.transfer.unsignedPayload);
    expect(transfer.unsignedPayload).not.toBe(first.transfer.unsignedPayload);
    const { steps, unsignedPayload } = later.swap;
    expect(renewStellarAuthorization(first.swap, first.swap.steps)).toEqual({
      steps,
      unsignedPayload,
    });
    first.single.forEach((step, index) => {
      const renewed = renewStellarAuthorization(first.swap, [step]).steps[0]!;
      expect(renewed).toEqual(later.single[index]!);
      expect(renewed.authDigestBase64Url).not.toBe(step.authDigestBase64Url);
    });
  });

  test('createStellarRelayerFromEnv selects OZ Channels first, then Soroban RPC, and defaults allowCctpContracts to true', async () => {
    expect(createStellarRelayerFromEnv({})).toBeUndefined();

    const sponsorKeypair = Keypair.random();
    const rpcOnly = createStellarRelayerFromEnv({
      STELLAR_SPONSOR_SECRET: sponsorKeypair.secret(),
      STELLAR_SOROBAN_RPC_URL: 'https://soroban-testnet.stellar.org',
    });
    expect(rpcOnly).toBeDefined();
    expect(rpcOnly && 'feePayerPublicKey' in rpcOnly ? rpcOnly.feePayerPublicKey : '').toBe(
      sponsorKeypair.publicKey()
    );

    const calledUrls: string[] = [];
    const mockFetch = (async (url: string | URL | Request) => {
      calledUrls.push(String(url));
      return new Response(
        JSON.stringify({
          success: true,
          data: { hash: 'b'.repeat(64), latestLedger: 7_000_001, status: 'CONFIRMED' },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }) as typeof fetch;

    const preferredOz = createStellarRelayerFromEnv(
      {
        OZ_CHANNELS_API_KEY: 'oz_test_key',
        OZ_CHANNELS_BASE_URL: 'https://channels.oz.example',
        OZ_CHANNELS_PLUGIN_ID: 'channels-testnet',
        STELLAR_SPONSOR_SECRET: sponsorKeypair.secret(),
      },
      { fetchImpl: mockFetch }
    );
    expect(preferredOz).toBeDefined();
    expect(preferredOz && 'feePayerPublicKey' in preferredOz).toBe(false);

    const smartAccountAddress = deriveSmartAccountContractId({
      credentialId: 'cred_env_relayer',
      deployerPublicKey: STELLAR_PINNED_CONTRACTS.sharedDeployerAddress,
      networkPassphrase: STELLAR_PINNED_CONTRACTS.testnet.networkPassphrase,
    });
    const approveXdr = buildUsdcSacApproveHostFunction({
      tokenContract: STELLAR_PINNED_CONTRACTS.testnet.usdcSac,
      fromAddress: smartAccountAddress,
      spenderAddress: STELLAR_PINNED_CONTRACTS.testnet.tokenMessengerMinter,
      amountStroops: 1_000_000n,
      expirationLedger: 7_000_500,
    }).toXdr('base64');

    const submitted = await preferredOz!.submitHostFunction({
      network: 'stellar-testnet',
      funcXdr: approveXdr,
      authXdrs: [],
      estimatedResourceFeeStroops: 100_000n,
      allowedSmartAccountAddress: smartAccountAddress,
    });
    expect(submitted.txHash).toBe('b'.repeat(64));
    expect(calledUrls[0]).toBe('https://channels.oz.example/api/v1/plugins/channels-testnet/call');

    const disabledCctp = createStellarRelayerFromEnv(
      {
        OZ_CHANNELS_API_KEY: 'oz_test_key',
        OZ_CHANNELS_BASE_URL: 'https://channels.oz.example',
        STELLAR_ALLOW_CCTP_CONTRACTS: 'false',
      },
      { fetchImpl: mockFetch }
    );
    await expect(
      disabledCctp!.submitHostFunction({
        network: 'stellar-testnet',
        funcXdr: approveXdr,
        authXdrs: [],
        estimatedResourceFeeStroops: 100_000n,
        allowedSmartAccountAddress: smartAccountAddress,
      })
    ).rejects.toThrow('SECURITY_BLOCK');
  });

  test('createStellarRelayerFromEnv activates hosted OpenZeppelin Testnet Channels from CHANNELS_API_KEY alone', async () => {
    const requests: Array<{
      readonly url: string;
      readonly authorization: string | null;
      readonly body: unknown;
    }> = [];
    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      requests.push({
        url: String(input),
        authorization: new Headers(init?.headers).get('authorization'),
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      return new Response(
        JSON.stringify({
          success: true,
          data: { hash: 'd'.repeat(64), latestLedger: 7_000_099, status: 'CONFIRMED' },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }) as typeof fetch;

    const relayer = createStellarRelayerFromEnv(
      { CHANNELS_API_KEY: 'test-key' },
      { fetchImpl: mockFetch }
    );
    expect(relayer).toBeDefined();
    expect(relayer && 'feePayerPublicKey' in relayer).toBe(false);

    const smartAccountAddress = deriveSmartAccountContractId({
      credentialId: 'cred_channels_alias',
      deployerPublicKey: STELLAR_PINNED_CONTRACTS.sharedDeployerAddress,
      networkPassphrase: STELLAR_PINNED_CONTRACTS.testnet.networkPassphrase,
    });
    const transferXdr = buildUsdcSacTransferHostFunction({
      tokenContract: STELLAR_PINNED_CONTRACTS.testnet.usdcSac,
      fromAddress: smartAccountAddress,
      toAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      amountStroops: 250_000_000n,
    }).toXdr('base64');

    const res = await relayer!.submitHostFunction({
      network: 'stellar-testnet',
      funcXdr: transferXdr,
      authXdrs: [],
      estimatedResourceFeeStroops: 120_000n,
      allowedSmartAccountAddress: smartAccountAddress,
    });
    expect(res.txHash).toBe('d'.repeat(64));
    expect(res.status).toBe('confirmed');
    expect(res.ledger).toBeUndefined();
    expect(DEFAULT_OZ_CHANNELS_TESTNET_URL).toBe('https://channels.openzeppelin.com/testnet');
    expect(requests).toHaveLength(1);
    expect(requests[0]).toEqual({
      url: 'https://channels.openzeppelin.com/testnet/',
      authorization: 'Bearer test-key',
      body: { params: { func: transferXdr, auth: [], skipWait: true } },
    });

    const ozPrecedence = createStellarRelayerFromEnv(
      {
        OZ_CHANNELS_API_KEY: 'primary-oz-key',
        CHANNELS_API_KEY: 'fallback-channels-key',
      },
      { fetchImpl: mockFetch }
    );
    await ozPrecedence!.submitHostFunction({
      network: 'stellar-testnet',
      funcXdr: transferXdr,
      authXdrs: [],
      estimatedResourceFeeStroops: 120_000n,
      allowedSmartAccountAddress: smartAccountAddress,
    });
    expect(requests[1]?.url).toBe('https://channels.openzeppelin.com/testnet/');
    expect(requests[1]?.authorization).toBe('Bearer primary-oz-key');
  });

  test('deployAccount signs CreateContractV2 SorobanAuthorizationEntry when deployerSecret is configured', async () => {
    const deployer = Keypair.random();
    const { spkiBase64Url } = await generatePasskeyFixture();
    const passkey = {
      credentialId: 'cred_deployer_signed',
      publicKeySpkiBase64Url: spkiBase64Url,
      rpId: 'approve.pasillo.app',
      counter: 0,
      createdAt: new Date().toISOString(),
    };
    const submitted: Array<{ readonly funcXdr: string; readonly authXdrs: readonly string[] }> = [];

    const mockFetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { method?: string };
      if (body.method === 'simulateTransaction')
        return Response.json({
          jsonrpc: '2.0',
          id: 1,
          result: {
            latestLedger: 6300000,
            minResourceFee: '210000',
            results: [{ xdr: 'AAAAAQ==' }],
          },
        });
      if (body.method === 'getLedgerEntries') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { entries: [] } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (body.method === 'getLatestLedger') {
        return new Response(
          JSON.stringify({ jsonrpc: '2.0', id: 1, result: { sequence: 6_400_000 } }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected RPC method ${body.method}`);
    }) as typeof fetch;

    const adapter = createStellarWalletAdapter({
      deployerSecret: deployer.secret(),
      fetchImpl: mockFetch,
      relayerProxy: {
        async submitSorobanAuth() {
          throw new Error('not expected');
        },
        async submitHostFunction(input) {
          submitted.push({ funcXdr: input.funcXdr, authXdrs: input.authXdrs });
          return { txHash: 'e'.repeat(64), ledger: 6_400_001, status: 'confirmed' };
        },
      },
    });

    const account = await adapter.createAccount({
      customerId: 'cust_deployer_signed',
      network: 'stellar-testnet',
      passkey,
    });
    const deployed = await adapter.deployAccount({ account, passkey });

    expect(deployed).toEqual({
      deployed: true,
      status: 'confirmed',
      txHash: 'e'.repeat(64),
      ledger: 6_400_001,
      alreadyDeployed: false,
    });
    expect(submitted).toHaveLength(1);
    expect(submitted[0]?.authXdrs).toHaveLength(1);

    const parsedAuth = xdr.SorobanAuthorizationEntry.fromXdr(submitted[0]!.authXdrs[0]!, 'base64');
    expect(parsedAuth.credentials.type).toBe('sorobanCredentialsAddress');
    if (parsedAuth.credentials.type !== 'sorobanCredentialsAddress') {
      throw new Error('Expected address credentials');
    }
    const addrCreds = parsedAuth.credentials.address;
    expect(Address.fromScAddress(addrCreds.address).toString()).toBe(deployer.publicKey());
    expect(addrCreds.signatureExpirationLedger).toBe(6_400_720);
    expect(addrCreds.signature.type).not.toBe('scvVoid');
    expect(parsedAuth.rootInvocation.function.type).toBe(
      'sorobanAuthorizedFunctionTypeCreateContractV2HostFn'
    );
  });

  test('INV-26: submitTransaction rejects WebAuthn assertion with mismatched credentialId', async () => {
    let relayerCalls = 0;
    const adapter = createStellarWalletAdapter({
      defaultSignatureExpirationLedger: 6_500_000,
      fetchImpl: DEFAULT_TEST_SOROBAN_FETCH,
      relayerProxy: {
        async submitSorobanAuth() {
          relayerCalls += 1;
          return { txHash: 'f'.repeat(64), ledger: 6_500_001 };
        },
      },
    });
    const { keyPair, spkiBase64Url } = await generatePasskeyFixture();
    const account = await adapter.createAccount({
      customerId: 'cust_inv26',
      network: 'stellar-testnet',
      passkey: {
        credentialId: 'cred_registered_expected',
        publicKeySpkiBase64Url: spkiBase64Url,
        rpId: 'approve.pasillo.app',
        counter: 0,
        createdAt: '2026-12-26T00:00:00.000Z',
      },
    });
    const intent: CanonicalTransferIntent = {
      intentId: 'wint_inv26',
      customerId: 'cust_inv26',
      lane: 'customer_self_custody',
      actionKind: 'fiat_remittance_payout',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: account.address,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      beneficiaryId: 'ben_inv26',
      amountMinor: '100000000',
      feeMinor: '100000',
      displayCurrency: 'USD',
      displayAmountCents: 1_000,
      displayFeeCents: 1,
      nonce: 'nonce_inv26',
      expiresAt: '2026-12-27T00:00:00.000Z',
      createdAt: '2026-12-26T00:00:00.000Z',
    };
    const prepared = await adapter.prepareTransaction({ account, intent });
    const simulation = await adapter.simulateTransaction({ prepared });
    expect(simulation.ok).toBe(true);

    const parsedEnvelope = JSON.parse(prepared.unsignedPayload) as { authDigestBase64Url: string };
    const signed = await signWebAuthnChallenge({
      privateKey: keyPair.privateKey,
      challengeBase64Url: parsedEnvelope.authDigestBase64Url,
      rpId: 'approve.pasillo.app',
      origin: 'https://approve.pasillo.app',
      signCount: 1,
    });

    await expect(
      adapter.submitTransaction({
        prepared,
        simulation,
        authorization: {
          method: 'passkey_webauthn',
          proof: {
            credentialId: 'cred_spoofed_mismatch',
            clientDataJSONBase64Url: bytesToBase64Url(signed.clientDataBytes),
            authenticatorDataBase64Url: bytesToBase64Url(signed.authData),
            signatureBase64Url: bytesToBase64Url(signed.sig),
            expectedOrigin: 'https://approve.pasillo.app',
            expectedRpId: 'approve.pasillo.app',
          },
        },
      })
    ).rejects.toThrow('credential_id_mismatch');
    expect(relayerCalls).toBe(0);
  });
});
