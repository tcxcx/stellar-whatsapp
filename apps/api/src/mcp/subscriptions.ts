import { hashSecretToken, type HarnessStore } from '@stellar-whatsapp/db';
import { lookupCustomerWalletForContext } from '@stellar-whatsapp/intelligence';
import { room, type WalletEventRooms } from '../wallet-events';
import { allowsMcpResource, REVIEW_STATUS_URI, stashGrantKey } from './resources-prompts';
import { walletResource } from './wallet-cards';
import type { McpCallerScope } from './server';

export async function walletSession(
  rooms: WalletEventRooms | undefined,
  store: HarnessStore,
  caller: McpCallerScope
) {
  if (
    !rooms ||
    !caller.expiresAt ||
    !caller.sessionId ||
    !(
      allowsMcpResource('pasillo://wallet/balance', caller) ||
      allowsMcpResource(walletResource, caller) ||
      allowsMcpResource(REVIEW_STATUS_URI, caller)
    )
  )
    return;
  const wallet = await lookupCustomerWalletForContext({ store, ...caller });
  if (!wallet) return;
  const target = await room(rooms, `customer:${wallet.customerId}`);
  const key = await hashSecretToken(
    JSON.stringify([
      caller.workspaceId,
      caller.actorId,
      caller.expiresAt,
      await stashGrantKey(caller),
    ]),
    'pasillo:mcp-room:v1'
  );
  const headers = { 'x-room-key': key, 'x-room-expiry': String(caller.expiresAt) };
  const path = 'https://events.internal/mcp';
  return {
    open: () => target.fetch(new Request(path, { method: 'PUT', headers })),
    validate: () => target.fetch(new Request(path, { method: 'HEAD', headers })),
    close: () => target.fetch(new Request(path, { method: 'DELETE', headers })),
    stream: () =>
      target.fetch(new Request(path, { headers: { ...headers, Upgrade: 'websocket' } })),
    change: async (uri: string, subscribe: boolean) => {
      const response = await target.fetch(
        new Request(path + '?uri=' + encodeURIComponent(uri), {
          method: 'PATCH',
          headers: { ...headers, 'x-subscribe': String(subscribe) },
        })
      );
      if (!response.ok)
        throw new Error(
          response.status === 429 ? 'Subscription limit reached.' : 'Inactive subscription session.'
        );
    },
  };
}

interface UpgradedStream extends WebSocket {
  accept(): void;
}

export function walletEventStream(
  response: Response,
  signal: AbortSignal,
  active: () => Promise<boolean>
) {
  const socket = (response as Response & { webSocket?: UpgradedStream }).webSocket;
  if (!socket) return new Response(null, { status: response.status === 404 ? 404 : 503 });
  const encoder = new TextEncoder();
  let done = false;
  let close: () => void;
  const stream = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        close = () => {
          if (done) return;
          done = true;
          signal.removeEventListener('abort', close);
          if (socket.readyState < 2) socket.close(1000);
          controller.close();
        };
        socket.addEventListener('close', close);
        socket.addEventListener('error', close);
        socket.addEventListener('message', async ({ data }) => {
          if (done) return;
          if ((controller.desiredSize ?? 0) <= 0) return close();
          try {
            if (!(await active())) return close();
            if (done) return;
            const uris: unknown = JSON.parse(String(data));
            if (!Array.isArray(uris) || !uris.every((uri) => typeof uri === 'string'))
              return close();
            if (!uris.length) return;
            const messages = uris.map((uri) => {
              const rpc = {
                jsonrpc: '2.0',
                method: 'notifications/resources/updated',
                params: { uri },
              };
              return 'event: message\ndata: ' + JSON.stringify(rpc) + '\n\n';
            });
            controller.enqueue(encoder.encode(messages.join('')));
          } catch {
            close();
          }
        });
        signal.addEventListener('abort', close, { once: true });
        controller.enqueue(encoder.encode(': connected\n\n'));
        socket.accept();
        if (signal.aborted) close();
      },
      cancel() {
        done = true;
        signal.removeEventListener('abort', close);
        if (socket.readyState < 2) socket.close(1000);
      },
    },
    new ByteLengthQueuingStrategy({ highWaterMark: 64 * 1024 })
  );
  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'private, no-store, no-transform',
      'x-accel-buffering': 'no',
    },
  });
}
