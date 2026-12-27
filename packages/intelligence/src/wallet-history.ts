import {
  receiptStatusOrder,
  type WalletCashflowCategory,
  type HarnessStore,
  type ReceiptDeliveryStatus,
  type AnchorSessionRecord,
} from '@stellar-whatsapp/db';
import { base64UrlToBytes, bytesToBase64Url } from '@stellar-whatsapp/wallet-core';
import { anchorDisplayName, type StellarNetwork } from '@stellar-whatsapp/wallet-stellar';
import type { UiSpec, StatusTableRow, TransferTimelineStep } from '@stellar-whatsapp/ui/spec';
import { z } from 'zod';
import type { SupportedLanguageCode } from '@stellar-whatsapp/i18n';
import { categoryLabel } from './wallet-insights';
import { matchesSettlementDebit, hasPickupReference } from './transfer-status';

type Customer = { customerId: string; workspaceId: string };
const pageSize = 25;
const cursorId = z.string().min(1).max(512);

function pageCursor<T>(raw: string | undefined, schema: z.ZodType<T>): T | null | undefined {
  if (raw === undefined) return;
  if (!raw || raw.length > 1024 || !/^[\w-]+$/.test(raw)) return null;
  try {
    const payload = base64UrlToBytes(raw);
    if (bytesToBase64Url(payload) !== raw) return null;
    return schema.parse(JSON.parse(new TextDecoder().decode(payload)));
  } catch {
    return null;
  }
}

function encodeCursor(value: object) {
  return bytesToBase64Url(new TextEncoder().encode(JSON.stringify(value)));
}

export type WalletReceiptStatus = ReceiptDeliveryStatus | 'accepted' | 'unconfirmed';
export type WalletActivity = {
  receiptDelivery?: WalletReceiptStatus;
  id: string;
  kind: string;
  category: WalletCashflowCategory;
  direction: string;
  label: string | null;
  amountCents: number;
  currency: string;
  occurredAtMs: number;
  reversed: boolean;
  referenceCode?: string;
};
const cursorShape = z.strictObject({
  id: cursorId,
  occurredAtMs: z.number().int().nonnegative(),
});
const receiptSchema = z.object({
  delivery: z.enum(receiptStatusOrder).optional(),
  ok: z.boolean().optional(),
  pending: z.boolean().optional(),
});
export function receiptState(value: unknown): WalletReceiptStatus | undefined {
  const result = receiptSchema.safeParse(value);
  if (!result.success) return;
  const { delivery, ok, pending } = result.data;
  if (delivery) return delivery;
  if (ok === true) return 'accepted';
  return ok === false || pending ? 'unconfirmed' : undefined;
}

export const activityQuery = z.union([
  z.strictObject({ id: cursorId }),
  z.strictObject({
    direction: z.enum(['inflow', 'outflow']).optional(),
    cursor: z.string().min(1).max(1024).optional(),
  }),
]);
export type ActivityQuery = z.infer<typeof activityQuery>;

