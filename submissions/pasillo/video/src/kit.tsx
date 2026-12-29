import React from 'react';
import { Video } from '@remotion/media';
import {
  AbsoluteFill,
  continueRender,
  delayRender,
  Easing,
  interpolate,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';

/** Scenes are timed in ticks, 30 to a second. The film renders two frames per tick. */
export const TICKS = 30;
/** A scene played at pace 1.25 fits five bars of motion into four. Clips follow. */
export const Pace = React.createContext(1);
export const useTick = () => (useCurrentFrame() / 2) * React.useContext(Pace);
/** 120 BPM, four beats to a bar: one bar is two seconds. */
export const bar = (n: number) => n * 60;
export const beat = (n: number) => bar(n / 4);
export const out = Easing.bezier(0.16, 1, 0.3, 1);
export const inOut = Easing.bezier(0.77, 0, 0.18, 1);
export const ramp = (
  f: number,
  from: number,
  to: number,
  a = 0,
  b = 1,
  easing: (t: number) => number = out
) =>
  interpolate(f, [from, to], [a, b], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
    easing,
  });

export const C = {
  night: '#05030D',
  ink: '#0B071B',
  violet: '#7227FF',
  iris: '#B08AFF',
  lavender: '#E7DEFC',
  cloud: '#F4F1FA',
  muted: '#A49AB9',
};
export const DOTS = 'BitcountSingle';

if (typeof document !== 'undefined') {
  const wait = delayRender('fonts');
  Promise.all(
    [
      new FontFace('Manrope', `url(${staticFile('fonts/manrope.woff2')})`, { weight: '200 800' }),
      new FontFace(DOTS, `url(${staticFile('fonts/bitcountsingle.woff2')})`, { weight: '100 900' }),
    ].map((f) => f.load().then((l) => document.fonts.add(l)))
  ).then(() => continueRender(wait));
}

export const Night: React.FC<{ x?: number; y?: number; strength?: number }> = ({
  x = 50,
  y = 110,
  strength = 1,
}) => {
  const f = useTick();
  return (
    <AbsoluteFill style={{ background: C.night }}>
      <AbsoluteFill
        style={{
          opacity: strength,
          background: `radial-gradient(70% 75% at ${x + Math.sin(f / 50) * 4}% ${y}%, #4a16c4 0%, #210a5c 38%, transparent 75%)`,
        }}
      />
    </AbsoluteFill>
  );
};

/** Words rise one after another; \n breaks the line. `out` is the frame they leave. */
export const Say: React.FC<{
  children: string;
  at?: number;
  leave?: number;
  size?: number;
  color?: string;
  align?: 'left' | 'center';
  weight?: number;
  style?: React.CSSProperties;
  step?: number;
}> = ({
  children,
  at = 0,
  leave = 1e6,
  size = 104,
  color = C.cloud,
  align = 'left',
  weight = 700,
  style,
  step = 3,
}) => {
  const f = useTick();
  let i = 0;
  const gone = ramp(f, leave, leave + 9, 0, 1, Easing.in(Easing.cubic));
  return (
    <div
      style={{
        fontSize: size,
        fontWeight: weight,
        color,
        textAlign: align,
        lineHeight: 1.06,
        letterSpacing: '-0.045em',
        opacity: 1 - gone,
        translate: `0 ${-26 * gone}px`,
        ...style,
      }}
    >
      {children.split('\n').map((line, l) => (
        <div key={l}>
          {line.split(' ').map((w, k) => {
            const s = at + step * i++;
            return (
              <span
                key={k}
                style={{
                  display: 'inline-block',
                  whiteSpace: 'pre',
                  opacity: ramp(f, s, s + 10),
                  translate: `0 ${ramp(f, s, s + 20, size * 0.55, 0)}px`,
                  filter: `blur(${ramp(f, s, s + 12, 10, 0)}px)`,
                }}
              >
                {w + (k < line.split(' ').length - 1 ? ' ' : '')}
              </span>
            );
          })}
        </div>
      ))}
    </div>
  );
};

