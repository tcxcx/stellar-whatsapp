import { expect, test } from 'bun:test';
import { createD1HarnessStore, ensureD1Schema } from '@stellar-whatsapp/db';
import {
  signWhatsAppPayload,
  type WhatsAppInteractiveReplyPayload,
} from '@stellar-whatsapp/whatsapp';
import { createSqliteBackedD1Shim } from '../../../../packages/db/src/d1-test-shim';
import { createApiApp } from '../app';
import type { AvatarImages } from './avatar';

const origin = 'https://wallet.example';
const sender = '15550100001';
const peer = '15550100002';
const account = '500001234567';
const image = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAGUlEQVQokWMQk9tDEmIY1SA3GkpiwzVpAADygvABYXv+yQAAAABJRU5ErkJggg==',
  'base64'
);
const thumbnail = Buffer.from(
  'UklGRjoAAABXRUJQVlA4IC4AAACwAQCdASoQABAAAQAeJaACdLoABDAAAP77Lkv/hTX/hTX/hTX/CmvoUbKJfMAA',
  'base64'
);
const imageHash = Buffer.from(await crypto.subtle.digest('SHA-256', image)).toString('base64');
const media = { id: '16301234', mime_type: 'image/png', caption: '/avatar', sha256: imageHash };
const photo = { type: 'image', image: media };

