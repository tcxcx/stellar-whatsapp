import { Keypair } from '@stellar/stellar-sdk';
import type { HarnessStore } from '@stellar-whatsapp/db';
import { createSqliteHarnessStore } from '@stellar-whatsapp/db/sqlite';
import type { StellarWalletAdapter } from '@stellar-whatsapp/wallet-stellar';
import type { sendWhatsAppCloudReply, sendWhatsAppTextReceipt } from '@stellar-whatsapp/whatsapp';
import { type ApiWorkerEnv, createApiApp, type ServiceBindingFetcher } from '../apps/api/src/app';
import { createFxApp, type FxWorkerEnv } from '../apps/fx/src/app';
import { createRampApp, type RampWorkerEnv } from '../apps/ramp/src/app';
import { createWalletApprovalApp, type WalletApprovalEnv } from '../apps/wallet-approval/src/app';

export type GatewayTarget = 'approval' | 'fx' | 'ramp' | 'api';

export interface UnifiedPasilloGatewayConfig {
  readonly store?: HarnessStore;
  readonly dbPath?: string;
  readonly port?: number;
  readonly publicUrl?: string;
  readonly rpId?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly now?: () => Date;
  readonly fetchImpl?: typeof fetch;
  readonly dispatchOutboundWhatsApp?: boolean;
  readonly sendWhatsAppReplyImpl?: typeof sendWhatsAppCloudReply;
  readonly sendWhatsAppReceiptImpl?: typeof sendWhatsAppTextReceipt;
  readonly stellarAdapter?: StellarWalletAdapter;
}

export interface UnifiedPasilloGateway {
  readonly store: HarnessStore;
  readonly closeStore?: () => void;
  readonly dbPath: string;
  readonly port: number;
  readonly publicUrl: string;
  readonly rpId: string;
  readonly apiApp: ReturnType<typeof createApiApp>;
  readonly approvalApp: ReturnType<typeof createWalletApprovalApp>;
  readonly fxApp: ReturnType<typeof createFxApp>;
  readonly rampApp: ReturnType<typeof createRampApp>;
  readonly fetch: (request: Request) => Promise<Response>;
}

const APPROVAL_INTENT_SUBROUTE_RE = /^\/v1\/approvals\/[^/]+\/(?:prepare|authorize)$/;

function readEnv(
  env: Readonly<Record<string, string | undefined>>,
  key: string
): string | undefined {
  const value = env[key];
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parsePositivePort(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65_535) return undefined;
  return parsed;
}

export function resolveGatewayTarget(pathname: string): GatewayTarget {
  if (
    pathname === '/onboard' ||
    pathname.startsWith('/onboard/') ||
    pathname === '/approve' ||
    pathname.startsWith('/approve/') ||
    pathname.startsWith('/v1/onboarding/') ||
    pathname.startsWith('/v1/accounts/') ||
    pathname === '/v1/approvals/intents' ||
    APPROVAL_INTENT_SUBROUTE_RE.test(pathname) ||
    pathname.startsWith('/v1/recovery/')
  ) {
    return 'approval';
  }
  if (pathname === '/v1/fx' || pathname.startsWith('/v1/fx/')) {
    return 'fx';
  }
  if (
    pathname === '/v1/ramp' ||
    pathname.startsWith('/v1/ramp/') ||
    pathname.startsWith('/v1/customers/') ||
    pathname.startsWith('/v1/kyc/') ||
    pathname.startsWith('/v1/settle/')
  ) {
    return 'ramp';
  }
  return 'api';
}

function toServiceFetcher<TEnv>(
  app: { fetch(request: Request, env?: TEnv): Response | Promise<Response> },
  env: TEnv
): ServiceBindingFetcher {
  return {
    fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      const req = input instanceof Request ? input : new Request(input, init);
      return Promise.resolve(app.fetch(req, env));
    },
  };
}

