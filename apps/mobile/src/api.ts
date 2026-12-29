import {
  meetingReply,
  type MeetingCommand,
  type MeetingView,
  type nearbyRecipient,
} from '@stellar-whatsapp/nearby';
import { z } from 'zod';
import type { Amount } from './meeting/machine';

const TIMEOUT_MS = 15_000;
const failure = z.looseObject({ code: z.string() });
const session = z.looseObject({ connected: z.boolean() });
const publicConfig = z.looseObject({ whatsappNumber: z.string().nullish() });
const overview = z.looseObject({
  balances: z
    .array(
      z.looseObject({ currency: z.string(), network: z.string(), availableCents: z.number().int() })
    )
    .nullable(),
  capabilities: z.looseObject({ sendCurrencies: z.array(z.enum(['USD', 'EUR'])) }),
});
export type Overview = z.infer<typeof overview>;

/** The server's instants as milliseconds on this phone's clock, which may be minutes off. */
type Local<T> = T extends string ? number : T;
type OnThisPhone<T> = T extends unknown
  ? { readonly [K in keyof T]: K extends 'expiresAt' | 'letGoAt' ? Local<T[K]> : T[K] }
  : never;
export type Meeting = OnThisPhone<MeetingView>;

/** `askedAt` and `heardAt` bracket the reply, so half the trip is taken out of the difference. */
export function clockOf(serverNow: string, askedAt: number, heardAt: number) {
  const ahead = (askedAt + heardAt) / 2 - Date.parse(serverNow);
  return (instant: string) => Date.parse(instant) + ahead;
}

export class ApiError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    /** False when a proxy or a broken body answered instead of the wallet. */
    readonly answered = true
  ) {
    super(code);
  }
}

/** True when repeating the same key would only repeat the same refusal. */
export const isRefusal = (error: unknown) =>
  error instanceof ApiError && error.answered && error.code !== 'ACTION_IN_PROGRESS';

export function parseOrigin(raw: unknown): string | null {
  if (typeof raw !== 'string' || !URL.canParse(raw)) return null;
  const url = new URL(raw);
  // The session cookie is Secure, so plain http could never sign in, even in development.
  return url.protocol === 'https:' ? url.origin : null;
}

export function createApi(
  origin: string,
  fetchImpl: typeof fetch = fetch,
  /** This phone's clock. It is compared with the server's on every reply. */
  clock: () => number = Date.now
) {
  async function call<T>(path: string, reply: z.ZodType<T>, init: RequestInit = {}): Promise<T> {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
    try {
      const response = await fetchImpl(origin + path, {
        ...init,
        credentials: 'include',
        cache: 'no-store',
        signal: abort.signal,
        // The API accepts wallet writes only from its own origin. A native request has none.
        headers: { ...init.headers, Accept: 'application/json', Origin: origin },
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const known = failure.safeParse(body);
        const fallback = response.status === 401 ? 'NOT_CONNECTED' : 'UNAVAILABLE';
        throw new ApiError(
          known.success ? known.data.code : fallback,
          response.status,
          known.success
        );
      }
      return reply.parse(body);
    } finally {
      clearTimeout(timer);
    }
  }
  const post = (body: unknown, headers: Record<string, string> = {}): RequestInit => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  async function meetingCall(path: string, init?: RequestInit): Promise<Meeting> {
    const askedAt = clock();
    const { now, meeting } = await call(path, meetingReply, init);
    const local = clockOf(now, askedAt, clock());
    const expiresAt = local(meeting.expiresAt);
    return meeting.state === 'paying'
      ? { ...meeting, expiresAt, letGoAt: meeting.letGoAt === null ? null : local(meeting.letGoAt) }
      : { ...meeting, expiresAt };
  }
  const review = z.looseObject({
    intentId: z.string().min(1),
    approvalUrl: z.url().refine((url) => new URL(url).origin === origin),
  });

  return {
    connect: (code: string) => call('/v1/wallet/session', session, post({ code })),
    disconnect: () => call('/v1/wallet/session', session, { method: 'DELETE' }),
    overview: () => call('/v1/wallet/overview', overview),
    async whatsappNumber() {
      const { whatsappNumber } = await call('/v1/pasillo/config', publicConfig);
      return whatsappNumber && /^\+?[1-9]\d{6,14}$/.test(whatsappNumber)
        ? whatsappNumber.replace('+', '')
        : null;
    },
    meeting: (command: MeetingCommand) => meetingCall('/v1/wallet/nearby', post(command)),
    readMeeting: (id: string) => meetingCall(`/v1/wallet/nearby/${id}`),
    /** Stages a review. The approval page and its passkey decide whether money moves. */
    prepare(meetingId: string, amount: Amount, key: string) {
      const recipient: z.infer<typeof nearbyRecipient> = { kind: 'nearby', meetingId };
      return call(
        '/v1/wallet/actions',
        review,
        post(
          { kind: 'send', currency: amount.currency, amountCents: amount.cents, recipient },
          { 'Idempotency-Key': key }
        )
      );
    },
    cancelApproval: (id: string, key: string) =>
      call(
        '/v1/wallet/actions',
        z.looseObject({ ok: z.literal(true) }),
        post({ kind: 'cancel_approval', id }, { 'Idempotency-Key': key })
      ),
    /** Messages carry no trusted data. Each one means "read the meeting again". */
    listen(onChange: () => void) {
      let socket: WebSocket | null = null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let attempt = 0;
      let live = true;
      const open = () => {
        const NativeSocket = WebSocket as unknown as new (
          url: string,
          protocols: undefined,
          options: { headers: Record<string, string> }
        ) => WebSocket;
        const url = origin.replace(/^http/, 'ws') + '/v1/wallet/events';
        socket = new NativeSocket(url, undefined, { headers: { Origin: origin } });
        socket.addEventListener('open', () => {
          attempt = 0;
          onChange();
        });
        socket.addEventListener('message', onChange);
        socket.addEventListener('close', () => {
          if (live) timer = setTimeout(open, Math.min(8_000, 500 * 2 ** attempt++));
        });
      };
      open();
      return () => {
        live = false;
        clearTimeout(timer);
        socket?.close();
      };
    },
  };
}
export type Api = ReturnType<typeof createApi>;
