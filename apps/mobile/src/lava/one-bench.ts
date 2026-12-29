import { makeMutable } from 'react-native-reanimated';
import type { Bench } from './bench';

/**
 * Every screen draws on the same surfaces. They hold textures, and a screen that took its own away
 * with it would let go of them on another thread, which crashes the app.
 */
export const bench = makeMutable<Bench | null>(null);