export function createUnifiedPasilloGateway(
  config?: UnifiedPasilloGatewayConfig
): UnifiedPasilloGateway {
  const env: Readonly<Record<string, string | undefined>> =
    config?.env ?? (typeof process !== 'undefined' && process.env ? process.env : {});

  const port = config?.port ?? parsePositivePort(readEnv(env, 'PORT')) ?? 8787;
  const rawPublicUrl =
    config?.publicUrl ??
    readEnv(env, 'PASILLO_PUBLIC_URL') ??
    readEnv(env, 'APPROVAL_ORIGIN') ??
    `http://localhost:${port}`;
  const publicUrl = rawPublicUrl.replace(/\/+$/, '');
  const rpId = config?.rpId ?? readEnv(env, 'APPROVAL_RP_ID') ?? new URL(publicUrl).hostname;
  const dbPath = config?.dbPath ?? readEnv(env, 'DATABASE_PATH') ?? './.local-pasillo.db';

  let store: HarnessStore;
  let closeStore: (() => void) | undefined;
  if (config?.store) {
    store = config.store;
  } else {
    const sqliteStore = createSqliteHarnessStore(dbPath);
    store = sqliteStore;
    closeStore = () => sqliteStore.close();
  }

  const stableFxHmacSecret = readEnv(env, 'STABLEFX_HMAC_SECRET');
  const fxEnv: FxWorkerEnv = {
    ENVIRONMENT: readEnv(env, 'ENVIRONMENT') ?? 'development',
    STABLEFX_ENVIRONMENT: readEnv(env, 'STABLEFX_ENVIRONMENT'),
    STABLEFX_CHAIN_ID: readEnv(env, 'STABLEFX_CHAIN_ID'),
    STABLEFX_BASE_URL: readEnv(env, 'STABLEFX_BASE_URL'),
    STABLEFX_API_KEY: readEnv(env, 'STABLEFX_API_KEY'),
    STABLEFX_HMAC_SECRET: stableFxHmacSecret,
    STABLEFX_MOCK: readEnv(env, 'STABLEFX_MOCK'),
    STABLEFX_INSTITUTIONAL_KYB_APPROVED: readEnv(env, 'STABLEFX_INSTITUTIONAL_KYB_APPROVED'),
    STABLEFX_ALLOW_PRINCIPAL_FLOW: readEnv(env, 'STABLEFX_ALLOW_PRINCIPAL_FLOW'),
    ARC_FX_PAIRS_URL: readEnv(env, 'ARC_FX_PAIRS_URL'),
    ARC_DEX_API_URL: readEnv(env, 'ARC_DEX_API_URL'),
    ARC_DEX_API_KEY: readEnv(env, 'ARC_DEX_API_KEY'),
    ARC_RPC_URL: readEnv(env, 'ARC_RPC_URL'),
    ARC_SPONSOR_PRIVATE_KEY: readEnv(env, 'ARC_SPONSOR_PRIVATE_KEY'),
    CCTP_LIVE: readEnv(env, 'CCTP_LIVE'),
    IRIS_API_BASE_URL: readEnv(env, 'IRIS_API_BASE_URL'),
  };

  const fxApp = createFxApp({
    store,
    ...(stableFxHmacSecret ? { hmacSecret: stableFxHmacSecret } : {}),
    ...(config?.now ? { now: config.now } : {}),
    ...(config?.fetchImpl ? { fetchImpl: config.fetchImpl } : {}),
  });
  const fxService = toServiceFetcher(fxApp, fxEnv);

  const rampEnv: RampWorkerEnv = {
    ENVIRONMENT: readEnv(env, 'ENVIRONMENT') ?? 'development',
    CIRCLE_MINT_API_URL: readEnv(env, 'CIRCLE_MINT_API_URL'),
    CIRCLE_MINT_API_KEY: readEnv(env, 'CIRCLE_MINT_API_KEY'),
    CIRCLE_MINT_WALLET_ID: readEnv(env, 'CIRCLE_MINT_WALLET_ID'),
    CIRCLE_MINT_MOCK: readEnv(env, 'CIRCLE_MINT_MOCK'),
    BANK_MOCK: readEnv(env, 'BANK_MOCK'),
    PRODUBANCO_API_URL: readEnv(env, 'PRODUBANCO_API_URL'),
    PRODUBANCO_API_KEY: readEnv(env, 'PRODUBANCO_API_KEY'),
    PICHINCHA_API_URL: readEnv(env, 'PICHINCHA_API_URL'),
    PICHINCHA_API_KEY: readEnv(env, 'PICHINCHA_API_KEY'),
    DIDIT_API_KEY: readEnv(env, 'DIDIT_API_KEY'),
    DIDIT_WORKFLOW_ID: readEnv(env, 'DIDIT_WORKFLOW_ID'),
    DIDIT_WEBHOOK_SECRET: readEnv(env, 'DIDIT_WEBHOOK_SECRET'),
    DIDIT_MOCK: readEnv(env, 'DIDIT_MOCK'),
    STABLEFX_MOCK: readEnv(env, 'STABLEFX_MOCK'),
    FX: fxService,
  };

  const rampApp = createRampApp({
    ...(readEnv(env, 'DIDIT_WEBHOOK_SECRET')
      ? { diditWebhookSecret: readEnv(env, 'DIDIT_WEBHOOK_SECRET') }
      : {}),
    ...(config?.now ? { now: config.now } : {}),
  });
  const rampService = toServiceFetcher(rampApp, rampEnv);

  const whatsappAppSecret = readEnv(env, 'WHATSAPP_APP_SECRET');
  const whatsappVerifyToken = readEnv(env, 'WHATSAPP_VERIFY_TOKEN');
  const whatsappAccessToken = readEnv(env, 'WHATSAPP_ACCESS_TOKEN');
  const whatsappPhoneNumberId = readEnv(env, 'WHATSAPP_PHONE_NUMBER_ID');

  const approvalEnv: WalletApprovalEnv = {
    ENVIRONMENT: readEnv(env, 'ENVIRONMENT') ?? 'development',
    APPROVAL_ORIGIN: publicUrl,
    APPROVAL_RP_ID: rpId,
    STELLAR_LIVE_RPC: readEnv(env, 'STELLAR_LIVE_RPC'),
    STELLAR_SOROBAN_RPC_URL: readEnv(env, 'STELLAR_SOROBAN_RPC_URL'),
    STELLAR_SPONSOR_SECRET: readEnv(env, 'STELLAR_SPONSOR_SECRET'),
    OZ_CHANNELS_API_KEY: readEnv(env, 'OZ_CHANNELS_API_KEY'),
    OZ_CHANNELS_BASE_URL: readEnv(env, 'OZ_CHANNELS_BASE_URL'),
    OZ_CHANNELS_PLUGIN_ID: readEnv(env, 'OZ_CHANNELS_PLUGIN_ID'),
    FX: fxService,
    RAMP: rampService,
    WHATSAPP_ACCESS_TOKEN: whatsappAccessToken,
    WHATSAPP_PHONE_NUMBER_ID: whatsappPhoneNumberId,
    STABLEFX_HMAC_SECRET: stableFxHmacSecret,
  };

  const approvalApp = createWalletApprovalApp({
    store,
    origin: publicUrl,
    rpId,
    fxService,
    rampService,
    ...(config?.stellarAdapter ? { stellarAdapter: config.stellarAdapter } : {}),
    ...(whatsappAccessToken && whatsappPhoneNumberId
      ? {
          whatsappConfig: {
            whatsappAccessToken,
            whatsappPhoneNumberId,
          },
        }
      : {}),
    ...(config?.sendWhatsAppReceiptImpl
      ? { sendWhatsAppReceiptImpl: config.sendWhatsAppReceiptImpl }
      : {}),
    ...(config?.fetchImpl ? { fetchImpl: config.fetchImpl } : {}),
    ...(config?.now ? { now: config.now } : {}),
  });
  const approvalService = toServiceFetcher(approvalApp, approvalEnv);

  const apiEnv: ApiWorkerEnv = {
    APPROVAL: approvalService,
    APPROVAL_PUBLIC_URL: publicUrl,
    FX: fxService,
    RAMP: rampService,
    HARNESS_HMAC_SECRET: readEnv(env, 'HARNESS_HMAC_SECRET'),
    NEXT_PUBLIC_APP_URL: publicUrl,
    WHATSAPP_APP_SECRET: whatsappAppSecret,
    WHATSAPP_VERIFY_TOKEN: whatsappVerifyToken,
    WHATSAPP_ACCESS_TOKEN: whatsappAccessToken,
    WHATSAPP_PHONE_NUMBER_ID: whatsappPhoneNumberId,
    STELLAR_LIVE_RPC: readEnv(env, 'STELLAR_LIVE_RPC'),
    STELLAR_SOROBAN_RPC_URL: readEnv(env, 'STELLAR_SOROBAN_RPC_URL'),
    STELLAR_DEFAULT_TREASURY_ADDRESS: readEnv(env, 'STELLAR_DEFAULT_TREASURY_ADDRESS'),
    ARC_RPC_URL: readEnv(env, 'ARC_RPC_URL'),
    PASILLO_PASSKEY_ONBOARDING: readEnv(env, 'PASILLO_PASSKEY_ONBOARDING'),
  };

  const apiApp = createApiApp({
    store,
    appBaseUrl: publicUrl,
    approvalService,
    approvalPublicUrl: publicUrl,
    adapterConfig: {
      whatsappAppSecret,
      whatsappVerifyToken,
      whatsappAccessToken,
      whatsappPhoneNumberId,
    },
    ...(config?.stellarAdapter ? { stellarAdapter: config.stellarAdapter } : {}),
    ...(config?.dispatchOutboundWhatsApp !== undefined
      ? { dispatchOutboundWhatsApp: config.dispatchOutboundWhatsApp }
      : {}),
    ...(config?.sendWhatsAppReplyImpl
      ? { sendWhatsAppReplyImpl: config.sendWhatsAppReplyImpl }
      : {}),
    ...(config?.fetchImpl ? { fetchImpl: config.fetchImpl } : {}),
    ...(config?.now ? { now: config.now } : {}),
  });

  return {
    store,
    ...(closeStore ? { closeStore } : {}),
    dbPath,
    port,
    publicUrl,
    rpId,
    apiApp,
    approvalApp,
    fxApp,
    rampApp,
    async fetch(request: Request): Promise<Response> {
      const pathname = new URL(request.url).pathname;
      const target = resolveGatewayTarget(pathname);
      switch (target) {
        case 'approval':
          return approvalApp.fetch(request, approvalEnv);
        case 'fx':
          return fxApp.fetch(request, fxEnv);
        case 'ramp':
          return rampApp.fetch(request, rampEnv);
        case 'api':
          return apiApp.fetch(request, apiEnv);
      }
    },
  };
}

