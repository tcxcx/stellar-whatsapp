import { expect, test } from 'bun:test';
import { createD1HarnessStore, ensureD1Schema } from '@stellar-whatsapp/db';
import { createSqliteBackedD1Shim } from '../../../../packages/db/src/d1-test-shim';
import { createApiApp, type ApiWorkerEnv } from '../app';
import { assertFiatCustomerCopy, extractVisibleHtmlText } from '../approval/pages';
import { pasilloFaq, PRIVACY_CONTACT_EMAIL } from '../support/faq';
import {
  DEFAULT_REPLYUS_DESK_ORIGIN,
  mintReplyUsSessionToken,
  parseReplyUsDeskOrigin,
  REPLYUS_JWT_TTL_SECONDS,
  resolveReplyUsAppConfig,
  resolveReplyUsPublicConfig,
} from '../support/replyus';
import { walletLoginIssuer, walletSessionConfig } from '../wallet-session';
import { walletIdentity } from './identity';

const origin = 'https://wallet.example';
const rpId = 'wallet.example';
const synthPhone = '15550100095';
const synthAddress = 'CDZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4U';
const appChannelId = 'chn_pasillo_app_synth01';
const publicChannelId = 'chn_pasillo_web_synth01';
const appSigningKey = 'synth-replyus-app-signing-key-0123456789abcdef';

function decodeBase64UrlJson(segment: string): Record<string, unknown> {
  const padded = segment.replaceAll('-', '+').replaceAll('_', '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return JSON.parse(atob(padded + '='.repeat(padLen))) as Record<string, unknown>;
}

async function verifyHs256Jwt(
  token: string,
  secret: string
): Promise<{ header: Record<string, unknown>; payload: Record<string, unknown>; valid: boolean }> {
  const parts = token.split('.');
  expect(parts).toHaveLength(3);
  const [headerSeg, payloadSeg, sigSeg] = parts as [string, string, string];
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify']
  );
  const padded = sigSeg.replaceAll('-', '+').replaceAll('_', '/');
  const sigBytes = Uint8Array.from(atob(padded + '='.repeat((4 - (padded.length % 4)) % 4)), (c) =>
    c.charCodeAt(0)
  );
  const valid = await crypto.subtle.verify(
    'HMAC',
    key,
    sigBytes,
    encoder.encode(`${headerSeg}.${payloadSeg}`)
  );
  return {
    header: decodeBase64UrlJson(headerSeg),
    payload: decodeBase64UrlJson(payloadSeg),
    valid,
  };
}

