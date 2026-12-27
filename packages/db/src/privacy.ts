type PiiRule =
  | { readonly regex: RegExp; readonly replacement: string }
  | { readonly regex: RegExp; readonly replacement: (match: string) => string };

function redactMultiGroupPhone(match: string): string {
  let digits = 0;
  for (let i = 0; i < match.length; i += 1) {
    const code = match.charCodeAt(i);
    if (code >= 48 && code <= 57) {
      digits += 1;
    }
  }
  return digits >= 8 && digits <= 15 ? '[REDACTED_PHONE]' : match;
}

const PII_FAST_PRECHECK_RE =
  /[@+:=]|0x|eyJ|pas_mcp_v1|[Bb][Ee][Aa][Rr][Ee][Rr]|(?:sk|pk|phc|phx|ghp|gho|xoxb|xoxp|AIza)[A-Za-z0-9_-]{10}|S[A-Z2-7]{55}|\d{4}/;

const PII_REPLACEMENTS: readonly PiiRule[] = [
  {
    regex: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replacement: '[REDACTED_JWT]',
  },
  {
    regex: /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
    replacement: 'Bearer [REDACTED_TOKEN]',
  },
  {
    regex: /([?&](?:token|code)=)[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*/gi,
    replacement: '$1[REDACTED]',
  },
  {
    regex: /\bpas_mcp_v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
    replacement: '[REDACTED_TOKEN]',
  },
  {
    regex: /\b(?:sk|pk|phc|phx|ghp|gho|xoxb|xoxp|AIza)[A-Za-z0-9_-]{10,}\b/g,
    replacement: '[REDACTED_API_KEY]',
  },
  {
    regex: /\bS[A-Z2-7]{55}\b/g,
    replacement: '[REDACTED_STELLAR_SECRET]',
  },
  {
    regex: /\b0x[a-fA-F0-9]{64}\b/g,
    replacement: '[REDACTED_EVM_PRIVATE_KEY]',
  },
  {
    regex: /\b0x[a-fA-F0-9]{40}\b/g,
    replacement: '[REDACTED_EVM_ADDRESS]',
  },
  {
    regex: /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}\b/g,
    replacement: '[REDACTED_EMAIL]',
  },
  {
    regex: /\b(whatsapp:)\+?\d{7,15}\b/gi,
    replacement: '$1[REDACTED_PHONE]',
  },
  {
    regex: /(?<!\w)\+\d{8,15}\b/g,
    replacement: '[REDACTED_PHONE]',
  },
  {
    regex: /(?<!\w)\+\d{1,3}(?:[ .-]+\(?\d{1,4}\)?){2,6}\b/g,
    replacement: redactMultiGroupPhone,
  },
  {
    regex: /(?<!\w)(?:\+\d{1,3}[ .-]?)?(?:\(\d{2,4}\)[ .-]?|\d{2,4}[ .-])\d{3,4}[ .-]\d{4}\b/g,
    replacement: '[REDACTED_PHONE]',
  },
  {
    regex:
      /(\b(?:wa_?id|phone(?:_?number)?|msisdn|mobile|tel|whatsapp_?(?:id|number)?|external_?user_?id)\s*[:=]\s*["']?)\+?\d{7,15}\b/gi,
    replacement: '$1[REDACTED_PHONE]',
  },
  {
    regex: /(?<![a-z0-9])\d{8,15}(?![a-z0-9])/gi,
    replacement: '[REDACTED_PHONE]',
  },
];

export function scrubPii(input: string): string {
  if (input.length < 6 || !PII_FAST_PRECHECK_RE.test(input)) {
    return input;
  }
  let result = input;
  for (const rule of PII_REPLACEMENTS) {
    result =
      typeof rule.replacement === 'string'
        ? result.replace(rule.regex, rule.replacement)
        : result.replace(rule.regex, rule.replacement);
  }
  return result;
}

const SENSITIVE_KEY_RE =
  /(?:private[-_]?key|mnemonic|seed|passphrase|api[-_]?key|claim[-_]?code|secret|password|authorization|cookie|bearer|access[-_]?token|refresh[-_]?token|auth[-_]?token|session[-_]?token|^token$)/i;

const PHONE_KEY_RE =
  /^(?:wa_?id|phone(?:_?number)?|msisdn|mobile|tel|whatsapp_?(?:id|number)?|recipient_?phone|sender_?phone|from_?phone|to_?phone|external_?user_?id)$/i;

const PHONE_FIELD_VALUE_RE = /^\+?\d[\d\s().-]{5,18}\d$/;

function scrubPiiDeepInternal(value: unknown, maxDepth: number, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return scrubPii(value);
  if (typeof value === 'bigint') return String(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'symbol' || typeof value === 'function') return String(value);
  if (maxDepth <= 0) return '[TRUNCATED]';

  if (typeof value === 'object') {
    if (seen.has(value)) return '[CIRCULAR]';
    seen.add(value);
    try {
      if (value instanceof Error) {
        return {
          name: scrubPii(value.name),
          message: scrubPii(value.message),
        };
      }
      if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
      }
      if (Array.isArray(value)) {
        return value.map((item) => scrubPiiDeepInternal(item, maxDepth - 1, seen));
      }
      const out: Record<string, unknown> = Object.create(null);
      for (const [originalKey, entry] of Object.entries(value)) {
        const key = scrubPii(originalKey);
        if (SENSITIVE_KEY_RE.test(key)) {
          out[key] = '[REDACTED]';
        } else if (
          PHONE_KEY_RE.test(key) &&
          (typeof entry === 'string' || typeof entry === 'number') &&
          PHONE_FIELD_VALUE_RE.test(String(entry).trim())
        ) {
          out[key] = '[REDACTED_PHONE]';
        } else {
          out[key] = scrubPiiDeepInternal(entry, maxDepth - 1, seen);
        }
      }
      return out;
    } finally {
      seen.delete(value);
    }
  }
  return value;
}

export function scrubPiiDeep(value: unknown, maxDepth = 8): unknown {
  return scrubPiiDeepInternal(value, maxDepth, new WeakSet<object>());
}

export function auditFields(input: {
  actorUserId?: string | null;
  category: string;
  action: string;
  targetType: string;
  targetId: string;
  metadata?: Record<string, unknown>;
}) {
  const metadata = { ...input.metadata };
  if (input.category === 'merchant') {
    delete metadata.branchId;
    delete metadata.registerId;
    delete metadata.reason;
  }
  return {
    actorUserId: input.actorUserId ? scrubPii(input.actorUserId) : null,
    targetId: scrubPii(input.targetId),
    category: scrubPii(input.category),
    action: scrubPii(input.action),
    targetType: scrubPii(input.targetType),
    metadata: scrubPiiDeep(metadata) as Record<string, unknown>,
  };
}
