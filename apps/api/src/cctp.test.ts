import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { ProviderNotConfiguredError } from '@stellar-whatsapp/intelligence';
import type { TreasuryChainId } from '@stellar-whatsapp/wallet-core';
import { outsideWallet } from '../../../packages/wallet-evm/src/testing/cctp-world';
import {
  cctpBurnCalls,
  type CctpBurnSource,
  type CctpPermission,
  type CctpPurpose,
  cctpStatus,
  cctpTerms,
  quoteCctp,
  quoteCctpNetworkCost,
  readCctpBalances,
  readCctpMessage,
  startCctpTransfer,
} from './cctp';
import type { CctpOwner } from './cctp-transfers';
import { openCctp, treasuryKeys } from './testing/cctp';

const customer = 'CAUPRCMCHEIDB5ZNPBL2H3PCPF3KIJBC6SN2WL4DLNF2D56FXPGZ3WZY';
const arcRecipient = '0xf05922ba79493d173d859a44bc5f9bbb94b487a6';
const treasury = { stellar: treasuryKeys.stellar.publicKey(), evm: treasuryKeys.evm.address };

/** Burns on the public test networks that Circle attested, read back from its sandbox API. */
const realStellarToArc = {
  burnTxHash: 'c1921b6e4333126d56af072ae087f46c7544c8e8d2bc905c4a107bb0b29c9809',
  sender: 'GBYUJZLFOLSLG65TAT66G4QCP6QX55AOYJYSA2C76RWSTPS73I5A7MME',
  message:
    '0x000000010000001b0000001af61904ee728903fa7b58e2762df58430e33041c80e45595fcf0c1e1e9ed300f3da6f9ee0786c812344d82817ef19b648b4af120f8bd10bf658e6b99eacff24b80000000000000000000000008fe6b999dc680ccfdd5bf7eb0974218be2542daa0000000000000000000000000000000000000000000000000000000000000000000007d0000007d0000000015045cd5ec0729a768fd5ad02505852df4f028dce830e5ac52209ba48483b2f01000000000000000000000000f05922ba79493d173d859a44bc5f9bbb94b487a600000000000000000000000000000000000000000000000000000000002dc6c07144e56572e4b37bb304fde372027fa17ef40ec27120685ff46d29be5fda3a0f000000000000000000000000000000000000000000000000000000000000d23e000000000000000000000000000000000000000000000000000000000000d23e0000000000000000000000000000000000000000000000000000000000000000636374702d666f72776172640000000000000000000000000000000000000000',
} as const;
const realArcToStellar = {
  id: 'proof_a2s_my93jeas',
  burnTxHash: '0x6e2f6c6069037ed16eeb54f4a8769b054f0aaae74ba70d33a8b798e274043f9a',
  message:
    '0x000000010000001a0000001bd95bb1456da9b8d22485c38d47c3774ab9354ee3af7121b15aedc820f95229540000000000000000000000008fe6b999dc680ccfdd5bf7eb0974218be2542daada6f9ee0786c812344d82817ef19b648b4af120f8bd10bf658e6b99eacff24b83de86ac50b47eaf2840fe23e48179551660fd1072fba6f445d4a6bd7af4ab93e000007d0000007d00000000100000000000000000000000036000000000000000000000000000000000000003de86ac50b47eaf2840fe23e48179551660fd1072fba6f445d4a6bd7af4ab93e000000000000000000000000000000000000000000000000000000000010c8e0000000000000000000000000f05922ba79493d173d859a44bc5f9bbb94b487a600000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000384341555052434d434845494442355a4e50424c32483350435046334b494a424336534e32574c34444c4e4632443536465850475a33575a59acd72a478a4859214f6be5813b0e66a7c00e1a2b6d92d97eb2bf934e687bb1bf',
} as const;

