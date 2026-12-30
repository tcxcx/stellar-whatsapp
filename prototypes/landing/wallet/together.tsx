import { useEffect, useState } from 'react';
import { fill } from '../../../packages/activity/src/text';
import { isolateLtr } from '../../../packages/i18n/src/locales';
import { isWaiting, progressOf } from '../../../packages/nearby/src/open-bill';
import type { SplitView } from '../../../packages/nearby/src/split';
import { availableIn } from './dashboard';
import { Group, Icon, money, Row, useLocale, useWallet } from './ui';

function useNearby() {
  const { app, view } = useWallet();
  return (to: 'send' | 'receive' | null) => {
    const { x, y, width, height } = document.querySelector('.w-phones')!.getBoundingClientRect();
    app!.tell({
      type: 'nearby',
      to,
      funds: view.capabilities.sendCurrencies.map((currency) => ({
        currency,
        availableCents: availableIn(view, currency),
      })),
      drop: { x: x + width / 2, y: y + height / 2 },
    });
  };
}

function Phones() {
  return (
    <svg className="w-phones" viewBox="0 0 76 48" aria-hidden="true">
      <defs>
        <linearGradient id="w-lava" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#e9d9ff" />
          <stop offset="0.45" stopColor="#a06bff" />
          <stop offset="1" stopColor="#4d12d6" />
        </linearGradient>
      </defs>
      <g fill="none" stroke="currentColor" strokeWidth="1.7" opacity="0.8">
        <rect x="5" y="9" width="19" height="34" rx="5" transform="rotate(14 14 26)" />
        <rect x="52" y="9" width="19" height="34" rx="5" transform="rotate(-14 62 26)" />
      </g>
      <path
        className="w-drop"
        fill="url(#w-lava)"
        d="M38 8c.9 5.2 3 8 5.300 10.800 2.300 2.800 3.900 5.300 3.900 8.700a9.200 9.200 0 0 1-18.400 0c0-3.400 1.600-5.900 3.900-8.700C35 16 37.100 13.200 38 8Z"
      />
    </svg>
  );
}

function Bills() {
  const { app, api, view } = useWallet();
  const { lang, t } = useLocale();
  const [bills, show] = useState<SplitView[]>([]);
  useEffect(() => {
    let current = true;
    api.splits().then(
      (splits) => current && show(splits.filter(isWaiting)),
      () => current && show([])
    );
    return () => {
      current = false;
    };
  }, [api, view]);
  function line(bill: SplitView) {
    const sum = (cents: number) => isolateLtr(money(lang, cents, bill.currency), lang);
    if (bill.role === 'guest')
      return bill.seat?.shareCents
        ? fill(t('yourShare'), sum(bill.seat.shareCents))
        : fill(t('atTable'), bill.host.name);
    if (bill.state === 'gathering') return fill(t('billToSplit'), sum(bill.totalCents));
    const { backCents, askedCents } = progressOf(bill);
    return fill(t('billIsBack'), sum(backCents), sum(askedCents));
  }
  return bills.map((bill) => (
    <button
      key={bill.splitId}
      type="button"
      className="glass w-bill"
      onClick={() => app!.tell({ type: 'split', splitId: bill.splitId })}
    >
      <span>
        <bdi>{bill.title ?? t('sharedBill')}</bdi>
        <small>{line(bill)}</small>
      </span>
      <Icon name="next" />
    </button>
  ));
}

export function Together({ privateMode }: { privateMode: boolean }) {
  const { app } = useWallet();
  const { t } = useLocale();
  const nearby = useNearby();
  if (!app) return null;
  return (
    <div className="w-together">
      <button type="button" className="glass" onClick={() => nearby(null)}>
        <Phones />
        <span>{t('together')}</span>
      </button>
      <button
        type="button"
        className="glass"
        onClick={() => app.tell({ type: 'split', splitId: null })}
      >
        <span>{t('splitBill')}</span>
        <Icon name="receipt" />
      </button>
      {!privateMode && <Bills />}
    </div>
  );
}

export function Near({ to }: { to: 'send' | 'receive' }) {
  const { app } = useWallet();
  const { t } = useLocale();
  const nearby = useNearby();
  if (!app) return null;
  return (
    <Group>
      <Row
        open={() => nearby(to)}
        title={t('together')}
        detail={t('togetherHow')}
        leading={<Phones />}
      />
    </Group>
  );
}
