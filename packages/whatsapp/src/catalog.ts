import type { BeneficiaryDeliveryRail } from '@stellar-whatsapp/db';
import {
  getMessages,
  resolveLanguageCode,
  SUPPORTED_LANGUAGE_CODES,
  type SupportedLanguageCode,
} from '@stellar-whatsapp/i18n';

export type PasilloLocale = SupportedLanguageCode;

export type PasilloFlowKey = 'pasillo_send_money_v2' | 'pasillo_fx_convert_v1';

export interface PasilloFlowCopy {
  readonly header: string;
  readonly body: string;
  readonly footer: string;
  readonly ctaLabel: string;
}

export interface WhatsAppListMenuRow {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
}

export interface WhatsAppListMenuSection {
  readonly title: string;
  readonly rows: readonly WhatsAppListMenuRow[];
}

export interface WhatsAppListMenuSpec {
  readonly header?: string;
  readonly body: string;
  readonly footer?: string;
  readonly buttonText: string;
  readonly sections: readonly WhatsAppListMenuSection[];
}

export interface PasilloTemplateSpec {
  readonly name: string;
  readonly category: 'UTILITY' | 'AUTHENTICATION';
  readonly languages: readonly PasilloLocale[];
  readonly libraryTemplateName?: string;
  readonly purpose: string;
  readonly bodyParamCount: number;
  readonly hasCopyCodeButton?: boolean;
}

export interface PasilloFlowScreenSpec {
  readonly id: string;
  readonly title: string;
  readonly terminal: boolean;
  readonly nextScreenId?: string;
  readonly ctaLabel: string;
  readonly fieldNames: readonly string[];
}

export interface PasilloFlowSpec {
  readonly key: PasilloFlowKey;
  readonly version: '7.3';
  readonly header: Readonly<Record<PasilloLocale, string>>;
  readonly body: Readonly<Record<PasilloLocale, string>>;
  readonly footer: Readonly<Record<PasilloLocale, string>>;
  readonly ctaLabel: Readonly<Record<PasilloLocale, string>>;
  readonly entryScreenId: string;
  readonly screens: readonly PasilloFlowScreenSpec[];
}

export const WHATSAPP_META_LIMITS = {
  maxHeaderChars: 60,
  maxBodyChars: 1024,
  maxFooterChars: 60,
  maxButtonLabelChars: 20,
  maxListSections: 10,
  maxListRowsTotal: 10,
  maxListSectionTitleChars: 24,
  maxListRowTitleChars: 24,
  maxListRowDescriptionChars: 72,
  maxListRowIdChars: 200,
  maxFlowCtaChars: 20,
} as const;

function buildFlowLocaleRecord(
  flowField: 'flowSend' | 'flowFx',
  prop: keyof PasilloFlowCopy
): Readonly<Record<PasilloLocale, string>> {
  const record = {} as Record<PasilloLocale, string>;
  for (const lang of SUPPORTED_LANGUAGE_CODES) {
    record[lang] = getMessages(lang).whatsapp[flowField][prop];
  }
  return record;
}

export function getPasilloFlowCopy(key: PasilloFlowKey, locale?: string): PasilloFlowCopy {
  const whatsapp = getMessages(locale, 'es').whatsapp;
  const copy = key === 'pasillo_send_money_v2' ? whatsapp.flowSend : whatsapp.flowFx;
  return {
    header: copy.header,
    body: copy.body,
    footer: copy.footer,
    ctaLabel: copy.ctaLabel,
  };
}

export const PASILLO_WHATSAPP_TEMPLATES: readonly PasilloTemplateSpec[] = [
  {
    name: 'pasillo_transfer_settled_v1',
    category: 'UTILITY',
    languages: [...SUPPORTED_LANGUAGE_CODES],
    libraryTemplateName: 'payment_confirmation_3',
    purpose: 'Async settlement receipt when transfer completes outside the 24-hour free window.',
    bodyParamCount: 3,
  },
  {
    name: 'pasillo_fx_completed_v1',
    category: 'UTILITY',
    languages: [...SUPPORTED_LANGUAGE_CODES],
    libraryTemplateName: 'payment_confirmation_3',
    purpose: 'Async multicurrency Stellar -> Arc conversion receipt outside the 24-hour window.',
    bodyParamCount: 3,
  },
  {
    name: 'pasillo_approval_needed_v1',
    category: 'UTILITY',
    languages: [...SUPPORTED_LANGUAGE_CODES],
    purpose: 'Notify customer that a staged transfer or conversion awaits Face ID confirmation.',
    bodyParamCount: 2,
  },
  {
    name: 'pasillo_kyc_status_v1',
    category: 'UTILITY',
    languages: [...SUPPORTED_LANGUAGE_CODES],
    libraryTemplateName: 'account_creation_confirmation_3',
    purpose: 'Push Didit identity verification status updates back to WhatsApp.',
    bodyParamCount: 2,
  },
  {
    name: 'pasillo_auth_otp_v1',
    category: 'AUTHENTICATION',
    languages: [...SUPPORTED_LANGUAGE_CODES],
    purpose: 'One-tap COPY_CODE verification code for linking or recovery.',
    bodyParamCount: 1,
    hasCopyCodeButton: true,
  },
] as const;

