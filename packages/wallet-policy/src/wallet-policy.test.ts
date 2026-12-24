import { describe, expect, test } from 'bun:test';
import type { CanonicalTransferIntent } from '@stellar-whatsapp/wallet-core';
import { evaluateWalletPolicy, type ScopedSessionKeyGrant, type WalletPolicyConfig } from './index';

const BASE_NOW = new Date('2026-12-24T20:00:00.000Z');

const BASE_INTENT: CanonicalTransferIntent = {
  intentId: 'wint_policy_1',
  customerId: 'cust_ana',
  lane: 'customer_self_custody',
  actionKind: 'fiat_remittance_payout',
  family: 'stellar',
  network: 'stellar-testnet',
  walletAddress: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
  asset: 'USDC',
  assetDecimals: 7,
  recipientAddress: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
  beneficiaryId: 'ben_mama_quito',
  amountMinor: '2000000000',
  feeMinor: '8000000',
  displayCurrency: 'USD',
  displayAmountCents: 20_000,
  displayFeeCents: 80,
  nonce: 'n_1',
  expiresAt: '2026-12-24T20:05:00.000Z',
  createdAt: '2026-12-24T20:00:00.000Z',
};

const BASE_POLICY: WalletPolicyConfig = {
  maxSingleTransferCents: 100_000,
  maxDailyVolumeCents: 250_000,
  dailySpentCents: 0,
  requirePasskeyAboveCents: 5_000,
  allowedNetworks: ['stellar-testnet', 'arc-testnet', 'avalanche-fuji'],
};

const BASE_SESSION: ScopedSessionKeyGrant = {
  sessionId: 'sess_micro_1',
  customerId: 'cust_ana',
  walletAddress: BASE_INTENT.walletAddress,
  allowedNetworks: ['stellar-testnet'],
  allowedAssets: ['USDC'],
  allowedBeneficiaryIds: ['ben_mama_quito'],
  maxPerTxCents: 2_500,
  maxPerPeriodCents: 5_000,
  spentInPeriodCents: 1_000,
  periodSeconds: 86_400,
  expiresAt: '2026-12-25T20:00:00.000Z',
  revokedAt: null,
};

describe('@stellar-whatsapp/wallet-policy', () => {
  test('denies phone-only auth, arbitrary contract calls, treasury mixing, and signer changes on session keys', () => {
    expect(
      evaluateWalletPolicy({
        intent: BASE_INTENT,
        authMethod: 'whatsapp_phone_only',
        policy: BASE_POLICY,
        now: BASE_NOW,
      })
    ).toMatchObject({ allowed: false, code: 'DENY_PHONE_ONLY_AUTH' });

    expect(
      evaluateWalletPolicy({
        intent: { ...BASE_INTENT, actionKind: 'raw_contract_call' },
        authMethod: 'passkey_webauthn',
        policy: BASE_POLICY,
        now: BASE_NOW,
      })
    ).toMatchObject({ allowed: false, code: 'DENY_ARBITRARY_CONTRACT_CALL' });

    expect(
      evaluateWalletPolicy({
        intent: { ...BASE_INTENT, lane: 'treasury_settlement' },
        authMethod: 'passkey_webauthn',
        policy: BASE_POLICY,
        now: BASE_NOW,
      })
    ).toMatchObject({ allowed: false, code: 'DENY_TREASURY_LANE_MIXING' });

    expect(
      evaluateWalletPolicy({
        intent: { ...BASE_INTENT, actionKind: 'manage_signers' },
        authMethod: 'scoped_session_key',
        policy: BASE_POLICY,
        sessionGrant: BASE_SESSION,
        now: BASE_NOW,
      })
    ).toMatchObject({ allowed: false, code: 'DENY_STRONG_AUTH_REQUIRED' });
  });

  test('allows $200 remittance with passkey and enforces scoped session key limits, beneficiaries, and revocation', () => {
    expect(
      evaluateWalletPolicy({
        intent: BASE_INTENT,
        authMethod: 'passkey_webauthn',
        policy: BASE_POLICY,
        now: BASE_NOW,
      })
    ).toEqual({ allowed: true, requiredAuth: 'passkey_webauthn' });

    const microIntent: CanonicalTransferIntent = {
      ...BASE_INTENT,
      displayAmountCents: 2_000,
      amountMinor: '200000000',
    };
    expect(
      evaluateWalletPolicy({
        intent: microIntent,
        authMethod: 'scoped_session_key',
        policy: BASE_POLICY,
        sessionGrant: BASE_SESSION,
        now: BASE_NOW,
      })
    ).toEqual({ allowed: true, requiredAuth: 'scoped_session_key' });

    expect(
      evaluateWalletPolicy({
        intent: { ...microIntent, beneficiaryId: 'ben_unlisted' },
        authMethod: 'scoped_session_key',
        policy: BASE_POLICY,
        sessionGrant: BASE_SESSION,
        now: BASE_NOW,
      })
    ).toMatchObject({ allowed: false, code: 'DENY_SESSION_SCOPE_MISMATCH' });

    expect(
      evaluateWalletPolicy({
        intent: microIntent,
        authMethod: 'scoped_session_key',
        policy: BASE_POLICY,
        sessionGrant: { ...BASE_SESSION, revokedAt: '2026-12-24T19:59:00.000Z' },
        now: BASE_NOW,
      })
    ).toMatchObject({ allowed: false, code: 'DENY_SESSION_REVOKED' });
  });
});
