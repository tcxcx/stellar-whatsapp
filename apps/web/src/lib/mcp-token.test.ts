import { describe, expect, test } from 'bun:test';
import { KNOWN_TOOLSETS } from '@stellar-whatsapp/harness';
import { getLocaleBundle } from '@stellar-whatsapp/i18n';
import {
  buildOneClickInstallUrl,
  buildScopedMcpUrl,
  isUiSpec,
  MCP_CLIENT_TARGETS,
  TOOLSET_METADATA,
  UiSpecRenderer,
} from '@stellar-whatsapp/ui';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import nextConfig from '../../next.config';

import { WorkspaceShell } from '../components/workspace-shell';
import { adaptIntelligenceToUiSpec } from './chat-ui-adapter';
import {
  buildAuthenticatedConnectorSnippet,
  buildAuthenticatedGrokBotManifest,
  doesTokenMatchScope,
} from './mcp-snippets';
describe('MCP client snippets and scope matching', () => {
  test('embeds Authorization Bearer header across all MCP client snippets and keeps WhatsApp webhook separate', () => {
    expect(TOOLSET_METADATA.map((item) => item.id)).toEqual([...KNOWN_TOOLSETS]);

    const authHeader = 'Bearer pas_mcp_v1.payload.sig';
    const options = {
      mcpUrl: 'https://mcp.pasillo.example/mcp',
      appUrl: 'https://app.pasillo.example',
      readOnly: true,
      toolsets: ['wallet', 'approvals'] as const,
      authorizationHeader: authHeader,
    };

    for (const target of MCP_CLIENT_TARGETS) {
      const snippet = buildAuthenticatedConnectorSnippet(target.id, options);
      expect(snippet).toContain(authHeader);
      expect(snippet).toContain('read_only=true');
      expect(snippet).toContain('toolsets=wallet%2Capprovals');
      expect(buildOneClickInstallUrl(target.id, options) ?? '').not.toContain('pas_mcp_v1.');
    }

    const manifest = buildAuthenticatedGrokBotManifest(options);
    expect(manifest.auth.type).toBe('bearer');
    expect(
      buildAuthenticatedGrokBotManifest({ ...options, authorizationHeader: undefined }).auth.type
    ).toBe('bearer');
    expect(manifest.headers?.Authorization).toBe(authHeader);
    expect(manifest.toolsets).toEqual(['wallet', 'approvals']);

    const whatsappSnippet = buildAuthenticatedConnectorSnippet('whatsapp', options);
    expect(whatsappSnippet).not.toContain(authHeader);
    expect(whatsappSnippet).toContain('X-Hub-Signature-256');
  });

  test('detects readOnly and toolset scope drift cleanly', () => {
    expect(
      doesTokenMatchScope(
        { readOnly: true, toolsets: ['wallet', 'whatsapp'] },
        { readOnly: true, toolsets: ['whatsapp', 'wallet'] }
      )
    ).toBe(true);

    expect(
      doesTokenMatchScope(
        { readOnly: true, toolsets: ['wallet', 'whatsapp'] },
        { readOnly: false, toolsets: ['whatsapp', 'wallet'] }
      )
    ).toBe(false);

    expect(
      doesTokenMatchScope(
        { readOnly: false, toolsets: ['wallet'] },
        { readOnly: false, toolsets: ['wallet', 'session'] }
      )
    ).toBe(false);

    expect(
      doesTokenMatchScope({ readOnly: false }, { readOnly: false, toolsets: [...KNOWN_TOOLSETS] })
    ).toBe(true);

    expect(doesTokenMatchScope({ readOnly: false }, { readOnly: false, toolsets: [] })).toBe(false);
    expect(() => buildScopedMcpUrl({ mcpUrl: '' })).toThrow();
    expect(() => buildScopedMcpUrl({ mcpUrl: 'not a valid url' })).toThrow();
  });
});