function summarizeAiStatus(env: Readonly<Record<string, string | undefined>>): string {
  const provider = readEnv(env, 'AI_PROVIDER') ?? 'mock';
  if (provider === 'mock') return 'simulated (mock)';
  const hasKey = Boolean(
    readEnv(env, 'GOOGLE_GENERATIVE_AI_API_KEY') ||
    readEnv(env, 'OPENAI_API_KEY') ||
    readEnv(env, 'ANTHROPIC_API_KEY')
  );
  return hasKey ? `live (${provider})` : `simulated (${provider}, no API key)`;
}

function summarizeStellarStatus(
  env: Readonly<Record<string, string | undefined>>,
  autoFundedPublicKey?: string
): string {
  const liveRpc = readEnv(env, 'STELLAR_LIVE_RPC') === 'true';
  if (!liveRpc) return 'simulated (deterministic)';
  if (readEnv(env, 'OZ_CHANNELS_API_KEY')) return 'live (Soroban RPC + OZ Channels)';
  if (autoFundedPublicKey) {
    return `live (Soroban RPC + Friendbot sponsor ${autoFundedPublicKey.slice(0, 8)}...)`;
  }
  if (readEnv(env, 'STELLAR_SPONSOR_SECRET')) return 'live (Soroban RPC + sponsor key)';
  return 'live (Soroban RPC, no relayer)';
}

