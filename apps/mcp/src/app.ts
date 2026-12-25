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
  verifyMcpBearerToken,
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
import {
  type CatalogAudioTranscriber,
  type CatalogHttpBackend,
  type CatalogMediaDocumentParser,
  type CatalogProviderConfig,
  type CatalogServiceFetcher,
  KNOWN_TOOLSETS,
  type KnownToolset,
} from './catalog';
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
  readonly authSecret?: string;
  readonly requireAuth?: boolean;
  readonly hmacSecret?: string;
  readonly requireHmacOnInternal?: boolean;
  readonly defaultWorkspaceId?: string;
  readonly defaultActorId?: string;
  readonly memoryBackend?: TurnMemoryBackend;
  readonly personalWalletStore?: PersonalWalletMemoryStore;
  readonly rustMemoryClient?: RustMemoryClient;
  readonly httpBackend?: CatalogHttpBackend;
  readonly rampService?: CatalogServiceFetcher;
  readonly fxService?: CatalogServiceFetcher;
  readonly approvalService?: CatalogServiceFetcher;
  readonly transcribeAudio?: CatalogAudioTranscriber;
  readonly parseMediaDocument?: CatalogMediaDocumentParser;
  readonly providers?: CatalogProviderConfig;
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

export type CreateMcpAppOptions = McpAppOptions;

function parseReadOnlyFlag(raw: string | undefined): boolean {
  if (!raw) return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === 'true' || normalized === '1' || normalized === 'yes';
}

function parseScopeHeader(raw: string | undefined): HarnessScope {
  return raw?.trim().toLowerCase() === 'personal' ? 'personal' : 'workspace';
}

function settlementProgressPercent(status: string): number {
  switch (status.toLowerCase()) {
    case 'quoted':
      return 15;
    case 'awaiting_approval':
    case 'staged':
      return 30;
    case 'wallet_submitted':
      return 55;
    case 'fx_converted':
      return 70;
    case 'circle_mint_redeemed':
      return 85;
    case 'bank_payout_pending':
    case 'processing':
      return 90;
    case 'paid':
    case 'confirmed':
    case 'completed':
      return 100;
    default:
      return 50;
  }
}

