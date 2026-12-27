import { z } from 'zod';
import {
  merchantActivity,
  type CustomerWalletRecord,
  type HarnessStore,
  type MerchantChargeRecord,
  type MerchantChargeStatus,
  type MerchantSalesFilter,
  merchantSalesTotal,
} from '@stellar-whatsapp/db';

type MerchantOwner = Pick<CustomerWalletRecord, 'workspaceId' | 'customerId'>;
export const merchantHistoryQuery = z.strictObject({
  search: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .refine((text) => !text.includes('\0'))
    .optional(),
  filter: z.enum(['reusable', 'paid']).optional(),
  cursor: z
    .string()
    .regex(/^[A-Za-z0-9_.:-]{1,160}$/)
    .optional(),
});
export type MerchantHistoryQuery = z.infer<typeof merchantHistoryQuery>;

export async function ownedMerchantCharge(store: HarnessStore, owner: MerchantOwner, id: string) {
  const charge = await store.getMerchantCharge(id);
  return charge?.workspaceId === owner.workspaceId && charge.merchantCustomerId === owner.customerId
    ? charge
    : null;
}

export async function merchantChargePage(
  store: HarnessStore,
  owner: MerchantOwner,
  { search, filter, cursor }: MerchantHistoryQuery
) {
  const after = cursor ? await ownedMerchantCharge(store, owner, cursor) : undefined;
  if (after === null) return null;
  const size = 25;
  const rows = await store.listMerchantCharges(owner.workspaceId, {
    merchantCustomerId: owner.customerId,
    after,
    search,
    ...(filter === 'reusable' ? { mode: 'static_qr', status: 'open' } : {}),
    ...(filter === 'paid' ? { status: 'paid' } : {}),
    limit: size + 1,
  });
  return {
    charges: rows.slice(0, size),
    nextCursor: rows.length > size ? rows[size - 1]!.id : null,
  };
}

const reportDate = z.iso.date();
const reportInstant = z.iso.datetime({ offset: true });

export function reportDateBound(value: string | undefined, edge: 'from' | 'to') {
  if (value === undefined) return undefined;
  if (reportDate.safeParse(value).success)
    return value + (edge === 'from' ? 'T00:00:00.000Z' : 'T23:59:59.999Z');
  if (!reportInstant.safeParse(value).success || !Number.isFinite(Date.parse(value)))
    return 'invalid';
  return new Date(value).toISOString();
}

type Group = {
  branchId: string;
  registerId?: string;
  count: number;
  byCurrency: Record<string, number>;
};
type Day = {
  settlementDayIso: string;
  currency: string;
  chargeCount: number;
  grossAmountCents: number;
  refundedCount: number;
  refundedAmountCents: number;
  chargeIds: string[];
  branches: Set<string>;
};

function groupSale(
  groups: Map<string, Group>,
  amount: number,
  currency: string,
  branchId: string,
  registerId?: string
) {
  const key = JSON.stringify([branchId, registerId]);
  const group = groups.get(key) ?? {
    branchId,
    ...(registerId ? { registerId } : {}),
    count: 0,
    byCurrency: Object.create(null) as Record<string, number>,
  };
  group.count++;
  group.byCurrency[currency] = (group.byCurrency[currency] ?? 0) + amount;
  groups.set(key, group);
}

function breakdown(groups: Map<string, Group>) {
  return [...groups.values()]
    .sort(
      (a, b) =>
        a.branchId.localeCompare(b.branchId) ||
        (a.registerId ?? '').localeCompare(b.registerId ?? '')
    )
    .map((group) => {
      const values = Object.values(group.byCurrency);
      return {
        ...group,
        mixedCurrencies: values.length > 1,
        totalAmountCents: values.length > 1 ? null : (values[0] ?? 0),
      };
    });
}

