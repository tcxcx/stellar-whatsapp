import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import {
  AGENT_TARGETS,
  type AgentTargetId,
  buildScopedMcpUrl,
  CANONICAL_API_URL,
  CANONICAL_MCP_URL,
  CANONICAL_MEMORY_URL,
  connectAgentTarget,
  disconnectAgentTarget,
  getAgentStatuses,
  type HarnessScopeOption,
  listAgentTargets,
  resolveAgentTargetId,
} from './agents';

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface CliRuntime {
  readonly fetchImpl: FetchLike;
  readonly homeDir: string;
  readonly platform: NodeJS.Platform;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly writeOut: (text: string) => void;
  readonly writeErr: (text: string) => void;
}

export interface DoctorCheckResult {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
  readonly target: string;
}

export interface DoctorReport {
  readonly ok: boolean;
  readonly checks: readonly DoctorCheckResult[];
}

interface ParsedArgs {
  readonly positionals: string[];
  readonly flags: Map<string, string | boolean>;
}

const VALUE_FLAGS = new Set([
  '--url',
  '--mcp-url',
  '--api-url',
  '--memory-url',
  '--toolsets',
  '--scope',
  '--workspace-id',
  '--home',
  '--wasm-path',
  '--token',
]);

function parseArgs(argv: readonly string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags = new Map<string, string | boolean>();

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token) continue;
    if (token === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      if (eqIdx > 0) {
        flags.set(token.slice(0, eqIdx), token.slice(eqIdx + 1));
        continue;
      }
      if (VALUE_FLAGS.has(token)) {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags.set(token, next);
          i += 1;
          continue;
        }
      }
      flags.set(token, true);
      continue;
    }
    if (token === '-h') {
      flags.set('--help', true);
      continue;
    }
    positionals.push(token);
  }

  return { positionals, flags };
}

function getStringFlag(
  flags: Map<string, string | boolean>,
  ...names: string[]
): string | undefined {
  for (const name of names) {
    const val = flags.get(name);
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return undefined;
}

function getBoolFlag(flags: Map<string, string | boolean>, ...names: string[]): boolean {
  return names.some((name) => flags.get(name) === true);
}

function parseScope(raw: string | undefined): HarnessScopeOption | undefined {
  if (!raw) return undefined;
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'workspace' || normalized === 'personal') {
    return normalized;
  }
  throw new Error(`Invalid --scope "${raw}". Expected "workspace" or "personal".`);
}

function defaultRuntime(overrides?: Partial<CliRuntime>): CliRuntime {
  return {
    fetchImpl: overrides?.fetchImpl ?? fetch,
    homeDir: overrides?.homeDir ?? homedir(),
    platform: overrides?.platform ?? process.platform,
    cwd: overrides?.cwd ?? process.cwd(),
    env: overrides?.env ?? process.env,
    writeOut: overrides?.writeOut ?? ((text) => process.stdout.write(text)),
    writeErr: overrides?.writeErr ?? ((text) => process.stderr.write(text)),
  };
}

function resolveMcpEndpoint(flags: Map<string, string | boolean>, runtime: CliRuntime): string {
  const base =
    getStringFlag(flags, '--url', '--mcp-url') ??
    runtime.env.NEXT_PUBLIC_MCP_URL ??
    CANONICAL_MCP_URL;
  return buildScopedMcpUrl(base, {
    readOnly: getBoolFlag(flags, '--read-only'),
    toolsets: getStringFlag(flags, '--toolsets'),
    scope: parseScope(getStringFlag(flags, '--scope')),
    workspaceId: getStringFlag(flags, '--workspace-id'),
  });
}

