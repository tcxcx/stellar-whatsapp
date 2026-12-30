import type {
  anchorSessions,
  beneficiaries,
  claimablePaymentLinks,
  customerCompliance,
  customerWallets,
  fxConversions,
  fxRateAlerts,
  inboundDeposits,
  mcpLoopState,
  mcpStashes,
  MerchantChargeStatus,
  merchantCharges,
  merchantReportSchedules,
  merchantWebhooks,
  referrals,
  remittanceSettlements,
  sessionDelegations,
  TreasuryBridgeRailDb,
  TreasuryEnvironmentDb,
  TreasuryTransferStatusDb,
  treasuryPolicies,
  treasuryTransfers,
  walletApprovalSessions,
  walletCashflowEvents,
  walletGuardians,
  whatsappTurnHistory,
  yieldPositions,
} from './schema';
import {
  effectiveTreasuryDailySpentUsdCents,
  effectiveTreasuryWeeklySpentUsdCents,
  newMerchantChargeId,
} from './store';
import type {
  ConsumeTreasuryPolicyBudgetFailureReason,
  ConsumeTreasuryPolicyBudgetInput,
  AnchorSessionRecord,
  BeneficiaryRecord,
  ClaimablePaymentLinkRecord,
  CreateMerchantChargeInput,
  CustomerComplianceRecord,
  CustomerWalletRecord,
  FxConversionStoreRecord,
  FxRateAlertRecord,
  InboundDepositRecord,
  McpLoopStateRecord,
  McpStashRecord,
  MerchantChargeRecord,
  MerchantReportScheduleRecord,
  MerchantWebhookRecord,
  PayMerchantChargeFailureReason,
  RecordInboundDepositInput,
  ReferralRecord,
  RemittanceSettlementRecord,
  SaveTreasuryTransferInput,
  SessionDelegationRecord,
  TreasuryPolicyStoreRecord,
  TreasuryTransferStoreRecord,
  UpsertTreasuryPolicyInput,
  UpsertWalletCashflowEventInput,
  WalletApprovalSessionRecord,
  WalletCashflowEventRecord,
  WalletCashflowLocation,
  WalletGuardianRecord,
  WhatsAppTurnRecord,
  YieldPositionRecord,
} from './store';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function safeJsonParse(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function safeJsonParseNullable(raw: string | null): Record<string, unknown> | null {
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function safeJsonParseRecordArray(raw: string): ReadonlyArray<Record<string, unknown>> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isRecord);
  } catch {
    return [];
  }
}

export function safeJsonParseStringArray(raw: string): ReadonlyArray<string> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    return [];
  }
}

export function cloneRecord(record: Record<string, unknown>): Record<string, unknown> {
  return safeJsonParse(JSON.stringify(record));
}

export function cloneNullableRecord(
  record: Record<string, unknown> | null
): Record<string, unknown> | null {
  if (record === null) return null;
  return cloneRecord(record);
}

export function cloneRecordArray(
  items: ReadonlyArray<Record<string, unknown>>
): ReadonlyArray<Record<string, unknown>> {
  return safeJsonParseRecordArray(JSON.stringify(items));
}

export function cloneStringArray(items: ReadonlyArray<string>): ReadonlyArray<string> {
  return [...items];
}

export function mapReversed<T, U>(items: readonly T[], fn: (item: T) => U): U[] {
  const out: U[] = [];
  for (let i = items.length - 1; i >= 0; i -= 1) {
    out.push(fn(items[i]!));
  }
  return out;
}

export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function isDuplicateColumnError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /duplicate column/i.test(message);
}

export function isUniqueConstraintError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current !== null && current !== undefined; depth += 1) {
    const message = current instanceof Error ? current.message : String(current);
    if (/unique constraint|sqlite_constraint_unique/i.test(message)) {
      return true;
    }
    if (typeof current === 'object' && 'code' in current) {
      const code = String((current as { code?: unknown }).code ?? '');
      if (/sqlite_constraint_unique|sqlite_constraint/i.test(code)) {
        return true;
      }
    }
    current =
      typeof current === 'object' && 'cause' in current
        ? (current as { cause?: unknown }).cause
        : null;
  }
  return false;
}

