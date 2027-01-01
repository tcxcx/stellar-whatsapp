import { expect, test } from 'bun:test';
import { layout, pageGeometry, flat } from './window';

const edges = { top: 0, left: 0, right: 0, bottom: 0 };

test('the outer display reserves exactly one side for a vertical bar', () => {
  for (const left of [0, 84]) {
    const insets = { ...edges, left, right: 84 - left };
    const page = layout({ width: 466, height: 678 }, insets, flat);
    expect(page.scene.left).toBe(left);
    expect(page.scene.width).toBe(382);
    expect(page.controls.left).toBe(left);
    expect(page.controls.width).toBe(382);
    expect(page.sideBySide).toBe(false);
  }
});

test('a partially open book keeps the amount and controls on opposite sides of the fold', () => {
  const insets = { ...edges, top: 24, right: 84, bottom: 34 };
  const division = { x: 455.5, y: 0, width: 40, height: 669 };
  const page = layout({ width: 951, height: 669 }, insets, division);
  expect(page.scene.left + page.scene.width).toBeLessThanOrEqual(455.5);
  expect(page.controls.left).toBeGreaterThanOrEqual(495.5);
  expect(page.controls.left + page.controls.width).toBeLessThanOrEqual(867);
  expect(page.controls.width).toBeGreaterThan(320);
  expect(page.sideBySide).toBe(true);
});

test('when the fold runs across the screen, controls go below it', () => {
  const page = layout(
    { width: 669, height: 951 },
    { ...edges, top: 82, bottom: 83 },
    { x: 0, y: 455.5, width: 669, height: 40 }
  );
  expect(page.sideBySide).toBe(false);
  expect(page.panelTop).toBeGreaterThanOrEqual(495.5);
  expect(page.panelTop).toBeLessThan(520);
});

test('a wide tablet has a reading width for the form and room for the amount', () => {
  const page = layout({ width: 1376, height: 1032 }, edges, flat);
  expect(page.sideBySide).toBe(true);
  expect(page.controls.width).toBeLessThanOrEqual(560);
  expect(page.scene.left + page.scene.width).toBeLessThanOrEqual(page.controls.left);
});

test('the page receives updated insets and the fold clears on re-opening', () => {
  const active = pageGeometry({ ...edges, right: 84 }, { x: 455.5, y: 0, width: 40, height: 669 });
  const open = pageGeometry({ ...edges, top: 82 }, flat);
  expect(active.lengths['--safe-right']).toBe('84px');
  expect(active.lengths['--fold-x']).toBe('455.5px');
  expect(active.division).toBe('vertical');
  expect(open.division).toBe('');
  expect(open.lengths['--safe-right']).toBe('0px');
  expect(open.lengths['--safe-top']).toBe('82px');
  expect(open.lengths['--fold-width']).toBe('0px');
});
