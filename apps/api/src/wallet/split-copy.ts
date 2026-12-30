import {
  formatMoneyWithCode,
  formatTemplate,
  isolateLtr,
  resolveLanguageCode,
  type SupportedLanguageCode,
} from '@stellar-whatsapp/i18n';
import { labelOf, partsOf, type PreparedSplit } from '@stellar-whatsapp/intelligence';
import { progressOf, type GuestView, type HostView } from '@stellar-whatsapp/nearby';
import { waBold, type OutboundChannelReply } from '@stellar-whatsapp/whatsapp';
import { ceremonyCopy } from '../approval/ceremony';
import { CRYPTO_JARGON_RE } from '../approval/pages';
import { randomBelow } from './nearby';

/** What stands in brackets names the bill, and is left out when it has no name. */
const en = {
  hello: 'Hi {guest}.',
  atTable: "You're at {host}'s table[, {title}].",
  later: "You'll see your share when the bill is split.",
  asked: '{host} is splitting the bill[ from {title}]. Your share is {amount}.',
  activate: 'Activate your account to take part.',
  approve: 'Nothing is paid until you approve it.',
  closed: 'This invitation is no longer open. Ask for a new one.',
  full: 'This table is full.',
  own: 'This is your own table. Send the invitation to the people who ate with you.',
  yourShare: 'Your share',
  review: 'Review',
  personal: 'Your share of the bill[ from {title}] is {amount}. Review it here: {url}',
  sent: 'Done. I sent a request to {names}.',
  sendAll: 'Done. Now send each person their part.',
  sendOne: "I can't write to {name} yet. Send their part from your own WhatsApp.",
  openChat: 'Open chat',
  paid: '{guest} paid their part[ of {title}]: {amount}.',
  back: '{back} of {total} is back.',
  allPaid: 'Everyone has paid: {total}.',
};
const copy: Record<SupportedLanguageCode, typeof en> = {
  en,
  es: {
    hello: 'Hola, {guest}.',
    atTable: 'Estás en la mesa de {host}[, {title}].',
    later: 'Verás tu parte cuando se divida la cuenta.',
    asked: '{host} está dividiendo la cuenta[ de {title}]. Tu parte es {amount}.',
    activate: 'Activa tu cuenta para participar.',
    approve: 'No se paga nada hasta que lo apruebes.',
    closed: 'Esta invitación ya no está abierta. Pide una nueva.',
    full: 'Esta mesa está llena.',
    own: 'Esta es tu propia mesa. Envía la invitación a quienes comieron contigo.',
    yourShare: 'Tu parte',
    review: 'Revisar',
    personal: 'Tu parte de la cuenta[ de {title}] es {amount}. Revísala aquí: {url}',
    sent: 'Listo. Envié una solicitud a {names}.',
    sendAll: 'Listo. Ahora envía a cada persona su parte.',
    sendOne: 'Aún no puedo escribir a {name}. Envía su parte desde tu propio WhatsApp.',
    openChat: 'Abrir chat',
    paid: '{guest} pagó su parte[ de {title}]: {amount}.',
    back: 'Van {back} de {total}.',
    allPaid: 'Ya pagaron todos: {total}.',
  },
  pt: {
    hello: 'Olá, {guest}.',
    atTable: 'Você está na mesa de {host}[, {title}].',
    later: 'Você verá sua parte quando a conta for dividida.',
    asked: '{host} está dividindo a conta[ de {title}]. Sua parte é {amount}.',
    activate: 'Ative sua conta para participar.',
    approve: 'Nada é pago até você aprovar.',
    closed: 'Este convite não está mais aberto. Peça um novo.',
    full: 'Esta mesa está cheia.',
    own: 'Esta é a sua própria mesa. Envie o convite a quem comeu com você.',
    yourShare: 'Sua parte',
    review: 'Revisar',
    personal: 'Sua parte da conta[ de {title}] é {amount}. Confira aqui: {url}',
    sent: 'Pronto. Enviei uma solicitação a {names}.',
    sendAll: 'Pronto. Agora envie a cada pessoa a parte dela.',
    sendOne: 'Ainda não posso escrever para {name}. Envie a parte pelo seu próprio WhatsApp.',
    openChat: 'Abrir conversa',
    paid: '{guest} pagou a própria parte da conta[ de {title}]: {amount}.',
    back: 'Até agora: {back} de {total}.',
    allPaid: 'Todos já pagaram: {total}.',
  },
  ar: {
    hello: 'مرحبًا {guest}.',
    atTable: 'أنت على طاولة {host}[، {title}].',
    later: 'سترى حصتك عند تقسيم الفاتورة.',
    asked: 'تقسيم فاتورة[ {title}] مع {host}. حصتك {amount}.',
    activate: 'فعّل حسابك للمشاركة.',
    approve: 'لا يُدفع شيء قبل موافقتك.',
    closed: 'هذه الدعوة لم تعد مفتوحة. اطلب دعوة جديدة.',
    full: 'هذه الطاولة ممتلئة.',
    own: 'هذه طاولتك. أرسل الدعوة إلى من أكلوا معك.',
    yourShare: 'حصتك',
    review: 'مراجعة',
    personal: 'حصتك[ من فاتورة {title}] هي {amount}. راجعها هنا: {url}',
    sent: 'تم. أرسلت طلبًا إلى {names}.',
    sendAll: 'تم. أرسل الآن إلى كل شخص حصته.',
    sendOne: 'لا يمكنني مراسلة {name} بعد. أرسل الحصة من واتساب لديك.',
    openChat: 'فتح المحادثة',
    paid: 'وصلت حصة {guest}[ من فاتورة {title}]: {amount}.',
    back: 'وصل {back} من أصل {total}.',
    allPaid: 'دفع الجميع: {total}.',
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
function plain(typed: string) {
  const text = typed
    .replace(/[\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[*_~`@]|\/\/|\+?\d[\d\s().-]{5,}\d|(?<=[\p{L}\d])\.(?=\p{L})/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  return CRYPTO_JARGON_RE.test(text) ? '' : text;
}
const spoken = (typed: string) => waBold(plain(typed));

type Named = Readonly<Record<string, string>> & { readonly title: string };
const fill = (template: string, values: Named) =>
  formatTemplate(template.replace(/\[(.*?)\]/g, values.title && '$1'), values);

const money = (cents: number, currency: string, language: SupportedLanguageCode) =>
  isolateLtr(formatMoneyWithCode(cents, currency, language), language);

/** Why nobody sat down. */
export const refusal = (why: 'closed' | 'full' | 'own', locale?: string | null) =>
  copy[resolveLanguageCode(locale, 'es')][why];

/** What Pasillo tells a guest about their table. Null when there is nothing left for them to do. */
export function guestWords(
  { host, title, seat, state, currency }: GuestView,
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
  return fill(sentences.filter(Boolean).join(' '), {
    guest: guest || '',
    host: spoken(host.name) || '•• ' + host.phoneEnding,
    title: spoken(title ?? ''),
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
  }: { name: string; title: string | null; cents: number; currency: string },
  url: string,
  locale: string | null | undefined
) {
  const language = resolveLanguageCode(locale, 'es');
  const { hello, personal } = copy[language];
  return fill(isName(name) ? hello + ' ' + personal : personal, {
    guest: name,
    title: title ?? '',
    amount: money(cents, currency, language),
    url,
  });
}

/** What someone reviews when they asked for a split in a chat. */
export function splitCard(split: PreparedSplit, language: SupportedLanguageCode) {
  const { bill } = split;
  const { guests, hostCents } = partsOf(split);
  const words = ceremonyCopy(language);
  const amount = (cents: number) => money(cents, bill.currency, language);
  // WhatsApp cuts a card at 1,024 characters. The page it opens has every name in full.
  const room = Math.min(40, Math.floor(800 / guests.length) - 25);
  const short = (name: string) =>
    name.length > room ? name.slice(0, room - 1).trimEnd() + '…' : name;
  const paid = [spoken(bill.title ?? ''), waBold(amount(bill.totalCents))]
    .filter(Boolean)
    .join(', ');
  return {
    cardTitle: words.splitTitle,
    baseCardBody: paid + '. ' + words.splitHint,
    fields: [
      ...guests.map(({ name, phone, cents }) => ({
        label: isolateLtr(labelOf({ name: nameOf(short(plain(name)), phone), phone }), language),
        value: amount(cents),
      })),
      { label: words.splitYours, value: amount(hostCents) },
    ],
  };
}

type Asked = HostView['seats'][number];
const calledOut = ({ name, phoneEnding }: Asked) => spoken(name) || '•• ' + phoneEnding;

/** What the host hears once everyone was asked. Whoever Pasillo could not write to has a link. */
export function askedWords(seats: readonly Asked[], locale: string | null | undefined) {
  const language = resolveLanguageCode(locale, 'es');
  const { sent, sendAll } = copy[language];
  const told = seats.filter(({ messageUrl }) => !messageUrl).map(calledOut);
  if (!told.length) return sendAll;
  // The Arabic "and" touches the next word, and WhatsApp then shows the asterisk of a bold name.
  const names = language === 'ar' ? told.join('، ') : new Intl.ListFormat(language).format(told);
  return formatTemplate(sent, { names });
}

/** What the host reads when the part of one guest arrives. */
export function paidWords(split: HostView, guest: Asked, locale: string | null | undefined) {
  const language = resolveLanguageCode(locale, 'es');
  const { paid, back, allPaid } = copy[language];
  const { askedCents, backCents, settled } = progressOf(split);
  const amount = (cents: number) => waBold(money(cents, split.currency, language));
  return fill(paid + ' ' + (settled ? allPaid : back), {
    guest: calledOut(guest),
    title: spoken(split.title ?? ''),
    amount: amount(guest.shareCents!),
    back: amount(backCents),
    total: amount(askedCents),
  });
}

/** Lets the host write to someone Pasillo may not write to, with the words already there. */
export function forwardCard(
  seat: Asked,
  url: string,
  to: string,
  locale: string | null | undefined
): OutboundChannelReply {
  const language = resolveLanguageCode(locale, 'es');
  const { sendOne, openChat: label } = copy[language];
  const text = formatTemplate(sendOne, { name: calledOut(seat) });
  const title = plain(seat.name) || '•• ' + seat.phoneEnding;
  return {
    channel: 'whatsapp',
    threadId: to,
    text,
    locale: language,
    card: { title, body: text, locale: language, actions: [{ kind: 'url', label, url }] },
  };
}
