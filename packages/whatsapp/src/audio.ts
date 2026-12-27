import { resolveVoiceLocaleSpec } from '@stellar-whatsapp/intelligence';
import { DEFAULT_WHATSAPP_GRAPH_API_VERSION } from './adapters/whatsapp';
import type { WhatsAppAudioConfig, WhatsAppVoiceLocale } from './types';

export const MAX_WHATSAPP_AUDIO_BYTES = 4 * 1024 * 1024;
export const WHATSAPP_VOICE_MAX_CHARS = 450;
export const WHATSAPP_VOICE_NOTE_BUDGET_MS = 7_500;
export const WHATSAPP_STT_TIMEOUT_MS = 10_000;
export const AUDIO_PLACEHOLDER_TEXT_RE = /^\[(?:audio|voice)\s+message\]$/i;
export const DEFAULT_GOOGLE_STT_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_ELEVENLABS_VOICE_ID = 'qoHnXuIkkICzacInt72I';

const EXPLICIT_AUDIO_LATIN_PATTERNS: readonly string[] = [
  'voice\\s+(?:note|reply|message|briefing)',
  'audio\\s+(?:briefing|summary|reply|note|message)',
  'send\\s+(?:me\\s+)?(?:an?\\s+)?(?:audio|voice)',
  'reply\\s+(?:with|in|by)\\s+(?:an?\\s+)?(?:audio|voice)',
  '(?:en|por|un|con)\\s+[aá]udio',
  'nota\\s+de\\s+voz',
  'mensaje\\s+de\\s+voz',
  'resumen\\s+en\\s+[aá]udio',
  'resp[oó]nde(?:me)?\\s+(?:con|en|por)\\s+(?:un\\s+)?(?:[aá]udio|voz|nota\\s+de\\s+voz)',
  'm[aá]nda(?:me)?\\s+un\\s+[aá]udio',
  'env[ií]a(?:me)?\\s+un\\s+[aá]udio',
  '(?:em|por)\\s+[aá]udio',
  'manda\\s+um\\s+[aá]udio',
  'resumo\\s+em\\s+[aá]udio',
  'mensagem\\s+de\\s+voz',
  'responda\\s+(?:em|por|com)\\s+[aá]udio',
  'note\\s+vocale',
  'message\\s+vocal',
  'par\\s+audio',
  'r[eé]ponds?(?:-moi)?\\s+(?:en|par)\\s+(?:audio|vocal|voix)',
  'sprachnachricht',
  'per\\s+(?:audio|sprache|sprachnachricht)',
  'als\\s+(?:audio|sprachnachricht)',
  'messaggio\\s+vocale',
  'nota\\s+vocale',
  'in\\s+audio',
  'con\\s+(?:un\\s+)?(?:audio|vocale)',
  'spraakbericht',
  'gesproken\\s+bericht',
  'met\\s+(?:een\\s+)?audio',
  'sesli\\s+(?:mesaj|yan[iı]t|not)',
  'sesle\\s+(?:yan[iı]tla|cevapla)',
  'wiadomo[sś][cć]\\s+g[lł]osow[aą]',
  'notatk[aę]\\s+g[lł]osow[aą]',
  'g[lł]osowo',
  'w\\s+audio',
  'r[oö]stmeddelande',
  'talemeddelelse',
  'talemelding',
  'ääniviesti',
  'hlasov[aá]\\s+zpr[aá]va',
  'hlasov[aá]\\s+spr[aá]va',
  'hang[uü]zenet',
  'mesaj\\s+vocal',
  'glasovna\\s+poruka',
  'tin\\s+nh[aắ]n\\s+tho[aạ]i',
  'b[aằ]ng\\s+gi[oọ]ng\\s+n[oó]i',
  'b[aằ]ng\\s+[aâ]m\\s+thanh',
  'pesan\\s+suara',
  'mesej\\s+suara',
  'balas\\s+dengan\\s+(?:suara|audio)',
];

