import { isUiSpec, type UiSpec } from '@stellar-whatsapp/ui/json-render';
import type { MerchantReport } from '../../../apps/api/src/merchant/reports';
import type { MerchantReportCadence } from '@stellar-whatsapp/db';
import type { MerchantHistoryQuery, ToolRemittanceEstimate } from '@stellar-whatsapp/intelligence';
import type {
  ActivityEntry,
  ActivityFilter,
  ActivityLine,
  ActivityPage,
} from '../../../packages/activity/src';
import { activityText } from '../../../packages/activity/src/text';
import {
  receiptReply,
  splitCommand,
  splitId,
  splitReply,
  splitsReply,
  type SplitCommand,
} from '../../../packages/nearby/src/split';

import type { moneyGramTerms } from '../../../apps/api/src/ramp/estimate';
export type CashTerms = Awaited<ReturnType<typeof moneyGramTerms>>;
export type SalesReport = MerchantReport & { ok: true; cadences: MerchantReportCadence[] };
import type {
  WebhookSettings,
  WebhookChange,
  WebhookSummary,
  WalletAction,
  WalletCharge,
  WalletChargePage,
  WalletDeletionCheck,
  WalletSupportSendResult,
  WalletSupportSnapshot,
  SupportTicketState,
  SupportTranscript,
  WalletView,
  WalletQuote,
} from '../../../apps/api/src/wallet/contract';
export type { WalletDeletionCheck, WalletSupportSendResult, WalletSupportSnapshot };

export type Lang = 'en' | 'es' | 'pt' | 'ar';

export type Incoming =
  | { kind: 'code' | 'payment_request'; id: string }
  | { kind: 'charge'; id: string; amountCents?: number }
  | { kind: 'claimable_link'; id: string; code: string };

export type LinkStatus =
  | 'funded'
  | 'claimed'
  | 'redeeming'
  | 'reversed'
  | 'funding_reversed'
  | 'review_required';
export interface Preview {
  status?: LinkStatus;
  id: string;
  label: string;
  note?: string | null;
  amountCents: number | null;
  currency: string;
}

export interface CashLogin {
  requestId: string;
  credentialId: string;
  rpId: string;
  challenge: string;
  expiresAt: string;
}

