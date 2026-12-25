import type {
  customerCompliance,
  customerWallets,
  fxConversions,
  inboundDeposits,
  walletApprovalSessions,
} from './schema';
import type {
  CustomerComplianceRecord,
  CustomerWalletRecord,
  FxConversionStoreRecord,
  InboundDepositRecord,
  RecordInboundDepositInput,
  WalletApprovalSessionRecord,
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
