import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { recurringHandler } from './check-event-driven';
import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { ensureD1Schema } from '../packages/db/src/d1-store';
import { createSqliteBackedD1Shim } from '../packages/db/src/d1-test-shim';
import {
  evaluateRelease,
  checkMigrations,
  readDatabaseIssues,
  deployment,
  eventDrivenIssues,
} from './pasillo-readiness';

test('release checks separate local testnet defaults, runtime secrets and pending schema changes', () => {
  const secret = crypto.randomUUID();
  const profile = deployment();
  const report = evaluateRelease(
    profile,
    'mainnet',
    { api: new Set(['STELLAR_WEBHOOK_SECRET']), memory: new Set(), web: new Set() },
    {
      STELLAR_WEBHOOK_SECRET: secret,
      GOLDSKY_WEBHOOK_SECRET: secret,
    }
  );
  expect(report).toContainEqual({
    feature: 'Merchant callback keys',
    issues: ['APPROVAL_CONTINUATION_SECRET'],
  });
  const text = JSON.stringify(report);
  expect(text).not.toContain(secret);
  expect(report).toContainEqual(
    expect.objectContaining({
      feature: 'Network',
      issues: expect.arrayContaining(['STELLAR_NETWORK']),
    })
  );
  expect(report).toContainEqual(
    expect.objectContaining({
      feature: 'Payment events',
      issues: expect.arrayContaining(['GOLDSKY_WEBHOOK_SECRET']),
    })
  );
  expect(report).toContainEqual(
    expect.objectContaining({
      feature: 'Desk',
      issues: expect.arrayContaining(['HARNESS_HMAC_SECRET']),
    })
  );
  expect(report).toContainEqual(
    expect.objectContaining({
      feature: 'Key separation',
      issues: expect.arrayContaining(['GOLDSKY_WEBHOOK_SECRET', 'STELLAR_WEBHOOK_SECRET']),
    })
  );
});

test('release reads region, passkey and event requirements from the selected config', () => {
  const profile = deployment();
  profile.api.vars.STELLAR_NETWORK = 'stellar-testnet';
  profile.api.vars.STABLEFX_ENVIRONMENT = 'sandbox';
  profile.api.vars.STABLEFX_CHAIN_ID = '5042002';
  profile.api.vars.APPROVAL_RP_ID = 'example.invalid';
  profile.api.triggers = { crons: ['*/5 * * * *'] };
  profile.api.ratelimits = [];
  const report = evaluateRelease(profile, 'testnet', {
    api: new Set([
      'GOLDSKY_WEBHOOK_SECRET',
      'STELLAR_WEBHOOK_SECRET',
      'TRANSACTION_RECEIPT_SECRET',
    ]),
    memory: new Set(),
    web: new Set(),
  });
  expect(report.find((row) => row.feature === 'Payment events')?.issues).toEqual([]);
  expect(report.find((row) => row.feature === 'Network')?.issues).not.toContain('STELLAR_NETWORK');
  expect(report.find((row) => row.feature === 'Passkeys')?.issues).toContain('APPROVAL_RP_ID');
  expect(report.find((row) => row.feature === 'Event delivery')?.issues).toEqual([
    'api.triggers.crons',
    'REQUEST_LIMITS',
  ]);
});

test('the release schema builds from the first migration and upgrades the existing history without gaps', () => {
  const fresh = checkMigrations([]);
  expect(fresh.pending).toContain('0011_wallet_cashflow_removals.sql');
  const prior = fresh.pending.slice(0, 9);
  expect(checkMigrations(prior).pending).toEqual(fresh.pending.slice(9));
  expect(checkMigrations(fresh.pending).pending).toHaveLength(0);
  expect(() => checkMigrations([prior[2]!])).toThrow();
  expect(() => checkMigrations([...prior, 'other.sql'])).toThrow();
});
test('live wallet, checkout, provider and chat services have no scheduled handlers or recurring status timers', async () => {
  expect(await eventDrivenIssues()).toEqual([]);
});

