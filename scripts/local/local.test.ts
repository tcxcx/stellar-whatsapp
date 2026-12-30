import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Keypair } from '@stellar/stellar-sdk';
import api from '../../apps/api/wrangler.jsonc';
import { openHome, root } from './home';
import { configure } from './start';

const seed = () => Keypair.random().secret();

test('the deployed Worker cannot contain the local WhatsApp or the local outside rules', async () => {
  expect(api.main).toBe('src/index.ts');
  const files = new Bun.Glob('{apps,packages}/**/*.{ts,tsx,js,mjs,json,jsonc}');
  for await (const file of files.scan({ cwd: root })) {
    if (/node_modules|\.next|\.open-next|\.wrangler/.test(file)) continue;
    const source = await Bun.file(join(root, file)).text();
    expect(/scripts\/local|LOCAL_WHATSAPP/.test(source), file).toBe(false);
  }
});

test('the local settings follow the address in use and hold no live service', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pasillo-local-'));
  try {
    const origin = 'https://phones.example';
    const home = {
      ...openHome(origin),
      config: join(dir, 'wrangler.json'),
      settings: join(dir, 'worker.env'),
    };
    const keys = {
      accounts: { feePayer: seed(), escrow: seed(), bank: seed() },
      secrets: { WHATSAPP_APP_SECRET: 'private-app-secret' },
    } as Parameters<typeof configure>[1];
    const accounts = configure(home, keys, origin, 'http://127.0.0.1:1');
    const config = JSON.parse(readFileSync(home.config, 'utf8'));
    expect(config.vars).toMatchObject({
      ENVIRONMENT: 'development',
      STELLAR_NETWORK: 'stellar-testnet',
      STELLAR_RECEIPT_ACCOUNTS: accounts.join(','),
      APPROVAL_ORIGIN: origin,
      APPROVAL_PUBLIC_URL: origin,
      APPROVAL_RP_ID: 'phones.example',
      NEXT_PUBLIC_APP_URL: origin,
      PASILLO_WALLET_ORIGIN: origin,
    });
    expect(config.durable_objects).toEqual(api.durable_objects);
    for (const remote of ['ai', 'services', 'routes', 'account_id', 'build'])
      expect(config).not.toHaveProperty(remote);
    const printed = JSON.stringify(config);
    expect(printed).not.toContain(api.d1_databases[0]!.database_id);
    expect(printed).not.toContain('workers.dev');
    expect(printed).not.toContain('private-app-secret');
    for (const secret of Object.values(keys.accounts)) expect(printed).not.toContain(secret);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('local Pasillo reaches the Stellar test network and its own WhatsApp, and nothing else', async () => {
  const original = globalThis.fetch;
  const reached: string[] = [];
  const scope = globalThis as { LOCAL_WHATSAPP?: string; LOCAL_AI_HOSTS?: readonly string[] };
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      reached.push(new Request(input).url);
      return new Response();
    },
    { preconnect() {} }
  );
  scope.LOCAL_WHATSAPP = 'http://127.0.0.1:1';
  scope.LOCAL_AI_HOSTS = [];
  try {
    await import('./outside');
    await fetch('https://graph.facebook.com/v25.0/id/messages', { method: 'POST', body: '{}' });
    await fetch('https://horizon-testnet.stellar.org/ledgers/1');
    await fetch('https://soroban-testnet.stellar.org', { method: 'POST', body: '{}' });
    for (const live of [
      'https://horizon.stellar.org/ledgers/1',
      'https://rpc.testnet.arc.io',
      'https://us.i.posthog.com/batch',
      'https://generativelanguage.googleapis.com/v1beta/models',
      'http://horizon-testnet.stellar.org/ledgers/1',
      'https://horizon-testnet.stellar.org.example.com/',
    ])
      await expect(fetch(live)).rejects.toThrow('only reaches the Stellar test network');
    expect(reached).toEqual([
      'http://127.0.0.1:1/v25.0/id/messages',
      'https://horizon-testnet.stellar.org/ledgers/1',
      'https://soroban-testnet.stellar.org/',
    ]);
  } finally {
    globalThis.fetch = original;
    delete scope.LOCAL_WHATSAPP;
  }
});
