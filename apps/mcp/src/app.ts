import {
  createMemoryHarnessStore,
  DEMO_USER_ID,
  DEMO_WORKSPACE_ID,
  type HarnessStore,
} from '@stellar-whatsapp/db';
import {
  extractOrCreateTraceContext,
  HARNESS_SIGNATURE_HEADER,
  type HarnessScope,
  verifyHmacPayload,
} from '@stellar-whatsapp/harness';
import {
  type PersonalWalletMemoryStore,
  runWithPostHogContext,
  type RustMemoryClient,
  type TurnMemoryBackend,
} from '@stellar-whatsapp/intelligence';
import type { StellarRavenKnowledgeProvider } from '@stellar-whatsapp/stellar-raven';
import type { StellarNetwork } from '@stellar-whatsapp/wallet-stellar';
import { Hono } from 'hono';
import { defineHandler } from 'hono/handler';
import { type CatalogAudioTranscriber, type CatalogHttpBackend, KNOWN_TOOLSETS } from './catalog';
import type { BatchToolCallRequest, WorkerLoaderBinding } from './sandbox';
import {
  createCodeModeMcpServer,
  type JsonRpcRequest,
  MCP_PROTOCOL_VERSION,
  type McpCallerScope,
  parseToolsetsParam,
} from './server';

export interface McpAppEnv {
  readonly STELLAR_RAVEN_OAUTH_TOKEN?: string;
  readonly STELLAR_RAVEN_MCP_URL?: string;
  readonly STELLAR_SOROBAN_RPC_URL?: string;
  readonly STELLAR_HORIZON_URL?: string;
  readonly STELLAR_NETWORK?: string;
}

export interface McpAppOptions {
  readonly store?: HarnessStore;
  readonly hmacSecret?: string;
  readonly requireHmacOnInternal?: boolean;
  readonly defaultWorkspaceId?: string;
  readonly defaultActorId?: string;
  readonly memoryBackend?: TurnMemoryBackend;
  readonly personalWalletStore?: PersonalWalletMemoryStore;
  readonly rustMemoryClient?: RustMemoryClient;
  readonly httpBackend?: CatalogHttpBackend;
  readonly transcribeAudio?: CatalogAudioTranscriber;
  readonly workerLoader?: WorkerLoaderBinding;
  readonly onBackendCall?: (toolName: string) => void;
  readonly sandboxTimeoutMs?: number;
  readonly stellarNetwork?: StellarNetwork;
  readonly sorobanRpcUrl?: string;
  readonly horizonUrl?: string;
  readonly ravenProvider?: StellarRavenKnowledgeProvider | null;
  readonly ravenToken?: string;
  readonly ravenEndpoint?: string;
  readonly fetchImpl?: typeof fetch;
  readonly posthog?: {
    readonly projectToken?: string;
    readonly host?: string;
    readonly environment?: string;
    readonly waitUntil?: (promise: Promise<unknown>) => void;
    readonly fetchImpl?: typeof fetch;
  };
}

function parseReadOnlyFlag(raw: string | undefined): boolean {
  if (!raw) return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === 'true' || normalized === '1' || normalized === 'yes';
}

function parseScopeHeader(raw: string | undefined): HarnessScope {
  return raw?.trim().toLowerCase() === 'personal' ? 'personal' : 'workspace';
}

