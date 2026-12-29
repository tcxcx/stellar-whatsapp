import { dispatchMerchantWebhooks, type CallbackBindings } from './callbacks';
import { merchantEndpoint, webhookEvents } from './webhooks';
import { merchantRecipientHash, receiptCallback } from '../whatsapp-receipts';
import { receiptChannel, sendActivityReceipt, UNCONFIRMED_RECEIPT } from '../whatsapp-template';
import { findWalletByPhone } from '../wallet/payment';
import { workerStore } from '../worker-store';
import { reportFailure } from '../failures';
import {
  merchantSummary,
  reportDateBound,
  resolveEffectiveChargeState,
} from '@stellar-whatsapp/intelligence';
import { cashierCopy } from './copy';
import type { SupportedLanguageCode } from '@stellar-whatsapp/i18n';
import { resolveActiveLocale } from '../approval/pages';
import {
  createMemoryHarnessStore,
  type D1DatabaseLike,
  hashSecretToken,
  type HarnessStore,
  newMerchantChargeId,
  stageMerchantRefund,
  releaseMerchantRefund,
  type PendingApprovalRecord,
  MERCHANT_WEBHOOK_EVENTS,
  DEFAULT_MERCHANT_EVENTS,
  type MerchantChargeMode,
  type MerchantChargeRecord,
  MERCHANT_REPORT_CADENCES,
  type MerchantWebhookRecord,
} from '@stellar-whatsapp/db';
import { renderQrSvg, verifyHmacPayload } from '@stellar-whatsapp/harness';
import {
  assertSafeStellarHttpsUrl,
  buildSep7PayUri,
  getStellarNetworkContracts,
  type StellarNetwork,
} from '@stellar-whatsapp/wallet-stellar';
import {
  type ChannelAdapterConfig,
  classifyWhatsAppDeliveryError,
  formatWhatsAppMarkdown,
  sendWhatsAppTextReceipt,
  waBold,
} from '@stellar-whatsapp/whatsapp';
import { type Context, Hono } from 'hono';
import type { BlankSchema, Schema } from 'hono/types';
import { z } from 'zod';
import {
  createMerchantReceipts,
  type MerchantHooks,
  type MerchantDelivery,
  type MerchantDispatch,
} from './receipts';
export type { MerchantHooks } from './receipts';
import {
  MerchantVerificationUnavailable,
  readClassicPayment,
  stellarNetwork,
  type MerchantLeg,
} from './proof';
import {
  formatMerchantMoney,
  merchantQrPayload,
  renderMerchantCheckoutPageHtml,
  renderMerchantNotFoundPageHtml,
} from './pages';
import { merchantReportStatus, type MerchantReportBindings } from './reports';

export interface MerchantWorkerEnv extends MerchantReportBindings, CallbackBindings {
  readonly WHATSAPP_ACTIVITY_TEMPLATE?: string;
  readonly DB?: D1DatabaseLike;
  readonly ENVIRONMENT?: string;
  readonly HARNESS_HMAC_SECRET?: string;
  readonly APPROVAL_ORIGIN?: string;
  readonly NEXT_PUBLIC_APP_URL?: string;
  readonly STELLAR_NETWORK?: string;
  readonly STELLAR_LIVE_RPC?: string;
  readonly STELLAR_HORIZON_URL?: string;
  readonly WHATSAPP_ACCESS_TOKEN?: string;
  readonly WHATSAPP_PHONE_NUMBER_ID?: string;
}

export interface MerchantHealthPayload {
  readonly ok: true;
  readonly service: 'stellar-whatsapp-merchant';
  readonly modes: readonly MerchantChargeMode[];
}

export interface CreateMerchantAppOptions {
  readonly createRefundReview?: (input: {
    store: HarnessStore;
    approval: PendingApprovalRecord;
    charge: MerchantChargeRecord;
    env?: MerchantWorkerEnv;
  }) => Promise<{ ok: true } | { ok: false; status: 403 | 409 | 422 | 503; code: string }>;
  readonly store?: HarnessStore;
  readonly resolveStore?: (env?: MerchantWorkerEnv) => Promise<HarnessStore> | HarnessStore;
  readonly publicOrigin?: string;
  readonly defaultDestinationAddress?: string;
  readonly defaultWorkspaceId?: string;
  readonly defaultNetwork?: StellarNetwork;
  readonly hmacSecret?: string;
  readonly requireAuth?: boolean;
  readonly liveRpc?: boolean;
  readonly horizonUrl?: string;
  readonly whatsappConfig?: ChannelAdapterConfig;
  readonly receiptSecret?: (env?: MerchantWorkerEnv) => string | undefined;
  readonly sendWhatsAppReceiptImpl?: typeof sendWhatsAppTextReceipt;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => Date;
}

export interface MountMerchantRoutesOptions extends CreateMerchantAppOptions {
  readonly skipSharedRoutes?: boolean;
}

export interface RedactedMerchantWebhookRecord extends Omit<
  MerchantWebhookRecord,
  'signingSecret'
> {
  readonly signingSecretConfigured: true;
}

export interface MerchantWebhookDeliveryOutcome {
  readonly webhookId: string;
  readonly url: string;
  readonly ok: boolean;
  readonly status?: number;
  readonly error?: string;
}

const MERCHANT_MODES = ['dynamic_qr', 'payment_link', 'payment_code', 'static_qr'] as const;
const MERCHANT_CURRENCIES = ['USD', 'EUR'] as const;
const MERCHANT_HTML_CSP =
  "default-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const NOINDEX_ROBOTS_HEADER = 'noindex, nofollow, nosnippet, noimageindex';

const SIX_DIGIT_CODE_RE = /^\d{6}$/;
const STELLAR_TX_HASH_RE = /^[0-9a-f]{64}$/i;

const CreateMerchantChargeSchema = z.object({
  mode: z.enum(MERCHANT_MODES),
  amountCents: z.number().int().positive().nullable().optional(),
  currency: z.enum(MERCHANT_CURRENCIES).default('USD'),
  concept: z.string().trim().min(1).max(200),
  detail: z.string().trim().max(500).nullable().optional(),
  branchId: z.string().trim().min(1).max(120).nullable().optional(),
  registerId: z.string().trim().min(1).max(120).nullable().optional(),
  merchantCustomerId: z.string().trim().min(1).max(120),
  workspaceId: z.string().trim().min(1).max(120).optional(),
  destinationAddress: z.string().trim().min(1).max(128).optional(),
  network: z.enum(['stellar-testnet', 'stellar-mainnet']).optional(),
  notifyWhatsappPhone: z.string().trim().min(1).max(64).nullable().optional(),
  metadata: z
    .record(z.string(), z.unknown())
    .refine((data) => !('paymentReceipt' in data || 'refundReceipt' in data))
    .optional(),
});

