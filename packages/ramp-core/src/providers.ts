import { z } from 'zod';
import { ProviderNotConfiguredError } from './errors';

const RELOADLY_OAUTH_URL = 'https://auth.reloadly.com/oauth/token';
const RELOADLY_TOPUPS_PROD_URL = 'https://topups.reloadly.com';
const RELOADLY_TOPUPS_SANDBOX_URL = 'https://topups-sandbox.reloadly.com';
const RELOADLY_UTILITIES_PROD_URL = 'https://utilities.reloadly.com';
const RELOADLY_UTILITIES_SANDBOX_URL = 'https://utilities-sandbox.reloadly.com';
const STRIPE_ONRAMP_SESSIONS_URL = 'https://api.stripe.com/v1/crypto/onramp_sessions';
const COINBASE_ONRAMP_TOKEN_URL = 'https://api.developer.coinbase.com/onramp/v1/token';
const COINBASE_PAY_HOSTED_URL = 'https://pay.coinbase.com/buy/select-asset';
const HTTP_TIMEOUT_MS = 15_000;
const TOKEN_REFRESH_SKEW_MS = 60_000;

const ReloadlyOAuthResponseSchema = z.object({
  access_token: z.string().min(1),
  token_type: z.string().optional(),
  expires_in: z.number().positive().optional(),
});

const ReloadlyOperatorResponseSchema = z.object({
  operatorId: z.number().int().positive(),
  name: z.string().min(1),
  country: z
    .object({
      isoName: z.string().min(2).optional(),
      name: z.string().optional(),
    })
    .optional(),
  denominationType: z.string().optional(),
  senderCurrencyCode: z.string().optional(),
  destinationCurrencyCode: z.string().optional(),
  minAmount: z.number().nullable().optional(),
  maxAmount: z.number().nullable().optional(),
  fixedAmounts: z.array(z.number()).optional(),
  fx: z
    .object({
      rate: z.number().positive().optional(),
      currencyCode: z.string().optional(),
    })
    .optional(),
});

const ReloadlyTopupResponseSchema = z.object({
  transactionId: z.union([z.number().int(), z.string().min(1)]),
  status: z.string().min(1),
  operatorTransactionId: z.string().nullable().optional(),
  customIdentifier: z.string().nullable().optional(),
  operatorId: z.number().int().optional(),
  operatorName: z.string().optional(),
  deliveredAmount: z.number().optional(),
  deliveredAmountCurrencyCode: z.string().optional(),
  requestedAmount: z.number().optional(),
  requestedAmountCurrencyCode: z.string().optional(),
  transactionDate: z.string().optional(),
});

const ReloadlyBillerItemSchema = z.object({
  id: z.number().int().positive(),
  name: z.string().min(1),
  countryIsoCode: z.string().optional(),
  countryCode: z.string().optional(),
  type: z.string().optional(),
  serviceType: z.string().optional(),
  localTransactionCurrencyCode: z.string().optional(),
  internationalTransactionCurrencyCode: z.string().optional(),
  minLocalTransactionAmount: z.number().nullable().optional(),
  maxLocalTransactionAmount: z.number().nullable().optional(),
  minInternationalTransactionAmount: z.number().nullable().optional(),
  maxInternationalTransactionAmount: z.number().nullable().optional(),
});

const ReloadlyBillersResponseSchema = z.union([
  z.array(ReloadlyBillerItemSchema),
  z.object({
    content: z.array(ReloadlyBillerItemSchema),
  }),
]);

const ReloadlyBillPayResponseSchema = z.object({
  id: z.union([z.number().int(), z.string().min(1)]),
  status: z.string().min(1),
  referenceId: z.string().nullable().optional(),
  code: z.string().nullable().optional(),
  message: z.string().nullable().optional(),
  submittedAt: z.string().optional(),
  finalStatusAvailabilityAt: z.string().nullable().optional(),
});

const StripeOnrampSessionResponseSchema = z.object({
  id: z.string().min(1),
  client_secret: z.string().min(1),
  redirect_url: z.string().url().optional(),
  status: z.string().optional(),
});

const CoinbaseOnrampTokenResponseSchema = z.union([
  z.object({
    token: z.string().min(1),
    channel_id: z.string().optional(),
  }),
  z.object({
    data: z.object({
      token: z.string().min(1),
      channel_id: z.string().optional(),
    }),
  }),
]);

