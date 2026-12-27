import { workerStore } from '../worker-store';
import { saveVerificationLink, removeVerificationLink } from '../wallet/verification';
import { confirmedReceipt, configuredReferralReward, renderSavedReceipt } from '../receipts';
import {
  createMemoryHarnessStore,
  type CustomerComplianceRecord,
  type D1DatabaseLike,
  type HarnessStore,
} from '@stellar-whatsapp/db';
import {
  getCorridorSpec,
  isProviderNotConfiguredError,
  isToolExecutionError,
  isRemittanceCountryCode,
  ProviderNotConfiguredError,
  validateEcuadorCedulaOrRuc,
  validateMexicanClabe,
} from '@stellar-whatsapp/intelligence';
import {
  assertSafeStellarHttpsUrl,
  discoverStellarAnchor,
  listVerifiedStellarAnchors,
  type StellarWalletAdapter,
} from '@stellar-whatsapp/wallet-stellar';
import { type Context, Hono } from 'hono';
import type { BlankSchema, Schema } from 'hono/types';
import { z } from 'zod';
import { createDiditKycClient, type DiditKycClient } from '../didit';
import {
  createStableFxClient,
  MOTORA_FX_SIGNATURE_HEADER,
  signMotoraFxRequest,
  type StableFxClient,
  type StableFxServiceBinding,
} from '../fx/stablefx';
import {
  AnchorNetworkQuerySchema,
  AnchorRegionQuerySchema,
  ClaimReferralSchema,
  DiscoverAnchorSchema,
  extractCustomerId,
  extractLiveFxRate,
  extractStoredSettlementState,
  MoneyGramSessionSchema,
  QualifyReferralSchema,
  Sep24SessionSchema,
  StartKycSchema,
  UpsertBeneficiarySchema,
} from './domain';
import {
  AnchorError,
  findAnchorTransaction,
  rampConfig,
  type RampProviderEnv,
  startAnchorSession,
  verifyAnchorNotification,
} from './provider';
import { handleAnchorLedgerEvent, processAnchorNotification } from './settlement';
import type { ConfirmedWalletTransfer, WalletTransferRemoval } from '../cashflow';

import { cashCorridors, estimateCashWithdrawal } from './estimate';
export type { SettlementRecord } from './domain';

export interface RampWorkerEnv extends RampProviderEnv {
  readonly REFERRAL_REWARD_CENTS?: string;
  readonly DB?: D1DatabaseLike;
  readonly ENVIRONMENT?: string;
  readonly DIDIT_API_KEY?: string;
  readonly DIDIT_CALLBACK_URL?: string;
  readonly DIDIT_WORKFLOW_ID?: string;
  readonly DIDIT_WEBHOOK_SECRET?: string;
  readonly APPROVAL_CONTINUATION_SECRET?: string;
  readonly STABLEFX_HMAC_SECRET?: string;
  readonly FX?: StableFxServiceBinding;
}

export interface RampHealthPayload {
  readonly ok: true;
  readonly service: 'stellar-whatsapp-ramp';
  readonly corridors: readonly string[];
  readonly supportedCountries: readonly string[];
  readonly diditReady: boolean;
  readonly sep24AnchorsEnabled: boolean;
  readonly moneyGramReady: boolean;
}

export interface InProcessFxAppLike {
  fetch(request: Request, env?: unknown): Response | Promise<Response>;
}

export type ResolveLiveFxRateFn = (input: {
  readonly fromAsset: 'EURC';
  readonly toAsset: 'USDC';
  readonly fromAmount: string;
  readonly env: RampWorkerEnv | undefined;
}) => Promise<ReturnType<typeof extractLiveFxRate>>;

export interface CreateRampAppOptions {
  readonly balanceAdapter?: (env?: RampWorkerEnv) => StellarWalletAdapter | null;
  readonly store?: HarnessStore;
  readonly resolveStore?: (env?: RampWorkerEnv) => Promise<HarnessStore> | HarnessStore;
  readonly diditClient?: DiditKycClient;
  readonly stableFxClient?: StableFxClient;
  readonly fxApp?: InProcessFxAppLike;
  readonly resolveLiveFxRate?: ResolveLiveFxRateFn;
  readonly diditWebhookSecret?: string;
  readonly now?: () => Date;
  readonly fetchImpl?: typeof fetch;
}

export interface MountRampRoutesOptions extends CreateRampAppOptions {
  readonly pickupSecret?: (env: RampWorkerEnv | undefined) => string | undefined;
  readonly skipSharedRoutes?: boolean;
}

function anchorFailure(c: Context, err: unknown) {
  if (isProviderNotConfiguredError(err))
    return c.json(
      {
        ok: false,
        code: err.code,
        provider: err.provider,
        missingEnvVars: err.missingEnvVars,
        error: 'Ramp provider unavailable.',
      },
      503
    );
  if (err instanceof AnchorError || isToolExecutionError(err))
    return c.json({ ok: false, code: err.code, error: err.code }, err.status);
  throw err;
}