const EXPLICIT_AUDIO_SCRIPT_PATTERNS: readonly string[] = [
  '음성으로',
  '음성\\s*메시지',
  '보이스\\s*노트',
  '오디오로',
  '音声で',
  'ボイスメッセージ',
  '音声メッセージ',
  'オーディオで',
  '语音回复',
  '发语音',
  '语音消息',
  '用语音',
  '音频回复',
  'голосовым',
  'голосовое\\s+сообщение',
  'аудиосообщение',
  'в\\s+аудио',
  'голосовим',
  'голосове\\s+повідомлення',
  'аудіоповідомлення',
  'رسالة\\s+صوتية',
  'ملاحظة\\s+صوتية',
  'بصوت',
  'بالصوت',
  'صوتي[اًا]',
  'वॉयस\\s*नोट',
  'वॉइस\\s*नोट',
  'ऑडियो\\s*में',
  'आवाज़\\s*में',
  'वॉयस\\s*मैसेज',
  'குரல்\\s*செய்தி',
  'ஆடியோவில்',
  'குரலில்',
  'φωνητικό\\s+μήνυμα',
  'με\\s+ήχο',
];

export const EXPLICIT_AUDIO_REQUEST_RE = new RegExp(
  `(?:\\b(?:${EXPLICIT_AUDIO_LATIN_PATTERNS.join('|')})\\b|${EXPLICIT_AUDIO_SCRIPT_PATTERNS.join('|')})`,
  'iu'
);

const DEFAULT_GRAPH_ORIGIN = 'https://graph.facebook.com';
const MAX_REDIRECT_HOPS = 3;
const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);
const GEMINI_STT_PROMPT =
  "Transcribe this voice note verbatim in the speaker's original language. Output only the spoken transcript text with no commentary or quotes.";

export interface NormalizedWhatsAppAudioMime {
  readonly mimeType: string;
  readonly filename: string;
}

const AUDIO_MIME_TABLE: Readonly<Record<string, NormalizedWhatsAppAudioMime>> = {
  'audio/ogg': { mimeType: 'audio/ogg', filename: 'audio.ogg' },
  'audio/opus': { mimeType: 'audio/ogg', filename: 'audio.ogg' },
  'audio/mpeg': { mimeType: 'audio/mpeg', filename: 'audio.mp3' },
  'audio/mp3': { mimeType: 'audio/mpeg', filename: 'audio.mp3' },
  'audio/mp4': { mimeType: 'audio/mp4', filename: 'audio.m4a' },
  'audio/m4a': { mimeType: 'audio/mp4', filename: 'audio.m4a' },
  'audio/x-m4a': { mimeType: 'audio/mp4', filename: 'audio.m4a' },
  'audio/webm': { mimeType: 'audio/webm', filename: 'audio.webm' },
  'audio/wav': { mimeType: 'audio/wav', filename: 'audio.wav' },
  'audio/x-wav': { mimeType: 'audio/wav', filename: 'audio.wav' },
  'audio/wave': { mimeType: 'audio/wav', filename: 'audio.wav' },
  'audio/aac': { mimeType: 'audio/aac', filename: 'audio.aac' },
};

const DEFAULT_NORMALIZED_AUDIO_MIME: NormalizedWhatsAppAudioMime = {
  mimeType: 'audio/ogg',
  filename: 'audio.ogg',
};

const wrapFetch = (fetchImpl?: typeof fetch): typeof fetch =>
  fetchImpl ?? (((u, init) => globalThis.fetch(u, init)) as typeof fetch);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function copyOwnedBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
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
      reject(new Error(`Timed out after ${timeoutMs}ms`));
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

export function isAllowedWhatsAppMediaUrl(
  rawUrl: string,
  graphOrigin = DEFAULT_GRAPH_ORIGIN
): boolean {
  let parsed: URL;
  let graphUrl: URL;
  try {
    parsed = new URL(rawUrl);
    graphUrl = new URL(graphOrigin);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:' || graphUrl.protocol !== 'https:') {
    return false;
  }
  if (parsed.port !== '' || parsed.username !== '' || parsed.password !== '') {
    return false;
  }

  const host = parsed.hostname.toLowerCase();
  const graphHost = graphUrl.hostname.toLowerCase();
  if (!host || !graphHost) {
    return false;
  }

  const allowedBases = ['fbcdn.net', 'fbsbx.com', graphHost];
  return allowedBases.some((base) => host === base || host.endsWith(`.${base}`));
}

