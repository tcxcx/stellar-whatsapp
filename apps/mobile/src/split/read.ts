import { type Receipt, readReceipt } from '@stellar-whatsapp/nearby';
import { File } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { readPieces } from '../../modules/receipt-text';
import { type Api, ApiError } from '../api';
import { rowsOf } from './rows';

/** Sharp enough for a long bill, and light enough for a slow connection. */
const WIDTH = 1200;

/** `whole` is what the phone reads. `small` is upright, and it is drawn and sent. */
export type Photo = { readonly whole: string; readonly small: string };

export async function photoFrom(uri: string): Promise<Photo> {
  const whole = await ImageManipulator.manipulate(uri).renderAsync();
  const small =
    whole.width > WIDTH
      ? await ImageManipulator.manipulate(whole).resize({ width: WIDTH }).renderAsync()
      : whole;
  const saved = await small.saveAsync({ compress: 0.8, format: SaveFormat.JPEG });
  return { whole: uri, small: saved.uri };
}

async function readHere({ whole }: Photo) {
  const pieces = await readPieces(whole).catch(() => null);
  return pieces && readReceipt(rowsOf(pieces).join('\n'));
}
/** The photo leaves the phone only when the phone cannot make its lines add up. */
export async function readBill(photo: Photo, api: Api): Promise<Receipt | null> {
  const here = await readHere(photo);
  if (here?.balanced) return here;
  try {
    return (await api.readReceipt(await new File(photo.small).bytes())) ?? here;
  } catch (error) {
    if (here || (error instanceof ApiError && error.code === 'NOT_A_RECEIPT')) return here;
    throw error;
  }
}
