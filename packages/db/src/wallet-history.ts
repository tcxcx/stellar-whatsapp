import { and, desc, eq, inArray, isNull, ne, or, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import { alias } from 'drizzle-orm/sqlite-core';
import {
  toAnchorSessionRecord,
  toClaimablePaymentLinkRecord,
  toMerchantChargeRecord,
  toWalletApprovalSessionRecord,
  toWalletCashflowEventRecord,
} from './row-mappers';
import type * as schema from './schema';
import {
  anchorSessions,
  claimablePaymentLinks,
  customerWallets,
  fxConversions,
  inboundDeposits,
  merchantCharges,
  remittanceSettlements,
  walletApprovalSessions,
  walletCashflowEvents,
  type ReceiptDeliveryStatus,
  type WalletApprovalSessionKind,
} from './schema';
import type { WalletHistoryQuery, WalletHistoryRow, WalletHistorySource } from './store';

/** Approvals that move or ask for money. A cash session and a treasury transfer have their own rows. */
export const PAYMENT_APPROVALS: readonly WalletApprovalSessionKind[] = [
  'transfer',
  'payment_request',
  'claimable_link',
  'cctp_convert',
  'yield_deposit',
  'yield_withdraw',
];

export function newestFirst(
  a: Pick<WalletHistoryRow, 'atMs' | 'id'>,
  b: Pick<WalletHistoryRow, 'atMs' | 'id'>
) {
  return b.atMs - a.atMs || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}

export async function readWalletHistory(
  db: DrizzleD1Database<typeof schema>,
  { customerId, workspaceId, phone, sources, ids, after, limit }: WalletHistoryQuery
): Promise<readonly WalletHistoryRow[]> {
  const approval = walletApprovalSessions;
  const link = claimablePaymentLinks;
  const charge = merchantCharges;
  const cash = anchorSessions;
  const movement = walletCashflowEvents;
  const conversion = fxConversions;
  const settlement = remittanceSettlements;
  const deposit = inboundDeposits;
  const sent = alias(walletApprovalSessions, 'sent');
  const other = alias(customerWallets, 'other');

  const page = (source: WalletHistorySource, at: SQL | AnyColumn, id: AnyColumn) => {
    const prefix = source + ':';
    const last = after && (source === 'movement' ? after.atMs : new Date(after.atMs).toISOString());
    const own = ids
      ?.filter((item) => item.startsWith(prefix))
      .map((item) => item.slice(prefix.length));
    return and(
      sources && !sources.includes(source) ? sql`0` : undefined,
      own && sql`${id} IN (SELECT value FROM json_each(${JSON.stringify(own)}))`,
      after && sql`${at} <= ${last}`,
      after && sql`(${at}, ${prefix} || ${id}) < (${last}, ${after.id})`
    );
  };
  const myLink = or(
    and(eq(link.senderCustomerId, customerId), eq(link.workspaceId, workspaceId)),
    eq(link.claimedByCustomerId, customerId),
    phone === null
      ? undefined
      : and(eq(link.kind, 'payment_request'), inArray(link.recipientHint, [phone, '+' + phone]))
  );
  // One row per event keeps the page size honest, so these never join more than one match.
  const settlementOf = (txHash: SQL) =>
    sql`${settlement.settlementId} = (SELECT x.settlement_id FROM remittance_settlements x WHERE lower(x.wallet_tx_hash) = ${txHash} LIMIT 1)`;
  // The unary plus makes SQLite look up the transaction instead of reading every deposit.
  const depositOf = (txHash: SQL) =>
    sql`${deposit.id} = (SELECT x.id FROM inbound_deposits x WHERE x.network IN ('stellar-testnet', 'stellar-mainnet', 'arc-testnet', 'arc-mainnet') AND x.tx_hash = ${txHash} AND +x.customer_id = ${customerId} LIMIT 1)`;
  const sentBy = sql`${sent.intentId} = json_extract(${settlement.metadataJson}, '$.intentId')`;
  // A D1 batch keys each row by column name, so no two columns of a row may share one.
  const settled = {
    settledFor: sql<string | null>`${settlement.customerId}`.as('settled_for'),
    settledStatus: sql<string | null>`${settlement.status}`.as('settled_status'),
    referenceCode: settlement.referenceCode,
    whatsappStatus: deposit.whatsappStatus,
    notifiedAt: deposit.notifiedAt,
  };

  const approvedAt = sql<string>`coalesce(${approval.consumedAt}, ${approval.createdAt})`;
  const linkAt = sql<string>`CASE WHEN ${link.status} IN ('claimed', 'returned') THEN ${link.updatedAt} ELSE ${link.createdAt} END`;
  const soldAt = sql<string>`coalesce(${charge.paidAt}, ${charge.createdAt})`;
  const cashAt = sql<string>`coalesce(json_extract(${cash.settlement}, '$.confirmedAt'), ${cash.createdAt})`;

  // An index on an expression is skipped when the other side is a plain TEXT column.
  const moved = sql`lower(${movement.txHash})`;
  const legs = ['sourceTxHash', 'sourceBurnTxHash', 'destinationMintTxHash', 'fxTxHash'].map(
    (leg) =>
      sql`lower(json_extract(${conversion.payloadJson}, ${sql.raw(`'$.${leg}'`)})) = ${moved}`
  );
  const owned = or(
    sql`EXISTS (SELECT 1 FROM ${approval} WHERE ${and(
      eq(approval.customerId, customerId),
      ne(approval.sessionKind, 'treasury_transfer'),
      sql`json_extract(${approval.executionResultJson}, '$.network') = lower(${movement.network})`,
      sql`lower(json_extract(${approval.executionResultJson}, '$.txHash')) = ${moved}`
    )})`,
    sql`EXISTS (SELECT 1 FROM ${link} WHERE ${and(
      myLink,
      or(
        eq(link.id, movement.referenceId),
        sql`lower(${link.txHash}) = ${moved}`,
        sql`lower(${link.claimTxHash}) = ${moved}`
      )
    )})`,
    sql`EXISTS (SELECT 1 FROM ${cash} WHERE ${and(
      eq(cash.customerId, customerId),
      or(
        eq(cash.id, movement.referenceId),
        and(eq(cash.network, movement.network), eq(cash.stellarTxHash, movement.txHash))
      )
    )})`,
    and(
      eq(movement.direction, 'inflow'),
      sql`EXISTS (SELECT 1 FROM ${charge} WHERE ${and(
        eq(charge.merchantCustomerId, customerId),
        or(eq(charge.id, movement.referenceId), sql`lower(${charge.txHash}) = ${moved}`)
      )})`
    ),
    sql`EXISTS (SELECT 1 FROM ${conversion} JOIN ${approval}
      ON ${approval.intentId} = substr(${conversion.idempotencyKey}, 6)
      WHERE ${and(
        eq(approval.customerId, customerId),
        or(eq(conversion.conversionId, movement.referenceId), ...legs)
      )})`
  );

  const [approvals, links, sales, cashSessions, movements] = await db.batch([
    db
      .select({
        row: approval,
        at: approvedAt,
        conversionStatus: sql<string | null>`json_extract(${conversion.payloadJson}, '$.status')`,
        payerName: other.displayName,
        covered: sql<number>`EXISTS (SELECT 1 FROM ${link} WHERE ${and(
          sql`${link.id} IN (json_extract(${approval.executionResultJson}, '$.claimableLink.id'), json_extract(${approval.preparedJson}, '$.actionMetadata.requestId'))`,
          myLink
        )}) OR EXISTS (SELECT 1 FROM splits WHERE id = json_extract(${approval.preparedJson}, '$.actionMetadata.split.id'))`,
      })
      .from(approval)
      .leftJoin(conversion, sql`${conversion.idempotencyKey} = 'conv_' || ${approval.intentId}`)
      .leftJoin(
        charge,
        sql`${charge.id} = json_extract(${approval.preparedJson}, '$.actionMetadata.merchantRefundChargeId')`
      )
      .leftJoin(other, eq(other.customerId, charge.payerCustomerId))
      .where(
        and(
          eq(approval.customerId, customerId),
          eq(approval.workspaceId, workspaceId),
          inArray(approval.sessionKind, [...PAYMENT_APPROVALS]),
          page('approval', approvedAt, approval.intentId)
        )
      )
      .orderBy(desc(approvedAt), desc(approval.intentId))
      .limit(limit),
    db
      .select({
        row: link,
        at: linkAt,
        ownerName: customerWallets.displayName,
        payerName: sql<string | null>`${other.displayName}`.as('payer_name'),
        receipt: sql<string | null>`json_extract(${sent.executionResultJson}, '$.whatsappReceipt')`,
        ...settled,
      })
      .from(link)
      .leftJoin(customerWallets, eq(customerWallets.customerId, link.senderCustomerId))
      .leftJoin(other, eq(other.customerId, link.claimedByCustomerId))
      .leftJoin(settlement, settlementOf(sql`lower(${link.claimTxHash})`))
      .leftJoin(sent, sentBy)
      .leftJoin(deposit, depositOf(sql`lower(${link.claimTxHash})`))
      .where(and(myLink, page('link', linkAt, link.id)))
      .orderBy(desc(linkAt), desc(link.id))
      .limit(limit),
    db
      .select({ row: charge, at: soldAt, payerName: customerWallets.displayName })
      .from(charge)
      .leftJoin(customerWallets, eq(customerWallets.customerId, charge.payerCustomerId))
      .where(
        and(
          eq(charge.merchantCustomerId, customerId),
          eq(charge.workspaceId, workspaceId),
          sql`NOT (${charge.mode} = 'static_qr' AND ${isNull(charge.parentStaticChargeId)})`,
          page('sale', soldAt, charge.id)
        )
      )
      .orderBy(desc(soldAt), desc(charge.id))
      .limit(limit),
    db
      .select({ row: cash, at: cashAt })
      .from(cash)
      .where(
        and(
          eq(cash.customerId, customerId),
          eq(cash.workspaceId, workspaceId),
          page('cash', cashAt, cash.id)
        )
      )
      .orderBy(desc(cashAt), desc(cash.id))
      .limit(limit),
    db
      .select({
        row: movement,
        covered: sql<number>`(${owned})`,
        note: sql<string | null>`json_extract(${sent.preparedJson}, '$.actionMetadata.note')`,
        nearby: sql<number>`json_extract(${sent.preparedJson}, '$.actionMetadata.nearbyCustomerId') IS NOT NULL`,
        shopId: charge.merchantCustomerId,
        shopName: other.displayName,
        ...settled,
      })
      .from(movement)
      .leftJoin(settlement, settlementOf(moved))
      .leftJoin(sent, sentBy)
      .leftJoin(deposit, depositOf(moved))
      .leftJoin(charge, eq(charge.id, movement.referenceId))
      .leftJoin(other, eq(other.customerId, charge.merchantCustomerId))
      .where(
        and(
          eq(movement.customerId, customerId),
          eq(movement.workspaceId, workspaceId),
          page('movement', movement.occurredAtMs, movement.id)
        )
      )
      .orderBy(desc(movement.occurredAtMs), desc(movement.id))
      .limit(limit),
  ]);

  const outcome = (row: {
    settledFor: string | null;
    settledStatus: string | null;
    referenceCode: string | null;
    whatsappStatus: ReceiptDeliveryStatus | null;
    notifiedAt: string | null;
  }) => ({
    settlement:
      row.settledFor && row.settledStatus && row.referenceCode
        ? {
            customerId: row.settledFor,
            status: row.settledStatus,
            referenceCode: row.referenceCode,
          }
        : null,
    deposit: { whatsappStatus: row.whatsappStatus, notifiedAt: row.notifiedAt },
  });
  const rows: WalletHistoryRow[] = [
    ...approvals.map(({ row, at, covered, conversionStatus, payerName }) => ({
      source: 'approval' as const,
      id: 'approval:' + row.intentId,
      atMs: Date.parse(at),
      covered: Boolean(covered),
      approval: toWalletApprovalSessionRecord(row),
      conversionStatus,
      payerName,
    })),
    ...links.map(({ row, at, ownerName, payerName, receipt, ...result }) => ({
      source: 'link' as const,
      id: 'link:' + row.id,
      atMs: Date.parse(at),
      covered: false,
      link: toClaimablePaymentLinkRecord(row),
      ownerName,
      payerName,
      receipt: receipt === null ? null : JSON.parse(receipt),
      ...outcome(result),
    })),
    ...sales.map(({ row, at, payerName }) => ({
      source: 'sale' as const,
      id: 'sale:' + row.id,
      atMs: Date.parse(at),
      covered: false,
      charge: toMerchantChargeRecord(row),
      payerName,
    })),
    ...cashSessions.map(({ row, at }) => ({
      source: 'cash' as const,
      id: 'cash:' + row.id,
      atMs: Date.parse(at),
      covered: false,
      cash: toAnchorSessionRecord(row),
    })),
    ...movements.map(({ row, covered, note, nearby, shopId, shopName, ...result }) => ({
      source: 'movement' as const,
      id: 'movement:' + row.id,
      atMs: row.occurredAtMs,
      covered: Boolean(covered),
      movement: toWalletCashflowEventRecord(row),
      note,
      nearby: Boolean(nearby),
      shop: shopId === null ? null : { customerId: shopId, name: shopName },
      ...outcome(result),
    })),
  ];
  return rows.sort(newestFirst).slice(0, limit);
}
