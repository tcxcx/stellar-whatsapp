import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type {
  WebhookSettings,
  WebhookSummary,
  WebhookChange,
} from '../../../apps/api/src/wallet/contract';
import { WalletError, type WebhookPrompt } from './api';
import {
  useWallet,
  useLocale,
  Action,
  Row,
  Group,
  Icon,
  Blank,
  BrowserPasskey,
  Copy,
  useExpired,
} from './ui';

type Event = WebhookSummary['events'][number];
const options = [
  ['charge.paid', 'hookPayments'],
  ['charge.cancelled', 'hookCancels'],
  ['charge.refund_pending', 'hookRefundRequest'],
  ['charge.refunded', 'hookRefunds'],
] as const;
const names = {
  create: 'hookCreate',
  rotate: 'hookRotate',
  pause: 'hookPause',
  resume: 'hookResume',
  revoke: 'hookRevoke',
} as const;
type Setting =
  | { step: 'list' }
  | { step: 'create' }
  | { step: 'details'; id: string }
  | { step: 'review'; prompt: WebhookPrompt; previous: string | null }
  | { step: 'key'; secret: string; url: string };

function Summary({ url, events }: { url: string; events: Event[] }) {
  const { t } = useLocale();
  return (
    <Group>
      <Row title={t('hookURL')} detail={<bdi dir="ltr">{url}</bdi>} />
      <Row
        title={t('hookEvents')}
        detail={
          <span className="w-events" dir="ltr">
            {events.map((item) => (
              <code key={item}>{item}</code>
            ))}
          </span>
        }
      />
      <Row
        title={t('hookSignature')}
        detail={<bdi dir="ltr">HMAC-SHA256 · X-Pasillo-Webhook-Signature</bdi>}
      />
    </Group>
  );
}

function LastDelivery({ row }: { row: WebhookSummary }) {
  const { t, lang } = useLocale();
  const last = row.lastDelivery;
  if (!last) return null;
  const time = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }).format(
    new Date(last.at)
  );
  return (
    <Group title={t('hookLast')}>
      <Row
        title={<bdi dir="ltr">{last.event}</bdi>}
        detail={
          <>
            {time} {last.http && <bdi dir="ltr">· HTTP {last.http}</bdi>}
          </>
        }
        side={
          <small className={last.status === 'failed' ? 'w-caution' : ''}>
            {t(
              last.status === 'sent'
                ? 'hookSuccess'
                : last.status === 'retrying'
                  ? 'hookRetry'
                  : 'failed'
            )}
          </small>
        }
      />
    </Group>
  );
}

