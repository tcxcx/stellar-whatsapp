import { X509Certificate } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { certificate } from './home';

const CHROME =
  process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

type Json = Record<string, any>;
interface Reply {
  readonly id?: number;
  readonly error?: { readonly message: string };
  readonly result?: Json;
}

// The next functions run inside the page, so they use nothing else from this file.
declare const document: any, window: any;

/** The words on the screen, or in the dialog that covers it, with plain spaces. */
const screen = () =>
  String((document.querySelector('dialog[open]') ?? document.body).innerText).replace(
    /[^\S\n]/g,
    ' '
  );

function keepCopies() {
  const original = window.fetch as typeof fetch;
  window.copies = [];
  window.fetch = async (url: string, options?: RequestInit) => {
    const answer = await original(url, options);
    const body = await answer
      .clone()
      .json()
      .catch(() => null);
    const sent = options?.body && JSON.parse(String(options.body));
    window.copies.push({ url: String(url), sent, body });
    return answer;
  };
}

const lastCopy = (path: string) => window.copies.findLast((copy: any) => copy.url.endsWith(path));

async function middleOf(target: string) {
  const named = target.startsWith('#')
    ? [document.querySelector(target)]
    : [...document.querySelectorAll('button, a')].filter(
        (item) => item.innerText.trim().split('\n')[0] === target
      );
  for (const item of named.filter(Boolean)) {
    item.scrollIntoView({ block: 'center', behavior: 'instant' });
    const before = item.getBoundingClientRect();
    await new Promise((done) => setTimeout(done, 50));
    const box = item.getBoundingClientRect();
    const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const still = box.width && box.x === before.x && box.y === before.y && !item.disabled;
    if (still && item.contains(document.elementFromPoint(middle.x, middle.y))) return middle;
  }
}

function choose(selector: string) {
  const field = document.querySelector(selector);
  field?.focus();
  field?.select();
  return Boolean(field) && document.activeElement === field;
}

async function request(path: string, body?: object) {
  const headers = { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() };
  const options = body ? { method: 'POST', headers, body: JSON.stringify(body) } : {};
  const answer = await fetch(path, options);
  return { status: answer.status, body: (await answer.json()) as any };
}

/** One headless Chrome. Each person gets a private profile and a passkey device of their own. */
export async function openChrome() {
  if (!existsSync(CHROME))
    throw new Error(`Google Chrome is not at ${CHROME}. Install it, or set CHROME_PATH.`);
  const profile = mkdtempSync(join(tmpdir(), 'pasillo-chrome-'));
  const site = new X509Certificate(readFileSync(certificate.cert)).publicKey;
  const pin = new Bun.CryptoHasher('sha256')
    .update(site.export({ type: 'spki', format: 'der' }))
    .digest('base64');
  const child = Bun.spawn(
    [
      CHROME,
      '--headless=new',
      '--remote-debugging-port=0',
      '--user-data-dir=' + profile,
      '--ignore-certificate-errors-spki-list=' + pin,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--mute-audio',
    ],
    { stdin: 'ignore', stdout: 'ignore', stderr: 'pipe' }
  );
  process.once('exit', () => child.kill());
  const reader = child.stderr.getReader();
  let printed = '';
  let endpoint: string | undefined;
  while (!endpoint) {
    const { value, done } = await reader.read();
    if (done) throw new Error('Chrome did not start.\n' + printed);
    printed += new TextDecoder().decode(value);
    endpoint = /DevTools listening on (ws:\S+)/.exec(printed)?.[1];
  }
  void (async () => {
    while (!(await reader.read()).done);
  })();

  const socket = new WebSocket(endpoint);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  let sequence = 0;
  const waiting = new Map<number, ReturnType<typeof Promise.withResolvers<Json>>>();
  socket.onmessage = ({ data }) => {
    const reply = JSON.parse(String(data)) as Reply;
    if (!reply.id) return;
    const pending = waiting.get(reply.id);
    waiting.delete(reply.id);
    if (reply.error) pending?.reject(new Error(reply.error.message));
    else pending?.resolve(reply.result ?? {});
  };
  const send = (method: string, params: Json = {}, sessionId?: string) => {
    const id = ++sequence;
    const pending = Promise.withResolvers<Json>();
    waiting.set(id, pending);
    socket.send(JSON.stringify({ id, method, params, sessionId }));
    return pending.promise;
  };

  async function person() {
    const { browserContextId } = await send('Target.createBrowserContext');
    const { targetId } = await send('Target.createTarget', {
      url: 'about:blank',
      browserContextId,
      width: 390,
      height: 844,
    });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const page = (method: string, params?: Json) => send(method, params, sessionId);
    await Promise.all([
      page('Page.enable'),
      page('Runtime.enable'),
      page('WebAuthn.enable'),
      page('Page.addScriptToEvaluateOnNewDocument', { source: `(${keepCopies})()` }),
      page('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
      }),
    ]);
    await page('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });

    async function run<Given extends unknown[], T>(
      work: (...given: Given) => T,
      ...given: Given
    ): Promise<Awaited<T>> {
      const { result, exceptionDetails } = await page('Runtime.evaluate', {
        expression: `(${work})(...${JSON.stringify(given)})`,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      });
      if (exceptionDetails)
        throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value;
    }
    const text = () => run(screen);

    async function until<T>(what: string, look: () => Promise<T>, timeout = 30_000) {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        // A page that is loading has no answer yet.
        const found = await look().catch(() => undefined);
        if (found) return found;
        await Bun.sleep(100);
      }
      throw new Error(`Waited for ${what}. The page says:\n${await text()}`);
    }

    return {
      run,
      until,
      async open(url: string) {
        const { loaderId } = await page('Page.navigate', { url });
        // Without a loader the browser only moved inside the page that was already open.
        if (!loaderId) await page('Page.reload');
      },
      /** Waits until all of these words are on the screen. */
      see: (...words: string[]) =>
        until(words.join(' and '), async () => {
          const seen = await text();
          return words.every((word) => seen.includes(word)) && seen;
        }),
      /** Presses a button or a link by its words or its #id, once nothing covers it. */
      async press(target: string) {
        const middle = await until(target, () => run(middleOf, target));
        for (const type of ['mousePressed', 'mouseReleased'])
          await page('Input.dispatchMouseEvent', {
            type,
            ...middle,
            button: 'left',
            clickCount: 1,
          });
      },
      async type(field: string, words: string) {
        await until(field, () => run(choose, field));
        await page('Input.insertText', { text: words });
      },
      /** Sends a request with this person's cookies, as the page itself does. */
      request: (path: string, body?: object) => run(request, path, body),
      /** What the page last sent to a path that ends like this, and what came back. */
      sent: (path: string): Promise<{ sent: any; body: any }> =>
        until('a request to ' + path, () => run(lastCopy, path)),
      async picture(path: string) {
        const { data } = await page('Page.captureScreenshot', { format: 'png' });
        await Bun.write(path, Buffer.from(data, 'base64'));
      },
    };
  }

  return {
    person,
    async close() {
      child.kill();
      await child.exited;
      rmSync(profile, { recursive: true, force: true });
    },
  };
}
export type Person = Awaited<ReturnType<Awaited<ReturnType<typeof openChrome>>['person']>>;
