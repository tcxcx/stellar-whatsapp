import React from 'react';
import { AbsoluteFill, Easing } from 'remotion';
import { Air, bar, Bars, C, Clip, Finger, inOut, Night, Phone, ramp, Say, useTick } from './kit';
import { Liquid } from './liquid';

type P = [number, number];
type View = { x: number; y: number; zoom: number; roll: number };

/** World space: the two top edges meet at the origin. The sender is below, upright; the receiver is above, facing them. */
const H = 1010,
  W = (H * 390) / 844,
  HOME = H * 0.355,
  R = 104,
  CORNER = W * 0.135;
const spin = ([x, y]: P, deg: number): P => {
  const a = (deg * Math.PI) / 180;
  return [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
};
const project = (v: View, p: P): P => {
  const [x, y] = spin([p[0] - v.x, p[1] - v.y], v.roll);
  return [960 + x * v.zoom, 540 + y * v.zoom];
};

/** A phone is placed by the middle of its top edge. */
type Body = { x: number; y: number; angle: number };
const onPhone = (b: Body, [x, y]: P): P => {
  const [u, w] = spin([x, y], b.angle);
  return [b.x + u, b.y + w];
};
const outline = (b: Body): P[] => {
  const pts: P[] = [];
  for (const [cx, cy, a0] of [
    [W / 2 - CORNER, CORNER, -90],
    [W / 2 - CORNER, H - CORNER, 0],
    [-W / 2 + CORNER, H - CORNER, 90],
    [-W / 2 + CORNER, CORNER, 180],
  ] as const)
    for (let k = 0; k <= 8; k++) {
      const a = ((a0 + k * 11.25) * Math.PI) / 180;
      pts.push(onPhone(b, [cx + Math.cos(a) * CORNER, cy + Math.sin(a) * CORNER]));
    }
  return pts;
};
const glass = (v: View, shapes: P[][]) =>
  `path("${shapes
    .map(
      (s) =>
        'M' +
        s
          .map((p) =>
            project(v, p)
              .map((n) => n.toFixed(2))
              .join(' ')
          )
          .join('L') +
        'Z'
    )
    .join('')}")`;
const seam = (half: number): P[] => [
  [-half, -40],
  [half, -40],
  [half, 40],
  [-half, 40],
];

const Handset: React.FC<{
  v: View;
  b: Body;
  label: string;
  note: string;
  ring?: number;
  charge?: number;
}> = ({ v, b, label, note, ring = 0, charge = 0 }) => {
  const f = useTick();
  const [x, y] = project(v, [b.x, b.y]);
  return (
    <div
      style={{
        position: 'absolute',
        left: x - W / 2,
        top: y,
        width: W,
        height: H,
        transformOrigin: '50% 0',
        transform: `rotate(${b.angle + v.roll}deg) scale(${v.zoom})`,
      }}
    >
      <Phone
        h={H}
        style={{
          boxShadow: `0 0 0 7px #2d2152,0 0 0 11px #9a84d6,0 0 ${90 + charge * 110}px rgba(120,40,255,${0.35 + charge * 0.35})`,
        }}
      >
        <div
          style={{
            position: 'absolute',
            inset: 0,
            background: 'linear-gradient(#1d0a47,#07031a 34%,#05030d 66%,#1b0544)',
          }}
        />
        {[0, 1, 2].map((k) => {
          const p = (f / 80 + k / 3) % 1;
          const r = 130 + p * 330;
          return (
            <div
              key={k}
              style={{
                position: 'absolute',
                left: W / 2 - r,
                top: HOME - r,
                width: r * 2,
                height: r * 2,
                borderRadius: r,
                border: '3px solid #7a3bff',
                boxSizing: 'border-box',
                opacity: (1 - p) * (0.14 + charge * 0.3),
              }}
            />
          );
        })}
        {ring > 0 && (
          <svg width={W} height={H} style={{ position: 'absolute', opacity: ring }}>
            <circle
              cx={W / 2}
              cy={HOME}
              r={R}
              fill="none"
              stroke="#a58be0"
              strokeWidth={4}
              strokeLinecap="round"
              strokeDasharray="0 15.55"
            />
          </svg>
        )}
        <div
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            top: H * 0.68,
            textAlign: 'center',
            color: C.cloud,
          }}
        >
          <div style={{ fontSize: 36, fontWeight: 700, letterSpacing: '-0.03em' }}>{label}</div>
          <div style={{ fontSize: 20, fontWeight: 500, color: '#c9bfe2', marginTop: 10 }}>
            {note}
          </div>
        </div>
      </Phone>
    </div>
  );
};