async function setupSupportHarness(options?: {
  readonly envOverrides?: Partial<ApiWorkerEnv>;
  readonly fetchImpl?: typeof fetch;
  readonly nowIso?: string;
}) {
  const { d1, close } = createSqliteBackedD1Shim();
  await ensureD1Schema(d1);
  const store = createD1HarnessStore(d1);
  const nowDate = new Date(options?.nowIso ?? '2027-01-01T15:00:00.000Z');
  const ids = await walletIdentity(synthPhone);

  await store.createWorkspace({
    id: ids.workspaceId,
    name: 'Sofia Synthetic',
    ownerUserId: ids.customerId,
  });
  await store.upsertCustomerWallet({
    customerId: ids.customerId,
    workspaceId: ids.workspaceId,
    whatsappUserId: synthPhone,
    displayName: 'Sofia Synthetic',
    stellarNetwork: 'stellar-testnet',
    stellarAddress: synthAddress,
    stellarDeployed: true,
    arcNetwork: 'arc-testnet',
    arcAddress: '',
    arcDeployed: false,
    passkeyCredentialId: 'cred_synth_sofia_95',
    passkeyPublicKeySpki: 'spki_synth_sofia_95',
    passkeyRpId: rpId,
    passkeyCounter: 0,
    holdings: [],
    locale: 'es',
  });

  const env: ApiWorkerEnv = {
    DB: d1,
    ENVIRONMENT: 'production',
    AUTH_SESSION_SECRET: 'synth-auth-session-secret-0123456789abcdef',
    APPROVAL_CONTINUATION_SECRET: 'synth-approval-secret-0123456789abcdef',
    PASILLO_WALLET_ORIGIN: origin,
    APPROVAL_PUBLIC_URL: origin,
    APPROVAL_RP_ID: rpId,
    STELLAR_NETWORK: 'stellar-testnet',
    STELLAR_LIVE_RPC: 'false',
    ...options?.envOverrides,
  };
  const app = createApiApp({
    store,
    now: () => nowDate,
    liveRpc: false,
    fetchImpl: options?.fetchImpl,
  });

  const config = walletSessionConfig(env)!;
  const issueLogin = walletLoginIssuer(config, store, () => nowDate);
  const code = await issueLogin({
    customerId: ids.customerId,
    workspaceId: ids.workspaceId,
    whatsappUserId: synthPhone,
    messageId: 'wamid_synth_support_login_1',
  });
  expect(code).toBeTruthy();
  const loginRes = await app.request(
    '/v1/wallet/session',
    {
      method: 'POST',
      headers: {
        origin,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ code: code! }),
    },
    env
  );
  expect(loginRes.status).toBe(200);
  const cookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0]!;
  expect(cookie).toContain('__Host-pasillo-wallet=');

  return { app, env, ids, cookie, close };
}

test('ReplyUs configuration parsing fails closed on invalid origins, channel IDs, and short keys', () => {
  expect(parseReplyUsDeskOrigin(undefined, true)).toBe(DEFAULT_REPLYUS_DESK_ORIGIN);
  expect(parseReplyUsDeskOrigin('https://desk.replyus.contact/', true)).toBe(
    'https://desk.replyus.contact'
  );
  expect(parseReplyUsDeskOrigin('http://localhost:3000', false)).toBe('http://localhost:3000');
  expect(parseReplyUsDeskOrigin('http://localhost:3000', true)).toBeNull();
  expect(parseReplyUsDeskOrigin('http://desk.replyus.contact', false)).toBeNull();
  expect(parseReplyUsDeskOrigin('https://desk.replyus.contact/widget', true)).toBeNull();
  expect(parseReplyUsDeskOrigin('https://user:pass@desk.replyus.contact', true)).toBeNull();

  expect(resolveReplyUsPublicConfig({})).toBeNull();
  expect(
    resolveReplyUsPublicConfig({
      ENVIRONMENT: 'production',
      REPLYUS_PUBLIC_CHANNEL_ID: 'bad/channel',
    })
  ).toBeNull();
  expect(
    resolveReplyUsPublicConfig({
      ENVIRONMENT: 'production',
      REPLYUS_PUBLIC_CHANNEL_ID: publicChannelId,
    })
  ).toEqual({
    deskOrigin: DEFAULT_REPLYUS_DESK_ORIGIN,
    channelId: publicChannelId,
  });

  expect(
    resolveReplyUsAppConfig({
      ENVIRONMENT: 'production',
      REPLYUS_APP_CHANNEL_ID: appChannelId,
      REPLYUS_APP_SIGNING_KEY: 'too-short',
    })
  ).toBeNull();
  expect(
    resolveReplyUsAppConfig({
      ENVIRONMENT: 'production',
      REPLYUS_APP_CHANNEL_ID: appChannelId,
      REPLYUS_APP_SIGNING_KEY: appSigningKey,
    })
  ).toEqual({
    deskOrigin: DEFAULT_REPLYUS_DESK_ORIGIN,
    channelId: appChannelId,
    signingKey: appSigningKey,
  });
});

