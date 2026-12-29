import type { Piece } from '../../modules/receipt-text';

const DEGREE = Math.PI / 180;
/** How far the slope of single pieces can be off. More than this could reach the next row. */
const DOUBT = 3 * DEGREE;
/** Two pieces of one row differ by less than this share of the smaller one's height. */
const LEVEL = 0.6;

/** How far down the page a point is once the page is turned upright. */
const depth = (x: number, y: number, slope: number) => y * Math.cos(slope) - x * Math.sin(slope);

/** The piece to the left that this one is most level with. */
function besides(piece: Piece, pieces: readonly Piece[], slope: number) {
  const mine = depth(piece.x0, piece.y0, slope);
  let near: { readonly piece: Piece; readonly off: number } | null = null;
  for (const other of pieces) {
    if (other === piece || other.x1 > piece.x0 + Math.min(piece.height, other.height)) continue;
    const off = Math.abs(depth(other.x1, other.y1, slope) - mine);
    if (!near || off < near.off) near = { piece: other, off };
  }
  return near;
}

/**
 * Nobody holds a bill straight, and paper bends. The pieces say roughly how far it is turned. The
 * exact slope is the one that brings the most prices level with a name.
 */
function slopeOf(pieces: readonly Piece[]) {
  const long = pieces.filter(({ x0, x1, height }) => x1 - x0 > height * 4);
  const slopes = long.map(({ x0, y0, x1, y1 }) => Math.atan2(y1 - y0, x1 - x0));
  const rough = slopes.sort((a, b) => a - b)[slopes.length >> 1] ?? 0;
  const cost = (slope: number) =>
    pieces.reduce((sum, piece) => {
      const near = besides(piece, pieces, slope);
      return sum + (near ? Math.min(near.off / piece.height, 0.5) : 0);
    }, 0);
  let best = { slope: rough, cost: cost(rough) };
  for (let by = DEGREE / 4; by <= DOUBT; by += DEGREE / 4)
    for (const slope of [rough + by, rough - by]) {
      const next = cost(slope);
      if (next < best.cost - 0.01) best = { slope, cost: next };
    }
  return best.slope;
}

/** One line of text for each printed row, from top to bottom, with a name and its price together. */
export function rowsOf(pieces: readonly Piece[]): string[] {
  const slope = slopeOf(pieces);
  const rows = new Map<Piece, Piece[]>();
  for (const piece of [...pieces].sort((a, b) => a.x0 - b.x0)) {
    const near = besides(piece, pieces, slope);
    const row = near && rows.get(near.piece);
    const isLevel = near && near.off < LEVEL * Math.min(near.piece.height, piece.height);
    if (row && isLevel) {
      row.push(piece);
      rows.set(piece, row);
    } else rows.set(piece, [piece]);
  }
  return [...new Set(rows.values())]
    .sort(([a], [b]) => depth(a!.x0, a!.y0, slope) - depth(b!.x0, b!.y0, slope))
    .map((row) => row.map(({ text }) => text).join('  '));
}
