import { expect, test } from 'bun:test';
import {
  bill,
  type HostView,
  isWaiting,
  MAX_SEATS,
  progressOf,
  sharesOf,
  splitCommand,
} from './index';

const line = (id: string, cents: number) => ({ id, name: id, quantity: 1, cents });
const dinner = {
  items: [line('pasta', 1_800), line('steak', 2_600), line('wine', 1_500)],
  totalCents: 7_020,
};
const paid = (result: ReturnType<typeof sharesOf>) =>
  Object.values(result.shares).reduce((sum, cents) => sum + cents, result.openCents);

test('each person pays for what they had, with their part of the tax and tip', () => {
  const picks = { pasta: ['ana'], steak: ['leo'], wine: ['ana', 'leo'] };
  const result = sharesOf(dinner, 'items', picks, ['ana', 'leo']);
  expect(result).toEqual({ shares: { ana: 3_034, leo: 3_986 }, openCents: 0 });
});

test('an item nobody picked stays open instead of being charged to someone', () => {
  const result = sharesOf(dinner, 'items', { pasta: ['ana'], steak: ['leo'] }, ['ana', 'leo']);
  expect(result.openCents).toBe(1_785);
  expect(paid(result)).toBe(7_020);
});

test('cash and payments count as back, and whoever owes nothing is not waited for', () => {
  type Seats = Parameters<typeof progressOf>[0]['seats'];
  const progress = (...others: [HostView['seats'][number]['state'], number][]) => {
    const seats = others.map(([state, shareCents]) => ({ via: 'link', state, shareCents }));
    return progressOf({
      seats: [{ via: 'host', state: 'seated', shareCents: 900 }, ...seats] as Seats,
    });
  };
  const asked = { askedCents: 1_200, backCents: 700, settled: false };
  expect(progress(['paid', 400], ['cash', 300], ['submitted', 500])).toEqual(asked);
  expect(progress(['paid', 400], ['cash', 300], ['stopped', 500])).toEqual(asked);
  expect(progress(['paid', 400], ['cash', 300], ['asked', 0])).toEqual({
    askedCents: 700,
    backCents: 700,
    settled: true,
  });
});

test('a bill stops waiting for its host once it closes, and for a guest once they paid', () => {
  expect(isWaiting({ role: 'host', state: 'gathering' })).toBe(true);
  expect(isWaiting({ role: 'host', state: 'requested' })).toBe(true);
  expect(isWaiting({ role: 'host', state: 'closed' })).toBe(false);
  const waits = (state: HostView['seats'][number]['state']) =>
    isWaiting({ role: 'guest', state: 'requested', seat: { state } });
  expect(waits('asked')).toBe(true);
  expect(waits('submitted')).toBe(true);
  expect(waits('paid')).toBe(false);
  expect(waits('cash')).toBe(false);
});

test('someone who left the table is not charged for their old picks', () => {
  const picks = { pasta: ['ana'], steak: ['leo'], wine: ['ana', 'leo'] };
  const result = sharesOf(dinner, 'items', picks, ['ana']);
  expect(result.shares).toEqual({ ana: 3_926 });
  expect(paid(result)).toBe(7_020);
});

test('an equal split ignores the picks and gives odd cents to the first seats', () => {
  const bill = { items: [line('total', 1_000)], totalCents: 1_000 };
  const { shares } = sharesOf(bill, 'equal', { total: ['leo'] }, ['ana', 'leo', 'maya']);
  expect(shares).toEqual({ ana: 334, leo: 333, maya: 333 });
});

test('shares add up to the exact total for any table', () => {
  let seed = 7;
  const next = (below: number) => (seed = (seed * 48_271) % 2_147_483_647) % below;
  for (let round = 0; round < 400; round++) {
    const seats = Array.from({ length: 1 + next(MAX_SEATS) }, (_, i) => `seat${i}`);
    const items = Array.from({ length: 1 + next(12) }, (_, i) =>
      line(`item${i}`, 1 + next(90_000))
    );
    const picks = Object.fromEntries(
      items.map(({ id }) => [id, seats.filter(() => next(3) === 0)])
    );
    const sum = items.reduce((all, { cents }) => all + cents, 0);
    const totalCents = Math.max(1, sum + next(5_000) - 1_500);
    for (const mode of ['items', 'equal'] as const) {
      const result = sharesOf({ items, totalCents }, mode, picks, seats);
      expect(paid(result)).toBe(totalCents);
      expect(Object.values(result.shares).every((cents) => cents >= 0)).toBe(true);
      if (mode === 'equal') expect(result.openCents).toBe(0);
    }
  }
});

test('a bill cannot list the same item twice, and a request must carry the shares the host saw', () => {
  const base = {
    title: 'Dinner',
    currency: 'USD',
    taxCents: 0,
    tipCents: 0,
    feesCents: 0,
    discountCents: 0,
  };
  const twice = { ...base, items: [line('a', 1), line('a', 2)], totalCents: 3 };
  expect(bill.safeParse(twice).success).toBe(false);
  const once = { ...base, items: [line('a', 1)], totalCents: 1 };
  expect(bill.safeParse({ ...once, title: null }).success).toBe(true);
  expect(bill.safeParse({ ...once, title: ' ' }).success).toBe(false);
  const splitId = 'sp_00000000-0000-4000-8000-000000000001';
  const request = { op: 'request', splitId, mode: 'equal', picks: {} };
  expect(splitCommand.safeParse(request).success).toBe(false);
  expect(splitCommand.safeParse({ ...request, shares: {} }).success).toBe(true);
});
