import { Keypair } from '@stellar/stellar-sdk';
import { Database } from 'bun:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  loadMergedSecretEnv,
  reusedSecrets,
  planWorkerSecrets,
  WORKER_SECRET_SPECS,
} from './sync-cloudflare-secrets';
import { recurringHandler } from './check-event-driven';
import {
  stellarReceiptAccounts,
  resolveStellarClaimEscrowAddress,
  listStellarYieldVaults,
} from '../packages/wallet-stellar/src';
import { institutionalBrokerUrl, validateArcContractAddress } from '../apps/api/src/fx/stablefx';
import { parseArcSponsorPrivateKey } from '../apps/api/src/fx/routes';
import {
  axelarGasLimit,
  layerZeroQuoteEndpoint,
  supportedTreasuryRoutes,
} from '../apps/api/src/treasury-submission';
import { moneyGramClientToml, rampConfig } from '../apps/api/src/ramp/provider';
import { cashCorridors, cashMarkets } from '../apps/api/src/ramp/estimate';
import { templateConfig } from '../apps/api/src/whatsapp-template';
import { fxAlertConfig } from '../apps/api/src/fx/alerts';
import { walletPolicy } from '../apps/api/src/approval/limits';

const root = resolve(import.meta.dir, '..');
const services = ['api', 'memory', 'web'] as const;
type Service = (typeof services)[number];
type Network = 'mainnet' | 'testnet';
type Config = {
  vars: Record<string, unknown>;
  durable_objects?: { bindings: { name: string; class_name: string }[] };
  d1_databases?: { binding: string; migrations_dir: string }[];
  triggers?: { crons?: readonly string[] };
  services?: { binding: string }[];
  assets?: { binding?: string };
  images?: { binding?: string };
  ratelimits?: { name: string }[];
};
type Deployment = Record<Service, Config>;
type Names = Record<Service, ReadonlySet<string>>;
type Report = Array<{ feature: string; issues: string[] }>;

function configPath(service: Service) {
  return resolve(root, 'apps', service, 'wrangler.jsonc');
}
export function deployment(): Deployment {
  const config = (name: Service) => {
    const raw = Bun.JSONC.parse(readFileSync(configPath(name), 'utf8')) as Config;
    return { ...raw, vars: raw.vars ?? {} };
  };
  return { api: config('api'), memory: config('memory'), web: config('web') };
}

const schemaQuery = `SELECT 'column ' || s.name || '.' || p.name AS label,
  p.type || '/' || p.[notnull] || '/' || p.pk AS definition
  FROM sqlite_schema s, pragma_table_info(s.name) p
  WHERE s.type='table' AND s.name NOT LIKE 'sqlite_%' AND s.name NOT LIKE '_cf_%' AND s.name <> 'd1_migrations'
  UNION ALL SELECT 'index ' || name, sql FROM sqlite_schema WHERE type='index' AND sql IS NOT NULL`;

function schemaMap(rows: unknown[]) {
  const result = new Map<string, string>();
  for (const value of rows) {
    const row = value as Record<string, unknown>;
    if (typeof row.label !== 'string' || typeof row.definition !== 'string')
      throw Error('Invalid D1 schema response.');
    result.set(row.label, row.definition.replace(/\s+/g, ' ').trim());
  }
  return result;
}

function migrationPlan(applied: readonly string[]) {
  const db = deployment().api.d1_databases?.find((binding) => binding.binding === 'DB');
  if (!db) throw Error('The API needs the DB binding.');
  const dir = resolve(configPath('api'), '..', db.migrations_dir);
  const files = readdirSync(dir)
    .filter((name) => name.endsWith('.sql'))
    .sort();
  if (applied.some((name, i) => files[i] !== name))
    throw Error('Remote migration history diverges from this checkout. Check the target database.');
  const local = new Database(':memory:');
  try {
    local.run('PRAGMA foreign_keys=ON');
    const atHead = () => schemaMap(local.query(schemaQuery).all());
    let recorded = atHead();
    for (const [index, file] of files.entries()) {
      try {
        local.transaction(() => local.run(readFileSync(resolve(dir, file), 'utf8')))();
        if (index + 1 === applied.length) recorded = atHead();
      } catch {
        throw Error('Failed to rebuild ' + file);
      }
    }
    if (
      local.query('PRAGMA foreign_key_check').all().length ||
      local.query('PRAGMA quick_check').values()[0]?.[0] !== 'ok'
    )
      throw Error('Database consistency check failed.');
    return {
      history: { applied: applied.length, pending: files.slice(applied.length) },
      recorded,
      latest: atHead(),
    };
  } finally {
    local.close();
  }
}

