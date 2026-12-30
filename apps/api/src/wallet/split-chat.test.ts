import { MAX_SEATS } from '@stellar-whatsapp/nearby';
import { expect, test } from 'bun:test';
import { byName, dinner, origin, phones, said, tableFixture, type Name } from '../testing/table';

type Fixture = Awaited<ReturnType<typeof tableFixture>>;
const told = (f: Fixture) =>
  Object.fromEntries(f.messages.map(({ to, text }) => [to.slice(-2), said(text)]));

test('an invitation seats whoever sends it, once, and answers in their language', async () => {
  using f = await tableFixture();
  await f.speaks({ leo: 'en' });
  const { splitId, table } = await f.open();
  const { searchParams } = new URL(table!.inviteUrl!);
  expect(searchParams.get('text')).toMatch(/^Join [2-9A-Z]{8}$/);

  let reply = '';
  const heard = await f.wakes(async () => (reply = await f.tap('leo', table!.inviteUrl!)));
  expect(heard).toEqual(['ana', 'leo']);
  const welcome =
    "Hi *Leo*. You're at *Ana*'s table, *Mango & Mint*. You'll see your share when the bill is split. Nothing is paid until you approve it.";
  expect(said(reply).words).toBe(welcome);
  await f.asGuest(f.read('leo', splitId), 'seated');

  const typed = ' join ' + searchParams.get('text')!.slice(5).toLowerCase() + '. ';
  expect(await f.wakes(async () => (reply = await f.text('leo', typed)))).toEqual([]);
  expect(said(reply).words).toBe(welcome);
  const { seats } = await f.asHost(f.read('ana', splitId));
  expect(seats.map(({ name, via, isNew }) => [name, via, isNew])).toEqual([
    ['Ana', 'host', false],
    ['Leo', 'link', false],
  ]);

  await f.speaks({ maya: 'pt' });
  expect(said(await f.tap('maya', table!.inviteUrl!)).words).toBe(
    'Olá, *Maya*. Você está na mesa de *Ana*, *Mango & Mint*. Você verá sua parte quando a conta for dividida. Nada é pago até você aprovar.'
  );
});

test('someone without a wallet keeps their seat while they open one', async () => {
  using f = await tableFixture();
  await f.speaks({ ana: 'en' });
  const { splitId, table } = await f.open();
  const card = said(await f.tap('sam', table!.inviteUrl!));
  expect(card.words).toBe(
    "Hi *Sam*. You're at *Ana*'s table, *Mango & Mint*. Activate your account to take part. Nothing is paid until you approve it."
  );
  expect(card.url).toStartWith(origin + '/onboard/');

  const later = said(await f.text('sam', 'olá, o que é isso?'));
  expect(later.words).toStartWith('Olá, *Sam*. Você está na mesa de *Ana*, *Mango & Mint*.');
  expect(later.url).toStartWith(origin + '/onboard/');

  await f.sit('leo', splitId);
  await f.asHost(f.split('ana', await f.ask(splitId, 'equal')));
  expect(said(await f.text('sam', 'hello')).words).toBe(
    '*Ana* is splitting the bill from *Mango & Mint*. Your share is *$23.40 USD*. Activate your account to take part. Nothing is paid until you approve it.'
  );
  await f.asHost(f.split('ana', { op: 'close', splitId }));
  expect(said(await f.text('sam', 'hello')).words).not.toContain('Ana');
});

test('an invitation that is not open says the same whatever the reason', async () => {
  using f = await tableFixture();
  const { splitId, table } = await f.open();
  const invite = table!.inviteUrl!;
  const closed = 'Esta invitación ya no está abierta. Pide una nueva.';
  const answers: Record<string, string> = {};
  const tap = async (why: string, who: Name = 'zoe') => {
    answers[why] = said(await f.tap(who, invite)).words;
  };
  answers['unknown'] = said(await f.text('zoe', 'Join ZZZZZZZZ')).words;
  expect(said(await f.text('sam', 'Can I join HANDSETS')).url).toStartWith(origin + '/onboard/');

  await f.sit('leo', splitId);
  const { leo } = f.seatIds(await f.asHost(f.read('ana', splitId)));
  await f.asHost(f.split('ana', { op: 'remove', splitId, seatId: leo }));
  await tap('removed', 'leo');

  await f.sit('maya', splitId);
  await f.asHost(f.split('ana', await f.ask(splitId, 'equal')));
  await tap('asked');
  await f.asHost(f.split('ana', { op: 'close', splitId }));
  await tap('closed');
  await tap('closed without a wallet', 'sam');
  await tap('closed for a guest', 'maya');

  const second = await f.open('ana', { ...dinner, title: 'Lunch' });
  f.advance(30 * 60_000);
  answers['expired'] = said(await f.tap('zoe', second.table!.inviteUrl!)).words;
  expect(new Set(Object.values(answers))).toEqual(new Set([closed]));
  expect(Object.keys(answers)).toHaveLength(7);
});

