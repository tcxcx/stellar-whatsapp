import { useState } from 'react';
import { ascii, parseMinor } from './api';
import {
  Action,
  Blank,
  Form,
  Group,
  Icon,
  Metrics,
  Money,
  Row,
  Status,
  money,
  when,
  useExpired,
  useLocale,
  useWallet,
  type WalletView,
} from './ui';

type Permission = WalletView['permissions'][number];
const cycles = {
  one_time: 'one_time',
  daily: 'reportDaily',
  weekly: 'draftWeek',
  monthly: 'draftMonth',
} as const;
function useStatus(row?: Permission) {
  const expired = useExpired(row?.expiresAt);
  const reviewExpired = useExpired(row?.reviewUntil);
  const reset = useExpired(row?.resetsAt);
  if (!row || row.status === 'unavailable') return 'unavailableStatus';
  if (row.status === 'revoked') return 'revoked';
  if (expired || reviewExpired) return 'expired';
  if (row.status === 'waiting') return reset ? 'active' : 'draftWaiting';
  if (row.status === 'used') return 'draftUsed';
  return row.status;
}
function PermissionRow({ item }: { item: Permission }) {
  const { go } = useWallet();
  const { t, lang } = useLocale();
  const status = useStatus(item);
  return (
    <Row
      leading={<Icon name={item.scopeKind === 'remittance' ? 'send' : 'exchange'} />}
      title={item.delegateLabel}
      detail={money(lang, item.maxPerTxCents) + ' · ' + t(cycles[item.recurrence])}
      side={<Status value={status} />}
      open={() => go({ name: 'permission', id: item.id })}
    />
  );
}
export function Permissions() {
  const { view, go } = useWallet();
  const { t } = useLocale();
  return (
    <>
      <div className="w-hero">
        <Icon name="timer" />
        <p>{t('draftTerms')}</p>
      </div>
      {view.capabilities.permissions && (
        <Action onClick={() => go({ name: 'newPermission' })}>
          {t('newPermission')}
          <Icon name="plus" />
        </Action>
      )}
      {view.permissions.length > 0 && (
        <Group>
          {view.permissions.map((item) => (
            <PermissionRow key={item.id} item={item} />
          ))}
        </Group>
      )}
    </>
  );
}

export function PermissionDetails({ id }: { id: string }) {
  const { view, submit, go } = useWallet();
  const { t, lang } = useLocale();
  const [confirm, setConfirm] = useState(false);
  const row = view.permissions.find((item) => item.id === id);
  const state = useStatus(row);
  if (!row) return <Blank />;
  const reset = state === 'active' && row.status === 'waiting';
  return (
    <>
      <div className="w-hero">
        <Status value={state} />
        <strong>{row.delegateLabel}</strong>
        <Money cents={row.maxPerTxCents} currency="USD" />
        <span>{t('singleLimit')}</span>
      </div>
      <Metrics
        items={[
          [t('dailyLimit'), money(lang, row.maxDailyCents)],
          [t('preparedToday'), money(lang, reset ? 0 : row.spentTodayCents)],
        ]}
      />
      <Group>
        {state === 'draftWaiting' && row.resetsAt && (
          <Row title={t('nextDraft')} detail={when(lang, row.resetsAt)} />
        )}
        {state === 'active' && (
          <Row
            title={t('availableNextDraft')}
            side={money(lang, reset ? row.maxPerTxCents : row.availableCents)}
          />
        )}
        <Row
          title={t('draftCycle')}
          detail={t(cycles[row.recurrence])}
          leading={<Icon name="timer" />}
          side={t(row.scopeKind === 'remittance' ? 'send' : 'swap')}
        />
        {row.allowedRecipients.map((value) => (
          <Row key={value} title={t('onlyFor')} detail={<bdi dir="ltr">{value}</bdi>} />
        ))}
        <Row title={t('expires')} detail={when(lang, row.expiresAt)} />
      </Group>
      {state === 'pending' && row.approvalId && (
        <Action onClick={() => go({ name: 'approval', id: row.approvalId! })}>
          {t('review')}
          <Icon name="next" />
        </Action>
      )}
      {state !== 'revoked' &&
        state !== 'expired' &&
        (confirm ? (
          <>
            <p className="w-caution" role="alert">
              {t('revokeDrafts')}
            </p>
            <Action
              onClick={() => submit({ kind: 'revoke_permission', id }, () => setConfirm(false))}
            >
              {t('confirm')}
            </Action>
            <Action subtle onClick={() => setConfirm(false)}>
              {t('cancel')}
            </Action>
          </>
        ) : (
          <Action subtle onClick={() => setConfirm(true)}>
            {t('revoke')}
          </Action>
        ))}
    </>
  );
}

