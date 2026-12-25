import { z } from 'zod';

const DIDIT_API_BASE = 'https://verification.didit.me/v3';
const DIDIT_SESSIONS_URL = `${DIDIT_API_BASE}/session/`;
const DIDIT_TRANSACTIONS_URL = `${DIDIT_API_BASE}/transactions/`;
const DIDIT_WORKFLOWS_URL = `${DIDIT_API_BASE}/workflows/`;
const DIDIT_WEBHOOK_DESTINATIONS_URL = `${DIDIT_API_BASE}/webhook/destinations/`;
const DIDIT_PHONE_SEND_URL = `${DIDIT_API_BASE}/phone/send/`;
const DIDIT_PHONE_CHECK_URL = `${DIDIT_API_BASE}/phone/check/`;
const DIDIT_DEFAULT_MAX_SKEW_SECONDS = 300;
const DIDIT_TIMEOUT_MS = 15_000;

export type DiditKycStatus =
  | 'not_started'
  | 'in_progress'
  | 'in_review'
  | 'approved'
  | 'declined'
  | 'expired';

export type DiditTransactionStatus = 'APPROVED' | 'IN_REVIEW' | 'DECLINED';

export type DiditTransactionRuleRun = {
  readonly ruleId?: string;
  readonly ruleName: string;
  readonly matched: boolean;
  readonly action?: string;
  readonly severity?: string;
  readonly scoreDelta?: number;
  readonly reason?: string;
};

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

export interface ScreenTransactionInput {
  readonly transactionId: string;
  readonly customerId: string;
  readonly direction: 'outbound' | 'inbound';
  readonly amount: number;
  readonly currency: string;
  readonly category?: 'finance' | 'crypto';
  readonly subjectFullName?: string;
  readonly counterpartyName: string;
  readonly counterpartyType?: 'individual' | 'company';
  readonly counterpartyWalletAddress?: string;
  readonly chain?: string;
  readonly txHash?: string;
}

export interface DiditTransactionScreeningResult {
  readonly transactionId: string;
  readonly status: DiditTransactionStatus;
  readonly score: number;
  readonly ruleRuns: readonly DiditTransactionRuleRun[];
  readonly mock: boolean;
  readonly screenedAt: string;
}

export interface DiditWorkflowSummary {
  readonly id: string;
  readonly name: string;
  readonly status?: string;
}

export interface DiditWebhookDestination {
  readonly id: string;
  readonly label: string;
  readonly url: string;
  readonly subscribedEvents: readonly string[];
  readonly webhookVersion?: string;
  readonly enabled?: boolean;
  readonly secretSharedKey?: string;
}

export interface EnsureWebhookDestinationInput {
  readonly label: string;
  readonly url: string;
  readonly subscribedEvents: readonly string[];
  readonly webhookVersion?: 'v3' | 'v2';
}

export type EnsureWebhookDestinationResult =
  | {
      readonly created: false;
      readonly destination: DiditWebhookDestination;
      readonly secretSharedKey?: string;
    }
  | {
      readonly created: true;
      readonly destination: DiditWebhookDestination;
      readonly secretSharedKey: string;
    };

export type DiditWebhookEvent =
  | {
      readonly kind: 'kyc_session';
      readonly summary: DiditDecisionSummary;
    }
  | {
      readonly kind: 'transaction_monitoring';
      readonly transactionId: string;
      readonly status: DiditTransactionStatus;
      readonly score: number;
      readonly vendorData: string;
      readonly ruleRuns: readonly DiditTransactionRuleRun[];
      readonly updatedAt: string;
    }
  | {
      readonly kind: 'wallet_alert';
      readonly alertId: string;
      readonly vendorData: string;
      readonly severity: string;
      readonly walletAddress?: string;
      readonly updatedAt: string;
    };

export interface VerifyDiditWebhookSignatureInput {
  readonly rawBody?: string | Uint8Array;
  readonly body?: unknown;
  readonly signature: string | null;
  readonly signatureV2?: string | null;
  readonly timestamp: string | null;
  readonly secret: string;
  readonly nowSeconds?: number;
  readonly maxSkewSeconds?: number;
}

export type DiditPhoneChannel = 'whatsapp' | 'sms';

export interface SendPhoneVerificationInput {
  readonly phoneNumber: string;
  readonly channel?: DiditPhoneChannel;
  readonly vendorData?: string;
}

export interface DiditPhoneSendResult {
  readonly requestId: string;
  readonly phoneNumber: string;
  readonly channel: DiditPhoneChannel;
  readonly status: string;
  readonly mock: boolean;
}

