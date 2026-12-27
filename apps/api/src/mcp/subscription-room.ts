interface RoomStorage {
  readonly sql: { exec<T>(statement: string, ...values: Array<string | number>): Iterable<T> };
  setAlarm(time: number): Promise<void>;
  deleteAlarm(): Promise<void>;
}

export interface RoomSocket extends WebSocket {
  serializeAttachment(value: number | string): void;
  deserializeAttachment(): unknown;
}

export interface EventRoomState {
  readonly storage: RoomStorage;
  acceptWebSocket(socket: RoomSocket, tags?: string[]): void;
  getWebSockets(tag?: string): RoomSocket[];
}

declare const WebSocketPair: new () => { 0: WebSocket; 1: RoomSocket };

type Subscription = { key: string; expires: number; uris: string };
const ROOM_SESSIONS = 16;
const MAX_RESOURCES = 16;

export class SubscriptionRoom {
  constructor(private readonly state: EventRoomState) {
    state.storage.sql.exec(
      'CREATE TABLE IF NOT EXISTS subscriptions(key TEXT PRIMARY KEY, expires INTEGER NOT NULL, uris TEXT NOT NULL)'
    );
  }

  private lookup(key: string) {
    return [
      ...this.state.storage.sql.exec<Subscription>(
        'SELECT key,expires,uris FROM subscriptions WHERE key=? AND expires>?',
        key,
        Date.now()
      ),
    ][0];
  }

  private disconnect(key: string) {
    for (const socket of this.state.getWebSockets(key)) socket.close(1000, 'Session closed');
  }

  private schedule() {
    const { storage } = this.state;
    const [next] = storage.sql.exec<{ expires: number }>(
      'SELECT expires FROM subscriptions ORDER BY expires LIMIT 1'
    );
    return next ? storage.setAlarm(next.expires) : storage.deleteAlarm();
  }

  async expire() {
    const { sql } = this.state.storage;
    const expired = [
      ...sql.exec<{ key: string }>(
        'DELETE FROM subscriptions WHERE expires<=? RETURNING key',
        Date.now()
      ),
    ];
    for (const row of expired) this.disconnect(row.key);
    await this.schedule();
  }

  notify(socket: RoomSocket, key: string) {
    const subscription = this.lookup(key);
    if (!subscription) return socket.close(1008, 'Expired');
    socket.send(subscription.uris);
  }

  async fetch(request: Request) {
    const key = request.headers.get('x-room-key') ?? '';
    if (!/^[\da-f]{64}$/.test(key)) return new Response(null, { status: 400 });
    const { sql } = this.state.storage;
    if (request.method === 'PUT') {
      const expires = Number(request.headers.get('x-room-expiry'));
      if (!Number.isSafeInteger(expires) || expires <= Date.now())
        return new Response(null, { status: 403 });
      const [row] = sql.exec<{ count: number }>(
        'SELECT COUNT(*) AS count FROM subscriptions WHERE expires>?',
        Date.now()
      );
      if (!row || row.count >= ROOM_SESSIONS) return new Response(null, { status: 429 });
      sql.exec('INSERT INTO subscriptions(key,expires,uris) VALUES(?,?,?)', key, expires, '[]');
      await this.schedule();
      return new Response(null, { status: 201 });
    }
    const subscription = this.lookup(key);
    if (!subscription) return new Response(null, { status: 404 });
    if (request.method === 'DELETE') {
      sql.exec('DELETE FROM subscriptions WHERE key=?', key);
      this.disconnect(key);
      await this.schedule();
      return new Response(null, { status: 204 });
    }
    if (request.method === 'PATCH') {
      const uri = new URL(request.url).searchParams.get('uri');
      if (!uri || uri.length > 512) return new Response(null, { status: 400 });
      const resources = new Set<string>(JSON.parse(subscription.uris));
      if (request.headers.get('x-subscribe') === 'true') resources.add(uri);
      else resources.delete(uri);
      if (resources.size > MAX_RESOURCES) return new Response(null, { status: 429 });
      sql.exec('UPDATE subscriptions SET uris=? WHERE key=?', JSON.stringify([...resources]), key);
      return new Response(null, { status: 204 });
    }
    if (request.method === 'HEAD') return new Response(null, { status: 204 });
    if (request.method !== 'GET' || request.headers.get('upgrade')?.toLowerCase() !== 'websocket')
      return new Response(null, { status: 400 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.disconnect(key);
    this.state.acceptWebSocket(server, [key]);
    server.serializeAttachment(key);
    this.notify(server, key);
    return new Response(null, { status: 101, webSocket: client } as ResponseInit);
  }
}
