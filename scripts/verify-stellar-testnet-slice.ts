import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Horizon,
  Keypair,
  Networks,
  Operation,
  rpc,
  scValToNative,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import { signDiditWebhookV2 } from '@stellar-whatsapp/didit';
import {
  bytesToBase64Url,
  type CanonicalTransferIntent,
  type DualWalletIdentity,
  summarizeUnifiedMulticurrencyPortfolio,
} from '@stellar-whatsapp/wallet-core';
import {
  buildArcDepositForBurnWithHookArgs,
  buildCctpV2StellarBridgePlan,
  createEvmWalletAdapter,
  EVM_PINNED_CONTRACTS,
  pollIrisCctpV2Attestation,
} from '@stellar-whatsapp/wallet-evm';
import {
  attachWebAuthnSignatureToAuthEntry,
  buildCctpDepositForBurnHostFunction,
  buildUnsignedApproveAuthEntry,
  buildUnsignedDepositForBurnAuthEntry,
  buildUsdcSacApproveHostFunction,
  buildUsdcSacTransferHostFunction,
  computePreimageV1AuthDigest,
  createOpenZeppelinChannelsRelayerProxy,
  createSorobanRpcRelayerProxy,
  createStellarWalletAdapter,
  credentialIdToBytes,
  encodeMuxedAccountAddress,
  MAX_RESOURCE_FEE_STROOPS,
  spkiBase64UrlToUncompressedP256,
  STELLAR_PINNED_CONTRACTS,
  type StellarRelayerProxy,
} from '@stellar-whatsapp/wallet-stellar';
import {
  buildRemittanceQuoteCard,
  buildSettlementReceiptCard,
  signWhatsAppPayload,
  whatsappAdapter,
} from '@stellar-whatsapp/whatsapp';
import { createFxApp } from '../apps/fx/src/app';
import { createRampApp } from '../apps/ramp/src/app';
import { assertFiatCustomerCopy, createWalletApprovalApp } from '../apps/wallet-approval/src/app';

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith('0x') ? hex.slice(2) : hex;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function encodeAsn1DerInteger(unsignedBigEndian: Uint8Array): Uint8Array {
  let start = 0;
  while (start < unsignedBigEndian.length - 1 && unsignedBigEndian[start] === 0x00) {
    start += 1;
  }
  const trimmed = unsignedBigEndian.subarray(start);
  const needsSignByte = ((trimmed[0] ?? 0) & 0x80) !== 0;
  const out = new Uint8Array(2 + (needsSignByte ? 1 : 0) + trimmed.length);
  out[0] = 0x02;
  out[1] = (needsSignByte ? 1 : 0) + trimmed.length;
  if (needsSignByte) {
    out[2] = 0x00;
    out.set(trimmed, 3);
  } else {
    out.set(trimmed, 2);
  }
  return out;
}

function rawP256SignatureToAsn1Der(raw64: Uint8Array): Uint8Array {
  const rDer = encodeAsn1DerInteger(raw64.subarray(0, 32));
  const sDer = encodeAsn1DerInteger(raw64.subarray(32, 64));
  const seq = new Uint8Array(2 + rDer.length + sDer.length);
  seq[0] = 0x30;
  seq[1] = rDer.length + sDer.length;
  seq.set(rDer, 2);
  seq.set(sDer, 2 + rDer.length);
  return seq;
}

async function signWebAuthnChallengeDer(input: {
  readonly privateKey: CryptoKey;
  readonly challengeBase64Url: string;
  readonly rpId: string;
  readonly origin: string;
  readonly signCount: number;
}) {
  const clientDataBytes = new TextEncoder().encode(
    JSON.stringify({
      type: 'webauthn.get',
      challenge: input.challengeBase64Url,
      origin: input.origin,
      crossOrigin: false,
    })
  );
  const rpHash = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input.rpId))
  );
  const authData = new Uint8Array(37);
  authData.set(rpHash, 0);
  authData[32] = 0x05;
  new DataView(authData.buffer).setUint32(33, input.signCount, false);
  const clientDataHash = new Uint8Array(await crypto.subtle.digest('SHA-256', clientDataBytes));
  const signedData = new Uint8Array(authData.length + clientDataHash.length);
  signedData.set(authData, 0);
  signedData.set(clientDataHash, authData.length);
  const rawSignature = new Uint8Array(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, input.privateKey, signedData)
  );
  return {
    clientDataBytes,
    authData,
    derSignature: rawP256SignatureToAsn1Der(rawSignature),
  };
}

