import {
  createD1HarnessStore,
  createMemoryHarnessStore,
  type CustomerComplianceRecord,
  type D1DatabaseLike,
  DEMO_WORKSPACE_ID,
  ensureD1Schema,
  type HarnessStore,
} from '@stellar-whatsapp/db';
import { createDiditKycClient, type DiditKycClient } from '@stellar-whatsapp/didit';
import { renderRemittanceReceiptPng, renderRemittanceReceiptSvg } from '@stellar-whatsapp/harness';
import {
  getCorridorSpec,
  isProviderNotConfiguredError,
  isRemittanceCountryCode,
  listCorridors,
  ProviderNotConfiguredError,
  quoteEcuadorOfframp,
  quoteRemittanceCorridor,
  validateEcuadorCedulaOrRuc,
  validateMexicanClabe,
} from '@stellar-whatsapp/ramp-core';
import {
  createStableFxClient,
  type StableFxClient,
  type StableFxServiceBinding,
} from '@stellar-whatsapp/stablefx-client';
import {
  discoverStellarAnchor,
  listVerifiedStellarAnchors,
  startSep24InteractiveSession,
} from '@stellar-whatsapp/wallet-stellar';
import { Hono } from 'hono';
import type { z } from 'zod';
import {
  AnchorNetworkQuerySchema,
  AnchorRegionQuerySchema,
  buildReceiptImageInput,
  ClaimReferralSchema,
  DiscoverAnchorSchema,
  extractCustomerId,
  extractLiveFxRate,
  extractStoredSettlementState,
  parseDecimalToCents,
  QualifyReferralSchema,
  quoteIdempotencyKey,
  QuoteSchema,
  Sep24SessionSchema,
  StartKycSchema,
  UpsertBeneficiarySchema,
} from './domain';

export type { SettlementRecord } from './domain';

export interface RampWorkerEnv {
  readonly DB?: D1DatabaseLike;
  readonly ENVIRONMENT?: string;
  readonly DIDIT_API_KEY?: string;
  readonly DIDIT_WORKFLOW_ID?: string;
  readonly DIDIT_WEBHOOK_SECRET?: string;
  readonly DIDIT_MOCK?: string;
  readonly STABLEFX_MOCK?: string;
  readonly FX?: StableFxServiceBinding;
}

export interface CreateRampAppOptions {
  readonly store?: HarnessStore;
  readonly diditClient?: DiditKycClient;
  readonly stableFxClient?: StableFxClient;
  readonly diditWebhookSecret?: string;
  readonly now?: () => Date;
  readonly fetchImpl?: typeof fetch;
}

const ANCHOR_SESSION_TTL_MS = 30 * 60 * 1000;