export type WebhookPrompt = Omit<CashLogin, 'requestId'> & {
  ticket: string;
  op: WebhookChange['op'];
  url: string;
  events: WebhookSummary['events'];
};
async function passkeyProof(prompt: Omit<CashLogin, 'requestId'>, signal: AbortSignal) {
  const delay = Date.parse(prompt.expiresAt) - Date.now();
  if (!Number.isFinite(delay) || delay <= 0) throw new WalletError('LOGIN_EXPIRED');
  if (
    !globalThis.isSecureContext ||
    !globalThis.PublicKeyCredential ||
    !navigator.credentials ||
    prompt.rpId !== location.hostname
  )
    throw new WalletError('PASSKEY_SITE');
  const decode = (v: string) =>
    Uint8Array.from(atob(v.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
  const encode = (v: ArrayBuffer) =>
    btoa(String.fromCharCode(...new Uint8Array(v)))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replace(/=+$/, '');
  const credential = await navigator.credentials
    .get({
      signal,
      publicKey: {
        challenge: decode(prompt.challenge),
        rpId: prompt.rpId,
        timeout: Math.min(90000, delay),
        userVerification: 'required',
        allowCredentials: [{ type: 'public-key', id: decode(prompt.credentialId) }],
      },
    })
    .catch(() => null);
  if (!credential || credential.type !== 'public-key' || credential.id !== prompt.credentialId)
    throw new WalletError('PASSKEY_CANCELLED');
  const proof = (credential as PublicKeyCredential).response as AuthenticatorAssertionResponse;
  return {
    credentialId: credential.id,
    signatureBase64Url: encode(proof.signature),
    clientDataJSONBase64Url: encode(proof.clientDataJSON),
    authenticatorDataBase64Url: encode(proof.authenticatorData),
  };
}

async function signLogin(prompt: CashLogin, signal: AbortSignal) {
  return { requestId: prompt.requestId, ...(await passkeyProof(prompt, signal)) };
}
export interface CommandResult {
  cashLogin?: CashLogin;
  ok: true;
  intentId?: string;
  status?: string;
  approvalUrl?: string;
  linkUrl?: string;
  url?: string;
  charge?: WalletCharge;
  quote?: WalletQuote;
}

export class WalletError extends Error {
  constructor(
    readonly code: string,
    readonly status = 0
  ) {
    super(code);
  }
}

const validId = /^[A-Za-z0-9_.:-]{1,160}$/;
export function parseIncoming(hash: string): Incoming | null {
  const parts = /^#(pay|charge|claim)\?(.+)$/.exec(hash);
  if (!parts) return null;
  const query = new URLSearchParams(parts[2]);
  const id = query.get('id')?.trim();
  if (!id || !validId.test(id) || id === '.' || id === '..' || query.getAll('id').length !== 1)
    return null;
  if (parts[1] === 'claim') {
    const code = query.get('code');
    return query.getAll('code').length === 1 && code && /^[a-zA-Z0-9_-]{8,256}$/.test(code)
      ? { kind: 'claimable_link', id, code }
      : null;
  }
  if (parts[1] !== 'charge') return { kind: 'payment_request', id };
  const values = query.getAll('amountCents');
  const cents = values.length === 1 ? parseMinor(values[0]!, 0) : null;
  return cents ? { kind: 'charge', id, amountCents: cents } : { kind: 'charge', id };
}

export function cashFocus(hash: string) {
  if (!hash.startsWith('#pickup?')) return null;
  const params = new URLSearchParams(hash.slice('#pickup?'.length));
  const id = params.get('id');
  return params.size === 1 && id && /^[a-zA-Z0-9_:-]{1,128}$/.test(id) ? id : null;
}

export function cashPrefill(hash: string) {
  if (!hash.startsWith('#moneygram?')) return null;
  const params = new URLSearchParams(hash.slice('#moneygram?'.length));
  const mode = params.get('kind');
  const cents = params.get('amountCents');
  if (
    params.size !== 2 ||
    !(mode === 'deposit' || mode === 'withdraw') ||
    !cents ||
    !/^[1-9]\d{0,15}$/.test(cents) ||
    !Number.isSafeInteger(Number(cents))
  )
    return null;
  const units = cents.padStart(3, '0');
  return { mode, amount: units.slice(0, -2) + '.' + units.slice(-2) } as const;
}

export function alertPrefill(hash: string, pairs: WalletView['capabilities']['alertPairs']) {
  if (!hash.startsWith('#alert?')) return null;
  const params = new URLSearchParams(hash.slice(7));
  const pair = pairs.find(
    (p) =>
      p.fromCurrency === params.get('fromCurrency') && p.toCurrency === params.get('toCurrency')
  );
  const direction = params.get('direction');
  const value = params.get('rateMicros') ?? '';
  if (
    !pair ||
    params.size !== 4 ||
    (direction !== 'above' && direction !== 'below') ||
    !/^[1-9]\d{0,15}$/.test(value) ||
    !Number.isSafeInteger(Number(value))
  )
    return null;
  const padded = value.padStart(7, '0');
  const rate = (padded.slice(0, -6) + '.' + padded.slice(-6)).replace(/\.?0+$/, '');
  return { ...pair, direction, rate } as const;
}

export function chargePrefill(link: Incoming, item: Pick<Preview, 'id' | 'amountCents'>) {
  if (
    link.kind !== 'charge' ||
    link.id !== item.id ||
    item.amountCents !== null ||
    !link.amountCents
  )
    return;
  const raw = String(link.amountCents).padStart(3, '0');
  return raw.slice(0, -2) + '.' + raw.slice(-2);
}

export function toWalletUrl(value?: string | null, origin = location.origin, local = false) {
  if (!value) return null;
  try {
    const url = new URL(value, origin);
    if (url.username || url.password) return null;
    if (local && url.origin !== origin) return null;
    if (url.protocol !== 'https:' && !(url.origin === origin && url.protocol === 'http:'))
      return null;
    return url.href;
  } catch {
    return null;
  }
}

export function ascii(input: string) {
  return input.trim().replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) & 15));
}

export function parseMinor(raw: string, precision = 2) {
  const input = ascii(raw);
  if (!/^\d{1,16}(?:[.,٫]\d+)?$/.test(input)) return null;
  const [units, fraction = ''] = input.split(/[.,٫]/);
  if (fraction.length > precision) return null;
  const amount = Number(units + fraction.padEnd(precision, '0'));
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
}

