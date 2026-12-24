const TEXT_ENCODER = new TextEncoder();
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
  return raw.replace(/[\u201C\u201D]/g, '"').replace(/[\u2018\u2019]/g, "'");
}

function stripTrailingCommas(raw: string): string {
  let out = '';
  let inString = false;
  let escaped = false;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }

    if (ch === ',') {
      let lookahead = i + 1;
      while (lookahead < raw.length && /\s/.test(raw[lookahead]!)) {
        lookahead += 1;
      }
      const next = raw[lookahead];
      if (next === '}' || next === ']') {
        continue;
      }
    }

    out += ch;
  }

  return out;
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

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[] = Array.from({ length: n + 1 }, (_, j) => j);

  for (let i = 1; i <= m; i += 1) {
    let prev = dp[0] ?? 0;
    dp[0] = i;
    for (let j = 1; j <= n; j += 1) {
      const temp = dp[j] ?? 0;
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min((dp[j] ?? 0) + 1, (dp[j - 1] ?? 0) + 1, prev + cost);
      prev = temp;
    }
  }
  return dp[n] ?? 0;
}

function suggestClosestKey(unknownKey: string, allowedKeys: readonly string[]): string | undefined {
  const target = unknownKey.toLowerCase();
  let bestKey: string | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const candidate of allowedKeys) {
    const dist = levenshtein(target, candidate.toLowerCase());
    if (dist < bestDistance) {
      bestDistance = dist;
      bestKey = candidate;
    }
  }

  const threshold = Math.max(2, Math.ceil(unknownKey.length * 0.6));
  if (bestKey && bestDistance <= threshold) {
    return bestKey;
  }
  return allowedKeys.length === 1 ? allowedKeys[0] : undefined;
}

export interface DecodedArgsValidationSchema {
  readonly allowedKeys?: readonly string[];
  readonly requiredKeys?: readonly string[];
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

  if (schema.allowedKeys) {
    const allowedSet = new Set(schema.allowedKeys);
    const unknownKeys = Object.keys(args).filter((k) => !allowedSet.has(k));
    if (unknownKeys.length > 0) {
      const suggestions: Record<string, string> = {};
      for (const key of unknownKeys) {
        const suggestion = suggestClosestKey(key, schema.allowedKeys);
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
        message: `Unknown argument key(s): ${hintParts.join(', ')}. Allowed keys: ${schema.allowedKeys.join(', ')}.`,
        unknownKeys,
        suggestions,
      };
    }
  }

  if (schema.requiredKeys) {
    const missing = schema.requiredKeys.filter((key) => !(key in args) || args[key] === undefined);
    if (missing.length > 0) {
      return {
        ok: false,
        code: 'MISSING_REQUIRED_KEY',
        message: `Missing required argument key(s): ${missing.join(', ')}.`,
      };
    }
  }

  let serialized: string;
  try {
    serialized = JSON.stringify(args);
  } catch {
    return {
      ok: false,
      code: 'INVALID_ARGS',
      message: 'Tool arguments contain non-serializable values.',
    };
  }

  const totalBytes = TEXT_ENCODER.encode(serialized).byteLength;
  if (totalBytes > maxTotalBytes) {
    return {
      ok: false,
      code: 'PAYLOAD_TOO_LARGE',
      message: `Decoded tool arguments (${totalBytes} bytes) exceed limit of ${maxTotalBytes} bytes.`,
    };
  }

  const stack: Array<{ value: unknown; depth: number; path: string }> = [
    { value: args, depth: 0, path: '$' },
  ];

  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current.depth > maxDepth) {
      return {
        ok: false,
        code: 'MAX_DEPTH_EXCEEDED',
        message: `Argument nesting depth at "${current.path}" exceeds maximum of ${maxDepth}.`,
      };
    }

    if (typeof current.value === 'string') {
      const byteLength = TEXT_ENCODER.encode(current.value).byteLength;
      if (byteLength > maxStringBytes) {
        return {
          ok: false,
          code: 'STRING_TOO_LARGE',
          message: `Decoded string at "${current.path}" (${byteLength} bytes) exceeds limit of ${maxStringBytes} bytes.`,
        };
      }
      continue;
    }

    if (Array.isArray(current.value)) {
      for (let i = 0; i < current.value.length; i += 1) {
        stack.push({
          value: current.value[i],
          depth: current.depth + 1,
          path: `${current.path}[${i}]`,
        });
      }
      continue;
    }

    if (typeof current.value === 'object' && current.value !== null) {
      for (const [key, val] of Object.entries(current.value)) {
        stack.push({
          value: val,
          depth: current.depth + 1,
          path: `${current.path}.${key}`,
        });
      }
    }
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
  private readonly successCounts = new Map<string, number>();
  private readonly errorCounts = new Map<string, number>();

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
      const count = (this.successCounts.get(fingerprint) ?? 0) + 1;
      this.successCounts.set(fingerprint, count);

      if (count >= this.maxIdenticalSuccesses) {
        return {
          tripped: true,
          code: 'LOOP_DETECTED',
          reason: 'break_identical_success_loop',
          count,
          message: `Loop detected: "${entry.toolName}" returned identical succeeding results ${count} times with identical arguments.`,
        };
      }
      return { tripped: false };
    }

    const fingerprint = `err:${entry.toolName}:${canonicalArgs}:${entry.errorMessage ?? ''}`;
    const count = (this.errorCounts.get(fingerprint) ?? 0) + 1;
    this.errorCounts.set(fingerprint, count);

    if (count >= this.maxIdenticalErrors) {
      return {
        tripped: true,
        code: 'LOOP_DETECTED',
        reason: 'break_identical_error_loop',
        count,
        message: `Loop detected: "${entry.toolName}" failed ${count} consecutive times with identical arguments and error.`,
      };
    }

    return { tripped: false };
  }

  reset(): void {
    this.successCounts.clear();
    this.errorCounts.clear();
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
