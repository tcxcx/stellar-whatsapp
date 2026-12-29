import React from 'react';
import { AbsoluteFill, Easing, Img, Sequence, staticFile } from 'remotion';
import { Bird } from './bird';
import { C, Clip, Night, ramp, useTick } from './kit';
import { Note, notes } from './mid';

/** Logo turns in space, then the camera goes through it. */
export const Spin = () => {
  const f = useTick();
  const turn = ramp(f, 0, 44, -430, 0, Easing.bezier(0.1, 0.7, 0.2, 1));
  const through = ramp(f, 46, 60, 0, 1, Easing.in(Easing.cubic));
  return (
    <AbsoluteFill style={{ perspective: 1400 }}>
      <Night y={50} />
      {[5, 4, 3, 2, 1, 0].map((i) => (
        <div
          key={i}
          style={{
            position: 'absolute',
            left: 960 - 290,
            top: 300,
            opacity: (i ? 0.16 : 1) * ramp(f, 0, 8),
            transform: `rotateY(${turn - i * 9 * (1 - ramp(f, 24, 44))}deg) scale(${(0.7 + 0.3 * ramp(f, 0, 40)) * (1 + through * 14)})`,
            filter: through > 0.02 ? `blur(${through * 16}px)` : undefined,
          }}
        >
          <Bird fold={1} width={580} />
        </div>
      ))}
    </AbsoluteFill>
  );
};

const shots: { word: string; clip?: string; from?: number; crop?: string; notes?: true }[] = [
  { word: 'TEXT IT', crop: 'art/evening.webp' },
  { word: 'SLIDE IT', clip: 'send', from: 2.6 },
  { word: 'SWAP IT', notes: true },
  { word: 'SCAN IT', clip: 'merchant', from: 2 },
  { word: 'PASS IT', clip: 'near-a', from: 12.6 },
  { word: 'CASH IT OUT', clip: 'tour', from: 4.6 },
];
const Shot: React.FC<(typeof shots)[number] & { i: number }> = ({
  word,
  clip,
  from = 0,
  crop,
  notes: cards,
  i,
}) => {
  const f = useTick();
  const dir = i % 2 ? 1 : -1;
  const come = ramp(f, 0, 10, 1, 0);
  const leave = ramp(f, 34, 40, 0, 1, Easing.in(Easing.cubic));
  const wide = clip === 'tour';
  return (
    <AbsoluteFill
      style={{
        background: C.night,
        overflow: 'hidden',
        translate: `${dir * (come - leave) * 1500}px 0`,
        filter: come + leave > 0.03 ? `blur(${(come + leave) * 26}px)` : undefined,
      }}
    >
      <AbsoluteFill style={{ scale: String(1.06 + f * 0.0025), rotate: `${dir * -1.2}deg` }}>
        {crop && (
          <Img
            src={staticFile(crop)}
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
          />
        )}
        {clip &&
          (wide ? (
            <Clip name={clip} from={from} />
          ) : (
            <div
              style={{
                position: 'absolute',
                left: 0,
                width: 1920,
                top: clip === 'near-a' ? -620 : clip === 'send' ? -2380 : -1050,
                height: clip.startsWith('near') ? 1920 * (844 / 390) : 1920 * (820 / 430),
              }}
            >
              <Clip name={clip} from={from} />
            </div>
          ))}
        {cards &&
          notes.slice(0, 12).map((n, k) => (
            <div
              key={k}
              style={{
                position: 'absolute',
                left: (k % 4) * 500 - 40 - f * 5 * (Math.floor(k / 4) % 2 ? -1 : 1),
                top: Math.floor(k / 4) * 340 + 40,
              }}
            >
              <Note n={n} w={470} />
            </div>
          ))}
      </AbsoluteFill>
      <AbsoluteFill style={{ background: 'rgba(5,3,13,.5)' }} />
      <svg viewBox="0 0 1920 1080" style={{ position: 'absolute', inset: 0 }}>
        <text
          x={960}
          y={820}
          textAnchor="middle"
          fontFamily="Manrope"
          fontWeight={800}
          fontSize={430}
          textLength={1780}
          lengthAdjust="spacingAndGlyphs"
          transform={`translate(0 -604) scale(1 1.72)`}
          fill={i % 2 ? '#fff' : C.iris}
          style={{ mixBlendMode: 'screen' }}
        >
          {word}
        </text>
      </svg>
    </AbsoluteFill>
  );
};

export const Rush = () => (
  <AbsoluteFill style={{ background: C.night }}>
    {shots.map((s, i) => (
      <Sequence key={i} from={i * 60} durationInFrames={60} premountFor={60}>
        <Shot {...s} i={i} />
      </Sequence>
    ))}
  </AbsoluteFill>
);
