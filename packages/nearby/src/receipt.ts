import { receipt, type Receipt } from './split';

/** What a printed row is. A model may name the kind, but only this file reads an amount. */
export const ROW_KINDS = {
  title: 'the name of the restaurant or shop',
  item: 'a dish or product that was bought',
  subtotal: 'a sum before tax, tip or charges',
  tax: 'tax, such as VAT, IVA or GST',
  tip: 'a tip that was charged, not a suggested one',
  fee: 'a service, cover or delivery charge',
  discount: 'a discount, coupon or promotion',
  total: 'the final amount to pay',
  payment: 'card or cash paid, or change given',
  other: 'anything else, such as an address, a unit price or a suggested tip',
} as const;
export type RowKind = keyof typeof ROW_KINDS;

export interface ReceiptLabels {
  /** One for each row of the text, in order. Null leaves that row to the keyword rules. */
  readonly kinds?: readonly (RowKind | null)[];
  /** Used only when no row says which currency it is. */
  readonly currency?: string | null;
}

interface Line {
  readonly kind: RowKind | null;
  text: string;
  /** The row without its amounts. */
  label: string;
  cents: number | null;
}

const CODES = 'USD|EUR|GBP|MXN|ARS|BRL|COP|CLP|PEN|UYU|CAD|AUD|JPY|CNY|KRW';
const SIGN = `(?:US\\$|U\\$S|R\\$|[SB]/\\.?|[$€£¥₹₩]|\\b(?:${CODES}))`;
const signBefore = new RegExp(`${SIGN}\\s*$`);
const signTouching = new RegExp(`${SIGN}$`);
const signAfter = new RegExp(`^\\s*${SIGN}`);
const printedCode = new RegExp(`\\b(${CODES})\\b`);
const printedCodes = new RegExp(printedCode, 'g');
/** A plain "$" is missing here because many countries print it. */
const clearSigns: readonly (readonly [RegExp, string])[] = [
  [/US\$|U\$S/, 'USD'],
  [/€/, 'EUR'],
  [/£/, 'GBP'],
  [/₹/, 'INR'],
  [/₩/, 'KRW'],
  [/R\$\s*\d/, 'BRL'],
  [/\bS\/\.?\s*\d/, 'PEN'],
];

/** The first match wins, so "Neto a pagar" is a total and "Total HT" is not. */
const words: readonly (readonly [RowKind, RegExp])[] = [
  ['other', /suggest|sugerid/],
  ['total', /a pagar|à payer|zu zahlen|te betalen|amount due|balance due/],
  [
    'subtotal',
    /sub\s*-?\s*total|zwischensumme|sous-total|subtotaal|total ht|base imponible|imponibile|\bnett?o\b/,
  ],
  [
    'tax',
    /\b(tax(es)?|vat|iva|gst|hst|pst|tva|mwst|btw|ivu|itbms|igv|impuestos?|impostos?|imposta)\b/,
  ],
  ['tip', /\b(tips?|gratuity|propina|gorjeta|pourboire|trinkgeld|mancia|fooi)\b/],
  ['discount', /discount|descuento|desconto|coupon|cup[oó]n|promo|remise|rabatt|sconto|korting/],
  ['total', /\b(totale?|totaal|importe|summe|gesamt(betrag)?|balance)\b/],
  [
    'payment',
    /\b(card|visa|mastercard|amex|cash|change|efectivo|tarjeta|vuelto|cambio|troco|paid|auth)\b/,
  ],
  ['fee', /service|servicio|servi[cç]o|servizio|cubierto|couvert|copert[oi]|delivery|\bfees?\b/],
];

