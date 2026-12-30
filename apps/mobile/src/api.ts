import { type ActivityFilter, activityPage } from '@stellar-whatsapp/activity';
import {
  type GuestView,
  type HostView,
  meetingReply,
  type MeetingCommand,
  type MeetingView,
  type nearbyRecipient,
  receiptReply,
  type SplitCommand,
  splitReply,
  splitsReply,
} from '@stellar-whatsapp/nearby';
import { z } from 'zod';
import type { Amount } from './meeting/machine';

const TIMEOUT_MS = 15_000;
/** The server tries one reader and then another. */
const READING_MS = 30_000;
const failure = z.looseObject({ code: z.string() });
const session = z.looseObject({ connected: z.boolean() });
const publicConfig = z.looseObject({ whatsappNumber: z.string().nullish() });
const overview = z.looseObject({
  balances: z
    .array(
      z.looseObject({ currency: z.string(), network: z.string(), availableCents: z.number().int() })
    )
    .nullable(),
  capabilities: z.looseObject({
    sendCurrencies: z.array(z.enum(['USD', 'EUR'])),
    /** Dollars to try Pasillo with, on the test network only. */
    testMoney: z
      .looseObject({ amountCents: z.number().int(), state: z.enum(['offered', 'coming']) })
      .nullish(),
  }),
});
export type Overview = z.infer<typeof overview>;

/** The server's instants as milliseconds on this phone's clock, which may be minutes off. */
type Deadline = 'expiresAt' | 'letGoAt';
type Local<T> = T extends string ? number : T;
type OnThisPhone<T> = T extends readonly (infer Item)[]
  ? readonly OnThisPhone<Item>[]
  : T extends object
    ? { readonly [K in keyof T]: K extends Deadline ? Local<T[K]> : OnThisPhone<T[K]> }
    : T;
export type Meeting = OnThisPhone<MeetingView>;
export type HostSplit = OnThisPhone<HostView>;
export type GuestSplit = OnThisPhone<GuestView>;
export type Split = HostSplit | GuestSplit;

const isDeadline = (key: string): key is Deadline => key === 'expiresAt' || key === 'letGoAt';
function onThisPhone<T>(value: T, local: (instant: string) => number): OnThisPhone<T>;
function onThisPhone(value: unknown, local: (instant: string) => number): unknown {
  if (Array.isArray(value)) return value.map((item) => onThisPhone(item, local));
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      isDeadline(key) && typeof item === 'string' ? local(item) : onThisPhone(item, local),
    ])
  );
}

/**
 * The server read its clock somewhere between the question and the answer, so a slow reply says
 * little about it. What every reply allows is kept, and together they soon agree on the difference.
 */
