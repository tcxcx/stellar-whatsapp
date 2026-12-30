import { resolveLanguageCode } from '@stellar-whatsapp/i18n';
export type WalletDraft =
  | { kind: 'send'; amountCents: number; currency: 'USD' | 'EUR'; recipientWaId: string }
  | { kind: 'send'; amountCents: number; currency: 'USD' | 'EUR'; contactId: string }
  | { kind: 'swap'; amountCents: number; fromCurrency: 'USD'; toCurrency: string };

function positiveCents(input: unknown) {
  if (typeof input !== 'string') return;
  const match = /^([0-9]{1,14})(?:[.,](\d{1,2}))?$/.exec(input.trim());
  if (!match) return;
  const cents = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(cents) && cents > 0 ? cents : undefined;
}

export function contactAmountReply(body: string, contactId: string): WalletDraft | undefined {
  const match =
    /^(?:(USD|EUR)\s*([0-9]+(?:[.,][0-9]{1,2})?)|([0-9]+(?:[.,][0-9]{1,2})?)\s*(USD|EUR))$/i.exec(
      body.trim()
    );
  if (!match) return;
  const amountCents = positiveCents(match[2] ?? match[3]);
  const currency = (match[1] ?? match[4])?.toUpperCase();
  if (amountCents && (currency === 'USD' || currency === 'EUR'))
    return { kind: 'send', amountCents, currency, contactId };
}

export function parseWalletFlow(json: unknown): WalletDraft | null {
  if (typeof json !== 'string' || json.length > 1024) return null;
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).length !== 4)
    return null;
  const { flow_token, amount, recipient_phone, currency, from_currency, to_currency } =
    data as Record<string, unknown>;
  if (typeof flow_token !== 'string') return null;
  const token =
    /^(pasillo_send_money_v2|pasillo_fx_convert_v1):[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.exec(
      flow_token
    );
  const amountCents = positiveCents(amount);
  if (!token || !amountCents) return null;
  if (token[1] === 'pasillo_send_money_v2') {
    if (typeof recipient_phone !== 'string' || (currency !== 'USD' && currency !== 'EUR'))
      return null;
    const recipientWaId = recipient_phone.replace(/[ ()-]/g, '').replace(/^\+/, '');
    return /^[1-9]\d{6,14}$/.test(recipientWaId)
      ? { kind: 'send', amountCents, recipientWaId, currency }
      : null;
  }
  if (from_currency !== 'USD' || typeof to_currency !== 'string') return null;
  if (!/^[A-Z]{3}$/.test(to_currency) || to_currency === 'USD') return null;
  return { kind: 'swap', amountCents, fromCurrency: 'USD', toCurrency: to_currency };
}

const unavailable = {
  en: 'I couldn’t prepare this payment. No money moved. Check the details or open your wallet.',
  es: 'No pude preparar la operación. No se movió dinero. Revisa los datos o abre tu billetera.',
  pt: 'Não consegui preparar a operação. Nenhum valor foi movimentado. Confira os dados ou abra sua carteira.',
  ar: 'تعذّر تجهيز العملية. لم تتحرك أي أموال. تحقق من التفاصيل أو افتح محفظتك.',
};
const insufficient = {
  en: 'There isn’t enough available in this currency. Enter a lower amount or add funds.',
  es: 'No tienes suficiente saldo en esta moneda. Escribe un monto menor o agrega fondos.',
  pt: 'Seu saldo nessa moeda é insuficiente. Digite um valor menor ou adicione fundos.',
  ar: 'الرصيد المتاح بهذه العملة غير كافٍ. أدخل مبلغًا أقل أو أضف أموالًا.',
};
const missingPrice = {
  en: 'I couldn’t verify the dollar value against your spending limit. Try again later.',
  es: 'No pude comprobar el valor en dólares para tu límite de gasto. Inténtalo más tarde.',
  pt: 'Não consegui verificar o valor em dólares para seu limite de gastos. Tente de novo mais tarde.',
  ar: 'تعذّر التحقق من قيمة المبلغ بالدولار ضمن حدّ الإنفاق. حاول لاحقًا.',
};
const tooCostly = {
  en: 'Exchanging this amount costs too much right now. No money moved. Try a smaller amount.',
  es: 'Cambiar este monto cuesta demasiado en este momento. No se movió dinero. Prueba con uno menor.',
  pt: 'Converter este valor custa caro demais agora. Nenhum valor foi movimentado. Tente um valor menor.',
  ar: 'تكلفة تحويل هذا المبلغ مرتفعة جدًا الآن. لم تتحرك أي أموال. جرّب مبلغًا أقل.',
};
export function walletDraftFailure(locale: string | undefined, code?: string) {
  const lang = resolveLanguageCode(locale, 'es');
  if (code === 'LIMIT_PRICING_UNAVAILABLE') return missingPrice[lang];
  if (code === 'EXCHANGE_TOO_COSTLY') return tooCostly[lang];
  return (code === 'INSUFFICIENT_BALANCE' ? insufficient : unavailable)[lang];
}

export function localizedFlowId(ids: string | undefined, locale: string) {
  const raw = ids?.trim();
  if (!raw) return;
  if (!raw.startsWith('{')) return raw;
  try {
    const candidate = JSON.parse(raw)?.[resolveLanguageCode(locale, 'es')];
    return typeof candidate === 'string' ? candidate.trim() || undefined : undefined;
  } catch {
    return;
  }
}