export function createMcpApp(options: McpAppOptions = {}) {
  const store = options.store ?? createMemoryHarnessStore();
  let demoSeeded = Boolean(options.store);

  async function ensureStoreReady(): Promise<void> {
    if (!demoSeeded) {
      demoSeeded = true;
      await store.seedDemoWorkspace();
    }
  }

  const server = createCodeModeMcpServer({
    store,
    memoryBackend: options.memoryBackend,
    personalWalletStore: options.personalWalletStore,
    rustMemoryClient: options.rustMemoryClient,
    httpBackend: options.httpBackend,
    transcribeAudio: options.transcribeAudio,
    workerLoader: options.workerLoader,
    onBackendCall: options.onBackendCall,
    sandboxTimeoutMs: options.sandboxTimeoutMs,
    stellarNetwork: options.stellarNetwork,
    sorobanRpcUrl: options.sorobanRpcUrl,
    horizonUrl: options.horizonUrl,
    ravenProvider: options.ravenProvider,
    ravenToken: options.ravenToken,
    ravenEndpoint: options.ravenEndpoint,
    fetchImpl: options.fetchImpl,
    posthog: options.posthog,
  });

  const app = new Hono<{ Bindings: McpAppEnv }>();

  function resolveCallerStellarOverrides(env: McpAppEnv | undefined) {
    const ravenToken = env?.STELLAR_RAVEN_OAUTH_TOKEN?.trim() || undefined;
    const ravenEndpoint = env?.STELLAR_RAVEN_MCP_URL?.trim() || undefined;
    const sorobanRpcUrl = env?.STELLAR_SOROBAN_RPC_URL?.trim() || undefined;
    const horizonUrl = env?.STELLAR_HORIZON_URL?.trim() || undefined;
    const stellarNetwork: StellarNetwork | undefined =
      env?.STELLAR_NETWORK === 'stellar-mainnet'
        ? 'stellar-mainnet'
        : env?.STELLAR_NETWORK === 'stellar-testnet'
          ? 'stellar-testnet'
          : undefined;
    return {
      ...(ravenToken ? { ravenToken } : {}),
      ...(ravenEndpoint ? { ravenEndpoint } : {}),
      ...(sorobanRpcUrl ? { sorobanRpcUrl } : {}),
      ...(horizonUrl ? { horizonUrl } : {}),
      ...(stellarNetwork ? { stellarNetwork } : {}),
    };
  }

  app.get(
    '/health',
    defineHandler(() => ({
      ok: true,
      service: 'stellar-whatsapp-mcp',
      channel: 'whatsapp',
      toolsets: KNOWN_TOOLSETS,
      protocolVersion: MCP_PROTOCOL_VERSION,
      toolCount: 4,
    }))
  );

  app.get('/.well-known/oauth-protected-resource', (c) => {
    const origin = new URL(c.req.url).origin;
    return c.json({
      resource: `${origin}/mcp`,
      resource_name: 'Stellar WhatsApp MCP',
      scopes_supported: ['mcp:read', 'mcp:stage_write'],
      bearer_methods_supported: ['header'],
    });
  });

  app.post('/mcp', async (c) => {
    await ensureStoreReady();

    const parsedToolsets = parseToolsetsParam(c.req.query('toolsets'));
    if (!parsedToolsets.ok) {
      return c.json(
        {
          error: 'Unknown toolset(s) in query parameter.',
          unknownToolsets: parsedToolsets.unknownToolsets,
          allowedToolsets: parsedToolsets.allowedToolsets,
        },
        400
      );
    }

    const readOnly = parseReadOnlyFlag(c.req.query('read_only'));
    const trace = extractOrCreateTraceContext(c.req.raw.headers);
    const workspaceId =
      c.req.header('x-workspace-id') ?? options.defaultWorkspaceId ?? DEMO_WORKSPACE_ID;
    const actorId = c.req.header('x-actor-id') ?? options.defaultActorId ?? DEMO_USER_ID;
    const scope = parseScopeHeader(c.req.header('x-harness-scope'));
    const sessionId = c.req.header('mcp-session-id') ?? c.req.header('x-session-id') ?? undefined;
    const channel = c.req.header('x-channel') ?? 'mcp';

    let body: JsonRpcRequest;
    try {
      body = (await c.req.json()) as JsonRpcRequest;
    } catch {
      return c.json(
        {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Parse error: invalid JSON body.' },
        },
        400
      );
    }

    if (!body || typeof body.method !== 'string') {
      return c.json(
        {
          jsonrpc: '2.0',
          id: body?.id ?? null,
          error: { code: -32600, message: 'Invalid Request: missing JSON-RPC method.' },
        },
        400
      );
    }

    const caller: McpCallerScope = {
      workspaceId,
      actorId,
      scope,
      readOnly,
      toolsets: parsedToolsets.toolsets,
      sessionId,
      traceId: trace.traceId,
      channel,
      ...resolveCallerStellarOverrides(c.env),
    };

    const response = await runWithPostHogContext(
      {
        distinctId: actorId,
        sessionId,
        traceId: trace.traceId,
        workspaceId,
        channel,
        ...options.posthog,
      },
      () => server.handleJsonRpc(body, caller)
    );

    c.header('traceparent', trace.traceparent);
    c.header('x-trace-id', trace.traceId);
    return c.json(response, 200);
  });

  async function verifyInternalRequest(
    rawBody: string,
    signatureHeader: string | undefined
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    if (!options.requireHmacOnInternal || !options.hmacSecret) {
      return { ok: true };
    }
    const verified = await verifyHmacPayload(rawBody, signatureHeader, options.hmacSecret);
    if (!verified.ok) {
      return { ok: false, reason: verified.reason };
    }
    return { ok: true };
  }

  function callerFromInternalHeaders(
    headers: Headers,
    readOnly: boolean,
    env?: McpAppEnv
  ): McpCallerScope {
    const trace = extractOrCreateTraceContext(headers);
    return {
      workspaceId: headers.get('x-workspace-id') ?? options.defaultWorkspaceId ?? DEMO_WORKSPACE_ID,
      actorId: headers.get('x-actor-id') ?? options.defaultActorId ?? DEMO_USER_ID,
      scope: parseScopeHeader(headers.get('x-harness-scope') ?? undefined),
      readOnly,
      traceId: trace.traceId,
      sessionId: headers.get('x-session-id') ?? undefined,
      channel: headers.get('x-channel') ?? 'api',
      ...resolveCallerStellarOverrides(env),
    };
  }

  app.post('/internal/codemode/search', async (c) => {
    await ensureStoreReady();
    const rawBody = await c.req.text();
    const auth = await verifyInternalRequest(rawBody, c.req.header(HARNESS_SIGNATURE_HEADER));
    if (!auth.ok) {
      return c.json({ success: false, error: { code: 'UNAUTHORIZED', message: auth.reason } }, 401);
    }

    const body = JSON.parse(rawBody || '{}') as {
      query?: string;
      toolsets?: string[];
      limit?: number;
      includeTypes?: boolean;
      readOnly?: boolean;
    };
    const caller = callerFromInternalHeaders(c.req.raw.headers, Boolean(body.readOnly), c.env);
    const data = server.searchCatalog(
      {
        query: body.query ?? '',
        toolsets: body.toolsets,
        limit: body.limit,
        includeTypes: body.includeTypes,
      },
      caller
    );
    return c.json({ success: true, data });
  });

  app.post('/internal/codemode/execute', async (c) => {
    await ensureStoreReady();
    const rawBody = await c.req.text();
    const auth = await verifyInternalRequest(rawBody, c.req.header(HARNESS_SIGNATURE_HEADER));
    if (!auth.ok) {
      return c.json({ success: false, error: { code: 'UNAUTHORIZED', message: auth.reason } }, 401);
    }

    const body = JSON.parse(rawBody || '{}') as {
      tool?: string;
      args?: Record<string, unknown>;
      readOnly?: boolean;
    };
    if (!body.tool) {
      return c.json(
        { success: false, error: { code: 'INVALID_REQUEST', message: 'Missing tool name.' } },
        400
      );
    }
    const caller = callerFromInternalHeaders(c.req.raw.headers, Boolean(body.readOnly), c.env);
    try {
      const data = await server.executeDirectCatalogTool(
        body.tool,
        body.args ?? {},
        caller,
        Boolean(body.readOnly)
      );
      return c.json({ success: true, data });
    } catch (err) {
      return c.json(
        {
          success: false,
          error: {
            code: 'EXECUTION_ERROR',
            message: err instanceof Error ? err.message : String(err),
          },
        },
        400
      );
    }
  });

  app.post('/internal/codemode/execute-batch', async (c) => {
    await ensureStoreReady();
    const rawBody = await c.req.text();
    const auth = await verifyInternalRequest(rawBody, c.req.header(HARNESS_SIGNATURE_HEADER));
    if (!auth.ok) {
      return c.json({ success: false, error: { code: 'UNAUTHORIZED', message: auth.reason } }, 401);
    }

    const body = JSON.parse(rawBody || '{}') as {
      calls?: BatchToolCallRequest[];
      readOnly?: boolean;
    };
    const caller = callerFromInternalHeaders(c.req.raw.headers, Boolean(body.readOnly), c.env);
    const outcomes = await server.executeCatalogBatch(
      body.calls ?? [],
      caller,
      Boolean(body.readOnly)
    );
    return c.json({ success: true, data: { outcomes } });
  });

  return app;
}

export const app = createMcpApp();
