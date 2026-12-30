import {
  Account,
  Address,
  FeeBumpTransaction,
  Keypair,
  Networks,
  Operation,
  type rpc,
  SorobanDataBuilder,
  type Transaction,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import {
  buildUsdcSacTransferHostFunction,
  STELLAR_PINNED_CONTRACTS,
} from '@stellar-whatsapp/wallet-stellar';

const LEDGER_MS = 5_000;
const FIRST_LEDGER = 6_500_000;
const hashOf = (tx: Transaction | FeeBumpTransaction) => Buffer.from(tx.hash()).toString('hex');

/** The events that token contracts leave behind when a transaction moves money. */
function transferEvents({ operations }: Transaction) {
  return operations.map((operation) => {
    if (
      operation.type !== 'invokeHostFunction' ||
      operation.func.type !== 'hostFunctionTypeInvokeContract'
    )
      return [];
    const { contractAddress, functionName, args } = operation.func.invokeContract;
    const [from, to, amount] = args;
    if (String(functionName) !== 'transfer' || contractAddress.type !== 'scAddressTypeContract')
      return [];
    const event = new xdr.ContractEvent({
      ext: xdr.ExtensionPoint.v0(),
      contractId: contractAddress.contractId,
      type: xdr.ContractEventType.contract,
      body: xdr.ContractEventBody.v0(
        new xdr.ContractEventV0({
          topics: [xdr.ScVal.scvSymbol('transfer'), from!, to!],
          data: amount!,
        })
      ),
    });
    return [event.toXdr('base64')];
  });
}

function invocation(func: xdr.HostFunction, auth: xdr.SorobanAuthorizationEntry[]) {
  return new TransactionBuilder(new Account(Keypair.random().publicKey(), '3'), {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.invokeHostFunction({ func, auth }))
    .setTimeout(60)
    .build();
}

/** A Stellar node and an optional relayer that include a transaction only when a test says so. */
export function stellarNode({ minTemporaryTtl = 720 } = {}) {
  const startedAt = Date.now();
  const sent: Transaction[] = [];
  const included = new Map<
    string,
    {
      status: 'SUCCESS' | 'FAILED';
      ledger: number;
      createdAt: string;
      envelopeXdr: string;
      events: { contractEventsXdr: string[][] };
    }
  >();
  const jobs = new Map<string, { hash: string | null; status: string; tx: Transaction }>();
  const usedNonces = new Map<string, number>();
  const accounts = new Set<string>();
  const latestLedger = () => FIRST_LEDGER + Math.floor((Date.now() - startedAt) / LEDGER_MS);
  const closedAt = () =>
    Math.floor(startedAt / 1000) + ((latestLedger() - FIRST_LEDGER) * LEDGER_MS) / 1000;
  const node = {
    sent,
    jobs,
    /** The smart accounts that exist on the ledger. */
    accounts,
    latestLedger,
    offline: false,
    /** Why the relay turns a payment down before it sends anything. */
    refusal: undefined as string | undefined,
    /** Holds every simulation back until it settles, like a node that answers slowly. */
    slow: undefined as Promise<void> | undefined,
    oldestLedgerCloseTime: Math.floor(startedAt / 1000) - 604_800,
    transfer(from: string, to: string, amount: bigint) {
      return invocation(
        buildUsdcSacTransferHostFunction({
          tokenContract: STELLAR_PINNED_CONTRACTS.testnet.usdcSac,
          fromAddress: from,
          toAddress: to,
          amountStroops: String(amount),
        }),
        []
      );
    },
    /** Using a signed approval leaves its nonce on the ledger, which forgets it after a while. */
    useApproval(nonce: bigint) {
      usedNonces.set(nonce.toString(), latestLedger());
    },
    include(tx: Transaction | FeeBumpTransaction, status: 'SUCCESS' | 'FAILED' = 'SUCCESS') {
      const inner = tx instanceof FeeBumpTransaction ? tx.innerTransaction : tx;
      const entry = {
        status,
        ledger: latestLedger(),
        createdAt: String(closedAt()),
        envelopeXdr: tx.toXdr(),
        events: { contractEventsXdr: status === 'SUCCESS' ? transferEvents(inner) : [] },
      };
      included.set(hashOf(tx), entry);
      included.set(hashOf(inner), entry);
      return hashOf(tx);
    },
    rpcServer: {
      async getAccount(address: string) {
        return new Account(address, '7');
      },
      async simulateTransaction(): Promise<rpc.Api.SimulateTransactionSuccessResponse> {
        await node.slow;
        return {
          id: '1',
          _parsed: true,
          latestLedger: latestLedger(),
          minResourceFee: '100000',
          events: [],
          transactionData: new SorobanDataBuilder().setResourceFee('100000'),
          result: { auth: [], retval: xdr.ScVal.scvVoid() },
        };
      },
      async sendTransaction(tx: Transaction | FeeBumpTransaction) {
        sent.push(tx as Transaction);
        return {
          status: 'PENDING' as const,
          hash: hashOf(tx),
          latestLedger: latestLedger(),
          latestLedgerCloseTime: closedAt(),
        };
      },
    },
    fetchImpl: (async (url: RequestInfo | URL, init?: RequestInit) => {
      if (node.offline) throw new TypeError('Network connection lost');
      const { hostname, pathname } = new URL(String(url));
      if (hostname === 'horizon.example') return horizon(pathname, init);
      const body = JSON.parse(String(init?.body));
      if (hostname === 'relay.example') return Response.json(relay(body.params));
      return Response.json({ jsonrpc: '2.0', id: body.id, result: answer(body) });
    }) as typeof fetch,
  };

  function horizon(path: string, init?: RequestInit) {
    const [, kind, id] = path.split('/');
    if (init?.method === 'POST') {
      const encoded = new URLSearchParams(String(init.body)).get('tx') ?? '';
      sent.push(TransactionBuilder.fromXdr(encoded, Networks.TESTNET) as Transaction);
      throw new TypeError('Network connection lost');
    }
    if (kind === 'accounts') return Response.json({ account_id: id, sequence: '3' });
    const found = included.get(id ?? '');
    if (!found) return new Response(null, { status: 404 });
    return Response.json({
      hash: id,
      successful: found.status === 'SUCCESS',
      ledger: found.ledger,
      envelope_xdr: found.envelopeXdr,
    });
  }

  function relay(params: {
    func: string;
    auth: string[];
    getTransaction?: { transactionId: string };
  }) {
    if (params.getTransaction) {
      const { transactionId } = params.getTransaction;
      const job = jobs.get(transactionId);
      if (!job) return { success: false, error: 'Transaction not found' };
      return { success: true, data: { transactionId, status: job.status, hash: job.hash } };
    }
    if (node.refusal) return { success: false, error: 'refused', data: { code: node.refusal } };
    const tx = invocation(
      xdr.HostFunction.fromXdr(params.func, 'base64'),
      params.auth.map((entry) => xdr.SorobanAuthorizationEntry.fromXdr(entry, 'base64'))
    );
    sent.push(tx);
    const transactionId = 'job-' + (jobs.size + 1);
    jobs.set(transactionId, { hash: null, status: 'pending', tx });
    return { success: true, data: { transactionId, status: 'pending', hash: null } };
  }

  function answer({ method, params = {} }: { method: string; params?: Record<string, unknown> }) {
    if (method === 'getLatestLedger') return { sequence: latestLedger() };
    if (method === 'simulateTransaction')
      return {
        latestLedger: latestLedger(),
        minResourceFee: '100000',
        transactionData: new SorobanDataBuilder().setResourceFee('100000').build().toXdr('base64'),
        results: [{ xdr: xdr.ScVal.scvVoid().toXdr('base64'), auth: [] }],
      };
    if (method === 'getTransaction') {
      const found = included.get(String(params['hash']));
      return {
        latestLedger: latestLedger(),
        latestLedgerCloseTime: String(closedAt()),
        oldestLedger: 1,
        oldestLedgerCloseTime: String(node.oldestLedgerCloseTime),
        ...(found ? { ...found, feeBump: false } : { status: 'NOT_FOUND' }),
      };
    }
    if (method === 'getLedgerEntries')
      return {
        latestLedger: latestLedger(),
        entries: (params['keys'] as string[]).flatMap((key) => ledgerEntry(key)),
      };
    throw new Error('Unexpected RPC method ' + method);
  }

  function ledgerEntry(encoded: string) {
    const key = xdr.LedgerKey.fromXdr(encoded, 'base64');
    if (key.type === 'configSetting') {
      const settings = new xdr.StateArchivalSettings({
        maxEntryTtl: 3_110_400,
        minTemporaryTtl,
        minPersistentTtl: 120_960,
        persistentRentRateDenominator: xdr.Int64.fromString('1'),
        tempRentRateDenominator: xdr.Int64.fromString('1'),
        maxEntriesToArchive: 1,
        liveSorobanStateSizeWindowSampleSize: 1,
        liveSorobanStateSizeWindowSamplePeriod: 1,
        evictionScanSize: 1,
        startingEvictionScanLevel: 1,
      });
      const data = xdr.LedgerEntryData.configSetting(
        xdr.ConfigSettingEntry.configSettingStateArchival(settings)
      );
      return [{ key: encoded, xdr: data.toXdr('base64') }];
    }
    if (key.type !== 'contractData') return [];
    const { contract, durability, key: name } = key.contractData;
    const entry = (val: xdr.ScVal) => {
      const ext = xdr.ExtensionPoint.v0();
      const data = xdr.LedgerEntryData.contractData(
        new xdr.ContractDataEntry({ ext, contract, key: name, durability, val })
      );
      return [{ key: encoded, xdr: data.toXdr('base64') }];
    };
    if (name.type === 'scvLedgerKeyNonce') {
      const usedAt = usedNonces.get(name.nonceKey.nonce.toString());
      const visible = usedAt !== undefined && latestLedger() < usedAt + minTemporaryTtl;
      return visible ? entry(xdr.ScVal.scvVoid()) : [];
    }
    if (
      name.type === 'scvLedgerKeyContractInstance' &&
      accounts.has(Address.fromScAddress(contract).toString())
    ) {
      const code = Buffer.from(STELLAR_PINNED_CONTRACTS.accountWasmHashV080, 'hex');
      const executable = xdr.ContractExecutable.contractExecutableWasm(new xdr.Hash(code));
      return entry(
        xdr.ScVal.scvContractInstance(new xdr.ScContractInstance({ executable, storage: null }))
      );
    }
    return [];
  }

  return node;
}