describe('Desk Chat UiSpec adapter and renderer integration', () => {
  test('adapts live quote, receipt, and transfer status tool calls into valid UiSpec blocks and renders them', () => {
    const localeBundle = getLocaleBundle('en', 'en');
    const uiSpec = adaptIntelligenceToUiSpec([], {
      injectionFlagged: false,
      stagedApprovals: [],
      localeBundle,
      defaultCurrency: 'USD',
      toolCalls: [
        {
          toolName: 'codemode_execute',
          args: {
            tool: 'wallet.quote_remittance',
            args: {
              recipientName: 'Elena Quito',
              bankDisplayName: 'MoneyGram Access',
              payoutMethod: 'bank_transfer',
            },
          },
          ok: true,
          durationMs: 42,
          output: {
            quoteId: 'q_ec_abc123456789',
            corridor: 'US-EC',
            sendCurrency: 'USD',
            receiveCurrency: 'USD',
            sendAmountCents: 20_000,
            feeCents: 150,
            fxRate: '1.000000',
            receiveAmountCents: 19_850,
            expiresAt: '2026-12-25T23:30:00.000Z',
          },
        },
        {
          toolName: 'codemode_execute',
          args: { tool: 'wallet.get_receipt', args: { receiptId: 'stl_123' } },
          ok: true,
          durationMs: 18,
          output: {
            found: true,
            receipt: {
              receiptId: 'stl_123',
              referenceCode: 'PAS-EC-9912',
              status: 'paid',
              recipientName: 'Elena Quito',
              sendAmountCents: 20_000,
              sendCurrency: 'USD',
              feeCents: 150,
              receiveAmountCents: 19_850,
              receiveCurrency: 'USD',
              createdAt: '2026-12-25T23:20:00.000Z',
              shareableUrl: 'https://app.pasillo.example/receipts/PAS-EC-9912.png',
            },
          },
        },
        {
          toolName: 'codemode_execute',
          args: { tool: 'wallet.get_transfer_status', args: { transferId: 'stl_123' } },
          ok: true,
          durationMs: 12,
          output: {
            found: true,
            transferId: 'stl_123',
            txHash: 'b29a0b7785d8ae49699b4cedc4e33bbf8d7a614e521306596b2ad5400b92e70d',
            status: 'paid',
            stageLabel: 'US-EC · paid',
            confirmedAt: '2026-12-25T23:20:00.000Z',
          },
        },
      ],
    });

    expect(uiSpec).toBeDefined();
    expect(isUiSpec(uiSpec)).toBe(true);
    if (!uiSpec) return;

    expect(uiSpec.blocks.map((block) => block.type)).toEqual([
      'QuoteCard',
      'ReceiptCard',
      'TransferTimeline',
    ]);

    const markup = renderToStaticMarkup(
      createElement(UiSpecRenderer, { spec: uiSpec, locale: 'en' })
    );
    expect(markup).toContain('data-block-type="QuoteCard"');
    expect(markup).toContain('data-block-type="ReceiptCard"');
    expect(markup).toContain('data-block-type="TransferTimeline"');
    expect(markup).toContain('q_ec_abc123456789');
    expect(markup).toContain('PAS-EC-9912');
    expect(markup).toContain('stl_123');
  });

  test('the operation desk renders the active workspace without testnet transactions or fake balances', () => {
    const html = renderToStaticMarkup(
      createElement(WorkspaceShell, {
        initialDesk: {
          actorId: 'workspace-user',
          workspace: { id: 'ws_live', name: 'Pasillo branch', plan: 'team', currency: 'EUR' },
          role: 'admin',
          expiresAt: new Date(Date.now() + 600_000).toISOString(),
          approvals: [],
          mcpTokens: [],
          opsItems: [],
          auditEvents: [],
        },
        initialMcpUrl: 'https://wallet.example/mcp',
        initialAppUrl: 'https://desk.example',
        initialLocale: 'en',
      })
    );
    expect(html).toContain('Pasillo branch');
    expect(html).toContain('What are my available balances?');
    expect(html).toContain('Sign out');
    expect(html).not.toMatch(
      /Testnet|Simulator|~870 tokens|Wise FX|6424585|CBHJBQ|demo workspace/i
    );
  });
});

