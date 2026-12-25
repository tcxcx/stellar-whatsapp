import type {
  ApprovalStatus,
  ChannelKind,
  InboundDepositNetwork,
  InboundDepositSource,
  OpsItemStatus,
  WalletApprovalSessionKind,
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

export type UpsertCustomerWalletInput = Omit<CustomerWalletRecord, 'createdAt' | 'updatedAt'> & {
  readonly createdAt?: string;
  readonly updatedAt?: string;
};

export type SaveWalletApprovalSessionInput = Omit<WalletApprovalSessionRecord, 'createdAt'> & {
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
