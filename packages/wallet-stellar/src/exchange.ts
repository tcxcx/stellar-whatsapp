import { Address, nativeToScVal, scValToNative, StrKey, xdr } from '@stellar/stellar-sdk';
import { ALLOWED_SAC_ASSETS, STELLAR_EXCHANGE_ROUTERS, type StellarNetwork } from './constants';
import {
  buildUnsignedContractInvokeAuthEntry,
  buildUsdcSacTransferHostFunction,
} from './soroban-xdr';
import { readStellarContract, type StellarNode } from './stellar-rpc';
import { bytesToHex } from './submission';

const COUNTERPART = { USDC: 'EURC', EURC: 'USDC' } as const;
export type StellarExchangeAsset = keyof typeof COUNTERPART;

/** One swap inside the customer's own account. Amounts are in the token's smallest unit. */
export interface StellarExchange {
  readonly network: StellarNetwork;
  readonly owner: string;
  readonly fromAsset: StellarExchangeAsset;
  /** The pool's name on the router, 32 bytes in hex. The signed call cannot use another pool. */
  readonly poolIndex: string;
  readonly amountStroops: bigint;
  readonly minimumStroops: bigint;
}

export interface StellarExchangeQuote {
  readonly fromAsset: StellarExchangeAsset;
  readonly toAsset: StellarExchangeAsset;
  readonly poolIndex: string;
  readonly receiveStroops: bigint;
  /** Half of what going there and back would lose, in the currency that is sent. */
  readonly costStroops: bigint;
}

const u128 = (value: bigint) => nativeToScVal(value, { type: 'u128' });

function pair(network: StellarNetwork, fromAsset: StellarExchangeAsset) {
  const from = ALLOWED_SAC_ASSETS[network][fromAsset].contractId;
  const to = ALLOWED_SAC_ASSETS[network][COUNTERPART[fromAsset]].contractId;
  // The router refuses a token list that is not in the order of the contract ids' bytes.
  const sorted = [from, to].sort((a, b) =>
    bytesToHex(StrKey.decodeContract(a)) < bytesToHex(StrKey.decodeContract(b)) ? -1 : 1
  );
  return {
    from,
    to,
    sorted,
    tokens: xdr.ScVal.scvVec(sorted.map((id) => new Address(id).toScVal())),
  };
}

/**
 * The best pool for this exact amount, or null when no pool can swap it both ways right now.
 * https://docs.aqua.network/developers/reference/router-and-pool-contracts.md
 */
export async function quoteStellarExchange(
  input: StellarNode & Pick<StellarExchange, 'fromAsset' | 'amountStroops'>
): Promise<StellarExchangeQuote | null> {
  const { network, fromAsset, amountStroops } = input;
  const { from, to, sorted, tokens } = pair(network, fromAsset);
  const router = STELLAR_EXCHANGE_ROUTERS[network];
  const listed = await readStellarContract(input, router, 'get_pools', tokens);
  if (amountStroops <= 0n || listed?.value.type !== 'scvMap') return null;

  const estimate = async (pool: string, sold: string, units: bigint) => {
    const [soldAt, boughtAt] = sorted[0] === sold ? [0, 1] : [1, 0];
    const positions = [xdr.ScVal.scvU32(soldAt), xdr.ScVal.scvU32(boughtAt)];
    const answer = await readStellarContract(
      input,
      pool,
      'estimate_swap',
      ...positions,
      u128(units)
    );
    const received: unknown = answer && scValToNative(answer.value);
    return typeof received === 'bigint' ? received : 0n;
  };
  const offers = await Promise.all(
    (listed.value.map ?? []).map(async ({ key, val }) => {
      if (key.type !== 'scvBytes' || val.type !== 'scvAddress') return null;
      const pool = Address.fromScAddress(val.address).toString();
      const receiveStroops = await estimate(pool, from, amountStroops);
      return { pool, poolIndex: bytesToHex(key.bytes.toBytes()), receiveStroops };
    })
  );
  const best = offers.reduce(
    (top, offer) => (offer && offer.receiveStroops > (top?.receiveStroops ?? 0n) ? offer : top),
    null
  );
  const back = best && (await estimate(best.pool, to, best.receiveStroops));
  if (!best || !back) return null;
  return {
    fromAsset,
    toAsset: COUNTERPART[fromAsset],
    poolIndex: best.poolIndex,
    receiveStroops: best.receiveStroops,
    costStroops: back < amountStroops ? (amountStroops - back + 1n) / 2n : 0n,
  };
}

