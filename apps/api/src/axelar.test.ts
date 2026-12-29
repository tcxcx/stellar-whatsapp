import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { DEMO_WORKSPACE_ID } from '@stellar-whatsapp/db';
import { TREASURY_CHAIN_REGISTRY } from '@stellar-whatsapp/wallet-core';
import { assertFiatCustomerCopy, extractVisibleHtmlText } from './approval/pages';
import { openTreasury } from './testing/treasury';

const ETHEREUM = 'ethereum-sepolia';
const overAxelar = { destinationChain: ETHEREUM, preferredRail: 'axelar' };
const { tokenId } = TREASURY_CHAIN_REGISTRY[ETHEREUM].axelar!.usdc!;
const allowed = {
  allowedRails: ['cctp', 'axelar'],
  allowedChains: ['stellar-testnet', 'arc-testnet', 'base-sepolia', ETHEREUM],
  allowedAssets: ['USDC', 'ITS_TOKEN'],
  allowedAxelarItsTokenIds: [tokenId],
} as const;

describe('a rebalance over Axelar', () => {
  let lab: Awaited<ReturnType<typeof openTreasury>>;
  let warn: ReturnType<typeof spyOn>;
  beforeEach(async () => {
    lab = await openTreasury();
    await lab.setPolicy(allowed);
    warn = spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    lab.close();
    warn.mockRestore();
  });

  const sends = () =>
    lab.world
      .network('stellar-testnet')
      .broadcasts.filter(({ kind }) => kind === 'interchain_transfer');
  const left = () => lab.world.balance('stellar-testnet', lab.accounts.stellar);
  /** Axelar's dollars keep the 7 decimals they had on Stellar. */
  const arrived = () => lab.world.network(ETHEREUM).axelarDollars.get(lab.accounts.evm) ?? 0n;
  const approved = async () => {
    const staged = await lab.stage(overAxelar);
    expect((await lab.decide(staged)).status).toBe(200);
    return staged.transferId;
  };

  test('runs by itself after the passkey, and arrives whole as Axelar’s own dollar', async () => {
    const staged = await lab.stage(overAxelar);
    await lab.pass(staged.transferId, 120);
    expect(sends()).toHaveLength(0);

    await lab.decide(staged);
    await lab.pass(staged.transferId, 60);

    const record = await lab.record(staged.transferId);
    expect(record).toMatchObject({
      status: 'completed',
      rail: 'axelar',
      asset: 'ITS_TOKEN',
      sourceTxHash: sends()[0]?.hash,
      amountSourceMinor: '150000000',
      expectedDestinationMinor: '150000000',
      actualDestinationMinor: '150000000',
    });
    expect(record.destinationTxHash).toStartWith('0x');
    expect([sends().length, left(), arrived()]).toEqual([1, 65_000_000n, 150_000_000n]);
    expect(await lab.spent()).toBe(1_500);
    expect(lab.messages).toEqual([
      '*Rebalance complete.* $15.00 USD (Axelar’s version of the dollar) reached Ethereum Sepolia.',
    ]);
  });

  test('is not reported as arrived while Ethereum can still take it back', async () => {
    lab.world.network(ETHEREUM).settles = false;
    const id = await approved();
    await lab.pass(id, 300);
    expect(arrived()).toBe(150_000_000n);
    expect((await lab.record(id)).status).toBe('attesting_or_verifying');

    lab.world.axelarDelivers = false;
    lab.world.takeBack(ETHEREUM);
    lab.world.network(ETHEREUM).settles = true;
    await lab.pass(id, 600);
    expect([arrived(), (await lab.record(id)).status]).toEqual([0n, 'attesting_or_verifying']);
    expect(lab.messages).toEqual([]);

    lab.world.axelarDelivers = true;
    await lab.pass(id, 600);
    expect([arrived(), (await lab.record(id)).status]).toEqual([150_000_000n, 'completed']);
    expect(sends()).toHaveLength(1);
  });

  test.each([
    ['another amount', { amount: 1n }],
    ['another sender', { sender: 'GBYUJZLFOLSLG65TAT66G4QCP6QX55AOYJYSA2C76RWSTPS73I5A7MME' }],
    ['another account', { recipient: `0x${'9'.repeat(40)}` }],
  ] as const)('is not finished by a delivery of %s', async (_, change) => {
    lab.world.axelarTamper = change;
    const id = await approved();
    await lab.pass(id, 3600);
    expect((await lab.record(id)).status).toBe('attesting_or_verifying');
    expect(lab.messages).toEqual([]);
  });

  test.each(['signing', 'burning', 'burned'] as const)(
    'is sent once when the process stops right after %s is saved',
    async (after) => {
      const id = (
        await lab.stage(overAxelar).then(async (staged) => {
          lab.crash.after = after === 'signing' ? null : after;
          await lab.decide(staged);
          return staged;
        })
      ).transferId;
      await lab.pass(id, 900);
      // A send whose result was lost is never repeated. The network proves that it never happened.
      const status = (await lab.record(id)).status;
      expect(status).toBe(after === 'burning' ? 'failed' : 'completed');
      expect(sends()).toHaveLength(after === 'burning' ? 0 : 1);
      expect(left()).toBe(after === 'burning' ? 80_000_000n : 65_000_000n);
      expect(await lab.spent()).toBe(after === 'burning' ? 0 : 1_500);
    }
  );

  test('that Axelar carried together with an equal one waits for its own delivery', async () => {
    lab.world.axelarBatches = true;
    const first = await approved();
    await lab.pass(first, 300);
    lab.world.axelarDelivers = false;
    const second = await approved();
    await lab.pass(second, 300);
    expect((await lab.record(first)).status).toBe('completed');
    expect((await lab.record(second)).status).toBe('attesting_or_verifying');
    lab.world.axelarDelivers = true;
    await lab.pass(second, 300);
    const [one, other] = [await lab.record(first), await lab.record(second)];
    expect(other.status).toBe('completed');
    expect(other.destinationTxHash).not.toBe(one.destinationTxHash);
  });

  test('is not sent once the account holds too little, or while Stellar costs too much', async () => {
    const staged = await lab.stage(overAxelar);
    lab.world.network('stellar-testnet').resourceFee = 500_000n;
    await lab.decide(staged);
    await lab.pass(staged.transferId, 60);
    expect((await lab.record(staged.transferId)).status).toBe('approved');
    lab.world.fund('stellar-testnet', lab.accounts.stellar, -70_000_000n);
    await lab.pass(staged.transferId, 60);
    expect(await lab.record(staged.transferId)).toMatchObject({
      status: 'failed',
      errorCode: 'TREASURY_BALANCE_TOO_LOW',
    });
    expect(sends()).toHaveLength(0);
  });

  test('whose answer was lost is found again, and not sent twice', async () => {
    lab.world.network('stellar-testnet').lose = 'answers';
    const id = await approved();
    await lab.pass(id, 600);
    expect((await lab.record(id)).status).toBe('completed');
    expect([sends().length, arrived()]).toEqual([1, 150_000_000n]);
  });

  test('that provably never happened gives its budget back', async () => {
    lab.world.network('stellar-testnet').lose = 'requests';
    const id = await approved();
    await lab.pass(id, 600);
    expect(await lab.record(id)).toMatchObject({
      status: 'failed',
      errorCode: 'TREASURY_NEVER_SENT',
    });
    expect([left(), await lab.spent()]).toEqual([80_000_000n, 0]);
  });

  test('waits while a delivery costs more than was approved, and pays no more than that', async () => {
    const staged = await lab.stage(overAxelar);
    lab.world.axelarPrice *= 2;
    await lab.decide(staged);
    await lab.pass(staged.transferId, 120);
    expect(sends()).toHaveLength(0);
    lab.world.axelarPrice /= 2;
    await lab.pass(staged.transferId, 120);
    expect((await lab.record(staged.transferId)).status).toBe('completed');

    const dear = await lab.stage(overAxelar);
    lab.world.axelarPrice *= 2;
    await lab.decide(dear);
    await lab.pass(dear.transferId, 900);
    expect(await lab.record(dear.transferId)).toMatchObject({
      status: 'failed',
      errorCode: 'TREASURY_FEE_ROSE',
    });
    expect(sends()).toHaveLength(1);
  });

  describe('is refused before anything is offered for approval', () => {
    const refused = async (status: number, code: string, change: object = overAxelar) => {
      const response = await lab.ask(change as Record<string, unknown>);
      expect(await response.json()).toMatchObject({ ok: false, code });
      expect(response.status).toBe(status);
      expect(await lab.store.listTreasuryTransfers(DEMO_WORKSPACE_ID)).toHaveLength(0);
      expect(sends()).toHaveLength(0);
    };

    test('while the policy does not allow the asset that arrives', async () => {
      await lab.setPolicy({ ...allowed, allowedAssets: ['USDC'] });
      await refused(403, 'DENY_ASSET_NOT_ALLOWED');
      await refused(403, 'DENY_ASSET_NOT_ALLOWED', { ...overAxelar, asset: 'ITS_TOKEN' });
      await lab.setPolicy({ ...allowed, allowedAxelarItsTokenIds: [`0x${'ab'.repeat(32)}`] });
      await refused(403, 'DENY_AXELAR_ITS_TOKEN_UNAPPROVED');
      await lab.setPolicy({ ...allowed, allowedRails: ['cctp'] });
      await refused(403, 'DENY_RAIL_NOT_ALLOWED');
    });

    test('where Axelar carries no dollars', async () => {
      await refused(403, 'DENY_RAIL_UNSUPPORTED_FOR_ROUTE', { preferredRail: 'axelar' });
      const toBase = { ...overAxelar, destinationChain: 'base-sepolia' };
      await refused(400, 'DENY_RAIL_UNSUPPORTED_FOR_ROUTE', toBase);
      const back = { ...overAxelar, sourceChain: ETHEREUM, destinationChain: 'stellar-testnet' };
      await refused(400, 'DENY_RAIL_UNSUPPORTED_FOR_ROUTE', back);
    });

    test('when Axelar closed the route', async () => {
      lab.world.axelarTrusts.delete(ETHEREUM);
      await refused(503, 'TREASURY_QUOTE_UNAVAILABLE');
    });

    test('when it would cost more of the network’s coin than the policy allows', async () => {
      await lab.setPolicy({ ...allowed, maxNativeGasStroops: '1400000' });
      await refused(403, 'DENY_NATIVE_GAS_EXCEEDED');
    });
  });

  test('never takes the place of Circle’s own route', async () => {
    const { transferId } = await lab.stage({ destinationChain: ETHEREUM });
    expect(await lab.record(transferId)).toMatchObject({ rail: 'cctp', asset: 'USDC' });
  });

  test('tells the owner whether it is ready, and what it would deliver', async () => {
    const readiness = async () => {
      const response = await lab.request('GET', '/v1/treasury/policy');
      const { railReadiness } = (await response.json()) as {
        railReadiness: { rail: string; ready: boolean; reason: string }[];
      };
      return railReadiness.find(({ rail }) => rail === 'axelar');
    };
    const carries = 'what arrives is its own version of the dollar.';
    expect(await readiness()).toMatchObject({
      ready: true,
      reason: expect.stringContaining(carries),
    });
    await lab.setPolicy({ ...allowed, allowedAssets: ['USDC'] });
    expect(await readiness()).toMatchObject({
      ready: false,
      reason: expect.stringContaining('The spending policy allows no route.'),
    });
  });

  test('is allowed by naming the asset alone, on a page that says what it is', async () => {
    await lab.setPolicy({ ...allowed, allowedAssets: ['USDC'], allowedAxelarItsTokenIds: [] });
    const response = await lab.request('PUT', '/v1/treasury/policy', {
      allowedAssets: ['USDC', 'ITS_TOKEN'],
    });
    const body = (await response.json()) as {
      proposedPolicy: { allowedAxelarItsTokenIds: string[] };
      elicitation: { url: string };
    };
    expect(body.proposedPolicy.allowedAxelarItsTokenIds).toEqual([tokenId]);
    const { pathname, search } = new URL(body.elicitation.url);
    const page = await lab.app.request(pathname + search, {}, lab.env);
    const visible = extractVisibleHtmlText(await page.text());
    expect(visible.match(/Axelar’s version of the dollar/g)).toHaveLength(2);
    expect(visible).toContain('Ethereum Sepolia · Test');
    assertFiatCustomerCopy(visible);
  });

  test.each([
    ['en', 'What arrives on Ethereum Sepolia is Axelar’s version of the dollar, not Circle’s.'],
    ['es', 'Lo que llega a Ethereum Sepolia es la versión del dólar de Axelar, no la de Circle.'],
    ['pt', 'O que chega em Ethereum Sepolia é a versão do dólar da Axelar, não a da Circle.'],
    ['ar', 'ما يصل إلى Ethereum Sepolia هو نسخة Axelar من الدولار، وليس نسخة Circle.'],
  ])('says before the passkey what arrives and where, in %s', async (lang, words) => {
    const { pathname, search } = new URL((await lab.stage(overAxelar)).elicitation.url);
    const page = await lab.app.request(`${pathname}${search}&lang=${lang}`, {}, lab.env);
    const visible = extractVisibleHtmlText(await page.text());
    expect(visible).toContain(words);
    expect(visible).toContain('Stellar → Ethereum Sepolia');
    assertFiatCustomerCopy(visible);
  });
});
