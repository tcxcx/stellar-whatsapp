import type {
  AuthorizationMethod,
  CanonicalTransferIntent,
  FinancialActionKind,
  SupportedWalletNetwork,
  UnderlyingStableAsset,
} from './types';

export interface ScopedSessionKeyGrant {
  readonly sessionId: string;
  readonly customerId: string;
  readonly walletAddress: string;
  readonly allowedNetworks: readonly SupportedWalletNetwork[];
  readonly allowedAssets: readonly UnderlyingStableAsset[];
  readonly allowedBeneficiaryIds: readonly string[];
  readonly allowedCorridors?: readonly string[];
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
  'update_treasury_policy',
  'delete_account',
]);

const TREASURY_LANE_ALLOWED_ACTIONS = new Set<FinancialActionKind>([
  'update_treasury_policy',
  'cross_chain_cctp_rebalance',
  'cross_chain_treasury_transfer',
]);

function isSessionGrantTargetAllowed(
  grant: ScopedSessionKeyGrant,
  beneficiaryId: string,
  corridor?: string
): boolean {
  const hasBeneficiaryList = grant.allowedBeneficiaryIds.length > 0;
  const hasCorridorList = (grant.allowedCorridors?.length ?? 0) > 0;

  if (!hasBeneficiaryList && !hasCorridorList) {
    return false;
  }

  const beneficiaryAllowed = hasBeneficiaryList
    ? grant.allowedBeneficiaryIds.includes('*') ||
      grant.allowedBeneficiaryIds.includes(beneficiaryId)
    : true;
  if (!beneficiaryAllowed) {
    return false;
  }

  if (!hasCorridorList) {
    return true;
  }

  const normalizedCorridor = corridor?.trim().toUpperCase();
  return Boolean(
    grant.allowedCorridors?.some((allowed) => {
      const normalizedAllowed = allowed.trim().toUpperCase();
      return (
        normalizedAllowed === '*' ||
        (normalizedCorridor !== undefined &&
          normalizedCorridor.length > 0 &&
          normalizedAllowed === normalizedCorridor)
      );
    })
  );
}

export function evaluateWalletPolicy(input: {
  readonly intent: CanonicalTransferIntent;
  readonly authMethod: AuthorizationMethod;
  readonly policy: WalletPolicyConfig;
  readonly policyAmountCents?: number;
  readonly sessionGrant?: ScopedSessionKeyGrant | null;
  readonly corridor?: string;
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

  if (
    intent.lane === 'treasury_settlement' &&
    !TREASURY_LANE_ALLOWED_ACTIONS.has(intent.actionKind)
  ) {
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
    if (intent.displayAmountCents <= 0) {
      return { allowed: true, requiredAuth: authMethod };
    }
  }

  const policyAmount = input.policyAmountCents ?? intent.displayAmountCents;
  if (
    !Number.isSafeInteger(policyAmount) ||
    policyAmount < 0 ||
    policyAmount > policy.maxSingleTransferCents
  ) {
    return {
      allowed: false,
      code: 'DENY_SINGLE_TX_LIMIT',
      reason: 'Transfer amount exceeds single-transaction policy limit.',
    };
  }

  if (policyAmount > 0 && policy.dailySpentCents + policyAmount > policy.maxDailyVolumeCents) {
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
      !isSessionGrantTargetAllowed(grant, intent.beneficiaryId, input.corridor)
    ) {
      return {
        allowed: false,
        code: 'DENY_SESSION_SCOPE_MISMATCH',
        reason:
          'Transfer falls outside scoped session key chain, asset, wallet, corridor, or beneficiary allowlist.',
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