test('the populated wallet upgrades to the same schema as a new workspace', async () => {
  using upgraded = new Database(':memory:');
  upgraded.run('PRAGMA foreign_keys=ON');
  for (const file of checkMigrations([]).pending) {
    const source = await Bun.file(
      new URL('../packages/db/migrations/' + file, import.meta.url)
    ).text();
    upgraded.transaction(() => upgraded.exec(source))();
    if (file !== '0009_wallet_cashflow_insights.sql') continue;
    upgraded.exec(`INSERT INTO customer_wallets
      (customer_id,workspace_id,stellar_address,arc_address,passkey_credential_id,passkey_public_key_spki,
      passkey_rp_id,passkey_counter,created_at,updated_at)
      VALUES ('owner','shop','account','','credential','public','example.test',42,'2026-12-01','2026-12-01');
      INSERT INTO wallet_cashflow_events
      (id,customer_id,workspace_id,network,tx_hash,log_index,direction,kind,provenance,asset,
      amount_minor,amount_display_cents,occurred_at_ms,reorged_at,created_at,updated_at)
      VALUES ('prior','owner','shop','arc-mainnet','prior_hash',3,'outflow','spending_outflow','goldsky_webhook','USDC',
      '5000000',500,1796140800000,'2026-12-02','2026-12-01','2026-12-02')`);
  }
  expect(
    upgraded.query('SELECT customer_id,passkey_counter FROM customer_wallets').values()
  ).toEqual([['owner', 42]]);
  expect(
    upgraded.query('SELECT tx_hash, log_index FROM wallet_cashflow_removals').values()
  ).toEqual([['prior_hash', 3]]);
  expect(upgraded.query('PRAGMA foreign_key_check').all()).toHaveLength(0);
  const fresh = createSqliteBackedD1Shim();
  try {
    await ensureD1Schema(fresh.d1);
    const columns = `SELECT s.name,p.name,p.type,p.[notnull],p.dflt_value,p.pk
      FROM sqlite_schema s,pragma_table_info(s.name) p WHERE s.type='table' ORDER BY 1,2`;
    const indexes =
      "SELECT name FROM sqlite_schema WHERE type='index' AND sql IS NOT NULL ORDER BY name";
    for (const sql of [columns, indexes]) {
      expect(fresh.sqlite.query(sql).values()).toEqual(upgraded.query(sql).values());
    }
  } finally {
    fresh.close();
  }
});

test('the read-only upgrade check catches duplicate payments, invalid provider data and an interrupted migration without exposing rows', async () => {
  using db = new Database(':memory:');
  const files = checkMigrations([]).pending.slice(0, 9);
  for (const file of files)
    db.exec(await Bun.file(new URL('../packages/db/migrations/' + file, import.meta.url)).text());
  db.exec(`CREATE TABLE legacy_users(untouched TEXT);
 INSERT INTO claimable_payment_links(id,workspace_id,sender_customer_id,claim_code_hash,amount_cents,tx_hash,expires_at,created_at,updated_at)
 VALUES ('a','w','private-owner','p',100,'DoNotLog',1,2,3), ('b','w','private-owner','q',125,'donotlog',1,2,3);
 INSERT INTO fx_conversions VALUES ('x','y','not JSON',1,2);`);
  const scan = async () => readDatabaseIssues(files, async (sql) => db.query(sql).all());
  const failures = await scan();
  expect(failures).toEqual(
    expect.arrayContaining(['fx_conversions.payload_json', 'idx_claim_funding'])
  );
  expect(JSON.stringify(failures)).not.toMatch(/private-owner|donotlog|legacy_users/i);
  db.exec(
    "UPDATE claimable_payment_links SET tx_hash=NULL; UPDATE fx_conversions SET payload_json='{}';"
  );
  expect(await scan()).toEqual([]);
  db.exec(
    'ALTER TABLE wallet_cashflow_events ADD COLUMN block_hash TEXT;DROP INDEX idx_claimable_payment_links_code_hash'
  );
  expect(await scan()).toEqual(
    expect.arrayContaining([
      'pending column wallet_cashflow_events.block_hash',
      'missing index idx_claimable_payment_links_code_hash',
    ])
  );
});

test('an installation that recorded 0006 before referral uniqueness upgrades without rewriting referral claims', async () => {
  using db = new Database(':memory:');
  const files = checkMigrations([]).pending;
  const prior = files.slice(0, 9);
  for (const file of prior)
    db.exec(await Bun.file(new URL('../packages/db/migrations/' + file, import.meta.url)).text());
  db.exec(`DROP INDEX idx_referrals_referred_unique;
 CREATE INDEX idx_referrals_referred ON referrals(referred_customer_id);
 INSERT INTO referrals (id, workspace_id, referrer_customer_id, referral_code, referred_customer_id, created_at, updated_at)
 VALUES ('a','store','from','original','customer',1,2),('b','store','from','new','customer',2,3);`);
  const scan = async (history: string[]) =>
    readDatabaseIssues(history, async (sql) => db.query(sql).all());
  expect(await scan(prior)).toContain('idx_referrals_referred_unique');
  const claim = "UPDATE referrals SET referred_customer_id='customer' WHERE id='b'";
  db.exec("UPDATE referrals SET referred_customer_id=NULL WHERE id='b'");
  expect(await scan(prior)).not.toContain('idx_referrals_referred_unique');
  for (const file of files.slice(prior.length))
    db.exec(await Bun.file(new URL('../packages/db/migrations/' + file, import.meta.url)).text());
  expect(await scan(files)).toEqual([]);
  expect(() => db.exec(claim)).toThrow(/UNIQUE/);
  expect(db.query('SELECT id,referred_customer_id FROM referrals ORDER BY id').values()).toEqual([
    ['a', 'customer'],
    ['b', null],
  ]);
});

