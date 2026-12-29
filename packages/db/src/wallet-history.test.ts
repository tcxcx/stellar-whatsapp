import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import {
  createMemoryHarnessStore,
  type HarnessStore,
  type WalletHistoryQuery,
  type WalletHistoryRow,
} from './index';
import { createSqliteHarnessStore } from './sqlite-store';

const migrations = new URL('../migrations/', import.meta.url);
const at = (minute: number) => `2026-12-20T10:${String(minute).padStart(2, '0')}:00.000Z`;
const hash = (digit: string) => digit.repeat(64);
const ana = { customerId: 'ana', workspaceId: 'ws_ana', phone: '15550100001' };
const diego = { customerId: 'diego', workspaceId: 'ws_diego', phone: '15550100002' };
const network = 'stellar-testnet';

async function seed(store: HarnessStore) {
  for (const [person, displayName] of [
    [ana, 'Ana'],
    [diego, 'Diego'],
  ] as const)
    await store.upsertCustomerWallet({
      customerId: person.customerId,
      workspaceId: person.workspaceId,
      displayName,
      whatsappUserId: person.phone,
      passkeyCredentialId: 'passkey_' + person.customerId,
      passkeyPublicKeySpki: 'key_' + person.customerId,
      passkeyRpId: 'pasillo.example',
      passkeyCounter: 0,
      stellarNetwork: network,
      stellarAddress: 'C' + displayName.toUpperCase().padEnd(55, 'A'),
      stellarDeployed: true,
      arcNetwork: 'arc-testnet',
      arcAddress: '0x' + (displayName === 'Ana' ? 'a' : 'd').repeat(40),
      arcDeployed: false,
      holdings: [],
    });
  const approval = (
    owner: typeof ana,
    intentId: string,
    minute: number,
    over: Partial<Parameters<HarnessStore['saveWalletApprovalSession']>[0]> = {}
  ) =>
    store.saveWalletApprovalSession({
      intentId,
      approvalId: null,
      workspaceId: owner.workspaceId,
      customerId: owner.customerId,
      sessionKind: 'transfer',
      tokenHash: 'token_' + intentId,
      channelThreadId: null,
      recipientDisplayName: 'Someone',
      bankDisplayName: '',
      destinationCity: '',
      prepared: {},
      simulation: {},
      steps: [],
      executionResult: null,
      expiresAt: at(59),
      consumedAt: null,
      createdAt: at(minute),
      ...over,
    });
  const movement = (
    owner: typeof ana,
    id: string,
    minute: number,
    over: Partial<Parameters<HarnessStore['upsertWalletCashflowEvent']>[0]> = {}
  ) =>
    store.upsertWalletCashflowEvent({
      id,
      customerId: owner.customerId,
      workspaceId: owner.workspaceId,
      network,
      txHash: hash('0'),
      logIndex: 0,
      direction: 'inflow',
      kind: 'income_inflow',
      provenance: 'stellar_webhook',
      asset: 'USDC',
      currency: 'USD',
      amountMinor: '10000000',
      amountDisplayCents: 100,
      occurredAtMs: Date.parse(at(minute)),
      ...over,
    });
  const link = (
    owner: typeof ana,
    id: string,
    minute: number,
    over: Partial<Parameters<HarnessStore['saveClaimablePaymentLink']>[0]> = {}
  ) =>
    store.saveClaimablePaymentLink({
      id,
      workspaceId: owner.workspaceId,
      senderCustomerId: owner.customerId,
      kind: 'payment_request',
      claimCodeHash: 'code_' + id,
      amountCents: 100,
      currency: 'USD',
      assetCode: 'USDC',
      status: 'open',
      expiresAt: at(59),
      createdAt: at(minute),
      updatedAt: at(minute),
      ...over,
    });

  // Ana sends Diego money from nearby. The network reports it to both of them.
  await approval(ana, 'int_sent', 1, {
    consumedAt: at(20),
    prepared: { actionMetadata: { note: 'Taxi', nearbyCustomerId: 'diego' } },
    executionResult: { status: 'approved', network, txHash: hash('A') },
  });
  const paid = {
    corridor: 'USD-USD',
    sendCurrency: 'USD',
    receiveCurrency: 'USD',
    sendAmountCents: 100,
    feeCents: 0,
    receiveAmountCents: 100,
    status: 'paid',
  } as const;
  await store.saveRemittanceSettlement({
    ...paid,
    settlementId: 'stl_sent',
    workspaceId: ana.workspaceId,
    customerId: ana.customerId,
    quoteId: 'int_sent',
    walletTxHash: hash('A'),
    idempotencyKey: 'approval:int_sent',
    referenceCode: 'PAS-SENT0001',
    metadata: { intentId: 'int_sent' },
  });
  await movement(ana, 'cf_sent', 20, {
    txHash: hash('a'),
    direction: 'outflow',
    kind: 'spending_outflow',
  });
  await movement(diego, 'cf_got', 20, { txHash: hash('a'), counterpartyLabel: 'Ana' });
  // Ana never opened this one.
  await approval(ana, 'int_waiting', 2);
  // An account change is not a payment.
  await approval(ana, 'int_limits', 3, { sessionKind: 'policy_update' });

  // Ana asks Diego for money, once with a plus sign, and he pays the first.
  await approval(ana, 'int_ask', 4, {
    sessionKind: 'payment_request',
    consumedAt: at(4),
    prepared: { actionMetadata: { mode: 'create' } },
    executionResult: { status: 'approved', claimableLink: { id: 'cpl_paid' } },
  });
  await link(ana, 'cpl_paid', 5, { recipientHint: diego.phone, note: 'Dinner' });
  await approval(diego, 'int_pay', 6, {
    sessionKind: 'payment_request',
    prepared: { actionMetadata: { mode: 'pay', requestId: 'cpl_paid' } },
    executionResult: { status: 'approved', whatsappReceipt: { ok: true } },
  });
  await store.saveRemittanceSettlement({
    ...paid,
    settlementId: 'stl_request',
    workspaceId: diego.workspaceId,
    customerId: diego.customerId,
    quoteId: 'payreq_cpl_paid',
    walletTxHash: hash('B'),
    idempotencyKey: 'approval:int_pay',
    referenceCode: 'PAS-PAID0001',
    metadata: { intentId: 'int_pay' },
  });
  await store.recordInboundDepositIfNew({
    customerId: ana.customerId,
    workspaceId: ana.workspaceId,
    network,
    asset: 'USDC',
    amountMinor: '10000000',
    amountDisplayCents: 100,
    currency: 'USD',
    txHash: hash('b'),
    logIndex: 0,
    senderAddress: null,
    source: 'stellar_webhook',
    createdAt: at(21),
  });
  await store.updateClaimablePaymentLinkStatus('cpl_paid', {
    status: 'claimed',
    claimTxHash: hash('B'),
    claimedByCustomerId: diego.customerId,
    updatedAt: at(21),
  });
  await movement(ana, 'cf_paid_in', 21, { txHash: hash('b'), referenceId: 'cpl_paid' });
  await movement(diego, 'cf_paid_out', 21, {
    txHash: hash('b'),
    direction: 'outflow',
    kind: 'spending_outflow',
  });
  await link(ana, 'cpl_open', 7, { recipientHint: '+' + diego.phone });
  await link(ana, 'cpl_other', 7, { recipientHint: '15550100009' });
  await link(ana, 'cpl_gift', 8, { kind: 'claimable_link', recipientHint: diego.phone });

  // Ana sells to Diego. The sign on her counter is not a sale.
  const charge = {
    workspaceId: ana.workspaceId,
    merchantCustomerId: ana.customerId,
    concept: 'Flowers',
    stellarUri: '',
    payUrl: '/pay',
  } as const;
  await store.createMerchantCharge({ ...charge, id: 'mch_sign', mode: 'static_qr' });
  await store.createMerchantCharge({
    ...charge,
    id: 'mch_sale',
    mode: 'dynamic_qr',
    amountCents: 100,
    createdAt: at(9),
  });
  await store.payMerchantChargeAtomic({
    id: 'mch_sale',
    paidAmountCents: 100,
    payerCustomerId: diego.customerId,
    payerAddress: 'G' + 'A'.repeat(55),
    txHash: hash('C'),
    nowIso: at(22),
  });
  await movement(ana, 'cf_sale', 22, { txHash: hash('c'), referenceId: 'mch_sale' });
  await movement(diego, 'cf_refund', 23, {
    txHash: hash('d'),
    kind: 'refund_inflow',
    provenance: 'merchant_pos',
    referenceId: 'mch_sale',
  });

  // Cash, seen first as a session and later as a movement.
  await store.saveAnchorSession({
    id: 'anc_cash',
    customerId: ana.customerId,
    workspaceId: ana.workspaceId,
    network,
    walletAddress: 'G' + 'B'.repeat(55),
    anchorDomain: 'cash.example',
    kind: 'withdraw',
    amountCents: 100,
    expiresAt: at(59),
    createdAt: at(10),
    updatedAt: at(10),
  });
  await movement(ana, 'cf_cash', 24, { txHash: hash('e'), referenceId: 'anc_cash' });

  // An exchange leaves on one network and arrives on another.
  await approval(ana, 'int_exchange', 11, {
    sessionKind: 'cctp_convert',
    consumedAt: at(25),
    executionResult: { status: 'awaiting_conversion', network, txHash: hash('1') },
  });
  await store.saveFxConversion({
    conversionId: 'fxc_1',
    idempotencyKey: 'conv_int_exchange',
    payload: { status: 'unwound_to_source', destinationMintTxHash: '0x' + hash('F') },
    createdAt: at(25),
    updatedAt: at(25),
  });
  await movement(ana, 'cf_burn', 25, { txHash: hash('1'), direction: 'outflow' });
  await movement(ana, 'cf_mint', 26, { network: 'arc-testnet', txHash: '0x' + hash('f') });
  await movement(ana, 'cf_leg', 26, {
    network: 'arc-testnet',
    txHash: '0x' + hash('2'),
    referenceId: 'fxc_1',
  });

  // Money from outside, at the same moment as the last leg.
  await movement(ana, 'cf_outside', 26, { txHash: hash('3') });
}

