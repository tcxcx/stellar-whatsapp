import {
  createD1HarnessStore,
  type D1DatabaseLike,
  ensureD1Schema,
  type HarnessStore,
} from '@stellar-whatsapp/db';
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
  createLiFiFxProvider,
  createLiveCctpBridgeAdapter,
  createPersistentConversionStore,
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
  type LiFiFxProviderConfig,
  MOTORA_FX_SIGNATURE_HEADER,
  parseArcChainId,
  type StableFxChainId,
  type StableFxServiceBinding,
  validateArcContractAddress,
  verifyMotoraFxSignature,
} from '@stellar-whatsapp/stablefx-client';
import { submitArcReceiveMessage } from '@stellar-whatsapp/wallet-evm';
import {
  getStellarNetworkContracts,
  type NativeStellarPathQuote,
  quoteNativeStellarPath,
  type StellarNetwork,
  type StellarPathAsset,
} from '@stellar-whatsapp/wallet-stellar';
import { Hono } from 'hono';
import { z } from 'zod';

export interface FxWorkerEnv {
  readonly DB?: D1DatabaseLike;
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
  readonly LIFI_API_URL?: string;
  readonly LIFI_API_KEY?: string;
  readonly LIFI_ENABLED?: string;
  readonly ARC_RPC_URL?: string;
  readonly ARC_SPONSOR_PRIVATE_KEY?: string;
  readonly CCTP_LIVE?: string;
  readonly IRIS_API_BASE_URL?: string;
  readonly STELLAR_NETWORK?: string;
  readonly STELLAR_HORIZON_URL?: string;
  readonly MOTORA_FX?: StableFxServiceBinding;
}

const ProviderSelectionSchema = z.enum(['auto', 'lifi', 'stablefx', 'arc-dex', 'simulated-rfq']);
const WalletModeSchema = z.enum(['customer_owned', 'institutional_principal']);
const ChainIdSchema = z.union([z.literal(5042002), z.literal(5042)]);
const DecimalAmountSchema = z.string().regex(/^\d+(?:\.\d{1,18})?$/);
const StellarPathAssetSchema = z.enum(['USDC', 'XLM', 'EURC']);
const StellarNetworkSchema = z.enum(['stellar-testnet', 'stellar-mainnet']);
const StellarAmountSchema = z
  .string()
  .trim()
  .regex(/^\d+(?:\.\d{1,7})?$/)
  .refine((value) => Number.isFinite(Number(value)) && Number(value) > 0, {
    message: 'sourceAmount must be greater than zero',
  });

const StellarPathQuoteBodySchema = z.object({
  sourceAsset: StellarPathAssetSchema,
  destinationAsset: StellarPathAssetSchema,
  sourceAmount: StellarAmountSchema,
  network: StellarNetworkSchema.optional(),
});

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
  preferStellarNative: z.boolean().default(false),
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
  sourceBurnTxHash: z.string().min(16).max(128).optional(),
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
  readonly lifiApiUrl?: string;
  readonly lifiApiKey?: string;
  readonly lifiEnabled?: boolean;
  readonly lifiIntegrator?: string;
  readonly lifiSubmitTransaction?: LiFiFxProviderConfig['submitTransaction'];
  readonly institutionalKybApproved?: boolean;
  readonly allowInstitutionalPrincipalFlow?: boolean;
  readonly defaultProviderPreference?: readonly FxProviderId[];
  readonly executionSlippageBps?: number;
  readonly fetchImpl?: typeof fetch;
  readonly conversionStore?: ConversionStateStore;
  readonly store?: HarnessStore;
  readonly bridgeAdapter?: CrossChainBridgeAdapter;
  readonly liveCctp?: boolean;
  readonly arcSponsorPrivateKey?: `0x${string}`;
  readonly arcRpcUrl?: string;
  readonly stellarNetwork?: StellarNetwork;
  readonly stellarHorizonUrl?: string;
}

