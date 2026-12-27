const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const MAX_DECODED_STRING_BYTES = 64 * 1024;
export const MAX_TOTAL_DECODED_ARGS_BYTES = 128 * 1024;
export const MAX_ARGS_NESTING_DEPTH = 20;

export type RepairToolArgsResult =
  | { readonly ok: true; readonly args: Record<string, unknown>; readonly repaired: boolean }
  | { readonly ok: false; readonly error: string };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function sanitizeValue(value: unknown, strippedRef: { stripped: boolean }): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, strippedRef));
  }
  if (isPlainRecord(value)) {
    const clean: Record<string, unknown> = Object.create(null);
    for (const [key, entry] of Object.entries(value)) {
      if (FORBIDDEN_OBJECT_KEYS.has(key)) {
        strippedRef.stripped = true;
        continue;
      }
      clean[key] = sanitizeValue(entry, strippedRef);
    }
    return { ...clean };
  }
  return value;
}

function stripMarkdownFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json|jsonc|javascript|js)?\s*\n?([\s\S]*?)\n?```$/i.exec(trimmed);
  if (fenced && typeof fenced[1] === 'string') {
    return fenced[1].trim();
  }
  return trimmed;
}

function normalizeSmartQuotes(raw: string): string {
  let stringKind: 'none' | 'ascii' | 'smart' = 'none';
  let escaped = false;
  let out = '';
  let lastSlice = 0;

  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (stringKind === 'ascii') {
      if (escaped) {
        escaped = false;
      } else if (code === 92) {
        escaped = true;
      } else if (code === 34) {
        stringKind = 'none';
      }
      continue;
    }

    if (stringKind === 'smart') {
      if (escaped) {
        escaped = false;
      } else if (code === 92) {
        escaped = true;
      } else if (code === 0x201d) {
        out += raw.slice(lastSlice, i) + '"';
        lastSlice = i + 1;
        stringKind = 'none';
      } else if (code === 34) {
        out += raw.slice(lastSlice, i) + '\\"';
        lastSlice = i + 1;
      }
      continue;
    }

    if (code === 34) {
      stringKind = 'ascii';
      continue;
    }

    if (code === 0x201c || code === 0x201d) {
      out += raw.slice(lastSlice, i) + '"';
      lastSlice = i + 1;
      stringKind = 'smart';
    } else if (code === 0x2018 || code === 0x2019) {
      out += raw.slice(lastSlice, i) + "'";
      lastSlice = i + 1;
    }
  }

  if (lastSlice === 0) {
    return raw;
  }
  return out + raw.slice(lastSlice);
}

function stripTrailingCommas(raw: string): string {
  let out = '';
  let lastSlice = 0;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (code === 92) {
        escaped = true;
      } else if (code === 34) {
        inString = false;
      }
      continue;
    }

    if (code === 34) {
      inString = true;
      continue;
    }

    if (code === 44) {
      let lookahead = i + 1;
      while (lookahead < raw.length) {
        const ws = raw.charCodeAt(lookahead);
        if (ws === 32 || ws === 9 || ws === 10 || ws === 13) {
          lookahead += 1;
        } else {
          break;
        }
      }
      const next = raw.charCodeAt(lookahead);
      if (next === 125 || next === 93) {
        out += raw.slice(lastSlice, i);
        lastSlice = i + 1;
      }
    }
  }

  if (lastSlice === 0) {
    return raw;
  }
  return out + raw.slice(lastSlice);
}

export function repairToolCallArguments(
  raw: string | Record<string, unknown>
): RepairToolArgsResult {
  if (typeof raw !== 'string') {
    if (!isPlainRecord(raw)) {
      return { ok: false, error: 'Tool arguments must be a JSON object' };
    }
    const strippedRef = { stripped: false };
    const clean = sanitizeValue(raw, strippedRef) as Record<string, unknown>;
    return { ok: true, args: clean, repaired: strippedRef.stripped };
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, args: {}, repaired: true };
  }

  let repaired = false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    const candidate = stripTrailingCommas(normalizeSmartQuotes(stripMarkdownFences(trimmed)));
    repaired = true;
    try {
      parsed = JSON.parse(candidate);
    } catch (err) {
      return {
        ok: false,
        error: `Failed to parse tool arguments JSON: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  if (!isPlainRecord(parsed)) {
    return { ok: false, error: 'Decoded tool arguments must be a JSON object' };
  }

  const strippedRef = { stripped: false };
  const clean = sanitizeValue(parsed, strippedRef) as Record<string, unknown>;
  return { ok: true, args: clean, repaired: repaired || strippedRef.stripped };
}

