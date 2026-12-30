import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { addressedPhone } from '../apps/api/src/approval/claims';
import { stellarRpcOptions } from '../apps/api/src/chain-config';
import { getCanonicalArcRegistry, isStableFxAsset } from '../apps/api/src/fx/stablefx/registry';
import { walletIdentity } from '../apps/api/src/wallet/identity';
import { OPEN_APPROVAL_SQL, OPEN_CLAIM_SQL } from '../packages/db/src/schema';
import {
  buildRustScopeKey,
  createRustMemoryClient,
  type RustScopeKey,
} from '../packages/intelligence/src/rust-memory-client';
import type { WalletAccountRecord } from '../packages/wallet-core/src';
import { readArcMulticurrencyBalances } from '../packages/wallet-evm/src';
import {
  createStellarWalletAdapter,
  getStellarNetworkContracts,
  listStellarYieldVaults,
  readStellarVaultBalance,
} from '../packages/wallet-stellar/src';

type Row = Record<string, unknown>;

export interface CustomerDatabase {
  /** Runs each statement and returns its rows. */
  read(statements: readonly string[]): Promise<Row[][]>;
  /** Every statement takes effect, or none does. */
  write(statements: readonly string[]): Promise<void>;
}

interface Account {
  readonly network: string;
  readonly address: string;
}

interface Customer {
  readonly customerId: string;
  readonly people: readonly string[];
  /** Workspaces that nobody else uses. */
  readonly workspaces: readonly string[];
  readonly phone: string;
  readonly emails: readonly string[];
  readonly names: readonly string[];
  readonly wallets: readonly Account[];
  readonly identityChecks: readonly string[];
}

type Where = (customer: Customer) => string;

interface Rule {
  /** The rows that belong to the customer. They are deleted. */
  readonly own?: Where;
  /** Their rows that stay because money moved, and the only fields that stay in them. */
  readonly accounts?: { readonly when: string; readonly columns: readonly string[] };
  /** Rows whose money has not arrived. Nothing is erased while one names the customer. */
  readonly waiting?: Where;
  /** The field that names the one person a row is about. It is hidden whatever it says. */
  readonly person?: string;
  /** The transaction that a row records, for rows that hold a name and no id. */
  readonly transaction?: string;
  /** What other people saved or wrote themselves. Their rows are left alone. */
  readonly theirWords?: true;
  /** Why no row can name a customer. */
  readonly nobody?: string;
}

const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;
const list = (values: readonly string[]) => `(${values.map(quote).join(', ')})`;
const unique = (values: readonly unknown[]) => [
  ...new Set(values.filter((value): value is string => typeof value === 'string' && value !== '')),
];

/** Everything that identifies the customer, apart from the name. */
const traces = ({ people, workspaces, phone, emails, wallets }: Customer) => [
  ...people,
  ...workspaces,
  phone,
  ...emails,
  ...wallets.map(({ address }) => address),
];
const by =
  (...columns: string[]): Where =>
  (customer) => {
    const known = list([...traces(customer), '+' + customer.phone]);
    return columns.map((column) => `${column} IN ${known}`).join(' OR ');
  };
const containing =
  (column: string): Where =>
  (customer) =>
    traces(customer)
      .map((trace) => `instr(lower(${column}), ${quote(trace.toLowerCase())}) > 0`)
      .join(' OR ');
const either =
  (...rules: Where[]): Where =>
  (customer) =>
    rules.map((rule) => rule(customer)).join(' OR ');
const during =
  (condition: string): Where =>
  () =>
    condition;
const present = () => quote(new Date().toISOString());
const keep = (when: string, columns: string) => ({ when, columns: columns.split(/\s+/) });

const publicFacts = 'What a public network confirmed. It names transactions, not people.';
const sealed = 'Kept under a one-way hash and encrypted or priced only. No field says whose it is.';

/**
 * What happens to a customer in every table. The command refuses to run on a database with a table
 * that is missing here, and a test fails first.
 */
