import { bundledWorker } from '../testing/worker';
import { describe, expect, test } from 'bun:test';
import {
  createD1HarnessStore,
  createMemoryHarnessStore,
  ensureD1Schema,
  stageMerchantRefund,
  type HarnessStore,
  type MerchantChargeRecord,
} from '@stellar-whatsapp/db';
import { signHmacPayload } from '@stellar-whatsapp/harness';
import { createSqliteBackedD1Shim } from '../../../../packages/db/src/d1-test-shim';
import { merchantReport, setMerchantReportSchedule } from './reports';
import { createMerchantApp, merchantSignaturePayload } from './routes';

const owner = { workspaceId: 'bakery', customerId: 'owner' };
const ownerWallet = {
  ...owner,
  whatsappUserId: '15550100001',
  displayName: 'Bakery',
  stellarNetwork: 'stellar-testnet',
  stellarAddress: 'C1',
  stellarDeployed: true,
  arcNetwork: 'arc-testnet',
  arcAddress: '',
  arcDeployed: false,
  passkeyCredentialId: 'cred',
  passkeyPublicKeySpki: 'spki',
  passkeyRpId: 'wallet.example',
  passkeyCounter: 0,
  holdings: [],
} as const;
const fromIso = '2028-02-29T00:00:00.000Z';
const toIso = '2028-02-29T23:59:59.999Z';
const scope = { merchantCustomerId: owner.customerId, fromIso, toIso };

async function sale(
  store: HarnessStore,
  paidAt: string,
  cents: number,
  extra: Partial<
    Pick<
      MerchantChargeRecord,
      'currency' | 'merchantCustomerId' | 'workspaceId' | 'branchId' | 'registerId'
    >
  > = {}
) {
  const charge = await store.createMerchantCharge({
    workspaceId: owner.workspaceId,
    merchantCustomerId: owner.customerId,
    mode: 'dynamic_qr',
    amountCents: cents,
    concept: 'Bread',
    currency: 'USD',
    branchId: 'north',
    registerId: 'front',
    createdAt: '2028-02-01T09:00:00.000Z',
    payUrl: '/pay',
    stellarUri: '',
    ...extra,
  });
  const result = await store.payMerchantChargeAtomic({
    id: charge.id,
    paidAmountCents: cents,
    txHash: crypto.randomUUID(),
    payerAddress: 'buyer',
    nowIso: paidAt,
  });
  if (!result.ok) throw new Error(result.reason);
  return result.charge;
}

async function refund(store: HarnessStore, charge: MerchantChargeRecord, at?: string) {
  const staged = await stageMerchantRefund({
    store,
    charge,
    actorId: owner.customerId,
    channel: 'web',
    now: new Date(at ?? toIso),
  });
  if (!staged) throw new Error('Expected a refundable charge');
  if (!at) return staged.charge;
  await store.decideApproval({
    workspaceId: charge.workspaceId,
    actorUserId: owner.customerId,
    approvalId: staged.approval.id,
    decision: 'approved',
    now: new Date(at),
  });
  const settled = await store.completeMerchantChargeRefund(charge.id, crypto.randomUUID(), at);
  if (!settled) throw new Error('Expected an approved refund');
  return settled;
}

