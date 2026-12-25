import { downloadWhatsAppMedia, type DownloadWhatsAppMediaResult } from './audio';
import type { WhatsAppVisionConfig } from './types';

export const MAX_WHATSAPP_VISION_BYTES = 5 * 1024 * 1024;
export const WHATSAPP_VISION_TIMEOUT_MS = 12_000;
export const DEFAULT_GOOGLE_VISION_MODEL = 'gemini-2.5-flash';
export const DEFAULT_OPENAI_VISION_MODEL = 'gpt-4o-mini';

export const VISION_DOCUMENT_KINDS = ['bank_slip', 'utility_bill', 'payment_qr', 'other'] as const;
export type VisionDocumentKind = (typeof VISION_DOCUMENT_KINDS)[number];

export interface WhatsAppVisionExtraction {
  readonly kind: VisionDocumentKind;
  readonly summary: string;
  readonly bankName?: string;
  readonly accountNumber?: string;
  readonly holderName?: string;
  readonly documentId?: string;
  readonly billerName?: string;
  readonly referenceNumber?: string;
  readonly amount?: string;
  readonly currency?: string;
}

export type WhatsAppVisionProvider = 'gemini' | 'openai';

export interface NormalizedWhatsAppVisionMime {
  readonly mimeType:
    | 'image/jpeg'
    | 'image/png'
    | 'image/webp'
    | 'image/gif'
    | 'image/heic'
    | 'image/heif'
    | 'application/pdf';
  readonly filename: string;
  readonly isPdf: boolean;
}

export interface DownloadWhatsAppVisionMediaInput {
  readonly mediaId: string;
  readonly accessToken: string;
  readonly apiVersion?: string;
  readonly maxBytes?: number;
  readonly graphOrigin?: string;
  readonly fetchImpl?: typeof fetch;
}

export interface ExtractWhatsAppVisionBytesInput {
  readonly bytes: Uint8Array;
  readonly mimeType?: string;
  readonly filename?: string;
  readonly config?: WhatsAppVisionConfig;
  readonly timeoutMs?: number;
}

export interface ExtractWhatsAppMediaVisionInput {
  readonly mediaId: string;
  readonly accessToken: string;
  readonly mimeType?: string;
  readonly filename?: string;
  readonly apiVersion?: string;
  readonly graphOrigin?: string;
  readonly maxBytes?: number;
  readonly config?: WhatsAppVisionConfig;
  readonly timeoutMs?: number;
}

export type ExtractWhatsAppVisionResult =
  | {
      readonly ok: true;
      readonly provider: WhatsAppVisionProvider;
      readonly extraction: WhatsAppVisionExtraction;
    }
  | {
      readonly ok: false;
      readonly reason:
        | 'vision_not_configured'
        | 'missing_credentials'
        | 'empty_media'
        | 'too_large'
        | 'unsupported_mime_type'
        | 'ssrf_blocked'
        | 'download_failed'
        | 'vision_failed'
        | 'invalid_response';
      readonly error: string;
    };

const VISION_MIME_TABLE: Readonly<Record<string, NormalizedWhatsAppVisionMime>> = {
  'image/jpeg': { mimeType: 'image/jpeg', filename: 'document.jpg', isPdf: false },
  'image/jpg': { mimeType: 'image/jpeg', filename: 'document.jpg', isPdf: false },
  'image/png': { mimeType: 'image/png', filename: 'document.png', isPdf: false },
  'image/webp': { mimeType: 'image/webp', filename: 'document.webp', isPdf: false },
  'image/gif': { mimeType: 'image/gif', filename: 'document.gif', isPdf: false },
  'image/heic': { mimeType: 'image/heic', filename: 'document.heic', isPdf: false },
  'image/heif': { mimeType: 'image/heif', filename: 'document.heif', isPdf: false },
  'application/pdf': { mimeType: 'application/pdf', filename: 'document.pdf', isPdf: true },
};

const EXTENSION_MIME_TABLE: Readonly<Record<string, NormalizedWhatsAppVisionMime>> = {
  '.jpg': VISION_MIME_TABLE['image/jpeg']!,
  '.jpeg': VISION_MIME_TABLE['image/jpeg']!,
  '.png': VISION_MIME_TABLE['image/png']!,
  '.webp': VISION_MIME_TABLE['image/webp']!,
  '.gif': VISION_MIME_TABLE['image/gif']!,
  '.heic': VISION_MIME_TABLE['image/heic']!,
  '.heif': VISION_MIME_TABLE['image/heif']!,
  '.pdf': VISION_MIME_TABLE['application/pdf']!,
};

