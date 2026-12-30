import { expect, test } from 'bun:test';
import { join } from 'node:path';
import type { HostView } from '../../packages/nearby/src/split';
import { webDependencies } from './export';

const { outputs } = await Bun.build({
  entrypoints: [join(import.meta.dir, 'testing/screens.tsx')],
  target: 'bun',
  plugins: [webDependencies],
});
const url = URL.createObjectURL(outputs[0]!);
const { markup, show, walletView } = (await import(url)) as typeof import('./testing/screens');
URL.revokeObjectURL(url);

const host: HostView['seats'][number] = {
  seatId: 'st_00000000-0000-0000-0000-000000000001',
  name: 'Alex',
  via: 'host',
  phoneEnding: '01',
  isYou: true,
  isNew: false,
  state: 'seated',
  shareCents: null,
  letGoAt: null,
  messageUrl: null,
};
const guest = {
  ...host,
  seatId: 'st_00000000-0000-0000-0000-000000000002',
  name: 'Noa',
  phoneEnding: '02',
  via: 'contact' as const,
  isYou: false,
};
const split: HostView = {
  role: 'host',
  splitId: 'sp_00000000-0000-0000-0000-000000000001',
  state: 'gathering',
  title: 'Brunch',
  totalCents: 1001,
  currency: 'USD',
  createdAt: '2026-01-01T00:00:00.000Z',
  bill: {
    title: 'Brunch',
    totalCents: 1001,
    currency: 'USD',
    items: [{ id: 'eggs', name: 'Eggs', quantity: 1, cents: 1001 }],
    taxCents: 0,
    tipCents: 0,
    feesCents: 0,
    discountCents: 0,
  },
  seats: [host, guest],
  mode: null,
  picks: {},
  table: null,
};
test('the host sees the odd cent in their own part and reviews before asking', () => {
  const text = show('billHost', walletView(), 'en', { split });
  expect(text).toContain('Brunch');
  expect(text).toContain('$5.01');
  expect(text).toContain('$5.00');
  expect(text).toContain('Review');
  expect(text).not.toContain('Request $5.00');
});

test('only live tables offer invitations, with the same options in every language', () => {
  const table = {
    beacon: '0'.repeat(24),
    inviteUrl: 'https://wa.me/15550100001?text=Join%20ABCD2345',
    number: 234,
    expiresAt: '2099-01-01T00:00:00.000Z',
  };
  for (const lang of ['en', 'es', 'pt', 'ar'] as const) {
    const live = show('billHost', walletView(), lang, { split: { ...split, table } });
    const expired = show('billHost', walletView(), lang, {
      split: { ...split, table: { ...table, expiresAt: '2000-01-01T00:00:00.000Z' } },
    });
    expect(live).toContain('QR');
    expect(expired).not.toContain('QR');
  }
});

test('only an unpaid share offers cash and a WhatsApp handoff', () => {
  const messageUrl = 'https://wa.me/15550100002?text=Brunch';
  const screen = (state: HostView['seats'][number]['state'], link = messageUrl) =>
    markup('billHost', walletView(), 'en', {
      split: {
        ...split,
        mode: 'equal',
        state: 'requested',
        seats: [
          { ...host, shareCents: 501 },
          { ...guest, state, shareCents: 500, messageUrl: link },
        ],
      },
    });
  expect(screen('asked')).toContain('Mark paid in cash');
  expect(screen('asked')).toContain('href="' + messageUrl + '"');
  expect(screen('asked', 'https://wa.me.example.org/')).not.toContain('wa.me.example.org');
  for (const state of ['submitted', 'paid', 'cash', 'stopped'] as const) {
    expect(screen(state)).not.toContain(messageUrl);
    expect(screen(state)).not.toContain('Mark paid in cash');
  }
  expect(screen('submitted')).toContain('Processing');
  expect(screen('cash')).toContain('Paid in cash');
  expect(screen('paid')).toContain('Everyone paid');
});

test('the host can check items, adjustments and assignments after requesting or settling a bill', () => {
  const bill = {
    ...split.bill,
    items: [{ id: 'eggs', name: 'Eggs', quantity: 2, cents: 900 }],
    taxCents: 101,
  };
  for (const state of ['gathering', 'requested', 'closed'] as const) {
    const text = show('billHost', walletView(), 'en', {
      split: { ...split, bill, state, mode: 'items', picks: { eggs: [guest.seatId] } },
    });
    expect(text).toContain('2 × Eggs');
    expect(text).toContain('$1.01');
    if (state !== 'gathering') expect(text).toMatch(/2 × Eggs\s+Noa/);
  }
});
