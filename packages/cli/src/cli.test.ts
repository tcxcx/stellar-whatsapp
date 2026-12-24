import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  AGENT_TARGETS,
  HARNESS_SERVER_KEY,
  buildScopedMcpUrl,
  connectAgentTarget,
  disconnectAgentTarget,
  getAgentStatuses,
  listAgentTargets,
  resolveAgentTargetId,
} from './agents';
import { type FetchLike, runCli } from './commands';

const tempDirs: string[] = [];

async function makeTempHome(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'stellar-wa-cli-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  const dirs = tempDirs.splice(0);
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('CLI agent connectors', () => {
  test('exposes 9 MCP clients and WhatsApp as the sole messaging channel', () => {
    const targets = listAgentTargets();
    expect(targets).toHaveLength(10);
    const ids = targets.map((t) => t.id);
    expect(ids).toEqual([
      'grok-bot',
      'grok',
      'claude-code',
      'claude',
      'cursor',
      'antigravity',
      'codex',
      'vscode',
      'windsurf',
      'whatsapp',
    ]);
    expect(resolveAgentTargetId('agy')).toBe('antigravity');
    expect(resolveAgentTargetId('wa')).toBe('whatsapp');
    expect(resolveAgentTargetId('slack')).toBeNull();
    expect(resolveAgentTargetId('telegram')).toBeNull();
    expect(resolveAgentTargetId('tg')).toBeNull();
    expect(resolveAgentTargetId('discord')).toBeNull();
    expect(resolveAgentTargetId('sms')).toBeNull();
    expect(resolveAgentTargetId('unknown-agent')).toBeNull();
  });

  test('rejects unsupported channels such as slack, telegram, discord, and sms', async () => {
    const homeDir = await makeTempHome();
    const unsupportedChannels = ['slack', 'telegram', 'discord', 'sms'] as const;

    await Promise.all(
      unsupportedChannels.map(async (unsupported) => {
        await expect(connectAgentTarget(unsupported, { homeDir })).rejects.toThrow(
          `Unknown agent target "${unsupported}"`
        );

        let errOut = '';
        const code = await runCli(['agents', 'connect', unsupported], {
          homeDir,
          writeOut: () => {},
          writeErr: (chunk) => {
            errOut += chunk;
          },
        });
        expect(code).toBe(1);
        expect(errOut).toContain(`Unknown target "${unsupported}"`);
      })
    );
  });

  test('buildScopedMcpUrl appends read_only, toolsets, scope, and workspaceId', () => {
    const url = buildScopedMcpUrl('https://mcp.example.com/mcp', {
      readOnly: true,
      toolsets: ['whatsapp', 'approvals', 'whatsapp'],
      scope: 'workspace',
      workspaceId: 'ws_123',
    });
    const parsed = new URL(url);
    expect(parsed.searchParams.get('read_only')).toBe('true');
    expect(parsed.searchParams.get('toolsets')).toBe('whatsapp,approvals');
    expect(parsed.searchParams.get('scope')).toBe('workspace');
    expect(parsed.searchParams.get('workspaceId')).toBe('ws_123');
  });

  test('connects, reports healthy status, and disconnects all 10 targets cleanly in temp HOME', async () => {
    const homeDir = await makeTempHome();
    const mcpUrl = 'https://mcp.example.com/mcp';

    const connectResults = await Promise.all(
      AGENT_TARGETS.map((spec) =>
        connectAgentTarget(spec.id, {
          homeDir,
          platform: 'darwin',
          mcpUrl,
          apiUrl: 'https://api.example.com',
          readOnly: true,
          toolsets: 'whatsapp,approvals',
          scope: 'workspace',
        })
      )
    );
    for (const connectResult of connectResults) {
      expect(connectResult.status).toBe('configured');
      expect(existsSync(connectResult.configPath)).toBe(true);
    }

    const whatsappConnect = connectResults.find((res) => res.id === 'whatsapp');
    expect(whatsappConnect?.configPath).toBe(
      join(homeDir, '.stellar-whatsapp', 'channels', 'whatsapp.json')
    );

    const statusesAfterConnect = await getAgentStatuses({ homeDir, platform: 'darwin' });
    expect(statusesAfterConnect).toHaveLength(10);
    for (const status of statusesAfterConnect) {
      expect(status.configured).toBe(true);
      expect(status.healthy).toBe(true);
      expect(status.issues).toEqual([]);
    }

    const disconnectResults = await Promise.all(
      AGENT_TARGETS.map((spec) =>
        disconnectAgentTarget(spec.id, {
          homeDir,
          platform: 'darwin',
        })
      )
    );
    for (const disconnectResult of disconnectResults) {
      expect(disconnectResult.status).toBe('removed');
    }

    const statusesAfterDisconnect = await getAgentStatuses({ homeDir, platform: 'darwin' });
    for (const status of statusesAfterDisconnect) {
      expect(status.configured).toBe(false);
    }
  });

  test('preserves sibling servers in JSON and TOML configs on connect and disconnect', async () => {
    const homeDir = await makeTempHome();

    const cursorPath = join(homeDir, '.cursor', 'mcp.json');
    await mkdir(dirname(cursorPath), { recursive: true });
    await writeFile(
      cursorPath,
      JSON.stringify({ mcpServers: { existing: { url: 'https://other.example/mcp' } } }, null, 2),
      'utf8'
    );

    const codexPath = join(homeDir, '.codex', 'config.toml');
    await mkdir(dirname(codexPath), { recursive: true });
    await writeFile(
      codexPath,
      [
        'model = "o4-mini"',
        '',
        '[mcp_servers.other]',
        'url = "https://other.example/mcp"',
        '',
      ].join('\n'),
      'utf8'
    );

    await connectAgentTarget('cursor', { homeDir, mcpUrl: 'https://mcp.example/mcp' });
    await connectAgentTarget('codex', { homeDir, mcpUrl: 'https://mcp.example/mcp' });

    const cursorJson = JSON.parse(await readFile(cursorPath, 'utf8')) as {
      mcpServers: Record<string, { url?: string }>;
    };
    expect(cursorJson.mcpServers.existing?.url).toBe('https://other.example/mcp');
    expect(cursorJson.mcpServers[HARNESS_SERVER_KEY]?.url).toBe('https://mcp.example/mcp');
    expect(existsSync(`${cursorPath}.stellar-whatsapp.backup`)).toBe(true);

    const codexToml = await readFile(codexPath, 'utf8');
    expect(codexToml).toContain('[mcp_servers.other]');
    expect(codexToml).toContain(`[mcp_servers.${HARNESS_SERVER_KEY}]`);
    expect(codexToml).toContain('url = "https://mcp.example/mcp"');

    await disconnectAgentTarget('cursor', { homeDir });
    await disconnectAgentTarget('codex', { homeDir });

    const cursorAfter = JSON.parse(await readFile(cursorPath, 'utf8')) as {
      mcpServers: Record<string, unknown>;
    };
    expect(cursorAfter.mcpServers.existing).toBeDefined();
    expect(cursorAfter.mcpServers[HARNESS_SERVER_KEY]).toBeUndefined();

    const codexAfter = await readFile(codexPath, 'utf8');
    expect(codexAfter).toContain('[mcp_servers.other]');
    expect(codexAfter).not.toContain(`[mcp_servers.${HARNESS_SERVER_KEY}]`);
  });

  test('writes Grok Bot manifest and builds Cursor, Claude, and VS Code 1-click deeplinks', async () => {
    const homeDir = await makeTempHome();
    const mcpUrl = 'https://mcp.example.com/mcp';

    const grokBot = await connectAgentTarget('grok-bot', {
      homeDir,
      mcpUrl,
      readOnly: true,
      toolsets: 'whatsapp',
    });
    expect(grokBot.configPath).toBe(join(homeDir, '.grokbot', 'stellar-whatsapp-mcp.json'));
    const manifest = JSON.parse(await readFile(grokBot.configPath, 'utf8')) as {
      name: string;
      url: string;
      readOnly: boolean;
      stdioFallback: { command: string; args: string[] };
    };
    expect(manifest.name).toBe(HARNESS_SERVER_KEY);
    expect(manifest.url).toBe('https://mcp.example.com/mcp?read_only=true&toolsets=whatsapp');
    expect(manifest.readOnly).toBe(true);
    expect(manifest.stdioFallback.command).toBe('bunx');
    expect(manifest.stdioFallback.args[0]).toBe('stellar-wa');

    const cursor = await connectAgentTarget('cursor', { homeDir, mcpUrl });
    expect(cursor.deeplink).toStartWith('cursor://anysphere.cursor-deeplink/mcp/install?');
    const cursorParams = new URL(cursor.deeplink!).searchParams;
    const decodedCursorConfig = JSON.parse(
      Buffer.from(cursorParams.get('config')!, 'base64').toString('utf8')
    ) as { url: string };
    expect(decodedCursorConfig.url).toBe(mcpUrl);

    const claude = await connectAgentTarget('claude', { homeDir, platform: 'darwin', mcpUrl });
    expect(claude.deeplink).toContain(
      'https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Stellar%20WhatsApp'
    );
    expect(claude.deeplink).toContain(encodeURIComponent(mcpUrl));

    const vscode = await connectAgentTarget('vscode', { homeDir, platform: 'darwin', mcpUrl });
    expect(vscode.deeplink).toStartWith('https://vscode.dev/redirect/mcp/install?');
    expect(vscode.deeplink).toContain(
      encodeURIComponent(JSON.stringify({ type: 'http', url: mcpUrl }))
    );
  });
});

describe('CLI commands', () => {
  test('routes search, describe, exec (default read-only vs --write), and doctor', async () => {
    const homeDir = await makeTempHome();
    const wasmFile = join(homeDir, 'apps', 'memory', 'wasm', 'memory_core_bg.wasm');
    await mkdir(dirname(wasmFile), { recursive: true });
    await writeFile(wasmFile, new Uint8Array([0, 97, 115, 109]));

    const capturedTools: string[] = [];
    const fetchImpl: FetchLike = async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/health')) {
        return new Response(JSON.stringify({ ok: true, service: 'mock-svc' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        params?: { name?: string; arguments?: Record<string, unknown> };
      };
      if (body.params?.name) capturedTools.push(body.params.name);
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          result: { content: [{ type: 'text', text: `called:${body.params?.name}` }] },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    };

    let out = '';
    const runtime = {
      homeDir,
      cwd: homeDir,
      fetchImpl,
      writeOut: (chunk: string) => {
        out += chunk;
      },
      writeErr: () => {},
    };

    expect(await runCli(['search', 'approvals'], runtime)).toBe(0);
    expect(await runCli(['describe', 'whatsapp.list_items'], runtime)).toBe(0);
    expect(await runCli(['exec', 'return await tools.whatsapp.list_items()'], runtime)).toBe(0);
    expect(
      await runCli(['exec', 'return await tools.whatsapp.stage_transfer()', '--write'], runtime)
    ).toBe(0);
    expect(capturedTools).toEqual(['search', 'describe', 'execute_read', 'execute']);

    out = '';
    const doctorCode = await runCli(['doctor', '--json'], runtime);
    expect(doctorCode).toBe(0);
    const doctorJson = JSON.parse(out) as {
      ok: boolean;
      checks: Array<{ name: string; ok: boolean }>;
    };
    expect(doctorJson.ok).toBe(true);
    expect(doctorJson.checks.map((c) => c.name)).toEqual(['api', 'mcp', 'memory', 'memory-wasm']);
  });
});
