import { describe, expect, test } from 'bun:test';
import {
  evaluateDeliverableReviewGate,
  evaluateMatterFidelityGate,
  MAX_DECODED_STRING_BYTES,
  MAX_TOTAL_DECODED_ARGS_BYTES,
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

  test('INV-15 preserves curly quotes inside already-open ASCII double-quoted JSON strings', () => {
    const withEmbeddedSmartQuotes =
      '```json\n{"note": "He said \\"ok\\" and \u201chello\u201d to \u2018mom\u2019",}\n```';
    const repaired = repairToolCallArguments(withEmbeddedSmartQuotes);
    expect(repaired.ok).toBe(true);
    if (repaired.ok) {
      expect(repaired.repaired).toBe(true);
      expect(repaired.args).toEqual({
        note: 'He said "ok" and \u201chello\u201d to \u2018mom\u2019',
      });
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

    const multibyteString = validateDecodedToolArgs({
      query: '\u{1F600}'.repeat(Math.floor(MAX_DECODED_STRING_BYTES / 4) + 1),
    });
    expect(multibyteString.ok).toBe(false);
    if (!multibyteString.ok) {
      expect(multibyteString.code).toBe('STRING_TOO_LARGE');
    }

    const hugeTotal = validateDecodedToolArgs({
      a: 'a'.repeat(50_000),
      b: 'b'.repeat(50_000),
      c: 'c'.repeat(50_000),
    });
    expect(hugeTotal.ok).toBe(false);
    if (!hugeTotal.ok) {
      expect(hugeTotal.code).toBe('PAYLOAD_TOO_LARGE');
      expect(MAX_TOTAL_DECODED_ARGS_BYTES).toBe(128 * 1024);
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

  test('INV-16 validates property types, nullability, required nulls, enum, minimum, and maximum', () => {
    const properties = {
      counterparty: { type: 'string' as const },
      amountCents: { type: 'integer' as const, minimum: 100, maximum: 500_000 },
      rate: { type: 'number' as const, minimum: 0 },
      urgent: { type: 'boolean' as const },
      asset: { type: 'string' as const, enum: ['USDC', 'XLM'] as const },
      tags: { type: 'array' as const, items: { type: 'string' as const } },
      meta: { type: 'object' as const },
      optionalNote: { type: 'string' as const, nullable: true },
    };

    expect(
      validateDecodedToolArgs(
        {
          counterparty: 'Mama',
          amountCents: 10_000,
          rate: 1.08,
          urgent: false,
          asset: 'USDC',
          tags: ['family'],
          meta: { city: 'Quito' },
          optionalNote: null,
        },
        { properties, requiredKeys: ['counterparty', 'amountCents'] }
      )
    ).toEqual({ ok: true });

    const nullRequired = validateDecodedToolArgs(
      { counterparty: null, amountCents: 1000 },
      { properties, requiredKeys: ['counterparty', 'amountCents'] }
    );
    expect(nullRequired.ok).toBe(false);
    if (!nullRequired.ok) expect(nullRequired.code).toBe('INVALID_ARGS');

    const nullRequiredWithoutProps = validateDecodedToolArgs(
      { counterparty: null },
      { allowedKeys: ['counterparty'], requiredKeys: ['counterparty'] }
    );
    expect(nullRequiredWithoutProps.ok).toBe(false);
    if (!nullRequiredWithoutProps.ok) expect(nullRequiredWithoutProps.code).toBe('INVALID_ARGS');

    const nullOptional = validateDecodedToolArgs(
      { counterparty: 'Mama', amountCents: 1000, asset: null },
      { properties, requiredKeys: ['counterparty', 'amountCents'] }
    );
    expect(nullOptional.ok).toBe(false);

    const floatInt = validateDecodedToolArgs(
      { counterparty: 'Mama', amountCents: 100.5 },
      { properties, requiredKeys: ['counterparty', 'amountCents'] }
    );
    expect(floatInt.ok).toBe(false);

    const belowMin = validateDecodedToolArgs(
      { counterparty: 'Mama', amountCents: 50 },
      { properties, requiredKeys: ['counterparty', 'amountCents'] }
    );
    expect(belowMin.ok).toBe(false);

    const aboveMax = validateDecodedToolArgs(
      { counterparty: 'Mama', amountCents: 500_001 },
      { properties, requiredKeys: ['counterparty', 'amountCents'] }
    );
    expect(aboveMax.ok).toBe(false);

    const badEnum = validateDecodedToolArgs(
      { counterparty: 'Mama', amountCents: 1000, asset: 'BTC' },
      { properties, requiredKeys: ['counterparty', 'amountCents'] }
    );
    expect(badEnum.ok).toBe(false);

    const badArrayItem = validateDecodedToolArgs(
      { counterparty: 'Mama', amountCents: 1000, tags: ['ok', 42] },
      { properties, requiredKeys: ['counterparty', 'amountCents'] }
    );
    expect(badArrayItem.ok).toBe(false);

    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    const circularRes = validateDecodedToolArgs(circular);
    expect(circularRes.ok).toBe(false);
    if (!circularRes.ok) expect(circularRes.code).toBe('INVALID_ARGS');
  });

  test('INV-17 RepetitionLoopGuard resets streak on intervening calls and trips on 3 consecutive identical calls', () => {
    const guard = new RepetitionLoopGuard();
    const callA = {
      toolName: 'search',
      args: { query: 'ops', limit: 5 },
      ok: true,
      result: { items: [1] },
    };
    const callB = {
      toolName: 'search',
      args: { query: 'wallet', limit: 5 },
      ok: true,
      result: { items: [2] },
    };
    const callC = {
      toolName: 'search',
      args: { query: 'kyc', limit: 5 },
      ok: true,
      result: { items: [3] },
    };

    expect(guard.recordAndCheck(callA).tripped).toBe(false);
    expect(guard.recordAndCheck(callB).tripped).toBe(false);
    expect(guard.recordAndCheck(callA).tripped).toBe(false);
    expect(guard.recordAndCheck(callC).tripped).toBe(false);
    expect(guard.recordAndCheck(callA).tripped).toBe(false);

    expect(
      guard.recordAndCheck({
        toolName: 'search',
        args: { limit: 5, query: 'ops' },
        ok: true,
        result: { items: [1] },
      }).tripped
    ).toBe(false);

    const thirdSuccess = guard.recordAndCheck(callA);
    expect(thirdSuccess.tripped).toBe(true);
    if (thirdSuccess.tripped) {
      expect(thirdSuccess.code).toBe('LOOP_DETECTED');
      expect(thirdSuccess.reason).toBe('break_identical_success_loop');
      expect(thirdSuccess.count).toBe(3);
    }

    const errCall = {
      toolName: 'wallet.quote_remittance',
      args: { sendAmountCents: 100 },
      ok: false,
      errorMessage: 'upstream_timeout',
    };
    expect(guard.recordAndCheck(errCall).tripped).toBe(false);
    expect(guard.recordAndCheck(errCall).tripped).toBe(false);
    const thirdError = guard.recordAndCheck(errCall);
    expect(thirdError.tripped).toBe(true);
    if (thirdError.tripped) {
      expect(thirdError.code).toBe('LOOP_DETECTED');
      expect(thirdError.reason).toBe('break_identical_error_loop');
      expect(thirdError.count).toBe(3);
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
