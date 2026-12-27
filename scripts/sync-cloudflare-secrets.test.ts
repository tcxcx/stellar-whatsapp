import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  loadMergedSecretEnv,
  planWorkerSecrets,
  runSyncCloudflareSecrets,
  WORKER_SECRET_SPECS,
} from './sync-cloudflare-secrets';

test('an incomplete deployment plan never uploads a subset of Worker secrets', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pasillo-config-'));
  try {
    const calls: string[] = [];
    const uploader = async (_: string, path: string) => {
      calls.push(path);
    };
    await Bun.write(
      join(root, '.env'),
      'WHATSAPP_VERIFY_TOKEN=original\nSTELLAR_RAVEN_OAUTH_TOKEN=test-only\n'
    );
    await Bun.write(join(root, '.env.local'), 'WHATSAPP_VERIFY_TOKEN=local');
    const missing = await runSyncCloudflareSecrets({ repoRoot: root, env: {}, uploader });
    expect(missing.ok).toBe(false);
    expect(calls).toBeEmpty();
    const variables = Object.fromEntries(
      WORKER_SECRET_SPECS.flatMap((s) => s.required.map((k) => [k, crypto.randomUUID()]))
    );
    variables.STELLAR_SPONSOR_SECRET = crypto.randomUUID();
    const env = loadMergedSecretEnv(root, variables);
    expect(env.WHATSAPP_VERIFY_TOKEN).toBe(variables.WHATSAPP_VERIFY_TOKEN);
    const api = WORKER_SECRET_SPECS.find((v) => v.configPath.includes('/api/'))!;
    expect(planWorkerSecrets(api, env).payload.STELLAR_RAVEN_OAUTH_TOKEN).toBe('test-only');
    const desk = WORKER_SECRET_SPECS.find((v) => v.configPath.includes('/web/'))!;
    expect(Object.keys(planWorkerSecrets(desk, env).payload)).toEqual(['HARNESS_HMAC_SECRET']);
    const same = { ...variables, STELLAR_WEBHOOK_SECRET: variables.GOLDSKY_WEBHOOK_SECRET };
    expect((await runSyncCloudflareSecrets({ repoRoot: root, env: same, uploader })).ok).toBe(
      false
    );
    expect(calls).toBeEmpty();
    expect(
      (await runSyncCloudflareSecrets({ repoRoot: root, env: variables, uploader, dryRun: true }))
        .ok
    ).toBe(true);
    expect(calls).toBeEmpty();
    const result = await runSyncCloudflareSecrets({ repoRoot: root, env: variables, uploader });
    expect(result.ok).toBe(true);
    expect(calls.toSorted()).toEqual(WORKER_SECRET_SPECS.map((s) => s.configPath).toSorted());
    expect(JSON.stringify(result)).not.toContain(variables.HARNESS_HMAC_SECRET);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