const glyphs: Record<string, string> = {
  $: '0010001111101000111000101111100010000',
  2: '01110100010000100010001000100011111',
  5: '11111100001111000001000011000101110',
  0: '01110100011001110101110011000101110',
  '.': '00000000000000000000000000110001100',
};
/** The amount as dots, centred on zero, in the same dotted face as the app. */
const amount: P[] = (() => {
  const step = 4.9,
    dots: P[] = [];
  let x = 0;
  for (const ch of '$25.00') {
    const g = ch === '$' ? '00100011111010001110001011111000100' : glyphs[ch]!;
    const wide = ch === '.' ? 3 : 5;
    for (let i = 0; i < 35; i++)
      if (g[i] === '1')
        dots.push([(x + (i % 5) - (ch === '.' ? 1 : 0)) * step, (Math.floor(i / 5) - 3) * step]);
    x += wide + 1;
  }
  const mid = ((x - 2) * step) / 2;
  return dots.map(([a, b]) => [a - mid, b]);
})();
const Dots: React.FC<{
  v: View;
  at: (dot: P, i: number) => { p: P; to?: P };
  size?: number;
  opacity?: number;
}> = ({ v, at, size = 4.1, opacity = 1 }) => (
  <svg viewBox="0 0 1920 1080" style={{ position: 'absolute', inset: 0, opacity }}>
    {amount.map((dot, i) => {
      const { p, to } = at(dot, i);
      const a = project(v, p),
        b = to ? project(v, to) : a;
      return (
        <line
          key={i}
          x1={a[0]}
          y1={a[1]}
          x2={b[0] + 0.01}
          y2={b[1]}
          stroke="#fff"
          strokeWidth={size * v.zoom}
          strokeLinecap="round"
        />
      );
    })}
  </svg>
);

/** Smooth hand movement through a list of poses. */
const hand = (keys: [number, number, number, number][], t: number): [number, number, number] => {
  let i = 0;
  while (i < keys.length - 2 && t >= keys[i + 1]![0]) i++;
  const a = keys[i]!,
    b = keys[i + 1]!,
    p = keys[i - 1] ?? a,
    n = keys[i + 2] ?? b;
  const h = b[0] - a[0],
    u = Math.min(1, Math.max(0, (t - a[0]) / h));
  return [1, 2, 3].map((k) => {
    const m0 = p === a ? 0 : ((b[k]! - p[k]!) / (b[0] - p[0])) * h,
      m1 = n === b ? 0 : ((n[k]! - a[k]!) / (n[0] - a[0])) * h;
    return (
      (2 * u ** 3 - 3 * u ** 2 + 1) * a[k]! +
      (u ** 3 - 2 * u ** 2 + u) * m0 +
      (3 * u ** 2 - 2 * u ** 3) * b[k]! +
      (u ** 3 - u ** 2) * m1
    );
  }) as [number, number, number];
};

const TOUCH = 312;
const SENSE = bar(6);
const path: [number, number, number, number][] = [
  [0, 1150, -640, 30],
  [58, 600, -330, 20],
  [82, 500, -310, 17],
  [128, -430, -330, -15],
  [170, -300, -110, -9],
  [190, -290, -104, -8],
  [212, -840, -520, -26],
  [236, -800, -500, -24],
  [286, 40, -190, 3],
  [TOUCH, 0, -8, 0],
];
const other = (t: number): Body => {
  if (t >= TOUCH)
    return {
      x: 0,
      y: -8 + 9 * Math.exp(-(t - TOUCH) / 5) * -Math.abs(Math.sin((t - TOUCH) / 3.2)),
      angle: 180,
    };
  const [x, y, a] = hand(path, t);
  return { x, y, angle: 180 + a };
};
const closeness = (b: Body) =>
  Math.min(1, Math.max(0, (1290 - Math.hypot(b.x, b.y - HOME)) / (1290 - HOME - 8))) ** 1.25;

