globalThis.moneygram = (() => {
  const modes = {
    deposit: { name: 'Deposit', title: 'Cash deposit', from: 'Cash', to: 'Wallet' },
    withdraw: { name: 'Withdraw', title: 'Cash withdrawal', from: 'Wallet', to: 'Cash' },
  };
  let draft;
  let preview;
  let timer;

  const note = `<svg class="mg-note" viewBox="0 0 340 120" aria-hidden="true">
    <defs>
      <linearGradient id="mg-paper" x2=".82" y2="1">
        <stop stop-color="#fff7ff"/><stop offset=".25" stop-color="#dcc7ff"/>
        <stop offset=".6" stop-color="#ab82ff"/><stop offset="1" stop-color="#6e38ff"/>
      </linearGradient>
      <linearGradient id="mg-wave"><stop stop-color="#884aff" stop-opacity="0"/><stop offset=".5" stop-color="#f1dcff"/><stop offset="1" stop-color="#884aff" stop-opacity="0"/></linearGradient>
      <g id="mg-bill">
        <rect x="-61" y="-31" width="122" height="62" rx="8" fill="url(#mg-paper)" stroke="#fff" stroke-opacity=".68"/>
        <path d="M-47-24H47q0 7 7 7v34q-7 0-7 7h-94q0-7-7-7v-34q7 0 7-7Z" fill="none" stroke="#4c2094" stroke-opacity=".62"/>
        <circle r="21" fill="#240f66" fill-opacity=".65"/>
        <g stroke="#432082" fill="none"><circle cx="-38" r="5"/><circle cx="38" r="5"/></g>
        <path d="M6-8Q4-11-1-11C-10-11-10-1 0 0S10 11 0 11Q-4 11-7 8M0-15V15" stroke="#fcf7ff" stroke-width="2.8" stroke-linecap="round" fill="none"/>
      </g>
    </defs>
    <g stroke="url(#mg-wave)" stroke-width=".7" opacity=".5" fill="none">
      ${Array.from({ length: 22 }, (_, n) => `<path d="M0 ${8 + n * 4} Q76 ${144 - n * 3} 170 64T340 ${102 - n * 4}"/>`).join('')}
    </g>
    <g transform="translate(170 58)">
      <use href="#mg-bill" transform="translate(11 9) rotate(12)" opacity=".46"/>
      <use href="#mg-bill" transform="translate(4 4) rotate(1)" opacity=".75"/>
      <use href="#mg-bill" transform="rotate(-12)"/>
    </g>
    <path fill="#fff" d="M80 23q1 11 10 12-9 1-10 12-1-11-10-12 9-1 10-12M258 59q0 8 8 9-8 1-8 9-1-8-8-9 7-1 8-9"/>
  </svg>`;

  function display(title, back, content) {
    clearInterval(timer);
    stage.innerHTML = `<header>
      <button class="more-button mg-back" ${back ? 'data-mg="edit"' : 'data-action="home"'} aria-label="${back ? 'Back to amount' : 'Back to Home'}">${icon('next')}</button>
      <h1 tabindex="-1">${title}</h1>
      <button class="more-button" data-mg="info" aria-label="About MoneyGram">?</button>
    </header>${content}`;
    stage.querySelector('h1').focus({ preventScroll: true });
    reveal();
  }

  function amount() {
    return Number(draft.raw.replace(',', '.'));
  }

  function eligibility() {
    const balance = getBalance('USDC');
    if (!Number.isFinite(balance)) return 'Link a wallet to continue.';
    if (!/^\d+(?:[.,]\d{1,2})?$/.test(draft.raw) || amount() <= 0)
      return 'Enter a positive amount with up to two decimals.';
    if (draft.kind === 'withdraw' && amount() > balance)
      return 'This exceeds your available balance.';
    return '';
  }

  function edit() {
    const mode = modes[draft.kind];
    const balance = getBalance('USDC');
    const resume = preview
      ? `<button class="mg-link" data-mg="resume">${icon('timer')} View ${modes[preview.kind].title.toLowerCase()} preview ${icon('next')}</button>`
      : '';
    display(
      'MoneyGram',
      false,
      `<form class="mg-body" id="mg-cash" novalidate>
      <div class="directions" role="group" aria-label="Cash direction">
        ${Object.entries(modes)
          .map(
            ([key, option]) =>
              `<button type="button" data-mg="${key}" aria-pressed="${draft.kind === key}">${option.name}</button>`
          )
          .join('')}
      </div>
      <div>${note}<label class="mg-route" for="mg-input">${mode.from} <span>→</span> ${mode.to} · USDC</label></div>
      <div class="mg-entry">
        <input id="mg-input" inputmode="decimal" autocomplete="off" maxlength="12" placeholder="0.00" aria-label="Amount in USDC" aria-describedby="mg-balance mg-error" required>
        <small id="mg-balance">${Number.isFinite(balance) ? format(balance, 'USDC') + ' USDC available' : 'Wallet required'}</small>
      </div>
      <div class="mg-options">${[25, 50, 100, 250].map((n) => `<button type="button" data-mg="preset" value="${n}">${n}</button>`).join('')}</div>
      <p id="mg-error" role="alert"></p>
      <button class="cta" type="submit">Review ${mode.title.toLowerCase()} ${icon('next')}</button>
    </form>
    ${resume || '<p class="mg-footnote">Preview only · No money moves</p>'}`
    );
    const input = stage.querySelector('#mg-input');
    input.value = draft.raw;
    sizeInput(input);
    input.addEventListener('focus', () => input.select());
    input.addEventListener('input', () => {
      draft.raw = input.value;
      input.removeAttribute('aria-invalid');
      stage.querySelector('#mg-error').textContent = '';
      sizeInput(input);
    });
    input.form.addEventListener('submit', (event) => {
      event.preventDefault();
      const problem = eligibility();
      if (problem) {
        input.setAttribute('aria-invalid', 'true');
        stage.querySelector('#mg-error').textContent = problem;
        input.focus();
        return;
      }
      review();
    });
  }

  function sizeInput(input) {
    input.style.setProperty('--digits', Math.max(6, input.value.length + 1));
  }

  function review() {
    const mode = modes[draft.kind];
    display(
      'Review ' + (draft.kind === 'deposit' ? 'deposit' : 'withdrawal'),
      true,
      `<section class="mg-body">
      <div>${note}<p class="mg-route">${mode.title} · USDC</p>${figure('USDC', amount())}</div>
      <div class="facts">${row('From', mode.from)}${row('To', mode.to)}${row('Cash amount', 'Set by MoneyGram')}${row('Fees', 'Pending quote')}</div>
      <p class="mg-description">Link your wallet and sign in with MoneyGram to check eligibility and confirm the final amounts.</p>
      <button class="cta" data-mg="handoff">Preview handoff ${icon('send')}</button>
    </section><button class="mg-link" data-mg="edit">Edit amount</button>`
    );
  }

  function track() {
    const expired = Date.now() >= preview.expiresAt;
    const mode = modes[preview.kind];
    display(
      'MoneyGram',
      false,
      `<section class="mg-body">
      <div><button class="mg-countdown" data-mg="timer" aria-label="Preview expiry">${icon('timer')} <span></span></button>
      <h2>${expired ? 'Preview expired' : 'Sign-in required'}</h2>
      <p class="mg-route">${mode.title} · ${format(preview.amount, 'USDC')} USDC</p></div>
      <ol class="mg-timeline">
        <li><b>Preview saved in this tab</b><small>No request sent to MoneyGram.</small></li>
        <li><b>Sign in with MoneyGram</b><small>${expired ? 'Start a new preview to try again.' : 'A live session would open MoneyGram for verification.'}</small></li>
        <li><button data-mg="status">Transaction status ${icon('next')}</button><small>Updates need a sign-in and a transaction ID.</small></li>
      </ol>
      <button class="cta" ${expired ? 'data-mg="restart"' : 'data-action="home"'}>${expired ? 'Start again' : 'Return home'}</button>
    </section><button class="mg-link" data-mg="discard">Discard preview</button>`
    );
    const label = stage.querySelector('.mg-countdown span');
    if (expired) {
      label.textContent = 'Expired';
      return;
    }
    function tick() {
      if (!label.isConnected) return clearInterval(timer);
      const left = Math.ceil((preview.expiresAt - Date.now()) / 1000);
      if (left <= 0) return track();
      label.textContent =
        'Preview · ' + Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0');
    }
    timer = setInterval(tick, 1000);
    tick();
  }

  document.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-mg]');
    if (!button || !stage.classList.contains('moneygram')) return;
    const action = button.dataset.mg;
    switch (action) {
      case 'info':
        openSheet(
          'MoneyGram cash',
          '<p>Deposit cash into your wallet or withdraw from your USDC balance. A live request needs a linked wallet and partner sign-in.</p><p>This demo keeps previews in this tab. It never opens MoneyGram, checks your identity or moves money.</p>'
        );
        break;
      case 'deposit':
      case 'withdraw':
        draft.kind = action;
        edit();
        stage.querySelector('[aria-pressed=true]').focus({ preventScroll: true });
        break;
      case 'preset': {
        const input = stage.querySelector('#mg-input');
        input.value = button.value;
        input.dispatchEvent(new Event('input'));
        break;
      }
      case 'edit':
        edit();
        stage.querySelector('#mg-input').focus();
        break;
      case 'handoff':
      case 'replace':
        if (action === 'replace') sheet.close();
        if (eligibility()) return edit();
        if (preview && action === 'handoff') {
          openSheet(
            'Replace preview?',
            '<p>This replaces the cash preview saved in this tab.</p><button class="cta" data-mg="replace">Replace preview</button><button class="back" data-action="close">Keep existing preview</button>'
          );
          break;
        }
        preview = {
          kind: draft.kind,
          amount: amount(),
          expiresAt: Date.now() + 30 * 60_000,
        };
        track();
        break;
      case 'status':
        openSheet(
          'Transaction status',
          `<div class="facts">${row('Request', modes[preview.kind].title)}${row('Amount', format(preview.amount, 'USDC') + ' USDC')}${row('MoneyGram status', 'Unavailable')}</div>
          <p>This preview has no transaction ID. In a live session, sign in with MoneyGram to check progress and any fees.</p>
          <button class="cta" data-action="close">Back to preview</button>`
        );
        break;
      case 'resume':
        track();
        break;
      case 'timer':
        openSheet(
          'Preview expiry',
          '<p>A preview lasts 30 minutes. This timer only applies to the demo.</p>' +
            (Date.now() < preview.expiresAt
              ? '<button class="cta" data-mg="expire">Preview expiry</button>'
              : '')
        );
        break;
      case 'expire':
        sheet.close();
        preview.expiresAt = Date.now();
        track();
        break;
      case 'discard':
        openSheet(
          'Discard preview?',
          '<p>This only clears the preview in this tab. No live transaction exists.</p><button class="cta" data-mg="restart">Discard preview</button><button class="back" data-action="close">Keep preview</button>'
        );
        break;
      case 'restart': {
        sheet.close();
        const kind = preview.kind;
        preview = undefined;
        open(kind);
        break;
      }
    }
  });

  function open(direction) {
    draft = { kind: direction === 'withdraw' ? 'withdraw' : 'deposit', raw: '100.00' };
    edit();
  }
  return { open };
})();
