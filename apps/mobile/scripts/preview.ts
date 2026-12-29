/**
 * `bun scripts/preview.ts` plays the app's lava in a browser at http://127.0.0.1:4340.
 * It runs the drawing code the phone runs, so a change can be judged against the film without a build.
 * Add `?at=8.4` to hold one moment.
 */
import { dirname, join } from 'node:path';

const here = import.meta.dir;
const built = await Bun.build({
  entrypoints: [join(here, 'preview/page.ts')],
  target: 'browser',
  plugins: [
    {
      name: 'skia-on-the-web',
      setup(build) {
        build.onResolve({ filter: /^@shopify\/react-native-skia$/ }, () => ({
          path: join(here, 'preview/skia.ts'),
        }));
      },
    },
  ],
});
if (!built.success) throw new AggregateError(built.logs, 'The preview did not build');
const code = await built.outputs[0]!.text();
const skia = dirname(Bun.resolveSync('@shopify/react-native-skia/package.json', here));
const kit = dirname(Bun.resolveSync('canvaskit-wasm/bin/canvaskit.js', skia));

const html = `<!doctype html><meta charset="utf-8"><title>Pasillo lava</title>
<style>body{margin:0;background:#020107;display:grid;place-items:center;min-height:100vh}
canvas{display:block}</style>
<canvas id="c"></canvas><script src="/canvaskit.js"></script><script type="module">
const kit = await CanvasKitInit({ locateFile: (f) => '/' + f });
const c = document.getElementById('c');
const [w, h] = new URLSearchParams(location.search).get("scene") === "split" ? [402, 874] : [390, 1688];
Object.assign(c.style, { width: w + "px", height: h + "px" });
c.width = w * devicePixelRatio; c.height = h * devicePixelRatio;
const gpu = kit.MakeWebGLContext(kit.GetWebGLContext(c));
globalThis.page = { kit, gpu, surface: kit.MakeOnScreenGLSurface(gpu, c.width, c.height, kit.ColorSpace.SRGB) };
await import('/page.js');
document.title = 'ready';
</script>`;

const server = Bun.serve({
  port: Number(process.env.PORT ?? 4340),
  hostname: '127.0.0.1',
  fetch({ url }) {
    const { pathname } = new URL(url);
    if (pathname === '/') return new Response(html, { headers: { 'Content-Type': 'text/html' } });
    if (pathname === '/page.js')
      return new Response(code, { headers: { 'Content-Type': 'text/javascript' } });
    if (pathname === '/canvaskit.js' || pathname === '/canvaskit.wasm')
      return new Response(Bun.file(join(kit, pathname)));
    return new Response(null, { status: 404 });
  },
});
console.log(`Playing at ${server.url}`);
