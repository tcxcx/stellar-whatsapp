import { launchMedia, render } from './export';

const file = Bun.argv[2];
const html = file ? Bun.file(file) : render();
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: Number(Bun.env.PASILLO_PORT || 4219),
  fetch(req) {
    const { pathname } = new URL(req.url);
    const clip = launchMedia.find((name) => pathname === '/wallet/media/' + name);
    if (clip)
      return new Response(Bun.file(import.meta.dir + '/../../apps/web/public/brand/' + clip));
    if (!['/', '/wallet/', '/wallet'].includes(pathname))
      return new Response(null, { status: 404 });
    return new Response(html, {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Frame-Options': 'DENY',
        'Content-Security-Policy': "frame-ancestors 'none'",
      },
    });
  },
});
console.log('Pasillo Wallet · static files', server.url.href);
