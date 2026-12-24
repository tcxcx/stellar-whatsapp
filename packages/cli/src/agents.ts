import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const CANONICAL_MCP_URL = 'http://localhost:8788/mcp';
export const CANONICAL_API_URL = 'http://localhost:8787';
export const CANONICAL_MEMORY_URL = 'http://localhost:8793';
export const CANONICAL_MCP_PACKAGE = '@stellar-whatsapp/mcp';
export const HARNESS_SERVER_KEY = 'stellar-whatsapp';

export type McpAgentTargetId =
  | 'grok-bot'
  | 'grok'
  | 'claude-code'
  | 'claude'
  | 'cursor'
  | 'antigravity'
  | 'codex'
  | 'vscode'
  | 'windsurf';

export type ChannelAgentTargetId = 'whatsapp';

export type AgentTargetId = McpAgentTargetId | ChannelAgentTargetId;

export type AgentTargetCategory = 'mcp' | 'channel';

export type AgentTargetKind = 'mcp-json' | 'mcp-toml' | 'grok-bot-manifest' | 'channel-binding';

export type HarnessScopeOption = 'workspace' | 'personal';

export interface ScopedMcpUrlOptions {
  readonly readOnly?: boolean;
  readonly toolsets?: string | readonly string[];
  readonly scope?: HarnessScopeOption;
  readonly workspaceId?: string;
}

export interface AgentTargetSpec {
  readonly id: AgentTargetId;
  readonly label: string;
  readonly category: AgentTargetCategory;
  readonly aliases: readonly string[];
  readonly kind: AgentTargetKind;
  readonly jsonRootKey?: 'mcpServers' | 'servers';
  readonly description: string;
  readonly resolveConfigPath: (homeDir: string, platform?: NodeJS.Platform) => string;
  readonly buildInstallDeeplink?: (mcpUrl: string) => string;
  readonly channelWebhookPath?: string;
  readonly requiredEnvVars?: readonly string[];
}

export interface ConnectAgentOptions {
  readonly homeDir?: string;
  readonly platform?: NodeJS.Platform;
  readonly mcpUrl?: string;
  readonly apiUrl?: string;
  readonly readOnly?: boolean;
  readonly toolsets?: string | readonly string[];
  readonly scope?: HarnessScopeOption;
  readonly workspaceId?: string;
  readonly stdio?: boolean;
  readonly dryRun?: boolean;
}

export interface DisconnectAgentOptions {
  readonly homeDir?: string;
  readonly platform?: NodeJS.Platform;
  readonly dryRun?: boolean;
}

export interface AgentStatusOptions {
  readonly homeDir?: string;
  readonly platform?: NodeJS.Platform;
  readonly targets?: readonly AgentTargetId[];
}

export interface AgentConnectResult {
  readonly id: AgentTargetId;
  readonly label: string;
  readonly category: AgentTargetCategory;
  readonly status: 'configured' | 'dry-run';
  readonly transport: 'http' | 'stdio' | 'webhook';
  readonly endpoint: string;
  readonly configPath: string;
  readonly backupPath: string;
  readonly backedUp: boolean;
  readonly deeplink?: string;
  readonly instructions?: string;
}

export interface AgentDisconnectResult {
  readonly id: AgentTargetId;
  readonly label: string;
  readonly status: 'removed' | 'not-configured' | 'dry-run';
  readonly configPath: string;
}

export interface AgentConnectorStatus {
  readonly id: AgentTargetId;
  readonly label: string;
  readonly category: AgentTargetCategory;
  readonly configured: boolean;
  readonly healthy: boolean;
  readonly transport: 'http' | 'stdio' | 'webhook' | null;
  readonly endpoint: string | null;
  readonly issues: readonly string[];
  readonly configPath: string;
  readonly backupPath: string;
  readonly backupExists: boolean;
  readonly deeplink?: string;
}

function encodeBase64Utf8(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64');
}

function normalizeToolsets(toolsets: string | readonly string[] | undefined): string | null {
  if (!toolsets) return null;
  const parts = (typeof toolsets === 'string' ? toolsets.split(',') : toolsets)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;
  return Array.from(new Set(parts)).join(',');
}

