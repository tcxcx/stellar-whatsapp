import { ProviderNotConfiguredError } from './errors';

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
  quoteRemittanceCorridor,
  SUPPORTED_REMITTANCE_COUNTRIES,
  type CorridorCatalogEntry,
  type CorridorReceiveCurrency,
  type CorridorSendCurrency,
  type CorridorSettlementMode,
  type DeliveryRail,
  type QuoteRemittanceCorridorInput,
  type RemittanceCorridorQuote,
  type RemittanceCountryCode,
  type VerifiedAnchorDomain,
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

export const CORRIDOR_FEE_BPS: Readonly<Record<SupportedCorridor, number>> = {
  'EC-EC': 40,
  'US-EC': 40,
  'EU-EC': 65,
};

export function centsToDollarString(cents: number): string {
  const negative = cents < 0;
  const abs = Math.abs(Math.trunc(cents));
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  return `${negative ? '-' : ''}${whole}.${frac}`;
}

export function dollarStringToCents(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '.') {
    throw new Error(`Invalid dollar string "${raw}".`);
  }
  const negative = trimmed.startsWith('-');
  const abs = negative ? trimmed.slice(1) : trimmed;
  const [whole = '0', frac = ''] = abs.split('.');
  const wholeNum = Number.parseInt(whole || '0', 10);
  const fracNum = Number.parseInt(frac.padEnd(2, '0').slice(0, 2), 10);
  if (!Number.isFinite(wholeNum) || !Number.isFinite(fracNum)) {
    throw new Error(`Invalid dollar string "${raw}".`);
  }
  const total = wholeNum * 100 + fracNum;
  return negative ? -total : total;
}

export function quoteEcuadorOfframp(input: {
  readonly sendAmountCents: number;
  readonly sendCurrency: 'USD' | 'EUR';
  readonly corridor?: SupportedCorridor;
  readonly eurToUsdRate?: number;
  readonly now?: Date;
}): RampQuote {
  if (!Number.isInteger(input.sendAmountCents) || input.sendAmountCents <= 0) {
    throw new Error('sendAmountCents must be a positive integer.');
  }
  const corridor: SupportedCorridor =
    input.corridor ?? (input.sendCurrency === 'EUR' ? 'EU-EC' : 'US-EC');
  const feeBps = CORRIDOR_FEE_BPS[corridor];
  const feeCents = Math.max(25, Math.round((input.sendAmountCents * feeBps) / 10_000));
  const netSendCents = Math.max(0, input.sendAmountCents - feeCents);
  let rate = 1.0;
  if (input.sendCurrency === 'EUR') {
    if (
      typeof input.eurToUsdRate !== 'number' ||
      !Number.isFinite(input.eurToUsdRate) ||
      input.eurToUsdRate <= 0
    ) {
      throw new ProviderNotConfiguredError('FX_RATE_EUR_USD', [
        'FX_SERVICE',
        'STELLAR_HORIZON_URL',
      ]);
    }
    rate = input.eurToUsdRate;
  }
  const receiveAmountCents = Math.round(netSendCents * rate);
  const now = input.now ?? new Date();

  return {
    quoteId: `q_ec_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
    corridor,
    sendCurrency: input.sendCurrency,
    receiveCurrency: 'USD',
    sendAmountCents: input.sendAmountCents,
    feeCents,
    feeBps,
    fxRate: rate.toFixed(6),
    receiveAmountCents,
    requiresStableFx: input.sendCurrency !== 'USD',
    expiresAt: new Date(now.getTime() + 5 * 60_000).toISOString(),
  };
}
