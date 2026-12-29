import { Address, hash, nativeToScVal, scValToNative, StrKey, xdr } from '@stellar/stellar-sdk';
import { ALLOWED_SAC_ASSETS, STELLAR_EXCHANGE_ROUTERS } from '../constants';
import type { ChannelsClientLike } from '../relayer-proxy';
import { bytesToHex } from '../submission';

type Asset = 'USDC' | 'EURC';
type Money = Record<Asset, bigint>;
interface Movement {
  readonly token: string;
  readonly from: string;
  readonly to: string;
  readonly amount: bigint;
}

const router = STELLAR_EXCHANGE_ROUTERS['stellar-testnet'];
const tokens = ALLOWED_SAC_ASSETS['stellar-testnet'];
const assets = [tokens.USDC, tokens.EURC].sort((a, b) =>
  Buffer.compare(StrKey.decodeContract(a.contractId), StrKey.decodeContract(b.contractId))
);

class Refused extends Error {}
const address = (value: xdr.ScVal | undefined) =>
  value?.type === 'scvAddress' ? Address.fromScAddress(value.address).toString() : '';
const amount = (value: xdr.ScVal | undefined): bigint => (value ? scValToNative(value) : 0n);
const vector = (value: xdr.ScVal | undefined) =>
  value?.type === 'scvVec' ? (value.vec ?? []) : [];

function invoked(call: xdr.SorobanAuthorizedInvocation) {
  if (call.function.type !== 'sorobanAuthorizedFunctionTypeContractFn') throw new Refused('Auth');
  return call.function.contractFn;
}

function transferCall({ token, from, to, amount: moved }: Movement) {
  return new xdr.InvokeContractArgs({
    contractAddress: new Address(token).toScAddress(),
    functionName: 'transfer',
    args: [
      new Address(from).toScVal(),
      new Address(to).toScVal(),
      nativeToScVal(moved, { type: 'i128' }),
    ],
  }).toXdr('base64');
}

function transferEvent({ token, from, to, amount: moved }: Movement) {
  const contract = new Address(token).toScAddress();
  if (contract.type !== 'scAddressTypeContract') throw new Error('Expected a contract.');
  return new xdr.ContractEvent({
    ext: xdr.ExtensionPoint.v0(),
    contractId: contract.contractId,
    type: xdr.ContractEventType.contract,
    body: xdr.ContractEventBody.v0(
      new xdr.ContractEventV0({
        topics: [
          xdr.ScVal.scvSymbol('transfer'),
          new Address(from).toScVal(),
          new Address(to).toScVal(),
        ],
        data: nativeToScVal(moved, { type: 'i128' }),
      })
    ),
  });
}

