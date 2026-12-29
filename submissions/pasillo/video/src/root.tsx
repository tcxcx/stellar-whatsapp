import { Composition } from 'remotion';
import { Launch, TOTAL } from './launch';

export const Root = () => (
  <Composition
    id="Launch"
    component={Launch}
    defaultProps={{ music: true }}
    width={1920}
    height={1080}
    fps={60}
    durationInFrames={TOTAL}
  />
);
