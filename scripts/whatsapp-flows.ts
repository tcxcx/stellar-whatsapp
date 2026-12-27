import { join } from 'node:path';
import { fiat } from '../apps/api/src/wallet/contract';
import { SUPPORTED_LANGUAGE_CODES, type SupportedLanguageCode } from '../packages/i18n/src';
import { PASILLO_WHATSAPP_FLOWS, type PasilloFlowSpec } from '../packages/whatsapp/src/catalog';

const text = {
  en: {
    phone: 'WhatsApp number',
    amount: 'Amount',
    currency: 'Currency',
    destination: 'Currency and issuer',
    review: 'Review',
    reviewFx: 'Check rate',
    country: 'Include the country code.',
  },
  es: {
    phone: 'Número de WhatsApp',
    amount: 'Monto',
    currency: 'Moneda',
    destination: 'Moneda y emisor',
    review: 'Revisar',
    reviewFx: 'Consultar tipo',
    country: 'Incluye el código de país.',
  },
  pt: {
    phone: 'Número de WhatsApp',
    amount: 'Valor',
    currency: 'Moeda',
    destination: 'Moeda e emissor',
    review: 'Revisar',
    reviewFx: 'Consultar taxa',
    country: 'Inclua o código do país.',
  },
  ar: {
    phone: 'رقم WhatsApp',
    amount: 'المبلغ',
    currency: 'العملة',
    destination: 'العملة والمُصدر',
    review: 'مراجعة',
    reviewFx: 'عرض السعر',
    country: 'أدخل رمز البلد.',
  },
};

export function renderWhatsAppFlow(spec: PasilloFlowSpec, locale: SupportedLanguageCode) {
  const labels = text[locale];
  const fx = spec.key === 'pasillo_fx_convert_v1';
  const input = fx
    ? []
    : [
        {
          type: 'TextInput',
          label: labels.phone,
          name: 'recipient_phone',
          'input-type': 'phone',
          'helper-text': labels.country,
          required: true,
        },
      ];
  const payload: Record<string, string> = fx
    ? { from_currency: 'USD', to_currency: '${form.to_currency}', amount: '${form.amount}' }
    : {
        recipient_phone: '${form.recipient_phone}',
        currency: '${form.currency}',
        amount: '${form.amount}',
      };
  const fields = [
    ...input,
    {
      type: 'TextInput',
      label: labels.amount + (fx ? ' (USD)' : ''),
      name: 'amount',
      'input-type': 'text',
      required: true,
      'max-length': 17,
    },
    {
      type: 'Dropdown',
      name: fx ? 'to_currency' : 'currency',
      label: fx ? labels.destination : labels.currency,
      required: true,
      'data-source': fx
        ? '${data.destinations}'
        : fiat.options.map((currency) => ({ id: currency, title: currency })),
    },
    { type: 'TextBody', text: spec.footer[locale] },
    {
      type: 'Footer',
      label: fx ? labels.reviewFx : labels.review,
      'on-click-action': { name: 'complete', payload },
    },
  ];
  const data = fx
    ? {
        destinations: {
          type: 'array',
          items: {
            type: 'object',
            properties: { id: { type: 'string' }, title: { type: 'string' } },
          },
          __example__: [{ id: 'EUR:EURC', title: 'EUR · Circle' }],
        },
      }
    : {};
  return {
    version: spec.version,
    screens: [
      {
        id: spec.entryScreenId,
        title: spec.header[locale],
        terminal: true,
        sensitive: Object.keys(payload).filter((k) => k !== 'from_currency'),
        data,
        layout: {
          type: 'SingleColumnLayout',
          children: [{ type: 'Form', name: 'wallet', children: fields }],
        },
      },
    ],
  };
}

if (import.meta.main) {
  const folder = process.argv[2];
  if (!folder) throw new Error('Pass an output directory to bun run whatsapp:flows.');
  for (const spec of PASILLO_WHATSAPP_FLOWS)
    for (const locale of SUPPORTED_LANGUAGE_CODES) {
      const path = join(folder, spec.key + '_' + locale + '.json');
      await Bun.write(path, JSON.stringify(renderWhatsAppFlow(spec, locale), null, 2) + '\n', {
        createPath: true,
      });
      console.log(path);
    }
}
