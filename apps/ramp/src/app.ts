import {
  createD1HarnessStore,
  createMemoryHarnessStore,
  type CustomerComplianceRecord,
  type D1DatabaseLike,
  DEMO_WORKSPACE_ID,
  ensureD1Schema,
  type HarnessStore,
} from '@stellar-whatsapp/db';
import {
  createDiditKycClient,
  type DiditKycClient,
  type DiditTransactionScreeningResult,
} from '@stellar-whatsapp/didit';
import {
  createCircleMintProvider,
  createEcuadorBankAdapter,
  type EcuadorBankAccount,
  type EcuadorBankId,
  type OfframpSettlementState,
  quoteEcuadorOfframp,
  type RampQuote,
  type SettlementChain,
} from '@stellar-whatsapp/ramp-core';
import {
  createStableFxClient,
  type StableFxServiceBinding,
} from '@stellar-whatsapp/stablefx-client';
import {
  discoverStellarAnchor,
  listVerifiedStellarAnchors,
  startSep24InteractiveSession,
} from '@stellar-whatsapp/wallet-stellar';
import { Hono } from 'hono';
import { z } from 'zod';

export interface RampWorkerEnv {
  readonly DB?: D1DatabaseLike;
  readonly ENVIRONMENT?: string;
  readonly CIRCLE_MINT_API_URL?: string;
  readonly CIRCLE_MINT_API_KEY?: string;
  readonly CIRCLE_MINT_WALLET_ID?: string;
  readonly CIRCLE_MINT_MOCK?: string;
  readonly BANK_MOCK?: string;
  readonly PRODUBANCO_API_URL?: string;
  readonly PRODUBANCO_API_KEY?: string;
  readonly PICHINCHA_API_URL?: string;
  readonly PICHINCHA_API_KEY?: string;
  readonly DIDIT_API_KEY?: string;
  readonly DIDIT_WORKFLOW_ID?: string;
  readonly DIDIT_WEBHOOK_SECRET?: string;
  readonly DIDIT_MOCK?: string;
  readonly DIDIT_TX_MONITORING?: string;
  readonly STABLEFX_MOCK?: string;
  readonly FX?: StableFxServiceBinding;
}

export interface SettlementRecord {
  readonly settlementId: string;
  readonly customerId: string;
  readonly quote: RampQuote;
  readonly bankAccount: EcuadorBankAccount;
  readonly state: OfframpSettlementState;
  readonly updatedAt: string;
}

const QuoteSchema = z.object({
  sendAmountCents: z.number().int().positive(),
  sendCurrency: z.enum(['USD', 'EUR']).default('USD'),
  corridor: z.enum(['US-EC', 'EU-EC', 'EC-EC']).optional(),
});

const RegisterBankSchema = z.object({
  customerId: z.string().min(1).max(120),
  bankId: z.enum(['produbanco', 'pichincha']),
  accountType: z.enum(['savings', 'checking']).default('savings'),
  accountNumber: z.string().min(6).max(32),
  holderName: z.string().min(2).max(160),
  cedulaOrRuc: z.string().min(10).max(13),
  city: z.string().max(80).optional(),
});

const StartKycSchema = z.object({
  customerId: z.string().min(1).max(120),
  callbackUrl: z.string().url().optional(),
});

const SettleOfframpSchema = z.object({
  customerId: z.string().min(1).max(120),
  quoteId: z.string().min(1).max(120),
  bankAccountId: z.string().min(1).max(120),
  chain: z.enum(['XLM', 'ARC', 'AVAX', 'BASE']).default('XLM'),
  walletTxHash: z.string().min(16).max(128),
  idempotencyKey: z.string().min(1).max(128),
});

const ANCHOR_SESSION_TTL_MS = 30 * 60 * 1000;

const AnchorNetworkQuerySchema = z.enum(['stellar-testnet', 'stellar-mainnet']);
const AnchorRegionQuerySchema = z.enum(['testnet', 'latam', 'europe', 'global']);

const DiscoverAnchorSchema = z.object({
  domain: z.string().trim().min(1).max(255),
});