export const PASILLO_WHATSAPP_FLOWS: readonly PasilloFlowSpec[] = [
  {
    key: 'pasillo_send_money_v2',
    version: '7.3',
    header: buildFlowLocaleRecord('flowSend', 'header'),
    body: buildFlowLocaleRecord('flowSend', 'body'),
    footer: buildFlowLocaleRecord('flowSend', 'footer'),
    ctaLabel: buildFlowLocaleRecord('flowSend', 'ctaLabel'),
    entryScreenId: 'RECIPIENT',
    screens: [
      {
        id: 'RECIPIENT',
        title: 'Enviar dinero',
        terminal: true,
        ctaLabel: 'Revisar envío',
        fieldNames: ['recipient_phone', 'currency', 'amount'],
      },
    ],
  },
  {
    key: 'pasillo_fx_convert_v1',
    version: '7.3',
    header: buildFlowLocaleRecord('flowFx', 'header'),
    body: buildFlowLocaleRecord('flowFx', 'body'),
    footer: buildFlowLocaleRecord('flowFx', 'footer'),
    ctaLabel: buildFlowLocaleRecord('flowFx', 'ctaLabel'),
    entryScreenId: 'CONVERSION',
    screens: [
      {
        id: 'CONVERSION',
        title: 'Cambiar moneda',
        terminal: true,
        ctaLabel: 'Revisar cambio',
        fieldNames: ['from_currency', 'to_currency', 'amount'],
      },
    ],
  },
] as const;

export interface WhatsAppTemplateTextParameter {
  readonly type: 'text';
  readonly text: string;
}

export type WhatsAppTemplateComponent =
  | {
      readonly type: 'body';
      readonly parameters: readonly WhatsAppTemplateTextParameter[];
    }
  | {
      readonly type: 'button';
      readonly sub_type: 'url' | 'copy_code';
      readonly index: number;
      readonly parameters: readonly WhatsAppTemplateTextParameter[];
    };

export interface WhatsAppTemplatePayload {
  readonly messaging_product: 'whatsapp';
  readonly recipient_type: 'individual';
  readonly to: string;
  readonly type: 'template';
  readonly template: {
    readonly name: string;
    readonly language: { readonly code: PasilloLocale | `${PasilloLocale}_${Uppercase<string>}` };
    readonly components: readonly WhatsAppTemplateComponent[];
  };
}

export interface WhatsAppFlowInteractivePayload {
  readonly messaging_product: 'whatsapp';
  readonly recipient_type: 'individual';
  readonly to: string;
  readonly type: 'interactive';
  readonly interactive: {
    readonly type: 'flow';
    readonly header?: { readonly type: 'text'; readonly text: string };
    readonly body: { readonly text: string };
    readonly footer?: { readonly text: string };
    readonly action: {
      readonly name: 'flow';
      readonly parameters: {
        readonly flow_message_version: '3';
        readonly flow_token: string;
        readonly flow_id: string;
        readonly flow_cta: string;
        readonly flow_action: 'navigate';
        readonly mode?: 'draft' | 'published';
        readonly flow_action_payload: {
          readonly screen: string;
          readonly data?: Readonly<Record<string, unknown>>;
        };
      };
    };
  };
}

export interface BuildPasilloFlowInteractivePayloadInput {
  readonly to: string;
  readonly flowKey: PasilloFlowKey;
  readonly flowId: string;
  readonly flowToken: string;
  readonly locale?: string;
  readonly mode?: 'draft' | 'published';
  readonly initialScreenData?: Readonly<Record<string, unknown>>;
}

export interface FelixInteractiveCopy {
  readonly welcomeTitle: string;
  readonly welcomeBody: string;
  readonly welcomeSendButton: string;
  readonly welcomeRequestButton: string;
  readonly welcomeReferralButton: string;
  readonly welcomeFooter: string;
  readonly quickAmountTitle: string;
  readonly quickAmountBody: string;
  readonly quickAmountHistory: string;
  readonly quickAmountFooter: string;
  readonly beneficiariesHeader: string;
  readonly beneficiariesBody: string;
  readonly beneficiariesButton: string;
  readonly beneficiariesSectionTitle: string;
  readonly beneficiariesNewTitle: string;
  readonly beneficiariesNewDesc: string;
  readonly beneficiariesFooter: string;
  readonly railTitle: string;
  readonly railBodyTemplate: string;
  readonly railBankButton: string;
  readonly railWalletButton: string;
  readonly railCashButton: string;
  readonly railFooter: string;
  readonly confirmTitle: string;
  readonly confirmBodyTemplate: string;
  readonly confirmYesButton: string;
  readonly confirmEditButton: string;
  readonly confirmFooter: string;
  readonly confirmRateFieldLabel: string;
  readonly confirmRailFieldLabel: string;
  readonly confirmEtaFieldLabel: string;
  readonly editQuoteTitle: string;
  readonly editQuoteBodyTemplate: string;
  readonly editQuoteOtherRecipientButton: string;
  readonly editQuoteFooter: string;
  readonly requestMoneyPrompt: string;
  readonly referralBodyTemplate: string;
  readonly receiptEtaTemplate: string;
  readonly receiptReferralTemplate: string;
}

