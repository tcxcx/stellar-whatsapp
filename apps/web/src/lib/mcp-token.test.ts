import { describe, expect, test } from 'bun:test';
import { KNOWN_TOOLSETS, verifyMcpBearerToken } from '@stellar-whatsapp/harness';
import { getLocaleBundle } from '@stellar-whatsapp/i18n';
import {
  isUiSpec,
  MCP_CLIENT_TARGETS,
  TOOLSET_METADATA,
  UiSpecRenderer,
} from '@stellar-whatsapp/ui';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import nextConfig from '../../next.config';
import { POST as mintMcpTokenPost } from '../app/api/mcp-token/route';
import { WorkspaceShell } from '../components/workspace-shell';
import { adaptIntelligenceToUiSpec } from './chat-ui-adapter';
import {
  buildAuthenticatedConnectorSnippet,
  buildAuthenticatedGrokBotManifest,
  doesTokenMatchScope,
  safeBuildScopedMcpUrl,
} from './mcp-snippets';

async function withEnvSecrets<T>(
  overrides: {
    readonly AUTH_SESSION_SECRET?: string;
    readonly HARNESS_HMAC_SECRET?: string;
  },
  fn: () => Promise<T>
): Promise<T> {
  const prevSession = process.env.AUTH_SESSION_SECRET;
  const prevHmac = process.env.HARNESS_HMAC_SECRET;
  if (overrides.AUTH_SESSION_SECRET === undefined) {
    delete process.env.AUTH_SESSION_SECRET;
  } else {
    process.env.AUTH_SESSION_SECRET = overrides.AUTH_SESSION_SECRET;
  }
  if (overrides.HARNESS_HMAC_SECRET === undefined) {
    delete process.env.HARNESS_HMAC_SECRET;
  } else {
    process.env.HARNESS_HMAC_SECRET = overrides.HARNESS_HMAC_SECRET;
  }
  try {
    return await fn();
  } finally {
    if (prevSession === undefined) {
      delete process.env.AUTH_SESSION_SECRET;
    } else {
      process.env.AUTH_SESSION_SECRET = prevSession;
    }
    if (prevHmac === undefined) {
      delete process.env.HARNESS_HMAC_SECRET;
    } else {
      process.env.HARNESS_HMAC_SECRET = prevHmac;
    }
  }
}

