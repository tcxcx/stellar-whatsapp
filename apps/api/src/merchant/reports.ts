import {
  createD1HarnessStore,
  hashSecretToken,
  MERCHANT_REPORT_CADENCES,
  type CustomerWalletRecord,
  type HarnessStore,
  type MerchantReportCadence,
  type MerchantSalesTotal,
} from '@stellar-whatsapp/db';
import { reportDateBound } from '@stellar-whatsapp/intelligence';
import { sendWhatsAppTemplateMessage } from '@stellar-whatsapp/whatsapp';
import { z } from 'zod';
import { linkedWhatsAppRecipient, templateConfig, templateSubmission } from '../whatsapp-template';
import { walletOnNetwork, stellarNetwork } from '../chain-config';
import { WalletChanges, type WalletEventRooms } from '../wallet-events';
import type { MerchantWorkerEnv } from './routes';

export interface MerchantReportBindings {
  readonly MERCHANT_REPORTS?: {
    idFromName(name: string): unknown;
    get(id: unknown): { fetch(request: Request): Promise<Response> };
  };
  readonly WALLET_EVENTS?: WalletEventRooms;
  readonly WHATSAPP_MERCHANT_REPORT_TEMPLATE?: string;
  readonly WHATSAPP_MERCHANT_REPORT_LANGUAGE?: string;
}

const cadence = z.enum(MERCHANT_REPORT_CADENCES);
const scheduleSchema = z.object({
  cadence,
  active: z.boolean(),
  nextAt: z.iso.datetime().nullable(),
  lastSentAt: z.iso.datetime().nullable(),
  lastError: z
    .enum([
      'WALLET_NOT_LINKED',
      'PROVIDER_UNAVAILABLE',
      'REPORT_UNAVAILABLE',
      'DELIVERY_FAILED',
      'DELIVERY_UNCONFIRMED',
    ])
    .nullable(),
});
const statusSchema = z.object({ available: z.boolean(), schedule: scheduleSchema.nullable() });
const command = z.strictObject({
  owner: z.strictObject({
    workspaceId: z.string().min(1),
    customerId: z.string().min(1),
    binding: z.hash('sha256'),
  }),
  action: z.union([
    z.literal('read'),
    z.literal('pause'),
    z.strictObject({ cadence, at: z.iso.datetime() }),
  ]),
});
type ReportCommand = z.infer<typeof command>;
type ReportOwner = ReportCommand['owner'];

export type MerchantReportSchedule = z.infer<typeof scheduleSchema>;
export interface MerchantReport {
  from: string;
  to: string;
  totals: MerchantSalesTotal[];
  available: boolean;
  schedule: MerchantReportSchedule | null;
}

interface ReportContext {
  readonly store: HarnessStore;
  readonly wallet: CustomerWalletRecord;
  readonly env?: MerchantWorkerEnv;
  readonly now: Date;
}

const reportDate = z.iso.date();

function period(from: string, to: string) {
  if (!reportDate.safeParse(from).success || !reportDate.safeParse(to).success || from > to)
    throw new Error('INVALID_DATE_RANGE');
  return { fromIso: reportDateBound(from, 'from'), toIso: reportDateBound(to, 'to') };
}

export async function merchantReport(
  ctx: ReportContext,
  range: { from?: string; to?: string } = {}
): Promise<MerchantReport> {
  const to = range.to ?? ctx.now.toISOString().slice(0, 10);
  const from = range.from ?? to.slice(0, 7) + '-01';
  const { workspaceId, customerId } = ctx.wallet;
  const [totals, status] = await Promise.all([
    ctx.store.merchantSales(workspaceId, { merchantCustomerId: customerId, ...period(from, to) }),
    merchantReportStatus(ctx),
  ]);
  return { from, to, totals, ...status };
}

type ScheduleContext = Pick<ReportContext, 'wallet' | 'env'>;

async function ownerFor(wallet: CustomerWalletRecord): Promise<ReportOwner> {
  const { workspaceId, customerId } = wallet;
  const binding = await hashSecretToken(
    JSON.stringify([
      workspaceId,
      customerId,
      wallet.whatsappUserId,
      wallet.passkeyCredentialId,
      wallet.stellarAddress,
      wallet.stellarNetwork,
    ]),
    'pasillo:merchant-report-owner:v1'
  );
  return { workspaceId, customerId, binding };
}

async function requestSchedule({ wallet, env }: ScheduleContext, action: ReportCommand['action']) {
  const objects = env?.MERCHANT_REPORTS;
  if (!objects) throw new Error('PROVIDER_UNAVAILABLE');
  const owner = await ownerFor(wallet);
  const key = await hashSecretToken(
    JSON.stringify([owner.workspaceId, owner.customerId]),
    'pasillo:merchant-reports:v1'
  );
  const response = await objects.get(objects.idFromName(key)).fetch(
    new Request('https://reports.internal/', {
      method: 'POST',
      body: JSON.stringify({ owner, action }),
    })
  );
  if (response.status === 403) throw new Error('WALLET_NOT_LINKED');
  if (!response.ok) throw new Error('PROVIDER_UNAVAILABLE');
  return statusSchema.parse(await response.json());
}

