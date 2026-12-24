import { describe, expect, test } from 'bun:test';
import {
  createTraceContext,
  deriveChildSpan,
  extractOrCreateTraceContext,
  injectTraceHeaders,
  parseTraceparent,
} from './trace';

describe('W3C traceparent', () => {
  test('creates valid traceparent and parses it back', () => {
    const trace = createTraceContext();
    expect(trace.version).toBe('00');
    expect(trace.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(trace.spanId).toMatch(/^[0-9a-f]{16}$/);
    expect(trace.traceFlags).toBe('01');
    expect(trace.traceparent).toBe(`00-${trace.traceId}-${trace.spanId}-01`);

    const parsed = parseTraceparent(trace.traceparent);
    expect(parsed).toEqual(trace);
  });

  test('rejects malformed and all-zero traceparent headers', () => {
    expect(parseTraceparent(null)).toBeNull();
    expect(parseTraceparent('invalid')).toBeNull();
    expect(parseTraceparent(`00-${'0'.repeat(32)}-1234567890abcdef-01`)).toBeNull();
    expect(parseTraceparent(`00-1234567890abcdef1234567890abcdef-${'0'.repeat(16)}-01`)).toBeNull();
  });

  test('extracts from Headers or plain record and derives child spans', () => {
    const incoming = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
    const fromHeaders = extractOrCreateTraceContext(new Headers({ TraceParent: incoming }));
    expect(fromHeaders.traceId).toBe('4bf92f3577b34da6a3ce929d0e0e4736');
    expect(fromHeaders.spanId).toBe('00f067aa0ba902b7');

    const child = deriveChildSpan(fromHeaders);
    expect(child.traceId).toBe(fromHeaders.traceId);
    expect(child.parentSpanId).toBe(fromHeaders.spanId);
    expect(child.spanId).not.toBe(fromHeaders.spanId);

    const injected = injectTraceHeaders(child, { 'x-custom': '1' });
    expect(injected['traceparent']).toBe(child.traceparent);
    expect(injected['x-trace-id']).toBe(child.traceId);
    expect(injected['x-custom']).toBe('1');
  });
});