const VALID_VISION_KINDS: ReadonlySet<string> = new Set(VISION_DOCUMENT_KINDS);

const VISION_OCR_PROMPT = [
  'Extract structured payment or billing details from this WhatsApp image or PDF document.',
  'Return ONLY a valid JSON object matching this exact schema:',
  '{',
  '  "kind": "bank_slip" | "utility_bill" | "payment_qr" | "other",',
  '  "summary": "concise factual description of the visible document",',
  '  "bankName": "optional bank name if visible",',
  '  "accountNumber": "optional bank account, CLABE, IBAN, or CCI if visible",',
  '  "holderName": "optional account holder or recipient name if visible",',
  '  "documentId": "optional national ID, cedula, RFC, CURP, or CPF if visible",',
  '  "billerName": "optional utility or merchant biller name if visible",',
  '  "referenceNumber": "optional bill, invoice, or payment reference number if visible",',
  '  "amount": "optional numeric amount string such as 125.50 if visible",',
  '  "currency": "optional 3-letter ISO currency code such as USD, MXN, COP, EUR if visible"',
  '}',
  'Omit optional fields that are not clearly visible. Never invent values.',
].join('\n');

const wrapFetch = (fetchImpl?: typeof fetch): typeof fetch =>
  fetchImpl ?? (((u, init) => globalThis.fetch(u, init)) as typeof fetch);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 8192;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

