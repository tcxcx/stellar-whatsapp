import {
  KNOWN_TOOLSETS,
  type KnownToolset,
  type McpBearerTokenClaims,
} from '@stellar-whatsapp/harness';
import {
  buildConnectorSnippet,
  buildGrokBotManifest,
  buildScopedMcpUrl,
  type ConnectorId,
  DEFAULT_MCP_SERVER_NAME,
  type GrokBotManifest,
  type McpConnectionOptions,
} from '@stellar-whatsapp/ui';

export interface AuthenticatedMcpConnectionOptions extends McpConnectionOptions {
  readonly authorizationHeader?: string;
}

export type AuthenticatedGrokBotManifest = GrokBotManifest & {
  readonly headers?: {
    readonly Authorization: string;
  };
};

export function safeBuildScopedMcpUrl(
  options: McpConnectionOptions,
  fallbackMcpUrl: string
): string {
  try {
    return buildScopedMcpUrl(options);
  } catch {
    return buildScopedMcpUrl({
      ...options,
      mcpUrl: fallbackMcpUrl,
    });
  }
}

export function buildAuthenticatedGrokBotManifest(
  options: AuthenticatedMcpConnectionOptions
): AuthenticatedGrokBotManifest {
  const manifest = buildGrokBotManifest(options);
  const authHeader = options.authorizationHeader?.trim();
  if (!authHeader) {
    return manifest;
  }
  return {
    ...manifest,
    headers: {
      Authorization: authHeader,
    },
  };
}

export function buildAuthenticatedConnectorSnippet(
  id: ConnectorId,
  options: AuthenticatedMcpConnectionOptions
): string {
  const authHeader = options.authorizationHeader?.trim();
  if (!authHeader || id === 'whatsapp') {
    return buildConnectorSnippet(id, options);
  }

  const scopedUrl = buildScopedMcpUrl(options);
  const name = options.serverName?.trim() || DEFAULT_MCP_SERVER_NAME;

  switch (id) {
    case 'grok-bot':
      return JSON.stringify(buildAuthenticatedGrokBotManifest(options), null, 2);

    case 'cursor':
    case 'antigravity':
      return JSON.stringify(
        {
          mcpServers: {
            [name]: {
              type: 'http',
              url: scopedUrl,
              headers: {
                Authorization: authHeader,
              },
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
          headers: {
            Authorization: authHeader,
          },
        },
        null,
        2
      );

    case 'claude-code':
      return `claude mcp add --transport http --header "Authorization: ${authHeader}" ${name} "${scopedUrl}"`;

    case 'grok':
    case 'codex':
      return `[mcp_servers.${name}]\nurl = "${scopedUrl}"\n\n[mcp_servers.${name}.http_headers]\nAuthorization = "${authHeader}"\n`;

    case 'vscode':
      return JSON.stringify(
        {
          servers: {
            [name]: {
              type: 'http',
              url: scopedUrl,
              headers: {
                Authorization: authHeader,
              },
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
              headers: {
                Authorization: authHeader,
              },
            },
          },
        },
        null,
        2
      );

    default: {
      const exhaustive: never = id;
      return exhaustive;
    }
  }
}

export function doesTokenMatchScope(
  claims: Pick<McpBearerTokenClaims, 'readOnly' | 'toolsets'>,
  selected: {
    readonly readOnly: boolean;
    readonly toolsets: readonly KnownToolset[];
  }
): boolean {
  if (claims.readOnly !== selected.readOnly) {
    return false;
  }

  const claimedSet = new Set<KnownToolset>(
    claims.toolsets && claims.toolsets.length > 0 ? claims.toolsets : KNOWN_TOOLSETS
  );
  const selectedSet = new Set<KnownToolset>(
    selected.toolsets.length > 0 ? selected.toolsets : KNOWN_TOOLSETS
  );

  if (claimedSet.size !== selectedSet.size) {
    return false;
  }

  for (const toolset of selectedSet) {
    if (!claimedSet.has(toolset)) {
      return false;
    }
  }

  return true;
}
