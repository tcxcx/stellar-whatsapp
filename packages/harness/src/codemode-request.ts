import { z } from 'zod';
import { validateDecodedToolArgs } from './meta-guards';
import { validateCanonicalToolCall } from './security-guards';
import { KNOWN_TOOLSETS } from './tool-catalog';

const search = z.strictObject({
  query: z.string().max(500).default(''),
  toolsets: z.array(z.enum(KNOWN_TOOLSETS)).min(1).max(10).optional(),
  limit: z.number().int().min(1).max(100).optional(),
  readOnly: z.boolean().optional(),
  includeTypes: z.boolean().optional(),
});

const call = z.strictObject({
  tool: z.string().min(1).max(120),
  args: z.record(z.string(), z.unknown()).default({}),
});
const readOnly = z.boolean().default(false);
const execute = call.extend({ readOnly });
const batch = z.strictObject({ calls: z.array(call).min(1).max(25), readOnly });

export function parseCodeModeInput<T extends z.ZodObject>(schema: T, input: unknown) {
  const check = validateDecodedToolArgs(input, { allowedKeys: Object.keys(schema.shape) });
  if (!check.ok) {
    const { ok, ...error } = check;
    return { ok, status: 400, error } as const;
  }
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const error = { code: 'INVALID_ARGS', message: parsed.error.message };
    return { ok: false, status: 400, error } as const;
  }
  return { ok: true, data: parsed.data } as const;
}

export function parseCodeModeSearch(input: unknown) {
  return parseCodeModeInput(search, input);
}

export function parseCodeModeExecution(input: unknown) {
  const parsed = parseCodeModeInput(execute, input);
  if (!parsed.ok) return parsed;
  const { tool, args } = parsed.data;
  const check = validateCanonicalToolCall(tool, args, parsed.data);
  if (check.ok) return parsed;
  const { status, code, message, details } = check;
  return { ok: false, status, error: { code, message, ...details } } as const;
}

export function parseCodeModeBatch(input: unknown) {
  const parsed = parseCodeModeInput(batch, input);
  if (!parsed.ok) return parsed;
  for (const [index, { tool, args }] of parsed.data.calls.entries()) {
    const check = validateCanonicalToolCall(tool, args, parsed.data);
    if (!check.ok) {
      const { status, code, message, details } = check;
      return { ok: false, status, error: { code, message, index, ...details } } as const;
    }
  }
  return parsed;
}