export function followClock() {
  let least = Number.NEGATIVE_INFINITY;
  let most = Number.POSITIVE_INFINITY;
  return (serverNow: string, askedAt: number, heardAt: number) => {
    const now = Date.parse(serverNow);
    const from = askedAt - now;
    const to = heardAt - now;
    // Somebody set one of the clocks, so what was known before is about another time.
    const isReset = from > most || to < least;
    least = isReset ? from : Math.max(least, from);
    most = isReset ? to : Math.min(most, to);
    const ahead = (least + most) / 2;
    return (instant: string) => Date.parse(instant) + ahead;
  };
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

const jsonOf = (response: Response): Promise<unknown> => response.json().catch(() => null);

export function createApi(
  origin: string,
  fetchImpl: typeof fetch = fetch,
  /** This phone's clock. It is compared with the server's on every reply. */
  clock: () => number = Date.now
) {
  async function reach<T>(
    path: string,
    read: (response: Response) => Promise<T>,
    init: RequestInit = {},
    timeout = TIMEOUT_MS
  ): Promise<T> {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), timeout);
    try {
      const response = await fetchImpl(origin + path, {
        ...init,
        credentials: 'include',
        cache: 'no-store',
        signal: abort.signal,
        // The API accepts wallet writes only from its own origin. A native request has none.
        headers: { Accept: 'application/json', ...init.headers, Origin: origin },
      });
      if (response.ok) return await read(response);
      const known = failure.safeParse(await jsonOf(response));
      const fallback = response.status === 401 ? 'NOT_CONNECTED' : 'UNAVAILABLE';
      throw new ApiError(
        known.success ? known.data.code : fallback,
        response.status,
        known.success
      );
    } finally {
      clearTimeout(timer);
    }
  }
  const call = <T>(path: string, reply: z.ZodType<T>, init?: RequestInit, timeout?: number) =>
    reach(path, async (response) => reply.parse(await jsonOf(response)), init, timeout);
  const post = (body: unknown, headers: Record<string, string> = {}): RequestInit => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const clockAt = followClock();
  const review = z.looseObject({
    intentId: z.string().min(1),
    approvalUrl: z.url().refine((url) => new URL(url).origin === origin),
  });
  async function timed<T extends { now: string }>(
    path: string,
    reply: z.ZodType<T>,
    init?: RequestInit
  ): Promise<OnThisPhone<T>> {
    const askedAt = clock();
    const answer = await call(path, reply, init);
    return onThisPhone(answer, clockAt(answer.now, askedAt, clock()));
  }
  const meetingCall = (path: string, init?: RequestInit): Promise<Meeting> =>
    timed(path, meetingReply, init).then(({ meeting }) => meeting);
  const splitCall = (path: string, init?: RequestInit): Promise<Split> =>
    timed(path, splitReply, init).then(({ split }) => split);
  const command =
    <T>(reply: z.ZodType<T>) =>
    (action: object, key: string) =>
      call('/v1/wallet/actions', reply, post(action, { 'Idempotency-Key': key }));
  const act = command(z.looseObject({ ok: z.literal(true) }));
  /** Stages a review. The approval page and its passkey decide whether money moves. */
  const stage = command(review);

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
    prepare(meetingId: string, amount: Amount, key: string) {
      const recipient: z.infer<typeof nearbyRecipient> = { kind: 'nearby', meetingId };
      const { currency, cents } = amount;
      return stage({ kind: 'send', currency, amountCents: cents, recipient }, key);
    },
    split: (command: SplitCommand) => splitCall('/v1/wallet/splits', post(command)),
    readSplit: (id: string) => splitCall(`/v1/wallet/splits/${id}`),
    /** The ones that are still open, for this person's own bills and the ones they were asked for. */
    splits: () => timed('/v1/wallet/splits', splitsReply).then(({ splits }) => splits),
    /** Sends the photo only to be read. Nothing keeps it. */
    readReceipt: (photo: Uint8Array<ArrayBuffer>) =>
      call(
        '/v1/wallet/receipts',
        receiptReply,
        { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: photo },
        READING_MS
      ).then(({ receipt }) => receipt),
    /** Something this person was asked for, or a review they left open. */
    review: ({ kind, id }: { kind: 'pay' | 'approval'; id: string }, key: string) =>
      stage({ kind: kind === 'pay' ? 'pay_request' : 'retry_approval', id }, key),
    activity: (filter: ActivityFilter, cursor?: string) =>
      call(
        '/v1/wallet/activity?' + new URLSearchParams({ ...filter, ...(cursor ? { cursor } : {}) }),
        activityPage
      ),
    activityFile: (filter: ActivityFilter, timeZone: string, locale: string) =>
      reach(
        '/v1/wallet/activity.csv?' + new URLSearchParams({ ...filter, timeZone, locale }),
        (response) => response.text(),
        { headers: { Accept: 'text/csv' } }
      ),
    /** A page of the wallet, or null when the address belongs to somebody else. */
    pageOf(path: string) {
      const url = URL.canParse(path, origin) ? new URL(path, origin) : null;
      return url?.origin === origin ? url.href : null;
    },
    cancelApproval: (id: string, key: string) => act({ kind: 'cancel_approval', id }, key),
    askForTestMoney: (key: string) => act({ kind: 'test_money' }, key),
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