const FELIX_COPY_BY_BASE_LOCALE: Readonly<Record<PasilloLocale, FelixInteractiveCopy>> = {
  es: {
    welcomeTitle: 'Pasillo · Menú principal',
    welcomeBody: '¿Cómo te ayudo hoy? Elige una opción o escríbeme directamente.',
    welcomeSendButton: 'Enviar dinero',
    welcomeRequestButton: 'Cobrar / Pedir',
    welcomeReferralButton: 'Invitar a alguien',
    welcomeFooter: 'Envíos rápidos y seguros por WhatsApp',
    quickAmountTitle: '¿Cuánto quieres enviar?',
    quickAmountBody: 'Escribe el monto y la moneda para este contacto (USD o EUR).',
    quickAmountHistory:
      'Elige uno de tus montos recientes o escribe otro con su moneda (USD o EUR).',
    quickAmountFooter: 'Revisa los datos antes de firmar el envío.',
    beneficiariesHeader: '¿A quién le envías?',
    beneficiariesBody: 'Elige un contacto de tu billetera o escribe un número de WhatsApp.',
    beneficiariesButton: 'Opciones',
    beneficiariesSectionTitle: 'Destinatarios',
    beneficiariesNewTitle: 'Otro número',
    beneficiariesNewDesc: 'Número de WhatsApp con código de país',
    beneficiariesFooter: 'Comprueba los últimos cuatro dígitos.',
    railTitle: '¿Cómo recibe el dinero?',
    railBodyTemplate: 'Elige cómo prefiere recibir el dinero {recipientName}.',
    railBankButton: 'Cuenta bancaria',
    railWalletButton: 'Billetera',
    railCashButton: 'Efectivo',
    railFooter: 'Entrega rápida sin comisiones ocultas',
    confirmTitle: 'Confirma tu envío',
    confirmBodyTemplate:
      'Revisa el resumen para {recipientName} en {destination}. ¿Todo se ve bien?',
    confirmYesButton: 'Sí, correcto',
    confirmEditButton: 'Cambiar algo',
    confirmFooter: 'Revisa los datos antes de aprobar',
    confirmRateFieldLabel: 'Tipo de cambio',
    confirmRailFieldLabel: 'Entrega',
    confirmEtaFieldLabel: 'Tiempo estimado',
    editQuoteTitle: 'Ajustar cotización',
    editQuoteBodyTemplate:
      '¿Qué quieres cambiar del envío ({quoteId})? Escribe el nuevo monto, destinatario o método de entrega, o toca una opción rápida.',
    editQuoteOtherRecipientButton: 'Otro destinatario',
    editQuoteFooter: 'Escribe lo que quieras cambiar',
    requestMoneyPrompt:
      'Para cobrar o pedir dinero, dime el monto y quién paga (por ejemplo: "Crear solicitud de cobro de $50 USD para Ana"). También puedes consultar tus enlaces activos.',
    referralBodyTemplate:
      'Tu código de invitación a Pasillo es *{code}*. Compártelo para que tu contacto lo envíe en su primer mensaje a Pasillo.',
    receiptEtaTemplate: 'Entrega estimada: ~{etaMinutes} min.',
    receiptReferralTemplate: 'Código de invitación: {referralCode}',
  },
  en: {
    welcomeTitle: 'Pasillo · Main menu',
    welcomeBody: 'How can I help today? Pick an option or message me directly.',
    welcomeSendButton: 'Send money',
    welcomeRequestButton: 'Request money',
    welcomeReferralButton: 'Invite a friend',
    welcomeFooter: 'Fast, secure transfers on WhatsApp',
    quickAmountTitle: 'How much to send?',
    quickAmountBody: 'Enter the amount and currency for this contact (USD or EUR).',
    quickAmountHistory:
      'Choose a recent amount or type a different amount and currency (USD or EUR).',
    quickAmountFooter: 'Review the details before you sign.',
    beneficiariesHeader: 'Who are you sending to?',
    beneficiariesBody: 'Choose a wallet contact or enter a WhatsApp number.',
    beneficiariesButton: 'Options',
    beneficiariesSectionTitle: 'Recipients',
    beneficiariesNewTitle: 'Another number',
    beneficiariesNewDesc: 'WhatsApp number with country code',
    beneficiariesFooter: 'Check the last four digits.',
    railTitle: 'How should they receive?',
    railBodyTemplate: 'Choose how {recipientName} should receive the money.',
    railBankButton: 'Bank account',
    railWalletButton: 'Mobile wallet',
    railCashButton: 'Cash pickup',
    railFooter: 'Fast payout with clear upfront fees',
    confirmTitle: 'Confirm your transfer',
    confirmBodyTemplate:
      'Review the summary for {recipientName} in {destination}. Does everything look right?',
    confirmYesButton: 'Yes, looks good',
    confirmEditButton: 'Change something',
    confirmFooter: 'Review the details before approving',
    confirmRateFieldLabel: 'Exchange rate',
    confirmRailFieldLabel: 'Delivery',
    confirmEtaFieldLabel: 'Estimated time',
    editQuoteTitle: 'Edit transfer quote',
    editQuoteBodyTemplate:
      'What would you like to change on quote ({quoteId})? Type the new amount, recipient, or delivery method, or tap a quick option.',
    editQuoteOtherRecipientButton: 'Change recipient',
    editQuoteFooter: 'Type anything you want to change',
    requestMoneyPrompt:
      'To request money, tell me the amount and who is paying (for example: "Create a $50 USD payment request for Ana"). You can also check your active payment links.',
    referralBodyTemplate:
      'Your Pasillo invitation code is *{code}*. Ask your friend to send it in their first message to Pasillo.',
    receiptEtaTemplate: 'Estimated delivery: ~{etaMinutes} min.',
    receiptReferralTemplate: 'Invitation code: {referralCode}',
  },
  pt: {
    welcomeTitle: 'Pasillo · Menu principal',
    welcomeBody: 'Como posso ajudar hoje? Escolha uma opção ou escreva diretamente.',
    welcomeSendButton: 'Enviar dinheiro',
    welcomeRequestButton: 'Cobrar / Pedir',
    welcomeReferralButton: 'Convidar um amigo',
    welcomeFooter: 'Envios rápidos e seguros no WhatsApp',
    quickAmountTitle: 'Quanto quer enviar?',
    quickAmountBody: 'Digite o valor e a moeda para este contato (USD ou EUR).',
    quickAmountHistory:
      'Escolha um dos valores recentes ou digite outro valor com a moeda (USD ou EUR).',
    quickAmountFooter: 'Confira os detalhes antes de assinar.',
    beneficiariesHeader: 'Para quem vai enviar?',
    beneficiariesBody: 'Escolha um contato da carteira ou informe um número de WhatsApp.',
    beneficiariesButton: 'Opções',
    beneficiariesSectionTitle: 'Destinatários',
    beneficiariesNewTitle: 'Outro número',
    beneficiariesNewDesc: 'Número de WhatsApp com código do país',
    beneficiariesFooter: 'Confira os quatro últimos dígitos.',
    railTitle: 'Como recebe o dinheiro?',
    railBodyTemplate: 'Escolha como {recipientName} prefere receber o dinheiro.',
    railBankButton: 'Conta bancária',
    railWalletButton: 'Carteira',
    railCashButton: 'Dinheiro',
    railFooter: 'Entrega rápida sem taxas ocultas',
    confirmTitle: 'Confirme seu envio',
    confirmBodyTemplate: 'Revise o resumo para {recipientName} em {destination}. Está tudo certo?',
    confirmYesButton: 'Sim, correto',
    confirmEditButton: 'Alterar algo',
    confirmFooter: 'Revise os dados antes de aprovar',
    confirmRateFieldLabel: 'Taxa de câmbio',
    confirmRailFieldLabel: 'Entrega',
    confirmEtaFieldLabel: 'Tempo estimado',
    editQuoteTitle: 'Ajustar cotação',
    editQuoteBodyTemplate:
      'O que deseja alterar no envio ({quoteId})? Digite o novo valor, destinatário ou método de entrega, ou toque em uma opção rápida.',
    editQuoteOtherRecipientButton: 'Outro destinatário',
    editQuoteFooter: 'Digite o que deseja alterar',
    requestMoneyPrompt:
      'Para cobrar ou pedir dinheiro, diga o valor e quem vai pagar (por exemplo: "Criar cobrança de $50 USD para Ana").',
    referralBodyTemplate:
      'Seu código de convite do Pasillo é *{code}*. Peça à pessoa que o envie na primeira mensagem para o Pasillo.',
    receiptEtaTemplate: 'Entrega estimada: ~{etaMinutes} min.',
    receiptReferralTemplate: 'Código de convite: {referralCode}',
  },
  ar: {
    welcomeTitle: 'Pasillo · القائمة',
    welcomeBody: 'كيف أساعدك اليوم؟ اختر ما تحتاجه أو أرسل رسالة.',
    welcomeSendButton: 'إرسال المال',
    welcomeRequestButton: 'طلب المال',
    welcomeReferralButton: 'دعوة صديق',
    welcomeFooter: 'التحويلات عبر WhatsApp',
    quickAmountTitle: 'كم تريد أن ترسل؟',
    quickAmountBody: 'اكتب المبلغ والعملة لهذا المستلم (USD أو EUR).',
    quickAmountHistory: 'اختر مبلغًا أرسلته مؤخرًا أو اكتب مبلغًا آخر مع العملة (USD أو EUR).',
    quickAmountFooter: 'راجع التفاصيل قبل التوقيع.',
    beneficiariesHeader: 'إلى من تريد أن ترسل؟',
    beneficiariesBody: 'اختر جهة اتصال من محفظتك أو أدخل رقم WhatsApp.',
    beneficiariesButton: 'الخيارات',
    beneficiariesSectionTitle: 'جهات الاتصال',
    beneficiariesNewTitle: 'رقم آخر',
    beneficiariesNewDesc: 'رقم WhatsApp مع رمز البلد',
    beneficiariesFooter: 'تحقق من آخر أربعة أرقام.',
    railTitle: 'كيف يستلم المال؟',
    railBodyTemplate: 'اختر طريقة الاستلام التي يفضلها {recipientName}.',
    railBankButton: 'حساب مصرفي',
    railWalletButton: 'محفظة',
    railCashButton: 'نقدًا',
    railFooter: 'راجع طريقة الاستلام',
    confirmTitle: 'تأكيد التحويل',
    confirmBodyTemplate: 'راجع بيانات {recipientName} في {destination}. هل كل شيء صحيح؟',
    confirmYesButton: 'نعم، صحيح',
    confirmEditButton: 'تغيير التفاصيل',
    confirmFooter: 'راجع التفاصيل قبل الموافقة',
    confirmRateFieldLabel: 'سعر الصرف',
    confirmRailFieldLabel: 'الاستلام',
    confirmEtaFieldLabel: 'الوقت المتوقع',
    editQuoteTitle: 'تعديل الطلب',
    editQuoteBodyTemplate:
      'ما الذي تريد تغييره في التحويل {quoteId}؟ اكتب المبلغ أو المستلم الجديد.',
    editQuoteOtherRecipientButton: 'مستلم آخر',
    editQuoteFooter: 'اكتب التعديل المطلوب',
    requestMoneyPrompt:
      'لطلب المال، اكتب المبلغ والعملة ومن سيدفع. يمكنك أيضًا الاطلاع على روابطك الحالية.',
    referralBodyTemplate:
      'رمز دعوتك إلى Pasillo هو *{code}*. اطلب من صديقك إرساله في رسالته الأولى إلى Pasillo.',
    receiptEtaTemplate: 'الوقت المتوقع نحو {etaMinutes} دقيقة.',
    receiptReferralTemplate: 'رمز الدعوة {referralCode}',
  },
};

