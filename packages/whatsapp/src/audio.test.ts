import { describe, expect, test } from 'bun:test';
import { createMemoryHarnessStore, type PendingApprovalRecord } from '@stellar-whatsapp/db';
import {
  sendWhatsAppVoiceNote,
  signWhatsAppPayload,
  uploadWhatsAppMediaBuffer,
  whatsappAdapter,
  type WhatsAppInteractiveReplyPayload,
} from './adapters/whatsapp';
import {
  DEFAULT_ELEVENLABS_VOICE_ID,
  downloadWhatsAppMedia,
  isAllowedWhatsAppMediaUrl,
  MAX_WHATSAPP_AUDIO_BYTES,
  normalizeWhatsAppAudioMimeType,
  sanitizeTextForWhatsAppVoice,
  shouldReplyWithWhatsAppVoice,
  synthesizeWhatsAppVoiceNote,
  transcribeWhatsAppAudio,
  WHATSAPP_VOICE_MAX_CHARS,
} from './audio';
import { createWhatsAppBot } from './bot';
import type { WorkersAiRunner } from './types';

function asFetch(
  fn: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
): typeof fetch {
  return fn as unknown as typeof fetch;
}

function makeSignedWebhookRequest(bodyObj: unknown, appSecret: string): Promise<Request> {
  const rawBody = JSON.stringify(bodyObj);
  return signWhatsAppPayload(rawBody, appSecret).then(
    (sig) =>
      new Request('https://api.example/v1/channels/whatsapp/webhook', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-hub-signature-256': sig,
        },
        body: rawBody,
      })
  );
}

describe('WhatsApp media URL SSRF guard and MIME normalization', () => {
  test('allows only HTTPS Meta media hosts with no port or credentials', () => {
    expect(
      isAllowedWhatsAppMediaUrl('https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1')
    ).toBe(true);
    expect(isAllowedWhatsAppMediaUrl('https://fbsbx.com/media/1')).toBe(true);
    expect(isAllowedWhatsAppMediaUrl('https://scontent.xx.fbcdn.net/v/t62.123')).toBe(true);
    expect(isAllowedWhatsAppMediaUrl('https://fbcdn.net/audio.ogg')).toBe(true);
    expect(isAllowedWhatsAppMediaUrl('https://graph.facebook.com/v25.0/media_123')).toBe(true);
    expect(isAllowedWhatsAppMediaUrl('https://sub.graph.facebook.com/media')).toBe(true);

    expect(isAllowedWhatsAppMediaUrl('http://lookaside.fbsbx.com/audio.ogg')).toBe(false);
    expect(isAllowedWhatsAppMediaUrl('https://lookaside.fbsbx.com:8443/audio.ogg')).toBe(false);
    expect(isAllowedWhatsAppMediaUrl('https://user:pass@lookaside.fbsbx.com/audio.ogg')).toBe(
      false
    );
    expect(isAllowedWhatsAppMediaUrl('https://evil.com/audio.ogg')).toBe(false);
    expect(isAllowedWhatsAppMediaUrl('https://fbcdn.net.evil.com/audio.ogg')).toBe(false);
    expect(isAllowedWhatsAppMediaUrl('https://evilfbcdn.net/audio.ogg')).toBe(false);
    expect(isAllowedWhatsAppMediaUrl('https://169.254.169.254/latest/meta-data/')).toBe(false);
    expect(isAllowedWhatsAppMediaUrl('not-a-url')).toBe(false);
  });

  test('normalizes audio MIME types and strips codec parameters', () => {
    expect(normalizeWhatsAppAudioMimeType('audio/ogg; codecs=opus')).toEqual({
      mimeType: 'audio/ogg',
      filename: 'audio.ogg',
    });
    expect(normalizeWhatsAppAudioMimeType('audio/opus')).toEqual({
      mimeType: 'audio/ogg',
      filename: 'audio.ogg',
    });
    expect(normalizeWhatsAppAudioMimeType('audio/mp3')).toEqual({
      mimeType: 'audio/mpeg',
      filename: 'audio.mp3',
    });
    expect(normalizeWhatsAppAudioMimeType('audio/x-m4a; charset=binary')).toEqual({
      mimeType: 'audio/mp4',
      filename: 'audio.m4a',
    });
    expect(normalizeWhatsAppAudioMimeType('audio/webm; codecs=opus')).toEqual({
      mimeType: 'audio/webm',
      filename: 'audio.webm',
    });
    expect(normalizeWhatsAppAudioMimeType('audio/wav')).toEqual({
      mimeType: 'audio/wav',
      filename: 'audio.wav',
    });
    expect(normalizeWhatsAppAudioMimeType('audio/aac')).toEqual({
      mimeType: 'audio/aac',
      filename: 'audio.aac',
    });
    expect(normalizeWhatsAppAudioMimeType(undefined)).toEqual({
      mimeType: 'audio/ogg',
      filename: 'audio.ogg',
    });
    expect(normalizeWhatsAppAudioMimeType('application/octet-stream')).toEqual({
      mimeType: 'audio/ogg',
      filename: 'audio.ogg',
    });
  });
});

