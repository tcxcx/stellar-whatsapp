import { makeMutable } from 'react-native-reanimated';
import { restFor, type Role } from './reach';

/**
 * A phone holds one body of lava. A screen that takes over finds it the way the last one left it, so
 * moving through the app never starts the motion again.
 */
export const lava = {
  role: makeMutable<Role>('sender'),
  reach: makeMutable(restFor('sender')),
  /** Seconds, for everything that repeats. */
  time: makeMutable(0),
  /** 0 to 1. An empty glass has to fill before there is anything to send. */
  full: makeMutable(0),
  /** When a screen last drew it, on the clock of the frames. */
  drawnAt: makeMutable(0),
} as const;
