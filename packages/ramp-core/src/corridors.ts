export type RemittanceCountryCode =
  | 'EC'
  | 'MX'
  | 'CO'
  | 'BR'
  | 'GT'
  | 'HN'
  | 'SV'
  | 'DO'
  | 'NI'
  | 'PE'
  | 'CR';

export type DeliveryRail = 'bank_deposit' | 'mobile_wallet' | 'cash_pickup';

export type CorridorSettlementMode =
  | 'stellar_usdc_1to1'
  | 'stellar_sep24_anchor'
  | 'arc_fx_bridge'
  | 'bank_partner_api';

export type VerifiedAnchorDomain =
  | 'stellar.moneygram.com'
  | 'etherfuse.com'
  | 'anclap.com'
  | 'clpx.finance'
  | 'mykobo.co';

export type CorridorSendCurrency = 'USD' | 'EUR';

export type CorridorReceiveCurrency =
  | 'USD'
  | 'MXN'
  | 'COP'
  | 'BRL'
  | 'GTQ'
  | 'HNL'
  | 'DOP'
  | 'NIO'
  | 'PEN'
  | 'CRC';

export interface CorridorCatalogEntry {
  readonly countryCode: RemittanceCountryCode;
  readonly countryName: string;
  readonly receiveCurrency: CorridorReceiveCurrency;
  readonly deliveryRails: readonly [DeliveryRail, ...DeliveryRail[]];
  readonly anchorDomains: readonly [VerifiedAnchorDomain, ...VerifiedAnchorDomain[]];
  readonly supportedBanksOrWallets: readonly [string, ...string[]];
  readonly feeBps: number;
  readonly settlementMode: CorridorSettlementMode;
}