for (const backend of ['memory', 'D1']) {
  describe(backend + ' merchant reports', () => {
    test('a removed payment or refund changes only its own leg, even after more than one page of sales', async () => {
      const db = createSqliteBackedD1Shim();
      try {
        await ensureD1Schema(db.d1);
        const store =
          backend === 'memory' ? createMemoryHarnessStore() : createD1HarnessStore(db.d1);
        const charge = await refund(store, await sale(store, fromIso, 360), toIso);
        await Promise.all(Array.from({ length: 101 }, () => sale(store, fromIso, 200)));
        const change = async (leg: 'payment' | 'refund', kind: 'observe' | 'remove') => {
          await store.transitionMerchantReceipt({
            id: charge.id,
            kind,
            leg,
            nowIso: toIso,
            location: { logIndex: 0 },
            txHash: (leg === 'payment' ? charge.txHash : charge.refundTxHash)!,
          });
          return store.merchantSales(owner.workspaceId, scope);
        };
        expect(await change('payment', 'remove')).toEqual([
          {
            currency: 'USD',
            grossCents: 20200,
            refundCents: 360,
            netCents: 19840,
            salesCount: 101,
            refundCount: 1,
          },
        ]);
        expect(await change('refund', 'remove')).toEqual([
          {
            currency: 'USD',
            grossCents: 20200,
            refundCents: 0,
            netCents: 20200,
            salesCount: 101,
            refundCount: 0,
          },
        ]);
        expect(await change('payment', 'observe')).toEqual([
          {
            currency: 'USD',
            grossCents: 20560,
            refundCents: 0,
            netCents: 20560,
            salesCount: 102,
            refundCount: 0,
          },
        ]);
        expect(await change('refund', 'observe')).toEqual([
          {
            currency: 'USD',
            grossCents: 20560,
            refundCents: 360,
            netCents: 20200,
            salesCount: 102,
            refundCount: 1,
          },
        ]);
      } finally {
        db.close();
      }
    });
    test('gross and refunds use their own UTC settlement dates across registers, branches and currencies', async () => {
      const db = createSqliteBackedD1Shim();
      try {
        await ensureD1Schema(db.d1);
        const store =
          backend === 'memory' ? createMemoryHarnessStore() : createD1HarnessStore(db.d1);
        const previous = await sale(store, '2028-02-28T23:59:59.999Z', 950);
        await refund(store, previous, fromIso);
        await refund(store, await sale(store, fromIso, 120), '2028-03-01T00:00:00.000Z');
        await refund(store, await sale(store, toIso, 225, { branchId: 'south' }));
        await refund(store, await sale(store, fromIso, 480, { currency: 'EUR' }), toIso);
        await sale(store, toIso, 200, { currency: 'EUR', registerId: 'patio' });
        await sale(store, '2028-03-01T00:00:00.000Z', 5000);
        await sale(store, toIso, 5000, { merchantCustomerId: 'other' });
        await sale(store, toIso, 5000, { workspaceId: 'other' });
        expect(await store.merchantSales(owner.workspaceId, scope)).toEqual([
          {
            currency: 'EUR',
            grossCents: 680,
            refundCents: 480,
            netCents: 200,
            salesCount: 2,
            refundCount: 1,
          },
          {
            currency: 'USD',
            grossCents: 345,
            refundCents: 950,
            netCents: -605,
            salesCount: 2,
            refundCount: 1,
          },
        ]);
        expect(
          await store.merchantSales(owner.workspaceId, {
            ...scope,
            branchId: 'north',
            registerId: 'front',
          })
        ).toEqual([
          {
            currency: 'EUR',
            grossCents: 480,
            refundCents: 480,
            netCents: 0,
            salesCount: 1,
            refundCount: 1,
          },
          {
            currency: 'USD',
            grossCents: 120,
            refundCents: 950,
            netCents: -830,
            salesCount: 1,
            refundCount: 1,
          },
        ]);
      } finally {
        db.close();
      }
    });
  });
}

test('the owner can read all-branch totals with delivery disabled and reject invalid UTC dates', async () => {
  const store = createMemoryHarnessStore();
  const wallet = await store.upsertCustomerWallet(ownerWallet);
  const ctx = { store, wallet, now: new Date(toIso) };
  await sale(store, '2028-02-01T10:00:00.000Z', 750);
  await sale(store, toIso, 350, { branchId: 'south' });
  await sale(store, fromIso, 200, { merchantCustomerId: 'other' });
  const report = await merchantReport(ctx);
  expect(report).toEqual({
    from: '2028-02-01',
    to: '2028-02-29',
    available: false,
    schedule: null,
    totals: [
      {
        currency: 'USD',
        grossCents: 1100,
        refundCents: 0,
        netCents: 1100,
        salesCount: 2,
        refundCount: 0,
      },
    ],
  });
  const singleDay = await merchantReport(ctx, { from: '2028-02-29', to: '2028-02-29' });
  expect(singleDay.totals).toEqual([
    {
      currency: 'USD',
      grossCents: 350,
      refundCents: 0,
      netCents: 350,
      salesCount: 1,
      refundCount: 0,
    },
  ]);
  expect((await merchantReport(ctx, { to: '2028-01-31' })).totals).toEqual([]);
  const invalid = [
    { from: '2028-02-30' },
    { to: '2028-02-3' },
    { from: 'yesterday' },
    { from: fromIso },
    { from: '2028-03-01', to: '2028-02-29' },
  ];
  await Promise.all(
    invalid.map((range) => expect(merchantReport(ctx, range)).rejects.toThrow('INVALID_DATE_RANGE'))
  );
});

