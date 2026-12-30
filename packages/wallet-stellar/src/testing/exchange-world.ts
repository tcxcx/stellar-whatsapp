import {
  Account,
  Address,
  nativeToScVal,
  Networks,
  Operation,
  scValToNative,
  SorobanDataBuilder,
  StrKey,
  type Transaction,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import { ALLOWED_SAC_ASSETS, STELLAR_EXCHANGE_ROUTERS } from '../constants';
import type { ChannelsClientLike, SorobanRpcRelayerProxyConfig } from '../relayer-proxy';
import { bytesToHex } from '../submission';
import { archivalSettings } from './archival-settings';

type Asset = 'USDC' | 'EURC';
type Money = Record<Asset, bigint>;
interface Movement {
  readonly token: string;
  readonly from: string;
  readonly to: string;
  readonly amount: bigint;
}

const sponsor = StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(7));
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

const instance = {
  contract: new Address(router).toScAddress(),
  key: xdr.ScVal.scvLedgerKeyContractInstance(),
  durability: xdr.ContractDataDurability.persistent,
};
const routerKey = xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData(instance)).toXdr(
  'base64'
);
const stored = ({ contract, key, durability }: xdr.LedgerKeyContractData, val: xdr.ScVal) =>
  xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({ ext: xdr.ExtensionPoint.v0(), contract, key, durability, val })
  ).toXdr('base64');
