import type { DeletionCheckResult } from './delete-account';
export type { SupportFaqItem } from '../support/faq';
export type {
  SupportGuide,
  SupportMessage,
  SupportTicketState,
  SupportTicketUnavailableReason,
  SupportTranscript,
  WalletSupportSendResult,
  WalletSupportSnapshot,
} from '../support/replyus';
import type { ActivityEntry, ActivityLine } from '@stellar-whatsapp/activity';
import {
  type CashProvider,
  fxAlertFields,
  type AlertPair,
  type fxAlertViews,
} from '@stellar-whatsapp/intelligence';
import {
  scopeInput,
  type DraftLimitView,
  type preparationBounds,
} from '@stellar-whatsapp/intelligence';
import { nearbyRecipient } from '@stellar-whatsapp/nearby';
import { z } from 'zod';
import type { WalletInsightsSnapshot, WalletInsightsUiSpec } from '@stellar-whatsapp/intelligence';
import {
  MERCHANT_REPORT_CADENCES,
  MERCHANT_WEBHOOK_EVENTS,
  type MerchantChargeMode,
  type MerchantChargeStatus,
} from '@stellar-whatsapp/db';

const cents = z.number().int().positive().safe();
export const fiat = z.enum(['USD', 'EUR']);
const currency = z.string().regex(/^[A-Z]{3}$/);
const id = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[A-Za-z0-9_.:-]+$/);
const label = z.string().trim().min(1).max(100);
const phone = z
  .string()
  .trim()
  .regex(/^\+?[1-9]\d{6,14}$/);
const memo = z.string().trim().min(1).max(140).optional();
const assertionPart = z
  .string()
  .min(1)
  .max(2000)
  .regex(/^[\w-]+$/);
