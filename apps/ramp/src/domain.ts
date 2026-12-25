import type { BeneficiaryRecord, RemittanceSettlementRecord } from '@stellar-whatsapp/db';
import type { RemittanceReceiptImageInput } from '@stellar-whatsapp/harness';
import {
  centsToDollarString,
  type EcuadorBankAccount,
  type EcuadorBankId,
  type OfframpSettlementState,
  type RampQuote,
  type SettlementChain,
} from '@stellar-whatsapp/ramp-core';
import { z } from 'zod';

export interface SettlementRecord {
  readonly settlementId: string;
  readonly customerId: string;
  readonly referenceCode: string;
  readonly receiptUrl: string;
  readonly quote: RampQuote;
  readonly bankAccount: EcuadorBankAccount;
  readonly state: OfframpSettlementState;
  readonly updatedAt: string;
}

export const QuoteSchema = z.object({
  sendAmountCents: z.number().int().positive(),
  sendCurrency: z.enum(['USD', 'EUR']).default('USD'),
  corridor: z.enum(['US-EC', 'EU-EC', 'EC-EC']).optional(),
  destinationCountry: z.string().trim().length(2).optional(),
  deliveryRail: z.enum(['bank_deposit', 'mobile_wallet', 'cash_pickup']).optional(),
  liveFxRate: z.number().positive().optional(),
  customerId: z.string().trim().min(1).max(120).optional(),
  workspaceId: z.string().trim().min(1).max(120).optional(),
});

export const RegisterBankSchema = z.object({
  customerId: z.string().trim().min(1).max(120),
  workspaceId: z.string().trim().min(1).max(120).optional(),
  bankId: z.enum(['produbanco', 'pichincha']),
  accountType: z.enum(['savings', 'checking']).default('savings'),
  accountNumber: z.string().trim().min(6).max(32),
  holderName: z.string().trim().min(2).max(160),
  cedulaOrRuc: z.string().trim().min(10).max(13),
  city: z.string().trim().max(80).optional(),
});

