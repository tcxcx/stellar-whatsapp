import { resolveLanguageCode } from '@stellar-whatsapp/i18n';
import type { InboundChannelMessage } from '@stellar-whatsapp/whatsapp';
import { walletIdentity } from './identity';
import { findWalletByPhone } from './payment';
import { awaitedAt, sitDown, type TableContext } from './split';
import { guestWords, readInvitation, refusal, requestLink } from './split-copy';

export type TableChat = Omit<TableContext, 'wallet'>;

const stranger = async (phone: string, displayName: string | null = null) => ({
  customerId: (await walletIdentity(phone)).customerId,
  whatsappUserId: phone,
  displayName,
  locale: null,
});

/**
 * Seats whoever sends a table's invitation. Null leaves the message to the rest of the bot, which
 * sends someone without a wallet the link to open one.
 */
export async function joinByMessage(chat: TableChat, message: InboundChannelMessage) {
  const code = readInvitation(message.text);
  if (!code) return null;
  const { externalUserId: phone, displayName } = message;
  const wallet = await findWalletByPhone(chat.store, phone);
  const person = wallet ?? (await stranger(phone, displayName));
  const joined = await sitDown({ ...chat, wallet: person }, code);
  const locale = wallet ? wallet.locale : joined.hostLocale;
  if (!joined.view) return refusal(joined.why, locale);
  if (!wallet) return null;
  const words = guestWords(joined.view, locale, true);
  if (!words) return refusal('closed', locale);
  const { requestId } = joined.view;
  if (!requestId) return words;
  return words + '\n' + requestLink(chat.origin, requestId, resolveLanguageCode(locale));
}

/** What the card for opening a wallet says to someone who already has a seat. */
export async function tableGreeting(
  chat: TableChat,
  { phone, text, locale }: { phone: string; text: string; locale?: string }
) {
  const table = await awaitedAt({ ...chat, wallet: await stranger(phone) });
  // An invitation reads the same in every language, so it does not show which one they speak.
  const language = resolveLanguageCode(readInvitation(text) ? table?.hostLocale : locale);
  const words = table && guestWords(table.view, language, false);
  return words ? { words, locale: language } : null;
}