function resolveFetch(fetchImpl?: typeof fetch): typeof fetch {
  return fetchImpl ?? (((input, init) => globalThis.fetch(input, init)) as typeof fetch);
}

async function readErrorBody(response: Response): Promise<string> {
  const text = await response.text().catch(() => '');
  return text.trim().slice(0, 500) || response.statusText || 'request failed';
}

function normalizeCountryCode(raw: string): string {
  const code = raw.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) {
    throw new Error(`Invalid ISO-3166 alpha-2 country code "${raw}".`);
  }
  return code;
}

function normalizePhoneDigits(raw: string): string {
  const digits = raw.replace(/[^\d]/g, '');
  if (digits.length < 7 || digits.length > 16) {
    throw new Error(`Invalid phone number "${raw}".`);
  }
  return digits;
}

interface ReloadlyTokenCache {
  readonly accessToken: string;
  readonly expiresAtMs: number;
}

function createReloadlyTokenProvider(config: {
  readonly providerName: 'RELOADLY_TOPUPS' | 'RELOADLY_UTILITIES';
  readonly clientId?: string;
  readonly clientSecret?: string;
  readonly audience: string;
  readonly fetchImpl: typeof fetch;
}): () => Promise<string> {
  const clientId = config.clientId?.trim();
  const clientSecret = config.clientSecret?.trim();
  let cached: ReloadlyTokenCache | null = null;

  return async () => {
    if (!clientId || !clientSecret) {
      const missingEnvVars: string[] = [];
      if (!clientId) missingEnvVars.push('RELOADLY_CLIENT_ID');
      if (!clientSecret) missingEnvVars.push('RELOADLY_CLIENT_SECRET');
      throw new ProviderNotConfiguredError(config.providerName, missingEnvVars);
    }

    const nowMs = Date.now();
    if (cached && cached.expiresAtMs - TOKEN_REFRESH_SKEW_MS > nowMs) {
      return cached.accessToken;
    }

    const response = await config.fetchImpl(RELOADLY_OAUTH_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: 'client_credentials',
        audience: config.audience,
      }),
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });

    if (!response.ok) {
      const body = await readErrorBody(response);
      throw new Error(`Reloadly OAuth API ${response.status}: ${body}`);
    }

    const parsed = ReloadlyOAuthResponseSchema.parse(await response.json());
    const expiresInSeconds = parsed.expires_in ?? 3_600;
    cached = {
      accessToken: parsed.access_token,
      expiresAtMs: nowMs + expiresInSeconds * 1_000,
    };
    return parsed.access_token;
  };
}

export interface ReloadlyClientConfig {
  readonly clientId?: string;
  readonly clientSecret?: string;
  readonly sandbox?: boolean;
  readonly fetchImpl?: typeof fetch;
}

export interface DetectOperatorInput {
  readonly phone: string;
  readonly countryCode: string;
}

export interface ReloadlyOperatorInfo {
  readonly operatorId: number;
  readonly name: string;
  readonly countryCode: string;
  readonly denominationType?: string;
  readonly senderCurrencyCode?: string;
  readonly destinationCurrencyCode?: string;
  readonly minAmount?: number;
  readonly maxAmount?: number;
  readonly fixedAmounts?: readonly number[];
  readonly fxRate?: number;
}

export interface ExecuteTopupInput {
  readonly operatorId: number;
  readonly amountMajor: number;
  readonly recipientPhone: string;
  readonly countryCode: string;
  readonly customIdentifier?: string;
}

export interface ReloadlyTopupResult {
  readonly transactionId: string;
  readonly status: string;
  readonly operatorId?: number;
  readonly operatorName?: string;
  readonly operatorTransactionId?: string;
  readonly customIdentifier?: string;
  readonly deliveredAmount?: number;
  readonly deliveredCurrencyCode?: string;
  readonly requestedAmount?: number;
  readonly requestedCurrencyCode?: string;
  readonly transactionDate?: string;
  readonly mock: false;
}

export interface ReloadlyTopupClient {
  detectOperator(input: DetectOperatorInput): Promise<ReloadlyOperatorInfo>;
  executeTopup(input: ExecuteTopupInput): Promise<ReloadlyTopupResult>;
}

