import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

const {
  positionals: [input, ...roots],
  values: { output },
} = parseArgs({
  args: Bun.argv.slice(2),
  allowPositionals: true,
  options: { output: { type: 'string' } },
});
if (!input?.endsWith('.xcarchive') || (roots.length && !output)) {
  throw new Error(
    'Usage: bun scripts/ios-symbols.ts APP.xcarchive [--output NEW.xcarchive SYMBOL_DIR ...]'
  );
}
const archive = realpathSync(input);
const app = join(archive, 'Products/Applications/Pasillo.app');
const frameworks = join(app, 'Frameworks');
const bundles = [
  app,
  ...readdirSync(frameworks)
    .filter((name) => name.endsWith('.framework'))
    .map((name) => join(frameworks, name)),
];

function uuid(file: string) {
  const info = execFileSync('xcrun', ['dwarfdump', '--uuid', file], { encoding: 'utf8' });
  return /^UUID: ([\dA-F-]+) \(arm64\) /im.exec(info)?.[1];
}

function matches(file: string, expected: string) {
  if (!existsSync(file) || uuid(file) !== expected) return false;
  // A stripped binary can still produce a matching UUID and an empty symbol bundle.
  const sizes = execFileSync('xcrun', ['dwarfdump', '--arch=arm64', '--show-section-sizes', file], {
    encoding: 'utf8',
  });
  return /^__debug_info\s+[1-9]/m.test(sizes) && /^__debug_line\s+[1-9]/m.test(sizes);
}

const candidates = roots.flatMap((root) => [
  ...new Bun.Glob('**/*.dSYM/Contents/Resources/DWARF/*').scanSync({
    cwd: realpathSync(root),
    absolute: true,
    followSymlinks: true,
  }),
]);
const repairs = new Map<string, string>();
let complete = true;
for (const bundle of bundles) {
  const name = basename(bundle);
  const executable = execFileSync(
    '/usr/bin/plutil',
    ['-extract', 'CFBundleExecutable', 'raw', '-o', '-', join(bundle, 'Info.plist')],
    { encoding: 'utf8' }
  ).trim();
  const id = uuid(join(bundle, executable));
  if (!id) throw new Error('No arm64 UUID for ' + name);
  const symbol = name + '.dSYM';
  const original = join(archive, 'dSYMs', symbol);
  const dwarf = join('Contents/Resources/DWARF', executable);
  if (matches(join(original, dwarf), id)) {
    console.log('PASS', name, id);
    continue;
  }
  const match = candidates.find((file) => basename(file) === executable && matches(file, id));
  if (match && !existsSync(original)) {
    repairs.set(symbol, resolve(match, '../../../..'));
    console.log('FOUND', name, id);
  } else {
    console.error(existsSync(original) ? 'INVALID' : 'MISSING', name, id);
    complete = false;
  }
}
if (!complete) process.exit(1);
if (output) {
  const dest = join(realpathSync(dirname(output)), basename(output));
  if (!dest.endsWith('.xcarchive') || dest.startsWith(archive + sep))
    throw new Error('Choose a separate .xcarchive path');
  mkdirSync(dest);
  execFileSync('/usr/bin/ditto', [archive, dest]);
  for (const [symbol, source] of repairs) {
    execFileSync('/usr/bin/ditto', [source, join(dest, 'dSYMs', symbol)]);
  }
  execFileSync(process.execPath, ['--no-install', '--no-env-file', import.meta.path, dest], {
    stdio: 'inherit',
  });
}
