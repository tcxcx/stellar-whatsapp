import { createHash, createHmac } from 'node:crypto';
import {
  hashSecretToken,
  type ClaimablePaymentLinkRecord,
  type HarnessStore,
} from '@stellar-whatsapp/db';
import { constantTimeEqualHex } from '@stellar-whatsapp/harness';

type FundedLink = Pick<ClaimablePaymentLinkRecord, 'senderCustomerId' | 'id' | 'txHash'>;

export function claimCode(secret: string, link: FundedLink) {
  if (!secret || !link.txHash) throw new Error('MISSING_FUNDING_RECEIPT');
  return createHmac('sha256', secret)
    .update(
      JSON.stringify([
        'pasillo:claim-code:v2',
        link.senderCustomerId,
        link.id,
        link.txHash.toLowerCase(),
      ])
    )
    .digest('hex');
}

export function claimCodeHash(code: string) {
  return hashSecretToken(code, 'pasillo:claim-link:v1');
}

export async function matchesClaimCode(code: string | undefined, hash: string) {
  if (!code || code.length > 256) return false;
  const current = constantTimeEqualHex(await claimCodeHash(code), hash);
  const legacy = constantTimeEqualHex(createHash('sha256').update(code).digest('hex'), hash);
  return current || legacy;
}

export async function sharedClaimCode(
  store: HarnessStore,
  network: 'stellar-testnet' | 'stellar-mainnet',
  secret: string,
  link: ClaimablePaymentLinkRecord
) {
  if (!link.txHash || link.kind !== 'claimable_link' || link.status !== 'funded') return;
  const current = claimCode(secret, link);
  if (await matchesClaimCode(current, link.claimCodeHash)) return current;
  const family = await store.getStellarReceiptFamily(network, link.txHash);
  if (!family) return;
  for (const txHash of new Set([family.innerHash, ...family.txHashes])) {
    if (txHash === link.txHash) continue;
    const code = claimCode(secret, { ...link, txHash });
    if (await matchesClaimCode(code, link.claimCodeHash)) return code;
  }
}

export function claimUrl(origin: string, id: string, code: string) {
  return new URL('/wallet/#claim?' + new URLSearchParams({ id, code }), origin).href;
}
