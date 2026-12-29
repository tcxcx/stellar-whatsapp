import {
  createD1HarnessStore,
  type ClaimablePaymentLinkRecord,
  type D1DatabaseLike,
} from '@stellar-whatsapp/db';
import {
  resolveStellarClaimEscrowAddress,
  type StellarClaimEscrowEnv,
} from '@stellar-whatsapp/wallet-stellar';
import { reportFailure } from '../failures';
import { WalletChanges, type WalletEventRooms } from '../wallet-events';
import { returnExpiredClaim } from './claims';
import { nextWait, type PaymentCheckBindings } from './payment-checks';

export interface ClaimReturnBindings extends StellarClaimEscrowEnv, PaymentCheckBindings {
  readonly DB?: D1DatabaseLike;
  readonly CLAIM_HOLD_DAYS?: string;
  readonly STELLAR_NETWORK?: string;
  readonly WALLET_EVENTS?: WalletEventRooms;
  readonly CLAIM_RETURNS?: {
    idFromName(name: string): unknown;
    get(id: unknown): { fetch(request: Request): Promise<Response> };
  };
}

export function claimDays(value: unknown) {
  if (value === undefined) return 7;
  const days = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof days !== 'number' || !Number.isSafeInteger(days) || days < 1 || days > 365)
    throw new Error('CLAIM_TERM_INVALID');
  return days;
}

export function fundingAddress(env?: ClaimReturnBindings) {
  if (!env || (env.ENVIRONMENT === 'production' && (!env.DB || !env.CLAIM_RETURNS))) return;
  return resolveStellarClaimEscrowAddress(env);
}

export async function scheduleClaimReturn(
  env: ClaimReturnBindings | undefined,
  link: ClaimablePaymentLinkRecord,
  failedTxHash?: string
) {
  if (
    link.kind !== 'claimable_link' ||
    (failedTxHash ? link.claimTxHash !== failedTxHash : link.status !== 'funded')
  )
    return;
  const namespace = env?.CLAIM_RETURNS;
  if (!namespace) {
    if (env?.ENVIRONMENT === 'production') throw new Error('CLAIM_RETURN_UNAVAILABLE');
    return;
  }
  const response = await namespace.get(namespace.idFromName(link.id)).fetch(
    new Request('https://returns.internal/', {
      method: 'POST',
      body: link.id,
      headers: failedTxHash ? { 'X-Failed-Transaction': failedTxHash } : {},
    })
  );
  if (!response.ok) throw new Error('CLAIM_RETURN_UNAVAILABLE');
}

interface ClaimState {
  storage: {
    kv: { get(key: string): string | undefined; put(key: string, value: string): void };
    setAlarm(at: number): Promise<void>;
  };
}

const MAX_AUTOMATIC_RETURNS = 2;
const RETURN_RETRY_DELAY_MS = 60_000;

export class ClaimReturns {
  constructor(
    private readonly state: ClaimState,
    private readonly env: ClaimReturnBindings
  ) {}

  async fetch(request: Request) {
    if (request.method !== 'POST' || !this.env.DB) return new Response(null, { status: 400 });
    const { storage } = this.state;
    const id = await request.text();
    if (!id || id.length > 160) return new Response(null, { status: 400 });
    const stored = storage.kv.get('id');
    if (stored && stored !== id) return new Response(null, { status: 409 });
    const link = await createD1HarnessStore(this.env.DB).getClaimablePaymentLink(id);
    if (!link || link.kind !== 'claimable_link' || !Number.isFinite(Date.parse(link.expiresAt)))
      return new Response(null, { status: 404 });
    const failed = request.headers.get('X-Failed-Transaction');
    const released =
      failed &&
      failed === link.claimTxHash &&
      (link.status === 'returning' || link.status === 'redeeming');
    const attempts = Number(storage.kv.get('attempts') ?? 0);
    if (
      attempts < MAX_AUTOMATIC_RETURNS &&
      (released || (!failed && link.status === 'funded' && !link.claimTxHash))
    ) {
      storage.kv.put('id', id);
      const retryAt = Number(storage.kv.get('retryAt') ?? 0);
      const earliest = Date.now() + (released ? RETURN_RETRY_DELAY_MS : 0);
      await storage.setAlarm(Math.max(earliest, Date.parse(link.expiresAt), retryAt));
    }
    return new Response(null, { status: 204 });
  }

  async alarm() {
    const { storage } = this.state;
    const id = storage.kv.get('id');
    const attempts = Number(storage.kv.get('attempts') ?? 0);
    if (!id || attempts >= MAX_AUTOMATIC_RETURNS) return;
    if (!this.env.DB) throw new Error('CLAIM_RETURN_UNAVAILABLE');
    const source = createD1HarnessStore(this.env.DB);
    const changes = this.env.WALLET_EVENTS && new WalletChanges(this.env.WALLET_EVENTS);
    try {
      const response = await returnExpiredClaim({
        store: changes?.observe(source) ?? source,
        env: this.env,
        linkId: id,
        now: () => new Date(Date.now()),
      });
      if (response.status >= 500)
        throw new Error(((await response.json()) as { code: string }).code);
      if (response.ok || response.status === 422) {
        const count = attempts + 1;
        storage.kv.put('attempts', String(count));
        if (count < MAX_AUTOMATIC_RETURNS) {
          const retryAt = Date.now() + RETURN_RETRY_DELAY_MS;
          storage.kv.put('retryAt', String(retryAt));
          if (response.status === 422) await storage.setAlarm(retryAt);
        }
      }
    } catch (error) {
      // Cloudflare drops an alarm that fails seven times in a row, and an outage can last longer.
      reportFailure('claim_return_failed', { id }, error);
      const since = Number(storage.kv.get('failingSince') ?? Date.now());
      storage.kv.put('failingSince', String(since));
      await storage.setAlarm(Date.now() + nextWait(Date.now() - since));
    } finally {
      await changes?.publish();
    }
  }
}