export function getFelixInteractiveCopy(locale?: string): FelixInteractiveCopy {
  const lang = resolveLanguageCode(locale, 'es');
  return FELIX_COPY_BY_BASE_LOCALE[lang];
}

export const PASILLO_ACTION_IDS = {
  balance: 'pasillo::balance',
  wallet: 'pasillo::wallet',
  insights: 'pasillo::insights',
  settings: 'pasillo::settings',
  merchant: 'pasillo::merchant',
  moneygram: 'pasillo::moneygram',
  sendGuide: 'pasillo::send_guide',
  fxGuide: 'pasillo::fx_guide',
  approvals: 'pasillo::approvals',
  requestMoney: 'pasillo::request_money',
  referral: 'pasillo::referral',
  contactNew: 'pasillo::contact:new',
  contactPrefix: 'pasillo::contact:',
  amountPrefix: 'pasillo::amount:',
  railPrefix: 'pasillo::rail:',
  confirmQuotePrefix: 'pasillo::confirm_quote:',
  editQuotePrefix: 'pasillo::edit_quote:',
} as const;

const VALID_DELIVERY_RAILS: ReadonlySet<string> = new Set<BeneficiaryDeliveryRail>([
  'bank_deposit',
  'mobile_wallet',
  'cash_pickup',
]);

