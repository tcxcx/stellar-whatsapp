import {
  cashFees,
  cashLimits,
  priceCashWithdrawal,
  type CashProvider,
  type CashAvailability,
  centsToDollarString,
  isProviderNotConfiguredError,
  isRemittanceCountryCode,
  listCorridors,
  ProviderNotConfiguredError,
  type ToolRemittanceEstimate,
} from '@stellar-whatsapp/intelligence';
import {
  discoverStellarAnchor,
  anchorDisplayName,
  listVerifiedStellarAnchors,
} from '@stellar-whatsapp/wallet-stellar';
import { type extractLiveFxRate, QuoteSchema } from './domain';
import { AnchorError, rampConfig, type RampProviderEnv } from './provider';

export function cashMarkets(raw?: string) {
  const countries = new Set(raw?.split(',').map((v) => v.trim().toUpperCase()));
  return listCorridors().filter(
    (c) =>
      c.receiveCurrency === 'USD' &&
      countries.has(c.countryCode) &&
      c.deliveryRails.includes('cash_pickup')
  );
}

export function cashCorridors(env?: RampProviderEnv) {
  const config = rampConfig(env);
  const seconds = env?.RAMP_ESTIMATE_TTL_SECONDS?.trim();
  const ttlSeconds = seconds && /^\d{1,4}$/.test(seconds) ? Number(seconds) : 0;
  if (!config.moneyGramReady || !config.moneyGramDomain || ttlSeconds < 1 || ttlSeconds > 3600)
    return [];
  return cashMarkets(env?.MONEYGRAM_CASH_COUNTRIES).map(
    ({ countryCode, countryName, receiveCurrency }) => ({
      countryCode,
      countryName,
      receiveCurrency,
      provider: 'moneygram_ramps' as const,
      deliveryRails: ['cash_pickup'] as const,
      mode: 'estimate' as const,
      executable: false as const,
      ttlSeconds,
    })
  );
}

export function cashProviders(
  env: RampProviderEnv,
  canWithdraw: boolean,
  canLogin: boolean
): CashProvider[] {
  const config = rampConfig(env);
  if (!config.network) return [];
  const rows: CashProvider[] = [];
  const modes: CashProvider['modes'] = canWithdraw ? ['deposit', 'withdraw'] : ['deposit'];
  if (config.moneyGramReady && (!config.requiresPasskey || canLogin)) {
    rows.push({
      id: 'moneygram',
      name: 'MoneyGram',
      currency: 'USD',
      modes,
      ...(config.requiresPasskey ? { requiresPasskey: true } : {}),
      countries: {
        deposit: cashMarkets(env.MONEYGRAM_DEPOSIT_COUNTRIES).map((row) => row.countryCode),
        withdraw: canWithdraw
          ? cashMarkets(env.MONEYGRAM_CASH_COUNTRIES).map((row) => row.countryCode)
          : [],
      },
    });
  }
  for (const { domain, assets } of listVerifiedStellarAnchors(config.network)) {
    if (!config.sep24Anchors.includes(domain)) continue;
    for (const asset of assets) {
      if (asset !== 'USDC' && asset !== 'EURC') continue;
      rows.push({
        id: domain,
        name: anchorDisplayName(config.network, domain),
        currency: asset === 'USDC' ? 'USD' : 'EUR',
        modes,
      });
    }
  }
  return rows;
}

export async function cashAvailability(
  rows: CashProvider[],
  env: RampProviderEnv,
  fetchImpl?: typeof fetch
): Promise<CashAvailability[]> {
  const lookups = new Map<string, ReturnType<typeof discoverStellarAnchor>>();
  return Promise.all(
    rows.map(async (row): Promise<CashAvailability> => {
      let terms: CashAvailability['terms'] = null;
      try {
        if (row.id === 'moneygram') terms = await moneyGramTerms(env, fetchImpl);
        else {
          let discovery = lookups.get(row.id);
          if (!discovery) {
            discovery = discoverStellarAnchor({ domain: row.id, fetchImpl });
            lookups.set(row.id, discovery);
          }
          const provider = await discovery;
          const info = provider.sep24Info;
          const code = row.currency === 'USD' ? 'USDC' : 'EURC';
          if (provider.ok && info)
            terms = {
              deposit: cashLimits(info.deposit[code]),
              withdraw: cashLimits(info.withdraw[code]),
              estimates: false,
            };
        }
      } catch {
        terms = null;
      }
      const modes = row.modes.filter((kind) => !!terms?.[kind]);
      const deposit = modes.includes('deposit');
      const withdraw = modes.includes('withdraw');
      return {
        ...row,
        modes,
        ...(row.countries
          ? {
              countries: {
                deposit: deposit ? row.countries.deposit : [],
                withdraw: withdraw ? row.countries.withdraw : [],
              },
            }
          : {}),
        terms: terms
          ? {
              deposit: deposit ? terms.deposit : null,
              withdraw: withdraw ? terms.withdraw : null,
              estimates: withdraw && terms.estimates,
            }
          : null,
      };
    })
  );
}

