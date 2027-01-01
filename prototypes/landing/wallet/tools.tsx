import { useEffect, useState } from 'react';
import {
  parseMinor,
  toWalletUrl,
  type WalletDeletionCheck,
  type WalletSupportSnapshot,
} from './api';
import { availableIn } from './dashboard';
import { PaymentSource } from './payments';
import {
  useWallet,
  useLocale,
  useExpired,
  Action,
  Amount,
  Avatar,
  Blank,
  BrandText,
  Chat,
  Form,
  Group,
  Icon,
  Metrics,
  Money,
  Row,
  Status,
  money,
  when,
} from './ui';

export function Tools() {
  const { go, view, logout } = useWallet();
  const { t, auth } = useLocale();
  const { capabilities, profile } = view;
  return (
    <>
      <Group>
        <Row
          title={profile.name || t('account')}
          detail={<bdi dir="ltr">{profile.phone}</bdi>}
          leading={<Avatar person={profile} />}
          open={() => go({ name: 'security' })}
        />
      </Group>
      <Group>
        {!!capabilities.sendCurrencies.length && (
          <Row
            title={t('code')}
            leading={<Icon name="merchant" />}
            open={() => go({ name: 'code' })}
          />
        )}
        <Row
          title={t('contacts')}
          leading={<Icon name="chat" />}
          open={() => go({ name: 'contacts' })}
        />
        <Row
          title={t('links')}
          leading={<Icon name="forward" />}
          open={() => go({ name: 'links' })}
        />
        <Row
          title={t('addresses')}
          leading={<Icon name="wallet" />}
          open={() => go({ name: 'addresses' })}
        />
      </Group>
      <Group>
        <Row
          title={t('approvals')}
          leading={<Icon name="activity" />}
          open={() => go({ name: 'approvals' })}
        />
        {(capabilities.alertPairs.length > 0 || view.alerts.length > 0) && (
          <Row
            title={t('alerts')}
            leading={<Icon name="timer" />}
            open={() => go({ name: 'alerts' })}
          />
        )}
        {!!capabilities.vaults.length && (
          <Row
            title={t('savings')}
            leading={<Icon name="savings" />}
            open={() => go({ name: 'savings' })}
          />
        )}
        <Row
          title={t('security')}
          leading={<Icon name="shield" />}
          open={() => go({ name: 'security' })}
        />
        <Row
          title={t('support')}
          leading={<Icon name="chat" />}
          open={() => go({ name: 'support' })}
        />
      </Group>
      <Chat />
      <Action subtle onClick={logout}>
        {auth.logout}
      </Action>
    </>
  );
}

export function Security() {
  const { view, go, logout, logoutEverywhere, submit, busy } = useWallet();
  const { t, auth, lang } = useLocale();
  const { profile, capabilities, verification } = view;
  const expired = useExpired(verification.expiresAt);
  const status = expired ? 'expired' : verification.status;
  const url = ['not_started', 'in_progress'].includes(status) && toWalletUrl(verification.url);
  const canStart = ['not_started', 'in_progress', 'declined', 'expired'].includes(status);
  return (
    <>
      <Group>
        <Row
          title={profile.name || t('account')}
          detail={<bdi dir="ltr">{profile.phone}</bdi>}
          leading={<Avatar person={profile} />}
        />
        <p className="w-inset">
          <BrandText text={t('avatar')} />
        </p>
      </Group>
      <Group>
        <Row
          title={t('limits')}
          leading={<Icon name="shield" />}
          open={() => go({ name: 'limits' })}
        />
        {(capabilities.permissions || view.permissions.length > 0) && (
          <Row
            title={t('permissions')}
            leading={<Icon name="timer" />}
            open={() => go({ name: 'permissions' })}
          />
        )}
        {capabilities.verification && (
          <Row
            title={t('verify')}
            leading={<Icon name="check" />}
            side={<Status value={status} />}
          />
        )}
      </Group>
      {capabilities.verification &&
        canStart &&
        (url ? (
          <a className="w-submit" href={url} rel="noopener noreferrer">
            {t('continue')}
          </a>
        ) : (
          <Action onClick={() => submit({ kind: 'kyc' })}>{t('startVerification')}</Action>
        ))}
      {typeof profile.receiptOptIn === 'boolean' && (
        <Group>
          <button
            type="button"
            className="w-row w-notice-preference"
            role="switch"
            aria-checked={profile.receiptOptIn}
            aria-describedby="w-receipt-help"
            aria-label={t('receiptsOnChat')}
            disabled={busy}
            onClick={() => submit({ kind: 'receipt_preference', enabled: !profile.receiptOptIn })}
          >
            <span className="w-row-label">
              <BrandText text={t('receiptsOnChat')} />
              <small id="w-receipt-help">{t('receiptChoice')}</small>
            </span>
            <span aria-hidden="true" className="w-switch" />
          </button>
        </Group>
      )}
      <Group title={t('accountAccess')}>
        <p className="w-inset">
          <BrandText text={t(view.access?.passkeyMatchesSite ? 'syncedPasskey' : 'passkeySite')} />
        </p>
        <p className="w-inset">
          <BrandText text={t('recoveryUnavailable')} />
        </p>
        {view.access?.priorGuardian && <p className="w-inset w-caution">{t('priorGuardian')}</p>}
      </Group>
      <Group>
        <Row
          title={t('support')}
          leading={<Icon name="chat" />}
          open={() => go({ name: 'support' })}
        />
        {(['privacy', 'terms'] as const).map((page) => (
          <a key={page} className="w-row" href={`/${page}?lang=${lang}`} target="_blank">
            <span className="w-row-label">{t(page)}</span>
            <Icon name="next" />
          </a>
        ))}
        <Row
          title={<span className="w-caution">{t('deleteAccount')}</span>}
          leading={<Icon name="shield" />}
          open={() => go({ name: 'deleteAccount' })}
        />
      </Group>
      <Action subtle onClick={logout}>
        {auth.logout}
      </Action>
      <Action subtle onClick={logoutEverywhere}>
        {auth.logoutEverywhere}
      </Action>
    </>
  );
}

