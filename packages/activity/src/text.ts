import type { ActivityEntry, ActivityLine } from './index';

const en = {
  kinds: {
    sent: 'Sent',
    received: 'Received',
    request: 'Request',
    split: 'Split',
    link: 'Payment link',
    payment: 'Payment',
    sale: 'Sale',
    refund: 'Refund',
    exchange: 'Exchange',
    cash_in: 'Cash added',
    cash_out: 'Cash pickup',
    deposit: 'Deposit',
    savings: 'Savings',
    move: 'Own transfer',
  } satisfies Record<ActivityLine['kind'], string>,
  nearby: 'Nearby',
  statuses: {
    waiting: 'Waiting',
    completed: 'Completed',
    cancelled: 'Cancelled',
    failed: 'Failed',
    returned: 'Returned',
  } satisfies Record<ActivityLine['status'], string>,
  /** A share of a bill that changed hands without Pasillo. */
  cash: 'Paid in cash',
  everyonePaid: 'Everyone paid',
  paidOf: '{0} of {1} paid',
  toPerson: 'To {0}',
  waitingForYou: 'Waiting for you',
  flows: { in: 'In', out: 'Out', self: 'Between your balances' } satisfies Record<
    ActivityLine['flow'],
    string
  >,
  columns: {
    date: 'Date',
    type: 'Type',
    description: 'Description',
    party: 'With',
    direction: 'Direction',
    amount: 'Amount',
    settled: 'Settled',
    currency: 'Currency',
    status: 'Status',
    reference: 'Reference',
    split: 'Split',
    note: 'Note',
  },
  exchange: '{0} to {1}',
  toSavings: 'Moved to savings',
  fromSavings: 'Taken out of savings',
  got: 'You got {0}.',
  gave: 'You gave {0}.',
  forAbout: 'For about {0}.',
  forAmount: 'For {0}.',
  fee: 'Fee {0}.',
};
export type ActivityText = typeof en;

export const activityText: Readonly<Record<'en' | 'es' | 'pt' | 'ar', ActivityText>> = {
  en,
  es: {
    kinds: {
      sent: 'Enviado',
      received: 'Recibido',
      request: 'Solicitud',
      split: 'Cuenta dividida',
      link: 'Enlace de pago',
      payment: 'Pago',
      sale: 'Venta',
      refund: 'Reembolso',
      exchange: 'Cambio',
      cash_in: 'Efectivo agregado',
      cash_out: 'Retiro en efectivo',
      deposit: 'Depósito',
      savings: 'Ahorros',
      move: 'Transferencia propia',
    },
    nearby: 'Cerca',
    statuses: {
      waiting: 'Pendiente',
      completed: 'Completado',
      cancelled: 'Cancelado',
      failed: 'Falló',
      returned: 'Devuelto',
    },
    cash: 'Pagado en efectivo',
    everyonePaid: 'Todos pagaron',
    paidOf: 'Pagaron {0} de {1}',
    toPerson: 'Para {0}',
    waitingForYou: 'Te toca a ti',
    flows: { in: 'Entrada', out: 'Salida', self: 'Entre tus saldos' },
    columns: {
      date: 'Fecha',
      type: 'Tipo',
      description: 'Descripción',
      party: 'Con',
      direction: 'Sentido',
      amount: 'Monto',
      settled: 'Liquidado',
      currency: 'Moneda',
      status: 'Estado',
      reference: 'Referencia',
      split: 'Cuenta dividida',
      note: 'Nota',
    },
    exchange: '{0} a {1}',
    toSavings: 'Pasaste a ahorros',
    fromSavings: 'Sacaste de ahorros',
    got: 'Recibiste {0}.',
    gave: 'Entregaste {0}.',
    forAbout: 'Por unos {0}.',
    forAmount: 'Por {0}.',
    fee: 'Comisión {0}.',
  },
  pt: {
    kinds: {
      sent: 'Enviado',
      received: 'Recebido',
      request: 'Pedido',
      split: 'Conta dividida',
      link: 'Link de pagamento',
      payment: 'Pagamento',
      sale: 'Venda',
      refund: 'Reembolso',
      exchange: 'Câmbio',
      cash_in: 'Dinheiro adicionado',
      cash_out: 'Saque em dinheiro',
      deposit: 'Depósito',
      savings: 'Poupança',
      move: 'Transferência própria',
    },
    nearby: 'Por perto',
    statuses: {
      waiting: 'Pendente',
      completed: 'Concluído',
      cancelled: 'Cancelado',
      failed: 'Falhou',
      returned: 'Devolvido',
    },
    cash: 'Pago em dinheiro',
    everyonePaid: 'Todos pagaram',
    paidOf: '{0} de {1} pagaram',
    toPerson: 'Para {0}',
    waitingForYou: 'Aguardando você',
    flows: { in: 'Entrada', out: 'Saída', self: 'Entre seus saldos' },
    columns: {
      date: 'Data',
      type: 'Tipo',
      description: 'Descrição',
      party: 'Com',
      direction: 'Sentido',
      amount: 'Valor',
      settled: 'Liquidado',
      currency: 'Moeda',
      status: 'Situação',
      reference: 'Referência',
      split: 'Conta dividida',
      note: 'Nota',
    },
    exchange: '{0} para {1}',
    toSavings: 'Guardado na poupança',
    fromSavings: 'Retirado da poupança',
    got: 'Você recebeu {0}.',
    gave: 'Você entregou {0}.',
    forAbout: 'Por cerca de {0}.',
    forAmount: 'Por {0}.',
    fee: 'Taxa {0}.',
  },
  ar: {
    kinds: {
      sent: 'مُرسل',
      received: 'مُستلم',
      request: 'طلب دفع',
      split: 'فاتورة مقسّمة',
      link: 'رابط دفع',
      payment: 'دفعة',
      sale: 'عملية بيع',
      refund: 'استرداد',
      exchange: 'صرف',
      cash_in: 'إيداع نقدي',
      cash_out: 'استلام نقدي',
      deposit: 'إيداع',
      savings: 'المدخرات',
      move: 'تحويل بين أرصدتك',
    },
    nearby: 'بالقرب',
    statuses: {
      waiting: 'قيد الانتظار',
      completed: 'مكتمل',
      cancelled: 'ملغى',
      failed: 'فشل',
      returned: 'مُعاد',
    },
    cash: 'دُفع نقدًا',
    everyonePaid: 'دفع الجميع',
    paidOf: 'دفع {0} من {1}',
    toPerson: 'إلى {0}',
    waitingForYou: 'بانتظارك',
    flows: { in: 'وارد', out: 'صادر', self: 'بين أرصدتك' },
    columns: {
      date: 'التاريخ',
      type: 'النوع',
      description: 'الوصف',
      party: 'مع',
      direction: 'الاتجاه',
      amount: 'المبلغ',
      settled: 'المبلغ المنفَّذ',
      currency: 'العملة',
      status: 'الحالة',
      reference: 'المرجع',
      split: 'فاتورة مقسّمة',
      note: 'ملاحظة',
    },
    exchange: '{0} إلى {1}',
    toSavings: 'نقلت إلى المدخرات',
    fromSavings: 'سحبت من المدخرات',
    got: 'استلمت {0}.',
    gave: 'دفعت {0}.',
    forAbout: 'مقابل حوالي {0}.',
    forAmount: 'مقابل {0}.',
    fee: 'الرسوم {0}.',
  },
};
export type ActivityLanguage = keyof typeof activityText;