const worker = `
import { createD1HarnessStore } from '@stellar-whatsapp/db';
import { MerchantReports, setMerchantReportSchedule } from './reports';
export class TestReports extends MerchantReports {
  constructor(ctx,env){
    const settings={...env};
    super(ctx,settings);
    this.settings=settings;
    this.alarms=ctx.storage;
  }

  async fetch(request) {
    if (new URL(request.url).hostname !== 'fixture.internal') return super.fetch(request);
    const { now, alarm, config } = await request.json();
    if (now) Date.now = () => now;
    if (config) Object.assign(this.settings,config);
    if (alarm) await super.alarm({ scheduledTime: alarm });
    return Response.json({alarm:await this.alarms.getAlarm()});
  }
}
export default {
  async fetch(request,env) {
    const {customerId,at}=await request.json();
    const store=createD1HarnessStore(env.DB);
    const wallet=await store.getCustomerWallet(customerId);
    const ctx={store,wallet,env,now:new Date(at)};
    await Promise.all([setMerchantReportSchedule(ctx,'daily'),setMerchantReportSchedule(ctx,null)]);
    return new Response(null,{status:204});
  }
};
`;

async function withWorker(
  check: (fixture: {
    ctx: Parameters<typeof merchantReport>[0];
    control: (input?: {
      now?: number;
      alarm?: number;
      config?: Record<string, string>;
    }) => Promise<number | null>;
    outbound: { url: string; body: unknown }[];
    responses: Response[];
    firstSend: Promise<void>;
    enableThenPause: () => Promise<void>;
  }) => Promise<void>
) {
  const { Miniflare, convertV4MiniflareOptions, script } = await bundledWorker(
    worker,
    import.meta.dir
  );
  const outbound: { url: string; body: unknown }[] = [];
  const responses: Response[] = [];
  let seen!: () => void;
  const firstSend = new Promise<void>((resolve) => {
    seen = resolve;
  });
  const bindings = {
    WHATSAPP_MERCHANT_REPORT_TEMPLATE: 'merchant_summary',
    WHATSAPP_MERCHANT_REPORT_LANGUAGE: 'es_EC',
    WHATSAPP_ACCESS_TOKEN: 'local-fixture',
    WHATSAPP_PHONE_NUMBER_ID: '98765',
    STELLAR_NETWORK: 'stellar-testnet',
  };
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      cf: false,
      script,
      compatibilityDate: '2026-03-01',
      compatibilityFlags: ['nodejs_compat'],
      d1Databases: ['DB'],
      bindings,
      durableObjects: { MERCHANT_REPORTS: { className: 'TestReports', useSQLite: true } },
      outboundService: async (req: Request) => {
        outbound.push({ url: req.url, body: await req.json() });
        seen();
        return (
          responses.shift() ??
          Response.json({ messages: [{ id: 'wamid.fixture', message_status: 'accepted' }] })
        );
      },
    })
  );
  try {
    const db = await mf.getD1Database('DB');
    await ensureD1Schema(db);
    const store = createD1HarnessStore(db);
    await store.ensurePersonalWorkspace(ownerWallet);
    const wallet = await store.upsertCustomerWallet(ownerWallet);
    const namespace = await mf.getDurableObjectNamespace('MERCHANT_REPORTS');
    let stub: { fetch: (url: string, init: RequestInit) => Promise<Response> };
    const env = {
      ...bindings,
      DB: db,
      MERCHANT_REPORTS: {
        idFromName(name: string) {
          return namespace.idFromName(name);
        },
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
      },
    };
    const control = async (input = {}) => {
      const response = await stub.fetch('https://fixture.internal/', {
        method: 'POST',
        body: JSON.stringify(input),
      });
      return ((await response.json()) as { alarm: number | null }).alarm;
    };
    const now = new Date('2032-02-27T12:34:56.000Z');
    const enableThenPause = async () => {
      const response = await fetch(new URL('/race', await mf.ready), {
        method: 'POST',
        body: JSON.stringify({ customerId: wallet.customerId, at: now }),
      });
      expect(response.status).toBe(204);
    };
    await check({
      ctx: { store, wallet, env, now },
      control,
      outbound,
      responses,
      firstSend,
      enableThenPause,
    });
  } finally {
    await mf.dispose();
  }
}

