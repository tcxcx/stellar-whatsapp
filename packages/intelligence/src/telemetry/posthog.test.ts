import { describe, expect, test } from 'bun:test';
import {
  capturePostHogAiGeneration,
  capturePostHogDirectToolCall,
  getCurrentPostHogContext,
  runWithPostHogContext,
  sanitizePostHogSessionId,
  scrubPii,
  sha256HexSync,
} from './posthog';

describe('PostHog telemetry & privacy', () => {
  test('sha256HexSync matches standard FIPS 180-4 vectors', () => {
    expect(sha256HexSync('')).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    );
    expect(sha256HexSync('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
  });

  test('scrubs JWTs, Bearer tokens, API keys, Stellar secret seeds, emails, EVM addresses, and phone numbers', () => {
    const syntheticStellarSeed = `S${'A2B3C4D5E6F'.repeat(5)}`;
    const sample = [
      'jwt=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
      'auth=Bearer supersecrettoken123456',
      'key=sk_live_1234567890abcdef',
      `seed=${syntheticStellarSeed}`,
      'wallet=0x742d35Cc6634C0532925a3b844Bc454e4438f44e',
      'mail=founder@stellar-whatsapp.example',
      'phone=+15551234567',
    ].join(' ');

    const scrubbed = scrubPii(sample);
    expect(scrubbed).toContain('[REDACTED_JWT]');
    expect(scrubbed).toContain('Bearer [REDACTED_TOKEN]');
    expect(scrubbed).toContain('[REDACTED_API_KEY]');
    expect(scrubbed).toContain('[REDACTED_STELLAR_SECRET]');
    expect(scrubbed).toContain('[REDACTED_EVM_ADDRESS]');
    expect(scrubbed).toContain('[REDACTED_EMAIL]');
    expect(scrubbed).toContain('[REDACTED_PHONE]');
    expect(scrubbed).not.toContain(syntheticStellarSeed);
    expect(scrubbed).not.toContain('founder@stellar-whatsapp.example');
    expect(scrubbed).not.toContain('+15551234567');
  });

  test('deterministically pseudonymizes WhatsApp/phone/email session IDs while preserving opaque UUIDs', () => {
    const uuid = '550e8400-e29b-41d4-a716-446655440000';
    expect(sanitizePostHogSessionId(uuid)).toBe(uuid);

    const wa1 = sanitizePostHogSessionId('whatsapp:+15551234567');
    const wa2 = sanitizePostHogSessionId('whatsapp:+15551234567');
    expect(wa1).toBe(wa2);
    expect(wa1).toMatch(/^whatsapp:sess_[0-9a-f]{24}$/);
    expect(wa1).not.toContain('5551234567');

    expect(sanitizePostHogSessionId('+15551234567')).toMatch(/^phone:sess_[0-9a-f]{24}$/);
    expect(sanitizePostHogSessionId('alice@acme.example')).toMatch(/^email:sess_[0-9a-f]{24}$/);
    expect(sanitizePostHogSessionId('custom:opaque-thread-id')).toMatch(
      /^session:sess_[0-9a-f]{24}$/
    );
  });

  test('is a zero-network no-op when POSTHOG_PROJECT_TOKEN is unset and emits scrubbed events when configured', async () => {
    let fetchCalls = 0;
    const prevToken = process.env['POSTHOG_PROJECT_TOKEN'];
    delete process.env['POSTHOG_PROJECT_TOKEN'];

    try {
      const skipped = await capturePostHogAiGeneration({
        model: 'google/gemini-2.5-flash',
        provider: 'google',
        latencyMs: 12,
        fetchImpl: (async () => {
          fetchCalls += 1;
          return new Response('{}', { status: 200 });
        }) as unknown as typeof fetch,
      });
      expect(skipped).toBe(false);
      expect(fetchCalls).toBe(0);

      const capturedPayloads: Array<Record<string, unknown>> = [];
      const waited: Promise<unknown>[] = [];

      await runWithPostHogContext(
        {
          distinctId: 'usr_demo',
          sessionId: 'whatsapp:+15559990000',
          traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
          workspaceId: 'ws_demo',
          channel: 'whatsapp',
          projectToken: 'phc_test_token_1234567890',
          host: 'https://posthog.example',
          waitUntil: (p) => {
            waited.push(p);
          },
          fetchImpl: (async (_url: RequestInfo | URL, init?: RequestInit) => {
            capturedPayloads.push(JSON.parse(String(init?.body ?? '{}')));
            return new Response('{}', { status: 200 });
          }) as unknown as typeof fetch,
        },
        async () => {
          expect(getCurrentPostHogContext()?.workspaceId).toBe('ws_demo');
          await capturePostHogAiGeneration({
            model: 'google/gemini-2.5-flash',
            provider: 'google',
            inputTokens: 100,
            outputTokens: 40,
            latencyMs: 250,
            inputPreview: 'Email founder@stellar-whatsapp.example about +15559990000',
          });
          await capturePostHogDirectToolCall({
            toolName: 'execute_read',
            durationMs: 15,
            ok: true,
            readOnly: true,
            args: { query: 'ops', apiKey: 'sk_live_secret123456' },
          });
        }
      );

      await Promise.all(waited);
      expect(capturedPayloads).toHaveLength(2);
      expect(capturedPayloads[0]?.['event']).toBe('$ai_generation');
      const genProps = capturedPayloads[0]?.['properties'] as Record<string, unknown>;
      expect(genProps['$ai_session_id']).toMatch(/^whatsapp:sess_[0-9a-f]{24}$/);
      expect(String(genProps['$ai_input_preview'])).not.toContain(
        'founder@stellar-whatsapp.example'
      );

      expect(capturedPayloads[1]?.['event']).toBe('$mcp_tool_call');
      const toolProps = capturedPayloads[1]?.['properties'] as Record<string, unknown>;
      expect((toolProps['args_scrubbed'] as Record<string, unknown>)['apiKey']).toBe('[REDACTED]');
    } finally {
      if (prevToken !== undefined) {
        process.env['POSTHOG_PROJECT_TOKEN'] = prevToken;
      }
    }
  });
});