const PayChargeBodySchema = z.object({
  amountCents: z.number().finite().optional(),
  paidAmountCents: z.number().finite().optional(),
  payerCustomerId: z.string().trim().min(1).max(120).nullable().optional(),
  payerAddress: z.string().trim().min(1).max(128).nullable().optional(),
  txHash: z.string().trim().min(1).max(128).optional(),
});

const PayCodeBodySchema = PayChargeBodySchema.extend({
  paymentCode: z.string().trim().optional(),
  code: z.string().trim().optional(),
  workspaceId: z.string().trim().min(1).max(120).optional(),
});

const RefundChargeBodySchema = z.strictObject({
  reason: z.string().trim().min(1).max(300).optional(),
  requestedByUserId: z.string().trim().min(1).max(120).optional(),
});

const CompleteRefundBodySchema = z.object({
  refundTxHash: z.string().trim().min(1).max(128),
});

const UpsertMerchantWebhookSchema = z.object({
  id: z.string().trim().min(1).max(120).optional(),
  workspaceId: z.string().trim().min(1).max(120).optional(),
  url: z.string().trim().min(1).max(2048),
  signingSecret: z.string().min(8).max(256),
  events: z
    .array(z.enum(MERCHANT_WEBHOOK_EVENTS))
    .min(1)
    .default([...DEFAULT_MERCHANT_EVENTS]),
  notifyWhatsappPhone: z.string().trim().min(1).max(64).nullable().optional(),
  notifyEmail: z.string().trim().email().nullable().optional(),
  active: z.boolean().default(true),
});

const UpsertMerchantReportScheduleSchema = z.object({
  id: z.string().trim().min(1).max(120).optional(),
  workspaceId: z.string().trim().min(1).max(120).optional(),
  branchId: z.string().trim().min(1).max(120).nullable().optional(),
  cadence: z.enum(MERCHANT_REPORT_CADENCES),
  deliveryChannel: z.string().trim().min(1).max(40),
  destination: z.string().trim().min(1).max(2048),
  active: z.boolean().default(true),
});

const EmailSchema = z.string().trim().email();

export function merchantSignaturePayload(method: string, pathAndQuery: string, body = '') {
  return [method.toUpperCase(), pathAndQuery, body].join('\n');
}

export function getMerchantHealthPayload(): MerchantHealthPayload {
  return {
    ok: true,
    service: 'stellar-whatsapp-merchant',
    modes: MERCHANT_MODES,
  };
}

function applyCheckoutSecurityHeaders(c: Context): void {
  c.header('x-frame-options', 'DENY');
  c.header('content-security-policy', MERCHANT_HTML_CSP);
  c.header('x-robots-tag', NOINDEX_ROBOTS_HEADER);
  c.header('referrer-policy', 'no-referrer');
  c.header('cache-control', 'no-store');
}

function trimTrailingSlash(origin: string): string {
  return origin.replace(/\/+$/, '');
}

function resolvePublicOrigin(
  c: Context,
  options: CreateMerchantAppOptions,
  env: MerchantWorkerEnv | undefined
): string {
  const configured =
    options.publicOrigin?.trim() ||
    env?.APPROVAL_ORIGIN?.trim() ||
    env?.NEXT_PUBLIC_APP_URL?.trim();
  if (configured) {
    return trimTrailingSlash(configured);
  }
  return new URL(c.req.url).origin;
}

function buildMerchantStellarUri(input: {
  readonly chargeId: string;
  readonly destination: string;
  readonly currency: 'USD' | 'EUR';
  readonly amountCents: number | null;
  readonly fixedAmount: boolean;
  readonly network: StellarNetwork;
}): string {
  const contracts = getStellarNetworkContracts(input.network);
  const assetCode = input.currency === 'EUR' ? 'EURC' : 'USDC';
  const assetIssuer =
    input.currency === 'EUR' ? contracts.eurcClassicIssuer : contracts.usdcClassicIssuer;
  const amount =
    input.fixedAmount && input.amountCents !== null
      ? (input.amountCents / 100).toFixed(2)
      : undefined;

  const baseFields = {
    destination: input.destination,
    ...(amount !== undefined ? { amount } : {}),
    assetCode,
    assetIssuer,
  };

  return buildSep7PayUri({ ...baseFields, memo: input.chargeId });
}

function buildChargeStatusPayload(charge: MerchantChargeRecord, nowDate: Date) {
  const { charge: effectiveCharge, remainingSeconds } = resolveEffectiveChargeState(
    charge,
    nowDate
  );
  return {
    ok: true as const,
    charge: {
      id: effectiveCharge.id,
      mode: effectiveCharge.mode,
      status: effectiveCharge.status,
      payUrl: effectiveCharge.payUrl,
      concept: effectiveCharge.concept,
      currency: effectiveCharge.currency,
      amountCents: effectiveCharge.amountCents,
      paidAmountCents: effectiveCharge.paidAmountCents,
      fixedAmount: effectiveCharge.fixedAmount,
    },
    status: effectiveCharge.status,
    branchId: effectiveCharge.branchId,
    registerId: effectiveCharge.registerId,
    concept: effectiveCharge.concept,
    detail: effectiveCharge.detail,
    amountCents: effectiveCharge.amountCents,
    paidAmountCents: effectiveCharge.paidAmountCents,
    remainingSeconds,
  };
}

export function redactMerchantWebhook(
  record: MerchantWebhookRecord
): RedactedMerchantWebhookRecord {
  const { signingSecret: _omitted, ...rest } = record;
  return {
    ...rest,
    signingSecretConfigured: true,
  };
}

export function formatMerchantCashierWhatsAppAlert(
  charge: MerchantChargeRecord,
  leg: MerchantLeg = 'payment',
  lang: SupportedLanguageCode = 'es'
): string {
  const settledCents = charge.paidAmountCents ?? charge.amountCents ?? 0;
  const amountText = formatMerchantMoney(settledCents, charge.currency);
  const locationParts = [charge.branchId, charge.registerId].filter(
    (part): part is string => typeof part === 'string' && part.trim().length > 0
  );
  const reference = charge.id;

  const copy = cashierCopy(lang);
  const receipt =
    leg === 'payment' ? charge.metadata.paymentReceipt : charge.metadata.refundReceipt;
  const status = receipt?.removedAt ? 'reversed' : receipt?.revision ? 'confirmed' : 'paid';
  const lines: string[] = [
    waBold(copy[leg][status]),
    `${copy.amount}: ${waBold(amountText)}`,
    `${copy.concept}: ${waBold(charge.concept)}`,
  ];
  if (locationParts.length > 0) {
    lines.push(`${copy.location}: ${waBold(locationParts.join('/'))}`);
  }
  lines.push(`${copy.reference}: ${waBold(reference)}`);

  return formatWhatsAppMarkdown(lines.join('\n'));
}

