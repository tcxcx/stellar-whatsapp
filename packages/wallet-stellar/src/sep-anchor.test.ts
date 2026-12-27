import { describe, expect, test } from 'bun:test';
import {
  Account,
  Asset,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  WebAuth,
} from '@stellar/stellar-sdk';
import {
  STELLAR_PINNED_CONTRACTS,
  STELLAR_VERIFIED_ANCHOR_DIRECTORY,
  authenticateSep10,
  buildSep7PayUri,
  discoverStellarAnchor,
  getSep24Transaction,
  listSep24Transactions,
  listVerifiedStellarAnchors,
  parseSep7PayUri,
  resolveMoneyGramAnchorDomain,
  isMoneyGramAnchorDomain,
  verifySep24Callback,
  startMoneyGramRampSession,
  startSep24InteractiveSession,
} from './index';

function asFetch(
  fn: (input: string | URL | Request, init?: RequestInit) => Promise<Response>
): typeof fetch {
  return fn as unknown as typeof fetch;
}

function makeFakeJwt(payload: Record<string, unknown>): string {
  const encode = (obj: Record<string, unknown>) =>
    Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(payload)}.sig_placeholder`;
}

const MONEYGRAM_TESTNET_SIGNING_KEY = 'GCUZ6YLL5RQBTYLTTQLPCM73C5XAIUGK2TIMWQH7HPSGWVS2KJ2F3CHS';

const MONEYGRAM_TESTNET_TOML = [
  'NETWORK_PASSPHRASE = "Test SDF Network ; September 2015"',
  `SIGNING_KEY = "${MONEYGRAM_TESTNET_SIGNING_KEY}"`,
  'WEB_AUTH_ENDPOINT = "https://extmgxanchor.moneygram.com/stellarsepservice/auth"',
  'TRANSFER_SERVER_SEP0024 = "https://extmgxanchor.moneygram.com/stellarsepservice/sep24"',
  '',
  '[[CURRENCIES]]',
  'code = "USDC"',
  `issuer = "${STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer}"`,
  'status = "test"',
  'is_asset_anchored = true',
  'anchor_asset_type = "fiat"',
].join('\n');

const MONEYGRAM_SEP24_INFO = {
  deposit: {
    USDC: {
      enabled: true,
      fee_fixed: 0,
      fee_percent: 0,
      min_amount: 1,
      max_amount: 950,
    },
  },
  withdraw: {
    USDC: {
      enabled: true,
      fee_fixed: 0,
      fee_percent: 0,
      min_amount: 1,
      max_amount: 2500,
    },
  },
};

describe('MoneyGram Ramps SEP-10 / SEP-24 & SEP-0007', () => {
  test('SEP-24 binds raw body, registered host, signer and callback timestamp', () => {
    const anchor = Keypair.random();
    const body = '{"transaction": {"id":"sep-42"}}';
    const host = 'api.pasillo.app';
    const nowSeconds = 1_800_000_000;
    const signature = anchor.sign(new TextEncoder().encode(`${nowSeconds}.${host}.${body}`));
    const input = {
      signature: 't=' + nowSeconds + ', s=' + btoa(String.fromCharCode(...signature)),
      rawBody: body,
      host,
      signingKey: anchor.publicKey(),
      nowSeconds,
    };
    expect(verifySep24Callback(input)).toBe(true);
    expect(verifySep24Callback({ ...input, rawBody: body.trim() + ' ' })).toBe(false);
    expect(verifySep24Callback({ ...input, host: 'other.pasillo.app' })).toBe(false);
    expect(verifySep24Callback({ ...input, signingKey: Keypair.random().publicKey() })).toBe(false);
    expect(verifySep24Callback({ ...input, nowSeconds: nowSeconds + 121 })).toBe(false);
    expect(verifySep24Callback({ ...input, nowSeconds: nowSeconds + 3600, moneyGram: true })).toBe(
      true
    );
  });

  test('SEP-10 authentication only signs challenges for the configured source account', async () => {
    const input = {
      webAuthEndpoint: 'https://testanchor.stellar.org/auth',
      clientSecret: Keypair.random().secret(),
      fetchImpl: (async () => {
        throw Error('unexpected');
      }) as unknown as typeof fetch,
    };
    for (const account of [
      Keypair.random().publicKey(),
      STELLAR_PINNED_CONTRACTS.testnet.usdcSac,
    ]) {
      const result = await authenticateSep10({ ...input, account });
      expect(result).toMatchObject({
        ok: false,
        status: 'invalid_request',
        reason: 'client_account_mismatch',
      });
    }
  });

  test('directory exposes MoneyGram testnet and mainnet entries with pinned endpoints and domain resolver', () => {
    expect(resolveMoneyGramAnchorDomain('stellar-testnet')).toBe('extmgxanchor.moneygram.com');
    expect(resolveMoneyGramAnchorDomain('stellar-mainnet')).toBe('mgxanchor.moneygram.com');

    expect(isMoneyGramAnchorDomain('stellar-testnet', 'extstellar.moneygram.com')).toBe(true);
    expect(isMoneyGramAnchorDomain('stellar-mainnet', 'stellar.moneygram.com')).toBe(true);
    expect(isMoneyGramAnchorDomain('stellar-testnet', 'mgxanchor.moneygram.com')).toBe(false);
    const testnetAnchors = listVerifiedStellarAnchors('stellar-testnet');
    const mgTestnet = testnetAnchors.find((entry) => entry.id === 'moneygram-testnet');
    expect(mgTestnet).toEqual({
      id: 'moneygram-testnet',
      name: 'MoneyGram Ramps (Testnet)',
      domain: 'extmgxanchor.moneygram.com',
      network: 'stellar-testnet',
      region: 'testnet',
      seps: ['SEP-24', 'SEP-10', 'SEP-45'],
      assets: ['USDC'],
      verificationTag: 'testnet',
      webAuthEndpoint: 'https://extmgxanchor.moneygram.com/stellarsepservice/auth',
      transferServerSep24: 'https://extmgxanchor.moneygram.com/stellarsepservice/sep24',
      signingKey: MONEYGRAM_TESTNET_SIGNING_KEY,
    });

    const mgMainnet = STELLAR_VERIFIED_ANCHOR_DIRECTORY.find(
      (entry) => entry.id === 'moneygram-global'
    );
    expect(mgMainnet?.webAuthEndpoint).toBe(
      'https://mgxanchor.moneygram.com/stellarsepservice/auth'
    );
    expect(mgMainnet?.transferServerSep24).toBe(
      'https://mgxanchor.moneygram.com/stellarsepservice/sep24'
    );
  });

  test('discovers MoneyGram testnet via live TOML and falls back on mainnet SPA HTML while still rejecting untrusted HTML domains', async () => {
    const testnetDiscovered = await discoverStellarAnchor({
      domain: 'extmgxanchor.moneygram.com',
      fetchImpl: asFetch(async (input) => {
        const url = String(input);
        if (url === 'https://extmgxanchor.moneygram.com/.well-known/stellar.toml') {
          return new Response(MONEYGRAM_TESTNET_TOML, {
            status: 200,
            headers: { 'content-type': 'text/plain' },
          });
        }
        if (url === 'https://extmgxanchor.moneygram.com/stellarsepservice/sep24/info') {
          return new Response(JSON.stringify(MONEYGRAM_SEP24_INFO), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response('not found', { status: 404 });
      }),
    });

    expect(testnetDiscovered.ok).toBe(true);
    expect(testnetDiscovered.endpointSource).toBe('stellar_toml');
    expect(testnetDiscovered.signingKey).toBe(MONEYGRAM_TESTNET_SIGNING_KEY);
    expect(testnetDiscovered.webAuthEndpoint).toBe(
      'https://extmgxanchor.moneygram.com/stellarsepservice/auth'
    );
    expect(testnetDiscovered.transferServerSep24).toBe(
      'https://extmgxanchor.moneygram.com/stellarsepservice/sep24'
    );
    expect(testnetDiscovered.sep24Info?.deposit['USDC']).toEqual({
      enabled: true,
      minAmount: 1,
      maxAmount: 950,
      feeFixed: 0,
      feePercent: 0,
    });
    expect(testnetDiscovered.sep24Info?.withdraw['USDC']?.maxAmount).toBe(2500);

    const mainnetUrls: string[] = [];
    const mainnetFetch = asFetch(async (input, init) => {
      const url = String(input);
      mainnetUrls.push(url);
      if (url === 'https://mgxanchor.moneygram.com/.well-known/stellar.toml') {
        return new Response('<!DOCTYPE html><html><title>MoneyGram Ramps</title></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      }
      if (url === 'https://mgxanchor.moneygram.com/stellarsepservice/sep24/info') {
        return new Response(JSON.stringify(MONEYGRAM_SEP24_INFO), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (
        url ===
        'https://mgxanchor.moneygram.com/stellarsepservice/sep24/transactions/deposit/interactive'
      ) {
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer mg_mainnet_jwt');
        return new Response(
          JSON.stringify({
            type: 'interactive_customer_info_needed',
            url: 'https://mgxanchor.moneygram.com/interactive?tx=mg_main_1',
            id: 'mg_main_1',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('not found', { status: 404 });
    });

    const mainnetDiscovered = await discoverStellarAnchor({
      domain: 'mgxanchor.moneygram.com',
      fetchImpl: mainnetFetch,
    });
    expect(mainnetDiscovered.ok).toBe(true);
    expect(mainnetDiscovered.endpointSource).toBe('verified_fallback');
    expect(mainnetDiscovered.webAuthEndpoint).toBe(
      'https://mgxanchor.moneygram.com/stellarsepservice/auth'
    );
    expect(mainnetDiscovered.transferServerSep24).toBe(
      'https://mgxanchor.moneygram.com/stellarsepservice/sep24'
    );
    expect(mainnetDiscovered.capabilities.sep10).toBe(true);
    expect(mainnetDiscovered.capabilities.sep24).toBe(true);
    expect(mainnetDiscovered.sep24Info?.deposit['USDC']?.maxAmount).toBe(950);
    expect(mainnetDiscovered.currencies[0]).toEqual({
      code: 'USDC',
      issuer: STELLAR_PINNED_CONTRACTS.mainnet.usdcClassicIssuer,
    });
    expect(mainnetUrls).toEqual([
      'https://mgxanchor.moneygram.com/.well-known/stellar.toml',
      'https://mgxanchor.moneygram.com/stellarsepservice/sep24/info',
    ]);

    const mainnetInteractive = await startSep24InteractiveSession({
      anchorDomain: 'mgxanchor.moneygram.com',
      kind: 'deposit',
      assetCode: 'USDC',
      amount: '100',
      account: Keypair.random().publicKey(),
      authToken: 'mg_mainnet_jwt',
      fetchImpl: mainnetFetch,
    });
    expect(mainnetInteractive.ok).toBe(true);
    expect(mainnetInteractive.status).toBe('interactive_ready');
    expect(mainnetInteractive.transactionId).toBe('mg_main_1');
    expect(mainnetInteractive.interactiveUrl).toBe(
      'https://mgxanchor.moneygram.com/interactive?tx=mg_main_1'
    );
    expect(mainnetInteractive.sep24Info?.withdraw['USDC']?.maxAmount).toBe(2500);

    let untrustedFetchCount = 0;
    const untrustedHtml = await discoverStellarAnchor({
      domain: 'untrusted-spa.example.org',
      fetchImpl: asFetch(async () => {
        untrustedFetchCount += 1;
        return new Response('<!DOCTYPE html><html><body>Not a TOML</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      }),
    });
    expect(untrustedHtml.ok).toBe(false);
    expect(untrustedHtml.reason).toBe('invalid_stellar_toml_html');
    expect(untrustedFetchCount).toBe(1);

    const brokenFallback = await discoverStellarAnchor({
      domain: 'mgxanchor.moneygram.com',
      fetchImpl: asFetch(
        async () =>
          new Response('<!DOCTYPE html><html><body>Maintenance</body></html>', {
            status: 200,
            headers: { 'content-type': 'text/html' },
          })
      ),
    });
    expect(brokenFallback.ok).toBe(false);
    expect(brokenFallback.reason).toBe('invalid_stellar_toml_html');
  });

  test('authenticateSep10 verifies challenge signatures, supports full sign-and-exchange and unsigned flows, and rejects tampered challenges', async () => {
    const serverKp = Keypair.random();
    const clientKp = Keypair.random();
    const clientDomainKp = Keypair.random();
    const expUnix = Math.floor(Date.now() / 1000) + 3600;
    const issuedJwt = makeFakeJwt({
      sub: clientKp.publicKey(),
      exp: expUnix,
      home_domain: 'extmgxanchor.moneygram.com',
    });

    const seenRequests: Array<{ method: string; url: string }> = [];
    const sep10Fetch = asFetch(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      seenRequests.push({ method, url });

      if (method === 'GET') {
        const parsed = new URL(url);
        expect(parsed.searchParams.get('account')).toBe(clientKp.publicKey());
        expect(parsed.searchParams.get('home_domain')).toBe('extmgxanchor.moneygram.com');
        const reqClientDomain = parsed.searchParams.get('client_domain');
        const challengeXdr = WebAuth.buildChallengeTx(
          serverKp,
          clientKp.publicKey(),
          'extmgxanchor.moneygram.com',
          300,
          Networks.TESTNET,
          'extmgxanchor.moneygram.com',
          null,
          reqClientDomain,
          reqClientDomain ? clientDomainKp.publicKey() : null
        );
        return new Response(
          JSON.stringify({
            transaction: challengeXdr,
            network_passphrase: Networks.TESTNET,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      const body = JSON.parse(String(init?.body)) as { transaction: string };
      const verifiedSigners = WebAuth.verifyChallengeTxSigners(
        body.transaction,
        serverKp.publicKey(),
        Networks.TESTNET,
        [clientKp.publicKey(), clientDomainKp.publicKey()],
        'extmgxanchor.moneygram.com',
        'extmgxanchor.moneygram.com'
      );
      expect(verifiedSigners).toContain(clientKp.publicKey());
      return new Response(JSON.stringify({ token: issuedJwt }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const authed = await authenticateSep10({
      webAuthEndpoint: 'https://extmgxanchor.moneygram.com/stellarsepservice/auth',
      account: clientKp.publicKey(),
      homeDomain: 'extmgxanchor.moneygram.com',
      clientDomain: 'pasillo.app',
      clientSecret: clientKp.secret(),
      clientDomainSecret: clientDomainKp.secret(),
      expectedSigningKey: serverKp.publicKey(),
      fetchImpl: sep10Fetch,
    });
    expect(authed.ok).toBe(true);
    if (authed.ok) {
      expect(authed.status).toBe('authenticated');
      expect(authed.token).toBe(issuedJwt);
      expect(authed.expiresAt).toBe(new Date(expUnix * 1000).toISOString());
      expect(authed.networkPassphrase).toBe(Networks.TESTNET);
    }
    expect(seenRequests.map((r) => r.method)).toEqual(['GET', 'POST']);

    const unsigned = await authenticateSep10({
      webAuthEndpoint: 'https://extmgxanchor.moneygram.com/stellarsepservice/auth',
      account: clientKp.publicKey(),
      homeDomain: 'extmgxanchor.moneygram.com',
      expectedSigningKey: serverKp.publicKey(),
      fetchImpl: sep10Fetch,
    });
    expect(unsigned.ok).toBe(false);
    expect(unsigned.status).toBe('signature_required');
    if (unsigned.status === 'signature_required') {
      expect(unsigned.challengeXdr.length).toBeGreaterThan(20);
      expect(unsigned.networkPassphrase).toBe(Networks.TESTNET);
    }

    let postAttempted = false;
    const wrongKey = await authenticateSep10({
      webAuthEndpoint: 'https://extmgxanchor.moneygram.com/stellarsepservice/auth',
      account: clientKp.publicKey(),
      homeDomain: 'extmgxanchor.moneygram.com',
      clientSecret: clientKp.secret(),
      expectedSigningKey: Keypair.random().publicKey(),
      fetchImpl: asFetch(async (input, init) => {
        if ((init?.method ?? 'GET').toUpperCase() === 'POST') {
          postAttempted = true;
        }
        return sep10Fetch(input, init);
      }),
    });
    expect(wrongKey.ok).toBe(false);
    expect(wrongKey.status).toBe('invalid_challenge');
    if (!wrongKey.ok && wrongKey.status !== 'signature_required') {
      expect(wrongKey.reason).toBe('challenge_server_signature_mismatch');
    }
    expect(postAttempted).toBe(false);

    const missingKey = await authenticateSep10({
      webAuthEndpoint: 'https://extmgxanchor.moneygram.com/stellarsepservice/auth',
      account: clientKp.publicKey(),
      homeDomain: 'extmgxanchor.moneygram.com',
      fetchImpl: sep10Fetch,
    });
    expect(missingKey).toMatchObject({
      ok: false,
      status: 'invalid_challenge',
      reason: 'missing_anchor_signing_key',
    });

    const phishingTx = new TransactionBuilder(new Account(serverKp.publicKey(), '12345'), {
      fee: '100',
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.payment({
          source: clientKp.publicKey(),
          destination: serverKp.publicKey(),
          asset: Asset.native(),
          amount: '100',
        })
      )
      .setTimeout(300)
      .build();
    phishingTx.sign(serverKp);

    let phishingPostCount = 0;
    const phishingRes = await authenticateSep10({
      webAuthEndpoint: 'https://extmgxanchor.moneygram.com/stellarsepservice/auth',
      account: clientKp.publicKey(),
      clientSecret: clientKp.secret(),
      expectedSigningKey: serverKp.publicKey(),
      fetchImpl: asFetch(async (_input, init) => {
        if ((init?.method ?? 'GET').toUpperCase() === 'POST') {
          phishingPostCount += 1;
        }
        return new Response(
          JSON.stringify({
            transaction: phishingTx.toXdr(),
            network_passphrase: Networks.TESTNET,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }),
    });
    expect(phishingRes.ok).toBe(false);
    expect(phishingRes.status).toBe('invalid_challenge');
    expect(phishingPostCount).toBe(0);

    let ssrfFetchCalls = 0;
    const ssrfBlocked = await authenticateSep10({
      webAuthEndpoint: 'https://127.0.0.1/auth',
      account: clientKp.publicKey(),
      fetchImpl: asFetch(async () => {
        ssrfFetchCalls += 1;
        return new Response('{}', { status: 200 });
      }),
    });
    expect(ssrfBlocked.ok).toBe(false);
    expect(ssrfBlocked.status).toBe('invalid_request');
    if (!ssrfBlocked.ok && ssrfBlocked.status !== 'signature_required') {
      expect(ssrfBlocked.reason).toContain('SECURITY_BLOCK');
    }
    expect(ssrfFetchCalls).toBe(0);
  });

  test('getSep24Transaction and listSep24Transactions normalize MoneyGram withdraw fields and enforce auth/SSRF', async () => {
    const withdrawAnchorAccount = Keypair.random().publicKey();
    const seenUrls: string[] = [];
    const seenAuths: Array<string | null> = [];

    const pollingFetch = asFetch(async (input, init) => {
      const url = String(input);
      seenUrls.push(url);
      seenAuths.push(new Headers(init?.headers).get('authorization'));

      if (
        url.startsWith('https://extmgxanchor.moneygram.com/stellarsepservice/sep24/transaction?')
      ) {
        if (url.includes('id=missing_tx')) {
          return new Response(JSON.stringify({ error: 'transaction not found' }), { status: 404 });
        }
        return new Response(
          JSON.stringify({
            transaction: {
              id: 'mg_tx_9001',
              kind: 'withdraw',
              status: 'pending_user_transfer_start',
              more_info_url: 'https://extmgxanchor.moneygram.com/receipt?tx=mg_tx_9001',
              amount_in: '100.00',
              amount_out: '97.50',
              amount_fee: '2.50',
              withdraw_anchor_account: withdrawAnchorAccount,
              withdraw_memo: '77441122',
              withdraw_memo_type: 'id',
              external_transaction_id: 'MG-REF-84920173',
              stellar_transaction_id: 'a'.repeat(64),
              started_at: '2026-12-26T01:00:00Z',
              completed_at: '2026-12-26T01:15:00Z',
              message: 'Ready for cash pickup at MoneyGram with reference MG-REF-84920173',
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      if (
        url.startsWith('https://extmgxanchor.moneygram.com/stellarsepservice/sep24/transactions?')
      ) {
        return new Response(
          JSON.stringify({
            transactions: [
              {
                id: 'mg_tx_9001',
                kind: 'withdraw',
                status: 'completed',
                more_info_url: 'javascript:alert(1)',
                amount_in: 50,
                external_transaction_id: 'MG-REF-84920173',
              },
              {
                id: 'mg_tx_9002',
                kind: 'deposit',
                status: 'pending_external',
                amount_out: '200.00',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      return new Response('not found', { status: 404 });
    });

    const polled = await getSep24Transaction({
      anchorDomain: 'extmgxanchor.moneygram.com',
      transferServer: 'https://extmgxanchor.moneygram.com/stellarsepservice/sep24',
      authToken: 'mg_sep10_jwt',
      id: 'mg_tx_9001',
      fetchImpl: pollingFetch,
    });
    expect(polled.ok).toBe(true);
    expect(polled.status).toBe('ok');
    expect(polled.transaction).toEqual({
      id: 'mg_tx_9001',
      kind: 'withdraw',
      status: 'pending_user_transfer_start',
      moreInfoUrl: 'https://extmgxanchor.moneygram.com/receipt?tx=mg_tx_9001',
      amountIn: '100.00',
      amountOut: '97.50',
      amountFee: '2.50',
      withdrawAnchorAccount,
      withdrawMemo: '77441122',
      withdrawMemoType: 'id',
      externalTransactionId: 'MG-REF-84920173',
      stellarTransactionId: 'a'.repeat(64),
      startedAt: '2026-12-26T01:00:00Z',
      completedAt: '2026-12-26T01:15:00Z',
      message: 'Ready for cash pickup at MoneyGram with reference MG-REF-84920173',
    });
    expect(seenAuths[0]).toBe('Bearer mg_sep10_jwt');

    const notFound = await getSep24Transaction({
      anchorDomain: 'extmgxanchor.moneygram.com',
      transferServer: 'https://extmgxanchor.moneygram.com/stellarsepservice/sep24',
      authToken: 'mg_sep10_jwt',
      id: 'missing_tx',
      fetchImpl: pollingFetch,
    });
    expect(notFound.ok).toBe(false);
    expect(notFound.status).toBe('not_found');

    const missingId = await getSep24Transaction({
      anchorDomain: 'extmgxanchor.moneygram.com',
      transferServer: 'https://extmgxanchor.moneygram.com/stellarsepservice/sep24',
      authToken: 'mg_sep10_jwt',
      fetchImpl: pollingFetch,
    });
    expect(missingId.ok).toBe(false);
    expect(missingId.status).toBe('invalid_request');

    const listed = await listSep24Transactions({
      anchorDomain: 'extmgxanchor.moneygram.com',
      transferServer: 'https://extmgxanchor.moneygram.com/stellarsepservice/sep24',
      authToken: 'mg_sep10_jwt',
      assetCode: 'USDC',
      kind: 'withdraw',
      limit: 5,
      fetchImpl: pollingFetch,
    });
    expect(listed.ok).toBe(true);
    expect(listed.transactions).toHaveLength(2);
    expect(listed.transactions[0]?.moreInfoUrl).toBeUndefined();
    expect(listed.transactions[0]?.amountIn).toBe('50');
    expect(listed.transactions[0]?.externalTransactionId).toBe('MG-REF-84920173');
    expect(seenUrls[2]).toContain('asset_code=USDC');
    expect(seenUrls[2]).toContain('kind=withdraw');
    expect(seenUrls[2]).toContain('limit=5');
  });

  test('startMoneyGramRampSession orchestrates testnet SEP-10 + SEP-24 and mainnet SPA fallback cleanly', async () => {
    const serverKp = Keypair.random();
    const clientKp = Keypair.random();
    const expUnix = Math.floor(Date.now() / 1000) + 1800;
    const mintedJwt = makeFakeJwt({ sub: clientKp.publicKey(), exp: expUnix });

    const testnetTomlWithMockKey = [
      'NETWORK_PASSPHRASE = "Test SDF Network ; September 2015"',
      `SIGNING_KEY = "${serverKp.publicKey()}"`,
      'WEB_AUTH_ENDPOINT = "https://extmgxanchor.moneygram.com/stellarsepservice/auth"',
      'TRANSFER_SERVER_SEP0024 = "https://extmgxanchor.moneygram.com/stellarsepservice/sep24"',
    ].join('\n');

    const orchestratorFetch = asFetch(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url === 'https://extmgxanchor.moneygram.com/.well-known/stellar.toml') {
        return new Response(testnetTomlWithMockKey, { status: 200 });
      }
      if (url === 'https://extmgxanchor.moneygram.com/stellarsepservice/sep24/info') {
        return new Response(JSON.stringify(MONEYGRAM_SEP24_INFO), { status: 200 });
      }
      if (url.startsWith('https://extmgxanchor.moneygram.com/stellarsepservice/auth')) {
        if (method === 'GET') {
          const challengeXdr = WebAuth.buildChallengeTx(
            serverKp,
            clientKp.publicKey(),
            'extmgxanchor.moneygram.com',
            300,
            Networks.TESTNET,
            'extmgxanchor.moneygram.com'
          );
          return new Response(
            JSON.stringify({ transaction: challengeXdr, network_passphrase: Networks.TESTNET }),
            { status: 200 }
          );
        }
        const body = JSON.parse(String(init?.body)) as { transaction: string };
        const signers = WebAuth.verifyChallengeTxSigners(
          body.transaction,
          serverKp.publicKey(),
          Networks.TESTNET,
          [clientKp.publicKey()],
          'extmgxanchor.moneygram.com',
          'extmgxanchor.moneygram.com'
        );
        expect(signers).toEqual([clientKp.publicKey()]);
        return new Response(JSON.stringify({ token: mintedJwt }), { status: 200 });
      }
      if (
        url ===
        'https://extmgxanchor.moneygram.com/stellarsepservice/sep24/transactions/withdraw/interactive'
      ) {
        expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${mintedJwt}`);
        const reqBody = JSON.parse(String(init?.body)) as Record<string, string>;
        expect(reqBody['asset_code']).toBe('USDC');
        expect(reqBody['account']).toBe(clientKp.publicKey());
        expect(reqBody['amount']).toBe('250');
        return new Response(
          JSON.stringify({
            type: 'interactive_customer_info_needed',
            url: 'https://extmgxanchor.moneygram.com/ramp/withdraw?tx=mg_wd_42',
            id: 'mg_wd_42',
          }),
          { status: 200 }
        );
      }

      return new Response('not found', { status: 404 });
    });

    const withdrawSession = await startMoneyGramRampSession({
      network: 'stellar-testnet',
      kind: 'withdraw',
      account: clientKp.publicKey(),
      amount: '250',
      clientSecret: clientKp.secret(),
      fetchImpl: orchestratorFetch,
    });

    expect(withdrawSession.ok).toBe(true);
    expect(withdrawSession.network).toBe('stellar-testnet');
    expect(withdrawSession.anchorDomain).toBe('extmgxanchor.moneygram.com');
    expect(withdrawSession.assetCode).toBe('USDC');
    expect(withdrawSession.transactionId).toBe('mg_wd_42');
    expect(withdrawSession.interactiveUrl).toBe(
      'https://extmgxanchor.moneygram.com/ramp/withdraw?tx=mg_wd_42'
    );
    expect(withdrawSession.authToken).toBe(mintedJwt);
    expect(withdrawSession.authExpiresAt).toBe(new Date(expUnix * 1000).toISOString());
    expect(withdrawSession.sep24Info?.deposit['USDC']?.maxAmount).toBe(950);
    expect(withdrawSession.sep24Info?.withdraw['USDC']?.maxAmount).toBe(2500);

    const unauthSession = await startMoneyGramRampSession({
      network: 'stellar-testnet',
      kind: 'deposit',
      account: clientKp.publicKey(),
      fetchImpl: orchestratorFetch,
    });
    expect(unauthSession.ok).toBe(false);
    expect(unauthSession.status).toBe('auth_required');
    expect(unauthSession.authRequired).toBe(true);
    expect(unauthSession.sep24Info?.deposit['USDC']?.minAmount).toBe(1);
  });

  test('buildSep7PayUri and parseSep7PayUri round-trip fixed-amount dynamic QR and open-amount static QR with strict validation', () => {
    const destination = Keypair.random().publicKey();
    const usdcIssuer = STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer;
    const contractDest = STELLAR_PINNED_CONTRACTS.testnet.usdcSac;

    const dynamicUri = buildSep7PayUri({
      destination,
      amount: '25.50',
      assetCode: 'USDC',
      assetIssuer: usdcIssuer,
      memo: 'cafe-latte-42',
      memoType: 'MEMO_TEXT',
      msg: 'Pay Cafe Quito',
      networkPassphrase: Networks.TESTNET,
      originDomain: 'pasillo.app',
    });
    expect(dynamicUri.startsWith('web+stellar:pay?')).toBe(true);
    expect(dynamicUri).toContain('amount=25.50');
    expect(dynamicUri).toContain('asset_code=USDC');
    expect(dynamicUri).toContain(`asset_issuer=${usdcIssuer}`);
    expect(dynamicUri).toContain('msg=Pay%20Cafe%20Quito');
    expect(dynamicUri).toContain(
      'network_passphrase=Test%20SDF%20Network%20%3B%20September%202015'
    );

    const parsedDynamic = parseSep7PayUri(dynamicUri);
    expect(parsedDynamic).toEqual({
      operation: 'pay',
      rawUri: dynamicUri,
      destination,
      amount: '25.50',
      assetCode: 'USDC',
      assetIssuer: usdcIssuer,
      memo: 'cafe-latte-42',
      memoType: 'MEMO_TEXT',
      msg: 'Pay Cafe Quito',
      networkPassphrase: Networks.TESTNET,
      originDomain: 'pasillo.app',
    });

    const staticQrUri = buildSep7PayUri({
      destination,
      assetCode: 'USDC',
      assetIssuer: usdcIssuer,
      msg: 'Tienda Barrio',
    });
    expect(staticQrUri).not.toContain('amount=');
    const parsedStatic = parseSep7PayUri(staticQrUri);
    expect(parsedStatic.destination).toBe(destination);
    expect(parsedStatic.amount).toBeUndefined();
    expect(parsedStatic.assetCode).toBe('USDC');
    expect(parsedStatic.assetIssuer).toBe(usdcIssuer);
    expect(parsedStatic.msg).toBe('Tienda Barrio');

    const xlmContractUri = buildSep7PayUri({
      destination: contractDest,
      assetCode: 'XLM',
      amount: '1.0000001',
      memo: '9876543210',
      memoType: 'MEMO_ID',
    });
    expect(xlmContractUri).not.toContain('asset_code=');
    expect(xlmContractUri).not.toContain('asset_issuer=');
    const parsedXlm = parseSep7PayUri(xlmContractUri);
    expect(parsedXlm.destination).toBe(contractDest);
    expect(parsedXlm.amount).toBe('1.0000001');
    expect(parsedXlm.assetCode).toBeUndefined();
    expect(parsedXlm.memo).toBe('9876543210');
    expect(parsedXlm.memoType).toBe('MEMO_ID');

    const hashBytes = new Uint8Array(32).map((_, idx) => (idx * 13 + 7) % 256);
    const hashBase64 = Buffer.from(hashBytes).toString('base64');
    const hashUri = buildSep7PayUri({
      destination,
      memo: hashBase64,
      memoType: 'MEMO_HASH',
    });
    expect(parseSep7PayUri(hashUri).memo).toBe(hashBase64);

    expect(() => buildSep7PayUri({ destination: 'NOT_A_STELLAR_KEY' })).toThrow(
      'INVALID_SEP7_DESTINATION'
    );
    expect(() => buildSep7PayUri({ destination, amount: '0' })).toThrow('INVALID_SEP7_AMOUNT');
    expect(() => buildSep7PayUri({ destination, amount: '0.0000000' })).toThrow(
      'INVALID_SEP7_AMOUNT'
    );
    expect(() => buildSep7PayUri({ destination, amount: '-5' })).toThrow('INVALID_SEP7_AMOUNT');
    expect(() => buildSep7PayUri({ destination, amount: '1.12345678' })).toThrow(
      'INVALID_SEP7_AMOUNT'
    );
    expect(() => buildSep7PayUri({ destination, assetCode: 'USDC' })).toThrow('INVALID_SEP7_ASSET');
    expect(() =>
      buildSep7PayUri({ destination, assetCode: 'USDC', assetIssuer: 'BAD_ISSUER' })
    ).toThrow('INVALID_SEP7_ASSET');
    expect(() =>
      buildSep7PayUri({ destination, assetCode: 'XLM', assetIssuer: usdcIssuer })
    ).toThrow('INVALID_SEP7_ASSET');
    expect(() =>
      buildSep7PayUri({ destination, memo: 'a'.repeat(29), memoType: 'MEMO_TEXT' })
    ).toThrow('INVALID_SEP7_MEMO');
    expect(() =>
      buildSep7PayUri({ destination, memo: 'ñ'.repeat(15), memoType: 'MEMO_TEXT' })
    ).toThrow('INVALID_SEP7_MEMO');
    expect(() => buildSep7PayUri({ destination, memo: 'not_a_num', memoType: 'MEMO_ID' })).toThrow(
      'INVALID_SEP7_MEMO'
    );
    expect(() =>
      buildSep7PayUri({ destination, memo: 'short_hash', memoType: 'MEMO_HASH' })
    ).toThrow('INVALID_SEP7_MEMO');
    expect(() => buildSep7PayUri({ destination, memoType: 'MEMO_TEXT' })).toThrow(
      'INVALID_SEP7_MEMO'
    );
    expect(() => buildSep7PayUri({ destination, originDomain: '127.0.0.1' })).toThrow(
      'SECURITY_BLOCK'
    );
    expect(() => parseSep7PayUri('web+stellar:tx?xdr=AAAA')).toThrow('INVALID_SEP7_URI');
    expect(() =>
      parseSep7PayUri(`web+stellar:pay?destination=${destination}&destination=${destination}`)
    ).toThrow('INVALID_SEP7_URI');
  });
});

test('SEP-24 checks the amount to the last stroop without rounding a large request into a provider limit', async () => {
  const attempt = (amount: string, min_amount: number, max_amount: number) =>
    startSep24InteractiveSession({
      anchorDomain: 'extmgxanchor.moneygram.com',
      kind: 'withdraw',
      account: Keypair.random().publicKey(),
      assetCode: 'USDC',
      amount,
      fetchImpl: asFetch(async (url) =>
        String(url).endsWith('stellar.toml')
          ? new Response(MONEYGRAM_TESTNET_TOML)
          : Response.json({ withdraw: { USDC: { enabled: true, min_amount, max_amount } } })
      ),
    });
  expect((await attempt('900000000000.0000000', 1, 900000000000)).status).toBe('auth_required');
  expect((await attempt('900000000000.0000001', 1, 900000000000)).reason).toBe(
    'amount_outside_provider_limits'
  );
  expect((await attempt('0.0000001', 1e-7, 5)).status).toBe('auth_required');
  expect((await attempt('1', 0.00000001, 5)).status).toBe('sep24_unsupported');
  expect((await attempt('0.0000000', 0, 5)).reason).toBe('invalid_amount');
});