export const UpsertBeneficiarySchema = z.object({
  id: z.string().trim().min(1).max(120).optional(),
  workspaceId: z.string().trim().min(1).max(120).optional(),
  customerId: z.string().trim().min(1).max(120),
  fullName: z.string().trim().min(2).max(160),
  countryCode: z.string().trim().length(2),
  city: z.string().trim().max(80).optional(),
  deliveryRail: z.enum(['bank_deposit', 'mobile_wallet', 'cash_pickup']).default('bank_deposit'),
  bankCode: z.string().trim().max(64).optional(),
  bankName: z.string().trim().max(120).optional(),
  accountType: z.string().trim().max(32).optional(),
  accountNumber: z.string().trim().max(64).optional(),
  documentId: z.string().trim().max(64).optional(),
  walletProvider: z.string().trim().max(80).optional(),
  phoneNumber: z.string().trim().max(32).optional(),
  pickupPartner: z.string().trim().max(80).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const StartKycSchema = z.object({
  customerId: z.string().trim().min(1).max(120),
  callbackUrl: z.string().url().optional(),
});

export const SettleOfframpSchema = z.object({
  customerId: z.string().trim().min(1).max(120),
  workspaceId: z.string().trim().min(1).max(120).optional(),
  quoteId: z.string().trim().min(1).max(120),
  bankAccountId: z.string().trim().min(1).max(120),
  chain: z.enum(['XLM', 'ARC', 'AVAX', 'BASE']).default('XLM'),
  walletTxHash: z.string().trim().min(16).max(128),
  idempotencyKey: z.string().trim().min(1).max(128),
});

export const AnchorNetworkQuerySchema = z.enum(['stellar-testnet', 'stellar-mainnet']);
export const AnchorRegionQuerySchema = z.enum(['testnet', 'latam', 'europe', 'global']);

export const DiscoverAnchorSchema = z.object({
  domain: z.string().trim().min(1).max(255),
});

export const Sep24SessionSchema = z.object({
  customerId: z.string().trim().min(1).max(120),
  workspaceId: z.string().trim().min(1).max(120).optional(),
  anchorDomain: z.string().trim().min(1).max(255),
  kind: z.enum(['deposit', 'withdraw']),
  assetCode: z.string().trim().min(1).max(16),
  amount: z
    .string()
    .trim()
    .regex(/^\d+(?:\.\d{1,7})?$/)
    .refine((value) => Number.isFinite(Number(value)) && Number(value) > 0, {
      message: 'amount must be greater than zero',
    })
    .optional(),
  account: z.string().trim().min(1).max(128).optional(),
  authToken: z.string().trim().min(1).max(4096).optional(),
});

export const DetectOperatorSchema = z.object({
  phone: z.string().trim().min(7).max(24),
  countryCode: z.string().trim().length(2),
});

export const ExecuteTopupSchema = z
  .object({
    customerId: z.string().trim().min(1).max(120),
    workspaceId: z.string().trim().min(1).max(120).optional(),
    operatorId: z.number().int().positive(),
    operatorName: z.string().trim().min(1).max(160).optional(),
    recipientPhone: z.string().trim().min(7).max(24),
    countryCode: z.string().trim().length(2),
    amountCents: z.number().int().positive().optional(),
    amountMajor: z.number().positive().optional(),
    currency: z.string().trim().length(3).default('USD'),
    idempotencyKey: z.string().trim().min(1).max(128),
    approvalId: z.string().trim().min(1).max(120).optional(),
    walletTxHash: z.string().trim().min(16).max(128).optional(),
  })
  .refine((data) => data.amountCents !== undefined || data.amountMajor !== undefined, {
    message: 'Either amountCents or amountMajor is required.',
  });

export const PayBillSchema = z
  .object({
    customerId: z.string().trim().min(1).max(120),
    workspaceId: z.string().trim().min(1).max(120).optional(),
    billerId: z.number().int().positive(),
    billerName: z.string().trim().min(1).max(160).optional(),
    countryCode: z.string().trim().length(2),
    subscriberAccountNumber: z.string().trim().min(1).max(128),
    amountCents: z.number().int().positive().optional(),
    amountMajor: z.number().positive().optional(),
    currency: z.string().trim().length(3).default('USD'),
    idempotencyKey: z.string().trim().min(1).max(128),
    approvalId: z.string().trim().min(1).max(120).optional(),
    walletTxHash: z.string().trim().min(16).max(128).optional(),
  })
  .refine((data) => data.amountCents !== undefined || data.amountMajor !== undefined, {
    message: 'Either amountCents or amountMajor is required.',
  });

export const CardOnrampSessionSchema = z.object({
  customerId: z.string().trim().min(1).max(120).optional(),
  destinationAddress: z.string().trim().min(1).max(128).optional(),
  destinationNetwork: z.string().trim().min(1).max(32).default('stellar'),
  destinationAsset: z.string().trim().min(1).max(16).default('USDC'),
  fiatCurrency: z.string().trim().length(3).default('USD'),
  fiatAmountCents: z.number().int().positive().optional(),
  fiatAmountMajor: z.number().positive().optional(),
  customerIpAddress: z.string().trim().max(64).optional(),
  preferredProvider: z.enum(['stripe', 'coinbase']).optional(),
});

export const ClaimReferralSchema = z.object({
  code: z.string().trim().min(1).max(64),
  referredCustomerId: z.string().trim().min(1).max(120),
});

export const QualifyReferralSchema = z.object({
  referredCustomerId: z.string().trim().min(1).max(120),
  settlementId: z.string().trim().min(1).max(120),
  rewardCents: z.number().int().positive().default(500),
});

const StoredRampQuoteSchema = z.object({
  quoteId: z.string().min(1),
  corridor: z.enum(['US-EC', 'EU-EC', 'EC-EC']),
  sendCurrency: z.enum(['USD', 'EUR']),
  receiveCurrency: z.literal('USD'),
  sendAmountCents: z.number().int().positive(),
  feeCents: z.number().int().nonnegative(),
  feeBps: z.number().int().nonnegative(),
  fxRate: z.string().min(1),
  receiveAmountCents: z.number().int().nonnegative(),
  requiresStableFx: z.boolean(),
  expiresAt: z.string().min(1),
});

const StoredBankAccountSchema = z.object({
  id: z.string().min(1),
  customerId: z.string().min(1),
  bankId: z.enum(['produbanco', 'pichincha']),
  bankName: z.enum(['Produbanco', 'Banco Pichincha']),
  accountType: z.enum(['savings', 'checking']),
  accountNumber: z.string().min(1),
  holderName: z.string().min(1),
  cedulaOrRuc: z.string().min(1),
  city: z.string().optional(),
});

const StoredSettlementStateSchema: z.ZodType<OfframpSettlementState> = z.discriminatedUnion(
  'status',
  [
    z.object({
      status: z.literal('quoted'),
      quoteId: z.string().min(1),
      expiresAt: z.string().min(1),
    }),
    z.object({
      status: z.literal('kyc_required'),
      quoteId: z.string().min(1),
      diditSessionUrl: z.string().min(1),
    }),
    z.object({
      status: z.literal('awaiting_approval'),
      quoteId: z.string().min(1),
      intentId: z.string().min(1),
      approvalUrl: z.string().min(1),
    }),
    z.object({
      status: z.literal('wallet_submitted'),
      quoteId: z.string().min(1),
      chain: z.enum(['XLM', 'ARC', 'AVAX', 'BASE']),
      txHash: z.string().min(1),
    }),
    z.object({
      status: z.literal('fx_converted'),
      quoteId: z.string().min(1),
      stablefxTradeId: z.string().min(1),
      settledUsdCents: z.number(),
    }),
    z.object({
      status: z.literal('circle_mint_redeemed'),
      quoteId: z.string().min(1),
      circlePayoutId: z.string().min(1),
    }),
    z.object({
      status: z.literal('bank_payout_pending'),
      quoteId: z.string().min(1),
      bankId: z.enum(['produbanco', 'pichincha']),
      bankReference: z.string().min(1),
    }),
    z.object({
      status: z.literal('paid'),
      quoteId: z.string().min(1),
      bankId: z.enum(['produbanco', 'pichincha']),
      bankReference: z.string().min(1),
      settledAt: z.string().min(1),
    }),
    z.object({
      status: z.literal('failed'),
      quoteId: z.string().min(1),
      reason: z.string().min(1),
      refundable: z.boolean(),
    }),
  ]
);

const FxRateEnvelopeSchema = z.union([
  z.object({ rate: z.string().min(1) }),
  z.object({ quote: z.object({ rate: z.string().min(1) }) }),
]);

export function parseDecimalToCents(raw: string | undefined): number {
  if (!raw) return 0;
  const numeric = Number(raw.trim());
  if (!Number.isFinite(numeric) || numeric <= 0) return 0;
  return Math.round(numeric * 100);
}

export function extractCustomerId(vendorData: string): string {
  return vendorData.replace(/^pasillo:/, '').trim();
}

export function quoteIdempotencyKey(quoteId: string): string {
  return `quote:${quoteId}`;
}

export function extractLiveFxRate(payload: unknown): number {
  const parsed = FxRateEnvelopeSchema.safeParse(payload);
  if (!parsed.success) {
    throw new Error('FX service response did not contain a valid rate.');
  }
  const rateRaw = 'rate' in parsed.data ? parsed.data.rate : parsed.data.quote.rate;
  const numeric = Number.parseFloat(rateRaw);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    throw new Error(`FX service returned invalid rate "${rateRaw}".`);
  }
  return numeric;
}

export function isEcuadorBankId(value: string | null | undefined): value is EcuadorBankId {
  return value === 'produbanco' || value === 'pichincha';
}

export function normalizeSettlementChain(value: string | null | undefined): SettlementChain {
  if (value === 'XLM' || value === 'ARC' || value === 'AVAX' || value === 'BASE') {
    return value;
  }
  return 'XLM';
}

export function beneficiaryToEcuadorBankAccount(
  beneficiary: BeneficiaryRecord
): EcuadorBankAccount | null {
  if (beneficiary.countryCode !== 'EC') return null;
  if (!isEcuadorBankId(beneficiary.bankCode)) return null;
  if (!beneficiary.accountNumber || !beneficiary.documentId) return null;
  const accountType = beneficiary.accountType === 'checking' ? 'checking' : 'savings';
  const bankName: EcuadorBankAccount['bankName'] =
    beneficiary.bankCode === 'produbanco' ? 'Produbanco' : 'Banco Pichincha';
  return {
    id: beneficiary.id,
    customerId: beneficiary.customerId,
    bankId: beneficiary.bankCode,
    bankName,
    accountType,
    accountNumber: beneficiary.accountNumber,
    holderName: beneficiary.fullName,
    cedulaOrRuc: beneficiary.documentId,
    ...(beneficiary.city ? { city: beneficiary.city } : {}),
  };
}

export function extractStoredQuote(record: RemittanceSettlementRecord): RampQuote | null {
  const parsed = StoredRampQuoteSchema.safeParse(record.metadata['quote']);
  return parsed.success ? parsed.data : null;
}

export function extractStoredSettlementRecord(
  record: RemittanceSettlementRecord
): SettlementRecord | null {
  const parsedQuote = StoredRampQuoteSchema.safeParse(record.metadata['quote']);
  const parsedBank = StoredBankAccountSchema.safeParse(record.metadata['bankAccount']);
  const parsedState = StoredSettlementStateSchema.safeParse(record.metadata['state']);
  if (!parsedQuote.success || !parsedBank.success || !parsedState.success) {
    return null;
  }
  return {
    settlementId: record.settlementId,
    customerId: record.customerId,
    referenceCode: record.referenceCode,
    receiptUrl: record.receiptUrl ?? `/v1/receipts/${record.referenceCode}.png`,
    quote: parsedQuote.data,
    bankAccount: parsedBank.data,
    state: parsedState.data,
    updatedAt: record.updatedAt,
  };
}

export function normalizeServiceOrderStatus(raw: string): 'completed' | 'processing' | 'failed' {
  const normalized = raw.trim().toLowerCase();
  if (
    normalized === 'successful' ||
    normalized === 'success' ||
    normalized === 'completed' ||
    normalized === 'paid' ||
    normalized === 'settled'
  ) {
    return 'completed';
  }
  if (
    normalized === 'failed' ||
    normalized === 'rejected' ||
    normalized === 'refunded' ||
    normalized === 'cancelled'
  ) {
    return 'failed';
  }
  return 'processing';
}

export function maskAccountNumber(raw: string | null | undefined): string | undefined {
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

function formatMoneyDisplay(cents: number, currency: string): string {
  const code = currency.trim().toUpperCase();
  const formatted = centsToDollarString(cents);
  return code === 'USD' ? `$${formatted} USD` : `${formatted} ${code}`;
}

export function buildReceiptImageInput(input: {
  readonly settlement: RemittanceSettlementRecord;
  readonly beneficiary: BeneficiaryRecord | null;
  readonly referralCode?: string;
}): RemittanceReceiptImageInput {
  const { settlement, beneficiary, referralCode } = input;
  const parsedBank = StoredBankAccountSchema.safeParse(settlement.metadata['bankAccount']);
  const recipientName =
    beneficiary?.fullName ?? (parsedBank.success ? parsedBank.data.holderName : 'Beneficiario');
  const bankLabel =
    beneficiary?.bankName ??
    beneficiary?.walletProvider ??
    beneficiary?.pickupPartner ??
    settlement.providerName ??
    (parsedBank.success ? parsedBank.data.bankName : null);
  const cityLabel = beneficiary?.city ?? (parsedBank.success ? parsedBank.data.city : null);
  const destinationParts = [bankLabel, cityLabel, settlement.corridor].filter(
    (part): part is string => typeof part === 'string' && part.trim().length > 0
  );
  const maskedAccount = maskAccountNumber(
    beneficiary?.accountNumber ??
      beneficiary?.phoneNumber ??
      (parsedBank.success ? parsedBank.data.accountNumber : null)
  );

  return {
    referenceCode: settlement.referenceCode,
    status: mapReceiptStatus(settlement.status),
    recipientName,
    destinationLabel: destinationParts.join(' - '),
    ...(maskedAccount ? { maskedAccount } : {}),
    sendDisplay: formatMoneyDisplay(settlement.sendAmountCents, settlement.sendCurrency),
    feeDisplay: formatMoneyDisplay(settlement.feeCents, settlement.sendCurrency),
    fxRateDisplay: `1 ${settlement.sendCurrency} = ${settlement.fxRate} ${settlement.receiveCurrency}`,
    receiveDisplay: formatMoneyDisplay(settlement.receiveAmountCents, settlement.receiveCurrency),
    settledAt: settlement.updatedAt,
    ...(referralCode ? { referralCode } : {}),
  };
}
