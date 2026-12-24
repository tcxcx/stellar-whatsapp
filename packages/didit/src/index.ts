import { z } from 'zod';

const DIDIT_SESSIONS_URL = 'https://verification.didit.me/v3/session/';
const DIDIT_DEFAULT_MAX_SKEW_SECONDS = 300;

export type DiditKycStatus =
  | 'not_started'
  | 'in_progress'
  | 'in_review'
  | 'approved'
  | 'declined'
  | 'expired';

export interface DiditSessionResult {
  readonly sessionId: string;
  readonly verificationUrl: string;
  readonly status: DiditKycStatus;
  readonly vendorData: string;
  readonly mock: boolean;
}

export interface DiditDecisionSummary {
  readonly sessionId: string;
  readonly status: DiditKycStatus;
  readonly vendorData: string;
  readonly fullName?: string;
  readonly documentNumber?: string;
  readonly countryCode?: string;
  readonly updatedAt: string;
}

export interface DiditClientConfig {
  readonly apiKey?: string;
  readonly workflowId?: string;
  readonly webhookSecret?: string;
  readonly callbackUrl?: string;
  readonly mock?: boolean;
  readonly fetchImpl?: typeof fetch;
}

const DiditWebhookSchema = z.object({
  session_id: z.string().min(1),
  status: z.string().min(1),
  vendor_data: z.string().optional(),
  workflow_id: z.string().optional(),
  created_at: z.union([z.string(), z.number()]).optional(),
  decision: z
    .object({
      id_verification: z
        .object({
          full_name: z.string().optional(),
          first_name: z.string().optional(),
          last_name: z.string().optional(),
          document_number: z.string().optional(),
          issuing_state: z.string().optional(),
        })
        .optional(),
    })
    .optional(),
});

export function normalizeDiditStatus(raw: string | undefined): DiditKycStatus {
  const normalized = (raw ?? '').trim().toLowerCase();
  switch (normalized) {
    case 'approved':
      return 'approved';
    case 'declined':
    case 'rejected':
      return 'declined';
    case 'in review':
    case 'in_review':
      return 'in_review';
    case 'in progress':
    case 'in_progress':
      return 'in_progress';
    case 'expired':
    case 'abandoned':
      return 'expired';
    default:
      return 'not_started';
  }
}

export function diditVendorDataForCustomer(customerId: string): string {
  return `pasillo:${customerId.trim()}`;
}

