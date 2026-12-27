import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export interface WorkerSecretSpec {
  readonly workerName: string;
  readonly configPath: string;
  readonly required: readonly string[];
  readonly optional: readonly string[];
  readonly alternatives?: readonly (readonly string[])[];
}

export const WORKER_SECRET_SPECS: readonly WorkerSecretSpec[] = [
  {
    workerName: 'stellar-whatsapp-memory',
    configPath: 'apps/memory/wrangler.jsonc',
    required: ['MEMORY_API_KEY', 'MEMORY_HMAC_SECRET', 'MEMORY_ENCRYPTION_KEY'],
    optional: [],
  },
  {
    workerName: 'stellar-whatsapp-api',
    configPath: 'apps/api/wrangler.jsonc',
    required: [
      'WHATSAPP_APP_SECRET',
      'WHATSAPP_VERIFY_TOKEN',
      'WHATSAPP_ACCESS_TOKEN',
      'WHATSAPP_PHONE_NUMBER_ID',
      'HARNESS_HMAC_SECRET',
      'AUTH_SESSION_SECRET',
      'STABLEFX_HMAC_SECRET',
      'GOLDSKY_WEBHOOK_SECRET',
      'TRANSACTION_RECEIPT_SECRET',
      'STELLAR_WEBHOOK_SECRET',
      'MEMORY_API_KEY',
      'MEMORY_HMAC_SECRET',
      'DIDIT_API_KEY',
      'DIDIT_WEBHOOK_SECRET',
      'DIDIT_WORKFLOW_ID',
    ],
    alternatives: [['OZ_CHANNELS_API_KEY', 'STELLAR_SPONSOR_SECRET']],
    optional: [
      'CHANNELS_API_KEY',
      'OZ_CHANNELS_API_KEY',
      'STELLAR_RAVEN_OAUTH_TOKEN',
      'STELLAR_SPONSOR_SECRET',
      'STELLAR_RECEIPT_ACCOUNTS',
      'LIFI_API_KEY',
      'ARC_SPONSOR_PRIVATE_KEY',
      'ARC_DEX_API_KEY',
      'GOOGLE_GENERATIVE_AI_API_KEY',
      'OPENAI_API_KEY',
      'ANTHROPIC_API_KEY',
      'ELEVENLABS_API_KEY',
      'ELEVENLABS_VOICE_ID',
      'GOLDSKY_EDGE_API_KEY',
      'APPROVAL_CONTINUATION_SECRET',
      'STELLAR_CLAIM_ESCROW_SECRET',
      'STELLAR_CLAIM_ESCROW_ADDRESS',
      'STELLAR_SAVINGS_VAULTS',
      'STABLEFX_API_KEY',
      'STABLEFX_BASE_URL',
      'STABLEFX_PRINCIPAL_ADDRESS',
      'ARC_SUBMITTER_URL',
      'ARC_SUBMITTER_TOKEN',
      'ARC_DEX_API_URL',
      'ARC_FX_PAIRS_URL',
      'WHATSAPP_RECEIPT_TEMPLATE',
      'WHATSAPP_ACTIVITY_TEMPLATE',
      'WHATSAPP_MERCHANT_REPORT_TEMPLATE',
      'WHATSAPP_MERCHANT_REPORT_LANGUAGE',
      'MONEYGRAM_WEBHOOK_PUBLIC_KEY',
      'MONEYGRAM_ANCHOR_DOMAIN',
      'MONEYGRAM_CASH_COUNTRIES',
      'MONEYGRAM_DEPOSIT_COUNTRIES',
      'MONEYGRAM_CONTRACT_ACCOUNTS_ENABLED',
      'MONEYGRAM_WEB_AUTH_CONTRACT_ID',
      'MONEYGRAM_CLIENT_DOMAIN_SECRET',
      'SEP24_WEBHOOK_KEYS',
      'RAMP_AUTH_URL',
      'RAMP_AUTH_TOKEN',
      'RAMP_CALLBACK_ORIGIN',
      'RAMP_ESTIMATE_TTL_SECONDS',
      'TREASURY_WEBHOOK_SECRET',
      'TREASURY_ROUTES',
      'AXELAR_GAS_LIMITS',
      'LAYERZERO_METADATA_URL',
      'AXELAR_STELLAR_TESTNET_CHAIN_ID',
      'WHATSAPP_FLOW_WALLET_SEND_ID',
      'WHATSAPP_FLOW_FX_ID',
      'WHATSAPP_FLOW_MODE',
      'FX_RATES_WEBHOOK_SECRET',
      'FX_RATES_PAIRS',
      'WHATSAPP_FX_ALERT_TEMPLATE',
      'WHATSAPP_FX_ALERT_LANGUAGE',
      'DIDIT_AUTH_PUBLISHABLE_KEY',
      'DIDIT_AUTH_SECRET_KEY',
      'POSTHOG_PROJECT_TOKEN',
    ],
  },
  {
    workerName: 'stellar-whatsapp-web',
    configPath: 'apps/web/wrangler.jsonc',
    required: ['HARNESS_HMAC_SECRET'],
    optional: [],
  },
];