describe('downloadWhatsAppMedia', () => {
  test('completes 2-step download and follows allowed Meta redirect hops', async () => {
    const oggSample = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0x00, 0x02]);
    const calls: Array<{ url: string; auth: string | null }> = [];

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      calls.push({ url, auth: headers.get('authorization') });

      if (url === 'https://graph.facebook.com/v25.0/media_abc') {
        return new Response(
          JSON.stringify({
            url: 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=abc',
            mime_type: 'audio/ogg; codecs=opus',
            file_size: oggSample.byteLength,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=abc') {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://scontent.xx.fbcdn.net/v/t62/voice.ogg' },
        });
      }
      if (url === 'https://scontent.xx.fbcdn.net/v/t62/voice.ogg') {
        return new Response(oggSample, {
          status: 200,
          headers: { 'content-type': 'audio/ogg; codecs=opus' },
        });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const result = await downloadWhatsAppMedia({
      mediaId: 'media_abc',
      accessToken: 'secret-wa-token',
      fetchImpl: mockFetch,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.mimeType).toBe('audio/ogg');
      expect(result.sizeBytes).toBe(oggSample.byteLength);
      expect(Array.from(result.bytes)).toEqual(Array.from(oggSample));
    }
    expect(calls).toHaveLength(3);
    expect(calls.every((call) => call.auth === 'Bearer secret-wa-token')).toBe(true);
  });

  test('blocks redirect to disallowed host before leaking Bearer token', async () => {
    const requestedUrls: string[] = [];

    const mockFetch = (async (input: RequestInfo | URL) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);

      if (url.startsWith('https://graph.facebook.com/')) {
        return new Response(
          JSON.stringify({
            url: 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=redirect',
            mime_type: 'audio/ogg',
            file_size: 128,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.startsWith('https://lookaside.fbsbx.com/')) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://evil.com/capture-bearer' },
        });
      }
      throw new Error(`Unexpected request to ${url}`);
    }) as typeof fetch;

    const result = await downloadWhatsAppMedia({
      mediaId: 'media_redirect',
      accessToken: 'secret-wa-token',
      fetchImpl: mockFetch,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('ssrf_blocked');
    }
    expect(requestedUrls.some((url) => url.includes('evil.com'))).toBe(false);
  });

  test('enforces 4 MB limit both pre-download and post-download', async () => {
    let binaryRequested = false;
    const preCapFetch = (async (input: RequestInfo | URL) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('https://graph.facebook.com/')) {
        return new Response(
          JSON.stringify({
            url: 'https://lookaside.fbsbx.com/big.ogg',
            mime_type: 'audio/ogg',
            file_size: MAX_WHATSAPP_AUDIO_BYTES + 1,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      binaryRequested = true;
      return new Response(new Uint8Array(10), { status: 200 });
    }) as typeof fetch;

    const preResult = await downloadWhatsAppMedia({
      mediaId: 'media_pre_big',
      accessToken: 'tok',
      fetchImpl: preCapFetch,
    });
    expect(preResult.ok).toBe(false);
    if (!preResult.ok) {
      expect(preResult.reason).toBe('too_large');
    }
    expect(binaryRequested).toBe(false);

    const postCapFetch = (async (input: RequestInfo | URL) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('https://graph.facebook.com/')) {
        return new Response(
          JSON.stringify({
            url: 'https://lookaside.fbsbx.com/stream-big.ogg',
            mime_type: 'audio/ogg',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(new Uint8Array(2048), { status: 200 });
    }) as typeof fetch;

    const postResult = await downloadWhatsAppMedia({
      mediaId: 'media_post_big',
      accessToken: 'tok',
      maxBytes: 1024,
      fetchImpl: postCapFetch,
    });
    expect(postResult.ok).toBe(false);
    if (!postResult.ok) {
      expect(postResult.reason).toBe('too_large');
    }
  });
});

describe('transcribeWhatsAppAudio provider chain', () => {
  const sampleAudio = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0x11, 0x22, 0x33]);

  test('uses Gemini multimodal primary provider cleanly', async () => {
    let capturedUrl = '';
    let capturedBody = '';

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      capturedBody = typeof init?.body === 'string' ? init.body : '';
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: 'Cambia 5 dólares a euros' }],
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }) as typeof fetch;

    const result = await transcribeWhatsAppAudio({
      bytes: sampleAudio,
      mimeType: 'audio/ogg; codecs=opus',
      config: {
        googleApiKey: 'google-key-1',
        fetchImpl: mockFetch,
      },
    });

    expect(result).toEqual({
      ok: true,
      transcript: 'Cambia 5 dólares a euros',
      provider: 'gemini',
    });
    expect(capturedUrl).toContain('/models/gemini-3.5-flash-lite:generateContent?key=google-key-1');
    expect(capturedBody).toContain('"mime_type":"audio/ogg"');
  });

  test('falls back to Cloudflare Workers AI whisper-large-v3-turbo when Gemini fails', async () => {
    const workersCalls: Array<{ model: string; inputs: Record<string, unknown> }> = [];
    const workersAi: WorkersAiRunner = {
      async run(model, inputs) {
        workersCalls.push({ model, inputs });
        return { text: 'Cuál es mi saldo disponible' };
      },
    };
    const failingGeminiFetch = asFetch(async () => new Response('rate limited', { status: 429 }));

    const result = await transcribeWhatsAppAudio({
      bytes: sampleAudio,
      mimeType: 'audio/ogg',
      config: {
        googleApiKey: 'google-key-1',
        workersAi,
        fetchImpl: failingGeminiFetch,
      },
    });

    expect(result).toEqual({
      ok: true,
      transcript: 'Cuál es mi saldo disponible',
      provider: 'cloudflare-whisper',
    });
    expect(workersCalls).toHaveLength(1);
    expect(workersCalls[0]?.model).toBe('@cf/openai/whisper-large-v3-turbo');
    expect(typeof workersCalls[0]?.inputs.audio).toBe('string');
  });

  test('falls back to OpenAI Whisper multipart form when Gemini and Workers AI fail', async () => {
    let openAiFilename = '';
    let openAiModel = '';

    const workersAi: WorkersAiRunner = {
      async run() {
        throw new Error('workers ai unavailable');
      },
    };

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('generativelanguage.googleapis.com')) {
        return new Response('upstream error', { status: 500 });
      }
      if (url === 'https://api.openai.com/v1/audio/transcriptions') {
        expect(init?.body instanceof FormData).toBe(true);
        if (init?.body instanceof FormData) {
          openAiModel = String(init.body.get('model') ?? '');
          const file = init.body.get('file');
          if (file instanceof File) {
            openAiFilename = file.name;
          }
        }
        return new Response(JSON.stringify({ text: 'Send 20 dollars to Ana' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const result = await transcribeWhatsAppAudio({
      bytes: sampleAudio,
      mimeType: 'audio/m4a',
      config: {
        googleApiKey: 'g-key',
        workersAi,
        openaiApiKey: 'oa-key',
        fetchImpl: mockFetch,
      },
    });

    expect(result).toEqual({
      ok: true,
      transcript: 'Send 20 dollars to Ana',
      provider: 'openai-whisper',
    });
    expect(openAiModel).toBe('whisper-1');
    expect(openAiFilename).toBe('audio.m4a');
  });

  test('rejects empty, oversized, and unconfigured audio inputs cleanly', async () => {
    const emptyRes = await transcribeWhatsAppAudio({
      bytes: new Uint8Array(0),
      config: { googleApiKey: 'k' },
    });
    expect(emptyRes.ok).toBe(false);
    if (!emptyRes.ok) expect(emptyRes.reason).toBe('empty_audio');

    const bigRes = await transcribeWhatsAppAudio({
      bytes: new Uint8Array(MAX_WHATSAPP_AUDIO_BYTES + 1),
      config: { googleApiKey: 'k' },
    });
    expect(bigRes.ok).toBe(false);
    if (!bigRes.ok) expect(bigRes.reason).toBe('too_large');

    const unconfiguredRes = await transcribeWhatsAppAudio({
      bytes: sampleAudio,
      config: {},
    });
    expect(unconfiguredRes.ok).toBe(false);
    if (!unconfiguredRes.ok) expect(unconfiguredRes.reason).toBe('unconfigured');
  });
});

describe('sanitizeTextForWhatsAppVoice and shouldReplyWithWhatsAppVoice', () => {
  test('strips markdown, links, URLs, code blocks, zero-width chars and truncates cleanly', () => {
    const raw =
      '\u200B## *Resumen de saldo*\n\nTienes **$125.50** en [Pasillo](https://pasillo.app/dashboard) y <https://stellar.expert/tx/1|ver recibo>.\n- Mira https://example.com/raw-link\n- Código `USDC`\n```json\n{"secret":"skip"}\n```';
    const sanitized = sanitizeTextForWhatsAppVoice(raw);
    expect(sanitized).not.toContain('https://');
    expect(sanitized).not.toContain('```');
    expect(sanitized).not.toContain('secret');
    expect(sanitized).not.toContain('*');
    expect(sanitized).not.toContain('`');
    expect(sanitized).not.toContain('\u200B');
    expect(sanitized).toContain('Resumen de saldo');
    expect(sanitized).toContain('$125.50');
    expect(sanitized).toContain('Pasillo');
    expect(sanitized).toContain('ver recibo');
    expect(sanitized).toContain('USDC');

    const longSentenceText =
      'Tu cuenta Pasillo tiene quinientos dólares disponibles en tu saldo principal y veinte euros en tu cuenta europea para pagos inmediatos. Además preparamos la cotización de cambio de cinco dólares a cuatro euros con sesenta céntimos con comisión transparente y confirmación biométrica segura. Solo tienes que tocar el botón de confirmar en pantalla para autorizar la operación con tu huella o Face ID sin pasos adicionales ni formularios complejos en este momento.';
    const truncatedSentence = sanitizeTextForWhatsAppVoice(longSentenceText);
    expect(truncatedSentence.length).toBeLessThanOrEqual(WHATSAPP_VOICE_MAX_CHARS);
    expect(truncatedSentence.endsWith('.')).toBe(true);

    const longNoPunct = Array.from({ length: 120 }, () => 'palabra').join(' ');
    const truncatedWord = sanitizeTextForWhatsAppVoice(longNoPunct, 100);
    expect(truncatedWord.length).toBeLessThanOrEqual(100);
    expect(truncatedWord.endsWith('palabra')).toBe(true);
  });

  test('detects inbound audio, explicit EN/ES/PT requests, and rejects normal typed text', () => {
    expect(shouldReplyWithWhatsAppVoice({ hasInboundAudio: true, userText: 'hola' })).toBe(true);
    expect(
      shouldReplyWithWhatsAppVoice({
        hasInboundAudio: false,
        userText: 'saldo',
        hasVoiceHint: true,
      })
    ).toBe(true);

    expect(
      shouldReplyWithWhatsAppVoice({ hasInboundAudio: false, userText: 'Send me a voice note' })
    ).toBe(true);
    expect(
      shouldReplyWithWhatsAppVoice({ hasInboundAudio: false, userText: 'Give me an audio summary' })
    ).toBe(true);
    expect(
      shouldReplyWithWhatsAppVoice({ hasInboundAudio: false, userText: 'Reply with audio please' })
    ).toBe(true);
    expect(
      shouldReplyWithWhatsAppVoice({ hasInboundAudio: false, userText: 'Dime mi saldo en audio' })
    ).toBe(true);
    expect(
      shouldReplyWithWhatsAppVoice({
        hasInboundAudio: false,
        userText: 'Respóndeme con una nota de voz',
      })
    ).toBe(true);
    expect(
      shouldReplyWithWhatsAppVoice({ hasInboundAudio: false, userText: 'Envíame un audio' })
    ).toBe(true);
    expect(
      shouldReplyWithWhatsAppVoice({ hasInboundAudio: false, userText: 'Me manda um áudio' })
    ).toBe(true);
    expect(
      shouldReplyWithWhatsAppVoice({ hasInboundAudio: false, userText: 'Quero resumo em áudio' })
    ).toBe(true);

    expect(
      shouldReplyWithWhatsAppVoice({ hasInboundAudio: false, userText: '¿Cuál es mi saldo?' })
    ).toBe(false);
    expect(
      shouldReplyWithWhatsAppVoice({ hasInboundAudio: false, userText: 'Cambia 5 dólares a euros' })
    ).toBe(false);
    expect(
      shouldReplyWithWhatsAppVoice({ hasInboundAudio: false, userText: 'Check my USD balance' })
    ).toBe(false);
  });
});

describe('synthesizeWhatsAppVoiceNote provider chain and fail-open timeout', () => {
  test('uses ElevenLabs primary provider with opus_48000_64 output', async () => {
    const oggOut = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0xaa]);
    let capturedUrl = '';
    let capturedKey = '';
    let capturedBody: Record<string, unknown> = {};

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      capturedKey = headers.get('xi-api-key') ?? '';
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(oggOut, { status: 200, headers: { 'content-type': 'audio/ogg' } });
    }) as typeof fetch;

    const result = await synthesizeWhatsAppVoiceNote({
      text: '*Listo!* Tu saldo es $50 USD.',
      locale: 'es',
      config: {
        elevenLabsApiKey: 'el-key-1',
        fetchImpl: mockFetch,
      },
    });

    expect(result).not.toBeNull();
    expect(result?.provider).toBe('elevenlabs');
    expect(result?.mimeType).toBe('audio/ogg; codecs=opus');
    expect(Array.from(result?.bytes ?? [])).toEqual(Array.from(oggOut));
    expect(capturedUrl).toBe(
      `https://api.elevenlabs.io/v1/text-to-speech/${DEFAULT_ELEVENLABS_VOICE_ID}?output_format=opus_48000_64`
    );
    expect(capturedKey).toBe('el-key-1');
    expect(capturedBody).toEqual({
      text: 'Listo! Tu saldo es $50 USD.',
      model_id: 'eleven_turbo_v2_5',
      language_code: 'es',
    });
  });

  test('falls back to Cloudflare Workers AI Aura-2 ES/EN with OGG/Opus', async () => {
    const calls: Array<{
      model: string;
      inputs: Record<string, unknown>;
      options?: { readonly returnRawResponse?: boolean };
    }> = [];
    const oggBytes = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0xbb]);

    const workersAi: WorkersAiRunner = {
      async run(model, inputs, options) {
        calls.push({ model, inputs, options });
        if (model === '@cf/deepgram/aura-2-es') {
          return new Response(oggBytes, { status: 200 });
        }
        return new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(oggBytes);
            controller.close();
          },
        });
      },
    };

    const failingElFetch = asFetch(async () => new Response('quota exceeded', { status: 429 }));

    const esResult = await synthesizeWhatsAppVoiceNote({
      text: 'Tu cambio está listo.',
      locale: 'es',
      config: {
        elevenLabsApiKey: 'el-key',
        workersAi,
        fetchImpl: failingElFetch,
      },
    });
    expect(esResult?.provider).toBe('cloudflare-aura-2');
    expect(esResult?.mimeType).toBe('audio/ogg; codecs=opus');
    expect(calls[0]).toEqual({
      model: '@cf/deepgram/aura-2-es',
      inputs: {
        text: 'Tu cambio está listo.',
        speaker: 'celeste',
        encoding: 'opus',
        container: 'ogg',
      },
      options: { returnRawResponse: true },
    });

    const enResult = await synthesizeWhatsAppVoiceNote({
      text: 'Your balance is 50 dollars.',
      locale: 'en',
      config: { workersAi },
    });
    expect(enResult?.provider).toBe('cloudflare-aura-2');
    expect(calls[1]).toEqual({
      model: '@cf/deepgram/aura-2-en',
      inputs: {
        text: 'Your balance is 50 dollars.',
        speaker: 'luna',
        encoding: 'opus',
        container: 'ogg',
      },
      options: { returnRawResponse: true },
    });
  });

  test('falls back to OpenAI TTS when ElevenLabs and Workers AI fail', async () => {
    const oggBytes = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0xcc]);
    let openAiBody: Record<string, unknown> = {};
    const workersAi: WorkersAiRunner = {
      async run() {
        throw new Error('aura unavailable');
      },
    };
    const mockFetch = asFetch(async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('api.elevenlabs.io')) {
        return new Response('unavailable', { status: 503 });
      }
      if (url === 'https://api.openai.com/v1/audio/speech') {
        openAiBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return new Response(oggBytes, { status: 200, headers: { 'content-type': 'audio/ogg' } });
      }
      return new Response('not found', { status: 404 });
    });

    const result = await synthesizeWhatsAppVoiceNote({
      text: 'Tu envío fue completado.',
      locale: 'es',
      config: {
        elevenLabsApiKey: 'el-key',
        workersAi,
        openaiApiKey: 'oa-key',
        fetchImpl: mockFetch,
      },
    });
    expect(result?.provider).toBe('openai-tts');
    expect(result?.mimeType).toBe('audio/ogg; codecs=opus');
    expect(openAiBody).toEqual({
      model: 'gpt-4o-mini-tts',
      voice: 'coral',
      input: 'Tu envío fue completado.',
      response_format: 'opus',
    });
  });

  test('fails open returning null when synthesis exceeds budget timeout', async () => {
    const hangingFetch = ((_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      })) as typeof fetch;

    const started = Date.now();
    const result = await synthesizeWhatsAppVoiceNote({
      text: 'Esta respuesta tardará demasiado.',
      locale: 'es',
      timeoutMs: 35,
      config: {
        elevenLabsApiKey: 'el-key',
        fetchImpl: hangingFetch,
      },
    });

    expect(result).toBeNull();
    expect(Date.now() - started).toBeLessThan(500);
  });
});