function shortenFloats(data: unknown): unknown {
  if (Array.isArray(data)) return data.map(shortenFloats);
  if (data !== null && typeof data === 'object') {
    return Object.fromEntries(
      Object.entries(data as Record<string, unknown>).map(([key, value]) => [
        key,
        shortenFloats(value),
      ])
    );
  }
  if (typeof data === 'number' && !Number.isInteger(data) && data % 1 === 0) {
    return Math.trunc(data);
  }
  return data;
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    const entries = Object.keys(value as Record<string, unknown>);
    entries.sort();
    const out: Record<string, unknown> = {};
    for (const key of entries) {
      out[key] = sortKeys((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

async function hmacSha256Hex(secret: string, payload: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(payload));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function constantTimeEqualString(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) {
    diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  }
  return diff === 0;
}

export async function signDiditWebhookV2(input: {
  readonly body: unknown;
  readonly secret: string;
}): Promise<string> {
  const canonical = JSON.stringify(sortKeys(shortenFloats(input.body)));
  return hmacSha256Hex(input.secret, canonical);
}

export async function verifyDiditSignatureV2(input: {
  readonly body: unknown;
  readonly signature: string | null;
  readonly timestamp: string | null;
  readonly secret: string;
  readonly nowSeconds?: number;
  readonly maxSkewSeconds?: number;
}): Promise<boolean> {
  if (!input.signature || !input.timestamp || !input.secret) return false;
  const stamped = Number.parseInt(input.timestamp, 10);
  if (!Number.isFinite(stamped)) return false;
  const nowSec = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const skew = input.maxSkewSeconds ?? DIDIT_DEFAULT_MAX_SKEW_SECONDS;
  if (Math.abs(nowSec - stamped) > skew) return false;

  const expected = await signDiditWebhookV2({ body: input.body, secret: input.secret });
  return constantTimeEqualString(expected.toLowerCase(), input.signature.trim().toLowerCase());
}

export function parseDiditWebhookPayload(body: unknown): DiditDecisionSummary | null {
  const parsed = DiditWebhookSchema.safeParse(body);
  if (!parsed.success) return null;
  const data = parsed.data;
  const idv = data.decision?.id_verification;
  const fullName =
    idv?.full_name ?? ([idv?.first_name, idv?.last_name].filter(Boolean).join(' ') || undefined);
  return {
    sessionId: data.session_id,
    status: normalizeDiditStatus(data.status),
    vendorData: data.vendor_data ?? '',
    fullName,
    documentNumber: idv?.document_number,
    countryCode: idv?.issuing_state,
    updatedAt: new Date().toISOString(),
  };
}

export interface DiditKycClient {
  createSession(input: {
    readonly customerId: string;
    readonly callbackUrl?: string;
  }): Promise<DiditSessionResult>;
  verifyWebhook(input: {
    readonly body: unknown;
    readonly signature: string | null;
    readonly timestamp: string | null;
    readonly nowSeconds?: number;
  }): Promise<
    | { readonly ok: true; readonly summary: DiditDecisionSummary }
    | { readonly ok: false; readonly reason: string }
  >;
}

export function createDiditKycClient(config: DiditClientConfig): DiditKycClient {
  const fetchImpl = config.fetchImpl ?? globalThis.fetch;

  return {
    async createSession(input) {
      const vendorData = diditVendorDataForCustomer(input.customerId);
      if (config.mock === true) {
        const sessionId = `didit_mock_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
        const base = (input.callbackUrl ?? config.callbackUrl ?? 'https://verify.didit.me').replace(
          /\/+$/,
          ''
        );
        return {
          sessionId,
          verificationUrl: `${base}/kyc/session/${sessionId}`,
          status: 'not_started',
          vendorData,
          mock: true,
        };
      }

      if (!config.apiKey || !config.workflowId) {
        throw new Error(
          'DIDIT_API_KEY and DIDIT_WORKFLOW_ID are required when DIDIT_MOCK is not enabled.'
        );
      }

      const response = await fetchImpl(DIDIT_SESSIONS_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': config.apiKey,
        },
        body: JSON.stringify({
          workflow_id: config.workflowId,
          vendor_data: vendorData,
          callback: input.callbackUrl ?? config.callbackUrl,
        }),
        signal: AbortSignal.timeout(15_000),
      });

      if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw new Error(
          `Didit session creation failed (${response.status}): ${text.slice(0, 200)}`
        );
      }

      const payload = (await response.json()) as {
        session_id?: string;
        url?: string;
        status?: string;
      };
      if (!payload.session_id || !payload.url) {
        throw new Error('Didit session response missing session_id or url.');
      }

      return {
        sessionId: payload.session_id,
        verificationUrl: payload.url,
        status: normalizeDiditStatus(payload.status),
        vendorData,
        mock: false,
      };
    },

    async verifyWebhook(input) {
      if (!config.webhookSecret) {
        return { ok: false, reason: 'missing_didit_webhook_secret' };
      }
      const valid = await verifyDiditSignatureV2({
        body: input.body,
        signature: input.signature,
        timestamp: input.timestamp,
        secret: config.webhookSecret,
        nowSeconds: input.nowSeconds,
      });
      if (!valid) {
        return { ok: false, reason: 'invalid_didit_signature_or_timestamp' };
      }
      const summary = parseDiditWebhookPayload(input.body);
      if (!summary) {
        return { ok: false, reason: 'invalid_didit_payload' };
      }
      return { ok: true, summary };
    },
  };
}