/** The Stellar test network with nothing on it but two currencies and the pools that trade them. */
export function exchangeWorld(
  options: {
    readonly pools?: readonly { usd: bigint; eur: bigint; feeBps?: bigint }[];
    readonly holdings?: Readonly<Record<string, Partial<Money>>>;
  } = {}
) {
  const pools = (
    options.pools ?? [{ usd: 10_000_000_000_000n, eur: 8_500_000_000_000n, feeBps: 10n }]
  ).map(({ usd, eur, feeBps = 30n }, position) => ({
    index: bytesToHex(new Uint8Array(32).fill(position + 1)),
    address: StrKey.encodeContract(new Uint8Array(32).fill(position + 101)),
    reserves: { USDC: usd, EURC: eur },
    feeBps,
  }));
  const holdings = new Map<string, Money>();
  for (const [owner, held] of Object.entries(options.holdings ?? {}))
    holdings.set(owner, { USDC: 0n, EURC: 0n, ...held });
  const world = {
    pools,
    holdings,
    offline: false,
    ledger: 6_000_000,
    resourceFee: '900000',
    /** Runs after the customer signed and before the network executes. */
    beforeExecution: () => {},
    sent: new Map<string, { ledger: number; movements: Movement[] }>(),
  };

  function estimate(pool: (typeof pools)[number], sold: Asset, units: bigint) {
    const bought = sold === 'USDC' ? 'EURC' : 'USDC';
    if (units <= 0n) throw new Refused('Error(Contract, #2018)');
    if (!pool.reserves.USDC || !pool.reserves.EURC) throw new Refused('Error(Contract, #2121)');
    const net = (units * (10_000n - pool.feeBps)) / 10_000n;
    return (pool.reserves[bought] * net) / (pool.reserves[sold] + net);
  }

  function swap(call: xdr.InvokeContractArgs, auth: readonly xdr.SorobanAuthorizationEntry[]) {
    const [userArg, chainArg, tokenArg, soldArg, minimumArg] = call.args;
    const user = address(userArg);
    const hops = vector(chainArg).map(vector);
    const [path, index, wanted] = hops[0] ?? [];
    const sold = assets.find((token) => token.contractId === address(tokenArg));
    const bought = assets.find((token) => token.contractId === address(wanted));
    const pool = pools.find(
      (candidate) =>
        index?.type === 'scvBytes' && bytesToHex(index.bytes.toBytes()) === candidate.index
    );
    if (hops.length !== 1 || !sold || !bought || sold === bought || !pool)
      throw new Refused('Error(Contract, #301)');
    if (vector(path).map(address).join() !== assets.map((token) => token.contractId).join())
      throw new Refused('Error(Contract, #2002)');
    const units = amount(soldArg);
    const paid = { token: sold.contractId, from: user, to: router, amount: units };

    const entry = auth[0];
    if (auth.length !== 1 || entry?.credentials.type !== 'sorobanCredentialsAddress')
      throw new Refused('Error(Auth, InvalidAction)');
    const { address: signer, signature } = entry.credentials.address;
    const { rootInvocation: root } = entry;
    if (
      Address.fromScAddress(signer).toString() !== user ||
      invoked(root).toXdr('base64') !== call.toXdr('base64') ||
      root.subInvocations.map((nested) => invoked(nested).toXdr('base64')).join() !==
        transferCall(paid)
    )
      throw new Refused('Error(Auth, InvalidAction)');
    // The account contract wants one rule for each authorized call, nested ones included.
    const signed = signature.type === 'scvMap' ? (signature.map ?? []) : [];
    const rules = signed.find(({ key }) => scValToNative(key) === 'context_rule_ids');
    if (vector(rules?.val).length !== 1 + root.subInvocations.length)
      throw new Refused('Error(Contract, #3014)');

    const held = holdings.get(user);
    if (!held || held[sold.asset as Asset] < units) throw new Refused('Error(Contract, #2019)');
    const received = estimate(pool, sold.asset as Asset, units);
    if (received < amount(minimumArg)) throw new Refused('Error(Contract, #2006)');
    const movements: Movement[] = [
      paid,
      { ...paid, from: router, to: pool.address },
      { token: bought.contractId, from: pool.address, to: router, amount: received },
      { token: bought.contractId, from: router, to: user, amount: received },
    ];
    return { pool, held, sold: sold.asset as Asset, bought: bought.asset as Asset, movements };
  }

  function read(call: xdr.InvokeContractArgs): xdr.ScVal {
    const contract = Address.fromScAddress(call.contractAddress).toString();
    const method = call.functionName.toString();
    const pool = pools.find((candidate) => candidate.address === contract);
    if (contract === router && method === 'get_pools') {
      const asked = vector(call.args[0]).map(address).join();
      if (asked !== assets.map((token) => token.contractId).join())
        throw new Refused('Error(Contract, #2002)');
      return xdr.ScVal.scvMap(
        pools.map(
          (listed) =>
            new xdr.ScMapEntry({
              key: xdr.ScVal.scvBytes(
                new Uint8Array(32).fill(parseInt(listed.index.slice(0, 2), 16))
              ),
              val: new Address(listed.address).toScVal(),
            })
        )
      );
    }
    if (pool && method === 'estimate_swap') {
      const sold = assets[Number(amount(call.args[0]))]!.asset as Asset;
      return nativeToScVal(estimate(pool, sold, amount(call.args[2])), { type: 'u128' });
    }
    const token = assets.find((candidate) => candidate.contractId === contract);
    if (token && method === 'balance') {
      const held = holdings.get(address(call.args[0]))?.[token.asset as Asset] ?? 0n;
      return nativeToScVal(held, { type: 'i128' });
    }
    throw new Refused('Error(Contract, #1)');
  }

  function simulate(transaction: string, enforce: boolean) {
    const envelope = xdr.TransactionEnvelope.fromXdr(transaction, 'base64');
    if (envelope.type !== 'envelopeTypeTx') throw new Error('Missing transaction.');
    const operation = envelope.v1.tx.operations[0]!.body;
    if (operation.type !== 'invokeHostFunction') throw new Error('Missing invocation.');
    const { hostFunction, auth } = operation.invokeHostFunctionOp;
    if (hostFunction.type !== 'hostFunctionTypeInvokeContract')
      throw new Error('Missing contract.');
    const call = hostFunction.invokeContract;
    const exchange = call.functionName.toString() === 'swap_chained';
    if (exchange && enforce) swap(call, auth);
    return exchange ? xdr.ScVal.scvVoid() : read(call);
  }

  const fetchImpl = Object.assign(
    async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (world.offline) return new Response('Unavailable', { status: 503 });
      const { id, method, params } = JSON.parse(String(init?.body));
      const reply = (result: object) => Response.json({ jsonrpc: '2.0', id, result });
      if (method === 'getLatestLedger') return reply({ sequence: world.ledger });
      if (method === 'getTransaction') {
        const found = world.sent.get(params.hash);
        if (!found) return reply({ status: 'NOT_FOUND', txHash: params.hash });
        const ext = xdr.ExtensionPoint.v0();
        const events = found.movements.map(transferEvent);
        const meta = new xdr.TransactionMetaV4({
          ext,
          txChangesBefore: [],
          txChangesAfter: [],
          operations: [new xdr.OperationMetaV2({ ext, changes: [], events })],
          sorobanMeta: null,
          events: [],
          diagnosticEvents: [],
        });
        return reply({
          status: 'SUCCESS',
          txHash: params.hash,
          ledger: found.ledger,
          resultMetaXdr: xdr.TransactionMeta.v4(meta).toXdr('base64'),
        });
      }
      if (method !== 'simulateTransaction') throw new Error('Unexpected RPC method ' + method);
      try {
        const value = simulate(params.transaction, params.authMode === 'enforce');
        return reply({
          latestLedger: world.ledger,
          minResourceFee: world.resourceFee,
          results: [{ xdr: value.toXdr('base64') }],
        });
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        return reply({ latestLedger: world.ledger, error: 'HostError: ' + error.message });
      }
    },
    { preconnect: () => {} }
  );

  /** What OpenZeppelin Channels does with a signed call, down to the shape of its answer. */
  const channels: ChannelsClientLike = {
    async submitSorobanTransaction({ func, auth }) {
      world.beforeExecution();
      const txHash = bytesToHex(hash(JSON.stringify([func, auth])));
      if (world.sent.has(txHash)) throw new Error('Error(Auth, ExistingValue)');
      const hostFunction = xdr.HostFunction.fromXdr(func, 'base64');
      if (hostFunction.type !== 'hostFunctionTypeInvokeContract') throw new Refused('Auth');
      const { pool, held, sold, bought, movements } = swap(
        hostFunction.invokeContract,
        auth.map((entry) => xdr.SorobanAuthorizationEntry.fromXdr(entry, 'base64'))
      );
      const paid = movements[0]!.amount;
      const received = movements[3]!.amount;
      held[sold] -= paid;
      held[bought] += received;
      pool.reserves[sold] += paid;
      pool.reserves[bought] -= received;
      world.ledger += 1;
      world.sent.set(txHash, { ledger: world.ledger, movements });
      return {
        hash: txHash,
        latestLedger: world.ledger,
        status: 'CONFIRMED',
        transactionId: 'exchange',
      };
    },
  };

  return Object.assign(world, { fetchImpl, channels });
}