export const plan: Readonly<Record<string, Rule>> = {
  anchor_sessions: {
    own: by('workspace_id', 'customer_id'),
    accounts: keep(
      'stellar_tx_hash IS NOT NULL',
      `network anchor_domain kind asset_code amount_cents status stellar_tx_hash expires_at
        created_at updated_at`
    ),
    waiting: () => `status NOT IN ('completed', 'reversed', 'expired', 'error', 'no_market',
      'too_small', 'too_large', 'canceled', 'cancelled', 'refunded')
      AND NOT (stellar_tx_hash IS NULL AND expires_at <= ${present()} AND status IN ('initiated',
      'incomplete', 'interactive_ready', 'pending_user_transfer_start', 'pending_instructions',
      'pending_approval', 'memo_unsupported'))`,
  },
  approval_intents: { own: by('workspace_id', 'user_id') },
  audit_events: { own: by('workspace_id') },
  beneficiaries: { own: by('workspace_id', 'customer_id'), theirWords: true },
  chain_receipts: { nobody: publicFacts },
  channel_identities: { own: by('workspace_id', 'user_id', 'external_user_id') },
  channel_otps: { own: by('external_user_id', 'email') },
  claimable_payment_links: {
    own: by('workspace_id', 'sender_customer_id'),
    accounts: keep(
      'tx_hash IS NOT NULL OR claim_tx_hash IS NOT NULL',
      `kind asset_code amount_cents currency escrow_mode onchain_escrow_id status tx_hash
        claim_tx_hash expires_at created_at updated_at`
    ),
    waiting: during(`status IN ('funded', 'paying') OR ${OPEN_CLAIM_SQL}`),
  },
  customer_compliance: { own: by('customer_id') },
  customer_wallets: { own: by('workspace_id', 'customer_id', 'whatsapp_user_id') },
  fx_conversions: {
    own: ({ wallets }) =>
      ['stellarWalletAddress', 'arcWalletAddress']
        .map(
          (field) =>
            `lower(json_extract(payload_json, '$.${field}')) IN ${list(wallets.map(({ address }) => address.toLowerCase()))}`
        )
        .join(' OR '),
    waiting: during(`json_extract(payload_json, '$.status') IN ('source_leg_submitted',
      'attestation_pending', 'bridge_attested', 'mint_submitting', 'mint_submitted',
      'destination_minted', 'fx_submitting', 'fx_submitted', 'fx_settled', 'failed_recoverable',
      'requires_review')`),
  },
  fx_principal_quotes: { nobody: sealed },
  fx_rate_alerts: { own: by('workspace_id', 'customer_id', 'whatsapp_user_id') },
  inbound_deposits: { own: by('workspace_id', 'customer_id') },
  mcp_loop_state: { own: containing('session_key') },
  // Answers stored for a short time. One that names the customer goes, whoever asked for it.
  mcp_stashes: { own: either(by('workspace_id', 'actor_id'), containing('payload_text')) },
  mcp_tokens: { own: by('workspace_id', 'actor_id') },
  merchant_charges: {
    own: by('workspace_id', 'merchant_customer_id'),
    accounts: keep(
      'tx_hash IS NOT NULL OR paid_at IS NOT NULL',
      `mode currency amount_cents fixed_amount status paid_amount_cents tx_hash settlement_day_iso
        refund_tx_hash created_at updated_at paid_at cancelled_at refunded_at`
    ),
    waiting: during("status IN ('processing', 'refund_pending')"),
  },
  merchant_report_schedules: { own: by('workspace_id') },
  merchant_webhooks: { own: by('workspace_id', 'merchant_customer_id') },
  nearby_meetings: { own: by('receiver_customer_id', 'sender_customer_id') },
  ops_items: { own: by('workspace_id', 'created_by_user_id') },
  pending_approvals: { own: by('workspace_id', 'created_by_user_id') },
  referrals: { own: by('workspace_id', 'referrer_customer_id') },
  remittance_settlements: {
    own: by('workspace_id', 'customer_id'),
    accounts: keep(
      'wallet_tx_hash IS NOT NULL',
      `corridor delivery_rail send_currency receive_currency send_amount_cents fee_cents
        receive_amount_cents fx_rate source_chain wallet_tx_hash status created_at updated_at`
    ),
    waiting: during("status IN ('wallet_submitted', 'fx_converted', 'anchor_pending')"),
    transaction: 'wallet_tx_hash',
  },
  session_delegations: { own: by('workspace_id', 'customer_id') },
  // A shared bill goes with its host and everyone at its table. A guest only leaves their seat.
  split_seats: {
    own: (customer) =>
      `split_id IN (SELECT id FROM splits WHERE ${by('host_customer_id')(customer)})`,
    person: 'name',
  },
  splits: { own: by('host_customer_id') },
  stellar_fee_payer_turns: { nobody: 'The accounts that pay the network fees. They are ours.' },
  stellar_receipt_bindings: { nobody: publicFacts },
  test_money: { own: by('customer_id') },
  treasury_policies: { own: by('workspace_id', 'customer_id') },
  treasury_transfers: {
    own: by('workspace_id', 'customer_id'),
    accounts: keep(
      'source_tx_hash IS NOT NULL',
      `rail status source_chain destination_chain asset is_own_treasury_rebalance
        amount_source_minor expected_destination_minor actual_destination_minor amount_usd_cents
        bridge_fee_usd_cents native_gas_fee_minor source_tx_hash destination_tx_hash
        quote_expires_at created_at updated_at completed_at`
    ),
    waiting: during(`status IN ('source_submitted', 'awaiting_l1_finality',
      'attesting_or_verifying', 'destination_pending_relay', 'failed_stranded')`),
  },
  users: { own: by('id') },
  wallet_approval_sessions: {
    own: by('workspace_id', 'customer_id'),
    waiting: (customer) => `${OPEN_APPROVAL_SQL} OR (consumed_at IS NULL
      AND expires_at > ${present()} AND customer_id NOT IN ${list(customer.people)})`,
    transaction: "json_extract(execution_result_json, '$.txHash')",
  },
  wallet_browser_sessions: { own: by('customer_id') },
  wallet_cashflow_events: { own: by('workspace_id', 'customer_id'), transaction: 'tx_hash' },
  wallet_cashflow_inclusions: { nobody: publicFacts },
  wallet_cashflow_removals: { nobody: publicFacts },
  wallet_commands: { nobody: sealed },
  wallet_contacts: { own: by('workspace_id', 'customer_id'), theirWords: true },
  wallet_guardians: { own: by('customer_id'), theirWords: true },
  wallet_profile_images: { own: by('customer_id') },
  wallet_quotes: { nobody: sealed },
  wallet_verification_links: { own: by('customer_id') },
  whatsapp_replay: { nobody: sealed },
  whatsapp_turn_history: { own: by('workspace_id', 'channel_thread_id'), theirWords: true },
  whatsapp_usage: { nobody: 'Counts under a one-way hash. They are deleted after they reset.' },
  workspace_members: { own: by('workspace_id', 'user_id') },
  workspaces: { own: by('id') },
  yield_positions: { own: by('customer_id') },
};

