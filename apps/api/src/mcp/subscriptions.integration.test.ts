import { strict as assert } from 'node:assert';
import { test } from 'bun:test';
import { mcpAppHost } from '../../../../packages/ui/src/testing/mcp-host';
import { signServiceRequest } from '@stellar-whatsapp/harness';
const sourceDir = import.meta.dir;
const wrangler = Bun.resolveSync('wrangler', sourceDir);
const { Miniflare, convertV4MiniflareOptions } = await import(
  Bun.resolveSync('miniflare', wrangler)
);
const { build } = await import(Bun.resolveSync('esbuild', wrangler));
const expected = (uri: string) =>
  'event: message\ndata: ' +
  JSON.stringify({
    jsonrpc: '2.0',
    method: 'notifications/resources/updated',
    params: { uri },
  });
const worker = `
import {createMemoryHarnessStore} from '@stellar-whatsapp/db';
import {WalletEvents,WalletChanges} from '../wallet-events';
import {createApiApp} from '../app';
import {issueMcpGrant} from './grants';
export {WalletEvents};
const store=createMemoryHarnessStore();
const app=createApiApp({store,liveRpc:false});
export default {async fetch(request,env){
 const url=new URL(request.url); const sub=url.searchParams.get('customer')??'alpha';
 if(url.pathname==='/fixture'){
   if(!await store.getWorkspace('team'))await store.createWorkspace({id:'team',name:'Team',ownerUserId:sub});
   await store.upsertCustomerWallet({customerId:sub,workspaceId:'team',whatsappUserId:sub,displayName:'Wallet '+sub,
     stellarNetwork:'stellar-testnet',stellarAddress:'',stellarDeployed:false,arcNetwork:'arc-testnet',arcAddress:'',arcDeployed:false,
     passkeyCredentialId:'',passkeyPublicKeySpki:'',passkeyRpId:'',passkeyCounter:0,holdings:[]});
   return new Response(null,{status:204});
 }
 if(url.pathname==='/change'){
   const publish=new WalletChanges(env.WALLET_EVENTS); publish.customer(sub); await publish.publish();
   return new Response(null,{status:204});
 }
 if(url.pathname==='/review'){
   const changes=new WalletChanges(env.WALLET_EVENTS);
   const observed=changes.observe(store);
   const approvalId=url.searchParams.get('approvalId');
   const approval=approvalId
     ? await observed.decideApproval({workspaceId:'team',actorUserId:sub,approvalId,decision:'rejected'})
     : await observed.stageApproval({workspaceId:'team',createdByUserId:sub,actionType:'wallet.payment_request',
       sourceChannel:'mcp',summary:'Dinner',amountCents:200,payload:{}});
   await changes.publish();
   return Response.json({id:approval.id});
 }
 if(url.pathname==='/expiring'){
   const grant = await issueMcpGrant(store, {
     workspaceId:'team',sub,scope:'personal',readOnly:true,toolsets:['wallet'],ttlSeconds:60,
   },env.AUTH_SESSION_SECRET, Math.floor(Date.now()/1000)-58);
   return Response.json(grant.issued);
 }
 return app.fetch(request,env);
}};
`;
test('subscribed wallets get only their own resource invalidations. Unsubscribe, session close and expiry take effect immediately', async () => {
  const secret = crypto.randomUUID();
  const signer = crypto.randomUUID();
  const { outputFiles } = await build({
    stdin: { contents: worker, sourcefile: 'worker.ts', resolveDir: sourceDir, loader: 'ts' },
    platform: 'browser',
    format: 'esm',
    mainFields: ['browser', 'module', 'main'],
    conditions: ['workerd', 'worker', 'browser'],
    target: 'es2022',
    bundle: true,
    minify: true,
    keepNames: true,
    external: ['node:*', 'cloudflare:*'],
    write: false,
  });
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      cf: false,
      script: outputFiles[0].text,
      compatibilityDate: '2026-03-01',
      compatibilityFlags: ['nodejs_compat'],
      bindings: { AUTH_SESSION_SECRET: secret, HARNESS_HMAC_SECRET: signer },
      durableObjects: { WALLET_EVENTS: { className: 'WalletEvents', useSQLite: true } },
    })
  );
  try {
    const base = await mf.ready;
    const call = (path: string, options?: RequestInit) => fetch(new URL(path, base), options);
    const grant = async (sub: string, method: 'POST' | 'DELETE', body: object) =>
      fetch(
        await signServiceRequest(
          new Request(new URL('/v1/mcp/token', base), {
            method,
            headers: {
              'x-workspace-id': 'team',
              'x-actor-id': sub,
              'x-harness-scope': 'personal',
              'content-type': 'application/json',
            },
            body: JSON.stringify(body),
          }),
          signer
        )
      );
    const ids = new Map<string, string>();
    const auth = async (sub: string, toolsets = ['wallet'], readOnly = true) => {
      assert.equal((await call('/fixture?customer=' + sub)).status, 204);
      const issued = await grant(sub, 'POST', {
        readOnly,
        toolsets,
        ttlSeconds: 120,
      });
      assert.equal(issued.status, 200);
      const result = (await issued.json()) as { token: string; claims: { jti: string } };
      const authorization = 'Bearer ' + result.token;
      ids.set(authorization, result.claims.jti);
      return { authorization };
    };
    const alpha = await auth('alpha');
    const sibling = await auth('alpha');
    const beta = await auth('beta');
    const rpc = (headers: Record<string, string>, method: string, uri?: string) =>
      call('/mcp', {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { uri } }),
      });
    async function init(headers: Record<string, string>) {
      const response = await rpc(headers, 'initialize');
      assert.equal(response.status, 200);
      const result = (await response.json()) as {
        result: { capabilities: { resources: { subscribe: boolean } } };
      };
      assert.equal(result.result.capabilities.resources.subscribe, true);
      const id = response.headers.get('mcp-session-id');
      assert.ok(id);
      return { ...headers, accept: 'text/event-stream', 'mcp-session-id': id };
    }
    const first = await init(alpha);
    const appResponse = await rpc(first, 'resources/read', 'ui://pasillo/app');
    const appContent = (await appResponse.json()) as { result: { contents: { text: string }[] } };
    const codeHost = mcpAppHost(appContent.result.contents[0]!.text, {});
    const tool = 'wallet.get_merchant_charge';
    codeHost.notify('ui/notifications/tool-input', { arguments: { tool } });
    const payment = {
      uiSpec: {
        version: '1.0',
        blocks: [{ type: 'MetricGrid', items: [{ label: 'Payment code', value: '741326' }] }],
      },
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    };
    codeHost.notify('ui/notifications/tool-result', {
      structuredContent: { paymentCode: '741326' },
      _meta: { 'pasillo.app/result': { tool, card: payment } },
    });
    assert.match(codeHost.element('main').innerHTML, /741326/);
    codeHost.expire();
    assert.doesNotMatch(codeHost.element('main').innerHTML, /741326/);
    assert.match(codeHost.element('main').innerHTML, /Payment code expired/);
    const view = mcpAppHost(appContent.result.contents[0]!.text, {
      serverResources: { subscribe: true },
    });
    assert.deepEqual(
      view.sent.map((packet) => packet.method),
      ['ui/initialize', 'ui/notifications/initialized']
    );
    view.output(
      'wallet.get_fiat_balance',
      {},
      {
        walletLinked: true,
        currencies: [{ currency: 'USD', availableCents: 4300 }],
      }
    );
    assert.match(view.element('main').innerHTML, /\$43\.00/);
    assert.equal((await call('/mcp', { headers: { ...first, ...beta } })).status, 404);
    assert.equal((await call('/mcp', { headers: { ...first, ...sibling } })).status, 404);
    const balance = 'pasillo://wallet/balance';
    const insights = 'ui://pasillo/wallet-insights?focus=spending&locale=es';
    const change = async (
      headers: Record<string, string>,
      uri: string,
      method = 'resources/subscribe'
    ) => {
      const res = await rpc(headers, method, uri);
      assert.equal(res.status, 200);
      return (await res.json()) as { result?: object; error?: object };
    };
    assert.ok((await change(first, 'pasillo://corridors')).error);
    const subscribe = view.calls('resources/subscribe')[0]!;
    assert.equal(subscribe.params?.uri, balance);
    assert.deepEqual((await change(first, subscribe.params.uri, subscribe.method)).result, {});
    assert.deepEqual((await change(first, balance)).result, {});
    async function stream(headers: Record<string, string>) {
      const res = await call('/mcp', { headers, signal: AbortSignal.timeout(7000) });
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') || '', /text\/event-stream/);
      const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      return async () => {
        while (!buffer.includes('\n\n')) {
          const { value, done } = await reader.read();
          if (done) return null;
          buffer += value;
        }
        const i = buffer.indexOf('\n\n');
        const result = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        return result;
      };
    }
    const read = await stream(first);
    assert.equal(await read(), ': connected');
    const push = await read();
    assert.equal(push, expected(balance));
    view.receive(JSON.parse(push.split('data: ')[1]!));
    const refresh = view.calls('resources/read')[0]!;
    assert.equal(refresh.params?.uri, balance);
    view.result(refresh, {
      walletLinked: true,
      currencies: [{ currency: 'USD', availableCents: 5700 }],
    });
    assert.match(view.element('main').innerHTML, /\$57\.00/);
    await call('/change?customer=beta');
    assert.deepEqual((await change(first, insights)).result, {});
    view.receive({ id: 'end', method: 'ui/resource-teardown' });
    const close = view.calls('resources/unsubscribe')[0]!;
    assert.equal(close.params?.uri, balance);
    assert.deepEqual((await change(first, close.params.uri, close.method)).result, {});

    await call('/change?customer=alpha');
    assert.equal(await read(), expected(insights));
    assert.equal((await call('/mcp', { method: 'DELETE', headers: first })).status, 204);
    assert.equal(await read(), null);
    assert.equal((await rpc(first, 'resources/read', balance)).status, 404);

    const review = await init(await auth('alpha', ['whatsapp'], false));
    const approvals = await init(await auth('alpha', ['approvals']));
    const otherOwner = await init(await auth('beta', ['approvals']));
    const { id } = (await (await call('/review')).json()) as { id: string };
    const status = 'pasillo://review/status?approvalId=' + id;
    const preview = 'ui://pasillo/approval-preview?approvalId=' + id;
    assert.ok((await change(review, balance)).error);
    assert.ok((await change(review, preview)).error);
    assert.ok((await change(approvals, insights)).error);
    assert.ok((await change(otherOwner, status)).error);
    assert.ok((await change(otherOwner, preview)).error);
    assert.deepEqual((await change(review, status)).result, {});
    assert.deepEqual((await change(approvals, preview)).result, {});
    const statusStream = await stream(review);
    const previewStream = await stream(approvals);
    assert.deepEqual(await Promise.all([statusStream(), previewStream()]), [
      ': connected',
      ': connected',
    ]);
    assert.deepEqual(await Promise.all([statusStream(), previewStream()]), [
      expected(status),
      expected(preview),
    ]);
    await call('/review?approvalId=' + id);
    assert.equal(await statusStream(), expected(status));
    assert.equal(await previewStream(), expected(preview));
    const decision = (await (await rpc(review, 'resources/read', status)).json()) as {
      result: { contents: { text: string }[] };
    };
    assert.deepEqual(JSON.parse(decision.result.contents[0]!.text), {
      approvalId: id,
      status: 'rejected',
    });
    const closed = await Promise.all(
      [review, approvals, otherOwner].map((headers) => call('/mcp', { method: 'DELETE', headers }))
    );
    assert.deepEqual(
      closed.map((response) => response.status),
      [204, 204, 204]
    );
    assert.equal(await statusStream(), null);
    assert.equal(await previewStream(), null);

    const second = await init(alpha);
    const tx = 'ui://pasillo/transfer-tracker?txHash=0x' + 'ef'.repeat(32) + '&rail=arc-testnet';
    assert.ok((await change(second, status)).error);
    assert.ok((await change(second, tx.replace('arc-testnet', 'unknown'))).error);
    assert.ok((await change(second, tx.replace('0x', 'token%3D'))).error);
    assert.deepEqual((await change(second, tx)).result, {});
    await change(second, balance);
    const active = await stream(second);
    assert.equal(await active(), ': connected');
    assert.equal(await active(), expected(tx));
    assert.equal(await active(), expected(balance));
    const revoked = await grant('alpha', 'DELETE', { jti: ids.get(alpha.authorization) });
    assert.equal(revoked.status, 200);
    assert.equal(await active(), null);
    assert.equal((await rpc(second, 'resources/read', balance)).status, 401);
    assert.equal((await call('/mcp', { headers: second })).status, 401);
    const other = await init(sibling);
    assert.equal((await rpc(other, 'resources/read', balance)).status, 200);
    assert.equal((await call('/mcp', { method: 'DELETE', headers: other })).status, 204);

    const { token } = (await (await call('/expiring')).json()) as { token: string };
    const expiring = await init({ authorization: 'Bearer ' + token });
    const next = await stream(expiring);
    assert.equal(await next(), ': connected');
    assert.equal(await next(), null);
  } finally {
    await mf.dispose();
  }
}, 15000);
