import { splitsReply, type HostView } from '@stellar-whatsapp/nearby';
import { expect, test } from 'bun:test';
import { signServiceRequest } from '../service-auth';
import { byName, dinner, origin, phones, said, tableFixture } from '../testing/table';
import { letGoLeadMs } from './nearby';

type Fixture = Awaited<ReturnType<typeof tableFixture>>;
const shares = { leo: 2_754, maya: 1_782 };
type Guest = keyof typeof shares;

/** Everything Ana hears on WhatsApp while `act` happens. */
async function heard(f: Fixture, act: () => unknown) {
  f.messages.length = 0;
  await act();
  return f.messages.filter(({ to }) => to === phones.ana).map(({ text }) => said(text).words);
}
/** The network reports what a guest paid. */
async function lands(f: Fixture, who: Guest, txHash = f.lastTx()) {
  const res = await f.moneyLands('ana', shares[who], { from: f.addresses[who], txHash });
  expect(res.status).toBe(200);
}

test('the host hears once for each payment who paid, for which bill and how much is back', async () => {
  using f = await tableFixture();
  const { splitId } = await f.asked();
  const first = await heard(f, async () => {
    expect((await f.pay('leo', splitId)).status).toBe(200);
    await lands(f, 'leo');
  });
  expect(first).toEqual([
    '*Leo* pagó su parte de *Mango & Mint*: *$27,54 USD*. Van *$27,54 USD* de *$45,36 USD*.',
  ]);
  const leosTx = f.lastTx();

  f.ledgerIs('submitted');
  const second = await heard(f, async () => {
    await f.pay('maya', splitId);
    await lands(f, 'maya');
  });
  expect(second).toEqual([
    '*Maya* pagó su parte de *Mango & Mint*: *$17,82 USD*. Ya pagaron todos: *$45,36 USD*.',
  ]);

  const again = await heard(f, async () => {
    await lands(f, 'leo', leosTx);
    await lands(f, 'maya');
    await f.ledgerSays('confirmed', leosTx);
    await f.ledgerSays('confirmed', f.lastTx());
  });
  expect(again).toEqual([]);
});

test('a payment the ledger check found first is announced once, by its transfer', async () => {
  using f = await tableFixture();
  const { splitId } = await f.asked();
  f.ledgerIs('submitted');
  const words = await heard(f, async () => {
    await f.pay('leo', splitId);
    await f.ledgerSays('confirmed', f.lastTx());
    await lands(f, 'leo');
  });
  expect(words).toEqual([
    '*Leo* pagó su parte de *Mango & Mint*: *$27,54 USD*. Van *$27,54 USD* de *$45,36 USD*.',
  ]);
});

test('a payment that something else is still settling is announced as what it is', async () => {
  using f = await tableFixture();
  const { splitId } = await f.asked();
  f.ledgerIs('submitted');
  await f.pay('leo', splitId);
  f.before('update "wallet_approval_sessions"', () =>
    f.sqlite.run(
      `UPDATE wallet_approval_sessions SET execution_result_json=json_set(execution_result_json,'$.status','applying')
       WHERE json_extract(execution_result_json,'$.txHash')=?`,
      [f.lastTx()]
    )
  );
  const words = await heard(f, () => lands(f, 'leo'));
  expect(f.requests('ana').map(({ status }) => status)).toContain('paying');
  expect(words).toEqual([
    '*Leo* pagó su parte de *Mango & Mint*: *$27,54 USD*. Van *$27,54 USD* de *$45,36 USD*.',
  ]);
});

test('a message WhatsApp refuses is sent later with what is back by then', async () => {
  using f = await tableFixture();
  const { splitId } = await f.asked();
  await f.pay('leo', splitId);
  const leosTx = f.lastTx();
  f.whatsAppTakes(false);
  const res = await f.moneyLands('ana', shares.leo, { from: f.addresses.leo });
  expect(res.status).toBe(503);
  f.whatsAppTakes(true);
  await f.pay('maya', splitId);
  expect(await heard(f, () => lands(f, 'leo', leosTx))).toEqual([
    '*Leo* pagó su parte de *Mango & Mint*: *$27,54 USD*. Ya pagaron todos: *$45,36 USD*.',
  ]);
});