describe('next.config.ts security headers', () => {
  test('enforces X-Frame-Options DENY and CSP frame-ancestors none across all routes', async () => {
    expect(typeof nextConfig.headers).toBe('function');
    const rules = (await nextConfig.headers?.()) ?? [];
    const globalRule = rules.find((rule) => rule.source === '/:path*');
    expect(globalRule).toBeDefined();

    const headerMap = new Map(globalRule?.headers.map((header) => [header.key, header.value]));
    expect(headerMap.get('X-Frame-Options')).toBe('DENY');
    expect(headerMap.get('Content-Security-Policy')).toBe("frame-ancestors 'none'");
  });
});

test('desk cards show verified approval terms and never add amounts across currencies', () => {
  const options = {
    injectionFlagged: false,
    stagedApprovals: [],
    localeBundle: getLocaleBundle('en', 'en'),
    defaultCurrency: 'USD',
  };
  const speculative = {
    type: 'approval_card',
    title: 'Pending',
    props: { approvalId: 'missing' },
  } as const;
  expect(adaptIntelligenceToUiSpec([speculative], options)).toBeUndefined();
  const valid = {
    id: 'matched',
    actionType: 'archive',
    sourceChannel: 'whatsapp',
    amountCents: 1850,
    currency: 'EUR',
    summary: 'Signed request',
    status: 'pending',
  } as const;
  const card = adaptIntelligenceToUiSpec(
    [{ ...speculative, props: { approvalId: 'matched', amountCents: 9999999 } }],
    { ...options, stagedApprovals: [valid] }
  );
  expect(card?.blocks).toEqual([
    expect.objectContaining({
      type: 'ApprovalPreview',
      approvalId: 'matched',
      actionType: 'archive',
      summary: 'Signed request',
      sourceChannel: 'whatsapp',
      amountDisplay: expect.stringContaining('18.50'),
    }),
  ]);
  const line = {
    title: 'Receipt',
    kind: 'invoice',
    counterparty: null,
    status: 'pending',
    amountCents: 100,
  };
  const subtotal = adaptIntelligenceToUiSpec(
    [
      {
        type: 'ops_summary',
        title: 'Totals',
        props: {
          items: [
            { ...line, id: 'a', currency: 'EUR' },
            { ...line, id: 'b', currency: 'USD' },
          ],
        },
      },
    ],
    options
  );
  const grid = subtotal?.blocks[0];
  expect(grid?.type).toBe('MetricGrid');
  if (grid?.type === 'MetricGrid') {
    expect(grid.items.map((entry) => entry.value)).toEqual(['€1.00', '$1.00']);
  }
});

test('Desk replaces earlier receipts with the reversal and removes paid links', () => {
  const base = {
    receiptId: 'settlement',
    referenceCode: 'PAS-419',
    recipientName: 'Mateo',
    sendAmountCents: 1750,
    sendCurrency: 'USD',
    receiveCurrency: 'USD',
    feeCents: 0,
    receiveAmountCents: 1750,
    shareableUrl: 'https://example.com/cancelled.png',
    createdAt: '2026-12-25T12:00:00Z',
  };
  const data = adaptIntelligenceToUiSpec([], {
    localeBundle: getLocaleBundle('es', 'es'),
    defaultCurrency: 'USD',
    injectionFlagged: false,
    stagedApprovals: [],
    toolCalls: [
      ...['paid', 'reversed'].map((status) => ({
        toolName: 'codemode_execute',
        args: { tool: 'wallet.get_receipt', args: { receiptId: 'settlement' } },
        ok: true,
        durationMs: 1,
        output: {
          found: true,
          receipt: {
            ...base,
            status,
            settledAt: '2026-12-25T12:01:00Z',
            updatedAt: '2026-12-25T14:07:00Z',
          },
        },
      })),
      {
        toolName: 'wallet.get_transfer_status',
        args: { transferId: 'settlement' },
        ok: true,
        durationMs: 1,
        output: {
          found: true,
          transferId: 'settlement',
          status: 'reversed',
          stageLabel: 'Envío revertido',
        },
      },
    ],
  });
  expect(data?.blocks).toMatchObject([
    { type: 'ReceiptCard', status: 'reversed', updatedAt: expect.any(String) },
    { type: 'TransferTimeline', steps: [{ status: 'failed' }] },
  ]);
  expect(JSON.stringify(data)).not.toMatch(/cancelled.png|settledAt|Recipient payout/);
});
