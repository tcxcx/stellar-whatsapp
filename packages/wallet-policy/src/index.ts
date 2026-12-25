import type {
  AuthorizationMethod,
  CanonicalTransferIntent,
  FinancialActionKind,
  SupportedWalletNetwork,
  UnderlyingStableAsset,
} from '@stellar-whatsapp/wallet-core';

export interface ScopedSessionKeyGrant {
  readonly sessionId: string;
  readonly customerId: string;
  readonly walletAddress: string;
  readonly allowedNetworks: readonly SupportedWalletNetwork[];
  readonly allowedAssets: readonly UnderlyingStableAsset[];
  readonly allowedBeneficiaryIds: readonly string[];
  readonly maxPerTxCents: number;
  readonly maxPerPeriodCents: number;
  readonly spentInPeriodCents: number;
  readonly periodSeconds: number;
  readonly expiresAt: string;
  readonly revokedAt: string | null;
}

export interface WalletPolicyConfig {
  readonly maxSingleTransferCents: number;
  readonly maxDailyVolumeCents: number;
  readonly dailySpentCents: number;
  readonly requirePasskeyAboveCents: number;
  readonly allowedNetworks: readonly SupportedWalletNetwork[];
  readonly blockedBeneficiaryIds?: readonly string[];
}

export type PolicyDenialCode =
  | 'DENY_PHONE_ONLY_AUTH'
  | 'DENY_ARBITRARY_CONTRACT_CALL'
  | 'DENY_TREASURY_LANE_MIXING'
  | 'DENY_STRONG_AUTH_REQUIRED'
  | 'DENY_INTENT_EXPIRED'
  | 'DENY_NETWORK_NOT_ALLOWED'
  | 'DENY_BENEFICIARY_BLOCKED'
  | 'DENY_SINGLE_TX_LIMIT'
  | 'DENY_DAILY_LIMIT'
  | 'DENY_SESSION_REVOKED'
  | 'DENY_SESSION_EXPIRED'
  | 'DENY_SESSION_SCOPE_MISMATCH'
  | 'DENY_SESSION_CAP_EXCEEDED'
  | 'DENY_NONCE_REPLAYED';

export type PolicyDecision =
  | {
      readonly allowed: true;
      readonly requiredAuth: 'passkey_webauthn' | 'scoped_session_key' | 'guardian_quorum';
    }
  | { readonly allowed: false; readonly code: PolicyDenialCode; readonly reason: string };

const STRONG_AUTH_ACTIONS = new Set<FinancialActionKind>([
  'manage_signers',
  'initiate_recovery',
  'delegate_session_key',
  'update_spending_policy',
]);

