const escapeText = (value) =>
  String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
function option(action, title, caption, symbol, value = '') {
  return `<button class="tool-item" data-action="${action}" data-value="${value}"><span class="tool-icon">${icon(symbol)}</span><span>${escapeText(title)}<small>${escapeText(caption)}</small></span>${icon('next')}</button>`;
}
function tools() {
  openSheet(
    'Wallet tools',
    `<div class="tools">
 ${option('compose', 'WhatsApp payment', 'Send a link to a phone number', 'chat')}
 ${option('abroad', 'Send abroad', 'Choose a saved beneficiary', 'abroad')}
 ${option('sample', 'Bank transfer', 'Deposit or withdraw', 'bank', 'withdraw')}
 ${option('moneygram', 'MoneyGram', 'Deposit or withdraw cash', 'moneygram')}
 ${option('merchant', 'Merchant POS', 'Collect a payment or view sales', 'merchant')}
 ${option('activity', 'Activity & approvals', 'Review requests and find receipts', 'activity')}
 ${option('savings', 'Savings', 'See what you set aside', 'savings')}
 ${option('identity', 'Verification & limits', 'Check your identity status', 'shield')}
 ${option('journey', 'Explore Pasillo', 'A journey through the wallet', 'abroad')}
 ${option('permissions', 'Spending permissions', 'Review temporary access', 'timer')}
 </div>`
  );
}
function buy() {
  openSheet(
    'Add funds',
    `<p>Choose how to add money to your wallet.</p>
 ${option('sample', 'Bank deposit', 'Choose a bank and currency', 'bank', 'deposit')}
 ${option('moneygram', 'MoneyGram', 'Cash to USDC', 'moneygram', 'deposit')}
 ${option('sample', 'Swap assets', 'Use another wallet balance', 'swap', 'swap')}`
  );
}
function panel(title, content) {
  stage.innerHTML = `<header><button class="close" data-action="home" aria-label="Back to Home">${icon('back')}</button><h1 tabindex="-1">${title}</h1><span class="tag">Demo</span></header>${content}`;
  stage.querySelector('h1').focus({ preventScroll: true });
  reveal();
}
function entryState(e) {
  const q = e.review;
  if (!q) return e.status === 'pending' ? 'Pending' : 'Completed';
  if (q.outcome === 'rejected') return 'Rejected';
  if (q.outcome === 'expired' || expiredLink(q) || q.link?.state === 'expired') return 'Expired';
  if (q.kind === 'send')
    return q.link?.state === 'claimed' ? 'Claimed' : q.link ? 'Awaiting claim' : 'Link ready';
  return q.settled ? 'Settled' : 'Awaiting settlement';
}
function historyButton(e, i) {
  const q = e.review;
  const signed =
    q?.kind === 'deposit' && !q.settled ? '' : e.amount < 0 ? '−' : e.amount > 0 ? '+' : '';
  const amount = Math.abs(e.amount) || q?.amount;
  return `<button class="history-item" data-action="${q ? 'resume' : 'record'}" data-value="${i}">
 <span class="tool-icon">${q?.person ? avatar(q.person) : icon(q?.kind === 'swap' ? 'swap' : e.category === 'savings' ? 'savings' : e.amount < 0 ? 'send' : 'withdraw')}</span>
 <span>${escapeText(e.title)}<small>${entryState(e)}</small></span><b>${signed}${units(amount, e.asset)} ${flag(e.asset, q?.route)}</b></button>`;
}
function activity() {
  for (const q of pendingReviews)
    if (Date.now() >= q.expires) {
      q.outcome = 'expired';
      logReview(q);
    }
  const pending = [...pendingReviews]
    .map((q, i) =>
      option(
        'resume',
        'Review ' + names[q.kind].toLowerCase(),
        units(q.amount, q.from) + ' · ' + q.id,
        'timer',
        'pending-' + i
      )
    )
    .join('');
  panel(
    'Activity',
    `<div class="wallet-summary"><span>Estimated balance · USD</span>${figure('USDC', walletTotal(), 'USD')}</div>
 <div class="wallet-scroll">
 ${pending ? '<h2>Pending approvals</h2>' + pending : ''}
 ${journal.length ? '<h2>Recent activity</h2>' : ''}${journal.map(historyButton).join('')}
 <h2>Sample week</h2>
 ${[...week]
   .reverse()
   .map((n, i) =>
     historyButton(
       {
         title: i === 0 ? 'Today’s spending' : i === 1 ? 'Yesterday' : i + ' days ago',
         amount: -n,
         asset: 'USDC',
       },
       'day-' + i
     )
   )
   .join('')}
 </div>`
  );
}
function recordDetails(value) {
  const day = value.startsWith('day-');
  const entry = day ? null : journal[Number(value)];
  if (day) {
    const n = Number(value.slice(4));
    openSheet(
      'Daily spending',
      `<p>${n ? (n === 1 ? 'Yesterday' : n + ' days ago') : 'Today'} · Sample purchases</p>
  <div class="facts">${row('Wallet debit', dollars(week[6 - n]))}</div><button class="cta" data-action="spending">Weekly Spending</button>`
    );
  } else {
    openSheet(
      'Transaction details',
      `<p>${escapeText(entry.title)}</p><div class="facts">
  ${row('Status', entryState(entry))}${row(entry.amount < 0 ? 'Wallet debit' : 'Wallet credit', markedAmount(Math.abs(entry.amount), entry.asset))}
  ${row('Time', new Date(entry.at).toLocaleTimeString())}${row('Details', escapeText(entry.detail))}</div>
  <p>Prototype only. No real funds moved.</p>`
    );
  }
}
function resume(value) {
  const pending = value.startsWith('pending-');
  const q = pending ? [...pendingReviews][Number(value.slice(8))] : journal[Number(value)].review;
  if (!q) return;
  pendingReviews.delete(q);
  request = q;
  if (q.person) selected = q.person;
  surface(q.kind, q.from, {
    ...(q.to ? { to: q.to } : {}),
    ...(q.route ? { route: q.route } : {}),
  });
  if (!q.outcome) review();
  else if (q.link) senderChat(q);
  else {
    receipt(q);
    stage.querySelector('h1').focus({ preventScroll: true });
  }
}

