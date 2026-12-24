import { describe, expect, test } from 'bun:test';
import {
  assertReadOnlyKnowledgePayload,
  assertReadOnlyKnowledgeToolName,
  createStellarRavenKnowledgeProvider,
  STELLAR_RAVEN_MAX_RESPONSE_BYTES,
  STELLAR_RAVEN_MCP_URL,
} from './index';

describe('@stellar-whatsapp/stellar-raven', () => {
  test('blocks custody, signing, transfer, and secret-bearing payloads fail-closed', () => {
    expect(() => assertReadOnlyKnowledgeToolName('sign_transaction')).toThrow('SECURITY_BLOCK');
    expect(() => assertReadOnlyKnowledgeToolName('transfer_usdc')).toThrow('SECURITY_BLOCK');
    expect(() => assertReadOnlyKnowledgeToolName('submit_payment')).toThrow('SECURITY_BLOCK');
    expect(() => assertReadOnlyKnowledgeToolName('search_stellar_docs')).not.toThrow();

    expect(() =>
      assertReadOnlyKnowledgePayload({
        query: 'SAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      })
    ).toThrow('SECURITY_VIOLATION');
    expect(() =>
      assertReadOnlyKnowledgePayload({
        privateKey: '0x1111111111111111111111111111111111111111111111111111111111111111',
      })
    ).toThrow('SECURITY_VIOLATION');
    expect(() =>
      assertReadOnlyKnowledgePayload({
        token: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig',
      })
    ).toThrow('SECURITY_BLOCK');
  });

  test('lists only read-only tools and tags knowledge responses as untrusted external data', async () => {
    const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body)) as { method: string };
      if (parsed.method === 'tools/list') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: {
              tools: [
                { name: 'search_stellar_docs', description: 'Search Stellar docs' },
                { name: 'sign_transaction', description: 'Must be filtered out' },
              ],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          result: {
            content: [
              { type: 'text', text: 'OpenZeppelin stellar-accounts v0.8.0 uses preimage-v1.' },
            ],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }) as typeof fetch;

    const provider = createStellarRavenKnowledgeProvider({
      fetchImpl: mockFetch,
      now: () => new Date('2026-12-24T20:40:00.000Z'),
    });

    expect(provider.endpoint).toBe(STELLAR_RAVEN_MCP_URL);
    expect(provider.mode).toBe('read_only_knowledge');

    const tools = await provider.listTools();
    expect(tools).toEqual([{ name: 'search_stellar_docs', description: 'Search Stellar docs' }]);

    const answer = await provider.queryKnowledge({
      toolName: 'search_stellar_docs',
      arguments: { query: 'OpenZeppelin stellar-accounts preimage-v1' },
    });
    expect(answer).toEqual({
      source: 'stellar-raven',
      endpoint: STELLAR_RAVEN_MCP_URL,
      toolName: 'search_stellar_docs',
      trustLevel: 'untrusted_external',
      canAuthorizePayments: false,
      content: 'OpenZeppelin stellar-accounts v0.8.0 uses preimage-v1.',
      truncated: false,
      retrievedAt: '2026-12-24T20:40:00.000Z',
    });

    await expect(
      provider.queryKnowledge({
        toolName: 'send_payment',
        arguments: { amount: '100' },
      })
    ).rejects.toThrow('SECURITY_BLOCK');
  });

  test('caps oversized knowledge responses at 32 KB', async () => {
    const oversized = 'A'.repeat(STELLAR_RAVEN_MAX_RESPONSE_BYTES + 2_000);
    const provider = createStellarRavenKnowledgeProvider({
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: { content: [{ type: 'text', text: oversized }] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )) as unknown as typeof fetch,
    });

    const answer = await provider.queryKnowledge({
      toolName: 'search_stellar_docs',
      arguments: { query: 'Soroban' },
    });
    expect(answer.truncated).toBe(true);
    expect(new TextEncoder().encode(answer.content).length).toBe(STELLAR_RAVEN_MAX_RESPONSE_BYTES);
  });
});
