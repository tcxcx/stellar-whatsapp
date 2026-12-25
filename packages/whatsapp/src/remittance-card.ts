import {
  formatTemplate,
  getMessages,
  isolateLtr,
  resolveLanguageCode,
} from '@stellar-whatsapp/i18n';
import { type CustomerFiatCurrency, formatFiatMinorUnits } from './money';
import type { ChannelCard } from './types';

export interface CustomerRemittancePreview {
  readonly locale?: string;
  readonly recipientName: string;
  readonly destinationCountry: string;
  readonly bankName?: string;
  readonly sendAmountMinor: bigint | number;
  readonly sendCurrency: CustomerFiatCurrency;
  readonly feeAmountMinor: bigint | number;
  readonly feeCurrency: CustomerFiatCurrency;
  readonly receiveAmountMinor: bigint | number;
  readonly receiveCurrency: CustomerFiatCurrency;
  readonly approvalUrl: string;
  readonly expiresInMinutes?: number;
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

const CRYPTO_JARGON_RE =
  /\b(usdc|eurc|xlm|soroban|evm|gas|wei|gwei|cctp|passkey_hash|0x[a-f0-9]{16,}|G[A-Z2-7]{55}|C[A-Z2-7]{55})\b/i;

export function assertFiatCustomerCopy(text: string): void {
  if (CRYPTO_JARGON_RE.test(text)) {
    throw new Error(
      `Customer-facing WhatsApp copy leaked blockchain jargon or raw address: "${text.slice(0, 120)}"`
    );
  }
}

export function buildRemittanceQuoteCard(preview: CustomerRemittancePreview): ChannelCard {
  const rawLocale = preview.locale ?? 'es';
  const lang = resolveLanguageCode(rawLocale, 'es');
  const copy = getMessages(rawLocale, 'es').whatsapp.remittance;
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
    recipientName: preview.recipientName,
    destination: destinationLabel,
    expires,
  });

  assertFiatCustomerCopy(body);

  return {
    title: copy.reviewTitle,
    body,
    locale: lang,
    severity: 'warning',
    fields: [
      { label: copy.fieldYouSend, value: sendFormatted },
      { label: copy.fieldEstimatedFee, value: feeFormatted },
      {
        label: formatTemplate(copy.fieldRecipientReceives, {
          recipientName: preview.recipientName,
        }),
        value: receiveFormatted,
      },
      { label: copy.fieldDestination, value: destinationLabel },
    ],
    actions: [
      {
        kind: 'url',
        label: copy.reviewAction,
        url: preview.approvalUrl,
      },
    ],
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
      amount: amountFormatted,
      bankName: receipt.bankName,
      recipientName: receipt.recipientName,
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
