import {
  approvalReplacement,
  restoredFundingLink,
  DEFAULT_MERCHANT_EVENTS,
  stellarReceiptBinding,
} from './store';
import { OPEN_APPROVAL_STATUSES, OPEN_CLAIM_STATUSES, receiptStatusOrder } from './schema';
import { draftPeriod, editedTerms } from './preparation';
import { auditFields } from './privacy';
import { matchesMerchantRefund } from './merchant-refunds';
import {
  merchantPaymentFailure,
  merchantReceiptTransition,
  replaceMerchantReceipt,
} from './merchant-receipts';
import {
  clampWalletCashflowListLimit,
  cloneNullableRecord,
  cloneRecord,
  cloneRecordArray,
  cloneStringArray,
  constantTimeEqual,
  isMerchantChargeStatus,
  isTreasuryCooldownSatisfied,
  matchesCashflowLeg,
  mergeCashflowLeg,
  normalizeCashflowLocation,
  normalizeCreateMerchantChargeRecord,
  normalizeInboundDepositRecord,
  normalizeTreasuryNowIso,
  normalizeWalletCashflowEventInput,
  validateSaveTreasuryTransferInput,
  validateUpsertTreasuryPolicyInput,
} from './row-mappers';
import type { McpTokenRecord, WorkspaceRole } from './schema';
import { newestFirst, PAYMENT_APPROVALS } from './wallet-history';
import {
  type AnchorSessionRecord,
  type ApprovalIntentRecord,
  auditEventId,
  type AuditEventRecord,
  type BeneficiaryRecord,
  type ChannelIdentityRecord,
  type ChannelOtpRecord,
  type ClaimablePaymentLinkRecord,
  type CustomerComplianceRecord,
  type CustomerWalletRecord,
  DEMO_USER_EMAIL,
  DEMO_USER_ID,
  DEMO_WORKSPACE_ID,
  effectiveSpentTodayCents,
  effectiveTreasuryDailySpentUsdCents,
  effectiveTreasuryWeeklySpentUsdCents,
  type FxConversionStoreRecord,
  type FxRateAlertRecord,
  type HarnessStore,
  type InboundDepositRecord,
  type McpLoopStateRecord,
  type McpStashRecord,
  type MerchantChargeRecord,
  type MerchantReportScheduleRecord,
  merchantActivity,
  merchantSalesTotal,
  type MerchantWebhookRecord,
  type OpsItemRecord,
  type PendingApprovalRecord,
  type ReferralRecord,
  type RemittanceSettlementRecord,
  type SessionDelegationRecord,
  type TreasuryPolicyStoreRecord,
  type TreasuryTransferStoreRecord,
  newMerchantChargeId,
  requireOperationCurrency,
  toUtcDayIso,
  toUtcIsoWeek,
  type WalletHistoryRow,
  type UserRecord,
  type ChainReceipt,
  type WalletApprovalSessionRecord,
  type WalletCashflowEventRecord,
  type WalletCashflowLocation,
  type WalletInclusion,
  type WalletGuardianRecord,
  type WhatsAppTurnRecord,
  type WorkspaceMembershipRecord,
  type WorkspaceRecord,
  type YieldPositionRecord,
  existingPaymentLink,
  PENDING_CLAIM_STATUSES,
  registrationChanges,
  registrationSnapshotFields,
} from './store';

function cloneCustomerWallet(record: CustomerWalletRecord): CustomerWalletRecord {
  return {
    ...record,
    holdings: cloneRecordArray(record.holdings),
    onchainPolicy: cloneRecord(record.onchainPolicy),
  };
}

function cloneWalletApprovalSession(
  record: WalletApprovalSessionRecord
): WalletApprovalSessionRecord {
  return {
    ...record,
    prepared: cloneRecord(record.prepared),
    simulation: cloneRecord(record.simulation),
    steps: cloneRecordArray(record.steps),
    executionResult: cloneNullableRecord(record.executionResult),
  };
}

function cloneFxConversion(record: FxConversionStoreRecord): FxConversionStoreRecord {
  return {
    ...record,
    payload: cloneRecord(record.payload),
  };
}

function cloneCustomerCompliance(record: CustomerComplianceRecord): CustomerComplianceRecord {
  return {
    ...record,
    lastTransactionRules: cloneRecordArray(record.lastTransactionRules),
    walletAlerts: cloneRecordArray(record.walletAlerts),
  };
}

function cloneInboundDeposit(record: InboundDepositRecord): InboundDepositRecord {
  return {
    id: record.id,
    customerId: record.customerId,
    workspaceId: record.workspaceId,
    network: record.network,
    asset: record.asset,
    amountMinor: record.amountMinor,
    amountDisplayCents: record.amountDisplayCents,
    currency: record.currency,
    txHash: record.txHash,
    logIndex: record.logIndex,
    senderAddress: record.senderAddress,
    source: record.source,
    notifiedAt: record.notifiedAt,
    whatsappMessageId: record.whatsappMessageId,
    whatsappAttempt: record.whatsappAttempt,
    whatsappStatus: record.whatsappStatus,
    createdAt: record.createdAt,
  };
}

function cloneBeneficiary(record: BeneficiaryRecord): BeneficiaryRecord {
  return {
    ...record,
    metadata: cloneRecord(record.metadata),
  };
}

function cloneRemittanceSettlement(record: RemittanceSettlementRecord): RemittanceSettlementRecord {
  return {
    ...record,
    metadata: cloneRecord(record.metadata),
  };
}

function cloneSessionDelegation(record: SessionDelegationRecord): SessionDelegationRecord {
  return {
    ...record,
    allowedCorridors: cloneStringArray(record.allowedCorridors),
  };
}

function cloneWhatsAppTurn(record: WhatsAppTurnRecord): WhatsAppTurnRecord {
  return {
    ...record,
    metadata: cloneRecord(record.metadata),
  };
}

function cloneMerchantCharge(record: MerchantChargeRecord): MerchantChargeRecord {
  return {
    ...record,
    metadata: cloneRecord(record.metadata),
  };
}

function cloneMerchantWebhook(record: MerchantWebhookRecord): MerchantWebhookRecord {
  return {
    ...record,
    events: cloneStringArray(record.events),
  };
}

function cloneMerchantReportSchedule(
  record: MerchantReportScheduleRecord
): MerchantReportScheduleRecord {
  return { ...record };
}

function cloneWalletCashflowEvent(record: WalletCashflowEventRecord): WalletCashflowEventRecord {
  return { ...record };
}

function cloneTreasuryPolicy(record: TreasuryPolicyStoreRecord): TreasuryPolicyStoreRecord {
  return {
    ...record,
    allowedRails: [...record.allowedRails],
    allowedChains: cloneStringArray(record.allowedChains),
    allowedAssets: cloneStringArray(record.allowedAssets),
    allowedDestinations: cloneStringArray(record.allowedDestinations),
    requiredLayerzeroDvns: cloneStringArray(record.requiredLayerzeroDvns),
    allowedAxelarItsTokenIds: cloneStringArray(record.allowedAxelarItsTokenIds),
  };
}

function cloneTreasuryTransfer(record: TreasuryTransferStoreRecord): TreasuryTransferStoreRecord {
  return {
    ...record,
    quote: cloneRecord(record.quote),
    preparedPayload: cloneRecord(record.preparedPayload),
    tracking: cloneNullableRecord(record.tracking),
    history: cloneRecordArray(record.history),
  };
}

function treasuryTransferWorkspaceIdempotencyKey(
  workspaceId: string,
  idempotencyKey: string
): string {
  return `${workspaceId}\0${idempotencyKey}`;
}

