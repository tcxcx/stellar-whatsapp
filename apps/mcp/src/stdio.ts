import { createInterface } from 'node:readline';
import { createMemoryHarnessStore, DEMO_USER_ID, DEMO_WORKSPACE_ID } from '@stellar-whatsapp/db';
import { createSqliteHarnessStore } from '@stellar-whatsapp/db/sqlite';
import { createCodeModeMcpServer, type JsonRpcRequest, parseToolsetsParam } from './server';

async function main() {
  const dbPath = process.env['DATABASE_PATH'];
  const store = dbPath ? createSqliteHarnessStore(dbPath) : createMemoryHarnessStore();
  await store.seedDemoWorkspace();

  const readOnly = ['true', '1', 'yes'].includes(
    (process.env['MCP_READ_ONLY'] ?? '').trim().toLowerCase()
  );
  const parsedToolsets = parseToolsetsParam(process.env['MCP_TOOLSETS']);
  if (!parsedToolsets.ok) {
    process.stderr.write(
      `Invalid MCP_TOOLSETS: ${parsedToolsets.unknownToolsets.join(', ')}. Allowed: ${parsedToolsets.allowedToolsets.join(', ')}\n`
    );
    process.exit(1);
  }

  const server = createCodeModeMcpServer({
    store,
    posthog: {
      projectToken: process.env['POSTHOG_PROJECT_TOKEN'],
      host: process.env['POSTHOG_HOST'],
      environment: process.env['ENVIRONMENT'] ?? 'development',
    },
  });

  const caller = {
    workspaceId: process.env['MCP_WORKSPACE_ID'] ?? DEMO_WORKSPACE_ID,
    actorId: process.env['MCP_ACTOR_ID'] ?? DEMO_USER_ID,
    scope: (process.env['MCP_SCOPE'] === 'personal' ? 'personal' : 'workspace') as
      | 'personal'
      | 'workspace',
    readOnly,
    toolsets: parsedToolsets.toolsets,
    sessionId: process.env['MCP_SESSION_ID'] ?? `stdio-${crypto.randomUUID()}`,
    channel: 'cli',
  };

  const rl = createInterface({
    input: process.stdin,
    crlfDelay: Number.POSITIVE_INFINITY,
  });

  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let request: JsonRpcRequest;
    try {
      request = JSON.parse(trimmed) as JsonRpcRequest;
    } catch {
      process.stdout.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Parse error: invalid JSON line.' },
        })}\n`
      );
      continue;
    }

    const response = await server.handleJsonRpc(request, caller);
    if (request.id !== undefined) {
      process.stdout.write(`${JSON.stringify(response)}\n`);
    }
  }
}

void main();
