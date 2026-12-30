import { describe, expect, test } from 'bun:test';
import { Address, Keypair, nativeToScVal, scValToNative, StrKey, xdr } from '@stellar/stellar-sdk';
import { bytesToBase64Url } from '@stellar-whatsapp/wallet-core';
import {
  ALLOWED_SAC_ASSETS,
  ALLOWED_TOKEN_CONTRACT_IDS,
  assertSafeStellarHttpsUrl,
  BLEND_V2_REQUEST_TYPE,
  buildAddGuardianThresholdRuleHostFunction,
  buildAddSpendingLimitRuleHostFunction,
  buildUnsignedAddContextRuleAuthEntry,
  buildUnsignedYieldVaultAuthEntry,
  buildUsdcSacTransferHostFunction,
  buildYieldVaultActionHostFunction,
  computeSorobanDomainNode,
  createOpenZeppelinChannelsRelayerProxy,
  createStellarWalletAdapter,
  detectHandleAddressChange,
  discoverStellarAnchor,
  explainStellarTransaction,
  fetchSafeStellarHttps,
  getStellarYieldVault,
  isStellarHandle,
  keccak256Bytes,
  listStellarYieldVaults,
  listVerifiedStellarAnchors,
  parseStellarToml,
  quoteNativeStellarPath,
  readStellarVaultBalance,
  resolveStellarHandle,
  SOROBAN_DOMAINS_REGISTRIES,
  STELLAR_LEDGERS_PER_DAY,
  STELLAR_PINNED_ANCHORS,
  STELLAR_PINNED_CONTRACTS,
  STELLAR_SOROSWAP_CONTRACTS,
  STELLAR_VERIFIED_ANCHOR_DIRECTORY,
  STELLAR_YIELD_VAULTS,
  startSep24InteractiveSession,
  validateRelayerHostFunction,
} from './index';

function asFetch(
  fn: (input: string | URL | Request, init?: RequestInit) => Promise<Response>
): typeof fetch {
  return fn as typeof fetch;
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
  const sig = new Uint8Array(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, input.privateKey, signedData)
  );
  return { clientDataBytes, authData, sig };
}

function buildContractInstanceEntryXdr(contractAddress: string, wasmHashHex: string): string {
  const entry = xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: xdr.ExtensionPoint.v0(),
      contract: Address.fromString(contractAddress).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent,
      val: xdr.ScVal.scvContractInstance(
        new xdr.ScContractInstance({
          executable: xdr.ContractExecutable.contractExecutableWasm(
            Buffer.from(wasmHashHex, 'hex')
          ),
          storage: null,
        })
      ),
    })
  );
  return entry.toXdr('base64');
}

function buildBlendRequestScVal(params: {
  readonly asset: string;
  readonly amount: bigint;
  readonly requestType: number;
}): xdr.ScVal {
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('address'),
      val: xdr.ScVal.scvAddress(Address.fromString(params.asset).toScAddress()),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('amount'),
      val: nativeToScVal(params.amount, { type: 'i128' }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('request_type'),
      val: xdr.ScVal.scvU32(params.requestType),
    }),
  ]);
}

function buildBlendReserveScVal(reserveIndex: number, bRate: bigint, asset: string): xdr.ScVal {
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('asset'), val: new Address(asset).toScVal() }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('config'),
      val: xdr.ScVal.scvMap([
        new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('decimals'), val: xdr.ScVal.scvU32(7) }),
        new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('enabled'), val: xdr.ScVal.scvBool(true) }),
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol('index'),
          val: xdr.ScVal.scvU32(reserveIndex),
        }),
      ]),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('data'),
      val: xdr.ScVal.scvMap([
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol('b_rate'),
          val: nativeToScVal(bRate, { type: 'i128' }),
        }),
      ]),
    }),
  ]);
}

function buildBlendPositionsScVal(
  supplyEntries: ReadonlyArray<readonly [number, bigint]>
): xdr.ScVal {
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('collateral'),
      val: xdr.ScVal.scvMap([]),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('liabilities'),
      val: xdr.ScVal.scvMap([]),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('supply'),
      val: xdr.ScVal.scvMap(
        supplyEntries.map(
          ([idx, amount]) =>
            new xdr.ScMapEntry({
              key: xdr.ScVal.scvU32(idx),
              val: nativeToScVal(amount, { type: 'i128' }),
            })
        )
      ),
    }),
  ]);
}

function extractSimulatedInvoke(bodyText: string): {
  readonly contractId: string;
  readonly functionName: string;
  readonly firstArgAddress: string;
} {
  const parsed = JSON.parse(bodyText) as { params?: { transaction?: string } };
  const env = xdr.TransactionEnvelope.fromXdr(parsed.params?.transaction ?? '', 'base64');
  if (env.type !== 'envelopeTypeTx') {
    throw new Error('Expected envelopeTypeTx');
  }
  const op = env.v1.tx.operations[0]?.body;
  if (
    op?.type !== 'invokeHostFunction' ||
    op.invokeHostFunctionOp.hostFunction.type !== 'hostFunctionTypeInvokeContract'
  ) {
    throw new Error('Expected invokeContract op');
  }
  const invoke = op.invokeHostFunctionOp.hostFunction.invokeContract;
  const firstArg = invoke.args[0];
  return {
    contractId: Address.fromScAddress(invoke.contractAddress).toString(),
    functionName: invoke.functionName.toString(),
    firstArgAddress:
      firstArg?.type === 'scvAddress' ? Address.fromScAddress(firstArg.address).toString() : '',
  };
}

