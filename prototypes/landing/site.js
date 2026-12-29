const byId = (id) => document.getElementById(id);
const glyph = (path, fill = 'none') =>
  `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="${fill}" stroke="currentColor" stroke-linejoin="round" stroke-linecap="round" stroke-width="1.7"><path d="${path}"/></svg>`;
const toggle = (id, label, name) =>
  `<button aria-expanded="false" aria-controls="${id}" aria-label="${name}">${label}</button>`;
window.mountLanding = function ({
  content,
  currencies,
  films,
  portrait,
  ridge,
  whatsapp,
  moneygram,
}) {
  const ease = flight.ease;

  const root = document.createElement('div');
  root.id = 'public';
  byId('tour').after(root);
  const sceneNames = ['send', 'swap', 'merchant', 'moneygram'];
  let lang = Object.hasOwn(content, params.get('lang')) ? params.get('lang') : 'es';
  let position = Math.min(6, Math.max(0, Number(params.get('p')) * 6 || 0));
  let target = null,
    active = -1,
    playing = false,
    paused = false,
    manual = false,
    direction = 1;
  let film, hero, guide, city, edge, bubble, shade, nav, turns, foot, progress, player;
  const tour = byId('tour');
  const stepHeight = () => tour.offsetHeight / 7;
  const open = () => !byId('account').open;
  const marks = (text) =>
    text.replace(
      /(WhatsApp|واتساب|MoneyGram)([.,:?!،؟؛]?)/g,
      (_, word, punctuation) =>
        `<bdi class="network" dir="ltr">${word === 'MoneyGram' ? `<img src="${moneygram}" alt="">` : whatsapp}${word}${punctuation}</bdi>`
    );
  const phone = window.messagingNumber();
  let contact;
  const walletView = window.createAccount(byId('account'), marks, phone);
  tour.innerHTML = `<div class="theater">
    <section class="beat cover"><h2 class="sr" tabindex="-1">Pasillo</h2>
      <button class="tour-button" data-start data-stop="3"></button></section>
    ${sceneNames
      .map(
        (name, i) => `<section class="beat chapter-${i}">
      <h2 tabindex="-1"></h2><p></p>${name === 'swap' ? '<ul class="purse"></ul>' : ''}<button class="tour-button" data-wallet="${name}"></button>
    </section>`
      )
      .join('')}
    <div class="soar" aria-hidden="true">${flight.mark()}</div>
    <div class="mint" aria-hidden="true"></div>
    <div class="docket" aria-hidden="true"><div class="terminal">${brand}<div class="scan"></div>
      <div class="speaker"></div></div></div>
  </div>`;
  let spin;
  function mint(...pose) {
    spin ??= window.createMint(tour.querySelector('.mint'));
    spin(...pose);
  }

  const play = glyph('M7 4v16l13-8z', 'currentColor');
  const pause = glyph('M6 5h3v14H6zM15 5h3v14h-3z', 'currentColor');
  const copy = glyph('M9 9h12v12H9zM15 6V3H3v12h3');
  function build() {
    const t = content[lang];
    const entry = (kind = 'send') =>
      `<a class="enter" data-chat="${kind}" aria-disabled="true" rel="noopener noreferrer" target="_blank">${kind === 'send' ? whatsapp + '<span>' + t.start + '</span>' : '<span>' + marks(t.openMenu) + '</span>'}</a>`;
    const links = `<button data-stop="1">${t.how}</button><button data-stop="2">${t.tour}</button><button data-stop="7">${t.security}</button><button data-stop="8">${t.help}</button>`;
    const wallet = `<button data-wallet="home">${icon('wallet')} ${t.openWallet}</button>${entry('menu')}`;
    const locales = Object.entries(content)
      .map(
        ([l, c]) =>
          `<button lang="${l}" data-lang="${l}" aria-pressed="${lang === l}">${c.nativeName}${lang === l ? icon('check') : ''}</button>`
      )
      .join('');

    const logo = `<button class="logo" data-stop="0" aria-label="Pasillo">${brand.replace('class="brand"', '')}</button>`;
    root.dir = t.dir;
    root.lang = lang;
    root.innerHTML = `
      <header class="mast"><div class="rail">
        ${logo}
        <div class="group locales">${toggle('languages', lang.toUpperCase() + icon('abroad') + icon('down'), t.language)}<div id="languages" hidden>${locales}</div></div>
        <div class="group accounts">${toggle('accounts', t.wallet + icon('down'), t.wallet)}<div id="accounts" hidden>${wallet}</div></div>
        <div class="links">${links}</div>
        ${entry()}
        <div class="group mobile">${toggle('mobile', glyph('M3 8h18M3 16h18'), t.menu)}
          <div id="mobile" hidden>${links}${wallet}<div class="choices">${locales}</div></div>
        </div>
      </div><div class="reading"></div></header>
      <div id="opening">
        <div class="evening">
        <div class="city"><img alt="" src="${portrait}"></div><div class="shade"></div>
        <section class="welcome">
          <div class="lead">
            <h1 tabindex="-1">${t.headline[0]} <span>${marks(t.headline[1])}</span></h1>
            <p>${marks(t.intro)}</p>
            <div class="actions">${entry()}<button data-stop="1" class="watch"><i>${play}</i>${t.watch}</button></div>
          </div>
          <div class="draft"><span>${t.entry.send.text}</span><button aria-label="${t.copy}" data-copy>${copy}</button><span class="sr" role="status"></span></div>
          <button class="explore" data-stop="2">${icon('down')}${t.tour}</button>
        </section>
        <section class="guide">
          <div class="notes"><h2 tabindex="-1">${t.guide}</h2>
            <ol>${t.steps.map(([title, text]) => `<li><strong>${marks(title)}</strong><p>${marks(text)}</p></li>`).join('')}</ol>
          </div>
          <div class="reel">
            <video aria-label="${t.first}" aria-describedby="transcript" poster="${films[lang].poster}" src="${films[lang].video}" muted loop playsinline preload="metadata"></video>
            <span id="transcript" class="sr">${t.transcript}</span>
            <button class="player" aria-label="${t.play}">${play}</button>
          </div>
        </section>
        </div>
        <div class="edge"><img alt="" src="${ridge}"><img alt="" src="${ridge}"></div>
      </div>
      <div class="page-turns">
        <button data-step="-1" aria-label="${t.previous}">${icon('back')}</button>
        <button data-step="1" aria-label="${t.next}">${icon('forward')}</button>
      </div>
      <div class="end">
        <img class="colophon" src="${ridge}" alt="">
        <section class="safety">
          <div><span class="eyebrow">${icon('shield')} ${t.security}</span>
          <h2 tabindex="-1">${marks(t.safetyTitle)}</h2><p>${marks(t.safety)}</p>${entry()}</div>
        </section>
        <section class="faq">
          <h2 tabindex="-1">${t.help}</h2>
          <div>${Object.values(t.questions)
            .map(
              ([q, a]) =>
                `<details><summary><span>${marks(q)}</span>${icon('plus')}</summary><p>${marks(a)}</p></details>`
            )
            .join('')}</div>
        </section>
        <footer>${logo}${wallet}</footer>
      </div>`;
    const find = (s) => root.querySelector(s);
    [film, hero, guide, city, edge, bubble, shade, nav, turns, foot, progress, player] = [
      'video',
      '.welcome',
      '.guide',
      '.city',
      '.edge',
      '.draft',
      '.shade',
      '.mast',
      '.page-turns',
      '.end',
      '.reading',
      '.player',
    ].map(find);
    film.muted = true;
    const updatePlayer = () => {
      player.setAttribute('aria-label', film.paused ? t.play : t.pause);
      player.innerHTML = film.paused ? play : pause;
    };
    film.addEventListener('play', updatePlayer);
    film.addEventListener('pause', updatePlayer);
    playing = false;
    player.addEventListener('click', () => {
      paused = !film.paused;
      manual = !paused;
      playback(!paused);
    });
    active = -1;
  }
  function messaging() {
    const t = content[lang];
    for (const chat of root.querySelectorAll('[data-chat]')) {
      const href = window.messageUrl(contact, t.entry[chat.dataset.chat].text);
      if (href) {
        chat.href = href;
        chat.removeAttribute('aria-disabled');
      } else if (contact === null) {
        chat.setAttribute('role', 'button');
        chat.tabIndex = 0;
        chat.innerHTML = copy + '<span>' + t.copy + '</span>';
        chat.removeAttribute('aria-disabled');
      }
    }
    const link = window.messageUrl(contact, t.entry.merchant.text);
    const scan = tour.querySelector('.scan');
    scan.innerHTML = window.messengerQr(link, t.scenes.merchant.action) || flight.mark();
    tour.querySelector('.chapter-2 p').innerHTML = marks(
      contact === null ? t.entry.merchant.text : t.scenes.merchant.body
    );
  }
  function localize() {
    const t = content[lang];
    document.documentElement.lang = lang;
    document.documentElement.dir = t.dir;
    const canonical = document.querySelector(
      'link[rel="alternate"][hreflang="' + lang + '"]'
    )?.href;
    if (canonical) {
      document.querySelector('link[rel="canonical"]').href = canonical;
      document.querySelector('link[rel="manifest"]').href = '/manifest.webmanifest?lang=' + lang;
      document.querySelector('meta[property="og:url"]').content = canonical;
      document.querySelector('meta[property="og:title"]').content =
        'Pasillo · ' + t.headline.join(' ');
      document.querySelector('meta[property="og:description"]').content = t.intro;
      document.querySelector('meta[name="twitter:title"]').content =
        'Pasillo · ' + t.headline.join(' ');
      document.querySelector('meta[name="twitter:description"]').content = t.intro;
    }
    document.title = 'Pasillo · ' + t.headline.join(' ');
    document.querySelector('meta[name="description"]').content = t.intro;
    if (location.protocol !== 'file:')
      history.replaceState(null, '', '?lang=' + lang + location.hash);
    tour.lang = lang;

    tour.querySelector('[data-start]').innerHTML = t.tour + icon('down');
    tour.querySelectorAll('.beat:not(.cover)').forEach((node, i) => {
      const scene = t.scenes[sceneNames[i]];
      node.dir = t.dir;
      node.querySelector('h2').innerHTML = marks(scene.title);
      node.querySelector('p').innerHTML = marks(scene.body);
      node.querySelector('button').innerHTML = marks(scene.action) + icon('next');
    });
    const currencyNames = new Intl.DisplayNames([lang], { type: 'currency' });
    tour.querySelector('.purse').innerHTML = currencies
      .map(
        (code) =>
          `<li title="${currencyNames.of(code)}"><img alt="" src="${walletArt[code].flag}"><bdi dir="ltr">${code}</bdi><span class="sr">${currencyNames.of(code)}</span></li>`
      )
      .join('');
    messaging();
  }
  function playback(run) {
    if (run === playing) return;
    playing = run;
    if (run)
      film.play().catch(() => {
        if (film.paused) playing = false;
      });
    else film.pause();
  }
  function change() {
    localize();
    target = null;
    window.scrollTo(0, position * stepHeight());
    journey.queue();
    const view = params.get('view');
    if (
      /^#(claim|pay|charge)\?/.test(location.hash) ||
      (view && !['journey', 'landing'].includes(view))
    ) {
      walletView(view || 'home', lang, content[lang]);
    }
  }
  function go(stop) {
    closeMenus();
    const index = Math.min(8, Math.max(0, stop));
    const top =
      index === 8
        ? root.querySelector('.faq').getBoundingClientRect().top + scrollY - nav.offsetHeight
        : index * stepHeight();
    target = { index, top: Math.min(top, document.documentElement.scrollHeight - innerHeight) };
    window.scrollTo({ top: target.top, behavior: lessMotion() ? 'instant' : 'smooth' });
    journey.queue();
  }
  function step(delta) {
    go((target?.index ?? Math.round(position)) + delta);
  }
  function frame({ w, h, x, y, reduce }) {
    const unit = stepHeight();
    const next = scrollY / unit;
    if (next !== position) direction = Math.sign(next - position);
    position = next;
    const s = reduce ? Math.round(position) : position;
    const cut = Math.min(7, Math.round(s));
    const cinematic = s >= 1.5 && s < 6.5;
    const narrow = w / h < 0.94;
    const end = Math.max(0, s - 6);
    if (active !== cut) {
      active = cut;
      hero.inert = cut !== 0;
      guide.inert = cut !== 1;
      tour.inert = !cinematic;
      turns.hidden = cut === 0 || cut === 7;
      nav.classList.toggle('compact', cut !== 0);
      root.dataset.scene = cut;
    }
    if (target && Math.abs(target.top - scrollY) < 1.5) {
      const heads = [
        hero,
        guide,
        ...tour.querySelectorAll('.beat'),
        foot,
        root.querySelector('.faq'),
      ];
      const heading = heads[target.index].querySelector('h1,h2');
      requestAnimationFrame(() => heading.focus({ preventScroll: true }));
      target = null;
    }
    if (cut !== 1) manual = false;
    const videoHere = open() && cut === 1 && !document.hidden;
    playback(videoHere && !paused && (!reduce || manual));
    progress.style.transform = `scaleX(${Math.min(1, position / 7)})`;
    const opening = byId('opening');
    opening.hidden = s >= 2;
    const theater = tour.firstElementChild;
    theater.style.opacity = ease(s, 1.08, 1.33) * (1 - ease(end, 0.1, 0.64));
    theater.style.visibility = theater.style.opacity === '0' ? 'hidden' : 'visible';
    if (!opening.hidden) {
      const lift = ease(s, 0.02, 1.24);
      const enter = ease(s, 1.12, 1.94);
      const focus = ease(s, 0.06, 0.98);
      const final = 1 - ease(s, 1.09, 1.53);
      const offset = reduce ? 0 : s - 1;
      const side = content[lang].dir === 'rtl' ? -1 : 1;
      city.style.transform = `translate3d(${x * 0.28 - w * 0.068 * lift * side}px,${y * 0.28 - h * 0.06 * lift}px,0) scale(${1.04 + 0.24 * lift})`;
      shade.style.opacity = 0.035 + 0.82 * focus;
      hero.style.opacity = 1 - ease(s, 0.11, 0.415);
      hero.style.transform = `translate3d(0,${-h * 0.47 * s}px,0)`;
      bubble.style.transform = `translate3d(${x * 0.86}px,${y * 0.86 - h * 0.24 * s}px,0)`;
      guide.style.opacity = ease(s, 0.22, 0.59) * final;
      guide.firstElementChild.style.opacity = ease(s, 0.34, 0.69);
      guide.style.transform = `translate3d(0,${-h * 0.2 * offset}px,0)`;
      const pull = 1 - ease(s, 0.24, 0.94);
      film.parentElement.style.transform = `perspective(${1.2 * w}px) translate3d(${x * 0.42 - (narrow ? 0 : w * 0.154) * side * pull}px,${y * 0.55 - h * 0.13 * offset}px,0) rotateY(${-7 * side + offset * 22 + x * 0.11}deg) rotateX(${offset * -15 - y * 0.12}deg) rotate(${2 * side + offset * 10}deg) scale(${1 - pull * 0.65})`;
      const shift = h * ((narrow ? 0.068 : 0.25) - lift * 0.018 - 1.72 * enter) + y * 1.1;
      city.parentElement.style.clipPath = `inset(0 0 ${Math.max(0, -shift)}px 0)`;
      edge.style.transform = `translate3d(${x * 1.2 - w * 0.035 * lift}px,${shift}px,0) scaleX(${1 + 0.12 * lift + enter * 0.65})`;
    }
    return (s - 2) / 4;
  }
  function closeMenus() {
    for (const b of root.querySelectorAll('[aria-expanded=true]')) {
      b.setAttribute('aria-expanded', 'false');
      byId(b.getAttribute('aria-controls')).hidden = true;
    }
  }
  async function copyDraft(b) {
    try {
      await navigator.clipboard.writeText(content[lang].entry.send.text);
      b.innerHTML = icon('check');
      b.nextElementSibling.textContent = content[lang].copied;
      setTimeout(() => {
        b.innerHTML = copy;
        b.nextElementSibling.textContent = '';
      }, 1900);
    } catch {
      const range = document.createRange();
      range.selectNodeContents(b.previousElementSibling);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
    }
  }
  document.addEventListener(
    'click',
    (e) => {
      const b = e.target.closest('button,a');
      const id = b?.getAttribute('aria-controls');
      const expand = id && byId(id)?.hidden;
      closeMenus();
      if (!b || !open()) return;
      if (expand) {
        b.setAttribute('aria-expanded', 'true');
        byId(id).hidden = false;
      }
      if (b.dataset.lang) {
        playback(false);
        lang = b.dataset.lang;
        build();
        localize();
        journey.queue();
        root.querySelector('.logo').focus({ preventScroll: true });
      }
      if ('copy' in b.dataset) copyDraft(b);
      if (b.dataset.chat && contact === null) {
        const msg = content[lang].entry[b.dataset.chat].text;
        navigator.clipboard
          ?.writeText(msg)
          .then(() => {
            b.innerHTML = icon('check') + '<span>' + content[lang].copied + '</span>';
          })
          .catch(() => window.prompt(content[lang].copy, msg));
        if (!navigator.clipboard) window.prompt(content[lang].copy, msg);
      }
      if ('stop' in b.dataset) go(+b.dataset.stop);
      if (turns.contains(b)) step(+b.dataset.step);
      if (b.dataset.wallet) {
        if (b.closest('[hidden]'))
          root
            .querySelector('.group:has(#' + b.closest('[hidden]').id + ') > button')
            .focus({ preventScroll: true });
        walletView(b.dataset.wallet, lang, content[lang]);
      }
    },
    true
  );
  document.addEventListener(
    'keydown',
    (e) => {
      if (!open()) return;
      if (e.target.closest('[data-chat][role="button"]') && ['Enter', ' '].includes(e.key)) {
        e.preventDefault();
        e.target.click();
      }
      if (e.key === 'Escape') {
        root.querySelector('[aria-expanded=true]')?.focus();
        closeMenus();
      }
      if (['1', '2', '3', 'p', 'r'].includes(e.key)) e.stopPropagation();
    },
    true
  );
  root.addEventListener('focusin', (e) => {
    if (!e.target.closest('.group')) closeMenus();
  });
  for (const type of ['wheel', 'touchstart'])
    addEventListener(
      type,
      () => {
        target = null;
      },
      { passive: true }
    );
  function settle() {
    if (!open() || params.has('screenshot') || lessMotion() || position > 6.8 || target !== null)
      return;
    if (Math.abs(position - Math.round(position)) > 0.25) {
      const stop = direction > 0 ? Math.ceil(position) : Math.floor(position);
      window.scrollTo({ top: stop * stepHeight(), behavior: 'smooth' });
    }
  }
  let idle;
  document.addEventListener(
    'scroll',
    () => {
      clearTimeout(idle);
      if (open() && !params.has('screenshot')) idle = setTimeout(settle, 160);
    },
    { passive: true }
  );
  document.addEventListener('visibilitychange', journey.queue);
  build();
  phone.then((value) => {
    contact = value;
    messaging();
  });
  addEventListener('hashchange', () => {
    if (/^#(claim|pay|charge)\?/.test(location.hash)) walletView('home', lang, content[lang]);
  });
  return { frame, change, go, step, mint };
};
