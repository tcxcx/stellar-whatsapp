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
}

export const CORRIDOR_CATALOG: Readonly<Record<RemittanceCountryCode, CorridorCatalogEntry>> = {
  EC: {
    countryCode: 'EC',
    countryName: 'Ecuador',
    receiveCurrency: 'USD',
    deliveryRails: ['bank_deposit', 'mobile_wallet', 'cash_pickup'],
  },
  MX: {
    countryCode: 'MX',
    countryName: 'Mexico',
    receiveCurrency: 'MXN',
    deliveryRails: ['bank_deposit', 'mobile_wallet', 'cash_pickup'],
  },
  CO: {
    countryCode: 'CO',
    countryName: 'Colombia',
    receiveCurrency: 'COP',
    deliveryRails: ['bank_deposit', 'mobile_wallet', 'cash_pickup'],
  },
  BR: {
    countryCode: 'BR',
    countryName: 'Brazil',
    receiveCurrency: 'BRL',
    deliveryRails: ['bank_deposit', 'mobile_wallet', 'cash_pickup'],
  },
  GT: {
    countryCode: 'GT',
    countryName: 'Guatemala',
    receiveCurrency: 'GTQ',
    deliveryRails: ['bank_deposit', 'cash_pickup'],
  },
  HN: {
    countryCode: 'HN',
    countryName: 'Honduras',
    receiveCurrency: 'HNL',
    deliveryRails: ['bank_deposit', 'mobile_wallet', 'cash_pickup'],
  },
  SV: {
    countryCode: 'SV',
    countryName: 'El Salvador',
    receiveCurrency: 'USD',
    deliveryRails: ['bank_deposit', 'mobile_wallet', 'cash_pickup'],
  },
  DO: {
    countryCode: 'DO',
    countryName: 'Dominican Republic',
    receiveCurrency: 'DOP',
    deliveryRails: ['bank_deposit', 'cash_pickup'],
  },
  NI: {
    countryCode: 'NI',
    countryName: 'Nicaragua',
    receiveCurrency: 'NIO',
    deliveryRails: ['bank_deposit', 'cash_pickup'],
  },
  PE: {
    countryCode: 'PE',
    countryName: 'Peru',
    receiveCurrency: 'PEN',
    deliveryRails: ['bank_deposit', 'mobile_wallet', 'cash_pickup'],
  },
  CR: {
    countryCode: 'CR',
    countryName: 'Costa Rica',
    receiveCurrency: 'CRC',
    deliveryRails: ['bank_deposit', 'mobile_wallet', 'cash_pickup'],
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