export function checkMigrations(applied: readonly string[]) {
  return migrationPlan(applied).history;
}

const dataChecks = [
  [
    'referrals.referred_customer_id',
    'referred_customer_id IS NOT NULL GROUP BY referred_customer_id HAVING count(*)>1',
    'idx_referrals_referred_unique',
  ],
  ['fx_conversions.payload_json', 'NOT json_valid(payload_json)'],
  ['wallet_approval_sessions.prepared_json', 'NOT json_valid(prepared_json)'],
  [
    'wallet_approval_sessions.execution_result_json',
    'execution_result_json IS NOT NULL AND NOT json_valid(execution_result_json)',
  ],
  ['merchant_charges.metadata_json', 'NOT json_valid(metadata_json)'],
  [
    'claimable_payment_links.tx_hash',
    'tx_hash IS NOT NULL GROUP BY lower(tx_hash) HAVING count(*)>1',
    'idx_claim_funding',
  ],
  [
    'claimable_payment_links.claim_tx_hash',
    'claim_tx_hash IS NOT NULL GROUP BY lower(claim_tx_hash) HAVING count(*)>1',
    'idx_claim_payout',
  ],
  [
    'merchant_charges.tx_hash',
    'tx_hash IS NOT NULL GROUP BY lower(tx_hash) HAVING count(*)>1',
    'idx_merchant_payment_tx',
  ],
  [
    'merchant_charges.refund_tx_hash',
    'refund_tx_hash IS NOT NULL GROUP BY lower(refund_tx_hash) HAVING count(*)>1',
    'idx_merchant_refund_tx',
  ],
  [
    'merchant_charges.parent_static_charge_id',
    `parent_static_charge_id IS NOT NULL AND
    CASE WHEN json_valid(metadata_json) THEN json_extract(metadata_json,'$.paymentReceipt.intentId') END IS NOT NULL
    GROUP BY parent_static_charge_id,json_extract(metadata_json,'$.paymentReceipt.intentId') HAVING count(*)>1`,
    'idx_merchant_static_intent',
  ],
  [
    'treasury_transfers.source_tx_hash',
    'source_tx_hash IS NOT NULL GROUP BY source_chain,source_tx_hash HAVING count(*)>1',
    'idx_treasury_source_tx',
  ],
  [
    'treasury_transfers.destination_tx_hash',
    'destination_tx_hash IS NOT NULL GROUP BY destination_chain,destination_tx_hash HAVING count(*)>1',
    'idx_treasury_destination_tx',
  ],
] as const;

export async function readDatabaseIssues(
  applied: readonly string[],
  read: (query: string) => Promise<unknown[]>
) {
  const { recorded, latest } = migrationPlan(applied);
  const actual = schemaMap(await read(schemaQuery));
  const issues: string[] = [];
  for (const [label, expected] of recorded) {
    if (!actual.has(label)) issues.push('missing ' + label);
    else if (actual.get(label) !== expected) issues.push('changed ' + label);
  }
  for (const label of latest.keys()) {
    if (!recorded.has(label) && actual.has(label)) issues.push('pending ' + label);
  }
  if (issues.some((issue) => issue.includes(' column '))) return issues;
  const checks = dataChecks.filter(
    ([column, , index]) =>
      recorded.has('column ' + column) && (!index || !actual.has('index ' + index))
  );
  if (!checks.length) return issues;
  const fields = checks.map(
    ([column, where, index]) =>
      `EXISTS(SELECT 1 FROM ${column.split('.')[0]} WHERE ${where}) AS "${index ?? column}"`
  );
  const [result] = (await read('SELECT ' + fields.join(', '))) as Record<string, unknown>[];
  for (const [column, , index] of checks) {
    const label = index ?? column;
    if (result?.[label] === 1) issues.push(label);
    else if (result?.[label] !== 0) throw Error('Incomplete D1 preflight.');
  }
  return issues;
}

