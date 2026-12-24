import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createDiditKycClient, type DiditFetch } from '@stellar-whatsapp/didit';

const DEFAULT_WEBHOOK_URL =
  'https://stellar-whatsapp-ramp.tomas-cordero-esp.workers.dev/v1/kyc/didit/webhook';
const DEFAULT_WEBHOOK_LABEL = 'Pasillo Production Webhook';
const DEFAULT_SUBSCRIBED_EVENTS: readonly string[] = [
  'status.updated',
  'data.updated',
  'transaction.created',
  'transaction.status.updated',
  'wallet.alert.triggered',
];
const WRANGLER_CONFIG_PATHS: readonly string[] = [
  'apps/ramp/wrangler.jsonc',
  'apps/wallet-approval/wrangler.jsonc',
  'apps/api/wrangler.jsonc',
];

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

export function loadMergedEnvFiles(repoRoot: string): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const filename of ['.env', '.env.local']) {
    const fullPath = resolve(repoRoot, filename);
    if (!existsSync(fullPath)) continue;
    const parsed = parseDotEnv(readFileSync(fullPath, 'utf8'));
    for (const [key, value] of Object.entries(parsed)) {
      if (value.length > 0 || !(key in merged)) {
        merged[key] = value;
      }
    }
  }
  for (const key of [
    'DIDIT_API_KEY',
    'DIDIT_WEBHOOK_SECRET',
    'DIDIT_WORKFLOW_ID',
    'DIDIT_WEBHOOK_URL',
    'DIDIT_WEBHOOK_LABEL',
  ]) {
    const fromProcess = process.env[key]?.trim();
    if (fromProcess) {
      merged[key] = fromProcess;
    }
  }
  return merged;
}

function formatEnvValue(value: string): string {
  if (/[\s#'"`]/.test(value)) {
    return JSON.stringify(value);
  }
  return value;
}

export function upsertDotEnvContent(
  existingContent: string,
  updates: Readonly<Record<string, string>>
): string {
  const entries = Object.entries(updates).filter(([, value]) => value.length > 0);
  if (entries.length === 0) return existingContent;

  const lines = existingContent.length > 0 ? existingContent.split(/\r?\n/) : [];
  const remaining = new Map<string, string>(entries);

  const updatedLines = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return line;
    const stripped = trimmed.startsWith('export ')
      ? trimmed.slice('export '.length).trim()
      : trimmed;
    const eqIndex = stripped.indexOf('=');
    if (eqIndex <= 0) return line;
    const key = stripped.slice(0, eqIndex).trim();
    const replacement = remaining.get(key);
    if (replacement === undefined) return line;
    remaining.delete(key);
    return `${key}=${formatEnvValue(replacement)}`;
  });

  if (remaining.size > 0) {
    while (updatedLines.length > 0 && updatedLines[updatedLines.length - 1] === '') {
      updatedLines.pop();
    }
    for (const [key, value] of remaining.entries()) {
      updatedLines.push(`${key}=${formatEnvValue(value)}`);
    }
  }

  return `${updatedLines.join('\n').replace(/\n*$/, '')}\n`;
}

function writeSecureEnvFile(envPath: string, content: string): void {
  const tempPath = resolve(dirname(envPath), `.env.tmp.${process.pid}.${Date.now()}`);
  writeFileSync(tempPath, content, { encoding: 'utf8', mode: 0o600 });
  chmodSync(tempPath, 0o600);
  renameSync(tempPath, envPath);
  chmodSync(envPath, 0o600);
}

function selectActiveWorkflowId(
  workflows: ReadonlyArray<{ readonly id: string; readonly name: string; readonly status?: string }>
): string | undefined {
  const inactiveStates = new Set(['inactive', 'archived', 'deleted', 'disabled']);
  const active = workflows.find(
    (workflow) => !workflow.status || !inactiveStates.has(workflow.status.trim().toLowerCase())
  );
  return active?.id ?? workflows[0]?.id;
}

async function uploadSecretsToWorker(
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
    const reason = stderrText.trim().slice(0, 200);
    throw new Error(
      `wrangler secret bulk failed for ${configRelPath} (exit ${exitCode})${reason ? `: ${reason}` : '.'}`
    );
  }
}

