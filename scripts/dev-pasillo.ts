import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { Keypair } from '@stellar/stellar-sdk';
import { createD1HarnessStore, type D1DatabaseLike, type HarnessStore } from '@stellar-whatsapp/db';
import { createSqliteHarnessStore } from '@stellar-whatsapp/db/sqlite';
import { whatsappNumber } from '@stellar-whatsapp/i18n';
import { type ModelConfig, resolveLanguageModel } from '@stellar-whatsapp/intelligence';
import { createArcSubmitter } from '@stellar-whatsapp/wallet-evm';
import type { StellarWalletAdapter } from '@stellar-whatsapp/wallet-stellar';
import type { sendWhatsAppCloudReply, sendWhatsAppTextReceipt } from '@stellar-whatsapp/whatsapp';
import { type ApiWorkerEnv, createApiApp } from '../apps/api/src/app';
import { parseLiveRpcFlag } from '../apps/api/src/balances';
import { canRelay, stellarNetwork, stellarRpcOptions } from '../apps/api/src/chain-config';
import { publicOrigin, relyingPartyId } from '../apps/api/src/public-origin';
import { getRampHealthPayload } from '../apps/api/src/ramp/routes';
import { walletSessionConfig } from '../apps/api/src/wallet-session';
import {
  mergeEnvWithAliases,
  planWorkerSecrets,
  WORKER_SECRET_SPECS,
} from './sync-cloudflare-secrets';

export interface UnifiedPasilloGatewayConfig {
  readonly store?: HarnessStore & { readonly d1?: D1DatabaseLike };
  readonly d1?: D1DatabaseLike;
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
  readonly modelConfig?: ModelConfig;
}

export interface UnifiedPasilloGateway {
  readonly store: HarnessStore;
  readonly closeStore?: () => void;
  readonly dbPath: string;
  readonly port: number;
  readonly publicUrl: string;
  readonly rpId: string;
  readonly apiApp: ReturnType<typeof createApiApp>;
  readonly configuration: Readonly<Record<string, string>>;
  readonly fetch: (request: Request) => Promise<Response>;
}

function parsePositivePort(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65_535) return undefined;
  return parsed;
}

const publicDir = join(import.meta.dir, '../apps/api/public');
const icons = /^\/(?:favicon\.ico|(?:apple-touch-icon|favicon-\d+|icon-\d+)\.png)$/;
const bundles = /^\/wallet\/(?:app\.(?:js|css)|flight\.js)$/;
const media =
  /^\/wallet\/(?:media\/[a-z0-9-]+\.(?:mp4|png|svg|webp)|fonts\/[a-z0-9-]+\.woff2|banknotes\/[A-Z]{2,3}\.(?:svg|webp))$/;

function missingAsset() {
  return new Response('Not Found', { status: 404 });
}

