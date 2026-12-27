import {
  hashSecretToken,
  type CustomerWalletRecord,
  type FxRateAlertRecord,
  type HarnessStore,
} from '@stellar-whatsapp/db';
import { z } from 'zod';

const currency = z.string().regex(/^[A-Z]{3}$/);
export const fxAlertFields = {
  fromCurrency: currency,
  toCurrency: currency,
  direction: z.enum(['above', 'below']),
  rateMicros: z.number().int().safe().positive(),
};

export type AlertPair = { fromCurrency: string; toCurrency: string };
export function supportsAlertPair(pairs: readonly AlertPair[], terms: AlertPair) {
  return pairs.some(
    (p) => p.fromCurrency === terms.fromCurrency && p.toCurrency === terms.toCurrency
  );
}

export function fxAlertConsent(
  wallet: CustomerWalletRecord,
  terms: Pick<
    FxRateAlertRecord,
    'baseCurrency' | 'quoteCurrency' | 'direction' | 'targetRateMicros'
  >
) {
  return hashSecretToken(
    JSON.stringify([
      wallet.workspaceId,
      wallet.customerId,
      wallet.whatsappUserId,
      wallet.stellarNetwork,
      wallet.stellarAddress,
      wallet.passkeyCredentialId,
      wallet.passkeyPublicKeySpki,
      terms.baseCurrency,
      terms.quoteCurrency,
      terms.direction,
      terms.targetRateMicros,
    ]),
    'pasillo:fx-alert-consent:v1'
  );
}

export async function fxAlertViews(
  wallet: CustomerWalletRecord,
  rows: readonly FxRateAlertRecord[],
  pairs: readonly AlertPair[]
) {
  const owned = rows.filter(
    (row) => row.workspaceId === wallet.workspaceId && row.customerId === wallet.customerId
  );
  const active = owned.filter((row) => row.status === 'active');
  const history = owned
    .filter(
      (row) =>
        row.consentBinding &&
        row.lastTriggeredAt &&
        (row.status === 'triggered' ||
          row.status === 'delivery_failed' ||
          row.status === 'delivery_unconfirmed')
    )
    .sort((a, b) => Date.parse(b.lastTriggeredAt!) - Date.parse(a.lastTriggeredAt!))
    .slice(0, 12);
  return Promise.all(
    [...active, ...history].map(async (row) => {
      const terms = {
        fromCurrency: row.baseCurrency,
        toCurrency: row.quoteCurrency,
        direction: row.direction,
        rateMicros: row.targetRateMicros,
      };
      const status =
        row.status === 'active' &&
        (!supportsAlertPair(pairs, terms) ||
          !row.whatsappUserId ||
          row.whatsappUserId !== wallet.whatsappUserId ||
          !row.consentBinding ||
          row.consentBinding !== (await fxAlertConsent(wallet, row)))
          ? ('unavailable' as const)
          : row.status;
      return {
        id: row.id,
        ...terms,
        status,
        observedRateMicros: row.observedRateMicros,
        lastTriggeredAt: row.lastTriggeredAt,
      };
    })
  );
}

export async function cancelFxAlert(
  store: HarnessStore,
  wallet: CustomerWalletRecord,
  id: string,
  now: Date
) {
  const alert = (
    await store.listFxRateAlerts({ customerId: wallet.customerId, status: 'active' })
  ).find((row) => row.workspaceId === wallet.workspaceId && row.id === id);
  if (!alert) return null;
  return store.updateFxRateAlert(alert.id, {
    expectedStatus: 'active',
    expectedUpdatedAt: alert.updatedAt,
    status: 'cancelled',
    updatedAt: now.toISOString(),
  });
}