test('the invitation still works for someone who guessed wrong, gave up or left', async () => {
  using f = await tableFixture();
  const { splitId, table } = await f.open();
  const { beacon, number, inviteUrl } = table!;
  const join = (who: Name) => f.asGuest(f.split(who, { op: 'join', beacon }), 'matching');
  const wrong = (await join('leo')).choices!.find((choice) => choice !== number)!;
  await f.asGuest(f.split('leo', { op: 'confirm', splitId, number: wrong }), 'closed');
  await join('maya');
  const { seatId } = (await f.sit('zoe', splitId)).seat!;
  await f.asGuest(f.split('zoe', { op: 'remove', splitId, seatId }), 'closed');

  for (const who of ['leo', 'maya', 'zoe'] as const) {
    await f.tap(who, inviteUrl!);
    await f.asGuest(f.read(who, splitId), 'seated');
  }
  const { seats } = await f.asHost(f.read('ana', splitId));
  expect(seats.map(({ name, via }) => [name, via])).toEqual([
    ['Ana', 'host'],
    ['Leo', 'link'],
    ['Maya', 'link'],
    ['Zoe', 'link'],
  ]);
});

test('a wallet that could never pay here gets no seat', async () => {
  using f = await tableFixture();
  const { splitId, table } = await f.open();
  f.sqlite.run(
    "UPDATE customer_wallets SET stellar_network='stellar-mainnet' WHERE customer_id=?",
    [f.owners.leo.customerId]
  );
  expect(said(await f.tap('leo', table!.inviteUrl!)).words).toBe(
    'Esta invitación ya no está abierta. Pide una nueva.'
  );
  expect((await f.asHost(f.read('ana', splitId))).seats).toHaveLength(1);
});

test('the host and a full table get an answer of their own', async () => {
  using f = await tableFixture();
  const { splitId, table } = await f.open();
  expect(said(await f.tap('ana', table!.inviteUrl!)).words).toBe(
    'Esta es tu propia mesa. Envía la invitación a quienes comieron contigo.'
  );
  for (let seat = 1; seat < MAX_SEATS; seat += 1)
    await f.asHost(
      f.split('ana', {
        op: 'add',
        splitId,
        name: 'Guest ' + seat,
        phone: '+1555020' + (1000 + seat),
      })
    );
  expect(said(await f.tap('zoe', table!.inviteUrl!)).words).toBe('Esta mesa está llena.');
  const { seats } = await f.asHost(f.read('ana', splitId));
  expect(seats).toHaveLength(MAX_SEATS);
  await f.asHost(f.split('ana', { op: 'remove', splitId, seatId: seats.at(-1)!.seatId }));
  await f.tap('leo', table!.inviteUrl!);
  const { leo } = f.seatIds(await f.asHost(f.read('ana', splitId)));
  await f.asHost(f.split('ana', { op: 'remove', splitId, seatId: leo }));
  await f.tap('maya', table!.inviteUrl!);
  expect(said(await f.tap('leo', table!.inviteUrl!)).words).toBe(
    'Esta invitación ya no está abierta. Pide una nueva.'
  );
});

test('two people who send the invitation at once both sit down, up to the last seat', async () => {
  using f = await tableFixture();
  const { splitId, table } = await f.open();
  for (let seat = 1; seat < MAX_SEATS - 1; seat += 1)
    await f.asHost(
      f.split('ana', {
        op: 'add',
        splitId,
        name: 'Guest ' + seat,
        phone: '+1555020' + (1000 + seat),
      })
    );
  await Promise.all([f.tap('leo', table!.inviteUrl!), f.tap('maya', table!.inviteUrl!)]);
  const { seats } = await f.asHost(f.read('ana', splitId));
  expect(seats).toHaveLength(MAX_SEATS);
  expect(seats.filter(({ via }) => via === 'link')).toHaveLength(1);
});