export function buildScopedMcpUrl(baseUrl: string, options?: ScopedMcpUrlOptions): string {
  try {
    const parsed = new URL(baseUrl);
    if (options?.readOnly) {
      parsed.searchParams.set('read_only', 'true');
    }
    const normalizedToolsets = normalizeToolsets(options?.toolsets);
    if (normalizedToolsets) {
      parsed.searchParams.set('toolsets', normalizedToolsets);
    }
    if (options?.scope) {
      parsed.searchParams.set('scope', options.scope);
    }
    if (options?.workspaceId) {
      parsed.searchParams.set('workspaceId', options.workspaceId);
    }
    return parsed.toString();
  } catch {
    return baseUrl;
  }
}

export const AGENT_TARGETS: readonly AgentTargetSpec[] = [
  {
    id: 'grok-bot',
    label: 'Grok Bot',
    category: 'mcp',
    aliases: ['grok-bot', 'grok_bot', 'grok bot', 'grokbot'],
    kind: 'grok-bot-manifest',
    description: 'Grok Bot hosted and local MCP manifest (~/.grokbot/stellar-whatsapp-mcp.json)',
    resolveConfigPath: (homeDir) => join(homeDir, '.grokbot', 'stellar-whatsapp-mcp.json'),
  },
  {
    id: 'grok',
    label: 'Grok CLI',
    category: 'mcp',
    aliases: ['grok', 'grok-cli', 'grok_cli', 'grok-build'],
    kind: 'mcp-toml',
    description: 'Grok CLI MCP configuration (~/.grok/config.toml)',
    resolveConfigPath: (homeDir) => join(homeDir, '.grok', 'config.toml'),
  },
  {
    id: 'claude-code',
    label: 'Claude Code',
    category: 'mcp',
    aliases: ['claude-code', 'claude code', 'claude_code', 'claudecode'],
    kind: 'mcp-json',
    jsonRootKey: 'mcpServers',
    description: 'Claude Code CLI MCP configuration (~/.claude.json)',
    resolveConfigPath: (homeDir) => join(homeDir, '.claude.json'),
  },
  {
    id: 'claude',
    label: 'Claude Desktop',
    category: 'mcp',
    aliases: ['claude', 'claude-desktop', 'claude_desktop', 'claude desktop'],
    kind: 'mcp-json',
    jsonRootKey: 'mcpServers',
    description: 'Claude Desktop MCP configuration and 1-click custom connector deeplink',
    resolveConfigPath: (homeDir, platform = process.platform) =>
      platform === 'darwin'
        ? join(homeDir, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
        : platform === 'win32'
          ? join(homeDir, 'AppData', 'Roaming', 'Claude', 'claude_desktop_config.json')
          : join(homeDir, '.config', 'Claude', 'claude_desktop_config.json'),
    buildInstallDeeplink: (mcpUrl) =>
      `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Stellar%20WhatsApp&connectorUrl=${encodeURIComponent(mcpUrl)}`,
  },
  {
    id: 'cursor',
    label: 'Cursor',
    category: 'mcp',
    aliases: ['cursor', 'cursor-ide'],
    kind: 'mcp-json',
    jsonRootKey: 'mcpServers',
    description: 'Cursor IDE MCP configuration (~/.cursor/mcp.json) and 1-click deeplink',
    resolveConfigPath: (homeDir) => join(homeDir, '.cursor', 'mcp.json'),
    buildInstallDeeplink: (mcpUrl) =>
      `cursor://anysphere.cursor-deeplink/mcp/install?name=${HARNESS_SERVER_KEY}&config=${encodeURIComponent(
        encodeBase64Utf8(JSON.stringify({ url: mcpUrl }))
      )}`,
  },
  {
    id: 'antigravity',
    label: 'Antigravity',
    category: 'mcp',
    aliases: ['antigravity', 'agy', 'gemini'],
    kind: 'mcp-json',
    jsonRootKey: 'mcpServers',
    description: 'Antigravity / Gemini MCP configuration (~/.gemini/config/mcp_config.json)',
    resolveConfigPath: (homeDir) => join(homeDir, '.gemini', 'config', 'mcp_config.json'),
  },
  {
    id: 'codex',
    label: 'OpenAI Codex',
    category: 'mcp',
    aliases: ['codex', 'openai-codex', 'codex-cli'],
    kind: 'mcp-toml',
    description: 'OpenAI Codex CLI MCP configuration (~/.codex/config.toml)',
    resolveConfigPath: (homeDir) => join(homeDir, '.codex', 'config.toml'),
  },
  {
    id: 'vscode',
    label: 'VS Code',
    category: 'mcp',
    aliases: ['vscode', 'vs-code', 'vs_code', 'vs code', 'code'],
    kind: 'mcp-json',
    jsonRootKey: 'servers',
    description: 'VS Code MCP configuration (User/mcp.json) and 1-click redirect deeplink',
    resolveConfigPath: (homeDir, platform = process.platform) =>
      platform === 'darwin'
        ? join(homeDir, 'Library', 'Application Support', 'Code', 'User', 'mcp.json')
        : platform === 'win32'
          ? join(homeDir, 'AppData', 'Roaming', 'Code', 'User', 'mcp.json')
          : join(homeDir, '.config', 'Code', 'User', 'mcp.json'),
    buildInstallDeeplink: (mcpUrl) =>
      `https://vscode.dev/redirect/mcp/install?name=${HARNESS_SERVER_KEY}&config=${encodeURIComponent(
        JSON.stringify({ type: 'http', url: mcpUrl })
      )}`,
  },
  {
    id: 'windsurf',
    label: 'Windsurf',
    category: 'mcp',
    aliases: ['windsurf', 'codeium', 'codeium-windsurf'],
    kind: 'mcp-json',
    jsonRootKey: 'mcpServers',
    description: 'Windsurf IDE MCP configuration (~/.codeium/windsurf/mcp_config.json)',
    resolveConfigPath: (homeDir) => join(homeDir, '.codeium', 'windsurf', 'mcp_config.json'),
  },
  {
    id: 'whatsapp',
    label: 'WhatsApp',
    category: 'channel',
    aliases: ['whatsapp', 'wa', 'whatsapp-cloud'],
    kind: 'channel-binding',
    description:
      'WhatsApp Meta Cloud API webhook binding (~/.stellar-whatsapp/channels/whatsapp.json)',
    resolveConfigPath: (homeDir) => join(homeDir, '.stellar-whatsapp', 'channels', 'whatsapp.json'),
    channelWebhookPath: '/v1/channels/whatsapp/webhook',
    requiredEnvVars: [
      'WHATSAPP_APP_SECRET',
      'WHATSAPP_VERIFY_TOKEN',
      'WHATSAPP_ACCESS_TOKEN',
      'WHATSAPP_PHONE_NUMBER_ID',
    ],
  },
];

export function listAgentTargets(): readonly AgentTargetSpec[] {
  return AGENT_TARGETS;
}

export function resolveAgentTargetId(raw: string): AgentTargetId | null {
  const normalized = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  for (const spec of AGENT_TARGETS) {
    if (spec.id === normalized || spec.aliases.includes(normalized)) {
      return spec.id;
    }
  }
  return null;
}

function getTargetSpecOrThrow(target: AgentTargetId | string): AgentTargetSpec {
  const resolved = resolveAgentTargetId(target);
  if (!resolved) {
    const valid = AGENT_TARGETS.map((item) => item.id).join(', ');
    throw new Error(`Unknown agent target "${target}". Valid targets: ${valid}`);
  }
  const spec = AGENT_TARGETS.find((item) => item.id === resolved);
  if (!spec) {
    throw new Error(`Agent target spec missing for "${resolved}"`);
  }
  return spec;
}

function tomlString(value: string): string {
  return JSON.stringify(value).replace(/\u007f/g, '\\u007f');
}

function buildStdioArgs(mcpUrl: string, options?: ConnectAgentOptions): string[] {
  const args = ['stellar-wa', 'mcp', '--stdio', '--url', mcpUrl];
  if (options?.readOnly) args.push('--read-only');
  const toolsets = normalizeToolsets(options?.toolsets);
  if (toolsets) args.push('--toolsets', toolsets);
  return args;
}

function buildMcpJsonEntry(
  mcpUrl: string,
  options: {
    stdio: boolean;
    includeServerUrl: boolean;
    connectOptions?: ConnectAgentOptions;
  }
): Record<string, unknown> {
  const env: Record<string, string> = {};
  if (options.connectOptions?.scope) env.HARNESS_SCOPE = options.connectOptions.scope;
  if (options.connectOptions?.workspaceId) {
    env.HARNESS_WORKSPACE_ID = options.connectOptions.workspaceId;
  }
  const stdioEntry: Record<string, unknown> = {
    type: 'stdio',
    command: 'bunx',
    args: buildStdioArgs(mcpUrl, options.connectOptions),
    ...(Object.keys(env).length > 0 ? { env } : {}),
  };
  if (options.stdio) {
    return stdioEntry;
  }
  return {
    type: 'http',
    url: mcpUrl,
    ...(options.includeServerUrl ? { serverUrl: mcpUrl } : {}),
    stdioFallback: stdioEntry,
  };
}

function findTomlSectionRange(
  lines: readonly string[],
  header: string
): { start: number; end: number } | null {
  const start = lines.findIndex((line) => line.trim() === header);
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    const trimmed = lines[i]?.trim() ?? '';
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      end = i;
      break;
    }
  }
  return { start, end };
}