let levenshteinBuf = new Int32Array(128);

function levenshtein(a: string, b: string, maxDist = Number.POSITIVE_INFINITY): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > maxDist) {
    return maxDist + 1;
  }
  if (m === 0) return n;
  if (n === 0) return m;

  if (n + 1 > levenshteinBuf.length) {
    levenshteinBuf = new Int32Array(Math.max(n + 1, levenshteinBuf.length * 2));
  }
  const dp = levenshteinBuf;
  for (let j = 0; j <= n; j += 1) {
    dp[j] = j;
  }

  for (let i = 1; i <= m; i += 1) {
    let prev = dp[0]!;
    dp[0] = i;
    let rowMin = i;
    const aCode = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j += 1) {
      const temp = dp[j]!;
      const cost = aCode === b.charCodeAt(j - 1) ? 0 : 1;
      let best = temp + 1;
      const ins = dp[j - 1]! + 1;
      const sub = prev + cost;
      if (ins < best) best = ins;
      if (sub < best) best = sub;
      dp[j] = best;
      if (best < rowMin) rowMin = best;
      prev = temp;
    }
    if (rowMin > maxDist) {
      return maxDist + 1;
    }
  }
  return dp[n]!;
}

function suggestClosestKey(unknownKey: string, allowedKeys: readonly string[]): string | undefined {
  const target = unknownKey.toLowerCase();
  const threshold = Math.max(2, Math.ceil(unknownKey.length * 0.6));
  let bestKey: string | undefined;
  let bestDistance = threshold + 1;

  for (let i = 0; i < allowedKeys.length; i += 1) {
    const candidate = allowedKeys[i]!;
    const dist = levenshtein(target, candidate.toLowerCase(), bestDistance - 1);
    if (dist < bestDistance) {
      bestDistance = dist;
      bestKey = candidate;
      if (bestDistance === 0) break;
    }
  }

  if (bestKey && bestDistance <= threshold) {
    return bestKey;
  }
  if (target.length >= 3) {
    const matches = allowedKeys.filter((key) => key.toLowerCase().startsWith(target));
    if (matches.length === 1) return matches[0];
  }
  return allowedKeys.length === 1 ? allowedKeys[0] : undefined;
}

export interface DecodedArgsPropertySchema {
  readonly type?: 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object';
  readonly nullable?: boolean;
  readonly enum?: readonly unknown[];
  readonly minimum?: number;
  readonly maximum?: number;
  readonly items?: {
    readonly type?: 'string' | 'number' | 'integer' | 'boolean' | 'object';
  };
}

export interface DecodedArgsValidationSchema {
  readonly allowedKeys?: readonly string[];
  readonly requiredKeys?: readonly string[];
  readonly properties?: Readonly<Record<string, DecodedArgsPropertySchema>>;
  readonly required?: readonly string[];
  readonly maxStringBytes?: number;
  readonly maxTotalBytes?: number;
  readonly maxDepth?: number;
}

export type DecodedArgsValidationErrorCode =
  | 'INVALID_ARGS'
  | 'UNKNOWN_KEY'
  | 'MISSING_REQUIRED_KEY'
  | 'STRING_TOO_LARGE'
  | 'PAYLOAD_TOO_LARGE'
  | 'MAX_DEPTH_EXCEEDED';

export type DecodedArgsValidationResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: DecodedArgsValidationErrorCode;
      readonly message: string;
      readonly unknownKeys?: readonly string[];
      readonly suggestions?: Record<string, string>;
    };

const PROPERTIES_KEYS_CACHE = new WeakMap<
  object,
  { readonly keys: readonly string[]; readonly keySet: ReadonlySet<string> }
>();

const ALLOWED_KEYS_SET_CACHE = new WeakMap<readonly string[], ReadonlySet<string>>();

function getCachedPropertyKeys(properties: Readonly<Record<string, DecodedArgsPropertySchema>>): {
  readonly keys: readonly string[];
  readonly keySet: ReadonlySet<string>;
} {
  let cached = PROPERTIES_KEYS_CACHE.get(properties);
  if (!cached) {
    const keys = Object.keys(properties);
    cached = { keys, keySet: new Set(keys) };
    PROPERTIES_KEYS_CACHE.set(properties, cached);
  }
  return cached;
}

