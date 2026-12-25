import { and, asc, desc, eq, gte, isNull, or, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import {
  normalizeInboundDepositRecord,
  safeJsonParse,
  toCustomerComplianceRecord,
  toCustomerWalletRecord,
  toFxConversionStoreRecord,
  toInboundDepositRecord,
  toWalletApprovalSessionRecord,
} from './row-mappers';
import * as schema from './schema';
import {
  approvalIntents,
  auditEvents,
  channelIdentities,
  channelOtps,
  customerCompliance,
  customerWallets,
  fxConversions,
  inboundDeposits,
  opsItems,
  pendingApprovals,
  SCHEMA_DDL_STATEMENTS,
  users,
  walletApprovalSessions,
  workspaceMembers,
  workspaces,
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
          createdAt,
          updatedAt,
        })
        .onConflictDoUpdate({
          target: customerWallets.customerId,
          set: {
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
          },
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
          expiresAt: input.expiresAt,
          consumedAt: input.consumedAt,
          createdAt,
        })
        .onConflictDoUpdate({
          target: walletApprovalSessions.intentId,
          set: {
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
          },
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
  };

  return store;
}
