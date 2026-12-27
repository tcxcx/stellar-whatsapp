import {
  hashSecretToken,
  merchantChargeSnapshot,
  type HarnessStore,
  type MerchantChargeRecord,
  type MerchantWebhookEvent,
  type MerchantWebhookRecord,
} from '@stellar-whatsapp/db';
import { signHmacPayload } from '@stellar-whatsapp/harness';
import type { MerchantWebhookDeliveryOutcome, MerchantWorkerEnv } from './routes';
import { merchantEndpoint, webhookKey } from './webhooks';
import { workerStore } from '../worker-store';
import { walletStatement } from '../wallet-session';
import { WalletChanges } from '../wallet-events';

interface Delivery {
  key: string;
  workspaceId: string;
  hookId: string;
  hookRevision: number;
  event: MerchantWebhookEvent;
  chargeId: string;
  revision: number;
  hash: string | null;
  approvalId: string | null;
  payload: string;
  attempt: number;
}

export interface CallbackBindings {
  readonly MERCHANT_CALLBACKS?: {
    idFromName(name: string): unknown;
    get(id: unknown): { fetch(request: Request): Promise<Response> };
  };
  readonly APPROVAL_CONTINUATION_SECRET?: string;
}
interface DeliveryState {
  blockConcurrencyWhile<T>(fn: () => Promise<T>): Promise<T>;
  storage: {
    kv: {
      get(key: string): Delivery | 'finished' | undefined;
      put(key: string, value: Delivery | 'finished'): void;
    };
    setAlarm(at: number): Promise<void>;
    deleteAlarm(): Promise<void>;
  };
}
interface Transition {
  charge: MerchantChargeRecord;
  event: MerchantWebhookEvent;
  revision?: number;
  approvalId?: string | null;
  nowDate: Date;
}

function matches(
  hook: MerchantWebhookRecord,
  charge: MerchantChargeRecord,
  event: MerchantWebhookEvent
) {
  return (
    hook.active &&
    !hook.revokedAt &&
    hook.workspaceId === charge.workspaceId &&
    (hook.merchantCustomerId === null || hook.merchantCustomerId === charge.merchantCustomerId) &&
    hook.events.includes(event)
  );
}

async function createDelivery(
  hook: MerchantWebhookRecord,
  { charge, event, revision = 0, approvalId, nowDate }: Transition
): Promise<Delivery> {
  if (event === 'charge.refund_cancelled') revision = charge.metadata.paymentReceipt?.revision ?? 0;
  const isRefund = event === 'charge.refunded' || event === 'charge.refund_reversed';
  const refundId =
    event === 'charge.refund_pending' || event === 'charge.refund_cancelled'
      ? (approvalId ?? charge.refundApprovalId)
      : null;
  const hash = isRefund ? charge.refundTxHash : charge.txHash;
  const key = await hashSecretToken(
    JSON.stringify([
      hook.workspaceId,
      hook.id,
      hook.revision,
      charge.id,
      event,
      hash,
      refundId,
      revision,
    ]),
    'merchant:delivery:v1'
  );
  const payload = JSON.stringify({
    id: key,
    event,
    revision,
    timestamp: nowDate.toISOString(),
    workspaceId: charge.workspaceId,
    charge: merchantChargeSnapshot(charge),
  });
  return {
    key,
    event,
    workspaceId: charge.workspaceId,
    hookId: hook.id,
    hookRevision: hook.revision,
    chargeId: charge.id,
    revision,
    hash,
    approvalId: refundId,
    payload,
    attempt: 0,
  };
}

function current(delivery: Delivery, charge: MerchantChargeRecord) {
  switch (delivery.event) {
    case 'charge.cancelled':
      return charge.status === 'cancelled';
    case 'charge.refund_pending':
      return (
        !!delivery.approvalId &&
        charge.refundApprovalId === delivery.approvalId &&
        charge.status === 'refund_pending'
      );
    case 'charge.refund_cancelled':
      return (
        (charge.status === 'paid' || charge.status === 'reversed') &&
        !charge.refundApprovalId &&
        Boolean(delivery.approvalId) &&
        charge.metadata['releasedRefundApprovalId'] === delivery.approvalId &&
        charge.txHash === delivery.hash &&
        (charge.metadata.paymentReceipt?.revision ?? 0) === delivery.revision
      );
    case 'charge.refunded':
    case 'charge.refund_reversed':
      return (
        charge.refundTxHash === delivery.hash &&
        (charge.metadata.refundReceipt?.revision ?? 0) === delivery.revision &&
        Boolean(charge.metadata.refundReceipt?.removedAt) ===
          (delivery.event === 'charge.refund_reversed')
      );
    case 'charge.paid':
    case 'charge.payment_reversed':
      return (
        charge.txHash === delivery.hash &&
        (charge.metadata.paymentReceipt?.revision ?? 0) === delivery.revision &&
        Boolean(charge.metadata.paymentReceipt?.removedAt) ===
          (delivery.event === 'charge.payment_reversed')
      );
  }
}

