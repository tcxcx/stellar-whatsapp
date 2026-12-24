import { createDiditKycClient, type DiditKycStatus } from '@stellar-whatsapp/didit';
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
import { Hono } from 'hono';
import { z } from 'zod';

export interface RampWorkerEnv {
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

export interface CreateRampAppOptions {
  readonly mockCircleMint?: boolean;
  readonly mockBank?: boolean;
  readonly mockDidit?: boolean;
  readonly mockStableFx?: boolean;
  readonly diditWebhookSecret?: string;
  readonly now?: () => Date;
}

function resolveBool(override: boolean | undefined, envValue: string | undefined): boolean {
  if (override !== undefined) return override;
  return envValue !== 'false';
}

export function createRampApp(options: CreateRampAppOptions = {}) {
  const app = new Hono<{ Bindings: RampWorkerEnv }>();
  const nowFn = options.now ?? (() => new Date());

  const quotes = new Map<string, RampQuote>();
  const bankAccounts = new Map<string, EcuadorBankAccount>();
  const kycByCustomer = new Map<string, { sessionId: string; status: DiditKycStatus }>();
  const settlements = new Map<string, SettlementRecord>();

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
    });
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
    const didit = createDiditKycClient({
      apiKey: c.env?.DIDIT_API_KEY,
      workflowId: c.env?.DIDIT_WORKFLOW_ID,
      webhookSecret: options.diditWebhookSecret ?? c.env?.DIDIT_WEBHOOK_SECRET,
      mock: resolveBool(options.mockDidit, c.env?.DIDIT_MOCK),
    });
    const session = await didit.createSession({
      customerId: parsed.data.customerId,
      callbackUrl: parsed.data.callbackUrl,
    });
    kycByCustomer.set(parsed.data.customerId, {
      sessionId: session.sessionId,
      status: session.status,
    });
    return c.json({ ok: true, session }, 201);
  });

  app.post('/v1/kyc/didit/webhook', async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body) {
      return c.json({ ok: false, error: 'Invalid JSON body' }, 400);
    }
    const didit = createDiditKycClient({
      webhookSecret: options.diditWebhookSecret ?? c.env?.DIDIT_WEBHOOK_SECRET,
      mock: resolveBool(options.mockDidit, c.env?.DIDIT_MOCK),
    });
    const verified = await didit.verifyWebhook({
      body,
      signature: c.req.header('x-signature-v2') ?? c.req.header('x-signature') ?? null,
      timestamp: c.req.header('x-timestamp') ?? null,
      nowSeconds: Math.floor(nowFn().getTime() / 1000),
    });
    if (!verified.ok) {
      return c.json({ ok: false, error: verified.reason }, 401);
    }
    const customerId = verified.summary.vendorData.replace(/^pasillo:/, '');
    if (customerId) {
      kycByCustomer.set(customerId, {
        sessionId: verified.summary.sessionId,
        status: verified.summary.status,
      });
    }
    return c.json({ ok: true, summary: verified.summary }, 200);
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

    const kyc = kycByCustomer.get(parsed.data.customerId);
    if (!kyc || kyc.status !== 'approved') {
      return c.json(
        {
          ok: false,
          error: 'Didit KYC approval is required before bank settlement',
          kycStatus: kyc?.status ?? 'not_started',
        },
        403
      );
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
