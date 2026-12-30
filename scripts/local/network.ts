import { Database } from 'bun:sqlite';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Horizon,
  Keypair,
  nativeToScVal,
  Networks,
  Operation,
  rpc,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import { ALLOWED_SAC_ASSETS, getStellarNetworkContracts } from '@stellar-whatsapp/wallet-stellar';
import { certificate, type Home, type Keys, writePrivate } from './home';

const network = 'stellar-testnet';
export const { horizonUrl, sorobanRpcUrl } = getStellarNetworkContracts(network);
const horizon = new Horizon.Server(horizonUrl);
const soroban = new rpc.Server(sorobanRpcUrl);
const { USDC, EURC } = ALLOWED_SAC_ASSETS[network];
const tokens = Object.values(ALLOWED_SAC_ASSETS[network]).map((asset) => asset.contractId);
const dollar = new Asset('USDC', USDC.issuer);
const euro = new Asset('EURC', EURC.issuer);
/** The open test market has few cheap dollars, so the bank takes what this many lumens buy. */
const BANK_LUMENS = '4000';
const BANK_DOLLARS = 200;

type Operations = Parameters<TransactionBuilder['addOperation']>[0][];

async function submit(signer: Keypair, operations: Operations) {
  const builder = new TransactionBuilder(await horizon.loadAccount(signer.publicKey()), {
    fee: String(Number(BASE_FEE) * 100),
    networkPassphrase: Networks.TESTNET,
  });
  for (const operation of operations) builder.addOperation(operation);
  const transaction = builder.setTimeout(60).build();
  transaction.sign(signer);
  return horizon.submitTransaction(transaction);
}

async function balances(address: string) {
  try {
    return (await horizon.loadAccount(address)).balances;
  } catch (error) {
    if ((error as { response?: { status?: number } }).response?.status === 404) return null;
    throw error;
  }
}

const lineOf = (held: Awaited<ReturnType<typeof balances>>, asset: Asset) =>
  held?.find(
    (line) =>
      'asset_code' in line &&
      line.asset_code === asset.getCode() &&
      line.asset_issuer === asset.getIssuer()
  );

/** Test money only. Converges on funded accounts, so a restart or a reset test network needs no other step. */
export async function ensureAccounts({ accounts }: Keys) {
  const ensure = async (secret: string, assets: Asset[]) => {
    const signer = Keypair.fromSecret(secret);
    const address = signer.publicKey();
    let held = await balances(address);
    if (!held) {
      const funded = await fetch('https://friendbot.stellar.org?addr=' + address, {
        signal: AbortSignal.timeout(60_000),
      });
      if (!funded.ok) throw new Error('Friendbot answered ' + funded.status + '. Try again.');
      held = await balances(address);
    }
    const missing = assets.filter((asset) => !lineOf(held, asset));
    return { signer, held, trust: missing.map((asset) => Operation.changeTrust({ asset })) };
  };
  await Promise.all([
    ensure(accounts.feePayer, []),
    ensure(accounts.escrow, [dollar, euro]).then(async ({ signer, trust }) => {
      if (trust.length) await submit(signer, trust);
    }),
    ensure(accounts.bank, [dollar]).then(async ({ signer, held, trust }) => {
      if (Number(lineOf(held, dollar)?.balance ?? 0) >= BANK_DOLLARS) return;
      await submit(signer, [
        ...trust,
        Operation.pathPaymentStrictSend({
          sendAsset: Asset.native(),
          sendAmount: BANK_LUMENS,
          destination: signer.publicKey(),
          destAsset: dollar,
          destMin: String(BANK_DOLLARS),
        }),
      ]);
    }),
  ]);
}

