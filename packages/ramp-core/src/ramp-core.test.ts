import { describe, expect, test } from 'bun:test';
import {
  CORRIDOR_CATALOG,
  ProviderNotConfiguredError,
  SUPPORTED_REMITTANCE_COUNTRIES,
  centsToDollarString,
  createCardOnrampClient,
  createCircleMintProvider,
  createEcuadorBankAdapter,
  createReloadlyBillPayClient,
  createReloadlyTopupClient,
  dollarStringToCents,
  getCorridorSpec,
  isProviderNotConfiguredError,
  isValidEcuadorCedulaOrRuc,
  isValidMexicanClabe,
  listCorridors,
  quoteEcuadorOfframp,
  quoteRemittanceCorridor,
  validateEcuadorCedulaOrRuc,
  validateMexicanClabe,
  type RemittanceCountryCode,
} from './index';

interface CapturedRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly body: string | null;
}

function createRecordingFetch(
  handler: (req: CapturedRequest, index: number) => Response | Promise<Response>
): { readonly fetchImpl: typeof fetch; readonly requests: CapturedRequest[] } {
  const requests: CapturedRequest[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === 'string' ? init.body : null;
    const captured: CapturedRequest = { url, method, headers, body };
    const index = requests.length;
    requests.push(captured);
    return handler(captured, index);
  }) as typeof fetch;

  return { fetchImpl, requests };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function expectProviderNotConfigured(
  promise: Promise<unknown>,
  expectedProvider: string,
  expectedMissingEnvVars: readonly string[]
): Promise<void> {
  try {
    await promise;
    throw new Error('Expected ProviderNotConfiguredError to be thrown.');
  } catch (error) {
    expect(error).toBeInstanceOf(ProviderNotConfiguredError);
    expect(isProviderNotConfiguredError(error)).toBe(true);
    const typed = error as ProviderNotConfiguredError;
    expect(typed.code).toBe('PROVIDER_NOT_CONFIGURED');
    expect(typed.provider).toBe(expectedProvider);
    expect(typed.missingEnvVars).toEqual(expectedMissingEnvVars);
  }
}

