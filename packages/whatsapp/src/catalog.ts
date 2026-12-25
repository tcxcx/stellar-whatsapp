import {
  getMessages,
  resolveLanguageCode,
  SUPPORTED_LANGUAGE_CODES,
  type SupportedLanguageCode,
} from '@stellar-whatsapp/i18n';

export type PasilloLocale = SupportedLanguageCode;

export type PasilloFlowKey = 'pasillo_send_money_v1' | 'pasillo_fx_convert_v1';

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
  readonly urlButtonBase?: string;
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
  readonly version: '7.0';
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
  const copy = key === 'pasillo_send_money_v1' ? whatsapp.flowSend : whatsapp.flowFx;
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
    urlButtonBase: 'https://stellar.expert/explorer/testnet/tx/',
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
    urlButtonBase: 'https://stellar-whatsapp-approval.tomas-cordero-esp.workers.dev/approve/',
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
    key: 'pasillo_send_money_v1',
    version: '7.0',
    header: buildFlowLocaleRecord('flowSend', 'header'),
    body: buildFlowLocaleRecord('flowSend', 'body'),
    footer: buildFlowLocaleRecord('flowSend', 'footer'),
    ctaLabel: buildFlowLocaleRecord('flowSend', 'ctaLabel'),
    entryScreenId: 'RECIPIENT',
    screens: [
      {
        id: 'RECIPIENT',
        title: 'Destinatario (1/3)',
        terminal: false,
        nextScreenId: 'AMOUNT',
        ctaLabel: 'Continuar',
        fieldNames: ['recipient_name', 'bank_or_rail', 'destination_city'],
      },
      {
        id: 'AMOUNT',
        title: 'Monto (2/3)',
        terminal: false,
        nextScreenId: 'CONFIRM',
        ctaLabel: 'Revisar',
        fieldNames: ['amount', 'currency'],
      },
      {
        id: 'CONFIRM',
        title: 'Confirmar (3/3)',
        terminal: true,
        ctaLabel: 'Preparar envío',
        fieldNames: ['memo'],
      },
    ],
  },
  {
    key: 'pasillo_fx_convert_v1',
    version: '7.0',
    header: buildFlowLocaleRecord('flowFx', 'header'),
    body: buildFlowLocaleRecord('flowFx', 'body'),
    footer: buildFlowLocaleRecord('flowFx', 'footer'),
    ctaLabel: buildFlowLocaleRecord('flowFx', 'ctaLabel'),
    entryScreenId: 'CONVERSION',
    screens: [
      {
        id: 'CONVERSION',
        title: 'Cambio (1/2)',
        terminal: false,
        nextScreenId: 'CONFIRM',
        ctaLabel: 'Revisar',
        fieldNames: ['from_currency', 'to_currency', 'amount'],
      },
      {
        id: 'CONFIRM',
        title: 'Confirmar (2/2)',
        terminal: true,
        ctaLabel: 'Preparar cambio',
        fieldNames: [],
      },
    ],
  },
] as const;

export const PASILLO_ACTION_IDS = {
  balance: 'pasillo::balance',
  wallet: 'pasillo::wallet',
  sendGuide: 'pasillo::send_guide',
  fxGuide: 'pasillo::fx_guide',
  approvals: 'pasillo::approvals',
} as const;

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