/** What the customer picks. Both days are included, and they are days where the customer is. */
export interface HistoryFilter extends Omit<ActivityFilter, 'from' | 'to'> {
  firstDay?: string;
  lastDay?: string;
}

function dayStart(day: string, later = 0) {
  const [year = 0, month = 1, date = 1] = day.split('-').map(Number);
  return new Date(year, month - 1, date + later).toISOString();
}

function historyParams({ firstDay, lastDay, ...query }: HistoryFilter & Record<string, unknown>) {
  const params = new URLSearchParams();
  const from = firstDay && dayStart(firstDay);
  const to = lastDay && dayStart(lastDay, 1);
  for (const [key, value] of Object.entries({ ...query, from, to }))
    if (value) params.set(key, String(value));
  return params;
}

/** The file holds everything the filter finds, however many pages that is on the screen. */
export function historyFile(lang: Lang, filter: HistoryFilter = {}) {
  const { timeZone } = new Intl.DateTimeFormat().resolvedOptions();
  return '/v1/wallet/activity.csv?' + historyParams({ ...filter, locale: lang, timeZone });
}

function isLine(row: ActivityLine) {
  const { kinds, statuses, flows } = activityText.en;
  return (
    typeof row?.id === 'string' &&
    row.id !== '' &&
    Number.isFinite(Date.parse(row.at)) &&
    Object.hasOwn(kinds, row.kind) &&
    Object.hasOwn(statuses, row.status) &&
    Object.hasOwn(flows, row.flow) &&
    (row.amountCents === null || Number.isSafeInteger(row.amountCents)) &&
    (!row.received || Number.isSafeInteger(row.received.amountCents)) &&
    typeof row.currency === 'string' &&
    typeof row.reference === 'string' &&
    (!row.receiptUrl ||
      row.receiptUrl === '/v1/wallet/receipts/' + encodeURIComponent(row.reference) + '.png')
  );
}

export type WalletApi = ReturnType<typeof walletApi>;

type TabStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function tabStore() {
  try {
    return globalThis.sessionStorage;
  } catch {
    return undefined;
  }
}

const retryKey = 'pasillo.pending';
function pendingAttempts(store: TabStore) {
  return store.getItem(retryKey)?.split(',') ?? [];
}

async function attemptFor(store: TabStore | undefined, scope: string, previous?: string) {
  const fresh = previous ?? crypto.randomUUID();
  if (!store) return fresh;
  const signature = async (id: string) => {
    const data = new TextEncoder().encode(JSON.stringify([id, scope]));
    const hash = await crypto.subtle.digest('SHA-256', data);
    return btoa(String.fromCharCode(...new Uint8Array(hash)));
  };
  try {
    const matches = await Promise.all(
      pendingAttempts(store).map(async (pair) => {
        const [id, digest] = pair.split(':');
        if (
          id &&
          digest &&
          (!previous || previous === id) &&
          /^[a-f0-9-]{36}$/.test(id) &&
          (await signature(id)) === digest
        )
          return id;
        return;
      })
    );
    const retry = matches.find(Boolean);
    if (retry) return retry;
    const entry = fresh + ':' + (await signature(fresh));
    store.setItem(retryKey, [...pendingAttempts(store), entry].join(','));
  } catch {
    return fresh;
  }
  return fresh;
}

function retire(store: TabStore | undefined, id?: string) {
  try {
    if (!store) return;
    const unresolved = id
      ? pendingAttempts(store).filter((value) => !value.startsWith(id + ':'))
      : [];
    if (unresolved.length) store.setItem(retryKey, unresolved.join(','));
    else store.removeItem(retryKey);
  } catch {
    return;
  }
}

function isSupportTranscript(value: unknown): value is SupportTranscript {
  if (!value || typeof value !== 'object') return false;
  const row = value as Partial<SupportTranscript>;
  if (
    !row.business ||
    typeof row.business.name !== 'string' ||
    (row.business.accent !== null && typeof row.business.accent !== 'string') ||
    !Array.isArray(row.messages) ||
    typeof row.handoff !== 'boolean' ||
    typeof row.checking !== 'boolean' ||
    (row.replyDueAt !== undefined && typeof row.replyDueAt !== 'string')
  )
    return false;
  return row.messages.every(
    (item) =>
      Boolean(item) &&
      typeof item.id === 'string' &&
      (item.role === 'customer' || item.role === 'agent' || item.role === 'notice') &&
      typeof item.text === 'string' &&
      typeof item.at === 'string' &&
      (item.ai === undefined || item.ai === true)
  );
}