export function createReloadlyTopupClient(config: ReloadlyClientConfig): ReloadlyTopupClient {
  const fetchImpl = resolveFetch(config.fetchImpl);
  const baseUrl = config.sandbox ? RELOADLY_TOPUPS_SANDBOX_URL : RELOADLY_TOPUPS_PROD_URL;
  const getAccessToken = createReloadlyTokenProvider({
    providerName: 'RELOADLY_TOPUPS',
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    audience: baseUrl,
    fetchImpl,
  });

  return {
    async detectOperator(input) {
      const token = await getAccessToken();
      const phone = normalizePhoneDigits(input.phone);
      const countryCode = normalizeCountryCode(input.countryCode);

      const response = await fetchImpl(
        `${baseUrl}/operators/auto-detect/phone/${encodeURIComponent(phone)}/countries/${encodeURIComponent(countryCode)}`,
        {
          method: 'GET',
          headers: {
            accept: 'application/com.reloadly.topups-v1+json',
            authorization: `Bearer ${token}`,
          },
          signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
        }
      );

      if (!response.ok) {
        const body = await readErrorBody(response);
        throw new Error(`Reloadly Top-Ups API ${response.status}: ${body}`);
      }

      const data = ReloadlyOperatorResponseSchema.parse(await response.json());
      return {
        operatorId: data.operatorId,
        name: data.name,
        countryCode: data.country?.isoName ?? countryCode,
        ...(data.denominationType ? { denominationType: data.denominationType } : {}),
        ...(data.senderCurrencyCode ? { senderCurrencyCode: data.senderCurrencyCode } : {}),
        ...(data.destinationCurrencyCode
          ? { destinationCurrencyCode: data.destinationCurrencyCode }
          : {}),
        ...(typeof data.minAmount === 'number' ? { minAmount: data.minAmount } : {}),
        ...(typeof data.maxAmount === 'number' ? { maxAmount: data.maxAmount } : {}),
        ...(data.fixedAmounts ? { fixedAmounts: data.fixedAmounts } : {}),
        ...(data.fx?.rate !== undefined ? { fxRate: data.fx.rate } : {}),
      };
    },

    async executeTopup(input) {
      const token = await getAccessToken();
      if (!Number.isInteger(input.operatorId) || input.operatorId <= 0) {
        throw new Error('operatorId must be a positive integer.');
      }
      if (!Number.isFinite(input.amountMajor) || input.amountMajor <= 0) {
        throw new Error('amountMajor must be a positive finite number.');
      }
      const phone = normalizePhoneDigits(input.recipientPhone);
      const countryCode = normalizeCountryCode(input.countryCode);
      const customIdentifier = input.customIdentifier?.trim();

      const response = await fetchImpl(`${baseUrl}/topups`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/com.reloadly.topups-v1+json',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          operatorId: input.operatorId,
          amount: input.amountMajor,
          useLocalAmount: false,
          ...(customIdentifier ? { customIdentifier } : {}),
          recipientPhone: {
            countryCode,
            number: phone,
          },
        }),
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      });

      if (!response.ok) {
        const body = await readErrorBody(response);
        throw new Error(`Reloadly Top-Ups API ${response.status}: ${body}`);
      }

      const data = ReloadlyTopupResponseSchema.parse(await response.json());
      return {
        transactionId: String(data.transactionId),
        status: data.status,
        ...(data.operatorId !== undefined ? { operatorId: data.operatorId } : {}),
        ...(data.operatorName ? { operatorName: data.operatorName } : {}),
        ...(data.operatorTransactionId
          ? { operatorTransactionId: data.operatorTransactionId }
          : {}),
        ...(data.customIdentifier ? { customIdentifier: data.customIdentifier } : {}),
        ...(data.deliveredAmount !== undefined ? { deliveredAmount: data.deliveredAmount } : {}),
        ...(data.deliveredAmountCurrencyCode
          ? { deliveredCurrencyCode: data.deliveredAmountCurrencyCode }
          : {}),
        ...(data.requestedAmount !== undefined ? { requestedAmount: data.requestedAmount } : {}),
        ...(data.requestedAmountCurrencyCode
          ? { requestedCurrencyCode: data.requestedAmountCurrencyCode }
          : {}),
        ...(data.transactionDate ? { transactionDate: data.transactionDate } : {}),
        mock: false,
      };
    },
  };
}

