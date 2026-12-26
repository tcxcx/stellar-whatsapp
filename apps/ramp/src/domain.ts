import type { BeneficiaryRecord, RemittanceSettlementRecord } from '@stellar-whatsapp/db';
import type { RemittanceReceiptImageInput } from '@stellar-whatsapp/harness';
import {
  centsToDollarString,
  type OfframpSettlementState,
  type RampQuote,
  type SettlementChain,
} from '@stellar-whatsapp/ramp-core';
import { z } from 'zod';

export type SettlementRecord = RemittanceSettlementRecord;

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

export const StoredSettlementStateSchema: z.ZodType<OfframpSettlementState> = z.discriminatedUnion(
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
      status: z.literal('anchor_pending'),
      quoteId: z.string().min(1),
      anchorDomain: z.string().min(1),
      anchorReference: z.string().min(1),
    }),
    z.object({
      status: z.literal('paid'),
      quoteId: z.string().min(1),
      anchorDomain: z.string().min(1).optional(),
      settlementReference: z.string().min(1),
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

export function normalizeSettlementChain(value: string | null | undefined): SettlementChain {
  if (value === 'XLM' || value === 'ARC' || value === 'AVAX' || value === 'BASE') {
    return value;
  }
  return 'XLM';
}

export function extractStoredQuote(record: RemittanceSettlementRecord): RampQuote | null {
  const parsed = StoredRampQuoteSchema.safeParse(record.metadata['quote']);
  return parsed.success ? parsed.data : null;
}

export function extractStoredSettlementState(
  record: RemittanceSettlementRecord
): OfframpSettlementState | null {
  const parsed = StoredSettlementStateSchema.safeParse(record.metadata['state']);
  return parsed.success ? parsed.data : null;
}

export function maskAccountNumber(raw: string | null | undefined): string | undefined {
  const cleaned = raw?.trim();
  if (!cleaned) return undefined;
  if (cleaned.length <= 4) return '****';
  return `****${cleaned.slice(-4)}`;
}

function readOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function mapReceiptStatus(status: string): RemittanceReceiptImageInput['status'] {
  const normalized = status.trim().toLowerCase();
  if (normalized === 'paid' || normalized === 'completed' || normalized === 'settled') {
    return 'paid';
  }
  if (
    normalized === 'anchor_pending' ||
    normalized === 'processing' ||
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
  const recipientName =
    beneficiary?.fullName ??
    readOptionalString(settlement.metadata['recipientDisplayName']) ??
    'Beneficiario';
  const bankLabel =
    beneficiary?.bankName ??
    beneficiary?.walletProvider ??
    beneficiary?.pickupPartner ??
    settlement.providerName ??
    readOptionalString(settlement.metadata['bankDisplayName']) ??
    null;
  const cityLabel =
    beneficiary?.city ?? readOptionalString(settlement.metadata['destinationCity']) ?? null;
  const destinationParts = [bankLabel, cityLabel, settlement.corridor].filter(
    (part): part is string => typeof part === 'string' && part.trim().length > 0
  );
  const maskedAccount = maskAccountNumber(
    beneficiary?.accountNumber ?? beneficiary?.phoneNumber ?? null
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
