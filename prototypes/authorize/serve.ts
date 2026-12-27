import { qrScript } from './qr-script';
const files = new Set(
  new Bun.Glob('**/*.{html,js,css,woff2,webp,svg,png}').scanSync({ cwd: import.meta.dir })
);
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: Number(process.env.PORT || 4217),
  fetch(req) {
    const path = new URL(req.url).pathname.slice(1) || 'index.html';
    if (path === 'qr.js')
      return new Response(qrScript, { headers: { 'Content-Type': 'text/javascript' } });
    if (!files.has(path)) return new Response(null, { status: 404 });
    return new Response(Bun.file(import.meta.dir + '/' + path), {
      headers: { 'Cache-Control': 'no-store' },
    });
  },
});
console.log(server.url.href);
