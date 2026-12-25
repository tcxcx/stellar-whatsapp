import type { ChannelConnectorId, ConnectorId, McpClientId } from './logos';

export type ConnectorCategory = 'mcp-client' | 'channel';
export type ConnectorTransport = 'streamable-http' | 'oauth-mcp' | 'webhook';

export const DEFAULT_MCP_SERVER_NAME = 'stellar-whatsapp';
export const AVAILABLE_TOOLSETS = ['whatsapp', 'wallet', 'approvals', 'memory', 'session'] as const;
export type ToolsetName = (typeof AVAILABLE_TOOLSETS)[number];

export interface ToolsetMetadata {
  readonly id: ToolsetName;
  readonly label: string;
  readonly summary: string;
}

export const TOOLSET_METADATA: readonly ToolsetMetadata[] = [
  {
    id: 'whatsapp',
    label: 'WhatsApp',
    summary: 'WhatsApp Cloud API messaging, templates, interactive cards, and media handling.',
  },
  {
    id: 'wallet',
    label: 'Wallet & Transfers',
    summary: 'Live multicurrency balances, FX quotes, remittances, beneficiaries, and receipts.',
  },
  {
    id: 'approvals',
    label: 'Yellow Tray Approvals',
    summary: 'Staged write queue, one-time biometric sign-off links, and approval status.',
  },
  {
    id: 'memory',
    label: 'Scoped Memory',
    summary: 'Workspace and personal wallet preferences, contacts, and durable notes.',
  },
  {
    id: 'session',
    label: 'Session & Diagnostics',
    summary: 'Workspace context, locale resolution, and audit trace inspection.',
  },
];

export interface McpConnectionOptions {
  readonly mcpUrl: string;
  readonly appUrl?: string;
  readonly serverName?: string;
  readonly readOnly?: boolean;
  readonly toolsets?: readonly string[];
}

export interface ConnectorTarget {
  readonly id: ConnectorId;
  readonly label: string;
  readonly shortLabel: string;
  readonly category: ConnectorCategory;
  readonly transport: ConnectorTransport;
  readonly summary: string;
  readonly configPath: string;
  readonly cliCommand: string;
  readonly supportsOneClickInstall: boolean;
  readonly docsNote: string;
}

export interface GrokBotManifest {
  readonly schema_version: '1.0';
  readonly name: string;
  readonly display_name: string;
  readonly description: string;
  readonly transport: 'streamable-http';
  readonly endpoint: string;
  readonly auth: {
    readonly type: 'oauth2';
    readonly protected_resource_metadata: string;
    readonly scopes: readonly string[];
  };
  readonly access_mode: 'read_only' | 'read_write';
  readonly toolsets: readonly string[];
  readonly tools_contract: {
    readonly default_tools: readonly string[];
    readonly max_response_bytes: number;
    readonly hitl_write_policy: 'stage_then_approve';
  };
}