export function toCustomerWalletRecord(
  row: typeof customerWallets.$inferSelect
): CustomerWalletRecord {
  return {
    customerId: row.customerId,
    workspaceId: row.workspaceId,
    whatsappUserId: row.whatsappUserId,
    displayName: row.displayName,
    stellarNetwork: row.stellarNetwork,
    stellarAddress: row.stellarAddress,
    stellarDeployed: row.stellarDeployed,
    arcNetwork: row.arcNetwork,
    arcAddress: row.arcAddress,
    arcDeployed: row.arcDeployed,
    passkeyCredentialId: row.passkeyCredentialId,
    passkeyPublicKeySpki: row.passkeyPublicKeySpki,
    passkeyRpId: row.passkeyRpId,
    passkeyCounter: row.passkeyCounter,
    holdings: safeJsonParseRecordArray(row.holdingsJson),
    locale: row.locale ?? null,
    onchainPolicy: safeJsonParse(row.onchainPolicyJson ?? '{}'),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toWalletApprovalSessionRecord(
  row: typeof walletApprovalSessions.$inferSelect
): WalletApprovalSessionRecord {
  return {
    intentId: row.intentId,
    approvalId: row.approvalId,
    workspaceId: row.workspaceId,
    customerId: row.customerId,
    sessionKind: row.sessionKind,
    tokenHash: row.tokenHash,
    channelThreadId: row.channelThreadId,
    recipientDisplayName: row.recipientDisplayName,
    bankDisplayName: row.bankDisplayName,
    destinationCity: row.destinationCity,
    prepared: safeJsonParse(row.preparedJson),
    simulation: safeJsonParse(row.simulationJson),
    steps: safeJsonParseRecordArray(row.stepsJson),
    executionResult: safeJsonParseNullable(row.executionResultJson),
    locale: row.locale ?? null,
    expiresAt: row.expiresAt,
    consumedAt: row.consumedAt,
    createdAt: row.createdAt,
  };
}

export function toFxConversionStoreRecord(
  row: typeof fxConversions.$inferSelect
): FxConversionStoreRecord {
  return {
    conversionId: row.conversionId,
    idempotencyKey: row.idempotencyKey,
    payload: safeJsonParse(row.payloadJson),
    updatedAt: row.updatedAt,
    createdAt: row.createdAt,
  };
}

export function toCustomerComplianceRecord(
  row: typeof customerCompliance.$inferSelect
): CustomerComplianceRecord {
  return {
    customerId: row.customerId,
    diditSessionId: row.diditSessionId,
    kycStatus: row.kycStatus,
    fullName: row.fullName,
    documentNumber: row.documentNumber,
    countryCode: row.countryCode,
    lastTransactionId: row.lastTransactionId,
    lastTransactionStatus: row.lastTransactionStatus,
    lastTransactionScore: row.lastTransactionScore,
    lastTransactionRules: safeJsonParseRecordArray(row.lastTransactionRulesJson),
    walletAlerts: safeJsonParseRecordArray(row.walletAlertsJson),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function normalizeInboundDepositRecord(
  input: RecordInboundDepositInput
): InboundDepositRecord {
  return {
    id: input.id ?? `dep_${crypto.randomUUID().slice(0, 12)}`,
    customerId: input.customerId,
    workspaceId: input.workspaceId,
    network: input.network,
    asset: input.asset.trim().toUpperCase(),
    amountMinor: input.amountMinor,
    amountDisplayCents: input.amountDisplayCents,
    currency: input.currency.trim().toUpperCase(),
    txHash: input.txHash.trim().toLowerCase(),
    logIndex: input.logIndex ?? 0,
    senderAddress:
      input.senderAddress === undefined || input.senderAddress === null
        ? null
        : input.senderAddress.trim() || null,
    source: input.source,
    notifiedAt: null,
    whatsappMessageId: null,
    whatsappAttempt: null,
    whatsappStatus: null,
    createdAt: input.createdAt ?? new Date().toISOString(),
  };
}

export function toInboundDepositRecord(
  row: typeof inboundDeposits.$inferSelect
): InboundDepositRecord {
  return {
    id: row.id,
    customerId: row.customerId,
    workspaceId: row.workspaceId,
    network: row.network,
    asset: row.asset,
    amountMinor: row.amountMinor,
    amountDisplayCents: row.amountDisplayCents,
    currency: row.currency,
    txHash: row.txHash,
    logIndex: row.logIndex,
    senderAddress: row.senderAddress,
    source: row.source,
    notifiedAt: row.notifiedAt,
    whatsappMessageId: row.whatsappMessageId,
    whatsappAttempt: row.whatsappAttempt,
    whatsappStatus: row.whatsappStatus,
    createdAt: row.createdAt,
  };
}

export function toClaimablePaymentLinkRecord(
  row: typeof claimablePaymentLinks.$inferSelect
): ClaimablePaymentLinkRecord {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    senderCustomerId: row.senderCustomerId,
    kind: row.kind,
    claimCodeHash: row.claimCodeHash,
    recipientHint: row.recipientHint,
    note: row.note,
    assetCode: row.assetCode,
    amountCents: row.amountCents,
    currency: row.currency,
    escrowMode: row.escrowMode,
    onchainEscrowId: row.onchainEscrowId,
    status: row.status,
    txHash: row.txHash,
    claimTxHash: row.claimTxHash,
    claimedByCustomerId: row.claimedByCustomerId,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toWalletGuardianRecord(
  row: typeof walletGuardians.$inferSelect
): WalletGuardianRecord {
  return {
    id: row.id,
    customerId: row.customerId,
    guardianLabel: row.guardianLabel,
    guardianWaId: row.guardianWaId,
    signerKey: row.signerKey,
    policyType: row.policyType,
    contextRuleId: row.contextRuleId,
    weight: row.weight,
    status: row.status,
    recoveryStatus: row.recoveryStatus,
    recoveryUnlockAt: row.recoveryUnlockAt,
    recoveryNewPasskeySpki: row.recoveryNewPasskeySpki,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toAnchorSessionRecord(
  row: typeof anchorSessions.$inferSelect
): AnchorSessionRecord {
  return {
    id: row.id,
    customerId: row.customerId,
    workspaceId: row.workspaceId,
    network: row.network,
    walletAddress: row.walletAddress,
    revision: row.revision,
    settlement: row.settlement,
    anchorDomain: row.anchorDomain,
    kind: row.kind,
    externalTxId: row.externalTxId,
    interactiveUrl: row.interactiveUrl,
    assetCode: row.assetCode,
    amountCents: row.amountCents,
    status: row.status,
    memo: row.memo,
    stellarTxHash: row.stellarTxHash,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toYieldPositionRecord(
  row: typeof yieldPositions.$inferSelect
): YieldPositionRecord {
  return {
    id: row.id,
    customerId: row.customerId,
    protocol: row.protocol,
    vaultAddress: row.vaultAddress,
    assetCode: row.assetCode,
    principalUnits: row.principalUnits,
    sharesUnits: row.sharesUnits,
    usdEquivalentCents: row.usdEquivalentCents,
    apyBps: row.apyBps,
    lastTxHash: row.lastTxHash,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toFxRateAlertRecord(row: typeof fxRateAlerts.$inferSelect): FxRateAlertRecord {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    customerId: row.customerId,
    whatsappUserId: row.whatsappUserId,
    baseCurrency: row.baseCurrency,
    quoteCurrency: row.quoteCurrency,
    direction: row.direction,
    targetRateMicros: row.targetRateMicros,
    consentBinding: row.consentBinding,
    observedRateMicros: row.observedRateMicros,
    status: row.status,
    cooldownUntil: row.cooldownUntil,
    lastTriggeredAt: row.lastTriggeredAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toBeneficiaryRecord(row: typeof beneficiaries.$inferSelect): BeneficiaryRecord {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    customerId: row.customerId,
    fullName: row.fullName,
    countryCode: row.countryCode,
    city: row.city,
    deliveryRail: row.deliveryRail,
    bankCode: row.bankCode,
    bankName: row.bankName,
    accountType: row.accountType,
    accountNumber: row.accountNumber,
    documentId: row.documentId,
    walletProvider: row.walletProvider,
    phoneNumber: row.phoneNumber,
    pickupPartner: row.pickupPartner,
    metadata: safeJsonParse(row.metadataJson),
    lastUsedAt: row.lastUsedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toRemittanceSettlementRecord(
  row: typeof remittanceSettlements.$inferSelect
): RemittanceSettlementRecord {
  return {
    settlementId: row.settlementId,
    workspaceId: row.workspaceId,
    customerId: row.customerId,
    quoteId: row.quoteId,
    beneficiaryId: row.beneficiaryId,
    corridor: row.corridor,
    deliveryRail: row.deliveryRail,
    sendCurrency: row.sendCurrency,
    receiveCurrency: row.receiveCurrency,
    sendAmountCents: row.sendAmountCents,
    feeCents: row.feeCents,
    receiveAmountCents: row.receiveAmountCents,
    fxRate: row.fxRate,
    sourceChain: row.sourceChain,
    walletTxHash: row.walletTxHash,
    idempotencyKey: row.idempotencyKey,
    status: row.status,
    referenceCode: row.referenceCode,
    providerName: row.providerName,
    providerReference: row.providerReference,
    receiptUrl: row.receiptUrl,
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
    metadata: safeJsonParse(row.metadataJson),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toReferralRecord(row: typeof referrals.$inferSelect): ReferralRecord {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    referrerCustomerId: row.referrerCustomerId,
    referralCode: row.referralCode,
    referredCustomerId: row.referredCustomerId,
    status: row.status,
    rewardCents: row.rewardCents,
    currency: row.currency,
    qualifyingSettlementId: row.qualifyingSettlementId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toMcpStashRecord(row: typeof mcpStashes.$inferSelect): McpStashRecord {
  return {
    stashId: row.stashId,
    workspaceId: row.workspaceId,
    actorId: row.actorId,
    sessionId: row.sessionId,
    toolName: row.toolName,
    contentType: row.contentType,
    totalBytes: row.totalBytes,
    payloadText: row.payloadText,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
  };
}

export function toMcpLoopStateRecord(row: typeof mcpLoopState.$inferSelect): McpLoopStateRecord {
  return {
    sessionKey: row.sessionKey,
    lastFingerprint: row.lastFingerprint,
    consecutiveCount: row.consecutiveCount,
    lastOk: row.lastOk,
    updatedAt: row.updatedAt,
  };
}

export function toSessionDelegationRecord(
  row: typeof sessionDelegations.$inferSelect
): SessionDelegationRecord {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    customerId: row.customerId,
    delegateLabel: row.delegateLabel,
    delegatePublicKey: row.delegatePublicKey,
    scopeKind: row.scopeKind,
    recurrence: row.recurrence,
    termsHash: row.termsHash,
    maxPerTxCents: row.maxPerTxCents,
    maxDailyCents: row.maxDailyCents,
    spentTodayCents: row.spentTodayCents,
    spentDayIso: row.spentDayIso,
    allowedCorridors: safeJsonParseStringArray(row.allowedCorridorsJson),
    contextRuleId: row.contextRuleId,
    status: row.status,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toWhatsAppTurnRecord(
  row: typeof whatsappTurnHistory.$inferSelect
): WhatsAppTurnRecord {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    channelThreadId: row.channelThreadId,
    role: row.role,
    content: row.content,
    metadata: safeJsonParse(row.metadataJson),
    createdAt: row.createdAt,
  };
}

export const MERCHANT_PAYMENT_CODE_TTL_MS = 180_000;

export function isMerchantChargeStatus(value: string): value is MerchantChargeStatus {
  switch (value) {
    case 'open':
    case 'processing':
    case 'reversed':
    case 'paid':
    case 'expired':
    case 'cancelled':
    case 'refund_pending':
    case 'refunded':
      return true;
    default:
      return false;
  }
}

export function generateSixDigitPaymentCode(): string {
  const buf = new Uint32Array(1);
  const rejectionLimit = 4_294_000_000;
  let value = rejectionLimit;
  while (value >= rejectionLimit) {
    crypto.getRandomValues(buf);
    value = buf[0]!;
  }
  return String(value % 1_000_000).padStart(6, '0');
}

export function normalizeCreateMerchantChargeRecord(
  input: CreateMerchantChargeInput
): MerchantChargeRecord {
  const id = input.id ?? newMerchantChargeId();
  const createdAt = input.createdAt ?? new Date().toISOString();
  const createdMs = Date.parse(createdAt);
  if (Number.isNaN(createdMs)) {
    throw new Error(`Invalid createdAt ISO timestamp: ${createdAt}`);
  }
  const updatedAt = input.updatedAt ?? createdAt;
  const currency = (input.currency ?? 'USD').trim().toUpperCase() || 'USD';
  const expectedFixedAmount = input.mode !== 'static_qr';
  if (input.fixedAmount !== undefined && input.fixedAmount !== expectedFixedAmount) {
    throw new Error(`fixedAmount must be ${String(expectedFixedAmount)} for mode ${input.mode}`);
  }

  let amountCents: number | null;
  let paymentCode: string | null;
  let paymentCodeExpiresAt: string | null;

  if (input.mode === 'static_qr') {
    if (input.amountCents !== undefined && input.amountCents !== null) {
      throw new Error('static_qr charges must have null amountCents');
    }
    if (input.paymentCode !== undefined && input.paymentCode !== null) {
      throw new Error('static_qr charges must have null paymentCode');
    }
    if (input.paymentCodeExpiresAt !== undefined && input.paymentCodeExpiresAt !== null) {
      throw new Error('static_qr charges must have null paymentCodeExpiresAt');
    }
    amountCents = null;
    paymentCode = null;
    paymentCodeExpiresAt = null;
  } else {
    if (
      typeof input.amountCents !== 'number' ||
      !Number.isSafeInteger(input.amountCents) ||
      input.amountCents <= 0
    ) {
      throw new Error(`mode ${input.mode} requires a positive integer amountCents`);
    }
    amountCents = input.amountCents;

    if (input.mode === 'payment_code') {
      const code = input.paymentCode ?? generateSixDigitPaymentCode();
      if (!/^\d{6}$/.test(code)) {
        throw new Error('paymentCode must be a 6-digit numeric string');
      }
      paymentCode = code;
      paymentCodeExpiresAt = new Date(createdMs + MERCHANT_PAYMENT_CODE_TTL_MS).toISOString();
    } else {
      if (input.paymentCode !== undefined && input.paymentCode !== null) {
        if (!/^\d{6}$/.test(input.paymentCode)) {
          throw new Error('paymentCode must be a 6-digit numeric string');
        }
        paymentCode = input.paymentCode;
      } else {
        paymentCode = null;
      }
      paymentCodeExpiresAt = input.paymentCodeExpiresAt ?? null;
    }
  }

  const metadata = cloneRecord(input.metadata ?? {});
  delete metadata['paymentReceipt'];
  delete metadata['refundReceipt'];
  return {
    id,
    workspaceId: input.workspaceId,
    merchantCustomerId: input.merchantCustomerId,
    mode: input.mode,
    branchId: input.branchId ?? null,
    registerId: input.registerId ?? null,
    concept: input.concept,
    detail: input.detail ?? null,
    currency,
    amountCents,
    fixedAmount: expectedFixedAmount,
    paymentCode,
    paymentCodeExpiresAt,
    stellarUri: input.stellarUri,
    payUrl: input.payUrl,
    status: input.status ?? 'open',
    paidAmountCents: null,
    payerCustomerId: null,
    payerAddress: null,
    txHash: null,
    settlementDayIso: null,
    parentStaticChargeId: null,
    refundApprovalId: null,
    refundTxHash: null,
    metadata,
    createdAt,
    updatedAt,
    paidAt: null,
    cancelledAt: null,
    refundedAt: null,
  };
}

export function classifyFixedChargePayFailure(
  charge: MerchantChargeRecord | null,
  paidAmountCents: number,
  nowIso: string
): PayMerchantChargeFailureReason {
  if (!charge) return 'not_found';
  if (charge.status === 'expired') return 'expired';
  if (charge.status !== 'open') return 'already_used';
  if (charge.paymentCodeExpiresAt !== null && charge.paymentCodeExpiresAt <= nowIso) {
    return 'expired';
  }
  if (charge.amountCents === null || charge.amountCents !== paidAmountCents) {
    return 'amount_immutable';
  }
  return 'already_used';
}

export function toMerchantChargeRecord(
  row: typeof merchantCharges.$inferSelect
): MerchantChargeRecord {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    merchantCustomerId: row.merchantCustomerId,
    mode: row.mode,
    branchId: row.branchId,
    registerId: row.registerId,
    concept: row.concept,
    detail: row.detail,
    currency: row.currency,
    amountCents: row.amountCents,
    fixedAmount: row.fixedAmount,
    paymentCode: row.paymentCode,
    paymentCodeExpiresAt: row.paymentCodeExpiresAt,
    stellarUri: row.stellarUri,
    payUrl: row.payUrl,
    status: row.status,
    paidAmountCents: row.paidAmountCents,
    payerCustomerId: row.payerCustomerId,
    payerAddress: row.payerAddress,
    txHash: row.txHash,
    settlementDayIso: row.settlementDayIso,
    parentStaticChargeId: row.parentStaticChargeId,
    refundApprovalId: row.refundApprovalId,
    refundTxHash: row.refundTxHash,
    metadata: safeJsonParse(row.metadataJson),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    paidAt: row.paidAt,
    cancelledAt: row.cancelledAt,
    refundedAt: row.refundedAt,
  };
}

export function toMerchantWebhookRecord(
  row: typeof merchantWebhooks.$inferSelect
): MerchantWebhookRecord {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    url: row.url,
    signingSecret: row.signingSecret,
    merchantCustomerId: row.merchantCustomerId,
    revision: row.revision,
    revokedAt: row.revokedAt,
    events: safeJsonParseStringArray(row.eventsJson),
    notifyWhatsappPhone: row.notifyWhatsappPhone,
    notifyEmail: row.notifyEmail,
    active: row.active,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toMerchantReportScheduleRecord(
  row: typeof merchantReportSchedules.$inferSelect
): MerchantReportScheduleRecord {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    branchId: row.branchId,
    cadence: row.cadence,
    deliveryChannel: row.deliveryChannel,
    destination: row.destination,
    active: row.active,
    lastSentAt: row.lastSentAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function normalizeOptionalTrimmedString(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function normalizeCashflowLocation(input: WalletCashflowLocation) {
  const txHash = input.txHash.trim().toLowerCase();
  if (!txHash) {
    throw new Error('txHash must be a non-empty string');
  }
  const logIndex = input.logIndex ?? -1;
  if (!Number.isSafeInteger(logIndex) || logIndex < -1) {
    throw new Error(`logIndex must be an integer >= -1, received ${String(logIndex)}`);
  }
  const blockOrLedger = input.blockOrLedger ?? null;
  if (blockOrLedger !== null && (!Number.isSafeInteger(blockOrLedger) || blockOrLedger < 0)) {
    throw new Error('blockOrLedger must be null or a non-negative safe integer');
  }
  return {
    network: input.network,
    txHash,
    logIndex,
    blockOrLedger,
    blockHash: normalizeOptionalTrimmedString(input.blockHash)?.toLowerCase() ?? null,
  };
}

export function normalizeWalletCashflowEventInput(
  input: UpsertWalletCashflowEventInput
): WalletCashflowEventRecord {
  const location = normalizeCashflowLocation(input);
  if (!Number.isSafeInteger(input.amountDisplayCents) || input.amountDisplayCents < 0) {
    throw new Error(
      `amountDisplayCents must be a non-negative safe integer, received ${String(input.amountDisplayCents)}`
    );
  }
  const amountUsdCents = input.amountUsdCents ?? null;
  if (amountUsdCents !== null && (!Number.isSafeInteger(amountUsdCents) || amountUsdCents < 0)) {
    throw new Error(
      `amountUsdCents must be null or a non-negative safe integer, received ${String(amountUsdCents)}`
    );
  }
  const fxRateMicros = input.fxRateMicros ?? null;
  if (fxRateMicros !== null && (!Number.isSafeInteger(fxRateMicros) || fxRateMicros <= 0)) {
    throw new Error(
      `fxRateMicros must be null or a positive safe integer, received ${String(fxRateMicros)}`
    );
  }
  if (!Number.isSafeInteger(input.occurredAtMs)) {
    throw new Error(
      `occurredAtMs must be a safe integer timestamp, received ${String(input.occurredAtMs)}`
    );
  }
  const asset = input.asset.trim().toUpperCase();
  if (!asset) {
    throw new Error('asset must be a non-empty string');
  }
  const amountMinor = input.amountMinor.trim();
  if (!/^\d+$/.test(amountMinor) || BigInt(amountMinor) <= 0n) {
    throw new Error('amountMinor must be a positive integer');
  }
  const currency = (input.currency ?? 'USD').trim().toUpperCase() || 'USD';
  const now = new Date().toISOString();

  return {
    id: input.id ?? `cf_${crypto.randomUUID()}`,
    customerId: input.customerId,
    workspaceId: input.workspaceId,
    ...location,
    direction: input.direction,
    kind: input.kind,
    category: input.category ?? 'other',
    provenance: input.provenance,
    asset,
    currency,
    amountMinor: BigInt(amountMinor).toString(),
    amountDisplayCents: input.amountDisplayCents,
    amountUsdCents,
    fxRateMicros,
    fxSource: input.fxSource ?? 'unquoted',
    counterpartyAddress: normalizeOptionalTrimmedString(input.counterpartyAddress),
    counterpartyLabel: normalizeOptionalTrimmedString(input.counterpartyLabel),
    referenceId: normalizeOptionalTrimmedString(input.referenceId),
    occurredAtMs: input.occurredAtMs,
    reorgedAt: null,
    createdAt: input.createdAt ?? now,
    updatedAt: input.updatedAt ?? now,
  };
}

function resolveCashflowFxMerge(
  existing: Pick<WalletCashflowEventRecord, 'amountUsdCents' | 'fxRateMicros' | 'fxSource'>,
  incoming: Pick<WalletCashflowEventRecord, 'amountUsdCents' | 'fxRateMicros' | 'fxSource'>
): Pick<WalletCashflowEventRecord, 'amountUsdCents' | 'fxRateMicros' | 'fxSource'> {
  const existingUnquoted = existing.amountUsdCents === null || existing.fxSource === 'unquoted';
  const incomingHasQuote =
    incoming.amountUsdCents !== null &&
    (incoming.fxSource !== 'unquoted' || existing.amountUsdCents === null);
  if (existingUnquoted && incomingHasQuote) {
    return {
      amountUsdCents: incoming.amountUsdCents,
      fxRateMicros: incoming.fxRateMicros,
      fxSource: incoming.fxSource,
    };
  }
  return {
    amountUsdCents: existing.amountUsdCents,
    fxRateMicros: existing.fxRateMicros,
    fxSource: existing.fxSource,
  };
}

export function matchesCashflowLeg(
  existing: WalletCashflowEventRecord,
  incoming: WalletCashflowEventRecord
): boolean {
  const replacement =
    existing.reorgedAt !== null &&
    existing.logIndex === incoming.logIndex &&
    !hasProtocolDetails(incoming);
  return (
    existing.workspaceId === incoming.workspaceId &&
    existing.asset === incoming.asset &&
    existing.amountMinor === incoming.amountMinor &&
    (existing.counterpartyAddress?.toLowerCase() === incoming.counterpartyAddress?.toLowerCase() ||
      (!replacement && (!existing.counterpartyAddress || !incoming.counterpartyAddress)))
  );
}

export function hasProtocolDetails(row: WalletCashflowEventRecord) {
  return (
    row.logIndex === -1 ||
    ![
      'goldsky_webhook',
      'stellar_webhook',
      'webhook',
      'stellar_rpc_poll',
      'arc_rpc_poll',
      'chain_backfill',
    ].includes(row.provenance)
  );
}

export function mergeCashflowLeg(
  existing: WalletCashflowEventRecord,
  incoming: WalletCashflowEventRecord,
  verifiedReplacement = false
): WalletCashflowEventRecord {
  if (existing.workspaceId !== incoming.workspaceId) {
    throw new Error('Conflicting wallet cashflow identity');
  }
  const direct = incoming.logIndex === -1 && !verifiedReplacement;
  const older =
    existing.blockOrLedger !== null &&
    (incoming.blockOrLedger === null
      ? existing.logIndex >= 0 && !direct
      : incoming.blockOrLedger < existing.blockOrLedger);
  if ((!direct || existing.reorgedAt === null) && (incoming.reorgedAt !== null || older)) {
    return existing;
  }
  if (!matchesCashflowLeg(existing, incoming)) {
    if (existing.reorgedAt !== null && !direct && incoming.logIndex === existing.logIndex) {
      return { ...incoming, id: existing.id, createdAt: existing.createdAt };
    }
    throw new Error('Conflicting wallet cashflow identity');
  }
  const protocol = hasProtocolDetails(incoming);
  const preferred = protocol ? incoming : existing;
  const fallback = protocol ? existing : incoming;
  const newBlock =
    existing.reorgedAt !== null ||
    (incoming.blockOrLedger !== null && incoming.blockOrLedger !== existing.blockOrLedger);
  return {
    ...existing,
    logIndex: direct ? existing.logIndex : incoming.logIndex,
    blockOrLedger: direct
      ? (existing.blockOrLedger ?? incoming.blockOrLedger)
      : (incoming.blockOrLedger ?? existing.blockOrLedger),
    blockHash: direct
      ? (existing.blockHash ?? incoming.blockHash)
      : (incoming.blockHash ?? (newBlock ? null : existing.blockHash)),
    kind: preferred.kind,
    provenance: preferred.provenance,
    category: preferred.category !== 'other' ? preferred.category : fallback.category,
    ...resolveCashflowFxMerge(existing, incoming),
    counterpartyAddress: existing.counterpartyAddress ?? incoming.counterpartyAddress,
    counterpartyLabel: preferred.counterpartyLabel ?? fallback.counterpartyLabel,
    referenceId: preferred.referenceId ?? fallback.referenceId,
    occurredAtMs:
      !direct && (existing.logIndex === -1 || newBlock)
        ? incoming.occurredAtMs
        : existing.occurredAtMs,
    reorgedAt: direct ? existing.reorgedAt : incoming.reorgedAt,
    updatedAt: incoming.updatedAt,
  };
}

export function clampWalletCashflowListLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return 1000;
  return Math.min(5000, Math.max(0, Math.trunc(limit)));
}

export function toWalletCashflowEventRecord(
  row: typeof walletCashflowEvents.$inferSelect
): WalletCashflowEventRecord {
  return {
    id: row.id,
    customerId: row.customerId,
    workspaceId: row.workspaceId,
    network: row.network,
    txHash: row.txHash,
    logIndex: row.logIndex,
    blockOrLedger: row.blockOrLedger,
    blockHash: row.blockHash,
    direction: row.direction,
    kind: row.kind,
    category: row.category,
    provenance: row.provenance,
    asset: row.asset,
    currency: row.currency,
    amountMinor: row.amountMinor,
    amountDisplayCents: row.amountDisplayCents,
    amountUsdCents: row.amountUsdCents,
    fxRateMicros: row.fxRateMicros,
    fxSource: row.fxSource,
    counterpartyAddress: row.counterpartyAddress,
    counterpartyLabel: row.counterpartyLabel,
    referenceId: row.referenceId,
    occurredAtMs: row.occurredAtMs,
    reorgedAt: row.reorgedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function isTreasuryBridgeRail(value: string): value is TreasuryBridgeRailDb {
  switch (value) {
    case 'cctp':
    case 'layerzero':
    case 'axelar':
      return true;
    default:
      return false;
  }
}

export function isTreasuryEnvironment(value: string): value is TreasuryEnvironmentDb {
  return value === 'testnet' || value === 'mainnet';
}

export function isTreasuryTransferStatus(value: string): value is TreasuryTransferStatusDb {
  switch (value) {
    case 'quoted':
    case 'staged_approval':
    case 'approved':
    case 'source_submitted':
    case 'awaiting_l1_finality':
    case 'attesting_or_verifying':
    case 'destination_pending_relay':
    case 'completed':
    case 'failed':
    case 'failed_stranded':
    case 'cancelled':
    case 'expired':
      return true;
    default:
      return false;
  }
}

export function safeJsonParseTreasuryRails(raw: string): readonly TreasuryBridgeRailDb[] {
  return safeJsonParseStringArray(raw).filter(isTreasuryBridgeRail);
}

export const ENDED_TREASURY_STATUSES: readonly TreasuryTransferStatusDb[] = [
  'completed',
  'failed',
  'cancelled',
  'expired',
];

export function normalizeTreasuryNowIso(nowIso?: string): string {
  const parsed = nowIso ? Date.parse(nowIso) : Number.NaN;
  if (Number.isNaN(parsed)) {
    return new Date().toISOString();
  }
  return new Date(parsed).toISOString();
}

function isTreasuryCooldownSatisfied(
  policy: Pick<TreasuryPolicyStoreRecord, 'cooldownSeconds' | 'lastExecutedAt'>,
  nowIso: string
): boolean {
  if (policy.cooldownSeconds <= 0 || policy.lastExecutedAt === null) {
    return true;
  }
  const lastMs = Date.parse(policy.lastExecutedAt);
  const nowMs = Date.parse(nowIso);
  if (Number.isNaN(lastMs) || Number.isNaN(nowMs)) {
    return false;
  }
  return nowMs >= lastMs + policy.cooldownSeconds * 1000;
}

/** Why a policy refuses to count a transfer now, or null when nothing in it does. */
export function treasuryBudgetRefusal(
  transfer: TreasuryTransferStoreRecord,
  policy: TreasuryPolicyStoreRecord | null,
  { amountUsdCents, submission }: ConsumeTreasuryPolicyBudgetInput,
  nowIso: string
): ConsumeTreasuryPolicyBudgetFailureReason | null {
  if (transfer.status !== 'approved' || transfer.amountUsdCents !== amountUsdCents) {
    return 'transfer_not_approved';
  }
  if (!policy) return 'policy_not_found';
  if (
    !policy.enabled ||
    policy.killSwitchEngaged ||
    (submission &&
      (policy.policyVersion !== submission.policyVersion ||
        policy.customerId !== submission.customerId))
  ) {
    return 'policy_disabled_or_killed';
  }
  const daily = effectiveTreasuryDailySpentUsdCents(policy, nowIso) + amountUsdCents;
  const weekly = effectiveTreasuryWeeklySpentUsdCents(policy, nowIso) + amountUsdCents;
  return amountUsdCents > policy.maxSingleTransferUsdCents ||
    daily > policy.maxDailyVolumeUsdCents ||
    weekly > policy.maxWeeklyVolumeUsdCents ||
    !isTreasuryCooldownSatisfied(policy, nowIso)
    ? 'limit_or_cooldown_exceeded'
    : null;
}

function assertNonNegativeSafeInt(field: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${field} must be a non-negative safe integer, received ${String(value)}`);
  }
}

export function validateUpsertTreasuryPolicyInput(input: UpsertTreasuryPolicyInput): void {
  assertNonNegativeSafeInt('maxSingleTransferUsdCents', input.maxSingleTransferUsdCents);
  assertNonNegativeSafeInt('maxDailyVolumeUsdCents', input.maxDailyVolumeUsdCents);
  assertNonNegativeSafeInt('maxWeeklyVolumeUsdCents', input.maxWeeklyVolumeUsdCents);
  if (input.dailySpentUsdCents !== undefined) {
    assertNonNegativeSafeInt('dailySpentUsdCents', input.dailySpentUsdCents);
  }
  if (input.weeklySpentUsdCents !== undefined) {
    assertNonNegativeSafeInt('weeklySpentUsdCents', input.weeklySpentUsdCents);
  }
  if (input.requirePasskeyAboveUsdCents !== undefined) {
    assertNonNegativeSafeInt('requirePasskeyAboveUsdCents', input.requirePasskeyAboveUsdCents);
  }
  if (
    input.maxSlippageBps !== undefined &&
    (!Number.isSafeInteger(input.maxSlippageBps) ||
      input.maxSlippageBps < 0 ||
      input.maxSlippageBps > 1000)
  ) {
    throw new Error(
      `maxSlippageBps must be an integer between 0 and 1000, received ${String(input.maxSlippageBps)}`
    );
  }
  if (input.maxBridgeFeeUsdCents !== undefined) {
    assertNonNegativeSafeInt('maxBridgeFeeUsdCents', input.maxBridgeFeeUsdCents);
  }
  if (
    input.minLayerzeroDvnCount !== undefined &&
    (!Number.isSafeInteger(input.minLayerzeroDvnCount) ||
      input.minLayerzeroDvnCount < 1 ||
      input.minLayerzeroDvnCount > 10)
  ) {
    throw new Error(
      `minLayerzeroDvnCount must be an integer between 1 and 10, received ${String(input.minLayerzeroDvnCount)}`
    );
  }
  if (input.cooldownSeconds !== undefined) {
    assertNonNegativeSafeInt('cooldownSeconds', input.cooldownSeconds);
  }
  if (input.environment !== undefined && !isTreasuryEnvironment(input.environment)) {
    throw new Error(`Invalid treasury environment: ${String(input.environment)}`);
  }
  if (input.allowedRails !== undefined) {
    for (const rail of input.allowedRails) {
      if (!isTreasuryBridgeRail(rail)) {
        throw new Error(`Invalid treasury rail: ${String(rail)}`);
      }
    }
  }
}

export function validateSaveTreasuryTransferInput(input: SaveTreasuryTransferInput): void {
  if (!isTreasuryBridgeRail(input.rail)) {
    throw new Error(`Invalid treasury rail: ${String(input.rail)}`);
  }
  if (!isTreasuryTransferStatus(input.status)) {
    throw new Error(`Invalid treasury transfer status: ${String(input.status)}`);
  }
  if (!Number.isSafeInteger(input.amountUsdCents) || input.amountUsdCents <= 0) {
    throw new Error(
      `amountUsdCents must be a positive safe integer, received ${String(input.amountUsdCents)}`
    );
  }
  if (input.bridgeFeeUsdCents !== undefined) {
    assertNonNegativeSafeInt('bridgeFeeUsdCents', input.bridgeFeeUsdCents);
  }
}

export function toTreasuryPolicyRecord(
  row: typeof treasuryPolicies.$inferSelect
): TreasuryPolicyStoreRecord {
  return {
    workspaceId: row.workspaceId,
    customerId: row.customerId,
    policyVersion: row.policyVersion,
    enabled: row.enabled,
    killSwitchEngaged: row.killSwitchEngaged,
    environment: row.environment,
    allowedRails: safeJsonParseTreasuryRails(row.allowedRailsJson),
    allowedChains: safeJsonParseStringArray(row.allowedChainsJson),
    allowedAssets: safeJsonParseStringArray(row.allowedAssetsJson),
    allowedDestinations: safeJsonParseStringArray(row.allowedDestinationsJson),
    requireOwnTreasuryDestination: row.requireOwnTreasuryDestination,
    maxSingleTransferUsdCents: row.maxSingleTransferUsdCents,
    maxDailyVolumeUsdCents: row.maxDailyVolumeUsdCents,
    dailySpentUsdCents: row.dailySpentUsdCents,
    spentDayUtcIso: row.spentDayUtcIso,
    maxWeeklyVolumeUsdCents: row.maxWeeklyVolumeUsdCents,
    weeklySpentUsdCents: row.weeklySpentUsdCents,
    spentWeekUtcIso: row.spentWeekUtcIso,
    requirePasskeyAboveUsdCents: row.requirePasskeyAboveUsdCents,
    maxSlippageBps: row.maxSlippageBps,
    maxBridgeFeeUsdCents: row.maxBridgeFeeUsdCents,
    maxNativeGasStroops: row.maxNativeGasStroops,
    minLayerzeroDvnCount: row.minLayerzeroDvnCount,
    requiredLayerzeroDvns: safeJsonParseStringArray(row.requiredLayerzeroDvnsJson),
    allowedAxelarItsTokenIds: safeJsonParseStringArray(row.allowedAxelarItsTokenIdsJson),
    cooldownSeconds: row.cooldownSeconds,
    lastExecutedAt: row.lastExecutedAt,
    updatedByUserId: row.updatedByUserId,
    updatedByApprovalId: row.updatedByApprovalId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toTreasuryTransferRecord(
  row: typeof treasuryTransfers.$inferSelect
): TreasuryTransferStoreRecord {
  return {
    transferId: row.transferId,
    workspaceId: row.workspaceId,
    customerId: row.customerId,
    idempotencyKey: row.idempotencyKey,
    rail: row.rail,
    status: row.status,
    sourceChain: row.sourceChain,
    destinationChain: row.destinationChain,
    asset: row.asset,
    sourceAddress: row.sourceAddress,
    destinationAddress: row.destinationAddress,
    isOwnTreasuryRebalance: row.isOwnTreasuryRebalance,
    amountSourceMinor: row.amountSourceMinor,
    expectedDestinationMinor: row.expectedDestinationMinor,
    actualDestinationMinor: row.actualDestinationMinor,
    amountUsdCents: row.amountUsdCents,
    bridgeFeeUsdCents: row.bridgeFeeUsdCents,
    nativeGasFeeMinor: row.nativeGasFeeMinor,
    approvalId: row.approvalId,
    approvalIntentId: row.approvalIntentId,
    budgetConsumed: row.budgetConsumed,
    budgetDayUtcIso: row.budgetDayUtcIso,
    budgetWeekUtcIso: row.budgetWeekUtcIso,
    sourceTxHash: row.sourceTxHash,
    externalMessageId: row.externalMessageId,
    destinationTxHash: row.destinationTxHash,
    quote: safeJsonParse(row.quoteJson),
    preparedPayload: safeJsonParse(row.preparedPayloadJson),
    tracking: safeJsonParseNullable(row.trackingJson),
    history: safeJsonParseRecordArray(row.historyJson),
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
    quoteExpiresAt: row.quoteExpiresAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    completedAt: row.completedAt,
  };
}