test('mintReplyUsSessionToken creates an HS256 JWT matching ReplyUs verification rules', async () => {
  const now = new Date('2027-01-01T15:00:00.000Z');
  const token = await mintReplyUsSessionToken({
    userId: 'cust_synth_1',
    workspaceId: 'ws_synth_1',
    channelId: appChannelId,
    signingKey: appSigningKey,
    now,
  });
  const verified = await verifyHs256Jwt(token, appSigningKey);
  expect(verified.valid).toBe(true);
  expect(verified.header).toEqual({ alg: 'HS256' });
  expect(verified.payload).toEqual({
    sub: 'cust_synth_1',
    workspace: 'ws_synth_1',
    aud: appChannelId,
    iat: Math.floor(now.getTime() / 1000),
    exp: Math.floor(now.getTime() / 1000) + REPLYUS_JWT_TTL_SECONDS,
  });
  expect((verified.payload.exp as number) - (verified.payload.iat as number)).toBeLessThanOrEqual(
    600
  );
  expect((await verifyHs256Jwt(token, 'wrong-secret-0123456789abcdef')).valid).toBe(false);
});

test('GET /support serves localized FAQ without crypto jargon or unsupported promises, and fails closed when unconfigured', async () => {
  const h = await setupSupportHarness();
  try {
    for (const lang of ['en', 'es', 'pt', 'ar'] as const) {
      const res = await h.app.request(`/support?lang=${lang}`, {}, h.env);
      expect(res.status).toBe(200);
      expect(res.headers.get('x-frame-options')).toBe('DENY');
      expect(res.headers.get('referrer-policy')).toBe('no-referrer');
      expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
      expect(res.headers.get('content-security-policy')).not.toContain('replyus');
      const html = await res.text();
      expect(html).not.toContain('widget.js');
      expect(html).toContain(PRIVACY_CONTACT_EMAIL);
      expect(html).toContain('https://pasillo.link/privacy');
      const ticketPanel = html.match(/<section class="panel"[\s\S]*?<\/section>/)?.[0] ?? '';
      expect(ticketPanel).not.toContain(PRIVACY_CONTACT_EMAIL);
      expect(ticketPanel).not.toContain('mailto:');
      const visible = extractVisibleHtmlText(html);
      assertFiatCustomerCopy(visible);
      expect(visible).not.toMatch(
        /7\s*calendar\s*days|7\s*días|assigned\s+immediately|auto-assigned/i
      );
      for (const item of pasilloFaq(lang)) {
        expect(visible).toContain(item.question);
      }
    }
  } finally {
    h.close();
  }
});

test('GET /support embeds the ReplyUs public widget with scoped CSP only when configured with a valid origin', async () => {
  const h = await setupSupportHarness({
    envOverrides: {
      REPLYUS_PUBLIC_CHANNEL_ID: publicChannelId,
    },
  });
  try {
    const res = await h.app.request('/support?lang=es', {}, h.env);
    expect(res.status).toBe(200);
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain('script-src');
    expect(csp).toContain('https://desk.replyus.contact');
    expect(csp).toContain('connect-src');
    expect(csp).toContain('img-src');
    const html = await res.text();
    const ticketPanel = html.match(/<section class="panel"[\s\S]*?<\/section>/)?.[0] ?? '';
    expect(ticketPanel).not.toContain(PRIVACY_CONTACT_EMAIL);
    expect(ticketPanel).not.toContain('mailto:');
    expect(html).toContain('src="https://desk.replyus.contact/widget.js"');
    expect(html).toContain(`data-channel="${publicChannelId}"`);
    expect(html).toContain('data-name="Pasillo"');
    expect(html).toContain('data-locale="es"');
    expect(html).toContain('window.ReplyUs.open()');

    const badOriginRes = await h.app.request(
      '/support?lang=en',
      {},
      { ...h.env, REPLYUS_DESK_ORIGIN: 'http://desk.replyus.contact' }
    );
    expect(badOriginRes.status).toBe(200);
    expect(await badOriginRes.text()).not.toContain('widget.js');
  } finally {
    h.close();
  }
});