export async function callMcpJsonRpc(
  mcpUrl: string,
  method: string,
  params: Record<string, unknown>,
  options?: {
    fetchImpl?: FetchLike;
    authToken?: string;
    id?: string | number;
  }
): Promise<unknown> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  };
  if (options?.authToken) {
    headers.authorization = `Bearer ${options.authToken}`;
  }
  const response = await fetchImpl(mcpUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: options?.id ?? 1,
      method,
      params,
    }),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`MCP request failed (${response.status}): ${text.slice(0, 300)}`);
  }
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed === 'object' && parsed !== null && 'error' in parsed) {
    const errObj = (parsed as { error?: { message?: string } }).error;
    if (errObj) {
      throw new Error(errObj.message ?? 'MCP JSON-RPC error');
    }
  }
  if (typeof parsed === 'object' && parsed !== null && 'result' in parsed) {
    return (parsed as { result: unknown }).result;
  }
  return parsed;
}

export async function callMcpTool(
  mcpUrl: string,
  toolName: 'search' | 'describe' | 'execute_read' | 'execute',
  args: Record<string, unknown>,
  options?: { fetchImpl?: FetchLike; authToken?: string }
): Promise<unknown> {
  return callMcpJsonRpc(
    mcpUrl,
    'tools/call',
    {
      name: toolName,
      arguments: args,
    },
    options
  );
}

async function probeHealthEndpoint(
  name: string,
  url: string,
  fetchImpl: FetchLike
): Promise<DoctorCheckResult> {
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: { accept: 'application/json' },
    });
    if (!response.ok) {
      return {
        name,
        ok: false,
        detail: `HTTP ${response.status}`,
        target: url,
      };
    }
    let detail = 'HTTP 200 ok';
    try {
      const payload: unknown = await response.json();
      if (typeof payload === 'object' && payload !== null && 'service' in payload) {
        const svc = (payload as { service?: unknown }).service;
        if (typeof svc === 'string') {
          detail = `ok (${svc})`;
        }
      }
    } catch {
      return { name, ok: true, detail, target: url };
    }
    return { name, ok: true, detail, target: url };
  } catch (err) {
    return {
      name,
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
      target: url,
    };
  }
}

function deriveHealthUrl(endpointUrl: string): string {
  try {
    const parsed = new URL(endpointUrl);
    parsed.pathname = '/health';
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return `${endpointUrl.replace(/\/+$/, '')}/health`;
  }
}

export async function runDoctor(options?: {
  apiUrl?: string;
  mcpUrl?: string;
  memoryUrl?: string;
  wasmPath?: string;
  cwd?: string;
  fetchImpl?: FetchLike;
}): Promise<DoctorReport> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const cwd = options?.cwd ?? process.cwd();
  const apiHealthUrl = deriveHealthUrl(options?.apiUrl ?? CANONICAL_API_URL);
  const mcpHealthUrl = deriveHealthUrl(options?.mcpUrl ?? CANONICAL_MCP_URL);
  const memoryHealthUrl = deriveHealthUrl(options?.memoryUrl ?? CANONICAL_MEMORY_URL);
  const wasmPath = options?.wasmPath
    ? resolve(cwd, options.wasmPath)
    : join(cwd, 'apps', 'memory', 'wasm', 'memory_core_bg.wasm');

  const [apiCheck, mcpCheck, memoryCheck] = await Promise.all([
    probeHealthEndpoint('api', apiHealthUrl, fetchImpl),
    probeHealthEndpoint('mcp', mcpHealthUrl, fetchImpl),
    probeHealthEndpoint('memory', memoryHealthUrl, fetchImpl),
  ]);

  const wasmExists = existsSync(wasmPath);
  const wasmCheck: DoctorCheckResult = {
    name: 'memory-wasm',
    ok: wasmExists,
    detail: wasmExists ? 'wasm artifact present' : 'missing (run: bun run build:wasm)',
    target: wasmPath,
  };

  const checks = [apiCheck, mcpCheck, memoryCheck, wasmCheck] as const;
  return {
    ok: checks.every((check) => check.ok),
    checks,
  };
}