export function normalizeWhatsAppAudioMimeType(rawMime?: string): NormalizedWhatsAppAudioMime {
  if (!rawMime) {
    return DEFAULT_NORMALIZED_AUDIO_MIME;
  }
  const base = rawMime.split(';')[0]?.trim().toLowerCase() ?? '';
  return AUDIO_MIME_TABLE[base] ?? DEFAULT_NORMALIZED_AUDIO_MIME;
}

export interface DownloadWhatsAppMediaInput {
  readonly mediaId: string;
  readonly phoneNumberId?: string;
  readonly accessToken: string;
  readonly apiVersion?: string;
  readonly maxBytes?: number;
  readonly graphOrigin?: string;
  readonly normalizeMime?: 'audio' | 'raw';
  readonly mediaLabel?: string;
  readonly fetchImpl?: typeof fetch;
}

export type DownloadWhatsAppMediaResult =
  | {
      readonly ok: true;
      readonly bytes: Uint8Array;
      readonly mimeType: string;
      readonly sizeBytes: number;
    }
  | {
      readonly ok: false;
      readonly reason: 'missing_credentials' | 'too_large' | 'ssrf_blocked' | 'download_failed';
      readonly error: string;
    };

async function readResponseBytesWithLimit(
  response: Response,
  maxBytes: number,
  mediaLabel = 'Audio'
): Promise<
  | { readonly ok: true; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly reason: 'too_large' | 'download_failed'; readonly error: string }
> {
  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      return {
        ok: false,
        reason: 'too_large',
        error: `${mediaLabel} exceeds ${maxBytes} bytes (${declared} bytes declared).`,
      };
    }
  }

  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;

    const pump = async (): Promise<
      | { readonly ok: true; readonly bytes: Uint8Array }
      | {
          readonly ok: false;
          readonly reason: 'too_large' | 'download_failed';
          readonly error: string;
        }
    > => {
      const next = await reader.read();
      if (next.done) {
        if (total === 0) {
          return {
            ok: false,
            reason: 'download_failed',
            error: `Downloaded ${mediaLabel.toLowerCase()} payload is empty.`,
          };
        }
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          merged.set(chunk, offset);
          offset += chunk.byteLength;
        }
        return { ok: true, bytes: merged };
      }
      const chunk = next.value;
      total += chunk.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return {
          ok: false,
          reason: 'too_large',
          error: `${mediaLabel} exceeds ${maxBytes} bytes.`,
        };
      }
      chunks.push(chunk);
      return pump();
    };

    try {
      return await pump();
    } finally {
      reader.releaseLock();
    }
  }

  const raw = new Uint8Array(await response.arrayBuffer());
  if (raw.byteLength > maxBytes) {
    return {
      ok: false,
      reason: 'too_large',
      error: `${mediaLabel} exceeds ${maxBytes} bytes (${raw.byteLength} bytes).`,
    };
  }
  if (raw.byteLength === 0) {
    return {
      ok: false,
      reason: 'download_failed',
      error: `Downloaded ${mediaLabel.toLowerCase()} payload is empty.`,
    };
  }
  return { ok: true, bytes: raw };
}

