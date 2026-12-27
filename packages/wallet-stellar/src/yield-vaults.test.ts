import { expect, test } from 'bun:test';
import { Address, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import { getStellarYieldVault, readStellarVaultBalance, STELLAR_PINNED_CONTRACTS } from './index';

const vault = getStellarYieldVault('stellar-mainnet', 'defindex')!;
const ownerAddress = STELLAR_PINNED_CONTRACTS.mainnet.thresholdPolicy;
const query = { network: vault.network, vaultAddress: vault.contractId, ownerAddress };

function read(
  options: {
    asset?: string;
    shares?: bigint;
    amounts?: bigint[];
    conversionLedger?: number;
    restoreRequired?: boolean;
    observed?: [string, unknown][];
  } = {}
) {
  return readStellarVaultBalance({
    ...query,
    fetchImpl: async (_, init) => {
      const { params } = JSON.parse(String(init?.body));
      const envelope = xdr.TransactionEnvelope.fromXdr(params.transaction, 'base64');
      if (envelope.type !== 'envelopeTypeTx') throw new Error('Missing transaction.');
      const op = envelope.v1.tx.operations[0]!.body;
      if (op.type !== 'invokeHostFunction') throw new Error('Missing invocation.');
      const fn = op.invokeHostFunctionOp.hostFunction;
      if (fn.type !== 'hostFunctionTypeInvokeContract') throw new Error('Missing contract.');
      const method = fn.invokeContract.functionName.toString();
      const arg = fn.invokeContract.args[0];
      options.observed?.push([method, arg && scValToNative(arg)]);
      const reply =
        method === 'balance'
          ? nativeToScVal(options.shares ?? 30_000_000n, { type: 'i128' })
          : method === 'get_assets'
            ? nativeToScVal([
                { address: new Address(options.asset ?? vault.assetContractId).toScVal() },
              ])
            : nativeToScVal(options.amounts ?? [35_000_000n]);
      const latestLedger =
        method === 'get_asset_amounts_per_shares' ? (options.conversionLedger ?? 100) : 100;
      return Response.json({
        result: {
          latestLedger,
          results: [{ xdr: reply.toXdr('base64') }],
          ...(options.restoreRequired ? { restorePreamble: {} } : {}),
        },
      });
    },
  });
}

test('reads the wallet share count and values it in the supported asset through the vault', async () => {
  const observed: [string, unknown][] = [];
  expect(await read({ observed })).toMatchObject({
    ok: true,
    sharesRaw: '30000000',
    underlyingRaw: '35000000',
  });
  expect(observed).toContainEqual(['balance', ownerAddress]);
  expect(observed).toContainEqual(['get_asset_amounts_per_shares', 30_000_000n]);
});

test('distinguishes a proven zero from a failed, mixed-ledger or incompatible balance read', async () => {
  const observed: [string, unknown][] = [];
  expect(await read({ shares: 0n, observed })).toMatchObject({
    ok: true,
    sharesRaw: '0',
    underlyingRaw: '0',
  });
  expect(observed).toHaveLength(2);
  const unavailable = await Promise.all(
    [
      { shares: -1n },
      { amounts: [-1n] },
      { amounts: [] },
      { amounts: [5n, 10n] },
      { asset: ownerAddress },
      { conversionLedger: 101 },
      { restoreRequired: true },
    ].map((options) => read(options))
  );
  for (const result of unavailable) {
    expect(result.ok).toBe(false);
    expect(result).not.toHaveProperty('underlyingRaw');
    expect(result).not.toHaveProperty('sharesRaw');
  }
});
