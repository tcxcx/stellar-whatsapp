import { activityText, type ActivityLine } from '@stellar-whatsapp/activity';
import type { AnchorSessionRecord, HarnessStore } from '@stellar-whatsapp/db';
import { base64UrlToBytes, bytesToBase64Url } from '@stellar-whatsapp/wallet-core';
import { anchorDisplayName, type StellarNetwork } from '@stellar-whatsapp/wallet-stellar';
import type { UiSpec, StatusTableRow, TransferTimelineStep } from '@stellar-whatsapp/ui/spec';
import { z } from 'zod';
import type { SupportedLanguageCode } from '@stellar-whatsapp/i18n';
import { hasPickupReference } from './transfer-status';

type Customer = { customerId: string; workspaceId: string };
const pageSize = 25;
export const cursorId = z.string().min(1).max(512);

export function pageCursor<T>(raw: string | undefined, schema: z.ZodType<T>): T | null | undefined {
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

export function encodeCursor(value: object) {
  return bytesToBase64Url(new TextEncoder().encode(JSON.stringify(value)));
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
    cash: 'Cash activity',
    activity: 'Wallet activity',
    deposit: 'Deposit',
    withdraw: 'Withdrawal',
    date: 'Date',
    entry: 'Transaction',
    amount: 'Amount',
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
    cash: 'Movimientos en efectivo',
    activity: 'Movimientos',
    deposit: 'Depósito',
    withdraw: 'Retiro',
    date: 'Fecha',
    entry: 'Operación',
    amount: 'Monto',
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
    cash: 'Movimentações em dinheiro',
    activity: 'Movimentações',
    deposit: 'Depósito',
    withdraw: 'Saque',
    date: 'Data',
    entry: 'Transação',
    amount: 'Valor',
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
    cash: 'النشاط النقدي',
    activity: 'نشاط المحفظة',
    deposit: 'إيداع',
    withdraw: 'سحب',
    date: 'التاريخ',
    entry: 'العملية',
    amount: 'المبلغ',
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
  }).format(cents / 100);
}

export function historyTable(
  lang: SupportedLanguageCode,
  view: 'activity' | 'cash',
  items: readonly (ActivityLine | CashSummary)[]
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
    const { kinds, statuses, nearby } = activityText[lang];
    return {
      id: item.id,
      ...(item.receiptUrl ? { detail: { kind: 'receipt' as const, id: item.reference } } : {}),
      cells: [
        date.format(Date.parse(item.at)),
        item.nearby ? kinds[item.kind] + ' · ' + nearby : kinds[item.kind],
        item.amountCents === null ? '' : amount(lang, item.amountCents, item.currency),
      ],
      status: statuses[item.status],
      tone:
        item.status === 'completed' ? 'positive' : item.status === 'failed' ? 'danger' : 'neutral',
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
