import {
  createStableFxClient,
  MOTORA_FX_SIGNATURE_HEADER,
  STABLEFX_SUPPORTED_ASSETS,
  type StableFxAsset,
  type StableFxChainId,
  type StableFxServiceBinding,
  verifyMotoraFxSignature,
} from '@stellar-whatsapp/stablefx-client';
import { Hono } from 'hono';
import { z } from 'zod';

export interface FxWorkerEnv {
  readonly ENVIRONMENT?: string;
  readonly STABLEFX_ENVIRONMENT?: string;
  readonly STABLEFX_CHAIN_ID?: string;
  readonly STABLEFX_BASE_URL?: string;
  readonly STABLEFX_API_KEY?: string;
  readonly STABLEFX_HMAC_SECRET?: string;
  readonly STABLEFX_MOCK?: string;
  readonly MOTORA_FX?: StableFxServiceBinding;
}

const AssetEnum = z.enum(STABLEFX_SUPPORTED_ASSETS);

const QuoteBodySchema = z.object({
  fromAsset: AssetEnum,
  toAsset: AssetEnum,
  fromAmount: z.string().regex(/^\d+(?:\.\d{1,6})?$/),
  chainId: z.union([z.literal(5042002), z.literal(5042)]).optional(),
  tenor: z.enum(['instant', 'hourly', 'daily']).default('instant'),
  spreadBps: z.number().int().min(0).max(500).optional(),
});

const ExecuteBodySchema = z.object({
  quoteId: z.string().min(1).max(120),
  idempotencyKey: z.string().min(1).max(128),
  recipientAddress: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/)
    .optional(),
});

export interface CreateFxAppOptions {
  readonly hmacSecret?: string;
  readonly mock?: boolean;
  readonly chainId?: StableFxChainId;
  readonly now?: () => Date;
}

export function createFxApp(options: CreateFxAppOptions = {}) {
  const app = new Hono<{ Bindings: FxWorkerEnv }>();
  const nowFn = options.now ?? (() => new Date());

  function resolveChainId(env: FxWorkerEnv | undefined): StableFxChainId {
    if (options.chainId) return options.chainId;
    return env?.STABLEFX_CHAIN_ID === '5042' ? 5042 : 5042002;
  }

  function resolveMock(env: FxWorkerEnv | undefined): boolean {
    if (options.mock !== undefined) return options.mock;
    return env?.STABLEFX_MOCK !== 'false';
  }

  async function enforceOptionalHmac(
    env: FxWorkerEnv | undefined,
    method: string,
    path: string,
    rawBody: string,
    header: string | undefined
  ): Promise<boolean> {
    const secret = options.hmacSecret ?? env?.STABLEFX_HMAC_SECRET;
    if (!secret) return true;
    return verifyMotoraFxSignature({
      secret,
      header: header ?? null,
      method,
      path,
      body: rawBody,
      nowSeconds: Math.floor(nowFn().getTime() / 1000),
    });
  }

  app.get('/health', (c) => {
    const chainId = resolveChainId(c.env);
    return c.json({
      ok: true,
      service: 'stellar-whatsapp-fx',
      chainId,
      network: chainId === 5042 ? 'arc-mainnet' : 'arc-testnet',
      supportedAssets: STABLEFX_SUPPORTED_ASSETS,
      mock: resolveMock(c.env),
    });
  });

  app.post('/v1/fx/quote', async (c) => {
    const rawBody = await c.req.text();
    const okHmac = await enforceOptionalHmac(
      c.env,
      'POST',
      '/v1/fx/quote',
      rawBody,
      c.req.header(MOTORA_FX_SIGNATURE_HEADER)
    );
    if (!okHmac) {
      return c.json({ ok: false, error: 'Invalid or expired HMAC signature' }, 401);
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawBody);
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON body' }, 400);
    }

    const parsed = QuoteBodySchema.safeParse(parsedJson);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }

    if (parsed.data.fromAsset === parsed.data.toAsset) {
      return c.json({ ok: false, error: 'fromAsset and toAsset must differ' }, 400);
    }

    if (c.env?.MOTORA_FX && !resolveMock(c.env)) {
      return c.env.MOTORA_FX.fetch(
        new Request('https://motora-fx.internal/v1/fx/quote', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: rawBody,
        })
      );
    }

    const client = createStableFxClient({
      baseUrl: c.env?.STABLEFX_BASE_URL,
      apiKey: c.env?.STABLEFX_API_KEY,
      defaultChainId: resolveChainId(c.env),
      mock: resolveMock(c.env),
      now: nowFn,
    });

    const quote = await client.quote({
      fromAsset: parsed.data.fromAsset as StableFxAsset,
      toAsset: parsed.data.toAsset as StableFxAsset,
      fromAmount: parsed.data.fromAmount,
      chainId: parsed.data.chainId,
      tenor: parsed.data.tenor,
      spreadBps: parsed.data.spreadBps,
    });
    return c.json({ ok: true, quote }, 200);
  });

  app.post('/v1/fx/execute', async (c) => {
    const rawBody = await c.req.text();
    const okHmac = await enforceOptionalHmac(
      c.env,
      'POST',
      '/v1/fx/execute',
      rawBody,
      c.req.header(MOTORA_FX_SIGNATURE_HEADER)
    );
    if (!okHmac) {
      return c.json({ ok: false, error: 'Invalid or expired HMAC signature' }, 401);
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawBody);
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON body' }, 400);
    }

    const parsed = ExecuteBodySchema.safeParse(parsedJson);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }

    const client = createStableFxClient({
      baseUrl: c.env?.STABLEFX_BASE_URL,
      apiKey: c.env?.STABLEFX_API_KEY,
      defaultChainId: resolveChainId(c.env),
      mock: resolveMock(c.env),
      now: nowFn,
    });

    const trade = await client.execute({
      quoteId: parsed.data.quoteId,
      idempotencyKey: parsed.data.idempotencyKey,
      recipientAddress: parsed.data.recipientAddress as `0x${string}` | undefined,
    });
    return c.json({ ok: true, trade }, 200);
  });

  return app;
}
