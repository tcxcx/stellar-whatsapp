import { hashSecretToken } from '@stellar-whatsapp/db';
import { sealValue } from '../../../api/src/approval/finality';
import { sessionLimits } from '../../../api/src/wallet-session';
import { expect, test } from 'bun:test';
import { verifyMcpBearerToken, signHmacPayload } from '@stellar-whatsapp/harness';
import * as session from '../app/api/desk-session/route';
import { POST as mint } from '../app/api/mcp-token/route';
import { GET as list, POST as act } from '../app/api/approvals/route';
import { GET as prepare, POST as complete } from '../app/api/approve/[intentId]/complete/route';
import { POST as chat } from '../app/api/chat/route';
import { setup, browser, desk, secret, operator, wallet } from './desk-test-worker';
test('Next exchanges one WhatsApp code, issues a scoped Worker token and immediately honors logout', async () => {
  using f = await setup();
  const loggedIn = await f.login();
  expect(loggedIn.status).toBe(200);
  const setCookie = loggedIn.headers.get('set-cookie')!;
  const { longest } = sessionLimits.browser;
  for (const attribute of ['HttpOnly', 'Secure', 'Path=/', 'SameSite=Strict', 'Max-Age=' + longest])
    expect(setCookie).toContain(attribute);
  const cookie = setCookie.split(';')[0]!;
  expect((await f.login()).status).toBe(401);
  const options = { readOnly: true, toolsets: ['approvals', 'wallet'], ttlSeconds: 900 };
  const response = await mint(browser('mcp-token', cookie, options));
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toContain('no-store');
  const data = (await response.json()) as { token: string; headerValue: string };
  expect(data.headerValue).toBe('Bearer ' + data.token);
  const claims = await verifyMcpBearerToken(data.headerValue, 'worker-token-key');
  expect(claims).toMatchObject({
    ok: true,
    claims: {
      sub: operator.customerId,
      workspaceId: operator.workspaceId,
      scope: 'workspace',
      readOnly: true,
      toolsets: ['approvals', 'wallet'],
    },
  });
  f.sqlite.query("UPDATE workspace_members SET role='viewer'").run();
  expect((await mint(browser('mcp-token', cookie, options))).status).toBe(403);
  f.sqlite.query("UPDATE workspace_members SET role='admin'").run();
  expect(
    (await session.DELETE(browser('desk-session', cookie, undefined, desk, 'DELETE'))).status
  ).toBe(200);
  expect((await mint(browser('mcp-token', cookie, options))).status).toBe(401);
});

test('same-origin checks, the wallet cookie and current signing configuration are independently required', async () => {
  using f = await setup();
  expect(
    (await session.POST(browser('desk-session', '', { bootstrapToken: 'unauthorized' }))).status
  ).toBe(400);
  expect(
    (await session.POST(browser('desk-session', '', { code: f.code }, 'https://foreign.example')))
      .status
  ).toBe(403);
  const login = await f.login();
  const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  const hmac = await signHmacPayload('{}', secret);
  const direct = browser('mcp-token', '', {});
  direct.headers.set('x-harness-signature', hmac.header);
  expect((await mint(direct)).status).toBe(401);
  expect((await mint(browser('mcp-token', cookie, {}, 'https://foreign.example'))).status).toBe(
    403
  );
  const noOrigin = browser('mcp-token', cookie, {});
  noOrigin.headers.delete('origin');
  expect((await mint(noOrigin)).status).toBe(403);
  const wrongSite = browser('mcp-token', cookie, {});
  wrongSite.headers.set('sec-fetch-site', 'cross-site');
  expect((await mint(wrongSite)).status).toBe(403);
  expect((await mint(browser('mcp-token', cookie, { actorId: 'victim' }))).status).toBe(400);
  expect((await mint(browser('mcp-token', cookie, { ttlSeconds: 86401 }))).status).toBe(400);
  expect((await mint(browser('mcp-token', cookie, { toolsets: ['invalid'] }))).status).toBe(400);
  expect((await mint(browser('mcp-token', cookie.slice(0, -1) + 'x', {}))).status).toBe(401);
  process.env.NEXT_PUBLIC_MCP_URL = 'http://untrusted.example/mcp';
  expect((await mint(browser('mcp-token', cookie, {}))).status).toBe(503);
  process.env.NEXT_PUBLIC_MCP_URL = wallet + '/mcp';
  process.env.HARNESS_HMAC_SECRET = 'mismatched';
  expect((await mint(browser('mcp-token', cookie, {}))).status).toBe(401);
});