export function DeleteAccount({ initial }: { initial?: WalletDeletionCheck | null } = {}) {
  const { api, submit } = useWallet();
  const { t, auth } = useLocale();
  const [check, setCheck] = useState<WalletDeletionCheck | null | undefined>(initial);
  const [attempt, retry] = useState(0);

  useEffect(() => {
    if (initial !== undefined) return;
    let active = true;
    setCheck(undefined);
    void api.deletionCheck().then(
      (result) => {
        if (active) setCheck(result);
      },
      () => {
        if (active) setCheck(null);
      }
    );
    return () => {
      active = false;
    };
  }, [api, attempt, initial]);

  if (check === undefined) return <p role="status">{auth.loading}</p>;
  if (check === null)
    return (
      <>
        <p role="alert" className="w-caution">
          {t('deleteCheckUnavailable')}
        </p>
        <Action onClick={() => retry((n) => n + 1)}>{auth.retry}</Action>
      </>
    );

  const canProceed = check.eligible && check.passkeyAvailable;

  return (
    <>
      <Group title={t('deleteWhatGoes')}>
        <p className="w-inset">{t('deleteWhatGoesBody')}</p>
      </Group>
      <Group title={t('deleteWhatStays')}>
        <p className="w-inset">{t('deleteWhatStaysBody')}</p>
        {check.retainedAccountingRows > 0 && (
          <p className="w-inset">
            {t('deleteRetainedCount').replace('{0}', String(check.retainedAccountingRows))}
          </p>
        )}
      </Group>
      <Group title={t('deleteExternal')}>
        <p className="w-inset">{t('deleteExternalBody')}</p>
        {check.externalCleanupPending.diditSessionCount > 0 && (
          <p className="w-inset">
            {t('deleteDiditNote').replace(
              '{0}',
              String(check.externalCleanupPending.diditSessionCount)
            )}
          </p>
        )}
        {check.externalCleanupPending.posthogApplicable && (
          <p className="w-inset">{t('deletePostHogNote')}</p>
        )}
      </Group>
      {!check.passkeyAvailable && (
        <Group>
          <p className="w-inset w-caution" role="alert">
            {t('passkeySite')}
          </p>
        </Group>
      )}
      {check.blockers.length > 0 && (
        <Group title={t('deleteBlockedTitle')}>
          {check.blockers.map((blocker) => {
            if (blocker.code === 'BALANCE_REMAINING') {
              return (
                <div key={blocker.code}>
                  <p className="w-inset w-caution" role="alert">
                    {t('deleteBalanceBlocked')}
                  </p>
                  {blocker.balances.map((entry) => (
                    <p key={entry} className="w-inset" dir="ltr">
                      {entry}
                    </p>
                  ))}
                </div>
              );
            }
            const key =
              blocker.code === 'PENDING_ACTIVITY'
                ? 'deletePendingBlocked'
                : blocker.code === 'SHARED_WORKSPACE'
                  ? 'deleteSharedBlocked'
                  : blocker.code === 'MEMORY_UNAVAILABLE'
                    ? 'deleteMemoryUnavailable'
                    : 'deleteCheckUnavailable';
            return (
              <p key={blocker.code} className="w-inset w-caution" role="alert">
                {t(key)}
              </p>
            );
          })}
        </Group>
      )}
      {canProceed && (
        <>
          <p className="w-caution">{t('deleteWarning')}</p>
          <Action onClick={() => submit({ kind: 'delete_account' })}>{t('deleteConfirm')}</Action>
        </>
      )}
    </>
  );
}