function upsertTomlMcpBlock(
  existingContent: string,
  mcpUrl: string,
  options: { stdio: boolean; connectOptions?: ConnectAgentOptions }
): string {
  const header = `[mcp_servers.${HARNESS_SERVER_KEY}]`;
  const blockLines: string[] = [header];
  if (options.stdio) {
    const args = buildStdioArgs(mcpUrl, options.connectOptions)
      .map((arg) => tomlString(arg))
      .join(', ');
    blockLines.push('command = "bunx"');
    blockLines.push(`args = [${args}]`);
  } else {
    blockLines.push(`url = ${tomlString(mcpUrl)}`);
  }

  const envPairs: string[] = [];
  if (options.connectOptions?.scope) {
    envPairs.push(`HARNESS_SCOPE = ${tomlString(options.connectOptions.scope)}`);
  }
  if (options.connectOptions?.workspaceId) {
    envPairs.push(`HARNESS_WORKSPACE_ID = ${tomlString(options.connectOptions.workspaceId)}`);
  }
  if (envPairs.length > 0) {
    blockLines.push(`env = { ${envPairs.join(', ')} }`);
  }

  const normalized = existingContent.replace(/\r\n/g, '\n');
  const lines = normalized.length > 0 ? normalized.split('\n') : [];
  const range = findTomlSectionRange(lines, header);
  if (range) {
    const before = lines.slice(0, range.start);
    const after = lines.slice(range.end);
    const merged = [...before, ...blockLines, ...(after.length > 0 ? ['', ...after] : [])];
    return `${merged
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trimEnd()}\n`;
  }
  const trimmed = normalized.trimEnd();
  return trimmed.length > 0
    ? `${trimmed}\n\n${blockLines.join('\n')}\n`
    : `${blockLines.join('\n')}\n`;
}

