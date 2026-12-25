import type {
  ApprovalStatus,
  BeneficiaryDeliveryRail,
  ChannelKind,
  FxRateAlertDirection,
  FxRateAlertStatus,
  InboundDepositNetwork,
  InboundDepositSource,
  OpsItemStatus,
  ReferralStatus,
  ServiceOrderKind,
  SessionDelegationScopeKind,
  SessionDelegationStatus,
  WalletApprovalSessionKind,
  WhatsAppTurnRole,
  WorkspaceRole,
} from './schema';

export interface WorkspaceRecord {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly plan: string;
  readonly currency: string;
  readonly createdAt: string;
}

export interface UserRecord {
  readonly id: string;
  readonly email: string;
  readonly displayName: string;
  readonly createdAt: string;
}

export interface WorkspaceMembershipRecord {
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly role: WorkspaceRole;
  readonly plan: string;
  readonly currency: string;
}

export interface ChannelIdentityRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly userId: string;
  readonly channel: ChannelKind;
  readonly externalUserId: string;
  readonly displayName: string | null;
  readonly isActiveWorkspace: boolean;
  readonly optedOutAt: string | null;
  readonly createdAt: string;
}

export interface ChannelOtpRecord {
  readonly id: string;
  readonly channel: ChannelKind;
  readonly externalUserId: string;
  readonly email: string;
  readonly codeHash: string;
  readonly attempts: number;
  readonly expiresAt: string;
  readonly consumedAt: string | null;
  readonly createdAt: string;
}

export interface OpsItemRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly createdByUserId: string;
  readonly kind: string;
  readonly title: string;
  readonly counterparty: string | null;
  readonly amountCents: number;
  readonly currency: string;
  readonly status: OpsItemStatus;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface PendingApprovalRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly createdByUserId: string;
  readonly actionType: string;
  readonly summary: string;
  readonly amountCents: number;
  readonly currency: string;
  readonly payload: Record<string, unknown>;
  readonly status: ApprovalStatus;
  readonly sourceChannel: string;
  readonly decidedByUserId: string | null;
  readonly decidedAt: string | null;
  readonly expiresAt: string;
  readonly createdAt: string;
}

export interface ApprovalIntentRecord {
  readonly id: string;
  readonly approvalId: string;
  readonly workspaceId: string;
  readonly userId: string;
  readonly tokenHash: string;
  readonly channel: string;
  readonly channelThreadId: string | null;
  readonly expiresAt: string;
  readonly consumedAt: string | null;
  readonly createdAt: string;
}

export interface AuditEventRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly actorUserId: string | null;
  readonly category: string;
  readonly action: string;
  readonly targetType: string;
  readonly targetId: string;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: string;
}

