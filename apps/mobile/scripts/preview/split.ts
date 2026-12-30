/** A bill from the photo to the last payment, drawn by the app's own lava. Open `/?scene=split`. */
import { Skia } from '@shopify/react-native-skia';
import { layoutDots, money } from '../../src/dots';
import { makeBench } from '../../src/lava/bench';
import { makePaints } from '../../src/lava/stage';
import { drawTable, POURED, unitFor } from '../../src/split/draw';
import { type Front, frontFor, isDrop, stepFront } from '../../src/split/front';
import {
  gathered,
  goalFor,
  type Line,
  partOf,
  type Pose,
  seatAt,
  setTable,
  stepTable,
  type Table,
} from '../../src/split/table';
import { screen } from './skia';

const WIDTH = 402;
const HEIGHT = 874;
export const LENGTH = 17;
/** Seconds. */
const AT = {
  shoot: 0.8,
  read: 2.4,
  sit: [5.4, 5.85, 6.3, 6.75],
  list: 8.6,
  pay: [10, 10.5, 11.1, 11.4],
  end: 14.6,
};
const people = [
  { id: 'maya', name: 'Maya', cents: 1900 },
  { id: 'leo', name: 'Leo', cents: 1296 },
  { id: 'diego', name: 'Diego', cents: 486 },
  { id: 'eva', name: 'Eva', cents: 1070 },
];
const shares = Object.fromEntries(people.map(({ id, cents }) => [id, cents]));
const owed = people.reduce((sum, { cents }) => sum + cents, 0);
const unit = unitFor(WIDTH, HEIGHT);
const lineOf = (i: number): Line => ({
  left: -(WIDTH / 2 - 20) / unit,
  width: (WIDTH - 40) / unit,
  y: (500 + i * 72) / unit,
  height: 62 / unit,
});

/** A receipt nobody has to own, printed on the spot. */
async function printed() {
  const page = new OffscreenCanvas(900, 1500);
  const c = page.getContext('2d')!;
  c.fillStyle = '#4a3a30';
  c.fillRect(0, 0, 900, 1500);
  c.fillStyle = '#f6f3ec';
  c.fillRect(130, 90, 640, 1290);
  c.fillStyle = '#1d1a18';
  c.textAlign = 'center';
  c.font = '700 58px Courier';
  c.fillText('MANGO & MINT', 450, 220);
  c.font = '30px Courier';
  c.fillText('Table 12   Friday 9:41 PM', 450, 280);
  const rows = [
    ['1 Grilled salmon', '21.00'],
    ['1 Seafood pasta', '19.00'],
    ['1 Mango salad', '10.70'],
    ['3 Mint lemonade', '13.50'],
    ['', ''],
    ['Subtotal', '64.20'],
    ['Tax', '6.00'],
  ];
  c.font = '34px Courier';
  rows.forEach(([name, price], i) => {
    c.textAlign = 'left';
    c.fillText(name!, 180, 420 + i * 78);
    c.textAlign = 'right';
    c.fillText(price!, 720, 420 + i * 78);
  });
  c.font = '700 54px Courier';
  c.textAlign = 'left';
  c.fillText('TOTAL', 180, 1080);
  c.textAlign = 'right';
  c.fillText('$70.20', 720, 1080);
  const png = new Uint8Array(await (await page.convertToBlob()).arrayBuffer());
  return Skia.Image.MakeImageFromEncoded(Skia.Data.fromBytes(png))!;
}
const photo = await printed();
const cover = Math.max(WIDTH / photo.width(), HEIGHT / photo.height());
const box = {
  x: (WIDTH - photo.width() * cover) / 2,
  y: (HEIGHT - photo.height() * cover) / 2,
  width: photo.width() * cover,
  height: photo.height() * cover,
};

const ids = people.map(({ id }) => id);
const lines = Object.fromEntries(ids.map((id, i) => [id, lineOf(i)]));
function poseAt(t: number): Pose {
  if (t > AT.end) return { at: 'square', lines, shares, since: t - AT.end };
  if (t > AT.list)
    return { at: 'list', ids, lines, full: ids.filter((_, i) => t > AT.pay[i]! + 2) };
  const next = AT.sit.findIndex((sat) => t < sat);
  const seated = next < 0 ? ids.length : next;
  const coming = next < 0 ? 0 : Math.max(0, 1 - (AT.sit[next]! - t) / 0.4);
  return { at: 'star', ids: ids.slice(0, seated), coming };
}

type Moment = { readonly front: Front | null; readonly table: Table; readonly back: number };
const history: Moment[] = [];
let front: Front | null = frontFor(WIDTH / 2 / unit, HEIGHT / unit);
let table = setTable();
for (let i = 0; i <= LENGTH * 60; i++) {
  const t = i / 60;
  if (front && t > AT.shoot) front = stepFront(front, t > AT.read ? 'gather' : 'cover', 1 / 60);
  if (front && isDrop(front)) front = null;
  const back = t > AT.end ? gathered(table, shares) : 0;
  if (!front) table = stepTable(table, goalFor(poseAt(t), table), 1 / 60);
  history.push({ front, table, back });
}

const total = layoutDots('$70.20', 132);
const parts = partOf(
  total.dots,
  people.map((_, i) => seatAt(i, people.length))
).map((i) => people[i]!.id);
const paints = makePaints(HEIGHT);
const bench = makeBench()!;
const card = Skia.Paint();
card.setColor(Skia.Color('rgba(231, 222, 252, 0.10)'));

export function draw(seconds: number) {
  const canvas = screen.getCanvas();
  const start = performance.now();
  const { front, table, back } = history[Math.min(history.length - 1, Math.round(seconds * 60))]!;
  canvas.save();
  canvas.scale(devicePixelRatio, devicePixelRatio);
  canvas.clear(Skia.Color('#000000'));
  const listed = seconds > AT.list && seconds < AT.end;
  drawTable(canvas, bench, paints, {
    width: WIDTH,
    height: HEIGHT,
    density: devicePixelRatio,
    time: seconds,
    scan: front && { front, photo, box },
    table,
    pours: listed
      ? ids
          .map((_, i) => ({ line: lineOf(i), since: seconds - AT.pay[i]! }))
          .filter(({ since }) => since > -0.2 && since < POURED)
      : [],
    list: null,
    text: seconds > AT.end ? layoutDots(money(Math.round(owed * back), 'USD'), 132) : total,
    parts: seconds > AT.end ? [] : parts,
    calm: false,
  });
  if (listed)
    people.forEach((_, i) => {
      const { left, width, y, height } = lineOf(i);
      const at = Skia.XYWHRect(
        WIDTH / 2 + left * unit,
        (y - height / 2) * unit,
        width * unit,
        height * unit
      );
      canvas.drawRRect(Skia.RRectXY(at, 20, 20), card);
    });
  canvas.restore();
  screen.flush();
  return performance.now() - start;
}
