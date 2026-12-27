const tabs = document.querySelector('#tabs');
const controls = document.querySelector('#controls');
const destinations = {
  home: 'Home',
  activity: 'Activity',
  merchant: 'Merchant POS',
  moneygram: 'MoneyGram',
  tools: 'More',
};
tabs.innerHTML = Object.entries(destinations)
  .map(([id, title]) => `<button data-action="${id}">${icon(id)}<span>${title}</span></button>`)
  .join('');

function surface(view, asset, extra = {}) {
  sheet.close();
  journey.setView(view);
  const approval = Object.hasOwn(names, view);
  const current = approval && ramp(view) ? 'withdraw' : view;
  document.body.dataset.view = view;
  document.body.dataset.asset = asset;
  stage.dataset.kind = view;
  stage.className = approval ? '' : view === 'home' ? 'home' : 'service ' + view;
  tabs.hidden = approval;
  controls.hidden = !approval;
  for (const b of tabs.children)
    b.setAttribute(
      'aria-pressed',
      b.dataset.action === (Object.hasOwn(destinations, view) ? view : 'tools')
    );
  for (const b of menu.children) b.setAttribute('aria-pressed', b.dataset.value === current);
  const url = new URL(location.href);
  url.search = new URLSearchParams({ view, asset, ...extra });
  if (url.protocol !== 'file:') history.replaceState(null, '', url);
  if (window.scrollY) window.scrollTo(0, 0);
  window.pasilloSite?.change(view === 'journey');
}

function showWallet(view = 'home', direction) {
  if (request?.expires && !request.outcome) pendingReviews.add(request);
  const asset = view === 'home' && walletAsset ? walletAsset : 'USDC';
  request = { kind: view, from: asset };
  surface(view, asset);
  switch (view) {
    case 'journey':
      stage.replaceChildren();
      break;
    case 'home':
      dashboard();
      break;
    case 'activity':
      activity();
      break;
    case 'spending':
      spending();
      break;
    case 'merchant':
      merchant.open();
      break;
    case 'moneygram':
      moneygram.open(direction);
      break;
    case 'abroad':
      abroad.open();
      break;
    case 'identity':
      identity();
      break;
    case 'permissions':
      permissions();
      break;
    case 'savings':
      savings();
      break;
  }
}

let walletAsset = null;
let selectedSpendDay = null;
const openingBalances = Object.fromEntries(
  Object.entries(currencies).map(([id, c]) => [
    id,
    id === 'USDC' ? 6200.75 : c.amount * (id === 'EURC' ? 4 : id === 'XLM' ? 2 : 1),
  ])
);
const journal = [];
const pendingReviews = new Set();
const usdValue = (asset, amount) => (amount * currencies.USDC.amount) / currencies[asset].amount;
const dollars = (n) => '$' + format(n, 'USDC');
const roundAmount = (amount, id) => Number(amount.toFixed(decimals(id)));
const baseWeekDays = [
  {
    short: 'Mon',
    label: 'Monday',
    merchant: 14.5,
    transfers: 0,
    everyday: 27.6,
    note: 'Coffee shop & transit',
  },
  {
    short: 'Tue',
    label: 'Tuesday',
    merchant: 12.8,
    transfers: 0,
    everyday: 23,
    note: 'Lunch & corner market',
  },
  {
    short: 'Wed',
    label: 'Wednesday',
    merchant: 18.5,
    transfers: 25,
    everyday: 23,
    note: 'Family split & bakery',
  },
  {
    short: 'Thu',
    label: 'Thursday',
    merchant: 16.2,
    transfers: 0,
    everyday: 24,
    note: 'Pharmacy & groceries',
  },
  {
    short: 'Fri',
    label: 'Friday',
    merchant: 28,
    transfers: 15,
    everyday: 15,
    note: 'Dinner & shared cab',
  },
  {
    short: 'Sat',
    label: 'Saturday',
    merchant: 36,
    transfers: 45,
    everyday: 20,
    note: 'Weekend market & family send',
  },
  {
    short: 'Today',
    label: 'Today',
    merchant: 18,
    transfers: 0,
    everyday: 24,
    note: 'Sample purchases',
  },
];
const week = baseWeekDays.map((d) => Number((d.merchant + d.transfers + d.everyday).toFixed(2)));
const baseSavingsDays = [
  { short: 'Mon', label: 'Monday', amount: 60, note: 'Weekly auto-set-aside' },
  { short: 'Tue', label: 'Tuesday', amount: 40, note: 'Round-up transfer' },
  { short: 'Wed', label: 'Wednesday', amount: 50, note: 'Mid-week reserve' },
  { short: 'Thu', label: 'Thursday', amount: 45, note: 'Recurring save' },
  { short: 'Fri', label: 'Friday', amount: 75, note: 'Payday deposit' },
  { short: 'Sat', label: 'Saturday', amount: 50, note: 'Weekend reserve' },
  { short: 'Today', label: 'Today', amount: 40, note: 'Today’s set-aside' },
];
const priorWeeks = [
  { short: '3w ago', label: '3 weeks ago', spent: 398.4, saved: 307.5, income: 750 },
  { short: '2w ago', label: '2 weeks ago', spent: 361.2, saved: 333.75, income: 750 },
  { short: 'Last wk', label: 'Last week', spent: 370.06, saved: 346.5, income: 750 },
];
const savedOpening = 360;
const weeklyIncome = 750;
const netSaved = () =>
  roundAmount(
    savedOpening -
      journal.filter((e) => e.category === 'savings').reduce((n, e) => n + e.amount, 0),
    'USDC'
  );
