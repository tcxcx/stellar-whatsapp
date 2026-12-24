import { describe, expect, test } from 'bun:test';
import {
  AVAILABLE_TOOLSETS,
  CHANNEL_TARGETS,
  CONNECTOR_TARGETS,
  MCP_CLIENT_TARGETS,
  buildCliConnectCommand,
  buildConnectorSnippet,
  buildGrokBotManifest,
  buildOneClickInstallUrl,
  buildScopedMcpUrl,
  isChannelConnectorId,
  isUiSpec,
} from './index';

describe('@stellar-whatsapp/ui catalog', () => {
  test('registers 9 MCP clients and WhatsApp as the sole messaging channel', () => {
    expect(CONNECTOR_TARGETS).toHaveLength(10);
    expect(MCP_CLIENT_TARGETS.map((item) => item.id)).toEqual([
      'grok-bot',
      'grok',
      'claude',
      'claude-code',
      'cursor',
      'antigravity',
      'codex',
      'vscode',
      'windsurf',
    ]);
    expect(CHANNEL_TARGETS.map((item) => item.id)).toEqual(['whatsapp']);
    expect(AVAILABLE_TOOLSETS).toEqual(['whatsapp', 'wallet', 'approvals', 'memory', 'session']);
    expect(isChannelConnectorId('whatsapp')).toBe(true);
    expect(isChannelConnectorId('slack')).toBe(false);
    expect(isChannelConnectorId('telegram')).toBe(false);
    expect(isChannelConnectorId('discord')).toBe(false);
    expect(isChannelConnectorId('sms')).toBe(false);
  });

  test('scopes MCP URLs with read_only and toolsets', () => {
    const scoped = buildScopedMcpUrl({
      mcpUrl: 'https://mcp.example.com/mcp',
      readOnly: true,
      toolsets: ['whatsapp', 'approvals'],
    });
    expect(scoped).toBe('https://mcp.example.com/mcp?read_only=true&toolsets=whatsapp%2Capprovals');
  });

  test('generates 1-click install URLs for cursor, claude, and vscode', () => {
    const opts = { mcpUrl: 'https://mcp.example.com/mcp', readOnly: true };
    const cursorUrl = buildOneClickInstallUrl('cursor', opts);
    const claudeUrl = buildOneClickInstallUrl('claude', opts);
    const vscodeUrl = buildOneClickInstallUrl('vscode', opts);

    expect(cursorUrl).toStartWith('cursor://anysphere.cursor-deeplink/mcp/install?');
    expect(claudeUrl).toStartWith('https://claude.ai/customize/connectors?');
    expect(claudeUrl).toContain('connectorName=Stellar%20WhatsApp');
    expect(vscodeUrl).toStartWith('https://vscode.dev/redirect/mcp/install?');
    expect(buildOneClickInstallUrl('grok-bot', opts)).toBeNull();
  });

  test('builds Grok Bot MCP manifest honoring read_only mode', () => {
    const ro = buildGrokBotManifest({
      mcpUrl: 'https://mcp.example.com/mcp',
      readOnly: true,
      toolsets: ['whatsapp'],
    });
    expect(ro.access_mode).toBe('read_only');
    expect(ro.display_name).toBe('Stellar WhatsApp');
    expect(ro.tools_contract.default_tools).toEqual(['search', 'describe', 'execute_read']);
    expect(ro.auth.scopes).toEqual(['mcp:read']);
    expect(ro.endpoint).toContain('read_only=true');

    const rw = buildGrokBotManifest({ mcpUrl: 'https://mcp.example.com/mcp' });
    expect(rw.access_mode).toBe('read_write');
    expect(rw.tools_contract.default_tools).toContain('execute');
  });

  test('generates connector snippets and stellar-wa CLI commands for every target', () => {
    for (const target of CONNECTOR_TARGETS) {
      const snippet = buildConnectorSnippet(target.id, {
        mcpUrl: 'https://mcp.example.com/mcp',
        appUrl: 'https://desk.example.com',
      });
      expect(snippet.length).toBeGreaterThan(10);
      expect(
        buildCliConnectCommand(target.id, { mcpUrl: 'https://mcp.example.com/mcp' })
      ).toContain('stellar-wa ');
    }
  });

  test('validates UiSpec payloads at the boundary', () => {
    expect(
      isUiSpec({
        version: '1.0',
        blocks: [
          {
            type: 'AlertBanner',
            tone: 'warning',
            title: 'Approval required',
            body: 'Writes stay staged in the Yellow Tray.',
          },
        ],
      })
    ).toBe(true);
    expect(isUiSpec({ version: '2.0', blocks: [] })).toBe(false);
    expect(isUiSpec({ version: '1.0', blocks: [{ type: 'UnknownWidget' }] })).toBe(false);
  });
});
