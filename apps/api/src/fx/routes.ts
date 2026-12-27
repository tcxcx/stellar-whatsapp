import { bridgeEnabled, fxChain, nativePathEnabled, type FxNetworkEnv } from './network';
import { workerStore } from '../worker-store';
import { type D1DatabaseLike, type HarnessStore } from '@stellar-whatsapp/db';
import {
  createArcSubmitter,
  submitArcReceiveMessage,
  readVerifiedArcSwapReceipt,
} from '@stellar-whatsapp/wallet-evm';
import {
  buildCctpForwarderMintAndForwardHostFunction,
  createStellarRelayerFromEnv,
  getStellarNetworkContracts,
  type NativeStellarPathQuote,
  quoteNativeStellarPath,
  type StellarNetwork,
  type StellarPathAsset,
  type StellarRelayerEnv,
} from '@stellar-whatsapp/wallet-stellar';
import { Hono, type MiddlewareHandler } from 'hono';
import type { BlankSchema, Schema } from 'hono/types';
import { z } from 'zod';
import { recordProtocolCashflowEvent } from '../cashflow';
import { minorToDisplayCents, resolveDepositAssetMeta } from '../deposits';
import { executePrincipalQuote, rememberPrincipalQuote } from './principal-quote';
import { authorizedSource } from './authorization';
import {
  type ArcChainId,
  type ArcFxChainRegistry,
  type ArcFxRegistryOverlay,
  ConversionError,
  type ConversionErrorCode,
  ConversionEventSchema,
  type ConversionReceipt,
  type ConversionStateStore,
  createArcDexProvider,
  createCrossChainConversionOrchestrator,
  createFxProviderRouter,
  createInMemoryConversionStore,
  createLiFiFxProvider,
  createLiveCctpBridgeAdapter,
  createPersistentConversionStore,
  institutionalBrokerUrl,
  createStableFxClient,
  createStableFxProvider,
  type CrossChainBridgeAdapter,
  type CrossChainConversionOrchestrator,
  discoverFxRegistry,
  type EvmAddress,
  type FxProviderErrorCode,
  type FxProviderId,
  type FxProviderRouter,
  type FxQuoteResult,
  type FxTransfer,
  type LiFiFxProviderConfig,
  MOTORA_FX_SIGNATURE_HEADER,
  parseArcChainId,
  type StableFxChainId,
  type StableFxFetch,
  type StableFxServiceBinding,
  validateArcContractAddress,
  verifyMotoraFxSignature,
} from './stablefx';
import { DecimalAmountSchema, StellarPathAssetSchema } from './prices';
import { decimalToMinorUnits } from './stablefx/providers';

export interface FxWorkerEnv extends StellarRelayerEnv, FxNetworkEnv {
  readonly DB?: D1DatabaseLike;
  readonly STABLEFX_BASE_URL?: string;
  readonly STABLEFX_API_KEY?: string;
  readonly STABLEFX_HMAC_SECRET?: string;
  readonly FX_RATES_WEBHOOK_SECRET?: string;
  readonly STABLEFX_INSTITUTIONAL_KYB_APPROVED?: string;
  readonly STABLEFX_ALLOW_PRINCIPAL_FLOW?: string;
  readonly STABLEFX_PRINCIPAL_ADDRESS?: string;
  readonly ARC_FX_PAIRS_URL?: string;
  readonly ARC_DEX_API_URL?: string;
  readonly ARC_DEX_API_KEY?: string;
  readonly LIFI_API_URL?: string;
  readonly LIFI_API_KEY?: string;
  readonly LIFI_ENABLED?: string;
  readonly ARC_RPC_URL?: string;
  readonly ARC_SUBMITTER_URL?: string;
  readonly ARC_SUBMITTER_TOKEN?: string;
  readonly ARC_SPONSOR_PRIVATE_KEY?: string;
  readonly IRIS_API_BASE_URL?: string;
  readonly STELLAR_HORIZON_URL?: string;
  readonly MOTORA_FX?: StableFxServiceBinding;
}

