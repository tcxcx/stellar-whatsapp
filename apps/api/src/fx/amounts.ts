const DECIMAL = /^\d+(?:\.\d{1,18})?$/;

/** The smallest units of a positive decimal amount, or null when it needs more decimals than the asset has. */
export function decimalToMinorUnits(raw: string, decimals: number): bigint | null {
  const trimmed = raw.trim();
  if (!DECIMAL.test(trimmed)) return null;
  const [whole = '0', fraction = ''] = trimmed.split('.');
  const digits = fraction.replace(/0+$/, '');
  if (digits.length > decimals) return null;
  const units = BigInt(whole + digits.padEnd(decimals, '0'));
  return units > 0n ? units : null;
}

/** At least two decimals, and more only when the amount has them. */
export function minorUnitsToDecimal(rawMinor: string, decimals: number): string {
  const units = BigInt(rawMinor);
  if (decimals <= 0) return units.toString();
  const factor = 10n ** BigInt(decimals);
  const fraction = (units % factor).toString().padStart(decimals, '0').slice(0, 18);
  const digits = fraction.replace(/0+$/, '');
  const shortest = Math.min(2, decimals);
  return `${units / factor}.${digits.length >= shortest ? digits : fraction.slice(0, shortest)}`;
}
