import {
  type ArcChainId,
  type ArcFxChainRegistry,
  type ArcFxRegistryOverlay,
  ConversionError,
  type ConversionErrorCode,
  type ConversionStateStore,
  createArcDexProvider,
  createCrossChainConversionOrchestrator,
  createFxProviderRouter,
  createInMemoryConversionStore,
  createSimulatedCctpBridgeAdapter,
  createSimulatedRfqProvider,
  createStableFxClient,
  createStableFxProvider,
  type CrossChainBridgeAdapter,
  type CrossChainConversionOrchestrator,
  discoverFxRegistry,
  type EvmAddress,
  type FxProviderErrorCode,
  type FxProviderId,
  type FxProviderRouter,
  MOTORA_FX_SIGNATURE_HEADER,
  parseArcChainId,
  type StableFxChainId,
  type StableFxServiceBinding,
  validateArcContractAddress,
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
  readonly STABLEFX_INSTITUTIONAL_KYB_APPROVED?: string;
  readonly STABLEFX_ALLOW_PRINCIPAL_FLOW?: string;
  readonly ARC_FX_PAIRS_URL?: string;
  readonly ARC_DEX_API_URL?: string;
  readonly ARC_DEX_API_KEY?: string;
  readonly MOTORA_FX?: StableFxServiceBinding;
}

const ProviderSelectionSchema = z.enum(['auto', 'stablefx', 'arc-dex', 'simulated-rfq']);
const WalletModeSchema = z.enum(['customer_owned', 'institutional_principal']);
const ChainIdSchema = z.union([z.literal(5042002), z.literal(5042)]);
const DecimalAmountSchema = z.string().regex(/^\d+(?:\.\d{1,18})?$/);

const QuoteBodySchema = z.object({
  fromAsset: z.string().trim().min(2).max(16),
  toAsset: z.string().trim().min(2).max(16),
  fromAmount: DecimalAmountSchema,
  chainId: ChainIdSchema.optional(),
  tenor: z.enum(['instant', 'hourly', 'daily']).default('instant'),
  spreadBps: z.number().int().min(0).max(500).optional(),
  maxSlippageBps: z.number().int().min(0).max(1000).default(50),
  bridgeFeeUsd: z.number().min(0).max(1000).optional(),
  provider: ProviderSelectionSchema.default('auto'),
  walletMode: WalletModeSchema.default('customer_owned'),
  institutionalPrincipalAuthorized: z.boolean().optional(),
});

const ExecuteBodySchema = z.object({
  quoteId: z.string().min(1).max(120),
  idempotencyKey: z.string().min(1).max(128),
  recipientAddress: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/)
    .optional(),
  provider: ProviderSelectionSchema.optional(),
  minReceiveAmount: DecimalAmountSchema.optional(),
  walletMode: WalletModeSchema.default('customer_owned'),
  institutionalPrincipalAuthorized: z.boolean().optional(),
});

const CreateConversionBodySchema = z.object({
  direction: z.enum(['stellar_to_arc_fx', 'arc_fx_to_stellar']),
  fromAsset: z.string().trim().min(2).max(16),
  toAsset: z.string().trim().min(2).max(16),
  fromAmount: DecimalAmountSchema,
  idempotencyKey: z.string().min(1).max(128),
  stellarWalletAddress: z.string().trim().min(1).max(128),
  arcWalletAddress: z.string().trim().min(1).max(64),
  chainId: ChainIdSchema.optional(),
  provider: ProviderSelectionSchema.default('auto'),
  maxSlippageBps: z.number().int().min(0).max(1000).default(50),
  bridgeFeeUsd: z.number().min(0).max(1000).optional(),
  spreadBps: z.number().int().min(0).max(500).optional(),
  walletMode: WalletModeSchema.default('customer_owned'),
  institutionalPrincipalAuthorized: z.boolean().optional(),
  authorizationRef: z.string().min(1).max(128).optional(),
});

