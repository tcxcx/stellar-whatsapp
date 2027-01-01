import type { D1DatabaseLike } from '@stellar-whatsapp/db';
import { OPEN_APPROVAL_SQL, OPEN_CLAIM_SQL } from '@stellar-whatsapp/db';
import { buildRustScopeKey, type RustScopeKey } from '@stellar-whatsapp/intelligence';
import type { WalletAccountRecord } from '@stellar-whatsapp/wallet-core';
import { readArcMulticurrencyBalances } from '@stellar-whatsapp/wallet-evm';
import {
  createStellarWalletAdapter,
  getStellarNetworkContracts,
  listStellarYieldVaults,
  readStellarVaultBalance,
  type StellarNetwork,
  type StellarWalletAdapter,
} from '@stellar-whatsapp/wallet-stellar';
import { addressedPhone } from '../approval/claims';
import { stellarRpcOptions } from '../chain-config';
import { getCanonicalArcRegistry, isStableFxAsset } from '../fx/stablefx/registry';
import { walletIdentity } from './identity';

type Row = Record<string, unknown>;

export interface CustomerDatabase {
  read(statements: readonly string[]): Promise<Row[][]>;
  write(statements: readonly string[]): Promise<void>;
}

export interface CustomerAccount {
  readonly network: string;
  readonly address: string;
}

export interface Customer {
  readonly customerId: string;
  readonly people: readonly string[];
  readonly workspaces: readonly string[];
  readonly phone: string;
  readonly emails: readonly string[];
  readonly names: readonly string[];
  readonly wallets: readonly CustomerAccount[];
  readonly identityChecks: readonly string[];
}

export interface FoundCustomer {
  readonly customer: Customer;
  readonly tables: readonly {
    table: string;
    erased: number;
    kept: number;
    changed: number;
    left: number;
  }[];
  readonly waiting: readonly { table: string; id: string }[];
}

export type DeletionBlockerCode =
  | 'SHARED_WORKSPACE'
  | 'PENDING_ACTIVITY'
  | 'BALANCE_REMAINING'
  | 'BALANCE_UNAVAILABLE'
  | 'MEMORY_UNAVAILABLE';

export type ErasureErrorCode =
  | DeletionBlockerCode
  | 'INVALID_PHONE'
  | 'MEMORY_ERASE_FAILED'
  | 'ERASURE_CONFLICT';

export class CustomerErasureError extends Error {
  constructor(
    readonly code: ErasureErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'CustomerErasureError';
  }
}

export type DeletionWaitingArea = 'payment' | 'link' | 'cash' | 'sale' | 'conversion' | 'treasury';

export type DeletionBlocker =
  | { readonly code: 'SHARED_WORKSPACE' }
  | {
      readonly code: 'PENDING_ACTIVITY';
      readonly count: number;
      readonly areas: readonly DeletionWaitingArea[];
    }
  | { readonly code: 'BALANCE_REMAINING'; readonly balances: readonly string[] }
  | { readonly code: 'BALANCE_UNAVAILABLE' }
  | { readonly code: 'MEMORY_UNAVAILABLE' };

export interface ExternalCleanupSummary {
  readonly diditSessionCount: number;
  readonly posthogApplicable: boolean;
}

export interface DeletionAssessment {
  readonly eligible: boolean;
  readonly blockers: readonly DeletionBlocker[];
  readonly retainedAccountingRows: number;
  readonly erasedRecordCount: number;
  readonly externalCleanupPending: ExternalCleanupSummary;
}

export interface CustomerInspectOptions {
  readonly ignoreApprovalIntentId?: string;
  readonly nowIso?: string;
}

export interface ReadMoneyOptions {
  readonly fetchImpl?: typeof fetch;
  readonly sorobanRpcUrl?: string;
  readonly arcRpcUrl?: string;
  readonly stellarAdapter?: StellarWalletAdapter;
}

type Where = (customer: Customer, nowIso: string) => string;

interface Rule {
  readonly own?: Where;
  readonly accounts?: { readonly when: string; readonly columns: readonly string[] };
  readonly waiting?: Where;
  readonly person?: string;
  readonly transaction?: string;
  readonly theirWords?: true;
  readonly nobody?: string;
}

