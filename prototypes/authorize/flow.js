const stage = document.querySelector('#stage');
const sheet = document.querySelector('dialog');
const names = { send: 'Transfer', swap: 'Swap', withdraw: 'Withdrawal', deposit: 'Deposit' };
const ramp = (kind) => kind === 'withdraw' || kind === 'deposit';
let request;
const plane = `<svg class="origami" viewBox="0 0 50 48" aria-hidden="true">
<path d="M3 18 47 3 17 25Z" fill="#fff"/>
<path d="M17 25 47 3 21 32 17 42Z" fill="#9a8dcb"/>
<path d="M17 42 28 32 21 28Z" fill="#c9bdfb"/>
<path d="M21 28 47 3 37 43Z" fill="#efeaff"/></svg>`;
const format = (n, id = request.from) =>
  n.toLocaleString('en-US', {
    minimumFractionDigits: decimals(id),
    maximumFractionDigits: decimals(id),
  });
const units = (n, id) => format(n, id) + ' ' + id;
function reveal() {
  for (const band of stage.querySelectorAll('.band')) burn(band);
  for (const el of stage.querySelectorAll('.figure')) fit(el);
}

function makeSample(kind, from, to, route, draft) {
  const { amount, bank } = currencies[from];
  const sample = {
    kind,
    from,
    amount,
    id: 'PSL-' + (1000 + Math.floor(Math.random() * 9000)),
    expires: Date.now() + 300000,
  };
  if (kind === 'swap') {
    const receive = currencies[to].amount;
    const rate = receive / amount;
    const scale = 10 ** decimals(to);
    return { ...sample, to, rate, receive, minimum: Math.ceil(receive * 0.995 * scale) / scale };
  }
  if (ramp(kind)) {
    const fee = Number((amount / 125).toFixed(decimals(from)));
    return {
      ...sample,
      route,
      bank: route === 'EC' ? 'Pichincha' : bank,
      account: route === 'EC' ? '5930' : from === 'EURC' ? '7462' : '4820',
      fee,
      net: amount - fee,
    };
  }
  const person = draft?.person || currentContact();
  return {
    ...sample,
    person,
    recipient: person.name,
    phone: person.phone,
    amount: draft?.amount ?? amount,
  };
}
function start(kind, from, to, route, draft) {
  const reverse =
    kind === 'swap' &&
    request?.kind === 'swap' &&
    request.to === from &&
    request.from === to &&
    !request.outcome;
  if (ramp(kind) && !currencies[from].bank) from = 'USDC';
  if (!to || to === from) to = from === 'USDC' ? 'EURC' : 'USDC';
  sheet.close();
  if (!ramp(kind) || from !== 'USDC' || route !== 'EC') route = null;
  request = makeSample(kind, from, to, route, draft);
  surface(kind, from, {
    ...(route ? { route } : {}),
    ...(kind === 'swap' ? { to } : {}),
  });
  review();
  if (reverse) animateReversal();
}
function animateReversal() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const chips = stage.querySelectorAll('.pair .chip');
  const distance = chips[1].getBoundingClientRect().top - chips[0].getBoundingClientRect().top;
  const motion = { duration: 280, easing: 'cubic-bezier(.23,1,.32,1)' };
  chips.forEach((chip, i) => {
    const copy = chip.cloneNode(true);
    const box = stage.getBoundingClientRect(),
      pos = chip.getBoundingClientRect();
    copy.inert = true;
    copy.removeAttribute('data-action');
    copy.classList.add('clone');
    copy.style.left = pos.left - box.left - 1 + 'px';
    copy.style.top = pos.top - box.top - 1 + 'px';
    stage.append(copy);
    const delta = i === 0 ? distance : -distance;
    copy.animate(
      [
        { transform: 'translateY(' + delta + 'px)' },
        { transform: 'translate(' + (i === 0 ? -28 : 28) + 'px,' + delta * 0.5 + 'px)' },
        { transform: 'none' },
      ],
      motion
    ).onfinish = () => copy.remove();
    chip.animate([{ opacity: 0 }, { opacity: 0, offset: 0.95 }, { opacity: 1 }], motion);
  });
  stage
    .querySelector('.invert svg')
    .animate([{ transform: 'rotate(-90deg)' }, { transform: 'rotate(90deg)' }], motion);
}
function glyph(asset) {
  return currencies[asset].sign || icon('xlm');
}
function coin(asset) {
  return `<span class="coin" data-asset="${asset}" aria-hidden="true">${glyph(asset)}</span>`;
}
function chip(asset, field = 'from') {
  const label = request.route === 'EC' ? 'Ecuador · ' + asset : asset;
  return `<button class="chip" data-asset="${asset}" data-action="choose" data-value="${field}" aria-label="Change ${field === 'to' ? 'receive' : 'source'} currency, ${label}">${label}${flag(asset, request.route)}${icon('down')}</button>`;
}
function figure(asset, amount, label = asset) {
  const [whole, cents] = format(amount, asset).split('.');
  return `<div class="figure"><span class="sr">${format(amount, asset)} ${label}</span><span aria-hidden="true"><span class="prefix ${currencies[asset].sign.length > 1 || asset === 'KRW1' ? 'long' : ''}">${glyph(asset)}</span>${whole}${cents ? '<em>.' + cents + '</em>' : ''}</span></div>`;
}
function band(asset) {
  const interactive = request.kind !== 'swap';
  const tag = interactive ? 'button' : 'div';
  return `<${tag} class="band" data-route="${request.route || ''}" data-asset="${asset}" ${interactive ? 'data-action="replay" aria-label="Replay currency artwork"' : ''}><img src="${artwork(request.route === 'EC' ? 'ecuador' : asset.toLowerCase())}" alt=""></${tag}>`;
}
const row = (label, value) => `<div class="row"><span>${label}</span><b>${value}</b></div>`;
const brand = `<img class="brand" src="art/brand.svg" alt="Pasillo">`;
function header() {
  return `<header>${brand}<div class="utilities">
<button class="timer" data-action="time" aria-label="Request expiry">${icon('timer')}<time></time></button>
<button class="more-button" data-action="details" aria-label="Request details">${icon('more')}</button></div></header>`;
}
function target(q) {
  return q.kind === 'send'
    ? `${avatar(q.person)}<span>${q.recipient}</span>`
    : `${icon('bank')}${q.bank} •• ${q.account}`;
}
function recipient(q) {
  return `<div class="recipient">${q.kind === 'deposit' ? 'From' : 'To'} <button data-action="${q.kind === 'send' ? 'contacts' : 'details'}">${target(q)} ${icon('next')}</button></div>`;
}
function sendView(q) {
  return `<section class="payment">${band(q.from)}${chip(q.from)}
 ${figure(q.from, q.amount)}${recipient(q)}</section>
 <div class="facts">${row('From', 'Main wallet')}${row('WhatsApp', q.phone)}${row('Total debit', format(q.amount) + ' ' + q.from)}</div>`;
}
function swapView(q) {
  const side = (asset, amount, field) => `<section class="pair" data-asset="${asset}">${band(asset)}
 <div class="pair-label"><span>${field === 'from' ? 'You pay' : 'You receive'}</span>${chip(asset, field)}</div>
 ${figure(asset, amount)}</section>`;
  return `<div class="exchange">${side(q.from, q.amount, 'from')}
 <button class="invert" data-action="invert" aria-label="Reverse swap">${icon('swap')}</button>
 ${side(q.to, q.receive, 'to')}</div>
 <div class="facts">${row('Exchange rate', rate(q))}${row('Minimum received', units(q.minimum, q.to))}${row('Network fee', 'Sponsored')}</div>`;
}
function withdrawView(q) {
  const incoming = q.kind === 'deposit';
  const fiat = (n) => currencies[q.from].sign + format(n, q.from);
  return `<section class="payout">
<div class="directions"><button data-action="direction" data-value="deposit" aria-pressed="${incoming}">Deposit</button><button data-action="direction" data-value="withdraw" aria-pressed="${!incoming}">Withdraw</button></div>
<div class="slot">${band(q.from)}</div>
${chip(q.from)}
<div class="caption">${incoming ? 'Wallet receives' : 'Bank receives'}</div>
${figure(q.from, q.net)}${recipient(q)}</section>
<div class="facts">${row(incoming ? 'Bank debit' : 'Wallet debit', incoming ? fiat(q.amount) : units(q.amount, q.from))}${row(names[q.kind] + ' fee', fiat(q.fee))}${row('Estimated arrival', '1–2 business days')}</div>`;
}
function rate(q) {
  return (
    '1 ' +
    q.from +
    ' = ' +
    Number(q.rate.toPrecision(5)).toLocaleString('en-US', { maximumSignificantDigits: 5 }) +
    ' ' +
    q.to
  );
}
function review() {
  const q = request;
  const view = { send: sendView, swap: swapView, withdraw: withdrawView, deposit: withdrawView }[
    q.kind
  ];
  stage.innerHTML = `${header()}<h1 class="sr">Review ${names[q.kind].toLowerCase()}</h1>
 <div class="review">${view(q)}
 <div class="decision">
 <button class="slide" data-action="confirm" aria-label="Approve ${names[q.kind].toLowerCase()}"><span class="hint">Slide to ${q.kind === 'send' ? 'approve' : q.kind}</span>
 <span class="track-end">${icon('next')}${icon('next')}${icon('next')}</span>
 <span class="thumb"><span class="symbol">${glyph(q.from)}</span>${q.kind === 'send' ? plane : icon('check')}</span></button>
 <button class="decline" data-action="decline">Reject ${names[q.kind].toLowerCase()}</button></div></div>`;
  reveal();
  wireSlider(stage.querySelector('.slide'));
  tick();
}
function tick() {
  if (!request.expires || request.outcome) return;
  const remain = Math.ceil((request.expires - Date.now()) / 1000);
  if (remain <= 0) {
    resolve('expired');
    return;
  }
  const timer = stage.querySelector('time');
  timer.textContent =
    String(Math.floor(remain / 60)).padStart(2, '0') + ':' + String(remain % 60).padStart(2, '0');
  timer.parentElement.classList.toggle('urgent', remain <= 30);
}
function markedAmount(amount, asset, route) {
  return `<span class="marked-amount">${units(amount, asset)}${flag(asset, route)}</span>`;
}
function description(q) {
  const total = markedAmount(q.amount, q.from);
  if (q.kind === 'swap') return total + ' → ' + markedAmount(q.receive, q.to);
  if (q.kind === 'send') return total + ' to ' + q.recipient;
  if (q.kind === 'deposit')
    return markedAmount(q.net, q.from, q.route) + ' from ' + q.bank + ' •• ' + q.account;
  return (
    currencies[q.from].sign +
    format(q.net) +
    flag(q.from, q.route) +
    ' to ' +
    q.bank +
    ' •• ' +
    q.account
  );
}
function details(q) {
  const debit =
    q.kind === 'deposit'
      ? row('Bank debit', format(q.amount) + ' ' + currencies[q.from].iso + flag(q.from, q.route))
      : row('Wallet debit', markedAmount(q.amount, q.from, q.route));
  const extra =
    q.kind === 'swap'
      ? row('You receive', markedAmount(q.receive, q.to)) +
        row('Exchange rate', rate(q)) +
        row('Slippage limit', '0.5%') +
        row('Minimum received', units(q.minimum, q.to))
      : q.kind === 'send'
        ? row('Recipient', q.recipient) + row('WhatsApp', q.phone)
        : (q.route === 'EC' ? row('Bank country', 'Ecuador') : '') +
          row('Bank account', q.bank + ' •• ' + q.account) +
          row(names[q.kind] + ' fee', currencies[q.from].sign + format(q.fee)) +
          (q.kind === 'deposit'
            ? row('Wallet receives', units(q.net, q.from))
            : row('Bank payout', currencies[q.from].sign + format(q.net)));
  return `<div class="facts">${debit + extra + row(q.kind === 'deposit' ? 'To' : 'From', 'Main wallet') + row('Asset', q.from + ' · ' + currencies[q.from].issuer) + row('Network fee', 'Sponsored') + row('Requested via', 'WhatsApp') + row('Reference', q.id)}</div>`;
}
function openSheet(title, body) {
  sheet.innerHTML = `<header><h2 id="title">${title}</h2><button class="close" data-action="close" aria-label="Close">${icon('close')}</button></header>${body}`;
  if (!sheet.open) sheet.showModal();
  sheet.scrollTop = 0;
}
function ask(reject) {
  const q = request;
  const verb = reject ? 'Reject' : 'Approve';
  openSheet(
    verb + ' ' + names[q.kind].toLowerCase() + '?',
    `<p>${description(q)}</p>${details(q)}
 <button class="cta" data-action="${reject ? 'reject' : 'approve'}">${verb} ${names[q.kind].toLowerCase()}</button>
 <button class="back" data-action="close">Keep reviewing</button>`
  );
}
function receipt(q) {
  const approved = q.outcome === 'approved';
  const link = q.kind === 'send' && approved;
  const title = link
    ? 'Payment link ready'
    : q.outcome === 'expired'
      ? 'Link expired'
      : names[q.kind] + ' ' + (q.settled ? 'settled' : q.outcome);
  const status = approved ? 'check' : q.outcome === 'expired' ? 'timer' : 'close';
  stage.className = 'receipt';
  stage.innerHTML = `<header>${brand}<span class="tag">Demo</span></header>
 <div class="result">
 <div class="seal">${link ? flight.mark() : icon(status)}${approved ? coin(q.to || q.from) : ''}</div><h1 tabindex="-1">${title}</h1>
 <p>${description(q)}</p></div>
 <div class="facts">${row('Reference', q.id)}${link ? row('WhatsApp', q.phone) : row('Requested via', 'WhatsApp')}</div>
 <p class="disclaimer">${q.outcome === 'expired' ? 'Request a new link in WhatsApp.' : approved && !link && !q.settled ? 'Awaiting settlement. No real funds moved.' : 'Demo only. No funds moved.'}</p>
 ${approved && !link && !q.settled ? '<button class="back" data-action="settle">Preview settlement</button>' : ''}
 <button class="cta" data-action="${link ? 'deliver' : 'chat'}">${icon('chat')}${link ? 'Send link via WhatsApp' : 'Return to WhatsApp'}</button>
 <button class="back" data-action="reset">Restart demo</button>`;
  if (!link || lessMotion()) {
    stage.querySelector('h1').focus({ preventScroll: true });
  } else {
    const replay = document.createElement('button');
    replay.className = 'replay-flight';
    replay.title = 'Replay transfer animation';
    replay.setAttribute('aria-label', replay.title);
    replay.onclick = () => {
      if (lessMotion() || stage.classList.contains('flying')) return;
      const origin = stage.querySelector('.cta').getBoundingClientRect();
      flight.launch(q, {
        left: origin.right - 50,
        top: origin.top,
        width: 50,
        height: origin.height,
      });
    };
    stage.querySelector('.seal').append(replay);
  }
}
function chat(q) {
  const amount = format(q.amount) + ' ' + q.from;
  const prompt =
    q.kind === 'deposit'
      ? 'Deposit ' + format(q.amount) + ' ' + currencies[q.from].iso + ' from ' + q.bank
      : q.kind === 'send'
        ? 'Send ' + amount + ' to ' + q.recipient
        : q.kind === 'swap'
          ? 'Swap ' + amount + ' to ' + q.to
          : 'Withdraw ' + amount + ' to ' + q.bank;
  const text = {
    approved: 'Approval recorded. No funds moved in this demo.',
    rejected: 'Request rejected. Nothing was sent.',
    expired: 'This link expired. Request a new one to continue.',
  };
  stage.className = 'conversation';
  stage.innerHTML = `<header>${brand}<span class="tag">WhatsApp preview</span></header>
 <div class="thread">
 <div class="day">Today</div>
 <div class="bubble sent">${prompt}<span aria-hidden="true">✓✓</span></div>
 <div class="bubble incoming"><div class="quote">${coin(q.from)}<b>${names[q.kind]} request</b></div>
 <p>${description(q)}</p><small>${q.id}</small></div>
 <div class="bubble incoming">${text[q.outcome]}</div></div>
 <button class="cta" data-action="reset">New demo request</button>
 <button class="back" data-action="receipt">View decision</button>`;
  stage.querySelector('.cta').focus({ preventScroll: true });
}
function resolve(outcome) {
  const q = request;
  if (q.outcome) return;
  if (Date.now() >= q.expires) outcome = 'expired';
  if (outcome === 'approved' && q.kind !== 'deposit' && getBalance(q.from) < q.amount) {
    openSheet(
      'Insufficient balance',
      '<p>Your available balance is ' +
        units(getBalance(q.from), q.from) +
        '. Choose another currency or add funds first.</p><button class="cta" data-action="home">Return home</button>'
    );
    return;
  }
  q.outcome = outcome;
  logReview(q);
  sheet.close();
  const thumb = stage.querySelector('.thumb').getBoundingClientRect();
  receipt(q);
  if (q.kind === 'send' && outcome === 'approved' && !lessMotion()) flight.launch(q, thumb);
}
function wireSlider(button) {
  const thumb = button.querySelector('.thumb');
  const hint = button.querySelector('.hint');
  const end = button.querySelector('.track-end');
  let drag;
  let suppress = false;
  const reset = () => {
    drag = null;
    button.classList.remove('dragging', 'ready');
    thumb.style.transform = '';
    hint.style.opacity = '';
    end.style.opacity = '';
  };
  button.onpointerdown = (e) => {
    if (!e.isPrimary || e.button !== 0) return;
    suppress = false;
    if (!thumb.contains(e.target)) return;
    const offset = Math.max(
      0,
      thumb.getBoundingClientRect().left - button.getBoundingClientRect().left - 7
    );
    button.focus({ preventScroll: true });
    button.setPointerCapture(e.pointerId);
    drag = {
      id: e.pointerId,
      offset,
      x: e.clientX - offset,
      y: e.clientY,
      limit: button.clientWidth - thumb.offsetWidth - 12,
    };
    thumb.style.transform = 'translateX(' + offset + 'px)';
    button.classList.add('dragging');
  };
  const progress = (e) => Math.min(1, Math.max(0, (e.clientX - drag.x) / drag.limit));
  button.onpointermove = (e) => {
    if (drag?.id !== e.pointerId) return;
    const dx = e.clientX - drag.x;
    if (Math.abs(dx) > 4 || Math.abs(e.clientY - drag.y) > 4) suppress = true;
    if (Math.abs(e.clientY - drag.y) > 60) {
      reset();
      return;
    }
    const value = progress(e);
    thumb.style.transform = 'translateX(' + value * drag.limit + 'px)';
    hint.style.opacity = String(1 - value * 3);
    end.style.opacity = String(1 - value);
    button.classList.toggle('ready', value > 0.52);
  };
  button.onpointerup = (e) => {
    if (drag?.id !== e.pointerId) return;
    if (
      progress(e) >= 0.92 &&
      e.clientX - drag.x - drag.offset >= 18 &&
      Math.abs(e.clientY - drag.y) <= 60 &&
      button.isConnected
    )
      resolve('approved');
    else reset();
  };
  button.onlostpointercapture = button.onpointercancel = reset;
  button.onkeydown = (e) => {
    if (e.key === 'Escape' && drag) {
      suppress = true;
      reset();
    }
  };
  button.onclick = (e) => {
    if (suppress && e.detail) e.stopPropagation();
  };
}
sheet.addEventListener('click', (e) => {
  if (e.target !== sheet) return;
  const r = sheet.getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
    sheet.close();
});
document.addEventListener('click', (e) => {
  const button = e.target.closest('button');
  if (!button) return;
  const { action, value, field } = button.dataset;
  const { kind, from, to } = request;
  switch (action) {
    case 'sample':
      start(value, from, to);
      break;
    case 'reset':
      start(kind, from, to, request.route);
      break;
    case 'direction':
      start(value, from, null, request.route);
      stage.querySelector('.directions [aria-pressed=true]').focus({ preventScroll: true });
      break;
    case 'ecuador':
      start(kind, 'USDC', null, 'EC');
      break;
    case 'asset':
      if (value === request[field] && !request.route) sheet.close();
      else if (kind === 'swap' && [from, to].includes(value)) start(kind, to, from);
      else if (field === 'from') start(kind, value, to);
      else start(kind, from, value);
      stage.querySelector('.chip[data-value=' + field + ']').focus({ preventScroll: true });
      break;
    case 'invert':
      start(kind, to, from);
      stage.querySelector('.invert').focus({ preventScroll: true });
      break;
    case 'close':
      sheet.close();
      break;
    case 'details':
      openSheet(names[kind] + ' details', details(request));
      break;
    case 'time':
      openSheet(
        'Approval window',
        '<p>This sample link expires after five minutes. An expired request can’t be approved.</p><button class="cta" data-action="expire">Preview expiry</button>'
      );
      break;
    case 'expire':
      resolve('expired');
      break;
    case 'confirm':
      ask(false);
      break;
    case 'decline':
      ask(true);
      break;
    case 'approve':
      resolve('approved');
      break;
    case 'reject':
      resolve('rejected');
      break;
    case 'settle':
      if (request.outcome === 'approved' && kind !== 'send' && !request.settled) {
        request.settled = true;
        receipt(request);
      }
      break;
    case 'receipt':
      receipt(request);
      stage.querySelector('h1').focus({ preventScroll: true });
      break;
    case 'chat':
      chat(request);
      break;
  }
});
document.addEventListener('keydown', (e) => {
  if (e.target.closest?.('input,textarea,select,[contenteditable]')) return;
  if (sheet.open || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.repeat) return;
  if (e.key === 'p') stage.querySelectorAll('.band').forEach(burn);
  if (e.key === 'r' && request.expires)
    start(request.kind, request.from, request.to, request.route);
  if (['1', '2', '3'].includes(e.key))
    start(['send', 'swap', 'withdraw'][Number(e.key) - 1], request.from);
});
const params = new URLSearchParams(location.search);
const valid = (obj, key, fallback) =>
  Object.keys(obj).find((id) => id.toLowerCase() === key?.toLowerCase()) ?? fallback;
const initialView = valid(names, params.get('view'), null);
const initialAsset = valid(currencies, params.get('asset'), 'USDC');
if (params.get('view') === 'journey') showWallet('journey');
else if (initialView)
  start(initialView, initialAsset, valid(currencies, params.get('to'), null), params.get('route'));
else
  showWallet(
    [
      'activity',
      'merchant',
      'moneygram',
      'spending',
      'savings',
      'abroad',
      'identity',
      'permissions',
    ].includes(params.get('view'))
      ? params.get('view')
      : 'home'
  );
document.fonts.ready.then(() => {
  for (const el of stage.querySelectorAll('.figure')) fit(el);
});
setInterval(tick, 500);
document.addEventListener('visibilitychange', tick);