export function getRampHealthPayload(
  env?: RampWorkerEnv,
  options?: Pick<CreateRampAppOptions, 'diditClient' | 'diditWebhookSecret'>
): RampHealthPayload {
  const config = rampConfig(env);
  const countries = cashCorridors(env).map((c) => c.countryCode);
  const diditReady =
    Boolean(options?.diditClient) ||
    Boolean(
      env?.DIDIT_API_KEY?.trim() &&
      env?.DIDIT_WORKFLOW_ID?.trim() &&
      (env.DIDIT_WEBHOOK_SECRET?.trim() || options?.diditWebhookSecret?.trim())
    );

  return {
    ok: true,
    service: 'stellar-whatsapp-ramp',
    corridors: countries.flatMap((country) => [
      'US-' + country,
      ...(country === 'EC' ? ['EC-EC'] : []),
      ...(env?.FX ? ['EU-' + country] : []),
    ]),
    supportedCountries: countries,
    diditReady,
    sep24AnchorsEnabled: config.sep24Anchors.length > 0,
    moneyGramReady: config.moneyGramReady,
  };
}

export function mountRampRoutes<
  E extends { Bindings: RampWorkerEnv; Variables?: object } = { Bindings: RampWorkerEnv },
  S extends Schema = BlankSchema,