async function withAbortTimeout<T>(
  timeoutMs: number,
  run: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const controller = new AbortController();
  let timerId: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timerId = setTimeout(() => {
      controller.abort();
      reject(new Error(`Vision OCR timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });
  try {
    return await Promise.race([run(controller.signal), timeoutPromise]);
  } finally {
    if (timerId !== undefined) {
      clearTimeout(timerId);
    }
  }
}

export function normalizeWhatsAppVisionMimeType(
  rawMime?: string,
  filename?: string
): NormalizedWhatsAppVisionMime | null {
  const base = rawMime?.split(';')[0]?.trim().toLowerCase() ?? '';
  if (base && VISION_MIME_TABLE[base]) {
    const spec = VISION_MIME_TABLE[base];
    const safeFilename = filename?.trim();
    return safeFilename ? { ...spec, filename: safeFilename } : spec;
  }
  const cleanName = filename?.trim().toLowerCase() ?? '';
  const dotIdx = cleanName.lastIndexOf('.');
  if (dotIdx >= 0) {
    const ext = cleanName.slice(dotIdx);
    const spec = EXTENSION_MIME_TABLE[ext];
    if (spec) {
      return { ...spec, filename: filename!.trim() };
    }
  }
  return null;
}

function readOptionalCleanString(value: unknown, maxLen = 160): string | undefined {
  if (typeof value === 'string') {
    const cleaned = value.replace(/\s+/g, ' ').trim();
    return cleaned ? cleaned.slice(0, maxLen) : undefined;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value).slice(0, maxLen);
  }
  return undefined;
}

function stripJsonCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced?.[1] ? fenced[1].trim() : trimmed;
}

export function parseVisionExtractionJson(rawText: string): WhatsAppVisionExtraction | null {
  const cleaned = stripJsonCodeFences(rawText);
  if (!cleaned) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    return null;
  }

  if (!isRecord(parsed)) return null;

  const summary = readOptionalCleanString(parsed.summary, 400);
  if (!summary) return null;

  const rawKind = typeof parsed.kind === 'string' ? parsed.kind.trim().toLowerCase() : 'other';
  const kind: VisionDocumentKind = VALID_VISION_KINDS.has(rawKind)
    ? (rawKind as VisionDocumentKind)
    : 'other';

  const bankName = readOptionalCleanString(parsed.bankName);
  const accountNumber = readOptionalCleanString(parsed.accountNumber);
  const holderName = readOptionalCleanString(parsed.holderName);
  const documentId = readOptionalCleanString(parsed.documentId);
  const billerName = readOptionalCleanString(parsed.billerName);
  const referenceNumber = readOptionalCleanString(parsed.referenceNumber);
  const amount = readOptionalCleanString(parsed.amount, 48);
  const rawCurrency = readOptionalCleanString(parsed.currency, 12);
  const currency = rawCurrency ? rawCurrency.toUpperCase() : undefined;

  return {
    kind,
    summary,
    ...(bankName ? { bankName } : {}),
    ...(accountNumber ? { accountNumber } : {}),
    ...(holderName ? { holderName } : {}),
    ...(documentId ? { documentId } : {}),
    ...(billerName ? { billerName } : {}),
    ...(referenceNumber ? { referenceNumber } : {}),
    ...(amount ? { amount } : {}),
    ...(currency ? { currency } : {}),
  };
}

function extractGeminiText(payload: unknown): string {
  if (!isRecord(payload) || !Array.isArray(payload.candidates)) {
    return '';
  }
  const firstCandidate: unknown = payload.candidates[0];
  if (!isRecord(firstCandidate) || !isRecord(firstCandidate.content)) {
    return '';
  }
  const parts = firstCandidate.content.parts;
  if (!Array.isArray(parts)) {
    return '';
  }
  const texts: string[] = [];
  for (const part of parts) {
    if (isRecord(part) && typeof part.text === 'string') {
      texts.push(part.text);
    }
  }
  return texts.join('\n').trim();
}

function extractOpenAiText(payload: unknown): string {
  if (!isRecord(payload) || !Array.isArray(payload.choices)) {
    return '';
  }
  const firstChoice: unknown = payload.choices[0];
  if (!isRecord(firstChoice) || !isRecord(firstChoice.message)) {
    return '';
  }
  const content = firstChoice.message.content;
  if (typeof content === 'string') {
    return content.trim();
  }
  if (Array.isArray(content)) {
    const texts: string[] = [];
    for (const part of content) {
      if (isRecord(part) && typeof part.text === 'string') {
        texts.push(part.text);
      }
    }
    return texts.join('\n').trim();
  }
  return '';
}

export async function downloadWhatsAppVisionMedia(
  input: DownloadWhatsAppVisionMediaInput
): Promise<DownloadWhatsAppMediaResult> {
  return downloadWhatsAppMedia({
    mediaId: input.mediaId,
    accessToken: input.accessToken,
    apiVersion: input.apiVersion,
    graphOrigin: input.graphOrigin,
    maxBytes: input.maxBytes ?? MAX_WHATSAPP_VISION_BYTES,
    normalizeMime: 'raw',
    mediaLabel: 'Vision media',
    fetchImpl: input.fetchImpl,
  });
}

export async function extractWhatsAppVisionFromBytes(
  input: ExtractWhatsAppVisionBytesInput
): Promise<ExtractWhatsAppVisionResult> {
  const googleApiKey = input.config?.googleApiKey?.trim();
  const openaiApiKey = input.config?.openaiApiKey?.trim();
  if (!googleApiKey && !openaiApiKey) {
    return {
      ok: false,
      reason: 'vision_not_configured',
      error:
        'Vision OCR is not configured (GOOGLE_GENERATIVE_AI_API_KEY or OPENAI_API_KEY required).',
    };
  }

  if (input.bytes.byteLength === 0) {
    return { ok: false, reason: 'empty_media', error: 'Media payload is empty.' };
  }
  if (input.bytes.byteLength > MAX_WHATSAPP_VISION_BYTES) {
    return {
      ok: false,
      reason: 'too_large',
      error: `Vision media exceeds ${MAX_WHATSAPP_VISION_BYTES} bytes.`,
    };
  }

  const normalized = normalizeWhatsAppVisionMimeType(input.mimeType, input.filename);
  if (!normalized) {
    return {
      ok: false,
      reason: 'unsupported_mime_type',
      error: `Unsupported vision MIME type: "${input.mimeType ?? 'unknown'}".`,
    };
  }

  const fetchFn = wrapFetch(input.config?.fetchImpl);
  const timeoutMs = input.timeoutMs ?? WHATSAPP_VISION_TIMEOUT_MS;
  const base64 = uint8ArrayToBase64(input.bytes);
  const errors: string[] = [];
  let sawInvalidJson = false;

  if (googleApiKey) {
    try {
      const model = input.config?.googleVisionModel?.trim() || DEFAULT_GOOGLE_VISION_MODEL;
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(googleApiKey)}`;
      const rawText = await withAbortTimeout(timeoutMs, async (signal) => {
        const res = await fetchFn(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            contents: [
              {
                parts: [
                  { text: VISION_OCR_PROMPT },
                  {
                    inline_data: {
                      mime_type: normalized.mimeType,
                      data: base64,
                    },
                  },
                ],
              },
            ],
            generationConfig: {
              temperature: 0,
              responseMimeType: 'application/json',
            },
          }),
          signal,
        });
        if (!res.ok) {
          throw new Error(`Gemini Vision failed (${res.status})`);
        }
        const json: unknown = await res.json();
        return extractGeminiText(json);
      });
      const extraction = parseVisionExtractionJson(rawText);
      if (extraction) {
        return { ok: true, provider: 'gemini', extraction };
      }
      sawInvalidJson = true;
      errors.push('Gemini Vision returned invalid or incomplete JSON.');
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  if (openaiApiKey) {
    try {
      const model = input.config?.openaiVisionModel?.trim() || DEFAULT_OPENAI_VISION_MODEL;
      const dataUrl = `data:${normalized.mimeType};base64,${base64}`;
      const mediaPart = normalized.isPdf
        ? {
            type: 'file',
            file: {
              filename: normalized.filename,
              file_data: dataUrl,
            },
          }
        : {
            type: 'image_url',
            image_url: {
              url: dataUrl,
            },
          };

      const rawText = await withAbortTimeout(timeoutMs, async (signal) => {
        const res = await fetchFn('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: {
            authorization: `Bearer ${openaiApiKey}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            model,
            temperature: 0,
            max_tokens: 512,
            response_format: { type: 'json_object' },
            messages: [
              {
                role: 'user',
                content: [{ type: 'text', text: VISION_OCR_PROMPT }, mediaPart],
              },
            ],
          }),
          signal,
        });
        if (!res.ok) {
          throw new Error(`OpenAI Vision failed (${res.status})`);
        }
        const json: unknown = await res.json();
        return extractOpenAiText(json);
      });
      const extraction = parseVisionExtractionJson(rawText);
      if (extraction) {
        return { ok: true, provider: 'openai', extraction };
      }
      sawInvalidJson = true;
      errors.push('OpenAI Vision returned invalid or incomplete JSON.');
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  return {
    ok: false,
    reason: sawInvalidJson && errors.length === 1 ? 'invalid_response' : 'vision_failed',
    error: errors.join('; ') || 'Vision OCR failed across configured providers.',
  };
}

export async function extractWhatsAppMediaVision(
  input: ExtractWhatsAppMediaVisionInput
): Promise<ExtractWhatsAppVisionResult> {
  const googleApiKey = input.config?.googleApiKey?.trim();
  const openaiApiKey = input.config?.openaiApiKey?.trim();
  if (!googleApiKey && !openaiApiKey) {
    return {
      ok: false,
      reason: 'vision_not_configured',
      error:
        'Vision OCR is not configured (GOOGLE_GENERATIVE_AI_API_KEY or OPENAI_API_KEY required).',
    };
  }

  const accessToken = input.accessToken.trim();
  const mediaId = input.mediaId.trim();
  if (!accessToken || !mediaId) {
    return {
      ok: false,
      reason: 'missing_credentials',
      error: 'Missing WhatsApp access token or mediaId for Vision OCR.',
    };
  }

  const downloaded = await downloadWhatsAppVisionMedia({
    mediaId,
    accessToken,
    apiVersion: input.apiVersion,
    graphOrigin: input.graphOrigin,
    maxBytes: input.maxBytes ?? MAX_WHATSAPP_VISION_BYTES,
    fetchImpl: input.config?.fetchImpl,
  });
  if (!downloaded.ok) {
    return downloaded;
  }

  return extractWhatsAppVisionFromBytes({
    bytes: downloaded.bytes,
    mimeType:
      downloaded.mimeType && downloaded.mimeType !== 'application/octet-stream'
        ? downloaded.mimeType
        : input.mimeType,
    filename: input.filename,
    config: input.config,
    timeoutMs: input.timeoutMs,
  });
}

export function formatVisionExtractionContext(
  extraction: WhatsAppVisionExtraction,
  caption?: string
): string {
  const details: string[] = [`kind=${extraction.kind}`, `summary=${extraction.summary}`];
  if (extraction.bankName) details.push(`bank=${extraction.bankName}`);
  if (extraction.accountNumber) details.push(`account=${extraction.accountNumber}`);
  if (extraction.holderName) details.push(`holder=${extraction.holderName}`);
  if (extraction.documentId) details.push(`documentId=${extraction.documentId}`);
  if (extraction.billerName) details.push(`biller=${extraction.billerName}`);
  if (extraction.referenceNumber) details.push(`reference=${extraction.referenceNumber}`);
  if (extraction.amount) {
    details.push(
      `amount=${extraction.amount}${extraction.currency ? ` ${extraction.currency}` : ''}`
    );
  } else if (extraction.currency) {
    details.push(`currency=${extraction.currency}`);
  }

  const ocrBlock = `[Attached document OCR: ${details.join(' | ')}]`;
  const trimmedCaption = caption?.trim();
  return trimmedCaption ? `${trimmedCaption}\n\n${ocrBlock}` : ocrBlock;
}
