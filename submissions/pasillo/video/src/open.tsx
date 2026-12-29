import React from 'react';
import { AbsoluteFill, Easing, Img, interpolate, staticFile } from 'remotion';
import { Air, C, inOut, ramp, Say, useTick } from './kit';

const r = (n: number) => {
  const v = Math.sin(n * 127.1) * 43758.5453;
  return v - Math.floor(v);
};

const talk: { at: number; mine?: boolean; text: string; lines: number }[] = [
  { at: 4, text: 'did the money arrive??', lines: 1 },
  { at: 40, mine: true, text: 'not yet 😩', lines: 1 },
  { at: 74, text: 'bank said 3 to 5 days', lines: 1 },
  { at: 108, mine: true, text: 'it’s day 6', lines: 1 },
  { at: 142, text: 'they want ANOTHER form', lines: 1 },
  { at: 176, mine: true, text: 'and they took a fee 💀', lines: 1 },
  { at: 236, text: 'you just sent me a video\nfrom 9,000 km away', lines: 2 },
  { at: 292, mine: true, text: 'so why can’t I just\nsend you money HERE?', lines: 2 },
];
const top = (i: number) => talk.slice(0, i).reduce((a, m) => a + (m.lines === 2 ? 236 : 164), 0);

/** Two people, one very old problem. */
export const Problem = () => {
  const f = useTick();
  let y = 0;
  talk.forEach((m, i) => {
    y += ramp(f, m.at - 2, m.at + 22, 0, i ? top(i) - top(i - 1) : 0, inOut);
  });
  const zoom =
    1.42 -
    ramp(f, 100, 150, 0, 0.42, inOut) +
    ramp(f, 226, 262, 0, 0.3, inOut) +
    ramp(f, 332, 360, 0, 9, Easing.in(Easing.poly(4)));
  const sway = interpolate(f, [0, 360], [-1.6, 1.6]);
  return (
    <AbsoluteFill style={{ background: '#0b0a12', perspective: 1600 }}>
      <Img
        src={staticFile('art/landscape.webp')}
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          objectFit: 'cover',
          opacity: 0.28,
        }}
      />
      <div
        style={{
          position: 'absolute',
          left: 960,
          top: 560,
          transform: `scale(${zoom}) rotateY(${sway * 3}deg) rotateZ(${sway * 0.35}deg)`,
          transformOrigin: f > 325 ? '330px 60px' : '0 0',
        }}
      >
        {talk.map((m, i) => {
          const p = ramp(f, m.at, m.at + 13, 0, 1, Easing.bezier(0.2, 1.5, 0.4, 1));
          return f < m.at ? null : (
            <div
              key={i}
              style={{
                position: 'absolute',
                top: top(i) - y - 60,
                [m.mine ? 'right' : 'left']: -560,
                padding: '30px 44px',
                whiteSpace: 'pre',
                fontSize: 62,
                lineHeight: 1.18,
                fontWeight: 560,
                letterSpacing: '-0.025em',
                color: '#fff',
                background: m.mine ? '#005c4b' : '#202c33',
                borderRadius: m.mine ? '40px 10px 40px 40px' : '10px 40px 40px 40px',
                transformOrigin: m.mine ? '100% 0' : '0 0',
                scale: String(0.6 + 0.4 * p),
                opacity: ramp(f, m.at, m.at + 6),
                filter: `blur(${ramp(f, m.at, m.at + 10, 12, 0)}px)`,
                boxShadow: '0 24px 70px rgba(0,0,0,.45)',
              }}
            >
              {m.text}
              {m.mine && <span style={{ fontSize: 32, color: '#53bdeb', marginLeft: 22 }}>✓✓</span>}
            </div>
          );
        })}
      </div>
      <Air dust={10} />
    </AbsoluteFill>
  );
};

/** Words rushing past on every side. */
export const Tunnel: React.FC<{ words: string[]; hot: string; speed?: number }> = ({
  words,
  hot,
  speed = 1,
}) => {
  const f = useTick();
  const spokes = 16,
    rows = 9;
  return (
    <AbsoluteFill style={{ background: '#04020b', overflow: 'hidden' }}>
      <AbsoluteFill style={{ rotate: `${f * 0.22}deg`, scale: '1.12' }}>
        {Array.from({ length: spokes * rows }, (_, i) => {
          const spoke = i % spokes,
            row = Math.floor(i / spokes);
          const t = f * 0.034 * speed + (spoke % 3) / 3 + spoke * 0.07;
          const k = 0.05 * 1.86 ** (row + (t % 1));
          const d = 430 * k;
          const n = row - Math.floor(t) + 400;
          const word = words[(n * 5 + spoke * 3) % words.length]!;
          return (
            <div
              key={i}
              style={{
                position: 'absolute',
                left: 960,
                top: 540,
                transformOrigin: '0 50%',
                transform: `rotate(${(spoke / spokes) * 360}deg) translate(${d}px,-50%) scale(${k})`,
                whiteSpace: 'nowrap',
                fontSize: 50,
                lineHeight: 1,
                fontWeight: 800,
                letterSpacing: '-0.045em',
                color: r(n * 7 + spoke) > 0.68 ? hot : C.cloud,
                opacity: Math.min(1, k * 2.6 - 0.1),
              }}
            >
              <span
                style={{
                  display: 'inline-block',
                  scale: spoke > spokes / 4 && spoke < spokes * 0.75 ? '-1 -1' : '1',
                }}
              >
                {word}
              </span>
            </div>
          );
        })}
      </AbsoluteFill>
      <AbsoluteFill
        style={{ background: 'radial-gradient(circle at 50% 50%,#04020b 3%,transparent 20%)' }}
      />
    </AbsoluteFill>
  );
};

export const ProblemTunnel = () => {
  const f = useTick();
  const flash = ramp(f, 88, 96, 0, 1, Easing.in(Easing.cubic));
  return (
    <AbsoluteFill>
      <Tunnel
        words={['FEES', '3 TO 5 DAYS', 'FORMS', 'BRANCH HOURS', 'WAITING', 'TRY AGAIN']}
        hot="#ff5d7d"
        speed={1.5 + ramp(f, 40, 96, 0, 0.9, Easing.in(Easing.quad))}
      />
      <AbsoluteFill style={{ background: C.night, opacity: flash }} />
      <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center' }}>
        <Say at={95} step={2} size={230} align="center" weight={800}>
          Or just text it.
        </Say>
      </AbsoluteFill>
    </AbsoluteFill>
  );
};