async function fixture(images?: AvatarImages | null) {
  const { d1, close } = createSqliteBackedD1Shim();
  await ensureD1Schema(d1);
  const store = createD1HarnessStore(d1);
  await Promise.all(
    [sender, peer].map((phone, i) =>
      store.upsertCustomerWallet({
        customerId: 'user_' + i,
        workspaceId: 'personal_' + i,
        whatsappUserId: phone,
        displayName: 'Customer ' + i,
        locale: 'en',
        stellarNetwork: 'stellar-testnet',
        stellarAddress: 'address_' + i,
        stellarDeployed: true,
        arcNetwork: 'arc-testnet',
        arcAddress: '',
        arcDeployed: false,
        passkeyCredentialId: 'cred_' + i,
        passkeyPublicKeySpki: 'spki',
        passkeyRpId: 'wallet.example',
        passkeyCounter: 0,
        holdings: [],
      })
    )
  );
  const now = Date.parse('2026-12-23T23:58:09Z');
  const sent: WhatsAppInteractiveReplyPayload[] = [];
  const turns: string[] = [];
  const requests: Request[] = [];
  const downloads = {
    url: 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=' + media.id,
    redirect: '',
    contentType: 'image/png',
    body: image,
    output: thumbnail,
    metadata: {
      id: media.id,
      mime_type: media.mime_type,
      file_size: image.length,
      sha256: imageHash,
    },
  };
  const changes: string[] = [];
  const env = {
    DB: d1,
    PASILLO_WALLET_ORIGIN: origin,
    AUTH_SESSION_SECRET: crypto.randomUUID(),
    STELLAR_NETWORK: 'stellar-testnet',
    WALLET_EVENTS: {
      idFromName: (topic: string) => topic,
      get: (topic: unknown) => ({
        async fetch() {
          changes.push(String(topic));
          return new Response(null, { status: 204 });
        },
      }),
    },
    IMAGES:
      images === null
        ? undefined
        : (images ?? {
            input: (body: ReadableStream) => ({
              transform: () => ({
                output: async () => {
                  await new Response(body).arrayBuffer();
                  return {
                    response: () =>
                      new Response(downloads.output, { headers: { 'content-type': 'image/webp' } }),
                  };
                },
              }),
            }),
          }),
  };
  function makeApp() {
    return createApiApp({
      now: () => new Date(now),
      liveRpc: false,
      adapterConfig: {
        whatsappAppSecret: 'signed',
        whatsappAccessToken: 'private',
        whatsappPhoneNumberId: account,
      },
      async sendWhatsAppReplyImpl(payload) {
        sent.push(payload);
        return { ok: true, status: 200, responseBody: {} };
      },
      async runTurn(input) {
        turns.push(input.message);
        return { text: 'ok' };
      },
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        requests.push(request);
        if (new URL(request.url).hostname === 'graph.facebook.com')
          return Response.json({ ...downloads.metadata, url: downloads.url });
        if (downloads.redirect) return Response.redirect(downloads.redirect);
        return new Response(downloads.body, { headers: { 'content-type': downloads.contentType } });
      }) as typeof fetch,
    });
  }
  let app = makeApp();
  async function send(
    message: Record<string, unknown>,
    options: { from?: string; secret?: string; secondsAgo?: number; phoneId?: string } = {}
  ) {
    const body = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: { phone_number_id: options.phoneId ?? account },
                messages: [
                  {
                    from: options.from ?? sender,
                    id: 'wamid.' + crypto.randomUUID(),
                    timestamp: String(now / 1000 - (options.secondsAgo ?? 0)),
                    ...message,
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    return app.request(
      '/v1/channels/whatsapp/webhook',
      {
        method: 'POST',
        body,
        headers: {
          'x-hub-signature-256': await signWhatsAppPayload(body, options.secret ?? 'signed'),
          'content-type': 'application/json',
        },
      },
      env
    );
  }
  async function signIn(from: string) {
    await send({ type: 'text', text: { body: 'Pasillo login en' } }, { from });
    const code = sent.at(-1)?.text?.body.match(/[0-9A-F]{16}/)?.[0];
    const response = await app.request(
      origin + '/v1/wallet/session',
      {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ code }),
      },
      env
    );
    expect(response.status).toBe(200);
    return response.headers.get('set-cookie')!.split(';')[0]!;
  }
  const read = (cookie: string, path: string) =>
    app.request(origin + path, { headers: { cookie } }, env);
  async function view(cookie: string) {
    const response = await read(cookie, '/v1/wallet/overview');
    expect(response.status).toBe(200);
    return (await response.json()) as {
      profile: { avatarUrl: string | null };
      contacts: Array<{ id: string; avatarUrl: string | null }>;
    };
  }
  const action = (cookie: string, body: unknown) =>
    app.request(
      origin + '/v1/wallet/actions',
      {
        method: 'POST',
        headers: {
          origin,
          cookie,
          'content-type': 'application/json',
          'idempotency-key': crypto.randomUUID(),
        },
        body: JSON.stringify(body),
      },
      env
    );
  return {
    send,
    signIn,
    read,
    view,
    action,
    sent,
    turns,
    requests,
    downloads,
    changes,
    restart: () => {
      app = makeApp();
    },
    [Symbol.dispose]: close,
  };
}

test('an explicit signed WhatsApp photo produces a private wallet thumbnail without an AI turn', async () => {
  using f = await fixture();
  const owner = await f.signIn(sender);
  expect((await f.view(owner)).profile.avatarUrl).toBeNull();
  const response = await f.send(photo);
  expect(response.status).toBe(200);
  expect(f.turns).toEqual([]);
  const link = (await f.view(owner)).profile.avatarUrl;
  expect(link).toMatch(/^\/v1\/wallet\/avatars\/me\?v=/);
  expect(f.requests).toHaveLength(2);
  expect(new URL(f.requests[0]!.url).searchParams.get('phone_number_id')).toBe(account);
  expect(f.requests.map((r) => r.headers.get('authorization'))).toEqual([
    'Bearer private',
    'Bearer private',
  ]);
  expect((await f.read('', link!)).status).toBe(401);
  const received = await f.read(owner, link!);
  expect(received.headers.get('content-type')).toBe('image/webp');
  expect(received.headers.get('cache-control')).toContain('no-store');
  expect(Buffer.from(await received.arrayBuffer())).toEqual(thumbnail);
  expect(await response.text()).not.toContain('lookaside.');
});