export interface CheckPhoneVerificationInput {
  readonly phoneNumber: string;
  readonly code: string;
}

export interface DiditPhoneCheckResult {
  readonly verified: boolean;
  readonly phoneNumber: string;
  readonly status: string;
  readonly carrier?: string;
  readonly lineType?: string;
  readonly disposable?: boolean;
  readonly voip?: boolean;
  readonly mock: boolean;
}

export type DiditFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface DiditClientConfig {
  readonly apiKey?: string;
  readonly workflowId?: string;
  readonly webhookSecret?: string;
  readonly callbackUrl?: string;
  readonly mock?: boolean;
  readonly fetchImpl?: DiditFetch;
}

const IdVerificationSchema = z.object({
  full_name: z.string().optional(),
  first_name: z.string().optional(),
  last_name: z.string().optional(),
  document_number: z.string().optional(),
  issuing_state: z.string().optional(),
  issuing_state_code: z.string().optional(),
});

const DiditWebhookSchema = z.object({
  session_id: z.string().min(1),
  status: z.string().min(1),
  vendor_data: z.string().optional(),
  workflow_id: z.string().optional(),
  created_at: z.union([z.string(), z.number()]).optional(),
  updated_at: z.union([z.string(), z.number()]).optional(),
  timestamp: z.union([z.string(), z.number()]).optional(),
  id_verification: IdVerificationSchema.optional(),
  id_verifications: z.array(IdVerificationSchema).optional(),
  decision: z
    .object({
      id_verification: IdVerificationSchema.optional(),
      id_verifications: z.array(IdVerificationSchema).optional(),
    })
    .optional(),
});

const RawRuleRunSchema = z.object({
  rule_id: z.string().optional(),
  id: z.string().optional(),
  rule_name: z.string().optional(),
  name: z.string().optional(),
  matched: z.boolean().optional(),
  triggered: z.boolean().optional(),
  action: z.string().optional(),
  severity: z.string().optional(),
  score_delta: z.union([z.number(), z.string()]).optional(),
  score: z.union([z.number(), z.string()]).optional(),
  reason: z.string().optional(),
  message: z.string().optional(),
});

const DiditTransactionResponseSchema = z.object({
  uuid: z.string().optional(),
  transaction_id: z.string().optional(),
  txn_id: z.string().optional(),
  status: z.string().min(1),
  score: z.union([z.number(), z.string()]).optional(),
  rule_runs: z.array(RawRuleRunSchema).optional(),
  created_at: z.union([z.string(), z.number()]).optional(),
  updated_at: z.union([z.string(), z.number()]).optional(),
  screened_at: z.union([z.string(), z.number()]).optional(),
});

const RawWorkflowSchema = z.object({
  workflow_id: z.string().optional(),
  id: z.string().optional(),
  uuid: z.string().optional(),
  workflow_label: z.string().optional(),
  name: z.string().optional(),
  label: z.string().optional(),
  status: z.string().optional(),
  is_active: z.boolean().optional(),
});