test('/v1/wallet/support enforces auth, origin checks, input validation, and fail-closed unconfigured behavior', async () => {
  let upstreamCalls = 0;
  const fetchImpl = Object.assign(
    async () => {
      upstreamCalls += 1;
      return Response.json({});
    },
    { preconnect() {} }
  ) as typeof fetch;

  const h = await setupSupportHarness({ fetchImpl });
  try {
    const unauth = await h.app.request('/v1/wallet/support', {}, h.env);
    expect(unauth.status).toBe(401);

    const wrongOrigin = await h.app.request(
      '/v1/wallet/support',
      {
        method: 'POST',
        headers: {
          cookie: h.cookie,
          origin: 'https://evil.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ id: crypto.randomUUID(), text: 'Hello' }),
      },
      h.env
    );
    expect(wrongOrigin.status).toBe(403);

    const getUnconfigured = await h.app.request(
      '/v1/wallet/support',
      { headers: { cookie: h.cookie } },
      h.env
    );
    expect(getUnconfigured.status).toBe(200);
    const getBody = (await getUnconfigured.json()) as {
      ok: boolean;
      privacyEmail: string;
      faq: unknown[];
      ticket: { status: string };
    };
    expect(getBody.ok).toBe(true);
    expect(getBody.privacyEmail).toBe(PRIVACY_CONTACT_EMAIL);
    expect(getBody.faq).toEqual([...pasilloFaq('es')]);
    expect(getBody.ticket).toEqual({ status: 'unconfigured' });

    const postUnconfigured = await h.app.request(
      '/v1/wallet/support',
      {
        method: 'POST',
        headers: {
          cookie: h.cookie,
          origin,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ id: crypto.randomUUID(), text: 'Need help with a transfer' }),
      },
      h.env
    );
    expect(postUnconfigured.status).toBe(503);
    expect(await postUnconfigured.json()).toEqual({ ok: false, code: 'SUPPORT_NOT_CONFIGURED' });

    for (const invalidBody of [
      { id: 'not-a-uuid', text: 'Hello' },
      { id: crypto.randomUUID(), text: '   ' },
      { id: crypto.randomUUID(), text: 'x'.repeat(2001) },
      { id: crypto.randomUUID(), text: 'Hello', extra: true },
    ]) {
      const bad = await h.app.request(
        '/v1/wallet/support',
        {
          method: 'POST',
          headers: { cookie: h.cookie, origin, 'content-type': 'application/json' },
          body: JSON.stringify(invalidBody),
        },
        {
          ...h.env,
          REPLYUS_APP_CHANNEL_ID: appChannelId,
          REPLYUS_APP_SIGNING_KEY: appSigningKey,
        }
      );
      expect(bad.status).toBe(400);
      expect(await bad.json()).toEqual({ ok: false, code: 'INVALID_SUPPORT_MESSAGE' });
    }

    expect(upstreamCalls).toBe(0);
  } finally {
    h.close();
  }
});