export function buildQuickAmountActionId(
  amountCents: number,
  contactId: string,
  currency: 'USD' | 'EUR'
): string {
  return PASILLO_ACTION_IDS.amountPrefix + [currency, amountCents, contactId].join(':');
}

export function buildPaymentContactActionId(contactId: string): string {
  return PASILLO_ACTION_IDS.contactPrefix + contactId;
}

export function buildDeliveryRailActionId(rail: BeneficiaryDeliveryRail): string {
  return `${PASILLO_ACTION_IDS.railPrefix}${rail}`;
}

export function buildConfirmQuoteActionId(quoteId: string): string {
  return `${PASILLO_ACTION_IDS.confirmQuotePrefix}${quoteId.trim()}`;
}

export function buildEditQuoteActionId(quoteId: string): string {
  return `${PASILLO_ACTION_IDS.editQuotePrefix}${quoteId.trim()}`;
}

export type ParsedPasilloAction =
  | { readonly kind: 'balance' }
  | { readonly kind: 'insights' | 'settings' | 'merchant' | 'moneygram' }
  | { readonly kind: 'wallet' }
  | { readonly kind: 'approvals' }
  | { readonly kind: 'send_guide' }
  | { readonly kind: 'fx_guide' }
  | { readonly kind: 'request_money' }
  | { readonly kind: 'referral' }
  | { readonly kind: 'contact_new' }
  | { readonly kind: 'contact_select'; readonly contactId: string }
  | {
      readonly kind: 'quick_amount';
      readonly amountCents: number;
      readonly contactId: string;
      readonly currency: 'USD' | 'EUR';
    }
  | { readonly kind: 'delivery_rail'; readonly rail: BeneficiaryDeliveryRail }
  | { readonly kind: 'confirm_quote'; readonly quoteId: string }
  | { readonly kind: 'edit_quote'; readonly quoteId: string };

export function parsePasilloInteractiveAction(
  actionId: string | undefined
): ParsedPasilloAction | null {
  const trimmed = actionId?.trim();
  if (!trimmed) return null;

  switch (trimmed) {
    case PASILLO_ACTION_IDS.insights:
      return { kind: 'insights' };
    case PASILLO_ACTION_IDS.settings:
      return { kind: 'settings' };
    case PASILLO_ACTION_IDS.merchant:
      return { kind: 'merchant' };
    case PASILLO_ACTION_IDS.moneygram:
      return { kind: 'moneygram' };
    case PASILLO_ACTION_IDS.balance:
      return { kind: 'balance' };
    case PASILLO_ACTION_IDS.wallet:
      return { kind: 'wallet' };
    case PASILLO_ACTION_IDS.approvals:
      return { kind: 'approvals' };
    case PASILLO_ACTION_IDS.sendGuide:
      return { kind: 'send_guide' };
    case PASILLO_ACTION_IDS.fxGuide:
      return { kind: 'fx_guide' };
    case PASILLO_ACTION_IDS.requestMoney:
      return { kind: 'request_money' };
    case PASILLO_ACTION_IDS.referral:
      return { kind: 'referral' };
    case PASILLO_ACTION_IDS.contactNew:
      return { kind: 'contact_new' };
    default:
      break;
  }

  if (trimmed.startsWith('pasillo::beneficiary:')) return { kind: 'contact_new' };
  if (trimmed.startsWith(PASILLO_ACTION_IDS.contactPrefix)) {
    return {
      kind: 'contact_select',
      contactId: trimmed.slice(PASILLO_ACTION_IDS.contactPrefix.length),
    };
  }
  if (trimmed.startsWith(PASILLO_ACTION_IDS.amountPrefix)) {
    const [currency, raw, contactId, ...extras] = trimmed
      .slice(PASILLO_ACTION_IDS.amountPrefix.length)
      .split(':');
    if (
      (currency !== 'USD' && currency !== 'EUR') ||
      !raw ||
      !/^\d+$/.test(raw) ||
      !contactId ||
      !/^[a-f0-9-]{36}$/i.test(contactId) ||
      extras.length
    )
      return { kind: 'contact_new' };
    const cents = Number(raw);
    if (!Number.isSafeInteger(cents) || cents <= 0) return { kind: 'contact_new' };
    return { kind: 'quick_amount', amountCents: cents, currency, contactId };
  }

  if (trimmed.startsWith(PASILLO_ACTION_IDS.railPrefix)) {
    const rail = trimmed.slice(PASILLO_ACTION_IDS.railPrefix.length).trim();
    if (!VALID_DELIVERY_RAILS.has(rail)) return null;
    return { kind: 'delivery_rail', rail: rail as BeneficiaryDeliveryRail };
  }

  if (trimmed.startsWith(PASILLO_ACTION_IDS.confirmQuotePrefix)) {
    const quoteId = trimmed.slice(PASILLO_ACTION_IDS.confirmQuotePrefix.length).trim();
    if (!quoteId) return null;
    return { kind: 'confirm_quote', quoteId };
  }

  if (trimmed.startsWith(PASILLO_ACTION_IDS.editQuotePrefix)) {
    const quoteId = trimmed.slice(PASILLO_ACTION_IDS.editQuotePrefix.length).trim();
    if (!quoteId) return null;
    return { kind: 'edit_quote', quoteId };
  }

  return null;
}