const RawWebhookDestinationSchema = z.object({
  uuid: z.string().optional(),
  id: z.string().optional(),
  label: z.string().optional(),
  url: z.string().min(1),
  subscribed_events: z.array(z.string()).optional(),
  webhook_version: z.string().optional(),
  enabled: z.boolean().optional(),
  secret_shared_key: z.string().optional(),
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toFiniteNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number.parseFloat(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function toIsoTimestamp(raw: unknown): string {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const ms = raw < 1_000_000_000_000 ? raw * 1000 : raw;
    return new Date(ms).toISOString();
  }
  if (typeof raw === 'string' && raw.trim().length > 0) {
    if (/^\d+$/.test(raw.trim())) {
      const numeric = Number.parseInt(raw.trim(), 10);
      const ms = numeric < 1_000_000_000_000 ? numeric * 1000 : numeric;
      return new Date(ms).toISOString();
    }
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) {
      return new Date(parsed).toISOString();
    }
  }
  return new Date().toISOString();
}

function normalizeRuleRuns(raw: unknown): DiditTransactionRuleRun[] {
  if (!Array.isArray(raw)) return [];
  const runs: DiditTransactionRuleRun[] = [];
  for (const item of raw) {
    const parsed = RawRuleRunSchema.safeParse(item);
    if (!parsed.success) continue;
    const data = parsed.data;
    const ruleId = data.rule_id ?? data.id;
    const ruleName = data.rule_name ?? data.name ?? ruleId ?? 'unnamed_rule';
    const rawScore = data.score_delta ?? data.score;
    const scoreDelta = rawScore !== undefined ? toFiniteNumber(rawScore) : undefined;
    runs.push({
      ...(ruleId ? { ruleId } : {}),
      ruleName,
      matched: data.matched ?? data.triggered ?? false,
      ...(data.action ? { action: data.action } : {}),
      ...(data.severity ? { severity: data.severity } : {}),
      ...(scoreDelta !== undefined ? { scoreDelta } : {}),
      ...((data.reason ?? data.message) ? { reason: data.reason ?? data.message } : {}),
    });
  }
  return runs;
}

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

export function normalizeDiditTransactionStatus(raw: string | undefined): DiditTransactionStatus {
  const normalized = (raw ?? '').trim().toLowerCase();
  switch (normalized) {
    case 'approved':
      return 'APPROVED';
    case 'declined':
    case 'rejected':
    case 'blocked':
      return 'DECLINED';
    case 'in_review':
    case 'in review':
    case 'awaiting_user':
    case 'review':
    case 'pending':
      return 'IN_REVIEW';
    default:
      return 'IN_REVIEW';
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

function canonicalizeJson(body: unknown): string {
  return JSON.stringify(sortKeys(shortenFloats(body)));
}

async function hmacSha256HexBytes(secret: string, payload: Uint8Array): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, new Uint8Array(payload));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function hmacSha256Hex(secret: string, payload: string): Promise<string> {
  return hmacSha256HexBytes(secret, new TextEncoder().encode(payload));
}

function constantTimeEqualString(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) {
    diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  }
  return diff === 0;
}

function isTimestampWithinSkew(
  timestamp: string | null,
  nowSeconds?: number,
  maxSkewSeconds = DIDIT_DEFAULT_MAX_SKEW_SECONDS
): boolean {
  if (!timestamp) return false;
  const trimmed = timestamp.trim();
  if (!/^\d+$/.test(trimmed)) return false;
  const stamped = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(stamped)) return false;
  const nowSec = nowSeconds ?? Math.floor(Date.now() / 1000);
  return Math.abs(nowSec - stamped) <= maxSkewSeconds;
}

function toUtf8Bytes(rawBody: string | Uint8Array): Uint8Array {
  return typeof rawBody === 'string' ? new TextEncoder().encode(rawBody) : rawBody;
}

function decodeUtf8(rawBody: string | Uint8Array): string {
  return typeof rawBody === 'string' ? rawBody : new TextDecoder().decode(rawBody);
}

function tryParseJson(
  raw: string
): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false };
  }
}

export async function signDiditWebhookRaw(input: {
  readonly rawBody: string | Uint8Array;
  readonly secret: string;
}): Promise<string> {
  return hmacSha256HexBytes(input.secret, toUtf8Bytes(input.rawBody));
}

export async function signDiditWebhookV2(input: {
  readonly body: unknown;
  readonly secret: string;
}): Promise<string> {
  return hmacSha256Hex(input.secret, canonicalizeJson(input.body));
}

export async function verifyDiditSignatureV2(input: {
  readonly body: unknown;
  readonly signature: string | null;
  readonly timestamp: string | null;
  readonly secret: string;
  readonly nowSeconds?: number;
  readonly maxSkewSeconds?: number;
}): Promise<boolean> {
  if (!input.signature || !input.secret) return false;
  if (!isTimestampWithinSkew(input.timestamp, input.nowSeconds, input.maxSkewSeconds)) {
    return false;
  }

  const expected = await signDiditWebhookV2({ body: input.body, secret: input.secret });
  return constantTimeEqualString(expected.toLowerCase(), input.signature.trim().toLowerCase());
}

