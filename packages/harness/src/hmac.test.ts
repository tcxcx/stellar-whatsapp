import { describe, expect, test } from 'bun:test';
import {
  buildCanonicalHmacEnvelope,
  constantTimeEqualHex,
  signHmacPayload,
  verifyHmacPayload,
} from './hmac';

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

  test('INV-05 rejects duplicate t=/v1= keys, unknown keys, and excessive future skew while binding canonical envelopes', async () => {
    const payload = JSON.stringify({ tool: 'wallet.get_fiat_balance' });
    const now = 1_700_000_000;
    const signed = await signHmacPayload(payload, secret, now);

    expect(
      await verifyHmacPayload(payload, `${signed.header},t=${now}`, secret, { nowSeconds: now })
    ).toEqual({ ok: false, reason: 'malformed_header' });

    expect(
      await verifyHmacPayload(payload, `${signed.header},v1=${signed.signature}`, secret, {
        nowSeconds: now,
      })
    ).toEqual({ ok: false, reason: 'malformed_header' });

    expect(
      await verifyHmacPayload(payload, `${signed.header},extra=1`, secret, { nowSeconds: now })
    ).toEqual({ ok: false, reason: 'malformed_header' });

    expect(
      await verifyHmacPayload(payload, `t=${now},,v1=${signed.signature}`, secret, {
        nowSeconds: now,
      })
    ).toEqual({ ok: false, reason: 'malformed_header' });

    const futureAllowed = await signHmacPayload(payload, secret, now + 30);
    expect(
      await verifyHmacPayload(payload, futureAllowed.header, secret, { nowSeconds: now })
    ).toEqual({ ok: true, timestamp: now + 30 });

    const futureRejected = await signHmacPayload(payload, secret, now + 31);
    expect(
      await verifyHmacPayload(payload, futureRejected.header, secret, { nowSeconds: now })
    ).toEqual({ ok: false, reason: 'timestamp_out_of_window' });

    const envelopeA = buildCanonicalHmacEnvelope({
      method: 'post',
      path: '/internal/codemode/execute',
      workspaceId: 'ws_a',
      actorId: 'usr_1',
      scope: 'workspace',
      body: payload,
    });
    const envelopeB = buildCanonicalHmacEnvelope({
      method: 'POST',
      path: '/internal/codemode/execute',
      workspaceId: 'ws_b',
      actorId: 'usr_1',
      scope: 'workspace',
      body: payload,
    });
    expect(envelopeA).not.toBe(envelopeB);

    const envSigned = await signHmacPayload(payload, secret, now, {
      envelope: {
        method: 'POST',
        path: '/internal/codemode/execute',
        workspaceId: 'ws_a',
        actorId: 'usr_1',
        scope: 'workspace',
      },
    });
    expect(
      await verifyHmacPayload(payload, envSigned.header, secret, {
        nowSeconds: now,
        envelope: {
          method: 'post',
          path: '/internal/codemode/execute',
          workspaceId: 'ws_a',
          actorId: 'usr_1',
          scope: 'workspace',
        },
      })
    ).toEqual({ ok: true, timestamp: now });

    expect(
      await verifyHmacPayload(payload, envSigned.header, secret, {
        nowSeconds: now,
        envelope: {
          method: 'POST',
          path: '/internal/codemode/execute',
          workspaceId: 'ws_b',
          actorId: 'usr_1',
          scope: 'workspace',
        },
      })
    ).toEqual({ ok: false, reason: 'signature_mismatch' });
  });
});
