globalThis.flight = (() => {
  // Each fold has matching Bézier control points in the plane and the Pasillo mark.
  const pieces = [
    {
      plane: [3, 5, 92, 28, 190, 51, 280, 74, 215, 82, 158, 89, 91, 97, 62, 66, 32, 35, 3, 5],
      bird: [3, 5, 53, -7, 126, 11, 172, 66, 158, 85, 148, 98, 137, 108, 89, 108, 38, 66, 3, 5],
      colors: ['#aa70ff', '#7425f7', '#38049e', '#17004d'],
      vector: 'x1="0%" y1="3%" x2="95%" y2="90%"',
    },
    {
      plane: [
        38, 205, 57, 166, 76, 124, 91, 97, 148, 90, 218, 81, 280, 74, 280, 74, 280, 74, 280, 74,
        280, 74, 280, 74, 280, 74, 280, 74, 253, 89, 233, 100, 211, 112, 190, 123, 170, 134, 149,
        145, 126, 157, 108, 167, 87, 179, 75, 185, 51, 198, 38, 205,
      ],
      bird: [
        73, 207, 89, 165, 111, 131, 140, 101, 151, 87, 160, 76, 172, 66, 187, 45, 187, 24, 210, 24,
        226, 24, 230, 30, 245, 29, 280, 29, 261, 33, 242, 32, 230, 43, 219, 55, 216, 78, 210, 96,
        201, 122, 182, 141, 157, 155, 128, 172, 100, 185, 73, 207,
      ],
      colors: ['#c8a2ff', '#a675f6', '#6530e1', '#6e21f7'],
      vector: 'x1="95%" y1="8%" x2="15%" y2="95%"',
      line: 26,
    },
    {
      plane: [
        78, 156, 82, 135, 86, 116, 91, 97, 148, 90, 218, 81, 280, 74, 227, 86, 171, 98, 116, 110,
        103, 126, 91, 141, 78, 156,
      ],
      bird: [
        73, 207, 89, 165, 111, 131, 140, 101, 151, 87, 160, 76, 172, 66, 190, 80, 194, 105, 174,
        130, 155, 154, 122, 174, 73, 207,
      ],
      colors: ['#5820d8', '#32109c', '#7934f0', '#a374fe'],
      vector: 'x1="63%" y1="3%" x2="25%" y2="98%"',
    },
  ];
  let count = 0;
  const ease = (t, start = 0, end = 1) => {
    const x = Math.min(1, Math.max(0, (t - start) / (end - start)));
    return x * x * (3 - 2 * x);
  };
  function shape(piece, progress) {
    return (
      piece.plane
        .map((v, i) => {
          const cmd =
            i === 0
              ? 'M'
              : i === 2
                ? 'C'
                : i === piece.line
                  ? 'L'
                  : i === piece.line + 2
                    ? 'C'
                    : '';
          return cmd + (v + (piece.bird[i] - v) * progress).toFixed(2);
        })
        .join(' ') + 'Z'
    );
  }
  function mark() {
    const id = 'fold' + ++count;
    return `<svg class="fledgling" viewBox="0 0 282 210" aria-hidden="true"><defs>${pieces.map((piece, i) => `<linearGradient id="${id}-${i}" ${piece.vector}>${piece.colors.map((color, j) => `<stop offset="${j / 3}" stop-color="${color}"/>`).join('')}</linearGradient>`).join('')}</defs>${pieces.map((piece, i) => `<path fill="url(#${id}-${i})" d="${shape(piece, 1)}"/>`).join('')}</svg>`;
  }
  function pose(svg, progress, beat = 0) {
    const paths = svg.querySelectorAll('path');
    pieces.forEach((piece, i) => paths[i].setAttribute('d', shape(piece, progress)));
    paths[0].setAttribute(
      'transform',
      `translate(172 66) rotate(${beat * 16}) skewX(${beat * 11}) scale(1 ${1 - beat * 0.55}) translate(-172 -66)`
    );
    svg.style.filter = `brightness(${1.17 + 1.15 * (1 - progress)}) saturate(${0.12 + progress * 0.88})`;
  }
  function launch(q, thumb) {
    const card = stage.getBoundingClientRect();
    const viewportWidth = innerWidth,
      viewportHeight = innerHeight;
    const x = thumb.left + thumb.width / 2 - card.left;
    const y = thumb.top + thumb.height / 2 - card.top;
    const cx = card.width / 2;
    const cy = stage.querySelector('.seal').offsetTop + 53;
    const side = x > cx ? 1 : -1;
    const path = `M${x} ${y} C${x - side * 14} ${y - 83} ${cx - 145} ${cy + 202} ${cx - 87} ${cy + 110} S${cx + 10} ${cy + 72} ${cx} ${cy + 34}`;
    stage.classList.add('flying');
    for (const el of stage.children) el.inert = true;
    stage.insertAdjacentHTML(
      'beforeend',
      `<div class="sky" aria-hidden="true">
    <div class="flight-landscape"><img alt="" src="${artwork('valley')}"><img alt="" src="${artwork('crags')}"></div>
    <svg class="trail"><path d="${path}" pathLength="1"/></svg>
    <div class="jet">${mark()}</div></div>`
    );
    const sky = stage.querySelector('.sky');
    const jet = sky.querySelector('.jet');
    const svg = jet.firstElementChild;
    const trail = sky.querySelector('path');
    const length = trail.getTotalLength();
    const sparks = Array.from({ length: 21 }, (_, i) => {
      const el = document.createElement('i');
      const f = (i + 1) / 23;
      const p = trail.getPointAtLength(f * length);
      el.style.left = p.x + 'px';
      el.style.top = p.y + 'px';
      sky.append(el);
      return { el, f };
    });
    const start = performance.now();
    function step(now) {
      if (!sky.isConnected || request !== q) return;
      const t =
        lessMotion() || innerWidth !== viewportWidth || innerHeight !== viewportHeight
          ? 1
          : Math.min(1, Math.max(0, (now - start) / 1580));
      const distance = 1 - (1 - Math.min(1, t / 0.55)) ** 1.65;
      const p = trail.getPointAtLength(length * distance);
      const progress = ease(t, 0.22, 0.58);
      const settle = ease(t, 0.74, 1);
      const beat =
        Math.sin((t - 0.5) * Math.PI * 14) * ease(t, 0.42, 0.57) * (1 - ease(t, 0.72, 0.97));
      const width = 38 + 135 * ease(t, 0.06, 0.56) - 99 * settle;
      const ahead = trail.getPointAtLength(length * distance + 3);
      const heading = (Math.atan2(ahead.y - p.y, ahead.x - p.x) * 180) / Math.PI + 9;
      const tilt = heading * (1 - ease(t, 0.16, 0.41)) - 9 * Math.sin(Math.PI * progress);
      const lift = 34 * ease(t, 0.49, 0.93) + beat * 3;
      jet.style.transform = `translate3d(${p.x - 141}px,${p.y - lift - 105}px,0) rotate(${tilt}deg) scale(${width / 282})`;
      pose(svg, progress, beat);
      trail.style.strokeDashoffset = 1 - distance;
      trail.style.opacity = 1 - ease(t, 0.32, 0.62);
      sparks.forEach(({ el, f }, i) => {
        const age = Math.min(1, Math.max(0, (distance - f) * 2.3 + t * 0.98 - 0.33));
        el.style.opacity = distance < f ? 0 : 1 - age;
        el.style.transform = `translate(${Math.sin(i * 26) * age * 33}px,${age * (18 + 16 * Math.cos(i))}px) scale(${1.5 - age})`;
      });
      if (t < 1) {
        requestAnimationFrame(step);
        return;
      }
      sky.remove();
      stage.classList.remove('flying');
      for (const el of stage.children) el.inert = false;
      stage.querySelector('h1').focus({ preventScroll: true });
    }
    step(start);
  }
  return { mark, pose, launch, ease };
})();