const LINKS = 9;
type Drop = { chain: P[]; cap: P; near: number };
/** The liquid is a chain of masses on springs. The far end is softest, so it trails, stretches and rings. */
const flow: Drop[] = (() => {
  const chain = Array.from({ length: LINKS }, () => ({ x: 0, y: HOME, u: 0, v: 0 }));
  const cap = { x: 0, y: -900, u: 0, v: 0 };
  const steps = 8,
    dt = 1 / 60 / steps,
    frames: Drop[] = [];
  for (let n = 0; n <= SENSE * 2; n++) {
    const t = n / 2,
      b = other(t),
      near = closeness(b);
    const d = Math.hypot(b.x, b.y - HOME) || 1;
    const reach = near * (HOME - 12);
    for (let k = 0; k < steps; k++) {
      chain.forEach((m, i) => {
        const s = i / (LINKS - 1);
        const tx = (b.x / d) * reach * (0.07 + 0.93 * s ** 1.15),
          ty = HOME + ((b.y - HOME) / d) * reach * (0.07 + 0.93 * s ** 1.15);
        const w = 15 - 6.5 * s,
          damp = 0.46 - 0.16 * s;
        m.u += (w * w * (tx - m.x) - 2 * damp * w * m.u) * dt;
        m.v += (w * w * (ty - m.y) - 2 * damp * w * m.v) * dt;
        m.x += m.u * dt;
        m.y += m.v * dt;
      });
      const local = spin([0 - b.x, HOME - b.y], -b.angle);
      const want = onPhone(b, [Math.max(-W / 2 + 90, Math.min(W / 2 - 90, local[0] * 0.55)), 0]);
      if (n === 0) [cap.x, cap.y] = want;
      cap.u += (900 * (want[0] - cap.x) - 40 * cap.u) * dt;
      cap.v += (900 * (want[1] - cap.y) - 40 * cap.v) * dt;
      cap.x += cap.u * dt;
      cap.y += cap.v * dt;
    }
    frames.push({ chain: chain.map((m) => [m.x, m.y] as P), cap: [cap.x, cap.y], near });
  }
  return frames;
})();
const drop = (t: number) => flow[Math.max(0, Math.min(flow.length - 1, Math.round(t * 2)))]!;

const paint =
  (v: View, draw: (c: CanvasRenderingContext2D) => void) => (c: CanvasRenderingContext2D) => {
    c.save();
    c.translate(960, 540);
    c.scale(v.zoom, v.zoom);
    c.rotate((v.roll * Math.PI) / 180);
    c.translate(-v.x, -v.y);
    c.fillStyle = c.strokeStyle = '#fff';
    draw(c);
    c.restore();
  };
const ball = (c: CanvasRenderingContext2D, x: number, y: number, r: number) => {
  if (r > 0.5) {
    c.beginPath();
    c.arc(x, y, r, 0, Math.PI * 2);
    c.fill();
  }
};
/** Filled tube through the chain, so stretched liquid stays one smooth surface. */
const tube = (c: CanvasRenderingContext2D, pts: P[], radius: (s: number) => number) => {
  for (let i = 0; i < pts.length - 1; i++)
    for (let k = 0; k < 10; k++) {
      const u = k / 10,
        s = (i + u) / (pts.length - 1);
      ball(
        c,
        pts[i]![0] + (pts[i + 1]![0] - pts[i]![0]) * u,
        pts[i]![1] + (pts[i + 1]![1] - pts[i]![1]) * u,
        radius(s)
      );
    }
};
const reachOut = (c: CanvasRenderingContext2D, d: Drop) => {
  const body = R * (1 - 0.1 * d.near);
  const long = Math.hypot(
    d.chain[LINKS - 1]![0] - d.chain[0]![0],
    d.chain[LINKS - 1]![1] - d.chain[0]![1]
  );
  const slim = Math.min(1, long / 260);
  tube(
    c,
    d.chain,
    (s) =>
      body * (1 - s) ** (0.55 + slim * 0.75) * (1 - 0.1 * slim * s) +
      (16 + 12 * d.near) * s * slim +
      (1 - slim) * body * 0.35 * s
  );
};

