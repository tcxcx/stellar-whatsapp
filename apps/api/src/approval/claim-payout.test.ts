import type { ActivityPage } from '@stellar-whatsapp/activity';
import { enableReceipts } from '../testing/receipts';
import { claimCode } from './claim-code';
import { computeIntentHash } from '@stellar-whatsapp/wallet-core';
import { ClaimReturns, scheduleClaimReturn } from './claim-expiry';
import * as claimModule from './claims';
import { test, expect } from 'bun:test';
import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Keypair,
  Operation,
  SorobanDataBuilder,
  StrKey,
  Transaction,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import { createD1HarnessStore, ensureD1Schema, hashSecretToken } from '@stellar-whatsapp/db';
import {
  buildUsdcSacTransferHostFunction,
  getStellarNetworkContracts,
} from '@stellar-whatsapp/wallet-stellar';
import { createSqliteBackedD1Shim } from '../../../../packages/db/src/d1-test-shim';
import { createApiApp } from '../app';
import { walletLoginIssuer, walletSessionConfig } from '../wallet-session';

test.each([
  'direct',
  'push',
  'expiry',
  'expiry_push',
  'expiry_alarm',
  'expiry_retry',
  'expiry_failed_push',
  'expiry_failed_then_confirm',
  'replacement',
  'expiry_replacement',
  'funding_rebid',
  'expiry_funding_rebid',
  'remove_last_funding_rebid',
  'expiry_remove_last_funding_rebid',
  'sponsor_push',
  'expiry_sponsor_push',
] as const)(
  'INV-25: concurrent claim requires its WhatsApp recipient and settles a real signed envelope once via %s',
  async (mode) => {
    const { d1, close } = createSqliteBackedD1Shim();
    try {
      await ensureD1Schema(d1);
      const store = createD1HarnessStore(d1);
      const returning = mode.startsWith('expiry');
      const delayed = mode.endsWith('push') || mode === 'expiry_failed_then_confirm';
      const origin = 'https://wallet.example';
      const network = 'stellar-testnet';
      const asset = 'USDC';
      const net = getStellarNetworkContracts(network);
      const contract = new Asset(asset, net.usdcClassicIssuer).contractId(net.networkPassphrase);
      const sender = StrKey.encodeContract(new Uint8Array(32).fill(48));
      const recipient = StrKey.encodeContract(new Uint8Array(32).fill(91));
      const escrow = Keypair.random();
      const sponsor = Keypair.random();
      const amountMinor = '52000000';
      const funding = new TransactionBuilder(new Account(sponsor.publicKey(), '2'), {
        fee: BASE_FEE,
        networkPassphrase: net.networkPassphrase,
      })
        .addOperation(
          Operation.invokeHostFunction({
            func: buildUsdcSacTransferHostFunction({
              tokenContract: contract,
              fromAddress: sender,
              toAddress: escrow.publicKey(),
              amountStroops: amountMinor,
            }),
            auth: [],
          })
        )
        .setTimeout(90)
        .build();
      funding.sign(sponsor);
      const fundingHash = Buffer.from(funding.hash()).toString('hex');
      const env = {
        DB: d1,
        APPROVAL_CONTINUATION_SECRET: 'local-claim-retry-test',
        PASILLO_WALLET_ORIGIN: origin,
        STELLAR_WEBHOOK_SECRET: 'test-secret',
        STELLAR_CLAIM_ESCROW_SECRET: escrow.secret(),
        STELLAR_CLAIM_ESCROW_ADDRESS: escrow.publicKey(),
        STELLAR_HORIZON_URL: 'https://horizon.example',
        STELLAR_SOROBAN_RPC_URL: 'https://soroban.example',
      };
      let signedStore = store;
      let sponsored:
        | { hash: string; envelope_xdr: string; ledger: number; successful: boolean }
        | undefined;
      const sent: string[] = [];
      const fetchImpl = (async (url: RequestInfo | URL, init?: RequestInit) => {
        if (
          sponsored &&
          String(url) === env.STELLAR_HORIZON_URL + '/transactions/' + sponsored.hash
        )
          return Response.json(sponsored);
        if (String(url) === env.STELLAR_HORIZON_URL + '/transactions/' + fundingHash)
          return Response.json({
            successful: true,
            hash: fundingHash,
            ledger: 500,
            envelope_xdr: funding.toXdr(),
          });
        if (String(url) === env.STELLAR_HORIZON_URL + '/accounts/' + escrow.publicKey())
          return Response.json({
            account_id: escrow.publicKey(),
            sequence: String(234 + sent.length),
          });
        if (String(url) === env.STELLAR_SOROBAN_RPC_URL + '/') {
          const body = JSON.parse(String(init?.body));
          expect(body.method).toBe('simulateTransaction');
          return Response.json({
            jsonrpc: '2.0',
            id: body.id,
            result: {
              latestLedger: 550,
              minResourceFee: '145000',
              transactionData: new SorobanDataBuilder()
                .setResourceFee('145000')
                .build()
                .toXdr('base64'),
              results: [{ xdr: xdr.ScVal.scvVoid().toXdr('base64'), auth: [] }],
            },
          });
        }
        if (String(url) === env.STELLAR_HORIZON_URL + '/transactions' && init?.method === 'POST') {
          const tx = new Transaction(
            new URLSearchParams(String(init.body)).get('tx') ?? '',
            net.networkPassphrase
          );
          expect(escrow.verify(tx.hash(), tx.signatures[0]!.signature)).toBe(true);
          const hash = Buffer.from(tx.hash()).toString('hex');
          expect((await signedStore.getClaimablePaymentLink('link'))?.claimTxHash).toBe(hash);
          const op = tx.operations[0]!;
          if (op.type !== 'invokeHostFunction' || op.func.type !== 'hostFunctionTypeInvokeContract')
            throw new Error('Expected transfer');
          const dest = op.func.invokeContract.args[1]!;
          expect(dest.toXdr('base64')).toBe(
            new Address(returning ? sender : recipient).toScVal().toXdr('base64')
          );
          if (mode.endsWith('sponsor_push')) {
            const bump = TransactionBuilder.buildFeeBumpTransaction(
              sponsor.publicKey(),
              '200',
              tx,
              net.networkPassphrase
            );
            bump.sign(sponsor);
            sponsored = {
              hash: Buffer.from(bump.hash()).toString('hex'),
              envelope_xdr: bump.toXDR(),
              ledger: 551,
              successful: true,
            };
          }
          sent.push(hash);
          if (delayed) throw new Error('Reply lost');
          return Response.json({ hash, successful: true, ledger: 551 });
        }
        throw new Error(
          'Unexpected network operation at ' +
            new URL(url instanceof Request ? url.url : String(url)).hostname
        );
      }) as typeof fetch;
      const notifications: string[] = [];
      const makeApp = () =>
        createApiApp({
          store,
          fetchImpl,
          liveRpc: false,
          async sendWhatsAppReceiptImpl({ to }) {
            notifications.push(to);
            return { ok: true, status: 200, responseBody: {} };
          },
        });
      const app = makeApp();
      const login = async (customerId: string, whatsappUserId: string, stellarAddress: string) => {
        const workspaceId = 'workspace_' + customerId;
        await store.upsertCustomerWallet({
          customerId,
          workspaceId,
          whatsappUserId,
          displayName: null,
          holdings: [],
          stellarNetwork: network,
          stellarAddress,
          stellarDeployed: true,
          arcNetwork: 'arc-testnet',
          arcAddress: '',
          arcDeployed: false,
          passkeyCredentialId: 'key-' + customerId,
          passkeyPublicKeySpki: 'spki',
          passkeyRpId: 'wallet.example',
          passkeyCounter: 0,
        });
        await enableReceipts(store, customerId);
        const code = await walletLoginIssuer(
          walletSessionConfig({ DB: d1, PASILLO_WALLET_ORIGIN: origin })!,
          store,
          () => new Date()
        )({ customerId, workspaceId, whatsappUserId, messageId: crypto.randomUUID() });
        const signed = await app.request(
          '/v1/wallet/session',
          {
            method: 'POST',
            headers: { origin, 'content-type': 'application/json' },
            body: JSON.stringify({ code }),
          },
          env
        );
        expect(signed.status).toBe(200);
        return signed.headers.get('set-cookie')!.split(';')[0]!;
      };
      const senderCookie = await login('sender', '15550100400', sender);
      const cookie = await login('recipient', '15550100401', recipient);
      const linkHistory = async (session: string) => {
        const response = await makeApp().request(
          '/v1/wallet/activity?kind=link',
          { headers: { origin, cookie: session } },
          env
        );
        return ((await response.json()) as ActivityPage).activity;
      };
      const code =
        mode === 'direct' || mode.endsWith('funding_rebid')
          ? claimCode(env.APPROVAL_CONTINUATION_SECRET, {
              id: 'link',
              senderCustomerId: 'sender',
              txHash: fundingHash,
            })
          : crypto.randomUUID();
      await store.saveClaimablePaymentLink({
        id: 'link',
        workspaceId: 'workspace_sender',
        senderCustomerId: 'sender',
        recipientHint: '+15550100401',
        claimCodeHash: await hashSecretToken(code, 'pasillo:claim-link:v1'),
        status: 'funded',
        txHash: fundingHash,
        onchainEscrowId: escrow.publicKey(),
        assetCode: asset,
        currency: 'USD',
        amountCents: 520,
        expiresAt: new Date(Date.now() + 900000).toISOString(),
      });
      const pushEvent = (txHash: string, extra = {}) =>
        makeApp().request(
          '/v1/webhooks/stellar-events',
          {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-webhook-secret': 'test-secret' },
            body: JSON.stringify({
              network,
              events: [
                {
                  txHash,
                  contractId: contract,
                  asset,
                  from: escrow.publicKey(),
                  to: returning ? sender : recipient,
                  amountMinor,
                  logIndex: 0,
                  ledger: 551,
                  ...extra,
                },
              ],
            }),
          },
          env
        );
      const redeem = (cookie: string, fields = {}) =>
        makeApp().request(
          '/v1/claims/link/redeem',
          {
            method: 'POST',
            headers: { origin, cookie, 'content-type': 'application/json' },
            body: JSON.stringify({ code, ...fields }),
          },
          env
        );
      if (mode === 'direct') {
        const overview = () =>
          makeApp().request(
            '/v1/wallet/overview',
            { headers: { origin, cookie: senderCookie } },
            env
          );
        const original = (await store.getClaimablePaymentLink('link'))!;
        for (let i = 0; i < 51; i++)
          await store.saveClaimablePaymentLink({
            ...original,
            id: 'n' + i,
            kind: 'payment_request',
            createdAt: new Date(Date.now() + i + 10).toISOString(),
            claimCodeHash: 'history' + i,
            txHash: null,
            status: 'claimed',
          });
        const data = (await (await overview()).json()) as {
          links?: { id: string; url?: string }[];
        };
        expect(data.links?.find((l) => l.id === 'link')?.url).toBe(
          origin + '/wallet/#claim?id=link&code=' + code
        );
      }
      const checkPreview = (secret?: string) =>
        makeApp().request(
          '/v1/wallet/preview?kind=claimable_link&id=link',
          {
            method: secret ? 'POST' : 'GET',
            headers: { origin, cookie, 'content-type': 'application/json' },
            body: secret ? JSON.stringify({ code: secret }) : undefined,
          },
          env
        );
      expect((await checkPreview()).status).toBe(404);
      expect((await checkPreview('invalid-link')).status).toBe(404);
      expect(await (await checkPreview(code)).json()).toMatchObject({
        id: 'link',
        status: 'funded',
        currency: 'USD',
        amountCents: 520,
      });
      expect((await redeem('')).status).toBe(401);
      expect((await redeem(senderCookie)).status).toBe(403);
      expect((await redeem(cookie, { customerId: 'sender' })).status).toBe(400);
      expect(sent).toHaveLength(0);
      const expire = async (at: number) =>
        claimModule.returnExpiredClaim({
          store,
          env,
          linkId: 'link',
          now: () => new Date(at),
          fetchImpl,
        });
      const later = Date.now() + 1000000;
      if (mode.endsWith('funding_rebid')) {
        const createdAt = new Date().toISOString();
        const intent = {
          intentId: 'wint_claim_rebid',
          customerId: 'sender',
          lane: 'customer_self_custody',
          actionKind: 'claimable_payment_link',
          family: 'stellar',
          network,
          walletAddress: sender,
          asset,
          assetDecimals: 7,
          recipientAddress: escrow.publicKey(),
          beneficiaryId: 'link',
          amountMinor,
          feeMinor: '0',
          displayCurrency: 'USD',
          displayAmountCents: 520,
          displayFeeCents: 0,
          nonce: crypto.randomUUID(),
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          createdAt,
        } as const;
        const intentHash = await computeIntentHash(intent);
        await store.saveWalletApprovalSession({
          intentId: intent.intentId,
          workspaceId: 'workspace_sender',
          customerId: 'sender',
          sessionKind: 'claimable_link',
          approvalId: null,
          tokenHash: '1'.repeat(64),
          channelThreadId: null,
          recipientDisplayName: 'Recipient',
          bankDisplayName: 'Pasillo',
          destinationCity: '',
          prepared: {
            intent,
            intentHash,
            unsignedPayload: funding.toXDR(),
            payloadEncoding: 'soroban-auth-xdr',
            sponsorMode: 'oz-channels',
          },
          simulation: {
            ok: true,
            intentHash,
            estimatedFeeStroopsOrWei: '100',
            sponsorAbsorbsGas: true,
            expectedBalanceDeltaMinor: '-' + amountMinor,
            warnings: [],
            simulatedAt: createdAt,
          },
          steps: [],
          locale: 'es',
          createdAt,
          expiresAt: intent.expiresAt,
          consumedAt: createdAt,
          executionResult: {
            status: 'approved',
            network,
            txHash: fundingHash,
            blockOrLedger: 500,
            blockHash: 'e'.repeat(64),
            logIndex: 0,
            submission: {
              txHash: fundingHash,
              network,
              ledgerOrBlock: 500,
              status: 'confirmed',
              intentId: intent.intentId,
              intentHash,
            },
            claimableLink: await store.getClaimablePaymentLink('link'),
          },
        });
        const bid = TransactionBuilder.buildFeeBumpTransaction(
          escrow.publicKey(),
          '300',
          funding,
          net.networkPassphrase
        );
        bid.sign(escrow);
        const hash = Buffer.from(bid.hash()).toString('hex');
        sponsored = { hash, envelope_xdr: bid.toXDR(), ledger: 501, successful: true };
        const fund = (txHash: string, extra = {}) =>
          pushEvent(txHash, {
            from: sender,
            to: escrow.publicKey(),
            ledger: txHash === hash ? 501 : 500,
            ledgerHash: (txHash === hash ? 'f' : 'e').repeat(64),
            ...extra,
          });
        const status = async () => (await store.getClaimablePaymentLink('link'))?.status;
        expect((await fund(fundingHash)).status).toBe(200);
        const last = mode.includes('remove_last');
        if (!last) {
          expect((await fund(fundingHash, { removed: true })).status).toBe(200);
          expect(await status()).toBe('funding_reversed');
        }
        const winner = () => fund(hash, { logIndex: 3 });
        if (last)
          expect(
            (await fund(hash, { ledger: 499, ledgerHash: 'c'.repeat(64), logIndex: 1 })).status
          ).toBe(200);
        if (returning) expect((await winner()).status).toBe(200);
        const res = await makeApp().request(
          '/v1/webhooks/stellar-events',
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-webhook-secret': env.STELLAR_WEBHOOK_SECRET,
            },
            body: JSON.stringify({
              kind: 'stellar_tx',
              network,
              transaction_hash: hash,
              inner_transaction_hash: fundingHash,
              account: sponsor.publicKey(),
              fee_account: escrow.publicKey(),
              successful: true,
              ledger_sequence: 501,
              ledger_hash: 'f'.repeat(64),
              _gs_op: 'i',
            }),
          },
          { ...env, STELLAR_RECEIPT_ACCOUNTS: sponsor.publicKey() }
        );
        expect(res.status, await res.text()).toBe(200);
        if (last) {
          if (!returning) expect((await winner()).status).toBe(200);
          expect(await status()).toBe('funded');
          expect((await fund(fundingHash, { removed: true })).status).toBe(200);
        } else if (!returning) {
          expect(await status()).toBe('funding_reversed');
          expect((await redeem(cookie)).status).toBe(409);
          expect((await fund(hash, { amountMinor: '51000000', logIndex: 8 })).status).toBe(200);
          expect(await status()).toBe('funding_reversed');
          expect((await winner()).status).toBe(200);
        }
        expect(await store.getClaimablePaymentLink('link')).toMatchObject({
          status: 'funded',
          txHash: hash,
        });
        expect(
          (await store.getWalletApprovalSession(intent.intentId))?.executionResult
        ).toMatchObject({
          status: 'approved',
          txHash: hash,
          claimableLink: { txHash: hash },
          submission: { txHash: hash },
        });
        expect(await store.walletSpendSince('sender', new Date(0).toISOString())).toBe(520);
        expect(
          (
            await store.listWalletCashflowByTransaction({
              network,
              txHash: hash,
              customerId: 'sender',
            })
          ).find((r) => r.logIndex === 3)
        ).toMatchObject({ kind: 'swap_neutral', referenceId: 'link' });
        const reshare = await makeApp().request(
          '/v1/wallet/overview',
          { headers: { origin, cookie: senderCookie } },
          env
        );
        const data = (await reshare.json()) as { links: { id: string; url?: string }[] };
        expect(data.links.find((item) => item.id === 'link')?.url).toBe(
          origin + '/wallet/#claim?id=link&code=' + code
        );
        expect(sent).toHaveLength(0);
      }
      if (mode.endsWith('replacement')) {
        const fund = (extra = {}) =>
          pushEvent(fundingHash, { from: sender, to: escrow.publicKey(), ledger: 544, ...extra });
        const status = async () => (await store.getClaimablePaymentLink('link'))?.status;
        const proof = () =>
          store.listWalletCashflowByTransaction({
            network,
            txHash: fundingHash,
            customerId: 'sender',
          });
        expect((await fund()).status).toBe(200);
        await fund({ removed: true });
        expect(await status()).toBe('funding_reversed');
        expect(await proof()).toHaveLength(0);
        expect((await redeem(cookie)).status).toBe(409);
        await fund({ ledger: 545, to: Keypair.random().publicKey() });
        await fund({ ledger: 546, amountMinor: '51000000' });
        await fund();
        expect(await status()).toBe('funding_reversed');
        expect(sent).toHaveLength(0);
        await fund({ ledger: 547 });
        await fund({ ledger: 547 });
        await fund({ removed: true });
        expect(await status()).toBe('funded');
        expect(await proof()).toMatchObject([
          {
            referenceId: 'link',
            kind: 'swap_neutral',
            direction: 'outflow',
            logIndex: 0,
            blockOrLedger: 547,
          },
        ]);
        expect(await linkHistory(senderCookie)).toMatchObject([
          { status: 'waiting', flow: 'out', amountCents: -520 },
        ]);
        expect(await linkHistory(cookie)).toEqual([]);
      }
      if (returning) {
        expect((await expire(Date.now())).status).toBe(409);
        expect(sent).toHaveLength(0);
        await store.updateClaimablePaymentLinkStatus('link', {
          expiresAt: new Date(Date.now() - 1000).toISOString(),
        });
        expect((await redeem(cookie)).status).toBe(409);
      }
      if (mode === 'expiry_failed_push' || mode === 'expiry_failed_then_confirm') {
        const kv = new Map<string, string>();
        let alarm: number | undefined,
          skip = false;
        const actor = new ClaimReturns(
          {
            storage: {
              kv: { get: (key) => kv.get(key), put: (key, value) => void kv.set(key, value) },
              async setAlarm(at) {
                if (skip) throw Error('Alarm service unavailable');
                alarm = at;
              },
            },
          },
          env
        );
        const binding = { idFromName: (id: string) => id, get: () => actor };
        const link = async () => (await store.getClaimablePaymentLink('link'))!;
        const fire = async () => {
          expect(alarm).toBeDefined();
          alarm = undefined;
          const previous = globalThis.fetch;
          try {
            globalThis.fetch = fetchImpl;
            await actor.alarm();
          } finally {
            globalThis.fetch = previous;
          }
        };
        const push = (i: number, successful = false) =>
          makeApp().request(
            '/v1/webhooks/stellar-events',
            {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                'x-webhook-secret': env.STELLAR_WEBHOOK_SECRET,
              },
              body: JSON.stringify({
                kind: 'stellar_tx',
                network,
                transaction_hash: sent[i],
                account: escrow.publicKey(),
                successful,
                ledger_sequence: 551 + i,
                ledger_hash: 'b'.repeat(64),
                _gs_op: 'i',
              }),
            },
            { ...env, STELLAR_RECEIPT_ACCOUNTS: escrow.publicKey(), CLAIM_RETURNS: binding }
          );
        await scheduleClaimReturn({ CLAIM_RETURNS: binding }, await link());
        await fire();
        expect(await link()).toMatchObject({ status: 'returning', claimTxHash: sent[0] });
        expect(alarm).toBeUndefined();
        if (mode === 'expiry_failed_then_confirm') {
          skip = true;
          expect((await push(0)).status).toBeGreaterThanOrEqual(500);
          expect((await link()).claimTxHash).toBe(sent[0]!);
          skip = false;
        }
        expect((await push(0)).status).toBe(200);
        expect(await link()).toMatchObject({ status: 'funded', claimTxHash: null });
        const retry = alarm;
        expect(retry).toBeDefined();
        expect((await push(0)).status).toBe(200);
        expect(alarm).toBe(retry);
        expect(sent).toHaveLength(1);
        await fire();
        expect(sent).toHaveLength(2);
        expect(sent[1]).not.toBe(sent[0]);
        expect((await push(0)).status).toBe(200);
        expect((await link()).claimTxHash).toBe(sent[1]!);
        const success = mode === 'expiry_failed_then_confirm';
        expect((await push(1, success)).status).toBe(200);
        expect((await push(1, success)).status).toBe(200);
        expect((await link()).status).toBe(success ? 'returned' : 'funded');
        if (!success) {
          await fire();
          expect(sent).toHaveLength(3);
          expect((await push(2, true)).status).toBe(200);
          expect((await link()).status).toBe('returned');
        }
        await scheduleClaimReturn({ CLAIM_RETURNS: binding }, await link());
        expect(alarm).toBeUndefined();
        return;
      }
      if (mode === 'expiry_alarm') {
        const wrangler = Bun.resolveSync('wrangler', import.meta.dir);
        const { Miniflare, convertV4MiniflareOptions } = await import(
          Bun.resolveSync('miniflare', wrangler)
        );
        const { build } = await import(Bun.resolveSync('esbuild', wrangler));
        const { outputFiles } = await build({
          stdin: {
            contents: `
            import {ClaimReturns} from './claim-expiry';
            export class CheckReturn extends ClaimReturns {
              constructor(state,env){super(state,env);this.alarms=state.storage}
              async fetch(request) {
               if (new URL(request.url).hostname !== 'fixture.internal')return super.fetch(request);
               const at=await this.alarms.getAlarm();
               if(request.method==='POST'){await this.alarms.deleteAlarm();Date.now=()=>at+1;await super.alarm();}
               return Response.json({at});
              }
            }
            export default {fetch(){return new Response(null,{status:404})}};
          `,
            resolveDir: import.meta.dir,
            loader: 'ts',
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
        const { DB: _, ...bindings } = env;
        const mf = new Miniflare(
          convertV4MiniflareOptions({
            modules: true,
            cf: false,
            script: outputFiles[0].text,
            compatibilityDate: '2026-03-01',
            compatibilityFlags: ['nodejs_compat'],
            d1Databases: ['DB'],
            bindings: { ...bindings, STELLAR_NETWORK: network },
            durableObjects: { CLAIM_RETURNS: { className: 'CheckReturn', useSQLite: true } },
            outboundService: async (req: Request) =>
              fetchImpl(req.url, { method: req.method, body: await req.text() }),
          })
        );
        try {
          const db = await mf.getD1Database('DB');
          await ensureD1Schema(db);
          signedStore = createD1HarnessStore(db);
          const owner = (await store.getCustomerWallet('sender'))!;
          await signedStore.upsertCustomerWallet({ ...owner, holdings: [] });
          const link = await signedStore.saveClaimablePaymentLink({
            ...(await store.getClaimablePaymentLink('link'))!,
            expiresAt: new Date(later).toISOString(),
          });
          const namespace = await mf.getDurableObjectNamespace('CLAIM_RETURNS');
          let stub: { fetch: (url: string, init: RequestInit) => Promise<Response> };
          const objects = {
            idFromName: (name: string) => namespace.idFromName(name),
            get(id: unknown) {
              const instance = namespace.get(id);
              stub = instance;
              return {
                async fetch(request: Request) {
                  return instance.fetch(request.url, {
                    method: request.method,
                    body: await request.text(),
                  });
                },
              };
            },
          };
          const inspect = async (method: string) =>
            (
              (await (await stub.fetch('https://fixture.internal/', { method })).json()) as {
                at: number | null;
              }
            ).at;
          await scheduleClaimReturn({ CLAIM_RETURNS: objects }, link);
          await scheduleClaimReturn({ CLAIM_RETURNS: objects }, link);
          expect(await inspect('GET')).toBe(later);
          expect(sent).toEqual([]);
          await inspect('POST');
          expect(await inspect('GET')).toBeNull();
          expect(sent).toHaveLength(1);
          expect((await signedStore.getClaimablePaymentLink(link.id))?.status).toBe('returned');
          expect(
            await signedStore.listWalletCashflowByTransaction({ network, txHash: sent[0]! })
          ).toMatchObject([{ customerId: 'sender', kind: 'swap_neutral' }]);
          await scheduleClaimReturn({ CLAIM_RETURNS: objects }, link);
          expect(await inspect('GET')).toBeNull();
        } finally {
          await mf.dispose();
        }
        return;
      }
      if (mode === 'expiry_retry') {
        const retry = (session: string, key = crypto.randomUUID(), extra = {}) =>
          makeApp().request(
            '/v1/wallet/actions',
            {
              method: 'POST',
              headers: {
                origin,
                cookie: session,
                'content-type': 'application/json',
                'idempotency-key': key,
              },
              body: JSON.stringify({ kind: 'return_link', id: 'link', ...extra }),
            },
            env
          );
        expect((await retry(cookie)).status).toBe(404);
        expect(
          (await retry(senderCookie, crypto.randomUUID(), { address: recipient })).status
        ).toBe(400);
        expect(sent).toEqual([]);
        const key = crypto.randomUUID();
        expect(await (await retry(senderCookie, key)).json()).toMatchObject({
          ok: true,
          status: 'returned',
        });
        expect(await (await retry(senderCookie, key)).json()).toMatchObject({
          ok: true,
          status: 'returned',
        });
        expect((await retry(senderCookie)).status).toBe(409);
        expect(sent).toHaveLength(1);
        return;
      }
      const results = returning
        ? await Promise.all([expire(later), expire(later)])
        : await Promise.all([redeem(cookie), redeem(cookie)]);
      expect(results.map((r) => r.status).sort()).toEqual([!delayed ? 200 : 202, 409]);
      expect(sent).toHaveLength(1);
      if (mode.endsWith('sponsor_push')) {
        const result = sponsored!;
        const pushReceipt = (op: string, block = 'b', source = result) =>
          makeApp().request(
            '/v1/webhooks/stellar-events',
            {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                'x-webhook-secret': env.STELLAR_WEBHOOK_SECRET,
              },
              body: JSON.stringify({
                kind: 'stellar_tx',
                network,
                transaction_hash: source.hash,
                inner_transaction_hash: sent[0],
                account: escrow.publicKey(),
                fee_account: sponsor.publicKey(),
                successful: true,
                ledger_sequence: source.ledger,
                ledger_hash: block.repeat(64),
                _gs_op: op,
              }),
            },
            { ...env, STELLAR_RECEIPT_ACCOUNTS: escrow.publicKey() }
          );
        const txHash = result.hash;
        const rows = () => store.listWalletCashflowByTransaction({ network, txHash });
        expect((await pushReceipt('i')).status).toBe(200);
        expect((await pushReceipt('u')).status).toBe(200);
        expect(await store.getClaimablePaymentLink('link')).toMatchObject({
          status: returning ? 'returned' : 'claimed',
          claimTxHash: txHash,
        });
        expect(await rows()).toHaveLength(returning ? 1 : 2);
        expect((await pushEvent(txHash, { ledgerHash: 'b'.repeat(64) })).status).toBe(200);
        expect(await rows()).toHaveLength(returning ? 1 : 2);
        expect(
          await store.listWalletCashflowByTransaction({ network, txHash: sent[0]! })
        ).toHaveLength(0);
        expect((await pushReceipt('d')).status).toBe(200);
        expect((await pushReceipt('i')).status).toBe(200);
        expect(await rows()).toHaveLength(0);
        expect(await store.getClaimablePaymentLink('link')).toMatchObject({
          status: returning ? 'return_reversed' : 'reversed',
        });
        expect((await pushReceipt('i', 'c')).status).toBe(200);
        expect(await rows()).toHaveLength(returning ? 1 : 2);
        expect(await store.getClaimablePaymentLink('link')).toMatchObject({
          status: returning ? 'returned' : 'claimed',
        });
        const original = TransactionBuilder.fromXdr(result.envelope_xdr, net.networkPassphrase);
        if (!('innerTransaction' in original)) throw new Error('Missing fee wrapper');
        const replacement = TransactionBuilder.buildFeeBumpTransaction(
          sponsor.publicKey(),
          '300',
          original.innerTransaction,
          net.networkPassphrase
        );
        replacement.sign(sponsor);
        const nextHash = Buffer.from(replacement.hash()).toString('hex');
        const next = {
          hash: nextHash,
          envelope_xdr: replacement.toXDR(),
          ledger: 552,
          successful: true,
        };
        sponsored = next;
        if (returning) expect((await pushReceipt('i', 'd', next)).status).toBe(200);
        expect((await pushReceipt('d', 'c')).status).toBe(200);
        if (!returning) expect((await pushReceipt('i', 'd', next)).status).toBe(200);
        expect(await store.getClaimablePaymentLink('link')).toMatchObject({
          status: returning ? 'returned' : 'claimed',
          claimTxHash: nextHash,
        });
        expect(await rows()).toHaveLength(0);
        expect(
          await store.listWalletCashflowByTransaction({ network, txHash: nextHash })
        ).toHaveLength(returning ? 1 : 2);
        expect((await pushReceipt('d', 'c')).status).toBe(200);
        expect((await pushReceipt('u', 'd', next)).status).toBe(200);
        expect(await store.getClaimablePaymentLink('link')).toMatchObject({
          status: returning ? 'returned' : 'claimed',
          claimTxHash: nextHash,
        });
        const events = await store.listAuditEvents('workspace_sender');
        expect(
          events.filter(
            (event) =>
              event.action === (returning ? 'claimable_link.returned' : 'claimable_link.claimed')
          )
        ).toHaveLength(1);
        expect(sent).toHaveLength(1);
        return;
      }
      const txHash = sent[0]!;
      const rows = () => store.listWalletCashflowByTransaction({ network, txHash });
      expect(await rows()).toHaveLength(delayed ? 0 : returning ? 1 : 2);
      const push = (extra = {}) => pushEvent(txHash, extra);
      const first = await push();
      expect(await first.json()).toMatchObject({ ok: true });
      expect((await push()).status).toBe(200);
      if (returning) {
        expect((await store.getClaimablePaymentLink('link'))?.status).toBe('returned');
        expect(await rows()).toMatchObject([
          {
            customerId: 'sender',
            kind: 'swap_neutral',
            direction: 'inflow',
            amountDisplayCents: 520,
          },
        ]);
        expect(await linkHistory(senderCookie)).toMatchObject([
          { status: 'returned', flow: 'self', amountCents: 520 },
        ]);
        expect((await expire(later)).status).toBe(409);
        await push({ removed: true });
        expect(await rows()).toEqual([]);
        expect((await store.getClaimablePaymentLink('link'))?.status).toBe('return_reversed');
        expect(await linkHistory(senderCookie)).toMatchObject([{ status: 'waiting' }]);
        expect((await expire(later)).status).toBe(409);
        await push({ ledger: 567 });
        expect((await store.getClaimablePaymentLink('link'))?.status).toBe('returned');
        expect(sent).toHaveLength(1);
        return;
      }
      expect((await store.getClaimablePaymentLink('link'))?.status).toBe('claimed');
      expect((await rows()).map((row) => row.kind).sort()).toEqual([
        'income_inflow',
        'spending_outflow',
      ]);
      expect(notifications).toEqual(['15550100401']);
      const gave = await linkHistory(senderCookie);
      const claimed = { status: 'completed', reference: gave[0]?.reference };
      expect(gave).toMatchObject([{ ...claimed, flow: 'out', amountCents: -520 }]);
      expect(await linkHistory(cookie)).toMatchObject([
        { ...claimed, flow: 'in', amountCents: 520 },
      ]);
      expect(await (await checkPreview()).json()).toMatchObject({ status: 'claimed' });
      expect((await redeem(cookie)).status).toBe(409);
      expect((await push({ removed: true })).status).toBe(200);
      expect(await rows()).toHaveLength(0);
      expect((await store.getClaimablePaymentLink('link'))?.status).toBe('reversed');
      expect(await linkHistory(cookie)).toMatchObject([{ status: 'failed' }]);
      expect(sent).toHaveLength(1);
    } finally {
      close();
    }
  },
  60_000
);
