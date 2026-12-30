import { expect, test } from 'bun:test';
import { HOME, RADIUS } from '../lava/shape';
import {
  COMING,
  gathered,
  type Goal,
  neckAt,
  partOf,
  seatAt,
  setTable,
  settle,
  spentOn,
  stepTable,
  type Table,
  tailOf,
  TIP,
} from './table';

const names = ['maya', 'leo', 'diego', 'eva'];
const star = (count: number): Goal => ({
  middle: { x: 0, y: HOME, r: spentOn(count) },
  seats: Object.fromEntries(
    names.slice(0, count).map((id, i) => [id, { ...seatAt(i, count), r: TIP, half: 0, tied: true }])
  ),
});
const list: Goal = {
  middle: { x: 0, y: HOME, r: 0 },
  seats: Object.fromEntries(
    names.map((id, i) => [id, { x: -140, y: 520 + i * 60, r: 20, half: 0, tied: false }])
  ),
};
function run(table: Table, goal: Goal, seconds: number, fps = 60) {
  for (let i = 0; i < seconds * fps; i++) table = stepTable(table, goal, 1 / fps);
  return table;
}

test('everyone at the table fits on the glass without touching', () => {
  for (let count = 1; count <= 19; count++) {
    const seats = Array.from({ length: count }, (_, i) => seatAt(i, count));
    for (const [i, a] of seats.entries()) {
      expect(Math.abs(a.x) + TIP).toBeLessThan(190);
      expect(a.y - TIP).toBeGreaterThan(110);
      for (const b of seats.slice(i + 1))
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(TIP * 1.9);
    }
  }
  expect(seatAt(0, 1).y).toBeLessThan(HOME);
});

test('an arm shoots out past the seat, rings and settles on it', () => {
  let table = setTable();
  let farthest = 0;
  const seat = seatAt(0, 1);
  for (let i = 0; i < 90; i++) {
    table = stepTable(table, star(1), 1 / 60);
    farthest = Math.max(farthest, HOME - table.seats.maya!.y);
  }
  expect(farthest).toBeGreaterThan(HOME - seat.y + 8);
  expect(table.seats.maya!.far).toBeLessThan(1);
  expect(table.seats.maya!.tie).toBeGreaterThan(0.99);
});

test('the arm of someone coming closer becomes theirs when they sit down', () => {
  const near = { ...star(1), seats: { [COMING]: star(1).seats.maya! } };
  const coming = run(setTable(), near, 1);
  const seated = stepTable(coming, star(1), 1 / 60);
  expect(Object.keys(seated.seats)).toEqual(['maya']);
  expect(Math.abs(seated.seats.maya!.y - coming.seats[COMING]!.y)).toBeLessThan(2);
});

test('nobody has two arms while their phone is still felt for a moment', () => {
  const near = { ...star(1), seats: { [COMING]: star(1).seats.maya! } };
  const both = star(2);
  const felt = { ...both, seats: { maya: both.seats.maya!, [COMING]: both.seats.leo! } };
  let table = run(run(setTable(), near, 1), felt, 2 / 60);
  for (let i = 0; i < 30; i++) {
    expect(table.seats[COMING]?.r ?? 0).toBeLessThan(TIP * 0.4);
    table = stepTable(table, star(1), 1 / 60);
  }
});

test('the lava goes back into the drop when someone leaves', () => {
  const two = run(setTable(), star(2), 1);
  const one = run(two, star(1), 1.5);
  expect(Object.keys(one.seats)).toEqual(['maya']);
});

test('the drop tears into shares that land on every line', () => {
  const together = run(setTable(), star(4), 1);
  const middle = neckAt(0.5, together.middle, together.seats.eva!, 150);
  const torn = run(together, list, 0.35);
  const length = Math.hypot(torn.seats.eva!.x, torn.seats.eva!.y - HOME);
  expect(neckAt(0.5, torn.middle, torn.seats.eva!, length)).toBeLessThan(middle / 3);
  expect(tailOf(torn.seats.eva!)).toBeGreaterThan(20);
  const landed = run(torn, list, 1);
  for (const id of names) expect(landed.seats[id]!.far).toBeLessThan(2);
  expect(landed.middle.r).toBeLessThan(0.5);
});

test('the money that is back fills the drop as it arrives', () => {
  const shares = { maya: 1900, leo: 1296, diego: 486, eva: 1070 };
  const lines = settle({
    ...list,
    seats: Object.fromEntries(names.map((id) => [id, { ...list.seats[id]!, half: 140 }])),
  });
  const home: Goal = {
    middle: { x: 0, y: HOME, r: RADIUS },
    seats: Object.fromEntries(
      names.map((id) => [id, { x: 0, y: HOME, r: 30, half: 0, tied: false }])
    ),
  };
  expect(gathered(lines, shares)).toBe(0);
  const levels = [0.2, 0.5, 1.5].map((seconds) => gathered(run(lines, home, seconds), shares));
  expect(levels[0]!).toBeLessThan(levels[1]! + 1e-9);
  expect(levels[2]!).toBeGreaterThan(0.99);
});

test('a dot of the total leaves with the person on its side', () => {
  const dots = [
    { x: -60, y: 0 },
    { x: 60, y: 0 },
  ];
  const seats = [
    { x: 120, y: HOME },
    { x: -120, y: HOME },
  ];
  expect(partOf(dots, seats)).toEqual([1, 0]);
});

test('a phone at 30 frames a second sees the same table', () => {
  const fast = run(setTable(), star(3), 0.5, 120);
  const slow = run(setTable(), star(3), 0.5, 30);
  for (const id of names.slice(0, 3))
    expect(
      Math.hypot(fast.seats[id]!.x - slow.seats[id]!.x, fast.seats[id]!.y - slow.seats[id]!.y)
    ).toBeLessThan(3);
});