describe('POST /api/mcp-token', () => {
  test('fails closed with HTTP 503 when signing secrets are unset', async () => {
    await withEnvSecrets({}, async () => {
      const req = new Request('http://localhost:3000/api/mcp-token', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:3000',
        },
        body: JSON.stringify({ readOnly: true, toolsets: ['wallet', 'approvals'] }),
      });

      const res = await mintMcpTokenPost(req);
      expect(res.status).toBe(503);
      expect(res.headers.get('cache-control')).toBe('no-store');
      const body = (await res.json()) as { error?: string; token?: string };
      expect(body.error).toBe('MCP_AUTH_SECRET_NOT_CONFIGURED');
      expect(body.token).toBeUndefined();
    });
  });

  test('rejects cross-origin and unauthenticated callers with HTTP 403', async () => {
    await withEnvSecrets({ AUTH_SESSION_SECRET: 'test-session-secret-0123456789' }, async () => {
      const noOriginReq = new Request('http://localhost:3000/api/mcp-token', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ readOnly: false }),
      });
      const noOriginRes = await mintMcpTokenPost(noOriginReq);
      expect(noOriginRes.status).toBe(403);

      const evilOriginReq = new Request('http://localhost:3000/api/mcp-token', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://evil.example',
        },
        body: JSON.stringify({ readOnly: false }),
      });
      const evilOriginRes = await mintMcpTokenPost(evilOriginReq);
      expect(evilOriginRes.status).toBe(403);
    });
  });

  test('rejects invalid payloads with HTTP 400', async () => {
    await withEnvSecrets({ AUTH_SESSION_SECRET: 'test-session-secret-0123456789' }, async () => {
      const badCases = [
        { raw: '{not-json', expectedError: 'INVALID_JSON_BODY' },
        { raw: JSON.stringify({ toolsets: [] }), expectedError: 'INVALID_MCP_TOKEN_REQUEST' },
        {
          raw: JSON.stringify({ toolsets: ['whatsapp', 'unknown_toolset'] }),
          expectedError: 'INVALID_MCP_TOKEN_REQUEST',
        },
        { raw: JSON.stringify({ ttlSeconds: 0 }), expectedError: 'INVALID_MCP_TOKEN_REQUEST' },
        { raw: JSON.stringify({ ttlSeconds: 99_999 }), expectedError: 'INVALID_MCP_TOKEN_REQUEST' },
        { raw: JSON.stringify({ ttlSeconds: 12.5 }), expectedError: 'INVALID_MCP_TOKEN_REQUEST' },
        { raw: JSON.stringify({ extraKey: true }), expectedError: 'INVALID_MCP_TOKEN_REQUEST' },
      ];

      const results = await Promise.all(
        badCases.map(async (testCase) => {
          const req = new Request('http://localhost:3000/api/mcp-token', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              origin: 'http://localhost:3000',
            },
            body: testCase.raw,
          });
          const res = await mintMcpTokenPost(req);
          const body = (await res.json()) as { error?: string };
          return {
            status: res.status,
            error: body.error,
            expectedError: testCase.expectedError,
          };
        })
      );

      for (const result of results) {
        expect(result.status).toBe(400);
        expect(result.error).toBe(result.expectedError);
      }
    });
  });

  test('mints a verified HMAC-SHA256 Bearer token using AUTH_SESSION_SECRET with scoped claims', async () => {
    const sessionSecret = 'session-secret-alpha-0123456789';
    const hmacSecret = 'hmac-secret-beta-0123456789';

    await withEnvSecrets(
      { AUTH_SESSION_SECRET: sessionSecret, HARNESS_HMAC_SECRET: hmacSecret },
      async () => {
        const req = new Request('http://localhost:3000/api/mcp-token', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: 'http://localhost:3000',
          },
          body: JSON.stringify({
            readOnly: true,
            toolsets: ['wallet', 'whatsapp', 'wallet', 'session'],
            ttlSeconds: 900,
          }),
        });

        const res = await mintMcpTokenPost(req);
        expect(res.status).toBe(200);
        expect(res.headers.get('cache-control')).toBe('no-store');
        const body = (await res.json()) as {
          token: string;
          expiresAt: string;
          headerValue: string;
          claims: {
            sub: string;
            workspaceId: string;
            scope: string;
            readOnly: boolean;
            toolsets?: string[];
            iat: number;
            exp: number;
            jti?: string;
          };
        };

        expect(body.headerValue).toBe(`Bearer ${body.token}`);
        expect(body.claims.readOnly).toBe(true);
        expect(body.claims.toolsets).toEqual(['wallet', 'whatsapp', 'session']);
        expect(body.claims.exp - body.claims.iat).toBe(900);
        expect(body.claims.jti?.startsWith('mcpt_')).toBe(true);
        expect(body.expiresAt).toBe(new Date(body.claims.exp * 1000).toISOString());

        const verifiedWithSession = await verifyMcpBearerToken(body.headerValue, sessionSecret);
        expect(verifiedWithSession.ok).toBe(true);
        if (verifiedWithSession.ok) {
          expect(verifiedWithSession.claims.readOnly).toBe(true);
          expect(verifiedWithSession.claims.toolsets).toEqual(['wallet', 'whatsapp', 'session']);
        }

        const verifiedWithWrongSecret = await verifyMcpBearerToken(body.headerValue, hmacSecret);
        expect(verifiedWithWrongSecret).toEqual({ ok: false, reason: 'invalid_signature' });
      }
    );
  });

  test('falls back to HARNESS_HMAC_SECRET when AUTH_SESSION_SECRET is unset', async () => {
    const hmacSecret = 'hmac-fallback-secret-0123456789';
    await withEnvSecrets({ HARNESS_HMAC_SECRET: hmacSecret }, async () => {
      const req = new Request('http://localhost:3000/api/mcp-token', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:3000',
        },
        body: JSON.stringify({
          readOnly: false,
          toolsets: [...KNOWN_TOOLSETS],
        }),
      });

      const res = await mintMcpTokenPost(req);
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        token: string;
        headerValue: string;
        claims: { readOnly: boolean; toolsets?: string[] };
      };

      expect(body.claims.readOnly).toBe(false);
      expect(body.claims.toolsets).toEqual([...KNOWN_TOOLSETS]);

      const verified = await verifyMcpBearerToken(body.headerValue, hmacSecret);
      expect(verified.ok).toBe(true);
    });
  });
});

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
    }

    const manifest = buildAuthenticatedGrokBotManifest(options);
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

    expect(
      safeBuildScopedMcpUrl(
        { mcpUrl: 'not a valid url', readOnly: true, toolsets: ['wallet'] },
        'http://localhost:8788/mcp'
      )
    ).toBe('http://localhost:8788/mcp?read_only=true&toolsets=wallet');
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

  test('WorkspaceShell labels Stellar Testnet references honestly without mock payout strings', () => {
    const html = renderToStaticMarkup(
      createElement(WorkspaceShell, {
        initialWorkspace: {
          id: 'ws_test',
          slug: 'test-desk',
          name: 'Pasillo Test Desk',
          plan: 'team',
          currency: 'USD',
          createdAt: '2026-12-25T00:00:00.000Z',
        },
        initialApprovals: [],
        initialOpsItems: [],
        initialAuditEvents: [],
        initialMcpUrl: 'http://localhost:8788/mcp',
        initialAppUrl: 'http://localhost:3000',
        aiProviderLabel: 'google · gemini-2.5-flash',
        initialLocale: 'en',
      })
    );

    expect(html).toContain('Testnet Refs');
    expect(html).toContain('not live user balances');
    expect(html).not.toContain('Simulated RFQ');
    expect(html).not.toContain('PB-STL_EC_869A8');
    expect(html).not.toContain('CCTP v2 Live');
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