export function evaluateWalletPolicy(input: {
  readonly intent: CanonicalTransferIntent;
  readonly authMethod: AuthorizationMethod;
  readonly policy: WalletPolicyConfig;
  readonly sessionGrant?: ScopedSessionKeyGrant | null;
  readonly seenNonces?: ReadonlySet<string>;
  readonly now?: Date;
}): PolicyDecision {
  const now = input.now ?? new Date();
  const { intent, authMethod, policy } = input;

  if (intent.actionKind === 'raw_contract_call') {
    return {
      allowed: false,
      code: 'DENY_ARBITRARY_CONTRACT_CALL',
      reason: 'Arbitrary contract calls are forbidden on financial wallet and MCP tools.',
    };
  }

  if (authMethod === 'whatsapp_phone_only') {
    return {
      allowed: false,
      code: 'DENY_PHONE_ONLY_AUTH',
      reason:
        'WhatsApp phone numbers are never sufficient to authorize transfers or signer changes.',
    };
  }

  if (intent.lane === 'treasury_settlement' && intent.actionKind !== 'cross_chain_cctp_rebalance') {
    return {
      allowed: false,
      code: 'DENY_TREASURY_LANE_MIXING',
      reason: 'Customer transfer intents cannot execute against treasury signing lanes.',
    };
  }

  if (intent.expiresAt <= now.toISOString()) {
    return {
      allowed: false,
      code: 'DENY_INTENT_EXPIRED',
      reason: 'Transaction intent has expired; re-quote and re-simulate before approving.',
    };
  }

  if (input.seenNonces?.has(intent.nonce)) {
    return {
      allowed: false,
      code: 'DENY_NONCE_REPLAYED',
      reason: `Intent nonce "${intent.nonce}" has already been consumed.`,
    };
  }

  if (!policy.allowedNetworks.includes(intent.network)) {
    return {
      allowed: false,
      code: 'DENY_NETWORK_NOT_ALLOWED',
      reason: `Network "${intent.network}" is not permitted by wallet policy.`,
    };
  }

  if (policy.blockedBeneficiaryIds?.includes(intent.beneficiaryId)) {
    return {
      allowed: false,
      code: 'DENY_BENEFICIARY_BLOCKED',
      reason: 'Beneficiary is blocked by compliance or account policy.',
    };
  }

  if (STRONG_AUTH_ACTIONS.has(intent.actionKind)) {
    if (authMethod !== 'passkey_webauthn' && authMethod !== 'guardian_quorum') {
      return {
        allowed: false,
        code: 'DENY_STRONG_AUTH_REQUIRED',
        reason: `Action "${intent.actionKind}" requires WebAuthn passkey or guardian quorum authorization.`,
      };
    }
    return { allowed: true, requiredAuth: authMethod };
  }

  if (intent.displayAmountCents > policy.maxSingleTransferCents) {
    return {
      allowed: false,
      code: 'DENY_SINGLE_TX_LIMIT',
      reason: 'Transfer amount exceeds single-transaction policy limit.',
    };
  }

  if (policy.dailySpentCents + intent.displayAmountCents > policy.maxDailyVolumeCents) {
    return {
      allowed: false,
      code: 'DENY_DAILY_LIMIT',
      reason: 'Transfer amount exceeds rolling daily policy volume limit.',
    };
  }

  if (authMethod === 'scoped_session_key') {
    if (intent.displayAmountCents > policy.requirePasskeyAboveCents) {
      return {
        allowed: false,
        code: 'DENY_STRONG_AUTH_REQUIRED',
        reason:
          'Transfer amount exceeds passkey-free session threshold and requires WebAuthn passkey confirmation.',
      };
    }
    const grant = input.sessionGrant;
    if (!grant) {
      return {
        allowed: false,
        code: 'DENY_SESSION_SCOPE_MISMATCH',
        reason: 'Missing scoped session key grant.',
      };
    }
    if (grant.revokedAt) {
      return {
        allowed: false,
        code: 'DENY_SESSION_REVOKED',
        reason: 'Scoped session key has been revoked.',
      };
    }
    if (grant.expiresAt <= now.toISOString()) {
      return {
        allowed: false,
        code: 'DENY_SESSION_EXPIRED',
        reason: 'Scoped session key has expired.',
      };
    }
    if (
      grant.customerId !== intent.customerId ||
      grant.walletAddress !== intent.walletAddress ||
      !grant.allowedNetworks.includes(intent.network) ||
      !grant.allowedAssets.includes(intent.asset) ||
      !grant.allowedBeneficiaryIds.includes(intent.beneficiaryId)
    ) {
      return {
        allowed: false,
        code: 'DENY_SESSION_SCOPE_MISMATCH',
        reason:
          'Transfer falls outside scoped session key chain, asset, wallet, or beneficiary allowlist.',
      };
    }
    if (
      intent.displayAmountCents > grant.maxPerTxCents ||
      grant.spentInPeriodCents + intent.displayAmountCents > grant.maxPerPeriodCents
    ) {
      return {
        allowed: false,
        code: 'DENY_SESSION_CAP_EXCEEDED',
        reason: 'Transfer exceeds scoped session key per-transaction or period spend cap.',
      };
    }
    return { allowed: true, requiredAuth: 'scoped_session_key' };
  }

  return { allowed: true, requiredAuth: authMethod };
}
