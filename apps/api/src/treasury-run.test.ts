import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { DEMO_WORKSPACE_ID } from '@stellar-whatsapp/db';
import { TREASURY_CHAIN_REGISTRY } from '@stellar-whatsapp/wallet-core';
import { assertFiatCustomerCopy, extractVisibleHtmlText } from './approval/pages';
import { readCctpTransfer } from './cctp';
import { mayTreasurySign, onTreasuryChange } from './treasury-run';
import { openTreasury, ownerWallet } from './testing/treasury';

describe('a rebalance', () => {
  let lab: Awaited<ReturnType<typeof openTreasury>>;
  let warn: ReturnType<typeof spyOn>;
  beforeEach(async () => {
    lab = await openTreasury();
    warn = spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    lab.close();
    warn.mockRestore();
  });

  const sent = (network: 'stellar-testnet' | 'arc-testnet') =>
    lab.world.network(network).broadcasts;
  const burns = (network: 'stellar-testnet' | 'arc-testnet') =>
    sent(network).filter(({ kind }) => kind.startsWith('deposit'));
  const toStellar = { sourceChain: 'arc-testnet', destinationChain: 'stellar-testnet' };
  const pendingApprovals = async () =>
    (await lab.store.listPendingApprovals(DEMO_WORKSPACE_ID, 'pending')).filter(
      ({ actionType }) => actionType === 'wallet.execute_treasury_transfer'
    );

  test('runs by itself once the owner approves it, and says when the money arrived', async () => {
    const staged = await lab.stage();
    await lab.pass(staged.transferId, 120);
    expect(sent('stellar-testnet')).toHaveLength(0);
    expect(await lab.spent()).toBe(0);

    expect((await lab.decide(staged)).status).toBe(200);
    await lab.pass(staged.transferId, 60);

    const record = await lab.record(staged.transferId);
    expect(record).toMatchObject({
      status: 'completed',
      sourceTxHash: burns('stellar-testnet')[0]?.hash,
      actualDestinationMinor: '14981862',
      errorCode: null,
    });
    expect(record.destinationTxHash).toStartWith('0x');
    expect(record.history.map(({ status }) => status)).toEqual([
      'staged_approval',
      'approved',
      'completed',
    ]);
    expect(lab.world.balance('stellar-testnet', lab.accounts.stellar)).toBe(65_000_000n);
    expect(lab.world.balance('arc-testnet', lab.accounts.evm)).toBe(94_981_862n);
    expect(await lab.spent()).toBe(1_500);
    expect(lab.messages).toEqual(['*Rebalance complete.* $14.98 USD reached Arc.']);
  });

  test('brings money back from Arc, and it arrives whole', async () => {
    const staged = await lab.stage(toStellar);
    await lab.decide(staged);
    await lab.pass(staged.transferId, 60);
    expect(await lab.record(staged.transferId)).toMatchObject({
      status: 'completed',
      actualDestinationMinor: '150000000',
    });
    expect(lab.world.balance('stellar-testnet', lab.accounts.stellar)).toBe(95_000_000n);
    expect(lab.messages).toEqual(['*Rebalance complete.* $15.00 USD reached Stellar.']);
  });

  test('nobody approved is never signed, and expires without a message', async () => {
    const { transferId } = await lab.stage();
    await lab.pass(transferId, 3600);
    expect(sent('stellar-testnet')).toHaveLength(0);
    expect(await lab.record(transferId)).toMatchObject({
      status: 'expired',
      errorCode: 'TREASURY_TOO_LATE',
    });
    expect(await lab.spent()).toBe(0);
    expect(lab.messages).toEqual([]);
  });

  test('that the owner declined is never signed', async () => {
    const staged = await lab.stage();
    expect((await lab.decide(staged, 'rejected')).status).toBe(200);
    await lab.pass(staged.transferId, 3600);
    expect(sent('stellar-testnet')).toHaveLength(0);
    expect((await lab.record(staged.transferId)).status).toBe('cancelled');
    expect(lab.messages).toEqual([]);
  });

  test('is not signed by an approval that no passkey gave', async () => {
    const { transferId, approval } = await lab.stage();
    await lab.store.decideApproval({
      workspaceId: DEMO_WORKSPACE_ID,
      approvalId: approval.id,
      actorUserId: (await lab.record(transferId)).customerId,
      decision: 'approved',
    });
    await lab.pass(transferId, 60);
    expect(sent('stellar-testnet')).toHaveLength(0);
    expect(await lab.record(transferId)).toMatchObject({
      status: 'failed',
      errorCode: 'TREASURY_REFUSED',
    });
    expect(await lab.spent()).toBe(0);
  });

  test.each([
    ['freezes the policy', { killSwitchEngaged: true }],
    ['changes the policy', { maxDailyVolumeUsdCents: 9_000 }],
  ])('is not signed when somebody %s after the approval', async (_, change) => {
    const staged = await lab.stage();
    await lab.pass(staged.transferId, 1);
    await lab.decide(staged);
    await lab.setPolicy(change);
    await lab.pass(staged.transferId, 60);
    expect(sent('stellar-testnet')).toHaveLength(0);
    expect(await lab.record(staged.transferId)).toMatchObject({
      status: 'failed',
      errorCode: 'TREASURY_REFUSED',
    });
    expect(await lab.spent()).toBe(0);
    expect(lab.messages).toEqual([
      '*Your rebalance did not start.* Your spending policy no longer allowed it. No money moved.',
    ]);
  });

  test('stops between its two transactions when the policy is frozen', async () => {
    const staged = await lab.stage();
    await lab.decide(staged);
    await lab.pass(staged.transferId, 1);
    expect(sent('stellar-testnet').map(({ kind }) => kind)).toEqual(['approve']);
    await lab.setPolicy({ killSwitchEngaged: true });
    await lab.pass(staged.transferId, 60);
    expect(burns('stellar-testnet')).toHaveLength(0);
    expect((await lab.record(staged.transferId)).errorCode).toBe('TREASURY_REFUSED');
    expect(await lab.spent()).toBe(0);
  });

  test.each([
    ['CCTP', {}, '/v2/burn/USDC/fees/', 2],
    [
      'Axelar',
      { destinationChain: 'ethereum-sepolia', preferredRail: 'axelar' },
      'estimateITSFee',
      1,
    ],
  ])(
    'over %s stays when the policy is frozen while it is being priced and signed',
    async (_name, route, price, reads) => {
      await lab.setPolicy({
        allowedRails: ['cctp', 'axelar'],
        allowedChains: ['stellar-testnet', 'arc-testnet', 'ethereum-sepolia'],
        allowedAssets: ['USDC', 'ITS_TOKEN'],
        allowedAxelarItsTokenIds: [
          TREASURY_CHAIN_REGISTRY['ethereum-sepolia'].axelar!.usdc.tokenId,
        ],
      });
      const staged = await lab.stage(route);
      await lab.decide(staged);
      const network = globalThis.fetch;
      let seen = 0;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.includes(price) && ++seen === reads)
          await lab.setPolicy({ killSwitchEngaged: true });
        return network(input, init);
      }) as typeof fetch;
      await lab.pass(staged.transferId, 300);
      expect(seen).toBeGreaterThanOrEqual(reads);
      expect(sent('stellar-testnet').filter(({ kind }) => kind !== 'approve')).toHaveLength(0);
      expect((await lab.record(staged.transferId)).errorCode).toBe('TREASURY_REFUSED');
      expect(await lab.spent()).toBe(0);
    }
  );

  test('is not signed when another one used up the budget first', async () => {
    await lab.setPolicy({ maxDailyVolumeUsdCents: 6_000 });
    const first = await lab.stage({ amountUsdCents: 5_000 });
    const second = await lab.stage({ amountUsdCents: 5_000 });
    await lab.decide(first);
    await lab.decide(second);
    await lab.pass(first.transferId, 60);
    await lab.pass(second.transferId, 60);
    expect((await lab.record(first.transferId)).status).toBe('completed');
    expect((await lab.record(second.transferId)).errorCode).toBe('TREASURY_REFUSED');
    expect(burns('stellar-testnet')).toHaveLength(1);
    expect(await lab.spent()).toBe(5_000);
  });

  test('counts against the limit even when the database loses the write that counts it', async () => {
    await lab.setPolicy({ maxDailyVolumeUsdCents: 5_000 });
    const first = await lab.stage({ amountUsdCents: 5_000 });
    const second = await lab.stage({ amountUsdCents: 5_000 });
    await lab.store.d1.exec(
      "CREATE TRIGGER lost BEFORE UPDATE OF daily_spent_usd_cents ON treasury_policies BEGIN SELECT RAISE(ABORT, 'write lost'); END"
    );
    await lab.decide(first);
    await lab.pass(first.transferId, 30);
    expect(sent('stellar-testnet')).toHaveLength(0);

    await lab.store.d1.exec('DROP TRIGGER lost');
    await lab.pass(first.transferId, 60);
    expect((await lab.record(first.transferId)).status).toBe('completed');
    expect(await lab.spent()).toBe(5_000);

    await lab.decide(second);
    await lab.pass(second.transferId, 60);
    expect((await lab.record(second.transferId)).errorCode).toBe('TREASURY_REFUSED');
    expect(burns('stellar-testnet')).toHaveLength(1);
  });

  test('is signed only for the terms and the workspace it was approved for', async () => {
    const staged = await lab.stage();
    const transfer = await readCctpTransfer(lab.env, staged.transferId);
    if (!transfer) throw new Error('no transfer');
    lab.world.network('stellar-testnet').offline = true;
    await lab.decide(staged);
    const { terms } = transfer;
    const other = (change: object) =>
      mayTreasurySign(lab.env, { ...transfer, terms: { ...terms, ...change } });
    expect(await other({ recipient: ownerWallet.evm })).toBe('no');
    expect(await other({ amount: '50000000' })).toBe('no');
    expect(await other({ maxFee: '900000' })).toBe('no');
    const elsewhere = { ...lab.env, TREASURY_WORKSPACE_ID: 'ws_another' };
    expect(await mayTreasurySign(elsewhere, transfer)).toBe('no');
    expect(await mayTreasurySign(lab.env, transfer)).toBe('yes');
  });

  test.each([
    { destinationAddress: ownerWallet.evm },
    { expectedDestinationMinor: '1' },
    { nativeGasFeeMinor: '50000000' },
  ])('is not signed when its record now says %p', async (change) => {
    const staged = await lab.stage();
    await lab.pass(staged.transferId, 1);
    await lab.decide(staged);
    const approved = await lab.record(staged.transferId);
    await lab.store.saveTreasuryTransfer({ ...approved, ...change });
    await lab.pass(staged.transferId, 60);
    expect(sent('stellar-testnet')).toHaveLength(0);
    expect((await lab.record(staged.transferId)).errorCode).toBe('TREASURY_REFUSED');
  });

  test('is sent once and counted once when the first try stops halfway', async () => {
    const staged = await lab.stage();
    await lab.pass(staged.transferId, 1);
    await lab.decide(staged);
    lab.world.network('stellar-testnet').offline = true;
    await lab.pass(staged.transferId, 30);
    expect(await lab.spent()).toBe(1_500);
    expect((await lab.record(staged.transferId)).status).toBe('approved');
    lab.world.network('stellar-testnet').offline = false;
    await lab.pass(staged.transferId, 60);
    expect((await lab.record(staged.transferId)).status).toBe('completed');
    expect(await lab.spent()).toBe(1_500);
    expect(burns('stellar-testnet')).toHaveLength(1);
  });

  test('that provably never left gives its budget back and says where the money is', async () => {
    const staged = await lab.stage();
    await lab.pass(staged.transferId, 1);
    const stellar = lab.world.network('stellar-testnet');
    stellar.allowances.set(lab.accounts.stellar.toLowerCase(), 15_000_000n);
    stellar.lose = 'requests';
    await lab.decide(staged);
    await lab.pass(staged.transferId, 60);
    expect((await lab.record(staged.transferId)).status).toBe('source_submitted');
    expect(await lab.spent()).toBe(1_500);
    await lab.pass(staged.transferId, 300);
    expect(await lab.record(staged.transferId)).toMatchObject({
      status: 'failed',
      errorCode: 'TREASURY_NEVER_SENT',
    });
    expect(await lab.spent()).toBe(0);
    expect(lab.world.balance('stellar-testnet', lab.accounts.stellar)).toBe(80_000_000n);
    expect(lab.messages).toEqual([
      '*Your rebalance did not go through.* The money is still on Stellar.',
    ]);
  });

  test('stays open while the network has not confirmed it, and nobody is told it arrived', async () => {
    const staged = await lab.stage(toStellar);
    await lab.pass(staged.transferId, 1);
    const arc = lab.world.network('arc-testnet');
    arc.allowances.set(lab.accounts.evm, 15_000_000n);
    arc.hold = true;
    await lab.decide(staged);
    await lab.pass(staged.transferId, 900);
    expect((await lab.record(staged.transferId)).status).toBe('source_submitted');
    expect(await lab.spent()).toBe(1_500);
    expect(lab.messages).toEqual([]);
    const view = await lab.request('GET', `/v1/treasury/transfers/${staged.transferId}`);
    expect(await view.json()).toMatchObject({ transfer: { submissionUncertain: true } });

    arc.hold = false;
    lab.world.mine('arc-testnet');
    await lab.pass(staged.transferId, 900);
    expect((await lab.record(staged.transferId)).status).toBe('completed');
    expect(burns('arc-testnet')).toHaveLength(1);
  });

  test('is corrected when the network removes the transfer it had confirmed', async () => {
    const staged = await lab.stage(toStellar);
    await lab.pass(staged.transferId, 1);
    const arc = lab.world.network('arc-testnet');
    arc.allowances.set(lab.accounts.evm, 15_000_000n);
    arc.settles = false;
    lab.world.attests = false;
    await lab.decide(staged);
    await lab.pass(staged.transferId, 60);
    expect((await lab.record(staged.transferId)).status).toBe('attesting_or_verifying');

    lab.world.takeBack('arc-testnet');
    await lab.pass(staged.transferId, 1800);
    const record = await lab.record(staged.transferId);
    expect(record).toMatchObject({ status: 'failed', errorCode: 'TREASURY_NEVER_SENT' });
    expect(record.history.map(({ status }) => status)).toContain('source_submitted');
    expect(await lab.spent()).toBe(0);
    expect(lab.world.balance('arc-testnet', lab.accounts.evm)).toBe(80_000_000n);
    expect(burns('arc-testnet')).toHaveLength(1);
  });

  test('answers the owner even when it starts before the approval is written down', async () => {
    const staged = await lab.stage();
    const { getTreasuryTransferByApprovalId } = lab.store;
    lab.store.getTreasuryTransferByApprovalId = async (approvalId) => {
      const stale = await getTreasuryTransferByApprovalId(approvalId);
      lab.store.getTreasuryTransferByApprovalId = getTreasuryTransferByApprovalId;
      await lab.pass(staged.transferId, 30);
      return stale;
    };
    expect((await lab.decide(staged)).status).toBe(200);
    await lab.pass(staged.transferId, 60);
    expect((await lab.record(staged.transferId)).status).toBe('completed');
    expect(burns('stellar-testnet')).toHaveLength(1);
  });

  test('writes the same result down once, however often the network reports it', async () => {
    const staged = await lab.stage();
    await lab.decide(staged);
    await lab.pass(staged.transferId, 60);
    const before = await lab.record(staged.transferId);
    const transfer = await readCctpTransfer(lab.env, staged.transferId);
    await onTreasuryChange(lab.env, transfer!);
    expect(await lab.record(staged.transferId)).toEqual(before);
    expect(lab.messages).toHaveLength(1);
  });

  test('asked for twice with the same key is one rebalance', async () => {
    const first = await lab.stage({ idempotencyKey: 'once' });
    const again = await lab.ask({ idempotencyKey: 'once' });
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({
      idempotentReplay: true,
      transferId: first.transferId,
    });
    const other = await lab.ask({ idempotencyKey: 'once', amountUsdCents: 1_600 });
    expect(other.status).toBe(409);
    expect(await pendingApprovals()).toHaveLength(1);
  });

  test('shows the owner the route, the amount and every cost before the passkey', async () => {
    const { elicitation } = await lab.stage();
    const url = new URL(elicitation.url);
    const page = await lab.app.request(url.pathname + url.search, {}, lab.env);
    expect(page.headers.get('x-frame-options')).toBe('DENY');
    expect(page.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    const html = await page.text();
    for (const shown of [
      'Stellar → Arc',
      '$15.00 USD',
      '$14.981862',
      '$0.018138',
      '0.10 lumens',
      'If Circle cannot deliver it, at most',
      '$0.10',
      `Account ending in ${lab.accounts.evm.slice(-6)}`,
      'Test money',
    ])
      expect(html).toContain(shown);
    expect(html).toContain('Rebalance approved');
    expect(html).not.toContain('Operation confirmed');
  });

  test.each([
    ['en', 'Arrives, at least'],
    ['es', 'Llega, como mínimo'],
    ['pt', 'Chega, no mínimo'],
    ['ar', 'الحد الأدنى الذي سيصل'],
  ])('reads in plain words in %s', async (lang, arrives) => {
    const url = new URL((await lab.stage()).elicitation.url);
    const page = await lab.app.request(`${url.pathname}${url.search}&lang=${lang}`, {}, lab.env);
    const visible = extractVisibleHtmlText(await page.text());
    expect(visible).toContain(arrives);
    assertFiatCustomerCopy(visible);
  });

  describe('is refused before anything is offered for approval', () => {
    const refusedWith = async (status: number, body: object, change?: Record<string, unknown>) => {
      const response = await lab.ask(change);
      expect(await response.json()).toMatchObject(body);
      expect(response.status).toBe(status);
      expect(await pendingApprovals()).toHaveLength(0);
      expect(await lab.store.listTreasuryTransfers(DEMO_WORKSPACE_ID)).toHaveLength(0);
    };

    test.each([
      ['TREASURY_STELLAR_SECRET', {}],
      ['TREASURY_WORKSPACE_ID', {}],
      ['CCTP_TRANSFERS', {}],
      ['TREASURY_EVM_PRIVATE_KEY', {}],
      ['TREASURY_EVM_PRIVATE_KEY', toStellar],
      ['TREASURY_STELLAR_SECRET', toStellar],
      ['STELLAR_SPONSOR_SECRET', toStellar],
    ])('when %s is not set', async (setting, route) => {
      Object.assign(lab.env, { [setting]: undefined });
      const body = { code: 'PROVIDER_NOT_CONFIGURED', missingEnvVars: [setting] };
      await refusedWith(503, body, route);
      const destinationAddress = route === toStellar ? lab.accounts.stellar : lab.accounts.evm;
      await refusedWith(503, body, { ...route, destinationAddress });
    });

    test('when a treasury key is set but cannot be used', async () => {
      Object.assign(lab.env, { TREASURY_STELLAR_SECRET: 'not-a-key' });
      await refusedWith(503, {
        code: 'PROVIDER_NOT_CONFIGURED',
        missingEnvVars: ['TREASURY_STELLAR_SECRET'],
      });
    });

    test('when the receiving account is not one of its own', async () => {
      const someoneElse = '0x' + '9'.repeat(40);
      await lab.setPolicy({ allowedDestinations: [someoneElse] });
      await refusedWith(
        403,
        { code: 'DENY_EXTERNAL_DESTINATION_FORBIDDEN' },
        { destinationAddress: someoneElse }
      );
    });

    test('when another workspace holds the treasury keys', async () => {
      Object.assign(lab.env, { TREASURY_WORKSPACE_ID: 'ws_someone_else' });
      await refusedWith(503, {
        code: 'PROVIDER_NOT_CONFIGURED',
        missingEnvVars: ['TREASURY_WORKSPACE_ID'],
      });
      const quote = await lab.request('POST', '/v1/treasury/quote', {
        sourceChain: 'stellar-testnet',
        destinationChain: 'arc-testnet',
        asset: 'USDC',
        amountUsdCents: 1_500,
        destinationAddress: lab.accounts.evm,
      });
      expect(await quote.json()).toMatchObject({
        quote: { executionAvailable: false, sourceAddress: null },
      });
    });

    test('when the account holds too little', async () => {
      lab.world.fund('stellar-testnet', lab.accounts.stellar, -70_000_000n);
      await refusedWith(409, { code: 'TREASURY_NOT_READY' });
    });

    test('when the account cannot pay the network', async () => {
      lab.world.network('stellar-testnet').coins.set(lab.accounts.stellar.toLowerCase(), 900_000n);
      await refusedWith(409, { code: 'TREASURY_NOT_READY' });
    });

    test('when its account on the other side could not pay for the delivery', async () => {
      lab.world.fund('arc-testnet', lab.accounts.evm, -79_900_001n);
      await refusedWith(409, {
        code: 'TREASURY_NOT_READY',
        error:
          'The treasury account on Arc needs $0.10 USD to deliver the money itself if Circle does not.',
      });
    });

    test('when all it may cost is more than the policy allows', async () => {
      await lab.setPolicy({ maxBridgeFeeUsdCents: 11 });
      await refusedWith(403, { code: 'DENY_BRIDGE_FEE_EXCEEDED' });
      await lab.setPolicy({ maxBridgeFeeUsdCents: 12 });
      expect((await lab.ask()).status).toBe(201);
    });

    test.each([
      ['stellar-testnet', 'Stellar'],
      ['arc-testnet', 'Arc'],
    ] as const)('when its account on %s cannot be read', async (network, place) => {
      lab.world.network(network).offline = true;
      const error = `The treasury account on ${place} cannot be read right now.`;
      await refusedWith(409, { code: 'TREASURY_NOT_READY', error });
    });

    test('when the receiving account cannot hold the money', async () => {
      lab.world.network('stellar-testnet').offline = true;
      await refusedWith(409, { code: 'TREASURY_NOT_READY' }, toStellar);
    });

    test('when the treasury key also belongs to a customer wallet', async () => {
      const wallet = await lab.store.getCustomerWallet(
        (await lab.store.getTreasuryPolicy(DEMO_WORKSPACE_ID))!.customerId
      );
      await lab.store.upsertCustomerWallet({
        ...wallet!,
        customerId: 'customer_one',
        whatsappUserId: null,
        stellarAddress: lab.accounts.stellar,
      });
      await refusedWith(409, { code: 'TREASURY_ACCOUNT_SHARED' });
    });

    test('when the fee would take all of it', async () => {
      await refusedWith(400, { code: 'AMOUNT_TOO_SMALL' }, { amountUsdCents: 1 });
    });

    test('when it is more than the policy allows', async () => {
      await refusedWith(403, { code: 'DENY_SINGLE_TX_LIMIT' }, { amountUsdCents: 5_001 });
    });
  });
});