export async function verifyDiditWebhookSignature(
  input: VerifyDiditWebhookSignatureInput
): Promise<boolean> {
  if (!input.secret) return false;
  if (!isTimestampWithinSkew(input.timestamp, input.nowSeconds, input.maxSkewSeconds)) {
    return false;
  }

  const candidates = [input.signature, input.signatureV2]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map((value) => value.trim().toLowerCase());
  if (candidates.length === 0) return false;

  let parsedRawBody:
    | { readonly ok: true; readonly value: unknown }
    | { readonly ok: false }
    | null = null;

  if (input.rawBody !== undefined) {
    const rawText = decodeUtf8(input.rawBody);
    parsedRawBody = tryParseJson(rawText);
    if (input.body !== undefined) {
      if (!parsedRawBody.ok) return false;
      if (canonicalizeJson(parsedRawBody.value) !== canonicalizeJson(input.body)) {
        return false;
      }
    }
    const expectedRaw = (
      await signDiditWebhookRaw({ rawBody: input.rawBody, secret: input.secret })
    ).toLowerCase();
    for (const candidate of candidates) {
      if (constantTimeEqualString(expectedRaw, candidate)) {
        return true;
      }
    }
  }

  const canonicalTarget =
    input.body !== undefined ? input.body : parsedRawBody?.ok ? parsedRawBody.value : undefined;
  if (canonicalTarget !== undefined) {
    const expectedV2 = (
      await signDiditWebhookV2({ body: canonicalTarget, secret: input.secret })
    ).toLowerCase();
    for (const candidate of candidates) {
      if (constantTimeEqualString(expectedV2, candidate)) {
        return true;
      }
    }
  }

  return false;
}

export function parseDiditWebhookPayload(body: unknown): DiditDecisionSummary | null {
  const parsed = DiditWebhookSchema.safeParse(body);
  if (!parsed.success) return null;
  const data = parsed.data;
  const idv =
    data.decision?.id_verification ??
    data.id_verification ??
    data.decision?.id_verifications?.[0] ??
    data.id_verifications?.[0];
  const fullName =
    idv?.full_name ?? ([idv?.first_name, idv?.last_name].filter(Boolean).join(' ') || undefined);
  return {
    sessionId: data.session_id,
    status: normalizeDiditStatus(data.status),
    vendorData: data.vendor_data ?? '',
    fullName,
    documentNumber: idv?.document_number,
    countryCode: idv?.issuing_state ?? idv?.issuing_state_code,
    updatedAt: toIsoTimestamp(data.updated_at ?? data.timestamp ?? data.created_at),
  };
}

function readStringField(
  record: Record<string, unknown>,
  ...keys: readonly string[]
): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
  }
  return undefined;
}

function extractVendorData(
  root: Record<string, unknown>,
  nested?: Record<string, unknown>
): string {
  const direct = readStringField(root, 'vendor_data');
  if (direct) return direct;
  if (isRecord(root.subject)) {
    const fromSubject = readStringField(root.subject, 'vendor_data');
    if (fromSubject) return fromSubject;
  }
  if (isRecord(root.metadata) && isRecord(root.metadata.subject)) {
    const fromMeta = readStringField(root.metadata.subject, 'vendor_data');
    if (fromMeta) return fromMeta;
  }
  if (nested) {
    const fromNested = readStringField(nested, 'vendor_data');
    if (fromNested) return fromNested;
    if (isRecord(nested.subject)) {
      const fromNestedSubject = readStringField(nested.subject, 'vendor_data');
      if (fromNestedSubject) return fromNestedSubject;
    }
  }
  return '';
}

export function parseDiditWebhookEvent(body: unknown): DiditWebhookEvent | null {
  if (!isRecord(body)) return null;
  const webhookType = (
    readStringField(body, 'webhook_type', 'event_type', 'type') ?? ''
  ).toLowerCase();
  const nestedData = isRecord(body.data) ? body.data : undefined;

  const alertId =
    readStringField(body, 'alert_id') ??
    (nestedData ? readStringField(nestedData, 'alert_id', 'id') : undefined);
  if (
    webhookType === 'wallet.alert.triggered' ||
    webhookType === 'wallet_alert' ||
    alertId !== undefined
  ) {
    const resolvedAlertId = alertId ?? readStringField(body, 'id', 'event_id');
    if (!resolvedAlertId) return null;
    const severity =
      readStringField(body, 'severity') ??
      (nestedData ? readStringField(nestedData, 'severity') : undefined) ??
      'MEDIUM';
    const walletAddress =
      readStringField(body, 'wallet_address', 'address') ??
      (nestedData ? readStringField(nestedData, 'wallet_address', 'address') : undefined);
    return {
      kind: 'wallet_alert',
      alertId: resolvedAlertId,
      vendorData: extractVendorData(body, nestedData),
      severity,
      ...(walletAddress ? { walletAddress } : {}),
      updatedAt: toIsoTimestamp(
        body.updated_at ?? body.timestamp ?? body.created_at ?? nestedData?.updated_at
      ),
    };
  }

  const txId =
    readStringField(body, 'txn_id', 'transaction_id') ??
    (nestedData ? readStringField(nestedData, 'txn_id', 'transaction_id') : undefined);
  if (
    webhookType === 'transaction.created' ||
    webhookType === 'transaction.status.updated' ||
    (txId !== undefined && readStringField(body, 'session_id') === undefined)
  ) {
    if (!txId) return null;
    const rawStatus =
      readStringField(body, 'status') ??
      (nestedData ? readStringField(nestedData, 'status') : undefined);
    if (!rawStatus) return null;
    const rawScore = body.score ?? nestedData?.score;
    const rawRules = body.rule_runs ?? nestedData?.rule_runs;
    return {
      kind: 'transaction_monitoring',
      transactionId: txId,
      status: normalizeDiditTransactionStatus(rawStatus),
      score: toFiniteNumber(rawScore, 0),
      vendorData: extractVendorData(body, nestedData),
      ruleRuns: normalizeRuleRuns(rawRules),
      updatedAt: toIsoTimestamp(
        body.updated_at ?? body.timestamp ?? body.created_at ?? nestedData?.updated_at
      ),
    };
  }

  const summary = parseDiditWebhookPayload(body);
  if (summary) {
    return { kind: 'kyc_session', summary };
  }
  return null;
}