function formatHelpText(): string {
  return [
    'Stellar WhatsApp CLI',
    '',
    'Usage:',
    '  stellar-wa agents list [--json]',
    '  stellar-wa agents connect <target|all> [--url <mcpUrl>] [--read-only] [--toolsets <csv>] [--scope workspace|personal] [--stdio] [--dry-run] [--json]',
    '  stellar-wa agents disconnect <target|all> [--json]',
    '  stellar-wa agents status [target] [--json]',
    '  stellar-wa search <query> [--url <mcpUrl>] [--include-types] [--json]',
    '  stellar-wa describe <tool> [--url <mcpUrl>] [--json]',
    '  stellar-wa exec <code> [--write] [--url <mcpUrl>] [--json]',
    '  stellar-wa mcp [--url <mcpUrl>] [--read-only] [--toolsets <csv>] [--stdio]',
    '  stellar-wa doctor [--api-url <url>] [--mcp-url <url>] [--memory-url <url>] [--wasm-path <path>] [--json]',
    '',
    `Targets (${AGENT_TARGETS.length}): ${AGENT_TARGETS.map((target) => target.id).join(', ')}`,
  ].join('\n');
}

function renderMcpResult(result: unknown, jsonMode: boolean): string {
  if (jsonMode) {
    return `${JSON.stringify(result, null, 2)}\n`;
  }
  if (
    typeof result === 'object' &&
    result !== null &&
    'content' in result &&
    Array.isArray((result as { content?: unknown[] }).content)
  ) {
    const blocks = (result as { content: Array<{ type?: string; text?: string }> }).content;
    const textParts = blocks
      .filter((block) => block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text ?? '');
    if (textParts.length > 0) {
      return `${textParts.join('\n')}\n`;
    }
  }
  return `${JSON.stringify(result, null, 2)}\n`;
}

