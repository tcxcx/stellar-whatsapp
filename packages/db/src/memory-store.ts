import {
  cloneNullableRecord,
  cloneRecord,
  cloneRecordArray,
  cloneStringArray,
  constantTimeEqual,
  normalizeInboundDepositRecord,
} from './row-mappers';
import type { WorkspaceRole } from './schema';
import {
  type AnchorSessionRecord,
  type ApprovalIntentRecord,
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
  type FxConversionStoreRecord,
  type FxRateAlertRecord,
  type HarnessStore,
  type InboundDepositRecord,
  type McpLoopStateRecord,
  type McpStashRecord,
  type OpsItemRecord,
  type PendingApprovalRecord,
  type ReferralRecord,
  type RemittanceSettlementRecord,
  type ServiceOrderRecord,
  type SessionDelegationRecord,
  type UserRecord,
  type WalletApprovalSessionRecord,
  type WalletGuardianRecord,
  type WhatsAppTurnRecord,
  type WorkspaceMembershipRecord,
  type WorkspaceRecord,
  type YieldPositionRecord,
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

function cloneServiceOrder(record: ServiceOrderRecord): ServiceOrderRecord {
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
  const channelIdentities: ChannelIdentityRecord[] = [];
  const channelOtps: ChannelOtpRecord[] = [];
  const opsItems = new Map<string, OpsItemRecord>();
  const approvals = new Map<string, PendingApprovalRecord>();
  const intents = new Map<string, ApprovalIntentRecord>();
  const audits: AuditEventRecord[] = [];
  const customerWallets = new Map<string, CustomerWalletRecord>();
  const customerWalletIdByWhatsApp = new Map<string, string>();
  const walletApprovalSessions = new Map<string, WalletApprovalSessionRecord>();
  const fxConversions = new Map<string, FxConversionStoreRecord>();
  const fxConversionIdByIdempotencyKey = new Map<string, string>();
  const customerComplianceRecords = new Map<string, CustomerComplianceRecord>();
  const inboundDeposits = new Map<string, InboundDepositRecord>();
  const inboundDepositIdByEventKey = new Map<string, string>();
  const claimablePaymentLinks = new Map<string, ClaimablePaymentLinkRecord>();
  const claimablePaymentLinkIdByCodeHash = new Map<string, string>();
  const walletGuardians = new Map<string, WalletGuardianRecord>();
  const anchorSessions = new Map<string, AnchorSessionRecord>();
  const yieldPositions = new Map<string, YieldPositionRecord>();
  const yieldPositionIdByCustomerVault = new Map<string, string>();
  const fxRateAlerts = new Map<string, FxRateAlertRecord>();
  const beneficiaries = new Map<string, BeneficiaryRecord>();
  const remittanceSettlements = new Map<string, RemittanceSettlementRecord>();
  const remittanceSettlementIdByIdempotencyKey = new Map<string, string>();
  const remittanceSettlementIdByReference = new Map<string, string>();
  const serviceOrders = new Map<string, ServiceOrderRecord>();
  const serviceOrderIdByIdempotencyKey = new Map<string, string>();
  const serviceOrderIdByReceiptCode = new Map<string, string>();
  const referrals = new Map<string, ReferralRecord>();
  const referralIdByCode = new Map<string, string>();
  const mcpStashes = new Map<string, McpStashRecord>();
  const mcpLoopStates = new Map<string, McpLoopStateRecord>();
  const sessionDelegations = new Map<string, SessionDelegationRecord>();
  const whatsappTurns = new Map<string, { record: WhatsAppTurnRecord; seq: number }>();
  let whatsappTurnSeq = 0;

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

    async createChannelOtp(input) {
      const otp: ChannelOtpRecord = {
        id: `otp_${crypto.randomUUID().slice(0, 12)}`,
        channel: input.channel,
        externalUserId: input.externalUserId,
        email: input.email.trim().toLowerCase(),
        codeHash: input.codeHash,
        attempts: 0,
        expiresAt: input.expiresAt,
        consumedAt: null,
        createdAt: new Date().toISOString(),
      };
      channelOtps.push(otp);
      return otp;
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
        currency: input.currency ?? 'USD',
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
      const now = new Date();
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
      const updated: PendingApprovalRecord = {
        ...current,
        status: input.decision,
        decidedByUserId: input.actorUserId,
        decidedAt: new Date().toISOString(),
      };
      approvals.set(updated.id, updated);
      return updated;
    },

    async createApprovalIntent(input) {
      const now = new Date();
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
      if (!intent || intent.consumedAt || intent.expiresAt < nowIso) return null;
      if (intent.tokenHash !== tokenHash) return null;
      const consumed: ApprovalIntentRecord = { ...intent, consumedAt: nowIso };
      intents.set(intentId, consumed);
      return consumed;
    },

    async recordAuditEvent(input) {
      const evt: AuditEventRecord = {
        id: `aud_${crypto.randomUUID().slice(0, 12)}`,
        workspaceId: input.workspaceId,
        actorUserId: input.actorUserId ?? null,
        category: input.category,
        action: input.action,
        targetType: input.targetType,
        targetId: input.targetId,
        metadata: input.metadata ?? {},
        createdAt: new Date().toISOString(),
      };
      audits.unshift(evt);
      return evt;
    },

    async listAuditEvents(workspaceId, limit = 50) {
      return audits.filter((e) => e.workspaceId === workspaceId).slice(0, limit);
    },

    async upsertCustomerWallet(input) {
      if (input.whatsappUserId !== null) {
        const ownerId = customerWalletIdByWhatsApp.get(input.whatsappUserId);
        if (ownerId && ownerId !== input.customerId) {
          throw new Error('UNIQUE constraint failed: customer_wallets.whatsapp_user_id');
        }
      }
      const existing = customerWallets.get(input.customerId);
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

    async getCustomerWalletByAddress(address) {
      const trimmed = address.trim();
      if (!trimmed) return null;
      const lowered = trimmed.toLowerCase();
      for (const wallet of customerWallets.values()) {
        if (wallet.stellarAddress === trimmed || wallet.arcAddress.toLowerCase() === lowered) {
          return cloneCustomerWallet(wallet);
        }
      }
      return null;
    },

    async updateCustomerWalletPasskeyCounter(customerId, counter) {
      const existing = customerWallets.get(customerId);
      if (!existing) return;
      customerWallets.set(customerId, {
        ...existing,
        passkeyCounter: counter,
        updatedAt: new Date().toISOString(),
      });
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

    async updateCustomerWalletOnchainPolicy(customerId, policy) {
      const existing = customerWallets.get(customerId);
      if (!existing) return null;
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
        if (existing) {
          return { record: cloneInboundDeposit(existing), created: false };
        }
      }
      if (inboundDeposits.has(normalized.id)) {
        throw new Error(`UNIQUE constraint failed: inbound_deposits.id (${normalized.id})`);
      }
      inboundDeposits.set(normalized.id, normalized);
      inboundDepositIdByEventKey.set(eventKey, normalized.id);
      return { record: cloneInboundDeposit(normalized), created: true };
    },

    async markInboundDepositNotified(id, input) {
      const existing = inboundDeposits.get(id);
      if (!existing) return null;
      const updated: InboundDepositRecord = {
        ...existing,
        notifiedAt: existing.notifiedAt ?? input.notifiedAt,
        whatsappMessageId: existing.whatsappMessageId ?? input.whatsappMessageId ?? null,
      };
      inboundDeposits.set(id, updated);
      return cloneInboundDeposit(updated);
    },

    async listInboundDeposits(customerId, limit = 50) {
      const safeLimit = Math.max(0, Math.trunc(limit));
      if (safeLimit === 0) return [];
      const matching = [...inboundDeposits.values()].filter(
        (item) => item.customerId === customerId
      );
      return sortItems(
        matching,
        (a, b) => compareAscii(b.createdAt, a.createdAt) || compareAscii(b.id, a.id)
      )
        .slice(0, safeLimit)
        .map(cloneInboundDeposit);
    },

    async saveWalletApprovalSession(input) {
      const existing = walletApprovalSessions.get(input.intentId);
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
      walletApprovalSessions.set(record.intentId, record);
      return cloneWalletApprovalSession(record);
    },

    async getWalletApprovalSession(intentId) {
      const existing = walletApprovalSessions.get(intentId);
      return existing ? cloneWalletApprovalSession(existing) : null;
    },

    async consumeWalletApprovalSession(input) {
      const session = walletApprovalSessions.get(input.intentId);
      if (!session || session.consumedAt !== null || session.expiresAt < input.nowIso) {
        return null;
      }
      if (!constantTimeEqual(session.tokenHash, input.tokenHash)) {
        return null;
      }
      const consumed: WalletApprovalSessionRecord = {
        ...session,
        consumedAt: input.nowIso,
        executionResult:
          input.executionResult !== undefined
            ? cloneNullableRecord(input.executionResult)
            : session.executionResult,
      };
      walletApprovalSessions.set(input.intentId, consumed);
      return cloneWalletApprovalSession(consumed);
    },

    async updateWalletApprovalSessionExecution(intentId, executionResult) {
      const session = walletApprovalSessions.get(intentId);
      if (!session) return null;
      const updated: WalletApprovalSessionRecord = {
        ...session,
        executionResult: cloneRecord(executionResult),
      };
      walletApprovalSessions.set(intentId, updated);
      return cloneWalletApprovalSession(updated);
    },

    async saveFxConversion(input) {
      const existingOwner = fxConversionIdByIdempotencyKey.get(input.idempotencyKey);
      if (existingOwner && existingOwner !== input.conversionId) {
        throw new Error('UNIQUE constraint failed: fx_conversions.idempotency_key');
      }
      const existing = fxConversions.get(input.conversionId);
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

    async listFxConversions(limit = 50) {
      return sortItems([...fxConversions.values()], compareFxByUpdatedDesc)
        .slice(0, limit)
        .map(cloneFxConversion);
    },

    async upsertCustomerCompliance(input) {
      const existing = customerComplianceRecords.get(input.customerId);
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
      if (existing && existing.claimCodeHash !== input.claimCodeHash) {
        claimablePaymentLinkIdByCodeHash.delete(existing.claimCodeHash);
      }
      const now = new Date().toISOString();
      const record: ClaimablePaymentLinkRecord = {
        id,
        workspaceId: input.workspaceId,
        senderCustomerId: input.senderCustomerId,
        kind: input.kind ?? existing?.kind ?? 'claimable_link',
        claimCodeHash: input.claimCodeHash,
        recipientHint:
          input.recipientHint !== undefined
            ? input.recipientHint
            : (existing?.recipientHint ?? null),
        assetCode:
          input.assetCode !== undefined
            ? input.assetCode.trim().toUpperCase()
            : (existing?.assetCode ?? 'USDC'),
        amountCents: input.amountCents,
        currency:
          input.currency !== undefined
            ? input.currency.trim().toUpperCase()
            : (existing?.currency ?? 'USD'),
        escrowMode: input.escrowMode ?? existing?.escrowMode ?? 'soroban_escrow',
        onchainEscrowId:
          input.onchainEscrowId !== undefined
            ? input.onchainEscrowId
            : (existing?.onchainEscrowId ?? null),
        status: input.status ?? existing?.status ?? 'staged',
        txHash: input.txHash !== undefined ? input.txHash : (existing?.txHash ?? null),
        claimTxHash:
          input.claimTxHash !== undefined ? input.claimTxHash : (existing?.claimTxHash ?? null),
        claimedByCustomerId:
          input.claimedByCustomerId !== undefined
            ? input.claimedByCustomerId
            : (existing?.claimedByCustomerId ?? null),
        expiresAt: input.expiresAt,
        createdAt: existing?.createdAt ?? input.createdAt ?? now,
        updatedAt: input.updatedAt ?? now,
      };
      claimablePaymentLinks.set(record.id, record);
      claimablePaymentLinkIdByCodeHash.set(record.claimCodeHash, record.id);
      return { ...record };
    },

    async getClaimablePaymentLink(id) {
      const existing = claimablePaymentLinks.get(id);
      return existing ? { ...existing } : null;
    },

    async getClaimablePaymentLinkByCodeHash(codeHash) {
      const id = claimablePaymentLinkIdByCodeHash.get(codeHash);
      if (!id) return null;
      const existing = claimablePaymentLinks.get(id);
      return existing ? { ...existing } : null;
    },

    async listClaimablePaymentLinks(senderCustomerId, limit = 50) {
      const safeLimit = Math.max(0, Math.trunc(limit));
      if (safeLimit === 0) return [];
      const matching = [...claimablePaymentLinks.values()].filter(
        (item) => item.senderCustomerId === senderCustomerId
      );
      return sortItems(
        matching,
        (a, b) => compareAscii(b.createdAt, a.createdAt) || compareAscii(b.id, a.id)
      )
        .slice(0, safeLimit)
        .map((item) => ({ ...item }));
    },

    async updateClaimablePaymentLinkStatus(id, patch) {
      const existing = claimablePaymentLinks.get(id);
      if (!existing) return null;
      const updated: ClaimablePaymentLinkRecord = {
        ...existing,
        status: patch.status !== undefined ? patch.status : existing.status,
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
      claimablePaymentLinks.set(id, updated);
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
      const id = input.id ?? `anc_${crypto.randomUUID().slice(0, 12)}`;
      const existing = anchorSessions.get(id);
      const now = new Date().toISOString();
      const record: AnchorSessionRecord = {
        id,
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
      anchorSessions.set(id, record);
      return { ...record };
    },

    async getAnchorSession(id) {
      const existing = anchorSessions.get(id);
      return existing ? { ...existing } : null;
    },

    async listAnchorSessions(customerId, limit = 50) {
      const safeLimit = Math.max(0, Math.trunc(limit));
      if (safeLimit === 0) return [];
      const matching = [...anchorSessions.values()].filter(
        (item) => item.customerId === customerId
      );
      return sortItems(
        matching,
        (a, b) => compareAscii(b.createdAt, a.createdAt) || compareAscii(b.id, a.id)
      )
        .slice(0, safeLimit)
        .map((item) => ({ ...item }));
    },

    async updateAnchorSessionStatus(id, patch) {
      const existing = anchorSessions.get(id);
      if (!existing) return null;
      const updated: AnchorSessionRecord = {
        ...existing,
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
      anchorSessions.set(id, updated);
      return { ...updated };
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
      const record: FxRateAlertRecord = {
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
      const updated: FxRateAlertRecord = {
        ...existing,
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
        status: input.status ?? 'quoted',
        referenceCode,
        providerName: input.providerName ?? null,
        providerReference: input.providerReference ?? null,
        receiptUrl: input.receiptUrl ?? null,
        errorCode: input.errorCode ?? null,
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
      if (!existing) return null;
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

    async saveServiceOrder(input) {
      const existingByIdempotency = serviceOrderIdByIdempotencyKey.get(input.idempotencyKey);
      if (existingByIdempotency) {
        const existing = serviceOrders.get(existingByIdempotency);
        if (existing) return cloneServiceOrder(existing);
      }
      const id = input.id ?? `ord_${crypto.randomUUID().slice(0, 12)}`;
      const receiptCode =
        input.receiptCode?.trim() ||
        `RCP-${crypto.randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase()}`;
      if (serviceOrders.has(id)) {
        throw new Error(`UNIQUE constraint failed: service_orders.id (${id})`);
      }
      if (serviceOrderIdByReceiptCode.has(receiptCode)) {
        throw new Error(`UNIQUE constraint failed: service_orders.receipt_code (${receiptCode})`);
      }
      const now = new Date().toISOString();
      const record: ServiceOrderRecord = {
        id,
        workspaceId: input.workspaceId,
        customerId: input.customerId,
        kind: input.kind,
        countryCode: input.countryCode.trim().toUpperCase(),
        providerName: input.providerName,
        operatorOrBillerId: input.operatorOrBillerId,
        operatorOrBillerName: input.operatorOrBillerName,
        targetReference: input.targetReference,
        amountCents: input.amountCents,
        currency: (input.currency ?? 'USD').trim().toUpperCase(),
        feeCents: input.feeCents ?? 0,
        idempotencyKey: input.idempotencyKey,
        approvalId: input.approvalId ?? null,
        walletTxHash: input.walletTxHash ?? null,
        externalOrderId: input.externalOrderId ?? null,
        status: input.status ?? 'staged',
        receiptCode,
        metadata: cloneRecord(input.metadata ?? {}),
        createdAt: input.createdAt ?? now,
        updatedAt: input.updatedAt ?? now,
      };
      serviceOrders.set(id, record);
      serviceOrderIdByIdempotencyKey.set(record.idempotencyKey, id);
      serviceOrderIdByReceiptCode.set(record.receiptCode, id);
      return cloneServiceOrder(record);
    },

    async getServiceOrder(id) {
      const existing = serviceOrders.get(id);
      return existing ? cloneServiceOrder(existing) : null;
    },

    async getServiceOrderByIdempotencyKey(idempotencyKey) {
      const id = serviceOrderIdByIdempotencyKey.get(idempotencyKey);
      if (!id) return null;
      const existing = serviceOrders.get(id);
      return existing ? cloneServiceOrder(existing) : null;
    },

    async listServiceOrders(customerId, kind, limit = 50) {
      const safeLimit = Math.max(0, Math.trunc(limit));
      if (safeLimit === 0) return [];
      const matching = [...serviceOrders.values()].filter((item) => {
        if (item.customerId !== customerId) return false;
        if (kind !== undefined && item.kind !== kind) return false;
        return true;
      });
      return sortItems(
        matching,
        (a, b) => compareAscii(b.createdAt, a.createdAt) || compareAscii(b.id, a.id)
      )
        .slice(0, safeLimit)
        .map(cloneServiceOrder);
    },

    async updateServiceOrder(id, patch) {
      const existing = serviceOrders.get(id);
      if (!existing) return null;
      const updated: ServiceOrderRecord = {
        ...existing,
        approvalId: patch.approvalId !== undefined ? patch.approvalId : existing.approvalId,
        walletTxHash: patch.walletTxHash !== undefined ? patch.walletTxHash : existing.walletTxHash,
        externalOrderId:
          patch.externalOrderId !== undefined ? patch.externalOrderId : existing.externalOrderId,
        status: patch.status !== undefined ? patch.status : existing.status,
        metadata: patch.metadata !== undefined ? cloneRecord(patch.metadata) : existing.metadata,
        updatedAt: patch.updatedAt ?? new Date().toISOString(),
      };
      serviceOrders.set(id, updated);
      return cloneServiceOrder(updated);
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
        referralCode: `FLX-${crypto.randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase()}`,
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
      for (const existing of referrals.values()) {
        if (existing.referredCustomerId === referredCustomerId) return null;
      }
      const updated: ReferralRecord = {
        ...target,
        referredCustomerId,
        status: 'claimed',
        updatedAt: new Date().toISOString(),
      };
      referrals.set(target.id, updated);
      return { ...updated };
    },

    async qualifyReferral(referredCustomerId, settlementId, rewardCents) {
      for (const item of referrals.values()) {
        if (item.referredCustomerId !== referredCustomerId) continue;
        if (item.status === 'claimed') {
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

    async getMcpStash(stashId, workspaceId) {
      const existing = mcpStashes.get(stashId);
      if (!existing || existing.workspaceId !== workspaceId) return null;
      return { ...existing };
    },

    async getMcpLoopState(sessionKey) {
      const existing = mcpLoopStates.get(sessionKey);
      return existing ? { ...existing } : null;
    },

    async upsertMcpLoopState(input) {
      const existing = mcpLoopStates.get(input.sessionKey);
      const record: McpLoopStateRecord = {
        sessionKey: input.sessionKey,
        lastFingerprint: input.lastFingerprint,
        consecutiveCount: input.consecutiveCount,
        lastOk: input.lastOk !== undefined ? input.lastOk : (existing?.lastOk ?? true),
        updatedAt: input.updatedAt ?? new Date().toISOString(),
      };
      mcpLoopStates.set(input.sessionKey, record);
      return { ...record };
    },

    async saveSessionDelegation(input) {
      const id = input.id ?? `del_${crypto.randomUUID().slice(0, 12)}`;
      const existing = sessionDelegations.get(id);
      const now = new Date().toISOString();
      const record: SessionDelegationRecord = {
        id,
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

    async getSessionDelegation(id) {
      const existing = sessionDelegations.get(id);
      return existing ? cloneSessionDelegation(existing) : null;
    },

    async listSessionDelegations(customerId) {
      const matching = [...sessionDelegations.values()].filter(
        (item) => item.customerId === customerId
      );
      return sortItems(
        matching,
        (a, b) => compareAscii(b.createdAt, a.createdAt) || compareAscii(b.id, a.id)
      ).map(cloneSessionDelegation);
    },

    async updateSessionDelegation(id, patch) {
      const existing = sessionDelegations.get(id);
      if (!existing) return null;
      const updated: SessionDelegationRecord = {
        ...existing,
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
  };

  return store;
}
