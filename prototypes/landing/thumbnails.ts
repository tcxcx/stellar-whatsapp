import { printedNotes } from '../../apps/api/src/wallet/currency-art';

const base = new URL('../authorize/art/', import.meta.url);
for (const [note] of Object.values(printedNotes)) {
  const file = Bun.file(new URL(note + '.webp', base));
  const thumbnail = await new Bun.Image(file).resize(140, 56).webp({ quality: 72 }).toBuffer();
  await Bun.write(new URL('previews/' + note + '.webp', base), thumbnail, { createPath: true });
}
