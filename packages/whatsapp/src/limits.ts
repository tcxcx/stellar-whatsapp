import { formatTemplate, getMessages, type SupportedLanguageCode } from '@stellar-whatsapp/i18n';

/** How often one WhatsApp number may use what costs money, far above what a person needs. */
export const WHATSAPP_LIMITS = {
  /** Answers from the model. Menus, buttons with a fixed answer and approvals do not count. */
  message: { times: 150, hours: 6 },
  /** Voice notes written down. */
  audio: { times: 60, hours: 6 },
  /** Photos and documents read. */
  file: { times: 30, hours: 6 },
  /** Spoken answers. Past this, the same answer arrives only as text. */
  voice: { times: 40, hours: 6 },
  /** Invitations to a number without an account. */
  invitation: { times: 6, hours: 24 },
} as const;

export type WhatsAppUse = keyof typeof WHATSAPP_LIMITS;

export interface WhatsAppLimitReached {
  /** When the number can try again. */
  readonly until: Date;
  /** Already told as often as the limit itself. Silence ends a loop between two machines. */
  readonly silent: boolean;
}

/** Counts one use. Resolves to `null` while the number is within its limit. */
export type TakeWhatsAppUse = (
  use: WhatsAppUse,
  whatsappUserId: string
) => Promise<WhatsAppLimitReached | null>;

export function limitReachedText(
  use: Exclude<WhatsAppUse, 'voice'>,
  waitMs: number,
  locale: SupportedLanguageCode
) {
  const minutes = Math.max(1, Math.ceil(waitMs / 60_000));
  const wait = new Intl.RelativeTimeFormat(locale, { numeric: 'always' });
  const when =
    minutes > 90 ? wait.format(Math.ceil(minutes / 60), 'hour') : wait.format(minutes, 'minute');
  return formatTemplate(getMessages(locale, 'es').whatsapp.bot.limitReached[use], { when });
}
