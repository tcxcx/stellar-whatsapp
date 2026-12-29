import { expect, test } from 'bun:test';
import { createTrace } from './trace';

test('a trace keeps sensor values and drops everything else', () => {
  const trace = createTrace();
  trace.magnet(5_000, { pull: 0.5, strength: 80, beacon: 'secret-beacon', name: 'Maya' });
  trace.bluetooth(5_100, -50, -52);
  const saved = JSON.parse(trace.json({}));
  expect(saved.samples).toMatchObject([
    { t: 0, kind: 'magnet', pull: 0.5, strength: 80 },
    { t: 100, kind: 'bluetooth', raw: -50, smooth: -52 },
  ]);
  expect(trace.json({})).not.toMatch(/secret-beacon|Maya|5000/);
});
