import { renderTurbo } from '../../../infra/stellar/render';
import { enableReceipts } from './testing/receipts';
import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { Keypair, Address, Asset, xdr } from '@stellar/stellar-sdk';
import { createMemoryHarnessStore, DEMO_WORKSPACE_ID } from '@stellar-whatsapp/db';
import {
  ALLOWED_SAC_ASSETS,
  getStellarNetworkContracts,
  type StellarNetwork,
} from '@stellar-whatsapp/wallet-stellar';
import { createApiApp } from './app';
import { parseWalletTransferWebhook } from './deposits';
import { getCanonicalArcRegistry } from './fx/stablefx/registry';

const sender = 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S';
const recipient = 'GAAH4OT36RRCCAGKARGPN2HLHT2NOBVFHO4GUHA6CF7UKQ4MMV24WQ4N';
const txHash = 'ab'.repeat(32);
const ledgerHash = 'cd'.repeat(32);
const ledger = 6_199_694;
const closedAt = '2026-12-11T20:48:41Z';
const network = 'stellar-testnet';
const { EURC } = ALLOWED_SAC_ASSETS[network];
const topics = [
  { symbol: 'transfer' },
  { address: sender },
  { address: recipient },
  { string: `EURC:${EURC.issuer}` },
] as const;
const data = {
  map: [
    { key: { symbol: 'amount' }, val: { i128: '2375800000' } },
    { key: { symbol: 'to_muxed_id' }, val: { string: 'order-5' } },
  ],
} as const;
const row = {
  network,
  id: `${ledger}-${txHash}-op-2-event-3`,
  contract_id: EURC.contractId,
  transaction_hash: txHash,
  transaction_successful: true,
  in_successful_contract_call: true,
  ledger_sequence: ledger,
  ledger_hash: ledgerHash,
  ledger_closed_at: closedAt,
  topics: JSON.stringify(topics),
  data: JSON.stringify(data),
  _gs_op: 'i',
};

async function setup(stellar: StellarNetwork = network) {
  const store = createMemoryHarnessStore();
  await store.seedDemoWorkspace();
  const wallet = await store.upsertCustomerWallet({
    workspaceId: DEMO_WORKSPACE_ID,
    customerId: 'customer',
    whatsappUserId: '593991234567',
    displayName: 'Anna',
    stellarNetwork: stellar,
    stellarAddress: recipient,
    stellarDeployed: true,
    arcNetwork: stellar === network ? 'arc-testnet' : 'arc-mainnet',
    arcAddress: '0x' + '11'.repeat(20),
    arcDeployed: true,
    passkeyCredentialId: 'test',
    passkeyPublicKeySpki: 'test',
    passkeyRpId: 'wallet.example',
    passkeyCounter: 1,
    holdings: [],
  });
  await enableReceipts(store, wallet.customerId);
  const messages: string[] = [];
  const requests: string[] = [];
  const api = createApiApp({
    store,
    liveRpc: false,
    fetchImpl: Object.assign(
      async (url: RequestInfo | URL) => {
        requests.push(String(url));
        throw new Error('Unexpected external request');
      },
      { preconnect() {} }
    ),
    sendWhatsAppReceiptImpl: async ({ body }) => {
      messages.push(body);
      return { ok: true, status: 200, messageId: 'test', responseBody: {} };
    },
  });
  const env = {
    ENVIRONMENT: 'production',
    STELLAR_NETWORK: stellar,
    STELLAR_WEBHOOK_SECRET: crypto.randomUUID(),
    GOLDSKY_WEBHOOK_SECRET: crypto.randomUUID(),
  } as const;
  const post = (
    payload: unknown,
    secret: string = env.STELLAR_WEBHOOK_SECRET,
    path = '/v1/webhooks/stellar-events'
  ) =>
    api.request(
      path,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-webhook-secret': secret },
        body: JSON.stringify(payload),
      },
      env
    );
  return { store, wallet, env, post, requests, messages };
}

