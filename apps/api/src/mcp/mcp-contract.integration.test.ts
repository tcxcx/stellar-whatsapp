import { createSignedMcpApp, testMcpToken } from '../testing/mcp-client';
import { describe, expect, test } from 'bun:test';
import {
  createD1HarnessStore,
  createMemoryHarnessStore,
  DEMO_USER_ID,
  DEMO_WORKSPACE_ID,
  ensureD1Schema,
} from '@stellar-whatsapp/db';
import {
  CANONICAL_TOOL_CATALOG,
  issueMcpBearerToken,
  isWriteOrStagingToolName,
  KNOWN_TOOLSETS,
  MAX_DECODED_STRING_BYTES,
} from '@stellar-whatsapp/harness';
import { MCP_APP_HTML_MIME_TYPE } from '@stellar-whatsapp/ui/mcp-app-html';
import { EVM_PINNED_CONTRACTS } from '@stellar-whatsapp/wallet-evm';
import { createSqliteBackedD1Shim } from '../../../../packages/db/src/d1-test-shim';
import { createApiApp } from '../app';
import { signServiceRequest } from '../service-auth';
import { MAX_STASH_RESPONSE_BYTES, sliceUtf8Chunk, stashGrantKey } from './resources-prompts';
import { createMcpApp } from './routes';
import {
  createCodeModeMcpServer,
  LOOP_STATE_TTL_MS,
  MAX_TOOL_RESPONSE_BYTES,
  type McpCallerScope,
  type McpToolDefinition,
} from './server';

async function mcpTestStore() {
  const store = createMemoryHarnessStore();
  await store.seedDemoWorkspace();
  return store;
}

interface JsonRpcResultEnvelope {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

function verificationBatch(count: number): string {
  return `return await Promise.all([${Array.from(
    { length: count },
    (_, i) => `harness.call('wallet.start_kyc',{locale:'lang${i}'})`
  ).join(',')}]);`;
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
  app: Pick<ReturnType<typeof createMcpApp>, 'request'>,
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

describe('apps/api/src/mcp Code Mode contract integration', () => {
  test('MCP will not start an untracked verification with only a provider key and workflow', async () => {
    let calls = 0;
    const partial = { diditApiKey: 'local-key', diditWorkflowId: 'local-workflow', liveRpc: false };
    const app = createSignedMcpApp({
      store: await mcpTestStore(),
      providers: partial,
      resolveCapabilities: () => ({}),
      fetchImpl: Object.assign(
        async () => {
          calls++;
          throw new Error('unexpected verification');
        },
        { preconnect: fetch.preconnect }
      ),
    });
    const result = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute',
      arguments: { tool: 'wallet.start_kyc', argsJson: JSON.stringify({ countryCode: 'EC' }) },
    });
    expect(calls).toBe(0);
    expect(result.body.result?.['isError']).toBe(true);
    expect(getFirstContentText(result.body)).toContain('PROVIDER_NOT_CONFIGURED');
  });

  test('enforces 4-tool budget, 33-tool canonical catalog, RFC 9728 metadata, strict schemas, and WhatsApp caller scoping', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const app = createSignedMcpApp({ store });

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

    expect(CANONICAL_TOOL_CATALOG.length).toBe(33);
    for (const catalogTool of CANONICAL_TOOL_CATALOG) {
      expect(catalogTool.tsSignature).not.toContain('unknown');
      assertStrictSchemaRecursive(catalogTool.inputSchema);
      if (catalogTool.readOnly) {
        expect(catalogTool.destructive).toBe(false);
        expect(isWriteOrStagingToolName(catalogTool.name)).toBe(false);
      }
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
    expect(roInstructions).toContain('whatsapp.get_summary');
    expect(roInstructions).not.toContain('whatsapp.list_threads');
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

    const emptyToolsetsQuery = await app.request('/mcp?toolsets=', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(emptyToolsetsQuery.status).toBe(400);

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
    expect(waPayload.tools.length).toBe(5);
    expect(waPayload.tools.every((t) => t.toolset === 'whatsapp')).toBe(true);
    expect(waPayload.tools.map((t) => t.name)).toEqual([
      'whatsapp.get_summary',
      'whatsapp.get_wallet',
      'whatsapp.stage_transfer',
      'whatsapp.stage_fx_convert',
      'whatsapp.stage_outbound',
    ]);
  });

  test('rejects unknown keys and oversized args with zero backend calls, blocks writes in execute_read, coalesces Promise.all batches, and stages HITL approvals', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    let backendFetchCount = 0;

    const app = createSignedMcpApp({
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

    const blockedFx = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute_read',
      arguments: {
        tool: 'whatsapp.stage_fx_convert',
        argsJson: JSON.stringify({ amountCents: 500, toCurrency: 'EUR' }),
      },
    });
    expect(blockedFx.body.result?.['isError']).toBe(true);
    expect(backendFetchCount).toBe(0);

    const batched = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute_read',
      arguments: {
        code: `
          const [summary, beneficiaries, balance] = await Promise.all([
            harness.call('whatsapp.get_summary', {}),
            harness.call('wallet.list_beneficiaries', {}),
            harness.call('wallet.get_fiat_balance', {}),
          ]);
          return {
            linkedWhatsAppCount: summary.linkedWhatsAppCount,
            itemCount: summary.itemCount,
            beneficiaryCount: beneficiaries.count,
            walletLinked: balance.walletLinked,
          };
        `,
      },
    });
    expect(batched.body.result?.['isError']).toBe(false);
    const batchedData = JSON.parse(getFirstContentText(batched.body) || '{}') as {
      result: {
        linkedWhatsAppCount: number;
        itemCount: number;
        beneficiaryCount: number;
        walletLinked: boolean;
      };
      batchInvocations: number;
    };
    expect(batchedData.batchInvocations).toBe(1);
    expect(batchedData.result).toEqual({
      linkedWhatsAppCount: 1,
      itemCount: 2,
      beneficiaryCount: 0,
      walletLinked: false,
    });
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
    expect(stagedTransfer.body.result?.['isError']).toBe(true);
    expect(getFirstContentText(stagedTransfer.body)).toContain('RECIPIENT_REQUIRED');

    const stagedFx = await rpc(app, '/mcp', 'tools/call', {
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
    expect(stagedFx.body.result?.['isError']).toBe(true);
    expect(getFirstContentText(stagedFx.body)).toContain('WALLET_NOT_LINKED');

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
    expect(stagedOutbound.body.result?.['isError']).toBe(true);
    expect(getFirstContentText(stagedOutbound.body)).toContain('PROVIDER_NOT_CONFIGURED');
  });

  test('rejects malformed direct and batched MCP calls before invoking a remote backend', async () => {
    const calls: string[] = [];
    const app = createSignedMcpApp({
      store: await mcpTestStore(),
      httpBackend: {
        async execute({ tool }) {
          calls.push(tool);
          return { count: 0 };
        },
      },
    });
    const tool = 'wallet.list_beneficiaries';
    const run = async (args: Record<string, unknown>) => {
      const { body } = await rpc(app, '/mcp?toolsets=wallet', 'tools/call', {
        name: 'execute_read',
        arguments: args,
      });
      return JSON.parse(getFirstContentText(body));
    };
    expect(await run({ tool, argsJson: '{"limit":"10"}' })).toMatchObject({
      error: { code: 'INVALID_ARGS' },
    });
    expect(await run({ tool, argsJson: { limit: 10 } })).toMatchObject({
      error: { code: 'INVALID_ARGS' },
    });
    expect(await run({ tool, code: 'return 1;' })).toMatchObject({
      error: { code: 'INVALID_ARGS' },
    });
    expect(await run({ code: `return await harness.call('${tool}', 1);` })).toMatchObject({
      error: { code: 'INVALID_ARGS' },
    });
    expect(
      await run({
        code: `return await Promise.all([harness.call('${tool}'), harness.call('${tool}', {limt:10})]);`,
      })
    ).toMatchObject({
      error: { code: 'UNKNOWN_KEY', message: expect.stringContaining('did you mean "limit"') },
    });
    expect(
      await run({
        code: `return await Promise.all([
          harness.call('${tool}', {query:'x'.repeat(65536)}),
          harness.call('${tool}', {query:'y'.repeat(65536)})
        ]);`,
      })
    ).toMatchObject({ error: { code: 'PAYLOAD_TOO_LARGE' } });
    expect(calls).toEqual([]);
    expect(await run({ tool, argsJson: '{"limit":10}' })).toMatchObject({ count: 0 });
    expect(calls).toEqual([tool]);
  });

  test('INV-03: enforces empty toolsets: [] fail-closed across initialize, tools/list, search, describe, and execute', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    let backendCalls = 0;

    const server = createCodeModeMcpServer({
      store,
      onBackendCall: () => {
        backendCalls += 1;
      },
    });

    const emptyCaller: McpCallerScope = {
      workspaceId: DEMO_WORKSPACE_ID,
      actorId: DEMO_USER_ID,
      scope: 'workspace',
      readOnly: false,
      toolsets: [],
    };

    const init = await server.handleJsonRpc(
      { jsonrpc: '2.0', id: 1, method: 'initialize' },
      emptyCaller
    );
    expect(String((init.result as Record<string, unknown>)['instructions'])).toContain(
      'active toolsets: none'
    );

    const list = await server.handleJsonRpc(
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      emptyCaller
    );
    const listedTools = ((list.result as Record<string, unknown>)['tools'] ??
      []) as McpToolDefinition[];
    expect(listedTools.find((t) => t.name === 'execute')?.annotations.destructiveHint).toBe(false);

    const search = await server.handleJsonRpc(
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'search', arguments: { query: '*', limit: 30 } },
      },
      emptyCaller
    );
    const searchPayload = JSON.parse(getFirstContentText(search as JsonRpcResultEnvelope)) as {
      count: number;
      tools: unknown[];
    };
    expect(searchPayload.count).toBe(0);
    expect(searchPayload.tools).toEqual([]);