export async function walletActivity(
  ctx: { store: HarnessStore; wallet: Customer; now: Date },
  query: ActivityQuery = {}
) {
  const {
    store,
    wallet: { customerId, workspaceId },
    now,
  } = ctx;
  const after = pageCursor('cursor' in query ? query.cursor : undefined, cursorShape);
  if (after === null) return null;
  const rows = await store.listWalletCashflowEvents({
    customerId,
    workspaceId,
    fromMs: 0,
    toMs: now.getTime(),
    order: 'desc',
    after,
    ...('id' in query ? { id: query.id } : { displayDirection: query.direction }),
    includeReorged: true,
    limit: pageSize + 1,
  });
  const page = rows.slice(0, pageSize);
  const { deposits, approvals, settlements } = await store.activityReceipts({
    workspaceId,
    customerId,
    txHashes: [...new Set(page.filter((row) => !row.reorgedAt).map((row) => row.txHash))],
  });
  const items = page.map((row): WalletActivity => {
    let referenceCode: string | undefined;
    let receiptDelivery: WalletReceiptStatus | undefined;
    if (!row.reorgedAt) {
      const deposit =
        row.direction === 'inflow'
          ? deposits.find(
              (d) =>
                d.txHash === row.txHash &&
                d.network === row.network &&
                d.logIndex === row.logIndex &&
                d.amountMinor === row.amountMinor &&
                d.asset === row.asset &&
                d.senderAddress?.toLowerCase() === row.counterpartyAddress?.toLowerCase()
            )
          : undefined;
      const reference =
        row.referenceId && row.provenance === 'approval_execution'
          ? settlements.find((s) => s.status === 'paid' && matchesSettlementDebit(s, row))
          : undefined;
      referenceCode = reference?.referenceCode;
      const approved = approvals.find((a) => {
        const state = a.executionResult;
        return (
          state?.['network'] === row.network &&
          state?.['status'] === 'approved' &&
          typeof state['txHash'] === 'string' &&
          state['txHash'].toLowerCase() === row.txHash &&
          (a.intentId === row.referenceId || a.intentId === reference?.metadata['intentId'])
        );
      });
      receiptDelivery =
        receiptState(approved?.executionResult?.['whatsappReceipt']) ??
        receiptState(reference?.metadata['whatsappReceipt']) ??
        deposit?.whatsappStatus ??
        (deposit?.notifiedAt
          ? deposit.notifiedAt.startsWith('lease:')
            ? 'unconfirmed'
            : 'accepted'
          : undefined);
    }
    const escrow = row.provenance === 'claimable_link' && row.kind === 'swap_neutral';
    return {
      id: row.id,
      receiptDelivery,
      kind: escrow ? (row.direction === 'outflow' ? 'link_hold' : 'link_return') : row.kind,
      category: row.category,
      direction: escrow ? 'self' : row.direction,
      label: row.counterpartyLabel,
      amountCents: row.amountDisplayCents,
      currency: row.currency,
      occurredAtMs: row.occurredAtMs,
      reversed: !!row.reorgedAt,
      referenceCode: referenceCode ?? undefined,
    };
  });
  const last = items.at(-1);
  return {
    activity: items,
    nextCursor:
      rows.length > pageSize && last
        ? encodeCursor({ id: last.id, occurredAtMs: last.occurredAtMs })
        : null,
  };
}

const cashCursor = z.strictObject({ id: cursorId, createdAt: z.iso.datetime({ offset: true }) });

export function ownsAnchorSession(
  owner: Customer & { network: StellarNetwork; walletAddress: string },
  session: AnchorSessionRecord | null
): session is AnchorSessionRecord {
  return (
    !!session &&
    session.customerId === owner.customerId &&
    session.workspaceId === owner.workspaceId &&
    session.network === owner.network &&
    session.walletAddress === owner.walletAddress &&
    !!session.externalTxId
  );
}

export async function walletCashPage(
  store: HarnessStore,
  owner: Customer & { network: StellarNetwork; walletAddress: string },
  cursor?: string
) {
  const after = pageCursor(cursor, cashCursor);
  if (after === null) return null;
  const rows = await store.listAnchorSessions(owner.customerId, pageSize + 1, {
    workspaceId: owner.workspaceId,
    network: owner.network,
    walletAddress: owner.walletAddress,
    after,
  });
  const cash = rows.slice(0, pageSize);
  const last = cash.at(-1);
  return {
    cash,
    nextCursor:
      last && rows.length > pageSize
        ? encodeCursor({ id: last.id, createdAt: last.createdAt })
        : null,
  };
}