test('/v1/wallet/support proxies signed ReplyUs app calls without Origin header and surfaces transcript + upstream errors', async () => {
  const seenRequests: Array<{
    url: string;
    method: string;
    originHeader: string | null;
    body: Record<string, unknown>;
  }> = [];
  let nextStatus = 200;
  let nextPayload: unknown = {
    business: { name: 'Pasillo', accent: '#0f766e' },
    messages: [],
    handoff: false,
    checking: false,
    guides: [{ title: 'Passkeys', summary: 'Keep passkeys synced on your devices.' }],
  };

  const fetchImpl = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      seenRequests.push({
        url: String(input),
        method: init?.method ?? 'GET',
        originHeader: headers.get('origin'),
        body,
      });
      if (nextStatus !== 200) return new Response(null, { status: nextStatus });
      return Response.json(nextPayload, { status: 200 });
    },
    { preconnect() {} }
  ) as typeof fetch;

  const h = await setupSupportHarness({
    fetchImpl,
    envOverrides: {
      REPLYUS_APP_CHANNEL_ID: appChannelId,
      REPLYUS_APP_SIGNING_KEY: appSigningKey,
    },
  });
  try {
    const readRes = await h.app.request(
      '/v1/wallet/support?locale=en',
      { headers: { cookie: h.cookie } },
      h.env
    );
    expect(readRes.status).toBe(200);
    const readJson = (await readRes.json()) as {
      ok: boolean;
      faq: unknown[];
      ticket: { status: string; transcript?: { business: { name: string }; guides?: unknown[] } };
    };
    expect(readJson.ok).toBe(true);
    expect(readJson.faq).toEqual([...pasilloFaq('en')]);
    expect(readJson.ticket.status).toBe('ready');
    expect(readJson.ticket.transcript?.business.name).toBe('Pasillo');
    expect(readJson.ticket.transcript?.guides).toHaveLength(1);

    const firstCall = seenRequests[0]!;
    expect(firstCall.url).toBe(`https://desk.replyus.contact/api/widget/${appChannelId}`);
    expect(firstCall.method).toBe('POST');
    expect(firstCall.originHeader).toBeNull();
    expect(firstCall.body.guides).toBe(true);
    const firstJwt = await verifyHs256Jwt(String(firstCall.body.token), appSigningKey);
    expect(firstJwt.valid).toBe(true);
    expect(firstJwt.payload.sub).toBe(h.ids.customerId);
    expect(firstJwt.payload.workspace).toBe(h.ids.workspaceId);
    expect(firstJwt.payload.aud).toBe(appChannelId);

    const messageUuid = '11111111-2222-4333-8444-555555555555';
    nextPayload = {
      business: { name: 'Pasillo', accent: '#0f766e' },
      messages: [
        {
          id: 'msg_synth_1',
          role: 'customer',
          text: 'I need a person to check my receipt.',
          at: '2027-01-01T15:00:05.000Z',
        },
      ],
      handoff: true,
      checking: false,
    };
    const sendRes = await h.app.request(
      '/v1/wallet/support',
      {
        method: 'POST',
        headers: { cookie: h.cookie, origin, 'content-type': 'application/json' },
        body: JSON.stringify({
          id: messageUuid,
          text: '  I need a person to check my receipt.  ',
        }),
      },
      h.env
    );
    expect(sendRes.status).toBe(200);
    const sendJson = (await sendRes.json()) as {
      ok: boolean;
      ticket: {
        status: string;
        transcript: { handoff: boolean; messages: Array<{ text: string }> };
      };
    };
    expect(sendJson.ok).toBe(true);
    expect(sendJson.ticket.status).toBe('ready');
    expect(sendJson.ticket.transcript.handoff).toBe(true);
    expect(sendJson.ticket.transcript.messages[0]?.text).toBe(
      'I need a person to check my receipt.'
    );
    expect(seenRequests[1]?.originHeader).toBeNull();
    expect(seenRequests[1]?.body.message).toEqual({
      id: messageUuid,
      text: 'I need a person to check my receipt.',
    });

    nextStatus = 429;
    const rateLimited = await h.app.request(
      '/v1/wallet/support',
      {
        method: 'POST',
        headers: { cookie: h.cookie, origin, 'content-type': 'application/json' },
        body: JSON.stringify({ id: crypto.randomUUID(), text: 'Another message' }),
      },
      h.env
    );
    expect(rateLimited.status).toBe(429);
    expect(await rateLimited.json()).toEqual({ ok: false, code: 'SUPPORT_RATE_LIMITED' });

    nextStatus = 404;
    const channelGone = await h.app.request(
      '/v1/wallet/support',
      { headers: { cookie: h.cookie } },
      h.env
    );
    expect(channelGone.status).toBe(200);
    expect(((await channelGone.json()) as { ticket: unknown }).ticket).toEqual({
      status: 'unavailable',
      reason: 'channel_unavailable',
    });
  } finally {
    h.close();
  }
});
