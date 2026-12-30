import { expect, test } from 'bun:test';
import type { BeaconErrorCode } from '../modules/nearby-beacon';
import { type RadioProblem, radioProblem } from './radio-problem';
import { wordsFor } from './meeting/words';
import { WORDS } from './words';

const sending: Record<BeaconErrorCode, RadioProblem | null> = {
  ERR_BEACON_BAD_UUID: 'failed',
  ERR_BEACON_NOT_READY: 'failed',
  ERR_BEACON_DENIED: 'denied',
  ERR_BEACON_OFF: 'off',
  ERR_BEACON_UNSUPPORTED: 'unsupported',
  ERR_BEACON_LOCATION_OFF: 'location_off',
  ERR_BEACON_STOPPED: null,
  ERR_BEACON_FAILED: 'failed',
};

test('every Bluetooth error has its own answer, and our own stop is not an error', () => {
  for (const [code, problem] of Object.entries(sending))
    expect(radioProblem({ code }, false)).toBe(problem);
  expect(radioProblem(new Error('unknown'), false)).toBe('failed');
});

test('a phone that cannot broadcast is told it can still send', () => {
  const problem = radioProblem({ code: 'ERR_BEACON_UNSUPPORTED' }, true)!;
  expect(problem).toBe('cannot_receive');
  const words = wordsFor(WORDS.en, { at: 'radio_blocked', run: 1, problem, retry: null });
  expect(words.join(' ')).toContain('can still send');
});