export const CONNECTOR_TARGETS: readonly ConnectorTarget[] = [
  {
    id: 'grok-bot',
    label: 'Grok Bot',
    shortLabel: 'Grok Bot',
    category: 'mcp-client',
    transport: 'oauth-mcp',
    summary:
      'Hosted xAI agent connected to Stellar WhatsApp via Streamable HTTP MCP and downloadable manifest.',
    configPath: '~/.grokbot/stellar-whatsapp-mcp.json',
    cliCommand: 'stellar-wa agents connect grok-bot',
    supportsOneClickInstall: false,
    docsNote: 'Import the generated manifest JSON in Grok Bot Studio or run the CLI generator.',
  },
  {
    id: 'grok',
    label: 'Grok CLI',
    shortLabel: 'Grok CLI',
    category: 'mcp-client',
    transport: 'streamable-http',
    summary: 'Terminal Grok client wired to the Stellar WhatsApp 4-tool Code Mode MCP endpoint.',
    configPath: '~/.grok/config.toml',
    cliCommand: 'stellar-wa agents connect grok',
    supportsOneClickInstall: false,
    docsNote: 'Writes the [mcp_servers.stellar-whatsapp] remote MCP entry to ~/.grok/config.toml.',
  },
  {
    id: 'claude',
    label: 'Claude',
    shortLabel: 'Claude',
    category: 'mcp-client',
    transport: 'oauth-mcp',
    summary: 'Claude Web and Desktop remote MCP connector with OAuth 2.1 PKCE discovery.',
    configPath: 'Claude Settings -> Connectors',
    cliCommand: 'stellar-wa agents connect claude',
    supportsOneClickInstall: true,
    docsNote: 'Opens Claude Connectors with the scoped Stellar WhatsApp MCP URL prefilled.',
  },
  {
    id: 'claude-code',
    label: 'Claude Code',
    shortLabel: 'Claude Code',
    category: 'mcp-client',
    transport: 'streamable-http',
    summary: 'Anthropic coding agent registered through claude mcp add over Streamable HTTP.',
    configPath: '~/.claude.json',
    cliCommand: 'stellar-wa agents connect claude-code',
    supportsOneClickInstall: false,
    docsNote: 'Registers the remote server in user or project scope with zero local proxy.',
  },
  {
    id: 'cursor',
    label: 'Cursor',
    shortLabel: 'Cursor',
    category: 'mcp-client',
    transport: 'streamable-http',
    summary: 'Cursor IDE agent with cursor:// 1-click deeplink or .cursor/mcp.json entry.',
    configPath: '.cursor/mcp.json',
    cliCommand: 'stellar-wa agents connect cursor',
    supportsOneClickInstall: true,
    docsNote: 'Supports direct cursor:// deeplink install with base64 JSON payload.',
  },
  {
    id: 'antigravity',
    label: 'Antigravity',
    shortLabel: 'Antigravity',
    category: 'mcp-client',
    transport: 'streamable-http',
    summary: 'Google Antigravity CLI and IDE remote MCP integration.',
    configPath: '~/.gemini/config/mcp_config.json',
    cliCommand: 'stellar-wa agents connect antigravity',
    supportsOneClickInstall: false,
    docsNote: 'Merges the remote URL into mcpServers without overwriting existing tools.',
  },
  {
    id: 'codex',
    label: 'OpenAI Codex',
    shortLabel: 'Codex',
    category: 'mcp-client',
    transport: 'streamable-http',
    summary: 'Codex CLI configured with TOML [mcp_servers] remote HTTP entry.',
    configPath: '~/.codex/config.toml',
    cliCommand: 'stellar-wa agents connect codex',
    supportsOneClickInstall: false,
    docsNote: 'Appends an isolated [mcp_servers.<name>] block to config.toml.',
  },
  {
    id: 'vscode',
    label: 'VS Code',
    shortLabel: 'VS Code',
    category: 'mcp-client',
    transport: 'streamable-http',
    summary: 'VS Code Copilot MCP server with vscode.dev 1-click redirect or .vscode/mcp.json.',
    configPath: '.vscode/mcp.json',
    cliCommand: 'stellar-wa agents connect vscode',
    supportsOneClickInstall: true,
    docsNote: 'Uses the official vscode.dev/redirect/mcp/install URL builder.',
  },
  {
    id: 'windsurf',
    label: 'Windsurf',
    shortLabel: 'Windsurf',
    category: 'mcp-client',
    transport: 'streamable-http',
    summary: 'Windsurf Cascade MCP connector over Streamable HTTP.',
    configPath: '~/.codeium/windsurf/mcp_config.json',
    cliCommand: 'stellar-wa agents connect windsurf',
    supportsOneClickInstall: false,
    docsNote: 'Writes serverUrl under mcpServers in Windsurf config.',
  },
  {
    id: 'whatsapp',
    label: 'WhatsApp Cloud',
    shortLabel: 'WhatsApp',
    category: 'channel',
    transport: 'webhook',
    summary: 'Meta WhatsApp Cloud API webhook verified with HMAC-SHA256 X-Hub-Signature-256.',
    configPath: '/api/webhook/whatsapp',
    cliCommand: 'stellar-wa agents connect whatsapp',
    supportsOneClickInstall: false,
    docsNote:
      'Set WHATSAPP_APP_SECRET, WHATSAPP_VERIFY_TOKEN, WHATSAPP_ACCESS_TOKEN, and WHATSAPP_PHONE_NUMBER_ID before enabling live traffic.',
  },
];

export const MCP_CLIENT_TARGETS: readonly ConnectorTarget[] = CONNECTOR_TARGETS.filter(
  (target) => target.category === 'mcp-client'
);

export const CHANNEL_TARGETS: readonly ConnectorTarget[] = CONNECTOR_TARGETS.filter(
  (target) => target.category === 'channel'
);

export function getConnectorTarget(id: ConnectorId): ConnectorTarget {
  const found = CONNECTOR_TARGETS.find((target) => target.id === id);
  if (!found) {
    throw new Error(`Unknown connector target: ${id}`);
  }
  return found;
}

export function isMcpClientId(id: string): id is McpClientId {
  return MCP_CLIENT_TARGETS.some((target) => target.id === id);
}

export function isChannelConnectorId(id: string): id is ChannelConnectorId {
  return CHANNEL_TARGETS.some((target) => target.id === id);
}

export function buildScopedMcpUrl(options: McpConnectionOptions): string {
  const normalized = options.mcpUrl.trim() || 'http://localhost:8788/mcp';
  const url = new URL(normalized);
  if (options.readOnly) {
    url.searchParams.set('read_only', 'true');
  } else {
    url.searchParams.delete('read_only');
  }

  const cleanToolsets = Array.from(
    new Set(
      (options.toolsets ?? [])
        .map((item) => item.trim().toLowerCase())
        .filter((item) => item.length > 0)
    )
  );
  if (cleanToolsets.length > 0 && cleanToolsets.length < AVAILABLE_TOOLSETS.length) {
    url.searchParams.set('toolsets', cleanToolsets.join(','));
  } else {
    url.searchParams.delete('toolsets');
  }

  return url.toString();
}

