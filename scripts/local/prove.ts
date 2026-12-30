import { deepStrictEqual as same, strictEqual as equal } from 'node:assert';
import { join } from 'node:path';
import { Keypair } from '@stellar/stellar-sdk';
import { openChrome, type Person } from './chrome';
import { centsOf, query, transactionsOf } from './network';
import { startLocal } from './start';
import type { Message, Said } from './whatsapp';

const PORT = 8643;
const feed = !Bun.argv.includes('--no-feed');
const WIDTH = 54;

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
  process.on(signal, () => process.exit(1));

const began = performance.now();
const seconds = (since: number) => ((performance.now() - since) / 1000).toFixed(1) + ' s';
const dollars = (cents: number) => (cents / 100).toFixed(2);
/** Both people read Spanish. The balance on the wallet page keeps its currency code apart. */
const inWallet = (cents: number) => '$' + dollars(cents).replace('.', ',');
const inWords = (cents: number) => inWallet(cents) + ' USD';
const row = (time: string, what: string, result = '') =>
  console.log(`${time.padStart(7)}  ${what.padEnd(WIDTH)}  ${result}`.trimEnd());

console.log('Two people open wallets and pay each other on the Stellar test network.');
console.log(feed ? '' : 'Nothing outside Pasillo tells it what happens there.\n');
row('Time', 'Step', 'Transaction');
const local = await startLocal({ port: PORT, feed });
const chrome = await openChrome();
row(seconds(began), 'Pasillo and Chrome start');

let step = '';
async function prove(what: string, work: () => Promise<string[] | 'refused' | void>) {
  step = what;
  const start = performance.now();
  const result = (await work()) ?? '';
  row(seconds(start), what, [result].flat().join('\n' + ' '.repeat(WIDTH + 11)));
}

const [feePayer, bank] = [local.keys.accounts.feePayer, local.keys.accounts.bank].map((secret) =>
  Keypair.fromSecret(secret).publicKey()
) as [string, string];
const [[newest], [lastGift]] = await Promise.all([transactionsOf(feePayer), transactionsOf(bank)]);
let known = 0;

/** The next transactions that Pasillo sent. One that nobody approved would show up here too. */
async function included(count: number) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const found = (await transactionsOf(feePayer, newest?.paging_token)).slice(known);
    if (found.length >= count) {
      equal(found.length, count, 'Pasillo sent a transaction that nobody approved');
      for (const { successful, hash } of found) equal(successful, true, hash + ' failed');
      known += count;
      return found.map(({ hash }) => hash);
    }
    await Bun.sleep(500);
  }
  throw new Error('The transaction did not reach the public network');
}

async function whatsapp(path: string, body: object) {
  const answer = await fetch(local.whatsapp + path, { method: 'POST', body: JSON.stringify(body) });
  const result = (await answer.json()) as any;
  if (!answer.ok) throw new Error(result.error.message);
  return result;
}

class Someone {
  readonly phone = '+5939' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
  /** What this person should have by now. */
  cents = 0;
  #read = 0;

  constructor(
    readonly name: string,
    readonly page: Person
  ) {}

  /** Writes to Pasillo and returns its replies. */
  says(said: Omit<Said, 'phone' | 'name'>): Promise<Message[]> {
    return whatsapp('/say', { phone: this.phone, name: this.name, ...said });
  }