const expiredLink = (q) =>
  q?.link &&
  q.link.state !== 'claimed' &&
  (q.link.state === 'expired' || Date.now() >= q.link.expires);
function getBalance(asset) {
  let balance = openingBalances[asset];
  for (const entry of journal) {
    if (expiredLink(entry.review) || (entry.review?.kind === 'deposit' && !entry.review.settled))
      continue;
    if (entry.asset === asset) balance += entry.amount;
    if (entry.credit?.asset === asset && entry.review?.settled) balance += entry.credit.amount;
  }
  return roundAmount(balance, asset);
}
function recordActivity(entry) {
  journal.unshift({ ...entry, at: Date.now() });
}
function logReview(q) {
  pendingReviews.delete(q);
  const approved = q.outcome === 'approved';
  const amount = q.kind === 'deposit' ? q.net : -q.amount;
  const credit = approved && q.kind === 'swap' ? { asset: q.to, amount: q.receive } : null;
  recordActivity({
    title: q.kind === 'send' ? q.recipient : names[q.kind],
    asset: q.from,
    amount: approved ? roundAmount(amount, q.from) : 0,
    credit,
    review: q,
  });
}
function walletTotal() {
  return Object.keys(currencies).reduce(
    (total, asset) => total + usdValue(asset, getBalance(asset)),
    0
  );
}
function insightsModel() {
  const totals = {
    merchant: baseWeekDays.reduce((n, d) => n + d.merchant, 0),
    transfers: baseWeekDays.reduce((n, d) => n + d.transfers, 0),
    everyday: baseWeekDays.reduce((n, d) => n + d.everyday, 0),
  };
  let todayLiveNet = 0;
  let todayLiveAdded = 0;
  let todayLiveCount = 0;
  let refunds = 0;
  let todaySavingsDelta = 0;
  let todaySavingsAdded = 0;
  let todaySavingsReleased = 0;

  for (const entry of journal) {
    if (!entry.amount) continue;
    if (entry.category === 'savings') {
      const moved = usdValue(entry.asset, -entry.amount);
      todaySavingsDelta += moved;
      if (moved > 0) todaySavingsAdded += moved;
      else todaySavingsReleased += -moved;
      continue;
    }
    if (entry.status === 'pending') continue;
    if (entry.review) {
      if (
        entry.review.kind !== 'send' ||
        entry.review.outcome !== 'approved' ||
        entry.review.link?.state !== 'claimed' ||
        entry.amount >= 0
      )
        continue;
      const usd = usdValue(entry.asset, -entry.amount);
      todayLiveNet += usd;
      todayLiveAdded += usd;
      todayLiveCount += 1;
      totals.transfers += usd;
      continue;
    }
    const isPos = /POS/i.test(entry.detail || '');
    const bucket = isPos ? 'merchant' : 'everyday';
    if (entry.amount < 0) {
      const usd = usdValue(entry.asset, -entry.amount);
      todayLiveNet += usd;
      todayLiveAdded += usd;
      todayLiveCount += 1;
      totals[bucket] += usd;
    } else {
      const usd = usdValue(entry.asset, entry.amount);
      todayLiveNet -= usd;
      refunds += usd;
      totals[bucket] -= usd;
    }
  }

  const rawDays = baseWeekDays.map((day, index) => {
    const base = week[index];
    const amount = Math.max(0, roundAmount(index === 6 ? base + todayLiveNet : base, 'USDC'));
    return {
      index,
      short: day.short,
      label: day.label,
      base,
      amount,
      note: day.note,
      liveCount: index === 6 ? todayLiveCount : 0,
    };
  });
  const spend = roundAmount(
    rawDays.reduce((sum, day) => sum + day.amount, 0),
    'USDC'
  );
  const days = rawDays.map((day) => ({
    ...day,
    sharePct: spend > 0 ? Math.round((day.amount / spend) * 100) : 0,
  }));
  const peakDay = days.reduce((best, day) => (day.amount >= best.amount ? day : best), days[0]);
  const prevWeek = priorWeeks[priorWeeks.length - 1];
  const prevSpend = prevWeek.spent;
  const spendDelta = (spend / prevSpend - 1) * 100;
  const dailyAvg = roundAmount(spend / 7, 'USDC');

  const categoryDefs = [
    { id: 'merchant', label: 'Merchant POS', tone: 'violet' },
    { id: 'transfers', label: 'Transfers & family', tone: 'electric' },
    { id: 'everyday', label: 'Everyday purchases', tone: 'iris' },
  ];
  const categorySum = categoryDefs.reduce((sum, c) => sum + Math.max(0, totals[c.id]), 0);
  const categories = categoryDefs.map((c) => {
    const amount = Math.max(0, roundAmount(totals[c.id], 'USDC'));
    return {
      ...c,
      amount,
      sharePct: categorySum > 0 ? Math.round((amount / categorySum) * 100) : 0,
    };
  });

  const saved = netSaved();
  const savingsRate = (saved / weeklyIncome) * 100;
  const prevSavingsRate = (prevWeek.saved / prevWeek.income) * 100;
  const savingsDeltaPp = savingsRate - prevSavingsRate;
  const savingsLit = Math.max(0, Math.min(35, Math.round(savingsRate * 0.35)));
  const buffer = Math.max(0, roundAmount(weeklyIncome - saved - spend, 'USDC'));
  const overIncome = Math.max(0, roundAmount(saved + spend - weeklyIncome, 'USDC'));
  const barTotal = Math.max(weeklyIncome, saved + spend, 1);
  const allocation = {
    saved,
    spent: spend,
    buffer,
    overIncome,
    savedPct: (saved / weeklyIncome) * 100,
    spentPct: (spend / weeklyIncome) * 100,
    bufferPct: (buffer / weeklyIncome) * 100,
    savedBar: (saved / barTotal) * 100,
    spentBar: (spend / barTotal) * 100,
    bufferBar: (buffer / barTotal) * 100,
  };

  const weeks = [
    ...priorWeeks.map((w, index) => ({
      ...w,
      index,
      buffer: Math.max(0, roundAmount(w.income - w.saved - w.spent, 'USDC')),
      rate: (w.saved / w.income) * 100,
    })),
    {
      index: 3,
      short: 'This wk',
      label: 'This week',
      spent: spend,
      saved,
      income: weeklyIncome,
      buffer,
      rate: savingsRate,
    },
  ];

  let runningSaved = 0;
  const savingsDays = baseSavingsDays.map((day, index) => {
    const amount = roundAmount(index === 6 ? day.amount + todaySavingsDelta : day.amount, 'USDC');
    runningSaved = roundAmount(runningSaved + amount, 'USDC');
    return {
      index,
      short: day.short,
      label: day.label,
      base: day.amount,
      amount,
      cumulative: Math.max(0, runningSaved),
      note: day.note,
    };
  });

  return {
    days,
    spend,
    prevSpend,
    spendDelta,
    spendDeltaLabel: change(spend, prevSpend),
    dailyAvg,
    peakDay,
    todayLiveAdded: roundAmount(todayLiveAdded, 'USDC'),
    todayLiveCount,
    refunds: roundAmount(refunds, 'USDC'),
    categories,
    saved,
    weeklyIncome,
    savingsRate,
    prevSavingsRate,
    savingsDeltaPp,
    savingsDeltaLabel: (savingsDeltaPp > 0 ? '+' : '') + savingsDeltaPp.toFixed(1) + 'pp',
    savingsLit,
    allocation,
    weeks,
    savingsDays,
    todaySavingsDelta: roundAmount(todaySavingsDelta, 'USDC'),
    todaySavingsAdded: roundAmount(todaySavingsAdded, 'USDC'),
    todaySavingsReleased: roundAmount(todaySavingsReleased, 'USDC'),
  };
}
function spendingDays() {
  return insightsModel().days.map((d) => d.amount);
}
function change(current, base) {
  const ratio = (current / base - 1) * 100;
  return (ratio >= 0 ? '+' : '') + ratio.toFixed(1) + '%';
}
function dots(heights, active) {
  return `<span class="dots" aria-hidden="true">${heights
    .map((h, x) =>
      Array.from(
        { length: 5 },
        (_, y) =>
          `<i class="${y >= h ? 'empty' : active(x, y) ? 'lit' : ''}" style="--i:${x + y}"></i>`
      ).join('')
    )
    .join('')}</span>`;
}
function spendDots(days, peak) {
  const max = Math.max(1, peak);
  return dots(
    days.map((n) => (n <= 0 ? 0 : Math.min(5, Math.round((n / max) * 5) + Number(n < max)))),
    (x) => days[x] === peak && peak > 0
  );
}
function savingsDots(lit) {
  return dots(Array(7).fill(5), (x, y) => (y === 4 ? 28 + x : x * 4 + y) < lit);
}
function dashboard() {
  const asset = walletAsset || 'USDC';
  const total = walletAsset ? getBalance(asset) : walletTotal();
  const model = insightsModel();
  const dayValues = model.days.map((d) => d.amount);
  stage.innerHTML = `<h1 class="sr">Pasillo wallet</h1>
 <button class="glass account" data-action="wallets" aria-label="Main Wallet · Choose balance">
 <span class="account-coin">${glyph(asset)}</span>
 <span>${walletAsset ? currencies[asset].name : 'Main Wallet'}<small>**** 2440</small></span>
 <span class="expand">${icon('down')}</span></button>
 <button class="glass balance" data-action="wallets">
 <span class="balance-title">${walletAsset ? 'Available balance' : 'Wallet Balance'}<span>${walletAsset || 'Est. USD'} ${flag(asset)}</span></span>
 ${figure(asset, total, walletAsset || 'USD')}
 <span class="change">${walletAsset ? currencies[asset].issuer : change(total, 6881.72)}<span>${walletAsset ? dollars(usdValue(asset, total)) : '30D'}</span></span></button>
 <div class="home-actions">
 <button class="glass" data-action="buy">Buy ${icon('plus')}</button>
 <button class="glass" data-action="compose">Send ${icon('forward')}</button>
 <button class="glass" data-action="sample" data-value="swap">Swap ${icon('exchange')}</button></div>
 <div class="insights">
 <button class="glass spending" data-action="spending">
 <b>${dollars(model.spend)}</b>Weekly Spending
 ${spendDots(dayValues, model.peakDay.amount)}
 <small>${model.spendDeltaLabel} · 7D</small></button>
 <button class="glass saving" data-action="savings"><b>${Math.round(model.savingsRate)}%</b>Savings Rate
 ${savingsDots(model.savingsLit)}
 <small>${model.savingsDeltaLabel} · 7D</small></button>
 </div>`;
  reveal();
}
function balances() {
  const assets = Object.keys(currencies)
    .map(
      (id) =>
        `<button class="option holding" data-action="holding" data-value="${id}" aria-pressed="${id === walletAsset}">
 <img class="thumbnail" src="${artwork(id.toLowerCase())}" alt="">
 <span>${id}<small>${currencies[id].name}</small></span>
 <b>${format(getBalance(id), id)}</b>${flag(id)}</button>`
    )
    .join('');
  openSheet(
    'Main Wallet',
    `<button class="option holding" data-action="holding" aria-pressed="${!walletAsset}">${icon('wallet')} All balances <b>${dollars(walletTotal())}</b>${flag('USDC')}</button>
 <p class="ledger-note">Estimated USD total at sample swap rates. Select a currency to see its available balance.</p>
 ${assets}`
  );
}
function spendDayDetail(model, index) {
  const day = model.days[index] || model.peakDay;
  const isPeak = day.index === model.peakDay.index && day.amount > 0;
  const prefix = isPeak ? 'Peak day · ' : '';
  let caption = day.note;
  if (day.index === 6) {
    if (model.todayLiveAdded > 0 && model.refunds > 0)
      caption = `+${dollars(model.todayLiveAdded)} demo purchases · −${dollars(model.refunds)} refunded`;
    else if (model.todayLiveAdded > 0)
      caption = `${dollars(day.base)} sample · +${dollars(model.todayLiveAdded)} demo purchases`;
    else if (model.refunds > 0)
      caption = `${dollars(day.base)} sample · −${dollars(model.refunds)} refunded`;
    else caption = 'Sample purchases · live transfers & POS land here';
  }
  return `<strong>${prefix}${day.short} · ${dollars(day.amount)} · ${day.sharePct}% of week</strong><small>${escapeText(caption)}</small>`;
}
function selectSpendDay(index) {
  if (!Number.isInteger(index) || index < 0 || index > 6) return;
  selectedSpendDay = index;
  const detail = stage.querySelector('#spend-day-detail');
  if (!detail) return;
  for (const b of stage.querySelectorAll('[data-action="spend-day"]')) {
    b.setAttribute('aria-pressed', String(Number(b.dataset.value) === index));
  }
  detail.innerHTML = spendDayDetail(insightsModel(), index);
}
function spending() {
  const model = insightsModel();
  const activeIndex =
    selectedSpendDay !== null && selectedSpendDay >= 0 && selectedSpendDay <= 6
      ? selectedSpendDay
      : model.peakDay.index;
  const dayValues = model.days.map((d) => d.amount);
  const maxDay = Math.max(1, model.peakDay.amount);
  const maxWeek = Math.max(1, ...model.weeks.map((w) => w.spent));
  const maxCat = Math.max(1, ...model.categories.map((c) => c.amount));
  const dayBars = model.days
    .map((day) => {
      const h = Math.max(10, Math.round((day.amount / maxDay) * 100));
      const isPeak = day.index === model.peakDay.index && day.amount > 0;
      const hasLive = day.index === 6 && (model.todayLiveCount > 0 || model.refunds > 0);
      return `<button type="button" class="bar-col${isPeak ? ' is-peak' : ''}${hasLive ? ' has-live' : ''}" data-action="spend-day" data-value="${day.index}" aria-pressed="${day.index === activeIndex}">
 <span class="sr">${day.label}, ${dollars(day.amount)}, ${day.sharePct}% of week</span>
 <span class="bar-track" aria-hidden="true"><i style="--h:${h}%"></i></span>
 <span class="bar-label" aria-hidden="true">${day.short}</span></button>`;
    })
    .join('');
  const categoryRows = model.categories
    .map((cat) => {
      const pct = Math.max(4, Math.round((cat.amount / maxCat) * 100));
      return `<div class="cat-row">
 <div class="cat-head"><span>${cat.label}</span><b>${dollars(cat.amount)}<small>${cat.sharePct}%</small></b></div>
 <span class="cat-track" aria-hidden="true"><i class="tone-${cat.tone}" style="--w:${pct}%"></i></span></div>`;
    })
    .join('');
  const refundRow =
    model.refunds > 0
      ? `<div class="refund-row"><span>Refunds credited<small>Subtracted from 7-day total</small></span><b>−${dollars(model.refunds)}</b></div>`
      : '';
  const weekCols = model.weeks
    .map((wk) => {
      const h = Math.max(16, Math.round((wk.spent / maxWeek) * 100));
      return `<div class="week-static${wk.index === 3 ? ' is-current' : ''}">
 <b>${dollars(wk.spent)}</b>
 <span class="week-track" aria-hidden="true"><i style="--h:${h}%"></i></span>
 <span>${wk.short}</span></div>`;
    })
    .join('');
  panel(
    'Weekly Spending',
    `<div class="wallet-scroll insight-body">
 <section class="insight-hero spending-hero">
 <div class="hero-copy">
 <span class="hero-eyebrow">Last 7 days · Est. USD</span>
 ${figure('USDC', model.spend, 'USD')}
 <div class="hero-meta"><span class="delta-pill">${model.spendDeltaLabel} vs last week</span><span>${dollars(model.dailyAvg)}/day</span></div>
 </div>
 <div class="hero-dots">${spendDots(dayValues, model.peakDay.amount)}</div>
 </section>
 <section class="insight-card" aria-label="7-day spending pattern">
 <div class="card-head"><h2>7-day pattern</h2><span>Peak · ${model.peakDay.short}</span></div>
 <div class="bar-chart" role="group" aria-label="Daily spending">${dayBars}</div>
 <div class="detail-pill" id="spend-day-detail" aria-live="polite">${spendDayDetail(model, activeIndex)}</div>
 </section>
 <section class="insight-card" aria-label="Spending by category">
 <div class="card-head"><h2>By category · 7D</h2><span>Excludes swaps & savings</span></div>
 <div class="cat-list">${categoryRows}${refundRow}</div>
 </section>
 <section class="insight-card" aria-label="4-week spending pattern">
 <div class="card-head"><h2>4-week pattern</h2><span>Last wk ${dollars(model.prevSpend)}</span></div>
 <div class="week-grid static">${weekCols}</div>
 </section>
 </div>
 <div class="insight-actions">
 <button class="cta" data-action="activity">View activity</button>
 <button class="back" data-action="savings">Savings Rate patterns ${icon('next')}</button>
 </div>`
  );
}

Object.assign(globalThis, {
  showWallet,
  logReview,
  balances,
  spending,
  spendingDays,
  insightsModel,
  selectSpendDay,
});