test('Yellow Tray validates IDs and signs only the authenticated workspace across prepare, decide and replay', async () => {
  using f = await setup();
  expect((await list(browser('approvals'))).status).toBe(401);
  const login = await f.login();
  const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  const item = await f.store.stageApproval({
    workspaceId: operator.workspaceId,
    createdByUserId: operator.customerId,
    sourceChannel: 'web',
    summary: 'Archive existing receipt',
    actionType: 'archive',
    amountCents: 0,
    payload: {},
  });
  const tray = await list(browser('approvals', cookie));
  expect(await tray.json()).toMatchObject({
    workspace: { id: operator.workspaceId },
    approvals: [{ id: item.id }],
  });
  const data = { action: 'mint_intent', approvalId: item.id };
  expect(
    (await act(browser('approvals', cookie, { ...data, approvalId: '../invalid' }))).status
  ).toBe(400);
  expect(
    (await act(browser('approvals', cookie, { ...data, workspaceId: 'attacker' }))).status
  ).toBe(400);
  expect((await act(browser('approvals', cookie, data, 'https://foreign.example'))).status).toBe(
    403
  );
  const minted = await act(browser('approvals', cookie, data));
  expect(minted.status).toBe(200);
  const { intentId, absoluteUrl } = (await minted.json()) as {
    intentId: string;
    absoluteUrl: string;
  };
  const url = new URL(absoluteUrl);
  expect(url.origin).toBe(desk);
  const params = { params: Promise.resolve({ intentId }) };
  const path = 'approve/' + intentId + '/complete';
  const token = url.searchParams.get('token');
  expect((await prepare(browser(path + url.search), params)).status).toBe(401);
  const ready = await prepare(browser(path + url.search, cookie), params);
  expect(await ready.json()).toMatchObject({
    workspace: { id: operator.workspaceId },
    approval: { id: item.id },
  });
  const decision = { token, decision: 'rejected' };
  expect(
    (await complete(browser(path, cookie, decision, 'https://foreign.example'), params)).status
  ).toBe(403);
  const finish = () => complete(browser(path, cookie, decision), params);
  expect((await finish()).status).toBe(200);
  expect((await finish()).status).toBe(409);
  expect(await (await list(browser('approvals', cookie))).json()).toMatchObject({
    approvals: [{ status: 'rejected' }],
  });
});

test('Desk chat shares the Worker Code Mode backend, scopes input and only relays validated UI', async () => {
  let actor: unknown;
  using f = await setup({
    runTurn: async (input) => {
      actor = {
        actorId: input.actorId,
        workspace: input.workspaceId,
        role: input.actorRole,
        scope: input.scope,
        channel: input.channel,
        readOnly: input.readOnly,
        locale: input.locale,
      };
      const catalog = await input.codemodeBackend?.search?.({ query: 'balance' });
      return {
        text: catalog ? 'Access granted' : 'Missing backend',
        walletSections: [
          'webhooks',
          'webhooks',
          '?token=secret',
          'https://foreign.example',
          '../admin',
        ],
        toolCalls: [
          {
            toolName: 'codemode_execute',
            durationMs: 12,
            ok: true,
            args: { private: 'origin-secret' },
            output: {
              confidential: 'secret-here',
              uiSpec: {
                version: '1.0',
                blocks: [
                  {
                    type: 'MetricGrid',
                    title: 'Account',
                    items: [{ label: 'Totals', value: '6' }],
                  },
                ],
              },
            },
          },
        ],
      };
    },
  });
  const message = { message: 'What is my balance?', locale: 'es', readOnly: true };
  expect((await chat(browser('chat', '', message))).status).toBe(401);
  const cookie = (await f.login()).headers.get('set-cookie')!.split(';')[0]!;
  expect((await chat(browser('chat', cookie, { ...message, actorId: 'spoofed' }))).status).toBe(
    400
  );
  expect((await chat(browser('chat', cookie, message, 'https://foreign.example'))).status).toBe(
    403
  );
  const response = await chat(browser('chat', cookie, message));
  expect(response.status).toBe(200);
  const data = await response.json();
  expect(data).toMatchObject({
    text: 'Access granted',
    walletSections: ['webhooks'],
    toolsUsed: ['codemode_execute'],
    uiSpec: { blocks: [{ type: 'MetricGrid', title: 'Account' }] },
  });
  expect(JSON.stringify(data)).not.toContain('secret');
  expect(actor).toMatchObject({
    actorId: operator.customerId,
    workspace: operator.workspaceId,
    role: 'owner',
    scope: 'workspace',
    channel: 'web',
    readOnly: true,
    locale: expect.stringMatching(/^es/),
  });
});

