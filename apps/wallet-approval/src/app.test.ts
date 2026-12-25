import { describe, expect, test } from 'bun:test';
import { createMemoryHarnessStore, DEMO_USER_ID, DEMO_WORKSPACE_ID } from '@stellar-whatsapp/db';
import {
  createDiditKycClient,
  type DiditKycClient,
  type ScreenTransactionInput,
} from '@stellar-whatsapp/didit';
import {
  bytesToBase64Url,
  type CanonicalTransferIntent,
  computeIntentHash,
  type ForeignCurrencyHolding,
  summarizeUnifiedMulticurrencyPortfolio,
} from '@stellar-whatsapp/wallet-core';
import {
  createStellarWalletAdapter,
  STELLAR_PINNED_CONTRACTS,
} from '@stellar-whatsapp/wallet-stellar';
import { createFxApp } from '../../fx/src/app';
import { assertFiatCustomerCopy, createWalletApprovalApp } from './app';

function stripTagsAndAssets(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

interface FakeDomElement {
  textContent: string;
  hidden: boolean;
  disabled: boolean;
  handlers: Record<string, () => Promise<void>>;
  addEventListener: (ev: string, fn: () => Promise<void>) => void;
}

function makeFakeDomElement(textContent = '', hidden = false): FakeDomElement {
  return {
    textContent,
    hidden,
    disabled: false,
    handlers: {},
    addEventListener(ev, fn) {
      this.handlers[ev] = fn;
    },
  };
}

function decodeBase64UrlToBuffer(val: string): ArrayBuffer {
  const normalized = val.replace(/-/g, '+').replace(/_/g, '/');
  const pad = (4 - (normalized.length % 4)) % 4;
  const bin = atob(normalized + '='.repeat(pad));
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) arr[i] = bin.charCodeAt(i);
  return arr.buffer;
}

function FakePublicKeyCredential() {}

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

