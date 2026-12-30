import { expect, test } from 'bun:test';
import { initialsOf, phoneFrom } from './people';

test('people get one letter, and more only when two would look the same', () => {
  expect(initialsOf(['maya', 'Leo', 'Álvaro'])).toEqual(['M', 'L', 'Á']);
  expect(initialsOf(['Maya', 'Mateo', 'Leo'])).toEqual(['M1', 'M2', 'L']);
  expect(initialsOf(['Maya', 'Milo'])).toEqual(['Ma', 'Mi']);
  expect(initialsOf(['Ana', 'Ana'])).toEqual(['A1', 'A2']);
});

test.each([
  ['+593 99 123 4567', '+593991234567'],
  ['0034 612-345-678', '+34612345678'],
  ['+1 (512) 555-0100', '+15125550100'],
  ['593 99 123 4567', '+593991234567'],
  ['099 123 4567', null],
  ['+12', null],
  ['', null],
])('reads the phone number %p as %p', (text, phone) => {
  expect(phoneFrom(text)).toBe(phone);
});
