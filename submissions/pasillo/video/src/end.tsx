import { AbsoluteFill, Easing, Img, staticFile } from 'remotion';
import { Bird } from './bird';
import { ramp, useTick } from './kit';

export const DARK = '#040208';
const FALL = 60;
const calm = Easing.bezier(0.33, 0, 0.2, 1);

export const Bead = ({ y, glow, stretch = 0 }: { y: number; glow: number; stretch?: number }) => (
  <svg viewBox="0 0 1920 1080" style={{ position: 'absolute', inset: 0, opacity: glow }}>
    <defs>
      <radialGradient id="bead" cx="38%" cy="30%">
        <stop offset="0" stopColor="#ffe3ff" />
        <stop offset=".35" stopColor="#a15cff" />
        <stop offset="1" stopColor="#4a10d8" />
      </radialGradient>
      <radialGradient id="halo">
        <stop offset="0" stopColor="#8a4bff" stopOpacity=".55" />
        <stop offset="1" stopColor="#8a4bff" stopOpacity="0" />
      </radialGradient>
    </defs>
    <circle cx={960} cy={y} r={90} fill="url(#halo)" />
    <ellipse cx={960} cy={y} rx={13 - stretch * 3} ry={13 + stretch * 9} fill="url(#bead)" />
  </svg>
);

/** One drop, still water, and the name. */
export const End = () => {
  const f = useTick();
  const hang = ramp(f, 0, 26, 0, 1, Easing.inOut(Easing.sin));
  const fall = ramp(f, 26, FALL, 0, 1, Easing.in(Easing.quad));
  const show = (at: number, long = 50) => ramp(f, at, at + long, 0, 1, calm);
  return (
    <AbsoluteFill style={{ background: DARK }}>
      <AbsoluteFill
        style={{
          background: 'radial-gradient(60% 46% at 50% 74%,rgba(82,30,190,.34),transparent)',
          opacity: ramp(f, 0, FALL, 0, 0.15) + ramp(f, FALL, FALL + 90, 0, 0.85, calm),
        }}
      />
      {f < FALL && <Bead y={540 - hang * 16 + fall * 276} glow={1} stretch={fall} />}
      <svg viewBox="0 0 1920 1080" style={{ position: 'absolute', inset: 0 }}>
        {Array.from({ length: 5 }, (_, i) => {
          const p = ramp(f, FALL + i * 17, FALL + i * 17 + 190, 0, 1, Easing.out(Easing.cubic));
          return p > 0 && p < 1 ? (
            <ellipse
              key={i}
              cx={960}
              cy={800}
              rx={p * (900 - i * 70)}
              ry={p * (900 - i * 70) * 0.17}
              fill="none"
              stroke="#c3a2ff"
              strokeWidth={2.4 * (1 - p) + 0.5}
              opacity={(1 - p) ** 1.6 * (0.85 - i * 0.12)}
            />
          ) : null;
        })}
      </svg>
      <div
        style={{
          position: 'absolute',
          left: 960 - 75,
          top: 330,
          opacity: show(FALL + 22),
          translate: `0 ${(1 - show(FALL + 22, 80)) * 16}px`,
        }}
      >
        <Bird fold={1} width={150} />
      </div>
      <div
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          top: 478,
          textAlign: 'center',
          fontSize: 92,
          fontWeight: 500,
          color: '#f4f1fa',
          letterSpacing: '-0.035em',
          opacity: show(FALL + 46),
        }}
      >
        Pasillo
      </div>
      <div
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          top: 612,
          textAlign: 'center',
          fontSize: 34,
          fontWeight: 450,
          color: '#b9adcf',
          letterSpacing: '-0.01em',
          opacity: show(FALL + 84),
        }}
      >
        Your money speaks every currency.
      </div>
      <div
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: 78,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 22,
          fontSize: 30,
          fontWeight: 450,
          color: '#b9adcf',
          letterSpacing: '-0.01em',
          opacity: show(FALL + 108),
        }}
      >
        Built on
        <Img src={staticFile('art/stellar.png')} style={{ width: 232 }} />
      </div>
      <AbsoluteFill
        style={{ background: '#000', opacity: ramp(f, 318, 356, 0, 1, Easing.linear) }}
      />
    </AbsoluteFill>
  );
};