export async function sendDollars({ accounts }: Keys, wallet: string, dollars: number) {
  const bank = Keypair.fromSecret(accounts.bank);
  const units = BigInt(Math.round(dollars * 100)) * 100_000n;
  const transfer = new Contract(USDC.contractId).call(
    'transfer',
    new Address(bank.publicKey()).toScVal(),
    new Address(wallet).toScVal(),
    nativeToScVal(units, { type: 'i128' })
  );
  const draft = new TransactionBuilder(await soroban.getAccount(bank.publicKey()), {
    fee: String(Number(BASE_FEE) * 100),
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(transfer)
    .setTimeout(60)
    .build();
  const transaction = await soroban.prepareTransaction(draft);
  transaction.sign(bank);
  const { hash, status } = await soroban.sendTransaction(transaction);
  if (status !== 'PENDING') throw new Error('The test network refused the deposit. ' + status);
  const result = await soroban.pollTransaction(hash, { attempts: 60, sleepStrategy: () => 500 });
  if (result.status !== 'SUCCESS') throw new Error('The deposit did not confirm. ' + hash);
  return { txHash: hash };
}

/** What the public network says a wallet holds, in cents. */
export async function centsOf(wallet: string) {
  const { balanceEntry } = await soroban.getSACBalance(wallet, dollar, Networks.TESTNET);
  return Number(BigInt(balanceEntry?.amount ?? 0) / 100_000n);
}

export function query<T>(home: Home, sql: string, ...params: string[]): T[] {
  const file = existsSync(home.database)
    ? readdirSync(home.database).find((name) => /^[a-f0-9]{64}\.sqlite$/.test(name))
    : undefined;
  if (!file) return [];
  // SQLite refuses a read-only connection to this kind of file while the Worker has it closed.
  const database = new Database(join(home.database, file), { readwrite: true, create: false });
  try {
    return database.query(sql).all(...params) as T[];
  } finally {
    database.close();
  }
}

export function walletOf(home: Home, phone: string) {
  const [wallet] = query<{ stellar_address: string }>(
    home,
    'SELECT stellar_address FROM customer_wallets WHERE stellar_deployed = 1 AND whatsapp_user_id IN (?, ?)',
    phone,
    '+' + phone
  );
  return wallet?.stellar_address;
}

interface Cursor {
  readonly transactions: Record<string, string>;
  readonly events?: string;
}

interface TransactionRecord {
  readonly hash: string;
  readonly paging_token: string;
  readonly source_account: string;
  readonly successful: boolean;
  readonly ledger: number;
  readonly fee_bump_transaction?: { readonly hash: string };
  readonly inner_transaction?: { readonly hash: string };
  readonly fee_account: string;
}

async function read(path: string) {
  const response = await fetch(horizonUrl + path, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error('Horizon answered ' + response.status);
  return response.json() as Promise<any>;
}

/** The transactions of an account after a known one, oldest first. Without one, only the newest. */
export async function transactionsOf(account: string, after?: string) {
  const range = after ? `order=asc&limit=200&cursor=${after}` : 'order=desc&limit=1';
  const page = await read(`/accounts/${account}/transactions?${range}`);
  return page._embedded.records as TransactionRecord[];
}

const symbol = (name: string) => xdr.ScVal.scvSymbol(name).toXdr('base64');
const topics = [
  [symbol('transfer'), '*', '*', '*'],
  [symbol('mint'), '*', '*'],
  [symbol('burn'), '*', '*'],
  [symbol('clawback'), '*', '*'],
];

/**
 * Stands in for the Goldsky pipeline in infra/goldsky, which cannot reach this Mac. It reads the
 * same public test network and posts the same rows, signed with the same kind of secret.
 */
export function followNetwork(input: {
  readonly origin: string;
  readonly home: Home;
  readonly keys: Keys;
  readonly accounts: readonly string[];
  readonly print: (line: string) => void;
}) {
  const { origin, home, keys, accounts, print } = input;
  const stopped = new AbortController();
  let cursor: Cursor = existsSync(home.cursor)
    ? (JSON.parse(readFileSync(home.cursor, 'utf8')) as Cursor)
    : { transactions: {} };
  const save = (next: Cursor) => {
    cursor = next;
    writePrivate(home.cursor, JSON.stringify(cursor));
  };

  const ledgerHashes = new Map<number, Promise<string>>();
  const ledgerHash = (sequence: number) => {
    const known = ledgerHashes.get(sequence);
    if (known) return known;
    const found = read('/ledgers/' + sequence).then((ledger) => ledger.hash as string);
    ledgerHashes.set(sequence, found);
    found.catch(() => ledgerHashes.delete(sequence));
    return found;
  };
  const deliver = async (row: object) => {
    const response = await fetch(origin + '/v1/webhooks/stellar-events', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-webhook-secret': keys.secrets.STELLAR_WEBHOOK_SECRET,
      },
      body: JSON.stringify(row),
      tls: { ca: Bun.file(certificate.authority) },
    });
    if (!response.ok)
      throw new Error(`Pasillo answered ${response.status}. ${await response.text()}`);
  };

  async function transactions(account: string) {
    const last = cursor.transactions[account];
    const records = await transactionsOf(account, last);
    for (const record of last ? records : []) {
      const bump = record.fee_bump_transaction && record.inner_transaction;
      await deliver({
        kind: 'stellar_tx',
        network,
        transaction_hash: record.hash,
        inner_transaction_hash: bump ? bump.hash : null,
        account: record.source_account,
        fee_account: bump ? record.fee_account : null,
        successful: record.successful,
        ledger_sequence: record.ledger,
        ledger_hash: await ledgerHash(record.ledger),
        _gs_op: 'i',
      });
      print(`${record.successful ? 'confirmed' : 'FAILED'} ${record.hash}`);
      save({ ...cursor, transactions: { ...cursor.transactions, [account]: record.paging_token } });
    }
    const newest = records.at(-1)?.paging_token;
    if (!last && newest)
      save({ ...cursor, transactions: { ...cursor.transactions, [account]: newest } });
  }

  async function transfers() {
    const range = cursor.events
      ? { cursor: cursor.events }
      : { startLedger: (await soroban.getLatestLedger()).sequence };
    const page = await soroban._getEvents({
      ...range,
      filters: [{ type: 'contract', contractIds: tokens, topics }],
      limit: 1000,
    });
    const ours = new Set([
      ...accounts,
      ...query<{ stellar_address: string }>(
        home,
        'SELECT stellar_address FROM customer_wallets'
      ).map((wallet) => wallet.stellar_address),
    ]);
    const rows = [];
    for (const event of page.events) {
      const topic = (event.topic ?? []).map((value) => xdr.ScVal.fromXdr(value, 'base64'));
      const parties = topic.flatMap((value) =>
        value.type === 'scvAddress' ? [Address.fromScVal(value).toString()] : []
      );
      if (!parties.some((party) => ours.has(party))) continue;
      const kind = (topic[0]!.toJson() as { symbol: string }).symbol;
      const data = xdr.ScVal.fromXdr(event.value, 'base64').toJson() as any;
      const amount =
        data.i128 ?? data.map?.find((entry: any) => entry.key.symbol === 'amount')?.val.i128;
      const [from, to] =
        kind === 'transfer' ? parties : kind === 'mint' ? [undefined, parties[0]] : [parties[0]];
      const position = Number(event.id.split('-')[1]);
      rows.push({
        topics: JSON.stringify(topic.map((value) => value.toJson())),
        data: JSON.stringify(data),
        transaction_successful: true,
        in_successful_contract_call: true,
        event_id: `${event.ledger}-${event.txHash}-op-${event.operationIndex}-event-${position}`,
        network,
        contract_id: event.contractId,
        transfer_type: kind,
        recipient_address: to ?? null,
        sender_address: from ?? null,
        amount_minor: amount,
        tx_hash: event.txHash,
        ledger_sequence: event.ledger,
        ledger_hash: await ledgerHash(event.ledger),
        ledger_closed_at: event.ledgerClosedAt,
        _gs_op: 'i',
      });
    }
    for (let index = 0; index < rows.length; index += 10)
      await deliver(rows.slice(index, index + 10));
    if (page.cursor !== cursor.events) save({ ...cursor, events: page.cursor });
  }

  const follow = async (name: string, step: () => Promise<void>) => {
    let failures = 0;
    while (!stopped.signal.aborted) {
      try {
        await step();
        failures = 0;
      } catch (error) {
        failures += 1;
        if (!stopped.signal.aborted && failures % 5 === 1)
          print(`Could not follow ${name}. Trying again. ${String(error)}`);
      }
      await Bun.sleep(Math.min(1000 * 2 ** failures, 15_000));
    }
  };
  void follow('token transfers', transfers);
  for (const account of accounts)
    void follow('the transactions of ' + account, () => transactions(account));
  return () => stopped.abort();
}
