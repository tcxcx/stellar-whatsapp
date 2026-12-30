import type { Database, SQLQueryBindings } from 'bun:sqlite';
import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { request } from '../apps/api/src/testing/payment';
import { savingsRpc } from '../apps/api/src/testing/savings-rpc';
import { walletIdentity } from '../apps/api/src/wallet/identity';
import { createD1HarnessStore, ensureD1Schema } from '../packages/db/src';
import { createSqliteBackedD1Shim } from '../packages/db/src/d1-test-shim';
import { EVM_PINNED_CONTRACTS } from '../packages/wallet-evm/src';
import {
  type CustomerDatabase,
  eraseCustomer as erase,
  findCustomer,
  plan,
  readArguments,
  readMoney,
} from './erase-customer';

type Erase = Parameters<typeof erase>[0];
const eraseCustomer = (input: Omit<Erase, 'money'> & Partial<Erase>) =>
  erase({ money: async () => [], ...input });

const now = new Date('2026-10-12T12:00:00.000Z');
const later = '2026-10-12T13:00:00.000Z';
const earlier = '2026-10-12T11:00:00.000Z';

beforeEach(() => {
  setSystemTime(now);
});
afterEach(() => {
  setSystemTime();
});

type Row = Record<string, SQLQueryBindings>;
interface Column {
  name: string;
  type: string;
}

function database(sqlite: Database): CustomerDatabase {
  return {
    async read(statements) {
      return statements.map((statement) => sqlite.query(statement).all() as Row[]);
    },
    async write(statements) {
      sqlite.transaction(() => {
        for (const statement of statements) sqlite.query(statement).run();
      })();
    },
  };
}

function migrated() {
  const { d1, sqlite } = createSqliteBackedD1Shim();
  const folder = resolve(import.meta.dir, '../packages/db/migrations');
  for (const file of readdirSync(folder)
    .filter((name) => name.endsWith('.sql'))
    .sort())
    sqlite.exec(readFileSync(resolve(folder, file), 'utf8'));
  return { d1, sqlite, db: database(sqlite) };
}

