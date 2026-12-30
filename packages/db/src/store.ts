import type {
  AnchorNetwork,
  AnchorSettlement,
  ApprovalStatus,
  BeneficiaryDeliveryRail,
  ChannelKind,
  FxRateAlertDirection,
  FxRateAlertStatus,
  InboundDepositNetwork,
  InboundDepositSource,
  ReceiptDeliveryStatus,
  McpTokenRecord,
  MerchantChargeMode,
  MerchantChargeStatus,
  MerchantReportCadence,
  MerchantReportDeliveryChannel,
  OpsItemStatus,
  ReferralStatus,
  DraftFrequency,
  SessionDelegationScopeKind,
  SessionDelegationStatus,
  TreasuryBridgeRailDb,
  TreasuryEnvironmentDb,
  TreasuryTransferStatusDb,
  WalletApprovalSessionKind,
  WalletCashflowCategory,
  WalletCashflowDirection,
  WalletCashflowFxSource,
  WalletCashflowKind,
  WalletCashflowProvenance,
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

export async function canManageTreasury(
  store: Pick<HarnessStore, 'listUserWorkspaces'>,
  workspaceId: string,
  actorId: string
): Promise<boolean> {
  const memberships = await store.listUserWorkspaces(actorId);
  return memberships.some(
    (member) =>
      member.workspaceId === workspaceId && (member.role === 'owner' || member.role === 'admin')
  );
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
  readonly receiptOptIn: boolean;
  readonly receiptChoiceAt: string | null;
  readonly receiptChoiceSource: 'whatsapp' | 'wallet' | null;
  readonly lastInboundAt: string | null;
  readonly createdAt: string;
}

export type WhatsAppNoticeUpdate = Pick<ChannelIdentityRecord, 'id' | 'workspaceId' | 'userId'> & {
  at: string;
} & (
    | { source: 'whatsapp'; action: 'inbound' | 'enable' | 'disable' | 'stop' }
    | { source: 'wallet'; action: 'enable' | 'disable' }
  );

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

const fiatCurrencyCodes = new Set(Intl.supportedValuesOf('currency'));

export function normalizeOperationCurrency(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^[a-zA-Z]{3}$/.test(value.trim())) return;
  const code = value.trim().toUpperCase();
  return fiatCurrencyCodes.has(code) ? code : undefined;
}