test('the dedicated Stellar secret admits native Turbo SAC rows once with their true ledger, event position and memo', async () => {
  const { store, env, post, messages, requests } = await setup();
  expect((await post([row], env.GOLDSKY_WEBHOOK_SECRET)).status).toBe(401);
  const response = await post([row]);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ notified: 1, cashflow: { recorded: 1 } });
  const legs = await store.listWalletCashflowByTransaction({ network, txHash });
  expect(legs).toHaveLength(1);
  expect(legs[0]).toMatchObject({
    asset: 'EURC',
    amountMinor: '2375800000',
    logIndex: 2 * 2 ** 32 + 3,
    blockOrLedger: ledger,
    blockHash: ledgerHash,
    occurredAtMs: Date.parse(closedAt),
    counterpartyAddress: sender,
    provenance: 'stellar_webhook',
  });
  expect(parseWalletTransferWebhook(row, network, true, 0)).toMatchObject([
    { kind: 'transfer', transfer: { memo: 'order-5' } },
  ]);
  expect(await (await post([row])).json()).toMatchObject({ notified: 0, duplicates: 1 });
  expect(messages).toHaveLength(1);
  expect(messages[0]).toContain('237.58 EUR');
  expect(requests).toEqual([]);
});

test('native rows cannot fall back to summary fields on failed, foreign, conflicting or malformed evidence', async () => {
  const { store, post, messages } = await setup();
  const others = ALLOWED_SAC_ASSETS['stellar-mainnet'];
  const invalid = [
    { type: 'diagnostic' },
    { type: 'system' },
    { transaction_successful: undefined },
    { in_successful_contract_call: undefined },
    { transaction_successful: false },
    { in_successful_contract_call: false },
    { successful: false },
    { status: 'FAILED' },
    { contract_id: others.EURC.contractId },
    { asset_issuer: others.EURC.issuer },
    { topics: [...topics.slice(0, 3), { string: `EURC:${others.EURC.issuer}` }] },
    { topics: [{ string: 'transfer' }, ...topics.slice(1)] },
    { topics: [{ symbol: 'transfer' }, { string: sender }, ...topics.slice(2)] },
    { topics: 'malformed' },
    { data: '{' },
    { data: { i128: '0' } },
    { data: { i128: '-1' } },
    { data: { i128: '170141183460469231731687303715884105728' } },
    { data: { u64: '10000' } },
    { data: { map: [data.map[0], data.map[0]] } },
    { id: 'missing-position' },
    { id: undefined },
    { id: undefined, log_index: 3 },
    { id: `${ledger}-${txHash}-op-4096-event-3` },
    { id: `${ledger}-${txHash}-op-2-event-4294967296` },
    { operation_index: 4 },
    { event_index: 4 },
    { log_index: 4 },
    { transaction_hash: 'fa'.repeat(32) },
    { ledger_sequence: 1 },
    { ledger_hash: 'bad' },
    { ledger_hash: 123 },
    { ledger_hash: undefined },
    { ledger_closed_at: undefined },
    { amount_minor: '123' },
    { sender_address: recipient },
    { recipient_address: sender },
    { transfer_type: 'burn' },
    { memo: 'different' },
  ];
  const malformed = [];
  for (const change of invalid) {
    const bad = { ...row, sender, recipient, amount_minor: '2375800000', ...change };
    expect(
      parseWalletTransferWebhook(bad, network, true, 0),
      JSON.stringify(change, (_, v) => (v === undefined ? 'missing' : v))
    ).toEqual([]);
    malformed.push(bad);
  }
  const response = await post(malformed);
  expect(await response.json()).toMatchObject({ notified: 0, cashflow: { recorded: 0 } });
  const envelopes = [
    { status: 'FAILED', events: [row] },
    { error: { code: -1 }, result: { events: [row] } },
    { network: 'stellar-mainnet', events: [row] },
    { network: 'stellar-mainnet', result: { network, events: [row] } },
  ];
  await Promise.all(
    envelopes.map(async (envelope) => {
      expect(await (await post(envelope)).json()).toMatchObject({
        notified: 0,
        cashflow: { recorded: 0 },
      });
    })
  );
  expect(await store.listWalletCashflowByTransaction({ network, txHash })).toEqual([]);
  expect(messages).toEqual([]);
});