test('contact avatars require reciprocal saved contacts and disappear for old links when a user removes a photo or contact', async () => {
  using f = await fixture();
  const owner = await f.signIn(sender);
  const viewer = await f.signIn(peer);
  await f.send(photo, { secondsAgo: 10 });
  expect(
    (await f.action(viewer, { kind: 'save_contact', phone: '+' + sender, name: 'My friend' }))
      .status
  ).toBe(200);
  const oneWay = (await f.view(viewer)).contacts[0]!;
  expect(oneWay.avatarUrl).toBeNull();
  expect((await f.read(viewer, '/v1/wallet/avatars/' + oneWay.id)).status).toBe(404);
  expect(
    (await f.action(owner, { kind: 'save_contact', phone: '+' + peer, name: 'My friend' })).status
  ).toBe(200);
  const twoWay = (await f.view(viewer)).contacts[0]!;
  expect(twoWay.avatarUrl).toContain('/v1/wallet/avatars/' + oneWay.id);
  expect((await f.read(viewer, twoWay.avatarUrl!)).status).toBe(200);
  expect((await f.read(owner, twoWay.avatarUrl!)).status).toBe(404);
  const saved = (await f.view(owner)).contacts[0]!;
  expect((await f.action(owner, { kind: 'remove_contact', id: saved.id })).status).toBe(200);
  expect((await f.read(viewer, twoWay.avatarUrl!)).status).toBe(404);
  await f.action(owner, { kind: 'save_contact', phone: peer, name: 'Reconnected' });
  const old = (await f.view(owner)).profile.avatarUrl!;
  await f.send({ type: 'text', text: { body: '/avatar remove' } }, { secondsAgo: 5 });
  expect((await f.view(owner)).profile.avatarUrl).toBeNull();
  expect((await f.view(viewer)).contacts[0]!.avatarUrl).toBeNull();
  expect((await f.read(owner, old)).status).toBe(404);
  expect((await f.read(viewer, twoWay.avatarUrl!)).status).toBe(404);
  f.restart();
  await f.send(photo, { secondsAgo: 10 });
  expect((await f.view(owner)).profile.avatarUrl).toBeNull();
  expect(f.requests).toHaveLength(2);
  await f.send(photo);
  expect((await f.view(owner)).profile.avatarUrl).not.toBe(old);
  expect((await f.read(viewer, twoWay.avatarUrl!)).status).toBe(404);
  expect((await f.read(viewer, (await f.view(viewer)).contacts[0]!.avatarUrl!)).status).toBe(200);
  expect(f.turns).toEqual([]);
});

test('photo events only wake the owner and mutual contacts and replaying across isolates causes no notification', async () => {
  using f = await fixture();
  const owner = await f.signIn(sender);
  const viewer = await f.signIn(peer);
  await f.action(viewer, { kind: 'save_contact', phone: sender, name: 'Friend' });
  f.changes.length = 0;
  const body = { ...photo, id: 'wamid.image-first' };
  await f.send(body, { secondsAgo: 9 });
  expect(f.changes).toHaveLength(1);
  const ownerRoom = f.changes[0]!;
  f.changes.length = 0;
  await f.action(owner, { kind: 'save_contact', phone: peer, name: 'Friend' });
  expect(f.changes).toHaveLength(2);
  expect(f.changes).toContain(ownerRoom);
  const rooms = new Set(f.changes);
  expect(rooms.size).toBe(2);
  f.changes.length = 0;
  f.restart();
  await f.send(body, { secondsAgo: 9 });
  expect(f.requests).toHaveLength(2);
  expect(f.changes).toEqual([]);
  const remove = { type: 'text', text: { body: '/avatar remove' } };
  await f.send(remove, { secondsAgo: 7 });
  expect(new Set(f.changes)).toEqual(rooms);
  f.changes.length = 0;
  await f.send(photo, { secondsAgo: 7 });
  expect(f.changes).toEqual([]);
  await f.send(photo, { secondsAgo: 4 });
  expect(new Set(f.changes)).toEqual(rooms);
  f.changes.length = 0;
  const first = (await f.view(owner)).contacts[0]!;
  await f.action(owner, { kind: 'remove_contact', id: first.id });
  expect(new Set(f.changes)).toEqual(rooms);
  f.changes.length = 0;
  await f.send(remove);
  expect(f.changes).toEqual([ownerRoom]);
});