export async function merchantReportStatus(ctx: ScheduleContext) {
  return requestSchedule(ctx, 'read').catch(() => ({ available: false, schedule: null }));
}

export async function setMerchantReportSchedule(
  ctx: ReportContext,
  choice: MerchantReportCadence | null
) {
  const { schedule } = await requestSchedule(
    ctx,
    choice === null ? 'pause' : { cadence: cadence.parse(choice), at: ctx.now.toISOString() }
  );
  return schedule;
}

const providerSchema = z.object({
  WHATSAPP_ACCESS_TOKEN: templateConfig.shape.WHATSAPP_ACCESS_TOKEN,
  WHATSAPP_PHONE_NUMBER_ID: templateConfig.shape.WHATSAPP_PHONE_NUMBER_ID,
  WHATSAPP_MERCHANT_REPORT_TEMPLATE: templateConfig.shape.template,
  WHATSAPP_MERCHANT_REPORT_LANGUAGE: templateConfig.shape.language,
});

async function verifiedRecipient(store: HarnessStore, owner: ReportOwner, env: MerchantWorkerEnv) {
  const wallet = await store.getCustomerWallet(owner.customerId);
  if (
    !wallet?.stellarDeployed ||
    !wallet.stellarAddress ||
    wallet.workspaceId !== owner.workspaceId ||
    !walletOnNetwork(
      wallet,
      env.STELLAR_NETWORK || env.ENVIRONMENT === 'production' ? stellarNetwork(env) : undefined
    ) ||
    (await ownerFor(wallet)).binding !== owner.binding
  )
    return null;
  return linkedWhatsAppRecipient(store, wallet);
}

function firstBoundary(at: string, frequency: MerchantReportCadence) {
  const date = new Date(at);
  date.setUTCHours(0, 0, 0, 0);
  if (frequency === 'monthly') date.setUTCMonth(date.getUTCMonth() + 1, 1);
  else {
    const daysToMonday = 7 - ((date.getUTCDay() + 6) % 7);
    const days = frequency === 'daily' ? 1 : daysToMonday + (frequency === 'biweekly' ? 7 : 0);
    date.setUTCDate(date.getUTCDate() + days);
  }
  return date.getTime();
}

interface StoredReport {
  owner: ReportOwner;
  cadence: MerchantReportCadence;
  next: number | null;
  lastSentAt: string | null;
  lastError: MerchantReportSchedule['lastError'];
  revision: string;
}

const duration = {
  daily: 86_400_000,
  weekly: 7 * 86_400_000,
  biweekly: 14 * 86_400_000,
};

function deliveryWindow(frequency: MerchantReportCadence, due: number, now: number) {
  let start: number;
  let end: number;
  let next: number;
  if (frequency === 'monthly') {
    const current = new Date(now);
    start = new Date(due).setUTCMonth(new Date(due).getUTCMonth() - 1, 1);
    end = Date.UTC(current.getUTCFullYear(), current.getUTCMonth(), 1);
    next = Date.UTC(current.getUTCFullYear(), current.getUTCMonth() + 1, 1);
  } else {
    const width = duration[frequency];
    start = due - width;
    end = due + Math.floor((now - due) / width) * width;
    next = end + width;
  }
  return {
    from: new Date(start).toISOString().slice(0, 10),
    to: new Date(end - 1).toISOString().slice(0, 10),
    next,
  };
}

function templateAmounts(
  totals: MerchantSalesTotal[],
  field: 'grossCents' | 'refundCents' | 'netCents'
) {
  return (
    totals
      .map((row) => {
        const value = row[field];
        const digits = String(Math.abs(value)).padStart(3, '0');
        return (
          row.currency + ' ' + (value < 0 ? '-' : '') + digits.slice(0, -2) + '.' + digits.slice(-2)
        );
      })
      .join(' · ') || '0'
  );
}

async function prepareReport(env: MerchantWorkerEnv, owner: ReportOwner, from: string, to: string) {
  const parsed = providerSchema.safeParse(env);
  if (!parsed.success || !env.DB) return { error: 'PROVIDER_UNAVAILABLE' as const };
  const store = createD1HarnessStore(env.DB);
  const totals = await store.merchantSales(owner.workspaceId, {
    merchantCustomerId: owner.customerId,
    ...period(from, to),
  });
  const phone = await verifiedRecipient(store, owner, env);
  if (!phone) return { error: 'WALLET_NOT_LINKED' as const };
  const values = [
    from,
    to,
    templateAmounts(totals, 'grossCents'),
    templateAmounts(totals, 'refundCents'),
    templateAmounts(totals, 'netCents'),
  ];
  const config = parsed.data;
  return {
    async send() {
      const result = await sendWhatsAppTemplateMessage(
        {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          type: 'template',
          to: phone,
          template: {
            name: config.WHATSAPP_MERCHANT_REPORT_TEMPLATE,
            language: { code: config.WHATSAPP_MERCHANT_REPORT_LANGUAGE },
            components: [
              { type: 'body', parameters: values.map((text) => ({ type: 'text', text })) },
            ],
          },
        },
        {
          accessToken: config.WHATSAPP_ACCESS_TOKEN,
          phoneNumberId: config.WHATSAPP_PHONE_NUMBER_ID,
          fetchImpl: Object.assign(
            (input: RequestInfo | URL, init?: RequestInit) =>
              fetch(input, { ...init, redirect: 'manual', signal: AbortSignal.timeout(10_000) }),
            { preconnect: globalThis.fetch.preconnect }
          ),
        }
      );
      if (!result.ok) return 'DELIVERY_FAILED' as const;
      return templateSubmission.safeParse(result.responseBody).success
        ? null
        : ('DELIVERY_UNCONFIRMED' as const);
    },
  };
}