async function builtAsset(request: Request, internal = false): Promise<Response> {
  const { pathname } = new URL(request.url);
  const shell = internal && pathname === '/wallet/';
  if (!shell && !icons.test(pathname) && !bundles.test(pathname) && !media.test(pathname))
    return missingAsset();
  const path = join(publicDir, shell ? 'wallet/index.html' : pathname);
  if ((await realpath(path).catch(() => null)) !== path) return missingAsset();
  const file = Bun.file(path);
  if (!(await file.exists())) return missingAsset();
  const headers = new Headers({
    'content-type': file.type,
    'content-length': String(file.size),
    'cache-control': 'no-cache',
    'content-security-policy': "default-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    'x-content-type-options': 'nosniff',
    'accept-ranges': 'bytes',
  });
  if (request.method === 'HEAD') return new Response(null, { headers });
  const range = request.headers.get('range')?.match(/^bytes=(\d*)-(\d*)$/i);
  if (!range || (!range[1] && !range[2]) || request.headers.has('if-range'))
    return new Response(file, { headers });
  const start = range[1] ? Number(range[1]) : Math.max(0, file.size - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(file.size - 1, Number(range[2])) : file.size - 1;
  if (start > end) {
    headers.set('content-range', 'bytes */' + file.size);
    headers.set('content-length', '0');
    return new Response(null, { status: 416, headers });
  }
  headers.set('content-range', `bytes ${start}-${end}/${file.size}`);
  headers.set('content-length', String(end - start + 1));
  return new Response(file.slice(start, end + 1), { status: 206, headers });
}

export function createUnifiedPasilloGateway(
  config?: UnifiedPasilloGatewayConfig
): UnifiedPasilloGateway {
  const env = mergeEnvWithAliases([config?.env ?? process.env]);
  const spec = WORKER_SECRET_SPECS.find((s) => s.workerName === 'stellar-whatsapp-api');
  if (!spec) throw new Error('Missing API Worker configuration.');
  const { payload } = planWorkerSecrets(spec, env);
  const port = config?.port ?? parsePositivePort(env.PORT) ?? 8787;
  const publicUrl = publicOrigin(
    config?.publicUrl ??
      env.PASILLO_PUBLIC_URL ??
      env.PASILLO_WALLET_ORIGIN ??
      env.APPROVAL_ORIGIN ??
      env.APPROVAL_PUBLIC_URL ??
      env.NEXT_PUBLIC_APP_URL ??
      `http://localhost:${port}`,
    env.ENVIRONMENT === 'production'
  );
  if (!publicUrl) throw new Error('Set a valid Pasillo origin. Use HTTPS outside localhost.');
  const rpId = relyingPartyId(publicUrl, config?.rpId ?? env.APPROVAL_RP_ID);
  const dbPath = config?.dbPath ?? env.DATABASE_PATH ?? './.local-pasillo.db';
  const walletLimits = env.WALLET_LIMITS ? JSON.parse(env.WALLET_LIMITS) : undefined;

  if (config?.store?.d1 && config.d1 && config.store.d1 !== config.d1)
    throw new Error('The wallet and store must share one database.');
  let d1 = config?.store?.d1 ?? config?.d1;
  let store: HarnessStore;
  let closeStore: (() => void) | undefined;
  if (config?.store) store = config.store;
  else if (d1) store = createD1HarnessStore(d1);
  else {
    const sqlite = createSqliteHarnessStore(dbPath);
    store = sqlite;
    d1 = sqlite.d1;
    closeStore = sqlite.close;
  }
  const apiEnv: ApiWorkerEnv = {
    ...payload,
    DB: d1,
    ASSETS: { fetch: (request) => builtAsset(request, true) },
    ENVIRONMENT: env.ENVIRONMENT ?? 'development',
    WALLET_LIMITS: walletLimits,
    PASILLO_WALLET_ORIGIN: publicUrl,
    PASILLO_WHATSAPP_NUMBER: env.PASILLO_WHATSAPP_NUMBER,
    APPROVAL_ORIGIN: publicUrl,
    APPROVAL_RP_ID: rpId,
    APPROVAL_PUBLIC_URL: publicUrl,
    NEXT_PUBLIC_APP_URL: publicUrl,
    WHATSAPP_FLOW_WALLET_SEND_ID: env.WHATSAPP_FLOW_WALLET_SEND_ID,
    WHATSAPP_FLOW_FX_ID: env.WHATSAPP_FLOW_FX_ID,
    WHATSAPP_FLOW_MODE: env.WHATSAPP_FLOW_MODE,
    STELLAR_LIVE_RPC: env.STELLAR_LIVE_RPC,
    STELLAR_NETWORK: env.STELLAR_NETWORK,
    STELLAR_SOROBAN_RPC_URL: env.STELLAR_SOROBAN_RPC_URL,
    STELLAR_HORIZON_URL: env.STELLAR_HORIZON_URL,
    STELLAR_RAVEN_MCP_URL: env.STELLAR_RAVEN_MCP_URL,
    STELLAR_DEFAULT_TREASURY_ADDRESS: env.STELLAR_DEFAULT_TREASURY_ADDRESS,
    OZ_CHANNELS_BASE_URL: env.OZ_CHANNELS_BASE_URL,
    OZ_CHANNELS_PLUGIN_ID: env.OZ_CHANNELS_PLUGIN_ID,
    STABLEFX_ENVIRONMENT: env.STABLEFX_ENVIRONMENT,
    STABLEFX_CHAIN_ID: env.STABLEFX_CHAIN_ID,
    STABLEFX_BASE_URL: env.STABLEFX_BASE_URL,
    STABLEFX_INSTITUTIONAL_KYB_APPROVED: env.STABLEFX_INSTITUTIONAL_KYB_APPROVED,
    STABLEFX_ALLOW_PRINCIPAL_FLOW: env.STABLEFX_ALLOW_PRINCIPAL_FLOW,
    ARC_RPC_URL: env.ARC_RPC_URL,
    CCTP_LIVE: env.CCTP_LIVE,
    STELLAR_ALLOW_CCTP_CONTRACTS: env.STELLAR_ALLOW_CCTP_CONTRACTS,
    IRIS_API_BASE_URL: env.IRIS_API_BASE_URL,
    LIFI_API_URL: env.LIFI_API_URL,
    LIFI_ENABLED: env.LIFI_ENABLED,
    REFERRAL_REWARD_CENTS: env.REFERRAL_REWARD_CENTS,
    DIDIT_CALLBACK_URL: env.DIDIT_CALLBACK_URL,
    DIDIT_TX_MONITORING: env.DIDIT_TX_MONITORING,
    PASILLO_PASSKEY_ONBOARDING: env.PASILLO_PASSKEY_ONBOARDING,
    MEMORY_BRAIN_URL: env.MEMORY_BRAIN_URL,
    AI_PROVIDER: env.AI_PROVIDER,
    AI_DEFAULT_MODEL: env.AI_DEFAULT_MODEL,
    GOOGLE_VISION_MODEL: env.GOOGLE_VISION_MODEL,
    OPENAI_VISION_MODEL: env.OPENAI_VISION_MODEL,
    POSTHOG_HOST: env.POSTHOG_HOST,
  };

  const modelConfig = {
    env: {
      AI_PROVIDER: apiEnv.AI_PROVIDER,
      AI_DEFAULT_MODEL: apiEnv.AI_DEFAULT_MODEL,
      GOOGLE_GENERATIVE_AI_API_KEY: apiEnv.GOOGLE_GENERATIVE_AI_API_KEY,
      OPENAI_API_KEY: apiEnv.OPENAI_API_KEY,
      ANTHROPIC_API_KEY: apiEnv.ANTHROPIC_API_KEY,
    },
    ...config?.modelConfig,
  };
  const apiApp = createApiApp({
    store,
    appBaseUrl: publicUrl,
    approvalPublicUrl: publicUrl,
    approvalRpId: rpId,
    modelConfig,
    stellarAdapter: config?.stellarAdapter,
    dispatchOutboundWhatsApp: config?.dispatchOutboundWhatsApp,
    sendWhatsAppReplyImpl: config?.sendWhatsAppReplyImpl,
    sendWhatsAppReceiptImpl: config?.sendWhatsAppReceiptImpl,
    fetchImpl: config?.fetchImpl,
    now: config?.now,
  });
  apiApp.get('*', (c) => builtAsset(c.req.raw));

  return {
    store,
    ...(closeStore ? { closeStore } : {}),
    dbPath,
    port,
    publicUrl,
    rpId,
    apiApp,
    configuration: gatewayConfiguration(apiEnv, modelConfig),
    fetch(request: Request): Promise<Response> {
      return Promise.resolve(apiApp.fetch(request, apiEnv));
    },
  };
}

function configured(value: unknown) {
  return value ? 'configured' : 'unavailable';
}

function check(resolve: () => string) {
  try {
    return resolve();
  } catch {
    return 'unavailable';
  }
}

function gatewayConfiguration(env: ApiWorkerEnv, model: ModelConfig) {
  const ramp = getRampHealthPayload(env);
  return {
    'Wallet sessions': check(() => configured(walletSessionConfig(env))),
    'WhatsApp links': configured(whatsappNumber(env.PASILLO_WHATSAPP_NUMBER)),
    WhatsApp: configured(
      env.WHATSAPP_APP_SECRET &&
        env.WHATSAPP_VERIFY_TOKEN &&
        env.WHATSAPP_ACCESS_TOKEN &&
        env.WHATSAPP_PHONE_NUMBER_ID
    ),
    AI: check(() => 'configured (' + resolveLanguageModel(model).provider + ')'),
    'Stellar RPC': check(() => {
      if (parseLiveRpcFlag(env.STELLAR_LIVE_RPC) === false) return 'disabled';
      const network = stellarNetwork(env);
      stellarRpcOptions(network, env.STELLAR_SOROBAN_RPC_URL);
      return 'enabled (' + network + ')';
    }),
    'Stellar relay': check(() => configured(canRelay(env, stellarNetwork(env)))),
    'Arc submitter': check(() =>
      configured(
        createArcSubmitter({
          url: env.ARC_SUBMITTER_URL ?? '',
          token: env.ARC_SUBMITTER_TOKEN ?? '',
        })
      )
    ),
    'Goldsky webhook': configured(env.GOLDSKY_WEBHOOK_SECRET),
    'Stellar webhook': configured(env.STELLAR_WEBHOOK_SECRET),
    'Relay receipts': configured(env.TRANSACTION_RECEIPT_SECRET),
    'SEP-24': configured(ramp.sep24AnchorsEnabled),
    MoneyGram: configured(ramp.moneyGramReady),
    Didit: configured(ramp.diditReady),
    'Durable Objects':
      'unavailable (wallet and MCP updates, merchant report schedules, claim returns)',
    'Avatar uploads': 'require Worker Images',
  };
}

async function autoFundDisposableTestnetSponsor(): Promise<string> {
  const keypair = Keypair.random();
  const res = await fetch(
    `https://friendbot.stellar.org?addr=${encodeURIComponent(keypair.publicKey())}`,
    {
      signal: AbortSignal.timeout(15_000),
    }
  );
  if (!res.ok) throw new Error(`Testnet sponsor funding failed. HTTP ${res.status}.`);
  return keypair.secret();
}

async function main(): Promise<void> {
  const env = mergeEnvWithAliases([process.env]);
  if (
    env.ENVIRONMENT !== 'production' &&
    env.STELLAR_NETWORK === 'stellar-testnet' &&
    env.STELLAR_LIVE_RPC === 'true' &&
    env.STELLAR_AUTO_FUND_SPONSOR === 'true' &&
    !env.STELLAR_SPONSOR_SECRET &&
    !env.OZ_CHANNELS_API_KEY
  ) {
    env.STELLAR_SPONSOR_SECRET = await autoFundDisposableTestnetSponsor();
  }

  const gateway = createUnifiedPasilloGateway({ env });
  const server = Bun.serve({
    port: gateway.port,
    fetch: gateway.fetch,
  });
  const rows: ReadonlyArray<readonly [string, string]> = [
    ['Listen', `http://localhost:${server.port}`],
    ['Wallet', `${gateway.publicUrl}/wallet/`],
    ['MCP', `${gateway.publicUrl}/mcp`],
    ['Meta webhook', `${gateway.publicUrl}/v1/channels/whatsapp/webhook`],
    ['WebAuthn rpId', gateway.rpId],
    ['SQLite DB', gateway.dbPath],
    ...Object.entries(gateway.configuration),
  ];
  console.log('\nPasillo local gateway. Provider connections have not been tested.\n');
  for (const [label, value] of rows) {
    console.log(`  ${label.padEnd(16)} ${value}`);
  }
  console.log('');
}

if (import.meta.main) {
  await main();
}