test('the release build rejects scheduled handlers, timers and transaction waiters', () => {
  for (const source of [
    'window.setInterval(run, 1000)',
    'export default {scheduled: async () => check()}',
    'client.waitForTransactionReceipt(hash)',
    'pollForTransaction (value)',
    'query({ refetchInterval: 5000 })',
  ])
    expect(recurringHandler(source)).toBeTruthy();
  for (const source of [
    'setTimeout(expire, remaining)',
    'await store.setAlarm(expiration)',
    "socket.addEventListener('message', changed)",
  ])
    expect(recurringHandler(source)).toBeUndefined();
});

test('release reports rejected configuration values without including credentials or customer data', () => {
  const profile = deployment();
  Object.assign(profile.api.vars, {
    STELLAR_NETWORK: 'stellar-testnet',
    STABLEFX_CHAIN_ID: '5042002',
    STABLEFX_ENVIRONMENT: 'sandbox',
    LIFI_ENABLED: 'false',
    STELLAR_ALLOW_CCTP_CONTRACTS: 'false',
    STABLEFX_ALLOW_PRINCIPAL_FLOW: 'true',
  });
  const privateValue = crypto.randomUUID();
  const credentials = {
    STABLEFX_BASE_URL: 'https://api-sandbox.circle.com',
    STABLEFX_PRINCIPAL_ADDRESS: '0x' + '0'.repeat(40),
    ARC_SPONSOR_PRIVATE_KEY: 'invalid',
    LIFI_API_KEY: privateValue,
    STELLAR_CLAIM_ESCROW_SECRET: privateValue,
    WHATSAPP_ACTIVITY_TEMPLATE: 'not a template',
    WHATSAPP_MERCHANT_REPORT_LANGUAGE: 'xy',
    RAMP_CALLBACK_ORIGIN: 'http://localhost',
    MONEYGRAM_CONTRACT_ACCOUNTS_ENABLED: 'false',
    MONEYGRAM_CASH_COUNTRIES: 'ZZ',
    MONEYGRAM_WEBHOOK_PUBLIC_KEY: privateValue,
    SEP24_WEBHOOK_KEYS: '{}',
    STELLAR_SAVINGS_VAULTS: privateValue,
    TREASURY_ROUTES: '[]',
    ARC_SUBMITTER_URL: 'http://localhost',
  };
  const keys = {
    api: new Set(Object.keys(credentials)),
    memory: new Set<string>(),
    web: new Set<string>(),
  };
  const local = evaluateRelease(profile, 'testnet', keys, credentials);
  const missing = local.flatMap((row) => row.issues);
  expect(missing).toContain('STELLAR_ALLOW_CCTP_CONTRACTS');
  expect(missing).toContain('ARC_DEX_API_URL or LIFI_ENABLED');
  expect(missing).toContain('RAMP_ESTIMATE_TTL_SECONDS');
  for (const key of [
    'STABLEFX_BASE_URL',
    'STABLEFX_PRINCIPAL_ADDRESS',
    'STABLEFX_INSTITUTIONAL_KYB_APPROVED',
    'ARC_SUBMITTER_URL',
    'STELLAR_CLAIM_ESCROW_SECRET',
    'WHATSAPP_ACTIVITY_TEMPLATE',
    'WHATSAPP_MERCHANT_REPORT_LANGUAGE',
    'RAMP_CALLBACK_ORIGIN',
    'MONEYGRAM_CONTRACT_ACCOUNTS_ENABLED',
    'SEP24_WEBHOOK_KEYS',
    'STELLAR_SAVINGS_VAULTS',
    'TREASURY_ROUTES',
    'ARC_SPONSOR_PRIVATE_KEY',
  ])
    expect(missing).toContain(key);
  expect(JSON.stringify(local)).not.toContain(privateValue);
  expect(evaluateRelease(profile, 'testnet', keys).flatMap((row) => row.issues)).not.toContain(
    'WHATSAPP_ACTIVITY_TEMPLATE'
  );
});