export const walletProof = z.strictObject({
  credentialId: assertionPart,
  signatureBase64Url: assertionPart,
  authenticatorDataBase64Url: assertionPart,
  clientDataJSONBase64Url: assertionPart,
});
const hookEvent = z.enum(MERCHANT_WEBHOOK_EVENTS);
const delivery = z.strictObject({
  event: hookEvent,
  at: z.iso.datetime(),
  status: z.enum(['sent', 'failed', 'retrying']),
  http: z.number().int().nullable(),
});
export const webhookChange = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('create'),
    url: z.string().trim().min(1).max(2048),
    events: z
      .array(hookEvent)
      .min(1)
      .max(MERCHANT_WEBHOOK_EVENTS.length)
      .refine((events) => events.length === new Set(events).size),
  }),
  z.strictObject({
    op: z.enum(['rotate', 'pause', 'resume', 'revoke']),
    id: z.string().regex(/^mwh_[0-9a-f-]{36}$/),
    revision: z.number().int().positive().safe(),
  }),
]);
export const webhookSummary = z.strictObject({
  id: z.string(),
  url: z.string(),
  events: z.array(hookEvent),
  revision: z.number().int(),
  active: z.boolean(),
  lastDelivery: delivery.nullable(),
});
export type WebhookChange = z.infer<typeof webhookChange>;
export type WebhookSummary = z.infer<typeof webhookSummary>;
export interface WebhookSettings {
  name: string;
  webhooks: WebhookSummary[];
}
export const commandKey = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9_-]{16,128}$/);
const amount = { currency: fiat, amountCents: cents };
export const walletActionSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('send'),
    source: z.literal('primary').optional(),
    delegationId: id.optional(),
    ...amount,
    recipient: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('phone'), phone }),
      z.strictObject({
        kind: z.literal('wallet'),
        address: z
          .string()
          .trim()
          .regex(/^[GCM][A-Z2-7]{55,68}$/),
      }),
      z.strictObject({ kind: z.literal('link') }),
      nearbyRecipient,
    ]),
    note: memo,
  }),
  z.strictObject({ kind: z.literal('request'), ...amount, phone: phone.optional(), note: memo }),
  z.strictObject({ kind: z.literal('pay_request'), id }),
  z.strictObject({ kind: z.literal('pay_charge'), id, amountCents: cents.optional() }),
  z.strictObject({
    kind: z.literal('charge'),
    mode: z.enum(['dynamic_qr', 'static_qr', 'payment_link', 'payment_code']),
    currency: fiat,
    amountCents: cents.optional(),
    concept: label,
    detail: memo,
    branchId: id.optional(),
    registerId: id.optional(),
  }),
  z.strictObject({
    kind: z.literal('schedule_report'),
    cadence: z.enum(MERCHANT_REPORT_CADENCES).nullable(),
  }),
  z.strictObject({ kind: z.literal('refund'), id, reason: memo }),
  z.strictObject({ kind: z.literal('cancel_charge'), id }),
  z.strictObject({ kind: z.literal('cancel_request'), id }),
  z.strictObject({ kind: z.literal('return_link'), id }),
  z.strictObject({
    kind: z.literal('quote'),
    fromCurrency: currency,
    toCurrency: currency,
    amountCents: cents,
  }),
  z.strictObject({ kind: z.literal('swap'), quoteId: id, delegationId: id.optional() }),
  z.strictObject({ kind: z.literal('permission'), terms: scopeInput }),
  z.strictObject({ kind: z.literal('revoke_permission'), id }),
  z.strictObject({
    kind: z.literal('ramp'),
    mode: z.enum(['deposit', 'withdraw']),
    provider: z.string().trim().min(1).max(180),
    login: walletProof.extend({ requestId: commandKey }).optional(),
    ...amount,
  }),
  z.strictObject({ kind: z.literal('cashout'), id }),
  z.strictObject({ kind: z.literal('receipt_preference'), enabled: z.boolean() }),
  z.strictObject({ kind: z.literal('test_money') }),
  z.strictObject({ kind: z.literal('kyc') }),
  z.strictObject({
    kind: z.literal('savings'),
    mode: z.enum(['deposit', 'withdraw']),
    vaultId: id,
    amountCents: cents,
  }),
  z.strictObject({ kind: z.literal('policy'), dailyLimitCents: cents, singleTxLimitCents: cents }),
  z.strictObject({ kind: z.literal('save_contact'), name: label, phone }),
  z.strictObject({ kind: z.literal('remove_contact'), id }),
  z.strictObject({ kind: z.literal('retry_approval'), id }),
  z.strictObject({ kind: z.literal('cancel_approval'), id }),
  z.strictObject({
    kind: z.literal('alert'),
    ...fxAlertFields,
  }),
  z.strictObject({ kind: z.literal('cancel_alert'), id }),
  z.strictObject({ kind: z.literal('delete_account') }),
]);
export type WalletDeletionCheck = DeletionCheckResult & { readonly ok: true };
export type WalletAction = z.infer<typeof walletActionSchema>;
export type WalletContact = { id: string; name: string; phone: string; avatarUrl: string | null };
export type WalletCharge = {
  id: string;
  mode: MerchantChargeMode;
  concept: string;
  currency: string;
  amountCents: number | null;
  status: MerchantChargeStatus;
  receiptDelivery?: WalletReceiptStatus;
  refundRetryAt?: string | null;
  createdAt: string;
  expiresAt: string | null;
  payUrl: string;
  qrSvgUrl: string;
  paymentCode: string | null;
  paymentCodeExpiresAt: string | null;
};
export type WalletChargePage = {
  charges: WalletCharge[];
  nextChargeCursor: string | null;
};
export const chargeLookup = z.strictObject({ id });
export type WalletReceiptStatus = import('@stellar-whatsapp/intelligence').WalletReceiptStatus;
export type WalletQuote = {
  quoteId: string;
  fromCurrency: string;
  toCurrency: string;
  amountCents: number;
  receiveCents: number;
  minimumReceiveCents: number;
  feeCents: number;
  rate: string;
  expiresAt: string;
};
/** Dollars to try Pasillo with. They exist only on the test network. */
export type TestMoney = { amountCents: number; state: 'offered' | 'coming' };
export interface WalletView extends WalletChargePage {
  ok: true;
  expiresAt: string;
  access: { passkeyMatchesSite: boolean; priorGuardian: boolean };
  profile: {
    receiptOptIn: boolean | null;
    name: string | null;
    locale: string | null;
    phone: string;
    avatarUrl: string | null;
  };
  accounts: { address: string; network: string }[];
  balances:
    | { currency: string; assetCode: string; network: string; availableCents: number }[]
    | null;
  insights: WalletInsightsSnapshot;
  insightsSpec?: WalletInsightsUiSpec;
  activity: ActivityEntry[];
  nextCursor: string | null;
  /** Requests sent to this customer that they can pay now. */
  requests: ActivityLine[];
  approvals: {
    id: string;
    kind: string;
    label: string;
    status: string;
    amountCents: number;
    currency: string;
    createdAt: string;
    expiresAt: string;
    approvalUrl?: string;
    linkId?: string;
    linkUrl?: string;
    phone?: string;
    receiptDelivery?: WalletReceiptStatus;
  }[];
  contacts: WalletContact[];
  links: {
    id: string;
    kind: 'claimable_link' | 'payment_request';
    amountCents: number;
    currency: string;
    status: string;
    expiresAt: string;
    url?: string;
    phone?: string;
  }[];
  nextCashCursor: string | null;
  cash: {
    id: string;
    provider: string;
    mode: string;
    amountCents: number | null;
    currency: string;
    status: string;
    url: string | null;
    expiresAt: string;
    readyToPay: boolean;
    pickupAvailable: boolean;
  }[];
  verification:
    | { status: string; url?: never; expiresAt?: never }
    | { status: string; url: string; expiresAt: string };
  permissions: DraftLimitView[];
  limits: ReturnType<typeof import('../approval/limits').limitView>;
  alerts: Awaited<ReturnType<typeof fxAlertViews>>;
  capabilities: {
    sendCurrencies: z.infer<typeof fiat>[];
    claimCurrencies: z.infer<typeof fiat>[];
    requestCurrencies: z.infer<typeof fiat>[];
    merchantWebhooks: boolean;
    merchantCurrencies: z.infer<typeof fiat>[];
    swapPairs: { fromCurrency: string; toCurrency: string }[];
    rampProviders: CashProvider[];
    vaults: { id: string; name: string; currency: string; balanceCents: number }[];
    verification: boolean;
    policy: boolean;
    guardian: false;
    permissions: boolean;
    permissionBounds: typeof preparationBounds;
    alertPairs: AlertPair[];
    testMoney: TestMoney | null;
  };
}
