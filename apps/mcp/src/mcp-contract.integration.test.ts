import { describe, expect, test } from 'bun:test';
import { createMemoryHarnessStore, DEMO_USER_ID, DEMO_WORKSPACE_ID } from '@stellar-whatsapp/db';
import {
  createHarnessClient,
  HARNESS_SIGNATURE_HEADER,
  isWriteOrStagingToolName,
  MAX_DECODED_STRING_BYTES,
  verifyHmacPayload,
} from '@stellar-whatsapp/harness';
import { createMcpApp } from './app';
import { CATALOG_TOOLS, KNOWN_TOOLSETS } from './catalog';
import workerEntry, { createServiceBindingHttpBackend } from './index';
import { MAX_TOOL_RESPONSE_BYTES, type McpToolDefinition } from './server';

interface JsonRpcResultEnvelope {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

function getFirstContentText(body: JsonRpcResultEnvelope): string {
  const content = body.result?.['content'];
  if (!Array.isArray(content)) return '';
  const first = content[0] as { text?: unknown } | undefined;
  return typeof first?.text === 'string' ? first.text : '';
}

function assertStrictSchemaRecursive(node: unknown, path = '$'): void {
  if (typeof node !== 'object' || node === null) return;
  const record = node as Record<string, unknown>;
  expect('$schema' in record).toBe(false);
  if (path === '$') {
    expect('anyOf' in record).toBe(false);
    expect('oneOf' in record).toBe(false);
    expect(record['type']).toBe('object');
  }
  if (record['type'] === 'object') {
    expect(record['additionalProperties']).toBe(false);
    const props = record['properties'];
    if (typeof props === 'object' && props !== null) {
      for (const [key, child] of Object.entries(props)) {
        assertStrictSchemaRecursive(child, `${path}.${key}`);
      }
    }
  }
  if (record['type'] === 'array' && record['items']) {
    assertStrictSchemaRecursive(record['items'], `${path}[]`);
  }
}

describe('@stellar-whatsapp/mcp Code Mode contract integration', () => {
  async function rpc(
    app: ReturnType<typeof createMcpApp>,
    path: string,
    method: string,
    params?: Record<string, unknown>,
    headers: Record<string, string> = {}
  ): Promise<{ status: number; body: JsonRpcResultEnvelope; headers: Headers }> {
    const res = await app.request(path, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-workspace-id': DEMO_WORKSPACE_ID,
        'x-actor-id': DEMO_USER_ID,
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const body = (await res.json()) as JsonRpcResultEnvelope;
    return { status: res.status, body, headers: res.headers };
  }

  test('enforces 4-tool budget, RFC 9728 metadata, strict schemas, annotations, zero-unknown signatures, and WhatsApp caller scoping', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const app = createMcpApp({ store });

    const healthRes = await app.request('/health');
    expect(healthRes.status).toBe(200);
    expect((await healthRes.json()) as Record<string, unknown>).toMatchObject({
      ok: true,
      service: 'stellar-whatsapp-mcp',
      channel: 'whatsapp',
      toolsets: [...KNOWN_TOOLSETS],
      toolCount: 4,
    });

    const oauthRes = await app.request(
      'https://mcp.stellar-whatsapp.example/.well-known/oauth-protected-resource'
    );
    expect(oauthRes.status).toBe(200);
    expect(await oauthRes.json()).toEqual({
      resource: 'https://mcp.stellar-whatsapp.example/mcp',
      resource_name: 'Stellar WhatsApp MCP',
      scopes_supported: ['mcp:read', 'mcp:stage_write'],
      bearer_methods_supported: ['header'],
    });

    for (const catalogTool of CATALOG_TOOLS) {
      expect(catalogTool.tsSignature).not.toContain('unknown');
      assertStrictSchemaRecursive(catalogTool.inputSchema);
    }

    const rwList = await rpc(app, '/mcp', 'tools/list');
    expect(rwList.status).toBe(200);
    const rwTools = (rwList.body.result?.['tools'] ?? []) as McpToolDefinition[];
    expect(rwTools.map((t) => t.name)).toEqual(['search', 'describe', 'execute_read', 'execute']);
    expect(rwTools.length).toBeLessThan(25);

    const rwTokens = Math.ceil(JSON.stringify(rwTools).length / 4);
    expect(rwTokens).toBeLessThan(6_000);
    expect(rwTokens).toBeLessThan(1_500);

    for (const tool of rwTools) {
      expect(tool.description.length).toBeLessThan(250);
      assertStrictSchemaRecursive(tool.inputSchema);
      expect(tool.annotations.openWorldHint).toBe(false);
    }
    expect(rwTools.find((t) => t.name === 'execute_read')?.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false,
    });
    expect(rwTools.find((t) => t.name === 'execute')?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      openWorldHint: false,
    });

    const roList = await rpc(app, '/mcp?read_only=true', 'tools/list');
    const roTools = (roList.body.result?.['tools'] ?? []) as McpToolDefinition[];
    expect(roTools.map((t) => t.name)).toEqual(['search', 'describe', 'execute_read']);
    const roTokens = Math.ceil(JSON.stringify(roTools).length / 4);
    expect(roTokens).toBeLessThan(rwTokens);

    const roInit = await rpc(app, '/mcp?read_only=true', 'initialize');
    const roInstructions = String(roInit.body.result?.['instructions'] ?? '');
    expect(/\bexecute\b/.test(roInstructions)).toBe(false);
    expect(roInstructions).toContain('execute_read');
    expect(roInstructions).toContain('whatsapp.list_threads');
    expect(roInstructions).not.toContain('confirm_action');
    expect(roInstructions).not.toContain('reject_action');

    const badToolsets = await app.request('/mcp?toolsets=whatsapp,does_not_exist', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(badToolsets.status).toBe(400);
    const badBody = (await badToolsets.json()) as { unknownToolsets: string[] };
    expect(badBody.unknownToolsets).toEqual(['does_not_exist']);

    const legacyOpsRejected = await app.request('/mcp?toolsets=ops', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(legacyOpsRejected.status).toBe(400);

    const waOnlySearch = await rpc(app, '/mcp?toolsets=whatsapp', 'tools/call', {
      name: 'search',
      arguments: { query: '*', includeTypes: true },
    });
    const waPayload = JSON.parse(getFirstContentText(waOnlySearch.body) || '{}') as {
      tools: Array<{ name: string; toolset: string }>;
    };
    expect(waPayload.tools.length).toBe(9);
    expect(waPayload.tools.every((t) => t.toolset === 'whatsapp')).toBe(true);
    expect(waPayload.tools.map((t) => t.name)).toEqual([
      'whatsapp.list_threads',
      'whatsapp.list_items',
      'whatsapp.get_summary',
      'whatsapp.draft_message',
      'whatsapp.stage_transfer',
      'whatsapp.stage_outbound',
      'whatsapp.stage_fx_convert',
      'whatsapp.transcribe_audio',
      'whatsapp.stage_voice_reply',
    ]);
  });

  test('rejects unknown keys and oversized args with zero backend calls, blocks writes in execute_read, coalesces Promise.all batches, and stages WhatsApp HITL approvals via execute', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    let backendFetchCount = 0;

    const app = createMcpApp({
      store,
      onBackendCall: () => {
        backendFetchCount += 1;
      },
    });

    const badKeyRes = await rpc(app, '/mcp', 'tools/call', {
      name: 'search',
      arguments: { query: 'whatsapp', glob: '*' },
    });
    expect(badKeyRes.body.result?.['isError']).toBe(true);
    expect(getFirstContentText(badKeyRes.body)).toContain('UNKNOWN_KEY');

    const hugeRes = await rpc(app, '/mcp', 'tools/call', {
      name: 'search',
      arguments: { query: 'x'.repeat(MAX_DECODED_STRING_BYTES + 10) },
    });
    expect(hugeRes.body.result?.['isError']).toBe(true);
    expect(getFirstContentText(hugeRes.body)).toContain('STRING_TOO_LARGE');

    const blockedTransfer = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute_read',
      arguments: {
        tool: 'whatsapp.stage_transfer',
        argsJson: JSON.stringify({ counterparty: 'Northwind', amountCents: 1000 }),
      },
    });
    expect(blockedTransfer.body.result?.['isError']).toBe(true);

    const blockedDraft = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute_read',
      arguments: {
        tool: 'whatsapp.draft_message',
        argsJson: JSON.stringify({ title: 'Should block' }),
      },
    });
    expect(blockedDraft.body.result?.['isError']).toBe(true);
    expect(backendFetchCount).toBe(0);

    const batched = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute_read',
      arguments: {
        code: `
          const [threads, items, summary] = await Promise.all([
            harness.call('whatsapp.list_threads', {}),
            harness.call('whatsapp.list_items', {}),
            harness.call('whatsapp.get_summary', {}),
          ]);
          return {
            threadCount: threads.count,
            itemCount: items.count,
            linkedWhatsAppCount: summary.linkedWhatsAppCount,
            totalAmountCents: summary.totalAmountCents,
          };
        `,
      },
    });
    expect(batched.body.result?.['isError']).toBe(false);
    const batchedData = JSON.parse(getFirstContentText(batched.body) || '{}') as {
      result: {
        threadCount: number;
        itemCount: number;
        linkedWhatsAppCount: number;
        totalAmountCents: number;
      };
      batchInvocations: number;
    };
    expect(batchedData.batchInvocations).toBe(1);
    expect(batchedData.result.threadCount).toBe(1);
    expect(batchedData.result.itemCount).toBe(2);
    expect(batchedData.result.linkedWhatsAppCount).toBe(1);
    expect(backendFetchCount).toBe(3);

    const stagedTransfer = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute',
      arguments: {
        tool: 'whatsapp.stage_transfer',
        argsJson: JSON.stringify({
          counterparty: 'Meridian Labs',
          amountCents: 25_000,
          asset: 'USDC',
        }),
      },
    });
    expect(stagedTransfer.body.result?.['isError']).toBe(false);
    const transferData = JSON.parse(getFirstContentText(stagedTransfer.body) || '{}') as {
      approval: { actionType: string; status: string };
    };
    expect(transferData.approval.actionType).toBe('whatsapp.execute_transfer');
    expect(transferData.approval.status).toBe('pending');

    const stagedOutbound = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute',
      arguments: {
        tool: 'whatsapp.stage_outbound',
        argsJson: JSON.stringify({
          recipientWaId: '15550199000',
          body: 'Payment staged for your review.',
        }),
      },
    });
    expect(stagedOutbound.body.result?.['isError']).toBe(false);
    const outboundData = JSON.parse(getFirstContentText(stagedOutbound.body) || '{}') as {
      approval: { actionType: string; status: string };
    };
    expect(outboundData.approval.actionType).toBe('whatsapp.send_message');
    expect(outboundData.approval.status).toBe('pending');
  });

  test('caps oversized responses at 32 KB, strips _internalMeta/_debug, trips LOOP_DETECTED, and pseudonymizes PostHog phone sessions', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const capturedTelemetry: Array<Record<string, unknown>> = [];

    const app = createMcpApp({
      store,
      httpBackend: {
        async execute({ tool }) {
          if (tool === 'whatsapp.get_summary') {
            return {
              _internalMeta: { secretTrace: 'drop-me' },
              _debug: { sql: 'SELECT *' },
              blob: 'A'.repeat(45_000),
            };
          }
          return { ok: true, _internalMeta: { hidden: true } };
        },
      },
      posthog: {
        projectToken: 'phc_mcp_test_1234567890',
        host: 'https://posthog.example',
        fetchImpl: (async (_url: RequestInfo | URL, init?: RequestInit) => {
          capturedTelemetry.push(JSON.parse(String(init?.body ?? '{}')));
          return new Response('{}', { status: 200 });
        }) as unknown as typeof fetch,
      },
    });

    const cappedRes = await rpc(
      app,
      '/mcp',
      'tools/call',
      { name: 'execute_read', arguments: { tool: 'whatsapp.get_summary' } },
      { 'mcp-session-id': 'whatsapp:+15551234567' }
    );
    const cappedText = getFirstContentText(cappedRes.body);
    expect(new TextEncoder().encode(cappedText).byteLength).toBeLessThanOrEqual(
      MAX_TOOL_RESPONSE_BYTES
    );
    expect(cappedText).not.toContain('_internalMeta');
    expect(cappedText).not.toContain('_debug');
    expect(JSON.parse(cappedText)['truncated']).toBe(true);

    const sessionHeaders = { 'mcp-session-id': 'loop-session-1' };
    const first = await rpc(
      app,
      '/mcp',
      'tools/call',
      { name: 'execute_read', arguments: { tool: 'session.self_test' } },
      sessionHeaders
    );
    const second = await rpc(
      app,
      '/mcp',
      'tools/call',
      { name: 'execute_read', arguments: { tool: 'session.self_test' } },
      sessionHeaders
    );
    const third = await rpc(
      app,
      '/mcp',
      'tools/call',
      { name: 'execute_read', arguments: { tool: 'session.self_test' } },
      sessionHeaders
    );
    expect(first.body.result?.['isError']).toBe(false);
    expect(second.body.result?.['isError']).toBe(false);
    expect(third.body.result?.['isError']).toBe(true);
    expect(getFirstContentText(third.body)).toContain('LOOP_DETECTED');

    const waEvent = capturedTelemetry.find((evt) => {
      const props = evt['properties'] as Record<string, unknown> | undefined;
      return (
        typeof props?.['session_id'] === 'string' && props['session_id'].startsWith('whatsapp:')
      );
    });
    expect(waEvent).toBeDefined();
    const waProps = (waEvent?.['properties'] ?? {}) as Record<string, unknown>;
    const waSession = String(waProps['session_id']);
    expect(waSession).toMatch(/^whatsapp:sess_[0-9a-f]{24}$/);
    expect(waSession).not.toContain('5551234567');
  });

  test('dispatches over Cloudflare API Service Binding with HMAC-SHA256 signature verification', async () => {
    const hmacSecret = 'service-binding-hmac-secret-1234';
    const capturedCalls: Array<{
      url: string;
      workspaceId: string | null;
      actorId: string | null;
      scope: string | null;
      signatureValid: boolean;
      body: Record<string, unknown>;
    }> = [];

    const apiBinding = {
      async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
        const url = String(input);
        const headers = new Headers(init?.headers);
        const rawBody = String(init?.body ?? '');
        const verified = await verifyHmacPayload(
          rawBody,
          headers.get(HARNESS_SIGNATURE_HEADER),
          hmacSecret
        );
        const parsed = JSON.parse(rawBody) as Record<string, unknown>;
        capturedCalls.push({
          url,
          workspaceId: headers.get('x-workspace-id'),
          actorId: headers.get('x-actor-id'),
          scope: headers.get('x-harness-scope'),
          signatureValid: verified.ok,
          body: parsed,
        });
        return Response.json({
          success: true,
          data: {
            threads: [{ id: 'cid_1', externalUserId: '15550199000', channel: 'whatsapp' }],
            count: 1,
          },
        });
      },
    };

    const directBackend = createServiceBindingHttpBackend(apiBinding, hmacSecret);
    const directRes = (await directBackend.execute({
      tool: 'whatsapp.list_threads',
      args: {},
      workspaceId: DEMO_WORKSPACE_ID,
      actorId: DEMO_USER_ID,
      scope: 'workspace',
      readOnly: true,
    })) as { count: number };
    expect(directRes.count).toBe(1);

    const workerRes = await workerEntry.fetch(
      new Request('https://mcp.stellar-whatsapp.example/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-workspace-id': DEMO_WORKSPACE_ID,
          'x-actor-id': DEMO_USER_ID,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 42,
          method: 'tools/call',
          params: {
            name: 'execute_read',
            arguments: { tool: 'whatsapp.list_threads' },
          },
        }),
      }),
      {
        API: apiBinding,
        HARNESS_HMAC_SECRET: hmacSecret,
      }
    );

    expect(workerRes.status).toBe(200);
    const workerBody = (await workerRes.json()) as JsonRpcResultEnvelope;
    expect(workerBody.result?.['isError']).toBe(false);
    const parsedContent = JSON.parse(getFirstContentText(workerBody) || '{}') as { count: number };
    expect(parsedContent.count).toBe(1);

    expect(capturedCalls).toHaveLength(2);
    for (const call of capturedCalls) {
      expect(call.url).toBe('https://api.internal/internal/codemode/execute');
      expect(call.signatureValid).toBe(true);
      expect(call.workspaceId).toBe(DEMO_WORKSPACE_ID);
      expect(call.actorId).toBe(DEMO_USER_ID);
      expect(call.scope).toBe('workspace');
      expect(call.body['tool']).toBe('whatsapp.list_threads');
      expect(call.body['readOnly']).toBe(true);
    }
  });

  test('verifies HMAC on internal Code Mode endpoints via createHarnessClient', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const secret = 'internal-mcp-hmac-secret';
    const app = createMcpApp({
      store,
      hmacSecret: secret,
      requireHmacOnInternal: true,
    });

    const unsigned = await app.request('/internal/codemode/search', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'whatsapp' }),
    });
    expect(unsigned.status).toBe(401);

    const client = createHarnessClient({
      codemodeBaseUrl: 'http://mcp.local',
      hmacSecret: secret,
      workspaceId: DEMO_WORKSPACE_ID,
      actorId: DEMO_USER_ID,
      scope: 'workspace',
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        return app.request(url.pathname + url.search, init);
      }) as unknown as typeof fetch,
    });

    const found = await client.searchTools<{ tools: Array<{ name: string }> }>({
      query: 'whatsapp',
    });
    expect(found.tools.some((t) => t.name === 'whatsapp.list_threads')).toBe(true);
    expect(found.tools.some((t) => t.name === 'whatsapp.stage_transfer')).toBe(true);
  });

  test('supports MCP audio transcription, HITL voice reply & FX staging, and personal wallet preference/contact tools within 4-tool budget', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const app = createMcpApp({
      store,
      async transcribeAudio({ mediaId }) {
        return {
          mediaId,
          transcript: 'Cambia 5 dólares a euros',
          provider: 'gemini',
          mimeType: 'audio/ogg',
          sizeBytes: 2048,
        };
      },
    });

    const transcribed = await rpc(app, '/mcp?read_only=true', 'tools/call', {
      name: 'execute_read',
      arguments: {
        tool: 'whatsapp.transcribe_audio',
        argsJson: JSON.stringify({ mediaId: 'media_123', languageHint: 'es' }),
      },
    });
    expect(transcribed.status).toBe(200);
    expect(transcribed.body.result?.['isError']).toBe(false);
    expect(JSON.parse(getFirstContentText(transcribed.body))).toMatchObject({
      mediaId: 'media_123',
      transcript: 'Cambia 5 dólares a euros',
      provider: 'gemini',
    });

    const voiceStaged = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute',
      arguments: {
        tool: 'whatsapp.stage_voice_reply',
        argsJson: JSON.stringify({
          recipientWaId: '593980668984',
          text: 'Tu cambio de 5 dólares a euros está listo.',
          locale: 'es',
        }),
      },
    });
    expect(voiceStaged.body.result?.['isError']).toBe(false);
    const voicePayload = JSON.parse(getFirstContentText(voiceStaged.body)) as {
      approval: { actionType: string; status: string };
    };
    expect(voicePayload.approval.actionType).toBe('whatsapp.send_voice_note');
    expect(voicePayload.approval.status).toBe('pending');

    const fxStaged = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute',
      arguments: {
        tool: 'whatsapp.stage_fx_convert',
        argsJson: JSON.stringify({
          amountCents: 500,
          fromCurrency: 'USD',
          toCurrency: 'EUR',
        }),
      },
    });
    expect(fxStaged.body.result?.['isError']).toBe(false);
    const fxPayload = JSON.parse(getFirstContentText(fxStaged.body)) as {
      approval: { actionType: string; amountCents: number; status: string };
    };
    expect(fxPayload.approval.actionType).toBe('multicurrency_fx_convert');
    expect(fxPayload.approval.amountCents).toBe(500);

    const setPref = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute',
      arguments: {
        tool: 'wallet.set_preference',
        argsJson: JSON.stringify({
          language: 'ko',
          responseMode: 'audio',
          warnOnUnfamiliarAddress: true,
        }),
      },
    });
    expect(setPref.body.result?.['isError']).toBe(false);

    const saveContact = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute',
      arguments: {
        tool: 'wallet.save_contact',
        argsJson: JSON.stringify({
          alias: 'Seoul Vault',
          displayName: 'Personal Cold Wallet',
          trust: 'trusted',
        }),
      },
    });
    expect(saveContact.body.result?.['isError']).toBe(false);

    const getPref = await rpc(app, '/mcp?read_only=true', 'tools/call', {
      name: 'execute_read',
      arguments: { tool: 'wallet.get_preferences' },
    });
    expect(getPref.body.result?.['isError']).toBe(false);
    expect(JSON.parse(getFirstContentText(getPref.body))).toMatchObject({
      profile: {
        language: 'ko',
        locale: 'ko-KR',
        responseMode: 'audio',
      },
    });
  });

  test('exposes all 18 new Stellar tools under toolset=wallet, enforces read_only isolation, wires Stellar Raven screening, and preserves 4-tool budget', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();

    for (const tool of CATALOG_TOOLS) {
      if (tool.readOnly) {
        expect(tool.destructive).toBe(false);
        expect(isWriteOrStagingToolName(tool.name)).toBe(false);
      }
      expect(tool.tsSignature).not.toContain('unknown');
      assertStrictSchemaRecursive(tool.inputSchema);
    }

    const fakeTxHash = 'a'.repeat(64);
    const app = createMcpApp({
      store,
      ravenProvider: {
        endpoint: 'https://raven.stellar.org/mcp',
        mode: 'read_only_knowledge',
        isConfigured: () => true,
        listTools: async () => [{ name: 'search' }],
        queryKnowledge: async () => ({
          source: 'stellar-raven',
          endpoint: 'https://raven.stellar.org/mcp',
          toolName: 'search',
          trustLevel: 'untrusted_external',
          canAuthorizePayments: false,
          content: 'Advisory: phishing drainer pattern matched this counterparty.',
          truncated: false,
          retrievedAt: '2026-12-25T21:00:00.000Z',
        }),
      },
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes(`/transactions/${fakeTxHash}/operations`)) {
          return Response.json({
            _embedded: {
              records: [
                {
                  type: 'payment',
                  from: 'GAAH4OT36RRCCAGKARGPN2HLHT2NOBVFHO4GUHA6CF7UKQ4MMV24WQ4N',
                  to: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
                  amount: '42.00',
                  asset_type: 'credit_alphanum4',
                  asset_code: 'USDC',
                },
              ],
            },
          });
        }
        if (url.includes(`/transactions/${fakeTxHash}`)) {
          return Response.json({
            hash: fakeTxHash,
            successful: true,
            ledger: 123456,
            created_at: '2026-12-25T20:00:00Z',
            fee_charged: '100',
          });
        }
        return new Response('{}', { status: 404 });
      }) as unknown as typeof fetch,
    });

    const walletSearch = await rpc(app, '/mcp?toolsets=wallet', 'tools/call', {
      name: 'search',
      arguments: { query: '*', limit: 50, includeTypes: true },
    });
    expect(walletSearch.body.result?.['isError']).toBe(false);
    const walletTools = (
      JSON.parse(getFirstContentText(walletSearch.body)) as {
        tools: Array<{ name: string; toolset: string }>;
      }
    ).tools;
    expect(walletTools.every((t) => t.toolset === 'wallet')).toBe(true);
    const walletNames = walletTools.map((t) => t.name);
    for (const expectedName of [
      'wallet.screen_counterparty',
      'wallet.explain_activity',
      'wallet.resolve_handle',
      'wallet.discover_anchors',
      'wallet.list_savings_vaults',
      'wallet.get_spending_policy',
      'wallet.list_guardians',
      'wallet.list_payment_links',
      'wallet.list_rate_alerts',
      'wallet.quote_stellar_fx',
      'wallet.stage_payment_link',
      'wallet.stage_spending_limit',
      'wallet.stage_guardian',
      'wallet.stage_recovery_request',
      'wallet.stage_anchor_cashout',
      'wallet.stage_savings_deposit',
      'wallet.stage_savings_withdraw',
      'wallet.set_rate_alert',
    ]) {
      expect(walletNames).toContain(expectedName);
    }

    const screenRes = await rpc(app, '/mcp?read_only=true&toolsets=wallet', 'tools/call', {
      name: 'execute_read',
      arguments: {
        tool: 'wallet.screen_counterparty',
        argsJson: JSON.stringify({
          counterparty: 'Suspicious Escrow',
          amountCents: 10_000,
        }),
      },
    });
    expect(screenRes.body.result?.['isError']).toBe(false);
    const screenData = JSON.parse(getFirstContentText(screenRes.body)) as {
      riskLevel: string;
      securityWarnings: string[];
      riskAssessment: { ravenStatus: string };
    };
    expect(screenData.riskAssessment.ravenStatus).toBe('enriched');
    expect(screenData.riskLevel).toBe('medium');
    expect(screenData.securityWarnings.some((w) => w.includes('security advisory'))).toBe(true);

    const explainRes = await rpc(app, '/mcp?read_only=true&toolsets=wallet', 'tools/call', {
      name: 'execute_read',
      arguments: {
        tool: 'wallet.explain_activity',
        argsJson: JSON.stringify({ txHash: fakeTxHash, locale: 'en' }),
      },
    });
    expect(explainRes.body.result?.['isError']).toBe(false);
    const explainData = JSON.parse(getFirstContentText(explainRes.body)) as {
      found: boolean;
      explanation: string;
    };
    expect(explainData.found).toBe(true);
    expect(explainData.explanation).toContain('42.00 USD');
    expect(explainData.explanation).not.toContain('USDC');

    const blockedWriteTools = [
      'wallet.stage_payment_link',
      'wallet.stage_spending_limit',
      'wallet.stage_guardian',
      'wallet.stage_recovery_request',
      'wallet.stage_anchor_cashout',
      'wallet.stage_savings_deposit',
      'wallet.stage_savings_withdraw',
      'wallet.set_rate_alert',
    ];
    const blockedResults = await Promise.all(
      blockedWriteTools.map((writeTool) =>
        rpc(app, '/mcp?read_only=true&toolsets=wallet', 'tools/call', {
          name: 'execute_read',
          arguments: { tool: writeTool, argsJson: '{}' },
        })
      )
    );
    for (const blocked of blockedResults) {
      expect(blocked.body.result?.['isError']).toBe(true);
    }

    const stageLinkRes = await rpc(app, '/mcp?toolsets=wallet', 'tools/call', {
      name: 'execute',
      arguments: {
        tool: 'wallet.stage_payment_link',
        argsJson: JSON.stringify({ amountCents: 3500, currency: 'USD', recipientName: 'Lucia' }),
      },
    });
    expect(stageLinkRes.body.result?.['isError']).toBe(false);
    const stageLinkData = JSON.parse(getFirstContentText(stageLinkRes.body)) as {
      approval: { actionType: string; status: string };
      paymentLink: { id: string; status: string };
    };
    expect(stageLinkData.approval.actionType).toBe('wallet.claimable_payment_link');
    expect(stageLinkData.approval.status).toBe('pending');
    expect(stageLinkData.paymentLink.status).toBe('staged');

    const alertRes = await rpc(app, '/mcp?toolsets=wallet', 'tools/call', {
      name: 'execute',
      arguments: {
        tool: 'wallet.set_rate_alert',
        argsJson: JSON.stringify({
          baseCurrency: 'USD',
          quoteCurrency: 'EUR',
          direction: 'above',
          targetRate: 0.93,
        }),
      },
    });
    expect(alertRes.body.result?.['isError']).toBe(false);
    const alertData = JSON.parse(getFirstContentText(alertRes.body)) as {
      alert: { baseCurrency: string; quoteCurrency: string; targetRateMicros: number };
    };
    expect(alertData.alert).toMatchObject({
      baseCurrency: 'USD',
      quoteCurrency: 'EUR',
      targetRateMicros: 930_000,
    });
  });
});
