import { expect, test } from 'bun:test';
import { content, supportedCurrencies } from './content';
import { printedNotes } from '../../apps/api/src/wallet/currency-art';
import { getCanonicalArcRegistry, isStableFxAsset } from '../../apps/api/src/fx/stablefx/registry';
import { render } from './export';
import { serveLanding } from './serve';
import { messageUrl } from './wallet/messages';

test('each language sends a separate editable request to the same WhatsApp conversation', () => {
  for (const [lang, { entry }] of Object.entries(content)) {
    const configured = '15550101234';
    const contact = new URL(messageUrl(configured, entry.menu.text)!);
    expect(contact.pathname).toBe('/' + configured);
    expect(contact.origin).toBe('https://wa.me');
    expect(entry.login.text).toBe('Pasillo login ' + lang);
    expect(entry.logout.text).toBe('Pasillo logout ' + lang);
    expect(entry.merchant.text).toContain('QR');
    expect(entry.moneygram.text).toContain('MoneyGram');
    const messages = new Set<string>();
    for (const { text } of Object.values(entry)) {
      const url = new URL(messageUrl(configured, text)!);
      expect(url.origin === contact.origin && url.pathname === contact.pathname).toBe(true);
      expect(url.searchParams.get('text') === text).toBe(true);
      messages.add(text);
    }
    expect(messages.size).toBe(Object.keys(entry).length);
  }
});

test('no chat destination is embedded when the public number is unavailable or invalid', () => {
  for (const wrong of [null, '', '0746123456', '4433445566@elsewhere', 'tel:12345']) {
    expect(messageUrl(wrong, 'Hello')).toBeNull();
  }
  const html = render();
  expect(/wa\.me\/\d{7,}/.test(html)).toBe(false);
  expect(html).toContain('/v1/pasillo/config');
});

test('the wallet export has no sample funds, sample QR or simulated actions', () => {
  const html = render();
  for (const example of [
    'Pasillo merchant demo',
    'Open demo wallet',
    'Abrir billetera de prueba',
    'Simular un envío',
    '$8,450.75',
    'data-demo=',
  ]) {
    expect(html.includes(example)).toBe(false);
  }
  expect(html.includes('/v1/wallet/session')).toBe(true);
});

test('both launch films have posters and can start from the first 64 bytes', async () => {
  const server = serveLanding(0);
  try {
    for (const name of ['launch-v1', 'launch-v1-magnetic']) {
      const media = new URL('/wallet/media/' + name, server.url).href;
      const poster = await fetch(media + '.webp');
      expect(poster.status).toBe(200);
      expect(poster.headers.get('content-type')).toContain('image/webp');
      await poster.arrayBuffer();
      const start = await fetch(media + '.mp4', { headers: { range: 'bytes=0-63' } });
      expect(start.status).toBe(206);
      expect(start.headers.get('content-type')).toContain('video/mp4');
      expect(start.headers.get('content-range')).toMatch(/^bytes 0-63\/\d+$/);
      expect(await start.text()).toMatch(/ftyp.*moov/s);
    }
  } finally {
    server.stop(true);
  }
});

test('each wallet page loads its own verified script and the shared stylesheet', () => {
  const files = new Map<string, string>();
  const html = render(true, (name, body) => files.set(name, body));
  const hash = (body: string) => new Bun.CryptoHasher('sha256').update(body).digest('base64');
  expect([...files.keys()].sort()).toEqual(['app.css', 'app.js', 'phone.html', 'phone.js']);
  for (const [page, script] of [
    [html, 'app.js'],
    [files.get('phone.html')!, 'phone.js'],
  ] as const) {
    const named = page.matchAll(/="\/wallet\/([^?"]+)\?[^"]+" integrity="sha256-([^"]+)"/g);
    expect(Array.from(named, ([, name, digest]) => [name, digest])).toEqual([
      ['app.css', hash(files.get('app.css')!)],
      [script, hash(files.get(script)!)],
    ]);
  }
});

for (const currency of ['USD', 'EUR']) {
  test(currency + ' can be opened as a standalone 3D model', async () => {
    const bytes = await Bun.file(import.meta.dir + '/coins/' + currency + '.glb').arrayBuffer();
    const header = new DataView(bytes);
    expect(header.getUint32(0, false)).toBe(0x676c5446);
    expect(header.getUint32(4, true)).toBe(2);
    expect(header.getUint32(8, true)).toBe(bytes.byteLength);
    const model = JSON.parse(
      new TextDecoder().decode(bytes.slice(20, 20 + header.getUint32(12, true)))
    );
    expect(model.scenes[model.scene].nodes.length).toBeGreaterThan(0);
    expect(model.meshes[0].primitives[0].attributes.POSITION).toBeNumber();
    expect(model.buffers[0].uri).toBeUndefined();
  });
}

test('every Arc currency offered by either chain has a unique banknote and flag in the wallet export', async () => {
  const data = new Map<string, string>();
  render(true, (name, body) => data.set(name, String(body)));
  const html = [...data.values()].join('');
  const currencies = new Set(
    ([5042002, 5042] as const).flatMap((chain) =>
      getCanonicalArcRegistry(chain)
        .assetList.filter((asset) => isStableFxAsset(asset.symbol))
        .map((asset) => asset.currency)
    )
  );
  expect(new Set(Object.values(printedNotes).map(([note]) => note)).size).toBe(
    Object.keys(printedNotes).length
  );
  for (const code of [...currencies, 'EC', 'SV']) {
    const pair = printedNotes[code as keyof typeof printedNotes];
    expect(pair[1]).toBeTruthy();
    expect(
      html.includes(
        'data:image/svg+xml;base64,' +
          Buffer.from(
            await Bun.file(
              new URL('../authorize/art/flags/' + pair[1] + '.svg', import.meta.url)
            ).arrayBuffer()
          ).toString('base64')
      )
    ).toBe(true);
    expect(
      html.includes(
        'data:image/webp;base64,' +
          Buffer.from(
            await Bun.file(
              new URL('../authorize/art/previews/' + pair[0] + '.webp', import.meta.url)
            ).arrayBuffer()
          ).toString('base64')
      )
    ).toBe(true);
    expect(html.includes('/wallet/banknotes/' + code + '.webp')).toBe(true);
  }
});

test('the landing page lists every currency the exchange engine supports, and no others', () => {
  const engine = new Set(
    ([5042002, 5042] as const).flatMap((chain) =>
      getCanonicalArcRegistry(chain)
        .assetList.filter((asset) => isStableFxAsset(asset.symbol))
        .map((asset) => asset.currency)
    )
  );
  expect([...supportedCurrencies].sort()).toEqual([...engine].sort());
  for (const { scenes } of Object.values(content))
    expect(scenes.swap.title).toContain(String(engine.size));
});