test('a Stellar removal only reverses its own operation and stale replays cannot recreate it', async () => {
  const { store, post, messages } = await setup();
  const sibling = { ...row, id: `${ledger}-${txHash}-op-4-event-3` };
  const read = () => store.listWalletCashflowByTransaction({ network, txHash });
  expect(await (await post([row, sibling])).json()).toMatchObject({
    notified: 2,
    cashflow: { recorded: 2 },
  });
  const tombstone = { ...row, _gs_op: 'd' };
  const bad = [
    { ...tombstone, contract_id: ALLOWED_SAC_ASSETS['stellar-mainnet'].EURC.contractId },
    { ...tombstone, network: 'stellar-mainnet' },
    { ...tombstone, transaction_successful: false },
    { ...tombstone, id: undefined },
    { ...tombstone, ledger_hash: 'ee'.repeat(32) },
    { ...tombstone, topics: [{ symbol: 'fee' }, { address: recipient }] },
  ];
  expect(await (await post(bad)).json()).toMatchObject({ cashflow: { tombstoned: 0 } });
  expect(await read()).toHaveLength(2);
  expect(await (await post([tombstone])).json()).toMatchObject({ cashflow: { tombstoned: 1 } });
  expect(await (await post([row, sibling])).json()).toMatchObject({ notified: 0 });
  const remaining = await read();
  expect(remaining.map((leg) => leg.logIndex)).toEqual([4 * 2 ** 32 + 3]);
  expect(messages).toHaveLength(2);
});

test('the same event has one wallet position across Turbo, RPC ScVal variants and packed transaction XDR', async () => {
  const { store, post, messages, requests } = await setup();
  const contract = new Address(EURC.contractId).toScAddress();
  if (contract.type !== 'scAddressTypeContract') throw new Error('Expected contract');
  const binaryTopics = topics.map((topic) => xdr.ScVal.fromJson(topic));
  const binaryData = xdr.ScVal.fromJson(data);
  const packed = new xdr.ContractEvent({
    ext: xdr.ExtensionPoint.v0(),
    contractId: contract.contractId,
    type: xdr.ContractEventType.contract,
    body: xdr.ContractEventBody.v0(
      new xdr.ContractEventV0({ topics: binaryTopics, data: binaryData })
    ),
  }).toXdr('base64');
  const receipt = {
    status: 'SUCCESS',
    txHash,
    createdAt: String(Date.parse(closedAt) / 1000),
    ledger,
    ledgerHash,
    events: {
      contractEventsXdr: [[], [], ['bad', 'bad', 'bad', packed]],
      diagnosticEventsXdr: [packed],
    },
  };
  expect(await (await post({ result: { ...receipt, status: 'FAILED' } })).json()).toMatchObject({
    notified: 0,
  });
  expect(await (await post({ result: receipt })).json()).toMatchObject({
    notified: 1,
    cashflow: { recorded: 1 },
  });
  const cursor = (BigInt(ledger) << 32n) + (7n << 12n) + 2n;
  const rpc = {
    type: 'contract',
    ledger,
    ledgerHash,
    ledgerClosedAt: closedAt,
    contractId: EURC.contractId,
    txHash: txHash.toUpperCase(),
    id: cursor.toString().padStart(19, '0') + '-0000000003',
    transactionIndex: 7,
    operationIndex: 2,
  };
  const topic = binaryTopics.map((item) => item.toXdr('base64'));
  const value = binaryData.toXdr('base64');
  const invalid = [
    { transactionIndex: 8 },
    { operationIndex: 4 },
    { ledger: ledger + 1 },
    { txHash: 'bad' },
    { id: 'missing-position' },
    { ledgerHash: 123 },
    { inSuccessfulContractCall: false },
    { value: value + 'AA' },
  ];
  await Promise.all(
    invalid.map(async (bad) => {
      const result = await post({ result: { events: [{ ...rpc, topic, value, ...bad }] } });
      expect(await result.json(), JSON.stringify(bad)).toMatchObject({
        processed: 0,
        duplicates: 0,
      });
    })
  );
  const variants = [
    { ...rpc, topic, value },
    { ...rpc, topicJson: topics, valueJson: data },
    { ...rpc, topics: topic, data: value, operationIndex: undefined },
    { ...rpc, topic, value: { xdr: value } },
    row,
  ];
  await Promise.all(
    variants.map(async (event) => {
      const result = await post({ result: { events: [event] } });
      expect(await result.json()).toMatchObject({
        notified: 0,
        duplicates: 1,
        cashflow: { recorded: 0 },
      });
    })
  );
  const records = await store.listWalletCashflowByTransaction({ network, txHash });
  expect(records).toHaveLength(1);
  expect(records[0]).toMatchObject({
    logIndex: 2 * 2 ** 32 + 3,
    occurredAtMs: Date.parse(closedAt),
    amountMinor: '2375800000',
  });
  expect(messages).toHaveLength(1);
  expect(requests).toEqual([]);
});

