import {
  formatLocaleMoney,
  formatTemplate,
  isolateLtr,
  resolveLanguageCode,
  type SupportedLanguageCode,
} from '@stellar-whatsapp/i18n';
import type { GuestView } from '@stellar-whatsapp/nearby';
import { waBold, type OutboundChannelReply } from '@stellar-whatsapp/whatsapp';
import { CRYPTO_JARGON_RE } from '../approval/pages';
import { randomBelow } from './nearby';

const en = {
  hello: 'Hi {guest}.',
  atTable: "You're at {host}'s table, {title}.",
  later: "You'll see your share when the bill is split.",
  asked: '{host} is splitting {title}. Your share is {amount}.',
  activate: 'Activate your account to take part.',
  approve: 'Nothing is paid until you approve it.',
  closed: 'This invitation is no longer open. Ask for a new one.',
  full: 'This table is full.',
  own: 'This is your own table. Send the invitation to the people who ate with you.',
  yourShare: 'Your share',
  review: 'Review',
  personal: 'Your share of {title} is {amount}. Review it here: {url}',
};
const copy: Record<SupportedLanguageCode, typeof en> = {
  en,
  es: {
    hello: 'Hola, {guest}.',
    atTable: 'Estás en la mesa de {host}, {title}.',
    later: 'Verás tu parte cuando se divida la cuenta.',
    asked: '{host} está dividiendo la cuenta de {title}. Tu parte es {amount}.',
    activate: 'Activa tu cuenta para participar.',
    approve: 'No se paga nada hasta que lo apruebes.',
    closed: 'Esta invitación ya no está abierta. Pide una nueva.',
    full: 'Esta mesa está llena.',
    own: 'Esta es tu propia mesa. Envía la invitación a quienes comieron contigo.',
    yourShare: 'Tu parte',
    review: 'Revisar',
    personal: 'Tu parte de {title} es {amount}. Revísala aquí: {url}',
  },
  pt: {
    hello: 'Olá, {guest}.',
    atTable: 'Você está na mesa de {host}, {title}.',
    later: 'Você verá sua parte quando a conta for dividida.',
    asked: '{host} está dividindo a conta de {title}. Sua parte é {amount}.',
    activate: 'Ative sua conta para participar.',
    approve: 'Nada é pago até você aprovar.',
    closed: 'Este convite não está mais aberto. Peça um novo.',
    full: 'Esta mesa está cheia.',
    own: 'Esta é a sua própria mesa. Envie o convite a quem comeu com você.',
    yourShare: 'Sua parte',
    review: 'Revisar',
    personal: 'Sua parte de {title} é {amount}. Confira aqui: {url}',
  },
  ar: {
    hello: 'مرحبًا {guest}.',
    atTable: 'أنت على طاولة {host}، {title}.',
    later: 'سترى حصتك عند تقسيم الفاتورة.',
    asked: 'تقسيم فاتورة {title} مع {host}. حصتك {amount}.',
    activate: 'فعّل حسابك للمشاركة.',
    approve: 'لا يُدفع شيء قبل موافقتك.',
    closed: 'هذه الدعوة لم تعد مفتوحة. اطلب دعوة جديدة.',
    full: 'هذه الطاولة ممتلئة.',
    own: 'هذه طاولتك. أرسل الدعوة إلى من أكلوا معك.',
    yourShare: 'حصتك',
    review: 'مراجعة',
    personal: 'حصتك من فاتورة {title} هي {amount}. راجعها هنا: {url}',
  },
};

/** No characters that are read or typed as another one. */
const codeAlphabet = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
export const inviteCode = () =>
  Array.from({ length: 8 }, () => codeAlphabet[randomBelow(codeAlphabet.length)]).join('');
export const invitation = (code: string) => 'Join ' + code;
export const readInvitation = (text: string) =>
  text.match(/^\W*join\s+([2-9A-HJKMNP-TV-Z]{8})\W*$/i)?.[1]?.toUpperCase() ?? null;

export const chatLink = (number: string, text: string) =>
  'https://wa.me/' + number + '?text=' + encodeURIComponent(text);
export const requestLink = (origin: string, requestId: string, language?: SupportedLanguageCode) =>
  origin + '/pay/' + encodeURIComponent(requestId) + (language ? '?lang=' + language : '');

export const nameOf = (name: string | null | undefined, phone: string) =>
  name?.trim().slice(0, 80).trim() || '•• ' + phone.slice(-2);
const isName = (name: string) => !name.startsWith('••');

/**
 * Customers type names and titles, and these go out under Pasillo's name. A link, a phone number, a
 * new line or a change of direction in one could pass for something Pasillo says.
 */
function spoken(typed: string) {
  const plain = typed
    .replace(/[\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[*_~`@]|\/\/|\+?\d[\d\s().-]{5,}\d|(?<=[\p{L}\d])\.(?=\p{L})/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  return CRYPTO_JARGON_RE.test(plain) ? '' : waBold(plain);
}

const money = (cents: number, currency: string, language: SupportedLanguageCode) =>
  isolateLtr(formatLocaleMoney(cents, currency, language), language);

/** Why nobody sat down. */
export const refusal = (why: 'closed' | 'full' | 'own', locale?: string | null) =>
  copy[resolveLanguageCode(locale, 'es')][why];

/** What Pasillo tells a guest about their table. Null when there is nothing left for them to do. */
export function guestWords(
  { host, title, totalCents, seat, state, currency }: GuestView,
  locale: string | null | undefined,
  hasWallet: boolean
) {
  const language = resolveLanguageCode(locale, 'es');
  const words = copy[language];
  const asked = seat?.state === 'asked';
  if (!seat || !(asked || state === 'seated')) return null;
  const guest = isName(seat.name) && spoken(seat.name);
  const sentences = [
    !asked && guest && words.hello,
    asked ? words.asked : words.atTable,
    hasWallet ? !asked && words.later : words.activate,
    words.approve,
  ];
  return formatTemplate(sentences.filter(Boolean).join(' '), {
    guest: guest || '',
    host: spoken(host.name) || '•• ' + host.phoneEnding,
    title: spoken(title) || waBold(money(totalCents, currency, language)),
    amount: waBold(money(seat.shareCents ?? 0, currency, language)),
  });
}

/** Asks a guest for their share, with the link where they review it. */
export function shareCard(
  view: GuestView,
  to: string,
  locale: string | null | undefined,
  hasWallet: boolean,
  origin: string
): OutboundChannelReply | null {
  const text = guestWords(view, locale, hasWallet);
  if (!text || !view.requestId) return null;
  const language = resolveLanguageCode(locale, 'es');
  const { yourShare: title, review: label } = copy[language];
  const url = requestLink(origin, view.requestId, language);
  return {
    channel: 'whatsapp',
    threadId: to,
    text,
    locale: language,
    card: { title, body: text, locale: language, actions: [{ kind: 'url', label, url }] },
  };
}

/** What the host sends from their own WhatsApp to someone Pasillo may not write to. */
export function personalMessage(
  {
    name,
    title,
    cents,
    currency,
  }: { name: string; title: string; cents: number; currency: string },
  url: string,
  locale: string | null | undefined
) {
  const language = resolveLanguageCode(locale, 'es');
  const { hello, personal } = copy[language];
  return formatTemplate(isName(name) ? hello + ' ' + personal : personal, {
    guest: name,
    title,
    amount: money(cents, currency, language),
    url,
  });
}