export function buildPasilloActionListMenu(locale?: string): WhatsAppListMenuSpec {
  const menu = getMessages(locale, 'es').whatsapp.menu;
  return {
    header: menu.header,
    body: menu.body,
    footer: menu.footer,
    buttonText: menu.buttonText,
    sections: [
      {
        title: menu.sectionWallet,
        rows: [
          {
            id: PASILLO_ACTION_IDS.balance,
            title: menu.rowBalanceTitle,
            description: menu.rowBalanceDesc,
          },
          {
            id: PASILLO_ACTION_IDS.wallet,
            title: menu.rowWalletTitle,
            description: menu.rowWalletDesc,
          },
          {
            id: PASILLO_ACTION_IDS.insights,
            title: menu.rowInsightsTitle,
            description: menu.rowInsightsDesc,
          },
          {
            id: PASILLO_ACTION_IDS.settings,
            title: menu.rowSettingsTitle,
            description: menu.rowSettingsDesc,
          },
        ],
      },
      {
        title: menu.sectionTransfers,
        rows: [
          {
            id: PASILLO_ACTION_IDS.sendGuide,
            title: menu.rowSendTitle,
            description: menu.rowSendDesc,
          },
          {
            id: PASILLO_ACTION_IDS.requestMoney,
            title: menu.rowRequestTitle,
            description: menu.rowRequestDesc,
          },
          {
            id: PASILLO_ACTION_IDS.merchant,
            title: menu.rowMerchantTitle,
            description: menu.rowMerchantDesc,
          },
          {
            id: PASILLO_ACTION_IDS.moneygram,
            title: menu.rowMoneyGramTitle,
            description: menu.rowMoneyGramDesc,
          },
          {
            id: PASILLO_ACTION_IDS.fxGuide,
            title: menu.rowFxTitle,
            description: menu.rowFxDesc,
          },
          {
            id: PASILLO_ACTION_IDS.approvals,
            title: menu.rowApprovalsTitle,
            description: menu.rowApprovalsDesc,
          },
        ],
      },
    ],
  };
}

export function buildPasilloOtpTemplatePayload(input: {
  readonly to: string;
  readonly code: string;
  readonly language?: string;
}) {
  const language = resolveLanguageCode(input.language, 'es');
  return {
    messaging_product: 'whatsapp' as const,
    recipient_type: 'individual' as const,
    to: input.to,
    type: 'template' as const,
    template: {
      name: 'pasillo_auth_otp_v1',
      language: { code: language },
      components: [
        { type: 'body' as const, parameters: [{ type: 'text' as const, text: input.code }] },
        {
          type: 'button' as const,
          sub_type: 'url' as const,
          index: 0,
          parameters: [{ type: 'text' as const, text: input.code }],
        },
      ],
    },
  } satisfies WhatsAppTemplatePayload;
}

export function buildPasilloTransferSettledTemplatePayload(input: {
  readonly templateName: string;
  readonly to: string;
  readonly recipientName: string;
  readonly amountDisplay: string;
  readonly referenceCode: string;
  readonly txHashOrPath?: string;
  readonly language?: string;
}): WhatsAppTemplatePayload {
  const language = resolveLanguageCode(input.language, 'es');
  const components: WhatsAppTemplateComponent[] = [
    {
      type: 'body',
      parameters: [
        { type: 'text', text: input.recipientName },
        { type: 'text', text: input.amountDisplay },
        { type: 'text', text: input.referenceCode },
      ],
    },
  ];
  const buttonSuffix = input.txHashOrPath?.trim();
  if (buttonSuffix) {
    components.push({
      type: 'button',
      sub_type: 'url',
      index: 0,
      parameters: [{ type: 'text', text: buttonSuffix }],
    });
  }
  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: input.to,
    type: 'template',
    template: {
      name: input.templateName,
      language: { code: language },
      components,
    },
  };
}

export function buildPasilloFxCompletedTemplatePayload(input: {
  readonly to: string;
  readonly fromAmountDisplay: string;
  readonly toAmountDisplay: string;
  readonly rateSummary: string;
  readonly language?: string;
}): WhatsAppTemplatePayload {
  const language = resolveLanguageCode(input.language, 'es');
  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: input.to,
    type: 'template',
    template: {
      name: 'pasillo_fx_completed_v1',
      language: { code: language },
      components: [
        {
          type: 'body',
          parameters: [
            { type: 'text', text: input.fromAmountDisplay },
            { type: 'text', text: input.toAmountDisplay },
            { type: 'text', text: input.rateSummary },
          ],
        },
      ],
    },
  };
}

export function buildPasilloApprovalNeededTemplatePayload(input: {
  readonly to: string;
  readonly actionSummary: string;
  readonly amountDisplay: string;
  readonly approvalPathSuffix?: string;
  readonly language?: string;
}): WhatsAppTemplatePayload {
  const language = resolveLanguageCode(input.language, 'es');
  const components: WhatsAppTemplateComponent[] = [
    {
      type: 'body',
      parameters: [
        { type: 'text', text: input.actionSummary },
        { type: 'text', text: input.amountDisplay },
      ],
    },
  ];
  const buttonSuffix = input.approvalPathSuffix?.trim();
  if (buttonSuffix) {
    components.push({
      type: 'button',
      sub_type: 'url',
      index: 0,
      parameters: [{ type: 'text', text: buttonSuffix }],
    });
  }
  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: input.to,
    type: 'template',
    template: {
      name: 'pasillo_approval_needed_v1',
      language: { code: language },
      components,
    },
  };
}