export function evaluateRelease(
  profile: Deployment,
  target: Network,
  keys: Names,
  localSecrets?: Readonly<Record<string, string>>
): Report {
  const report: Report = [];
  const vars = profile.api.vars;
  const required = (feature: string, names: readonly string[], service: Service = 'api') => {
    const issues = names.filter(
      (key) => !keys[service].has(key) && !String(profile[service].vars[key] ?? '').trim()
    );
    report.push({ feature, issues });
    return issues;
  };
  const values: Record<string, string> = {
    ...Object.fromEntries(
      Object.entries(vars).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string'
      )
    ),
    ...localSecrets,
  };
  const text = (key: string) => values[key]?.trim() ?? '';
  const has = (key: string) => !!text(key) || keys.api.has(key);
  const production = target === 'mainnet';
  const network = required('Network', []);
  if (text('ENVIRONMENT') !== 'production') network.push('ENVIRONMENT');
  if (text('STELLAR_NETWORK') !== 'stellar-' + target) network.push('STELLAR_NETWORK');
  if (text('STELLAR_LIVE_RPC') !== 'true') network.push('STELLAR_LIVE_RPC');
  if (text('STABLEFX_CHAIN_ID') !== (production ? '5042' : '5042002'))
    network.push('STABLEFX_CHAIN_ID');
  if (
    text('STABLEFX_ENVIRONMENT') &&
    text('STABLEFX_ENVIRONMENT') !== (production ? 'production' : 'sandbox')
  )
    network.push('STABLEFX_ENVIRONMENT');
  for (const key of [
    'STELLAR_SOROBAN_RPC_URL',
    'STELLAR_HORIZON_URL',
    'ARC_RPC_URL',
    'STABLEFX_BASE_URL',
    'OZ_CHANNELS_BASE_URL',
    'LIFI_API_URL',
    'ARC_DEX_API_URL',
    'ARC_FX_PAIRS_URL',
    'ARC_SUBMITTER_URL',
    'RAMP_AUTH_URL',
    'RAMP_CALLBACK_ORIGIN',
    'IRIS_API_BASE_URL',
  ]) {
    const url = text(key);
    if (
      url &&
      (!url.startsWith('https://') ||
        !URL.canParse(url) ||
        Boolean(new URL(url).username || new URL(url).password || new URL(url).hash) ||
        (production && /sandbox|testnet/i.test(url)))
    )
      network.push(key);
  }
  const policy = walletPolicy({ ENVIRONMENT: 'production', WALLET_LIMITS: vars.WALLET_LIMITS });
  if (!policy.maxDailyVolumeCents) network.push('WALLET_LIMITS');
  const events = required('Event delivery', []);
  for (const service of services)
    if (profile[service].triggers?.crons?.length) events.push(service + '.triggers.crons');
  const objects = profile.api.durable_objects?.bindings ?? [];
  for (const [name, kind] of Object.entries({
    WALLET_EVENTS: 'WalletEvents',
    PAYMENT_CHECKS: 'PaymentChecks',
    MERCHANT_REPORTS: 'MerchantReports',
    MERCHANT_CALLBACKS: 'MerchantCallbacks',
    CLAIM_RETURNS: 'ClaimReturns',
  })) {
    if (!objects.some((binding) => binding.name === name && binding.class_name === kind))
      events.push(name);
  }
  if (!profile.api.d1_databases?.some((db) => db.binding === 'DB')) events.push('DB');
  if (profile.api.assets?.binding !== 'ASSETS') events.push('ASSETS');
  if (profile.api.images?.binding !== 'IMAGES') events.push('IMAGES');
  if (!profile.api.ratelimits?.some((limit) => limit.name === 'REQUEST_LIMITS'))
    events.push('REQUEST_LIMITS');
  required('Payment events', [
    'GOLDSKY_WEBHOOK_SECRET',
    'STELLAR_WEBHOOK_SECRET',
    'TRANSACTION_RECEIPT_SECRET',
  ]);
  const codes = required('Wallet and WhatsApp', [
    'AUTH_SESSION_SECRET',
    'HARNESS_HMAC_SECRET',
    'WHATSAPP_PHONE_NUMBER_ID',
    'WHATSAPP_VERIFY_TOKEN',
    'WHATSAPP_APP_SECRET',
    'WHATSAPP_ACCESS_TOKEN',
  ]);
  if (!/^\+?[1-9]\d{7,14}$/.test(text('PASILLO_WHATSAPP_NUMBER')))
    codes.push('PASILLO_WHATSAPP_NUMBER');
  const origin = text('PASILLO_WALLET_ORIGIN');
  const passkeys = required('Passkeys', []);
  if (!URL.canParse(origin) || new URL(origin).origin !== origin || !origin.startsWith('https://'))
    passkeys.push('PASILLO_WALLET_ORIGIN');
  if (
    !origin ||
    !text('APPROVAL_RP_ID') ||
    !URL.canParse(origin) ||
    new URL(origin).hostname !== text('APPROVAL_RP_ID')
  )
    passkeys.push('APPROVAL_RP_ID');
  for (const key of ['APPROVAL_ORIGIN', 'APPROVAL_PUBLIC_URL'])
    if (text(key) !== origin) passkeys.push(key);
  const desk = required('Desk', ['HARNESS_HMAC_SECRET'], 'web');
  if (!origin || profile.web.vars.NEXT_PUBLIC_MCP_URL !== origin + '/mcp')
    desk.push('NEXT_PUBLIC_MCP_URL');
  const relay = required('Stellar relay', []);
  if (
    production &&
    (has('OZ_CHANNELS_API_KEY') || has('CHANNELS_API_KEY')) &&
    !has('OZ_CHANNELS_BASE_URL')
  )
    relay.push('OZ_CHANNELS_BASE_URL');
  if (!['CHANNELS_API_KEY', 'OZ_CHANNELS_API_KEY', 'STELLAR_SPONSOR_SECRET'].some(has))
    relay.push('OZ_CHANNELS_API_KEY or STELLAR_SPONSOR_SECRET');
  const receiptChecks = required('Stellar sponsor receipts', []);
  const directSponsor =
    has('STELLAR_SPONSOR_SECRET') && !has('OZ_CHANNELS_API_KEY') && !has('CHANNELS_API_KEY');
  const sponsorList = text('STELLAR_RECEIPT_ACCOUNTS');
  const requireReceipts = directSponsor || has('STELLAR_CLAIM_ESCROW_SECRET');
  if (requireReceipts && !has('STELLAR_RECEIPT_ACCOUNTS'))
    receiptChecks.push('STELLAR_RECEIPT_ACCOUNTS');
  let subscribers: string[] = [];
  if (sponsorList) {
    try {
      subscribers = stellarReceiptAccounts(sponsorList);
      if (directSponsor && text('STELLAR_SPONSOR_SECRET')) {
        try {
          const sponsor = Keypair.fromSecret(text('STELLAR_SPONSOR_SECRET'));
          if (!subscribers.includes(sponsor.publicKey()))
            receiptChecks.push('STELLAR_RECEIPT_ACCOUNTS');
        } catch {
          receiptChecks.push('STELLAR_SPONSOR_SECRET');
        }
      }
    } catch {
      receiptChecks.push('STELLAR_RECEIPT_ACCOUNTS');
    }
  }
  const languageKeys: Record<string, string> = {
    google: 'GOOGLE_GENERATIVE_AI_API_KEY',
    openai: 'OPENAI_API_KEY',
    anthropic: 'ANTHROPIC_API_KEY',
  };
  const ai = required('WhatsApp AI', [
    'AI_DEFAULT_MODEL',
    languageKeys[text('AI_PROVIDER')] ?? 'AI_PROVIDER',
  ]);
  if (!Object.hasOwn(languageKeys, text('AI_PROVIDER')) && !ai.includes('AI_PROVIDER'))
    ai.push('AI_PROVIDER');
  const memory = required(
    'Memory',
    ['MEMORY_API_KEY', 'MEMORY_HMAC_SECRET', 'MEMORY_ENCRYPTION_KEY'],
    'memory'
  );
  const vaultKey = localSecrets?.MEMORY_ENCRYPTION_KEY?.trim();
  if (vaultKey !== undefined && !/^(?!0{64}$)[0-9a-f]{64}$/i.test(vaultKey))
    memory.push('MEMORY_ENCRYPTION_KEY');
  if (!profile.api.services?.some((v) => v.binding === 'MEMORY')) memory.push('MEMORY');
  required('Memory client', ['MEMORY_API_KEY', 'MEMORY_HMAC_SECRET']);
  required('Identity verification', ['DIDIT_API_KEY', 'DIDIT_WORKFLOW_ID', 'DIDIT_WEBHOOK_SECRET']);
  const claims = required('Payment links and returns', ['STELLAR_CLAIM_ESCROW_SECRET']);
  if (text('STELLAR_CLAIM_ESCROW_SECRET')) {
    try {
      const address = resolveStellarClaimEscrowAddress(values);
      if (
        subscribers.length &&
        address &&
        !subscribers.includes(address) &&
        !receiptChecks.includes('STELLAR_RECEIPT_ACCOUNTS')
      )
        receiptChecks.push('STELLAR_RECEIPT_ACCOUNTS');
    } catch {
      claims.push('STELLAR_CLAIM_ESCROW_SECRET', 'STELLAR_CLAIM_ESCROW_ADDRESS');
    }
  }
  const swap = required('Currency conversion', [
    'STABLEFX_HMAC_SECRET',
    'ARC_SUBMITTER_URL',
    'ARC_SUBMITTER_TOKEN',
    'ARC_SPONSOR_PRIVATE_KEY',
  ]);
  if (text('CCTP_LIVE') !== 'true') swap.push('CCTP_LIVE');
  if (text('STELLAR_ALLOW_CCTP_CONTRACTS') && text('STELLAR_ALLOW_CCTP_CONTRACTS') !== 'true')
    swap.push('STELLAR_ALLOW_CCTP_CONTRACTS');
  if (
    text('ARC_SPONSOR_PRIVATE_KEY') &&
    !parseArcSponsorPrivateKey(text('ARC_SPONSOR_PRIVATE_KEY'))
  )
    swap.push('ARC_SPONSOR_PRIVATE_KEY');
  if (
    !has('ARC_DEX_API_URL') &&
    (text('LIFI_ENABLED') === 'false' || (text('LIFI_ENABLED') !== 'true' && !has('LIFI_API_KEY')))
  )
    swap.push('ARC_DEX_API_URL or LIFI_ENABLED');
  if (text('STABLEFX_ALLOW_PRINCIPAL_FLOW') === 'true') {
    const principal = required('Institutional FX', ['STABLEFX_PRINCIPAL_ADDRESS']);
    if (text('STABLEFX_INSTITUTIONAL_KYB_APPROVED') !== 'true')
      principal.push('STABLEFX_INSTITUTIONAL_KYB_APPROVED');
    if (
      text('STABLEFX_PRINCIPAL_ADDRESS') &&
      !validateArcContractAddress(text('STABLEFX_PRINCIPAL_ADDRESS')).ok
    )
      principal.push('STABLEFX_PRINCIPAL_ADDRESS');
    if (
      !profile.api.services?.some((v) => v.binding === 'MOTORA_FX') &&
      (!has('STABLEFX_BASE_URL') ||
        (text('STABLEFX_BASE_URL') && !institutionalBrokerUrl(text('STABLEFX_BASE_URL'))))
    )
      principal.push('STABLEFX_BASE_URL');
  }
  const alerts = required('Rate alerts', [
    'FX_RATES_WEBHOOK_SECRET',
    'FX_RATES_PAIRS',
    'WHATSAPP_FX_ALERT_TEMPLATE',
    'WHATSAPP_FX_ALERT_LANGUAGE',
  ]);
  const messages = required('Payment receipt templates', [
    'WHATSAPP_RECEIPT_TEMPLATE',
    'WHATSAPP_ACTIVITY_TEMPLATE',
  ]);
  required('Merchant callback keys', ['APPROVAL_CONTINUATION_SECRET']);
  const reports = required('Merchant reports on WhatsApp', [
    'WHATSAPP_MERCHANT_REPORT_TEMPLATE',
    'WHATSAPP_MERCHANT_REPORT_LANGUAGE',
  ]);
  for (const [feature, name] of [
    [messages, 'WHATSAPP_RECEIPT_TEMPLATE'],
    [messages, 'WHATSAPP_ACTIVITY_TEMPLATE'],
    [reports, 'WHATSAPP_MERCHANT_REPORT_TEMPLATE'],
    [alerts, 'WHATSAPP_FX_ALERT_TEMPLATE'],
  ] as const)
    if (text(name) && !templateConfig.shape.template.safeParse(text(name)).success)
      feature.push(name);
  for (const [feature, name] of [
    [reports, 'WHATSAPP_MERCHANT_REPORT_LANGUAGE'],
    [alerts, 'WHATSAPP_FX_ALERT_LANGUAGE'],
  ] as const)
    if (text(name) && !templateConfig.shape.language.safeParse(text(name)).success)
      feature.push(name);
  if (
    localSecrets &&
    alerts.length === 0 &&
    !fxAlertConfig(
      values,
      {
        whatsappAccessToken: text('WHATSAPP_ACCESS_TOKEN'),
        whatsappPhoneNumberId: text('WHATSAPP_PHONE_NUMBER_ID'),
      },
      text('STABLEFX_HMAC_SECRET')
    )
  )
    alerts.push('FX_RATES_PAIRS or notification configuration');
  const cash = required('Cash provider', ['RAMP_CALLBACK_ORIGIN']);
  const directKeys = ['MONEYGRAM_WEB_AUTH_CONTRACT_ID', 'MONEYGRAM_CLIENT_DOMAIN_SECRET'];
  const partnerKeys = ['RAMP_AUTH_URL', 'RAMP_AUTH_TOKEN'];
  const direct = directKeys.some(has);
  if (text('RAMP_CALLBACK_ORIGIN') && text('RAMP_CALLBACK_ORIGIN') !== origin)
    cash.push('RAMP_CALLBACK_ORIGIN');
  const moneyGram = required('MoneyGram', [
    ...(direct ? directKeys : partnerKeys),
    'MONEYGRAM_WEBHOOK_PUBLIC_KEY',
    'MONEYGRAM_CASH_COUNTRIES',
    'RAMP_ESTIMATE_TTL_SECONDS',
  ]);
  if (
    (!keys.api.has('MONEYGRAM_CONTRACT_ACCOUNTS_ENABLED') || localSecrets) &&
    text('MONEYGRAM_CONTRACT_ACCOUNTS_ENABLED') !== 'true'
  )
    moneyGram.push('MONEYGRAM_CONTRACT_ACCOUNTS_ENABLED');
  for (const name of ['MONEYGRAM_CASH_COUNTRIES', 'MONEYGRAM_DEPOSIT_COUNTRIES']) {
    const raw = text(name);
    if (raw && cashMarkets(raw).length !== raw.split(',').length) moneyGram.push(name);
  }
  const anchors = required('Other cash providers', [...partnerKeys, 'SEP24_WEBHOOK_KEYS']);
  if (localSecrets) {
    const ramp = rampConfig(values);
    if (direct && directKeys.every(has) && !moneyGramClientToml(values, origin))
      moneyGram.push('MONEYGRAM_CLIENT_DOMAIN_SECRET or MONEYGRAM_WEB_AUTH_CONTRACT_ID');
    if (text('MONEYGRAM_WEBHOOK_PUBLIC_KEY') && !ramp.moneyGramDomain)
      moneyGram.push('MONEYGRAM_WEBHOOK_PUBLIC_KEY or domain');
    if (text('SEP24_WEBHOOK_KEYS') && !ramp.sep24Anchors.length) anchors.push('SEP24_WEBHOOK_KEYS');
    if (!cash.length && !moneyGram.length && !cashCorridors(values).length)
      moneyGram.push('MONEYGRAM_CASH_COUNTRIES or RAMP_ESTIMATE_TTL_SECONDS');
  }
  const savings = required('Savings', ['STELLAR_SAVINGS_VAULTS']);
  const vaults = listStellarYieldVaults(
    target === 'mainnet' ? 'stellar-mainnet' : 'stellar-testnet'
  );
  if (
    text('STELLAR_SAVINGS_VAULTS') &&
    text('STELLAR_SAVINGS_VAULTS')
      .split(',')
      .some((id) => !vaults.some((v) => v.id === id.trim()))
  )
    savings.push('STELLAR_SAVINGS_VAULTS');
  const treasury = required('Treasury', ['TREASURY_ROUTES', 'TREASURY_WEBHOOK_SECRET']);
  if (!profile.api.services?.some((v) => v.binding === 'TREASURY_SOURCE_SUBMITTER'))
    treasury.push('TREASURY_SOURCE_SUBMITTER');
  if (text('TREASURY_ROUTES')) {
    const routes = supportedTreasuryRoutes(text('TREASURY_ROUTES'), target);
    if (!routes.length) treasury.push('TREASURY_ROUTES');
    if (
      routes.some(
        (r) =>
          r.rail === 'axelar' &&
          (!has('AXELAR_GAS_LIMITS') ||
            (localSecrets &&
              !axelarGasLimit(
                text('AXELAR_GAS_LIMITS'),
                r.sourceChain,
                r.destinationChain,
                'its_transfer'
              )))
      )
    )
      treasury.push('AXELAR_GAS_LIMITS');
    if (
      routes.some((r) => r.rail === 'layerzero') &&
      (!has('LAYERZERO_METADATA_URL') ||
        (localSecrets && !layerZeroQuoteEndpoint(text('LAYERZERO_METADATA_URL'))))
    )
      treasury.push('LAYERZERO_METADATA_URL');
  }
  if (localSecrets) {
    report.push({ feature: 'Key separation', issues: reusedSecrets(localSecrets) });
  }
  return report;
}