function summarizeArcStatus(env: Readonly<Record<string, string | undefined>>): string {
  const liveCctp = readEnv(env, 'CCTP_LIVE') === 'true';
  const hasArcSponsor = Boolean(readEnv(env, 'ARC_SPONSOR_PRIVATE_KEY'));
  const hasDex = Boolean(readEnv(env, 'ARC_DEX_API_URL'));
  if (!liveCctp && !hasDex) return 'simulated (Iris + RFQ)';
  const parts: string[] = [];
  if (liveCctp) parts.push(hasArcSponsor ? 'live Iris + Arc sponsor' : 'live Iris');
  if (hasDex) parts.push('live Arc DEX');
  return parts.join(', ');
}

function summarizeRampStatus(env: Readonly<Record<string, string | undefined>>): string {
  const liveCircle = readEnv(env, 'CIRCLE_MINT_MOCK') === 'false';
  const liveBank = readEnv(env, 'BANK_MOCK') === 'false';
  const liveDidit =
    readEnv(env, 'DIDIT_MOCK') === 'false' || Boolean(readEnv(env, 'DIDIT_API_KEY'));
  if (!liveCircle && !liveBank && !liveDidit) return 'simulated (Produbanco/Pichincha + Didit)';
  const active = [
    liveCircle ? 'Circle Mint' : null,
    liveBank ? 'Ecuador Bank' : null,
    liveDidit ? 'Didit KYC' : null,
  ].filter(Boolean);
  return `live (${active.join(', ')})`;
}