function removeTomlMcpBlock(existingContent: string): { updated: string; removed: boolean } {
  const header = `[mcp_servers.${HARNESS_SERVER_KEY}]`;
  const normalized = existingContent.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const range = findTomlSectionRange(lines, header);
  if (!range) {
    return { updated: existingContent, removed: false };
  }
  const remaining = [...lines.slice(0, range.start), ...lines.slice(range.end)]
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { updated: remaining.length > 0 ? `${remaining}\n` : '', removed: true };
}

function extractTomlSection(content: string): string | null {
  const header = `[mcp_servers.${HARNESS_SERVER_KEY}]`;
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const range = findTomlSectionRange(lines, header);
  if (!range) return null;
  return lines.slice(range.start, range.end).join('\n');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function backupIfExists(configPath: string, backupPath: string): Promise<boolean> {
  if (!existsSync(configPath)) return false;
  await mkdir(dirname(backupPath), { recursive: true });
  await copyFile(configPath, backupPath);
  return true;
}

export async function connectAgentTarget(
  target: AgentTargetId | string,
  options?: ConnectAgentOptions
): Promise<AgentConnectResult> {
  const spec = getTargetSpecOrThrow(target);
  const homeDir = options?.homeDir ?? homedir();
  const platform = options?.platform ?? process.platform;
  const configPath = spec.resolveConfigPath(homeDir, platform);
  const backupPath = `${configPath}.stellar-whatsapp.backup`;
  const useStdio = options?.stdio === true && spec.kind !== 'grok-bot-manifest';
  const baseMcpUrl = options?.mcpUrl ?? CANONICAL_MCP_URL;
  const apiUrl = (options?.apiUrl ?? CANONICAL_API_URL).replace(/\/+$/, '');
  const scopedMcpUrl = buildScopedMcpUrl(baseMcpUrl, {
    readOnly: options?.readOnly,
    toolsets: options?.toolsets,
    scope: options?.scope,
    workspaceId: options?.workspaceId,
  });

  const transport: 'http' | 'stdio' | 'webhook' =
    spec.kind === 'channel-binding' ? 'webhook' : useStdio ? 'stdio' : 'http';
  const endpoint =
    spec.kind === 'channel-binding'
      ? `${apiUrl}${spec.channelWebhookPath ?? `/v1/channels/${spec.id}/webhook`}`
      : scopedMcpUrl;
  const deeplink = spec.buildInstallDeeplink?.(scopedMcpUrl);

  if (options?.dryRun) {
    return {
      id: spec.id,
      label: spec.label,
      category: spec.category,
      status: 'dry-run',
      transport,
      endpoint,
      configPath,
      backupPath,
      backedUp: existsSync(configPath),
      ...(deeplink ? { deeplink } : {}),
    };
  }

  await mkdir(dirname(configPath), { recursive: true });
  const backedUp = await backupIfExists(configPath, backupPath);

  if (spec.kind === 'mcp-json') {
    const rootKey = spec.jsonRootKey ?? 'mcpServers';
    let currentObj: Record<string, unknown> = {};
    if (existsSync(configPath)) {
      try {
        const parsed: unknown = JSON.parse(await readFile(configPath, 'utf8'));
        if (isPlainObject(parsed)) {
          currentObj = parsed;
        }
      } catch {
        currentObj = {};
      }
    }
    const existingServers = currentObj[rootKey];
    const servers: Record<string, unknown> = isPlainObject(existingServers)
      ? { ...existingServers }
      : {};
    servers[HARNESS_SERVER_KEY] = buildMcpJsonEntry(scopedMcpUrl, {
      stdio: useStdio,
      includeServerUrl: spec.id === 'windsurf',
      connectOptions: options,
    });
    currentObj[rootKey] = servers;
    await writeFile(configPath, `${JSON.stringify(currentObj, null, 2)}\n`, 'utf8');

    const instructions =
      spec.id === 'claude' && !useStdio
        ? `Open Claude Settings -> Connectors -> Add custom connector with URL ${scopedMcpUrl}`
        : undefined;

    return {
      id: spec.id,
      label: spec.label,
      category: spec.category,
      status: 'configured',
      transport,
      endpoint,
      configPath,
      backupPath,
      backedUp,
      ...(deeplink ? { deeplink } : {}),
      ...(instructions ? { instructions } : {}),
    };
  }

  if (spec.kind === 'mcp-toml') {
    let existingText = '';
    if (existsSync(configPath)) {
      try {
        existingText = await readFile(configPath, 'utf8');
      } catch {
        existingText = '';
      }
    }
    const updated = upsertTomlMcpBlock(existingText, scopedMcpUrl, {
      stdio: useStdio,
      connectOptions: options,
    });
    await writeFile(configPath, updated, 'utf8');

    return {
      id: spec.id,
      label: spec.label,
      category: spec.category,
      status: 'configured',
      transport,
      endpoint,
      configPath,
      backupPath,
      backedUp,
    };
  }

  if (spec.kind === 'grok-bot-manifest') {
    const instructions = `Configure Grok Bot custom MCP server "${HARNESS_SERVER_KEY}" at ${scopedMcpUrl}`;
    const manifest = {
      schemaVersion: 1,
      name: HARNESS_SERVER_KEY,
      transport: 'http',
      url: scopedMcpUrl,
      readOnly: options?.readOnly === true,
      toolsets: normalizeToolsets(options?.toolsets),
      scope: options?.scope ?? 'workspace',
      workspaceId: options?.workspaceId ?? null,
      stdioFallback: buildMcpJsonEntry(scopedMcpUrl, {
        stdio: true,
        includeServerUrl: false,
        connectOptions: options,
      }),
      instructions,
    };
    await writeFile(configPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    return {
      id: spec.id,
      label: spec.label,
      category: spec.category,
      status: 'configured',
      transport,
      endpoint,
      configPath,
      backupPath,
      backedUp,
      instructions,
    };
  }

  const envVars = spec.requiredEnvVars ?? [];
  const instructions = `Point ${spec.label} webhook to ${endpoint} and set ${envVars.join(', ')}`;
  const channelConfig = {
    schemaVersion: 1,
    channel: spec.id,
    enabled: true,
    webhookUrl: endpoint,
    scope: options?.scope ?? 'workspace',
    workspaceId: options?.workspaceId ?? null,
    requiredEnvVars: envVars,
    updatedAt: new Date().toISOString(),
  };
  await writeFile(configPath, `${JSON.stringify(channelConfig, null, 2)}\n`, 'utf8');

  return {
    id: spec.id,
    label: spec.label,
    category: spec.category,
    status: 'configured',
    transport,
    endpoint,
    configPath,
    backupPath,
    backedUp,
    instructions,
  };
}

export async function disconnectAgentTarget(
  target: AgentTargetId | string,
  options?: DisconnectAgentOptions
): Promise<AgentDisconnectResult> {
  const spec = getTargetSpecOrThrow(target);
  const homeDir = options?.homeDir ?? homedir();
  const platform = options?.platform ?? process.platform;
  const configPath = spec.resolveConfigPath(homeDir, platform);

  if (!existsSync(configPath)) {
    return {
      id: spec.id,
      label: spec.label,
      status: 'not-configured',
      configPath,
    };
  }

  if (options?.dryRun) {
    return {
      id: spec.id,
      label: spec.label,
      status: 'dry-run',
      configPath,
    };
  }

  if (spec.kind === 'mcp-json') {
    const rootKey = spec.jsonRootKey ?? 'mcpServers';
    let currentObj: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(await readFile(configPath, 'utf8'));
      if (isPlainObject(parsed)) {
        currentObj = parsed;
      }
    } catch {
      return {
        id: spec.id,
        label: spec.label,
        status: 'not-configured',
        configPath,
      };
    }

    const existingServers = currentObj[rootKey];
    if (!isPlainObject(existingServers) || !(HARNESS_SERVER_KEY in existingServers)) {
      return {
        id: spec.id,
        label: spec.label,
        status: 'not-configured',
        configPath,
      };
    }
    const nextServers = { ...existingServers };
    delete nextServers[HARNESS_SERVER_KEY];
    currentObj[rootKey] = nextServers;
    await writeFile(configPath, `${JSON.stringify(currentObj, null, 2)}\n`, 'utf8');
    return {
      id: spec.id,
      label: spec.label,
      status: 'removed',
      configPath,
    };
  }

  if (spec.kind === 'mcp-toml') {
    const content = await readFile(configPath, 'utf8');
    const { updated, removed } = removeTomlMcpBlock(content);
    if (!removed) {
      return {
        id: spec.id,
        label: spec.label,
        status: 'not-configured',
        configPath,
      };
    }
    await writeFile(configPath, updated, 'utf8');
    return {
      id: spec.id,
      label: spec.label,
      status: 'removed',
      configPath,
    };
  }

  await rm(configPath, { force: true });
  return {
    id: spec.id,
    label: spec.label,
    status: 'removed',
    configPath,
  };
}

async function inspectAgentStatus(
  id: AgentTargetId,
  homeDir: string,
  platform: NodeJS.Platform
): Promise<AgentConnectorStatus> {
  const spec = getTargetSpecOrThrow(id);
  const configPath = spec.resolveConfigPath(homeDir, platform);
  const backupPath = `${configPath}.stellar-whatsapp.backup`;
  const backupExists = existsSync(backupPath);
  const issues: string[] = [];

  if (!existsSync(configPath)) {
    return {
      id: spec.id,
      label: spec.label,
      category: spec.category,
      configured: false,
      healthy: false,
      transport: null,
      endpoint: null,
      issues: [],
      configPath,
      backupPath,
      backupExists,
    };
  }

  if (spec.kind === 'mcp-json') {
    const rootKey = spec.jsonRootKey ?? 'mcpServers';
    try {
      const parsed: unknown = JSON.parse(await readFile(configPath, 'utf8'));
      const root = isPlainObject(parsed) ? parsed[rootKey] : null;
      const entry = isPlainObject(root) ? root[HARNESS_SERVER_KEY] : null;
      if (!isPlainObject(entry)) {
        return {
          id: spec.id,
          label: spec.label,
          category: spec.category,
          configured: false,
          healthy: false,
          transport: null,
          endpoint: null,
          issues: [],
          configPath,
          backupPath,
          backupExists,
        };
      }
      const url =
        typeof entry.url === 'string'
          ? entry.url
          : typeof entry.serverUrl === 'string'
            ? entry.serverUrl
            : null;
      const command = typeof entry.command === 'string' ? entry.command : null;
      const transport: 'http' | 'stdio' | null = url ? 'http' : command ? 'stdio' : null;
      if (!transport) issues.push('Missing url or stdio command');
      const deeplink = url ? spec.buildInstallDeeplink?.(url) : undefined;
      return {
        id: spec.id,
        label: spec.label,
        category: spec.category,
        configured: true,
        healthy: issues.length === 0,
        transport,
        endpoint: url ?? command,
        issues,
        configPath,
        backupPath,
        backupExists,
        ...(deeplink ? { deeplink } : {}),
      };
    } catch (err) {
      issues.push(
        `Invalid JSON in ${configPath}: ${err instanceof Error ? err.message : String(err)}`
      );
      return {
        id: spec.id,
        label: spec.label,
        category: spec.category,
        configured: false,
        healthy: false,
        transport: null,
        endpoint: null,
        issues,
        configPath,
        backupPath,
        backupExists,
      };
    }
  }

  if (spec.kind === 'mcp-toml') {
    const text = await readFile(configPath, 'utf8');
    const section = extractTomlSection(text);
    if (!section) {
      return {
        id: spec.id,
        label: spec.label,
        category: spec.category,
        configured: false,
        healthy: false,
        transport: null,
        endpoint: null,
        issues: [],
        configPath,
        backupPath,
        backupExists,
      };
    }
    const urlMatch = section.match(/^\s*url\s*=\s*"([^"]+)"/m);
    const commandMatch = section.match(/^\s*command\s*=\s*"([^"]+)"/m);
    const url = urlMatch?.[1] ?? null;
    const command = commandMatch?.[1] ?? null;
    const transport: 'http' | 'stdio' | null = url ? 'http' : command ? 'stdio' : null;
    if (!transport) issues.push('TOML section missing url or command');
    return {
      id: spec.id,
      label: spec.label,
      category: spec.category,
      configured: true,
      healthy: issues.length === 0,
      transport,
      endpoint: url ?? command,
      issues,
      configPath,
      backupPath,
      backupExists,
    };
  }

  if (spec.kind === 'grok-bot-manifest') {
    try {
      const parsed: unknown = JSON.parse(await readFile(configPath, 'utf8'));
      const url = isPlainObject(parsed) && typeof parsed.url === 'string' ? parsed.url : null;
      if (!url) issues.push('Manifest missing url');
      return {
        id: spec.id,
        label: spec.label,
        category: spec.category,
        configured: Boolean(url),
        healthy: issues.length === 0,
        transport: url ? 'http' : null,
        endpoint: url,
        issues,
        configPath,
        backupPath,
        backupExists,
      };
    } catch (err) {
      issues.push(`Invalid manifest JSON: ${err instanceof Error ? err.message : String(err)}`);
      return {
        id: spec.id,
        label: spec.label,
        category: spec.category,
        configured: false,
        healthy: false,
        transport: null,
        endpoint: null,
        issues,
        configPath,
        backupPath,
        backupExists,
      };
    }
  }

  try {
    const parsed: unknown = JSON.parse(await readFile(configPath, 'utf8'));
    const webhookUrl =
      isPlainObject(parsed) && typeof parsed.webhookUrl === 'string' ? parsed.webhookUrl : null;
    const enabled = isPlainObject(parsed) && parsed.enabled === true;
    if (!webhookUrl) issues.push('Channel binding missing webhookUrl');
    return {
      id: spec.id,
      label: spec.label,
      category: spec.category,
      configured: enabled && Boolean(webhookUrl),
      healthy: enabled && issues.length === 0,
      transport: webhookUrl ? 'webhook' : null,
      endpoint: webhookUrl,
      issues,
      configPath,
      backupPath,
      backupExists,
    };
  } catch (err) {
    issues.push(
      `Invalid channel binding JSON: ${err instanceof Error ? err.message : String(err)}`
    );
    return {
      id: spec.id,
      label: spec.label,
      category: spec.category,
      configured: false,
      healthy: false,
      transport: null,
      endpoint: null,
      issues,
      configPath,
      backupPath,
      backupExists,
    };
  }
}

export async function getAgentStatuses(
  options?: AgentStatusOptions
): Promise<AgentConnectorStatus[]> {
  const homeDir = options?.homeDir ?? homedir();
  const platform = options?.platform ?? process.platform;
  const selectedIds = options?.targets ?? AGENT_TARGETS.map((spec) => spec.id);
  return Promise.all(selectedIds.map((id) => inspectAgentStatus(id, homeDir, platform)));
}
