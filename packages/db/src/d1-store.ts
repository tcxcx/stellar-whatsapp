import {
  approvalReplacement,
  restoredFundingLink,
  DEFAULT_MERCHANT_EVENTS,
  stellarReceiptBinding,
} from './store';
import { receiptStatusOrder } from './schema';
import { draftPeriod, editedTerms } from './preparation';
import { auditFields } from './privacy';
import { matchesMerchantRefund } from './merchant-refunds';
import {
  merchantPaymentFailure,
  merchantReceiptTransition,
  replaceMerchantReceipt,
} from './merchant-receipts';
import {
  and,
  asc,
  desc,
  eq,
  exists,
  getTableColumns,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  not,
  or,
  sql,
} from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import {
  clampWalletCashflowListLimit,
  hasProtocolDetails,
  isDuplicateColumnError,
  isMerchantChargeStatus,
  isTreasuryCooldownSatisfied,
  isUniqueConstraintError,
  mapReversed,
  normalizeCashflowLocation,
  normalizeCreateMerchantChargeRecord,
  normalizeInboundDepositRecord,
  normalizeTreasuryNowIso,
  normalizeWalletCashflowEventInput,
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
  toMerchantChargeRecord,
  toMerchantReportScheduleRecord,
  toMerchantWebhookRecord,
  toReferralRecord,
  toRemittanceSettlementRecord,
  toSessionDelegationRecord,
  toTreasuryPolicyRecord,
  toTreasuryTransferRecord,
  toWalletApprovalSessionRecord,
  toWalletCashflowEventRecord,
  toWalletGuardianRecord,
  toWhatsAppTurnRecord,
  toYieldPositionRecord,
  validateSaveTreasuryTransferInput,
  validateUpsertTreasuryPolicyInput,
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
  mcpTokens,
  mcpStashes,
  merchantCharges,
  merchantReportSchedules,
  merchantWebhooks,
  opsItems,
  pendingApprovals,
  referrals,
  remittanceSettlements,
  FUNDED_CLAIM_SQL,
  OPEN_APPROVAL_SQL,
  OPEN_CLAIM_SQL,
  SCHEMA_DDL_STATEMENTS,
  SCHEMA_MIGRATION_ALTER_STATEMENTS,
  sessionDelegations,
  treasuryPolicies,
  treasuryTransfers,
  users,
  walletApprovalSessions,
  walletCashflowEvents,
  chainReceipts,
  stellarReceiptBindings,
  walletCashflowRemovals,
  walletCashflowInclusions,
  walletGuardians,
  whatsappTurnHistory,
  workspaceMembers,
  workspaces,
  yieldPositions,
} from './schema';
import {
  auditEventId,
  DEMO_USER_EMAIL,
  DEMO_USER_ID,
  DEMO_WORKSPACE_ID,
  effectiveSpentTodayCents,
  effectiveTreasuryDailySpentUsdCents,
  effectiveTreasuryWeeklySpentUsdCents,
  type HarnessStore,
  type InboundDepositRecord,
  merchantSalesTotal,
  type MerchantChargeRecord,
  type MerchantSalesTotal,
  newMerchantChargeId,
  requireOperationCurrency,
  toUtcDayIso,
  toUtcIsoWeek,
  type WalletCashflowLocation,
  type WalletInclusion,
  existingPaymentLink,
  PENDING_CLAIM_STATUSES,
  registrationChanges,
  registrationSnapshotFields,
} from './store';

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

function merchantSearchGlob(text: string) {
  const literal = Array.from(text, (char) => {
    if ('*?['.includes(char)) return '[' + char + ']';
    const lower = char.toLowerCase();
    const upper = char.toUpperCase();
    return lower !== upper && lower.length === 1 && upper.length === 1
      ? '[' + lower + upper + ']'
      : char;
  });
  return '*' + literal.join('') + '*';
}

function merchantRevision(c: MerchantChargeRecord) {
  const m = merchantCharges;
  return and(
    eq(m.id, c.id),
    eq(m.status, c.status),
    eq(m.metadataJson, JSON.stringify(c.metadata)),
    c.refundApprovalId ? eq(m.refundApprovalId, c.refundApprovalId) : isNull(m.refundApprovalId),
    c.txHash ? eq(m.txHash, c.txHash) : isNull(m.txHash),
    c.refundTxHash ? eq(m.refundTxHash, c.refundTxHash) : isNull(m.refundTxHash)
  );
}

function unusedMerchantTransaction(hash: string) {
  return sql`NOT EXISTS (SELECT 1 FROM merchant_charges WHERE lower(tx_hash)=${hash} OR lower(refund_tx_hash)=${hash})`;
}

function customerWalletAddress(address: string | typeof treasuryTransfers.sourceAddress) {
  return sql`(${customerWallets.stellarAddress} = ${address} or lower(${customerWallets.arcAddress}) = lower(${address}))`;
}

function currentDeposit(d: typeof inboundDeposits | InboundDepositRecord) {
  const r = walletCashflowRemovals;
  const c = walletCashflowEvents;
  return sql`(
    NOT EXISTS (
      SELECT 1 FROM ${r} WHERE ${r.network} = ${d.network} AND ${r.txHash} = ${d.txHash}
        AND ${r.logIndex} IN (-1, ${d.logIndex})
    ) OR EXISTS (
      SELECT 1 FROM ${c} WHERE ${c.network} = ${d.network} AND ${c.txHash} = ${d.txHash}
        AND ${c.logIndex} = ${d.logIndex} AND ${c.direction} = 'inflow' AND ${c.reorgedAt} IS NULL
        AND ${c.customerId} = ${d.customerId} AND ${c.workspaceId} = ${d.workspaceId}
        AND ${c.asset} = ${d.asset} AND ${c.amountMinor} = ${d.amountMinor}
        AND lower(${c.counterpartyAddress}) IS lower(${d.senderAddress})
        AND ((${c.kind} = 'income_inflow' AND ${c.category} != 'merchant_pos') OR ${c.kind} = 'refund_inflow')
    )
  )`;
}

function matchingCashflowRows(input: WalletCashflowLocation) {
  const c = walletCashflowEvents;
  const loc = normalizeCashflowLocation(input);
  return and(
    eq(c.network, loc.network),
    eq(c.txHash, loc.txHash),
    loc.logIndex < 0 ? undefined : inArray(c.logIndex, [-1, loc.logIndex])
  );
}

function paymentIsActive(intentId: string, customerId: string, txHash: string) {
  return sql`EXISTS (SELECT 1 FROM wallet_approval_sessions s
    WHERE s.intent_id=${intentId} AND s.customer_id=${customerId} AND s.consumed_at IS NOT NULL
      AND json_extract(s.execution_result_json,'$.txHash')=${txHash}
      AND json_extract(s.execution_result_json,'$.status') IN ('applying','approved','retry_projection'))`;
}

function blockingRemoval(input: WalletCashflowLocation) {
  const r = walletCashflowRemovals;
  const loc = normalizeCashflowLocation(input);
  return and(
    eq(r.network, loc.network),
    eq(r.txHash, loc.txHash),
    loc.logIndex < 0 ? undefined : inArray(r.logIndex, [-1, loc.logIndex]),
    loc.blockOrLedger === null
      ? undefined
      : or(isNull(r.blockOrLedger), gte(r.blockOrLedger, loc.blockOrLedger)),
    loc.blockHash === null
      ? undefined
      : or(
          eq(r.blockHash, ''),
          eq(r.blockHash, loc.blockHash),
          loc.blockOrLedger === null ? undefined : gt(r.blockOrLedger, loc.blockOrLedger)
        )
  );
}

