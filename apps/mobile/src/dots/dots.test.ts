import { expect, test } from 'bun:test';
import { layoutDots, money } from './index';

test('amounts are written with their sign, grouping and cents', () => {
  expect(money(2_500, 'USD')).toBe('$25.00');
  expect(money(5, 'EUR')).toBe('€0.05');
  expect(money(123_456_789, 'USD')).toBe('$1,234,567.89');
});

test('an amount is centred and fits its width', () => {
  for (const text of ['$5.00', '$25.00', '$1,234.56']) {
    const { dots, radius } = layoutDots(text, 150);
    const xs = dots.map((dot) => dot.x);
    const left = Math.min(...xs) - radius;
    const right = Math.max(...xs) + radius;
    expect(right - left).toBeLessThanOrEqual(150.5);
    expect(Math.abs(left + right)).toBeLessThan(4);
  }
});

test('digits that must not be confused have different dots', () => {
  const shapes = [...'0123456789'].map((digit) =>
    JSON.stringify(layoutDots(digit, 150).dots.map(({ x, y }) => [x.toFixed(2), y.toFixed(2)]))
  );
  expect(new Set(shapes).size).toBe(10);
});
