import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { webDependencies } from './export';

const { outputs } = await Bun.build({
  entrypoints: [join(import.meta.dir, 'testing/screens.tsx')],
  target: 'bun',
  plugins: [webDependencies],
});
const folder = await mkdtemp(join(tmpdir(), 'pasillo-screens-'));
const bundle = join(folder, 'screens.js');
await Bun.write(bundle, outputs[0]!);
const { show, walletView } = (await import(bundle)) as typeof import('./testing/screens');
await rm(folder, { recursive: true });

test('the wallet shows the money it can read and names the account it cannot', () => {
  const view = walletView({
    accounts: [{ account: 'primary', currency: 'USD', availableCents: 10_000 }],
    unavailableAccounts: ['secondary'],
  });
  const home = show('home', view);
  expect(home).toContain('$100.00');
  expect(home).toContain('Not included: Currency account');
  const balances = show('balances', view);
  expect(balances).toContain('$100.00');
  expect(balances).toContain('Currency account Unavailable');

  const main = walletView({ unavailableAccounts: ['primary', 'secondary'] });
  expect(show('home', main)).toContain('Balance unavailable');
  for (const lang of ['en', 'es', 'pt', 'ar'] as const)
    expect(show('balances', main, lang)).not.toMatch(/No funds|no hay fondos|Sem saldo|لا يوجد/);

  const partial = walletView({ unavailableAccounts: ['secondary'] });
  expect(show('home', partial)).toContain('Wallet balance Balance unavailable');
  expect(show('balances', partial)).not.toContain('No funds yet');
  expect(show('balances', walletView())).toContain('No funds yet');
});