test('signed photos enforce the configured account, exact opt-in, forwarded flag and integrity before modifying a wallet', async () => {
  using f = await fixture();
  const owner = await f.signIn(sender);
  expect((await f.send(photo, { secret: 'unsigned' })).status).toBe(401);
  await f.send(photo, { phoneId: '99999' });
  await f.send(photo, { from: '15550100003' });
  await f.send({ ...photo, context: { forwarded: true } });
  await f.send({ ...photo, image: { ...media, caption: '/avatar change somebody else' } });
  await f.send({ ...photo, image: { ...media, mime_type: 'image/svg+xml' } });
  await f.send({ ...photo, image: { ...media, id: '../messages' } });
  await f.send({ ...photo, image: { ...media, sha256: '' } });
  expect(f.requests).toEqual([]);
  expect(f.turns).toEqual([]);
  expect((await f.view(owner)).profile.avatarUrl).toBeNull();
  await f.send(photo, { secondsAgo: 8 });
  const saved = (await f.view(owner)).profile.avatarUrl;
  expect(saved).toBeTruthy();
  const cdn = f.downloads.url;
  f.downloads.url = 'https://lookaside.fbsbx.com.bad.example/file';
  await f.send(photo);
  expect(f.requests).toHaveLength(3);
  f.downloads.url = cdn;
  f.downloads.redirect = 'https://bad.example/file';
  await f.send(photo);
  expect(f.requests).toHaveLength(5);
  f.downloads.redirect = '';
  f.downloads.metadata.file_size = 5_000_001;
  await f.send(photo);
  expect(f.requests).toHaveLength(6);
  f.downloads.metadata.file_size = image.length;
  f.downloads.metadata.id = '987';
  await f.send(photo);
  expect(f.requests).toHaveLength(7);
  f.downloads.metadata.id = media.id;
  f.downloads.body = Buffer.alloc(5_000_001);
  await f.send(photo);
  f.downloads.body = Buffer.from(image);
  f.downloads.body[40] = 0;
  await f.send(photo);
  f.downloads.body = image;
  f.downloads.contentType = 'text/html';
  await f.send(photo);
  expect((await f.view(owner)).profile.avatarUrl).toEqual(saved);
  f.downloads.contentType = 'image/png';
  f.downloads.output = Buffer.concat([thumbnail, Buffer.from('EXIF')]);
  await f.send(photo);
  expect((await f.view(owner)).profile.avatarUrl).toEqual(saved);
  expect(
    f.requests.every((r) =>
      ['graph.facebook.com', 'lookaside.fbsbx.com'].includes(new URL(r.url).hostname)
    )
  ).toBe(true);
  expect(f.turns).toEqual([]);
});