const AdvanceConversionBodySchema = z.object({
  action: z
    .enum(['advance', 'authorize', 'run_to_completion', 'retry_fx', 'unwind_to_source'])
    .default('advance'),
  authorizationRef: z.string().min(1).max(128).optional(),
  maxSlippageBps: z.number().int().min(0).max(1000).optional(),
  provider: ProviderSelectionSchema.optional(),
});

export interface CreateFxAppOptions {
  readonly hmacSecret?: string;
  readonly mock?: boolean;
  readonly chainId?: StableFxChainId;
  readonly now?: () => Date;
  readonly upstreamPairsUrl?: string;
  readonly registryOverlay?: ArcFxRegistryOverlay;
  readonly dexApiUrl?: string;
  readonly dexApiKey?: string;
  readonly institutionalKybApproved?: boolean;
  readonly allowInstitutionalPrincipalFlow?: boolean;
  readonly defaultProviderPreference?: readonly FxProviderId[];
  readonly executionSlippageBps?: number;
  readonly fetchImpl?: typeof fetch;
  readonly conversionStore?: ConversionStateStore;
  readonly bridgeAdapter?: CrossChainBridgeAdapter;
}

function mapProviderErrorStatus(code: FxProviderErrorCode): 400 | 403 | 404 | 409 | 422 | 503 {
  switch (code) {
    case 'UNSUPPORTED_PAIR':
    case 'INVALID_AMOUNT':
      return 400;
    case 'KYB_REQUIRED':
    case 'BONDED_MODE_DENIED':
      return 403;
    case 'QUOTE_NOT_FOUND':
      return 404;
    case 'QUOTE_EXPIRED':
      return 409;
    case 'SLIPPAGE_EXCEEDED':
      return 422;
    case 'PROVIDER_UNAVAILABLE':
    case 'UPSTREAM_ERROR':
      return 503;
  }
}

function mapConversionErrorStatus(code: ConversionErrorCode): 400 | 404 | 409 | 422 | 502 {
  switch (code) {
    case 'CONVERSION_NOT_FOUND':
      return 404;
    case 'CONVERSION_IDEMPOTENCY_CONFLICT':
    case 'CONVERSION_QUOTE_EXPIRED':
    case 'CONVERSION_INVALID_TRANSITION':
    case 'CONVERSION_NOT_RECOVERABLE':
      return 409;
    case 'CONVERSION_SLIPPAGE_EXCEEDED':
      return 422;
    case 'CONVERSION_INVALID_REQUEST':
    case 'CONVERSION_SYNTHETIC_ASSET_FORBIDDEN':
    case 'CONVERSION_UNSUPPORTED_PAIR':
      return 400;
    case 'CONVERSION_PROVIDER_FAILED':
    case 'CONVERSION_BRIDGE_FAILED':
      return 502;
  }
}

function resolveBoolFlag(override: boolean | undefined, envValue: string | undefined): boolean {
  if (override !== undefined) return override;
  return envValue === 'true';
}

