globalThis.merchant = (() => {
  const store = 'Café Luna';
  const assets = ['USDC', 'EURC'];
  const charges = [];
  let selectedAsset = assets[0];
  let schedule;
  let timer;
  const modes = {
    dynamic_qr: [
      'Fixed QR',
      'The customer scans to pay this amount.',
      'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h3v3h4m0-3h.01M14 20h.01M18 21h3',
    ],
    static_qr: [
      'Open QR',
      'The customer enters the amount at checkout.',
      'M3 9V4h5m8 0h5v5M3 15v5h5m8 0h5v-5M8 12h8m-4-4v8',
    ],
    payment_link: [
      'Payment link',
      'Preview a checkout link for this sale.',
      'M9 15l6-6m-5-2 2-2a5 5 0 1 1 7 7l-2 2m-3 3-2 2a5 5 0 1 1-7-7l2-2',
    ],
    payment_code: [
      '6-digit code',
      'Single use. The code expires in 3 minutes.',
      'M10 3 6 21M18 3l-4 18M4 9h17M3 15h17',
    ],
  };
  const amount = ({ cents, asset }) =>
    cents === null
      ? 'Open · ' + currencies[asset].iso
      : currencies[asset].sign + format(cents / 100, asset);
  const status = (charge) =>
    charge.state === 'Open' && Date.now() >= charge.expires ? 'Expired' : charge.state;
  const symbol = (path) =>
    `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" aria-hidden="true"><path d="${path}"/></svg>`;
  const totalFigure = ({ cents, asset }) => figure(asset, cents / 100, currencies[asset].iso);
  const currencyPicker = () =>
    `${icon('down')}<select name="asset" aria-label="Charge currency">${assets
      .map(
        (id) =>
          `<option value="${id}" ${id === selectedAsset ? 'selected' : ''}>${currencies[id].iso} · ${currencies[id].name}</option>`
      )
      .join('')}</select>`;
  const note = (asset, picker = '') =>
    `<div class="pos-note"><div class="band"><img src="${artwork(asset.toLowerCase())}" alt=""></div>
    <span class="chip">${flag(asset)}<span>${currencies[asset].iso}</span>${picker}</span></div>`;
  const cta = (label, action) =>
    `<button class="cta" ${action ? 'type="button" data-pos="' + action + '"' : 'type="submit"'}>${label}</button>`;
  const back = (label, action) =>
    `<button type="button" class="back" data-pos="${action}">${label}</button>`;
  const moneyInput = (asset) =>
    `<label class="pos-amount"><span>${currencies[asset].sign}</span><input name="amount" aria-label="Amount in ${currencies[asset].iso}" inputmode="decimal" autocomplete="off" maxlength="10" value="12.50" placeholder="0.00"></label>`;

  function page(title, previous, body) {
    clearInterval(timer);
    sheet.close();
    stage.innerHTML = `<header><button class="close" ${previous ? 'data-pos="' + previous + '"' : 'data-action="home"'} aria-label="${previous ? 'Back' : 'Back to Home'}">${symbol('M20 12H4m7 7-7-7 7-7')}</button>
      <h1 tabindex="-1">${title}</h1><span class="tag">Demo</span></header>${body}`;
    stage.querySelector('h1').focus({ preventScroll: true });
    reveal();
    const field = stage.querySelector('[name="amount"]');
    if (field) {
      field.oninput = () => {
        field.style.setProperty('--digits', Math.max(4, field.value.length));
        field.setCustomValidity('');
      };
      field.oninput();
      field.onfocus = () => field.select();
    }
  }

  function readAmount(field) {
    const raw = field.value.trim().replace(',', '.');
    const cents = Math.round(Number(raw) * 100);
    if (/^(?:\d+\.?\d{0,2}|\.\d{1,2})$/.test(raw) && cents > 0) return cents;
    field.setCustomValidity('Enter an amount over zero with up to two decimal places.');
    field.reportValidity();
  }

  function open() {
    page(
      'Merchant POS',
      null,
      `
      <form class="pos-create" data-asset="${selectedAsset}">
        ${note(selectedAsset, currencyPicker())}
        ${moneyInput(selectedAsset)}
        <div class="pos-open" hidden>Customer sets amount</div>
        <label class="pos-concept">Description<input name="concept" required pattern=".*\\S.*" maxlength="60" autocomplete="off" value="Coffee and pastries"></label>
        <div class="pos-modes" role="group" aria-label="Payment method">${Object.entries(modes)
          .map(
            ([id, [name, , path]]) =>
              `<button type="button" data-pos-mode="${id}">${symbol(path)}${name}</button>`
          )
          .join('')}</div>
        <small aria-live="polite"></small>
        ${cta('Create charge')}
      </form>
      ${back('Sales and reports' + (charges.length ? ' · ' + charges.length : '') + icon('next'), 'sales')}`
    );
    const form = stage.querySelector('form');
    form.elements.asset.onchange = (e) => {
      selectedAsset = e.target.value;
      const { sign, iso } = currencies[selectedAsset];
      form.dataset.asset = selectedAsset;
      const band = form.querySelector('.band');
      band.querySelector('img').src = artwork(selectedAsset.toLowerCase());
      burn(band);
      form.querySelector('.chip .flag').outerHTML = flag(selectedAsset);
      form.querySelector('.chip span').textContent = iso;
      form.querySelector('.pos-amount span').textContent = sign;
      form.elements.amount.setAttribute('aria-label', 'Amount in ' + iso);
    };
    let mode;
    function chooseMode(id) {
      mode = id;
      const custom = mode === 'static_qr';
      form.querySelector('.pos-open').hidden = !custom;
      form.querySelector('.pos-amount').hidden = custom;
      form.elements.amount.disabled = custom;
      form.querySelector('small').textContent = modes[id][1];
      for (const option of form.querySelectorAll('[data-pos-mode]')) {
        option.setAttribute('aria-pressed', option.dataset.posMode === id);
      }
    }
    form.onclick = (e) => {
      const option = e.target.closest('[data-pos-mode]');
      if (option) chooseMode(option.dataset.posMode);
    };
    chooseMode('dynamic_qr');
    form.onsubmit = (e) => {
      e.preventDefault();
      const cents = mode === 'static_qr' ? null : readAmount(form.elements.amount);
      if (cents === undefined) return;
      const charge = {
        id: 'POS-' + (1001 + charges.length),
        mode,
        asset: selectedAsset,
        cents,
        state: 'Open',
        concept: form.elements.concept.value.trim(),
      };
      if (mode === 'payment_code') {
        charge.code = String(301572 + charges.length);
        charge.expires = Date.now() + 180000;
      }
      charges.unshift(charge);
      show(charge);
    };
  }

  function show(charge) {
    const state = status(charge);
    if (state !== 'Open') return receipt(charge);
    const link = 'demo.invalid/pay/m/' + charge.id;
    const ticket = charge.code
      ? `<div class="pos-digits">${charge.code}</div><small>Single use · <time></time></small>`
      : charge.mode === 'payment_link'
        ? `<button class="pos-link" data-pos="checkout">${symbol(modes.payment_link[2])}${link}</button><small>Opens only in this preview.</small>`
        : `<div class="pos-qr">${renderQrSvg('Pasillo demo ' + charge.id + ' ' + amount(charge), { sizePx: 185, fg: '#100823', label: 'Demo QR for ' + charge.id })}</div><small>Demo QR · No payment address</small>`;
    page(
      'Awaiting payment',
      'open',
      `
      <div class="pos-ticket" data-asset="${charge.asset}">
        <p>${store} · ${modes[charge.mode][0]}</p>
        ${charge.cents === null ? '<h2>Customer sets amount in ' + currencies[charge.asset].iso + '</h2>' : totalFigure(charge)}
        <strong class="pos-item"></strong>
        ${ticket}
      </div>
      ${cta('Preview customer checkout', 'checkout')}${back('Cancel charge', 'cancel')}`
    );
    stage.querySelector('.pos-item').textContent = charge.concept;
    wireCharge(charge);
  }

  function watchCode(charge) {
    const clock = stage.querySelector('time');
    function update() {
      if (!clock.isConnected) return clearInterval(timer);
      const remaining = Math.ceil((charge.expires - Date.now()) / 1000);
      if (remaining <= 0) return receipt(charge);
      clock.textContent =
        Math.floor(remaining / 60) + ':' + String(remaining % 60).padStart(2, '0');
    }
    timer = setInterval(update, 500);
    update();
  }

  function checkout(charge) {
    const { asset } = charge;
    const available = Math.round(getBalance(asset) * 100);
    page(
      'Customer checkout',
      'show',
      `
      <form class="pos-customer" data-asset="${asset}">
        ${note(asset)}
        <div><p>Pay ${store}</p>
          ${charge.cents === null ? moneyInput(asset) : totalFigure(charge)}
          <strong class="pos-item"></strong>
        </div>
        ${
          charge.code
            ? `<label>Enter demo code ${charge.code} · <time></time>
          <input name="code" required autocomplete="off" maxlength="6" inputmode="numeric" placeholder="6-digit code"></label>`
            : ''
        }
        <div class="facts">${row('From', 'Main wallet')}${row('Available', amount({ asset, cents: available }))}</div>
        <p role="alert"></p>
        ${cta('Review payment')}
      </form>
      ${back('Return to merchant', 'show')}`
    );
    stage.querySelector('.pos-item').textContent = charge.concept;
    wireCharge(charge);
    const form = stage.querySelector('form');
    form.onsubmit = (e) => {
      e.preventDefault();
      if (status(charge) !== 'Open') return show(charge);
      const error = form.querySelector('[role=alert]');
      if (charge.code && form.elements.code.value !== charge.code) {
        error.textContent = 'Check the six digits and try again.';
        return;
      }
      const cents = charge.cents ?? readAmount(form.elements.amount);
      if (!cents) return;
      if (cents > available) {
        error.textContent = 'Insufficient demo balance.';
        return;
      }
      error.textContent = '';
      confirm(
        charge,
        'Pay ' + store + '?',
        'Your demo wallet will pay ' + amount({ asset, cents }) + '. No real funds move.',
        'Approve payment',
        () => {
          charge.cents = cents;
          charge.state = 'Paid';
          recordActivity({
            title: store,
            asset,
            amount: -cents / 100,
            detail: charge.id + ' · POS payment',
          });
          receipt(charge, true);
        }
      );
    };
  }

  function confirm(charge, title, copy, label, approve) {
    const expected = charge.state;
    openSheet(
      title,
      `<p>${copy}</p>${cta(label, 'confirm')}<button class="back" data-action="close">Go back</button>`
    );
    sheet.querySelector('[data-pos=confirm]').onclick = () => {
      if (status(charge) !== expected) return show(charge);
      approve();
    };
  }

  function receipt(charge, customer = false) {
    const state = status(charge);
    const pending = state === 'Refund pending';
    const paid = state === 'Paid';
    const title = customer
      ? 'Payment approved'
      : paid
        ? 'Payment received'
        : state === 'Expired'
          ? 'Code expired'
          : state;
    const mark =
      pending || state === 'Expired' ? 'timer' : state === 'Cancelled' ? 'close' : 'check';
    page(
      customer ? 'Customer receipt' : 'Merchant receipt',
      customer ? 'show' : 'sales',
      `
      <div class="result"><div class="seal">${icon(mark)}</div><h2>${title}</h2>
        <p>${store} · ${amount(charge)}</p></div>
      <div class="facts">${row('Description', '<span class="pos-item"></span>')}${row('Reference', charge.id)}</div>
      <p class="disclaimer">${pending ? 'Waiting for merchant passkey approval.' : 'Demo only. No real funds moved.'}</p>
      ${customer ? cta('Return to merchant', 'show') : pending ? cta('Review refund', 'review') : cta('New charge', 'open')}
      ${customer ? '' : paid ? back('Request refund', 'refund') : back('Sales and reports', 'sales')}`
    );
    stage.querySelector('.pos-item').textContent = charge.concept;
    wireCharge(charge);
  }

  function wireCharge(charge) {
    if (stage.querySelector('time')) watchCode(charge);
    const actions = {
      show: () => show(charge),
      checkout: () => checkout(charge),
      cancel: () =>
        confirm(
          charge,
          'Cancel charge?',
          'The customer will no longer be able to pay this charge.',
          'Cancel charge',
          () => {
            charge.state = 'Cancelled';
            receipt(charge);
          }
        ),
      refund: () =>
        confirm(
          charge,
          'Request refund?',
          'Prepare a full refund of ' + amount(charge) + ' for merchant approval.',
          'Request refund',
          () => {
            charge.state = 'Refund pending';
            receipt(charge);
          }
        ),
      review: () =>
        confirm(
          charge,
          'Approve refund?',
          'Simulate merchant passkey approval to return ' +
            amount(charge) +
            ' to the customer’s demo wallet.',
          'Simulate passkey approval',
          () => {
            charge.state = 'Refunded';
            recordActivity({
              title: store + ' refund',
              asset: charge.asset,
              amount: charge.cents / 100,
              detail: charge.id + ' · POS refund',
            });
            receipt(charge);
          }
        ),
    };
    stage.querySelectorAll('[data-pos]').forEach((button) => {
      if (actions[button.dataset.pos]) button.onclick = actions[button.dataset.pos];
    });
  }

  function salesSummary(asset) {
    const entries = charges.filter((charge) => charge.asset === asset);
    if (!entries.length && (charges.length || asset !== selectedAsset)) return '';
    const total = (states) =>
      entries.reduce((sum, charge) => sum + (states.includes(charge.state) ? charge.cents : 0), 0);
    const gross = total(['Paid', 'Refund pending', 'Refunded']);
    const refunds = total(['Refunded']);
    return `<section data-asset="${asset}" aria-label="${currencies[asset].iso} sales">
      ${totalFigure({ asset, cents: gross - refunds })}
      <div class="facts">${row('Gross sales', amount({ asset, cents: gross }))}${row('Refunds', amount({ asset, cents: refunds }))}</div>
    </section>`;
  }

  function sales() {
    page(
      'Sales and reports',
      'open',
      `
      <div class="pos-totals">
        <p>${store} · Net sales this session</p>
        <div class="pos-currencies">${assets.map(salesSummary).join('')}</div>
      </div>
      <div class="pos-history">${
        charges
          .map(
            (c) => `
        <button data-pos="charge"><span><strong class="pos-item"></strong><small>${c.id} · ${status(c)}</small></span><b>${amount(c)}</b>${icon('next')}</button>`
          )
          .join('') || '<p>New charges will appear here.</p>'
      }</div>
      ${cta('New charge', 'open')}${back(schedule ? schedule + ' report · WhatsApp' : 'Schedule sales report', 'schedule')}`
    );
    stage.querySelectorAll('[data-pos=charge]').forEach((button, i) => {
      const charge = charges[i];
      button.querySelector('strong').textContent = charge.concept;
      button.onclick = () => show(charge);
      if (charge.code && status(charge) === 'Open') {
        setTimeout(
          () => {
            if (button.isConnected)
              button.querySelector('small').textContent = charge.id + ' · ' + status(charge);
          },
          charge.expires - Date.now() + 1
        );
      }
    });
  }

  function scheduleReport() {
    openSheet(
      'Sales report',
      `<p>Preview automatic WhatsApp reports for ${store}. This setting lasts until reload. No messages are sent.</p>
      <form><label>Frequency<select name="frequency">${[
        'Daily',
        'Weekly',
        'Every two weeks',
        'Monthly',
      ]
        .map((name) => `<option ${schedule === name ? 'selected' : ''}>${name}</option>`)
        .join('')}</select></label>
        ${cta('Save demo schedule')}</form>`
    );
    sheet.querySelector('form').onsubmit = (e) => {
      e.preventDefault();
      schedule = e.target.elements.frequency.value;
      sales();
    };
  }

  document.addEventListener('click', (e) => {
    const button = e.target.closest('[data-pos]');
    if (!button || !stage.contains(button)) return;
    if (button.dataset.pos === 'open') open();
    if (button.dataset.pos === 'sales') sales();
    if (button.dataset.pos === 'schedule') scheduleReport();
  });
  return { open };
})();
