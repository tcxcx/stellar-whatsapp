import { axelarStep, type AxelarTerms } from './axelar';
import {
  advanceTransfer,
  type AskPermission,
  type CctpBurnSource,
  type CctpPermission,
  type CctpProgress,
  type CctpPurpose,
  cctpStep,
  type CctpTerms,
  type CctpTransfer,
  hasCctpEnded,
  openCctpTransfer,
  type TransferTerms,
} from './cctp';
import { mayTreasurySign, onTreasuryChange, type TreasuryRunEnv } from './treasury-run';

type TransfersEnv = TreasuryRunEnv;

/** Each bridge knows its own next step. Everything around it is the same for both. */
const stepOf =
  (env: TransfersEnv, maySign: AskPermission) =>
  ({ terms, ...rest }: Stored['transfer'], now: number) =>
    'over' in terms
      ? axelarStep(env, { terms, ...rest }, now, maySign)
      : cctpStep(env, { terms, ...rest }, now, maySign);

/** What went wrong, in one line. A node's address can hold a key, so none reaches the logs. */
function describe(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown';
  const answered = 'details' in error && typeof error.details === 'string' && error.details;
  const [line = ''] = (answered || error.message).split('\n', 1);
  return line.replace(/\w+:\/\/\S+/g, '(address)').slice(0, 200);
}

/** What the feature behind a transfer adds to it. */
export interface CctpOwner {
  /** Asked before this Worker signs. Without it, a transfer is signed as soon as it starts. */
  maySign?(env: TransfersEnv, transfer: CctpTransfer<TransferTerms>): Promise<CctpPermission>;
  /** Told of each step. It can run more than once for the same one, and again until it succeeds. */
  onChange?(env: TransfersEnv, transfer: CctpTransfer<TransferTerms>): Promise<void>;
}

export type CctpOwners = Partial<Record<CctpPurpose, CctpOwner>>;

const OWNERS: CctpOwners = {
  treasury: { maySign: mayTreasurySign, onChange: onTreasuryChange },
};

interface Stored {
  readonly transfer: CctpTransfer<CctpTerms | AxelarTerms>;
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
    private readonly env: TransfersEnv,
    private readonly owners: CctpOwners = OWNERS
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
    const { terms, burn } = (await request.json()) as {
      terms: CctpTerms | AxelarTerms;
      burn: CctpBurnSource;
    };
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
      return new Response(describe(error), { status: 503 });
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
    const book = ({ since }: Stored['transfer']) =>
      storage.setAlarm(Date.now() + Math.min(LATEST, Math.max(SOONEST, (Date.now() - since) / 8)));
    await book(stored.transfer);
    const save = (change: Partial<Stored>) => {
      stored = { ...(stored as Stored), ...change };
      storage.kv.put('transfer', stored);
    };
    save({ checkedAt: Date.now() });
    const report = (error: unknown) => {
      const { terms, progress } = (stored as Stored).transfer;
      const { id, purpose } = terms;
      console.warn('cctp_retry', { id, purpose, at: progress.at, error: describe(error) });
    };
    try {
      const owner = this.owners[stored.transfer.terms.purpose];
      const maySign: AskPermission = async (asked) =>
        (await owner?.maySign?.(this.env, asked)) ?? 'yes';
      const transfer = await advanceTransfer(
        stored.transfer,
        (next) => save({ transfer: next }),
        stepOf(this.env, maySign),
        report
      );
      if (stored.told !== transfer.progress.at) {
        await owner?.onChange?.(this.env, transfer);
        save({ told: transfer.progress.at });
      }
      if (hasCctpEnded(transfer)) await storage.deleteAlarm();
      else await book(transfer);
    } catch (error) {
      report(error);
    }
  }
}