interface Column {
  readonly name: string;
  readonly text: boolean;
  readonly required: boolean;
  readonly key: boolean;
  readonly fallback: string | null;
}

async function readSchema(db: CustomerDatabase) {
  const [found = []] = await db.read([
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite~_%' ESCAPE '~'
      AND name NOT LIKE '~_cf~_%' ESCAPE '~' AND name <> 'd1_migrations' ORDER BY name`,
  ]);
  const tables = found.map((row) => String(row['name']));
  const unknown = tables.filter((table) => !plan[table]);
  if (unknown.length)
    throw new Error(
      `Nobody has decided what happens to a customer in ${unknown.join(', ')}. Add it to the plan in scripts/erase-customer.ts first.`
    );
  const columns = await db.read(tables.map((table) => `PRAGMA table_info(${table})`));
  return tables.map((table, index) => ({
    table,
    fields: (columns[index] ?? []).map((row): Column => ({
      name: String(row['name']),
      text: !/^(INTEGER|REAL|BLOB)$/i.test(String(row['type'])),
      required: row['notnull'] === 1,
      key: row['pk'] !== 0,
      fallback: typeof row['dflt_value'] === 'string' ? row['dflt_value'] : null,
    })),
  }));
}

/** What a wallet without a name is called in these tables. */
const UNNAMED = 'Pasillo';

async function identify(db: CustomerDatabase, input: string): Promise<Customer> {
  const phone = addressedPhone(input);
  if (!phone) throw new Error('Write the whole WhatsApp number, with its country code.');
  const own = await walletIdentity(phone);
  const known = list([phone, '+' + phone, own.customerId]);
  const [wallets = [], identities = []] = await db.read([
    `SELECT customer_id, workspace_id, display_name, stellar_network, stellar_address, arc_network,
      arc_address FROM customer_wallets WHERE customer_id IN ${known} OR whatsapp_user_id IN ${known}`,
    `SELECT user_id, workspace_id, display_name FROM channel_identities
      WHERE user_id IN ${known} OR external_user_id IN ${known}`,
  ]);
  const people = unique([
    own.customerId,
    ...wallets.map((row) => row['customer_id']),
    ...identities.map((row) => row['user_id']),
  ]);
  const [members = [], users = [], checks = []] = await db.read([
    `SELECT workspace_id FROM workspace_members WHERE user_id IN ${list(people)}`,
    `SELECT email, display_name FROM users WHERE id IN ${list(people)}`,
    `SELECT full_name, didit_session_id FROM customer_compliance WHERE customer_id IN ${list(people)}`,
  ]);
  const workspaces = unique([
    own.workspaceId,
    ...[...wallets, ...identities, ...members].map((row) => row['workspace_id']),
  ]);
  const shared = await db.read([
    `SELECT workspace_id FROM workspace_members
      WHERE workspace_id IN ${list(workspaces)} AND user_id NOT IN ${list(people)}`,
    `SELECT workspace_id FROM customer_wallets
      WHERE workspace_id IN ${list(workspaces)} AND customer_id NOT IN ${list(people)}`,
    `SELECT workspace_id FROM channel_identities
      WHERE (workspace_id IN ${list(workspaces)} AND user_id NOT IN ${list(people)})
      OR (user_id IN ${list(people)} AND external_user_id NOT IN ${known})`,
  ]);
  const [someone] = shared.flat();
  if (someone)
    throw new Error(
      `Workspace ${String(someone['workspace_id'])} is also used by someone else or by another number. Separate them first.`
    );
  return {
    customerId: own.customerId,
    people,
    workspaces,
    phone,
    emails: unique(users.map((row) => row['email'])),
    names: unique([
      ...[...wallets, ...identities, ...users].map((row) => row['display_name']),
      ...checks.map((row) => row['full_name']),
    ])
      .map((name) => name.trim())
      .filter((name) => name.length > 1 && name !== UNNAMED),
    wallets: wallets.flatMap((row) =>
      (['stellar', 'arc'] as const).flatMap((chain) =>
        row[chain + '_address']
          ? { network: String(row[chain + '_network']), address: String(row[chain + '_address']) }
          : []
      )
    ),
    identityChecks: unique(checks.map((row) => row['didit_session_id'])),
  };
}

const HIDDEN = '•••';
const otherSide = /^(recipient|counterparty|payer|guardian)(display)?(name|label)$/;
const wording = /(name|label|hint|note|title|summary|text|concept|description|message|body)$/;
const plain = (field: string) => field.toLowerCase().replaceAll('_', '');

/** Matches whole words only, so a value inside a longer one is left alone. */
function whole(values: readonly string[]) {
  const words = [...values]
    .sort((a, b) => b.length - a.length)
    .map((value) => value.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&'));
  return new RegExp(`(?<![\\p{L}\\p{N}_])(?:${words.join('|')})(?![\\p{L}\\p{N}_])`, 'gu');
}

/** Rewrites one field of another person's record without this customer. */
function remover(customer: Customer) {
  const token = 'erased_' + crypto.randomUUID().replaceAll('-', '');
  const id = whole([...customer.people, ...customer.workspaces]);
  const contact = whole([customer.phone, ...customer.emails]);
  const name = customer.names.length ? whole(customer.names) : null;
  const all = new Set([...traces(customer), '+' + customer.phone]);
  // A wallet address inside the details of a payment stays. The network published it.
  const without = (text: string) =>
    text
      .replaceAll('+' + customer.phone, customer.phone)
      .replace(id, token)
      .replace(contact, HIDDEN);
  const clean = (field: string, value: unknown): unknown => {
    if (Array.isArray(value)) return value.map((item) => clean(field, item));
    if (value && typeof value === 'object')
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [without(key), clean(key, item)])
      );
    if (typeof value !== 'string' || !value) return value;
    if (otherSide.test(plain(field))) return HIDDEN;
    // A name is only looked for where one is written, so that a customer called "paid" cannot
    // change the state of someone's payment.
    return name && wording.test(plain(field))
      ? without(value).replace(name, HIDDEN)
      : without(value);
  };
  return ({ name: column, required }: Column, value: string) => {
    if (all.has(value)) return required ? token : null;
    if (!required && otherSide.test(plain(column))) return null;
    if (!/^\s*[[{]/.test(value)) return clean(column, value) as string;
    try {
      const parsed: unknown = JSON.parse(value);
      const next = JSON.stringify(clean(column, parsed));
      return next === JSON.stringify(parsed) ? value : next;
    } catch {
      return clean(column, value) as string;
    }
  };
}

interface Found {
  readonly customer: Customer;
  readonly tables: readonly {
    table: string;
    /** Rows that go. */
    erased: number;
    /** Rows that stay for the accounts, without the person. */
    kept: number;
    /** Other people's records that name the customer and lose that name. */
    changed: number;
    /** What other people saved or wrote themselves, which stays as it is. */
    left: number;
  }[];
  /** Rows whose money has not arrived. */
  readonly waiting: readonly { table: string; id: string }[];
}

/** Makes the whole write fail when a row matches, because the text is not JSON. */
const refuse = (table: string, column: string, where: string) =>
  `UPDATE ${table} SET ${column} = json('!' || rowid) WHERE ${where}`;

/** Different in every place, so that a unique field stays unique and two rows cannot be linked. */
const meaningless = "'erased_' || lower(hex(randomblob(16)))";

function blank({ name, text, required, key, fallback }: Column) {
  if (key) return meaningless;
  if (!required) return 'NULL';
  if (fallback !== null) return fallback;
  if (!text) return '0';
  return name.endsWith('_json') ? "'{}'" : meaningless;
}

/** The statements for one table. */
function statements(table: string, fields: readonly Column[], customer: Customer) {
  const { own, accounts, waiting, transaction, theirWords } = plan[table]!;
  if (!own) return [];
  const texts = fields.filter(({ text }) => text);
  const names = texts.map(({ name }) => name).join(', ');
  const key = fields.find((field) => field.key)?.name ?? 'rowid';
  const stays = accounts?.when ?? '0';
  // A field that is not listed is emptied, so one that is added later goes by default.
  const emptied = fields.filter(({ name }) => !accounts?.columns.includes(name));
  const source = `(SELECT rowid AS place, *, json_array(${names}) AS everything FROM ${table})`;
  const mine = `(${own(customer)}) IS TRUE`;
  const named = [
    containing('everything')(customer),
    ...(transaction
      ? [
          `lower(${transaction}) IN (SELECT lower(tx_hash) FROM wallet_cashflow_events
            WHERE customer_id IN ${list(customer.people)})`,
        ]
      : []),
  ].join(' OR ');
  const open = waiting
    ? `SELECT place, ${key} AS id FROM ${source}
      WHERE (${mine} OR ${named}) AND (${waiting(customer)})`
    : null;
  return {
    table,
    texts,
    count: `SELECT count(*) AS own, count(*) FILTER (WHERE ${stays}) AS kept
      FROM ${table} WHERE ${mine}`,
    mentions: `SELECT place${theirWords ? '' : ', ' + names} FROM ${source}
      WHERE NOT (${mine}) AND (${named})`,
    open,
    stop: open ? refuse(table, fields[0]!.name, `rowid IN (SELECT place FROM (${open}))`) : null,
    strip: accounts
      ? `UPDATE ${table} SET ${emptied.map((field) => `${field.name} = ${blank(field)}`).join(', ')}
        WHERE ${mine} AND (${stays})`
      : null,
    erase: `DELETE FROM ${table} WHERE ${mine}`,
  };
}

async function inspect(db: CustomerDatabase, customer: Customer) {
  const schema = await readSchema(db);
  const covered = schema.flatMap(({ table, fields }) => statements(table, fields, customer));
  const pending = covered.flatMap(({ table, open }) => (open ? { table, open } : []));
  const results = await db.read([
    ...covered.flatMap(({ count, mentions }) => [count, mentions]),
    ...pending.map(({ open }) => open),
  ]);
  const takeOut = remover(customer);
  const unchanged: string[] = [];
  const edits: string[] = [];
  const tables = covered.flatMap(({ table, texts }, index) => {
    const [total] = results[index * 2] ?? [];
    const mentions = results[index * 2 + 1] ?? [];
    const kept = Number(total?.['kept'] ?? 0);
    const found = { table, erased: Number(total?.['own'] ?? 0) - kept, kept, changed: 0, left: 0 };
    if (plan[table]!.theirWords) found.left = mentions.length;
    else
      for (const row of mentions) {
        const changes = texts.flatMap((column) => {
          const value = row[column.name];
          if (typeof value !== 'string') return [];
          const next = column.name === plan[table]!.person ? HIDDEN : takeOut(column, value);
          return next === value ? [] : { column: column.name, value, next };
        });
        if (!changes[0]) continue;
        found.changed += 1;
        const place = `rowid = ${Number(row['place'])}`;
        const moved = changes.map(({ column, value }) => `${column} IS NOT ${quote(value)}`);
        unchanged.push(refuse(table, changes[0].column, `${place} AND (${moved.join(' OR ')})`));
        const values = changes.map(
          ({ column, next }) => `${column} = ${next === null ? 'NULL' : quote(next)}`
        );
        edits.push(`UPDATE ${table} SET ${values.join(', ')} WHERE ${place}`);
      }
    return found.erased || found.kept || found.changed || found.left ? found : [];
  });
  const waiting = pending.flatMap(({ table }, index) =>
    (results[covered.length * 2 + index] ?? []).map((row) => ({ table, id: String(row['id']) }))
  );
  const found: Found = { customer, tables, waiting };
  return {
    found,
    erase: [
      ...covered.flatMap(({ stop }) => stop ?? []),
      ...unchanged,
      ...edits,
      ...covered.flatMap(({ strip }) => strip ?? []),
      ...covered.map(({ erase }) => erase),
    ],
  };
}

/** Finds what is stored about a customer. It changes nothing. */
export async function findCustomer(db: CustomerDatabase, phone: string): Promise<Found> {
  return (await inspect(db, await identify(db, phone))).found;
}

function amount(asset: string, raw: string, decimals: number) {
  // Less than a cent counts as nothing, because a customer cannot send it.
  const cents = Number(BigInt(raw) / 10n ** BigInt(decimals - 2));
  return cents > 0 ? [`${(cents / 100).toFixed(2)} ${asset}`] : [];
}

/** Lists what an account holds, savings included. It throws when it cannot tell. */
export async function readMoney(
  { network, address }: Account,
  fetchImpl?: typeof fetch
): Promise<readonly string[]> {
  if (network === 'arc-testnet' || network === 'arc-mainnet') {
    const { assetList } = getCanonicalArcRegistry(network === 'arc-mainnet' ? 5042 : 5042002);
    const assets = assetList.filter(({ symbol }) => isStableFxAsset(symbol));
    const balances = await readArcMulticurrencyBalances({
      network,
      ownerAddress: address as `0x${string}`,
      assets,
      requireBalanceResult: true,
      rpcUrl: process.env['ARC_RPC_URL'] || undefined,
      fetchImpl,
    });
    if (balances.length !== assets.length) throw new Error('Some currencies are missing.');
    return balances.flatMap((row) => amount(row.symbol, row.rawAmount, row.decimals));
  }
  if (network !== 'stellar-testnet' && network !== 'stellar-mainnet')
    throw new Error(`Nothing here can read ${network}.`);
  const sorobanRpcUrl = process.env['STELLAR_SOROBAN_RPC_URL'];
  const rpc = stellarRpcOptions(network, sorobanRpcUrl);
  const balances = await createStellarWalletAdapter({ ...rpc, fetchImpl }).getBalances({
    account: { network, address } as WalletAccountRecord,
    includeXlm: true,
  });
  if (!balances.length) throw new Error('The account was not found.');
  const { usdcSac } = getStellarNetworkContracts(network);
  const vaults = listStellarYieldVaults(network).filter((v) => v.assetContractId === usdcSac);
  const savings = await Promise.all(
    vaults.map(async ({ name, asset, contractId: vaultAddress }) => {
      const input = { network, vaultAddress, ownerAddress: address, sorobanRpcUrl, fetchImpl };
      const read = await readStellarVaultBalance(input);
      if (!read.ok) throw new Error(`${name}: ${read.reason}`);
      return amount(`${asset} in ${name}`, read.underlyingRaw, read.decimals);
    })
  );
  return [
    ...balances.flatMap((row) => amount(row.asset, row.rawAmount, row.decimals)),
    ...savings.flat(),
  ];
}

export async function eraseCustomer({
  db,
  phone,
  money,
  forget,
}: {
  db: CustomerDatabase;
  phone: string;
  /** Lists what an account holds. It must throw when it cannot tell. */
  money: (account: Account) => Promise<readonly string[]>;
  /** Erases what the assistant remembers. */
  forget?: (scope: RustScopeKey) => Promise<unknown>;
}): Promise<Found> {
  const customer = await identify(db, phone);
  const { found, erase } = await inspect(db, customer);
  if (found.waiting.length)
    throw new Error(
      `Money is still on its way: ${found.waiting.map(({ table, id }) => table + ' ' + id).join(', ')}. Nothing was erased.`
    );
  for (const account of customer.wallets) {
    const name = `${account.network} ${account.address}`;
    const held = await money(account).catch((error: unknown) => {
      throw new Error(`The balance of ${name} could not be read. Nothing was erased. ${error}`);
    });
    if (held.length)
      throw new Error(
        `${name} still holds ${held.join(', ')}. Nobody could open it afterwards. Nothing was erased.`
      );
  }
  if (forget)
    for (const scope of [
      ...customer.people.map((actorId) =>
        buildRustScopeKey('personal', { actorId, workspaceId: '' })
      ),
      ...customer.workspaces.map((workspaceId) =>
        buildRustScopeKey('workspace', { actorId: '', workspaceId })
      ),
    ])
      await forget(scope);
  // A lost connection reports a failure for a change that went through, so look instead.
  const failure = await db.write(erase).then(
    () => null,
    (error: unknown) => String(error)
  );
  const { found: remaining } = await inspect(db, customer);
  if (remaining.tables.some((entry) => entry.erased || entry.kept || entry.changed))
    throw new Error(
      failure
        ? `The database refused the change, so nothing was erased. A payment or a record may have changed since the check. Run the same command again. ${failure}`
        : 'Something was added during the erase. Run the same command again.'
    );
  return found;
}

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
    // Progress is printed first and can contain brackets. The answer starts on a line of its own.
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

function describe({ customer, tables, waiting }: Found) {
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
