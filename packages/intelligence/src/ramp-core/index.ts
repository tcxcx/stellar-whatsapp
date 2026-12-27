export { cashLimits, cashFees, priceCashWithdrawal } from './cash';

export { isProviderNotConfiguredError, ProviderNotConfiguredError } from './errors';
export {
  isValidEcuadorCedulaOrRuc,
  isValidMexicanClabe,
  validateEcuadorCedulaOrRuc,
  validateMexicanClabe,
  type EcuadorDocumentKind,
  type EcuadorDocumentValidationResult,
  type MexicanClabeValidationResult,
} from './validators';
export {
  CORRIDOR_CATALOG,
  getCorridorSpec,
  isRemittanceCountryCode,
  listCorridors,
  SUPPORTED_REMITTANCE_COUNTRIES,
  type CorridorCatalogEntry,
  type CorridorReceiveCurrency,
  type CorridorSendCurrency,
  type DeliveryRail,
  type RemittanceCountryCode,
} from './corridors';

export type SupportedCorridor = 'US-EC' | 'EU-EC' | 'EC-EC';
export type SettlementChain = 'XLM' | 'ARC' | 'AVAX' | 'BASE';

export interface RampQuote {
  readonly quoteId: string;
  readonly corridor: SupportedCorridor;
  readonly sendCurrency: 'USD' | 'EUR';
  readonly receiveCurrency: 'USD';
  readonly sendAmountCents: number;
  readonly feeCents: number;
  readonly feeBps: number;
  readonly fxRate: string;
  readonly receiveAmountCents: number;
  readonly requiresStableFx: boolean;
  readonly expiresAt: string;
}

export type OfframpSettlementState =
  | { readonly status: 'quoted'; readonly quoteId: string; readonly expiresAt: string }
  | { readonly status: 'kyc_required'; readonly quoteId: string; readonly diditSessionUrl: string }
  | {
      readonly status: 'awaiting_approval';
      readonly quoteId: string;
      readonly intentId: string;
      readonly approvalUrl: string;
    }
  | {
      readonly status: 'wallet_submitted';
      readonly quoteId: string;
      readonly chain: SettlementChain;
      readonly txHash: string;
    }
  | {
      readonly status: 'fx_converted';
      readonly quoteId: string;
      readonly stablefxTradeId: string;
      readonly settledUsdCents: number;
    }
  | {
      readonly status: 'anchor_pending';
      readonly quoteId: string;
      readonly anchorDomain: string;
      readonly anchorReference: string;
    }
  | {
      readonly status: 'paid';
      readonly quoteId: string;
      readonly anchorDomain?: string;
      readonly settlementReference: string;
      readonly settledAt: string;
    }
  | {
      readonly status: 'failed';
      readonly quoteId: string;
      readonly reason: string;
      readonly refundable: boolean;
    };

const DOLLAR_STRING_RE = /^-?(?:\d+|\d+\.\d{1,2})$/;
const MAX_SAFE_CENTS_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

export function centsToDollarString(cents: number): string {
  if (!Number.isSafeInteger(cents)) {
    throw new Error(`Invalid cents amount "${String(cents)}": must be a safe integer.`);
  }
  const negative = cents < 0;
  const abs = BigInt(Math.abs(cents));
  const whole = abs / 100n;
  const frac = String(abs % 100n).padStart(2, '0');
  return `${negative ? '-' : ''}${whole}.${frac}`;
}

export function dollarStringToCents(raw: string): number {
  const trimmed = raw.trim();
  if (!DOLLAR_STRING_RE.test(trimmed)) {
    throw new Error(`Invalid dollar string "${raw}".`);
  }
  const negative = trimmed.startsWith('-');
  const abs = negative ? trimmed.slice(1) : trimmed;
  const [whole = '0', frac = ''] = abs.split('.');
  const absCents = BigInt(whole) * 100n + BigInt(frac.padEnd(2, '0'));
  if (absCents > MAX_SAFE_CENTS_BIGINT) {
    throw new Error(`Invalid dollar string "${raw}": exceeds safe integer range.`);
  }
  const total = absCents === 0n ? 0 : negative ? -Number(absCents) : Number(absCents);
  if (!Number.isSafeInteger(total)) {
    throw new Error(`Invalid dollar string "${raw}": exceeds safe integer range.`);
  }
  return total;
}
