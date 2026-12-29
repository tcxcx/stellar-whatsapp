import { X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Keypair } from '@stellar/stellar-sdk';

export const root = join(import.meta.dir, '../..');
const shared = join(root, '.pasillo-local');
export const certificate = {
  authority: join(shared, 'authority.pem'),
  cert: join(shared, 'localhost.pem'),
  key: join(shared, 'localhost.key'),
};

export interface Keys {
  readonly accounts: Readonly<Record<'feePayer' | 'escrow' | 'bank', string>>;
  readonly secrets: Readonly<Record<(typeof secretNames)[number], string>>;
}

const secretNames = [
  'APPROVAL_CONTINUATION_SECRET',
  'AUTH_SESSION_SECRET',
  'GOLDSKY_WEBHOOK_SECRET',
  'HARNESS_HMAC_SECRET',
  'STELLAR_WEBHOOK_SECRET',
  'TRANSACTION_RECEIPT_SECRET',
  'WHATSAPP_ACCESS_TOKEN',
  'WHATSAPP_APP_SECRET',
  'WHATSAPP_VERIFY_TOKEN',
] as const;

/** A passkey only works at the address that made it, so every address has its own wallets. */
export function openHome(origin: string) {
  const dir = join(shared, new URL(origin).host.replaceAll(/[^a-z0-9.-]/g, '_'));
  const file = (name: string) => join(dir, name);
  return {
    dir,
    keys: file('keys.json'),
    settings: file('worker.env'),
    config: file('wrangler.json'),
    site: file('site'),
    state: file('state'),
    database: file('state/v3/d1/miniflare-D1DatabaseObject'),
    messages: file('whatsapp.jsonl'),
    media: file('media'),
    cursor: file('network.json'),
    log: file('worker.log'),
  };
}
export type Home = ReturnType<typeof openHome>;

export function clean(home: Home) {
  rmSync(home.dir, { recursive: true, force: true });
}

export function writePrivate(path: string, content: string) {
  const next = path + '.next';
  writeFileSync(next, content, { mode: 0o600 });
  renameSync(next, path);
}

const random = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex');

export function loadKeys(home: Home): Keys {
  mkdirSync(home.dir, { recursive: true, mode: 0o700 });
  if (existsSync(home.keys)) return JSON.parse(readFileSync(home.keys, 'utf8')) as Keys;
  const keys: Keys = {
    accounts: {
      feePayer: Keypair.random().secret(),
      escrow: Keypair.random().secret(),
      bank: Keypair.random().secret(),
    },
    secrets: Object.fromEntries(secretNames.map((name) => [name, random()])) as Keys['secrets'],
  };
  writePrivate(home.keys, JSON.stringify(keys, null, 2));
  return keys;
}

const DAY = 86_400_000;

/** Returns true when a new authority was made, because a device that trusted the last one must trust it again. */
export function ensureCertificate() {
  if (Object.values(certificate).every((path) => existsSync(path))) {
    const { validTo } = new X509Certificate(readFileSync(certificate.cert));
    if (Date.parse(validTo) > Date.now() + 7 * DAY) return false;
  }
  mkdirSync(shared, { recursive: true, mode: 0o700 });
  const work = join(shared, 'signing');
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { mode: 0o700 });
  const at = (name: string) => join(work, name);
  const describe = (name: string, commonName: string, extensions: string) =>
    writeFileSync(
      at(name + '.cnf'),
      `[req]\nprompt = no\ndistinguished_name = name\n[name]\nCN = ${commonName}\n[use]\n${extensions}`
    );
  describe(
    'authority',
    'Pasillo on this Mac',
    `basicConstraints = critical, CA:TRUE, pathlen:0
keyUsage = critical, keyCertSign
subjectKeyIdentifier = hash
nameConstraints = critical, permitted;DNS:localhost
`
  );
  describe(
    'site',
    'localhost',
    `basicConstraints = critical, CA:FALSE
keyUsage = critical, digitalSignature
extendedKeyUsage = serverAuth
subjectAltName = DNS:localhost
`
  );
  const openssl = (command: string) => {
    const run = Bun.spawnSync(['openssl', ...command.split(' ')], { cwd: work, stderr: 'pipe' });
    if (run.exitCode) throw new Error('openssl could not make a certificate. ' + run.stderr);
  };
  const key =
    '-newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -pkeyopt ec_param_enc:named_curve -nodes -sha256';
  openssl(
    `req -x509 ${key} -config authority.cnf -extensions use -days 820 -keyout authority.key -out authority.pem`
  );
  openssl(`req -new ${key} -config site.cnf -keyout site.key -out site.csr`);
  openssl(
    'x509 -req -in site.csr -CA authority.pem -CAkey authority.key -CAcreateserial -extfile site.cnf -extensions use -days 820 -sha256 -out site.pem'
  );
  renameSync(at('authority.pem'), certificate.authority);
  renameSync(at('site.key'), certificate.key);
  renameSync(at('site.pem'), certificate.cert);
  // The signing key goes away with this folder, so a trusted authority can never vouch for anything else.
  rmSync(work, { recursive: true, force: true });
  return true;
}