export function NewPermission() {
  const { view, submit, alert } = useWallet();
  const { t } = useLocale();
  const [scope, choose] = useState<Permission['scopeKind']>('remittance');
  const [cycle, frequency] = useState<Permission['recurrence']>('daily');
  if (!view.capabilities.permissions) return <Blank />;
  const swap = view.capabilities.swapPairs.length > 0;
  const bounds = view.capabilities.permissionBounds;
  function review(form: FormData) {
    const delegateLabel = String(form.get('name') ?? '').trim();
    const maxPerTxCents = parseMinor(String(form.get('singleLimit')));
    const maxDailyCents =
      cycle === 'daily' ? parseMinor(String(form.get('dailyLimit'))) : maxPerTxCents;
    const expiresInHours = parseMinor(String(form.get('duration')), 0);
    if (
      !delegateLabel ||
      !maxPerTxCents ||
      !maxDailyCents ||
      maxPerTxCents < bounds.minCents ||
      maxPerTxCents > maxDailyCents ||
      maxDailyCents > bounds.maxDailyCents ||
      maxPerTxCents > bounds.maxSingleCents ||
      !expiresInHours ||
      expiresInHours < bounds.minHours ||
      expiresInHours > bounds.maxHours
    )
      return alert(t('permissionError'));
    const allowedRecipients = ascii(String(form.get('recipients') ?? ''))
      .split(/\r?\n/)
      .map((v) => v.replace(/[ ().-]/g, ''))
      .filter(Boolean);
    if (
      allowedRecipients.length > bounds.recipients ||
      allowedRecipients.some((v) => !/^\+?[1-9]\d{6,14}$|^[GCM][A-Z2-7]{55,68}$/.test(v))
    )
      return alert(t('permissionError'));
    submit({
      kind: 'permission',
      terms: {
        delegateLabel,
        maxPerTxCents,
        maxDailyCents,
        expiresInHours,
        allowedRecipients,
        allowedActions: [scope],
        recurrence: cycle,
      },
    });
  }
  return (
    <Form submit={review}>
      <p>{t('draftTerms')}</p>
      {swap && (
        <div className="w-segment">
          {(['remittance', 'fx_convert'] as const).map((kind) => (
            <button
              type="button"
              aria-pressed={scope === kind}
              key={kind}
              onClick={() => choose(kind)}
            >
              {t(kind === 'remittance' ? 'send' : 'swap')}
            </button>
          ))}
        </div>
      )}
      <label>
        {t('scopeName')}
        <input name="name" required dir="auto" maxLength={bounds.nameLength} />
      </label>
      <label>
        {t('draftCycle')}
        <select
          value={cycle}
          onChange={(event) => frequency(event.target.value as Permission['recurrence'])}
        >
          {Object.entries(cycles).map(([id, label]) => (
            <option key={id} value={id}>
              {t(label)}
            </option>
          ))}
        </select>
      </label>
      {(['singleLimit', 'dailyLimit'] as const).map((key) =>
        key === 'dailyLimit' && cycle !== 'daily' ? null : (
          <label key={key}>
            <span>
              {t(key)}
              <small>USD</small>
            </span>
            <input name={key} dir="ltr" required inputMode="decimal" maxLength={12} />
          </label>
        )
      )}
      <label>
        <span>
          {t('draftHours')}
          <small dir="ltr">
            {bounds.minHours}–{bounds.maxHours}
          </small>
        </span>
        <input
          name="duration"
          required
          inputMode="numeric"
          dir="ltr"
          maxLength={String(bounds.maxHours).length}
        />
      </label>
      <div hidden={scope !== 'remittance'}>
        <label>
          <span>
            {t('onlyFor')}
            <small>{t('optional')}</small>
          </span>
          <textarea
            disabled={scope !== 'remittance'}
            name="recipients"
            dir="ltr"
            rows={2}
            maxLength={bounds.recipients * (bounds.recipientLength + 1)}
          />
        </label>
        <p>{t('draftRecipients')}</p>
      </div>
      <p>{t('draftCount')}</p>
    </Form>
  );
}

export function LimitChoice({
  scope,
  currency,
  value,
  select,
}: {
  scope: Permission['scopeKind'];
  currency: string;
  value: string;
  select: (id: string) => void;
}) {
  const { view } = useWallet();
  const { t, lang } = useLocale();
  const relevant = view.permissions.filter((row) => row.scopeKind === scope);
  const now = Date.now();
  const next = relevant
    .flatMap((row) => [row.expiresAt, ...(row.resetsAt ? [row.resetsAt] : [])])
    .filter((iso) => Date.parse(iso) > now)
    .sort()[0];
  useExpired(next);
  const limits = relevant.filter(
    (row) =>
      (row.status === 'active' ||
        (row.status === 'waiting' && row.resetsAt && Date.parse(row.resetsAt) <= now)) &&
      Date.parse(row.expiresAt) > now
  );
  const selected = limits.find((row) => row.id === value);
  if (!value && (!limits.length || currency !== 'USD')) return null;
  return (
    <>
      <label>
        {t('permission')}
        <select value={value} onChange={(event) => select(event.target.value)}>
          <option value="">{t('noScope')}</option>
          {!!value && !selected && (
            <option disabled value={value}>
              {t('unavailableStatus')}
            </option>
          )}
          {limits.map((row) => (
            <option value={row.id} key={row.id}>
              {row.delegateLabel} ·{' '}
              {money(lang, row.status === 'waiting' ? row.maxPerTxCents : row.availableCents)}
            </option>
          ))}
        </select>
      </label>
      {!!value && (!selected || currency !== 'USD') && <p role="alert">{t('permissionError')}</p>}
      {selected && currency === 'USD' && (
        <p>
          {t('preparedToday')} ·{' '}
          {money(lang, selected.status === 'waiting' ? 0 : selected.spentTodayCents)} /{' '}
          {money(lang, selected.maxDailyCents)}
        </p>
      )}
    </>
  );
}
