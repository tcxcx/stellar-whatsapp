const currencies = {
  USDC: {
    name: 'US Dollar',
    iso: 'USD',
    region: 'US',
    issuer: 'Circle',
    sign: '$',
    amount: 125,
    bank: 'Chase',
    color: 263,
  },
  EURC: {
    name: 'Euro',
    iso: 'EUR',
    region: 'EU',
    issuer: 'Circle',
    sign: '€',
    amount: 115,
    bank: 'Santander',
    color: 173,
  },
  XLM: { name: 'Stellar Lumens', iso: 'XLM', issuer: 'Stellar', sign: '', amount: 500, color: 16 },
  wARS: {
    name: 'Argentine Peso',
    iso: 'ARS',
    region: 'AR',
    issuer: 'Ripio',
    sign: '$',
    amount: 151250,
    bank: 'Galicia',
    color: 210,
  },
  wBRL: {
    name: 'Brazilian Real',
    iso: 'BRL',
    region: 'BR',
    issuer: 'Ripio',
    sign: 'R$',
    amount: 645,
    bank: 'Itaú',
    color: 150,
  },
  wMXN: {
    name: 'Mexican Peso',
    iso: 'MXN',
    region: 'MX',
    issuer: 'Ripio',
    sign: '$',
    amount: 2250,
    bank: 'BBVA',
    color: 30,
  },
  wCOP: {
    name: 'Colombian Peso',
    iso: 'COP',
    region: 'CO',
    issuer: 'Ripio',
    sign: '$',
    amount: 520000,
    bank: 'Bancolombia',
    color: 308,
  },
  wPEN: {
    name: 'Peruvian Sol',
    iso: 'PEN',
    region: 'PE',
    issuer: 'Ripio',
    sign: 'S/',
    amount: 420,
    bank: 'BCP',
    color: 357,
  },
  wCLP: {
    name: 'Chilean Peso',
    iso: 'CLP',
    region: 'CL',
    issuer: 'Ripio',
    sign: '$',
    amount: 118750,
    bank: 'Banco de Chile',
    color: 222,
    decimals: 0,
  },
  KRW1: {
    name: 'South Korean Won',
    iso: 'KRW',
    region: 'KR',
    issuer: 'BDACS',
    sign: '₩',
    amount: 175000,
    bank: 'Woori',
    color: 320,
    decimals: 0,
  },
  CHFAU: {
    name: 'Swiss Franc',
    iso: 'CHF',
    region: 'CH',
    issuer: 'AllUnity',
    sign: 'Fr',
    amount: 101,
    bank: 'UBS',
    color: 347,
  },
  GBPA: {
    name: 'British Pound',
    iso: 'GBP',
    region: 'GB',
    issuer: 'Agant',
    sign: '£',
    amount: 95,
    bank: 'Barclays',
    color: 252,
  },
  SEKAU: {
    name: 'Swedish Krona',
    iso: 'SEK',
    region: 'SE',
    issuer: 'AllUnity',
    sign: 'kr',
    amount: 1200,
    bank: 'SEB',
    color: 201,
  },
  AUDF: {
    name: 'Australian Dollar',
    iso: 'AUD',
    region: 'AU',
    issuer: 'Forte',
    sign: 'A$',
    amount: 187.5,
    bank: 'Westpac',
    color: 18,
  },
  CADD: {
    name: 'Canadian Dollar',
    iso: 'CAD',
    region: 'CA',
    issuer: 'Tetra Digital Group',
    sign: 'C$',
    amount: 170,
    bank: 'RBC',
    color: 353,
  },
};
const decimals = (id) => currencies[id].decimals ?? 2;
const mediaUrl = (path) => globalThis.pasilloArtwork?.[path] ?? path;
const artwork = (name) => mediaUrl('art/' + name + '.webp');
const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
function flag(asset, route) {
  const region = route ?? currencies[asset].region;
  if (!region) return `<span class="flag" data-region="XLM" title="Stellar">${icon('xlm')}</span>`;
  return `<img class="flag" data-region="${region}" src="${mediaUrl('art/flags/' + region.toLowerCase() + '.svg')}" alt="" title="${regionNames.of(region)}">`;
}
function currencyOption(id, field, selected, route) {
  const c = currencies[id];
  const action = route ? 'ecuador' : 'asset';
  const name = route ? 'Ecuador' : c.name;
  const issuer = route ? 'Pichincha' : c.issuer;
  const image = artwork(route ? 'ecuador' : id.toLowerCase());
  const active = (route ?? id) === selected;
  return `<button class="option" data-action="${action}" data-value="${route ?? id}" data-field="${field}" aria-pressed="${active}" data-asset="${id}">
 <span class="thumbnail"><img src="${image}" alt="">${active ? icon('check') : ''}</span>
 <span>${name}<small>${c.iso} · ${issuer}</small></span>
 <strong>${id}</strong>${flag(id, route)}</button>`;
}
const forceReduced = new URLSearchParams(location.search).get('reducedMotion') === '1';
const lessMotion = () => forceReduced || matchMedia('(prefers-reduced-motion: reduce)').matches;
function styles() {
  const rules = Object.entries(currencies)
    .slice(3)
    .map(([id, { color }]) => {
      const tone = (s, l) =>
        [0, 8, 4]
          .map((n) => {
            const k = (n + color / 30) % 12;
            return Math.round(
              255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)))
            );
          })
          .join(' ');
      return `[data-asset="${id}"]{--ink:${tone(0.85, 0.6)};--light:${tone(0.95, 0.87)};--tone:${tone(0.8, 0.4)};--wash:${tone(0.76, 0.32)}}`;
    });
  const style = document.createElement('style');
  style.textContent = rules.join('');
  document.head.append(style);
}
styles();
function choose(field) {
  const selected = request.route ? 'EC' : request[field];
  const isBank = ramp(request.kind);
  const options = Object.keys(currencies)
    .filter((id) => !isBank || currencies[id].bank)
    .map((id) => currencyOption(id, field, selected));
  if (isBank) options.unshift(currencyOption('USDC', field, selected, 'EC'));
  openSheet(
    field === 'to' ? 'Receive currency' : 'Wallet currency',
    `
 <input type="search" id="search" placeholder="Search currencies" aria-label="Search by currency, country, ticker or issuer">
 <div class="list">${options.join('')}
 <p hidden>No matching currency.</p></div>`
  );
  sheet.querySelector('input').oninput = (e) => {
    let found = false;
    for (const button of sheet.querySelectorAll('.option')) {
      const region = button.querySelector('.flag').title;
      button.hidden = !(button.textContent + ' ' + region)
        .toLowerCase()
        .includes(e.target.value.trim().toLowerCase());
      if (!button.hidden) found = true;
    }
    sheet.querySelector('.list p').hidden = found;
  };
}
async function burn(band) {
  if (lessMotion()) return;
  band.querySelector('canvas')?.remove();
  const img = band.querySelector('img');
  const canvas = document.createElement('canvas');
  canvas.ariaHidden = 'true';
  band.append(canvas);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    canvas.remove();
    return;
  }
  const width = (canvas.width = Math.ceil(band.clientWidth / 4));
  const height = (canvas.height = Math.ceil(band.clientHeight / 4));
  ctx.fillStyle = '#100a20';
  ctx.fillRect(0, 0, width, height);
  try {
    await img.decode();
  } catch {
    canvas.remove();
    return;
  }
  if (!canvas.isConnected) return;
  const ink = getComputedStyle(band).getPropertyValue('--ink');
  const shades = ['rgb(' + ink + ')', '#eedcff', '#fff5c2', '#ff985a', '#fff'];
  const cells = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const noise = Math.random();
      const edge =
        (0.67 * x) / width +
        (0.07 * y) / height +
        0.04 * Math.sin(x * 0.25 + y * 0.21) +
        0.03 * Math.cos(y * 0.5) +
        0.14 * noise;
      cells.push({ x, y, edge, hot: Math.floor(Math.random() * shades.length) });
    }
  }
  let start;
  function frame(now) {
    if (!canvas.isConnected) return;
    start ??= now;
    const time = (now - start) / 620;
    if (time >= 1 || lessMotion()) {
      canvas.remove();
      return;
    }
    ctx.clearRect(0, 0, width, height);
    for (const { x, y, edge, hot } of cells) {
      const d = edge - time;
      if (d < -0.035) continue;
      ctx.fillStyle =
        d > 0.13
          ? '#100a20'
          : d > 0.065
            ? 'rgb(' + ink + ' / .32)'
            : d > 0.024
              ? shades[0]
              : shades[hot];
      ctx.fillRect(x, y, 1, 1);
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
function fit(el) {
  el.style.fontSize = '';
  const span = el.lastElementChild;
  const size = parseFloat(getComputedStyle(el).fontSize);
  const width = el.clientWidth * (el.closest('.pair') ? 0.92 : 1);
  if (span.offsetWidth > width)
    el.style.fontSize = Math.floor((size * width) / span.offsetWidth) + 'px';
}

window.addEventListener('resize', () => {
  for (const el of stage.querySelectorAll('.figure')) fit(el);
});

document.addEventListener('click', (event) => {
  const button = event.target.closest('button');
  if (button?.dataset.action === 'choose') choose(button.dataset.value);
  if (button?.dataset.action === 'replay') burn(button);
});
