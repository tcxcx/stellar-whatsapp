import { requireOptionalNativeModule } from 'expo';

const native = requireOptionalNativeModule<{ readRows(uri: string): Promise<string[]> }>(
  'ReceiptText'
);

/** The printed rows of a photo, read on this phone. Null on Android, where the server reads it. */
export const readRows = async (uri: string): Promise<readonly string[] | null> =>
  native ? native.readRows(uri) : null;
