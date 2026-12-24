import { type CustomerFiatCurrency, formatFiatMinorUnits } from './money';
import type { ChannelCard } from './types';

export interface CustomerRemittancePreview {
  readonly locale?: 'es' | 'en';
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
  readonly locale?: 'es' | 'en';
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
  const isEs = (preview.locale ?? 'es') === 'es';
  const intlLocale = isEs ? 'es-EC' : 'en-US';
  const sendFormatted = formatFiatMinorUnits(
    preview.sendAmountMinor,
    preview.sendCurrency,
    intlLocale
  );
  const feeFormatted = formatFiatMinorUnits(
    preview.feeAmountMinor,
    preview.feeCurrency,
    intlLocale
  );
  const receiveFormatted = formatFiatMinorUnits(
    preview.receiveAmountMinor,
    preview.receiveCurrency,
    intlLocale
  );
  const expires = preview.expiresInMinutes ?? 5;

  const destinationLabel = preview.bankName
    ? `${preview.bankName} (${preview.destinationCountry})`
    : preview.destinationCountry;

  const body = isEs
    ? `Encontré la mejor ruta para enviarle dinero directo a ${preview.recipientName} en ${destinationLabel}. Confirma con tu huella o Face ID dentro de ${expires} min.`
    : `Ready to send money directly to ${preview.recipientName} in ${destinationLabel}. Confirm securely with your passkey within ${expires} min.`;

  assertFiatCustomerCopy(body);

  return {
    title: isEs ? 'Pasillo · Revisar envío' : 'Pasillo · Review transfer',
    body,
    severity: 'warning',
    fields: [
      { label: isEs ? 'Envías' : 'You send', value: sendFormatted },
      { label: isEs ? 'Comisión estimada' : 'Estimated fee', value: feeFormatted },
      {
        label: isEs ? `${preview.recipientName} recibe` : `${preview.recipientName} receives`,
        value: receiveFormatted,
      },
      { label: isEs ? 'Destino' : 'Destination', value: destinationLabel },
    ],
    actions: [
      {
        kind: 'url',
        label: isEs ? 'Revisar y confirmar' : 'Review & confirm',
        url: preview.approvalUrl,
      },
    ],
  };
}

export function buildSettlementReceiptCard(receipt: CustomerSettlementReceipt): ChannelCard {
  const isEs = (receipt.locale ?? 'es') === 'es';
  const intlLocale = isEs ? 'es-EC' : 'en-US';
  const amountFormatted = formatFiatMinorUnits(
    receipt.receiveAmountMinor,
    receipt.receiveCurrency,
    intlLocale
  );

  const body =
    receipt.stage === 'deposited'
      ? isEs
        ? `Tu envío de ${amountFormatted} ya fue acreditado en ${receipt.bankName} para ${receipt.recipientName}.`
        : `Your transfer of ${amountFormatted} has been deposited to ${receipt.bankName} for ${receipt.recipientName}.`
      : isEs
        ? `Tu envío de ${amountFormatted} fue confirmado. Estamos acreditando el depósito bancario en ${receipt.bankName} para ${receipt.recipientName}.`
        : `Your transfer of ${amountFormatted} is confirmed. We are processing the bank deposit to ${receipt.bankName} for ${receipt.recipientName}.`;

  assertFiatCustomerCopy(body);

  return {
    title: isEs ? 'Liquidación confirmada' : 'Transfer confirmed',
    body,
    severity: 'success',
    fields: [
      { label: isEs ? 'Monto recibido' : 'Amount received', value: amountFormatted },
      { label: isEs ? 'Banco' : 'Bank', value: receipt.bankName },
      { label: isEs ? 'Referencia' : 'Reference', value: receipt.referenceCode },
    ],
    actions: [
      {
        kind: 'url',
        label: isEs ? 'Ver comprobante' : 'View receipt',
        url: receipt.receiptUrl,
      },
    ],
  };
}