export interface ListBillersInput {
  readonly countryCode: string;
}

export interface ReloadlyBiller {
  readonly billerId: number;
  readonly name: string;
  readonly countryCode: string;
  readonly type?: string;
  readonly serviceType?: string;
  readonly localCurrencyCode?: string;
  readonly internationalCurrencyCode?: string;
  readonly minAmount?: number;
  readonly maxAmount?: number;
}

export interface PayBillInput {
  readonly billerId: number;
  readonly subscriberAccountNumber: string;
  readonly amountMajor: number;
  readonly referenceId?: string;
}

export interface ReloadlyBillPayResult {
  readonly transactionId: string;
  readonly status: string;
  readonly referenceId?: string;
  readonly code?: string;
  readonly message?: string;
  readonly submittedAt?: string;
  readonly finalStatusAvailabilityAt?: string;
  readonly mock: false;
}

export interface ReloadlyBillPayClient {
  listBillers(input: ListBillersInput): Promise<readonly ReloadlyBiller[]>;
  payBill(input: PayBillInput): Promise<ReloadlyBillPayResult>;
}

export function createReloadlyBillPayClient(config: ReloadlyClientConfig): ReloadlyBillPayClient {
  const fetchImpl = resolveFetch(config.fetchImpl);
  const baseUrl = config.sandbox ? RELOADLY_UTILITIES_SANDBOX_URL : RELOADLY_UTILITIES_PROD_URL;
  const getAccessToken = createReloadlyTokenProvider({
    providerName: 'RELOADLY_UTILITIES',
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    audience: baseUrl,
    fetchImpl,
  });

  return {
    async listBillers(input) {
      const token = await getAccessToken();
      const countryCode = normalizeCountryCode(input.countryCode);

      const response = await fetchImpl(
        `${baseUrl}/billers?countryISOCode=${encodeURIComponent(countryCode)}`,
        {
          method: 'GET',
          headers: {
            accept: 'application/com.reloadly.utilities-v1+json',
            authorization: `Bearer ${token}`,
          },
          signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
        }
      );

      if (!response.ok) {
        const body = await readErrorBody(response);
        throw new Error(`Reloadly Utilities API ${response.status}: ${body}`);
      }

      const parsed = ReloadlyBillersResponseSchema.parse(await response.json());
      const items = Array.isArray(parsed) ? parsed : parsed.content;

      const billers: ReloadlyBiller[] = [];
      for (const item of items) {
        const minAmount =
          typeof item.minInternationalTransactionAmount === 'number'
            ? item.minInternationalTransactionAmount
            : typeof item.minLocalTransactionAmount === 'number'
              ? item.minLocalTransactionAmount
              : undefined;
        const maxAmount =
          typeof item.maxInternationalTransactionAmount === 'number'
            ? item.maxInternationalTransactionAmount
            : typeof item.maxLocalTransactionAmount === 'number'
              ? item.maxLocalTransactionAmount
              : undefined;
        const biller: {
          billerId: number;
          name: string;
          countryCode: string;
          type?: string;
          serviceType?: string;
          localCurrencyCode?: string;
          internationalCurrencyCode?: string;
          minAmount?: number;
          maxAmount?: number;
        } = {
          billerId: item.id,
          name: item.name,
          countryCode: item.countryIsoCode ?? item.countryCode ?? countryCode,
        };
        if (item.type) biller.type = item.type;
        if (item.serviceType) biller.serviceType = item.serviceType;
        if (item.localTransactionCurrencyCode) {
          biller.localCurrencyCode = item.localTransactionCurrencyCode;
        }
        if (item.internationalTransactionCurrencyCode) {
          biller.internationalCurrencyCode = item.internationalTransactionCurrencyCode;
        }
        if (minAmount !== undefined) biller.minAmount = minAmount;
        if (maxAmount !== undefined) biller.maxAmount = maxAmount;
        billers.push(biller);
      }
      return billers;
    },

    async payBill(input) {
      const token = await getAccessToken();
      if (!Number.isInteger(input.billerId) || input.billerId <= 0) {
        throw new Error('billerId must be a positive integer.');
      }
      const subscriberAccountNumber = input.subscriberAccountNumber.trim();
      if (!subscriberAccountNumber) {
        throw new Error('subscriberAccountNumber must not be empty.');
      }
      if (!Number.isFinite(input.amountMajor) || input.amountMajor <= 0) {
        throw new Error('amountMajor must be a positive finite number.');
      }
      const referenceId = input.referenceId?.trim();

      const response = await fetchImpl(`${baseUrl}/pay`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/com.reloadly.utilities-v1+json',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          subscriberAccountNumber,
          amount: input.amountMajor,
          billerId: input.billerId,
          useLocalAmount: false,
          ...(referenceId ? { referenceId } : {}),
        }),
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      });

      if (!response.ok) {
        const body = await readErrorBody(response);
        throw new Error(`Reloadly Utilities API ${response.status}: ${body}`);
      }

      const data = ReloadlyBillPayResponseSchema.parse(await response.json());
      return {
        transactionId: String(data.id),
        status: data.status,
        ...(data.referenceId ? { referenceId: data.referenceId } : {}),
        ...(data.code ? { code: data.code } : {}),
        ...(data.message ? { message: data.message } : {}),
        ...(data.submittedAt ? { submittedAt: data.submittedAt } : {}),
        ...(data.finalStatusAvailabilityAt
          ? { finalStatusAvailabilityAt: data.finalStatusAvailabilityAt }
          : {}),
        mock: false,
      };
    },
  };
}

