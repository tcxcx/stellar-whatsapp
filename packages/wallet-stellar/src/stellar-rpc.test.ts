import { expect, test } from 'bun:test';
import { nativeToScVal, StrKey } from '@stellar/stellar-sdk';
import { createStellarWalletAdapter, STELLAR_PINNED_CONTRACTS } from './index';

const account = {
  accountId: 'swa_ana',
  customerId: 'ana',
  lane: 'customer_self_custody' as const,
  family: 'stellar' as const,
  network: 'stellar-testnet' as const,
  address: StrKey.encodeContract(new Uint8Array(32).fill(0x31)),
  contractVersion: 'oz-stellar-accounts',
  codeHashOrWasmHash: STELLAR_PINNED_CONTRACTS.accountWasmHashV080,
  primaryPasskeyId: 'ana',
  recoveryGuardianIds: [],
  deployed: true,
  createdAt: '2026-12-29T12:00:00.000Z',
};
const fifteen = {
  latestLedger: 6_510_179,
  results: [{ xdr: nativeToScVal(150_000_000n, { type: 'i128' }).toXdr('base64') }],
};

/** A node that is busy for its first answers. The error is the one the public test network gives. */
function node(busyAnswers: number) {
  let asked = 0;
  const { getBalances } = createStellarWalletAdapter({
    fetchImpl: async () =>
      Response.json({
        jsonrpc: '2.0',
        id: 1,
        ...(asked++ < busyAnswers
          ? { error: { code: -32004, message: 'preflight queue full; retry later' } }
          : { result: fifteen }),
      }),
  });
  return { balances: () => getBalances({ account }), asked: () => asked };
}

test('a balance is shown although the network was busy for a moment', async () => {
  const shown = (await node(2).balances()).map((balance) => balance.displayAmountCents);
  expect(shown).toEqual([1_500, 1_500]);
});

test('a network that stays busy is reported and not asked forever', async () => {
  const busy = node(Infinity);
  await expect(busy.balances()).rejects.toThrow('retry later');
  await Bun.sleep(1_500);
  expect(busy.asked()).toBeLessThanOrEqual(6);
});