async function resolveChargeByCode(
  store: HarnessStore,
  code: string,
  nowIso: string,
  workspaceId?: string
): Promise<MerchantChargeRecord | null> {
  const charge =
    (await store.getActiveMerchantChargeByCode(code, nowIso)) ??
    (await store.getLatestMerchantChargeByCode(code));
  return workspaceId && charge?.workspaceId !== workspaceId ? null : charge;
}

type ChargeData = z.infer<typeof CreateMerchantChargeSchema>;
interface ChargeOwner {
  readonly workspaceId: string;
  readonly destination: string;
  readonly network: StellarNetwork;
}

async function createCharge(
  store: HarnessStore,
  data: ChargeData,
  owner: ChargeOwner,
  origin: string,
  now: Date
) {
  const { workspaceId, destination, network } = owner;
  const chargeId = newMerchantChargeId();
  const payUrl = trimTrailingSlash(origin) + '/pay/m/' + chargeId;
  const qrSvgUrl = trimTrailingSlash(origin) + '/v1/merchant/charges/' + chargeId + '/qr.svg';
  const stellarUri = buildMerchantStellarUri({
    chargeId,
    destination,
    currency: data.currency,
    amountCents: data.amountCents ?? null,
    fixedAmount: data.mode !== 'static_qr',
    network,
  });
  const nowIso = now.toISOString();
  const contracts = getStellarNetworkContracts(network);
  const metadata = {
    ...data.metadata,
    ...(data.notifyWhatsappPhone ? { notifyWhatsappPhone: data.notifyWhatsappPhone } : {}),
    network,
    destination,
    assetCode: data.currency === 'USD' ? 'USDC' : 'EURC',
    assetIssuer:
      data.currency === 'USD' ? contracts.usdcClassicIssuer : contracts.eurcClassicIssuer,
  };
  const charge = await store.createMerchantCharge({
    id: chargeId,
    workspaceId,
    merchantCustomerId: data.merchantCustomerId,
    mode: data.mode,
    branchId: data.branchId ?? null,
    registerId: data.registerId ?? null,
    concept: data.concept,
    detail: data.detail ?? null,
    currency: data.currency,
    amountCents: data.mode === 'static_qr' ? null : data.amountCents,
    fixedAmount: data.mode !== 'static_qr',
    stellarUri,
    payUrl,
    metadata,
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  await store.recordAuditEvent({
    workspaceId: charge.workspaceId,
    actorUserId: charge.merchantCustomerId,
    category: 'merchant_pos',
    action: 'merchant.charge.created',
    targetType: 'merchant_charge',
    targetId: charge.id,
    metadata: {
      mode: charge.mode,
      amountCents: charge.amountCents,
      currency: charge.currency,
    },
  });

  return {
    charge,
    qrSvgUrl,
    payUrl,
    stellarUri,
    paymentCode: charge.paymentCode,
    paymentCodeExpiresAt: charge.paymentCodeExpiresAt,
  };
}

export async function createWalletMerchantCharge(input: {
  readonly store: HarnessStore;
  readonly customerId: string;
  readonly origin: string;
  readonly mode: MerchantChargeMode;
  readonly amountCents?: number | null;
  readonly concept: string;
  readonly currency: 'USD' | 'EUR';
  readonly detail?: string | null;
  readonly branchId?: string | null;
  readonly registerId?: string | null;
  readonly now?: Date;
}) {
  const data = CreateMerchantChargeSchema.parse({
    mode: input.mode,
    merchantCustomerId: input.customerId,
    amountCents: input.amountCents,
    concept: input.concept,
    currency: input.currency,
    detail: input.detail,
    branchId: input.branchId,
    registerId: input.registerId,
  });
  if (data.mode === 'static_qr' ? data.amountCents != null : data.amountCents == null)
    throw new Error('INVALID_AMOUNT');
  const wallet = await input.store.getCustomerWallet(input.customerId);
  if (
    !wallet ||
    !wallet.stellarDeployed ||
    !stellarNetwork(wallet.stellarNetwork) ||
    !wallet.stellarAddress
  )
    throw new Error('WALLET_NOT_LINKED');
  return createCharge(
    input.store,
    data,
    {
      workspaceId: wallet.workspaceId,
      destination: wallet.stellarAddress,
      network: wallet.stellarNetwork,
    },
    input.origin,
    input.now ?? new Date()
  );
}

export async function stageWalletMerchantRefund(input: {
  readonly store: HarnessStore;
  readonly customerId: string;
  readonly chargeId: string;
  readonly reason?: string;
  readonly now?: Date;
}) {
  const { store, customerId, chargeId, reason } = input;
  const [charge, wallet] = await Promise.all([
    store.getMerchantCharge(chargeId),
    store.getCustomerWallet(customerId),
  ]);
  if (!wallet) throw new Error('WALLET_NOT_LINKED');
  if (
    !charge ||
    charge.merchantCustomerId !== customerId ||
    charge.workspaceId !== wallet.workspaceId
  )
    throw new Error('CHARGE_NOT_FOUND');
  if (
    wallet.stellarAddress !== charge.metadata['destination'] ||
    wallet.stellarNetwork !== charge.metadata['network']
  )
    throw new Error('WALLET_NOT_LINKED');
  const staged = await stageMerchantRefund({
    store,
    charge,
    actorId: customerId,
    channel: 'web',
    reason,
    now: input.now ?? new Date(),
  });
  if (!staged) throw new Error('CHARGE_NOT_REFUNDABLE');
  return staged;
}

export function mountMerchantRoutes<
  E extends { Bindings: MerchantWorkerEnv; Variables?: object } = { Bindings: MerchantWorkerEnv },
  S extends Schema = BlankSchema,
>(app: Hono<E, S>, options: MountMerchantRoutesOptions = {}): MerchantHooks {
  const nowFn = options.now ?? (() => new Date());
  const defaultMemoryStore = createMemoryHarnessStore();
  const skipSharedRoutes = options.skipSharedRoutes ?? true;

  async function resolveStore(env: MerchantWorkerEnv | undefined): Promise<HarnessStore> {
    if (options.resolveStore) return options.resolveStore(env);
    if (options.store) return options.store;
    if (env?.DB || env?.ENVIRONMENT === 'production') return workerStore(env?.DB);
    return defaultMemoryStore;
  }

  function resolveWhatsAppAdapterConfig(
    env: MerchantWorkerEnv | undefined
  ): ChannelAdapterConfig | null {
    if (options.whatsappConfig) {
      return options.whatsappConfig;
    }
    const token = env?.WHATSAPP_ACCESS_TOKEN?.trim();
    const phoneId = env?.WHATSAPP_PHONE_NUMBER_ID?.trim();
    if (token && phoneId) {
      return {
        whatsappAccessToken: token,
        whatsappPhoneNumberId: phoneId,
      };
    }
    if (options.sendWhatsAppReceiptImpl) {
      return {};
    }
    return null;
  }

  async function verifyMerchantRequestAuth(c: Context, rawBody: string): Promise<Response | null> {
    const env = c.env as MerchantWorkerEnv | undefined;
    const hmacSecret = options.hmacSecret?.trim() || env?.HARNESS_HMAC_SECRET?.trim() || '';
    if (options.requireAuth === false && env?.ENVIRONMENT !== 'production') return null;
    if (!hmacSecret)
      return c.json(
        {
          ok: false,
          code: 'HMAC_NOT_CONFIGURED',
          error: 'Merchant POS authentication is unavailable.',
        },
        503
      );
    const signature = c.req.header('x-harness-signature');
    if (signature) {
      const url = new URL(c.req.url);
      const payload = merchantSignaturePayload(c.req.method, url.pathname + url.search, rawBody);
      const verified = await verifyHmacPayload(payload, signature, hmacSecret, {
        nowSeconds: Math.floor(nowFn().getTime() / 1000),
      });
      if (verified.ok) return null;
    }
    return c.json(
      { ok: false, code: 'UNAUTHORIZED', error: 'A valid merchant service signature is required.' },
      401
    );
  }

  async function dispatchPaymentNotifications(input: MerchantDispatch): Promise<MerchantDelivery> {
    const { store, charge, leg, nowDate, env, delivered } = input;
    const receipt =
      leg === 'payment' ? charge.metadata.paymentReceipt : charge.metadata.refundReceipt;
    const { webhooks, matchingWebhooks } = await dispatchMerchantWebhooks({
      store,
      charge,
      nowDate,
      env,
      fetchImpl: options.fetchImpl,
      delivered,
      revision: receipt?.revision ?? 0,
      event: receipt?.removedAt
        ? leg === 'payment'
          ? 'charge.payment_reversed'
          : 'charge.refund_reversed'
        : leg === 'refund'
          ? 'charge.refunded'
          : 'charge.paid',
    });
    const sent = new Set(delivered);
    for (const result of webhooks) if (result.ok) sent.add('hook:' + result.webhookId);
    const wallet = await store.getCustomerWallet(charge.merchantCustomerId);
    const recipients = new Set<string>();
    const phones = [
      ...matchingWebhooks.map((wh) => wh.notifyWhatsappPhone),
      charge.metadata['notifyWhatsappPhone'],
      wallet?.workspaceId === charge.workspaceId ? wallet.whatsappUserId : null,
    ];
    for (const phone of phones) {
      if (typeof phone === 'string') {
        const digits = phone.trim().replace(/^\+/, '');
        if (/^\d{6,15}$/.test(digits)) recipients.add(digits);
      }
    }
    const config = resolveWhatsAppAdapterConfig(env);
    const txHash = leg === 'payment' ? charge.txHash : charge.refundTxHash;
    const claimId = receipt?.delivery?.claimId;
    let complete = webhooks.every((r) => r.ok);
    for (const to of recipients) {
      const recipientHash = await merchantRecipientHash(charge.id, to);
      if (delivered.has(recipientHash)) continue;
      const existing = receipt?.notices?.[recipientHash];
      if (existing && existing.status !== 'retryable') continue;
      const recipient = await findWalletByPhone(store, to);
      if (recipient?.workspaceId !== charge.workspaceId) continue;
      const channel = await receiptChannel(store, recipient, to, nowFn(), charge.updatedAt);
      if (!channel) continue;
      if (!config || !claimId || !txHash) {
        complete = false;
        continue;
      }
      const attemptId = crypto.randomUUID();
      const transition = {
        id: charge.id,
        leg,
        txHash,
        recipientHash,
        attemptId,
        nowIso: nowDate.toISOString(),
      };
      const callbackData = await receiptCallback(
        options.receiptSecret?.(env),
        config.whatsappPhoneNumberId,
        to,
        {
          kind: leg === 'payment' ? 'merchant_payment' : 'merchant_refund',
          id: charge.id,
          attempt: attemptId,
        }
      );
      const claimed = await store.transitionMerchantReceipt({
        ...transition,
        kind: 'reserve_notice',
        claimId,
        owner: recipient.customerId === charge.merchantCustomerId,
      });
      if (!claimed) continue;
      const result = await sendActivityReceipt(
        channel,
        {
          to,
          body: formatMerchantCashierWhatsAppAlert(charge, leg, channel.locale),
          config,
          callbackData,
          fetchImpl: options.fetchImpl,
        },
        {
          text: options.sendWhatsAppReceiptImpl,
          template: env?.WHATSAPP_ACTIVITY_TEMPLATE,
          at: nowDate,
        }
      );
      if (!result.ok && result.error === UNCONFIRMED_RECEIPT) continue;
      const retryable =
        !result.ok && (result.classification ?? classifyWhatsAppDeliveryError(result)).retryable;
      await store.transitionMerchantReceipt({
        ...transition,
        kind: 'notice_status',
        status: result.ok ? 'accepted' : retryable ? 'retryable' : 'rejected',
        ...(result.ok && result.messageId
          ? { messageHash: await hashSecretToken(result.messageId) }
          : {}),
      });
      if (result.ok) sent.add(recipientHash);
      if (retryable) complete = false;
    }
    return { sent: [...sent], complete };
  }

  const notify: NonNullable<MerchantHooks['notify']> = async ({
    charge,
    event,
    approvalId,
    env,
  }) => {
    try {
      const outcome = await dispatchMerchantWebhooks({
        charge,
        event,
        approvalId,
        env,
        store: await resolveStore(env),
        nowDate: nowFn(),
        fetchImpl: options.fetchImpl,
      });
      if (outcome.webhooks.some((hook) => !hook.ok))
        reportFailure('merchant_notice_not_delivered', { transition: event });
    } catch (error) {
      reportFailure('merchant_notice_failed', { transition: event }, error);
    }
  };
  const { hooks, settle } = createMerchantReceipts(
    options,
    resolveStore,
    nowFn,
    dispatchPaymentNotifications,
    notify
  );

  async function settleMerchantCharge(input: {
    readonly c: Context;
    readonly store: HarnessStore;
    readonly charge: MerchantChargeRecord;
    readonly requestedAmountCents?: number;
    readonly payerCustomerId?: string | null;
    readonly payerAddress?: string | null;
    readonly txHash: string | undefined;
    readonly leg?: MerchantLeg;
  }) {
    const {
      c,
      store,
      charge,
      leg = 'payment',
      requestedAmountCents,
      payerAddress,
      payerCustomerId,
    } = input;
    const txHash = input.txHash?.trim().toLowerCase() ?? '';
    if (!STELLAR_TX_HASH_RE.test(txHash)) {
      return c.json(
        { ok: false, code: 'MISSING_TX_HASH', error: 'A valid transaction reference is required.' },
        400
      );
    }
    const now = nowFn();
    const status = resolveEffectiveChargeState(charge, now).effectiveStatus;
    const conflict = () =>
      c.json(
        {
          ok: false,
          code: 'CODE_ALREADY_USED',
          error: 'This charge or transaction has already been used.',
        },
        409
      );
    const unverified = () =>
      c.json(
        {
          ok: false,
          code: 'TX_NOT_VERIFIED_ON_CHAIN',
          error: 'The confirmed payment did not match this charge.',
        },
        422
      );
    if (leg === 'payment') {
      if (status === 'expired')
        return c.json(
          { ok: false, code: 'CODE_EXPIRED', error: 'The payment code has expired.' },
          410
        );
      if (
        status !== 'open' &&
        !(charge.txHash === txHash && !charge.metadata.paymentReceipt?.notifiedAt)
      )
        return conflict();
      if (requestedAmountCents !== undefined) {
        if (!Number.isSafeInteger(requestedAmountCents) || requestedAmountCents < 1)
          return c.json(
            { ok: false, code: 'INVALID_AMOUNT', error: 'Enter a positive amount in cents.' },
            400
          );
        if (charge.fixedAmount && charge.amountCents !== requestedAmountCents)
          return c.json(
            { ok: false, code: 'AMOUNT_IMMUTABLE', error: 'The amount must match this charge.' },
            400
          );
      }
    }
    const network = charge.metadata['network'];
    if (!stellarNetwork(network)) return unverified();
    const env = c.env as MerchantWorkerEnv | undefined;
    try {
      const transfer = await readClassicPayment(options, env, network, txHash, 'request');
      if (
        !transfer ||
        (requestedAmountCents !== undefined && requestedAmountCents !== transfer.amountDisplayCents)
      )
        return unverified();
      const paid = await settle({
        store,
        charge,
        leg,
        transfer,
        payerAddress,
        payerCustomerId,
        env,
      });
      if (!paid) {
        const existing = await store.getMerchantChargeByTransaction(txHash);
        const latest = await store.getMerchantCharge(charge.id);
        return existing || latest?.status !== charge.status ? conflict() : unverified();
      }
      return c.json({ ok: true, charge: paid }, 200);
    } catch (err) {
      if (err instanceof MerchantVerificationUnavailable)
        return c.json({ ok: false, code: 'PROVIDER_NOT_CONFIGURED', error: err.message }, 503);
      throw err;
    }
  }

  if (!skipSharedRoutes) {
    app.get('/health', (c) => {
      return c.json(getMerchantHealthPayload(), 200);
    });
  }

  app.post('/v1/merchant/charges', async (c) => {
    const rawText = await c.req.text();
    const authError = await verifyMerchantRequestAuth(c, rawText);
    if (authError) return authError;
    let raw: unknown = null;
    try {
      raw = JSON.parse(rawText);
    } catch {
      raw = null;
    }
    const parsed = CreateMerchantChargeSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }

    const data = parsed.data;
    if (data.mode === 'static_qr') {
      if (data.amountCents !== undefined && data.amountCents !== null) {
        return c.json(
          {
            ok: false,
            code: 'STATIC_QR_AMOUNT_FORBIDDEN',
            error: 'static_qr charges use open customer-entered amounts and must omit amountCents.',
          },
          400
        );
      }
    } else if (typeof data.amountCents !== 'number' || !Number.isSafeInteger(data.amountCents)) {
      return c.json(
        {
          ok: false,
          code: 'AMOUNT_REQUIRED',
          error: `mode "${data.mode}" requires a positive integer amountCents.`,
        },
        400
      );
    }

    const store = await resolveStore(c.env);
    const wallet = await store.getCustomerWallet(data.merchantCustomerId);
    if (
      wallet &&
      ((data.workspaceId && data.workspaceId !== wallet.workspaceId) ||
        (data.network && data.network !== wallet.stellarNetwork) ||
        (data.destinationAddress && data.destinationAddress !== wallet.stellarAddress))
    )
      return c.json(
        {
          ok: false,
          code: 'MERCHANT_WALLET_MISMATCH',
          error: 'Merchant and destination do not match.',
        },
        403
      );
    const destination =
      wallet?.stellarAddress ?? data.destinationAddress ?? options.defaultDestinationAddress;
    const workspaceId = wallet?.workspaceId ?? data.workspaceId ?? options.defaultWorkspaceId;
    const network =
      wallet?.stellarNetwork ?? data.network ?? c.env?.STELLAR_NETWORK ?? options.defaultNetwork;
    if (
      !workspaceId ||
      !destination ||
      !stellarNetwork(network) ||
      (destination.startsWith('C') && !wallet?.stellarDeployed) ||
      (c.env?.STELLAR_NETWORK && network !== c.env.STELLAR_NETWORK)
    )
      return c.json(
        {
          ok: false,
          code: 'WALLET_NOT_LINKED',
          error: 'Link the merchant wallet or provide an explicit settlement account.',
        },
        409
      );
    try {
      const created = await createCharge(
        store,
        data,
        { workspaceId, destination, network },
        resolvePublicOrigin(c, options, c.env),
        nowFn()
      );
      return c.json({ ok: true, ...created }, 201);
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('INVALID_SEP7_'))
        return c.json(
          { ok: false, code: 'INVALID_STELLAR_URI', error: 'Invalid merchant payment details.' },
          400
        );
      throw err;
    }
  });

  app.get('/v1/merchant/charges/code/:code', async (c) => {
    c.header('cache-control', 'no-store');
    const code = c.req.param('code').trim();
    if (!SIX_DIGIT_CODE_RE.test(code)) {
      return c.json(
        { ok: false, code: 'INVALID_PAYMENT_CODE', error: 'Payment code must be 6 digits.' },
        400
      );
    }
    const store = await resolveStore(c.env);
    const nowDate = nowFn();
    const workspaceId = c.req.query('workspaceId')?.trim();
    const charge = await resolveChargeByCode(store, code, nowDate.toISOString(), workspaceId);
    if (!charge) {
      return c.json({ ok: false, code: 'CHARGE_NOT_FOUND', error: 'Payment code not found.' }, 404);
    }
    return c.json(buildChargeStatusPayload(charge, nowDate), 200);
  });

  app.get('/v1/merchant/charges/:id/qr.svg', async (c) => {
    const id = c.req.param('id').trim();
    const store = await resolveStore(c.env);
    const charge = await store.getMerchantCharge(id);
    if (!charge) {
      return c.json({ ok: false, code: 'CHARGE_NOT_FOUND', error: 'Charge not found.' }, 404);
    }
    const qrPayload = merchantQrPayload(charge);
    const svg = renderQrSvg(qrPayload, {
      label: `Pasillo POS QR: ${charge.concept}`,
    });
    return new Response(svg, {
      status: 200,
      headers: {
        'content-type': 'image/svg+xml; charset=utf-8',
        'cache-control': 'no-store',
      },
    });
  });

  app.get('/v1/merchant/charges/:id', async (c) => {
    c.header('cache-control', 'no-store');
    const id = c.req.param('id').trim();
    const store = await resolveStore(c.env);
    const charge = await store.getMerchantCharge(id);
    if (!charge) {
      return c.json({ ok: false, code: 'CHARGE_NOT_FOUND', error: 'Charge not found.' }, 404);
    }
    return c.json(buildChargeStatusPayload(charge, nowFn()), 200);
  });

  app.get('/pay/m/:id', async (c) => {
    applyCheckoutSecurityHeaders(c);
    const id = c.req.param('id').trim();
    const store = await resolveStore(c.env);
    const charge = await store.getMerchantCharge(id);
    const lang = resolveActiveLocale({
      queryLang: c.req.query('lang'),
      acceptLanguageHeader: c.req.header('accept-language'),
    }).language;
    if (!charge) {
      return c.html(renderMerchantNotFoundPageHtml(id, lang), 404);
    }
    const wallet = await store.getCustomerWallet(charge.merchantCustomerId);
    const pasillo = Boolean(
      wallet?.stellarDeployed &&
      wallet.workspaceId === charge.workspaceId &&
      wallet.stellarAddress === charge.metadata['destination'] &&
      wallet.stellarNetwork === charge.metadata['network']
    );
    if (!pasillo && String(charge.metadata['destination']).startsWith('C'))
      return c.html(renderMerchantNotFoundPageHtml(id, lang), 409);
    const {
      charge: effectiveCharge,
      effectiveStatus,
      remainingSeconds,
    } = resolveEffectiveChargeState(charge, nowFn());
    return c.html(
      renderMerchantCheckoutPageHtml({
        lang,
        pasillo,
        merchantName: pasillo ? wallet?.displayName : null,
        charge: effectiveCharge,
        effectiveStatus,
        remainingSeconds,
      }),
      200
    );
  });

  app.post('/v1/merchant/charges/:id/pay', async (c) => {
    const rawText = await c.req.text();
    const authError = await verifyMerchantRequestAuth(c, rawText);
    if (authError) return authError;
    let raw: unknown = {};
    try {
      raw = rawText.trim() ? JSON.parse(rawText) : {};
    } catch {
      raw = null;
    }
    const parsed = PayChargeBodySchema.safeParse(raw ?? {});
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }
    const id = c.req.param('id').trim();
    const store = await resolveStore(c.env);
    const charge = await store.getMerchantCharge(id);
    if (!charge) {
      return c.json({ ok: false, code: 'CHARGE_NOT_FOUND', error: 'Charge not found.' }, 404);
    }
    const requestedAmount = parsed.data.amountCents ?? parsed.data.paidAmountCents;
    return settleMerchantCharge({
      c,
      store,
      charge,
      requestedAmountCents: requestedAmount,
      payerCustomerId: parsed.data.payerCustomerId ?? null,
      payerAddress: parsed.data.payerAddress ?? null,
      txHash: parsed.data.txHash,
    });
  });

  app.post('/v1/merchant/pay-code', async (c) => {
    const rawText = await c.req.text();
    const authError = await verifyMerchantRequestAuth(c, rawText);
    if (authError) return authError;
    let raw: unknown = null;
    try {
      raw = JSON.parse(rawText);
    } catch {
      raw = null;
    }
    const parsed = PayCodeBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }
    const paymentCode = (parsed.data.paymentCode ?? parsed.data.code ?? '').trim();
    if (!SIX_DIGIT_CODE_RE.test(paymentCode)) {
      return c.json(
        {
          ok: false,
          code: 'INVALID_PAYMENT_CODE',
          error: 'paymentCode must be a 6-digit numeric string.',
        },
        400
      );
    }

    const store = await resolveStore(c.env);
    const nowIso = nowFn().toISOString();
    const charge = await resolveChargeByCode(store, paymentCode, nowIso, parsed.data.workspaceId);
    if (!charge) {
      return c.json({ ok: false, code: 'CHARGE_NOT_FOUND', error: 'Payment code not found.' }, 404);
    }

    const requestedAmount = parsed.data.amountCents ?? parsed.data.paidAmountCents;
    return settleMerchantCharge({
      c,
      store,
      charge,
      requestedAmountCents: requestedAmount,
      payerCustomerId: parsed.data.payerCustomerId ?? null,
      payerAddress: parsed.data.payerAddress ?? null,
      txHash: parsed.data.txHash,
    });
  });

  app.post('/v1/merchant/charges/:id/cancel', async (c) => {
    const rawText = await c.req.text();
    const authError = await verifyMerchantRequestAuth(c, rawText);
    if (authError) return authError;
    const id = c.req.param('id').trim();
    const store = await resolveStore(c.env);
    const nowDate = nowFn();
    const nowIso = nowDate.toISOString();
    const cancelled = await store.cancelMerchantChargeAtomic(id, nowIso);
    if (!cancelled) {
      const existing = await store.getMerchantCharge(id);
      if (!existing) {
        return c.json({ ok: false, code: 'CHARGE_NOT_FOUND', error: 'Charge not found.' }, 404);
      }
      return c.json(
        {
          ok: false,
          code: 'CHARGE_NOT_CANCELLABLE',
          status: existing.status,
          error: `Charge cannot be cancelled from status "${existing.status}".`,
        },
        409
      );
    }

    await store.recordAuditEvent({
      workspaceId: cancelled.workspaceId,
      actorUserId: cancelled.merchantCustomerId,
      category: 'merchant_pos',
      action: 'merchant.charge.cancelled',
      targetType: 'merchant_charge',
      targetId: cancelled.id,
      metadata: { mode: cancelled.mode },
    });

    const { webhooks } = await dispatchMerchantWebhooks({
      store,
      charge: cancelled,
      event: 'charge.cancelled',
      env: c.env,
      fetchImpl: options.fetchImpl,
      nowDate,
    });

    return c.json({ ok: true, charge: cancelled, webhooks }, 200);
  });

  app.post('/v1/merchant/charges/:id/refund', async (c) => {
    const rawText = await c.req.text();
    const authError = await verifyMerchantRequestAuth(c, rawText);
    if (authError) return authError;
    let raw: unknown = {};
    try {
      raw = rawText.trim() ? JSON.parse(rawText) : {};
    } catch {
      raw = null;
    }
    const parsed = RefundChargeBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }

    const id = c.req.param('id').trim();
    const store = await resolveStore(c.env);
    const existing = await store.getMerchantCharge(id);
    if (!existing) {
      return c.json({ ok: false, code: 'CHARGE_NOT_FOUND', error: 'Charge not found.' }, 404);
    }
    const actor = existing.merchantCustomerId;
    if (parsed.data.requestedByUserId && parsed.data.requestedByUserId !== actor)
      return c.json({ ok: false, code: 'OWNER_MISMATCH' }, 403);
    if (existing.status !== 'paid' && existing.status !== 'refund_pending') {
      return c.json(
        {
          ok: false,
          code: 'CHARGE_NOT_REFUNDABLE',
          status: existing.status,
          error: `Only paid charges can be staged for refund (current status: "${existing.status}").`,
        },
        409
      );
    }

    if (!options.createRefundReview)
      return c.json({ ok: false, code: 'APPROVAL_UNAVAILABLE' }, 503);
    const nowDate = nowFn();
    const staged = await stageMerchantRefund({
      store,
      charge: existing,
      actorId: actor,
      channel: 'api',
      reason: parsed.data.reason,
      now: nowDate,
    });
    if (!staged)
      return c.json(
        {
          ok: false,
          code: 'CHARGE_NOT_REFUNDABLE',
          error: 'A verified payment is required before refunding.',
        },
        409
      );
    const { charge: updatedCharge, approval } = staged;
    const review = await options
      .createRefundReview({ store, approval, charge: updatedCharge, env: c.env })
      .catch(() => ({ ok: false as const, code: 'APPROVAL_UNAVAILABLE', status: 503 as const }));
    if (!review.ok) {
      await store.decideApproval({
        approvalId: approval.id,
        workspaceId: approval.workspaceId,
        actorUserId: actor,
        decision: 'cancelled',
      });
      await releaseMerchantRefund(store, approval, nowFn());
      return c.json({ ok: false, code: review.code }, review.status);
    }

    const { webhooks } = await dispatchMerchantWebhooks({
      store,
      charge: updatedCharge,
      event: 'charge.refund_pending',
      env: c.env,
      fetchImpl: options.fetchImpl,
      nowDate,
    });

    return c.json(
      {
        ok: true,
        status: 'refund_pending',
        approval,
        charge: updatedCharge,
        webhooks,
      },
      202
    );
  });

  app.post('/v1/merchant/charges/:id/refund/complete', async (c) => {
    const rawText = await c.req.text();
    const authError = await verifyMerchantRequestAuth(c, rawText);
    if (authError) return authError;
    let raw: unknown = null;
    try {
      raw = JSON.parse(rawText);
    } catch {
      raw = null;
    }
    const parsed = CompleteRefundBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }
    const refundTxHash = parsed.data.refundTxHash.trim();
    if (!STELLAR_TX_HASH_RE.test(refundTxHash)) {
      return c.json(
        {
          ok: false,
          code: 'MISSING_TX_HASH',
          error: 'A valid 64-hex Stellar transaction hash (refundTxHash) is required.',
        },
        400
      );
    }

    const id = c.req.param('id').trim();
    const store = await resolveStore(c.env);
    const existing = await store.getMerchantCharge(id);
    if (!existing) {
      return c.json({ ok: false, code: 'CHARGE_NOT_FOUND', error: 'Charge not found.' }, 404);
    }
    if (existing.status !== 'refund_pending' || !existing.refundApprovalId) {
      return c.json(
        {
          ok: false,
          code: 'REFUND_NOT_PENDING',
          status: existing.status,
          error: `Charge is not awaiting refund completion (status: "${existing.status}").`,
        },
        409
      );
    }

    const approval = await store.getPendingApproval(existing.refundApprovalId);
    if (!approval || approval.status !== 'approved') {
      return c.json(
        {
          ok: false,
          code: 'REFUND_APPROVAL_REQUIRED',
          error: 'Staged refund approval must be approved by a human before completion.',
        },
        409
      );
    }

    return settleMerchantCharge({
      c,
      store,
      charge: existing,
      txHash: refundTxHash,
      leg: 'refund',
    });
  });

  app.post('/v1/merchant/webhooks', async (c) => {
    const rawText = await c.req.text();
    const authError = await verifyMerchantRequestAuth(c, rawText);
    if (authError) return authError;
    let raw: unknown = null;
    try {
      raw = JSON.parse(rawText);
    } catch {
      raw = null;
    }
    const parsed = UpsertMerchantWebhookSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }

    let safeUrl: string;
    try {
      safeUrl = merchantEndpoint(parsed.data.url);
    } catch {
      return c.json(
        {
          ok: false,
          code: 'SECURITY_BLOCK',
          error: 'SECURITY_BLOCK: Unsafe webhook URL.',
        },
        400
      );
    }

    const store = await resolveStore(c.env);
    const nowIso = nowFn().toISOString();
    const workspaceId = parsed.data.workspaceId ?? options.defaultWorkspaceId;
    if (!workspaceId)
      return c.json(
        { ok: false, code: 'WORKSPACE_REQUIRED', error: 'Provide the merchant workspace.' },
        400
      );
    const saved = await store
      .upsertMerchantWebhook({
        ...(parsed.data.id ? { id: parsed.data.id } : {}),
        workspaceId,
        url: safeUrl,
        signingSecret: parsed.data.signingSecret,
        events: webhookEvents(parsed.data.events),
        notifyWhatsappPhone: parsed.data.notifyWhatsappPhone ?? null,
        notifyEmail: parsed.data.notifyEmail ?? null,
        active: parsed.data.active,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .catch((error) => {
        if (error instanceof Error && error.message === 'MERCHANT_WEBHOOK_CONFLICT') return null;
        throw error;
      });
    if (!saved) return c.json({ ok: false, code: 'MERCHANT_WEBHOOK_CONFLICT' }, 409);

    return c.json(
      {
        ok: true,
        webhook: redactMerchantWebhook(saved),
      },
      201
    );
  });

  app.get('/v1/merchant/webhooks', async (c) => {
    const authError = await verifyMerchantRequestAuth(c, '');
    if (authError) return authError;
    const workspaceId = c.req.query('workspaceId')?.trim() || options.defaultWorkspaceId;
    if (!workspaceId)
      return c.json(
        { ok: false, code: 'WORKSPACE_REQUIRED', error: 'Provide the merchant workspace.' },
        400
      );
    const store = await resolveStore(c.env);
    const webhooks = (await store.listMerchantWebhooks(workspaceId))
      .filter((hook) => hook.merchantCustomerId === null)
      .map(redactMerchantWebhook);
    return c.json(
      {
        ok: true,
        workspaceId,
        count: webhooks.length,
        webhooks,
      },
      200
    );
  });

  app.on('GET', ['/v1/merchant/reports/sales', '/v1/merchant/reports/payouts'], async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const authError = await verifyMerchantRequestAuth(c, '');
    if (authError) return authError;
    const workspaceId = c.req.query('workspaceId')?.trim() || options.defaultWorkspaceId;
    if (!workspaceId)
      return c.json(
        { ok: false, code: 'WORKSPACE_REQUIRED', error: 'Provide the merchant workspace.' },
        400
      );
    const branchId = c.req.query('branchId')?.trim() || undefined;
    const registerId = c.req.query('registerId')?.trim() || undefined;

    const fromIso = reportDateBound(c.req.query('from'), 'from');
    const toIso = reportDateBound(c.req.query('to'), 'to');
    if (fromIso === 'invalid' || toIso === 'invalid' || (fromIso && toIso && fromIso > toIso)) {
      return c.json({ ok: false, code: 'INVALID_DATE_RANGE', error: 'Invalid date range.' }, 400);
    }
    const store = await resolveStore(c.env);
    const filters = { branchId, registerId, fromIso, toIso };
    const charges = await store.listMerchantCharges(workspaceId, {
      ...filters,
      includeSettlementDates: true,
    });
    const { sales, payouts, transactions, totals } = merchantSummary(charges, filters, nowFn());
    const shared = {
      ok: true,
      workspaceId,
      filters: { branchId, registerId, from: fromIso, to: toIso },
      mixedCurrencies: sales.mixedCurrencies,
      totals,
    };
    if (c.req.path.endsWith('/payouts')) {
      return c.json({
        ...shared,
        byCurrency: Object.fromEntries(totals.map((row) => [row.currency, row.netCents])),
        totalConsolidatedCents: sales.mixedCurrencies ? null : (totals[0]?.netCents ?? 0),
        dailyPayouts: payouts.map(({ chargeIds: _charges, chargeCount, ...entry }) => ({
          ...entry,
          transactionCount: chargeCount,
        })),
      });
    }
    const group = (rows: typeof sales.byBranch) =>
      Object.fromEntries(
        rows.map(({ count, totalAmountCents, ...entry }) => {
          const key = entry.registerId
            ? [entry.branchId, entry.registerId].map(encodeURIComponent).join('/')
            : entry.branchId;
          return [key, { ...entry, totalSalesCents: totalAmountCents, transactionCount: count }];
        })
      );
    return c.json({
      ...shared,
      transactions,
      totalSalesCents: sales.totalAmountCents,
      transactionCount: sales.totalCount,
      byCurrency: Object.fromEntries(
        totals.map((row) => [
          row.currency,
          { totalSalesCents: row.grossCents, transactionCount: row.salesCount },
        ])
      ),
      byBranch: group(sales.byBranch),
      byRegister: group(sales.byRegister),
    });
  });

  app.post('/v1/merchant/reports/schedules', async (c) => {
    c.header('cache-control', 'private, no-store');
    const rawText = await c.req.text();
    const authError = await verifyMerchantRequestAuth(c, rawText);
    if (authError) return authError;
    let raw: unknown = null;
    try {
      raw = JSON.parse(rawText);
    } catch {
      raw = null;
    }
    const parsed = UpsertMerchantReportScheduleSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }

    const rawChannel = parsed.data.deliveryChannel.toLowerCase();
    if (rawChannel === 'sms') {
      return c.json(
        {
          ok: false,
          code: 'SMS_CHANNEL_FORBIDDEN',
          error: 'Sales reports are available only through WhatsApp.',
        },
        400
      );
    }
    const destination = parsed.data.destination;
    if (rawChannel === 'webhook') {
      try {
        assertSafeStellarHttpsUrl(destination, 'Merchant report webhook URL');
      } catch {
        return c.json(
          {
            ok: false,
            code: 'SECURITY_BLOCK',
            error: 'Unsafe webhook URL.',
          },
          400
        );
      }
    } else if (rawChannel === 'email_export' && !EmailSchema.safeParse(destination).success) {
      return c.json(
        {
          ok: false,
          code: 'INVALID_EMAIL_DESTINATION',
          error: 'Invalid email destination.',
        },
        400
      );
    }

    if (rawChannel !== 'whatsapp')
      return c.json(
        {
          ok: false,
          code: 'UNSUPPORTED_DELIVERY_CHANNEL',
          error: 'Sales reports are available only through WhatsApp.',
        },
        400
      );
    return c.json(
      {
        ok: false,
        code: 'WALLET_SESSION_REQUIRED',
        error: 'Manage reports in your signed-in wallet.',
      },
      403
    );
  });

  app.get('/v1/merchant/reports/schedules', async (c) => {
    c.header('cache-control', 'private, no-store');
    const authError = await verifyMerchantRequestAuth(c, '');
    if (authError) return authError;
    const workspaceId = c.req.query('workspaceId')?.trim() || options.defaultWorkspaceId;
    if (!workspaceId)
      return c.json(
        { ok: false, code: 'WORKSPACE_REQUIRED', error: 'Provide the merchant workspace.' },
        400
      );
    const customerId = c.req.query('merchantCustomerId')?.trim();
    if (!customerId) return c.json({ ok: false, code: 'MERCHANT_REQUIRED' }, 400);
    if (c.req.query('branchId')) return c.json({ ok: false, code: 'ALL_BRANCHES_ONLY' }, 400);
    const store = await resolveStore(c.env);
    const wallet = await store.getCustomerWallet(customerId);
    if (!wallet || wallet.workspaceId !== workspaceId)
      return c.json({ ok: false, code: 'MERCHANT_NOT_FOUND' }, 404);
    const { schedule, available } = await merchantReportStatus({ wallet, env: c.env });
    const schedules = schedule ? [schedule] : [];
    return c.json(
      {
        ok: true,
        workspaceId,
        count: schedules.length,
        available,
        schedules,
      },
      200
    );
  });

  return hooks;
}

export function createMerchantApp(options: CreateMerchantAppOptions = {}) {
  const app = new Hono<{ Bindings: MerchantWorkerEnv }>();

  app.onError((err, c) => {
    return c.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      },
      500
    );
  });

  const hooks = mountMerchantRoutes(app, { ...options, skipSharedRoutes: false });
  return Object.assign(app, hooks);
}
