import type { PaymentContactChoice, RecentTransferAmount } from '@stellar-whatsapp/intelligence';
import type { BeneficiaryDeliveryRail } from '@stellar-whatsapp/db';
import {
  formatTemplate,
  getMessages,
  isolateLtr,
  resolveLanguageCode,
} from '@stellar-whatsapp/i18n';
import {
  buildPaymentContactActionId,
  buildConfirmQuoteActionId,
  buildDeliveryRailActionId,
  buildEditQuoteActionId,
  buildQuickAmountActionId,
  getFelixInteractiveCopy,
  PASILLO_ACTION_IDS,
  WHATSAPP_META_LIMITS,
  type WhatsAppListMenuRow,
  type WhatsAppListMenuSpec,
} from './catalog';
import { waBold } from './formatting';
import { type CustomerFiatCurrency, formatFiatMinorUnits } from './money';
import type { ChannelAction, ChannelCard, ChannelCardField } from './types';

export interface CustomerRemittancePreview {
  readonly locale?: string;
  readonly quoteId?: string;
  readonly recipientName: string;
  readonly destinationCountry: string;
  readonly bankName?: string;
  readonly deliveryRailLabel?: string;
  readonly exchangeRateLine?: string;
  readonly etaMinutes?: number;
  readonly sendAmountMinor: bigint | number;
  readonly sendCurrency: CustomerFiatCurrency;
  readonly feeAmountMinor: bigint | number;
  readonly feeCurrency: CustomerFiatCurrency;
  readonly receiveAmountMinor: bigint | number;
  readonly receiveCurrency: CustomerFiatCurrency;
  readonly approvalUrl?: string;
  readonly interactiveConfirm?: boolean;
  readonly expiresInMinutes?: number;
}

export interface CustomerRemittanceConfirmSummary {
  readonly locale?: string;
  readonly quoteId: string;
  readonly recipientName: string;
  readonly destinationCountry: string;
  readonly bankName?: string;
  readonly deliveryRailLabel?: string;
  readonly exchangeRateLine?: string;
  readonly etaMinutes?: number;
  readonly sendAmountMinor: bigint | number;
  readonly sendCurrency: CustomerFiatCurrency;
  readonly feeAmountMinor: bigint | number;
  readonly feeCurrency: CustomerFiatCurrency;
  readonly receiveAmountMinor: bigint | number;
  readonly receiveCurrency: CustomerFiatCurrency;
}

export interface CustomerSettlementReceipt {
  readonly locale?: string;
  readonly recipientName: string;
  readonly bankName: string;
  readonly receiveAmountMinor: bigint | number;
  readonly receiveCurrency: CustomerFiatCurrency;
  readonly referenceCode: string;
  readonly receiptUrl: string;
  readonly stage: 'processing_bank_deposit' | 'deposited';
}

export interface WelcomeMenuCardInput {
  readonly locale?: string;
  readonly liveRateLine?: string;
}

export interface QuickAmountButtonsCardInput {
  readonly locale?: string;
  readonly liveRateLine?: string;
  readonly contact: PaymentContactChoice;
  readonly amounts: readonly RecentTransferAmount[];
}

export interface PaymentContactsListMenuInput {
  readonly locale?: string;
  readonly contacts: readonly PaymentContactChoice[];
}

export interface DeliveryRailButtonsCardInput {
  readonly locale?: string;
  readonly recipientName: string;
}

export interface SettlementReceiptCaptionInput {
  readonly locale?: string;
  readonly recipientName: string;
  readonly referenceCode: string;
  readonly etaMinutes?: number;
  readonly referralCode?: string;
  readonly receiveAmountFormatted?: string;
  readonly bankName?: string;
}

export interface EditQuoteCardInput {
  readonly locale?: string;
  readonly quoteId: string;
}

const CRYPTO_JARGON_RE =
  /\b(usdc|eurc|xlm|soroban|evm|gas|wei|gwei|cctp|passkey_hash|0x[a-f0-9]{16,}|G[A-Z2-7]{55}|C[A-Z2-7]{55})\b/i;

