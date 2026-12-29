import { expect, test } from 'bun:test';
import { advance, scenes, type Scene } from './transfer-demo';

test('the unattended demo reaches review and starts over without confirming', () => {
  let scene: Scene = 'draft';
  const shown = new Set<Scene>();
  while (!shown.has(scene)) {
    shown.add(scene);
    scene = advance(scene, 'timer');
  }
  expect(scene).toBe('draft');
  expect(shown.has('review')).toBe(true);
  expect(shown.has('receipt')).toBe(false);
});

test('only a click on review can show the sample receipt', () => {
  for (const scene of Object.keys(scenes) as Scene[]) {
    expect(advance(scene, 'press') === 'receipt').toBe(scene === 'review');
  }
  expect(advance('receipt', 'press')).toBe('draft');
});

test('visitors can step through the conversation with motion turned off', () => {
  let scene: Scene = 'draft';
  for (const next of ['question', 'review', 'receipt', 'draft'] as const) {
    scene = advance(scene, 'manual');
    expect(scene).toBe(next);
  }
});
