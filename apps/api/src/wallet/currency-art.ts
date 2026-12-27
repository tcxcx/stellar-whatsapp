export const printedNotes = {
  USD: ['usdc', 'us'],
  EUR: ['eurc', 'eu'],
  ARS: ['wars', 'ar'],
  BRL: ['wbrl', 'br'],
  CLP: ['wclp', 'cl'],
  COP: ['wcop', 'co'],
  MXN: ['wmxn', 'mx'],
  PEN: ['wpen', 'pe'],
  UYU: ['wuyu', 'uy'],
  KRW: ['krw1', 'kr'],
  CHF: ['chfau', 'ch'],
  GBP: ['gbpa', 'gb'],
  SEK: ['sekau', 'se'],
  AUD: ['audf', 'au'],
  CAD: ['cadd', 'ca'],
  JPY: ['jpyc', 'jp'],
  ZAR: ['zaru', 'za'],
  EC: ['ecuador', 'ec'],
  SV: ['salvador', 'sv'],
  XLM: ['xlm', null],
} as const;

export function currencyArt(code: string) {
  if (!Object.hasOwn(printedNotes, code)) return null;
  const [, region] = printedNotes[code as keyof typeof printedNotes];
  return {
    note: '/wallet/banknotes/' + code + '.webp',
    flag: region ? '/wallet/banknotes/' + code + '.svg' : null,
  };
}