export interface FxHealthPayload {
  readonly ok: boolean;
  readonly service: 'stellar-whatsapp-fx';
  readonly chainId: StableFxChainId | null;
  readonly network: 'arc-mainnet' | 'arc-testnet' | null;
  readonly supportedAssets: readonly string[];
  readonly pairCount: number;
  readonly providers: readonly FxProviderId[];
  readonly pairSource: ArcFxChainRegistry['upstreamStatus'] | 'invalid_configuration';
  readonly stellarNativePathEnabled: boolean;
}

const ProviderSelectionSchema = z.enum(['auto', 'lifi', 'stablefx', 'arc-dex']);
const WalletModeSchema = z.enum(['customer_owned', 'institutional_principal']);
const ChainIdSchema = z.union([z.literal(5042002), z.literal(5042)]);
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
  fromAddress: z
    .string()
    .regex(/^0x(?!0{40}$)[a-fA-F0-9]{40}$/)
    .transform((address) => address as `0x${string}`)
    .optional(),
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

const CreateConversionBodySchema = z.strictObject({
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
  authorizationRef: z.string().trim().min(1).max(123),
  sourceBurnTxHash: z.string().regex(/^(?:0x)?(?!0{64}$)[a-f0-9]{64}$/i),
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
  readonly onConfirmed?: (receipt: ConversionReceipt & { env?: FxWorkerEnv }) => Promise<void>;
  readonly onReversed?: (receipt: ConversionReceipt & { env?: FxWorkerEnv }) => Promise<void>;
  readonly hmacSecret?: string;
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
  readonly fetchImpl?: StableFxFetch;
  readonly conversionStore?: ConversionStateStore;
  readonly store?: HarnessStore;
  readonly resolveStore?: (env?: FxWorkerEnv) => Promise<HarnessStore> | HarnessStore;
  readonly bridgeAdapter?: CrossChainBridgeAdapter;
  readonly arcSponsorPrivateKey?: `0x${string}`;
  readonly arcRpcUrl?: string;
  readonly stellarNetwork?: StellarNetwork;
  readonly stellarHorizonUrl?: string;
}

export type MountFxRoutesOptions = CreateFxAppOptions;

export type FxHealthOptions = Pick<
  CreateFxAppOptions,
  | 'chainId'
  | 'upstreamPairsUrl'
  | 'registryOverlay'
  | 'fetchImpl'
  | 'now'
  | 'dexApiUrl'
  | 'dexApiKey'
  | 'lifiApiUrl'
  | 'lifiApiKey'
  | 'lifiEnabled'
  | 'institutionalKybApproved'
  | 'allowInstitutionalPrincipalFlow'
  | 'hmacSecret'
>;

export interface MountedFxRoutesHandle {
  readonly getHealthPayload: (env?: FxWorkerEnv) => Promise<FxHealthPayload>;
  readonly onTransfer: (input: FxTransfer & { env?: FxWorkerEnv }) => Promise<number>;
}

function isStellarPathAsset(asset: string): asset is StellarPathAsset {
  return StellarPathAssetSchema.safeParse(asset).success;
}

const ARC_SPONSOR_PRIVATE_KEY_RE = /^0x[0-9a-fA-F]{64}$/;
const ZERO_PRIVATE_KEY = `0x${'00'.repeat(32)}`;

export function parseArcSponsorPrivateKey(raw: string | undefined): `0x${string}` | undefined {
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

function mapConversionErrorStatus(code: ConversionErrorCode): 400 | 404 | 409 | 422 | 502 | 503 {
  switch (code) {
    case 'CONVERSION_PROVIDER_NOT_CONFIGURED':
      return 503;
    case 'CONVERSION_EVENT_MISMATCH':
      return 409;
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

function tradingConfig(env: FxWorkerEnv | undefined, options: FxHealthOptions) {
  const dexApiUrl = options.dexApiUrl ?? env?.ARC_DEX_API_URL;
  const dexApiKey = options.dexApiKey ?? env?.ARC_DEX_API_KEY;
  const lifiApiUrl = options.lifiApiUrl?.trim() || env?.LIFI_API_URL?.trim() || undefined;
  const lifiApiKey = options.lifiApiKey?.trim() || env?.LIFI_API_KEY?.trim() || undefined;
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

  return {
    dexApiUrl,
    dexApiKey,
    lifiApiUrl,
    lifiApiKey,
    lifiExplicitlyDisabled,
    lifiAutoEnabled,
    kybApproved,
    allowPrincipal,
  };
}

function buildFxHealthPayload(
  chainId: StableFxChainId,
  registry: ArcFxChainRegistry,
  env: FxWorkerEnv | undefined,
  options: FxHealthOptions
): FxHealthPayload {
  const config = tradingConfig(env, options);
  const providers: FxProviderId[] = [];
  if (config.lifiAutoEnabled) providers.push('lifi');
  if (config.dexApiUrl?.trim()) providers.push('arc-dex');
  if (
    config.kybApproved &&
    config.allowPrincipal &&
    env?.DB &&
    (options.hmacSecret ?? env.STABLEFX_HMAC_SECRET)?.trim() &&
    validateArcContractAddress(env.STABLEFX_PRINCIPAL_ADDRESS ?? '').ok &&
    (env.MOTORA_FX || institutionalBrokerUrl(env.STABLEFX_BASE_URL))
  )
    providers.push('stablefx');
  return {
    ok: registry.upstreamStatus !== 'unavailable',
    pairSource: registry.upstreamStatus,
    service: 'stellar-whatsapp-fx',
    chainId,
    network: chainId === 5042 ? 'arc-mainnet' : 'arc-testnet',
    supportedAssets: registry.assetList.map((asset) => asset.symbol),
    pairCount: registry.pairs.length,
    providers,
    stellarNativePathEnabled: nativePathEnabled(env),
  };
}

export async function getFxHealthPayload(
  env?: FxWorkerEnv,
  options: FxHealthOptions = {}
): Promise<FxHealthPayload> {
  const chainId = fxChain(env, options.chainId);
  if (!chainId)
    return {
      ok: false,
      service: 'stellar-whatsapp-fx',
      chainId: null,
      network: null,
      supportedAssets: [],
      pairCount: 0,
      providers: [],
      pairSource: 'invalid_configuration',
      stellarNativePathEnabled: false,
    };
  const registry = await discoverFxRegistry({
    chainId,
    upstreamPairsUrl: options.upstreamPairsUrl ?? env?.ARC_FX_PAIRS_URL,
    overlay: options.registryOverlay,
    fetchImpl: options.fetchImpl,
    now: options.now ?? (() => new Date()),
  });
  return buildFxHealthPayload(chainId, registry, env, options);
}

const cctpBytes = (hex: string) =>
  Uint8Array.from(hex.slice(2).match(/../g) ?? [], (byte) => Number.parseInt(byte, 16));

export function mountFxRoutes<
  E extends { Bindings: FxWorkerEnv; Variables?: object } = { Bindings: FxWorkerEnv },
  S extends Schema = BlankSchema,
>(app: Hono<E, S>, options: MountFxRoutesOptions = {}): MountedFxRoutesHandle {
  const nowFn = options.now ?? (() => new Date());
  const fallbackConversionStore = createInMemoryConversionStore();
  function principal(
    env: FxWorkerEnv | undefined,
    address: string | undefined,
    chainId: ArcChainId
  ) {
    const secret = (options.hmacSecret ?? env?.STABLEFX_HMAC_SECRET)?.trim();
    const db = env?.DB;
    const principalAddress = env?.STABLEFX_PRINCIPAL_ADDRESS?.trim();
    if (
      !db ||
      !secret ||
      !address ||
      principalAddress?.toLowerCase() !== address.toLowerCase() ||
      chainId !== resolveChainId(env) ||
      !resolveBoolFlag(
        options.institutionalKybApproved,
        env?.STABLEFX_INSTITUTIONAL_KYB_APPROVED
      ) ||
      !resolveBoolFlag(options.allowInstitutionalPrincipalFlow, env?.STABLEFX_ALLOW_PRINCIPAL_FLOW)
    )
      return null;
    return { db, address, secret, now: nowFn };
  }
  function resolveChainId(env: FxWorkerEnv | undefined): StableFxChainId {
    const chain = fxChain(env, options.chainId);
    if (!chain) throw new Error('FX_NETWORK_NOT_CONFIGURED');
    return chain;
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

  async function resolveHarnessStore(env?: FxWorkerEnv): Promise<HarnessStore | undefined> {
    if (options.resolveStore) return options.resolveStore(env);
    if (options.store) return options.store;
    const db = env?.DB;
    if (!db) return undefined;
    return workerStore(db);
  }

  function resolveBridgeAdapter(
    env: FxWorkerEnv | undefined,
    chainId: ArcChainId,
    sponsorPrivateKey: `0x${string}` | undefined
  ): CrossChainBridgeAdapter {
    if (options.bridgeAdapter) return options.bridgeAdapter;

    const irisApiBaseUrl = resolveIrisApiBaseUrl(env, chainId);
    const arcRpcUrl = options.arcRpcUrl?.trim() || env?.ARC_RPC_URL?.trim() || undefined;
    const arcNetwork = chainId === 5042 ? 'arc-mainnet' : 'arc-testnet';

    const stellarNetwork = chainId === 5042 ? 'stellar-mainnet' : 'stellar-testnet';
    const stellarConfigured =
      env?.STELLAR_ALLOW_CCTP_CONTRACTS !== 'false' &&
      (env?.OZ_CHANNELS_API_KEY?.trim() ||
        env?.CHANNELS_API_KEY?.trim() ||
        env?.STELLAR_SPONSOR_SECRET?.trim());
    return createLiveCctpBridgeAdapter({
      irisApiBaseUrl,
      fetchImpl: options.fetchImpl,
      submitArcReceiveMessage: sponsorPrivateKey
        ? (input) =>
            submitArcReceiveMessage({
              network: arcNetwork,
              message: input.message,
              attestation: input.attestation,
              sponsorPrivateKey,
              rpcUrl: arcRpcUrl,
              fetchImpl: options.fetchImpl,
            })
        : undefined,
      submitStellarMintAndForward: stellarConfigured
        ? async (input) => {
            const relayer = createStellarRelayerFromEnv(env ?? {}, {
              fetchImpl: options.fetchImpl as typeof fetch | undefined,
            });
            if (!relayer) throw new Error('Stellar mint relayer unavailable.');
            const host = buildCctpForwarderMintAndForwardHostFunction({
              network: stellarNetwork,
              message: cctpBytes(input.message),
              attestation: cctpBytes(input.attestation),
            });
            return relayer.submitHostFunction({
              network: stellarNetwork,
              funcXdr: host.toXdr('base64'),
              authXdrs: [],
              estimatedResourceFeeStroops: 0n,
              allowCctpContracts: true,
            });
          }
        : undefined,
    });
  }

  async function resolveRegistry(
    env: FxWorkerEnv | undefined,
    chainId: ArcChainId
  ): Promise<ArcFxChainRegistry> {
    const upstreamPairsUrl = options.upstreamPairsUrl ?? env?.ARC_FX_PAIRS_URL;
    return discoverFxRegistry({
      chainId,
      upstreamPairsUrl,
      overlay: options.registryOverlay,
      fetchImpl: options.fetchImpl,
      now: nowFn,
    });
  }

  async function verifiedSettlement(
    env: FxWorkerEnv | undefined,
    quote: FxQuoteResult,
    walletAddress: string,
    txHash: string,
    receivedAmount: string
  ) {
    const registry = await resolveRegistry(env, quote.chainId);
    const from = registry.assets[quote.fromAsset];
    const to = registry.assets[quote.toAsset];
    if (
      !from ||
      !to ||
      from.address.toLowerCase() !== quote.fromAssetAddress.toLowerCase() ||
      to.address.toLowerCase() !== quote.toAssetAddress.toLowerCase()
    )
      return null;
    const amountIn = decimalToMinorUnits(quote.fromAmount, from.decimals);
    const amountOut = decimalToMinorUnits(receivedAmount, to.decimals);
    if (!amountIn || !amountOut) return null;
    const receipt = await readVerifiedArcSwapReceipt({
      txHash,
      network: quote.settlementNetwork,
      rpcUrl: options.arcRpcUrl?.trim() || env?.ARC_RPC_URL?.trim(),
      walletAddress,
      fromToken: from.address,
      toToken: to.address,
      amountIn,
      amountOut,
      fetchImpl: options.fetchImpl,
    }).catch(() => null);
    return (
      receipt && {
        debit: { ...receipt.debit, asset: quote.fromAsset },
        credit: { ...receipt.credit, asset: quote.toAsset },
      }
    );
  }

  async function resolveEngine(
    env: FxWorkerEnv | undefined,
    chainId = resolveChainId(env)
  ): Promise<{
    readonly registry: ArcFxChainRegistry;
    readonly router: FxProviderRouter;
    readonly orchestrator: CrossChainConversionOrchestrator;
  }> {
    const defaultChainId = resolveChainId(env);
    const sponsorPrivateKey = parseArcSponsorPrivateKey(
      options.arcSponsorPrivateKey ?? env?.ARC_SPONSOR_PRIVATE_KEY
    );
    const {
      dexApiUrl,
      dexApiKey,
      lifiApiUrl,
      lifiApiKey,
      lifiExplicitlyDisabled,
      lifiAutoEnabled,
      kybApproved,
      allowPrincipal,
    } = tradingConfig(env, options);
    const [registry, harness] = await Promise.all([
      resolveRegistry(env, chainId),
      resolveHarnessStore(env),
    ]);
    const registries = { [chainId]: registry };
    const stableFxClient = createStableFxClient({
      baseUrl: env?.STABLEFX_BASE_URL,
      apiKey: env?.STABLEFX_API_KEY,
      hmacSecret: env?.STABLEFX_HMAC_SECRET,
      serviceBinding: env?.MOTORA_FX,
      fetchImpl: options.fetchImpl,
      defaultChainId,
      now: nowFn,
    });

    const relayUrl = env?.ARC_SUBMITTER_URL?.trim();
    const relayToken = env?.ARC_SUBMITTER_TOKEN?.trim();
    const submitTransaction: LiFiFxProviderConfig['submitTransaction'] =
      options.lifiSubmitTransaction ??
      (relayUrl && relayToken
        ? async (tx, context) => {
            const { quote, recipientAddress, authorizationRef, idempotencyKey } = context;
            if (!recipientAddress || !authorizationRef)
              throw new Error('A verified wallet approval is required for LI.FI.');
            const relay = createArcSubmitter({
              url: relayUrl,
              token: relayToken,
              now: nowFn,
              fetchImpl: options.fetchImpl,
            });
            return relay.submitSwap({
              authorizationRef,
              idempotencyKey,
              network: quote.settlementNetwork,
              walletAddress: recipientAddress,
              quoteId: quote.quoteId,
              fromAssetAddress: quote.fromAssetAddress,
              toAssetAddress: quote.toAssetAddress,
              fromAmount: quote.fromAmount,
              minReceiveAmount: quote.minReceiveAmount,
              expiresAt: quote.expiresAt,
              transactionRequest: tx,
            });
          }
        : undefined);

    const providers = [
      createLiFiFxProvider({
        apiUrl: lifiApiUrl,
        apiKey: lifiApiKey,
        integrator: options.lifiIntegrator,
        enabled: !lifiExplicitlyDisabled,
        fetchImpl: options.fetchImpl,
        registries,
        defaultChainId,
        now: nowFn,
        submitTransaction,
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
    ];

    const defaultPreference: readonly FxProviderId[] =
      options.defaultProviderPreference ??
      (lifiAutoEnabled ? ['lifi', 'arc-dex', 'stablefx'] : ['arc-dex', 'stablefx']);

    const router = createFxProviderRouter({
      providers,
      defaultPreference,
      registries,
      defaultChainId,
      now: nowFn,
    });
    const bridgeAdapter = resolveBridgeAdapter(env, defaultChainId, sponsorPrivateKey);
    const orchestrator = createCrossChainConversionOrchestrator({
      fxRouter: router,
      executionPaused: !bridgeEnabled(env),
      onConfirmed: options.onConfirmed
        ? (receipt) => options.onConfirmed!({ ...receipt, env })
        : undefined,
      onReversed: options.onReversed
        ? (receipt) => options.onReversed!({ ...receipt, env })
        : undefined,
      verifyTrade: (record, txHash, receivedAmount) =>
        verifiedSettlement(env, record.quote, record.arcWalletAddress, txHash, receivedAmount),
      store:
        options.conversionStore ??
        (harness ? createPersistentConversionStore(harness) : fallbackConversionStore),
      isRemoved: harness ? (proof) => harness.isWalletCashflowRemoved(proof) : undefined,
      async removeTransfer(proof) {
        if (!harness || (await harness.isWalletCashflowRemoved(proof))) return;
        await harness.tombstoneWalletCashflowEvents({
          ...proof,
          reorgedAtIso: nowFn().toISOString(),
        });
      },
      async projectTransfers(record, legs) {
        if (!harness) return;
        const proofs = legs.flatMap((leg) => record.proofs?.[leg] ?? []);
        const network = proofs[0]?.network;
        if (!network) return;
        const address =
          network === record.arcNetwork ? record.arcWalletAddress : record.stellarWalletAddress;
        const wallet = await harness.getCustomerWalletByAddress(address, network);
        if (!wallet) return;
        const observedAt = nowFn();
        await Promise.all(
          proofs.map(async (proof) => {
            const incoming = proof.recipientAddress?.toLowerCase() === address.toLowerCase();
            const { decimals } = resolveDepositAssetMeta(network, proof.asset);
            await recordProtocolCashflowEvent({
              store: harness,
              customerId: wallet.customerId,
              workspaceId: wallet.workspaceId,
              network,
              txHash: proof.txHash,
              logIndex: proof.logIndex,
              blockOrLedger: proof.blockOrLedger,
              blockHash: proof.blockHash,
              asset: proof.asset,
              amountMinor: proof.amountMinor,
              amountDisplayCents: minorToDisplayCents(proof.amountMinor, decimals),
              direction: incoming ? 'inflow' : 'outflow',
              kind: 'swap_neutral',
              category: 'fx_swap',
              provenance: 'fx_conversion',
              referenceId: record.conversionId,
              counterpartyAddress: incoming ? proof.senderAddress : proof.recipientAddress,
              occurredAtMs: observedAt.getTime(),
              nowIso: observedAt.toISOString(),
            });
          })
        );
      },
      async readTransfers(network, txHash, address) {
        if (!harness) return [];
        const wallet = await harness.getCustomerWalletByAddress(address, network);
        if (!wallet) return [];
        const rows = await harness.listWalletCashflowByTransaction({
          network,
          txHash,
          includeReorged: true,
          customerId: wallet.customerId,
          workspaceId: wallet.workspaceId,
        });
        return rows.flatMap((row) => {
          if (row.logIndex < 0 || row.direction === 'self') return [];
          const incoming = row.direction === 'inflow';
          return [
            {
              network,
              txHash,
              logIndex: row.logIndex,
              removed: row.reorgedAt !== null,
              blockOrLedger: row.blockOrLedger,
              blockHash: row.blockHash,
              asset: row.asset,
              amountMinor: row.amountMinor,
              senderAddress: incoming ? row.counterpartyAddress : address,
              recipientAddress: incoming ? address : row.counterpartyAddress,
            },
          ];
        });
      },
      bridgeAdapter,
      registries,
      defaultChainId,
      now: nowFn,
    });

    return { router, orchestrator, registry };
  }

  const authenticate: MiddlewareHandler<E> = async (c, next) => {
    const path = c.req.path;
    const secret = (options.hmacSecret ?? c.env?.STABLEFX_HMAC_SECRET)?.trim();
    if (secret && secret === c.env?.FX_RATES_WEBHOOK_SECRET?.trim()) {
      return c.json({ ok: false, code: 'PROVIDER_NOT_CONFIGURED' }, 503);
    }
    if (!secret) {
      if (
        c.env?.ENVIRONMENT !== 'production' &&
        (path === '/v1/fx/quote' || path === '/v1/fx/stellar-path-quote')
      )
        return next();
      return c.json(
        { ok: false, code: 'PROVIDER_NOT_CONFIGURED', error: 'FX signing is not configured.' },
        503
      );
    }
    const raw = c.req.method === 'GET' ? '' : await c.req.text();
    const valid = await verifyMotoraFxSignature({
      secret,
      header: c.req.header(MOTORA_FX_SIGNATURE_HEADER) ?? null,
      method: c.req.method,
      path,
      body: raw,
      nowSeconds: Math.floor(nowFn().getTime() / 1000),
    });
    if (!valid) return c.json({ ok: false, error: 'Invalid or expired HMAC signature' }, 401);
    return next();
  };

  const networkCheck: MiddlewareHandler<E> = async (c, next) =>
    fxChain(c.env, options.chainId)
      ? next()
      : c.json({ ok: false, code: 'FX_NETWORK_NOT_CONFIGURED' }, 503);
  app.use('/v1/webhooks/fx-events', networkCheck, authenticate);
  app.use('/v1/fx/*', networkCheck);
  app.use('/v1/fx/*', (c, next) =>
    c.req.path === '/v1/fx/pairs' ? next() : authenticate(c, next)
  );

  app.post('/v1/webhooks/fx-events', async (c) => {
    const parsed = ConversionEventSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ ok: false, error: 'Invalid FX event.' }, 400);
    const { orchestrator } = await resolveEngine(c.env);
    try {
      const conversion = await orchestrator.applyEvent(parsed.data);
      return c.json({ ok: true, conversionId: conversion.conversionId, status: conversion.status });
    } catch (error) {
      if (error instanceof ConversionError) {
        return c.json(
          { ok: false, code: error.code, error: error.message },
          mapConversionErrorStatus(error.code)
        );
      }
      return c.json({ ok: false, error: 'Could not apply the FX event.' }, 503);
    }
  });

  app.post('/v1/fx/stellar-path-quote', async (c) => {
    if (!nativePathEnabled(c.env))
      return c.json({ ok: false, code: 'PROVIDER_NOT_CONFIGURED' }, 503);
    const rawBody = await c.req.text();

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
    if (registry.upstreamStatus === 'unavailable')
      return c.json({ ok: false, code: 'FX_PAIRS_UNAVAILABLE' }, 503);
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
    const institutional = parsed.data.walletMode === 'institutional_principal';
    const account =
      institutional &&
      parsed.data.institutionalPrincipalAuthorized &&
      principal(c.env, parsed.data.fromAddress, chainId);
    if (institutional && !account)
      return c.json({ ok: false, code: 'PRINCIPAL_NOT_AUTHORIZED' }, 403);
    let stellarNativePath: NativeStellarPathQuote | undefined;
    if (
      !institutional &&
      nativePathEnabled(c.env) &&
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

    const { router, registry } = await resolveEngine(c.env, chainId);
    if (registry.upstreamStatus === 'unavailable')
      return c.json({ ok: false, code: 'FX_PAIRS_UNAVAILABLE' }, 503);
    const outcome = await router.quote({
      fromAddress: parsed.data.fromAddress,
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
        !institutional &&
        nativePathEnabled(c.env) &&
        !stellarNativePath &&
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

    if (account && !(await rememberPrincipalQuote({ ...account, registry }, outcome.quote)))
      return c.json({ ok: false, code: 'QUOTE_CONFLICT' }, 409);
    return c.json(
      {
        ok: true,
        providerId: outcome.quote.providerId,
        executionMode: outcome.quote.executionMode,
        minReceiveAmount: outcome.quote.minReceiveAmount,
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

    if (
      parsed.data.walletMode !== 'institutional_principal' ||
      !parsed.data.institutionalPrincipalAuthorized
    ) {
      return c.json(
        {
          ok: false,
          code: 'CONVERSION_APPROVAL_REQUIRED',
          error: 'Use a passkey-approved conversion for a customer wallet.',
        },
        403
      );
    }
    let recipientAddress: EvmAddress | undefined;
    if (parsed.data.recipientAddress !== undefined) {
      const validRecipient = validateArcContractAddress(parsed.data.recipientAddress);
      if (!validRecipient.ok) {
        return c.json({ ok: false, code: validRecipient.code, error: validRecipient.reason }, 400);
      }
      recipientAddress = validRecipient.address;
    }

    if (!recipientAddress)
      return c.json({ ok: false, error: 'A settlement wallet is required.' }, 400);
    const account = principal(c.env, recipientAddress, resolveChainId(c.env));
    if (!account) return c.json({ ok: false, code: 'PRINCIPAL_NOT_AUTHORIZED' }, 403);
    const { router, registry } = await resolveEngine(c.env);
    const attempt = await executePrincipalQuote(
      { ...account, registry },
      { ...parsed.data, recipientAddress },
      (trade) => router.execute(trade)
    );
    if (!attempt.ok) return c.json({ ok: false, code: attempt.code }, attempt.status);
    const { quote, outcome } = attempt;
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

    const { trade } = outcome;
    if (trade.status === 'failed')
      return c.json({ ok: false, error: 'The provider rejected this trade.' }, 422);
    const confirmed =
      trade.status === 'settled' &&
      trade.settlementTxHash &&
      trade.receivedAmount &&
      (await verifiedSettlement(
        c.env,
        quote,
        recipientAddress,
        trade.settlementTxHash,
        trade.receivedAmount
      ));
    return c.json(
      {
        ok: true,
        providerId: trade.providerId,
        executionMode: trade.executionMode,
        minReceiveAmount: trade.minReceiveAmount,
        trade: confirmed ? trade : { ...trade, status: 'pending', receivedAmount: undefined },
      },
      confirmed ? 200 : 202
    );
  });

  app.post('/v1/fx/conversions', async (c) => {
    const rawBody = await c.req.text();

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

    const chainId = resolveChainId(c.env);
    if (parsed.data.chainId !== undefined && parsed.data.chainId !== chainId) {
      return c.json({ ok: false, error: 'FX chain does not match this deployment.' }, 400);
    }
    const harness = await resolveHarnessStore(c.env);
    if (!harness)
      return c.json(
        { ok: false, code: 'PROVIDER_NOT_CONFIGURED', error: 'Approval storage is required.' },
        503
      );
    const input = { ...parsed.data, chainId };
    const approval = await authorizedSource(harness, input);
    if (!approval)
      return c.json(
        {
          ok: false,
          code: 'CONVERSION_APPROVAL_REQUIRED',
          error: 'Expected a matching signed wallet approval.',
        },
        403
      );
    const { orchestrator } = await resolveEngine(c.env);
    try {
      const result = await orchestrator.createConversion({
        ...input,
        sourceConfirmedBySession: approval.status === 'confirmed',
        approvedTerms: approval.terms,
        provider: approval.terms.providerId,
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
    if (!bridgeEnabled(c.env)) return c.json({ ok: false, code: 'CONVERSION_NOT_CONFIGURED' }, 503);
    const conversionId = c.req.param('conversionId');
    const rawBody = await c.req.text();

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
      return c.json(
        { ok: true, conversion },
        conversion.status === 'completed' || conversion.status === 'unwound_to_source' ? 200 : 202
      );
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

  return {
    async onTransfer({ env, ...transfer }) {
      if (
        (!fxChain(env, options.chainId) || env?.ARC_FX_PAIRS_URL || options.upstreamPairsUrl) &&
        !options.conversionStore
      ) {
        const harness = await resolveHarnessStore(env);
        if (harness && !(await harness.listFxConversionsByTxHash(transfer.txHash)).length) return 0;
      }
      const { orchestrator } = await resolveEngine(env);
      return orchestrator.onTransfer(transfer);
    },
    getHealthPayload: (env) => getFxHealthPayload(env, options),
  };
}

export function createFxApp(options: CreateFxAppOptions = {}) {
  const app = new Hono<{ Bindings: FxWorkerEnv }>();
  const fx = mountFxRoutes(app, options);

  app.get('/health', async (c) => {
    return c.json(await fx.getHealthPayload(c.env));
  });

  return app;
}