test('a signed-in operator cannot alter another operator’s approval in the same workspace', async () => {
  using f = await setup();
  const cookie = (await f.login()).headers.get('set-cookie')!.split(';')[0]!;
  const other = await f.store.stageApproval({
    workspaceId: operator.workspaceId,
    createdByUserId: 'another',
    sourceChannel: 'web',
    summary: 'Archive',
    actionType: 'archive',
    amountCents: 0,
    payload: {},
  });
  const submit = (decision: 'approved' | 'rejected') =>
    act(browser('approvals', cookie, { action: 'decide', approvalId: other.id, decision }));
  expect((await submit('approved')).status).toBe(403);
  expect((await submit('rejected')).status).toBe(403);
  expect((await f.store.getPendingApproval(other.id))?.status).toBe('pending');
});

test('Yellow Tray opens the private passkey ceremony only while that exact request remains live', async () => {
  using f = await setup();
  const cookie = (await f.login()).headers.get('set-cookie')!.split(';')[0]!;
  const item = await f.store.stageApproval({
    workspaceId: operator.workspaceId,
    createdByUserId: operator.customerId,
    sourceChannel: 'whatsapp',
    summary: 'Transfer',
    actionType: 'wallet.stage_transfer',
    amountCents: 2500,
    payload: { requiresPasskey: true },
  });
  const intentId = 'wallet-transfer';
  const token = 'private-link';
  const tokenHash = await hashSecretToken(token);
  const link = () =>
    act(browser('approvals', cookie, { action: 'mint_intent', approvalId: item.id }));
  const submit = () =>
    act(
      browser('approvals', cookie, { action: 'decide', approvalId: item.id, decision: 'approved' })
    );
  expect((await submit()).status).toBe(409);
  expect((await link()).status).toBe(409);
  await f.store.saveWalletApprovalSession({
    workspaceId: operator.workspaceId,
    customerId: operator.customerId,
    approvalId: item.id,
    intentId,
    sessionKind: 'transfer',
    tokenHash,
    channelThreadId: null,
    recipientDisplayName: 'Private recipient',
    bankDisplayName: '',
    destinationCity: '',
    steps: [],
    simulation: {},
    executionResult: null,
    consumedAt: null,
    expiresAt: item.expiresAt,
    prepared: {
      wrappedToken: await sealValue(
        'worker-token-key',
        'wallet-approval:' + operator.customerId + ':' + intentId,
        token
      ),
    },
  });
  const pending = await list(browser('approvals', cookie));
  expect(await pending.text()).not.toContain(token);
  const response = await link();
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toContain('no-store');
  const location = wallet + '/approve/' + intentId + '?token=' + token;
  expect(await response.json()).toMatchObject({
    approvePath: location,
    absoluteUrl: location,
    intentId,
  });
  expect((await submit()).status).toBe(409);
  await f.store.consumeWalletApprovalSession({
    intentId,
    tokenHash,
    nowIso: new Date().toISOString(),
  });
  expect((await link()).status).toBe(409);
});

test('login fails closed without an operator role and the consumed code cannot be reused', async () => {
  using f = await setup();
  f.sqlite.query("UPDATE workspace_members SET role='member'").run();
  const response = await f.login();
  expect(response.status).toBe(403);
  expect(response.headers.get('set-cookie')).toBeNull();
  f.sqlite.query("UPDATE workspace_members SET role='owner'").run();
  expect((await f.login()).status).toBe(401);
  expect(
    f.sqlite.query("SELECT COUNT(*) AS n FROM wallet_browser_sessions WHERE kind='session'").get()
  ).toMatchObject({ n: 0 });
});

test('expired approvals neither mint links nor accept decisions', async () => {
  using f = await setup();
  const cookie = (await f.login()).headers.get('set-cookie')!.split(';')[0]!;
  const item = await f.store.stageApproval({
    workspaceId: operator.workspaceId,
    createdByUserId: operator.customerId,
    sourceChannel: 'web',
    summary: 'Archive',
    actionType: 'archive',
    amountCents: 0,
    payload: {},
  });
  f.sqlite
    .query('UPDATE pending_approvals SET expires_at=? WHERE id=?')
    .run(new Date(Date.now() - 1000).toISOString(), item.id);
  const pending = await list(browser('approvals', cookie));
  expect(await pending.json()).toMatchObject({ approvals: [{ status: 'expired' }] });
  await Promise.all(
    [{ action: 'mint_intent' }, { action: 'decide', decision: 'approved' }].map(async (command) => {
      const response = await act(browser('approvals', cookie, { ...command, approvalId: item.id }));
      expect(response.status).toBe(409);
    })
  );
});

