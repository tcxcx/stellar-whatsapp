import { expect, test } from 'bun:test';
import { activityLine, activityText, lineTitle, type ActivityLine } from './index';

const line = (over: Partial<ActivityLine> = {}): ActivityLine =>
  activityLine.parse({
    id: 'approval:int_1',
    at: '2026-12-20T21:12:09.000Z',
    kind: 'payment',
    status: 'completed',
    state: 'confirmed',
    flow: 'out',
    amountCents: -1250,
    currency: 'USD',
    title: 'Café Luna',
    party: 'Café Luna',
    note: 'Coffee and pastries',
    nearby: false,
    reference: 'PAS-1A2B3C4D',
    ...over,
  });
test('each language has its own words, and a title falls back to what the record is', () => {
  const plain = { title: null, party: null, note: null } as const;
  expect(lineTitle('es', line({ kind: 'split', title: 'Dinner', party: 'Diego' }))).toBe('Dinner');
  expect(activityText.es.kinds.split).toBe('Cuenta dividida');
  expect(lineTitle('en', line({ ...plain, kind: 'savings', amountCents: -10000 }))).toBe(
    'Moved to savings'
  );
  expect(lineTitle('en', line({ ...plain, kind: 'savings', amountCents: 10000 }))).toBe(
    'Taken out of savings'
  );
  expect(lineTitle('pt', line({ ...plain, kind: 'cash_out' }))).toBe('Saque em dinheiro');
  expect(lineTitle('en', line({ ...plain, kind: 'received', party: 'Diego' }))).toBe('Diego');
  const received = { amountCents: 4260, currency: 'EUR' };
  expect(lineTitle('es', line({ ...plain, kind: 'exchange', received }))).toBe(
    'Dólares estadounidenses a euros'
  );
});