export function createMcpApp(options: CreateMcpAppOptions = {}) {
  const store = options.store ?? createMemoryHarnessStore();
  let demoSeeded = Boolean(options.store);
  const resolvedAuthSecret = options.authSecret?.trim() || undefined;
  const resolvedHmacSecret = options.hmacSecret?.trim() || resolvedAuthSecret;
  const authRequired = options.requireAuth === true || Boolean(resolvedAuthSecret);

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
    rampService: options.rampService,
    fxService: options.fxService,
    approvalService: options.approvalService,
    transcribeAudio: options.transcribeAudio,
    parseMediaDocument: options.parseMediaDocument,
    providers: options.providers,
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

  async function authenticateMcpCaller(input: {
    readonly reqUrl: string;
    readonly headers: Headers;
    readonly rawBody: string;
    readonly queryReadOnly: boolean;
    readonly queryToolsets?: readonly KnownToolset[];
    readonly env?: McpAppEnv;
  }): Promise<
    | { readonly ok: true; readonly caller: McpCallerScope; readonly traceparent: string }
    | {
        readonly ok: false;
        readonly status: 401 | 403;
        readonly reason: string;
        readonly wwwAuthenticate?: string;
      }
  > {
    const origin = new URL(input.reqUrl).origin;
    const wwwAuthenticate = `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`;
    const trace = extractOrCreateTraceContext(input.headers);
    const sessionId =
      input.headers.get('mcp-session-id') ?? input.headers.get('x-session-id') ?? undefined;
    const channel = input.headers.get('x-channel') ?? 'mcp';
    const stellarOverrides = resolveCallerStellarOverrides(input.env);

    const authHeader = input.headers.get('authorization') ?? undefined;
    const hmacHeader = input.headers.get(HARNESS_SIGNATURE_HEADER) ?? undefined;

    if (authRequired) {
      if (authHeader && resolvedAuthSecret) {
        const bearer = await verifyMcpBearerToken(authHeader, resolvedAuthSecret);
        if (bearer.ok) {
          const claims = bearer.claims;
          const readOnly = claims.readOnly || input.queryReadOnly;
          let toolsets: readonly KnownToolset[] | undefined = claims.toolsets;
          if (input.queryToolsets && input.queryToolsets.length > 0) {
            if (claims.toolsets && claims.toolsets.length > 0) {
              const claimSet = new Set<KnownToolset>(claims.toolsets);
              const intersected = input.queryToolsets.filter((t) => claimSet.has(t));
              if (intersected.length === 0) {
                return {
                  ok: false,
                  status: 403,
                  reason: 'Requested toolsets are outside bearer token scope.',
                };
              }
              toolsets = intersected;
            } else {
              toolsets = input.queryToolsets;
            }
          }
          return {
            ok: true,
            traceparent: trace.traceparent,
            caller: {
              workspaceId: claims.workspaceId,
              actorId: claims.sub,
              scope: claims.scope,
              readOnly,
              toolsets,
              sessionId,
              traceId: trace.traceId,
              channel,
              ...stellarOverrides,
            },
          };
        }
        return {
          ok: false,
          status: 401,
          reason: `Bearer authentication failed (${bearer.reason}).`,
          wwwAuthenticate,
        };
      }

      if (hmacHeader && resolvedHmacSecret) {
        const verified = await verifyHmacPayload(input.rawBody, hmacHeader, resolvedHmacSecret);
        if (verified.ok) {
          return {
            ok: true,
            traceparent: trace.traceparent,
            caller: {
              workspaceId:
                input.headers.get('x-workspace-id') ??
                options.defaultWorkspaceId ??
                DEMO_WORKSPACE_ID,
              actorId: input.headers.get('x-actor-id') ?? options.defaultActorId ?? DEMO_USER_ID,
              scope: parseScopeHeader(input.headers.get('x-harness-scope') ?? undefined),
              readOnly: input.queryReadOnly,
              toolsets: input.queryToolsets,
              sessionId,
              traceId: trace.traceId,
              channel,
              ...stellarOverrides,
            },
          };
        }
        return {
          ok: false,
          status: 401,
          reason: `HMAC signature verification failed (${verified.reason}).`,
          wwwAuthenticate,
        };
      }

      return {
        ok: false,
        status: 401,
        reason: 'Missing or invalid MCP Bearer token or internal HMAC signature.',
        wwwAuthenticate,
      };
    }

    return {
      ok: true,
      traceparent: trace.traceparent,
      caller: {
        workspaceId:
          input.headers.get('x-workspace-id') ?? options.defaultWorkspaceId ?? DEMO_WORKSPACE_ID,
        actorId: input.headers.get('x-actor-id') ?? options.defaultActorId ?? DEMO_USER_ID,
        scope: parseScopeHeader(input.headers.get('x-harness-scope') ?? undefined),
        readOnly: input.queryReadOnly,
        toolsets: input.queryToolsets,
        sessionId,
        traceId: trace.traceId,
        channel,
        ...stellarOverrides,
      },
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

  app.get('/mcp', async (c) => {
    await ensureStoreReady();

    const accept = c.req.header('accept') ?? '';
    const streamParam = parseReadOnlyFlag(c.req.query('stream'));
    if (!accept.includes('text/event-stream') && !streamParam) {
      return c.json(
        {
          error: 'Streamable HTTP SSE requires Accept: text/event-stream or ?stream=true.',
        },
        406
      );
    }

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

    const auth = await authenticateMcpCaller({
      reqUrl: c.req.url,
      headers: c.req.raw.headers,
      rawBody: '',
      queryReadOnly: parseReadOnlyFlag(c.req.query('read_only')),
      queryToolsets: parsedToolsets.toolsets,
      env: c.env,
    });
    if (!auth.ok) {
      if (auth.wwwAuthenticate) {
        c.header('WWW-Authenticate', auth.wwwAuthenticate);
      }
      return c.json({ error: auth.reason }, auth.status);
    }

    const { caller, traceparent } = auth;
    const [settlements, fxConversions, inboundDeposits, triggeredAlerts] = await Promise.all([
      store.listRemittanceSettlements(caller.actorId, 20),
      store.listFxConversions(20),
      store.listInboundDeposits(caller.actorId, 10),
      store.listFxRateAlerts({ customerId: caller.actorId, status: 'triggered' }),
    ]);

    const notifications: Array<Record<string, unknown>> = [];

    for (const s of settlements) {
      if (s.workspaceId !== caller.workspaceId) continue;
      if (s.status === 'paid' || s.status === 'failed') continue;
      notifications.push({
        jsonrpc: '2.0',
        method: 'notifications/progress',
        params: {
          progressToken: s.settlementId,
          progress: settlementProgressPercent(s.status),
          total: 100,
          message: `Remittance ${s.referenceCode} (${s.corridor}) status: ${s.status}`,
        },
      });
    }

    for (const fx of fxConversions) {
      const p = fx.payload;
      const fxCustomer = typeof p['customerId'] === 'string' ? p['customerId'] : undefined;
      const fxWorkspace = typeof p['workspaceId'] === 'string' ? p['workspaceId'] : undefined;
      if (fxCustomer && fxCustomer !== caller.actorId) continue;
      if (fxWorkspace && fxWorkspace !== caller.workspaceId) continue;
      const status = typeof p['status'] === 'string' ? p['status'] : 'processing';
      if (status === 'completed' || status === 'settled' || status === 'failed') continue;
      notifications.push({
        jsonrpc: '2.0',
        method: 'notifications/progress',
        params: {
          progressToken: fx.conversionId,
          progress: settlementProgressPercent(status),
          total: 100,
          message: `FX conversion ${fx.conversionId} status: ${status}`,
        },
      });
    }

    for (const deposit of inboundDeposits) {
      if (deposit.workspaceId !== caller.workspaceId) continue;
      notifications.push({
        jsonrpc: '2.0',
        method: 'notifications/resources/updated',
        params: {
          uri: 'pasillo://wallet/balance',
          depositId: deposit.id,
          currency: deposit.currency,
          amountDisplayCents: deposit.amountDisplayCents,
          txHash: deposit.txHash,
        },
      });
    }

    for (const alert of triggeredAlerts) {
      if (alert.workspaceId !== caller.workspaceId) continue;
      notifications.push({
        jsonrpc: '2.0',
        method: 'notifications/resources/updated',
        params: {
          uri: 'pasillo://corridors',
          alertId: alert.id,
          pair: `${alert.baseCurrency}/${alert.quoteCurrency}`,
          direction: alert.direction,
          targetRateMicros: alert.targetRateMicros,
        },
      });
    }

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        if (notifications.length === 0) {
          controller.enqueue(encoder.encode(': connected\n\n'));
        } else {
          for (let i = 0; i < notifications.length; i += 1) {
            const payload = JSON.stringify(notifications[i]);
            controller.enqueue(
              encoder.encode(`id: ${i + 1}\nevent: message\ndata: ${payload}\n\n`)
            );
          }
        }
        controller.close();
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        traceparent,
        'x-trace-id': caller.traceId ?? '',
      },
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

    const rawBody = await c.req.text();
    const auth = await authenticateMcpCaller({
      reqUrl: c.req.url,
      headers: c.req.raw.headers,
      rawBody,
      queryReadOnly: parseReadOnlyFlag(c.req.query('read_only')),
      queryToolsets: parsedToolsets.toolsets,
      env: c.env,
    });
    if (!auth.ok) {
      if (auth.wwwAuthenticate) {
        c.header('WWW-Authenticate', auth.wwwAuthenticate);
      }
      return c.json({ error: auth.reason }, auth.status);
    }

    let body: JsonRpcRequest;
    try {
      body = JSON.parse(rawBody) as JsonRpcRequest;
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

    const { caller, traceparent } = auth;

    const response = await runWithPostHogContext(
      {
        distinctId: caller.actorId,
        sessionId: caller.sessionId,
        traceId: caller.traceId,
        workspaceId: caller.workspaceId,
        channel: caller.channel,
        ...options.posthog,
      },
      () => server.handleJsonRpc(body, caller)
    );

    c.header('traceparent', traceparent);
    if (caller.traceId) {
      c.header('x-trace-id', caller.traceId);
    }
    return c.json(response, 200);
  });

  async function verifyInternalRequest(
    rawBody: string,
    signatureHeader: string | undefined
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    if (!options.requireHmacOnInternal || !resolvedHmacSecret) {
      return { ok: true };
    }
    const verified = await verifyHmacPayload(rawBody, signatureHeader, resolvedHmacSecret);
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
