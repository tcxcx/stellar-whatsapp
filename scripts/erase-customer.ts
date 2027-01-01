import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  type CustomerDatabase,
  type FoundCustomer,
  eraseCustomer,
  findCustomer,
  plan,
  readMoney,
} from '../apps/api/src/wallet/erase-customer';
import { createRustMemoryClient } from '../packages/intelligence/src/rust-memory-client';

export { eraseCustomer, findCustomer, plan, readMoney, type CustomerDatabase };

type Row = Record<string, unknown>;

const root = resolve(import.meta.dir, '..');
const longestCommand = 60_000;

function cloudflare(place: '--local' | '--remote'): CustomerDatabase {
  async function execute(...input: string[]) {
    const proc = Bun.spawn(
      ['bunx', 'wrangler', 'd1', 'execute', 'DB', place, '--json', '--yes', ...input].concat(
        '--config',
        resolve(root, 'apps/api/wrangler.jsonc')
      ),
      {
        cwd: root,
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'inherit',
        env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
      }
    );
    const [code, output] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
    const start = output.search(/^[[{]\s*$/m);
    const result: unknown = start < 0 ? null : JSON.parse(output.slice(start));
    if (code !== 0)
      throw new Error(
        (result as { error?: { text?: string } } | null)?.error?.text ?? 'Wrangler gave no reason.'
      );
    return Array.isArray(result) ? (result as { results?: Row[] }[]) : [];
  }
  return {
    async read(statements) {
      const groups: string[][] = [[]];
      let size = 0;
      for (const statement of statements) {
        if (size && size + statement.length > longestCommand) {
          groups.push([]);
          size = 0;
        }
        groups.at(-1)!.push(statement);
        size += statement.length;
      }
      const rows: Row[][] = [];
      for (const group of groups) {
        const results = await execute('--command', group.join(';\n'));
        if (results.length !== group.length)
          throw new Error('The database did not answer everything it was asked.');
        rows.push(...results.map(({ results: found }) => found ?? []));
      }
      return rows;
    },
    async write(statements) {
      const folder = mkdtempSync(join(tmpdir(), 'pasillo-erase-'));
      try {
        const file = join(folder, 'erase.sql');
        writeFileSync(file, statements.join(';\n') + ';\n', { mode: 0o600 });
        await execute('--file', file);
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    },
  };
}

function describe({ customer, tables, waiting }: FoundCustomer) {
  const lines = [
    `Customer ${customer.customerId}, number ending in ${customer.phone.slice(-4)}`,
    ...(customer.names.length ? [`Known as ${customer.names.join(', ')}`] : []),
  ];
  const section = (title: string, field: 'erased' | 'kept' | 'changed' | 'left') => {
    const rows = tables.filter((entry) => entry[field]);
    if (rows.length)
      lines.push('', title, ...rows.map((entry) => `  ${entry.table.padEnd(28)}${entry[field]}`));
  };
  section('Erased', 'erased');
  section('Kept for the accounts, without the person', 'kept');
  section("Other people's records, with this person taken out", 'changed');
  section('Left as other people saved or wrote it', 'left');
  if (!tables.length)
    lines.push(
      '',
      'Nothing is stored for this number.',
      'WhatsApp writes some numbers in its own way. Try 521 for Mexico and 549 for Argentina.'
    );
  if (waiting.length)
    lines.push(
      '',
      'Money is still on its way, so nothing can be erased yet',
      ...waiting.map(({ table, id }) => `  ${table} ${id}`)
    );
  if (customer.wallets.length)
    lines.push(
      '',
      'Wallets that nobody can open after the erase',
      ...customer.wallets.map(({ network, address }) => `  ${network} ${address}`)
    );
  lines.push(
    '',
    'Outside this database',
    ...customer.identityChecks.map((id) => `  Didit: delete session ${id}`),
    `  PostHog, if it is in use: delete person ${customer.customerId}`
  );
  return lines.join('\n');
}

export function readArguments(args: readonly string[]) {
  const flags = args.filter((arg) => arg.startsWith('--'));
  const [phone, ...more] = args.filter((arg) => !arg.startsWith('--'));
  if (!phone || more.length || flags.some((flag) => flag !== '--remote' && flag !== '--delete'))
    throw new Error('Usage: bun run customer:erase <WhatsApp number> [--remote] [--delete]');
  return { phone, remote: flags.includes('--remote'), erase: flags.includes('--delete') };
}

function liveMemory() {
  const {
    MEMORY_BRAIN_URL: baseUrl,
    MEMORY_API_KEY: apiKey,
    MEMORY_HMAC_SECRET: hmacSecret,
  } = process.env;
  if (!baseUrl || !apiKey || !hmacSecret)
    throw new Error(
      'Set MEMORY_BRAIN_URL, MEMORY_API_KEY and MEMORY_HMAC_SECRET, so that what the assistant remembers is erased too. Nothing was erased.'
    );
  return createRustMemoryClient({ baseUrl, apiKey, hmacSecret });
}

async function run() {
  const { phone, remote, erase } = readArguments(Bun.argv.slice(2));
  const db = cloudflare(remote ? '--remote' : '--local');
  const place = remote ? 'the live database' : 'the local database';
  if (!erase) {
    console.log(describe(await findCustomer(db, phone)));
    console.log(`\nNothing was changed in ${place}. Add --delete to erase.`);
    return;
  }
  const forget = remote ? liveMemory().eraseMemories : undefined;
  console.log(describe(await eraseCustomer({ db, phone, money: readMoney, forget })));
  console.log(`\nErased from ${place}${remote ? ' and from the memory of the assistant' : ''}.`);
}

if (import.meta.main)
  await run().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'The command failed.');
    process.exit(1);
  });