async function signPasskeyAssertion(input: {
  readonly privateKey: CryptoKey;
  readonly challenge: string;
  readonly origin: string;
  readonly rpId: string;
  readonly signCount: number;
  readonly format: 'raw' | 'der';
}) {
  const clientDataBytes = new TextEncoder().encode(
    JSON.stringify({
      type: 'webauthn.get',
      challenge: input.challenge,
      origin: input.origin,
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
  const rawSig = new Uint8Array(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, input.privateKey, signedData)
  );
  const signature = input.format === 'der' ? rawP256SignatureToAsn1Der(rawSig) : rawSig;
  return {
    clientDataJSONBase64Url: bytesToBase64Url(clientDataBytes),
    authenticatorDataBase64Url: bytesToBase64Url(authData),
    signatureBase64Url: bytesToBase64Url(signature),
  };
}

describe('stellar-whatsapp-approval isolated passkey Worker', () => {
  test('enforces frame-ancestors none, requires WebAuthn P-256 passkey bound to intentHash, and blocks link replay', async () => {
    const stellarAdapter = createStellarWalletAdapter({ mode: 'deterministic' });
    const app = createWalletApprovalApp({
      stellarAdapter,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
    });

    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );

    const regRes = await app.request('/v1/accounts/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_ana',
        family: 'stellar',
        network: 'stellar-testnet',
        passkey: {
          credentialId: 'cred_ana_passkey',
          publicKeySpkiBase64Url: spki,
          rpId: 'approve.pasillo.app',
          counter: 0,
        },
        recoveryGuardianIds: ['guardian_1'],
      }),
    });
    expect(regRes.status).toBe(201);
    expect(regRes.headers.get('x-frame-options')).toBe('DENY');
    expect(regRes.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    const { account } = (await regRes.json()) as {
      account: { address: string; codeHashOrWasmHash: string; network: 'stellar-testnet' };
    };

    const intent: CanonicalTransferIntent = {
      intentId: 'wint_approve_200',
      customerId: 'cust_ana',
      lane: 'customer_self_custody',
      actionKind: 'fiat_remittance_payout',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: account.address,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      recipientMemo: '904123',
      beneficiaryId: 'ben_mama_quito',
      amountMinor: '2000000000',
      feeMinor: '8000000',
      displayCurrency: 'USD',
      displayAmountCents: 20_000,
      displayFeeCents: 80,
      nonce: 'approve_nonce_1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    };

    const prepared = await stellarAdapter.prepareTransaction({
      account: {
        accountId: 'swa_1',
        customerId: 'cust_ana',
        lane: 'customer_self_custody',
        family: 'stellar',
        network: 'stellar-testnet',
        address: account.address,
        contractVersion: 'oz-stellar-accounts@0.8.0',
        codeHashOrWasmHash: account.codeHashOrWasmHash,
        primaryPasskeyId: 'cred_ana_passkey',
        recoveryGuardianIds: ['guardian_1'],
        deployed: true,
        createdAt: new Date().toISOString(),
      },
      intent,
    });
    const simulation = await stellarAdapter.simulateTransaction({ prepared });

    const stageRes = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_ana',
        recipientDisplayName: 'tu mamá',
        bankDisplayName: 'Produbanco',
        destinationCity: 'Quito, Ecuador',
        prepared,
        simulation,
      }),
    });
    expect(stageRes.status).toBe(201);
    const staged = (await stageRes.json()) as {
      intentId: string;
      token: string;
      intentHash: string;
    };

    const prepareRes = await app.request(
      `/v1/approvals/${staged.intentId}/prepare?token=${encodeURIComponent(staged.token)}`
    );
    expect(prepareRes.status).toBe(200);
    const preparedPayload = (await prepareRes.json()) as {
      ok: boolean;
      rpId: string;
      origin: string;
      customerId: string;
      webAuthnChallenge: string;
      sorobanAuthDigestChallenge?: string;
      hasRegisteredPasskey: boolean;
      allowCredentials: Array<{ id: string; type: string }>;
      customerView: {
        recipientName: string;
        bankName: string;
        destinationCity: string;
        sendAmountCents: number;
        feeAmountCents: number;
        receiveAmountCents: number;
        currency: string;
      };
    };
    expect(preparedPayload.ok).toBe(true);
    expect(preparedPayload.rpId).toBe('approve.pasillo.app');
    expect(preparedPayload.origin).toBe('https://approve.pasillo.app');
    expect(preparedPayload.customerId).toBe('cust_ana');
    expect(preparedPayload.sorobanAuthDigestChallenge).toBeDefined();
    expect(preparedPayload.webAuthnChallenge).toBe(
      preparedPayload.sorobanAuthDigestChallenge ?? ''
    );
    expect(preparedPayload.hasRegisteredPasskey).toBe(true);
    expect(preparedPayload.allowCredentials).toEqual([
      { id: 'cred_ana_passkey', type: 'public-key' },
    ]);
    expect(preparedPayload.customerView).toEqual({
      recipientName: 'tu mamá',
      bankName: 'Produbanco',
      destinationCity: 'Quito, Ecuador',
      sendAmountCents: 20_000,
      feeAmountCents: 80,
      receiveAmountCents: 19_920,
      currency: 'USD',
    });

    const htmlRes = await app.request(
      `/approve/${staged.intentId}?token=${encodeURIComponent(staged.token)}`
    );
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).toContain('Confirmar con huella o Face ID');
    expect(html).toContain('Cancelar envío');
    expect(html).toContain('Envías');
    expect(html).toContain('$200.00 USD');
    expect(html).toContain('Comisión estimada');
    expect(html).toContain('$0.80 USD');
    expect(html).toContain('tu mamá recibe');
    expect(html).toContain('$199.20 USD');
    expect(html).toContain('Produbanco · Quito, Ecuador');
    expect(html).toContain('Liquidación confirmada');
    expect(html).toContain('navigator.credentials.create');
    expect(html).toContain('navigator.credentials.get');
    expect(html).toContain('prepared.webAuthnChallenge');
    expect(html).toContain("userVerification: 'required'");
    expect(html).toContain("residentKey: 'required'");
    expect(html).toContain('/v1/approvals/');
    expect(html).toContain('/prepare');
    expect(html).toContain('/authorize');
    expect(html).not.toContain('USDC');

    const visibleText = stripTagsAndAssets(html);
    expect(() => assertFiatCustomerCopy(visibleText)).not.toThrow();

    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    expect(scriptMatch?.[1]).toBeDefined();
    expect(() => new Function(scriptMatch?.[1] ?? '')).not.toThrow();

    const noPasskeyRes = await app.request(`/v1/approvals/${staged.intentId}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: staged.token,
        customerId: 'cust_ana',
        decision: 'approved',
      }),
    });
    expect(noPasskeyRes.status).toBe(401);

    const signed = await signPasskeyAssertion({
      privateKey: kp.privateKey,
      challenge: preparedPayload.webAuthnChallenge,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 1,
      format: 'raw',
    });

    const authRes = await app.request(`/v1/approvals/${staged.intentId}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: staged.token,
        customerId: 'cust_ana',
        decision: 'approved',
        passkeyProof: {
          credentialId: 'cred_ana_passkey',
          ...signed,
        },
      }),
    });
    expect(authRes.status).toBe(200);
    const authJson = (await authRes.json()) as {
      ok: boolean;
      status: string;
      submission: { txHash: string; status: string };
    };
    expect(authJson.ok).toBe(true);
    expect(authJson.submission.status).toBe('confirmed');

    const replayRes = await app.request(`/v1/approvals/${staged.intentId}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: staged.token,
        customerId: 'cust_ana',
        decision: 'approved',
        passkeyProof: {
          credentialId: 'cred_ana_passkey',
          ...signed,
        },
      }),
    });
    expect(replayRes.status).toBe(409);
  });

  test('verifies browser ASN.1 DER P-256 signatures, exposes sorobanAuthDigestChallenge and unregistered state, and consumes rejected intents', async () => {
    const stellarAdapter = createStellarWalletAdapter({ mode: 'deterministic' });
    const app = createWalletApprovalApp({
      stellarAdapter,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
    });

    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );

    const unregisteredIntent: CanonicalTransferIntent = {
      intentId: 'wint_first_time_1',
      customerId: 'cust_unregistered',
      lane: 'customer_self_custody',
      actionKind: 'fiat_remittance_payout',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      beneficiaryId: 'ben_first',
      amountMinor: '1000000000',
      feeMinor: '5000000',
      displayCurrency: 'USD',
      displayAmountCents: 10_000,
      displayFeeCents: 50,
      nonce: 'first_nonce_1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    };
    const authDigestHex = 'ab'.repeat(32);
    const unregisteredIntentHash = await computeIntentHash(unregisteredIntent);
    const unregisteredPrepared = {
      intent: unregisteredIntent,
      intentHash: unregisteredIntentHash,
      unsignedPayload: JSON.stringify({
        scheme: 'preimage-v1',
        authDigestHex,
      }),
      payloadEncoding: 'soroban-auth-xdr' as const,
      sponsorMode: 'oz-channels' as const,
    };
    const unregisteredSim = await stellarAdapter.simulateTransaction({
      prepared: unregisteredPrepared,
    });

    const stageUnregisteredRes = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_unregistered',
        recipientDisplayName: 'Carlos',
        bankDisplayName: 'Banco Pichincha',
        destinationCity: 'Guayaquil, Ecuador',
        prepared: unregisteredPrepared,
        simulation: unregisteredSim,
      }),
    });
    expect(stageUnregisteredRes.status).toBe(201);
    const stagedUnregistered = (await stageUnregisteredRes.json()) as {
      intentId: string;
      token: string;
    };

    const prepareUnregisteredRes = await app.request(
      `/v1/approvals/${stagedUnregistered.intentId}/prepare?token=${encodeURIComponent(stagedUnregistered.token)}`
    );
    expect(prepareUnregisteredRes.status).toBe(200);
    const preparedUnregistered = (await prepareUnregisteredRes.json()) as {
      hasRegisteredPasskey: boolean;
      allowCredentials: unknown[];
      sorobanAuthDigestChallenge?: string;
    };
    expect(preparedUnregistered.hasRegisteredPasskey).toBe(false);
    expect(preparedUnregistered.allowCredentials).toEqual([]);
    const expectedDigestBytes = new Uint8Array(32).fill(0xab);
    expect(preparedUnregistered.sorobanAuthDigestChallenge).toBe(
      bytesToBase64Url(expectedDigestBytes)
    );

    const rejectRes = await app.request(`/v1/approvals/${stagedUnregistered.intentId}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: stagedUnregistered.token,
        customerId: 'cust_unregistered',
        decision: 'rejected',
      }),
    });
    expect(rejectRes.status).toBe(200);
    expect(await rejectRes.json()).toEqual({
      ok: true,
      status: 'rejected',
      intentId: stagedUnregistered.intentId,
    });

    const afterRejectPrepare = await app.request(
      `/v1/approvals/${stagedUnregistered.intentId}/prepare?token=${encodeURIComponent(stagedUnregistered.token)}`
    );
    expect(afterRejectPrepare.status).toBe(409);

    const regRes = await app.request('/v1/accounts/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_der',
        family: 'stellar',
        network: 'stellar-testnet',
        passkey: {
          credentialId: 'cred_der_passkey',
          publicKeySpkiBase64Url: spki,
          rpId: 'approve.pasillo.app',
          counter: 0,
        },
      }),
    });
    expect(regRes.status).toBe(201);
    const { account } = (await regRes.json()) as {
      account: { address: string; codeHashOrWasmHash: string };
    };

    const derIntent: CanonicalTransferIntent = {
      intentId: 'wint_der_200',
      customerId: 'cust_der',
      lane: 'customer_self_custody',
      actionKind: 'fiat_remittance_payout',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: account.address,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      beneficiaryId: 'ben_der',
      amountMinor: '2000000000',
      feeMinor: '8000000',
      displayCurrency: 'USD',
      displayAmountCents: 20_000,
      displayFeeCents: 80,
      nonce: 'der_nonce_1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    };
    const derPrepared = await stellarAdapter.prepareTransaction({
      account: {
        accountId: 'swa_der',
        customerId: 'cust_der',
        lane: 'customer_self_custody',
        family: 'stellar',
        network: 'stellar-testnet',
        address: account.address,
        contractVersion: 'oz-stellar-accounts@0.8.0',
        codeHashOrWasmHash: account.codeHashOrWasmHash,
        primaryPasskeyId: 'cred_der_passkey',
        recoveryGuardianIds: [],
        deployed: true,
        createdAt: new Date().toISOString(),
      },
      intent: derIntent,
    });
    const derSim = await stellarAdapter.simulateTransaction({ prepared: derPrepared });

    const jargonStageRes = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_der',
        recipientDisplayName: 'USDC Vault',
        bankDisplayName: 'Produbanco',
        destinationCity: 'Quito, Ecuador',
        prepared: derPrepared,
        simulation: derSim,
      }),
    });
    expect(jargonStageRes.status).toBe(400);

    const derStageRes = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_der',
        recipientDisplayName: 'María',
        bankDisplayName: 'Produbanco',
        destinationCity: 'Quito, Ecuador',
        prepared: derPrepared,
        simulation: derSim,
      }),
    });
    expect(derStageRes.status).toBe(201);
    const stagedDer = (await derStageRes.json()) as {
      intentId: string;
      token: string;
      intentHash: string;
    };

    const derPrepareRes = await app.request(
      `/v1/approvals/${stagedDer.intentId}/prepare?token=${encodeURIComponent(stagedDer.token)}`
    );
    expect(derPrepareRes.status).toBe(200);
    const derPreparedPayload = (await derPrepareRes.json()) as {
      webAuthnChallenge: string;
      sorobanAuthDigestChallenge?: string;
    };
    expect(derPreparedPayload.webAuthnChallenge).toBe(
      derPreparedPayload.sorobanAuthDigestChallenge ?? ''
    );

    const wrongChallengeSigned = await signPasskeyAssertion({
      privateKey: kp.privateKey,
      challenge: bytesToBase64Url(new TextEncoder().encode(stagedDer.intentHash)),
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 1,
      format: 'der',
    });
    const wrongChallengeRes = await app.request(`/v1/approvals/${stagedDer.intentId}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: stagedDer.token,
        customerId: 'cust_der',
        decision: 'approved',
        passkeyProof: {
          credentialId: 'cred_der_passkey',
          ...wrongChallengeSigned,
        },
      }),
    });
    expect(wrongChallengeRes.status).toBe(401);

    const derSigned = await signPasskeyAssertion({
      privateKey: kp.privateKey,
      challenge: derPreparedPayload.webAuthnChallenge,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 2,
      format: 'der',
    });

    const derAuthRes = await app.request(`/v1/approvals/${stagedDer.intentId}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: stagedDer.token,
        customerId: 'cust_der',
        decision: 'approved',
        passkeyProof: {
          credentialId: 'cred_der_passkey',
          ...derSigned,
        },
      }),
    });
    expect(derAuthRes.status).toBe(200);
    const derAuthJson = (await derAuthRes.json()) as {
      ok: boolean;
      status: string;
      submission: { status: string };
    };
    expect(derAuthJson.ok).toBe(true);
    expect(derAuthJson.status).toBe('approved');
    expect(derAuthJson.submission.status).toBe('confirmed');
  });

  test('completes one-tap passkey onboarding, persists dual wallet in HarnessStore, and sends pure-fiat Spanish WhatsApp welcome', async () => {
    const store = createMemoryHarnessStore();
    const sentReceipts: Array<{ to: string; body: string }> = [];
    const app = createWalletApprovalApp({
      store,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      whatsappConfig: {
        whatsappAccessToken: 'wa_test_token',
        whatsappPhoneNumberId: '100200300',
      },
      sendWhatsAppReceiptImpl: async (input) => {
        sentReceipts.push({ to: input.to, body: input.body });
        return {
          ok: true,
          status: 200,
          messageId: 'wamid.welcome.1',
          responseBody: { messages: [{ id: 'wamid.welcome.1' }] },
        };
      },
    });

    const createSessionRes = await app.request('/v1/onboarding/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_onboard_1',
        workspaceId: DEMO_WORKSPACE_ID,
        whatsappUserId: '593991112233',
        displayName: 'Sofía',
        ttlSeconds: 600,
      }),
    });
    expect(createSessionRes.status).toBe(201);
    const sessionJson = (await createSessionRes.json()) as {
      ok: boolean;
      sessionId: string;
      token: string;
      onboardingUrl: string;
      expiresAt: string;
    };
    expect(sessionJson.ok).toBe(true);
    expect(sessionJson.onboardingUrl).toBe(
      `https://approve.pasillo.app/onboard/${sessionJson.sessionId}?token=${encodeURIComponent(sessionJson.token)}`
    );

    const pageRes = await app.request(
      `/onboard/${sessionJson.sessionId}?token=${encodeURIComponent(sessionJson.token)}`
    );
    expect(pageRes.status).toBe(200);
    expect(pageRes.headers.get('x-frame-options')).toBe('DENY');
    expect(pageRes.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    const html = await pageRes.text();
    expect(html).toContain('Pasillo · Crear cuenta');
    expect(html).toContain('navigator.credentials.create');
    expect(html).toContain("userVerification: 'required'");
    expect(html).toContain("residentKey: 'required'");
    expect(html).toContain('alg: -7');
    expect(html).toContain('/complete');
    expect(() => assertFiatCustomerCopy(stripTagsAndAssets(html))).not.toThrow();
    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    expect(scriptMatch?.[1]).toBeDefined();
    expect(() => new Function(scriptMatch?.[1] ?? '')).not.toThrow();

    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );

    const completeRes = await app.request(`/v1/onboarding/${sessionJson.sessionId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: sessionJson.token,
        passkey: {
          credentialId: 'cred_sofia_onboard',
          publicKeySpkiBase64Url: spki,
          rpId: 'approve.pasillo.app',
        },
      }),
    });
    expect(completeRes.status).toBe(200);
    const completed = (await completeRes.json()) as {
      ok: boolean;
      wallet: {
        customerId: string;
        whatsappUserId: string | null;
        stellarAddress: string;
        arcAddress: string;
        passkeyCredentialId: string;
      };
      deployment: { deployed: boolean };
    };
    expect(completed.ok).toBe(true);
    expect(completed.wallet.customerId).toBe('cust_onboard_1');
    expect(completed.wallet.whatsappUserId).toBe('593991112233');
    expect(completed.wallet.stellarAddress).toStartWith('C');
    expect(completed.wallet.arcAddress).toStartWith('0x');
    expect(completed.wallet.passkeyCredentialId).toBe('cred_sofia_onboard');

    const persisted = await store.getCustomerWallet('cust_onboard_1');
    expect(persisted).not.toBeNull();
    expect(persisted?.stellarAddress).toBe(completed.wallet.stellarAddress);
    expect(persisted?.arcAddress).toBe(completed.wallet.arcAddress);
    expect(await store.getCustomerWalletByWhatsApp('593991112233')).not.toBeNull();

    expect(sentReceipts).toHaveLength(1);
    expect(sentReceipts[0]?.to).toBe('593991112233');
    expect(sentReceipts[0]?.body).toContain('Sofía');
    expect(() => assertFiatCustomerCopy(sentReceipts[0]?.body ?? '')).not.toThrow();

    const replayRes = await app.request(`/v1/onboarding/${sessionJson.sessionId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: sessionJson.token,
        passkey: {
          credentialId: 'cred_sofia_onboard',
          publicKeySpkiBase64Url: spki,
          rpId: 'approve.pasillo.app',
        },
      }),
    });
    expect(replayRes.status).toBe(409);
  });

  test('survives Worker restart across two createWalletApprovalApp instances sharing HarnessStore', async () => {
    const store = createMemoryHarnessStore();
    const prepAdapter = createStellarWalletAdapter({ mode: 'deterministic' });
    const appBeforeRestart = createWalletApprovalApp({
      store,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
    });

    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );

    const regRes = await appBeforeRestart.request('/v1/accounts/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_restart_1',
        family: 'stellar',
        network: 'stellar-testnet',
        passkey: {
          credentialId: 'cred_restart_1',
          publicKeySpkiBase64Url: spki,
          rpId: 'approve.pasillo.app',
          counter: 0,
        },
      }),
    });
    expect(regRes.status).toBe(201);
    const { account } = (await regRes.json()) as {
      account: { address: string; codeHashOrWasmHash: string };
    };

    const intent: CanonicalTransferIntent = {
      intentId: 'wint_restart_survive_1',
      customerId: 'cust_restart_1',
      lane: 'customer_self_custody',
      actionKind: 'fiat_remittance_payout',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: account.address,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      beneficiaryId: 'ben_restart',
      amountMinor: '1500000000',
      feeMinor: '5000000',
      displayCurrency: 'USD',
      displayAmountCents: 15_000,
      displayFeeCents: 50,
      nonce: 'restart_nonce_1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    };
    const prepared = await prepAdapter.prepareTransaction({
      account: {
        accountId: 'swa_restart',
        customerId: 'cust_restart_1',
        lane: 'customer_self_custody',
        family: 'stellar',
        network: 'stellar-testnet',
        address: account.address,
        contractVersion: 'oz-stellar-accounts@0.8.0',
        codeHashOrWasmHash: account.codeHashOrWasmHash,
        primaryPasskeyId: 'cred_restart_1',
        recoveryGuardianIds: [],
        deployed: true,
        createdAt: new Date().toISOString(),
      },
      intent,
    });
    const simulation = await prepAdapter.simulateTransaction({ prepared });

    const stageRes = await appBeforeRestart.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_restart_1',
        recipientDisplayName: 'Lucía',
        bankDisplayName: 'Produbanco',
        destinationCity: 'Quito, Ecuador',
        prepared,
        simulation,
      }),
    });
    expect(stageRes.status).toBe(201);
    const staged = (await stageRes.json()) as { intentId: string; token: string };

    const appAfterRestart = createWalletApprovalApp({
      store,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
    });

    const prepRes = await appAfterRestart.request(
      `/v1/approvals/${staged.intentId}/prepare?token=${encodeURIComponent(staged.token)}`
    );
    expect(prepRes.status).toBe(200);
    const prepJson = (await prepRes.json()) as {
      webAuthnChallenge: string;
      hasRegisteredPasskey: boolean;
      allowCredentials: Array<{ id: string }>;
    };
    expect(prepJson.hasRegisteredPasskey).toBe(true);
    expect(prepJson.allowCredentials[0]?.id).toBe('cred_restart_1');

    const signed = await signPasskeyAssertion({
      privateKey: kp.privateKey,
      challenge: prepJson.webAuthnChallenge,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 3,
      format: 'der',
    });

    const authRes = await appAfterRestart.request(`/v1/approvals/${staged.intentId}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: staged.token,
        customerId: 'cust_restart_1',
        decision: 'approved',
        passkeyProof: {
          credentialId: 'cred_restart_1',
          ...signed,
        },
      }),
    });
    expect(authRes.status).toBe(200);
    const authJson = (await authRes.json()) as {
      ok: boolean;
      status: string;
      submission: { status: string };
    };
    expect(authJson.ok).toBe(true);
    expect(authJson.status).toBe('approved');
    expect(authJson.submission.status).toBe('confirmed');

    const updatedWallet = await store.getCustomerWallet('cust_restart_1');
    expect(updatedWallet?.passkeyCounter).toBe(3);

    const replayBeforeRestart = await appBeforeRestart.request(
      `/v1/approvals/${staged.intentId}/authorize`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          token: staged.token,
          customerId: 'cust_restart_1',
          decision: 'approved',
          passkeyProof: {
            credentialId: 'cred_restart_1',
            ...signed,
          },
        }),
      }
    );
    expect(replayBeforeRestart.status).toBe(409);
  });

  test('runs 2-step passkey-signed Stellar -> Arc CCTP conversion through fxApp, persists non-synthetic EUR holding, approves Yellow Tray item, and sends Spanish WhatsApp receipt', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const hmacSecret = 'pasillo-fx-approval-hmac-secret-32-chars!!';
    const fxApp = createFxApp({
      store,
      mock: true,
      chainId: 5042002,
      hmacSecret,
    });
    const sentReceipts: Array<{ to: string; body: string }> = [];

    const appStage = createWalletApprovalApp({
      store,
      fxService: {
        fetch: (input, init) => {
          const req = input instanceof Request ? input : new Request(input, init);
          return Promise.resolve(fxApp.fetch(req));
        },
      },
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
    });

    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );

    const onboardSessionRes = await appStage.request('/v1/onboarding/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_cctp_eur',
        workspaceId: DEMO_WORKSPACE_ID,
        whatsappUserId: '593994445566',
        displayName: 'Mateo',
      }),
    });
    const onboardSession = (await onboardSessionRes.json()) as {
      sessionId: string;
      token: string;
    };
    const onboardCompleteRes = await appStage.request(
      `/v1/onboarding/${onboardSession.sessionId}/complete`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          token: onboardSession.token,
          passkey: {
            credentialId: 'cred_mateo_cctp',
            publicKeySpkiBase64Url: spki,
            rpId: 'approve.pasillo.app',
          },
        }),
      }
    );
    expect(onboardCompleteRes.status).toBe(200);
    const { wallet } = (await onboardCompleteRes.json()) as {
      wallet: { stellarAddress: string; arcAddress: string };
    };

    const pendingApproval = await store.stageApproval({
      workspaceId: DEMO_WORKSPACE_ID,
      createdByUserId: DEMO_USER_ID,
      actionType: 'wallet.cctp_convert',
      summary: 'Cambiar $200.00 USD a euros en tu cuenta Pasillo',
      amountCents: 20_000,
      currency: 'USD',
      payload: { fromCurrency: 'USD', toCurrency: 'EUR', amountCents: 20_000 },
      sourceChannel: 'whatsapp',
    });

    const prepStellar = createStellarWalletAdapter({ mode: 'deterministic' });
    const intent: CanonicalTransferIntent = {
      intentId: 'wint_cctp_eur_200',
      customerId: 'cust_cctp_eur',
      lane: 'customer_self_custody',
      actionKind: 'cross_chain_cctp_rebalance',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: wallet.stellarAddress,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.tokenMessengerMinter,
      beneficiaryId: 'ben_self_eur',
      amountMinor: '2000000000',
      feeMinor: '8000000',
      displayCurrency: 'USD',
      displayAmountCents: 20_000,
      displayFeeCents: 80,
      nonce: 'cctp_eur_nonce_1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    };

    const preparedCctp = await prepStellar.prepareCctpBurnSteps({
      account: {
        accountId: 'swa_mateo',
        customerId: 'cust_cctp_eur',
        lane: 'customer_self_custody',
        family: 'stellar',
        network: 'stellar-testnet',
        address: wallet.stellarAddress,
        contractVersion: 'oz-stellar-accounts@0.8.0',
        codeHashOrWasmHash: STELLAR_PINNED_CONTRACTS.accountWasmHashV080,
        primaryPasskeyId: 'cred_mateo_cctp',
        recoveryGuardianIds: [],
        deployed: true,
        createdAt: new Date().toISOString(),
      },
      intent,
      arcRecipientAddress: wallet.arcAddress,
    });
    const simulation = await prepStellar.simulateTransaction({ prepared: preparedCctp });

    const stageRes = await appStage.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_cctp_eur',
        approvalId: pendingApproval.id,
        workspaceId: DEMO_WORKSPACE_ID,
        channelThreadId: '593994445566',
        sessionKind: 'cctp_convert',
        recipientDisplayName: 'tu saldo en euros',
        bankDisplayName: 'Cuenta multimoneda Pasillo',
        destinationCity: 'Zona Euro',
        prepared: {
          intent: preparedCctp.intent,
          intentHash: preparedCctp.intentHash,
          unsignedPayload: preparedCctp.unsignedPayload,
          payloadEncoding: preparedCctp.payloadEncoding,
          sponsorMode: preparedCctp.sponsorMode,
        },
        simulation,
        steps: preparedCctp.steps,
        conversionMetadata: {
          fromAsset: 'USDC',
          toAsset: 'EURC',
          fromAmount: '200.00',
          arcWalletAddress: wallet.arcAddress,
          chainId: 5042002,
        },
      }),
    });
    expect(stageRes.status).toBe(201);
    const staged = (await stageRes.json()) as { intentId: string; token: string };

    const appAuthorize = createWalletApprovalApp({
      store,
      fxService: {
        fetch: (input, init) => {
          const req = input instanceof Request ? input : new Request(input, init);
          return Promise.resolve(fxApp.fetch(req));
        },
      },
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      whatsappConfig: {
        whatsappAccessToken: 'wa_test_token',
        whatsappPhoneNumberId: '100200300',
      },
      sendWhatsAppReceiptImpl: async (input) => {
        sentReceipts.push({ to: input.to, body: input.body });
        return {
          ok: true,
          status: 200,
          messageId: 'wamid.cctp.receipt.1',
          responseBody: { messages: [{ id: 'wamid.cctp.receipt.1' }] },
        };
      },
    });

    const prepareRes = await appAuthorize.request(
      `/v1/approvals/${staged.intentId}/prepare?token=${encodeURIComponent(staged.token)}`
    );
    expect(prepareRes.status).toBe(200);
    const preparedPayload = (await prepareRes.json()) as {
      ok: boolean;
      sessionKind: string;
      steps: Array<{ stepIndex: number; kind: string; challengeBase64Url: string }>;
      hasRegisteredPasskey: boolean;
    };
    expect(preparedPayload.ok).toBe(true);
    expect(preparedPayload.sessionKind).toBe('cctp_convert');
    expect(preparedPayload.hasRegisteredPasskey).toBe(true);
    expect(preparedPayload.steps).toHaveLength(2);
    expect(preparedPayload.steps[0]?.kind).toBe('usdc_approve');
    expect(preparedPayload.steps[1]?.kind).toBe('cctp_deposit_for_burn');

    const htmlRes = await appAuthorize.request(
      `/approve/${staged.intentId}?token=${encodeURIComponent(staged.token)}`
    );
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).toContain('Confirmar cambio de divisa');
    expect(html).toContain('stepProofs');
    expect(() => assertFiatCustomerCopy(stripTagsAndAssets(html))).not.toThrow();
    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    expect(scriptMatch?.[1]).toBeDefined();
    expect(() => new Function(scriptMatch?.[1] ?? '')).not.toThrow();

    const step0Signed = await signPasskeyAssertion({
      privateKey: kp.privateKey,
      challenge: preparedPayload.steps[0]!.challengeBase64Url,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 1,
      format: 'der',
    });
    const step1Signed = await signPasskeyAssertion({
      privateKey: kp.privateKey,
      challenge: preparedPayload.steps[1]!.challengeBase64Url,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 2,
      format: 'der',
    });

    const authReq = new Request(`http://localhost/v1/approvals/${staged.intentId}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: staged.token,
        customerId: 'cust_cctp_eur',
        decision: 'approved',
        passkeyProof: {
          credentialId: 'cred_mateo_cctp',
          ...step0Signed,
        },
        stepProofs: [
          { credentialId: 'cred_mateo_cctp', ...step0Signed },
          { credentialId: 'cred_mateo_cctp', ...step1Signed },
        ],
      }),
    });
    const authRes = await appAuthorize.fetch(authReq, {
      STABLEFX_HMAC_SECRET: hmacSecret,
    });
    expect(authRes.status).toBe(200);
    const authJson = (await authRes.json()) as {
      ok: boolean;
      status: string;
      submission: { txHash: string; status: string };
      stepSubmissions: Array<{ kind: string; txHash: string; status: string }>;
      fxConversion: {
        conversionId: string;
        status: string;
        sourceBurnTxHash?: string;
        toAsset: string;
        actualReceivedAmount?: string;
        syntheticAssetIssued: boolean;
      };
      convertedHoldingSummary?: string;
      updatedBalancesSummary?: string;
      whatsappReceipt: { ok: boolean; messageId?: string };
    };
    expect(authJson.ok).toBe(true);
    expect(authJson.status).toBe('approved');
    expect(authJson.stepSubmissions).toHaveLength(2);
    expect(authJson.stepSubmissions[0]?.kind).toBe('usdc_approve');
    expect(authJson.stepSubmissions[1]?.kind).toBe('cctp_deposit_for_burn');
    expect(authJson.submission.txHash).toBe(authJson.stepSubmissions[1]?.txHash ?? '');
    expect(authJson.fxConversion.status).toBe('completed');
    expect(authJson.fxConversion.sourceBurnTxHash).toBe(authJson.stepSubmissions[1]?.txHash);
    expect(authJson.fxConversion.toAsset).toBe('EURC');
    expect(authJson.fxConversion.syntheticAssetIssued).toBe(false);
    expect(authJson.convertedHoldingSummary).toContain('EUR');
    expect(authJson.updatedBalancesSummary).toContain('EUR');
    expect(authJson.whatsappReceipt.ok).toBe(true);
    expect(authJson.whatsappReceipt.messageId).toBe('wamid.cctp.receipt.1');
    expect(sentReceipts[0]?.body).toContain('*Saldo actualizado:*');
    expect(sentReceipts[0]?.body).toContain('EUR');

    const persistedWallet = await store.getCustomerWallet('cust_cctp_eur');
    expect(persistedWallet).not.toBeNull();
    expect(persistedWallet?.passkeyCounter).toBe(2);
    expect(persistedWallet?.holdings).toHaveLength(1);
    const eurHolding = persistedWallet?.holdings[0] as unknown as ForeignCurrencyHolding;
    expect(eurHolding.currencyCode).toBe('EUR');
    expect(eurHolding.tokenSymbol).toBe('EURC');
    expect(eurHolding.network).toBe('arc-testnet');
    expect(eurHolding.synthetic).toBe(false);
    expect(BigInt(eurHolding.rawAmount)).toBeGreaterThan(0n);

    const portfolio = summarizeUnifiedMulticurrencyPortfolio('cust_cctp_eur', [eurHolding]);
    expect(portfolio.balances[0]?.currencyCode).toBe('EUR');

    const updatedApproval = await store.getPendingApproval(pendingApproval.id);
    expect(updatedApproval?.status).toBe('approved');

    const audits = await store.listAuditEvents(DEMO_WORKSPACE_ID, 10);
    expect(audits.some((e) => e.action === 'approval.cctp_convert.approved')).toBe(true);

    expect(sentReceipts).toHaveLength(1);
    expect(sentReceipts[0]?.to).toBe('593994445566');
    expect(sentReceipts[0]?.body).toContain('EUR');
    expect(() => assertFiatCustomerCopy(sentReceipts[0]?.body ?? '')).not.toThrow();
  });

  test('fails closed with 403 DIDIT_TRANSACTION_DECLINED before broadcast and persists screening verdict', async () => {
    const store = createMemoryHarnessStore();
    await store.upsertCustomerCompliance({
      customerId: 'cust_compliance_decline',
      diditSessionId: 'didit_sess_1',
      kycStatus: 'approved',
      fullName: 'Elena Quito',
      countryCode: 'EC',
    });

    const baseAdapter = createStellarWalletAdapter({ mode: 'deterministic' });
    let submitCalls = 0;
    const spyAdapter = {
      ...baseAdapter,
      async submitTransaction(
        input: Parameters<typeof baseAdapter.submitTransaction>[0]
      ): Promise<Awaited<ReturnType<typeof baseAdapter.submitTransaction>>> {
        submitCalls += 1;
        return baseAdapter.submitTransaction(input);
      },
    };

    const capturedInputs: ScreenTransactionInput[] = [];
    const baseDidit = createDiditKycClient({ mock: true });
    const decliningDidit: DiditKycClient = {
      ...baseDidit,
      async screenTransaction(input) {
        capturedInputs.push(input);
        return {
          transactionId: input.transactionId,
          status: 'DECLINED',
          score: 94,
          ruleRuns: [
            {
              ruleId: 'rule_sanctions_block',
              ruleName: 'Sanctions Watchlist',
              matched: true,
              action: 'DECLINE',
              severity: 'CRITICAL',
              scoreDelta: 94,
              reason: 'Counterparty matched sanctions screening.',
            },
          ],
          mock: false,
          screenedAt: '2026-12-24T23:45:00.000Z',
        };
      },
    };

    const app = createWalletApprovalApp({
      store,
      stellarAdapter: spyAdapter,
      diditClient: decliningDidit,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
    });

    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );

    const regRes = await app.request('/v1/accounts/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_compliance_decline',
        family: 'stellar',
        network: 'stellar-testnet',
        passkey: {
          credentialId: 'cred_decline_1',
          publicKeySpkiBase64Url: spki,
          rpId: 'approve.pasillo.app',
          counter: 0,
        },
      }),
    });
    expect(regRes.status).toBe(201);
    const { account } = (await regRes.json()) as {
      account: { address: string; codeHashOrWasmHash: string };
    };

    const intent: CanonicalTransferIntent = {
      intentId: 'wint_declined_compliance_1',
      customerId: 'cust_compliance_decline',
      lane: 'customer_self_custody',
      actionKind: 'fiat_remittance_payout',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: account.address,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      beneficiaryId: 'ben_flagged',
      amountMinor: '2500000000',
      feeMinor: '8000000',
      displayCurrency: 'USD',
      displayAmountCents: 25_000,
      displayFeeCents: 80,
      nonce: 'decline_nonce_1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    };

    const prepared = await baseAdapter.prepareTransaction({
      account: {
        accountId: 'swa_decline',
        customerId: 'cust_compliance_decline',
        lane: 'customer_self_custody',
        family: 'stellar',
        network: 'stellar-testnet',
        address: account.address,
        contractVersion: 'oz-stellar-accounts@0.8.0',
        codeHashOrWasmHash: account.codeHashOrWasmHash,
        primaryPasskeyId: 'cred_decline_1',
        recoveryGuardianIds: [],
        deployed: true,
        createdAt: new Date().toISOString(),
      },
      intent,
    });
    const simulation = await baseAdapter.simulateTransaction({ prepared });

    const stageRes = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_compliance_decline',
        workspaceId: DEMO_WORKSPACE_ID,
        recipientDisplayName: 'Entidad Bloqueada',
        bankDisplayName: 'Produbanco',
        destinationCity: 'Quito, Ecuador',
        prepared,
        simulation,
      }),
    });
    expect(stageRes.status).toBe(201);
    const staged = (await stageRes.json()) as { intentId: string; token: string };

    const prepRes = await app.request(
      `/v1/approvals/${staged.intentId}/prepare?token=${encodeURIComponent(staged.token)}`
    );
    const prepJson = (await prepRes.json()) as { webAuthnChallenge: string };
    const signed = await signPasskeyAssertion({
      privateKey: kp.privateKey,
      challenge: prepJson.webAuthnChallenge,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 1,
      format: 'der',
    });

    const authRes = await app.request(`/v1/approvals/${staged.intentId}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: staged.token,
        customerId: 'cust_compliance_decline',
        decision: 'approved',
        passkeyProof: {
          credentialId: 'cred_decline_1',
          ...signed,
        },
      }),
    });
    expect(authRes.status).toBe(403);
    const authJson = (await authRes.json()) as {
      ok: boolean;
      code: string;
      screening: { transactionId: string; status: string; score: number };
    };
    expect(authJson.ok).toBe(false);
    expect(authJson.code).toBe('DIDIT_TRANSACTION_DECLINED');
    expect(authJson.screening.transactionId).toBe('wint_declined_compliance_1');
    expect(authJson.screening.status).toBe('DECLINED');
    expect(authJson.screening.score).toBe(94);
    expect(submitCalls).toBe(0);

    expect(capturedInputs).toHaveLength(1);
    expect(capturedInputs[0]).toMatchObject({
      transactionId: 'wint_declined_compliance_1',
      customerId: 'cust_compliance_decline',
      direction: 'outbound',
      amount: 250,
      currency: 'USD',
      category: 'finance',
      subjectFullName: 'Elena Quito',
      counterpartyName: 'Entidad Bloqueada',
      counterpartyWalletAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      chain: 'stellar-testnet',
    });

    const persistedCompliance = await store.getCustomerCompliance('cust_compliance_decline');
    expect(persistedCompliance?.lastTransactionId).toBe('wint_declined_compliance_1');
    expect(persistedCompliance?.lastTransactionStatus).toBe('DECLINED');
    expect(persistedCompliance?.lastTransactionScore).toBe(94);
    expect(persistedCompliance?.lastTransactionRules).toHaveLength(1);

    const audits = await store.listAuditEvents(DEMO_WORKSPACE_ID, 10);
    expect(audits.some((e) => e.action === 'compliance.transaction_declined')).toBe(true);
  });

  test('attaches complianceScreening and persists score when Didit transaction monitoring approves authorization', async () => {
    const store = createMemoryHarnessStore();
    const stellarAdapter = createStellarWalletAdapter({ mode: 'deterministic' });
    const baseDidit = createDiditKycClient({ mock: true });
    const approvingDidit: DiditKycClient = {
      ...baseDidit,
      async screenTransaction(input) {
        return {
          transactionId: input.transactionId,
          status: 'APPROVED',
          score: 8,
          ruleRuns: [
            {
              ruleId: 'rule_baseline_aml',
              ruleName: 'Baseline AML Check',
              matched: false,
              action: 'APPROVE',
              severity: 'LOW',
              scoreDelta: 8,
            },
          ],
          mock: false,
          screenedAt: '2026-12-24T23:46:00.000Z',
        };
      },
    };

    const app = createWalletApprovalApp({
      store,
      stellarAdapter,
      diditClient: approvingDidit,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
    });

    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );

    const regRes = await app.request('/v1/accounts/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_compliance_approve',
        family: 'stellar',
        network: 'stellar-testnet',
        passkey: {
          credentialId: 'cred_approve_1',
          publicKeySpkiBase64Url: spki,
          rpId: 'approve.pasillo.app',
          counter: 0,
        },
      }),
    });
    expect(regRes.status).toBe(201);
    const { account } = (await regRes.json()) as {
      account: { address: string; codeHashOrWasmHash: string };
    };

    const intent: CanonicalTransferIntent = {
      intentId: 'wint_approved_compliance_1',
      customerId: 'cust_compliance_approve',
      lane: 'customer_self_custody',
      actionKind: 'fiat_remittance_payout',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: account.address,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      beneficiaryId: 'ben_clean',
      amountMinor: '1200000000',
      feeMinor: '5000000',
      displayCurrency: 'USD',
      displayAmountCents: 12_000,
      displayFeeCents: 50,
      nonce: 'approve_compliance_nonce_1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    };

    const prepared = await stellarAdapter.prepareTransaction({
      account: {
        accountId: 'swa_approve_comp',
        customerId: 'cust_compliance_approve',
        lane: 'customer_self_custody',
        family: 'stellar',
        network: 'stellar-testnet',
        address: account.address,
        contractVersion: 'oz-stellar-accounts@0.8.0',
        codeHashOrWasmHash: account.codeHashOrWasmHash,
        primaryPasskeyId: 'cred_approve_1',
        recoveryGuardianIds: [],
        deployed: true,
        createdAt: new Date().toISOString(),
      },
      intent,
    });
    const simulation = await stellarAdapter.simulateTransaction({ prepared });

    const stageRes = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_compliance_approve',
        workspaceId: DEMO_WORKSPACE_ID,
        recipientDisplayName: 'Rosa Delgado',
        bankDisplayName: 'Produbanco',
        destinationCity: 'Quito, Ecuador',
        prepared,
        simulation,
      }),
    });
    expect(stageRes.status).toBe(201);
    const staged = (await stageRes.json()) as { intentId: string; token: string };

    const prepRes = await app.request(
      `/v1/approvals/${staged.intentId}/prepare?token=${encodeURIComponent(staged.token)}`
    );
    const prepJson = (await prepRes.json()) as { webAuthnChallenge: string };
    const signed = await signPasskeyAssertion({
      privateKey: kp.privateKey,
      challenge: prepJson.webAuthnChallenge,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 1,
      format: 'der',
    });

    const authRes = await app.request(`/v1/approvals/${staged.intentId}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: staged.token,
        customerId: 'cust_compliance_approve',
        decision: 'approved',
        passkeyProof: {
          credentialId: 'cred_approve_1',
          ...signed,
        },
      }),
    });
    expect(authRes.status).toBe(200);
    const authJson = (await authRes.json()) as {
      ok: boolean;
      status: string;
      submission: { status: string };
      complianceScreening: { transactionId: string; status: string; score: number };
    };
    expect(authJson.ok).toBe(true);
    expect(authJson.status).toBe('approved');
    expect(authJson.submission.status).toBe('confirmed');
    expect(authJson.complianceScreening.transactionId).toBe('wint_approved_compliance_1');
    expect(authJson.complianceScreening.status).toBe('APPROVED');
    expect(authJson.complianceScreening.score).toBe(8);

    const persistedCompliance = await store.getCustomerCompliance('cust_compliance_approve');
    expect(persistedCompliance?.lastTransactionId).toBe('wint_approved_compliance_1');
    expect(persistedCompliance?.lastTransactionStatus).toBe('APPROVED');
    expect(persistedCompliance?.lastTransactionScore).toBe(8);

    const audits = await store.listAuditEvents(DEMO_WORKSPACE_ID, 10);
    expect(audits.some((e) => e.action === 'compliance.transaction_screened')).toBe(true);
  });

  test('activates hosted OpenZeppelin Testnet Channels relayer when CHANNELS_API_KEY is configured in env', async () => {
    const store = createMemoryHarnessStore();
    const prepAdapter = createStellarWalletAdapter({ mode: 'deterministic' });
    const channelsCalls: Array<{ url: string; auth: string | null }> = [];
    const fetchMock = (async (input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      channelsCalls.push({
        url,
        auth: new Headers(init?.headers).get('authorization'),
      });
      return new Response(
        JSON.stringify({
          success: true,
          data: { hash: 'f'.repeat(64), latestLedger: 9_123_456, status: 'CONFIRMED' },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }) as typeof fetch;

    const app = createWalletApprovalApp({
      store,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      fetchImpl: fetchMock,
    });

    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );

    const regRes = await app.request('/v1/accounts/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_channels_env',
        family: 'stellar',
        network: 'stellar-testnet',
        passkey: {
          credentialId: 'cred_channels_env',
          publicKeySpkiBase64Url: spki,
          rpId: 'approve.pasillo.app',
          counter: 0,
        },
      }),
    });
    expect(regRes.status).toBe(201);
    const { account } = (await regRes.json()) as {
      account: { address: string; codeHashOrWasmHash: string };
    };

    const intent: CanonicalTransferIntent = {
      intentId: 'wint_channels_env_1',
      customerId: 'cust_channels_env',
      lane: 'customer_self_custody',
      actionKind: 'fiat_remittance_payout',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: account.address,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      beneficiaryId: 'ben_channels',
      amountMinor: '1000000000',
      feeMinor: '5000000',
      displayCurrency: 'USD',
      displayAmountCents: 10_000,
      displayFeeCents: 50,
      nonce: 'channels_env_nonce_1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    };
    const prepared = await prepAdapter.prepareTransaction({
      account: {
        accountId: 'swa_channels_env',
        customerId: 'cust_channels_env',
        lane: 'customer_self_custody',
        family: 'stellar',
        network: 'stellar-testnet',
        address: account.address,
        contractVersion: 'oz-stellar-accounts@0.8.0',
        codeHashOrWasmHash: account.codeHashOrWasmHash,
        primaryPasskeyId: 'cred_channels_env',
        recoveryGuardianIds: [],
        deployed: true,
        createdAt: new Date().toISOString(),
      },
      intent,
    });
    const simulation = await prepAdapter.simulateTransaction({ prepared });

    const stageRes = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_channels_env',
        recipientDisplayName: 'Luis',
        bankDisplayName: 'Banco Pichincha',
        destinationCity: 'Guayaquil, Ecuador',
        prepared,
        simulation,
      }),
    });
    expect(stageRes.status).toBe(201);
    const staged = (await stageRes.json()) as { intentId: string; token: string };

    const prepRes = await app.request(
      `/v1/approvals/${staged.intentId}/prepare?token=${encodeURIComponent(staged.token)}`
    );
    const prepJson = (await prepRes.json()) as { webAuthnChallenge: string };
    const signed = await signPasskeyAssertion({
      privateKey: kp.privateKey,
      challenge: prepJson.webAuthnChallenge,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 1,
      format: 'der',
    });

    const authReq = new Request(`http://localhost/v1/approvals/${staged.intentId}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: staged.token,
        customerId: 'cust_channels_env',
        decision: 'approved',
        passkeyProof: {
          credentialId: 'cred_channels_env',
          ...signed,
        },
      }),
    });
    const authRes = await app.fetch(authReq, {
      CHANNELS_API_KEY: 'oz_channels_alias_token',
    });
    expect(authRes.status).toBe(200);
    const authJson = (await authRes.json()) as {
      ok: boolean;
      submission: { txHash: string; ledgerOrBlock?: number; status: string };
    };
    expect(authJson.ok).toBe(true);
    expect(authJson.submission.txHash).toBe('f'.repeat(64));
    expect(authJson.submission.ledgerOrBlock).toBe(9_123_456);
    expect(channelsCalls).toEqual([
      {
        url: 'https://channels.openzeppelin.com/testnet/',
        auth: 'Bearer oz_channels_alias_token',
      },
    ]);
  });

  test('serves privacy, terms, and data-deletion legal pages with strict framing headers', async () => {
    const app = createWalletApprovalApp({
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
    });

    const pages = [
      ['/privacy', 'Pasillo Privacy Policy'],
      ['/terms', 'Pasillo Terms of Service'],
      ['/data-deletion', 'Pasillo User Data Deletion Instructions'],
    ] as const;

    const results = await Promise.all(
      pages.map(async ([path, heading]) => {
        const res = await app.request(path);
        const body = await res.text();
        return { heading, res, body };
      })
    );

    for (const { heading, res, body } of results) {
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('text/html');
      expect(res.headers.get('x-frame-options')).toBe('DENY');
      expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
      expect(body).toContain(heading);
      expect(body).toContain('tomas@bufi.tech');
    }
  });

  test('does not burn onboarding session when deployAccount fails so retry succeeds', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    let deployAttempts = 0;
    const baseAdapter = createStellarWalletAdapter({ mode: 'deterministic' });
    const flakyAdapter: typeof baseAdapter = {
      ...baseAdapter,
      async deployAccount(input) {
        deployAttempts += 1;
        if (deployAttempts === 1) {
          throw new Error('Simulated transient Channels error');
        }
        return baseAdapter.deployAccount(input);
      },
    };

    const app = createWalletApprovalApp({
      store,
      stellarAdapter: flakyAdapter,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
    });

    const startRes = await app.request('/v1/onboarding/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_retry_onboard',
        whatsappUserId: '593980000111',
        displayName: 'Tomás',
      }),
    });
    expect(startRes.status).toBe(201);
    const { sessionId, token } = (await startRes.json()) as { sessionId: string; token: string };

    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );
    const payload = JSON.stringify({
      token,
      passkey: {
        credentialId: 'cred_retry_onboard',
        publicKeySpkiBase64Url: spki,
        rpId: 'approve.pasillo.app',
        counter: 0,
      },
    });

    const firstRes = await app.request(`/v1/onboarding/${sessionId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: payload,
    });
    expect(firstRes.status).toBe(400);
    expect(await store.getCustomerWallet('cust_retry_onboard')).toBeNull();

    const retryRes = await app.request(`/v1/onboarding/${sessionId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: payload,
    });
    expect(retryRes.status).toBe(200);
    expect(await store.getCustomerWallet('cust_retry_onboard')).not.toBeNull();

    const replayRes = await app.request(`/v1/onboarding/${sessionId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: payload,
    });
    expect(replayRes.status).toBe(409);
  });

  test('screens cctp_convert with wallet displayName fallback and category finance, and renders resilient 2-step Face ID retry UX', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const capturedScreeningInputs: ScreenTransactionInput[] = [];
    const baseDidit = createDiditKycClient({ mock: true });
    const spyDidit: DiditKycClient = {
      ...baseDidit,
      async screenTransaction(input) {
        capturedScreeningInputs.push(input);
        return {
          transactionId: input.transactionId,
          status: 'APPROVED',
          score: 3,
          ruleRuns: [],
          mock: false,
          screenedAt: '2026-12-25T20:00:00.000Z',
        };
      },
    };

    const app = createWalletApprovalApp({
      store,
      diditClient: spyDidit,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
    });

    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );

    const onboardRes = await app.request('/v1/onboarding/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_cctp_didit',
        workspaceId: DEMO_WORKSPACE_ID,
        whatsappUserId: '593995556677',
        displayName: 'Tomás Cordero',
      }),
    });
    const onboard = (await onboardRes.json()) as { sessionId: string; token: string };
    const credId = bytesToBase64Url(new TextEncoder().encode('cred_tomas_cctp'));
    const completeRes = await app.request(`/v1/onboarding/${onboard.sessionId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: onboard.token,
        passkey: {
          credentialId: credId,
          publicKeySpkiBase64Url: spki,
          rpId: 'approve.pasillo.app',
        },
      }),
    });
    expect(completeRes.status).toBe(200);
    const { wallet } = (await completeRes.json()) as {
      wallet: { stellarAddress: string; arcAddress: string };
    };

    const prepStellar = createStellarWalletAdapter({ mode: 'deterministic' });
    const intent: CanonicalTransferIntent = {
      intentId: 'wint_cctp_didit_5',
      customerId: 'cust_cctp_didit',
      lane: 'customer_self_custody',
      actionKind: 'cross_chain_cctp_rebalance',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: wallet.stellarAddress,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.tokenMessengerMinter,
      beneficiaryId: 'ben_self_eur_didit',
      amountMinor: '50000000',
      feeMinor: '0',
      displayCurrency: 'USD',
      displayAmountCents: 500,
      displayFeeCents: 0,
      nonce: 'cctp_didit_nonce_5',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    };
    const preparedCctp = await prepStellar.prepareCctpBurnSteps({
      account: {
        accountId: 'swa_tomas',
        customerId: 'cust_cctp_didit',
        lane: 'customer_self_custody',
        family: 'stellar',
        network: 'stellar-testnet',
        address: wallet.stellarAddress,
        contractVersion: 'oz-stellar-accounts@0.8.0',
        codeHashOrWasmHash: STELLAR_PINNED_CONTRACTS.accountWasmHashV080,
        primaryPasskeyId: credId,
        recoveryGuardianIds: [],
        deployed: true,
        createdAt: new Date().toISOString(),
      },
      intent,
      arcRecipientAddress: wallet.arcAddress,
    });
    const simulation = await prepStellar.simulateTransaction({ prepared: preparedCctp });

    const stageRes = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_cctp_didit',
        workspaceId: DEMO_WORKSPACE_ID,
        sessionKind: 'cctp_convert',
        recipientDisplayName: 'tu saldo en euros',
        bankDisplayName: 'Cuenta multimoneda Pasillo',
        destinationCity: 'Zona Euro',
        prepared: {
          intent: preparedCctp.intent,
          intentHash: preparedCctp.intentHash,
          unsignedPayload: preparedCctp.unsignedPayload,
          payloadEncoding: preparedCctp.payloadEncoding,
          sponsorMode: preparedCctp.sponsorMode,
        },
        simulation,
        steps: preparedCctp.steps,
        conversionMetadata: {
          fromAsset: 'USDC',
          toAsset: 'EURC',
          fromAmount: '5.00',
          arcWalletAddress: wallet.arcAddress,
          chainId: 5042002,
        },
      }),
    });
    expect(stageRes.status).toBe(201);
    const staged = (await stageRes.json()) as { intentId: string; token: string };

    const htmlRes = await app.request(
      `/approve/${staged.intentId}?token=${encodeURIComponent(staged.token)}`
    );
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).toContain('cachedStepProofs');
    expect(html).toContain('Toca de nuevo para confirmar el paso ');
    expect(html).toContain('Confirmar paso ');
    expect(html).toContain('Confirmando con Face ID...');
    expect(html).toContain('Ejecutando cambio en Stellar y Arc (puede tardar 15-30 segundos)...');
    expect(html).toContain('DIDIT_TRANSACTION_DECLINED');
    expect(html).toContain('DIDIT_SCREENING_UNAVAILABLE');
    expect(html).not.toContain('USDC');
    expect(() => assertFiatCustomerCopy(stripTagsAndAssets(html))).not.toThrow();

    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    expect(scriptMatch?.[1]).toBeDefined();

    const elements: Record<string, FakeDomElement> = {
      'approve-btn': makeFakeDomElement('Confirmar con huella o Face ID'),
      'cancel-btn': makeFakeDomElement('Cancelar operación'),
      'status-box': makeFakeDomElement('', true),
      'error-box': makeFakeDomElement('', true),
      'receipt-box': makeFakeDomElement('', true),
      'receipt-summary': makeFakeDomElement(''),
      'cancelled-box': makeFakeDomElement('', true),
    };

    const prepareRes = await app.request(
      `/v1/approvals/${staged.intentId}/prepare?token=${encodeURIComponent(staged.token)}`
    );
    expect(prepareRes.status).toBe(200);
    const prepPayload = (await prepareRes.json()) as {
      steps: Array<{ stepIndex: number; kind: string; challengeBase64Url: string }>;
    };

    const rawStep0 = await signPasskeyAssertion({
      privateKey: kp.privateKey,
      challenge: prepPayload.steps[0]!.challengeBase64Url,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 1,
      format: 'der',
    });
    const rawStep1 = await signPasskeyAssertion({
      privateKey: kp.privateKey,
      challenge: prepPayload.steps[1]!.challengeBase64Url,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 2,
      format: 'der',
    });

    const credIdBuf = decodeBase64UrlToBuffer(credId);
    let credGetCalls = 0;
    const fakeNavigator = {
      credentials: {
        async get() {
          credGetCalls += 1;
          if (credGetCalls === 1) {
            return {
              rawId: credIdBuf,
              response: {
                clientDataJSON: decodeBase64UrlToBuffer(rawStep0.clientDataJSONBase64Url),
                authenticatorData: decodeBase64UrlToBuffer(rawStep0.authenticatorDataBase64Url),
                signature: decodeBase64UrlToBuffer(rawStep0.signatureBase64Url),
              },
            };
          }
          if (credGetCalls === 2) {
            const err = new Error('The operation is not allowed.');
            err.name = 'NotAllowedError';
            throw err;
          }
          return {
            rawId: credIdBuf,
            response: {
              clientDataJSON: decodeBase64UrlToBuffer(rawStep1.clientDataJSONBase64Url),
              authenticatorData: decodeBase64UrlToBuffer(rawStep1.authenticatorDataBase64Url),
              signature: decodeBase64UrlToBuffer(rawStep1.signatureBase64Url),
            },
          };
        },
      },
    };
    const fakeWindow = {
      PublicKeyCredential: FakePublicKeyCredential,
      location: { search: `?token=${encodeURIComponent(staged.token)}` },
    };
    const fakeDocument = {
      getElementById(id: string) {
        return elements[id];
      },
    };
    const scriptRunner = new Function(
      'window',
      'document',
      'navigator',
      'fetch',
      scriptMatch?.[1] ?? ''
    );
    scriptRunner(fakeWindow, fakeDocument, fakeNavigator, (input: string, init?: RequestInit) =>
      app.request(input, init)
    );

    const onClick = elements['approve-btn']!.handlers['click']!;
    await onClick();
    expect(credGetCalls).toBe(2);
    expect(elements['status-box']!.hidden).toBe(false);
    expect(elements['status-box']!.textContent).toBe(
      'Paso 1 de 2 confirmado. Toca de nuevo para confirmar el paso 2 de 2 con Face ID.'
    );
    expect(elements['approve-btn']!.textContent).toBe('Confirmar paso 2 de 2 con Face ID');
    expect(elements['approve-btn']!.disabled).toBe(false);
    expect(elements['error-box']!.hidden).toBe(true);

    await onClick();
    expect(credGetCalls).toBe(3);
    expect(elements['receipt-box']!.hidden).toBe(false);
    expect(elements['error-box']!.hidden).toBe(true);
    expect(elements['status-box']!.hidden).toBe(true);

    expect(capturedScreeningInputs).toHaveLength(1);
    expect(capturedScreeningInputs[0]).toMatchObject({
      transactionId: 'wint_cctp_didit_5',
      customerId: 'cust_cctp_didit',
      category: 'finance',
      subjectFullName: 'Tomás Cordero',
      amount: 5,
      currency: 'USD',
    });
  });
});