for (const [implementation, create] of [
  ['memory', createMemoryHarnessStore],
  ['SQLite-backed D1', createSqliteHarnessStore],
] as const) {
  const withStore = async (run: (store: HarnessStore) => Promise<void>) => {
    const store: HarnessStore & { close?(): void } = create();
    try {
      await seed(store);
      await run(store);
    } finally {
      store.close?.();
    }
  };
  const ids = (rows: readonly WalletHistoryRow[]) => rows.map((row) => row.id);
  const own = (rows: readonly WalletHistoryRow[]) => ids(rows.filter((row) => !row.covered));

  test(`wallet history on ${implementation} tells each event once to each person`, () =>
    withStore(async (store) => {
      const all = await store.listWalletHistory({ ...ana, limit: 100 });
      expect(own(all)).toEqual([
        'movement:cf_outside',
        'approval:int_exchange',
        'sale:mch_sale',
        'link:cpl_paid',
        'approval:int_sent',
        'cash:anc_cash',
        'link:cpl_gift',
        'link:cpl_other',
        'link:cpl_open',
        'approval:int_waiting',
      ]);
      expect(own(await store.listWalletHistory({ ...diego, limit: 100 }))).toEqual([
        'movement:cf_refund',
        'link:cpl_paid',
        'movement:cf_got',
        'link:cpl_open',
      ]);
      const stranger = { customerId: 'eve', workspaceId: 'ws_ana', phone: null };
      expect(await store.listWalletHistory({ ...stranger, limit: 100 })).toEqual([]);
    }));

  test(`wallet history on ${implementation} pages through every row once, ties included`, () =>
    withStore(async (store) => {
      const all = ids(await store.listWalletHistory({ ...ana, limit: 100 }));
      expect(all).toHaveLength(18);
      for (const limit of [1, 3, 7]) {
        const seen: string[] = [];
        let after: WalletHistoryQuery['after'];
        for (;;) {
          const rows = await store.listWalletHistory({ ...ana, limit, after });
          seen.push(...ids(rows));
          if (rows.length < limit) break;
          after = rows.at(-1);
        }
        expect(seen).toEqual(all);
      }
    }));

  test(`wallet history on ${implementation} reads chosen rows, and only the owner's`, () =>
    withStore(async (store) => {
      const wanted = ['link:cpl_open', 'link:cpl_other', 'approval:int_sent', 'nonsense'];
      const chosen = (person: typeof ana) =>
        store.listWalletHistory({ ...person, ids: wanted, limit: 10 });
      expect(ids(await chosen(ana))).toEqual([
        'approval:int_sent',
        'link:cpl_other',
        'link:cpl_open',
      ]);
      expect(ids(await chosen(diego))).toEqual(['link:cpl_open']);
      expect(
        ids(await store.listWalletHistory({ ...diego, sources: ['link'], limit: 10 }))
      ).toEqual(['link:cpl_paid', 'link:cpl_open']);
    }));

  test(`wallet history on ${implementation} carries what the other person recorded`, () =>
    withStore(async (store) => {
      const find = async (person: typeof ana, id: string) =>
        (await store.listWalletHistory({ ...person, ids: [id], limit: 1 }))[0];
      expect(await find(diego, 'movement:cf_got')).toMatchObject({
        atMs: Date.parse(at(20)),
        note: 'Taxi',
        nearby: true,
        settlement: { customerId: 'ana', status: 'paid', referenceCode: 'PAS-SENT0001' },
        shop: null,
      });
      expect(await find(diego, 'movement:cf_refund')).toMatchObject({
        shop: { customerId: 'ana', name: 'Ana' },
        note: null,
        nearby: false,
        settlement: null,
      });
      const request = {
        atMs: Date.parse(at(21)),
        ownerName: 'Ana',
        payerName: 'Diego',
        link: { note: 'Dinner', status: 'claimed' },
        settlement: { customerId: 'diego', status: 'paid', referenceCode: 'PAS-PAID0001' },
        receipt: { ok: true },
      };
      expect(await find(diego, 'link:cpl_paid')).toMatchObject(request);
      expect(await find(ana, 'link:cpl_paid')).toMatchObject(request);
      expect(await find(ana, 'sale:mch_sale')).toMatchObject({ payerName: 'Diego' });
      expect(await find(ana, 'approval:int_exchange')).toMatchObject({
        conversionStatus: 'unwound_to_source',
      });
    }));
}

