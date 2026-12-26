export type WalletChainFamily = 'stellar' | 'evm';

export type SupportedWalletNetwork =
  | 'stellar-testnet'
  | 'stellar-mainnet'
  | 'arc-testnet'
  | 'arc-mainnet'
  | 'avalanche-fuji'
  | 'avalanche-mainnet';

export type MulticurrencyWalletNetwork =
  | 'stellar-testnet'
  | 'stellar-mainnet'
  | 'arc-testnet'
  | 'arc-mainnet';

export const SUPPORTED_MULTICURRENCY_CODES = [
  'USD',
  'EUR',
  'MXN',
  'BRL',
  'GBP',
  'JPY',
  'CAD',
  'AUD',
  'CHF',
  'KRW',
  'SEK',
  'ZAR',
  'PHP',
] as const;

export type SupportedMulticurrencyCode = (typeof SUPPORTED_MULTICURRENCY_CODES)[number];

export type UnderlyingStableAsset = 'USDC' | 'EURC' | 'XLM';
export type CustomerDisplayCurrency = 'USD' | 'EUR';

export type WalletLane = 'customer_self_custody' | 'treasury_settlement';

export type AuthorizationMode = 'read_only' | 'explicit_user_approval' | 'scoped_delegated';

export const DEFAULT_AUTHORIZATION_MODE: AuthorizationMode = 'explicit_user_approval';

export type AuthorizationMethod =
  | 'passkey_webauthn'
  | 'scoped_session_key'
  | 'guardian_quorum'
  | 'whatsapp_phone_only';

export type FinancialActionKind =
  | 'fiat_remittance_payout'
  | 'p2p_fiat_transfer'
  | 'cross_chain_cctp_rebalance'
  | 'claimable_payment_link'
  | 'yield_deposit'
  | 'yield_withdraw'
  | 'anchor_cashout'
  | 'update_spending_policy'
  | 'manage_signers'
  | 'initiate_recovery'
  | 'delegate_session_key'
  | 'raw_contract_call';

export interface PasskeyPublicCredential {
  readonly credentialId: string;
  readonly publicKeySpkiBase64Url: string;
  readonly rpId: string;
  readonly counter: number;
  readonly createdAt: string;
}

export interface PasskeyAssertionProof {
  readonly credentialId: string;
  readonly clientDataJSONBase64Url: string;
  readonly authenticatorDataBase64Url: string;
  readonly signatureBase64Url: string;
  readonly expectedOrigin: string;
  readonly expectedRpId: string;
}

export interface WalletAccountRecord {
  readonly accountId: string;
  readonly customerId: string;
  readonly lane: WalletLane;
  readonly family: WalletChainFamily;
  readonly network: SupportedWalletNetwork;
  readonly address: string;
  readonly contractVersion: string;
  readonly codeHashOrWasmHash: string;
  readonly primaryPasskeyId: string;
  readonly recoveryGuardianIds: readonly string[];
  readonly deployed: boolean;
  readonly createdAt: string;
}

export interface AssetBalance {
  readonly asset: UnderlyingStableAsset;
  readonly decimals: number;
  readonly rawAmount: string;
  readonly displayCurrency: CustomerDisplayCurrency;
  readonly displayAmountCents: number;
}

export interface CustomerFiatBalanceSummary {
  readonly customerId: string;
  readonly primaryCurrency: CustomerDisplayCurrency;
  readonly totalAvailableCents: number;
  readonly currencies: ReadonlyArray<{
    readonly currency: CustomerDisplayCurrency;
    readonly availableCents: number;
  }>;
  readonly updatedAt: string;
}

export interface DualWalletIdentity {
  readonly customerId: string;
  readonly passkeyCredentialId: string;
  readonly stellarAccount: WalletAccountRecord;
  readonly arcAccount: WalletAccountRecord;
}

export interface ForeignCurrencyHolding {
  readonly currencyCode: string;
  readonly tokenSymbol: string;
  readonly network: MulticurrencyWalletNetwork;
  readonly decimals: number;
  readonly rawAmount: string;
  readonly displayAmount: string;
  readonly usdEquivalentCents: number;
  readonly synthetic: false;
}