export function cashSummary(row: AnchorSessionRecord, network: StellarNetwork, now: Date) {
  const { id, kind, amountCents, assetCode, expiresAt, createdAt } = row;
  const expired =
    ['interactive_ready', 'pending_user_transfer_start'].includes(row.status) &&
    !row.stellarTxHash &&
    Date.parse(expiresAt) <= now.getTime();
  return {
    anchorSessionId: id,
    provider: anchorDisplayName(network, row.anchorDomain),
    kind,
    amountCents,
    currency: assetCode === 'USDC' ? 'USD' : assetCode === 'EURC' ? 'EUR' : assetCode,
    status: expired ? 'expired' : row.status,
    createdAt,
    expiresAt,
    pickupAvailable: hasPickupReference(row),
  };
}

type CashSummary = ReturnType<typeof cashSummary>;

const copy = {
  en: {
    link_hold: 'Set aside for a link',
    link_return: 'Link funds returned',
    cash: 'Cash activity',
    activity: 'Wallet activity',
    deposit: 'Deposit',
    withdraw: 'Withdrawal',
    date: 'Date',
    entry: 'Transaction',
    amount: 'Amount',
    confirmed: 'Confirmed',
    reversed: 'Reversed',
    started: 'Session created',
    review: 'Review in wallet',
    funded: 'Transfer confirmed',
    pending: 'Processing',
    pickup: 'Ready for pickup',
    completed: 'Completed',
    expired: 'Expired',
    failed: 'Failed',
    stopped: 'Stopped',
    empty: 'No transactions yet',
    refunded: 'Refunded',
    unsupported: 'Destination requires a memo',
  },
  es: {
    link_hold: 'Dinero reservado para un enlace',
    link_return: 'Dinero del enlace devuelto',
    cash: 'Movimientos en efectivo',
    activity: 'Movimientos',
    deposit: 'Depósito',
    withdraw: 'Retiro',
    date: 'Fecha',
    entry: 'Operación',
    amount: 'Monto',
    confirmed: 'Confirmado',
    reversed: 'Revertido',
    started: 'Sesión creada',
    review: 'Revisar en la billetera',
    funded: 'Transferencia confirmada',
    pending: 'En proceso',
    pickup: 'Listo para retirar',
    completed: 'Completado',
    expired: 'Vencido',
    failed: 'Fallido',
    stopped: 'Cancelado',
    empty: 'Aún no hay movimientos',
    refunded: 'Reembolsado',
    unsupported: 'El destino requiere un memo',
  },
  pt: {
    link_hold: 'Valor reservado para um link',
    link_return: 'Valor do link devolvido',
    cash: 'Movimentações em dinheiro',
    activity: 'Movimentações',
    deposit: 'Depósito',
    withdraw: 'Saque',
    date: 'Data',
    entry: 'Transação',
    amount: 'Valor',
    confirmed: 'Confirmado',
    reversed: 'Estornado',
    started: 'Sessão criada',
    review: 'Revisar na carteira',
    funded: 'Transferência confirmada',
    pending: 'Em andamento',
    pickup: 'Disponível para saque',
    completed: 'Concluído',
    expired: 'Expirado',
    failed: 'Falhou',
    stopped: 'Cancelado',
    empty: 'Ainda não há transações',
    refunded: 'Reembolsado',
    unsupported: 'O destino exige um memo',
  },
  ar: {
    link_hold: 'مبلغ محجوز لرابط دفع',
    link_return: 'مبلغ الرابط المُسترد',
    cash: 'النشاط النقدي',
    activity: 'نشاط المحفظة',
    deposit: 'إيداع',
    withdraw: 'سحب',
    date: 'التاريخ',
    entry: 'العملية',
    amount: 'المبلغ',
    confirmed: 'مؤكد',
    reversed: 'تم العكس',
    started: 'تم إنشاء الجلسة',
    review: 'مراجعة في المحفظة',
    funded: 'تم تأكيد التحويل',
    pending: 'قيد المعالجة',
    pickup: 'جاهز للاستلام',
    completed: 'مكتمل',
    expired: 'منتهي الصلاحية',
    failed: 'فشلت العملية',
    stopped: 'ملغى',
    empty: 'لا توجد معاملات بعد',
    refunded: 'تم رد المبلغ',
    unsupported: 'تتطلب الوجهة مذكرة',
  },
} as const;

