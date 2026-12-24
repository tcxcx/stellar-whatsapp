import { describe, expect, test } from 'bun:test';
import { constantTimeEqualHex, signHmacPayload, verifyHmacPayload } from './hmac';

describe('WebCrypto HMAC-SHA256 signing & replay verification', () => {
  const secret = 'test-hmac-secret-key';

  test('signs and verifies payload within replay window', async () => {
    const payload = JSON.stringify({ tool: 'ops.list_items' });
    const now = 1_700_000_000;
    const signed = await signHmacPayload(payload, secret, now);
    expect(signed.header).toMatch(/^t=1700000000,v1=[0-9a-f]{64}$/);

    const ok = await verifyHmacPayload(payload, signed.header, secret, { nowSeconds: now + 30 });
    expect(ok).toEqual({ ok: true, timestamp: now });
  });

  test('rejects tampered payload, expired timestamp, wrong secret, and malformed header', async () => {
    const payload = JSON.stringify({ amountCents: 1000 });
    const now = 1_700_000_000;
    const signed = await signHmacPayload(payload, secret, now);

    const tampered = await verifyHmacPayload('{"amountCents":9999}', signed.header, secret, {
      nowSeconds: now,
    });
    expect(tampered).toEqual({ ok: false, reason: 'signature_mismatch' });

    const expired = await verifyHmacPayload(payload, signed.header, secret, {
      nowSeconds: now + 301,
      toleranceSeconds: 300,
    });
    expect(expired).toEqual({ ok: false, reason: 'timestamp_out_of_window' });

    const wrongSecret = await verifyHmacPayload(payload, signed.header, 'other-secret', {
      nowSeconds: now,
    });
    expect(wrongSecret).toEqual({ ok: false, reason: 'signature_mismatch' });

    expect(await verifyHmacPayload(payload, null, secret)).toEqual({
      ok: false,
      reason: 'missing_header',
    });
    expect(await verifyHmacPayload(payload, 'bad-format', secret)).toEqual({
      ok: false,
      reason: 'malformed_header',
    });
    expect(constantTimeEqualHex('abcd', 'ABCD')).toBe(true);
    expect(constantTimeEqualHex('abcd', 'abce')).toBe(false);
  });
});