export const CORRIDOR_CATALOG: Readonly<Record<RemittanceCountryCode, CorridorCatalogEntry>> = {
  EC: {
    countryCode: 'EC',
    countryName: 'Ecuador',
    receiveCurrency: 'USD',
    deliveryRails: ['bank_deposit', 'mobile_wallet', 'cash_pickup'],
    anchorDomains: ['stellar.moneygram.com', 'mykobo.co'],
    supportedBanksOrWallets: [
      'Produbanco',
      'Banco Pichincha',
      'Banco Guayaquil',
      'Banco del Pacífico',
      'Deuna',
      'MoneyGram Access',
    ],
    feeBps: 40,
    settlementMode: 'bank_partner_api',
  },
  MX: {
    countryCode: 'MX',
    countryName: 'Mexico',
    receiveCurrency: 'MXN',
    deliveryRails: ['bank_deposit', 'mobile_wallet', 'cash_pickup'],
    anchorDomains: ['etherfuse.com', 'stellar.moneygram.com'],
    supportedBanksOrWallets: [
      'BBVA México (SPEI)',
      'Banamex (SPEI)',
      'Banorte (SPEI)',
      'Santander México (SPEI)',
      'STP (SPEI)',
      'Mercado Pago MX',
      'MoneyGram Access',
    ],
    feeBps: 50,
    settlementMode: 'arc_fx_bridge',
  },
  CO: {
    countryCode: 'CO',
    countryName: 'Colombia',
    receiveCurrency: 'COP',
    deliveryRails: ['bank_deposit', 'mobile_wallet', 'cash_pickup'],
    anchorDomains: ['stellar.moneygram.com', 'anclap.com'],
    supportedBanksOrWallets: [
      'Bancolombia',
      'Davivienda',
      'Nequi',
      'Daviplata',
      'Banco de Bogotá',
      'MoneyGram Access',
    ],
    feeBps: 60,
    settlementMode: 'stellar_sep24_anchor',
  },
  BR: {
    countryCode: 'BR',
    countryName: 'Brazil',
    receiveCurrency: 'BRL',
    deliveryRails: ['bank_deposit', 'mobile_wallet', 'cash_pickup'],
    anchorDomains: ['stellar.moneygram.com'],
    supportedBanksOrWallets: [
      'PIX',
      'Nubank',
      'Itaú Unibanco',
      'Banco do Brasil',
      'Bradesco',
      'PicPay',
      'MoneyGram Access',
    ],
    feeBps: 55,
    settlementMode: 'arc_fx_bridge',
  },
  GT: {
    countryCode: 'GT',
    countryName: 'Guatemala',
    receiveCurrency: 'GTQ',
    deliveryRails: ['bank_deposit', 'cash_pickup'],
    anchorDomains: ['stellar.moneygram.com'],
    supportedBanksOrWallets: [
      'Banrural',
      'Banco Industrial',
      'BAC Credomatic GT',
      'Banco G&T Continental',
      'MoneyGram Access',
    ],
    feeBps: 65,
    settlementMode: 'stellar_sep24_anchor',
  },
  HN: {
    countryCode: 'HN',
    countryName: 'Honduras',
    receiveCurrency: 'HNL',
    deliveryRails: ['bank_deposit', 'mobile_wallet', 'cash_pickup'],
    anchorDomains: ['stellar.moneygram.com'],
    supportedBanksOrWallets: [
      'Banco Atlántida',
      'Banco Ficohsa',
      'BAC Credomatic HN',
      'Tigo Money HN',
      'MoneyGram Access',
    ],
    feeBps: 70,
    settlementMode: 'stellar_sep24_anchor',
  },
  SV: {
    countryCode: 'SV',
    countryName: 'El Salvador',
    receiveCurrency: 'USD',
    deliveryRails: ['bank_deposit', 'mobile_wallet', 'cash_pickup'],
    anchorDomains: ['stellar.moneygram.com'],
    supportedBanksOrWallets: [
      'Banco Agrícola',
      'BAC Credomatic SV',
      'Banco Davivienda SV',
      'Tigo Money SV',
      'MoneyGram Access',
    ],
    feeBps: 40,
    settlementMode: 'stellar_usdc_1to1',
  },
  DO: {
    countryCode: 'DO',
    countryName: 'Dominican Republic',
    receiveCurrency: 'DOP',
    deliveryRails: ['bank_deposit', 'cash_pickup'],
    anchorDomains: ['stellar.moneygram.com'],
    supportedBanksOrWallets: [
      'Banreservas',
      'Banco Popular Dominicano',
      'Banco BHD',
      'MoneyGram Access',
    ],
    feeBps: 65,
    settlementMode: 'stellar_sep24_anchor',
  },
  NI: {
    countryCode: 'NI',
    countryName: 'Nicaragua',
    receiveCurrency: 'NIO',
    deliveryRails: ['bank_deposit', 'cash_pickup'],
    anchorDomains: ['stellar.moneygram.com'],
    supportedBanksOrWallets: [
      'LAFISE Bancentro',
      'BAC Credomatic NI',
      'Banpro',
      'MoneyGram Access',
    ],
    feeBps: 75,
    settlementMode: 'stellar_sep24_anchor',
  },
  PE: {
    countryCode: 'PE',
    countryName: 'Peru',
    receiveCurrency: 'PEN',
    deliveryRails: ['bank_deposit', 'mobile_wallet', 'cash_pickup'],
    anchorDomains: ['anclap.com', 'stellar.moneygram.com'],
    supportedBanksOrWallets: ['BCP', 'Interbank', 'BBVA Perú', 'Yape', 'Plin', 'MoneyGram Access'],
    feeBps: 60,
    settlementMode: 'stellar_sep24_anchor',
  },
  CR: {
    countryCode: 'CR',
    countryName: 'Costa Rica',
    receiveCurrency: 'CRC',
    deliveryRails: ['bank_deposit', 'mobile_wallet', 'cash_pickup'],
    anchorDomains: ['stellar.moneygram.com'],
    supportedBanksOrWallets: [
      'SINPE Móvil',
      'Banco Nacional de Costa Rica',
      'Banco de Costa Rica',
      'BAC Credomatic CR',
      'MoneyGram Access',
    ],
    feeBps: 65,
    settlementMode: 'stellar_sep24_anchor',
  },
} as const;

export const SUPPORTED_REMITTANCE_COUNTRIES: readonly RemittanceCountryCode[] = Object.keys(
  CORRIDOR_CATALOG
) as RemittanceCountryCode[];

export function isRemittanceCountryCode(value: string): value is RemittanceCountryCode {
  return Object.prototype.hasOwnProperty.call(CORRIDOR_CATALOG, value);
}

export function getCorridorSpec(countryCode: RemittanceCountryCode): CorridorCatalogEntry {
  return CORRIDOR_CATALOG[countryCode];
}