function stage(row: CashSummary) {
  if (row.pickupAvailable) return 'pickup';
  switch (row.status) {
    case 'completed':
    case 'expired':
    case 'reversed':
    case 'refunded':
      return row.status;
    case 'interactive_ready':
    case 'pending_user_transfer_start':
    case 'pending_approval':
      return 'review';
    case 'memo_unsupported':
      return 'unsupported';
    case 'error':
    case 'failed':
      return 'failed';
    case 'cancelled':
      return 'stopped';
    default:
      return 'pending';
  }
}

function amount(lang: SupportedLanguageCode, cents: number, currency: string) {
  return new Intl.NumberFormat(lang, {
    style: 'currency',
    currency,
    currencyDisplay: 'code',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(cents / 100);
}

export function historyTable(
  lang: SupportedLanguageCode,
  view: 'activity' | 'cash',
  items: readonly (WalletActivity | CashSummary)[]
): UiSpec {
  const text = copy[lang];
  const date = new Intl.DateTimeFormat(lang, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
  const rows = items.map((item): StatusTableRow => {
    if ('anchorSessionId' in item) {
      const status = stage(item);
      const label = item.kind === 'withdraw' ? text.withdraw : text.deposit;
      return {
        id: item.anchorSessionId,
        detail: { kind: 'cash', id: item.anchorSessionId },
        cells: [
          date.format(Date.parse(item.createdAt)),
          label + ' · ' + item.provider,
          amount(lang, item.amountCents, item.currency),
        ],
        status: text[status],
        tone:
          status === 'completed'
            ? 'positive'
            : ['pending', 'review', 'pickup'].includes(status)
              ? 'neutral'
              : 'warning',
      };
    }
    const signed = item.direction === 'outflow' ? -item.amountCents : item.amountCents;
    return {
      id: item.id,
      ...(item.referenceCode && !item.reversed && item.direction === 'outflow'
        ? { detail: { kind: 'receipt' as const, id: item.referenceCode } }
        : {}),
      cells: [
        date.format(item.occurredAtMs),
        item.kind === 'link_hold' || item.kind === 'link_return'
          ? text[item.kind]
          : categoryLabel(lang, item.category),
        amount(lang, signed, item.currency),
      ],
      status: item.reversed ? text.reversed : text.confirmed,
      tone: item.reversed ? 'danger' : 'positive',
    };
  });
  return {
    version: '1.0',
    title: text[view],
    blocks: rows.length
      ? [{ type: 'StatusTable', columns: [text.date + ' (UTC)', text.entry, text.amount], rows }]
      : [{ type: 'AlertBanner', tone: 'info', title: text[view], body: text.empty }],
  };
}

export function cashTimeline(
  lang: SupportedLanguageCode,
  row: CashSummary,
  record: AnchorSessionRecord
): UiSpec {
  const text = copy[lang];
  const state = stage(row);
  const title = row.provider + ' · ' + (row.kind === 'withdraw' ? text.withdraw : text.deposit);
  const detail = amount(lang, row.amountCents, row.currency);
  const steps: TransferTimelineStep[] = [
    { id: 'created', status: 'completed', label: text.started, detail, timestamp: row.createdAt },
  ];
  if (record.settlement.confirmedAt && state !== 'reversed')
    steps.push({
      id: 'funded',
      status: 'completed',
      label: text.funded,
      timestamp: record.settlement.confirmedAt,
    });
  steps.push({
    id:
      state === 'pickup'
        ? 'pickup_ready'
        : row.status === 'interactive_ready'
          ? 'interactive_ready'
          : state,
    label: text[state],
    status: ['pending', 'review', 'pickup'].includes(state)
      ? 'active'
      : ['completed', 'refunded'].includes(state)
        ? 'completed'
        : 'failed',
  });
  return {
    version: '1.0',
    title,
    blocks: [{ type: 'TransferTimeline', transferId: row.anchorSessionId, title, steps }],
  };
}
