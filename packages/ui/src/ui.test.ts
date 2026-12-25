import { describe, expect, test } from 'bun:test';
import { getLocaleBundle } from '@stellar-whatsapp/i18n';
import type { ReactElement, ReactNode } from 'react';
import {
  AVAILABLE_TOOLSETS,
  CHANNEL_TARGETS,
  CONNECTOR_TARGETS,
  MCP_APP_HTML_MIME_TYPE,
  MCP_CLIENT_TARGETS,
  TOOLSET_METADATA,
  VALID_BLOCK_TYPES,
  buildCliConnectCommand,
  buildConnectorSnippet,
  buildGrokBotManifest,
  buildOneClickInstallUrl,
  buildQuoteCardUiSpec,
  buildReceiptCardUiSpec,
  buildScopedMcpUrl,
  buildTransferTimelineUiSpec,
  isChannelConnectorId,
  isUiSpec,
  renderUiSpecToMcpAppHtml,
  UiSpecRenderer,
  type QuoteCardBlock,
  type ReceiptCardBlock,
  type TransferTimelineBlock,
  type UiSpec,
} from './index';

interface ElementPropsLike {
  readonly dir?: string;
  readonly href?: string;
  readonly style?: Readonly<Record<string, unknown>>;
  readonly children?: ReactNode;
  readonly 'data-block-type'?: string;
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

function inspectUiSpecRender(spec: UiSpec, locale?: string) {
  const root = UiSpecRenderer({
    spec,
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

const sampleQuoteBlock: QuoteCardBlock = {
  type: 'QuoteCard',
  quoteId: 'qt_mx_01',
  corridor: 'USD -> MXN',
  recipientName: 'Maria Lopez',
  bankOrPartner: 'BBVA Mexico',
  deliveryRail: 'SPEI Instant Bank Deposit',
  sendDisplay: '$200.00 USD',
  feeDisplay: '$2.99 USD',
  fxRateDisplay: '1 USD = 17.42 MXN',
  receiveDisplay: '3,431.91 MXN',
  expiresAt: '2026-12-25 23:05 UTC',
  savingsNote: 'No hidden FX markup compared to traditional bank wires.',
};

const sampleReceiptBlock: ReceiptCardBlock = {
  type: 'ReceiptCard',
  referenceCode: 'PAS-99421',
  status: 'paid',
  recipientName: 'Maria Lopez',
  destinationDisplay: 'BBVA Mexico · SPEI',
  sendDisplay: '$200.00 USD',
  feeDisplay: '$2.99 USD',
  fxRateDisplay: '1 USD = 17.42 MXN',
  receiveDisplay: '3,431.91 MXN',
  settledAt: '2026-12-25 22:51 UTC',
  referralCode: 'MARIA25',
  referralCta: 'Invite a friend and waive your next transfer fee',
  explorerUrl: 'https://stellar.expert/explorer/testnet/tx/abc123',
  receiptImageUrl: 'https://cdn.pasillo.app/receipts/PAS-99421.png',
};

const sampleTimelineBlock: TransferTimelineBlock = {
  type: 'TransferTimeline',
  transferId: 'tx_pas_401',
  title: 'Transfer progress',
  steps: [
    {
      id: 'step_quote',
      label: 'Rate locked',
      detail: '1 USD = 17.42 MXN guaranteed for 15 minutes',
      status: 'completed',
      timestamp: '22:48 UTC',
    },
    {
      id: 'step_auth',
      label: 'Biometric confirmation',
      detail: 'Approved with Face ID',
      status: 'completed',
      timestamp: '22:49 UTC',
    },
    {
      id: 'step_payout',
      label: 'Bank deposit',
      detail: 'Sending via SPEI to BBVA Mexico',
      status: 'active',
      timestamp: '22:50 UTC',
    },
    {
      id: 'step_done',
      label: 'Recipient notified',
      status: 'pending',
    },
  ],
};

describe('@stellar-whatsapp/ui catalog', () => {
  test('registers 9 MCP clients, WhatsApp as sole channel, and all 5 toolsets with metadata', () => {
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
    expect(TOOLSET_METADATA.map((item) => item.id)).toEqual([
      'whatsapp',
      'wallet',
      'approvals',
      'memory',
      'session',
    ]);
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

    const allFive = buildScopedMcpUrl({
      mcpUrl: 'https://mcp.example.com/mcp',
      toolsets: ['whatsapp', 'wallet', 'approvals', 'memory', 'session'],
    });
    expect(allFive).toBe('https://mcp.example.com/mcp');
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

  test('builds Grok Bot MCP manifest honoring read_only mode and all 5 toolsets', () => {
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
    expect(rw.toolsets).toEqual(['whatsapp', 'wallet', 'approvals', 'memory', 'session']);
    expect(rw.description).toContain('wallet');
    expect(rw.description).toContain('session');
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

  test('validates UiSpec payloads at the boundary including QuoteCard, ReceiptCard, and TransferTimeline', () => {
    expect(VALID_BLOCK_TYPES.size).toBe(7);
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
          sampleQuoteBlock,
          sampleReceiptBlock,
          sampleTimelineBlock,
        ],
      })
    ).toBe(true);

    expect(isUiSpec({ version: '2.0', blocks: [] })).toBe(false);
    expect(isUiSpec({ version: '1.0', blocks: [{ type: 'UnknownWidget' }] })).toBe(false);

    expect(
      isUiSpec({
        version: '1.0',
        blocks: [{ ...sampleQuoteBlock, fxRateDisplay: undefined }],
      })
    ).toBe(false);
    expect(
      isUiSpec({
        version: '1.0',
        blocks: [{ ...sampleQuoteBlock, savingsNote: 42 }],
      })
    ).toBe(false);

    expect(
      isUiSpec({
        version: '1.0',
        blocks: [{ ...sampleReceiptBlock, status: 'settled' }],
      })
    ).toBe(false);
    expect(
      isUiSpec({
        version: '1.0',
        blocks: [{ ...sampleReceiptBlock, referenceCode: 12345 }],
      })
    ).toBe(false);

    expect(
      isUiSpec({
        version: '1.0',
        blocks: [{ ...sampleTimelineBlock, steps: 'not-an-array' }],
      })
    ).toBe(false);
    expect(
      isUiSpec({
        version: '1.0',
        blocks: [
          {
            ...sampleTimelineBlock,
            steps: [{ id: 's1', label: 'Sent', status: 'in_flight' }],
          },
        ],
      })
    ).toBe(false);
  });
});

describe('@stellar-whatsapp/ui UiSpecRenderer i18n, RTL, and financial blocks', () => {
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
      sampleQuoteBlock,
      sampleReceiptBlock,
      sampleTimelineBlock,
    ],
  };

  test('renders QuoteCard, ReceiptCard, and TransferTimeline React blocks with tabular numerals and safe links', () => {
    const { elements, text } = inspectUiSpecRender(sampleSpec, 'en');

    expect(text).toContain('USD -> MXN');
    expect(text).toContain('SPEI Instant Bank Deposit');
    expect(text).toContain('3,431.91 MXN');
    expect(text).toContain('1 USD = 17.42 MXN');
    expect(text).toContain('No hidden FX markup compared to traditional bank wires.');

    expect(text).toContain('PAS-99421');
    expect(text).toContain('Maria Lopez');
    expect(text).toContain('BBVA Mexico · SPEI');
    expect(text).toContain('MARIA25');

    expect(text).toContain('Transfer progress');
    expect(text).toContain('tx_pas_401');
    expect(text).toContain('Rate locked');
    expect(text).toContain('Bank deposit');

    const blockTypes = elements
      .map((el) => el.props['data-block-type'])
      .filter((val): val is string => typeof val === 'string');
    expect(blockTypes).toContain('QuoteCard');
    expect(blockTypes).toContain('ReceiptCard');
    expect(blockTypes).toContain('TransferTimeline');

    const tabularCount = elements.filter(
      (el) => el.props.style?.fontVariantNumeric === 'tabular-nums'
    ).length;
    expect(tabularCount).toBeGreaterThanOrEqual(10);

    const unsafeReceiptSpec: UiSpec = {
      version: '1.0',
      blocks: [
        {
          ...sampleReceiptBlock,
          explorerUrl: 'javascript:alert(1)',
          receiptImageUrl: 'data:text/html,<script>alert(1)</script>',
        },
      ],
    };
    const unsafeRender = inspectUiSpecRender(unsafeReceiptSpec, 'en');
    const hrefs = unsafeRender.elements
      .map((el) => el.props.href)
      .filter((val): val is string => typeof val === 'string');
    expect(hrefs).toHaveLength(0);
  });

  test('renders Arabic RTL with dir="rtl", logical alignment, no uppercase/letterSpacing, and Arabic chrome labels', () => {
    const { root, elements, text } = inspectUiSpecRender(sampleSpec, 'ar-SA');
    const arMessages = getLocaleBundle('ar-SA').messages;
    const arWeb = arMessages.web;

    expect(root.props.dir).toBe('rtl');
    expect(text).toContain(arWeb.uiStatusHeader);
    expect(text).toContain(arWeb.oneTapBadge);
    expect(text).toContain(arWeb.uiOriginLabel);
    expect(text).toContain(arWeb.reject);
    expect(text).toContain(arWeb.approve);
    expect(text).toContain(arWeb.uiOpenSheet);
    expect(text).toContain(arMessages.whatsapp.remittance.fieldYouSend);
    expect(text).toContain(arMessages.whatsapp.remittance.receiptTitle);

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
    const defaultRender = inspectUiSpecRender(sampleSpec);
    const enWeb = getLocaleBundle('en').messages.web;
    expect(defaultRender.root.props.dir).toBe('ltr');
    expect(defaultRender.text).toContain(enWeb.uiStatusHeader);
    expect(defaultRender.text).toContain(enWeb.oneTapBadge);
    expect(defaultRender.text).toContain(enWeb.uiOpenSheet);
    expect(defaultRender.elements.some((el) => el.props.style?.textTransform === 'uppercase')).toBe(
      true
    );

    for (const lang of ['ko', 'pt', 'ja'] as const) {
      const rendered = inspectUiSpecRender(sampleSpec, lang);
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

describe('@stellar-whatsapp/ui MCP App HTML renderer and builders', () => {
  test('helper builders construct valid UiSpecs for QuoteCard, ReceiptCard, and TransferTimeline', () => {
    const quoteSpec = buildQuoteCardUiSpec({
      quoteId: sampleQuoteBlock.quoteId,
      corridor: sampleQuoteBlock.corridor,
      recipientName: sampleQuoteBlock.recipientName,
      bankOrPartner: sampleQuoteBlock.bankOrPartner,
      deliveryRail: sampleQuoteBlock.deliveryRail,
      sendDisplay: sampleQuoteBlock.sendDisplay,
      feeDisplay: sampleQuoteBlock.feeDisplay,
      fxRateDisplay: sampleQuoteBlock.fxRateDisplay,
      receiveDisplay: sampleQuoteBlock.receiveDisplay,
      expiresAt: sampleQuoteBlock.expiresAt,
      savingsNote: sampleQuoteBlock.savingsNote,
    });
    expect(isUiSpec(quoteSpec)).toBe(true);
    expect(quoteSpec.blocks[0]?.type).toBe('QuoteCard');

    const receiptSpec = buildReceiptCardUiSpec({
      referenceCode: sampleReceiptBlock.referenceCode,
      status: sampleReceiptBlock.status,
      recipientName: sampleReceiptBlock.recipientName,
      destinationDisplay: sampleReceiptBlock.destinationDisplay,
      sendDisplay: sampleReceiptBlock.sendDisplay,
      feeDisplay: sampleReceiptBlock.feeDisplay,
      fxRateDisplay: sampleReceiptBlock.fxRateDisplay,
      receiveDisplay: sampleReceiptBlock.receiveDisplay,
      settledAt: sampleReceiptBlock.settledAt,
      referralCode: sampleReceiptBlock.referralCode,
      referralCta: sampleReceiptBlock.referralCta,
      explorerUrl: sampleReceiptBlock.explorerUrl,
      receiptImageUrl: sampleReceiptBlock.receiptImageUrl,
    });
    expect(isUiSpec(receiptSpec)).toBe(true);
    expect(receiptSpec.blocks[0]?.type).toBe('ReceiptCard');

    const timelineSpec = buildTransferTimelineUiSpec({
      transferId: sampleTimelineBlock.transferId,
      title: sampleTimelineBlock.title,
      steps: sampleTimelineBlock.steps,
    });
    expect(isUiSpec(timelineSpec)).toBe(true);
    expect(timelineSpec.blocks[0]?.type).toBe('TransferTimeline');
  });

  test('renders all 7 UiBlock types into self-contained HTML5 with zero external assets and embedded spec JSON', () => {
    expect(MCP_APP_HTML_MIME_TYPE).toBe('text/html;profile=mcp-app');

    const allSevenSpec: UiSpec = {
      version: '1.0',
      title: 'Pasillo Full Remittance Overview',
      subtitle: 'All 7 generative UI blocks',
      blocks: [
        {
          type: 'MetricGrid',
          title: 'Account Balances',
          items: [{ label: 'USD', value: '$540.00', delta: '+1.5%', tone: 'positive' }],
        },
        {
          type: 'StatusTable',
          title: 'Recent Activity',
          columns: ['Recipient', 'Amount'],
          rows: [{ id: 'r1', cells: ['Maria Lopez', '$200.00'], status: 'paid', tone: 'positive' }],
        },
        {
          type: 'AlertBanner',
          tone: 'info',
          title: 'Rate locked',
          body: 'Your exchange rate stays locked until expiry.',
          code: 'FX_LOCKED',
        },
        {
          type: 'ApprovalPreview',
          approvalId: 'appr_42',
          actionType: 'wallet.send_remittance',
          summary: 'Send $200.00 to Maria Lopez',
          amountDisplay: '$200.00 USD',
          sourceChannel: 'whatsapp',
          status: 'pending',
        },
        sampleQuoteBlock,
        sampleReceiptBlock,
        sampleTimelineBlock,
      ],
    };

    const html = renderUiSpecToMcpAppHtml(allSevenSpec, {
      locale: 'en-US',
      title: 'Pasillo Remittance App',
    });

    expect(html).toStartWith('<!DOCTYPE html>');
    expect(html).toContain('<html lang="en-US" dir="ltr">');
    expect(html).toContain('<title>Pasillo Remittance App</title>');
    expect(html).toContain('<style>');

    for (const blockType of VALID_BLOCK_TYPES) {
      expect(html).toContain(`data-block-type="${blockType}"`);
    }

    expect(html).toContain('FX_LOCKED');
    expect(html).toContain('appr_42');
    expect(html).toContain('qt_mx_01');
    expect(html).toContain('PAS-99421');
    expect(html).toContain('tx_pas_401');
    expect(html).toContain('https://cdn.pasillo.app/receipts/PAS-99421.png');
    expect(html).toContain('https://stellar.expert/explorer/testnet/tx/abc123');

    expect(html).not.toContain('<link ');
    expect(html).not.toContain('<img ');
    expect(html).not.toContain('<script src=');
    expect(html).not.toContain('@import');

    const jsonMatch = html.match(
      /<script type="application\/json" id="pasillo-ui-spec">([\s\S]*?)<\/script>/
    );
    expect(jsonMatch).not.toBeNull();
    const parsedSpec = JSON.parse(jsonMatch?.[1] ?? 'null');
    expect(parsedSpec).toEqual(allSevenSpec);
  });

  test('renders RTL MCP App HTML for Arabic locale with dir="rtl" and Arabic chrome', () => {
    const spec = buildQuoteCardUiSpec({
      quoteId: 'qt_ar_1',
      corridor: 'USD -> EGP',
      deliveryRail: 'Instant Bank Deposit',
      sendDisplay: '$100.00 USD',
      feeDisplay: '$1.99 USD',
      fxRateDisplay: '1 USD = 49.10 EGP',
      receiveDisplay: '4,812.29 EGP',
      expiresAt: '2026-12-25 23:10 UTC',
    });

    const html = renderUiSpecToMcpAppHtml(spec, { locale: 'ar-SA' });
    const arMessages = getLocaleBundle('ar-SA').messages;

    expect(html).toContain('<html lang="ar-SA" dir="rtl">');
    expect(html).toContain('dir="rtl"');
    expect(html).toContain(arMessages.whatsapp.remittance.fieldYouSend);
    expect(html).toContain(arMessages.whatsapp.remittance.fieldEstimatedFee);
    expect(html).toContain('[dir="rtl"] .pill');
  });

  test('escapes XSS payloads and script-closing sequences across HTML markup and embedded JSON', () => {
    const xssPayload = '</script><script>alert("xss")</script><img src=x onerror=alert(1)>';
    const attrPayload = `" onclick="alert('xss')" data-x='1' & <>`;

    const hostileSpec: UiSpec = {
      version: '1.0',
      title: xssPayload,
      subtitle: attrPayload,
      blocks: [
        {
          type: 'AlertBanner',
          tone: 'danger',
          title: xssPayload,
          body: attrPayload,
          code: '</script><svg onload=alert(1)>',
        },
        {
          ...sampleReceiptBlock,
          recipientName: xssPayload,
          referralCta: attrPayload,
          explorerUrl: 'javascript:alert(1)',
          receiptImageUrl: 'data:text/html,<script>alert(1)</script>',
        },
        {
          ...sampleTimelineBlock,
          title: xssPayload,
          steps: [
            {
              id: attrPayload,
              label: xssPayload,
              detail: '</SCRIPT><script>evil()</script>',
              status: 'failed',
              timestamp: '<script>1</script>',
            },
          ],
        },
      ],
    };

    const html = renderUiSpecToMcpAppHtml(hostileSpec, { title: xssPayload });

    const scriptOpenMatches = html.match(/<script\b/gi) ?? [];
    const scriptCloseMatches = html.match(/<\/script>/gi) ?? [];
    expect(scriptOpenMatches).toHaveLength(1);
    expect(scriptCloseMatches).toHaveLength(1);

    const markupOnly = html.split('<script type="application/json"')[0] ?? '';
    expect(html).not.toContain('<script>alert');
    expect(html).not.toContain('<img src=x');
    expect(markupOnly).not.toContain('javascript:alert(1)');
    expect(markupOnly).not.toContain('data:text/html');
    expect(markupOnly).not.toContain('href=');
    expect(markupOnly).toContain(
      '&lt;/script&gt;&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'
    );
    expect(markupOnly).toContain('&quot; onclick=&quot;alert(&#39;xss&#39;)&quot;');

    const jsonMatch = html.match(
      /<script type="application\/json" id="pasillo-ui-spec">([\s\S]*?)<\/script>/
    );
    expect(jsonMatch).not.toBeNull();
    expect(jsonMatch?.[1]).not.toContain('</script>');
    expect(jsonMatch?.[1]).not.toContain('<script');
    const roundTripped = JSON.parse(jsonMatch?.[1] ?? 'null');
    expect(roundTripped).toEqual(hostileSpec);
  });
});
