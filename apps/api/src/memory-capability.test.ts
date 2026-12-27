import { expect, test } from 'bun:test';
import { createSqliteHarnessStore } from '@stellar-whatsapp/db/sqlite';
import { signServiceRequest } from '@stellar-whatsapp/harness';
import { getLocaleBundle } from '@stellar-whatsapp/i18n';
import { createRustMemoryClient } from '@stellar-whatsapp/intelligence';
import { signWhatsAppPayload } from '@stellar-whatsapp/whatsapp';
import { createLocalMemoryRuntime } from '../../memory/shim.mjs';
import { createApiApp } from './app';
import { serviceClient } from './testing/service-client';

test('signed service calls and read-only MCP distinguish unavailable memory from no matches', async () => {
  const store = createSqliteHarnessStore();
  try {
    const actor = await store.upsertUserByEmail('reader@example.org', 'Reader');
    const workspace = await store.createWorkspace({
      ownerUserId: actor.id,
      name: 'Ledger',
      currency: 'USD',
    });
    const headers = {
      'content-type': 'application/json',
      'x-actor-id': actor.id,
      'x-workspace-id': workspace.id,
    };
    const tool = 'memory.recall';
    const args = { query: 'preferences' };
    const hmacSecret = crypto.randomUUID();
    const api = createApiApp({ store, hmacSecret, liveRpc: false });
    const request = new Request('https://api.example.org/internal/codemode/execute', {
      method: 'POST',
      headers,
      body: JSON.stringify({ tool, args, readOnly: true }),
    });
    const http = await api.fetch(await signServiceRequest(request, hmacSecret));
    expect(http.status).toBe(503);
    expect(await http.json()).toMatchObject({
      success: false,
      error: { code: 'PROVIDER_NOT_CONFIGURED' },
    });
    const execute = async (name: string, input: Record<string, string>, bindings = {}) => {
      const call = new Request(
        'https://api.example.org/mcp?read_only=true&toolsets=memory,session',
        {
          method: 'POST',
          headers: { ...headers, 'x-harness-scope': 'workspace' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: {
              name: 'execute_read',
              arguments: { tool: name, argsJson: JSON.stringify(input) },
            },
          }),
        }
      );
      const res = await api.fetch(await signServiceRequest(call, hmacSecret), bindings);
      expect(res.status).toBe(200);
      const { result } = (await res.json()) as {
        result: { isError: boolean; content: [{ text: string }] };
      };
      return { isError: result.isError, data: JSON.parse(result.content[0].text) };
    };
    expect(await execute(tool, args)).toMatchObject({
      isError: true,
      data: { error: { code: 'PROVIDER_NOT_CONFIGURED' } },
    });
    const runtime = createLocalMemoryRuntime();
    const keys = { MEMORY_API_KEY: crypto.randomUUID(), MEMORY_HMAC_SECRET: crypto.randomUUID() };
    const requests: unknown[] = [];
    const MEMORY = {
      async fetch(input: RequestInfo | URL, init?: RequestInit) {
        const req = new Request(input, init);
        requests.push(await req.clone().json());
        return runtime.fetch(req, keys);
      },
    };
    expect(await execute(tool, { query: 'recent' }, { ...keys, MEMORY })).toMatchObject({
      isError: false,
      data: { count: 0, entries: [], scope: 'workspace' },
    });
    expect(requests).toMatchObject([
      { scope: { kind: 'workspace', workspace_id: workspace.id }, reinforce: false },
    ]);
    expect(await execute(tool, { query: 'other' }, { MEMORY })).toMatchObject({
      isError: true,
      data: { error: { code: 'PROVIDER_NOT_CONFIGURED' } },
    });
    expect(requests).toHaveLength(1);
    expect(await execute('session.self_test', {})).toMatchObject({
      isError: false,
      data: { workspaceReachable: true },
    });
  } finally {
    store.close();
  }
});

const grid = (locale: string) => ({
  blocks: [{ type: 'MetricGrid', title: getLocaleBundle(locale).messages.web.ledgerTitle }],
});