export function buildPasilloKycStatusTemplatePayload(input: {
  readonly to: string;
  readonly customerName: string;
  readonly statusSummary: string;
  readonly language?: string;
}): WhatsAppTemplatePayload {
  const language = resolveLanguageCode(input.language, 'es');
  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: input.to,
    type: 'template',
    template: {
      name: 'pasillo_kyc_status_v1',
      language: { code: language },
      components: [
        {
          type: 'body',
          parameters: [
            { type: 'text', text: input.customerName },
            { type: 'text', text: input.statusSummary },
          ],
        },
      ],
    },
  };
}

export function buildPasilloFlowInteractivePayload(
  input: BuildPasilloFlowInteractivePayloadInput
): WhatsAppFlowInteractivePayload {
  const to = input.to.trim();
  if (!to) {
    throw new Error('Recipient "to" must be non-empty for WhatsApp Flow payloads.');
  }
  const flowId = input.flowId.trim();
  if (!flowId) {
    throw new Error(`WhatsApp Flow "${input.flowKey}" requires a non-empty flowId.`);
  }
  const flowToken = input.flowToken.trim();
  if (!flowToken) {
    throw new Error(`WhatsApp Flow "${input.flowKey}" requires a non-empty flowToken.`);
  }

  const spec = PASILLO_WHATSAPP_FLOWS.find((item) => item.key === input.flowKey);
  if (!spec) {
    throw new Error(`Unknown Pasillo WhatsApp Flow key: "${input.flowKey}".`);
  }

  const lang = resolveLanguageCode(input.locale, 'es');
  const headerText = spec.header[lang].slice(0, WHATSAPP_META_LIMITS.maxHeaderChars);
  const bodyText = spec.body[lang].slice(0, WHATSAPP_META_LIMITS.maxBodyChars);
  const footerText = spec.footer[lang].slice(0, WHATSAPP_META_LIMITS.maxFooterChars);
  const ctaText = spec.ctaLabel[lang].slice(0, WHATSAPP_META_LIMITS.maxFlowCtaChars);

  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'interactive',
    interactive: {
      type: 'flow',
      ...(headerText ? { header: { type: 'text', text: headerText } } : {}),
      body: { text: bodyText },
      ...(footerText ? { footer: { text: footerText } } : {}),
      action: {
        name: 'flow',
        parameters: {
          flow_message_version: '3',
          flow_token: flowToken,
          flow_id: flowId,
          flow_cta: ctaText,
          flow_action: 'navigate',
          ...(input.mode ? { mode: input.mode } : {}),
          flow_action_payload: {
            screen: spec.entryScreenId,
            ...(input.initialScreenData ? { data: input.initialScreenData } : {}),
          },
        },
      },
    },
  };
}