async function fundTestnetAccount(publicKey: string): Promise<void> {
  const res = await fetch(`https://friendbot.stellar.org?addr=${encodeURIComponent(publicKey)}`, {
    signal: AbortSignal.timeout(25_000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Friendbot funding failed (${res.status}): ${body.slice(0, 200)}`);
  }
}

async function validatePinnedTestnetContracts(sorobanRpc: rpc.Server) {
  const testnet = STELLAR_PINNED_CONTRACTS.testnet;
  const wasmKey = xdr.LedgerKey.contractCode(
    new xdr.LedgerKeyContractCode({
      hash: hexToBytes(STELLAR_PINNED_CONTRACTS.accountWasmHashV080),
    })
  );
  const contractIds = {
    webAuthnVerifier: testnet.webAuthnVerifier,
    spendingLimitPolicy: testnet.spendingLimitPolicy,
    usdcSac: testnet.usdcSac,
    tokenMessengerMinter: testnet.tokenMessengerMinter,
    cctpForwarder: testnet.cctpForwarder,
    messageTransmitter: testnet.messageTransmitter,
  } as const;

  const contractKeys = Object.values(contractIds).map((id) =>
    xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: Address.fromString(id).toScAddress(),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.persistent,
      })
    )
  );

  const ledgerEntries = await sorobanRpc.getLedgerEntries(wasmKey, ...contractKeys);
  if (ledgerEntries.entries.length !== 1 + contractKeys.length) {
    throw new Error(
      `Expected ${1 + contractKeys.length} live pinned Testnet ledger entries, found ${ledgerEntries.entries.length}.`
    );
  }

  return {
    latestLedger: ledgerEntries.latestLedger,
    verifiedEntries: ledgerEntries.entries.length,
    accountWasmHashV080: STELLAR_PINNED_CONTRACTS.accountWasmHashV080,
    ...contractIds,
  };
}

async function submitClassicTx(
  horizon: Horizon.Server,
  signer: Keypair,
  operations: xdr.Operation[]
): Promise<{ txHash: string; ledger: number }> {
  const source = await horizon.loadAccount(signer.publicKey());
  const builder = new TransactionBuilder(source, {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  });
  for (const op of operations) {
    builder.addOperation(op);
  }
  const tx = builder.setTimeout(60).build();
  tx.sign(signer);
  const submitted = await horizon.submitTransaction(tx);
  return {
    txHash: submitted.hash,
    ledger: submitted.ledger,
  };
}

async function queryDeployedContractInstanceWasm(
  sorobanRpc: rpc.Server,
  contractId: string
): Promise<string> {
  const instanceKey = xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: Address.fromString(contractId).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent,
    })
  );
  const res = await sorobanRpc.getLedgerEntries(instanceKey);
  const entry = res.entries[0];
  if (!entry) {
    throw new Error(`Deployed smart account ${contractId} not found on Soroban Testnet.`);
  }
  const data = entry.val;
  if (
    data.type !== 'contractData' ||
    data.contractData.val.type !== 'scvContractInstance' ||
    data.contractData.val.instance.executable.type !== 'contractExecutableWasm'
  ) {
    throw new Error(`Unexpected contract instance shape for ${contractId}.`);
  }
  return Array.from(data.contractData.val.instance.executable.wasmHash.toBytes())
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function querySmartAccountContextRulesCount(
  sorobanRpc: rpc.Server,
  contractId: string
): Promise<number> {
  const dummy = new Account('GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF', '0');
  const tx = new TransactionBuilder(dummy, {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      Operation.invokeHostFunction({
        func: xdr.HostFunction.hostFunctionTypeInvokeContract(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(contractId).toScAddress(),
            functionName: 'get_context_rules_count',
            args: [],
          })
        ),
        auth: [],
      })
    )
    .setTimeout(30)
    .build();
  const sim = await sorobanRpc.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim) || !sim.result?.retval) {
    throw new Error(
      `Failed to query get_context_rules_count on ${contractId}: ${rpc.Api.isSimulationError(sim) ? sim.error : 'no retval'}`
    );
  }
  return Number(scValToNative(sim.result.retval));
}

async function runLivePasilloVerticalSlice(): Promise<void> {
  const origin = 'https://approve.pasillo.app';
  const rpId = 'approve.pasillo.app';
  const testnet = STELLAR_PINNED_CONTRACTS.testnet;
  const sorobanRpc = new rpc.Server(testnet.sorobanRpcUrl);
  const horizon = new Horizon.Server(testnet.horizonUrl);

  const sorobanHealth = await sorobanRpc.getHealth();
  if (sorobanHealth.status !== 'healthy') {
    throw new Error(`Soroban Testnet RPC unhealthy: ${JSON.stringify(sorobanHealth)}`);
  }

  const pinnedValidation = await validatePinnedTestnetContracts(sorobanRpc);

  const [arcChainIdRes, irisFees27To26Res, irisFees26To27Res] = await Promise.all([
    fetch(EVM_PINNED_CONTRACTS.networks['arc-testnet'].rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
      signal: AbortSignal.timeout(10_000),
    }),
    fetch(`${EVM_PINNED_CONTRACTS.cctpV2.irisSandboxUrl}/v2/burn/USDC/fees/27/26`, {
      signal: AbortSignal.timeout(10_000),
    }),
    fetch(`${EVM_PINNED_CONTRACTS.cctpV2.irisSandboxUrl}/v2/burn/USDC/fees/26/27`, {
      signal: AbortSignal.timeout(10_000),
    }),
  ]);
  const arcChainIdJson = (await arcChainIdRes.json()) as { result?: string };
  if (arcChainIdJson.result?.toLowerCase() !== '0x4cef52') {
    throw new Error(`Unexpected Arc Testnet chain ID: ${JSON.stringify(arcChainIdJson)}`);
  }
  const irisFeesStellarToArc = (await irisFees27To26Res.json()) as Array<{
    finalityThreshold?: number;
    minimumFee?: number;
  }>;
  const irisFeesArcToStellar = (await irisFees26To27Res.json()) as Array<{
    finalityThreshold?: number;
    minimumFee?: number;
  }>;

  const deployerKeypair = Keypair.random();
  const treasuryKeypair = Keypair.random();
  await Promise.all([
    fundTestnetAccount(deployerKeypair.publicKey()),
    fundTestnetAccount(treasuryKeypair.publicKey()),
  ]);

  const usdcClassicAsset = new Asset('USDC', testnet.usdcClassicIssuer);
  const treasuryTrustlineTx = await submitClassicTx(horizon, treasuryKeypair, [
    Operation.changeTrust({ asset: usdcClassicAsset }),
  ]);

  const ozChannelsUrl = process.env.OZ_CHANNELS_URL?.trim();
  const ozChannelsApiKey = process.env.OZ_CHANNELS_API_KEY?.trim();
  const useChannelsRelayer = Boolean(ozChannelsUrl && ozChannelsApiKey);

  const rpcRelayerProxy = createSorobanRpcRelayerProxy({
    feePayerSecret: deployerKeypair.secret(),
    rpcUrl: testnet.sorobanRpcUrl,
    allowCctpContracts: true,
    pollAttempts: 30,
    pollIntervalMs: 1_500,
  });

  const activeRelayerProxy: StellarRelayerProxy = useChannelsRelayer
    ? createOpenZeppelinChannelsRelayerProxy({
        baseUrl: ozChannelsUrl,
        apiKey: ozChannelsApiKey,
        pluginId: process.env.OZ_CHANNELS_PLUGIN_ID?.trim() || undefined,
        allowCctpContracts: true,
      })
    : rpcRelayerProxy;

  const stellarAdapter = createStellarWalletAdapter({
    mode: 'rpc',
    deployerPublicKey: deployerKeypair.publicKey(),
    relayerProxy: activeRelayerProxy,
  });
  const evmAdapter = createEvmWalletAdapter({
    engine: 'circle-msca',
    mode: 'rpc',
  });

  const approvalApp = createWalletApprovalApp({
    stellarAdapter,
    evmAdapter,
    origin,
    rpId,
  });

  const passkeyKeyPair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  const spki = bytesToBase64Url(
    new Uint8Array(await crypto.subtle.exportKey('spki', passkeyKeyPair.publicKey))
  );
  const publicKeyUncompressed65 = await spkiBase64UrlToUncompressedP256(spki);
  const credentialIdBytes = crypto.getRandomValues(new Uint8Array(32));
  const credentialId = bytesToBase64Url(credentialIdBytes);

  const [stellarRegRes, arcRegRes] = await Promise.all([
    approvalApp.request('/v1/accounts/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_ana_quito',
        family: 'stellar',
        network: 'stellar-testnet',
        passkey: {
          credentialId,
          publicKeySpkiBase64Url: spki,
          rpId,
          counter: 0,
        },
        recoveryGuardianIds: ['guardian_family_ec'],
      }),
    }),
    approvalApp.request('/v1/accounts/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_ana_quito',
        family: 'evm',
        network: 'arc-testnet',
        passkey: {
          credentialId,
          publicKeySpkiBase64Url: spki,
          rpId,
          counter: 0,
        },
        recoveryGuardianIds: ['guardian_family_ec'],
      }),
    }),
  ]);
  if (stellarRegRes.status !== 201 || arcRegRes.status !== 201) {
    throw new Error(
      `Dual wallet registration failed (stellar=${stellarRegRes.status}, arc=${arcRegRes.status}).`
    );
  }
  const stellarReg = (await stellarRegRes.json()) as {
    account: {
      accountId: string;
      customerId: string;
      lane: 'customer_self_custody';
      family: 'stellar';
      network: 'stellar-testnet';
      address: string;
      contractVersion: string;
      codeHashOrWasmHash: string;
      primaryPasskeyId: string;
      recoveryGuardianIds: string[];
      deployed: boolean;
      createdAt: string;
    };
  };
  const arcReg = (await arcRegRes.json()) as {
    account: {
      accountId: string;
      customerId: string;
      lane: 'customer_self_custody';
      family: 'evm';
      network: 'arc-testnet';
      address: `0x${string}`;
      contractVersion: string;
      codeHashOrWasmHash: string;
      primaryPasskeyId: string;
      recoveryGuardianIds: string[];
      deployed: boolean;
      createdAt: string;
    };
  };

  const deploymentArtifact = stellarAdapter.getDeploymentArtifact(stellarReg.account.address);
  if (!deploymentArtifact) {
    throw new Error('Missing CreateContractV2 deployment artifact for Stellar smart account.');
  }
  const deploySubmission = await rpcRelayerProxy.submitHostFunction({
    network: 'stellar-testnet',
    funcXdr: deploymentArtifact.hostFunctionXdrBase64,
    authXdrs: [],
    estimatedResourceFeeStroops: 350_000n,
  });

  const onChainWasmHash = await queryDeployedContractInstanceWasm(
    sorobanRpc,
    stellarReg.account.address
  );
  if (onChainWasmHash !== STELLAR_PINNED_CONTRACTS.accountWasmHashV080) {
    throw new Error(
      `Deployed WASM hash mismatch: expected ${STELLAR_PINNED_CONTRACTS.accountWasmHashV080}, got ${onChainWasmHash}`
    );
  }
  const initialContextRulesCount = await querySmartAccountContextRulesCount(
    sorobanRpc,
    stellarReg.account.address
  );

  const dualWalletIdentity: DualWalletIdentity = {
    customerId: 'cust_ana_quito',
    passkeyCredentialId: credentialId,
    stellarAccount: { ...stellarReg.account, deployed: true },
    arcAccount: arcReg.account,
  };

  await submitClassicTx(horizon, deployerKeypair, [
    Operation.changeTrust({ asset: usdcClassicAsset }),
    Operation.pathPaymentStrictReceive({
      sendAsset: Asset.native(),
      sendMax: '200.0000000',
      destination: deployerKeypair.publicKey(),
      destAsset: usdcClassicAsset,
      destAmount: '5.0000000',
      path: [],
    }),
  ]);

  const fundSmartAccountFn = buildUsdcSacTransferHostFunction({
    tokenContract: testnet.usdcSac,
    fromAddress: deployerKeypair.publicKey(),
    toAddress: dualWalletIdentity.stellarAccount.address,
    amountStroops: '50000000',
  });
  const fundSubmission = await rpcRelayerProxy.submitHostFunction({
    network: 'stellar-testnet',
    funcXdr: fundSmartAccountFn.toXdr('base64'),
    authXdrs: [],
    estimatedResourceFeeStroops: 250_000n,
  });

  const initialBalances = await stellarAdapter.getBalances({
    account: dualWalletIdentity.stellarAccount,
  });
  const initialUsdcStroops = BigInt(initialBalances[0]?.rawAmount ?? '0');
  if (initialUsdcStroops !== 50_000_000n) {
    throw new Error(
      `Expected 50000000 stroops USDC on Stellar smart account, got ${initialUsdcStroops}.`
    );
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const latestLedgerForCctp = (await sorobanRpc.getLatestLedger()).sequence;
  const cctpExpirationLedger = latestLedgerForCctp + 500;
  const cctpBurnStroops = 20_000_000n;

  const approveFn = buildUsdcSacApproveHostFunction({
    tokenContract: testnet.usdcSac,
    fromAddress: dualWalletIdentity.stellarAccount.address,
    spenderAddress: testnet.tokenMessengerMinter,
    amountStroops: cctpBurnStroops,
    expirationLedger: cctpExpirationLedger,
  });
  const unsignedApproveAuth = buildUnsignedApproveAuthEntry({
    smartAccountAddress: dualWalletIdentity.stellarAccount.address,
    tokenContract: testnet.usdcSac,
    spenderAddress: testnet.tokenMessengerMinter,
    amountStroops: cctpBurnStroops,
    expirationLedger: cctpExpirationLedger,
    nonce: BigInt(nowSec) * 1_000n + 1n,
    signatureExpirationLedger: cctpExpirationLedger,
  });
  const approveDigest = computePreimageV1AuthDigest({
    networkPassphrase: testnet.networkPassphrase,
    authEntry: unsignedApproveAuth,
    expirationLedger: cctpExpirationLedger,
    contextRuleIds: [0],
  });
  const approveSig = await signWebAuthnChallengeDer({
    privateKey: passkeyKeyPair.privateKey,
    challengeBase64Url: approveDigest.authDigestBase64Url,
    rpId,
    origin,
    signCount: 1,
  });
  const signedApproveAuth = attachWebAuthnSignatureToAuthEntry({
    authEntry: unsignedApproveAuth,
    webAuthnVerifier: testnet.webAuthnVerifier,
    publicKeyUncompressed65,
    credentialIdBytes: credentialIdToBytes(credentialId),
    expirationLedger: cctpExpirationLedger,
    contextRuleIds: [0],
    authenticatorData: approveSig.authData,
    clientDataJSON: approveSig.clientDataBytes,
    signature: approveSig.derSignature,
  });
  const approveSubmission = await rpcRelayerProxy.submitHostFunction({
    network: 'stellar-testnet',
    funcXdr: approveFn.toXdr('base64'),
    authXdrs: [signedApproveAuth.signedAuthEntryXdrBase64],
    estimatedResourceFeeStroops: 350_000n,
    allowCctpContracts: true,
  });

  const depositForBurnFn = buildCctpDepositForBurnHostFunction({
    network: 'stellar-testnet',
    callerAddress: dualWalletIdentity.stellarAccount.address,
    amountStroops: cctpBurnStroops,
    destinationDomain: 26,
    mintRecipientEvmAddress: dualWalletIdentity.arcAccount.address,
    maxFeeStroops: 100_000n,
    minFinalityThreshold: 1000,
  });
  const unsignedBurnAuth = buildUnsignedDepositForBurnAuthEntry({
    network: 'stellar-testnet',
    smartAccountAddress: dualWalletIdentity.stellarAccount.address,
    amountStroops: cctpBurnStroops,
    destinationDomain: 26,
    mintRecipientEvmAddress: dualWalletIdentity.arcAccount.address,
    maxFeeStroops: 100_000n,
    minFinalityThreshold: 1000,
    nonce: BigInt(nowSec) * 1_000n + 2n,
    signatureExpirationLedger: cctpExpirationLedger,
  });
  const burnDigest = computePreimageV1AuthDigest({
    networkPassphrase: testnet.networkPassphrase,
    authEntry: unsignedBurnAuth,
    expirationLedger: cctpExpirationLedger,
    contextRuleIds: [0],
  });
  const burnSig = await signWebAuthnChallengeDer({
    privateKey: passkeyKeyPair.privateKey,
    challengeBase64Url: burnDigest.authDigestBase64Url,
    rpId,
    origin,
    signCount: 2,
  });
  const signedBurnAuth = attachWebAuthnSignatureToAuthEntry({
    authEntry: unsignedBurnAuth,
    webAuthnVerifier: testnet.webAuthnVerifier,
    publicKeyUncompressed65,
    credentialIdBytes: credentialIdToBytes(credentialId),
    expirationLedger: cctpExpirationLedger,
    contextRuleIds: [0],
    authenticatorData: burnSig.authData,
    clientDataJSON: burnSig.clientDataBytes,
    signature: burnSig.derSignature,
  });
  const stellarToArcBurnSubmission = await rpcRelayerProxy.submitHostFunction({
    network: 'stellar-testnet',
    funcXdr: depositForBurnFn.toXdr('base64'),
    authXdrs: [signedBurnAuth.signedAuthEntryXdrBase64],
    estimatedResourceFeeStroops: 550_000n,
    allowCctpContracts: true,
  });

  const postBurnBalances = await stellarAdapter.getBalances({
    account: dualWalletIdentity.stellarAccount,
  });
  const postBurnUsdcStroops = BigInt(postBurnBalances[0]?.rawAmount ?? '0');
  if (initialUsdcStroops - postBurnUsdcStroops !== cctpBurnStroops) {
    throw new Error(
      `Expected 20000000 stroops burned via Stellar->Arc CCTP, delta was ${(initialUsdcStroops - postBurnUsdcStroops).toString()}.`
    );
  }

  const liveIrisAttestation = await pollIrisCctpV2Attestation({
    irisApiBaseUrl: EVM_PINNED_CONTRACTS.cctpV2.irisSandboxUrl,
    sourceDomain: 27,
    transactionHash: stellarToArcBurnSubmission.txHash,
    maxAttempts: 40,
    intervalMs: 2_500,
  });

  const fxApp = createFxApp({
    mock: true,
    chainId: 5042002,
    bridgeAdapter: {
      async submitBurn(input) {
        if (input.direction === 'stellar_to_arc_fx') {
          return {
            txHash: stellarToArcBurnSubmission.txHash,
            simulated: false,
          };
        }
        return {
          txHash: `0x${crypto.randomUUID().replace(/-/g, '').padEnd(64, '0')}`,
          simulated: true,
        };
      },
      async fetchAttestation(input) {
        if (input.direction === 'stellar_to_arc_fx') {
          return {
            attestationHash: liveIrisAttestation.attestation,
            cctpNonce: liveIrisAttestation.eventNonce,
            simulated: false,
          };
        }
        return {
          attestationHash: `0x${'ab'.repeat(32)}`,
          cctpNonce: `arc_att_${nowSec}`,
          simulated: true,
        };
      },
      async mintDestination() {
        return {
          txHash: `0x${crypto.randomUUID().replace(/-/g, '').padEnd(64, '0')}`,
          simulated: true,
        };
      },
      async unwindToSource() {
        return {
          txHash: `0x${crypto.randomUUID().replace(/-/g, '').padEnd(64, '0')}`,
          simulated: true,
        };
      },
    },
  });

  const pairsRes = await fxApp.request('/v1/fx/pairs?chainId=5042002');
  const pairsJson = (await pairsRes.json()) as {
    ok: boolean;
    assets: ReadonlyArray<{ symbol: string; currencyCode: string }>;
    pairs: ReadonlyArray<{ fromAsset: string; toAsset: string }>;
  };
  if (!pairsJson.ok || pairsJson.assets.length < 15) {
    throw new Error(
      `Expected >= 15 dynamically discovered Arc Testnet assets, got ${pairsJson.assets.length}.`
    );
  }

  const forwardCreateRes = await fxApp.request('/v1/fx/conversions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      direction: 'stellar_to_arc_fx',
      fromAsset: 'USDC',
      toAsset: 'EURC',
      fromAmount: '2.00',
      idempotencyKey: `pasillo_fwd_${nowSec}`,
      stellarWalletAddress: dualWalletIdentity.stellarAccount.address,
      arcWalletAddress: dualWalletIdentity.arcAccount.address,
      chainId: 5042002,
      provider: 'auto',
      walletMode: 'customer_owned',
      maxSlippageBps: 50,
    }),
  });
  const forwardCreated = (await forwardCreateRes.json()) as {
    ok: boolean;
    conversion: {
      conversionId: string;
      quote: {
        providerId: string;
        executionMode: string;
        toAmount: string;
        minReceiveAmount: string;
        simulated: boolean;
      };
    };
  };
  const forwardDoneRes = await fxApp.request(
    `/v1/fx/conversions/${forwardCreated.conversion.conversionId}/advance`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'run_to_completion',
        authorizationRef: `webauthn:${stellarToArcBurnSubmission.txHash}`,
      }),
    }
  );
  const forwardDone = (await forwardDoneRes.json()) as {
    ok: boolean;
    conversion: {
      status: string;
      syntheticAssetIssued: false;
      actualReceivedAmount?: string;
      fxTradeId?: string;
      quote: { providerId: string; executionMode: string; simulated: boolean };
    };
  };
  if (!forwardDone.ok || forwardDone.conversion.status !== 'completed') {
    throw new Error(
      `Forward Stellar->Arc FX conversion did not complete: ${JSON.stringify(forwardDone)}`
    );
  }

  const eurReceivedDecimal =
    forwardDone.conversion.actualReceivedAmount ?? forwardCreated.conversion.quote.toAmount;
  const eurMinor6 = BigInt(Math.round(Number.parseFloat(eurReceivedDecimal) * 1_000_000));
  const unifiedPortfolio = summarizeUnifiedMulticurrencyPortfolio(dualWalletIdentity.customerId, [
    {
      currencyCode: 'USD',
      tokenSymbol: 'USDC',
      network: 'stellar-testnet',
      decimals: 7,
      rawAmount: postBurnUsdcStroops.toString(),
      displayAmount: (Number(postBurnUsdcStroops) / 1e7).toFixed(2),
      usdEquivalentCents: Math.round(Number(postBurnUsdcStroops) / 100_000),
      synthetic: false,
    },
    {
      currencyCode: 'EUR',
      tokenSymbol: 'EURC',
      network: 'arc-testnet',
      decimals: 6,
      rawAmount: eurMinor6.toString(),
      displayAmount: eurReceivedDecimal,
      usdEquivalentCents: 199,
      synthetic: false,
    },
  ]);

  const reverseCreateRes = await fxApp.request('/v1/fx/conversions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      direction: 'arc_fx_to_stellar',
      fromAsset: 'EURC',
      toAsset: 'USDC',
      fromAmount: eurReceivedDecimal,
      idempotencyKey: `pasillo_rev_${nowSec}`,
      stellarWalletAddress: dualWalletIdentity.stellarAccount.address,
      arcWalletAddress: dualWalletIdentity.arcAccount.address,
      chainId: 5042002,
      provider: 'auto',
      walletMode: 'customer_owned',
      maxSlippageBps: 50,
    }),
  });
  const reverseCreated = (await reverseCreateRes.json()) as {
    ok: boolean;
    conversion: { conversionId: string };
  };
  const reverseDoneRes = await fxApp.request(
    `/v1/fx/conversions/${reverseCreated.conversion.conversionId}/advance`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'run_to_completion',
        authorizationRef: `webauthn:reverse_${nowSec}`,
      }),
    }
  );
  const reverseDone = (await reverseDoneRes.json()) as {
    ok: boolean;
    conversion: { status: string; actualReceivedAmount?: string; cctpForwarderAddress: string };
  };

  const reverseCctpPlan = buildCctpV2StellarBridgePlan({
    direction: 'evm_to_stellar',
    evmNetwork: 'arc-testnet',
    stellarNetwork: 'stellar-testnet',
    amountUsdcMinor6: '2000000',
    stellarRecipientStrkey: dualWalletIdentity.stellarAccount.address,
  });
  const reverseArcBurnArgs = buildArcDepositForBurnWithHookArgs(reverseCctpPlan, {
    maxFee: 100_000n,
  });

  const webhookSecret = 'live-slice-wa-secret';
  const inboundPayload = JSON.stringify({
    entry: [
      {
        changes: [
          {
            value: {
              contacts: [{ wa_id: '593991234567', profile: { name: 'Ana' } }],
              messages: [
                {
                  id: `wamid.live_${nowSec}`,
                  from: '593991234567',
                  timestamp: String(nowSec),
                  type: 'text',
                  text: { body: 'Quiero enviar $200 a mi mamá en Quito 🇪🇨' },
                },
              ],
            },
          },
        ],
      },
    ],
  });
  const waSig = await signWhatsAppPayload(inboundPayload, webhookSecret);
  const waVerify = await whatsappAdapter.verifyRequest(
    new Request('https://api.pasillo.app/v1/channels/whatsapp/webhook', {
      method: 'POST',
      headers: { 'x-hub-signature-256': waSig },
      body: inboundPayload,
    }),
    inboundPayload,
    { whatsappAppSecret: webhookSecret, nowSeconds: nowSec, replayToleranceSeconds: 300 }
  );
  if (!waVerify.ok) {
    throw new Error(`WhatsApp webhook verification failed: ${waVerify.reason}`);
  }

  const memoId = String(nowSec % 1_000_000);
  const muxedTreasuryAddress = encodeMuxedAccountAddress(treasuryKeypair.publicKey(), memoId);
  const withdrawStroops = 15_000_000n;

  const intent: CanonicalTransferIntent = {
    intentId: `wint_live_${nowSec}`,
    customerId: 'cust_ana_quito',
    lane: 'customer_self_custody',
    actionKind: 'fiat_remittance_payout',
    family: 'stellar',
    network: 'stellar-testnet',
    walletAddress: dualWalletIdentity.stellarAccount.address,
    asset: 'USDC',
    assetDecimals: 7,
    recipientAddress: muxedTreasuryAddress,
    recipientMemo: memoId,
    beneficiaryId: 'ben_mama_quito',
    amountMinor: withdrawStroops.toString(),
    feeMinor: '8000000',
    displayCurrency: 'USD',
    displayAmountCents: 20_000,
    displayFeeCents: 80,
    nonce: `live_nonce_${nowSec}`,
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
    createdAt: new Date().toISOString(),
  };

  const prepared = await stellarAdapter.prepareTransaction({
    account: dualWalletIdentity.stellarAccount,
    intent,
  });
  const simulation = await stellarAdapter.simulateTransaction({ prepared });
  if (!simulation.ok) {
    throw new Error(`Live Soroban simulation failed: ${simulation.error}`);
  }
  if (BigInt(simulation.estimatedFeeStroopsOrWei) > MAX_RESOURCE_FEE_STROOPS) {
    throw new Error(
      `Simulation fee ${simulation.estimatedFeeStroopsOrWei} exceeded MAX_RESOURCE_FEE_STROOPS.`
    );
  }

  const stageRes = await approvalApp.request('/v1/approvals/intents', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      customerId: 'cust_ana_quito',
      recipientDisplayName: 'Tu mamá',
      bankDisplayName: 'MoneyGram Access',
      destinationCity: 'Quito, Ecuador',
      prepared,
      simulation,
    }),
  });
  const staged = (await stageRes.json()) as {
    intentId: string;
    token: string;
    approvalUrl: string;
    intentHash: string;
  };
  const prepareRes = await approvalApp.request(
    `/v1/approvals/${staged.intentId}/prepare?token=${encodeURIComponent(staged.token)}`
  );
  const prepareJson = (await prepareRes.json()) as {
    webAuthnChallenge: string;
    sorobanAuthDigestChallenge?: string;
    rpId: string;
    origin: string;
  };

  const quoteCard = buildRemittanceQuoteCard({
    locale: 'es',
    recipientName: 'Tu mamá',
    destinationCountry: 'Quito, Ecuador',
    bankName: 'MoneyGram Access',
    sendAmountMinor: 20_000n,
    sendCurrency: 'USD',
    feeAmountMinor: 80n,
    feeCurrency: 'USD',
    receiveAmountMinor: 19_920n,
    receiveCurrency: 'USD',
    approvalUrl: staged.approvalUrl,
  });
  assertFiatCustomerCopy(`${quoteCard.title} ${quoteCard.body}`);

  const withdrawSig = await signWebAuthnChallengeDer({
    privateKey: passkeyKeyPair.privateKey,
    challengeBase64Url: prepareJson.webAuthnChallenge,
    rpId: prepareJson.rpId,
    origin: prepareJson.origin,
    signCount: 3,
  });

  const authRes = await approvalApp.request(`/v1/approvals/${staged.intentId}/authorize`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      token: staged.token,
      customerId: 'cust_ana_quito',
      decision: 'approved',
      passkeyProof: {
        credentialId,
        clientDataJSONBase64Url: bytesToBase64Url(withdrawSig.clientDataBytes),
        authenticatorDataBase64Url: bytesToBase64Url(withdrawSig.authData),
        signatureBase64Url: bytesToBase64Url(withdrawSig.derSignature),
      },
    }),
  });
  if (authRes.status !== 200) {
    throw new Error(
      `Passkey withdrawal authorization failed (${authRes.status}): ${await authRes.text()}`
    );
  }
  const authJson = (await authRes.json()) as {
    submission: { txHash: string; ledgerOrBlock?: number; explorerUrl: string };
  };

  const finalBalances = await stellarAdapter.getBalances({
    account: dualWalletIdentity.stellarAccount,
  });
  const finalUsdcStroops = BigInt(finalBalances[0]?.rawAmount ?? '0');
  if (postBurnUsdcStroops - finalUsdcStroops !== withdrawStroops) {
    throw new Error(
      `Expected withdrawal delta of 15000000 stroops, got ${(postBurnUsdcStroops - finalUsdcStroops).toString()}.`
    );
  }

  const diditSecret = 'live-slice-didit-secret-32-chars!!';
  const rampApp = createRampApp({
    diditWebhookSecret: diditSecret,
  });
  const qRes = await rampApp.request('/v1/ramp/quote', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      sendAmountCents: 20_000,
      sendCurrency: 'USD',
      customerId: 'cust_ana_quito',
    }),
  });
  if (qRes.status !== 200) {
    throw new Error(`Ramp quote failed (${qRes.status}): ${await qRes.text()}`);
  }
  const { quote } = (await qRes.json()) as { quote: { quoteId: string } };

  const bRes = await rampApp.request('/v1/beneficiaries', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      customerId: 'cust_ana_quito',
      fullName: 'María Vera',
      countryCode: 'EC',
      city: 'Quito',
      deliveryRail: 'cash_pickup',
      pickupPartner: 'MoneyGram Access',
      documentId: '1719843219',
    }),
  });
  if (bRes.status !== 201) {
    throw new Error(`Beneficiary save failed (${bRes.status}): ${await bRes.text()}`);
  }
  const { beneficiary } = (await bRes.json()) as { beneficiary: { id: string } };

  const listBenRes = await rampApp.request('/v1/beneficiaries?customerId=cust_ana_quito');
  if (listBenRes.status !== 200) {
    throw new Error(`Beneficiary list failed (${listBenRes.status}): ${await listBenRes.text()}`);
  }
  const listBenJson = (await listBenRes.json()) as { count: number };
  if (listBenJson.count < 1) {
    throw new Error('Expected at least 1 saved beneficiary for cust_ana_quito.');
  }

  const anchorsRes = await rampApp.request('/v1/ramp/anchors');
  if (anchorsRes.status !== 200) {
    throw new Error(`Anchors listing failed (${anchorsRes.status}): ${await anchorsRes.text()}`);
  }
  const anchorsJson = (await anchorsRes.json()) as {
    count: number;
    anchors: Array<{ domain: string }>;
  };
  if (anchorsJson.count < 1) {
    throw new Error('Expected at least 1 verified Stellar SEP-24 anchor.');
  }

  const kycFailClosedRes = await rampApp.request('/v1/kyc/didit/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ customerId: 'cust_ana_quito' }),
  });
  if (kycFailClosedRes.status !== 503) {
    throw new Error(
      `Expected /v1/kyc/didit/session to fail closed with 503 without credentials, got ${kycFailClosedRes.status}.`
    );
  }
  const kycFailClosedJson = (await kycFailClosedRes.json()) as {
    code?: string;
  };
  if (kycFailClosedJson.code !== 'PROVIDER_NOT_CONFIGURED') {
    throw new Error(
      `Expected PROVIDER_NOT_CONFIGURED from /v1/kyc/didit/session, got ${JSON.stringify(kycFailClosedJson)}.`
    );
  }

  const diditBody = {
    session_id: `didit_slice_${nowSec}`,
    status: 'Approved',
    vendor_data: 'pasillo:cust_ana_quito',
  };
  const diditSig = await signDiditWebhookV2({ body: diditBody, secret: diditSecret });
  const webhookRes = await rampApp.request('/v1/kyc/didit/webhook', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-signature-v2': diditSig,
      'x-timestamp': String(Math.floor(Date.now() / 1000)),
    },
    body: JSON.stringify(diditBody),
  });
  if (webhookRes.status !== 200) {
    throw new Error(
      `Didit KYC webhook verification failed (${webhookRes.status}): ${await webhookRes.text()}`
    );
  }
  const complianceRes = await rampApp.request('/v1/compliance/cust_ana_quito');
  if (complianceRes.status !== 200) {
    throw new Error(
      `Compliance lookup failed (${complianceRes.status}): ${await complianceRes.text()}`
    );
  }
  const complianceJson = (await complianceRes.json()) as {
    compliance: { kycStatus: string };
  };
  if (complianceJson.compliance.kycStatus !== 'approved') {
    throw new Error(
      `Expected approved compliance status after Didit webhook, got ${complianceJson.compliance.kycStatus}.`
    );
  }

  const receiptCard = buildSettlementReceiptCard({
    locale: 'es',
    recipientName: 'María Vera',
    bankName: 'MoneyGram Access',
    receiveAmountMinor: 19_920n,
    receiveCurrency: 'USD',
    referenceCode: `PAS-EC-${quote.quoteId.slice(-6).toUpperCase()}`,
    receiptUrl: authJson.submission.explorerUrl,
    stage: 'deposited',
  });
  assertFiatCustomerCopy(`${receiptCard.title} ${receiptCard.body}`);

  console.log(
    JSON.stringify(
      {
        ok: true,
        product: 'Pasillo — Wise over WhatsApp, powered by Stellar and Arc',
        pinnedContractsVerified: pinnedValidation,
        arcTestnetChainId: arcChainIdJson.result,
        irisFeesStellarToArc,
        irisFeesArcToStellar,
        dualWallet: {
          customerId: dualWalletIdentity.customerId,
          stellarSmartAccount: dualWalletIdentity.stellarAccount.address,
          stellarWasmHash: onChainWasmHash,
          stellarDeployTxHash: deploySubmission.txHash,
          stellarDeployLedger: deploySubmission.ledger,
          initialContextRulesCount,
          arcEvmAccount: dualWalletIdentity.arcAccount.address,
          arcEngine: dualWalletIdentity.arcAccount.contractVersion,
        },
        liveStellarToArcCctp: {
          simulated: false,
          fundingTxHash: fundSubmission.txHash,
          fundingLedger: fundSubmission.ledger,
          approveTxHash: approveSubmission.txHash,
          approveLedger: approveSubmission.ledger,
          depositForBurnTxHash: stellarToArcBurnSubmission.txHash,
          depositForBurnLedger: stellarToArcBurnSubmission.ledger,
          depositForBurnExplorerUrl: `${testnet.explorerTxBaseUrl}${stellarToArcBurnSubmission.txHash}`,
          burnedAmountStroops: cctpBurnStroops.toString(),
          irisAttestationStatus: liveIrisAttestation.status,
          irisEventNonce: liveIrisAttestation.eventNonce,
          irisSourceDomain: liveIrisAttestation.sourceDomain,
          irisDestinationDomain: liveIrisAttestation.destinationDomain,
          irisMessageBytes: (liveIrisAttestation.message.length - 2) / 2,
          irisAttestationBytes: (liveIrisAttestation.attestation.length - 2) / 2,
        },
        dynamicArcFxRegistry: {
          chainId: 5042002,
          assetCount: pairsJson.assets.length,
          pairCount: pairsJson.pairs.length,
          assets: pairsJson.assets.map((a) => a.symbol),
        },
        fxAndReverseBridge: {
          forwardConversionStatus: forwardDone.conversion.status,
          forwardProviderId: forwardDone.conversion.quote.providerId,
          forwardExecutionMode: forwardDone.conversion.quote.executionMode,
          fxSimulated: forwardDone.conversion.quote.simulated,
          syntheticAssetIssued: forwardDone.conversion.syntheticAssetIssued,
          eurHeldOnArc: eurReceivedDecimal,
          unifiedMulticurrencyPortfolio: unifiedPortfolio,
          reverseConversionStatus: reverseDone.conversion.status,
          reverseCctpForwarder: reverseCctpPlan.mintRecipient,
          reverseCctpForwarderBytes32: reverseArcBurnArgs.mintRecipientBytes32,
          reverseHookDataBytes: (reverseCctpPlan.hookData!.length - 2) / 2,
        },
        liveEcuadorWithdrawal: {
          onChainSimulated: false,
          treasuryTrustlineTxHash: treasuryTrustlineTx.txHash,
          muxedTreasuryAddress,
          passkeyTransferTxHash: authJson.submission.txHash,
          passkeyTransferLedger: authJson.submission.ledgerOrBlock,
          explorerUrl: authJson.submission.explorerUrl,
          remainingStellarUsdcStroops: finalUsdcStroops.toString(),
          rampQuoteId: quote.quoteId,
          beneficiaryId: beneficiary.id,
          verifiedAnchorCount: anchorsJson.count,
          diditSessionFailClosedCode: kycFailClosedJson.code,
          diditKycStatus: complianceJson.compliance.kycStatus,
          whatsappQuoteCardTitle: quoteCard.title,
          whatsappReceiptTitle: receiptCard.title,
        },
      },
      null,
      2
    )
  );
}

await runLivePasilloVerticalSlice();
