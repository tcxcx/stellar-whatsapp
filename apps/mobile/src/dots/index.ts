import { ADVANCE, GLYPHS, RADIUS } from './table';

const TRACKING = -0.04;
const LIMIT = 46;

export type Dot = { readonly x: number; readonly y: number; readonly seed: number };
export type DotText = {
  readonly dots: readonly Dot[];
  readonly width: number;
  readonly radius: number;
};

export function money(cents: number, currency: 'USD' | 'EUR', decimal: '.' | ',' = '.') {
  const [whole, part] = (cents / 100).toFixed(2).split('.');
  const group = decimal === ',' ? '.' : ',';
  const grouped = whole!.replace(/\B(?=(\d{3})+$)/g, group);
  return `${currency === 'USD' ? '$' : '€'}${grouped}${decimal}${part}`;
}

/** Dot centres around (0, 0), at the largest size that fits `maxWidth`. */
export function layoutDots(text: string, maxWidth: number): DotText {
  const chars = [...text];
  const ems = chars.length * ADVANCE + (chars.length - 1) * TRACKING - 0.1;
  const size = Math.min(LIMIT, maxWidth / ems);
  const dots = chars.flatMap((char, column) => {
    const glyph = GLYPHS[char];
    if (!glyph) throw new Error(`No dots for "${char}"`);
    return glyph.map(([x, y], row) => ({
      x: (column * (ADVANCE + TRACKING) + x - ems / 2) * size,
      y: (0.3 - y) * size,
      seed: Math.abs(Math.sin(column * 12.9898 + row * 78.233) * 43758.5453) % 1,
    }));
  });
  return { dots, width: ems * size, radius: RADIUS * size };
}