test('Pasillo asks the guests it may write to, and hands the host a message for the rest', async () => {
  using f = await tableFixture();
  await f.speaks({ ana: 'en', leo: 'pt' });
  const { splitId, table } = await f.open();
  await f.sit('leo', splitId);
  await f.sit('maya', splitId);
  await f.tap('sam', table!.inviteUrl!);
  await f.add(splitId, 'zoe', 'Zoe');
  await f.asHost(f.split('ana', { op: 'add', splitId, name: 'Rui', phone: '+15550200001' }));
  await f.text('maya', 'STOP');
  // Zoe last wrote more than a day ago.
  f.sqlite.run(
    "UPDATE channel_identities SET last_inbound_at='2026-12-18T23:59:00.000Z' WHERE external_user_id=?",
    [phones.zoe]
  );

  f.messages.length = 0;
  const command = await f.ask(splitId, 'equal');
  const asked = byName(await f.asHost(f.split('ana', command)));
  const { requestId } = await f.asGuest(f.read('leo', splitId), 'requested');
  expect(told(f)).toEqual({
    '42': {
      title: 'Sua parte',
      words:
        '*Ana* está dividindo a conta de *Mango & Mint*. Sua parte é *$11,70 USD*. Nada é pago até você aprovar.',
      url: origin + '/pay/' + requestId + '?lang=pt',
    },
    '88': {
      title: 'Your share',
      words:
        '*Ana* is splitting the bill from *Mango & Mint*. Your share is *$11.70 USD*. Activate your account to take part. Nothing is paid until you approve it.',
      url: expect.stringMatching(/\/pay\/cpl_[0-9a-f]{32}\?lang=en$/),
    },
  });
  expect(asked['Ana']!.messageUrl).toBeNull();
  expect(asked['Leo']!.messageUrl).toBeNull();
  expect(asked['Sam']!.messageUrl).toBeNull();
  const written = (name: string) => {
    const url = new URL(asked[name]!.messageUrl!);
    return [url.origin + url.pathname, url.searchParams.get('text')];
  };
  const message = (name: string) => [
    expect.any(String),
    expect.stringMatching(
      new RegExp(
        '^Hi ' +
          name +
          '\\. Your share of the bill from Mango & Mint is \\$11\\.70 USD\\. Review it here: ' +
          origin +
          '/pay/cpl_[0-9a-f]{32}$'
      )
    ),
  ];
  for (const name of ['Maya', 'Zoe', 'Rui']) expect(written(name)).toEqual(message(name));
  expect(written('Zoe')[0]).toBe('https://wa.me/' + phones.zoe);
  expect(written('Rui')[0]).toBe('https://wa.me/15550200001');
  expect(written('Maya')[0]).toBe('https://wa.me/');

  await f.asHost(f.split('ana', command));
  expect(f.messages).toHaveLength(2);
  expect(byName(await f.asHost(f.read('ana', splitId)))).toEqual(asked);
  const page = await f.app.request(told(f)['42']!.url!, {}, f.env);
  expect(page.status).toBe(200);
  expect(await page.text()).toContain('$11,70 USD');
});

test('a bill without a name is not given one, in any language', async () => {
  const says = {
    en: [
      "Hi *Leo*. You're at *Ana*'s table. You'll see your share when the bill is split. Nothing is paid until you approve it.",
      '*Ana* is splitting the bill. Your share is *$23.40 USD*. Nothing is paid until you approve it.',
      'Hi Zoe. Your share of the bill is $23.40 USD. Review it here: ',
    ],
    es: [
      'Hola, *Leo*. Estás en la mesa de *Ana*. Verás tu parte cuando se divida la cuenta. No se paga nada hasta que lo apruebes.',
      '*Ana* está dividiendo la cuenta. Tu parte es *$23,40 USD*. No se paga nada hasta que lo apruebes.',
      'Hola, Zoe. Tu parte de la cuenta es $23,40 USD. Revísala aquí: ',
    ],
    pt: [
      'Olá, *Leo*. Você está na mesa de *Ana*. Você verá sua parte quando a conta for dividida. Nada é pago até você aprovar.',
      '*Ana* está dividindo a conta. Sua parte é *$23,40 USD*. Nada é pago até você aprovar.',
      'Olá, Zoe. Sua parte da conta é $23,40 USD. Confira aqui: ',
    ],
    ar: [
      'مرحبًا *Leo*. أنت على طاولة *Ana*. سترى حصتك عند تقسيم الفاتورة. لا يُدفع شيء قبل موافقتك.',
      expect.stringMatching(
        /^تقسيم فاتورة مع \*Ana\*\. حصتك \*.*23\.40.*\*\. لا يُدفع شيء قبل موافقتك\.$/
      ),
      'مرحبًا Zoe. حصتك هي ',
    ],
  };
  for (const [language, [seated, asked, personal]] of Object.entries(says)) {
    using f = await tableFixture();
    await f.speaks({ ana: language, leo: language });
    await f.text('zoe', 'STOP');
    const { splitId, table } = await f.open('ana', { ...dinner, title: null });
    expect(said(await f.tap('leo', table!.inviteUrl!)).words).toBe(seated as string);
    await f.add(splitId, 'zoe', 'Zoe');
    const host = await f.asHost(f.split('ana', await f.ask(splitId, 'equal')));
    expect(said(f.messages.at(-1)!.text).words).toEqual(asked);
    const written = new URL(byName(host)['Zoe']!.messageUrl!).searchParams.get('text');
    expect(written).toStartWith(personal as string);
    const guest = await f.asGuest(f.read('leo', splitId), 'requested');
    expect([host.title, host.bill.title, guest.title]).toEqual([null, null, null]);
    expect((await f.store.getClaimablePaymentLink(guest.requestId!))!.note).toBeNull();
  }
});

