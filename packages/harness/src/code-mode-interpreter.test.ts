import { describe, expect, test } from 'bun:test';
import { CodeModeSandboxError, evaluateCodeModeSnippet } from './code-mode-interpreter';

describe('code-mode-interpreter security and DoS hardening', () => {
  test('INV-10 prevents isolate poisoning of Math, Date, and host globals via direct write or Object.assign', async () => {
    const origMathAbs = globalThis.Math.abs;
    const origDateNow = globalThis.Date.now;

    await expect(
      evaluateCodeModeSnippet({
        code: `Math.abs = () => NaN; return Math.abs(-5);`,
        bindings: {},
      })
    ).rejects.toBeInstanceOf(CodeModeSandboxError);

    await expect(
      evaluateCodeModeSnippet({
        code: `Object.assign(Date, { now: () => NaN }); return Date.now();`,
        bindings: {},
      })
    ).rejects.toBeInstanceOf(CodeModeSandboxError);

    await expect(
      evaluateCodeModeSnippet({
        code: `Object.assign(Math, { abs: () => NaN }); return Math.abs(-5);`,
        bindings: {},
      })
    ).rejects.toBeInstanceOf(CodeModeSandboxError);

    await expect(
      evaluateCodeModeSnippet({
        code: `const arr = [1, 2]; Object.assign(arr, { extra: 3 }); return arr;`,
        bindings: {},
      })
    ).rejects.toBeInstanceOf(CodeModeSandboxError);

    await expect(
      evaluateCodeModeSnippet({
        code: `const frozen = Object.freeze({ a: 1 }); Object.assign(frozen, { b: 2 }); return frozen;`,
        bindings: {},
      })
    ).rejects.toBeInstanceOf(CodeModeSandboxError);

    expect(globalThis.Math.abs).toBe(origMathAbs);
    expect(globalThis.Math.abs(-5)).toBe(5);
    expect(globalThis.Date.now).toBe(origDateNow);
    expect(Number.isFinite(globalThis.Date.now())).toBe(true);

    const safeResult = await evaluateCodeModeSnippet({
      code: `
        const merged = Object.assign({ a: 1 }, { b: 2 });
        const d = new Date('2026-01-01T00:00:00Z');
        const m = new Map([['k', 42]]);
        const s = new Set(['x', 'y']);
        const u = new URL('https://pasillo.app/pay?amount=100');
        return {
          merged,
          abs: Math.abs(-7),
          year: d.getUTCFullYear(),
          mapVal: m.get('k'),
          setSize: s.size,
          param: u.searchParams.get('amount'),
          num: Number('12.5'),
          str: String(99),
          bool: Boolean(1),
        };
      `,
      bindings: {},
    });
    expect(safeResult).toEqual({
      merged: { a: 1, b: 2 },
      abs: 7,
      year: 2026,
      mapVal: 42,
      setSize: 2,
      param: '100',
      num: 12.5,
      str: '99',
      bool: true,
    });
  });

  test('INV-11 eliminates exponential arrow backtracking DoS in Parser', async () => {
    const payload = `(${'x=('.repeat(28)}1${')'.repeat(29)}`;
    const t0 = performance.now();
    await expect(
      evaluateCodeModeSnippet({
        code: payload,
        bindings: {},
      })
    ).rejects.toThrow();
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(20);
  });

  test('INV-11 enforces MAX_PARSE_DEPTH and MAX_CALL_DEPTH with CodeModeSandboxError instead of RangeError', async () => {
    const deepParens = `${'('.repeat(100)}1${')'.repeat(100)}`;
    await expect(
      evaluateCodeModeSnippet({ code: deepParens, bindings: {} })
    ).rejects.toBeInstanceOf(CodeModeSandboxError);

    const deepUnary = `${'!'.repeat(100)}true`;
    await expect(evaluateCodeModeSnippet({ code: deepUnary, bindings: {} })).rejects.toBeInstanceOf(
      CodeModeSandboxError
    );

    await expect(
      evaluateCodeModeSnippet({
        code: `const f = (n) => f(n + 1); return f(0);`,
        bindings: {},
      })
    ).rejects.toBeInstanceOf(CodeModeSandboxError);

    await expect(
      evaluateCodeModeSnippet({
        code: `const f = async (n) => await f(n + 1); return await f(0);`,
        bindings: {},
      })
    ).rejects.toBeInstanceOf(CodeModeSandboxError);
  });

  test('INV-11 blocks memory blowup via repeat, Array.from, and string concatenation immediately', async () => {
    await expect(
      evaluateCodeModeSnippet({
        code: `return "a".repeat(536870912);`,
        bindings: {},
      })
    ).rejects.toBeInstanceOf(CodeModeSandboxError);

    await expect(
      evaluateCodeModeSnippet({
        code: `return "a".repeat.call("a", 536870912);`,
        bindings: {},
      })
    ).rejects.toBeInstanceOf(CodeModeSandboxError);

    await expect(
      evaluateCodeModeSnippet({
        code: `return Array.from({ length: 100000000 });`,
        bindings: {},
      })
    ).rejects.toBeInstanceOf(CodeModeSandboxError);

    await expect(
      evaluateCodeModeSnippet({
        code: `return Array.from({ length: "100000000" });`,
        bindings: {},
      })
    ).rejects.toBeInstanceOf(CodeModeSandboxError);

    await expect(
      evaluateCodeModeSnippet({
        code: `let s = "a"; for (let i = 0; i < 30; i += 1) { s = s + s; } return s.length;`,
        bindings: {},
      })
    ).rejects.toBeInstanceOf(CodeModeSandboxError);

    await expect(
      evaluateCodeModeSnippet({
        code: `let s = "a"; for (let i = 0; i < 30; i += 1) { s += s; } return s.length;`,
        bindings: {},
      })
    ).rejects.toBeInstanceOf(CodeModeSandboxError);
  });

  test('reuses cached AST cleanly across invocations with different bindings', async () => {
    const code = `return items.map((x) => x * factor);`;
    const first = await evaluateCodeModeSnippet({
      code,
      bindings: { items: [1, 2, 3], factor: 2 },
    });
    const second = await evaluateCodeModeSnippet({
      code,
      bindings: { items: [4, 5], factor: 10 },
    });
    expect(first).toEqual([2, 4, 6]);
    expect(second).toEqual([40, 50]);
  });
});
