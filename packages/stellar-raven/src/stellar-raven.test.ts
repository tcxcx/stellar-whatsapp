import { describe, expect, test } from 'bun:test';
import {
  assessStellarCounterpartyRisk,
  assertReadOnlyKnowledgePayload,
  assertReadOnlyKnowledgeToolName,
  createStellarRavenKnowledgeProvider,
  STELLAR_RAVEN_MAX_RESPONSE_BYTES,
  STELLAR_RAVEN_MCP_URL,
} from './index';

const TEST_CLASSIC_ADDRESS = 'GAAH4OT36RRCCAGKARGPN2HLHT2NOBVFHO4GUHA6CF7UKQ4MMV24WQ4N';
const TEST_USDC_SAC_TESTNET = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
const TEST_UNPINNED_CONTRACT = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const TEST_OZ_V080_WASM_HASH = 'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1';
const TEST_VULNERABLE_WASM_HASH =
  '1b5f4534a76322da2ad7c745f6900857a6802b0ca79850c35a03561df997785a';

function buildContractDataEntryXdrBase64(wasmHashHex: string): string {
  const bytes = new Uint8Array(96);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 6, false);
  view.setUint32(4, 0, false);
  view.setUint32(8, 1, false);
  view.setUint32(44, 20, false);
  view.setUint32(48, 1, false);
  view.setUint32(52, 19, false);
  view.setUint32(56, 0, false);
  for (let i = 0; i < 32; i += 1) {
    bytes[60 + i] = Number.parseInt(wasmHashHex.slice(i * 2, i * 2 + 2), 16);
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary);
}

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

  test('parses MCP Streamable HTTP text/event-stream SSE frames and ignores server notifications', async () => {
    const provider = createStellarRavenKnowledgeProvider({
      bearerToken: 'raven-live-token',
      useSessionHandshake: false,
      fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as { id: number; method: string };
        const sse = [
          ': keepalive',
          '',
          'event: message',
          'data: {"jsonrpc":"2.0","method":"notifications/progress","params":{"progress":1}}',
          '',
          'event: message',
          `data: {"jsonrpc":"2.0","id":${body.id},`,
          'data: "result":{"content":[{"type":"text","text":"Soroban SEP-41 verified via SSE."}]}}',
          '',
        ].join('\r\n');
        return new Response(sse, {
          status: 200,
          headers: { 'content-type': 'text/event-stream; charset=utf-8' },
        });
      }) as typeof fetch,
      now: () => new Date('2026-12-25T21:30:00.000Z'),
    });

    expect(provider.isConfigured()).toBe(true);
    const result = await provider.queryKnowledge({
      toolName: 'search',
      arguments: { query: 'SEP-41 token interface' },
    });
    expect(result.content).toBe('Soroban SEP-41 verified via SSE.');
    expect(result.trustLevel).toBe('untrusted_external');
    expect(result.canAuthorizePayments).toBe(false);
  });

  test('runs lazy MCP initialize handshake, forwards mcp-session-id, and re-initializes once on expired 404/400 session', async () => {
    let initCount = 0;
    let expiredOnce = false;
    const seenCalls: Array<{
      method: string;
      sessionId: string | null;
      authorization: string | null;
      protocolVersion?: string;
    }> = [];

    const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const parsed = JSON.parse(String(init?.body)) as {
        id?: number;
        method: string;
        params?: { protocolVersion?: string; clientInfo?: { name: string; version: string } };
      };
      seenCalls.push({
        method: parsed.method,
        sessionId: headers.get('mcp-session-id'),
        authorization: headers.get('authorization'),
        protocolVersion: parsed.params?.protocolVersion,
      });

      if (parsed.method === 'initialize') {
        initCount += 1;
        expect(parsed.params?.protocolVersion).toBe('2025-03-26');
        expect(parsed.params?.clientInfo).toEqual({
          name: 'pasillo-stellar-raven',
          version: '1.0.0',
        });
        return new Response(
          `event: message\ndata: ${JSON.stringify({
            jsonrpc: '2.0',
            id: parsed.id,
            result: {
              protocolVersion: '2025-03-26',
              capabilities: { tools: {} },
              serverInfo: { name: 'stellar-raven', version: '1.0.0' },
            },
          })}\n\n`,
          {
            status: 200,
            headers: {
              'content-type': 'text/event-stream',
              'mcp-session-id': `raven-sess-${initCount}`,
            },
          }
        );
      }

      if (parsed.method === 'notifications/initialized') {
        return new Response(null, { status: 202 });
      }

      if (parsed.method === 'tools/list') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: parsed.id,
            result: { tools: [{ name: 'search', description: 'Search Stellar ecosystem' }] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      if (parsed.method === 'tools/call') {
        if (!expiredOnce && headers.get('mcp-session-id') === 'raven-sess-1') {
          expiredOnce = true;
          return new Response('Session expired', { status: 404 });
        }
        return new Response(
          `data: ${JSON.stringify({
            jsonrpc: '2.0',
            id: parsed.id,
            result: { content: [{ type: 'text', text: 'Recovered with fresh session.' }] },
          })}\n\n`,
          { status: 200, headers: { 'content-type': 'text/event-stream' } }
        );
      }

      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    const provider = createStellarRavenKnowledgeProvider({
      bearerToken: '  secret-bearer-token  ',
      fetchImpl: mockFetch,
    });

    expect(provider.isConfigured()).toBe(true);
    expect(createStellarRavenKnowledgeProvider({ bearerToken: '   ' }).isConfigured()).toBe(false);

    const tools = await provider.listTools();
    expect(tools).toEqual([{ name: 'search', description: 'Search Stellar ecosystem' }]);

    const knowledge = await provider.queryKnowledge({
      toolName: 'search',
      arguments: { query: 'Stellar mainnet USDC' },
    });
    expect(knowledge.content).toBe('Recovered with fresh session.');
    expect(initCount).toBe(2);

    const toolCalls = seenCalls.filter((c) => c.method === 'tools/call');
    expect(toolCalls.map((c) => c.sessionId)).toEqual(['raven-sess-1', 'raven-sess-2']);
    expect(seenCalls.every((c) => c.authorization === 'Bearer secret-bearer-token')).toBe(true);
  });

  test('falls back cleanly to direct JSON-RPC when initialize returns an error', async () => {
    const methods: string[] = [];
    const provider = createStellarRavenKnowledgeProvider({
      fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
        const parsed = JSON.parse(String(init?.body)) as { id: number; method: string };
        methods.push(parsed.method);
        if (parsed.method === 'initialize') {
          return new Response('Method not allowed', { status: 405 });
        }
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: parsed.id,
            result: { content: [{ type: 'text', text: 'Direct RPC answer.' }] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }) as typeof fetch,
    });

    const first = await provider.queryKnowledge({
      toolName: 'search',
      arguments: { query: 'Horizon accounts' },
    });
    const second = await provider.queryKnowledge({
      toolName: 'search',
      arguments: { query: 'Soroban RPC' },
    });

    expect(first.content).toBe('Direct RPC answer.');
    expect(second.content).toBe('Direct RPC answer.');
    expect(methods).toEqual(['initialize', 'tools/call', 'tools/call']);
  });

  test('degrades cleanly to unauthenticated when Raven token is missing', async () => {
    let fetchCalls = 0;
    const unconfiguredProvider = createStellarRavenKnowledgeProvider({
      fetchImpl: (async () => {
        fetchCalls += 1;
        return new Response('should not be called', { status: 500 });
      }) as unknown as typeof fetch,
    });

    const assessment = await assessStellarCounterpartyRisk({
      address: TEST_CLASSIC_ADDRESS,
      ravenProvider: unconfiguredProvider,
      now: () => new Date('2026-12-25T21:45:00.000Z'),
    });

    expect(fetchCalls).toBe(0);
    expect(assessment).toEqual({
      riskLevel: 'low',
      addressKind: 'stellar_classic',
      vulnerableContractDetected: false,
      ravenStatus: 'unauthenticated',
      warnings: [],
      trustLevel: 'untrusted_external',
      canAuthorizePayments: false,
      assessedAt: '2026-12-25T21:45:00.000Z',
    });
  });

  test('inspects Horizon accounts and raises medium unfunded_account warning for 404 accounts', async () => {
    const unfundedFetch = (async (url: string | URL | Request) => {
      expect(String(url)).toBe(
        `https://horizon-testnet.stellar.org/accounts/${TEST_CLASSIC_ADDRESS}`
      );
      return new Response(JSON.stringify({ status: 404, title: 'Resource Missing' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    const unfunded = await assessStellarCounterpartyRisk({
      address: TEST_CLASSIC_ADDRESS,
      network: 'stellar-testnet',
      horizonUrl: 'https://horizon-testnet.stellar.org/',
      fetchImpl: unfundedFetch,
      now: () => new Date('2026-12-25T21:50:00.000Z'),
    });

    expect(unfunded).toEqual({
      riskLevel: 'medium',
      addressKind: 'stellar_classic',
      accountExists: false,
      signersCount: 0,
      hasUsdcTrustline: false,
      vulnerableContractDetected: false,
      ravenStatus: 'unauthenticated',
      warnings: ['unfunded_account'],
      trustLevel: 'untrusted_external',
      canAuthorizePayments: false,
      assessedAt: '2026-12-25T21:50:00.000Z',
    });

    const fundedFetch = (async () =>
      new Response(
        JSON.stringify({
          id: TEST_CLASSIC_ADDRESS,
          signers: [
            { key: TEST_CLASSIC_ADDRESS, weight: 1 },
            { key: 'GOTHER', weight: 1 },
          ],
          balances: [
            { asset_type: 'native', balance: '25.0000000' },
            {
              asset_type: 'credit_alphanum4',
              asset_code: 'USDC',
              asset_issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
              balance: '100.0000000',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )) as unknown as typeof fetch;

    const funded = await assessStellarCounterpartyRisk({
      address: TEST_CLASSIC_ADDRESS,
      network: 'stellar-testnet',
      horizonUrl: 'https://horizon-testnet.stellar.org',
      fetchImpl: fundedFetch,
      now: () => new Date('2026-12-25T21:51:00.000Z'),
    });

    expect(funded.riskLevel).toBe('low');
    expect(funded.accountExists).toBe(true);
    expect(funded.signersCount).toBe(2);
    expect(funded.hasUsdcTrustline).toBe(true);
    expect(funded.warnings).toEqual([]);

    const timeoutFetch = (async () => {
      throw new DOMException('The operation timed out.', 'TimeoutError');
    }) as unknown as typeof fetch;

    const timedOut = await assessStellarCounterpartyRisk({
      address: TEST_CLASSIC_ADDRESS,
      horizonUrl: 'https://horizon-testnet.stellar.org',
      fetchImpl: timeoutFetch,
    });
    expect(timedOut.riskLevel).toBe('low');
    expect(timedOut.accountExists).toBeUndefined();
    expect(timedOut.warnings).toEqual(['horizon_unavailable']);
  });

  test('detects vulnerable Soroban contracts via inspectContract hook and Soroban RPC XDR inspection', async () => {
    const vulnerableViaHook = await assessStellarCounterpartyRisk({
      address: TEST_UNPINNED_CONTRACT,
      network: 'stellar-testnet',
      inspectContract: async () => ({
        deployed: true,
        wasmHash: TEST_VULNERABLE_WASM_HASH,
      }),
      now: () => new Date('2026-12-25T21:55:00.000Z'),
    });

    expect(vulnerableViaHook.riskLevel).toBe('high');
    expect(vulnerableViaHook.addressKind).toBe('stellar_contract');
    expect(vulnerableViaHook.vulnerableContractDetected).toBe(true);
    expect(vulnerableViaHook.contractVerified).toBe(false);
    expect(vulnerableViaHook.warnings).toContain('vulnerable_contract_wasm');

    const verifiedOzViaHook = await assessStellarCounterpartyRisk({
      address: TEST_UNPINNED_CONTRACT,
      network: 'stellar-testnet',
      inspectContract: async () => ({
        deployed: true,
        wasmHash: TEST_OZ_V080_WASM_HASH,
        vulnerable: false,
      }),
    });
    expect(verifiedOzViaHook.riskLevel).toBe('low');
    expect(verifiedOzViaHook.vulnerableContractDetected).toBe(false);
    expect(verifiedOzViaHook.contractVerified).toBe(true);
    expect(verifiedOzViaHook.warnings).toEqual([]);

    const pinnedSac = await assessStellarCounterpartyRisk({
      address: TEST_USDC_SAC_TESTNET,
      network: 'stellar-testnet',
    });
    expect(pinnedSac.contractVerified).toBe(true);
    expect(pinnedSac.riskLevel).toBe('low');

    const vulnerableViaRpc = await assessStellarCounterpartyRisk({
      address: TEST_UNPINNED_CONTRACT,
      sorobanRpcUrl: 'https://soroban-testnet.stellar.org',
      fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as {
          method: string;
          params?: { keys?: string[] };
        };
        expect(body.method).toBe('getLedgerEntries');
        expect(body.params?.keys?.length).toBe(1);
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: {
              entries: [{ xdr: buildContractDataEntryXdrBase64(TEST_VULNERABLE_WASM_HASH) }],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }) as typeof fetch,
    });
    expect(vulnerableViaRpc.riskLevel).toBe('high');
    expect(vulnerableViaRpc.vulnerableContractDetected).toBe(true);
    expect(vulnerableViaRpc.warnings).toContain('vulnerable_contract_wasm');

    const undeployedViaHook = await assessStellarCounterpartyRisk({
      address: TEST_UNPINNED_CONTRACT,
      inspectContract: async () => ({ deployed: false }),
    });
    expect(undeployedViaHook.riskLevel).toBe('medium');
    expect(undeployedViaHook.contractVerified).toBe(false);
    expect(undeployedViaHook.warnings).toContain('contract_not_deployed');
  });

  test('enriches counterparty risk from Stellar Raven MCP and flags untrusted risk advisories safely', async () => {
    const queriesSent: string[] = [];

    const ravenFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body)) as {
        id?: number;
        method: string;
        params?: { name?: string; arguments?: { query?: string } };
      };
      if (parsed.method === 'initialize') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: parsed.id,
            result: { protocolVersion: '2025-03-26', capabilities: {} },
          }),
          {
            status: 200,
            headers: {
              'content-type': 'application/json',
              'mcp-session-id': 'risk-sess-1',
            },
          }
        );
      }
      if (parsed.method === 'notifications/initialized') {
        return new Response(null, { status: 202 });
      }
      const query = parsed.params?.arguments?.query ?? '';
      queriesSent.push(query);
      const replyText = query.includes('Suspicious')
        ? 'Security advisory GHSA-jpg9-m7w4-c7wc: exploit reported for legacy contract.'
        : 'Circle USDC Stellar Asset Contract verified on Stellar testnet.';
      return new Response(
        `event: message\ndata: ${JSON.stringify({
          jsonrpc: '2.0',
          id: parsed.id,
          result: { content: [{ type: 'text', text: replyText }] },
        })}\n\n`,
        { status: 200, headers: { 'content-type': 'text/event-stream' } }
      );
    }) as typeof fetch;

    const cleanEnriched = await assessStellarCounterpartyRisk({
      address: TEST_USDC_SAC_TESTNET,
      counterpartyLabel: 'Circle USDC',
      network: 'stellar-testnet',
      ravenToken: 'live-raven-token',
      fetchImpl: ravenFetch,
      now: () => new Date('2026-12-25T22:00:00.000Z'),
    });

    expect(cleanEnriched.riskLevel).toBe('low');
    expect(cleanEnriched.ravenStatus).toBe('enriched');
    expect(cleanEnriched.ravenSummary).toBe(
      'Circle USDC Stellar Asset Contract verified on Stellar testnet.'
    );
    expect(cleanEnriched.trustLevel).toBe('untrusted_external');
    expect(cleanEnriched.canAuthorizePayments).toBe(false);
    expect(cleanEnriched.warnings).toEqual([]);

    const flaggedEnriched = await assessStellarCounterpartyRisk({
      handle: 'alice*lobstr.co',
      counterpartyLabel: 'Suspicious Bridge',
      ravenToken: 'live-raven-token',
      fetchImpl: ravenFetch,
    });

    expect(flaggedEnriched.addressKind).toBe('handle');
    expect(flaggedEnriched.riskLevel).toBe('medium');
    expect(flaggedEnriched.ravenStatus).toBe('enriched');
    expect(flaggedEnriched.warnings).toContain('raven_advisory_flagged');
    expect(flaggedEnriched.canAuthorizePayments).toBe(false);
    expect(queriesSent[1]).toBe('lobstr.co Suspicious Bridge');

    const secretBlocked = await assessStellarCounterpartyRisk({
      address: 'SAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      ravenToken: 'live-raven-token',
      fetchImpl: ravenFetch,
    });
    expect(secretBlocked.riskLevel).toBe('high');
    expect(secretBlocked.addressKind).toBe('unknown');
    expect(secretBlocked.warnings).toEqual(['secret_material_detected']);
    expect(queriesSent.length).toBe(2);
  });

  test('never leaks phone numbers to Raven and degrades cleanly on Raven outage or HTTP 401', async () => {
    let called = false;
    const phoneHandleAssessment = await assessStellarCounterpartyRisk({
      handle: '+15551234567',
      ravenToken: 'live-raven-token',
      fetchImpl: (async () => {
        called = true;
        return new Response('should not send phone number', { status: 500 });
      }) as unknown as typeof fetch,
    });
    expect(called).toBe(false);
    expect(phoneHandleAssessment.addressKind).toBe('handle');
    expect(phoneHandleAssessment.ravenStatus).toBe('unavailable');

    const unauthAssessment = await assessStellarCounterpartyRisk({
      address: '0x1111111111111111111111111111111111111111',
      ravenToken: 'expired-token',
      fetchImpl: (async () =>
        new Response('Unauthorized', { status: 401 })) as unknown as typeof fetch,
    });
    expect(unauthAssessment.addressKind).toBe('evm');
    expect(unauthAssessment.ravenStatus).toBe('unauthenticated');
    expect(unauthAssessment.riskLevel).toBe('low');

    const outageAssessment = await assessStellarCounterpartyRisk({
      address: '0x1111111111111111111111111111111111111111',
      ravenToken: 'live-token',
      fetchImpl: (async () => {
        throw new Error('ECONNRESET');
      }) as unknown as typeof fetch,
    });
    expect(outageAssessment.ravenStatus).toBe('unavailable');
    expect(outageAssessment.riskLevel).toBe('low');

    const domainsV2Assessment = await assessStellarCounterpartyRisk({
      address: 'CC75Z72OCE667WVPQOROIWDAGBOXFNJ4VQONQEURL74EYIDLWA4F7FEN',
      network: 'stellar-mainnet',
    });
    expect(domainsV2Assessment.addressKind).toBe('stellar_contract');
    expect(domainsV2Assessment.contractVerified).toBe(true);
    expect(domainsV2Assessment.riskLevel).toBe('low');
  });
});