export function Support({ initial }: { initial?: WalletSupportSnapshot | null } = {}) {
  const { api, task, busy } = useWallet();
  const { t, auth, lang } = useLocale();
  const [snapshot, setSnapshot] = useState<WalletSupportSnapshot | null | undefined>(initial);
  const [attempt, retry] = useState(0);
  const [draft, setDraft] = useState('');
  const [messageId, setMessageId] = useState<string | null>(null);

  useEffect(() => {
    if (initial !== undefined) return;
    let active = true;
    setSnapshot(undefined);
    void api.support().then(
      (result) => {
        if (active) setSnapshot(result);
      },
      () => {
        if (active) setSnapshot(null);
      }
    );
    return () => {
      active = false;
    };
  }, [api, attempt, initial]);

  if (snapshot === undefined) return <p role="status">{auth.loading}</p>;
  if (snapshot === null)
    return (
      <>
        <p role="alert" className="w-caution">
          {t('supportUnavailable')}
        </p>
        <Action onClick={() => retry((n) => n + 1)}>{auth.retry}</Action>
      </>
    );

  const trimmed = draft.trim();
  const ticket = snapshot.ticket;
  const sendMessage = () => {
    if (!trimmed) return;
    const id = messageId ?? crypto.randomUUID();
    if (!messageId) setMessageId(id);
    return task(async () => {
      const sent = await api.sendSupportMessage({ id, text: trimmed });
      setSnapshot((current) => (current ? { ...current, ticket: sent.ticket } : current));
      setDraft('');
      setMessageId(null);
    });
  };
  const refreshThread = () =>
    task(async () => {
      setSnapshot(await api.support());
    });

  return (
    <>
      <Group title={t('supportTicketHeading')}>
        {ticket.status === 'ready' ? (
          <>
            <p className="w-inset">{t('supportInboxNote')}</p>
            {ticket.transcript.messages.length > 0 ? (
              <div className="w-support-thread" role="log" aria-live="polite">
                {ticket.transcript.messages.map((item) => (
                  <article key={item.id} className="w-support-msg" data-role={item.role}>
                    <header>
                      <strong>
                        {item.role === 'customer'
                          ? t('supportYou')
                          : item.role === 'notice'
                            ? t('supportNotice')
                            : item.ai
                              ? t('supportAutomatedReply')
                              : t('supportTeam')}
                      </strong>
                      {item.at && <small>{when(lang, item.at)}</small>}
                    </header>
                    <p>{item.text}</p>
                  </article>
                ))}
              </div>
            ) : (
              <p className="w-inset">{t('supportEmptyThread')}</p>
            )}
            {ticket.transcript.handoff && (
              <p className="w-inset" role="status">
                {t('supportWaitingTeam')}
              </p>
            )}
            {!ticket.transcript.handoff && ticket.transcript.checking && (
              <p className="w-inset" role="status">
                {t('supportChecking')}
              </p>
            )}
            <div className="w-support-composer">
              <Form
                submit={() => void sendMessage()}
                button={t('supportSend')}
                disabled={!trimmed}
              >
                <label>
                  <span>
                    {t('supportMessageLabel')}
                    <small>{trimmed.length}/2000</small>
                  </span>
                  <textarea
                    rows={3}
                    maxLength={2000}
                    placeholder={t('supportMessagePlaceholder')}
                    value={draft}
                    disabled={busy}
                    onChange={(event) => setDraft(event.target.value)}
                  />
                </label>
              </Form>
              <Action subtle onClick={() => void refreshThread()}>
                {t('refresh')}
              </Action>
            </div>
          </>
        ) : ticket.status === 'unconfigured' ? (
          <p className="w-inset">{t('supportNotConnected')}</p>
        ) : (
          <>
            <p className="w-inset w-caution" role="alert">
              {t(
                ticket.reason === 'rate_limited' ? 'supportRateLimited' : 'supportUnavailable'
              )}
            </p>
            <div className="w-support-composer">
              <Action subtle onClick={() => retry((n) => n + 1)}>
                {auth.retry}
              </Action>
            </div>
          </>
        )}
      </Group>
      <Group title={t('supportFaqHeading')}>
        {snapshot.faq.map((item, idx) => (
          <details key={item.id} className="w-faq-item" open={idx === 0}>
            <summary>{item.question}</summary>
            <p>{item.answer}</p>
          </details>
        ))}
      </Group>
      <Group title={t('supportPrivacyHeading')}>
        <p className="w-inset">{t('supportPrivacyNote')}</p>
        <Row
          title={t('supportPrivacyEmailLabel')}
          detail={<bdi dir="ltr">{snapshot.privacyEmail}</bdi>}
        />
        <a className="w-row" href={`/support?lang=${lang}`} target="_blank" rel="noopener noreferrer">
          <span className="w-row-label">{t('supportPublicPage')}</span>
          <Icon name="next" />
        </a>
      </Group>
    </>
  );
}

