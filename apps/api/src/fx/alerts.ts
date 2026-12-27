import { fxAlertConsent, fxAlertFields, supportsAlertPair } from '@stellar-whatsapp/intelligence';
import type { CustomerWalletRecord, FxRateAlertRecord, HarnessStore } from '@stellar-whatsapp/db';
import { resolveLanguageCode } from '@stellar-whatsapp/i18n';
import { sendWhatsAppTemplateMessage } from '@stellar-whatsapp/whatsapp';
import { minorUnitsToDecimal } from './stablefx/providers';
import {
  DEFAULT_HMAC_REPLAY_WINDOW_SECONDS,
  MAX_HMAC_FUTURE_SKEW_SECONDS,
} from '@stellar-whatsapp/harness';
import type { ChannelAdapterConfig } from '@stellar-whatsapp/whatsapp';
import { z } from 'zod';
import type { ApiWorkerEnv } from '../app';
import { stellarNetwork, walletOnNetwork } from '../chain-config';
import { linkedWhatsAppRecipient, templateConfig, templateSubmission } from '../whatsapp-template';

const currencies = new Set(Intl.supportedValuesOf('currency'));

export function fxAlertConfig(
  env: ApiWorkerEnv | undefined,
  adapter: ChannelAdapterConfig,
  serviceSecret: string | undefined
) {
  const secret = env?.FX_RATES_WEBHOOK_SECRET?.trim();
  if (
    !secret ||
    !env?.FX_RATES_PAIRS ||
    [
      serviceSecret,
      env.HARNESS_HMAC_SECRET,
      env.AUTH_SESSION_SECRET,
      env.STABLEFX_HMAC_SECRET,
      env.APPROVAL_CONTINUATION_SECRET,
      env.WHATSAPP_APP_SECRET,
      adapter.whatsappAccessToken,
    ].some((key) => key?.trim() === secret)
  )
    return null;
  const config = templateConfig.safeParse({
    WHATSAPP_ACCESS_TOKEN: adapter.whatsappAccessToken,
    WHATSAPP_PHONE_NUMBER_ID: adapter.whatsappPhoneNumberId,
    template: env.WHATSAPP_FX_ALERT_TEMPLATE,
    language: env.WHATSAPP_FX_ALERT_LANGUAGE,
  });
  if (!config.success) return null;
  const pairs = [];
  for (const key of new Set(env.FX_RATES_PAIRS.split(',').map((pair) => pair.trim()))) {
    const [fromCurrency, toCurrency] = key.split('/');
    if (
      !fromCurrency ||
      !toCurrency ||
      fromCurrency === toCurrency ||
      key !== fromCurrency + '/' + toCurrency ||
      !currencies.has(fromCurrency) ||
      !currencies.has(toCurrency)
    )
      return null;
    pairs.push({ fromCurrency, toCurrency });
  }
  return { ...config.data, pairs, secret, network: stellarNetwork(env) };
}
export type FxAlertConfig = NonNullable<ReturnType<typeof fxAlertConfig>>;

const rateEvent = z.strictObject({
  baseCurrency: fxAlertFields.fromCurrency,
  quoteCurrency: fxAlertFields.toCurrency,
  rateMicros: fxAlertFields.rateMicros,
  observedAt: z.iso.datetime({ offset: true }),
});

export function readRateEvent(value: unknown, config: FxAlertConfig, now: Date) {
  const parsed = rateEvent.safeParse(value);
  if (!parsed.success) return null;
  const { baseCurrency, quoteCurrency, observedAt } = parsed.data;
  const ageMs = now.getTime() - Date.parse(observedAt);
  if (
    !Number.isFinite(ageMs) ||
    ageMs > DEFAULT_HMAC_REPLAY_WINDOW_SECONDS * 1000 ||
    ageMs < -MAX_HMAC_FUTURE_SKEW_SECONDS * 1000 ||
    !supportsAlertPair(config.pairs, { fromCurrency: baseCurrency, toCurrency: quoteCurrency })
  )
    return null;
  return parsed.data;
}

export interface EvaluateFxRateAlertsInput {
  readonly store: HarnessStore;
  readonly config: FxAlertConfig;
  readonly price: z.infer<typeof rateEvent>;
  readonly sendWhatsAppTemplateImpl?: typeof sendWhatsAppTemplateMessage;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => Date;
}

export interface EvaluatedFxRateAlertOutcome {
  readonly alertId: string;
  readonly pair: string;
  readonly currentRate: number;
  readonly targetRate: number;
  readonly locale: string;
  readonly notified: boolean;
  readonly status: 'triggered' | 'delivery_unconfirmed' | 'delivery_failed';
}

export interface EvaluateFxRateAlertsResult {
  readonly ok: true;
  readonly checked: number;
  readonly triggered: number;
  readonly alerts: readonly EvaluatedFxRateAlertOutcome[];
}

export async function fxRecipient(
  store: HarnessStore,
  wallet: CustomerWalletRecord,
  config: FxAlertConfig
) {
  if (
    !wallet.stellarDeployed ||
    !wallet.stellarAddress ||
    !wallet.passkeyCredentialId ||
    !wallet.passkeyPublicKeySpki ||
    !walletOnNetwork(wallet, config.network)
  )
    return null;
  return linkedWhatsAppRecipient(store, wallet);
}

