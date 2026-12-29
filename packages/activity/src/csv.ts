import type { ActivityLine } from './index';
import { activityText, fill, lineTitle, statusText, type ActivityLanguage } from './text';

/** Amounts are kept in hundredths of every currency, including those that have no decimals. */
function decimalAmount(cents: number, currency: string) {
  let digits = 2;
  try {
    digits =
      new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
        .maximumFractionDigits ?? digits;
  } catch {
    digits = 2;
  }
  return (cents / 100).toFixed(digits);
}

/**
 * A spreadsheet runs a cell that starts with one of these characters, and names and notes come
 * from other people. Excel splits on semicolons in many regions, so one of those can start a cell.
 */
function cell(value: string) {
  const text = value
    .replace(/[\p{Cc}\u2028\u2029]+/gu, ' ')
    .trim()
    .replace(/(^|;)(\s*)([=+\-@])/g, "$1$2'$3");
  return '"' + text.replaceAll('"', '""') + '"';
}

/** The history as a spreadsheet. The mark at the start tells Excel that the text is UTF-8. */
export function csvFile({ lang, timeZone }: { lang: ActivityLanguage; timeZone: string }) {
  const text = activityText[lang];
  const date = new Intl.DateTimeFormat('sv-SE', {
    timeZone,
    dateStyle: 'short',
    timeStyle: 'short',
  });
  const money = (cents: number, currency: string) =>
    decimalAmount(cents, currency) + ' ' + currency;
  return {
    head: '\uFEFF' + Object.values(text.columns).join(',') + '\r\n',
    /** An exchange moves two currencies, so it takes two rows. */
    rows(line: ActivityLine) {
      const { received, rate, feeCents, currency, amountCents } = line;
      const done = line.status === 'completed';
      const row = (cents: number | null, unit: string, note: string) =>
        [
          cell(date.format(new Date(line.at))),
          cell(text.kinds[line.kind]),
          cell(lineTitle(lang, line)),
          cell(line.party ?? ''),
          cell(text.flows[line.flow]),
          cents === null ? '' : decimalAmount(cents, unit),
          decimalAmount(done ? (cents ?? 0) : 0, unit),
          unit,
          cell(statusText(lang, line)),
          cell(line.reference),
          cell(line.group?.id ?? ''),
          cell(note),
        ].join(',') + '\r\n';
      if (!received) return row(amountCents, currency, line.note ?? '');
      const terms = [
        fill(done ? text.got : text.forAbout, money(received.amountCents, received.currency)),
        rate && `1 ${currency} = ${rate} ${received.currency}.`,
        feeCents && fill(text.fee, money(feeCents, currency)),
      ];
      return (
        row(amountCents, currency, terms.filter(Boolean).join(' ')) +
        row(
          received.amountCents,
          received.currency,
          fill(done ? text.gave : text.forAmount, money(Math.abs(amountCents ?? 0), currency))
        )
      );
    },
  };
}
