import { describe, expect, test } from 'bun:test';
import {
  evaluateDeliverableReviewGate,
  evaluateMatterFidelityGate,
  MAX_DECODED_STRING_BYTES,
  repairToolCallArguments,
  RepetitionLoopGuard,
  validateDecodedToolArgs,
} from './meta-guards';

describe('meta-guards', () => {
  test('repairs fenced JSON, trailing commas, smart quotes, and strips __proto__', () => {
    const messy =
      '```json\n{\u201cquery\u201d: \u201cinvoice\u201d, "__proto__": {"polluted": true},}\n```';
    const repaired = repairToolCallArguments(messy);
    expect(repaired.ok).toBe(true);
    if (repaired.ok) {
      expect(repaired.repaired).toBe(true);
      expect(repaired.args).toEqual({ query: 'invoice' });
      expect(Object.prototype.hasOwnProperty.call(repaired.args, '__proto__')).toBe(false);
    }
  });

  test('rejects unknown keys with typo suggestions and oversized decoded payloads', () => {
    const unknown = validateDecodedToolArgs(
      { qery: 'ops', glob: '*' },
      { allowedKeys: ['query', 'limit', 'toolsets'] }
    );
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) {
      expect(unknown.code).toBe('UNKNOWN_KEY');
      expect(unknown.suggestions?.['qery']).toBe('query');
    }

    const hugeString = validateDecodedToolArgs({
      query: 'a'.repeat(MAX_DECODED_STRING_BYTES + 1),
    });
    expect(hugeString.ok).toBe(false);
    if (!hugeString.ok) {
      expect(hugeString.code).toBe('STRING_TOO_LARGE');
    }

    let deep: Record<string, unknown> = { leaf: true };
    for (let i = 0; i < 25; i += 1) {
      deep = { child: deep };
    }
    const tooDeep = validateDecodedToolArgs(deep, { maxDepth: 20 });
    expect(tooDeep.ok).toBe(false);
    if (!tooDeep.ok) {
      expect(tooDeep.code).toBe('MAX_DEPTH_EXCEEDED');
    }
  });

  test('RepetitionLoopGuard trips LOOP_DETECTED on 3 identical successes or errors', () => {
    const guard = new RepetitionLoopGuard();
    expect(
      guard.recordAndCheck({
        toolName: 'search',
        args: { query: 'ops', limit: 5 },
        ok: true,
        result: { items: [1] },
      }).tripped
    ).toBe(false);
    expect(
      guard.recordAndCheck({
        toolName: 'search',
        args: { limit: 5, query: 'ops' },
        ok: true,
        result: { items: [1] },
      }).tripped
    ).toBe(false);

    const third = guard.recordAndCheck({
      toolName: 'search',
      args: { query: 'ops', limit: 5 },
      ok: true,
      result: { items: [1] },
    });
    expect(third.tripped).toBe(true);
    if (third.tripped) {
      expect(third.code).toBe('LOOP_DETECTED');
      expect(third.reason).toBe('break_identical_success_loop');
    }
  });

  test('evaluates deliverable review gate and matter fidelity gate', () => {
    expect(evaluateDeliverableReviewGate({ text: 'Done: TODO fill later' }).pass).toBe(false);
    expect(
      evaluateDeliverableReviewGate({
        text: 'Summary ready for workspace.',
        expectedArtifacts: ['summary'],
      }).pass
    ).toBe(true);

    const grounded = evaluateMatterFidelityGate({
      responseText: 'Staged approval apr_valid1234 for item ops_item5678.',
      groundedToolOutputs: [{ id: 'apr_valid1234' }, { id: 'ops_item5678' }],
    });
    expect(grounded.pass).toBe(true);

    const hallucinated = evaluateMatterFidelityGate({
      responseText: 'Approved apr_fake9999 immediately.',
      groundedToolOutputs: [{ id: 'apr_valid1234' }],
    });
    expect(hallucinated.pass).toBe(false);
    expect(hallucinated.ungroundedIds).toEqual(['apr_fake9999']);
  });
});
