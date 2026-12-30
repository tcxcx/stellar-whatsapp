import { useEffect, useRef, useState } from 'react';
import { fill } from '../../../packages/activity/src/text';
import type { Bill, GuestView, SplitCommand, SplitView } from '../../../packages/nearby/src/split';
import { BillDraft } from './bill-draft';
import { BillHost } from './bill-host';
import { Action, Chat, Group, Money, Row, Status, money, useLocale, useWallet } from './ui';

type Change = (command: SplitCommand) => Promise<boolean>;

export function BillGuest({ split, change }: { split: GuestView; change: Change }) {
  const { t, lang } = useLocale();
  const { back, go, submit } = useWallet();
  const { seat, requestId, state, currency, host, splitId } = split;
  const due = seat?.shareCents;
  const extras = (due ?? 0) - split.items.reduce((sum, item) => sum + item.cents, 0);
  const canPay = state === 'requested' && seat?.state === 'asked' && due != null && due > 0;
  const settled = seat?.state === 'paid' || seat?.state === 'cash';
  return (
    <>
      <Group title={split.title ?? t('sharedBill')}>
        <Row
          title={
            <bdi>
              {host.name} · •• {host.phoneEnding}
            </bdi>
          }
          detail={t('billHost')}
          side={<Money cents={split.totalCents} currency={currency} />}
        />
        {split.items.map(({ name, cents }, index) => (
          <Row
            key={index}
            title={<bdi>{name}</bdi>}
            side={<Money cents={cents} currency={currency} />}
          />
        ))}
        {split.items.length > 0 && extras !== 0 && (
          <Row title={t('billExtras')} side={<Money cents={extras} currency={currency} />} />
        )}
        {due != null && <Row title={fill(t('yourShare'), money(lang, due, currency))} />}
      </Group>
      {state === 'matching' && split.choices ? (
        <>
          <p>{t('billNumber')}</p>
          <div className="w-host-picks">
            {split.choices.map((number) => (
              <Action
                key={number}
                subtle
                onClick={() => change({ op: 'confirm', splitId, number })}
              >
                {number}
              </Action>
            ))}
          </div>
          <Action subtle onClick={() => change({ op: 'confirm', splitId, number: null })}>
            {t('billNoMatch')}
          </Action>
        </>
      ) : canPay && requestId ? (
        <>
          <Action onClick={() => submit({ kind: 'pay_request', id: requestId })}>
            {t('billApprove')}
          </Action>
          <Action subtle onClick={back}>
            {t('back')}
          </Action>
        </>
      ) : (
        <>
          <p role="status">
            {settled ? (
              <Status value="paid">{t(seat.state === 'cash' ? 'billCash' : 'paid')}</Status>
            ) : seat?.state === 'submitted' ? (
              t('submitted')
            ) : due === 0 ? (
              t('billNoShare')
            ) : state === 'closed' || seat?.state === 'stopped' ? (
              t('billClosed')
            ) : (
              t('billWait')
            )}
          </p>
          {state === 'seated' && seat && (
            <Action subtle onClick={() => change({ op: 'remove', splitId, seatId: seat.seatId })}>
              {t('billLeave')}
            </Action>
          )}
          {settled && (
            <Action onClick={() => go({ name: 'splitBill' }, true)}>{t('splitBill')}</Action>
          )}
          <Action subtle onClick={back}>
            {t('back')}
          </Action>
        </>
      )}
      <Chat />
    </>
  );
}

export function BillScreen({ id: splitId }: { id?: string }) {
  const { api, view, task, back, go } = useWallet();
  const { t, auth } = useLocale();
  const [table, setTable] = useState<SplitView>();
  const [unavailable, setUnavailable] = useState(false);
  const [version, reload] = useState(0);
  const pending = useRef(false);
  const sequence = useRef(0);

  useEffect(() => {
    if (!splitId || pending.current) return;
    const read = ++sequence.current;
    api.readSplit(splitId).then(
      (next) => {
        if (read !== sequence.current) return;
        setTable(next);
        setUnavailable(false);
      },
      () => {
        if (read === sequence.current) setUnavailable(true);
      }
    );
    return () => {
      sequence.current++;
    };
  }, [api, splitId, view, version]);

  const change: Change = async (command) => {
    let leave = false;
    let changed = false;
    await task(async () => {
      pending.current = true;
      sequence.current++;
      try {
        const next = await api.split(command);
        changed = true;
        if (command.op === 'open') go({ name: 'splitBill', id: next.splitId }, true);
        else if (command.op === 'close' || (command.op === 'remove' && next.role === 'guest'))
          leave = true;
        else setTable(next);
      } finally {
        pending.current = false;
        if (!leave && splitId) reload((n) => n + 1);
      }
    });
    if (leave) back();
    return changed;
  };

  if (!splitId) return <BillDraft open={(bill: Bill) => change({ op: 'open', bill })} />;
  if (!table && !unavailable) return <p role="status">{auth.loading}</p>;
  return (
    <>
      {unavailable && (
        <>
          <p role="alert">{t('billUnavailable')}</p>
          <Action subtle onClick={() => reload((n) => n + 1)}>
            {auth.retry}
          </Action>
        </>
      )}
      <div className="w-split-table" hidden={unavailable}>
        {table?.role === 'host' && <BillHost split={table} change={change} />}
        {table?.role === 'guest' && <BillGuest split={table} change={change} />}
      </div>
    </>
  );
}