interface Attempt {
  ok: boolean;
  status?: number;
  retry: boolean;
  error?: string;
}
async function post(
  hook: MerchantWebhookRecord,
  delivery: Delivery,
  now: Date,
  env?: MerchantWorkerEnv,
  fetchImpl: typeof fetch = fetch
): Promise<Attempt> {
  let url: string, signature: string;
  try {
    url = merchantEndpoint(hook.url);
    const secret = await webhookKey(hook, env?.APPROVAL_CONTINUATION_SECRET?.trim());
    signature = (await signHmacPayload(delivery.payload, secret, Math.floor(now.getTime() / 1000)))
      .header;
  } catch {
    return { ok: false, error: 'webhook_unavailable', retry: false };
  }
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(8000),
      headers: {
        'content-type': 'application/json',
        'x-pasillo-webhook-signature': signature,
        'x-pasillo-webhook-event': delivery.event,
        'idempotency-key': delivery.key,
      },
      body: delivery.payload,
    });
    const { ok, status } = response;
    await response.body?.cancel().catch(() => {});
    return {
      ok,
      status,
      retry: [408, 425, 429].includes(status) || status >= 500,
      ...(ok ? {} : { error: 'http_' + status }),
    };
  } catch {
    return { ok: false, error: 'delivery_failed', retry: true };
  }
}

async function recordOutcome(
  env: MerchantWorkerEnv | undefined,
  hook: MerchantWebhookRecord,
  delivery: Delivery,
  outcome: Attempt,
  now: Date,
  retrying: boolean
) {
  if (!env?.DB || !hook.merchantCustomerId) return;
  const summary = {
    event: delivery.event,
    status: retrying ? 'retrying' : outcome.ok ? 'sent' : 'failed',
    at: now.toISOString(),
    http: outcome.status ?? null,
  };
  const saved = await walletStatement(
    env.DB,
    `UPDATE merchant_webhooks SET last_delivery_json=?
    WHERE id=? AND workspace_id=? AND merchant_customer_id=? AND revision=? AND active=1 AND revoked_at IS NULL
    AND (last_delivery_json IS NULL OR json_extract(last_delivery_json,'$.at')<=?) RETURNING id`,
    JSON.stringify(summary),
    hook.id,
    hook.workspaceId,
    hook.merchantCustomerId,
    hook.revision,
    summary.at
  ).first();
  if (saved && env.WALLET_EVENTS) {
    const changes = new WalletChanges(env.WALLET_EVENTS);
    changes.customer(hook.merchantCustomerId);
    await changes.publish();
  }
}

const retryDelays = [5_000, 30_000, 120_000, 600_000];
export class MerchantCallbacks {
  constructor(
    private readonly state: DeliveryState,
    private readonly env: MerchantWorkerEnv
  ) {}
  async fetch(request: Request) {
    if (request.method !== 'POST') return new Response(null, { status: 405 });
    const input = (await request.json()) as Delivery;
    return this.state.blockConcurrencyWhile(async () => {
      const { storage } = this.state;
      if (!storage.kv.get('delivery')) {
        storage.kv.put('delivery', input);
        await storage.setAlarm(Date.now());
      }
      return new Response(null, { status: 202 });
    });
  }

  async alarm() {
    return this.state.blockConcurrencyWhile(async () => {
      const { storage } = this.state;
      const delivery = storage.kv.get('delivery');
      if (!delivery || delivery === 'finished') return;
      const store = await workerStore(this.env.DB);
      const [charge, hooks] = await Promise.all([
        store.getMerchantCharge(delivery.chargeId),
        store.listMerchantWebhooks(delivery.workspaceId),
      ]);
      const hook = hooks.find(
        (row) => row.id === delivery.hookId && row.revision === delivery.hookRevision
      );
      if (
        !charge ||
        !hook ||
        !matches(hook, charge, delivery.event) ||
        !current(delivery, charge)
      ) {
        storage.kv.put('delivery', 'finished');
        return;
      }
      const now = new Date();
      const result = await post(hook, delivery, now, this.env);
      const delay = result.retry ? retryDelays[delivery.attempt] : undefined;
      if (delay) {
        storage.kv.put('delivery', { ...delivery, attempt: delivery.attempt + 1 });
        await storage.setAlarm(Date.now() + delay);
      } else storage.kv.put('delivery', 'finished');
      await recordOutcome(this.env, hook, delivery, result, now, Boolean(delay)).catch(() =>
        console.error('MERCHANT_DELIVERY_STATUS_UNAVAILABLE')
      );
    });
  }
}

export async function dispatchMerchantWebhooks(
  input: Transition & {
    store: HarnessStore;
    env?: MerchantWorkerEnv;
    fetchImpl?: typeof fetch;
    delivered?: ReadonlySet<string>;
  }
) {
  const { store, charge, event, env } = input;
  const subscriptions = await store.listMerchantWebhooks(charge.workspaceId);
  const matchingWebhooks = subscriptions.filter((hook) => matches(hook, charge, event));
  const webhooks = await Promise.all(
    matchingWebhooks
      .filter((hook) => !input.delivered?.has('hook:' + hook.id))
      .map(async (hook): Promise<MerchantWebhookDeliveryOutcome> => {
        const endpoint = { webhookId: hook.id, url: hook.url };
        try {
          const delivery = await createDelivery(hook, input);
          const worker = env?.MERCHANT_CALLBACKS;
          if (worker) {
            const target = worker.get(worker.idFromName(delivery.key));
            const response = await target.fetch(
              new Request('https://callbacks.internal/deliver', {
                method: 'POST',
                body: JSON.stringify(delivery),
              })
            );
            return { ...endpoint, ok: response.ok, status: response.status };
          }
          const result = await post(hook, delivery, input.nowDate, env, input.fetchImpl);
          await recordOutcome(env, hook, delivery, result, input.nowDate, false);
          return { ...endpoint, ok: result.ok, status: result.status, error: result.error };
        } catch {
          return { ...endpoint, ok: false, error: 'delivery_failed' };
        }
      })
  );
  return { webhooks, matchingWebhooks };
}