let selectedSaveWeek = 3;
function rateFigure(rate) {
  const text = Math.max(0, rate).toFixed(1);
  const [whole, tenth] = text.split('.');
  return `<div class="figure"><span class="sr">${text}% savings rate</span><span aria-hidden="true">${whole}<em>.${tenth}%</em></span></div>`;
}
function saveWeekDetail(model, index) {
  const wk = model.weeks[index] || model.weeks[3];
  const note =
    wk.index === 3 && model.allocation.overIncome > 0
      ? `Includes ${dollars(model.allocation.overIncome)} from wallet balance`
      : `Unspent buffer · ${dollars(wk.buffer)}`;
  return `<strong>${wk.label} · ${wk.rate.toFixed(1)}% saved</strong>
  <div class="week-facts"><span>Set aside <b>${dollars(wk.saved)}</b></span><span>Spent <b>${dollars(wk.spent)}</b></span><span>Income <b>${dollars(wk.income)}</b></span></div>
  <small>${note}</small>`;
}
function selectSaveWeek(index) {
  if (!Number.isInteger(index) || index < 0 || index > 3) return;
  selectedSaveWeek = index;
  const detail = stage.querySelector('#save-week-detail');
  if (!detail) return;
  for (const b of stage.querySelectorAll('[data-action="save-week"]')) {
    b.setAttribute('aria-pressed', String(Number(b.dataset.value) === index));
  }
  detail.innerHTML = saveWeekDetail(insightsModel(), index);
}
function savings() {
  const model = insightsModel();
  const activeWeek = selectedSaveWeek >= 0 && selectedSaveWeek <= 3 ? selectedSaveWeek : 3;
  const { allocation } = model;
  const maxRate = Math.max(60, ...model.weeks.map((w) => w.rate));
  const maxContrib = Math.max(1, ...model.savingsDays.map((d) => Math.max(0, d.amount)));
  const weekButtons = model.weeks
    .map((wk) => {
      const h =
        wk.rate <= 0 ? 6 : Math.max(14, Math.min(100, Math.round((wk.rate / maxRate) * 100)));
      return `<button type="button" class="week-col${wk.index === 3 ? ' is-current' : ''}" data-action="save-week" data-value="${wk.index}" aria-pressed="${wk.index === activeWeek}">
 <span class="sr">${wk.label}, ${wk.rate.toFixed(1)}% savings rate, ${dollars(wk.saved)} set aside of ${dollars(wk.income)}</span>
 <b aria-hidden="true">${wk.rate.toFixed(1)}%</b>
 <span class="week-track" aria-hidden="true"><i style="--h:${h}%"></i></span>
 <span aria-hidden="true">${wk.short}</span></button>`;
    })
    .join('');
  const contribCols = model.savingsDays
    .map((day) => {
      const positive = Math.max(0, day.amount);
      const h = positive > 0 ? Math.max(14, Math.round((positive / maxContrib) * 100)) : 8;
      const signed = day.amount < 0 ? '−' + dollars(Math.abs(day.amount)) : dollars(day.amount);
      return `<div class="contrib-col${day.index === 6 ? ' is-today' : ''}${day.amount < 0 ? ' is-outflow' : ''}">
 <span class="sr">${day.label}: ${signed}, cumulative ${dollars(day.cumulative)}</span>
 <span class="contrib-track" aria-hidden="true"><i style="--h:${h}%"></i></span>
 <span class="contrib-label" aria-hidden="true">${day.short}</span></div>`;
    })
    .join('');
  const todaySummary =
    model.todaySavingsAdded > 0 && model.todaySavingsReleased > 0
      ? `+${dollars(model.todaySavingsAdded)} added · −${dollars(model.todaySavingsReleased)} moved back`
      : model.todaySavingsAdded > 0
        ? `+${dollars(model.todaySavingsAdded)} added to savings`
        : model.todaySavingsReleased > 0
          ? `−${dollars(model.todaySavingsReleased)} moved to wallet`
          : `${dollars(model.savingsDays[6].base)} scheduled set-aside`;
  const splitSegments = [
    ['seg-saved', allocation.savedBar],
    ['seg-spent', allocation.spentBar],
    ['seg-buffer', allocation.bufferBar],
  ]
    .filter(([, pct]) => pct > 0.05)
    .map(([cls, pct]) => `<i class="${cls}" style="width:${pct.toFixed(2)}%"></i>`)
    .join('');
  panel(
    'Savings Rate',
    `<div class="wallet-scroll insight-body">
 <section class="insight-hero savings-hero">
 <div class="hero-copy">
 <span class="hero-eyebrow">Weekly savings rate</span>
 ${rateFigure(model.savingsRate)}
 <p class="hero-sub">${dollars(model.saved)} set aside of ${dollars(model.weeklyIncome)} weekly income</p>
 <div class="hero-meta"><span class="delta-pill">${model.savingsDeltaLabel} · 7D</span><span>Prev ${model.prevSavingsRate.toFixed(1)}%</span></div>
 </div>
 <div class="hero-dots">${savingsDots(model.savingsLit)}</div>
 </section>
 <section class="insight-card" aria-label="Weekly income split">
 <div class="card-head"><h2>Weekly income split</h2><span>${dollars(model.weeklyIncome)}</span></div>
 <div class="split-bar" aria-hidden="true">${splitSegments}</div>
 <div class="split-legend">
 <div class="legend-item"><span class="legend-label"><i class="swatch seg-saved" aria-hidden="true"></i>Set aside</span><b>${dollars(allocation.saved)}</b><small>${allocation.savedPct.toFixed(1)}%</small></div>
 <div class="legend-item"><span class="legend-label"><i class="swatch seg-spent" aria-hidden="true"></i>Spent</span><b>${dollars(allocation.spent)}</b><small>${allocation.spentPct.toFixed(1)}%</small></div>
 <div class="legend-item"><span class="legend-label"><i class="swatch seg-buffer" aria-hidden="true"></i>Unspent buffer</span><b>${dollars(allocation.buffer)}</b><small>${allocation.bufferPct.toFixed(1)}%</small></div>
 </div>
 ${allocation.overIncome > 0 ? `<p class="split-note">Includes ${dollars(allocation.overIncome)} from wallet balance above weekly income.</p>` : ''}
 </section>
 <section class="insight-card" aria-label="4-week savings rate pattern">
 <div class="card-head"><h2>4-week pattern</h2><span>Tap a week</span></div>
 <div class="week-grid interactive" role="group" aria-label="Weekly savings rate">${weekButtons}</div>
 <div class="detail-pill" id="save-week-detail" aria-live="polite">${saveWeekDetail(model, activeWeek)}</div>
 </section>
 <section class="insight-card" aria-label="7-day savings contributions">
 <div class="card-head"><h2>7-day contributions</h2><span>${dollars(model.saved)} total</span></div>
 <div class="contrib-grid">${contribCols}</div>
 <div class="facts compact-facts">${row('Available to save', markedAmount(getBalance('USDC'), 'USDC'))}${row('Today’s activity', escapeText(todaySummary))}</div>
 </section>
 </div>
 <div class="insight-actions">
 <button class="cta" data-action="save">Add to savings ${icon('plus')}</button>
 <div class="insight-subactions">
 <button class="pill-btn" data-action="release" ${model.saved <= 0 ? 'disabled' : ''}>Move back to wallet</button>
 <button class="pill-btn" data-action="spending">Weekly Spending ${icon('next')}</button>
 </div>
 </div>`
  );
}
function adjustSavings(add) {
  const limit = add ? getBalance('USDC') : netSaved();
  const title = add ? 'Add to savings' : 'Move to wallet';
  const fallback = Math.min(25, limit);
  openSheet(
    title,
    `<form class="wallet-form"><label>Amount in USDC<input aria-label="Savings amount" name="amount" inputmode="decimal" maxlength="10" required value="${fallback}"></label><small>Available · ${dollars(limit)}</small><p role="alert"></p><button class="cta">Review</button></form>`
  );
  sheet.querySelector('form').onsubmit = (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const val = form.elements.amount.value;
    const amount = Number(val);
    if (!/^\d+(\.\d{1,2})?$/.test(val) || amount <= 0 || amount > limit) {
      form.querySelector('[role=alert]').textContent =
        'Enter a positive amount within your available balance.';
      return;
    }
    const change = amount * (add ? 1 : -1);
    openSheet(
      title,
      `<div class="facts">${row('Amount', markedAmount(amount, 'USDC'))}
   ${row('Savings after', dollars(netSaved() + change))}${row('USDC after', dollars(getBalance('USDC') - change))}</div>
   <p>Design preview only. This changes your sample balances in this tab.</p>
   <button class="cta" id="confirm-saving">Confirm demo transfer</button><button class="back" data-action="close">Cancel</button>`
    );
    sheet.querySelector('#confirm-saving').onclick = () => {
      recordActivity({
        title,
        asset: 'USDC',
        amount: -change,
        category: 'savings',
        detail: 'Savings preview',
      });
      selectedSaveWeek = 3;
      showWallet('savings');
    };
  };
}
function identity() {
  panel(
    'Verification & limits',
    `<div class="wallet-summary"><span class="identity-icon">${icon('shield')}</span><h2>Identity verification</h2><p>Check the steps before you start.</p></div>
 <div class="facts">${row('Identity', 'Not started') + row('Daily limit', 'Unavailable') + row('Provider', 'Didit')}</div>
 <p class="support-copy">Your daily limit depends on your account and verification status. This demo does not access identity documents.</p>
 <button class="cta" data-action="verify">Preview verification</button><button class="back" data-action="permissions">Spending permissions</button>`
  );
}
function verify() {
  openSheet(
    'Verify with Didit',
    `<p>In Pasillo, you open the verification link from WhatsApp and follow Didit’s prompts. You can check your status again after review.</p>
 <div class="facts">${row('Next step', 'Provider handoff') + row('Live session', 'Unavailable in demo')}</div>
 <button class="cta" data-action="close">Got it</button>`
  );
}

