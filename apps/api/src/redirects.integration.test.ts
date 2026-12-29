import { expect, test } from 'bun:test';
import { resolve } from 'node:path';
import ts from 'typescript';
import { loginFixture } from '../../../packages/wallet-stellar/src/testing/anchor-login';

const worker = `
import { Keypair } from '@stellar/stellar-sdk';
import { signServiceRequest } from '@stellar-whatsapp/harness/hmac';
import { createMemoryHarnessStore } from '@stellar-whatsapp/db';
import { createArcSubmitter, readIrisCctpV2Attestation } from '@stellar-whatsapp/wallet-evm';
import { submitStellarClaimPayout } from '@stellar-whatsapp/wallet-stellar';
import { callEvmJsonRpc } from '../../../packages/wallet-evm/src/rpc';
import { prepareSep45Challenge } from '../../../packages/wallet-stellar/src/sep45';
import { callSorobanJsonRpc } from '../../../packages/wallet-stellar/src/stellar-rpc';
import { createUrlServiceFetcher } from './pasillo-wiring';
import { createStableFxClient } from './fx/stablefx/client';
import { discoverFxRegistry } from './fx/stablefx/registry';
import { startAnchorSession } from './ramp/provider';
import { cctpTerms, openCctpTransfer, quoteCctp } from './cctp';
import { submitTreasuryTransfer } from './treasury-submission';
import { signedDeskRequest } from '../../web/src/lib/desk-session';
import { GET as verifyWebhook } from '../../web/src/app/api/webhook/whatsapp/route';

const signed = async () => {
  const request = new Request('https://internal.example.org/v1/status', {method:'POST',body:'{}'});
  return createUrlServiceFetcher('https://signed.example.org').fetch(await signServiceRequest(request,'fixture'));
};

export default { async fetch(request) {
  if (new URL(request.url).pathname==='/direct') return signed();
  const store = createMemoryHarnessStore();
  const account = Keypair.random();
  const signer = Keypair.random();
  const network = 'stellar-testnet';
  const customerId='merchant';
  await store.upsertCustomerWallet({
    customerId, workspaceId:'shop',whatsappUserId:null,displayName:null,
    stellarNetwork:network,stellarAddress:account.publicKey(),stellarDeployed:true,
    arcNetwork:'arc-testnet',arcAddress:'',arcDeployed:false,
    passkeyCredentialId:'cred',passkeyPublicKeySpki:'key',passkeyRpId:'shop.example.org',passkeyCounter:0,holdings:[],
  });
  const desk = (path) => signedDeskRequest(new Request('https://desk.example.org/', {
    headers:{cookie:'__Host-pasillo-wallet='+'a'.repeat(64)},
  }),path);
  const requests = [
    signed,
    () => desk('/v1/desk'),
    () => desk('/v1/desk/events'),
    () => verifyWebhook(new Request('https://desk.example.org/webhook?hub.mode=subscribe')),
    () => createStableFxClient({baseUrl:'https://fx.example.org',apiKey:'fixture'}).quote({fromAsset:'USDC',toAsset:'EURC',fromAmount:'5'}),
    () => callSorobanJsonRpc(globalThis.fetch,'https://stellar.example.org','getHealth'),
    () => readIrisCctpV2Attestation({irisApiBaseUrl:'https://iris.example.org',sourceDomain:1,transactionHash:'ab'.repeat(32)}),
    () => createArcSubmitter({url:'https://arc.example.org',token:'fixture'}).resolveAccount({customerId,network:'arc-testnet',passkey:{credentialId:'cred'}}),
    () => startAnchorSession(store,{customerId,kind:'deposit',amount:'5.00'},{
      STELLAR_NETWORK:network,RAMP_AUTH_URL:'https://anchor.example.org/authorize',
      RAMP_AUTH_TOKEN:'fixture',RAMP_CALLBACK_ORIGIN:'https://wallet.example.org',
      MONEYGRAM_WEBHOOK_PUBLIC_KEY:signer.publicKey(),
    },new Date()),
    () => submitStellarClaimPayout({STELLAR_HORIZON_URL:'https://claim.example.org',STELLAR_CLAIM_ESCROW_SECRET:signer.secret()},{
      claimId:'claim',recipientAddress:account.publicKey(),
      funding:{status:'confirmed',network,txHash:'ab'.repeat(32),escrowAddress:signer.publicKey(),asset:'USDC',amountMinor:'50000000'},
      beforeBroadcast:async()=>{throw new Error('Unexpected broadcast')},
    }),
    () => submitTreasuryTransfer({
      transfer:{transferId:'test',sourceChain:'stellar-testnet'},policy:{policyVersion:1},approval:{termsHash:'fixture'},now:new Date(),
      env:{TREASURY_SOURCE_SUBMITTER:{fetch:request=>fetch(request)}},
    }),
    () => quoteCctp({from:network,to:'arc-testnet',amount:'1000000'}),
    async () => openCctpTransfer(
      {CCTP_TRANSFERS:{},ARC_RPC_URL:'https://evm.example.org',STELLAR_NETWORK:network,STELLAR_SPONSOR_SECRET:signer.secret()},
      await cctpTerms({
        id:'dep_redirect_1',purpose:'deposit',from:'arc-testnet',to:network,sender:'0x'+'1'.repeat(40),
        recipient:account.publicKey(),amount:'1000000',maxFee:'0',finality:1000,
      }),
      {by:'wallet'}
    ),
    () => callEvmJsonRpc(globalThis.fetch,'https://arc-node.example.org','eth_chainId',[]),
    () => discoverFxRegistry({chainId:5042002,upstreamPairsUrl:'https://pairs.example.org',strictUpstream:true}),
    async () => {
      const {binding,endpoint,toml} = await request.json();
      return prepareSep45Challenge({binding,fetchImpl:async (url,init) =>
        String(url).startsWith(endpoint) ? fetch(url,init)
          : String(url).endsWith('.toml') ? new Response(toml)
          : Response.json({jsonrpc:'2.0',id:1,result:{sequence:1}})
      });
    },
  ];
  const rejected = [];
  for (const send of requests){
    try {
      const result = await send();
      rejected.push(result===null || (result instanceof Response && result.status>=400));
    } catch {
      rejected.push(true);
    }
  }
  return Response.json(rejected);
}};
`;

