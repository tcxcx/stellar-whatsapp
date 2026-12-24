import { describe, expect, test } from 'bun:test';
import { createHarnessClient, HarnessClientError, ScopeFenceError } from './client';
import { HARNESS_SIGNATURE_HEADER, verifyHmacPayload } from './hmac';

describe('createHarnessClient', () => {
  test('enforces local personal vs workspace scope fence BEFORE any network call', async () => {
    let fetchCalls = 0;
    const client = createHarnessClient({
      memoryBaseUrl: 'https://memory.example',
      hmacSecret: 'secret-key',
      workspaceId: 'ws_acme',
      actorId: 'usr_1',
      scope: 'personal',
      fetchImpl: (async () => {
        fetchCalls += 1;
        return new Response(JSON.stringify({ success: true, data: [] }));
      }) as unknown as typeof fetch,
    });

    await expect(
      client.queryMemories({ query: 'budgets', scope: 'workspace' })
    ).rejects.toBeInstanceOf(ScopeFenceError);
    await expect(
      client.storeMemory({ content: 'secret', workspaceId: 'ws_other' })
    ).rejects.toBeInstanceOf(ScopeFenceError);
    await expect(
      client.queryMemories({ query: 'notes', userId: 'usr_other' })
    ).rejects.toBeInstanceOf(ScopeFenceError);

    expect(fetchCalls).toBe(0);
  });

  test('HMAC-signs requests, injects traceparent, and unwraps { success, data } envelopes', async () => {
    const secret = 'harness-secret-123';
    let verifiedHeader = false;
    let observedTraceparent: string | null = null;

    const client = createHarnessClient({
      codemodeBaseUrl: 'https://mcp.example',
      memoryBaseUrl: 'https://memory.example',
      hmacSecret: secret,
      memoryApiKey: 'mem-key',
      workspaceId: 'ws_acme',
      actorId: 'usr_1',
      scope: 'workspace',
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const headers = new Headers(init?.headers);
        const body = String(init?.body ?? '');
        observedTraceparent = headers.get('traceparent');
        const sig = headers.get(HARNESS_SIGNATURE_HEADER);
        const check = await verifyHmacPayload(body, sig, secret);
        verifiedHeader = check.ok;

        if (url.endsWith('/internal/codemode/search')) {
          return new Response(
            JSON.stringify({ success: true, data: { tools: ['ops.list_items'] } }),
            {
              status: 200,
            }
          );
        }
        return new Response(
          JSON.stringify({ success: false, error: { code: 'FORBIDDEN', message: 'denied' } }),
          { status: 403 }
        );
      }) as unknown as typeof fetch,
    });

    const data = await client.searchTools<{ tools: string[] }>({ query: 'ops' });
    expect(verifiedHeader).toBe(true);
    expect(observedTraceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    expect(data).toEqual({ tools: ['ops.list_items'] });

    await expect(client.executeTool({ tool: 'ops.stage_payout' })).rejects.toBeInstanceOf(
      HarnessClientError
    );
  });
});
