import { describe, expect, test } from 'bun:test';
import { getLocaleBundle } from '@stellar-whatsapp/i18n';
import type { ReactElement, ReactNode } from 'react';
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
  UiSpecRenderer,
  type UiSpec,
} from './index';

interface ElementPropsLike {
  readonly dir?: string;
  readonly style?: Readonly<Record<string, unknown>>;
  readonly children?: ReactNode;
}

function isReactElementLike(node: unknown): node is ReactElement<ElementPropsLike> {
  return typeof node === 'object' && node !== null && 'type' in node && 'props' in node;
}

function walkTree(
  node: unknown,
  visitElement: (el: ReactElement<ElementPropsLike>) => void,
  visitText: (text: string) => void
): void {
  if (typeof node === 'string' || typeof node === 'number') {
    visitText(String(node));
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      walkTree(item, visitElement, visitText);
    }
    return;
  }
  if (isReactElementLike(node)) {
    visitElement(node);
    walkTree(node.props.children, visitElement, visitText);
  }
}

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

describe('@stellar-whatsapp/ui UiSpecRenderer i18n and RTL', () => {
  const sampleSpec: UiSpec = {
    version: '1.0',
    title: 'Account Summary',
    subtitle: 'Live multicurrency snapshot',
    blocks: [
      {
        type: 'MetricGrid',
        title: 'Balances',
        items: [{ label: 'USD', value: '$200.00', delta: '+4.2%', tone: 'positive' }],
      },
      {
        type: 'StatusTable',
        title: 'Transfers',
        columns: ['Recipient', 'Amount'],
        rows: [{ id: 'row_1', cells: ['Maria', '$50.00'], status: 'pending', tone: 'warning' }],
      },
      {
        type: 'ApprovalPreview',
        approvalId: 'appr_1',
        actionType: 'whatsapp.execute_transfer',
        summary: 'Send $50.00 USD',
        amountDisplay: '$50.00',
        sourceChannel: 'whatsapp',
        status: 'pending',
      },
    ],
  };

  function inspectRender(locale?: string) {
    const root = UiSpecRenderer({
      spec: sampleSpec,
      locale,
      onOpenApproval: () => {},
      onDecideApproval: () => {},
    }) as ReactElement<ElementPropsLike>;
    const elements: Array<ReactElement<ElementPropsLike>> = [];
    const texts: string[] = [];
    walkTree(
      root,
      (el) => elements.push(el),
      (txt) => texts.push(txt)
    );
    return { root, elements, text: texts.join(' ') };
  }

  test('renders Arabic RTL with dir="rtl", logical alignment, no uppercase/letterSpacing, and Arabic chrome labels', () => {
    const { root, elements, text } = inspectRender('ar-SA');
    const arWeb = getLocaleBundle('ar-SA').messages.web;

    expect(root.props.dir).toBe('rtl');
    expect(text).toContain(arWeb.uiStatusHeader);
    expect(text).toContain(arWeb.oneTapBadge);
    expect(text).toContain(arWeb.uiOriginLabel);
    expect(text).toContain(arWeb.reject);
    expect(text).toContain(arWeb.approve);
    expect(text).toContain(arWeb.uiOpenSheet);

    const textAligns = elements
      .map((el) => el.props.style?.textAlign)
      .filter((val): val is string => typeof val === 'string');
    expect(textAligns).toContain('start');
    expect(textAligns).toContain('end');
    expect(textAligns).not.toContain('left');
    expect(textAligns).not.toContain('right');

    for (const el of elements) {
      expect(el.props.style?.textTransform).toBeUndefined();
      expect(el.props.style?.letterSpacing).toBeUndefined();
    }
  });

  test('renders default English and LTR locales (ko, pt, ja) with localized chrome and logical alignment', () => {
    const defaultRender = inspectRender();
    const enWeb = getLocaleBundle('en').messages.web;
    expect(defaultRender.root.props.dir).toBe('ltr');
    expect(defaultRender.text).toContain(enWeb.uiStatusHeader);
    expect(defaultRender.text).toContain(enWeb.oneTapBadge);
    expect(defaultRender.text).toContain(enWeb.uiOpenSheet);
    expect(defaultRender.elements.some((el) => el.props.style?.textTransform === 'uppercase')).toBe(
      true
    );

    for (const lang of ['ko', 'pt', 'ja'] as const) {
      const rendered = inspectRender(lang);
      const web = getLocaleBundle(lang).messages.web;
      expect(rendered.root.props.dir).toBe('ltr');
      expect(rendered.text).toContain(web.uiStatusHeader);
      expect(rendered.text).toContain(web.oneTapBadge);
      expect(rendered.text).toContain(web.uiOriginLabel);
      expect(rendered.text).toContain(web.reject);
      expect(rendered.text).toContain(web.approve);
      expect(rendered.text).toContain(web.uiOpenSheet);
    }
  });
});