/** Lines of force from the liquid to the phone it feels. */
const Force: React.FC<{ v: View; from: P; b: Body; power: number }> = ({ v, from, b, power }) => {
  const f = useTick();
  return (
    <svg viewBox="0 0 1920 1080" style={{ position: 'absolute', inset: 0, mixBlendMode: 'screen' }}>
      {Array.from({ length: 11 }, (_, i) => {
        const k = (i - 5) / 5;
        const a = project(v, [k * W * 0.44, 6]),
          e = project(v, onPhone(b, [-k * W * 0.44, 6]));
        const span = Math.hypot(e[0] - a[0], e[1] - a[1]);
        const c1 = project(v, [k * (W * 0.44 + span * 0.5) + from[0] * 0.3, -span * 0.36]),
          c2 = project(v, onPhone(b, [-k * (W * 0.44 + span * 0.5), -span * 0.36]));
        const d = `M${a}C${c1} ${c2} ${e}`;
        return (
          <g key={i} fill="none" stroke={i % 3 ? '#8a4dff' : '#f3bcff'}>
            <path d={d} strokeWidth={2} opacity={power * 0.32} />
            <path
              d={d}
              strokeWidth={4}
              strokeLinecap="round"
              pathLength={1}
              strokeDasharray="0.1 0.4"
              strokeDashoffset={-((f / 38 + i * 0.137) % 1)}
              opacity={power}
            />
          </g>
        );
      })}
    </svg>
  );
};

const Aside: React.FC<{ children: string; at: number; leave?: number; right?: boolean }> = ({
  children,
  at,
  leave,
  right,
}) => (
  <div style={{ position: 'absolute', [right ? 'left' : 'left']: right ? 1265 : 120, top: 610 }}>
    <Say at={at} leave={leave} size={92}>
      {children}
    </Say>
  </div>
);

/** The phone feels another phone move, and the money leans after it. */
export const Sense = () => {
  const f = useTick();
  const b = other(f),
    d = drop(f),
    a: Body = { x: 0, y: 8, angle: 0 };
  const joined = ramp(f, TOUCH - 3, TOUCH + 12);
  const v: View = {
    x: 0,
    y: ramp(f, 0, SENSE, 40, 20, Easing.linear),
    zoom: ramp(f, 0, SENSE, 0.86, 0.94, Easing.linear) + 0.05 * joined,
    roll: Math.sin(f / 60) * 0.7,
  };
  const power = Math.min(1, d.near * 1.15) * ramp(f, 14, 40);
  const lag = d.chain[1]!;
  return (
    <AbsoluteFill>
      <Night x={50 + (b.x / 1920) * 40} y={42} strength={0.55 + d.near * 0.45} />
      <Force v={v} from={d.chain[4]!} b={b} power={power * (1 - joined)} />
      <Handset
        v={v}
        b={a}
        label="Bring the phones together"
        note="Top edge to top edge"
        charge={d.near}
      />
      <Handset
        v={v}
        b={b}
        label="Ready to receive"
        note="Phones beside you can see this for a minute"
        ring={0.8}
        charge={d.near}
      />
      <Liquid
        time={f / 16}
        soft={8}
        glow={0.9}
        depth={0.1}
        style={{
          clipPath: glass(v, [outline(a), outline(b), ...(joined > 0 ? [seam(150 * joined)] : [])]),
        }}
        draw={paint(v, (c) => {
          reachOut(c, d);
          const r = 26 + 74 * d.near;
          ball(
            c,
            d.cap[0] + (b.x - d.cap[0]) * 0,
            d.cap[1] + (d.near < 1 ? -0.12 * r : 0),
            r * ramp(d.near, 0.12, 0.5, 0, 1, Easing.linear)
          );
          if (joined > 0) tube(c, [d.chain[LINKS - 1]!, [0, -40]], () => 44 * joined);
        })}
      />
      <Dots v={v} at={([x, y]) => ({ p: [lag[0] * 0.8 + x, lag[1] * 0.8 + HOME * 0.2 + y] })} />
      <Aside at={34} leave={112}>
        {'It feels the\nother phone.'}
      </Aside>
      <Aside at={136} leave={186} right>
        {'Come closer.\nIt reaches.'}
      </Aside>
      <Aside at={206} leave={258} right>
        {'Pull away.\nIt lets go.'}
      </Aside>
      <Aside at={TOUCH - 4}>{'Touch.\nIt connects.'}</Aside>
      {f > TOUCH && (
        <AbsoluteFill
          style={{
            background: `radial-gradient(circle at 50% 50%,rgba(220,170,255,${0.6 * (1 - ramp(f, TOUCH, TOUCH + 20))}),transparent 46%)`,
          }}
        />
      )}
      <Air dust={50} />
      <Bars open={1} />
    </AbsoluteFill>
  );
};