async function autoFundDisposableTestnetSponsor(): Promise<{
  readonly publicKey: string;
  readonly secret: string;
}> {
  const keypair = Keypair.random();
  const publicKey = keypair.publicKey();
  const res = await fetch(`https://friendbot.stellar.org?addr=${encodeURIComponent(publicKey)}`, {
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`Friendbot failed to fund disposable sponsor ${publicKey}: HTTP ${res.status}`);
  }
  return { publicKey, secret: keypair.secret() };
}

async function main(): Promise<void> {
  const runtimeEnv: Record<string, string | undefined> = { ...process.env };
  let autoFundedPublicKey: string | undefined;

  const shouldAutoFund =
    readEnv(runtimeEnv, 'STELLAR_LIVE_RPC') === 'true' &&
    readEnv(runtimeEnv, 'STELLAR_AUTO_FUND_SPONSOR') === 'true' &&
    !readEnv(runtimeEnv, 'STELLAR_SPONSOR_SECRET') &&
    !readEnv(runtimeEnv, 'OZ_CHANNELS_API_KEY');

  if (shouldAutoFund) {
    const sponsor = await autoFundDisposableTestnetSponsor();
    runtimeEnv['STELLAR_SPONSOR_SECRET'] = sponsor.secret;
    autoFundedPublicKey = sponsor.publicKey;
  }

  const gateway = createUnifiedPasilloGateway({ env: runtimeEnv });
  const server = Bun.serve({
    port: gateway.port,
    fetch: gateway.fetch,
  });

  const waLive = Boolean(
    readEnv(runtimeEnv, 'WHATSAPP_APP_SECRET') &&
    readEnv(runtimeEnv, 'WHATSAPP_ACCESS_TOKEN') &&
    readEnv(runtimeEnv, 'WHATSAPP_PHONE_NUMBER_ID')
  );

  const rows: ReadonlyArray<readonly [string, string]> = [
    ['Public URL', gateway.publicUrl],
    ['Listen', `http://localhost:${server.port}`],
    ['Meta Webhook', `${gateway.publicUrl}/v1/channels/whatsapp/webhook`],
    ['WebAuthn rpId', gateway.rpId],
    ['SQLite DB', gateway.dbPath],
    ['WhatsApp', waLive ? 'live (Meta Cloud API)' : 'simulated (credentials unset)'],
    ['AI', summarizeAiStatus(runtimeEnv)],
    ['Stellar', summarizeStellarStatus(runtimeEnv, autoFundedPublicKey)],
    ['Iris / Arc', summarizeArcStatus(runtimeEnv)],
    ['Ecuador Ramp', summarizeRampStatus(runtimeEnv)],
  ];

  console.log('\nPasillo unified gateway running\n');
  for (const [label, value] of rows) {
    console.log(`  ${label.padEnd(14)} ${value}`);
  }
  console.log('');
}

if (import.meta.main) {
  await main();
}