export function requireOperationCurrency(value: string): string {
  const code = normalizeOperationCurrency(value);
  if (!code) throw new TypeError('A valid operation currency is required.');
  return code;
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

export function deployedArcAddress(
  wallet: Pick<CustomerWalletRecord, 'arcDeployed' | 'arcAddress' | 'arcNetwork' | 'stellarNetwork'>
) {
  if (!wallet.arcDeployed || !/^0x(?!0{40}$)[a-fA-F0-9]{40}$/.test(wallet.arcAddress)) return;
  if (
    (wallet.stellarNetwork === 'stellar-mainnet' && wallet.arcNetwork === 'arc-mainnet') ||
    (wallet.stellarNetwork === 'stellar-testnet' && wallet.arcNetwork === 'arc-testnet')
  )
    return wallet.arcAddress;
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

export interface StellarReceiptBinding {
  readonly innerHash: string | null;
  readonly invocationHash: string | null;
  readonly relayTransactionId?: string;
}
export interface StellarRelayJob {
  readonly invocationHash: string;
  readonly relayTransactionId: string;
}

export interface ChainReceipt {
  readonly network: InboundDepositNetwork;
  readonly txHash: string;
  readonly blockOrLedger: number;
  readonly blockHash: string | null;
  readonly status: 'confirmed' | 'failed';
}

export function stellarReceiptBinding(event: ChainReceipt, binding?: StellarReceiptBinding) {
  if (!binding || !event.network.startsWith('stellar-')) return null;
  const txHash = event.txHash.toLowerCase();
  return {
    network: event.network,
    txHash,
    innerHash: binding.innerHash ?? txHash,
    invocationHash: binding.invocationHash,
    relayTransactionId: binding.relayTransactionId ?? '',
    blockOrLedger: event.blockOrLedger,
    blockHash: event.blockHash ?? '',
    status: event.status,
  };
}

export interface DeploymentReceiptTransition {
  readonly customerId: string;
  readonly workspaceId: string;
  readonly network: 'stellar-mainnet' | 'stellar-testnet';
  readonly stellarAddress: string;
  readonly credentialId: string;
  readonly deployed: boolean;
  readonly updatedAt: string;
}

export type IndexedReceiptReplacement = {
  readonly customerId: string;
  readonly priorTxHash: string;
  readonly transfer: WalletTransferFact;
  readonly updatedAt: string;
} & (
  | {
      readonly kind: 'merchant';
      readonly charge: MerchantChargeRecord;
      readonly leg: 'payment' | 'refund';
    }
  | { readonly kind: 'funding'; readonly link: ClaimablePaymentLinkRecord }
);
export type ApprovalReceiptEffect =
  | PaymentReceiptTransition
  | DeploymentReceiptTransition
  | IndexedReceiptReplacement;

export function approvalReplacement(
  previous: Record<string, unknown> | null | undefined,
  next: Record<string, unknown>,
  effect?: ApprovalReceiptEffect
) {
  const indexed = effect && 'kind' in effect ? effect : undefined;
  const priorTxHash = previous?.['txHash'],
    txHash = next['txHash'],
    network = next['network'];
  if (
    previous?.['status'] !== 'reversed' ||
    txHash === priorTxHash ||
    (network !== 'stellar-mainnet' && network !== 'stellar-testnet')
  )
    return indexed ? false : null;
  const blockOrLedger = next['blockOrLedger'],
    blockHash = next['blockHash'],
    logIndex = next['logIndex'];
  if (
    typeof priorTxHash !== 'string' ||
    typeof txHash !== 'string' ||
    previous['network'] !== network ||
    typeof blockOrLedger !== 'number' ||
    blockOrLedger <= 0
  )
    return false;
  if (
    indexed &&
    (previous['beforeRemoval'] !== 'approved' ||
      next['status'] !== 'approved' ||
      indexed.priorTxHash !== priorTxHash ||
      indexed.transfer.network !== network ||
      indexed.transfer.txHash !== txHash ||
      indexed.transfer.blockOrLedger !== blockOrLedger ||
      indexed.transfer.logIndex !== logIndex ||
      indexed.transfer.logIndex < 0 ||
      (indexed.transfer.blockHash && indexed.transfer.blockHash !== blockHash))
  )
    return false;
  return {
    network,
    priorTxHash,
    txHash,
    blockOrLedger,
    blockHash: typeof blockHash === 'string' ? blockHash : null,
    logIndex: typeof logIndex === 'number' ? logIndex : null,
  } satisfies WalletCashflowLocation & { priorTxHash: string };
}

export function restoredFundingLink({
  link,
  transfer,
  updatedAt,
}: Extract<IndexedReceiptReplacement, { kind: 'funding' }>): ClaimablePaymentLinkRecord {
  return {
    ...link,
    txHash: transfer.txHash,
    status: link.claimTxHash ? 'review_required' : 'funded',
    updatedAt,
  };
}

export interface PaymentReceiptTransition {
  readonly priorTxHash?: string;
  readonly settlementId: string;
  readonly customerId: string;
  readonly txHash: string;
  readonly request?: { readonly id: string; readonly senderCustomerId: string };
  readonly status: 'paid' | 'reversed';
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
  readonly expected?: null | Pick<
    CustomerComplianceRecord,
    | 'customerId'
    | 'diditSessionId'
    | 'kycStatus'
    | 'lastTransactionId'
    | 'lastTransactionStatus'
    | 'walletAlerts'
    | 'updatedAt'
  >;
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

export const registrationSnapshotFields = [
  'customerId',
  'workspaceId',
  'whatsappUserId',
  'passkeyCredentialId',
  'passkeyPublicKeySpki',
  'passkeyRpId',
  'passkeyCounter',
  'stellarNetwork',
  'stellarAddress',
  'stellarDeployed',
  'arcNetwork',
  'arcAddress',
  'arcDeployed',
  'displayName',
  'locale',
  'createdAt',
  'updatedAt',
] as const satisfies readonly (keyof CustomerWalletRecord)[];

export function registrationChanges(input: UpsertCustomerWalletInput) {
  return {
    displayName: input.displayName,
    stellarAddress: input.stellarAddress,
    stellarDeployed: input.stellarDeployed,
    arcAddress: input.arcAddress,
    arcDeployed: input.arcDeployed,
    ...(input.locale !== undefined ? { locale: input.locale } : {}),
    updatedAt: new Date().toISOString(),
  };
}

export type SaveWalletApprovalSessionInput = Omit<
  WalletApprovalSessionRecord,
  'locale' | 'createdAt'
> & {
  readonly locale?: string | null;
  readonly createdAt?: string;
  readonly preparation?: {
    readonly id: string;
    readonly termsHash: string;
    readonly amountCents: number;
  };
};

export interface ConsumeWalletApprovalSessionInput {
  readonly authorization?: {
    readonly sinceIso: string;
    readonly dailyLimitCents: number;
    readonly fxUsdCents?: number;
  };
  readonly intentId: string;
  readonly tokenHash: string;
  readonly nowIso: string;
  readonly executionResult?: Record<string, unknown> | null;
}

export interface SaveFxConversionInput {
  readonly expectedRevision?: number;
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
  readonly whatsappAttempt: string | null;
  readonly whatsappStatus: ReceiptDeliveryStatus | null;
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
  readonly leaseMarker?: string;
}

export interface ClaimablePaymentLinkRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly senderCustomerId: string;
  readonly kind: string;
  readonly claimCodeHash: string;
  readonly recipientHint: string | null;
  /** Written by the sender or requester, and shown to the person on the other side. */
  readonly note: string | null;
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
  readonly note?: string | null;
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

export const PENDING_CLAIM_STATUSES = [
  'funded',
  'redeeming',
  'returning',
  'review_required',
  'return_reversed',
  'reversed',
  'funding_reversed',
];

export function existingPaymentLink(
  stored: ClaimablePaymentLinkRecord,
  input: SaveClaimablePaymentLinkInput
) {
  if (
    stored.senderCustomerId !== input.senderCustomerId ||
    stored.workspaceId !== input.workspaceId ||
    stored.kind !== (input.kind ?? 'claimable_link') ||
    stored.currency !== (input.currency ?? 'USD').trim().toUpperCase() ||
    stored.assetCode !== (input.assetCode ?? 'USDC').trim().toUpperCase() ||
    stored.recipientHint !== (input.recipientHint ?? null) ||
    stored.amountCents !== input.amountCents ||
    stored.txHash !== (input.txHash ?? null) ||
    stored.onchainEscrowId !== (input.onchainEscrowId ?? null)
  )
    throw new Error('PAYMENT_LINK_CONFLICT');
  return stored;
}

export interface UpdateClaimablePaymentLinkStatusPatch {
  readonly expectedTxHash?: string;
  readonly expectedPaymentReservation?: {
    readonly intentId?: string;
    readonly customerId: string;
    readonly reservedAt: string;
  };
  readonly expectedClaimTxHash?: string | null;
  readonly expectedStatus?: string;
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
  readonly network: AnchorNetwork | null;
  readonly walletAddress: string | null;
  readonly revision: number;
  readonly settlement: AnchorSettlement;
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
  readonly network?: AnchorNetwork;
  readonly walletAddress?: string;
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
  readonly expectedRevision?: number;
  readonly settlement?: AnchorSettlement;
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
  readonly consentBinding: string | null;
  readonly observedRateMicros: number | null;
  readonly status: FxRateAlertStatus;
  readonly cooldownUntil: string | null;
  readonly lastTriggeredAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreateFxRateAlertInput {
  readonly consentBinding?: string;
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
  readonly observedRateMicros?: number;
  readonly expectedStatus?: FxRateAlertStatus;
  readonly expectedUpdatedAt?: string;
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
  readonly paymentIntentId?: string;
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
  readonly expected?: Pick<RemittanceSettlementRecord, 'metadata' | 'status' | 'updatedAt'>;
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

export interface GetMcpStashOptions {
  readonly actorId?: string;
  readonly nowIso?: string;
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

export interface RecordMcpOutcomesInput {
  readonly sessionKey: string;
  readonly now: Date;
  readonly ttlMs: number;
  readonly outcomes: readonly { readonly fingerprint: string; readonly ok: boolean }[];
}

export interface SessionDelegationRecord {
  readonly recurrence: DraftFrequency;
  readonly termsHash: string | null;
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
  readonly recurrence?: DraftFrequency;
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
  readonly termsHash?: string;
  readonly expectedStatus?: SessionDelegationStatus;
  readonly expectedUpdatedAt?: string;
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

export interface ConsumeSessionDelegationBudgetInput {
  readonly id: string;
  readonly amountCents: number;
  readonly nowIso?: string;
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

export function newMerchantChargeId(): string {
  const random = crypto.getRandomValues(new Uint8Array(12));
  return (
    'mchg_' +
    btoa(String.fromCharCode(...random))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
  );
}

export interface MerchantObservation {
  readonly intentId?: string;
  readonly logIndex?: number;
  readonly blockOrLedger?: number | null;
  readonly blockHash?: string | null;
}
export type MerchantNoticeStatus =
  | 'unconfirmed'
  | 'accepted'
  | 'retryable'
  | 'rejected'
  | ReceiptDeliveryStatus;
export interface MerchantNotice {
  readonly attemptId: string;
  readonly owner: boolean;
  readonly status: MerchantNoticeStatus;
  readonly messageHash?: string;
}
export interface MerchantReceipt extends MerchantObservation {
  readonly refundBinding?: { readonly approvalId: string; readonly paymentHash: string };
  readonly notices?: Readonly<Record<string, MerchantNotice>>;
  readonly revision?: number;
  readonly removedAt?: string;
  readonly notifiedAt?: string;
  readonly delivery?: {
    readonly claimId: string | null;
    readonly startedAt: string;
    readonly sent: readonly string[];
  };
}
export type MerchantReceiptTransition = {
  readonly id: string;
  readonly leg: 'payment' | 'refund';
  readonly nowIso: string;
} & (
  | {
      readonly kind: 'release';
      readonly leg: 'refund';
      readonly approvalId: string;
      readonly intentId?: never;
    }
  | {
      readonly kind: 'reserve' | 'release';
      readonly intentId: string;
      readonly approvalId?: string | null;
    }
  | {
      readonly kind: 'reserve_notice';
      readonly txHash: string;
      readonly claimId: string;
      readonly recipientHash: string;
      readonly attemptId: string;
      readonly owner: boolean;
    }
  | {
      readonly kind: 'notice_status';
      readonly txHash: string;
      readonly recipientHash: string;
      readonly attemptId: string;
      readonly status: MerchantNoticeStatus;
      readonly messageHash?: string;
    }
  | {
      readonly kind: 'notify';
      readonly revision: number;
      readonly txHash: string;
      readonly claimId: string;
    }
  | {
      readonly kind: 'delivery';
      readonly txHash: string;
      readonly claimId: string;
      readonly sent: readonly string[];
      readonly complete: boolean;
    }
  | {
      readonly kind: 'observe' | 'remove';
      readonly txHash: string;
      readonly location?: MerchantObservation;
    }
);

export interface MerchantChargeRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly merchantCustomerId: string;
  readonly mode: MerchantChargeMode;
  readonly branchId: string | null;
  readonly registerId: string | null;
  readonly concept: string;
  readonly detail: string | null;
  readonly currency: string;
  readonly amountCents: number | null;
  readonly fixedAmount: boolean;
  readonly paymentCode: string | null;
  readonly paymentCodeExpiresAt: string | null;
  readonly stellarUri: string;
  readonly payUrl: string;
  readonly status: MerchantChargeStatus;
  readonly paidAmountCents: number | null;
  readonly payerCustomerId: string | null;
  readonly payerAddress: string | null;
  readonly txHash: string | null;
  readonly settlementDayIso: string | null;
  readonly parentStaticChargeId: string | null;
  readonly refundApprovalId: string | null;
  readonly refundTxHash: string | null;
  readonly metadata: Record<string, unknown> & {
    readonly paymentReceipt?: MerchantReceipt;
    readonly refundReceipt?: MerchantReceipt;
  };
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly paidAt: string | null;
  readonly cancelledAt: string | null;
  readonly refundedAt: string | null;
}

export function merchantChargeSnapshot(charge: MerchantChargeRecord) {
  const {
    id,
    mode,
    branchId,
    registerId,
    concept,
    currency,
    amountCents,
    fixedAmount,
    status,
    paidAmountCents,
    txHash,
    settlementDayIso,
    parentStaticChargeId,
    refundTxHash,
    createdAt,
    updatedAt,
    paidAt,
    cancelledAt,
    refundedAt,
  } = charge;
  return {
    id,
    mode,
    branchId,
    registerId,
    concept,
    currency,
    amountCents,
    fixedAmount,
    status,
    paidAmountCents,
    txHash,
    settlementDayIso,
    parentStaticChargeId,
    refundTxHash,
    createdAt,
    updatedAt,
    paidAt,
    cancelledAt,
    refundedAt,
  };
}

export interface CreateMerchantChargeInput {
  readonly id?: string;
  readonly workspaceId: string;
  readonly merchantCustomerId: string;
  readonly mode: MerchantChargeMode;
  readonly branchId?: string | null;
  readonly registerId?: string | null;
  readonly concept: string;
  readonly detail?: string | null;
  readonly currency?: string;
  readonly amountCents?: number | null;
  readonly fixedAmount?: boolean;
  readonly paymentCode?: string | null;
  readonly paymentCodeExpiresAt?: string | null;
  readonly stellarUri: string;
  readonly payUrl: string;
  readonly status?: MerchantChargeStatus;
  readonly metadata?: Record<string, unknown>;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface ListMerchantChargesFilter {
  readonly includeSettlementDates?: boolean;
  readonly merchantCustomerId?: string;
  readonly after?: Pick<MerchantChargeRecord, 'createdAt' | 'id'>;
  readonly mode?: MerchantChargeMode;
  readonly search?: string;
  readonly branchId?: string;
  readonly registerId?: string;
  readonly status?: string;
  readonly fromIso?: string;
  readonly toIso?: string;
  readonly limit?: number;
}

export type MerchantSalesFilter = Pick<
  ListMerchantChargesFilter,
  'merchantCustomerId' | 'branchId' | 'registerId' | 'fromIso' | 'toIso'
>;

export interface MerchantSalesTotal {
  readonly currency: string;
  readonly grossCents: number;
  readonly refundCents: number;
  readonly netCents: number;
  readonly salesCount: number;
  readonly refundCount: number;
}

export function merchantActivity(charge: MerchantChargeRecord, filters: MerchantSalesFilter) {
  const inPeriod = (at: string | null) =>
    at !== null &&
    (!filters.fromIso || at >= filters.fromIso) &&
    (!filters.toIso || at <= filters.toIso);
  const sale =
    charge.txHash &&
    inPeriod(charge.paidAt) &&
    ['paid', 'refund_pending', 'refunded'].includes(charge.status)
      ? charge.paidAt
      : null;
  const refund =
    charge.refundTxHash && inPeriod(charge.refundedAt) && !charge.metadata.refundReceipt?.removedAt
      ? charge.refundedAt
      : null;
  return { sale, refund };
}

export function merchantSalesTotal(row: Omit<MerchantSalesTotal, 'netCents'>): MerchantSalesTotal {
  if (!Number.isSafeInteger(row.grossCents) || !Number.isSafeInteger(row.refundCents))
    throw new Error('MERCHANT_TOTAL_OUT_OF_RANGE');
  return { ...row, netCents: row.grossCents - row.refundCents };
}

export interface PayMerchantChargeAtomicInput {
  readonly observation?: MerchantObservation;
  readonly id: string;
  readonly paidAmountCents: number;
  readonly payerCustomerId?: string | null;
  readonly payerAddress?: string | null;
  readonly txHash: string;
  readonly nowIso: string;
}

export type PayMerchantChargeFailureReason =
  | 'not_found'
  | 'expired'
  | 'already_used'
  | 'amount_immutable'
  | 'invalid_amount';

export type PayMerchantChargeAtomicResult =
  | { readonly ok: true; readonly charge: MerchantChargeRecord }
  | { readonly ok: false; readonly reason: PayMerchantChargeFailureReason };

export const MERCHANT_WEBHOOK_EVENTS = [
  'charge.paid',
  'charge.cancelled',
  'charge.refund_pending',
  'charge.refund_cancelled',
  'charge.refunded',
  'charge.payment_reversed',
  'charge.refund_reversed',
] as const;

export const DEFAULT_MERCHANT_EVENTS = ['charge.paid', 'charge.payment_reversed'] as const;

export type MerchantWebhookEvent = (typeof MERCHANT_WEBHOOK_EVENTS)[number];
export interface MerchantWebhookRecord {
  readonly merchantCustomerId: string | null;
  readonly revision: number;
  readonly revokedAt: string | null;
  readonly id: string;
  readonly workspaceId: string;
  readonly url: string;
  readonly signingSecret: string;
  readonly events: ReadonlyArray<string>;
  readonly notifyWhatsappPhone: string | null;
  readonly notifyEmail: string | null;
  readonly active: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface UpsertMerchantWebhookInput {
  readonly id?: string;
  readonly workspaceId: string;
  readonly url: string;
  readonly signingSecret: string;
  readonly events?: ReadonlyArray<string>;
  readonly notifyWhatsappPhone?: string | null;
  readonly notifyEmail?: string | null;
  readonly active?: boolean;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface MerchantReportScheduleRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly branchId: string | null;
  readonly cadence: MerchantReportCadence;
  readonly deliveryChannel: MerchantReportDeliveryChannel;
  readonly destination: string;
  readonly active: boolean;
  readonly lastSentAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface UpsertMerchantReportScheduleInput {
  readonly id?: string;
  readonly workspaceId: string;
  readonly branchId?: string | null;
  readonly cadence: MerchantReportCadence;
  readonly deliveryChannel: MerchantReportDeliveryChannel;
  readonly destination: string;
  readonly active?: boolean;
  readonly lastSentAt?: string | null;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface WalletCashflowEventRecord {
  readonly id: string;
  readonly customerId: string;
  readonly workspaceId: string;
  readonly network: InboundDepositNetwork;
  readonly txHash: string;
  readonly logIndex: number;
  readonly blockOrLedger: number | null;
  readonly blockHash?: string | null;
  readonly direction: WalletCashflowDirection;
  readonly kind: WalletCashflowKind;
  readonly category: WalletCashflowCategory;
  readonly provenance: WalletCashflowProvenance;
  readonly asset: string;
  readonly currency: string;
  readonly amountMinor: string;
  readonly amountDisplayCents: number;
  readonly amountUsdCents: number | null;
  readonly fxRateMicros: number | null;
  readonly fxSource: WalletCashflowFxSource;
  readonly counterpartyAddress: string | null;
  readonly counterpartyLabel: string | null;
  readonly referenceId: string | null;
  readonly occurredAtMs: number;
  readonly reorgedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface UpsertWalletCashflowEventInput {
  readonly id?: string;
  readonly customerId: string;
  readonly workspaceId: string;
  readonly network: InboundDepositNetwork;
  readonly txHash: string;
  readonly logIndex?: number;
  readonly blockOrLedger?: number | null;
  readonly blockHash?: string | null;
  readonly direction: WalletCashflowDirection;
  readonly kind: WalletCashflowKind;
  readonly category?: WalletCashflowCategory;
  readonly provenance: WalletCashflowProvenance;
  readonly asset: string;
  readonly currency?: string;
  readonly amountMinor: string;
  readonly amountDisplayCents: number;
  readonly amountUsdCents?: number | null;
  readonly fxRateMicros?: number | null;
  readonly fxSource?: WalletCashflowFxSource;
  readonly counterpartyAddress?: string | null;
  readonly counterpartyLabel?: string | null;
  readonly referenceId?: string | null;
  readonly occurredAtMs: number;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface UpsertWalletCashflowEventResult {
  readonly record: WalletCashflowEventRecord;
  readonly created: boolean;
}

export interface WalletCashflowLocation {
  readonly network: InboundDepositNetwork;
  readonly txHash: string;
  readonly logIndex?: number | null;
  readonly blockOrLedger?: number | null;
  readonly blockHash?: string | null;
}

export interface WalletTransferFact {
  readonly network: InboundDepositNetwork;
  readonly txHash: string;
  readonly logIndex: number;
  readonly blockHash?: string | null;
  readonly blockOrLedger: number | null;
  readonly senderAddress: string | null;
  readonly recipientAddress: string | null;
  readonly asset: string;
  readonly currency: string;
  readonly amountMinor: string;
  readonly amountDisplayCents: number;
  readonly occurredAtMs: number;
  readonly memo?: string;
}

export interface WalletInclusion extends WalletCashflowLocation {
  readonly logIndex: number;
  readonly blockHash: string;
  readonly blockOrLedger: number | null;
  readonly position: number;
  readonly pending: WalletTransferFact | null;
  readonly removed: boolean;
}

export interface TombstoneWalletCashflowEventsInput extends WalletCashflowLocation {
  readonly reorgedAtIso: string;
}

export interface ListWalletCashflowByTransactionInput extends WalletCashflowLocation {
  readonly customerId?: string;
  readonly workspaceId?: string;
  readonly includeReorged?: boolean;
}

export type WalletHistorySource = 'approval' | 'link' | 'sale' | 'cash' | 'movement';

/** The payment requests that ask each person at a table for their share. */
export interface SplitRequests {
  readonly splitId: string;
  readonly title: string | null;
  readonly requestIds: readonly string[];
  /** Requests that ended because the person paid in cash. */
  readonly cashRequestIds: readonly string[];
}

export interface WalletHistoryQuery {
  readonly customerId: string;
  readonly workspaceId: string;
  /** Digits of the customer's own WhatsApp number. Requests sent to it are theirs to see. */
  readonly phone: string | null;
  readonly sources?: readonly WalletHistorySource[];
  readonly ids?: readonly string[];
  readonly after?: { readonly atMs: number; readonly id: string };
  readonly limit: number;
}

type HistorySettlement = Pick<
  RemittanceSettlementRecord,
  'customerId' | 'status' | 'referenceCode'
>;
type HistoryDeposit = Pick<InboundDepositRecord, 'whatsappStatus' | 'notifiedAt'>;

export type WalletHistoryRow = {
  /** The source and the record's own id, such as `link:cpl_1`. */
  readonly id: string;
  /** When the money moved. Until it does, when the record was made. */
  readonly atMs: number;
  /** Another row owns this event and its status. */
  readonly covered: boolean;
} & (
  | {
      readonly source: 'approval';
      readonly approval: WalletApprovalSessionRecord;
      readonly conversionStatus: string | null;
      /** Who gets the money back, when this is a shop's refund. */
      readonly payerName: string | null;
    }
  | {
      readonly source: 'link';
      readonly link: ClaimablePaymentLinkRecord;
      readonly ownerName: string | null;
      readonly payerName: string | null;
      readonly settlement: HistorySettlement | null;
      readonly deposit: HistoryDeposit | null;
      /** The payer's WhatsApp receipt, as their approval keeps it. */
      readonly receipt: unknown;
    }
  | {
      readonly source: 'sale';
      readonly charge: MerchantChargeRecord;
      readonly payerName: string | null;
    }
  | { readonly source: 'cash'; readonly cash: AnchorSessionRecord }
  | {
      readonly source: 'movement';
      readonly movement: WalletCashflowEventRecord;
      readonly settlement: HistorySettlement | null;
      readonly deposit: HistoryDeposit | null;
      /** From the approval of the person who sent it. */
      readonly note: string | null;
      readonly nearby: boolean;
      /** The shop whose charge this paid or refunded. */
      readonly shop: { readonly customerId: string; readonly name: string | null } | null;
    }
);

export interface ListWalletCashflowEventsInput {
  readonly displayDirection?: 'inflow' | 'outflow';
  readonly customerId: string;
  readonly workspaceId?: string;
  readonly order?: 'asc' | 'desc';
  readonly after?: Pick<WalletCashflowEventRecord, 'occurredAtMs' | 'id'>;
  readonly fromMs: number;
  readonly toMs: number;
  readonly includeReorged?: boolean;
  readonly limit?: number;
}

export interface TreasuryPolicyStoreRecord {
  readonly workspaceId: string;
  readonly customerId: string;
  readonly policyVersion: number;
  readonly enabled: boolean;
  readonly killSwitchEngaged: boolean;
  readonly environment: TreasuryEnvironmentDb;
  readonly allowedRails: readonly TreasuryBridgeRailDb[];
  readonly allowedChains: readonly string[];
  readonly allowedAssets: readonly string[];
  readonly allowedDestinations: readonly string[];
  readonly requireOwnTreasuryDestination: boolean;
  readonly maxSingleTransferUsdCents: number;
  readonly maxDailyVolumeUsdCents: number;
  readonly dailySpentUsdCents: number;
  readonly spentDayUtcIso: string | null;
  readonly maxWeeklyVolumeUsdCents: number;
  readonly weeklySpentUsdCents: number;
  readonly spentWeekUtcIso: string | null;
  readonly requirePasskeyAboveUsdCents: number;
  readonly maxSlippageBps: number;
  readonly maxBridgeFeeUsdCents: number;
  readonly maxNativeGasStroops: string;
  readonly minLayerzeroDvnCount: number;
  readonly requiredLayerzeroDvns: readonly string[];
  readonly allowedAxelarItsTokenIds: readonly string[];
  readonly cooldownSeconds: number;
  readonly lastExecutedAt: string | null;
  readonly updatedByUserId: string;
  readonly updatedByApprovalId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface UpsertTreasuryPolicyInput {
  readonly workspaceId: string;
  readonly expectedPolicyVersion: number;
  readonly pendingApproval?: Pick<PendingApprovalRecord, 'id' | 'payload'>;
  readonly customerId: string;
  readonly enabled?: boolean;
  readonly killSwitchEngaged?: boolean;
  readonly environment?: TreasuryEnvironmentDb;
  readonly allowedRails?: readonly TreasuryBridgeRailDb[];
  readonly allowedChains?: readonly string[];
  readonly allowedAssets?: readonly string[];
  readonly allowedDestinations?: readonly string[];
  readonly requireOwnTreasuryDestination?: boolean;
  readonly maxSingleTransferUsdCents: number;
  readonly maxDailyVolumeUsdCents: number;
  readonly dailySpentUsdCents?: number;
  readonly spentDayUtcIso?: string | null;
  readonly maxWeeklyVolumeUsdCents: number;
  readonly weeklySpentUsdCents?: number;
  readonly spentWeekUtcIso?: string | null;
  readonly requirePasskeyAboveUsdCents?: number;
  readonly maxSlippageBps?: number;
  readonly maxBridgeFeeUsdCents?: number;
  readonly maxNativeGasStroops?: string;
  readonly minLayerzeroDvnCount?: number;
  readonly requiredLayerzeroDvns?: readonly string[];
  readonly allowedAxelarItsTokenIds?: readonly string[];
  readonly cooldownSeconds?: number;
  readonly lastExecutedAt?: string | null;
  readonly updatedByUserId: string;
  readonly updatedByApprovalId?: string | null;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface TreasuryTransferStoreRecord {
  readonly transferId: string;
  readonly workspaceId: string;
  readonly customerId: string;
  readonly idempotencyKey: string;
  readonly rail: TreasuryBridgeRailDb;
  readonly status: TreasuryTransferStatusDb;
  readonly sourceChain: string;
  readonly destinationChain: string;
  readonly asset: string;
  readonly sourceAddress: string;
  readonly destinationAddress: string;
  readonly isOwnTreasuryRebalance: boolean;
  readonly amountSourceMinor: string;
  readonly expectedDestinationMinor: string;
  readonly actualDestinationMinor: string | null;
  readonly amountUsdCents: number;
  readonly bridgeFeeUsdCents: number;
  readonly nativeGasFeeMinor: string;
  readonly approvalId: string | null;
  readonly approvalIntentId: string | null;
  readonly budgetConsumed: boolean;
  readonly budgetDayUtcIso: string | null;
  readonly budgetWeekUtcIso: string | null;
  readonly sourceTxHash: string | null;
  readonly externalMessageId: string | null;
  readonly destinationTxHash: string | null;
  readonly quote: Record<string, unknown>;
  readonly preparedPayload: Record<string, unknown>;
  readonly tracking: Record<string, unknown> | null;
  readonly history: ReadonlyArray<Record<string, unknown>>;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly quoteExpiresAt: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly completedAt: string | null;
}

export interface SaveTreasuryTransferInput {
  readonly transferId?: string;
  readonly workspaceId: string;
  readonly customerId: string;
  readonly idempotencyKey: string;
  readonly rail: TreasuryBridgeRailDb;
  readonly status: TreasuryTransferStatusDb;
  readonly sourceChain: string;
  readonly destinationChain: string;
  readonly asset: string;
  readonly sourceAddress: string;
  readonly destinationAddress: string;
  readonly isOwnTreasuryRebalance?: boolean;
  readonly amountSourceMinor: string;
  readonly expectedDestinationMinor: string;
  readonly actualDestinationMinor?: string | null;
  readonly amountUsdCents: number;
  readonly bridgeFeeUsdCents?: number;
  readonly nativeGasFeeMinor?: string;
  readonly approvalId?: string | null;
  readonly approvalIntentId?: string | null;
  readonly budgetConsumed?: boolean;
  readonly budgetDayUtcIso?: string | null;
  readonly budgetWeekUtcIso?: string | null;
  readonly sourceTxHash?: string | null;
  readonly externalMessageId?: string | null;
  readonly destinationTxHash?: string | null;
  readonly quote: Record<string, unknown>;
  readonly preparedPayload: Record<string, unknown>;
  readonly tracking?: Record<string, unknown> | null;
  readonly history?: ReadonlyArray<Record<string, unknown>>;
  readonly errorCode?: string | null;
  readonly errorMessage?: string | null;
  readonly quoteExpiresAt: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly completedAt?: string | null;
}

export interface ConsumeTreasuryPolicyBudgetInput {
  readonly workspaceId: string;
  readonly transferId: string;
  readonly amountUsdCents: number;
  readonly submission?: {
    readonly customerId: string;
    readonly approvalId: string;
    readonly policyVersion: number;
    readonly termsHash: string;
  };
  readonly nowIso?: string;
}

export interface TreasuryTransferTransition {
  readonly expected: TreasuryTransferStoreRecord;
  readonly next: Pick<
    TreasuryTransferStoreRecord,
    | 'status'
    | 'sourceTxHash'
    | 'destinationTxHash'
    | 'externalMessageId'
    | 'actualDestinationMinor'
    | 'tracking'
    | 'errorCode'
    | 'history'
    | 'updatedAt'
    | 'completedAt'
  >;
}

export type ConsumeTreasuryPolicyBudgetFailureReason =
  | 'transfer_not_found'
  | 'transfer_not_approved'
  | 'policy_not_found'
  | 'policy_disabled_or_killed'
  | 'limit_or_cooldown_exceeded';

export type ConsumeTreasuryPolicyBudgetResult =
  | {
      readonly ok: true;
      readonly alreadyConsumedForTransfer: boolean;
      readonly policy: TreasuryPolicyStoreRecord;
    }
  | {
      readonly ok: false;
      readonly reason: ConsumeTreasuryPolicyBudgetFailureReason;
    };

export interface ReleaseTreasuryPolicyBudgetPreBurnInput {
  readonly workspaceId: string;
  readonly transferId: string;
  readonly nowIso?: string;
}

export interface ListTreasuryTransfersFilter {
  readonly status?: TreasuryTransferStatusDb;
  readonly rail?: TreasuryBridgeRailDb;
  readonly sourceTxHash?: string;
  readonly limit?: number;
}

export interface HarnessStore {
  seedDemoWorkspace(): Promise<{ workspace: WorkspaceRecord; user: UserRecord }>;
  getWorkspace(workspaceId: string): Promise<WorkspaceRecord | null>;
  ensurePersonalWorkspace(input: {
    readonly workspaceId: string;
    readonly customerId: string;
    readonly displayName: string;
    readonly whatsappUserId: string;
  }): Promise<void>;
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
  updateWhatsAppNotices(input: WhatsAppNoticeUpdate): Promise<ChannelIdentityRecord | null>;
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
  /** False when this person already has `limit` codes newer than `since`. */
  createChannelOtp(input: {
    channel: ChannelKind;
    externalUserId: string;
    email: string;
    codeHash: string;
    expiresAt: string;
    createdAt: string;
    limit: number;
    since: string;
  }): Promise<boolean>;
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
    currency: string;
    status?: OpsItemStatus;
    metadata?: Record<string, unknown>;
  }): Promise<OpsItemRecord>;
  listPendingApprovals(
    workspaceId: string,
    status?: ApprovalStatus
  ): Promise<PendingApprovalRecord[]>;
  getPendingApproval(approvalId: string): Promise<PendingApprovalRecord | null>;
  stageApproval(input: {
    now?: Date;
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
    now?: Date;
    approvalId: string;
    workspaceId: string;
    actorUserId: string;
    decision: 'approved' | 'rejected' | 'cancelled';
  }): Promise<PendingApprovalRecord | null>;
  createApprovalIntent(input: {
    now?: Date;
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
    idempotencyKey?: string;
    workspaceId: string;
    actorUserId?: string | null;
    category: string;
    action: string;
    targetType: string;
    targetId: string;
    metadata?: Record<string, unknown>;
  }): Promise<AuditEventRecord>;
  listAuditEvents(workspaceId: string, limit?: number): Promise<AuditEventRecord[]>;
  upsertCustomerWallet(
    input: UpsertCustomerWalletInput,
    mode?: 'insertOnly' | { readonly registration: CustomerWalletRecord }
  ): Promise<CustomerWalletRecord>;
  getCustomerWallet(customerId: string): Promise<CustomerWalletRecord | null>;
  getCustomerWalletByWhatsApp(whatsappUserId: string): Promise<CustomerWalletRecord | null>;
  listCustomerWallets(): Promise<CustomerWalletRecord[]>;
  getCustomerWalletByAddress(
    address: string,
    network?: InboundDepositNetwork
  ): Promise<CustomerWalletRecord | null>;
  updateCustomerWalletPasskeyCounter(
    customerId: string,
    counter: number,
    credentialId?: string
  ): Promise<boolean>;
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
    policy: Record<string, unknown>,
    expected?: Record<string, unknown>
  ): Promise<CustomerWalletRecord | null>;
  recordInboundDepositIfNew(input: RecordInboundDepositInput): Promise<RecordInboundDepositResult>;
  claimInboundDepositNotification(id: string, leaseMarker: string): Promise<boolean>;
  applyDepositReceiptStatus(
    id: string,
    input: { attempt: string; messageId: string; status: ReceiptDeliveryStatus; observedAt: string }
  ): Promise<InboundDepositRecord | null>;
  releaseInboundDepositNotification(id: string, leaseMarker: string): Promise<void>;
  markInboundDepositNotified(
    id: string,
    input: MarkInboundDepositNotifiedInput
  ): Promise<InboundDepositRecord | null>;
  listInboundDeposits(customerId: string, limit?: number): Promise<InboundDepositRecord[]>;
  saveWalletApprovalSession(
    input: SaveWalletApprovalSessionInput,
    mode?: 'insertOnly'
  ): Promise<WalletApprovalSessionRecord>;
  hasConsumedWalletNonce(customerId: string, nonce: string): Promise<boolean>;
  walletSpendSince(customerId: string, sinceIso: string): Promise<number | null>;
  /** Counts payments and claims without a result, and unopened links not returned, since `before`. */
  countOpenPayments(before: string): Promise<number>;
  getWalletApprovalSession(intentId: string): Promise<WalletApprovalSessionRecord | null>;
  getWalletApprovalForRequest(
    customerId: string,
    approvalId: string
  ): Promise<WalletApprovalSessionRecord | null>;
  listWalletApprovalSessions(
    customerId: string,
    limit?: number,
    includeOpenAt?: string
  ): Promise<WalletApprovalSessionRecord[]>;
  recordChainReceipt(event: ChainReceipt, binding?: StellarReceiptBinding): Promise<void>;
  getStellarRelayReceipt(
    network: 'stellar-testnet' | 'stellar-mainnet',
    job: StellarRelayJob
  ): Promise<(ChainReceipt & { innerHash: string | null }) | null>;
  getStellarReceiptFamily(
    network: 'stellar-testnet' | 'stellar-mainnet',
    hash: string
  ): Promise<{ innerHash: string; txHashes: readonly string[] } | null>;
  getChainReceipt(network: InboundDepositNetwork, txHash: string): Promise<ChainReceipt | null>;
  listWalletApprovalSessionsByTransaction(
    network: string,
    txHash: string
  ): Promise<WalletApprovalSessionRecord[]>;
  findUnconfirmedStellarApproval(
    network: 'stellar-testnet' | 'stellar-mainnet',
    match?: { invocationHash: string } | { senderAddress: string }
  ): Promise<WalletApprovalSessionRecord | null>;
  consumeWalletApprovalSession(
    input: ConsumeWalletApprovalSessionInput
  ): Promise<WalletApprovalSessionRecord | null>;
  updateWalletApprovalSessionExecution(
    intentId: string,
    executionResult: Record<string, unknown>,
    expected?: Record<string, unknown> | null,
    effect?: ApprovalReceiptEffect
  ): Promise<WalletApprovalSessionRecord | null>;
  saveFxConversion(input: SaveFxConversionInput): Promise<FxConversionStoreRecord>;
  getFxConversion(conversionId: string): Promise<FxConversionStoreRecord | null>;
  getFxConversionByIdempotencyKey(idempotencyKey: string): Promise<FxConversionStoreRecord | null>;
  listFxConversions(limit?: number): Promise<FxConversionStoreRecord[]>;
  listSubmittingFxConversions(
    arcWalletAddress: string,
    sinceIso: string
  ): Promise<FxConversionStoreRecord[]>;
  listFxConversionsByTxHash(txHash: string): Promise<FxConversionStoreRecord[]>;
  upsertCustomerCompliance(input: UpsertCustomerComplianceInput): Promise<CustomerComplianceRecord>;
  getCustomerCompliance(customerId: string): Promise<CustomerComplianceRecord | null>;
  saveClaimablePaymentLink(
    input: SaveClaimablePaymentLinkInput
  ): Promise<ClaimablePaymentLinkRecord>;
  getClaimablePaymentLink(id: string): Promise<ClaimablePaymentLinkRecord | null>;
  getClaimablePaymentLinkByTransaction(txHash: string): Promise<ClaimablePaymentLinkRecord | null>;
  getClaimablePaymentLinkByCodeHash(codeHash: string): Promise<ClaimablePaymentLinkRecord | null>;
  listClaimablePaymentLinks(
    senderCustomerId: string,
    limit?: number,
    includeActiveAt?: string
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
  getAnchorSessionByExternal(input: {
    network: AnchorNetwork;
    anchorDomain: string;
    externalTxId: string;
  }): Promise<AnchorSessionRecord | null>;
  listAnchorSessionsByTransaction(input: {
    network: AnchorNetwork;
    txHash: string;
  }): Promise<AnchorSessionRecord[]>;
  listAnchorSessions(
    customerId: string,
    limit?: number,
    owner?: {
      workspaceId: string;
      network: AnchorNetwork;
      walletAddress: string;
      after?: { createdAt: string; id: string };
    }
  ): Promise<AnchorSessionRecord[]>;
  updateAnchorSessionStatus(
    id: string,
    patch: UpdateAnchorSessionStatusPatch
  ): Promise<AnchorSessionRecord | null>;
  upsertYieldPosition(input: UpsertYieldPositionInput): Promise<YieldPositionRecord>;
  listYieldPositions(customerId: string): Promise<YieldPositionRecord[]>;
  listSavingsDepositVaults(input: {
    customerId: string;
    workspaceId: string;
    network: 'stellar-mainnet' | 'stellar-testnet';
  }): Promise<string[]>;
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
  findRemittanceSettlement(input: {
    readonly workspaceId: string;
    readonly customerId: string;
    readonly referenceOrId?: string;
    readonly txHash?: string;
    readonly approvalId?: string;
  }): Promise<RemittanceSettlementRecord | null>;
  listRemittanceSettlements(
    customerId: string,
    limit?: number
  ): Promise<RemittanceSettlementRecord[]>;
  updateRemittanceSettlement(
    settlementId: string,
    patch: UpdateRemittanceSettlementPatch
  ): Promise<RemittanceSettlementRecord | null>;
  getOrCreateReferralCode(workspaceId: string, referrerCustomerId: string): Promise<ReferralRecord>;
  getReferralByCode(code: string): Promise<ReferralRecord | null>;
  claimReferral(code: string, referredCustomerId: string): Promise<ReferralRecord | null>;
  qualifyReferral(
    referredCustomerId: string,
    settlementId: string,
    rewardCents: number
  ): Promise<ReferralRecord | null>;
  listReferralsByReferrer(referrerCustomerId: string): Promise<ReferralRecord[]>;
  registerMcpToken(record: McpTokenRecord): Promise<boolean>;
  getActiveMcpToken(id: string, nowSeconds: number): Promise<McpTokenRecord | null>;
  listActiveMcpTokens(
    workspaceId: string,
    actorId: string,
    nowSeconds: number
  ): Promise<McpTokenRecord[]>;
  revokeMcpToken(
    id: string,
    workspaceId: string,
    actorId: string,
    nowSeconds: number
  ): Promise<boolean>;
  saveMcpStash(input: SaveMcpStashInput): Promise<McpStashRecord>;
  getMcpStash(
    stashId: string,
    workspaceId: string,
    options?: GetMcpStashOptions
  ): Promise<McpStashRecord | null>;
  getMcpLoopState(sessionKey: string): Promise<McpLoopStateRecord | null>;
  recordMcpOutcomes(input: RecordMcpOutcomesInput): Promise<readonly number[]>;
  saveSessionDelegation(input: SaveSessionDelegationInput): Promise<SessionDelegationRecord>;
  getSessionDelegation(id: string, nowIso?: string): Promise<SessionDelegationRecord | null>;
  listSessionDelegations(customerId: string, nowIso?: string): Promise<SessionDelegationRecord[]>;
  updateSessionDelegation(
    id: string,
    patch: UpdateSessionDelegationPatch
  ): Promise<SessionDelegationRecord | null>;
  consumeSessionDelegationBudget(
    input: ConsumeSessionDelegationBudgetInput
  ): Promise<SessionDelegationRecord | null>;
  appendWhatsAppTurn(input: AppendWhatsAppTurnInput): Promise<WhatsAppTurnRecord>;
  listWhatsAppTurnHistory(
    workspaceId: string,
    channelThreadId: string,
    limit?: number
  ): Promise<WhatsAppTurnRecord[]>;
  createMerchantCharge(input: CreateMerchantChargeInput): Promise<MerchantChargeRecord>;
  getMerchantCharge(id: string): Promise<MerchantChargeRecord | null>;
  getMerchantChargeByTransaction(hash: string): Promise<MerchantChargeRecord | null>;
  hasPendingMerchantTransfer(network: string, sender: string, recipient: string): Promise<boolean>;
  transitionMerchantReceipt(input: MerchantReceiptTransition): Promise<MerchantChargeRecord | null>;
  getLatestMerchantChargeByCode(paymentCode: string): Promise<MerchantChargeRecord | null>;
  getActiveMerchantChargeByCode(
    paymentCode: string,
    nowIso?: string
  ): Promise<MerchantChargeRecord | null>;
  listMerchantCharges(
    workspaceId: string,
    filters?: ListMerchantChargesFilter
  ): Promise<readonly MerchantChargeRecord[]>;
  merchantSales(workspaceId: string, filters?: MerchantSalesFilter): Promise<MerchantSalesTotal[]>;
  payMerchantChargeAtomic(
    input: PayMerchantChargeAtomicInput
  ): Promise<PayMerchantChargeAtomicResult>;
  cancelMerchantChargeAtomic(id: string, nowIso: string): Promise<MerchantChargeRecord | null>;
  markMerchantChargeRefundPending(
    id: string,
    refundApprovalId: string,
    nowIso: string,
    previousApprovalId?: string | null
  ): Promise<MerchantChargeRecord | null>;
  completeMerchantChargeRefund(
    id: string,
    refundTxHash: string,
    nowIso: string,
    observation?: MerchantObservation
  ): Promise<MerchantChargeRecord | null>;
  upsertMerchantWebhook(input: UpsertMerchantWebhookInput): Promise<MerchantWebhookRecord>;
  listMerchantWebhooks(workspaceId: string): Promise<readonly MerchantWebhookRecord[]>;
  upsertMerchantReportSchedule(
    input: UpsertMerchantReportScheduleInput
  ): Promise<MerchantReportScheduleRecord>;
  listMerchantReportSchedules(
    workspaceId: string
  ): Promise<readonly MerchantReportScheduleRecord[]>;
  stageWalletInclusion(
    input: WalletTransferFact & { readonly blockHash: string }
  ): Promise<readonly WalletInclusion[]>;
  listWalletInclusions(input: WalletCashflowLocation): Promise<readonly WalletInclusion[]>;
  completeWalletInclusions(positions: readonly number[]): Promise<void>;
  upsertWalletCashflowEvent(
    input: UpsertWalletCashflowEventInput
  ): Promise<UpsertWalletCashflowEventResult>;
  tombstoneWalletCashflowEvents(input: TombstoneWalletCashflowEventsInput): Promise<number>;
  listWalletCashflowOwners(input: WalletCashflowLocation): Promise<readonly string[]>;
  listWalletCashflowByTransaction(
    input: ListWalletCashflowByTransactionInput
  ): Promise<readonly WalletCashflowEventRecord[]>;
  isWalletCashflowRemoved(input: WalletCashflowLocation): Promise<boolean>;
  /** The shared bills that these payment requests belong to. */
  listSplitsOfRequests(requestIds: readonly string[]): Promise<readonly SplitRequests[]>;
  /** Everything that happened in one wallet, newest first. Fewer rows than `limit` is the end. */
  listWalletHistory(query: WalletHistoryQuery): Promise<readonly WalletHistoryRow[]>;
  listWalletCashflowEvents(
    input: ListWalletCashflowEventsInput
  ): Promise<readonly WalletCashflowEventRecord[]>;
  getTreasuryPolicy(workspaceId: string): Promise<TreasuryPolicyStoreRecord | null>;
  upsertTreasuryPolicy(input: UpsertTreasuryPolicyInput): Promise<TreasuryPolicyStoreRecord | null>;
  engageTreasuryKillSwitch(input: {
    readonly workspaceId: string;
    readonly actorId: string;
    readonly environment: TreasuryEnvironmentDb;
    readonly nowIso: string;
  }): Promise<TreasuryPolicyStoreRecord>;
  isTreasurySourceLinked(address: string): Promise<boolean>;
  consumeTreasuryPolicyBudget(
    input: ConsumeTreasuryPolicyBudgetInput
  ): Promise<ConsumeTreasuryPolicyBudgetResult>;
  releaseTreasuryPolicyBudgetPreBurn(
    input: ReleaseTreasuryPolicyBudgetPreBurnInput
  ): Promise<boolean>;
  saveTreasuryTransfer(input: SaveTreasuryTransferInput): Promise<TreasuryTransferStoreRecord>;
  transitionTreasuryTransfer(
    input: TreasuryTransferTransition
  ): Promise<TreasuryTransferStoreRecord | null>;
  getTreasuryTransferByTransaction(
    network: string,
    txHash: string
  ): Promise<TreasuryTransferStoreRecord | null>;
  getTreasuryTransfer(transferId: string): Promise<TreasuryTransferStoreRecord | null>;
  getTreasuryTransferByIdempotencyKey(
    workspaceId: string,
    idempotencyKey: string
  ): Promise<TreasuryTransferStoreRecord | null>;
  getTreasuryTransferByApprovalId(approvalId: string): Promise<TreasuryTransferStoreRecord | null>;
  listTreasuryTransfers(
    workspaceId: string,
    filter?: ListTreasuryTransfersFilter
  ): Promise<readonly TreasuryTransferStoreRecord[]>;
}

export const DEMO_WORKSPACE_ID = 'ws_demo_stellar';
export const DEMO_USER_ID = 'usr_demo_founder';
export const DEMO_USER_EMAIL = 'founder@stellar-whatsapp.example';

export function toUtcDayIso(nowIso?: string): string {
  const parsed = nowIso ? new Date(nowIso) : new Date();
  if (Number.isNaN(parsed.getTime())) {
    return new Date().toISOString().slice(0, 10);
  }
  return parsed.toISOString().slice(0, 10);
}

export function toUtcIsoWeek(nowIso?: string): string {
  const parsed = nowIso ? new Date(nowIso) : new Date();
  const date = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const isoDay = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - isoDay);
  const isoYear = utc.getUTCFullYear();
  const yearStart = new Date(Date.UTC(isoYear, 0, 1));
  const weekNumber = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${String(isoYear).padStart(4, '0')}-W${String(weekNumber).padStart(2, '0')}`;
}

export function effectiveSpentTodayCents(
  record: Pick<SessionDelegationRecord, 'spentTodayCents' | 'spentDayIso'>,
  nowIso?: string
): number {
  const todayUtcIso = toUtcDayIso(nowIso);
  return record.spentDayIso === todayUtcIso ? record.spentTodayCents : 0;
}

export function effectiveTreasuryDailySpentUsdCents(
  policy: Pick<TreasuryPolicyStoreRecord, 'dailySpentUsdCents' | 'spentDayUtcIso'>,
  nowIso?: string
): number {
  const todayUtcIso = toUtcDayIso(nowIso);
  return policy.spentDayUtcIso === todayUtcIso ? policy.dailySpentUsdCents : 0;
}

export function effectiveTreasuryWeeklySpentUsdCents(
  policy: Pick<TreasuryPolicyStoreRecord, 'weeklySpentUsdCents' | 'spentWeekUtcIso'>,
  nowIso?: string
): number {
  const currentWeekUtcIso = toUtcIsoWeek(nowIso);
  return policy.spentWeekUtcIso === currentWeekUtcIso ? policy.weeklySpentUsdCents : 0;
}

export async function auditEventId(
  input: Parameters<HarnessStore['recordAuditEvent']>[0]
): Promise<string> {
  if (!input.idempotencyKey) return `aud_${crypto.randomUUID().slice(0, 12)}`;
  const { workspaceId, actorUserId, category, action, targetType, targetId, idempotencyKey } =
    input;
  const identity = [
    workspaceId,
    actorUserId ?? null,
    category,
    action,
    targetType,
    targetId,
    idempotencyKey,
  ];
  return 'aud_' + (await hashSecretToken(JSON.stringify(identity), 'pasillo:audit:v1'));
}

export async function hashSecretToken(value: string, salt = 'harness:token:v1'): Promise<string> {
  const bytes = new TextEncoder().encode(`${salt}:${value}`);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