export async function downloadWhatsAppMedia(
  input: DownloadWhatsAppMediaInput
): Promise<DownloadWhatsAppMediaResult> {
  const mediaId = input.mediaId.trim();
  const accessToken = input.accessToken.trim();
  if (!mediaId || !accessToken) {
    return {
      ok: false,
      reason: 'missing_credentials',
      error: 'WhatsApp mediaId and accessToken are required.',
    };
  }

  const maxBytes = input.maxBytes ?? MAX_WHATSAPP_AUDIO_BYTES;
  const apiVersion = input.apiVersion?.trim() || DEFAULT_WHATSAPP_GRAPH_API_VERSION;
  const graphOrigin = (input.graphOrigin?.trim() || DEFAULT_GRAPH_ORIGIN).replace(/\/+$/, '');
  const normalizeMime = input.normalizeMime ?? 'audio';
  const mediaLabel = input.mediaLabel?.trim() || 'Audio';
  const fetchFn = wrapFetch(input.fetchImpl);

  const account = input.phoneNumberId
    ? '?phone_number_id=' + encodeURIComponent(input.phoneNumberId)
    : '';
  const metaUrl = `${graphOrigin}/${encodeURIComponent(apiVersion)}/${encodeURIComponent(mediaId)}${account}`;
  if (!isAllowedWhatsAppMediaUrl(metaUrl, graphOrigin)) {
    return {
      ok: false,
      reason: 'ssrf_blocked',
      error: 'Disallowed WhatsApp Graph API origin.',
    };
  }

  try {
    return await withAbortTimeout(WHATSAPP_STT_TIMEOUT_MS, async (signal) => {
      const metaRes = await fetchFn(metaUrl, {
        method: 'GET',
        headers: { authorization: `Bearer ${accessToken}` },
        redirect: 'manual',
        signal,
      });
      if (!metaRes.ok) {
        return {
          ok: false,
          reason: 'download_failed',
          error: `WhatsApp media metadata fetch failed (${metaRes.status}).`,
        };
      }

      const metadata = await readResponseBytesWithLimit(metaRes, 32 * 1024, 'Media metadata');
      if (!metadata.ok) return metadata;
      const metaJson: unknown = await new Response(new Uint8Array(metadata.bytes))
        .json()
        .catch(() => null);
      if (!isRecord(metaJson)) {
        return {
          ok: false,
          reason: 'download_failed',
          error: 'Invalid WhatsApp media metadata payload.',
        };
      }

      const fileSize = metaJson.file_size;
      if (
        input.phoneNumberId &&
        (metaJson.id !== mediaId ||
          !Number.isSafeInteger(fileSize) ||
          typeof metaJson.mime_type !== 'string')
      ) {
        return { ok: false, reason: 'download_failed', error: 'Invalid account media metadata.' };
      }
      if (typeof fileSize === 'number' && Number.isFinite(fileSize) && fileSize > maxBytes) {
        return {
          ok: false,
          reason: 'too_large',
          error: `${mediaLabel} exceeds ${maxBytes} bytes (${fileSize} bytes).`,
        };
      }

      const mediaUrl = typeof metaJson.url === 'string' ? metaJson.url.trim() : '';
      if (!mediaUrl) {
        return {
          ok: false,
          reason: 'download_failed',
          error: 'WhatsApp media metadata missing download URL.',
        };
      }

      if (!isAllowedWhatsAppMediaUrl(mediaUrl, graphOrigin)) {
        return {
          ok: false,
          reason: 'ssrf_blocked',
          error: 'Blocked disallowed WhatsApp media download URL.',
        };
      }

      const fetchWithVerifiedRedirects = async (
        currentUrl: string,
        hop: number,
        sendAuth: boolean
      ): Promise<
        | { readonly ok: true; readonly response: Response }
        | {
            readonly ok: false;
            readonly reason: 'ssrf_blocked' | 'download_failed';
            readonly error: string;
          }
      > => {
        if (!isAllowedWhatsAppMediaUrl(currentUrl, graphOrigin)) {
          return {
            ok: false,
            reason: 'ssrf_blocked',
            error: 'Blocked redirect to disallowed host.',
          };
        }

        const res = await fetchFn(currentUrl, {
          method: 'GET',
          headers: sendAuth ? { authorization: `Bearer ${accessToken}` } : undefined,
          redirect: 'manual',
          signal,
        });

        if (!REDIRECT_STATUS_CODES.has(res.status)) {
          return { ok: true, response: res };
        }

        const location = res.headers.get('location');
        await res.body?.cancel().catch(() => undefined);
        if (!location) {
          return {
            ok: false,
            reason: 'download_failed',
            error: 'Media redirect missing Location header.',
          };
        }
        if (hop >= MAX_REDIRECT_HOPS) {
          return {
            ok: false,
            reason: 'download_failed',
            error: 'Exceeded maximum media download redirects.',
          };
        }
        let resolvedNext: URL;
        try {
          resolvedNext = new URL(location, currentUrl);
        } catch {
          return {
            ok: false,
            reason: 'ssrf_blocked',
            error: 'Invalid media redirect URL.',
          };
        }
        const resolvedNextHref = resolvedNext.toString();
        if (!isAllowedWhatsAppMediaUrl(resolvedNextHref, graphOrigin)) {
          return {
            ok: false,
            reason: 'ssrf_blocked',
            error: 'Blocked redirect to disallowed host.',
          };
        }
        const sameHost =
          resolvedNext.hostname.toLowerCase() === new URL(currentUrl).hostname.toLowerCase();
        return fetchWithVerifiedRedirects(resolvedNextHref, hop + 1, sendAuth && sameHost);
      };

      const hopResult = await fetchWithVerifiedRedirects(mediaUrl, 0, true);
      if (!hopResult.ok) {
        return hopResult;
      }
      const mediaRes = hopResult.response;

      if (!mediaRes.ok) {
        return {
          ok: false,
          reason: 'download_failed',
          error: `WhatsApp media download failed (${mediaRes.status}).`,
        };
      }

      const bodyResult = await readResponseBytesWithLimit(mediaRes, maxBytes, mediaLabel);
      if (!bodyResult.ok) {
        return bodyResult;
      }

      const metaMime = typeof metaJson.mime_type === 'string' ? metaJson.mime_type : undefined;
      const headerMime = mediaRes.headers.get('content-type') ?? undefined;
      const contentType = headerMime?.split(';')[0]?.trim().toLowerCase();
      if (
        input.phoneNumberId &&
        (fileSize !== bodyResult.bytes.byteLength ||
          (contentType !== 'application/octet-stream' && contentType !== metaMime))
      ) {
        return {
          ok: false,
          reason: 'download_failed',
          error: 'Media does not match its metadata.',
        };
      }
      const rawMime = (metaMime ?? headerMime)?.split(';')[0]?.trim().toLowerCase() ?? '';
      const resolvedMimeType =
        normalizeMime === 'raw'
          ? rawMime || 'application/octet-stream'
          : normalizeWhatsAppAudioMimeType(metaMime ?? headerMime).mimeType;

      return {
        ok: true,
        bytes: bodyResult.bytes,
        mimeType: resolvedMimeType,
        sizeBytes: bodyResult.bytes.byteLength,
      };
    });
  } catch (err) {
    return {
      ok: false,
      reason: 'download_failed',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export interface TranscribeWhatsAppAudioInput {
  readonly bytes: Uint8Array;
  readonly mimeType?: string;
  readonly languageHint?: string;
  readonly config?: WhatsAppAudioConfig;
  readonly timeoutMs?: number;
}

export type TranscribeWhatsAppAudioProvider = 'gemini' | 'cloudflare-whisper' | 'openai-whisper';

export type TranscribeWhatsAppAudioResult =
  | {
      readonly ok: true;
      readonly transcript: string;
      readonly provider: TranscribeWhatsAppAudioProvider;
    }
  | {
      readonly ok: false;
      readonly reason: 'empty_audio' | 'too_large' | 'unconfigured' | 'transcription_failed';
      readonly error: string;
    };

function extractGeminiTranscript(payload: unknown): string {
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
  return texts.join(' ').trim();
}

function extractTextField(payload: unknown): string {
  if (typeof payload === 'string') {
    return payload.trim();
  }
  if (isRecord(payload) && typeof payload.text === 'string') {
    return payload.text.trim();
  }
  return '';
}

export async function transcribeWhatsAppAudio(
  input: TranscribeWhatsAppAudioInput
): Promise<TranscribeWhatsAppAudioResult> {
  if (input.bytes.byteLength === 0) {
    return { ok: false, reason: 'empty_audio', error: 'Audio payload is empty.' };
  }
  if (input.bytes.byteLength > MAX_WHATSAPP_AUDIO_BYTES) {
    return {
      ok: false,
      reason: 'too_large',
      error: `Audio exceeds ${MAX_WHATSAPP_AUDIO_BYTES} bytes.`,
    };
  }

  const googleApiKey = input.config?.googleApiKey?.trim();
  const workersAi = input.config?.workersAi;
  const openaiApiKey = input.config?.openaiApiKey?.trim();
  if (!googleApiKey && !workersAi && !openaiApiKey) {
    return {
      ok: false,
      reason: 'unconfigured',
      error: 'No audio transcription provider is configured.',
    };
  }

  const normalized = normalizeWhatsAppAudioMimeType(input.mimeType);
  const fetchFn = wrapFetch(input.config?.fetchImpl);
  const timeoutMs = input.timeoutMs ?? WHATSAPP_STT_TIMEOUT_MS;
  let cachedBase64: string | null = null;
  const getBase64 = (): string => {
    if (cachedBase64 === null) {
      cachedBase64 = uint8ArrayToBase64(input.bytes);
    }
    return cachedBase64;
  };

  const errors: string[] = [];

  if (googleApiKey) {
    try {
      const model = input.config?.googleSttModel?.trim() || DEFAULT_GOOGLE_STT_MODEL;
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(googleApiKey)}`;
      const transcript = await withAbortTimeout(timeoutMs, async (signal) => {
        const res = await fetchFn(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            contents: [
              {
                parts: [
                  { text: GEMINI_STT_PROMPT },
                  {
                    inline_data: {
                      mime_type: normalized.mimeType,
                      data: getBase64(),
                    },
                  },
                ],
              },
            ],
          }),
          signal,
        });
        if (!res.ok) {
          throw new Error(`Gemini STT failed (${res.status})`);
        }
        const json: unknown = await res.json();
        return extractGeminiTranscript(json);
      });
      if (transcript) {
        return { ok: true, transcript, provider: 'gemini' };
      }
      errors.push('Gemini STT returned empty transcript');
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  if (workersAi) {
    try {
      const transcript = await withAbortTimeout(timeoutMs, async () => {
        const result = await workersAi.run('@cf/openai/whisper-large-v3-turbo', {
          audio: getBase64(),
        });
        return extractTextField(result);
      });
      if (transcript) {
        return { ok: true, transcript, provider: 'cloudflare-whisper' };
      }
      errors.push('Cloudflare Whisper returned empty transcript');
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  if (openaiApiKey) {
    try {
      const transcript = await withAbortTimeout(timeoutMs, async (signal) => {
        const form = new FormData();
        form.append('model', 'whisper-1');
        if (input.languageHint?.trim()) {
          form.append('language', input.languageHint.trim());
        }
        form.append(
          'file',
          new Blob([copyOwnedBytes(input.bytes)], { type: normalized.mimeType }),
          normalized.filename
        );
        const res = await fetchFn('https://api.openai.com/v1/audio/transcriptions', {
          method: 'POST',
          headers: { authorization: `Bearer ${openaiApiKey}` },
          body: form,
          signal,
        });
        if (!res.ok) {
          throw new Error(`OpenAI Whisper failed (${res.status})`);
        }
        const json: unknown = await res.json();
        return extractTextField(json);
      });
      if (transcript) {
        return { ok: true, transcript, provider: 'openai-whisper' };
      }
      errors.push('OpenAI Whisper returned empty transcript');
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  return {
    ok: false,
    reason: 'transcription_failed',
    error: errors.join('; ') || 'Transcription failed across all configured providers.',
  };
}

export function sanitizeTextForWhatsAppVoice(
  text: string,
  maxChars = WHATSAPP_VOICE_MAX_CHARS
): string {
  if (!text || maxChars <= 0) {
    return '';
  }

  const cleaned = text
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g, '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/<https?:\/\/[^|>]+\|([^>]+)>/gi, '$1')
    .replace(/<https?:\/\/[^>]+>/gi, ' ')
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, ' ')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*(?:[-*+•]|\d+[.)])\s+/gm, '')
    .replace(/[*_~`]+/g, '')
    .replace(/\(\s*\)/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,!?;:])/g, '$1')
    .trim();

  if (cleaned.length <= maxChars) {
    return cleaned;
  }

  const candidate = cleaned.slice(0, maxChars).trimEnd();
  const minSentenceEnd = Math.floor(maxChars * 0.55);
  let lastSentenceEnd = -1;
  const sentenceBoundaryRe = /[.!?…]/g;
  for (
    let match = sentenceBoundaryRe.exec(candidate);
    match;
    match = sentenceBoundaryRe.exec(candidate)
  ) {
    const nextChar = cleaned[match.index + 1];
    if (nextChar === undefined || /\s/.test(nextChar)) {
      lastSentenceEnd = match.index + 1;
    }
  }
  if (lastSentenceEnd >= minSentenceEnd) {
    return candidate.slice(0, lastSentenceEnd).trimEnd();
  }

  const minWordEnd = Math.floor(maxChars * 0.6);
  const lastSpace = candidate.lastIndexOf(' ');
  if (lastSpace >= minWordEnd) {
    return candidate.slice(0, lastSpace).trimEnd();
  }

  return candidate;
}

