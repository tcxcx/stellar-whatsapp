import { activityEntry } from '@stellar-whatsapp/activity';
import { expect, test } from 'bun:test';
import { byDay, merge } from './lines';

const entry = (id: string, at: string, status: 'waiting' | 'completed' = 'completed') =>
  activityEntry.parse({
    id,
    at,
    kind: 'sent',
    status,
    state: status,
    flow: 'out',
    amountCents: -500,
    currency: 'USD',
    title: null,
    party: 'Leo',
    note: null,
    nearby: true,
    reference: 'PAS-' + id,
  });

test('a payment that lands while the list is open moves to where it landed, and nothing is lost', () => {
  const before = [
    entry('c', '2026-12-27T10:00:00Z', 'waiting'),
    entry('b', '2026-12-26T10:00:00Z'),
    entry('a', '2026-12-25T10:00:00Z'),
  ];
  const now = merge(before, [
    entry('d', '2026-12-28T09:00:00Z'),
    entry('c', '2026-12-28T10:00:00Z'),
  ]);
  expect(now.map(({ id, status }) => [id, status])).toEqual([
    ['c', 'completed'],
    ['d', 'completed'],
    ['b', 'completed'],
    ['a', 'completed'],
  ]);
});

test('payments of one day share one heading', () => {
  const noon = (day: number, id: string) => entry(id, `2025-03-0${day}T12:00:00Z`);
  const days = byDay('en', [noon(3, 'c'), noon(3, 'b'), noon(1, 'a')]);
  expect(days.map(({ title, data }) => [title, data.length])).toEqual([
    ['Monday, March 3, 2025', 2],
    ['Saturday, March 1, 2025', 1],
  ]);
});
