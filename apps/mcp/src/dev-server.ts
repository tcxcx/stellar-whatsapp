import { createSqliteHarnessStore } from '@stellar-whatsapp/db/sqlite';
import { createMcpApp } from './app';

const port = Number(process.env['MCP_PORT'] ?? 8788);
const dbPath = process.env['DATABASE_PATH'] ?? './.local-harness.db';
const store = createSqliteHarnessStore(dbPath);
await store.seedDemoWorkspace();

const app = createMcpApp({
  store,
  hmacSecret: process.env['HARNESS_HMAC_SECRET'],
  posthog: {
    projectToken: process.env['POSTHOG_PROJECT_TOKEN'],
    host: process.env['POSTHOG_HOST'],
    environment: process.env['ENVIRONMENT'] ?? 'development',
  },
});

Bun.serve({
  port,
  fetch: app.fetch,
});

console.log(`@stellar-whatsapp/mcp listening on http://localhost:${port}/mcp (db: ${dbPath})`);
