import { describe, expect, test } from 'bun:test';
import { bytesToBase64Url, type CanonicalTransferIntent } from '@stellar-whatsapp/wallet-core';
import {
  createStellarWalletAdapter,
  STELLAR_PINNED_CONTRACTS,
} from '@stellar-whatsapp/wallet-stellar';
import { createWalletApprovalApp } from './app';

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

    const htmlRes = await app.request(
      `/approve/${staged.intentId}?token=${encodeURIComponent(staged.token)}`
    );
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).toContain('Confirmar con huella o Face ID');
    expect(html).toContain('$200.00 USD');
    expect(html).not.toContain('USDC');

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

    const challenge = bytesToBase64Url(new TextEncoder().encode(staged.intentHash));
    const clientDataBytes = new TextEncoder().encode(
      JSON.stringify({
        type: 'webauthn.get',
        challenge,
        origin: 'https://approve.pasillo.app',
      })
    );
    const rpHash = new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode('approve.pasillo.app'))
    );
    const authData = new Uint8Array(37);
    authData.set(rpHash, 0);
    authData[32] = 0x05;
    authData[36] = 1;
    const clientDataHash = new Uint8Array(await crypto.subtle.digest('SHA-256', clientDataBytes));
    const signedData = new Uint8Array(authData.length + clientDataHash.length);
    signedData.set(authData, 0);
    signedData.set(clientDataHash, authData.length);
    const sig = new Uint8Array(
      await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, kp.privateKey, signedData)
    );

    const authRes = await app.request(`/v1/approvals/${staged.intentId}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: staged.token,
        customerId: 'cust_ana',
        decision: 'approved',
        passkeyProof: {
          credentialId: 'cred_ana_passkey',
          clientDataJSONBase64Url: bytesToBase64Url(clientDataBytes),
          authenticatorDataBase64Url: bytesToBase64Url(authData),
          signatureBase64Url: bytesToBase64Url(sig),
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
          clientDataJSONBase64Url: bytesToBase64Url(clientDataBytes),
          authenticatorDataBase64Url: bytesToBase64Url(authData),
          signatureBase64Url: bytesToBase64Url(sig),
        },
      }),
    });
    expect(replayRes.status).toBe(409);
  });
});
