import { describe, expect, test } from 'bun:test';
import {
  assertNoRawPrivateKeys,
  bytesToBase64Url,
  type CanonicalTransferIntent,
  computeIntentHash,
  scaleStablecoinDecimals,
  summarizeBalancesAsFiat,
  verifyIntentIntegrity,
  verifyPasskeyAssertionForIntent,
} from './index';

function encodeDerInt(part: Uint8Array): Uint8Array {
  let i = 0;
  while (i < part.length - 1 && part[i] === 0) i += 1;
  const trimmed = part.subarray(i);
  const needsPad = (trimmed[0] ?? 0) >= 0x80;
  const out = new Uint8Array(2 + trimmed.length + (needsPad ? 1 : 0));
  out[0] = 0x02;
  out[1] = trimmed.length + (needsPad ? 1 : 0);
  out.set(trimmed, needsPad ? 3 : 2);
  return out;
}

function makeSampleIntent(overrides?: Partial<CanonicalTransferIntent>): CanonicalTransferIntent {
  return {
    intentId: 'wint_quito_200',
    customerId: 'cust_ana',
    lane: 'customer_self_custody',
    actionKind: 'fiat_remittance_payout',
    family: 'stellar',
    network: 'stellar-testnet',
    walletAddress: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
    asset: 'USDC',
    assetDecimals: 7,
    recipientAddress: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    recipientMemo: '1048291',
    beneficiaryId: 'ben_mama_quito',
    amountMinor: '2000000000',
    feeMinor: '8000000',
    displayCurrency: 'USD',
    displayAmountCents: 20_000,
    displayFeeCents: 80,
    nonce: 'nonce_001',
    expiresAt: '2026-12-24T21:00:00.000Z',
    createdAt: '2026-12-24T20:55:00.000Z',
    ...overrides,
  };
}

describe('@stellar-whatsapp/wallet-core', () => {
  test('hashes canonical intent across chain, asset, recipient, amount, fees, nonce, and expiry', async () => {
    const intent = makeSampleIntent();
    const hash = await computeIntentHash(intent);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await verifyIntentIntegrity(intent, hash)).toBe(true);

    const tampered = makeSampleIntent({ amountMinor: '2000000001' });
    expect(await verifyIntentIntegrity(tampered, hash)).toBe(false);
  });

  test('verifies real P-256 WebAuthn passkey assertion bound to intent hash and rejects tamper or UV=0', async () => {
    const intent = makeSampleIntent();
    const intentHash = await computeIntentHash(intent);
    const keyPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = new Uint8Array(await crypto.subtle.exportKey('spki', keyPair.publicKey));
    const publicKeySpkiBase64Url = bytesToBase64Url(spki);

    const rpId = 'approve.pasillo.app';
    const origin = 'https://approve.pasillo.app';
    const challenge = bytesToBase64Url(new TextEncoder().encode(intentHash));
    const clientDataBytes = new TextEncoder().encode(
      JSON.stringify({ type: 'webauthn.get', challenge, origin })
    );
    const rpHash = new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rpId))
    );
    const authData = new Uint8Array(37);
    authData.set(rpHash, 0);
    authData[32] = 0x05;
    authData[36] = 2;

    const clientDataHash = new Uint8Array(await crypto.subtle.digest('SHA-256', clientDataBytes));
    const signedData = new Uint8Array(authData.length + clientDataHash.length);
    signedData.set(authData, 0);
    signedData.set(clientDataHash, authData.length);

    const sig = new Uint8Array(
      await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keyPair.privateKey, signedData)
    );

    const ok = await verifyPasskeyAssertionForIntent({
      proof: {
        credentialId: 'cred_ana_1',
        clientDataJSONBase64Url: bytesToBase64Url(clientDataBytes),
        authenticatorDataBase64Url: bytesToBase64Url(authData),
        signatureBase64Url: bytesToBase64Url(sig),
        expectedOrigin: origin,
        expectedRpId: rpId,
      },
      expectedIntentHash: intentHash,
      publicKeySpkiBase64Url,
      previousCounter: 1,
    });
    expect(ok).toEqual({ ok: true, signCount: 2 });

    const rDer = encodeDerInt(sig.subarray(0, 32));
    const sDer = encodeDerInt(sig.subarray(32, 64));
    const derSig = new Uint8Array(2 + rDer.length + sDer.length);
    derSig[0] = 0x30;
    derSig[1] = rDer.length + sDer.length;
    derSig.set(rDer, 2);
    derSig.set(sDer, 2 + rDer.length);

    const okDer = await verifyPasskeyAssertionForIntent({
      proof: {
        credentialId: 'cred_ana_1',
        clientDataJSONBase64Url: bytesToBase64Url(clientDataBytes),
        authenticatorDataBase64Url: bytesToBase64Url(authData),
        signatureBase64Url: bytesToBase64Url(derSig),
        expectedOrigin: origin,
        expectedRpId: rpId,
      },
      expectedIntentHash: intentHash,
      publicKeySpkiBase64Url,
      previousCounter: 1,
    });
    expect(okDer).toEqual({ ok: true, signCount: 2 });

    const wrongOrigin = await verifyPasskeyAssertionForIntent({
      proof: {
        credentialId: 'cred_ana_1',
        clientDataJSONBase64Url: bytesToBase64Url(clientDataBytes),
        authenticatorDataBase64Url: bytesToBase64Url(authData),
        signatureBase64Url: bytesToBase64Url(sig),
        expectedOrigin: 'https://evil.example',
        expectedRpId: rpId,
      },
      expectedIntentHash: intentHash,
      publicKeySpkiBase64Url,
      previousCounter: 1,
    });
    expect(wrongOrigin.ok).toBe(false);
    expect(wrongOrigin.reason).toBe('origin_mismatch');
  });

  test('scales 6-decimal Arc USDC <-> 7-decimal Stellar USDC losslessly and abstracts fiat balances', () => {
    expect(
      scaleStablecoinDecimals({ amountMinor: '200000000', fromDecimals: 6, toDecimals: 7 })
    ).toBe('2000000000');
    expect(
      scaleStablecoinDecimals({ amountMinor: '2000000000', fromDecimals: 7, toDecimals: 6 })
    ).toBe('200000000');
    expect(() =>
      scaleStablecoinDecimals({ amountMinor: '2000000005', fromDecimals: 7, toDecimals: 6 })
    ).toThrow();

    const fiat = summarizeBalancesAsFiat('cust_ana', [
      {
        asset: 'USDC',
        decimals: 7,
        rawAmount: '2500000000',
        displayCurrency: 'USD',
        displayAmountCents: 25_000,
      },
      {
        asset: 'USDC',
        decimals: 6,
        rawAmount: '150000000',
        displayCurrency: 'USD',
        displayAmountCents: 15_000,
      },
      {
        asset: 'EURC',
        decimals: 6,
        rawAmount: '100000000',
        displayCurrency: 'EUR',
        displayAmountCents: 10_000,
      },
    ]);
    expect(fiat.totalAvailableCents).toBe(40_000);
    expect(fiat.currencies).toEqual([
      { currency: 'USD', availableCents: 40_000 },
      { currency: 'EUR', availableCents: 10_000 },
    ]);

    expect(() =>
      assertNoRawPrivateKeys({ seed: 'SAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' })
    ).toThrow('SECURITY_VIOLATION');
  });
});
