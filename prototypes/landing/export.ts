import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { recurringHandler } from '../../scripts/check-event-driven';
import { printedNotes, currencyArt } from '../../apps/api/src/wallet/currency-art';
import { content, supportedCurrencies } from './content';

const read = (file: string) => readFileSync(join(import.meta.dir, file));
const asset = (file: string, mime = 'image/webp') =>
  `data:${mime};base64,${read(file).toString('base64')}`;
const json = (value: unknown) => JSON.stringify(value).replaceAll('<', '\\u003c');
const shared = '../authorize/';
const web = join(import.meta.dir, '../../apps/web');
export const webDependencies: Bun.BunPlugin = {
  name: 'web-dependencies',
  setup(build) {
    build.onResolve(
      { filter: /^(react(-dom)?(\/.+)?|@stellar-whatsapp\/ui\/(json-render|landing))$/ },
      (args) => ({ path: Bun.resolveSync(args.path, web) })
    );
  },
};
async function bundle(file: string) {
  const { success, logs, outputs } = await Bun.build({
    entrypoints: [join(import.meta.dir, 'wallet', file)],
    target: 'browser',
    format: 'iife',
    minify: true,
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    plugins: [webDependencies],
  });
  if (!success) throw new AggregateError(logs, 'Wallet build failed: ' + file);
  const script = outputs.find((file) => file.path.endsWith('.js'));
  if (!script) throw new Error('Missing wallet script: ' + file);
  return {
    script: (await script.text()).replace(/<\/script/gi, '<\\/script'),
    styles: outputs.find((file) => file.path.endsWith('.css')),
  };
}
const [{ script: client, styles }, { script: phoneClient }] = await Promise.all([
  bundle('client.ts'),
  bundle('phone.ts'),
]);
if (!styles) throw new Error('Missing landing styles');
const landingStyles = await styles.text();
const brand = '../../apps/web/public/brand/';

export const launchMedia = [
  'launch-v1.mp4',
  'launch-v1.webp',
  'launch-v1-magnetic.mp4',
  'launch-v1-magnetic.webp',
];