    const describeRes = await server.handleJsonRpc(
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'describe', arguments: { tool: 'whatsapp.get_summary' } },
      },
      emptyCaller
    );
    expect((describeRes.result as Record<string, unknown>)['isError']).toBe(true);
    expect(getFirstContentText(describeRes as JsonRpcResultEnvelope)).toContain('TOOL_NOT_FOUND');

    const execRes = await server.handleJsonRpc(
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'execute_read', arguments: { tool: 'session.self_test' } },
      },
      emptyCaller
    );
    expect((execRes.result as Record<string, unknown>)['isError']).toBe(true);
    expect(getFirstContentText(execRes as JsonRpcResultEnvelope)).toContain('TOOLSET_FORBIDDEN');
    expect(backendCalls).toBe(0);
  });

  test('three overlapping signed calls in a shared D1 session trip the repetition limit', async () => {
    const db = createSqliteBackedD1Shim();
    try {
      await ensureD1Schema(db.d1);
      const store = createD1HarnessStore(db.d1);
      await store.seedDemoWorkspace();
      const gate = Promise.withResolvers<void>();
      let snapshots = 0;
      // Hold separate reads at the storage boundary to reproduce overlapping D1 responses.
      const read = store.getMcpLoopState.bind(store);
      store.getMcpLoopState = async (key) => {
        const snapshot = await read(key);
        if (++snapshots === 3) gate.resolve();
        await gate.promise;
        return snapshot;
      };
      const request = () =>
        rpc(
          createSignedMcpApp({ store }),
          '/mcp',
          'tools/call',
          { name: 'execute_read', arguments: { tool: 'session.self_test' } },
          { 'mcp-session-id': 'overlapping' }
        );
      const replies = await Promise.all([request(), request(), request()]);
      expect(replies.filter(({ body }) => body.result?.['isError'] === false)).toHaveLength(2);
      expect(
        replies.filter(({ body }) => getFirstContentText(body).includes('LOOP_DETECTED'))
      ).toHaveLength(1);
      expect(getFirstContentText((await request()).body)).toContain('LOOP_DETECTED');
    } finally {
      db.close();
    }
  });

  test('INV-17: expires durable loop state after 15-min TTL, binds loop key to actorId, and trips LOOP_DETECTED inside JS loops', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();

    let currentMs = Date.parse('2026-12-26T10:00:00.000Z');
    const now = () => new Date(currentMs);

    const instanceA = createSignedMcpApp({ store, now });
    const instanceB = createSignedMcpApp({ store, now });
    const headers = { 'mcp-session-id': 'ttl-loop-sess' };

    const day1 = await rpc(
      instanceA,
      '/mcp',
      'tools/call',
      { name: 'execute_read', arguments: { tool: 'session.self_test' } },
      headers
    );
    expect(day1.body.result?.['isError']).toBe(false);

    currentMs += 60_000;
    const day1Second = await rpc(
      instanceB,
      '/mcp',
      'tools/call',
      { name: 'execute_read', arguments: { tool: 'session.self_test' } },
      headers
    );
    expect(day1Second.body.result?.['isError']).toBe(false);

    currentMs += LOOP_STATE_TTL_MS + 1_000;
    const afterTtl = await rpc(
      instanceA,
      '/mcp',
      'tools/call',
      { name: 'execute_read', arguments: { tool: 'session.self_test' } },
      headers
    );
    expect(afterTtl.body.result?.['isError']).toBe(false);

    currentMs += 10_000;
    const withinWindow2 = await rpc(
      instanceB,
      '/mcp',
      'tools/call',
      { name: 'execute_read', arguments: { tool: 'session.self_test' } },
      headers
    );
    expect(withinWindow2.body.result?.['isError']).toBe(false);

    currentMs += 10_000;
    const withinWindow3 = await rpc(
      instanceA,
      '/mcp',
      'tools/call',
      { name: 'execute_read', arguments: { tool: 'session.self_test' } },
      headers
    );
    expect(withinWindow3.body.result?.['isError']).toBe(true);
    expect(getFirstContentText(withinWindow3.body)).toContain('LOOP_DETECTED');

    await store.createWorkspace({
      id: DEMO_WORKSPACE_ID,
      name: 'Team',
      ownerUserId: 'usr_other_actor',
    });
    const otherActorRes = await rpc(
      instanceA,
      '/mcp',
      'tools/call',
      { name: 'execute_read', arguments: { tool: 'session.self_test' } },
      { 'mcp-session-id': 'ttl-loop-sess', 'x-actor-id': 'usr_other_actor' }
    );
    expect(otherActorRes.body.result?.['isError']).toBe(false);

    let innerBatchToolCalls = 0;
    const batchApp = createSignedMcpApp({
      store,
      now,
      onBackendCall: () => {
        innerBatchToolCalls += 1;
      },
    });
    const jsLoopRes = await rpc(
      batchApp,
      '/mcp',
      'tools/call',
      {
        name: 'execute_read',
        arguments: {
          code: `
            const results = [];
            for (let i = 0; i < 5; i += 1) {
              results.push(await harness.call('session.self_test', {}));
            }
            return results;
          `,
        },
      },
      { 'mcp-session-id': 'js-loop-sess' }
    );
    expect(jsLoopRes.body.result?.['isError']).toBe(true);
    expect(getFirstContentText(jsLoopRes.body)).toContain('LOOP_DETECTED');
    expect(innerBatchToolCalls).toBe(3);
  });

  test('INV-29: preserves UTF-8 codepoint boundaries, enforces <= 32 KB serialized chunk cap on quote-heavy JSON, and enforces per-actor stash isolation', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const app = createSignedMcpApp({ store });

    const emojiBytes = new TextEncoder().encode('💸abc');
    const clampedSlice = sliceUtf8Chunk(emojiBytes, 0, 2);
    expect(clampedSlice.chunk).toBe('💸');
    expect(clampedSlice.chunk).not.toContain('\uFFFD');
    expect(clampedSlice.nextOffset).toBe(4);

    const midOffsetSlice = sliceUtf8Chunk(emojiBytes, 1, 10);
    expect(midOffsetSlice.chunk).toBe('abc');
    expect(midOffsetSlice.chunk).not.toContain('\uFFFD');
    expect(midOffsetSlice.startOffset).toBe(4);
    expect(midOffsetSlice.nextOffset).toBeNull();

    const futureIso = new Date(Date.now() + 3_600_000).toISOString();
    const sessionId = await stashGrantKey({ scope: 'workspace' });
    const emojiStash = await store.saveMcpStash({
      sessionId,
      stashId: 'stash_emoji_inv29',
      workspaceId: DEMO_WORKSPACE_ID,
      actorId: DEMO_USER_ID,
      toolName: 'whatsapp.get_summary',
      payloadText: '💸abc',
      expiresAt: futureIso,
    });

    const emojiChunk1 = await rpc(app, '/mcp', 'resources/read', {
      uri: `pasillo://stash/${emojiStash.stashId}?offset=0&limit=2`,
    });
    const emojiText1 = (
      (emojiChunk1.body.result?.['contents'] ?? []) as Array<{ text: string }>
    )[0]!.text;
    const emojiParsed1 = JSON.parse(emojiText1) as {
      chunk: string;
      nextOffset: number | null;
      hasMore: boolean;
    };
    expect(emojiParsed1.chunk).toBe('💸');
    expect(emojiParsed1.chunk).not.toContain('\uFFFD');
    expect(emojiParsed1.nextOffset).toBe(4);

    const emojiChunk2 = await rpc(app, '/mcp', 'resources/read', {
      uri: `pasillo://stash/${emojiStash.stashId}?offset=1&limit=2`,
    });
    const emojiText2 = (
      (emojiChunk2.body.result?.['contents'] ?? []) as Array<{ text: string }>
    )[0]!.text;
    const emojiParsed2 = JSON.parse(emojiText2) as {
      chunk: string;
      offset: number;
      nextOffset: number | null;
    };
    expect(emojiParsed2.chunk).toBe('abc');
    expect(emojiParsed2.chunk).not.toContain('\uFFFD');
    expect(emojiParsed2.offset).toBe(4);
    expect(emojiParsed2.nextOffset).toBeNull();

    const quoteHeavyPayload = '"'.repeat(40_000);
    const quoteStash = await store.saveMcpStash({
      sessionId,
      stashId: 'stash_quotes_inv29',
      workspaceId: DEMO_WORKSPACE_ID,
      actorId: DEMO_USER_ID,
      toolName: 'whatsapp.get_summary',
      payloadText: quoteHeavyPayload,
      expiresAt: futureIso,
    });

    let reassembledQuotes = '';
    let rounds = 0;
    const readNextQuoteChunk = async (offset: number): Promise<void> => {
      if (rounds >= 20) return;
      rounds += 1;
      const chunkRes = await rpc(app, '/mcp', 'resources/read', {
        uri: `pasillo://stash/${quoteStash.stashId}?offset=${offset}&limit=30000`,
      });
      const contents = (chunkRes.body.result?.['contents'] ?? []) as Array<{ text: string }>;
      expect(contents).toHaveLength(1);
      const rawEnvelope = contents[0]!.text;
      expect(Buffer.byteLength(rawEnvelope, 'utf8')).toBeLessThanOrEqual(MAX_STASH_RESPONSE_BYTES);
      const parsed = JSON.parse(rawEnvelope) as {
        chunk: string;
        nextOffset: number | null;
        hasMore: boolean;
      };
      expect(parsed.chunk).not.toContain('\uFFFD');
      reassembledQuotes += parsed.chunk;
      if (!parsed.hasMore || parsed.nextOffset === null) return;
      await readNextQuoteChunk(parsed.nextOffset);
    };
    await readNextQuoteChunk(0);
    expect(rounds).toBeGreaterThanOrEqual(3);
    expect(reassembledQuotes).toBe(quoteHeavyPayload);

    await store.createWorkspace({
      id: DEMO_WORKSPACE_ID,
      name: 'Team',
      ownerUserId: 'usr_same_workspace_other_actor',
    });
    await store.createWorkspace({
      id: 'ws_other_tenant',
      name: 'Other team',
      ownerUserId: DEMO_USER_ID,
    });
    const crossActorRead = await rpc(
      app,
      '/mcp',
      'resources/read',
      { uri: `pasillo://stash/${emojiStash.stashId}` },
      { 'x-workspace-id': DEMO_WORKSPACE_ID, 'x-actor-id': 'usr_same_workspace_other_actor' }
    );
    expect(crossActorRead.body.error?.code).toBe(-32002);

    const crossWorkspaceRead = await rpc(
      app,
      '/mcp',
      'resources/read',
      { uri: `pasillo://stash/${emojiStash.stashId}` },
      { 'x-workspace-id': 'ws_other_tenant', 'x-actor-id': DEMO_USER_ID }
    );
    expect(crossWorkspaceRead.body.error?.code).toBe(-32002);
  });

  test('caps oversized tool responses at 32 KB, strips _internalMeta/_debug, stashes >32 KB outputs for exact reassembly, and pseudonymizes PostHog phone sessions', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const capturedTelemetry: Array<Record<string, unknown>> = [];
    const fullBlob = 'PASILLO_STASH_CHUNK_'.repeat(2_600);

    const app = createSignedMcpApp({
      store,
      httpBackend: {
        async execute({ tool }) {
          if (tool === 'whatsapp.get_summary') {
            return {
              _internalMeta: { secretTrace: 'drop-me' },
              _debug: { sql: 'SELECT *' },
              marker: 'exact-reassembly',
              blob: fullBlob,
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
    expect(cappedRes.body.result?.['isError']).toBe(false);
    const cappedText = getFirstContentText(cappedRes.body);
    expect(new TextEncoder().encode(cappedText).byteLength).toBeLessThanOrEqual(
      MAX_TOOL_RESPONSE_BYTES
    );
    expect(cappedText).not.toContain('_internalMeta');
    expect(cappedText).not.toContain('_debug');

    const envelope = JSON.parse(cappedText) as {
      stashed: boolean;
      truncated: boolean;
      stashId: string;
      resourceUri: string;
    };
    expect(envelope.stashed).toBe(true);
    expect(envelope.truncated).toBe(true);
    expect(envelope.resourceUri).toBe(`pasillo://stash/${envelope.stashId}`);

    let reassembled = '';
    let rounds = 0;
    const readNextBlobChunk = async (offset: number): Promise<void> => {
      if (rounds >= 20) return;
      rounds += 1;
      const chunkRes = await rpc(
        app,
        '/mcp',
        'resources/read',
        {
          uri: `${envelope.resourceUri}?offset=${offset}&limit=12000`,
        },
        { 'mcp-session-id': 'whatsapp:+15551234567' }
      );
      const contents = (chunkRes.body.result?.['contents'] ?? []) as Array<{ text: string }>;
      expect(contents).toHaveLength(1);
      const chunkPayload = JSON.parse(contents[0]!.text) as {
        chunk: string;
        nextOffset: number | null;
        hasMore: boolean;
      };
      reassembled += chunkPayload.chunk;
      if (!chunkPayload.hasMore || chunkPayload.nextOffset === null) return;
      await readNextBlobChunk(chunkPayload.nextOffset);
    };
    await readNextBlobChunk(0);
    expect(rounds).toBeGreaterThan(2);
    expect(JSON.parse(reassembled)).toEqual({ marker: 'exact-reassembly', blob: fullBlob });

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

  for (const [mode, blob] of [
    ['direct', 'ñ'.repeat(15_000)],
    ['snippet', '"\\'.repeat(4_000)],
  ] as const) {
    test(`the entire ${mode} MCP result fits 32 KB and private actions stay out of the D1 stash`, async () => {
      const db = createSqliteBackedD1Shim();
      try {
        await ensureD1Schema(db.d1);
        const store = createD1HarnessStore(db.d1);
        await store.seedDemoWorkspace();
        const privateUrl = 'https://verify.example/' + 'private'.repeat(500);
        const app = createSignedMcpApp({
          store,
          httpBackend: {
            async execute() {
              return {
                verificationUrl: privateUrl,
                help: { message: 'Continue at ' + privateUrl, related: [privateUrl] },
                blob,
                _meta: { ui: { resourceUri: 'ui://pasillo/approval-preview' } },
              };
            },
          },
        });
        const path = '/mcp?toolsets=wallet';
        const tool = 'wallet.start_kyc';
        const { body } = await rpc(app, path, 'tools/call', {
          name: 'execute',
          arguments:
            mode === 'direct' ? { tool } : { code: `return await harness.call('${tool}', {});` },
        });
        expect(body.result?.isError).toBe(false);
        expect(
          new TextEncoder().encode(JSON.stringify(body.result)).byteLength
        ).toBeLessThanOrEqual(MAX_TOOL_RESPONSE_BYTES);
        expect(body.result?.['_meta']).toMatchObject({
          ui: { resourceUri: 'ui://pasillo/app' },
          'pasillo.app/actions': [{ kind: 'verification', url: privateUrl }],
        });
        const text = getFirstContentText(body);
        expect(text).not.toContain('verify.example');
        expect(text).not.toContain('approval-preview');
        const envelope = JSON.parse(text);
        expect(envelope.stashed).toBe(true);
        const saved = await store.getMcpStash(envelope.stashId, DEMO_WORKSPACE_ID, {
          actorId: DEMO_USER_ID,
        });
        expect(saved?.payloadText).not.toContain('verify.example');
        expect(saved?.payloadText).not.toContain('approval-preview');
        const data = JSON.parse(saved!.payloadText);
        expect((mode === 'direct' ? data : data.result).blob).toBe(blob);
        const read = await rpc(app, path, 'resources/read', { uri: envelope.resourceUri });
        expect(read.body.error).toBeUndefined();
      } finally {
        db.close();
      }
    });
  }

  test('MCP reserves private action space before a batch and retains completed links on later failure', async () => {
    let calls = 0;
    const url = 'https://verify.example/' + 'x'.repeat(4000);
    const app = createSignedMcpApp({
      store: await mcpTestStore(),
      httpBackend: {
        async execute({ args }) {
          if (args['locale'] === 'fail')
            throw new Error('Failure ' + url + '1' + 'ñ'.repeat(20_000));
          return { verificationUrl: url + ++calls };
        },
      },
    });
    const run = async (code: string) => {
      const { body } = await rpc(app, '/mcp?toolsets=wallet', 'tools/call', {
        name: 'execute',
        arguments: { code },
      });
      expect(new TextEncoder().encode(JSON.stringify(body.result)).byteLength).toBeLessThanOrEqual(
        MAX_TOOL_RESPONSE_BYTES
      );
      expect(getFirstContentText(body)).not.toContain('verify.example');
      return body;
    };
    const overflow = await run(verificationBatch(9));
    expect(calls).toBe(0);
    expect(overflow.result?.isError).toBe(true);
    expect(getFirstContentText(overflow)).toContain('ACTION_LIMIT');
    const partial = await run(
      "await harness.call('wallet.start_kyc', {}); return await harness.call('wallet.start_kyc', {locael:'es'});"
    );
    expect(calls).toBe(1);
    expect(partial.result?.isError).toBe(true);
    expect(getFirstContentText(partial)).toContain('UNKNOWN_KEY');
    expect(partial.result?.['_meta']).toMatchObject({
      ui: { resourceUri: 'ui://pasillo/app' },
      'pasillo.app/actions': [{ kind: 'verification', url: url + 1 }],
    });
    const failed = await run(
      "await harness.call('wallet.start_kyc', {}); return await harness.call('wallet.start_kyc', {locale:'fail'});"
    );
    expect(failed.result?.isError).toBe(true);
    expect(JSON.parse(getFirstContentText(failed))).toMatchObject({
      error: { code: 'EXECUTION_ERROR' },
    });
    expect(failed.result?.['_meta']).toMatchObject({
      'pasillo.app/actions': [{ kind: 'verification', url: url + 2 }],
    });
    const accepted = await run(verificationBatch(6));
    expect(accepted.result?.isError).toBe(false);
    expect(accepted.result?.['_meta']).toMatchObject({
      'pasillo.app/actions': Array.from({ length: 6 }, (_, i) => ({ url: url + (i + 3) })),
    });
  });

  test('enforces Bearer token auth, production fail-closed auth, claim binding over forged headers, and disjoint toolset 403', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();

    const prodNoSecretApp = createMcpApp({ store });
    const prodUnauth = await prodNoSecretApp.request(
      'https://mcp.pasillo.example/mcp',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'tools/list' }),
      },
      { ENVIRONMENT: 'production' }
    );
    expect(prodUnauth.status).toBe(401);

    const secret = 'prod-mcp-auth-secret-2026';
    const app = createMcpApp({ store, authSecret: secret });

    const missing = await app.request('https://mcp.pasillo.example/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(missing.status).toBe(401);
    expect(missing.headers.get('www-authenticate')).toBe(
      'Bearer resource_metadata="https://mcp.pasillo.example/.well-known/oauth-protected-resource"'
    );

    const validToken = await testMcpToken(
      store,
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

  test('binds MCP service reads to a signed identity, scope, query and HTTP method', async () => {
    const hmacSecret = crypto.randomUUID();
    const app = createMcpApp({ store: await mcpTestStore(), hmacSecret });
    const path = 'http://localhost/mcp?read_only=true';
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const signed = await signServiceRequest(
      new Request(path, {
        method: 'POST',
        body,
        headers: {
          'x-workspace-id': DEMO_WORKSPACE_ID,
          'x-actor-id': DEMO_USER_ID,
          'x-harness-scope': 'personal',
        },
      }),
      hmacSecret
    );
    expect((await app.request(signed.clone())).status).toBe(200);
    const altered = new Headers(signed.headers);
    altered.set('x-actor-id', 'other_user');
    expect((await app.request(path, { method: 'POST', headers: altered, body })).status).toBe(401);
    expect(
      (await app.request('/mcp', { method: 'POST', headers: signed.headers, body })).status
    ).toBe(401);
    expect((await app.request(path, { method: 'DELETE', headers: signed.headers })).status).toBe(
      401
    );
  });
  test('advertises the MCP App on Code Mode tools and serves a sandbox with no cached personal balances', async () => {
    const app = createSignedMcpApp({ store: await mcpTestStore() });
    const list = await rpc(app, '/mcp', 'tools/list');
    expect(list.body.result?.tools).toMatchObject([
      { name: 'search' },
      { name: 'describe' },
      {
        name: 'execute_read',
        _meta: { ui: { resourceUri: 'ui://pasillo/app', visibility: ['model', 'app'] } },
      },
      {
        name: 'execute',
        _meta: { ui: { resourceUri: 'ui://pasillo/app', visibility: ['model'] } },
      },
    ]);
    const resource = await rpc(app, '/mcp', 'resources/read', { uri: 'ui://pasillo/app' });
    const { text } = (resource.body.result!.contents as { text: string }[])[0]!;
    expect(text).toContain('ui/initialize');
    expect(text).toContain('ui/notifications/tool-result');
    expect(text).toContain('notifications/resources/updated');
    expect(text).toContain('ui/resource-teardown');
    expect(text).not.toContain('setInterval');
    expect(text).not.toContain('fetch(');
    expect(text).not.toContain('walletLinked":true');
    expect(resource.headers.get('cache-control')).toContain('no-store');
    expect(
      (await rpc(app, '/mcp?toolsets=memory', 'resources/read', { uri: 'ui://pasillo/app' })).body
        .error
    ).toBeDefined();
  });

  test('limits MCP reads, prompts and stashes to the authenticated grants', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    let reads = 0;
    const app = createSignedMcpApp({
      store,
      onBackendCall: () => {
        reads++;
      },
    });
    const path = '/mcp?toolsets=memory';
    expect((await rpc(app, path, 'resources/list')).body.result?.['resources']).toEqual([]);
    expect((await rpc(app, path, 'prompts/list')).body.result?.['prompts']).toEqual([]);
    expect((await rpc(app, path, 'initialize')).body.result?.['instructions']).not.toContain(
      'wallet.'
    );
    expect(
      (await rpc(app, '/mcp?read_only=true', 'prompts/list')).body.result?.['prompts']
    ).toEqual([]);
    const prompts = await rpc(app, '/mcp?toolsets=wallet', 'prompts/list');
    expect(JSON.stringify(prompts.body)).not.toContain('convert_fx');
    expect(
      (await rpc(app, path, 'prompts/get', { name: 'complete_kyc' })).body.error
    ).toBeDefined();
    const stash = await store.saveMcpStash({
      workspaceId: DEMO_WORKSPACE_ID,
      actorId: DEMO_USER_ID,
      toolName: 'wallet.get_fiat_balance',
      payloadText: 'private wallet',
      expiresAt: new Date(Date.now() + 10000).toISOString(),
    });
    const legacy = await rpc(app, '/mcp', 'resources/read', {
      uri: 'pasillo://stash/' + stash.stashId,
    });
    expect(legacy.body.error?.code).toBe(-32002);
    for (const uri of [
      'pasillo://wallet/balance',
      'pasillo://wallet/insights',
      'ui://pasillo/approval-preview',
      'ui://pasillo/receipt',
      'pasillo://stash/' + stash.stashId,
    ]) {
      expect((await rpc(app, path, 'resources/read', { uri })).body.error).toBeDefined();
    }
    expect(reads).toBe(0);
    const directory = await rpc(app, '/mcp', 'resources/read', { uri: 'pasillo://corridors' });
    const [{ text }] = directory.body.result!['contents'] as [{ text: string }];
    const listed = JSON.parse(text) as {
      corridors: Array<Record<string, unknown>>;
      estimateTool: string;
    };
    expect(listed.estimateTool).toBe('wallet.quote_remittance');
    expect(listed.corridors.length).toBeGreaterThan(0);
    for (const entry of listed.corridors) {
      expect(entry.referenceOnly).toBe(true);
      expect(new Set(Object.keys(entry))).toEqual(
        new Set(['countryCode', 'countryName', 'receiveCurrency', 'referenceOnly'])
      );
    }
    expect(
      (
        await rpc(
          app,
          '/mcp',
          'resources/read',
          { uri: 'pasillo://treasury/policy' },
          { 'x-actor-id': 'outside' }
        )
      ).body.error
    ).toBeDefined();
    expect(
      (
        await rpc(app, '/mcp', 'resources/read', {
          uri: 'ui://pasillo/quote-card?corridor=US-MX&sendAmountCents=900&liveFxRate=99',
        })
      ).body.error
    ).toBeDefined();
    expect(
      (
        await rpc(app, '/mcp', 'resources/read', {
          uri: 'ui://pasillo/quote-card?corridor=US-ZZ&sendAmountCents=900',
        })
      ).body.error
    ).toBeDefined();
    expect(
      JSON.stringify(
        (await rpc(app, '/mcp', 'resources/read', { uri: 'ui://pasillo/quote-card' })).body
      )
    ).not.toContain('$100.00');
  });

  test('supports multilingual BM25 search, MCP resources/prompts for the 33-tool catalog, MCP App HTML rendering, _meta.ui.resourceUri, and Streamable HTTP SSE', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const app = createSignedMcpApp({ store });

    const init = await rpc(app, '/mcp', 'initialize');
    expect(init.body.result?.['capabilities']).toEqual({
      tools: { listChanged: false },
      resources: { subscribe: false, listChanged: false },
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
    expect(new Set(esAnchorNames.slice(0, 3))).toEqual(
      new Set([
        'wallet.start_moneygram_ramp',
        'wallet.discover_anchors',
        'wallet.stage_anchor_cashout',
      ])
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

    const quotedApp = createSignedMcpApp({
      store,
      resolveCapabilities: () => ({
        quoteRemittance: async ({ sendAmountCents, sendCurrency, destinationCountry }) => ({
          mode: 'estimate',
          executable: false,
          provider: 'moneygram_ramps',
          quoteId: 'quote-1',
          corridor: 'US-EC',
          destinationCountry,
          countryName: 'Ecuador',
          deliveryRail: 'cash_pickup',
          sendCurrency,
          receiveCurrency: 'USD',
          feeCurrency: 'USD',
          sendAmountCents,
          feeCents: 31,
          receiveAmountCents: sendAmountCents - 31,
          fxRate: '1',
          expiresAt: '2027-01-01T00:00:00Z',
        }),
      }),
    });
    const quoteCall = await rpc(quotedApp, '/mcp', 'tools/call', {
      name: 'execute_read',
      arguments: {
        tool: 'wallet.quote_remittance',
        argsJson: JSON.stringify({
          sendAmountCents: 10_000,
          sendCurrency: 'USD',
          receiveCountry: 'EC',
        }),
      },
    });
    expect(quoteCall.body.result?.['isError']).toBe(false);
    expect(quoteCall.body.result?.['_meta']).toEqual({
      ui: { resourceUri: 'ui://pasillo/quote-card' },
    });
    const quotePayload = JSON.parse(getFirstContentText(quoteCall.body)) as {
      uiSpec?: { blocks?: Array<{ type: string }> };
    };
    expect(quotePayload.uiSpec?.blocks?.[0]?.type).toBe('QuoteCard');

    const resList = await rpc(app, '/mcp', 'resources/list');
    const uris = ((resList.body.result?.['resources'] ?? []) as Array<{ uri: string }>).map(
      (r) => r.uri
    );
    expect(uris).toContain('pasillo://corridors');
    expect(uris).toContain('pasillo://wallet/balance');
    expect(uris).toContain('pasillo://wallet/insights');
    expect(uris).toContain('pasillo://beneficiaries');
    expect(uris).toContain('pasillo://treasury/policy');
    expect(uris).toContain('ui://pasillo/quote-card');
    expect(uris).toContain('ui://pasillo/receipt');
    expect(uris).toContain('ui://pasillo/transfer-tracker');
    expect(uris).toContain('ui://pasillo/approval-preview');
    expect(uris).toContain('ui://pasillo/wallet-insights');
    expect(uris).toContain('ui://pasillo/treasury-plan');

    const treasuryPolicyRead = await rpc(app, '/mcp', 'resources/read', {
      uri: 'pasillo://treasury/policy',
    });
    const treasuryPolicyContent = (
      (treasuryPolicyRead.body.result?.['contents'] ?? []) as Array<{
        mimeType: string;
        text: string;
      }>
    )[0]!;
    expect(treasuryPolicyContent.mimeType).toBe('application/json');
    expect(JSON.parse(treasuryPolicyContent.text)).toMatchObject({
      configured: false,
      policy: null,
    });

    const treasuryPlanHtmlRead = await rpc(app, '/mcp', 'resources/read', {
      uri: 'ui://pasillo/treasury-plan?locale=en',
    });
    const treasuryPlanHtml = (
      (treasuryPlanHtmlRead.body.result?.['contents'] ?? []) as Array<{
        mimeType: string;
        text: string;
      }>
    )[0]!;
    expect(treasuryPlanHtml.mimeType).toBe(MCP_APP_HTML_MIME_TYPE);
    expect(treasuryPlanHtml.text).toContain('<!DOCTYPE html>');
    expect(treasuryPlanHtml.text).toContain('Cross-Chain Treasury Status');

    const tplList = await rpc(app, '/mcp', 'resources/templates/list');
    const templates = (
      (tplList.body.result?.['resourceTemplates'] ?? []) as Array<{ uriTemplate: string }>
    ).map((t) => t.uriTemplate);
    expect(templates).toContain('pasillo://stash/{stashId}');
    expect(templates).toContain(
      'ui://pasillo/wallet-insights{?tzOffsetMinutes,focus,locale,strictUsd}'
    );

    const insightsJsonRead = await rpc(app, '/mcp', 'resources/read', {
      uri: 'pasillo://wallet/insights?focus=spending&locale=en',
    });
    const insightsJsonContent = (
      (insightsJsonRead.body.result?.['contents'] ?? []) as Array<{
        mimeType: string;
        text: string;
      }>
    )[0]!;
    expect(insightsJsonContent.mimeType).toBe('application/json');
    const parsedInsightsRes = JSON.parse(insightsJsonContent.text) as {
      focus: string;
      uiSpec: { blocks: Array<{ type: string }> };
    };
    expect(parsedInsightsRes.focus).toBe('spending');
    expect(parsedInsightsRes.uiSpec.blocks[0]?.type).toBe('WalletInsightsCard');

    const insightsHtmlRead = await rpc(app, '/mcp', 'resources/read', {
      uri: 'ui://pasillo/wallet-insights?tzOffsetMinutes=-300&focus=overview&locale=es',
    });
    const insightsHtml = (
      (insightsHtmlRead.body.result?.['contents'] ?? []) as Array<{
        mimeType: string;
        text: string;
      }>
    )[0]!;
    expect(insightsHtml.mimeType).toBe(MCP_APP_HTML_MIME_TYPE);
    expect(insightsHtml.text).toContain('<!DOCTYPE html>');
    expect(insightsHtml.text).toContain('data-block-type="WalletInsightsCard"');

    const insightsToolCall = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute_read',
      arguments: {
        tool: 'wallet.get_spending_and_savings',
        argsJson: JSON.stringify({ focus: 'overview', locale: 'en' }),
      },
    });
    expect(insightsToolCall.body.result?.['isError']).toBe(false);
    expect(insightsToolCall.body.result?.['_meta']).toEqual({
      ui: { resourceUri: 'ui://pasillo/wallet-insights' },
    });

    const corridorsRead = await rpc(app, '/mcp', 'resources/read', { uri: 'pasillo://corridors' });
    const corridorsContent = (
      (corridorsRead.body.result?.['contents'] ?? []) as Array<{
        mimeType: string;
        text: string;
      }>
    )[0]!;
    expect(corridorsContent.mimeType).toBe('application/json');
    expect(JSON.parse(corridorsContent.text).count).toBeGreaterThanOrEqual(11);

    const quoteHtmlRead = await rpc(quotedApp, '/mcp', 'resources/read', {
      uri: 'ui://pasillo/quote-card?sendAmountCents=15000&corridor=US-EC',
    });
    const quoteHtml = (
      (quoteHtmlRead.body.result?.['contents'] ?? []) as Array<{
        mimeType: string;
        text: string;
      }>
    )[0]!;
    expect(quoteHtml.mimeType).toBe(MCP_APP_HTML_MIME_TYPE);
    expect(quoteHtml.text).toContain('<!DOCTYPE html>');
    expect(quoteHtml.text).toContain('data-block-type="QuoteCard"');
    expect(quoteHtml.text).toContain('149.69');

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

    const catalogToolNames = new Set(CANONICAL_TOOL_CATALOG.map((tool) => tool.name));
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
    const promptResults = await Promise.all(
      samplePromptInvocations.map(async (sample) => ({
        sample,
        promptRes: await rpc(app, '/mcp', 'prompts/get', sample),
      }))
    );
    for (const { sample, promptRes } of promptResults) {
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
        expect(bodyText).toContain('wallet.quote_remittance');
        expect(bodyText).not.toContain('wallet.simulate_remittance');
      }
      if (sample.name === 'delegate_session_key') {
        expect(bodyText).toContain('wallet.list_session_delegations');
        expect(bodyText).not.toContain('wallet.get_spending_policy');
      }
    }

    expect(
      (await rpc(app, '/mcp', 'resources/subscribe', { uri: 'pasillo://wallet/balance' })).body
        .error
    ).toBeDefined();

    const sseRes = await app.request('/mcp', {
      method: 'GET',
      headers: {
        accept: 'text/event-stream',
        'x-workspace-id': DEMO_WORKSPACE_ID,
        'x-actor-id': DEMO_USER_ID,
      },
    });
    expect(sseRes.status).toBe(405);
    expect(sseRes.headers.get('allow')).toContain('POST');
  });

  test('executes live Stellar/Arc balances, Stellar Raven screening, fail-closed PROVIDER_NOT_CONFIGURED, beneficiaries, tray approvals, receipts, and session delegations via executeCanonicalTool', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();

    const stellarClassicG = 'GAAH4OT36RRCCAGKARGPN2HLHT2NOBVFHO4GUHA6CF7UKQ4MMV24WQ4N';
    const arcAddr = '0x1111111111111111111111111111111111111111';

    const app = createSignedMcpApp({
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
            method?: string;
            params?: Array<{ to?: string }>;
          };
          if (parsedBody.method === 'eth_chainId')
            return Response.json({ jsonrpc: '2.0', id: 1, result: '0x4cef52' });
          const to = parsedBody.params?.[0]?.to?.toLowerCase() ?? '';
          const arcTestnetEurcAddress =
            EVM_PINNED_CONTRACTS.networks['arc-testnet'].eurcAddress.toLowerCase();
          const amount = to === arcTestnetEurcAddress ? 21_250_000 : 0;
          const hexVal = `0x${amount.toString(16).padStart(64, '0')}`;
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
        { currency: 'EUR', availableCents: 0 },
      ],
    });

    const accountRows = [
      { account: 'primary', currency: 'USD', availableCents: 7_350 },
      { account: 'secondary', currency: 'EUR', availableCents: 2_125 },
    ];
    const balanceResource = await rpc(app, '/mcp', 'resources/read', {
      uri: 'pasillo://wallet/balance',
    });
    const [balanceItem] = balanceResource.body.result!['contents'] as [{ text: string }];
    expect(JSON.parse(balanceItem.text)).toMatchObject({
      accounts: accountRows,
      savingsBalanceCents: 0,
    });
    const balanceFor = async (primaryCurrency: string) =>
      rpc(app, '/mcp', 'tools/call', {
        name: 'execute_read',
        arguments: {
          tool: 'wallet.get_fiat_balance',
          argsJson: JSON.stringify({ primaryCurrency }),
        },
      });
    const euro = await balanceFor('EUR');
    expect(JSON.parse(getFirstContentText(euro.body))).toMatchObject({
      totalAvailableCents: 0,
      mainAccountAvailableCents: 0,
      accounts: accountRows,
    });
    const krona = await balanceFor('SEK');
    expect(krona.body.result?.['isError']).toBe(false);
    expect(JSON.parse(getFirstContentText(krona.body))).toMatchObject({
      primaryCurrency: 'SEK',
      totalAvailableCents: 0,
    });
    const unknown = await balanceFor('ZZZ');
    expect(unknown.body.result?.['isError']).toBe(true);
    expect(getFirstContentText(unknown.body)).toContain('INVALID_ARGS');

    const walletRead = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute_read',
      arguments: { tool: 'whatsapp.get_wallet' },
    });
    expect(walletRead.body.result?.['isError']).toBe(false);
    expect(JSON.parse(getFirstContentText(walletRead.body))).toMatchObject({
      available: true,
      wallet: { stellarAddress: stellarClassicG },
      balances: [
        { currency: 'USD', availableCents: 7_350 },
        { currency: 'EUR', availableCents: 0 },
      ],
      accounts: accountRows,
      unquotedCurrencies: [],
      totalDisplayUsdCents: 7_350,
    });
    expect(getFirstContentText(walletRead.body)).not.toContain(arcAddr);

    const screenRes = await rpc(app, '/mcp?read_only=true&toolsets=wallet', 'tools/call', {
      name: 'execute_read',
      arguments: {
        tool: 'wallet.screen_counterparty',
        argsJson: JSON.stringify({
          address: stellarClassicG,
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

    const unconfiguredFx = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute_read',
      arguments: {
        tool: 'wallet.quote_remittance',
        argsJson: JSON.stringify({
          sendAmountCents: 5_000,
          sendCurrency: 'USD',
          receiveCountry: 'MX',
        }),
      },
    });
    expect(unconfiguredFx.body.result?.['isError']).toBe(true);
    expect(getFirstContentText(unconfiguredFx.body)).toContain('PROVIDER_NOT_CONFIGURED');

    const unconfiguredKyc = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute',
      arguments: {
        tool: 'wallet.start_kyc',
        argsJson: JSON.stringify({ countryCode: 'EC' }),
      },
    });
    expect(unconfiguredKyc.body.result?.['isError']).toBe(true);
    expect(getFirstContentText(unconfiguredKyc.body)).toContain('PROVIDER_NOT_CONFIGURED');

    const anchorsRes = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute_read',
      arguments: {
        tool: 'wallet.discover_anchors',
        argsJson: JSON.stringify({ network: 'stellar-testnet' }),
      },
    });
    expect(anchorsRes.body.result?.['isError']).toBe(false);
    expect(JSON.parse(getFirstContentText(anchorsRes.body)).count).toBeGreaterThan(0);

    const anchorSession = await store.saveAnchorSession({
      customerId: DEMO_USER_ID,
      workspaceId: DEMO_WORKSPACE_ID,
      network: 'stellar-testnet',
      walletAddress: stellarClassicG,
      anchorDomain: 'extstellar.moneygram.com',
      kind: 'withdraw',
      assetCode: 'USDC',
      amountCents: 2500,
      externalTxId: 'mg_test_1',
      expiresAt: new Date(Date.now() + 300000).toISOString(),
    });
    await store.updateAnchorSessionStatus(anchorSession.id, {
      expectedRevision: 0,
      status: 'pending_user_transfer_start',
      settlement: {
        providerStatus: 'pending_user_transfer_start',
        counterparty: 'GCSESAP5ILVM6CWIEGK2SDOCQU7PHVFYYT7JNKRDAQNVQWKD5YEE5ZJ4',
      },
    });
    const connected = createSignedMcpApp({
      store,
      resolveCapabilities: () => ({
        createApprovalElicitation: async ({ approval }) => ({
          mode: 'url',
          ceremony: 'webauthn_passkey',
          intentId: approval.id,
          expiresAt: approval.expiresAt,
          url: 'https://approval.test/approve/' + approval.id,
        }),
      }),
    });
    const anchorCashoutRes = await rpc(connected, '/mcp', 'tools/call', {
      name: 'execute',
      arguments: {
        tool: 'wallet.stage_anchor_cashout',
        argsJson: JSON.stringify({
          anchorSessionId: anchorSession.id,
          amountCents: 2_500,
          currency: 'USD',
          destinationCity: 'Quito',
        }),
      },
    });
    expect(anchorCashoutRes.body.result?.['isError']).toBe(false);
    expect(JSON.parse(getFirstContentText(anchorCashoutRes.body))).toMatchObject({
      approval: { actionType: 'wallet.anchor_cashout', status: 'pending' },
      anchorSession: {
        anchorDomain: 'extstellar.moneygram.com',
        status: 'pending_user_transfer_start',
      },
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
    expect(getFirstContentText(badCedula.body)).toContain('INVALID_ECUADOR_DOCUMENT');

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
    expect(getFirstContentText(badClabe.body)).toContain('INVALID_MEXICAN_CLABE');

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
    expect(prepRes.body.result?.['isError']).toBe(true);
    expect(getFirstContentText(prepRes.body)).not.toContain('approval.test');
    const backed = await rpc(connected, '/mcp', 'tools/call', {
      name: 'execute',
      arguments: {
        tool: 'wallet.prepare_remittance',
        argsJson: JSON.stringify({
          recipientName: 'Carmen Cordero',
          bankName: 'MoneyGram Access',
          sendAmountCents: 1000,
          beneficiaryId: savedEcData.beneficiary.id,
        }),
      },
    });
    expect(backed.body.result?.['isError']).toBe(true);
    expect(getFirstContentText(backed.body)).not.toContain('approval.test');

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

    const pending = await store.stageApproval({
      workspaceId: DEMO_WORKSPACE_ID,
      createdByUserId: DEMO_USER_ID,
      actionType: 'wallet.passkey_remittance',
      summary: 'Private approval',
      amountCents: 5_000,
      currency: 'USD',
      payload: { token: 'private-only-token' },
      sourceChannel: 'mcp',
    });
    await store.createWorkspace({
      id: DEMO_WORKSPACE_ID,
      name: 'Team',
      ownerUserId: 'another_user',
    });
    for (const [tool, args] of [
      ['wallet.get_receipt', { receiptId: settlement.referenceCode }],
      ['wallet.get_transfer_status', { transferId: settlement.settlementId }],
      ['wallet.get_receipt', { approvalId: pending.id }],
      ['wallet.get_transfer_status', { approvalId: pending.id }],
      ['approvals.list_pending', {}],
    ] as const) {
      const other = await rpc(
        app,
        '/mcp',
        'tools/call',
        { name: 'execute_read', arguments: { tool, argsJson: JSON.stringify(args) } },
        { 'x-actor-id': 'another_user' }
      );
      expect(other.body.result?.['isError']).toBe(false);
      expect(JSON.parse(getFirstContentText(other.body))).toMatchObject(
        tool === 'approvals.list_pending' ? { total: 0 } : { found: false }
      );
    }
    for (const uri of [
      'ui://pasillo/receipt?referenceCode=' + settlement.referenceCode,
      'ui://pasillo/transfer-tracker?settlementId=' + settlement.settlementId,
      'ui://pasillo/approval-preview?approvalId=' + pending.id,
    ]) {
      const other = await rpc(
        app,
        '/mcp',
        'resources/read',
        { uri },
        { 'x-actor-id': 'another_user' }
      );
      expect(JSON.stringify(other.body)).not.toMatch(
        /Carmen Cordero|Private approval|Transfer PAS-REC001/
      );
    }
    const mine = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute_read',
      arguments: { tool: 'approvals.list_pending', argsJson: '{}' },
    });
    expect(getFirstContentText(mine.body)).toContain('Private approval');
    expect(getFirstContentText(mine.body)).not.toContain('private-only-token');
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
      receipt: { referenceCode: string; referralCode?: string; pngUrl: string; svgUrl: string };
      uiSpec: { blocks: Array<{ type: string }> };
    };
    expect(receiptData.found).toBe(true);
    expect(receiptData.receipt.referenceCode).toBe('PAS-REC001');
    expect(receiptData.receipt.referralCode).toBeUndefined();
    expect(await store.listReferralsByReferrer(DEMO_USER_ID)).toEqual([]);
    expect(receiptData.receipt.pngUrl).toBeUndefined();
    expect(receiptData.receipt.svgUrl).toBeUndefined();
    expect(JSON.stringify(receiptData)).not.toContain('/v1/receipts/');
    expect(receiptData.uiSpec.blocks[0]?.type).toBe('ReceiptCard');

    const statusRes = await rpc(app, '/mcp', 'tools/call', {
      name: 'execute_read',
      arguments: {
        tool: 'wallet.get_transfer_status',
        argsJson: JSON.stringify({ transferId: settlement.settlementId }),
      },
    });
    expect(statusRes.body.result?.['isError']).toBe(false);
    expect(statusRes.body.result?.['_meta']).toEqual({
      ui: { resourceUri: 'ui://pasillo/transfer-tracker' },
    });
    const statusData = JSON.parse(getFirstContentText(statusRes.body)) as {
      found: boolean;
      status: string;
      uiSpec: { blocks: Array<{ type: string }> };
    };
    expect(statusData.found).toBe(true);
    expect(statusData.status).toBe('paid');
    expect(statusData.uiSpec.blocks[0]?.type).toBe('TransferTimeline');

    const authSessionSecret = crypto.randomUUID();
    const walletApp = createApiApp({
      store,
      authSessionSecret,
      liveRpc: false,
      approvalPublicUrl: 'https://approve.pasillo.app',
      approvalRpId: 'approve.pasillo.app',
    });
    const { token } = await testMcpToken(
      store,
      {
        workspaceId: DEMO_WORKSPACE_ID,
        sub: DEMO_USER_ID,
        scope: 'personal',
        readOnly: false,
        toolsets: ['wallet'],
      },
      authSessionSecret
    );
    const walletCall = (params: Record<string, unknown>) =>
      rpc(walletApp, '/mcp', 'tools/call', params, { authorization: 'Bearer ' + token });
    const delStage = await walletCall({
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
    expect(JSON.parse(getFirstContentText(delStage.body))).toMatchObject({
      approval: { actionType: 'wallet.session_delegation', status: 'pending' },
      delegation: { scopeKind: 'remittance' },
    });
    const approvalId = JSON.parse(getFirstContentText(delStage.body)).approval.id;
    expect(getFirstContentText(delStage.body)).not.toMatch(
      /delegatePublicKey|approve\.pasillo\.app|payload|verificationUrl/
    );
    const approval = await store.getWalletApprovalForRequest(DEMO_USER_ID, approvalId);
    expect(approval).toMatchObject({ sessionKind: 'session_delegation', consumedAt: null });
    expect(delStage.body.result?.['_meta']).toMatchObject({
      'pasillo.app/actions': [
        {
          kind: 'passkey',
          approvalId,
          intentId: approval!.intentId,
          url: expect.stringContaining(
            'https://approve.pasillo.app/approve/' + approval!.intentId + '?token='
          ),
        },
      ],
    });
    const snippet = await walletCall({
      name: 'execute',
      arguments: {
        code: "const out=await harness.call('wallet.stage_session_delegation',{delegateLabel:'Family',maxPerTxCents:3000,maxDailyCents:6500});return {leak:JSON.stringify(out)};",
      },
    });
    expect(snippet.body.result?.['isError']).toBe(false);
    expect(getFirstContentText(snippet.body)).not.toMatch(
      /approve\.pasillo\.app|delegatePublicKey/
    );
    expect(snippet.body.result?.['_meta']).toMatchObject({
      'pasillo.app/actions': [{ kind: 'passkey' }],
    });

    const delList = await walletCall({
      name: 'execute_read',
      arguments: {
        tool: 'wallet.list_session_delegations',
        argsJson: JSON.stringify({ status: 'pending' }),
      },
    });
    expect(JSON.parse(getFirstContentText(delList.body)).count).toBe(2);
  });
});