function getCachedAllowedKeySet(allowedKeys: readonly string[]): ReadonlySet<string> {
  let cached = ALLOWED_KEYS_SET_CACHE.get(allowedKeys);
  if (!cached) {
    cached = new Set(allowedKeys);
    ALLOWED_KEYS_SET_CACHE.set(allowedKeys, cached);
  }
  return cached;
}

function measureDecodedUtf8Bytes(str: string): number {
  if (typeof Buffer !== 'undefined') {
    return Buffer.byteLength(str, 'utf8');
  }
  let bytes = 0;
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function matchesPrimitiveOrCollectionType(
  value: unknown,
  expectedType: NonNullable<DecodedArgsPropertySchema['type']>
): boolean {
  switch (expectedType) {
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'array':
      return Array.isArray(value);
    case 'object':
      return isPlainRecord(value);
  }
}

function validatePropertyConstraint(
  key: string,
  value: unknown,
  propSchema: DecodedArgsPropertySchema
): DecodedArgsValidationResult | null {
  if (value === null) {
    if (propSchema.nullable === true) {
      return null;
    }
    return {
      ok: false,
      code: 'INVALID_ARGS',
      message: `Argument "${key}" must not be null.`,
    };
  }

  if (propSchema.type !== undefined) {
    if (!matchesPrimitiveOrCollectionType(value, propSchema.type)) {
      return {
        ok: false,
        code: 'INVALID_ARGS',
        message: `Argument "${key}" must be of type ${propSchema.type}.`,
      };
    }
    if (propSchema.type === 'array' && propSchema.items?.type && Array.isArray(value)) {
      const itemType = propSchema.items.type;
      for (let i = 0; i < value.length; i += 1) {
        if (!matchesPrimitiveOrCollectionType(value[i], itemType)) {
          return {
            ok: false,
            code: 'INVALID_ARGS',
            message: `Argument "${key}[${i}]" must be of type ${itemType}.`,
          };
        }
      }
    }
  }

  if (propSchema.enum && !propSchema.enum.includes(value)) {
    return {
      ok: false,
      code: 'INVALID_ARGS',
      message: `Argument "${key}" must be one of: ${propSchema.enum.map(String).join(', ')}.`,
    };
  }

  if (typeof value === 'number') {
    if (typeof propSchema.minimum === 'number' && value < propSchema.minimum) {
      return {
        ok: false,
        code: 'INVALID_ARGS',
        message: `Argument "${key}" (${value}) must be >= ${propSchema.minimum}.`,
      };
    }
    if (typeof propSchema.maximum === 'number' && value > propSchema.maximum) {
      return {
        ok: false,
        code: 'INVALID_ARGS',
        message: `Argument "${key}" (${value}) must be <= ${propSchema.maximum}.`,
      };
    }
  }

  return null;
}

export function validateDecodedToolArgs(
  args: unknown,
  schema: DecodedArgsValidationSchema = {}
): DecodedArgsValidationResult {
  if (!isPlainRecord(args)) {
    return {
      ok: false,
      code: 'INVALID_ARGS',
      message: 'Tool arguments must be a plain JSON object.',
    };
  }

  const maxStringBytes = schema.maxStringBytes ?? MAX_DECODED_STRING_BYTES;
  const maxTotalBytes = schema.maxTotalBytes ?? MAX_TOTAL_DECODED_ARGS_BYTES;
  const maxDepth = schema.maxDepth ?? MAX_ARGS_NESTING_DEPTH;

  const properties = schema.properties;
  let allowedKeys: readonly string[] | undefined = schema.allowedKeys;
  let allowedSet: ReadonlySet<string> | undefined;
  if (allowedKeys !== undefined) {
    allowedSet = getCachedAllowedKeySet(allowedKeys);
  } else if (properties !== undefined) {
    const cached = getCachedPropertyKeys(properties);
    allowedKeys = cached.keys;
    allowedSet = cached.keySet;
  }

  if (allowedSet && allowedKeys) {
    let unknownKeys: string[] | null = null;
    for (const key in args) {
      if (Object.prototype.hasOwnProperty.call(args, key) && !allowedSet.has(key)) {
        if (!unknownKeys) unknownKeys = [];
        unknownKeys.push(key);
      }
    }
    if (unknownKeys && unknownKeys.length > 0) {
      const suggestions: Record<string, string> = {};
      for (let i = 0; i < unknownKeys.length; i += 1) {
        const key = unknownKeys[i]!;
        const suggestion = suggestClosestKey(key, allowedKeys);
        if (suggestion) {
          suggestions[key] = suggestion;
        }
      }
      const hintParts = unknownKeys.map((key) =>
        suggestions[key] ? `"${key}" (did you mean "${suggestions[key]}"?)` : `"${key}"`
      );
      return {
        ok: false,
        code: 'UNKNOWN_KEY',
        message: `Unknown argument key(s): ${hintParts.join(', ')}. Allowed keys: ${allowedKeys.join(', ')}.`,
        unknownKeys,
        suggestions,
      };
    }
  }

  const requiredKeys = schema.requiredKeys ?? schema.required;
  if (requiredKeys && requiredKeys.length > 0) {
    let missing: string[] | null = null;
    for (let i = 0; i < requiredKeys.length; i += 1) {
      const key = requiredKeys[i]!;
      const hasOwn = Object.prototype.hasOwnProperty.call(args, key);
      const val = hasOwn ? args[key] : undefined;
      if (!hasOwn || val === undefined) {
        if (!missing) missing = [];
        missing.push(key);
      } else if (val === null && properties?.[key]?.nullable !== true) {
        return {
          ok: false,
          code: 'INVALID_ARGS',
          message: `Required argument "${key}" must not be null.`,
        };
      }
    }
    if (missing && missing.length > 0) {
      return {
        ok: false,
        code: 'MISSING_REQUIRED_KEY',
        message: `Missing required argument key(s): ${missing.join(', ')}.`,
      };
    }
  }

  let totalBytes = 0;
  const activeAncestors = new Set<object>();

  const walk = (
    value: unknown,
    depth: number,
    path: string
  ): DecodedArgsValidationResult | null => {
    if (depth > maxDepth) {
      return {
        ok: false,
        code: 'MAX_DEPTH_EXCEEDED',
        message: `Argument nesting depth at "${path}" exceeds maximum of ${maxDepth}.`,
      };
    }

    if (value === null) {
      totalBytes += 4;
      if (totalBytes > maxTotalBytes) {
        return {
          ok: false,
          code: 'PAYLOAD_TOO_LARGE',
          message: `Decoded tool arguments (${totalBytes} bytes) exceed limit of ${maxTotalBytes} bytes.`,
        };
      }
      return null;
    }

    const kind = typeof value;
    if (kind === 'string') {
      const decodedBytes = measureDecodedUtf8Bytes(value as string);
      if (decodedBytes > maxStringBytes) {
        return {
          ok: false,
          code: 'STRING_TOO_LARGE',
          message: `Decoded string at "${path}" (${decodedBytes} bytes) exceeds limit of ${maxStringBytes} bytes.`,
        };
      }
      totalBytes += decodedBytes + 2;
      if (totalBytes > maxTotalBytes) {
        return {
          ok: false,
          code: 'PAYLOAD_TOO_LARGE',
          message: `Decoded tool arguments (${totalBytes} bytes) exceed limit of ${maxTotalBytes} bytes.`,
        };
      }
      return null;
    }

    if (kind === 'boolean') {
      totalBytes += value ? 4 : 5;
      if (totalBytes > maxTotalBytes) {
        return {
          ok: false,
          code: 'PAYLOAD_TOO_LARGE',
          message: `Decoded tool arguments (${totalBytes} bytes) exceed limit of ${maxTotalBytes} bytes.`,
        };
      }
      return null;
    }

    if (kind === 'number') {
      totalBytes += Number.isFinite(value) ? String(value).length : 4;
      if (totalBytes > maxTotalBytes) {
        return {
          ok: false,
          code: 'PAYLOAD_TOO_LARGE',
          message: `Decoded tool arguments (${totalBytes} bytes) exceed limit of ${maxTotalBytes} bytes.`,
        };
      }
      return null;
    }

    if (kind === 'bigint') {
      return {
        ok: false,
        code: 'INVALID_ARGS',
        message: 'Tool arguments contain non-serializable values.',
      };
    }

    if (kind === 'undefined' || kind === 'function' || kind === 'symbol') {
      totalBytes += 4;
      return null;
    }

    const obj = value as object;
    if (activeAncestors.has(obj)) {
      return {
        ok: false,
        code: 'INVALID_ARGS',
        message: 'Tool arguments contain non-serializable circular references.',
      };
    }
    activeAncestors.add(obj);

    try {
      if (Array.isArray(value)) {
        totalBytes += 2;
        if (value.length > 1) {
          totalBytes += value.length - 1;
        }
        if (totalBytes > maxTotalBytes) {
          return {
            ok: false,
            code: 'PAYLOAD_TOO_LARGE',
            message: `Decoded tool arguments (${totalBytes} bytes) exceed limit of ${maxTotalBytes} bytes.`,
          };
        }
        for (let i = 0; i < value.length; i += 1) {
          const err = walk(value[i], depth + 1, `${path}[${i}]`);
          if (err) return err;
        }
        return null;
      }

      totalBytes += 2;
      if (totalBytes > maxTotalBytes) {
        return {
          ok: false,
          code: 'PAYLOAD_TOO_LARGE',
          message: `Decoded tool arguments (${totalBytes} bytes) exceed limit of ${maxTotalBytes} bytes.`,
        };
      }

      let emitted = 0;
      const record = value as Record<string, unknown>;
      for (const key in record) {
        if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
        const propVal = record[key];

        if (depth === 0 && properties && propVal !== undefined) {
          const propSchema = properties[key];
          if (propSchema) {
            const constraintErr = validatePropertyConstraint(key, propVal, propSchema);
            if (constraintErr) return constraintErr;
          }
        }

        if (propVal === undefined || typeof propVal === 'function' || typeof propVal === 'symbol') {
          continue;
        }

        const keyBytes = measureDecodedUtf8Bytes(key);
        totalBytes += (emitted > 0 ? 1 : 0) + keyBytes + 3;
        emitted += 1;
        if (totalBytes > maxTotalBytes) {
          return {
            ok: false,
            code: 'PAYLOAD_TOO_LARGE',
            message: `Decoded tool arguments (${totalBytes} bytes) exceed limit of ${maxTotalBytes} bytes.`,
          };
        }

        const err = walk(propVal, depth + 1, `${path}.${key}`);
        if (err) return err;
      }
      return null;
    } finally {
      activeAncestors.delete(obj);
    }
  };

  const walkErr = walk(args, 0, '$');
  if (walkErr) {
    return walkErr;
  }

  return { ok: true };
}

export function canonicalizeJsonValue(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJsonValue(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalizeJsonValue(v)}`).join(',')}}`;
}

export interface RepetitionLoopGuardOptions {
  readonly maxIdenticalSuccesses?: number;
  readonly maxIdenticalErrors?: number;
}

export type LoopGuardCheckResult =
  | { readonly tripped: false }
  | {
      readonly tripped: true;
      readonly code: 'LOOP_DETECTED';
      readonly reason: 'break_identical_success_loop' | 'break_identical_error_loop';
      readonly count: number;
      readonly message: string;
    };

export class RepetitionLoopGuard {
  private readonly maxIdenticalSuccesses: number;
  private readonly maxIdenticalErrors: number;
  private lastFingerprint: string | null = null;
  private streakCount = 0;

  constructor(options: RepetitionLoopGuardOptions = {}) {
    this.maxIdenticalSuccesses = options.maxIdenticalSuccesses ?? 3;
    this.maxIdenticalErrors = options.maxIdenticalErrors ?? 3;
  }

  recordAndCheck(entry: {
    readonly toolName: string;
    readonly args: unknown;
    readonly ok: boolean;
    readonly result?: unknown;
    readonly errorMessage?: string;
  }): LoopGuardCheckResult {
    const canonicalArgs = canonicalizeJsonValue(entry.args ?? {});

    if (entry.ok) {
      const canonicalResult = canonicalizeJsonValue(entry.result ?? null);
      const fingerprint = `ok:${entry.toolName}:${canonicalArgs}:${canonicalResult}`;
      if (this.lastFingerprint === fingerprint) {
        this.streakCount += 1;
      } else {
        this.lastFingerprint = fingerprint;
        this.streakCount = 1;
      }

      if (this.streakCount >= this.maxIdenticalSuccesses) {
        return {
          tripped: true,
          code: 'LOOP_DETECTED',
          reason: 'break_identical_success_loop',
          count: this.streakCount,
          message: `Loop detected: "${entry.toolName}" returned identical succeeding results ${this.streakCount} consecutive times with identical arguments.`,
        };
      }
      return { tripped: false };
    }

    const fingerprint = `err:${entry.toolName}:${canonicalArgs}:${entry.errorMessage ?? ''}`;
    if (this.lastFingerprint === fingerprint) {
      this.streakCount += 1;
    } else {
      this.lastFingerprint = fingerprint;
      this.streakCount = 1;
    }

    if (this.streakCount >= this.maxIdenticalErrors) {
      return {
        tripped: true,
        code: 'LOOP_DETECTED',
        reason: 'break_identical_error_loop',
        count: this.streakCount,
        message: `Loop detected: "${entry.toolName}" failed ${this.streakCount} consecutive times with identical arguments and error.`,
      };
    }

    return { tripped: false };
  }

  reset(): void {
    this.lastFingerprint = null;
    this.streakCount = 0;
  }
}

const PLACEHOLDER_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: 'unfilled TODO/TBD placeholder', regex: /\b(?:TODO|TBD|FIXME)\b/ },
  { label: 'unfilled bracket placeholder', regex: /\[(?:insert|placeholder|fill in)[^\]]*\]/i },
  { label: 'raw object serialization artifact', regex: /\[object Object\]/ },
];

