import { and, asc, desc, eq, gte, isNull, or, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import {
  isDuplicateColumnError,
  mapReversed,
  normalizeInboundDepositRecord,
  safeJsonParse,
  toAnchorSessionRecord,
  toBeneficiaryRecord,
  toClaimablePaymentLinkRecord,
  toCustomerComplianceRecord,
  toCustomerWalletRecord,
  toFxConversionStoreRecord,
  toFxRateAlertRecord,
  toInboundDepositRecord,
  toMcpLoopStateRecord,
  toMcpStashRecord,
  toReferralRecord,
  toRemittanceSettlementRecord,
  toServiceOrderRecord,
  toSessionDelegationRecord,
  toWalletApprovalSessionRecord,
  toWalletGuardianRecord,
  toWhatsAppTurnRecord,
  toYieldPositionRecord,
} from './row-mappers';
import * as schema from './schema';
import {
  anchorSessions,
  approvalIntents,
  auditEvents,
  beneficiaries,
  channelIdentities,
  channelOtps,
  claimablePaymentLinks,
  customerCompliance,
  customerWallets,
  fxConversions,
  fxRateAlerts,
  inboundDeposits,
  mcpLoopState,
  mcpStashes,
  opsItems,
  pendingApprovals,
  referrals,
  remittanceSettlements,
  SCHEMA_DDL_STATEMENTS,
  SCHEMA_MIGRATION_ALTER_STATEMENTS,
  serviceOrders,
  sessionDelegations,
  users,
  walletApprovalSessions,
  walletGuardians,
  whatsappTurnHistory,
  workspaceMembers,
  workspaces,
  yieldPositions,
} from './schema';
import { DEMO_USER_EMAIL, DEMO_USER_ID, DEMO_WORKSPACE_ID, type HarnessStore } from './store';

export interface D1DatabaseLike {
  prepare(query: string): {
    bind(...values: unknown[]): unknown;
    all(): Promise<unknown>;
    first(): Promise<unknown>;
    run(): Promise<unknown>;
    raw(): Promise<unknown>;
  };
  batch(statements: unknown[]): Promise<unknown[]>;
  exec(query: string): Promise<unknown>;
}

export async function ensureD1Schema(d1: D1DatabaseLike): Promise<void> {
  const statements = SCHEMA_DDL_STATEMENTS.map((ddl) =>
    d1.prepare(ddl.replace(/\s+/g, ' ').trim())
  );
  await d1.batch(statements);
  for (const alterSql of SCHEMA_MIGRATION_ALTER_STATEMENTS) {
    try {
      await d1.prepare(alterSql.replace(/\s+/g, ' ').trim()).run();
    } catch (error) {
      if (!isDuplicateColumnError(error)) {
        throw error;
      }
    }
  }
}

export function createD1HarnessStore(d1: D1DatabaseLike): HarnessStore {
  const db = drizzle(d1 as unknown as Parameters<typeof drizzle>[0], { schema });

  const store: HarnessStore = {
    async seedDemoWorkspace() {
      const now = new Date().toISOString();
      const [existingUser] = await db.select().from(users).where(eq(users.id, DEMO_USER_ID));
      const user =
        existingUser ??
        (
          await db
            .insert(users)
            .values({
              id: DEMO_USER_ID,
              email: DEMO_USER_EMAIL,
              displayName: 'Alex Founder',
              createdAt: now,
            })
            .returning()
        )[0]!;

      const [existingWs] = await db
        .select()
        .from(workspaces)
        .where(eq(workspaces.id, DEMO_WORKSPACE_ID));
      if (existingWs) return { workspace: existingWs, user };

      const [workspace] = await db
        .insert(workspaces)
        .values({
          id: DEMO_WORKSPACE_ID,
          name: 'Stellar WhatsApp Studio',
          slug: 'stellar-whatsapp-studio',
          plan: 'pro',
          currency: 'USD',
          createdAt: now,
        })
        .returning();

      await db.insert(workspaceMembers).values({
        id: `wm_${crypto.randomUUID().slice(0, 12)}`,
        workspaceId: workspace!.id,
        userId: user.id,
        role: 'owner',
        createdAt: now,
      });

      await store.linkChannelIdentity({
        workspaceId: workspace!.id,
        userId: user.id,
        channel: 'whatsapp',
        externalUserId: '15550199000',
        displayName: user.displayName,
        setActive: true,
      });

      await store.createOpsItem({
        workspaceId: workspace!.id,
        createdByUserId: user.id,
        kind: 'payment_request',
        title: 'WhatsApp USDC Settlement Request',
        counterparty: 'Meridian Labs',
        amountCents: 420_000,
        currency: 'USD',
        status: 'open',
        metadata: { asset: 'USDC', network: 'stellar-testnet', channel: 'whatsapp' },
      });
      await store.stageApproval({
        workspaceId: workspace!.id,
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
      return { workspace: workspace!, user };
    },

    async getWorkspace(workspaceId) {
      const [row] = await db.select().from(workspaces).where(eq(workspaces.id, workspaceId));
      return row ?? null;
    },

    async createWorkspace(input) {
      const now = new Date().toISOString();
      const id = input.id ?? `ws_${crypto.randomUUID().slice(0, 12)}`;
      const slug =
        input.slug ??
        (input.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '') ||
          id);
      const [ws] = await db
        .insert(workspaces)
        .values({
          id,
          name: input.name,
          slug,
          plan: 'starter',
          currency: input.currency ?? 'USD',
          createdAt: now,
        })
        .returning();
      await db.insert(workspaceMembers).values({
        id: `wm_${crypto.randomUUID().slice(0, 12)}`,
        workspaceId: id,
        userId: input.ownerUserId,
        role: 'owner',
        createdAt: now,
      });
      return ws!;
    },

    async upsertUserByEmail(email, displayName) {
      const normalized = email.trim().toLowerCase();
      const [existing] = await db.select().from(users).where(eq(users.email, normalized));
      if (existing) return existing;
      const [created] = await db
        .insert(users)
        .values({
          id: `usr_${crypto.randomUUID().slice(0, 12)}`,
          email: normalized,
          displayName: displayName.trim() || normalized.split('@')[0] || 'User',
          createdAt: new Date().toISOString(),
        })
        .returning();
      return created!;
    },

    async getUserByEmail(email) {
      const [row] = await db
        .select()
        .from(users)
        .where(eq(users.email, email.trim().toLowerCase()));
      return row ?? null;
    },

    async listUserWorkspaces(userId) {
      return db
        .select({
          workspaceId: workspaces.id,
          workspaceName: workspaces.name,
          role: workspaceMembers.role,
          plan: workspaces.plan,
          currency: workspaces.currency,
        })
        .from(workspaceMembers)
        .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
        .where(eq(workspaceMembers.userId, userId));
    },

    async listChannelIdentities(workspaceId) {
      return db
        .select()
        .from(channelIdentities)
        .where(eq(channelIdentities.workspaceId, workspaceId));
    },

    async getActiveChannelIdentity(channel, externalUserId) {
      const rows = await db
        .select()
        .from(channelIdentities)
        .where(
          and(
            eq(channelIdentities.channel, channel),
            eq(channelIdentities.externalUserId, externalUserId)
          )
        );
      return rows.find((r) => r.isActiveWorkspace) ?? rows[0] ?? null;
    },

    async linkChannelIdentity(input) {
      if (input.setActive) {
        await db
          .update(channelIdentities)
          .set({ isActiveWorkspace: false })
          .where(
            and(
              eq(channelIdentities.channel, input.channel),
              eq(channelIdentities.externalUserId, input.externalUserId)
            )
          );
      }
      const [existing] = await db
        .select()
        .from(channelIdentities)
        .where(
          and(
            eq(channelIdentities.workspaceId, input.workspaceId),
            eq(channelIdentities.channel, input.channel),
            eq(channelIdentities.externalUserId, input.externalUserId)
          )
        );
      if (existing) {
        const [updated] = await db
          .update(channelIdentities)
          .set({
            userId: input.userId,
            displayName: input.displayName ?? existing.displayName,
            isActiveWorkspace: input.setActive ?? existing.isActiveWorkspace,
          })
          .where(eq(channelIdentities.id, existing.id))
          .returning();
        return updated!;
      }
      const [created] = await db
        .insert(channelIdentities)
        .values({
          id: `cid_${crypto.randomUUID().slice(0, 12)}`,
          workspaceId: input.workspaceId,
          userId: input.userId,
          channel: input.channel,
          externalUserId: input.externalUserId,
          displayName: input.displayName ?? null,
          isActiveWorkspace: input.setActive ?? true,
          optedOutAt: null,
          createdAt: new Date().toISOString(),
        })
        .returning();
      return created!;
    },

    async setActiveWorkspaceForChannel(channel, externalUserId, workspaceId) {
      const [target] = await db
        .select()
        .from(channelIdentities)
        .where(
          and(
            eq(channelIdentities.channel, channel),
            eq(channelIdentities.externalUserId, externalUserId),
            eq(channelIdentities.workspaceId, workspaceId)
          )
        );
      if (!target) return false;
      await db
        .update(channelIdentities)
        .set({ isActiveWorkspace: false })
        .where(
          and(
            eq(channelIdentities.channel, channel),
            eq(channelIdentities.externalUserId, externalUserId)
          )
        );
      await db
        .update(channelIdentities)
        .set({ isActiveWorkspace: true })
        .where(eq(channelIdentities.id, target.id));
      return true;
    },

    async createChannelOtp(input) {
      const [row] = await db
        .insert(channelOtps)
        .values({
          id: `otp_${crypto.randomUUID().slice(0, 12)}`,
          channel: input.channel,
          externalUserId: input.externalUserId,
          email: input.email.trim().toLowerCase(),
          codeHash: input.codeHash,
          attempts: 0,
          expiresAt: input.expiresAt,
          consumedAt: null,
          createdAt: new Date().toISOString(),
        })
        .returning();
      return row!;
    },

    async verifyAndConsumeChannelOtp(input) {
      const maxAttempts = input.maxAttempts ?? 5;
      const rows = await db
        .select()
        .from(channelOtps)
        .where(
          and(
            eq(channelOtps.channel, input.channel),
            eq(channelOtps.externalUserId, input.externalUserId)
          )
        )
        .orderBy(desc(channelOtps.createdAt));
      const otp = rows.find((row) => !row.consumedAt);
      if (!otp) return { ok: false, reason: 'not_found' };
      if (otp.expiresAt < input.nowIso) return { ok: false, reason: 'expired' };
      if (otp.attempts >= maxAttempts) return { ok: false, reason: 'too_many_attempts' };
      if (otp.codeHash !== input.codeHash) {
        await db
          .update(channelOtps)
          .set({ attempts: otp.attempts + 1 })
          .where(eq(channelOtps.id, otp.id));
        return { ok: false, reason: 'invalid_code' };
      }
      await db
        .update(channelOtps)
        .set({ consumedAt: input.nowIso })
        .where(eq(channelOtps.id, otp.id));
      return { ok: true, email: otp.email };
    },

    async listOpsItems(workspaceId, status) {
      const cond = status
        ? and(eq(opsItems.workspaceId, workspaceId), eq(opsItems.status, status))
        : eq(opsItems.workspaceId, workspaceId);
      const rows = await db.select().from(opsItems).where(cond).orderBy(desc(opsItems.createdAt));
      return rows.map((row) => ({
        id: row.id,
        workspaceId: row.workspaceId,
        createdByUserId: row.createdByUserId,
        kind: row.kind,
        title: row.title,
        counterparty: row.counterparty,
        amountCents: row.amountCents,
        currency: row.currency,
        status: row.status,
        metadata: safeJsonParse(row.metadataJson),
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      }));
    },

    async createOpsItem(input) {
      const now = new Date().toISOString();
      const [row] = await db
        .insert(opsItems)
        .values({
          id: `ops_${crypto.randomUUID().slice(0, 12)}`,
          workspaceId: input.workspaceId,
          createdByUserId: input.createdByUserId,
          kind: input.kind,
          title: input.title,
          counterparty: input.counterparty ?? null,
          amountCents: input.amountCents,
          currency: input.currency ?? 'USD',
          status: input.status ?? 'draft',
          metadataJson: JSON.stringify(input.metadata ?? {}),
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      return {
        id: row!.id,
        workspaceId: row!.workspaceId,
        createdByUserId: row!.createdByUserId,
        kind: row!.kind,
        title: row!.title,
        counterparty: row!.counterparty,
        amountCents: row!.amountCents,
        currency: row!.currency,
        status: row!.status,
        metadata: safeJsonParse(row!.metadataJson),
        createdAt: row!.createdAt,
        updatedAt: row!.updatedAt,
      };
    },

    async listPendingApprovals(workspaceId, status) {
      const cond = status
        ? and(eq(pendingApprovals.workspaceId, workspaceId), eq(pendingApprovals.status, status))
        : eq(pendingApprovals.workspaceId, workspaceId);
      const rows = await db
        .select()
        .from(pendingApprovals)
        .where(cond)
        .orderBy(desc(pendingApprovals.createdAt));
      return rows.map((row) => ({
        id: row.id,
        workspaceId: row.workspaceId,
        createdByUserId: row.createdByUserId,
        actionType: row.actionType,
        summary: row.summary,
        amountCents: row.amountCents,
        currency: row.currency,
        payload: safeJsonParse(row.payloadJson),
        status: row.status,
        sourceChannel: row.sourceChannel,
        decidedByUserId: row.decidedByUserId,
        decidedAt: row.decidedAt,
        expiresAt: row.expiresAt,
        createdAt: row.createdAt,
      }));
    },

    async getPendingApproval(approvalId) {
      const [row] = await db
        .select()
        .from(pendingApprovals)
        .where(eq(pendingApprovals.id, approvalId));
      if (!row) return null;
      return {
        id: row.id,
        workspaceId: row.workspaceId,
        createdByUserId: row.createdByUserId,
        actionType: row.actionType,
        summary: row.summary,
        amountCents: row.amountCents,
        currency: row.currency,
        payload: safeJsonParse(row.payloadJson),
        status: row.status,
        sourceChannel: row.sourceChannel,
        decidedByUserId: row.decidedByUserId,
        decidedAt: row.decidedAt,
        expiresAt: row.expiresAt,
        createdAt: row.createdAt,
      };
    },

    async stageApproval(input) {
      const now = new Date();
      const ttl = input.ttlSeconds ?? 3600;
      const [row] = await db
        .insert(pendingApprovals)
        .values({
          id: `apr_${crypto.randomUUID().slice(0, 12)}`,
          workspaceId: input.workspaceId,
          createdByUserId: input.createdByUserId,
          actionType: input.actionType,
          summary: input.summary,
          amountCents: input.amountCents,
          currency: input.currency ?? 'USD',
          payloadJson: JSON.stringify(input.payload),
          status: 'pending',
          sourceChannel: input.sourceChannel,
          decidedByUserId: null,
          decidedAt: null,
          expiresAt: new Date(now.getTime() + ttl * 1000).toISOString(),
          createdAt: now.toISOString(),
        })
        .returning();
      return {
        id: row!.id,
        workspaceId: row!.workspaceId,
        createdByUserId: row!.createdByUserId,
        actionType: row!.actionType,
        summary: row!.summary,
        amountCents: row!.amountCents,
        currency: row!.currency,
        payload: safeJsonParse(row!.payloadJson),
        status: row!.status,
        sourceChannel: row!.sourceChannel,
        decidedByUserId: row!.decidedByUserId,
        decidedAt: row!.decidedAt,
        expiresAt: row!.expiresAt,
        createdAt: row!.createdAt,
      };
    },

    async decideApproval(input) {
      const [current] = await db
        .select()
        .from(pendingApprovals)
        .where(
          and(
            eq(pendingApprovals.id, input.approvalId),
            eq(pendingApprovals.workspaceId, input.workspaceId),
            eq(pendingApprovals.status, 'pending')
          )
        );
      if (!current) return null;
      const [updated] = await db
        .update(pendingApprovals)
        .set({
          status: input.decision,
          decidedByUserId: input.actorUserId,
          decidedAt: new Date().toISOString(),
        })
        .where(eq(pendingApprovals.id, current.id))
        .returning();
      return {
        id: updated!.id,
        workspaceId: updated!.workspaceId,
        createdByUserId: updated!.createdByUserId,
        actionType: updated!.actionType,
        summary: updated!.summary,
        amountCents: updated!.amountCents,
        currency: updated!.currency,
        payload: safeJsonParse(updated!.payloadJson),
        status: updated!.status,
        sourceChannel: updated!.sourceChannel,
        decidedByUserId: updated!.decidedByUserId,
        decidedAt: updated!.decidedAt,
        expiresAt: updated!.expiresAt,
        createdAt: updated!.createdAt,
      };
    },

    async createApprovalIntent(input) {
      const now = new Date();
      const ttl = input.ttlSeconds ?? 300;
      const [row] = await db
        .insert(approvalIntents)
        .values({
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
        })
        .returning();
      return row!;
    },

    async getApprovalIntent(intentId) {
      const [row] = await db.select().from(approvalIntents).where(eq(approvalIntents.id, intentId));
      return row ?? null;
    },

    async consumeApprovalIntent(intentId, tokenHash, nowIso) {
      const [intent] = await db
        .select()
        .from(approvalIntents)
        .where(eq(approvalIntents.id, intentId));
      if (!intent || intent.consumedAt || intent.expiresAt < nowIso) return null;
      if (intent.tokenHash !== tokenHash) return null;
      const [consumed] = await db
        .update(approvalIntents)
        .set({ consumedAt: nowIso })
        .where(eq(approvalIntents.id, intentId))
        .returning();
      return consumed ?? null;
    },

    async recordAuditEvent(input) {
      const [row] = await db
        .insert(auditEvents)
        .values({
          id: `aud_${crypto.randomUUID().slice(0, 12)}`,
          workspaceId: input.workspaceId,
          actorUserId: input.actorUserId ?? null,
          category: input.category,
          action: input.action,
          targetType: input.targetType,
          targetId: input.targetId,
          metadataJson: JSON.stringify(input.metadata ?? {}),
          createdAt: new Date().toISOString(),
        })
        .returning();
      return {
        id: row!.id,
        workspaceId: row!.workspaceId,
        actorUserId: row!.actorUserId,
        category: row!.category,
        action: row!.action,
        targetType: row!.targetType,
        targetId: row!.targetId,
        metadata: safeJsonParse(row!.metadataJson),
        createdAt: row!.createdAt,
      };
    },

    async listAuditEvents(workspaceId, limit = 50) {
      const rows = await db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.workspaceId, workspaceId))
        .orderBy(desc(auditEvents.createdAt))
        .limit(limit);
      return rows.map((row) => ({
        id: row.id,
        workspaceId: row.workspaceId,
        actorUserId: row.actorUserId,
        category: row.category,
        action: row.action,
        targetType: row.targetType,
        targetId: row.targetId,
        metadata: safeJsonParse(row.metadataJson),
        createdAt: row.createdAt,
      }));
    },

    async upsertCustomerWallet(input) {
      const now = new Date().toISOString();
      const createdAt = input.createdAt ?? now;
      const updatedAt = input.updatedAt ?? now;
      const updateSet: Partial<typeof customerWallets.$inferInsert> = {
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
        holdingsJson: JSON.stringify(input.holdings),
        updatedAt,
      };
      if (input.locale !== undefined) {
        updateSet.locale = input.locale;
      }
      if (input.onchainPolicy !== undefined) {
        updateSet.onchainPolicyJson = JSON.stringify(input.onchainPolicy);
      }
      const [row] = await db
        .insert(customerWallets)
        .values({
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
          holdingsJson: JSON.stringify(input.holdings),
          locale: input.locale ?? null,
          onchainPolicyJson: JSON.stringify(input.onchainPolicy ?? {}),
          createdAt,
          updatedAt,
        })
        .onConflictDoUpdate({
          target: customerWallets.customerId,
          set: updateSet,
        })
        .returning();
      return toCustomerWalletRecord(row!);
    },

    async getCustomerWallet(customerId) {
      const [row] = await db
        .select()
        .from(customerWallets)
        .where(eq(customerWallets.customerId, customerId));
      return row ? toCustomerWalletRecord(row) : null;
    },

    async getCustomerWalletByWhatsApp(whatsappUserId) {
      const [row] = await db
        .select()
        .from(customerWallets)
        .where(eq(customerWallets.whatsappUserId, whatsappUserId));
      return row ? toCustomerWalletRecord(row) : null;
    },

    async listCustomerWallets() {
      const rows = await db
        .select()
        .from(customerWallets)
        .orderBy(asc(customerWallets.createdAt), asc(customerWallets.customerId));
      return rows.map(toCustomerWalletRecord);
    },

    async getCustomerWalletByAddress(address) {
      const trimmed = address.trim();
      if (!trimmed) return null;
      const [row] = await db
        .select()
        .from(customerWallets)
        .where(
          or(
            eq(customerWallets.stellarAddress, trimmed),
            sql`lower(${customerWallets.arcAddress}) = lower(${trimmed})`
          )
        )
        .limit(1);
      return row ? toCustomerWalletRecord(row) : null;
    },

    async updateCustomerWalletPasskeyCounter(customerId, counter) {
      await db
        .update(customerWallets)
        .set({
          passkeyCounter: counter,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(customerWallets.customerId, customerId));
    },

    async updateCustomerWalletHoldings(customerId, holdings) {
      const [row] = await db
        .update(customerWallets)
        .set({
          holdingsJson: JSON.stringify(holdings),
          updatedAt: new Date().toISOString(),
        })
        .where(eq(customerWallets.customerId, customerId))
        .returning();
      return row ? toCustomerWalletRecord(row) : null;
    },

    async updateCustomerWalletLocale(customerId, locale) {
      const [row] = await db
        .update(customerWallets)
        .set({
          locale: locale.trim(),
          updatedAt: new Date().toISOString(),
        })
        .where(eq(customerWallets.customerId, customerId))
        .returning();
      return row ? toCustomerWalletRecord(row) : null;
    },

    async updateCustomerWalletOnchainPolicy(customerId, policy) {
      const [row] = await db
        .update(customerWallets)
        .set({
          onchainPolicyJson: JSON.stringify(policy),
          updatedAt: new Date().toISOString(),
        })
        .where(eq(customerWallets.customerId, customerId))
        .returning();
      return row ? toCustomerWalletRecord(row) : null;
    },

    async recordInboundDepositIfNew(input) {
      const normalized = normalizeInboundDepositRecord(input);
      const [inserted] = await db
        .insert(inboundDeposits)
        .values(normalized)
        .onConflictDoNothing()
        .returning();
      if (inserted) {
        return { record: toInboundDepositRecord(inserted), created: true };
      }
      const [existing] = await db
        .select()
        .from(inboundDeposits)
        .where(
          and(
            eq(inboundDeposits.network, normalized.network),
            eq(inboundDeposits.txHash, normalized.txHash),
            eq(inboundDeposits.logIndex, normalized.logIndex)
          )
        )
        .limit(1);
      if (!existing) {
        throw new Error(`UNIQUE constraint failed: inbound_deposits.id (${normalized.id})`);
      }
      return { record: toInboundDepositRecord(existing), created: false };
    },

    async markInboundDepositNotified(id, input) {
      const whatsappMessageId = input.whatsappMessageId ?? null;
      const [row] = await db
        .update(inboundDeposits)
        .set({
          notifiedAt: sql`COALESCE(${inboundDeposits.notifiedAt}, ${input.notifiedAt})`,
          whatsappMessageId: sql`COALESCE(${inboundDeposits.whatsappMessageId}, ${whatsappMessageId})`,
        })
        .where(eq(inboundDeposits.id, id))
        .returning();
      return row ? toInboundDepositRecord(row) : null;
    },

    async listInboundDeposits(customerId, limit = 50) {
      const rows = await db
        .select()
        .from(inboundDeposits)
        .where(eq(inboundDeposits.customerId, customerId))
        .orderBy(desc(inboundDeposits.createdAt), desc(inboundDeposits.id))
        .limit(Math.max(0, Math.trunc(limit)));
      return rows.map(toInboundDepositRecord);
    },

    async saveWalletApprovalSession(input) {
      const createdAt = input.createdAt ?? new Date().toISOString();
      const executionResultJson =
        input.executionResult === null ? null : JSON.stringify(input.executionResult);
      const updateSet: Partial<typeof walletApprovalSessions.$inferInsert> = {
        approvalId: input.approvalId,
        workspaceId: input.workspaceId,
        customerId: input.customerId,
        sessionKind: input.sessionKind,
        tokenHash: input.tokenHash,
        channelThreadId: input.channelThreadId,
        recipientDisplayName: input.recipientDisplayName,
        bankDisplayName: input.bankDisplayName,
        destinationCity: input.destinationCity,
        preparedJson: JSON.stringify(input.prepared),
        simulationJson: JSON.stringify(input.simulation),
        stepsJson: JSON.stringify(input.steps),
        executionResultJson,
        expiresAt: input.expiresAt,
        consumedAt: input.consumedAt,
      };
      if (input.locale !== undefined) {
        updateSet.locale = input.locale;
      }
      const [row] = await db
        .insert(walletApprovalSessions)
        .values({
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
          preparedJson: JSON.stringify(input.prepared),
          simulationJson: JSON.stringify(input.simulation),
          stepsJson: JSON.stringify(input.steps),
          executionResultJson,
          locale: input.locale ?? null,
          expiresAt: input.expiresAt,
          consumedAt: input.consumedAt,
          createdAt,
        })
        .onConflictDoUpdate({
          target: walletApprovalSessions.intentId,
          set: updateSet,
        })
        .returning();
      return toWalletApprovalSessionRecord(row!);
    },

    async getWalletApprovalSession(intentId) {
      const [row] = await db
        .select()
        .from(walletApprovalSessions)
        .where(eq(walletApprovalSessions.intentId, intentId));
      return row ? toWalletApprovalSessionRecord(row) : null;
    },

    async consumeWalletApprovalSession(input) {
      const updateValues: {
        consumedAt: string;
        executionResultJson?: string | null;
      } = {
        consumedAt: input.nowIso,
      };
      if (input.executionResult !== undefined) {
        updateValues.executionResultJson =
          input.executionResult === null ? null : JSON.stringify(input.executionResult);
      }
      const [row] = await db
        .update(walletApprovalSessions)
        .set(updateValues)
        .where(
          and(
            eq(walletApprovalSessions.intentId, input.intentId),
            eq(walletApprovalSessions.tokenHash, input.tokenHash),
            isNull(walletApprovalSessions.consumedAt),
            gte(walletApprovalSessions.expiresAt, input.nowIso)
          )
        )
        .returning();
      return row ? toWalletApprovalSessionRecord(row) : null;
    },

    async updateWalletApprovalSessionExecution(intentId, executionResult) {
      const [row] = await db
        .update(walletApprovalSessions)
        .set({
          executionResultJson: JSON.stringify(executionResult),
        })
        .where(eq(walletApprovalSessions.intentId, intentId))
        .returning();
      return row ? toWalletApprovalSessionRecord(row) : null;
    },

    async saveFxConversion(input) {
      const now = new Date().toISOString();
      const createdAt = input.createdAt ?? now;
      const updatedAt = input.updatedAt ?? now;
      const [row] = await db
        .insert(fxConversions)
        .values({
          conversionId: input.conversionId,
          idempotencyKey: input.idempotencyKey,
          payloadJson: JSON.stringify(input.payload),
          createdAt,
          updatedAt,
        })
        .onConflictDoUpdate({
          target: fxConversions.conversionId,
          set: {
            idempotencyKey: input.idempotencyKey,
            payloadJson: JSON.stringify(input.payload),
            updatedAt,
          },
        })
        .returning();
      return toFxConversionStoreRecord(row!);
    },

    async getFxConversion(conversionId) {
      const [row] = await db
        .select()
        .from(fxConversions)
        .where(eq(fxConversions.conversionId, conversionId));
      return row ? toFxConversionStoreRecord(row) : null;
    },

    async getFxConversionByIdempotencyKey(idempotencyKey) {
      const [row] = await db
        .select()
        .from(fxConversions)
        .where(eq(fxConversions.idempotencyKey, idempotencyKey));
      return row ? toFxConversionStoreRecord(row) : null;
    },

    async listFxConversions(limit = 50) {
      const rows = await db
        .select()
        .from(fxConversions)
        .orderBy(desc(fxConversions.updatedAt), desc(fxConversions.createdAt))
        .limit(limit);
      return rows.map(toFxConversionStoreRecord);
    },

    async upsertCustomerCompliance(input) {
      const now = new Date().toISOString();
      const createdAt = input.createdAt ?? now;
      const updatedAt = input.updatedAt ?? now;
      const updateSet: Record<string, unknown> = {
        diditSessionId: sql`COALESCE(excluded.didit_session_id, ${customerCompliance.diditSessionId})`,
        fullName: sql`COALESCE(excluded.full_name, ${customerCompliance.fullName})`,
        documentNumber: sql`COALESCE(excluded.document_number, ${customerCompliance.documentNumber})`,
        countryCode: sql`COALESCE(excluded.country_code, ${customerCompliance.countryCode})`,
        lastTransactionId: sql`COALESCE(excluded.last_transaction_id, ${customerCompliance.lastTransactionId})`,
        lastTransactionStatus: sql`COALESCE(excluded.last_transaction_status, ${customerCompliance.lastTransactionStatus})`,
        lastTransactionScore: sql`COALESCE(excluded.last_transaction_score, ${customerCompliance.lastTransactionScore})`,
        updatedAt,
      };
      if (input.kycStatus !== undefined) {
        updateSet.kycStatus = input.kycStatus;
      }
      if (input.lastTransactionRules !== undefined) {
        updateSet.lastTransactionRulesJson = JSON.stringify(input.lastTransactionRules);
      }
      if (input.walletAlerts !== undefined) {
        updateSet.walletAlertsJson = JSON.stringify(input.walletAlerts);
      }
      const [row] = await db
        .insert(customerCompliance)
        .values({
          customerId: input.customerId,
          diditSessionId: input.diditSessionId ?? null,
          kycStatus: input.kycStatus ?? 'not_started',
          fullName: input.fullName ?? null,
          documentNumber: input.documentNumber ?? null,
          countryCode: input.countryCode ?? null,
          lastTransactionId: input.lastTransactionId ?? null,
          lastTransactionStatus: input.lastTransactionStatus ?? null,
          lastTransactionScore: input.lastTransactionScore ?? null,
          lastTransactionRulesJson: JSON.stringify(input.lastTransactionRules ?? []),
          walletAlertsJson: JSON.stringify(input.walletAlerts ?? []),
          createdAt,
          updatedAt,
        })
        .onConflictDoUpdate({
          target: customerCompliance.customerId,
          set: updateSet,
        })
        .returning();
      return toCustomerComplianceRecord(row!);
    },

    async getCustomerCompliance(customerId) {
      const [row] = await db
        .select()
        .from(customerCompliance)
        .where(eq(customerCompliance.customerId, customerId));
      return row ? toCustomerComplianceRecord(row) : null;
    },

    async saveClaimablePaymentLink(input) {
      const now = new Date().toISOString();
      const id = input.id ?? `cpl_${crypto.randomUUID().slice(0, 12)}`;
      const createdAt = input.createdAt ?? now;
      const updatedAt = input.updatedAt ?? now;
      const updateSet: Partial<typeof claimablePaymentLinks.$inferInsert> = {
        workspaceId: input.workspaceId,
        senderCustomerId: input.senderCustomerId,
        claimCodeHash: input.claimCodeHash,
        amountCents: input.amountCents,
        expiresAt: input.expiresAt,
        updatedAt,
      };
      if (input.kind !== undefined) updateSet.kind = input.kind;
      if (input.recipientHint !== undefined) updateSet.recipientHint = input.recipientHint;
      if (input.assetCode !== undefined) updateSet.assetCode = input.assetCode.trim().toUpperCase();
      if (input.currency !== undefined) updateSet.currency = input.currency.trim().toUpperCase();
      if (input.escrowMode !== undefined) updateSet.escrowMode = input.escrowMode;
      if (input.onchainEscrowId !== undefined) updateSet.onchainEscrowId = input.onchainEscrowId;
      if (input.status !== undefined) updateSet.status = input.status;
      if (input.txHash !== undefined) updateSet.txHash = input.txHash;
      if (input.claimTxHash !== undefined) updateSet.claimTxHash = input.claimTxHash;
      if (input.claimedByCustomerId !== undefined) {
        updateSet.claimedByCustomerId = input.claimedByCustomerId;
      }
      const [row] = await db
        .insert(claimablePaymentLinks)
        .values({
          id,
          workspaceId: input.workspaceId,
          senderCustomerId: input.senderCustomerId,
          kind: input.kind ?? 'claimable_link',
          claimCodeHash: input.claimCodeHash,
          recipientHint: input.recipientHint ?? null,
          assetCode: input.assetCode !== undefined ? input.assetCode.trim().toUpperCase() : 'USDC',
          amountCents: input.amountCents,
          currency: input.currency !== undefined ? input.currency.trim().toUpperCase() : 'USD',
          escrowMode: input.escrowMode ?? 'soroban_escrow',
          onchainEscrowId: input.onchainEscrowId ?? null,
          status: input.status ?? 'staged',
          txHash: input.txHash ?? null,
          claimTxHash: input.claimTxHash ?? null,
          claimedByCustomerId: input.claimedByCustomerId ?? null,
          expiresAt: input.expiresAt,
          createdAt,
          updatedAt,
        })
        .onConflictDoUpdate({
          target: claimablePaymentLinks.id,
          set: updateSet,
        })
        .returning();
      return toClaimablePaymentLinkRecord(row!);
    },

    async getClaimablePaymentLink(id) {
      const [row] = await db
        .select()
        .from(claimablePaymentLinks)
        .where(eq(claimablePaymentLinks.id, id));
      return row ? toClaimablePaymentLinkRecord(row) : null;
    },

    async getClaimablePaymentLinkByCodeHash(codeHash) {
      const [row] = await db
        .select()
        .from(claimablePaymentLinks)
        .where(eq(claimablePaymentLinks.claimCodeHash, codeHash));
      return row ? toClaimablePaymentLinkRecord(row) : null;
    },

    async listClaimablePaymentLinks(senderCustomerId, limit = 50) {
      const safeLimit = Math.max(0, Math.trunc(limit));
      if (safeLimit === 0) return [];
      const rows = await db
        .select()
        .from(claimablePaymentLinks)
        .where(eq(claimablePaymentLinks.senderCustomerId, senderCustomerId))
        .orderBy(desc(claimablePaymentLinks.createdAt), desc(claimablePaymentLinks.id))
        .limit(safeLimit);
      return rows.map(toClaimablePaymentLinkRecord);
    },

    async updateClaimablePaymentLinkStatus(id, patch) {
      const updateSet: Partial<typeof claimablePaymentLinks.$inferInsert> = {
        updatedAt: patch.updatedAt ?? new Date().toISOString(),
      };
      if (patch.status !== undefined) updateSet.status = patch.status;
      if (patch.escrowMode !== undefined) updateSet.escrowMode = patch.escrowMode;
      if (patch.onchainEscrowId !== undefined) updateSet.onchainEscrowId = patch.onchainEscrowId;
      if (patch.txHash !== undefined) updateSet.txHash = patch.txHash;
      if (patch.claimTxHash !== undefined) updateSet.claimTxHash = patch.claimTxHash;
      if (patch.claimedByCustomerId !== undefined) {
        updateSet.claimedByCustomerId = patch.claimedByCustomerId;
      }
      if (patch.expiresAt !== undefined) updateSet.expiresAt = patch.expiresAt;
      const [row] = await db
        .update(claimablePaymentLinks)
        .set(updateSet)
        .where(eq(claimablePaymentLinks.id, id))
        .returning();
      return row ? toClaimablePaymentLinkRecord(row) : null;
    },

    async upsertWalletGuardian(input) {
      const now = new Date().toISOString();
      const id = input.id ?? `grd_${crypto.randomUUID().slice(0, 12)}`;
      const createdAt = input.createdAt ?? now;
      const updatedAt = input.updatedAt ?? now;
      const updateSet: Partial<typeof walletGuardians.$inferInsert> = {
        customerId: input.customerId,
        guardianLabel: input.guardianLabel,
        signerKey: input.signerKey,
        updatedAt,
      };
      if (input.guardianWaId !== undefined) updateSet.guardianWaId = input.guardianWaId;
      if (input.policyType !== undefined) updateSet.policyType = input.policyType;
      if (input.contextRuleId !== undefined) updateSet.contextRuleId = input.contextRuleId;
      if (input.weight !== undefined) updateSet.weight = input.weight;
      if (input.status !== undefined) updateSet.status = input.status;
      if (input.recoveryStatus !== undefined) updateSet.recoveryStatus = input.recoveryStatus;
      if (input.recoveryUnlockAt !== undefined) updateSet.recoveryUnlockAt = input.recoveryUnlockAt;
      if (input.recoveryNewPasskeySpki !== undefined) {
        updateSet.recoveryNewPasskeySpki = input.recoveryNewPasskeySpki;
      }
      const [row] = await db
        .insert(walletGuardians)
        .values({
          id,
          customerId: input.customerId,
          guardianLabel: input.guardianLabel,
          guardianWaId: input.guardianWaId ?? null,
          signerKey: input.signerKey,
          policyType: input.policyType ?? 'threshold',
          contextRuleId: input.contextRuleId ?? null,
          weight: input.weight ?? 1,
          status: input.status ?? 'pending',
          recoveryStatus: input.recoveryStatus ?? null,
          recoveryUnlockAt: input.recoveryUnlockAt ?? null,
          recoveryNewPasskeySpki: input.recoveryNewPasskeySpki ?? null,
          createdAt,
          updatedAt,
        })
        .onConflictDoUpdate({
          target: walletGuardians.id,
          set: updateSet,
        })
        .returning();
      return toWalletGuardianRecord(row!);
    },

    async listWalletGuardians(customerId) {
      const rows = await db
        .select()
        .from(walletGuardians)
        .where(eq(walletGuardians.customerId, customerId))
        .orderBy(asc(walletGuardians.createdAt), asc(walletGuardians.id));
      return rows.map(toWalletGuardianRecord);
    },

    async updateWalletGuardianStatus(id, patch) {
      const updateSet: Partial<typeof walletGuardians.$inferInsert> = {
        updatedAt: patch.updatedAt ?? new Date().toISOString(),
      };
      if (patch.guardianLabel !== undefined) updateSet.guardianLabel = patch.guardianLabel;
      if (patch.guardianWaId !== undefined) updateSet.guardianWaId = patch.guardianWaId;
      if (patch.signerKey !== undefined) updateSet.signerKey = patch.signerKey;
      if (patch.policyType !== undefined) updateSet.policyType = patch.policyType;
      if (patch.contextRuleId !== undefined) updateSet.contextRuleId = patch.contextRuleId;
      if (patch.weight !== undefined) updateSet.weight = patch.weight;
      if (patch.status !== undefined) updateSet.status = patch.status;
      if (patch.recoveryStatus !== undefined) updateSet.recoveryStatus = patch.recoveryStatus;
      if (patch.recoveryUnlockAt !== undefined) updateSet.recoveryUnlockAt = patch.recoveryUnlockAt;
      if (patch.recoveryNewPasskeySpki !== undefined) {
        updateSet.recoveryNewPasskeySpki = patch.recoveryNewPasskeySpki;
      }
      const [row] = await db
        .update(walletGuardians)
        .set(updateSet)
        .where(eq(walletGuardians.id, id))
        .returning();
      return row ? toWalletGuardianRecord(row) : null;
    },

    async saveAnchorSession(input) {
      const now = new Date().toISOString();
      const id = input.id ?? `anc_${crypto.randomUUID().slice(0, 12)}`;
      const createdAt = input.createdAt ?? now;
      const updatedAt = input.updatedAt ?? now;
      const updateSet: Partial<typeof anchorSessions.$inferInsert> = {
        customerId: input.customerId,
        workspaceId: input.workspaceId,
        anchorDomain: input.anchorDomain,
        kind: input.kind,
        expiresAt: input.expiresAt,
        updatedAt,
      };
      if (input.externalTxId !== undefined) updateSet.externalTxId = input.externalTxId;
      if (input.interactiveUrl !== undefined) updateSet.interactiveUrl = input.interactiveUrl;
      if (input.assetCode !== undefined) updateSet.assetCode = input.assetCode.trim().toUpperCase();
      if (input.amountCents !== undefined) updateSet.amountCents = input.amountCents;
      if (input.status !== undefined) updateSet.status = input.status;
      if (input.memo !== undefined) updateSet.memo = input.memo;
      if (input.stellarTxHash !== undefined) updateSet.stellarTxHash = input.stellarTxHash;
      const [row] = await db
        .insert(anchorSessions)
        .values({
          id,
          customerId: input.customerId,
          workspaceId: input.workspaceId,
          anchorDomain: input.anchorDomain,
          kind: input.kind,
          externalTxId: input.externalTxId ?? null,
          interactiveUrl: input.interactiveUrl ?? null,
          assetCode: input.assetCode !== undefined ? input.assetCode.trim().toUpperCase() : 'USD',
          amountCents: input.amountCents ?? 0,
          status: input.status ?? 'initiated',
          memo: input.memo ?? null,
          stellarTxHash: input.stellarTxHash ?? null,
          expiresAt: input.expiresAt,
          createdAt,
          updatedAt,
        })
        .onConflictDoUpdate({
          target: anchorSessions.id,
          set: updateSet,
        })
        .returning();
      return toAnchorSessionRecord(row!);
    },

    async getAnchorSession(id) {
      const [row] = await db.select().from(anchorSessions).where(eq(anchorSessions.id, id));
      return row ? toAnchorSessionRecord(row) : null;
    },

    async listAnchorSessions(customerId, limit = 50) {
      const safeLimit = Math.max(0, Math.trunc(limit));
      if (safeLimit === 0) return [];
      const rows = await db
        .select()
        .from(anchorSessions)
        .where(eq(anchorSessions.customerId, customerId))
        .orderBy(desc(anchorSessions.createdAt), desc(anchorSessions.id))
        .limit(safeLimit);
      return rows.map(toAnchorSessionRecord);
    },

    async updateAnchorSessionStatus(id, patch) {
      const updateSet: Partial<typeof anchorSessions.$inferInsert> = {
        updatedAt: patch.updatedAt ?? new Date().toISOString(),
      };
      if (patch.status !== undefined) updateSet.status = patch.status;
      if (patch.externalTxId !== undefined) updateSet.externalTxId = patch.externalTxId;
      if (patch.interactiveUrl !== undefined) updateSet.interactiveUrl = patch.interactiveUrl;
      if (patch.assetCode !== undefined) updateSet.assetCode = patch.assetCode.trim().toUpperCase();
      if (patch.amountCents !== undefined) updateSet.amountCents = patch.amountCents;
      if (patch.memo !== undefined) updateSet.memo = patch.memo;
      if (patch.stellarTxHash !== undefined) updateSet.stellarTxHash = patch.stellarTxHash;
      if (patch.expiresAt !== undefined) updateSet.expiresAt = patch.expiresAt;
      const [row] = await db
        .update(anchorSessions)
        .set(updateSet)
        .where(eq(anchorSessions.id, id))
        .returning();
      return row ? toAnchorSessionRecord(row) : null;
    },

    async upsertYieldPosition(input) {
      const now = new Date().toISOString();
      const id = input.id ?? `yld_${crypto.randomUUID().slice(0, 12)}`;
      const createdAt = input.createdAt ?? now;
      const updatedAt = input.updatedAt ?? now;
      const updateSet: Partial<typeof yieldPositions.$inferInsert> = {
        protocol: input.protocol,
        updatedAt,
      };
      if (input.assetCode !== undefined) updateSet.assetCode = input.assetCode.trim().toUpperCase();
      if (input.principalUnits !== undefined) updateSet.principalUnits = input.principalUnits;
      if (input.sharesUnits !== undefined) updateSet.sharesUnits = input.sharesUnits;
      if (input.usdEquivalentCents !== undefined) {
        updateSet.usdEquivalentCents = input.usdEquivalentCents;
      }
      if (input.apyBps !== undefined) updateSet.apyBps = input.apyBps;
      if (input.lastTxHash !== undefined) updateSet.lastTxHash = input.lastTxHash;
      const [row] = await db
        .insert(yieldPositions)
        .values({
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
          createdAt,
          updatedAt,
        })
        .onConflictDoUpdate({
          target: [yieldPositions.customerId, yieldPositions.vaultAddress],
          set: updateSet,
        })
        .returning();
      return toYieldPositionRecord(row!);
    },

    async listYieldPositions(customerId) {
      const rows = await db
        .select()
        .from(yieldPositions)
        .where(eq(yieldPositions.customerId, customerId))
        .orderBy(desc(yieldPositions.updatedAt), desc(yieldPositions.id));
      return rows.map(toYieldPositionRecord);
    },

    async createFxRateAlert(input) {
      const now = new Date().toISOString();
      const id = input.id ?? `fxa_${crypto.randomUUID().slice(0, 12)}`;
      const createdAt = input.createdAt ?? now;
      const updatedAt = input.updatedAt ?? now;
      const [row] = await db
        .insert(fxRateAlerts)
        .values({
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
          createdAt,
          updatedAt,
        })
        .returning();
      return toFxRateAlertRecord(row!);
    },

    async listFxRateAlerts(filter) {
      const conditions = [];
      if (filter?.customerId !== undefined) {
        conditions.push(eq(fxRateAlerts.customerId, filter.customerId));
      }
      if (filter?.status !== undefined) {
        conditions.push(eq(fxRateAlerts.status, filter.status));
      }
      if (filter?.baseCurrency !== undefined) {
        conditions.push(eq(fxRateAlerts.baseCurrency, filter.baseCurrency.trim().toUpperCase()));
      }
      if (filter?.quoteCurrency !== undefined) {
        conditions.push(eq(fxRateAlerts.quoteCurrency, filter.quoteCurrency.trim().toUpperCase()));
      }
      const query = db.select().from(fxRateAlerts);
      const rows = await (conditions.length > 0 ? query.where(and(...conditions)) : query).orderBy(
        desc(fxRateAlerts.createdAt),
        desc(fxRateAlerts.id)
      );
      return rows.map(toFxRateAlertRecord);
    },

    async updateFxRateAlert(id, patch) {
      const updateSet: Partial<typeof fxRateAlerts.$inferInsert> = {
        updatedAt: patch.updatedAt ?? new Date().toISOString(),
      };
      if (patch.whatsappUserId !== undefined) updateSet.whatsappUserId = patch.whatsappUserId;
      if (patch.direction !== undefined) updateSet.direction = patch.direction;
      if (patch.targetRateMicros !== undefined) updateSet.targetRateMicros = patch.targetRateMicros;
      if (patch.status !== undefined) updateSet.status = patch.status;
      if (patch.cooldownUntil !== undefined) updateSet.cooldownUntil = patch.cooldownUntil;
      if (patch.lastTriggeredAt !== undefined) updateSet.lastTriggeredAt = patch.lastTriggeredAt;
      const [row] = await db
        .update(fxRateAlerts)
        .set(updateSet)
        .where(eq(fxRateAlerts.id, id))
        .returning();
      return row ? toFxRateAlertRecord(row) : null;
    },

    async upsertBeneficiary(input) {
      const now = new Date().toISOString();
      const id = input.id ?? `ben_${crypto.randomUUID().slice(0, 12)}`;
      const createdAt = input.createdAt ?? now;
      const updatedAt = input.updatedAt ?? now;
      const countryCode = input.countryCode.trim().toUpperCase();
      const updateSet: Partial<typeof beneficiaries.$inferInsert> = {
        workspaceId: input.workspaceId,
        customerId: input.customerId,
        fullName: input.fullName,
        countryCode,
        updatedAt,
      };
      if (input.city !== undefined) updateSet.city = input.city;
      if (input.deliveryRail !== undefined) updateSet.deliveryRail = input.deliveryRail;
      if (input.bankCode !== undefined) updateSet.bankCode = input.bankCode;
      if (input.bankName !== undefined) updateSet.bankName = input.bankName;
      if (input.accountType !== undefined) updateSet.accountType = input.accountType;
      if (input.accountNumber !== undefined) updateSet.accountNumber = input.accountNumber;
      if (input.documentId !== undefined) updateSet.documentId = input.documentId;
      if (input.walletProvider !== undefined) updateSet.walletProvider = input.walletProvider;
      if (input.phoneNumber !== undefined) updateSet.phoneNumber = input.phoneNumber;
      if (input.pickupPartner !== undefined) updateSet.pickupPartner = input.pickupPartner;
      if (input.metadata !== undefined) updateSet.metadataJson = JSON.stringify(input.metadata);
      if (input.lastUsedAt !== undefined) updateSet.lastUsedAt = input.lastUsedAt;
      const [row] = await db
        .insert(beneficiaries)
        .values({
          id,
          workspaceId: input.workspaceId,
          customerId: input.customerId,
          fullName: input.fullName,
          countryCode,
          city: input.city ?? null,
          deliveryRail: input.deliveryRail ?? 'bank_deposit',
          bankCode: input.bankCode ?? null,
          bankName: input.bankName ?? null,
          accountType: input.accountType ?? null,
          accountNumber: input.accountNumber ?? null,
          documentId: input.documentId ?? null,
          walletProvider: input.walletProvider ?? null,
          phoneNumber: input.phoneNumber ?? null,
          pickupPartner: input.pickupPartner ?? null,
          metadataJson: JSON.stringify(input.metadata ?? {}),
          lastUsedAt: input.lastUsedAt ?? null,
          createdAt,
          updatedAt,
        })
        .onConflictDoUpdate({
          target: beneficiaries.id,
          set: updateSet,
        })
        .returning();
      return toBeneficiaryRecord(row!);
    },

    async getBeneficiary(id) {
      const [row] = await db.select().from(beneficiaries).where(eq(beneficiaries.id, id));
      return row ? toBeneficiaryRecord(row) : null;
    },

    async listBeneficiaries(customerId, workspaceId) {
      const cond =
        workspaceId !== undefined
          ? and(
              eq(beneficiaries.customerId, customerId),
              eq(beneficiaries.workspaceId, workspaceId)
            )
          : eq(beneficiaries.customerId, customerId);
      const rows = await db
        .select()
        .from(beneficiaries)
        .where(cond)
        .orderBy(
          desc(beneficiaries.lastUsedAt),
          desc(beneficiaries.updatedAt),
          desc(beneficiaries.id)
        );
      return rows.map(toBeneficiaryRecord);
    },

    async deleteBeneficiary(id, customerId) {
      const deleted = await db
        .delete(beneficiaries)
        .where(and(eq(beneficiaries.id, id), eq(beneficiaries.customerId, customerId)))
        .returning({ id: beneficiaries.id });
      return deleted.length > 0;
    },

    async touchBeneficiaryUsed(id, usedAt) {
      const ts = usedAt ?? new Date().toISOString();
      const [row] = await db
        .update(beneficiaries)
        .set({
          lastUsedAt: ts,
          updatedAt: ts,
        })
        .where(eq(beneficiaries.id, id))
        .returning();
      return row ? toBeneficiaryRecord(row) : null;
    },

    async saveRemittanceSettlement(input) {
      const now = new Date().toISOString();
      const settlementId = input.settlementId ?? `stl_${crypto.randomUUID().slice(0, 12)}`;
      const referenceCode =
        input.referenceCode?.trim() ||
        `FX-${crypto.randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase()}`;
      const [inserted] = await db
        .insert(remittanceSettlements)
        .values({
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
          metadataJson: JSON.stringify(input.metadata ?? {}),
          createdAt: input.createdAt ?? now,
          updatedAt: input.updatedAt ?? now,
        })
        .onConflictDoNothing()
        .returning();
      if (inserted) {
        return toRemittanceSettlementRecord(inserted);
      }
      const [existing] = await db
        .select()
        .from(remittanceSettlements)
        .where(eq(remittanceSettlements.idempotencyKey, input.idempotencyKey))
        .limit(1);
      if (!existing) {
        throw new Error(
          `UNIQUE constraint failed: remittance_settlements (${settlementId} / ${referenceCode})`
        );
      }
      return toRemittanceSettlementRecord(existing);
    },

    async getRemittanceSettlement(settlementId) {
      const [row] = await db
        .select()
        .from(remittanceSettlements)
        .where(eq(remittanceSettlements.settlementId, settlementId));
      return row ? toRemittanceSettlementRecord(row) : null;
    },

    async getRemittanceSettlementByReference(referenceCode) {
      const [row] = await db
        .select()
        .from(remittanceSettlements)
        .where(eq(remittanceSettlements.referenceCode, referenceCode.trim()));
      return row ? toRemittanceSettlementRecord(row) : null;
    },

    async getRemittanceSettlementByIdempotencyKey(idempotencyKey) {
      const [row] = await db
        .select()
        .from(remittanceSettlements)
        .where(eq(remittanceSettlements.idempotencyKey, idempotencyKey));
      return row ? toRemittanceSettlementRecord(row) : null;
    },

    async listRemittanceSettlements(customerId, limit = 50) {
      const safeLimit = Math.max(0, Math.trunc(limit));
      if (safeLimit === 0) return [];
      const rows = await db
        .select()
        .from(remittanceSettlements)
        .where(eq(remittanceSettlements.customerId, customerId))
        .orderBy(desc(remittanceSettlements.createdAt), desc(remittanceSettlements.settlementId))
        .limit(safeLimit);
      return rows.map(toRemittanceSettlementRecord);
    },

    async updateRemittanceSettlement(settlementId, patch) {
      const updateSet: Partial<typeof remittanceSettlements.$inferInsert> = {
        updatedAt: patch.updatedAt ?? new Date().toISOString(),
      };
      if (patch.beneficiaryId !== undefined) updateSet.beneficiaryId = patch.beneficiaryId;
      if (patch.deliveryRail !== undefined) updateSet.deliveryRail = patch.deliveryRail;
      if (patch.fxRate !== undefined) updateSet.fxRate = patch.fxRate;
      if (patch.sourceChain !== undefined) updateSet.sourceChain = patch.sourceChain;
      if (patch.walletTxHash !== undefined) updateSet.walletTxHash = patch.walletTxHash;
      if (patch.status !== undefined) updateSet.status = patch.status;
      if (patch.providerName !== undefined) updateSet.providerName = patch.providerName;
      if (patch.providerReference !== undefined) {
        updateSet.providerReference = patch.providerReference;
      }
      if (patch.receiptUrl !== undefined) updateSet.receiptUrl = patch.receiptUrl;
      if (patch.errorCode !== undefined) updateSet.errorCode = patch.errorCode;
      if (patch.errorMessage !== undefined) updateSet.errorMessage = patch.errorMessage;
      if (patch.metadata !== undefined) updateSet.metadataJson = JSON.stringify(patch.metadata);
      const [row] = await db
        .update(remittanceSettlements)
        .set(updateSet)
        .where(eq(remittanceSettlements.settlementId, settlementId))
        .returning();
      return row ? toRemittanceSettlementRecord(row) : null;
    },

    async saveServiceOrder(input) {
      const now = new Date().toISOString();
      const id = input.id ?? `ord_${crypto.randomUUID().slice(0, 12)}`;
      const receiptCode =
        input.receiptCode?.trim() ||
        `RCP-${crypto.randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase()}`;
      const [inserted] = await db
        .insert(serviceOrders)
        .values({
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
          metadataJson: JSON.stringify(input.metadata ?? {}),
          createdAt: input.createdAt ?? now,
          updatedAt: input.updatedAt ?? now,
        })
        .onConflictDoNothing()
        .returning();
      if (inserted) {
        return toServiceOrderRecord(inserted);
      }
      const [existing] = await db
        .select()
        .from(serviceOrders)
        .where(eq(serviceOrders.idempotencyKey, input.idempotencyKey))
        .limit(1);
      if (!existing) {
        throw new Error(`UNIQUE constraint failed: service_orders (${id} / ${receiptCode})`);
      }
      return toServiceOrderRecord(existing);
    },

    async getServiceOrder(id) {
      const [row] = await db.select().from(serviceOrders).where(eq(serviceOrders.id, id));
      return row ? toServiceOrderRecord(row) : null;
    },

    async getServiceOrderByIdempotencyKey(idempotencyKey) {
      const [row] = await db
        .select()
        .from(serviceOrders)
        .where(eq(serviceOrders.idempotencyKey, idempotencyKey));
      return row ? toServiceOrderRecord(row) : null;
    },

    async listServiceOrders(customerId, kind, limit = 50) {
      const safeLimit = Math.max(0, Math.trunc(limit));
      if (safeLimit === 0) return [];
      const cond =
        kind !== undefined
          ? and(eq(serviceOrders.customerId, customerId), eq(serviceOrders.kind, kind))
          : eq(serviceOrders.customerId, customerId);
      const rows = await db
        .select()
        .from(serviceOrders)
        .where(cond)
        .orderBy(desc(serviceOrders.createdAt), desc(serviceOrders.id))
        .limit(safeLimit);
      return rows.map(toServiceOrderRecord);
    },

    async updateServiceOrder(id, patch) {
      const updateSet: Partial<typeof serviceOrders.$inferInsert> = {
        updatedAt: patch.updatedAt ?? new Date().toISOString(),
      };
      if (patch.approvalId !== undefined) updateSet.approvalId = patch.approvalId;
      if (patch.walletTxHash !== undefined) updateSet.walletTxHash = patch.walletTxHash;
      if (patch.externalOrderId !== undefined) updateSet.externalOrderId = patch.externalOrderId;
      if (patch.status !== undefined) updateSet.status = patch.status;
      if (patch.metadata !== undefined) updateSet.metadataJson = JSON.stringify(patch.metadata);
      const [row] = await db
        .update(serviceOrders)
        .set(updateSet)
        .where(eq(serviceOrders.id, id))
        .returning();
      return row ? toServiceOrderRecord(row) : null;
    },

    async getOrCreateReferralCode(workspaceId, referrerCustomerId) {
      const [existing] = await db
        .select()
        .from(referrals)
        .where(
          and(
            eq(referrals.workspaceId, workspaceId),
            eq(referrals.referrerCustomerId, referrerCustomerId),
            eq(referrals.status, 'issued'),
            isNull(referrals.referredCustomerId)
          )
        )
        .orderBy(desc(referrals.createdAt), desc(referrals.id))
        .limit(1);
      if (existing) return toReferralRecord(existing);
      const now = new Date().toISOString();
      const [created] = await db
        .insert(referrals)
        .values({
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
        })
        .returning();
      return toReferralRecord(created!);
    },

    async getReferralByCode(code) {
      const normalized = code.trim().toUpperCase();
      if (!normalized) return null;
      const [row] = await db.select().from(referrals).where(eq(referrals.referralCode, normalized));
      return row ? toReferralRecord(row) : null;
    },

    async claimReferral(code, referredCustomerId) {
      const normalized = code.trim().toUpperCase();
      if (!normalized) return null;
      const [target] = await db
        .select()
        .from(referrals)
        .where(eq(referrals.referralCode, normalized))
        .limit(1);
      if (!target) return null;
      if (target.referrerCustomerId === referredCustomerId) return null;
      if (target.referredCustomerId === referredCustomerId) {
        return toReferralRecord(target);
      }
      if (target.status !== 'issued' || target.referredCustomerId !== null) {
        return null;
      }
      const [alreadyReferred] = await db
        .select({ id: referrals.id })
        .from(referrals)
        .where(eq(referrals.referredCustomerId, referredCustomerId))
        .limit(1);
      if (alreadyReferred) return null;
      const [updated] = await db
        .update(referrals)
        .set({
          referredCustomerId,
          status: 'claimed',
          updatedAt: new Date().toISOString(),
        })
        .where(
          and(
            eq(referrals.id, target.id),
            eq(referrals.status, 'issued'),
            isNull(referrals.referredCustomerId)
          )
        )
        .returning();
      return updated ? toReferralRecord(updated) : null;
    },

    async qualifyReferral(referredCustomerId, settlementId, rewardCents) {
      const [updated] = await db
        .update(referrals)
        .set({
          status: 'qualified',
          qualifyingSettlementId: settlementId,
          rewardCents,
          updatedAt: new Date().toISOString(),
        })
        .where(
          and(eq(referrals.referredCustomerId, referredCustomerId), eq(referrals.status, 'claimed'))
        )
        .returning();
      if (updated) return toReferralRecord(updated);
      const [existing] = await db
        .select()
        .from(referrals)
        .where(
          and(
            eq(referrals.referredCustomerId, referredCustomerId),
            eq(referrals.qualifyingSettlementId, settlementId)
          )
        )
        .limit(1);
      return existing ? toReferralRecord(existing) : null;
    },

    async listReferralsByReferrer(referrerCustomerId) {
      const rows = await db
        .select()
        .from(referrals)
        .where(eq(referrals.referrerCustomerId, referrerCustomerId))
        .orderBy(desc(referrals.createdAt), desc(referrals.id));
      return rows.map(toReferralRecord);
    },

    async saveMcpStash(input) {
      const now = new Date().toISOString();
      const stashId = input.stashId ?? `stash_${crypto.randomUUID().slice(0, 12)}`;
      const contentType = input.contentType ?? 'application/json';
      const totalBytes = input.totalBytes ?? new TextEncoder().encode(input.payloadText).byteLength;
      const createdAt = input.createdAt ?? now;
      const [row] = await db
        .insert(mcpStashes)
        .values({
          stashId,
          workspaceId: input.workspaceId,
          actorId: input.actorId,
          sessionId: input.sessionId ?? null,
          toolName: input.toolName,
          contentType,
          totalBytes,
          payloadText: input.payloadText,
          expiresAt: input.expiresAt,
          createdAt,
        })
        .onConflictDoUpdate({
          target: mcpStashes.stashId,
          set: {
            workspaceId: input.workspaceId,
            actorId: input.actorId,
            sessionId: input.sessionId ?? null,
            toolName: input.toolName,
            contentType,
            totalBytes,
            payloadText: input.payloadText,
            expiresAt: input.expiresAt,
          },
        })
        .returning();
      return toMcpStashRecord(row!);
    },

    async getMcpStash(stashId, workspaceId) {
      const [row] = await db
        .select()
        .from(mcpStashes)
        .where(and(eq(mcpStashes.stashId, stashId), eq(mcpStashes.workspaceId, workspaceId)));
      return row ? toMcpStashRecord(row) : null;
    },

    async getMcpLoopState(sessionKey) {
      const [row] = await db
        .select()
        .from(mcpLoopState)
        .where(eq(mcpLoopState.sessionKey, sessionKey));
      return row ? toMcpLoopStateRecord(row) : null;
    },

    async upsertMcpLoopState(input) {
      const updatedAt = input.updatedAt ?? new Date().toISOString();
      const updateSet: Partial<typeof mcpLoopState.$inferInsert> = {
        lastFingerprint: input.lastFingerprint,
        consecutiveCount: input.consecutiveCount,
        updatedAt,
      };
      if (input.lastOk !== undefined) updateSet.lastOk = input.lastOk;
      const [row] = await db
        .insert(mcpLoopState)
        .values({
          sessionKey: input.sessionKey,
          lastFingerprint: input.lastFingerprint,
          consecutiveCount: input.consecutiveCount,
          lastOk: input.lastOk ?? true,
          updatedAt,
        })
        .onConflictDoUpdate({
          target: mcpLoopState.sessionKey,
          set: updateSet,
        })
        .returning();
      return toMcpLoopStateRecord(row!);
    },

    async saveSessionDelegation(input) {
      const now = new Date().toISOString();
      const id = input.id ?? `del_${crypto.randomUUID().slice(0, 12)}`;
      const createdAt = input.createdAt ?? now;
      const updatedAt = input.updatedAt ?? now;
      const updateSet: Partial<typeof sessionDelegations.$inferInsert> = {
        workspaceId: input.workspaceId,
        customerId: input.customerId,
        delegateLabel: input.delegateLabel,
        delegatePublicKey: input.delegatePublicKey,
        scopeKind: input.scopeKind,
        maxPerTxCents: input.maxPerTxCents,
        maxDailyCents: input.maxDailyCents,
        expiresAt: input.expiresAt,
        updatedAt,
      };
      if (input.spentTodayCents !== undefined) updateSet.spentTodayCents = input.spentTodayCents;
      if (input.spentDayIso !== undefined) updateSet.spentDayIso = input.spentDayIso;
      if (input.allowedCorridors !== undefined) {
        updateSet.allowedCorridorsJson = JSON.stringify(input.allowedCorridors);
      }
      if (input.contextRuleId !== undefined) updateSet.contextRuleId = input.contextRuleId;
      if (input.status !== undefined) updateSet.status = input.status;
      const [row] = await db
        .insert(sessionDelegations)
        .values({
          id,
          workspaceId: input.workspaceId,
          customerId: input.customerId,
          delegateLabel: input.delegateLabel,
          delegatePublicKey: input.delegatePublicKey,
          scopeKind: input.scopeKind,
          maxPerTxCents: input.maxPerTxCents,
          maxDailyCents: input.maxDailyCents,
          spentTodayCents: input.spentTodayCents ?? 0,
          spentDayIso: input.spentDayIso ?? null,
          allowedCorridorsJson: JSON.stringify(input.allowedCorridors ?? []),
          contextRuleId: input.contextRuleId ?? null,
          status: input.status ?? 'staged',
          expiresAt: input.expiresAt,
          createdAt,
          updatedAt,
        })
        .onConflictDoUpdate({
          target: sessionDelegations.id,
          set: updateSet,
        })
        .returning();
      return toSessionDelegationRecord(row!);
    },

    async getSessionDelegation(id) {
      const [row] = await db.select().from(sessionDelegations).where(eq(sessionDelegations.id, id));
      return row ? toSessionDelegationRecord(row) : null;
    },

    async listSessionDelegations(customerId) {
      const rows = await db
        .select()
        .from(sessionDelegations)
        .where(eq(sessionDelegations.customerId, customerId))
        .orderBy(desc(sessionDelegations.createdAt), desc(sessionDelegations.id));
      return rows.map(toSessionDelegationRecord);
    },

    async updateSessionDelegation(id, patch) {
      const updateSet: Partial<typeof sessionDelegations.$inferInsert> = {
        updatedAt: patch.updatedAt ?? new Date().toISOString(),
      };
      if (patch.delegateLabel !== undefined) updateSet.delegateLabel = patch.delegateLabel;
      if (patch.scopeKind !== undefined) updateSet.scopeKind = patch.scopeKind;
      if (patch.maxPerTxCents !== undefined) updateSet.maxPerTxCents = patch.maxPerTxCents;
      if (patch.maxDailyCents !== undefined) updateSet.maxDailyCents = patch.maxDailyCents;
      if (patch.spentTodayCents !== undefined) updateSet.spentTodayCents = patch.spentTodayCents;
      if (patch.spentDayIso !== undefined) updateSet.spentDayIso = patch.spentDayIso;
      if (patch.allowedCorridors !== undefined) {
        updateSet.allowedCorridorsJson = JSON.stringify(patch.allowedCorridors);
      }
      if (patch.contextRuleId !== undefined) updateSet.contextRuleId = patch.contextRuleId;
      if (patch.status !== undefined) updateSet.status = patch.status;
      if (patch.expiresAt !== undefined) updateSet.expiresAt = patch.expiresAt;
      const [row] = await db
        .update(sessionDelegations)
        .set(updateSet)
        .where(eq(sessionDelegations.id, id))
        .returning();
      return row ? toSessionDelegationRecord(row) : null;
    },

    async appendWhatsAppTurn(input) {
      const id = input.id ?? `wht_${crypto.randomUUID().slice(0, 12)}`;
      const createdAt = input.createdAt ?? new Date().toISOString();
      const [row] = await db
        .insert(whatsappTurnHistory)
        .values({
          id,
          workspaceId: input.workspaceId,
          channelThreadId: input.channelThreadId,
          role: input.role,
          content: input.content,
          metadataJson: JSON.stringify(input.metadata ?? {}),
          createdAt,
        })
        .returning();
      return toWhatsAppTurnRecord(row!);
    },

    async listWhatsAppTurnHistory(workspaceId, channelThreadId, limit = 50) {
      const safeLimit = Math.max(0, Math.trunc(limit));
      if (safeLimit === 0) return [];
      const rows = await db
        .select()
        .from(whatsappTurnHistory)
        .where(
          and(
            eq(whatsappTurnHistory.workspaceId, workspaceId),
            eq(whatsappTurnHistory.channelThreadId, channelThreadId)
          )
        )
        .orderBy(desc(whatsappTurnHistory.createdAt), sql`rowid DESC`)
        .limit(safeLimit);
      return mapReversed(rows, toWhatsAppTurnRecord);
    },
  };

  return store;
}
