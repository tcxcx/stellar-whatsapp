globalThis.abroad = (() => {
  const recipients = {
    EC: {
      name: 'Maya Rivera',
      bank: 'Pichincha •• 5930',
      asset: 'USDC',
      fees: { USDC: 40, EURC: 65 },
    },
    MX: { name: 'Leo Torres', bank: 'BBVA •• 4820', asset: 'wMXN', fees: { USDC: 50, EURC: 50 } },
    CO: {
      name: 'Sofía Ríos',
      bank: 'Bancolombia •• 7462',
      asset: 'wCOP',
      fees: { USDC: 60, EURC: 60 },
    },
    AR: { name: 'Ana Díaz', asset: 'wARS' },
  };
  const money = (cents, asset) =>
    currencies[asset].sign + format(cents / 100, asset) + ' ' + currencies[asset].iso;
  const destinationArt = (country) =>
    artwork(country === 'EC' ? 'ecuador' : recipients[country].asset.toLowerCase());
  const home = '<button class="cta" data-action="home">Back to Home</button>';
  let timer;

  function display(title, back, content) {
    clearInterval(timer);
    stage.innerHTML = `<header>
      <button class="more-button" ${back ? 'data-abroad="back"' : 'data-action="home"'} aria-label="${back ? 'Back' : 'Back to Home'}">${icon('next')}</button>
      <h1 tabindex="-1">${title}</h1><span class="tag">Demo</span>
    </header><div class="ab-body">${content}</div>`;
    if (back) stage.querySelector('[data-abroad="back"]').onclick = back;
    stage.querySelector('h1').focus({ preventScroll: true });
    reveal();
  }

  function destination(country) {
    const { asset, name, bank } = recipients[country];
    return `<span class="ab-photo"><img src="${destinationArt(country)}" alt="">${flag(asset, country)}</span>
      <span class="ab-name">${name}<small>${regionNames.of(country)} · ${bank || 'Unavailable'}</small></span>`;
  }

  function open() {
    display(
      'Send abroad',
      null,
      `
      <div class="ab-flight" aria-hidden="true">
        <svg viewBox="0 0 320 116" fill="none" stroke="currentColor">
          <g transform="translate(160 156)">
            <circle r="106"/><ellipse rx="67" ry="106"/><ellipse rx="25" ry="106"/>
            <path d="M-71 -79 Q0 -57 71 -79M-94 -49 Q0 -22 94 -49"/>
          </g>
          <path d="M18 94Q118 -24 286 62" stroke-dasharray="4 5" stroke="#ecdfff" stroke-width="1.5"/>
          <circle cx="18" cy="94" r="4" fill="#fff"/>
        </svg>${plane}
      </div>
      <section><h2>Saved recipients</h2>
        ${Object.keys(recipients)
          .map(
            (country) =>
              `<button class="ab-destination" data-abroad="${country}">${destination(country)}${icon('next')}</button>`
          )
          .join('')}
      </section>
      <p>Sample accounts only. No money moves.</p>`
    );
    stage.querySelector('section').onclick = (event) => {
      const country = event.target.closest('button')?.dataset.abroad;
      if (!country) return;
      if (!recipients[country].fees) {
        openSheet(
          'Destination unavailable',
          `<p>Transfers to ${regionNames.of(country)} are unavailable in this demo. Choose another saved recipient.</p><button class="cta" data-action="close">Choose another recipient</button>`
        );
        return;
      }
      edit(country, 'USDC', currencies.USDC.amount.toFixed(2));
    };
  }

  function edit(country, from, raw) {
    const { name, asset, fees } = recipients[country];
    const balance = getBalance(from);
    display(
      'Send abroad',
      open,
      `
      <button class="ab-destination" data-abroad="change">${destination(country)}${icon('down')}</button>
      <form novalidate>
        <div class="directions" role="group" aria-label="Send currency">
          ${Object.keys(fees)
            .map(
              (id) =>
                `<button type="button" data-abroad="${id}" aria-pressed="${from === id}">${flag(id)}${currencies[id].iso}</button>`
            )
            .join('')}
        </div>
        <label for="ab-amount">You send<span class="sr"> in ${currencies[from].iso}</span></label>
        <input id="ab-amount" inputmode="decimal" maxlength="9" autocomplete="off" aria-describedby="ab-funds ab-error" required>
        <small id="ab-funds">${Number.isFinite(balance) ? money(Math.round(balance * 100), from) + ' available' : 'Link a wallet to continue.'}</small>
        <p id="ab-error" role="alert"></p>
        <div class="facts">
          ${row('Fee included', '<span id="ab-fee"></span>')}
          ${row(name.split(' ')[0] + ' receives', '<span id="ab-net"></span>' + flag(asset, country))}
        </div>
        <button class="cta">Review transfer ${icon('next')}</button>
      </form>`
    );
    const input = stage.querySelector('input');
    input.value = raw;
    input.onfocus = () => input.select();
    stage.querySelector('[data-abroad="change"]').onclick = open;
    stage.querySelector('.directions').onclick = (event) => {
      const id = event.target.closest('button')?.dataset.abroad;
      if (!id || id === from) return;
      edit(country, id, input.value);
      stage.querySelector('[aria-pressed=true]').focus();
    };

    function calculate() {
      const cents = Math.round(Number(input.value.replace(',', '.')) * 100);
      let error = '';
      if (!/^\d+([.,]\d{1,2})?$/.test(input.value) || cents < 100 || cents > 500000)
        error = 'Enter 1 to 5,000 with up to two decimals.';
      else if (!Number.isFinite(balance) || cents > Math.round(balance * 100))
        error = 'This exceeds your available balance.';
      const fee = Math.max(25, Math.round((cents * fees[from]) / 10000));
      const rate = currencies[asset].amount / currencies[from].amount;
      const net = Math.round((cents - fee) * rate);
      if ((!Number.isSafeInteger(net) || net <= 0) && !error) error = 'Exchange rate unavailable.';
      input.setAttribute('aria-invalid', String(!!error));
      stage.querySelector('#ab-error').textContent = error;
      stage.querySelector('#ab-fee').textContent = error ? '…' : money(fee, from);
      stage.querySelector('#ab-net').textContent = error ? '…' : money(net, asset);
      return error ? null : { country, from, cents, fee, net, rate };
    }
    input.oninput = calculate;
    calculate();
    input.form.onsubmit = (event) => {
      event.preventDefault();
      const quote = calculate();
      if (quote) review(quote);
      else input.focus();
    };
  }

  function review({ country, from, cents, fee, net, rate }) {
    const { name, asset, bank } = recipients[country];
    const debit = money(cents, from);
    const payout = money(net, asset);
    const expires = Date.now() + 300000;
    const back = () => edit(country, from, (cents / 100).toFixed(2));
    const facts = `<div class="facts">
      ${row('To', name)}
      ${row('Destination', regionNames.of(country))}
      ${row('Bank deposit', bank)}
      ${row('You send', debit + flag(from))}
      ${row('Fee included', money(fee, from))}
      ${asset === from ? '' : row('Sample rate', '1 ' + currencies[from].iso + ' = ' + Number(rate.toFixed(6)) + ' ' + currencies[asset].iso)}
    </div>`;
    const amount = `<div class="ab-payout">
      <div class="band" data-asset="${asset}"><img src="${destinationArt(country)}" alt=""></div>
      ${name.split(' ')[0]} receives · ${currencies[asset].iso}${flag(asset, country)}
      <span class="sr">${payout}</span><div aria-hidden="true">${figure(asset, net / 100)}</div></div>`;
    display(
      'Review transfer',
      back,
      `${amount}${facts}
      <p class="ab-clock">${icon('timer')} Quote expires in <time></time></p>
      <button class="cta" data-abroad="confirm">Continue to approval</button>`
    );
    const clock = stage.querySelector('time');
    function tick() {
      if (!clock.isConnected) {
        clearInterval(timer);
        return false;
      }
      const seconds = Math.ceil((expires - Date.now()) / 1000);
      if (seconds <= 0) {
        sheet.close();
        display(
          'Quote expired',
          back,
          `${amount}<p>Your quote expired. Review a new quote to continue.</p><button class="cta" data-abroad="edit">Return to amount</button>`
        );
        stage.querySelector('[data-abroad="edit"]').onclick = back;
        return false;
      }
      clock.textContent = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
      return true;
    }
    tick();
    timer = setInterval(tick, 1000);
    stage.querySelector('[data-abroad="confirm"]').onclick = () => {
      if (!tick()) return;
      openSheet(
        'Passkey preview',
        `<p>Approve a demo transfer of ${debit} to ${name}? Only your sample balance will change.</p>
        <button class="cta" data-abroad="approve">Approve ${debit}</button>
        <button class="back" data-action="close">Cancel</button>`
      );
      sheet.querySelector('[data-abroad="approve"]').onclick = () => {
        if (!tick()) return;
        sheet.close();
        recordActivity({
          title: 'Transfer to ' + name,
          asset: from,
          amount: -cents / 100,
          status: 'pending',
          detail: `${bank} · ${regionNames.of(country)} · ${payout} after a ${money(fee, from)} fee. Delivery pending.`,
        });
        display(
          'Transfer pending',
          null,
          `${amount}${facts}<p>You approved this demo transfer. Delivery is still pending.</p>${home}`
        );
      };
    };
  }
  return { open };
})();