const walletDebits = sql`(
  s.session_kind IN ('transfer','claimable_link','cctp_convert','yield_deposit','anchor_cashout')
    OR (s.session_kind='payment_request' AND json_extract(s.prepared_json,'$.actionMetadata.mode')='pay')
)`;
function walletSpendSince(owner: string | ReturnType<typeof sql>, since: string) {
  const debits = sql`s.customer_id = ${owner} AND s.consumed_at IS NOT NULL AND ${walletDebits}
    AND COALESCE(json_extract(s.execution_result_json,'$.status'),'') NOT IN ('failed','rejected','rejected_nonce_replayed','reversed','cancelled','reauthorization_required')`;
  const charge = sql`CASE WHEN COALESCE(json_extract(s.prepared_json,'$.intent.displayCurrency'),'USD')='USD'
    THEN json_extract(s.prepared_json,'$.intent.displayAmountCents')
    ELSE json_extract(s.prepared_json,'$.policyUsdCents') END`;
  return sql<number | null>`(
    (SELECT CASE WHEN COUNT(*)=COUNT(${charge}) THEN COALESCE(SUM(${charge}),0) END
       FROM wallet_approval_sessions s WHERE ${debits} AND s.consumed_at >= ${since})
    + (SELECT CASE WHEN COUNT(*)=COUNT(CASE WHEN r.send_currency='USD' THEN 1 END) THEN COALESCE(SUM(r.send_amount_cents),0) END FROM remittance_settlements r
       WHERE r.customer_id=${owner} AND r.created_at>=${since}
       AND r.status NOT IN ('failed','quoted','reversed','cancelled')
       AND NOT EXISTS (SELECT 1 FROM wallet_approval_sessions s
         WHERE s.intent_id=json_extract(r.metadata_json,'$.intentId') AND s.workspace_id=r.workspace_id AND ${debits}))
  )`;
}
export function createD1HarnessStore(d1: D1DatabaseLike): HarnessStore {
  const db = drizzle(d1 as unknown as Parameters<typeof drizzle>[0], { schema });

  const inclusionsFor = (input: WalletCashflowLocation) => {
    const row = walletCashflowInclusions;
    const loc = normalizeCashflowLocation(input);
    const removed = sql<number>`EXISTS(
      SELECT 1 FROM ${walletCashflowRemovals} AS r
      WHERE r.network=wallet_cashflow_inclusions.network AND r.tx_hash=wallet_cashflow_inclusions.tx_hash
      AND r.log_index IN (-1,wallet_cashflow_inclusions.log_index)
      AND (r.block_or_ledger IS NULL OR wallet_cashflow_inclusions.block_or_ledger IS NULL
          OR r.block_or_ledger>=wallet_cashflow_inclusions.block_or_ledger)
      AND (r.block_hash='' OR r.block_hash=wallet_cashflow_inclusions.block_hash
          OR r.block_or_ledger>wallet_cashflow_inclusions.block_or_ledger)
      )`.mapWith(Boolean);
    return db
      .select({ ...getTableColumns(row), removed })
      .from(row)
      .where(
        and(
          eq(row.network, loc.network),
          eq(row.txHash, loc.txHash),
          loc.logIndex < 0 ? undefined : eq(row.logIndex, loc.logIndex)
        )
      )
      .orderBy(desc(row.blockOrLedger), asc(row.position));
  };
  const toInclusion = ({
    pendingJson,
    ...row
  }: typeof walletCashflowInclusions.$inferSelect & { removed: boolean }): WalletInclusion => ({
    ...row,
    pending: pendingJson ? JSON.parse(pendingJson) : null,
  });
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

    async ensurePersonalWorkspace({ workspaceId, customerId, displayName, whatsappUserId }) {
      const createdAt = new Date().toISOString();
      await db
        .insert(workspaces)
        .values({
          id: workspaceId,
          name: displayName,
          slug: workspaceId,
          plan: 'starter',
          currency: 'USD',
          createdAt,
        })
        .onConflictDoNothing();
      await db
        .insert(workspaceMembers)
        .values({
          id: 'wm_' + customerId,
          workspaceId,
          userId: customerId,
          role: 'owner',
          createdAt,
        })
        .onConflictDoNothing();
      await db
        .insert(channelIdentities)
        .values({
          id: 'cid_' + customerId,
          workspaceId,
          userId: customerId,
          channel: 'whatsapp',
          externalUserId: whatsappUserId,
          displayName,
          isActiveWorkspace: true,
          optedOutAt: null,
          createdAt,
        })
        .onConflictDoNothing();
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

    async updateWhatsAppNotices({ id, workspaceId, userId, at, source, action }) {
      const row = channelIdentities;
      const tie =
        action === 'stop' ? sql`1` : action === 'disable' ? sql`${row.receiptOptIn}=1` : sql`0`;
      const wins = sql`(${row.receiptChoiceAt} IS NULL OR ${row.receiptChoiceAt}<${at} OR (${row.receiptChoiceAt}=${at} AND ${tie}))`;
      const [result] = await db
        .update(row)
        .set({
          ...(source === 'whatsapp'
            ? { lastInboundAt: sql`max(coalesce(${row.lastInboundAt},''),${at})` }
            : {}),
          ...(action !== 'inbound'
            ? {
                receiptOptIn: sql`CASE WHEN ${wins} THEN ${action === 'enable' ? 1 : 0} ELSE ${row.receiptOptIn} END`,
                receiptChoiceAt: sql`CASE WHEN ${wins} THEN ${at} ELSE ${row.receiptChoiceAt} END`,
                receiptChoiceSource: sql`CASE WHEN ${wins} THEN ${source} ELSE ${row.receiptChoiceSource} END`,
                ...(action === 'disable'
                  ? {}
                  : {
                      optedOutAt: sql`CASE WHEN ${wins} THEN ${action === 'stop' ? at : null} ELSE ${row.optedOutAt} END`,
                    }),
              }
            : {}),
        })
        .where(
          and(
            eq(row.id, id),
            eq(row.workspaceId, workspaceId),
            eq(row.userId, userId),
            eq(row.channel, 'whatsapp'),
            eq(row.isActiveWorkspace, true)
          )
        )
        .returning();
      return result ?? null;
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
            ...(existing.userId !== input.userId
              ? {
                  receiptOptIn: false,
                  receiptChoiceAt: null,
                  receiptChoiceSource: null,
                  lastInboundAt: null,
                }
              : {}),
            isActiveWorkspace: input.setActive ?? existing.isActiveWorkspace,
          })
          .where(
            and(
              eq(channelIdentities.id, existing.id),
              eq(channelIdentities.userId, existing.userId)
            )
          )
          .returning();
        if (!updated) throw new Error('CHANNEL_IDENTITY_CHANGED');
        return updated;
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
      const created = await db.all(sql`INSERT INTO channel_otps
        (id,channel,external_user_id,email,code_hash,attempts,expires_at,created_at)
        SELECT ${'otp_' + crypto.randomUUID().slice(0, 12)},${input.channel},${input.externalUserId},
          ${input.email.trim().toLowerCase()},${input.codeHash},0,${input.expiresAt},${input.createdAt}
        WHERE (SELECT count(*) FROM channel_otps WHERE channel=${input.channel}
          AND external_user_id=${input.externalUserId} AND created_at>${input.since})<${input.limit}
        RETURNING id`);
      return created.length > 0;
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
          currency: requireOperationCurrency(input.currency),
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
      const now = input.now ?? new Date();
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
      const [updated] = await db
        .update(pendingApprovals)
        .set({
          status: input.decision,
          decidedByUserId: input.actorUserId,
          decidedAt: (input.now ?? new Date()).toISOString(),
        })
        .where(
          and(
            eq(pendingApprovals.id, input.approvalId),
            eq(pendingApprovals.workspaceId, input.workspaceId),
            eq(pendingApprovals.status, 'pending'),
            input.now ? gt(pendingApprovals.expiresAt, input.now.toISOString()) : undefined
          )
        )
        .returning();
      if (!updated) return null;
      return {
        id: updated.id,
        workspaceId: updated.workspaceId,
        createdByUserId: updated.createdByUserId,
        actionType: updated.actionType,
        summary: updated.summary,
        amountCents: updated.amountCents,
        currency: updated.currency,
        payload: safeJsonParse(updated.payloadJson),
        status: updated.status,
        sourceChannel: updated.sourceChannel,
        decidedByUserId: updated.decidedByUserId,
        decidedAt: updated.decidedAt,
        expiresAt: updated.expiresAt,
        createdAt: updated.createdAt,
      };
    },

    async createApprovalIntent(input) {
      const now = input.now ?? new Date();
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
      const [consumed] = await db
        .update(approvalIntents)
        .set({ consumedAt: nowIso })
        .where(
          and(
            eq(approvalIntents.id, intentId),
            eq(approvalIntents.tokenHash, tokenHash),
            gt(approvalIntents.expiresAt, nowIso),
            isNull(approvalIntents.consumedAt)
          )
        )
        .returning();
      return consumed ?? null;
    },

    async recordAuditEvent(input) {
      const id = await auditEventId(input);
      const { metadata, ...details } = auditFields(input);
      const [inserted] = await db
        .insert(auditEvents)
        .values({
          id,
          workspaceId: input.workspaceId,
          ...details,
          metadataJson: JSON.stringify(metadata),
          createdAt: new Date().toISOString(),
        })
        .onConflictDoNothing({ target: auditEvents.id })
        .returning();
      const row =
        inserted ?? (await db.select().from(auditEvents).where(eq(auditEvents.id, id)))[0];
      if (!row || row.workspaceId !== input.workspaceId) throw new Error('AUDIT_EVENT_CONFLICT');
      return {
        id: row.id,
        workspaceId: row.workspaceId,
        ...auditFields({ ...row, metadata: safeJsonParse(row.metadataJson) }),
        createdAt: row.createdAt,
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
        ...auditFields({ ...row, metadata: safeJsonParse(row.metadataJson) }),
        createdAt: row.createdAt,
      }));
    },

    async upsertCustomerWallet(input, mode) {
      if (typeof mode === 'object') {
        if (mode.registration.customerId !== input.customerId) throw new Error('WALLET_EXISTS');
        const expected = registrationSnapshotFields.map((key) => {
          const value = mode.registration[key];
          return sql`${customerWallets[key]} IS ${typeof value === 'boolean' ? Number(value) : value}`;
        });
        const [row] = await db
          .update(customerWallets)
          .set(registrationChanges(input))
          .where(and(...expected))
          .returning();
        if (!row) throw new Error('WALLET_EXISTS');
        return toCustomerWalletRecord(row);
      }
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
      const insert = db.insert(customerWallets).values({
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
      });
      const [row] = await (
        mode === 'insertOnly'
          ? insert.onConflictDoNothing()
          : insert.onConflictDoUpdate({ target: customerWallets.customerId, set: updateSet })
      ).returning();
      if (!row) throw new Error('WALLET_EXISTS');
      return toCustomerWalletRecord(row);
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

    async getCustomerWalletByAddress(address, network) {
      const trimmed = address.trim();
      if (!trimmed) return null;
      const stellar = eq(customerWallets.stellarAddress, trimmed);
      const arc = and(
        eq(customerWallets.arcDeployed, true),
        sql`lower(${customerWallets.arcAddress}) = lower(${trimmed})`
      );
      const [row, ambiguous] = await db
        .select()
        .from(customerWallets)
        .where(
          !network
            ? or(stellar, arc)
            : network.startsWith('stellar-')
              ? and(eq(customerWallets.stellarNetwork, network), stellar)
              : and(eq(customerWallets.arcNetwork, network), arc)
        )
        .limit(2);
      return row && !ambiguous ? toCustomerWalletRecord(row) : null;
    },

    async updateCustomerWalletPasskeyCounter(customerId, counter, credentialId) {
      const [updated] = await db
        .update(customerWallets)
        .set({
          passkeyCounter: counter,
          updatedAt: new Date().toISOString(),
        })
        .where(
          and(
            eq(customerWallets.customerId, customerId),
            lt(customerWallets.passkeyCounter, counter),
            credentialId === undefined
              ? undefined
              : eq(customerWallets.passkeyCredentialId, credentialId)
          )
        )
        .returning({ customerId: customerWallets.customerId });
      return Boolean(updated);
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

    async updateCustomerWalletOnchainPolicy(customerId, policy, expected) {
      const [row] = await db
        .update(customerWallets)
        .set({
          onchainPolicyJson: JSON.stringify(policy),
          updatedAt: new Date().toISOString(),
        })
        .where(
          and(
            eq(customerWallets.customerId, customerId),
            expected && eq(customerWallets.onchainPolicyJson, JSON.stringify(expected))
          )
        )
        .returning();
      return row ? toCustomerWalletRecord(row) : null;
    },

    async recordInboundDepositIfNew(input) {
      const normalized = normalizeInboundDepositRecord(input);
      const [inserted] = await db
        .insert(inboundDeposits)
        .values(normalized)
        .onConflictDoUpdate({
          target: [inboundDeposits.network, inboundDeposits.txHash, inboundDeposits.logIndex],
          set: normalized,
          setWhere: and(not(currentDeposit(inboundDeposits)), currentDeposit(normalized)),
        })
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

    async claimInboundDepositNotification(id, leaseMarker) {
      if (!leaseMarker.trim()) return false;
      const [row] = await db
        .update(inboundDeposits)
        .set({ notifiedAt: leaseMarker, whatsappAttempt: leaseMarker })
        .where(
          and(
            eq(inboundDeposits.id, id),
            isNull(inboundDeposits.notifiedAt),
            currentDeposit(inboundDeposits)
          )
        )
        .returning({ id: inboundDeposits.id });
      return row !== undefined;
    },

    async releaseInboundDepositNotification(id, leaseMarker) {
      if (!leaseMarker.trim()) return;
      await db
        .update(inboundDeposits)
        .set({ notifiedAt: null, whatsappAttempt: null })
        .where(and(eq(inboundDeposits.id, id), eq(inboundDeposits.notifiedAt, leaseMarker)));
    },

    async applyDepositReceiptStatus(id, input) {
      const r = inboundDeposits;
      const [updated] = await db
        .update(r)
        .set({
          whatsappStatus: input.status,
          whatsappMessageId: input.messageId,
          notifiedAt: sql`CASE WHEN ${r.notifiedAt}=${input.attempt} THEN ${input.observedAt} ELSE ${r.notifiedAt} END`,
        })
        .where(
          and(
            eq(r.id, id),
            eq(r.whatsappAttempt, input.attempt),
            currentDeposit(r),
            or(isNull(r.whatsappMessageId), eq(r.whatsappMessageId, input.messageId)),
            or(
              isNull(r.whatsappStatus),
              inArray(
                r.whatsappStatus,
                receiptStatusOrder.slice(0, receiptStatusOrder.indexOf(input.status))
              )
            )
          )
        )
        .returning();
      return updated ? toInboundDepositRecord(updated) : null;
    },

    async markInboundDepositNotified(id, input) {
      const whatsappMessageId = input.whatsappMessageId ?? null;
      const ownsLease =
        input.leaseMarker !== undefined
          ? eq(inboundDeposits.notifiedAt, input.leaseMarker)
          : or(
              isNull(inboundDeposits.notifiedAt),
              sql`${inboundDeposits.notifiedAt} NOT LIKE 'lease:%'`
            );
      const notifiedAtExpr =
        input.leaseMarker !== undefined
          ? input.notifiedAt
          : sql`COALESCE(${inboundDeposits.notifiedAt}, ${input.notifiedAt})`;
      const [row] = await db
        .update(inboundDeposits)
        .set({
          notifiedAt: notifiedAtExpr,
          whatsappMessageId: sql`COALESCE(${inboundDeposits.whatsappMessageId}, ${whatsappMessageId})`,
        })
        .where(and(eq(inboundDeposits.id, id), ownsLease))
        .returning();
      return row ? toInboundDepositRecord(row) : null;
    },

    async listInboundDeposits(customerId, limit = 50) {
      const rows = await db
        .select()
        .from(inboundDeposits)
        .where(and(eq(inboundDeposits.customerId, customerId), currentDeposit(inboundDeposits)))
        .orderBy(desc(inboundDeposits.createdAt), desc(inboundDeposits.id))
        .limit(Math.max(0, Math.trunc(limit)));
      return rows.map(toInboundDepositRecord);
    },

    async walletSpendSince(customerId, since) {
      const [row] = await db.all<{ total: number | null }>(
        sql`SELECT ${walletSpendSince(customerId, since)} AS total`
      );
      return row!.total;
    },
    async countOpenPayments(before) {
      const [row] = await db.all<{ total: number }>(sql`SELECT
        (SELECT COUNT(*) FROM wallet_approval_sessions
          WHERE consumed_at < ${before} AND ${sql.raw(OPEN_APPROVAL_SQL)})
        + (SELECT COUNT(*) FROM claimable_payment_links
          WHERE updated_at < ${before} AND ${sql.raw(OPEN_CLAIM_SQL)})
        + (SELECT COUNT(*) FROM claimable_payment_links
          WHERE expires_at < ${before} AND ${sql.raw(FUNDED_CLAIM_SQL)}) AS total`);
      return row!.total;
    },
    async hasConsumedWalletNonce(customerId, nonce) {
      const rows = await db.all(sql`SELECT 1 FROM wallet_approval_sessions s WHERE
        s.customer_id=${customerId} AND json_extract(s.prepared_json,'$.intent.nonce')=${nonce}
        AND s.consumed_at IS NOT NULL AND json_extract(s.execution_result_json,'$.status') IS NOT 'rejected' LIMIT 1`);
      return rows.length !== 0;
    },
    async saveWalletApprovalSession(input, mode) {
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
      const values = {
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
      };
      const proof = input.preparation;
      if (proof) {
        const { scope, day, monday, monthStart } = draftPeriod(input, createdAt);
        const rule = sessionDelegations;
        const current = sql`(CASE WHEN ${rule.spentDayIso}=${day} THEN ${rule.spentTodayCents} ELSE 0 END)`;
        const total = sql`${current} + ${proof.amountCents}`;
        const valid = and(
          eq(rule.id, proof.id),
          eq(rule.termsHash, proof.termsHash),
          eq(rule.scopeKind, scope),
          eq(rule.status, 'active'),
          gt(rule.expiresAt, createdAt),
          eq(rule.customerId, input.customerId),
          eq(rule.workspaceId, input.workspaceId),
          gte(rule.maxPerTxCents, proof.amountCents),
          gte(rule.maxDailyCents, total),
          or(
            isNull(rule.spentDayIso),
            and(eq(rule.recurrence, 'daily'), lte(rule.spentDayIso, day)),
            and(eq(rule.recurrence, 'weekly'), lt(rule.spentDayIso, monday)),
            and(eq(rule.recurrence, 'monthly'), lt(rule.spentDayIso, monthStart))
          )
        );
        const sessions = walletApprovalSessions;
        const useId = crypto.randomUUID();
        values.preparedJson = JSON.stringify({ ...input.prepared, preparationUseId: useId });
        const columns = getTableColumns(sessions);
        const select = (Object.keys(columns) as (keyof typeof columns)[]).map((key) =>
          sql.param(values[key], columns[key])
        );
        const allowed = and(
          exists(db.select({ id: rule.id }).from(rule).where(valid)),
          not(
            exists(
              db
                .select({ id: sessions.intentId })
                .from(sessions)
                .where(eq(sessions.approvalId, input.approvalId!))
            )
          )
        );
        const insert = db
          .insert(sessions)
          .select(sql`SELECT ${sql.join(select, sql`, `)} WHERE ${allowed}`)
          .onConflictDoNothing()
          .returning();
        const charge = db
          .update(rule)
          .set({ spentTodayCents: total, spentDayIso: day, updatedAt: createdAt })
          .where(
            and(
              eq(rule.id, proof.id),
              exists(
                db
                  .select({ id: sessions.intentId })
                  .from(sessions)
                  .where(
                    and(
                      eq(sessions.intentId, input.intentId),
                      sql`json_extract(${sessions.preparedJson},'$.preparationUseId')=${useId}`
                    )
                  )
              )
            )
          );
        const [[written]] = await db.batch([insert, charge]);
        if (written) return toWalletApprovalSessionRecord(written);
        const previous = await store.getWalletApprovalSession(input.intentId);
        if (
          previous &&
          mode === 'insertOnly' &&
          previous.customerId === input.customerId &&
          previous.workspaceId === input.workspaceId &&
          previous.approvalId === input.approvalId
        )
          return previous;
        throw new Error('DELEGATION_UNAVAILABLE');
      }
      const [row] = await db
        .insert(walletApprovalSessions)
        .values(values)
        .onConflictDoUpdate({
          target: walletApprovalSessions.intentId,
          set: updateSet,
          setWhere: mode === 'insertOnly' ? sql`0` : undefined,
        })
        .returning();
      if (!row) {
        const existing = await store.getWalletApprovalSession(input.intentId);
        if (!existing) throw new Error('APPROVAL_SESSION_UNAVAILABLE');
        return existing;
      }
      return toWalletApprovalSessionRecord(row);
    },

    async getWalletApprovalSession(intentId) {
      const [row] = await db
        .select()
        .from(walletApprovalSessions)
        .where(eq(walletApprovalSessions.intentId, intentId));
      return row ? toWalletApprovalSessionRecord(row) : null;
    },

    async getWalletApprovalForRequest(customerId, approvalId) {
      const a = walletApprovalSessions;
      const [row] = await db
        .select()
        .from(a)
        .where(and(eq(a.approvalId, approvalId), eq(a.customerId, customerId)))
        .orderBy(desc(a.createdAt), desc(a.intentId))
        .limit(1);
      return row ? toWalletApprovalSessionRecord(row) : null;
    },

    async listWalletApprovalSessions(customerId, limit = 50, includeOpenAt) {
      const t = walletApprovalSessions;
      const owner = eq(t.customerId, customerId);
      const recent = db
        .select({ intentId: t.intentId })
        .from(t)
        .where(owner)
        .orderBy(desc(t.createdAt), desc(t.intentId))
        .limit(Math.max(0, Math.trunc(limit)));
      const query = db
        .select()
        .from(t)
        .where(
          includeOpenAt
            ? and(
                owner,
                or(
                  inArray(t.intentId, recent),
                  and(isNull(t.consumedAt), gt(t.expiresAt, includeOpenAt))
                )
              )
            : owner
        )
        .orderBy(desc(t.createdAt), desc(t.intentId));
      const rows = await (includeOpenAt ? query : query.limit(Math.max(0, Math.trunc(limit))));
      return rows.map(toWalletApprovalSessionRecord);
    },

    async recordChainReceipt(event, binding) {
      const t = chainReceipts;
      const { blockOrLedger, blockHash, status } = event;
      const txHash = event.txHash.toLowerCase();
      const write = db
        .insert(t)
        .values({ ...event, txHash })
        .onConflictDoUpdate({
          target: [t.network, t.txHash],
          set: { blockOrLedger, blockHash, status },
          setWhere: sql`excluded.block_or_ledger > ${t.blockOrLedger}
            OR (excluded.block_or_ledger = ${t.blockOrLedger} AND excluded.block_hash IS NOT NULL
              AND ((${t.blockHash} IS NULL AND excluded.status=${t.status})
                OR EXISTS (
                  SELECT 1 FROM wallet_cashflow_removals r WHERE r.network=excluded.network
                  AND r.tx_hash=excluded.tx_hash AND r.block_or_ledger=excluded.block_or_ledger
                  AND (r.block_hash=${t.blockHash} OR ${t.blockHash} IS NULL)
                  AND r.block_hash<>excluded.block_hash AND r.block_hash<>''
                )))`,
        });
      const proof = stellarReceiptBinding(event, binding);
      const bind = proof && db.insert(stellarReceiptBindings).values(proof).onConflictDoNothing();
      if (status !== 'confirmed' || !blockHash || !event.network.startsWith('stellar-')) {
        if (bind) await db.batch([write, bind]);
        else await write;
        return;
      }
      const inclusion = db
        .insert(walletCashflowInclusions)
        .values({
          network: event.network,
          txHash,
          blockHash,
          blockOrLedger,
          logIndex: -1,
          pendingJson: null,
        })
        .onConflictDoNothing();
      if (bind) await db.batch([write, inclusion, bind]);
      else await db.batch([write, inclusion]);
    },
    async getStellarReceiptFamily(network, hash) {
      const t = stellarReceiptBindings;
      const hashKey = hash.toLowerCase();
      const match = db
        .select({ innerHash: t.innerHash })
        .from(t)
        .where(and(eq(t.network, network), eq(t.txHash, hashKey)))
        .limit(1);
      const rows = await db
        .selectDistinct({ innerHash: t.innerHash, txHash: t.txHash })
        .from(t)
        .where(and(eq(t.network, network), eq(t.innerHash, sql`coalesce((${match}),${hashKey})`)));
      return rows[0] ? { innerHash: rows[0].innerHash, txHashes: rows.map((r) => r.txHash) } : null;
    },
    async getStellarRelayReceipt(network, job) {
      if (!job.relayTransactionId) return null;
      const t = chainReceipts;
      const b = stellarReceiptBindings;
      const [result] = await db
        .select({ receipt: t, innerHash: b.innerHash })
        .from(b)
        .innerJoin(
          t,
          and(
            eq(t.network, b.network),
            eq(t.txHash, b.txHash),
            eq(t.status, b.status),
            eq(t.blockOrLedger, b.blockOrLedger),
            or(eq(t.blockHash, b.blockHash), eq(b.blockHash, ''))
          )
        )
        .where(
          and(
            eq(b.network, network),
            sql`${b.relayTransactionId} <> ''`,
            eq(b.relayTransactionId, job.relayTransactionId),
            eq(b.invocationHash, job.invocationHash)
          )
        )
        .limit(1);
      return result
        ? {
            ...result.receipt,
            innerHash: result.innerHash === result.receipt.txHash ? null : result.innerHash,
          }
        : null;
    },
    async getChainReceipt(network, txHash) {
      const t = chainReceipts;
      const [row] = await db
        .select()
        .from(t)
        .where(and(eq(t.network, network), eq(t.txHash, txHash.toLowerCase())));
      return row ?? null;
    },
    async listWalletApprovalSessionsByTransaction(network, txHash) {
      const payload = walletApprovalSessions.executionResultJson;
      const rows = await db
        .select()
        .from(walletApprovalSessions)
        .where(
          and(
            sql`json_extract(${payload}, '$.network') = ${network}`,
            sql`lower(json_extract(${payload}, '$.txHash')) = ${txHash.toLowerCase()}`
          )
        );
      return rows.map(toWalletApprovalSessionRecord);
    },

    async findUnconfirmedStellarApproval(network, match) {
      const t = walletApprovalSessions;
      const state = t.executionResultJson;
      const [row] = await db
        .select()
        .from(t)
        .where(
          and(
            sql`json_extract(${state}, '$.network') = ${network}`,
            sql`lower(json_extract(${state}, '$.txHash')) IS NULL`,
            sql`${t.consumedAt} IS NOT NULL AND json_extract(${state}, '$.status')='broadcast_uncertain'`,
            !match
              ? undefined
              : 'invocationHash' in match
                ? sql`json_extract(${state}, '$.invocationHash')=${match.invocationHash}`
                : sql`json_extract(${state}, '$.walletAddress')=${match.senderAddress}`
          )
        )
        .limit(1);
      return row ? toWalletApprovalSessionRecord(row) : null;
    },
    async consumeWalletApprovalSession(input) {
      const usd = input.authorization?.fxUsdCents;
      if (usd !== undefined && (!Number.isSafeInteger(usd) || usd < 1)) return null;
      const charge = sql`CASE WHEN COALESCE(json_extract(s.prepared_json,'$.intent.displayCurrency'),'USD')='USD'
        THEN json_extract(s.prepared_json,'$.intent.displayAmountCents') ELSE ${usd ?? null} END`;
      const updateValues: {
        consumedAt: string;
        preparedJson?: ReturnType<typeof sql>;
        executionResultJson?: string | null;
      } = {
        consumedAt: input.nowIso,
        ...(usd !== undefined
          ? { preparedJson: sql`json_set(prepared_json,'$.policyUsdCents',${usd})` }
          : {}),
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
            input.authorization || input.executionResult?.['status'] === 'rejected'
              ? sql`NOT EXISTS (
              SELECT 1 FROM wallet_approval_sessions s WHERE s.approval_id=wallet_approval_sessions.approval_id
              AND s.workspace_id=wallet_approval_sessions.workspace_id AND s.consumed_at IS NOT NULL
            )`
              : undefined,
            input.authorization
              ? sql`json_extract(prepared_json,'$.intent.nonce') IS NOT NULL AND NOT EXISTS (
              SELECT 1 FROM wallet_approval_sessions s WHERE s.customer_id=wallet_approval_sessions.customer_id
              AND json_extract(s.prepared_json,'$.intent.nonce')=json_extract(wallet_approval_sessions.prepared_json,'$.intent.nonce')
              AND s.consumed_at IS NOT NULL AND json_extract(s.execution_result_json,'$.status') IS NOT 'rejected'
            ) AND NOT EXISTS (
              SELECT 1 FROM wallet_approval_sessions s WHERE s.intent_id=wallet_approval_sessions.intent_id
              AND ${walletDebits} AND (${charge}>0 AND ${charge} +
                ${walletSpendSince(sql`wallet_approval_sessions.customer_id`, input.authorization.sinceIso)} <= ${input.authorization.dailyLimitCents}) IS NOT TRUE
            )`
              : undefined,
            gt(walletApprovalSessions.expiresAt, input.nowIso),
            sql`NOT EXISTS(SELECT 1 FROM pending_approvals p WHERE p.id=wallet_approval_sessions.approval_id
            AND p.action_type='wallet.merchant_refund' AND (p.status<>'pending' OR p.expires_at<=${input.nowIso} OR p.created_by_user_id<>wallet_approval_sessions.customer_id))`
          )
        )
        .returning();
      return row ? toWalletApprovalSessionRecord(row) : null;
    },

    async updateWalletApprovalSessionExecution(intentId, executionResult, expected, effect) {
      const replacement = approvalReplacement(expected, executionResult, effect);
      if (replacement === false) return null;
      const indexed = effect && 'kind' in effect ? effect : undefined;
      const funding = indexed?.kind === 'funding' ? indexed.link : undefined;
      const merchant = indexed?.kind === 'merchant' ? indexed.charge : undefined;
      const owner = merchant
        ? merchantRevision(merchant)
        : funding
          ? sql`
        id=${funding.id} and kind='claimable_link' and status='funding_reversed'
        and workspace_id=${funding.workspaceId} and sender_customer_id=${indexed!.customerId}
        and tx_hash=${indexed!.priorTxHash} and claim_tx_hash is ${funding.claimTxHash}
        and claimed_by_customer_id is ${funding.claimedByCustomerId} and updated_at=${funding.updatedAt}
        and onchain_escrow_id=${funding.onchainEscrowId} and asset_code=${funding.assetCode}
        and amount_cents=${funding.amountCents}`
          : undefined;
      const guard =
        replacement &&
        and(
          sql`consumed_at is not null`,
          effect ? eq(walletApprovalSessions.customerId, effect.customerId) : undefined,
          funding ? eq(walletApprovalSessions.workspaceId, funding.workspaceId) : undefined,
          owner
            ? sql`exists (select 1 from ${merchant ? merchantCharges : claimablePaymentLinks} where ${owner})`
            : undefined,
          unusedMerchantTransaction(replacement.txHash),
          sql`not exists(select 1 from claimable_payment_links where tx_hash=${replacement.txHash} or claim_tx_hash=${replacement.txHash})`,
          sql`not exists(select 1 from remittance_settlements where wallet_tx_hash=${replacement.txHash})`,
          sql`not exists(select 1 from wallet_approval_sessions s where s.intent_id<>${intentId}
          and json_extract(s.execution_result_json,'$.network')=${replacement.network}
          and lower(json_extract(s.execution_result_json,'$.txHash')) in (${replacement.priorTxHash},${replacement.txHash}))`,
          sql`exists(select 1 from chain_receipts where network=${replacement.network} and tx_hash=${replacement.txHash}
          and status='confirmed' and block_or_ledger=${replacement.blockOrLedger}
          and (block_hash is null or block_hash=${replacement.blockHash}))`,
          sql`not exists(select 1 from wallet_cashflow_removals where ${blockingRemoval(replacement)})`
        );
      const transition = db
        .update(walletApprovalSessions)
        .set({
          executionResultJson: JSON.stringify(executionResult),
        })
        .where(
          and(
            eq(walletApprovalSessions.intentId, intentId),
            guard ?? undefined,
            expected === undefined
              ? undefined
              : expected === null
                ? isNull(walletApprovalSessions.executionResultJson)
                : eq(walletApprovalSessions.executionResultJson, JSON.stringify(expected))
          )
        )
        .returning();
      if (!effect) {
        const [row] = await transition;
        return row ? toWalletApprovalSessionRecord(row) : null;
      }
      const { customerId, updatedAt } = effect;
      const matched = sql`exists(select 1 from ${walletApprovalSessions}
        where ${walletApprovalSessions.intentId}=${intentId}
          and ${walletApprovalSessions.customerId}=${customerId}
          and ${walletApprovalSessions.executionResultJson}=${JSON.stringify(executionResult)})`;
      if ('kind' in effect) {
        if (!replacement || !owner) return null;
        if (effect.kind === 'merchant') {
          const next = replaceMerchantReceipt(effect, intentId);
          if (!next) return null;
          const project = db
            .update(merchantCharges)
            .set({
              status: next.status,
              txHash: next.txHash,
              refundTxHash: next.refundTxHash,
              metadataJson: JSON.stringify(next.metadata),
              updatedAt,
            })
            .where(and(matched, owner));
          const [sessions] = await db.batch([transition, project]);
          return sessions[0] ? toWalletApprovalSessionRecord(sessions[0]) : null;
        }
        const next = restoredFundingLink(effect);
        const project = db
          .update(claimablePaymentLinks)
          .set({ status: next.status, txHash: next.txHash, updatedAt })
          .where(and(matched, owner));
        const [sessions] = await db.batch([transition, project]);
        return sessions[0] ? toWalletApprovalSessionRecord(sessions[0]) : null;
      }
      if ('deployed' in effect) {
        const wallet = customerWallets;
        const project = db
          .update(wallet)
          .set({ stellarDeployed: effect.deployed, updatedAt })
          .where(
            and(
              matched,
              eq(wallet.customerId, customerId),
              eq(wallet.workspaceId, effect.workspaceId),
              eq(wallet.stellarNetwork, effect.network),
              eq(wallet.stellarAddress, effect.stellarAddress),
              eq(wallet.passkeyCredentialId, effect.credentialId),
              eq(wallet.stellarDeployed, !effect.deployed)
            )
          );
        const [sessions] = await db.batch([transition, project]);
        return sessions[0] ? toWalletApprovalSessionRecord(sessions[0]) : null;
      }
      const { settlementId, txHash, request, status, priorTxHash } = effect;
      const reversed = status === 'reversed';
      const r = remittanceSettlements;
      const updateReceipt = db
        .update(r)
        .set({
          status,
          ...(priorTxHash ? { walletTxHash: txHash, providerReference: txHash } : {}),
          errorCode: reversed ? 'CHAIN_REORG' : null,
          updatedAt,
        })
        .where(
          and(
            matched,
            eq(r.settlementId, settlementId),
            eq(r.customerId, customerId),
            eq(r.walletTxHash, priorTxHash ?? txHash),
            eq(r.status, reversed ? 'paid' : 'reversed')
          )
        );
      const l = claimablePaymentLinks;
      const updateRequest =
        request &&
        db
          .update(l)
          .set({ status: reversed ? 'reversed' : 'claimed', claimTxHash: txHash, updatedAt })
          .where(
            and(
              matched,
              eq(l.id, request.id),
              eq(l.kind, 'payment_request'),
              eq(l.senderCustomerId, request.senderCustomerId),
              eq(l.claimedByCustomerId, customerId),
              eq(l.claimTxHash, priorTxHash ?? txHash),
              eq(l.status, reversed ? 'claimed' : 'reversed')
            )
          );
      const updateReferral = db
        .update(referrals)
        .set({ status: reversed ? 'reversed' : 'qualified', updatedAt })
        .where(
          and(
            matched,
            eq(referrals.qualifyingSettlementId, settlementId),
            eq(referrals.referredCustomerId, customerId),
            eq(referrals.status, reversed ? 'qualified' : 'reversed'),
            sql`exists(select 1 from ${r} where ${r.settlementId}=${settlementId}
            and ${r.customerId}=${customerId} and ${r.walletTxHash}=${txHash} and ${r.status}=${status})`
          )
        );
      const [sessions] = updateRequest
        ? await db.batch([transition, updateReceipt, updateReferral, updateRequest])
        : await db.batch([transition, updateReceipt, updateReferral]);
      return sessions[0] ? toWalletApprovalSessionRecord(sessions[0]) : null;
    },

    async saveFxConversion(input) {
      const now = new Date().toISOString();
      const createdAt = input.createdAt ?? now;
      const updatedAt = input.updatedAt ?? now;
      if (input.expectedRevision !== undefined) {
        if (input.payload['revision'] !== input.expectedRevision + 1) {
          throw new Error('FX_CONVERSION_REVISION_CONFLICT');
        }
        const [advanced] = await db
          .update(fxConversions)
          .set({ payloadJson: JSON.stringify(input.payload), updatedAt })
          .where(
            and(
              eq(fxConversions.conversionId, input.conversionId),
              eq(fxConversions.idempotencyKey, input.idempotencyKey),
              sql`COALESCE(json_extract(${fxConversions.payloadJson}, '$.revision'), 0) = ${input.expectedRevision}`
            )
          )
          .returning();
        if (!advanced) throw new Error('FX_CONVERSION_REVISION_CONFLICT');
        return toFxConversionStoreRecord(advanced);
      }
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

    async listSubmittingFxConversions(arcWalletAddress, sinceIso) {
      const payload = fxConversions.payloadJson;
      const rows = await db
        .select()
        .from(fxConversions)
        .where(
          and(
            sql`lower(json_extract(${payload}, '$.arcWalletAddress')) = ${arcWalletAddress.toLowerCase()}`,
            sql`coalesce(json_extract(${payload}, '$.reorg.resume'), json_extract(${payload}, '$.status')) IN ('mint_submitting', 'fx_submitting')`,
            gte(fxConversions.updatedAt, sinceIso)
          )
        );
      return rows.map(toFxConversionStoreRecord);
    },

    async listFxConversionsByTxHash(txHash) {
      const key = txHash.trim().toLowerCase().replace(/^0x/, '');
      if (!key) return [];
      const evm = '0x' + key;
      const rows = await db
        .select()
        .from(fxConversions)
        .where(
          or(
            sql`lower(json_extract(${fxConversions.payloadJson}, '$.sourceTxHash')) IN (${key}, ${evm})`,
            sql`lower(json_extract(${fxConversions.payloadJson}, '$.sourceBurnTxHash')) IN (${key}, ${evm})`,
            sql`lower(json_extract(${fxConversions.payloadJson}, '$.destinationMintTxHash')) IN (${key}, ${evm})`,
            sql`lower(json_extract(${fxConversions.payloadJson}, '$.fxTxHash')) IN (${key}, ${evm})`
          )
        );
      return rows.map(toFxConversionStoreRecord);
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
      if (input.expected) {
        const expected = input.expected;
        const c = customerCompliance;
        const [row] = await db
          .update(c)
          .set({
            diditSessionId: input.diditSessionId,
            kycStatus: input.kycStatus,
            fullName: input.fullName,
            documentNumber: input.documentNumber,
            countryCode: input.countryCode,
            lastTransactionStatus: input.lastTransactionStatus,
            lastTransactionScore: input.lastTransactionScore,
            lastTransactionRulesJson:
              input.lastTransactionRules === undefined
                ? undefined
                : JSON.stringify(input.lastTransactionRules),
            walletAlertsJson:
              input.walletAlerts === undefined ? undefined : JSON.stringify(input.walletAlerts),
            updatedAt: input.updatedAt ?? now,
          })
          .where(
            and(
              eq(c.customerId, input.customerId),
              eq(c.customerId, expected.customerId),
              expected.diditSessionId === null
                ? isNull(c.diditSessionId)
                : eq(c.diditSessionId, expected.diditSessionId),
              eq(c.kycStatus, expected.kycStatus),
              eq(c.updatedAt, expected.updatedAt),
              expected.lastTransactionId === null
                ? isNull(c.lastTransactionId)
                : eq(c.lastTransactionId, expected.lastTransactionId),
              expected.lastTransactionStatus === null
                ? isNull(c.lastTransactionStatus)
                : eq(c.lastTransactionStatus, expected.lastTransactionStatus),
              eq(c.walletAlertsJson, JSON.stringify(expected.walletAlerts))
            )
          )
          .returning();
        if (!row) throw new Error('DIDIT_BINDING_CHANGED');
        return toCustomerComplianceRecord(row);
      }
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
      const insert = db.insert(customerCompliance).values({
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
      });
      const [row] = await (
        input.expected === null
          ? insert.onConflictDoNothing({ target: customerCompliance.customerId })
          : insert.onConflictDoUpdate({ target: customerCompliance.customerId, set: updateSet })
      ).returning();
      if (!row) throw new Error('DIDIT_BINDING_CHANGED');
      return toCustomerComplianceRecord(row);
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
        .onConflictDoNothing({ target: claimablePaymentLinks.id })
        .returning();
      if (row) return toClaimablePaymentLinkRecord(row);
      const [stored] = await db
        .select()
        .from(claimablePaymentLinks)
        .where(eq(claimablePaymentLinks.id, id));
      if (!stored) throw new Error('PAYMENT_LINK_UNAVAILABLE');
      return existingPaymentLink(toClaimablePaymentLinkRecord(stored), input);
    },

    async getClaimablePaymentLink(id) {
      const [row] = await db
        .select()
        .from(claimablePaymentLinks)
        .where(eq(claimablePaymentLinks.id, id));
      return row ? toClaimablePaymentLinkRecord(row) : null;
    },

    async getClaimablePaymentLinkByTransaction(txHash) {
      const hash = txHash.toLowerCase();
      const [row] = await db
        .select()
        .from(claimablePaymentLinks)
        .where(
          or(
            sql`lower(${claimablePaymentLinks.txHash}) = ${hash}`,
            sql`lower(${claimablePaymentLinks.claimTxHash}) = ${hash}`
          )
        );
      return row ? toClaimablePaymentLinkRecord(row) : null;
    },

    async getClaimablePaymentLinkByCodeHash(codeHash) {
      const [row] = await db
        .select()
        .from(claimablePaymentLinks)
        .where(eq(claimablePaymentLinks.claimCodeHash, codeHash));
      return row ? toClaimablePaymentLinkRecord(row) : null;
    },

    async listClaimablePaymentLinks(senderCustomerId, limit = 50, includeActiveAt) {
      const safeLimit = Math.max(0, Math.trunc(limit));
      if (safeLimit === 0) return [];
      const links = claimablePaymentLinks;
      const owner = eq(links.senderCustomerId, senderCustomerId);
      const order = [desc(links.createdAt), desc(links.id)] as const;
      const recent = db
        .select({ id: links.id })
        .from(links)
        .where(owner)
        .orderBy(...order)
        .limit(safeLimit);
      const where = includeActiveAt
        ? or(
            inArray(links.id, recent),
            and(
              owner,
              or(
                and(
                  eq(links.kind, 'claimable_link'),
                  inArray(links.status, PENDING_CLAIM_STATUSES)
                ),
                and(
                  eq(links.kind, 'payment_request'),
                  eq(links.status, 'open'),
                  gt(links.expiresAt, includeActiveAt)
                )
              )
            )
          )
        : inArray(links.id, recent);
      const rows = await db
        .select()
        .from(links)
        .where(where)
        .orderBy(...order);
      return rows.map(toClaimablePaymentLinkRecord);
    },

    async updateClaimablePaymentLinkStatus(id, patch) {
      const reservation = patch.expectedPaymentReservation;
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
      const status =
        reservation?.intentId && patch.status === 'claimed' && patch.claimTxHash
          ? sql<string>`case when ${paymentIsActive(reservation.intentId, reservation.customerId, patch.claimTxHash)} then 'claimed' else 'reversed' end`
          : patch.status;
      const [row] = await db
        .update(claimablePaymentLinks)
        .set({ ...updateSet, status })
        .where(
          and(
            eq(claimablePaymentLinks.id, id),
            reservation &&
              and(
                eq(claimablePaymentLinks.kind, 'payment_request'),
                eq(claimablePaymentLinks.status, 'paying'),
                isNull(claimablePaymentLinks.claimTxHash),
                eq(claimablePaymentLinks.claimedByCustomerId, reservation.customerId),
                eq(claimablePaymentLinks.updatedAt, reservation.reservedAt)
              ),
            patch.expectedTxHash
              ? eq(claimablePaymentLinks.txHash, patch.expectedTxHash)
              : undefined,
            patch.expectedClaimTxHash === undefined
              ? undefined
              : patch.expectedClaimTxHash === null
                ? isNull(claimablePaymentLinks.claimTxHash)
                : eq(claimablePaymentLinks.claimTxHash, patch.expectedClaimTxHash),
            patch.expectedStatus === undefined
              ? undefined
              : eq(claimablePaymentLinks.status, patch.expectedStatus)
          )
        )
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
      const id = input.id ?? `anc_${crypto.randomUUID()}`;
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
          network: input.network ?? null,
          walletAddress: input.walletAddress ?? null,
          settlement: {},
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
          setWhere: input.network ? sql`0` : isNull(anchorSessions.network),
        })
        .returning();
      if (!row) throw new Error('ANCHOR_SESSION_ALREADY_BOUND');
      return toAnchorSessionRecord(row);
    },

    async getAnchorSession(id) {
      const [row] = await db.select().from(anchorSessions).where(eq(anchorSessions.id, id));
      return row ? toAnchorSessionRecord(row) : null;
    },

    async getAnchorSessionByExternal(input) {
      const [row] = await db
        .select()
        .from(anchorSessions)
        .where(
          and(
            eq(anchorSessions.network, input.network),
            eq(anchorSessions.anchorDomain, input.anchorDomain),
            eq(anchorSessions.externalTxId, input.externalTxId)
          )
        );
      return row ? toAnchorSessionRecord(row) : null;
    },

    async listAnchorSessionsByTransaction(input) {
      const rows = await db
        .select()
        .from(anchorSessions)
        .where(
          and(
            eq(anchorSessions.network, input.network),
            eq(anchorSessions.stellarTxHash, input.txHash)
          )
        );
      return rows.map(toAnchorSessionRecord);
    },

    async listAnchorSessions(customerId, limit = 50, owner) {
      const safeLimit = Math.max(0, Math.trunc(limit));
      if (safeLimit === 0) return [];
      const rows = await db
        .select()
        .from(anchorSessions)
        .where(
          and(
            eq(anchorSessions.customerId, customerId),
            owner && eq(anchorSessions.workspaceId, owner.workspaceId),
            owner && eq(anchorSessions.network, owner.network),
            owner && eq(anchorSessions.walletAddress, owner.walletAddress),
            owner?.after &&
              or(
                lt(anchorSessions.createdAt, owner.after.createdAt),
                and(
                  eq(anchorSessions.createdAt, owner.after.createdAt),
                  lt(anchorSessions.id, owner.after.id)
                )
              )
          )
        )
        .orderBy(desc(anchorSessions.createdAt), desc(anchorSessions.id))
        .limit(safeLimit);
      return rows.map(toAnchorSessionRecord);
    },

    async updateAnchorSessionStatus(id, patch) {
      const updateSet: Partial<typeof anchorSessions.$inferInsert> = {
        updatedAt: patch.updatedAt ?? new Date().toISOString(),
      };
      if (patch.settlement !== undefined) updateSet.settlement = patch.settlement;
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
        .set({ ...updateSet, revision: sql`${anchorSessions.revision}+1` })
        .where(
          and(
            eq(anchorSessions.id, id),
            patch.expectedRevision === undefined
              ? isNull(anchorSessions.network)
              : eq(anchorSessions.revision, patch.expectedRevision),
            patch.externalTxId !== undefined ||
              patch.assetCode !== undefined ||
              patch.amountCents !== undefined
              ? isNull(anchorSessions.network)
              : undefined,
            patch.stellarTxHash === undefined
              ? undefined
              : or(
                  isNull(anchorSessions.stellarTxHash),
                  patch.stellarTxHash
                    ? eq(anchorSessions.stellarTxHash, patch.stellarTxHash)
                    : undefined,
                  isNull(anchorSessions.network)
                )
          )
        )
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

    async listSavingsDepositVaults({ customerId, workspaceId, network }) {
      const c = walletCashflowEvents;
      const rows = await db
        .selectDistinct({ address: c.counterpartyAddress })
        .from(c)
        .where(
          and(
            eq(c.customerId, customerId),
            eq(c.workspaceId, workspaceId),
            eq(c.network, network),
            eq(c.kind, 'savings_deposit'),
            isNull(c.reorgedAt)
          )
        );
      return rows.flatMap(({ address }) => (address ? [address] : []));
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
          consentBinding: input.consentBinding ?? null,
          status: input.status ?? 'active',
          cooldownUntil: input.cooldownUntil ?? null,
          lastTriggeredAt: input.lastTriggeredAt ?? null,
          createdAt,
          updatedAt,
        })
        .onConflictDoUpdate({
          target: fxRateAlerts.consentBinding,
          targetWhere: sql`status = 'active'`,
          set: { consentBinding: sql`excluded.consent_binding` },
          setWhere: and(
            eq(fxRateAlerts.workspaceId, input.workspaceId),
            eq(fxRateAlerts.customerId, input.customerId)
          ),
        })
        .returning();
      if (!row) throw new Error('FX_ALERT_UNAVAILABLE');
      return toFxRateAlertRecord(row);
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
      if (patch.observedRateMicros !== undefined)
        updateSet.observedRateMicros = patch.observedRateMicros;
      if (patch.status !== undefined) updateSet.status = patch.status;
      if (patch.cooldownUntil !== undefined) updateSet.cooldownUntil = patch.cooldownUntil;
      if (patch.lastTriggeredAt !== undefined) updateSet.lastTriggeredAt = patch.lastTriggeredAt;
      const [row] = await db
        .update(fxRateAlerts)
        .set(updateSet)
        .where(
          and(
            eq(fxRateAlerts.id, id),
            patch.expectedStatus ? eq(fxRateAlerts.status, patch.expectedStatus) : undefined,
            patch.expectedUpdatedAt
              ? eq(fxRateAlerts.updatedAt, patch.expectedUpdatedAt)
              : undefined
          )
        )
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
      const active =
        input.paymentIntentId && input.status === 'paid' && input.walletTxHash
          ? paymentIsActive(input.paymentIntentId, input.customerId, input.walletTxHash)
          : undefined;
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
          status: active
            ? sql`case when ${active} then 'paid' else 'reversed' end`
            : (input.status ?? 'quoted'),
          referenceCode,
          providerName: input.providerName ?? null,
          providerReference: input.providerReference ?? null,
          receiptUrl: input.receiptUrl ?? null,
          errorCode: active
            ? sql`case when ${active} then null else 'CHAIN_REORG' end`
            : (input.errorCode ?? null),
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

    async findRemittanceSettlement({ workspaceId, customerId, referenceOrId, txHash, approvalId }) {
      const t = remittanceSettlements;
      const [row] = await db
        .select()
        .from(t)
        .where(
          and(
            eq(t.workspaceId, workspaceId),
            eq(t.customerId, customerId),
            referenceOrId === undefined
              ? undefined
              : or(
                  eq(t.referenceCode, referenceOrId.trim()),
                  eq(t.settlementId, referenceOrId.trim())
                ),
            txHash === undefined
              ? undefined
              : sql`lower(${t.walletTxHash}) = ${txHash.toLowerCase()}`,
            approvalId === undefined
              ? undefined
              : sql`json_extract(${t.metadataJson}, '$.approvalId') = ${approvalId}`
          )
        )
        .orderBy(desc(t.createdAt), desc(t.settlementId))
        .limit(1);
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
        .where(
          and(
            eq(remittanceSettlements.settlementId, settlementId),
            patch.expected
              ? eq(remittanceSettlements.updatedAt, patch.expected.updatedAt)
              : undefined,
            patch.expected ? eq(remittanceSettlements.status, patch.expected.status) : undefined,
            patch.expected
              ? eq(remittanceSettlements.metadataJson, JSON.stringify(patch.expected.metadata))
              : undefined
          )
        )
        .returning();
      return row ? toRemittanceSettlementRecord(row) : null;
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
          referralCode: `INV-${crypto.randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase()}`,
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
      try {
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
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          return null;
        }
        throw error;
      }
    },

    async qualifyReferral(referredCustomerId, settlementId, rewardCents) {
      if (!Number.isSafeInteger(rewardCents) || rewardCents <= 0) return null;
      const r = remittanceSettlements;
      const paid = sql`exists(select 1 from ${r} where ${r.settlementId}=${settlementId}
        and ${r.customerId}=${referredCustomerId} and ${r.status} in ('paid','settled','completed')
        and length(${r.walletTxHash})>0)`;
      const [updated] = await db
        .update(referrals)
        .set({
          status: 'qualified',
          qualifyingSettlementId: settlementId,
          rewardCents,
          updatedAt: new Date().toISOString(),
        })
        .where(
          and(
            paid,
            eq(referrals.referredCustomerId, referredCustomerId),
            inArray(referrals.status, ['claimed', 'reversed'])
          )
        )
        .returning();
      if (updated) return toReferralRecord(updated);
      const [existing] = await db
        .select()
        .from(referrals)
        .where(
          and(
            paid,
            eq(referrals.referredCustomerId, referredCustomerId),
            inArray(referrals.status, ['qualified', 'rewarded']),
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

    async registerMcpToken(record) {
      await db.delete(mcpTokens).where(lte(mcpTokens.expiresAt, record.issuedAt));
      const [row] = await db
        .insert(mcpTokens)
        .values(record)
        .onConflictDoNothing()
        .returning({ id: mcpTokens.id });
      return Boolean(row);
    },

    async getActiveMcpToken(id, nowSeconds) {
      const [row] = await db
        .select()
        .from(mcpTokens)
        .where(
          and(
            eq(mcpTokens.id, id),
            isNull(mcpTokens.revokedAt),
            gt(mcpTokens.expiresAt, nowSeconds)
          )
        );
      return row ?? null;
    },

    async listActiveMcpTokens(workspaceId, actorId, nowSeconds) {
      return db
        .select()
        .from(mcpTokens)
        .where(
          and(
            eq(mcpTokens.workspaceId, workspaceId),
            eq(mcpTokens.actorId, actorId),
            isNull(mcpTokens.revokedAt),
            gt(mcpTokens.expiresAt, nowSeconds)
          )
        )
        .orderBy(desc(mcpTokens.issuedAt), asc(mcpTokens.id));
    },

    async revokeMcpToken(id, workspaceId, actorId, nowSeconds) {
      const [row] = await db
        .update(mcpTokens)
        .set({ revokedAt: nowSeconds })
        .where(
          and(
            eq(mcpTokens.id, id),
            eq(mcpTokens.workspaceId, workspaceId),
            eq(mcpTokens.actorId, actorId),
            isNull(mcpTokens.revokedAt),
            gt(mcpTokens.expiresAt, nowSeconds)
          )
        )
        .returning({ id: mcpTokens.id });
      return Boolean(row);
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

    async getMcpStash(stashId, workspaceId, options) {
      const nowIso = options?.nowIso ?? new Date().toISOString();
      const conditions = [
        eq(mcpStashes.stashId, stashId),
        eq(mcpStashes.workspaceId, workspaceId),
        gt(mcpStashes.expiresAt, nowIso),
      ];
      if (options?.actorId !== undefined) {
        conditions.push(eq(mcpStashes.actorId, options.actorId));
      }
      const [row] = await db
        .select()
        .from(mcpStashes)
        .where(and(...conditions))
        .limit(1);
      return row ? toMcpStashRecord(row) : null;
    },

    async getMcpLoopState(sessionKey) {
      const [row] = await db
        .select()
        .from(mcpLoopState)
        .where(eq(mcpLoopState.sessionKey, sessionKey));
      return row ? toMcpLoopStateRecord(row) : null;
    },

    async recordMcpOutcomes({ sessionKey, now, ttlMs, outcomes }) {
      const cutoff = new Date(now.getTime() - ttlMs).toISOString();
      const updatedAt = now.toISOString();
      const [first, ...rest] = outcomes.map(({ fingerprint, ok }) =>
        db
          .insert(mcpLoopState)
          .values({
            sessionKey,
            lastFingerprint: fingerprint,
            lastOk: ok,
            consecutiveCount: 1,
            updatedAt,
          })
          .onConflictDoUpdate({
            target: mcpLoopState.sessionKey,
            set: {
              lastFingerprint: sql`excluded.last_fingerprint`,
              lastOk: sql`excluded.last_ok`,
              updatedAt: sql`max(updated_at,excluded.updated_at)`,
              consecutiveCount: sql`CASE WHEN updated_at > ${cutoff}
              AND last_fingerprint = excluded.last_fingerprint AND last_ok = excluded.last_ok
              THEN consecutive_count + 1 ELSE 1 END`,
            },
          })
          .returning({ count: mcpLoopState.consecutiveCount })
      );
      if (!first) return [];
      const rows = rest.length ? await db.batch([first, ...rest]) : [await first];
      return rows.map(([row]) => row!.count);
    },

    async saveSessionDelegation(input) {
      const now = new Date().toISOString();
      const id = input.id ?? `del_${crypto.randomUUID().slice(0, 12)}`;
      const createdAt = input.createdAt ?? now;
      const updatedAt = input.updatedAt ?? now;
      const updateSet: Partial<typeof sessionDelegations.$inferInsert> = {
        recurrence: input.recurrence,
        termsHash: null,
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
          recurrence: input.recurrence ?? 'one_time',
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

    async getSessionDelegation(id, nowIso) {
      const [row] = await db.select().from(sessionDelegations).where(eq(sessionDelegations.id, id));
      if (!row) return null;
      const record = toSessionDelegationRecord(row);
      return {
        ...record,
        spentTodayCents: effectiveSpentTodayCents(record, nowIso),
      };
    },

    async listSessionDelegations(customerId, nowIso) {
      const rows = await db
        .select()
        .from(sessionDelegations)
        .where(eq(sessionDelegations.customerId, customerId))
        .orderBy(desc(sessionDelegations.createdAt), desc(sessionDelegations.id));
      return rows.map((row) => {
        const record = toSessionDelegationRecord(row);
        return {
          ...record,
          spentTodayCents: effectiveSpentTodayCents(record, nowIso),
        };
      });
    },

    async updateSessionDelegation(id, patch) {
      const updateSet: Partial<typeof sessionDelegations.$inferInsert> = {
        updatedAt: patch.updatedAt ?? new Date().toISOString(),
      };
      const termsHash = editedTerms(patch);
      if (termsHash !== undefined) updateSet.termsHash = termsHash;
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
      const save = db
        .update(sessionDelegations)
        .set(updateSet)
        .where(
          and(
            eq(sessionDelegations.id, id),
            patch.expectedStatus ? eq(sessionDelegations.status, patch.expectedStatus) : undefined,
            patch.expectedUpdatedAt
              ? eq(sessionDelegations.updatedAt, patch.expectedUpdatedAt)
              : undefined
          )
        )
        .returning();
      if (patch.status === 'revoked') {
        const at = updateSet.updatedAt!;
        const cancelled = JSON.stringify({
          status: 'cancelled',
          code: 'DELEGATION_REVOKED',
          decidedAt: at,
        });
        const sessions = walletApprovalSessions;
        const scope = db
          .select({ owner: sessionDelegations.customerId })
          .from(sessionDelegations)
          .where(and(eq(sessionDelegations.id, id), eq(sessionDelegations.status, 'revoked')));
        const isGrant = and(
          eq(sessions.sessionKind, 'session_delegation'),
          sql`json_extract(${sessions.preparedJson},'$.actionMetadata.delegationId')=${id}`
        );
        const matched = or(
          isGrant,
          sql`json_extract(${sessions.preparedJson},'$.preparationId')=${id}`
        );
        const close = db
          .update(sessions)
          .set({ consumedAt: at, executionResultJson: cancelled })
          .where(
            and(
              inArray(sessions.customerId, scope),
              isNull(sessions.consumedAt),
              matched,
              exists(
                db
                  .select({ id: sessionDelegations.id })
                  .from(sessionDelegations)
                  .where(
                    and(
                      eq(sessionDelegations.id, id),
                      eq(sessionDelegations.workspaceId, sessions.workspaceId)
                    )
                  )
              )
            )
          );
        const cancel = db
          .update(pendingApprovals)
          .set({
            status: 'cancelled',
            decidedAt: at,
            decidedByUserId: sql`${pendingApprovals.createdByUserId}`,
          })
          .where(
            and(
              eq(pendingApprovals.status, 'pending'),
              inArray(pendingApprovals.createdByUserId, scope),
              exists(
                db
                  .select({ id: sessions.intentId })
                  .from(sessions)
                  .where(
                    and(
                      eq(sessions.approvalId, pendingApprovals.id),
                      eq(sessions.workspaceId, pendingApprovals.workspaceId),
                      eq(sessions.customerId, pendingApprovals.createdByUserId),
                      eq(sessions.executionResultJson, cancelled),
                      matched
                    )
                  )
              )
            )
          );
        const [[revoked]] = await db.batch([save, close, cancel]);
        return revoked ? toSessionDelegationRecord(revoked) : null;
      }
      const [row] = await save;
      return row ? toSessionDelegationRecord(row) : null;
    },

    async consumeSessionDelegationBudget(input) {
      if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) {
        return null;
      }
      const nowIso = input.nowIso ?? new Date().toISOString();
      const todayUtcIso = toUtcDayIso(nowIso);
      const effectiveSpentExpr = sql`(CASE WHEN ${sessionDelegations.spentDayIso} = ${todayUtcIso} THEN ${sessionDelegations.spentTodayCents} ELSE 0 END)`;
      const [row] = await db
        .update(sessionDelegations)
        .set({
          spentTodayCents: sql`${effectiveSpentExpr} + ${input.amountCents}`,
          spentDayIso: todayUtcIso,
          updatedAt: nowIso,
        })
        .where(
          and(
            eq(sessionDelegations.id, input.id),
            isNull(sessionDelegations.termsHash),
            eq(sessionDelegations.status, 'active'),
            gt(sessionDelegations.expiresAt, nowIso),
            sql`${input.amountCents} <= ${sessionDelegations.maxPerTxCents}`,
            sql`${effectiveSpentExpr} + ${input.amountCents} <= ${sessionDelegations.maxDailyCents}`
          )
        )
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

    async createMerchantCharge(input) {
      const record = normalizeCreateMerchantChargeRecord(input);
      const [created] = await db.all<{ id: string }>(sql`INSERT INTO merchant_charges
      (id,workspace_id,merchant_customer_id,mode,branch_id,register_id,concept,detail,currency,
       amount_cents,fixed_amount,payment_code,payment_code_expires_at,stellar_uri,pay_url,status,metadata_json,created_at,updated_at)
      SELECT ${record.id},${record.workspaceId},${record.merchantCustomerId},${record.mode},${record.branchId},${record.registerId},
        ${record.concept},${record.detail},${record.currency},${record.amountCents},${Number(record.fixedAmount)},
        ${record.paymentCode},${record.paymentCodeExpiresAt},${record.stellarUri},${record.payUrl},${record.status},
        ${JSON.stringify(record.metadata)},${record.createdAt},${record.updatedAt}
      WHERE ${record.paymentCode} IS NULL OR NOT EXISTS
        (SELECT 1 FROM merchant_charges WHERE payment_code=${record.paymentCode} AND status IN ('open','processing')
         AND (payment_code_expires_at IS NULL OR payment_code_expires_at>${record.createdAt}))
      RETURNING id`);
      if (!created) throw new Error('MERCHANT_CODE_IN_USE');
      return record;
    },

    async getMerchantCharge(id) {
      const [row] = await db.select().from(merchantCharges).where(eq(merchantCharges.id, id));
      return row ? toMerchantChargeRecord(row) : null;
    },

    async getLatestMerchantChargeByCode(paymentCode) {
      const [row] = await db
        .select()
        .from(merchantCharges)
        .where(eq(merchantCharges.paymentCode, paymentCode))
        .orderBy(desc(merchantCharges.createdAt), desc(merchantCharges.id))
        .limit(1);
      return row ? toMerchantChargeRecord(row) : null;
    },

    async getActiveMerchantChargeByCode(paymentCode, nowIso) {
      const trimmed = paymentCode.trim();
      if (!/^\d{6}$/.test(trimmed)) return null;
      const effectiveNow = nowIso ?? new Date().toISOString();
      const [row] = await db
        .select()
        .from(merchantCharges)
        .where(
          and(
            eq(merchantCharges.paymentCode, trimmed),
            eq(merchantCharges.status, 'open'),
            or(
              isNull(merchantCharges.paymentCodeExpiresAt),
              gt(merchantCharges.paymentCodeExpiresAt, effectiveNow)
            )
          )
        )
        .orderBy(desc(merchantCharges.createdAt), desc(merchantCharges.id))
        .limit(1);
      return row ? toMerchantChargeRecord(row) : null;
    },

    async listMerchantCharges(workspaceId, filters) {
      if (filters?.status !== undefined && !isMerchantChargeStatus(filters.status)) {
        return [];
      }
      const safeLimit =
        filters?.limit !== undefined ? Math.max(0, Math.trunc(filters.limit)) : undefined;
      if (safeLimit === 0) return [];

      const conditions = [eq(merchantCharges.workspaceId, workspaceId)];
      if (filters?.merchantCustomerId !== undefined)
        conditions.push(eq(merchantCharges.merchantCustomerId, filters.merchantCustomerId));
      if (filters?.after) {
        const { createdAt, id } = filters.after;
        conditions.push(
          sql`(${merchantCharges.createdAt}, ${merchantCharges.id}) < (${createdAt}, ${id})`
        );
      }
      if (filters?.mode) conditions.push(eq(merchantCharges.mode, filters.mode));
      if (filters?.search) {
        const pattern = merchantSearchGlob(filters.search);
        conditions.push(
          sql`(${merchantCharges.concept} GLOB ${pattern} OR ${merchantCharges.id} GLOB ${pattern})`
        );
      }
      if (filters?.branchId !== undefined) {
        conditions.push(eq(merchantCharges.branchId, filters.branchId));
      }
      if (filters?.registerId !== undefined) {
        conditions.push(eq(merchantCharges.registerId, filters.registerId));
      }
      if (filters?.status !== undefined && isMerchantChargeStatus(filters.status)) {
        conditions.push(eq(merchantCharges.status, filters.status));
      }
      if (filters?.fromIso || filters?.toIso) {
        const within = (
          field:
            | typeof merchantCharges.createdAt
            | typeof merchantCharges.paidAt
            | typeof merchantCharges.refundedAt
        ) =>
          and(
            filters.fromIso ? gte(field, filters.fromIso) : undefined,
            filters.toIso ? lte(field, filters.toIso) : undefined
          );
        const window = within(merchantCharges.createdAt);
        const match = filters.includeSettlementDates
          ? or(window, within(merchantCharges.paidAt), within(merchantCharges.refundedAt))
          : window;
        if (match) conditions.push(match);
      }

      const query = db
        .select()
        .from(merchantCharges)
        .where(and(...conditions))
        .orderBy(desc(merchantCharges.createdAt), desc(merchantCharges.id));
      const rows = safeLimit !== undefined ? await query.limit(safeLimit) : await query;
      return rows.map(toMerchantChargeRecord);
    },

    async merchantSales(workspaceId, filters = {}) {
      const c = merchantCharges;
      const scope = and(
        eq(c.workspaceId, workspaceId),
        filters.merchantCustomerId === undefined
          ? undefined
          : eq(c.merchantCustomerId, filters.merchantCustomerId),
        filters.branchId === undefined ? undefined : eq(c.branchId, filters.branchId),
        filters.registerId === undefined ? undefined : eq(c.registerId, filters.registerId)
      );
      const period = (at: typeof c.paidAt | typeof c.refundedAt) =>
        and(
          sql`${at} IS NOT NULL`,
          filters.fromIso === undefined ? undefined : gte(at, filters.fromIso),
          filters.toIso === undefined ? undefined : lte(at, filters.toIso)
        );
      const rows = await db.all<Omit<MerchantSalesTotal, 'netCents'>>(sql`
        SELECT currency, COALESCE(SUM(sale), 0) AS grossCents, COALESCE(SUM(refund), 0) AS refundCents,
          COUNT(sale) AS salesCount, COUNT(refund) AS refundCount
        FROM (
          SELECT currency, paid_amount_cents AS sale, NULL AS refund FROM merchant_charges
          WHERE ${scope} AND ${period(c.paidAt)} AND tx_hash IS NOT NULL
            AND status IN ('paid', 'refund_pending', 'refunded')
          UNION ALL
          SELECT currency, NULL, paid_amount_cents FROM merchant_charges
          WHERE ${scope} AND ${period(c.refundedAt)} AND refund_tx_hash IS NOT NULL
            AND json_extract(metadata_json, '$.refundReceipt.removedAt') IS NULL
        )
        GROUP BY currency ORDER BY currency
      `);
      return rows.map(merchantSalesTotal);
    },

    async getMerchantChargeByTransaction(hash) {
      const key = hash.toLowerCase();
      const [row] = await db
        .select()
        .from(merchantCharges)
        .where(
          or(
            sql`lower(${merchantCharges.txHash}) = ${key}`,
            sql`lower(${merchantCharges.refundTxHash}) = ${key}`
          )
        )
        .limit(1);
      return row ? toMerchantChargeRecord(row) : null;
    },

    async hasPendingMerchantTransfer(network, sender, recipient) {
      const [row] = await db
        .select({ id: merchantCharges.id })
        .from(merchantCharges)
        .where(
          and(
            sql`json_extract(${merchantCharges.metadataJson}, '$.network') = ${network}`,
            or(
              and(
                eq(merchantCharges.status, 'open'),
                sql`json_extract(${merchantCharges.metadataJson}, '$.destination') = ${recipient}`
              ),
              and(
                eq(merchantCharges.status, 'refund_pending'),
                isNull(merchantCharges.refundTxHash),
                eq(merchantCharges.payerAddress, recipient),
                sql`json_extract(${merchantCharges.metadataJson}, '$.destination') = ${sender}`
              )
            )
          )
        )
        .limit(1);
      return Boolean(row);
    },

    async transitionMerchantReceipt(input) {
      const existing = await store.getMerchantCharge(input.id);
      if (!existing) return null;
      const next = merchantReceiptTransition(existing, input);
      if (!next || next === existing) return next;
      const [row] = await db
        .update(merchantCharges)
        .set({
          status: next.status,
          refundApprovalId: next.refundApprovalId,
          metadataJson: JSON.stringify(next.metadata),
          updatedAt: next.updatedAt,
        })
        .where(merchantRevision(existing))
        .returning();
      if (row) return toMerchantChargeRecord(row);
      const latest = await store.getMerchantCharge(input.id);
      const after = latest ? merchantReceiptTransition(latest, input) : null;
      if (!after || after === latest) return after;
      throw new Error('MERCHANT_RECEIPT_CONFLICT');
    },

    async payMerchantChargeAtomic(input) {
      const existing = await store.getMerchantCharge(input.id);
      if (!existing) return { ok: false, reason: 'not_found' };
      const reason = merchantPaymentFailure(existing, input);
      if (reason) return { ok: false, reason };
      const txHash = input.txHash.toLowerCase();
      const metadataJson = JSON.stringify(
        input.observation
          ? { ...existing.metadata, paymentReceipt: input.observation }
          : existing.metadata
      );
      const unused = unusedMerchantTransaction(txHash);
      const settlementDayIso = toUtcDayIso(input.nowIso);
      if (!existing.fixedAmount) {
        const id = newMerchantChargeId();
        const intent = input.observation?.intentId;
        const unusedIntent = intent
          ? sql`NOT EXISTS (SELECT 1 FROM merchant_charges WHERE parent_static_charge_id=${input.id} AND json_extract(metadata_json,'$.paymentReceipt.intentId')=${intent})`
          : sql`1`;
        const [added] = await db.all<{ id: string }>(sql`INSERT INTO merchant_charges
          (id,workspace_id,merchant_customer_id,mode,branch_id,register_id,concept,detail,currency,
           fixed_amount,stellar_uri,pay_url,status,paid_amount_cents,payer_customer_id,payer_address,
           tx_hash,settlement_day_iso,parent_static_charge_id,metadata_json,created_at,updated_at,paid_at)
          SELECT ${id},workspace_id,merchant_customer_id,mode,branch_id,register_id,concept,detail,currency,
           0,stellar_uri,pay_url,'paid',${input.paidAmountCents},${input.payerCustomerId ?? null},${input.payerAddress ?? null},
           ${txHash},${settlementDayIso},id,${metadataJson},${input.nowIso},${input.nowIso},${input.nowIso}
          FROM merchant_charges WHERE id=${input.id} AND status='open' AND fixed_amount=0 AND ${unused} AND ${unusedIntent}
          RETURNING id`);
        if (!added) return { ok: false, reason: 'already_used' };
        const receipt = await store.getMerchantCharge(id);
        if (!receipt) throw new Error('MERCHANT_RECEIPT_MISSING');
        return { ok: true, charge: receipt };
      }
      const [row] = await db
        .update(merchantCharges)
        .set({
          status: 'paid',
          paidAmountCents: input.paidAmountCents,
          payerCustomerId: input.payerCustomerId ?? null,
          payerAddress: input.payerAddress ?? null,
          txHash,
          settlementDayIso,
          paidAt: input.nowIso,
          updatedAt: input.nowIso,
          metadataJson,
        })
        .where(
          and(
            eq(merchantCharges.id, input.id),
            eq(merchantCharges.status, existing.status),
            eq(merchantCharges.metadataJson, JSON.stringify(existing.metadata)),
            eq(merchantCharges.amountCents, input.paidAmountCents),
            unused
          )
        )
        .returning();
      return row
        ? { ok: true, charge: toMerchantChargeRecord(row) }
        : { ok: false, reason: 'already_used' };
    },

    async cancelMerchantChargeAtomic(id, nowIso) {
      const [row] = await db
        .update(merchantCharges)
        .set({
          status: 'cancelled',
          cancelledAt: nowIso,
          updatedAt: nowIso,
        })
        .where(and(eq(merchantCharges.id, id), eq(merchantCharges.status, 'open')))
        .returning();
      return row ? toMerchantChargeRecord(row) : null;
    },

    async markMerchantChargeRefundPending(id, refundApprovalId, nowIso, previousApprovalId = null) {
      const [charge, approval, prior] = await Promise.all([
        store.getMerchantCharge(id),
        store.getPendingApproval(refundApprovalId),
        previousApprovalId ? store.getPendingApproval(previousApprovalId) : null,
      ]);
      if (
        !charge ||
        charge.refundApprovalId !== previousApprovalId ||
        charge.status !== (previousApprovalId ? 'refund_pending' : 'paid') ||
        charge.refundTxHash ||
        charge.metadata.refundReceipt ||
        charge.metadata.paymentReceipt?.removedAt ||
        approval?.status !== 'pending' ||
        approval.expiresAt <= nowIso ||
        approval.createdByUserId !== charge.merchantCustomerId ||
        !matchesMerchantRefund(approval, { ...charge, refundApprovalId: null }) ||
        (previousApprovalId &&
          (prior?.status !== 'pending' ||
            prior.expiresAt > nowIso ||
            !matchesMerchantRefund(prior, charge)))
      )
        return null;
      const t = merchantCharges;
      const assign = db
        .update(t)
        .set({ status: 'refund_pending', refundApprovalId, updatedAt: nowIso })
        .where(
          and(
            eq(t.id, id),
            eq(t.status, charge.status),
            eq(t.metadataJson, JSON.stringify(charge.metadata)),
            eq(t.txHash, charge.txHash!),
            isNull(t.refundTxHash),
            sql`EXISTS(SELECT 1 FROM pending_approvals WHERE id=${refundApprovalId} AND status='pending' AND expires_at>${nowIso})`,
            previousApprovalId
              ? and(
                  eq(t.refundApprovalId, previousApprovalId),
                  sql`EXISTS(SELECT 1 FROM pending_approvals WHERE id=${previousApprovalId} AND status='pending' AND expires_at<=${nowIso})
          AND NOT EXISTS(SELECT 1 FROM wallet_approval_sessions WHERE approval_id=${previousApprovalId}
            AND (consumed_at IS NOT NULL OR execution_result_json IS NOT NULL OR expires_at>${nowIso}))`
                )
              : isNull(t.refundApprovalId)
          )
        )
        .returning();
      if (!previousApprovalId) {
        const [row] = await assign;
        return row ? toMerchantChargeRecord(row) : null;
      }
      const cancel = db
        .update(pendingApprovals)
        .set({ status: 'cancelled', decidedAt: nowIso, decidedByUserId: charge.merchantCustomerId })
        .where(
          and(
            eq(pendingApprovals.id, previousApprovalId),
            eq(pendingApprovals.status, 'pending'),
            sql`EXISTS(SELECT 1 FROM merchant_charges WHERE id=${id} AND refund_approval_id=${refundApprovalId})`
          )
        );
      const [[row]] = await db.batch([assign, cancel]);
      return row ? toMerchantChargeRecord(row) : null;
    },

    async completeMerchantChargeRefund(id, refundTxHash, nowIso, observation) {
      const charge = await store.getMerchantCharge(id);
      if (
        !charge?.refundApprovalId ||
        charge.status !== 'refund_pending' ||
        charge.refundTxHash ||
        charge.metadata.refundReceipt?.intentId !== observation?.intentId
      )
        return null;
      const approval = await store.getPendingApproval(charge.refundApprovalId);
      if (
        !refundTxHash.trim() ||
        approval?.status !== 'approved' ||
        !matchesMerchantRefund(approval, charge)
      )
        return null;
      const hash = refundTxHash.toLowerCase();
      const [row] = await db
        .update(merchantCharges)
        .set({
          status: 'refunded',
          refundTxHash: hash,
          refundedAt: nowIso,
          updatedAt: nowIso,
          metadataJson: JSON.stringify(
            observation ? { ...charge.metadata, refundReceipt: observation } : charge.metadata
          ),
        })
        .where(
          and(
            eq(merchantCharges.id, id),
            eq(merchantCharges.status, 'refund_pending'),
            eq(merchantCharges.refundApprovalId, charge.refundApprovalId),
            isNull(merchantCharges.refundTxHash),
            eq(merchantCharges.metadataJson, JSON.stringify(charge.metadata)),
            unusedMerchantTransaction(hash)
          )
        )
        .returning();
      return row ? toMerchantChargeRecord(row) : null;
    },

    async upsertMerchantWebhook(input) {
      const id = input.id ?? `mwh_${crypto.randomUUID().slice(0, 12)}`;
      const now = new Date().toISOString();
      const createdAt = input.createdAt ?? now;
      const updatedAt = input.updatedAt ?? now;
      const updateSet: Partial<typeof merchantWebhooks.$inferInsert> = {
        url: input.url,
        signingSecret: input.signingSecret,
        updatedAt,
      };
      if (input.events !== undefined) updateSet.eventsJson = JSON.stringify(input.events);
      if (input.notifyWhatsappPhone !== undefined) {
        updateSet.notifyWhatsappPhone = input.notifyWhatsappPhone;
      }
      if (input.notifyEmail !== undefined) updateSet.notifyEmail = input.notifyEmail;
      if (input.active !== undefined) updateSet.active = input.active;
      const [row] = await db
        .insert(merchantWebhooks)
        .values({
          id,
          workspaceId: input.workspaceId,
          url: input.url,
          signingSecret: input.signingSecret,
          eventsJson: JSON.stringify(input.events ?? DEFAULT_MERCHANT_EVENTS),
          notifyWhatsappPhone: input.notifyWhatsappPhone ?? null,
          notifyEmail: input.notifyEmail ?? null,
          active: input.active ?? true,
          createdAt,
          updatedAt,
        })
        .onConflictDoUpdate({
          target: merchantWebhooks.id,
          set: {
            ...updateSet,
            revision: sql`${merchantWebhooks.revision}+1`,
            lastDeliveryJson: null,
          },
          setWhere: and(
            eq(merchantWebhooks.workspaceId, input.workspaceId),
            isNull(merchantWebhooks.merchantCustomerId)
          ),
        })
        .returning();
      if (!row) throw new Error('MERCHANT_WEBHOOK_CONFLICT');
      return toMerchantWebhookRecord(row);
    },

    async listMerchantWebhooks(workspaceId) {
      const rows = await db
        .select()
        .from(merchantWebhooks)
        .where(eq(merchantWebhooks.workspaceId, workspaceId))
        .orderBy(desc(merchantWebhooks.createdAt), desc(merchantWebhooks.id));
      return rows.map(toMerchantWebhookRecord);
    },

    async upsertMerchantReportSchedule(input) {
      const id = input.id ?? `mrs_${crypto.randomUUID().slice(0, 12)}`;
      const now = new Date().toISOString();
      const createdAt = input.createdAt ?? now;
      const updatedAt = input.updatedAt ?? now;
      const updateSet: Partial<typeof merchantReportSchedules.$inferInsert> = {
        workspaceId: input.workspaceId,
        cadence: input.cadence,
        deliveryChannel: input.deliveryChannel,
        destination: input.destination,
        updatedAt,
      };
      if (input.branchId !== undefined) updateSet.branchId = input.branchId;
      if (input.active !== undefined) updateSet.active = input.active;
      if (input.lastSentAt !== undefined) updateSet.lastSentAt = input.lastSentAt;
      const [row] = await db
        .insert(merchantReportSchedules)
        .values({
          id,
          workspaceId: input.workspaceId,
          branchId: input.branchId ?? null,
          cadence: input.cadence,
          deliveryChannel: input.deliveryChannel,
          destination: input.destination,
          active: input.active ?? true,
          lastSentAt: input.lastSentAt ?? null,
          createdAt,
          updatedAt,
        })
        .onConflictDoUpdate({
          target: merchantReportSchedules.id,
          set: updateSet,
        })
        .returning();
      return toMerchantReportScheduleRecord(row!);
    },

    async listMerchantReportSchedules(workspaceId) {
      const rows = await db
        .select()
        .from(merchantReportSchedules)
        .where(eq(merchantReportSchedules.workspaceId, workspaceId))
        .orderBy(desc(merchantReportSchedules.createdAt), desc(merchantReportSchedules.id));
      return rows.map(toMerchantReportScheduleRecord);
    },

    async stageWalletInclusion(input) {
      const position = normalizeCashflowLocation(input);
      if (!position.blockHash) throw new Error('BLOCK_HASH_REQUIRED');
      const [, rows] = await db.batch([
        db
          .insert(walletCashflowInclusions)
          .values({
            ...position,
            blockHash: position.blockHash,
            pendingJson: JSON.stringify(input),
          })
          .onConflictDoNothing(),
        inclusionsFor(position),
      ]);
      return rows.map(toInclusion);
    },

    async listWalletInclusions(input) {
      return (await inclusionsFor(input)).map(toInclusion);
    },

    async completeWalletInclusions(positions) {
      if (!positions.length) return;
      const row = walletCashflowInclusions;
      await db
        .update(row)
        .set({ pendingJson: null })
        .where(sql`${row.position} IN (SELECT value FROM json_each(${JSON.stringify(positions)}))`);
    },

    async upsertWalletCashflowEvent(input) {
      const event = normalizeWalletCashflowEventInput(input);
      const c = walletCashflowEvents;
      const direct = event.logIndex === -1;
      const protocol = hasProtocolDetails(event);
      const owner = and(
        eq(c.customerId, event.customerId),
        eq(c.workspaceId, event.workspaceId),
        eq(c.network, event.network),
        eq(c.txHash, event.txHash),
        eq(c.direction, event.direction)
      );
      const sameLeg = and(
        eq(c.asset, event.asset),
        eq(c.amountMinor, event.amountMinor),
        or(
          sql`lower(${c.counterpartyAddress}) is lower(${event.counterpartyAddress})`,
          and(
            protocol ? undefined : or(isNull(c.reorgedAt), eq(c.logIndex, -1)),
            event.counterpartyAddress ? isNull(c.counterpartyAddress) : sql`1`
          )
        )
      );
      const matches = and(
        owner,
        direct ? sameLeg : or(eq(c.logIndex, event.logIndex), and(eq(c.logIndex, -1), sameLeg))
      );
      const priority = direct
        ? sql`coalesce(${c.referenceId} = ${event.referenceId}, 0) desc, (${c.reorgedAt} is null) desc, (${c.logIndex} >= 0) desc, ${c.logIndex}`
        : sql`${c.logIndex} desc`;
      const target = sql<number>`(select ${c.logIndex} from ${c} where ${matches} order by ${priority} limit 1)`;
      const useQuote =
        event.amountUsdCents === null
          ? sql`0`
          : event.fxSource === 'unquoted'
            ? isNull(c.amountUsdCents)
            : or(isNull(c.amountUsdCents), eq(c.fxSource, 'unquoted'));
      const r = walletCashflowRemovals;
      const removed = sql<
        string | null
      >`(select ${r.reorgedAt} from ${r} where ${blockingRemoval(event)} order by ${r.reorgedAt} desc limit 1)`;
      const current = and(owner, eq(c.logIndex, target));
      const eligible = and(
        isNull(removed),
        direct && event.blockOrLedger === null
          ? undefined
          : or(
              isNull(c.blockOrLedger),
              event.blockOrLedger === null
                ? eq(c.logIndex, -1)
                : lte(c.blockOrLedger, event.blockOrLedger)
            )
      );
      const canUpdate =
        direct && event.blockOrLedger === null ? or(isNotNull(c.reorgedAt), eligible) : eligible;
      const replacement =
        direct && event.blockOrLedger !== null
          ? sql`(${c.reorgedAt} IS NOT NULL OR ${c.blockOrLedger} IS NOT ${event.blockOrLedger} OR ${c.blockHash} IS NOT ${event.blockHash}) AND EXISTS (
            SELECT 1 FROM chain_receipts t WHERE t.network=wallet_cashflow_events.network
              AND t.tx_hash=wallet_cashflow_events.tx_hash AND t.status='confirmed'
              AND t.block_or_ledger=${event.blockOrLedger} AND t.block_hash IS ${event.blockHash}
          )`
          : sql`0`;
      const exact = and(owner, eq(c.logIndex, event.logIndex));
      const newBlock = or(
        isNotNull(c.reorgedAt),
        event.blockOrLedger === null
          ? undefined
          : sql`${event.blockOrLedger} is not ${c.blockOrLedger}`
      );
      const [updated, replaced, inserted, unchanged] = await db.batch([
        db
          .update(c)
          .set({
            logIndex: direct
              ? sql`case when ${replacement} then -1 else ${c.logIndex} end`
              : event.logIndex,
            blockOrLedger: direct
              ? sql`case when ${replacement} then ${event.blockOrLedger} else coalesce(${c.blockOrLedger}, ${event.blockOrLedger}) end`
              : sql`coalesce(${event.blockOrLedger}, ${c.blockOrLedger})`,
            blockHash: direct
              ? sql`case when ${replacement} then ${event.blockHash} else coalesce(${c.blockHash}, ${event.blockHash ?? null}) end`
              : (event.blockHash ?? sql`case when ${newBlock} then null else ${c.blockHash} end`),
            kind: protocol ? event.kind : c.kind,
            category:
              protocol && event.category !== 'other'
                ? event.category
                : sql`case when ${c.category} = 'other' then ${event.category} else ${c.category} end`,
            provenance: protocol ? event.provenance : c.provenance,
            amountUsdCents: sql`case when ${useQuote} then ${event.amountUsdCents} else ${c.amountUsdCents} end`,
            fxRateMicros: sql`case when ${useQuote} then ${event.fxRateMicros} else ${c.fxRateMicros} end`,
            fxSource: sql`case when ${useQuote} then ${event.fxSource} else ${c.fxSource} end`,
            counterpartyAddress: sql`coalesce(${c.counterpartyAddress}, ${event.counterpartyAddress})`,
            counterpartyLabel:
              protocol && event.counterpartyLabel
                ? event.counterpartyLabel
                : sql`coalesce(${c.counterpartyLabel}, ${event.counterpartyLabel})`,
            referenceId:
              protocol && event.referenceId
                ? event.referenceId
                : sql`coalesce(${c.referenceId}, ${event.referenceId})`,
            occurredAtMs: direct
              ? c.occurredAtMs
              : sql`case when ${c.logIndex} = -1 or ${newBlock} then ${event.occurredAtMs} else ${c.occurredAtMs} end`,
            reorgedAt: direct
              ? sql`case when ${replacement} then null else ${c.reorgedAt} end`
              : removed,
            updatedAt: event.updatedAt,
          })
          .where(and(current, canUpdate, direct ? undefined : sameLeg))
          .returning(),
        db
          .update(c)
          .set({ ...event, id: c.id, createdAt: c.createdAt })
          .where(direct ? sql`0` : and(exact, isNotNull(c.reorgedAt), canUpdate))
          .returning(),
        db
          .insert(c)
          .values({
            ...event,
            reorgedAt: removed,
            logIndex: sql`coalesce(${target}, ${event.logIndex})`,
          })
          .onConflictDoNothing()
          .returning(),
        db
          .select()
          .from(c)
          .where(canUpdate ? and(current, not(canUpdate)) : current)
          .limit(1),
      ]);
      const row = updated[0] ?? replaced[0] ?? inserted[0] ?? unchanged[0];
      if (!row) throw new Error('Conflicting wallet cashflow identity');
      return { record: toWalletCashflowEventRecord(row), created: inserted.length > 0 };
    },

    async tombstoneWalletCashflowEvents(input) {
      const c = walletCashflowEvents;
      const r = walletCashflowRemovals;
      const loc = normalizeCashflowLocation(input);
      const affected = and(
        matchingCashflowRows(loc),
        loc.blockHash === null ? undefined : or(isNull(c.blockHash), eq(c.blockHash, loc.blockHash))
      );
      const through =
        loc.blockOrLedger ?? sql`(select max(${c.blockOrLedger}) from ${c} where ${affected})`;
      const height =
        loc.blockOrLedger ??
        sql`(select ${r.blockOrLedger} from ${r}
             where ${r.network} = ${loc.network} and ${r.txHash} = ${loc.txHash}
               and ${r.logIndex} = ${loc.logIndex} and ${r.blockHash} = ${loc.blockHash ?? ''})`;
      const [, rows] = await db.batch([
        db
          .insert(r)
          .values({
            ...loc,
            blockHash: loc.blockHash ?? '',
            blockOrLedger: through,
            reorgedAt: input.reorgedAtIso,
          })
          .onConflictDoUpdate({
            target: [r.network, r.txHash, r.logIndex, r.blockHash],
            set: { blockOrLedger: sql`excluded.block_or_ledger`, reorgedAt: input.reorgedAtIso },
            setWhere:
              loc.blockOrLedger === null
                ? sql`0`
                : sql`excluded.block_or_ledger > coalesce(${r.blockOrLedger}, -1)`,
          }),
        db
          .update(c)
          .set({ reorgedAt: input.reorgedAtIso, updatedAt: input.reorgedAtIso })
          .where(
            and(
              affected,
              isNull(c.reorgedAt),
              or(isNull(c.blockOrLedger), lte(c.blockOrLedger, height))
            )
          )
          .returning({ id: c.id }),
      ]);
      return rows.length;
    },

    async listWalletCashflowOwners(input) {
      const c = walletCashflowEvents;
      const rows = await db
        .selectDistinct({ customerId: c.customerId })
        .from(c)
        .where(matchingCashflowRows(input))
        .orderBy(asc(c.customerId));
      return rows.map((row) => row.customerId);
    },

    async isWalletCashflowRemoved(input) {
      const r = walletCashflowRemovals;
      const [row] = await db
        .select({ txHash: r.txHash })
        .from(r)
        .where(blockingRemoval(input))
        .limit(1);
      return Boolean(row);
    },

    async listWalletCashflowByTransaction(input) {
      const c = walletCashflowEvents;
      const rows = await db
        .select()
        .from(c)
        .where(
          and(
            eq(c.network, input.network),
            eq(c.txHash, input.txHash.trim().toLowerCase()),
            input.logIndex == null ? undefined : eq(c.logIndex, input.logIndex),
            input.customerId === undefined ? undefined : eq(c.customerId, input.customerId),
            input.workspaceId === undefined ? undefined : eq(c.workspaceId, input.workspaceId),
            input.includeReorged ? undefined : isNull(c.reorgedAt)
          )
        )
        .orderBy(asc(c.logIndex), asc(c.id));
      return rows.map(toWalletCashflowEventRecord);
    },

    async activityReceipts({ customerId, workspaceId, txHashes }) {
      if (!txHashes.length) return { deposits: [], settlements: [], approvals: [] };
      const d = inboundDeposits,
        s = remittanceSettlements,
        a = walletApprovalSessions;
      const hashes = sql`(SELECT value FROM json_each(${JSON.stringify(txHashes.map((h) => h.toLowerCase()))}))`;
      const [deposits, settlements, approvals] = await db.batch([
        db
          .select()
          .from(d)
          .where(
            and(
              eq(d.workspaceId, workspaceId),
              eq(d.customerId, customerId),
              sql`${d.txHash} IN ${hashes}`,
              currentDeposit(d)
            )
          ),
        db
          .select()
          .from(s)
          .where(
            and(
              eq(s.workspaceId, workspaceId),
              eq(s.customerId, customerId),
              sql`lower(${s.walletTxHash}) IN ${hashes}`
            )
          ),
        db
          .select({ intentId: a.intentId, execution: a.executionResultJson })
          .from(a)
          .where(
            and(
              eq(a.workspaceId, workspaceId),
              eq(a.customerId, customerId),
              sql`lower(json_extract(${a.executionResultJson},'$.txHash')) IN ${hashes}`
            )
          ),
      ]);
      return {
        deposits: deposits.map(toInboundDepositRecord),
        settlements: settlements.map(toRemittanceSettlementRecord),
        approvals: approvals.map(({ intentId, execution }) => ({
          intentId,
          executionResult: execution ? JSON.parse(execution) : null,
        })),
      };
    },

    async listWalletCashflowEvents(input) {
      const safeLimit = clampWalletCashflowListLimit(input.limit);
      if (safeLimit === 0) return [];
      const conditions = [
        eq(walletCashflowEvents.customerId, input.customerId),
        gte(walletCashflowEvents.occurredAtMs, input.fromMs),
        lte(walletCashflowEvents.occurredAtMs, input.toMs),
      ];
      if (input.id !== undefined) conditions.push(eq(walletCashflowEvents.id, input.id));
      if (input.displayDirection)
        conditions.push(
          eq(walletCashflowEvents.direction, input.displayDirection),
          not(
            and(
              eq(walletCashflowEvents.kind, 'swap_neutral'),
              eq(walletCashflowEvents.provenance, 'claimable_link')
            )!
          )
        );
      const order = input.order === 'desc' ? desc : asc;
      if (input.workspaceId !== undefined)
        conditions.push(eq(walletCashflowEvents.workspaceId, input.workspaceId));
      if (input.after) {
        const operator = input.order === 'desc' ? sql`<` : sql`>`;
        conditions.push(
          sql`(${walletCashflowEvents.occurredAtMs}, ${walletCashflowEvents.id}) ${operator} (${input.after.occurredAtMs}, ${input.after.id})`
        );
      }
      if (input.includeReorged !== true) {
        conditions.push(isNull(walletCashflowEvents.reorgedAt));
      }
      const rows = await db
        .select()
        .from(walletCashflowEvents)
        .where(and(...conditions))
        .orderBy(order(walletCashflowEvents.occurredAtMs), order(walletCashflowEvents.id))
        .limit(safeLimit);
      return rows.map(toWalletCashflowEventRecord);
    },

    async getTreasuryPolicy(workspaceId) {
      const [row] = await db
        .select()
        .from(treasuryPolicies)
        .where(eq(treasuryPolicies.workspaceId, workspaceId))
        .limit(1);
      return row ? toTreasuryPolicyRecord(row) : null;
    },

    async upsertTreasuryPolicy(input) {
      validateUpsertTreasuryPolicyInput(input);
      const now = new Date().toISOString();
      const createdAt = input.createdAt ?? now;
      const updatedAt = input.updatedAt ?? now;
      const pending = input.pendingApproval;
      if (pending && pending.payload['currentPolicyVersion'] !== input.expectedPolicyVersion)
        return null;
      const eligible =
        pending &&
        and(
          eq(pendingApprovals.id, pending.id),
          eq(pendingApprovals.workspaceId, input.workspaceId),
          eq(pendingApprovals.createdByUserId, input.updatedByUserId),
          eq(pendingApprovals.actionType, 'wallet.update_treasury_policy'),
          eq(pendingApprovals.status, 'pending'),
          gt(pendingApprovals.expiresAt, updatedAt),
          eq(pendingApprovals.payloadJson, JSON.stringify(pending.payload))
        );
      const allowed =
        eligible &&
        exists(db.select({ id: pendingApprovals.id }).from(pendingApprovals).where(eligible));
      const fields = {
        customerId: input.customerId,
        enabled: input.enabled,
        killSwitchEngaged: input.killSwitchEngaged,
        environment: input.environment,
        allowedRailsJson: JSON.stringify(input.allowedRails),
        allowedChainsJson: JSON.stringify(input.allowedChains),
        allowedAssetsJson: JSON.stringify(input.allowedAssets),
        allowedDestinationsJson: JSON.stringify(input.allowedDestinations),
        requireOwnTreasuryDestination: input.requireOwnTreasuryDestination,
        maxSingleTransferUsdCents: input.maxSingleTransferUsdCents,
        maxDailyVolumeUsdCents: input.maxDailyVolumeUsdCents,
        dailySpentUsdCents: input.dailySpentUsdCents,
        spentDayUtcIso: input.spentDayUtcIso,
        maxWeeklyVolumeUsdCents: input.maxWeeklyVolumeUsdCents,
        weeklySpentUsdCents: input.weeklySpentUsdCents,
        spentWeekUtcIso: input.spentWeekUtcIso,
        requirePasskeyAboveUsdCents: input.requirePasskeyAboveUsdCents,
        maxSlippageBps: input.maxSlippageBps,
        maxBridgeFeeUsdCents: input.maxBridgeFeeUsdCents,
        maxNativeGasStroops: input.maxNativeGasStroops,
        minLayerzeroDvnCount: input.minLayerzeroDvnCount,
        requiredLayerzeroDvnsJson: JSON.stringify(input.requiredLayerzeroDvns),
        allowedAxelarItsTokenIdsJson: JSON.stringify(input.allowedAxelarItsTokenIds),
        cooldownSeconds: input.cooldownSeconds,
        lastExecutedAt: input.lastExecutedAt,
        updatedByUserId: input.updatedByUserId,
        updatedByApprovalId: pending?.id ?? input.updatedByApprovalId ?? null,
        updatedAt,
      };
      const policy = treasuryPolicies;
      const create = () => {
        const values = { workspaceId: input.workspaceId, ...fields, createdAt };
        const insert = db.insert(policy);
        if (!allowed) return insert.values(values).onConflictDoNothing().returning();
        const columns = getTableColumns(policy);
        const select = (Object.keys(columns) as (keyof typeof columns)[]).map((key) => {
          const column = columns[key];
          const value = key === 'policyVersion' ? 1 : (values[key] ?? column.default ?? null);
          return sql.param(value, column);
        });
        return insert
          .select(sql`SELECT ${sql.join(select, sql`, `)} WHERE ${allowed}`)
          .onConflictDoNothing()
          .returning();
      };
      const write =
        input.expectedPolicyVersion === 0
          ? create()
          : db
              .update(policy)
              .set({ ...fields, policyVersion: sql`${policy.policyVersion} + 1` })
              .where(
                and(
                  eq(policy.workspaceId, input.workspaceId),
                  eq(policy.policyVersion, input.expectedPolicyVersion),
                  allowed
                )
              )
              .returning();
      if (!pending) {
        const [row] = await write;
        return row ? toTreasuryPolicyRecord(row) : null;
      }
      const approve = db
        .update(pendingApprovals)
        .set({ status: 'approved', decidedByUserId: input.updatedByUserId, decidedAt: updatedAt })
        .where(
          and(
            eligible,
            exists(
              db
                .select({ id: policy.workspaceId })
                .from(policy)
                .where(
                  and(
                    eq(policy.workspaceId, input.workspaceId),
                    eq(policy.updatedByApprovalId, pending.id),
                    eq(policy.policyVersion, input.expectedPolicyVersion + 1)
                  )
                )
            )
          )
        );
      const [[row]] = await db.batch([write, approve]);
      return row ? toTreasuryPolicyRecord(row) : null;
    },

    async engageTreasuryKillSwitch({ workspaceId, actorId, environment, nowIso }) {
      const freeze = {
        killSwitchEngaged: true,
        updatedByUserId: actorId,
        updatedByApprovalId: null,
        updatedAt: nowIso,
      };
      const [row] = await db
        .insert(treasuryPolicies)
        .values({
          workspaceId,
          customerId: actorId,
          enabled: false,
          environment,
          allowedRailsJson: '[]',
          allowedAssetsJson: '[]',
          maxSingleTransferUsdCents: 0,
          maxDailyVolumeUsdCents: 0,
          maxWeeklyVolumeUsdCents: 0,
          createdAt: nowIso,
          ...freeze,
        })
        .onConflictDoUpdate({
          target: treasuryPolicies.workspaceId,
          set: { ...freeze, policyVersion: sql`${treasuryPolicies.policyVersion} + 1` },
        })
        .returning();
      return toTreasuryPolicyRecord(row!);
    },

    async isTreasurySourceLinked(address) {
      const [row] = await db
        .select({ customerId: customerWallets.customerId })
        .from(customerWallets)
        .where(customerWalletAddress(address))
        .limit(1);
      return Boolean(row);
    },

    async consumeTreasuryPolicyBudget(input) {
      const { submission } = input;
      if (!Number.isSafeInteger(input.amountUsdCents) || input.amountUsdCents <= 0) {
        return { ok: false, reason: 'limit_or_cooldown_exceeded' };
      }
      const nowIso = normalizeTreasuryNowIso(input.nowIso);
      const todayUtcIso = toUtcDayIso(nowIso);
      const weekUtcIso = toUtcIsoWeek(nowIso);

      const [transferRow] = await db
        .select()
        .from(treasuryTransfers)
        .where(eq(treasuryTransfers.transferId, input.transferId))
        .limit(1);
      if (!transferRow || transferRow.workspaceId !== input.workspaceId) {
        return { ok: false, reason: 'transfer_not_found' };
      }
      if (transferRow.budgetConsumed) {
        const [existingPolicy] = await db
          .select()
          .from(treasuryPolicies)
          .where(eq(treasuryPolicies.workspaceId, input.workspaceId))
          .limit(1);
        if (!existingPolicy) {
          return { ok: false, reason: 'policy_not_found' };
        }
        return {
          ok: true,
          alreadyConsumedForTransfer: true,
          policy: toTreasuryPolicyRecord(existingPolicy),
        };
      }
      if (
        transferRow.status !== 'approved' ||
        transferRow.amountUsdCents !== input.amountUsdCents
      ) {
        return { ok: false, reason: 'transfer_not_approved' };
      }

      const [precheckPolicyRow] = await db
        .select()
        .from(treasuryPolicies)
        .where(eq(treasuryPolicies.workspaceId, input.workspaceId))
        .limit(1);
      if (!precheckPolicyRow) {
        return { ok: false, reason: 'policy_not_found' };
      }
      const precheckPolicy = toTreasuryPolicyRecord(precheckPolicyRow);
      if (
        !precheckPolicy.enabled ||
        precheckPolicy.killSwitchEngaged ||
        (submission &&
          (precheckPolicy.policyVersion !== submission.policyVersion ||
            precheckPolicy.customerId !== submission.customerId))
      ) {
        return { ok: false, reason: 'policy_disabled_or_killed' };
      }
      const projectedDaily =
        effectiveTreasuryDailySpentUsdCents(precheckPolicy, nowIso) + input.amountUsdCents;
      const projectedWeekly =
        effectiveTreasuryWeeklySpentUsdCents(precheckPolicy, nowIso) + input.amountUsdCents;
      if (
        input.amountUsdCents > precheckPolicy.maxSingleTransferUsdCents ||
        projectedDaily > precheckPolicy.maxDailyVolumeUsdCents ||
        projectedWeekly > precheckPolicy.maxWeeklyVolumeUsdCents ||
        !isTreasuryCooldownSatisfied(precheckPolicy, nowIso)
      ) {
        return { ok: false, reason: 'limit_or_cooldown_exceeded' };
      }

      const [claimed] = await db
        .update(treasuryTransfers)
        .set({
          budgetConsumed: true,
          budgetDayUtcIso: todayUtcIso,
          budgetWeekUtcIso: weekUtcIso,
          ...(submission
            ? { trackingJson: JSON.stringify({ termsHash: submission.termsHash }) }
            : {}),
          updatedAt: nowIso,
        })
        .where(
          and(
            eq(treasuryTransfers.transferId, input.transferId),
            eq(treasuryTransfers.workspaceId, input.workspaceId),
            eq(treasuryTransfers.status, 'approved'),
            eq(treasuryTransfers.amountUsdCents, input.amountUsdCents),
            submission
              ? and(
                  eq(treasuryTransfers.customerId, submission.customerId),
                  eq(treasuryTransfers.approvalId, submission.approvalId),
                  sql`not exists (select 1 from ${customerWallets} where ${customerWalletAddress(treasuryTransfers.sourceAddress)})`,
                  isNull(treasuryTransfers.trackingJson),
                  isNull(treasuryTransfers.sourceTxHash),
                  gt(treasuryTransfers.quoteExpiresAt, nowIso)
                )
              : undefined,
            eq(treasuryTransfers.budgetConsumed, false)
          )
        )
        .returning();
      if (!claimed) {
        const [latestTransfer] = await db
          .select()
          .from(treasuryTransfers)
          .where(eq(treasuryTransfers.transferId, input.transferId))
          .limit(1);
        if (!latestTransfer || latestTransfer.workspaceId !== input.workspaceId) {
          return { ok: false, reason: 'transfer_not_found' };
        }
        if (latestTransfer.budgetConsumed) {
          const [latestPolicy] = await db
            .select()
            .from(treasuryPolicies)
            .where(eq(treasuryPolicies.workspaceId, input.workspaceId))
            .limit(1);
          if (!latestPolicy) {
            return { ok: false, reason: 'policy_not_found' };
          }
          return {
            ok: true,
            alreadyConsumedForTransfer: true,
            policy: toTreasuryPolicyRecord(latestPolicy),
          };
        }
        return { ok: false, reason: 'transfer_not_approved' };
      }

      const effectiveDailyExpr = sql`(CASE WHEN ${treasuryPolicies.spentDayUtcIso} = ${todayUtcIso} THEN ${treasuryPolicies.dailySpentUsdCents} ELSE 0 END)`;
      const effectiveWeeklyExpr = sql`(CASE WHEN ${treasuryPolicies.spentWeekUtcIso} = ${weekUtcIso} THEN ${treasuryPolicies.weeklySpentUsdCents} ELSE 0 END)`;
      const [updatedPolicy] = await db
        .update(treasuryPolicies)
        .set({
          dailySpentUsdCents: sql`${effectiveDailyExpr} + ${input.amountUsdCents}`,
          spentDayUtcIso: todayUtcIso,
          weeklySpentUsdCents: sql`${effectiveWeeklyExpr} + ${input.amountUsdCents}`,
          spentWeekUtcIso: weekUtcIso,
          lastExecutedAt: nowIso,
          updatedAt: nowIso,
        })
        .where(
          and(
            eq(treasuryPolicies.workspaceId, input.workspaceId),
            eq(treasuryPolicies.enabled, true),
            eq(treasuryPolicies.killSwitchEngaged, false),
            submission
              ? and(
                  eq(treasuryPolicies.policyVersion, submission.policyVersion),
                  eq(treasuryPolicies.customerId, submission.customerId)
                )
              : undefined,
            sql`${input.amountUsdCents} <= ${treasuryPolicies.maxSingleTransferUsdCents}`,
            sql`${effectiveDailyExpr} + ${input.amountUsdCents} <= ${treasuryPolicies.maxDailyVolumeUsdCents}`,
            sql`${effectiveWeeklyExpr} + ${input.amountUsdCents} <= ${treasuryPolicies.maxWeeklyVolumeUsdCents}`,
            sql`(${treasuryPolicies.cooldownSeconds} = 0 OR ${treasuryPolicies.lastExecutedAt} IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', ${treasuryPolicies.lastExecutedAt}, '+' || ${treasuryPolicies.cooldownSeconds} || ' seconds') <= ${nowIso})`
          )
        )
        .returning();

      if (updatedPolicy) {
        return {
          ok: true,
          alreadyConsumedForTransfer: false,
          policy: toTreasuryPolicyRecord(updatedPolicy),
        };
      }

      await db
        .update(treasuryTransfers)
        .set({
          budgetConsumed: false,
          budgetDayUtcIso: null,
          budgetWeekUtcIso: null,
          ...(submission ? { trackingJson: null } : {}),
          updatedAt: nowIso,
        })
        .where(
          and(
            eq(treasuryTransfers.transferId, input.transferId),
            eq(treasuryTransfers.workspaceId, input.workspaceId),
            eq(treasuryTransfers.budgetConsumed, true),
            isNull(treasuryTransfers.sourceTxHash)
          )
        );

      const [latestPolicy] = await db
        .select()
        .from(treasuryPolicies)
        .where(eq(treasuryPolicies.workspaceId, input.workspaceId))
        .limit(1);
      if (!latestPolicy) {
        return { ok: false, reason: 'policy_not_found' };
      }
      if (!latestPolicy.enabled || latestPolicy.killSwitchEngaged) {
        return { ok: false, reason: 'policy_disabled_or_killed' };
      }
      return { ok: false, reason: 'limit_or_cooldown_exceeded' };
    },

    async releaseTreasuryPolicyBudgetPreBurn(input) {
      const nowIso = normalizeTreasuryNowIso(input.nowIso);
      const [claimed] = await db
        .update(treasuryTransfers)
        .set({
          budgetConsumed: false,
          updatedAt: nowIso,
        })
        .where(
          and(
            eq(treasuryTransfers.transferId, input.transferId),
            eq(treasuryTransfers.workspaceId, input.workspaceId),
            eq(treasuryTransfers.budgetConsumed, true),
            isNull(treasuryTransfers.trackingJson),
            isNull(treasuryTransfers.sourceTxHash)
          )
        )
        .returning();
      if (!claimed) return false;

      const refundAmount = claimed.amountUsdCents;
      const nextDailyExpr =
        claimed.budgetDayUtcIso !== null
          ? sql`CASE WHEN ${treasuryPolicies.spentDayUtcIso} = ${claimed.budgetDayUtcIso} THEN MAX(0, ${treasuryPolicies.dailySpentUsdCents} - ${refundAmount}) ELSE ${treasuryPolicies.dailySpentUsdCents} END`
          : treasuryPolicies.dailySpentUsdCents;
      const nextWeeklyExpr =
        claimed.budgetWeekUtcIso !== null
          ? sql`CASE WHEN ${treasuryPolicies.spentWeekUtcIso} = ${claimed.budgetWeekUtcIso} THEN MAX(0, ${treasuryPolicies.weeklySpentUsdCents} - ${refundAmount}) ELSE ${treasuryPolicies.weeklySpentUsdCents} END`
          : treasuryPolicies.weeklySpentUsdCents;

      await db
        .update(treasuryPolicies)
        .set({
          dailySpentUsdCents: nextDailyExpr,
          weeklySpentUsdCents: nextWeeklyExpr,
          updatedAt: nowIso,
        })
        .where(eq(treasuryPolicies.workspaceId, input.workspaceId));

      await db
        .update(treasuryTransfers)
        .set({
          budgetDayUtcIso: null,
          budgetWeekUtcIso: null,
        })
        .where(
          and(
            eq(treasuryTransfers.transferId, input.transferId),
            eq(treasuryTransfers.workspaceId, input.workspaceId),
            eq(treasuryTransfers.budgetConsumed, false)
          )
        );

      return true;
    },

    async saveTreasuryTransfer(input) {
      validateSaveTreasuryTransferInput(input);
      const transferId = input.transferId ?? `trf_${crypto.randomUUID().slice(0, 12)}`;
      const now = new Date().toISOString();
      const createdAt = input.createdAt ?? now;
      const updatedAt = input.updatedAt ?? now;

      const updateSet: Record<string, unknown> = {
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
        amountSourceMinor: input.amountSourceMinor,
        expectedDestinationMinor: input.expectedDestinationMinor,
        amountUsdCents: input.amountUsdCents,
        quoteJson: JSON.stringify(input.quote),
        preparedPayloadJson: JSON.stringify(input.preparedPayload),
        quoteExpiresAt: input.quoteExpiresAt,
        updatedAt,
        // Never allow a stale transfer write to reset budget_consumed from 1 to 0;
        // only releaseTreasuryPolicyBudgetPreBurn can release a pre-burned budget claim.
        budgetConsumed: sql`CASE WHEN ${treasuryTransfers.budgetConsumed} = 1 THEN 1 ELSE excluded.budget_consumed END`,
      };
      if (input.budgetDayUtcIso !== undefined) {
        updateSet.budgetDayUtcIso = sql`CASE WHEN ${treasuryTransfers.budgetConsumed} = 1 THEN ${treasuryTransfers.budgetDayUtcIso} ELSE excluded.budget_day_utc_iso END`;
      }
      if (input.budgetWeekUtcIso !== undefined) {
        updateSet.budgetWeekUtcIso = sql`CASE WHEN ${treasuryTransfers.budgetConsumed} = 1 THEN ${treasuryTransfers.budgetWeekUtcIso} ELSE excluded.budget_week_utc_iso END`;
      }
      if (input.isOwnTreasuryRebalance !== undefined) {
        updateSet.isOwnTreasuryRebalance = input.isOwnTreasuryRebalance;
      }
      if (input.actualDestinationMinor !== undefined) {
        updateSet.actualDestinationMinor = input.actualDestinationMinor;
      }
      if (input.bridgeFeeUsdCents !== undefined) {
        updateSet.bridgeFeeUsdCents = input.bridgeFeeUsdCents;
      }
      if (input.nativeGasFeeMinor !== undefined) {
        updateSet.nativeGasFeeMinor = input.nativeGasFeeMinor;
      }
      if (input.approvalId !== undefined) updateSet.approvalId = input.approvalId;
      if (input.approvalIntentId !== undefined) {
        updateSet.approvalIntentId = input.approvalIntentId;
      }
      if (input.sourceTxHash !== undefined) updateSet.sourceTxHash = input.sourceTxHash;
      if (input.externalMessageId !== undefined) {
        updateSet.externalMessageId = input.externalMessageId;
      }
      if (input.destinationTxHash !== undefined) {
        updateSet.destinationTxHash = input.destinationTxHash;
      }
      if (input.tracking !== undefined) {
        updateSet.trackingJson = input.tracking === null ? null : JSON.stringify(input.tracking);
      }
      if (input.history !== undefined) {
        updateSet.historyJson = JSON.stringify(input.history);
      }
      if (input.errorCode !== undefined) updateSet.errorCode = input.errorCode;
      if (input.errorMessage !== undefined) updateSet.errorMessage = input.errorMessage;
      if (input.completedAt !== undefined) updateSet.completedAt = input.completedAt;

      const [row] = await db
        .insert(treasuryTransfers)
        .values({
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
          isOwnTreasuryRebalance: input.isOwnTreasuryRebalance ?? true,
          amountSourceMinor: input.amountSourceMinor,
          expectedDestinationMinor: input.expectedDestinationMinor,
          actualDestinationMinor: input.actualDestinationMinor ?? null,
          amountUsdCents: input.amountUsdCents,
          bridgeFeeUsdCents: input.bridgeFeeUsdCents ?? 0,
          nativeGasFeeMinor: input.nativeGasFeeMinor ?? '0',
          approvalId: input.approvalId ?? null,
          approvalIntentId: input.approvalIntentId ?? null,
          budgetConsumed: input.budgetConsumed ?? false,
          budgetDayUtcIso: input.budgetDayUtcIso ?? null,
          budgetWeekUtcIso: input.budgetWeekUtcIso ?? null,
          sourceTxHash: input.sourceTxHash ?? null,
          externalMessageId: input.externalMessageId ?? null,
          destinationTxHash: input.destinationTxHash ?? null,
          quoteJson: JSON.stringify(input.quote),
          preparedPayloadJson: JSON.stringify(input.preparedPayload),
          trackingJson:
            input.tracking !== undefined && input.tracking !== null
              ? JSON.stringify(input.tracking)
              : null,
          historyJson: JSON.stringify(input.history ?? []),
          errorCode: input.errorCode ?? null,
          errorMessage: input.errorMessage ?? null,
          quoteExpiresAt: input.quoteExpiresAt,
          createdAt,
          updatedAt,
          completedAt: input.completedAt ?? null,
        })
        .onConflictDoUpdate({
          target: treasuryTransfers.transferId,
          set: updateSet,
          setWhere: sql`json_extract(${treasuryTransfers.trackingJson}, '$.termsHash') IS NULL`,
        })
        .returning();
      if (!row) throw new Error('TREASURY_SUBMISSION_LOCKED');
      return toTreasuryTransferRecord(row);
    },

    async transitionTreasuryTransfer({ expected, next }) {
      const t = treasuryTransfers;
      if (!expected.tracking || !next.tracking) return null;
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
      try {
        const [row] = await db
          .update(t)
          .set({
            status,
            sourceTxHash,
            destinationTxHash,
            externalMessageId,
            actualDestinationMinor,
            errorCode,
            updatedAt,
            completedAt,
            trackingJson: JSON.stringify(tracking),
            historyJson: JSON.stringify(history),
          })
          .where(
            and(
              eq(t.transferId, expected.transferId),
              eq(t.workspaceId, expected.workspaceId),
              eq(t.budgetConsumed, true),
              eq(t.status, expected.status),
              eq(t.trackingJson, JSON.stringify(expected.tracking)),
              eq(t.historyJson, JSON.stringify(expected.history))
            )
          )
          .returning();
        return row ? toTreasuryTransferRecord(row) : null;
      } catch (error) {
        if (isUniqueConstraintError(error)) return null;
        throw error;
      }
    },

    async getTreasuryTransferByTransaction(network, txHash) {
      const t = treasuryTransfers;
      const hash = txHash.toLowerCase();
      const [row, ambiguous] = await db
        .select()
        .from(t)
        .where(
          or(
            and(eq(t.sourceChain, network), eq(t.sourceTxHash, hash)),
            and(eq(t.destinationChain, network), eq(t.destinationTxHash, hash))
          )
        )
        .limit(2);
      return row && !ambiguous ? toTreasuryTransferRecord(row) : null;
    },

    async getTreasuryTransfer(transferId) {
      const [row] = await db
        .select()
        .from(treasuryTransfers)
        .where(eq(treasuryTransfers.transferId, transferId))
        .limit(1);
      return row ? toTreasuryTransferRecord(row) : null;
    },

    async getTreasuryTransferByIdempotencyKey(workspaceId, idempotencyKey) {
      const [row] = await db
        .select()
        .from(treasuryTransfers)
        .where(
          and(
            eq(treasuryTransfers.workspaceId, workspaceId),
            eq(treasuryTransfers.idempotencyKey, idempotencyKey)
          )
        )
        .limit(1);
      return row ? toTreasuryTransferRecord(row) : null;
    },

    async getTreasuryTransferByApprovalId(approvalId) {
      const [row] = await db
        .select()
        .from(treasuryTransfers)
        .where(eq(treasuryTransfers.approvalId, approvalId))
        .orderBy(desc(treasuryTransfers.createdAt), desc(treasuryTransfers.transferId))
        .limit(1);
      return row ? toTreasuryTransferRecord(row) : null;
    },

    async listTreasuryTransfers(workspaceId, filter) {
      const safeLimit =
        filter?.limit !== undefined && Number.isFinite(filter.limit)
          ? Math.max(0, Math.trunc(filter.limit))
          : undefined;
      if (safeLimit === 0) return [];
      const conditions = [eq(treasuryTransfers.workspaceId, workspaceId)];
      if (filter?.status !== undefined) {
        conditions.push(eq(treasuryTransfers.status, filter.status));
      }
      if (filter?.rail !== undefined) {
        conditions.push(eq(treasuryTransfers.rail, filter.rail));
      }
      if (filter?.sourceTxHash !== undefined) {
        conditions.push(
          sql`lower(${treasuryTransfers.sourceTxHash}) = ${filter.sourceTxHash.toLowerCase()}`
        );
      }
      const query = db
        .select()
        .from(treasuryTransfers)
        .where(and(...conditions))
        .orderBy(desc(treasuryTransfers.createdAt), desc(treasuryTransfers.transferId));
      const rows = safeLimit !== undefined ? await query.limit(safeLimit) : await query;
      return rows.map(toTreasuryTransferRecord);
    },
  };

  return store;
}