function parseWebhookDestination(raw: unknown): DiditWebhookDestination | null {
  const parsed = RawWebhookDestinationSchema.safeParse(raw);
  if (!parsed.success) return null;
  const data = parsed.data;
  const id = data.uuid ?? data.id ?? '';
  if (!id) return null;
  return {
    id,
    label: data.label ?? data.url,
    url: data.url,
    subscribedEvents: data.subscribed_events ?? [],
    ...(data.webhook_version ? { webhookVersion: data.webhook_version } : {}),
    ...(data.enabled !== undefined ? { enabled: data.enabled } : {}),
    ...(data.secret_shared_key ? { secretSharedKey: data.secret_shared_key } : {}),
  };
}

function extractListItems(payload: unknown, ...keys: readonly string[]): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (!isRecord(payload)) return [];
  for (const key of keys) {
    const candidate = payload[key];
    if (Array.isArray(candidate)) return candidate;
  }
  return [];
}

function evaluateMockTransaction(input: ScreenTransactionInput): DiditTransactionScreeningResult {
  const counterpartyLower = input.counterpartyName.toLowerCase();
  const sanctioned = counterpartyLower.includes('sanctioned') || counterpartyLower.includes('ofac');
  const screenedAt = new Date().toISOString();

  if (sanctioned || input.amount >= 50_000) {
    const ruleRuns: DiditTransactionRuleRun[] = [];
    if (sanctioned) {
      ruleRuns.push({
        ruleId: 'mock_sanctions_watchlist',
        ruleName: 'Sanctions & OFAC Watchlist',
        matched: true,
        action: 'DECLINE',
        severity: 'CRITICAL',
        scoreDelta: 95,
        reason: 'Counterparty matched sanctions or OFAC screening list.',
      });
    }
    if (input.amount >= 50_000) {
      ruleRuns.push({
        ruleId: 'mock_high_value_decline',
        ruleName: 'High-Value Limit',
        matched: true,
        action: 'DECLINE',
        severity: 'HIGH',
        scoreDelta: 90,
        reason: 'Transaction amount meets or exceeds decline threshold (50000).',
      });
    }
    return {
      transactionId: input.transactionId,
      status: 'DECLINED',
      score: sanctioned ? 95 : 90,
      ruleRuns,
      mock: true,
      screenedAt,
    };
  }

  if (input.amount >= 10_000) {
    return {
      transactionId: input.transactionId,
      status: 'IN_REVIEW',
      score: 55,
      ruleRuns: [
        {
          ruleId: 'mock_edd_review_threshold',
          ruleName: 'Enhanced Due Diligence Threshold',
          matched: true,
          action: 'IN_REVIEW',
          severity: 'MEDIUM',
          scoreDelta: 55,
          reason: 'Transaction amount meets or exceeds manual review threshold (10000).',
        },
      ],
      mock: true,
      screenedAt,
    };
  }

  return {
    transactionId: input.transactionId,
    status: 'APPROVED',
    score: 5,
    ruleRuns: [
      {
        ruleId: 'mock_baseline_aml',
        ruleName: 'Baseline AML Screening',
        matched: false,
        action: 'APPROVE',
        severity: 'LOW',
        scoreDelta: 5,
      },
    ],
    mock: true,
    screenedAt,
  };
}