test('the signed report endpoint reads only the named owner schedule and cannot change the approved recipient', async () => {
  await withWorker(async ({ ctx, control, outbound }) => {
    const hmacSecret = 'merchant-schedule-test-secret';
    const app = createMerchantApp({ store: ctx.store, hmacSecret });
    const path = '/v1/merchant/reports/schedules';
    const scoped = path + '?workspaceId=bakery&merchantCustomerId=owner';
    const signed = async (url: string, body?: string) => {
      const method = body ? 'POST' : 'GET';
      const signature = await signHmacPayload(
        merchantSignaturePayload(method, url, body),
        hmacSecret
      );
      return app.request(
        url,
        { method, body, headers: { 'x-harness-signature': signature.header } },
        ctx.env
      );
    };
    expect((await app.request(scoped, {}, ctx.env)).status).toBe(401);
    expect((await signed(path + '?workspaceId=bakery')).status).toBe(400);
    expect((await signed(scoped + '&branchId=north')).status).toBe(400);
    expect((await signed(scoped.replace('bakery', 'another'))).status).toBe(404);
    const row = await setMerchantReportSchedule(ctx, 'weekly');
    const write = await signed(
      path,
      JSON.stringify({
        workspaceId: owner.workspaceId,
        cadence: 'daily',
        deliveryChannel: 'whatsapp',
        destination: '15550100002',
      })
    );
    expect(write.status).toBe(403);
    const read = await signed(scoped);
    expect(read.status).toBe(200);
    expect(read.headers.get('cache-control')).toContain('no-store');
    expect(await read.json()).toEqual({
      ok: true,
      workspaceId: owner.workspaceId,
      count: 1,
      available: true,
      schedules: [row],
    });
    expect(await control()).toBe(Date.parse(row!.nextAt!));
    expect(outbound).toEqual([]);
  });
}, 15000);

test('a pause issued during verification cannot be overwritten by the earlier opt-in', async () => {
  await withWorker(async ({ ctx, control, enableThenPause }) => {
    await enableThenPause();
    expect((await merchantReport(ctx)).schedule?.active).toBe(false);
    expect(await control()).toBeNull();
  });
}, 15000);

test('an opted-in merchant has one durable UTC alarm and can pause even without a configured template', async () => {
  await withWorker(async ({ ctx, control, outbound }) => {
    expect(await merchantReport(ctx)).toMatchObject({ available: true, schedule: null });
    expect(await control()).toBeNull();
    for (const [cadence, nextAt] of [
      ['daily', '2032-02-28T00:00:00.000Z'],
      ['weekly', '2032-03-01T00:00:00.000Z'],
      ['biweekly', '2032-03-08T00:00:00.000Z'],
      ['monthly', '2032-03-01T00:00:00.000Z'],
    ] as const) {
      const expected = { active: true, cadence, nextAt, lastSentAt: null, lastError: null };
      expect(await setMerchantReportSchedule(ctx, cadence)).toEqual(expected);
      expect(await setMerchantReportSchedule(ctx, cadence)).toEqual(expected);
      expect((await merchantReport(ctx)).schedule).toEqual(expected);
      expect(await control()).toBe(Date.parse(nextAt));
    }
    await control({ config: { WHATSAPP_MERCHANT_REPORT_TEMPLATE: '' } });
    expect((await merchantReport(ctx)).available).toBe(false);
    await expect(setMerchantReportSchedule(ctx, 'daily')).rejects.toThrow('PROVIDER_UNAVAILABLE');
    expect(await setMerchantReportSchedule(ctx, null)).toEqual({
      active: false,
      cadence: 'monthly',
      nextAt: null,
      lastSentAt: null,
      lastError: null,
    });
    expect(await control({ alarm: Date.parse('2032-03-01') })).toBeNull();
    expect(outbound).toEqual([]);
  });
}, 15000);

