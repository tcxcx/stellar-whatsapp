import { expect, test } from 'bun:test';
import { createApi, isRefusal, parseOrigin } from './api';

const origin = 'https://wallet.example';
const meetingId = 'nm_00000000-0000-4000-8000-000000000001';

function server(status: number, body: unknown) {
  const calls: { url: string; init: RequestInit }[] = [];
  const api = createApi(origin, (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return Response.json(body, { status });
  }) as unknown as typeof fetch);
  return { api, calls };
}

test('a payment names the meeting and never an address', async () => {
  const approvalUrl = `${origin}/approve/i1?token=t`;
  const { api, calls } = server(200, { ok: true, intentId: 'i1', approvalUrl });
  const key = 'a'.repeat(32);
  const review = await api.prepare(meetingId, { cents: 2_500, currency: 'USD' }, key);
  expect(review).toMatchObject({ intentId: 'i1', approvalUrl });
  expect(calls[0]!.url).toBe(`${origin}/v1/wallet/actions`);
  expect(calls[0]!.init.headers).toMatchObject({ Origin: origin, 'Idempotency-Key': key });
  expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
    kind: 'send',
    currency: 'USD',
    amountCents: 2_500,
    recipient: { kind: 'nearby', meetingId },
  });
});

test('a malformed meeting is rejected at the edge', async () => {
  const { api } = server(200, { ok: true, meeting: { meetingId, state: 'ready' } });
  expect(api.readMeeting(meetingId)).rejects.toThrow();
});

test('a refusal keeps its code', async () => {
  const { api } = server(409, { ok: false, code: 'MEETING_UNAVAILABLE' });
  expect(api.meeting({ op: 'open' })).rejects.toMatchObject({ code: 'MEETING_UNAVAILABLE' });
});

test('an insecure or missing wallet origin is not used', () => {
  expect(parseOrigin(undefined)).toBeNull();
  expect(parseOrigin('http://wallet.example')).toBeNull();
  expect(parseOrigin('http://localhost:8787')).toBeNull();
  expect(parseOrigin('https://wallet.example/path')).toBe(origin);
});

test('an approval page is used only when it is on the configured wallet', async () => {
  const review = (approvalUrl: string) =>
    server(200, { ok: true, intentId: 'i1', approvalUrl }).api.prepare(
      meetingId,
      { cents: 1, currency: 'USD' },
      'a'.repeat(32)
    );
  for (const url of [
    'https://evil.example/approve/i1',
    'http://wallet.example/approve/i1',
    'https://wallet.example.evil.example/approve/i1',
    'https://wallet.example@evil.example/approve/i1',
    'https://wallet.example:8443/approve/i1',
    'javascript:alert(1)',
  ])
    expect(review(url)).rejects.toThrow();
  expect(await review(`${origin}/approve/i1?token=t`)).toMatchObject({ intentId: 'i1' });
});

test('a refusal is told apart from a lost or unfinished reply', async () => {
  const outcome = (status: number, body: unknown) =>
    server(status, body)
      .api.meeting({ op: 'open' })
      .then(() => null, isRefusal);
  expect(await outcome(409, { ok: false, code: 'INSUFFICIENT_BALANCE' })).toBe(true);
  expect(await outcome(409, { ok: false, code: 'ACTION_IN_PROGRESS' })).toBe(false);
  expect(await outcome(502, 'bad gateway')).toBe(false);
  expect(isRefusal(new TypeError('Network request failed'))).toBe(false);
});
