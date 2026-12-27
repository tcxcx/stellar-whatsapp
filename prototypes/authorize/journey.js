globalThis.journey = (() => {
  const params = new URLSearchParams(location.search);
  const test = params.has('screenshot');
  const vista = document.getElementById('vista');
  const tour = document.getElementById('tour');
  const ease = flight.ease;
  const clamp = (n) => Math.max(0, Math.min(1, n));
  const panorama = ['valley', 'crags', 'foil'];
  vista.innerHTML = panorama
    .map((layer) => `<img class="${layer}" src="${artwork(layer)}" alt="">`)
    .join('');
  const [valley, crags, foil] = vista.children;
  const title = document.createElement('div');
  title.className = 'topline cover-title';
  title.textContent = 'Pasillo';
  vista.insertBefore(title, crags);
  const fine = matchMedia('(hover:hover) and (pointer:fine)');
  let touring = false,
    raf = 0,
    px = 0,
    py = 0,
    tx = 0,
    ty = 0,
    offset = 0,
    initial = true,
    focusStop = null;
  function go(stop) {
    if (window.pasilloSite) return window.pasilloSite.go(stop + 2);
    focusStop = Math.max(0, Math.min(4, stop));
    window.scrollTo({
      top: (focusStop * (document.documentElement.scrollHeight - innerHeight)) / 4,
      behavior: lessMotion() ? 'instant' : 'smooth',
    });
    queue();
  }
  function advance(delta) {
    if (window.pasilloSite) return window.pasilloSite.step(delta);
    const here =
      focusStop ??
      Math.round((4 * scrollY) / (document.documentElement.scrollHeight - innerHeight));
    go(here + delta);
  }
  function place(el, x, y, scale = 1, angle = 0) {
    el.style.transform = `translate3d(${x}px,${y}px,0) rotate(${angle}deg) scale(${scale})`;
  }
  function visible(el, opacity) {
    const hide = opacity <= 0;
    el.style.visibility = hide ? 'hidden' : 'visible';
    el.style.opacity = clamp(opacity);
    el.inert = opacity < 0.55;
  }
  function draw() {
    raf = 0;
    const w = innerWidth,
      h = innerHeight;
    const reduce = lessMotion();
    const dx = reduce ? 0 : tx,
      dy = reduce ? 0 : ty;
    px += (dx - px) * 0.12;
    py += (dy - py) * 0.12;
    if (Math.abs(px - dx) + Math.abs(py - dy) > 0.004) queue();
    const x = reduce ? 0 : px * Math.min(w / 65, 26);
    const y = reduce ? 0 : py * Math.min(h / 65, 20);
    const scroll = scrollY / Math.max(1, document.documentElement.scrollHeight - h);
    const p = touring ? clamp(window.pasilloSite?.frame({ w, h, x, y, reduce }) ?? scroll) : 0;
    const depth = reduce ? 0 : p;
    const drift = reduce || touring ? 0 : offset + 0.01 * clamp(scroll);
    const narrow = w / h < 0.94;
    place(
      valley,
      -x * 0.42 + w * (depth * 0.044 - drift * 0.3),
      -y * 0.28 - h * depth * 0.04,
      1 + depth * 0.21 + drift
    );
    place(
      crags,
      x * 0.85 - w * depth * 0.16,
      y * 0.76 + h * depth * 0.12,
      1 + depth * 0.72 + drift * 2
    );
    place(
      foil,
      x * 1.9 - w * depth * 1.23,
      y * 1.65 + h * depth * 0.25,
      1 + depth * 0.48 + drift * 3
    );
    if (!touring) return;
    const camera = reduce ? Math.round(p * 4) / 4 : p;
    const chapter = camera * 4;
    const beats = tour.querySelectorAll('.beat');
    const cover = 1 - ease(camera, 0, 0.126);
    visible(title, cover);
    place(title, x * 0.19, -h * depth * 0.92, 1 + depth * 0.34);
    if (!window.pasilloSite) {
      const nav = tour.querySelector('.corner-nav');
      const controls = ease(camera, 0.04, 0.14);
      visible(nav, controls);
      const turns = tour.querySelector('.turns');
      visible(turns, controls);
      turns.lastElementChild.disabled = p > 0.995;
      tour.querySelector('.film-line').style.transform = `scaleX(${p})`;
    }
    beats.forEach((el, i) => {
      const d = chapter - i;
      visible(el, i === 0 ? cover : 1 - ease(Math.abs(d), 0.25, 0.51));
      place(el, 0, reduce ? 0 : -h * 0.3 * d);
    });
    if (focusStop !== null && Math.abs(p * 4 - focusStop) < 0.01) {
      beats[focusStop].querySelector('h1,h2').focus({ preventScroll: true });
      focusStop = null;
    }
    const bird = tour.querySelector('.soar');
    const homeward = ease(camera, 0.77, 0.96);
    const launch = ease(camera, 0.02, 0.29);
    const fold = ease(camera, 0.08, 0.245);
    const show = 1 - ease(camera, 0.308, 0.465) + (window.pasilloSite ? 0 : homeward);
    visible(bird, show);
    const bx = narrow ? 0 : w * (0.36 - 0.138 * launch - 0.222 * homeward);
    const by =
      h *
      (narrow
        ? 0.09 - 0.34 * launch + 0.022 * homeward
        : -0.267 + 0.187 * launch - 0.17 * homeward);
    place(
      bird,
      bx + x * 1.26,
      by + y * 1.3,
      0.43 + launch * 0.57 - homeward * 0.51,
      -20 + fold * 20
    );
    flight.pose(
      bird.firstElementChild,
      fold,
      reduce ? 0 : Math.sin(depth * 53) * fold * (1 - homeward) * 0.48
    );
    const coins = tour.querySelector('.mint');
    const mintOpacity = 1 - ease(Math.abs(chapter - 2), 0.3, 0.51);
    visible(coins, mintOpacity);
    const turn = reduce ? 0 : Math.max(-1, Math.min(1, (chapter - 2) * 2));
    place(
      coins,
      (narrow ? 0 : -w * 0.22) + x,
      (narrow ? -0.235 : -0.07) * h + y,
      0.8 + mintOpacity * 0.2,
      turn * 25
    );
    if (window.pasilloSite) {
      if (mintOpacity > 0) window.pasilloSite.mint(turn, reduce ? 0 : px, reduce ? 0 : py);
    } else
      [...coins.children].forEach((coin, i) => {
        const side = i ? 1 : -1;
        coin.style.transform = `translate3d(${side * 19 + side * x * 0.04}%,${side * 18 + side * y * 0.09}%,0) rotate(${side * (17 + turn * 25)}deg) rotateY(${side * (18 - turn * 55)}deg)`;
      });
    const ticket = tour.querySelector('.docket');
    visible(ticket, 1 - ease(Math.abs(chapter - 3), 0.32, 0.5));
    place(
      ticket,
      (narrow ? 0 : w * 0.213) + x * 1.5,
      (narrow ? -0.24 : -0.08) * h + y,
      1,
      9 + (reduce ? 0 : (chapter - 3) * 22)
    );
  }
  function queue() {
    if (!raf) raf = requestAnimationFrame(draw);
  }
  addEventListener('resize', queue);
  addEventListener('scroll', queue, { passive: true });
  for (const type of ['wheel', 'touchstart'])
    addEventListener(
      type,
      () => {
        focusStop = null;
      },
      { passive: true }
    );
  addEventListener(
    'pointermove',
    (e) => {
      if (!fine.matches || e.pointerType === 'touch' || lessMotion()) return;
      tx = (e.clientX / innerWidth) * 2 - 1;
      ty = (e.clientY / innerHeight) * 2 - 1;
      queue();
    },
    { passive: true }
  );
  document.documentElement.addEventListener('pointerleave', () => {
    tx = ty = 0;
    queue();
  });
  matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', queue);
  addEventListener('keydown', (event) => {
    if (!touring || document.querySelector('dialog[open]')) return;
    if (event.key === 'Escape' && !window.pasilloSite) showWallet();
    if (['ArrowRight', 'ArrowLeft'].includes(event.key)) {
      event.preventDefault();
      advance(event.key === 'ArrowRight' ? 1 : -1);
    }
  });
  async function ready() {
    await Promise.all([
      document.fonts.ready,
      ...[...document.images].map((img) => img.decode().catch(() => {})),
    ]);
    await new Promise(requestAnimationFrame);
    draw();
    await new Promise(requestAnimationFrame);
    document.body.id = 'screenshot-ready';
  }
  function setView(view) {
    touring = view === 'journey';
    focusStop = null;
    offset =
      { home: 0, activity: 0.018, merchant: 0.032, moneygram: 0.043, send: 0.026, swap: 0.037 }[
        view
      ] ?? 0.016;
    tour.hidden = !touring;
    if (touring) {
      if (!tour.childElementCount) window.buildWalletTour(tour, go, advance);
    }
    if (touring && !window.pasilloSite) {
      const p = initial ? clamp(Number(params.get('p')) || 0) : 0;
      requestAnimationFrame(() => {
        if (!touring || window.pasilloSite) return;
        window.scrollTo(0, p * (document.documentElement.scrollHeight - innerHeight));
        draw();
        const beat = tour.querySelectorAll('.beat')[Math.round(p * 4)];
        beat.querySelector('h1,h2').focus({ preventScroll: true });
      });
    }
    initial = false;
    if (test) ready();
    queue();
  }
  return { setView, queue };
})();