export interface WorkerSyncSummary {
  readonly workerName: string;
  readonly configPath: string;
  readonly uploadedKeys: readonly string[];
  readonly missingRequiredKeys: readonly string[];
  readonly missingOptionalKeys: readonly string[];
}

export function parseDotEnv(content: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const stripped = line.startsWith('export ') ? line.slice('export '.length).trim() : line;
    const eqIndex = stripped.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = stripped.slice(0, eqIndex).trim();
    if (!key) continue;
    let value = stripped.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

export function mergeEnvWithAliases(
  layers: ReadonlyArray<Readonly<Record<string, string | undefined>>>
): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const layer of layers) {
    for (const [key, rawValue] of Object.entries(layer)) {
      const value = rawValue?.trim() ?? '';
      if (!value) continue;
      merged[key] = value;
      if (key === 'CHANNELS_API_KEY' && !(layer.OZ_CHANNELS_API_KEY?.trim() ?? '')) {
        merged.OZ_CHANNELS_API_KEY = value;
      } else if (key === 'OZ_CHANNELS_API_KEY' && !(layer.CHANNELS_API_KEY?.trim() ?? '')) {
        merged.CHANNELS_API_KEY = value;
      } else if (key === 'LIFI-API-KEY' && !(layer.LIFI_API_KEY?.trim() ?? '')) {
        merged.LIFI_API_KEY = value;
      } else if (key === 'ELEVEN_LABS_KEY' && !(layer.ELEVENLABS_API_KEY?.trim() ?? '')) {
        merged.ELEVENLABS_API_KEY = value;
      }
    }
  }
  const channelsAlias = merged.CHANNELS_API_KEY || merged.OZ_CHANNELS_API_KEY;
  if (channelsAlias) {
    merged.CHANNELS_API_KEY = merged.CHANNELS_API_KEY || channelsAlias;
    merged.OZ_CHANNELS_API_KEY = merged.OZ_CHANNELS_API_KEY || channelsAlias;
  }
  const elevenLabsAlias = merged.ELEVENLABS_API_KEY || merged.ELEVEN_LABS_KEY;
  if (elevenLabsAlias) {
    merged.ELEVENLABS_API_KEY = elevenLabsAlias;
  }
  if (merged.ARC_SPONSOR_PRIVATE_KEY && /^[0-9a-fA-F]{64}$/.test(merged.ARC_SPONSOR_PRIVATE_KEY)) {
    merged.ARC_SPONSOR_PRIVATE_KEY = `0x${merged.ARC_SPONSOR_PRIVATE_KEY}`;
  }
  return merged;
}

export function loadMergedSecretEnv(
  repoRoot: string,
  runtime: Readonly<Record<string, string | undefined>> = process.env
): Record<string, string> {
  const fileLayers: Array<Record<string, string>> = [];
  for (const filename of ['.env', '.env.local']) {
    const fullPath = resolve(repoRoot, filename);
    if (!existsSync(fullPath)) continue;
    fileLayers.push(parseDotEnv(readFileSync(fullPath, 'utf8')));
  }

  const allKeys = new Set<string>();
  for (const spec of WORKER_SECRET_SPECS) {
    for (const key of spec.required) allKeys.add(key);
    for (const key of spec.optional) allKeys.add(key);
  }

  const overrides: Record<string, string> = {};
  for (const key of allKeys) {
    const val = runtime[key]?.trim();
    if (val) {
      overrides[key] = val;
    }
  }

  return mergeEnvWithAliases([...fileLayers, overrides]);
}

export function planWorkerSecrets(
  spec: WorkerSecretSpec,
  env: Readonly<Record<string, string>>
): {
  readonly payload: Record<string, string>;
  readonly summary: WorkerSyncSummary;
} {
  const payload: Record<string, string> = {};
  const uploadedKeys: string[] = [];
  const missingRequiredKeys: string[] = [];
  const missingOptionalKeys: string[] = [];

  for (const group of spec.alternatives ?? []) {
    if (!group.some((name) => env[name]?.trim())) missingRequiredKeys.push(group.join(' or '));
  }
  for (const key of spec.required) {
    const value = env[key]?.trim();
    if (value) {
      payload[key] = value;
      uploadedKeys.push(key);
    } else {
      missingRequiredKeys.push(key);
    }
  }

  for (const key of spec.optional) {
    const value = env[key]?.trim();
    if (value) {
      payload[key] = value;
      uploadedKeys.push(key);
    } else {
      missingOptionalKeys.push(key);
    }
  }

  return {
    payload,
    summary: {
      workerName: spec.workerName,
      configPath: spec.configPath,
      uploadedKeys,
      missingRequiredKeys,
      missingOptionalKeys,
    },
  };
}

function redactSecretValues(text: string, secrets: Readonly<Record<string, string>>): string {
  let sanitized = text;
  for (const value of Object.values(secrets)) {
    if (value.length >= 4 && sanitized.includes(value)) {
      sanitized = sanitized.split(value).join('[REDACTED]');
    }
  }
  return sanitized;
}

