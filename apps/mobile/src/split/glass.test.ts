import { expect, test } from 'bun:test';
import { HOME, RADIUS } from '../lava/shape';
import { isClear, isCovered } from './front';
import { type Act, clearFor, FULL, type Glass, type Now, stepGlass, stillGlass } from './glass';
import { type Line, setTable } from './table';

const edges = { half: 194, bottom: 844 };
const lines: Record<string, Line> = {
  maya: { left: -170, width: 340, y: 560, height: 60 },
  leo: { left: -170, width: 340, y: 632, height: 60 },
};
const ids = Object.keys(lines);
const now = (over: Partial<Now> = {}): Now => ({ lines, coming: 0, clock: 0, ...over });
const start: Glass = { front: null, table: setTable() };

/** Runs one act and hands back every frame of it. */
function play(from: Glass, act: Act, seconds: number, at: (t: number) => Now = () => now()) {
  const frames = [from];
  for (let i = 1; i <= seconds * 60; i++)
    frames.push(stepGlass(frames.at(-1)!, act, at(i / 60), edges, 1 / 60));
  return frames;
}
const last = (frames: Glass[]) => frames.at(-1)!;

test('a bill goes from the drop to the camera, over the photo, and back into one drop', () => {
  const camera = last(play(start, { at: 'camera' }, 2));
  expect(isClear(camera.front!)).toBe(true);
  const covered = last(play(camera, { at: 'cover' }, 3));
  expect(isCovered(covered.front!)).toBe(true);
  const { front, table } = last(play(covered, { at: 'drop', small: false }, 3));
  expect(front).toBeNull();
  expect(table.middle.r).toBeCloseTo(RADIUS, 0);
});

test('words never show under the lava that covered the photo, nor under the drop on its way', () => {
  const covered = last(play(last(play(start, { at: 'camera' }, 2)), { at: 'cover' }, 3));
  const act: Act = { at: 'drop', small: true };
  const frames = play(covered, act, 3);
  for (const frame of frames.slice(1)) {
    const { middle } = frame.table;
    if (clearFor(frame, act) > 0.5) {
      expect(frame.front).toBeNull();
      expect(middle.y + middle.r).toBeLessThan(240);
    }
  }
  const shown = frames.findIndex((frame, i) => i > 0 && clearFor(frame, act) === 1);
  expect(shown).toBeGreaterThan(0);
  expect(shown).toBeLessThan(1.6 * 60);
});

test('leaving a check of the lines gives the camera back without a cut', () => {
  const small = last(play(start, { at: 'drop', small: true }, 2));
  expect(small.table.middle.r).toBeLessThan(RADIUS * 0.7);
  const frames = play(small, { at: 'camera' }, 2.4);
  const opening = frames.findIndex(({ front }) => front !== null);
  const { middle } = frames[opening - 1]!.table;
  expect(middle.r).toBeGreaterThan(RADIUS * 0.94);
  expect(Math.abs(middle.y - HOME)).toBeLessThan(4);
  expect(isCovered(frames[opening]!.front!)).toBe(true);
  expect(opening).toBeLessThan(45);
  expect(isClear(last(frames).front!)).toBe(true);
});

test('the star waits for the whole list, and someone who joins later starts on their own line', () => {
  const star = last(play(start, { at: 'star', ids }, 2));
  const half = { maya: lines.maya! };
  const act: Act = { at: 'list', ids, paid: {} };
  const waiting = last(play(star, act, 1, () => now({ lines: half })));
  expect(waiting.table.middle.r).toBeGreaterThan(RADIUS / 2);
  const listed = last(play(waiting, act, 2));
  expect(listed.table.middle.r).toBeLessThan(1);
  for (const id of ids) expect(listed.table.seats[id]!.y).toBeCloseTo(lines[id]!.y, 0);

  const more: Act = { at: 'list', ids: [...ids, 'eva'], paid: {} };
  const early = last(play(listed, more, 0.2));
  expect(early.table.seats.maya!.y).toBeCloseTo(lines.maya!.y, 0);
  expect(early.table.seats.eva).toBeUndefined();
  const eva: Line = { ...lines.leo!, y: 704 };
  const joined = play(early, more, 1, () => now({ lines: { ...lines, eva } }));
  for (const { table } of joined.slice(1)) expect(table.seats.eva!.y).toBeCloseTo(eva.y, 0);
});

test('only a share that was let go fills its line', () => {
  const act: Act = { at: 'list', ids, paid: { maya: 1000 } };
  const clock = (t: number) => now({ clock: t * 1000 });
  const listed = last(play(start, { at: 'list', ids, paid: {} }, 2));
  const frames = play(listed, act, 1 + FULL + 1, clock);
  const wide = (glass: Glass, id: string) => glass.table.seats[id]!.half;
  expect(wide(frames[Math.floor((1 + FULL) * 60) - 2]!, 'maya')).toBe(0);
  expect(wide(last(frames), 'maya')).toBeCloseTo((340 - 60) / 2, 0);
  expect(wide(last(frames), 'leo')).toBe(0);
});

test('with less motion everything is in its place at once', () => {
  const act: Act = { at: 'list', ids, paid: { maya: 0 } };
  const { front, table } = stillGlass(start, act, now({ clock: 60_000 }), edges);
  expect(front).toBeNull();
  expect(table.seats.maya!.half).toBe((340 - 60) / 2);
  expect(table.seats.leo!.y).toBe(lines.leo!.y);
  expect(isClear(stillGlass(start, { at: 'camera' }, now(), edges).front!)).toBe(true);
  const shares = { maya: 1900, leo: 1296 };
  const square = stillGlass(
    { front, table },
    { at: 'square', shares, from: 0 },
    now({ clock: 9_000 }),
    edges
  );
  expect(square.table.middle).toMatchObject({ y: HOME });
  expect(square.table.middle.r).toBeCloseTo(RADIUS, 0);
});
