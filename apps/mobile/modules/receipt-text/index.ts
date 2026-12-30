import { requireOptionalNativeModule } from 'expo';

/** A piece of printed text. Its ends are the middles of its left and right edges, in pixels, y down. */
export type Piece = {
  readonly text: string;
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly height: number;
};
const native = requireOptionalNativeModule<{ readPieces(uri: string): Promise<Piece[]> }>(
  'ReceiptText'
);

/** The print in a photo, read on this phone. Null on Android, where the server reads it. */
export const readPieces = async (uri: string): Promise<readonly Piece[] | null> =>
  native ? native.readPieces(uri) : null;