const permissionsList = [];
function permissions() {
  const list = permissionsList
    .map((item, i) =>
      option(
        'permission-info',
        item.label,
        (item.end > Date.now() ? 'Active preview' : 'Expired') +
          ' · ' +
          dollars(item.daily) +
          ' per day',
        'timer',
        i
      )
    )
    .join('');
  panel(
    'Spending permissions',
    `<div class="wallet-summary"><span class="identity-icon">${icon('timer')}</span><h2>Temporary access</h2><p>Limit what a delegate can spend and when the permission ends.</p></div>
 <div class="wallet-scroll">${list || '<p class="support-copy">No permissions in this demo yet.</p>'}</div>
 <button class="cta" data-action="permission-new">Set a spending limit</button>
 <button class="back" data-action="identity">Verification & limits</button>`
  );
}
function permissionInfo(item, staging = false) {
  openSheet(
    staging ? 'Review permission' : 'Spending permission',
    `<p>${escapeText(item.label)} · Transfers</p><div class="facts">
 ${row('Per transfer', dollars(item.cap)) + row('Daily limit', dollars(item.daily)) + row('Used today', '$0.00') + row('Expires', new Date(item.end).toLocaleString())}</div>
 <p>Sample access only. This demo grants no wallet permissions.</p>
 ${staging ? '<button class="cta" id="approve-limit">Simulate passkey approval</button>' : ''}
 <button class="back" data-action="close">${staging ? 'Cancel' : 'Done'}</button>`
  );
  if (staging)
    sheet.querySelector('#approve-limit').onclick = () => {
      permissionsList.unshift(item);
      showWallet('permissions');
    };
}
function newPermission() {
  openSheet(
    'New permission',
    `<form class="wallet-form">
 <label>Delegate name<input name="delegate" required maxlength="32" value="Travel allowance"></label>
 <label>Per transfer · USD<input name="cap" type="number" min="1" max="999999" step=".01" required value="20"></label>
 <label>Per day · USD<input name="daily" type="number" min="1" max="999999" step=".01" required value="50"></label>
 <label>Duration in hours<input name="hours" type="number" min="1" max="720" step="1" required value="24"></label>
 <p role="alert"></p><button class="cta">Review permission</button></form>`
  );
  sheet.querySelector('form').onsubmit = (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const { delegate, cap, daily, hours } = form.elements;
    const label = delegate.value.trim();
    if (!label || Number(cap.value) > Number(daily.value)) {
      form.querySelector('[role=alert]').textContent = label
        ? 'The daily cap must cover one transfer.'
        : 'Enter a delegate name.';
      return;
    }
    permissionInfo(
      {
        label,
        cap: Number(cap.value),
        daily: Number(daily.value),
        end: Date.now() + Number(hours.value) * 3600000,
      },
      true
    );
  };
}

document.addEventListener('click', (event) => {
  const b = event.target.closest('button[data-action]');
  if (!b) return;
  const { action, value } = b.dataset;
  switch (action) {
    case 'journey':
    case 'home':
    case 'activity':
    case 'spending':
    case 'savings':
    case 'identity':
    case 'permissions':
    case 'merchant':
    case 'moneygram':
    case 'abroad':
      showWallet(action, value);
      break;
    case 'tools':
      tools();
      break;
    case 'buy':
      buy();
      break;
    case 'wallets':
      balances();
      break;
    case 'holding':
      walletAsset = value || null;
      showWallet();
      break;
    case 'spend-day':
      selectSpendDay(Number(value));
      break;
    case 'save-week':
      selectSaveWeek(Number(value));
      break;
    case 'resume':
      resume(value);
      break;
    case 'record':
      recordDetails(value);
      break;
    case 'save':
    case 'release':
      adjustSavings(action === 'save');
      break;
    case 'verify':
      verify();
      break;
    case 'permission-new':
      newPermission();
      break;
    case 'permission-info':
      permissionInfo(permissionsList[Number(value)]);
      break;
  }
});

Object.assign(globalThis, { activity, savings, identity, permissions, selectSaveWeek });