test('a monthly alarm sends one approved template for only the closed UTC month and renews once', async () => {
  await withWorker(async ({ ctx, control, outbound }) => {
    const { store } = ctx;
    await refund(
      store,
      await sale(store, '2032-01-29T14:00:00.000Z', 650),
      '2032-02-01T00:00:00.000Z'
    );
    await sale(store, '2032-02-14T12:00:00.000Z', 375);
    await sale(store, '2032-02-29T23:59:59.999Z', 550, { currency: 'EUR' });
    await sale(store, '2032-02-19T12:00:00.000Z', 900, { merchantCustomerId: 'other' });
    await sale(store, '2032-03-01T00:00:00.000Z', 950);
    await setMerchantReportSchedule(ctx, 'monthly');
    const alarm = Date.parse('2032-03-01T00:00:00.000Z');
    const now = alarm + 12_000;
    expect(await control({ now: alarm - 1, alarm })).toBe(alarm);
    expect(outbound).toEqual([]);
    expect(await control({ now, alarm })).toBe(Date.parse('2032-04-01'));
    expect(await control({ now, alarm })).toBe(Date.parse('2032-04-01'));
    expect((await merchantReport(ctx)).schedule).toEqual({
      active: true,
      cadence: 'monthly',
      nextAt: '2032-04-01T00:00:00.000Z',
      lastSentAt: '2032-03-01T00:00:12.000Z',
      lastError: null,
    });
    expect(outbound).toHaveLength(1);
    expect(new URL(outbound[0]!.url).hostname).toBe('graph.facebook.com');
    expect(outbound[0]?.body).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: '15550100001',
      type: 'template',
      template: {
        name: 'merchant_summary',
        language: { code: 'es_EC' },
        components: [
          {
            type: 'body',
            parameters: [
              '2032-02-01',
              '2032-02-29',
              'EUR 5.50 · USD 3.75',
              'EUR 0.00 · USD 6.50',
              'EUR 5.50 · USD -2.75',
            ].map((text) => ({ type: 'text', text })),
          },
        ],
      },
    });
  });
}, 15000);

test('the Workers runtime fires a due alarm without an incoming request or a scheduled trigger', async () => {
  await withWorker(async ({ ctx, control, outbound, firstSend }) => {
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    const yesterday = new Date(today.getTime() - 86_400_000);
    await setMerchantReportSchedule({ ...ctx, now: yesterday }, 'daily');
    await firstSend;
    expect(outbound).toHaveLength(1);
    expect(outbound[0]?.body).toMatchObject({
      template: {
        components: [
          {
            parameters: [
              yesterday.toISOString().slice(0, 10),
              yesterday.toISOString().slice(0, 10),
              '0',
              '0',
              '0',
            ].map((text) => ({ type: 'text', text })),
          },
        ],
      },
    });
    expect(await control()).toBe(today.getTime() + 86_400_000);
  });
}, 15000);

test('provider failures, redirects and missing acceptance are visible without leaking payloads or replaying a send', async () => {
  await withWorker(async ({ ctx, control, outbound, responses }) => {
    const errorBody = { error: { message: 'Do not display raw response or contact 15550100001' } };
    responses.push(
      Response.json(errorBody, { status: 503 }),
      Response.redirect('https://redirect.example/elsewhere', 307),
      Response.json({ messages: [] }),
      Response.json({
        messages: [{ id: 'wamid.held', message_status: 'held_for_quality_assessment' }],
      }),
      Response.json({ messages: [{ id: 'wamid.accepted' }] }),
      Response.json(errorBody, { status: 400 })
    );
    await setMerchantReportSchedule(ctx, 'daily');
    let alarm = Date.parse('2032-02-28');
    let lastSentAt: string | null = null;
    const outcomes = [
      'DELIVERY_FAILED',
      'DELIVERY_FAILED',
      'DELIVERY_UNCONFIRMED',
      'DELIVERY_UNCONFIRMED',
      null,
      'DELIVERY_FAILED',
    ] as const;
    for (const [index, lastError] of outcomes.entries()) {
      const now = alarm + 1000;
      const next = alarm + 86_400_000;
      expect(await control({ now, alarm })).toBe(next);
      expect(await control({ now, alarm })).toBe(next);
      if (lastError === null) lastSentAt = new Date(now).toISOString();
      const status = (await merchantReport(ctx)).schedule;
      expect(status).toEqual({
        active: true,
        cadence: 'daily',
        nextAt: new Date(next).toISOString(),
        lastError,
        lastSentAt,
      });
      expect(outbound).toHaveLength(index + 1);
      expect(new URL(outbound[index]!.url).hostname).toBe('graph.facebook.com');
      alarm = next;
    }
    expect(await control({ now: alarm, alarm, config: { WHATSAPP_ACCESS_TOKEN: '' } })).toBe(
      alarm + 86_400_000
    );
    expect(outbound).toHaveLength(6);
    expect((await merchantReport(ctx)).schedule).toMatchObject({
      lastError: 'PROVIDER_UNAVAILABLE',
      lastSentAt,
    });
  });
}, 15000);

