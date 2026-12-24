import { describe, expect, test } from 'bun:test';
import { bytesToBase64Url, type CanonicalTransferIntent } from '@stellar-whatsapp/wallet-core';
import {
  assertAdminRuleSurvival,
  assertApprovedAccountWasmHash,
  createStellarWalletAdapter,
  STELLAR_PINNED_CONTRACTS,
} from './index';

describe('@stellar-whatsapp/wallet-stellar', () => {
  test('pins audited OZ v0.8.0 WASM hash, rejects vulnerable hashes, and prevents last-admin lockout', () => {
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
  });

  test('executes full vertical slice: account creation, prepare, simulate, passkey verify, submit, and status', async () => {
    const adapter = createStellarWalletAdapter({ mode: 'deterministic' });
    const keyPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = new Uint8Array(await crypto.subtle.exportKey('spki', keyPair.publicKey));

    const account = await adapter.createAccount({
      customerId: 'cust_ana',
      network: 'stellar-testnet',
      passkey: {
        credentialId: 'cred_stellar_1',
        publicKeySpkiBase64Url: bytesToBase64Url(spki),
        rpId: 'approve.pasillo.app',
        counter: 0,
        createdAt: '2026-12-24T20:00:00.000Z',
      },
      recoveryGuardianIds: ['guardian_backup_1'],
    });
    expect(account.address).toMatch(/^C[A-Z2-7]{55}$/);
    expect(account.codeHashOrWasmHash).toBe(STELLAR_PINNED_CONTRACTS.accountWasmHashV080);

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
    const sim = await adapter.simulateTransaction({ prepared });
    expect(sim.ok).toBe(true);
    expect(sim.sponsorAbsorbsGas).toBe(true);

    const challenge = bytesToBase64Url(new TextEncoder().encode(prepared.intentHash));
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
      await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keyPair.privateKey, signedData)
    );

    const submitted = await adapter.submitTransaction({
      prepared,
      simulation: sim,
      authorization: {
        method: 'passkey_webauthn',
        proof: {
          credentialId: 'cred_stellar_1',
          clientDataJSONBase64Url: bytesToBase64Url(clientDataBytes),
          authenticatorDataBase64Url: bytesToBase64Url(authData),
          signatureBase64Url: bytesToBase64Url(sig),
          expectedOrigin: 'https://approve.pasillo.app',
          expectedRpId: 'approve.pasillo.app',
        },
      },
    });
    expect(submitted.status).toBe('confirmed');
    expect(submitted.explorerUrl).toContain('stellar.expert/explorer/testnet/tx/');

    const status = await adapter.getTransactionStatus({
      network: 'stellar-testnet',
      txHash: submitted.txHash,
    });
    expect(status.status).toBe('confirmed');

    const recovery = await adapter.initiateRecovery({
      customerId: 'cust_ana',
      accountAddress: account.address,
      network: 'stellar-testnet',
      newPasskey: {
        credentialId: 'cred_new_device',
        publicKeySpkiBase64Url: bytesToBase64Url(spki),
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