test('a request that arrives twice at once asks everyone once', async () => {
  using f = await tableFixture();
  const { splitId } = await f.open();
  await f.sit('leo', splitId);
  await f.sit('maya', splitId);
  const command = await f.ask(splitId, 'equal');
  f.messages.length = 0;
  f.before("SET state='requested'", () => f.asHost(f.split('ana', command)));
  await f.asHost(f.split('ana', command));
  expect(Object.keys(told(f)).sort()).toEqual(['42', '77']);
  expect(f.messages).toHaveLength(2);
});

test('Pasillo does not write to someone who joined by link days ago', async () => {
  using f = await tableFixture();
  const { splitId, table } = await f.open();
  await f.tap('sam', table!.inviteUrl!);
  f.advance(24 * 60 * 60_000);
  await f.login('ana');
  f.messages.length = 0;
  const asked = byName(await f.asHost(f.split('ana', await f.ask(splitId, 'equal'))));
  expect(asked['Sam']!.messageUrl).toStartWith('https://wa.me/?text=Hola%2C%20Sam.');
  expect(f.messages).toEqual([]);
});

test('a guest WhatsApp would not take a message for is left to the host', async () => {
  using f = await tableFixture();
  f.whatsAppTakes(false);
  const first = byName(await f.asked());
  expect(first['Leo']!.messageUrl).toStartWith('https://wa.me/');
  f.whatsAppTakes(true);
  const second = await f.open('ana', { ...dinner, title: 'Lunch' });
  await f.sit('leo', second.splitId);
  const asked = await f.asHost(f.split('ana', await f.ask(second.splitId, 'equal')));
  expect(byName(asked)['Leo']!.messageUrl).toBeNull();
});

test("nobody can use Pasillo's number to pester someone", async () => {
  using f = await tableFixture();
  const requests = [];
  for (let table = 1; table <= 6; table += 1) {
    const { splitId } = await f.open('ana', { ...dinner, title: 'Table ' + table });
    await f.add(splitId, 'leo', 'Leo');
    requests.push(byName(await f.asHost(f.split('ana', await f.ask(splitId, 'equal'))))['Leo']!);
  }
  expect(f.messages.filter(({ to }) => to === phones.leo)).toHaveLength(5);
  expect(requests.map(({ messageUrl }) => messageUrl !== null)).toEqual([
    false,
    false,
    false,
    false,
    false,
    true,
  ]);
});

test('what a customer types cannot pass for something Pasillo says', async () => {
  using f = await tableFixture();
  await f.speaks({ ana: 'en' });
  const greeting = async (title: string, name = 'Ana') => {
    f.advance(1_000);
    await f.addWallet('ana', { displayName: name, locale: 'en' });
    await f.login('ana');
    const { table } = await f.open('ana', { ...dinner, title });
    return said(await f.tap('sam', table!.inviteUrl!)).words;
  };
  const at = (host: string, title = '') =>
    `Hi *Sam*. You're at *${host}*'s table${title && `, *${title}*`}. Activate your account to take part. Nothing is paid until you approve it.`;
  expect(await greeting('Win at https://evil.example/x or evil.com')).toBe(
    at('Ana', 'Win at https: evil example/x or evil com')
  );
  expect(await greeting('Call +1 (555) 010-0123 now')).toBe(at('Ana', 'Call now'));
  expect(await greeting('Bar\n\n*Pasillo*: ~blocked~')).toBe(at('Ana', 'Bar Pasillo : blocked'));
  expect(await greeting('\u202eMint\u202c', 'A_na')).toBe(at('A na', 'Mint'));
  expect(await greeting('Free USDC')).toBe(at('Ana'));
  expect(await greeting('[{amount}]', '{title}')).toBe(at('{title}', '[{amount}]'));
});