export interface DeliverableReviewInput {
  readonly text: string;
  readonly expectedArtifacts?: readonly string[];
  readonly toolErrors?: number;
}

export interface GateEvaluationResult {
  readonly pass: boolean;
  readonly issues: readonly string[];
}

export function evaluateDeliverableReviewGate(input: DeliverableReviewInput): GateEvaluationResult {
  const issues: string[] = [];
  const trimmed = input.text.trim();

  if (!trimmed) {
    issues.push('Deliverable response text is empty.');
  }

  for (const { label, regex } of PLACEHOLDER_PATTERNS) {
    if (regex.test(trimmed)) {
      issues.push(`Deliverable contains ${label}.`);
    }
  }

  if (input.expectedArtifacts) {
    const lower = trimmed.toLowerCase();
    for (const artifact of input.expectedArtifacts) {
      if (!lower.includes(artifact.toLowerCase())) {
        issues.push(`Expected deliverable artifact "${artifact}" is missing.`);
      }
    }
  }

  if ((input.toolErrors ?? 0) > 0) {
    const acknowledgesIssue = /\b(error|failed|unable|could not|blocked|partial|retry)\b/i.test(
      trimmed
    );
    if (!acknowledgesIssue) {
      issues.push(
        `Response hides ${input.toolErrors} tool error(s) without acknowledging failure or partial completion.`
      );
    }
  }

  return { pass: issues.length === 0, issues };
}

