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
  listStellarYieldVaults,
  STELLAR_PINNED_CONTRACTS,
  type StellarRelayerProxy,
} from '@stellar-whatsapp/wallet-stellar';
import { createFxApp } from '../../fx/src/app';
import { createRampApp } from '../../ramp/src/app';
import {
  assertFiatCustomerCopy,
  createWalletApprovalApp as createRawWalletApprovalApp,
  type CreateWalletApprovalAppOptions,
} from './app';

const TEST_CHAIN_RPC_FETCH: typeof fetch = (async (
  _input: RequestInfo | URL,
  init?: RequestInit
) => {
  const body = JSON.parse(String(init?.body ?? '{}')) as { method?: string };
  if (body.method === 'eth_getCode') {
    return Response.json({ jsonrpc: '2.0', id: 1, result: '0x' });
  }
  if (body.method === 'eth_chainId') {
    return Response.json({ jsonrpc: '2.0', id: 1, result: '0x4cef52' });
  }
  if (body.method === 'getLatestLedger') {
    return Response.json({ jsonrpc: '2.0', id: 1, result: { sequence: 6_500_000 } });
  }
  if (body.method === 'simulateTransaction') {
    return Response.json({
      jsonrpc: '2.0',
      id: 1,
      result: { latestLedger: 6_500_000, minResourceFee: '145000', results: [] },
    });
  }
  return Response.json({ jsonrpc: '2.0', id: 1, result: { entries: [] } });
}) as unknown as typeof fetch;

function createTestStellarRelayer(): StellarRelayerProxy {
  let seq = 0;
  return {
    async submitSorobanAuth(input) {
      seq += 1;
      const hash = `${input.intentHash.slice(0, 48)}${String(seq).padStart(16, '0')}`;
      return { txHash: hash, ledger: 6_500_000 + seq };
    },
    async submitHostFunction() {
      seq += 1;
      return { txHash: `${String(seq).padStart(64, 'a')}`, ledger: 6_500_000 + seq };
    },
  };
}

function createTestStellarAdapter() {
  return createStellarWalletAdapter({
    defaultSignatureExpirationLedger: 6_500_000,
    fetchImpl: TEST_CHAIN_RPC_FETCH,
    relayerProxy: createTestStellarRelayer(),
  });
}

function createWalletApprovalApp(options: CreateWalletApprovalAppOptions = {}) {
  return createRawWalletApprovalApp({
    fetchImpl: TEST_CHAIN_RPC_FETCH,
    ...(options.stellarAdapter || options.fetchImpl
      ? {}
      : { stellarAdapter: createTestStellarAdapter() }),
    ...options,
  });
}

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

interface RichFakeDomElement extends FakeDomElement {
  attrs: Record<string, string>;
  setAttribute: (k: string, v: string) => void;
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

function makeRichFakeDomElement(textContent = '', hidden = false): RichFakeDomElement {
  return {
    ...makeFakeDomElement(textContent, hidden),
    attrs: {},
    setAttribute(k, v) {
      this.attrs[k] = v;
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
    const stellarAdapter = createTestStellarAdapter();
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
        bankDisplayName: 'MoneyGram Access',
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
      bankName: 'MoneyGram Access',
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
    expect(html).toContain('MoneyGram Access · Quito, Ecuador');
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
    const stellarAdapter = createTestStellarAdapter();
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
        bankDisplayName: 'Deuna',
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
        bankDisplayName: 'MoneyGram Access',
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
        bankDisplayName: 'MoneyGram Access',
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
    const prepAdapter = createTestStellarAdapter();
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
        bankDisplayName: 'MoneyGram Access',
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
      chainId: 5042002,
      hmacSecret,
      dexApiUrl: 'https://dex.arc.test',
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/v2/messages/27')) {
          return Response.json({
            messages: [
              {
                status: 'complete',
                eventNonce: '42',
                message: `0x${'11'.repeat(32)}`,
                attestation: `0x${'22'.repeat(32)}`,
              },
            ],
          });
        }
        if (url.endsWith('/quote')) {
          const body = JSON.parse(String(init?.body ?? '{}')) as { fromAmount?: string };
          const amt = Number.parseFloat(body.fromAmount ?? '200');
          const out = (amt * 0.92).toFixed(2);
          return Response.json({
            quoteId: 'sfx_q_dex_cctp_test',
            toAmount: out,
            minAmountOut: (amt * 0.91).toFixed(2),
            rate: '0.920000',
            feeAmount: '0.30',
          });
        }
        if (url.endsWith('/swap')) {
          return Response.json({
            tradeId: 'dex_t_cctp_test',
            status: 'settled',
            amountOut: '184.00',
            txHash: `0x${'cd'.repeat(32)}`,
          });
        }
        return new Response('not found', { status: 404 });
      }) as typeof fetch,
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

    const prepStellar = createTestStellarAdapter();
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

