import { AbsoluteFill, Easing } from 'remotion';
import { Bird } from './bird';
import { ramp, useTick } from './kit';

const FALL = 60;
const calm = Easing.bezier(0.33, 0, 0.2, 1);

/** One drop, still water, and the name. */
export const End = () => {
  const f = useTick();
  const fall = ramp(f, 14, FALL, 0, 1, Easing.in(Easing.quad));
  const show = (at: number, long = 50) => ramp(f, at, at + long, 0, 1, calm);
  return (
    <AbsoluteFill style={{ background: '#040208' }}>
      <AbsoluteFill
        style={{
          background: 'radial-gradient(60% 46% at 50% 74%,rgba(82,30,190,.34),transparent)',
          opacity: ramp(f, FALL, FALL + 90, 0.15, 1, calm),
        }}
      />
      <svg viewBox="0 0 1920 1080" style={{ position: 'absolute', inset: 0 }}>
        <defs>
          <radialGradient id="bead" cx="38%" cy="30%">
            <stop offset="0" stopColor="#ffe3ff" />
            <stop offset=".35" stopColor="#a15cff" />
            <stop offset="1" stopColor="#4a10d8" />
          </radialGradient>
        </defs>
        {f < FALL && (
          <ellipse cx={960} cy={-30 + fall * 830} rx={9} ry={9 + fall * 9} fill="url(#bead)" />
        )}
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
          bottom: 66,
          textAlign: 'center',
          fontSize: 21,
          fontWeight: 500,
          color: '#81759a',
          letterSpacing: '0.02em',
          opacity: show(FALL + 130),
        }}
      >
        Built on Stellar
      </div>
      <AbsoluteFill
        style={{ background: '#000', opacity: ramp(f, 318, 356, 0, 1, Easing.linear) }}
      />
    </AbsoluteFill>
  );
};
