import { describe, expect, test } from 'bun:test';
import {
  bytesToBase64Url,
  type CanonicalTransferIntent,
  computeIntentHash,
} from '@stellar-whatsapp/wallet-core';
import {
  createStellarWalletAdapter,
  STELLAR_PINNED_CONTRACTS,
} from '@stellar-whatsapp/wallet-stellar';
import { assertFiatCustomerCopy, createWalletApprovalApp } from './app';

function stripTagsAndAssets(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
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
});
