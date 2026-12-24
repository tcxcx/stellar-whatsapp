import { describe, expect, test } from 'bun:test';
import {
  createDiditKycClient,
  diditVendorDataForCustomer,
  normalizeDiditStatus,
  signDiditWebhookV2,
  verifyDiditSignatureV2,
} from './index';

describe('@stellar-whatsapp/didit', () => {
  test('signs and verifies Didit v2 webhook payloads fail-closed on tamper or clock skew', async () => {
    const secret = 'didit-webhook-secret-32-bytes-minimum';
    const nowSec = 1_760_000_000;
    const payload = {
      status: 'Approved',
      session_id: 'sess_ec_001',
      vendor_data: diditVendorDataForCustomer('cust_ana'),
      decision: {
        id_verification: {
          full_name: 'Ana Lucia Paredes',
          document_number: '1719843210',
          issuing_state: 'EC',
        },
      },
    };

    const sig = await signDiditWebhookV2({ body: payload, secret });
    expect(
      await verifyDiditSignatureV2({
        body: payload,
        signature: sig,
        timestamp: String(nowSec - 15),
        secret,
        nowSeconds: nowSec,
      })
    ).toBe(true);

    expect(
      await verifyDiditSignatureV2({
        body: { ...payload, status: 'Declined' },
        signature: sig,
        timestamp: String(nowSec - 15),
        secret,
        nowSeconds: nowSec,
      })
    ).toBe(false);

    expect(
      await verifyDiditSignatureV2({
        body: payload,
        signature: sig,
        timestamp: String(nowSec - 400),
        secret,
        nowSeconds: nowSec,
      })
    ).toBe(false);
  });

  test('creates deterministic mock KYC session and parses verified webhook decision', async () => {
    const secret = 'didit-webhook-secret-test';
    const client = createDiditKycClient({
      mock: true,
      webhookSecret: secret,
      callbackUrl: 'https://approve.pasillo.app',
    });

    const session = await client.createSession({ customerId: 'cust_ec_1' });
    expect(session.mock).toBe(true);
    expect(session.vendorData).toBe('pasillo:cust_ec_1');
    expect(session.verificationUrl).toStartWith('https://approve.pasillo.app/kyc/session/');
    expect(normalizeDiditStatus('In Review')).toBe('in_review');

    const nowSec = 1_760_000_500;
    const body = {
      session_id: session.sessionId,
      status: 'Approved',
      vendor_data: session.vendorData,
      decision: {
        id_verification: {
          first_name: 'María',
          last_name: 'Vera',
          document_number: '0912345678',
          issuing_state: 'EC',
        },
      },
    };
    const signature = await signDiditWebhookV2({ body, secret });
    const verified = await client.verifyWebhook({
      body,
      signature,
      timestamp: String(nowSec),
      nowSeconds: nowSec,
    });
    expect(verified.ok).toBe(true);
    if (verified.ok) {
      expect(verified.summary.status).toBe('approved');
      expect(verified.summary.fullName).toBe('María Vera');
      expect(verified.summary.countryCode).toBe('EC');
    }
  });
});
