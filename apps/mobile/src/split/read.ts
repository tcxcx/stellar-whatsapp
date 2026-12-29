import { File } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import type { Api } from '../api';

/** Sharp enough for a long bill, and light enough for a slow connection. */
const WIDTH = 1200;

/** A copy to read, draw and send. The photo itself never leaves the phone. */
export async function shrink(uri: string): Promise<string> {
  const whole = await ImageManipulator.manipulate(uri).renderAsync();
  const small =
    whole.width > WIDTH
      ? await ImageManipulator.manipulate(whole).resize({ width: WIDTH }).renderAsync()
      : whole;
  const saved = await small.saveAsync({ compress: 0.8, format: SaveFormat.JPEG });
  return saved.uri;
}

export async function readBill(photo: string, api: Api) {
  return api.readReceipt(await new File(photo).bytes());
}
