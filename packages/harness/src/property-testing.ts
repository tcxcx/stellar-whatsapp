const ASCII_PRINTABLE =
  ' !"#$%&\'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~';
const HEX_CHARS = '0123456789abcdef';
const UNICODE_POOL: readonly string[] = [
  ...'abcdefghijklmnopqrstuvwxyz0123456789 ',
  'á',
  'é',
  'í',
  'ó',
  'ú',
  'ñ',
  'ü',
  'ã',
  'õ',
  'ç',
  '€',
  '·',
  '£',
  '¥',
  'العربية',
  'مرحبا',
  '日本語',
  '한글',
  '中文',
  '🎉',
  '💸',
  '🇲🇽',
  '🇪🇨',
  '🚀',
];

export interface Prng {
  readonly seed: number;
  uint32(): number;
  next(): number;
  int(min: number, max: number): number;
  bigint(min: bigint, max: bigint): bigint;
  bool(probability?: number): boolean;
  pick<T>(items: readonly T[]): T;
  shuffle<T>(items: readonly T[]): T[];
  bytes(length: number): Uint8Array;
  hex(byteLength: number): string;
  string(minLen: number, maxLen: number, alphabet?: string): string;
  ascii(minLen: number, maxLen: number): string;
  unicodeWithEmoji(minLen: number, maxLen: number): string;
  array<T>(minLen: number, maxLen: number, itemGen: (rng: Prng) => T): T[];
}

export type PropertyGenerator<T> = (rng: Prng, trialIndex: number) => T;
export type PropertyPredicate<T> = (value: T, trialIndex: number) => unknown | Promise<unknown>;

export interface PropertyOptions<T> {
  readonly seed: number;
  readonly trials: number;
  readonly edgeCases?: readonly T[];
}

export interface PropertyRunResult {
  readonly name: string;
  readonly seed: number;
  readonly trials: number;
  readonly edgeCasesRun: number;
}

function serializeCounterexample(value: unknown): string {
  try {
    return JSON.stringify(
      value,
      (_key, entry: unknown) => {
        if (typeof entry === 'bigint') return `${entry.toString()}n`;
        if (entry instanceof Uint8Array) {
          const preview = Array.from(entry.subarray(0, 32))
            .map((b) => b.toString(16).padStart(2, '0'))
            .join('');
          return `Uint8Array(${entry.length})[0x${preview}${entry.length > 32 ? '...' : ''}]`;
        }
        return entry;
      },
      0
    );
  } catch {
    return String(value);
  }
}

export function createPrng(seed: number): Prng {
  let state = seed >>> 0;

  const uint32 = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };

  const next = (): number => uint32() / 4_294_967_296;

  const int = (min: number, max: number): number => {
    const lo = Math.ceil(min);
    const hi = Math.floor(max);
    if (lo > hi) {
      throw new RangeError(`Prng.int invalid range [${min}, ${max}].`);
    }
    const span = hi - lo + 1;
    if (span <= 0x1_0000_0000) {
      return lo + (uint32() % span);
    }
    return lo + Math.floor(next() * span);
  };

  const bigint = (min: bigint, max: bigint): bigint => {
    if (min > max) {
      throw new RangeError(`Prng.bigint invalid range [${min.toString()}, ${max.toString()}].`);
    }
    const span = max - min + 1n;
    let bits = 0n;
    let cursor = span;
    while (cursor > 0n) {
      bits += 1n;
      cursor >>= 1n;
    }
    const chunks = Math.max(1, Number((bits + 31n) / 32n));
    let acc = 0n;
    for (let i = 0; i < chunks; i += 1) {
      acc = (acc << 32n) | BigInt(uint32());
    }
    return min + (acc % span);
  };

  const bool = (probability = 0.5): boolean => next() < probability;

  const pick = <T>(items: readonly T[]): T => {
    if (items.length === 0) {
      throw new RangeError('Prng.pick requires a non-empty array.');
    }
    return items[uint32() % items.length] as T;
  };

  const shuffle = <T>(items: readonly T[]): T[] => {
    const copy = [...items];
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = uint32() % (i + 1);
      const tmp = copy[i] as T;
      copy[i] = copy[j] as T;
      copy[j] = tmp;
    }
    return copy;
  };

  const bytes = (length: number): Uint8Array => {
    const out = new Uint8Array(Math.max(0, length));
    for (let i = 0; i < out.length; i += 1) {
      out[i] = uint32() & 0xff;
    }
    return out;
  };

  const hex = (byteLength: number): string => {
    let out = '';
    for (let i = 0; i < byteLength; i += 1) {
      const b = uint32() & 0xff;
      out += HEX_CHARS[b >>> 4]! + HEX_CHARS[b & 0x0f]!;
    }
    return out;
  };

  const string = (minLen: number, maxLen: number, alphabet = ASCII_PRINTABLE): string => {
    const len = int(minLen, maxLen);
    let out = '';
    for (let i = 0; i < len; i += 1) {
      out += alphabet[uint32() % alphabet.length]!;
    }
    return out;
  };

  const ascii = (minLen: number, maxLen: number): string => string(minLen, maxLen, ASCII_PRINTABLE);

  const unicodeWithEmoji = (minLen: number, maxLen: number): string => {
    const count = int(minLen, maxLen);
    let out = '';
    for (let i = 0; i < count; i += 1) {
      out += UNICODE_POOL[uint32() % UNICODE_POOL.length]!;
    }
    return out;
  };

  const rng: Prng = {
    seed: seed >>> 0,
    uint32,
    next,
    int,
    bigint,
    bool,
    pick,
    shuffle,
    bytes,
    hex,
    string,
    ascii,
    unicodeWithEmoji,
    array<T>(minLen: number, maxLen: number, itemGen: (r: Prng) => T): T[] {
      const len = int(minLen, maxLen);
      const out: T[] = [];
      for (let i = 0; i < len; i += 1) {
        out.push(itemGen(rng));
      }
      return out;
    },
  };

  return rng;
}