test('CAP-67 and legacy clawbacks debit the holder, claimable balances and pools remain counterparties', async () => {
  const { store, post, messages } = await setup();
  const claim = Address.claimableBalance(new Uint8Array(33)).toString();
  const pool = Address.liquidityPool(new Uint8Array(32)).toString();
  const transfer = (position: number, kind: string, ...addresses: string[]) => ({
    ...row,
    id: `${ledger}-${txHash}-op-0-event-${position}`,
    transfer_type: kind,
    topics: [{ symbol: kind }, ...addresses.map((address) => ({ address })), topics[3]],
    data: { i128: '12500000' },
  });
  const result = await post([
    transfer(0, 'clawback', recipient),
    transfer(1, 'clawback', EURC.issuer, recipient),
    transfer(2, 'transfer', claim, recipient),
    transfer(3, 'transfer', recipient, pool),
  ]);
  expect(await result.json()).toMatchObject({ notified: 1, cashflow: { recorded: 4 } });
  const legs = await store.listWalletCashflowByTransaction({ network, txHash });
  expect(
    new Set(
      legs.map(({ logIndex, direction, counterpartyAddress }) => [
        logIndex,
        direction,
        counterpartyAddress,
      ])
    )
  ).toEqual(
    new Set([
      [0, 'outflow', null],
      [1, 'outflow', null],
      [2, 'inflow', claim],
      [3, 'outflow', pool],
    ])
  );
  expect(messages).toHaveLength(1);
});

function render(environment: string, origin: string) {
  const file = new URL('../../../infra/stellar/render.ts', import.meta.url);
  return Bun.spawnSync([process.execPath, '--no-env-file', file.pathname, environment, origin], {
    env: {},
  });
}

test('the pipeline renderer fails closed for an unknown stage or a URL that embeds credentials', () => {
  for (const [stage, origin] of [
    ['staging', 'https://wallet.example'],
    ['mainnet', 'https://user@wallet.example'],
    ['mainnet', 'https://wallet.example?token=example'],
    ['mainnet', 'http://wallet.example'],
  ] as const) {
    const result = render(stage, origin);
    expect(result.exitCode).not.toBe(0);
    expect(result.stdout.toString()).toBe('');
  }
});

