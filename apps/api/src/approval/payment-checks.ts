import type { WalletApprovalSessionRecord } from '@stellar-whatsapp/db';
import {
  createStellarRelayerFromEnv,
  readStellarOutcome,
  type StellarBroadcast,
  type StellarNetwork,
  type StellarOutcome,
  type StellarRelayerEnv,
} from '@stellar-whatsapp/wallet-stellar';
import { HTTPException } from 'hono/http-exception';
import { activeNetwork, canRelay } from '../chain-config';
import { reportFailure } from '../failures';

/** No request runs this long, so work left half done after it will not continue by itself. */
export const STALLED_AFTER_MS = 120_000;
/** Most payments end within two minutes, so one that is still open now needs attention. */
export const STUCK_AFTER_MS = 10 * 60_000;

export interface SentPayment {
  readonly network: StellarNetwork;
  readonly broadcast: StellarBroadcast;
  /** The hash this payment is filed under, once the network or a relay has named one. */
  readonly txHash?: string;
  readonly expectedHash?: string;
  readonly relayTransactionId?: string;
}

/** An approval that has not reached its end. */
export interface OpenApproval {
  readonly startedAt: string;
  /** When a request took it up. That request may still be working on it. */
  readonly busySince?: string;
  readonly sent?: SentPayment;
}

const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined);

export function openApproval(record: WalletApprovalSessionRecord): OpenApproval | null {
  const { consumedAt, executionResult: state } = record;
  if (!consumedAt || !state) return null;
  const { status, network } = state;
  const txHash = text(state['txHash']);
  const takenAt = text(state['startedAt']) ?? consumedAt;
  if (status === 'executing' || (status === 'deploying' && !txHash))
    return { startedAt: takenAt, busySince: takenAt };
  const waiting = ['broadcast_uncertain', 'submitted', 'deploying', 'retry_projection'];
  if (
    (status !== 'applying' && !waiting.includes(String(status))) ||
    (network !== 'stellar-testnet' && network !== 'stellar-mainnet')
  )
    return null;
  const broadcast = (state['broadcast'] as StellarBroadcast | undefined) ?? {
    startedAt: consumedAt,
  };
  return {
    startedAt: broadcast.startedAt,
    busySince: status === 'applying' ? takenAt : undefined,
    sent: {
      network,
      broadcast,
      txHash,
      expectedHash: text(state['expectedHash']),
      relayTransactionId: text(state['relayTransactionId']),
    },
  };
}

/** An approval that is over, with the transaction that paid. */
export function settledApproval(record: WalletApprovalSessionRecord): SentPayment | null {
  const { consumedAt, executionResult: state } = record;
  const { status, network } = state ?? {};
  const txHash = text(state?.['txHash']);
  if (
    !consumedAt ||
    !txHash ||
    status !== 'approved' ||
    (network !== 'stellar-testnet' && network !== 'stellar-mainnet')
  )
    return null;
  return { network, txHash, broadcast: { startedAt: consumedAt } };
}

export async function readOutcome(
  sent: SentPayment,
  env:
    | (StellarRelayerEnv & { readonly STELLAR_NETWORK?: string; readonly ENVIRONMENT?: string })
    | undefined,
  fetchImpl?: typeof fetch
): Promise<StellarOutcome> {
  const { network, broadcast, relayTransactionId } = sent;
  if (!activeNetwork(env, network)) return { kind: 'unknown' };
  let txHash = sent.txHash ?? sent.expectedHash;
  if (!txHash && relayTransactionId && env && canRelay(env, network)) {
    const relay = createStellarRelayerFromEnv(env, fetchImpl && { fetchImpl });
    if (relay && 'findTransactionHash' in relay)
      txHash = await relay.findTransactionHash(relayTransactionId).catch(() => undefined);
  }
  return readStellarOutcome({
    network,
    broadcast,
    txHash,
    rpcUrl: env?.STELLAR_SOROBAN_RPC_URL,
    fetchImpl,
  });
}