async function submitRate(
  input: EvaluateFxRateAlertsInput,
  phone: string,
  pair: string,
  target: number
): Promise<EvaluatedFxRateAlertOutcome['status']> {
  const { config, price } = input;
  const values = [
    pair,
    minorUnitsToDecimal(String(price.rateMicros), 6),
    minorUnitsToDecimal(String(target), 6),
  ];
  const send = input.sendWhatsAppTemplateImpl ?? sendWhatsAppTemplateMessage;
  const request = input.fetchImpl ?? fetch;
  try {
    const result = await send(
      {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        type: 'template',
        to: phone,
        template: {
          name: config.template,
          language: { code: config.language },
          components: [
            { type: 'body', parameters: values.map((text) => ({ type: 'text', text })) },
          ],
        },
      },
      {
        accessToken: config.WHATSAPP_ACCESS_TOKEN,
        phoneNumberId: config.WHATSAPP_PHONE_NUMBER_ID,
        fetchImpl: Object.assign(
          (url: RequestInfo | URL, init?: RequestInit) =>
            request(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(10_000) }),
          { preconnect: request.preconnect }
        ),
      }
    );
    if (!result.ok)
      return result.status >= 400 && result.status < 500 && result.status !== 408
        ? 'delivery_failed'
        : 'delivery_unconfirmed';
    return templateSubmission.safeParse(result.responseBody).success
      ? 'triggered'
      : 'delivery_unconfirmed';
  } catch {
    return 'delivery_unconfirmed';
  }
}

export async function evaluateActiveFxRateAlerts(
  input: EvaluateFxRateAlertsInput
): Promise<EvaluateFxRateAlertsResult> {
  const { store, config, price } = input;
  const { baseCurrency, quoteCurrency, rateMicros, observedAt } = price;
  const now = input.now?.() ?? new Date();
  if (!readRateEvent(price, config, now)) throw new Error('INVALID_RATE_EVENT');
  const rows = await store.listFxRateAlerts({ status: 'active', baseCurrency, quoteCurrency });
  const nowIso = now.toISOString();
  const observed = Date.parse(observedAt);
  const pair = baseCurrency + '/' + quoteCurrency;
  const currentRate = rateMicros / 1_000_000;
  const outcomes: EvaluatedFxRateAlertOutcome[] = [];

  async function evaluate(alert: FxRateAlertRecord) {
    if (
      !alert.consentBinding ||
      !alert.whatsappUserId ||
      !(Date.parse(alert.createdAt) <= observed) ||
      (alert.cooldownUntil && !(Date.parse(alert.cooldownUntil) <= observed)) ||
      !Number.isSafeInteger(alert.targetRateMicros) ||
      alert.targetRateMicros <= 0 ||
      !(
        (alert.direction === 'above' && rateMicros >= alert.targetRateMicros) ||
        (alert.direction === 'below' && rateMicros <= alert.targetRateMicros)
      )
    )
      return;
    const wallet = await store.getCustomerWallet(alert.customerId);
    if (
      !wallet ||
      wallet.workspaceId !== alert.workspaceId ||
      wallet.whatsappUserId !== alert.whatsappUserId ||
      alert.consentBinding !== (await fxAlertConsent(wallet, alert))
    )
      return;
    const phone = await fxRecipient(store, wallet, config);
    if (!phone) return;
    const claimed = await store.updateFxRateAlert(alert.id, {
      status: 'delivery_unconfirmed',
      expectedStatus: 'active',
      expectedUpdatedAt: alert.updatedAt,
      lastTriggeredAt: nowIso,
      observedRateMicros: rateMicros,
      updatedAt: nowIso,
    });
    if (!claimed) return;

    const status = await submitRate(input, phone, pair, claimed.targetRateMicros);
    if (status !== 'delivery_unconfirmed') {
      await store.updateFxRateAlert(claimed.id, {
        status,
        expectedStatus: 'delivery_unconfirmed',
        expectedUpdatedAt: nowIso,
        updatedAt: nowIso,
      });
    }
    const outcome = {
      alertId: alert.id,
      pair,
      currentRate,
      targetRate: claimed.targetRateMicros / 1_000_000,
      locale: resolveLanguageCode(config.language, 'es'),
      status,
      notified: status === 'triggered',
    };
    await store.recordAuditEvent({
      workspaceId: alert.workspaceId,
      actorUserId: alert.customerId,
      category: 'alerts',
      action: 'alerts.fx_rate_triggered',
      targetType: 'fx_rate_alert',
      targetId: alert.id,
      metadata: { ...outcome, direction: claimed.direction, observedAt },
    });
    outcomes.push(outcome);
  }

  for (let first = 0; first < rows.length; first += 6) {
    const batch = await Promise.allSettled(rows.slice(first, first + 6).map(evaluate));
    if (batch.some((result) => result.status === 'rejected'))
      throw new Error('FX_EVENT_UNAVAILABLE');
  }
  return { ok: true, checked: rows.length, triggered: outcomes.length, alerts: outcomes };
}