test('Workers send signed requests and reject redirects across providers, Desk and the WhatsApp relay', async () => {
  const wrangler = Bun.resolveSync('wrangler', import.meta.dir);
  const { Miniflare, convertV4MiniflareOptions } = await import(
    Bun.resolveSync('miniflare', wrangler)
  );
  const { build } = await import(Bun.resolveSync('esbuild', wrangler));
  const { outputFiles } = await build({
    stdin: {
      contents: worker,
      sourcefile: 'redirects.ts',
      resolveDir: import.meta.dir,
      loader: 'ts',
    },
    alias: { '@': resolve(import.meta.dir, '../../web/src') },
    define: {
      'process.env.NEXT_PUBLIC_MCP_URL': '"https://desk-api.example.org/mcp"',
      'process.env.HARNESS_HMAC_SECRET': '"fixture"',
    },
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
  const seen: string[] = [];
  const login = loginFixture();
  let direct = false;
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      cf: false,
      script: outputFiles[0].text,
      compatibilityDate: '2026-03-01',
      compatibilityFlags: ['nodejs_compat'],
      outboundService: async (request: Request) => {
        const url = new URL(request.url);
        seen.push(url.hostname);
        if (direct || url.hostname === 'elsewhere.example.org')
          return Response.json({
            signed: request.headers.has('x-harness-signature'),
            method: request.method,
            body: await request.text(),
          });
        return Response.json(
          { ok: true },
          { status: 307, headers: { location: 'https://elsewhere.example.org' } }
        );
      },
    })
  );
  try {
    const base = await mf.ready;
    const result = await fetch(new URL('/redirect', base), {
      method: 'POST',
      body: JSON.stringify(login),
    });
    const rejected = await result.json();
    expect(seen).toEqual([
      'signed.example.org',
      'desk-api.example.org',
      'desk-api.example.org',
      'desk-api.example.org',
      'fx.example.org',
      'stellar.example.org',
      'iris.example.org',
      'arc.example.org',
      'anchor.example.org',
      'claim.example.org',
      'treasury.internal',
      'iris-api-sandbox.circle.com',
      'evm.example.org',
      'arc-node.example.org',
      'pairs.example.org',
      login.binding.anchorDomain,
    ]);
    expect(rejected).toEqual(seen.map(() => true));
    direct = true;
    const response = await fetch(new URL('/direct', base));
    expect(await response.json()).toEqual({ signed: true, method: 'POST', body: '{}' });
  } finally {
    await mf.dispose();
  }
}, 15000);

test('server code never asks for the redirect mode that Workers refuse', async () => {
  const root = resolve(import.meta.dir, '../../..');
  const sources = new Bun.Glob('{apps,packages}/*/src/**/*.{ts,tsx}');
  const files = await Array.fromAsync(sources.scan(root));
  expect(files).toContain('packages/wallet-evm/src/rpc.ts');
  const refused: string[] = [];
  for (const file of files) {
    const visit = (node: ts.Node) => {
      if (ts.isPropertyAssignment(node) && /^['"]?redirect['"]?:\s*['"]error/.test(node.getText()))
        refused.push(file);
      ts.forEachChild(node, visit);
    };
    const code = await Bun.file(resolve(root, file)).text();
    // Page scripts are text here, and browsers accept this mode.
    if (/redirect\W+error/.test(code))
      visit(ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true));
  }
  expect(refused).toEqual([]);
});