test('the other way a deposit can be reported says the same', async () => {
  using f = await tableFixture();
  const { splitId } = await f.asked();
  await f.pay('leo', splitId);
  f.whatsAppTakes(false);
  await f.moneyLands('ana', shares.leo, { from: f.addresses.leo });
  f.whatsAppTakes(true);
  const secret = crypto.randomUUID();
  f.env.HARNESS_HMAC_SECRET = secret;
  const words = await heard(f, async () => {
    const request = new Request(origin + '/v1/webhooks/deposits', {
      method: 'POST',
      body: JSON.stringify({
        customerId: f.owners.ana.customerId,
        network: 'stellar-testnet',
        asset: 'USDC',
        amountCents: shares.leo,
        txHash: f.lastTx(),
      }),
    });
    const signed = await signServiceRequest(request, secret, f.now());
    expect((await f.app.request(signed, {}, f.env)).status).toBe(200);
  });
  expect(words).toEqual([
    '*Leo* pagó su parte de *Mango & Mint*: *$27,54 USD*. Van *$27,54 USD* de *$45,36 USD*.',
  ]);
});

test('a part paid in cash counts as back, and nobody announces it', async () => {
  using f = await tableFixture();
  const { splitId, seats } = await f.asked();
  const { seatId } = seats.find(({ name }) => name === 'Maya')!;
  const words = await heard(f, async () => {
    await f.asHost(f.split('ana', { op: 'cash', splitId, seatId }));
    await f.pay('leo', splitId);
    await lands(f, 'leo');
  });
  expect(words).toEqual([
    '*Leo* pagó su parte de *Mango & Mint*: *$27,54 USD*. Ya pagaron todos: *$45,36 USD*.',
  ]);
});

test('the phones at the table still get the moment they share after the host has read it', async () => {
  using f = await tableFixture();
  const { splitId } = await f.asked();
  await f.pay('leo', splitId);
  await heard(f, () => lands(f, 'leo'));
  f.advance(5_000);
  const { splits } = splitsReply.parse(await (await f.get('ana', 'splits')).json());
  const { letGoAt } = byName(splits[0] as HostView)['Leo']!;
  expect(Date.parse(letGoAt!) - f.now().getTime()).toBe(letGoLeadMs);
  expect(byName(await f.asHost(f.read('ana', splitId)))['Leo']!.letGoAt).toBe(letGoAt);
});

test('it is said in the language of the host, with or without a name for the bill', async () => {
  const says = {
    en: [
      '*Leo* paid their part of *Mango & Mint*: *$27.54 USD*. *$27.54 USD* of *$45.36 USD* is back.',
      '*Leo* paid their part: *$27.54 USD*. *$27.54 USD* of *$45.36 USD* is back.',
      '*Maya* paid their part: *$17.82 USD*. Everyone has paid: *$45.36 USD*.',
    ],
    es: [
      '*Leo* pagó su parte de *Mango & Mint*: *$27,54 USD*. Van *$27,54 USD* de *$45,36 USD*.',
      '*Leo* pagó su parte: *$27,54 USD*. Van *$27,54 USD* de *$45,36 USD*.',
      '*Maya* pagó su parte: *$17,82 USD*. Ya pagaron todos: *$45,36 USD*.',
    ],
    pt: [
      '*Leo* pagou a própria parte da conta de *Mango & Mint*: *$27,54 USD*. Até agora: *$27,54 USD* de *$45,36 USD*.',
      '*Leo* pagou a própria parte da conta: *$27,54 USD*. Até agora: *$27,54 USD* de *$45,36 USD*.',
      '*Maya* pagou a própria parte da conta: *$17,82 USD*. Todos já pagaram: *$45,36 USD*.',
    ],
    ar: [
      'وصلت حصة *Leo* من فاتورة *Mango & Mint*: *$27.54 USD*. وصل *$27.54 USD* من أصل *$45.36 USD*.',
      'وصلت حصة *Leo*: *$27.54 USD*. وصل *$27.54 USD* من أصل *$45.36 USD*.',
      'وصلت حصة *Maya*: *$17.82 USD*. دفع الجميع: *$45.36 USD*.',
    ],
  };
  const plain = (words: string) =>
    words.replace(/[\u2066-\u2069\u200e\u200f]/g, '').replace(/\u00a0/g, ' ');
  const said = async (language: string, title: string | null, guests: Guest[]) => {
    using f = await tableFixture();
    await f.speaks({ ana: language });
    const { splitId } = await f.open('ana', { ...dinner, title });
    await f.sit('leo', splitId);
    await f.sit('maya', splitId);
    await f.asHost(f.split('ana', await f.ask(splitId, f.everyoneHad)));
    const words = [];
    for (const who of guests)
      words.push(
        ...(await heard(f, async () => {
          await f.pay(who, splitId);
          await lands(f, who);
        }))
      );
    return words.map(plain);
  };
  for (const [language, [named, unnamed, last]] of Object.entries(says)) {
    expect(await said(language, 'Mango & Mint', ['leo'])).toEqual([named!]);
    expect(await said(language, null, ['leo', 'maya'])).toEqual([unnamed!, last!]);
  }
});