export interface UnifiedCurrencyBalance {
  readonly currencyCode: string;
  readonly displayAmount: string;
  readonly usdEquivalentCents: number;
  readonly displayLabel: string;
}

export interface UnifiedMulticurrencyPortfolio {
  readonly customerId: string;
  readonly totalUsdEquivalentCents: number;
  readonly balances: readonly UnifiedCurrencyBalance[];
  readonly updatedAt: string;
}

export interface CanonicalTransferIntent {
  readonly intentId: string;
  readonly customerId: string;
  readonly lane: WalletLane;
  readonly actionKind: FinancialActionKind;
  readonly family: WalletChainFamily;
  readonly network: SupportedWalletNetwork;
  readonly walletAddress: string;
  readonly asset: UnderlyingStableAsset;
  readonly assetDecimals: 6 | 7;
  readonly recipientAddress: string;
  readonly recipientMemo?: string;
  readonly beneficiaryId: string;
  readonly amountMinor: string;
  readonly feeMinor: string;
  readonly displayCurrency: CustomerDisplayCurrency;
  readonly displayAmountCents: number;
  readonly displayFeeCents: number;
  readonly nonce: string;
  readonly expiresAt: string;
  readonly createdAt: string;
}

export interface PreparedTransaction {
  readonly intent: CanonicalTransferIntent;
  readonly intentHash: string;
  readonly unsignedPayload: string;
  readonly payloadEncoding: 'soroban-auth-xdr' | 'erc4337-userop-json' | 'cctp-v2-burn-json';
  readonly sponsorMode: 'oz-channels' | 'arc-usdc-paymaster' | 'treasury-bridge';
}

export interface TransactionSimulationResult {
  readonly ok: boolean;
  readonly intentHash: string;
  readonly estimatedFeeStroopsOrWei: string;
  readonly sponsorAbsorbsGas: boolean;
  readonly expectedBalanceDeltaMinor: string;
  readonly warnings: readonly string[];
  readonly error?: string;
  readonly simulatedAt: string;
}

export interface SubmittedTransactionResult {
  readonly intentId: string;
  readonly intentHash: string;
  readonly network: SupportedWalletNetwork;
  readonly txHash: string;
  readonly ledgerOrBlock?: number;
  readonly status: 'submitted' | 'confirmed' | 'failed';
  readonly explorerUrl: string;
  readonly submittedAt: string;
}

export interface TransactionStatusResult {
  readonly txHash: string;
  readonly network: SupportedWalletNetwork;
  readonly status: 'pending' | 'confirmed' | 'failed';
  readonly ledgerOrBlock?: number;
  readonly confirmedAt?: string;
  readonly failureReason?: string;
}

export interface RecoveryPlanRequest {
  readonly customerId: string;
  readonly accountAddress: string;
  readonly network: SupportedWalletNetwork;
  readonly newPasskey: PasskeyPublicCredential;
  readonly guardianApprovals: readonly string[];
  readonly timelockSeconds: number;
  readonly reason: 'lost_device' | 'phone_reassignment' | 'compromised_passkey';
}

export interface RecoveryPlanResult {
  readonly recoveryId: string;
  readonly status: 'timelocked' | 'ready' | 'executed' | 'cancelled';
  readonly executableAfter: string;
  readonly unsignedRecoveryPayload: string;
}

export interface WalletDiscoveryQuery {
  readonly customerId?: string;
  readonly externalChannelIdHash?: string;
  readonly family?: WalletChainFamily;
  readonly network?: SupportedWalletNetwork;
}

export interface WalletDiscoveryResult {
  readonly found: boolean;
  readonly accounts: readonly WalletAccountRecord[];
}

export interface AuthorizationRequest {
  readonly intentId: string;
  readonly intentHash: string;
  readonly mode: AuthorizationMode;
  readonly customerId: string;
  readonly requiredAuth: 'passkey_webauthn' | 'scoped_session_key' | 'guardian_quorum';
  readonly approvalUrl: string;
  readonly expiresAt: string;
}

export interface AuthorizationVerificationResult {
  readonly ok: boolean;
  readonly mode: AuthorizationMode;
  readonly intentHash: string;
  readonly signCount?: number;
  readonly reason?: string;
}