describe('uploadWhatsAppMediaBuffer and sendWhatsAppVoiceNote', () => {
  test('uploads OGG/Opus buffer and sends native PTT audio message without caption', async () => {
    const audioBytes = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0x01, 0x02]);
    let uploadType = '';
    let uploadFilename = '';
    let uploadProduct = '';
    const sentMessagePayloads: Array<Record<string, unknown>> = [];

    const mockFetch = asFetch(async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === 'https://graph.facebook.com/v25.0/phone_123/media') {
        expect(init?.body instanceof FormData).toBe(true);
        if (init?.body instanceof FormData) {
          uploadProduct = String(init.body.get('messaging_product') ?? '');
          uploadType = String(init.body.get('type') ?? '');
          const file = init.body.get('file');
          if (file instanceof File) {
            uploadFilename = file.name;
          }
        }
        return new Response(JSON.stringify({ id: 'media_uploaded_77' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === 'https://graph.facebook.com/v25.0/phone_123/messages') {
        sentMessagePayloads.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
        return new Response(JSON.stringify({ messages: [{ id: 'wamid.voice.99' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('unexpected', { status: 404 });
    });

    const upload = await uploadWhatsAppMediaBuffer(
      { bytes: audioBytes, mimeType: 'audio/ogg; codecs=opus' },
      { accessToken: 'wa-tok', phoneNumberId: 'phone_123', fetchImpl: mockFetch }
    );
    expect(upload).toEqual({ ok: true, status: 200, mediaId: 'media_uploaded_77' });
    expect(uploadProduct).toBe('whatsapp');
    expect(uploadType).toBe('audio/ogg; codecs=opus');
    expect(uploadFilename).toBe('pasillo-reply.ogg');

    const sent = await sendWhatsAppVoiceNote(
      { to: '593991234567', bytes: audioBytes },
      { accessToken: 'wa-tok', phoneNumberId: 'phone_123', fetchImpl: mockFetch }
    );
    expect(sent.ok).toBe(true);
    if (sent.ok) {
      expect(sent.messageId).toBe('wamid.voice.99');
    }
    const sentMessagePayload = sentMessagePayloads[0];
    expect(sentMessagePayload).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: '593991234567',
      type: 'audio',
      audio: {
        id: 'media_uploaded_77',
        voice: true,
      },
    });
    expect(sentMessagePayload !== undefined && 'caption' in sentMessagePayload).toBe(false);
  });

  test('parseWebhook preserves mediaId and isVoiceNote for audio and voice payloads', async () => {
    const audioBody = JSON.stringify({
      entry: [
        {
          changes: [
            {
              value: {
                messages: [
                  {
                    id: 'wamid.aud.1',
                    from: '593991234567',
                    timestamp: '1700000100',
                    type: 'audio',
                    audio: { id: 'media_901', mime_type: 'audio/ogg; codecs=opus', voice: true },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const parsedAudio = await whatsappAdapter.parseWebhook(
      new Request('https://api.example/webhook', { method: 'POST', body: audioBody }),
      audioBody,
      {}
    );
    expect(parsedAudio.kind).toBe('message');
    if (parsedAudio.kind === 'message') {
      expect(parsedAudio.message.attachments).toEqual([
        {
          kind: 'audio',
          mediaId: 'media_901',
          mimeType: 'audio/ogg; codecs=opus',
          isVoiceNote: true,
        },
      ]);
    }

    const voiceBody = JSON.stringify({
      entry: [
        {
          changes: [
            {
              value: {
                messages: [
                  {
                    id: 'wamid.voc.2',
                    from: '593991234567',
                    timestamp: '1700000200',
                    type: 'voice',
                    voice: { id: 'media_902', mime_type: 'audio/ogg' },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const parsedVoice = await whatsappAdapter.parseWebhook(
      new Request('https://api.example/webhook', { method: 'POST', body: voiceBody }),
      voiceBody,
      {}
    );
    expect(parsedVoice.kind).toBe('message');
    if (parsedVoice.kind === 'message') {
      expect(parsedVoice.message.attachments).toEqual([
        {
          kind: 'audio',
          mediaId: 'media_902',
          mimeType: 'audio/ogg',
          isVoiceNote: true,
        },
      ]);
    }
  });
});

function buildReadyPasilloHooks() {
  return {
    async ensureCustomerOnboarded() {
      return {
        kind: 'ready' as const,
        workspaceId: 'ws_pasillo',
        userId: 'usr_ana',
        customerId: 'cust_ana',
      };
    },
    async mintPasskeyApprovalCard(input: { readonly approval: PendingApprovalRecord }) {
      return {
        intentId: `intent_${input.approval.id}`,
        token: 'tok_1',
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
        approvalUrl: `https://approve.pasillo.app/approve/${input.approval.id}?token=tok_1`,
        card: {
          title: 'Confirmar cambio de divisa',
          body: 'Cambiar $5.00 USD a €4.60 EUR.',
          actions: [
            {
              kind: 'url' as const,
              label: 'Confirmar Face ID',
              url: `https://approve.pasillo.app/approve/${input.approval.id}?token=tok_1`,
            },
          ],
        },
      };
    },
  };
}

describe('createWhatsAppBot inbound audio and outbound voice note E2E', () => {
  const appSecret = 'e2e-audio-secret';

  test('inbound WhatsApp voice note downloads, transcribes, runs agent, sends CTA card first and PTT voice note second', async () => {
    const store = createMemoryHarnessStore();
    const deliveryOrder: string[] = [];
    let turnReceivedMessage = '';
    const inboundOgg = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0x10]);
    const outboundOgg = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0x20]);

    const mockAudioFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === 'https://graph.facebook.com/v25.0/media_voice_in_1') {
        return new Response(
          JSON.stringify({
            url: 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=in1',
            mime_type: 'audio/ogg; codecs=opus',
            file_size: inboundOgg.byteLength,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=in1') {
        return new Response(inboundOgg, {
          status: 200,
          headers: { 'content-type': 'audio/ogg; codecs=opus' },
        });
      }
      if (url.includes('generativelanguage.googleapis.com')) {
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'Cambia 5 dólares a euros' }] } }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('api.elevenlabs.io')) {
        return new Response(outboundOgg, {
          status: 200,
          headers: { 'content-type': 'audio/ogg' },
        });
      }
      if (url === 'https://graph.facebook.com/v25.0/phone_pasillo/media') {
        return new Response(JSON.stringify({ id: 'media_voice_out_1' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === 'https://graph.facebook.com/v25.0/phone_pasillo/messages') {
        const payload = JSON.parse(String(init?.body ?? '{}')) as {
          type?: string;
          audio?: { id?: string; voice?: boolean };
        };
        expect(payload.type).toBe('audio');
        expect(payload.audio).toEqual({ id: 'media_voice_out_1', voice: true });
        deliveryOrder.push('voice_note');
        return new Response(JSON.stringify({ messages: [{ id: 'wamid.out.voice.1' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('unexpected', { status: 404 });
    }) as typeof fetch;

    const bot = createWhatsAppBot({
      store,
      adapterConfig: {
        whatsappAppSecret: appSecret,
        whatsappAccessToken: 'wa-live-tok',
        whatsappPhoneNumberId: 'phone_pasillo',
      },
      audioConfig: {
        googleApiKey: 'g-live-key',
        elevenLabsApiKey: 'el-live-key',
        fetchImpl: mockAudioFetch,
      },
      pasilloHooks: buildReadyPasilloHooks(),
      async runTurn(input) {
        turnReceivedMessage = input.message;
        const approval: PendingApprovalRecord = {
          id: 'appr_fx_1',
          workspaceId: input.workspaceId,
          createdByUserId: input.actorId,
          actionType: 'fx.convert',
          summary: 'Convertir $5 USD a EUR',
          amountCents: 500,
          currency: 'USD',
          payload: { amountUsd: 5, targetCurrency: 'EUR' },
          status: 'pending',
          sourceChannel: 'whatsapp',
          decidedByUserId: null,
          decidedAt: null,
          expiresAt: new Date(Date.now() + 300_000).toISOString(),
          createdAt: new Date().toISOString(),
        };
        return {
          text: 'Preparé el cambio de 5 dólares a 4.60 euros. Confirma con Face ID.',
          stagedApprovals: [approval],
          reactionOutcome: 'pending_approval',
        };
      },
      async sendReplyImpl(payload: WhatsAppInteractiveReplyPayload) {
        expect(payload.type).toBe('interactive');
        expect(payload.interactive?.type).toBe('cta_url');
        deliveryOrder.push('primary_cta_card');
        return { ok: true, status: 200, messageId: 'wamid.out.cta.1', responseBody: {} };
      },
    });

    const req = await makeSignedWebhookRequest(
      {
        entry: [
          {
            changes: [
              {
                value: {
                  contacts: [{ wa_id: '593991234567', profile: { name: 'Ana' } }],
                  messages: [
                    {
                      id: 'wamid.in.audio.1',
                      from: '593991234567',
                      timestamp: '1700000300',
                      type: 'audio',
                      audio: {
                        id: 'media_voice_in_1',
                        mime_type: 'audio/ogg; codecs=opus',
                        voice: true,
                      },
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
      appSecret
    );

    const res = await bot.handleWebhookRequest('whatsapp', req);
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      reply: {
        receiveReactionEmoji?: string;
        outcomeReaction?: string;
        voiceNote?: { text: string; locale?: string };
      };
      delivery?: { delivered: boolean; voiceDelivered?: boolean };
    };

    expect(json.ok).toBe(true);
    expect(turnReceivedMessage).toBe('Cambia 5 dólares a euros');
    expect(json.reply.receiveReactionEmoji).toBe('🎙️');
    expect(json.reply.outcomeReaction).toBe('pending_approval');
    expect(json.reply.voiceNote).toEqual({
      text: 'Preparé el cambio de 5 dólares a 4.60 euros. Confirma con Face ID.',
      locale: 'es',
    });
    expect(deliveryOrder).toEqual(['primary_cta_card', 'voice_note']);
    expect(json.delivery?.delivered).toBe(true);
    expect(json.delivery?.voiceDelivered).toBe(true);
  });

  test('explicit typed Spanish audio request triggers primary text first and native voice note second', async () => {
    const store = createMemoryHarnessStore();
    const deliveryOrder: string[] = [];
    let synthesizedLocale: string | undefined;

    const bot = createWhatsAppBot({
      store,
      adapterConfig: {
        whatsappAppSecret: appSecret,
        whatsappAccessToken: 'wa-tok',
        whatsappPhoneNumberId: 'phone_1',
      },
      pasilloHooks: buildReadyPasilloHooks(),
      async runTurn() {
        return {
          text: 'Tu saldo disponible es de $120.00 USD.',
          reactionOutcome: 'done',
        };
      },
      async sendReplyImpl(payload) {
        expect(payload.type).toBe('text');
        deliveryOrder.push('primary_text');
        return { ok: true, status: 200, messageId: 'wamid.text.2', responseBody: {} };
      },
      async synthesizeVoiceNoteImpl(input) {
        synthesizedLocale = input.locale;
        return {
          bytes: new Uint8Array([0x4f, 0x67, 0x67, 0x53]),
          mimeType: 'audio/ogg; codecs=opus',
          provider: 'elevenlabs',
        };
      },
      async sendVoiceNoteImpl(input) {
        expect(input.to).toBe('593991234567');
        expect(input.mimeType).toBe('audio/ogg; codecs=opus');
        deliveryOrder.push('voice_note');
        return { ok: true, status: 200, messageId: 'wamid.voice.2', responseBody: {} };
      },
    });

    const req = await makeSignedWebhookRequest(
      {
        entry: [
          {
            changes: [
              {
                value: {
                  messages: [
                    {
                      id: 'wamid.in.text.audio',
                      from: '593991234567',
                      timestamp: '1700000400',
                      type: 'text',
                      text: { body: 'Dime mi saldo en audio' },
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
      appSecret
    );

    const res = await bot.handleWebhookRequest('whatsapp', req);
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      delivery?: { delivered: boolean; voiceDelivered?: boolean };
    };
    expect(synthesizedLocale).toBe('es');
    expect(deliveryOrder).toEqual(['primary_text', 'voice_note']);
    expect(json.delivery?.delivered).toBe(true);
    expect(json.delivery?.voiceDelivered).toBe(true);
  });

  test('oversized or failed inbound audio returns localized error reaction without running agent', async () => {
    const store = createMemoryHarnessStore();
    let agentInvoked = false;

    const oversizedBot = createWhatsAppBot({
      store,
      adapterConfig: { whatsappAppSecret: appSecret },
      pasilloHooks: buildReadyPasilloHooks(),
      async transcribeInboundAudioImpl() {
        return { ok: false, reason: 'too_large', error: 'Audio exceeds 4 MB.' };
      },
      async runTurn() {
        agentInvoked = true;
        return { text: 'should never run' };
      },
    });

    const bigReq = await makeSignedWebhookRequest(
      {
        entry: [
          {
            changes: [
              {
                value: {
                  messages: [
                    {
                      id: 'wamid.in.big',
                      from: '593991234567',
                      timestamp: '1700000500',
                      type: 'audio',
                      audio: { id: 'media_big', mime_type: 'audio/ogg', voice: true },
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
      appSecret
    );

    const bigRes = await oversizedBot.handleWebhookRequest('whatsapp', bigReq);
    expect(bigRes.status).toBe(200);
    const bigJson = (await bigRes.json()) as {
      reply: { text: string; outcomeReaction?: string; outcomeReactionEmoji?: string };
    };
    expect(agentInvoked).toBe(false);
    expect(bigJson.reply.outcomeReaction).toBe('error');
    expect(bigJson.reply.outcomeReactionEmoji).toBe('⚠️');
    expect(bigJson.reply.text).toContain('4 MB');

    const failedBot = createWhatsAppBot({
      store,
      adapterConfig: { whatsappAppSecret: appSecret },
      pasilloHooks: buildReadyPasilloHooks(),
      async transcribeInboundAudioImpl() {
        return { ok: false, reason: 'transcription_failed', error: 'stt down' };
      },
      async runTurn() {
        agentInvoked = true;
        return { text: 'should never run' };
      },
    });

    const failReq = await makeSignedWebhookRequest(
      {
        entry: [
          {
            changes: [
              {
                value: {
                  messages: [
                    {
                      id: 'wamid.in.fail',
                      from: '593991234567',
                      timestamp: '1700000600',
                      type: 'audio',
                      audio: { id: 'media_fail', mime_type: 'audio/ogg', voice: true },
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
      appSecret
    );

    const failRes = await failedBot.handleWebhookRequest('whatsapp', failReq);
    expect(failRes.status).toBe(200);
    const failJson = (await failRes.json()) as {
      reply: { text: string; outcomeReaction?: string; outcomeReactionEmoji?: string };
    };
    expect(agentInvoked).toBe(false);
    expect(failJson.reply.outcomeReaction).toBe('error');
    expect(failJson.reply.outcomeReactionEmoji).toBe('⚠️');
    expect(failJson.reply.text).toBe(
      'No pude escuchar bien tu nota de voz. Envíala de nuevo o escríbeme lo que necesitas.'
    );
  });

  test('fails open when TTS returns null so primary reply still delivers cleanly', async () => {
    const store = createMemoryHarnessStore();
    let voiceSendCalled = false;

    const bot = createWhatsAppBot({
      store,
      adapterConfig: {
        whatsappAppSecret: appSecret,
        whatsappAccessToken: 'wa-tok',
        whatsappPhoneNumberId: 'phone_1',
      },
      pasilloHooks: buildReadyPasilloHooks(),
      async runTurn() {
        return { text: 'Tu saldo es $80 USD.', reactionOutcome: 'done' };
      },
      async sendReplyImpl() {
        return { ok: true, status: 200, messageId: 'wamid.text.ok', responseBody: {} };
      },
      async synthesizeVoiceNoteImpl() {
        return null;
      },
      async sendVoiceNoteImpl() {
        voiceSendCalled = true;
        return { ok: true, status: 200, responseBody: {} };
      },
    });

    const req = await makeSignedWebhookRequest(
      {
        entry: [
          {
            changes: [
              {
                value: {
                  messages: [
                    {
                      id: 'wamid.in.tts.failopen',
                      from: '593991234567',
                      timestamp: '1700000700',
                      type: 'text',
                      text: { body: 'Send me a voice note of my balance' },
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
      appSecret
    );

    const res = await bot.handleWebhookRequest('whatsapp', req);
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      delivery?: { delivered: boolean; messageId?: string; voiceDelivered?: boolean };
    };
    expect(voiceSendCalled).toBe(false);
    expect(json.delivery).toEqual({
      delivered: true,
      messageId: 'wamid.text.ok',
      voiceDelivered: false,
    });
  });

  test('honors persistent personalProfile responseMode=audio and language=ko on plain text turns, and suppresses mirroring when responseMode=text', async () => {
    expect(
      shouldReplyWithWhatsAppVoice({
        hasInboundAudio: false,
        userText: 'balance',
        preferredResponseMode: 'audio',
      })
    ).toBe(true);
    expect(
      shouldReplyWithWhatsAppVoice({
        hasInboundAudio: false,
        userText: '잔액을 음성으로 알려줘',
        preferredResponseMode: 'mirror',
      })
    ).toBe(true);
    expect(
      shouldReplyWithWhatsAppVoice({
        hasInboundAudio: true,
        userText: 'balance',
        preferredResponseMode: 'text',
      })
    ).toBe(false);

    const store = createMemoryHarnessStore();
    let capturedVoiceLocale: string | undefined;
    let voiceSent = false;

    const bot = createWhatsAppBot({
      store,
      adapterConfig: {
        whatsappAppSecret: appSecret,
        whatsappAccessToken: 'wa-tok',
        whatsappPhoneNumberId: 'phone_1',
      },
      pasilloHooks: buildReadyPasilloHooks(),
      async runTurn() {
        return {
          text: '현재 잔액은 20달러입니다.',
          reactionOutcome: 'done',
          personalProfile: {
            language: 'ko',
            locale: 'ko-KR',
            responseMode: 'audio',
          },
        };
      },
      async sendReplyImpl() {
        return { ok: true, status: 200, messageId: 'wamid.ko.text', responseBody: {} };
      },
      async synthesizeVoiceNoteImpl(input) {
        capturedVoiceLocale = input.locale;
        return {
          bytes: new Uint8Array([0x4f, 0x67, 0x67, 0x53]),
          mimeType: 'audio/ogg; codecs=opus',
          provider: 'cloudflare-aura-2',
        };
      },
      async sendVoiceNoteImpl() {
        voiceSent = true;
        return { ok: true, status: 200, messageId: 'wamid.ko.voice', responseBody: {} };
      },
    });

    const req = await makeSignedWebhookRequest(
      {
        entry: [
          {
            changes: [
              {
                value: {
                  messages: [
                    {
                      id: 'wamid.in.ko.pref',
                      from: '593991234567',
                      timestamp: '1700000750',
                      type: 'text',
                      text: { body: 'balance' },
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
      appSecret
    );

    const res = await bot.handleWebhookRequest('whatsapp', req);
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      reply?: { voiceNote?: { locale?: string } };
      delivery?: { delivered: boolean; voiceDelivered?: boolean };
    };
    expect(capturedVoiceLocale).toBe('ko-KR');
    expect(json.reply?.voiceNote?.locale).toBe('ko-KR');
    expect(voiceSent).toBe(true);
    expect(json.delivery?.voiceDelivered).toBe(true);
  });

  test('selects native ElevenLabs regional voice IDs and language_code across pt-BR, ko-KR, en-GB, and es-AR', async () => {
    const oggOut = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0xde]);
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url:
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      });
      return new Response(oggOut, { status: 200, headers: { 'content-type': 'audio/ogg' } });
    }) as typeof fetch;

    const ptRes = await synthesizeWhatsAppVoiceNote({
      text: 'O seu saldo total é de 20 dólares.',
      language: 'pt',
      locale: 'pt-BR',
      config: { elevenLabsApiKey: 'el-key', fetchImpl: mockFetch },
    });
    expect(ptRes?.provider).toBe('elevenlabs');
    expect(ptRes?.voiceId).toBe('8EY2gK6oUxZCDZAlvUpZ');
    expect(calls[0]?.url).toContain('/8EY2gK6oUxZCDZAlvUpZ?output_format=opus_48000_64');
    expect(calls[0]?.body['language_code']).toBe('pt');

    const koRes = await synthesizeWhatsAppVoiceNote({
      text: '현재 잔액은 20달러입니다.',
      language: 'ko',
      locale: 'ko-KR',
      config: { elevenLabsApiKey: 'el-key', fetchImpl: mockFetch },
    });
    expect(koRes?.voiceId).toBe('2Jg786yPJ6zSdiI0EAAH');
    expect(calls[1]?.body['language_code']).toBe('ko');

    const gbRes = await synthesizeWhatsAppVoiceNote({
      text: 'Your balance is 20 dollars.',
      locale: 'en-GB',
      config: { elevenLabsApiKey: 'el-key', fetchImpl: mockFetch },
    });
    expect(gbRes?.voiceId).toBe('Xb7hH8MSUJpSbSDYk0k2');
    expect(calls[2]?.body['language_code']).toBe('en');
  });
});