test('local Cloudflare Images resizes and removes EXIF before a wallet sees a JPEG or transparent PNG upload', async () => {
  const wrangler = Bun.resolveSync('wrangler', import.meta.dir);
  const runtime = Bun.resolveSync('miniflare', wrangler);
  const { Miniflare, convertV4MiniflareOptions } = await import(runtime);
  const { default: sharp } = await import(Bun.resolveSync('sharp', runtime));
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      cf: false,
      script: 'export default {fetch(){return new Response(null)}}',
      compatibilityDate: '2026-03-01',
      images: { binding: 'IMAGES' },
    })
  );
  try {
    using f = await fixture(await mf.getImagesBinding('IMAGES'));
    const owner = await f.signIn(sender);
    const source = sharp({
      create: {
        width: 800,
        height: 335,
        channels: 4,
        background: { r: 26, g: 24, b: 110, alpha: 0.5 },
      },
    }).withExif({ IFD0: { Copyright: 'private_fixture_label' } });
    async function verify(mime: 'image/jpeg' | 'image/png') {
      const raw = await (
        mime === 'image/jpeg' ? source.clone().jpeg() : source.clone().png()
      ).toBuffer();
      expect(raw.includes('private_fixture_label')).toBe(true);
      const sha256 = Buffer.from(await crypto.subtle.digest('SHA-256', raw)).toString('base64');
      const input = { ...media, mime_type: mime, sha256 };
      f.downloads.metadata = { ...input, file_size: raw.length };
      f.downloads.body = raw;
      f.downloads.contentType = mime;
      await f.send({ type: 'image', image: input }, { secondsAgo: mime === 'image/jpeg' ? 5 : 0 });
      const link = (await f.view(owner)).profile.avatarUrl;
      expect(link).toBeTruthy();
      const response = await f.read(owner, link!);
      const bytes = Buffer.from(await response.arrayBuffer());
      expect(bytes.includes('private_fixture_label')).toBe(false);
      const metadata = await sharp(bytes).metadata();
      expect(metadata).toMatchObject({ format: 'webp', width: 256, height: 256 });
      expect(metadata.exif).toBeUndefined();
      if (mime === 'image/png') expect(metadata.hasAlpha).toBe(true);
    }
    await verify('image/jpeg');
    await verify('image/png');
  } finally {
    await mf.dispose();
  }
});

test('without the image service an upload fails before downloading private content', async () => {
  using f = await fixture(null);
  const owner = await f.signIn(sender);
  await f.send(photo);
  expect((await f.view(owner)).profile.avatarUrl).toBeNull();
  expect(f.requests).toHaveLength(0);
  expect(f.turns).toEqual([]);
  expect(f.sent.at(-1)?.text?.body).toContain('Couldn’t save');
});

test('a newer signed removal wins while an older upload is still being processed', async () => {
  let processing!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    processing = resolve;
  });
  const resume = new Promise<void>((resolve) => {
    release = resolve;
  });
  using f = await fixture({
    input: () => ({
      transform: () => ({
        output: async () => {
          processing();
          await resume;
          return {
            response: () => new Response(thumbnail, { headers: { 'content-type': 'image/webp' } }),
          };
        },
      }),
    }),
  });
  const owner = await f.signIn(sender);
  const viewer = await f.signIn(peer);
  await f.action(viewer, { kind: 'save_contact', phone: sender, name: 'Friend' });
  await f.action(owner, { kind: 'save_contact', phone: peer, name: 'Friend' });
  f.changes.length = 0;
  const processingPhoto = f.send(photo, { secondsAgo: 1 });
  await started;
  try {
    f.restart();
    await f.send({ type: 'text', text: { body: '/avatar remove' } });
  } finally {
    release();
  }
  await processingPhoto;
  expect((await f.view(owner)).profile.avatarUrl).toBeNull();
  expect((await f.view(viewer)).contacts[0]!.avatarUrl).toBeNull();
  expect(f.changes).toHaveLength(2);
});

test('copying bidirectional profile instructions works, and typos do not expose a photo to recognition', async () => {
  using f = await fixture();
  const owner = await f.signIn(sender);
  await f.send({ ...photo, image: { ...media, caption: '/avatar.' } }, { secondsAgo: 8 });
  expect(f.turns).toEqual([]);
  expect(f.requests).toEqual([]);
  await f.send(
    { ...photo, image: { ...media, caption: '\u2066/avatar\u2069' } },
    { secondsAgo: 7 }
  );
  expect((await f.view(owner)).profile.avatarUrl).toBeTruthy();
  await f.send({ type: 'text', text: { body: '\u2066/avatar remove\u2069' } });
  expect((await f.view(owner)).profile.avatarUrl).toBeNull();
  expect(f.turns).toEqual([]);
});