export function listCorridors(): readonly CorridorCatalogEntry[] {
  return Object.values(CORRIDOR_CATALOG);
}

export interface QuoteRemittanceCorridorInput {
  readonly sendAmountCents: number;
  readonly sendCurrency: CorridorSendCurrency;
  readonly destinationCountry: RemittanceCountryCode;
  readonly deliveryRail?: DeliveryRail;
  readonly liveFxRate?: number;
  readonly now?: Date;
}

export interface RemittanceCorridorQuote {
  readonly quoteId: string;
  readonly corridor: `${'US' | 'EU'}-${RemittanceCountryCode}`;
  readonly destinationCountry: RemittanceCountryCode;
  readonly countryName: string;
  readonly deliveryRail: DeliveryRail;
  readonly sendCurrency: CorridorSendCurrency;
  readonly receiveCurrency: CorridorReceiveCurrency;
  readonly sendAmountCents: number;
  readonly feeCents: number;
  readonly feeBps: number;
  readonly fxRate: string;
  readonly receiveAmountCents: number;
  readonly requiresFxConversion: boolean;
  readonly settlementMode: CorridorSettlementMode;
  readonly anchorDomains: readonly VerifiedAnchorDomain[];
  readonly supportedBanksOrWallets: readonly string[];
  readonly expiresAt: string;
}

export function quoteRemittanceCorridor(
  input: QuoteRemittanceCorridorInput
): RemittanceCorridorQuote {
  if (!Number.isInteger(input.sendAmountCents) || input.sendAmountCents <= 0) {
    throw new Error('sendAmountCents must be a positive integer.');
  }

  const normalizedCountry = String(input.destinationCountry).trim().toUpperCase();
  if (!isRemittanceCountryCode(normalizedCountry)) {
    throw new Error(`Unsupported destination country "${String(input.destinationCountry)}".`);
  }

  const spec = CORRIDOR_CATALOG[normalizedCountry];
  const deliveryRail = input.deliveryRail ?? spec.deliveryRails[0];
  if (!spec.deliveryRails.includes(deliveryRail)) {
    throw new Error(
      `Delivery rail "${deliveryRail}" is not supported for ${spec.countryCode}. Supported rails: ${spec.deliveryRails.join(', ')}.`
    );
  }

  const requiresFxConversion = input.sendCurrency !== spec.receiveCurrency;
  let rate: number;
  if (requiresFxConversion) {
    if (
      typeof input.liveFxRate !== 'number' ||
      !Number.isFinite(input.liveFxRate) ||
      input.liveFxRate <= 0
    ) {
      throw new Error(
        `liveFxRate must be a positive finite number for cross-currency corridor ${input.sendCurrency}->${spec.receiveCurrency} (${spec.countryCode}).`
      );
    }
    rate = input.liveFxRate;
  } else if (input.liveFxRate !== undefined) {
    if (
      typeof input.liveFxRate !== 'number' ||
      !Number.isFinite(input.liveFxRate) ||
      input.liveFxRate <= 0
    ) {
      throw new Error('liveFxRate must be a positive finite number when provided.');
    }
    rate = input.liveFxRate;
  } else {
    rate = 1.0;
  }

  const feeBps = spec.feeBps;
  const feeCents = Math.max(25, Math.round((input.sendAmountCents * feeBps) / 10_000));
  const netSendCents = Math.max(0, input.sendAmountCents - feeCents);
  const receiveAmountCents = Math.round(netSendCents * rate);
  const now = input.now ?? new Date();
  const originRegion = input.sendCurrency === 'EUR' ? 'EU' : 'US';

  return {
    quoteId: `q_${spec.countryCode.toLowerCase()}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
    corridor: `${originRegion}-${spec.countryCode}`,
    destinationCountry: spec.countryCode,
    countryName: spec.countryName,
    deliveryRail,
    sendCurrency: input.sendCurrency,
    receiveCurrency: spec.receiveCurrency,
    sendAmountCents: input.sendAmountCents,
    feeCents,
    feeBps,
    fxRate: rate.toFixed(6),
    receiveAmountCents,
    requiresFxConversion,
    settlementMode: spec.settlementMode,
    anchorDomains: spec.anchorDomains,
    supportedBanksOrWallets: spec.supportedBanksOrWallets,
    expiresAt: new Date(now.getTime() + 5 * 60_000).toISOString(),
  };
}
