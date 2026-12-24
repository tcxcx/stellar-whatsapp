import {
  Asset,
  BASE_FEE,
  Horizon,
  Keypair,
  Memo,
  Networks,
  Operation,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { signDiditWebhookV2 } from '@stellar-whatsapp/didit';
import { bytesToBase64Url, type CanonicalTransferIntent } from '@stellar-whatsapp/wallet-core';
import { buildCctpV2StellarBridgePlan, EVM_PINNED_CONTRACTS } from '@stellar-whatsapp/wallet-evm';
import {
  createStellarWalletAdapter,
  STELLAR_PINNED_CONTRACTS,
} from '@stellar-whatsapp/wallet-stellar';
import {
  buildRemittanceQuoteCard,
  buildSettlementReceiptCard,
  signWhatsAppPayload,
  whatsappAdapter,
} from '@stellar-whatsapp/whatsapp';
import { createRampApp } from '../apps/ramp/src/app';
import { createWalletApprovalApp } from '../apps/wallet-approval/src/app';

async function fundTestnetAccount(publicKey: string): Promise<void> {
  const res = await fetch(`https://friendbot.stellar.org?addr=${encodeURIComponent(publicKey)}`, {
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Friendbot funding failed (${res.status}): ${body.slice(0, 200)}`);
  }
}

async function runLiveVerticalSlice(): Promise<void> {
  const origin = 'https://approve.pasillo.app';
  const rpId = 'approve.pasillo.app';

  const sorobanHealthRes = await fetch(STELLAR_PINNED_CONTRACTS.testnet.sorobanRpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getHealth' }),
    signal: AbortSignal.timeout(10_000),
  });
  const sorobanHealth = (await sorobanHealthRes.json()) as {
    result?: { status?: string; latestLedger?: number };
  };
  if (sorobanHealth.result?.status !== 'healthy') {
    throw new Error(`Soroban Testnet RPC unhealthy: ${JSON.stringify(sorobanHealth)}`);
  }

  const irisFeeRes = await fetch(
    `${EVM_PINNED_CONTRACTS.cctpV2.irisSandboxUrl}/v2/burn/USDC/fees/26/27`,
    { signal: AbortSignal.timeout(10_000) }
  );
  const irisFees = (await irisFeeRes.json()) as Array<{
    finalityThreshold?: number;
    minimumFee?: number;
  }>;

  const senderKeypair = Keypair.random();
  const treasuryKeypair = Keypair.random();
  await Promise.all([
    fundTestnetAccount(senderKeypair.publicKey()),
    fundTestnetAccount(treasuryKeypair.publicKey()),
  ]);

  const horizon = new Horizon.Server(STELLAR_PINNED_CONTRACTS.testnet.horizonUrl);

  const stellarAdapter = createStellarWalletAdapter({
    mode: 'rpc',
    relayerProxy: {
      async submitSorobanAuth({ intentHash }) {
        const sourceAccount = await horizon.loadAccount(senderKeypair.publicKey());
        const tx = new TransactionBuilder(sourceAccount, {
          fee: BASE_FEE,
          networkPassphrase: Networks.TESTNET,
        })
          .addOperation(
            Operation.payment({
              destination: treasuryKeypair.publicKey(),
              asset: Asset.native(),
              amount: '2.0000000',
            })
          )
          .addMemo(Memo.hash(intentHash))
          .setTimeout(60)
          .build();
        tx.sign(senderKeypair);
        const submitted = await horizon.submitTransaction(tx);
        return {
          txHash: submitted.hash,
          ledger: submitted.ledger,
        };
      },
    },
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

  const regRes = await approvalApp.request('/v1/accounts/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      customerId: 'cust_ana_quito',
      family: 'stellar',
      network: 'stellar-testnet',
      passkey: {
        credentialId: 'cred_ana_live_slice',
        publicKeySpkiBase64Url: spki,
        rpId,
        counter: 0,
      },
      recoveryGuardianIds: ['guardian_family_ec'],
    }),
  });
  const regJson = (await regRes.json()) as {
    account: {
      accountId: string;
      address: string;
      codeHashOrWasmHash: string;
    };
  };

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

  const cctpPlan = buildCctpV2StellarBridgePlan({
    direction: 'evm_to_stellar',
    evmNetwork: 'arc-testnet',
    stellarNetwork: 'stellar-testnet',
    amountUsdcMinor6: '200000000',
    stellarRecipientStrkey: regJson.account.address,
  });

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
    recipientAddress: treasuryKeypair.publicKey(),
    recipientMemo: String(nowSec % 1_000_000),
    beneficiaryId: 'ben_mama_quito',
    amountMinor: '2000000000',
    feeMinor: '8000000',
    displayCurrency: 'USD',
    displayAmountCents: 20_000,
    displayFeeCents: 80,
    nonce: `live_nonce_${nowSec}`,
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
    createdAt: new Date().toISOString(),
  };

  const prepared = await stellarAdapter.prepareTransaction({
    account: {
      accountId: regJson.account.accountId,
      customerId: 'cust_ana_quito',
      lane: 'customer_self_custody',
      family: 'stellar',
      network: 'stellar-testnet',
      address: regJson.account.address,
      contractVersion: `oz-stellar-accounts@${STELLAR_PINNED_CONTRACTS.ozAccountsVersion}`,
      codeHashOrWasmHash: regJson.account.codeHashOrWasmHash,
      primaryPasskeyId: 'cred_ana_live_slice',
      recoveryGuardianIds: ['guardian_family_ec'],
      deployed: true,
      createdAt: new Date().toISOString(),
    },
    intent,
  });
  const simulation = await stellarAdapter.simulateTransaction({ prepared });
  if (!simulation.ok) {
    throw new Error(`Simulation failed: ${simulation.error}`);
  }

  const stageRes = await approvalApp.request('/v1/approvals/intents', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      customerId: 'cust_ana_quito',
      recipientDisplayName: 'tu mamá',
      bankDisplayName: 'Produbanco',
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

  const quoteCard = buildRemittanceQuoteCard({
    locale: 'es',
    recipientName: 'tu mamá',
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

  const challenge = bytesToBase64Url(new TextEncoder().encode(staged.intentHash));
  const clientDataBytes = new TextEncoder().encode(
    JSON.stringify({ type: 'webauthn.get', challenge, origin })
  );
  const rpHash = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rpId))
  );
  const authData = new Uint8Array(37);
  authData.set(rpHash, 0);
  authData[32] = 0x05;
  authData[36] = 1;
  const clientDataHash = new Uint8Array(await crypto.subtle.digest('SHA-256', clientDataBytes));
  const signedData = new Uint8Array(authData.length + clientDataHash.length);
  signedData.set(authData, 0);
  signedData.set(clientDataHash, authData.length);
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      passkeyKeyPair.privateKey,
      signedData
    )
  );

  const authRes = await approvalApp.request(`/v1/approvals/${staged.intentId}/authorize`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      token: staged.token,
      customerId: 'cust_ana_quito',
      decision: 'approved',
      passkeyProof: {
        credentialId: 'cred_ana_live_slice',
        clientDataJSONBase64Url: bytesToBase64Url(clientDataBytes),
        authenticatorDataBase64Url: bytesToBase64Url(authData),
        signatureBase64Url: bytesToBase64Url(signature),
      },
    }),
  });
  if (authRes.status !== 200) {
    throw new Error(`Passkey authorization failed (${authRes.status}): ${await authRes.text()}`);
  }
  const authJson = (await authRes.json()) as {
    submission: { txHash: string; ledgerOrBlock?: number; explorerUrl: string };
  };

  const verifiedOnChain = await stellarAdapter.getTransactionStatus({
    network: 'stellar-testnet',
    txHash: authJson.submission.txHash,
  });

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

  console.log(
    JSON.stringify(
      {
        ok: true,
        sorobanTestnetHealth: sorobanHealth.result,
        irisCctpV2ArcToStellarFees: irisFees,
        cctpBridgeForwarder: cctpPlan.mintRecipient,
        smartAccountAddress: regJson.account.address,
        accountWasmHash: regJson.account.codeHashOrWasmHash,
        whatsappQuoteCardTitle: quoteCard.title,
        passkeyAuthorizedIntentHash: staged.intentHash,
        stellarTestnetTxHash: authJson.submission.txHash,
        stellarTestnetLedger: authJson.submission.ledgerOrBlock,
        horizonVerifiedStatus: verifiedOnChain.status,
        explorerUrl: authJson.submission.explorerUrl,
        ecuadorBankSettlement: settleJson.settlement.state,
        whatsappReceiptTitle: receiptCard.title,
      },
      null,
      2
    )
  );
}

await runLiveVerticalSlice();