const Sep24SessionSchema = z.object({
  customerId: z.string().trim().min(1).max(120),
  workspaceId: z.string().trim().min(1).max(120).optional(),
  anchorDomain: z.string().trim().min(1).max(255),
  kind: z.enum(['deposit', 'withdraw']),
  assetCode: z.string().trim().min(1).max(16),
  amount: z
    .string()
    .trim()
    .regex(/^\d+(?:\.\d{1,7})?$/)
    .refine((value) => Number.isFinite(Number(value)) && Number(value) > 0, {
      message: 'amount must be greater than zero',
    })
    .optional(),
  account: z.string().trim().min(1).max(128).optional(),
  authToken: z.string().trim().min(1).max(4096).optional(),
});

export interface CreateRampAppOptions {
  readonly store?: HarnessStore;
  readonly diditClient?: DiditKycClient;
  readonly enableTransactionMonitoring?: boolean;
  readonly mockCircleMint?: boolean;
  readonly mockBank?: boolean;
  readonly mockDidit?: boolean;
  readonly mockStableFx?: boolean;
  readonly diditWebhookSecret?: string;
  readonly now?: () => Date;
  readonly fetchImpl?: typeof fetch;
}

function parseDecimalToCents(raw: string | undefined): number {
  if (!raw) return 0;
  const numeric = Number(raw.trim());
  if (!Number.isFinite(numeric) || numeric <= 0) return 0;
  return Math.round(numeric * 100);
}

function resolveBool(override: boolean | undefined, envValue: string | undefined): boolean {
  if (override !== undefined) return override;
  return envValue !== 'false';
}

function resolveDiditMock(override: boolean | undefined, env: RampWorkerEnv | undefined): boolean {
  if (override !== undefined) return override;
  const raw = env?.DIDIT_MOCK?.trim().toLowerCase();
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return !env?.DIDIT_API_KEY?.trim();
}

function extractCustomerId(vendorData: string): string {
  return vendorData.replace(/^pasillo:/, '').trim();
}

