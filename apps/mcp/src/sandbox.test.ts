import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInCodeModeSandbox, runInLocalSandbox } from './sandbox';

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
      join(import.meta.dir, '../../../packages/harness/src/code-mode-interpreter.ts'),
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
        const [vaults, anchors] = await Promise.all([
          harness.call('wallet.list_savings_vaults', { network: 'stellar-testnet' }),
          harness.call('wallet.discover_anchors', { domain: 'testanchor.stellar.org' }),
        ]);
        console.log('vault count', vaults.vaults.length);
        const ids = vaults.vaults.filter((v) => v.asset === 'USDC').map((v) => v.id);
        return {
          vaultCount: vaults.vaults?.length ?? 0,
          anchorCount: anchors.anchors?.length ?? 0,
          missing: vaults.missing?.nested ?? 'fallback',
          ids,
          label: \`ready:\${ids.length}\`,
        };
      `,
      readOnly: true,
      actorId: 'usr_test',
      workspaceId: 'ws_test',
      executeBatch: async (calls) => {
        seenBatches.push(calls.map((c) => c.tool));
        return calls.map((call) => {
          if (call.tool === 'wallet.list_savings_vaults') {
            return {
              ok: true,
              data: {
                vaults: [
                  { id: 'defindex-usdc-testnet', asset: 'USDC' },
                  { id: 'blend-usdc-testnet', asset: 'USDC' },
                ],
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
    expect(seenBatches).toEqual([['wallet.list_savings_vaults', 'wallet.discover_anchors']]);
    expect(res.logs).toEqual(['vault count 2']);
    expect(res.result).toEqual({
      vaultCount: 2,
      anchorCount: 1,
      missing: 'fallback',
      ids: ['defindex-usdc-testnet', 'blend-usdc-testnet'],
      label: 'ready:2',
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
});
