import {
  createD1HarnessStore,
  createMemoryHarnessStore,
  type D1DatabaseLike,
  ensureD1Schema,
  type HarnessStore,
  type UserRecord,
  type WorkspaceRecord,
} from '@stellar-whatsapp/db';

interface RuntimeSingleton {
  store: HarnessStore;
  seedPromise: Promise<{ workspace: WorkspaceRecord; user: UserRecord }>;
}

const RUNTIME_KEY = Symbol.for('stellar.whatsapp.runtime');

const globalRuntime = globalThis as typeof globalThis & {
  [RUNTIME_KEY]?: RuntimeSingleton;
};

let d1SchemaEnsured = false;

function isD1DatabaseLike(value: unknown): value is D1DatabaseLike {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.prepare === 'function' &&
    typeof candidate.batch === 'function' &&
    typeof candidate.exec === 'function'
  );
}

async function resolveCloudflareD1(): Promise<D1DatabaseLike | null> {
  try {
    const { getCloudflareContext } = await import('@opennextjs/cloudflare');
    const context = await getCloudflareContext({ async: true });
    const env = context?.env as Record<string, unknown> | undefined;
    const db = env?.DB;
    return isD1DatabaseLike(db) ? db : null;
  } catch {
    return null;
  }
}

function getMemorySingleton(): RuntimeSingleton {
  if (!globalRuntime[RUNTIME_KEY]) {
    const store = createMemoryHarnessStore();
    globalRuntime[RUNTIME_KEY] = {
      store,
      seedPromise: store.seedDemoWorkspace(),
    };
  }
  return globalRuntime[RUNTIME_KEY];
}

export async function getRuntimeContext(): Promise<{
  store: HarnessStore;
  workspace: WorkspaceRecord;
  user: UserRecord;
}> {
  const d1 = await resolveCloudflareD1();
  if (d1) {
    if (!d1SchemaEnsured) {
      await ensureD1Schema(d1);
      d1SchemaEnsured = true;
    }
    const store = createD1HarnessStore(d1);
    const { workspace, user } = await store.seedDemoWorkspace();
    return { store, workspace, user };
  }

  const singleton = getMemorySingleton();
  const { workspace, user } = await singleton.seedPromise;
  return { store: singleton.store, workspace, user };
}

export async function getRuntimeStore(): Promise<HarnessStore> {
  const { store } = await getRuntimeContext();
  return store;
}

export function formatMoneyCents(amountCents: number, currency = 'USD'): string {
  const amount = amountCents / 100;
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${currency}`;
  }
}

export function generateRandomTokenHex(byteLength = 24): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

export function resolveRequestOrigin(request: Request): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (configured) return configured.replace(/\/$/, '');
  return new URL(request.url).origin;
}
