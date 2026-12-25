import type { CatalogAudioTranscriber, CatalogMediaDocumentParser } from './catalog';

const MAX_MEDIA_BYTES = 4 * 1024 * 1024;
const MEDIA_TIMEOUT_MS = 15_000;
const MEDIA_ID_RE = /^[a-zA-Z0-9_-]{4,128}$/;
const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';
const DEFAULT_OPENAI_STT_MODEL = 'whisper-1';
const DEFAULT_OPENAI_VISION_MODEL = 'gpt-4o-mini';

const ALLOWED_META_CDN_SUFFIXES: readonly string[] = [
  '.fbcdn.net',
  '.fbsbx.com',
  '.cdn.whatsapp.net',
  '.whatsapp.net',
  '.facebook.com',
];

export interface WorkersAiRunner {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

export interface MediaProviderConfig {
  readonly whatsappAccessToken?: string;
  readonly googleApiKey?: string;
  readonly openaiApiKey?: string;
  readonly workersAi?: WorkersAiRunner;
  readonly geminiModel?: string;
  readonly fetchImpl?: typeof fetch;
}

function resolveFetch(fetchImpl?: typeof fetch): typeof fetch {
  return fetchImpl ?? (((input, init) => globalThis.fetch(input, init)) as typeof fetch);
}

function isSafeMetaMediaUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      /^\d{1,3}(\.\d{1,3}){3}$/.test(host) ||
      host.includes(':')
    ) {
      return false;
    }
    return ALLOWED_META_CDN_SUFFIXES.some((suffix) => host.endsWith(suffix));
  } catch {
    return false;
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + chunkSize));
    for (let j = 0; j < slice.length; j += 1) {
      binary += String.fromCharCode(slice[j] ?? 0);
    }
  }
  return btoa(binary);
}

async function readBoundedBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  const declaredLen = response.headers.get('content-length');
  if (declaredLen) {
    const parsedLen = Number.parseInt(declaredLen, 10);
    if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
      throw new Error(`MEDIA_TOO_LARGE: WhatsApp media exceeds ${maxBytes} bytes.`);
    }
  }

  const reader = response.body?.getReader();
  if (!reader) {
    const buf = new Uint8Array(await response.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw new Error(`MEDIA_TOO_LARGE: WhatsApp media exceeds ${maxBytes} bytes.`);
    }
    return buf;
  }

  const chunks: Uint8Array[] = [];
  let total = 0;

  async function pump(): Promise<void> {
    const { done, value } = await reader!.read();
    if (done) return;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader!.cancel().catch(() => {});
        throw new Error(`MEDIA_TOO_LARGE: WhatsApp media exceeds ${maxBytes} bytes.`);
      }
      chunks.push(value);
    }
    await pump();
  }

  await pump();

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function downloadMetaWhatsAppMedia(input: {
  readonly mediaId: string;
  readonly accessToken: string;
  readonly fetchImpl: typeof fetch;
}): Promise<{ readonly bytes: Uint8Array; readonly mimeType: string; readonly sizeBytes: number }> {
  const mediaId = input.mediaId.trim();
  if (!MEDIA_ID_RE.test(mediaId)) {
    throw new Error(`INVALID_MEDIA_ID: Malformed WhatsApp mediaId "${mediaId}".`);
  }

  const metaRes = await input.fetchImpl(
    `https://graph.facebook.com/v21.0/${encodeURIComponent(mediaId)}`,
    {
      method: 'GET',
      headers: { authorization: `Bearer ${input.accessToken}` },
      signal: AbortSignal.timeout(MEDIA_TIMEOUT_MS),
    }
  );
  if (!metaRes.ok) {
    throw new Error(`META_MEDIA_LOOKUP_FAILED: Meta Graph API returned HTTP ${metaRes.status}.`);
  }

  const meta = (await metaRes.json()) as { url?: string; mime_type?: string };
  if (!meta.url || !isSafeMetaMediaUrl(meta.url)) {
    throw new Error('SSRF_BLOCKED: Meta media URL failed HTTPS and host allowlist checks.');
  }

  const fileRes = await input.fetchImpl(meta.url, {
    method: 'GET',
    headers: { authorization: `Bearer ${input.accessToken}` },
    redirect: 'manual',
    signal: AbortSignal.timeout(MEDIA_TIMEOUT_MS),
  });
  if (!fileRes.ok) {
    throw new Error(`META_MEDIA_DOWNLOAD_FAILED: Media download returned HTTP ${fileRes.status}.`);
  }

  const bytes = await readBoundedBytes(fileRes, MAX_MEDIA_BYTES);
  const rawMime =
    meta.mime_type ?? fileRes.headers.get('content-type') ?? 'application/octet-stream';
  const mimeType = rawMime.split(';')[0]?.trim().toLowerCase() || 'application/octet-stream';
  return { bytes, mimeType, sizeBytes: bytes.byteLength };
}