>(app: Hono<E, S>, options: MountRampRoutesOptions = {}) {
  const nowFn = options.now ?? (() => new Date());
  const defaultMemoryStore = createMemoryHarnessStore();
  const skipSharedRoutes = options.skipSharedRoutes ?? true;

  async function resolveStore(env: RampWorkerEnv | undefined): Promise<HarnessStore> {
    if (options.resolveStore) return options.resolveStore(env);
    if (options.store) return options.store;
    if (env?.DB || env?.ENVIRONMENT === 'production') return workerStore(env?.DB);
    return defaultMemoryStore;
  }

  function resolveDiditClient(env: RampWorkerEnv | undefined): DiditKycClient {
    if (options.diditClient) return options.diditClient;
    return createDiditKycClient({
      apiKey: env?.DIDIT_API_KEY,
      workflowId: env?.DIDIT_WORKFLOW_ID,
      webhookSecret: options.diditWebhookSecret ?? env?.DIDIT_WEBHOOK_SECRET,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    });
  }

  function resolveStableFxClient(env: RampWorkerEnv | undefined): StableFxClient {
    if (options.stableFxClient) return options.stableFxClient;
    if (!env?.FX) {
      throw new ProviderNotConfiguredError('FX_SERVICE', ['FX']);
    }
    return createStableFxClient({
      serviceBinding: env.FX,
      now: nowFn,
    });
  }

  async function resolveEurToUsdRate(
    env: RampWorkerEnv | undefined,
    fromAmount: string
  ): Promise<ReturnType<typeof extractLiveFxRate>> {
    if (options.resolveLiveFxRate) {
      return options.resolveLiveFxRate({
        fromAsset: 'EURC',
        toAsset: 'USDC',
        fromAmount,
        env,
      });
    }

    if (options.fxApp) {
      const path = '/v1/fx/quote';
      const body = JSON.stringify({
        fromAsset: 'EURC',
        toAsset: 'USDC',
        fromAmount,
      });
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        accept: 'application/json',
      };
      if (env?.STABLEFX_HMAC_SECRET) {
        headers[MOTORA_FX_SIGNATURE_HEADER] = await signMotoraFxRequest({
          secret: env.STABLEFX_HMAC_SECRET,
          method: 'POST',
          path,
          body,
          timestampSeconds: Math.floor(nowFn().getTime() / 1000),
        });
      }
      const response = await options.fxApp.fetch(
        new Request(`https://motora-fx.internal${path}`, {
          method: 'POST',
          headers,
          body,
        }),
        env
      );
      if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw new Error(`StableFX request failed (${response.status}): ${text.slice(0, 200)}`);
      }
      const fxQuote: unknown = await response.json();
      return extractLiveFxRate(fxQuote);
    }

    const fx = resolveStableFxClient(env);
    const fxQuote = await fx.quote({
      fromAsset: 'EURC',
      toAsset: 'USDC',
      fromAmount,
    });
    return extractLiveFxRate(fxQuote);
  }

  function assertDiditSessionConfigured(env: RampWorkerEnv | undefined): void {
    if (options.diditClient) return;
    const missing: string[] = [];
    if (!env?.DIDIT_API_KEY?.trim()) missing.push('DIDIT_API_KEY');
    if (!env?.DIDIT_WORKFLOW_ID?.trim()) missing.push('DIDIT_WORKFLOW_ID');
    if (!options.diditWebhookSecret?.trim() && !env?.DIDIT_WEBHOOK_SECRET?.trim())
      missing.push('DIDIT_WEBHOOK_SECRET');
    if (missing.length > 0) {
      throw new ProviderNotConfiguredError('DIDIT_KYC', missing);
    }
  }

  if (!skipSharedRoutes) {
    app.get('/health', (c) => {
      return c.json(getRampHealthPayload(c.env, options), 200);
    });
  }

  app.get('/v1/corridors', (c) => {
    const rawCountry = c.req.query('countryCode');
    if (rawCountry !== undefined && rawCountry.trim().length > 0) {
      const normalized = rawCountry.trim().toUpperCase();
      if (!isRemittanceCountryCode(normalized)) {
        return c.json(
          {
            ok: false,
            code: 'UNSUPPORTED_CORRIDOR',
            error: `Unsupported corridor countryCode "${rawCountry}".`,
          },
          400
        );
      }
      const corridors = cashCorridors(c.env).filter((entry) => entry.countryCode === normalized);
      return c.json({ ok: true, count: corridors.length, corridors }, 200);
    }

    const corridors = cashCorridors(c.env);
    return c.json({ ok: true, count: corridors.length, corridors }, 200);
  });

  app.get('/v1/ramp/anchors', (c) => {
    const rawNetwork = c.req.query('network');
    let network: z.infer<typeof AnchorNetworkQuerySchema> | undefined;
    if (rawNetwork !== undefined && rawNetwork.trim().length > 0) {
      const parsedNetwork = AnchorNetworkQuerySchema.safeParse(rawNetwork.trim().toLowerCase());
      if (!parsedNetwork.success) {
        return c.json(
          {
            ok: false,
            error:
              'Unsupported network query parameter. Expected stellar-testnet or stellar-mainnet.',
          },
          400
        );
      }
      network = parsedNetwork.data;
    }

    const rawRegion = c.req.query('region');
    let region: z.infer<typeof AnchorRegionQuerySchema> | undefined;
    if (rawRegion !== undefined && rawRegion.trim().length > 0) {
      const parsedRegion = AnchorRegionQuerySchema.safeParse(rawRegion.trim().toLowerCase());
      if (!parsedRegion.success) {
        return c.json(
          {
            ok: false,
            error:
              'Unsupported region query parameter. Expected testnet, latam, europe, or global.',
          },
          400
        );
      }
      region = parsedRegion.data;
    }

    const listed = listVerifiedStellarAnchors(network);
    const anchors = region ? listed.filter((entry) => entry.region === region) : listed;
    return c.json(
      {
        ok: true,
        count: anchors.length,
        ...(network ? { network } : {}),
        ...(region ? { region } : {}),
        anchors,
      },
      200
    );
  });

  app.post('/v1/ramp/anchors/discover', async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = DiscoverAnchorSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }

    const anchor = await discoverStellarAnchor({
      domain: parsed.data.domain,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    });
    if (!anchor.ok) {
      const status = anchor.reason?.startsWith('SECURITY_BLOCK:') ? 400 : 502;
      return c.json(
        {
          ok: false,
          error: anchor.reason ?? 'anchor_discovery_failed',
          anchor,
        },
        status
      );
    }

    return c.json({ ok: true, anchor }, 200);
  });

  async function startMoneyGramRamp(input: unknown, env?: RampWorkerEnv) {
    const parsed = MoneyGramSessionSchema.safeParse(input);
    if (!parsed.success) throw new AnchorError('INVALID_MONEYGRAM_SESSION', 400);
    return startAnchorSession(
      await resolveStore(env),
      parsed.data,
      env,
      nowFn(),
      options.fetchImpl,
      parsed.data.kind === 'withdraw' ? options.balanceAdapter?.(env) : undefined
    );
  }

  async function startSep24Ramp(input: unknown, env?: RampWorkerEnv) {
    const parsed = Sep24SessionSchema.safeParse(input);
    if (!parsed.success) throw new AnchorError('INVALID_SEP24_SESSION', 400);
    return startAnchorSession(
      await resolveStore(env),
      parsed.data,
      env,
      nowFn(),
      options.fetchImpl,
      parsed.data.kind === 'withdraw' ? options.balanceAdapter?.(env) : undefined
    );
  }

  app.post('/v1/ramp/anchors/sep24/session', async (c) => {
    try {
      const session = await startSep24Ramp(await c.req.json().catch(() => null), c.env);
      c.header('Cache-Control', 'no-store');
      return c.json({ ok: true, session }, 201);
    } catch (err) {
      return anchorFailure(c, err);
    }
  });

  app.post('/v1/ramp/moneygram/session', async (c) => {
    try {
      const anchorSession = await startMoneyGramRamp(await c.req.json().catch(() => null), c.env);
      c.header('Cache-Control', 'no-store');
      return c.json(
        {
          ok: true,
          provider: 'moneygram_ramps',
          anchorDomain: anchorSession.anchorDomain,
          anchorSession,
        },
        201
      );
    } catch (err) {
      return anchorFailure(c, err);
    }
  });

  app.get('/v1/ramp/moneygram/transactions/:id', async (c) => {
    const customerId = c.req.query('customerId')?.trim();
    if (!customerId) return c.json({ ok: false, error: 'customerId required.' }, 400);
    const { network, moneyGramDomain } = rampConfig(c.env);
    if (!network || !moneyGramDomain)
      return c.json({ ok: false, error: 'MoneyGram unavailable.' }, 503);
    const store = await resolveStore(c.env);
    const session = await findAnchorTransaction(store, {
      network,
      anchorDomain: moneyGramDomain,
      externalTxId: c.req.param('id'),
    });
    const owner = await store.getCustomerWallet(customerId);
    if (
      !owner ||
      session?.customerId !== customerId ||
      session.workspaceId !== owner.workspaceId ||
      session.walletAddress !== owner.stellarAddress ||
      session.network !== owner.stellarNetwork
    )
      return c.json({ ok: false, error: 'Transaction not found.' }, 404);
    c.header('Cache-Control', 'no-store');
    const settlement = { ...session.settlement };
    delete settlement.sealedPickup;
    return c.json(
      { ok: true, provider: 'moneygram_ramps', anchorSession: { ...session, settlement } },
      200
    );
  });

  async function receiveAnchor(c: Context<E>, moneyGram: boolean) {
    try {
      const rawBody = await c.req.text();
      if (rawBody.length > 128 * 1024)
        return c.json({ ok: false, error: 'Notification too large.' }, 413);
      const now = nowFn();
      const binding = verifyAnchorNotification({
        env: c.env,
        moneyGram,
        anchor: c.req.query('anchor'),
        rawBody,
        signature: c.req.header('Signature') ?? c.req.header('X-Stellar-Signature'),
        now,
      });
      await processAnchorNotification(
        await resolveStore(c.env),
        binding,
        rawBody,
        now,
        options.pickupSecret?.(c.env) ?? c.env?.APPROVAL_CONTINUATION_SECRET?.trim()
      );
      return c.json({ ok: true }, 200);
    } catch (err) {
      return anchorFailure(c, err);
    }
  }

  app.post('/v1/webhooks/moneygram', (c) => receiveAnchor(c, true));
  app.post('/v1/webhooks/ramp', (c) => receiveAnchor(c, false));

  function quoteRemittance(input: unknown, env?: RampWorkerEnv) {
    return estimateCashWithdrawal(input, env, nowFn(), options.fetchImpl, (amount) =>
      resolveEurToUsdRate(env, amount)
    );
  }

  app.post('/v1/ramp/quote', async (c) => {
    c.header('Cache-Control', 'no-store');
    try {
      const quote = await quoteRemittance(await c.req.json().catch(() => null), c.env);
      return c.json({ ok: true, quote }, 200);
    } catch (err) {
      return anchorFailure(c, err);
    }
  });

  app.get('/v1/beneficiaries', async (c) => {
    const customerId = c.req.query('customerId')?.trim();
    if (!customerId) {
      return c.json({ ok: false, error: 'customerId query parameter is required.' }, 400);
    }
    const workspaceId = c.req.query('workspaceId')?.trim() || undefined;
    const store = await resolveStore(c.env);
    const beneficiaries = await store.listBeneficiaries(customerId, workspaceId);
    return c.json({ ok: true, count: beneficiaries.length, beneficiaries }, 200);
  });

  app.post('/v1/beneficiaries', async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = UpsertBeneficiarySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }

    const countryCode = parsed.data.countryCode.toUpperCase();
    if (!isRemittanceCountryCode(countryCode)) {
      return c.json(
        {
          ok: false,
          code: 'UNSUPPORTED_CORRIDOR',
          error: `Unsupported countryCode "${parsed.data.countryCode}".`,
        },
        400
      );
    }

    const corridor = getCorridorSpec(countryCode);
    if (!corridor.deliveryRails.includes(parsed.data.deliveryRail)) {
      return c.json(
        {
          ok: false,
          code: 'UNSUPPORTED_DELIVERY_RAIL',
          error: `Delivery rail "${parsed.data.deliveryRail}" is not supported for ${countryCode}.`,
        },
        400
      );
    }

    let normalizedDocumentId: string | null = parsed.data.documentId ?? null;
    let normalizedAccountNumber: string | null = parsed.data.accountNumber ?? null;
    let resolvedBankCode: string | null = parsed.data.bankCode ?? null;
    const extraMetadata: Record<string, unknown> = {};

    if (countryCode === 'EC') {
      if (parsed.data.deliveryRail === 'bank_deposit' && !parsed.data.documentId) {
        return c.json(
          {
            ok: false,
            code: 'INVALID_ECUADOR_DOCUMENT',
            error: 'Ecuador bank beneficiaries require a valid 10-digit cédula or 13-digit RUC.',
          },
          400
        );
      }
      if (parsed.data.documentId) {
        const docCheck = validateEcuadorCedulaOrRuc(parsed.data.documentId);
        if (!docCheck.ok) {
          return c.json(
            {
              ok: false,
              code: 'INVALID_ECUADOR_DOCUMENT',
              error: docCheck.reason,
            },
            400
          );
        }
        normalizedDocumentId = docCheck.normalized;
        extraMetadata['documentKind'] = docCheck.kind;
        extraMetadata['provinceCode'] = docCheck.provinceCode;
      }
    }

    if (countryCode === 'MX' && parsed.data.deliveryRail === 'bank_deposit') {
      if (!parsed.data.accountNumber) {
        return c.json(
          {
            ok: false,
            code: 'INVALID_MEXICAN_CLABE',
            error: 'Mexican bank beneficiaries require a valid 18-digit CLABE.',
          },
          400
        );
      }
      const clabeCheck = validateMexicanClabe(parsed.data.accountNumber);
      if (!clabeCheck.ok) {
        return c.json(
          {
            ok: false,
            code: 'INVALID_MEXICAN_CLABE',
            error: clabeCheck.reason,
          },
          400
        );
      }
      normalizedAccountNumber = clabeCheck.normalized;
      resolvedBankCode = resolvedBankCode ?? clabeCheck.bankCode;
      extraMetadata['clabeBankCode'] = clabeCheck.bankCode;
      extraMetadata['clabeBranchCode'] = clabeCheck.branchCode;
    }

    const store = await resolveStore(c.env);
    const wallet = await store.getCustomerWallet(parsed.data.customerId);
    const workspaceId = parsed.data.workspaceId ?? wallet?.workspaceId;
    if (!workspaceId || (wallet && wallet.workspaceId !== workspaceId))
      return c.json({ ok: false, error: 'Invalid workspace.' }, 403);
    if (parsed.data.id) {
      const existing = await store.getBeneficiary(parsed.data.id);
      if (
        !existing ||
        existing.workspaceId !== workspaceId ||
        existing.customerId !== parsed.data.customerId
      )
        return c.json({ ok: false, error: 'Beneficiary not found.' }, 404);
    }
    const nowIso = nowFn().toISOString();
    const beneficiary = await store.upsertBeneficiary({
      ...(parsed.data.id ? { id: parsed.data.id } : {}),
      workspaceId,
      customerId: parsed.data.customerId,
      fullName: parsed.data.fullName,
      countryCode,
      city: parsed.data.city ?? null,
      deliveryRail: parsed.data.deliveryRail,
      bankCode: resolvedBankCode,
      bankName: parsed.data.bankName ?? null,
      accountType: parsed.data.accountType ?? null,
      accountNumber: normalizedAccountNumber,
      documentId: normalizedDocumentId,
      walletProvider: parsed.data.walletProvider ?? null,
      phoneNumber: parsed.data.phoneNumber ?? null,
      pickupPartner: parsed.data.pickupPartner ?? null,
      metadata: {
        ...parsed.data.metadata,
        ...extraMetadata,
      },
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    return c.json({ ok: true, beneficiary }, 201);
  });

  app.delete('/v1/beneficiaries/:id', async (c) => {
    const id = c.req.param('id').trim();
    const customerId = c.req.query('customerId')?.trim();
    if (!customerId) {
      return c.json({ ok: false, error: 'customerId query parameter is required.' }, 400);
    }
    const store = await resolveStore(c.env);
    const deleted = await store.deleteBeneficiary(id, customerId);
    if (!deleted) {
      return c.json({ ok: false, error: 'Beneficiary not found.' }, 404);
    }
    return c.json({ ok: true, deleted: true, id }, 200);
  });

  async function startKycSession(input: unknown, env?: RampWorkerEnv) {
    const parsed = StartKycSchema.safeParse(input);
    if (!parsed.success) throw new AnchorError('INVALID_KYC_REQUEST', 400);
    const { customerId } = parsed.data;
    const callbackUrl = env?.DIDIT_CALLBACK_URL?.trim() || undefined;
    if (parsed.data.callbackUrl !== undefined && parsed.data.callbackUrl !== callbackUrl)
      throw new AnchorError('INVALID_KYC_CALLBACK', 400);
    assertDiditSessionConfigured(env);
    if (callbackUrl) {
      try {
        assertSafeStellarHttpsUrl(callbackUrl, 'Didit callback');
      } catch {
        throw new ProviderNotConfiguredError('DIDIT_KYC', ['DIDIT_CALLBACK_URL']);
      }
    }
    const store = await resolveStore(env);
    const expected = await store.getCustomerCompliance(customerId);
    if (expected?.kycStatus === 'approved' || expected?.kycStatus === 'in_review')
      throw new AnchorError('DIDIT_SESSION_ALREADY_REVIEWED', 409);
    const session = await resolveDiditClient(env)
      .createSession({ customerId, callbackUrl })
      .catch(() => {
        throw new AnchorError('DIDIT_SESSION_UNAVAILABLE', 502);
      });
    try {
      const verification = new URL(
        assertSafeStellarHttpsUrl(session.verificationUrl, 'Didit verification')
      );
      if (
        !(verification.hostname === 'didit.me' || verification.hostname.endsWith('.didit.me')) ||
        !session.sessionId ||
        session.sessionId.length > 256 ||
        session.vendorData !== 'pasillo:' + customerId ||
        (session.expiresAt !== undefined && !(Date.parse(session.expiresAt) > nowFn().getTime())) ||
        !['in_progress', 'not_started'].includes(session.status)
      )
        throw new Error('Invalid verification session');
    } catch {
      throw new AnchorError('DIDIT_SESSION_MISMATCH', 502);
    }
    try {
      await store.upsertCustomerCompliance({
        expected,
        customerId,
        diditSessionId: session.sessionId,
        kycStatus: session.status,
        updatedAt: nowFn().toISOString(),
      });
    } catch (err) {
      if (err instanceof Error && err.message === 'DIDIT_BINDING_CHANGED')
        throw new AnchorError('DIDIT_SESSION_CHANGED', 409);
      throw err;
    }
    const secret = env?.APPROVAL_CONTINUATION_SECRET?.trim();
    if (env?.DB && secret && session.expiresAt) {
      await saveVerificationLink(env.DB, secret, customerId, session);
    }
    return session;
  }

  app.post('/v1/kyc/didit/session', async (c) => {
    c.header('Cache-Control', 'no-store');
    try {
      const session = await startKycSession(await c.req.json().catch(() => null), c.env);
      return c.json({ ok: true, session }, 201);
    } catch (err) {
      return anchorFailure(c, err);
    }
  });

  app.post('/v1/kyc/didit/webhook', async (c) => {
    const rawBody = await c.req.text();
    let body: unknown;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON body' }, 400);
    }
    if (body === null || typeof body !== 'object') {
      return c.json({ ok: false, error: 'Invalid JSON body' }, 400);
    }

    const didit = resolveDiditClient(c.env);
    const verified = await didit.verifyWebhookEvent({
      rawBody,
      body,
      signature: c.req.header('x-signature') ?? null,
      signatureV2: c.req.header('x-signature-v2') ?? null,
      timestamp: c.req.header('x-timestamp') ?? null,
      nowSeconds: Math.floor(nowFn().getTime() / 1000),
    });
    if (!verified.ok) {
      return c.json({ ok: false, error: verified.reason }, 401);
    }

    const event = verified.event;
    const envelope = body as Record<string, unknown>;
    const nowSeconds = Math.floor(nowFn().getTime() / 1000);
    if (
      typeof envelope['timestamp'] !== 'number' ||
      !Number.isSafeInteger(envelope['timestamp']) ||
      Math.abs(nowSeconds - envelope['timestamp']) > 300
    ) {
      return c.json({ ok: false, error: 'invalid_didit_timestamp' }, 401);
    }
    const customerId = extractCustomerId(
      event.kind === 'kyc_session' ? event.summary.vendorData : event.vendorData
    );
    const mismatch = () => c.json({ ok: false, error: 'didit_binding_mismatch' }, 409);
    if (!customerId) return mismatch();
    const store = await resolveStore(c.env);
    const expected = await store.getCustomerCompliance(customerId);
    if (!expected) return mismatch();
    const updatedAt = event.kind === 'kyc_session' ? event.summary.updatedAt : event.updatedAt;
    const base = { customerId, updatedAt, expected };
    try {
      if (event.kind === 'kyc_session') {
        const { sessionId, status, fullName, documentNumber, countryCode } = event.summary;
        if (
          !expected.diditSessionId ||
          expected.diditSessionId !== sessionId ||
          (envelope['workflow_id'] !== undefined &&
            c.env?.DIDIT_WORKFLOW_ID &&
            envelope['workflow_id'] !== c.env.DIDIT_WORKFLOW_ID) ||
          (envelope['webhook_type'] !== undefined &&
            envelope['webhook_type'] !== 'status.updated' &&
            envelope['webhook_type'] !== 'data.updated')
        )
          return mismatch();
        const stale =
          Date.parse(updatedAt) < Math.floor(Date.parse(expected.updatedAt) / 1000) * 1000;
        const downgrade =
          envelope['status'] !== 'Resubmitted' &&
          ['in_review', 'approved', 'declined', 'expired'].includes(expected.kycStatus) &&
          ['not_started', 'in_progress'].includes(status);
        if (!stale && !downgrade) {
          await store.upsertCustomerCompliance({
            ...base,
            kycStatus: status,
            fullName,
            documentNumber,
            countryCode,
          });
          if (c.env?.DB && !['not_started', 'in_progress'].includes(status)) {
            await removeVerificationLink(c.env.DB, customerId, sessionId);
          }
        }
      } else if (event.kind === 'transaction_monitoring') {
        if (!expected.lastTransactionId || expected.lastTransactionId !== event.transactionId)
          return mismatch();
        await store.upsertCustomerCompliance({
          ...base,
          lastTransactionStatus: event.status,
          lastTransactionScore: event.score,
          lastTransactionRules: event.ruleRuns,
        });
      } else {
        const wallet = await store.getCustomerWallet(customerId);
        const address = event.walletAddress;
        if (
          !wallet ||
          !address ||
          !(
            (address === wallet.stellarAddress && wallet.stellarDeployed) ||
            (address.toLowerCase() === wallet.arcAddress.toLowerCase() && wallet.arcDeployed)
          )
        )
          return mismatch();
        const entry = {
          alertId: event.alertId,
          severity: event.severity,
          walletAddress: address,
          updatedAt,
        };
        const walletAlerts = [
          ...expected.walletAlerts.filter((value) => value['alertId'] !== event.alertId),
          entry,
        ].slice(-64);
        await store.upsertCustomerCompliance({ ...base, walletAlerts });
      }
    } catch (err) {
      if (err instanceof Error && err.message === 'DIDIT_BINDING_CHANGED')
        return c.json({ ok: false, error: 'didit_session_changed' }, 503);
      throw err;
    }
    return c.json({ ok: true, kind: event.kind }, 200);
  });

  app.get('/v1/compliance/:customerId', async (c) => {
    const customerId = c.req.param('customerId').trim();
    const store = await resolveStore(c.env);
    const compliance: CustomerComplianceRecord | null =
      await store.getCustomerCompliance(customerId);
    return c.json(
      {
        ok: true,
        compliance: compliance ?? { customerId, kycStatus: 'not_started' },
      },
      200
    );
  });

  app.get('/v1/settle/:id', async (c) => {
    const store = await resolveStore(c.env);
    const row = await store.getRemittanceSettlement(c.req.param('id').trim());
    if (!row || row.status === 'quoted') {
      return c.json({ ok: false, error: 'Settlement not found' }, 404);
    }
    const state = extractStoredSettlementState(row);
    return c.json(
      {
        ok: true,
        settlement: row,
        remittanceSettlement: row,
        ...(state ? { state } : {}),
      },
      200
    );
  });

  app.get('/v1/settlements', async (c) => {
    const customerId = c.req.query('customerId')?.trim();
    if (!customerId) {
      return c.json({ ok: false, error: 'customerId query parameter is required.' }, 400);
    }
    const rawLimit = c.req.query('limit');
    const limit =
      rawLimit !== undefined && /^\d+$/.test(rawLimit.trim())
        ? Math.min(200, Math.max(1, Number.parseInt(rawLimit.trim(), 10)))
        : 50;
    const statusFilter = c.req.query('status')?.trim();

    const store = await resolveStore(c.env);
    const rows = await store.listRemittanceSettlements(customerId, limit);
    const settlements = statusFilter
      ? rows.filter((row) => row.status === statusFilter)
      : rows.filter((row) => row.status !== 'quoted');
    return c.json({ ok: true, count: settlements.length, settlements }, 200);
  });

  app.get('/v1/settlements/reference/:referenceCode', async (c) => {
    const referenceCode = c.req.param('referenceCode').trim();
    const store = await resolveStore(c.env);
    const settlement = await store.getRemittanceSettlementByReference(referenceCode);
    if (!settlement || settlement.status === 'quoted') {
      return c.json({ ok: false, error: 'Settlement not found' }, 404);
    }
    return c.json({ ok: true, settlement }, 200);
  });

  app.get('/v1/settlements/:settlementId', async (c) => {
    const settlementId = c.req.param('settlementId').trim();
    const store = await resolveStore(c.env);
    const settlement = await store.getRemittanceSettlement(settlementId);
    if (!settlement || settlement.status === 'quoted') {
      return c.json({ ok: false, error: 'Settlement not found' }, 404);
    }
    return c.json({ ok: true, settlement }, 200);
  });

  app.get('/v1/referrals/:customerId', async (c) => {
    const customerId = c.req.param('customerId').trim();
    if (!customerId) {
      return c.json({ ok: false, error: 'customerId is required.' }, 400);
    }
    const store = await resolveStore(c.env);
    const wallet = await store.getCustomerWallet(customerId);
    const workspaceId = c.req.query('workspaceId')?.trim() || wallet?.workspaceId;
    if (!wallet || !workspaceId || wallet.workspaceId !== workspaceId)
      return c.json({ ok: false, error: 'Invalid workspace.' }, 403);

    const activeReferral = await store.getOrCreateReferralCode(workspaceId, customerId);
    const referrals = await store.listReferralsByReferrer(customerId);

    const claimedCount = referrals.filter((entry) => entry.status === 'claimed').length;
    const qualifiedCount = referrals.filter(
      (entry) => entry.status === 'qualified' || entry.status === 'rewarded'
    ).length;
    const totalRewardCents = referrals.reduce(
      (sum, entry) =>
        sum + (['qualified', 'rewarded'].includes(entry.status) ? entry.rewardCents : 0),
      0
    );

    return c.json(
      {
        ok: true,
        customerId,
        referralCode: activeReferral.referralCode,
        activeReferral,
        referrals,
        summary: {
          totalReferrals: referrals.length,
          claimedCount,
          qualifiedCount,
          totalRewardCents,
          currency: activeReferral.currency,
        },
      },
      200
    );
  });

  app.post('/v1/referrals/claim', async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = ClaimReferralSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }

    const store = await resolveStore(c.env);
    const claimed = await store.claimReferral(parsed.data.code, parsed.data.referredCustomerId);
    if (!claimed) {
      const existing = await store.getReferralByCode(parsed.data.code);
      if (!existing) {
        return c.json(
          { ok: false, code: 'REFERRAL_CODE_NOT_FOUND', error: 'Referral code not found.' },
          404
        );
      }
      if (existing.referrerCustomerId === parsed.data.referredCustomerId) {
        return c.json(
          {
            ok: false,
            code: 'SELF_REFERRAL_FORBIDDEN',
            error: 'Cannot claim your own referral code.',
          },
          400
        );
      }
      return c.json(
        {
          ok: false,
          code: 'REFERRAL_ALREADY_CLAIMED',
          error: 'Referral code has already been claimed or customer was already referred.',
        },
        409
      );
    }

    return c.json({ ok: true, referral: claimed }, 200);
  });

  app.post('/v1/referrals/qualify', async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = QualifyReferralSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }

    const store = await resolveStore(c.env);
    const reward = configuredReferralReward(c.env?.REFERRAL_REWARD_CENTS);
    if (!reward) return c.json({ ok: false, code: 'REFERRAL_REWARDS_UNAVAILABLE' }, 503);
    const settlement = await store.getRemittanceSettlement(parsed.data.settlementId);
    if (!settlement || settlement.customerId !== parsed.data.referredCustomerId)
      return c.json({ ok: false, code: 'NOT_FOUND' }, 404);
    if (!(await confirmedReceipt(store, settlement)))
      return c.json({ ok: false, code: 'UNCONFIRMED_SETTLEMENT' }, 409);
    const qualified = await store.qualifyReferral(
      settlement.customerId,
      settlement.settlementId,
      reward
    );
    if (!qualified) {
      return c.json(
        {
          ok: false,
          code: 'REFERRAL_NOT_CLAIMABLE',
          error: 'No claimed referral found for this customer.',
        },
        404
      );
    }
    return c.json({ ok: true, referral: qualified }, 200);
  });

  if (!skipSharedRoutes) {
    app.get('/v1/receipts/:receiptFile', async (c) =>
      renderSavedReceipt({
        file: c.req.param('receiptFile'),
        store: await resolveStore(c.env),
        now: nowFn(),
        grant: c.req.query('grant'),
        secret: c.env?.APPROVAL_CONTINUATION_SECRET?.trim(),
      })
    );
  }
  return {
    startMoneyGramRamp,
    startSep24Ramp,
    quoteRemittance,
    startKycSession,
    async onTransfer(event: ConfirmedWalletTransfer, env?: RampWorkerEnv) {
      await handleAnchorLedgerEvent(await resolveStore(env), event, nowFn());
    },
    async onRemoval(event: WalletTransferRemoval, env?: RampWorkerEnv) {
      await handleAnchorLedgerEvent(await resolveStore(env), event, nowFn());
    },
  };
}

export function createRampApp(options: CreateRampAppOptions = {}) {
  const app = new Hono<{ Bindings: RampWorkerEnv }>();

  app.onError((err, c) => {
    if (isProviderNotConfiguredError(err)) {
      return c.json(
        {
          ok: false,
          code: 'PROVIDER_NOT_CONFIGURED' as const,
          provider: err.provider,
          missingEnvVars: err.missingEnvVars,
          error: err.message,
        },
        503
      );
    }
    return c.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      },
      500
    );
  });

  mountRampRoutes(app, { ...options, skipSharedRoutes: false });

  return app;
}
