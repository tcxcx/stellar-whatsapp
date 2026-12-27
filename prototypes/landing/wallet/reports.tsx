import { useEffect, useState } from 'react';
import type { SalesReport } from './api';
import {
  Action,
  Blank,
  BrandText,
  Group,
  Icon,
  Metrics,
  Money,
  Row,
  money,
  useLocale,
  useWallet,
  when,
} from './ui';

const labels = {
  daily: 'reportDaily',
  weekly: 'reportWeekly',
  biweekly: 'reportBiweekly',
  monthly: 'reportMonthly',
} as const;
type Frequency = SalesReport['cadences'][number];

function Delivery({ report }: { report: SalesReport }) {
  const { lang, t } = useLocale();
  const { view, submit, busy } = useWallet();
  const { available, schedule, cadences } = report;
  const [choice, setChoice] = useState<Frequency | undefined>();
  const selected = choice ?? schedule?.cadence ?? cadences[0];
  function change(cadence: Frequency | null) {
    void submit({ kind: 'schedule_report', cadence }, () => {
      setChoice(undefined);
    });
  }
  return (
    <Group title={<BrandText text={t('reportDelivery')} />}>
      <Row
        title={
          <span role="status">
            {schedule?.active ? t('reportActive') : schedule ? t('reportPaused') : t('reportOwner')}
          </span>
        }
        detail={<bdi dir="ltr">+{view.profile.phone.replace(/^\+/, '')}</bdi>}
        leading={<Icon name="chat" />}
      />
      {schedule?.lastSentAt && (
        <Row title={t('reportLast')} detail={when(lang, schedule.lastSentAt)} />
      )}
      {schedule?.lastError && (
        <p className="w-inset w-caution" role="status">
          {t('reportIssue')}
        </p>
      )}
      {schedule?.active && schedule.nextAt && (
        <Row
          title={t('reportNext')}
          detail={when(lang, schedule.nextAt)}
          side={t(labels[schedule.cadence])}
        />
      )}
      {available && selected ? (
        <div className="w-form w-delivery">
          <label>
            <span>{t('reportFrequency')}</span>
            <select
              value={selected}
              disabled={busy}
              onChange={(e) => setChoice(cadences.find((v) => v === e.target.value))}
            >
              {cadences.map((c) => (
                <option key={c} value={c}>
                  {t(labels[c])}
                </option>
              ))}
            </select>
          </label>
          {(!schedule?.active || schedule.cadence !== selected) && (
            <Action onClick={() => change(selected)}>
              {t(schedule?.active ? 'save' : 'reportStartSending')}
            </Action>
          )}
        </div>
      ) : (
        <p className="w-inset">{t('reportInactive')}</p>
      )}
      {schedule?.active && (
        <Action subtle onClick={() => change(null)}>
          {t('reportPause')}
        </Action>
      )}
    </Group>
  );
}

export function Reports() {
  const { api, view } = useWallet();
  const { t, lang, auth } = useLocale();
  const [period, setPeriod] = useState<{ from: string; to: string }>();
  const [report, setReport] = useState<SalesReport>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    let active = true;
    setFailed(false);
    void api.reports(period).then(
      (data) => {
        if (active) setReport(data);
      },
      () => {
        if (active) {
          setReport(undefined);
          setFailed(true);
        }
      }
    );
    return () => {
      active = false;
    };
  }, [api, period, view, retry]);
  if (failed)
    return (
      <>
        <Blank>{t('reportError')}</Blank>
        <Action onClick={() => setRetry((n) => n + 1)}>{auth.retry}</Action>
      </>
    );
  if (!report) return <p role="status">{auth.loading}</p>;
  const fmt = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeZone: 'UTC' });
  return (
    <>
      <Group>
        <Row
          title={<bdi>{fmt.formatRange(new Date(report.from), new Date(report.to))}</bdi>}
          detail={t('reportRange')}
          leading={<Icon name="timer" />}
          open={() => setEditing(!editing)}
        />
      </Group>
      {editing && (
        <form
          className="w-form"
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            const from = String(form.get('from')),
              to = String(form.get('to'));
            if (!from || !to || from > to) return;
            setReport(undefined);
            setPeriod({ from, to });
            setEditing(false);
          }}
        >
          <fieldset className="w-report-dates">
            <label>
              <span>{t('reportStart')}</span>
              <input
                name="from"
                required
                type="date"
                defaultValue={report.from}
                onInput={(e) => {
                  const end = e.currentTarget.form?.elements.namedItem('to');
                  if (end instanceof HTMLInputElement) end.min = e.currentTarget.value;
                }}
              />
            </label>
            <label>
              <span>{t('reportEnd')}</span>
              <input name="to" type="date" min={report.from} defaultValue={report.to} required />
            </label>
          </fieldset>
          <Action type="submit">{t('reportApply')}</Action>
        </form>
      )}
      {report.totals.length ? (
        report.totals.map((row) => (
          <div className="w-report" key={row.currency}>
            <div className="w-hero">
              <span>{t('reportNet')}</span>
              <Money cents={row.netCents} currency={row.currency} />
            </div>
            <Metrics
              items={[
                [
                  t('reportGross') + ' (' + row.salesCount.toLocaleString(lang) + ')',
                  money(lang, row.grossCents, row.currency),
                ],
                [
                  t('refunds') + ' (' + row.refundCount.toLocaleString(lang) + ')',
                  money(lang, row.refundCents, row.currency),
                ],
              ]}
            />
          </div>
        ))
      ) : (
        <Blank>{t('reportEmpty')}</Blank>
      )}
      <p className="w-inset">{t('reportData')}</p>
      <Delivery report={report} />
    </>
  );
}
