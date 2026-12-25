export type WhatsAppDeliveryErrorClassification =
  | {
      readonly kind: 'terminal_ops_outage';
      readonly code: number | null;
      readonly httpStatus: number | null;
      readonly reason: string;
      readonly retryable: false;
      readonly alertOps: true;
    }
  | {
      readonly kind: 'terminal_recipient_or_payload';
      readonly code: number | null;
      readonly httpStatus: number | null;
      readonly reason: string;
      readonly retryable: false;
      readonly alertOps: false;
    }
  | {
      readonly kind: 'retryable';
      readonly code: number | null;
      readonly httpStatus: number | null;
      readonly reason: string;
      readonly retryable: true;
      readonly alertOps: false;
    }
  | {
      readonly kind: 'unknown';
      readonly code: number | null;
      readonly httpStatus: number | null;
      readonly reason: string;
      readonly retryable: true;
      readonly alertOps: false;
    };

const META_RATE_LIMIT_CODES = new Set<number>([4, 17, 32, 613, 80007, 130429, 131048, 131056]);

const TERMINAL_OPS_OUTAGE_REASONS: Readonly<Record<number, string>> = {
  190: 'Meta access token expired or revoked',
  131031: 'WhatsApp Business Account locked or disabled',
  131037: 'WhatsApp provided number requires display name approval before sending',
  131042: 'WhatsApp Business Account payment eligibility issue',
};

const TERMINAL_RECIPIENT_OR_PAYLOAD_REASONS: Readonly<Record<number, string>> = {
  131008: 'Required parameter missing in WhatsApp Cloud API request',
  131009: 'Invalid parameter value in WhatsApp Cloud API request',
  131026: 'Message undeliverable to WhatsApp recipient',
  131030: 'Recipient phone number not in Meta allowed list',
  131047: 'WhatsApp 24-hour customer service window expired; UTILITY template required',
  131051: 'Unsupported WhatsApp message type',
  132000: 'Template parameter count mismatch',
  132001: 'Template does not exist or is not approved in requested language',
  132005: 'Template hydrated text exceeds Meta length limit',
  132012: 'Template parameter format mismatch',
};

const PAREN_META_CODE_RE = /\(#(\d{1,6})\)/;
const BARE_WA_CODE_RE = /\b(130429|1310\d\d|1320\d\d)\b/;

function extractMetaErrorCode(rawError: string | undefined, parsedBody: unknown): number | null {
  if (typeof parsedBody === 'object' && parsedBody !== null && 'error' in parsedBody) {
    const errObj = (parsedBody as { error?: { code?: unknown } }).error;
    if (typeof errObj?.code === 'number' && Number.isInteger(errObj.code)) {
      return errObj.code;
    }
  }
  if (!rawError) return null;
  try {
    const parsed = JSON.parse(rawError) as { error?: { code?: unknown } };
    if (typeof parsed?.error?.code === 'number' && Number.isInteger(parsed.error.code)) {
      return parsed.error.code;
    }
  } catch {
    void 0;
  }
  const parenMatch = PAREN_META_CODE_RE.exec(rawError);
  if (parenMatch?.[1]) return Number.parseInt(parenMatch[1], 10);
  const bareMatch = BARE_WA_CODE_RE.exec(rawError);
  if (bareMatch?.[1]) return Number.parseInt(bareMatch[1], 10);
  return null;
}

export function classifyWhatsAppDeliveryError(input: {
  readonly status?: number;
  readonly error?: string;
  readonly responseBody?: unknown;
}): WhatsAppDeliveryErrorClassification {
  const httpStatus =
    typeof input.status === 'number' && Number.isInteger(input.status) ? input.status : null;
  const code = extractMetaErrorCode(input.error, input.responseBody);

  if (code !== null) {
    if (META_RATE_LIMIT_CODES.has(code)) {
      return {
        kind: 'retryable',
        code,
        httpStatus,
        reason: `Meta rate limit or throughput cap (#${code})`,
        retryable: true,
        alertOps: false,
      };
    }
    const opsReason = TERMINAL_OPS_OUTAGE_REASONS[code];
    if (opsReason) {
      return {
        kind: 'terminal_ops_outage',
        code,
        httpStatus,
        reason: opsReason,
        retryable: false,
        alertOps: true,
      };
    }
    const recipientReason = TERMINAL_RECIPIENT_OR_PAYLOAD_REASONS[code];
    if (recipientReason) {
      return {
        kind: 'terminal_recipient_or_payload',
        code,
        httpStatus,
        reason: recipientReason,
        retryable: false,
        alertOps: false,
      };
    }
  }

  if (httpStatus === 401 || httpStatus === 403) {
    return {
      kind: 'terminal_ops_outage',
      code,
      httpStatus,
      reason: `Meta authentication or permission rejection (HTTP ${httpStatus})`,
      retryable: false,
      alertOps: true,
    };
  }

  if (httpStatus === 429 || (httpStatus !== null && httpStatus >= 500)) {
    return {
      kind: 'retryable',
      code,
      httpStatus,
      reason: `Transient Meta upstream failure (HTTP ${httpStatus})`,
      retryable: true,
      alertOps: false,
    };
  }

  if (httpStatus !== null && httpStatus >= 400 && httpStatus < 500) {
    return {
      kind: 'terminal_recipient_or_payload',
      code,
      httpStatus,
      reason: input.error?.slice(0, 180) || `Rejected by Meta Cloud API (HTTP ${httpStatus})`,
      retryable: false,
      alertOps: false,
    };
  }

  return {
    kind: 'unknown',
    code,
    httpStatus,
    reason: input.error?.slice(0, 180) || 'Unknown WhatsApp delivery error',
    retryable: true,
    alertOps: false,
  };
}