for (const stage of ['testnet', 'mainnet'] as const) {
  test(`one ${stage} pipeline sends native SAC and Arc rows to separate authenticated Worker routes`, async () => {
    const origin = 'https://wallet.example';
    const output = render(stage, origin);
    expect(output.exitCode, output.stderr.toString()).toBe(0);
    type Sink = { url: string; secret_name: string; from: string; one_row_per_request: boolean };
    const pipeline = Bun.YAML.parse(output.stdout.toString()) as {
      name: string;
      sources: Record<string, { dataset_name: string; version: string }>;
      transforms: Record<string, { sql: string }>;
      sinks: { pasillo_stellar_webhook: Sink; pasillo_arc_webhook: Sink };
    };
    const stellar = `stellar-${stage}` as const;
    const { post, wallet, env, store, messages, requests } = await setup(stellar);
    const { pasillo_stellar_webhook: sac, pasillo_arc_webhook: arc } = pipeline.sinks;
    expect(pipeline.name).toBe(`pasillo-deposits-${stage}`);
    expect(Object.keys(pipeline.sinks)).toHaveLength(2);
    expect(sac).toMatchObject({
      url: origin + '/v1/webhooks/stellar-events',
      secret_name: 'PASILLO_STELLAR_WEBHOOK_SECRET',
      one_row_per_request: false,
    });
    expect(arc).toMatchObject({
      url: origin + '/v1/webhooks/goldsky',
      secret_name: 'PASILLO_GOLDSKY_WEBHOOK_SECRET',
      one_row_per_request: false,
    });
    const source = `stellar_${stage}_transfers`;
    expect(pipeline.sources[source]).toMatchObject({
      dataset_name: `stellar_${stage}.transfers`,
      version: '1.2.1',
    });
    using db = new Database(':memory:');
    db.run(`CREATE TABLE ${source} (id,contract_id,transfer_type,sender,recipient,amount,
      transaction_hash,ledger_sequence,ledger_hash,ledger_closed_at,transaction_successful,
      in_successful_contract_call,topics,data,_gs_op)`);
    const insert = db.prepare(
      `INSERT INTO ${source} VALUES (?, ?, 'transfer', ?, ?, 2375800000, ?, ?, ?, ?, ?, true, ?, ?, 'i')`
    );
    for (const [index, token] of Object.values(ALLOWED_SAC_ASSETS[stellar]).entries()) {
      const classic = token.native ? Asset.native() : new Asset(token.asset, token.issuer);
      expect(classic.contractId(getStellarNetworkContracts(stellar).networkPassphrase)).toBe(
        token.contractId
      );
      const identifier = token.native ? 'native' : `${token.asset}:${token.issuer}`;
      const eventTopics = JSON.stringify([...topics.slice(0, 3), { string: identifier }]);
      insert.run(
        `${ledger}-${txHash}-op-${index}-event-3`,
        token.contractId,
        sender,
        recipient,
        txHash,
        ledger,
        ledgerHash,
        closedAt.slice(0, -1).replace('T', ' '),
        1,
        eventTopics,
        row.data
      );
    }
    insert.run(
      row.id,
      EURC.contractId,
      sender,
      recipient,
      txHash,
      ledger,
      ledgerHash,
      closedAt,
      0,
      row.topics,
      row.data
    );
    const rows = db.query(pipeline.transforms[sac.from]!.sql).all();
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ data: row.data });
    expect(parseWalletTransferWebhook(rows, stellar, true, 0)).toHaveLength(3);
    const stellarPath = new URL(sac.url).pathname;
    expect(await (await post(rows, env.STELLAR_WEBHOOK_SECRET, stellarPath)).json()).toMatchObject({
      notified: 3,
      cashflow: { recorded: 3 },
    });
    const legs = await store.listWalletCashflowByTransaction({ network: stellar, txHash });
    expect(new Set(legs.map((leg) => leg.asset))).toEqual(new Set(['EURC', 'USDC', 'XLM']));
    expect(new Set(legs.map((leg) => leg.occurredAtMs))).toEqual(new Set([Date.parse(closedAt)]));
    db.run(`UPDATE ${source} SET _gs_op = 'd' WHERE contract_id = ?`, [
      ALLOWED_SAC_ASSETS[stellar].EURC.contractId,
    ]);
    const changed = db.query(pipeline.transforms[sac.from]!.sql).all();
    expect(
      await (await post(changed, env.STELLAR_WEBHOOK_SECRET, stellarPath)).json()
    ).toMatchObject({
      notified: 0,
      cashflow: { tombstoned: 1 },
    });
    const active = await store.listWalletCashflowByTransaction({ network: stellar, txHash });
    expect(new Set(active.map((leg) => leg.asset))).toEqual(new Set(['USDC', 'XLM']));

    const arcTable = `arc_${stage}_erc20_transfers`;
    db.run(
      `CREATE TABLE ${arcTable} (id,address,sender,recipient,amount,transaction_hash,log_index,block_number,block_hash,block_timestamp,_gs_op)`
    );
    const usdc = getCanonicalArcRegistry(stage === 'testnet' ? 5042002 : 5042).assetList.find(
      (a) => a.symbol === 'USDC'
    )!;
    db.prepare(`INSERT INTO ${arcTable} VALUES (?, ?, ?, ?, 1000000, ?, 3, 80, ?, ?, 'i')`).run(
      `log_0x${txHash}_3`,
      usdc.address,
      '0x' + '22'.repeat(20),
      wallet.arcAddress,
      '0x' + txHash,
      '0x' + ledgerHash,
      closedAt
    );
    const arcRows = db.query(pipeline.transforms[arc.from]!.sql).all();
    const arcPath = new URL(arc.url).pathname;
    expect((await post(arcRows, env.STELLAR_WEBHOOK_SECRET, arcPath)).status).toBe(401);
    expect(await (await post(arcRows, env.GOLDSKY_WEBHOOK_SECRET, arcPath)).json()).toMatchObject({
      notified: 1,
      cashflow: { recorded: 1 },
    });
    expect(messages).toHaveLength(4);
    expect(requests).toEqual([]);
  });
}

