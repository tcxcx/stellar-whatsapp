import type { HarnessStore } from '@stellar-whatsapp/db';
import {
  extractOrCreateTraceContext,
  HARNESS_SIGNATURE_HEADER,
  type HarnessScope,
  KNOWN_TOOLSETS,
  type KnownToolset,
  verifyHmacPayload,
} from '@stellar-whatsapp/harness';
import {
  type PersonalWalletMemoryStore,
  runWithPostHogContext,
  type RustMemoryClient,
  type StellarRavenKnowledgeProvider,
  type ToolExecutorCapabilities,
  type TurnMemoryBackend,
} from '@stellar-whatsapp/intelligence';
import type { StellarNetwork } from '@stellar-whatsapp/wallet-stellar';
import { Hono } from 'hono';
import { defineHandler } from 'hono/handler';
import type { BlankSchema, Schema } from 'hono/types';
import { serviceRequestPayload } from '../service-auth';
import { parseLiveRpcFlag } from '../balances';
import type { WalletEventRooms } from '../wallet-events';
import { walletSession, walletEventStream } from './subscriptions';
import { hasCurrentMcpBinding, mcpAccess, verifyMcpGrant } from './grants';
import type { WorkerLoaderBinding } from './sandbox';
import {
  type CodeModeMcpServer,
  createCodeModeMcpServer,
  type JsonRpcRequest,
  MCP_PROTOCOL_VERSION,
  type McpCallerScope,
  type McpHttpBackend,
  type McpProviderConfig,
  type McpServiceFetcher,
  parseToolsetsParam,
} from './server';

export interface McpRouteEnv {
  readonly PASILLO_WHATSAPP_NUMBER?: string;
  readonly WALLET_EVENTS?: WalletEventRooms;
  readonly ENVIRONMENT?: string;
  readonly AUTH_SESSION_SECRET?: string;
  readonly HARNESS_HMAC_SECRET?: string;
  readonly CODE_LOADER?: WorkerLoaderBinding;
  readonly STELLAR_RAVEN_OAUTH_TOKEN?: string;
  readonly STELLAR_RAVEN_MCP_URL?: string;
  readonly STELLAR_SOROBAN_RPC_URL?: string;
  readonly STELLAR_HORIZON_URL?: string;
  readonly STELLAR_NETWORK?: string;
  readonly STELLAR_LIVE_RPC?: string;
  readonly ARC_RPC_URL?: string;
  readonly GOLDSKY_EDGE_API_KEY?: string;
  readonly APPROVAL_PUBLIC_URL?: string;
  readonly NEXT_PUBLIC_APP_URL?: string;
}

export interface MountMcpRoutesDeps {
  readonly resolveStore: (env?: McpRouteEnv) => Promise<HarnessStore> | HarnessStore;
  readonly authSecret?: string;
  readonly hmacSecret?: string;
  readonly memoryBackend?: TurnMemoryBackend;
  readonly personalWalletStore?: PersonalWalletMemoryStore;
  readonly rustMemoryClient?: RustMemoryClient;
  readonly resolveRustMemoryClient?: (env?: McpRouteEnv) => RustMemoryClient | null;
  readonly httpBackend?: McpHttpBackend;
  readonly fxService?: McpServiceFetcher;
  readonly providers?: McpProviderConfig;
  readonly capabilities?: ToolExecutorCapabilities;
  readonly resolveCapabilities?: (input: {
    readonly env?: McpRouteEnv;
    readonly store: HarnessStore;
    readonly workspaceId: string;
    readonly actorId: string;
    readonly scope: HarnessScope;
    readonly channel: string;
  }) => ToolExecutorCapabilities;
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
  readonly now?: () => Date;
  readonly posthog?: {
    readonly projectToken?: string;
    readonly host?: string;
    readonly environment?: string;
    readonly waitUntil?: (promise: Promise<unknown>) => void;
    readonly fetchImpl?: typeof fetch;
  };
}

export type CreateMcpAppOptions = Omit<MountMcpRoutesDeps, 'resolveStore'> & {
  readonly store: HarnessStore;
};

function parseReadOnlyFlag(raw: string | undefined): boolean {
  if (!raw) return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === 'true' || normalized === '1' || normalized === 'yes';
}