const tables = (sqlite: Database) =>
  sqlite
    .query("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .all()
    .map((row) => (row as { name: string }).name)
    .sort();
const columns = (sqlite: Database, table: string) =>
  sqlite.query(`PRAGMA table_info(${table})`).all() as Column[];
const rows = (sqlite: Database, table: string) =>
  sqlite.query(`SELECT * FROM ${table}`).all() as Row[];
const dump = (sqlite: Database) =>
  JSON.stringify(tables(sqlite).map((table) => [table, rows(sqlite, table)]));

function insert(sqlite: Database, table: string, row: Row) {
  const names = Object.keys(row);
  sqlite
    .query(`INSERT INTO ${table}(${names.join(',')}) VALUES(${names.map(() => '?').join(',')})`)
    .run(...Object.values(row));
}

interface Person {
  name: string;
  phone: string;
  customerId: string;
  workspaceId: string;
}
async function person(name: string, phone: string): Promise<Person> {
  return { name, phone, ...(await walletIdentity(phone)) };
}

/** Values that a table's own rules demand. */
const required: Record<string, Row> = {
  nearby_meetings: {
    number: 123,
    state: 'open',
    closed_reason: null,
    amount_cents: null,
    currency: null,
    intent_id: null,
  },
  treasury_policies: { environment: 'testnet' },
  treasury_transfers: { rail: 'cctp', status: 'completed' },
  wallet_browser_sessions: { kind: 'session' },
  wallet_cashflow_events: {
    direction: 'outflow',
    kind: 'spending_outflow',
    category: 'peer_transfer',
    fx_source: 'unquoted',
  },
  mcp_tokens: { scope: 'personal' },
  wallet_approval_sessions: {
    execution_result_json: '{"status":"approved"}',
    consumed_at: earlier,
  },
  claimable_payment_links: { status: 'claimed' },
  merchant_charges: { status: 'paid' },
  remittance_settlements: { status: 'paid' },
  anchor_sessions: { status: 'completed' },
  splits: { number: 123, state: 'requested', mode: 'equal' },
  split_seats: { via: 'link', state: 'seated', paid_in_cash: 0 },
};
const theOther =
  /^(payer|claimed_by|referred|sender)_customer_id$|^recipient_hint$|^guardian_wa_id$/;

/** One row in every table that can hold a person, with their mark in every text field. */
function fill(sqlite: Database, me: Person, other: Person) {
  for (const table of tables(sqlite)) {
    const rule = plan[table];
    if (!rule || rule.nobody) continue;
    const mark = (column: string) => `mark-of-${me.name}-${table}-${column}`;
    const row: Row = {};
    for (const { name, type } of columns(sqlite, table)) {
      const owner =
        theOther.test(name) && !(table === 'claimable_payment_links' && name.startsWith('sender'))
          ? other
          : me;
      const fixed = required[table]?.[name];
      if (fixed !== undefined) row[name] = fixed;
      else if (table === 'workspaces' && name === 'id') row[name] = me.workspaceId;
      else if (table === 'users' && name === 'id') row[name] = me.customerId;
      else if (name === 'split_id') row[name] = `mark-of-${me.name}-splits-id`;
      else if (name === 'newcomer_id') row[name] = other.customerId;
      else if (table === 'split_seats' && name === 'phone') row[name] = other.phone;
      else if (name === 'workspace_id') row[name] = me.workspaceId;
      else if (name === 'session_key') row[name] = `${me.workspaceId}:${me.customerId}:batch`;
      else if (/(customer|user|actor)_id$/.test(name) && !/(whatsapp|external)_user/.test(name))
        row[name] = owner.customerId;
      else if (/phone|wa_id|(whatsapp|external)_user_id|thread_id|recipient_hint/.test(name))
        row[name] = owner.phone;
      else if (name === 'email') row[name] = `${me.name}@example.com`;
      else if (name === 'payload_json')
        row[name] = JSON.stringify({ stellarWalletAddress: 'C' + me.name.toUpperCase() });
      else if (name === 'stellar_address') row[name] = 'C' + me.name.toUpperCase();
      else if (name.endsWith('_json')) row[name] = JSON.stringify({ note: mark(name) });
      else if (rule.accounts?.columns.includes(name) && type === 'TEXT') row[name] = 'kept';
      else if (type === 'TEXT' && /_(at|iso|until)$/.test(name)) row[name] = earlier;
      else if (type === 'BLOB') row[name] = new TextEncoder().encode(mark(name));
      else if (type === 'TEXT') row[name] = mark(name);
      else row[name] = 1;
    }
    for (const key of Object.keys(row)) if (key.endsWith('tx_hash')) row[key] = `${key}-${me.name}`;
    insert(sqlite, table, row);
  }
}

test('every table says what happens to a customer in it', () => {
  expect(Object.keys(plan).sort()).toEqual(tables(migrated().sqlite));
});

test('a table that is said to name nobody has no field for a person', () => {
  const { sqlite } = migrated();
  for (const [table, rule] of Object.entries(plan))
    if (rule.nobody)
      for (const { name } of columns(sqlite, table))
        expect(table + '.' + name).not.toMatch(
          /\.\w*(customer|user|actor|workspace|phone|email|wa_id|thread|name|label)/
        );
});

test('nothing that stays for the accounts can hold personal data', () => {
  for (const [table, { accounts }] of Object.entries(plan))
    for (const column of accounts?.columns ?? [])
      expect(table + '.' + column).not.toMatch(
        /\.\w*(customer|user|workspace|phone|email|name|label|concept|detail|address|json|url|(?<!asset_)code|hint|note|memo|reference|message|branch|register)/
      );
});

test('a customer leaves no trace, and nobody else loses anything', async () => {
  const { sqlite, db } = migrated();
  const ana = await person('ana', '15550100001');
  const beto = await person('beto', '15550100002');
  fill(sqlite, ana, beto);
  fill(sqlite, beto, ana);
  const betoOwned = (table: string) =>
    rows(sqlite, table).filter((row) => JSON.stringify(row).includes('-beto'));
  const before = Object.fromEntries(tables(sqlite).map((table) => [table, betoOwned(table)]));

  await eraseCustomer({ db, phone: '+1 (555) 010-0001' });

  for (const table of tables(sqlite)) {
    if (plan[table]?.nobody) continue;
    const left = JSON.stringify(rows(sqlite, table));
    for (const trace of [ana.customerId, ana.workspaceId, 'mark-of-ana', 'ana@'])
      expect(left, `${table} still holds ${trace}`).not.toContain(trace);
    if (plan[table]?.theirWords) {
      expect(betoOwned(table), table).toEqual(before[table]!);
      continue;
    }
    expect(left, `${table} still holds the number`).not.toContain(ana.phone);
    const kept = betoOwned(table);
    if (table === 'nearby_meetings') {
      expect(kept).toEqual([]);
      continue;
    }
    expect(kept, table).toHaveLength(before[table]!.length);
    kept.forEach((row, index) => {
      for (const [column, value] of Object.entries(before[table]![index]!)) {
        if (typeof value === 'string' && [ana.customerId, ana.phone].includes(value)) continue;
        if (/^(counterparty_label|recipient_display_name)$/.test(column)) continue;
        if (table === 'split_seats' && column === 'name') {
          expect(row[column]).toBe('•••');
          continue;
        }
        expect(row[column], `${table}.${column}`).toEqual(value);
      }
    });
  }
});

test('sales, transfers and links keep their amounts without the person', async () => {
  const { sqlite, db } = migrated();
  const ana = await person('ana', '15550100001');
  const beto = await person('beto', '15550100002');
  fill(sqlite, ana, beto);
  const accounts = Object.keys(plan).filter((table) => plan[table]!.accounts);
  expect(accounts.sort()).toEqual([
    'anchor_sessions',
    'claimable_payment_links',
    'merchant_charges',
    'remittance_settlements',
    'treasury_transfers',
  ]);
  const before = accounts.map((table) => rows(sqlite, table)[0]!);
  await eraseCustomer({ db, phone: ana.phone });
  accounts.forEach((table, index) => {
    const after = rows(sqlite, table);
    expect(after).toHaveLength(1);
    for (const column of plan[table]!.accounts!.columns) {
      expect(before[index]).toHaveProperty(column);
      expect(after[0]![column], `${table}.${column}`).toEqual(before[index]![column]!);
    }
  });
  const sale = rows(sqlite, 'merchant_charges')[0]!;
  expect(sale['merchant_customer_id']).toStartWith('erased_');
  expect(sale['payer_customer_id']).toBeNull();
});

test('a sale or link that nobody paid is not kept', async () => {
  const { sqlite, db } = migrated();
  const ana = await person('ana', '15550100001');
  fill(sqlite, ana, await person('beto', '15550100002'));
  sqlite.exec(`UPDATE merchant_charges SET status='open', tx_hash=NULL, paid_at=NULL;
    UPDATE claimable_payment_links SET status='open', tx_hash=NULL, claim_tx_hash=NULL`);
  await eraseCustomer({ db, phone: ana.phone });
  expect(rows(sqlite, 'merchant_charges')).toEqual([]);
  expect(rows(sqlite, 'claimable_payment_links')).toEqual([]);
});

async function paidRequest() {
  const { d1, sqlite } = createSqliteBackedD1Shim();
  await ensureD1Schema(d1);
  const store = createD1HarnessStore(d1);
  const payment = await request({ store });
  expect((await payment.approve()).status).toBe(202);
  return {
    sqlite,
    store,
    db: database(sqlite),
    async confirm() {
      payment.node.include(payment.lastSent());
      await payment.watcher.fire();
      expect(await payment.status()).toEqual({ payment: 'approved', request: 'claimed' });
    },
  };
}

test('the person who was paid is taken out of the payer’s record of a real payment', async () => {
  const { sqlite, store, db, confirm } = await paidRequest();
  await confirm();
  expect(dump(sqlite)).toContain('Beto');

  await eraseCustomer({ db, phone: '15550100002' });

  expect(dump(sqlite)).not.toMatch(/beto|15550100002/i);
  const session = await store.getWalletApprovalSession('pay_dinner');
  expect(session?.recipientDisplayName).toBe('•••');
  expect(session?.executionResult).toMatchObject({
    status: 'approved',
    settlement: { sendAmountCents: 2_500, metadata: { recipientName: '•••' } },
  });
  const [settlement] = rows(sqlite, 'remittance_settlements');
  expect(settlement).toMatchObject({
    customer_id: 'ana',
    send_amount_cents: 2_500,
    status: 'paid',
  });
  const history = rows(sqlite, 'wallet_cashflow_events');
  expect(history).toHaveLength(1);
  expect(history[0]).toMatchObject({
    customer_id: 'ana',
    amount_display_cents: 2_500,
    counterparty_label: null,
    counterparty_address: null,
  });
});

test('the person who paid is taken out of the other one’s record of a real payment', async () => {
  const { sqlite, db, confirm } = await paidRequest();
  await confirm();
  await eraseCustomer({ db, phone: '15550100001' });
  expect(dump(sqlite)).not.toMatch(/\bana\b|ws_ana|15550100001/i);
  expect(rows(sqlite, 'wallet_cashflow_events')).toMatchObject([
    { customer_id: 'beto', amount_display_cents: 2_500, counterparty_label: null },
  ]);
  expect(rows(sqlite, 'remittance_settlements')).toMatchObject([
    { send_amount_cents: 2_500, status: 'paid', metadata_json: '{}' },
  ]);
  expect(rows(sqlite, 'claimable_payment_links')).toMatchObject([
    { sender_customer_id: 'beto', claimed_by_customer_id: null, status: 'claimed' },
  ]);
});

test('a name that is also an ordinary word does not damage other people’s records', async () => {
  const { sqlite, store, db, confirm } = await paidRequest();
  sqlite.exec("UPDATE customer_wallets SET display_name='approved' WHERE customer_id='beto'");
  await confirm();
  await eraseCustomer({ db, phone: '15550100002' });
  expect((await store.getWalletApprovalSession('pay_dinner'))?.executionResult?.['status']).toBe(
    'approved'
  );
});

/** Something that another customer's records say about this one. */
function mention(sqlite: Database, whose: Person, metadata: object) {
  insert(sqlite, 'audit_events', {
    id: 'aud_1',
    workspace_id: whose.workspaceId,
    category: 'payment',
    action: 'sent',
    target_type: 'payment',
    target_id: 'pay_1',
    metadata_json: JSON.stringify(metadata),
    created_at: earlier,
  });
}

test('only the number and email of this customer go, not longer ones that contain them', async () => {
  const { sqlite, db } = migrated();
  const ana = await person('ana', '15550100001');
  const beto = await person('beto', '15550100002');
  fill(sqlite, ana, beto);
  mention(sqlite, beto, {
    amountMinor: `9${ana.phone}00`,
    to: `+${ana.phone}`,
    title: 'Wrote to ana@example.com and diana@example.com',
  });
  await eraseCustomer({ db, phone: ana.phone });
  const [event] = rows(sqlite, 'audit_events');
  expect(JSON.parse(String(event!['metadata_json']))).toEqual({
    amountMinor: `9${ana.phone}00`,
    to: '•••',
    title: 'Wrote to ••• and diana@example.com',
  });
});

test('an answer that was stored for someone else goes when it names the customer', async () => {
  const { sqlite, db } = migrated();
  const ana = await person('ana', '15550100001');
  const beto = await person('beto', '15550100002');
  fill(sqlite, ana, beto);
  const stored = (id: string, text: string) =>
    insert(sqlite, 'mcp_stashes', {
      stash_id: id,
      workspace_id: beto.workspaceId,
      actor_id: beto.customerId,
      tool_name: 'execute_read',
      total_bytes: text.length,
      payload_text: text,
      expires_at: later,
      created_at: earlier,
    });
  stored('about_ana', 'x'.repeat(200_000) + ana.phone);
  stored('about_nobody', 'x');
  await eraseCustomer({ db, phone: ana.phone });
  expect(rows(sqlite, 'mcp_stashes')).toMatchObject([{ stash_id: 'about_nobody' }]);
});

test('looking changes nothing and counts what would go', async () => {
  const { sqlite, db } = migrated();
  const ana = await person('ana', '15550100001');
  fill(sqlite, ana, await person('beto', '15550100002'));
  const before = dump(sqlite);
  const found = await findCustomer(db, ana.phone);
  expect(dump(sqlite)).toBe(before);
  expect(found.waiting).toEqual([]);
  expect(found.tables).toContainEqual({
    table: 'customer_wallets',
    erased: 1,
    kept: 0,
    changed: 0,
    left: 0,
  });
  expect(found.tables).toContainEqual({
    table: 'merchant_charges',
    erased: 0,
    kept: 1,
    changed: 0,
    left: 0,
  });
});

test('a second run finds nothing more to erase', async () => {
  const { sqlite, db } = migrated();
  const ana = await person('ana', '15550100001');
  const beto = await person('beto', '15550100002');
  fill(sqlite, ana, beto);
  fill(sqlite, beto, ana);
  await eraseCustomer({ db, phone: ana.phone });
  const after = dump(sqlite);
  const found = await findCustomer(db, ana.phone);
  expect(found.tables).toEqual([
    { table: 'wallet_guardians', erased: 0, kept: 0, changed: 0, left: 1 },
  ]);
  await eraseCustomer({ db, phone: ana.phone });
  expect(dump(sqlite)).toBe(after);
});

test('what other people saved or wrote themselves stays, and is reported', async () => {
  const { sqlite, db } = migrated();
  const ana = await person('ana', '15550100001');
  const beto = await person('beto', '15550100002');
  fill(sqlite, ana, beto);
  const contact = {
    id: 'contact_1',
    workspace_id: beto.workspaceId,
    customer_id: beto.customerId,
    phone: ana.phone,
    name: 'Anita',
    updated_at: earlier,
  };
  insert(sqlite, 'wallet_contacts', contact);
  const guardian = {
    id: 'grd_1',
    customer_id: beto.customerId,
    guardian_label: 'Anita',
    guardian_wa_id: ana.phone,
    signer_key: 'signer',
    created_at: earlier,
    updated_at: earlier,
  };
  insert(sqlite, 'wallet_guardians', guardian);
  const { tables: found } = await findCustomer(db, ana.phone);
  expect(found.find((entry) => entry.table === 'wallet_contacts')).toMatchObject({ left: 1 });
  expect(found.find((entry) => entry.table === 'wallet_guardians')).toMatchObject({ left: 1 });
  await eraseCustomer({ db, phone: ana.phone });
  expect(rows(sqlite, 'wallet_contacts')).toEqual([contact]);
  expect(rows(sqlite, 'wallet_guardians')).toMatchObject([guardian]);
});

const wait: [string, (sqlite: Database, ana: Person, beto: Person) => void][] = [
  [
    'their payment is still being confirmed',
    (sqlite) =>
      sqlite.exec(
        `UPDATE wallet_approval_sessions SET execution_result_json='{"status":"submitted"}'`
      ),
  ],
  [
    'someone else could still approve a payment to them',
    (sqlite, ana, beto) =>
      sqlite.exec(`UPDATE wallet_approval_sessions SET customer_id='${beto.customerId}',
        workspace_id='${beto.workspaceId}', execution_result_json=NULL, consumed_at=NULL,
        expires_at='${later}', prepared_json='{"intent":{"beneficiaryId":"${ana.customerId}"}}'`),
  ],
  [
    'their money waits behind a link',
    (sqlite) => sqlite.exec("UPDATE claimable_payment_links SET status='funded'"),
  ],
  [
    'a link holds money for them',
    (sqlite, ana, beto) =>
      sqlite.exec(`UPDATE claimable_payment_links SET status='funded', recipient_hint='${ana.phone}',
        sender_customer_id='${beto.customerId}', workspace_id='${beto.workspaceId}'`),
  ],
  [
    'they still owe a refund',
    (sqlite) => sqlite.exec("UPDATE merchant_charges SET status='refund_pending'"),
  ],
  [
    'cash is on its way',
    (sqlite) => sqlite.exec("UPDATE anchor_sessions SET status='pending_anchor'"),
  ],
  [
    'money is between two networks',
    (sqlite) => sqlite.exec("UPDATE treasury_transfers SET status='attesting_or_verifying'"),
  ],
  [
    'a conversion has not finished',
    (sqlite) =>
      sqlite.exec(
        "UPDATE fx_conversions SET payload_json=json_set(payload_json,'$.status','fx_submitted')"
      ),
  ],
  [
    'a payout has not arrived',
    (sqlite) => sqlite.exec("UPDATE remittance_settlements SET status='anchor_pending'"),
  ],
];

test.each(wait)('nothing is erased while %s', async (_, change) => {
  const { sqlite, db } = migrated();
  const ana = await person('ana', '15550100001');
  const beto = await person('beto', '15550100002');
  fill(sqlite, ana, beto);
  change(sqlite, ana, beto);
  const before = dump(sqlite);
  expect((await findCustomer(db, ana.phone)).waiting).toHaveLength(1);
  await expect(eraseCustomer({ db, phone: ana.phone })).rejects.toThrow('still on its way');
  expect(dump(sqlite)).toBe(before);
});

test.each([
  ['an account still holds money', async () => ['3.00 EURC'], '3.00 EURC'],
  [
    'a balance cannot be read',
    async () => {
      throw new Error('the node is down');
    },
    'could not be read',
  ],
])('nothing is erased while %s, on any network', async (_, second, reason) => {
  const { sqlite, db } = migrated();
  const ana = await person('ana', '15550100001');
  fill(sqlite, ana, await person('beto', '15550100002'));
  const before = dump(sqlite);
  const asked: string[] = [];
  const forgotten: unknown[] = [];
  await expect(
    eraseCustomer({
      db,
      phone: ana.phone,
      forget: async (scope) => forgotten.push(scope),
      async money({ network, address }) {
        asked.push(address);
        return network.includes('arc') ? second() : [];
      },
    })
  ).rejects.toThrow(reason);
  expect(asked).toEqual(['CANA', 'mark-of-ana-customer_wallets-arc_address']);
  expect(forgotten).toEqual([]);
  expect(dump(sqlite)).toBe(before);
});

const smartAccount = 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S';
test('money counts wherever it is, apart from what is too little to send', async () => {
  const stellar = { network: 'stellar-testnet', address: smartAccount };
  const read = (liquid: bigint, shares: bigint) =>
    readMoney(stellar, savingsRpc({ liquid, shares }));
  expect(await read(123_000_000n, 50_000_000n)).toEqual(['12.30 USDC', '5.00 USDC in DeFindex']);
  expect(await read(99_999n, 99_999n)).toEqual([]);
  const down = Object.assign(async () => new Response(null, { status: 503 }), {
    preconnect() {},
  });
  await expect(readMoney(stellar, down)).rejects.toThrow();
  const otherSavings = savingsRpc({ shares: 0n, assetContract: smartAccount });
  await expect(readMoney(stellar, otherSavings)).rejects.toThrow('DeFindex');
});

test('money on the second network counts too', async () => {
  const arc = { network: 'arc-testnet', address: '0x' + '12'.repeat(20) };
  const node = (answer: (token: string) => string) =>
    Object.assign(
      async (_: RequestInfo | URL, init?: RequestInit) => {
        const { method, params } = JSON.parse(String(init?.body));
        const result = method === 'eth_chainId' ? '0x4cef52' : answer(params[0].to.toLowerCase());
        return Response.json({ jsonrpc: '2.0', id: 1, result });
      },
      { preconnect() {} }
    );
  const word = (amount: number) => '0x' + amount.toString(16).padStart(64, '0');
  const usdc = EVM_PINNED_CONTRACTS.networks['arc-testnet'].usdcAddress.toLowerCase();
  const holding = (amount: number) => node((token) => word(token === usdc ? amount : 0));
  expect(await readMoney(arc, holding(2_500_000))).toEqual(['2.50 USDC']);
  expect(await readMoney(arc, holding(9_999))).toEqual([]);
  await expect(
    readMoney(
      arc,
      node((token) => (token === usdc ? word(0) : '0x'))
    )
  ).rejects.toThrow();
  await expect(readMoney({ ...arc, network: 'somewhere' }, holding(0))).rejects.toThrow(
    'somewhere'
  );
});

test('a cash session that nobody used does not hold up a deletion', async () => {
  const { sqlite, db } = migrated();
  const ana = await person('ana', '15550100001');
  fill(sqlite, ana, await person('beto', '15550100002'));
  sqlite.exec(`UPDATE anchor_sessions SET status='interactive_ready', stellar_tx_hash=NULL,
    expires_at='${earlier}'`);
  await eraseCustomer({ db, phone: ana.phone });
  expect(rows(sqlite, 'anchor_sessions')).toEqual([]);
});

test.each([
  [
    'a payment that starts',
    `UPDATE wallet_approval_sessions SET execution_result_json='{"status":"executing"}'`,
  ],
  [
    'someone else’s record that changes',
    `UPDATE audit_events SET metadata_json='{"title":"Paid Ana again"}' WHERE id='aud_1'`,
  ],
])('%s at the last moment stops the deletion', async (_, change) => {
  const { sqlite, db } = migrated();
  const ana = await person('ana', '15550100001');
  const beto = await person('beto', '15550100002');
  fill(sqlite, ana, beto);
  mention(sqlite, beto, { to: ana.phone });
  let before = '';
  const racing: CustomerDatabase = {
    read: db.read,
    async write(statements) {
      sqlite.exec(change);
      before = dump(sqlite);
      await db.write(statements);
    },
  };
  await expect(eraseCustomer({ db: racing, phone: ana.phone })).rejects.toThrow(
    'nothing was erased'
  );
  expect(dump(sqlite)).toBe(before);
});

test('an erase that went through counts, even when the answer got lost', async () => {
  const { sqlite, db } = migrated();
  const ana = await person('ana', '15550100001');
  fill(sqlite, ana, await person('beto', '15550100002'));
  const lossy: CustomerDatabase = {
    read: db.read,
    async write(statements) {
      await db.write(statements);
      throw new Error('connection lost');
    },
  };
  await eraseCustomer({ db: lossy, phone: ana.phone });
  expect(rows(sqlite, 'customer_wallets')).toEqual([]);
});

test('a table that nobody thought about stops the command', async () => {
  const { sqlite, db } = migrated();
  sqlite.exec('CREATE TABLE loyalty_cards (id TEXT PRIMARY KEY, customer_id TEXT NOT NULL)');
  await expect(findCustomer(db, '15550100001')).rejects.toThrow('loyalty_cards');
});

test('a workspace that other people use too is not touched', async () => {
  const { sqlite, db } = migrated();
  const ana = await person('ana', '15550100001');
  fill(sqlite, ana, await person('beto', '15550100002'));
  insert(sqlite, 'workspace_members', {
    id: 'wm_2',
    workspace_id: ana.workspaceId,
    user_id: 'usr_other',
    role: 'member',
    created_at: earlier,
  });
  const before = dump(sqlite);
  await expect(eraseCustomer({ db, phone: ana.phone })).rejects.toThrow('someone else');
  expect(dump(sqlite)).toBe(before);
});

test('memories go first, and a deletion stops when they cannot be reached', async () => {
  const { sqlite, db } = migrated();
  const ana = await person('ana', '15550100001');
  fill(sqlite, ana, await person('beto', '15550100002'));
  const before = dump(sqlite);
  await expect(
    eraseCustomer({
      db,
      phone: ana.phone,
      forget: async () => {
        throw new Error('memory is down');
      },
    })
  ).rejects.toThrow('memory is down');
  expect(dump(sqlite)).toBe(before);

  const forgotten: unknown[] = [];
  await eraseCustomer({
    db,
    phone: ana.phone,
    async forget(scope) {
      expect(dump(sqlite)).toBe(before);
      forgotten.push(scope);
    },
  });
  expect(forgotten).toEqual([
    { kind: 'personal', user_id: ana.customerId },
    { kind: 'workspace', workspace_id: ana.workspaceId },
  ]);
});

test('a number that is not complete is refused', async () => {
  await expect(findCustomer(migrated().db, '555')).rejects.toThrow('country code');
});

test('the command looks at the local database unless it is told otherwise', () => {
  expect(readArguments(['15550100001'])).toEqual({
    phone: '15550100001',
    remote: false,
    erase: false,
  });
  expect(readArguments(['--remote', '15550100001'])).toMatchObject({ remote: true, erase: false });
  expect(readArguments(['15550100001', '--delete'])).toMatchObject({ remote: false, erase: true });
  for (const unclear of [
    [],
    ['--delete'],
    ['15550100001', '--delte'],
    ['15550100001', '15550100002', '--delete'],
  ])
    expect(() => readArguments(unclear)).toThrow('Usage');
});