export async function runSetupDiditWebhooks(options: {
  readonly repoRoot?: string;
  readonly upload?: boolean;
  readonly fetchImpl?: DiditFetch;
}): Promise<number> {
  const repoRoot = options.repoRoot ?? resolve(import.meta.dir, '..');
  const env = loadMergedEnvFiles(repoRoot);
  const apiKey = env.DIDIT_API_KEY?.trim() ?? '';

  if (!apiKey) {
    console.error('DIDIT_API_KEY is missing.');
    console.error(
      'Set DIDIT_API_KEY in .env or .env.local from Didit Business Console > Developers > API Keys, then re-run:'
    );
    console.error('  bun scripts/setup-didit-webhooks.ts [--upload]');
    return 1;
  }

  const webhookUrl = env.DIDIT_WEBHOOK_URL?.trim() || DEFAULT_WEBHOOK_URL;
  const webhookLabel = env.DIDIT_WEBHOOK_LABEL?.trim() || DEFAULT_WEBHOOK_LABEL;
  const didit = createDiditKycClient({
    apiKey,
    mock: false,
    fetchImpl: options.fetchImpl,
  });

  const ensured = await didit.ensureWebhookDestination({
    label: webhookLabel,
    url: webhookUrl,
    subscribedEvents: DEFAULT_SUBSCRIBED_EVENTS,
    webhookVersion: 'v3',
  });

  console.log(
    ensured.created
      ? `Created Didit webhook destination ${ensured.destination.id} for ${ensured.destination.url}.`
      : `Reused existing Didit webhook destination ${ensured.destination.id} for ${ensured.destination.url}.`
  );

  let workflowId = env.DIDIT_WORKFLOW_ID?.trim() ?? '';
  if (!workflowId) {
    const workflows = await didit.listWorkflows();
    workflowId = selectActiveWorkflowId(workflows) ?? '';
    if (workflowId) {
      console.log(`Selected active Didit workflow ${workflowId}.`);
    } else {
      console.warn('No Didit workflows returned; DIDIT_WORKFLOW_ID remains unset.');
    }
  } else {
    console.log(`Using configured DIDIT_WORKFLOW_ID ${workflowId}.`);
  }

  const webhookSecret = ensured.secretSharedKey?.trim() || env.DIDIT_WEBHOOK_SECRET?.trim() || '';
  const dotEnvUpdates: Record<string, string> = {};
  if (ensured.secretSharedKey) {
    dotEnvUpdates.DIDIT_WEBHOOK_SECRET = ensured.secretSharedKey;
  }
  if (workflowId) {
    dotEnvUpdates.DIDIT_WORKFLOW_ID = workflowId;
  }

  if (Object.keys(dotEnvUpdates).length > 0) {
    const envPath = resolve(repoRoot, '.env');
    const existing = existsSync(envPath) ? readFileSync(envPath, 'utf8') : '';
    const nextContent = upsertDotEnvContent(existing, dotEnvUpdates);
    writeSecureEnvFile(envPath, nextContent);
    const updatedKeys = Object.keys(dotEnvUpdates).join(', ');
    console.log(`Persisted ${updatedKeys} into .env with mode 0600 (secret values redacted).`);
  }

  if (options.upload) {
    const workerSecrets: Record<string, string> = {
      DIDIT_API_KEY: apiKey,
    };
    if (webhookSecret) {
      workerSecrets.DIDIT_WEBHOOK_SECRET = webhookSecret;
    } else {
      console.warn(
        'DIDIT_WEBHOOK_SECRET is empty; skipped uploading it. Retrieve secret_shared_key in Didit Console if needed.'
      );
    }
    if (workflowId) {
      workerSecrets.DIDIT_WORKFLOW_ID = workflowId;
    }

    const secretNames = Object.keys(workerSecrets).join(', ');
    await Promise.all(
      WRANGLER_CONFIG_PATHS.map(async (configPath) => {
        console.log(`Uploading [${secretNames}] to ${configPath} via wrangler secret bulk...`);
        await uploadSecretsToWorker(repoRoot, configPath, workerSecrets);
        console.log(`Uploaded [${secretNames}] to ${configPath}.`);
      })
    );
    console.log('Completed Cloudflare Worker secret sync.');
  }

  return 0;
}

if (import.meta.main) {
  const args = new Set(process.argv.slice(2));
  if (args.has('--help') || args.has('-h')) {
    console.log('Usage: bun scripts/setup-didit-webhooks.ts [--upload]');
    console.log(
      'Ensures the Didit v3 webhook destination, resolves DIDIT_WORKFLOW_ID, persists to .env (0600), and optionally syncs Worker secrets.'
    );
    process.exit(0);
  }
  const code = await runSetupDiditWebhooks({ upload: args.has('--upload') });
  process.exit(code);
}