describe('@stellar-whatsapp/ramp-core', () => {
  test('quotes US-EC and EU-EC corridors through quoteEcuadorOfframp for backward compatibility', () => {
    const usdQuote = quoteEcuadorOfframp({ sendAmountCents: 20_000, sendCurrency: 'USD' });
    expect(usdQuote.corridor).toBe('US-EC');
    expect(usdQuote.feeCents).toBe(80);
    expect(usdQuote.receiveAmountCents).toBe(19_920);
    expect(usdQuote.requiresStableFx).toBe(false);

    const eurQuote = quoteEcuadorOfframp({
      sendAmountCents: 20_000,
      sendCurrency: 'EUR',
      eurToUsdRate: 1.085,
    });
    expect(eurQuote.corridor).toBe('EU-EC');
    expect(eurQuote.requiresStableFx).toBe(true);
    expect(eurQuote.receiveAmountCents).toBeGreaterThan(20_000);
    expect(centsToDollarString(dollarStringToCents('199.20'))).toBe('199.20');
  });

  test('fails closed with ProviderNotConfiguredError across all unconfigured providers', async () => {
    const { fetchImpl, requests } = createRecordingFetch(() => {
      throw new Error('HTTP must not be called when credentials are absent.');
    });

    const circle = createCircleMintProvider({
      apiUrl: 'https://api-sandbox.circle.com',
      fetchImpl,
    });
    expect(await circle.healthCheck()).toBe(false);
    await expectProviderNotConfigured(
      circle.redeemToUsdWire({
        amountCents: 19_920,
        currency: 'USD',
        idempotencyKey: 'idem_unconfigured_wire',
      }),
      'CIRCLE_MINT',
      ['CIRCLE_MINT_API_KEY']
    );
    await expectProviderNotConfigured(
      circle.transferAsset({
        destinationAddress: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
        chain: 'XLM',
        amountCents: 10_000,
        currency: 'USD',
        idempotencyKey: 'idem_unconfigured_transfer',
      }),
      'CIRCLE_MINT',
      ['CIRCLE_MINT_API_KEY']
    );

    const produbanco = createEcuadorBankAdapter({ bankId: 'produbanco', fetchImpl });
    await expectProviderNotConfigured(
      produbanco.releaseUsd({
        releaseId: 'rel_pb_unconf',
        bankId: 'produbanco',
        amountCents: 19_920,
        recipientName: 'María Vera',
        recipientCedulaOrRuc: '1710034065',
        recipientAccountNumber: '2201984712',
        reference: 'PASILLO-PB-1',
      }),
      'PRODUBANCO',
      ['PRODUBANCO_API_URL', 'PRODUBANCO_API_KEY']
    );

    const produbancoNoKey = createEcuadorBankAdapter({
      bankId: 'produbanco',
      apiUrl: 'https://core.produbanco.test',
      fetchImpl,
    });
    await expectProviderNotConfigured(
      produbancoNoKey.releaseUsd({
        releaseId: 'rel_pb_nokey',
        bankId: 'produbanco',
        amountCents: 19_920,
        recipientName: 'María Vera',
        recipientCedulaOrRuc: '1710034065',
        recipientAccountNumber: '2201984712',
        reference: 'PASILLO-PB-2',
      }),
      'PRODUBANCO',
      ['PRODUBANCO_API_KEY']
    );

    const pichincha = createEcuadorBankAdapter({ bankId: 'pichincha', fetchImpl });
    await expectProviderNotConfigured(
      pichincha.releaseUsd({
        releaseId: 'rel_bp_unconf',
        bankId: 'pichincha',
        amountCents: 19_920,
        recipientName: 'Carlos Andrade',
        recipientCedulaOrRuc: '1710034065',
        recipientAccountNumber: '2100456789',
        reference: 'PASILLO-BP-1',
      }),
      'PICHINCHA',
      ['PICHINCHA_API_URL', 'PICHINCHA_API_KEY']
    );

    const topups = createReloadlyTopupClient({ fetchImpl });
    await expectProviderNotConfigured(
      topups.detectOperator({ phone: '+525512345678', countryCode: 'MX' }),
      'RELOADLY_TOPUPS',
      ['RELOADLY_CLIENT_ID', 'RELOADLY_CLIENT_SECRET']
    );
    await expectProviderNotConfigured(
      topups.executeTopup({
        operatorId: 341,
        amountMajor: 10,
        recipientPhone: '+525512345678',
        countryCode: 'MX',
        customIdentifier: 'topup_unconf',
      }),
      'RELOADLY_TOPUPS',
      ['RELOADLY_CLIENT_ID', 'RELOADLY_CLIENT_SECRET']
    );

    const billPay = createReloadlyBillPayClient({ fetchImpl });
    await expectProviderNotConfigured(
      billPay.listBillers({ countryCode: 'EC' }),
      'RELOADLY_UTILITIES',
      ['RELOADLY_CLIENT_ID', 'RELOADLY_CLIENT_SECRET']
    );
    await expectProviderNotConfigured(
      billPay.payBill({
        billerId: 42,
        subscriberAccountNumber: '1710034065',
        amountMajor: 25,
        referenceId: 'bill_unconf',
      }),
      'RELOADLY_UTILITIES',
      ['RELOADLY_CLIENT_ID', 'RELOADLY_CLIENT_SECRET']
    );

    const cardOnramp = createCardOnrampClient({ fetchImpl });
    expect(cardOnramp.availableProviders).toEqual([]);
    await expectProviderNotConfigured(
      cardOnramp.createSession({
        destinationAddress: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
        fiatAmountMajor: 100,
      }),
      'CARD_ONRAMP',
      ['STRIPE_SECRET_KEY', 'COINBASE_ONRAMP_APP_ID']
    );

    const coinbaseMissingKey = createCardOnrampClient({
      coinbaseAppId: 'cb_app_123',
      fetchImpl,
    });
    await expectProviderNotConfigured(
      coinbaseMissingKey.createSession({
        destinationAddress: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
      }),
      'CARD_ONRAMP',
      ['COINBASE_ONRAMP_API_KEY']
    );

    expect(requests).toHaveLength(0);
  });

  test('Circle Mint executes live HTTP requests, rejects C... Soroban payouts, and surfaces non-2xx errors', async () => {
    const { fetchImpl, requests } = createRecordingFetch((req) => {
      if (req.url.endsWith('/v1/businessAccount/wallets')) {
        return jsonResponse({ data: [{ walletId: 'wallet_1' }] });
      }
      if (req.url.endsWith('/v1/businessAccount/transfers')) {
        return jsonResponse({
          data: {
            id: 'cm_tx_live_001',
            status: 'complete',
            transactionHash: 'a'.repeat(64),
          },
        });
      }
      if (req.url.endsWith('/v1/payouts')) {
        return jsonResponse({
          data: {
            id: 'cm_pay_live_001',
            status: 'pending',
          },
        });
      }
      return new Response('unexpected', { status: 404 });
    });

    const cm = createCircleMintProvider({
      apiUrl: 'https://api-sandbox.circle.com/',
      apiKey: 'TEST_CIRCLE_KEY',
      walletId: 'wallet_treasury_1',
      fetchImpl,
    });

    expect(await cm.healthCheck()).toBe(true);
    expect(requests[0]?.headers.get('authorization')).toBe('Bearer TEST_CIRCLE_KEY');

    await expect(
      cm.transferAsset({
        destinationAddress: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75',
        chain: 'XLM',
        amountCents: 20_000,
        currency: 'USD',
        idempotencyKey: 'idem_bad_c_addr',
      })
    ).rejects.toThrow('classic G... treasury address');

    const transfer = await cm.transferAsset({
      destinationAddress: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
      chain: 'XLM',
      addressTag: '1048291',
      amountCents: 20_000,
      currency: 'USD',
      idempotencyKey: 'idem_good_g_addr',
    });
    expect(transfer).toEqual({
      transferId: 'cm_tx_live_001',
      status: 'completed',
      txHash: 'a'.repeat(64),
      mock: false,
    });
    const transferBody = JSON.parse(requests[1]?.body ?? '{}') as Record<string, unknown>;
    expect(transferBody['idempotencyKey']).toBe('idem_good_g_addr');

    const redeem = await cm.redeemToUsdWire({
      amountCents: 19_920,
      currency: 'USD',
      idempotencyKey: 'idem_redeem_ec',
    });
    expect(redeem).toEqual({
      payoutId: 'cm_pay_live_001',
      status: 'pending',
      mock: false,
    });

    const failing = createCircleMintProvider({
      apiUrl: 'https://api-sandbox.circle.com',
      apiKey: 'TEST_CIRCLE_KEY',
      fetchImpl: createRecordingFetch(
        () => new Response('insufficient settlement balance', { status: 422 })
      ).fetchImpl,
    });
    expect(await failing.healthCheck()).toBe(false);
    await expect(
      failing.redeemToUsdWire({
        amountCents: 19_920,
        currency: 'USD',
        idempotencyKey: 'idem_fail',
      })
    ).rejects.toThrow('Circle Mint API 422: insufficient settlement balance');
  });

  test('Ecuador bank adapters execute live HTTP releases, throw on non-2xx, and parse webhooks', async () => {
    const { fetchImpl, requests } = createRecordingFetch((req) => {
      if (req.url === 'https://partner.produbanco.ec/core/produbanco/releases') {
        return jsonResponse({ status: 'completed', bankReference: 'PB-LIVE-9988' });
      }
      return new Response('core banking maintenance window', { status: 503 });
    });

    const produbanco = createEcuadorBankAdapter({
      bankId: 'produbanco',
      apiUrl: 'https://partner.produbanco.ec/',
      apiKey: 'pb_live_secret',
      fetchImpl,
    });

    const release = await produbanco.releaseUsd({
      releaseId: 'rel_quito_001',
      bankId: 'produbanco',
      amountCents: 19_920,
      recipientName: 'María Vera',
      recipientCedulaOrRuc: '1710034065',
      recipientAccountNumber: '2201984712',
      reference: 'PASILLO-QUITO-001',
    });
    expect(release).toEqual({
      releaseId: 'rel_quito_001',
      bankId: 'produbanco',
      status: 'completed',
      bankReference: 'PB-LIVE-9988',
      mock: false,
    });
    expect(requests[0]?.headers.get('x-api-key')).toBe('pb_live_secret');

    const pichinchaFailing = createEcuadorBankAdapter({
      bankId: 'pichincha',
      apiUrl: 'https://partner.pichincha.ec',
      apiKey: 'bp_live_secret',
      fetchImpl,
    });
    await expect(
      pichinchaFailing.releaseUsd({
        releaseId: 'rel_bp_503',
        bankId: 'pichincha',
        amountCents: 19_920,
        recipientName: 'Carlos Andrade',
        recipientCedulaOrRuc: '1710034065',
        recipientAccountNumber: '2100456789',
        reference: 'PASILLO-BP-503',
      })
    ).rejects.toThrow('Banco Pichincha API 503: core banking maintenance window');

    const pbDeposit = produbanco.parseDepositWebhook({
      transaction_id: 'pb_dep_12',
      amount: 125.5,
      sender_name: 'Ana Morales',
      sender_document_id: '1710034065',
      reference: 'PASILLO-PB-DEP',
    });
    expect(pbDeposit.amountCents).toBe(12_550);
    expect(pbDeposit.bankId).toBe('produbanco');

    const bpDeposit = createEcuadorBankAdapter({ bankId: 'pichincha' }).parseDepositWebhook({
      id: 'bp_tx_99',
      monto: 200,
      nombre_emisor: 'Carlos Andrade',
      cedula: '1710034065',
      referencia: 'PASILLO-DEP-1',
    });
    expect(bpDeposit.amountCents).toBe(20_000);
    expect(bpDeposit.bankId).toBe('pichincha');
  });

  test('Reloadly Top-Ups client performs OAuth2 exchange, caches token, detects operator, and executes top-up', async () => {
    const { fetchImpl, requests } = createRecordingFetch((req) => {
      if (req.url === 'https://auth.reloadly.com/oauth/token') {
        return jsonResponse({ access_token: 'rl_topup_tok_1', expires_in: 3600 });
      }
      if (
        req.url ===
        'https://topups-sandbox.reloadly.com/operators/auto-detect/phone/525512345678/countries/MX'
      ) {
        return jsonResponse({
          operatorId: 341,
          name: 'Telcel Mexico',
          country: { isoName: 'MX', name: 'Mexico' },
          denominationType: 'RANGE',
          senderCurrencyCode: 'USD',
          destinationCurrencyCode: 'MXN',
          minAmount: 1,
          maxAmount: 100,
          fx: { rate: 17.25, currencyCode: 'MXN' },
        });
      }
      if (req.url === 'https://topups-sandbox.reloadly.com/topups') {
        return jsonResponse({
          transactionId: 987654,
          status: 'SUCCESSFUL',
          operatorId: 341,
          operatorName: 'Telcel Mexico',
          operatorTransactionId: 'TELCEL-8821',
          customIdentifier: 'pasillo_topup_001',
          deliveredAmount: 172.5,
          deliveredAmountCurrencyCode: 'MXN',
          requestedAmount: 10,
          requestedAmountCurrencyCode: 'USD',
          transactionDate: '2026-12-25 18:00:00',
        });
      }
      return new Response('not found', { status: 404 });
    });

    const client = createReloadlyTopupClient({
      clientId: 'rl_cid',
      clientSecret: 'rl_csec',
      sandbox: true,
      fetchImpl,
    });

    const operator = await client.detectOperator({
      phone: '+52 55 1234 5678',
      countryCode: 'mx',
    });
    expect(operator).toEqual({
      operatorId: 341,
      name: 'Telcel Mexico',
      countryCode: 'MX',
      denominationType: 'RANGE',
      senderCurrencyCode: 'USD',
      destinationCurrencyCode: 'MXN',
      minAmount: 1,
      maxAmount: 100,
      fxRate: 17.25,
    });

    const topup = await client.executeTopup({
      operatorId: 341,
      amountMajor: 10,
      recipientPhone: '+525512345678',
      countryCode: 'MX',
      customIdentifier: 'pasillo_topup_001',
    });
    expect(topup).toEqual({
      transactionId: '987654',
      status: 'SUCCESSFUL',
      operatorId: 341,
      operatorName: 'Telcel Mexico',
      operatorTransactionId: 'TELCEL-8821',
      customIdentifier: 'pasillo_topup_001',
      deliveredAmount: 172.5,
      deliveredCurrencyCode: 'MXN',
      requestedAmount: 10,
      requestedCurrencyCode: 'USD',
      transactionDate: '2026-12-25 18:00:00',
      mock: false,
    });

    expect(requests).toHaveLength(3);
    const oauthBody = JSON.parse(requests[0]?.body ?? '{}') as Record<string, unknown>;
    expect(oauthBody['audience']).toBe('https://topups-sandbox.reloadly.com');
    expect(requests[1]?.headers.get('authorization')).toBe('Bearer rl_topup_tok_1');
    expect(requests[2]?.headers.get('accept')).toBe('application/com.reloadly.topups-v1+json');

    const failing = createReloadlyTopupClient({
      clientId: 'rl_cid',
      clientSecret: 'rl_csec',
      fetchImpl: createRecordingFetch((req) => {
        if (req.url === 'https://auth.reloadly.com/oauth/token') {
          return jsonResponse({ access_token: 'tok', expires_in: 3600 });
        }
        return new Response('operator rejected subscriber', { status: 400 });
      }).fetchImpl,
    });
    await expect(
      failing.executeTopup({
        operatorId: 341,
        amountMajor: 10,
        recipientPhone: '+525512345678',
        countryCode: 'MX',
      })
    ).rejects.toThrow('Reloadly Top-Ups API 400: operator rejected subscriber');
  });

  test('Reloadly Utilities client exchanges utilities audience token, lists billers, and pays bills', async () => {
    const { fetchImpl, requests } = createRecordingFetch((req) => {
      if (req.url === 'https://auth.reloadly.com/oauth/token') {
        return jsonResponse({ access_token: 'rl_util_tok_1', expires_in: 3600 });
      }
      if (req.url === 'https://utilities.reloadly.com/billers?countryISOCode=EC') {
        return jsonResponse({
          content: [
            {
              id: 501,
              name: 'Empresa Eléctrica Quito (EEQ)',
              countryIsoCode: 'EC',
              type: 'ELECTRICITY_BILL_PAYMENT',
              serviceType: 'POSTPAID',
              localTransactionCurrencyCode: 'USD',
              internationalTransactionCurrencyCode: 'USD',
              minInternationalTransactionAmount: 5,
              maxInternationalTransactionAmount: 500,
            },
          ],
        });
      }
      if (req.url === 'https://utilities.reloadly.com/pay') {
        return jsonResponse({
          id: 771122,
          status: 'PROCESSING',
          referenceId: 'pasillo_eeq_01',
          code: 'PAYMENT_PROCESSING_IN_PROGRESS',
          message: 'Payment submitted to utility provider.',
          submittedAt: '2026-12-25T18:05:00Z',
        });
      }
      return new Response('bad request', { status: 400 });
    });

    const client = createReloadlyBillPayClient({
      clientId: 'rl_cid',
      clientSecret: 'rl_csec',
      fetchImpl,
    });

    const billers = await client.listBillers({ countryCode: 'ec' });
    expect(billers).toEqual([
      {
        billerId: 501,
        name: 'Empresa Eléctrica Quito (EEQ)',
        countryCode: 'EC',
        type: 'ELECTRICITY_BILL_PAYMENT',
        serviceType: 'POSTPAID',
        localCurrencyCode: 'USD',
        internationalCurrencyCode: 'USD',
        minAmount: 5,
        maxAmount: 500,
      },
    ]);

    const receipt = await client.payBill({
      billerId: 501,
      subscriberAccountNumber: 'EEQ-904812',
      amountMajor: 42.75,
      referenceId: 'pasillo_eeq_01',
    });
    expect(receipt).toEqual({
      transactionId: '771122',
      status: 'PROCESSING',
      referenceId: 'pasillo_eeq_01',
      code: 'PAYMENT_PROCESSING_IN_PROGRESS',
      message: 'Payment submitted to utility provider.',
      submittedAt: '2026-12-25T18:05:00Z',
      mock: false,
    });

    const oauthBody = JSON.parse(requests[0]?.body ?? '{}') as Record<string, unknown>;
    expect(oauthBody['audience']).toBe('https://utilities.reloadly.com');
    expect(requests[1]?.headers.get('accept')).toBe('application/com.reloadly.utilities-v1+json');
    const payBody = JSON.parse(requests[2]?.body ?? '{}') as Record<string, unknown>;
    expect(payBody['subscriberAccountNumber']).toBe('EEQ-904812');
    expect(payBody['billerId']).toBe(501);
  });

  test('Card On-Ramp client creates live Stripe Crypto Onramp and Coinbase Onramp sessions', async () => {
    const { fetchImpl, requests } = createRecordingFetch((req) => {
      if (req.url === 'https://api.stripe.com/v1/crypto/onramp_sessions') {
        return jsonResponse({
          id: 'cos_1LiveTest',
          client_secret: 'cos_1LiveTest_secret_abc',
          redirect_url: 'https://crypto.link.com/session/cos_1LiveTest',
          status: 'initialized',
        });
      }
      if (req.url === 'https://api.developer.coinbase.com/onramp/v1/token') {
        return jsonResponse({
          token: 'cb_session_tok_xyz',
          channel_id: 'chan_01',
        });
      }
      return new Response('invalid', { status: 400 });
    });

    const client = createCardOnrampClient({
      stripeSecretKey: 'sk_live_test_123',
      coinbaseAppId: 'cb_app_999',
      coinbaseApiKey: 'cb_jwt_secret_456',
      fetchImpl,
    });
    expect(client.availableProviders).toEqual(['stripe', 'coinbase']);

    const stripeSession = await client.createSession({
      destinationAddress: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
      fiatAmountMajor: 100,
      customerIpAddress: '198.51.100.10',
    });
    expect(stripeSession).toEqual({
      provider: 'stripe',
      sessionId: 'cos_1LiveTest',
      clientSecret: 'cos_1LiveTest_secret_abc',
      hostedUrl: 'https://crypto.link.com/session/cos_1LiveTest',
      status: 'initialized',
      mock: false,
    });
    expect(requests[0]?.headers.get('content-type')).toBe('application/x-www-form-urlencoded');
    expect(requests[0]?.headers.get('authorization')).toBe('Bearer sk_live_test_123');
    const stripeParams = new URLSearchParams(requests[0]?.body ?? '');
    expect(stripeParams.get('wallet_addresses[stellar]')).toBe(
      'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'
    );
    expect(stripeParams.get('lock_wallet_address')).toBe('true');
    expect(stripeParams.get('source_amount')).toBe('100.00');

    const coinbaseSession = await client.createSession({
      destinationAddress: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
      fiatAmountMajor: 50,
      preferredProvider: 'coinbase',
    });
    expect(coinbaseSession.provider).toBe('coinbase');
    if (coinbaseSession.provider === 'coinbase') {
      expect(coinbaseSession.sessionToken).toBe('cb_session_tok_xyz');
      expect(coinbaseSession.channelId).toBe('chan_01');
      expect(coinbaseSession.hostedUrl).toContain('sessionToken=cb_session_tok_xyz');
      expect(coinbaseSession.hostedUrl).toContain('appId=cb_app_999');
      expect(coinbaseSession.hostedUrl).toContain('presetFiatAmount=50.00');
      expect(coinbaseSession.mock).toBe(false);
    }
    expect(requests[1]?.headers.get('authorization')).toBe('Bearer cb_jwt_secret_456');

    const failingStripe = createCardOnrampClient({
      stripeSecretKey: 'sk_bad',
      fetchImpl: createRecordingFetch(() => new Response('invalid api key', { status: 401 }))
        .fetchImpl,
    });
    await expect(
      failingStripe.createSession({
        destinationAddress: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
      })
    ).rejects.toThrow('Stripe Crypto Onramp API 401: invalid api key');

    const coinbaseOnly = createCardOnrampClient({
      coinbaseAppId: 'cb_app_only',
      coinbaseApiKey: 'cb_key_only',
      fetchImpl: createRecordingFetch(() =>
        jsonResponse({ data: { token: 'cb_wrapped_tok', channel_id: 'ch_2' } })
      ).fetchImpl,
    });
    expect(coinbaseOnly.availableProviders).toEqual(['coinbase']);
    const autoCoinbase = await coinbaseOnly.createSession({
      destinationAddress: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    });
    expect(autoCoinbase.provider).toBe('coinbase');
    if (autoCoinbase.provider === 'coinbase') {
      expect(autoCoinbase.sessionToken).toBe('cb_wrapped_tok');
    }

    const failingCoinbase = createCardOnrampClient({
      coinbaseAppId: 'cb_app_bad',
      coinbaseApiKey: 'cb_key_bad',
      fetchImpl: createRecordingFetch(
        () => new Response('unauthorized token request', { status: 403 })
      ).fetchImpl,
    });
    await expect(
      failingCoinbase.createSession({
        destinationAddress: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
      })
    ).rejects.toThrow('Coinbase Onramp API 403: unauthorized token request');
  });

  test('validates real Ecuadorian cédula and RUC Modulo-10 / Modulo-11 check digits', () => {
    const cedula = validateEcuadorCedulaOrRuc('1710034065');
    expect(cedula).toEqual({
      ok: true,
      normalized: '1710034065',
      kind: 'cedula',
      provinceCode: '17',
    });

    const cedulaZeroCheck = validateEcuadorCedulaOrRuc('1710034560');
    expect(cedulaZeroCheck.ok).toBe(true);

    const abroadCedula = validateEcuadorCedulaOrRuc('3010034068');
    expect(abroadCedula).toEqual({
      ok: true,
      normalized: '3010034068',
      kind: 'cedula',
      provinceCode: '30',
    });

    const naturalRuc = validateEcuadorCedulaOrRuc('1710034065001');
    expect(naturalRuc).toEqual({
      ok: true,
      normalized: '1710034065001',
      kind: 'ruc_natural',
      provinceCode: '17',
    });

    const sriPublicRuc = validateEcuadorCedulaOrRuc('1760013210001');
    expect(sriPublicRuc).toEqual({
      ok: true,
      normalized: '1760013210001',
      kind: 'ruc_public',
      provinceCode: '17',
    });

    const pichinchaPrivateRuc = validateEcuadorCedulaOrRuc('1790010937001');
    expect(pichinchaPrivateRuc).toEqual({
      ok: true,
      normalized: '1790010937001',
      kind: 'ruc_private',
      provinceCode: '17',
    });

    const produbancoPrivateRuc = validateEcuadorCedulaOrRuc('1790368718001');
    expect(produbancoPrivateRuc).toEqual({
      ok: true,
      normalized: '1790368718001',
      kind: 'ruc_private',
      provinceCode: '17',
    });

    expect(isValidEcuadorCedulaOrRuc('1710034064')).toBe(false);
    expect(isValidEcuadorCedulaOrRuc('1760013220001')).toBe(false);
    expect(isValidEcuadorCedulaOrRuc('1790010938001')).toBe(false);
    expect(isValidEcuadorCedulaOrRuc('2510034065')).toBe(false);
    expect(isValidEcuadorCedulaOrRuc('0010034065')).toBe(false);
    expect(isValidEcuadorCedulaOrRuc('1710034065000')).toBe(false);
    expect(isValidEcuadorCedulaOrRuc('1760013210000')).toBe(false);
    expect(isValidEcuadorCedulaOrRuc('1790010937000')).toBe(false);
    expect(isValidEcuadorCedulaOrRuc('1770034065001')).toBe(false);
    expect(isValidEcuadorCedulaOrRuc('171003406')).toBe(false);
    expect(isValidEcuadorCedulaOrRuc('171003406X')).toBe(false);
  });

  test('validates real 18-digit Mexican CLABE check digits', () => {
    const valid = validateMexicanClabe('032180000118359719');
    expect(valid).toEqual({
      ok: true,
      normalized: '032180000118359719',
      bankCode: '032',
      branchCode: '180',
      accountNumber: '00011835971',
      checkDigit: '9',
    });

    expect(isValidMexicanClabe('002010077777777771')).toBe(true);
    expect(isValidMexicanClabe('032180000118359010')).toBe(true);

    expect(isValidMexicanClabe('032180000118359718')).toBe(false);
    expect(isValidMexicanClabe('000000000000000000')).toBe(false);
    expect(isValidMexicanClabe('03218000011835971')).toBe(false);
    expect(isValidMexicanClabe('0321800001183597190')).toBe(false);
    expect(isValidMexicanClabe('03218000011835971A')).toBe(false);
  });

  test('exposes all 11 LATAM corridors and enforces liveFxRate on cross-currency quotes', () => {
    const expectedCountries: readonly RemittanceCountryCode[] = [
      'EC',
      'MX',
      'CO',
      'BR',
      'GT',
      'HN',
      'SV',
      'DO',
      'NI',
      'PE',
      'CR',
    ];
    expect(SUPPORTED_REMITTANCE_COUNTRIES).toEqual(expectedCountries);
    expect(listCorridors()).toHaveLength(11);

    const verifiedAnchorDomains = new Set([
      'stellar.moneygram.com',
      'etherfuse.com',
      'anclap.com',
      'clpx.finance',
      'mykobo.co',
    ]);
    for (const country of expectedCountries) {
      const spec = getCorridorSpec(country);
      expect(spec).toEqual(CORRIDOR_CATALOG[country]);
      expect(spec.deliveryRails.length).toBeGreaterThan(0);
      expect(spec.supportedBanksOrWallets.length).toBeGreaterThan(0);
      expect(spec.feeBps).toBeGreaterThan(0);
      for (const domain of spec.anchorDomains) {
        expect(verifiedAnchorDomains.has(domain)).toBe(true);
      }
    }

    const fixedNow = new Date('2026-12-25T18:00:00.000Z');
    const ecQuote = quoteRemittanceCorridor({
      sendAmountCents: 20_000,
      sendCurrency: 'USD',
      destinationCountry: 'EC',
      deliveryRail: 'bank_deposit',
      now: fixedNow,
    });
    expect(ecQuote.corridor).toBe('US-EC');
    expect(ecQuote.receiveCurrency).toBe('USD');
    expect(ecQuote.requiresFxConversion).toBe(false);
    expect(ecQuote.fxRate).toBe('1.000000');
    expect(ecQuote.feeCents).toBe(80);
    expect(ecQuote.receiveAmountCents).toBe(19_920);
    expect(ecQuote.settlementMode).toBe('bank_partner_api');
    expect(ecQuote.expiresAt).toBe('2026-12-25T18:05:00.000Z');

    const svQuote = quoteRemittanceCorridor({
      sendAmountCents: 10_000,
      sendCurrency: 'USD',
      destinationCountry: 'SV',
      now: fixedNow,
    });
    expect(svQuote.requiresFxConversion).toBe(false);
    expect(svQuote.settlementMode).toBe('stellar_usdc_1to1');
    expect(svQuote.receiveAmountCents).toBe(9_960);

    const mxQuote = quoteRemittanceCorridor({
      sendAmountCents: 20_000,
      sendCurrency: 'USD',
      destinationCountry: 'MX',
      deliveryRail: 'bank_deposit',
      liveFxRate: 17.25,
      now: fixedNow,
    });
    expect(mxQuote.corridor).toBe('US-MX');
    expect(mxQuote.receiveCurrency).toBe('MXN');
    expect(mxQuote.requiresFxConversion).toBe(true);
    expect(mxQuote.feeCents).toBe(100);
    expect(mxQuote.receiveAmountCents).toBe(343_275);
    expect(mxQuote.settlementMode).toBe('arc_fx_bridge');
    expect(mxQuote.anchorDomains).toContain('etherfuse.com');

    for (const country of ['MX', 'CO', 'BR', 'GT', 'HN', 'DO', 'NI', 'PE', 'CR'] as const) {
      expect(() =>
        quoteRemittanceCorridor({
          sendAmountCents: 10_000,
          sendCurrency: 'USD',
          destinationCountry: country,
        })
      ).toThrow('liveFxRate must be a positive finite number');
    }

    expect(() =>
      quoteRemittanceCorridor({
        sendAmountCents: 10_000,
        sendCurrency: 'EUR',
        destinationCountry: 'EC',
      })
    ).toThrow('liveFxRate must be a positive finite number');

    expect(() =>
      quoteRemittanceCorridor({
        sendAmountCents: 10_000,
        sendCurrency: 'USD',
        destinationCountry: 'BR',
        liveFxRate: 0,
      })
    ).toThrow('liveFxRate must be a positive finite number');

    expect(() =>
      quoteRemittanceCorridor({
        sendAmountCents: 10_000,
        sendCurrency: 'USD',
        destinationCountry: 'GT',
        deliveryRail: 'mobile_wallet',
        liveFxRate: 7.75,
      })
    ).toThrow('Delivery rail "mobile_wallet" is not supported for GT');
  });
});
