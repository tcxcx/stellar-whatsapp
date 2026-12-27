import type { RemittanceSettlementRecord } from '@stellar-whatsapp/db';
import {
  type OfframpSettlementState,
  type RampQuote,
  type SettlementChain,
} from '@stellar-whatsapp/intelligence';
import { z } from 'zod';

export type SettlementRecord = RemittanceSettlementRecord;

export const QuoteSchema = z.strictObject({
  sendAmountCents: z.number().int().min(100).max(500_000),
  sendCurrency: z.enum(['USD', 'EUR']).default('USD'),
  corridor: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^(?:(?:US|EU)-[A-Z]{2}|EC-EC)$/)
    .optional(),
  destinationCountry: z.string().trim().length(2).toUpperCase().optional(),
  deliveryRail: z.enum(['bank_deposit', 'mobile_wallet', 'cash_pickup']).default('cash_pickup'),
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

export const StartKycSchema = z.strictObject({
  customerId: z.string().trim().min(1).max(120).regex(/^\S+$/),
  countryCode: z
    .string()
    .trim()
    .regex(/^[a-zA-Z]{2}$/)
    .optional(),
  callbackUrl: z.string().url().optional(),
});

export const AnchorNetworkQuerySchema = z.enum(['stellar-testnet', 'stellar-mainnet']);
export const AnchorRegionQuerySchema = z.enum(['testnet', 'latam', 'europe', 'global']);

export const DiscoverAnchorSchema = z.object({
  domain: z.string().trim().min(1).max(255),
});

export function anchorAmountCents(amount: string): number | null {
  const match = /^(\d{1,14})(?:\.(\d{1,7}))?$/.exec(amount);
  if (!match) return null;
  const digits = (match[2] ?? '').padEnd(7, '0');
  if (digits.slice(2) !== '00000') return null;
  const cents = Number(match[1] + digits.slice(0, 2));
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}

export const MoneyGramSessionSchema = z.strictObject({
  customerId: z.string().trim().min(1).max(120),
  workspaceId: z.string().trim().min(1).max(120).optional(),
  kind: z.enum(['deposit', 'withdraw']),
  network: AnchorNetworkQuerySchema.optional(),
  lang: z
    .string()
    .trim()
    .regex(/^[a-z]{2}(?:-[A-Za-z]{2})?$/)
    .optional(),
  amount: z
    .string()
    .trim()
    .refine(
      (value) => anchorAmountCents(value) !== null,
      'A positive amount in whole cents is required.'
    ),
});

export const Sep24SessionSchema = MoneyGramSessionSchema.extend({
  anchorDomain: z.string().trim().min(1).max(255).toLowerCase(),
  assetCode: z.enum(['USDC', 'EURC']),
});

export const ClaimReferralSchema = z.object({
  code: z.string().trim().min(1).max(64),
  referredCustomerId: z.string().trim().min(1).max(120),
});

export const QualifyReferralSchema = z.strictObject({
  referredCustomerId: z.string().trim().min(1).max(120),
  settlementId: z.string().trim().min(1).max(120),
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

const decimal = z
  .string()
  .regex(/^\d{1,12}(?:\.\d{1,18})?$/)
  .refine((s) => /[1-9]/.test(s));
const FxAmountSchema = z.object({
  rate: decimal,
  fromAmount: decimal,
  toAmount: decimal,
  fromAsset: z.literal('EURC'),
  toAsset: z.literal('USDC'),
  settlementNetwork: z.enum(['arc-testnet', 'arc-mainnet']),
  expiresAt: z.iso.datetime({ offset: true }),
});
const FxRateEnvelopeSchema = z.union([
  FxAmountSchema,
  z.object({ quote: FxAmountSchema }).transform((v) => v.quote),
  z
    .object({
      stellarNativePath: z.object({
        ok: z.literal(true),
        sourceAsset: z.literal('EURC'),
        destinationAsset: z.literal('USDC'),
        sourceAmount: decimal,
        destinationAmount: decimal,
        effectiveRate: decimal,
        network: AnchorNetworkQuerySchema,
      }),
    })
    .transform(({ stellarNativePath: path }) => ({
      rate: path.effectiveRate,
      fromAmount: path.sourceAmount,
      toAmount: path.destinationAmount,
      fromAsset: path.sourceAsset,
      toAsset: path.destinationAsset,
      settlementNetwork: path.network,
      expiresAt: null,
    })),
]);

export function extractCustomerId(vendorData: string): string {
  return /^pasillo:[^\s]{1,120}$/.test(vendorData) ? vendorData.slice('pasillo:'.length) : '';
}

export function extractLiveFxRate(payload: unknown) {
  const parsed = FxRateEnvelopeSchema.safeParse(payload);
  if (!parsed.success) throw new Error('The conversion provider did not return a valid quote.');
  return parsed.data;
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
