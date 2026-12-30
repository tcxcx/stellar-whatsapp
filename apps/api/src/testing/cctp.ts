import { setSystemTime } from 'bun:test';
import { Keypair } from '@stellar/stellar-sdk';
import { simulateCctp } from '../../../../packages/wallet-evm/src/testing/cctp-world';
import { type CctpProgress, readCctpTransfer } from '../cctp';
import { type CctpOwners, CctpTransfers, type CctpTransfersState } from '../cctp-transfers';
import type { TreasuryRunEnv } from '../treasury-run';

type Stored = NonNullable<ReturnType<CctpTransfersState['storage']['kv']['get']>>;

interface TransferObject {
  readonly saved: Map<string, Stored>;
  readonly state: CctpTransfersState;
  alarm: number | null;
}

export const treasuryKeys = {
  stellar: Keypair.fromRawEd25519Seed(new Uint8Array(32).fill(7)),
  sponsor: Keypair.fromRawEd25519Seed(new Uint8Array(32).fill(9)),
  evm: {
    key: `0x${'11'.repeat(32)}`,
    address: '0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a',
  },
} as const;

/**
 * The transport as a deploy runs it, on simulated networks and a clock the test moves. Call
 * `restore` when done, because it replaces the global fetch and Date.
 */
export function openCctp(extra?: object, owners?: CctpOwners) {
  const world = simulateCctp();
  const realFetch = globalThis.fetch;
  globalThis.fetch = world.fetch;
  setSystemTime(new Date('2026-12-29T12:00:00.000Z'));
  const objects = new Map<string, TransferObject>();
  /** Set to a step to stop the process right after that step is saved. */
  const crash: { after: CctpProgress['at'] | null } = { after: null };
  const env: TreasuryRunEnv & { readonly STELLAR_NETWORK: string } = {
    STELLAR_NETWORK: 'stellar-testnet',
    STELLAR_SPONSOR_SECRET: treasuryKeys.sponsor.secret(),
    TREASURY_STELLAR_SECRET: treasuryKeys.stellar.secret(),
    TREASURY_EVM_PRIVATE_KEY: treasuryKeys.evm.key,
    ...extra,
    CCTP_TRANSFERS: {
      idFromName: (name: string) => name,
      get: (id: unknown) => ({
        // A new actor each time, because a real one can be evicted between any two calls.
        fetch: (request: Request) =>
          new CctpTransfers(objectOf(String(id)).state, env, owners).fetch(request),
      }),
    },
  };

  function objectOf(id: string): TransferObject {
    const known = objects.get(id);
    if (known) return known;
    const saved = new Map<string, Stored>();
    const made: TransferObject = {
      saved,
      alarm: null,
      state: {
        storage: {
          kv: {
            get: (key) => structuredClone(saved.get(key)),
            put: (key, value) => {
              saved.set(key, structuredClone(value));
              if (value.transfer.progress.at !== crash.after) return;
              crash.after = null;
              throw new Error('process stopped');
            },
          },
          getAlarm: async () => made.alarm,
          setAlarm: async (at) => void (made.alarm = at),
          deleteAlarm: async () => void (made.alarm = null),
        },
      },
    };
    objects.set(id, made);
    return made;
  }

  /** Lets time pass, firing every alarm on the way, and says where the transfer stands. */
  async function pass(id: string, seconds: number) {
    const end = Date.now() + seconds * 1000;
    const object = objectOf(id);
    while (object.alarm !== null && object.alarm <= end) {
      setSystemTime(new Date(Math.max(Date.now(), object.alarm)));
      object.alarm = null;
      await new CctpTransfers(object.state, env, owners).alarm();
    }
    setSystemTime(new Date(end));
    const transfer = await readCctpTransfer(env, id);
    if (!transfer) throw new Error(`No transfer ${id}`);
    return transfer;
  }

  return {
    env,
    world,
    pass,
    crash,
    booked: (id: string) => objectOf(id).alarm,
    restore() {
      globalThis.fetch = realFetch;
      setSystemTime();
    },
  };
}