export const NearTitle = () => {
  const f = useTick();
  return (
    <AbsoluteFill>
      <Night y={50} strength={ramp(f, 0, 100, 0.25, 0.9, Easing.linear)} />
      <AbsoluteFill
        style={{
          alignItems: 'center',
          justifyContent: 'center',
          scale: String(ramp(f, 0, 120, 1, 1.08, Easing.linear)),
        }}
      >
        <Say at={4} leave={44} size={150} align="center" color={C.muted}>
          Right next to them?
        </Say>
      </AbsoluteFill>
      <AbsoluteFill
        style={{
          alignItems: 'center',
          justifyContent: 'center',
          scale: String(ramp(f, 50, 120, 1, 1.07, Easing.linear)),
        }}
      >
        <Say at={54} step={5} size={212} align="center" weight={800}>
          Pay magnetically.
        </Say>
      </AbsoluteFill>
      <Air dust={60} />
      <Bars open={ramp(f, 0, 40, 0, 1, inOut)} />
    </AbsoluteFill>
  );
};

export const Match = () => {
  const f = useTick();
  return (
    <AbsoluteFill>
      <Night y={110} />
      <div style={{ position: 'absolute', left: 120, top: 390, width: 800 }}>
        <Say at={2} size={108}>
          {'Same number?\nRight person.'}
        </Say>
      </div>
      {(['near-a', 'near-b'] as const).map((clip, i) => (
        <div
          key={clip}
          style={{
            position: 'absolute',
            left: 1040 + i * 400,
            top: 164,
            translate: `0 ${ramp(f, i * 3, 24 + i * 3, 160, 0)}px`,
          }}
        >
          <Phone h={752}>
            <Clip name={clip} from={6.85} rate={0.5} />
          </Phone>
        </div>
      ))}
      <Air dust={20} />
      <Bars open={1} />
    </AbsoluteFill>
  );
};

export const CLIMAX = bar(7);
const LIFT = 262;
/** The flood keeps one clock across the cut, so the liquid does not jump. */
const clock = (tick: number) => tick / 16;
const slow = Easing.bezier(0.5, 0, 0.3, 1);