export type CardOnrampProviderKind = 'stripe' | 'coinbase';

export interface CardOnrampClientConfig {
  readonly stripeSecretKey?: string;
  readonly coinbaseAppId?: string;
  readonly coinbaseApiKey?: string;
  readonly fetchImpl?: typeof fetch;
}

export interface CreateCardOnrampSessionInput {
  readonly destinationAddress: string;
  readonly destinationNetwork?: string;
  readonly destinationAsset?: string;
  readonly fiatCurrency?: string;
  readonly fiatAmountMajor?: number;
  readonly customerIpAddress?: string;
  readonly preferredProvider?: CardOnrampProviderKind;
}

export type CardOnrampSessionResult =
  | {
      readonly provider: 'stripe';
      readonly sessionId: string;
      readonly clientSecret: string;
      readonly hostedUrl?: string;
      readonly status: string;
      readonly mock: false;
    }
  | {
      readonly provider: 'coinbase';
      readonly sessionToken: string;
      readonly hostedUrl: string;
      readonly channelId?: string;
      readonly status: 'created';
      readonly mock: false;
    };

export interface CardOnrampClient {
  readonly availableProviders: readonly CardOnrampProviderKind[];
  createSession(input: CreateCardOnrampSessionInput): Promise<CardOnrampSessionResult>;
}

