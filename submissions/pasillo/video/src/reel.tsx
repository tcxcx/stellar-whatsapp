import { AbsoluteFill, Easing } from 'remotion';
import { Bird } from './bird';
import { Bead, DARK } from './end';
import { Night, ramp, useTick } from './kit';

/** Logo turns in space, then gathers into the drop that opens the ending. */
export const Spin = () => {
  const f = useTick();
  const turn = ramp(f, 0, 44, -430, 0, Easing.bezier(0.1, 0.7, 0.2, 1));
  const gather = ramp(f, 36, 58, 0, 1, Easing.bezier(0.6, 0, 0.3, 1));
  return (
    <AbsoluteFill style={{ perspective: 1400, background: DARK }}>
      <AbsoluteFill style={{ opacity: 1 - ramp(f, 38, 60) }}>
        <Night y={50} />
      </AbsoluteFill>
      {[5, 4, 3, 2, 1, 0].map((i) => (
        <div
          key={i}
          style={{
            position: 'absolute',
            left: 960 - 290,
            top: 300,
            opacity: (i ? 0.16 : 1) * ramp(f, 0, 8) * (1 - ramp(f, 50, 58)),
            transform: `rotateY(${turn - i * 9 * (1 - ramp(f, 24, 44))}deg) scale(${(0.7 + 0.3 * ramp(f, 0, 40)) * (1 - gather * 0.97)})`,
            filter: gather > 0.3 ? `brightness(${1 + gather * 0.9})` : undefined,
          }}
        >
          <Bird fold={1} width={580} />
        </div>
      ))}
      <Bead y={540} glow={ramp(f, 46, 57)} />
    </AbsoluteFill>
  );
};