/** "1,234.56", "1.234,56" and "21.000" in hundredths. Null when it is not clearly money. */
function toCents(token: string, hasSign: boolean) {
  const decimal = token.match(/^(\d+|\d{1,3}(?:[.,']\d{3})+)[.,](\d{2})$/);
  if (decimal) return Number(decimal[1]!.replace(/\D/g, '')) * 100 + Number(decimal[2]);
  if (/^[1-9]\d{0,2}(?:[.,']\d{3})+$/.test(token)) return Number(token.replace(/\D/g, '')) * 100;
  return hasSign && /^\d+$/.test(token) ? Number(token) * 100 : null;
}

/** The last amount on a row, because receipts print the price of the line on the right. */
function lastAmount(row: string) {
  let found: { cents: number; start: number } | null = null;
  for (const match of row.matchAll(/\d[\d.,']*\d|\d/g)) {
    const before = row.slice(0, match.index);
    const after = row.slice(match.index + match[0].length);
    if (/[\w/:#*.]$/.test(before) && !signTouching.test(before)) continue;
    if (/^(?:[/:]|\s*%|\s*(?:kg|g|lb|oz|l|cl|ml)\b)/i.test(after)) continue;
    const sign = before.match(signBefore);
    const cents = toCents(match[0], sign !== null || signAfter.test(after));
    if (cents === null) continue;
    const start = sign?.index ?? match.index;
    const lead = row.slice(0, start);
    const isNegative = /(?:^|\s)-$/.test(lead) || /[-(]$/.test(before) || /^-(?:\s|$)/.test(after);
    found = {
      cents: isNegative ? -cents : cents,
      start: start - (/[-(]$/.test(lead) ? 1 : 0),
    };
  }
  return found;
}

/** A zero with a dot or a stroke can come back as another sign. Inside an amount it is a zero. */
const MARKED_ZERO = /[OoØø₴]/g;
const amountWithMarks = /(?<![\p{L}\d])[\dOoØø₴]+[.,][\dOoØø₴]{2}(?![\p{L}\d])/gu;
const withPlainZeros = (row: string) =>
  row.replace(amountWithMarks, (amount) =>
    /\d/.test(amount) ? amount.replace(MARKED_ZERO, '0') : amount
  );

/** Flattens Markdown and HTML tables to one row per line of the receipt. */
function toRows(text: string, kinds: ReceiptLabels['kinds'] = []) {
  return text.split('\n').flatMap((source, at) =>
    source
      .replace(/<\/?(?:tr|p|div|h\d|table)\b[^>]*>|<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/(\d)[\u00a0\u202f](?=\d{3}(?!\d))/g, '$1')
      .replace(/\\([^\w\s])/g, '$1')
      .split('\n')
      .map((row) => ({
        kind: kinds[at] ?? null,
        text: withPlainZeros(row)
          .replace(/^\s*#+\s|\*\*|__|`|\||[.·_-]{2,}|…/g, ' ')
          .replace(/\s+/g, ' ')
          .trim(),
      }))
      .filter((row) => /[\p{L}\d]/u.test(row.text))
  );
}

function toLines(text: string, kinds: ReceiptLabels['kinds']) {
  const lines: Line[] = [];
  let prices: Line[] = [];
  // A price column can be read after the names. The last names get the prices, in order.
  const attachPrices = () => {
    let names = 0;
    while (names < prices.length && lines.at(-1 - names)?.cents === null) names += 1;
    const start = lines.length - names;
    prices.forEach((price, i) => {
      const line = i < names ? lines[start + i] : undefined;
      if (!line) lines.push(price);
      else {
        const count = price.text.match(/^(\d{1,2})\s*[x×@]/i)?.[1];
        if (count) line.label = count + ' ' + line.label;
        line.text += ' ' + price.text;
        line.cents = price.cents;
      }
    });
    prices = [];
  };
  for (const { kind, text: row } of toRows(text, kinds)) {
    const found = lastAmount(row);
    const left = found ? row.slice(0, found.start) : row;
    const beside = /\p{L}/u.test(left) ? left : row.replace(printedCodes, '');
    // Drops a unit price left of the line's own, so "3 Lemonade 4.50" becomes "3 Lemonade".
    const label = beside
      .replace(
        /^[\s\d.,$]+[.,]\d{2}\s+|\s*@\s*[$€£]?\d+[.,]\d{2}|(?:\s*[$€£]?\d+[.,]\d{2})+\s*$/g,
        ''
      )
      .trim();
    if (found && !/\p{L}{2}/u.test(label)) {
      prices.push({ kind, text: row, label: row, cents: found.cents });
      continue;
    }
    attachPrices();
    lines.push({ kind, text: row, label: label || row, cents: found?.cents ?? null });
  }
  attachPrices();
  return lines;
}

const kindFromWords = ({ label, cents }: Line) => {
  const row = label.toLowerCase();
  return cents === null ? null : (words.find(([, pattern]) => pattern.test(row))?.[0] ?? null);
};

/**
 * A bill lists what was bought, then what was added to it, then the total, then how it was paid. So
 * a row that no word explains is a dish, a charge or neither, depending on where it is printed.
 */
function kindsFromOrder(lines: readonly Line[], said: readonly (RowKind | null)[]): RowKind[] {
  const total = said.lastIndexOf('total');
  const end = total < 0 ? lines.length : total;
  const subtotal = said.lastIndexOf('subtotal', end);
  return lines.map(({ label, cents }, i) => {
    if (i > end) return 'other';
    if (said[i]) return said[i];
    if ((cents ?? 0) < 0) return 'discount';
    if (!/\p{L}/u.test(label)) return 'other';
    return subtotal >= 0 && i > subtotal ? 'fee' : 'item';
  });
}

/** Some bills call their subtotal "Items" or "Food & Bev". It is the row that repeats the sum above. */
function findSubtotal(lines: readonly Line[], kinds: readonly RowKind[]) {
  let above = 0;
  let dishes = 0;
  let found = -1;
  lines.forEach(({ cents }, i) => {
    if (cents === null || (kinds[i] !== 'item' && kinds[i] !== 'discount')) return;
    if (dishes > 1 && cents === above) found = i;
    above += kinds[i] === 'item' ? cents : -Math.abs(cents);
    dishes += Number(kinds[i] === 'item');
  });
  return found;
}

/** Every way to read the rows that is worth adding up, the most trusted first. */
function kindsToTry(lines: readonly Line[]): RowKind[][] {
  const said = lines.map(kindFromWords);
  const plain = kindsFromOrder(lines, said);
  const subtotal = findSubtotal(lines, plain);
  const firstSum = said.findIndex((kind) => kind === 'subtotal' || kind === 'total');
  return [
    lines.map(({ kind }, i) => kind ?? plain[i]!),
    plain,
    kindsFromOrder(
      lines,
      said.map((kind, i) => (i === subtotal ? 'subtotal' : kind))
    ),
    // A dish can be named after a charge, like "Tip Top Bread".
    kindsFromOrder(
      lines,
      said.map((kind, i) => (i < firstSum ? null : kind))
    ),
  ];
}

/** Most bills are printed in capitals, which read as shouting. An acronym such as "BBQ" stays. */
const calm = (name: string) =>
  /\p{Ll}/u.test(name)
    ? name
    : name.replace(/\p{Lu}{2,}(?:['’]\p{Lu}(?!\p{Lu}))?/gu, (word) =>
        /[AEIOUÁÉÍÓÚÜ]/.test(word) ? word[0] + word.slice(1).toLowerCase() : word
      );

function nameAndQuantity(label: string) {
  const match =
    label.match(/^(\d{1,2})\s*[x×]?\s+(?!(?:oz|lb|kg|g|l|cl|ml|cm|in)\b)(?=\p{L})/iu) ??
    label.match(/(?:^|\s)[x×]\s*(\d{1,2})\b/iu) ??
    label.match(/\s*\b(\d{1,2})\s*[x×]\s*$/iu);
  const name = match ? label.replace(match[0], ' ').trim() : label;
  return {
    name: calm((name.replace(/[\s.:·-]+$/, '') || label).slice(0, 80).trim()),
    quantity: Number(match?.[1]) || 1,
  };
}

const BALANCED = 2;
/** The score of a reading that agrees with the printed total and the printed subtotal. */
const BOTH_SUMS = BALANCED + 1;

function addUp(lines: readonly Line[], kinds: readonly RowKind[]) {
  const priced = lines.flatMap(({ label, cents }, i) => {
    if (cents === null) return [];
    // Nobody can be asked for a row that costs nothing or takes money off.
    const kind = kinds[i] === 'item' && cents <= 0 ? 'discount' : kinds[i];
    return [{ id: String(i), label, kind, cents: Math.abs(cents) }];
  });
  const of = (kind: RowKind) => priced.filter((row) => row.kind === kind);
  const sum = (kind: RowKind) => of(kind).reduce((all, { cents }) => all + cents, 0);
  const items = of('item').map(({ id, label, cents }) => ({
    id,
    ...nameAndQuantity(label),
    cents,
  }));
  const taxCents = sum('tax');
  const tipCents = sum('tip');
  const feesCents = sum('fee');
  const discountCents = sum('discount');
  const beforeTax = sum('item') + tipCents + feesCents - discountCents;
  const totals = of('total').map(({ cents }) => cents);
  const printed =
    totals.find((cents) => cents === beforeTax + taxCents) ??
    totals.find((cents) => cents === beforeTax);
  const balanced = items.length > 0 && printed !== undefined;
  const totalCents = printed ?? (totals.length ? Math.max(...totals) : beforeTax + taxCents);
  const matchesSubtotal = of('subtotal').some(
    ({ cents }) => cents === sum('item') || cents === sum('item') - discountCents
  );
  return {
    score: Number(balanced) * BALANCED + Number(matchesSubtotal),
    /** What the rows lack to reach the total, with tax on top of the prices and with it inside. */
    missing: [totalCents - beforeTax - taxCents, totalCents - beforeTax],
    reading: {
      items,
      // Tax that is already inside the prices is not one more thing to pay.
      taxCents: totalCents === beforeTax ? 0 : taxCents,
      tipCents,
      feesCents,
      discountCents,
      totalCents,
      balanced,
    },
  };
}

const isOneDigitOff = (cents: number, other: number) => {
  if (other <= 0) return false;
  const width = Math.max(cents, other).toString().length;
  const others = String(other).padStart(width, '0');
  return (
    [...String(cents).padStart(width, '0')].filter((digit, i) => digit !== others[i]).length === 1
  );
};

/** The same amount is printed again, where a zero may look like an 8 but never an 8 like a zero. */
const repeats = ({ cents }: Line, printed: number) => {
  const digits = String(printed);
  const again = String(cents);
  return (
    again.length === digits.length &&
    [...again].every((digit, i) => digit === digits[i] || digit + digits[i] === '80')
  );
};

/**
 * Many tills print a dot inside a zero, and a camera takes it for an 8. When changing one digit on
 * the whole bill makes both printed sums right, and no other digit does, that digit was misread.
 */
function withoutMisreadDigit(lines: readonly Line[], tries: readonly (readonly RowKind[])[]) {
  const found = new Map<string, ReturnType<typeof addUp>>();
  for (const kinds of tries) {
    const { missing } = addUp(lines, kinds);
    lines.forEach((line, at) => {
      const cents = line.cents ?? 0;
      if (kinds[at] === 'total' && lines.some((other, i) => i !== at && repeats(other, cents)))
        return;
      for (const by of missing.flatMap((off) => [off, -off])) {
        if (!isOneDigitOff(Math.abs(cents), Math.abs(cents) + by)) continue;
        const right = (cents < 0 ? -1 : 1) * (Math.abs(cents) + by);
        const mended = addUp(
          lines.map((other, i) => (i === at ? { ...line, cents: right } : other)),
          kinds
        );
        if (mended.score === BOTH_SUMS) found.set(`${at} ${right}`, mended);
      }
    });
  }
  return found.size === 1 ? [...found.values()][0] : undefined;
}

function printedCurrency(text: string) {
  return text.match(printedCode)?.[1] ?? clearSigns.find(([sign]) => sign.test(text))?.[1] ?? null;
}

/**
 * Reads the printed rows of a bill, one per line with each name and its price on the same row. Null
 * means that nothing on it has a price. The labels can come from a model, so the arithmetic decides
 * between them and the rules here.
 */
export function readReceipt(text: string, labels: ReceiptLabels = {}): Receipt | null {
  const lines = toLines(text, labels.kinds);
  const tries = kindsToTry(lines);
  const best = tries
    .map((kinds) => addUp(lines, kinds))
    .reduce((first, next) => (next.score > first.score ? next : first));
  const { reading } = (best.score < BALANCED && withoutMisreadDigit(lines, tries)) || best;
  const named = lines.find(({ kind }) => kind === 'title') ?? lines[0];
  const checked = receipt.safeParse({
    title: named?.cents === null ? calm(named.text.slice(0, 80)) : null,
    currency: printedCurrency(lines.map((line) => line.text).join('\n')) ?? labels.currency ?? null,
    ...reading,
  });
  return checked.success ? checked.data : null;
}