test('signed WhatsApp and Desk turns share the caller locale with Code Mode and keep personal memory separate', async () => {
  const store = createSqliteHarnessStore();
  try {
    const { workspace, user } = await store.seedDemoWorkspace();
    const sender = '15550199000';
    const customerId = 'wa_' + sender;
    await store.createOpsItem({
      workspaceId: workspace.id,
      createdByUserId: customerId,
      kind: 'expense',
      title: 'Payment',
      amountCents: 1050,
      currency: 'EUR',
    });
    await store.linkChannelIdentity({
      workspaceId: workspace.id,
      userId: 'usr_other',
      channel: 'whatsapp',
      externalUserId: '15550199001',
    });
    await store.upsertCustomerWallet({
      customerId,
      workspaceId: workspace.id,
      whatsappUserId: sender,
      displayName: 'Reader',
      stellarNetwork: 'stellar-testnet',
      stellarAddress: 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S',
      stellarDeployed: true,
      arcNetwork: 'arc-testnet',
      arcAddress: '',
      arcDeployed: false,
      passkeyCredentialId: 'credential',
      passkeyPublicKeySpki: 'test',
      passkeyRpId: 'wallet.example',
      passkeyCounter: 0,
      holdings: [],
      locale: 'es',
    });
    const runtime = createLocalMemoryRuntime();
    const apiKey = crypto.randomUUID();
    const secret = crypto.randomUUID();
    const rustMemoryClient = createRustMemoryClient({
      apiKey,
      hmacSecret: secret,
      serviceBinding: {
        fetch: (input, init) =>
          runtime.fetch(new Request(input, init), {
            MEMORY_API_KEY: apiKey,
            MEMORY_HMAC_SECRET: secret,
          }),
      },
    });
    const observed: unknown[] = [];
    const app = serviceClient({
      store,
      rustMemoryClient,
      hmacSecret: secret,
      liveRpc: false,
      dispatchOutboundWhatsApp: false,
      adapterConfig: { whatsappAppSecret: secret, whatsappPhoneNumberId: '101' },
      runTurn: async (input) => {
        const execute = input.codemodeBackend!.execute!;
        if (input.channel === 'whatsapp')
          await input.memoryBackend!.remember({ content: 'Preferencia de idioma' });
        const session = await execute({ tool: 'session.context', args: {}, readOnly: true });
        const summary = await execute({ tool: 'whatsapp.get_summary', args: {}, readOnly: true });
        const memory = await execute({
          tool: 'memory.recall',
          args: { query: 'idioma' },
          readOnly: true,
        });
        observed.push({ locale: input.locale, session, memory, summary });
        return {
          text: 'Listo',
          toolCalls: [
            {
              toolName: 'codemode_execute',
              args: { tool: 'whatsapp.get_summary' },
              output: summary,
              ok: true,
              durationMs: 1,
            },
          ],
        };
      },
    });
    const event = JSON.stringify({
      entry: [
        {
          changes: [
            {
              value: {
                metadata: { phone_number_id: '101' },
                messages: [
                  {
                    id: 'wamid.summary',
                    from: sender,
                    type: 'text',
                    timestamp: String(Math.floor(Date.now() / 1000)),
                    text: { body: 'Muéstrame un resumen de las operaciones.' },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const webhook = await app.request(
      '/v1/channels/whatsapp/webhook',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-hub-signature-256': await signWhatsAppPayload(event, secret),
        },
        body: event,
      },
      { DB: store.d1, STELLAR_NETWORK: 'stellar-testnet', APPROVAL_CONTINUATION_SECRET: secret }
    );
    expect(webhook.status).toBe(200);
    const desk = await app.request('/v1/chat', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-actor-id': user.id,
        'x-workspace-id': workspace.id,
      },
      body: JSON.stringify({
        message: 'Resumo das operações',
        channel: 'web',
        scope: 'personal',
        locale: 'pt-BR',
        readOnly: true,
      }),
    });
    expect(desk.status).toBe(200);
    expect(observed).toMatchObject([
      {
        locale: 'es',
        session: { actorId: customerId, scope: 'personal' },
        memory: { count: 1 },
        summary: {
          uiSpec: grid('es'),
          itemCount: 1,
          linkedWhatsAppCount: 1,
          pendingApprovalsCount: 0,
          totalAmountCents: 1050,
          currency: 'EUR',
        },
      },
      {
        locale: 'pt-BR',
        session: { actorId: user.id, scope: 'personal' },
        memory: { count: 0 },
        summary: {
          uiSpec: grid('pt'),
          itemCount: 1,
          linkedWhatsAppCount: 1,
          pendingApprovalsCount: 1,
          totalAmountCents: 420000,
          currency: 'USD',
        },
      },
    ]);
    expect(await desk.json()).toMatchObject({ toolCalls: [{ args: {}, output: grid('pt') }] });
  } finally {
    store.close();
  }
});
