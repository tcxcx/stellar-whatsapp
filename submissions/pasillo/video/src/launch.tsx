import React from 'react';
import { Audio } from '@remotion/media';
import { AbsoluteFill, Sequence, staticFile } from 'remotion';
import { End } from './end';
import { bar, C, Pace } from './kit';
import { Balances, Chat, Orbit, Pairs, Site } from './mid';
import { Climax, FloodOpen, Match, NearTitle, Sense } from './near';
import { Problem, ProblemTunnel } from './open';
import { Approve, Hook, Trust } from './pay';
import { Rush, Spin } from './reel';

/** [bars on screen, bars the scene was drawn for, scene]. The order here is the film. */
const cut: [number, number, React.ReactNode][] = [
  [5, 6, <Problem />],
  [2, 2, <ProblemTunnel />],
  [2, 2, <Hook />],
  [6, 8, <Site clip="journey" />],
  [8, 10, <Chat />],
  [3, 4, <Approve />],
  [5, 6, <Trust />],
  [3, 4, <Orbit />],
  [3, 4, <Balances />],
  [2, 3, <Pairs />],
  [2, 2, <NearTitle />],
  [6, 6, <Sense />],
  [1, 1, <Match />],
  [7, 7, <Climax />],
  [1, 1, <Spin />],
  [3, 4, <Rush />],
  [6, 6, <End />],
];
const starts = cut.map((_, i) => cut.slice(0, i).reduce((n, [b]) => n + b, 0));
const flood = starts[14]!;
/** Frames at 60 per second; a bar is 120. */
const at = (bars: number) => bar(bars) * 2;
export const TOTAL = at(cut.reduce((n, [b]) => n + b, 0));

export const Launch: React.FC<{ music?: boolean }> = ({ music = true }) => (
  <AbsoluteFill style={{ background: C.night, fontFamily: 'Manrope' }}>
    {cut.map(([bars, drawn, scene], i) => (
      <Sequence key={i} from={at(starts[i]!)} durationInFrames={at(bars)} premountFor={60}>
        <Pace.Provider value={drawn / bars}>{scene}</Pace.Provider>
      </Sequence>
    ))}
    <Sequence from={at(flood)} durationInFrames={110}>
      <FloodOpen />
    </Sequence>
    {music && <Audio src={staticFile('score.wav')} />}
  </AbsoluteFill>
);