test('requests created before notes were kept get the note their owner wrote', async () => {
  const sqlite = new Database(':memory:');
  try {
    const files = readdirSync(migrations).sort();
    const last = files.findIndex((file) => file.endsWith('_wallet_history.sql'));
    const read = (file: string) => Bun.file(new URL(file, migrations)).text();
    for (const file of files.slice(0, last)) sqlite.exec(await read(file));
    const session = sqlite.prepare(`INSERT INTO wallet_approval_sessions
      (intent_id,workspace_id,customer_id,session_kind,token_hash,recipient_display_name,bank_display_name,
       destination_city,prepared_json,simulation_json,steps_json,execution_result_json,expires_at,created_at)
      VALUES (?,'ws',?,'payment_request',?,'','','',?,'{}','[]',?,'2026-12-20','2026-12-20')`);
    const link = sqlite.prepare(`INSERT INTO claimable_payment_links
      (id,workspace_id,sender_customer_id,kind,claim_code_hash,amount_cents,expires_at,created_at,updated_at)
      VALUES (?,'ws','ana','payment_request',?,1500,'2026-12-20','2026-12-20','2026-12-20')`);
    for (const id of ['cpl_dinner', 'cpl_plain']) link.run(id, id);
    const metadata = (mode: string, note?: string) =>
      JSON.stringify({ actionMetadata: { mode, note } });
    const result = (id: string) => JSON.stringify({ claimableLink: { id } });
    session.run('created', 'ana', 'a', metadata('create', 'Dinner'), result('cpl_dinner'));
    session.run('plain', 'ana', 'b', metadata('create'), result('cpl_plain'));
    session.run('paid', 'diego', 'c', metadata('pay', 'Not the owner'), result('cpl_plain'));
    session.run('waiting', 'ana', 'd', metadata('create', 'Later'), null);

    sqlite.exec(await read(files[last]!));

    expect(sqlite.query('SELECT id, note FROM claimable_payment_links ORDER BY id').all()).toEqual([
      { id: 'cpl_dinner', note: 'Dinner' },
      { id: 'cpl_plain', note: null },
    ]);
  } finally {
    sqlite.close();
  }
});