/** Passkey, crossing, and the money itself carrying us out. The camera turns over so the receiver ends upright. */
export const Climax = () => {
  const f = useTick(),
    t = f - LIFT;
  const v: View = {
    x: 0,
    y:
      ramp(f, 0, 70, 20, 165, inOut) -
      ramp(f, 104, 214, 0, 365, slow) +
      ramp(t, 0, 66, 0, 200, inOut),
    zoom:
      ramp(f, 0, 80, 0.99, 1.3, inOut) +
      ramp(f, 96, 150, 0, 0.18, inOut) -
      ramp(f, 176, 244, 0, 0.4, inOut) -
      ramp(t, 0, 60, 0, 0.14, inOut),
    roll: ramp(f, 100, 236, 0, 180, Easing.bezier(0.6, 0, 0.25, 1)),
  };
  const gap = 8 + ramp(t, 0, 76, 0, 306, inOut);
  const a: Body = { x: 0, y: gap, angle: 0 },
    b: Body = { x: 0, y: -gap, angle: 180 };
  const q = ramp(f, 104, 214, 0, 1, Easing.bezier(0.55, 0, 0.35, 1));
  const cut = ramp(f, 196, 226, 0, 1, Easing.in(Easing.quad));
  const rise = ramp(t, 4, 66, 0, 1, inOut);
  const swell = ramp(t, 104, 154, 0, 1, Easing.in(Easing.poly(3.2)));
  const float = Math.sin(t / 11) * 9 * rise * (1 - swell);
  const at: P = [0, -(HOME + 8) * (1 - rise) + float];
  const size = R + 66 * rise + 2200 * swell;
  const settle =
    1 + 0.09 * Math.exp(-Math.max(0, f - 222) / 9) * Math.sin((f - 222) / 2.6) * (f > 222 ? 1 : 0);
  const signed = ramp(f, 14, 42, 0, 1, Easing.linear);
  const show = ramp(f, 4, 14) * (1 - ramp(f, 50, 60));
  const pulse = ramp(f, 42, 48) * (1 - ramp(f, 48, 86));
  return (
    <AbsoluteFill>
      <Night y={50} strength={0.85 + pulse * 0.4} />
      <Handset
        v={v}
        b={a}
        label={f < 214 ? 'Approved' : 'Sent $25.00'}
        note={f < 214 ? 'On its way' : 'To Maya Rivera'}
        charge={1 - q}
      />
      <Handset
        v={v}
        b={b}
        label={f < 214 ? 'They approved' : 'You received $25.00'}
        note={f < 214 ? 'On its way' : 'You can move apart'}
        ring={0.8 * (1 - ramp(q, 0.6, 1))}
        charge={0.4 + 0.6 * q}
      />
      {t > 10 && (
        <Force v={v} from={[0, 0]} b={b} power={ramp(t, 14, 60) * 0.5 * (1 - ramp(t, 100, 122))} />
      )}
      <Liquid
        time={clock(f)}
        soft={8}
        glow={1.1}
        depth={0.1 + 0.9 * ramp(t, 116, 152, 0, 1, Easing.linear)}
        style={t < 2 ? { clipPath: glass(v, [outline(a), outline(b), seam(170)]) } : undefined}
        draw={paint(v, (c) => {
          if (t < 2) {
            const y0 = HOME + 8,
              y1 = -HOME - 8;
            ball(c, 0, y0 - q * 60, R * 0.94 * Math.sqrt(1 - q) * (1 - cut));
            ball(c, 0, y1, R * Math.sqrt(q) * settle);
            const top = y1 + 40 * (1 - q),
              low = y0 + (y1 - y0) * cut;
            for (let y = low; y >= y1 * Math.min(1, 0.1 + q * 3); y -= 4) {
              const s = (y0 - y) / (y0 - y1);
              let r =
                27 +
                13 * Math.sin(s * 9 - f / 5) * (0.3 + 0.7 * Math.sin(q * Math.PI)) +
                26 * Math.exp(-(((s - 0.5) / 0.1) ** 2)) * (1 - q);
              for (let k = 0; k < 3; k++)
                r += 46 * Math.exp(-(((s - (q * 1.7 - 0.12 - k * 0.24)) / 0.07) ** 2));
              r +=
                60 * Math.max(0, 1 - s / 0.24) ** 2 * (1 - q) +
                46 * Math.max(0, 1 - (1 - s) / 0.2) ** 2 * q;
              ball(
                c,
                Math.sin(s * 5 + f / 13) * 7 * Math.sin(s * Math.PI),
                Math.max(y, top - 40),
                r * (1 - cut * 0.55)
              );
            }
            return;
          }
          c.beginPath();
          for (let i = 0; i <= 120; i++) {
            const g = (i / 120) * Math.PI * 2;
            const w = 1 + (0.034 * Math.sin(g * 2 + t / 8) + 0.02 * Math.sin(g * 3 - t / 6)) * rise;
            c.lineTo(at[0] + Math.cos(g) * size * w, at[1] + Math.sin(g) * size * w);
          }
          c.fill();
          for (let i = 0; i < 22; i++) {
            const side = i % 2 ? 1 : -1,
              s = 18 + i * 3.7,
              p = ramp(t, s, s + 50, 0, 1, Easing.in(Easing.quad));
            if (p <= 0 || p >= 1) continue;
            const x =
              (((i * 83) % 380) - 190) * (1 - p) +
              Math.sin(p * Math.PI) * (((i * 53) % 9) - 4) * 58;
            ball(
              c,
              x,
              side * (gap + 6) * (1 - p) + at[1] * p,
              (11 + ((i * 31) % 14)) * ramp(p, 0, 0.2)
            );
          }
        })}
      />
      {t < 2 ? (
        <Dots
          v={v}
          at={([x, y], i) => {
            const s = ((i * 37) % 97) / 97;
            const go = (k: number) => {
              const p = ramp(k, 92 + s * 34, 190 + s * 38, 0, 1, Easing.bezier(0.6, 0, 0.3, 1));
              const pinch = 1 - 0.72 * Math.sin(p * Math.PI) ** 0.7;
              const turn = ramp(p, 0.62, 1, 0, 180);
              const [u, w] = spin([x, y], turn);
              return [
                u * pinch + Math.sin(p * 9 + i) * 9 * Math.sin(p * Math.PI),
                HOME + 8 - p * (2 * HOME + 16) + w,
              ] as P;
            };
            return { p: go(f), to: go(f - 2.2) };
          }}
        />
      ) : (
        <Dots
          v={v}
          size={4.1 * (1 + 0.62 * rise) * (1 + 5 * swell)}
          opacity={1 - ramp(swell, 0.04, 0.3)}
          at={([x, y]) => {
            const k = (1 + 0.62 * rise) * (1 + 5 * swell);
            return { p: [at[0] - x * k, at[1] - y * k] };
          }}
        />
      )}
      <div
        style={{
          position: 'absolute',
          left: 960 - 130,
          top: 270,
          width: 260,
          height: 260,
          borderRadius: 70,
          background: 'rgba(17,8,44,.9)',
          boxShadow: 'inset 0 0 0 2px rgba(176,138,255,.5),0 30px 90px rgba(0,0,0,.6)',
          display: 'grid',
          placeItems: 'center',
          opacity: show,
          scale: String(0.85 + show * 0.15),
        }}
      >
        <Finger size={170} progress={signed} color={signed >= 1 ? '#fff' : C.iris} />
      </div>
      <Aside at={3} leave={76}>
        {'Only you\napprove.'}
      </Aside>
      <Aside at={206} leave={258} right>
        {'And the money\ncrosses over.'}
      </Aside>
      <div style={{ position: 'absolute', left: 170, top: 480 }}>
        <Say at={LIFT + 46} leave={LIFT + 116} size={120} weight={800}>
          Paid.
        </Say>
      </div>
      <div style={{ position: 'absolute', left: 1270, top: 480 }}>
        <Say at={LIFT + 62} leave={LIFT + 116} size={92}>
          Just like that.
        </Say>
      </div>
      <AbsoluteFill style={{ opacity: 1 - ramp(t, 116, 146) }}>
        <Air dust={60} />
      </AbsoluteFill>
      <Bars open={1 - ramp(t, 112, 152, 0, 1, inOut)} />
    </AbsoluteFill>
  );
};

/** Laid over the next scene: the flood opens from the middle. */
export const FloodOpen = () => {
  const f = useTick();
  const r = ramp(f, 2, 50, 0, 1360, Easing.bezier(0.5, 0, 0.35, 1));
  if (f > 52) return null;
  return (
    <Liquid
      time={clock(f + CLIMAX)}
      soft={9}
      glow={0}
      depth={1}
      draw={(c) => {
        c.fillStyle = '#fff';
        c.fillRect(0, 0, 1920, 1080);
        c.fillStyle = '#000';
        c.beginPath();
        for (let i = 0; i <= 120; i++) {
          const a = (i / 120) * Math.PI * 2;
          const w = 1 + 0.09 * Math.sin(a * 3 + f / 7) + 0.055 * Math.sin(a * 5 - f / 5);
          c.lineTo(960 + Math.cos(a) * r * w, 540 + Math.sin(a) * r * w);
        }
        c.fill();
      }}
    />
  );
};
