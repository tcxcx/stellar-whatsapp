import type {
  BeneficiaryDeliveryRail,
  BeneficiaryRecord,
  RemittanceSettlementRecord,
} from '@stellar-whatsapp/db';
import type { RemittanceReceiptImageInput } from '@stellar-whatsapp/harness';
import type { SupportedWalletNetwork } from '@stellar-whatsapp/wallet-core';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

export function mapNetworkToSourceChain(network: SupportedWalletNetwork): 'XLM' | 'ARC' | 'AVAX' {
  if (network === 'arc-testnet' || network === 'arc-mainnet') return 'ARC';
  if (network === 'avalanche-fuji' || network === 'avalanche-mainnet') return 'AVAX';
  return 'XLM';
}

export function parseDeliveryRail(value: unknown): BeneficiaryDeliveryRail {
  if (value === 'bank_deposit' || value === 'mobile_wallet' || value === 'cash_pickup') {
    return value;
  }
  return 'bank_deposit';
}

export function inferCorridorFromDestination(
  destinationCity: string,
  sendCurrency: string
): string {
  const origin = sendCurrency.trim().toUpperCase() === 'EUR' ? 'EU' : 'US';
  const normalized = destinationCity
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  if (
    normalized.includes('mexico') ||
    normalized.includes('cdmx') ||
    normalized.includes('guadalajara')
  ) {
    return `${origin}-MX`;
  }
  if (
    normalized.includes('colombia') ||
    normalized.includes('bogota') ||
    normalized.includes('medellin')
  ) {
    return `${origin}-CO`;
  }
  if (normalized.includes('guatemala')) return `${origin}-GT`;
  if (normalized.includes('honduras') || normalized.includes('tegucigalpa')) return `${origin}-HN`;
  if (normalized.includes('salvador')) return `${origin}-SV`;
  if (normalized.includes('dominican') || normalized.includes('santo domingo'))
    return `${origin}-DO`;
  if (normalized.includes('peru') || normalized.includes('lima')) return `${origin}-PE`;
  if (
    normalized.includes('brasil') ||
    normalized.includes('brazil') ||
    normalized.includes('sao paulo')
  ) {
    return `${origin}-BR`;
  }
  return `${origin}-EC`;
}

export function maskAccountForReceipt(raw: string | null | undefined): string | undefined {
  const cleaned = raw?.trim();
  if (!cleaned) return undefined;
  if (cleaned.length <= 4) return '****';
  return `****${cleaned.slice(-4)}`;
}

function mapReceiptStatus(status: string): RemittanceReceiptImageInput['status'] {
  const normalized = status.trim().toLowerCase();
  if (normalized === 'paid' || normalized === 'completed' || normalized === 'settled') {
    return 'paid';
  }
  if (
    normalized === 'bank_payout_pending' ||
    normalized === 'processing' ||
    normalized === 'circle_mint_redeemed' ||
    normalized === 'fx_converted' ||
    normalized === 'wallet_submitted'
  ) {
    return 'processing';
  }
  if (normalized === 'failed' || normalized === 'declined') {
    return 'failed';
  }
  return 'pending';
}

function formatReceiptMoney(cents: number, currency: string): string {
  const code = currency.trim().toUpperCase() || 'USD';
  const formatted = (Math.max(0, Math.round(cents)) / 100).toFixed(2);
  if (code === 'USD') return `$${formatted} USD`;
  if (code === 'EUR') return `${formatted} EUR`;
  return `${formatted} ${code}`;
}

export function buildApprovalReceiptImageInput(input: {
  readonly settlement: RemittanceSettlementRecord;
  readonly beneficiary: BeneficiaryRecord | null;
  readonly referralCode?: string;
}): RemittanceReceiptImageInput {
  const { settlement, beneficiary, referralCode } = input;
  const meta = settlement.metadata;
  const bankMeta = isRecord(meta['bankAccount']) ? meta['bankAccount'] : undefined;

  const recipientName =
    beneficiary?.fullName ??
    readString(meta['recipientDisplayName']) ??
    readString(bankMeta?.['holderName']) ??
    'Beneficiario';

  const bankLabel =
    beneficiary?.bankName ??
    beneficiary?.walletProvider ??
    beneficiary?.pickupPartner ??
    readString(meta['bankDisplayName']) ??
    settlement.providerName ??
    readString(bankMeta?.['bankName']) ??
    null;

  const cityLabel =
    beneficiary?.city ??
    readString(meta['destinationCity']) ??
    readString(bankMeta?.['city']) ??
    null;

  const destinationParts = [bankLabel, cityLabel, settlement.corridor].filter(
    (part): part is string => typeof part === 'string' && part.trim().length > 0
  );

  const maskedAccount =
    readString(meta['maskedAccount']) ??
    maskAccountForReceipt(
      beneficiary?.accountNumber ??
        beneficiary?.phoneNumber ??
        readString(bankMeta?.['accountNumber'])
    );

  return {
    referenceCode: settlement.referenceCode,
    status: mapReceiptStatus(settlement.status),
    recipientName,
    destinationLabel: destinationParts.join(' - '),
    ...(maskedAccount ? { maskedAccount } : {}),
    sendDisplay: formatReceiptMoney(settlement.sendAmountCents, settlement.sendCurrency),
    feeDisplay: formatReceiptMoney(settlement.feeCents, settlement.sendCurrency),
    fxRateDisplay: `1 ${settlement.sendCurrency} = ${settlement.fxRate} ${settlement.receiveCurrency}`,
    receiveDisplay: formatReceiptMoney(settlement.receiveAmountCents, settlement.receiveCurrency),
    settledAt: settlement.updatedAt,
    ...(referralCode ? { referralCode } : {}),
  };
}