export function createCardOnrampClient(config: CardOnrampClientConfig): CardOnrampClient {
  const fetchImpl = resolveFetch(config.fetchImpl);
  const stripeSecretKey = config.stripeSecretKey?.trim();
  const coinbaseAppId = config.coinbaseAppId?.trim();
  const coinbaseApiKey = config.coinbaseApiKey?.trim();

  const availableProviders: CardOnrampProviderKind[] = [];
  if (stripeSecretKey) {
    availableProviders.push('stripe');
  }
  if (coinbaseAppId && coinbaseApiKey) {
    availableProviders.push('coinbase');
  }

  type ResolvedCardOnrampCredentials =
    | { readonly provider: 'stripe'; readonly secretKey: string }
    | { readonly provider: 'coinbase'; readonly appId: string; readonly apiKey: string };

  function resolveProvider(preferred?: CardOnrampProviderKind): ResolvedCardOnrampCredentials {
    if (preferred === 'stripe') {
      if (!stripeSecretKey) {
        throw new ProviderNotConfiguredError('CARD_ONRAMP', ['STRIPE_SECRET_KEY']);
      }
      return { provider: 'stripe', secretKey: stripeSecretKey };
    }
    if (preferred === 'coinbase') {
      if (!coinbaseAppId || !coinbaseApiKey) {
        const missing: string[] = [];
        if (!coinbaseAppId) missing.push('COINBASE_ONRAMP_APP_ID');
        if (!coinbaseApiKey) missing.push('COINBASE_ONRAMP_API_KEY');
        throw new ProviderNotConfiguredError('CARD_ONRAMP', missing);
      }
      return { provider: 'coinbase', appId: coinbaseAppId, apiKey: coinbaseApiKey };
    }
    if (stripeSecretKey) {
      return { provider: 'stripe', secretKey: stripeSecretKey };
    }
    if (coinbaseAppId && coinbaseApiKey) {
      return { provider: 'coinbase', appId: coinbaseAppId, apiKey: coinbaseApiKey };
    }
    if (coinbaseAppId && !coinbaseApiKey) {
      throw new ProviderNotConfiguredError('CARD_ONRAMP', ['COINBASE_ONRAMP_API_KEY']);
    }
    throw new ProviderNotConfiguredError('CARD_ONRAMP', [
      'STRIPE_SECRET_KEY',
      'COINBASE_ONRAMP_APP_ID',
    ]);
  }

  return {
    availableProviders,

    async createSession(input) {
      const destinationAddress = input.destinationAddress.trim();
      if (!destinationAddress) {
        throw new Error('destinationAddress must not be empty.');
      }
      if (
        input.fiatAmountMajor !== undefined &&
        (!Number.isFinite(input.fiatAmountMajor) || input.fiatAmountMajor <= 0)
      ) {
        throw new Error('fiatAmountMajor must be a positive finite number when provided.');
      }

      const resolved = resolveProvider(input.preferredProvider);
      const destinationNetwork = (input.destinationNetwork ?? 'stellar').trim().toLowerCase();
      const destinationAsset = (input.destinationAsset ?? 'USDC').trim();
      const fiatCurrency = (input.fiatCurrency ?? 'USD').trim();

      if (resolved.provider === 'stripe') {
        const params = new URLSearchParams();
        params.set(`wallet_addresses[${destinationNetwork}]`, destinationAddress);
        params.set('destination_network', destinationNetwork);
        params.set('destination_currency', destinationAsset.toLowerCase());
        params.set('source_currency', fiatCurrency.toLowerCase());
        params.set('lock_wallet_address', 'true');
        if (input.fiatAmountMajor !== undefined) {
          params.set('source_amount', input.fiatAmountMajor.toFixed(2));
        }
        if (input.customerIpAddress?.trim()) {
          params.set('customer_ip_address', input.customerIpAddress.trim());
        }

        const response = await fetchImpl(STRIPE_ONRAMP_SESSIONS_URL, {
          method: 'POST',
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
            authorization: `Bearer ${resolved.secretKey}`,
          },
          body: params.toString(),
          signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
        });

        if (!response.ok) {
          const body = await readErrorBody(response);
          throw new Error(`Stripe Crypto Onramp API ${response.status}: ${body}`);
        }

        const data = StripeOnrampSessionResponseSchema.parse(await response.json());
        return {
          provider: 'stripe',
          sessionId: data.id,
          clientSecret: data.client_secret,
          ...(data.redirect_url ? { hostedUrl: data.redirect_url } : {}),
          status: data.status ?? 'initialized',
          mock: false,
        };
      }

      const response = await fetchImpl(COINBASE_ONRAMP_TOKEN_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          authorization: `Bearer ${resolved.apiKey}`,
        },
        body: JSON.stringify({
          addresses: [
            {
              address: destinationAddress,
              blockchains: [destinationNetwork],
            },
          ],
          assets: [destinationAsset.toUpperCase()],
        }),
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      });

      if (!response.ok) {
        const body = await readErrorBody(response);
        throw new Error(`Coinbase Onramp API ${response.status}: ${body}`);
      }

      const parsed = CoinbaseOnrampTokenResponseSchema.parse(await response.json());
      const tokenPayload = 'data' in parsed ? parsed.data : parsed;
      const hostedParams = new URLSearchParams({
        sessionToken: tokenPayload.token,
        appId: resolved.appId,
      });
      if (input.fiatAmountMajor !== undefined) {
        hostedParams.set('presetFiatAmount', input.fiatAmountMajor.toFixed(2));
        hostedParams.set('fiatCurrency', fiatCurrency.toUpperCase());
      }

      return {
        provider: 'coinbase',
        sessionToken: tokenPayload.token,
        hostedUrl: `${COINBASE_PAY_HOSTED_URL}?${hostedParams.toString()}`,
        ...(tokenPayload.channel_id ? { channelId: tokenPayload.channel_id } : {}),
        status: 'created',
        mock: false,
      };
    },
  };
}
