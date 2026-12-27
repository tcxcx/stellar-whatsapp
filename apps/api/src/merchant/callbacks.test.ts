import { expect, test } from 'bun:test';
import {
  createD1HarnessStore,
  ensureD1Schema,
  stageMerchantRefund,
  releaseMerchantRefund,
} from '@stellar-whatsapp/db';
import { verifyHmacPayload } from '@stellar-whatsapp/harness';
import { bundledWorker } from '../testing/worker';
import { dispatchMerchantWebhooks } from './callbacks';

const worker = `
import { MerchantCallbacks } from './callbacks';
export class CheckDelivery extends MerchantCallbacks {
  constructor(state,env){
    super(state,env);
    this.storage=state.storage;
  }
  async fetch(req){
    if(new URL(req.url).hostname!=='fixture.internal')return super.fetch(req);
    if(req.method==='POST'){
      await this.storage.deleteAlarm();
      await super.alarm();
    }
    return Response.json({next:await this.storage.getAlarm(),finished:this.storage.kv.get('delivery')==='finished'});
  }
}
export default {fetch(){return new Response(null,{status:404})}};
`;

test('a real Workers alarm accepts one delivery, retries a failed POST without another payment event, and retires stale endpoints', async () => {
  const { Miniflare, convertV4MiniflareOptions, script } = await bundledWorker(
    worker,
    import.meta.dir
  );
  const posts: { url: string; body: string; headers: Headers }[] = [];
  let queue = Promise.withResolvers<void>();
  let status = 503;
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      cf: false,
      script,
      compatibilityDate: '2026-03-01',
      compatibilityFlags: ['nodejs_compat'],
      d1Databases: ['DB'],
      durableObjects: { MERCHANT_CALLBACKS: { className: 'CheckDelivery', useSQLite: true } },
      outboundService: async (req: Request) => {
        posts.push({ url: req.url, body: await req.text(), headers: new Headers(req.headers) });
        queue.resolve();
        return new Response(null, {
          status,
          headers: { location: 'https://other.example/outbound' },
        });
      },
    })
  );
  try {
    const db = await mf.getD1Database('DB');
    await ensureD1Schema(db);
    const store = createD1HarnessStore(db);
    const space = await mf.getDurableObjectNamespace('MERCHANT_CALLBACKS');
    let stub: { fetch(url: string, init: RequestInit): Promise<Response> } | undefined;
    const env = {
      DB: db,
      MERCHANT_CALLBACKS: {
        idFromName: (name: string) => space.idFromName(name),
        get(id: unknown) {
          const target = space.get(id);
          stub = target;
          return {
            async fetch(request: Request) {
              return target.fetch(request.url, { method: 'POST', body: await request.text() });
            },
          };
        },
      },
    };
    const control = async (run = false) => {
      const res = await stub!.fetch('https://fixture.internal/', { method: run ? 'POST' : 'GET' });
      return (await res.json()) as { next: number | null; finished: boolean };
    };
    const registration = {
      workspaceId: 'shop',
      url: 'https://merchant.example/callback',
      signingSecret: crypto.randomUUID(),
      events: ['charge.cancelled'],
    };
    const hook = await store.upsertMerchantWebhook(registration);
    const cancel = async () => {
      const open = await store.createMerchantCharge({
        workspaceId: 'shop',
        merchantCustomerId: 'merchant',
        mode: 'payment_link',
        concept: 'Coffee',
        currency: 'USD',
        amountCents: 1525,
        fixedAmount: true,
        payUrl: 'private',
        stellarUri: 'private',
      });
      const charge = (await store.cancelMerchantChargeAtomic(open.id, new Date().toISOString()))!;
      return () =>
        dispatchMerchantWebhooks({
          store,
          charge,
          env,
          nowDate: new Date(),
          event: 'charge.cancelled',
        });
    };
    const submit = await cancel();
    const outcomes = await Promise.all([submit(), submit()]);
    expect(outcomes[0]!.webhooks).toMatchObject([{ status: 202, ok: true }]);
    await queue.promise;
    expect((await control()).next).toBeGreaterThan(0);
    expect(posts).toHaveLength(1);
    status = 204;
    expect(await control(true)).toEqual({ next: null, finished: true });
    expect(posts).toHaveLength(2);
    const [first, second] = posts;
    expect(second!.body).toBe(first!.body);
    expect(first!.body).not.toMatch(/private|payer|merchantCustomerId|secret/i);
    expect(first!.headers.get('idempotency-key')).toEqual(JSON.parse(second!.body).id);
    expect(second!.headers.get('idempotency-key')).toEqual(first!.headers.get('idempotency-key'));
    expect(
      (
        await verifyHmacPayload(
          second!.body,
          second!.headers.get('x-pasillo-webhook-signature'),
          registration.signingSecret
        )
      ).ok
    ).toBe(true);
    await submit();
    expect((await control()).next).toBeNull();
    expect(posts).toHaveLength(2);
    queue = Promise.withResolvers<void>();
    status = 307;
    await (
      await cancel()
    )();
    await queue.promise;
    expect(await control()).toEqual({ next: null, finished: true });
    expect(posts).toHaveLength(3);
    status = 429;
    queue = Promise.withResolvers<void>();
    await (
      await cancel()
    )();
    await queue.promise;
    expect((await control()).next).toBeGreaterThan(0);
    await store.upsertMerchantWebhook({ ...registration, id: hook.id, active: false });
    expect(await control(true)).toEqual({ next: null, finished: true });
    expect(posts).toHaveLength(4);
    const subscribed = await store.upsertMerchantWebhook({
      ...registration,
      id: hook.id,
      active: true,
      events: ['charge.paid', 'charge.payment_reversed', 'charge.refund_cancelled'],
    });
    expect(subscribed.revision).toBeGreaterThan(hook.revision);
    const { id } = await store.createMerchantCharge({
      workspaceId: 'shop',
      merchantCustomerId: 'merchant',
      mode: 'payment_link',
      concept: 'Coffee',
      currency: 'USD',
      amountCents: 1525,
      fixedAmount: true,
      payUrl: 'private',
      stellarUri: 'private',
    });
    const txHash = 'c'.repeat(64);
    const nowIso = new Date().toISOString();
    const paid = await store.payMerchantChargeAtomic({
      id,
      txHash,
      payerAddress: 'buyer',
      paidAmountCents: 1525,
      nowIso,
      observation: { logIndex: 2, blockOrLedger: 45 },
    });
    if (!paid.ok) throw Error(paid.reason);
    queue = Promise.withResolvers<void>();
    await dispatchMerchantWebhooks({
      store,
      env,
      nowDate: new Date(),
      charge: paid.charge,
      event: 'charge.paid',
    });
    await queue.promise;
    expect((await control()).next).toBeGreaterThan(0);
    const staged = await stageMerchantRefund({
      store,
      charge: paid.charge,
      actorId: 'merchant',
      channel: 'web',
      now: new Date(),
    });
    expect(staged).toBeTruthy();
    const reversed = await store.transitionMerchantReceipt({
      id,
      leg: 'payment',
      txHash,
      kind: 'remove',
      location: { logIndex: 2, blockOrLedger: 45 },
      nowIso,
    });
    expect(reversed?.status).toBe('reversed');
    status = 204;
    expect(await control(true)).toEqual({ next: null, finished: true });
    expect(posts).toHaveLength(5);
    queue = Promise.withResolvers<void>();
    await dispatchMerchantWebhooks({
      store,
      env,
      nowDate: new Date(),
      charge: reversed!,
      event: 'charge.payment_reversed',
      revision: 1,
    });
    await queue.promise;
    expect(await control()).toEqual({ next: null, finished: true });
    expect(JSON.parse(posts[5]!.body)).toMatchObject({
      event: 'charge.payment_reversed',
      revision: 1,
      charge: { id, status: 'reversed' },
    });
    expect(posts[4]!.headers.get('idempotency-key')).not.toBe(
      posts[5]!.headers.get('idempotency-key')
    );
    const approval = staged!.approval;
    await store.decideApproval({
      workspaceId: 'shop',
      approvalId: approval.id,
      actorUserId: 'merchant',
      decision: 'cancelled',
    });
    const released = await releaseMerchantRefund(store, approval, new Date());
    expect(released?.status).toBe('reversed');
    status = 503;
    await dispatchMerchantWebhooks({
      store,
      env,
      nowDate: new Date(),
      charge: released!,
      approvalId: approval.id,
      event: 'charge.refund_cancelled',
    });
    await control(true);
    expect(posts.length).toBeGreaterThan(6);
    expect(JSON.parse(posts.at(-1)!.body)).toMatchObject({
      event: 'charge.refund_cancelled',
      charge: { id, status: 'reversed' },
    });
    const beforeRestore = posts.length;
    const restored = await store.transitionMerchantReceipt({
      id,
      leg: 'payment',
      kind: 'observe',
      txHash,
      location: { blockOrLedger: 49, logIndex: 2 },
      nowIso: new Date().toISOString(),
    });
    expect(restored?.status).toBe('paid');
    expect(await control(true)).toEqual({ next: null, finished: true });
    expect(posts.length).toBe(beforeRestore);
  } finally {
    await mf.dispose();
  }
}, 15_000);
