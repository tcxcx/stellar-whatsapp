/** Two phones, top edge to top edge, drawn by the app's own lava. Served by `scripts/preview.ts`. */
import { layoutDots } from '../../src/dots';
import { makeBench } from '../../src/lava/liquid';
import { CROSS, ridersOf } from '../../src/lava/pour';
import { type Reach, restFor, type Role, stepReach } from '../../src/lava/reach';
import type { Frame } from '../../src/lava/scene';
import { HOME, type Point } from '../../src/lava/shape';
import { drawStage, makePaints } from '../../src/lava/stage';
import { screen } from './skia';

const WIDTH = 390;
const HEIGHT = 844;
const LET_GO = 8;
const LENGTH = 12.5;
/** Seconds, then where the other phone draws from. The length is how near it feels. */
const APPROACH: readonly (readonly [number, number, number])[] = [
  [0, 0, 0],
  [1.2, 0.18, -0.3],
  [2.2, -0.28, -0.55],
  [3, -0.22, -0.72],
  [3.8, -0.2, -0.24],
  [5, 0.05, -0.8],
  [5.6, 0, -1],
];
function pullAt(t: number): Point {
  const next = APPROACH.findIndex(([at]) => at > t);
  if (next === -1) return { x: 0, y: -1 };
  const [a, ax, ay] = APPROACH[Math.max(0, next - 1)]!;
  const [b, bx, by] = APPROACH[next]!;
  const u = (t - a) / (b - a);
  const s = u * u * (3 - 2 * u);
  return { x: ax + (bx - ax) * s, y: ay + (by - ay) * s };
}

const text = layoutDots('$25.00', 132);
const riders = ridersOf(CROSS, text.dots, HOME);
const paints = makePaints(HEIGHT);
const benches = { sender: makeBench()!, receiver: makeBench()! };

/** Every moment is replayed from the start, so any frame can be drawn on its own. */
const history: Record<Role, Reach[]> = { sender: [], receiver: [] };
for (const role of ['sender', 'receiver'] as const) {
  let reach = restFor(role);
  for (let i = 0; i <= LENGTH * 60; i++) {
    const { x, y } = pullAt(i / 60);
    const goal = { x: role === 'sender' ? x : -x, y };
    reach = stepReach(reach, goal, role, null, { x: 0, y: 0 }, 1 / 60);
    history[role].push(reach);
  }
}

function draw(seconds: number) {
  const canvas = screen.getCanvas();
  const density = devicePixelRatio;
  const start = performance.now();
  for (const role of ['receiver', 'sender'] as const) {
    const frame: Frame = {
      role,
      time: seconds,
      reach: history[role][Math.min(history[role].length - 1, Math.round(seconds * 60))]!,
      since: seconds - LET_GO,
      calm: false,
    };
    canvas.save();
    canvas.scale(density, density);
    canvas.translate(0, HEIGHT);
    if (role === 'receiver') {
      canvas.translate(WIDTH, 0);
      canvas.rotate(180, 0, 0);
    }
    canvas.clipRect({ x: 0, y: 0, width: WIDTH, height: HEIGHT }, 1, true);
    drawStage(canvas, benches[role], paints, {
      width: WIDTH,
      height: HEIGHT,
      density,
      frame,
      landing: role === 'receiver',
      text: role === 'sender' || seconds >= LET_GO ? text : null,
      riders,
    });
    canvas.restore();
  }
  screen.flush();
  return performance.now() - start;
}

const still = new URLSearchParams(location.search).get('at');
if (still) draw(Number(still));
else {
  const began = performance.now();
  const loop = () => {
    draw(((performance.now() - began) / 1000) % LENGTH);
    requestAnimationFrame(loop);
  };
  loop();
}
Object.assign(globalThis, { draw });