export function shouldReplyWithWhatsAppVoice(input: {
  readonly hasInboundAudio: boolean;
  readonly userText: string;
  readonly hasVoiceHint?: boolean;
  readonly preferredResponseMode?: 'mirror' | 'text' | 'audio' | 'both';
}): boolean {
  if (input.hasVoiceHint) {
    return true;
  }
  if (input.preferredResponseMode === 'audio' || input.preferredResponseMode === 'both') {
    return true;
  }
  const trimmed = input.userText.trim();
  if (trimmed && EXPLICIT_AUDIO_REQUEST_RE.test(trimmed)) {
    return true;
  }
  if (input.preferredResponseMode === 'text') {
    return false;
  }
  return input.hasInboundAudio;
}

export interface SynthesizeWhatsAppVoiceNoteInput {
  readonly text: string;
  readonly language?: string;
  readonly locale?: WhatsAppVoiceLocale;
  readonly voiceId?: string;
  readonly config?: WhatsAppAudioConfig;
  readonly timeoutMs?: number;
}

export type SynthesizeWhatsAppVoiceProvider = 'elevenlabs' | 'cloudflare-aura-2' | 'openai-tts';

export interface SynthesizedWhatsAppVoiceNote {
  readonly bytes: Uint8Array;
  readonly mimeType: 'audio/ogg; codecs=opus';
  readonly provider: SynthesizeWhatsAppVoiceProvider;
  readonly voiceId?: string;
  readonly language?: string;
  readonly locale?: string;
}

