import { bytesToBase64Url } from '@stellar-whatsapp/wallet-core';
import {
  generatePasskeyFixture,
  signWebAuthnChallenge,
} from '../../../../packages/wallet-stellar/src/testing/passkeys';

export async function testPasskey(credentialId: string) {
  const { keyPair, spkiBase64Url } = await generatePasskeyFixture();
  let uses = 0;
  return {
    credentialId,
    spki: spkiBase64Url,
    async sign(challengeBase64Url: string, origin: string) {
      const { clientDataBytes, authData, sig } = await signWebAuthnChallenge({
        privateKey: keyPair.privateKey,
        challengeBase64Url,
        rpId: new URL(origin).hostname,
        origin,
        signCount: ++uses,
      });
      return {
        credentialId,
        clientDataJSONBase64Url: bytesToBase64Url(clientDataBytes),
        authenticatorDataBase64Url: bytesToBase64Url(authData),
        signatureBase64Url: bytesToBase64Url(sig),
      };
    },
  };
}