test('a disabled, reassigned or unlinked owner cannot opt in or receive an existing report', async () => {
  await withWorker(async ({ ctx, control, outbound }) => {
    const { store, wallet } = ctx;
    const phone = wallet.whatsappUserId!;
    const link = (userId: string, externalUserId = phone) =>
      store.linkChannelIdentity({
        workspaceId: wallet.workspaceId,
        userId,
        channel: 'whatsapp',
        externalUserId,
        setActive: true,
      });
    const wrong = { ...ctx, wallet: { ...wallet, customerId: 'stranger' } };
    await expect(setMerchantReportSchedule(wrong, 'daily')).rejects.toThrow('WALLET_NOT_LINKED');
    let start = ctx.now;
    for (const change of [
      () => link('another-user'),
      () => ctx.env!.DB!.prepare('UPDATE channel_identities SET is_active_workspace = 0').run(),
      () =>
        ctx
          .env!.DB!.prepare(
            "UPDATE channel_identities SET opted_out_at = '2032-02-28T00:00:00.000Z'"
          )
          .run(),
      () => store.upsertCustomerWallet({ ...wallet, stellarDeployed: false }),
      () => store.upsertCustomerWallet({ ...wallet, whatsappUserId: null }),
      () => store.upsertCustomerWallet({ ...wallet, passkeyCredentialId: 'new-credential' }),
      () => store.upsertCustomerWallet({ ...wallet, workspaceId: 'wrong' }),
      async () => {
        const replacement = '15550100002';
        await store.upsertCustomerWallet({ ...wallet, whatsappUserId: replacement });
        await link(wallet.customerId, replacement);
      },
    ]) {
      await ctx.env!.DB!.prepare('UPDATE channel_identities SET opted_out_at = NULL').run();
      await store.upsertCustomerWallet(wallet);
      await link(wallet.customerId);
      const row = await setMerchantReportSchedule({ ...ctx, now: start }, 'daily');
      const alarm = Date.parse(row!.nextAt!);
      await change();
      await expect(setMerchantReportSchedule(ctx, 'weekly')).rejects.toThrow('WALLET_NOT_LINKED');
      expect(await control({ now: alarm, alarm })).toBeNull();
      const status = await merchantReport(ctx);
      expect(status.available).toBe(false);
      expect(status.schedule).toMatchObject({
        active: false,
        lastError: 'WALLET_NOT_LINKED',
        lastSentAt: null,
      });
      start = new Date(alarm + 1000);
    }
    expect(outbound).toEqual([]);
  });
}, 15000);

test('concurrent late alarms combine missed closed days and claim only one delivery', async () => {
  await withWorker(async ({ ctx, control, outbound }) => {
    await setMerchantReportSchedule(ctx, 'daily');
    const alarm = Date.parse('2032-02-28');
    const now = Date.parse('2032-03-01') + 1000;
    const next = Date.parse('2032-03-02');
    await Promise.all([control({ now, alarm }), control({ now, alarm })]);
    expect(await control()).toBe(next);
    expect(outbound).toHaveLength(1);
    expect(outbound[0]?.body).toMatchObject({
      template: {
        components: [
          {
            parameters: ['2032-02-27', '2032-02-29', '0', '0', '0'].map((text) => ({
              type: 'text',
              text,
            })),
          },
        ],
      },
    });
    expect((await merchantReport(ctx)).schedule).toMatchObject({
      active: true,
      nextAt: new Date(next).toISOString(),
      lastSentAt: new Date(now).toISOString(),
      lastError: null,
    });
  });
}, 15000);
