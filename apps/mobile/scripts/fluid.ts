/**
 * Position-based lava. The launch film and the app share this solver, but a phone's JavaScript engine
 * is too slow to run it live, so `bake.ts` runs it once and the app replays the result.
 */
export type Point = { x: number; y: number };
export type Box = { left: number; right: number; top: number; bottom: number };
/** What one drop feels. Its walls move with it, so nothing flows back once it has arrived. */
export type Pull = Point & { walls: Box };

const REACH = 20;
export const SPACING = 8;
export const TICK = 1 / 120;
/** Magma, not water. Neighbours share most of their speed, so the body stretches and never splashes. */
const THICK = 0.34;
const STICK = 520;
/** Heavy drag against a strong pull. It reaches full speed at once and stops without a bounce. */
const DRAG = 10;
const NEIGHBOURS = 48;
const W0 = 4 / (Math.PI * REACH ** 8);
const G0 = 30 / (Math.PI * REACH ** 5);
const REST = (() => {
  let sum = 0;
  for (let i = -4; i <= 4; i++)
    for (let j = -4; j <= 4; j++) {
      const r2 = ((i + (j & 1) / 2) * SPACING) ** 2 + (j * SPACING * 0.866) ** 2;
      if (r2 < REACH * REACH) sum += W0 * (REACH * REACH - r2) ** 3;
    }
  return sum;
})();

export class Fluid {
  readonly n: number;
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly alive: Uint8Array;
  private readonly vx: Float32Array;
  private readonly vy: Float32Array;
  private readonly px: Float32Array;
  private readonly py: Float32Array;
  private readonly push: Float32Array;
  private readonly near: Int32Array;
  private readonly count: Int32Array;
  private readonly walls: Box[] = [];

  constructor(spots: readonly Point[]) {
    const n = (this.n = spots.length);
    this.x = Float32Array.from(spots, (p) => p.x);
    this.y = Float32Array.from(spots, (p) => p.y);
    this.vx = new Float32Array(n);
    this.vy = new Float32Array(n);
    this.px = new Float32Array(n);
    this.py = new Float32Array(n);
    this.push = new Float32Array(n);
    this.alive = new Uint8Array(n).fill(1);
    this.near = new Int32Array(n * NEIGHBOURS);
    this.count = new Int32Array(n);
  }

  tick(pullOn: (drop: number) => Pull) {
    const { x, y, vx, vy, px, py, alive, near, count, n } = this;
    const dt = TICK;
    this.findNeighbours();
    for (let i = 0; i < n; i++) {
      if (!alive[i]) continue;
      const pull = pullOn(i);
      this.walls[i] = pull.walls;
      let ax = pull.x;
      let ay = pull.y;
      for (let k = 0; k < count[i]!; k++) {
        const j = near[i * NEIGHBOURS + k]!;
        const ex = x[j]! - x[i]!;
        const ey = y[j]! - y[i]!;
        const e = Math.hypot(ex, ey) || 1;
        if (e > SPACING) {
          const c = ((e - SPACING) / REACH) * STICK;
          ax += (ex / e) * c;
          ay += (ey / e) * c;
        }
      }
      const drag = Math.exp(-DRAG * dt);
      vx[i] = (vx[i]! + ax * dt) * drag;
      vy[i] = (vy[i]! + ay * dt) * drag;
      px[i] = x[i]! + vx[i]! * dt;
      py[i] = y[i]! + vy[i]! * dt;
    }
    for (let round = 0; round < 3; round++) this.keepVolume();
    for (let i = 0; i < n; i++) {
      if (!alive[i]) continue;
      vx[i] = (px[i]! - x[i]!) / dt;
      vy[i] = (py[i]! - y[i]!) / dt;
      x[i] = px[i]!;
      y[i] = py[i]!;
    }
    for (let i = 0; i < n; i++) {
      if (!alive[i] || !count[i]) continue;
      let mx = 0;
      let my = 0;
      for (let k = 0; k < count[i]!; k++) {
        const j = near[i * NEIGHBOURS + k]!;
        mx += vx[j]! - vx[i]!;
        my += vy[j]! - vy[i]!;
      }
      vx[i] = vx[i]! + (mx / count[i]!) * THICK;
      vy[i] = vy[i]! + (my / count[i]!) * THICK;
    }
  }

  private keepVolume() {
    const { px, py, alive, push, near, count, n } = this;
    for (let i = 0; i < n; i++) {
      if (!alive[i]) continue;
      let rho = W0 * REACH ** 6;
      let gx = 0;
      let gy = 0;
      let sum = 0;
      for (let k = 0; k < count[i]!; k++) {
        const j = near[i * NEIGHBOURS + k]!;
        const ex = px[i]! - px[j]!;
        const ey = py[i]! - py[j]!;
        const r = Math.hypot(ex, ey);
        if (r >= REACH || r < 1e-4) continue;
        rho += W0 * (REACH * REACH - r * r) ** 3;
        const g = (-G0 * (REACH - r) ** 2) / REST / r;
        gx += ex * g;
        gy += ey * g;
        sum += (g * r) ** 2;
      }
      const over = rho / REST - 1;
      push[i] = over > 0 ? -over / (sum + gx * gx + gy * gy + 0.0006) : 0;
    }
    for (let i = 0; i < n; i++) {
      if (!alive[i]) continue;
      let mx = 0;
      let my = 0;
      for (let k = 0; k < count[i]!; k++) {
        const j = near[i * NEIGHBOURS + k]!;
        const ex = px[i]! - px[j]!;
        const ey = py[i]! - py[j]!;
        const r = Math.hypot(ex, ey);
        if (r >= REACH || r < 1e-4) continue;
        const g = ((push[i]! + push[j]!) * (-G0 * (REACH - r) ** 2)) / REST / r;
        mx += ex * g;
        my += ey * g;
      }
      const far = Math.hypot(mx, my);
      const cap = far > 3 ? 3 / far : 1;
      const box = this.walls[i]!;
      px[i] = Math.max(box.left, Math.min(box.right, px[i]! + mx * cap));
      py[i] = Math.max(box.top, Math.min(box.bottom, py[i]! + my * cap));
    }
  }

  private findNeighbours() {
    const { x, y, alive, near, count, n } = this;
    const cells = new Map<number, number[]>();
    const key = (cx: number, cy: number) => (cx + 500) * 1000 + cy + 500;
    for (let i = 0; i < n; i++) {
      count[i] = 0;
      if (!alive[i]) continue;
      const k = key(Math.floor(x[i]! / REACH), Math.floor(y[i]! / REACH));
      const cell = cells.get(k);
      if (cell) cell.push(i);
      else cells.set(k, [i]);
    }
    for (let i = 0; i < n; i++) {
      if (!alive[i]) continue;
      const cx = Math.floor(x[i]! / REACH);
      const cy = Math.floor(y[i]! / REACH);
      for (let a = -1; a <= 1; a++)
        for (let b = -1; b <= 1; b++)
          for (const j of cells.get(key(cx + a, cy + b)) ?? [])
            if (
              j !== i &&
              count[i]! < NEIGHBOURS &&
              (x[i]! - x[j]!) ** 2 + (y[i]! - y[j]!) ** 2 < REACH * REACH
            )
              near[i * NEIGHBOURS + count[i]!++] = j;
    }
  }
}
