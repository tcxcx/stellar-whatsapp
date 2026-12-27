import { verifyRegistrationResponse } from '@simplewebauthn/server';
import { convertCOSEtoPKCS } from '@simplewebauthn/server/helpers';
import { bytesToBase64Url, type PasskeyPublicCredential } from '@stellar-whatsapp/wallet-core';
import { z } from 'zod';

export const RegistrationSchema = z.strictObject({
  id: z.string().min(1).max(1024),
  clientDataJSON: z.string().min(1).max(4096),
  attestationObject: z.string().min(1).max(32768),
});

export async function readRegisteredPasskey(
  response: z.infer<typeof RegistrationSchema>,
  challenge: unknown,
  origin: string,
  rpId: string,
  createdAt: string
): Promise<PasskeyPublicCredential | null> {
  if (typeof challenge !== 'string' || !challenge) return null;
  try {
    const verification = await verifyRegistrationResponse({
      response: {
        id: response.id,
        rawId: response.id,
        type: 'public-key',
        clientExtensionResults: {},
        response: {
          clientDataJSON: response.clientDataJSON,
          attestationObject: response.attestationObject,
        },
      },
      expectedChallenge: challenge,
      expectedOrigin: origin,
      expectedRPID: rpId,
      requireUserPresence: true,
      requireUserVerification: true,
      supportedAlgorithmIDs: [-7],
    });
    if (!verification.verified || !verification.registrationInfo.userVerified) return null;
    const { credential } = verification.registrationInfo;
    if (response.id !== credential.id) return null;
    const raw = convertCOSEtoPKCS(credential.publicKey);
    const key = await crypto.subtle.importKey(
      'raw',
      new Uint8Array(raw),
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['verify']
    );
    const spki = await crypto.subtle.exportKey('spki', key);
    return {
      credentialId: credential.id,
      publicKeySpkiBase64Url: bytesToBase64Url(new Uint8Array(spki)),
      rpId,
      counter: credential.counter,
      createdAt,
    };
  } catch {
    return null;
  }
}