export function stellarExchangeCall(exchange: StellarExchange): xdr.InvokeContractArgs {
  const { network, owner, fromAsset, poolIndex, amountStroops, minimumStroops } = exchange;
  if (!StrKey.isValidContract(owner) || !/^[a-f0-9]{64}$/.test(poolIndex))
    throw new Error('Invalid exchange account or pool.');
  if (amountStroops <= 0n || minimumStroops <= 0n)
    throw new Error('An exchange needs an amount and a minimum above zero.');
  const { from, to, tokens } = pair(network, fromAsset);
  const index = Uint8Array.from(poolIndex.match(/../g) ?? [], (byte) => parseInt(byte, 16));
  const hop = [tokens, xdr.ScVal.scvBytes(index), new Address(to).toScVal()];
  return new xdr.InvokeContractArgs({
    contractAddress: new Address(STELLAR_EXCHANGE_ROUTERS[network]).toScAddress(),
    functionName: 'swap_chained',
    args: [
      new Address(owner).toScVal(),
      xdr.ScVal.scvVec([xdr.ScVal.scvVec(hop)]),
      new Address(from).toScVal(),
      u128(amountStroops),
      u128(minimumStroops),
    ],
  });
}

/** The exchange a call makes, or null when any part of it is not one this wallet would build. */
export function parseStellarExchangeCall(
  network: StellarNetwork,
  call: xdr.InvokeContractArgs
): StellarExchange | null {
  try {
    const [owner, chain, token, amountStroops, minimumStroops]: unknown[] = call.args.map((arg) =>
      scValToNative(arg)
    );
    const index = Array.isArray(chain) && Array.isArray(chain[0]) ? chain[0][1] : null;
    const fromAsset = (['USDC', 'EURC'] as const).find(
      (asset) => ALLOWED_SAC_ASSETS[network][asset].contractId === token
    );
    if (
      typeof owner !== 'string' ||
      !(index instanceof Uint8Array) ||
      !fromAsset ||
      typeof amountStroops !== 'bigint' ||
      typeof minimumStroops !== 'bigint'
    )
      return null;
    const poolIndex = bytesToHex(index);
    const exchange = { network, owner, fromAsset, poolIndex, amountStroops, minimumStroops };
    return stellarExchangeCall(exchange).toXdr('base64') === call.toXdr('base64') ? exchange : null;
  } catch {
    return null;
  }
}

/**
 * The customer signs the swap and the one transfer it makes to the router.
 * https://docs.aqua.network/developers/reference/contract-authorization.md
 */
export function buildStellarExchangeAuthEntry(
  exchange: StellarExchange,
  signature: { readonly nonce: bigint | string; readonly signatureExpirationLedger: number }
): xdr.SorobanAuthorizationEntry {
  const transfer = buildUsdcSacTransferHostFunction({
    tokenContract: pair(exchange.network, exchange.fromAsset).from,
    fromAddress: exchange.owner,
    toAddress: STELLAR_EXCHANGE_ROUTERS[exchange.network],
    amountStroops: exchange.amountStroops,
  });
  if (transfer.type !== 'hostFunctionTypeInvokeContract') throw new Error('Expected a transfer.');
  return buildUnsignedContractInvokeAuthEntry({
    ...signature,
    smartAccountAddress: exchange.owner,
    invokeContractArgs: stellarExchangeCall(exchange),
    subInvocations: [
      new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          transfer.invokeContract
        ),
        subInvocations: [],
      }),
    ],
  });
}
