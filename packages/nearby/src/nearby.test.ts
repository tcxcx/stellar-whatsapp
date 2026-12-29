import { expect, test } from 'bun:test';
import { beaconToUuid, meetingCommand, uuidToBeacon } from './index';

test('a beacon survives the trip through a Bluetooth service UUID', () => {
  const beacon = '0123456789abcdef01234567';
  expect(beaconToUuid(beacon)).toBe('50415349-0123-4567-89AB-CDEF01234567');
  expect(uuidToBeacon('50415349-0123-4567-89AB-CDEF01234567')).toBe(beacon);
});

test('other Bluetooth devices are ignored', () => {
  expect(uuidToBeacon('0000180F-0000-1000-8000-00805F9B34FB')).toBeNull();
  expect(uuidToBeacon('180F')).toBeNull();
});

test('a command cannot name its own recipient', () => {
  const beacon = '0123456789abcdef01234567';
  expect(meetingCommand.safeParse({ op: 'join', beacon }).success).toBe(true);
  expect(meetingCommand.safeParse({ op: 'join', beacon, recipient: 'G...' }).success).toBe(false);
});