const routerEntry = stored(
  new xdr.LedgerKeyContractData(instance),
  xdr.ScVal.scvContractInstance(
    new xdr.ScContractInstance({
      executable: xdr.ContractExecutable.contractExecutableWasm(new Uint8Array(32).fill(9)),
      storage: null,
    })
  )
);
const nonces = (entries: readonly xdr.SorobanAuthorizationEntry[]) =>
  entries.flatMap(({ credentials }) =>
    credentials.type === 'sorobanCredentialsAddress' ? [credentials.address.nonce.toString()] : []
  );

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
    /** While false the relay only says that it sent a call, and no receipt can be read. */
    confirms: true,
    /** While true the relay sends a call and its answer never arrives. */
    losesAnswers: false,
    /** While true the relay says that it sent a call, and no ledger ever takes it in. */
    drops: false,
    ledger: 6_000_000,
    resourceFee: '900000',
    /** Runs after the customer signed and before the network executes. */
    beforeExecution: () => {},
    sent: new Map<string, { ledger: number; movements: Movement[]; envelope: string }>(),
    /** The approvals that were used. The network takes none of them a second time. */
    used: new Set<string>(),
    /** The contract methods that were read, in order. */
    reads: [] as string[],
    /** Every host that was asked for anything. */
    hosts: new Set<string>(),
  };

  function estimate(pool: (typeof pools)[number], sold: Asset, units: bigint) {
    const bought = sold === 'USDC' ? 'EURC' : 'USDC';
    if (units <= 0n) throw new Refused('Error(Contract, #2018)');
    if (!pool.reserves.USDC || !pool.reserves.EURC) throw new Refused('Error(Contract, #2121)');
    const net = (units * (10_000n - pool.feeBps)) / 10_000n;
    return (pool.reserves[bought] * net) / (pool.reserves[sold] + net);
  }

  /** What the account contract checks before it lets a call and its nested transfers run. */
  function assertSigned(
    call: xdr.InvokeContractArgs,
    auth: readonly xdr.SorobanAuthorizationEntry[],
    owner: string,
    nested: readonly Movement[]
  ) {
    const entry = auth[0];
    if (auth.length !== 1 || entry?.credentials.type !== 'sorobanCredentialsAddress')
      throw new Refused('Error(Auth, InvalidAction)');
    const { address: signer, signature } = entry.credentials.address;
    const { rootInvocation: root } = entry;
    if (
      Address.fromScAddress(signer).toString() !== owner ||
      invoked(root).toXdr('base64') !== call.toXdr('base64') ||
      root.subInvocations.map((inner) => invoked(inner).toXdr('base64')).join() !==
        nested.map(transferCall).join()
    )
      throw new Refused('Error(Auth, InvalidAction)');
    // The account contract wants one rule for each authorized call, nested ones included.
    const signed = signature.type === 'scvMap' ? (signature.map ?? []) : [];
    const rules = signed.find(({ key }) => scValToNative(key) === 'context_rule_ids');
    if (vector(rules?.val).length !== 1 + nested.length)
      throw new Refused('Error(Contract, #3014)');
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
    assertSigned(call, auth, user, [paid]);

    const held = holdings.get(user);
    if (!held || held[sold.asset as Asset] < units) throw new Refused('Error(Contract, #2019)');
    const received = estimate(pool, sold.asset as Asset, units);
    if (received < amount(minimumArg)) throw new Refused('Error(Contract, #2006)');
    return {
      movements: [
        paid,
        { ...paid, from: router, to: pool.address },
        { token: bought.contractId, from: pool.address, to: router, amount: received },
        { token: bought.contractId, from: router, to: user, amount: received },
      ],
      settle() {
        pool.reserves[sold.asset as Asset] += units;
        pool.reserves[bought.asset as Asset] -= received;
      },
    };
  }

  function pay(call: xdr.InvokeContractArgs, auth: readonly xdr.SorobanAuthorizationEntry[]) {
    const [from, to, units] = call.args;
    const token = Address.fromScAddress(call.contractAddress).toString();
    const paid = { token, from: address(from), to: address(to), amount: amount(units) };
    assertSigned(call, auth, paid.from, []);
    const { asset } = assets.find(({ contractId }) => contractId === token)!;
    if ((holdings.get(paid.from)?.[asset as Asset] ?? 0n) < paid.amount)
      throw new Refused('Error(Contract, #10)');
    return { movements: [paid], settle() {} };
  }

  function read(call: xdr.InvokeContractArgs): xdr.ScVal {
    const contract = Address.fromScAddress(call.contractAddress).toString();
    const method = call.functionName.toString();
    world.reads.push(method);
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
    if (token && method === 'transfer') return xdr.ScVal.scvVoid();
    throw new Refused('Error(Contract, #1)');
  }

  function simulate(transaction: string, enforce: boolean) {
    const envelope = xdr.TransactionEnvelope.fromXdr(transaction, 'base64');
    if (envelope.type !== 'envelopeTypeTx') throw new Error('Missing transaction.');
    const operation = envelope.v1.tx.operations[0]!.body;
    if (operation.type !== 'invokeHostFunction') throw new Error('Missing invocation.');
    const { hostFunction, auth } = operation.invokeHostFunctionOp;
    if (hostFunction.type !== 'hostFunctionTypeInvokeContract') return xdr.ScVal.scvVoid();
    const call = hostFunction.invokeContract;
    const exchange = call.functionName.toString() === 'swap_chained';
    if (exchange && enforce) swap(call, auth);
    return exchange ? xdr.ScVal.scvVoid() : read(call);
  }

  function ledgerEntry(key: string) {
    if (key === routerKey) return [{ key, xdr: routerEntry }];
    const named = xdr.LedgerKey.fromXdr(key, 'base64');
    if (named.type === 'configSetting') return [{ key, xdr: archivalSettings() }];
    return named.type === 'contractData' &&
      named.contractData.key.type === 'scvLedgerKeyNonce' &&
      world.used.has(named.contractData.key.nonceKey.nonce.toString())
      ? [{ key, xdr: stored(named.contractData, xdr.ScVal.scvVoid()) }]
      : [];
  }

  const fetchImpl = Object.assign(
    async (url: RequestInfo | URL, init?: RequestInit) => {
      world.hosts.add(new URL(url instanceof Request ? url.url : url).host);
      if (world.offline) return new Response('Unavailable', { status: 503 });
      const [, listed] = /\/transactions\/([a-f0-9]{64})$/.exec(String(url)) ?? [];
      if (listed) {
        const found = world.sent.get(listed);
        if (!found) return new Response('Not found', { status: 404 });
        const { ledger, envelope: envelope_xdr } = found;
        return Response.json({ hash: listed, ledger, envelope_xdr, successful: true });
      }
      const { id, method, params } = JSON.parse(String(init?.body));
      const reply = (result: object) => Response.json({ jsonrpc: '2.0', id, result });
      if (method === 'getLatestLedger') return reply({ sequence: world.ledger });
      if (method === 'getLedgerEntries')
        return reply({ latestLedger: world.ledger, entries: params.keys.flatMap(ledgerEntry) });
      if (method === 'getTransaction') {
        const found = world.confirms && world.sent.get(params.hash);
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
          envelopeXdr: found.envelope,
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

  /** Takes one signed envelope into a ledger. */
  function include(transaction: Transaction) {
    const [operation] = transaction.operations;
    if (operation?.type !== 'invokeHostFunction') throw new Error('Missing invocation.');
    const { func, auth = [] } = operation;
    const approvals = nonces(auth);
    if (approvals.some((nonce) => world.used.has(nonce)))
      throw new Error('Error(Auth, ExistingValue)');
    let movements: Movement[] = [];
    if (func.type === 'hostFunctionTypeInvokeContract') {
      const call = func.invokeContract;
      const run = call.functionName.toString() === 'swap_chained' ? swap : pay;
      const outcome = run(call, auth);
      outcome.settle();
      movements = outcome.movements;
    }
    for (const { token, from, to, amount: units } of movements) {
      const { asset } = assets.find(({ contractId }) => contractId === token)!;
      const payer = holdings.get(from);
      const payee = holdings.get(to);
      if (payer) payer[asset as Asset] -= units;
      if (payee) payee[asset as Asset] += units;
    }
    for (const nonce of approvals) world.used.add(nonce);
    world.ledger += 1;
    const hash = bytesToHex(transaction.hash());
    world.sent.set(hash, { ledger: world.ledger, movements, envelope: transaction.toXDR() });
  }

  /** What OpenZeppelin Channels does with a signed call, down to the shape of its answer. */
  const channels: ChannelsClientLike = {
    async submitSorobanTransaction({ func, auth }) {
      world.beforeExecution();
      const transaction = new TransactionBuilder(new Account(sponsor, '0'), {
        networkPassphrase: Networks.TESTNET,
        fee: '100',
      })
        .addOperation(
          Operation.invokeHostFunction({
            func: xdr.HostFunction.fromXdr(func, 'base64'),
            auth: auth.map((entry) => xdr.SorobanAuthorizationEntry.fromXdr(entry, 'base64')),
          })
        )
        .setTimeout(0)
        .build();
      const answer = {
        hash: bytesToHex(transaction.hash()),
        latestLedger: world.ledger,
        transactionId: 'exchange',
      };
      if (world.drops) return { ...answer, status: 'pending' };
      include(transaction);
      if (world.losesAnswers) throw new DOMException('Lost answer', 'TimeoutError');
      return { ...answer, status: world.confirms ? 'CONFIRMED' : 'pending' };
    },
  };

  /** The node that Pasillo sends through when it pays the network with a key of its own. */
  const rpcServer: NonNullable<SorobanRpcRelayerProxyConfig['rpcServer']> = {
    getAccount: async (id) => new Account(id, '0'),
    async simulateTransaction(transaction) {
      const common = { id: '1', _parsed: true, latestLedger: world.ledger, events: [] };
      try {
        const retval = simulate(transaction.toXDR(), true);
        return {
          ...common,
          minResourceFee: world.resourceFee,
          transactionData: new SorobanDataBuilder().setResourceFee(world.resourceFee),
          result: { auth: [], retval },
        };
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        return { ...common, error: 'HostError: ' + error.message };
      }
    },
    async sendTransaction(transaction) {
      world.beforeExecution();
      include(transaction as Transaction);
      return {
        status: 'PENDING',
        hash: bytesToHex(transaction.hash()),
        latestLedger: world.ledger,
        latestLedgerCloseTime: 0,
      };
    },
  };

  /** The transfers of an account in one transaction, as the network's own events describe them. */
  function pushed(txHash: string, account: string) {
    const { ledger, movements } = world.sent.get(txHash)!;
    return movements.flatMap(({ token, from, to, amount: units }, logIndex) =>
      from === account || to === account
        ? {
            network: 'stellar-testnet',
            asset: assets.find(({ contractId }) => contractId === token)!.asset,
            senderAddress: from,
            recipientAddress: to,
            amountMinor: units.toString(),
            txHash,
            logIndex,
            ledger,
          }
        : []
    );
  }

  return Object.assign(world, { fetchImpl, channels, rpcServer, pushed });
}