export function getMcpHealthPayload() {
  return {
    ok: true,
    service: 'stellar-whatsapp-mcp',
    channel: 'whatsapp',
    toolsets: KNOWN_TOOLSETS,
    protocolVersion: MCP_PROTOCOL_VERSION,
    toolCount: 4,
  } as const;
}

function resolveCallerStellarOverrides(env: McpRouteEnv | undefined) {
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

function mergeProvidersFromEnv(
  base: McpProviderConfig | undefined,
  env: McpRouteEnv | undefined
): McpProviderConfig | undefined {
  if (!base && !env) return undefined;
  const liveRpc = base?.liveRpc ?? parseLiveRpcFlag(env?.STELLAR_LIVE_RPC);
  return {
    approvalPublicUrl: base?.approvalPublicUrl ?? env?.APPROVAL_PUBLIC_URL,
    whatsappNumber: base?.whatsappNumber ?? env?.PASILLO_WHATSAPP_NUMBER?.trim(),
    publicAppUrl: base?.publicAppUrl ?? env?.NEXT_PUBLIC_APP_URL,
    arcRpcUrl: base?.arcRpcUrl ?? env?.ARC_RPC_URL,
    goldskyEdgeApiKey: base?.goldskyEdgeApiKey ?? env?.GOLDSKY_EDGE_API_KEY,
    ...(liveRpc !== undefined ? { liveRpc } : {}),
  };
}

export function mountMcpRoutes<
  E extends { Bindings?: McpRouteEnv; Variables?: object },
  S extends Schema = BlankSchema,
  BasePath extends string = '/',
>(app: Hono<E, S, BasePath>, deps: MountMcpRoutesDeps) {
  function buildServer(
    store: HarnessStore,
    env: McpRouteEnv | undefined,
    caller: McpCallerScope
  ): CodeModeMcpServer {
    const resolvedCapabilities = deps.resolveCapabilities
      ? deps.resolveCapabilities({
          env,
          store,
          workspaceId: caller.workspaceId,
          actorId: caller.actorId,
          scope: caller.scope,
          channel: caller.channel ?? 'mcp',
        })
      : deps.capabilities;
    return createCodeModeMcpServer({
      store,
      memoryBackend: deps.memoryBackend,
      personalWalletStore: deps.personalWalletStore,
      rustMemoryClient: deps.resolveRustMemoryClient?.(env) ?? deps.rustMemoryClient,
      httpBackend: deps.httpBackend,
      fxService: deps.fxService,
      providers: mergeProvidersFromEnv(deps.providers, env),
      capabilities: resolvedCapabilities,
      workerLoader: deps.workerLoader ?? env?.CODE_LOADER,
      onBackendCall: deps.onBackendCall,
      sandboxTimeoutMs: deps.sandboxTimeoutMs,
      stellarNetwork: deps.stellarNetwork,
      sorobanRpcUrl: deps.sorobanRpcUrl,
      horizonUrl: deps.horizonUrl,
      ravenProvider: deps.ravenProvider,
      ravenToken: deps.ravenToken,
      ravenEndpoint: deps.ravenEndpoint,
      fetchImpl: deps.fetchImpl,
      now: deps.now,
      posthog: deps.posthog,
    });
  }

  async function authenticateMcpCaller(input: {
    readonly store: HarnessStore;
    readonly request: Request;
    readonly headers: Headers;
    readonly rawBody: string;
    readonly queryReadOnly: boolean;
    readonly queryToolsets?: readonly KnownToolset[];
    readonly env?: McpRouteEnv;
  }): Promise<
    | { readonly ok: true; readonly caller: McpCallerScope; readonly traceparent: string }
    | {
        readonly ok: false;
        readonly status: 401 | 403;
        readonly reason: string;
        readonly wwwAuthenticate?: string;
      }
  > {
    const origin = new URL(input.request.url).origin;
    const wwwAuthenticate = `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`;
    const trace = extractOrCreateTraceContext(input.headers);
    const sessionId =
      input.headers.get('mcp-session-id') ?? input.headers.get('x-session-id') ?? undefined;
    const channel = 'mcp';
    const stellarOverrides = resolveCallerStellarOverrides(input.env);

    const bearerSecret = deps.authSecret?.trim() || input.env?.AUTH_SESSION_SECRET?.trim();
    const serviceSecret = deps.hmacSecret?.trim() || input.env?.HARNESS_HMAC_SECRET?.trim();
    const authorization = input.headers.get('authorization');
    const signature = input.headers.get(HARNESS_SIGNATURE_HEADER);
    const nowSeconds = Math.floor((deps.now?.().getTime() ?? Date.now()) / 1000);
    const unauthorized = (reason: string) =>
      ({ ok: false, status: 401, reason, wwwAuthenticate }) as const;
    const locale = input.headers.get('accept-language')?.split(/[,;]/, 1)[0]?.trim().slice(0, 24);
    const context = { sessionId, traceId: trace.traceId, channel, locale, ...stellarOverrides };
    if (authorization !== null && bearerSecret) {
      const bearer = await verifyMcpGrant(
        input.store,
        authorization,
        bearerSecret,
        nowSeconds,
        input.env
      );
      if (!bearer.ok) {
        if (bearer.status === 403)
          return { ok: false, status: 403, reason: 'Workspace access changed.' };
        return unauthorized(`Bearer authentication failed (${bearer.reason}).`);
      }
      const { claims } = bearer;
      const toolsets =
        input.queryToolsets?.filter((name) => !claims.toolsets || claims.toolsets.includes(name)) ??
        claims.toolsets;
      if (toolsets?.length === 0) {
        return {
          ok: false,
          status: 403,
          reason: 'Requested toolsets are outside bearer token scope.',
        };
      }
      return {
        ok: true,
        traceparent: trace.traceparent,
        caller: {
          ...context,
          grantId: bearer.jti,
          workspaceId: claims.workspaceId,
          actorId: claims.sub,
          expiresAt: claims.exp * 1000,
          scope: claims.scope,
          readOnly: claims.readOnly || input.queryReadOnly,
          toolsets,
        },
      };
    }
    if (authorization === null && signature && serviceSecret) {
      const verified = await verifyHmacPayload(
        serviceRequestPayload(input.request, input.rawBody),
        signature,
        serviceSecret,
        { nowSeconds }
      );
      if (!verified.ok)
        return unauthorized(`HMAC signature verification failed (${verified.reason}).`);
      const workspaceId = input.headers.get('x-workspace-id')?.trim();
      const actorId = input.headers.get('x-actor-id')?.trim();
      const scope = input.headers.get('x-harness-scope');
      if (!workspaceId || !actorId || (scope !== 'personal' && scope !== 'workspace')) {
        return unauthorized('Missing signed MCP principal.');
      }
      const access = await mcpAccess(input.store, { workspaceId, actorId, scope }, input.env);
      if (!access) return { ok: false, status: 403, reason: 'Workspace access denied.' };
      return {
        ok: true,
        traceparent: trace.traceparent,
        caller: {
          ...context,
          workspaceId,
          actorId: access.actorId,
          scope,
          readOnly: input.queryReadOnly || access.role === 'viewer',
          toolsets: input.queryToolsets,
        },
      };
    }
    return unauthorized('Missing or invalid MCP Bearer token or internal HMAC signature.');
  }

  app.get('/.well-known/oauth-protected-resource', (c) => {
    const origin = new URL(c.req.url).origin;
    return c.json({
      resource: `${origin}/mcp`,
      resource_name: 'Stellar WhatsApp MCP',
      scopes_supported: ['mcp:read', 'mcp:stage_write'],
      bearer_methods_supported: ['header'],
    });
  });

  app.use('/mcp', async (c, next) => {
    const env = c.env as McpRouteEnv | undefined;
    const origin = c.req.header('origin');
    if (
      origin &&
      origin !== new URL(c.req.url).origin &&
      origin !== env?.NEXT_PUBLIC_APP_URL?.replace(/\/$/, '')
    )
      return c.json({ error: 'Invalid MCP origin.' }, 403);
    const version = c.req.header('mcp-protocol-version');
    if (version && !['2025-03-26', '2025-06-18', MCP_PROTOCOL_VERSION].includes(version))
      return c.json({ error: 'Unsupported MCP protocol version.' }, 400);
    c.header('cache-control', 'private, no-store');
    await next();
  });

  app.on(['GET', 'DELETE'], '/mcp', async (c) => {
    const env = c.env as McpRouteEnv | undefined;
    const store = await deps.resolveStore(env);

    const accept = c.req.header('accept') ?? '';
    if (c.req.method === 'GET' && !accept.includes('text/event-stream')) {
      return c.json(
        {
          error: 'Streamable HTTP SSE requires Accept: text/event-stream.',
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
      store,
      request: c.req.raw,
      headers: c.req.raw.headers,
      rawBody: '',
      queryReadOnly: parseReadOnlyFlag(c.req.query('read_only')),
      queryToolsets: parsedToolsets.toolsets,
      env,
    });
    if (!auth.ok) {
      if (auth.wwwAuthenticate) {
        c.header('WWW-Authenticate', auth.wwwAuthenticate);
      }
      return c.json({ error: auth.reason }, auth.status);
    }

    const { caller, traceparent } = auth;
    if (!env?.WALLET_EVENTS) {
      c.header('allow', 'POST');
      return c.json({ error: 'Wallet event subscriptions are unavailable.' }, 405);
    }
    const connection = await walletSession(env.WALLET_EVENTS, store, caller);
    if (!connection) return c.json({ error: 'Missing or invalid wallet session.' }, 404);
    c.header('traceparent', traceparent);
    if (c.req.method === 'DELETE') return connection.close();
    return walletEventStream(await connection.stream(), c.req.raw.signal, async () => {
      if (!caller.grantId) return false;
      const seconds = Math.floor((deps.now?.().getTime() ?? Date.now()) / 1000);
      const grant = await store.getActiveMcpToken(caller.grantId, seconds);
      return Boolean(grant && (await hasCurrentMcpBinding(store, grant, env)));
    });
  });

  app.post('/mcp', async (c) => {
    const env = c.env as McpRouteEnv | undefined;
    const store = await deps.resolveStore(env);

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
      store,
      request: c.req.raw,
      headers: c.req.raw.headers,
      rawBody,
      queryReadOnly: parseReadOnlyFlag(c.req.query('read_only')),
      queryToolsets: parsedToolsets.toolsets,
      env,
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

    if (
      !body ||
      body.jsonrpc !== '2.0' ||
      typeof body.method !== 'string' ||
      (body.id !== undefined && typeof body.id !== 'string' && typeof body.id !== 'number') ||
      (body.params !== undefined &&
        (!body.params || typeof body.params !== 'object' || Array.isArray(body.params)))
    ) {
      return c.json(
        {
          jsonrpc: '2.0',
          id: body?.id ?? null,
          error: { code: -32600, message: 'Invalid Request: missing JSON-RPC method.' },
        },
        400
      );
    }

    const { traceparent } = auth;
    if (body.id === undefined && body.method.startsWith('notifications/')) return c.body(null, 202);
    if (body.id === undefined)
      return c.json(
        { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Request id required.' } },
        400
      );
    const initializing = body.method === 'initialize';
    const sessionId = initializing ? crypto.randomUUID() : c.req.header('mcp-session-id');
    const connection = await walletSession(env?.WALLET_EVENTS, store, {
      ...auth.caller,
      sessionId,
    });
    if (connection) {
      const response = await (initializing ? connection.open() : connection.validate());
      if (!response.ok)
        return c.json(
          { error: 'MCP session expired or unavailable.' },
          response.status === 429 ? 429 : 404
        );
      if (initializing) c.header('mcp-session-id', sessionId);
    } else if (!initializing && env?.WALLET_EVENTS && sessionId) {
      return c.json({ error: 'MCP session not found.' }, 404);
    }
    const caller: McpCallerScope = connection
      ? { ...auth.caller, sessionId, changeSubscription: connection.change }
      : auth.caller;
    const server = buildServer(store, env, caller);

    const response = await runWithPostHogContext(
      {
        distinctId: caller.actorId,
        sessionId: caller.sessionId,
        traceId: caller.traceId,
        workspaceId: caller.workspaceId,
        channel: caller.channel,
        ...deps.posthog,
      },
      () => server.handleJsonRpc(body, caller)
    );

    c.header('traceparent', traceparent);
    if (caller.traceId) {
      c.header('x-trace-id', caller.traceId);
    }
    return c.json(response, 200);
  });
}

export function createMcpApp({ store, ...options }: CreateMcpAppOptions) {
  const app = new Hono<{ Bindings: McpRouteEnv }>();

  app.get(
    '/health',
    defineHandler(() => getMcpHealthPayload())
  );

  mountMcpRoutes(app, { ...options, resolveStore: () => store });

  return app;
}