describe('Circle messages from real test network transfers', () => {
  const real = async () => [
    {
      terms: await cctpTerms({
        id: 'proof_s2a_first',
        purpose: 'treasury',
        from: 'stellar-testnet',
        to: 'arc-testnet',
        sender: realStellarToArc.sender,
        recipient: arcRecipient,
        amount: '3000000',
        maxFee: '53822',
        finality: 2000,
      }),
      message: realStellarToArc.message,
      received: '2946178',
    },
    {
      terms: await cctpTerms({
        id: realArcToStellar.id,
        purpose: 'treasury',
        from: 'arc-testnet',
        to: 'stellar-testnet',
        sender: arcRecipient,
        recipient: customer,
        amount: '1100000',
        maxFee: '0',
        finality: 2000,
      }),
      message: realArcToStellar.message,
      received: '1100000',
    },
  ];

  test('are accepted for the terms that made them, and say what arrives', async () => {
    for (const { terms, message, received } of await real())
      expect(readCctpMessage(terms, message)).toMatchObject({ received, expires: false });
  });

  test('are refused when any agreed term differs', async () => {
    for (const { terms, message } of await real()) {
      const changes = [
        { amount: String(BigInt(terms.amount) + 1n) },
        { sender: terms.from === 'stellar-testnet' ? treasury.stellar : treasury.evm },
        { recipient: terms.to === 'stellar-testnet' ? treasury.stellar : treasury.evm },
        { [terms.to === 'arc-testnet' ? 'to' : 'from']: 'avalanche-fuji' },
        ...(terms.maxFee === '0' ? [] : [{ maxFee: '1' }]),
        ...(terms.to === 'stellar-testnet' ? [{ id: 'someone_else' }] : []),
      ] as const;
      for (const change of changes) {
        const { hookData: _, ...input } = { ...terms, ...change };
        const wrong = { ...(await cctpTerms(input)) };
        expect(() => readCctpMessage(wrong, message)).toThrow('CCTP_MESSAGE_MISMATCH');
      }
    }
  });
});

