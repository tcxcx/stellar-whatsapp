import { createMemoryHarnessStore, DEMO_USER_ID, DEMO_WORKSPACE_ID } from '@stellar-whatsapp/db';
import { signServiceRequest } from '@stellar-whatsapp/harness/hmac';
import { buildTreasuryHmacMessage } from '../apps/api/src/treasury';

const secret = crypto.randomUUID();
const sessionSecret = crypto.randomUUID();
const identity = { 'x-workspace-id': DEMO_WORKSPACE_ID, 'x-actor-id': DEMO_USER_ID };

async function signed(path: string, body?: unknown) {
  const request = new Request('http://localhost' + path, {
    method: body ? 'POST' : 'GET',
    headers: { ...identity, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return signServiceRequest(request, secret);
}

async function mcpRequest(
  fetchFn: Parameters<SmokeProbe['run']>[0],
  url: string,
  init: RequestInit
) {
  const grant = await fetchFn(
    await signed('/v1/mcp/token', { scope: 'workspace', readOnly: false, ttlSeconds: 300 })
  );
  if (!grant.ok) throw new Error('MCP token issuance failed (' + grant.status + ')');
  const { token } = (await grant.json()) as { token: string };
  const headers = new Headers(init.headers);
  headers.set('authorization', 'Bearer ' + token);
  return new Request(url, { ...init, headers });
}

type ServiceId = 'api';

interface ServiceDescriptor {
  readonly id: ServiceId;
  readonly description: string;
  readonly createApp: () => Promise<{
    readonly fetch: (request: Request) => Response | Promise<Response>;
    readonly routes: ReadonlyArray<{ readonly method: string; readonly path: string }>;
  }>;
}

interface SmokeProbe {
  readonly name: string;
  readonly run: (
    fetchFn: (request: Request) => Response | Promise<Response>
  ) => Promise<{ readonly ok: boolean; readonly detail: string }>;
}

const SERVICES: Record<ServiceId, ServiceDescriptor> = {
  api: {
    id: 'api',
    description:
      'Unified Hono v5 Stellar WhatsApp Worker (API, MCP, FX, Ramp + MoneyGram, Merchant POS, and Passkey Approval)',
    async createApp() {
      const { createApiApp } = await import('../apps/api/src/app');
      const store = createMemoryHarnessStore();
      await store.seedDemoWorkspace();
      return createApiApp({
        store,
        modelConfig: { env: {} },
        hmacSecret: secret,
        authSessionSecret: sessionSecret,
        adapterConfig: { whatsappAppSecret: 'hono-agent-smoke-wa-secret' },
        liveRpc: false,
      });
    },
  },
};

const API_SMOKE_PROBES: readonly SmokeProbe[] = [
  {
    name: 'GET /health returns 200, unified sub-module health (fx, ramp, merchant, treasury), and security/trace headers',
    async run(fetchFn) {
      const res = await fetchFn(new Request('http://localhost/health'));
      const body = (await res.json()) as {
        ok?: boolean;
        service?: string;
        toolCount?: number;
        passkeyRequired?: boolean;
        fx?: { ok?: boolean; chainId?: number; providers?: string[] };
        ramp?: { ok?: boolean; sep24AnchorsEnabled?: boolean };
        merchant?: { ok?: boolean; service?: string };
        treasury?: { ok?: boolean; service?: string; rails?: string[] };
      };
      const traceparent = res.headers.get('traceparent');
      const xfo = res.headers.get('x-frame-options');
      const ok =
        res.status === 200 &&
        body.ok === true &&
        body.service === 'stellar-whatsapp-api' &&
        body.toolCount === 4 &&
        body.passkeyRequired === true &&
        body.fx?.ok === true &&
        body.ramp?.ok === true &&
        body.ramp?.sep24AnchorsEnabled === false &&
        body.merchant?.ok === true &&
        body.merchant?.service === 'stellar-whatsapp-merchant' &&
        body.treasury?.ok === true &&
        body.treasury?.service === 'stellar-whatsapp-treasury' &&
        Boolean(traceparent) &&
        xfo === 'DENY';
      return {
        ok,
        detail: `status=${res.status} service=${body.service ?? 'n/a'} toolCount=${body.toolCount ?? 'n/a'} treasury=${body.treasury?.service ?? 'n/a'} trace=${Boolean(traceparent)}`,
      };
    },
  },
  {
    name: 'GET /v1/ops/items returns seeded workspace items',
    async run(fetchFn) {
      const res = await fetchFn(await signed('/v1/ops/items'));
      const body = (await res.json()) as { ok?: boolean; count?: number };
      const ok = res.status === 200 && body.ok === true && (body.count ?? 0) >= 2;
      return { ok, detail: `status=${res.status} count=${body.count ?? 0}` };
    },
  },
  {
    name: 'GET /v1/approvals returns seeded Yellow Tray queue',
    async run(fetchFn) {
      const res = await fetchFn(await signed('/v1/approvals'));
      const body = (await res.json()) as { ok?: boolean; count?: number };
      const ok = res.status === 200 && body.ok === true && (body.count ?? 0) >= 1;
      return { ok, detail: `status=${res.status} pending=${body.count ?? 0}` };
    },
  },
  {
    name: 'POST /v1/chat fails closed with 503 PROVIDER_NOT_CONFIGURED when no AI key is configured',
    async run(fetchFn) {
      const res = await fetchFn(
        await signed('/v1/chat', { message: 'Summarize workspace ops items.' })
      );
      const body = (await res.json()) as {
        ok?: boolean;
        code?: string;
        provider?: string;
      };
      const ok =
        res.status === 503 &&
        body.ok === false &&
        body.code === 'PROVIDER_NOT_CONFIGURED' &&
        body.provider === 'AI_PROVIDER';
      return { ok, detail: `status=${res.status} code=${body.code ?? 'none'}` };
    },
  },
  {
    name: 'POST /internal/codemode/search rejects unsigned request with 401',
    async run(fetchFn) {
      const res = await fetchFn(
        new Request('http://localhost/internal/codemode/search', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ query: 'ops' }),
        })
      );
      return { ok: res.status === 401, detail: `status=${res.status}` };
    },
  },
  {
    name: 'POST /v1/channels/whatsapp/webhook rejects unsigned payload with 401',
    async run(fetchFn) {
      const res = await fetchFn(
        new Request('http://localhost/v1/channels/whatsapp/webhook', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ entry: [] }),
        })
      );
      return { ok: res.status === 401, detail: `status=${res.status}` };
    },
  },
  {
    name: 'POST /v1/channels/sms/webhook rejects unsupported non-WhatsApp channel',
    async run(fetchFn) {
      const res = await fetchFn(
        new Request('http://localhost/v1/channels/sms/webhook', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({}),
        })
      );
      const ok = res.status === 400 || res.status === 404;
      return { ok, detail: `status=${res.status}` };
    },
  },
  {
    name: 'GET /.well-known/oauth-protected-resource returns RFC 9728 metadata',
    async run(fetchFn) {
      const res = await fetchFn(
        new Request('http://localhost/.well-known/oauth-protected-resource')
      );
      const body = (await res.json()) as { resource?: string; scopes_supported?: string[] };
      const ok = res.status === 200 && Boolean(body.resource?.endsWith('/mcp'));
      return { ok, detail: `status=${res.status} resource=${body.resource ?? 'n/a'}` };
    },
  },
  {
    name: 'POST /mcp refuses anonymous tools/list',
    async run(fetchFn) {
      const res = await fetchFn(
        new Request('http://localhost/mcp', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', id: 1 }),
        })
      );
      return {
        ok:
          res.status === 401 && res.headers.get('www-authenticate')?.startsWith('Bearer') === true,
        detail: `unauthenticated=${res.status}`,
      };
    },
  },
  {
    name: 'POST /mcp initialize returns protocolVersion and instructions',
    async run(fetchFn) {
      const res = await fetchFn(
        await mcpRequest(fetchFn, 'http://localhost/mcp', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
        })
      );
      const body = (await res.json()) as {
        result?: { protocolVersion?: string; instructions?: string };
      };
      const ok =
        res.status === 200 &&
        Boolean(body.result?.protocolVersion) &&
        Boolean(body.result?.instructions);
      return {
        ok,
        detail: `status=${res.status} protocol=${body.result?.protocolVersion ?? 'n/a'}`,
      };
    },
  },
  {
    name: 'POST /mcp tools/list exposes exactly 4 Code Mode tools',
    async run(fetchFn) {
      const res = await fetchFn(
        await mcpRequest(fetchFn, 'http://localhost/mcp', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
        })
      );
      const body = (await res.json()) as { result?: { tools?: Array<{ name: string }> } };
      const names = (body.result?.tools ?? []).map((item) => item.name);
      const ok =
        res.status === 200 &&
        names.length === 4 &&
        names.join(',') === 'search,describe,execute_read,execute';
      return { ok, detail: `tools=[${names.join(', ')}]` };
    },
  },
  {
    name: 'POST /mcp?read_only=true tools/list hides execute',
    async run(fetchFn) {
      const res = await fetchFn(
        await mcpRequest(fetchFn, 'http://localhost/mcp?read_only=true', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' }),
        })
      );
      const body = (await res.json()) as { result?: { tools?: Array<{ name: string }> } };
      const names = (body.result?.tools ?? []).map((item) => item.name);
      const ok = res.status === 200 && names.length === 3 && !names.includes('execute');
      return { ok, detail: `tools=[${names.join(', ')}]` };
    },
  },
  {
    name: 'POST /mcp?toolsets=bogus rejects unknown toolset with 400',
    async run(fetchFn) {
      const res = await fetchFn(
        await mcpRequest(fetchFn, 'http://localhost/mcp?toolsets=bogus', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list' }),
        })
      );
      return { ok: res.status === 400, detail: `status=${res.status}` };
    },
  },
  {
    name: 'POST /mcp tools/call execute_read runs whatsapp.get_summary',
    async run(fetchFn) {
      const res = await fetchFn(
        await mcpRequest(fetchFn, 'http://localhost/mcp', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 5,
            method: 'tools/call',
            params: { name: 'execute_read', arguments: { tool: 'whatsapp.get_summary' } },
          }),
        })
      );
      const body = (await res.json()) as { result?: { isError?: boolean } };
      const ok = res.status === 200 && body.result?.isError === false;
      return { ok, detail: `status=${res.status} isError=${String(body.result?.isError)}` };
    },
  },
  {
    name: 'POST /mcp tools/call execute_read blocks write tool whatsapp.stage_transfer',
    async run(fetchFn) {
      const res = await fetchFn(
        await mcpRequest(fetchFn, 'http://localhost/mcp', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 6,
            method: 'tools/call',
            params: {
              name: 'execute_read',
              arguments: {
                tool: 'whatsapp.stage_transfer',
                argsJson: JSON.stringify({ counterparty: 'Test', amountCents: 100 }),
              },
            },
          }),
        })
      );
      const body = (await res.json()) as { result?: { isError?: boolean } };
      const ok = res.status === 200 && body.result?.isError === true;
      return { ok, detail: `status=${res.status} isError=${String(body.result?.isError)}` };
    },
  },
  {
    name: 'GET /v1/fx/pairs returns canonical Arc Testnet pair registry',
    async run(fetchFn) {
      const res = await fetchFn(new Request('http://localhost/v1/fx/pairs?chainId=5042002'));
      const body = (await res.json()) as {
        ok?: boolean;
        chainId?: number;
        pairs?: Array<{ id: string }>;
      };
      return {
        ok:
          res.status === 200 &&
          body.ok === true &&
          body.chainId === 5042002 &&
          (body.pairs?.length ?? 0) >= 10,
        detail: `status=${res.status} pairs=${body.pairs?.length ?? 0}`,
      };
    },
  },
  {
    name: 'POST /v1/fx/quote fails closed without unconfigured live FX providers',
    async run(fetchFn) {
      const res = await fetchFn(
        new Request('http://localhost/v1/fx/quote', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            fromAsset: 'USDC',
            toAsset: 'AUDF',
            fromAmount: '200.00',
            provider: 'arc-dex',
          }),
        })
      );
      const body = (await res.json()) as { ok?: boolean; code?: string };
      return {
        ok: res.status === 503 && body.ok === false && body.code === 'PROVIDER_UNAVAILABLE',
        detail: `status=${res.status} code=${body.code ?? 'none'}`,
      };
    },
  },
  {
    name: 'GET /v1/corridors excludes unconfigured remittance providers',
    async run(fetchFn) {
      const res = await fetchFn(new Request('http://localhost/v1/corridors'));
      const body = (await res.json()) as { ok?: boolean; count?: number };
      return {
        ok: res.status === 200 && body.ok === true && body.count === 0,
        detail: `status=${res.status} count=${body.count ?? 0}`,
      };
    },
  },
  {
    name: 'GET /v1/ramp/anchors returns verified Stellar & MoneyGram SEP-24 anchors',
    async run(fetchFn) {
      const res = await fetchFn(new Request('http://localhost/v1/ramp/anchors'));
      const body = (await res.json()) as {
        ok?: boolean;
        anchors?: Array<{ domain: string }>;
      };
      const domains = (body.anchors ?? []).map((entry) => entry.domain);
      const ok =
        res.status === 200 &&
        body.ok === true &&
        domains.includes('extmgxanchor.moneygram.com') &&
        domains.includes('mgxanchor.moneygram.com');
      return { ok, detail: `status=${res.status} anchors=${domains.join(',')}` };
    },
  },
  {
    name: 'POST /v1/ramp/quote refuses unconfigured payout providers',
    async run(fetchFn) {
      const res = await fetchFn(
        await signed('/v1/ramp/quote', {
          sendAmountCents: 20_000,
          sendCurrency: 'USD',
          destinationCountry: 'EC',
        })
      );
      const body = (await res.json()) as { code?: string; quote?: unknown };
      return {
        ok: res.status === 503 && body.code === 'PROVIDER_NOT_CONFIGURED' && !body.quote,
        detail: `status=${res.status} code=${body.code}`,
      };
    },
  },
  {
    name: 'POST /v1/merchant/charges enforces HMAC auth, + GET qr.svg + GET /pay/m/:id serve Deuna POS QR and non-framed checkout HTML',
    async run(fetchFn) {
      const { signHmacPayload } = await import('@stellar-whatsapp/harness');
      const payload = JSON.stringify({
        mode: 'dynamic_qr',
        amountCents: 1_500,
        currency: 'USD',
        concept: 'Almuerzo ejecutivo',
        branchId: 'quito-centro',
        registerId: 'caja-01',
        merchantCustomerId: 'cust_smoke_merchant',
        workspaceId: 'ws_merchant_smoke',
        network: 'stellar-testnet',
        destinationAddress: 'GAAH4OT36RRCCAGKARGPN2HLHT2NOBVFHO4GUHA6CF7UKQ4MMV24WQ4N',
      });
      const unauthRes = await fetchFn(
        new Request('http://localhost/v1/merchant/charges', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: payload,
        })
      );
      if (unauthRes.status !== 401) {
        return { ok: false, detail: `expected 401 unsigned, got ${unauthRes.status}` };
      }

      const signed = await signHmacPayload('POST\n/v1/merchant/charges\n' + payload, secret);
      const createRes = await fetchFn(
        new Request('http://localhost/v1/merchant/charges', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-harness-signature': signed.header,
          },
          body: payload,
        })
      );
      const created = (await createRes.json()) as {
        ok?: boolean;
        charge?: { id?: string };
      };
      const chargeId = created.charge?.id ?? '';
      if (createRes.status !== 201 || !created.ok || !chargeId) {
        return { ok: false, detail: `createStatus=${createRes.status} id=${chargeId}` };
      }

      const qrRes = await fetchFn(
        new Request(`http://localhost/v1/merchant/charges/${chargeId}/qr.svg`)
      );
      const qrType = qrRes.headers.get('content-type') ?? '';
      const qrCache = qrRes.headers.get('cache-control') ?? '';
      const qrText = await qrRes.text();

      const pageRes = await fetchFn(new Request(`http://localhost/pay/m/${chargeId}`));
      const pageXfo = pageRes.headers.get('x-frame-options') ?? '';
      const pageCsp = pageRes.headers.get('content-security-policy') ?? '';

      const ok =
        qrRes.status === 200 &&
        qrType.includes('image/svg+xml') &&
        qrCache === 'no-store' &&
        qrText.includes('<svg') &&
        pageRes.status === 200 &&
        pageXfo === 'DENY' &&
        pageCsp.includes("frame-ancestors 'none'");
      return {
        ok,
        detail: `charge=${chargeId} qr=${qrRes.status}:${qrType} page=${pageRes.status} xfo=${pageXfo}`,
      };
    },
  },
  {
    name: 'GET /approve/:intentId enforces non-framed security headers (DENY + frame-ancestors none)',
    async run(fetchFn) {
      const res = await fetchFn(new Request('http://localhost/approve/probe-intent'));
      const xfo = res.headers.get('x-frame-options') ?? '';
      const csp = res.headers.get('content-security-policy') ?? '';
      const robots = res.headers.get('x-robots-tag') ?? '';
      const ok =
        res.status === 404 &&
        xfo === 'DENY' &&
        csp.includes("frame-ancestors 'none'") &&
        robots.includes('noindex');
      return {
        ok,
        detail: `status=${res.status} xfo=${xfo} robots=${robots}`,
      };
    },
  },
  {
    name: 'GET /v1/wallet/insights enforces fail-closed auth and returns WalletInsightsCard uiSpec + whatsappCard when HMAC-signed',
    async run(fetchFn) {
      const unauthRes = await fetchFn(new Request('http://localhost/v1/wallet/insights'));
      if (unauthRes.status !== 401) {
        return { ok: false, detail: `expected 401 unsigned, got ${unauthRes.status}` };
      }

      const path = '/v1/wallet/insights?focus=overview&locale=en';
      const authedRes = await fetchFn(await signed(path));
      const body = (await authedRes.json()) as {
        ok?: boolean;
        uiSpec?: { blocks?: Array<{ type?: string }> };
        whatsappCard?: string;
      };
      const blockType = body.uiSpec?.blocks?.[0]?.type ?? 'missing';
      const ok =
        authedRes.status === 200 &&
        body.ok === true &&
        blockType === 'WalletInsightsCard' &&
        typeof body.whatsappCard === 'string' &&
        body.whatsappCard.length > 0;
      return {
        ok,
        detail: `unsigned=${unauthRes.status} authed=${authedRes.status} block=${blockType}`,
      };
    },
  },
  {
    name: 'GET /v1/treasury/policy rejects unsigned request with 401 and serves rail readiness when HMAC-signed',
    async run(fetchFn) {
      const { signHmacPayload } = await import('@stellar-whatsapp/harness');
      const unauthRes = await fetchFn(new Request('http://localhost/v1/treasury/policy'));
      if (unauthRes.status !== 401 && unauthRes.status !== 503) {
        return { ok: false, detail: `expected 401/503 unsigned, got ${unauthRes.status}` };
      }

      const signed = await signHmacPayload(
        buildTreasuryHmacMessage('GET', '/v1/treasury/policy', '', '', {
          actorId: DEMO_USER_ID,
          workspaceId: DEMO_WORKSPACE_ID,
        }),
        secret
      );
      const authedRes = await fetchFn(
        new Request('http://localhost/v1/treasury/policy', {
          headers: { ...identity, 'x-harness-signature': signed.header },
        })
      );
      const body = (await authedRes.json()) as {
        ok?: boolean;
        configured?: boolean;
        rails?: string[];
      };
      const ok =
        authedRes.status === 200 &&
        body.ok === true &&
        body.configured === false &&
        Array.isArray(body.rails) &&
        body.rails.join(',') === 'cctp,layerzero,axelar';
      return {
        ok,
        detail: `unsigned=${unauthRes.status} authed=${authedRes.status} rails=${(body.rails ?? []).join(',')}`,
      };
    },
  },
  {
    name: 'POST /mcp resources/read ui://pasillo/wallet-insights returns MCP App HTML with WalletInsightsCard',
    async run(fetchFn) {
      const res = await fetchFn(
        await mcpRequest(fetchFn, 'http://localhost/mcp', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 7,
            method: 'resources/read',
            params: { uri: 'ui://pasillo/wallet-insights?focus=overview&locale=en' },
          }),
        })
      );
      const body = (await res.json()) as {
        result?: {
          contents?: Array<{ mimeType?: string; text?: string }>;
        };
      };
      const content = body.result?.contents?.[0];
      const ok =
        res.status === 200 &&
        content?.mimeType === 'text/html;profile=mcp-app' &&
        Boolean(content.text?.includes('data-block-type="WalletInsightsCard"'));
      return {
        ok,
        detail: `status=${res.status} mimeType=${content?.mimeType ?? 'missing'}`,
      };
    },
  },
];