const publicIcons = [
  'favicon.ico',
  'favicon-16.png',
  'favicon-32.png',
  'favicon-48.png',
  'favicon-64.png',
  'apple-touch-icon.png',
  'icon-192.png',
  'icon-512.png',
];
const media = {
  ...Object.fromEntries(launchMedia.map((file) => [file, brand + file])),
  'brand.svg': shared + 'art/brand.svg',
  'share.png': brand + 'share.png',
  'whatsapp.svg': 'whatsapp.svg',
  'moneygram.svg': 'moneygram.svg',
  'evening.webp': brand + 'evening.webp',
  'ridge.webp': 'ridge.webp',
  ...Object.fromEntries(
    Object.keys(content).flatMap((lang) =>
      ['mp4', 'png'].map((ext) => {
        const file = 'first-' + lang + '.' + ext;
        return [file, brand + file];
      })
    )
  ),
  ...Object.fromEntries(
    ['valley', 'crags', 'foil'].map((name) => [name + '.webp', shared + 'art/' + name + '.webp'])
  ),
};
export function render(splitAssets = false, emit?: (file: string, content: string) => void) {
  const photo = (path: string, mime?: string) =>
    splitAssets ? '/wallet/media/' + path : asset((media as Record<string, string>)[path]!, mime);
  const notes = Object.fromEntries(
    Object.entries(printedNotes).map(([currency, [file, region]]) => [
      currency,
      {
        note: splitAssets ? currencyArt(currency)!.note : asset(shared + 'art/' + file + '.webp'),
        preview: asset(shared + 'art/previews/' + file + '.webp'),
        flag: region ? asset(shared + 'art/flags/' + region + '.svg', 'image/svg+xml') : null,
      },
    ])
  );
  const films = Object.fromEntries(
    Object.entries(content).map(([lang]) => [
      lang,
      {
        video: photo('first-' + lang + '.mp4', 'video/mp4'),
        poster: photo('first-' + lang + '.png', 'image/png'),
      },
    ])
  );
  const networks = {
    whatsapp: read('whatsapp.svg').toString(),
    moneygram: photo('moneygram.svg', 'image/svg+xml'),
  };
  const site = {
    content,
    currencies: supportedCurrencies,
    films,
    portrait: photo('evening.webp'),
    ridge: photo('ridge.webp'),
    ...networks,
  };
  const art = Object.fromEntries(
    ['valley', 'crags', 'foil'].map((id) => [id, photo(id + '.webp')])
  );
  const fonts = read(shared + 'fonts.css')
    .toString()
    .replace(/fonts\/\w+\.woff2/g, (p) =>
      splitAssets ? '/wallet/' + p : asset(shared + p, 'font/woff2')
    );
  const license = [
    brand + 'whatsapp-LICENSE.txt',
    shared + 'fonts/manrope-OFL.txt',
    shared + 'fonts/bitcountsingle-OFL.txt',
    shared + 'art/icons-LICENSE.txt',
  ]
    .map(read)
    .join('\n');
  const walletParts = `
  const params=new URLSearchParams(location.search);
  const lessMotion=()=>params.get('reducedMotion')==='1'||matchMedia('(prefers-reduced-motion:reduce)').matches;
  const walletArt=${json(notes)};
  ${read(shared + 'icons.js')}
  ${read(shared + 'flight.js')}
  ${read('marks.js')}`;
  const code = `
  ${walletParts}
  const brand='<img class="brand" src="${photo('brand.svg', 'image/svg+xml')}" alt="Pasillo">';
  const art=${json(art)}, artwork=id=>art[id];
  ${read(shared + 'journey.js')}
  ${read('coins/scene.js')}
  ${client};
  ${read('site.js')}
  window.pasilloSite=window.mountLanding(${json(site)});
  ${read('contrast.js')}
  journey.setView('journey');
  window.pasilloSite.change();
  `;
  const pages = Object.fromEntries(
    Object.entries(content).map(([lang, { dir, openMenu, entry }]) => [
      lang,
      { dir, openMenu, entry },
    ])
  );
  const phoneCode = `
  ${walletParts}
  const marks=marksOf(${json(networks)}), pages=${json(pages)};
  ${phoneClient};
  `;
  const digest = (input: string) => new Bun.CryptoHasher('sha256').update(input).digest('base64');
  const blocked = recurringHandler(code) ?? recurringHandler(phoneCode);
  if (blocked) throw Error('Recurring status checks are disabled in the wallet. Found ' + blocked);
  const hash = digest(code);
  const css =
    fonts +
    read('shell.css') +
    read(shared + 'journey.css') +
    read('site.css') +
    landingStyles +
    read('wallet.css') +
    read('wallet/app.css');
  const styleHash = digest(css);
  const assetUrl = (name: string, integrity: string) =>
    '/wallet/' + name + '?v=' + encodeURIComponent(integrity);
  const scriptPolicy = emit ? "'self'" : "'sha256-" + hash + "'";
  const stylesheet = emit
    ? '<link rel="stylesheet" href="' +
      assetUrl('app.css', styleHash) +
      '" integrity="sha256-' +
      styleHash +
      '">'
    : '<style>' + css + '</style>';
  const load = (name: string, integrity: string) =>
    '<script src="' +
    assetUrl(name, integrity) +
    '" integrity="sha256-' +
    integrity +
    '"></script>';
  const run = emit ? load('app.js', hash) : '<script>' + code + '</script>';
  emit?.('app.js', code);
  emit?.('app.css', css);
  emit?.('phone.js', phoneCode);
  emit?.(
    'phone.html',
    `<!doctype html>
  <html lang="es"><head><meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,viewport-fit=cover">
  <meta name="color-scheme" content="dark">
  <meta name="referrer" content="no-referrer">
  <title>Pasillo</title>
  ${stylesheet}</head>
  <body>
  <dialog id="account" aria-labelledby="account-title"></dialog>
  ${load('phone.js', digest(phoneCode))}</body></html>`
  );
  return `<!doctype html>
  <html lang="es"><head><meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="script-src ${scriptPolicy}; object-src 'none'; base-uri 'none'">
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
  <meta name="theme-color" content="#0b0719">
  <meta name="referrer" content="no-referrer">
  <title>Pasillo · Envía dinero por WhatsApp</title>
  <meta name="description" content="${content.es.intro}">
  ${splitAssets ? '<link rel="icon" href="/favicon.ico" sizes="any"><link rel="icon" href="/favicon-16.png" sizes="16x16"><link rel="icon" href="/favicon-32.png" sizes="32x32"><link rel="icon" href="/favicon-48.png" sizes="48x48"><link rel="icon" href="/favicon-64.png" sizes="64x64"><link rel="apple-touch-icon" href="/apple-touch-icon.png" sizes="180x180">' : '<link rel="icon" href="' + asset(shared + 'art/mark.png', 'image/png') + '">'}
  ${stylesheet}</head>
  <body data-view="journey">
  <div id="vista" aria-hidden="true"></div><div id="tour"></div>
  <dialog id="account" aria-labelledby="account-title"></dialog>
  <noscript>Activa JavaScript para usar tu billetera de Pasillo.</noscript>
  <template id="licenses">${license}</template>
  ${run}</body></html>`;
}

if (import.meta.main) {
  const [mode, publicDir = join(import.meta.dir, '../../apps/api/public')] = Bun.argv.slice(2);
  const split = mode === '--assets';
  const outputDir = join(publicDir, 'wallet');
  if (split) {
    const copy = (to: string, from: string) =>
      Bun.write(join(outputDir, to), read(from), { createPath: true });
    await Promise.all([
      ...Object.entries(printedNotes).map(([code, [file]]) =>
        copy('banknotes/' + code + '.webp', shared + 'art/' + file + '.webp')
      ),
      ...Object.entries(printedNotes).flatMap(([code, [, region]]) =>
        region ? [copy('banknotes/' + code + '.svg', shared + 'art/flags/' + region + '.svg')] : []
      ),
      ...Object.entries(media).map(([file, source]) => copy('media/' + file, source)),
      ...publicIcons.map((name) => copy('../' + name, '../../apps/web/public/' + name)),
      ...['manrope.woff2', 'bitcountsingle.woff2'].map((file) =>
        copy('fonts/' + file, shared + 'fonts/' + file)
      ),
      copy('flight.js', shared + 'flight.js'),
    ]);
  }
  const parts: Promise<number>[] = [];
  const shell = render(
    split,
    split
      ? (file, content) => {
          parts.push(Bun.write(join(outputDir, file), content));
        }
      : undefined
  );
  await Promise.all(parts);
  await Bun.write(split ? join(outputDir, 'index.html') : Bun.stdout, shell);
}