export function createFxApp(options: CreateFxAppOptions = {}) {
  const app = new Hono<{ Bindings: FxWorkerEnv }>();
  const nowFn = options.now ?? (() => new Date());
  const conversionStore = options.conversionStore ?? createInMemoryConversionStore();
  const bridgeAdapter = options.bridgeAdapter ?? createSimulatedCctpBridgeAdapter();
  const registryCache = new Map<string, ArcFxChainRegistry>();
  const runtimeCache = new Map<
    string,
    { readonly router: FxProviderRouter; readonly orchestrator: CrossChainConversionOrchestrator }
  >();

  function resolveChainId(env: FxWorkerEnv | undefined): StableFxChainId {
    if (options.chainId) return options.chainId;
    return env?.STABLEFX_CHAIN_ID === '5042' ? 5042 : 5042002;
  }

  function resolveMock(env: FxWorkerEnv | undefined): boolean {
    if (options.mock !== undefined) return options.mock;
    return env?.STABLEFX_MOCK !== 'false';
  }

  async function resolveRegistry(
    env: FxWorkerEnv | undefined,
    chainId: ArcChainId
  ): Promise<ArcFxChainRegistry> {
    const upstreamPairsUrl = options.upstreamPairsUrl ?? env?.ARC_FX_PAIRS_URL;
    const cacheKey = `${chainId}:${upstreamPairsUrl ?? 'canonical'}`;
    const cached = registryCache.get(cacheKey);
    if (cached) return cached;

    const discovered = await discoverFxRegistry({
      chainId,
      upstreamPairsUrl,
      overlay: options.registryOverlay,
      fetchImpl: options.fetchImpl,
      now: nowFn,
    });
    registryCache.set(cacheKey, discovered);
    return discovered;
  }

  async function resolveEngine(env: FxWorkerEnv | undefined): Promise<{
    readonly router: FxProviderRouter;
    readonly orchestrator: CrossChainConversionOrchestrator;
  }> {
    const defaultChainId = resolveChainId(env);
    const mock = resolveMock(env);
    const dexApiUrl = options.dexApiUrl ?? env?.ARC_DEX_API_URL;
    const dexApiKey = options.dexApiKey ?? env?.ARC_DEX_API_KEY;
    const kybApproved = resolveBoolFlag(
      options.institutionalKybApproved,
      env?.STABLEFX_INSTITUTIONAL_KYB_APPROVED
    );
    const allowPrincipal = resolveBoolFlag(
      options.allowInstitutionalPrincipalFlow,
      env?.STABLEFX_ALLOW_PRINCIPAL_FLOW
    );
    const upstreamPairsUrl = options.upstreamPairsUrl ?? env?.ARC_FX_PAIRS_URL;
    const fingerprint = JSON.stringify({
      defaultChainId,
      mock,
      dexApiUrl: dexApiUrl ?? '',
      baseUrl: env?.STABLEFX_BASE_URL ?? '',
      kybApproved,
      allowPrincipal,
      upstreamPairsUrl: upstreamPairsUrl ?? '',
      hasBinding: Boolean(env?.MOTORA_FX),
    });

    const cached = runtimeCache.get(fingerprint);
    if (cached) return cached;

    const [testnetRegistry, mainnetRegistry] = await Promise.all([
      resolveRegistry(env, 5042002),
      resolveRegistry(env, 5042),
    ]);
    const registries: Record<ArcChainId, ArcFxChainRegistry> = {
      5042002: testnetRegistry,
      5042: mainnetRegistry,
    };

    const stableFxClient = createStableFxClient({
      baseUrl: env?.STABLEFX_BASE_URL,
      apiKey: env?.STABLEFX_API_KEY,
      serviceBinding: env?.MOTORA_FX,
      fetchImpl: options.fetchImpl,
      defaultChainId,
      mock,
      now: nowFn,
    });

    const providers = [
      createArcDexProvider({
        dexApiUrl,
        apiKey: dexApiKey,
        fetchImpl: options.fetchImpl,
        registries,
        defaultChainId,
        now: nowFn,
      }),
      createStableFxProvider({
        client: stableFxClient,
        registries,
        defaultChainId,
        institutionalKybApproved: kybApproved,
        allowInstitutionalPrincipalFlow: allowPrincipal,
        now: nowFn,
      }),
      createSimulatedRfqProvider({
        registries,
        defaultChainId,
        executionSlippageBps: options.executionSlippageBps,
        now: nowFn,
      }),
    ];

    const defaultPreference: readonly FxProviderId[] =
      options.defaultProviderPreference ??
      (mock ? ['arc-dex', 'stablefx', 'simulated-rfq'] : ['arc-dex', 'stablefx']);

    const router = createFxProviderRouter({
      providers,
      defaultPreference,
      registries,
      defaultChainId,
      now: nowFn,
    });
    const orchestrator = createCrossChainConversionOrchestrator({
      fxRouter: router,
      store: conversionStore,
      bridgeAdapter,
      registries,
      defaultChainId,
      now: nowFn,
    });

    const bundle = { router, orchestrator };
    runtimeCache.set(fingerprint, bundle);
    return bundle;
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

  app.get('/health', async (c) => {
    const chainId = resolveChainId(c.env);
    const registry = await resolveRegistry(c.env, chainId);
    return c.json({
      ok: true,
      service: 'stellar-whatsapp-fx',
      chainId,
      network: chainId === 5042 ? 'arc-mainnet' : 'arc-testnet',
      supportedAssets: registry.assetList.map((asset) => asset.symbol),
      pairCount: registry.pairs.length,
      providers: ['arc-dex', 'stablefx', 'simulated-rfq'],
      mock: resolveMock(c.env),
    });
  });

  app.get('/v1/fx/pairs', async (c) => {
    const chainIdQuery = c.req.query('chainId');
    let chainId: ArcChainId = resolveChainId(c.env);
    if (chainIdQuery !== undefined) {
      const parsed = parseArcChainId(chainIdQuery);
      if (!parsed) {
        return c.json(
          { ok: false, error: 'Unsupported chainId query parameter. Expected 5042002 or 5042.' },
          400
        );
      }
      chainId = parsed;
    }

    const registry = await resolveRegistry(c.env, chainId);
    return c.json(
      {
        ok: true,
        chainId: registry.chainId,
        network: registry.network,
        fxEscrow: registry.fxEscrow,
        permit2: registry.permit2,
        source: registry.source,
        upstreamStatus: registry.upstreamStatus,
        discoveredAt: registry.discoveredAt,
        assets: registry.assetList,
        pairs: registry.pairs,
        rejectedEntries: registry.rejectedEntries,
      },
      200
    );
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

    const fromAsset = parsed.data.fromAsset.toUpperCase();
    const toAsset = parsed.data.toAsset.toUpperCase();
    if (fromAsset === toAsset) {
      return c.json({ ok: false, error: 'fromAsset and toAsset must differ' }, 400);
    }

    const { router } = await resolveEngine(c.env);
    const chainId = parsed.data.chainId ?? resolveChainId(c.env);
    const outcome = await router.quote({
      fromAsset,
      toAsset,
      fromAmount: parsed.data.fromAmount,
      chainId,
      tenor: parsed.data.tenor,
      spreadBps: parsed.data.spreadBps,
      maxSlippageBps: parsed.data.maxSlippageBps,
      bridgeFeeUsd: parsed.data.bridgeFeeUsd,
      provider: parsed.data.provider,
      walletMode: parsed.data.walletMode,
      institutionalPrincipalAuthorized: parsed.data.institutionalPrincipalAuthorized,
    });

    if (!outcome.ok) {
      return c.json(
        {
          ok: false,
          code: outcome.code,
          providerId: outcome.providerId,
          providerUnavailable: outcome.providerUnavailable,
          error: outcome.message,
          attempts: outcome.attempts,
        },
        mapProviderErrorStatus(outcome.code)
      );
    }

    return c.json(
      {
        ok: true,
        providerId: outcome.quote.providerId,
        executionMode: outcome.quote.executionMode,
        minReceiveAmount: outcome.quote.minReceiveAmount,
        simulated: outcome.quote.simulated,
        quote: outcome.quote,
        attempts: outcome.attempts,
      },
      200
    );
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

    let recipientAddress: EvmAddress | undefined;
    if (parsed.data.recipientAddress !== undefined) {
      const validRecipient = validateArcContractAddress(parsed.data.recipientAddress);
      if (!validRecipient.ok) {
        return c.json({ ok: false, code: validRecipient.code, error: validRecipient.reason }, 400);
      }
      recipientAddress = validRecipient.address;
    }

    const { router } = await resolveEngine(c.env);
    const outcome = await router.execute({
      quoteId: parsed.data.quoteId,
      idempotencyKey: parsed.data.idempotencyKey,
      recipientAddress,
      provider: parsed.data.provider,
      minReceiveAmount: parsed.data.minReceiveAmount,
      walletMode: parsed.data.walletMode,
      institutionalPrincipalAuthorized: parsed.data.institutionalPrincipalAuthorized,
    });

    if (!outcome.ok) {
      return c.json(
        {
          ok: false,
          code: outcome.code,
          providerId: outcome.providerId,
          providerUnavailable: outcome.providerUnavailable,
          error: outcome.message,
        },
        mapProviderErrorStatus(outcome.code)
      );
    }

    return c.json(
      {
        ok: true,
        providerId: outcome.trade.providerId,
        executionMode: outcome.trade.executionMode,
        minReceiveAmount: outcome.trade.minReceiveAmount,
        simulated: outcome.trade.simulated,
        trade: outcome.trade,
      },
      200
    );
  });

  app.post('/v1/fx/conversions', async (c) => {
    const rawBody = await c.req.text();
    const okHmac = await enforceOptionalHmac(
      c.env,
      'POST',
      '/v1/fx/conversions',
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

    const parsed = CreateConversionBodySchema.safeParse(parsedJson);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }

    const { orchestrator } = await resolveEngine(c.env);
    try {
      const result = await orchestrator.createConversion({
        ...parsed.data,
        chainId: parsed.data.chainId ?? resolveChainId(c.env),
      });
      return c.json(
        {
          ok: true,
          idempotentReplay: result.idempotentReplay,
          conversion: result.conversion,
        },
        result.idempotentReplay ? 200 : 201
      );
    } catch (err) {
      if (err instanceof ConversionError) {
        return c.json(
          { ok: false, code: err.code, conversionId: err.conversionId, error: err.message },
          mapConversionErrorStatus(err.code)
        );
      }
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
    }
  });

  app.get('/v1/fx/conversions/:conversionId', async (c) => {
    const conversionId = c.req.param('conversionId');
    const { orchestrator } = await resolveEngine(c.env);
    const conversion = await orchestrator.getConversion(conversionId);
    if (!conversion) {
      return c.json(
        {
          ok: false,
          code: 'CONVERSION_NOT_FOUND',
          error: `Conversion "${conversionId}" not found.`,
        },
        404
      );
    }
    return c.json({ ok: true, conversion }, 200);
  });

  app.post('/v1/fx/conversions/:conversionId/advance', async (c) => {
    const conversionId = c.req.param('conversionId');
    const path = `/v1/fx/conversions/${conversionId}/advance`;
    const rawBody = await c.req.text();
    const okHmac = await enforceOptionalHmac(
      c.env,
      'POST',
      path,
      rawBody,
      c.req.header(MOTORA_FX_SIGNATURE_HEADER)
    );
    if (!okHmac) {
      return c.json({ ok: false, error: 'Invalid or expired HMAC signature' }, 401);
    }

    let parsedJson: unknown = {};
    if (rawBody.trim().length > 0) {
      try {
        parsedJson = JSON.parse(rawBody);
      } catch {
        return c.json({ ok: false, error: 'Invalid JSON body' }, 400);
      }
    }

    const parsed = AdvanceConversionBodySchema.safeParse(parsedJson);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }

    const { orchestrator } = await resolveEngine(c.env);
    try {
      let conversion;
      switch (parsed.data.action) {
        case 'authorize':
          conversion = await orchestrator.authorizeConversion({
            conversionId,
            authorizationRef: parsed.data.authorizationRef ?? '',
          });
          break;
        case 'retry_fx':
        case 'unwind_to_source':
          conversion = await orchestrator.recoverConversion({
            conversionId,
            action: parsed.data.action,
            maxSlippageBps: parsed.data.maxSlippageBps,
            provider: parsed.data.provider,
          });
          break;
        case 'run_to_completion':
          conversion = await orchestrator.advanceConversion({
            conversionId,
            authorizationRef: parsed.data.authorizationRef,
            runToCompletion: true,
          });
          break;
        case 'advance':
          conversion = await orchestrator.advanceConversion({
            conversionId,
            authorizationRef: parsed.data.authorizationRef,
            runToCompletion: false,
          });
          break;
      }
      return c.json({ ok: true, conversion }, 200);
    } catch (err) {
      if (err instanceof ConversionError) {
        const latest = await orchestrator.getConversion(conversionId);
        return c.json(
          {
            ok: false,
            code: err.code,
            conversionId: err.conversionId ?? conversionId,
            error: err.message,
            conversion: latest,
          },
          mapConversionErrorStatus(err.code)
        );
      }
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
    }
  });

  return app;
}