export async function eventDrivenIssues() {
  const issues: string[] = [];
  const source = new Bun.Glob('**/*.{ts,tsx,js,mjs}');
  for (const area of [
    'apps/api/src',
    'apps/web/src',
    'apps/memory',
    'prototypes/landing',
    'packages',
  ]) {
    const cwd = resolve(root, area);
    for (const file of source.scanSync({ cwd, onlyFiles: true })) {
      if (
        /(^|\/)(dist|target|node_modules|testing|.next|build|__tests__)\/|\.(test|spec)\.|\.d\.ts$/.test(
          file
        )
      )
        continue;
      const code = readFileSync(resolve(cwd, file), 'utf8');
      if (recurringHandler(code)) issues.push(area + '/' + file);
    }
  }
  return issues;
}
async function readCloudflare(service: Service, query: 'migrations' | 'names'): Promise<string[]>;
async function readCloudflare(
  service: Service,
  query: 'preflight',
  sql: string
): Promise<unknown[]>;
async function readCloudflare(
  service: Service,
  query: 'migrations' | 'names' | 'preflight',
  sql?: string
) {
  const args =
    query !== 'names'
      ? [
          'd1',
          'execute',
          'DB',
          '--remote',
          '--command',
          sql ?? 'SELECT name FROM d1_migrations ORDER BY id',
          '--json',
        ]
      : ['secret', 'list', '--format', 'json'];
  const proc = Bun.spawn(['bunx', 'wrangler', ...args, '--config', configPath(service)], {
    cwd: root,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'ignore',
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: 'true' },
  });
  try {
    const [code, raw] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
    if (code !== 0) throw Error();
    const parsed = JSON.parse(raw);
    const items = query !== 'names' ? parsed[0].results : parsed;
    if (!Array.isArray(items)) throw Error();
    if (query === 'preflight') return items as unknown[];
    return items.map((value: unknown) => {
      const name = (value as { name?: unknown })?.name;
      if (
        typeof name !== 'string' ||
        !(query === 'names' ? /^[A-Z0-9_-]+$/ : /^[\w.-]+\.sql$/).test(name)
      )
        throw Error();
      return name;
    }) as string[];
  } catch {
    throw Error(
      'Could not read ' +
        service +
        ' ' +
        query +
        ' via Wrangler. Verify account access and the selected config.'
    );
  }
}