const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;
const list = (values: readonly string[]) => `(${values.map(quote).join(', ')})`;
const unique = (values: readonly unknown[]) => [
  ...new Set(values.filter((value): value is string => typeof value === 'string' && value !== '')),
];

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
  (customer, nowIso) =>
    rules.map((rule) => rule(customer, nowIso)).join(' OR ');
const during =
  (condition: string): Where =>
  () =>
    condition;
const keep = (when: string, columns: string) => ({ when, columns: columns.split(/\s+/) });

const publicFacts = 'What a public network confirmed. It names transactions, not people.';
const sealed = 'Kept under a one-way hash and encrypted or priced only. No field says whose it is.';

export const plan: Readonly<Record<string, Rule>> = {
  anchor_sessions: {
    own: by('workspace_id', 'customer_id'),
    accounts: keep(
      'stellar_tx_hash IS NOT NULL',
      `network anchor_domain kind asset_code amount_cents status stellar_tx_hash expires_at
        created_at updated_at`
    ),
    waiting: (
      _,
      nowIso
    ) => `status NOT IN ('completed', 'reversed', 'expired', 'error', 'no_market',
      'too_small', 'too_large', 'canceled', 'cancelled', 'refunded')
      AND NOT (stellar_tx_hash IS NULL AND expires_at <= ${quote(nowIso)} AND status IN ('initiated',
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
  split_seats: {
    own: (customer, nowIso) =>
      `split_id IN (SELECT id FROM splits WHERE ${by('host_customer_id')(customer, nowIso)})`,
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
    waiting: (customer, nowIso) => `${OPEN_APPROVAL_SQL} OR (consumed_at IS NULL
      AND expires_at > ${quote(nowIso)} AND customer_id NOT IN ${list(customer.people)})`,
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

const READ_BATCH_SIZE = 48;

export function d1CustomerDatabase(db: D1DatabaseLike): CustomerDatabase {
  return {
    async read(queries) {
      const chunks: (readonly string[])[] = [];
      for (let start = 0; start < queries.length; start += READ_BATCH_SIZE) {
        chunks.push(queries.slice(start, start + READ_BATCH_SIZE));
      }
      const batches = await Promise.all(
        chunks.map(async (chunk) => {
          const results = await db.batch(chunk.map((statement) => db.prepare(statement)));
          if (results.length !== chunk.length) {
            throw new Error('The database did not answer everything it was asked.');
          }
          return results.map((entry) => {
            const found = (entry as { results?: Row[] } | null)?.results;
            return Array.isArray(found) ? found : [];
          });
        })
      );
      return batches.flat();
    },
    async write(queries) {
      if (!queries.length) return;
      await db.batch(queries.map((statement) => db.prepare(statement)));
    },
  };
}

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
      `Nobody has decided what happens to a customer in ${unknown.join(', ')}. Add it to the plan in apps/api/src/wallet/erase-customer.ts first.`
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

const UNNAMED = 'Pasillo';

async function identify(db: CustomerDatabase, input: string): Promise<Customer> {
  const phone = addressedPhone(input);
  if (!phone)
    throw new CustomerErasureError(
      'INVALID_PHONE',
      'Write the whole WhatsApp number, with its country code.'
    );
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
    throw new CustomerErasureError(
      'SHARED_WORKSPACE',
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

function whole(values: readonly string[]) {
  const words = [...values]
    .sort((a, b) => b.length - a.length)
    .map((value) => value.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&'));
  return new RegExp(`(?<![\\p{L}\\p{N}_])(?:${words.join('|')})(?![\\p{L}\\p{N}_])`, 'gu');
}

function remover(customer: Customer) {
  const token = 'erased_' + crypto.randomUUID().replaceAll('-', '');
  const id = whole([...customer.people, ...customer.workspaces]);
  const contact = whole([customer.phone, ...customer.emails]);
  const name = customer.names.length ? whole(customer.names) : null;
  const all = new Set([...traces(customer), '+' + customer.phone]);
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

const refuse = (table: string, column: string, where: string) =>
  `UPDATE ${table} SET ${column} = json('!' || rowid) WHERE ${where}`;

const meaningless = "'erased_' || lower(hex(randomblob(16)))";

function blank({ name, text, required, key, fallback }: Column) {
  if (key) return meaningless;
  if (!required) return 'NULL';
  if (fallback !== null) return fallback;
  if (!text) return '0';
  return name.endsWith('_json') ? "'{}'" : meaningless;
}

function statements(
  table: string,
  fields: readonly Column[],
  customer: Customer,
  nowIso: string,
  ignoreApprovalIntentId?: string
) {
  const { own, accounts, waiting, transaction, theirWords } = plan[table]!;
  if (!own) return [];
  const texts = fields.filter(({ text }) => text);
  const names = texts.map(({ name }) => name).join(', ');
  const key = fields.find((field) => field.key)?.name ?? 'rowid';
  const stays = accounts?.when ?? '0';
  const emptied = fields.filter(({ name }) => !accounts?.columns.includes(name));
  const source = `(SELECT rowid AS place, *, json_array(${names}) AS everything FROM ${table})`;
  const mine = `(${own(customer, nowIso)}) IS TRUE`;
  const named = [
    containing('everything')(customer, nowIso),
    ...(transaction
      ? [
          `lower(${transaction}) IN (SELECT lower(tx_hash) FROM wallet_cashflow_events
            WHERE customer_id IN ${list(customer.people)})`,
        ]
      : []),
  ].join(' OR ');
  const selfDeletionExclusion =
    table === 'wallet_approval_sessions' && ignoreApprovalIntentId
      ? ` AND NOT (intent_id = ${quote(ignoreApprovalIntentId)} AND session_kind = 'account_deletion')`
      : '';
  const open = waiting
    ? `SELECT place, ${key} AS id FROM ${source}
      WHERE (${mine} OR ${named}) AND (${waiting(customer, nowIso)})${selfDeletionExclusion}`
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

async function inspect(
  db: CustomerDatabase,
  customer: Customer,
  options: CustomerInspectOptions = {}
) {
  const nowIso = options.nowIso ?? new Date().toISOString();
  const schema = await readSchema(db);
  const covered = schema.flatMap(({ table, fields }) =>
    statements(table, fields, customer, nowIso, options.ignoreApprovalIntentId)
  );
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
  const found: FoundCustomer = { customer, tables, waiting };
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

export async function findCustomer(
  db: CustomerDatabase,
  phone: string,
  options?: CustomerInspectOptions
): Promise<FoundCustomer> {
  return (await inspect(db, await identify(db, phone), options)).found;
}

function amount(asset: string, raw: string, decimals: number) {
  const cents = Number(BigInt(raw) / 10n ** BigInt(decimals - 2));
  return cents > 0 ? [`${(cents / 100).toFixed(2)} ${asset}`] : [];
}

function envFallback(name: string): string | undefined {
  return typeof process !== 'undefined' ? process.env?.[name] : undefined;
}

export async function readMoney(
  { network, address }: CustomerAccount,
  optionsOrFetch?: typeof fetch | ReadMoneyOptions
): Promise<readonly string[]> {
  const options: ReadMoneyOptions =
    typeof optionsOrFetch === 'function' ? { fetchImpl: optionsOrFetch } : (optionsOrFetch ?? {});
  const fetchImpl = options.fetchImpl;
  if (network === 'arc-testnet' || network === 'arc-mainnet') {
    const { assetList } = getCanonicalArcRegistry(network === 'arc-mainnet' ? 5042 : 5042002);
    const assets = assetList.filter(({ symbol }) => isStableFxAsset(symbol));
    const balances = await readArcMulticurrencyBalances({
      network,
      ownerAddress: address as `0x${string}`,
      assets,
      requireBalanceResult: true,
      rpcUrl: options.arcRpcUrl || envFallback('ARC_RPC_URL') || undefined,
      fetchImpl,
    });
    if (balances.length !== assets.length) throw new Error('Some currencies are missing.');
    return balances.flatMap((row) => amount(row.symbol, row.rawAmount, row.decimals));
  }
  if (network !== 'stellar-testnet' && network !== 'stellar-mainnet')
    throw new Error(`Nothing here can read ${network}.`);
  const stellarNetwork: StellarNetwork = network;
  const sorobanRpcUrl = options.sorobanRpcUrl ?? envFallback('STELLAR_SOROBAN_RPC_URL');
  const rpc = stellarRpcOptions(stellarNetwork, sorobanRpcUrl);
  const adapter = options.stellarAdapter ?? createStellarWalletAdapter({ ...rpc, fetchImpl });
  const balances = await adapter.getBalances({
    account: { network: stellarNetwork, address } as WalletAccountRecord,
    includeXlm: true,
  });
  if (!balances.length) throw new Error('The account was not found.');
  const { usdcSac } = getStellarNetworkContracts(stellarNetwork);
  const vaults = listStellarYieldVaults(stellarNetwork).filter(
    (v) => v.assetContractId === usdcSac
  );
  const savings = await Promise.all(
    vaults.map(async ({ name, asset, contractId: vaultAddress }) => {
      const input = {
        network: stellarNetwork,
        vaultAddress,
        ownerAddress: address,
        sorobanRpcUrl,
        fetchImpl,
      };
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

const waitingAreaByTable: Readonly<Record<string, DeletionWaitingArea>> = {
  wallet_approval_sessions: 'payment',
  remittance_settlements: 'payment',
  claimable_payment_links: 'link',
  anchor_sessions: 'cash',
  merchant_charges: 'sale',
  fx_conversions: 'conversion',
  treasury_transfers: 'treasury',
};

export function formatCustomerBalanceLabel(raw: string): string {
  const match = /^(\d+\.\d{2})\s+([A-Za-z0-9]+)(?:\s+in\s+.+)?$/.exec(raw.trim());
  if (!match) return 'Remaining balance';
  const [, value, rawAsset] = match;
  const inSavings = /\s+in\s+/.test(raw);
  const asset = rawAsset!.toUpperCase();
  const displayCurrency =
    asset === 'USDC'
      ? 'USD'
      : asset === 'EURC'
        ? 'EUR'
        : asset === 'XLM'
          ? 'account reserve'
          : asset;
  return inSavings ? `${value} ${displayCurrency} (savings)` : `${value} ${displayCurrency}`;
}

export async function assessAccountDeletion(input: {
  readonly db: CustomerDatabase;
  readonly phone: string;
  readonly expectedCustomerId: string;
  readonly expectedWorkspaceId: string;
  readonly money: (account: CustomerAccount) => Promise<readonly string[]>;
  readonly memoryRequired?: boolean;
  readonly memoryAvailable?: boolean;
  readonly posthogApplicable: boolean;
  readonly nowIso?: string;
}): Promise<DeletionAssessment> {
  const blockers: DeletionBlocker[] = [];
  let found: FoundCustomer;
  try {
    const customer = await identify(input.db, input.phone);
    if (
      !customer.people.includes(input.expectedCustomerId) ||
      !customer.workspaces.includes(input.expectedWorkspaceId)
    ) {
      throw new CustomerErasureError('SHARED_WORKSPACE', 'Account ownership does not match.');
    }
    found = (await inspect(input.db, customer, { nowIso: input.nowIso })).found;
  } catch (error) {
    if (error instanceof CustomerErasureError && error.code === 'SHARED_WORKSPACE') {
      return {
        eligible: false,
        blockers: [{ code: 'SHARED_WORKSPACE' }],
        retainedAccountingRows: 0,
        erasedRecordCount: 0,
        externalCleanupPending: {
          diditSessionCount: 0,
          posthogApplicable: input.posthogApplicable,
        },
      };
    }
    throw error;
  }

  if (found.waiting.length > 0) {
    const areas = [
      ...new Set(found.waiting.map(({ table }) => waitingAreaByTable[table] ?? 'payment')),
    ];
    blockers.push({ code: 'PENDING_ACTIVITY', count: found.waiting.length, areas });
  }

  const remainingBalances: string[] = [];
  let balanceUnavailable = false;
  const balanceChecks = await Promise.all(
    found.customer.wallets.map(async (account) => {
      try {
        return { ok: true as const, held: await input.money(account) };
      } catch {
        return { ok: false as const };
      }
    })
  );
  for (const check of balanceChecks) {
    if (!check.ok) {
      balanceUnavailable = true;
      continue;
    }
    for (const item of check.held) remainingBalances.push(formatCustomerBalanceLabel(item));
  }
  if (remainingBalances.length > 0) {
    blockers.push({ code: 'BALANCE_REMAINING', balances: remainingBalances });
  }
  if (balanceUnavailable) {
    blockers.push({ code: 'BALANCE_UNAVAILABLE' });
  }
  if (input.memoryRequired && !input.memoryAvailable) {
    blockers.push({ code: 'MEMORY_UNAVAILABLE' });
  }

  const retainedAccountingRows = found.tables.reduce((sum, row) => sum + row.kept, 0);
  const erasedRecordCount = found.tables.reduce((sum, row) => sum + row.erased, 0);

  return {
    eligible: blockers.length === 0,
    blockers,
    retainedAccountingRows,
    erasedRecordCount,
    externalCleanupPending: {
      diditSessionCount: found.customer.identityChecks.length,
      posthogApplicable: input.posthogApplicable,
    },
  };
}

export async function eraseCustomer({
  db,
  phone,
  money,
  forget,
  expectedCustomerId,
  expectedWorkspaceId,
  ignoreApprovalIntentId,
  nowIso,
}: {
  db: CustomerDatabase;
  phone: string;
  money: (account: CustomerAccount) => Promise<readonly string[]>;
  forget?: (scope: RustScopeKey) => Promise<unknown>;
  expectedCustomerId?: string;
  expectedWorkspaceId?: string;
  ignoreApprovalIntentId?: string;
  nowIso?: string;
}): Promise<FoundCustomer> {
  const customer = await identify(db, phone);
  if (
    (expectedCustomerId && !customer.people.includes(expectedCustomerId)) ||
    (expectedWorkspaceId && !customer.workspaces.includes(expectedWorkspaceId))
  ) {
    throw new CustomerErasureError('SHARED_WORKSPACE', 'Account ownership does not match.');
  }
  const inspectOptions: CustomerInspectOptions = { ignoreApprovalIntentId, nowIso };
  const { found, erase } = await inspect(db, customer, inspectOptions);
  if (found.waiting.length)
    throw new CustomerErasureError(
      'PENDING_ACTIVITY',
      `Money is still on its way: ${found.waiting.map(({ table, id }) => table + ' ' + id).join(', ')}. Nothing was erased.`
    );
  const walletBalances = await Promise.all(
    customer.wallets.map(async (account) => {
      const name = `${account.network} ${account.address}`;
      const held = await money(account).catch((error: unknown) => {
        throw new CustomerErasureError(
          'BALANCE_UNAVAILABLE',
          `The balance of ${name} could not be read. Nothing was erased. ${error}`
        );
      });
      return { name, held };
    })
  );
  for (const { name, held } of walletBalances) {
    if (held.length)
      throw new CustomerErasureError(
        'BALANCE_REMAINING',
        `${name} still holds ${held.join(', ')}. Nobody could open it afterwards. Nothing was erased.`
      );
  }
  if (forget) {
    const scopes = [
      ...customer.people.map((actorId) =>
        buildRustScopeKey('personal', { actorId, workspaceId: '' })
      ),
      ...customer.workspaces.map((workspaceId) =>
        buildRustScopeKey('workspace', { actorId: '', workspaceId })
      ),
    ];
    await Promise.all(
      scopes.map(async (scope) => {
        try {
          await forget(scope);
        } catch (error) {
          throw new CustomerErasureError(
            'MEMORY_ERASE_FAILED',
            `Assistant memory could not be erased. Nothing was erased. ${error}`
          );
        }
      })
    );
  }
  const failure = await db.write(erase).then(
    () => null,
    (error: unknown) => String(error)
  );
  const { found: remaining } = await inspect(db, customer, inspectOptions);
  if (remaining.tables.some((entry) => entry.erased || entry.kept || entry.changed))
    throw new CustomerErasureError(
      'ERASURE_CONFLICT',
      failure
        ? `The database refused the change, so nothing was erased. A payment or a record may have changed since the check. Run the same command again. ${failure}`
        : 'Something was added during the erase. Run the same command again.'
    );
  return found;
}
