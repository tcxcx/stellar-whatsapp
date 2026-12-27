import { join } from 'node:path';

const build = await Bun.build({
  entrypoints: [join(import.meta.dir, 'qr.ts')],
  target: 'browser',
  format: 'iife',
  minify: true,
});
if (!build.success) throw new AggregateError(build.logs, 'Could not bundle the QR renderer');
export const qrScript = await build.outputs[0]!.text();
