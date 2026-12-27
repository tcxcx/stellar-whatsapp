import { bytesToBase64Url } from '@stellar-whatsapp/wallet-core';

function encodeDerInteger(bytes: Uint8Array): Uint8Array {
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0x00) {
    start += 1;
  }
  const trimmed = bytes.subarray(start);
  const needsLeadingZero = ((trimmed[0] ?? 0) & 0x80) !== 0;
  const out = new Uint8Array(2 + (needsLeadingZero ? 1 : 0) + trimmed.length);
  out[0] = 0x02;
  out[1] = (needsLeadingZero ? 1 : 0) + trimmed.length;
  if (needsLeadingZero) {
    out[2] = 0x00;
    out.set(trimmed, 3);
  } else {
    out.set(trimmed, 2);
  }
  return out;
}

export function encodeRawP256SignatureToDer(raw64: Uint8Array): Uint8Array {
  const rDer = encodeDerInteger(raw64.subarray(0, 32));
  const sDer = encodeDerInteger(raw64.subarray(32, 64));
  const seq = new Uint8Array(2 + rDer.length + sDer.length);
  seq[0] = 0x30;
  seq[1] = rDer.length + sDer.length;
  seq.set(rDer, 2);
  seq.set(sDer, 2 + rDer.length);
  return seq;
}

export async function generatePasskeyFixture() {
  const keyPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ]);
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', keyPair.publicKey));
  return { keyPair, spkiBase64Url: bytesToBase64Url(spki) };
}

export async function signWebAuthnChallenge(input: {
  readonly privateKey: CryptoKey;
  readonly challengeBase64Url: string;
  readonly rpId: string;
  readonly origin: string;
  readonly signCount?: number;
  readonly asDer?: boolean;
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
  const rawSig = new Uint8Array(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, input.privateKey, signedData)
  );
  const sig = input.asDer ? encodeRawP256SignatureToDer(rawSig) : rawSig;
  return {
    clientDataBytes,
    authData,
    sig,
    rawSig,
  };
}