function isSupportTicketState(value: unknown): value is SupportTicketState {
  if (!value || typeof value !== 'object' || !('status' in value)) return false;
  const state = value as SupportTicketState;
  if (state.status === 'unconfigured') return true;
  if (state.status === 'unavailable')
    return (
      state.reason === 'rate_limited' ||
      state.reason === 'channel_unavailable' ||
      state.reason === 'upstream_error'
    );
  if (state.status === 'ready') return isSupportTranscript(state.transcript);
  return false;
}

export function walletApi(
  lang: Lang,
  dispatch: (url: string, init: RequestInit) => Promise<Response> = fetch,
  { store = tabStore(), expire }: { store?: TabStore; expire?: () => void } = {}
) {
  const abort = new AbortController();
  const attempts = new Map<string, string>();
  const live = new Map<string, Promise<CommandResult>>();
  const logins = new WeakMap<CashLogin, ReturnType<typeof signLogin>>();
  let owner = '';
  async function request<T>(
    url: string,
    method = 'GET',
    body?: string | Blob,
    key?: string,
    signal?: AbortSignal
  ) {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    const leaving = method === 'DELETE';
    if (!leaving) {
      if (abort.signal.aborted) throw new WalletError('CLOSED');
      abort.signal.addEventListener('abort', cancel, { once: true });
    }
    const timer = setTimeout(cancel, leaving ? 15000 : 30000);
    try {
      const response = await dispatch(url, {
        method,
        credentials: 'same-origin',
        redirect: 'error',
        cache: 'no-store',
        signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal,
        keepalive: leaving,
        headers: {
          Accept: 'application/json',
          ...(body
            ? { 'Content-Type': typeof body === 'string' ? 'application/json' : body.type }
            : {}),
          ...(key ? { 'Idempotency-Key': key } : {}),
        },
        body,
      });
      const data = await response.json().catch(() => null);
      if (
        response.status === 401 &&
        ['NOT_CONNECTED', 'WHATSAPP_LOGIN_REQUIRED'].includes(data?.code) &&
        !url.startsWith('/v1/wallet/overview') &&
        !controller.signal.aborted
      )
        expire?.();
      if (!response.ok || !data || data.ok === false)
        throw new WalletError(data?.code ?? 'UNAVAILABLE', response.status);
      return { data: data as T, status: response.status };
    } finally {
      clearTimeout(timer);
      abort.signal.removeEventListener('abort', cancel);
    }
  }
  const url = '/v1/wallet/';
  async function table(path: string, id?: string, command?: SplitCommand) {
    const { data } = await request<unknown>(
      path,
      command ? 'POST' : 'GET',
      JSON.stringify(command)
    );
    const reply = splitReply.safeParse(data);
    if (!reply.success || (id && reply.data.split.splitId !== id))
      throw new WalletError('UNEXPECTED_RESPONSE');
    return reply.data.split;
  }
  function submit(
    action: WalletAction,
    login?: CashLogin,
    resetLogin?: () => void
  ): Promise<CommandResult> {
    if (login && action.kind === 'ramp' && action.provider === 'moneygram') {
      if (!(Date.parse(login.expiresAt) > Date.now()))
        return Promise.reject(new WalletError('LOGIN_EXPIRED'));
      const signed = logins.get(login) ?? signLogin(login, abort.signal);
      logins.set(login, signed);
      return signed
        .then((proof) => submit({ ...action, login: proof }))
        .catch((error) => {
          if (error instanceof WalletError && error.code === 'PASSKEY_CANCELLED')
            logins.delete(login);
          else if (
            error instanceof WalletError &&
            !['UNAVAILABLE', 'ACTION_IN_PROGRESS'].includes(error.code) &&
            error.status !== 408 &&
            error.status !== 429
          ) {
            logins.delete(login);
            resetLogin?.();
          }
          throw error;
        });
    }
    const body = JSON.stringify(action);
    const scope = JSON.stringify([owner, body]);
    const current = live.get(scope);
    if (current) return current;
    const result = attemptFor(store, scope, attempts.get(scope))
      .then(async (id) => {
        attempts.set(scope, id);
        let finished = false;
        try {
          const { data } = await request<CommandResult>(url + 'actions', 'POST', body, id);
          if (data.ok !== true) throw new WalletError('UNEXPECTED_RESPONSE');
          finished = true;
          if (data.cashLogin) return { ...data, cashLogin: { ...data.cashLogin, requestId: id } };
          return data;
        } catch (error) {
          finished =
            error instanceof WalletError &&
            error.status >= 400 &&
            error.status !== 408 &&
            error.status !== 429 &&
            !['UNAVAILABLE', 'ACTION_IN_PROGRESS'].includes(error.code) &&
            (error.code !== 'ACTION_UNAVAILABLE' || (action.kind === 'ramp' && !!action.login));
          throw error;
        } finally {
          if (finished) {
            attempts.delete(scope);
            retire(store, id);
          }
        }
      })
      .finally(() => live.delete(scope));
    live.set(scope, result);
    return result;
  }
  return {
    async session(code?: string, everywhere = false) {
      const { data } = await request<{ connected: boolean }>(
        '/v1/wallet/session' + (everywhere ? 's' : ''),
        code ? 'POST' : 'DELETE',
        code ? JSON.stringify({ code }) : undefined
      );
      if (data.connected !== Boolean(code)) throw new WalletError('UNEXPECTED_RESPONSE');
      if (!code) retire(store);
      attempts.clear();
    },
    /** When this session ends. Asking does not keep it open. */
    async sessionEnd() {
      const { data } = await request<{ expiresAt: string }>('/v1/wallet/session');
      return data.expiresAt;
    },
    /** For the app, where a link cannot download the file. */
    async historyTable(filter: HistoryFilter) {
      const response = await dispatch(historyFile(lang, filter), {
        credentials: 'same-origin',
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(30_000)]),
      });
      if (response.status === 401) {
        if (!abort.signal.aborted) expire?.();
        throw new WalletError('NOT_CONNECTED', 401);
      }
      if (!response.ok) throw new WalletError('UNAVAILABLE', response.status);
      if (response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'text/csv')
        throw new WalletError('UNEXPECTED_RESPONSE');
      return response.text();
    },
    async readReceipt(photo: Blob, signal?: AbortSignal) {
      if (
        !photo.size ||
        photo.size > 2 * 1024 * 1024 ||
        !['image/jpeg', 'image/png', 'image/webp'].includes(photo.type)
      )
        throw new WalletError('PHOTO_UNSUPPORTED', 415);
      const { data } = await request<unknown>(url + 'receipts', 'POST', photo, undefined, signal);
      const reply = receiptReply.safeParse(data);
      if (!reply.success) throw new WalletError('UNEXPECTED_RESPONSE');
      return reply.data.receipt;
    },
    async readSplit(id: string) {
      if (!splitId.safeParse(id).success) throw new WalletError('INVALID_REQUEST', 400);
      return table(url + 'splits/' + id, id);
    },
    async split(command: SplitCommand) {
      const checked = splitCommand.safeParse(command);
      if (!checked.success) throw new WalletError('INVALID_REQUEST', 400);
      const id = 'splitId' in checked.data ? checked.data.splitId : undefined;
      return table(url + 'splits', id, checked.data);
    },
    async splits() {
      const { data } = await request<unknown>(url + 'splits');
      const reply = splitsReply.safeParse(data);
      if (!reply.success) throw new WalletError('UNEXPECTED_RESPONSE');
      return reply.data.splits;
    },
    async overview() {
      const params = new URLSearchParams({
        tzOffsetMinutes: String(-new Date().getTimezoneOffset()),
        locale: lang,
      });
      const { data } = await request<WalletView>(url + 'overview?' + params);
      if (
        data.ok !== true ||
        !data.capabilities ||
        !data.profile?.phone ||
        !data.insights ||
        !Array.isArray(data.approvals) ||
        !Number.isFinite(Date.parse(data.expiresAt))
      )
        throw new WalletError('UNEXPECTED_RESPONSE');
      if (Date.parse(data.expiresAt) <= Date.now()) throw new WalletError('EXPIRED', 401);
      if (owner !== data.profile.phone) attempts.clear();
      owner = data.profile.phone;
      return data;
    },
    async deletionCheck() {
      const { data } = await request<WalletDeletionCheck>(url + 'deletion-check');
      const validBlocker = (item: unknown) => {
        if (!item || typeof item !== 'object' || !('code' in item)) return false;
        const code = (item as { code: unknown }).code;
        if (
          code === 'SHARED_WORKSPACE' ||
          code === 'BALANCE_UNAVAILABLE' ||
          code === 'MEMORY_UNAVAILABLE'
        )
          return true;
        if (code === 'BALANCE_REMAINING') {
          const balances = (item as { balances?: unknown }).balances;
          return Array.isArray(balances) && balances.every((entry) => typeof entry === 'string');
        }
        if (code === 'PENDING_ACTIVITY') {
          const count = (item as { count?: unknown }).count;
          const areas = (item as { areas?: unknown }).areas;
          return (
            Number.isSafeInteger(count) &&
            (count as number) > 0 &&
            Array.isArray(areas) &&
            areas.every((entry) => typeof entry === 'string')
          );
        }
        return false;
      };
      if (
        data.ok !== true ||
        typeof data.eligible !== 'boolean' ||
        typeof data.passkeyAvailable !== 'boolean' ||
        !Array.isArray(data.blockers) ||
        !data.blockers.every(validBlocker) ||
        !Number.isSafeInteger(data.retainedAccountingRows) ||
        data.retainedAccountingRows < 0 ||
        !Number.isSafeInteger(data.erasedRecordCount) ||
        data.erasedRecordCount < 0 ||
        !data.externalCleanupPending ||
        !Number.isSafeInteger(data.externalCleanupPending.diditSessionCount) ||
        data.externalCleanupPending.diditSessionCount < 0 ||
        typeof data.externalCleanupPending.posthogApplicable !== 'boolean'
      )
        throw new WalletError('UNEXPECTED_RESPONSE');
      return data;
    },
    async support() {
      const { data } = await request<WalletSupportSnapshot>(
        url + 'support?' + new URLSearchParams({ locale: lang })
      );
      if (
        data.ok !== true ||
        typeof data.contactEmail !== 'string' ||
        !data.contactEmail.includes('@') ||
        !Array.isArray(data.faq) ||
        data.faq.some(
          (item) =>
            !item ||
            typeof item.id !== 'string' ||
            typeof item.question !== 'string' ||
            typeof item.answer !== 'string'
        ) ||
        !isSupportTicketState(data.ticket)
      )
        throw new WalletError('UNEXPECTED_RESPONSE');
      return data;
    },
    async sendSupportMessage(input: { id: string; text: string }) {
      const { data } = await request<WalletSupportSendResult>(
        url + 'support',
        'POST',
        JSON.stringify(input)
      );
      if (data.ok !== true || data.ticket?.status !== 'ready' || !isSupportTranscript(data.ticket.transcript))
        throw new WalletError('UNEXPECTED_RESPONSE');
      return data;
    },
    async cashTerms() {
      const { data } = await request<CashTerms & { ok: true }>(url + 'cash-terms');
      if (data.ok !== true || typeof data.estimates !== 'boolean')
        throw new WalletError('UNEXPECTED_RESPONSE');
      for (const row of [data.deposit, data.withdraw]) {
        if (row === null) continue;
        if (
          !row ||
          [row.minimumCents, row.maximumCents].some(
            (c) => c !== null && (!Number.isSafeInteger(c) || c < 0)
          ) ||
          (row.maximumCents !== null && row.maximumCents < Math.max(row.minimumCents ?? 0, 1))
        )
          throw new WalletError('UNEXPECTED_RESPONSE');
      }
      return data;
    },
    async cashReference(id: string) {
      const { data } = await request<{ ok: true; reference: string }>(
        url + 'cash-reference',
        'POST',
        JSON.stringify({ id })
      );
      if (
        data.ok !== true ||
        typeof data.reference !== 'string' ||
        !/^[A-Za-z0-9][A-Za-z0-9 -]{0,63}$/.test(data.reference)
      )
        throw new WalletError('UNEXPECTED_RESPONSE');
      return data.reference;
    },
    async cashEstimate(countryCode: string, amountCents: number) {
      const { data } = await request<{ ok: true; estimate: ToolRemittanceEstimate }>(
        url + 'cash-estimate',
        'POST',
        JSON.stringify({ countryCode, amountCents })
      );
      const quote = data.estimate;
      if (
        data.ok !== true ||
        !quote ||
        quote.provider !== 'moneygram_ramps' ||
        quote.mode !== 'estimate' ||
        quote.executable !== false ||
        quote.deliveryRail !== 'cash_pickup' ||
        quote.destinationCountry !== countryCode ||
        quote.sendAmountCents !== amountCents ||
        quote.sendCurrency !== 'USD' ||
        quote.feeCurrency !== 'USD' ||
        quote.receiveCurrency !== 'USD' ||
        !Number.isSafeInteger(quote.feeCents) ||
        quote.feeCents < 0 ||
        !Number.isSafeInteger(quote.receiveAmountCents) ||
        quote.receiveAmountCents <= 0 ||
        quote.feeCents + quote.receiveAmountCents !== amountCents ||
        !(Date.parse(quote.expiresAt) > Date.now())
      )
        throw new WalletError('UNEXPECTED_RESPONSE');
      return quote;
    },
    async webhooks() {
      const { data } = await request<WebhookSettings & { ok: true }>(url + 'webhooks');
      if (!data.ok || !Array.isArray(data.webhooks) || typeof data.name !== 'string')
        throw new WalletError('UNEXPECTED_RESPONSE');
      return data;
    },
    async reviewWebhook(action: WebhookChange) {
      const { data } = await request<WebhookPrompt & { ok: true }>(
        url + 'webhooks',
        'POST',
        JSON.stringify(action)
      );
      if (
        !data.ok ||
        !data.challenge ||
        !data.ticket ||
        data.op !== action.op ||
        typeof data.url !== 'string' ||
        !Array.isArray(data.events)
      )
        throw new WalletError('UNEXPECTED_RESPONSE');
      return data;
    },
    async confirmWebhook(prompt: WebhookPrompt) {
      const proof = await passkeyProof(prompt, abort.signal);
      const { data } = await request<{
        ok: true;
        id: string;
        revision: number;
        signingSecret?: string;
      }>(url + 'webhooks', 'POST', JSON.stringify({ op: 'confirm', ticket: prompt.ticket, proof }));
      if (
        !data.ok ||
        !/^(mwh_)[0-9a-f-]{36}$/.test(data.id) ||
        !Number.isSafeInteger(data.revision) ||
        ((prompt.op === 'create' || prompt.op === 'rotate') &&
          !/^whsec_[0-9a-f]{64}$/.test(data.signingSecret ?? ''))
      )
        throw new WalletError('UNEXPECTED_RESPONSE');
      return data;
    },
    async reports(range: { from: string; to: string } | undefined = undefined) {
      const params = range ? '?' + new URLSearchParams(range) : '';
      const { data } = await request<SalesReport>(url + 'reports' + params);
      if (
        !data.ok ||
        !Array.isArray(data.totals) ||
        !Array.isArray(data.cadences) ||
        typeof data.available !== 'boolean' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(data.from) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(data.to) ||
        data.from > data.to ||
        (range && (data.from !== range.from || data.to !== range.to)) ||
        (data.schedule && !data.cadences.includes(data.schedule.cadence)) ||
        data.totals.some(
          (row) =>
            !row ||
            !/^[A-Z]{3}$/.test(row.currency) ||
            ![row.salesCount, row.refundCount, row.grossCents, row.refundCents].every(
              (n) => Number.isSafeInteger(n) && n >= 0
            ) ||
            row.grossCents - row.refundCents !== row.netCents
        )
      )
        throw new WalletError('UNEXPECTED_RESPONSE');
      return data;
    },
    async cashPage(query: string | { id: string }) {
      const { data } = await request<
        Pick<WalletView, 'cash' | 'nextCashCursor'> & { ok: true; uiSpec?: UiSpec }
      >(
        url +
          'cash?' +
          new URLSearchParams(
            typeof query === 'string' ? { cursor: query } : { ...query, locale: lang }
          )
      );
      if (
        data.ok !== true ||
        !Array.isArray(data.cash) ||
        data.cash.some(
          (row) =>
            !row?.id ||
            !validId.test(row.id) ||
            (row.amountCents !== null &&
              (!Number.isSafeInteger(row.amountCents) || row.amountCents < 0)) ||
            !['withdraw', 'deposit'].includes(row.mode) ||
            typeof row.pickupAvailable !== 'boolean' ||
            typeof row.readyToPay !== 'boolean' ||
            (row.url !== null && (row.status !== 'interactive_ready' || !toWalletUrl(row.url)))
        ) ||
        (typeof query !== 'string' &&
          (data.cash.length !== 1 ||
            data.cash[0]?.id !== query.id ||
            data.nextCashCursor !== null ||
            !isUiSpec(data.uiSpec) ||
            data.uiSpec.blocks.length !== 1 ||
            data.uiSpec.blocks[0]?.type !== 'TransferTimeline' ||
            data.uiSpec.blocks[0].transferId !== query.id)) ||
        (data.nextCashCursor !== null && typeof data.nextCashCursor !== 'string')
      )
        throw new WalletError('UNEXPECTED_RESPONSE');
      return data;
    },
    async page(query: { id: string } | (HistoryFilter & { cursor?: string })) {
      const { data } = await request<ActivityPage & { ok: true }>(
        url + 'activity?' + historyParams({ ...query })
      );
      const lines = (row: ActivityEntry) => [row, ...(row?.people ?? [])];
      if (
        data.ok !== true ||
        !Array.isArray(data.activity) ||
        (data.nextCursor !== null && typeof data.nextCursor !== 'string') ||
        data.activity.some(
          (row) =>
            !lines(row).every(isLine) || ('flow' in query && query.flow && row.flow !== query.flow)
        ) ||
        ('id' in query &&
          (data.activity.length !== 1 ||
            !lines(data.activity[0]!).some((row) => row.id === query.id) ||
            data.nextCursor !== null))
      )
        throw new WalletError('UNEXPECTED_RESPONSE');
      return data;
    },
    async charges(query: MerchantHistoryQuery | { id: string }) {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(query)) if (value) params.set(key, value);
      const { data } = await request<WalletChargePage & { ok: true }>(url + 'charges?' + params);
      if (
        data.ok !== true ||
        !Array.isArray(data.charges) ||
        data.charges.some(
          (row) =>
            !row ||
            typeof row.id !== 'string' ||
            !validId.test(row.id) ||
            typeof row.concept !== 'string' ||
            typeof row.mode !== 'string' ||
            !/^[A-Z]{3}$/.test(row.currency) ||
            (row.amountCents !== null &&
              (!Number.isSafeInteger(row.amountCents) || row.amountCents <= 0))
        ) ||
        (data.nextChargeCursor !== null &&
          (!data.nextChargeCursor || data.nextChargeCursor !== data.charges.at(-1)?.id)) ||
        ('cursor' in query && data.charges.some((row) => row.id === query.cursor)) ||
        ('id' in query &&
          (data.charges.length !== 1 ||
            data.charges[0]?.id !== query.id ||
            data.nextChargeCursor !== null))
      )
        throw new WalletError('UNEXPECTED_RESPONSE');
      return data;
    },
    async preview({ kind, id, code }: Pick<Incoming, 'kind' | 'id'> & { code?: string }) {
      const { data } = await request<Preview>(
        url + 'preview?' + new URLSearchParams({ kind, id }),
        code ? 'POST' : 'GET',
        code ? JSON.stringify({ code }) : undefined
      );
      if (
        (kind !== 'code' && id !== data.id) ||
        !validId.test(data.id) ||
        typeof data.label !== 'string' ||
        (data.note != null && typeof data.note !== 'string') ||
        !/^[A-Z]{3}$/.test(data.currency) ||
        (data.amountCents === null
          ? kind !== 'charge' && kind !== 'code'
          : !Number.isSafeInteger(data.amountCents) || data.amountCents <= 0)
      ) {
        throw new WalletError('UNEXPECTED_RESPONSE');
      }
      return data;
    },
    async redeem({ id, code }: Extract<Incoming, { kind: 'claimable_link' }>) {
      const { data, status } = await request<{ ok: boolean; status: string }>(
        '/v1/claims/' + encodeURIComponent(id) + '/redeem',
        'POST',
        JSON.stringify({ code })
      );
      if (
        data.ok !== true ||
        !(
          (status === 200 && data.status === 'claimed') ||
          (status === 202 && data.status === 'submitted')
        )
      )
        throw new WalletError('UNEXPECTED_RESPONSE');
      return status === 200 ? 'confirmed' : 'submitted';
    },
    submit,
    close: () => abort.abort(),
  };
}

export function subscribe(changed: () => void, disconnected: () => void) {
  let socket: WebSocket;
  try {
    const url = new URL('/v1/wallet/events', location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    socket = new WebSocket(url);
  } catch {
    disconnected();
    return;
  }
  const message = (event: MessageEvent) => {
    if (event.data === 'ready' || event.data === 'changed') changed();
  };
  socket.addEventListener('message', message);
  socket.addEventListener('close', disconnected);
  return () => {
    socket.removeEventListener('close', disconnected);
    socket.removeEventListener('message', message);
    socket.close();
  };
}