export function createRampApp(options: CreateRampAppOptions = {}) {
  const app = new Hono<{ Bindings: RampWorkerEnv }>();
  const nowFn = options.now ?? (() => new Date());
  const defaultMemoryStore = createMemoryHarnessStore();
  const d1StoreCache = new WeakMap<D1DatabaseLike, Promise<HarnessStore>>();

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

  async function resolveStore(env: RampWorkerEnv | undefined): Promise<HarnessStore> {
    if (options.store) return options.store;
    if (env?.DB) {
      const dbBinding = env.DB;
      let cached = d1StoreCache.get(dbBinding);
      if (!cached) {
        cached = (async () => {
          await ensureD1Schema(dbBinding);
          return createD1HarnessStore(dbBinding);
        })();
        cached.catch(() => {
          d1StoreCache.delete(dbBinding);
        });
        d1StoreCache.set(dbBinding, cached);
      }
      return cached;
    }
    return defaultMemoryStore;
  }

  function resolveDiditClient(env: RampWorkerEnv | undefined): DiditKycClient {
    if (options.diditClient) return options.diditClient;
    return createDiditKycClient({
      apiKey: env?.DIDIT_API_KEY,
      workflowId: env?.DIDIT_WORKFLOW_ID,
      webhookSecret: options.diditWebhookSecret ?? env?.DIDIT_WEBHOOK_SECRET,
      mock: false,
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
      mock: false,
      now: nowFn,
    });
  }

  function assertDiditSessionConfigured(env: RampWorkerEnv | undefined): void {
    if (options.diditClient) return;
    const missing: string[] = [];
    if (!env?.DIDIT_API_KEY?.trim()) missing.push('DIDIT_API_KEY');
    if (!env?.DIDIT_WORKFLOW_ID?.trim()) missing.push('DIDIT_WORKFLOW_ID');
    if (missing.length > 0) {
      throw new ProviderNotConfiguredError('DIDIT_KYC', missing);
    }
  }

  app.get('/health', (c) => {
    const diditReady =
      Boolean(options.diditClient) ||
      Boolean(c.env?.DIDIT_API_KEY?.trim() && c.env?.DIDIT_WORKFLOW_ID?.trim());

    return c.json(
      {
        ok: true,
        service: 'stellar-whatsapp-ramp',
        corridors: ['US-EC', 'EU-EC', 'EC-EC'],
        supportedCountries: listCorridors().map((entry) => entry.countryCode),
        diditReady,
        sep24AnchorsEnabled: true,
      },
      200
    );
  });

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
      const corridor = getCorridorSpec(normalized);
      return c.json({ ok: true, count: 1, corridors: [corridor] }, 200);
    }

    const corridors = listCorridors();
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

  app.post('/v1/ramp/anchors/sep24/session', async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = Sep24SessionSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }

    const store = await resolveStore(c.env);
    const wallet =
      !parsed.data.account || !parsed.data.workspaceId
        ? await store.getCustomerWallet(parsed.data.customerId)
        : null;
    const account = parsed.data.account ?? wallet?.stellarAddress?.trim() ?? '';
    if (!account) {
      return c.json(
        {
          ok: false,
          error: 'Stellar account is required to start a SEP-24 session.',
        },
        400
      );
    }
    const workspaceId = parsed.data.workspaceId ?? wallet?.workspaceId?.trim() ?? DEMO_WORKSPACE_ID;

    const sep24 = await startSep24InteractiveSession({
      anchorDomain: parsed.data.anchorDomain,
      kind: parsed.data.kind,
      assetCode: parsed.data.assetCode,
      ...(parsed.data.amount ? { amount: parsed.data.amount } : {}),
      account,
      ...(parsed.data.authToken ? { authToken: parsed.data.authToken } : {}),
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    });

    switch (sep24.status) {
      case 'interactive_ready':
      case 'auth_required': {
        const nowDate = nowFn();
        const nowIso = nowDate.toISOString();
        const expiresAt = new Date(nowDate.getTime() + ANCHOR_SESSION_TTL_MS).toISOString();
        const session = await store.saveAnchorSession({
          customerId: parsed.data.customerId,
          workspaceId,
          anchorDomain: sep24.anchorDomain,
          kind: sep24.kind,
          externalTxId: sep24.transactionId ?? null,
          interactiveUrl: sep24.interactiveUrl ?? null,
          assetCode: sep24.assetCode,
          amountCents: parseDecimalToCents(parsed.data.amount),
          status: sep24.status,
          expiresAt,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        return c.json({ ok: true, session, sep24 }, 201);
      }
      case 'invalid_request':
        return c.json({ ok: false, error: sep24.reason ?? 'invalid_request', sep24 }, 400);
      case 'anchor_unavailable':
        return c.json(
          { ok: false, error: sep24.reason ?? 'anchor_unavailable', sep24 },
          sep24.reason?.startsWith('SECURITY_BLOCK:') ? 400 : 502
        );
      case 'sep24_unsupported':
        return c.json({ ok: false, error: sep24.reason ?? 'sep24_unsupported', sep24 }, 422);
      case 'anchor_error':
        return c.json({ ok: false, error: sep24.reason ?? 'anchor_error', sep24 }, 502);
      default: {
        const exhaustive: never = sep24.status;
        return exhaustive;
      }
    }
  });

  app.post('/v1/ramp/quote', async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = QuoteSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }

    const store = await resolveStore(c.env);
    const nowDate = nowFn();
    const nowIso = nowDate.toISOString();
    const workspaceId = parsed.data.workspaceId ?? DEMO_WORKSPACE_ID;
    const customerId = parsed.data.customerId ?? '__quote__';

    if (parsed.data.destinationCountry) {
      const country = parsed.data.destinationCountry.toUpperCase();
      if (!isRemittanceCountryCode(country)) {
        return c.json(
          {
            ok: false,
            code: 'UNSUPPORTED_CORRIDOR',
            error: `Unsupported destination country "${parsed.data.destinationCountry}".`,
          },
          400
        );
      }

      if (country !== 'EC') {
        const spec = getCorridorSpec(country);
        if (parsed.data.deliveryRail && !spec.deliveryRails.includes(parsed.data.deliveryRail)) {
          return c.json(
            {
              ok: false,
              code: 'UNSUPPORTED_DELIVERY_RAIL',
              error: `Delivery rail "${parsed.data.deliveryRail}" is not supported for ${country}.`,
            },
            400
          );
        }
        const requiresFx = parsed.data.sendCurrency !== spec.receiveCurrency;
        if (requiresFx && parsed.data.liveFxRate === undefined) {
          return c.json(
            {
              ok: false,
              code: 'LIVE_FX_RATE_REQUIRED',
              error: `liveFxRate is required to quote ${parsed.data.sendCurrency}->${spec.receiveCurrency} for ${country}.`,
            },
            400
          );
        }

        const corridorQuote = quoteRemittanceCorridor({
          sendAmountCents: parsed.data.sendAmountCents,
          sendCurrency: parsed.data.sendCurrency,
          destinationCountry: country,
          deliveryRail: parsed.data.deliveryRail,
          liveFxRate: parsed.data.liveFxRate,
          now: nowDate,
        });

        await store.saveRemittanceSettlement({
          settlementId: `qrow_${corridorQuote.quoteId}`,
          workspaceId,
          customerId,
          quoteId: corridorQuote.quoteId,
          corridor: corridorQuote.corridor,
          deliveryRail: corridorQuote.deliveryRail,
          sendCurrency: corridorQuote.sendCurrency,
          receiveCurrency: corridorQuote.receiveCurrency,
          sendAmountCents: corridorQuote.sendAmountCents,
          feeCents: corridorQuote.feeCents,
          receiveAmountCents: corridorQuote.receiveAmountCents,
          fxRate: corridorQuote.fxRate,
          idempotencyKey: quoteIdempotencyKey(corridorQuote.quoteId),
          status: 'quoted',
          referenceCode: `QTE-${corridorQuote.quoteId
            .replace(/[^a-zA-Z0-9]/g, '')
            .slice(-10)
            .toUpperCase()}`,
          metadata: { kind: 'corridor_quote', quote: corridorQuote },
          createdAt: nowIso,
          updatedAt: nowIso,
        });

        return c.json({ ok: true, quote: corridorQuote }, 200);
      }
    }

    let eurToUsdRate: number | undefined = parsed.data.liveFxRate;
    if (parsed.data.sendCurrency === 'EUR' && eurToUsdRate === undefined) {
      const fx = resolveStableFxClient(c.env);
      const fxQuote = await fx.quote({
        fromAsset: 'EURC',
        toAsset: 'USDC',
        fromAmount: (parsed.data.sendAmountCents / 100).toFixed(2),
      });
      eurToUsdRate = extractLiveFxRate(fxQuote);
    }

    const quote = quoteEcuadorOfframp({
      sendAmountCents: parsed.data.sendAmountCents,
      sendCurrency: parsed.data.sendCurrency,
      corridor: parsed.data.corridor,
      eurToUsdRate,
      now: nowDate,
    });

    await store.saveRemittanceSettlement({
      settlementId: `qrow_${quote.quoteId}`,
      workspaceId,
      customerId,
      quoteId: quote.quoteId,
      corridor: quote.corridor,
      deliveryRail: parsed.data.deliveryRail ?? 'bank_deposit',
      sendCurrency: quote.sendCurrency,
      receiveCurrency: quote.receiveCurrency,
      sendAmountCents: quote.sendAmountCents,
      feeCents: quote.feeCents,
      receiveAmountCents: quote.receiveAmountCents,
      fxRate: quote.fxRate,
      idempotencyKey: quoteIdempotencyKey(quote.quoteId),
      status: 'quoted',
      referenceCode: `QTE-${quote.quoteId
        .replace(/[^a-zA-Z0-9]/g, '')
        .slice(-10)
        .toUpperCase()}`,
      metadata: { kind: 'quote', quote },
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    return c.json({ ok: true, quote }, 200);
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
    const nowIso = nowFn().toISOString();
    const beneficiary = await store.upsertBeneficiary({
      ...(parsed.data.id ? { id: parsed.data.id } : {}),
      workspaceId: parsed.data.workspaceId ?? DEMO_WORKSPACE_ID,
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

  app.post('/v1/kyc/didit/session', async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = StartKycSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }
    assertDiditSessionConfigured(c.env);
    const store = await resolveStore(c.env);
    const didit = resolveDiditClient(c.env);
    const session = await didit.createSession({
      customerId: parsed.data.customerId,
      callbackUrl: parsed.data.callbackUrl,
    });
    await store.upsertCustomerCompliance({
      customerId: parsed.data.customerId,
      diditSessionId: session.sessionId,
      kycStatus: session.status,
      updatedAt: nowFn().toISOString(),
    });
    return c.json({ ok: true, session }, 201);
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

    const store = await resolveStore(c.env);
    const event = verified.event;

    if (event.kind === 'kyc_session') {
      const customerId = extractCustomerId(event.summary.vendorData);
      if (customerId) {
        await store.upsertCustomerCompliance({
          customerId,
          diditSessionId: event.summary.sessionId,
          kycStatus: event.summary.status,
          fullName: event.summary.fullName,
          documentNumber: event.summary.documentNumber,
          countryCode: event.summary.countryCode,
          updatedAt: event.summary.updatedAt,
        });
      }
      return c.json({ ok: true, kind: 'kyc_session', summary: event.summary }, 200);
    }

    if (event.kind === 'transaction_monitoring') {
      const customerId = extractCustomerId(event.vendorData);
      if (customerId) {
        await store.upsertCustomerCompliance({
          customerId,
          lastTransactionId: event.transactionId,
          lastTransactionStatus: event.status,
          lastTransactionScore: event.score,
          lastTransactionRules: event.ruleRuns,
          updatedAt: event.updatedAt,
        });
      }
      return c.json({ ok: true, kind: 'transaction_monitoring', event }, 200);
    }

    const customerId = extractCustomerId(event.vendorData);
    if (customerId) {
      const existing = await store.getCustomerCompliance(customerId);
      const alertEntry: Record<string, unknown> = {
        alertId: event.alertId,
        severity: event.severity,
        ...(event.walletAddress ? { walletAddress: event.walletAddress } : {}),
        updatedAt: event.updatedAt,
      };
      const priorAlerts = existing?.walletAlerts ?? [];
      const walletAlerts = [
        ...priorAlerts.filter((entry) => entry['alertId'] !== event.alertId),
        alertEntry,
      ];
      await store.upsertCustomerCompliance({
        customerId,
        walletAlerts,
        updatedAt: event.updatedAt,
      });
    }
    return c.json({ ok: true, kind: 'wallet_alert', event }, 200);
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
    const workspaceId =
      c.req.query('workspaceId')?.trim() || wallet?.workspaceId || DEMO_WORKSPACE_ID;

    const activeReferral = await store.getOrCreateReferralCode(workspaceId, customerId);
    const referrals = await store.listReferralsByReferrer(customerId);

    const claimedCount = referrals.filter((entry) => entry.status === 'claimed').length;
    const qualifiedCount = referrals.filter(
      (entry) => entry.status === 'qualified' || entry.status === 'rewarded'
    ).length;
    const totalRewardCents = referrals.reduce((sum, entry) => sum + entry.rewardCents, 0);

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
    const qualified = await store.qualifyReferral(
      parsed.data.referredCustomerId,
      parsed.data.settlementId,
      parsed.data.rewardCents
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

  app.get('/v1/receipts/:receiptFile', async (c) => {
    const receiptFile = c.req.param('receiptFile').trim();
    const isPng = receiptFile.endsWith('.png');
    const isSvg = receiptFile.endsWith('.svg');
    if (!isPng && !isSvg) {
      return c.json(
        { ok: false, error: 'Unsupported receipt format. Expected .png or .svg.' },
        404
      );
    }

    const referenceCode = receiptFile.slice(0, -4).trim();
    if (!referenceCode) {
      return c.json({ ok: false, error: 'Receipt reference code is required.' }, 404);
    }

    const store = await resolveStore(c.env);
    const settlement = await store.getRemittanceSettlementByReference(referenceCode);
    if (!settlement || settlement.status === 'quoted') {
      return c.json({ ok: false, error: 'Receipt not found.' }, 404);
    }

    const [beneficiary, referral] = await Promise.all([
      settlement.beneficiaryId
        ? store.getBeneficiary(settlement.beneficiaryId)
        : Promise.resolve(null),
      store.getOrCreateReferralCode(settlement.workspaceId, settlement.customerId),
    ]);

    const receiptInput = buildReceiptImageInput({
      settlement,
      beneficiary,
      referralCode: referral.referralCode,
    });

    if (isPng) {
      const pngBytes = renderRemittanceReceiptPng(receiptInput);
      return new Response(new Uint8Array(pngBytes), {
        status: 200,
        headers: {
          'content-type': 'image/png',
          'cache-control': 'private, max-age=300',
        },
      });
    }

    const svg = renderRemittanceReceiptSvg(receiptInput);
    return new Response(svg, {
      status: 200,
      headers: {
        'content-type': 'image/svg+xml; charset=utf-8',
        'cache-control': 'private, max-age=300',
      },
    });
  });

  return app;
}