export function Limits() {
  const {
    view: { limits, capabilities },
    submit,
    alert,
  } = useWallet();
  const { t, lang } = useLocale();
  const fields = ['dailyLimit', 'singleLimit'] as const;
  if (!limits.maximumDailyCents) return <Blank>{t('limitUnavailable')}</Blank>;
  return (
    <>
      <Metrics
        items={[
          [t('limit24h'), money(lang, limits.dailyLimitCents)],
          [t('singleLimit'), money(lang, limits.singleTxLimitCents)],
          [
            t('spentLastDay'),
            limits.spentLast24hCents === null
              ? t('unavailableStatus')
              : money(lang, limits.spentLast24hCents),
          ],
        ]}
      />
      <p>{t(limits.spentLast24hCents === null ? 'limitUnavailable' : 'rollingLimit')}</p>
      {capabilities.policy && (
        <Form
          submit={(form) => {
            const dailyLimitCents = parseMinor(String(form.get('dailyLimit')));
            const singleTxLimitCents = parseMinor(String(form.get('singleLimit')));
            if (!dailyLimitCents || !singleTxLimitCents) return alert(t('invalidAmount'));
            if (singleTxLimitCents > dailyLimitCents) return alert(t('invalidLimit'));
            if (
              singleTxLimitCents > limits.maximumSingleCents ||
              dailyLimitCents > limits.maximumDailyCents
            )
              return alert(t('limitMaximum'));
            submit({ kind: 'policy', dailyLimitCents, singleTxLimitCents });
          }}
        >
          {fields.map((name) => (
            <label key={name}>
              <span>
                {t(name === 'dailyLimit' ? 'limit24h' : name)}
                <small>
                  {t('maximum')}{' '}
                  {money(
                    lang,
                    name === 'dailyLimit' ? limits.maximumDailyCents : limits.maximumSingleCents
                  )}
                </small>
              </span>
              <input
                inputMode="decimal"
                dir="ltr"
                required
                name={name}
                maxLength={16}
                defaultValue={(
                  (name === 'dailyLimit' ? limits.dailyLimitCents : limits.singleTxLimitCents) / 100
                ).toFixed(2)}
              />
            </label>
          ))}
          <p>{t('approvalHint')}</p>
        </Form>
      )}
    </>
  );
}

export function Savings() {
  const { view, submit, alert } = useWallet();
  const { t } = useLocale();
  const { vaults } = view.capabilities;
  const [id, choose] = useState(vaults[0]?.id ?? '');
  const [mode, setMode] = useState<'withdraw' | 'deposit'>('deposit');
  const vault = vaults.find((item) => item.id === id);
  if (!vault) return <Blank>{t('unavailable')}</Blank>;
  const available = mode === 'withdraw' ? vault.balanceCents : availableIn(view, vault.currency);
  return (
    <Form
      disabled={!available}
      submit={(form) => {
        const amountCents = parseMinor(String(form.get('amount')));
        if (!amountCents) return alert(t('invalidAmount'));
        if (available === null) return alert(t('unavailable'));
        if (amountCents > available) return alert(t('overBalance'));
        submit({ kind: 'savings', mode, vaultId: vault.id, amountCents });
      }}
    >
      <label>
        {t('vault')}
        <select value={vault.id} onChange={(e) => choose(e.target.value)}>
          {vaults.map((option) => (
            <option key={option.id} value={option.id}>
              {option.name}
            </option>
          ))}
        </select>
      </label>
      <div className="w-segment">
        {(['deposit', 'withdraw'] as const).map((op) => (
          <button type="button" key={op} aria-pressed={mode === op} onClick={() => setMode(op)}>
            {t(op === 'deposit' ? 'cashIn' : 'cashOut')}
          </button>
        ))}
      </div>
      <Amount currency={vault.currency} />
      {mode === 'deposit' ? (
        <PaymentSource currency={vault.currency} />
      ) : (
        <p>
          {t('destination')} · {t('primary')}
        </p>
      )}
      <Group>
        <Row
          title={t('locked')}
          side={<Money currency={vault.currency} cents={vault.balanceCents} />}
        />
      </Group>
      <p>{t('approvalHint')}</p>
    </Form>
  );
}