test('release checks every listed cash market and the vault key before publishing secrets', () => {
  const issues = (memoryKey: string, withdraw = 'EC, SV', deposit = 'sv') => {
    const keys = {
      api: new Set(['MONEYGRAM_CASH_COUNTRIES', 'MONEYGRAM_DEPOSIT_COUNTRIES']),
      memory: new Set(['MEMORY_ENCRYPTION_KEY']),
      web: new Set<string>(),
    };
    return evaluateRelease(deployment(), 'testnet', keys, {
      MEMORY_ENCRYPTION_KEY: memoryKey,
      MONEYGRAM_CASH_COUNTRIES: withdraw,
      MONEYGRAM_DEPOSIT_COUNTRIES: deposit,
    }).flatMap((row) => row.issues);
  };
  const valid = '01'.repeat(32);
  for (const invalid of ['xyz', '00'.repeat(32), valid.slice(2), 'ab'.repeat(33)])
    expect(issues(invalid)).toContain('MEMORY_ENCRYPTION_KEY');
  for (const invalid of ['EC,ec', 'ec,ZZ', 'SV,', 'MX']) {
    expect(issues(valid, invalid)).toContain('MONEYGRAM_CASH_COUNTRIES');
    expect(issues(valid, 'EC', invalid)).toContain('MONEYGRAM_DEPOSIT_COUNTRIES');
  }
  for (const name of [
    'MEMORY_ENCRYPTION_KEY',
    'MONEYGRAM_DEPOSIT_COUNTRIES',
    'MONEYGRAM_CASH_COUNTRIES',
  ])
    expect(issues(valid)).not.toContain(name);
});

test('cash checks distinguish a direct client-domain login from delegated anchor authorization', () => {
  const profile = deployment();
  const webhook = Keypair.random();
  const secret = Keypair.random().secret();
  const contract = StrKey.encodeContract(Buffer.alloc(32, 7));
  const partner = {
    RAMP_AUTH_URL: 'https://partner.example/login',
    RAMP_AUTH_TOKEN: crypto.randomUUID(),
  };
  const check = (extra: Record<string, string>, remote = false) => {
    const values = {
      MONEYGRAM_WEBHOOK_PUBLIC_KEY: webhook.publicKey(),
      RAMP_CALLBACK_ORIGIN: String(profile.api.vars.PASILLO_WALLET_ORIGIN),
      MONEYGRAM_CONTRACT_ACCOUNTS_ENABLED: 'true',
      MONEYGRAM_CASH_COUNTRIES: 'EC,SV',
      RAMP_ESTIMATE_TTL_SECONDS: '90',
      ...extra,
    };
    const rows = evaluateRelease(
      profile,
      'testnet',
      { api: new Set(Object.keys(values)), memory: new Set(), web: new Set() },
      remote ? undefined : values
    );
    expect(JSON.stringify(rows)).not.toContain(secret);
    return Object.fromEntries(rows.map((r) => [r.feature, r.issues]));
  };
  const direct = {
    MONEYGRAM_WEB_AUTH_CONTRACT_ID: contract,
    MONEYGRAM_CLIENT_DOMAIN_SECRET: secret,
  };
  for (const remote of [true, false]) {
    expect(check(direct, remote)['Cash provider']).toEqual([]);
    expect(check(direct, remote).MoneyGram).toEqual([]);
    expect(check(direct, remote)['Other cash providers']).toContain('RAMP_AUTH_TOKEN');
    expect(check(partner, remote).MoneyGram).toEqual([]);
    expect(
      check({ ...partner, MONEYGRAM_WEB_AUTH_CONTRACT_ID: contract }, remote).MoneyGram
    ).toContain('MONEYGRAM_CLIENT_DOMAIN_SECRET');
    expect(
      check({ ...partner, MONEYGRAM_CLIENT_DOMAIN_SECRET: secret }, remote).MoneyGram
    ).toContain('MONEYGRAM_WEB_AUTH_CONTRACT_ID');
  }
  for (const bad of [
    { MONEYGRAM_WEB_AUTH_CONTRACT_ID: 'bad' },
    { MONEYGRAM_CLIENT_DOMAIN_SECRET: webhook.secret() },
    { MONEYGRAM_CLIENT_DOMAIN_SECRET: 'bad' },
  ]) {
    expect(check({ ...partner, ...direct, ...bad }).MoneyGram?.length).toBeGreaterThan(0);
  }
  expect(check({ ...direct, STELLAR_CLAIM_ESCROW_SECRET: secret })['Key separation']).toContain(
    'MONEYGRAM_CLIENT_DOMAIN_SECRET'
  );
});
test('the configured Channels key takes precedence over sponsor fallback on mainnet', () => {
  const profile = deployment();
  delete profile.api.vars.OZ_CHANNELS_BASE_URL;
  const blockers = (...vars: string[]) =>
    evaluateRelease(profile, 'mainnet', {
      api: new Set(vars),
      web: new Set(),
      memory: new Set(),
    }).find((check) => check.feature === 'Stellar relay')?.issues;
  expect(blockers('STELLAR_SPONSOR_SECRET')).toEqual([]);
  expect(blockers('OZ_CHANNELS_API_KEY', 'STELLAR_SPONSOR_SECRET')).toContain(
    'OZ_CHANNELS_BASE_URL'
  );
  expect(blockers('CHANNELS_API_KEY')).toContain('OZ_CHANNELS_BASE_URL');
  profile.api.vars.OZ_CHANNELS_BASE_URL = 'https://channels.example.org';
  expect(blockers('OZ_CHANNELS_API_KEY')).toEqual([]);
});

