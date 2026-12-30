import { expect, test } from 'bun:test';
import { layoutDots, money } from '../dots';
import { wordsFor } from '../meeting/words';
import { languageFor, WORDS } from '.';

test('a phone speaks the first of its languages that Pasillo knows, and English otherwise', () => {
  expect(languageFor(['es', 'en'])).toBe('es');
  expect(languageFor(['qu', 'pt', 'es'])).toBe('pt');
  expect(languageFor(['de', null])).toBe('en');
  expect(languageFor(['constructor'])).toBe('en');
  expect(languageFor([])).toBe('en');
});

test('an amount reads the way the language writes it, and every sign of it can be drawn', () => {
  const written = Object.values(WORDS).map(({ decimal }) => money(123_456_789, 'USD', decimal));
  expect(written).toEqual(['$1,234,567.89', '$1.234.567,89', '$1.234.567,89']);
  for (const { decimal } of Object.values(WORDS))
    for (const currency of ['USD', 'EUR'] as const)
      expect(layoutDots(money(123_450, currency, decimal), 150).dots.length).toBeGreaterThan(0);
});

const leo = { name: 'Leo', phoneEnding: '1102' };
const unknown = { name: null, phoneEnding: '1102' };
test('who and how much is in the question before anybody approves, in every language', () => {
  for (const words of Object.values(WORDS))
    for (const person of [leo, unknown]) {
      const amount = { cents: 2_050, currency: 'EUR' } as const;
      const [title] = wordsFor(words, {
        at: 'review',
        run: 1,
        role: 'sender',
        meetingId: 'm',
        amount,
        person,
        number: 472,
        payment: { kind: 'idle' },
      } as never);
      expect(title).toContain(money(2_050, 'EUR', words.decimal));
      expect(title).toContain(person.name ?? '1102');
    }
});

/** What the app fills in, for the texts that take more than words. */
const FILLED: Readonly<Record<string, readonly unknown[]>> = {
  '.home.have': [['{a}', '{b}']],
  '.nearby.isThis': [leo],
  '.nearby.review': ['{a}', leo],
  '.nearby.sent': ['{a}', leo],
};
function texts(value: unknown, path = ''): [path: string, text: string][] {
  if (typeof value === 'string') return [[path, value]];
  if (typeof value === 'function') return texts(value(...(FILLED[path] ?? ['{a}', '{b}'])), path);
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, item]) => texts(item, `${path}.${key}`));
}
test('no text is missing, and none names a chain, a token or an address', () => {
  for (const words of Object.values(WORDS))
    for (const [path, text] of texts(words)) {
      if (!path.includes('isBack')) expect([path, text.trim()]).not.toEqual([path, '']);
      expect(text).not.toMatch(/stellar|usdc|eurc|blockchain|token|crypto|undefined/i);
    }
});
