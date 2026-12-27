import { isoCBOR } from '@simplewebauthn/server/helpers';
import { base64UrlToBytes, bytesToBase64Url } from '@stellar-whatsapp/wallet-core';

interface RegistrationFixture {
  token: string;
  passkey: { credentialId: string; publicKeySpkiBase64Url: string; rpId: string; counter?: number };
}

export async function browserRegistration(
  page: string,
  { passkey, token }: RegistrationFixture,
  origin = 'https://' + passkey.rpId
) {
  const encoder = new TextEncoder();
  const challenge = /const challengeBase64Url = "([^"]+)"/.exec(page)?.[1];
  if (!challenge) throw new Error('Missing registration challenge');
  const clientDataJSON = bytesToBase64Url(
    encoder.encode(
      JSON.stringify({ type: 'webauthn.create', challenge, origin, crossOrigin: false })
    )
  );
  const key = await crypto.subtle.importKey(
    'spki',
    base64UrlToBytes(passkey.publicKeySpkiBase64Url),
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['verify']
  );
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', key));
  const rp = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(passkey.rpId)));
  const credential = base64UrlToBytes(passkey.credentialId);
  const cose = isoCBOR.encode(
    new Map<number, number | Uint8Array>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, raw.slice(1, 33)],
      [-3, raw.slice(33)],
    ])
  );
  const authData = new Uint8Array([
    ...rp,
    0x45,
    0,
    0,
    0,
    0,
    ...new Uint8Array(16),
    credential.length >> 8,
    credential.length & 255,
    ...credential,
    ...cose,
  ]);
  const attestationObject = bytesToBase64Url(
    isoCBOR.encode(
      new Map<string, string | Uint8Array | Map<string, never>>([
        ['fmt', 'none'],
        ['attStmt', new Map<string, never>()],
        ['authData', authData],
      ])
    )
  );
  return JSON.stringify({
    token,
    registration: { id: bytesToBase64Url(credential), clientDataJSON, attestationObject },
  });
}

export async function enrollmentBody(
  app: { request: (path: string) => Response | Promise<Response> },
  sessionId: string,
  fixture: RegistrationFixture
) {
  const page = await app.request('/onboard/' + sessionId + '?token=' + fixture.token);
  return browserRegistration(await page.text(), fixture);
}