test('sponsor pushes require the active RPC fee payer and never print a key', () => {
  const profile = deployment();
  const sponsor = Keypair.random();
  const checks = (env: Record<string, string>, remote = false) =>
    evaluateRelease(
      profile,
      'testnet',
      { api: new Set(Object.keys(env)), web: new Set(), memory: new Set() },
      remote ? undefined : env
    ).find((check) => check.feature === 'Stellar sponsor receipts')?.issues;
  const key = { STELLAR_SPONSOR_SECRET: sponsor.secret() };
  const enabled = { ...key, STELLAR_RECEIPT_ACCOUNTS: sponsor.publicKey() };
  expect(checks(key)).toEqual(['STELLAR_RECEIPT_ACCOUNTS']);
  expect(checks({ ...key, STELLAR_RECEIPT_ACCOUNTS: Keypair.random().publicKey() })).toEqual([
    'STELLAR_RECEIPT_ACCOUNTS',
  ]);
  expect(checks({ ...enabled, STELLAR_SPONSOR_SECRET: 'invalid' })).toEqual([
    'STELLAR_SPONSOR_SECRET',
  ]);
  expect(checks(enabled)).toEqual([]);
  expect(checks({ ...key, OZ_CHANNELS_API_KEY: 'configured' })).toEqual([]);
  expect(checks({ OZ_CHANNELS_API_KEY: 'configured', STELLAR_RECEIPT_ACCOUNTS: 'bad' })).toEqual([
    'STELLAR_RECEIPT_ACCOUNTS',
  ]);
  expect(checks(key, true)).toEqual(['STELLAR_RECEIPT_ACCOUNTS']);
  expect(checks(enabled, true)).toEqual([]);
  const escrow = Keypair.random();
  const claimEnv = { ...enabled, STELLAR_CLAIM_ESCROW_SECRET: escrow.secret() };
  expect(checks(claimEnv)).toContain('STELLAR_RECEIPT_ACCOUNTS');
  expect(checks({ STELLAR_CLAIM_ESCROW_SECRET: escrow.secret() }, true)).toContain(
    'STELLAR_RECEIPT_ACCOUNTS'
  );
  expect(
    checks({
      ...claimEnv,
      STELLAR_RECEIPT_ACCOUNTS: [sponsor.publicKey(), escrow.publicKey()].join(','),
    })
  ).toEqual([]);
});

test('no deploy of the API can leave a migration behind', async () => {
  const { scripts } = (await Bun.file(new URL('../package.json', import.meta.url)).json()) as {
    scripts: Record<string, string>;
  };
  const steps = (name: string): string[] =>
    scripts[name]!.split(' && ').flatMap((step) => {
      const [, setting = '', nested] = /^(CI=true )?bun run (\S+)$/.exec(step) ?? [];
      return nested ? steps(nested).map((inner) => setting + inner) : [step];
    });
  // Asked whether to continue, wrangler takes a "no" as success and the deploy would go on.
  const migrates = /^CI=true .*wrangler d1 migrations apply .* --remote/;
  const deploys = /wrangler deploy (?!.*--dry-run).*apps\/api\//;
  const releases = Object.keys(scripts).filter((name) =>
    steps(name).some((step) => deploys.test(step))
  );
  expect(releases).toContain('cf:deploy:all');
  for (const name of releases)
    expect(steps(name)[0], `${name} starts with the migrations`).toMatch(migrates);
});