export async function moneyGramTerms(env: RampProviderEnv | undefined, fetchImpl?: typeof fetch) {
  const { moneyGramDomain: domain, moneyGramReady } = rampConfig(env);
  if (!moneyGramReady || !domain) throw new AnchorError('PROVIDER_UNAVAILABLE', 503);
  const provider = await discoverStellarAnchor({ domain, fetchImpl });
  const info = provider.sep24Info;
  if (!provider.ok || !info) throw new AnchorError('RAMP_PROVIDER_TERMS_UNAVAILABLE', 503);
  const deposit = cashLimits(info.deposit['USDC']);
  const withdraw = cashLimits(info.withdraw['USDC']);
  return {
    deposit,
    withdraw,
    estimates: !!cashFees(info.withdraw['USDC']) && cashCorridors(env).length > 0,
  };
}

export async function estimateCashWithdrawal(
  input: unknown,
  env: RampProviderEnv | undefined,
  now: Date,
  fetchImpl: typeof fetch | undefined,
  convert: (amount: string) => Promise<ReturnType<typeof extractLiveFxRate>>
): Promise<ToolRemittanceEstimate> {
  const parsed = QuoteSchema.safeParse(input);
  if (!parsed.success) throw new AnchorError('INVALID_ESTIMATE_REQUEST', 400);
  const { sendAmountCents, sendCurrency, deliveryRail } = parsed.data;
  const country = parsed.data.destinationCountry ?? parsed.data.corridor?.slice(3) ?? '';
  const corridor = parsed.data.corridor ?? (sendCurrency === 'EUR' ? 'EU-' : 'US-') + country;
  if (
    !isRemittanceCountryCode(country) ||
    corridor.slice(3) !== country ||
    corridor.startsWith('EU-') !== (sendCurrency === 'EUR')
  ) {
    throw new AnchorError('UNSUPPORTED_CORRIDOR', 400);
  }
  const route = cashCorridors(env).find((c) => c.countryCode === country);
  const { network, moneyGramDomain } = rampConfig(env);
  if (!route || !network || !moneyGramDomain || deliveryRail !== 'cash_pickup') {
    throw new ProviderNotConfiguredError(
      'MONEYGRAM',
      ['MONEYGRAM_CASH_COUNTRIES', 'RAMP_ESTIMATE_TTL_SECONDS'],
      'A cash estimate is unavailable for this destination or payout method.'
    );
  }
  const provider = await discoverStellarAnchor({ domain: moneyGramDomain, fetchImpl });
  const terms = provider.sep24Info?.withdraw['USDC'];
  if (!provider.ok || !cashFees(terms)) {
    throw new AnchorError('RAMP_FEES_UNAVAILABLE', 503);
  }
  let expiresAt = now.getTime() + route.ttlSeconds * 1000;
  let fx: ReturnType<typeof extractLiveFxRate> | undefined;
  let requiresStableFx = false;
  if (sendCurrency === 'EUR') {
    fx = await convert(centsToDollarString(sendAmountCents)).catch((err) => {
      if (isProviderNotConfiguredError(err)) throw err;
      throw new AnchorError('RAMP_FX_UNAVAILABLE', 502);
    });
    const arcNetwork = network === 'stellar-mainnet' ? 'arc-mainnet' : 'arc-testnet';
    if (
      (fx.settlementNetwork !== network && fx.settlementNetwork !== arcNetwork) ||
      (fx.expiresAt !== null && !(Date.parse(fx.expiresAt) > now.getTime()))
    ) {
      throw new AnchorError('RAMP_FX_MISMATCH', 502);
    }
    if (fx.expiresAt !== null) expiresAt = Math.min(expiresAt, Date.parse(fx.expiresAt));
    requiresStableFx = fx.settlementNetwork === arcNetwork;
  }
  const price = priceCashWithdrawal(parsed.data, terms, fx);
  if (!price.ok) {
    switch (price.reason) {
      case 'below_fee':
        throw new AnchorError('RAMP_AMOUNT_BELOW_FEE', 422);
      case 'outside_limits':
        throw new AnchorError('RAMP_AMOUNT_OUTSIDE_PROVIDER_LIMITS', 422);
      case 'missing_fees':
        throw new AnchorError('RAMP_FEES_UNAVAILABLE', 503);
      case 'invalid_amount':
        throw new AnchorError('INVALID_ESTIMATE_REQUEST', 400);
      case 'invalid_conversion':
        throw new AnchorError('RAMP_FX_MISMATCH', 502);
    }
  }
  return {
    mode: route.mode,
    executable: route.executable,
    provider: route.provider,
    quoteId: crypto.randomUUID(),
    corridor,
    destinationCountry: country,
    countryName: route.countryName,
    deliveryRail,
    sendCurrency,
    receiveCurrency: 'USD',
    feeCurrency: 'USD',
    sendAmountCents,
    feeCents: price.feeCents,
    receiveAmountCents: price.receiveAmountCents,
    fxRate: price.fxRate,
    requiresStableFx,
    expiresAt: new Date(expiresAt).toISOString(),
  };
}