export interface WatchedApproval {
  readonly kind: 'approval' | 'claim';
  readonly id: string;
}
export type WatchedPayment = WatchedApproval | { readonly kind: 'test_money'; readonly id: string };

export interface PaymentCheckBindings {
  readonly ENVIRONMENT?: string;
  readonly PAYMENT_CHECKS?: {
    idFromName(name: string): unknown;
    get(id: unknown): { fetch(request: Request): Promise<Response> };
  };
}

interface Watch {
  readonly payment: WatchedPayment;
  readonly armedAt: number;
}

interface WatcherState {
  storage: {
    kv: { get(key: string): Watch | undefined; put(key: string, value: Watch): void };
    setAlarm(at: number): Promise<void>;
  };
}

const FIRST_CHECK_MS = 3_000;
const HOUR_MS = 60 * 60_000;
/**
 * The longer something has been open, the less often it is worth asking about. The first hour is an
 * exception, because an approval can be proven unused only from about minute 30 to 55.
 */
export const nextWait = (age: number) =>
  Math.min(Math.max(age / 2, FIRST_CHECK_MS), age < HOUR_MS ? 5 * 60_000 : 6 * HOUR_MS);
/** By then every approval has expired and no relay is still trying, so the ledger has the answer. */
export const CREATION_ENDS_AFTER_MS = HOUR_MS;
/** Stellar nodes keep transactions for seven days, so a later question has no answer. */
const GIVE_UP_AFTER_MS = 7 * 24 * 60 * 60_000;

/** Call this before anything is sent, so that a payment never exists without its safety net. */
export async function watchPayment(
  env: PaymentCheckBindings | undefined,
  payment: WatchedPayment
): Promise<void> {
  const watchers = env?.PAYMENT_CHECKS;
  if (!watchers) {
    if (env?.ENVIRONMENT === 'production')
      throw new HTTPException(503, { message: 'PAYMENT_CHECKS_UNAVAILABLE' });
    return;
  }
  const response = await watchers
    .get(watchers.idFromName(payment.kind + ':' + payment.id))
    .fetch(
      new Request('https://payments.internal/', { method: 'POST', body: JSON.stringify(payment) })
    );
  if (!response.ok) throw new HTTPException(503, { message: 'PAYMENT_CHECKS_UNAVAILABLE' });
}

/**
 * Returns when the payment began while something is left to do, or null once it is over and everyone
 * it paid could be told.
 */
export type PaymentCheck<Env> = (
  payment: WatchedPayment,
  armedAt: number,
  env: Env
) => Promise<number | null>;

export abstract class PaymentWatcher<Env> {
  protected abstract readonly check: PaymentCheck<Env>;

  constructor(
    private readonly state: WatcherState,
    private readonly env: Env
  ) {}

  async fetch(request: Request) {
    if (request.method !== 'POST') return new Response(null, { status: 405 });
    const { storage } = this.state;
    const armedAt = Date.now();
    storage.kv.put('watch', { payment: (await request.json()) as WatchedPayment, armedAt });
    await storage.setAlarm(armedAt + FIRST_CHECK_MS);
    return new Response(null, { status: 204 });
  }

  async alarm() {
    const { storage } = this.state;
    const watch = storage.kv.get('watch');
    if (!watch) return;
    let since: number | null = watch.armedAt;
    try {
      since = await this.check(watch.payment, watch.armedAt, this.env);
    } catch (error) {
      reportFailure('payment_check_failed', { ...watch.payment }, error);
    }
    // Armed again while this check ran, so the newer alarm stands.
    if (since === null || storage.kv.get('watch')?.armedAt !== watch.armedAt) return;
    const age = Date.now() - since;
    if (age > GIVE_UP_AFTER_MS) return;
    await storage.setAlarm(Date.now() + nextWait(age));
  }
}