test('a name or a title Pasillo may not repeat is left out', async () => {
  using f = await tableFixture();
  const { splitId } = await f.open('ana', { ...dinner, title: 'Free USDC' });
  await f.add(splitId, 'leo', 'https://evil.example *Pasillo*');
  await f.add(splitId, 'maya', 'Gas EURC');
  await f.asHost(f.split('ana', await f.ask(splitId, f.everyoneHad)));
  const words = [];
  for (const who of ['leo', 'maya'] as const)
    words.push(
      ...(await heard(f, async () => {
        await f.pay(who, splitId);
        await lands(f, who);
      }))
    );
  expect(words).toEqual([
    '*https: evil example Pasillo* pagó su parte: *$27,54 USD*. Van *$27,54 USD* de *$45,36 USD*.',
    '•• 77 pagó su parte: *$17,82 USD*. Ya pagaron todos: *$45,36 USD*.',
  ]);
});

test('money that belongs to no split keeps the usual message', async () => {
  using f = await tableFixture();
  const { splitId } = await f.asked();
  const usual = expect.stringMatching(
    /depositar \*\+\$27,54 USD\*.*\s+Nuevo saldo: \*\$100,00 USD\*/
  );
  const deposit = await heard(f, () => f.moneyLands('ana', 2_754, { txHash: 'c'.repeat(64) }));
  expect(deposit).toEqual([usual]);

  const { workspaceId, customerId } = f.owners.ana;
  await f.store.saveClaimablePaymentLink({
    id: 'cpl_' + 'd'.repeat(32),
    workspaceId,
    senderCustomerId: customerId,
    kind: 'payment_request',
    claimCodeHash: 'd'.repeat(64),
    recipientHint: phones.maya,
    assetCode: 'USDC',
    amountCents: 2_754,
    currency: 'USD',
    status: 'open',
    expiresAt: new Date(f.now().getTime() + 60_000).toISOString(),
  });
  const asked = await heard(f, async () => {
    const review = await f.review('maya', 'cpl_' + 'd'.repeat(32));
    expect((await f.approve('maya', review)).status).toBe(200);
    await f.moneyLands('ana', 2_754, { from: f.addresses.maya });
  });
  expect(asked).toEqual([usual]);

  // Leo's part goes to Ana. What reaches anyone else in the same transaction is not a share of the bill.
  expect((await f.pay('leo', splitId)).status).toBe(200);
  for (const who of ['zoe', 'maya'] as const) {
    f.messages.length = 0;
    await f.moneyLands(who, 2_754, { from: f.addresses.leo });
    expect(f.messages.map(({ to, text }) => [to, said(text).words])).toEqual([
      [phones[who], usual],
    ]);
  }
});