describe('a transfer', () => {
  let lab: ReturnType<typeof openCctp>;
  let warn: ReturnType<typeof spyOn>;
  let maySign: () => CctpPermission;
  beforeEach(() => {
    maySign = () => 'yes';
    lab = openCctp({}, { treasury: { maySign: async () => maySign() } });
    warn = spyOn(console, 'warn').mockImplementation(() => undefined);
    lab.world.fund('stellar-testnet', treasury.stellar, 100_000_000n);
    lab.world.fund('arc-testnet', treasury.evm, 100_000_000n);
  });
  afterEach(() => {
    lab.restore();
    warn.mockRestore();
  });

  async function begin(
    route: { from: TreasuryChainId; to: TreasuryChainId; sender: string; recipient: string },
    options: {
      purpose?: CctpPurpose;
      burn?: CctpBurnSource;
      maxNetworkCost?: string;
    } = {}
  ) {
    const amount = '25000000';
    const { maxFee, finality } = await quoteCctp({ ...route, amount });
    const terms = await cctpTerms({
      id: 'transfer_one',
      purpose: options.purpose ?? 'treasury',
      ...route,
      amount,
      maxFee,
      finality,
      ...(options.maxNetworkCost ? { maxNetworkCost: options.maxNetworkCost } : {}),
    });
    const burn = options.burn ?? { by: 'worker', before: Date.now() + 600_000 };
    await startCctpTransfer(lab.env, terms, burn);
    return terms;
  }
  const toArc = {
    from: 'stellar-testnet',
    to: 'arc-testnet',
    sender: treasury.stellar,
    recipient: arcRecipient,
  } as const;
  const toStellar = {
    from: 'arc-testnet',
    to: 'stellar-testnet',
    sender: treasury.evm,
    recipient: customer,
  } as const;
  const burns = (id: TreasuryChainId) =>
    lab.world.network(id).broadcasts.filter(({ kind }) => kind.startsWith('deposit'));
  const deliveries = () =>
    lab.world.network('arc-testnet').broadcasts.filter(({ kind }) => kind === 'receiveMessage');
  const mints = () =>
    lab.world
      .network('stellar-testnet')
      .broadcasts.filter(({ kind }) => kind === 'mint_and_forward');

  test('from Stellar burns once and ends when Arc has the money', async () => {
    const terms = await begin(toArc);
    const { progress } = await lab.pass(terms.id, 60);
    expect(progress).toMatchObject({ at: 'done', received: '24981862' });
    expect(lab.world.balance('arc-testnet', arcRecipient)).toBe(24_981_862n);
    expect(lab.world.balance('stellar-testnet', treasury.stellar)).toBe(75_000_000n);
    expect(burns('stellar-testnet')).toHaveLength(1);
    expect(lab.booked(terms.id)).toBeNull();
  });

  test('into Stellar is minted by this Worker and arrives whole', async () => {
    const terms = await begin(toStellar);
    const { progress } = await lab.pass(terms.id, 60);
    expect(progress).toMatchObject({ at: 'done', received: '25000000' });
    expect(progress).toHaveProperty('mintTxHash', mints()[0]?.hash);
    expect(lab.world.balance('stellar-testnet', customer)).toBe(25_000_000n);
    expect(burns('arc-testnet')).toHaveLength(1);
  });

  test.each([
    'arc-testnet',
    'avalanche-fuji',
    'ethereum-sepolia',
    'base-sepolia',
    'arbitrum-sepolia',
  ] as const)('finds a burn made in an outside wallet on %s without being told', async (from) => {
    lab.world.fund(from, outsideWallet.address, 30_000_000n);
    const terms = await begin(
      { from, to: 'stellar-testnet', sender: outsideWallet.address, recipient: customer },
      { purpose: 'deposit', burn: { by: 'wallet' } }
    );
    expect((await lab.pass(terms.id, 3600)).progress.at).toBe('waiting');
    const node = lab.world.network(from);
    node.height += 1_500;
    const { approve, burn } = cctpBurnCalls(terms);
    await lab.world.pay(from, outsideWallet, [approve, burn]);
    const { progress } = await lab.pass(terms.id, 900);
    expect(progress).toMatchObject({ at: 'done', burnTxHash: node.logs[0]?.hash });
    expect(lab.world.balance('stellar-testnet', customer)).toBeGreaterThan(24_990_000n);
  });

  test.each([
    ['stellar-testnet', toArc],
    ['arc-testnet', toStellar],
  ] as const)(
    'never burns again on %s when the answer to the burn is lost',
    async (from, route) => {
      const terms = await begin(route);
      lab.world.network(from).lose = 'answers';
      await lab.pass(terms.id, 30);
      lab.world.network(from).lose = null;
      expect((await lab.pass(terms.id, 600)).progress.at).toBe('done');
      expect(burns(from)).toHaveLength(1);
    }
  );

  test.each([
    ['never saw', { lose: 'requests' }, 'request lost'],
    ['refused', { refuses: true }, 'STELLAR_SEND_ERROR'],
  ] as const)('a burn Stellar %s ends failed once its deadline has passed', async (...given) => {
    const [, trouble, logged] = given;
    const stellar = lab.world.network('stellar-testnet');
    stellar.allowances.set(treasury.stellar.toLowerCase(), 25_000_000n);
    const terms = await begin(toArc);
    Object.assign(stellar, trouble);
    const early = await lab.pass(terms.id, 100);
    expect(early.progress.at).toBe('burning');
    expect(JSON.stringify(warn.mock.calls)).toContain(logged);
    const { progress } = await lab.pass(terms.id, 60);
    expect(progress).toEqual({ at: 'failed', reason: 'never_sent' });
    expect(burns('stellar-testnet')).toHaveLength(1);
    expect(lab.world.balance('stellar-testnet', treasury.stellar)).toBe(100_000_000n);
  });

  test('a burn an EVM network never saw is made impossible, then ends failed', async () => {
    const arc = lab.world.network('arc-testnet');
    arc.allowances.set(treasury.evm, 25_000_000n);
    const terms = await begin(toStellar);
    arc.lose = 'requests';
    expect((await lab.pass(terms.id, 60)).progress.at).toBe('burning');
    arc.lose = null;
    const { progress } = await lab.pass(terms.id, 600);
    expect(progress).toEqual({ at: 'failed', reason: 'never_sent' });
    expect(burns('arc-testnet')).toHaveLength(1);
    expect(arc.broadcasts.at(-1)?.kind).toBe('empty');
    expect(lab.world.balance('arc-testnet', treasury.evm)).toBe(100_000_000n);
  });

  test('a burn that lands late is followed to the end, not reported as failed', async () => {
    const arc = lab.world.network('arc-testnet');
    arc.allowances.set(treasury.evm, 25_000_000n);
    const terms = await begin(toStellar);
    arc.hold = true;
    const slow = await lab.pass(terms.id, 400);
    expect([slow.progress.at, cctpStatus(slow)]).toEqual(['burning', 'checking']);
    arc.hold = false;
    lab.world.mine('arc-testnet');
    expect((await lab.pass(terms.id, 600)).progress.at).toBe('done');
    expect(burns('arc-testnet')).toHaveLength(1);
  });

  describe('whose burn one node loses sight of', () => {
    async function mined() {
      const arc = lab.world.network('arc-testnet');
      arc.allowances.set(treasury.evm, 25_000_000n);
      const terms = await begin(toStellar);
      arc.hold = true;
      expect((await lab.pass(terms.id, 6)).progress.at).toBe('burning');
      arc.hold = false;
      const nonce = arc.sequences.get(treasury.evm) ?? 0;
      lab.world.mine('arc-testnet');
      const hash = burns('arc-testnet')[0]?.hash ?? '';
      const looks = {
        done: () => arc.outcomes.set(hash, 'success'),
        undone: () => arc.outcomes.set(hash, 'failed'),
        replaced: () => {
          arc.outcomes.delete(hash);
          arc.sequences.set(treasury.evm, nonce + 1);
        },
        unseen: () => {
          arc.outcomes.delete(hash);
          arc.sequences.set(treasury.evm, nonce);
        },
      };
      const see = async (as: keyof typeof looks, seconds: number) => {
        looks[as]();
        return (await lab.pass(terms.id, seconds)).progress.at;
      };
      return see;
    }

    test.each(['undone', 'replaced'] as const)(
      'is followed to the end when it looks %s for a minute',
      async (lost) => {
        const see = await mined();
        expect(await see(lost, 90)).toBe('burning');
        expect(await see('done', 600)).toBe('done');
        expect(lab.world.balance('stellar-testnet', customer)).toBe(25_000_000n);
      }
    );

    test('counts the two minutes from the last time it looked fine', async () => {
      const see = await mined();
      expect(await see('replaced', 50)).toBe('burning');
      expect(await see('unseen', 75)).toBe('burning');
      expect(await see('replaced', 30)).toBe('burning');
      expect(await see('done', 600)).toBe('done');
    });

    test('ends failed when it stays lost', async () => {
      const see = await mined();
      expect(await see('undone', 180)).toBe('failed');
    });
  });

  test('tells its owner about a step again until that worked, and then no more', async () => {
    lab.restore();
    const told: string[] = [];
    const failures = new Map([
      ['burned', 1],
      ['done', 2],
    ]);
    const owner: CctpOwner = {
      onChange: async (_, { progress: { at } }) => {
        told.push(at);
        const left = failures.get(at) ?? 0;
        failures.set(at, left - 1);
        if (left > 0) throw new Error('the database is away');
      },
    };
    lab = openCctp({}, { treasury: owner });
    lab.world.fund('stellar-testnet', treasury.stellar, 100_000_000n);
    lab.world.attests = false;
    const terms = await begin(toArc);
    await lab.pass(terms.id, 60);
    expect(told.filter((at) => at === 'burned')).toHaveLength(2);
    lab.world.attests = true;
    await lab.pass(terms.id, 600);
    expect(told.filter((at) => at === 'done')).toHaveLength(3);
    expect(lab.booked(terms.id)).toBeNull();
  });

  test('a crash between saving and sending never leads to a second burn', async () => {
    lab.world
      .network('stellar-testnet')
      .allowances.set(treasury.stellar.toLowerCase(), 25_000_000n);
    const terms = await begin(toArc);
    lab.crash.after = 'burning';
    const { progress } = await lab.pass(terms.id, 600);
    expect(progress).toEqual({ at: 'failed', reason: 'never_sent' });
    expect(burns('stellar-testnet')).toHaveLength(0);
  });

  test('keeps trying the mint until it lands, and pays once', async () => {
    const terms = await begin(toStellar);
    lab.world.attests = false;
    expect((await lab.pass(terms.id, 60)).progress.at).toBe('burned');
    lab.world.attests = true;
    lab.world.network('stellar-testnet').lose = 'requests';
    expect((await lab.pass(terms.id, 60)).progress.at).toBe('minting');
    lab.world.network('stellar-testnet').lose = 'answers';
    expect((await lab.pass(terms.id, 600)).progress.at).toBe('done');
    expect(mints()).toHaveLength(2);
    expect(lab.world.balance('stellar-testnet', customer)).toBe(25_000_000n);
  });

  test('is delivered by this Worker only when Circle takes too long over it', async () => {
    lab.world.forwards = false;
    const terms = await begin(toArc);
    expect((await lab.pass(terms.id, 240)).progress.at).toBe('minting');
    expect(deliveries()).toHaveLength(0);
    expect((await lab.pass(terms.id, 600)).progress).toMatchObject({
      at: 'done',
      received: '24981862',
      mintTxHash: deliveries()[0]?.hash,
    });
    expect(lab.world.balance('arc-testnet', arcRecipient)).toBe(24_981_862n);
  });

  describe('that Circle refuses to deliver, because its price rose after the burn was signed', () => {
    const dearer = { low: 90_000, med: 95_000, high: 99_000 };
    async function refused() {
      const stellar = lab.world.network('stellar-testnet');
      stellar.allowances.set(treasury.stellar.toLowerCase(), 25_000_000n);
      stellar.hold = true;
      const terms = await begin(toArc);
      expect((await lab.pass(terms.id, 6)).progress.at).toBe('burning');
      lab.world.forwardFee = dearer;
      lab.world.mine('stellar-testnet');
      return terms;
    }

    test.each([null, 'requests', 'answers'] as const)(
      'is delivered by this Worker and arrives whole, once, with %s lost',
      async (lose) => {
        const terms = await refused();
        lab.world.network('arc-testnet').lose = lose;
        await lab.pass(terms.id, 60);
        lab.world.network('arc-testnet').lose = null;
        const { progress } = await lab.pass(terms.id, 240);
        expect(progress).toMatchObject({
          at: 'done',
          received: '25000000',
          mintTxHash: deliveries().at(-1)?.hash,
        });
        expect(lab.world.balance('arc-testnet', arcRecipient)).toBe(25_000_000n);
      }
    );

    test('waits while the account there is empty, says so in the logs, and then arrives', async () => {
      lab.world.fund('arc-testnet', treasury.evm, -100_000_000n);
      const terms = await refused();
      const waiting = await lab.pass(terms.id, 3600);
      expect([waiting.progress.at, cctpStatus(waiting)]).toEqual(['minting', 'checking']);
      expect(JSON.stringify(warn.mock.calls)).toContain('insufficient funds for gas');
      lab.world.fund('arc-testnet', treasury.evm, 100_000n);
      expect((await lab.pass(terms.id, 3600)).progress.at).toBe('done');
      expect(lab.world.balance('arc-testnet', arcRecipient)).toBe(25_000_000n);
    });

    test('waits while the network charges more for it than was agreed', async () => {
      const arc = lab.world.network('arc-testnet');
      const terms = await refused();
      arc.baseFee *= 50n;
      expect((await lab.pass(terms.id, 3600)).progress.at).toBe('minting');
      expect(deliveries()).toHaveLength(0);
      expect(JSON.stringify(warn.mock.calls)).toContain('CCTP_DELIVERY_COSTS_TOO_MUCH');
      arc.baseFee /= 50n;
      expect((await lab.pass(terms.id, 3600)).progress.at).toBe('done');
      expect(deliveries()).toHaveLength(1);
    });

    test('stays open, and arrives as soon as somebody else delivers it', async () => {
      lab.restore();
      const treasuryOwner = { maySign: async () => maySign() };
      lab = openCctp({ TREASURY_EVM_PRIVATE_KEY: undefined }, { treasury: treasuryOwner });
      lab.world.fund('stellar-testnet', treasury.stellar, 100_000_000n);
      const terms = await refused();
      const waiting = await lab.pass(terms.id, 3600);
      expect(waiting.progress.at).toBe('minting');
      expect(cctpStatus(waiting)).toBe('checking');
      lab.world.deliver();
      expect((await lab.pass(terms.id, 3600)).progress.at).toBe('done');
      expect(deliveries()).toHaveLength(0);
    });
  });

  test('says it is checking when Circle takes too long, and still finishes', async () => {
    lab.world.attests = false;
    const terms = await begin(toArc);
    expect(cctpStatus(await lab.pass(terms.id, 600))).toBe('moving');
    expect(cctpStatus(await lab.pass(terms.id, 1200))).toBe('checking');
    lab.world.attests = true;
    expect(cctpStatus(await lab.pass(terms.id, 600))).toBe('done');
  });

  test('asks Circle for a new attestation when a fast one would have run out', async () => {
    lab.world.fund('base-sepolia', treasury.evm, 50_000_000n);
    const terms = await begin({ ...toStellar, from: 'base-sepolia' });
    lab.world.network('stellar-testnet').offline = true;
    expect((await lab.pass(terms.id, 13 * 3600)).progress.at).toBe('minting');
    lab.world.network('stellar-testnet').offline = false;
    lab.world.network('stellar-testnet').lose = 'requests';
    await lab.pass(terms.id, 3600);
    expect(lab.world.requests.some((entry) => entry.includes('/v2/reattest/0x'))).toBe(true);
    lab.world.network('stellar-testnet').lose = null;
    expect((await lab.pass(terms.id, 3600)).progress.at).toBe('done');
  });

  test('is not reported as arrived while the network can still take the money back', async () => {
    const ethereum = lab.world.network('ethereum-sepolia');
    ethereum.settles = false;
    const terms = await begin({ ...toArc, to: 'ethereum-sepolia' });
    const seen = await lab.pass(terms.id, 900);
    expect(lab.world.balance('ethereum-sepolia', arcRecipient)).toBe(24_981_862n);
    expect([seen.progress.at, cctpStatus(seen)]).toEqual(['minting', 'moving']);
    lab.world.takeBack('ethereum-sepolia');
    lab.world.forwards = false;
    expect((await lab.pass(terms.id, 300)).progress.at).toBe('minting');
    expect(lab.world.balance('ethereum-sepolia', arcRecipient)).toBe(0n);
    lab.world.forwards = true;
    ethereum.settles = true;
    expect((await lab.pass(terms.id, 900)).progress).toMatchObject({
      at: 'done',
      received: '24981862',
    });
    expect(lab.world.balance('ethereum-sepolia', arcRecipient)).toBe(24_981_862n);
  });

  test('a burn the network takes back before Circle vouches for it ends failed', async () => {
    const base = lab.world.network('base-sepolia');
    lab.world.fund('base-sepolia', treasury.evm, 50_000_000n);
    base.allowances.set(treasury.evm, 25_000_000n);
    base.settles = false;
    lab.world.attests = false;
    const terms = await begin({ ...toStellar, from: 'base-sepolia' });
    expect((await lab.pass(terms.id, 60)).progress.at).toBe('burned');
    lab.world.takeBack('base-sepolia');
    lab.world.attests = true;
    expect((await lab.pass(terms.id, 1800)).progress).toEqual({
      at: 'failed',
      reason: 'never_sent',
    });
    expect(lab.world.balance('base-sepolia', treasury.evm)).toBe(50_000_000n);
    expect(burns('base-sepolia')).toHaveLength(1);
  });

  test('a payment from a wallet that the network takes back can be made again', async () => {
    const from = 'base-sepolia';
    lab.world.fund(from, outsideWallet.address, 30_000_000n);
    lab.world.network(from).settles = false;
    lab.world.attests = false;
    const terms = await begin(
      { from, to: 'stellar-testnet', sender: outsideWallet.address, recipient: customer },
      { purpose: 'deposit', burn: { by: 'wallet' } }
    );
    const { approve, burn } = cctpBurnCalls(terms);
    await lab.world.pay(from, outsideWallet, [approve, burn]);
    expect((await lab.pass(terms.id, 60)).progress.at).toBe('burned');
    lab.world.takeBack(from);
    expect((await lab.pass(terms.id, 600)).progress.at).toBe('waiting');
    lab.world.attests = true;
    await lab.world.pay(from, outsideWallet, [approve, burn]);
    expect((await lab.pass(terms.id, 900)).progress.at).toBe('done');
    expect(lab.world.balance('stellar-testnet', customer)).toBeGreaterThan(24_990_000n);
  });

  test('never mints a message that differs from what was agreed', async () => {
    lab.world.tamper = (message) =>
      message.replace(/0+17d7840/, (amount) =>
        amount.replace('17d7840', '27d7840')
      ) as `0x${string}`;
    const terms = await begin(toStellar);
    const { progress } = await lab.pass(terms.id, 3600);
    expect(progress.at).toBe('burned');
    expect(mints()).toHaveLength(0);
  });

  test.each([
    ['stellar-testnet', toArc],
    ['arc-testnet', toStellar],
  ] as const)(
    'is not signed on %s while the network costs more than was agreed',
    async (_, route) => {
      const terms = await begin(route, { maxNetworkCost: '1000' });
      expect((await lab.pass(terms.id, 1200)).progress).toEqual({
        at: 'failed',
        reason: 'fee_rose',
      });
      expect(lab.world.network(route.from).broadcasts).toHaveLength(0);
    }
  );

  test.each([toArc, toStellar, { ...toStellar, from: 'base-sepolia' }] as const)(
    'is sent from $from within the network cost that was quoted',
    async (route) => {
      lab.world.fund('base-sepolia', treasury.evm, 50_000_000n);
      const maxNetworkCost = await quoteCctpNetworkCost(lab.env, route.from);
      const terms = await begin(route, { maxNetworkCost });
      expect((await lab.pass(terms.id, 60)).progress.at).toBe('done');
    }
  );

  test('signs nothing until it may, and is asked again before each transaction', async () => {
    const sent = () => lab.world.network('stellar-testnet').broadcasts.map(({ kind }) => kind);
    maySign = () => 'not_yet';
    const terms = await begin(toArc);
    expect((await lab.pass(terms.id, 60)).progress.at).toBe('signing');
    expect(sent()).toEqual([]);
    maySign = () => {
      maySign = () => 'no';
      return 'yes';
    };
    const { progress } = await lab.pass(terms.id, 60);
    expect(progress).toEqual({ at: 'failed', reason: 'refused' });
    expect(sent()).toEqual(['approve']);
  });

  test('is not signed by an account that cannot pay the network', async () => {
    lab.world.fund('base-sepolia', treasury.evm, 50_000_000n);
    lab.world.network('base-sepolia').coins.set(treasury.evm, 1_000n);
    const terms = await begin({ ...toStellar, from: 'base-sepolia' });
    const { progress } = await lab.pass(terms.id, 60);
    expect(progress).toEqual({ at: 'failed', reason: 'balance_too_low' });
    expect(lab.world.network('base-sepolia').broadcasts).toHaveLength(0);
  });

  test('reads what an account holds, and never guesses when a network does not answer', async () => {
    const stellar = () => readCctpBalances(lab.env, 'stellar-testnet', treasury.stellar);
    expect(await stellar()).toMatchObject({ usdc: '100000000' });
    expect(await readCctpBalances(lab.env, 'arc-testnet', treasury.evm)).toEqual({
      usdc: '100000000',
      coin: '100000000000000000000',
    });
    lab.world.network('stellar-testnet').offline = true;
    await expect(stellar()).rejects.toThrow();
  });

  test('waits for a price that rose to come back down, inside the time it was given', async () => {
    const terms = await begin(toArc);
    const agreed = lab.world.forwardFee;
    lab.world.forwardFee = { low: 90_000, med: 95_000, high: 99_000 };
    expect((await lab.pass(terms.id, 180)).progress.at).toBe('signing');
    expect(lab.world.network('stellar-testnet').broadcasts).toHaveLength(0);
    lab.world.forwardFee = agreed;
    expect((await lab.pass(terms.id, 90)).progress).toMatchObject({
      at: 'done',
      received: '24981862',
    });
  });

  test.each<[string, 'fee_rose' | 'balance_too_low' | 'too_late', () => void]>([
    [
      'the price rose since it was agreed and stays up',
      'fee_rose',
      () => void (lab.world.forwardFee = { low: 90_000, med: 95_000, high: 99_000 }),
    ],
    [
      'the balance is too low',
      'balance_too_low',
      () => lab.world.fund('stellar-testnet', treasury.stellar, -90_000_000n),
    ],
    [
      'the source could not be read before the deadline',
      'too_late',
      () => void (lab.world.network('stellar-testnet').offline = true),
    ],
  ])('stops before burning when %s', async (_, reason, change) => {
    const terms = await begin(toArc);
    change();
    const { progress } = await lab.pass(terms.id, 1200);
    expect(progress).toEqual({ at: 'failed', reason });
    expect(burns('stellar-testnet')).toHaveLength(0);
  });

  test('says in the logs what a node answered, and never its address, which can hold a key', async () => {
    lab.restore();
    const treasuryOwner = { maySign: async () => maySign() };
    const node = { ARC_RPC_URL: 'https://rpc.testnet.arc.io/v2/a-secret-key' };
    lab = openCctp(node, { treasury: treasuryOwner });
    const fromWallet = { ...toStellar, sender: outsideWallet.address };
    const start = begin(fromWallet, { purpose: 'deposit', burn: { by: 'wallet' } });
    const refusal = await start.then(String, (error: Error) => error.message);
    const terms = await begin(toStellar);
    await lab.pass(terms.id, 60);
    for (const said of [refusal, JSON.stringify(warn.mock.calls)]) {
      expect(said).toContain('Unexpected request to');
      expect(said).not.toContain('a-secret-key');
    }
  });

  test('gives up on a wallet that never pays, after a week', async () => {
    const terms = await begin(toStellar, { purpose: 'deposit', burn: { by: 'wallet' } });
    expect((await lab.pass(terms.id, 6 * 86_400)).progress.at).toBe('waiting');
    expect((await lab.pass(terms.id, 2 * 86_400)).progress).toEqual({
      at: 'failed',
      reason: 'never_sent',
    });
    expect(lab.booked(terms.id)).toBeNull();
  });

  test('started twice is one transfer, and its terms cannot change', async () => {
    const terms = await begin(toArc);
    const burn = { by: 'worker', before: Date.now() + 600_000 } as const;
    await Promise.all([
      startCctpTransfer(lab.env, terms, burn),
      startCctpTransfer(lab.env, terms, burn),
    ]);
    await expect(
      startCctpTransfer(lab.env, { ...terms, amount: '26000000' }, burn)
    ).rejects.toThrow('CCTP_TERMS_CONFLICT');
    await lab.pass(terms.id, 60);
    await startCctpTransfer(lab.env, terms, burn);
    expect((await lab.pass(terms.id, 60)).progress.at).toBe('done');
    expect(burns('stellar-testnet')).toHaveLength(1);
  });

  test('is checked right away when somebody is looking', async () => {
    lab.world.attests = false;
    const terms = await begin(toArc);
    await lab.pass(terms.id, 3600);
    expect(lab.booked(terms.id)! - Date.now()).toBeLessThanOrEqual(5_000);
  });

  test('is refused before it starts when a setting is missing', async () => {
    const terms = await begin(toStellar);
    const burn = { by: 'worker', before: Date.now() + 600_000 } as const;
    const without = async (setting: string) => {
      const env = { ...lab.env, [setting]: undefined };
      const error = await startCctpTransfer(env, terms, burn).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ProviderNotConfiguredError);
      expect((error as ProviderNotConfiguredError).missingEnvVars).toEqual([setting]);
    };
    await without('CCTP_TRANSFERS');
    await without('STELLAR_SPONSOR_SECRET');
    await without('TREASURY_EVM_PRIVATE_KEY');
  });
});
