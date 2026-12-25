import type {
  anchorSessions,
  claimablePaymentLinks,
  customerCompliance,
  customerWallets,
  fxConversions,
  fxRateAlerts,
  inboundDeposits,
  walletApprovalSessions,
  walletGuardians,
  yieldPositions,
} from './schema';
import type {
  AnchorSessionRecord,
  ClaimablePaymentLinkRecord,
  CustomerComplianceRecord,
  CustomerWalletRecord,
  FxConversionStoreRecord,
  FxRateAlertRecord,
  InboundDepositRecord,
  RecordInboundDepositInput,
  WalletApprovalSessionRecord,
  WalletGuardianRecord,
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
    status: row.status,
    cooldownUntil: row.cooldownUntil,
    lastTriggeredAt: row.lastTriggeredAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
