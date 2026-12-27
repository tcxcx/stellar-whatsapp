import { describe, expect, test } from 'bun:test';
import { createMemoryHarnessStore } from '@stellar-whatsapp/db';
import { walletPolicy, walletCharge, resolveEffectiveWalletPolicy, limitView } from './limits';

describe('Pasillo spending policy', () => {
  const current = {
    WALLET_LIMITS: { singleUsdCents: 4000, rolling24hUsdCents: 10000 },
    ENVIRONMENT: 'production',
  };
  test('requires a valid deployment policy on production and never raises a ceiling from a personal setting', async () => {
    const basePolicy = walletPolicy(current);
    expect(basePolicy).toMatchObject({
      maxSingleTransferCents: 4000,
      maxDailyVolumeCents: 10000,
      requirePasskeyAboveCents: 0,
    });
    for (const config of [
      { ENVIRONMENT: 'production' },
      { STELLAR_NETWORK: 'stellar-mainnet' },
      { ...current, WALLET_LIMITS: { singleUsdCents: 200, rolling24hUsdCents: 100 } },
    ]) {
      expect(walletPolicy(config).maxDailyVolumeCents).toBe(0);
    }
    const store = createMemoryHarnessStore();
    const effective = await resolveEffectiveWalletPolicy({
      store,
      customerId: 'sam',
      wallet: { onchainPolicy: { dailyLimitCents: 5500, singleTxLimitCents: 5000 } },
      basePolicy,
      now: new Date(),
    });
    expect(limitView(effective)).toMatchObject({
      dailyLimitCents: 5500,
      singleTxLimitCents: 4000,
      spentLast24hCents: 0,
      maximumDailyCents: 10000,
      maximumSingleCents: 4000,
    });
  });
  test('values euro debits at a fresh USD quote and rounds up without reinterpreting another currency as dollars', async () => {
    const requests: object[] = [];
    const amount = {
      sessionKind: 'transfer',
      intent: { actionKind: 'p2p_fiat_transfer', displayCurrency: 'EUR', displayAmountCents: 1100 },
    } as const;
    expect(
      await walletCharge(amount, async (query) => {
        requests.push(query);
        return 1.234567;
      })
    ).toBe(1359);
    expect(requests).toEqual([{ fromCurrency: 'EUR', toCurrency: 'USD', amountMajor: '11.00' }]);
    for (const quote of [undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(await walletCharge(amount, async () => quote)).toBeNull();
    }
    expect(await walletCharge(amount, async () => 1.1)).toBe(1210);
    expect(await walletCharge({ ...amount, sessionKind: 'payment_request' }, async () => 1.1)).toBe(
      1210
    );
    expect(
      await walletCharge(
        {
          sessionKind: 'payment_request',
          intent: { ...amount.intent, actionKind: 'claimable_payment_link' },
        },
        async () => {
          throw Error();
        }
      )
    ).toBe(0);
    expect(
      await walletCharge(
        {
          sessionKind: 'policy_update',
          intent: { ...amount.intent, actionKind: 'update_spending_policy' },
        },
        async () => {
          throw Error();
        }
      )
    ).toBe(0);
  });
});
