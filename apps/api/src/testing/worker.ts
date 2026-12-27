export async function bundledWorker(worker: string, resolveDir: string) {
  const wrangler = Bun.resolveSync('wrangler', import.meta.dir);
  const { Miniflare, convertV4MiniflareOptions } = await import(
    Bun.resolveSync('miniflare', wrangler)
  );
  const { build } = await import(Bun.resolveSync('esbuild', wrangler));
  const { outputFiles } = await build({
    stdin: { contents: worker, sourcefile: 'worker.ts', resolveDir, loader: 'ts' },
    platform: 'browser',
    format: 'esm',
    mainFields: ['browser', 'module', 'main'],
    conditions: ['workerd', 'worker', 'browser'],
    target: 'es2022',
    bundle: true,
    minify: true,
    keepNames: true,
    external: ['node:*', 'cloudflare:*'],
    write: false,
  });

  return { Miniflare, convertV4MiniflareOptions, script: outputFiles[0].text as string };
}