function encodeBase64Utf8(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

export function buildOneClickInstallUrl(
  id: ConnectorId,
  options: McpConnectionOptions
): string | null {
  const scopedUrl = buildScopedMcpUrl(options);
  const name = options.serverName?.trim() || DEFAULT_MCP_SERVER_NAME;

  switch (id) {
    case 'cursor': {
      const payload = JSON.stringify({ url: scopedUrl });
      return `cursor://anysphere.cursor-deeplink/mcp/install?name=${encodeURIComponent(name)}&config=${encodeURIComponent(encodeBase64Utf8(payload))}`;
    }
    case 'claude': {
      return `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Stellar%20WhatsApp&connectorUrl=${encodeURIComponent(scopedUrl)}`;
    }
    case 'vscode': {
      const config = JSON.stringify({ type: 'http', url: scopedUrl });
      return `https://vscode.dev/redirect/mcp/install?name=${encodeURIComponent(name)}&config=${encodeURIComponent(config)}`;
    }
    default:
      return null;
  }
}

export function buildGrokBotManifest(options: McpConnectionOptions): GrokBotManifest {
  const scopedUrl = buildScopedMcpUrl(options);
  const parsed = new URL(scopedUrl);
  const name = options.serverName?.trim() || DEFAULT_MCP_SERVER_NAME;
  const readOnly = Boolean(options.readOnly);
  const normalizedToolsets = Array.from(
    new Set(
      (options.toolsets ?? [])
        .map((item) => item.trim().toLowerCase())
        .filter((item) => item.length > 0)
    )
  );
  const selectedToolsets =
    normalizedToolsets.length > 0 ? normalizedToolsets : [...AVAILABLE_TOOLSETS];

  return {
    schema_version: '1.0',
    name,
    display_name: 'Stellar WhatsApp',
    description:
      'WhatsApp-only 4-tool Code Mode MCP gateway for Stellar WhatsApp across whatsapp, wallet, approvals, memory, and session toolsets with read/write isolation and Yellow Tray approvals.',
    transport: 'streamable-http',
    endpoint: scopedUrl,
    auth: {
      type: 'oauth2',
      protected_resource_metadata: `${parsed.origin}/.well-known/oauth-protected-resource`,
      scopes: readOnly ? ['mcp:read'] : ['mcp:read', 'mcp:stage_write'],
    },
    access_mode: readOnly ? 'read_only' : 'read_write',
    toolsets: selectedToolsets,
    tools_contract: {
      default_tools: readOnly
        ? ['search', 'describe', 'execute_read']
        : ['search', 'describe', 'execute_read', 'execute'],
      max_response_bytes: 32_768,
      hitl_write_policy: 'stage_then_approve',
    },
  };
}

export function buildCliConnectCommand(id: ConnectorId, options: McpConnectionOptions): string {
  const target = getConnectorTarget(id);
  if (target.category === 'channel') {
    return target.cliCommand;
  }

  const parts = ['stellar-wa', 'agents', 'connect', id, '--url', buildScopedMcpUrl(options)];
  if (options.readOnly) {
    parts.push('--read-only');
  }
  const cleanToolsets = Array.from(
    new Set(
      (options.toolsets ?? [])
        .map((item) => item.trim().toLowerCase())
        .filter((item) => item.length > 0)
    )
  );
  if (cleanToolsets.length > 0 && cleanToolsets.length < AVAILABLE_TOOLSETS.length) {
    parts.push('--toolsets', cleanToolsets.join(','));
  }
  return parts.join(' ');
}

export function buildConnectorSnippet(id: ConnectorId, options: McpConnectionOptions): string {
  const scopedUrl = buildScopedMcpUrl(options);
  const name = options.serverName?.trim() || DEFAULT_MCP_SERVER_NAME;
  const appBase = (options.appUrl?.trim() || 'http://localhost:3000').replace(/\/$/, '');

  switch (id) {
    case 'grok-bot':
      return JSON.stringify(buildGrokBotManifest(options), null, 2);

    case 'cursor':
    case 'antigravity':
      return JSON.stringify(
        {
          mcpServers: {
            [name]: {
              type: 'http',
              url: scopedUrl,
            },
          },
        },
        null,
        2
      );

    case 'claude':
      return JSON.stringify(
        {
          connectorUrl: scopedUrl,
          oauthMetadata: `${new URL(scopedUrl).origin}/.well-known/oauth-protected-resource`,
        },
        null,
        2
      );

    case 'claude-code':
      return `claude mcp add --transport http ${name} "${scopedUrl}"`;

    case 'grok':
    case 'codex':
      return `[mcp_servers.${name}]\nurl = "${scopedUrl}"\n`;

    case 'vscode':
      return JSON.stringify(
        {
          servers: {
            [name]: {
              type: 'http',
              url: scopedUrl,
            },
          },
        },
        null,
        2
      );

    case 'windsurf':
      return JSON.stringify(
        {
          mcpServers: {
            [name]: {
              serverUrl: scopedUrl,
            },
          },
        },
        null,
        2
      );

    case 'whatsapp':
      return `Callback URL: ${appBase}/api/webhook/whatsapp\nHeader: X-Hub-Signature-256 (HMAC-SHA256)\nVerify: GET ?hub.mode=subscribe&hub.verify_token=$WHATSAPP_VERIFY_TOKEN`;
  }
}