export interface SessionKeyDelegationRequest {
  readonly customerId: string;
  readonly accountAddress: string;
  readonly network: SupportedWalletNetwork;
  readonly delegatePublicKey: string;
  readonly allowedAssets: readonly UnderlyingStableAsset[];
  readonly allowedBeneficiaryIds: readonly string[];
  readonly maxPerTxCents: number;
  readonly maxPerPeriodCents: number;
  readonly periodSeconds: number;
  readonly expiresAt: string;
}

export interface SessionKeyDelegationResult {
  readonly sessionId: string;
  readonly contextRuleId?: number;
  readonly onChainEnforced: boolean;
  readonly unsignedDelegationPayload: string;
  readonly expiresAt: string;
}

export interface SessionKeyRevocationRequest {
  readonly customerId: string;
  readonly accountAddress: string;
  readonly network: SupportedWalletNetwork;
  readonly sessionId: string;
  readonly contextRuleId?: number;
  readonly remainingDefaultAdminRules: number;
  readonly remainingActiveAdminSigners: number;
}

export interface SessionKeyRevocationResult {
  readonly sessionId: string;
  readonly method: 'remove_context_rule' | 'uninstall_plugin' | 'policy_revoke';
  readonly unsignedRevocationPayload: string;
  readonly revokedAt: string;
}

export interface ReconciliationRecord {
  readonly reconciliationId: string;
  readonly intentId: string;
  readonly intentHash: string;
  readonly customerId: string;
  readonly onChainNetwork: SupportedWalletNetwork;
  readonly onChainTxHash: string;
  readonly onChainStatus: 'pending' | 'confirmed' | 'failed';
  readonly fiatPayoutProvider: 'stellar_sep24_anchor' | 'stellar_direct' | 'arc_fx_bridge';
  readonly fiatPayoutReference?: string;
  readonly fiatPayoutStatus: 'pending' | 'submitted' | 'paid' | 'failed';
  readonly sendAmountCents: number;
  readonly feeAmountCents: number;
  readonly receiveAmountCents: number;
  readonly reconciledAt: string;
}

export interface AuditTrailEntry {
  readonly eventId: string;
  readonly traceId: string;
  readonly actorId: string;
  readonly authorizationMode: AuthorizationMode;
  readonly action: string;
  readonly intentHash?: string;
  readonly txHash?: string;
  readonly createdAt: string;
}

export interface WalletAdapter {
  readonly family: WalletChainFamily;
  readonly supportedNetworks: readonly SupportedWalletNetwork[];
  createAccount(input: {
    readonly customerId: string;
    readonly network: SupportedWalletNetwork;
    readonly passkey: PasskeyPublicCredential;
    readonly recoveryGuardianIds?: readonly string[];
  }): Promise<WalletAccountRecord>;
  discoverWallet?(input: WalletDiscoveryQuery): Promise<WalletDiscoveryResult>;
  getBalances(input: { readonly account: WalletAccountRecord }): Promise<readonly AssetBalance[]>;
  prepareTransaction(input: {
    readonly account: WalletAccountRecord;
    readonly intent: CanonicalTransferIntent;
  }): Promise<PreparedTransaction>;
  simulateTransaction(input: {
    readonly prepared: PreparedTransaction;
  }): Promise<TransactionSimulationResult>;
  submitTransaction(input: {
    readonly prepared: PreparedTransaction;
    readonly simulation: TransactionSimulationResult;
    readonly authorization:
      | { readonly method: 'passkey_webauthn'; readonly proof: PasskeyAssertionProof }
      | {
          readonly method: 'scoped_session_key';
          readonly sessionId: string;
          readonly signatureHex: string;
        };
  }): Promise<SubmittedTransactionResult>;
  delegateSessionKey?(input: SessionKeyDelegationRequest): Promise<SessionKeyDelegationResult>;
  revokeSessionKey?(input: SessionKeyRevocationRequest): Promise<SessionKeyRevocationResult>;
  initiateRecovery(input: RecoveryPlanRequest): Promise<RecoveryPlanResult>;
  getTransactionStatus(input: {
    readonly network: SupportedWalletNetwork;
    readonly txHash: string;
  }): Promise<TransactionStatusResult>;
}