interface ReportState {
  blockConcurrencyWhile<T>(fn: () => Promise<T>): Promise<T>;
  storage: {
    kv: { get(key: string): StoredReport | undefined; put(key: string, value: StoredReport): void };
    setAlarm(at: number): Promise<void>;
    deleteAlarm(): Promise<void>;
  };
}

function publicSchedule(row: StoredReport): MerchantReportSchedule {
  return {
    cadence: row.cadence,
    active: row.next !== null,
    nextAt: row.next === null ? null : new Date(row.next).toISOString(),
    lastSentAt: row.lastSentAt,
    lastError: row.lastError,
  };
}

export class MerchantReports {
  constructor(
    private readonly state: ReportState,
    private readonly env: MerchantWorkerEnv
  ) {}

  private get stored() {
    return this.state.storage.kv.get('schedule');
  }

  private save(row: StoredReport) {
    const { storage } = this.state;
    storage.kv.put('schedule', row);
    return row.next === null ? storage.deleteAlarm() : storage.setAlarm(row.next);
  }

  private async changed(customerId: string) {
    if (!this.env.WALLET_EVENTS) return;
    const changes = new WalletChanges(this.env.WALLET_EVENTS);
    changes.customer(customerId);
    await changes.publish();
  }

  async alarm(event?: { scheduledTime?: number }) {
    const row = this.stored;
    const now = Date.now();
    if (
      !row?.next ||
      row.next > now ||
      (event?.scheduledTime !== undefined && row.next > event.scheduledTime)
    )
      return;
    const { from, to, next } = deliveryWindow(row.cadence, row.next, now);
    const report = await prepareReport(this.env, row.owner, from, to).catch(() => ({
      error: 'REPORT_UNAVAILABLE' as const,
    }));
    if (this.stored?.revision !== row.revision) return;
    const renewal: StoredReport = {
      ...row,
      revision: crypto.randomUUID(),
      next: report.error === 'WALLET_NOT_LINKED' ? null : next,
      lastError: report.error ?? 'DELIVERY_UNCONFIRMED',
    };
    // A crash after submission can hide the provider response. Claim this period before sending.
    await this.save(renewal);
    if (!report.error && this.stored?.revision === renewal.revision) {
      const lastError = await report.send().catch(() => 'DELIVERY_UNCONFIRMED' as const);
      const latest = this.stored;
      if (latest?.owner.binding === row.owner.binding) {
        this.state.storage.kv.put('schedule', {
          ...latest,
          lastError,
          lastSentAt: lastError ? latest.lastSentAt : new Date(Date.now()).toISOString(),
        });
      }
    }
    await this.changed(row.owner.customerId);
  }

  async fetch(request: Request) {
    if (request.method !== 'POST' || request.url !== 'https://reports.internal/')
      return new Response(null, { status: 404 });
    const parsed = command.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return new Response(null, { status: 400 });
    const input = parsed.data;
    if (typeof input.action === 'string') return this.apply(input);
    return this.state.blockConcurrencyWhile(() => this.apply(input));
  }

  private async apply({ owner, action }: ReportCommand) {
    const { DB } = this.env;
    const configured = DB && providerSchema.safeParse(this.env).success;
    const available = Boolean(
      configured &&
      action !== 'pause' &&
      (await verifiedRecipient(createD1HarnessStore(DB), owner, this.env))
    );
    const current = this.stored;
    let row = current?.owner.binding === owner.binding ? current : undefined;
    if (action === 'pause') {
      if (row?.next) {
        row = { ...row, next: null, revision: crypto.randomUUID() };
        await this.save(row);
        await this.changed(owner.customerId);
      }
    } else if (action !== 'read') {
      if (!available) return new Response(null, { status: configured ? 403 : 503 });
      if (!row?.next || row.cadence !== action.cadence) {
        row = {
          owner,
          cadence: action.cadence,
          next: firstBoundary(action.at, action.cadence),
          lastSentAt: row?.lastSentAt ?? null,
          lastError: row?.lastError ?? null,
          revision: crypto.randomUUID(),
        };
        await this.save(row);
        await this.changed(owner.customerId);
      }
    }
    return Response.json({ available, schedule: row ? publicSchedule(row) : null });
  }
}
