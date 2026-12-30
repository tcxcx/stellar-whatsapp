import { closeSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { Keypair } from '@stellar/stellar-sdk';
import api from '../../apps/api/wrangler.jsonc';
import {
  certificate,
  clean,
  ensureCertificate,
  type Home,
  type Keys,
  loadKeys,
  openHome,
  root,
  writePrivate,
} from './home';
import {
  ensureAccounts,
  followNetwork,
  horizonUrl,
  sendDollars,
  sorobanRpcUrl,
  walletOf,
} from './network';
import { phoneNumberId, sendFormId, startWhatsApp } from './whatsapp';

const usage = `bun run local [--port 8443] [--origin https://your-tunnel] [--ai] [--fresh]

  --port    where Pasillo listens on this Mac. The WhatsApp page uses the next port.
  --origin  the public https address in front of that port. Passkeys belong to this address.
  --ai      let a real model answer messages and read photos. It takes GOOGLE_GENERATIVE_AI_API_KEY
            or OPENAI_API_KEY from this shell, and that company then sees what you write.
  --fresh   first delete the wallets, messages and keys this command made for the address.

To test with two real phones, start a tunnel first and pass the address it prints.
  cloudflared tunnel --url https://localhost:8443 --no-tls-verify
  bun run local --origin https://the-address-it-printed`;

const AI_HOSTS = {
  GOOGLE_GENERATIVE_AI_API_KEY: 'generativelanguage.googleapis.com',
  OPENAI_API_KEY: 'api.openai.com',
} as const;
type AiKeys = { readonly [name in keyof typeof AI_HOSTS]?: string };
function aiKeysOf(env: AiKeys): AiKeys {
  const names = Object.keys(AI_HOSTS) as (keyof AiKeys)[];
  const found = names.flatMap((name) => (env[name]?.trim() ? [[name, env[name].trim()]] : []));
  if (!found.length) throw new Error(`--ai needs ${names.join(' or ')} in this shell.`);
  return Object.fromEntries(found);
}

// Nothing else from the shell, and nothing from any .env or .dev.vars file, reaches the Worker.
function isolated(home: Home) {
  const { PATH = '', TMPDIR = '/tmp' } = process.env;
  return {
    PATH,
    TMPDIR,
    HOME: home.dir,
    CLOUDFLARE_CF_FETCH_ENABLED: 'false',
    WRANGLER_HIDE_BANNER: 'true',
    WRANGLER_LOG_PATH: join(home.dir, 'wrangler-logs'),
    WRANGLER_SEND_ERROR_REPORTS: 'false',
    WRANGLER_SEND_METRICS: 'false',
  };
}

const address = (secret: string) => Keypair.fromSecret(secret).publicKey();

export function configure(
  home: Home,
  keys: Keys,
  origin: string,
  whatsapp: string,
  ai: AiKeys = {}
) {
  const accounts = [address(keys.accounts.feePayer), address(keys.accounts.escrow)];
  const [database] = api.d1_databases;
  writePrivate(
    home.config,
    JSON.stringify(
      {
        name: 'pasillo-local',
        main: join(root, 'scripts/local/worker.ts'),
        define: {
          LOCAL_WHATSAPP: JSON.stringify(whatsapp),
          LOCAL_AI_HOSTS: JSON.stringify(
            Object.keys(ai).map((name) => AI_HOSTS[name as keyof AiKeys])
          ),
        },
        compatibility_date: api.compatibility_date,
        compatibility_flags: api.compatibility_flags,
        images: api.images,
        assets: { ...api.assets, directory: home.site },
        durable_objects: api.durable_objects,
        migrations: api.migrations,
        d1_databases: [
          {
            ...database,
            database_id: 'pasillo-local',
            migrations_dir: join(root, 'packages/db/migrations'),
          },
        ],
        vars: {
          ENVIRONMENT: 'development',
          STELLAR_NETWORK: 'stellar-testnet',
          STELLAR_LIVE_RPC: 'true',
          STELLAR_HORIZON_URL: horizonUrl,
          STELLAR_SOROBAN_RPC_URL: sorobanRpcUrl,
          STELLAR_RECEIPT_ACCOUNTS: accounts.join(','),
          WALLET_LIMITS: api.vars.WALLET_LIMITS,
          APPROVAL_ORIGIN: origin,
          APPROVAL_PUBLIC_URL: origin,
          APPROVAL_RP_ID: new URL(origin).hostname,
          NEXT_PUBLIC_APP_URL: origin,
          PASILLO_WALLET_ORIGIN: origin,
          PASILLO_WHATSAPP_NUMBER: '15550100599',
          WHATSAPP_PHONE_NUMBER_ID: phoneNumberId,
          WHATSAPP_FLOW_WALLET_SEND_ID: sendFormId,
        },
      },
      null,
      2
    )
  );
  const secrets = {
    ...ai,
    ...keys.secrets,
    STELLAR_SPONSOR_SECRET: keys.accounts.feePayer,
    STELLAR_CLAIM_ESCROW_SECRET: keys.accounts.escrow,
    STELLAR_TEST_BANK_SECRET: keys.accounts.bank,
  };
  writePrivate(
    home.settings,
    Object.entries(secrets)
      .map(([name, value]) => name + '=' + value)
      .join('\n') + '\n'
  );
  return accounts;
}

async function finish(name: string, command: string[], home: Home) {
  const child = Bun.spawn(command, {
    cwd: home.dir,
    env: isolated(home),
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [output, errors, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code) throw new Error(`${name} failed.\n${output}\n${errors}`);
}

async function inUse(port: number) {
  try {
    const socket = await Bun.connect({ hostname: 'localhost', port, socket: { data() {} } });
    socket.end();
    return true;
  } catch {
    return false;
  }
}

async function answers(url: string) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const response = await fetch(url, { tls: { ca: Bun.file(certificate.authority) } }).catch(
      () => null
    );
    if (response?.ok) return;
    await Bun.sleep(200);
  }
  throw new Error(url + ' did not answer within a minute.');
}

export interface Local {
  readonly origin: string;
  readonly listen: string;
  readonly whatsapp: string;
  readonly home: Home;
  readonly keys: Keys;
  readonly newAuthority: boolean;
  readonly exited: Promise<number>;
  stop(): Promise<void>;
}

export async function startLocal(options: {
  readonly port: number;
  readonly origin?: string;
  readonly ai?: boolean;
  readonly fresh?: boolean;
  /** Whether something outside reports what happens on the network, as Goldsky does when it is live. */
  readonly feed?: boolean;
  readonly print?: (line: string) => void;
}): Promise<Local> {
  const { port, fresh, feed = true, print = () => {} } = options;
  const ai = options.ai ? aiKeysOf(process.env) : {};
  if (!Number.isInteger(port) || port < 1024 || port > 65_534)
    throw new Error('Choose a port from 1024 to 65534.');
  const listen = 'https://localhost:' + port;
  const origin = options.origin ? new URL(options.origin).origin : listen;
  if (new URL(origin).protocol !== 'https:') throw new Error('Passkeys need an https address.');
  const taken = (await Promise.all([port, port + 1].map(inUse))).indexOf(true);
  if (taken >= 0)
    throw new Error(`Port ${port + taken} is already in use. Stop that program or choose --port.`);

  const home = openHome(origin);
  if (fresh) clean(home);
  const keys = loadKeys(home);
  const newAuthority = ensureCertificate();
  const whatsapp = 'http://127.0.0.1:' + (port + 1);
  const accounts = configure(home, keys, origin, whatsapp, ai);
  const wrangler = (...command: string[]) => [
    join(root, 'node_modules/.bin/wrangler'),
    ...command,
    '--persist-to',
    home.state,
    '--config',
    home.config,
    '--env-file',
    home.settings,
  ];

  await Promise.all([
    ensureAccounts(keys),
    // Its own copy, so that starting a second Pasillo does not reload the first one.
    finish(
      'The wallet build',
      [
        process.execPath,
        '--no-env-file',
        join(root, 'prototypes/landing/export.ts'),
        '--assets',
        home.site,
      ],
      home
    ),
    Bun.write(join(home.site, '_headers'), Bun.file(join(root, 'apps/api/public/_headers'))),
    finish('The database update', wrangler('d1', 'migrations', 'apply', 'DB', '--local'), home),
  ]);

  const messages = startWhatsApp({
    port: port + 1,
    origin: listen,
    home,
    keys,
    print,
    async fund(phone, dollars) {
      const wallet = walletOf(home, phone);
      if (!wallet) throw new Error('This person has not opened a wallet yet.');
      return sendDollars(keys, wallet, dollars);
    },
  });
  const log = openSync(home.log, 'w', 0o600);
  const worker = Bun.spawn(
    wrangler(
      'dev',
      '--port',
      String(port),
      '--inspector-port',
      '0',
      '--local-protocol',
      'https',
      '--https-key-path',
      certificate.key,
      '--https-cert-path',
      certificate.cert,
      '--show-interactive-dev-session=false'
    ),
    { cwd: home.dir, env: isolated(home), stdin: 'ignore', stdout: log, stderr: log }
  );
  closeSync(log);
  process.once('exit', () => worker.kill('SIGINT'));
  const stopWorker = async () => {
    worker.kill('SIGINT');
    const forced = setTimeout(() => worker.kill('SIGKILL'), 5000);
    await worker.exited;
    clearTimeout(forced);
    await messages.stop(true);
  };
  try {
    await Promise.race([
      answers(listen + '/health'),
      worker.exited.then(() => {
        throw new Error('The Worker stopped while starting. Read ' + home.log);
      }),
    ]);
  } catch (error) {
    await stopWorker();
    throw error;
  }
  const unfollow = feed
    ? followNetwork({ origin: listen, home, keys, accounts, print })
    : undefined;
  return {
    origin,
    listen,
    whatsapp,
    home,
    keys,
    newAuthority,
    exited: worker.exited,
    stop() {
      unfollow?.();
      return stopWorker();
    },
  };
}

async function main() {
  const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: {
      port: { type: 'string', default: '8443' },
      origin: { type: 'string' },
      ai: { type: 'boolean', default: false },
      fresh: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) return console.log(usage);
  const began = performance.now();
  console.log('Starting Pasillo against the Stellar test network.');
  const local = await startLocal({
    port: Number(values.port),
    origin: values.origin,
    ai: values.ai,
    fresh: values.fresh,
    print: console.log,
  });
  const say = (words: string) =>
    `curl -s ${local.whatsapp}/say --json '{"phone":"+593991110001","name":"Ana","text":"${words}"}'`;
  const trust =
    local.origin === local.listen
      ? `
Trust the address on a simulated iPhone, once for each simulator${local.newAuthority ? '. The certificate is new' : ''}
  xcrun simctl keychain booted add-root-cert ${certificate.authority}
`
      : '';
  console.log(`
Ready in ${((performance.now() - began) / 1000).toFixed(1)} s. Stop with Ctrl+C.

  Address    ${local.origin}
  Wallet     ${local.origin}/wallet/
  WhatsApp   ${local.whatsapp}  write as anyone and read what Pasillo sends
  Kept in    ${local.home.dir}
  Worker log ${local.home.log}
${trust}
Open a wallet. Pasillo replies with a link for that person's browser
  ${say('hola')}

Add test dollars to an open wallet
  curl -s ${local.whatsapp}/fund --json '{"phone":"+593991110001","dollars":25}'

Get the code that signs in to the phone app or the wallet page
  ${say('Pasillo login en')}
`);
  let stopping = false;
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
    process.on(signal, () => {
      if (stopping) return;
      stopping = true;
      void local.stop().then(() => process.exit());
    });
  await local.exited;
  if (stopping) return;
  await local.stop();
  throw new Error('The Worker stopped. Read ' + local.home.log);
}

if (import.meta.main)
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