async function run() {
  const flags = new Set(Bun.argv.slice(2));
  for (const flag of flags)
    if (!['--json', '--remote', '--testnet'].includes(flag))
      throw Error('Use --testnet, --remote or --json.');
  const remote = flags.has('--remote');
  const target = flags.has('--testnet') ? 'testnet' : 'mainnet';
  const profile = deployment();
  const keys = { api: new Set<string>(), memory: new Set<string>(), web: new Set<string>() };
  const secrets: Record<string, string> = {};
  const local = remote ? {} : loadMergedSecretEnv(root);
  await Promise.all(
    services.map(async (service) => {
      if (remote) {
        keys[service] = new Set(await readCloudflare(service, 'names'));
        return;
      }
      const spec = WORKER_SECRET_SPECS.find(
        (row) => resolve(root, row.configPath) === configPath(service)
      );
      if (!spec) throw Error('Missing secret mapping for ' + service);
      const { payload } = planWorkerSecrets(spec, local);
      Object.assign(secrets, payload);
      keys[service] = new Set(Object.keys(payload));
    })
  );
  const checks = evaluateRelease(profile, target, keys, remote ? undefined : secrets);
  const applied = remote ? await readCloudflare('api', 'migrations') : [];
  const history = checkMigrations(applied);
  if (remote)
    checks.push({
      feature: 'Database compatibility',
      issues: await readDatabaseIssues(applied, (sql) => readCloudflare('api', 'preflight', sql)),
    });
  const source = await eventDrivenIssues();
  checks.push({ feature: 'Recurring timers or scheduled handlers', issues: source });
  if (remote) checks.push({ feature: 'Migrations', issues: history.pending });
  const missing = checks.filter((row) => row.issues.length);
  const result = {
    target,
    config: 'workspace',
    credentialSource: remote ? 'Cloudflare secret names' : 'local secret plan',
    schema: remote ? history : { rebuilt: history.pending.length },
    checks,
    complete: missing.length === 0,
  };
  if (flags.has('--json')) console.log(JSON.stringify(result, null, 2));
  else {
    console.log('Pasillo · ' + target + ' · workspace config and ' + result.credentialSource);
    console.log(
      remote
        ? history.applied + ' migrations recorded. ' + history.pending.length + ' pending.'
        : history.pending.length + ' migrations replayed in memory.'
    );
    for (const row of missing) console.log('  ' + row.feature + ' · ' + row.issues.join(', '));
    console.log(
      'Configuration only. Verify provider access, webhook subscriptions and an authorized end-to-end payment before going live.'
    );
  }
  if (missing.length) process.exitCode = 1;
}
if (import.meta.main)
  await run().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'Readiness check failed.');
    process.exitCode = 2;
  });