function isStellarPathAsset(asset: string): asset is StellarPathAsset {
  return asset === 'USDC' || asset === 'XLM' || asset === 'EURC';
}

const ARC_SPONSOR_PRIVATE_KEY_RE = /^0x[0-9a-fA-F]{64}$/;
const ZERO_PRIVATE_KEY = `0x${'00'.repeat(32)}`;

function parseArcSponsorPrivateKey(raw: string | undefined): `0x${string}` | undefined {
  const trimmed = raw?.trim();
  if (
    !trimmed ||
    !ARC_SPONSOR_PRIVATE_KEY_RE.test(trimmed) ||
    trimmed.toLowerCase() === ZERO_PRIVATE_KEY
  ) {
    return undefined;
  }
  return `0x${trimmed.slice(2)}`;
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
  const optionsPersistentStore = options.store
    ? createPersistentConversionStore(options.store)
    : undefined;
  const fallbackConversionStore = createInMemoryConversionStore();
  const d1ConversionStoreCache = new WeakMap<D1DatabaseLike, Promise<ConversionStateStore>>();
  const d1IdMap = new WeakMap<D1DatabaseLike, number>();
  const sponsorKeyIdMap = new Map<string, number>();
  const lifiKeyIdMap = new Map<string, number>();
  let nextD1Id = 1;
  let nextSponsorKeyId = 1;
  let nextLiFiKeyId = 1;
  const defaultSimulatedBridgeAdapter = createSimulatedCctpBridgeAdapter();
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
    return env?.STABLEFX_MOCK === 'true';
  }

  function resolveLiveCctp(env: FxWorkerEnv | undefined): boolean {
    return resolveBoolFlag(options.liveCctp, env?.CCTP_LIVE);
  }

  function resolveIrisApiBaseUrl(env: FxWorkerEnv | undefined, chainId: ArcChainId): string {
    const configured = env?.IRIS_API_BASE_URL?.trim();
    if (configured) return configured;
    return chainId === 5042 ? 'https://iris-api.circle.com' : 'https://iris-api-sandbox.circle.com';
  }

  function resolveStellarNetwork(
    env: FxWorkerEnv | undefined,
    chainId: ArcChainId,
    explicitNetwork?: StellarNetwork
  ): StellarNetwork {
    if (explicitNetwork) return explicitNetwork;
    if (options.stellarNetwork) return options.stellarNetwork;
    const configured = env?.STELLAR_NETWORK?.trim();
    if (configured === 'stellar-mainnet' || configured === 'stellar-testnet') {
      return configured;
    }
    return chainId === 5042 ? 'stellar-mainnet' : 'stellar-testnet';
  }

  function resolveStellarHorizonUrl(env: FxWorkerEnv | undefined, network: StellarNetwork): string {
    const configured = options.stellarHorizonUrl?.trim() || env?.STELLAR_HORIZON_URL?.trim();
    if (configured) return configured;
    return getStellarNetworkContracts(network).horizonUrl;
  }

  async function probeNativeStellarPath(
    env: FxWorkerEnv | undefined,
    input: {
      readonly network: StellarNetwork;
      readonly sourceAsset: StellarPathAsset;
      readonly destinationAsset: StellarPathAsset;
      readonly sourceAmount: string;
    }
  ): Promise<NativeStellarPathQuote> {
    return quoteNativeStellarPath({
      network: input.network,
      sourceAsset: input.sourceAsset,
      destinationAsset: input.destinationAsset,
      sourceAmount: input.sourceAmount,
      horizonUrl: resolveStellarHorizonUrl(env, input.network),
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    });
  }

  function getDbId(dbBinding: D1DatabaseLike | undefined): number {
    if (!dbBinding) return 0;
    const existing = d1IdMap.get(dbBinding);
    if (existing !== undefined) return existing;
    const assigned = nextD1Id;
    nextD1Id += 1;
    d1IdMap.set(dbBinding, assigned);
    return assigned;
  }

  function getSponsorKeyId(key: `0x${string}` | undefined): number {
    if (!key) return 0;
    const existing = sponsorKeyIdMap.get(key);
    if (existing !== undefined) return existing;
    const assigned = nextSponsorKeyId;
    nextSponsorKeyId += 1;
    sponsorKeyIdMap.set(key, assigned);
    return assigned;
  }

  function getLiFiKeyId(key: string | undefined): number {
    if (!key) return 0;
    const existing = lifiKeyIdMap.get(key);
    if (existing !== undefined) return existing;
    const assigned = nextLiFiKeyId;
    nextLiFiKeyId += 1;
    lifiKeyIdMap.set(key, assigned);
    return assigned;
  }

  async function resolveConversionStore(
    env: FxWorkerEnv | undefined
  ): Promise<ConversionStateStore> {
    if (options.conversionStore) return options.conversionStore;
    if (optionsPersistentStore) return optionsPersistentStore;
    if (env?.DB) {
      const dbBinding = env.DB;
      let cached = d1ConversionStoreCache.get(dbBinding);
      if (!cached) {
        cached = (async () => {
          await ensureD1Schema(dbBinding);
          return createPersistentConversionStore(createD1HarnessStore(dbBinding));
        })();
        cached.catch(() => {
          d1ConversionStoreCache.delete(dbBinding);
        });
        d1ConversionStoreCache.set(dbBinding, cached);
      }
      return cached;
    }
    return fallbackConversionStore;
  }

  function resolveBridgeAdapter(
    env: FxWorkerEnv | undefined,
    chainId: ArcChainId,
    liveCctp: boolean,
    sponsorPrivateKey: `0x${string}` | undefined
  ): CrossChainBridgeAdapter {
    if (options.bridgeAdapter) return options.bridgeAdapter;
    if (!liveCctp) return defaultSimulatedBridgeAdapter;

    const irisApiBaseUrl = resolveIrisApiBaseUrl(env, chainId);
    const arcRpcUrl = options.arcRpcUrl?.trim() || env?.ARC_RPC_URL?.trim() || undefined;
    const arcNetwork = chainId === 5042 ? 'arc-mainnet' : 'arc-testnet';

    return createLiveCctpBridgeAdapter({
      irisApiBaseUrl,
      fetchImpl: options.fetchImpl,
      now: nowFn,
      ...(sponsorPrivateKey
        ? {
            async submitArcReceiveMessage(input) {
              if (input.destinationChain !== 'arc') {
                throw new Error(
                  'LIVE_STELLAR_MINT_UNSUPPORTED: Live receiveMessage on Stellar destination is not configured.'
                );
              }
              const submitted = await submitArcReceiveMessage({
                network: arcNetwork,
                message: input.message,
                attestation: input.attestation,
                sponsorPrivateKey,
                ...(arcRpcUrl ? { rpcUrl: arcRpcUrl } : {}),
                ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
              });
              return {
                txHash: submitted.txHash,
                mode: 'live_onchain',
              };
            },
          }
        : {}),
    });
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
    const liveCctp = resolveLiveCctp(env);
    const sponsorPrivateKey = parseArcSponsorPrivateKey(
      options.arcSponsorPrivateKey ?? env?.ARC_SPONSOR_PRIVATE_KEY
    );
    const hasArcSponsor = sponsorPrivateKey !== undefined;
    const hasDb = Boolean(options.conversionStore || optionsPersistentStore || env?.DB);
    const dbId = getDbId(env?.DB);
    const sponsorKeyId = getSponsorKeyId(sponsorPrivateKey);
    const irisApiBaseUrl = liveCctp ? resolveIrisApiBaseUrl(env, defaultChainId) : '';
    const arcRpcUrl = options.arcRpcUrl?.trim() || env?.ARC_RPC_URL?.trim() || '';
    const dexApiUrl = options.dexApiUrl ?? env?.ARC_DEX_API_URL;
    const dexApiKey = options.dexApiKey ?? env?.ARC_DEX_API_KEY;
    const lifiApiUrl = options.lifiApiUrl?.trim() || env?.LIFI_API_URL?.trim() || undefined;
    const lifiApiKey = options.lifiApiKey?.trim() || env?.LIFI_API_KEY?.trim() || undefined;
    const lifiKeyId = getLiFiKeyId(lifiApiKey);
    const lifiExplicitlyDisabled =
      options.lifiEnabled === false || env?.LIFI_ENABLED?.trim().toLowerCase() === 'false';
    const lifiAutoEnabled =
      !lifiExplicitlyDisabled &&
      (options.lifiEnabled === true ||
        env?.LIFI_ENABLED?.trim().toLowerCase() === 'true' ||
        Boolean(lifiApiKey));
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
      liveCctp,
      hasArcSponsor,
      sponsorKeyId,
      hasDb,
      dbId,
      irisApiBaseUrl,
      arcRpcUrl,
      dexApiUrl: dexApiUrl ?? '',
      lifiApiUrl: lifiApiUrl ?? '',
      lifiKeyId,
      lifiExplicitlyDisabled,
      lifiAutoEnabled,
      baseUrl: env?.STABLEFX_BASE_URL ?? '',
      kybApproved,
      allowPrincipal,
      upstreamPairsUrl: upstreamPairsUrl ?? '',
      hasBinding: Boolean(env?.MOTORA_FX),
    });

    const cached = runtimeCache.get(fingerprint);
    if (cached) return cached;

    const [testnetRegistry, mainnetRegistry, conversionStore] = await Promise.all([
      resolveRegistry(env, 5042002),
      resolveRegistry(env, 5042),
      resolveConversionStore(env),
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
      createLiFiFxProvider({
        apiUrl: lifiApiUrl,
        apiKey: lifiApiKey,
        integrator: options.lifiIntegrator,
        enabled: !lifiExplicitlyDisabled,
        allowQuotedExecutionFallback: mock,
        fetchImpl: options.fetchImpl,
        registries,
        defaultChainId,
        now: nowFn,
        submitTransaction: options.lifiSubmitTransaction,
      }),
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
      ...(mock
        ? [
            createSimulatedRfqProvider({
              registries,
              defaultChainId,
              executionSlippageBps: options.executionSlippageBps,
              now: nowFn,
            }),
          ]
        : []),
    ];

    const defaultPreference: readonly FxProviderId[] =
      options.defaultProviderPreference ??
      (lifiAutoEnabled
        ? mock
          ? ['lifi', 'arc-dex', 'stablefx', 'simulated-rfq']
          : ['lifi', 'arc-dex', 'stablefx']
        : mock
          ? ['arc-dex', 'stablefx', 'simulated-rfq']
          : ['arc-dex', 'stablefx']);

    const router = createFxProviderRouter({
      providers,
      defaultPreference,
      registries,
      defaultChainId,
      now: nowFn,
    });
    const bridgeAdapter = resolveBridgeAdapter(env, defaultChainId, liveCctp, sponsorPrivateKey);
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
    const mock = resolveMock(c.env);
    const registry = await resolveRegistry(c.env, chainId);
    return c.json({
      ok: true,
      service: 'stellar-whatsapp-fx',
      chainId,
      network: chainId === 5042 ? 'arc-mainnet' : 'arc-testnet',
      supportedAssets: registry.assetList.map((asset) => asset.symbol),
      pairCount: registry.pairs.length,
      providers: mock
        ? ['lifi', 'arc-dex', 'stablefx', 'simulated-rfq']
        : ['lifi', 'arc-dex', 'stablefx'],
      mock,
      stellarNativePathEnabled: true,
    });
  });

  app.post('/v1/fx/stellar-path-quote', async (c) => {
    const rawBody = await c.req.text();
    const okHmac = await enforceOptionalHmac(
      c.env,
      'POST',
      '/v1/fx/stellar-path-quote',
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

    const parsed = StellarPathQuoteBodySchema.safeParse(parsedJson);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }

    const network = resolveStellarNetwork(c.env, resolveChainId(c.env), parsed.data.network);
    const quote = await probeNativeStellarPath(c.env, {
      network,
      sourceAsset: parsed.data.sourceAsset,
      destinationAsset: parsed.data.destinationAsset,
      sourceAmount: parsed.data.sourceAmount,
    });

    return c.json(
      {
        ok: true,
        routeKind: 'stellar_native_path' as const,
        quote,
        fallbackRecommended: !quote.ok,
      },
      200
    );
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

    const chainId = parsed.data.chainId ?? resolveChainId(c.env);
    let stellarNativePath: NativeStellarPathQuote | undefined;
    if (
      parsed.data.preferStellarNative &&
      isStellarPathAsset(fromAsset) &&
      isStellarPathAsset(toAsset)
    ) {
      const stellarNetwork =
        parsed.data.chainId !== undefined
          ? parsed.data.chainId === 5042
            ? 'stellar-mainnet'
            : 'stellar-testnet'
          : resolveStellarNetwork(c.env, chainId);
      stellarNativePath = await probeNativeStellarPath(c.env, {
        network: stellarNetwork,
        sourceAsset: fromAsset,
        destinationAsset: toAsset,
        sourceAmount: parsed.data.fromAmount,
      });
    }

    const { router } = await resolveEngine(c.env);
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
      if (
        !stellarNativePath &&
        !resolveMock(c.env) &&
        parsed.data.provider === 'auto' &&
        isStellarPathAsset(fromAsset) &&
        isStellarPathAsset(toAsset)
      ) {
        const stellarNetwork =
          parsed.data.chainId !== undefined
            ? parsed.data.chainId === 5042
              ? 'stellar-mainnet'
              : 'stellar-testnet'
            : resolveStellarNetwork(c.env, chainId);
        stellarNativePath = await probeNativeStellarPath(c.env, {
          network: stellarNetwork,
          sourceAsset: fromAsset,
          destinationAsset: toAsset,
          sourceAmount: parsed.data.fromAmount,
        });
      }

      if (stellarNativePath?.ok && parsed.data.provider === 'auto') {
        const fromNumeric = Number.parseFloat(parsed.data.fromAmount);
        const destNumeric = Number.parseFloat(stellarNativePath.destinationAmount);
        const computedRate =
          Number.isFinite(fromNumeric) && fromNumeric > 0 && Number.isFinite(destNumeric)
            ? (destNumeric / fromNumeric).toFixed(6)
            : undefined;
        return c.json(
          {
            ok: true,
            providerId: 'stellar-native-dex',
            executionMode: 'stellar_native_path',
            minReceiveAmount: stellarNativePath.destinationAmount,
            ...(computedRate ? { rate: computedRate } : {}),
            simulated: false,
            stellarNativePath,
            recommendedRoute: 'stellar_native_path' as const,
            attempts: outcome.attempts,
          },
          200
        );
      }
      return c.json(
        {
          ok: false,
          code: outcome.code,
          providerId: outcome.providerId,
          providerUnavailable: outcome.providerUnavailable,
          error: outcome.message,
          attempts: outcome.attempts,
          ...(stellarNativePath
            ? {
                stellarNativePath,
                recommendedRoute: 'arc_cctp_lifi' as const,
              }
            : {}),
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
        ...(stellarNativePath
          ? {
              stellarNativePath,
              recommendedRoute: stellarNativePath.ok
                ? ('stellar_native_path' as const)
                : ('arc_cctp_lifi' as const),
            }
          : {}),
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