const RECORD_ID_REGEX = /\b(?:ops|apr|ws|int|mem|usr|aud)_[a-zA-Z0-9_-]{4,}\b/g;

export interface MatterFidelityInput {
  readonly responseText: string;
  readonly groundedToolOutputs: readonly unknown[];
  readonly claimedIds?: readonly string[];
}

export interface MatterFidelityResult extends GateEvaluationResult {
  readonly ungroundedIds: readonly string[];
}

export function evaluateMatterFidelityGate(input: MatterFidelityInput): MatterFidelityResult {
  const serializedGroundTruth = JSON.stringify(input.groundedToolOutputs);
  const candidateIds = new Set<string>();

  for (const match of input.responseText.matchAll(RECORD_ID_REGEX)) {
    if (match[0]) {
      candidateIds.add(match[0]);
    }
  }
  if (input.claimedIds) {
    for (const id of input.claimedIds) {
      if (id.trim()) {
        candidateIds.add(id.trim());
      }
    }
  }

  const ungroundedIds: string[] = [];
  for (const id of candidateIds) {
    if (!serializedGroundTruth.includes(id)) {
      ungroundedIds.push(id);
    }
  }

  const issues = ungroundedIds.map(
    (id) => `Referenced record ID "${id}" does not appear in grounded tool outputs.`
  );

  return {
    pass: ungroundedIds.length === 0,
    ungroundedIds,
    issues,
  };
}
