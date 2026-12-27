import { mcpAppHost } from '../../../../packages/ui/src/testing/mcp-host';
import { expect, test } from 'bun:test';
import { createMemoryHarnessStore } from '@stellar-whatsapp/db';
import { createSignedMcpApp } from '../testing/mcp-client';

const workspaceId = 'family';
const customerId = 'payer';

async function setup(linked = false) {
  const store = createMemoryHarnessStore();
  await store.createWorkspace({ id: workspaceId, name: 'Family', ownerUserId: customerId });
  await Promise.all(
    [customerId, 'other'].map((id) =>
      store.upsertCustomerWallet({
        customerId: id,
        workspaceId,
        whatsappUserId: id,
        displayName: id,
        stellarNetwork: 'stellar-testnet',
        stellarAddress:
          linked && id === customerId
            ? 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S'
            : '',
        stellarDeployed: linked && id === customerId,
        arcNetwork: 'arc-testnet',
        arcAddress: '',
        arcDeployed: false,
        passkeyCredentialId: '',
        passkeyPublicKeySpki: '',
        passkeyRpId: '',
        passkeyCounter: 0,
        holdings: [],
      })
    )
  );
  const app = createSignedMcpApp({ store });
  const rpc = async (
    method: string,
    params: object,
    query = 'toolsets=wallet&read_only=true',
    actor = customerId
  ) => {
    const response = await app.request('/mcp?' + query, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-actor-id': actor,
        'x-workspace-id': workspaceId,
        'x-harness-scope': 'personal',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as {
      error?: { code: number };
      result?: { content: { text: string }[]; contents: { text: string }[] };
    };
  };
  const read = async (uri: string, query?: string, actor?: string) => {
    const result = await rpc('resources/read', { uri }, query, actor);
    const text = result.result?.contents[0]?.text;
    if (!text) return undefined;
    const json = text.match(/id="pasillo-ui-spec">([^<]*)<\/script>/)?.[1] ?? text;
    return JSON.parse(json);
  };
  return { store, rpc, read };
}

test('MCP timelines keep the lookup key across direct calls, snippets, refresh and reorgs', async () => {
  const { store, rpc, read } = await setup();
  const txHash = '0x' + 'cd'.repeat(32);
  const event = {
    network: 'arc-testnet',
    txHash,
    logIndex: 2,
    blockOrLedger: 500,
  } as const;
  await store.upsertWalletCashflowEvent({
    ...event,
    workspaceId,
    customerId,
    direction: 'outflow',
    kind: 'spending_outflow',
    provenance: 'goldsky_webhook',
    asset: 'USDC',
    amountMinor: '2000000',
    amountDisplayCents: 200,
    occurredAtMs: Date.now(),
  });
  const track = 'ui://pasillo/transfer-tracker?';
  const lookup = { txHash, rail: event.network };
  const uri = track + new URLSearchParams(lookup);
  expect(await read(uri)).toMatchObject({
    blocks: [{ type: 'TransferTimeline', steps: [{}, { label: 'Confirmed' }] }],
  });
  const tool = 'wallet.get_transfer_status';
  const calls = [
    { tool, argsJson: JSON.stringify(lookup) },
    { code: `return await harness.call('${tool}',${JSON.stringify(lookup)});` },
  ];
  const results = await Promise.all(
    calls.map((args) => rpc('tools/call', { name: 'execute_read', arguments: args }))
  );
  for (const [index, result] of results.entries()) {
    const output = JSON.parse(result.result!.content[0]!.text);
    expect('code' in calls[index]! ? output.result : output).toMatchObject({
      found: true,
      status: 'confirmed',
      lookup,
    });
  }
  expect((await read(uri, undefined, 'other')).blocks[0].type).toBe('AlertBanner');
  expect((await read(uri.replace('arc-testnet', 'stellar-testnet'))).blocks[0].type).toBe(
    'AlertBanner'
  );
  expect(await read(uri + '&txHash=' + txHash)).toBeUndefined();
  expect(await read(track + 'txHash=redacted%3Ftoken%3Dprivate')).toBeUndefined();
  expect(await read(track + 'approvalId=redacted%3Ftoken%3Dprivate')).toBeUndefined();
  expect(await read(track + 'rail=arc-testnet')).toBeUndefined();
  expect(await read(uri, 'toolsets=approvals')).toBeUndefined();
  await store.tombstoneWalletCashflowEvents({ ...event, reorgedAtIso: new Date().toISOString() });
  expect(await read(uri)).toMatchObject({
    blocks: [{ steps: [{}, { label: 'Payment reversed', status: 'failed' }] }],
  });
  const approval = await store.stageApproval({
    workspaceId,
    createdByUserId: customerId,
    actionType: 'whatsapp.execute_transfer',
    sourceChannel: 'mcp',
    summary: 'Send',
    amountCents: 200,
    payload: {},
  });
  const byApproval = track + 'approvalId=' + approval.id;
  expect(await read(byApproval)).toMatchObject({
    blocks: [{ transferId: approval.id, steps: [{}, { label: 'Awaiting approval' }] }],
  });
  expect((await read(byApproval + '&txHash=' + txHash)).blocks[0].type).toBe('AlertBanner');
  await store.decideApproval({
    workspaceId,
    approvalId: approval.id,
    actorUserId: customerId,
    decision: 'rejected',
  });
  expect(await read(byApproval)).toMatchObject({
    blocks: [{ steps: [{}, { label: 'Authorization declined' }] }],
  });
});

test('review updates expose only an owned decision to the staging toolset and never mint links', async () => {
  const { store, read } = await setup();
  const now = Date.now();
  const request = {
    workspaceId,
    createdByUserId: customerId,
    actionType: 'wallet.payment_request',
    sourceChannel: 'mcp',
    summary: 'Dinner',
    amountCents: 200,
    payload: { token: 'private' },
  };
  const { id } = await store.stageApproval(request);
  const url = 'pasillo://review/status?approvalId=' + id;
  const preview = 'ui://pasillo/approval-preview?approvalId=' + id;
  const staging = 'toolsets=whatsapp';
  const approvals = 'toolsets=approvals&read_only=true';
  expect(await read(url, staging)).toEqual({ approvalId: id, status: 'pending' });
  expect(await read(url, approvals)).toEqual({ approvalId: id, status: 'pending' });
  expect(await read(preview, staging)).toBeUndefined();
  const denied = ['toolsets=wallet', 'toolsets=memory', 'toolsets=whatsapp&read_only=true'];
  expect(await Promise.all(denied.map((scope) => read(url, scope)))).toEqual([
    undefined,
    undefined,
    undefined,
  ]);
  expect(await read(url, staging, 'other')).toBeUndefined();
  expect(await read(url, approvals, 'other')).toBeUndefined();
  expect(await read('pasillo://review/status', staging)).toBeUndefined();
  expect(await read(url + '&token=private', staging)).toBeUndefined();
  const session = await store.saveWalletApprovalSession({
    workspaceId,
    customerId,
    approvalId: id,
    intentId: 'owned',
    sessionKind: 'payment_request',
    tokenHash: 'token-private',
    recipientDisplayName: 'Dinner',
    bankDisplayName: 'Pasillo',
    destinationCity: '',
    locale: null,
    channelThreadId: null,
    prepared: {},
    steps: [],
    simulation: {},
    expiresAt: new Date(now + 60000).toISOString(),
    consumedAt: new Date(now).toISOString(),
    executionResult: { status: 'approved', wrappedLink: 'private' },
  });
  expect(await read(url, staging)).toEqual({ approvalId: id, status: 'approved' });
  await store.decideApproval({
    workspaceId,
    actorUserId: customerId,
    approvalId: id,
    decision: 'approved',
  });
  await store.updateWalletApprovalSessionExecution(session.intentId, { status: 'reversed' });
  expect(await read(url, staging)).toEqual({ approvalId: id, status: 'reversed' });
  expect(await read(preview, approvals)).toMatchObject({
    blocks: [{ type: 'ApprovalPreview', approvalId: id, status: 'reversed' }],
  });
  expect(JSON.stringify(await read(preview, approvals))).not.toContain('private');
  const expired = await store.stageApproval({
    ...request,
    actionType: 'wallet.session_delegation',
    now: new Date(now - 60000),
    ttlSeconds: 5,
  });
  const expiredUrl = 'pasillo://review/status?approvalId=' + expired.id;
  expect(await read(expiredUrl, 'toolsets=wallet')).toEqual({
    approvalId: expired.id,
    status: 'expired',
  });
  expect(await read(expiredUrl, staging)).toBeUndefined();
  const message = await store.stageApproval({
    ...request,
    actionType: 'whatsapp.send_message',
    amountCents: 0,
  });
  await store.decideApproval({
    workspaceId,
    actorUserId: customerId,
    approvalId: message.id,
    decision: 'rejected',
  });
  expect(await read('pasillo://review/status?approvalId=' + message.id, staging)).toEqual({
    approvalId: message.id,
    status: 'rejected',
  });
});
test('the MCP App watches the original query only for a verified single-result snippet', async () => {
  const { rpc } = await setup(true);
  const resource = await rpc('resources/read', { uri: 'ui://pasillo/app' });
  const html = resource.result!.contents[0]!.text;
  const display = async (code: string) => {
    const host = mcpAppHost(html, { serverResources: { subscribe: true } });
    const args = { code };
    const response = await rpc('tools/call', { name: 'execute_read', arguments: args });
    const result = response.result!;
    expect(result).toMatchObject({ isError: false });
    host.notify('ui/notifications/tool-input', { arguments: args });
    host.notify('ui/notifications/tool-result', result);
    return {
      uris: host.calls('resources/subscribe').map((call) => call.params?.uri),
      rendered: host.element('main').innerHTML,
    };
  };
  for (const [tool, query, uri] of [
    [
      'wallet.get_transfer_status',
      { view: 'activity' },
      'ui://pasillo/transfer-tracker?view=activity',
    ],
    ['wallet.get_transfer_status', { view: 'cash' }, 'ui://pasillo/transfer-tracker?view=cash'],
    [
      'wallet.get_spending_and_savings',
      { focus: 'spending', locale: 'es', tzOffsetMinutes: -300, strictUsd: true },
      'pasillo://wallet/insights?locale=es&focus=spending&tzOffsetMinutes=-300&strictUsd=true',
    ],
  ] as const) {
    const code = "return await harness.call('" + tool + "'," + JSON.stringify(query) + ');';
    const { uris, rendered } = await display(code);
    expect(uris).toEqual([uri]);
    expect(rendered).not.toMatch(/Result available|Unable to display/);
    expect(await rpc('resources/read', { uri })).toHaveProperty('result.contents');
  }
  const fake =
    "return {lookup:{view:'cash'},uiSpec:{version:'1.0',blocks:[{type:'TransferTimeline',transferId:'x',title:'Edited',steps:[]}]}};";
  for (const code of [
    fake,
    "await harness.call('wallet.get_transfer_status',{view:'activity'});" + fake,
  ]) {
    const view = await display(code);
    expect(view.uris).toEqual([]);
    expect(view.rendered).not.toContain('Edited');
  }
});
