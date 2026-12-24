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
import { bytesToBase64Url, type CanonicalTransferIntent } from '@stellar-whatsapp/wallet-core';
import {
  buildArcDepositForBurnWithHookArgs,
  buildCctpV2StellarBridgePlan,
  EVM_PINNED_CONTRACTS,
  pollIrisCctpV2Attestation,
} from '@stellar-whatsapp/wallet-evm';
import {
  buildCctpForwarderMintAndForwardHostFunction,
  buildUsdcSacTransferHostFunction,
  createOpenZeppelinChannelsRelayerProxy,
  createSorobanRpcRelayerProxy,
  createStellarWalletAdapter,
  encodeMuxedAccountAddress,
  MAX_RESOURCE_FEE_STROOPS,
  STELLAR_PINNED_CONTRACTS,
  type StellarRelayerProxy,
} from '@stellar-whatsapp/wallet-stellar';
import {
  buildRemittanceQuoteCard,
  buildSettlementReceiptCard,
  signWhatsAppPayload,
  whatsappAdapter,
} from '@stellar-whatsapp/whatsapp';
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

async function querySmartAccountContextRules(
  sorobanRpc: rpc.Server,
  contractId: string
): Promise<unknown> {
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
  return scValToNative(sim.result.retval);
}

async function runLiveVerticalSlice(): Promise<void> {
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

  const [arcChainIdRes, irisFeeRes] = await Promise.all([
    fetch(EVM_PINNED_CONTRACTS.networks['arc-testnet'].rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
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
  const irisFees = (await irisFeeRes.json()) as Array<{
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

  const approvalApp = createWalletApprovalApp({
    stellarAdapter,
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
  const credentialIdBytes = crypto.getRandomValues(new Uint8Array(32));
  const credentialId = bytesToBase64Url(credentialIdBytes);

  const regRes = await approvalApp.request('/v1/accounts/register', {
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
  });
  if (regRes.status !== 201) {
    throw new Error(`Account registration failed (${regRes.status}): ${await regRes.text()}`);
  }
  const regJson = (await regRes.json()) as {
    account: {
      accountId: string;
      address: string;
      codeHashOrWasmHash: string;
    };
  };

  const deploymentArtifact = stellarAdapter.getDeploymentArtifact(regJson.account.address);
  if (!deploymentArtifact) {
    throw new Error('Missing CreateContractV2 deployment artifact for registered smart account.');
  }

  const deploySubmission = await rpcRelayerProxy.submitHostFunction({
    network: 'stellar-testnet',
    funcXdr: deploymentArtifact.hostFunctionXdrBase64,
    authXdrs: [],
    estimatedResourceFeeStroops: 350_000n,
  });

  const onChainWasmHash = await queryDeployedContractInstanceWasm(
    sorobanRpc,
    regJson.account.address
  );
  if (onChainWasmHash !== STELLAR_PINNED_CONTRACTS.accountWasmHashV080) {
    throw new Error(
      `Deployed WASM hash mismatch: expected ${STELLAR_PINNED_CONTRACTS.accountWasmHashV080}, got ${onChainWasmHash}`
    );
  }
  const initialContextRulesCount = await querySmartAccountContextRules(
    sorobanRpc,
    regJson.account.address
  );

  const cctpPlan = buildCctpV2StellarBridgePlan({
    direction: 'evm_to_stellar',
    evmNetwork: 'arc-testnet',
    stellarNetwork: 'stellar-testnet',
    amountUsdcMinor6: '5000000',
    stellarRecipientStrkey: regJson.account.address,
  });
  const arcDepositArgs = buildArcDepositForBurnWithHookArgs(cctpPlan, { maxFee: 500_000n });

  const arcBurnTxHash = process.env.ARC_CCTP_BURN_TX_HASH?.trim();
  let fundingMethod: 'cctp_v2_arc_to_stellar' | 'sdex_usdc_sac_transfer' = 'sdex_usdc_sac_transfer';
  let smartAccountFundingTxHash: string;
  let smartAccountFundingLedger: number | undefined;
  let irisAttestationNonce: string | undefined;

  if (arcBurnTxHash) {
    const attestation = await pollIrisCctpV2Attestation({
      irisApiBaseUrl: cctpPlan.irisApiBaseUrl,
      sourceDomain: cctpPlan.sourceDomain,
      transactionHash: arcBurnTxHash,
      maxAttempts: 40,
      intervalMs: 3_000,
    });
    irisAttestationNonce = attestation.eventNonce;
    const mintAndForwardFn = buildCctpForwarderMintAndForwardHostFunction({
      network: 'stellar-testnet',
      message: hexToBytes(attestation.message),
      attestation: hexToBytes(attestation.attestation),
    });
    const mintSubmission = await rpcRelayerProxy.submitHostFunction({
      network: 'stellar-testnet',
      funcXdr: mintAndForwardFn.toXdr('base64'),
      authXdrs: [],
      estimatedResourceFeeStroops: 500_000n,
      allowCctpContracts: true,
    });
    fundingMethod = 'cctp_v2_arc_to_stellar';
    smartAccountFundingTxHash = mintSubmission.txHash;
    smartAccountFundingLedger = mintSubmission.ledger;
  } else {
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
      toAddress: regJson.account.address,
      amountStroops: '50000000',
    });
    const fundSubmission = await rpcRelayerProxy.submitHostFunction({
      network: 'stellar-testnet',
      funcXdr: fundSmartAccountFn.toXdr('base64'),
      authXdrs: [],
      estimatedResourceFeeStroops: 250_000n,
    });
    smartAccountFundingTxHash = fundSubmission.txHash;
    smartAccountFundingLedger = fundSubmission.ledger;
  }

  const deployedAccountRecord = {
    accountId: regJson.account.accountId,
    customerId: 'cust_ana_quito',
    lane: 'customer_self_custody' as const,
    family: 'stellar' as const,
    network: 'stellar-testnet' as const,
    address: regJson.account.address,
    contractVersion: `oz-stellar-accounts@${STELLAR_PINNED_CONTRACTS.ozAccountsVersion}`,
    codeHashOrWasmHash: regJson.account.codeHashOrWasmHash,
    primaryPasskeyId: credentialId,
    recoveryGuardianIds: ['guardian_family_ec'],
    deployed: true,
    createdAt: new Date().toISOString(),
  };

  const preTransferBalances = await stellarAdapter.getBalances({ account: deployedAccountRecord });
  const preTransferUsdc = BigInt(preTransferBalances[0]?.rawAmount ?? '0');
  if (preTransferUsdc < 20_000_000n) {
    throw new Error(
      `Smart account ${regJson.account.address} has insufficient trustline-free SAC USDC (${preTransferUsdc.toString()} stroops).`
    );
  }

  const webhookSecret = 'live-slice-wa-secret';
  const nowSec = Math.floor(Date.now() / 1000);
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

  const intent: CanonicalTransferIntent = {
    intentId: `wint_live_${nowSec}`,
    customerId: 'cust_ana_quito',
    lane: 'customer_self_custody',
    actionKind: 'fiat_remittance_payout',
    family: 'stellar',
    network: 'stellar-testnet',
    walletAddress: regJson.account.address,
    asset: 'USDC',
    assetDecimals: 7,
    recipientAddress: muxedTreasuryAddress,
    recipientMemo: memoId,
    beneficiaryId: 'ben_mama_quito',
    amountMinor: '20000000',
    feeMinor: '8000000',
    displayCurrency: 'USD',
    displayAmountCents: 20_000,
    displayFeeCents: 80,
    nonce: `live_nonce_${nowSec}`,
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
    createdAt: new Date().toISOString(),
  };

  const prepared = await stellarAdapter.prepareTransaction({
    account: deployedAccountRecord,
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
      bankDisplayName: 'Produbanco',
      destinationCity: 'Quito, Ecuador',
      prepared,
      simulation,
    }),
  });
  if (stageRes.status !== 201) {
    throw new Error(`Approval staging failed (${stageRes.status}): ${await stageRes.text()}`);
  }
  const staged = (await stageRes.json()) as {
    intentId: string;
    token: string;
    approvalUrl: string;
    intentHash: string;
  };

  const prepareRes = await approvalApp.request(
    `/v1/approvals/${staged.intentId}/prepare?token=${encodeURIComponent(staged.token)}`
  );
  if (prepareRes.status !== 200) {
    throw new Error(`Approval prepare failed (${prepareRes.status}): ${await prepareRes.text()}`);
  }
  const prepareJson = (await prepareRes.json()) as {
    webAuthnChallenge: string;
    sorobanAuthDigestChallenge?: string;
    rpId: string;
    origin: string;
  };
  if (!prepareJson.sorobanAuthDigestChallenge) {
    throw new Error('Expected sorobanAuthDigestChallenge from /v1/approvals/:intentId/prepare.');
  }

  const approvalHtmlRes = await approvalApp.request(
    `/approve/${staged.intentId}?token=${encodeURIComponent(staged.token)}`
  );
  if (approvalHtmlRes.status !== 200) {
    throw new Error(`GET /approve/${staged.intentId} returned ${approvalHtmlRes.status}`);
  }
  const approvalHtml = await approvalHtmlRes.text();
  if (!approvalHtml.includes('Liquidación confirmada')) {
    throw new Error('Approval page missing pure-fiat Spanish confirmation copy.');
  }

  const quoteCard = buildRemittanceQuoteCard({
    locale: 'es',
    recipientName: 'Tu mamá',
    destinationCountry: 'Quito, Ecuador',
    bankName: 'Produbanco',
    sendAmountMinor: 20_000n,
    sendCurrency: 'USD',
    feeAmountMinor: 80n,
    feeCurrency: 'USD',
    receiveAmountMinor: 19_920n,
    receiveCurrency: 'USD',
    approvalUrl: staged.approvalUrl,
  });
  assertFiatCustomerCopy(`${quoteCard.title} ${quoteCard.body}`);

  const clientDataBytes = new TextEncoder().encode(
    JSON.stringify({
      type: 'webauthn.get',
      challenge: prepareJson.sorobanAuthDigestChallenge,
      origin: prepareJson.origin,
      crossOrigin: false,
    })
  );
  const rpHash = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(prepareJson.rpId))
  );
  const authData = new Uint8Array(37);
  authData.set(rpHash, 0);
  authData[32] = 0x05;
  authData[36] = 1;
  const clientDataHash = new Uint8Array(await crypto.subtle.digest('SHA-256', clientDataBytes));
  const signedData = new Uint8Array(authData.length + clientDataHash.length);
  signedData.set(authData, 0);
  signedData.set(clientDataHash, authData.length);
  const rawSignature = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      passkeyKeyPair.privateKey,
      signedData
    )
  );
  const derSignature = rawP256SignatureToAsn1Der(rawSignature);

  const authRes = await approvalApp.request(`/v1/approvals/${staged.intentId}/authorize`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      token: staged.token,
      customerId: 'cust_ana_quito',
      decision: 'approved',
      passkeyProof: {
        credentialId,
        clientDataJSONBase64Url: bytesToBase64Url(clientDataBytes),
        authenticatorDataBase64Url: bytesToBase64Url(authData),
        signatureBase64Url: bytesToBase64Url(derSignature),
      },
    }),
  });
  if (authRes.status !== 200) {
    throw new Error(`Passkey authorization failed (${authRes.status}): ${await authRes.text()}`);
  }
  const authJson = (await authRes.json()) as {
    submission: { txHash: string; ledgerOrBlock?: number; explorerUrl: string };
  };

  const postTransferBalances = await stellarAdapter.getBalances({ account: deployedAccountRecord });
  const postTransferUsdc = BigInt(postTransferBalances[0]?.rawAmount ?? '0');
  if (preTransferUsdc - postTransferUsdc !== 20_000_000n) {
    throw new Error(
      `Expected smart account SAC USDC delta of 20000000 stroops, observed ${(preTransferUsdc - postTransferUsdc).toString()}.`
    );
  }

  const verifiedOnChain = await sorobanRpc.getTransaction(authJson.submission.txHash);
  if (verifiedOnChain.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`Soroban transfer tx did not confirm as SUCCESS: ${verifiedOnChain.status}`);
  }

  const diditSecret = 'live-slice-didit-secret-32-chars!!';
  const rampApp = createRampApp({
    mockCircleMint: true,
    mockBank: true,
    mockDidit: true,
    mockStableFx: true,
    diditWebhookSecret: diditSecret,
  });
  const qRes = await rampApp.request('/v1/ramp/quote', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sendAmountCents: 20_000, sendCurrency: 'USD' }),
  });
  const { quote } = (await qRes.json()) as { quote: { quoteId: string } };
  const bRes = await rampApp.request('/v1/customers/bank-accounts', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      customerId: 'cust_ana_quito',
      bankId: 'produbanco',
      accountType: 'savings',
      accountNumber: '2201984712',
      holderName: 'María Vera',
      cedulaOrRuc: '1719843210',
      city: 'Quito',
    }),
  });
  const { bankAccount } = (await bRes.json()) as { bankAccount: { id: string } };
  const kycRes = await rampApp.request('/v1/kyc/didit/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ customerId: 'cust_ana_quito' }),
  });
  const { session } = (await kycRes.json()) as {
    session: { sessionId: string; vendorData: string };
  };
  const diditBody = {
    session_id: session.sessionId,
    status: 'Approved',
    vendor_data: session.vendorData,
  };
  const diditSig = await signDiditWebhookV2({ body: diditBody, secret: diditSecret });
  await rampApp.request('/v1/kyc/didit/webhook', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-signature-v2': diditSig,
      'x-timestamp': String(Math.floor(Date.now() / 1000)),
    },
    body: JSON.stringify(diditBody),
  });
  const settleRes = await rampApp.request('/v1/settle/offramp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      customerId: 'cust_ana_quito',
      quoteId: quote.quoteId,
      bankAccountId: bankAccount.id,
      chain: 'XLM',
      walletTxHash: authJson.submission.txHash,
      idempotencyKey: `live_ec_${nowSec}`,
    }),
  });
  const settleJson = (await settleRes.json()) as {
    settlement: { state: { status: string; bankReference?: string } };
  };

  const receiptCard = buildSettlementReceiptCard({
    locale: 'es',
    recipientName: 'María Vera',
    bankName: 'Produbanco',
    receiveAmountMinor: 19_920n,
    receiveCurrency: 'USD',
    referenceCode: settleJson.settlement.state.bankReference ?? 'PB-TESTNET',
    receiptUrl: authJson.submission.explorerUrl,
    stage: 'deposited',
  });
  assertFiatCustomerCopy(`${receiptCard.title} ${receiptCard.body}`);

  console.log(
    JSON.stringify(
      {
        ok: true,
        sorobanTestnetHealth: sorobanHealth,
        pinnedContractsVerified: pinnedValidation,
        arcTestnetChainId: arcChainIdJson.result,
        irisCctpV2ArcToStellarFees: irisFees,
        cctpPlan: {
          sourceDomain: cctpPlan.sourceDomain,
          destinationDomain: cctpPlan.destinationDomain,
          mintRecipient: cctpPlan.mintRecipient,
          destinationCaller: cctpPlan.destinationCaller,
          mintRecipientBytes32: arcDepositArgs.mintRecipientBytes32,
          hookDataByteLength: (cctpPlan.hookData!.length - 2) / 2,
          amountMinor6Decimals: cctpPlan.amountMinor6Decimals,
          stellarAmountMinor7Decimals: cctpPlan.stellarAmountMinor7Decimals,
        },
        relayerMode: useChannelsRelayer ? 'oz_channels' : 'soroban_rpc_fail_closed_proxy',
        smartAccount: {
          contractAddress: regJson.account.address,
          wasmHash: onChainWasmHash,
          deployTxHash: deploySubmission.txHash,
          deployLedger: deploySubmission.ledger,
          initialContextRulesCount: Number(initialContextRulesCount),
        },
        usdcFunding: {
          method: fundingMethod,
          txHash: smartAccountFundingTxHash,
          ledger: smartAccountFundingLedger,
          irisAttestationNonce: irisAttestationNonce ?? null,
          treasuryTrustlineTxHash: treasuryTrustlineTx.txHash,
          preTransferBalanceStroops: preTransferUsdc.toString(),
          postTransferBalanceStroops: postTransferUsdc.toString(),
        },
        passkeyAuthorizedTransfer: {
          intentHash: staged.intentHash,
          sorobanAuthDigestChallenge: prepareJson.sorobanAuthDigestChallenge,
          muxedTreasuryAddress,
          txHash: authJson.submission.txHash,
          ledger: authJson.submission.ledgerOrBlock,
          sorobanRpcStatus: verifiedOnChain.status,
          explorerUrl: authJson.submission.explorerUrl,
        },
        whatsappQuoteCardTitle: quoteCard.title,
        ecuadorBankSettlement: settleJson.settlement.state,
        whatsappReceiptTitle: receiptCard.title,
      },
      null,
      2
    )
  );
}

await runLiveVerticalSlice();