async function extractBinaryOutput(raw: unknown): Promise<Uint8Array | null> {
  if (raw instanceof Uint8Array) {
    return raw.byteLength > 0 ? raw : null;
  }
  if (raw instanceof ArrayBuffer) {
    return raw.byteLength > 0 ? new Uint8Array(raw) : null;
  }
  if (ArrayBuffer.isView(raw)) {
    return raw.byteLength > 0 ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength) : null;
  }
  if (raw instanceof Response) {
    if (!raw.ok) return null;
    const bytes = new Uint8Array(await raw.arrayBuffer());
    return bytes.byteLength > 0 ? bytes : null;
  }
  if (raw instanceof ReadableStream) {
    const bytes = new Uint8Array(await new Response(raw).arrayBuffer());
    return bytes.byteLength > 0 ? bytes : null;
  }
  if (isRecord(raw) && typeof raw.arrayBuffer === 'function') {
    if ('ok' in raw && raw.ok === false) return null;
    const buffer = await (raw.arrayBuffer as () => Promise<ArrayBuffer>)();
    const bytes = new Uint8Array(buffer);
    return bytes.byteLength > 0 ? bytes : null;
  }
  return null;
}

export async function synthesizeWhatsAppVoiceNote(
  input: SynthesizeWhatsAppVoiceNoteInput
): Promise<SynthesizedWhatsAppVoiceNote | null> {
  const spoken = sanitizeTextForWhatsAppVoice(input.text);
  if (!spoken) {
    return null;
  }

  const elevenLabsApiKey = input.config?.elevenLabsApiKey?.trim();
  const workersAi = input.config?.workersAi;
  const openaiApiKey = input.config?.openaiApiKey?.trim();
  if (!elevenLabsApiKey && !workersAi && !openaiApiKey) {
    return null;
  }

  const fetchFn = wrapFetch(input.config?.fetchImpl);
  const timeoutMs = input.timeoutMs ?? WHATSAPP_VOICE_NOTE_BUDGET_MS;
  const resolvedVoice = resolveVoiceLocaleSpec({
    language: input.language,
    locale: input.locale,
    explicitVoiceId: input.voiceId?.trim() || input.config?.elevenLabsVoiceId?.trim() || undefined,
  });

  try {
    return await withAbortTimeout(timeoutMs, async (signal) => {
      if (elevenLabsApiKey && !signal.aborted) {
        try {
          const voiceId = resolvedVoice.elevenLabsVoiceId;
          const endpoint = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=opus_48000_64`;
          const res = await fetchFn(endpoint, {
            method: 'POST',
            headers: {
              'xi-api-key': elevenLabsApiKey,
              'content-type': 'application/json',
              accept: 'audio/ogg',
            },
            body: JSON.stringify({
              text: spoken,
              model_id: resolvedVoice.elevenLabsModelId,
              language_code: resolvedVoice.language,
            }),
            signal,
          });
          if (res.ok) {
            const bytes = new Uint8Array(await res.arrayBuffer());
            if (bytes.byteLength > 0) {
              return {
                bytes,
                mimeType: 'audio/ogg; codecs=opus',
                provider: 'elevenlabs',
                voiceId,
                language: resolvedVoice.language,
                locale: resolvedVoice.locale,
              };
            }
          }
        } catch {
          if (signal.aborted) return null;
        }
      }

      if (workersAi && !signal.aborted) {
        try {
          const raw = await workersAi.run(
            resolvedVoice.workersAiModel,
            {
              text: spoken,
              speaker: resolvedVoice.workersAiSpeaker,
              encoding: 'opus',
              container: 'ogg',
            },
            { returnRawResponse: true }
          );
          const bytes = await extractBinaryOutput(raw);
          if (bytes && bytes.byteLength > 0) {
            return {
              bytes,
              mimeType: 'audio/ogg; codecs=opus',
              provider: 'cloudflare-aura-2',
              voiceId: resolvedVoice.workersAiSpeaker,
              language: resolvedVoice.language,
              locale: resolvedVoice.locale,
            };
          }
        } catch {
          if (signal.aborted) return null;
        }
      }

      if (openaiApiKey && !signal.aborted) {
        try {
          const res = await fetchFn('https://api.openai.com/v1/audio/speech', {
            method: 'POST',
            headers: {
              authorization: `Bearer ${openaiApiKey}`,
              'content-type': 'application/json',
            },
            body: JSON.stringify({
              model: 'gpt-4o-mini-tts',
              voice: 'coral',
              input: spoken,
              response_format: 'opus',
            }),
            signal,
          });
          if (res.ok) {
            const bytes = new Uint8Array(await res.arrayBuffer());
            if (bytes.byteLength > 0) {
              return {
                bytes,
                mimeType: 'audio/ogg; codecs=opus',
                provider: 'openai-tts',
              };
            }
          }
        } catch {
          if (signal.aborted) return null;
        }
      }

      return null;
    });
  } catch {
    return null;
  }
}