export function fill(template: string, ...values: string[]) {
  return template.replace(/\{(\d)\}/g, (_, index) => values[Number(index)] ?? '');
}

/** Spanish and Portuguese write currencies and days in lower case, except where a line starts. */
export const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function currencyName(lang: ActivityLanguage, currency: string) {
  try {
    const parts = new Intl.NumberFormat(lang, {
      style: 'currency',
      currency,
      currencyDisplay: 'name',
    }).formatToParts(2);
    return parts.find((part) => part.type === 'currency')?.value ?? currency;
  } catch {
    return currency;
  }
}

export const statusText = (lang: ActivityLanguage, { state, status }: ActivityLine) =>
  state === 'cash' ? activityText[lang].cash : activityText[lang].statuses[status];

export function lineTitle(lang: ActivityLanguage, line: ActivityLine) {
  if (line.title) return line.title;
  const text = activityText[lang];
  if (line.kind === 'exchange' && line.received)
    return capital(
      fill(
        text.exchange,
        currencyName(lang, line.currency),
        currencyName(lang, line.received.currency)
      )
    );
  if (line.kind === 'savings')
    return (line.amountCents ?? 0) > 0 ? text.fromSavings : text.toSavings;
  if (line.kind === 'cash_in' || line.kind === 'cash_out' || line.kind === 'split')
    return text.kinds[line.kind];
  return line.party ?? text.kinds[line.kind];
}

const completed = ({ status }: ActivityLine) => status === 'completed';
/** Nobody owes this any more, whether or not the money went through Pasillo. */
export const isSettled = (line: ActivityLine) => completed(line) || line.state === 'cash';
/** A split shows what has come back so far, so it counts as soon as one person has paid. */
export const hasMoved = (entry: ActivityEntry) => (entry.people ?? [entry]).some(completed);
export const waitsForMe = ({ next }: ActivityLine) =>
  next?.kind === 'pay' || next?.kind === 'approval';

/** The small print under a line. The status is null when the words already say how it stands. */
export function lineCaption(lang: ActivityLanguage, entry: ActivityEntry) {
  const text = activityText[lang];
  const { kind, party, note, nearby, group, people, status } = entry;
  const type = text.kinds[kind];
  const saysType = lineTitle(lang, entry) === type;
  const paidTo = group && party && completed(entry) && fill(text.toPerson, party);
  const paid = people?.filter(isSettled).length ?? 0;
  const words = people
    ? [
        !saysType && type,
        paid === people.length
          ? text.everyonePaid
          : fill(text.paidOf, String(paid), String(people.length)),
      ]
    : [
        saysType ? !paidTo && (party ?? note) : type,
        nearby && text.nearby,
        paidTo,
        waitsForMe(entry) && text.waitingForYou,
      ];
  const isTold = people
    ? paid > 0 || status === 'waiting'
    : completed(entry) || (status === 'waiting' && waitsForMe(entry));
  return {
    words: words.filter(Boolean).join(' · '),
    status: isTold ? null : statusText(lang, entry),
  };
}

export function dayOf(lang: ActivityLanguage, at: string, now = new Date()) {
  const date = new Date(at);
  const isThisYear = date.getFullYear() === now.getFullYear();
  return capital(
    date.toLocaleDateString(lang, {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: isThisYear ? undefined : 'numeric',
    })
  );
}