function cloneReferral(record: ReferralRecord): ReferralRecord {
  return {
    id: record.id,
    workspaceId: record.workspaceId,
    referrerCustomerId: record.referrerCustomerId,
    referralCode: record.referralCode,
    referredCustomerId: record.referredCustomerId,
    status: record.status,
    rewardCents: record.rewardCents,
    currency: record.currency,
    qualifyingSettlementId: record.qualifyingSettlementId,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function compareNullableStringDesc(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return compareAscii(b, a);
}

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function inboundDepositEventKey(network: string, txHash: string, logIndex: number): string {
  return `${network}\0${txHash}\0${logIndex}`;
}

function matchesLocation(row: WalletCashflowLocation, loc: WalletCashflowLocation) {
  return (
    row.network === loc.network &&
    row.txHash === loc.txHash &&
    (loc.logIndex === -1 || row.logIndex === -1 || loc.logIndex === row.logIndex)
  );
}

function walletCashflowEventKey(
  customerId: string,
  network: string,
  txHash: string,
  logIndex: number,
  direction: string
): string {
  return `${customerId}\0${network}\0${txHash}\0${logIndex}\0${direction}`;
}

function yieldPositionCustomerVaultKey(customerId: string, vaultAddress: string): string {
  return `${customerId}\0${vaultAddress}`;
}

function compareFxByUpdatedDesc(a: FxConversionStoreRecord, b: FxConversionStoreRecord): number {
  return b.updatedAt.localeCompare(a.updatedAt) || b.createdAt.localeCompare(a.createdAt);
}

function sortItems<T>(items: readonly T[], compare: (a: T, b: T) => number): T[] {
  if (items.length <= 1) return [...items];
  const mid = Math.floor(items.length / 2);
  const left = sortItems(items.slice(0, mid), compare);
  const right = sortItems(items.slice(mid), compare);
  const merged: T[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    if (compare(left[i]!, right[j]!) <= 0) {
      merged.push(left[i]!);
      i += 1;
    } else {
      merged.push(right[j]!);
      j += 1;
    }
  }
  return [...merged, ...left.slice(i), ...right.slice(j)];
}

export function createMemoryHarnessStore(): HarnessStore {
  const workspaces = new Map<string, WorkspaceRecord>();
  const users = new Map<string, UserRecord>();
  const memberships: Array<{ workspaceId: string; userId: string; role: WorkspaceRole }> = [];
  const noNotices = {
    receiptOptIn: false,
    receiptChoiceAt: null,
    receiptChoiceSource: null,
    lastInboundAt: null,
  };
  const channelIdentities: ChannelIdentityRecord[] = [];
  const channelOtps: ChannelOtpRecord[] = [];
  const opsItems = new Map<string, OpsItemRecord>();
  const approvals = new Map<string, PendingApprovalRecord>();
  const intents = new Map<string, ApprovalIntentRecord>();
  const audits: AuditEventRecord[] = [];
  const customerWallets = new Map<string, CustomerWalletRecord>();
  function isTreasurySourceLinked(address: string) {
    for (const wallet of customerWallets.values()) {
      if (
        wallet.stellarAddress === address ||
        wallet.arcAddress.toLowerCase() === address.toLowerCase()
      )
        return true;
    }
    return false;
  }
  const customerWalletIdByWhatsApp = new Map<string, string>();
  const chainReceipts = new Map<string, ChainReceipt>();
  const receiptBindings = new Map<string, NonNullable<ReturnType<typeof stellarReceiptBinding>>>();
  const walletApprovalSessions = new Map<string, WalletApprovalSessionRecord>();
  const paymentIsActive = (intentId: string, customerId: string, txHash: string) => {
    const session = walletApprovalSessions.get(intentId);
    return (
      session?.customerId === customerId &&
      session.consumedAt &&
      session.executionResult?.['txHash'] === txHash &&
      ['applying', 'approved', 'retry_projection'].includes(
        String(session.executionResult['status'])
      )
    );
  };
  const fxConversions = new Map<string, FxConversionStoreRecord>();
  const fxConversionIdByIdempotencyKey = new Map<string, string>();
  const customerComplianceRecords = new Map<string, CustomerComplianceRecord>();
  const inboundDeposits = new Map<string, InboundDepositRecord>();
  const inboundDepositIdByEventKey = new Map<string, string>();
  const claimablePaymentLinks = new Map<string, ClaimablePaymentLinkRecord>();
  function setClaimablePaymentLink(next: ClaimablePaymentLinkRecord) {
    for (const link of claimablePaymentLinks.values()) {
      if (link.id === next.id) continue;
      for (const key of ['txHash', 'claimTxHash'] as const) {
        if (next[key] !== null && next[key]?.toLowerCase() === link[key]?.toLowerCase()) {
          throw new Error('UNIQUE constraint failed: claimable_payment_links.' + key);
        }
      }
    }
    claimablePaymentLinks.set(next.id, next);
  }
  const claimablePaymentLinkIdByCodeHash = new Map<string, string>();
  const walletGuardians = new Map<string, WalletGuardianRecord>();
  const anchorSessions = new Map<string, AnchorSessionRecord>();
  function saveBoundAnchor(record: AnchorSessionRecord) {
    if (record.network) {
      for (const other of anchorSessions.values()) {
        if (record.id === other.id || record.network !== other.network) continue;
        if (
          record.externalTxId &&
          record.externalTxId === other.externalTxId &&
          record.anchorDomain === other.anchorDomain
        )
          throw new Error('UNIQUE constraint failed: anchor_sessions.external_tx_id');
        if (
          record.stellarTxHash &&
          record.stellarTxHash === other.stellarTxHash &&
          record.walletAddress === other.walletAddress &&
          record.kind === other.kind
        )
          throw new Error('UNIQUE constraint failed: anchor_sessions.stellar_tx_hash');
      }
    }
    anchorSessions.set(record.id, structuredClone(record));
    return structuredClone(record);
  }
  const yieldPositions = new Map<string, YieldPositionRecord>();
  const yieldPositionIdByCustomerVault = new Map<string, string>();
  const fxRateAlerts = new Map<string, FxRateAlertRecord>();
  const beneficiaries = new Map<string, BeneficiaryRecord>();
  const remittanceSettlements = new Map<string, RemittanceSettlementRecord>();
  const remittanceSettlementIdByIdempotencyKey = new Map<string, string>();
  const remittanceSettlementIdByReference = new Map<string, string>();
  const referrals = new Map<string, ReferralRecord>();
  const referralIdByCode = new Map<string, string>();
  const referralIdByReferredCustomer = new Map<string, string>();
  const mcpTokens = new Map<string, McpTokenRecord>();
  const mcpStashes = new Map<string, McpStashRecord>();
  const mcpLoopStates = new Map<string, McpLoopStateRecord>();
  const sessionDelegations = new Map<string, SessionDelegationRecord>();
  const whatsappTurns = new Map<string, { record: WhatsAppTurnRecord; seq: number }>();
  let whatsappTurnSeq = 0;
  const merchantCharges = new Map<string, MerchantChargeRecord>();
  function merchantByHash(hash: string) {
    const key = hash.toLowerCase();
    return [...merchantCharges.values()].find(
      (charge) => charge.txHash?.toLowerCase() === key || charge.refundTxHash?.toLowerCase() === key
    );
  }
  const merchantWebhooks = new Map<string, MerchantWebhookRecord>();
  const merchantReportSchedules = new Map<string, MerchantReportScheduleRecord>();
  const walletCashflowEvents = new Map<string, WalletCashflowEventRecord>();
  const walletCashflowIdByEventKey = new Map<string, string>();
  const inclusions = new Map<string, Omit<WalletInclusion, 'removed'>>();
  const inclusionsFor = (input: WalletCashflowLocation) => {
    const loc = normalizeCashflowLocation(input);
    return sortItems(
      [...inclusions.values()].filter((row) => matchesLocation(row, loc)),
      (a, b) => (b.blockOrLedger ?? -1) - (a.blockOrLedger ?? -1) || a.position - b.position
    ).map((row) => ({
      ...row,
      removed: blockingRemoval(row) !== null,
      pending: row.pending && { ...row.pending },
    }));
  };
  const removals = new Map<
    string,
    ReturnType<typeof normalizeCashflowLocation> & { reorgedAt: string }
  >();
  const blockingRemoval = (input: WalletCashflowLocation) => {
    const loc = normalizeCashflowLocation(input);
    let removedAt: string | null = null;
    for (const row of removals.values()) {
      if (!matchesLocation(row, loc)) continue;
      const ordered = loc.blockOrLedger !== null && row.blockOrLedger !== null;
      if (ordered && row.blockOrLedger! < loc.blockOrLedger!) continue;
      if (
        row.blockHash &&
        loc.blockHash &&
        loc.blockHash !== row.blockHash &&
        !(ordered && row.blockOrLedger! > loc.blockOrLedger!)
      )
        continue;
      if (!removedAt || row.reorgedAt > removedAt) removedAt = row.reorgedAt;
    }
    return removedAt;
  };
  const currentDeposit = (deposit: InboundDepositRecord) => {
    if (!blockingRemoval(deposit)) return true;
    const key = walletCashflowEventKey(
      deposit.customerId,
      deposit.network,
      deposit.txHash,
      deposit.logIndex,
      'inflow'
    );
    const id = walletCashflowIdByEventKey.get(key);
    const credit = id ? walletCashflowEvents.get(id) : null;
    return (
      credit?.reorgedAt === null &&
      credit.workspaceId === deposit.workspaceId &&
      credit.asset === deposit.asset &&
      credit.amountMinor === deposit.amountMinor &&
      credit.counterpartyAddress?.toLowerCase() === deposit.senderAddress?.toLowerCase() &&
      ((credit.kind === 'income_inflow' && credit.category !== 'merchant_pos') ||
        credit.kind === 'refund_inflow')
    );
  };
  const treasuryPolicies = new Map<string, TreasuryPolicyStoreRecord>();
  const treasuryTransfers = new Map<string, TreasuryTransferStoreRecord>();
  const treasuryTransferIdByWsIdempotency = new Map<string, string>();

  const nonceConsumed = (customerId: string, nonce: string) =>
    [...walletApprovalSessions.values()].some(
      (row) =>
        row.customerId === customerId &&
        row.consumedAt &&
        row.executionResult?.['status'] !== 'rejected' &&
        (row.prepared['intent'] as { nonce?: string } | undefined)?.nonce === nonce
    );
  const countsTowardSpend = (row: WalletApprovalSessionRecord) =>
    ['transfer', 'claimable_link', 'cctp_convert', 'yield_deposit', 'anchor_cashout'].includes(
      row.sessionKind
    ) ||
    (row.sessionKind === 'payment_request' &&
      (row.prepared['actionMetadata'] as { mode?: string } | undefined)?.mode === 'pay');
  function spentSince(customerId: string, since: string) {
    let total = 0;
    const accounted = new Map<string, string>();
    for (const row of walletApprovalSessions.values()) {
      if (
        row.customerId !== customerId ||
        !row.consumedAt ||
        !countsTowardSpend(row) ||
        [
          'failed',
          'rejected',
          'rejected_nonce_replayed',
          'reversed',
          'cancelled',
          'reauthorization_required',
        ].includes(String(row.executionResult?.['status']))
      )
        continue;
      accounted.set(row.intentId, row.workspaceId);
      if (row.consumedAt < since) continue;
      const intent = row.prepared['intent'] as
        | { displayAmountCents?: number; displayCurrency?: string }
        | undefined;
      const cents =
        (intent?.displayCurrency ?? 'USD') === 'USD'
          ? intent?.displayAmountCents
          : row.prepared['policyUsdCents'];
      if (typeof cents !== 'number' || !Number.isSafeInteger(cents) || cents < 0) return null;
      total += cents;
    }
    for (const row of remittanceSettlements.values()) {
      if (
        row.customerId !== customerId ||
        row.createdAt < since ||
        ['failed', 'quoted', 'reversed', 'cancelled'].includes(row.status) ||
        accounted.get(String(row.metadata['intentId'])) === row.workspaceId
      )
        continue;
      if (row.sendCurrency !== 'USD') return null;
      total += row.sendAmountCents;
    }
    return total;
  }
  const store: HarnessStore = {
    async seedDemoWorkspace() {
      const now = new Date().toISOString();
      let user = users.get(DEMO_USER_ID);
      if (!user) {
        user = {
          id: DEMO_USER_ID,
          email: DEMO_USER_EMAIL,
          displayName: 'Alex Founder',
          createdAt: now,
        };
        users.set(user.id, user);
      }
      let workspace = workspaces.get(DEMO_WORKSPACE_ID);
      if (!workspace) {
        workspace = {
          id: DEMO_WORKSPACE_ID,
          name: 'Stellar WhatsApp Studio',
          slug: 'stellar-whatsapp-studio',
          plan: 'pro',
          currency: 'USD',
          createdAt: now,
        };
        workspaces.set(workspace.id, workspace);
        memberships.push({ workspaceId: workspace.id, userId: user.id, role: 'owner' });

        await store.linkChannelIdentity({
          workspaceId: workspace.id,
          userId: user.id,
          channel: 'whatsapp',
          externalUserId: '15550199000',
          displayName: user.displayName,
          setActive: true,
        });

        await store.createOpsItem({
          workspaceId: workspace.id,
          createdByUserId: user.id,
          kind: 'payment_request',
          title: 'WhatsApp USDC Settlement Request',
          counterparty: 'Meridian Labs',
          amountCents: 420_000,
          currency: 'USD',
          status: 'open',
          metadata: { asset: 'USDC', network: 'stellar-testnet', channel: 'whatsapp' },
        });
        await store.createOpsItem({
          workspaceId: workspace.id,
          createdByUserId: user.id,
          kind: 'whatsapp_draft',
          title: 'Testnet Remittance Receipt Draft',
          counterparty: 'Solstice Cafe',
          amountCents: 12_500,
          currency: 'USD',
          status: 'draft',
          metadata: { asset: 'USDC', network: 'stellar-testnet', recipientWaId: '15550199000' },
        });
        await store.stageApproval({
          workspaceId: workspace.id,
          createdByUserId: user.id,
          actionType: 'whatsapp.execute_transfer',
          summary: 'Send $125.00 USD (USDC on Stellar testnet) to Solstice Cafe via WhatsApp',
          amountCents: 12_500,
          currency: 'USD',
          payload: {
            counterparty: 'Solstice Cafe',
            asset: 'USDC',
            network: 'stellar-testnet',
            recipientWaId: '15550199000',
            reference: 'WA-STELLAR-001',
          },
          sourceChannel: 'whatsapp',
        });
      }
      return { workspace, user };
    },

    async getWorkspace(workspaceId) {
      return workspaces.get(workspaceId) ?? null;
    },

    async ensurePersonalWorkspace({ workspaceId, customerId, displayName, whatsappUserId }) {
      if (!workspaces.has(workspaceId))
        await store.createWorkspace({
          id: workspaceId,
          name: displayName,
          slug: workspaceId,
          ownerUserId: customerId,
        });
      await store.linkChannelIdentity({
        workspaceId,
        userId: customerId,
        channel: 'whatsapp',
        externalUserId: whatsappUserId,
        displayName,
      });
    },
    async createWorkspace(input) {
      const now = new Date().toISOString();
      const id = input.id ?? `ws_${crypto.randomUUID().slice(0, 12)}`;
      const slug =
        input.slug ??
        input.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '');
      const ws: WorkspaceRecord = {
        id,
        name: input.name,
        slug: slug || id,
        plan: 'starter',
        currency: input.currency ?? 'USD',
        createdAt: now,
      };
      workspaces.set(id, ws);
      memberships.push({ workspaceId: id, userId: input.ownerUserId, role: 'owner' });
      return ws;
    },

    async upsertUserByEmail(email, displayName) {
      const normalized = email.trim().toLowerCase();
      for (const existing of users.values()) {
        if (existing.email === normalized) return existing;
      }
      const user: UserRecord = {
        id: `usr_${crypto.randomUUID().slice(0, 12)}`,
        email: normalized,
        displayName: displayName.trim() || normalized.split('@')[0] || 'User',
        createdAt: new Date().toISOString(),
      };
      users.set(user.id, user);
      return user;
    },

    async getUserByEmail(email) {
      const normalized = email.trim().toLowerCase();
      for (const existing of users.values()) {
        if (existing.email === normalized) return existing;
      }
      return null;
    },

    async listUserWorkspaces(userId) {
      const out: WorkspaceMembershipRecord[] = [];
      for (const m of memberships) {
        if (m.userId !== userId) continue;
        const ws = workspaces.get(m.workspaceId);
        if (!ws) continue;
        out.push({
          workspaceId: ws.id,
          workspaceName: ws.name,
          role: m.role,
          plan: ws.plan,
          currency: ws.currency,
        });
      }
      return out;
    },

    async listChannelIdentities(workspaceId) {
      return channelIdentities.filter((c) => c.workspaceId === workspaceId);
    },

    async getActiveChannelIdentity(channel, externalUserId) {
      const matches = channelIdentities.filter(
        (c) => c.channel === channel && c.externalUserId === externalUserId
      );
      return matches.find((c) => c.isActiveWorkspace) ?? matches[0] ?? null;
    },

    async updateWhatsAppNotices({ id, workspaceId, userId, at, source, action }) {
      const index = channelIdentities.findIndex(
        (c) =>
          c.id === id &&
          c.workspaceId === workspaceId &&
          c.userId === userId &&
          c.isActiveWorkspace &&
          c.channel === 'whatsapp'
      );
      const current = channelIdentities[index];
      if (!current) return null;
      const newer = !current.receiptChoiceAt || at > current.receiptChoiceAt;
      const winsTie =
        at === current.receiptChoiceAt &&
        (action === 'stop' || (action === 'disable' && current.receiptOptIn));
      const next = {
        ...current,
        ...(action !== 'inbound' && (newer || winsTie)
          ? {
              receiptOptIn: action === 'enable',
              receiptChoiceAt: at,
              receiptChoiceSource: source,
              optedOutAt: action === 'stop' ? at : action === 'enable' ? null : current.optedOutAt,
            }
          : {}),
        ...(source === 'whatsapp' && (!current.lastInboundAt || at > current.lastInboundAt)
          ? { lastInboundAt: at }
          : {}),
      };
      channelIdentities[index] = next;
      return next;
    },

    async linkChannelIdentity(input) {
      if (input.setActive) {
        for (let i = 0; i < channelIdentities.length; i += 1) {
          const item = channelIdentities[i]!;
          if (item.channel === input.channel && item.externalUserId === input.externalUserId) {
            channelIdentities[i] = { ...item, isActiveWorkspace: false };
          }
        }
      }
      const existingIdx = channelIdentities.findIndex(
        (c) =>
          c.workspaceId === input.workspaceId &&
          c.channel === input.channel &&
          c.externalUserId === input.externalUserId
      );
      if (existingIdx >= 0) {
        const updated: ChannelIdentityRecord = {
          ...channelIdentities[existingIdx]!,
          ...(channelIdentities[existingIdx]!.userId !== input.userId ? noNotices : {}),
          userId: input.userId,
          displayName: input.displayName ?? channelIdentities[existingIdx]!.displayName,
          isActiveWorkspace: input.setActive ?? channelIdentities[existingIdx]!.isActiveWorkspace,
        };
        channelIdentities[existingIdx] = updated;
        return updated;
      }
      const created: ChannelIdentityRecord = {
        id: `cid_${crypto.randomUUID().slice(0, 12)}`,
        workspaceId: input.workspaceId,
        userId: input.userId,
        channel: input.channel,
        externalUserId: input.externalUserId,
        displayName: input.displayName ?? null,
        isActiveWorkspace: input.setActive ?? true,
        optedOutAt: null,
        ...noNotices,
        createdAt: new Date().toISOString(),
      };
      channelIdentities.push(created);
      return created;
    },

    async setActiveWorkspaceForChannel(channel, externalUserId, workspaceId) {
      let found = false;
      for (let i = 0; i < channelIdentities.length; i += 1) {
        const item = channelIdentities[i]!;
        if (item.channel === channel && item.externalUserId === externalUserId) {
          const active = item.workspaceId === workspaceId;
          if (active) found = true;
          channelIdentities[i] = { ...item, isActiveWorkspace: active };
        }
      }
      return found;
    },

    async createChannelOtp({ limit, since, ...input }) {
      const recent = channelOtps.filter(
        (otp) =>
          otp.channel === input.channel &&
          otp.externalUserId === input.externalUserId &&
          otp.createdAt > since
      );
      if (recent.length >= limit) return false;
      channelOtps.push({
        ...input,
        id: `otp_${crypto.randomUUID().slice(0, 12)}`,
        email: input.email.trim().toLowerCase(),
        attempts: 0,
        consumedAt: null,
      });
      return true;
    },

    async verifyAndConsumeChannelOtp(input) {
      const maxAttempts = input.maxAttempts ?? 5;
      for (let i = channelOtps.length - 1; i >= 0; i -= 1) {
        const otp = channelOtps[i]!;
        if (otp.channel !== input.channel || otp.externalUserId !== input.externalUserId) continue;
        if (otp.consumedAt) continue;
        if (otp.expiresAt < input.nowIso) return { ok: false, reason: 'expired' };
        if (otp.attempts >= maxAttempts) return { ok: false, reason: 'too_many_attempts' };
        if (otp.codeHash !== input.codeHash) {
          channelOtps[i] = { ...otp, attempts: otp.attempts + 1 };
          return { ok: false, reason: 'invalid_code' };
        }
        channelOtps[i] = { ...otp, consumedAt: input.nowIso };
        return { ok: true, email: otp.email };
      }
      return { ok: false, reason: 'not_found' };
    },

    async listOpsItems(workspaceId, status) {
      return [...opsItems.values()]
        .filter((item) => item.workspaceId === workspaceId && (!status || item.status === status))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },

    async createOpsItem(input) {
      const now = new Date().toISOString();
      const item: OpsItemRecord = {
        id: `ops_${crypto.randomUUID().slice(0, 12)}`,
        workspaceId: input.workspaceId,
        createdByUserId: input.createdByUserId,
        kind: input.kind,
        title: input.title,
        counterparty: input.counterparty ?? null,
        amountCents: input.amountCents,
        currency: requireOperationCurrency(input.currency),
        status: input.status ?? 'draft',
        metadata: input.metadata ?? {},
        createdAt: now,
        updatedAt: now,
      };
      opsItems.set(item.id, item);
      return item;
    },

    async listPendingApprovals(workspaceId, status) {
      return [...approvals.values()]
        .filter((item) => item.workspaceId === workspaceId && (!status || item.status === status))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },

    async getPendingApproval(approvalId) {
      return approvals.get(approvalId) ?? null;
    },

    async stageApproval(input) {
      const now = input.now ?? new Date();
      const ttl = input.ttlSeconds ?? 3600;
      const approval: PendingApprovalRecord = {
        id: `apr_${crypto.randomUUID().slice(0, 12)}`,
        workspaceId: input.workspaceId,
        createdByUserId: input.createdByUserId,
        actionType: input.actionType,
        summary: input.summary,
        amountCents: input.amountCents,
        currency: input.currency ?? 'USD',
        payload: input.payload,
        status: 'pending',
        sourceChannel: input.sourceChannel,
        decidedByUserId: null,
        decidedAt: null,
        expiresAt: new Date(now.getTime() + ttl * 1000).toISOString(),
        createdAt: now.toISOString(),
      };
      approvals.set(approval.id, approval);
      return approval;
    },

    async decideApproval(input) {
      const current = approvals.get(input.approvalId);
      if (!current || current.workspaceId !== input.workspaceId || current.status !== 'pending') {
        return null;
      }
      if (input.now && current.expiresAt <= input.now.toISOString()) return null;
      const updated: PendingApprovalRecord = {
        ...current,
        status: input.decision,
        decidedByUserId: input.actorUserId,
        decidedAt: (input.now ?? new Date()).toISOString(),
      };
      approvals.set(updated.id, updated);
      return updated;
    },

    async createApprovalIntent(input) {
      const now = input.now ?? new Date();
      const ttl = input.ttlSeconds ?? 300;
      const intent: ApprovalIntentRecord = {
        id: `int_${crypto.randomUUID().slice(0, 12)}`,
        approvalId: input.approvalId,
        workspaceId: input.workspaceId,
        userId: input.userId,
        tokenHash: input.tokenHash,
        channel: input.channel,
        channelThreadId: input.channelThreadId ?? null,
        expiresAt: new Date(now.getTime() + ttl * 1000).toISOString(),
        consumedAt: null,
        createdAt: now.toISOString(),
      };
      intents.set(intent.id, intent);
      return intent;
    },

    async getApprovalIntent(intentId) {
      return intents.get(intentId) ?? null;
    },

    async consumeApprovalIntent(intentId, tokenHash, nowIso) {
      const intent = intents.get(intentId);
      if (!intent || intent.consumedAt || intent.expiresAt <= nowIso) return null;
      if (intent.tokenHash !== tokenHash) return null;
      const consumed: ApprovalIntentRecord = { ...intent, consumedAt: nowIso };
      intents.set(intentId, consumed);
      return consumed;
    },

    async recordAuditEvent(input) {
      const id = await auditEventId(input);
      const existing = input.idempotencyKey && audits.find((event) => event.id === id);
      if (existing) return existing;
      const evt: AuditEventRecord = {
        id,
        workspaceId: input.workspaceId,
        ...auditFields(input),
        createdAt: new Date().toISOString(),
      };
      audits.unshift(evt);
      return evt;
    },

    async listAuditEvents(workspaceId, limit = 50) {
      return audits.filter((e) => e.workspaceId === workspaceId).slice(0, limit);
    },

    async upsertCustomerWallet(input, mode) {
      const existing = customerWallets.get(input.customerId);
      if (typeof mode === 'object') {
        if (
          !existing ||
          registrationSnapshotFields.some((key) => existing[key] !== mode.registration[key])
        )
          throw new Error('WALLET_EXISTS');
        const updated = { ...existing, ...registrationChanges(input) };
        customerWallets.set(input.customerId, updated);
        return cloneCustomerWallet(updated);
      }
      if (mode === 'insertOnly' && existing) throw new Error('WALLET_EXISTS');
      if (input.whatsappUserId !== null) {
        const ownerId = customerWalletIdByWhatsApp.get(input.whatsappUserId);
        if (ownerId && ownerId !== input.customerId) {
          if (mode === 'insertOnly') throw new Error('WALLET_EXISTS');
          throw new Error('UNIQUE constraint failed: customer_wallets.whatsapp_user_id');
        }
      }
      if (existing?.whatsappUserId && existing.whatsappUserId !== input.whatsappUserId) {
        customerWalletIdByWhatsApp.delete(existing.whatsappUserId);
      }
      const now = new Date().toISOString();
      const record: CustomerWalletRecord = {
        customerId: input.customerId,
        workspaceId: input.workspaceId,
        whatsappUserId: input.whatsappUserId,
        displayName: input.displayName,
        stellarNetwork: input.stellarNetwork,
        stellarAddress: input.stellarAddress,
        stellarDeployed: input.stellarDeployed,
        arcNetwork: input.arcNetwork,
        arcAddress: input.arcAddress,
        arcDeployed: input.arcDeployed,
        passkeyCredentialId: input.passkeyCredentialId,
        passkeyPublicKeySpki: input.passkeyPublicKeySpki,
        passkeyRpId: input.passkeyRpId,
        passkeyCounter: input.passkeyCounter,
        holdings: cloneRecordArray(input.holdings),
        locale: input.locale !== undefined ? input.locale : (existing?.locale ?? null),
        onchainPolicy:
          input.onchainPolicy !== undefined
            ? cloneRecord(input.onchainPolicy)
            : cloneRecord(existing?.onchainPolicy ?? {}),
        createdAt: existing?.createdAt ?? input.createdAt ?? now,
        updatedAt: input.updatedAt ?? now,
      };
      customerWallets.set(record.customerId, record);
      if (record.whatsappUserId !== null) {
        customerWalletIdByWhatsApp.set(record.whatsappUserId, record.customerId);
      }
      return cloneCustomerWallet(record);
    },

    async getCustomerWallet(customerId) {
      const existing = customerWallets.get(customerId);
      return existing ? cloneCustomerWallet(existing) : null;
    },

    async getCustomerWalletByWhatsApp(whatsappUserId) {
      const customerId = customerWalletIdByWhatsApp.get(whatsappUserId);
      if (!customerId) return null;
      const existing = customerWallets.get(customerId);
      return existing ? cloneCustomerWallet(existing) : null;
    },

    async listCustomerWallets() {
      return sortItems(
        [...customerWallets.values()],
        (a, b) => compareAscii(a.createdAt, b.createdAt) || compareAscii(a.customerId, b.customerId)
      ).map(cloneCustomerWallet);
    },

    async getCustomerWalletByAddress(address, network) {
      const trimmed = address.trim();
      if (!trimmed) return null;
      const lowered = trimmed.toLowerCase();
      let match: CustomerWalletRecord | null = null;
      for (const wallet of customerWallets.values()) {
        if (
          (wallet.stellarAddress === trimmed &&
            (!network || (network.startsWith('stellar-') && wallet.stellarNetwork === network))) ||
          (wallet.arcDeployed &&
            wallet.arcAddress.toLowerCase() === lowered &&
            (!network || (network.startsWith('arc-') && wallet.arcNetwork === network)))
        ) {
          if (match) return null;
          match = wallet;
        }
      }
      return match ? cloneCustomerWallet(match) : null;
    },

    async updateCustomerWalletPasskeyCounter(customerId, counter, credentialId) {
      const existing = customerWallets.get(customerId);
      if (
        !existing ||
        counter <= existing.passkeyCounter ||
        (credentialId !== undefined && credentialId !== existing.passkeyCredentialId)
      )
        return false;
      customerWallets.set(customerId, {
        ...existing,
        passkeyCounter: counter,
        updatedAt: new Date().toISOString(),
      });
      return true;
    },

    async updateCustomerWalletHoldings(customerId, holdings) {
      const existing = customerWallets.get(customerId);
      if (!existing) return null;
      const updated: CustomerWalletRecord = {
        ...existing,
        holdings: cloneRecordArray(holdings),
        updatedAt: new Date().toISOString(),
      };
      customerWallets.set(customerId, updated);
      return cloneCustomerWallet(updated);
    },

    async updateCustomerWalletLocale(customerId, locale) {
      const existing = customerWallets.get(customerId);
      if (!existing) return null;
      const updated: CustomerWalletRecord = {
        ...existing,
        locale: locale.trim(),
        updatedAt: new Date().toISOString(),
      };
      customerWallets.set(customerId, updated);
      return cloneCustomerWallet(updated);
    },

    async updateCustomerWalletOnchainPolicy(customerId, policy, expected) {
      const existing = customerWallets.get(customerId);
      if (
        !existing ||
        (expected && JSON.stringify(expected) !== JSON.stringify(existing.onchainPolicy))
      )
        return null;
      const updated: CustomerWalletRecord = {
        ...existing,
        onchainPolicy: cloneRecord(policy),
        updatedAt: new Date().toISOString(),
      };
      customerWallets.set(customerId, updated);
      return cloneCustomerWallet(updated);
    },

    async recordInboundDepositIfNew(input) {
      const normalized = normalizeInboundDepositRecord(input);
      const eventKey = inboundDepositEventKey(
        normalized.network,
        normalized.txHash,
        normalized.logIndex
      );
      const existingId = inboundDepositIdByEventKey.get(eventKey);
      if (existingId) {
        const existing = inboundDeposits.get(existingId);
        if (existing && (currentDeposit(existing) || !currentDeposit(normalized))) {
          return { record: cloneInboundDeposit(existing), created: false };
        }
      }
      if (inboundDeposits.has(normalized.id)) {
        throw new Error(`UNIQUE constraint failed: inbound_deposits.id (${normalized.id})`);
      }
      if (existingId) inboundDeposits.delete(existingId);
      inboundDeposits.set(normalized.id, normalized);
      inboundDepositIdByEventKey.set(eventKey, normalized.id);
      return { record: cloneInboundDeposit(normalized), created: true };
    },

    async claimInboundDepositNotification(id, leaseMarker) {
      if (!leaseMarker.trim()) return false;
      const existing = inboundDeposits.get(id);
      if (!existing || existing.notifiedAt !== null || !currentDeposit(existing)) return false;
      inboundDeposits.set(id, {
        ...existing,
        notifiedAt: leaseMarker,
        whatsappAttempt: leaseMarker,
      });
      return true;
    },

    async releaseInboundDepositNotification(id, leaseMarker) {
      if (!leaseMarker.trim()) return;
      const existing = inboundDeposits.get(id);
      if (!existing || existing.notifiedAt !== leaseMarker) return;
      inboundDeposits.set(id, {
        ...existing,
        notifiedAt: null,
        whatsappAttempt: null,
      });
    },

    async applyDepositReceiptStatus(id, input) {
      const row = inboundDeposits.get(id);
      if (
        !row ||
        row.whatsappAttempt !== input.attempt ||
        (row.whatsappMessageId && row.whatsappMessageId !== input.messageId) ||
        (row.whatsappStatus &&
          receiptStatusOrder.indexOf(row.whatsappStatus) >=
            receiptStatusOrder.indexOf(input.status)) ||
        !currentDeposit(row)
      )
        return null;
      const next = {
        ...row,
        whatsappStatus: input.status,
        whatsappMessageId: input.messageId,
        notifiedAt: row.notifiedAt === input.attempt ? input.observedAt : row.notifiedAt,
      };
      inboundDeposits.set(id, next);
      return cloneInboundDeposit(next);
    },

    async markInboundDepositNotified(id, input) {
      const existing = inboundDeposits.get(id);
      if (
        !existing ||
        (input.leaseMarker !== undefined
          ? existing.notifiedAt !== input.leaseMarker
          : existing.notifiedAt?.startsWith('lease:'))
      )
        return null;
      const canSetNotifiedAt = existing.notifiedAt === null || input.leaseMarker !== undefined;
      const updated: InboundDepositRecord = {
        ...existing,
        notifiedAt: canSetNotifiedAt ? input.notifiedAt : existing.notifiedAt,
        whatsappMessageId: existing.whatsappMessageId ?? input.whatsappMessageId ?? null,
      };
      inboundDeposits.set(id, updated);
      return cloneInboundDeposit(updated);
    },

    async listInboundDeposits(customerId, limit = 50) {
      const safeLimit = Math.max(0, Math.trunc(limit));
      if (safeLimit === 0) return [];
      const matching = [...inboundDeposits.values()].filter(
        (item) => item.customerId === customerId && currentDeposit(item)
      );
      return sortItems(
        matching,
        (a, b) => compareAscii(b.createdAt, a.createdAt) || compareAscii(b.id, a.id)
      )
        .slice(0, safeLimit)
        .map(cloneInboundDeposit);
    },

    async countOpenPayments(before) {
      const open = (status: unknown, statuses: readonly unknown[], since: string | null) =>
        since !== null && since < before && statuses.includes(status);
      return (
        [...walletApprovalSessions.values()].filter((row) =>
          open(row.executionResult?.['status'], OPEN_APPROVAL_STATUSES, row.consumedAt)
        ).length +
        [...claimablePaymentLinks.values()].filter(
          (row) =>
            open(row.status, OPEN_CLAIM_STATUSES, row.updatedAt) ||
            open(row.status, ['funded'], row.expiresAt)
        ).length
      );
    },
    async hasConsumedWalletNonce(customerId, nonce) {
      return nonceConsumed(customerId, nonce);
    },
    async walletSpendSince(customerId, since) {
      return spentSince(customerId, since);
    },
    async saveWalletApprovalSession(input, mode) {
      const existing = walletApprovalSessions.get(input.intentId);
      if (mode === 'insertOnly' && existing) return cloneWalletApprovalSession(existing);
      const record: WalletApprovalSessionRecord = {
        intentId: input.intentId,
        approvalId: input.approvalId,
        workspaceId: input.workspaceId,
        customerId: input.customerId,
        sessionKind: input.sessionKind,
        tokenHash: input.tokenHash,
        channelThreadId: input.channelThreadId,
        recipientDisplayName: input.recipientDisplayName,
        bankDisplayName: input.bankDisplayName,
        destinationCity: input.destinationCity,
        prepared: cloneRecord(input.prepared),
        simulation: cloneRecord(input.simulation),
        steps: cloneRecordArray(input.steps),
        executionResult: cloneNullableRecord(input.executionResult),
        locale: input.locale !== undefined ? input.locale : (existing?.locale ?? null),
        expiresAt: input.expiresAt,
        consumedAt: input.consumedAt,
        createdAt: existing?.createdAt ?? input.createdAt ?? new Date().toISOString(),
      };
      const proof = input.preparation;
      if (proof) {
        const { scope, day, monday, monthStart } = draftPeriod(input, record.createdAt);
        const rule = sessionDelegations.get(proof.id);
        const prior = rule?.spentDayIso;
        if (
          !rule ||
          rule.customerId !== record.customerId ||
          rule.workspaceId !== record.workspaceId ||
          rule.scopeKind !== scope ||
          rule.status !== 'active' ||
          rule.termsHash !== proof.termsHash ||
          rule.expiresAt <= record.createdAt ||
          existing ||
          [...walletApprovalSessions.values()].some(
            (row) => row.approvalId === record.approvalId
          ) ||
          (prior &&
            (prior > day ||
              rule.recurrence === 'one_time' ||
              (rule.recurrence === 'weekly' && prior >= monday) ||
              (rule.recurrence === 'monthly' && prior >= monthStart))) ||
          proof.amountCents > rule.maxPerTxCents
        )
          throw new Error('DELEGATION_UNAVAILABLE');
        const total = effectiveSpentTodayCents(rule, record.createdAt) + proof.amountCents;
        if (total > rule.maxDailyCents) throw new Error('DELEGATION_UNAVAILABLE');
        sessionDelegations.set(rule.id, {
          ...rule,
          spentDayIso: day,
          spentTodayCents: total,
          updatedAt: record.createdAt,
        });
      }
      walletApprovalSessions.set(record.intentId, record);
      return cloneWalletApprovalSession(record);
    },

    async getWalletApprovalSession(intentId) {
      const existing = walletApprovalSessions.get(intentId);
      return existing ? cloneWalletApprovalSession(existing) : null;
    },

    async getWalletApprovalForRequest(customerId, approvalId) {
      const [record] = sortItems(
        [...walletApprovalSessions.values()].filter(
          (r) => r.approvalId === approvalId && r.customerId === customerId
        ),
        (a, b) => compareAscii(b.createdAt, a.createdAt) || compareAscii(b.intentId, a.intentId)
      );
      return record ? cloneWalletApprovalSession(record) : null;
    },

    async listWalletApprovalSessions(customerId, limit = 50, includeOpenAt) {
      return sortItems(
        [...walletApprovalSessions.values()].filter((item) => item.customerId === customerId),
        (a, b) => compareAscii(b.createdAt, a.createdAt) || compareAscii(b.intentId, a.intentId)
      )
        .filter(
          (item, i) =>
            i < Math.trunc(limit) ||
            Boolean(includeOpenAt && !item.consumedAt && item.expiresAt > includeOpenAt)
        )
        .map(cloneWalletApprovalSession);
    },

    async recordChainReceipt(event, binding) {
      const proof = stellarReceiptBinding(event, binding);
      if (proof) receiptBindings.set(JSON.stringify(proof), proof);
      const txHash = event.txHash.toLowerCase();
      const key = event.network + ':' + txHash;
      const existing = chainReceipts.get(key);
      if (event.status === 'confirmed' && event.blockHash && event.network.startsWith('stellar-')) {
        const id = JSON.stringify([event.network, txHash, -1, event.blockHash]);
        if (!inclusions.has(id))
          inclusions.set(id, {
            network: event.network,
            txHash,
            blockHash: event.blockHash,
            blockOrLedger: event.blockOrLedger,
            logIndex: -1,
            position: inclusions.size + 1,
            pending: null,
          });
      }
      if (
        !existing ||
        event.blockOrLedger > existing.blockOrLedger ||
        (event.blockOrLedger === existing.blockOrLedger &&
          event.blockHash &&
          ((!existing.blockHash && existing.status === event.status) ||
            (blockingRemoval(existing) && !blockingRemoval(event))))
      )
        chainReceipts.set(key, { ...event, txHash });
    },
    async getStellarReceiptFamily(network, hash) {
      const hashKey = hash.toLowerCase();
      const rows = [...receiptBindings.values()].filter((row) => row.network === network);
      const key = rows.find(
        (row) => row.txHash === hashKey || row.innerHash === hashKey
      )?.innerHash;
      if (!key) return null;
      return {
        innerHash: key,
        txHashes: [
          ...new Set(rows.filter((row) => row.innerHash === key).map((row) => row.txHash)),
        ],
      };
    },
    async getStellarRelayReceipt(network, job) {
      if (!job.relayTransactionId) return null;
      for (const row of receiptBindings.values()) {
        if (
          row.network !== network ||
          row.relayTransactionId !== job.relayTransactionId ||
          row.invocationHash !== job.invocationHash
        )
          continue;
        const receipt = chainReceipts.get(network + ':' + row.txHash);
        if (
          receipt &&
          receipt.blockOrLedger === row.blockOrLedger &&
          receipt.status === row.status &&
          (!row.blockHash || receipt.blockHash === row.blockHash)
        ) {
          return { ...receipt, innerHash: row.innerHash === row.txHash ? null : row.innerHash };
        }
      }
      return null;
    },
    async getChainReceipt(network, txHash) {
      return chainReceipts.get(network + ':' + txHash.toLowerCase()) ?? null;
    },
    async listWalletApprovalSessionsByTransaction(network, txHash) {
      return [...walletApprovalSessions.values()]
        .filter(
          ({ executionResult: result }) =>
            result?.['network'] === network &&
            typeof result['txHash'] === 'string' &&
            result['txHash'].toLowerCase() === txHash.toLowerCase()
        )
        .map(cloneWalletApprovalSession);
    },

    async findUnconfirmedStellarApproval(network, match) {
      for (const record of walletApprovalSessions.values()) {
        const state = record.executionResult;
        if (
          record.consumedAt &&
          state?.['network'] === network &&
          state['txHash'] == null &&
          state['status'] === 'broadcast_uncertain' &&
          (!match ||
            ('invocationHash' in match
              ? state['invocationHash'] === match.invocationHash
              : state['walletAddress'] === match.senderAddress))
        )
          return cloneWalletApprovalSession(record);
      }
      return null;
    },
    async consumeWalletApprovalSession(input) {
      const session = walletApprovalSessions.get(input.intentId);
      if (!session || session.consumedAt !== null || session.expiresAt <= input.nowIso) {
        return null;
      }
      if (!constantTimeEqual(session.tokenHash, input.tokenHash)) {
        return null;
      }
      const approval = session.approvalId ? approvals.get(session.approvalId) : null;
      if (
        approval?.actionType === 'wallet.merchant_refund' &&
        (approval.status !== 'pending' ||
          approval.expiresAt <= input.nowIso ||
          approval.createdByUserId !== session.customerId)
      )
        return null;
      const decision = input.executionResult?.['status'];
      if (
        (input.authorization || decision === 'rejected') &&
        session.approvalId &&
        [...walletApprovalSessions.values()].some(
          (row) =>
            row.workspaceId === session.workspaceId &&
            row.approvalId === session.approvalId &&
            row.consumedAt
        )
      )
        return null;
      if (input.authorization) {
        const intent = session.prepared['intent'] as { nonce: string; displayAmountCents: number };
        if (!intent?.nonce || nonceConsumed(session.customerId, intent.nonce)) return null;
        if (countsTowardSpend(session)) {
          const prior = spentSince(session.customerId, input.authorization.sinceIso);
          const currency = 'displayCurrency' in intent ? intent.displayCurrency : 'USD';
          const charge =
            currency === 'USD' ? intent.displayAmountCents : input.authorization.fxUsdCents;
          if (
            prior === null ||
            !charge ||
            !Number.isSafeInteger(charge) ||
            charge < 1 ||
            prior + charge > input.authorization.dailyLimitCents
          )
            return null;
        }
      }
      const consumed: WalletApprovalSessionRecord = {
        ...session,
        ...(input.authorization?.fxUsdCents
          ? { prepared: { ...session.prepared, policyUsdCents: input.authorization.fxUsdCents } }
          : {}),
        consumedAt: input.nowIso,
        executionResult:
          input.executionResult !== undefined
            ? cloneNullableRecord(input.executionResult)
            : session.executionResult,
      };
      walletApprovalSessions.set(input.intentId, consumed);
      return cloneWalletApprovalSession(consumed);
    },

    async updateWalletApprovalSessionExecution(intentId, executionResult, expected, effect) {
      const session = walletApprovalSessions.get(intentId);
      if (
        !session ||
        (expected !== undefined &&
          JSON.stringify(expected) !== JSON.stringify(session.executionResult))
      )
        return null;
      const replacement = approvalReplacement(expected, executionResult, effect);
      if (replacement === false) return null;
      if (replacement) {
        const { network, txHash, priorTxHash, blockHash, blockOrLedger } = replacement;
        const receipt = chainReceipts.get(network + ':' + txHash);
        if (
          !session.consumedAt ||
          (effect && effect.customerId !== session.customerId) ||
          !receipt ||
          receipt.status !== 'confirmed' ||
          receipt.blockOrLedger !== blockOrLedger ||
          (receipt.blockHash && receipt.blockHash !== blockHash) ||
          blockingRemoval(replacement) ||
          merchantByHash(txHash) ||
          [...claimablePaymentLinks.values()].some(
            (l) => l.txHash === txHash || l.claimTxHash === txHash
          ) ||
          [...remittanceSettlements.values()].some((r) => r.walletTxHash === txHash) ||
          [...walletApprovalSessions.values()].some(
            (s) =>
              s.intentId !== intentId &&
              s.executionResult?.['network'] === network &&
              [txHash, priorTxHash].includes(String(s.executionResult['txHash']).toLowerCase())
          )
        )
          return null;
        if (effect && 'kind' in effect) {
          if (effect.kind === 'merchant') {
            const charge = merchantByHash(priorTxHash);
            if (!charge || JSON.stringify(charge) !== JSON.stringify(effect.charge)) return null;
            const updatedCharge = replaceMerchantReceipt(effect, intentId);
            if (!updatedCharge) return null;
            merchantCharges.set(charge.id, updatedCharge);
          } else {
            const link = claimablePaymentLinks.get(effect.link.id);
            if (
              !link ||
              link.txHash !== priorTxHash ||
              link.kind !== 'claimable_link' ||
              link.status !== 'funding_reversed' ||
              link.senderCustomerId !== session.customerId ||
              link.workspaceId !== session.workspaceId ||
              JSON.stringify(link) !== JSON.stringify(effect.link)
            )
              return null;
            claimablePaymentLinks.set(link.id, restoredFundingLink(effect));
          }
        }
      }
      const updated: WalletApprovalSessionRecord = {
        ...session,
        executionResult: cloneRecord(executionResult),
      };
      walletApprovalSessions.set(intentId, updated);
      if (effect && !('kind' in effect) && session.customerId === effect.customerId) {
        if ('deployed' in effect) {
          const wallet = customerWallets.get(effect.customerId);
          if (
            wallet &&
            wallet.workspaceId === effect.workspaceId &&
            wallet.stellarNetwork === effect.network &&
            wallet.stellarAddress === effect.stellarAddress &&
            wallet.passkeyCredentialId === effect.credentialId &&
            wallet.stellarDeployed !== effect.deployed
          ) {
            customerWallets.set(effect.customerId, {
              ...wallet,
              stellarDeployed: effect.deployed,
              updatedAt: effect.updatedAt,
            });
          }
          return cloneWalletApprovalSession(updated);
        }
        const { customerId, settlementId, txHash, request, status, updatedAt } = effect;
        const reversed = status === 'reversed';
        const receipt = remittanceSettlements.get(settlementId);
        if (
          receipt &&
          receipt.customerId === customerId &&
          receipt.walletTxHash === (effect.priorTxHash ?? txHash) &&
          receipt.status === (reversed ? 'paid' : 'reversed')
        ) {
          remittanceSettlements.set(settlementId, {
            ...receipt,
            ...(effect.priorTxHash ? { walletTxHash: txHash, providerReference: txHash } : {}),
            status,
            errorCode: reversed ? 'CHAIN_REORG' : null,
            updatedAt,
          });
          const referralId = referralIdByReferredCustomer.get(customerId);
          const referral = referralId && referrals.get(referralId);
          if (
            referral &&
            referral.qualifyingSettlementId === settlementId &&
            referral.status === (reversed ? 'qualified' : 'reversed')
          )
            referrals.set(referral.id, {
              ...referral,
              status: reversed ? 'reversed' : 'qualified',
              updatedAt,
            });
        }
        const link = request && claimablePaymentLinks.get(request.id);
        if (
          link &&
          link.kind === 'payment_request' &&
          link.senderCustomerId === request.senderCustomerId &&
          link.claimedByCustomerId === customerId &&
          link.claimTxHash === (effect.priorTxHash ?? txHash) &&
          link.status === (reversed ? 'claimed' : 'reversed')
        ) {
          claimablePaymentLinks.set(link.id, {
            ...link,
            status: reversed ? 'reversed' : 'claimed',
            claimTxHash: txHash,
            updatedAt,
          });
        }
      }
      return cloneWalletApprovalSession(updated);
    },

    async saveFxConversion(input) {
      const existing = fxConversions.get(input.conversionId);
      if (
        input.expectedRevision !== undefined &&
        (!existing ||
          existing.idempotencyKey !== input.idempotencyKey ||
          (existing.payload['revision'] ?? 0) !== input.expectedRevision ||
          input.payload['revision'] !== input.expectedRevision + 1)
      ) {
        throw new Error('FX_CONVERSION_REVISION_CONFLICT');
      }
      const existingOwner = fxConversionIdByIdempotencyKey.get(input.idempotencyKey);
      if (existingOwner && existingOwner !== input.conversionId) {
        throw new Error('UNIQUE constraint failed: fx_conversions.idempotency_key');
      }
      if (existing && existing.idempotencyKey !== input.idempotencyKey) {
        fxConversionIdByIdempotencyKey.delete(existing.idempotencyKey);
      }
      const now = new Date().toISOString();
      const record: FxConversionStoreRecord = {
        conversionId: input.conversionId,
        idempotencyKey: input.idempotencyKey,
        payload: cloneRecord(input.payload),
        createdAt: existing?.createdAt ?? input.createdAt ?? now,
        updatedAt: input.updatedAt ?? now,
      };
      fxConversions.set(record.conversionId, record);
      fxConversionIdByIdempotencyKey.set(record.idempotencyKey, record.conversionId);
      return cloneFxConversion(record);
    },

    async getFxConversion(conversionId) {
      const existing = fxConversions.get(conversionId);
      return existing ? cloneFxConversion(existing) : null;
    },

    async getFxConversionByIdempotencyKey(idempotencyKey) {
      const conversionId = fxConversionIdByIdempotencyKey.get(idempotencyKey);
      if (!conversionId) return null;
      const existing = fxConversions.get(conversionId);
      return existing ? cloneFxConversion(existing) : null;
    },

    async listSubmittingFxConversions(arcWalletAddress, sinceIso) {
      const address = arcWalletAddress.toLowerCase();
      return [...fxConversions.values()]
        .filter(({ payload, updatedAt }) => {
          const reorg = payload['reorg'];
          const phase =
            reorg && typeof reorg === 'object' && 'resume' in reorg
              ? reorg.resume
              : payload['status'];
          return (
            updatedAt >= sinceIso &&
            (phase === 'mint_submitting' || phase === 'fx_submitting') &&
            typeof payload['arcWalletAddress'] === 'string' &&
            payload['arcWalletAddress'].toLowerCase() === address
          );
        })
        .map(cloneFxConversion);
    },

    async listFxConversionsByTxHash(txHash) {
      const key = txHash.trim().toLowerCase().replace(/^0x/, '');
      if (!key) return [];
      return [...fxConversions.values()]
        .filter(({ payload }) =>
          ['sourceTxHash', 'sourceBurnTxHash', 'destinationMintTxHash', 'fxTxHash'].some(
            (field) => {
              const value = payload[field];
              return typeof value === 'string' && value.toLowerCase().replace(/^0x/, '') === key;
            }
          )
        )
        .map(cloneFxConversion);
    },

    async listFxConversions(limit = 50) {
      return sortItems([...fxConversions.values()], compareFxByUpdatedDesc)
        .slice(0, limit)
        .map(cloneFxConversion);
    },

    async upsertCustomerCompliance(input) {
      const existing = customerComplianceRecords.get(input.customerId);
      const expected = input.expected;
      if (expected === null && existing) throw new Error('DIDIT_BINDING_CHANGED');
      if (
        expected &&
        (!existing ||
          expected.customerId !== input.customerId ||
          existing.diditSessionId !== expected.diditSessionId ||
          existing.kycStatus !== expected.kycStatus ||
          existing.lastTransactionId !== expected.lastTransactionId ||
          existing.lastTransactionStatus !== expected.lastTransactionStatus ||
          existing.updatedAt !== expected.updatedAt ||
          JSON.stringify(existing.walletAlerts) !== JSON.stringify(expected.walletAlerts))
      )
        throw new Error('DIDIT_BINDING_CHANGED');
      const now = new Date().toISOString();
      const record: CustomerComplianceRecord = {
        customerId: input.customerId,
        diditSessionId: input.diditSessionId ?? existing?.diditSessionId ?? null,
        kycStatus: input.kycStatus ?? existing?.kycStatus ?? 'not_started',
        fullName: input.fullName ?? existing?.fullName ?? null,
        documentNumber: input.documentNumber ?? existing?.documentNumber ?? null,
        countryCode: input.countryCode ?? existing?.countryCode ?? null,
        lastTransactionId: input.lastTransactionId ?? existing?.lastTransactionId ?? null,
        lastTransactionStatus:
          input.lastTransactionStatus ?? existing?.lastTransactionStatus ?? null,
        lastTransactionScore: input.lastTransactionScore ?? existing?.lastTransactionScore ?? null,
        lastTransactionRules:
          input.lastTransactionRules !== undefined
            ? cloneRecordArray(input.lastTransactionRules)
            : cloneRecordArray(existing?.lastTransactionRules ?? []),
        walletAlerts:
          input.walletAlerts !== undefined
            ? cloneRecordArray(input.walletAlerts)
            : cloneRecordArray(existing?.walletAlerts ?? []),
        createdAt: existing?.createdAt ?? input.createdAt ?? now,
        updatedAt: input.updatedAt ?? now,
      };
      customerComplianceRecords.set(record.customerId, record);
      return cloneCustomerCompliance(record);
    },

    async getCustomerCompliance(customerId) {
      const existing = customerComplianceRecords.get(customerId);
      return existing ? cloneCustomerCompliance(existing) : null;
    },

    async saveClaimablePaymentLink(input) {
      const id = input.id ?? `cpl_${crypto.randomUUID().slice(0, 12)}`;
      const existingOwner = claimablePaymentLinkIdByCodeHash.get(input.claimCodeHash);
      if (existingOwner && existingOwner !== id) {
        throw new Error('UNIQUE constraint failed: claimable_payment_links.claim_code_hash');
      }
      const existing = claimablePaymentLinks.get(id);
      if (existing) return { ...existingPaymentLink(existing, input) };
      const now = new Date().toISOString();
      const record: ClaimablePaymentLinkRecord = {
        id,
        workspaceId: input.workspaceId,
        senderCustomerId: input.senderCustomerId,
        kind: input.kind ?? 'claimable_link',
        claimCodeHash: input.claimCodeHash,
        recipientHint: input.recipientHint ?? null,
        note: input.note ?? null,
        assetCode: (input.assetCode ?? 'USDC').trim().toUpperCase(),
        amountCents: input.amountCents,
        currency: (input.currency ?? 'USD').trim().toUpperCase(),
        escrowMode: input.escrowMode ?? 'soroban_escrow',
        onchainEscrowId: input.onchainEscrowId ?? null,
        status: input.status ?? 'staged',
        txHash: input.txHash ?? null,
        claimTxHash: input.claimTxHash ?? null,
        claimedByCustomerId: input.claimedByCustomerId ?? null,
        expiresAt: input.expiresAt,
        createdAt: input.createdAt ?? now,
        updatedAt: input.updatedAt ?? now,
      };
      setClaimablePaymentLink(record);
      claimablePaymentLinkIdByCodeHash.set(record.claimCodeHash, record.id);
      return { ...record };
    },

    async getClaimablePaymentLink(id) {
      const existing = claimablePaymentLinks.get(id);
      return existing ? { ...existing } : null;
    },

    async getClaimablePaymentLinkByTransaction(txHash) {
      const hash = txHash.toLowerCase();
      const existing = [...claimablePaymentLinks.values()].find(
        (link) => link.txHash?.toLowerCase() === hash || link.claimTxHash?.toLowerCase() === hash
      );
      return existing ? { ...existing } : null;
    },

    async getClaimablePaymentLinkByCodeHash(codeHash) {
      const id = claimablePaymentLinkIdByCodeHash.get(codeHash);
      if (!id) return null;
      const existing = claimablePaymentLinks.get(id);
      return existing ? { ...existing } : null;
    },

    async listClaimablePaymentLinks(senderCustomerId, limit = 50, includeActiveAt) {
      const safeLimit = Math.max(0, Math.trunc(limit));
      if (safeLimit === 0) return [];
      const matching = [...claimablePaymentLinks.values()].filter(
        (item) => item.senderCustomerId === senderCustomerId
      );
      return sortItems(
        matching,
        (a, b) => compareAscii(b.createdAt, a.createdAt) || compareAscii(b.id, a.id)
      )
        .filter(
          (row, index) =>
            index < safeLimit ||
            (!!includeActiveAt &&
              ((row.kind === 'claimable_link' && PENDING_CLAIM_STATUSES.includes(row.status)) ||
                (row.kind === 'payment_request' &&
                  row.status === 'open' &&
                  row.expiresAt > includeActiveAt)))
        )
        .map((item) => ({ ...item }));
    },

    async updateClaimablePaymentLinkStatus(id, patch) {
      const existing = claimablePaymentLinks.get(id);
      const reservation = patch.expectedPaymentReservation;
      if (
        !existing ||
        (reservation &&
          (existing.kind !== 'payment_request' ||
            existing.status !== 'paying' ||
            existing.claimTxHash !== null ||
            existing.claimedByCustomerId !== reservation.customerId ||
            existing.updatedAt !== reservation.reservedAt)) ||
        (patch.expectedTxHash !== undefined && existing.txHash !== patch.expectedTxHash) ||
        (patch.expectedClaimTxHash !== undefined &&
          existing.claimTxHash !== patch.expectedClaimTxHash) ||
        (patch.expectedStatus !== undefined && existing.status !== patch.expectedStatus)
      )
        return null;
      const updated: ClaimablePaymentLinkRecord = {
        ...existing,
        status:
          reservation?.intentId &&
          patch.status === 'claimed' &&
          patch.claimTxHash &&
          !paymentIsActive(reservation.intentId, reservation.customerId, patch.claimTxHash)
            ? 'reversed'
            : (patch.status ?? existing.status),
        escrowMode: patch.escrowMode !== undefined ? patch.escrowMode : existing.escrowMode,
        onchainEscrowId:
          patch.onchainEscrowId !== undefined ? patch.onchainEscrowId : existing.onchainEscrowId,
        txHash: patch.txHash !== undefined ? patch.txHash : existing.txHash,
        claimTxHash: patch.claimTxHash !== undefined ? patch.claimTxHash : existing.claimTxHash,
        claimedByCustomerId:
          patch.claimedByCustomerId !== undefined
            ? patch.claimedByCustomerId
            : existing.claimedByCustomerId,
        expiresAt: patch.expiresAt !== undefined ? patch.expiresAt : existing.expiresAt,
        updatedAt: patch.updatedAt ?? new Date().toISOString(),
      };
      setClaimablePaymentLink(updated);
      return { ...updated };
    },

    async upsertWalletGuardian(input) {
      const id = input.id ?? `grd_${crypto.randomUUID().slice(0, 12)}`;
      const existing = walletGuardians.get(id);
      const now = new Date().toISOString();
      const record: WalletGuardianRecord = {
        id,
        customerId: input.customerId,
        guardianLabel: input.guardianLabel,
        guardianWaId:
          input.guardianWaId !== undefined ? input.guardianWaId : (existing?.guardianWaId ?? null),
        signerKey: input.signerKey,
        policyType: input.policyType ?? existing?.policyType ?? 'threshold',
        contextRuleId:
          input.contextRuleId !== undefined
            ? input.contextRuleId
            : (existing?.contextRuleId ?? null),
        weight: input.weight ?? existing?.weight ?? 1,
        status: input.status ?? existing?.status ?? 'pending',
        recoveryStatus:
          input.recoveryStatus !== undefined
            ? input.recoveryStatus
            : (existing?.recoveryStatus ?? null),
        recoveryUnlockAt:
          input.recoveryUnlockAt !== undefined
            ? input.recoveryUnlockAt
            : (existing?.recoveryUnlockAt ?? null),
        recoveryNewPasskeySpki:
          input.recoveryNewPasskeySpki !== undefined
            ? input.recoveryNewPasskeySpki
            : (existing?.recoveryNewPasskeySpki ?? null),
        createdAt: existing?.createdAt ?? input.createdAt ?? now,
        updatedAt: input.updatedAt ?? now,
      };
      walletGuardians.set(id, record);
      return { ...record };
    },

    async listWalletGuardians(customerId) {
      const matching = [...walletGuardians.values()].filter(
        (item) => item.customerId === customerId
      );
      return sortItems(
        matching,
        (a, b) => compareAscii(a.createdAt, b.createdAt) || compareAscii(a.id, b.id)
      ).map((item) => ({ ...item }));
    },

    async updateWalletGuardianStatus(id, patch) {
      const existing = walletGuardians.get(id);
      if (!existing) return null;
      const updated: WalletGuardianRecord = {
        ...existing,
        guardianLabel:
          patch.guardianLabel !== undefined ? patch.guardianLabel : existing.guardianLabel,
        guardianWaId: patch.guardianWaId !== undefined ? patch.guardianWaId : existing.guardianWaId,
        signerKey: patch.signerKey !== undefined ? patch.signerKey : existing.signerKey,
        policyType: patch.policyType !== undefined ? patch.policyType : existing.policyType,
        contextRuleId:
          patch.contextRuleId !== undefined ? patch.contextRuleId : existing.contextRuleId,
        weight: patch.weight !== undefined ? patch.weight : existing.weight,
        status: patch.status !== undefined ? patch.status : existing.status,
        recoveryStatus:
          patch.recoveryStatus !== undefined ? patch.recoveryStatus : existing.recoveryStatus,
        recoveryUnlockAt:
          patch.recoveryUnlockAt !== undefined ? patch.recoveryUnlockAt : existing.recoveryUnlockAt,
        recoveryNewPasskeySpki:
          patch.recoveryNewPasskeySpki !== undefined
            ? patch.recoveryNewPasskeySpki
            : existing.recoveryNewPasskeySpki,
        updatedAt: patch.updatedAt ?? new Date().toISOString(),
      };
      walletGuardians.set(id, updated);
      return { ...updated };
    },

    async saveAnchorSession(input) {
      const id = input.id ?? `anc_${crypto.randomUUID()}`;
      const existing = anchorSessions.get(id);
      if (existing && (existing.network || input.network))
        throw new Error('ANCHOR_SESSION_ALREADY_BOUND');
      const now = new Date().toISOString();
      const record: AnchorSessionRecord = {
        id,
        network: input.network ?? null,
        walletAddress: input.walletAddress ?? null,
        revision: existing?.revision ?? 0,
        settlement: {},
        customerId: input.customerId,
        workspaceId: input.workspaceId,
        anchorDomain: input.anchorDomain,
        kind: input.kind,
        externalTxId:
          input.externalTxId !== undefined ? input.externalTxId : (existing?.externalTxId ?? null),
        interactiveUrl:
          input.interactiveUrl !== undefined
            ? input.interactiveUrl
            : (existing?.interactiveUrl ?? null),
        assetCode:
          input.assetCode !== undefined
            ? input.assetCode.trim().toUpperCase()
            : (existing?.assetCode ?? 'USD'),
        amountCents: input.amountCents ?? existing?.amountCents ?? 0,
        status: input.status ?? existing?.status ?? 'initiated',
        memo: input.memo !== undefined ? input.memo : (existing?.memo ?? null),
        stellarTxHash:
          input.stellarTxHash !== undefined
            ? input.stellarTxHash
            : (existing?.stellarTxHash ?? null),
        expiresAt: input.expiresAt,
        createdAt: existing?.createdAt ?? input.createdAt ?? now,
        updatedAt: input.updatedAt ?? now,
      };
      return saveBoundAnchor(record);
    },

    async getAnchorSession(id) {
      const existing = anchorSessions.get(id);
      return existing ? structuredClone(existing) : null;
    },

    async getAnchorSessionByExternal(input) {
      const row = [...anchorSessions.values()].find(
        (item) =>
          item.network === input.network &&
          item.anchorDomain === input.anchorDomain &&
          item.externalTxId === input.externalTxId
      );
      return row ? structuredClone(row) : null;
    },

    async listAnchorSessionsByTransaction(input) {
      return structuredClone(
        [...anchorSessions.values()].filter(
          (item) => item.network === input.network && item.stellarTxHash === input.txHash
        )
      );
    },

    async listAnchorSessions(customerId, limit = 50, owner) {
      const safeLimit = Math.max(0, Math.trunc(limit));
      if (safeLimit === 0) return [];
      const matching = [...anchorSessions.values()].filter(
        (item) =>
          item.customerId === customerId &&
          (!owner ||
            (item.workspaceId === owner.workspaceId &&
              item.network === owner.network &&
              item.walletAddress === owner.walletAddress &&
              (!owner.after ||
                item.createdAt < owner.after.createdAt ||
                (item.createdAt === owner.after.createdAt && item.id < owner.after.id))))
      );
      return sortItems(
        matching,
        (a, b) => compareAscii(b.createdAt, a.createdAt) || compareAscii(b.id, a.id)
      )
        .slice(0, safeLimit)
        .map((item) => structuredClone(item));
    },

    async updateAnchorSessionStatus(id, patch) {
      const existing = anchorSessions.get(id);
      if (
        !existing ||
        (patch.expectedRevision !== undefined && patch.expectedRevision !== existing.revision)
      )
        return null;
      if (
        existing.network &&
        (patch.expectedRevision === undefined ||
          patch.externalTxId !== undefined ||
          patch.assetCode !== undefined ||
          patch.amountCents !== undefined ||
          (patch.stellarTxHash !== undefined &&
            existing.stellarTxHash !== null &&
            existing.stellarTxHash !== patch.stellarTxHash))
      )
        return null;
      const updated: AnchorSessionRecord = {
        ...existing,
        revision: existing.revision + 1,
        settlement: patch.settlement ?? existing.settlement,
        status: patch.status !== undefined ? patch.status : existing.status,
        externalTxId: patch.externalTxId !== undefined ? patch.externalTxId : existing.externalTxId,
        interactiveUrl:
          patch.interactiveUrl !== undefined ? patch.interactiveUrl : existing.interactiveUrl,
        assetCode:
          patch.assetCode !== undefined ? patch.assetCode.trim().toUpperCase() : existing.assetCode,
        amountCents: patch.amountCents !== undefined ? patch.amountCents : existing.amountCents,
        memo: patch.memo !== undefined ? patch.memo : existing.memo,
        stellarTxHash:
          patch.stellarTxHash !== undefined ? patch.stellarTxHash : existing.stellarTxHash,
        expiresAt: patch.expiresAt !== undefined ? patch.expiresAt : existing.expiresAt,
        updatedAt: patch.updatedAt ?? new Date().toISOString(),
      };
      return saveBoundAnchor(updated);
    },

    async upsertYieldPosition(input) {
      const key = yieldPositionCustomerVaultKey(input.customerId, input.vaultAddress);
      const existingId = yieldPositionIdByCustomerVault.get(key);
      const existing = existingId ? yieldPositions.get(existingId) : undefined;
      const now = new Date().toISOString();
      if (existing) {
        const updated: YieldPositionRecord = {
          ...existing,
          protocol: input.protocol,
          assetCode:
            input.assetCode !== undefined
              ? input.assetCode.trim().toUpperCase()
              : existing.assetCode,
          principalUnits:
            input.principalUnits !== undefined ? input.principalUnits : existing.principalUnits,
          sharesUnits: input.sharesUnits !== undefined ? input.sharesUnits : existing.sharesUnits,
          usdEquivalentCents:
            input.usdEquivalentCents !== undefined
              ? input.usdEquivalentCents
              : existing.usdEquivalentCents,
          apyBps: input.apyBps !== undefined ? input.apyBps : existing.apyBps,
          lastTxHash: input.lastTxHash !== undefined ? input.lastTxHash : existing.lastTxHash,
          updatedAt: input.updatedAt ?? now,
        };
        yieldPositions.set(existing.id, updated);
        return { ...updated };
      }
      const id = input.id ?? `yld_${crypto.randomUUID().slice(0, 12)}`;
      if (yieldPositions.has(id)) {
        throw new Error(`UNIQUE constraint failed: yield_positions.id (${id})`);
      }
      const record: YieldPositionRecord = {
        id,
        customerId: input.customerId,
        protocol: input.protocol,
        vaultAddress: input.vaultAddress,
        assetCode: input.assetCode !== undefined ? input.assetCode.trim().toUpperCase() : 'USDC',
        principalUnits: input.principalUnits ?? '0',
        sharesUnits: input.sharesUnits ?? '0',
        usdEquivalentCents: input.usdEquivalentCents ?? 0,
        apyBps: input.apyBps ?? 0,
        lastTxHash: input.lastTxHash ?? null,
        createdAt: input.createdAt ?? now,
        updatedAt: input.updatedAt ?? now,
      };
      yieldPositions.set(id, record);
      yieldPositionIdByCustomerVault.set(key, id);
      return { ...record };
    },

    async listSavingsDepositVaults({ customerId, workspaceId, network }) {
      const addresses = new Set<string>();
      for (const row of walletCashflowEvents.values()) {
        if (
          row.customerId === customerId &&
          row.workspaceId === workspaceId &&
          row.network === network &&
          row.kind === 'savings_deposit' &&
          !row.reorgedAt &&
          row.counterpartyAddress
        )
          addresses.add(row.counterpartyAddress);
      }
      return [...addresses];
    },

    async listYieldPositions(customerId) {
      const matching = [...yieldPositions.values()].filter(
        (item) => item.customerId === customerId
      );
      return sortItems(
        matching,
        (a, b) => compareAscii(b.updatedAt, a.updatedAt) || compareAscii(b.id, a.id)
      ).map((item) => ({ ...item }));
    },

    async createFxRateAlert(input) {
      const id = input.id ?? `fxa_${crypto.randomUUID().slice(0, 12)}`;
      if (fxRateAlerts.has(id)) {
        throw new Error(`UNIQUE constraint failed: fx_rate_alerts.id (${id})`);
      }
      const now = new Date().toISOString();
      if (input.consentBinding && (input.status ?? 'active') === 'active') {
        const active = [...fxRateAlerts.values()].find(
          (row) => row.status === 'active' && row.consentBinding === input.consentBinding
        );
        if (active) {
          if (active.workspaceId !== input.workspaceId || active.customerId !== input.customerId)
            throw new Error('FX_ALERT_UNAVAILABLE');
          return { ...active };
        }
      }
      const record: FxRateAlertRecord = {
        consentBinding: input.consentBinding ?? null,
        observedRateMicros: null,
        id,
        workspaceId: input.workspaceId,
        customerId: input.customerId,
        whatsappUserId: input.whatsappUserId ?? null,
        baseCurrency: input.baseCurrency.trim().toUpperCase(),
        quoteCurrency: input.quoteCurrency.trim().toUpperCase(),
        direction: input.direction,
        targetRateMicros: input.targetRateMicros,
        status: input.status ?? 'active',
        cooldownUntil: input.cooldownUntil ?? null,
        lastTriggeredAt: input.lastTriggeredAt ?? null,
        createdAt: input.createdAt ?? now,
        updatedAt: input.updatedAt ?? now,
      };
      fxRateAlerts.set(id, record);
      return { ...record };
    },

    async listFxRateAlerts(filter) {
      const baseCurrency = filter?.baseCurrency?.trim().toUpperCase();
      const quoteCurrency = filter?.quoteCurrency?.trim().toUpperCase();
      const matching = [...fxRateAlerts.values()].filter((item) => {
        if (filter?.customerId !== undefined && item.customerId !== filter.customerId) return false;
        if (filter?.status !== undefined && item.status !== filter.status) return false;
        if (baseCurrency !== undefined && item.baseCurrency !== baseCurrency) return false;
        if (quoteCurrency !== undefined && item.quoteCurrency !== quoteCurrency) return false;
        return true;
      });
      return sortItems(
        matching,
        (a, b) => compareAscii(b.createdAt, a.createdAt) || compareAscii(b.id, a.id)
      ).map((item) => ({ ...item }));
    },

    async updateFxRateAlert(id, patch) {
      const existing = fxRateAlerts.get(id);
      if (!existing) return null;
      if (patch.expectedStatus && existing.status !== patch.expectedStatus) return null;
      if (patch.expectedUpdatedAt && existing.updatedAt !== patch.expectedUpdatedAt) return null;
      const updated: FxRateAlertRecord = {
        ...existing,
        observedRateMicros: patch.observedRateMicros ?? existing.observedRateMicros,
        whatsappUserId:
          patch.whatsappUserId !== undefined ? patch.whatsappUserId : existing.whatsappUserId,
        direction: patch.direction !== undefined ? patch.direction : existing.direction,
        targetRateMicros:
          patch.targetRateMicros !== undefined ? patch.targetRateMicros : existing.targetRateMicros,
        status: patch.status !== undefined ? patch.status : existing.status,
        cooldownUntil:
          patch.cooldownUntil !== undefined ? patch.cooldownUntil : existing.cooldownUntil,
        lastTriggeredAt:
          patch.lastTriggeredAt !== undefined ? patch.lastTriggeredAt : existing.lastTriggeredAt,
        updatedAt: patch.updatedAt ?? new Date().toISOString(),
      };
      fxRateAlerts.set(id, updated);
      return { ...updated };
    },

    async upsertBeneficiary(input) {
      const id = input.id ?? `ben_${crypto.randomUUID().slice(0, 12)}`;
      const existing = beneficiaries.get(id);
      const now = new Date().toISOString();
      const record: BeneficiaryRecord = {
        id,
        workspaceId: input.workspaceId,
        customerId: input.customerId,
        fullName: input.fullName,
        countryCode: input.countryCode.trim().toUpperCase(),
        city: input.city !== undefined ? input.city : (existing?.city ?? null),
        deliveryRail: input.deliveryRail ?? existing?.deliveryRail ?? 'bank_deposit',
        bankCode: input.bankCode !== undefined ? input.bankCode : (existing?.bankCode ?? null),
        bankName: input.bankName !== undefined ? input.bankName : (existing?.bankName ?? null),
        accountType:
          input.accountType !== undefined ? input.accountType : (existing?.accountType ?? null),
        accountNumber:
          input.accountNumber !== undefined
            ? input.accountNumber
            : (existing?.accountNumber ?? null),
        documentId:
          input.documentId !== undefined ? input.documentId : (existing?.documentId ?? null),
        walletProvider:
          input.walletProvider !== undefined
            ? input.walletProvider
            : (existing?.walletProvider ?? null),
        phoneNumber:
          input.phoneNumber !== undefined ? input.phoneNumber : (existing?.phoneNumber ?? null),
        pickupPartner:
          input.pickupPartner !== undefined
            ? input.pickupPartner
            : (existing?.pickupPartner ?? null),
        metadata:
          input.metadata !== undefined
            ? cloneRecord(input.metadata)
            : cloneRecord(existing?.metadata ?? {}),
        lastUsedAt:
          input.lastUsedAt !== undefined ? input.lastUsedAt : (existing?.lastUsedAt ?? null),
        createdAt: existing?.createdAt ?? input.createdAt ?? now,
        updatedAt: input.updatedAt ?? now,
      };
      beneficiaries.set(id, record);
      return cloneBeneficiary(record);
    },

    async getBeneficiary(id) {
      const existing = beneficiaries.get(id);
      return existing ? cloneBeneficiary(existing) : null;
    },

    async listBeneficiaries(customerId, workspaceId) {
      const matching = [...beneficiaries.values()].filter((item) => {
        if (item.customerId !== customerId) return false;
        if (workspaceId !== undefined && item.workspaceId !== workspaceId) return false;
        return true;
      });
      return sortItems(
        matching,
        (a, b) =>
          compareNullableStringDesc(a.lastUsedAt, b.lastUsedAt) ||
          compareAscii(b.updatedAt, a.updatedAt) ||
          compareAscii(b.id, a.id)
      ).map(cloneBeneficiary);
    },

    async deleteBeneficiary(id, customerId) {
      const existing = beneficiaries.get(id);
      if (!existing || existing.customerId !== customerId) return false;
      beneficiaries.delete(id);
      return true;
    },

    async touchBeneficiaryUsed(id, usedAt) {
      const existing = beneficiaries.get(id);
      if (!existing) return null;
      const ts = usedAt ?? new Date().toISOString();
      const updated: BeneficiaryRecord = {
        ...existing,
        lastUsedAt: ts,
        updatedAt: ts,
      };
      beneficiaries.set(id, updated);
      return cloneBeneficiary(updated);
    },

    async saveRemittanceSettlement(input) {
      const existingByIdempotency = remittanceSettlementIdByIdempotencyKey.get(
        input.idempotencyKey
      );
      if (existingByIdempotency) {
        const existing = remittanceSettlements.get(existingByIdempotency);
        if (existing) return cloneRemittanceSettlement(existing);
      }
      const settlementId = input.settlementId ?? `stl_${crypto.randomUUID().slice(0, 12)}`;
      const referenceCode =
        input.referenceCode?.trim() ||
        `FX-${crypto.randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase()}`;
      if (remittanceSettlements.has(settlementId)) {
        throw new Error(
          `UNIQUE constraint failed: remittance_settlements.settlement_id (${settlementId})`
        );
      }
      if (remittanceSettlementIdByReference.has(referenceCode)) {
        throw new Error(
          `UNIQUE constraint failed: remittance_settlements.reference_code (${referenceCode})`
        );
      }
      const now = new Date().toISOString();
      const reversed =
        input.paymentIntentId &&
        input.status === 'paid' &&
        input.walletTxHash &&
        !paymentIsActive(input.paymentIntentId, input.customerId, input.walletTxHash);
      const record: RemittanceSettlementRecord = {
        settlementId,
        workspaceId: input.workspaceId,
        customerId: input.customerId,
        quoteId: input.quoteId,
        beneficiaryId: input.beneficiaryId ?? null,
        corridor: input.corridor.trim(),
        deliveryRail: input.deliveryRail ?? 'bank_deposit',
        sendCurrency: input.sendCurrency.trim().toUpperCase(),
        receiveCurrency: input.receiveCurrency.trim().toUpperCase(),
        sendAmountCents: input.sendAmountCents,
        feeCents: input.feeCents,
        receiveAmountCents: input.receiveAmountCents,
        fxRate: input.fxRate ?? '1.000000',
        sourceChain: input.sourceChain ?? 'XLM',
        walletTxHash: input.walletTxHash ?? null,
        idempotencyKey: input.idempotencyKey,
        status: reversed ? 'reversed' : (input.status ?? 'quoted'),
        referenceCode,
        providerName: input.providerName ?? null,
        providerReference: input.providerReference ?? null,
        receiptUrl: input.receiptUrl ?? null,
        errorCode: reversed ? 'CHAIN_REORG' : (input.errorCode ?? null),
        errorMessage: input.errorMessage ?? null,
        metadata: cloneRecord(input.metadata ?? {}),
        createdAt: input.createdAt ?? now,
        updatedAt: input.updatedAt ?? now,
      };
      remittanceSettlements.set(settlementId, record);
      remittanceSettlementIdByIdempotencyKey.set(record.idempotencyKey, settlementId);
      remittanceSettlementIdByReference.set(record.referenceCode, settlementId);
      return cloneRemittanceSettlement(record);
    },

    async getRemittanceSettlement(settlementId) {
      const existing = remittanceSettlements.get(settlementId);
      return existing ? cloneRemittanceSettlement(existing) : null;
    },

    async getRemittanceSettlementByReference(referenceCode) {
      const settlementId = remittanceSettlementIdByReference.get(referenceCode.trim());
      if (!settlementId) return null;
      const existing = remittanceSettlements.get(settlementId);
      return existing ? cloneRemittanceSettlement(existing) : null;
    },

    async getRemittanceSettlementByIdempotencyKey(idempotencyKey) {
      const settlementId = remittanceSettlementIdByIdempotencyKey.get(idempotencyKey);
      if (!settlementId) return null;
      const existing = remittanceSettlements.get(settlementId);
      return existing ? cloneRemittanceSettlement(existing) : null;
    },

    async findRemittanceSettlement({ workspaceId, customerId, referenceOrId, txHash, approvalId }) {
      const matches = [...remittanceSettlements.values()].filter(
        (item) =>
          item.workspaceId === workspaceId &&
          item.customerId === customerId &&
          (referenceOrId === undefined ||
            item.referenceCode === referenceOrId.trim() ||
            item.settlementId === referenceOrId.trim()) &&
          (txHash === undefined || item.walletTxHash?.toLowerCase() === txHash.toLowerCase()) &&
          (approvalId === undefined || item.metadata['approvalId'] === approvalId)
      );
      const [row] = sortItems(
        matches,
        (a, b) =>
          compareAscii(b.createdAt, a.createdAt) || compareAscii(b.settlementId, a.settlementId)
      );
      return row ? cloneRemittanceSettlement(row) : null;
    },

    async listRemittanceSettlements(customerId, limit = 50) {
      const safeLimit = Math.max(0, Math.trunc(limit));
      if (safeLimit === 0) return [];
      const matching = [...remittanceSettlements.values()].filter(
        (item) => item.customerId === customerId
      );
      return sortItems(
        matching,
        (a, b) =>
          compareAscii(b.createdAt, a.createdAt) || compareAscii(b.settlementId, a.settlementId)
      )
        .slice(0, safeLimit)
        .map(cloneRemittanceSettlement);
    },

    async updateRemittanceSettlement(settlementId, patch) {
      const existing = remittanceSettlements.get(settlementId);
      if (
        !existing ||
        (patch.expected &&
          (existing.status !== patch.expected.status ||
            existing.updatedAt !== patch.expected.updatedAt ||
            JSON.stringify(existing.metadata) !== JSON.stringify(patch.expected.metadata)))
      )
        return null;
      const updated: RemittanceSettlementRecord = {
        ...existing,
        beneficiaryId:
          patch.beneficiaryId !== undefined ? patch.beneficiaryId : existing.beneficiaryId,
        deliveryRail: patch.deliveryRail !== undefined ? patch.deliveryRail : existing.deliveryRail,
        fxRate: patch.fxRate !== undefined ? patch.fxRate : existing.fxRate,
        sourceChain: patch.sourceChain !== undefined ? patch.sourceChain : existing.sourceChain,
        walletTxHash: patch.walletTxHash !== undefined ? patch.walletTxHash : existing.walletTxHash,
        status: patch.status !== undefined ? patch.status : existing.status,
        providerName: patch.providerName !== undefined ? patch.providerName : existing.providerName,
        providerReference:
          patch.providerReference !== undefined
            ? patch.providerReference
            : existing.providerReference,
        receiptUrl: patch.receiptUrl !== undefined ? patch.receiptUrl : existing.receiptUrl,
        errorCode: patch.errorCode !== undefined ? patch.errorCode : existing.errorCode,
        errorMessage: patch.errorMessage !== undefined ? patch.errorMessage : existing.errorMessage,
        metadata: patch.metadata !== undefined ? cloneRecord(patch.metadata) : existing.metadata,
        updatedAt: patch.updatedAt ?? new Date().toISOString(),
      };
      remittanceSettlements.set(settlementId, updated);
      return cloneRemittanceSettlement(updated);
    },

    async getOrCreateReferralCode(workspaceId, referrerCustomerId) {
      const existing = sortItems(
        [...referrals.values()].filter(
          (item) =>
            item.workspaceId === workspaceId &&
            item.referrerCustomerId === referrerCustomerId &&
            item.status === 'issued' &&
            item.referredCustomerId === null
        ),
        (a, b) => compareAscii(b.createdAt, a.createdAt) || compareAscii(b.id, a.id)
      )[0];
      if (existing) return { ...existing };
      const now = new Date().toISOString();
      const record: ReferralRecord = {
        id: `ref_${crypto.randomUUID().slice(0, 12)}`,
        workspaceId,
        referrerCustomerId,
        referralCode: `INV-${crypto.randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase()}`,
        referredCustomerId: null,
        status: 'issued',
        rewardCents: 0,
        currency: 'USD',
        qualifyingSettlementId: null,
        createdAt: now,
        updatedAt: now,
      };
      referrals.set(record.id, record);
      referralIdByCode.set(record.referralCode, record.id);
      return { ...record };
    },

    async getReferralByCode(code) {
      const normalized = code.trim().toUpperCase();
      if (!normalized) return null;
      const id = referralIdByCode.get(normalized);
      if (!id) return null;
      const existing = referrals.get(id);
      return existing ? { ...existing } : null;
    },

    async claimReferral(code, referredCustomerId) {
      const normalized = code.trim().toUpperCase();
      if (!normalized) return null;
      const id = referralIdByCode.get(normalized);
      if (!id) return null;
      const target = referrals.get(id);
      if (!target) return null;
      if (target.referrerCustomerId === referredCustomerId) return null;
      if (target.referredCustomerId === referredCustomerId) return { ...target };
      if (target.status !== 'issued' || target.referredCustomerId !== null) return null;
      if (referralIdByReferredCustomer.has(referredCustomerId)) return null;
      const updated: ReferralRecord = {
        ...target,
        referredCustomerId,
        status: 'claimed',
        updatedAt: new Date().toISOString(),
      };
      referrals.set(target.id, updated);
      referralIdByReferredCustomer.set(referredCustomerId, target.id);
      return { ...updated };
    },

    async qualifyReferral(referredCustomerId, settlementId, rewardCents) {
      const payment = remittanceSettlements.get(settlementId);
      if (
        !payment ||
        !payment.walletTxHash ||
        payment.customerId !== referredCustomerId ||
        !['paid', 'settled', 'completed'].includes(payment.status) ||
        !Number.isSafeInteger(rewardCents) ||
        rewardCents <= 0
      )
        return null;
      const targetId = referralIdByReferredCustomer.get(referredCustomerId);
      if (!targetId) return null;
      const item = referrals.get(targetId);
      if (!item || item.referredCustomerId !== referredCustomerId) return null;
      if (item.status === 'claimed' || item.status === 'reversed') {
        const updated: ReferralRecord = {
          ...item,
          status: 'qualified',
          qualifyingSettlementId: settlementId,
          rewardCents,
          updatedAt: new Date().toISOString(),
        };
        referrals.set(item.id, updated);
        return { ...updated };
      }
      if (item.qualifyingSettlementId === settlementId) {
        return { ...item };
      }
      return null;
    },

    async listReferralsByReferrer(referrerCustomerId) {
      const matching = [...referrals.values()].filter(
        (item) => item.referrerCustomerId === referrerCustomerId
      );
      return sortItems(
        matching,
        (a, b) => compareAscii(b.createdAt, a.createdAt) || compareAscii(b.id, a.id)
      ).map(cloneReferral);
    },

    async registerMcpToken(record) {
      for (const [id, grant] of mcpTokens) {
        if (grant.expiresAt <= record.issuedAt) mcpTokens.delete(id);
      }
      if (mcpTokens.has(record.id)) return false;
      mcpTokens.set(record.id, record);
      return true;
    },

    async getActiveMcpToken(id, nowSeconds) {
      const row = mcpTokens.get(id);
      return row && row.revokedAt === null && row.expiresAt > nowSeconds ? row : null;
    },

    async listActiveMcpTokens(workspaceId, actorId, nowSeconds) {
      return [...mcpTokens.values()]
        .filter(
          (row) =>
            row.workspaceId === workspaceId &&
            row.actorId === actorId &&
            row.revokedAt === null &&
            row.expiresAt > nowSeconds
        )
        .sort((a, b) => b.issuedAt - a.issuedAt || a.id.localeCompare(b.id));
    },

    async revokeMcpToken(id, workspaceId, actorId, nowSeconds) {
      const row = mcpTokens.get(id);
      if (
        !row ||
        row.workspaceId !== workspaceId ||
        row.actorId !== actorId ||
        row.revokedAt !== null ||
        row.expiresAt <= nowSeconds
      )
        return false;
      mcpTokens.set(id, { ...row, revokedAt: nowSeconds });
      return true;
    },

    async saveMcpStash(input) {
      const now = new Date().toISOString();
      const stashId = input.stashId ?? `stash_${crypto.randomUUID().slice(0, 12)}`;
      const existing = mcpStashes.get(stashId);
      const record: McpStashRecord = {
        stashId,
        workspaceId: input.workspaceId,
        actorId: input.actorId,
        sessionId: input.sessionId ?? null,
        toolName: input.toolName,
        contentType: input.contentType ?? 'application/json',
        totalBytes: input.totalBytes ?? new TextEncoder().encode(input.payloadText).byteLength,
        payloadText: input.payloadText,
        expiresAt: input.expiresAt,
        createdAt: existing?.createdAt ?? input.createdAt ?? now,
      };
      mcpStashes.set(stashId, record);
      return { ...record };
    },

    async getMcpStash(stashId, workspaceId, options) {
      const existing = mcpStashes.get(stashId);
      if (!existing || existing.workspaceId !== workspaceId) return null;
      if (options?.actorId !== undefined && existing.actorId !== options.actorId) return null;
      const nowIso = options?.nowIso ?? new Date().toISOString();
      if (existing.expiresAt <= nowIso) return null;
      return { ...existing };
    },

    async getMcpLoopState(sessionKey) {
      const existing = mcpLoopStates.get(sessionKey);
      return existing ? { ...existing } : null;
    },

    async recordMcpOutcomes({ sessionKey, now, ttlMs, outcomes }) {
      const cutoff = new Date(now.getTime() - ttlMs).toISOString();
      const updatedAt = now.toISOString();
      return outcomes.map(({ fingerprint, ok }) => {
        const previous = mcpLoopStates.get(sessionKey);
        const consecutiveCount =
          previous &&
          previous.updatedAt > cutoff &&
          previous.lastFingerprint === fingerprint &&
          previous.lastOk === ok
            ? previous.consecutiveCount + 1
            : 1;
        mcpLoopStates.set(sessionKey, {
          sessionKey,
          lastFingerprint: fingerprint,
          lastOk: ok,
          consecutiveCount,
          updatedAt: previous && previous.updatedAt > updatedAt ? previous.updatedAt : updatedAt,
        });
        return consecutiveCount;
      });
    },

    async saveSessionDelegation(input) {
      const id = input.id ?? `del_${crypto.randomUUID().slice(0, 12)}`;
      const existing = sessionDelegations.get(id);
      const now = new Date().toISOString();
      const record: SessionDelegationRecord = {
        id,
        recurrence: input.recurrence ?? existing?.recurrence ?? 'one_time',
        termsHash: null,
        workspaceId: input.workspaceId,
        customerId: input.customerId,
        delegateLabel: input.delegateLabel,
        delegatePublicKey: input.delegatePublicKey,
        scopeKind: input.scopeKind,
        maxPerTxCents: input.maxPerTxCents,
        maxDailyCents: input.maxDailyCents,
        spentTodayCents:
          input.spentTodayCents !== undefined
            ? input.spentTodayCents
            : (existing?.spentTodayCents ?? 0),
        spentDayIso:
          input.spentDayIso !== undefined ? input.spentDayIso : (existing?.spentDayIso ?? null),
        allowedCorridors:
          input.allowedCorridors !== undefined
            ? cloneStringArray(input.allowedCorridors)
            : cloneStringArray(existing?.allowedCorridors ?? []),
        contextRuleId:
          input.contextRuleId !== undefined
            ? input.contextRuleId
            : (existing?.contextRuleId ?? null),
        status: input.status ?? existing?.status ?? 'staged',
        expiresAt: input.expiresAt,
        createdAt: existing?.createdAt ?? input.createdAt ?? now,
        updatedAt: input.updatedAt ?? now,
      };
      sessionDelegations.set(id, record);
      return cloneSessionDelegation(record);
    },

    async getSessionDelegation(id, nowIso) {
      const existing = sessionDelegations.get(id);
      if (!existing) return null;
      return cloneSessionDelegation({
        ...existing,
        spentTodayCents: effectiveSpentTodayCents(existing, nowIso),
      });
    },

    async listSessionDelegations(customerId, nowIso) {
      const matching = [...sessionDelegations.values()].filter(
        (item) => item.customerId === customerId
      );
      return sortItems(
        matching,
        (a, b) => compareAscii(b.createdAt, a.createdAt) || compareAscii(b.id, a.id)
      ).map((item) =>
        cloneSessionDelegation({
          ...item,
          spentTodayCents: effectiveSpentTodayCents(item, nowIso),
        })
      );
    },

    async updateSessionDelegation(id, patch) {
      const existing = sessionDelegations.get(id);
      if (
        !existing ||
        (patch.expectedStatus && patch.expectedStatus !== existing.status) ||
        (patch.expectedUpdatedAt && patch.expectedUpdatedAt !== existing.updatedAt)
      )
        return null;
      const termsHash = editedTerms(patch);
      const updated: SessionDelegationRecord = {
        ...existing,
        termsHash: termsHash === undefined ? existing.termsHash : termsHash,
        delegateLabel:
          patch.delegateLabel !== undefined ? patch.delegateLabel : existing.delegateLabel,
        scopeKind: patch.scopeKind !== undefined ? patch.scopeKind : existing.scopeKind,
        maxPerTxCents:
          patch.maxPerTxCents !== undefined ? patch.maxPerTxCents : existing.maxPerTxCents,
        maxDailyCents:
          patch.maxDailyCents !== undefined ? patch.maxDailyCents : existing.maxDailyCents,
        spentTodayCents:
          patch.spentTodayCents !== undefined ? patch.spentTodayCents : existing.spentTodayCents,
        spentDayIso: patch.spentDayIso !== undefined ? patch.spentDayIso : existing.spentDayIso,
        allowedCorridors:
          patch.allowedCorridors !== undefined
            ? cloneStringArray(patch.allowedCorridors)
            : existing.allowedCorridors,
        contextRuleId:
          patch.contextRuleId !== undefined ? patch.contextRuleId : existing.contextRuleId,
        status: patch.status !== undefined ? patch.status : existing.status,
        expiresAt: patch.expiresAt !== undefined ? patch.expiresAt : existing.expiresAt,
        updatedAt: patch.updatedAt ?? new Date().toISOString(),
      };
      sessionDelegations.set(id, updated);
      if (patch.status === 'revoked') {
        for (const session of walletApprovalSessions.values()) {
          if (
            session.customerId !== updated.customerId ||
            session.workspaceId !== updated.workspaceId ||
            session.consumedAt
          )
            continue;
          const metadata = session.prepared['actionMetadata'];
          const grant =
            session.sessionKind === 'session_delegation' &&
            metadata &&
            typeof metadata === 'object' &&
            'delegationId' in metadata &&
            metadata.delegationId === id;
          if (!grant && session.prepared['preparationId'] !== id) continue;
          const at = updated.updatedAt;
          walletApprovalSessions.set(session.intentId, {
            ...session,
            consumedAt: at,
            executionResult: { status: 'cancelled', code: 'DELEGATION_REVOKED', decidedAt: at },
          });
          const request = session.approvalId && approvals.get(session.approvalId);
          if (
            request &&
            request.workspaceId === updated.workspaceId &&
            request.createdByUserId === updated.customerId &&
            request.status === 'pending'
          ) {
            approvals.set(request.id, {
              ...request,
              status: 'cancelled',
              decidedByUserId: updated.customerId,
              decidedAt: at,
            });
          }
        }
      }
      return cloneSessionDelegation(updated);
    },

    async consumeSessionDelegationBudget(input) {
      if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) {
        return null;
      }
      const existing = sessionDelegations.get(input.id);
      if (!existing) return null;
      const nowIso = input.nowIso ?? new Date().toISOString();
      if (existing.termsHash || existing.status !== 'active' || existing.expiresAt <= nowIso) {
        return null;
      }
      if (input.amountCents > existing.maxPerTxCents) {
        return null;
      }
      const todayUtcIso = toUtcDayIso(nowIso);
      const currentSpent = effectiveSpentTodayCents(existing, nowIso);
      const nextSpent = currentSpent + input.amountCents;
      if (nextSpent > existing.maxDailyCents) {
        return null;
      }
      const updated: SessionDelegationRecord = {
        ...existing,
        spentTodayCents: nextSpent,
        spentDayIso: todayUtcIso,
        updatedAt: nowIso,
      };
      sessionDelegations.set(input.id, updated);
      return cloneSessionDelegation(updated);
    },

    async appendWhatsAppTurn(input) {
      const id = input.id ?? `wht_${crypto.randomUUID().slice(0, 12)}`;
      if (whatsappTurns.has(id)) {
        throw new Error(`UNIQUE constraint failed: whatsapp_turn_history.id (${id})`);
      }
      const record: WhatsAppTurnRecord = {
        id,
        workspaceId: input.workspaceId,
        channelThreadId: input.channelThreadId,
        role: input.role,
        content: input.content,
        metadata: cloneRecord(input.metadata ?? {}),
        createdAt: input.createdAt ?? new Date().toISOString(),
      };
      whatsappTurnSeq += 1;
      whatsappTurns.set(id, { record, seq: whatsappTurnSeq });
      return cloneWhatsAppTurn(record);
    },

    async listWhatsAppTurnHistory(workspaceId, channelThreadId, limit = 50) {
      const safeLimit = Math.max(0, Math.trunc(limit));
      if (safeLimit === 0) return [];
      const matching = [...whatsappTurns.values()].filter(
        ({ record }) =>
          record.workspaceId === workspaceId && record.channelThreadId === channelThreadId
      );
      const ordered = sortItems(
        matching,
        (a, b) => compareAscii(a.record.createdAt, b.record.createdAt) || a.seq - b.seq
      );
      return ordered.slice(-safeLimit).map(({ record }) => cloneWhatsAppTurn(record));
    },

    async createMerchantCharge(input) {
      const record = normalizeCreateMerchantChargeRecord(input);
      if (merchantCharges.has(record.id)) {
        throw new Error(`UNIQUE constraint failed: merchant_charges.id (${record.id})`);
      }
      if (
        record.paymentCode &&
        [...merchantCharges.values()].some(
          (c) =>
            c.paymentCode === record.paymentCode &&
            (c.status === 'open' || c.status === 'processing') &&
            (!c.paymentCodeExpiresAt || c.paymentCodeExpiresAt > record.createdAt)
        )
      )
        throw new Error('MERCHANT_CODE_IN_USE');
      merchantCharges.set(record.id, record);
      return cloneMerchantCharge(record);
    },

    async getMerchantCharge(id) {
      const existing = merchantCharges.get(id);
      return existing ? cloneMerchantCharge(existing) : null;
    },

    async getLatestMerchantChargeByCode(paymentCode) {
      const charges = [...merchantCharges.values()].filter(
        (item) => item.paymentCode === paymentCode
      );
      const [latest] = sortItems(
        charges,
        (a, b) => compareAscii(b.createdAt, a.createdAt) || compareAscii(b.id, a.id)
      );
      return latest ? cloneMerchantCharge(latest) : null;
    },

    async getActiveMerchantChargeByCode(paymentCode, nowIso) {
      const trimmed = paymentCode.trim();
      if (!/^\d{6}$/.test(trimmed)) return null;
      const effectiveNow = nowIso ?? new Date().toISOString();
      const matching = [...merchantCharges.values()].filter(
        (item) =>
          item.paymentCode === trimmed &&
          item.status === 'open' &&
          (item.paymentCodeExpiresAt === null || item.paymentCodeExpiresAt > effectiveNow)
      );
      if (matching.length === 0) return null;
      const ordered = sortItems(
        matching,
        (a, b) => compareAscii(b.createdAt, a.createdAt) || compareAscii(b.id, a.id)
      );
      return cloneMerchantCharge(ordered[0]!);
    },

    async listMerchantCharges(workspaceId, filters) {
      if (filters?.status !== undefined && !isMerchantChargeStatus(filters.status)) {
        return [];
      }
      if (filters?.limit !== undefined && Math.max(0, Math.trunc(filters.limit)) === 0) {
        return [];
      }
      const search = filters?.search?.toLowerCase();
      const matching = [...merchantCharges.values()].filter((item) => {
        if (item.workspaceId !== workspaceId) return false;
        if (
          filters?.merchantCustomerId !== undefined &&
          item.merchantCustomerId !== filters.merchantCustomerId
        )
          return false;
        if (filters?.after) {
          const { createdAt, id } = filters.after;
          if (item.createdAt > createdAt || (item.createdAt === createdAt && item.id >= id))
            return false;
        }
        if (filters?.mode && item.mode !== filters.mode) return false;
        if (
          search &&
          !item.concept.toLowerCase().includes(search) &&
          !item.id.toLowerCase().includes(search)
        )
          return false;
        if (filters?.branchId !== undefined && item.branchId !== filters.branchId) return false;
        if (filters?.registerId !== undefined && item.registerId !== filters.registerId) {
          return false;
        }
        if (filters?.status !== undefined && item.status !== filters.status) return false;
        const within = (at: string | null) =>
          at !== null &&
          (!filters?.fromIso || at >= filters.fromIso) &&
          (!filters?.toIso || at <= filters.toIso);
        return (
          within(item.createdAt) ||
          Boolean(
            filters?.includeSettlementDates && (within(item.paidAt) || within(item.refundedAt))
          )
        );
      });
      const ordered = sortItems(
        matching,
        (a, b) => compareAscii(b.createdAt, a.createdAt) || compareAscii(b.id, a.id)
      );
      const sliced =
        filters?.limit !== undefined
          ? ordered.slice(0, Math.max(0, Math.trunc(filters.limit)))
          : ordered;
      return sliced.map(cloneMerchantCharge);
    },

    async merchantSales(workspaceId, filters = {}) {
      const totals = new Map<
        string,
        {
          currency: string;
          salesCount: number;
          refundCount: number;
          grossCents: number;
          refundCents: number;
        }
      >();
      for (const charge of merchantCharges.values()) {
        if (
          charge.workspaceId !== workspaceId ||
          (filters.merchantCustomerId !== undefined &&
            charge.merchantCustomerId !== filters.merchantCustomerId) ||
          (filters.branchId !== undefined && charge.branchId !== filters.branchId) ||
          (filters.registerId !== undefined && charge.registerId !== filters.registerId)
        )
          continue;
        const { currency, paidAmountCents } = charge;
        const { sale, refund } = merchantActivity(charge, filters);
        if (paidAmountCents === null || (!sale && !refund)) continue;
        const row = totals.get(currency) ?? {
          currency,
          salesCount: 0,
          refundCount: 0,
          grossCents: 0,
          refundCents: 0,
        };
        if (sale) {
          row.salesCount++;
          row.grossCents += paidAmountCents;
        }
        if (refund) {
          row.refundCount++;
          row.refundCents += paidAmountCents;
        }
        totals.set(currency, row);
      }
      return sortItems([...totals.values()], (a, b) => compareAscii(a.currency, b.currency)).map(
        merchantSalesTotal
      );
    },

    async getMerchantChargeByTransaction(txHash) {
      const existing = merchantByHash(txHash);
      return existing ? cloneMerchantCharge(existing) : null;
    },

    async hasPendingMerchantTransfer(network, sender, recipient) {
      return [...merchantCharges.values()].some(
        (charge) =>
          charge.metadata['network'] === network &&
          ((charge.metadata['destination'] === recipient && charge.status === 'open') ||
            (charge.metadata['destination'] === sender &&
              charge.status === 'refund_pending' &&
              !charge.refundTxHash &&
              charge.payerAddress === recipient))
      );
    },

    async transitionMerchantReceipt(input) {
      const charge = merchantCharges.get(input.id);
      const updated = charge ? merchantReceiptTransition(charge, input) : null;
      if (!updated) return null;
      merchantCharges.set(input.id, updated);
      return cloneMerchantCharge(updated);
    },

    async payMerchantChargeAtomic(input) {
      const existing = merchantCharges.get(input.id);
      if (!existing) return { ok: false, reason: 'not_found' };
      const reason = merchantPaymentFailure(existing, input);
      if (reason) return { ok: false, reason };
      if (
        merchantByHash(input.txHash) ||
        (!existing.fixedAmount &&
          input.observation?.intentId &&
          [...merchantCharges.values()].some(
            (row) =>
              row.parentStaticChargeId === existing.id &&
              row.metadata.paymentReceipt?.intentId === input.observation?.intentId
          ))
      )
        return { ok: false, reason: 'already_used' };
      const receipt: MerchantChargeRecord = {
        ...existing,
        ...(!existing.fixedAmount
          ? {
              id: newMerchantChargeId(),
              parentStaticChargeId: existing.id,
              createdAt: input.nowIso,
            }
          : {}),
        status: 'paid',
        paidAmountCents: input.paidAmountCents,
        payerCustomerId: input.payerCustomerId ?? null,
        payerAddress: input.payerAddress ?? null,
        txHash: input.txHash.toLowerCase(),
        settlementDayIso: toUtcDayIso(input.nowIso),
        metadata: input.observation
          ? { ...existing.metadata, paymentReceipt: { ...input.observation } }
          : cloneRecord(existing.metadata),
        updatedAt: input.nowIso,
        paidAt: input.nowIso,
      };
      merchantCharges.set(receipt.id, receipt);
      return { ok: true, charge: cloneMerchantCharge(receipt) };
    },

    async cancelMerchantChargeAtomic(id, nowIso) {
      const existing = merchantCharges.get(id);
      if (!existing || existing.status !== 'open') {
        return null;
      }
      const updated: MerchantChargeRecord = {
        ...existing,
        status: 'cancelled',
        cancelledAt: nowIso,
        updatedAt: nowIso,
      };
      merchantCharges.set(id, updated);
      return cloneMerchantCharge(updated);
    },

    async markMerchantChargeRefundPending(id, refundApprovalId, nowIso, previousApprovalId = null) {
      const existing = merchantCharges.get(id);
      const approval = approvals.get(refundApprovalId);
      if (
        !existing ||
        existing.refundApprovalId !== previousApprovalId ||
        existing.status !== (previousApprovalId ? 'refund_pending' : 'paid') ||
        existing.refundTxHash ||
        existing.metadata.refundReceipt ||
        existing.metadata.paymentReceipt?.removedAt ||
        approval?.status !== 'pending' ||
        approval.expiresAt <= nowIso ||
        approval.createdByUserId !== existing.merchantCustomerId ||
        !matchesMerchantRefund(approval, { ...existing, refundApprovalId: null })
      )
        return null;
      if (previousApprovalId) {
        const prior = approvals.get(previousApprovalId);
        if (
          prior?.status !== 'pending' ||
          prior.expiresAt > nowIso ||
          !matchesMerchantRefund(prior, existing)
        )
          return null;
        for (const session of walletApprovalSessions.values()) {
          if (
            session.approvalId === previousApprovalId &&
            (session.consumedAt || session.executionResult || session.expiresAt > nowIso)
          )
            return null;
        }
        approvals.set(previousApprovalId, {
          ...prior,
          status: 'cancelled',
          decidedAt: nowIso,
          decidedByUserId: existing.merchantCustomerId,
        });
      }
      const updated: MerchantChargeRecord = {
        ...existing,
        status: 'refund_pending',
        refundApprovalId,
        updatedAt: nowIso,
      };
      merchantCharges.set(id, updated);
      return cloneMerchantCharge(updated);
    },

    async completeMerchantChargeRefund(id, refundTxHash, nowIso, observation) {
      const existing = merchantCharges.get(id);
      const approval = existing?.refundApprovalId ? approvals.get(existing.refundApprovalId) : null;
      if (
        !existing ||
        !refundTxHash.trim() ||
        approval?.status !== 'approved' ||
        !matchesMerchantRefund(approval, existing) ||
        existing.status !== 'refund_pending' ||
        !existing.refundApprovalId ||
        existing.refundTxHash ||
        merchantByHash(refundTxHash) ||
        existing.metadata.refundReceipt?.intentId !== observation?.intentId
      ) {
        return null;
      }
      const updated: MerchantChargeRecord = {
        ...existing,
        status: 'refunded',
        metadata: observation
          ? { ...existing.metadata, refundReceipt: { ...observation } }
          : existing.metadata,
        refundTxHash: refundTxHash.toLowerCase(),
        refundedAt: nowIso,
        updatedAt: nowIso,
      };
      merchantCharges.set(id, updated);
      return cloneMerchantCharge(updated);
    },

    async upsertMerchantWebhook(input) {
      const id = input.id ?? `mwh_${crypto.randomUUID().slice(0, 12)}`;
      const existing = merchantWebhooks.get(id);
      if (
        existing &&
        (existing.workspaceId !== input.workspaceId || existing.merchantCustomerId !== null)
      )
        throw new Error('MERCHANT_WEBHOOK_CONFLICT');
      const now = new Date().toISOString();
      const record: MerchantWebhookRecord = {
        merchantCustomerId: null,
        revision: (existing?.revision ?? 0) + 1,
        revokedAt: null,
        id,
        workspaceId: input.workspaceId,
        url: input.url,
        signingSecret: input.signingSecret,
        events:
          input.events !== undefined
            ? cloneStringArray(input.events)
            : existing
              ? cloneStringArray(existing.events)
              : [...DEFAULT_MERCHANT_EVENTS],
        notifyWhatsappPhone:
          input.notifyWhatsappPhone !== undefined
            ? input.notifyWhatsappPhone
            : (existing?.notifyWhatsappPhone ?? null),
        notifyEmail:
          input.notifyEmail !== undefined ? input.notifyEmail : (existing?.notifyEmail ?? null),
        active: input.active !== undefined ? input.active : (existing?.active ?? true),
        createdAt: existing?.createdAt ?? input.createdAt ?? now,
        updatedAt: input.updatedAt ?? now,
      };
      merchantWebhooks.set(id, record);
      return cloneMerchantWebhook(record);
    },

    async listMerchantWebhooks(workspaceId) {
      const matching = [...merchantWebhooks.values()].filter(
        (item) => item.workspaceId === workspaceId
      );
      return sortItems(
        matching,
        (a, b) => compareAscii(b.createdAt, a.createdAt) || compareAscii(b.id, a.id)
      ).map(cloneMerchantWebhook);
    },

    async upsertMerchantReportSchedule(input) {
      const id = input.id ?? `mrs_${crypto.randomUUID().slice(0, 12)}`;
      const existing = merchantReportSchedules.get(id);
      const now = new Date().toISOString();
      const record: MerchantReportScheduleRecord = {
        id,
        workspaceId: input.workspaceId,
        branchId: input.branchId !== undefined ? input.branchId : (existing?.branchId ?? null),
        cadence: input.cadence,
        deliveryChannel: input.deliveryChannel,
        destination: input.destination,
        active: input.active !== undefined ? input.active : (existing?.active ?? true),
        lastSentAt:
          input.lastSentAt !== undefined ? input.lastSentAt : (existing?.lastSentAt ?? null),
        createdAt: existing?.createdAt ?? input.createdAt ?? now,
        updatedAt: input.updatedAt ?? now,
      };
      merchantReportSchedules.set(id, record);
      return cloneMerchantReportSchedule(record);
    },

    async listMerchantReportSchedules(workspaceId) {
      const matching = [...merchantReportSchedules.values()].filter(
        (item) => item.workspaceId === workspaceId
      );
      return sortItems(
        matching,
        (a, b) => compareAscii(b.createdAt, a.createdAt) || compareAscii(b.id, a.id)
      ).map(cloneMerchantReportSchedule);
    },

    async stageWalletInclusion(input) {
      const loc = normalizeCashflowLocation(input);
      if (!loc.blockHash) throw new Error('BLOCK_HASH_REQUIRED');
      const key = JSON.stringify([loc.network, loc.txHash, loc.logIndex, loc.blockHash]);
      if (!inclusions.has(key))
        inclusions.set(key, {
          ...loc,
          blockHash: loc.blockHash,
          position: inclusions.size + 1,
          pending: { ...input },
        });
      return inclusionsFor(loc);
    },

    async listWalletInclusions(input) {
      return inclusionsFor(input);
    },

    async completeWalletInclusions(positions) {
      if (!positions.length) return;
      const finished = new Set(positions);
      for (const [key, row] of inclusions) {
        if (finished.has(row.position)) inclusions.set(key, { ...row, pending: null });
      }
    },

    async upsertWalletCashflowEvent(input) {
      const event = {
        ...normalizeWalletCashflowEventInput(input),
        reorgedAt: blockingRemoval(input),
      };
      const key = (index: number) =>
        walletCashflowEventKey(
          event.customerId,
          event.network,
          event.txHash,
          index,
          event.direction
        );
      const find = (index: number) => {
        const id = walletCashflowIdByEventKey.get(key(index));
        return id ? walletCashflowEvents.get(id) : undefined;
      };
      let existing = find(event.logIndex);
      if (event.logIndex === -1) {
        const candidates = [...walletCashflowEvents.values()].filter(
          (row) =>
            row.customerId === event.customerId &&
            row.network === event.network &&
            row.txHash === event.txHash &&
            row.direction === event.direction &&
            matchesCashflowLeg(row, event)
        );
        const priority = (row: WalletCashflowEventRecord) =>
          (event.referenceId && row.referenceId === event.referenceId ? 4 : 0) +
          (row.reorgedAt === null ? 2 : 0) +
          (row.logIndex >= 0 ? 1 : 0);
        existing =
          sortItems(
            candidates,
            (a, b) => priority(b) - priority(a) || a.logIndex - b.logIndex
          )[0] ?? existing;
      } else if (!existing) {
        const direct = find(-1);
        if (direct && matchesCashflowLeg(direct, event)) existing = direct;
      }

      if (!existing && walletCashflowEvents.has(event.id)) {
        throw new Error('Conflicting wallet cashflow identity');
      }
      const receipt =
        event.logIndex === -1 ? chainReceipts.get(event.network + ':' + event.txHash) : null;
      const replacement =
        receipt?.status === 'confirmed' &&
        receipt.blockOrLedger === event.blockOrLedger &&
        receipt.blockHash === event.blockHash &&
        Boolean(
          existing &&
          (existing.reorgedAt ||
            existing.blockOrLedger !== event.blockOrLedger ||
            existing.blockHash !== event.blockHash)
        );
      const record = existing ? mergeCashflowLeg(existing, event, replacement) : event;
      if (existing && existing.logIndex !== record.logIndex) {
        walletCashflowIdByEventKey.delete(key(existing.logIndex));
      }
      walletCashflowEvents.set(record.id, record);
      walletCashflowIdByEventKey.set(key(record.logIndex), record.id);
      return { record: cloneWalletCashflowEvent(record), created: !existing };
    },

    async tombstoneWalletCashflowEvents(input) {
      const loc = normalizeCashflowLocation(input);
      const key = JSON.stringify([loc.network, loc.txHash, loc.logIndex, loc.blockHash]);
      const previous = removals.get(key);
      if (loc.blockOrLedger === null && previous) return 0;
      let height = loc.blockOrLedger;
      let count = 0;
      for (const [id, record] of walletCashflowEvents.entries()) {
        if (!matchesLocation(record, loc)) continue;
        if (loc.blockOrLedger !== null && (record.blockOrLedger ?? -1) > loc.blockOrLedger)
          continue;
        if (loc.blockHash && record.blockHash && loc.blockHash !== record.blockHash) continue;
        if (loc.blockOrLedger === null && (record.blockOrLedger ?? -1) > (height ?? -1)) {
          height = record.blockOrLedger;
        }
        if (record.reorgedAt !== null) continue;
        walletCashflowEvents.set(id, {
          ...record,
          reorgedAt: input.reorgedAtIso,
          updatedAt: input.reorgedAtIso,
        });
        count += 1;
      }
      if (!previous || (height ?? -1) > (previous.blockOrLedger ?? -1)) {
        removals.set(key, { ...loc, blockOrLedger: height, reorgedAt: input.reorgedAtIso });
      }
      return count;
    },

    async listWalletCashflowOwners(input) {
      const loc = normalizeCashflowLocation(input);
      const owners = new Set<string>();
      for (const record of walletCashflowEvents.values()) {
        if (matchesLocation(record, loc)) owners.add(record.customerId);
      }
      return sortItems([...owners], compareAscii);
    },

    async isWalletCashflowRemoved(input) {
      return blockingRemoval(input) !== null;
    },

    async listWalletCashflowByTransaction(input) {
      const txHash = input.txHash.trim().toLowerCase();
      const rows = [...walletCashflowEvents.values()].filter(
        (row) =>
          input.network === row.network &&
          txHash === row.txHash &&
          (input.logIndex == null || input.logIndex === row.logIndex) &&
          (input.customerId === undefined || input.customerId === row.customerId) &&
          (input.workspaceId === undefined || input.workspaceId === row.workspaceId) &&
          (input.includeReorged || row.reorgedAt === null)
      );
      return sortItems(rows, (a, b) => a.logIndex - b.logIndex || compareAscii(a.id, b.id)).map(
        cloneWalletCashflowEvent
      );
    },

    /** Tables exist only in the database, where phones can meet. */
    async listSplitsOfRequests() {
      return [];
    },

    async listWalletHistory({ customerId, workspaceId, phone, sources, ids, after, limit }) {
      const mine = (row: { customerId: string; workspaceId: string }) =>
        row.customerId === customerId && row.workspaceId === workspaceId;
      const myLink = (link: ClaimablePaymentLinkRecord | undefined) =>
        !!link &&
        ((link.senderCustomerId === customerId && link.workspaceId === workspaceId) ||
          link.claimedByCustomerId === customerId ||
          (phone !== null &&
            link.kind === 'payment_request' &&
            [phone, '+' + phone].includes(link.recipientHint ?? '')));
      const field = (record: unknown, key: string) =>
        (record as Record<string, unknown> | null | undefined)?.[key];
      const same = (value: unknown, txHash: string) =>
        typeof value === 'string' && value.toLowerCase() === txHash;
      const name = (id: string | null) => (id && customerWallets.get(id)?.displayName) || null;
      const outcome = (hash: string | null) => {
        const txHash = hash?.toLowerCase() ?? '';
        const settlement = [...remittanceSettlements.values()].find((row) =>
          same(row.walletTxHash, txHash)
        );
        const deposit = [...inboundDeposits.values()].find(
          (row) => row.customerId === customerId && row.txHash === txHash
        );
        return {
          sent: walletApprovalSessions.get(String(settlement?.metadata['intentId'])),
          settlement: settlement
            ? {
                customerId: settlement.customerId,
                status: settlement.status,
                referenceCode: settlement.referenceCode,
              }
            : null,
          deposit: {
            whatsappStatus: deposit?.whatsappStatus ?? null,
            notifiedAt: deposit?.notifiedAt ?? null,
          },
        };
      };
      const conversionOf = (intentId: string) =>
        fxConversions.get(fxConversionIdByIdempotencyKey.get('conv_' + intentId) ?? '');

      const approvals = [...walletApprovalSessions.values()].filter(
        (row) => mine(row) && PAYMENT_APPROVALS.includes(row.sessionKind)
      );
      const isOwned = (row: WalletCashflowEventRecord) =>
        [...walletApprovalSessions.values()].some(
          ({ customerId: owner, sessionKind, executionResult: result }) =>
            owner === customerId &&
            sessionKind !== 'treasury_transfer' &&
            result?.['network'] === row.network &&
            same(result['txHash'], row.txHash)
        ) ||
        [...claimablePaymentLinks.values()].some(
          (link) =>
            myLink(link) &&
            (link.id === row.referenceId ||
              same(link.txHash, row.txHash) ||
              same(link.claimTxHash, row.txHash))
        ) ||
        [...anchorSessions.values()].some(
          (cash) =>
            cash.customerId === customerId &&
            (cash.id === row.referenceId ||
              (cash.network === row.network && cash.stellarTxHash === row.txHash))
        ) ||
        (row.direction === 'inflow' &&
          [...merchantCharges.values()].some(
            (charge) =>
              charge.merchantCustomerId === customerId &&
              (charge.id === row.referenceId || same(charge.txHash, row.txHash))
          )) ||
        approvals.some(({ intentId }) => {
          const conversion = conversionOf(intentId);
          return (
            !!conversion &&
            (conversion.conversionId === row.referenceId ||
              ['sourceTxHash', 'sourceBurnTxHash', 'destinationMintTxHash', 'fxTxHash'].some(
                (leg) => same(conversion.payload[leg], row.txHash)
              ))
          );
        });

      const rows: WalletHistoryRow[] = [
        ...approvals.map((row) => ({
          source: 'approval' as const,
          id: 'approval:' + row.intentId,
          atMs: Date.parse(row.consumedAt ?? row.createdAt),
          covered: [
            field(field(row.executionResult, 'claimableLink'), 'id'),
            field(field(row.prepared, 'actionMetadata'), 'requestId'),
          ].some((id) => typeof id === 'string' && myLink(claimablePaymentLinks.get(id))),
          approval: row,
          conversionStatus: (conversionOf(row.intentId)?.payload['status'] as string) ?? null,
          payerName: name(
            merchantCharges.get(
              String(field(field(row.prepared, 'actionMetadata'), 'merchantRefundChargeId'))
            )?.payerCustomerId ?? null
          ),
        })),
        ...[...claimablePaymentLinks.values()].filter(myLink).map((row) => {
          const { sent, settlement, deposit } = outcome(row.claimTxHash);
          return {
            source: 'link' as const,
            id: 'link:' + row.id,
            atMs: Date.parse(
              row.status === 'claimed' || row.status === 'returned' ? row.updatedAt : row.createdAt
            ),
            covered: false,
            link: row,
            ownerName: name(row.senderCustomerId),
            payerName: name(row.claimedByCustomerId),
            receipt: sent?.executionResult?.['whatsappReceipt'] ?? null,
            settlement,
            deposit,
          };
        }),
        ...[...merchantCharges.values()]
          .filter(
            (row) =>
              mine({ customerId: row.merchantCustomerId, workspaceId: row.workspaceId }) &&
              !(row.mode === 'static_qr' && row.parentStaticChargeId === null)
          )
          .map((row) => ({
            source: 'sale' as const,
            id: 'sale:' + row.id,
            atMs: Date.parse(row.paidAt ?? row.createdAt),
            covered: false,
            charge: row,
            payerName: name(row.payerCustomerId),
          })),
        ...[...anchorSessions.values()].filter(mine).map((row) => ({
          source: 'cash' as const,
          id: 'cash:' + row.id,
          atMs: Date.parse(row.settlement.confirmedAt ?? row.createdAt),
          covered: false,
          cash: row,
        })),
        ...[...walletCashflowEvents.values()].filter(mine).map((row) => {
          const { sent, settlement, deposit } = outcome(row.txHash);
          const terms = field(sent?.prepared, 'actionMetadata');
          const shop = merchantCharges.get(row.referenceId ?? '')?.merchantCustomerId;
          return {
            source: 'movement' as const,
            id: 'movement:' + row.id,
            atMs: row.occurredAtMs,
            covered: isOwned(row),
            movement: row,
            note: (field(terms, 'note') as string | undefined) ?? null,
            nearby: field(terms, 'nearbyCustomerId') !== undefined,
            shop: shop === undefined ? null : { customerId: shop, name: name(shop) },
            settlement,
            deposit,
          };
        }),
      ];
      return structuredClone(
        rows
          .filter(
            (row) =>
              (!sources || sources.includes(row.source)) &&
              (!ids || ids.includes(row.id)) &&
              (!after || newestFirst(row, after) > 0)
          )
          .sort(newestFirst)
          .slice(0, limit)
      );
    },

    async listWalletCashflowEvents(input) {
      const safeLimit = clampWalletCashflowListLimit(input.limit);
      if (safeLimit === 0) return [];
      const compare = (
        a: WalletCashflowEventRecord,
        b: Pick<WalletCashflowEventRecord, 'occurredAtMs' | 'id'>
      ) =>
        (input.order === 'desc' ? -1 : 1) *
        (a.occurredAtMs - b.occurredAtMs || compareAscii(a.id, b.id));
      const matching = [...walletCashflowEvents.values()].filter((item) => {
        if (item.customerId !== input.customerId) return false;
        if (input.workspaceId !== undefined && item.workspaceId !== input.workspaceId) return false;
        if (
          input.displayDirection &&
          (item.direction !== input.displayDirection ||
            (item.kind === 'swap_neutral' && item.provenance === 'claimable_link'))
        )
          return false;
        if (input.after && compare(item, input.after) <= 0) return false;
        if (item.occurredAtMs < input.fromMs || item.occurredAtMs > input.toMs) return false;
        if (input.includeReorged !== true && item.reorgedAt !== null) return false;
        return true;
      });
      const ordered = sortItems(matching, compare);
      return ordered.slice(0, safeLimit).map(cloneWalletCashflowEvent);
    },

    async getTreasuryPolicy(workspaceId) {
      const existing = treasuryPolicies.get(workspaceId);
      return existing ? cloneTreasuryPolicy(existing) : null;
    },

    async upsertTreasuryPolicy(input) {
      validateUpsertTreasuryPolicyInput(input);
      const existing = treasuryPolicies.get(input.workspaceId);
      if ((existing?.policyVersion ?? 0) !== input.expectedPolicyVersion) return null;
      const now = new Date().toISOString();
      const approval = input.pendingApproval && approvals.get(input.pendingApproval.id);
      if (
        input.pendingApproval &&
        (!approval ||
          approval.actionType !== 'wallet.update_treasury_policy' ||
          approval.status !== 'pending' ||
          approval.workspaceId !== input.workspaceId ||
          approval.createdByUserId !== input.updatedByUserId ||
          approval.expiresAt <= (input.updatedAt ?? now) ||
          approval.payload['currentPolicyVersion'] !== input.expectedPolicyVersion ||
          JSON.stringify(approval.payload) !== JSON.stringify(input.pendingApproval.payload))
      )
        return null;
      const record: TreasuryPolicyStoreRecord = {
        workspaceId: input.workspaceId,
        customerId: input.customerId,
        policyVersion: existing ? existing.policyVersion + 1 : 1,
        enabled: input.enabled !== undefined ? input.enabled : (existing?.enabled ?? true),
        killSwitchEngaged:
          input.killSwitchEngaged !== undefined
            ? input.killSwitchEngaged
            : (existing?.killSwitchEngaged ?? false),
        environment:
          input.environment !== undefined
            ? input.environment
            : (existing?.environment ?? 'testnet'),
        allowedRails:
          input.allowedRails !== undefined
            ? [...input.allowedRails]
            : existing
              ? [...existing.allowedRails]
              : ['cctp'],
        allowedChains:
          input.allowedChains !== undefined
            ? cloneStringArray(input.allowedChains)
            : existing
              ? cloneStringArray(existing.allowedChains)
              : [],
        allowedAssets:
          input.allowedAssets !== undefined
            ? cloneStringArray(input.allowedAssets)
            : existing
              ? cloneStringArray(existing.allowedAssets)
              : ['USDC'],
        allowedDestinations:
          input.allowedDestinations !== undefined
            ? cloneStringArray(input.allowedDestinations)
            : existing
              ? cloneStringArray(existing.allowedDestinations)
              : [],
        requireOwnTreasuryDestination:
          input.requireOwnTreasuryDestination !== undefined
            ? input.requireOwnTreasuryDestination
            : (existing?.requireOwnTreasuryDestination ?? true),
        maxSingleTransferUsdCents: input.maxSingleTransferUsdCents,
        maxDailyVolumeUsdCents: input.maxDailyVolumeUsdCents,
        dailySpentUsdCents:
          input.dailySpentUsdCents !== undefined
            ? input.dailySpentUsdCents
            : (existing?.dailySpentUsdCents ?? 0),
        spentDayUtcIso:
          input.spentDayUtcIso !== undefined
            ? input.spentDayUtcIso
            : (existing?.spentDayUtcIso ?? null),
        maxWeeklyVolumeUsdCents: input.maxWeeklyVolumeUsdCents,
        weeklySpentUsdCents:
          input.weeklySpentUsdCents !== undefined
            ? input.weeklySpentUsdCents
            : (existing?.weeklySpentUsdCents ?? 0),
        spentWeekUtcIso:
          input.spentWeekUtcIso !== undefined
            ? input.spentWeekUtcIso
            : (existing?.spentWeekUtcIso ?? null),
        requirePasskeyAboveUsdCents:
          input.requirePasskeyAboveUsdCents !== undefined
            ? input.requirePasskeyAboveUsdCents
            : (existing?.requirePasskeyAboveUsdCents ?? 0),
        maxSlippageBps:
          input.maxSlippageBps !== undefined
            ? input.maxSlippageBps
            : (existing?.maxSlippageBps ?? 50),
        maxBridgeFeeUsdCents:
          input.maxBridgeFeeUsdCents !== undefined
            ? input.maxBridgeFeeUsdCents
            : (existing?.maxBridgeFeeUsdCents ?? 500),
        maxNativeGasStroops:
          input.maxNativeGasStroops !== undefined
            ? input.maxNativeGasStroops
            : (existing?.maxNativeGasStroops ?? '50000000'),
        minLayerzeroDvnCount:
          input.minLayerzeroDvnCount !== undefined
            ? input.minLayerzeroDvnCount
            : (existing?.minLayerzeroDvnCount ?? 2),
        requiredLayerzeroDvns:
          input.requiredLayerzeroDvns !== undefined
            ? cloneStringArray(input.requiredLayerzeroDvns)
            : existing
              ? cloneStringArray(existing.requiredLayerzeroDvns)
              : [],
        allowedAxelarItsTokenIds:
          input.allowedAxelarItsTokenIds !== undefined
            ? cloneStringArray(input.allowedAxelarItsTokenIds)
            : existing
              ? cloneStringArray(existing.allowedAxelarItsTokenIds)
              : [],
        cooldownSeconds:
          input.cooldownSeconds !== undefined
            ? input.cooldownSeconds
            : (existing?.cooldownSeconds ?? 0),
        lastExecutedAt:
          input.lastExecutedAt !== undefined
            ? input.lastExecutedAt
            : (existing?.lastExecutedAt ?? null),
        updatedByUserId: input.updatedByUserId,
        updatedByApprovalId: approval?.id ?? input.updatedByApprovalId ?? null,
        createdAt: existing?.createdAt ?? input.createdAt ?? now,
        updatedAt: input.updatedAt ?? now,
      };
      treasuryPolicies.set(record.workspaceId, record);
      if (approval) {
        approvals.set(approval.id, {
          ...approval,
          status: 'approved',
          decidedByUserId: input.updatedByUserId,
          decidedAt: record.updatedAt,
        });
      }
      return cloneTreasuryPolicy(record);
    },

    async engageTreasuryKillSwitch({ workspaceId, actorId, environment, nowIso }) {
      const existing = treasuryPolicies.get(workspaceId);
      const frozen = await store.upsertTreasuryPolicy({
        workspaceId,
        expectedPolicyVersion: existing?.policyVersion ?? 0,
        customerId: existing?.customerId ?? actorId,
        ...(existing ? {} : { enabled: false, environment, allowedRails: [], allowedAssets: [] }),
        killSwitchEngaged: true,
        maxSingleTransferUsdCents: existing?.maxSingleTransferUsdCents ?? 0,
        maxDailyVolumeUsdCents: existing?.maxDailyVolumeUsdCents ?? 0,
        maxWeeklyVolumeUsdCents: existing?.maxWeeklyVolumeUsdCents ?? 0,
        updatedByUserId: actorId,
        updatedByApprovalId: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      return frozen!;
    },

    async isTreasurySourceLinked(address) {
      return isTreasurySourceLinked(address);
    },

    async consumeTreasuryPolicyBudget(input) {
      const { submission } = input;
      if (!Number.isSafeInteger(input.amountUsdCents) || input.amountUsdCents <= 0) {
        return { ok: false, reason: 'limit_or_cooldown_exceeded' };
      }
      const transfer = treasuryTransfers.get(input.transferId);
      if (!transfer || transfer.workspaceId !== input.workspaceId) {
        return { ok: false, reason: 'transfer_not_found' };
      }
      const policy = treasuryPolicies.get(input.workspaceId);
      if (transfer.budgetConsumed) {
        if (!policy) {
          return { ok: false, reason: 'policy_not_found' };
        }
        return {
          ok: true,
          alreadyConsumedForTransfer: true,
          policy: cloneTreasuryPolicy(policy),
        };
      }
      if (transfer.status !== 'approved' || transfer.amountUsdCents !== input.amountUsdCents) {
        return { ok: false, reason: 'transfer_not_approved' };
      }
      if (!policy) {
        return { ok: false, reason: 'policy_not_found' };
      }
      if (
        !policy.enabled ||
        policy.killSwitchEngaged ||
        (submission &&
          (policy.policyVersion !== submission.policyVersion ||
            policy.customerId !== submission.customerId))
      ) {
        return { ok: false, reason: 'policy_disabled_or_killed' };
      }
      const nowIso = normalizeTreasuryNowIso(input.nowIso);
      if (
        submission &&
        (isTreasurySourceLinked(transfer.sourceAddress) ||
          transfer.customerId !== submission.customerId ||
          transfer.approvalId !== submission.approvalId ||
          transfer.tracking !== null ||
          transfer.sourceTxHash !== null ||
          transfer.quoteExpiresAt <= nowIso)
      ) {
        return { ok: false, reason: 'transfer_not_approved' };
      }
      const todayUtcIso = toUtcDayIso(nowIso);
      const weekUtcIso = toUtcIsoWeek(nowIso);
      const nextDailySpent =
        effectiveTreasuryDailySpentUsdCents(policy, nowIso) + input.amountUsdCents;
      const nextWeeklySpent =
        effectiveTreasuryWeeklySpentUsdCents(policy, nowIso) + input.amountUsdCents;
      if (
        input.amountUsdCents > policy.maxSingleTransferUsdCents ||
        nextDailySpent > policy.maxDailyVolumeUsdCents ||
        nextWeeklySpent > policy.maxWeeklyVolumeUsdCents ||
        !isTreasuryCooldownSatisfied(policy, nowIso)
      ) {
        return { ok: false, reason: 'limit_or_cooldown_exceeded' };
      }

      const updatedPolicy: TreasuryPolicyStoreRecord = {
        ...policy,
        dailySpentUsdCents: nextDailySpent,
        spentDayUtcIso: todayUtcIso,
        weeklySpentUsdCents: nextWeeklySpent,
        spentWeekUtcIso: weekUtcIso,
        lastExecutedAt: nowIso,
        updatedAt: nowIso,
      };
      const updatedTransfer: TreasuryTransferStoreRecord = {
        ...transfer,
        budgetConsumed: true,
        ...(submission ? { tracking: { termsHash: submission.termsHash } } : {}),
        budgetDayUtcIso: todayUtcIso,
        budgetWeekUtcIso: weekUtcIso,
        updatedAt: nowIso,
      };
      treasuryPolicies.set(policy.workspaceId, updatedPolicy);
      treasuryTransfers.set(transfer.transferId, updatedTransfer);
      return {
        ok: true,
        alreadyConsumedForTransfer: false,
        policy: cloneTreasuryPolicy(updatedPolicy),
      };
    },

    async releaseTreasuryPolicyBudgetPreBurn(input) {
      const transfer = treasuryTransfers.get(input.transferId);
      if (
        !transfer ||
        transfer.workspaceId !== input.workspaceId ||
        !transfer.budgetConsumed ||
        transfer.tracking !== null ||
        transfer.sourceTxHash !== null
      ) {
        return false;
      }
      const nowIso = normalizeTreasuryNowIso(input.nowIso);
      const refundAmount = transfer.amountUsdCents;
      const budgetDay = transfer.budgetDayUtcIso;
      const budgetWeek = transfer.budgetWeekUtcIso;

      treasuryTransfers.set(transfer.transferId, {
        ...transfer,
        budgetConsumed: false,
        budgetDayUtcIso: null,
        budgetWeekUtcIso: null,
        updatedAt: nowIso,
      });

      const policy = treasuryPolicies.get(input.workspaceId);
      if (policy) {
        treasuryPolicies.set(policy.workspaceId, {
          ...policy,
          dailySpentUsdCents:
            budgetDay !== null && policy.spentDayUtcIso === budgetDay
              ? Math.max(0, policy.dailySpentUsdCents - refundAmount)
              : policy.dailySpentUsdCents,
          weeklySpentUsdCents:
            budgetWeek !== null && policy.spentWeekUtcIso === budgetWeek
              ? Math.max(0, policy.weeklySpentUsdCents - refundAmount)
              : policy.weeklySpentUsdCents,
          updatedAt: nowIso,
        });
      }
      return true;
    },

    async saveTreasuryTransfer(input) {
      validateSaveTreasuryTransferInput(input);
      const transferId = input.transferId ?? `trf_${crypto.randomUUID().slice(0, 12)}`;
      const wsIdemKey = treasuryTransferWorkspaceIdempotencyKey(
        input.workspaceId,
        input.idempotencyKey
      );
      const existingOwner = treasuryTransferIdByWsIdempotency.get(wsIdemKey);
      if (existingOwner && existingOwner !== transferId) {
        throw new Error(
          'UNIQUE constraint failed: treasury_transfers.workspace_id, treasury_transfers.idempotency_key'
        );
      }
      const existing = treasuryTransfers.get(transferId);
      if (existing?.tracking?.['termsHash']) throw new Error('TREASURY_SUBMISSION_LOCKED');
      if (existing) {
        const oldWsIdemKey = treasuryTransferWorkspaceIdempotencyKey(
          existing.workspaceId,
          existing.idempotencyKey
        );
        if (oldWsIdemKey !== wsIdemKey) {
          treasuryTransferIdByWsIdempotency.delete(oldWsIdemKey);
        }
      }
      const now = new Date().toISOString();
      const budgetConsumed = existing?.budgetConsumed ? true : (input.budgetConsumed ?? false);
      const budgetDayUtcIso = existing?.budgetConsumed
        ? existing.budgetDayUtcIso
        : input.budgetDayUtcIso !== undefined
          ? input.budgetDayUtcIso
          : (existing?.budgetDayUtcIso ?? null);
      const budgetWeekUtcIso = existing?.budgetConsumed
        ? existing.budgetWeekUtcIso
        : input.budgetWeekUtcIso !== undefined
          ? input.budgetWeekUtcIso
          : (existing?.budgetWeekUtcIso ?? null);

      const record: TreasuryTransferStoreRecord = {
        transferId,
        workspaceId: input.workspaceId,
        customerId: input.customerId,
        idempotencyKey: input.idempotencyKey,
        rail: input.rail,
        status: input.status,
        sourceChain: input.sourceChain,
        destinationChain: input.destinationChain,
        asset: input.asset,
        sourceAddress: input.sourceAddress,
        destinationAddress: input.destinationAddress,
        isOwnTreasuryRebalance:
          input.isOwnTreasuryRebalance !== undefined
            ? input.isOwnTreasuryRebalance
            : (existing?.isOwnTreasuryRebalance ?? true),
        amountSourceMinor: input.amountSourceMinor,
        expectedDestinationMinor: input.expectedDestinationMinor,
        actualDestinationMinor:
          input.actualDestinationMinor !== undefined
            ? input.actualDestinationMinor
            : (existing?.actualDestinationMinor ?? null),
        amountUsdCents: input.amountUsdCents,
        bridgeFeeUsdCents:
          input.bridgeFeeUsdCents !== undefined
            ? input.bridgeFeeUsdCents
            : (existing?.bridgeFeeUsdCents ?? 0),
        nativeGasFeeMinor:
          input.nativeGasFeeMinor !== undefined
            ? input.nativeGasFeeMinor
            : (existing?.nativeGasFeeMinor ?? '0'),
        approvalId:
          input.approvalId !== undefined ? input.approvalId : (existing?.approvalId ?? null),
        approvalIntentId:
          input.approvalIntentId !== undefined
            ? input.approvalIntentId
            : (existing?.approvalIntentId ?? null),
        budgetConsumed,
        budgetDayUtcIso,
        budgetWeekUtcIso,
        sourceTxHash:
          input.sourceTxHash !== undefined ? input.sourceTxHash : (existing?.sourceTxHash ?? null),
        externalMessageId:
          input.externalMessageId !== undefined
            ? input.externalMessageId
            : (existing?.externalMessageId ?? null),
        destinationTxHash:
          input.destinationTxHash !== undefined
            ? input.destinationTxHash
            : (existing?.destinationTxHash ?? null),
        quote: cloneRecord(input.quote),
        preparedPayload: cloneRecord(input.preparedPayload),
        tracking:
          input.tracking !== undefined
            ? cloneNullableRecord(input.tracking)
            : existing
              ? cloneNullableRecord(existing.tracking)
              : null,
        history:
          input.history !== undefined
            ? cloneRecordArray(input.history)
            : existing
              ? cloneRecordArray(existing.history)
              : [],
        errorCode: input.errorCode !== undefined ? input.errorCode : (existing?.errorCode ?? null),
        errorMessage:
          input.errorMessage !== undefined ? input.errorMessage : (existing?.errorMessage ?? null),
        quoteExpiresAt: input.quoteExpiresAt,
        createdAt: existing?.createdAt ?? input.createdAt ?? now,
        updatedAt: input.updatedAt ?? now,
        completedAt:
          input.completedAt !== undefined ? input.completedAt : (existing?.completedAt ?? null),
      };
      treasuryTransfers.set(transferId, record);
      treasuryTransferIdByWsIdempotency.set(wsIdemKey, transferId);
      return cloneTreasuryTransfer(record);
    },

    async transitionTreasuryTransfer({ expected, next }) {
      const previous = treasuryTransfers.get(expected.transferId);
      if (
        !previous ||
        !previous.budgetConsumed ||
        !previous.tracking ||
        !next.tracking ||
        previous.workspaceId !== expected.workspaceId ||
        previous.status !== expected.status ||
        JSON.stringify(previous.tracking) !== JSON.stringify(expected.tracking) ||
        JSON.stringify(previous.history) !== JSON.stringify(expected.history)
      )
        return null;
      for (const item of treasuryTransfers.values()) {
        if (item.transferId === previous.transferId) continue;
        if (
          (next.sourceTxHash &&
            previous.sourceChain === item.sourceChain &&
            next.sourceTxHash === item.sourceTxHash) ||
          (next.destinationTxHash &&
            previous.destinationChain === item.destinationChain &&
            next.destinationTxHash === item.destinationTxHash)
        )
          return null;
      }
      const {
        tracking,
        history,
        status,
        sourceTxHash,
        destinationTxHash,
        externalMessageId,
        actualDestinationMinor,
        errorCode,
        updatedAt,
        completedAt,
      } = next;
      const updated = cloneTreasuryTransfer({
        ...previous,
        tracking,
        history,
        status,
        sourceTxHash,
        destinationTxHash,
        externalMessageId,
        actualDestinationMinor,
        errorCode,
        updatedAt,
        completedAt,
      });
      treasuryTransfers.set(previous.transferId, updated);
      return cloneTreasuryTransfer(updated);
    },

    async getTreasuryTransferByTransaction(network, txHash) {
      const hash = txHash.toLowerCase();
      const [row, ambiguous] = [...treasuryTransfers.values()].filter(
        (item) =>
          (item.sourceChain === network && item.sourceTxHash === hash) ||
          (item.destinationChain === network && item.destinationTxHash === hash)
      );
      return row && !ambiguous ? cloneTreasuryTransfer(row) : null;
    },

    async getTreasuryTransfer(transferId) {
      const existing = treasuryTransfers.get(transferId);
      return existing ? cloneTreasuryTransfer(existing) : null;
    },

    async getTreasuryTransferByIdempotencyKey(workspaceId, idempotencyKey) {
      const id = treasuryTransferIdByWsIdempotency.get(
        treasuryTransferWorkspaceIdempotencyKey(workspaceId, idempotencyKey)
      );
      if (!id) return null;
      const existing = treasuryTransfers.get(id);
      return existing ? cloneTreasuryTransfer(existing) : null;
    },

    async getTreasuryTransferByApprovalId(approvalId) {
      const matching = [...treasuryTransfers.values()].filter(
        (item) => item.approvalId === approvalId
      );
      if (matching.length === 0) return null;
      const ordered = sortItems(
        matching,
        (a, b) => compareAscii(b.createdAt, a.createdAt) || compareAscii(b.transferId, a.transferId)
      );
      return cloneTreasuryTransfer(ordered[0]!);
    },

    async listTreasuryTransfers(workspaceId, filter) {
      const safeLimit =
        filter?.limit !== undefined && Number.isFinite(filter.limit)
          ? Math.max(0, Math.trunc(filter.limit))
          : undefined;
      if (safeLimit === 0) return [];
      const matching = [...treasuryTransfers.values()].filter((item) => {
        if (item.workspaceId !== workspaceId) return false;
        if (filter?.status !== undefined && item.status !== filter.status) return false;
        if (filter?.rail !== undefined && item.rail !== filter.rail) return false;
        if (
          filter?.sourceTxHash !== undefined &&
          item.sourceTxHash?.toLowerCase() !== filter.sourceTxHash.toLowerCase()
        )
          return false;
        return true;
      });
      const ordered = sortItems(
        matching,
        (a, b) => compareAscii(b.createdAt, a.createdAt) || compareAscii(b.transferId, a.transferId)
      );
      const sliced = safeLimit !== undefined ? ordered.slice(0, safeLimit) : ordered;
      return sliced.map(cloneTreasuryTransfer);
    },
  };

  return store;
}
