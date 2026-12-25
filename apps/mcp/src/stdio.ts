import { createInterface } from 'node:readline';
import { createMemoryHarnessStore, DEMO_USER_ID, DEMO_WORKSPACE_ID } from '@stellar-whatsapp/db';
import { createSqliteHarnessStore } from '@stellar-whatsapp/db/sqlite';
import { createEnvAudioTranscriber, createEnvMediaDocumentParser } from './media';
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

  const googleApiKey =
    process.env['GOOGLE_API_KEY']?.trim() || process.env['GEMINI_API_KEY']?.trim() || undefined;
  const transcribeAudio = createEnvAudioTranscriber({
    whatsappAccessToken: process.env['WHATSAPP_ACCESS_TOKEN'],
    googleApiKey,
    openaiApiKey: process.env['OPENAI_API_KEY'],
  });
  const parseMediaDocument = createEnvMediaDocumentParser({
    whatsappAccessToken: process.env['WHATSAPP_ACCESS_TOKEN'],
    googleApiKey,
    openaiApiKey: process.env['OPENAI_API_KEY'],
  });

  const server = createCodeModeMcpServer({
    store,
    transcribeAudio,
    parseMediaDocument,
    providers: {
      diditApiKey: process.env['DIDIT_API_KEY'],
      diditWorkflowId: process.env['DIDIT_WORKFLOW_ID'],
      diditCallbackUrl: process.env['DIDIT_CALLBACK_URL'],
      reloadlyClientId: process.env['RELOADLY_CLIENT_ID'],
      reloadlyClientSecret: process.env['RELOADLY_CLIENT_SECRET'],
      reloadlySandbox: process.env['RELOADLY_SANDBOX'] === 'true',
      stripeSecretKey: process.env['STRIPE_SECRET_KEY'],
      coinbaseOnrampAppId: process.env['COINBASE_ONRAMP_APP_ID'],
      coinbaseOnrampApiKey: process.env['COINBASE_ONRAMP_API_KEY'],
      approvalPublicUrl: process.env['APPROVAL_PUBLIC_URL'],
      publicAppUrl: process.env['NEXT_PUBLIC_APP_URL'],
      arcRpcUrl: process.env['ARC_RPC_URL'],
      goldskyEdgeApiKey: process.env['GOLDSKY_EDGE_API_KEY'],
    },
    stellarNetwork:
      process.env['STELLAR_NETWORK'] === 'stellar-mainnet' ? 'stellar-mainnet' : 'stellar-testnet',
    sorobanRpcUrl: process.env['STELLAR_SOROBAN_RPC_URL'],
    horizonUrl: process.env['STELLAR_HORIZON_URL'],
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