async function runStdioBridge(
  mcpUrl: string,
  runtime: CliRuntime,
  authToken?: string
): Promise<number> {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const rawLine of rl) {
    const line = rawLine.trim();
    if (!line) continue;
    let id: string | number | null = null;
    try {
      const request: unknown = JSON.parse(line);
      if (typeof request !== 'object' || request === null) {
        throw new Error('JSON-RPC payload must be an object');
      }
      const rpc = request as {
        id?: string | number;
        method?: string;
        params?: Record<string, unknown>;
      };
      id = rpc.id ?? null;
      const method = typeof rpc.method === 'string' ? rpc.method : '';
      const result = await callMcpJsonRpc(mcpUrl, method, rpc.params ?? {}, {
        fetchImpl: runtime.fetchImpl,
        authToken,
        id: id ?? undefined,
      });
      if (id !== null) {
        runtime.writeOut(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      runtime.writeOut(
        `${JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32603, message } })}\n`
      );
    }
  }
  return 0;
}

function resolveTargetList(rawTarget: string | undefined): AgentTargetId[] {
  if (!rawTarget || rawTarget.trim().toLowerCase() === 'all') {
    return AGENT_TARGETS.map((target) => target.id);
  }
  const parts = rawTarget
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  const resolved: AgentTargetId[] = [];
  for (const part of parts) {
    const id = resolveAgentTargetId(part);
    if (!id) {
      throw new Error(
        `Unknown target "${part}". Valid targets: ${AGENT_TARGETS.map((t) => t.id).join(', ')}`
      );
    }
    if (!resolved.includes(id)) resolved.push(id);
  }
  return resolved;
}

export async function runCli(
  argv: readonly string[],
  runtimeOverrides?: Partial<CliRuntime>
): Promise<number> {
  const runtime = defaultRuntime(runtimeOverrides);
  const { positionals, flags } = parseArgs(argv);
  const jsonMode = getBoolFlag(flags, '--json');
  const command = positionals[0];

  if (!command || command === 'help' || getBoolFlag(flags, '--help')) {
    runtime.writeOut(`${formatHelpText()}\n`);
    return 0;
  }

  try {
    const homeDir = getStringFlag(flags, '--home') ?? runtime.homeDir;
    const authToken =
      getStringFlag(flags, '--token') ??
      runtime.env.STELLAR_WA_ACCESS_TOKEN ??
      runtime.env.HARNESS_ACCESS_TOKEN;

    if (command === 'agents') {
      const subcommand = positionals[1] ?? 'list';

      if (subcommand === 'list') {
        const targets = listAgentTargets();
        if (jsonMode) {
          runtime.writeOut(
            `${JSON.stringify(
              targets.map((target) => ({
                id: target.id,
                label: target.label,
                category: target.category,
                kind: target.kind,
                description: target.description,
                configPath: target.resolveConfigPath(homeDir, runtime.platform),
              })),
              null,
              2
            )}\n`
          );
          return 0;
        }
        for (const target of targets) {
          runtime.writeOut(
            `${target.id.padEnd(13)} [${target.category.padEnd(7)}] ${target.label} - ${target.description}\n`
          );
        }
        return 0;
      }

      if (subcommand === 'connect') {
        const targetArg = positionals[2];
        if (!targetArg) {
          runtime.writeErr('Usage: stellar-wa agents connect <target|all> [options]\n');
          return 1;
        }
        const targetIds = resolveTargetList(targetArg);
        const scope = parseScope(getStringFlag(flags, '--scope'));
        const results = await Promise.all(
          targetIds.map((id) =>
            connectAgentTarget(id, {
              homeDir,
              platform: runtime.platform,
              mcpUrl:
                getStringFlag(flags, '--url', '--mcp-url') ??
                runtime.env.NEXT_PUBLIC_MCP_URL ??
                CANONICAL_MCP_URL,
              apiUrl:
                getStringFlag(flags, '--api-url') ??
                runtime.env.NEXT_PUBLIC_API_URL ??
                CANONICAL_API_URL,
              readOnly: getBoolFlag(flags, '--read-only'),
              toolsets: getStringFlag(flags, '--toolsets'),
              scope,
              workspaceId: getStringFlag(flags, '--workspace-id'),
              stdio: getBoolFlag(flags, '--stdio'),
              dryRun: getBoolFlag(flags, '--dry-run'),
            })
          )
        );
        if (jsonMode) {
          runtime.writeOut(`${JSON.stringify(results, null, 2)}\n`);
          return 0;
        }
        for (const res of results) {
          runtime.writeOut(`[${res.status}] ${res.id} (${res.transport}) -> ${res.configPath}\n`);
          if (res.deeplink) {
            runtime.writeOut(`  deeplink: ${res.deeplink}\n`);
          }
          if (res.instructions) {
            runtime.writeOut(`  next: ${res.instructions}\n`);
          }
        }
        return 0;
      }

      if (subcommand === 'disconnect') {
        const targetArg = positionals[2];
        if (!targetArg) {
          runtime.writeErr('Usage: stellar-wa agents disconnect <target|all> [--json]\n');
          return 1;
        }
        const targetIds = resolveTargetList(targetArg);
        const results = await Promise.all(
          targetIds.map((id) =>
            disconnectAgentTarget(id, {
              homeDir,
              platform: runtime.platform,
              dryRun: getBoolFlag(flags, '--dry-run'),
            })
          )
        );
        if (jsonMode) {
          runtime.writeOut(`${JSON.stringify(results, null, 2)}\n`);
          return 0;
        }
        for (const res of results) {
          runtime.writeOut(`[${res.status}] ${res.id} -> ${res.configPath}\n`);
        }
        return 0;
      }

      if (subcommand === 'status') {
        const targetArg = positionals[2];
        const targetIds = targetArg ? resolveTargetList(targetArg) : undefined;
        const statuses = await getAgentStatuses({
          homeDir,
          platform: runtime.platform,
          targets: targetIds,
        });
        if (jsonMode) {
          runtime.writeOut(`${JSON.stringify(statuses, null, 2)}\n`);
          return 0;
        }
        for (const status of statuses) {
          const badge = status.configured
            ? status.healthy
              ? 'connected'
              : 'degraded '
            : 'unlinked ';
          runtime.writeOut(
            `${status.id.padEnd(13)} ${badge} ${status.endpoint ?? status.configPath}\n`
          );
        }
        return 0;
      }

      runtime.writeErr(
        `Unknown agents subcommand "${subcommand}". Use list, connect, disconnect, or status.\n`
      );
      return 1;
    }

    if (command === 'search') {
      const query = positionals.slice(1).join(' ').trim();
      if (!query) {
        runtime.writeErr('Usage: stellar-wa search <query> [--url <mcpUrl>] [--include-types]\n');
        return 1;
      }
      const mcpUrl = resolveMcpEndpoint(flags, runtime);
      const result = await callMcpTool(
        mcpUrl,
        'search',
        {
          query,
          ...(getBoolFlag(flags, '--include-types') ? { includeTypes: true } : {}),
        },
        { fetchImpl: runtime.fetchImpl, authToken }
      );
      runtime.writeOut(renderMcpResult(result, jsonMode));
      return 0;
    }

    if (command === 'describe') {
      const tool = positionals[1]?.trim();
      if (!tool) {
        runtime.writeErr('Usage: stellar-wa describe <tool> [--url <mcpUrl>]\n');
        return 1;
      }
      const mcpUrl = resolveMcpEndpoint(flags, runtime);
      const result = await callMcpTool(
        mcpUrl,
        'describe',
        { tool },
        { fetchImpl: runtime.fetchImpl, authToken }
      );
      runtime.writeOut(renderMcpResult(result, jsonMode));
      return 0;
    }

    if (command === 'exec') {
      const code = positionals.slice(1).join(' ').trim();
      if (!code) {
        runtime.writeErr('Usage: stellar-wa exec <code> [--write] [--url <mcpUrl>]\n');
        return 1;
      }
      const allowWrite = getBoolFlag(flags, '--write');
      const mcpUrl = resolveMcpEndpoint(flags, runtime);
      const result = await callMcpTool(
        mcpUrl,
        allowWrite ? 'execute' : 'execute_read',
        { code },
        { fetchImpl: runtime.fetchImpl, authToken }
      );
      runtime.writeOut(renderMcpResult(result, jsonMode));
      return 0;
    }

    if (command === 'mcp') {
      const mcpUrl = resolveMcpEndpoint(flags, runtime);
      if (getBoolFlag(flags, '--stdio')) {
        return runStdioBridge(mcpUrl, runtime, authToken);
      }
      const payload = {
        mode: 'stdio-or-http',
        httpUrl: mcpUrl,
        stdioCommand: 'bunx',
        stdioArgs: ['stellar-wa', 'mcp', '--stdio', '--url', mcpUrl],
        instructions: [
          `HTTP MCP endpoint: ${mcpUrl}`,
          `Stdio bridge: stellar-wa mcp --stdio --url ${mcpUrl}`,
          'Connect a client automatically: stellar-wa agents connect cursor',
        ],
      };
      if (jsonMode) {
        runtime.writeOut(`${JSON.stringify(payload, null, 2)}\n`);
      } else {
        runtime.writeOut(`${payload.instructions.join('\n')}\n`);
      }
      return 0;
    }

    if (command === 'doctor') {
      const report = await runDoctor({
        apiUrl:
          getStringFlag(flags, '--api-url') ?? runtime.env.NEXT_PUBLIC_API_URL ?? CANONICAL_API_URL,
        mcpUrl:
          getStringFlag(flags, '--url', '--mcp-url') ??
          runtime.env.NEXT_PUBLIC_MCP_URL ??
          CANONICAL_MCP_URL,
        memoryUrl:
          getStringFlag(flags, '--memory-url') ??
          runtime.env.MEMORY_BRAIN_URL ??
          CANONICAL_MEMORY_URL,
        wasmPath: getStringFlag(flags, '--wasm-path'),
        cwd: runtime.cwd,
        fetchImpl: runtime.fetchImpl,
      });
      if (jsonMode) {
        runtime.writeOut(`${JSON.stringify(report, null, 2)}\n`);
      } else {
        for (const check of report.checks) {
          runtime.writeOut(
            `${check.ok ? 'PASS' : 'FAIL'} ${check.name.padEnd(12)} ${check.detail} (${check.target})\n`
          );
        }
      }
      return report.ok ? 0 : 1;
    }

    runtime.writeErr(`Unknown command "${command}". Run "stellar-wa --help" for usage.\n`);
    return 1;
  } catch (err) {
    runtime.writeErr(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}