export function Webhooks() {
  const { app, view, api, busy, task, alert } = useWallet();
  const { t, auth, problem } = useLocale();
  const [revision, refresh] = useState(0);
  const [settings, save] = useState<WebhookSettings>();
  const [error, fail] = useState('');
  const [page, set] = useState<Setting>({ step: 'list' });
  const [url, edit] = useState('');
  const [events, choose] = useState<Event[]>(['charge.paid']);
  const title = useRef<HTMLHeadingElement>(null);
  const expired = useExpired(page.step === 'review' ? page.prompt.expiresAt : null);
  const enabled = view.capabilities.merchantWebhooks;
  useEffect(() => {
    if (!enabled || app) return;
    let active = true;
    void api.webhooks().then(
      (data) => {
        if (active) {
          save(data);
          fail('');
        }
      },
      (err) => {
        if (active) {
          save(undefined);
          fail(err instanceof WalletError ? problem(err.code, err.status) : t('hookAccess'));
        }
      }
    );
    return () => {
      active = false;
    };
  }, [api, app, enabled, revision, view, problem, t]);

  useLayoutEffect(() => {
    const head = title.current;
    if (head) {
      head.closest('.w-scroll')?.scrollTo(0, 0);
      head.focus({ preventScroll: true });
    }
  }, [page.step]);

  useEffect(() => {
    if (page.step !== 'key') return;
    const hide = () => set({ step: 'list' });
    const background = () => {
      if (document.hidden) hide();
    };
    window.addEventListener('pagehide', hide);
    document.addEventListener('visibilitychange', background);
    return () => {
      window.removeEventListener('pagehide', hide);
      document.removeEventListener('visibilitychange', background);
    };
  }, [page.step]);
  const reload = () => refresh((value) => value + 1);
  const list = () => {
    set({ step: 'list' });
    alert('');
  };
  const review = (change: WebhookChange) =>
    task(async () => {
      const prompt = await api.reviewWebhook(change);
      set({ step: 'review', prompt, previous: change.op === 'create' ? null : change.id });
    });
  function confirm(prompt: WebhookPrompt) {
    return task(async () => {
      try {
        const result = await api.confirmWebhook(prompt);
        edit('');
        choose(['charge.paid']);
        if (result.signingSecret && !document.hidden)
          set({ step: 'key', secret: result.signingSecret, url: prompt.url });
        else {
          list();
          if (result.signingSecret) alert(t('hookLost'));
        }
        reload();
      } catch (err) {
        if (err instanceof WalletError && err.code === 'PASSKEY_CANCELLED') return;
        list();
        reload();
        if (!(err instanceof WalletError) || !err.status || err.status >= 500) {
          alert(t('hookLost'));
          return;
        }
        throw err;
      }
    });
  }
  if (!enabled) return <Blank>{t('hookAccess')}</Blank>;
  if (app) return <BrowserPasskey view="webhooks" />;
  if (page.step === 'key')
    return (
      <>
        <h2 ref={title} tabIndex={-1}>
          {t('hookSecret')}
        </h2>
        <Group>
          <Row
            leading={<Icon name="shield" />}
            title={<bdi dir="ltr">{new URL(page.url).hostname}</bdi>}
            detail={t('hookOnce')}
          />
          <code className="w-secret" dir="ltr">
            {page.secret}
          </code>
          <Copy label={t('hookCopy')} value={page.secret} />
        </Group>
        <Action onClick={list}>{t('hookDone')}</Action>
      </>
    );
  if (error)
    return (
      <>
        <Blank>{error}</Blank>
        <Action
          onClick={() => {
            fail('');
            reload();
          }}
        >
          {auth.retry}
        </Action>
      </>
    );
  if (!settings) return <p role="status">{auth.loading}</p>;
  if (page.step === 'review') {
    const { prompt, previous } = page;
    const hint =
      prompt.op === 'rotate'
        ? 'hookRotateHint'
        : prompt.op === 'revoke'
          ? 'hookRevokeHint'
          : 'hookConfirmHint';
    const back = () => set(previous ? { step: 'details', id: previous } : { step: 'create' });
    return (
      <>
        <h2 ref={title} tabIndex={-1}>
          {t(names[prompt.op])}
        </h2>
        <p>{settings.name}</p>
        <Summary {...prompt} />
        <p className="w-caution">{expired ? t('expired') : t(hint)}</p>
        {!expired && (
          <Action onClick={() => void confirm(prompt)}>
            <Icon name="shield" />
            {t('hookConfirm')}
          </Action>
        )}
        <Action subtle onClick={back}>
          {t('back')}
        </Action>
      </>
    );
  }
  if (page.step === 'create')
    return (
      <>
        <h2 ref={title} tabIndex={-1}>
          {t('hookCreate')}
        </h2>
        <form
          className="w-form"
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault();
            void review({ op: 'create', url, events });
          }}
        >
          <label>
            {t('hookURL')}
            <input
              type="url"
              inputMode="url"
              placeholder="https://"
              value={url}
              maxLength={2048}
              dir="ltr"
              required
              spellCheck={false}
              autoCapitalize="none"
              onChange={(e) => edit(e.currentTarget.value)}
            />
          </label>
          <p>{t('hookHost')}</p>
          <Group title={t('hookEvents')}>
            {options.map(([name, label]) => (
              <label className="w-hook-event" key={name}>
                <input
                  type="checkbox"
                  checked={events.includes(name)}
                  disabled={busy}
                  onChange={(e) =>
                    choose(
                      e.currentTarget.checked
                        ? [...events, name]
                        : events.filter((value) => value !== name)
                    )
                  }
                />
                <span>
                  {t(label)}
                  <small dir="ltr">{name}</small>
                </span>
              </label>
            ))}
          </Group>
          <Action type="submit" disabled={!events.length || !url.trim()}>
            {t('review')} <Icon name="forward" />
          </Action>
          <Action subtle onClick={list}>
            {t('cancel')}
          </Action>
        </form>
      </>
    );
  if (page.step === 'details') {
    const row = settings.webhooks.find((item) => item.id === page.id);
    if (!row)
      return (
        <>
          <Blank>{t('hookChanged')}</Blank>
          <Action onClick={list}>{t('back')}</Action>
        </>
      );
    return (
      <>
        <h2 ref={title} tabIndex={-1}>
          {t(row.active ? 'active' : 'hookPaused')}
        </h2>
        <LastDelivery row={row} />
        <Summary {...row} />
        <Group>
          {([row.active ? 'pause' : 'resume', 'rotate', 'revoke'] as const).map((op) => (
            <Row
              key={op}
              title={<span className={op === 'revoke' ? 'w-caution' : ''}>{t(names[op])}</span>}
              open={() => void review({ op, id: row.id, revision: row.revision })}
            />
          ))}
        </Group>
        <Action subtle onClick={list}>
          {t('back')}
        </Action>
      </>
    );
  }
  return (
    <>
      <div className="w-hook-lead">
        <Icon name="tools" />
        <h2 ref={title} tabIndex={-1}>
          {settings.name}
        </h2>
        <p>{t('hookIntro')}</p>
      </div>
      <Action onClick={() => set({ step: 'create' })}>
        <Icon name="plus" />
        {t('hookCreate')}
      </Action>
      {!!settings.webhooks.length && (
        <Group>
          {settings.webhooks.map((row) => (
            <Row
              key={row.id}
              leading={<Icon name="shield" />}
              title={<bdi dir="ltr">{new URL(row.url).hostname}</bdi>}
              detail={<bdi dir="ltr">{new URL(row.url).pathname}</bdi>}
              side={
                <small className={row.lastDelivery?.status === 'failed' ? 'w-caution' : ''}>
                  {t(
                    !row.active
                      ? 'hookPaused'
                      : row.lastDelivery?.status === 'failed'
                        ? 'failed'
                        : row.lastDelivery?.status === 'retrying'
                          ? 'hookRetry'
                          : 'active'
                  )}
                </small>
              }
              open={() => set({ step: 'details', id: row.id })}
            />
          ))}
        </Group>
      )}
    </>
  );
}