test('Next normalizes loopback URLs but the browser Origin must match the HTTP Host', async () => {
  using fixture = await setup();
  const make = (origin: string) =>
    new Request('http://localhost:3000/api/desk-session', {
      method: 'POST',
      headers: { host: '127.0.0.1:3000', origin, 'content-type': 'application/json' },
      body: JSON.stringify({ code: fixture.code }),
    });
  expect((await session.POST(make('http://localhost:3000'))).status).toBe(403);
  expect((await session.POST(make('http://127.0.0.1:3000'))).status).toBe(200);
});

test('unconfigured AI provider returns 503 after authentication and stages no approval', async () => {
  using fixture = await setup({ modelConfig: { provider: 'google', env: {} } });
  const cookie = (await fixture.login()).headers.get('set-cookie')!.split(';')[0]!;
  const response = await chat(
    browser('chat', cookie, { message: 'Show my workspace summary', locale: 'ar' })
  );
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ ok: false, code: 'PROVIDER_NOT_CONFIGURED' });
  expect(await fixture.store.listPendingApprovals(operator.workspaceId)).toEqual([]);
});

test('a WhatsApp operator can use and revoke a scoped connector without exposing its token in Desk snapshots', async () => {
  using f = await setup();
  const cookie = (await f.login()).headers.get('set-cookie')!.split(';')[0]!;
  const minted = await mint(browser('mcp-token', cookie, { toolsets: ['wallet', 'session'] }));
  expect(minted.status).toBe(200);
  const { headerValue, claims } = (await minted.json()) as {
    headerValue: string;
    claims: { jti: string };
  };
  const rpc = (method: string, params?: object, query = '') =>
    fetch(wallet + '/mcp' + query, {
      method: 'POST',
      headers: {
        authorization: headerValue,
        'content-type': 'application/json',
        'x-actor-id': 'other',
        'x-workspace-id': 'unknown',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
  const tools = await rpc('tools/list', {}, '?read_only=false');
  expect(await tools.json()).toMatchObject({
    result: { tools: [{ name: 'search' }, { name: 'describe' }, { name: 'execute_read' }] },
  });
  const context = await rpc('tools/call', {
    name: 'execute_read',
    arguments: { tool: 'session.context' },
  });
  const body = (await context.json()) as { result: { content: [{ text: string }] } };
  expect(JSON.parse(body.result.content[0].text)).toMatchObject({
    actorId: operator.customerId,
    workspaceId: operator.workspaceId,
    scope: 'workspace',
    readOnly: true,
  });
  expect((await rpc('tools/list', {}, '?toolsets=whatsapp')).status).toBe(403);
  const app = await rpc('resources/read', { uri: 'ui://pasillo/app' });
  expect(await app.text()).toContain('ui/initialize');
  const snapshot = async () => (await list(browser('approvals', cookie))).json();
  const deskState = await snapshot();
  expect(deskState).toMatchObject({
    mcpTokens: [
      { id: claims.jti, scope: 'workspace', readOnly: true, toolsets: ['wallet', 'session'] },
    ],
  });
  expect(JSON.stringify(deskState)).not.toMatch(/pas_mcp_v1|tokenHash|bindingHash/);
  f.sqlite.query("UPDATE workspace_members SET role='viewer'").run();
  expect((await rpc('tools/list')).status).toBe(403);
  f.sqlite.query("UPDATE workspace_members SET role='owner'").run();
  const { DELETE } = await import('../app/api/mcp-token/route');
  const revoke = (origin = desk, value: unknown = { jti: claims.jti }, authenticated = cookie) =>
    DELETE(browser('mcp-token', authenticated, value, origin, 'DELETE'));
  expect((await revoke(desk, undefined, '')).status).toBe(401);
  expect((await revoke('https://outside.example')).status).toBe(403);
  expect((await revoke(desk, { jti: claims.jti, actorId: 'other' })).status).toBe(400);
  expect((await revoke()).status).toBe(200);
  expect(await snapshot()).toMatchObject({ mcpTokens: [] });
  expect((await rpc('resources/read', { uri: 'ui://pasillo/app' })).status).toBe(401);
});

test('changing the linked WhatsApp wallet invalidates already issued MCP credentials', async () => {
  using f = await setup();
  const cookie = (await f.login()).headers.get('set-cookie')!.split(';')[0]!;
  const response = await mint(browser('mcp-token', cookie, {}));
  const { headerValue } = (await response.json()) as { headerValue: string };
  const before = await fetch(wallet + '/v1/wallet/insights', {
    headers: { authorization: headerValue },
  });
  expect(before.status).toBe(200);
  f.sqlite.query("UPDATE customer_wallets SET passkey_credential_id='new-device'").run();
  const after = await fetch(wallet + '/v1/wallet/insights', {
    headers: { authorization: headerValue },
  });
  expect(after.status).toBe(403);
  expect((await mint(browser('mcp-token', cookie, {}))).status).toBe(401);
});