function extractGeminiText(payload: unknown): string {
  if (typeof payload !== 'object' || payload === null) return '';
  const candidates = (payload as { candidates?: unknown }).candidates;
  if (!Array.isArray(candidates) || candidates.length === 0) return '';
  const content = (candidates[0] as { content?: { parts?: unknown } } | undefined)?.content;
  if (!content || !Array.isArray(content.parts)) return '';
  return content.parts
    .map((part) =>
      typeof part === 'object' && part !== null && 'text' in part
        ? String((part as { text?: unknown }).text ?? '')
        : ''
    )
    .join(' ')
    .trim();
}

export function createEnvAudioTranscriber(
  config: MediaProviderConfig
): CatalogAudioTranscriber | undefined {
  const accessToken = config.whatsappAccessToken?.trim();
  const googleApiKey = config.googleApiKey?.trim();
  const openaiApiKey = config.openaiApiKey?.trim();
  const workersAi = config.workersAi;

  if (!accessToken || (!googleApiKey && !openaiApiKey && !workersAi)) {
    return undefined;
  }

  const fetchImpl = resolveFetch(config.fetchImpl);
  const geminiModel = config.geminiModel?.trim() || DEFAULT_GEMINI_MODEL;

  return async ({ mediaId, languageHint }) => {
    const media = await downloadMetaWhatsAppMedia({ mediaId, accessToken, fetchImpl });
    if (media.sizeBytes === 0) {
      throw new Error('EMPTY_AUDIO: Downloaded WhatsApp audio is empty.');
    }

    const errors: string[] = [];

    if (googleApiKey) {
      try {
        const prompt = languageHint
          ? `Transcribe this voice message verbatim in ${languageHint}. Return only the transcript text.`
          : 'Transcribe this voice message verbatim. Return only the transcript text.';
        const res = await fetchImpl(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent?key=${encodeURIComponent(googleApiKey)}`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              contents: [
                {
                  parts: [
                    { text: prompt },
                    {
                      inline_data: { mime_type: media.mimeType, data: bytesToBase64(media.bytes) },
                    },
                  ],
                },
              ],
            }),
            signal: AbortSignal.timeout(MEDIA_TIMEOUT_MS),
          }
        );
        if (res.ok) {
          const transcript = extractGeminiText(await res.json());
          if (transcript) {
            return {
              mediaId,
              transcript,
              provider: 'gemini',
              mimeType: media.mimeType,
              sizeBytes: media.sizeBytes,
            };
          }
        }
        errors.push(`gemini:${res.status}`);
      } catch (err) {
        errors.push(`gemini:${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (workersAi) {
      try {
        const raw = await workersAi.run('@cf/openai/whisper-large-v3-turbo', {
          audio: bytesToBase64(media.bytes),
          ...(languageHint ? { language: languageHint } : {}),
        });
        const transcript =
          typeof raw === 'object' && raw !== null && 'text' in raw
            ? String((raw as { text?: unknown }).text ?? '').trim()
            : '';
        if (transcript) {
          return {
            mediaId,
            transcript,
            provider: 'workers-ai',
            mimeType: media.mimeType,
            sizeBytes: media.sizeBytes,
          };
        }
        errors.push('workers-ai:empty');
      } catch (err) {
        errors.push(`workers-ai:${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (openaiApiKey) {
      try {
        const form = new FormData();
        const ext = media.mimeType.includes('mpeg')
          ? 'mp3'
          : media.mimeType.includes('wav')
            ? 'wav'
            : 'ogg';
        form.append(
          'file',
          new Blob([new Uint8Array(media.bytes)], { type: media.mimeType }),
          `audio.${ext}`
        );
        form.append('model', DEFAULT_OPENAI_STT_MODEL);
        if (languageHint) {
          form.append('language', languageHint);
        }
        const res = await fetchImpl('https://api.openai.com/v1/audio/transcriptions', {
          method: 'POST',
          headers: { authorization: `Bearer ${openaiApiKey}` },
          body: form,
          signal: AbortSignal.timeout(MEDIA_TIMEOUT_MS),
        });
        if (res.ok) {
          const parsed = (await res.json()) as { text?: string };
          const transcript = parsed.text?.trim() ?? '';
          if (transcript) {
            return {
              mediaId,
              transcript,
              provider: 'openai',
              mimeType: media.mimeType,
              sizeBytes: media.sizeBytes,
            };
          }
        }
        errors.push(`openai:${res.status}`);
      } catch (err) {
        errors.push(`openai:${err instanceof Error ? err.message : String(err)}`);
      }
    }

    throw new Error(
      `AUDIO_TRANSCRIPTION_FAILED: All configured providers failed (${errors.join(', ')}).`
    );
  };
}

export function createEnvMediaDocumentParser(
  config: MediaProviderConfig
): CatalogMediaDocumentParser | undefined {
  const accessToken = config.whatsappAccessToken?.trim();
  const googleApiKey = config.googleApiKey?.trim();
  const openaiApiKey = config.openaiApiKey?.trim();

  if (!accessToken || (!googleApiKey && !openaiApiKey)) {
    return undefined;
  }

  const fetchImpl = resolveFetch(config.fetchImpl);
  const geminiModel = config.geminiModel?.trim() || DEFAULT_GEMINI_MODEL;

  return async ({ mediaId, documentHint, languageHint }) => {
    const media = await downloadMetaWhatsAppMedia({ mediaId, accessToken, fetchImpl });
    const expectedType = documentHint ?? 'general';
    const instruction = [
      `Extract structured key-value fields from this ${expectedType} document as JSON.`,
      'Return strictly a JSON object with keys: "documentType" (string), "extractedFields" (flat string-to-string map), and "summary" (short one-line string).',
      languageHint ? `Prefer ${languageHint} for the summary.` : '',
    ]
      .filter(Boolean)
      .join(' ');

    let rawText = '';
    if (googleApiKey) {
      const res = await fetchImpl(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent?key=${encodeURIComponent(googleApiKey)}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            contents: [
              {
                parts: [
                  { text: instruction },
                  { inline_data: { mime_type: media.mimeType, data: bytesToBase64(media.bytes) } },
                ],
              },
            ],
            generationConfig: { responseMimeType: 'application/json' },
          }),
          signal: AbortSignal.timeout(MEDIA_TIMEOUT_MS),
        }
      );
      if (!res.ok) {
        throw new Error(`VISION_PROVIDER_ERROR: Gemini vision returned HTTP ${res.status}.`);
      }
      rawText = extractGeminiText(await res.json());
    } else if (openaiApiKey) {
      const dataUrl = `data:${media.mimeType};base64,${bytesToBase64(media.bytes)}`;
      const res = await fetchImpl('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${openaiApiKey}`,
        },
        body: JSON.stringify({
          model: DEFAULT_OPENAI_VISION_MODEL,
          response_format: { type: 'json_object' },
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: instruction },
                { type: 'image_url', image_url: { url: dataUrl } },
              ],
            },
          ],
        }),
        signal: AbortSignal.timeout(MEDIA_TIMEOUT_MS),
      });
      if (!res.ok) {
        throw new Error(`VISION_PROVIDER_ERROR: OpenAI vision returned HTTP ${res.status}.`);
      }
      const parsed = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      rawText = parsed.choices?.[0]?.message?.content?.trim() ?? '';
    }

    let documentType: string = expectedType;
    const extractedFields: Record<string, string> = {};
    let summary = 'Document parsed.';

    try {
      const parsed = JSON.parse(rawText) as {
        documentType?: unknown;
        extractedFields?: unknown;
        summary?: unknown;
      };
      if (typeof parsed.documentType === 'string' && parsed.documentType.trim()) {
        documentType = parsed.documentType.trim();
      }
      if (typeof parsed.summary === 'string' && parsed.summary.trim()) {
        summary = parsed.summary.trim();
      }
      if (parsed.extractedFields && typeof parsed.extractedFields === 'object') {
        for (const [k, v] of Object.entries(parsed.extractedFields as Record<string, unknown>)) {
          if (v !== null && v !== undefined && String(v).trim().length > 0) {
            extractedFields[k] = String(v).trim();
          }
        }
      }
    } catch {
      if (rawText) {
        summary = rawText.slice(0, 280);
      }
    }

    return {
      mediaId,
      mimeType: media.mimeType,
      documentType,
      extractedFields,
      summary,
    };
  };
}
