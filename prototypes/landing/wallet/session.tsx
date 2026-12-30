import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { subscribe, walletApi, WalletError, type Lang } from './api';
import { labels } from './i18n';
import { messageUrl } from './messages';
import type { PhoneApp } from './phone-app';
import {
  Bird,
  BrandText,
  Copy,
  Icon,
  LocaleContext,
  useLocale,
  type Localized,
  type WalletView,
} from './ui';
import { Wallet, remember } from './wallet';

declare const journey: { queue: () => void } | undefined;
const queueJourney = () => typeof journey !== 'undefined' && journey.queue();
export type Page = { dir: string; openMenu: string; entry: Localized['entries'] };
const HELD_MS = 5_000;
type SessionState =
  | { kind: 'loading' | 'unavailable' }
  | { kind: 'error'; everywhere: boolean }
  | { kind: 'connect'; expired?: boolean }
  | { kind: 'code'; invalid?: boolean }
  | { kind: 'connected'; view: WalletView };

function Session({
  dialog,
  intent,
  openMenu,
  app,
}: {
  dialog: HTMLDialogElement;
  intent: string;
  openMenu: string;
  app: PhoneApp | null;
}) {
  const { auth: t, lang, contact, entries } = useLocale();
  const siblings = useRef<BroadcastChannel | null>(null);
  const [session, set] = useState<SessionState>({ kind: 'loading' });
  const [disconnected, disconnect] = useState(false);
  const [stale, markStale] = useState(false);
  const [revision, reconnect] = useState(0);
  const [visit, revisit] = useState(0);
  const generation = useRef(0);
  const pending = useRef(false);
  const title = useRef<HTMLHeadingElement>(null);
  const codeInput = useRef<HTMLInputElement>(null);
  const state = session.kind;
  const connected = session.kind === 'connected';
  const expires = connected ? session.view.expiresAt : null;
  const isExpired = session.kind === 'connect' && !!session.expired;
  const close = () => (app ? void refresh() : dialog.close());

  const expire = useCallback(() => {
    generation.current++;
    remember();
    set({ kind: 'connect', expired: true });
  }, []);

  const [api] = useState(() => walletApi(lang, fetch, { expire }));
  const refresh = useCallback(async () => {
    const id = ++generation.current;
    if (location.protocol === 'file:') return set({ kind: 'unavailable' });
    try {
      const view = await api.overview();
      if (id !== generation.current) return;
      markStale(false);
      set({ kind: 'connected', view });
    } catch (error) {
      if (id !== generation.current) return;
      if (error instanceof WalletError && error.status === 401) {
        remember();
        set((previous) => ({ kind: 'connect', expired: previous.kind === 'connected' }));
      } else {
        markStale(true);
        set((previous) => (previous.kind === 'connected' ? previous : { kind: 'unavailable' }));
      }
    }
  }, [api]);

  useEffect(() => {
    if (location.protocol === 'file:' || !('BroadcastChannel' in window)) return;
    const channel = new BroadcastChannel('pasillo.wallet.session');
    siblings.current = channel;
    channel.addEventListener('message', (event) => {
      if (event.data === 'logout') expire();
      else if (event.data === 'login' && !pending.current) {
        remember();
        set({ kind: 'loading' });
        void refresh();
      }
    });
    return () => {
      siblings.current = null;
      channel.close();
    };
  }, [expire, refresh]);

  useEffect(() => {
    void refresh();
    return () => {
      generation.current++;
      api.close();
    };
  }, [api, refresh]);

  useEffect(() => {
    if (!connected) return;
    disconnect(false);
    const since = Date.now();
    return subscribe(
      () => void refresh(),
      () => {
        // One that held was cut by the network or a sleeping phone, so the next one can hold too.
        if (Date.now() - since > HELD_MS && !document.hidden) reconnect((n) => n + 1);
        else disconnect(true);
      }
    );
  }, [connected, revision, refresh]);

  useEffect(() => {
    if (!disconnected) return;
    const back = () => !document.hidden && reconnect((n) => n + 1);
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, [disconnected]);

  useEffect(() => {
    if (state === 'connected' || state === 'unavailable') app?.tell({ type: 'state', state });
    if (state === 'connect')
      app?.tell({ type: 'state', state: isExpired ? 'expired' : 'signed_out' });
  }, [app, state, isExpired]);

  useEffect(
    () =>
      app?.listen((message) => {
        if (message === 'refresh') void refresh();
        if (message === 'returned') void refresh().then(() => revisit((n) => n + 1));
      }),
    [app, refresh]
  );

  useEffect(() => {
    if (!expires) return;
    let current = true;
    // A form or another tab may have kept the session open since this screen last heard.
    async function check() {
      const end = await api.sessionEnd().catch(() => null);
      if (!current) return;
      if (!end || end <= expires!) return expire();
      set((previous) =>
        previous.kind === 'connected'
          ? { ...previous, view: { ...previous.view, expiresAt: end } }
          : previous
      );
    }
    const timeout = setTimeout(check, Math.max(0, Date.parse(expires) - Date.now()));
    function visibility() {
      const due = Date.now() >= Date.parse(expires!);
      if (!document.hidden && due) void check();
      dialog.toggleAttribute('data-hidden', document.hidden || due);
    }
    visibility();
    document.addEventListener('visibilitychange', visibility);
    return () => {
      current = false;
      clearTimeout(timeout);
      dialog.removeAttribute('data-hidden');
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [api, dialog, expire, expires]);

  useLayoutEffect(() => {
    dialog.dataset.state = state;
    if (state === 'connected') return;
    (codeInput.current ?? title.current)?.focus({ preventScroll: true });
  }, [dialog, state]);

  async function authorize(code?: string, everywhere = false) {
    if (pending.current) return;
    pending.current = true;
    const id = ++generation.current;
    set({ kind: 'loading' });
    try {
      await api.session(code, everywhere);
      if (id !== generation.current) return;
      siblings.current?.postMessage(code ? 'login' : 'logout');
      if (code) await refresh();
      else {
        remember();
        set({ kind: 'connect' });
      }
    } catch (error) {
      if (id !== generation.current) return;
      if (!code) set({ kind: 'error', everywhere });
      else if (error instanceof WalletError && [400, 401, 422].includes(error.status))
        set({ kind: 'code', invalid: true });
      else set({ kind: 'unavailable' });
    } finally {
      pending.current = false;
    }
  }

  if (connected)
    return (
      <Wallet
        key={session.view.profile.phone + ' ' + visit}
        app={app}
        initial={intent}
        view={session.view}
        api={api}
        refresh={refresh}
        close={close}
        logout={() => void authorize()}
        logoutEverywhere={() => void authorize(undefined, true)}
        stale={stale}
        disconnected={disconnected}
        reconnect={() => (disconnected ? reconnect((n) => n + 1) : void refresh())}
      />
    );

  if (app && state !== 'loading' && state !== 'error') return null;

  function chat(key: string, label: string) {
    const href = messageUrl(contact, entries[key]?.text ?? entries.menu!.text);
    if (!href) return null;
    return (
      <a
        href={href}
        target="_blank"
        rel="noreferrer"
        onClick={() => {
          if (key === 'login') set({ kind: 'code' });
        }}
      >
        <BrandText text={label} />
      </a>
    );
  }
  return (
    <>
      <button className="dismiss" type="button" aria-label={t.close} onClick={close}>
        <Icon name="close" />
      </button>
      <div className="crest">
        <Bird />
      </div>
      <h2 id="account-title" ref={title} tabIndex={-1}>
        {state === 'code'
          ? t.code
          : state === 'loading'
            ? t.loading
            : state === 'error'
              ? t.logout
              : t.title}
      </h2>
      {session.kind === 'connect' && (
        <>
          <p>
            {session.expired && t.expired + ' '}
            <BrandText text={contact === null ? t.manual : t.intro} />
          </p>
          {chat('login', t.connect)}
          {contact === null && entries.login && (
            <div className="w-login-draft">
              <bdi dir="ltr">{entries.login.text}</bdi>
              <Copy label={t.copyDraft} value={entries.login.text} />
            </div>
          )}
          <button type="button" onClick={() => set({ kind: 'code' })}>
            {t.existing}
          </button>
          {chat('logout', t.lostPhone)}
          {contact && <div className="activate">{chat('menu', openMenu)}</div>}
        </>
      )}
      {session.kind === 'code' && (
        <>
          <p id="instructions">
            <BrandText text={t.hint} />
          </p>
          <form
            autoComplete="off"
            onSubmit={(event) => {
              event.preventDefault();
              const input = codeInput.current!;
              const code = input.value.replace(/[\s-]/g, '').toUpperCase();
              input.value = '';
              if (!/^[0-9A-F]{16}$/.test(code)) {
                set({ kind: 'code', invalid: true });
                input.focus();
                return;
              }
              void authorize(code);
            }}
          >
            <input
              ref={codeInput}
              dir="ltr"
              autoComplete="one-time-code"
              autoCapitalize="characters"
              spellCheck={false}
              aria-labelledby="account-title"
              aria-describedby="instructions"
              maxLength={24}
              required
              placeholder="•••• •••• •••• ••••"
              onPaste={(event) => {
                const prefix = event.clipboardData
                  .getData('text/plain')
                  .match(/^\s*\*?([a-f0-9]{16})\*?(?:\s|$)/i);
                if (prefix) {
                  event.preventDefault();
                  event.currentTarget.value = prefix[1]!.toUpperCase();
                }
              }}
            />
            {session.invalid && <p role="alert">{t.invalid}</p>}
            <button type="submit">{t.submit}</button>
          </form>
          {chat('login', t.resend)}
        </>
      )}
      {state === 'unavailable' && (
        <>
          <p>
            <BrandText text={t.offline} />
          </p>
          {chat(intent, t.continue)}
          <small role="status">{t.disabled}</small>
          {location.protocol !== 'file:' && (
            <button
              type="button"
              onClick={() => {
                set({ kind: 'loading' });
                void refresh();
              }}
            >
              {t.retry}
            </button>
          )}
        </>
      )}
      {session.kind === 'error' && (
        <>
          <p role="alert">{t.failed}</p>
          <button type="button" onClick={() => void authorize(undefined, session.everywhere)}>
            {t.retry}
          </button>
        </>
      )}
    </>
  );
}

export function createAccount(
  dialog: HTMLDialogElement,
  marks: Localized['marks'],
  phone: Promise<string | null>,
  app: PhoneApp | null = null
) {
  const root = createRoot(dialog);
  let rerender: (() => void) | null = null;
  let contact: string | null | undefined;
  let revision = 0;
  phone.then((value) => {
    contact = value;
    rerender?.();
  });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    rerender = null;
    root.render(null);
    if (location.protocol !== 'file:') {
      const url = new URL(location.href);
      url.searchParams.delete('view');
      if (/^#(claim|pay|charge|alert|moneygram|pickup)\?/.test(url.hash)) url.hash = '';
      history.replaceState(null, '', url);
    }
    queueJourney();
  });
  addEventListener('pagehide', () => {
    root.render(null);
    dialog.toggleAttribute('data-hidden', true);
  });
  window.addEventListener('pageshow', (event) => {
    dialog.removeAttribute('data-hidden');
    if (event.persisted && dialog.open) rerender?.();
  });
  return (intent: string, lang: Lang, copy: Page) => {
    const key = ++revision;
    dialog.dir = copy.dir;
    dialog.lang = lang;
    if (location.protocol !== 'file:') {
      const url = new URL(location.href);
      url.searchParams.set('view', intent);
      url.searchParams.set('lang', lang);
      history.replaceState(null, '', url);
    }
    const strings = labels(lang);
    rerender = () =>
      root.render(
        <LocaleContext.Provider value={{ ...strings, marks, contact, entries: copy.entry }}>
          <Session key={key} dialog={dialog} intent={intent} openMenu={copy.openMenu} app={app} />
        </LocaleContext.Provider>
      );
    if (!dialog.open) dialog.showModal();
    queueJourney();
    rerender();
  };
}