test.each(['testnet', 'mainnet'])(
  'transaction stream for %s includes only sponsored rows, even without SAC events',
  (stage) => {
    const first = Keypair.random().publicKey(),
      second = Keypair.random().publicKey();
    const render = (value?: string) =>
      Bun.YAML.parse(renderTurbo(stage, 'https://wallet.example', value)) as {
        sources: Record<string, { dataset_name: string; version: string }>;
        transforms: Record<string, { sql: string; primary_key: string }>;
        sinks: Record<string, { from: string }>;
      };
    const tx = 'stellar_' + stage + '_transactions';
    expect(render().sources[tx]).toBeUndefined();
    for (const bad of [
      '*',
      sender,
      first + ',',
      first.slice(0, -2) + '11',
      Keypair.random().secret(),
    ])
      expect(() => render(bad)).toThrow('STELLAR_RECEIPT_ACCOUNTS');
    const out = render([first, second, first].join(', '));
    expect(out.sources[tx]).toMatchObject({
      dataset_name: 'stellar_' + stage + '.transactions',
      version: '1.2.1',
    });
    const projection = out.transforms['pasillo_stellar_transactions']!;
    expect(projection.primary_key).toBe('transaction_hash');
    expect(out.sinks['pasillo_stellar_receipts']).toMatchObject({
      from: 'pasillo_stellar_transactions',
      url: 'https://wallet.example/v1/webhooks/stellar-events',
      secret_name: 'PASILLO_STELLAR_WEBHOOK_SECRET',
      one_row_per_request: true,
    });
    using db = new Database(':memory:');
    db.run(
      'CREATE TABLE ' +
        tx +
        ' (transaction_hash,inner_transaction_hash,account,fee_account,successful,ledger_sequence,ledger_hash,_gs_op)'
    );
    const add = db.prepare('INSERT INTO ' + tx + ' VALUES (?,?,?,?,?,500,?,?)');
    add.run('ordinary', '', first, '', 0, ledgerHash, 'i');
    add.run('bump', 'inner', recipient, second, 1, ledgerHash, 'd');
    add.run('other', '', recipient, '', 1, ledgerHash, 'i');
    const rows = db.query(projection.sql).all();
    expect(rows).toMatchObject([
      {
        kind: 'stellar_tx',
        network: 'stellar-' + stage,
        transaction_hash: 'ordinary',
        successful: 0,
        _gs_op: 'i',
      },
      {
        kind: 'stellar_tx',
        network: 'stellar-' + stage,
        transaction_hash: 'bump',
        inner_transaction_hash: 'inner',
        _gs_op: 'd',
      },
    ]);
  }
);
