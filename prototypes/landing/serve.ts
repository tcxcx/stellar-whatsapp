import { launchMedia, render } from './export';

export function serveLanding(port: number, file?: string) {
  const html = file ? Bun.file(file) : render();
  return Bun.serve({
    hostname: '127.0.0.1',
    port,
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
}

if (import.meta.main) {
  const server = serveLanding(Number(Bun.env.PASILLO_PORT || 4219), Bun.argv[2]);
  console.log('Pasillo Wallet · static files', server.url.href);
}