export function assertFiatCustomerCopy(text: string): void {
  if (CRYPTO_JARGON_RE.test(text)) {
    throw new Error('Customer-facing WhatsApp copy leaked blockchain jargon or raw address');
  }
}

function truncateClean(value: string, maxChars: number): string {
  const cleaned = value.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

export function formatDeliveryRailLabel(rail: BeneficiaryDeliveryRail, locale?: string): string {
  const felix = getFelixInteractiveCopy(locale);
  switch (rail) {
    case 'bank_deposit':
      return felix.railBankButton;
    case 'mobile_wallet':
      return felix.railWalletButton;
    case 'cash_pickup':
      return felix.railCashButton;
  }
}

export function buildWelcomeMenuCard(input: WelcomeMenuCardInput = {}): ChannelCard {
  const rawLocale = input.locale ?? 'es';
  const lang = resolveLanguageCode(rawLocale, 'es');
  const felix = getFelixInteractiveCopy(lang);
  const liveRateLine = input.liveRateLine?.trim();
  const body = liveRateLine ? `${waBold(liveRateLine)}\n\n${felix.welcomeBody}` : felix.welcomeBody;

  assertFiatCustomerCopy(body);

  return {
    title: felix.welcomeTitle,
    body,
    footer: felix.welcomeFooter,
    locale: lang,
    severity: 'info',
    actions: [
      { kind: 'reply', id: PASILLO_ACTION_IDS.sendGuide, label: felix.welcomeSendButton },
      { kind: 'reply', id: PASILLO_ACTION_IDS.requestMoney, label: felix.welcomeRequestButton },
      { kind: 'reply', id: PASILLO_ACTION_IDS.referral, label: felix.welcomeReferralButton },
    ],
  };
}

export function buildQuickAmountButtonsCard(input: QuickAmountButtonsCardInput): ChannelCard {
  const rawLocale = input.locale ?? 'es';
  const lang = resolveLanguageCode(rawLocale, 'es');
  const felix = getFelixInteractiveCopy(lang);
  const lines: string[] = [];
  const corridor = paymentContactLabel(input.contact);
  const liveRate = input.liveRateLine?.trim();
  if (corridor) lines.push(waBold(corridor));
  if (liveRate) lines.push(waBold(liveRate));
  const actions = input.amounts.slice(0, 3).flatMap(({ amountCents, currency }) => {
    const label = formatFiatMinorUnits(amountCents, currency, lang, 'code');
    return label.length > WHATSAPP_META_LIMITS.maxButtonLabelChars
      ? []
      : [
          {
            kind: 'reply' as const,
            id: buildQuickAmountActionId(amountCents, input.contact.contactId, currency),
            label,
          },
        ];
  });
  lines.push(actions.length ? felix.quickAmountHistory : felix.quickAmountBody);

  const body = lines.join('\n\n');
  assertFiatCustomerCopy(body);

  return {
    title: felix.quickAmountTitle,
    body,
    footer: felix.quickAmountFooter,
    locale: lang,
    severity: 'info',
    actions,
  };
}

function contactTitle(contact: PaymentContactChoice) {
  const name = contact.name.replace(/[*_\x60~\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim();
  return truncateClean(
    name && !CRYPTO_JARGON_RE.test(name) ? name : 'WhatsApp',
    WHATSAPP_META_LIMITS.maxListRowTitleChars
  );
}

function paymentContactLabel(contact: PaymentContactChoice) {
  return contactTitle(contact) + ' \u00B7 WhatsApp \u2022\u2022\u2022\u2022 ' + contact.last4;
}

export function buildPaymentContactsListMenu(
  input: PaymentContactsListMenuInput
): WhatsAppListMenuSpec {
  const rawLocale = input.locale ?? 'es';
  const lang = resolveLanguageCode(rawLocale, 'es');
  const felix = getFelixInteractiveCopy(lang);
  const maxSavedRows = WHATSAPP_META_LIMITS.maxListRowsTotal - 1;

  const rows: WhatsAppListMenuRow[] = [
    {
      id: PASILLO_ACTION_IDS.contactNew,
      title: truncateClean(felix.beneficiariesNewTitle, WHATSAPP_META_LIMITS.maxListRowTitleChars),
      description: truncateClean(
        felix.beneficiariesNewDesc,
        WHATSAPP_META_LIMITS.maxListRowDescriptionChars
      ),
    },
  ];

  for (const contact of input.contacts.slice(0, maxSavedRows)) {
    rows.push({
      id: buildPaymentContactActionId(contact.contactId),
      title: contactTitle(contact),
      description: 'WhatsApp •••• ' + contact.last4,
    });
  }

  return {
    header: felix.beneficiariesHeader,
    body: felix.beneficiariesBody,
    footer: felix.beneficiariesFooter,
    buttonText: felix.beneficiariesButton,
    sections: [
      {
        title: felix.beneficiariesSectionTitle,
        rows,
      },
    ],
  };
}

export function buildDeliveryRailButtonsCard(input: DeliveryRailButtonsCardInput): ChannelCard {
  const rawLocale = input.locale ?? 'es';
  const lang = resolveLanguageCode(rawLocale, 'es');
  const felix = getFelixInteractiveCopy(lang);
  const body = formatTemplate(felix.railBodyTemplate, {
    recipientName: waBold(input.recipientName.trim() || 'destinatario'),
  });
  assertFiatCustomerCopy(body);

  return {
    title: felix.railTitle,
    body,
    footer: felix.railFooter,
    locale: lang,
    severity: 'info',
    actions: [
      {
        kind: 'reply',
        id: buildDeliveryRailActionId('bank_deposit'),
        label: felix.railBankButton,
      },
      {
        kind: 'reply',
        id: buildDeliveryRailActionId('mobile_wallet'),
        label: felix.railWalletButton,
      },
      {
        kind: 'reply',
        id: buildDeliveryRailActionId('cash_pickup'),
        label: felix.railCashButton,
      },
    ],
  };
}

export function buildEditQuoteCard(input: EditQuoteCardInput): ChannelCard {
  const rawLocale = input.locale ?? 'es';
  const lang = resolveLanguageCode(rawLocale, 'es');
  const felix = getFelixInteractiveCopy(lang);
  const body = formatTemplate(felix.editQuoteBodyTemplate, {
    quoteId: input.quoteId.trim(),
  });
  assertFiatCustomerCopy(body);

  return {
    title: felix.editQuoteTitle,
    body,
    footer: felix.editQuoteFooter,
    locale: lang,
    severity: 'info',
    actions: [
      {
        kind: 'reply',
        id: PASILLO_ACTION_IDS.contactNew,
        label: felix.editQuoteOtherRecipientButton,
      },
    ],
  };
}

export function buildRemittanceConfirmSummaryCard(
  input: CustomerRemittanceConfirmSummary
): ChannelCard {
  const rawLocale = input.locale ?? 'es';
  const lang = resolveLanguageCode(rawLocale, 'es');
  const copy = getMessages(rawLocale, 'es').whatsapp.remittance;
  const felix = getFelixInteractiveCopy(lang);
  const sendFormatted = isolateLtr(
    formatFiatMinorUnits(input.sendAmountMinor, input.sendCurrency, rawLocale),
    rawLocale
  );
  const feeFormatted = isolateLtr(
    formatFiatMinorUnits(input.feeAmountMinor, input.feeCurrency, rawLocale),
    rawLocale
  );
  const receiveFormatted = isolateLtr(
    formatFiatMinorUnits(input.receiveAmountMinor, input.receiveCurrency, rawLocale),
    rawLocale
  );
  const destinationLabel = input.bankName
    ? `${input.bankName} (${input.destinationCountry})`
    : input.destinationCountry;

  const body = formatTemplate(felix.confirmBodyTemplate, {
    recipientName: waBold(input.recipientName),
    destination: waBold(destinationLabel),
  });
  assertFiatCustomerCopy(body);

  const fields: ChannelCardField[] = [
    { label: copy.fieldYouSend, value: sendFormatted },
    { label: copy.fieldEstimatedFee, value: feeFormatted },
    {
      label: formatTemplate(copy.fieldRecipientReceives, {
        recipientName: input.recipientName,
      }),
      value: receiveFormatted,
    },
    { label: copy.fieldDestination, value: destinationLabel },
  ];

  if (input.exchangeRateLine?.trim()) {
    assertFiatCustomerCopy(input.exchangeRateLine);
    fields.push({
      label: felix.confirmRateFieldLabel,
      value: isolateLtr(input.exchangeRateLine.trim(), rawLocale),
    });
  }
  if (input.deliveryRailLabel?.trim()) {
    assertFiatCustomerCopy(input.deliveryRailLabel);
    fields.push({
      label: felix.confirmRailFieldLabel,
      value: input.deliveryRailLabel.trim(),
    });
  }
  if (
    typeof input.etaMinutes === 'number' &&
    Number.isFinite(input.etaMinutes) &&
    input.etaMinutes > 0
  ) {
    fields.push({
      label: felix.confirmEtaFieldLabel,
      value: `~${Math.round(input.etaMinutes)} min`,
    });
  }

  return {
    title: felix.confirmTitle,
    body,
    footer: felix.confirmFooter,
    locale: lang,
    severity: 'warning',
    fields,
    actions: [
      {
        kind: 'reply',
        id: buildConfirmQuoteActionId(input.quoteId),
        label: felix.confirmYesButton,
      },
      {
        kind: 'reply',
        id: buildEditQuoteActionId(input.quoteId),
        label: felix.confirmEditButton,
      },
    ],
  };
}

export function buildRemittanceQuoteCard(preview: CustomerRemittancePreview): ChannelCard {
  const rawLocale = preview.locale ?? 'es';
  const lang = resolveLanguageCode(rawLocale, 'es');
  const copy = getMessages(rawLocale, 'es').whatsapp.remittance;
  const felix = getFelixInteractiveCopy(lang);
  const sendFormatted = isolateLtr(
    formatFiatMinorUnits(preview.sendAmountMinor, preview.sendCurrency, rawLocale),
    rawLocale
  );
  const feeFormatted = isolateLtr(
    formatFiatMinorUnits(preview.feeAmountMinor, preview.feeCurrency, rawLocale),
    rawLocale
  );
  const receiveFormatted = isolateLtr(
    formatFiatMinorUnits(preview.receiveAmountMinor, preview.receiveCurrency, rawLocale),
    rawLocale
  );
  const expires = preview.expiresInMinutes ?? 5;

  const destinationLabel = preview.bankName
    ? `${preview.bankName} (${preview.destinationCountry})`
    : preview.destinationCountry;

  const body = formatTemplate(copy.reviewBody, {
    recipientName: waBold(preview.recipientName),
    destination: waBold(destinationLabel),
    expires: waBold(String(expires)),
  });

  assertFiatCustomerCopy(body);

  const fields: ChannelCardField[] = [
    { label: copy.fieldYouSend, value: sendFormatted },
    { label: copy.fieldEstimatedFee, value: feeFormatted },
    {
      label: formatTemplate(copy.fieldRecipientReceives, {
        recipientName: preview.recipientName,
      }),
      value: receiveFormatted,
    },
    { label: copy.fieldDestination, value: destinationLabel },
  ];

  if (preview.exchangeRateLine?.trim()) {
    assertFiatCustomerCopy(preview.exchangeRateLine);
    fields.push({
      label: felix.confirmRateFieldLabel,
      value: isolateLtr(preview.exchangeRateLine.trim(), rawLocale),
    });
  }
  if (preview.deliveryRailLabel?.trim()) {
    assertFiatCustomerCopy(preview.deliveryRailLabel);
    fields.push({
      label: felix.confirmRailFieldLabel,
      value: preview.deliveryRailLabel.trim(),
    });
  }
  if (
    typeof preview.etaMinutes === 'number' &&
    Number.isFinite(preview.etaMinutes) &&
    preview.etaMinutes > 0
  ) {
    fields.push({
      label: felix.confirmEtaFieldLabel,
      value: `~${Math.round(preview.etaMinutes)} min`,
    });
  }

  const useInlineConfirm =
    Boolean(preview.quoteId?.trim()) &&
    (preview.interactiveConfirm === true || !preview.approvalUrl);

  const actions: ChannelAction[] = useInlineConfirm
    ? [
        {
          kind: 'reply',
          id: buildConfirmQuoteActionId(preview.quoteId!),
          label: felix.confirmYesButton,
        },
        {
          kind: 'reply',
          id: buildEditQuoteActionId(preview.quoteId!),
          label: felix.confirmEditButton,
        },
      ]
    : preview.approvalUrl
      ? [
          {
            kind: 'url',
            label: copy.reviewAction,
            url: preview.approvalUrl,
          },
        ]
      : [];

  return {
    title: copy.reviewTitle,
    body,
    ...(useInlineConfirm ? { footer: felix.confirmFooter } : {}),
    locale: lang,
    severity: 'warning',
    fields,
    actions,
  };
}

export function buildSettlementReceiptCard(receipt: CustomerSettlementReceipt): ChannelCard {
  const rawLocale = receipt.locale ?? 'es';
  const lang = resolveLanguageCode(rawLocale, 'es');
  const copy = getMessages(rawLocale, 'es').whatsapp.remittance;
  const amountFormatted = isolateLtr(
    formatFiatMinorUnits(receipt.receiveAmountMinor, receipt.receiveCurrency, rawLocale),
    rawLocale
  );

  const body = formatTemplate(
    receipt.stage === 'deposited' ? copy.receiptBodyDeposited : copy.receiptBodyProcessing,
    {
      amount: waBold(amountFormatted),
      bankName: waBold(receipt.bankName),
      recipientName: waBold(receipt.recipientName),
    }
  );

  assertFiatCustomerCopy(body);

  return {
    title: copy.receiptTitle,
    body,
    locale: lang,
    severity: 'success',
    fields: [
      { label: copy.fieldAmountReceived, value: amountFormatted },
      { label: copy.fieldBank, value: receipt.bankName },
      { label: copy.fieldReference, value: receipt.referenceCode },
    ],
    actions: [
      {
        kind: 'url',
        label: copy.viewReceiptAction,
        url: receipt.receiptUrl,
      },
    ],
  };
}

export function buildSettlementReceiptCaption(input: SettlementReceiptCaptionInput): string {
  const rawLocale = input.locale ?? 'es';
  const lang = resolveLanguageCode(rawLocale, 'es');
  const { remittance: copy, approvalCards } = getMessages(rawLocale, 'es').whatsapp;
  const felix = getFelixInteractiveCopy(lang);

  const headlineParts = [waBold(copy.receiptTitle)];
  if (input.receiveAmountFormatted?.trim()) {
    headlineParts.push(waBold(isolateLtr(input.receiveAmountFormatted.trim(), rawLocale)));
  }
  const metaParts = [`${copy.fieldReference}: ${waBold(input.referenceCode.trim())}`];
  if (input.bankName?.trim()) {
    metaParts.push(`${copy.fieldBank}: ${waBold(input.bankName.trim())}`);
  }

  const lines: string[] = [
    headlineParts.join(' · '),
    metaParts.join(' · '),
    `${approvalCards.fieldRecipient}: ${waBold(input.recipientName.trim())}`,
  ];

  if (
    typeof input.etaMinutes === 'number' &&
    Number.isFinite(input.etaMinutes) &&
    input.etaMinutes > 0
  ) {
    lines.push(
      formatTemplate(felix.receiptEtaTemplate, {
        etaMinutes: waBold(String(Math.round(input.etaMinutes))),
      })
    );
  }

  if (input.referralCode?.trim()) {
    lines.push(
      formatTemplate(felix.receiptReferralTemplate, {
        referralCode: waBold(input.referralCode.trim()),
      })
    );
  }

  const caption = lines.join('\n').slice(0, WHATSAPP_META_LIMITS.maxBodyChars);
  assertFiatCustomerCopy(caption);
  return caption;
}
