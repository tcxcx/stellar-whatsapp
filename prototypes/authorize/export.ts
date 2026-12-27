import { qrScript } from './qr-script';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const source = (path: string) => readFileSync(join(import.meta.dir, path));
const read = (path: string) => source(path).toString('utf8');
const uri = (path: string) => {
  const ext = path.split('.').at(-1);
  const type = ext === 'woff2' ? 'font/woff2' : ext === 'svg' ? 'image/svg+xml' : 'image/' + ext;
  return `data:${type};base64,${source(path).toString('base64')}`;
};
const media = Object.fromEntries(
  [...new Bun.Glob('art/**/*.{webp,svg}').scanSync({ cwd: import.meta.dir })]
    .filter((path) => !['art/brand.svg', 'art/portrait.webp', 'art/landscape.webp'].includes(path))
    .map((path) => [path, uri(path)])
);
const licenses = ['fonts/bitcountsingle-OFL.txt', 'fonts/manrope-OFL.txt', 'art/icons-LICENSE.txt']
  .map(read)
  .join('\n');
const html = read('index.html')
  .replace(/<link rel="preload"[^>]+>/g, '')
  .replace(
    /<link rel="stylesheet" href="([^"]+)"\s*\/>/g,
    (_, path) =>
      '<style>' + read(path).replace(/fonts\/\w+\.woff2|art\/\w+\.webp/g, uri) + '</style>'
  )
  .replace(
    /<script src="([^"]+)"><\/script>/g,
    (_, path) => '<script>' + (path === 'qr.js' ? qrScript : read(path)) + '</script>'
  )
  .replace(
    '<body>',
    () => '<body><script>globalThis.pasilloArtwork=' + JSON.stringify(media) + '</script>'
  )
  .replace(/art\/mark\.png|art\/brand\.svg/g, uri)
  .replace('</body>', () => '<template id="licenses">' + licenses + '</template></body>');
await Bun.write(Bun.stdout, html);
