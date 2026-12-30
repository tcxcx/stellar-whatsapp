import { expect, test } from 'bun:test';
import { meetingCommand, signalToUuid, uuidToSignal } from './index';

test('a signal survives the trip through a Bluetooth service UUID', () => {
  const beacon = '0123456789abcdef01234567';
  expect(signalToUuid({ kind: 'person', beacon })).toBe('50415349-0123-4567-89AB-CDEF01234567');
  for (const kind of ['person', 'table', 'echo'] as const)
    expect(uuidToSignal(signalToUuid({ kind, beacon }))).toEqual({ kind, beacon });
});

test('other Bluetooth devices are ignored', () => {
  expect(uuidToSignal('0000180F-0000-1000-8000-00805F9B34FB')).toBeNull();
  expect(uuidToSignal('180F')).toBeNull();
  expect(uuidToSignal('50415300-0123-4567-89AB-CDEF01234567')).toBeNull();
});

test('a command cannot name its own recipient', () => {
  const beacon = '0123456789abcdef01234567';
  expect(meetingCommand.safeParse({ op: 'join', beacon }).success).toBe(true);
  expect(meetingCommand.safeParse({ op: 'join', beacon, recipient: 'G...' }).success).toBe(false);
});