export const Phone: React.FC<{
  h: number;
  ratio?: number;
  children: React.ReactNode;
  style?: React.CSSProperties;
  glow?: number;
}> = ({ h, ratio = 390 / 844, children, style, glow = 0.55 }) => {
  const w = h * ratio;
  return (
    <div
      style={{
        position: 'relative',
        width: w,
        height: h,
        borderRadius: w * 0.135,
        overflow: 'hidden',
        background: C.night,
        boxShadow: `0 0 0 ${w * 0.016}px #17112b, 0 0 0 ${w * 0.021}px #5b4a86, 0 ${h * 0.05}px ${h * 0.16}px rgba(85,25,220,${glow})`,
        ...style,
      }}
    >
      {children}
    </div>
  );
};

export const Clip: React.FC<{
  name: string;
  from?: number;
  style?: React.CSSProperties;
  rate?: number;
}> = ({ name, from = 0, style, rate = 1 }) => {
  const { fps } = useVideoConfig();
  const pace = React.useContext(Pace);
  return (
    <Video
      src={staticFile(`4k/${name}.mp4`)}
      muted
      trimBefore={Math.round(from * fps)}
      playbackRate={rate * pace}
      objectFit="cover"
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', ...style }}
    />
  );
};

export const Finger: React.FC<{ size: number; progress: number; color?: string }> = ({
  size,
  progress,
  color = C.lavender,
}) => {
  const arcs = [
    'M22 58C18 30 34 14 52 14S86 28 84 54',
    'M32 72C26 44 34 25 52 25S76 40 74 62 72 78 70 84',
    'M42 82C36 60 38 36 52 36S66 48 64 66 62 82 58 90',
    'M52 48C54 62 52 78 48 92',
  ];
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 104 104"
      fill="none"
      stroke={color}
      strokeWidth={4.6}
      strokeLinecap="round"
    >
      {arcs.map((d, i) => (
        <React.Fragment key={i}>
          <path d={d} opacity={0.2} />
          <path
            d={d}
            pathLength={1}
            strokeDasharray="1 1"
            strokeDashoffset={1 - Math.min(1, Math.max(0, progress * 1.5 - i * 0.16))}
            opacity={progress > i * 0.107 ? 1 : 0}
          />
        </React.Fragment>
      ))}
    </svg>
  );
};

/** Dust, vignette and film grain that sit over the cinematic scenes. */
export const Air: React.FC<{ dust?: number; seed?: number }> = ({ dust = 46, seed = 1 }) => {
  const f = useTick();
  const r = (n: number) => {
    const v = Math.sin((n + seed) * 127.1) * 43758.5453;
    return v - Math.floor(v);
  };
  return (
    <AbsoluteFill style={{ pointerEvents: 'none' }}>
      {Array.from({ length: dust }, (_, i) => {
        const z = 0.3 + r(i * 3) * 1.4;
        const x = ((r(i) * 2100 + f * z * 0.9) % 2100) - 90;
        const y = ((r(i + 50) * 1200 - f * z * 0.45 + 2400) % 1200) - 60;
        return (
          <i
            key={i}
            style={{
              position: 'absolute',
              left: x,
              top: y,
              width: 3 + z * 5,
              height: 3 + z * 5,
              borderRadius: 9,
              background: C.lavender,
              opacity: (0.08 + 0.3 * r(i + 9)) * (0.6 + 0.4 * Math.sin(f / 14 + i)),
              filter: `blur(${z > 1.1 ? 5 : 1}px)`,
            }}
          />
        );
      })}
      <AbsoluteFill
        style={{
          background: 'radial-gradient(75% 80% at 50% 50%,transparent 45%,rgba(2,1,8,.72))',
        }}
      />
      <AbsoluteFill
        style={{
          backgroundImage: `url(${staticFile('art/grain.png')})`,
          backgroundPosition: `${Math.floor(r(Math.floor(f)) * 512)}px ${Math.floor(r(Math.floor(f) + 7) * 512)}px`,
          opacity: 0.07,
          mixBlendMode: 'overlay',
        }}
      />
    </AbsoluteFill>
  );
};

/** Widescreen bars: `open` 0 is full frame, 1 is 2.39:1. */
export const Bars: React.FC<{ open: number }> = ({ open }) => (
  <>
    <div
      style={{ position: 'absolute', inset: '0 0 auto', height: 138 * open, background: '#000' }}
    />
    <div
      style={{ position: 'absolute', inset: 'auto 0 0', height: 138 * open, background: '#000' }}
    />
  </>
);
