import { describe, expect, test } from 'bun:test';
import {
  capturePostHogAiGeneration,
  capturePostHogDirectToolCall,
  getCurrentPostHogContext,
  runWithPostHogContext,
  sanitizePostHogSessionId,
  scrubPii,
  scrubPiiDeep,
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

  test('scrubs JWTs, Bearer tokens, MCP tokens, query secrets, API keys, Stellar seeds, 64-hex EVM private keys, 40-hex EVM addresses, emails, and international/WhatsApp phones', () => {
    const syntheticStellarSeed = `S${'A2B3C4D5E6F'.repeat(5)}`;
    const syntheticEvmPrivateKey = `0x${'ab12cd34'.repeat(8)}`;
    const syntheticMcpToken = 'pas_mcp_v1.eyJzdWIiOiJ3c19kZW1vIn0.signature_part_12345';
    const sample = [
      'jwt=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
      'auth=Bearer supersecrettoken123456',
      `mcp=${syntheticMcpToken}`,
      'approve=https://approve.pasillo.app/approve/int_1?token=one_time_secret_99&code=654321',
      'key=sk_live_1234567890abcdef',
      `seed=${syntheticStellarSeed}`,
      `priv=${syntheticEvmPrivateKey}`,
      'wallet=0x742d35Cc6634C0532925a3b844Bc454e4438f44e',
      'mail=founder@stellar-whatsapp.example',
      'e164=+15551234567',
      'fr=+33 6 12 34 56 78',
      'mx=+52 1 55 1234 5678',
      'wa=whatsapp:593991234567',
      'wa_id=15550199000',
    ].join(' ');

    const scrubbed = scrubPii(sample);
    expect(scrubbed).toContain('[REDACTED_JWT]');
    expect(scrubbed).toContain('Bearer [REDACTED_TOKEN]');
    expect(scrubbed).toContain('mcp=[REDACTED_TOKEN]');
    expect(scrubbed).toContain('?token=[REDACTED]&code=[REDACTED]');
    expect(scrubbed).toContain('[REDACTED_API_KEY]');
    expect(scrubbed).toContain('[REDACTED_STELLAR_SECRET]');
    expect(scrubbed).toContain('[REDACTED_EVM_PRIVATE_KEY]');
    expect(scrubbed).toContain('[REDACTED_EVM_ADDRESS]');
    expect(scrubbed).toContain('[REDACTED_EMAIL]');
    expect(scrubbed).toContain('e164=[REDACTED_PHONE]');
    expect(scrubbed).toContain('fr=[REDACTED_PHONE]');
    expect(scrubbed).toContain('mx=[REDACTED_PHONE]');
    expect(scrubbed).toContain('wa=whatsapp:[REDACTED_PHONE]');
    expect(scrubbed).toContain('wa_id=[REDACTED_PHONE]');
    expect(scrubbed).not.toContain(syntheticStellarSeed);
    expect(scrubbed).not.toContain(syntheticEvmPrivateKey);
    expect(scrubbed).not.toContain(syntheticMcpToken);
    expect(scrubbed).not.toContain('one_time_secret_99');
    expect(scrubbed).not.toContain('654321');
    expect(scrubbed).not.toContain('founder@stellar-whatsapp.example');
    expect(scrubbed).not.toContain('+15551234567');
    expect(scrubbed).not.toContain('+33 6 12 34 56 78');
    expect(scrubbed).not.toContain('+52 1 55 1234 5678');
    expect(scrubbed).not.toContain('593991234567');
    expect(scrubbed).not.toContain('15550199000');

    expect(scrubPii('15550199000')).toBe('[REDACTED_PHONE]');
    expect(scrubPii('593991234567')).toBe('[REDACTED_PHONE]');
    expect(scrubPii('Call (555) 123-4567 now')).toBe('Call [REDACTED_PHONE] now');
    expect(scrubPii('Check my USD balance')).toBe('Check my USD balance');
  });

  test('completes adversarial 30k-char ReDoS email input in linear time (<50ms)', () => {
    const adversarial = `a@${'a.'.repeat(30_000)}!`;
    const t0 = performance.now();
    const out = scrubPii(adversarial);
    const elapsedMs = performance.now() - t0;

    expect(out).toBe(adversarial);
    expect(elapsedMs).toBeLessThan(50);

    const adversarialLocal = `${'a-'.repeat(30_000)}@!`;
    const t1 = performance.now();
    const outLocal = scrubPii(adversarialLocal);
    const elapsedLocalMs = performance.now() - t1;

    expect(outLocal).toBe(adversarialLocal);
    expect(elapsedLocalMs).toBeLessThan(50);
  });

  test('deterministically pseudonymizes WhatsApp, phone, 8-digit national phone, and email IDs while preserving opaque UUIDs and non-numeric IDs', () => {
    const uuid = '550e8400-e29b-41d4-a716-446655440000';
    expect(sanitizePostHogSessionId(uuid)).toBe(uuid);
    expect(sanitizePostHogSessionId('usr_demo')).toBe('usr_demo');

    const wa1 = sanitizePostHogSessionId('whatsapp:+15551234567');
    const wa2 = sanitizePostHogSessionId('whatsapp:+15551234567');
    expect(wa1).toBe(wa2);
    expect(wa1).toMatch(/^whatsapp:sess_[0-9a-f]{24}$/);
    expect(wa1).not.toContain('5551234567');

    const waBare = sanitizePostHogSessionId('whatsapp:593991234567');
    expect(waBare).toMatch(/^whatsapp:sess_[0-9a-f]{24}$/);
    expect(waBare).not.toContain('593991234567');

    const nationalPhone = sanitizePostHogSessionId('22345678');
    expect(nationalPhone).toMatch(/^phone:sess_[0-9a-f]{24}$/);
    expect(nationalPhone).not.toContain('22345678');

    const rawWaId = sanitizePostHogSessionId('15550199000');
    expect(rawWaId).toMatch(/^phone:sess_[0-9a-f]{24}$/);
    expect(rawWaId).not.toContain('15550199000');

    expect(sanitizePostHogSessionId('+15551234567')).toMatch(/^phone:sess_[0-9a-f]{24}$/);
    expect(sanitizePostHogSessionId('alice@acme.example')).toMatch(/^email:sess_[0-9a-f]{24}$/);
    expect(sanitizePostHogSessionId('custom:opaque-thread-id')).toMatch(
      /^session:sess_[0-9a-f]{24}$/
    );
  });

  test('scrubPiiDeep redacts sensitive keys without clobbering benign token keys, and safely handles circular refs, BigInt, and Error', () => {
    const circular: Record<string, unknown> = {
      tokenSymbol: 'USDC',
      maxTokens: 4096,
      inputTokens: 120,
      amountMinor: 20_000n,
      privateKey: 'raw-pk',
      private_key: 'raw-pk-snake',
      mnemonic: 'word1 word2 word3',
      seed: 'raw-seed',
      passphrase: 'secret phrase',
      apiKey: 'sk_live_1234567890abcdef',
      'api-key': 'kebab-key',
      claimCode: 'CLAIM-999',
      claim_code: 'CLAIM-888',
      clientSecret: 'shh',
      password: 'pw',
      authorization: 'Bearer abc',
      cookie: 'sid=123',
      bearer: 'tok',
      accessToken: 'at_123',
      refresh_token: 'rt_123',
      authToken: 'auth_123',
      session_token: 'sess_123',
      phone: '22345678',
      err: new Error('failed for founder@stellar-whatsapp.example'),
    };
    circular['self'] = circular;

    const scrubbed = scrubPiiDeep(circular) as Record<string, unknown>;
    expect(scrubbed['tokenSymbol']).toBe('USDC');
    expect(scrubbed['maxTokens']).toBe(4096);
    expect(scrubbed['inputTokens']).toBe(120);
    expect(scrubbed['amountMinor']).toBe('20000');
    expect(scrubbed['self']).toBe('[CIRCULAR]');
    expect(scrubbed['phone']).toBe('[REDACTED_PHONE]');
    expect(scrubbed['err']).toEqual({
      name: 'Error',
      message: 'failed for [REDACTED_EMAIL]',
    });

    for (const key of [
      'privateKey',
      'private_key',
      'mnemonic',
      'seed',
      'passphrase',
      'apiKey',
      'api-key',
      'claimCode',
      'claim_code',
      'clientSecret',
      'password',
      'authorization',
      'cookie',
      'bearer',
      'accessToken',
      'refresh_token',
      'authToken',
      'session_token',
    ]) {
      expect(scrubbed[key], `expected ${key} to be redacted`).toBe('[REDACTED]');
    }
    expect(() => JSON.stringify(scrubbed)).not.toThrow();
  });

  test('scrubs boundary-spanning secrets before 500-char slicing, pseudonymizes distinct_id, preserves AI token counts, and never throws synchronously', async () => {
    const capturedPayloads: Array<Record<string, unknown>> = [];
    const syntheticStellarSeed = `S${'A2B3C4D5E6F'.repeat(5)}`;
    const prefix = `${'x'.repeat(479)} `;
    const boundaryInput = `${prefix}${syntheticStellarSeed} tail`;
    const boundaryOutput = `${'y'.repeat(489)} sk_live_boundarysecret1234567890`;

    await capturePostHogAiGeneration({
      distinctId: '15550199000',
      sessionId: 'whatsapp:593991234567',
      model: 'google/gemini-2.5-flash',
      provider: 'google',
      inputTokens: 321,
      outputTokens: 65,
      latencyMs: 120,
      inputPreview: boundaryInput,
      outputPreview: boundaryOutput,
      projectToken: 'phc_test_token_1234567890',
      host: 'https://posthog.example',
      fetchImpl: (async (_url: RequestInfo | URL, init?: RequestInit) => {
        capturedPayloads.push(JSON.parse(String(init?.body ?? '{}')));
        return new Response('{}', { status: 200 });
      }) as unknown as typeof fetch,
    });

    await capturePostHogAiGeneration({
      distinctId: 'whatsapp:593991234567',
      model: 'google/gemini-2.5-flash',
      provider: 'google',
      latencyMs: 40,
      projectToken: 'phc_test_token_1234567890',
      host: 'https://posthog.example',
      fetchImpl: (async (_url: RequestInfo | URL, init?: RequestInit) => {
        capturedPayloads.push(JSON.parse(String(init?.body ?? '{}')));
        return new Response('{}', { status: 200 });
      }) as unknown as typeof fetch,
    });

    expect(capturedPayloads).toHaveLength(2);
    expect(capturedPayloads[0]?.['distinct_id']).toMatch(/^phone:sess_[0-9a-f]{24}$/);
    expect(String(capturedPayloads[0]?.['distinct_id'])).not.toContain('15550199000');
    expect(capturedPayloads[1]?.['distinct_id']).toMatch(/^whatsapp:sess_[0-9a-f]{24}$/);
    expect(String(capturedPayloads[1]?.['distinct_id'])).not.toContain('593991234567');

    const props = capturedPayloads[0]?.['properties'] as Record<string, unknown>;
    expect(props['$ai_input_tokens']).toBe(321);
    expect(props['$ai_output_tokens']).toBe(65);
    const inputPreview = String(props['$ai_input_preview']);
    const outputPreview = String(props['$ai_output_preview']);
    expect(inputPreview.length).toBeLessThanOrEqual(500);
    expect(outputPreview.length).toBeLessThanOrEqual(500);
    expect(inputPreview).not.toContain('SA2B3C4D5E6F');
    expect(outputPreview).not.toContain('sk_live_boundary');

    const circularArgs: Record<string, unknown> = { amountMinor: 50_000n };
    circularArgs['loop'] = circularArgs;
    const syncThrowOk = await capturePostHogDirectToolCall({
      distinctId: '15550199000',
      toolName: 'execute_read',
      durationMs: 5,
      ok: true,
      args: circularArgs,
      projectToken: 'phc_test_token_1234567890',
      host: 'https://posthog.example',
      fetchImpl: (() => {
        throw new Error('synchronous fetch failure');
      }) as unknown as typeof fetch,
    });
    expect(syncThrowOk).toBe(false);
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
            args: { query: 'ops', apiKey: 'sk_live_secret123456', tokenSymbol: 'USD' },
          });
        }
      );

      await Promise.all(waited);
      expect(capturedPayloads).toHaveLength(2);
      expect(capturedPayloads[0]?.['event']).toBe('$ai_generation');
      expect(capturedPayloads[0]?.['distinct_id']).toBe('usr_demo');
      const genProps = capturedPayloads[0]?.['properties'] as Record<string, unknown>;
      expect(genProps['$ai_session_id']).toMatch(/^whatsapp:sess_[0-9a-f]{24}$/);
      expect(genProps['$ai_input_tokens']).toBe(100);
      expect(genProps['$ai_output_tokens']).toBe(40);
      expect(String(genProps['$ai_input_preview'])).not.toContain(
        'founder@stellar-whatsapp.example'
      );

      expect(capturedPayloads[1]?.['event']).toBe('$mcp_tool_call');
      const toolProps = capturedPayloads[1]?.['properties'] as Record<string, unknown>;
      const argsScrubbed = toolProps['args_scrubbed'] as Record<string, unknown>;
      expect(argsScrubbed['apiKey']).toBe('[REDACTED]');
      expect(argsScrubbed['tokenSymbol']).toBe('USD');
    } finally {
      if (prevToken !== undefined) {
        process.env['POSTHOG_PROJECT_TOKEN'] = prevToken;
      }
    }
  });
});
