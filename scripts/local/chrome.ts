import { X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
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

/** One headless Chrome. Each person gets a private profile and a passkey device of their own. */
export async function openChrome() {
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
    await Promise.all([page('Page.enable'), page('Runtime.enable'), page('WebAuthn.enable')]);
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

    async function run<T>(expression: string): Promise<T> {
      const { result, exceptionDetails } = await page('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      });
      if (exceptionDetails)
        throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value as T;
    }
    const text = () => run<string>('document.body?.innerText ?? ""');
    return {
      run,
      text,
      open: (url: string) => page('Page.navigate', { url }),
      /** Waits for something a person could see. The page updates itself. */
      async until<T>(what: string, expression: string, timeout = 30_000): Promise<T> {
        const deadline = Date.now() + timeout;
        while (Date.now() < deadline) {
          const value = await run<T>(expression).catch(() => undefined);
          if (value) return value;
          await Bun.sleep(100);
        }
        throw new Error(`Waited for ${what}. The page says:\n${await text()}`);
      },
      async click(selector: string) {
        const at = await run<{ x: number; y: number } | null>(`(() => {
          const target = document.querySelector(${JSON.stringify(selector)});
          target?.scrollIntoView({ block: 'center', behavior: 'instant' });
          const box = target?.getBoundingClientRect();
          return box?.width ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null;
        })()`);
        if (!at)
          throw new Error(`Nothing to press at ${selector}. The page says:\n${await text()}`);
        for (const type of ['mousePressed', 'mouseReleased'])
          await page('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
      },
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
