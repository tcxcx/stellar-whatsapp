import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { payFromAccount, type StellarNodeEnv } from './account-payment';
import type { FeePayerDatabase } from './fee-payer-turns';
import type { StellarFetch, Wait } from './stellar-rpc';

/** Dollars are free here. A signature made for this network is worth nothing on any other. */
const network = 'stellar-testnet';

export interface TestBankEnv extends StellarNodeEnv {
  readonly STELLAR_NETWORK?: string;
  readonly STELLAR_TEST_BANK_SECRET?: string;
  readonly DB?: FeePayerDatabase;
}

function bankSigner(env: TestBankEnv): Keypair | null {
  const seed = env.STELLAR_TEST_BANK_SECRET?.trim();
  if (env.STELLAR_NETWORK?.trim() !== network || !seed) return null;
  return StrKey.isValidEd25519SecretSeed(seed) ? Keypair.fromSecret(seed) : null;
}

/** The account that gives test dollars away, or null where there is none. */
export function testBankAddress(env: TestBankEnv): string | null {
  return bankSigner(env)?.publicKey() ?? null;
}

/** Rejects only when nothing was sent. */
export async function sendTestDollars(
  env: TestBankEnv,
  gift: {
    readonly amountCents: number;
    readonly recipientAddress: string;
    /** Keep the hash here. Nothing is sent when it rejects. */
    readonly beforeBroadcast: (txHash: string) => Promise<void>;
  },
  options: { readonly fetchImpl?: StellarFetch; readonly wait?: Wait } = {}
) {
  const signer = bankSigner(env);
  if (!signer) throw new Error('STELLAR_TEST_BANK_NOT_CONFIGURED');
  const { amountCents, recipientAddress, beforeBroadcast } = gift;
  const amountMinor = String(BigInt(amountCents) * 100_000n);
  return payFromAccount(
    env,
    { signer, network, asset: 'USDC', amountMinor, recipientAddress, beforeBroadcast },
    options
  );
}