export interface CustomerWalletRecord {
  readonly customerId: string;
  readonly workspaceId: string;
  readonly whatsappUserId: string | null;
  readonly displayName: string | null;
  readonly stellarNetwork: string;
  readonly stellarAddress: string;
  readonly stellarDeployed: boolean;
  readonly arcNetwork: string;
  readonly arcAddress: string;
  readonly arcDeployed: boolean;
  readonly passkeyCredentialId: string;
  readonly passkeyPublicKeySpki: string;
  readonly passkeyRpId: string;
  readonly passkeyCounter: number;
  readonly holdings: ReadonlyArray<Record<string, unknown>>;
  readonly locale: string | null;
  readonly onchainPolicy: Record<string, unknown>;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface WalletApprovalSessionRecord {
  readonly intentId: string;
  readonly approvalId: string | null;
  readonly workspaceId: string;
  readonly customerId: string;
  readonly sessionKind: WalletApprovalSessionKind;
  readonly tokenHash: string;
  readonly channelThreadId: string | null;
  readonly recipientDisplayName: string;
  readonly bankDisplayName: string;
  readonly destinationCity: string;
  readonly prepared: Record<string, unknown>;
  readonly simulation: Record<string, unknown>;
  readonly steps: ReadonlyArray<Record<string, unknown>>;
  readonly executionResult: Record<string, unknown> | null;
  readonly locale: string | null;
  readonly expiresAt: string;
  readonly consumedAt: string | null;
  readonly createdAt: string;
}

export interface FxConversionStoreRecord {
  readonly conversionId: string;
  readonly idempotencyKey: string;
  readonly payload: Record<string, unknown>;
  readonly updatedAt: string;
  readonly createdAt: string;
}

export interface CustomerComplianceRecord {
  readonly customerId: string;
  readonly diditSessionId: string | null;
  readonly kycStatus: string;
  readonly fullName: string | null;
  readonly documentNumber: string | null;
  readonly countryCode: string | null;
  readonly lastTransactionId: string | null;
  readonly lastTransactionStatus: string | null;
  readonly lastTransactionScore: number | null;
  readonly lastTransactionRules: ReadonlyArray<Record<string, unknown>>;
  readonly walletAlerts: ReadonlyArray<Record<string, unknown>>;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface UpsertCustomerComplianceInput {
  readonly customerId: string;
  readonly diditSessionId?: string | null;
  readonly kycStatus?: string;
  readonly fullName?: string | null;
  readonly documentNumber?: string | null;
  readonly countryCode?: string | null;
  readonly lastTransactionId?: string | null;
  readonly lastTransactionStatus?: string | null;
  readonly lastTransactionScore?: number | null;
  readonly lastTransactionRules?: ReadonlyArray<Record<string, unknown>>;
  readonly walletAlerts?: ReadonlyArray<Record<string, unknown>>;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export type UpsertCustomerWalletInput = Omit<
  CustomerWalletRecord,
  'locale' | 'onchainPolicy' | 'createdAt' | 'updatedAt'
> & {
  readonly locale?: string | null;
  readonly onchainPolicy?: Record<string, unknown>;
  readonly createdAt?: string;
  readonly updatedAt?: string;
};

export type SaveWalletApprovalSessionInput = Omit<
  WalletApprovalSessionRecord,
  'locale' | 'createdAt'
> & {
  readonly locale?: string | null;
  readonly createdAt?: string;
};

export interface ConsumeWalletApprovalSessionInput {
  readonly intentId: string;
  readonly tokenHash: string;
  readonly nowIso: string;
  readonly executionResult?: Record<string, unknown> | null;
}

export interface SaveFxConversionInput {
  readonly conversionId: string;
  readonly idempotencyKey: string;
  readonly payload: Record<string, unknown>;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface InboundDepositRecord {
  readonly id: string;
  readonly customerId: string;
  readonly workspaceId: string;
  readonly network: InboundDepositNetwork;
  readonly asset: string;
  readonly amountMinor: string;
  readonly amountDisplayCents: number;
  readonly currency: string;
  readonly txHash: string;
  readonly logIndex: number;
  readonly senderAddress: string | null;
  readonly source: InboundDepositSource;
  readonly notifiedAt: string | null;
  readonly whatsappMessageId: string | null;
  readonly createdAt: string;
}

export interface RecordInboundDepositInput {
  readonly id?: string;
  readonly customerId: string;
  readonly workspaceId: string;
  readonly network: InboundDepositNetwork;
  readonly asset: string;
  readonly amountMinor: string;
  readonly amountDisplayCents: number;
  readonly currency: string;
  readonly txHash: string;
  readonly logIndex?: number;
  readonly senderAddress?: string | null;
  readonly source: InboundDepositSource;
  readonly createdAt?: string;
}

export interface RecordInboundDepositResult {
  readonly record: InboundDepositRecord;
  readonly created: boolean;
}

export interface MarkInboundDepositNotifiedInput {
  readonly notifiedAt: string;
  readonly whatsappMessageId?: string | null;
}

export interface ClaimablePaymentLinkRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly senderCustomerId: string;
  readonly kind: string;
  readonly claimCodeHash: string;
  readonly recipientHint: string | null;
  readonly assetCode: string;
  readonly amountCents: number;
  readonly currency: string;
  readonly escrowMode: string;
  readonly onchainEscrowId: string | null;
  readonly status: string;
  readonly txHash: string | null;
  readonly claimTxHash: string | null;
  readonly claimedByCustomerId: string | null;
  readonly expiresAt: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SaveClaimablePaymentLinkInput {
  readonly id?: string;
  readonly workspaceId: string;
  readonly senderCustomerId: string;
  readonly kind?: string;
  readonly claimCodeHash: string;
  readonly recipientHint?: string | null;
  readonly assetCode?: string;
  readonly amountCents: number;
  readonly currency?: string;
  readonly escrowMode?: string;
  readonly onchainEscrowId?: string | null;
  readonly status?: string;
  readonly txHash?: string | null;
  readonly claimTxHash?: string | null;
  readonly claimedByCustomerId?: string | null;
  readonly expiresAt: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface UpdateClaimablePaymentLinkStatusPatch {
  readonly status?: string;
  readonly escrowMode?: string;
  readonly onchainEscrowId?: string | null;
  readonly txHash?: string | null;
  readonly claimTxHash?: string | null;
  readonly claimedByCustomerId?: string | null;
  readonly expiresAt?: string;
  readonly updatedAt?: string;
}

export interface WalletGuardianRecord {
  readonly id: string;
  readonly customerId: string;
  readonly guardianLabel: string;
  readonly guardianWaId: string | null;
  readonly signerKey: string;
  readonly policyType: string;
  readonly contextRuleId: number | null;
  readonly weight: number;
  readonly status: string;
  readonly recoveryStatus: string | null;
  readonly recoveryUnlockAt: string | null;
  readonly recoveryNewPasskeySpki: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface UpsertWalletGuardianInput {
  readonly id?: string;
  readonly customerId: string;
  readonly guardianLabel: string;
  readonly guardianWaId?: string | null;
  readonly signerKey: string;
  readonly policyType?: string;
  readonly contextRuleId?: number | null;
  readonly weight?: number;
  readonly status?: string;
  readonly recoveryStatus?: string | null;
  readonly recoveryUnlockAt?: string | null;
  readonly recoveryNewPasskeySpki?: string | null;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface UpdateWalletGuardianStatusPatch {
  readonly guardianLabel?: string;
  readonly guardianWaId?: string | null;
  readonly signerKey?: string;
  readonly policyType?: string;
  readonly contextRuleId?: number | null;
  readonly weight?: number;
  readonly status?: string;
  readonly recoveryStatus?: string | null;
  readonly recoveryUnlockAt?: string | null;
  readonly recoveryNewPasskeySpki?: string | null;
  readonly updatedAt?: string;
}

export interface AnchorSessionRecord {
  readonly id: string;
  readonly customerId: string;
  readonly workspaceId: string;
  readonly anchorDomain: string;
  readonly kind: string;
  readonly externalTxId: string | null;
  readonly interactiveUrl: string | null;
  readonly assetCode: string;
  readonly amountCents: number;
  readonly status: string;
  readonly memo: string | null;
  readonly stellarTxHash: string | null;
  readonly expiresAt: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SaveAnchorSessionInput {
  readonly id?: string;
  readonly customerId: string;
  readonly workspaceId: string;
  readonly anchorDomain: string;
  readonly kind: string;
  readonly externalTxId?: string | null;
  readonly interactiveUrl?: string | null;
  readonly assetCode?: string;
  readonly amountCents?: number;
  readonly status?: string;
  readonly memo?: string | null;
  readonly stellarTxHash?: string | null;
  readonly expiresAt: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface UpdateAnchorSessionStatusPatch {
  readonly status?: string;
  readonly externalTxId?: string | null;
  readonly interactiveUrl?: string | null;
  readonly assetCode?: string;
  readonly amountCents?: number;
  readonly memo?: string | null;
  readonly stellarTxHash?: string | null;
  readonly expiresAt?: string;
  readonly updatedAt?: string;
}

export interface YieldPositionRecord {
  readonly id: string;
  readonly customerId: string;
  readonly protocol: string;
  readonly vaultAddress: string;
  readonly assetCode: string;
  readonly principalUnits: string;
  readonly sharesUnits: string;
  readonly usdEquivalentCents: number;
  readonly apyBps: number;
  readonly lastTxHash: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface UpsertYieldPositionInput {
  readonly id?: string;
  readonly customerId: string;
  readonly protocol: string;
  readonly vaultAddress: string;
  readonly assetCode?: string;
  readonly principalUnits?: string;
  readonly sharesUnits?: string;
  readonly usdEquivalentCents?: number;
  readonly apyBps?: number;
  readonly lastTxHash?: string | null;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface FxRateAlertRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly customerId: string;
  readonly whatsappUserId: string | null;
  readonly baseCurrency: string;
  readonly quoteCurrency: string;
  readonly direction: FxRateAlertDirection;
  readonly targetRateMicros: number;
  readonly status: FxRateAlertStatus;
  readonly cooldownUntil: string | null;
  readonly lastTriggeredAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreateFxRateAlertInput {
  readonly id?: string;
  readonly workspaceId: string;
  readonly customerId: string;
  readonly whatsappUserId?: string | null;
  readonly baseCurrency: string;
  readonly quoteCurrency: string;
  readonly direction: FxRateAlertDirection;
  readonly targetRateMicros: number;
  readonly status?: FxRateAlertStatus;
  readonly cooldownUntil?: string | null;
  readonly lastTriggeredAt?: string | null;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface ListFxRateAlertsFilter {
  readonly customerId?: string;
  readonly status?: FxRateAlertStatus;
  readonly baseCurrency?: string;
  readonly quoteCurrency?: string;
}

export interface UpdateFxRateAlertPatch {
  readonly whatsappUserId?: string | null;
  readonly direction?: FxRateAlertDirection;
  readonly targetRateMicros?: number;
  readonly status?: FxRateAlertStatus;
  readonly cooldownUntil?: string | null;
  readonly lastTriggeredAt?: string | null;
  readonly updatedAt?: string;
}

export interface BeneficiaryRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly customerId: string;
  readonly fullName: string;
  readonly countryCode: string;
  readonly city: string | null;
  readonly deliveryRail: BeneficiaryDeliveryRail;
  readonly bankCode: string | null;
  readonly bankName: string | null;
  readonly accountType: string | null;
  readonly accountNumber: string | null;
  readonly documentId: string | null;
  readonly walletProvider: string | null;
  readonly phoneNumber: string | null;
  readonly pickupPartner: string | null;
  readonly metadata: Record<string, unknown>;
  readonly lastUsedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface UpsertBeneficiaryInput {
  readonly id?: string;
  readonly workspaceId: string;
  readonly customerId: string;
  readonly fullName: string;
  readonly countryCode: string;
  readonly city?: string | null;
  readonly deliveryRail?: BeneficiaryDeliveryRail;
  readonly bankCode?: string | null;
  readonly bankName?: string | null;
  readonly accountType?: string | null;
  readonly accountNumber?: string | null;
  readonly documentId?: string | null;
  readonly walletProvider?: string | null;
  readonly phoneNumber?: string | null;
  readonly pickupPartner?: string | null;
  readonly metadata?: Record<string, unknown>;
  readonly lastUsedAt?: string | null;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface RemittanceSettlementRecord {
  readonly settlementId: string;
  readonly workspaceId: string;
  readonly customerId: string;
  readonly quoteId: string;
  readonly beneficiaryId: string | null;
  readonly corridor: string;
  readonly deliveryRail: BeneficiaryDeliveryRail;
  readonly sendCurrency: string;
  readonly receiveCurrency: string;
  readonly sendAmountCents: number;
  readonly feeCents: number;
  readonly receiveAmountCents: number;
  readonly fxRate: string;
  readonly sourceChain: string;
  readonly walletTxHash: string | null;
  readonly idempotencyKey: string;
  readonly status: string;
  readonly referenceCode: string;
  readonly providerName: string | null;
  readonly providerReference: string | null;
  readonly receiptUrl: string | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SaveRemittanceSettlementInput {
  readonly settlementId?: string;
  readonly workspaceId: string;
  readonly customerId: string;
  readonly quoteId: string;
  readonly beneficiaryId?: string | null;
  readonly corridor: string;
  readonly deliveryRail?: BeneficiaryDeliveryRail;
  readonly sendCurrency: string;
  readonly receiveCurrency: string;
  readonly sendAmountCents: number;
  readonly feeCents: number;
  readonly receiveAmountCents: number;
  readonly fxRate?: string;
  readonly sourceChain?: string;
  readonly walletTxHash?: string | null;
  readonly idempotencyKey: string;
  readonly status?: string;
  readonly referenceCode?: string;
  readonly providerName?: string | null;
  readonly providerReference?: string | null;
  readonly receiptUrl?: string | null;
  readonly errorCode?: string | null;
  readonly errorMessage?: string | null;
  readonly metadata?: Record<string, unknown>;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface UpdateRemittanceSettlementPatch {
  readonly beneficiaryId?: string | null;
  readonly deliveryRail?: BeneficiaryDeliveryRail;
  readonly fxRate?: string;
  readonly sourceChain?: string;
  readonly walletTxHash?: string | null;
  readonly status?: string;
  readonly providerName?: string | null;
  readonly providerReference?: string | null;
  readonly receiptUrl?: string | null;
  readonly errorCode?: string | null;
  readonly errorMessage?: string | null;
  readonly metadata?: Record<string, unknown>;
  readonly updatedAt?: string;
}

export interface ServiceOrderRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly customerId: string;
  readonly kind: ServiceOrderKind;
  readonly countryCode: string;
  readonly providerName: string;
  readonly operatorOrBillerId: string;
  readonly operatorOrBillerName: string;
  readonly targetReference: string;
  readonly amountCents: number;
  readonly currency: string;
  readonly feeCents: number;
  readonly idempotencyKey: string;
  readonly approvalId: string | null;
  readonly walletTxHash: string | null;
  readonly externalOrderId: string | null;
  readonly status: string;
  readonly receiptCode: string;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SaveServiceOrderInput {
  readonly id?: string;
  readonly workspaceId: string;
  readonly customerId: string;
  readonly kind: ServiceOrderKind;
  readonly countryCode: string;
  readonly providerName: string;
  readonly operatorOrBillerId: string;
  readonly operatorOrBillerName: string;
  readonly targetReference: string;
  readonly amountCents: number;
  readonly currency?: string;
  readonly feeCents?: number;
  readonly idempotencyKey: string;
  readonly approvalId?: string | null;
  readonly walletTxHash?: string | null;
  readonly externalOrderId?: string | null;
  readonly status?: string;
  readonly receiptCode?: string;
  readonly metadata?: Record<string, unknown>;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface UpdateServiceOrderPatch {
  readonly approvalId?: string | null;
  readonly walletTxHash?: string | null;
  readonly externalOrderId?: string | null;
  readonly status?: string;
  readonly metadata?: Record<string, unknown>;
  readonly updatedAt?: string;
}

export interface ReferralRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly referrerCustomerId: string;
  readonly referralCode: string;
  readonly referredCustomerId: string | null;
  readonly status: ReferralStatus;
  readonly rewardCents: number;
  readonly currency: string;
  readonly qualifyingSettlementId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface McpStashRecord {
  readonly stashId: string;
  readonly workspaceId: string;
  readonly actorId: string;
  readonly sessionId: string | null;
  readonly toolName: string;
  readonly contentType: string;
  readonly totalBytes: number;
  readonly payloadText: string;
  readonly expiresAt: string;
  readonly createdAt: string;
}

export interface SaveMcpStashInput {
  readonly stashId?: string;
  readonly workspaceId: string;
  readonly actorId: string;
  readonly sessionId?: string | null;
  readonly toolName: string;
  readonly contentType?: string;
  readonly totalBytes?: number;
  readonly payloadText: string;
  readonly expiresAt: string;
  readonly createdAt?: string;
}

export interface McpLoopStateRecord {
  readonly sessionKey: string;
  readonly lastFingerprint: string;
  readonly consecutiveCount: number;
  readonly lastOk: boolean;
  readonly updatedAt: string;
}

export interface UpsertMcpLoopStateInput {
  readonly sessionKey: string;
  readonly lastFingerprint: string;
  readonly consecutiveCount: number;
  readonly lastOk?: boolean;
  readonly updatedAt?: string;
}

export interface SessionDelegationRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly customerId: string;
  readonly delegateLabel: string;
  readonly delegatePublicKey: string;
  readonly scopeKind: SessionDelegationScopeKind;
  readonly maxPerTxCents: number;
  readonly maxDailyCents: number;
  readonly spentTodayCents: number;
  readonly spentDayIso: string | null;
  readonly allowedCorridors: ReadonlyArray<string>;
  readonly contextRuleId: number | null;
  readonly status: SessionDelegationStatus;
  readonly expiresAt: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SaveSessionDelegationInput {
  readonly id?: string;
  readonly workspaceId: string;
  readonly customerId: string;
  readonly delegateLabel: string;
  readonly delegatePublicKey: string;
  readonly scopeKind: SessionDelegationScopeKind;
  readonly maxPerTxCents: number;
  readonly maxDailyCents: number;
  readonly spentTodayCents?: number;
  readonly spentDayIso?: string | null;
  readonly allowedCorridors?: ReadonlyArray<string>;
  readonly contextRuleId?: number | null;
  readonly status?: SessionDelegationStatus;
  readonly expiresAt: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface UpdateSessionDelegationPatch {
  readonly delegateLabel?: string;
  readonly scopeKind?: SessionDelegationScopeKind;
  readonly maxPerTxCents?: number;
  readonly maxDailyCents?: number;
  readonly spentTodayCents?: number;
  readonly spentDayIso?: string | null;
  readonly allowedCorridors?: ReadonlyArray<string>;
  readonly contextRuleId?: number | null;
  readonly status?: SessionDelegationStatus;
  readonly expiresAt?: string;
  readonly updatedAt?: string;
}

export interface WhatsAppTurnRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly channelThreadId: string;
  readonly role: WhatsAppTurnRole;
  readonly content: string;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: string;
}

export interface AppendWhatsAppTurnInput {
  readonly id?: string;
  readonly workspaceId: string;
  readonly channelThreadId: string;
  readonly role: WhatsAppTurnRole;
  readonly content: string;
  readonly metadata?: Record<string, unknown>;
  readonly createdAt?: string;
}

export interface HarnessStore {
  seedDemoWorkspace(): Promise<{ workspace: WorkspaceRecord; user: UserRecord }>;
  getWorkspace(workspaceId: string): Promise<WorkspaceRecord | null>;
  createWorkspace(input: {
    id?: string;
    name: string;
    slug?: string;
    ownerUserId: string;
    currency?: string;
  }): Promise<WorkspaceRecord>;
  upsertUserByEmail(email: string, displayName: string): Promise<UserRecord>;
  getUserByEmail(email: string): Promise<UserRecord | null>;
  listUserWorkspaces(userId: string): Promise<WorkspaceMembershipRecord[]>;
  listChannelIdentities(workspaceId: string): Promise<ChannelIdentityRecord[]>;
  getActiveChannelIdentity(
    channel: ChannelKind,
    externalUserId: string
  ): Promise<ChannelIdentityRecord | null>;
  linkChannelIdentity(input: {
    workspaceId: string;
    userId: string;
    channel: ChannelKind;
    externalUserId: string;
    displayName?: string | null;
    setActive?: boolean;
  }): Promise<ChannelIdentityRecord>;
  setActiveWorkspaceForChannel(
    channel: ChannelKind,
    externalUserId: string,
    workspaceId: string
  ): Promise<boolean>;
  createChannelOtp(input: {
    channel: ChannelKind;
    externalUserId: string;
    email: string;
    codeHash: string;
    expiresAt: string;
  }): Promise<ChannelOtpRecord>;
  verifyAndConsumeChannelOtp(input: {
    channel: ChannelKind;
    externalUserId: string;
    codeHash: string;
    nowIso: string;
    maxAttempts?: number;
  }): Promise<{ ok: true; email: string } | { ok: false; reason: string }>;
  listOpsItems(workspaceId: string, status?: OpsItemStatus): Promise<OpsItemRecord[]>;
  createOpsItem(input: {
    workspaceId: string;
    createdByUserId: string;
    kind: string;
    title: string;
    counterparty?: string | null;
    amountCents: number;
    currency?: string;
    status?: OpsItemStatus;
    metadata?: Record<string, unknown>;
  }): Promise<OpsItemRecord>;
  listPendingApprovals(
    workspaceId: string,
    status?: ApprovalStatus
  ): Promise<PendingApprovalRecord[]>;
  getPendingApproval(approvalId: string): Promise<PendingApprovalRecord | null>;
  stageApproval(input: {
    workspaceId: string;
    createdByUserId: string;
    actionType: string;
    summary: string;
    amountCents: number;
    currency?: string;
    payload: Record<string, unknown>;
    sourceChannel: string;
    ttlSeconds?: number;
  }): Promise<PendingApprovalRecord>;
  decideApproval(input: {
    approvalId: string;
    workspaceId: string;
    actorUserId: string;
    decision: 'approved' | 'rejected' | 'cancelled';
  }): Promise<PendingApprovalRecord | null>;
  createApprovalIntent(input: {
    approvalId: string;
    workspaceId: string;
    userId: string;
    tokenHash: string;
    channel: string;
    channelThreadId?: string | null;
    ttlSeconds?: number;
  }): Promise<ApprovalIntentRecord>;
  getApprovalIntent(intentId: string): Promise<ApprovalIntentRecord | null>;
  consumeApprovalIntent(
    intentId: string,
    tokenHash: string,
    nowIso: string
  ): Promise<ApprovalIntentRecord | null>;
  recordAuditEvent(input: {
    workspaceId: string;
    actorUserId?: string | null;
    category: string;
    action: string;
    targetType: string;
    targetId: string;
    metadata?: Record<string, unknown>;
  }): Promise<AuditEventRecord>;
  listAuditEvents(workspaceId: string, limit?: number): Promise<AuditEventRecord[]>;
  upsertCustomerWallet(input: UpsertCustomerWalletInput): Promise<CustomerWalletRecord>;
  getCustomerWallet(customerId: string): Promise<CustomerWalletRecord | null>;
  getCustomerWalletByWhatsApp(whatsappUserId: string): Promise<CustomerWalletRecord | null>;
  listCustomerWallets(): Promise<CustomerWalletRecord[]>;
  getCustomerWalletByAddress(address: string): Promise<CustomerWalletRecord | null>;
  updateCustomerWalletPasskeyCounter(customerId: string, counter: number): Promise<void>;
  updateCustomerWalletHoldings(
    customerId: string,
    holdings: ReadonlyArray<Record<string, unknown>>
  ): Promise<CustomerWalletRecord | null>;
  updateCustomerWalletLocale(
    customerId: string,
    locale: string
  ): Promise<CustomerWalletRecord | null>;
  updateCustomerWalletOnchainPolicy(
    customerId: string,
    policy: Record<string, unknown>
  ): Promise<CustomerWalletRecord | null>;
  recordInboundDepositIfNew(input: RecordInboundDepositInput): Promise<RecordInboundDepositResult>;
  markInboundDepositNotified(
    id: string,
    input: MarkInboundDepositNotifiedInput
  ): Promise<InboundDepositRecord | null>;
  listInboundDeposits(customerId: string, limit?: number): Promise<InboundDepositRecord[]>;
  saveWalletApprovalSession(
    input: SaveWalletApprovalSessionInput
  ): Promise<WalletApprovalSessionRecord>;
  getWalletApprovalSession(intentId: string): Promise<WalletApprovalSessionRecord | null>;
  consumeWalletApprovalSession(
    input: ConsumeWalletApprovalSessionInput
  ): Promise<WalletApprovalSessionRecord | null>;
  updateWalletApprovalSessionExecution(
    intentId: string,
    executionResult: Record<string, unknown>
  ): Promise<WalletApprovalSessionRecord | null>;
  saveFxConversion(input: SaveFxConversionInput): Promise<FxConversionStoreRecord>;
  getFxConversion(conversionId: string): Promise<FxConversionStoreRecord | null>;
  getFxConversionByIdempotencyKey(idempotencyKey: string): Promise<FxConversionStoreRecord | null>;
  listFxConversions(limit?: number): Promise<FxConversionStoreRecord[]>;
  upsertCustomerCompliance(input: UpsertCustomerComplianceInput): Promise<CustomerComplianceRecord>;
  getCustomerCompliance(customerId: string): Promise<CustomerComplianceRecord | null>;
  saveClaimablePaymentLink(
    input: SaveClaimablePaymentLinkInput
  ): Promise<ClaimablePaymentLinkRecord>;
  getClaimablePaymentLink(id: string): Promise<ClaimablePaymentLinkRecord | null>;
  getClaimablePaymentLinkByCodeHash(codeHash: string): Promise<ClaimablePaymentLinkRecord | null>;
  listClaimablePaymentLinks(
    senderCustomerId: string,
    limit?: number
  ): Promise<ClaimablePaymentLinkRecord[]>;
  updateClaimablePaymentLinkStatus(
    id: string,
    patch: UpdateClaimablePaymentLinkStatusPatch
  ): Promise<ClaimablePaymentLinkRecord | null>;
  upsertWalletGuardian(input: UpsertWalletGuardianInput): Promise<WalletGuardianRecord>;
  listWalletGuardians(customerId: string): Promise<WalletGuardianRecord[]>;
  updateWalletGuardianStatus(
    id: string,
    patch: UpdateWalletGuardianStatusPatch
  ): Promise<WalletGuardianRecord | null>;
  saveAnchorSession(input: SaveAnchorSessionInput): Promise<AnchorSessionRecord>;
  getAnchorSession(id: string): Promise<AnchorSessionRecord | null>;
  listAnchorSessions(customerId: string, limit?: number): Promise<AnchorSessionRecord[]>;
  updateAnchorSessionStatus(
    id: string,
    patch: UpdateAnchorSessionStatusPatch
  ): Promise<AnchorSessionRecord | null>;
  upsertYieldPosition(input: UpsertYieldPositionInput): Promise<YieldPositionRecord>;
  listYieldPositions(customerId: string): Promise<YieldPositionRecord[]>;
  createFxRateAlert(input: CreateFxRateAlertInput): Promise<FxRateAlertRecord>;
  listFxRateAlerts(filter?: ListFxRateAlertsFilter): Promise<FxRateAlertRecord[]>;
  updateFxRateAlert(id: string, patch: UpdateFxRateAlertPatch): Promise<FxRateAlertRecord | null>;
  upsertBeneficiary(input: UpsertBeneficiaryInput): Promise<BeneficiaryRecord>;
  getBeneficiary(id: string): Promise<BeneficiaryRecord | null>;
  listBeneficiaries(customerId: string, workspaceId?: string): Promise<BeneficiaryRecord[]>;
  deleteBeneficiary(id: string, customerId: string): Promise<boolean>;
  touchBeneficiaryUsed(id: string, usedAt?: string): Promise<BeneficiaryRecord | null>;
  saveRemittanceSettlement(
    input: SaveRemittanceSettlementInput
  ): Promise<RemittanceSettlementRecord>;
  getRemittanceSettlement(settlementId: string): Promise<RemittanceSettlementRecord | null>;
  getRemittanceSettlementByReference(
    referenceCode: string
  ): Promise<RemittanceSettlementRecord | null>;
  getRemittanceSettlementByIdempotencyKey(
    idempotencyKey: string
  ): Promise<RemittanceSettlementRecord | null>;
  listRemittanceSettlements(
    customerId: string,
    limit?: number
  ): Promise<RemittanceSettlementRecord[]>;
  updateRemittanceSettlement(
    settlementId: string,
    patch: UpdateRemittanceSettlementPatch
  ): Promise<RemittanceSettlementRecord | null>;
  saveServiceOrder(input: SaveServiceOrderInput): Promise<ServiceOrderRecord>;
  getServiceOrder(id: string): Promise<ServiceOrderRecord | null>;
  getServiceOrderByIdempotencyKey(idempotencyKey: string): Promise<ServiceOrderRecord | null>;
  listServiceOrders(
    customerId: string,
    kind?: ServiceOrderKind,
    limit?: number
  ): Promise<ServiceOrderRecord[]>;
  updateServiceOrder(
    id: string,
    patch: UpdateServiceOrderPatch
  ): Promise<ServiceOrderRecord | null>;
  getOrCreateReferralCode(workspaceId: string, referrerCustomerId: string): Promise<ReferralRecord>;
  getReferralByCode(code: string): Promise<ReferralRecord | null>;
  claimReferral(code: string, referredCustomerId: string): Promise<ReferralRecord | null>;
  qualifyReferral(
    referredCustomerId: string,
    settlementId: string,
    rewardCents: number
  ): Promise<ReferralRecord | null>;
  listReferralsByReferrer(referrerCustomerId: string): Promise<ReferralRecord[]>;
  saveMcpStash(input: SaveMcpStashInput): Promise<McpStashRecord>;
  getMcpStash(stashId: string, workspaceId: string): Promise<McpStashRecord | null>;
  getMcpLoopState(sessionKey: string): Promise<McpLoopStateRecord | null>;
  upsertMcpLoopState(input: UpsertMcpLoopStateInput): Promise<McpLoopStateRecord>;
  saveSessionDelegation(input: SaveSessionDelegationInput): Promise<SessionDelegationRecord>;
  getSessionDelegation(id: string): Promise<SessionDelegationRecord | null>;
  listSessionDelegations(customerId: string): Promise<SessionDelegationRecord[]>;
  updateSessionDelegation(
    id: string,
    patch: UpdateSessionDelegationPatch
  ): Promise<SessionDelegationRecord | null>;
  appendWhatsAppTurn(input: AppendWhatsAppTurnInput): Promise<WhatsAppTurnRecord>;
  listWhatsAppTurnHistory(
    workspaceId: string,
    channelThreadId: string,
    limit?: number
  ): Promise<WhatsAppTurnRecord[]>;
}

export const DEMO_WORKSPACE_ID = 'ws_demo_stellar';
export const DEMO_USER_ID = 'usr_demo_founder';
export const DEMO_USER_EMAIL = 'founder@stellar-whatsapp.example';

export async function hashSecretToken(value: string, salt = 'harness:token:v1'): Promise<string> {
  const bytes = new TextEncoder().encode(`${salt}:${value}`);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