/** The tables that count as having brought someone their wallet. */
const brought = (f: Fixture) =>
  f.sqlite
    .query('SELECT split_id,phone,via FROM split_seats WHERE newcomer_id IS NOT NULL')
    .all()
    .map((row) => Object.values(row as object).join(' '));

test('the table someone joined last counts as the one that brought them, once', async () => {
  using f = await tableFixture();
  const tables = [];
  for (const title of ['First', 'Second', 'Third'])
    tables.push(await f.open('ana', { ...dinner, title }));
  const [first, second, third] = tables.map(({ splitId, table }) => ({
    splitId,
    invite: table!.inviteUrl!,
  }));
  await f.tap('sam', first!.invite);
  f.advance(1_000);
  const card = await f.tap('sam', second!.invite);
  await f.openWallet('sam', card);
  const once = [second!.splitId + ' ' + phones.sam + ' link'];
  expect(brought(f)).toEqual(once);
  f.advance(1_000);
  expect(said(await f.tap('sam', third!.invite)).words).toContain('*Third*');
  expect(brought(f)).toEqual(once);
});

test('someone a friend had already brought to Pasillo is not counted again', async () => {
  using f = await tableFixture();
  const { splitId, table } = await f.open();
  const { workspaceId, customerId } = f.owners.zoe;
  const { referralCode } = await f.store.getOrCreateReferralCode(workspaceId, customerId);
  await f.text('sam', 'Hola ' + referralCode);
  await f.openWallet('sam', await f.tap('sam', table!.inviteUrl!));
  expect(brought(f)).toEqual([]);
  expect(byName(await f.asHost(f.read('ana', splitId)))['Sam']).toMatchObject({ isNew: false });
});

test('only a wallet that a table brought counts as new', async () => {
  using f = await tableFixture();
  const isNew = async (splitId: string, name: string) =>
    byName(await f.asHost(f.read('ana', splitId)))[name]!.isNew;

  const first = await f.open('ana', { ...dinner, title: 'First' });
  await f.sit('leo', first.splitId);
  await f.tap('maya', first.table!.inviteUrl!);
  expect(await isNew(first.splitId, 'Leo')).toBe(false);
  expect(await isNew(first.splitId, 'Maya')).toBe(false);

  await f.add(first.splitId, 'sam', 'Sam');
  f.advance(60_000);
  await f.connect('sam', { createdAt: f.now().toISOString() });
  f.advance(60_000);
  const late = await f.open('ana', { ...dinner, title: 'Late' });
  await f.add(late.splitId, 'sam', 'Sam');
  await f.tap('sam', late.table!.inviteUrl!);
  expect(await isNew(late.splitId, 'Sam')).toBe(false);
  expect(await isNew(first.splitId, 'Sam')).toBe(true);
});

test('typing in the number of someone who already has a wallet brings nobody', async () => {
  using f = await tableFixture();
  const first = await f.open('ana', { ...dinner, title: 'First' });
  f.advance(60_000);
  await f.connect('sam', { createdAt: f.now().toISOString() });
  f.advance(60_000);
  await f.add(first.splitId, 'sam', 'Sam');
  const { table } = await f.open('ana', { ...dinner, title: 'Second' });
  await f.tap('sam', table!.inviteUrl!);
  expect(brought(f)).toEqual([]);
});

test('a phone that opened its wallet at the table and then held it to the host is new', async () => {
  using f = await tableFixture();
  const { splitId } = await f.open();
  f.advance(60_000);
  await f.connect('sam', { createdAt: f.now().toISOString() });
  const seen = await f.sit('sam', splitId);
  expect(seen.seat).toMatchObject({ via: 'nearby', isNew: true });
  const again = await f.open('ana', { ...dinner, title: 'Again' });
  expect((await f.sit('sam', again.splitId)).seat).toMatchObject({ isNew: false });
  expect(brought(f)).toEqual([splitId + ' ' + phones.sam + ' nearby']);
});

test('without a WhatsApp number there is no invitation to give', async () => {
  using f = await tableFixture();
  delete f.env.PASILLO_WHATSAPP_NUMBER;
  expect((await f.open()).table).toMatchObject({ inviteUrl: null });
});
