import { describe, expect, test } from 'bun:test';
import { createMemoryHarnessStore, DEMO_USER_ID, DEMO_WORKSPACE_ID } from '@stellar-whatsapp/db';
import {
  CANONICAL_TOOL_CATALOG,
  createHarnessClient,
  HARNESS_SIGNATURE_HEADER,
  issueMcpBearerToken,
  isWriteOrStagingToolName,
  MAX_DECODED_STRING_BYTES,
  verifyHmacPayload,
} from '@stellar-whatsapp/harness';
import { MCP_APP_HTML_MIME_TYPE } from '@stellar-whatsapp/ui/mcp-app-html';
import { EVM_PINNED_CONTRACTS } from '@stellar-whatsapp/wallet-evm';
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

describe('@stellar-whatsapp/mcp Code Mode contract integration', () => {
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
      arguments: { query: '*', limit: 20, includeTypes: true },
    });
    const waPayload = JSON.parse(getFirstContentText(waOnlySearch.body) || '{}') as {
      tools: Array<{ name: string; toolset: string }>;
    };
    expect(CATALOG_TOOLS.length).toBe(CANONICAL_TOOL_CATALOG.length);
    expect(CATALOG_TOOLS.length).toBe(57);
    expect(waPayload.tools.length).toBe(12);
    expect(waPayload.tools.every((t) => t.toolset === 'whatsapp')).toBe(true);
    expect(waPayload.tools.map((t) => t.name)).toEqual([
      'whatsapp.list_threads',
      'whatsapp.list_items',
      'whatsapp.get_summary',
      'whatsapp.get_wallet',
      'whatsapp.get_balance',
      'whatsapp.parse_media_document',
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

    const unauthWorkerRes = await workerEntry.fetch(
      new Request('https://mcp.stellar-whatsapp.example/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 41, method: 'tools/list' }),
      }),
      {
        API: apiBinding,
        HARNESS_HMAC_SECRET: hmacSecret,
      }
    );
    expect(unauthWorkerRes.status).toBe(401);
    expect(unauthWorkerRes.headers.get('www-authenticate')).toBe(
      'Bearer resource_metadata="https://mcp.stellar-whatsapp.example/.well-known/oauth-protected-resource"'
    );

    const issued = await issueMcpBearerToken(
      {
        sub: DEMO_USER_ID,
        workspaceId: DEMO_WORKSPACE_ID,
        scope: 'workspace',
        readOnly: false,
      },
      hmacSecret
    );

    const workerRes = await workerEntry.fetch(
      new Request('https://mcp.stellar-whatsapp.example/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${issued.token}`,
          'x-workspace-id': 'ws_forged_ignored',
          'x-actor-id': 'usr_forged_ignored',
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
      limit: 20,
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

  test('enforces Bearer token auth, rejects missing/tampered/expired tokens with WWW-Authenticate, binds verified claims over forged headers, and intersects toolsets fail-closed', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const secret = 'prod-mcp-auth-secret-2026';
    const app = createMcpApp({ store, authSecret: secret, requireAuth: true });

    const missing = await app.request('https://mcp.pasillo.example/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(missing.status).toBe(401);
    expect(missing.headers.get('www-authenticate')).toBe(
      'Bearer resource_metadata="https://mcp.pasillo.example/.well-known/oauth-protected-resource"'
    );

    const validToken = await issueMcpBearerToken(
      {
        sub: DEMO_USER_ID,
        workspaceId: DEMO_WORKSPACE_ID,
        scope: 'personal',
        readOnly: false,
        toolsets: ['session', 'wallet'],
        ttlSeconds: 300,
      },
      secret
    );

    const tampered = `${validToken.token.slice(0, -1)}${validToken.token.endsWith('A') ? 'B' : 'A'}`;
    const tamperedRes = await app.request('https://mcp.pasillo.example/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${tampered}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    });
    expect(tamperedRes.status).toBe(401);

    const expiredToken = await issueMcpBearerToken(
      {
        sub: DEMO_USER_ID,
        workspaceId: DEMO_WORKSPACE_ID,
        scope: 'workspace',
        readOnly: true,
        ttlSeconds: 60,
      },
      secret,
      1_600_000_000
    );
    const expiredRes = await app.request('https://mcp.pasillo.example/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${expiredToken.token}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' }),
    });
    expect(expiredRes.status).toBe(401);

    const ctxRes = await rpc(
      app,
      'https://mcp.pasillo.example/mcp?read_only=true&toolsets=session',
      'tools/call',
      { name: 'execute_read', arguments: { tool: 'session.context' } },
      {
        authorization: `Bearer ${validToken.token}`,
        'x-workspace-id': 'ws_attacker_forged',
        'x-actor-id': 'usr_attacker_forged',
        'x-harness-scope': 'workspace',
      }
    );
    expect(ctxRes.status).toBe(200);
    expect(ctxRes.body.result?.['isError']).toBe(false);
    expect(JSON.parse(getFirstContentText(ctxRes.body))).toMatchObject({
      workspaceId: DEMO_WORKSPACE_ID,
      actorId: DEMO_USER_ID,
      scope: 'personal',
      readOnly: true,
    });

    const disjointRes = await app.request('https://mcp.pasillo.example/mcp?toolsets=whatsapp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${validToken.token}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list' }),
    });
    expect(disjointRes.status).toBe(403);
  });

  test('persists durable D1 LOOP_DETECTED across stateless HTTP instances and stashes >32 KB outputs for exact chunked resources/read reassembly', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();

    const instanceA = createMcpApp({ store });
    const instanceB = createMcpApp({ store });
    const instanceC = createMcpApp({ store });
    const headers = { 'mcp-session-id': 'stateless-loop-sess' };

    const call1 = await rpc(
      instanceA,
      '/mcp',
      'tools/call',
      { name: 'execute_read', arguments: { tool: 'session.self_test' } },
      headers
    );
    const call2 = await rpc(
      instanceB,
      '/mcp',
      'tools/call',
      { name: 'execute_read', arguments: { tool: 'session.self_test' } },
      headers
    );
    const call3 = await rpc(
      instanceC,
      '/mcp',
      'tools/call',
      { name: 'execute_read', arguments: { tool: 'session.self_test' } },
      headers
    );
    expect(call1.body.result?.['isError']).toBe(false);
    expect(call2.body.result?.['isError']).toBe(false);
    expect(call3.body.result?.['isError']).toBe(true);
    expect(getFirstContentText(call3.body)).toContain('LOOP_DETECTED');

    const fullBlob = 'PASILLO_STASH_CHUNK_'.repeat(2_600);
    const stashApp = createMcpApp({
      store,
      httpBackend: {
        async execute() {
          return { marker: 'exact-reassembly', blob: fullBlob };
        },
      },
    });

    const bigCall = await rpc(stashApp, '/mcp', 'tools/call', {
      name: 'execute_read',
      arguments: { tool: 'whatsapp.get_summary' },
    });
    expect(bigCall.body.result?.['isError']).toBe(false);
    const envelopeText = getFirstContentText(bigCall.body);
    expect(new TextEncoder().encode(envelopeText).byteLength).toBeLessThanOrEqual(
      MAX_TOOL_RESPONSE_BYTES
    );

    const envelope = JSON.parse(envelopeText) as {
      stashed: boolean;
      truncated: boolean;
      stashId: string;
      resourceUri: string;
      originalBytes: number;
      maxBytes: number;
      preview: string;
    };
    expect(envelope.stashed).toBe(true);
    expect(envelope.truncated).toBe(true);
    expect(envelope.resourceUri).toBe(`pasillo://stash/${envelope.stashId}`);

    let reassembled = '';
    let rounds = 0;

    async function readNextChunk(offset: number): Promise<void> {
      if (rounds >= 20) return;
      rounds += 1;
      const chunkRes = await rpc(stashApp, '/mcp', 'resources/read', {
        uri: `${envelope.resourceUri}?offset=${offset}&limit=12000`,
      });
      const contents = (chunkRes.body.result?.['contents'] ?? []) as Array<{ text: string }>;
      expect(contents).toHaveLength(1);
      const chunkPayload = JSON.parse(contents[0]!.text) as {
        chunk: string;
        nextOffset: number | null;
        hasMore: boolean;
      };
      reassembled += chunkPayload.chunk;
      if (!chunkPayload.hasMore || chunkPayload.nextOffset === null) return;
      await readNextChunk(chunkPayload.nextOffset);
    }

    await readNextChunk(0);
    expect(rounds).toBeGreaterThan(2);
    expect(JSON.parse(reassembled)).toEqual({ marker: 'exact-reassembly', blob: fullBlob });

    const crossTenant = await rpc(
      stashApp,
      '/mcp',
      'resources/read',
      { uri: envelope.resourceUri },
      { 'x-workspace-id': 'ws_other_tenant' }
    );
    expect(crossTenant.body.error?.code).toBe(-32002);
  });

  test('supports multilingual BM25 search, MCP resources/prompts, MCP App HTML rendering, _meta.ui.resourceUri, and Streamable HTTP SSE', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const app = createMcpApp({ store });

    const init = await rpc(app, '/mcp', 'initialize');
    expect(init.body.result?.['capabilities']).toEqual({
      tools: { listChanged: false },
      resources: { subscribe: true, listChanged: false },
      prompts: { listChanged: false },
    });

    const esRemit = await rpc(app, '/mcp', 'tools/call', {
      name: 'search',
      arguments: { query: 'enviar plata', limit: 5 },
    });
    const esRemitNames = (
      JSON.parse(getFirstContentText(esRemit.body)) as { tools: Array<{ name: string }> }
    ).tools.map((t) => t.name);
    expect(esRemitNames.slice(0, 3)).toContain('wallet.prepare_remittance');

    const esAnchor = await rpc(app, '/mcp', 'tools/call', {
      name: 'search',
      arguments: { query: 'retiro efectivo sep24', limit: 5 },
    });
    const esAnchorNames = (
      JSON.parse(getFirstContentText(esAnchor.body)) as { tools: Array<{ name: string }> }
    ).tools.map((t) => t.name);
    expect(new Set(esAnchorNames.slice(0, 2))).toEqual(
      new Set(['wallet.discover_anchors', 'wallet.stage_anchor_cashout'])
    );

    const kycSearch = await rpc(app, '/mcp', 'tools/call', {
      name: 'search',
      arguments: { query: 'kyc', limit: 5 },
    });
    const kycNames = (
      JSON.parse(getFirstContentText(kycSearch.body)) as { tools: Array<{ name: string }> }
    ).tools.map((t) => t.name);
    expect(new Set(kycNames.slice(0, 2))).toEqual(
      new Set(['wallet.start_kyc', 'wallet.get_kyc_status'])
    );

    const quoteCall = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute_read',
      arguments: {
        tool: 'wallet.quote_remittance',
        argsJson: JSON.stringify({ sendAmountCents: 10_000, sendCurrency: 'USD' }),
      },
    });
    expect(quoteCall.body.result?.['isError']).toBe(false);
    expect(quoteCall.body.result?.['_meta']).toEqual({
      ui: { resourceUri: 'ui://pasillo/quote-card' },
    });

    const resList = await rpc(app, '/mcp', 'resources/list');
    const uris = ((resList.body.result?.['resources'] ?? []) as Array<{ uri: string }>).map(
      (r) => r.uri
    );
    expect(uris).toContain('pasillo://corridors');
    expect(uris).toContain('pasillo://wallet/balance');
    expect(uris).toContain('pasillo://beneficiaries');
    expect(uris).toContain('ui://pasillo/quote-card');
    expect(uris).toContain('ui://pasillo/receipt');
    expect(uris).toContain('ui://pasillo/transfer-tracker');
    expect(uris).toContain('ui://pasillo/approval-preview');

    const tplList = await rpc(app, '/mcp', 'resources/templates/list');
    const templates = (
      (tplList.body.result?.['resourceTemplates'] ?? []) as Array<{ uriTemplate: string }>
    ).map((t) => t.uriTemplate);
    expect(templates).toContain('pasillo://stash/{stashId}');

    const corridorsRead = await rpc(app, '/mcp', 'resources/read', { uri: 'pasillo://corridors' });
    const corridorsList = (corridorsRead.body.result?.['contents'] ?? []) as Array<{
      mimeType: string;
      text: string;
    }>;
    const corridorsContent = corridorsList[0]!;
    expect(corridorsContent.mimeType).toBe('application/json');
    expect(JSON.parse(corridorsContent.text).count).toBeGreaterThanOrEqual(11);

    const quoteHtmlRead = await rpc(app, '/mcp', 'resources/read', {
      uri: 'ui://pasillo/quote-card?sendAmountCents=15000&recipientName=Maria',
    });
    const quoteHtmlList = (quoteHtmlRead.body.result?.['contents'] ?? []) as Array<{
      mimeType: string;
      text: string;
    }>;
    const quoteHtml = quoteHtmlList[0]!;
    expect(quoteHtml.mimeType).toBe(MCP_APP_HTML_MIME_TYPE);
    expect(quoteHtml.text).toContain('<!DOCTYPE html>');
    expect(quoteHtml.text).toContain('data-block-type="QuoteCard"');
    expect(quoteHtml.text).toContain('Maria');

    const promptsList = await rpc(app, '/mcp', 'prompts/list');
    const promptNames = (
      (promptsList.body.result?.['prompts'] ?? []) as Array<{ name: string }>
    ).map((p) => p.name);
    expect(promptNames).toEqual([
      'send_remittance',
      'convert_fx',
      'complete_kyc',
      'delegate_session_key',
    ]);

    const removedPromptChecks = await Promise.all([
      rpc(app, '/mcp', 'prompts/get', { name: 'pay_bill', arguments: { countryCode: 'EC' } }),
      rpc(app, '/mcp', 'prompts/get', {
        name: 'send_topup',
        arguments: { phoneNumber: '+593980668984', amount: '10.00' },
      }),
    ]);
    for (const removedPrompt of removedPromptChecks) {
      expect(removedPrompt.body.error?.code).toBe(-32602);
      expect(removedPrompt.body.error?.message).toContain('PROMPT_NOT_FOUND');
    }

    const catalogToolNames = new Set(CATALOG_TOOLS.map((tool) => tool.name));
    const samplePromptInvocations: ReadonlyArray<{
      readonly name: string;
      readonly arguments: Record<string, string>;
    }> = [
      {
        name: 'send_remittance',
        arguments: { recipientName: 'Mamá', amount: '120.00', countryCode: 'EC' },
      },
      { name: 'convert_fx', arguments: { amount: '50.00', toCurrency: 'EUR' } },
      { name: 'complete_kyc', arguments: { countryCode: 'EC' } },
      {
        name: 'delegate_session_key',
        arguments: { delegateLabel: 'Family Cap', maxPerTxUsd: '25', maxDailyUsd: '100' },
      },
    ];
    for (const sample of samplePromptInvocations) {
      const promptRes = await rpc(app, '/mcp', 'prompts/get', sample);
      const messages = (promptRes.body.result?.['messages'] ?? []) as Array<{
        content: { text: string };
      }>;
      const bodyText = messages.map((m) => m.content.text).join('\n');
      const referencedTools =
        bodyText.match(/\b(?:wallet|whatsapp|approvals|memory|session)\.[a-z0-9_]+\b/g) ?? [];
      expect(referencedTools.length).toBeGreaterThan(0);
      for (const toolName of referencedTools) {
        expect(catalogToolNames.has(toolName)).toBe(true);
      }
      if (sample.name === 'send_remittance') {
        expect(bodyText).toContain('Mamá');
        expect(bodyText).toContain('wallet.prepare_remittance');
      }
    }

    await store.saveRemittanceSettlement({
      workspaceId: DEMO_WORKSPACE_ID,
      customerId: DEMO_USER_ID,
      quoteId: 'q_sse_1',
      corridor: 'US-EC',
      sendCurrency: 'USD',
      receiveCurrency: 'USD',
      sendAmountCents: 10_000,
      feeCents: 40,
      receiveAmountCents: 9_960,
      idempotencyKey: 'idem_sse_1',
      status: 'anchor_pending',
      referenceCode: 'PAS-SSE001',
    });
    await store.recordInboundDepositIfNew({
      customerId: DEMO_USER_ID,
      workspaceId: DEMO_WORKSPACE_ID,
      network: 'stellar-testnet',
      asset: 'USDC',
      amountMinor: '250000000',
      amountDisplayCents: 2_500,
      currency: 'USD',
      txHash: 'b'.repeat(64),
      source: 'stellar_rpc_poll',
    });
    await store.createFxRateAlert({
      workspaceId: DEMO_WORKSPACE_ID,
      customerId: DEMO_USER_ID,
      baseCurrency: 'USD',
      quoteCurrency: 'EUR',
      direction: 'above',
      targetRateMicros: 920_000,
      status: 'triggered',
    });

    const sseRes = await app.request('/mcp', {
      method: 'GET',
      headers: {
        accept: 'text/event-stream',
        'x-workspace-id': DEMO_WORKSPACE_ID,
        'x-actor-id': DEMO_USER_ID,
      },
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('content-type')).toContain('text/event-stream');
    const sseBody = await sseRes.text();
    expect(sseBody).toContain('notifications/progress');
    expect(sseBody).toContain('PAS-SSE001');
    expect(sseBody).toContain('notifications/resources/updated');
    expect(sseBody).toContain('pasillo://wallet/balance');
    expect(sseBody).toContain('pasillo://corridors');
  });

  test('kills fake $500/$125 balances, queries live Stellar/Arc balances, enforces fail-closed PROVIDER_NOT_CONFIGURED, and executes real D1 Felix Pago workflows', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();

    const stellarClassicG = 'GAAH4OT36RRCCAGKARGPN2HLHT2NOBVFHO4GUHA6CF7UKQ4MMV24WQ4N';
    const arcAddr = '0x1111111111111111111111111111111111111111';

    const app = createMcpApp({
      store,
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes(`/accounts/${stellarClassicG}`)) {
          return Response.json({
            balances: [
              {
                asset_type: 'credit_alphanum4',
                asset_code: 'USDC',
                asset_issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
                balance: '73.5000000',
              },
            ],
          });
        }
        if (url.includes('arc.io') && init?.method === 'POST') {
          const parsedBody = JSON.parse(String(init.body ?? '{}')) as {
            params?: Array<{ to?: string }>;
          };
          const to = parsedBody.params?.[0]?.to?.toLowerCase() ?? '';
          const arcTestnetEurcAddress =
            EVM_PINNED_CONTRACTS.networks['arc-testnet'].eurcAddress.toLowerCase();
          const eurcBalanceMinor6Hex = `0x${(21_250_000).toString(16)}`;
          const hexVal = to === arcTestnetEurcAddress ? eurcBalanceMinor6Hex : '0x0';
          return Response.json({ jsonrpc: '2.0', id: 1, result: hexVal });
        }
        return new Response('{}', { status: 404 });
      }) as unknown as typeof fetch,
    });

    const unlinkedBal = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute_read',
      arguments: { tool: 'wallet.get_fiat_balance' },
    });
    expect(unlinkedBal.body.result?.['isError']).toBe(false);
    expect(JSON.parse(getFirstContentText(unlinkedBal.body))).toMatchObject({
      walletLinked: false,
      totalAvailableCents: 0,
      currencies: [],
    });

    await store.upsertCustomerWallet({
      customerId: DEMO_USER_ID,
      workspaceId: DEMO_WORKSPACE_ID,
      whatsappUserId: '593980668984',
      displayName: 'Demo Founder',
      stellarNetwork: 'stellar-testnet',
      stellarAddress: stellarClassicG,
      stellarDeployed: true,
      arcNetwork: 'arc-testnet',
      arcAddress: arcAddr,
      arcDeployed: true,
      passkeyCredentialId: 'cred_demo_1',
      passkeyPublicKeySpki: 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE',
      passkeyRpId: 'approve.pasillo.app',
      passkeyCounter: 1,
      holdings: [],
    });

    const liveBal = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute_read',
      arguments: {
        tool: 'wallet.get_fiat_balance',
        argsJson: JSON.stringify({ primaryCurrency: 'USD' }),
      },
    });
    expect(liveBal.body.result?.['isError']).toBe(false);
    expect(JSON.parse(getFirstContentText(liveBal.body))).toMatchObject({
      walletLinked: true,
      primaryCurrency: 'USD',
      totalAvailableCents: 7_350,
      currencies: [
        { currency: 'USD', availableCents: 7_350 },
        { currency: 'EUR', availableCents: 2_125 },
      ],
    });

    const walletRead = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute_read',
      arguments: { tool: 'whatsapp.get_wallet' },
    });
    expect(walletRead.body.result?.['isError']).toBe(false);
    expect(JSON.parse(getFirstContentText(walletRead.body))).toMatchObject({
      available: true,
      wallet: { stellarAddress: stellarClassicG, arcAddress: arcAddr },
      totalDisplayUsdCents: 7_350,
    });

    const removedToolCalls = [
      { mcpTool: 'execute_read', tool: 'wallet.detect_topup_operator' },
      { mcpTool: 'execute', tool: 'wallet.stage_topup' },
      { mcpTool: 'execute_read', tool: 'wallet.list_billers' },
      { mcpTool: 'execute', tool: 'wallet.stage_bill_payment' },
      { mcpTool: 'execute', tool: 'wallet.stage_card_onramp' },
    ];
    const removedResponses = await Promise.all(
      removedToolCalls.map((call) =>
        rpc(app, '/mcp', 'tools/call', {
          name: call.mcpTool,
          arguments: { tool: call.tool, argsJson: '{}' },
        })
      )
    );
    for (const removedRes of removedResponses) {
      expect(removedRes.body.result?.['isError']).toBe(true);
      expect(getFirstContentText(removedRes.body)).toContain('Unknown catalog tool');
    }

    const unconfiguredChecks = [
      {
        mcpTool: 'execute_read',
        tool: 'wallet.quote_remittance',
        args: { sendAmountCents: 5_000, sendCurrency: 'USD', receiveCountry: 'MX' },
        expectedCode: 'PROVIDER_NOT_CONFIGURED',
      },
      {
        mcpTool: 'execute',
        tool: 'wallet.start_kyc',
        args: { countryCode: 'EC' },
        expectedCode: 'PROVIDER_NOT_CONFIGURED',
      },
      {
        mcpTool: 'execute_read',
        tool: 'whatsapp.parse_media_document',
        args: { mediaId: 'media_doc_999' },
        expectedCode: 'VISION_NOT_CONFIGURED',
      },
    ];
    const unconfiguredResponses = await Promise.all(
      unconfiguredChecks.map((unconfiguredCall) =>
        rpc(app, '/mcp', 'tools/call', {
          name: unconfiguredCall.mcpTool,
          arguments: {
            tool: unconfiguredCall.tool,
            argsJson: JSON.stringify(unconfiguredCall.args),
          },
        }).then((res) => ({ res, expectedCode: unconfiguredCall.expectedCode }))
      )
    );
    for (const { res, expectedCode } of unconfiguredResponses) {
      expect(res.body.result?.['isError']).toBe(true);
      expect(getFirstContentText(res.body)).toContain(expectedCode);
    }

    const corridorsRes = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute_read',
      arguments: {
        tool: 'wallet.list_corridors',
        argsJson: JSON.stringify({ destinationCountry: 'EC' }),
      },
    });
    expect(corridorsRes.body.result?.['isError']).toBe(false);
    const corridorsData = JSON.parse(getFirstContentText(corridorsRes.body)) as {
      corridors: Array<{ code: string; settlementMode: string; supportedBanksOrWallets: string[] }>;
      count: number;
    };
    expect(corridorsData.count).toBe(1);
    expect(corridorsData.corridors[0]).toMatchObject({
      code: 'US-EC',
      settlementMode: 'stellar_usdc_1to1',
    });
    expect(corridorsData.corridors[0]?.supportedBanksOrWallets).toContain('MoneyGram Access');

    const anchorsRes = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute_read',
      arguments: {
        tool: 'wallet.discover_anchors',
        argsJson: JSON.stringify({ network: 'stellar-testnet' }),
      },
    });
    expect(anchorsRes.body.result?.['isError']).toBe(false);
    expect(JSON.parse(getFirstContentText(anchorsRes.body)).count).toBeGreaterThan(0);

    const anchorCashoutRes = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute',
      arguments: {
        tool: 'wallet.stage_anchor_cashout',
        argsJson: JSON.stringify({
          anchorDomain: 'stellar.moneygram.com',
          amountCents: 2_500,
          currency: 'USD',
          destinationCity: 'Quito',
        }),
      },
    });
    expect(anchorCashoutRes.body.result?.['isError']).toBe(false);
    expect(JSON.parse(getFirstContentText(anchorCashoutRes.body))).toMatchObject({
      approval: { actionType: 'wallet.anchor_cashout', status: 'pending' },
      anchorSession: { anchorDomain: 'stellar.moneygram.com', status: 'staged' },
    });

    const badCedula = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute',
      arguments: {
        tool: 'wallet.save_beneficiary',
        argsJson: JSON.stringify({
          fullName: 'Invalid Cedula',
          countryCode: 'EC',
          payoutMethod: 'bank_deposit',
          bankName: 'MoneyGram Access',
          documentId: '1710034069',
        }),
      },
    });
    expect(badCedula.body.result?.['isError']).toBe(true);
    expect(getFirstContentText(badCedula.body)).toContain('VALIDATION_ERROR');

    const badClabe = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute',
      arguments: {
        tool: 'wallet.save_beneficiary',
        argsJson: JSON.stringify({
          fullName: 'Invalid CLABE',
          countryCode: 'MX',
          payoutMethod: 'bank_deposit',
          accountType: 'clabe',
          accountNumber: '032180000118359710',
        }),
      },
    });
    expect(badClabe.body.result?.['isError']).toBe(true);
    expect(getFirstContentText(badClabe.body)).toContain('VALIDATION_ERROR');

    const savedEc = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute',
      arguments: {
        tool: 'wallet.save_beneficiary',
        argsJson: JSON.stringify({
          fullName: 'Carmen Cordero',
          alias: 'Mamá',
          countryCode: 'EC',
          payoutMethod: 'cash_pickup',
          bankName: 'MoneyGram Access',
          documentId: '1710034065',
          accountNumber: '2001998877',
          city: 'Quito',
        }),
      },
    });
    expect(savedEc.body.result?.['isError']).toBe(false);
    const savedEcData = JSON.parse(getFirstContentText(savedEc.body)) as {
      beneficiary: { id: string; fullName: string; accountLast4: string };
    };
    expect(savedEcData.beneficiary.accountLast4).toBe('8877');

    const savedMx = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute',
      arguments: {
        tool: 'wallet.save_beneficiary',
        argsJson: JSON.stringify({
          fullName: 'Carlos Rivera',
          countryCode: 'MX',
          payoutMethod: 'bank_deposit',
          accountType: 'clabe',
          accountNumber: '032180000118359719',
        }),
      },
    });
    expect(savedMx.body.result?.['isError']).toBe(false);
    const savedMxId = (
      JSON.parse(getFirstContentText(savedMx.body)) as { beneficiary: { id: string } }
    ).beneficiary.id;

    const listBen = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute_read',
      arguments: { tool: 'wallet.list_beneficiaries' },
    });
    expect(JSON.parse(getFirstContentText(listBen.body)).count).toBe(2);

    const simRes = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute_read',
      arguments: {
        tool: 'wallet.simulate_remittance',
        argsJson: JSON.stringify({
          sendAmountCents: 5_000,
          sendCurrency: 'USD',
          beneficiaryId: savedEcData.beneficiary.id,
        }),
      },
    });
    expect(simRes.body.result?.['isError']).toBe(false);
    expect(JSON.parse(getFirstContentText(simRes.body))).toMatchObject({
      allowed: true,
      policyCode: 'ALLOW',
      kycStatus: 'not_started',
      kycRequired: false,
      balanceSufficient: true,
      corridor: 'US-EC',
    });

    const prepRes = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute',
      arguments: {
        tool: 'wallet.prepare_remittance',
        argsJson: JSON.stringify({
          recipientName: 'Carmen Cordero',
          bankName: 'MoneyGram Access',
          sendAmountCents: 5_000,
          beneficiaryId: savedEcData.beneficiary.id,
        }),
      },
    });
    expect(prepRes.body.result?.['isError']).toBe(false);
    expect(prepRes.body.result?.['_meta']).toEqual({
      ui: { resourceUri: 'ui://pasillo/approval-preview' },
    });
    const prepData = JSON.parse(getFirstContentText(prepRes.body)) as {
      elicitation: { mode: string; ceremony: string; url: string; intentId: string };
      whatsappCard: { title: string; actions: Array<{ url: string }> };
    };
    expect(prepData.elicitation).toMatchObject({
      mode: 'url',
      ceremony: 'webauthn_passkey',
    });
    expect(prepData.elicitation.url).toContain(`/approve/${prepData.elicitation.intentId}?token=`);
    expect(prepData.whatsappCard.actions[0]?.url).toBe(prepData.elicitation.url);

    const reqRes = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute',
      arguments: {
        tool: 'wallet.stage_payment_request',
        argsJson: JSON.stringify({ amountCents: 1_500, payerName: 'Diego', memo: 'Cena' }),
      },
    });
    expect(reqRes.body.result?.['isError']).toBe(false);
    const reqData = JSON.parse(getFirstContentText(reqRes.body)) as {
      requestId: string;
      payUrl: string;
      elicitation: { mode: string; ceremony: string };
    };
    expect(reqData.payUrl).toContain(`/pay/${reqData.requestId}`);
    expect(reqData.elicitation.mode).toBe('url');

    const settlement = await store.saveRemittanceSettlement({
      workspaceId: DEMO_WORKSPACE_ID,
      customerId: DEMO_USER_ID,
      quoteId: 'q_receipt_1',
      beneficiaryId: savedEcData.beneficiary.id,
      corridor: 'US-EC',
      sendCurrency: 'USD',
      receiveCurrency: 'USD',
      sendAmountCents: 5_000,
      feeCents: 25,
      receiveAmountCents: 4_975,
      idempotencyKey: 'idem_receipt_1',
      status: 'paid',
      referenceCode: 'PAS-REC001',
    });

    const receiptRes = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute_read',
      arguments: {
        tool: 'wallet.get_receipt',
        argsJson: JSON.stringify({ receiptId: settlement.referenceCode }),
      },
    });
    expect(receiptRes.body.result?.['isError']).toBe(false);
    expect(receiptRes.body.result?.['_meta']).toEqual({
      ui: { resourceUri: 'ui://pasillo/receipt' },
    });
    const receiptData = JSON.parse(getFirstContentText(receiptRes.body)) as {
      found: boolean;
      receipt: { referenceCode: string; referralCode: string; pngUrl: string; svgUrl: string };
      uiSpec: { blocks: Array<{ type: string }> };
    };
    expect(receiptData.found).toBe(true);
    expect(receiptData.receipt.referenceCode).toBe('PAS-REC001');
    expect(receiptData.receipt.referralCode).toMatch(/^FLX-/);
    expect(receiptData.receipt.pngUrl).toBe('/v1/receipts/PAS-REC001.png');
    expect(receiptData.receipt.svgUrl).toBe('/v1/receipts/PAS-REC001.svg');
    expect(receiptData.uiSpec.blocks[0]?.type).toBe('ReceiptCard');

    const refSummary = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute_read',
      arguments: { tool: 'wallet.get_referral_summary' },
    });
    expect(JSON.parse(getFirstContentText(refSummary.body))).toMatchObject({
      customerId: DEMO_USER_ID,
      referralCode: receiptData.receipt.referralCode,
    });

    const delStage = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute',
      arguments: {
        tool: 'wallet.stage_session_delegation',
        argsJson: JSON.stringify({
          delegateLabel: 'Weekly Family Remittances',
          maxPerTxCents: 1_000,
          maxDailyCents: 3_000,
          allowedActions: ['remittance'],
        }),
      },
    });
    expect(delStage.body.result?.['isError']).toBe(false);
    const delStageData = JSON.parse(getFirstContentText(delStage.body)) as {
      delegationId: string;
      delegation: { scopeKind: string };
    };
    expect(delStageData.delegation.scopeKind).toBe('remittance');
    const delId = delStageData.delegationId;

    const delList = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute_read',
      arguments: {
        tool: 'wallet.list_session_delegations',
        argsJson: JSON.stringify({ status: 'pending' }),
      },
    });
    expect(JSON.parse(getFirstContentText(delList.body)).count).toBe(1);

    const delRevoke = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute',
      arguments: {
        tool: 'wallet.revoke_session_delegation',
        argsJson: JSON.stringify({ delegationId: delId, reason: 'No longer needed' }),
      },
    });
    expect(delRevoke.body.result?.['isError']).toBe(false);
    expect(JSON.parse(getFirstContentText(delRevoke.body))).toMatchObject({
      revoked: true,
      delegationId: delId,
      status: 'revoked',
    });

    const delBen = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute',
      arguments: {
        tool: 'wallet.delete_beneficiary',
        argsJson: JSON.stringify({ beneficiaryId: savedMxId }),
      },
    });
    expect(JSON.parse(getFirstContentText(delBen.body))).toEqual({
      deleted: true,
      beneficiaryId: savedMxId,
    });
  });
});
