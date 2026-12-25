import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export interface WorkerSecretSpec {
  readonly workerName: string;
  readonly configPath: string;
  readonly required: readonly string[];
  readonly optional: readonly string[];
}

export const WORKER_SECRET_SPECS: readonly WorkerSecretSpec[] = [
  {
    workerName: 'stellar-whatsapp-memory',
    configPath: 'apps/memory/wrangler.jsonc',
    required: ['MEMORY_API_KEY', 'MEMORY_HMAC_SECRET', 'MEMORY_ENCRYPTION_KEY'],
    optional: [],
  },
  {
    workerName: 'stellar-whatsapp-fx',
    configPath: 'apps/fx/wrangler.jsonc',
    required: ['STABLEFX_HMAC_SECRET'],
    optional: ['LIFI_API_KEY', 'ARC_SPONSOR_PRIVATE_KEY', 'ARC_DEX_API_KEY'],
  },
  {
    workerName: 'stellar-whatsapp-ramp',
    configPath: 'apps/ramp/wrangler.jsonc',
    required: ['DIDIT_API_KEY', 'DIDIT_WEBHOOK_SECRET', 'DIDIT_WORKFLOW_ID'],
    optional: ['CIRCLE_MINT_API_KEY', 'PRODUBANCO_API_KEY', 'PICHINCHA_API_KEY'],
  },
  {
    workerName: 'stellar-whatsapp-approval',
    configPath: 'apps/wallet-approval/wrangler.jsonc',
    required: [
      'CHANNELS_API_KEY',
      'OZ_CHANNELS_API_KEY',
      'STABLEFX_HMAC_SECRET',
      'DIDIT_API_KEY',
      'DIDIT_WORKFLOW_ID',
    ],
    optional: [
      'STELLAR_SPONSOR_SECRET',
      'WHATSAPP_ACCESS_TOKEN',
      'WHATSAPP_PHONE_NUMBER_ID',
      'STELLAR_RAVEN_OAUTH_TOKEN',
    ],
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
      'DIDIT_API_KEY',
      'DIDIT_WORKFLOW_ID',
    ],
    optional: [
      'MEMORY_API_KEY',
      'MEMORY_HMAC_SECRET',
      'GOOGLE_GENERATIVE_AI_API_KEY',
      'OPENAI_API_KEY',
      'ANTHROPIC_API_KEY',
      'ELEVENLABS_API_KEY',
      'ELEVENLABS_VOICE_ID',
      'GOLDSKY_EDGE_API_KEY',
      'STELLAR_WEBHOOK_SECRET',
      'DIDIT_AUTH_PUBLISHABLE_KEY',
      'DIDIT_AUTH_SECRET_KEY',
      'POSTHOG_PROJECT_TOKEN',
      'STELLAR_RAVEN_OAUTH_TOKEN',
    ],
  },
  {
    workerName: 'stellar-whatsapp-mcp',
    configPath: 'apps/mcp/wrangler.jsonc',
    required: ['HARNESS_HMAC_SECRET'],
    optional: [
      'MEMORY_API_KEY',
      'MEMORY_HMAC_SECRET',
      'POSTHOG_PROJECT_TOKEN',
      'STELLAR_RAVEN_OAUTH_TOKEN',
    ],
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

export function loadMergedSecretEnv(repoRoot: string): Record<string, string> {
  const fileLayers: Array<Record<string, string>> = [];
  for (const filename of ['.env', '.env.local']) {
    const fullPath = resolve(repoRoot, filename);
    if (!existsSync(fullPath)) continue;
    fileLayers.push(parseDotEnv(readFileSync(fullPath, 'utf8')));
  }

  if (fileLayers.length > 0) {
    return mergeEnvWithAliases(fileLayers);
  }

  const allKeys = new Set<string>();
  for (const spec of WORKER_SECRET_SPECS) {
    for (const key of spec.required) allKeys.add(key);
    for (const key of spec.optional) allKeys.add(key);
  }

  const processFallback: Record<string, string> = {};
  for (const key of allKeys) {
    const val = process.env[key]?.trim();
    if (val) {
      processFallback[key] = val;
    }
  }

  return mergeEnvWithAliases([processFallback]);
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

export async function runSyncCloudflareSecrets(options: {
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
  const env = loadMergedSecretEnv(repoRoot);
  const plans = WORKER_SECRET_SPECS.map((spec) => {
    const planned = planWorkerSecrets(spec, env);
    return { spec, payload: planned.payload, summary: planned.summary };
  });

  const results = await Promise.all(
    plans.map(async ({ spec, payload, summary }) => {
      if (summary.uploadedKeys.length > 0 && !dryRun) {
        try {
          await uploader(repoRoot, spec.configPath, payload);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          return { spec, summary, failed: true, errorMessage: msg };
        }
      }
      return { spec, summary, failed: false, errorMessage: undefined };
    })
  );

  let hadFailure = false;
  const summaries: WorkerSyncSummary[] = [];

  for (const { spec, summary, failed, errorMessage } of results) {
    summaries.push(summary);
    if (failed) {
      hadFailure = true;
      console.error(`[FAIL] ${spec.workerName} (${spec.configPath}): ${errorMessage}`);
      continue;
    }

    const keyList = summary.uploadedKeys.length > 0 ? summary.uploadedKeys.join(', ') : '(none)';
    const verb = dryRun ? 'planned' : summary.uploadedKeys.length > 0 ? 'uploaded' : 'skipped';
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
  const result = await runSyncCloudflareSecrets({ dryRun: args.has('--dry-run') });
  process.exit(result.ok ? 0 : 1);
}
