import {
  advanceCctpTransfer,
  type CctpBurnSource,
  type CctpEnv,
  type CctpProgress,
  type CctpPurpose,
  type CctpTerms,
  type CctpTransfer,
  hasCctpEnded,
  openCctpTransfer,
} from './cctp';

/**
 * What each purpose does when its transfer moves on. A handler can run more than once for the same
 * step, and it is asked again until it succeeds.
 */
const ON_CHANGE: Partial<
  Record<CctpPurpose, (env: CctpEnv, transfer: CctpTransfer) => Promise<void>>
> = {};

interface Stored {
  readonly transfer: CctpTransfer;
  readonly checkedAt: number;
  readonly told: CctpProgress['at'] | null;
}

export interface CctpTransfersState {
  readonly storage: {
    readonly kv: { get(key: string): Stored | undefined; put(key: string, value: Stored): void };
    getAlarm(): Promise<number | null>;
    setAlarm(at: number): Promise<void>;
    deleteAlarm(): Promise<void>;
  };
}

const SOONEST = 5_000;
const LATEST = 60 * 60_000;

/** One transfer, moved along by its own alarm until it ends. */
export class CctpTransfers {
  constructor(
    private readonly state: CctpTransfersState,
    private readonly env: CctpEnv
  ) {}

  async fetch(request: Request): Promise<Response> {
    const { storage } = this.state;
    if (request.method === 'GET') {
      const stored = storage.kv.get('transfer');
      if (!stored) return new Response(null, { status: 404 });
      const soon = Math.max(Date.now(), stored.checkedAt + SOONEST);
      const booked = await storage.getAlarm();
      if (booked !== null && booked > soon) await storage.setAlarm(soon);
      return Response.json(stored.transfer);
    }
    const { terms, burn } = (await request.json()) as { terms: CctpTerms; burn: CctpBurnSource };
    const answer = (stored: Stored) =>
      JSON.stringify(stored.transfer.terms) === JSON.stringify(terms)
        ? Response.json(stored.transfer)
        : new Response('CCTP_TERMS_CONFLICT', { status: 409 });
    const existing = storage.kv.get('transfer');
    if (existing) return answer(existing);
    let progress: CctpProgress;
    try {
      progress = await openCctpTransfer(this.env, terms, burn);
    } catch (error) {
      return new Response(error instanceof Error ? error.message : null, { status: 503 });
    }
    const raced = storage.kv.get('transfer');
    if (raced) return answer(raced);
    const opened = { transfer: { terms, progress, since: Date.now() }, checkedAt: 0, told: null };
    storage.kv.put('transfer', opened);
    await storage.setAlarm(Date.now());
    return answer(opened);
  }

  async alarm(): Promise<void> {
    const { storage } = this.state;
    let stored = storage.kv.get('transfer');
    if (!stored) return;
    // The next try is booked before any work, so an outage or a crash can only delay a transfer.
    const book = ({ since }: CctpTransfer) =>
      storage.setAlarm(Date.now() + Math.min(LATEST, Math.max(SOONEST, (Date.now() - since) / 8)));
    await book(stored.transfer);
    const save = (change: Partial<Stored>) => {
      stored = { ...(stored as Stored), ...change };
      storage.kv.put('transfer', stored);
    };
    save({ checkedAt: Date.now() });
    try {
      const transfer = await advanceCctpTransfer(this.env, stored.transfer, (next) =>
        save({ transfer: next })
      );
      if (stored.told !== transfer.progress.at) {
        await ON_CHANGE[transfer.terms.purpose]?.(this.env, transfer);
        save({ told: transfer.progress.at });
      }
      if (hasCctpEnded(transfer)) await storage.deleteAlarm();
      else await book(transfer);
    } catch (error) {
      const { terms, progress } = stored.transfer;
      console.warn('cctp_retry', {
        purpose: terms.purpose,
        at: progress.at,
        error: error instanceof Error ? error.message.slice(0, 200) : 'unknown',
      });
    }
  }
}
