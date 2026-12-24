import type { WorkspaceRole } from './schema';
import {
  type ApprovalIntentRecord,
  type AuditEventRecord,
  type ChannelIdentityRecord,
  type ChannelOtpRecord,
  DEMO_USER_EMAIL,
  DEMO_USER_ID,
  DEMO_WORKSPACE_ID,
  type HarnessStore,
  type OpsItemRecord,
  type PendingApprovalRecord,
  type UserRecord,
  type WorkspaceMembershipRecord,
  type WorkspaceRecord,
} from './store';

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
  };

  return store;
}
