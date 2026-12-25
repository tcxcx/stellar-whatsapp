export type PasilloLocale = 'es' | 'en';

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
  readonly key: 'pasillo_send_money_v1' | 'pasillo_fx_convert_v1';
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

export const PASILLO_WHATSAPP_TEMPLATES: readonly PasilloTemplateSpec[] = [
  {
    name: 'pasillo_transfer_settled_v1',
    category: 'UTILITY',
    languages: ['es', 'en'],
    libraryTemplateName: 'payment_confirmation_3',
    purpose: 'Async settlement receipt when transfer completes outside the 24-hour free window.',
    bodyParamCount: 3,
    urlButtonBase: 'https://stellar.expert/explorer/testnet/tx/',
  },
  {
    name: 'pasillo_fx_completed_v1',
    category: 'UTILITY',
    languages: ['es', 'en'],
    libraryTemplateName: 'payment_confirmation_3',
    purpose: 'Async multicurrency Stellar -> Arc conversion receipt outside the 24-hour window.',
    bodyParamCount: 3,
  },
  {
    name: 'pasillo_approval_needed_v1',
    category: 'UTILITY',
    languages: ['es', 'en'],
    purpose: 'Notify customer that a staged transfer or conversion awaits Face ID confirmation.',
    bodyParamCount: 2,
    urlButtonBase: 'https://stellar-whatsapp-approval.tomas-cordero-esp.workers.dev/approve/',
  },
  {
    name: 'pasillo_kyc_status_v1',
    category: 'UTILITY',
    languages: ['es', 'en'],
    libraryTemplateName: 'account_creation_confirmation_3',
    purpose: 'Push Didit identity verification status updates back to WhatsApp.',
    bodyParamCount: 2,
  },
  {
    name: 'pasillo_auth_otp_v1',
    category: 'AUTHENTICATION',
    languages: ['es', 'en'],
    purpose: 'One-tap COPY_CODE verification code for linking or recovery.',
    bodyParamCount: 1,
    hasCopyCodeButton: true,
  },
] as const;

export const PASILLO_WHATSAPP_FLOWS: readonly PasilloFlowSpec[] = [
  {
    key: 'pasillo_send_money_v1',
    version: '7.0',
    header: { es: 'Enviar dinero', en: 'Send money' },
    body: {
      es: 'Completa destinatario, monto y banco o cuenta en 3 pasos. Nada se envía sin tu Face ID.',
      en: 'Enter recipient, amount, and bank or account in 3 steps. Nothing moves without Face ID.',
    },
    footer: {
      es: 'Pasillo · Protección biométrica',
      en: 'Pasillo · Biometric protection',
    },
    ctaLabel: { es: 'Enviar dinero', en: 'Send money' },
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
    header: { es: 'Cambiar divisa', en: 'Convert currency' },
    body: {
      es: 'Elige monedas y monto para cotizar y confirmar tu cambio con huella o Face ID.',
      en: 'Pick currencies and amount to quote and confirm your conversion with Face ID.',
    },
    footer: {
      es: 'Pasillo · Multimoneda sin gas',
      en: 'Pasillo · Gasless multicurrency',
    },
    ctaLabel: { es: 'Cambiar divisa', en: 'Convert' },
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

export function buildPasilloActionListMenu(locale: PasilloLocale): WhatsAppListMenuSpec {
  if (locale === 'en') {
    return {
      header: 'Pasillo Menu',
      body: 'Choose a quick action for your multicurrency wallet. Every transfer or conversion requires Face ID or Touch ID.',
      footer: 'Pasillo · Biometric self-custody',
      buttonText: 'Open menu',
      sections: [
        {
          title: 'My Wallet',
          rows: [
            {
              id: PASILLO_ACTION_IDS.balance,
              title: 'Check balance',
              description: 'View live USD, EUR, and multicurrency balances',
            },
            {
              id: PASILLO_ACTION_IDS.wallet,
              title: 'Deposit addresses',
              description: 'Get copyable Stellar and Arc deposit addresses',
            },
          ],
        },
        {
          title: 'Transfers & FX',
          rows: [
            {
              id: PASILLO_ACTION_IDS.sendGuide,
              title: 'Send money',
              description: 'Send to Ecuador banks or any Stellar address',
            },
            {
              id: PASILLO_ACTION_IDS.fxGuide,
              title: 'Convert currency',
              description: 'Swap USD to EUR, MXN, or BRL instantly',
            },
            {
              id: PASILLO_ACTION_IDS.approvals,
              title: 'Pending approvals',
              description: 'Review staged transfers awaiting Face ID',
            },
          ],
        },
      ],
    };
  }

  return {
    header: 'Menú Pasillo',
    body: 'Elige una acción rápida para tu cuenta multimoneda. Ningún envío ni cambio se ejecuta sin tu huella o Face ID.',
    footer: 'Pasillo · Nada se mueve sin Face ID',
    buttonText: 'Ver acciones',
    sections: [
      {
        title: 'Mi cuenta',
        rows: [
          {
            id: PASILLO_ACTION_IDS.balance,
            title: 'Ver saldo',
            description: 'Consulta tus saldos en USD, EUR y más divisas',
          },
          {
            id: PASILLO_ACTION_IDS.wallet,
            title: 'Direcciones / Depositar',
            description: 'Obtén tus direcciones Stellar y Arc listas para copiar',
          },
        ],
      },
      {
        title: 'Envíos y divisas',
        rows: [
          {
            id: PASILLO_ACTION_IDS.sendGuide,
            title: 'Enviar dinero',
            description: 'Envía a bancos en Ecuador o direcciones Stellar',
          },
          {
            id: PASILLO_ACTION_IDS.fxGuide,
            title: 'Cambiar divisa',
            description: 'Cambia USD a EUR, MXN o BRL al instante',
          },
          {
            id: PASILLO_ACTION_IDS.approvals,
            title: 'Aprobaciones pendientes',
            description: 'Revisa operaciones esperando confirmación biométrica',
          },
        ],
      },
    ],
  };
}

export function buildPasilloOtpTemplatePayload(input: {
  readonly to: string;
  readonly code: string;
  readonly language?: PasilloLocale;
}) {
  const language = input.language ?? 'es';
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

  for (const locale of ['es', 'en'] as const) {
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
    for (const locale of ['es', 'en'] as const) {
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