  /** Reads on in WhatsApp until one message has all of these words. */
  async hears(...words: string[]) {
    const deadline = Date.now() + 20_000;
    let texts: string[] = [];
    while (Date.now() < deadline) {
      const answer = await fetch(
        local.whatsapp + '/messages?phone=' + encodeURIComponent(this.phone)
      );
      texts = ((await answer.json()) as Message[]).map((message) =>
        message.from === 'pasillo' ? message.text : ''
      );
      const found = texts.findIndex(
        (text, index) => index >= this.#read && words.every((word) => text.includes(word))
      );
      if (found >= 0) {
        this.#read = found + 1;
        return texts[found]!;
      }
      await Bun.sleep(100);
    }
    const heard = texts.slice(this.#read).filter(Boolean).join('\n') || 'nothing';
    throw new Error(`${this.name} should read ${words.join(' and ')}, but read:\n${heard}`);
  }

  /** Does what the wallet page and the phone app do for a person who is signed in. */
  async asks(path: string, body?: object) {
    const answer = await this.page.request('/v1/wallet/' + path, body);
    equal(answer.status, 200, `${path} answered ${JSON.stringify(answer)}`);
    return answer.body;
  }

  async opensWallet() {
    await this.page.open(local.origin + '/wallet/?lang=es&view=home#wallet');
    await this.page.press('Inicio');
    await this.page.see('Saldo total', inWallet(this.cents));
  }

  /** Reads the real page, then approves with this person's own passkey. */
  async approves(...words: string[]) {
    await this.page.see(...words);
    await this.page.press('#approve-btn');
    return this.page.sent('/authorize');
  }
}

const ana = new Someone('Ana', await chrome.person());
const luis = new Someone('Luis', await chrome.person());
const both = (work: (person: Someone) => Promise<unknown>) => Promise.all([ana, luis].map(work));

/** What the network, the payer and the payee can see once a payment confirms. */
async function settled(payer: Someone, payee: Someone, cents: number, hash: string) {
  same(await included(1), [hash]);
  payer.cents -= cents;
  payee.cents += cents;
  await payer.hears(inWords(cents), payee.name);
  await payee.hears('+' + inWords(cents), inWords(payee.cents));
  for (const [person, other] of [
    [payer, payee],
    [payee, payer],
  ] as const) {
    await person.opensWallet();
    await person.page.press('Actividad');
    await person.page.see(other.name, inWallet(cents));
  }
  return [hash];
}

/** Ana asks on WhatsApp to pay Luis, with the menu and its form. */
async function anaWantsToSend(cents: number) {
  const menu = (await ana.says({ text: 'menu' })).flatMap((message) => message.choices ?? []);
  const [form] = await ana.says({ choose: menu.find(({ id }) => id === 'pasillo::send_guide')! });
  const [reply] = await ana.says({
    form: {
      flow_token: form!.formToken!,
      amount: dollars(cents),
      recipient_phone: luis.phone,
      currency: 'USD',
    },
  });
  return reply!.link;
}

const idOf = (link: string) => new URL(link).pathname.split('/').at(-1)!;

try {
  await prove('Ana and Luis open a wallet at the same moment', async () => {
    await both(async (person) => {
      const [welcome] = await person.says({ text: 'hola' });
      await person.page.open(welcome!.link!);
      await person.page.press('#create-btn');
      await person.page.see('Cuenta activada');
      await person.hears(person.name, 'quedó activa');
    });
    return included(2);
  });

  await prove('Both sign in to the wallet page with a WhatsApp code', async () => {
    await both(async (person) => {
      const { page } = person;
      await page.open(local.origin + '/wallet/?lang=es');
      await page.press('Abrir billetera');
      await page.press('Ya tengo un código');
      const [reply] = await person.says({ text: 'Pasillo login es' });
      await page.type('[autocomplete="one-time-code"]', /[0-9A-F]{16}/.exec(reply!.text)![0]);
      await page.press('Abrir billetera');
      await page.see('Saldo total');
    });
  });

  await prove('Both get 25 test dollars to try Pasillo', async () => {
    await both(async (person) => {
      person.cents = 2500;
      await person.hears(inWords(2500), 'para probar Pasillo');
      await person.page.see(inWallet(2500));
      const again = await person.page.request('/v1/wallet/actions', { kind: 'test_money' });
      same([again.status, again.body.code], [409, 'TEST_MONEY_UNAVAILABLE']);
    });
    const gifts = await transactionsOf(bank, lastGift?.paging_token);
    equal(gifts.length, 2, 'The test bank sent something that nobody asked for');
    return gifts.map(({ hash }) => hash);
  });

  let used = '';
  let approval: { sent: object; body: any };
  await prove('Ana asks on WhatsApp to send 10 to Luis, and approves', async () => {
    used = (await anaWantsToSend(1000))!;
    await ana.page.open(used);
    approval = await ana.approves(inWords(1000), 'Luis');
    await ana.page.see('PAS-');
    return settled(ana, luis, 1000, approval.body.submission.txHash);
  });

  await prove('Ana sends the same approval again', async () => {
    const path = `/v1/approvals/${idOf(used)}/authorize`;
    equal((await ana.page.request(path, approval.sent)).status, 409);
    await ana.page.open(used);
    await ana.page.see('Abrir billetera');
    equal(await ana.page.run(() => Boolean(document.querySelector('#approve-btn'))), false);
    return 'refused';
  });

  let waiting = '';
  await prove("Luis signs Ana's payment with his own passkey", async () => {
    waiting = (await anaWantsToSend(400))!;
    await luis.page.open(waiting);
    await luis.page.see(inWords(400));
    same(await luis.page.run(forge, waiting), [401, 401]);
    const cancel = { kind: 'cancel_approval', id: idOf(waiting) };
    equal((await luis.page.request('/v1/wallet/actions', cancel)).status, 409);
    return 'refused';
  });

  await prove('Ana approves too late (deadline moved in the database)', async () => {
    await ana.page.open(waiting);
    await ana.page.see(inWords(400));
    query(
      local.home,
      'UPDATE wallet_approval_sessions SET expires_at = ? WHERE intent_id = ?',
      new Date(Date.now() - 1000).toISOString(),
      idOf(waiting)
    );
    await ana.page.press('#approve-btn');
    await ana.page.see('El enlace venció');
    return 'refused';
  });

  await prove('Ana asks to send 1000 and has 15', async () => {
    equal(await anaWantsToSend(100_000), undefined);
    const answer = await ana.page.request('/v1/wallet/actions', {
      kind: 'send',
      recipient: { kind: 'phone', phone: luis.phone },
      currency: 'USD',
      amountCents: 100_000,
    });
    same([answer.status, answer.body.code], [422, 'INSUFFICIENT_BALANCE']);
    return 'refused';
  });

  await prove('Luis asks for 7 with a link, and Ana pays it', async () => {
    await luis.opensWallet();
    await luis.page.press('Recibir');
    await luis.page.press('Solicitud de pago');
    await luis.page.type('[name="amount"]', '7');
    await luis.page.type('[name="phone"]', ana.phone);
    await luis.page.type('[name="note"]', 'Cena');
    await luis.page.press('Revisar');
    await luis.approves(inWords(700), 'Cena');
    const [link] = /https:\S+\/pay\/\S+/.exec(await luis.hears(inWords(700), '/pay/'))!;
    await ana.page.open(link);
    await ana.page.see(inWords(700), 'Luis');
    await ana.page.press('Revisar pago');
    await ana.page.press('Revisar');
    const { body } = await ana.approves(inWords(700), 'Luis');
    await ana.page.see('PAS-');
    await ana.page.open(link);
    await ana.page.see('Este enlace ya se usó');
    return settled(ana, luis, 700, body.submission.txHash);
  });

  await prove('Luis pays 3 to Ana, whose phone is beside his', async () => {
    await ana.page.run(followMeeting);
    const { beacon, meetingId } = (await ana.asks('nearby', { op: 'open' })).meeting;
    await ana.page.run((id: string) => window.meet(id), meetingId);
    const { choices } = (await luis.asks('nearby', { op: 'join', beacon })).meeting;
    const { number } = (await ana.asks('nearby/' + meetingId)).meeting;
    equal(choices.includes(number), true);
    const { state, person } = (await luis.asks('nearby', { op: 'confirm', meetingId, number }))
      .meeting;
    same([state, person.name], ['ready', 'Ana']);
    const { approvalUrl } = await luis.asks('actions', {
      kind: 'send',
      recipient: { kind: 'nearby', meetingId },
      currency: 'USD',
      amountCents: 300,
    });
    await luis.page.open(approvalUrl);
    const { body } = await luis.approves(inWords(300), 'Ana');
    await luis.page.see('PAS-');
    const { letGoAt } = (await luis.asks('nearby/' + meetingId)).meeting;
    equal(Date.parse(letGoAt) > 0, true, 'Nobody was told when to let go');
    const live = await ana.page.until('the live end of the meeting', () =>
      ana.page.run(() => window.meetings.at(-1).letGoAt && (window.meetings as any[]))
    );
    equal(live.at(-1).letGoAt, letGoAt, 'They were told different moments to let go');
    const states = new Set(live.map((meeting: any) => meeting.payment ?? meeting.state));
    same([...states], ['matching', 'ready', 'reviewing', 'submitted', 'confirmed']);
    return settled(luis, ana, 300, body.submission.txHash);
  });

  await prove('The public network holds the same, and nothing else moved', async () => {
    await both(async (person) => {
      const [account] = (await person.asks('overview')).accounts;
      equal(await centsOf(account.address), person.cents);
    });
    await included(0);
  });
  console.log(`
Proved in ${seconds(began)}. Of 50.00 test dollars, Ana has ${dollars(ana.cents)} and Luis has ${dollars(luis.cents)}.
Look up a transaction at https://stellar.expert/explorer/testnet/tx/<transaction>`);
} catch (error) {
  process.exitCode = 1;
  console.error(`\nFAILED  ${step}\n${error instanceof Error ? error.message : String(error)}\n`);
  await both(async ({ name, page }) => {
    const picture = join(local.home.dir, `failed-${name}.png`);
    await page.picture(picture);
    console.error(`${name} sees  ${picture}`);
  }).catch(() => {});
  console.error(`Messages  ${local.home.messages}\nWorker log  ${local.home.log}`);
} finally {
  await Promise.all([chrome.close(), local.stop()]);
}
process.exit();

// The next two run inside the page.
declare const document: any, location: any, navigator: any, window: any;

/** Signs another person's payment with the passkey on this device, and sends it under both names. */
async function forge(link: string) {
  const decode = (text: string) =>
    Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
  const encode = (bytes: ArrayBuffer) =>
    btoa(String.fromCharCode(...new Uint8Array(bytes)))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replaceAll('=', '');
  const { pathname, searchParams } = new URL(link);
  const token = searchParams.get('token');
  const path = '/v1/approvals/' + pathname.split('/').at(-1);
  const plan = (await (await fetch(`${path}/prepare?token=${token}`)).json()) as any;
  const key = await navigator.credentials.get({
    publicKey: {
      challenge: decode(plan.webAuthnChallenge),
      rpId: plan.rpId,
      userVerification: 'required',
    },
  });
  const statuses = [];
  for (const credentialId of [key.id, plan.allowCredentials[0].id]) {
    const answer = await fetch(path + '/authorize', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token,
        customerId: plan.customerId,
        decision: 'approved',
        passkeyProof: {
          credentialId,
          clientDataJSONBase64Url: encode(key.response.clientDataJSON),
          authenticatorDataBase64Url: encode(key.response.authenticatorData),
          signatureBase64Url: encode(key.response.signature),
        },
      }),
    });
    statuses.push(answer.status);
  }
  return statuses;
}

/** Reads the meeting only when the live connection says that something changed, as the app does. */
function followMeeting() {
  window.meetings = [];
  const socket = new WebSocket(location.origin.replace('https', 'wss') + '/v1/wallet/events');
  let id: string | undefined;
  window.meet = (meetingId: string) => (id = meetingId);
  return new Promise((ready, failed) => {
    socket.onerror = failed;
    socket.onmessage = async ({ data }) => {
      if (data === 'ready') ready(true);
      if (!id) return;
      const answer = await fetch('/v1/wallet/nearby/' + id);
      window.meetings.push(((await answer.json()) as any).meeting);
    };
  });
}