    const baseAdapter = createTestStellarAdapter();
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
    const baseDidit = createDiditKycClient({});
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
        bankDisplayName: 'MoneyGram Access',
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
    const stellarAdapter = createTestStellarAdapter();
    const baseDidit = createDiditKycClient({});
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
        bankDisplayName: 'MoneyGram Access',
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
    const prepAdapter = createTestStellarAdapter();
    const channelsCalls: Array<{ url: string; auth: string | null }> = [];
    const fetchMock = (async (input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('soroban') || url.includes('rpc.testnet.arc')) {
        return TEST_CHAIN_RPC_FETCH(input, init);
      }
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
        bankDisplayName: 'Deuna',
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
    const baseAdapter = createTestStellarAdapter();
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
    const baseDidit = createDiditKycClient({});
    const spyDidit: DiditKycClient = {
      ...baseDidit,
      async screenTransaction(input) {
        capturedScreeningInputs.push(input);
        return {
          transactionId: input.transactionId,
          status: 'APPROVED',
          score: 3,
          ruleRuns: [],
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

    const prepStellar = createTestStellarAdapter();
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

  test('localizes onboarding, approval, error, legal pages, and receipts across 32 locales with Arabic RTL and BiDi isolation', async () => {
    const store = createMemoryHarnessStore();
    const sentReceipts: Array<{ to: string; body: string }> = [];
    const prepAdapter = createTestStellarAdapter();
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
          messageId: `wamid.i18n.${sentReceipts.length}`,
          responseBody: { messages: [{ id: `wamid.i18n.${sentReceipts.length}` }] },
        };
      },
    });

    const createOnbRes = await app.request('/v1/onboarding/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_i18n_ko',
        workspaceId: DEMO_WORKSPACE_ID,
        whatsappUserId: '821012345678',
        displayName: 'Minjun',
        locale: 'ko',
      }),
    });
    expect(createOnbRes.status).toBe(201);
    const onb = (await createOnbRes.json()) as { sessionId: string; token: string };

    const koOnbPageRes = await app.request(
      `/onboard/${onb.sessionId}?token=${encodeURIComponent(onb.token)}`
    );
    expect(koOnbPageRes.status).toBe(200);
    const koOnbHtml = await koOnbPageRes.text();
    expect(koOnbHtml).toContain('<html lang="ko" dir="ltr">');
    expect(koOnbHtml).toContain('Pasillo · 계정 만들기');
    expect(() => assertFiatCustomerCopy(stripTagsAndAssets(koOnbHtml))).not.toThrow();

    const arOnbPageRes = await app.request(
      `/onboard/${onb.sessionId}?token=${encodeURIComponent(onb.token)}&lang=ar`
    );
    expect(arOnbPageRes.status).toBe(200);
    const arOnbHtml = await arOnbPageRes.text();
    expect(arOnbHtml).toContain('<html lang="ar" dir="rtl">');
    expect(arOnbHtml).toContain(
      '[dir="rtl"] * { letter-spacing: 0 !important; text-transform: none !important; }'
    );
    expect(() => assertFiatCustomerCopy(stripTagsAndAssets(arOnbHtml))).not.toThrow();

    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );

    const completeRes = await app.request(`/v1/onboarding/${onb.sessionId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: onb.token,
        passkey: {
          credentialId: 'cred_minjun_ko',
          publicKeySpkiBase64Url: spki,
          rpId: 'approve.pasillo.app',
        },
      }),
    });
    expect(completeRes.status).toBe(200);
    const { wallet } = (await completeRes.json()) as {
      wallet: { stellarAddress: string; locale: string | null };
    };
    expect(wallet.locale).toBe('ko-KR');
    expect(sentReceipts[0]?.body).toContain('Minjun');
    expect(sentReceipts[0]?.body).toContain('Pasillo 계정이 활성화되었습니다');

    const intent: CanonicalTransferIntent = {
      intentId: 'wint_i18n_transfer_1',
      customerId: 'cust_i18n_ko',
      lane: 'customer_self_custody',
      actionKind: 'fiat_remittance_payout',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: wallet.stellarAddress,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      beneficiaryId: 'ben_i18n',
      amountMinor: '500000000',
      feeMinor: '8000000',
      displayCurrency: 'USD',
      displayAmountCents: 5_000,
      displayFeeCents: 80,
      nonce: 'i18n_nonce_1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    };
    const prepared = await prepAdapter.prepareTransaction({
      account: {
        accountId: 'swa_i18n',
        customerId: 'cust_i18n_ko',
        lane: 'customer_self_custody',
        family: 'stellar',
        network: 'stellar-testnet',
        address: wallet.stellarAddress,
        contractVersion: 'oz-stellar-accounts@0.8.0',
        codeHashOrWasmHash: STELLAR_PINNED_CONTRACTS.accountWasmHashV080,
        primaryPasskeyId: 'cred_minjun_ko',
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
        customerId: 'cust_i18n_ko',
        recipientDisplayName: 'Maria',
        bankDisplayName: 'MoneyGram Access',
        destinationCity: 'Quito',
        prepared,
        simulation,
      }),
    });
    expect(stageRes.status).toBe(201);
    const staged = (await stageRes.json()) as { intentId: string; token: string };

    const walletFallbackRes = await app.request(
      `/approve/${staged.intentId}?token=${encodeURIComponent(staged.token)}`
    );
    expect(walletFallbackRes.status).toBe(200);
    const koHtml = await walletFallbackRes.text();
    expect(koHtml).toContain('<html lang="ko" dir="ltr">');
    expect(koHtml).toContain('송금 승인');
    expect(koHtml).toContain('<span dir="ltr">$50.00 USD</span>');
    expect(() => assertFiatCustomerCopy(stripTagsAndAssets(koHtml))).not.toThrow();

    const arRes = await app.request(
      `/approve/${staged.intentId}?token=${encodeURIComponent(staged.token)}&lang=ar`
    );
    expect(arRes.status).toBe(200);
    const arHtml = await arRes.text();
    expect(arHtml).toContain('<html lang="ar" dir="rtl">');
    expect(arHtml).toContain('.row strong { font-weight:600; text-align:end; }');
    expect(arHtml).toContain(
      '[dir="rtl"] * { letter-spacing: 0 !important; text-transform: none !important; }'
    );
    expect(arHtml).toContain('<span dir="ltr">$50.00 USD</span>');
    expect(() => assertFiatCustomerCopy(stripTagsAndAssets(arHtml))).not.toThrow();
    const arScript = arHtml.match(/<script>([\s\S]*?)<\/script>/)?.[1];
    expect(arScript).toBeDefined();
    expect(() => new Function(arScript ?? '')).not.toThrow();

    const ptRes = await app.request(
      `/approve/${staged.intentId}?token=${encodeURIComponent(staged.token)}&lang=pt`
    );
    expect(ptRes.status).toBe(200);
    const ptHtml = await ptRes.text();
    expect(ptHtml).toContain('<html lang="pt" dir="ltr">');
    expect(ptHtml).toContain('Confirmar transferência');
    expect(ptHtml).toContain('Você envia');

    const missingArRes = await app.request('/approve/wint_missing_404?lang=ar');
    expect(missingArRes.status).toBe(404);
    const missingArHtml = await missingArRes.text();
    expect(missingArHtml).toContain('<html lang="ar" dir="rtl">');

    const missingDefaultRes = await app.request('/approve/wint_missing_404');
    expect(missingDefaultRes.status).toBe(404);
    expect(await missingDefaultRes.text()).toContain('Enlace no encontrado');

    const acceptLangHeaderRes = await app.request('/approve/wint_missing_404', {
      headers: { 'accept-language': 'pt-BR,pt;q=0.9,en;q=0.8' },
    });
    expect(acceptLangHeaderRes.status).toBe(404);
    const acceptLangHtml = await acceptLangHeaderRes.text();
    expect(acceptLangHtml).toContain('<html lang="pt" dir="ltr">');
    expect(acceptLangHtml).toContain('Link não encontrado');

    const sessionLocaleIntent: CanonicalTransferIntent = {
      ...intent,
      intentId: 'wint_i18n_session_pt',
      nonce: 'i18n_nonce_pt_2',
    };
    const sessionLocalePrepared = await prepAdapter.prepareTransaction({
      account: {
        accountId: 'swa_i18n',
        customerId: 'cust_i18n_ko',
        lane: 'customer_self_custody',
        family: 'stellar',
        network: 'stellar-testnet',
        address: wallet.stellarAddress,
        contractVersion: 'oz-stellar-accounts@0.8.0',
        codeHashOrWasmHash: STELLAR_PINNED_CONTRACTS.accountWasmHashV080,
        primaryPasskeyId: 'cred_minjun_ko',
        recoveryGuardianIds: [],
        deployed: true,
        createdAt: new Date().toISOString(),
      },
      intent: sessionLocaleIntent,
    });
    const sessionLocaleSim = await prepAdapter.simulateTransaction({
      prepared: sessionLocalePrepared,
    });
    const sessionLocaleStageRes = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_i18n_ko',
        locale: 'pt-BR',
        recipientDisplayName: 'Maria',
        bankDisplayName: 'MoneyGram Access',
        destinationCity: 'Quito',
        prepared: sessionLocalePrepared,
        simulation: sessionLocaleSim,
      }),
    });
    expect(sessionLocaleStageRes.status).toBe(201);
    const stagedSessionLocale = (await sessionLocaleStageRes.json()) as {
      intentId: string;
      token: string;
    };
    const sessionPriorityRes = await app.request(
      `/approve/${stagedSessionLocale.intentId}?token=${encodeURIComponent(stagedSessionLocale.token)}`,
      { headers: { 'accept-language': 'fr-FR' } }
    );
    expect(sessionPriorityRes.status).toBe(200);
    const sessionPriorityHtml = await sessionPriorityRes.text();
    expect(sessionPriorityHtml).toContain('<html lang="pt" dir="ltr">');
    expect(sessionPriorityHtml).toContain('Confirmar transferência');

    const arPrivacyRes = await app.request('/privacy?lang=ar');
    expect(arPrivacyRes.status).toBe(200);
    const arPrivacyHtml = await arPrivacyRes.text();
    expect(arPrivacyHtml).toContain('<html lang="ar" dir="rtl">');
    expect(arPrivacyHtml).toContain('الخصوصية');
    expect(arPrivacyHtml).toContain('/terms?lang=ar');

    const koTermsRes = await app.request('/terms?lang=ko');
    expect(koTermsRes.status).toBe(200);
    const koTermsHtml = await koTermsRes.text();
    expect(koTermsHtml).toContain('<html lang="ko" dir="ltr">');
    expect(koTermsHtml).toContain('Pasillo 서비스 이용약관');
    expect(koTermsHtml).toContain('이용약관');

    const ptDeletionRes = await app.request('/data-deletion?lang=pt');
    expect(ptDeletionRes.status).toBe(200);
    const ptDeletionHtml = await ptDeletionRes.text();
    expect(ptDeletionHtml).toContain('<html lang="pt" dir="ltr">');
    expect(ptDeletionHtml).toContain('Instruções de Exclusão de Dados do Pasillo');
  });

  test('renders pre-sign Stellar Raven and personal security risk warnings above the Face ID button with raw addresses masked', async () => {
    const store = createMemoryHarnessStore();
    const prepAdapter = createTestStellarAdapter();
    const ravenFetchMock = (async (_input: string | URL | Request, init?: RequestInit) => {
      const parsedBody = JSON.parse(String(init?.body ?? '{}')) as {
        id?: number;
        method?: string;
      };
      if (parsedBody.method === 'initialize') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: parsedBody.id ?? 1,
            result: { protocolVersion: '2025-03-26', capabilities: {} },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (parsedBody.method === 'notifications/initialized') {
        return new Response('', { status: 200 });
      }
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: parsedBody.id ?? 2,
          result: {
            content: [
              {
                type: 'text',
                text: 'Advisory: phishing drainer reported on counterparty contract.',
              },
            ],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }) as typeof fetch;

    const app = createWalletApprovalApp({
      store,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      fetchImpl: ravenFetchMock,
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
        customerId: 'cust_risk_1',
        locale: 'en',
        passkey: {
          credentialId: 'cred_risk_1',
          publicKeySpkiBase64Url: spki,
          rpId: 'approve.pasillo.app',
        },
      }),
    });
    expect(regRes.status).toBe(201);
    const { account } = (await regRes.json()) as {
      account: { address: string; codeHashOrWasmHash: string };
    };

    const intent: CanonicalTransferIntent = {
      intentId: 'wint_risk_warn_1',
      customerId: 'cust_risk_1',
      lane: 'customer_self_custody',
      actionKind: 'fiat_remittance_payout',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: account.address,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      beneficiaryId: 'ben_unfamiliar',
      amountMinor: '3000000000',
      feeMinor: '8000000',
      displayCurrency: 'USD',
      displayAmountCents: 30_000,
      displayFeeCents: 80,
      nonce: 'risk_nonce_1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    };
    const prepared = await prepAdapter.prepareTransaction({
      account: {
        accountId: 'swa_risk',
        customerId: 'cust_risk_1',
        lane: 'customer_self_custody',
        family: 'stellar',
        network: 'stellar-testnet',
        address: account.address,
        contractVersion: 'oz-stellar-accounts@0.8.0',
        codeHashOrWasmHash: account.codeHashOrWasmHash,
        primaryPasskeyId: 'cred_risk_1',
        recoveryGuardianIds: [],
        deployed: true,
        createdAt: new Date().toISOString(),
      },
      intent,
    });
    const simulation = await prepAdapter.simulateTransaction({ prepared });

    const stageReq = new Request('http://localhost/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_risk_1',
        recipientDisplayName: 'Nuevo Proveedor',
        bankDisplayName: 'Stellar SEP-24 Anchor',
        destinationCity: 'Quito',
        locale: 'en',
        riskLevel: 'high',
        riskWarnings: [
          `Unfamiliar destination ${STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer} and contract ${account.address} with 0x1111222233334444555566667777888899990000 for USDC Soroban transfer`,
        ],
        prepared,
        simulation,
      }),
    });
    const stageRes = await app.fetch(stageReq, {
      STELLAR_RAVEN_OAUTH_TOKEN: 'raven_test_oauth_token',
      STELLAR_RAVEN_MCP_URL: 'https://raven.test.local/mcp',
    });
    expect(stageRes.status).toBe(201);
    const staged = (await stageRes.json()) as {
      intentId: string;
      token: string;
      riskLevel: string;
      riskWarnings: string[];
    };
    expect(staged.riskLevel).toBe('high');
    expect(staged.riskWarnings.length).toBeGreaterThanOrEqual(2);
    expect(staged.riskWarnings.some((w) => w.includes('security advisory matched'))).toBe(true);

    const prepRes = await app.request(
      `/v1/approvals/${staged.intentId}/prepare?token=${encodeURIComponent(staged.token)}`
    );
    expect(prepRes.status).toBe(200);
    const prepJson = (await prepRes.json()) as { riskLevel: string; riskWarnings: string[] };
    expect(prepJson.riskLevel).toBe('high');
    expect(prepJson.riskWarnings.length).toBeGreaterThanOrEqual(2);

    const htmlRes = await app.request(
      `/approve/${staged.intentId}?token=${encodeURIComponent(staged.token)}`
    );
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).toContain('<html lang="en" dir="ltr">');
    expect(html).toContain('id="risk-warning-box"');
    expect(html).toContain('risk-high');
    expect(html).toContain('Security check');
    expect(html).toContain('Review these warnings before signing with Face ID:');
    expect(html.indexOf('id="risk-warning-box"')).toBeLessThan(html.indexOf('id="approve-btn"'));
    expect(html).not.toContain(STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer);
    expect(html).not.toContain(account.address);
    expect(html).not.toContain('0x1111222233334444555566667777888899990000');
    expect(html).not.toContain('USDC');
    expect(() => assertFiatCustomerCopy(stripTagsAndAssets(html))).not.toThrow();
  });

  test('executes Face ID ceremonies and persists policy_update, guardian_update, yield_deposit, and yield_withdraw', async () => {
    const store = createMemoryHarnessStore();
    const sentReceipts: Array<{ to: string; body: string }> = [];
    const prepAdapter = createTestStellarAdapter();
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
          messageId: `wamid.native.${sentReceipts.length}`,
          responseBody: { messages: [{ id: `wamid.native.${sentReceipts.length}` }] },
        };
      },
    });

    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );
    const passkey = {
      credentialId: 'cred_native_ops',
      publicKeySpkiBase64Url: spki,
      rpId: 'approve.pasillo.app',
      counter: 0,
      createdAt: new Date().toISOString(),
    };

    const regRes = await app.request('/v1/accounts/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_native_ops',
        whatsappUserId: '593991234000',
        displayName: 'Diego',
        locale: 'en',
        passkey,
      }),
    });
    expect(regRes.status).toBe(201);
    const { account } = (await regRes.json()) as {
      account: {
        accountId: string;
        address: string;
        codeHashOrWasmHash: string;
        network: 'stellar-testnet';
      };
    };
    const walletAccount = {
      accountId: account.accountId,
      customerId: 'cust_native_ops',
      lane: 'customer_self_custody' as const,
      family: 'stellar' as const,
      network: 'stellar-testnet' as const,
      address: account.address,
      contractVersion: 'oz-stellar-accounts@0.8.0',
      codeHashOrWasmHash: account.codeHashOrWasmHash,
      primaryPasskeyId: passkey.credentialId,
      recoveryGuardianIds: [] as readonly string[],
      deployed: true,
      createdAt: passkey.createdAt,
    };
    await prepAdapter.hydratePasskey(account.address, passkey);

    const policyStep = await prepAdapter.prepareSpendingLimitRule({
      account: walletAccount,
      spendingLimitStroops: '5000000000',
      periodLedgers: 17_280,
      nonce: 'policy_rule_1',
    });
    const policyIntent: CanonicalTransferIntent = {
      intentId: 'wint_policy_update_1',
      customerId: 'cust_native_ops',
      lane: 'customer_self_custody',
      actionKind: 'update_spending_policy',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: account.address,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: account.address,
      beneficiaryId: 'self_policy',
      amountMinor: '5000000000',
      feeMinor: '0',
      displayCurrency: 'USD',
      displayAmountCents: 50_000,
      displayFeeCents: 0,
      nonce: 'policy_intent_nonce_1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    };
    const policyIntentHash = await computeIntentHash(policyIntent);
    const policyStageRes = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_native_ops',
        channelThreadId: '593991234000',
        sessionKind: 'policy_update',
        locale: 'en',
        recipientDisplayName: 'Daily spending limit',
        bankDisplayName: 'Pasillo Account',
        destinationCity: 'Account security',
        prepared: {
          intent: policyIntent,
          intentHash: policyIntentHash,
          unsignedPayload: JSON.stringify(policyStep),
          payloadEncoding: 'soroban-auth-xdr',
          sponsorMode: 'oz-channels',
        },
        simulation: {
          ok: true,
          intentHash: policyIntentHash,
          estimatedFeeStroopsOrWei: '150000',
          sponsorAbsorbsGas: true,
          expectedBalanceDeltaMinor: '0',
          warnings: [],
          simulatedAt: new Date().toISOString(),
        },
        steps: [policyStep],
        actionMetadata: {
          dailyLimitCents: 50_000,
          singleTxLimitCents: 20_000,
          currency: 'USD',
        },
      }),
    });
    expect(policyStageRes.status).toBe(201);
    const stagedPolicy = (await policyStageRes.json()) as { intentId: string; token: string };

    const policyHtmlRes = await app.request(
      `/approve/${stagedPolicy.intentId}?token=${encodeURIComponent(stagedPolicy.token)}`
    );
    expect(policyHtmlRes.status).toBe(200);
    const policyHtml = await policyHtmlRes.text();
    expect(policyHtml).toContain('Confirm spending limit');
    expect(policyHtml).toContain('$500.00 USD');
    expect(() => assertFiatCustomerCopy(stripTagsAndAssets(policyHtml))).not.toThrow();

    const policyPrepRes = await app.request(
      `/v1/approvals/${stagedPolicy.intentId}/prepare?token=${encodeURIComponent(stagedPolicy.token)}`
    );
    const policyPrep = (await policyPrepRes.json()) as {
      steps: Array<{ kind: string; challengeBase64Url: string }>;
    };
    expect(policyPrep.steps[0]?.kind).toBe('add_spending_limit_rule');

    const policySig = await signPasskeyAssertion({
      privateKey: kp.privateKey,
      challenge: policyPrep.steps[0]!.challengeBase64Url,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 1,
      format: 'der',
    });
    const policyAuthRes = await app.request(`/v1/approvals/${stagedPolicy.intentId}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: stagedPolicy.token,
        customerId: 'cust_native_ops',
        decision: 'approved',
        passkeyProof: { credentialId: passkey.credentialId, ...policySig },
      }),
    });
    expect(policyAuthRes.status).toBe(200);
    const policyAuthJson = (await policyAuthRes.json()) as {
      ok: boolean;
      onchainPolicy: { dailyLimitCents: number; singleTxLimitCents: number; txHash: string };
      stepSubmissions: Array<{ kind: string; status: string }>;
    };
    expect(policyAuthJson.ok).toBe(true);
    expect(policyAuthJson.stepSubmissions[0]?.kind).toBe('add_spending_limit_rule');
    expect(policyAuthJson.onchainPolicy.dailyLimitCents).toBe(50_000);
    expect(policyAuthJson.onchainPolicy.singleTxLimitCents).toBe(20_000);
    const walletAfterPolicy = await store.getCustomerWallet('cust_native_ops');
    expect(walletAfterPolicy?.onchainPolicy['dailyLimitCents']).toBe(50_000);
    expect(sentReceipts[0]?.body).toContain('$500.00 USD');

    const guardianStep = await prepAdapter.prepareGuardianRule({
      account: walletAccount,
      guardianSigners: [
        {
          kind: 'delegated',
          address: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
        },
      ],
      threshold: 1,
      remainingDefaultAdminRules: 1,
      remainingActiveAdminSigners: 1,
      nonce: 'guardian_rule_1',
    });
    const guardianIntent: CanonicalTransferIntent = {
      intentId: 'wint_guardian_update_1',
      customerId: 'cust_native_ops',
      lane: 'customer_self_custody',
      actionKind: 'manage_signers',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: account.address,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      beneficiaryId: 'guardian_ana',
      amountMinor: '0',
      feeMinor: '0',
      displayCurrency: 'USD',
      displayAmountCents: 0,
      displayFeeCents: 0,
      nonce: 'guardian_intent_nonce_1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    };
    const guardianIntentHash = await computeIntentHash(guardianIntent);
    const guardianStageRes = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_native_ops',
        sessionKind: 'guardian_update',
        locale: 'en',
        recipientDisplayName: 'Hermana Ana',
        bankDisplayName: 'Recovery Guardian',
        destinationCity: 'Account security',
        prepared: {
          intent: guardianIntent,
          intentHash: guardianIntentHash,
          unsignedPayload: JSON.stringify(guardianStep),
          payloadEncoding: 'soroban-auth-xdr',
          sponsorMode: 'oz-channels',
        },
        simulation: {
          ok: true,
          intentHash: guardianIntentHash,
          estimatedFeeStroopsOrWei: '150000',
          sponsorAbsorbsGas: true,
          expectedBalanceDeltaMinor: '0',
          warnings: [],
          simulatedAt: new Date().toISOString(),
        },
        steps: [guardianStep],
        actionMetadata: {
          guardianLabel: 'Hermana Ana',
          guardianWaId: '593990001122',
          signerKey: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
          threshold: 1,
        },
      }),
    });
    expect(guardianStageRes.status).toBe(201);
    const stagedGuardian = (await guardianStageRes.json()) as { intentId: string; token: string };

    const guardianHtmlRes = await app.request(
      `/approve/${stagedGuardian.intentId}?token=${encodeURIComponent(stagedGuardian.token)}`
    );
    expect(guardianHtmlRes.status).toBe(200);
    const guardianHtml = await guardianHtmlRes.text();
    expect(guardianHtml).toContain('Confirm recovery guardian');
    expect(guardianHtml).toContain('Hermana Ana');
    expect(guardianHtml).not.toContain(STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer);
    expect(() => assertFiatCustomerCopy(stripTagsAndAssets(guardianHtml))).not.toThrow();

    const guardianPrepRes = await app.request(
      `/v1/approvals/${stagedGuardian.intentId}/prepare?token=${encodeURIComponent(stagedGuardian.token)}`
    );
    const guardianPrep = (await guardianPrepRes.json()) as {
      steps: Array<{ kind: string; challengeBase64Url: string }>;
    };
    expect(guardianPrep.steps[0]?.kind).toBe('add_guardian_rule');

    const guardianSig = await signPasskeyAssertion({
      privateKey: kp.privateKey,
      challenge: guardianPrep.steps[0]!.challengeBase64Url,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 2,
      format: 'der',
    });
    const guardianAuthRes = await app.request(
      `/v1/approvals/${stagedGuardian.intentId}/authorize`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          token: stagedGuardian.token,
          customerId: 'cust_native_ops',
          decision: 'approved',
          passkeyProof: { credentialId: passkey.credentialId, ...guardianSig },
        }),
      }
    );
    expect(guardianAuthRes.status).toBe(200);
    const guardians = await store.listWalletGuardians('cust_native_ops');
    expect(guardians).toHaveLength(1);
    expect(guardians[0]?.guardianLabel).toBe('Hermana Ana');
    expect(guardians[0]?.status).toBe('active');
    expect(guardians[0]?.signerKey).toBe(STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer);

    const vault = listStellarYieldVaults('stellar-testnet')[0]!;
    const depositStep = await prepAdapter.prepareYieldVaultStep({
      account: walletAccount,
      vaultAddress: vault.contractId,
      action: 'deposit',
      amountStroops: '1000000000',
      nonce: 'yield_dep_1',
    });
    const depositIntent: CanonicalTransferIntent = {
      intentId: 'wint_yield_dep_1',
      customerId: 'cust_native_ops',
      lane: 'customer_self_custody',
      actionKind: 'yield_deposit',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: account.address,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: vault.contractId,
      beneficiaryId: 'vault_savings',
      amountMinor: '1000000000',
      feeMinor: '0',
      displayCurrency: 'USD',
      displayAmountCents: 10_000,
      displayFeeCents: 0,
      nonce: 'yield_dep_nonce_1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    };
    const depositHash = await computeIntentHash(depositIntent);
    const depStageRes = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_native_ops',
        sessionKind: 'yield_deposit',
        locale: 'es',
        recipientDisplayName: 'Bóveda de Ahorro',
        bankDisplayName: 'Ahorro Pasillo',
        destinationCity: 'Rendimiento',
        prepared: {
          intent: depositIntent,
          intentHash: depositHash,
          unsignedPayload: JSON.stringify(depositStep),
          payloadEncoding: 'soroban-auth-xdr',
          sponsorMode: 'oz-channels',
        },
        simulation: {
          ok: true,
          intentHash: depositHash,
          estimatedFeeStroopsOrWei: '150000',
          sponsorAbsorbsGas: true,
          expectedBalanceDeltaMinor: '-1000000000',
          warnings: [],
          simulatedAt: new Date().toISOString(),
        },
        steps: [depositStep],
        actionMetadata: {
          vaultAddress: vault.contractId,
          protocol: vault.protocol,
          vaultName: 'Bóveda de Ahorro',
          assetCode: 'USDC',
          amountCents: 10_000,
          apyBps: 520,
        },
      }),
    });
    expect(depStageRes.status).toBe(201);
    const stagedDep = (await depStageRes.json()) as { intentId: string; token: string };

    const depHtmlRes = await app.request(
      `/approve/${stagedDep.intentId}?token=${encodeURIComponent(stagedDep.token)}`
    );
    expect(depHtmlRes.status).toBe(200);
    const depHtml = await depHtmlRes.text();
    expect(depHtml).toContain('Confirmar depósito de ahorro');
    expect(depHtml).toContain('$100.00 USD');
    expect(depHtml).toContain('5.20%');
    expect(() => assertFiatCustomerCopy(stripTagsAndAssets(depHtml))).not.toThrow();

    const depPrepRes = await app.request(
      `/v1/approvals/${stagedDep.intentId}/prepare?token=${encodeURIComponent(stagedDep.token)}`
    );
    const depPrep = (await depPrepRes.json()) as {
      steps: Array<{ kind: string; challengeBase64Url: string }>;
    };
    const depSig = await signPasskeyAssertion({
      privateKey: kp.privateKey,
      challenge: depPrep.steps[0]!.challengeBase64Url,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 3,
      format: 'der',
    });
    const depAuthRes = await app.request(`/v1/approvals/${stagedDep.intentId}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: stagedDep.token,
        customerId: 'cust_native_ops',
        decision: 'approved',
        passkeyProof: { credentialId: passkey.credentialId, ...depSig },
      }),
    });
    expect(depAuthRes.status).toBe(200);
    const positionsAfterDep = await store.listYieldPositions('cust_native_ops');
    expect(positionsAfterDep).toHaveLength(1);
    expect(positionsAfterDep[0]?.principalUnits).toBe('1000000000');
    expect(positionsAfterDep[0]?.usdEquivalentCents).toBe(10_000);
    expect(positionsAfterDep[0]?.apyBps).toBe(520);

    const withdrawStep = await prepAdapter.prepareYieldVaultStep({
      account: walletAccount,
      vaultAddress: vault.contractId,
      action: 'withdraw',
      amountStroops: '400000000',
      nonce: 'yield_wdr_1',
    });
    const withdrawIntent: CanonicalTransferIntent = {
      ...depositIntent,
      intentId: 'wint_yield_wdr_1',
      actionKind: 'yield_withdraw',
      amountMinor: '400000000',
      displayAmountCents: 4_000,
      nonce: 'yield_wdr_nonce_1',
    };
    const withdrawHash = await computeIntentHash(withdrawIntent);
    const wdrStageRes = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_native_ops',
        sessionKind: 'yield_withdraw',
        recipientDisplayName: 'Bóveda de Ahorro',
        bankDisplayName: 'Ahorro Pasillo',
        destinationCity: 'Rendimiento',
        prepared: {
          intent: withdrawIntent,
          intentHash: withdrawHash,
          unsignedPayload: JSON.stringify(withdrawStep),
          payloadEncoding: 'soroban-auth-xdr',
          sponsorMode: 'oz-channels',
        },
        simulation: {
          ok: true,
          intentHash: withdrawHash,
          estimatedFeeStroopsOrWei: '150000',
          sponsorAbsorbsGas: true,
          expectedBalanceDeltaMinor: '400000000',
          warnings: [],
          simulatedAt: new Date().toISOString(),
        },
        steps: [withdrawStep],
        actionMetadata: {
          vaultAddress: vault.contractId,
          protocol: vault.protocol,
          amountCents: 4_000,
        },
      }),
    });
    expect(wdrStageRes.status).toBe(201);
    const stagedWdr = (await wdrStageRes.json()) as { intentId: string; token: string };
    const wdrPrepRes = await app.request(
      `/v1/approvals/${stagedWdr.intentId}/prepare?token=${encodeURIComponent(stagedWdr.token)}`
    );
    const wdrPrep = (await wdrPrepRes.json()) as {
      steps: Array<{ challengeBase64Url: string }>;
    };
    const wdrSig = await signPasskeyAssertion({
      privateKey: kp.privateKey,
      challenge: wdrPrep.steps[0]!.challengeBase64Url,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 4,
      format: 'der',
    });
    const wdrAuthRes = await app.request(`/v1/approvals/${stagedWdr.intentId}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: stagedWdr.token,
        customerId: 'cust_native_ops',
        decision: 'approved',
        passkeyProof: { credentialId: passkey.credentialId, ...wdrSig },
      }),
    });
    expect(wdrAuthRes.status).toBe(200);
    const positionsAfterWdr = await store.listYieldPositions('cust_native_ops');
    expect(positionsAfterWdr[0]?.principalUnits).toBe('600000000');
    expect(positionsAfterWdr[0]?.usdEquivalentCents).toBe(6_000);
  });

  test('executes claimable_link and anchor_cashout ceremonies and serves localized /claim/:claimId, /v1/claims/:claimId/redeem, and /pay/:requestId', async () => {
    const store = createMemoryHarnessStore();
    const rampCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const app = createWalletApprovalApp({
      store,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      rampService: {
        async fetch(input, init) {
          const req = input instanceof Request ? input : new Request(input, init);
          const body = (await req.json()) as Record<string, unknown>;
          rampCalls.push({ url: req.url, body });
          return new Response(
            JSON.stringify({
              ok: true,
              session: {
                id: 'anc_sep24_1',
                customerId: body['customerId'],
                workspaceId: body['workspaceId'],
                anchorDomain: body['anchorDomain'],
                kind: 'withdraw',
                externalTxId: 'ext_sep24_tx_1',
                interactiveUrl: 'https://testanchor.stellar.org/sep24/interactive?tx=1',
                assetCode: 'USD',
                amountCents: 7_500,
                status: 'interactive_ready',
                expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
              },
            }),
            { status: 201, headers: { 'content-type': 'application/json' } }
          );
        },
      },
    });

    const senderKp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const senderSpki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', senderKp.publicKey))
    );
    const senderReg = await app.request('/v1/accounts/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_link_sender',
        displayName: 'Valentina',
        locale: 'es',
        passkey: {
          credentialId: 'cred_link_sender',
          publicKeySpkiBase64Url: senderSpki,
          rpId: 'approve.pasillo.app',
        },
      }),
    });
    expect(senderReg.status).toBe(201);
    const { account: senderAccount } = (await senderReg.json()) as {
      account: { address: string };
    };

    const claimIntent: CanonicalTransferIntent = {
      intentId: 'wint_claimable_1',
      customerId: 'cust_link_sender',
      lane: 'customer_self_custody',
      actionKind: 'claimable_payment_link',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: senderAccount.address,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      beneficiaryId: 'claim_gift',
      amountMinor: '250000000',
      feeMinor: '0',
      displayCurrency: 'USD',
      displayAmountCents: 2_500,
      displayFeeCents: 0,
      nonce: 'claim_nonce_1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    };
    const claimHash = await computeIntentHash(claimIntent);
    const claimStageRes = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_link_sender',
        sessionKind: 'claimable_link',
        recipientDisplayName: 'Regalo para Camila',
        bankDisplayName: 'Enlace Pasillo',
        destinationCity: 'Cobro directo',
        prepared: {
          intent: claimIntent,
          intentHash: claimHash,
          unsignedPayload: JSON.stringify({ kind: 'claimable_link' }),
          payloadEncoding: 'soroban-auth-xdr',
          sponsorMode: 'oz-channels',
        },
        simulation: {
          ok: true,
          intentHash: claimHash,
          estimatedFeeStroopsOrWei: '100000',
          sponsorAbsorbsGas: true,
          expectedBalanceDeltaMinor: '-250000000',
          warnings: [],
          simulatedAt: new Date().toISOString(),
        },
        actionMetadata: {
          claimCode: 'secret_claim_code_42',
          recipientHint: 'Feliz cumple',
          amountCents: 2_500,
          currency: 'USD',
        },
      }),
    });
    expect(claimStageRes.status).toBe(201);
    const stagedClaim = (await claimStageRes.json()) as { intentId: string; token: string };

    const claimApproveHtmlRes = await app.request(
      `/approve/${stagedClaim.intentId}?token=${encodeURIComponent(stagedClaim.token)}`
    );
    expect(claimApproveHtmlRes.status).toBe(200);
    const claimApproveHtml = await claimApproveHtmlRes.text();
    expect(claimApproveHtml).toContain('Confirmar enlace de pago');
    expect(claimApproveHtml).toContain('$25.00 USD');
    expect(() => assertFiatCustomerCopy(stripTagsAndAssets(claimApproveHtml))).not.toThrow();

    const claimPrepRes = await app.request(
      `/v1/approvals/${stagedClaim.intentId}/prepare?token=${encodeURIComponent(stagedClaim.token)}`
    );
    const claimPrep = (await claimPrepRes.json()) as { webAuthnChallenge: string };
    const claimSig = await signPasskeyAssertion({
      privateKey: senderKp.privateKey,
      challenge: claimPrep.webAuthnChallenge,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 1,
      format: 'der',
    });
    const claimAuthRes = await app.request(`/v1/approvals/${stagedClaim.intentId}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: stagedClaim.token,
        customerId: 'cust_link_sender',
        decision: 'approved',
        passkeyProof: { credentialId: 'cred_link_sender', ...claimSig },
      }),
    });
    expect(claimAuthRes.status).toBe(200);
    const claimAuthJson = (await claimAuthRes.json()) as {
      ok: boolean;
      claimableLink: { id: string; status: string };
      claimUrl: string;
    };
    expect(claimAuthJson.ok).toBe(true);
    expect(claimAuthJson.claimableLink.status).toBe('funded');
    expect(claimAuthJson.claimUrl).toContain(
      `/claim/${claimAuthJson.claimableLink.id}?code=secret_claim_code_42`
    );

    const wrongCodePageRes = await app.request(
      `/claim/${claimAuthJson.claimableLink.id}?code=wrong_code`
    );
    expect(wrongCodePageRes.status).toBe(401);

    const arClaimPageRes = await app.request(
      `/claim/${claimAuthJson.claimableLink.id}?code=secret_claim_code_42&lang=ar`
    );
    expect(arClaimPageRes.status).toBe(200);
    expect(arClaimPageRes.headers.get('x-frame-options')).toBe('DENY');
    expect(arClaimPageRes.headers.get('content-security-policy')).toContain(
      "frame-ancestors 'none'"
    );
    const arClaimHtml = await arClaimPageRes.text();
    expect(arClaimHtml).toContain('<html lang="ar" dir="rtl">');
    expect(arClaimHtml).toContain('<span dir="ltr">$25.00 USD</span>');
    expect(arClaimHtml).toContain('Valentina');
    expect(() => assertFiatCustomerCopy(stripTagsAndAssets(arClaimHtml))).not.toThrow();
    const claimScript = arClaimHtml.match(/<script>([\s\S]*?)<\/script>/)?.[1];
    expect(claimScript).toBeDefined();
    expect(() => new Function(claimScript ?? '')).not.toThrow();

    const unonboardedRedeemRes = await app.request(
      `/v1/claims/${claimAuthJson.claimableLink.id}/redeem`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          customerId: 'cust_not_onboarded',
          code: 'secret_claim_code_42',
        }),
      }
    );
    expect(unonboardedRedeemRes.status).toBe(403);

    const claimantKp = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify']
    );
    const claimantSpki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', claimantKp.publicKey))
    );
    await app.request('/v1/accounts/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_claimant_camila',
        displayName: 'Camila',
        passkey: {
          credentialId: 'cred_camila',
          publicKeySpkiBase64Url: claimantSpki,
          rpId: 'approve.pasillo.app',
        },
      }),
    });

    const badCodeRedeemRes = await app.request(
      `/v1/claims/${claimAuthJson.claimableLink.id}/redeem`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          customerId: 'cust_claimant_camila',
          code: 'bad_code',
        }),
      }
    );
    expect(badCodeRedeemRes.status).toBe(401);

    const redeemRes = await app.request(`/v1/claims/${claimAuthJson.claimableLink.id}/redeem`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_claimant_camila',
        code: 'secret_claim_code_42',
      }),
    });
    expect(redeemRes.status).toBe(200);
    const redeemed = (await redeemRes.json()) as {
      ok: boolean;
      claim: { status: string; claimedByCustomerId: string };
    };
    expect(redeemed.ok).toBe(true);
    expect(redeemed.claim.status).toBe('claimed');
    expect(redeemed.claim.claimedByCustomerId).toBe('cust_claimant_camila');

    const replayRedeemRes = await app.request(
      `/v1/claims/${claimAuthJson.claimableLink.id}/redeem`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          customerId: 'cust_claimant_camila',
          code: 'secret_claim_code_42',
        }),
      }
    );
    expect(replayRedeemRes.status).toBe(409);

    const nonRequestPayRes = await app.request(`/pay/${claimAuthJson.claimableLink.id}`);
    expect(nonRequestPayRes.status).toBe(404);

    const payRequest = await store.saveClaimablePaymentLink({
      id: 'preq_dinner_1',
      workspaceId: DEMO_WORKSPACE_ID,
      senderCustomerId: 'cust_link_sender',
      kind: 'payment_request',
      claimCodeHash: 'pay_req_hash_1',
      recipientHint: 'Cena compartida',
      amountCents: 4_500,
      currency: 'USD',
      status: 'open',
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    const koPayPageRes = await app.request(`/pay/${payRequest.id}?lang=ko`);
    expect(koPayPageRes.status).toBe(200);
    expect(koPayPageRes.headers.get('x-frame-options')).toBe('DENY');
    expect(koPayPageRes.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    const koPayHtml = await koPayPageRes.text();
    expect(koPayHtml).toContain('<html lang="ko" dir="ltr">');
    expect(koPayHtml).toContain('Pasillo · 결제 요청');
    expect(koPayHtml).toContain('<span dir="ltr">$45.00 USD</span>');
    expect(koPayHtml).toContain('Valentina');
    expect(koPayHtml).toContain('Face ID로 결제하기');
    expect(() => assertFiatCustomerCopy(stripTagsAndAssets(koPayHtml))).not.toThrow();

    const anchorIntent: CanonicalTransferIntent = {
      intentId: 'wint_anchor_cashout_1',
      customerId: 'cust_link_sender',
      lane: 'customer_self_custody',
      actionKind: 'anchor_cashout',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: senderAccount.address,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      beneficiaryId: 'anchor_testanchor',
      amountMinor: '750000000',
      feeMinor: '0',
      displayCurrency: 'USD',
      displayAmountCents: 7_500,
      displayFeeCents: 0,
      nonce: 'anchor_nonce_1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    };
    const anchorHash = await computeIntentHash(anchorIntent);
    const anchorStageRes = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_link_sender',
        sessionKind: 'anchor_cashout',
        recipientDisplayName: 'Retiro local',
        bankDisplayName: 'Test Anchor',
        destinationCity: 'Quito',
        prepared: {
          intent: anchorIntent,
          intentHash: anchorHash,
          unsignedPayload: JSON.stringify({ kind: 'anchor_cashout' }),
          payloadEncoding: 'soroban-auth-xdr',
          sponsorMode: 'oz-channels',
        },
        simulation: {
          ok: true,
          intentHash: anchorHash,
          estimatedFeeStroopsOrWei: '100000',
          sponsorAbsorbsGas: true,
          expectedBalanceDeltaMinor: '-750000000',
          warnings: [],
          simulatedAt: new Date().toISOString(),
        },
        actionMetadata: {
          anchorDomain: 'testanchor.stellar.org',
          kind: 'withdraw',
          assetCode: 'USD',
          amountCents: 7_500,
        },
      }),
    });
    expect(anchorStageRes.status).toBe(201);
    const stagedAnchor = (await anchorStageRes.json()) as { intentId: string; token: string };

    const anchorHtmlRes = await app.request(
      `/approve/${stagedAnchor.intentId}?token=${encodeURIComponent(stagedAnchor.token)}`
    );
    expect(anchorHtmlRes.status).toBe(200);
    const anchorHtml = await anchorHtmlRes.text();
    expect(anchorHtml).toContain('Confirmar retiro local');
    expect(anchorHtml).toContain('$75.00 USD');
    expect(() => assertFiatCustomerCopy(stripTagsAndAssets(anchorHtml))).not.toThrow();

    const anchorPrepRes = await app.request(
      `/v1/approvals/${stagedAnchor.intentId}/prepare?token=${encodeURIComponent(stagedAnchor.token)}`
    );
    const anchorPrep = (await anchorPrepRes.json()) as { webAuthnChallenge: string };
    const anchorSig = await signPasskeyAssertion({
      privateKey: senderKp.privateKey,
      challenge: anchorPrep.webAuthnChallenge,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 2,
      format: 'der',
    });
    const anchorAuthRes = await app.request(`/v1/approvals/${stagedAnchor.intentId}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: stagedAnchor.token,
        customerId: 'cust_link_sender',
        decision: 'approved',
        passkeyProof: { credentialId: 'cred_link_sender', ...anchorSig },
      }),
    });
    expect(anchorAuthRes.status).toBe(200);
    const anchorAuthJson = (await anchorAuthRes.json()) as {
      ok: boolean;
      anchorSession: { id: string; status: string; interactiveUrl: string; stellarTxHash: string };
    };
    expect(anchorAuthJson.ok).toBe(true);
    expect(rampCalls).toHaveLength(1);
    expect(rampCalls[0]?.url).toContain('/v1/ramp/anchors/sep24/session');
    expect(anchorAuthJson.anchorSession.id).toBe('anc_sep24_1');
    expect(anchorAuthJson.anchorSession.status).toBe('interactive_ready');
    expect(anchorAuthJson.anchorSession.interactiveUrl).toBe(
      'https://testanchor.stellar.org/sep24/interactive?tx=1'
    );
    const persistedAnchors = await store.listAnchorSessions('cust_link_sender');
    expect(persistedAnchors).toHaveLength(1);
    expect(persistedAnchors[0]?.id).toBe('anc_sep24_1');
    expect(persistedAnchors[0]?.stellarTxHash).toBeTruthy();
  });

  test('persists durable remittance_settlements with PAS-... referenceCode, qualifies referrals, and serves live PNG/SVG receipts', async () => {
    const store = createMemoryHarnessStore();
    const prepAdapter = createTestStellarAdapter();
    const app = createWalletApprovalApp({
      store,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
    });

    const referrer = await store.getOrCreateReferralCode(DEMO_WORKSPACE_ID, 'cust_referrer_1');
    const claimed = await store.claimReferral(referrer.referralCode, 'cust_referred_sender');
    expect(claimed?.status).toBe('claimed');

    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );
    const credId = bytesToBase64Url(new TextEncoder().encode('cred_referred_sender'));
    const regRes = await app.request('/v1/accounts/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_referred_sender',
        workspaceId: DEMO_WORKSPACE_ID,
        displayName: 'Andrés',
        passkey: {
          credentialId: credId,
          publicKeySpkiBase64Url: spki,
          rpId: 'approve.pasillo.app',
        },
      }),
    });
    expect(regRes.status).toBe(201);
    const { account } = (await regRes.json()) as {
      account: { address: string; codeHashOrWasmHash: string };
    };

    const intent: CanonicalTransferIntent = {
      intentId: 'wint_settlement_ref_1',
      customerId: 'cust_referred_sender',
      lane: 'customer_self_custody',
      actionKind: 'fiat_remittance_payout',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: account.address,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      beneficiaryId: 'ben_abuela_ec',
      amountMinor: '2000000000',
      feeMinor: '8000000',
      displayCurrency: 'USD',
      displayAmountCents: 20_000,
      displayFeeCents: 80,
      nonce: 'settlement_ref_nonce_1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    };
    const prepared = await prepAdapter.prepareTransaction({
      account: {
        accountId: 'swa_ref_sender',
        customerId: 'cust_referred_sender',
        lane: 'customer_self_custody',
        family: 'stellar',
        network: 'stellar-testnet',
        address: account.address,
        contractVersion: 'oz-stellar-accounts@0.8.0',
        codeHashOrWasmHash: account.codeHashOrWasmHash,
        primaryPasskeyId: credId,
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
        customerId: 'cust_referred_sender',
        workspaceId: DEMO_WORKSPACE_ID,
        recipientDisplayName: 'Abuela Rosa',
        bankDisplayName: 'MoneyGram Access',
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
        customerId: 'cust_referred_sender',
        decision: 'approved',
        passkeyProof: { credentialId: credId, ...signed },
      }),
    });
    expect(authRes.status).toBe(200);
    const authJson = (await authRes.json()) as {
      ok: boolean;
      referenceCode: string;
      receiptPngUrl: string;
      receiptSvgUrl: string;
      referralCode: string;
      submission: { txHash: string };
      settlement: {
        settlementId: string;
        referenceCode: string;
        walletTxHash: string;
        status: string;
      };
      qualifiedReferral: {
        status: string;
        rewardCents: number;
        qualifyingSettlementId: string;
      };
    };
    expect(authJson.ok).toBe(true);
    expect(authJson.referenceCode).toMatch(/^PAS-[0-9A-F]{8}$/);
    expect(authJson.receiptPngUrl).toBe(`/v1/receipts/${authJson.referenceCode}.png`);
    expect(authJson.receiptSvgUrl).toBe(`/v1/receipts/${authJson.referenceCode}.svg`);
    expect(authJson.referralCode).toMatch(/^FLX-[0-9A-F]{8}$/);
    expect(authJson.settlement.status).toBe('paid');
    expect(authJson.settlement.walletTxHash).toBe(authJson.submission.txHash);
    expect(authJson.qualifiedReferral.status).toBe('qualified');
    expect(authJson.qualifiedReferral.rewardCents).toBe(1000);
    expect(authJson.qualifiedReferral.qualifyingSettlementId).toBe(
      authJson.settlement.settlementId
    );

    const persistedSettlement = await store.getRemittanceSettlementByReference(
      authJson.referenceCode
    );
    expect(persistedSettlement).not.toBeNull();
    expect(persistedSettlement?.status).toBe('paid');
    expect(persistedSettlement?.walletTxHash).toBe(authJson.submission.txHash);
    expect(persistedSettlement?.receiveAmountCents).toBe(19_920);

    const referrerList = await store.listReferralsByReferrer('cust_referrer_1');
    expect(
      referrerList.some((item) => item.status === 'qualified' && item.rewardCents === 1000)
    ).toBe(true);

    const pngRes = await app.request(authJson.receiptPngUrl);
    expect(pngRes.status).toBe(200);
    expect(pngRes.headers.get('content-type')).toBe('image/png');
    expect(pngRes.headers.get('x-frame-options')).toBe('DENY');
    expect(pngRes.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    const pngBytes = new Uint8Array(await pngRes.arrayBuffer());
    expect(Array.from(pngBytes.subarray(0, 8))).toEqual([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);

    const svgRes = await app.request(authJson.receiptSvgUrl);
    expect(svgRes.status).toBe(200);
    expect(svgRes.headers.get('content-type')).toContain('image/svg+xml');
    const svgText = await svgRes.text();
    expect(svgText).toContain('<svg');
    expect(svgText).toContain(authJson.referenceCode);
    expect(svgText).toContain('Abuela Rosa');
    expect(svgText).toContain(authJson.referralCode);

    const missingReceiptRes = await app.request('/v1/receipts/PAS-UNKNOWN99.png');
    expect(missingReceiptRes.status).toBe(404);
    const badExtRes = await app.request(`/v1/receipts/${authJson.referenceCode}.jpg`);
    expect(badExtRes.status).toBe(404);
  });

  test('renders Felix-grade staged choreography, monospace PAS-... reference, receipt download, and WhatsApp referral CTA on /approve and polishes /pay without crypto jargon', async () => {
    const store = createMemoryHarnessStore();
    const prepAdapter = createTestStellarAdapter();
    const app = createWalletApprovalApp({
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
    const credId = bytesToBase64Url(new TextEncoder().encode('cred_felix_ui'));
    const regRes = await app.request('/v1/accounts/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_felix_ui',
        workspaceId: DEMO_WORKSPACE_ID,
        displayName: 'Lucía',
        locale: 'es',
        passkey: {
          credentialId: credId,
          publicKeySpkiBase64Url: spki,
          rpId: 'approve.pasillo.app',
        },
      }),
    });
    expect(regRes.status).toBe(201);
    const { account } = (await regRes.json()) as {
      account: { address: string; codeHashOrWasmHash: string };
    };

    const intent: CanonicalTransferIntent = {
      intentId: 'wint_felix_choreo_1',
      customerId: 'cust_felix_ui',
      lane: 'customer_self_custody',
      actionKind: 'fiat_remittance_payout',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: account.address,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      beneficiaryId: 'ben_mama_felix',
      amountMinor: '1000000000',
      feeMinor: '8000000',
      displayCurrency: 'USD',
      displayAmountCents: 10_000,
      displayFeeCents: 80,
      nonce: 'felix_choreo_nonce_1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    };
    const prepared = await prepAdapter.prepareTransaction({
      account: {
        accountId: 'swa_felix_ui',
        customerId: 'cust_felix_ui',
        lane: 'customer_self_custody',
        family: 'stellar',
        network: 'stellar-testnet',
        address: account.address,
        contractVersion: 'oz-stellar-accounts@0.8.0',
        codeHashOrWasmHash: account.codeHashOrWasmHash,
        primaryPasskeyId: credId,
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
        customerId: 'cust_felix_ui',
        workspaceId: DEMO_WORKSPACE_ID,
        recipientDisplayName: 'Mamá Elena',
        bankDisplayName: 'MoneyGram Access',
        destinationCity: 'Quito, Ecuador',
        prepared,
        simulation,
      }),
    });
    const staged = (await stageRes.json()) as { intentId: string; token: string };

    const htmlRes = await app.request(
      `/approve/${staged.intentId}?token=${encodeURIComponent(staged.token)}`
    );
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get('x-frame-options')).toBe('DENY');
    expect(htmlRes.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    const html = await htmlRes.text();
    expect(html).toContain('Verificando identidad con passkey...');
    expect(html).toContain('Enviando en red segura...');
    expect(html).toContain('¡Listo! Tu envío se completó');
    expect(html).toContain('Número de referencia');
    expect(html).toContain('Descargar comprobante');
    expect(html).toContain('Recomendar por WhatsApp');
    expect(html).toContain('https://wa.me/?text=');
    expect(html).not.toContain('USDC');
    expect(() => assertFiatCustomerCopy(stripTagsAndAssets(html))).not.toThrow();

    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    expect(scriptMatch?.[1]).toBeDefined();

    const els: Record<string, RichFakeDomElement> = {
      'approve-btn': makeRichFakeDomElement('Confirmar con huella o Face ID'),
      'cancel-btn': makeRichFakeDomElement('Cancelar envío'),
      'stage-tracker': makeRichFakeDomElement('', true),
      'stage-step-1': makeRichFakeDomElement('Verificando identidad con passkey...'),
      'stage-step-2': makeRichFakeDomElement('Enviando en red segura...'),
      'stage-step-3': makeRichFakeDomElement('¡Listo! Tu envío se completó'),
      'status-box': makeRichFakeDomElement('', true),
      'error-box': makeRichFakeDomElement('', true),
      'receipt-box': makeRichFakeDomElement('', true),
      'receipt-done-headline': makeRichFakeDomElement('¡Listo! Tu envío se completó', true),
      'receipt-summary': makeRichFakeDomElement(''),
      'receipt-ref-wrap': makeRichFakeDomElement('', true),
      'receipt-ref-code': makeRichFakeDomElement(''),
      'receipt-actions': makeRichFakeDomElement('', true),
      'receipt-download-link': makeRichFakeDomElement('Descargar comprobante', true),
      'referral-share-link': makeRichFakeDomElement('Recomendar por WhatsApp', true),
      'cancelled-box': makeRichFakeDomElement('', true),
    };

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

    const runner = new Function('window', 'document', 'navigator', 'fetch', scriptMatch?.[1] ?? '');
    runner(
      {
        PublicKeyCredential: FakePublicKeyCredential,
        location: { search: `?token=${encodeURIComponent(staged.token)}` },
      },
      { getElementById: (id: string) => els[id] },
      {
        credentials: {
          async get() {
            return {
              rawId: decodeBase64UrlToBuffer(credId),
              response: {
                clientDataJSON: decodeBase64UrlToBuffer(signed.clientDataJSONBase64Url),
                authenticatorData: decodeBase64UrlToBuffer(signed.authenticatorDataBase64Url),
                signature: decodeBase64UrlToBuffer(signed.signatureBase64Url),
              },
            };
          },
        },
      },
      (input: string, init?: RequestInit) => app.request(input, init)
    );

    await els['approve-btn']!.handlers['click']!();
    expect(els['error-box']!.hidden).toBe(true);
    expect(els['stage-tracker']!.hidden).toBe(false);
    expect(els['stage-step-1']!.attrs['data-state']).toBe('done');
    expect(els['stage-step-2']!.attrs['data-state']).toBe('done');
    expect(els['stage-step-3']!.attrs['data-state']).toBe('done');
    expect(els['receipt-box']!.hidden).toBe(false);
    expect(els['receipt-done-headline']!.hidden).toBe(false);
    expect(els['receipt-ref-wrap']!.hidden).toBe(false);
    expect(els['receipt-ref-code']!.textContent).toMatch(/^PAS-[0-9A-F]{8}$/);
    const renderedRef = els['receipt-ref-code']!.textContent;
    expect(els['receipt-download-link']!.hidden).toBe(false);
    expect(els['receipt-download-link']!.attrs['href']).toBe(`/v1/receipts/${renderedRef}.png`);
    expect(els['referral-share-link']!.hidden).toBe(false);
    expect(els['referral-share-link']!.attrs['href']).toStartWith('https://wa.me/?text=');
    expect(decodeURIComponent(els['referral-share-link']!.attrs['href'] ?? '')).toMatch(
      /FLX-[0-9A-F]{8}/
    );

    const payReq = await store.saveClaimablePaymentLink({
      id: 'preq_felix_es_1',
      workspaceId: DEMO_WORKSPACE_ID,
      senderCustomerId: 'cust_felix_ui',
      kind: 'payment_request',
      claimCodeHash: 'pay_req_felix_hash_1',
      recipientHint: 'Alquiler enero',
      escrowMode: 'bank_deposit',
      amountCents: 12_500,
      currency: 'USD',
      status: 'open',
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    const esPayRes = await app.request(`/pay/${payReq.id}`);
    expect(esPayRes.status).toBe(200);
    expect(esPayRes.headers.get('x-frame-options')).toBe('DENY');
    expect(esPayRes.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    const esPayHtml = await esPayRes.text();
    expect(esPayHtml).toContain('Solicita tu envío');
    expect(esPayHtml).toContain('Lucía');
    expect(esPayHtml).toContain('$125.00 USD');
    expect(esPayHtml).toContain('Medio de entrega');
    expect(esPayHtml).toContain('Depósito bancario');
    expect(esPayHtml).toContain('Pagar con Face ID');
    expect(() => assertFiatCustomerCopy(stripTagsAndAssets(esPayHtml))).not.toThrow();
    const payScript = esPayHtml.match(/<script>([\s\S]*?)<\/script>/)?.[1];
    expect(payScript).toBeDefined();
    expect(() => new Function(payScript ?? '')).not.toThrow();
  });

  test('activates linked session_delegations row to active with contextRuleId on valid WebAuthn passkey authorization', async () => {
    const store = createMemoryHarnessStore();
    const app = createWalletApprovalApp({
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
    const regRes = await app.request('/v1/accounts/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_delegator',
        workspaceId: DEMO_WORKSPACE_ID,
        displayName: 'Mateo',
        passkey: {
          credentialId: 'cred_delegator_1',
          publicKeySpkiBase64Url: spki,
          rpId: 'approve.pasillo.app',
        },
      }),
    });
    expect(regRes.status).toBe(201);
    const { account } = (await regRes.json()) as { account: { address: string } };

    const delegation = await store.saveSessionDelegation({
      workspaceId: DEMO_WORKSPACE_ID,
      customerId: 'cust_delegator',
      delegateLabel: 'Envíos semanales',
      delegatePublicKey: 'ed25519:staged_del_key_001',
      scopeKind: 'remittance',
      maxPerTxCents: 2_500,
      maxDailyCents: 10_000,
      allowedCorridors: ['US-EC'],
      status: 'staged',
      expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
    });
    expect(delegation.status).toBe('staged');

    const delIntent: CanonicalTransferIntent = {
      intentId: 'wint_session_del_1',
      customerId: 'cust_delegator',
      lane: 'customer_self_custody',
      actionKind: 'delegate_session_key',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: account.address,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: account.address,
      beneficiaryId: delegation.id,
      amountMinor: '1000000000',
      feeMinor: '0',
      displayCurrency: 'USD',
      displayAmountCents: 10_000,
      displayFeeCents: 0,
      nonce: 'session_del_nonce_1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    };
    const delHash = await computeIntentHash(delIntent);

    const stageRes = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_delegator',
        workspaceId: DEMO_WORKSPACE_ID,
        sessionKind: 'session_delegation',
        recipientDisplayName: 'Envíos semanales',
        bankDisplayName: 'Cuenta Pasillo',
        destinationCity: 'Seguridad',
        prepared: {
          intent: delIntent,
          intentHash: delHash,
          unsignedPayload: JSON.stringify({
            kind: 'session_delegation',
            delegationId: delegation.id,
          }),
          payloadEncoding: 'soroban-auth-xdr',
          sponsorMode: 'oz-channels',
        },
        simulation: {
          ok: true,
          intentHash: delHash,
          estimatedFeeStroopsOrWei: '100000',
          sponsorAbsorbsGas: true,
          expectedBalanceDeltaMinor: '0',
          warnings: [],
          simulatedAt: new Date().toISOString(),
        },
        actionMetadata: {
          delegationId: delegation.id,
          delegateLabel: 'Envíos semanales',
          maxPerTxCents: 2_500,
          maxDailyCents: 10_000,
          currency: 'USD',
          contextRuleId: 7,
        },
      }),
    });
    expect(stageRes.status).toBe(201);
    const staged = (await stageRes.json()) as { intentId: string; token: string };

    const pageRes = await app.request(
      `/approve/${staged.intentId}?token=${encodeURIComponent(staged.token)}`
    );
    expect(pageRes.status).toBe(200);
    expect(pageRes.headers.get('x-frame-options')).toBe('DENY');
    expect(pageRes.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    const pageHtml = await pageRes.text();
    expect(pageHtml).toContain('Confirmar permiso delegado');
    expect(pageHtml).toContain('Envíos semanales');
    expect(pageHtml).toContain('$25.00 USD');
    expect(pageHtml).toContain('$100.00 USD');
    expect(() => assertFiatCustomerCopy(stripTagsAndAssets(pageHtml))).not.toThrow();

    const noPasskeyRes = await app.request(`/v1/approvals/${staged.intentId}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: staged.token,
        customerId: 'cust_delegator',
        decision: 'approved',
      }),
    });
    expect(noPasskeyRes.status).toBe(401);
    expect((await store.getSessionDelegation(delegation.id))?.status).toBe('staged');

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
        customerId: 'cust_delegator',
        decision: 'approved',
        passkeyProof: { credentialId: 'cred_delegator_1', ...signed },
      }),
    });
    expect(authRes.status).toBe(200);
    const authJson = (await authRes.json()) as {
      ok: boolean;
      sessionDelegation: { id: string; status: string; contextRuleId: number | null };
    };
    expect(authJson.ok).toBe(true);
    expect(authJson.sessionDelegation.id).toBe(delegation.id);
    expect(authJson.sessionDelegation.status).toBe('active');
    expect(authJson.sessionDelegation.contextRuleId).toBe(7);

    const updatedDel = await store.getSessionDelegation(delegation.id);
    expect(updatedDel?.status).toBe('active');
    expect(updatedDel?.contextRuleId).toBe(7);
  });

  test('forwards /v1/kyc/start to RAMP with fail-closed 503 PROVIDER_NOT_CONFIGURED and uses ARC_RPC_URL for EVM mode', async () => {
    const store = createMemoryHarnessStore();
    const appNoRamp = createWalletApprovalApp({ store });

    const kycNoRampRes = await appNoRamp.request('/v1/kyc/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ customerId: 'cust_kyc_1' }),
    });
    expect(kycNoRampRes.status).toBe(503);
    expect(await kycNoRampRes.json()).toMatchObject({
      ok: false,
      code: 'PROVIDER_NOT_CONFIGURED',
    });

    const rampWithoutCreds = createRampApp({ store });
    const appWithRampNoCreds = createWalletApprovalApp({
      store,
      rampService: {
        fetch: (input, init) => {
          const req = input instanceof Request ? input : new Request(input, init);
          return Promise.resolve(rampWithoutCreds.fetch(req));
        },
      },
    });

    const kycRampNoCreds = await appWithRampNoCreds.request('/v1/kyc/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ customerId: 'cust_kyc_1' }),
    });
    expect(kycRampNoCreds.status).toBe(503);
    expect(await kycRampNoCreds.json()).toMatchObject({
      ok: false,
      code: 'PROVIDER_NOT_CONFIGURED',
      provider: 'DIDIT_KYC',
    });

    const rpcCalls: Array<{ url: string; method: string }> = [];
    const appWithRpcSpy = createWalletApprovalApp({
      store,
      fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { method?: string };
        rpcCalls.push({ url, method: parsed.method ?? '' });
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x60016000' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as typeof fetch,
    });
    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );
    const evmRegReq = new Request('http://localhost/v1/accounts/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_arc_rpc_check',
        family: 'evm',
        network: 'arc-testnet',
        passkey: {
          credentialId: 'cred_arc_rpc_1',
          publicKeySpkiBase64Url: spki,
          rpId: 'approve.pasillo.app',
        },
      }),
    });
    const evmRegRes = await appWithRpcSpy.fetch(evmRegReq, {
      ARC_RPC_URL: 'https://rpc.testnet.arc.network',
    });
    expect(evmRegRes.status).toBe(201);
    const evmRegJson = (await evmRegRes.json()) as {
      ok: boolean;
      account: { deployed: boolean; address: string };
    };
    expect(evmRegJson.ok).toBe(true);
    expect(evmRegJson.account.deployed).toBe(true);
    expect(rpcCalls).toEqual([{ url: 'https://rpc.testnet.arc.network', method: 'eth_getCode' }]);
  });
});