function resolveService(raw: string | undefined): ServiceDescriptor {
  if (raw === 'api') {
    return SERVICES.api;
  }
  console.error(`Unknown service "${raw ?? ''}". Available services: api`);
  process.exit(1);
}

function getUniqueRoutes(
  routes: ReadonlyArray<{ readonly method: string; readonly path: string }>
): Array<{ readonly method: string; readonly path: string }> {
  const seen = new Set<string>();
  const out: Array<{ readonly method: string; readonly path: string }> = [];
  for (const route of routes) {
    const method = route.method.toUpperCase();
    if (method === 'ALL') continue;
    const key = `${method} ${route.path}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push({ method, path: route.path });
    }
  }
  return out;
}

async function runSmokeSuite(service: ServiceDescriptor): Promise<boolean> {
  const app = await service.createApp();
  const probes = API_SMOKE_PROBES;

  console.log(`\nZero-server Hono smoke (${service.id} · ${probes.length} probes)\n`);
  const outcomes = await Promise.all(
    probes.map(async (probe) => {
      const start = Date.now();
      try {
        const result = await probe.run((req) => app.fetch(req));
        return { probe, ok: result.ok, detail: result.detail, elapsed: Date.now() - start };
      } catch (err) {
        return {
          probe,
          ok: false,
          detail: err instanceof Error ? err.message : String(err),
          elapsed: Date.now() - start,
        };
      }
    })
  );

  let passed = 0;
  for (const outcome of outcomes) {
    if (outcome.ok) passed += 1;
    console.log(`  [${outcome.ok ? 'PASS' : 'FAIL'}] ${outcome.probe.name} (${outcome.elapsed}ms)`);
    console.log(`         ${outcome.detail}`);
  }

  console.log(`\nSummary: ${passed}/${probes.length} probes passed.\n`);
  return passed === probes.length;
}

function printUsage(): void {
  console.log(`Zero-server Hono CLI runner

Usage:
  bun run hono:agent list
  bun run hono:agent routes api
  bun run hono:agent request api <path> [-X METHOD] [-d JSON_BODY] [-H "Key: Value"]
  bun run hono:agent smoke api
  bun run hono:agent verify api`);
}

async function main(): Promise<void> {
  const [command, target, ...rest] = process.argv.slice(2);
  if (!command || command === '--help' || command === '-h') {
    printUsage();
    return;
  }

  switch (command) {
    case 'list': {
      for (const service of Object.values(SERVICES)) {
        console.log(`${service.id.padEnd(6)} ${service.description}`);
      }
      return;
    }

    case 'routes': {
      const service = resolveService(target);
      const app = await service.createApp();
      const routes = getUniqueRoutes(app.routes);
      console.log(`Routes for ${service.id} (${routes.length}):`);
      for (const route of routes) {
        console.log(`  ${route.method.padEnd(6)} ${route.path}`);
      }
      return;
    }

    case 'request': {
      const service = resolveService(target);
      const path = rest[0];
      if (!path) {
        console.error('Missing request path. Example: bun run hono:agent request api /health');
        process.exit(1);
      }

      let method = 'GET';
      let body: string | undefined;
      const headers = new Headers();

      for (let i = 1; i < rest.length; i += 1) {
        const arg = rest[i];
        if ((arg === '-X' || arg === '--method') && rest[i + 1]) {
          method = rest[i + 1]!.toUpperCase();
          i += 1;
        } else if ((arg === '-d' || arg === '--data') && rest[i + 1]) {
          body = rest[i + 1];
          if (method === 'GET') method = 'POST';
          if (!headers.has('content-type')) headers.set('content-type', 'application/json');
          i += 1;
        } else if ((arg === '-H' || arg === '--header') && rest[i + 1]) {
          const headerRaw = rest[i + 1]!;
          const colon = headerRaw.indexOf(':');
          if (colon > 0) {
            headers.set(headerRaw.slice(0, colon).trim(), headerRaw.slice(colon + 1).trim());
          }
          i += 1;
        }
      }

      const app = await service.createApp();
      const url = path.startsWith('http')
        ? path
        : `http://localhost${path.startsWith('/') ? path : `/${path}`}`;
      const init: RequestInit =
        method === 'GET' || method === 'HEAD' || body === undefined
          ? { method, headers }
          : { method, headers, body };
      const res = await app.fetch(new Request(url, init));

      console.log(`HTTP ${res.status}`);
      const contentType = res.headers.get('content-type');
      const traceparent = res.headers.get('traceparent');
      if (contentType) console.log(`content-type: ${contentType}`);
      if (traceparent) console.log(`traceparent: ${traceparent}`);
      console.log('');
      console.log(await res.text());
      return;
    }

    case 'smoke': {
      const service = resolveService(target);
      const ok = await runSmokeSuite(service);
      if (!ok) process.exit(1);
      return;
    }

    case 'verify': {
      const service = resolveService(target);
      const app = await service.createApp();
      const routes = getUniqueRoutes(app.routes);
      if (routes.length === 0) {
        console.error(`FAIL: service "${service.id}" registered 0 routes.`);
        process.exit(1);
      }
      console.log(`Verified ${routes.length} routes mounted on "${service.id}".`);
      const ok = await runSmokeSuite(service);
      if (!ok) process.exit(1);
      return;
    }

    default:
      console.error(`Unknown subcommand "${command}".`);
      printUsage();
      process.exit(1);
  }
}

if (import.meta.main) {
  await main();
}