export interface DiditKycClient {
  createSession(input: {
    readonly customerId: string;
    readonly callbackUrl?: string;
  }): Promise<DiditSessionResult>;
  getSessionDecision(sessionId: string): Promise<DiditDecisionSummary>;
  listWorkflows(): Promise<ReadonlyArray<DiditWorkflowSummary>>;
  screenTransaction(input: ScreenTransactionInput): Promise<DiditTransactionScreeningResult>;
  listWebhookDestinations(): Promise<ReadonlyArray<DiditWebhookDestination>>;
  ensureWebhookDestination(
    input: EnsureWebhookDestinationInput
  ): Promise<EnsureWebhookDestinationResult>;
  sendPhoneVerification(input: SendPhoneVerificationInput): Promise<DiditPhoneSendResult>;
  checkPhoneVerification(input: CheckPhoneVerificationInput): Promise<DiditPhoneCheckResult>;
  verifyWebhook(input: {
    readonly body: unknown;
    readonly signature: string | null;
    readonly timestamp: string | null;
    readonly nowSeconds?: number;
  }): Promise<
    | { readonly ok: true; readonly summary: DiditDecisionSummary }
    | { readonly ok: false; readonly reason: string }
  >;
  verifyWebhookEvent(input: {
    readonly rawBody?: string | Uint8Array;
    readonly body?: unknown;
    readonly signature: string | null;
    readonly signatureV2?: string | null;
    readonly timestamp: string | null;
    readonly nowSeconds?: number;
  }): Promise<
    | { readonly ok: true; readonly event: DiditWebhookEvent }
    | { readonly ok: false; readonly reason: string }
  >;
}

