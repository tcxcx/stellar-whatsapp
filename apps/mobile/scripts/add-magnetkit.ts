// Installs the licensed magnet kit for local builds. Both parts stay out of git.
// bun scripts/add-magnetkit.ts <MagnetKit-React-Native-0.2.zip> <Magnet-1.0.zip>
import { mkdtemp, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PINNED = {
  kit: 'd839f51ba3e9e6c009c08cb7025a63c20258e746316b57eff959aa1131af3eef',
  model: 'e756f47476161714af20ae2d1b4ecd79b3f286ed4ca0fd2fe2ca908426002d71',
};
const [kit, model] = process.argv.slice(2);
if (!kit || !model) throw new Error('Pass the kit zip, then the model zip.');

async function unpack(zip: string, expected: string) {
  const hash = new Bun.CryptoHasher('sha256').update(await Bun.file(zip).bytes()).digest('hex');
  if (hash !== expected) throw new Error(`${zip} is not the reviewed version. sha256 ${hash}`);
  const dir = await mkdtemp(join(tmpdir(), 'magnetkit-'));
  if (Bun.spawnSync(['unzip', '-q', zip, '-d', dir]).exitCode !== 0)
    throw new Error(`Could not unzip ${zip}`);
  return dir;
}

const [kitDir, modelDir] = await Promise.all([
  unpack(kit, PINNED.kit),
  unpack(model, PINNED.model),
]);
const target = join(import.meta.dir, '../modules/react-native-magnetkit');
await rm(target, { recursive: true, force: true });
await rename(join(kitDir, 'react-native-magnetkit'), target);
await rename(join(modelDir, 'Magnet.mfxl'), join(target, 'Magnet.mfxl'));
await Promise.all([kitDir, modelDir].map((dir) => rm(dir, { recursive: true, force: true })));
console.log('MagnetKit added. Run a new native build to include it.');