async function uploadSecretsBulk(
  repoRoot: string,
  configRelPath: string,
  secrets: Readonly<Record<string, string>>
): Promise<void> {
  const configPath = resolve(repoRoot, configRelPath);
  const proc = Bun.spawn(['bunx', 'wrangler', 'secret', 'bulk', '--config', configPath], {
    cwd: repoRoot,
    stdin: new Response(JSON.stringify(secrets)),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [exitCode, stderrText] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
  if (exitCode !== 0) {
    const safeReason = redactSecretValues(stderrText.trim(), secrets).slice(0, 200);
    throw new Error(
      `wrangler secret bulk failed for ${configRelPath} (exit ${exitCode})${safeReason ? `: ${safeReason}` : '.'}`
    );
  }
}

export function reusedSecrets(secretEnv: Readonly<Record<string, string>>) {
  const owners = new Map<string, string>();
  const duplicates = new Set<string>();
  for (const [name, value] of Object.entries(secretEnv)) {
    if (
      !value ||
      !/(?:_SECRET|_PRIVATE_KEY|_AUTH_TOKEN|_ENCRYPTION_KEY|_ACCESS_TOKEN|_VERIFY_TOKEN|_SUBMITTER_TOKEN)$/.test(
        name
      )
    )
      continue;
    const previous = owners.get(value);
    if (previous) {
      duplicates.add(previous);
      duplicates.add(name);
    }
    owners.set(value, name);
  }
  return [...duplicates];
}

export async function runSyncCloudflareSecrets(options: {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly repoRoot?: string;
  readonly dryRun?: boolean;
  readonly uploader?: (
    repoRoot: string,
    configRelPath: string,
    secrets: Readonly<Record<string, string>>
  ) => Promise<void>;
}): Promise<{ readonly ok: boolean; readonly summaries: readonly WorkerSyncSummary[] }> {
  const repoRoot = options.repoRoot ?? resolve(import.meta.dir, '..');
  const dryRun = options.dryRun === true;
  const uploader = options.uploader ?? uploadSecretsBulk;
  const env = loadMergedSecretEnv(repoRoot, options.env);
  const plans = WORKER_SECRET_SPECS.map((spec) => {
    const planned = planWorkerSecrets(spec, env);
    return { spec, payload: planned.payload, summary: planned.summary };
  });

  const repeated = reusedSecrets(Object.assign({}, ...plans.map((p) => p.payload)));
  const blocked =
    plans.some((p) => p.summary.missingRequiredKeys.length > 0) || repeated.length > 0;
  if (repeated.length) console.error('Separate keys required for ' + repeated.join(', '));
  const results = await Promise.all(
    plans.map(async ({ spec, payload, summary }) => {
      if (!blocked && summary.uploadedKeys.length > 0 && !dryRun) {
        try {
          await uploader(repoRoot, spec.configPath, payload);
        } catch (err) {
          const msg = redactSecretValues(err instanceof Error ? err.message : String(err), payload);
          return { spec, summary, failed: true, errorMessage: msg };
        }
      }
      return { spec, summary, failed: false, errorMessage: undefined };
    })
  );

  let hadFailure = blocked;
  const summaries: WorkerSyncSummary[] = [];

  for (const { spec, summary, failed, errorMessage } of results) {
    summaries.push(summary);
    if (failed) {
      hadFailure = true;
      console.error(`[FAIL] ${spec.workerName} (${spec.configPath}): ${errorMessage}`);
      continue;
    }

    const keyList = summary.uploadedKeys.length > 0 ? summary.uploadedKeys.join(', ') : '(none)';
    const verb = blocked
      ? 'blocked'
      : dryRun
        ? 'planned'
        : summary.uploadedKeys.length > 0
          ? 'uploaded'
          : 'skipped';
    console.log(`[${verb.toUpperCase()}] ${spec.workerName} (${spec.configPath})`);
    console.log(`  keys: ${keyList}`);
    if (summary.missingRequiredKeys.length > 0) {
      console.log(`  missing required: ${summary.missingRequiredKeys.join(', ')}`);
    }
    if (summary.missingOptionalKeys.length > 0) {
      console.log(`  missing optional: ${summary.missingOptionalKeys.join(', ')}`);
    }
  }

  return { ok: !hadFailure, summaries };
}

if (import.meta.main) {
  const args = new Set(process.argv.slice(2));
  if (args.has('--help') || args.has('-h')) {
    console.log('Usage: bun scripts/sync-cloudflare-secrets.ts [--dry-run]');
    console.log(
      'Loads .env + .env.local, maps CHANNELS_API_KEY <-> OZ_CHANNELS_API_KEY, and uploads non-empty secrets via wrangler secret bulk (never prints secret values).'
    );
    process.exit(0);
  }
  for (const arg of args) {
    if (arg !== '--dry-run') throw Error('Use --dry-run for a preview.');
  }
  const result = await runSyncCloudflareSecrets({ dryRun: args.has('--dry-run') });
  process.exit(result.ok ? 0 : 1);
}