export function createRampApp(options: CreateRampAppOptions = {}) {
  const app = new Hono<{ Bindings: RampWorkerEnv }>();
  const nowFn = options.now ?? (() => new Date());
  const defaultMemoryStore = createMemoryHarnessStore();
  const d1StoreCache = new WeakMap<D1DatabaseLike, Promise<HarnessStore>>();

  const quotes = new Map<string, RampQuote>();
  const bankAccounts = new Map<string, EcuadorBankAccount>();
  const settlements = new Map<string, SettlementRecord>();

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
      mock: resolveDiditMock(options.mockDidit, env),
    });
  }

  function isTransactionMonitoringEnabled(env: RampWorkerEnv | undefined): boolean {
    if (options.enableTransactionMonitoring !== undefined) {
      return options.enableTransactionMonitoring;
    }
    if (options.diditClient !== undefined) {
      return true;
    }
    if (env?.DIDIT_TX_MONITORING?.trim().toLowerCase() === 'true') {
      return true;
    }
    const apiKey = env?.DIDIT_API_KEY?.trim();
    const mockDisabled = env?.DIDIT_MOCK?.trim().toLowerCase() !== 'true';
    return Boolean(apiKey) && mockDisabled;
  }

  app.get('/health', async (c) => {
    const circle = createCircleMintProvider({
      apiUrl: c.env?.CIRCLE_MINT_API_URL ?? 'https://api-sandbox.circle.com',
      apiKey: c.env?.CIRCLE_MINT_API_KEY,
      walletId: c.env?.CIRCLE_MINT_WALLET_ID,
      mock: resolveBool(options.mockCircleMint, c.env?.CIRCLE_MINT_MOCK),
    });
    const circleOk = await circle.healthCheck();
    return c.json({
      ok: circleOk,
      service: 'stellar-whatsapp-ramp',
      corridors: ['US-EC', 'EU-EC', 'EC-EC'],
      banks: ['produbanco', 'pichincha'],
      circleMintReady: circleOk,
      sep24AnchorsEnabled: true,
    });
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
        const _exhaustive: never = sep24.status;
        return _exhaustive;
      }
    }
  });

  app.post('/v1/ramp/quote', async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = QuoteSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }

    let eurToUsdRate: number | undefined;
    if (parsed.data.sendCurrency === 'EUR') {
      const fx = createStableFxClient({
        serviceBinding: c.env?.FX,
        mock: resolveBool(options.mockStableFx, c.env?.STABLEFX_MOCK),
        now: nowFn,
      });
      const fxQuote = await fx.quote({
        fromAsset: 'EURC',
        toAsset: 'USDC',
        fromAmount: (parsed.data.sendAmountCents / 100).toFixed(2),
      });
      eurToUsdRate = Number.parseFloat(fxQuote.rate);
    }

    const quote = quoteEcuadorOfframp({
      sendAmountCents: parsed.data.sendAmountCents,
      sendCurrency: parsed.data.sendCurrency,
      corridor: parsed.data.corridor,
      eurToUsdRate,
      now: nowFn(),
    });
    quotes.set(quote.quoteId, quote);
    return c.json({ ok: true, quote }, 200);
  });

  app.post('/v1/customers/bank-accounts', async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = RegisterBankSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }
    const id = `ba_ec_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
    const record: EcuadorBankAccount = {
      id,
      customerId: parsed.data.customerId,
      bankId: parsed.data.bankId as EcuadorBankId,
      bankName: parsed.data.bankId === 'produbanco' ? 'Produbanco' : 'Banco Pichincha',
      accountType: parsed.data.accountType,
      accountNumber: parsed.data.accountNumber,
      holderName: parsed.data.holderName,
      cedulaOrRuc: parsed.data.cedulaOrRuc,
      city: parsed.data.city,
    };
    bankAccounts.set(id, record);
    return c.json({ ok: true, bankAccount: record }, 201);
  });

  app.post('/v1/kyc/didit/session', async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = StartKycSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }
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

  app.post('/v1/settle/offramp', async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = SettleOfframpSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }

    const quote = quotes.get(parsed.data.quoteId);
    if (!quote) {
      return c.json({ ok: false, error: 'Quote not found or expired' }, 404);
    }
    if (quote.expiresAt < nowFn().toISOString()) {
      return c.json({ ok: false, error: 'Quote expired' }, 409);
    }

    const bankAccount = bankAccounts.get(parsed.data.bankAccountId);
    if (!bankAccount || bankAccount.customerId !== parsed.data.customerId) {
      return c.json({ ok: false, error: 'Ecuador bank account not found for customer' }, 404);
    }

    const store = await resolveStore(c.env);
    const compliance = await store.getCustomerCompliance(parsed.data.customerId);
    if (!compliance || compliance.kycStatus !== 'approved') {
      return c.json(
        {
          ok: false,
          error: 'Didit KYC approval is required before bank settlement',
          kycStatus: compliance?.kycStatus ?? 'not_started',
        },
        403
      );
    }

    let complianceScreening: DiditTransactionScreeningResult | undefined;
    if (isTransactionMonitoringEnabled(c.env)) {
      const didit = resolveDiditClient(c.env);
      let screening: DiditTransactionScreeningResult;
      try {
        screening = await didit.screenTransaction({
          transactionId: parsed.data.idempotencyKey,
          customerId: parsed.data.customerId,
          direction: 'outbound',
          amount: Number((quote.sendAmountCents / 100).toFixed(2)),
          currency: quote.sendCurrency,
          category: 'finance',
          ...(compliance.fullName ? { subjectFullName: compliance.fullName } : {}),
          counterpartyName: bankAccount.holderName,
          chain: parsed.data.chain,
          txHash: parsed.data.walletTxHash,
        });
      } catch {
        return c.json(
          {
            ok: false,
            code: 'DIDIT_SCREENING_UNAVAILABLE',
            error: 'Compliance monitoring service is unavailable.',
          },
          503
        );
      }
      complianceScreening = screening;
      await store.upsertCustomerCompliance({
        customerId: parsed.data.customerId,
        lastTransactionId: screening.transactionId,
        lastTransactionStatus: screening.status,
        lastTransactionScore: screening.score,
        lastTransactionRules: screening.ruleRuns,
        updatedAt: screening.screenedAt,
      });
      if (screening.status === 'DECLINED') {
        return c.json(
          {
            ok: false,
            code: 'DIDIT_TRANSACTION_DECLINED',
            error: 'Settlement declined by compliance monitoring.',
            screening,
          },
          403
        );
      }
    }

    if (quote.requiresStableFx) {
      const fx = createStableFxClient({
        serviceBinding: c.env?.FX,
        mock: resolveBool(options.mockStableFx, c.env?.STABLEFX_MOCK),
        now: nowFn,
      });
      await fx.execute({
        quoteId: quote.quoteId,
        idempotencyKey: `${parsed.data.idempotencyKey}:fx`,
      });
    }

    const circle = createCircleMintProvider({
      apiUrl: c.env?.CIRCLE_MINT_API_URL ?? 'https://api-sandbox.circle.com',
      apiKey: c.env?.CIRCLE_MINT_API_KEY,
      walletId: c.env?.CIRCLE_MINT_WALLET_ID,
      mock: resolveBool(options.mockCircleMint, c.env?.CIRCLE_MINT_MOCK),
    });
    const redemption = await circle.redeemToUsdWire({
      amountCents: quote.receiveAmountCents,
      currency: 'USD',
      idempotencyKey: `${parsed.data.idempotencyKey}:redeem`,
    });

    const bank = createEcuadorBankAdapter({
      bankId: bankAccount.bankId,
      apiUrl:
        bankAccount.bankId === 'produbanco' ? c.env?.PRODUBANCO_API_URL : c.env?.PICHINCHA_API_URL,
      apiKey:
        bankAccount.bankId === 'produbanco' ? c.env?.PRODUBANCO_API_KEY : c.env?.PICHINCHA_API_KEY,
      mock: resolveBool(options.mockBank, c.env?.BANK_MOCK),
    });

    const settlementId = `stl_ec_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
    const release = await bank.releaseUsd({
      releaseId: settlementId,
      bankId: bankAccount.bankId,
      amountCents: quote.receiveAmountCents,
      recipientName: bankAccount.holderName,
      recipientCedulaOrRuc: bankAccount.cedulaOrRuc,
      recipientAccountNumber: bankAccount.accountNumber,
      reference: `PASILLO-${settlementId.slice(-8).toUpperCase()}`,
    });

    const nowIso = nowFn().toISOString();
    const state: OfframpSettlementState =
      release.status === 'completed'
        ? {
            status: 'paid',
            quoteId: quote.quoteId,
            bankId: bankAccount.bankId,
            bankReference: release.bankReference,
            settledAt: nowIso,
          }
        : release.status === 'failed'
          ? {
              status: 'failed',
              quoteId: quote.quoteId,
              reason: 'bank_release_rejected',
              refundable: true,
            }
          : {
              status: 'bank_payout_pending',
              quoteId: quote.quoteId,
              bankId: bankAccount.bankId,
              bankReference: release.bankReference,
            };

    const record: SettlementRecord = {
      settlementId,
      customerId: parsed.data.customerId,
      quote,
      bankAccount,
      state,
      updatedAt: nowIso,
    };
    settlements.set(settlementId, record);

    return c.json(
      {
        ok: true,
        settlement: record,
        chain: parsed.data.chain as SettlementChain,
        walletTxHash: parsed.data.walletTxHash,
        circlePayoutId: redemption.payoutId,
        ...(complianceScreening ? { complianceScreening } : {}),
      },
      201
    );
  });

  app.get('/v1/settle/:id', (c) => {
    const record = settlements.get(c.req.param('id'));
    if (!record) {
      return c.json({ ok: false, error: 'Settlement not found' }, 404);
    }
    return c.json({ ok: true, settlement: record }, 200);
  });

  return app;
}
