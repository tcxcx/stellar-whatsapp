import {
  startWhatsapp,
  SUPPORTED_LANGUAGE_CODES,
  type SupportedLanguageCode,
} from '@stellar-whatsapp/i18n';

const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();
const url = configured && URL.canParse(configured) ? new URL(configured) : null;
export const site = new URL(url?.protocol === 'https:' ? url.origin : 'https://pasillo.app');

export function aboutUrl(language: SupportedLanguageCode) {
  return new URL(language === 'en' ? '/about' : `/about?lang=${language}`, site).href;
}

export const languages = Object.fromEntries([
  ...SUPPORTED_LANGUAGE_CODES.map((language) => [language, aboutUrl(language)]),
  ['x-default', aboutUrl('en')],
]);

export const overview = {
  en: {
    title: 'Your wallet in WhatsApp',
    description:
      'Check your balance, compare currencies and prepare a transfer in WhatsApp. Review the amount and recipient before you approve it in Pasillo.',
  },
  es: {
    title: 'Tu billetera en WhatsApp',
    description:
      'Consulta tu saldo, compara monedas y prepara una transferencia en WhatsApp. Revisa el monto y el destinatario antes de aprobarla en Pasillo.',
  },
  pt: {
    title: 'Sua carteira no WhatsApp',
    description:
      'Consulte seu saldo, compare moedas e prepare uma transferência no WhatsApp. Confira o valor e o destinatário antes de aprovar no Pasillo.',
  },
  ar: {
    title: 'محفظتك في واتساب',
    description:
      'تحقّق من رصيدك وقارن العملات وجهّز حوالة في واتساب. راجع المبلغ واسم المستلم قبل الموافقة على الحوالة في Pasillo.',
  },
} satisfies Record<SupportedLanguageCode, Record<'title' | 'description', string>>;

export function whatsappEntry(
  language: SupportedLanguageCode,
  destination = process.env.PASILLO_WHATSAPP_NUMBER
) {
  return startWhatsapp(language, destination);
}