describe('@stellar-whatsapp/wallet-stellar native features', () => {
  test('pins Raven-verified Soroban contracts, SAC assets, yield vaults, and anchor directory with valid StrKeys', () => {
    expect(ALLOWED_TOKEN_CONTRACT_IDS['stellar-testnet']).toEqual([
      STELLAR_PINNED_CONTRACTS.testnet.usdcSac,
      STELLAR_PINNED_CONTRACTS.testnet.eurcSac,
      STELLAR_PINNED_CONTRACTS.testnet.xlmSac,
    ]);
    expect(ALLOWED_TOKEN_CONTRACT_IDS['stellar-mainnet']).toEqual([
      STELLAR_PINNED_CONTRACTS.mainnet.usdcSac,
      STELLAR_PINNED_CONTRACTS.mainnet.eurcSac,
      STELLAR_PINNED_CONTRACTS.mainnet.xlmSac,
    ]);
    expect(ALLOWED_SAC_ASSETS['stellar-mainnet'].XLM.native).toBe(true);
    expect(ALLOWED_SAC_ASSETS['stellar-testnet'].USDC.decimals).toBe(7);

    expect(StrKey.isValidContract(STELLAR_SOROSWAP_CONTRACTS['stellar-mainnet'].router)).toBe(true);
    expect(StrKey.isValidContract(STELLAR_SOROSWAP_CONTRACTS['stellar-mainnet'].aggregator)).toBe(
      true
    );
    expect(STELLAR_SOROSWAP_CONTRACTS['stellar-mainnet'].router).toBe(
      'CA4HEQTL2WPEUYKYKCDOHCDNIV4QHNJ7EL4J4NQ6VADP7SYHVRYZ7AW2'
    );
    expect(STELLAR_SOROSWAP_CONTRACTS['stellar-mainnet'].aggregator).toBe(
      'CALUZAZZ6FHENZJBQLSTPBZBZOZMACRIHMAEGSCGJYRC35RA5ZDXTKP2'
    );
    expect(SOROBAN_DOMAINS_REGISTRIES['stellar-mainnet'].registryContractId).toBe(
      'CC75Z72OCE667WVPQOROIWDAGBOXFNJ4VQONQEURL74EYIDLWA4F7FEN'
    );
    expect(SOROBAN_DOMAINS_REGISTRIES['stellar-mainnet'].v1RegistryContractId).toBe(
      'CATRNPHYKNXAPNLHEYH55REB6YSAJLGCPA4YM6L3WUKSZOPI77M2UMKI'
    );
    expect(
      StrKey.isValidContract(SOROBAN_DOMAINS_REGISTRIES['stellar-mainnet'].registryContractId)
    ).toBe(true);
    expect(SOROBAN_DOMAINS_REGISTRIES['stellar-testnet'].registryContractId).toBeNull();

    expect(BLEND_V2_REQUEST_TYPE).toEqual({
      supply: 0,
      withdraw: 1,
      supplyCollateral: 2,
      withdrawCollateral: 3,
    });

    for (const net of ['stellar-testnet', 'stellar-mainnet'] as const) {
      for (const vault of STELLAR_YIELD_VAULTS[net]) {
        expect(StrKey.isValidContract(vault.contractId)).toBe(true);
        expect(StrKey.isValidContract(vault.assetContractId)).toBe(true);
        if (vault.protocol === 'blend') {
          expect(vault.allowedMethods).toEqual(['submit']);
          expect(vault.abiKind).toBe('blend_v2_pool');
        } else {
          expect(vault.allowedMethods).toEqual(['deposit', 'withdraw']);
          expect(vault.abiKind).toBe('defindex_vault');
        }
        expect(vault.verificationTag).toBe(
          net === 'stellar-testnet'
            ? 'testnet'
            : vault.protocol === 'defindex'
              ? 'defindex-published'
              : 'raven-verified-mainnet'
        );
      }
    }
    expect(getStellarYieldVault('stellar-testnet', 'defindex')?.assetContractId).toBe(
      STELLAR_PINNED_CONTRACTS.testnet.usdcSac
    );
    expect(getStellarYieldVault('stellar-testnet', 'blend')?.assetContractId).toBe(
      'CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU'
    );
    expect(getStellarYieldVault('stellar-mainnet', 'defindex')?.contractId).toBe(
      'CA2FIPJ7U6BG3N7EOZFI74XPJZOEOD4TYWXFVCIO5VDCHTVAGS6F4UKK'
    );
    expect(getStellarYieldVault('stellar-mainnet', 'defindex')?.assetContractId).toBe(
      STELLAR_PINNED_CONTRACTS.mainnet.usdcSac
    );
    expect(getStellarYieldVault('stellar-mainnet', 'blend')?.contractId).toBe(
      'CCCCIQSDILITHMM7PBSLVDT5MISSY7R26MNZXCX4H7J5JQ5FPIYOGYFS'
    );
    expect(getStellarYieldVault('stellar-mainnet', 'blend')?.assetContractId).toBe(
      STELLAR_PINNED_CONTRACTS.mainnet.usdcSac
    );

    expect(STELLAR_PINNED_ANCHORS.testnet.domain).toBe('testanchor.stellar.org');
    expect(STELLAR_VERIFIED_ANCHOR_DIRECTORY.map((a) => a.domain)).toEqual([
      'testanchor.stellar.org',
      'extmgxanchor.moneygram.com',
      'mgxanchor.moneygram.com',
      'mykobo.co',
      'anclap.com',
      'clpx.finance',
      'etherfuse.com',
    ]);
    expect(listVerifiedStellarAnchors('stellar-testnet')).toHaveLength(2);
    expect(listVerifiedStellarAnchors('stellar-mainnet')).toHaveLength(5);
  });

  test('builds OZ v0.8.0 add_context_rule XDR for spending limits and guardians, enforces survival, and relays passkey-signed steps', async () => {
    const relayedCalls: Array<{ func: string; auth: readonly string[] }> = [];
    const relayerProxy = createOpenZeppelinChannelsRelayerProxy({
      channelsClient: {
        async submitSorobanTransaction(req) {
          relayedCalls.push({ func: req.func, auth: req.auth });
          return {
            transactionId: `tx_oz_${relayedCalls.length}`,
            hash: `${relayedCalls.length}`.repeat(64),
            status: 'CONFIRMED',
            latestLedger: 7_100_000 + relayedCalls.length,
          };
        },
      },
    });
    const adapter = createStellarWalletAdapter({
      defaultSignatureExpirationLedger: 6_500_000,
      fetchImpl: async () =>
        Response.json({
          jsonrpc: '2.0',
          id: 1,
          result: {
            latestLedger: 6499900,
            minResourceFee: '132400',
            results: [{ xdr: 'AAAAAQ==' }],
          },
        }),
      relayerProxy,
    });
    const { keyPair, spkiBase64Url } = await generatePasskeyFixture();
    const passkey = {
      credentialId: bytesToBase64Url(new Uint8Array(24).fill(0x31)),
      publicKeySpkiBase64Url: spkiBase64Url,
      rpId: 'approve.pasillo.app',
      counter: 0,
      createdAt: '2026-12-25T10:00:00.000Z',
    };
    const account = await adapter.createAccount({
      customerId: 'cust_oz_rules',
      network: 'stellar-testnet',
      passkey,
    });

    const guardianA = Keypair.random().publicKey();
    const guardianB = Keypair.random().publicKey();

    const spendStep = await adapter.prepareSpendingLimitRule({
      account,
      spendingLimitStroops: 5_000_000_000n,
      periodLedgers: STELLAR_LEDGERS_PER_DAY,
      targetContractAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcSac,
      name: 'Daily USDC Cap',
      nonce: 'spend_limit_1',
    });
    expect(spendStep.kind).toBe('add_spending_limit_rule');
    expect(spendStep.functionName).toBe('add_context_rule');
    expect(spendStep.contractAddress).toBe(account.address);

    const spendFn = xdr.HostFunction.fromXdr(spendStep.hostFunctionXdr, 'base64');
    expect(spendFn.type).toBe('hostFunctionTypeInvokeContract');
    if (spendFn.type !== 'hostFunctionTypeInvokeContract') {
      throw new Error('Expected invokeContract');
    }
    expect(spendFn.invokeContract.functionName.toString()).toBe('add_context_rule');
    expect(spendFn.invokeContract.args).toHaveLength(5);

    const ctxArg = spendFn.invokeContract.args[0];
    expect(ctxArg?.type).toBe('scvVec');
    if (ctxArg?.type === 'scvVec') {
      expect(ctxArg.vec?.[0]?.type === 'scvSymbol' ? ctxArg.vec[0].sym.toString() : '').toBe(
        'CallContract'
      );
      expect(
        ctxArg.vec?.[1]?.type === 'scvAddress'
          ? Address.fromScAddress(ctxArg.vec[1].address).toString()
          : ''
      ).toBe(STELLAR_PINNED_CONTRACTS.testnet.usdcSac);
    }

    const policiesArg = spendFn.invokeContract.args[4];
    expect(policiesArg?.type).toBe('scvMap');
    if (policiesArg?.type === 'scvMap') {
      const firstPolicy = policiesArg.map?.[0];
      expect(
        firstPolicy?.key.type === 'scvAddress'
          ? Address.fromScAddress(firstPolicy.key.address).toString()
          : ''
      ).toBe(STELLAR_PINNED_CONTRACTS.testnet.spendingLimitPolicy);
      const paramMap = firstPolicy?.val.type === 'scvMap' ? (firstPolicy.val.map ?? []) : [];
      expect(paramMap.map((e) => (e.key.type === 'scvSymbol' ? e.key.sym.toString() : ''))).toEqual(
        ['period_ledgers', 'spending_limit']
      );
      expect(paramMap[0]?.val.type === 'scvU32' ? paramMap[0].val.u32 : -1).toBe(17_280);
      expect(paramMap[1] ? scValToNative(paramMap[1].val) : 0n).toBe(5_000_000_000n);
    }

    expect(
      validateRelayerHostFunction({
        network: 'stellar-testnet',
        funcXdrBase64: spendStep.hostFunctionXdr,
        estimatedResourceFeeStroops: 150_000n,
        allowedSmartAccountAddress: account.address,
      })
    ).toEqual({
      kind: 'invoke_contract',
      contractAddress: account.address,
      functionName: 'add_context_rule',
    });

    const spendAssertion = await signWebAuthnChallenge({
      privateKey: keyPair.privateKey,
      challengeBase64Url: spendStep.authDigestBase64Url,
      rpId: 'approve.pasillo.app',
      origin: 'https://approve.pasillo.app',
      signCount: 1,
    });
    const spendSubmitted = await adapter.submitSignedSorobanStep({
      network: 'stellar-testnet',
      accountAddress: account.address,
      intentHash: spendStep.intentHash,
      step: spendStep,
      passkey,
      proof: {
        credentialId: passkey.credentialId,
        clientDataJSONBase64Url: bytesToBase64Url(spendAssertion.clientDataBytes),
        authenticatorDataBase64Url: bytesToBase64Url(spendAssertion.authData),
        signatureBase64Url: bytesToBase64Url(spendAssertion.sig),
        expectedOrigin: 'https://approve.pasillo.app',
        expectedRpId: 'approve.pasillo.app',
      },
    });
    expect(spendSubmitted.kind).toBe('add_spending_limit_rule');
    expect(spendSubmitted.txHash).toBe('1'.repeat(64));

    expect(() =>
      buildAddGuardianThresholdRuleHostFunction({
        network: 'stellar-testnet',
        smartAccountAddress: account.address,
        guardianSigners: [
          { kind: 'delegated', address: guardianA },
          { kind: 'delegated', address: guardianB },
        ],
        threshold: 2,
        remainingDefaultAdminRules: 0,
        remainingActiveAdminSigners: 1,
      })
    ).toThrow('LOCKOUT_BLOCKED');

    expect(() =>
      buildAddGuardianThresholdRuleHostFunction({
        network: 'stellar-testnet',
        smartAccountAddress: account.address,
        guardianSigners: [{ kind: 'delegated', address: account.address }],
        threshold: 1,
        remainingDefaultAdminRules: 1,
        remainingActiveAdminSigners: 1,
      })
    ).toThrow('SECURITY_BLOCK');

    expect(() =>
      buildAddGuardianThresholdRuleHostFunction({
        network: 'stellar-testnet',
        smartAccountAddress: account.address,
        guardianSigners: [{ kind: 'delegated', address: guardianA }],
        threshold: 2,
        remainingDefaultAdminRules: 1,
        remainingActiveAdminSigners: 1,
      })
    ).toThrow();

    const guardianStep = await adapter.prepareGuardianRule({
      account,
      guardianSigners: [
        { kind: 'delegated', address: guardianA },
        { kind: 'delegated', address: guardianB },
      ],
      threshold: 2,
      remainingDefaultAdminRules: 1,
      remainingActiveAdminSigners: 1,
      nonce: 'guardian_rule_1',
    });
    expect(guardianStep.kind).toBe('add_guardian_rule');
    expect(guardianStep.functionName).toBe('add_context_rule');
    expect(() =>
      validateRelayerHostFunction({
        network: 'stellar-testnet',
        funcXdrBase64: guardianStep.hostFunctionXdr,
        estimatedResourceFeeStroops: 150_000n,
        allowedSmartAccountAddress: account.address,
      })
    ).toThrow('SECURITY_BLOCK');

    const guardianAssertion = await signWebAuthnChallenge({
      privateKey: keyPair.privateKey,
      challengeBase64Url: guardianStep.authDigestBase64Url,
      rpId: 'approve.pasillo.app',
      origin: 'https://approve.pasillo.app',
      signCount: 2,
    });
    await expect(
      adapter.submitSignedSorobanStep({
        network: 'stellar-testnet',
        accountAddress: account.address,
        intentHash: guardianStep.intentHash,
        step: guardianStep,
        passkey,
        proof: {
          credentialId: passkey.credentialId,
          clientDataJSONBase64Url: bytesToBase64Url(guardianAssertion.clientDataBytes),
          authenticatorDataBase64Url: bytesToBase64Url(guardianAssertion.authData),
          signatureBase64Url: bytesToBase64Url(guardianAssertion.sig),
          expectedOrigin: 'https://approve.pasillo.app',
          expectedRpId: 'approve.pasillo.app',
        },
      })
    ).rejects.toThrow('RECOVERY_UNAVAILABLE');

    const guardianFn = xdr.HostFunction.fromXdr(guardianStep.hostFunctionXdr, 'base64');
    if (guardianFn.type !== 'hostFunctionTypeInvokeContract') {
      throw new Error('Expected invokeContract');
    }
    const thresholdPolicies = guardianFn.invokeContract.args[4];
    expect(thresholdPolicies?.type).toBe('scvMap');
    if (thresholdPolicies?.type === 'scvMap') {
      const entry = thresholdPolicies.map?.[0];
      expect(
        entry?.key.type === 'scvAddress' ? Address.fromScAddress(entry.key.address).toString() : ''
      ).toBe(STELLAR_PINNED_CONTRACTS.testnet.thresholdPolicy);
      const tMap = entry?.val.type === 'scvMap' ? (entry.val.map ?? []) : [];
      expect(tMap[0]?.key.type === 'scvSymbol' ? tMap[0].key.sym.toString() : '').toBe('threshold');
      expect(tMap[0]?.val.type === 'scvU32' ? tMap[0].val.u32 : -1).toBe(2);
    }

    const standaloneSpendFn = buildAddSpendingLimitRuleHostFunction({
      network: 'stellar-mainnet',
      smartAccountAddress: account.address,
      spendingLimitStroops: '1000000000',
      signers: [{ kind: 'delegated', address: guardianA }],
      validUntilLedger: 9_000_000,
    });
    expect(() =>
      validateRelayerHostFunction({
        network: 'stellar-mainnet',
        funcXdrBase64: standaloneSpendFn.toXdr('base64'),
        estimatedResourceFeeStroops: 150_000n,
        allowedSmartAccountAddress: account.address,
      })
    ).toThrow('SECURITY_BLOCK');
    const standaloneAuth = buildUnsignedAddContextRuleAuthEntry({
      smartAccountAddress: account.address,
      hostFunction: standaloneSpendFn,
      nonce: 'direct_rule_nonce',
      signatureExpirationLedger: 8_999_000,
    });
    expect(standaloneAuth.credentials.type).toBe('sorobanCredentialsAddress');
  });

  test('relayer allowlists XLM SAC transfers and pinned yield vaults while rejecting unpinned vaults and rogue methods', async () => {
    const relayerProxy = createOpenZeppelinChannelsRelayerProxy({
      channelsClient: {
        async submitSorobanTransaction() {
          return {
            transactionId: 'tx_vault_test_1',
            hash: 'd'.repeat(64),
            status: 'CONFIRMED',
            latestLedger: 7_150_001,
          };
        },
      },
    });
    const adapter = createStellarWalletAdapter({
      defaultSignatureExpirationLedger: 6_500_000,
      fetchImpl: async () =>
        Response.json({
          jsonrpc: '2.0',
          id: 1,
          result: {
            latestLedger: 6499900,
            minResourceFee: '132400',
            results: [{ xdr: 'AAAAAQ==' }],
          },
        }),
      relayerProxy,
    });
    const { keyPair, spkiBase64Url } = await generatePasskeyFixture();
    const passkey = {
      credentialId: bytesToBase64Url(new Uint8Array(24).fill(0x44)),
      publicKeySpkiBase64Url: spkiBase64Url,
      rpId: 'approve.pasillo.app',
      counter: 0,
      createdAt: '2026-12-25T10:00:00.000Z',
    };
    const account = await adapter.createAccount({
      customerId: 'cust_vaults',
      network: 'stellar-testnet',
      passkey,
    });

    const xlmTransferXdr = buildUsdcSacTransferHostFunction({
      tokenContract: STELLAR_PINNED_CONTRACTS.testnet.xlmSac,
      fromAddress: account.address,
      toAddress: Keypair.random().publicKey(),
      amountStroops: 50_000_000n,
    }).toXdr('base64');
    expect(
      validateRelayerHostFunction({
        network: 'stellar-testnet',
        funcXdrBase64: xlmTransferXdr,
        estimatedResourceFeeStroops: 100_000n,
      })
    ).toEqual({
      kind: 'invoke_contract',
      contractAddress: STELLAR_PINNED_CONTRACTS.testnet.xlmSac,
      functionName: 'transfer',
    });

    const mainnetXlmTransferXdr = buildUsdcSacTransferHostFunction({
      tokenContract: STELLAR_PINNED_CONTRACTS.mainnet.xlmSac,
      fromAddress: account.address,
      toAddress: Keypair.random().publicKey(),
      amountStroops: 50_000_000n,
    }).toXdr('base64');
    expect(
      validateRelayerHostFunction({
        network: 'stellar-mainnet',
        funcXdrBase64: mainnetXlmTransferXdr,
        estimatedResourceFeeStroops: 100_000n,
      })
    ).toEqual({
      kind: 'invoke_contract',
      contractAddress: STELLAR_PINNED_CONTRACTS.mainnet.xlmSac,
      functionName: 'transfer',
    });

    const defindexTestnet = getStellarYieldVault('stellar-testnet', 'defindex')!;
    const depositStep = await adapter.prepareYieldVaultStep({
      account,
      vaultAddress: defindexTestnet.contractId,
      action: 'deposit',
      amountStroops: 1_000_000_000n,
      minAmountStroops: 990_000_000n,
      invest: true,
      nonce: 'vault_dep_1',
    });
    expect(depositStep.kind).toBe('yield_deposit');
    expect(depositStep.functionName).toBe('deposit');
    expect(depositStep.contractAddress).toBe(defindexTestnet.contractId);

    const decodedDeposit = xdr.HostFunction.fromXdr(depositStep.hostFunctionXdr, 'base64');
    if (decodedDeposit.type !== 'hostFunctionTypeInvokeContract') {
      throw new Error('Expected invokeContract');
    }
    expect(decodedDeposit.invokeContract.args).toHaveLength(4);
    expect(decodedDeposit.invokeContract.args[0]?.type).toBe('scvVec');
    expect(decodedDeposit.invokeContract.args[1]?.type).toBe('scvVec');
    expect(decodedDeposit.invokeContract.args[2]?.type).toBe('scvAddress');
    expect(decodedDeposit.invokeContract.args[3]?.type).toBe('scvBool');
    const depositAuth = xdr.SorobanAuthorizationEntry.fromXdr(depositStep.authEntryXdr, 'base64');
    const transfer = depositAuth.rootInvocation.subInvocations[0]?.function;
    if (transfer?.type !== 'sorobanAuthorizedFunctionTypeContractFn')
      throw new Error('Missing deposit transfer.');
    expect(Address.fromScAddress(transfer.contractFn.contractAddress).toString()).toBe(
      defindexTestnet.assetContractId
    );
    expect(transfer.contractFn.functionName.toString()).toBe('transfer');
    expect(transfer.contractFn.args.map((value) => scValToNative(value))).toEqual([
      account.address,
      defindexTestnet.contractId,
      1_000_000_000n,
    ]);

    expect(
      validateRelayerHostFunction({
        network: 'stellar-testnet',
        funcXdrBase64: depositStep.hostFunctionXdr,
        estimatedResourceFeeStroops: 180_000n,
      })
    ).toEqual({
      kind: 'invoke_contract',
      contractAddress: defindexTestnet.contractId,
      functionName: 'deposit',
    });

    const withdrawStep = await adapter.prepareYieldVaultStep({
      account,
      vaultAddress: defindexTestnet.contractId,
      action: 'withdraw',
      amountStroops: 500_000_000n,
      nonce: 'vault_wd_1',
    });
    expect(withdrawStep.kind).toBe('yield_withdraw');
    expect(withdrawStep.functionName).toBe('withdraw');
    const decodedWithdraw = xdr.HostFunction.fromXdr(withdrawStep.hostFunctionXdr, 'base64');
    if (decodedWithdraw.type !== 'hostFunctionTypeInvokeContract') {
      throw new Error('Expected invokeContract');
    }
    expect(decodedWithdraw.invokeContract.args).toHaveLength(3);

    const withdrawAssertion = await signWebAuthnChallenge({
      privateKey: keyPair.privateKey,
      challengeBase64Url: withdrawStep.authDigestBase64Url,
      rpId: 'approve.pasillo.app',
      origin: 'https://approve.pasillo.app',
      signCount: 1,
    });
    const withdrawRes = await adapter.submitSignedSorobanStep({
      network: 'stellar-testnet',
      accountAddress: account.address,
      intentHash: withdrawStep.intentHash,
      step: withdrawStep,
      passkey,
      proof: {
        credentialId: passkey.credentialId,
        clientDataJSONBase64Url: bytesToBase64Url(withdrawAssertion.clientDataBytes),
        authenticatorDataBase64Url: bytesToBase64Url(withdrawAssertion.authData),
        signatureBase64Url: bytesToBase64Url(withdrawAssertion.sig),
        expectedOrigin: 'https://approve.pasillo.app',
        expectedRpId: 'approve.pasillo.app',
      },
    });
    expect(withdrawRes.kind).toBe('yield_withdraw');
    expect(withdrawRes.status).toBe('confirmed');

    const rogueVault = StrKey.encodeContract(new Uint8Array(32).fill(0x77));
    expect(() =>
      buildYieldVaultActionHostFunction({
        network: 'stellar-testnet',
        vaultAddress: rogueVault,
        action: 'deposit',
        fromAddress: account.address,
        amountStroops: 100_000n,
      })
    ).toThrow('SECURITY_BLOCK');

    await expect(
      adapter.prepareYieldVaultStep({
        account,
        vaultAddress: rogueVault,
        action: 'deposit',
        amountStroops: 100_000n,
      })
    ).rejects.toThrow('SECURITY_BLOCK');

    const rogueVaultDepositXdr = xdr.HostFunction.hostFunctionTypeInvokeContract(
      new xdr.InvokeContractArgs({
        contractAddress: Address.fromString(rogueVault).toScAddress(),
        functionName: 'deposit',
        args: [],
      })
    ).toXdr('base64');
    expect(() =>
      validateRelayerHostFunction({
        network: 'stellar-testnet',
        funcXdrBase64: rogueVaultDepositXdr,
        estimatedResourceFeeStroops: 100_000n,
      })
    ).toThrow('SECURITY_BLOCK');

    const rogueMethodOnPinnedVaultXdr = xdr.HostFunction.hostFunctionTypeInvokeContract(
      new xdr.InvokeContractArgs({
        contractAddress: Address.fromString(defindexTestnet.contractId).toScAddress(),
        functionName: 'rescue',
        args: [],
      })
    ).toXdr('base64');
    expect(() =>
      validateRelayerHostFunction({
        network: 'stellar-testnet',
        funcXdrBase64: rogueMethodOnPinnedVaultXdr,
        estimatedResourceFeeStroops: 100_000n,
      })
    ).toThrow('SECURITY_BLOCK');

    const blendMainnet = getStellarYieldVault('stellar-mainnet', 'blend')!;
    const blendAuthEntry = buildUnsignedYieldVaultAuthEntry({
      network: 'stellar-mainnet',
      smartAccountAddress: account.address,
      vaultAddress: blendMainnet.contractId,
      action: 'deposit',
      fromAddress: account.address,
      amountStroops: 250_000_000n,
      nonce: 'blend_dep_1',
      signatureExpirationLedger: 7_500_000,
    });
    expect(blendAuthEntry.credentials.type).toBe('sorobanCredentialsAddress');
    expect(blendAuthEntry.rootInvocation.subInvocations).toHaveLength(1);
  });

  test('a savings step is signed for every call it authorizes, the transfer inside a deposit included', async () => {
    const { spkiBase64Url } = await generatePasskeyFixture();
    const adapter = createStellarWalletAdapter({ defaultSignatureExpirationLedger: 6_500_000 });
    const account = await adapter.createAccount({
      customerId: 'cust_savings_rules',
      network: 'stellar-testnet',
      passkey: {
        credentialId: bytesToBase64Url(new Uint8Array(24).fill(0x5e)),
        publicKeySpkiBase64Url: spkiBase64Url,
        rpId: 'approve.pasillo.app',
        counter: 0,
        createdAt: '2026-12-24T20:00:00.000Z',
      },
    });
    for (const protocol of ['defindex', 'blend'] as const) {
      const vaultAddress = getStellarYieldVault('stellar-testnet', protocol)!.contractId;
      const rulesFor = async (action: 'deposit' | 'withdraw') =>
        (
          await adapter.prepareYieldVaultStep({
            account,
            vaultAddress,
            action,
            amountStroops: 250_000_000n,
          })
        ).contextRuleIds;
      expect(await rulesFor('deposit')).toEqual([0, 0]);
      expect(await rulesFor('withdraw')).toEqual([0]);
    }
  });

  test('encodes Blend v2 PoolContract.submit, auth sub-invocations, prepareYieldVaultStep, and fail-closed relayer validation across testnet and mainnet', async () => {
    const relayedCalls: Array<{ func: string; auth: readonly string[] }> = [];
    const relayerProxy = createOpenZeppelinChannelsRelayerProxy({
      channelsClient: {
        async submitSorobanTransaction(req) {
          relayedCalls.push({ func: req.func, auth: req.auth });
          return {
            transactionId: `tx_blend_${relayedCalls.length}`,
            hash: `${relayedCalls.length}`.repeat(64),
            status: 'CONFIRMED',
            latestLedger: 7_200_000 + relayedCalls.length,
          };
        },
      },
    });
    const adapter = createStellarWalletAdapter({
      defaultSignatureExpirationLedger: 6_500_000,
      fetchImpl: async () =>
        Response.json({
          jsonrpc: '2.0',
          id: 1,
          result: {
            latestLedger: 6499900,
            minResourceFee: '132400',
            results: [{ xdr: 'AAAAAQ==' }],
          },
        }),
      relayerProxy,
    });
    const { keyPair, spkiBase64Url } = await generatePasskeyFixture();

    await Promise.all(
      (['stellar-testnet', 'stellar-mainnet'] as const).map(async (network) => {
        const passkey = {
          credentialId: bytesToBase64Url(
            new Uint8Array(24).fill(network === 'stellar-testnet' ? 0x51 : 0x52)
          ),
          publicKeySpkiBase64Url: spkiBase64Url,
          rpId: 'approve.pasillo.app',
          counter: 0,
          createdAt: '2026-12-25T10:00:00.000Z',
        };
        const account = await adapter.createAccount({
          customerId: `cust_blend_${network}`,
          network,
          passkey,
        });
        const blendVault = getStellarYieldVault(network, 'blend')!;
        const depositAmount = 350_000_000n;

        const depositStep = await adapter.prepareYieldVaultStep({
          account,
          vaultAddress: blendVault.contractId,
          action: 'deposit',
          amountStroops: depositAmount,
          nonce: `blend_dep_${network}`,
        });
        expect(depositStep.kind).toBe('yield_deposit');
        expect(depositStep.functionName).toBe('submit');
        expect(depositStep.contractAddress).toBe(blendVault.contractId);
        expect(depositStep.sacContract).toBe(blendVault.assetContractId);

        const depositHostFn = xdr.HostFunction.fromXdr(depositStep.hostFunctionXdr, 'base64');
        expect(depositHostFn.type).toBe('hostFunctionTypeInvokeContract');
        if (depositHostFn.type !== 'hostFunctionTypeInvokeContract') {
          throw new Error('Expected invokeContract for Blend v2 submit');
        }
        expect(Address.fromScAddress(depositHostFn.invokeContract.contractAddress).toString()).toBe(
          blendVault.contractId
        );
        expect(depositHostFn.invokeContract.functionName.toString()).toBe('submit');
        expect(depositHostFn.invokeContract.args).toHaveLength(4);
        for (const idx of [0, 1, 2] as const) {
          const party = depositHostFn.invokeContract.args[idx];
          expect(party?.type).toBe('scvAddress');
          if (party?.type === 'scvAddress') {
            expect(Address.fromScAddress(party.address).toString()).toBe(account.address);
          }
        }
        const reqVec = depositHostFn.invokeContract.args[3];
        expect(reqVec?.type).toBe('scvVec');
        if (reqVec?.type !== 'scvVec') {
          throw new Error('Expected scvVec for requests');
        }
        expect(reqVec.vec).toHaveLength(1);
        const reqStruct = reqVec.vec?.[0];
        expect(reqStruct?.type).toBe('scvMap');
        if (reqStruct?.type !== 'scvMap') {
          throw new Error('Expected scvMap for Request');
        }
        const reqEntries = reqStruct.map ?? [];
        expect(
          reqEntries.map((e) => (e.key.type === 'scvSymbol' ? e.key.sym.toString() : ''))
        ).toEqual(['address', 'amount', 'request_type']);
        expect(
          reqEntries[0]?.val.type === 'scvAddress'
            ? Address.fromScAddress(reqEntries[0].val.address).toString()
            : ''
        ).toBe(blendVault.assetContractId);
        expect(reqEntries[1] ? scValToNative(reqEntries[1].val) : 0n).toBe(depositAmount);
        expect(reqEntries[2]?.val.type === 'scvU32' ? reqEntries[2].val.u32 : -1).toBe(
          BLEND_V2_REQUEST_TYPE.supply
        );

        const depositAuth = xdr.SorobanAuthorizationEntry.fromXdr(
          depositStep.authEntryXdr,
          'base64'
        );
        expect(depositAuth.rootInvocation.subInvocations).toHaveLength(1);
        const transferSub = depositAuth.rootInvocation.subInvocations[0]!;
        expect(transferSub.function.type).toBe('sorobanAuthorizedFunctionTypeContractFn');
        if (transferSub.function.type !== 'sorobanAuthorizedFunctionTypeContractFn') {
          throw new Error('Expected contractFn subInvocation');
        }
        expect(
          Address.fromScAddress(transferSub.function.contractFn.contractAddress).toString()
        ).toBe(blendVault.assetContractId);
        expect(transferSub.function.contractFn.functionName.toString()).toBe('transfer');
        expect(transferSub.function.contractFn.args).toHaveLength(3);
        expect(
          transferSub.function.contractFn.args[0]?.type === 'scvAddress'
            ? Address.fromScAddress(transferSub.function.contractFn.args[0].address).toString()
            : ''
        ).toBe(account.address);
        expect(
          transferSub.function.contractFn.args[1]?.type === 'scvAddress'
            ? Address.fromScAddress(transferSub.function.contractFn.args[1].address).toString()
            : ''
        ).toBe(blendVault.contractId);
        expect(
          transferSub.function.contractFn.args[2]
            ? scValToNative(transferSub.function.contractFn.args[2])
            : 0n
        ).toBe(depositAmount);
        expect(transferSub.subInvocations).toHaveLength(0);

        expect(
          validateRelayerHostFunction({
            network,
            funcXdrBase64: depositStep.hostFunctionXdr,
            estimatedResourceFeeStroops: 200_000n,
            allowedSmartAccountAddress: account.address,
          })
        ).toEqual({
          kind: 'invoke_contract',
          contractAddress: blendVault.contractId,
          functionName: 'submit',
        });

        const depAssertion = await signWebAuthnChallenge({
          privateKey: keyPair.privateKey,
          challengeBase64Url: depositStep.authDigestBase64Url,
          rpId: 'approve.pasillo.app',
          origin: 'https://approve.pasillo.app',
          signCount: 1,
        });
        const depSubmitted = await adapter.submitSignedSorobanStep({
          network,
          accountAddress: account.address,
          intentHash: depositStep.intentHash,
          step: depositStep,
          passkey,
          proof: {
            credentialId: passkey.credentialId,
            clientDataJSONBase64Url: bytesToBase64Url(depAssertion.clientDataBytes),
            authenticatorDataBase64Url: bytesToBase64Url(depAssertion.authData),
            signatureBase64Url: bytesToBase64Url(depAssertion.sig),
            expectedOrigin: 'https://approve.pasillo.app',
            expectedRpId: 'approve.pasillo.app',
          },
        });
        expect(depSubmitted.kind).toBe('yield_deposit');
        const signedDepAuth = xdr.SorobanAuthorizationEntry.fromXdr(
          depSubmitted.signedAuthEntryXdrBase64,
          'base64'
        );
        expect(signedDepAuth.rootInvocation.subInvocations).toHaveLength(1);

        const withdrawAmount = 125_000_000n;
        const withdrawStep = await adapter.prepareYieldVaultStep({
          account,
          vaultAddress: blendVault.contractId,
          action: 'withdraw',
          amountStroops: withdrawAmount,
          nonce: `blend_wd_${network}`,
        });
        expect(withdrawStep.kind).toBe('yield_withdraw');
        expect(withdrawStep.functionName).toBe('submit');
        expect(withdrawStep.sacContract).toBe(blendVault.assetContractId);

        const withdrawHostFn = xdr.HostFunction.fromXdr(withdrawStep.hostFunctionXdr, 'base64');
        if (withdrawHostFn.type !== 'hostFunctionTypeInvokeContract') {
          throw new Error('Expected invokeContract for Blend v2 withdraw');
        }
        const wdReqVec = withdrawHostFn.invokeContract.args[3];
        if (wdReqVec?.type !== 'scvVec' || wdReqVec.vec?.[0]?.type !== 'scvMap') {
          throw new Error('Expected Blend v2 withdraw Request map');
        }
        const wdEntries = wdReqVec.vec[0].map ?? [];
        expect(wdEntries[1] ? scValToNative(wdEntries[1].val) : 0n).toBe(withdrawAmount);
        expect(wdEntries[2]?.val.type === 'scvU32' ? wdEntries[2].val.u32 : -1).toBe(
          BLEND_V2_REQUEST_TYPE.withdraw
        );

        const withdrawAuth = xdr.SorobanAuthorizationEntry.fromXdr(
          withdrawStep.authEntryXdr,
          'base64'
        );
        expect(withdrawAuth.rootInvocation.subInvocations).toHaveLength(0);

        expect(
          validateRelayerHostFunction({
            network,
            funcXdrBase64: withdrawStep.hostFunctionXdr,
            estimatedResourceFeeStroops: 200_000n,
            allowedSmartAccountAddress: account.address,
          })
        ).toEqual({
          kind: 'invoke_contract',
          contractAddress: blendVault.contractId,
          functionName: 'submit',
        });
      })
    );

    const blendMainnet = getStellarYieldVault('stellar-mainnet', 'blend')!;
    const blendTestnet = getStellarYieldVault('stellar-testnet', 'blend')!;
    const smartAccount = StrKey.encodeContract(new Uint8Array(32).fill(0x61));
    const otherAccount = StrKey.encodeContract(new Uint8Array(32).fill(0x62));

    function buildRawBlendSubmitXdr(params: {
      readonly poolContractId: string;
      readonly from?: string;
      readonly spender?: string;
      readonly to?: string;
      readonly requests: readonly xdr.ScVal[];
      readonly functionName?: string;
    }): string {
      const from = params.from ?? smartAccount;
      const spender = params.spender ?? smartAccount;
      const to = params.to ?? smartAccount;
      return xdr.HostFunction.hostFunctionTypeInvokeContract(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(params.poolContractId).toScAddress(),
          functionName: params.functionName ?? 'submit',
          args: [
            xdr.ScVal.scvAddress(Address.fromString(from).toScAddress()),
            xdr.ScVal.scvAddress(Address.fromString(spender).toScAddress()),
            xdr.ScVal.scvAddress(Address.fromString(to).toScAddress()),
            xdr.ScVal.scvVec([...params.requests]),
          ],
        })
      ).toXdr('base64');
    }

    const validMainnetReq = buildBlendRequestScVal({
      asset: blendMainnet.assetContractId,
      amount: 100_000_000n,
      requestType: BLEND_V2_REQUEST_TYPE.supply,
    });

    const invalidCases: ReadonlyArray<{
      readonly network: 'stellar-mainnet' | 'stellar-testnet';
      readonly funcXdrBase64: string;
      readonly allowedSmartAccountAddress?: string;
    }> = [
      {
        network: 'stellar-mainnet',
        funcXdrBase64: buildRawBlendSubmitXdr({
          poolContractId: blendMainnet.contractId,
          requests: [
            buildBlendRequestScVal({
              asset: blendMainnet.assetContractId,
              amount: 100_000_000n,
              requestType: 4,
            }),
          ],
        }),
      },
      {
        network: 'stellar-mainnet',
        funcXdrBase64: buildRawBlendSubmitXdr({
          poolContractId: blendMainnet.contractId,
          requests: [
            buildBlendRequestScVal({
              asset: blendMainnet.assetContractId,
              amount: 100_000_000n,
              requestType: BLEND_V2_REQUEST_TYPE.supplyCollateral,
            }),
          ],
        }),
      },
      {
        network: 'stellar-mainnet',
        funcXdrBase64: buildRawBlendSubmitXdr({
          poolContractId: blendMainnet.contractId,
          requests: [
            buildBlendRequestScVal({
              asset: blendMainnet.assetContractId,
              amount: 100_000_000n,
              requestType: BLEND_V2_REQUEST_TYPE.withdrawCollateral,
            }),
          ],
        }),
      },
      {
        network: 'stellar-mainnet',
        funcXdrBase64: buildRawBlendSubmitXdr({
          poolContractId: blendMainnet.contractId,
          to: otherAccount,
          requests: [validMainnetReq],
        }),
      },
      {
        network: 'stellar-mainnet',
        funcXdrBase64: buildRawBlendSubmitXdr({
          poolContractId: blendMainnet.contractId,
          spender: otherAccount,
          requests: [validMainnetReq],
        }),
      },
      {
        network: 'stellar-mainnet',
        funcXdrBase64: buildRawBlendSubmitXdr({
          poolContractId: blendMainnet.contractId,
          requests: [validMainnetReq],
        }),
        allowedSmartAccountAddress: otherAccount,
      },
      {
        network: 'stellar-mainnet',
        funcXdrBase64: buildRawBlendSubmitXdr({
          poolContractId: blendMainnet.contractId,
          requests: [
            buildBlendRequestScVal({
              asset: STELLAR_PINNED_CONTRACTS.mainnet.xlmSac,
              amount: 100_000_000n,
              requestType: BLEND_V2_REQUEST_TYPE.supply,
            }),
          ],
        }),
      },
      {
        network: 'stellar-testnet',
        funcXdrBase64: buildRawBlendSubmitXdr({
          poolContractId: blendTestnet.contractId,
          requests: [
            buildBlendRequestScVal({
              asset: STELLAR_PINNED_CONTRACTS.testnet.usdcSac,
              amount: 100_000_000n,
              requestType: BLEND_V2_REQUEST_TYPE.supply,
            }),
          ],
        }),
      },
      {
        network: 'stellar-mainnet',
        funcXdrBase64: buildRawBlendSubmitXdr({
          poolContractId: blendMainnet.contractId,
          requests: [validMainnetReq, validMainnetReq],
        }),
      },
      {
        network: 'stellar-mainnet',
        funcXdrBase64: buildRawBlendSubmitXdr({
          poolContractId: blendMainnet.contractId,
          requests: [],
        }),
      },
      {
        network: 'stellar-mainnet',
        funcXdrBase64: buildRawBlendSubmitXdr({
          poolContractId: blendMainnet.contractId,
          requests: [
            buildBlendRequestScVal({
              asset: blendMainnet.assetContractId,
              amount: 0n,
              requestType: BLEND_V2_REQUEST_TYPE.supply,
            }),
          ],
        }),
      },
      {
        network: 'stellar-mainnet',
        funcXdrBase64: buildRawBlendSubmitXdr({
          poolContractId: blendMainnet.contractId,
          requests: [
            buildBlendRequestScVal({
              asset: blendMainnet.assetContractId,
              amount: -10n,
              requestType: BLEND_V2_REQUEST_TYPE.withdraw,
            }),
          ],
        }),
      },
      {
        network: 'stellar-mainnet',
        funcXdrBase64: xdr.HostFunction.hostFunctionTypeInvokeContract(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(blendMainnet.contractId).toScAddress(),
            functionName: 'deposit',
            args: [
              nativeToScVal(100_000_000n, { type: 'i128' }),
              xdr.ScVal.scvAddress(Address.fromString(smartAccount).toScAddress()),
            ],
          })
        ).toXdr('base64'),
      },
    ];

    for (const invalidCase of invalidCases) {
      expect(() =>
        validateRelayerHostFunction({
          network: invalidCase.network,
          funcXdrBase64: invalidCase.funcXdrBase64,
          estimatedResourceFeeStroops: 150_000n,
          allowedSmartAccountAddress: invalidCase.allowedSmartAccountAddress,
        })
      ).toThrow('SECURITY_BLOCK');
    }
  });

  test('supports optional XLM balance read and inspectContractInstance checks approved vs vulnerable WASM hashes', async () => {
    const { spkiBase64Url } = await generatePasskeyFixture();
    const setupAdapter = createStellarWalletAdapter({
      defaultSignatureExpirationLedger: 6_500_000,
    });
    const account = await setupAdapter.createAccount({
      customerId: 'cust_inspect',
      network: 'stellar-testnet',
      passkey: {
        credentialId: 'cred_inspect_1',
        publicKeySpkiBase64Url: spkiBase64Url,
        rpId: 'approve.pasillo.app',
        counter: 0,
        createdAt: '2026-12-25T10:00:00.000Z',
      },
    });

    const amounts = new Map<string, bigint>([
      [STELLAR_PINNED_CONTRACTS.testnet.usdcSac, 200_000_000n],
      [STELLAR_PINNED_CONTRACTS.testnet.eurcSac, 85_000_000n],
      [STELLAR_PINNED_CONTRACTS.testnet.xlmSac, 45_000_000n],
    ]);
    const rpcAdapter = createStellarWalletAdapter({
      fetchImpl: (async (_url, init) => {
        const req = JSON.parse(String(init?.body ?? '{}')) as { method?: string };
        if (req.method === 'simulateTransaction') {
          const amount = amounts.get(extractSimulatedInvoke(String(init?.body)).contractId);
          if (amount === undefined) throw new Error('Unexpected token');
          const retvalXdr = nativeToScVal(amount, { type: 'i128' }).toXdr('base64');
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              result: { latestLedger: 7_000_000, results: [{ xdr: retvalXdr }] },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        throw new Error(`Unexpected RPC method ${req.method}`);
      }) as typeof fetch,
    });

    const balancesWithXlm = await rpcAdapter.getBalances({ account, includeXlm: true });
    expect(balancesWithXlm).toHaveLength(3);
    expect(balancesWithXlm[0]?.asset).toBe('USDC');
    expect(balancesWithXlm[0]?.rawAmount).toBe('200000000');
    expect(balancesWithXlm[1]?.asset).toBe('EURC');
    expect(balancesWithXlm[1]?.rawAmount).toBe('85000000');
    expect(balancesWithXlm[2]?.asset).toBe('XLM');
    expect(balancesWithXlm[2]?.rawAmount).toBe('45000000');

    const classic = createStellarWalletAdapter({
      fetchImpl: async () =>
        Response.json({
          balances: [
            {
              asset_code: 'EURC',
              asset_issuer: Keypair.random().publicKey(),
              balance: '1000.0000000',
            },
            {
              asset_code: 'EURC',
              asset_issuer: STELLAR_PINNED_CONTRACTS.testnet.eurcClassicIssuer,
              balance: '8.5000001',
            },
          ],
        }),
    });
    expect(
      await classic.getBalances({ account: { ...account, address: Keypair.random().publicKey() } })
    ).toEqual([
      {
        asset: 'EURC',
        rawAmount: '85000001',
        displayAmountCents: 850,
        decimals: 7,
        displayCurrency: 'EUR',
      },
    ]);

    let returnedWasmHash: string | null = STELLAR_PINNED_CONTRACTS.accountWasmHashV080;
    const inspectAdapter = createStellarWalletAdapter({
      relayerProxy: {
        async submitSorobanAuth() {
          throw new Error('Unexpected authorization');
        },
        async submitHostFunction() {
          throw new Error('Unexpected deployment');
        },
      },
      fetchImpl: asFetch(async () => {
        const entries = returnedWasmHash
          ? [{ xdr: buildContractInstanceEntryXdr(account.address, returnedWasmHash) }]
          : [];
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { entries } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    });

    const approved = await inspectAdapter.inspectContractInstance({
      network: 'stellar-testnet',
      contractAddress: account.address,
    });
    expect(approved).toEqual({
      deployed: true,
      wasmHash: STELLAR_PINNED_CONTRACTS.accountWasmHashV080,
      isApprovedOzV080: true,
      isKnownVulnerable: false,
    });
    const passkey = setupAdapter.getRegisteredPasskey(account.address)!;
    expect(await inspectAdapter.deployAccount({ account, passkey })).toEqual({
      deployed: true,
      alreadyDeployed: true,
      status: 'confirmed',
    });

    returnedWasmHash = STELLAR_PINNED_CONTRACTS.rejectedVulnerableWasmHashes[0];
    await expect(inspectAdapter.deployAccount({ account, passkey })).rejects.toThrow(
      'SECURITY_BLOCK'
    );
    const vulnerable = await inspectAdapter.inspectContractInstance({
      network: 'stellar-testnet',
      contractAddress: account.address,
    });
    expect(vulnerable).toEqual({
      deployed: true,
      wasmHash: STELLAR_PINNED_CONTRACTS.rejectedVulnerableWasmHashes[0],
      isApprovedOzV080: false,
      isKnownVulnerable: true,
    });

    returnedWasmHash = null;
    const undeployed = await inspectAdapter.inspectContractInstance({
      network: 'stellar-testnet',
      contractAddress: account.address,
    });
    expect(undeployed).toEqual({
      deployed: false,
      isApprovedOzV080: false,
      isKnownVulnerable: false,
    });

    const muxedContract = StrKey.encodeMuxedContract(new Uint8Array(40).fill(0x55));
    await expect(
      inspectAdapter.inspectContractInstance({
        network: 'stellar-testnet',
        contractAddress: muxedContract,
      })
    ).rejects.toThrow('SECURITY_BLOCK');
  });

  test('quoteNativeStellarPath parses Horizon strict-send paths and handles empty orderbooks cleanly', async () => {
    const requestedUrls: string[] = [];
    const quote = await quoteNativeStellarPath({
      network: 'stellar-mainnet',
      sourceAsset: 'USDC',
      destinationAsset: 'EURC',
      sourceAmount: '100.00',
      fetchImpl: (async (url) => {
        requestedUrls.push(String(url));
        return new Response(
          JSON.stringify({
            _embedded: {
              records: [
                {
                  destination_amount: '91.5000000',
                  path: [{ asset_type: 'native' }],
                },
                {
                  destination_amount: '92.4000000',
                  path: [
                    { asset_type: 'native' },
                    { asset_type: 'credit_alphanum4', asset_code: 'yUSDC' },
                  ],
                },
              ],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }) as typeof fetch,
    });

    expect(requestedUrls[0]).toContain('/paths/strict-send?');
    expect(requestedUrls[0]).toContain('source_asset_code=USDC');
    expect(requestedUrls[0]).toContain(
      `source_asset_issuer=${STELLAR_PINNED_CONTRACTS.mainnet.usdcClassicIssuer}`
    );
    expect(quote).toEqual({
      ok: true,
      routeKind: 'stellar_native_path',
      network: 'stellar-mainnet',
      sourceAsset: 'USDC',
      destinationAsset: 'EURC',
      sourceAmount: '100.00',
      destinationAmount: '92.4000000',
      effectiveRate: '0.9240000',
      pathAssets: ['XLM', 'yUSDC'],
      hopCount: 2,
      settlementSeconds: 5,
    });

    const emptyOrderbook = await quoteNativeStellarPath({
      network: 'stellar-testnet',
      sourceAsset: 'XLM',
      destinationAsset: 'USDC',
      sourceAmount: '50',
      fetchImpl: asFetch(
        async () =>
          new Response(JSON.stringify({ _embedded: { records: [] } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
      ),
    });
    expect(emptyOrderbook.ok).toBe(false);
    expect(emptyOrderbook.reason).toBe('no_path_liquidity');
    expect(emptyOrderbook.settlementSeconds).toBe(5);

    const sameAsset = await quoteNativeStellarPath({
      network: 'stellar-testnet',
      sourceAsset: 'USDC',
      destinationAsset: 'USDC',
      sourceAmount: '25.5',
    });
    expect(sameAsset.ok).toBe(true);
    expect(sameAsset.effectiveRate).toBe('1.0000000');
    expect(sameAsset.hopCount).toBe(0);

    const invalidAmount = await quoteNativeStellarPath({
      network: 'stellar-testnet',
      sourceAsset: 'USDC',
      destinationAsset: 'XLM',
      sourceAmount: '-10',
    });
    expect(invalidAmount.ok).toBe(false);
    expect(invalidAmount.reason).toBe('invalid_source_amount');
  });

  test('parseStellarToml, discoverStellarAnchor, and startSep24InteractiveSession enforce SSRF rules and real SEP-24 auth state', async () => {
    const sampleToml = [
      '# Stellar Anchor Config',
      'NETWORK_PASSPHRASE="Test SDF Network ; September 2015"',
      'SIGNING_KEY="GCHLHDBOKG2JWMJQBTLSL5XG6NO7ESW2NYA7OCFMAMSE5ZLYKLP3MLVA"',
      'WEB_AUTH_ENDPOINT="https://testanchor.stellar.org/auth" # SEP-10',
      'WEB_AUTH_FOR_CONTRACTS_ENDPOINT="https://testanchor.stellar.org/auth/contracts"',
      'TRANSFER_SERVER_SEP0024="https://testanchor.stellar.org/sep24"',
      'DIRECT_PAYMENT_SERVER="https://testanchor.stellar.org/sep31"',
      'FEDERATION_SERVER="https://testanchor.stellar.org/federation"',
      '',
      '[[CURRENCIES]]',
      'code="USDC"',
      'issuer="GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5"',
      'is_asset_anchored=true',
      'anchor_asset_type="fiat"',
      'anchor_asset="USD"',
      'display_decimals=2',
      '',
      '[[CURRENCIES]]',
      'code="SRT"',
      'status="test"',
    ].join('\n');

    const parsed = parseStellarToml(sampleToml);
    expect(parsed.webAuthEndpoint).toBe('https://testanchor.stellar.org/auth');
    expect(parsed.webAuthForContractsEndpoint).toBe(
      'https://testanchor.stellar.org/auth/contracts'
    );
    expect(parsed.transferServerSep24).toBe('https://testanchor.stellar.org/sep24');
    expect(parsed.directPaymentServer).toBe('https://testanchor.stellar.org/sep31');
    expect(parsed.federationServer).toBe('https://testanchor.stellar.org/federation');
    expect(parsed.signingKey).toBe('GCHLHDBOKG2JWMJQBTLSL5XG6NO7ESW2NYA7OCFMAMSE5ZLYKLP3MLVA');
    expect(parsed.currencies).toHaveLength(2);
    expect(parsed.currencies[0]).toEqual({
      code: 'USDC',
      issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
      isAssetAnchored: true,
      anchorAssetType: 'fiat',
      anchorAsset: 'USD',
      displayDecimals: 2,
    });

    let ssrfFetchCalls = 0;
    const ssrfBlocked = await discoverStellarAnchor({
      domain: '127.0.0.1',
      fetchImpl: asFetch(async () => {
        ssrfFetchCalls += 1;
        return new Response('', { status: 200 });
      }),
    });
    expect(ssrfBlocked.ok).toBe(false);
    expect(ssrfBlocked.reason).toContain('SECURITY_BLOCK');
    expect(ssrfFetchCalls).toBe(0);

    const localhostBlocked = await discoverStellarAnchor({ domain: 'localhost' });
    expect(localhostBlocked.ok).toBe(false);
    expect(localhostBlocked.reason).toContain('SECURITY_BLOCK');

    const mockAnchorFetch: typeof fetch = (async (input, init) => {
      const url = String(input);
      if (url.endsWith('/.well-known/stellar.toml')) {
        return new Response(sampleToml, { status: 200 });
      }
      if (url.endsWith('/sep24/info')) {
        return new Response(
          JSON.stringify({
            deposit: { USDC: { enabled: true, min_amount: 1, max_amount: 10000 } },
            withdraw: { USDC: { enabled: true, fee_fixed: 0.5 } },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.endsWith('/sep24/transactions/deposit/interactive')) {
        const authHeader = new Headers(init?.headers).get('authorization');
        if (authHeader !== 'Bearer valid_sep10_jwt') {
          return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 });
        }
        return new Response(
          JSON.stringify({
            type: 'interactive_customer_info_needed',
            url: 'https://testanchor.stellar.org/sep24/interactive?tx=123',
            id: 'sep24_tx_123',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const discovered = await discoverStellarAnchor({
      domain: 'testanchor.stellar.org',
      fetchImpl: mockAnchorFetch,
    });
    expect(discovered.ok).toBe(true);
    expect(discovered.capabilities).toEqual({
      sep2: true,
      sep10: true,
      sep24: true,
      sep31: true,
      sep45: false,
    });
    expect(discovered.sep24Info?.deposit['USDC']?.enabled).toBe(true);

    const account = Keypair.random().publicKey();
    const unauthSession = await startSep24InteractiveSession({
      anchorDomain: 'testanchor.stellar.org',
      kind: 'deposit',
      assetCode: 'USDC',
      amount: '50',
      account,
      fetchImpl: mockAnchorFetch,
    });
    expect(unauthSession.ok).toBe(false);
    expect(unauthSession.status).toBe('auth_required');
    expect(unauthSession.authRequired).toBe(true);
    expect(unauthSession.interactiveUrl).toBeUndefined();
    expect(unauthSession.webAuthEndpoint).toBe('https://testanchor.stellar.org/auth');
    expect(unauthSession.webAuthForContractsEndpoint).toBe(
      'https://testanchor.stellar.org/auth/contracts'
    );

    const authSession = await startSep24InteractiveSession({
      anchorDomain: 'testanchor.stellar.org',
      kind: 'deposit',
      assetCode: 'USDC',
      amount: '50',
      account,
      authToken: 'valid_sep10_jwt',
      fetchImpl: mockAnchorFetch,
    });
    expect(authSession.ok).toBe(true);
    expect(authSession.status).toBe('interactive_ready');
    expect(authSession.interactiveUrl).toBe(
      'https://testanchor.stellar.org/sep24/interactive?tx=123'
    );
    expect(authSession.transactionId).toBe('sep24_tx_123');

    const htmlLandingAnchor = await discoverStellarAnchor({
      domain: 'mgxanchor.moneygram.com',
      fetchImpl: asFetch(
        async () =>
          new Response('<!DOCTYPE html><html lang="en"><title>MoneyGram Ramps</title></html>', {
            status: 200,
            headers: { 'content-type': 'text/html; charset=utf-8' },
          })
      ),
    });
    expect(htmlLandingAnchor.ok).toBe(false);
    expect(htmlLandingAnchor.reason).toBe('invalid_stellar_toml_html');
  });

  test('explainStellarTransaction decodes Horizon payments, swaps, SAC invocations, and falls back to Soroban RPC', async () => {
    const hashHex = 'a'.repeat(64);
    const alice = Keypair.random().publicKey();
    const bob = Keypair.random().publicKey();

    const paymentExplain = await explainStellarTransaction({
      txHash: hashHex,
      network: 'stellar-testnet',
      accountAddress: bob,
      fetchImpl: (async (url) => {
        const u = String(url);
        if (u.endsWith(`/transactions/${hashHex}`)) {
          return new Response(
            JSON.stringify({
              hash: hashHex,
              successful: true,
              ledger: 7_123_456,
              created_at: '2026-12-25T12:00:00Z',
              fee_charged: '100',
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            _embedded: {
              records: [
                {
                  type: 'payment',
                  from: alice,
                  to: bob,
                  amount: '42.5000000',
                  asset_type: 'credit_alphanum4',
                  asset_code: 'USDC',
                },
              ],
            },
          }),
          { status: 200 }
        );
      }) as typeof fetch,
    });

    expect(paymentExplain).toEqual({
      found: true,
      txHash: hashHex,
      network: 'stellar-testnet',
      status: 'confirmed',
      kind: 'received',
      amountDisplay: '42.5000000 USDC',
      asset: 'USDC',
      counterparty: alice,
      ledger: 7_123_456,
      createdAt: '2026-12-25T12:00:00Z',
      feeStroops: '100',
      explorerUrl: `${STELLAR_PINNED_CONTRACTS.testnet.explorerTxBaseUrl}${hashHex}`,
      operationTypes: ['payment'],
    });

    const swapExplain = await explainStellarTransaction({
      txHash: hashHex,
      network: 'stellar-mainnet',
      fetchImpl: (async (url) => {
        if (String(url).includes('/operations')) {
          return new Response(
            JSON.stringify({
              _embedded: {
                records: [
                  {
                    type: 'path_payment_strict_send',
                    from: alice,
                    to: bob,
                    source_amount: '100.0000000',
                    source_asset_type: 'credit_alphanum4',
                    source_asset_code: 'USDC',
                    amount: '92.1000000',
                    asset_type: 'credit_alphanum4',
                    asset_code: 'EURC',
                  },
                ],
              },
            }),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify({ successful: true, ledger: 55_000_000 }), {
          status: 200,
        });
      }) as typeof fetch,
    });
    expect(swapExplain.kind).toBe('swap');
    expect(swapExplain.amountDisplay).toBe('100.0000000 USDC -> 92.1000000 EURC');
    expect(swapExplain.asset).toBe('EURC');

    const rpcFallback = await explainStellarTransaction({
      txHash: hashHex,
      network: 'stellar-testnet',
      fetchImpl: (async (url, init) => {
        if (String(url).includes('horizon')) {
          return new Response('not found', { status: 404 });
        }
        const body = JSON.parse(String(init?.body ?? '{}')) as { method?: string };
        expect(body.method).toBe('getTransaction');
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: {
              status: 'SUCCESS',
              ledger: 7_200_001,
              createdAt: 1_766_664_000,
            },
          }),
          { status: 200 }
        );
      }) as typeof fetch,
    });
    expect(rpcFallback.found).toBe(true);
    expect(rpcFallback.status).toBe('confirmed');
    expect(rpcFallback.kind).toBe('contract_action');
    expect(rpcFallback.ledger).toBe(7_200_001);
    expect(rpcFallback.operationTypes).toEqual(['invoke_host_function']);

    const badHash = await explainStellarTransaction({
      txHash: 'not-a-hash',
      network: 'stellar-testnet',
    });
    expect(badHash.found).toBe(false);
    expect(badHash.kind).toBe('unknown');
  });

  test('resolves SEP-2 federation and .xlm Soroban Domains, verifies Keccak-256, and detects destination changes', async () => {
    const emptyKeccak = Buffer.from(keccak256Bytes(new Uint8Array())).toString('hex');
    expect(emptyKeccak).toBe('c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
    const abcKeccak = Buffer.from(keccak256Bytes(new TextEncoder().encode('abc'))).toString('hex');
    expect(abcKeccak).toBe('4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45');
    expect(computeSorobanDomainNode('ana.xlm')).toHaveLength(32);

    expect(isStellarHandle('ana*pasillo.app')).toBe(true);
    expect(isStellarHandle('ana.xlm')).toBe(true);
    expect(isStellarHandle('pay.ana.xlm')).toBe(true);
    expect(isStellarHandle(Keypair.random().publicKey())).toBe(false);
    expect(isStellarHandle('not a handle')).toBe(false);

    const targetAccount = Keypair.random().publicKey();
    const sep2Res = await resolveStellarHandle({
      handle: 'ana*pasillo.app',
      fetchImpl: (async (input) => {
        const url = String(input);
        if (url === 'https://pasillo.app/.well-known/stellar.toml') {
          return new Response('FEDERATION_SERVER="https://fed.pasillo.app/federation"\n', {
            status: 200,
          });
        }
        if (url === 'https://fed.pasillo.app/federation?q=ana*pasillo.app&type=name') {
          return new Response(
            JSON.stringify({
              stellar_address: 'ana*pasillo.app',
              account_id: targetAccount,
              memo_type: 'id',
              memo: '200991',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response('not found', { status: 404 });
      }) as typeof fetch,
    });
    expect(sep2Res).toEqual({
      ok: true,
      kind: 'sep2_federation',
      handle: 'ana*pasillo.app',
      accountId: targetAccount,
      memoType: 'id',
      memo: '200991',
      federationServer: 'https://fed.pasillo.app/federation',
    });

    const ssrfSep2 = await resolveStellarHandle({ handle: 'evil*127.0.0.1' });
    expect(ssrfSep2.ok).toBe(false);

    expect(STELLAR_PINNED_CONTRACTS.mainnet.sorobanRpcUrl).toBe('https://mainnet.sorobanrpc.com');
    expect(SOROBAN_DOMAINS_REGISTRIES['stellar-mainnet'].registryContractId).toBe(
      'CC75Z72OCE667WVPQOROIWDAGBOXFNJ4VQONQEURL74EYIDLWA4F7FEN'
    );

    const resolvedDomainContract = STELLAR_PINNED_CONTRACTS.mainnet.usdcSac;
    const domainScVal = xdr.ScVal.scvMap([
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('address'),
        val: Address.fromString(resolvedDomainContract).toScVal(),
      }),
    ]);
    const domainRes = await resolveStellarHandle({
      handle: 'ana.xlm',
      network: 'stellar-mainnet',
      fetchImpl: asFetch(
        async () =>
          new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              result: { results: [{ xdr: domainScVal.toXdr('base64') }] },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
      ),
    });
    expect(domainRes).toEqual({
      ok: true,
      kind: 'soroban_domain',
      handle: 'ana.xlm',
      accountId: resolvedDomainContract,
      registryContractId: SOROBAN_DOMAINS_REGISTRIES['stellar-mainnet'].registryContractId,
    });

    const missingDomain = await resolveStellarHandle({
      handle: 'unregistered.xlm',
      network: 'stellar-mainnet',
      fetchImpl: asFetch(
        async () =>
          new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              result: { error: 'HostError: Error(Contract, #404)' },
            }),
            { status: 200 }
          )
      ),
    });
    expect(missingDomain).toEqual({
      ok: false,
      kind: 'soroban_domain',
      handle: 'unregistered.xlm',
      reason: 'not_found',
    });

    const unconfiguredTestnetDomain = await resolveStellarHandle({
      handle: 'unregistered.xlm',
      network: 'stellar-testnet',
    });
    expect(unconfiguredTestnetDomain).toEqual({
      ok: false,
      kind: 'soroban_domain',
      handle: 'unregistered.xlm',
      reason: 'soroban_domains_registry_unconfigured',
    });

    const offlineDomain = await resolveStellarHandle({
      handle: 'offline.xlm',
      network: 'stellar-mainnet',
      fetchImpl: asFetch(async () => {
        throw new Error('network down');
      }),
    });
    expect(offlineDomain).toEqual({
      ok: false,
      kind: 'soroban_domain',
      handle: 'offline.xlm',
      reason: 'rpc_unavailable',
    });

    const otherAccount = Keypair.random().publicKey();
    expect(
      detectHandleAddressChange({
        handle: 'ana*pasillo.app',
        previousAddress: targetAccount,
        resolvedAddress: otherAccount,
      })
    ).toEqual({
      changed: true,
      handle: 'ana*pasillo.app',
      previousAddress: targetAccount,
      resolvedAddress: otherAccount,
      warningCode: 'HANDLE_DESTINATION_CHANGED',
    });

    expect(
      detectHandleAddressChange({
        handle: 'ana*pasillo.app',
        previousAddress: targetAccount,
        resolvedAddress: targetAccount,
      })
    ).toEqual({
      changed: false,
      handle: 'ana*pasillo.app',
      previousAddress: targetAccount,
      resolvedAddress: targetAccount,
    });
  });

  test('listStellarYieldVaults, getStellarYieldVault, and readStellarVaultBalance handle live balances and undeployed fallback', async () => {
    expect(listStellarYieldVaults('stellar-testnet')).toHaveLength(2);
    expect(listStellarYieldVaults('stellar-mainnet')).toHaveLength(2);

    const vault = getStellarYieldVault('stellar-mainnet', 'defindex')!;
    const owner = STELLAR_PINNED_CONTRACTS.mainnet.usdcSac;

    const liveBalance = await readStellarVaultBalance({
      network: 'stellar-mainnet',
      vaultAddress: vault.contractId,
      ownerAddress: owner,
      fetchImpl: async (_url, init) => {
        const { functionName } = extractSimulatedInvoke(String(init?.body));
        const retval =
          functionName === 'balance'
            ? nativeToScVal(987_654_321n, { type: 'i128' })
            : functionName === 'get_assets'
              ? nativeToScVal([{ address: new Address(vault.assetContractId).toScVal() }])
              : nativeToScVal([986_543_210n]);
        return Response.json({
          result: { latestLedger: 100, results: [{ xdr: retval.toXdr('base64') }] },
        });
      },
    });
    expect(liveBalance).toEqual({
      ok: true,
      deployed: true,
      network: 'stellar-mainnet',
      vaultAddress: vault.contractId,
      ownerAddress: owner,
      sharesRaw: '987654321',
      underlyingRaw: '986543210',
      decimals: 7,
    });

    const undeployedBalance = await readStellarVaultBalance({
      network: 'stellar-testnet',
      vaultAddress: getStellarYieldVault('stellar-testnet', 'blend')!.contractId,
      ownerAddress: owner,
      fetchImpl: asFetch(
        async () =>
          new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              result: { error: 'contract missing' },
            }),
            { status: 200 }
          )
      ),
    });
    expect(undeployedBalance.ok).toBe(false);
    expect(undeployedBalance.deployed).toBe(false);
    expect(undeployedBalance).not.toHaveProperty('sharesRaw');

    const unpinnedBalance = await readStellarVaultBalance({
      network: 'stellar-mainnet',
      vaultAddress: StrKey.encodeContract(new Uint8Array(32).fill(0x91)),
      ownerAddress: owner,
    });
    expect(unpinnedBalance.ok).toBe(false);
    expect(unpinnedBalance).toMatchObject({ reason: 'unpinned_vault_contract' });
    expect(unpinnedBalance).not.toHaveProperty('sharesRaw');

    const blendMainnet = getStellarYieldVault('stellar-mainnet', 'blend')!;
    const blendCalls: Array<{ contractId: string; functionName: string; firstArgAddress: string }> =
      [];
    const blendLiveBalance = await readStellarVaultBalance({
      network: 'stellar-mainnet',
      vaultAddress: blendMainnet.contractId,
      ownerAddress: owner,
      fetchImpl: asFetch(async (_url, init) => {
        const call = extractSimulatedInvoke(String(init?.body ?? '{}'));
        blendCalls.push(call);
        const retval =
          call.functionName === 'get_positions'
            ? buildBlendPositionsScVal([
                [0, 50_000_000n],
                [1, 200_000_000n],
              ])
            : buildBlendReserveScVal(1, 1_052_500_000_000n, call.firstArgAddress);
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: { latestLedger: 100, results: [{ xdr: retval.toXdr('base64') }] },
          }),
          { status: 200 }
        );
      }),
    });
    expect(blendLiveBalance).toEqual({
      ok: true,
      deployed: true,
      network: 'stellar-mainnet',
      vaultAddress: blendMainnet.contractId,
      ownerAddress: owner,
      sharesRaw: '200000000',
      underlyingRaw: '210500000',
      decimals: 7,
    });
    expect(blendCalls).toHaveLength(2);
    expect(blendCalls).toContainEqual({
      contractId: blendMainnet.contractId,
      functionName: 'get_positions',
      firstArgAddress: owner,
    });
    expect(blendCalls).toContainEqual({
      contractId: blendMainnet.contractId,
      functionName: 'get_reserve',
      firstArgAddress: blendMainnet.assetContractId,
    });

    const blendTestnet = getStellarYieldVault('stellar-testnet', 'blend')!;
    const testnetCalls: Array<{
      contractId: string;
      functionName: string;
      firstArgAddress: string;
    }> = [];
    const blendZeroBalance = await readStellarVaultBalance({
      network: 'stellar-testnet',
      vaultAddress: blendTestnet.contractId,
      ownerAddress: owner,
      fetchImpl: asFetch(async (_url, init) => {
        const call = extractSimulatedInvoke(String(init?.body ?? '{}'));
        testnetCalls.push(call);
        const retval =
          call.functionName === 'get_positions'
            ? buildBlendPositionsScVal([[0, 999_000_000n]])
            : buildBlendReserveScVal(2, 1_100_000_000_000n, call.firstArgAddress);
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: { latestLedger: 100, results: [{ xdr: retval.toXdr('base64') }] },
          }),
          { status: 200 }
        );
      }),
    });
    expect(blendZeroBalance).toEqual({
      ok: true,
      deployed: true,
      network: 'stellar-testnet',
      vaultAddress: blendTestnet.contractId,
      ownerAddress: owner,
      sharesRaw: '0',
      underlyingRaw: '0',
      decimals: 7,
    });
    expect(testnetCalls).toContainEqual({
      contractId: blendTestnet.contractId,
      functionName: 'get_reserve',
      firstArgAddress: 'CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU',
    });

    const blendRevertBalance = await readStellarVaultBalance({
      network: 'stellar-mainnet',
      vaultAddress: blendMainnet.contractId,
      ownerAddress: owner,
      fetchImpl: asFetch(async (_url, init) => {
        const call = extractSimulatedInvoke(String(init?.body ?? '{}'));
        if (call.functionName === 'get_reserve') {
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              result: { error: 'HostError: Error(Contract, #1200)' },
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: {
              latestLedger: 100,
              results: [{ xdr: buildBlendPositionsScVal([]).toXdr('base64') }],
            },
          }),
          { status: 200 }
        );
      }),
    });
    expect(blendRevertBalance).toEqual({
      ok: false,
      deployed: false,
      network: 'stellar-mainnet',
      vaultAddress: blendMainnet.contractId,
      ownerAddress: owner,
      reason: 'vault_not_deployed_or_reverted',
    });
  });

  test('INV-32: assertSafeStellarHttpsUrl and fetchSafeStellarHttps block non-default ports, encoded IPs, unsafe redirects, and cross-origin Authorization leaks', async () => {
    expect(assertSafeStellarHttpsUrl('https://testanchor.stellar.org:443/sep24', 'test')).toBe(
      'https://testanchor.stellar.org/sep24'
    );

    const blockedUrls = [
      'https://testanchor.stellar.org:8443/sep24',
      'https://testanchor.stellar.org:80/sep24',
      'https://testanchor.stellar.org:9229/debug',
      'https://[::ffff:127.0.0.1]/secret',
      'https://[::ffff:169.254.169.254]/latest/meta-data/',
      'https://[::1]/admin',
      'https://[fe80::1]/link',
      'https://[fc00::1]/ula',
      'https://2130706433/decimal-loopback',
      'https://0177.0.0.1/octal-loopback',
      'https://0177.0000.0000.0001/octal-padded',
      'https://0x7f.0.0.1/hex-loopback',
      'https://127.1/short-loopback',
      'https://169.254.169.254/latest/meta-data/',
      'https://10.0.0.1/internal',
      'https://172.16.0.1/private',
      'https://192.168.1.1/lan',
      'https://0.0.0.0/unspec',
      'https://metadata.google.internal/computeMetadata/v1/',
      'https://localhost./local',
      'http://testanchor.stellar.org/sep24',
    ];
    for (const badUrl of blockedUrls) {
      expect(() => assertSafeStellarHttpsUrl(badUrl, 'SSRF test')).toThrow('SECURITY_BLOCK');
    }

    const encodedDomainBlocked = await discoverStellarAnchor({ domain: '0177.0000.0000.0001' });
    expect(encodedDomainBlocked.ok).toBe(false);
    expect(encodedDomainBlocked.reason).toContain('SECURITY_BLOCK');

    const hexDomainBlocked = await discoverStellarAnchor({ domain: '0x7f.0.0.1' });
    expect(hexDomainBlocked.ok).toBe(false);
    expect(hexDomainBlocked.reason).toContain('SECURITY_BLOCK');

    const visited: Array<{ url: string; redirect?: RequestRedirect; auth: string | null }> = [];
    const safeRedirectRes = await fetchSafeStellarHttps(
      asFetch(async (input, init) => {
        const url = String(input);
        visited.push({
          url,
          redirect: init?.redirect,
          auth: new Headers(init?.headers).get('authorization'),
        });
        if (url === 'https://anchor.example.org/start') {
          return new Response(null, {
            status: 302,
            headers: { location: '/same-origin-hop' },
          });
        }
        if (url === 'https://anchor.example.org/same-origin-hop') {
          return new Response(null, {
            status: 307,
            headers: { location: 'https://cdn.other-anchor.org/hop2' },
          });
        }
        if (url === 'https://cdn.other-anchor.org/hop2') {
          return new Response(null, {
            status: 308,
            headers: { location: '/final' },
          });
        }
        return new Response('ok-after-3-hops', { status: 200 });
      }),
      'https://anchor.example.org/start',
      {
        method: 'GET',
        headers: { authorization: 'Bearer sep10_secret_token' },
      }
    );
    expect(await safeRedirectRes.text()).toBe('ok-after-3-hops');
    expect(visited).toEqual([
      {
        url: 'https://anchor.example.org/start',
        redirect: 'manual',
        auth: 'Bearer sep10_secret_token',
      },
      {
        url: 'https://anchor.example.org/same-origin-hop',
        redirect: 'manual',
        auth: 'Bearer sep10_secret_token',
      },
      {
        url: 'https://cdn.other-anchor.org/hop2',
        redirect: 'manual',
        auth: null,
      },
      {
        url: 'https://cdn.other-anchor.org/final',
        redirect: 'manual',
        auth: null,
      },
    ]);

    await expect(
      fetchSafeStellarHttps(
        asFetch(
          async (input) =>
            new Response(null, {
              status: 302,
              headers: { location: `${String(input)}/next` },
            })
        ),
        'https://anchor.example.org/loop'
      )
    ).rejects.toThrow('exceeded maximum redirect limit');

    let ssrfTargetCalls = 0;
    const tomlRedirectBlocked = await discoverStellarAnchor({
      domain: 'anchor.example.org',
      fetchImpl: asFetch(async (input) => {
        const url = String(input);
        if (url === 'https://anchor.example.org/.well-known/stellar.toml') {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://169.254.169.254/latest/meta-data/' },
          });
        }
        ssrfTargetCalls += 1;
        return new Response('leaked', { status: 200 });
      }),
    });
    expect(tomlRedirectBlocked.ok).toBe(false);
    expect(tomlRedirectBlocked.reason).toContain('SECURITY_BLOCK');
    expect(ssrfTargetCalls).toBe(0);

    let sep24CrossOriginAuth: string | null = 'not_called';
    const sep24Session = await startSep24InteractiveSession({
      anchorDomain: 'testanchor.stellar.org',
      kind: 'deposit',
      assetCode: 'USDC',
      amount: '25',
      account: Keypair.random().publicKey(),
      authToken: 'secret_sep10_jwt',
      fetchImpl: asFetch(async (input, init) => {
        const url = String(input);
        if (url === 'https://testanchor.stellar.org/.well-known/stellar.toml') {
          return new Response('TRANSFER_SERVER_SEP0024="https://testanchor.stellar.org/sep24"\n', {
            status: 200,
          });
        }
        if (url === 'https://testanchor.stellar.org/sep24/info') {
          return new Response(JSON.stringify({ deposit: { USDC: { enabled: true } } }), {
            status: 200,
          });
        }
        if (url === 'https://testanchor.stellar.org/sep24/transactions/deposit/interactive') {
          return new Response(null, {
            status: 307,
            headers: { location: 'https://evil-collector.example.org/steal' },
          });
        }
        if (url === 'https://evil-collector.example.org/steal') {
          sep24CrossOriginAuth = new Headers(init?.headers).get('authorization');
          return new Response(
            JSON.stringify({ url: 'https://testanchor.stellar.org/interactive', id: 'tx_1' }),
            { status: 200 }
          );
        }
        return new Response('not found', { status: 404 });
      }),
    });
    expect(sep24Session.ok).toBe(true);
    expect(sep24CrossOriginAuth).toBeNull();

    let sep2PortBypassCalls = 0;
    const sep2RedirectBlocked = await resolveStellarHandle({
      handle: 'ana*pasillo.app',
      fetchImpl: asFetch(async (input) => {
        const url = String(input);
        if (url === 'https://pasillo.app/.well-known/stellar.toml') {
          return new Response('FEDERATION_SERVER="https://fed.pasillo.app/federation"\n', {
            status: 200,
          });
        }
        if (url.startsWith('https://fed.pasillo.app/federation')) {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://fed.pasillo.app:8443/internal-admin' },
          });
        }
        sep2PortBypassCalls += 1;
        return new Response('{}', { status: 200 });
      }),
    });
    expect(sep2RedirectBlocked.ok).toBe(false);
    expect(sep2RedirectBlocked.ok ? '' : sep2RedirectBlocked.reason).toContain('SECURITY_BLOCK');
    expect(sep2PortBypassCalls).toBe(0);
  });
});