export function resolveEffectiveChargeState(charge: MerchantChargeRecord, now: Date) {
  const expires = charge.paymentCodeExpiresAt;
  const delta = expires ? Date.parse(expires) - now.getTime() : NaN;
  const remainingSeconds =
    expires === null
      ? null
      : charge.status === 'open' && Number.isFinite(delta)
        ? Math.max(0, Math.ceil(delta / 1000))
        : 0;
  const effectiveStatus: MerchantChargeStatus =
    charge.status === 'open' && remainingSeconds === 0 ? 'expired' : charge.status;
  return {
    charge: effectiveStatus === charge.status ? charge : { ...charge, status: effectiveStatus },
    effectiveStatus,
    remainingSeconds,
  };
}

export function merchantSummary(
  charges: readonly MerchantChargeRecord[],
  period: MerchantSalesFilter,
  now: Date
) {
  const statusCounts: Record<MerchantChargeStatus, number> = {
    open: 0,
    processing: 0,
    reversed: 0,
    paid: 0,
    expired: 0,
    cancelled: 0,
    refund_pending: 0,
    refunded: 0,
  };
  const branches = new Map<string, Group>();
  const registers = new Map<string, Group>();
  const days = new Map<string, Day>();
  const currencies = new Map<
    string,
    {
      currency: string;
      grossCents: number;
      refundCents: number;
      salesCount: number;
      refundCount: number;
    }
  >();
  const transactions = [];
  for (const charge of charges) {
    statusCounts[resolveEffectiveChargeState(charge, now).effectiveStatus]++;
    const { sale, refund } = merchantActivity(charge, period);
    const { id, currency, paidAmountCents: cents, concept, status, branchId, registerId } = charge;
    if (cents === null || (!sale && !refund)) continue;
    const branch = branchId ?? 'unassigned';
    const row = currencies.get(currency) ?? {
      currency,
      grossCents: 0,
      salesCount: 0,
      refundCents: 0,
      refundCount: 0,
    };
    currencies.set(currency, row);
    function dayFor(timestamp: string) {
      const settlementDayIso = timestamp.slice(0, 10);
      const key = settlementDayIso + ':' + currency;
      const day: Day = days.get(key) ?? {
        settlementDayIso,
        currency,
        chargeCount: 0,
        grossAmountCents: 0,
        refundedCount: 0,
        refundedAmountCents: 0,
        chargeIds: [],
        branches: new Set(),
      };
      day.branches.add(branch);
      days.set(key, day);
      return day;
    }
    if (sale) {
      row.salesCount++;
      row.grossCents += cents;
      const day = dayFor(sale);
      day.chargeCount++;
      day.grossAmountCents += cents;
      day.chargeIds.push(id);
      groupSale(branches, cents, currency, branch);
      groupSale(registers, cents, currency, branch, registerId ?? 'unassigned');
    }
    if (refund) {
      row.refundCount++;
      row.refundCents += cents;
      const day = dayFor(refund);
      day.refundedCount++;
      day.refundedAmountCents += cents;
      if (!sale || sale.slice(0, 10) !== refund.slice(0, 10)) day.chargeIds.push(id);
    }
    transactions.push({
      id,
      currency,
      paidAmountCents: cents,
      concept,
      status,
      branchId,
      registerId,
      paidAt: sale,
      refundedAt: refund,
    });
  }
  const totals = [...currencies.values()]
    .sort((a, b) => a.currency.localeCompare(b.currency))
    .map(merchantSalesTotal);
  const payouts = [...days.values()]
    .sort(
      (a, b) =>
        b.settlementDayIso.localeCompare(a.settlementDayIso) || a.currency.localeCompare(b.currency)
    )
    .map(({ branches, ...day }) => {
      const netPayoutCents = day.grossAmountCents - day.refundedAmountCents;
      return {
        ...day,
        branches: [...branches].sort(),
        netPayoutCents,
        totalAmountCents: netPayoutCents,
      };
    });
  const sales = {
    totalCount: totals.reduce((sales, row) => sales + row.salesCount, 0),
    totalAmountCents: totals.length > 1 ? null : (totals[0]?.grossCents ?? 0),
    mixedCurrencies: totals.length > 1,
    byCurrency: totals.map(({ currency, grossCents, salesCount }) => ({
      currency,
      totalAmountCents: grossCents,
      count: salesCount,
    })),
    byBranch: breakdown(branches),
    byRegister: breakdown(registers),
  };
  return { sales, payouts, statusCounts, totals, transactions };
}
