import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  hashSnippetSha256,
  runInCodeModeSandbox,
  runInLocalSandbox,
  runInWorkerLoaderSandbox,
  type WorkerLoaderBinding,
  type WorkerLoaderCodeConfig,
} from './sandbox';

function execLocalSandboxSnippet(code: string) {
  return runInLocalSandbox({
    code,
    readOnly: true,
    actorId: 'usr_test',
    workspaceId: 'ws_test',
    executeBatch: async () => [],
  });
}

describe('Code Mode workerd-safe sandbox', () => {
  test('contains zero dynamic Function or AsyncFunction codegen calls', () => {
    const sandboxSrc = readFileSync(join(import.meta.dir, 'sandbox.ts'), 'utf8');
    const interpreterSrc = readFileSync(
      join(import.meta.dir, '../../../../packages/harness/src/code-mode-interpreter.ts'),
      'utf8'
    );
    for (const src of [sandboxSrc, interpreterSrc]) {
      expect(src).not.toMatch(/\bnew\s+Function\b/);
      expect(src).not.toMatch(/\bnew\s+AsyncFunction/);
      expect(src).not.toMatch(/getPrototypeOf\s*\(\s*async\s+function/);
    }
  });

  test('coalesces Promise.all harness.call batches in one invocation with destructuring, optional chaining, and array transforms', async () => {
    const seenBatches: Array<readonly string[]> = [];
    const res = await runInLocalSandbox({
      code: `
        const [fxQuote, anchors] = await Promise.all([
          harness.call('wallet.quote_stellar_fx', { sourceAsset: 'USDC', destinationAsset: 'EURC' }),
          harness.call('wallet.discover_anchors', { domain: 'testanchor.stellar.org' }),
        ]);
        console.log('hop count', fxQuote.quote.hopCount);
        const domains = anchors.anchors.filter((a) => a.domain.includes('stellar')).map((a) => a.domain);
        return {
          effectiveRate: fxQuote.quote?.effectiveRate ?? '0',
          anchorCount: anchors.anchors?.length ?? 0,
          missing: fxQuote.missing?.nested ?? 'fallback',
          domains,
          label: \`ready:\${domains.length}\`,
        };
      `,
      readOnly: true,
      actorId: 'usr_test',
      workspaceId: 'ws_test',
      executeBatch: async (calls) => {
        seenBatches.push(calls.map((c) => c.tool));
        return calls.map((call) => {
          if (call.tool === 'wallet.quote_stellar_fx') {
            return {
              ok: true,
              data: {
                quote: {
                  effectiveRate: '0.9200',
                  hopCount: 1,
                },
              },
            };
          }
          return {
            ok: true,
            data: { anchors: [{ domain: 'testanchor.stellar.org' }] },
          };
        });
      },
    });

    expect(res.runtime).toBe('local_sandbox');
    expect(res.batchInvocations).toBe(1);
    expect(seenBatches).toEqual([['wallet.quote_stellar_fx', 'wallet.discover_anchors']]);
    expect(res.logs).toEqual(['hop count 1']);
    expect(res.result).toEqual({
      effectiveRate: '0.9200',
      anchorCount: 1,
      missing: 'fallback',
      domains: ['testanchor.stellar.org'],
      label: 'ready:1',
    });
  });

  test('supports top-level async arrow snippets and batched Promise.all over async map callbacks', async () => {
    const res = await runInCodeModeSandbox({
      code: `async () => {
        const targets = ['USDC', 'EURC'];
        const quotes = await Promise.all(
          targets.map(async (asset) => harness.call('wallet.quote_stellar_fx', { sourceAsset: asset }))
        );
        return quotes.map((q) => q.asset);
      }`,
      readOnly: true,
      actorId: 'usr_test',
      workspaceId: 'ws_test',
      executeBatch: async (calls) =>
        calls.map((call) => ({
          ok: true,
          data: { asset: String(call.args['sourceAsset']) },
        })),
    });

    expect(res.batchInvocations).toBe(1);
    expect(res.result).toEqual(['USDC', 'EURC']);
  });

  test('blocks eval, Function, prototype escapes, forbidden globals, and infinite loops', async () => {
    await expect(execLocalSandboxSnippet(`return eval('1 + 1')`)).rejects.toThrow(/forbidden/i);
    await expect(execLocalSandboxSnippet(`return Function('return 1')()`)).rejects.toThrow(
      /forbidden/i
    );
    await expect(execLocalSandboxSnippet(`return ({}).constructor`)).rejects.toThrow(/forbidden/i);
    await expect(execLocalSandboxSnippet(`return ({})['__proto__']`)).rejects.toThrow(/forbidden/i);
    await expect(execLocalSandboxSnippet(`while (true) {}`)).rejects.toThrow(/step limit/i);

    const shadowed = await execLocalSandboxSnippet(
      `return { hasProcess: typeof process, hasFetch: typeof fetch }`
    );
    expect(shadowed.result).toEqual({ hasProcess: 'undefined', hasFetch: 'undefined' });
  });

  test('INV-12: uses full 64-char SHA-256 isolateKey and per-invocation dispatch tokens across cached WorkerLoader isolates', async () => {
    const snippet = `return await harness.call('session.self_test', {});`;
    const expectedHash = await hashSnippetSha256(snippet);
    expect(expectedHash).toMatch(/^[0-9a-f]{64}$/);

    const cachedIsolates = new Map<string, WorkerLoaderCodeConfig>();
    const observedKeys: string[] = [];
    const observedTokens: string[] = [];
    let getCodeCalls = 0;

    const cachingWorkerLoader: WorkerLoaderBinding = {
      get(id, getCode) {
        observedKeys.push(id);
        let config = cachedIsolates.get(id);
        if (!config) {
          getCodeCalls += 1;
          const built = getCode();
          if (built instanceof Promise) {
            throw new Error('Unexpected async getCode in test mock');
          }
          config = built;
          cachedIsolates.set(id, config);
        }

        const hostDispatch = config.env?.['HOST_DISPATCH'] as {
          fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
        };

        return {
          getEntrypoint() {
            return {
              async fetch(_input, init) {
                const headers = new Headers(init?.headers);
                const dispatchToken = headers.get('x-codemode-dispatch-token') ?? '';
                observedTokens.push(dispatchToken);

                const hostRes = await hostDispatch.fetch('https://internal/execute-batch', {
                  method: 'POST',
                  headers: {
                    'content-type': 'application/json',
                    'x-codemode-dispatch-token': dispatchToken,
                  },
                  body: JSON.stringify({
                    readOnly: true,
                    calls: [{ tool: 'session.self_test', args: {} }],
                  }),
                });
                const hostPayload = (await hostRes.json()) as {
                  outcomes?: Array<{ ok: boolean; data?: unknown; error?: string }>;
                  error?: string;
                };
                if (!hostRes.ok) {
                  return Response.json(
                    { ok: false, error: hostPayload.error ?? 'Dispatch failed' },
                    { status: hostRes.status }
                  );
                }
                return Response.json({
                  ok: true,
                  result: hostPayload.outcomes?.[0]?.data ?? null,
                  logs: [],
                  batchInvocations: 1,
                });
              },
            };
          },
        };
      },
    };

    let callsA = 0;
    let callsB = 0;

    const first = await runInWorkerLoaderSandbox({
      code: snippet,
      readOnly: true,
      actorId: 'usr_same',
      workspaceId: 'ws_same',
      workerLoader: cachingWorkerLoader,
      executeBatch: async () => {
        callsA += 1;
        return [{ ok: true, data: { invocation: 'first' } }];
      },
    });

    const second = await runInWorkerLoaderSandbox({
      code: snippet,
      readOnly: true,
      actorId: 'usr_same',
      workspaceId: 'ws_same',
      workerLoader: cachingWorkerLoader,
      executeBatch: async () => {
        callsB += 1;
        return [{ ok: true, data: { invocation: 'second' } }];
      },
    });

    const expectedKey = `codemode:ws_same:usr_same:ro:${expectedHash}`;
    expect(observedKeys).toEqual([expectedKey, expectedKey]);
    expect(getCodeCalls).toBe(1);
    expect(observedTokens[0]).not.toBe(observedTokens[1]);
    expect(first.runtime).toBe('worker_loader');
    expect(first.result).toEqual({ invocation: 'first' });
    expect(second.result).toEqual({ invocation: 'second' });
    expect(callsA).toBe(1);
    expect(callsB).toBe(1);

    const cachedConfig = cachedIsolates.get(expectedKey)!;
    const hostDispatch = cachedConfig.env?.['HOST_DISPATCH'] as {
      fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
    };
    const replayRes = await hostDispatch.fetch('https://internal/execute-batch', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-codemode-dispatch-token': observedTokens[0]!,
      },
      body: JSON.stringify({ calls: [{ tool: 'session.self_test', args: {} }] }),
    });
    expect(replayRes.status).toBe(403);
    expect(await replayRes.json()).toMatchObject({ error: 'STALE_OR_MISSING_DISPATCH_TOKEN' });
  });
});
