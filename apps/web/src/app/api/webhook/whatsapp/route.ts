import { deskError, privateHeaders, workerConfig } from '@/lib/runtime';

async function whatsapp(request: Request): Promise<Response> {
  const config = await workerConfig();
  if (!config) return deskError(503, 'WHATSAPP_UNAVAILABLE');
  const url = new URL('/v1/channels/whatsapp/webhook', config.origin);
  const headers = new Headers();
  const { method } = request;
  if (method === 'GET') {
    const query = new URL(request.url).searchParams;
    for (const name of ['hub.mode', 'hub.verify_token', 'hub.challenge']) {
      if (query.has(name)) url.searchParams.set(name, query.get(name)!);
    }
  } else {
    const signature = request.headers.get('x-hub-signature-256');
    if (!signature) return deskError(401, 'UNAUTHORIZED');
    headers.set('x-hub-signature-256', signature);
    headers.set('content-type', 'application/json');
  }
  try {
    const response = await fetch(url, {
      method,
      headers,
      body: method === 'POST' ? await request.arrayBuffer() : undefined,
      redirect: 'manual',
      cache: 'no-store',
    });
    if (response.status >= 300 && response.status < 400)
      return deskError(503, 'WHATSAPP_UNAVAILABLE');
    return new Response(response.body, {
      status: response.status,
      headers: {
        ...privateHeaders,
        'content-type': method === 'GET' ? 'text/plain; charset=utf-8' : 'application/json',
      },
    });
  } catch {
    return deskError(503, 'WHATSAPP_UNAVAILABLE');
  }
}

export { whatsapp as GET, whatsapp as POST };