export function createDiditKycClient(config: DiditClientConfig): DiditKycClient {
  const fetchImpl =
    config.fetchImpl ?? (((input, init) => globalThis.fetch(input, init)) as typeof fetch);
  const mockDestinations: DiditWebhookDestination[] = [];

  function requireApiKey(operation: string): string {
    if (!config.apiKey) {
      throw new Error(`DIDIT_API_KEY is required for ${operation} when DIDIT_MOCK is not enabled.`);
    }
    return config.apiKey;
  }

  const client: DiditKycClient = {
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
        signal: AbortSignal.timeout(DIDIT_TIMEOUT_MS),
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

    async getSessionDecision(sessionId) {
      if (config.mock === true) {
        return {
          sessionId,
          status: 'approved',
          vendorData: '',
          updatedAt: new Date().toISOString(),
        };
      }

      const apiKey = requireApiKey('getSessionDecision');
      const url = `${DIDIT_SESSIONS_URL}${encodeURIComponent(sessionId)}/decision/`;
      const response = await fetchImpl(url, {
        method: 'GET',
        headers: {
          'x-api-key': apiKey,
        },
        signal: AbortSignal.timeout(DIDIT_TIMEOUT_MS),
      });

      if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw new Error(
          `Didit session decision fetch failed (${response.status}): ${text.slice(0, 200)}`
        );
      }

      const payload: unknown = await response.json();
      const summary = parseDiditWebhookPayload(payload);
      if (!summary) {
        throw new Error('Didit session decision response missing required fields.');
      }
      return summary;
    },

    async listWorkflows() {
      if (config.mock === true) {
        return [
          {
            id: config.workflowId ?? 'wf_mock_kyc_default',
            name: 'Mock KYC Workflow',
            status: 'active',
          },
        ];
      }

      const apiKey = requireApiKey('listWorkflows');
      const response = await fetchImpl(DIDIT_WORKFLOWS_URL, {
        method: 'GET',
        headers: {
          'x-api-key': apiKey,
        },
        signal: AbortSignal.timeout(DIDIT_TIMEOUT_MS),
      });

      if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw new Error(`Didit workflow list failed (${response.status}): ${text.slice(0, 200)}`);
      }

      const payload: unknown = await response.json();
      const rawItems = extractListItems(payload, 'results', 'workflows', 'data');
      const workflows: DiditWorkflowSummary[] = [];
      for (const item of rawItems) {
        const parsed = RawWorkflowSchema.safeParse(item);
        if (!parsed.success) continue;
        const data = parsed.data;
        const id = data.workflow_id ?? data.id ?? data.uuid;
        if (!id) continue;
        const status =
          data.status ??
          (data.is_active === false ? 'inactive' : data.is_active === true ? 'active' : undefined);
        workflows.push({
          id,
          name: data.workflow_label ?? data.name ?? data.label ?? id,
          ...(status ? { status } : {}),
        });
      }
      return workflows;
    },

    async screenTransaction(input) {
      if (config.mock === true) {
        return evaluateMockTransaction(input);
      }

      const apiKey = requireApiKey('screenTransaction');
      const category: 'finance' =
        input.category === 'crypto' || !input.category ? 'finance' : input.category;
      const subjectFullName =
        input.subjectFullName?.trim() || input.customerId.trim() || 'Pasillo Customer';

      const response = await fetchImpl(DIDIT_TRANSACTIONS_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': apiKey,
        },
        body: JSON.stringify({
          transaction_id: input.transactionId,
          transaction_category: category,
          transaction_details: {
            direction: input.direction,
            amount: input.amount,
            currency: input.currency,
            ...(input.chain ? { chain: input.chain } : {}),
            ...(input.txHash ? { tx_hash: input.txHash } : {}),
          },
          subject: {
            entity_type: 'individual',
            vendor_data: diditVendorDataForCustomer(input.customerId),
            full_name: subjectFullName,
          },
          counterparty: {
            entity_type: input.counterpartyType ?? 'individual',
            full_name: input.counterpartyName,
            ...(input.counterpartyWalletAddress
              ? { wallet_address: input.counterpartyWalletAddress }
              : {}),
          },
        }),
        signal: AbortSignal.timeout(DIDIT_TIMEOUT_MS),
      });

      if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw new Error(
          `Didit transaction screening failed (${response.status}): ${text.slice(0, 200)}`
        );
      }

      const rawJson: unknown = await response.json();
      const parsed = DiditTransactionResponseSchema.safeParse(rawJson);
      if (!parsed.success) {
        throw new Error('Didit transaction screening response missing required fields.');
      }

      const data = parsed.data;
      return {
        transactionId: data.txn_id ?? data.transaction_id ?? data.uuid ?? input.transactionId,
        status: normalizeDiditTransactionStatus(data.status),
        score: toFiniteNumber(data.score, 0),
        ruleRuns: normalizeRuleRuns(data.rule_runs),
        mock: false,
        screenedAt: toIsoTimestamp(data.screened_at ?? data.updated_at ?? data.created_at),
      };
    },

    async listWebhookDestinations() {
      if (config.mock === true) {
        return [...mockDestinations];
      }

      const apiKey = requireApiKey('listWebhookDestinations');
      const response = await fetchImpl(DIDIT_WEBHOOK_DESTINATIONS_URL, {
        method: 'GET',
        headers: {
          'x-api-key': apiKey,
        },
        signal: AbortSignal.timeout(DIDIT_TIMEOUT_MS),
      });

      if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw new Error(
          `Didit webhook destinations list failed (${response.status}): ${text.slice(0, 200)}`
        );
      }

      const payload: unknown = await response.json();
      const items = extractListItems(payload, 'results', 'destinations', 'data');
      const destinations: DiditWebhookDestination[] = [];
      for (const item of items) {
        const parsed = parseWebhookDestination(item);
        if (parsed) destinations.push(parsed);
      }
      return destinations;
    },

    async ensureWebhookDestination(input) {
      const normalizedTargetUrl = input.url.trim();
      const existingList = await client.listWebhookDestinations();
      const existing = existingList.find((dest) => dest.url.trim() === normalizedTargetUrl);
      if (existing) {
        return {
          created: false,
          destination: existing,
          ...(existing.secretSharedKey ? { secretSharedKey: existing.secretSharedKey } : {}),
        };
      }

      const webhookVersion = input.webhookVersion ?? 'v3';
      if (config.mock === true) {
        const secretSharedKey = `didit_mock_whsec_${crypto.randomUUID().replace(/-/g, '')}`;
        const destination: DiditWebhookDestination = {
          id: `whd_mock_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
          label: input.label,
          url: normalizedTargetUrl,
          subscribedEvents: [...input.subscribedEvents],
          webhookVersion,
          enabled: true,
          secretSharedKey,
        };
        mockDestinations.push(destination);
        return {
          created: true,
          destination,
          secretSharedKey,
        };
      }

      const apiKey = requireApiKey('ensureWebhookDestination');
      const response = await fetchImpl(DIDIT_WEBHOOK_DESTINATIONS_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': apiKey,
        },
        body: JSON.stringify({
          label: input.label,
          url: normalizedTargetUrl,
          subscribed_events: [...input.subscribedEvents],
          webhook_version: webhookVersion,
        }),
        signal: AbortSignal.timeout(DIDIT_TIMEOUT_MS),
      });

      if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw new Error(
          `Didit webhook destination creation failed (${response.status}): ${text.slice(0, 200)}`
        );
      }

      const payload: unknown = await response.json();
      const destination = parseWebhookDestination(payload);
      if (!destination || !destination.secretSharedKey) {
        throw new Error(
          'Didit webhook destination response missing destination id, url, or secret_shared_key.'
        );
      }
      return {
        created: true,
        destination,
        secretSharedKey: destination.secretSharedKey,
      };
    },

    async sendPhoneVerification(input) {
      const channel: DiditPhoneChannel = input.channel ?? 'whatsapp';
      if (config.mock === true) {
        return {
          requestId: `didit_phone_mock_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
          phoneNumber: input.phoneNumber,
          channel,
          status: 'sent',
          mock: true,
        };
      }

      const apiKey = requireApiKey('sendPhoneVerification');
      const response = await fetchImpl(DIDIT_PHONE_SEND_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': apiKey,
        },
        body: JSON.stringify({
          phone_number: input.phoneNumber,
          options: {
            preferred_channel: channel,
          },
          ...(input.vendorData ? { vendor_data: input.vendorData } : {}),
        }),
        signal: AbortSignal.timeout(DIDIT_TIMEOUT_MS),
      });

      if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw new Error(`Didit phone OTP send failed (${response.status}): ${text.slice(0, 200)}`);
      }

      const payload: unknown = await response.json();
      const record = isRecord(payload) ? payload : {};
      const requestId =
        readStringField(record, 'request_id', 'id', 'uuid') ??
        `didit_phone_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
      const status = readStringField(record, 'status') ?? 'sent';
      const returnedChannel = readStringField(record, 'channel');
      return {
        requestId,
        phoneNumber: readStringField(record, 'phone_number') ?? input.phoneNumber,
        channel: returnedChannel === 'sms' ? 'sms' : channel,
        status,
        mock: false,
      };
    },

    async checkPhoneVerification(input) {
      if (config.mock === true) {
        const verified = input.code.trim() === '123456';
        return {
          verified,
          phoneNumber: input.phoneNumber,
          status: verified ? 'approved' : 'declined',
          disposable: false,
          voip: false,
          mock: true,
        };
      }

      const apiKey = requireApiKey('checkPhoneVerification');
      const response = await fetchImpl(DIDIT_PHONE_CHECK_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': apiKey,
        },
        body: JSON.stringify({
          phone_number: input.phoneNumber,
          code: input.code,
        }),
        signal: AbortSignal.timeout(DIDIT_TIMEOUT_MS),
      });

      if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw new Error(`Didit phone OTP check failed (${response.status}): ${text.slice(0, 200)}`);
      }

      const payload: unknown = await response.json();
      const record = isRecord(payload) ? payload : {};
      const phoneMeta = isRecord(record.phone) ? record.phone : record;
      const status = readStringField(record, 'status') ?? 'declined';
      const normalizedStatus = status.toLowerCase();
      const verified =
        record.verified === true ||
        normalizedStatus === 'approved' ||
        normalizedStatus === 'verified';
      const carrier = readStringField(phoneMeta, 'carrier');
      const lineType = readStringField(phoneMeta, 'line_type');
      return {
        verified,
        phoneNumber: readStringField(record, 'phone_number') ?? input.phoneNumber,
        status,
        ...(carrier ? { carrier } : {}),
        ...(lineType ? { lineType } : {}),
        ...(typeof phoneMeta.disposable === 'boolean' ? { disposable: phoneMeta.disposable } : {}),
        ...(typeof phoneMeta.voip === 'boolean' ? { voip: phoneMeta.voip } : {}),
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

    async verifyWebhookEvent(input) {
      if (!config.webhookSecret) {
        return { ok: false, reason: 'missing_didit_webhook_secret' };
      }
      const valid = await verifyDiditWebhookSignature({
        rawBody: input.rawBody,
        body: input.body,
        signature: input.signature,
        signatureV2: input.signatureV2,
        timestamp: input.timestamp,
        secret: config.webhookSecret,
        nowSeconds: input.nowSeconds,
      });
      if (!valid) {
        return { ok: false, reason: 'invalid_didit_signature_or_timestamp' };
      }

      let resolvedBody = input.body;
      if (resolvedBody === undefined && input.rawBody !== undefined) {
        const parsed = tryParseJson(decodeUtf8(input.rawBody));
        if (!parsed.ok) {
          return { ok: false, reason: 'invalid_didit_payload' };
        }
        resolvedBody = parsed.value;
      }

      const event = parseDiditWebhookEvent(resolvedBody);
      if (!event) {
        return { ok: false, reason: 'invalid_didit_payload' };
      }
      return { ok: true, event };
    },
  };

  return client;
}
