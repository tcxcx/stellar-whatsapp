/**
 * Exports and photos of bills are needed for a moment only, and a system can keep a cache for months.
 * The screen that made them deletes them. A start deletes what a closed app left behind.
 */
import { Directory, File, Paths } from 'expo-file-system';

const EXPORTS = 'exports';
/** Where Expo's camera, photo picker and resizer put their copies. */
const PHOTOS = ['Camera', 'ImagePicker', 'ImageManipulator'];

export function newExport(name: string) {
  const file = new File(Paths.cache, EXPORTS, name);
  file.create({ overwrite: true, intermediates: true });
  return file;
}

function clear(...names: readonly string[]) {
  for (const name of names) {
    const folder = new Directory(Paths.cache, name);
    if (folder.exists) folder.delete();
  }
}
export const clearExports = () => clear(EXPORTS);
export const clearPhotos = () => clear(...PHOTOS);