export const int =
  (min: number, max: number): PropertyGenerator<number> =>
  (rng) =>
    rng.int(min, max);

export const bigint =
  (min: bigint, max: bigint): PropertyGenerator<bigint> =>
  (rng) =>
    rng.bigint(min, max);

export const bool =
  (probability = 0.5): PropertyGenerator<boolean> =>
  (rng) =>
    rng.bool(probability);

export const pick =
  <T>(items: readonly T[]): PropertyGenerator<T> =>
  (rng) =>
    rng.pick(items);

export const string =
  (minLen: number, maxLen: number, alphabet?: string): PropertyGenerator<string> =>
  (rng) =>
    rng.string(minLen, maxLen, alphabet);

export const hex =
  (byteLength: number): PropertyGenerator<string> =>
  (rng) =>
    rng.hex(byteLength);

export const ascii =
  (minLen: number, maxLen: number): PropertyGenerator<string> =>
  (rng) =>
    rng.ascii(minLen, maxLen);

export const unicodeWithEmoji =
  (minLen: number, maxLen: number): PropertyGenerator<string> =>
  (rng) =>
    rng.unicodeWithEmoji(minLen, maxLen);

export const array =
  <T>(minLen: number, maxLen: number, itemGen: (rng: Prng) => T): PropertyGenerator<T[]> =>
  (rng) =>
    rng.array(minLen, maxLen, itemGen);

export async function assertProperty<T>(
  name: string,
  options: PropertyOptions<T>,
  gen: PropertyGenerator<T>,
  predicate: PropertyPredicate<T>
): Promise<PropertyRunResult> {
  const edgeCases = options.edgeCases ?? [];

  const runEdgeCase = async (index: number): Promise<void> => {
    if (index >= edgeCases.length) return;
    const sample = edgeCases[index] as T;
    try {
      const outcome = await predicate(sample, -(index + 1));
      if (outcome === false) {
        throw new Error('Predicate returned false.');
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(
        `[Property "${name}" failed at seed=${options.seed}, edgeCase=${index}] input=${serializeCounterexample(sample)} -> ${detail}`,
        { cause: err }
      );
    }
    return runEdgeCase(index + 1);
  };

  await runEdgeCase(0);

  const rng = createPrng(options.seed);
  const runTrial = async (trial: number): Promise<void> => {
    if (trial >= options.trials) return;
    const sample = gen(rng, trial);
    try {
      const outcome = await predicate(sample, trial);
      if (outcome === false) {
        throw new Error('Predicate returned false.');
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(
        `[Property "${name}" failed at seed=${options.seed}, trial=${trial}] input=${serializeCounterexample(sample)} -> ${detail}`,
        { cause: err }
      );
    }
    return runTrial(trial + 1);
  };

  await runTrial(0);

  return {
    name,
    seed: options.seed >>> 0,
    trials: options.trials,
    edgeCasesRun: edgeCases.length,
  };
}

export function forAll<T>(
  seed: number,
  trials: number,
  gen: PropertyGenerator<T>,
  predicate: PropertyPredicate<T>,
  name = 'property'
): Promise<PropertyRunResult> {
  return assertProperty(name, { seed, trials }, gen, predicate);
}