export function validatePasilloWhatsAppCatalog(): readonly string[] {
  const errors: string[] = [];

  for (const locale of SUPPORTED_LANGUAGE_CODES) {
    const whatsapp = getMessages(locale).whatsapp;
    if (whatsapp.ctaFooter.length > WHATSAPP_META_LIMITS.maxFooterChars) {
      errors.push(`whatsapp.${locale}.ctaFooter exceeds ${WHATSAPP_META_LIMITS.maxFooterChars}`);
    }
    const buttonLabels: ReadonlyArray<readonly [string, string]> = [
      ['onboardingActionLabel', whatsapp.onboardingActionLabel],
      ['remittance.reviewAction', whatsapp.remittance.reviewAction],
      ['remittance.viewReceiptAction', whatsapp.remittance.viewReceiptAction],
      ['approvalCards.confirmButton', whatsapp.approvalCards.confirmButton],
      ['otp.myWorkspacesAction', whatsapp.otp.myWorkspacesAction],
      ['otp.approvalReviewAction', whatsapp.otp.approvalReviewAction],
    ];
    for (const [labelKey, labelValue] of buttonLabels) {
      if (labelValue.length > WHATSAPP_META_LIMITS.maxButtonLabelChars) {
        errors.push(
          `whatsapp.${locale}.${labelKey} exceeds ${WHATSAPP_META_LIMITS.maxButtonLabelChars}`
        );
      }
    }

    const menu = buildPasilloActionListMenu(locale);
    if (menu.header && menu.header.length > WHATSAPP_META_LIMITS.maxHeaderChars) {
      errors.push(`menu.${locale}.header exceeds ${WHATSAPP_META_LIMITS.maxHeaderChars}`);
    }
    if (menu.body.length > WHATSAPP_META_LIMITS.maxBodyChars) {
      errors.push(`menu.${locale}.body exceeds ${WHATSAPP_META_LIMITS.maxBodyChars}`);
    }
    if (menu.footer && menu.footer.length > WHATSAPP_META_LIMITS.maxFooterChars) {
      errors.push(`menu.${locale}.footer exceeds ${WHATSAPP_META_LIMITS.maxFooterChars}`);
    }
    if (menu.buttonText.length > WHATSAPP_META_LIMITS.maxButtonLabelChars) {
      errors.push(`menu.${locale}.buttonText exceeds ${WHATSAPP_META_LIMITS.maxButtonLabelChars}`);
    }
    if (menu.sections.length > WHATSAPP_META_LIMITS.maxListSections) {
      errors.push(`menu.${locale}.sections exceeds ${WHATSAPP_META_LIMITS.maxListSections}`);
    }
    let totalRows = 0;
    const seenIds = new Set<string>();
    for (const section of menu.sections) {
      if (section.title.length > WHATSAPP_META_LIMITS.maxListSectionTitleChars) {
        errors.push(`menu.${locale}.section "${section.title}" title too long`);
      }
      for (const row of section.rows) {
        totalRows += 1;
        if (seenIds.has(row.id)) {
          errors.push(`menu.${locale} duplicate row id "${row.id}"`);
        }
        seenIds.add(row.id);
        if (row.id.length > WHATSAPP_META_LIMITS.maxListRowIdChars) {
          errors.push(`menu.${locale}.row "${row.id}" id too long`);
        }
        if (row.title.length > WHATSAPP_META_LIMITS.maxListRowTitleChars) {
          errors.push(`menu.${locale}.row "${row.title}" title too long`);
        }
        if (
          row.description &&
          row.description.length > WHATSAPP_META_LIMITS.maxListRowDescriptionChars
        ) {
          errors.push(`menu.${locale}.row "${row.id}" description too long`);
        }
      }
    }
    if (totalRows > WHATSAPP_META_LIMITS.maxListRowsTotal) {
      errors.push(
        `menu.${locale} total rows ${totalRows} exceeds ${WHATSAPP_META_LIMITS.maxListRowsTotal}`
      );
    }

    const felix = getFelixInteractiveCopy(locale);
    const felixButtons: ReadonlyArray<readonly [string, string]> = [
      ['felix.welcomeSendButton', felix.welcomeSendButton],
      ['felix.welcomeRequestButton', felix.welcomeRequestButton],
      ['felix.welcomeReferralButton', felix.welcomeReferralButton],
      ['felix.beneficiariesButton', felix.beneficiariesButton],
      ['felix.railBankButton', felix.railBankButton],
      ['felix.railWalletButton', felix.railWalletButton],
      ['felix.railCashButton', felix.railCashButton],
      ['felix.confirmYesButton', felix.confirmYesButton],
      ['felix.confirmEditButton', felix.confirmEditButton],
      ['felix.editQuoteOtherRecipientButton', felix.editQuoteOtherRecipientButton],
    ];
    for (const [labelKey, labelValue] of felixButtons) {
      if (labelValue.length > WHATSAPP_META_LIMITS.maxButtonLabelChars) {
        errors.push(
          `whatsapp.${locale}.${labelKey} exceeds ${WHATSAPP_META_LIMITS.maxButtonLabelChars}`
        );
      }
    }
    const felixHeadersAndFooters: ReadonlyArray<readonly [string, string]> = [
      ['felix.welcomeTitle', felix.welcomeTitle],
      ['felix.welcomeFooter', felix.welcomeFooter],
      ['felix.quickAmountTitle', felix.quickAmountTitle],
      ['felix.quickAmountFooter', felix.quickAmountFooter],
      ['felix.beneficiariesHeader', felix.beneficiariesHeader],
      ['felix.beneficiariesFooter', felix.beneficiariesFooter],
      ['felix.railTitle', felix.railTitle],
      ['felix.railFooter', felix.railFooter],
      ['felix.confirmTitle', felix.confirmTitle],
      ['felix.confirmFooter', felix.confirmFooter],
      ['felix.editQuoteTitle', felix.editQuoteTitle],
      ['felix.editQuoteFooter', felix.editQuoteFooter],
    ];
    for (const [key, value] of felixHeadersAndFooters) {
      if (value.length > WHATSAPP_META_LIMITS.maxHeaderChars) {
        errors.push(`whatsapp.${locale}.${key} exceeds ${WHATSAPP_META_LIMITS.maxHeaderChars}`);
      }
    }
    if (felix.beneficiariesSectionTitle.length > WHATSAPP_META_LIMITS.maxListSectionTitleChars) {
      errors.push(`whatsapp.${locale}.felix.beneficiariesSectionTitle too long`);
    }
    if (felix.beneficiariesNewTitle.length > WHATSAPP_META_LIMITS.maxListRowTitleChars) {
      errors.push(`whatsapp.${locale}.felix.beneficiariesNewTitle too long`);
    }
    if (felix.beneficiariesNewDesc.length > WHATSAPP_META_LIMITS.maxListRowDescriptionChars) {
      errors.push(`whatsapp.${locale}.felix.beneficiariesNewDesc too long`);
    }
  }

  for (const flow of PASILLO_WHATSAPP_FLOWS) {
    for (const locale of SUPPORTED_LANGUAGE_CODES) {
      if (flow.header[locale].length > WHATSAPP_META_LIMITS.maxHeaderChars) {
        errors.push(`flow.${flow.key}.${locale}.header too long`);
      }
      if (flow.body[locale].length > WHATSAPP_META_LIMITS.maxBodyChars) {
        errors.push(`flow.${flow.key}.${locale}.body too long`);
      }
      if (flow.footer[locale].length > WHATSAPP_META_LIMITS.maxFooterChars) {
        errors.push(`flow.${flow.key}.${locale}.footer too long`);
      }
      if (flow.ctaLabel[locale].length > WHATSAPP_META_LIMITS.maxFlowCtaChars) {
        errors.push(`flow.${flow.key}.${locale}.ctaLabel too long`);
      }
    }
    const screenIds = new Set(flow.screens.map((s) => s.id));
    if (!screenIds.has(flow.entryScreenId)) {
      errors.push(`flow.${flow.key} missing entry screen ${flow.entryScreenId}`);
    }
    if (!flow.screens.some((s) => s.terminal)) {
      errors.push(`flow.${flow.key} has no terminal screen`);
    }
    for (const screen of flow.screens) {
      if (screen.ctaLabel.length > WHATSAPP_META_LIMITS.maxFlowCtaChars) {
        errors.push(`flow.${flow.key}.${screen.id}.ctaLabel too long`);
      }
      if (!screen.terminal && (!screen.nextScreenId || !screenIds.has(screen.nextScreenId))) {
        errors.push(`flow.${flow.key}.${screen.id} invalid nextScreenId`);
      }
    }
  }

  for (const tmpl of PASILLO_WHATSAPP_TEMPLATES) {
    if (!/^[a-z0-9_]+$/.test(tmpl.name)) {
      errors.push(`template "${tmpl.name}" invalid Meta template name`);
    }
    if (tmpl.bodyParamCount < 0) {
      errors.push(`template "${tmpl.name}" negative bodyParamCount`);
    }
  }

  return errors;
}
