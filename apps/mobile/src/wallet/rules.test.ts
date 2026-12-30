import { expect, test } from 'bun:test';
import { heard, placeOf } from './rules';

const origin = 'https://wallet.example';
const page = `${origin}/wallet/phone?lang=es`;
const say = (message: unknown, from = page) => heard(origin, from, JSON.stringify(message));

test('a split can start from the phone URL or the origin Android reports', () => {
  const split = { type: 'split', splitId: null } as const;
  for (const source of [origin, origin + '/', `${page}&view=home`])
    expect(say(split, source)).toEqual(split);
  const otherPages = [
    '/wallet/',
    '/wallet/phone-preview',
    '/wallet/phone/other',
    '/privacy',
    '/?view=home',
  ];
  for (const path of otherPages) expect(say(split, origin + path)).toBeNull();
});

test('only the wallet page is heard, and only in words that both sides know', () => {
  const open = { type: 'open', url: `${origin}/approve/i1?token=t` } as const;
  expect(say(open)).toEqual(open);
  expect(say(open, 'https://wallet.example.evil.example/wallet/phone')).toBeNull();
  expect(say(open, 'https://wallet.example@evil.example/wallet/phone')).toBeNull();
  expect(say(open, 'about:blank')).toBeNull();
  expect(say({ type: 'pay', amountCents: 100 })).toBeNull();
  const nearby = {
    type: 'nearby' as const,
    to: 'send' as const,
    funds: [],
    drop: { x: 60, y: 500 },
  };
  expect(say(nearby)).toEqual(nearby);
  expect(say({ ...nearby, amountCents: 100 })).toBeNull();
  expect(heard(origin, page, 'not a message')).toBeNull();
});

test('an approval opens as one only at the wallet itself', () => {
  const kind = (url: string) => placeOf(origin, url)?.kind ?? null;
  expect(kind(`${origin}/approve/i1?token=t`)).toBe('approval');
  expect(kind('https://evil.example/approve/i1')).toBe('site');
  expect(kind('https://wallet.example@evil.example/approve/i1')).toBe('site');
  expect(kind(`${origin}/privacy?lang=es`)).toBe('site');
  expect(kind('https://wa.me/15550100001?text=hola')).toBe('chat');
  for (const url of [
    'http://wallet.example/approve/i1',
    'javascript:alert(1)',
    'file:///etc/hosts',
    'pasillo://nearby',
    'tel:911',
    'not an address',
  ])
    expect(kind(url)).toBeNull();
});
