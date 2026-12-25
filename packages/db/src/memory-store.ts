import {
  cloneNullableRecord,
  cloneRecord,
  cloneRecordArray,
  constantTimeEqual,
  normalizeInboundDepositRecord,
} from './row-mappers';
import type { WorkspaceRole } from './schema';
import {
  type ApprovalIntentRecord,
  type AuditEventRecord,
  type ChannelIdentityRecord,
  type ChannelOtpRecord,
  type CustomerComplianceRecord,
  type CustomerWalletRecord,
  DEMO_USER_EMAIL,
  DEMO_USER_ID,
  DEMO_WORKSPACE_ID,
  type FxConversionStoreRecord,
  type HarnessStore,
  type InboundDepositRecord,
  type OpsItemRecord,
  type PendingApprovalRecord,
  type UserRecord,
  type WalletApprovalSessionRecord,
  type WorkspaceMembershipRecord,
  type WorkspaceRecord,
} from './store';

function cloneCustomerWallet(record: CustomerWalletRecord): CustomerWalletRecord {
  return {
    ...record,
    holdings: cloneRecordArray(record.holdings),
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

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function inboundDepositEventKey(network: string, txHash: string, logIndex: number): string {
  return `${network}\0${txHash}\0${logIndex}`;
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
  };

  return store;
}
