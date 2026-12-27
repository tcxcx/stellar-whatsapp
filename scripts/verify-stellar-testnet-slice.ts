import assert from 'node:assert/strict';
import {
  Address,
  Asset,
  Contract,
  hash,
  Networks,
  rpc,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import { createSqliteHarnessStore } from '@stellar-whatsapp/db/sqlite';
import {
  decodeSorobanSacTransferEvent,
  type RawSorobanContractEvent,
  STELLAR_PINNED_CONTRACTS,
  STELLAR_YIELD_VAULTS,
  unpackSorobanContractEvents,
} from '@stellar-whatsapp/wallet-stellar';
import { createApiApp } from '../apps/api/src/app';
import { minorToDisplayCents } from '../apps/api/src/deposits';
import { issueMcpGrant } from '../apps/api/src/mcp/grants';

const network = 'stellar-testnet';
const net = STELLAR_PINNED_CONTRACTS.testnet;

const nonPayments = new Set<string>([
  net.tokenMessengerMinter,
  net.messageTransmitter,
  net.cctpForwarder,
  ...STELLAR_YIELD_VAULTS[network].map((v) => v.contractId),
]);

function payment(rawEvent: RawSorobanContractEvent) {
  const fact = decodeSorobanSacTransferEvent({ network, rawEvent });
  if (
    !fact ||
    fact.eventKind !== 'transfer' ||
    fact.asset !== 'USDC' ||
    !fact.senderAddress ||
    !fact.recipientAddress ||
    fact.senderAddress === fact.recipientAddress ||
    nonPayments.has(fact.recipientAddress)
  )
    return;
  const cents = minorToDisplayCents(fact.amountMinor, fact.decimals);
  if (cents && cents < Number.MAX_SAFE_INTEGER) return { fact, sender: fact.senderAddress, cents };
}

function selectTransfer(txHash: string, receipt: Record<string, unknown>) {
  assert(
    receipt.status === 'SUCCESS' && receipt.txHash === txHash,
    'A matching successful transaction is required.'
  );
  assert(
    receipt.network === undefined || receipt.network === network,
    'The receipt belongs to another network.'
  );
  assert(
    typeof receipt.ledger === 'number' &&
      Number.isInteger(receipt.ledger) &&
      receipt.ledger > 0 &&
      receipt.ledger <= 0xffff_ffff,
    'Invalid transaction ledger.'
  );
  assert(
    typeof receipt.ledgerHash === 'string' && /^[a-f0-9]{64}$/.test(receipt.ledgerHash),
    'Invalid ledger hash.'
  );
  for (const event of unpackSorobanContractEvents(receipt)) {
    const decoded = payment(event);
    if (!decoded) continue;
    return {
      ...decoded,
      event: {
        ...event,
        network,
        topic: event.topic.map((value) => value.toXdr('base64')),
        value: event.value.toXdr('base64'),
      },
    };
  }
  assert.fail('No eligible testnet USDC transfer in this receipt.');
}

export async function replayConfirmedTransfer(txHash: string, receipt: Record<string, unknown>) {
  const { event, fact, sender, cents } = selectTransfer(txHash, receipt);
  const { ledger, operationIndex, eventIndex } = event;
  const timestamp = Number(event.createdAt);
  assert(
    Number.isSafeInteger(timestamp) && timestamp > 0 && timestamp <= Date.now() / 1000,
    'Missing transaction time.'
  );
  const store = createSqliteHarnessStore();
  try {
    const customerId = crypto.randomUUID();
    const { id: workspaceId } = await store.createWorkspace({
      name: 'Testnet replay',
      ownerUserId: customerId,
    });
    await store.upsertCustomerWallet({
      customerId,
      workspaceId,
      whatsappUserId: null,
      displayName: null,
      stellarNetwork: network,
      stellarAddress: sender,
      stellarDeployed: true,
      arcNetwork: 'arc-testnet',
      arcAddress: '',
      arcDeployed: false,
      holdings: [],
      passkeyCredentialId: '',
      passkeyPublicKeySpki: '',
      passkeyRpId: '',
      passkeyCounter: 0,
    });
    const env = {
      ENVIRONMENT: 'production',
      STELLAR_NETWORK: network,
      STELLAR_LIVE_RPC: 'false',
      STELLAR_WEBHOOK_SECRET: crypto.randomUUID(),
      GOLDSKY_WEBHOOK_SECRET: crypto.randomUUID(),
      AUTH_SESSION_SECRET: crypto.randomUUID(),
    } as const;
    const grant = await issueMcpGrant(
      store,
      { scope: 'personal', sub: customerId, workspaceId, readOnly: true, toolsets: ['wallet'] },
      env.AUTH_SESSION_SECRET,
      timestamp,
      env
    );
    assert(grant.ok, 'Local read-only grant denied.');
    const auth = { authorization: 'Bearer ' + grant.issued.token };
    const api = createApiApp({
      store,
      liveRpc: false,
      modelConfig: { env: {} },
      now: () => new Date(timestamp * 1000),
      fetchImpl: Object.assign(
        async () => {
          throw Error('Outbound traffic forbidden during local replay.');
        },
        { preconnect() {} }
      ),
    });
    const post = (path: string, payload: unknown, secret: string) =>
      api.request(
        '/v1/webhooks/' + path,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-webhook-secret': secret },
          body: JSON.stringify(payload),
        },
        env
      );
    const entries = () => store.listWalletCashflowByTransaction({ network, txHash });
    const mcp = async (method: string, params: Record<string, unknown>) => {
      const response = await api.request(
        '/mcp',
        {
          method: 'POST',
          headers: { ...auth, 'content-type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: crypto.randomUUID(),
            method,
            params,
          }),
        },
        env
      );
      assert.equal(response.status, 200, 'Local MCP read failed.');
      const body = (await response.json()) as {
        result?: {
          isError?: boolean;
          _meta?: { ui?: { resourceUri: string } };
          content?: { text: string }[];
          contents?: { text: string; mimeType: string }[];
        };
      };
      assert(body.result && !body.result.isError, 'Missing Code Mode result.');
      return body.result;
    };
    const mcpApp = 'ui://pasillo/wallet-insights';
    const snapshot = async (expected: number) => {
      const wallet = await api.request('/v1/wallet/insights', { headers: auth }, env);
      assert.equal(wallet.status, 200, 'Local wallet read failed.');
      const walletJson = (await wallet.json()) as {
        walletLinked: boolean;
        insights: { current7d: { netSpendingUsdCents: number } };
      };
      assert(walletJson.walletLinked, 'Missing wallet in the local projection.');
      const walletSpendingCents = walletJson.insights.current7d.netSpendingUsdCents;
      assert.equal(walletSpendingCents, expected, 'Incorrect wallet spending.');
      const result = await mcp('tools/call', {
        name: 'execute_read',
        arguments: { tool: 'wallet.get_spending_and_savings', argsJson: '{}' },
      });
      assert(result.content?.[0], 'Empty wallet insight result.');
      assert.equal(result['_meta']?.ui?.resourceUri, mcpApp);
      const { weeklySpendingCents: mcpSpendingCents } = JSON.parse(result.content[0].text);
      assert.equal(mcpSpendingCents, expected, 'Incorrect Code Mode spending.');
      return { activeEntries: (await entries()).length, walletSpendingCents, mcpSpendingCents };
    };
    const send = () => post('stellar-events', event, env.STELLAR_WEBHOOK_SECRET);
    assert.equal((await post('stellar-events', event, env.GOLDSKY_WEBHOOK_SECRET)).status, 401);
    assert.equal((await entries()).length, 0);
    assert.equal((await send()).status, 200);
    assert.equal((await entries()).length, 1, 'First delivery did not reach the wallet.');
    assert.equal((await send()).status, 200);
    const [row] = await entries();
    assert(
      row &&
        row.amountMinor === fact.amountMinor &&
        row.direction === 'outflow' &&
        row.blockOrLedger === ledger &&
        row.blockHash === event.ledgerHash &&
        row.occurredAtMs === timestamp * 1000 &&
        row.counterpartyAddress === fact.recipientAddress &&
        row.logIndex === operationIndex * 2 ** 32 + eventIndex,
      'Local event identity changed.'
    );
    const afterDuplicate = await snapshot(cents);
    assert.equal(afterDuplicate.activeEntries, 1);
    const card = (await mcp('resources/read', { uri: mcpApp })).contents?.[0];
    assert(
      card?.mimeType === 'text/html;profile=mcp-app' &&
        card.text.includes('data-block-type="WalletInsightsCard"'),
      'Missing wallet MCP App.'
    );
    const removal = {
      network,
      ledger,
      transaction_hash: txHash,
      ledger_hash: event.ledgerHash,
      log_index: row.logIndex,
      _gs_op: 'd',
    };
    assert.equal((await post('goldsky', removal, env.GOLDSKY_WEBHOOK_SECRET)).status, 200);
    assert.equal((await send()).status, 200);
    const afterRemovalAndLateDelivery = await snapshot(0);
    assert.equal(afterRemovalAndLateDelivery.activeEntries, 0);
    return {
      transfer: {
        txHash,
        ledger,
        ledgerHash: event.ledgerHash,
        operationIndex,
        eventIndex,
        asset: fact.asset,
        amountMinor: fact.amountMinor,
      },
      localReplay: { mcpApp, afterDuplicate, afterRemovalAndLateDelivery },
    };
  } finally {
    store.close();
  }
}

type ReadOnlyRpc = Pick<
  rpc.Server,
  'getNetwork' | 'getLedgerEntries' | 'getLedgers' | 'getEvents' | 'getTransaction'
>;
const instances = {
  webAuthnVerifier: net.webAuthnVerifierWasmHash,
  spendingLimitPolicy: net.spendingLimitPolicyWasmHash,
  usdcSac: new Asset('USDC', net.usdcClassicIssuer),
  eurcSac: new Asset('EURC', net.eurcClassicIssuer),
  xlmSac: Asset.native(),
  tokenMessengerMinter: null,
  cctpForwarder: null,
  messageTransmitter: null,
} as const;

async function readContracts(source: ReadOnlyRpc) {
  const { passphrase } = await source.getNetwork();
  assert(
    passphrase === Networks.TESTNET && passphrase === net.networkPassphrase,
    'Expected Stellar testnet.'
  );
  const wasmKey = xdr.LedgerKey.contractCode(
    new xdr.LedgerKeyContractCode({
      hash: Buffer.from(STELLAR_PINNED_CONTRACTS.accountWasmHashV080, 'hex'),
    })
  );
  const contracts = (Object.keys(instances) as (keyof typeof instances)[]).map((name) => ({
    name,
    expected: instances[name],
    address: net[name],
    key: new Contract(net[name]).getFootprint(),
  }));
  const { entries, latestLedger } = await source.getLedgerEntries(
    wasmKey,
    ...contracts.map((c) => c.key)
  );
  assert(Number.isSafeInteger(latestLedger) && latestLedger > 0, 'Invalid ledger snapshot.');
  const byKey = new Map(entries.map((entry) => [entry.key.toXdr('base64'), entry]));
  const requireEntry = (key: xdr.LedgerKey, name: string) => {
    const entry = byKey.get(key.toXdr('base64'));
    assert(
      entry && entry.liveUntilLedgerSeq && entry.liveUntilLedgerSeq >= latestLedger,
      'Missing or expired ' + name + '.'
    );
    return entry.val;
  };
  const wasm = requireEntry(wasmKey, 'account bytecode');
  assert(wasm.type === 'contractCode', 'Unexpected account bytecode.');
  const accountWasmHash = Buffer.from(hash(wasm.contractCode.code)).toString('hex');
  assert.equal(
    accountWasmHash,
    STELLAR_PINNED_CONTRACTS.accountWasmHashV080,
    'Account bytecode hash differs from the approved version.'
  );
  const contractsAtLedger = contracts.map(({ key, name, address, expected }) => {
    const data = requireEntry(key, name);
    assert(
      data.type === 'contractData' &&
        data.contractData.val.type === 'scvContractInstance' &&
        Address.fromScAddress(data.contractData.contract).toString() === address,
      'Wrong instance for ' + name + '.'
    );
    const executable = data.contractData.val.instance.executable;
    if (expected instanceof Asset) {
      assert(
        executable.type === 'contractExecutableStellarAsset' &&
          address === expected.contractId(passphrase),
        'Incorrect issuer or contract type for ' + name + '.'
      );
      return { name, address, issuerVerified: true };
    }
    assert(executable.type === 'contractExecutableWasm', 'Expected WASM for ' + name + '.');
    const wasmHash = Buffer.from(executable.wasmHash.toBytes()).toString('hex');
    if (expected) assert.equal(wasmHash, expected, 'Pinned WASM differs for ' + name + '.');
    return { name, address, wasmHash, hashPinned: expected !== null };
  });
  return { latestLedger, accountWasmHash, contracts: contractsAtLedger };
}

async function recentTransaction(source: ReadOnlyRpc, ledger: number) {
  const transfer = xdr.ScVal.scvSymbol('transfer').toXdr('base64');
  const { events } = await source.getEvents({
    startLedger: Math.max(1, ledger - 1000),
    endLedger: ledger,
    filters: [
      { type: 'contract', contractIds: [net.usdcSac], topics: [[transfer, '*', '*', '*']] },
    ],
    limit: 100,
  });
  const candidate = events.find((e) => payment({ ...e, contractId: e.contractId?.contractId() }));
  assert(
    candidate,
    'No recent eligible USDC transfer. Supply --tx with a confirmed testnet transaction hash.'
  );
  return candidate.txHash;
}

function contractEvents(meta: xdr.TransactionMeta) {
  assert(meta.type === 'v4', 'No operation-level contract events in the ledger metadata.');
  return meta.v4.operations.map((op) => op.events.map((event) => event.toXdr('base64')));
}

async function confirmedInclusion(
  source: ReadOnlyRpc,
  tx: rpc.Api.GetSuccessfulTransactionResponse
) {
  const {
    ledgers: [data],
  } = await source.getLedgers({ startLedger: tx.ledger, pagination: { limit: 1 } });
  assert(
    data &&
      data.sequence === tx.ledger &&
      data.headerXdr.header.ledgerSeq === tx.ledger &&
      Number(data.headerXdr.header.scpValue.closeTime) === Number(tx.createdAt),
    'Missing or inconsistent ledger data.'
  );
  assert.equal(
    Buffer.from(hash(data.headerXdr.header.toXdr())).toString('hex'),
    data.hash,
    'Incorrect ledger header hash.'
  );
  assert.equal(
    Buffer.from(data.headerXdr.hash.toBytes()).toString('hex'),
    data.hash,
    'Ledger hash mismatch.'
  );
  const metadata = data.metadataXdr;
  assert(
    metadata.type === 'v2' &&
      metadata.v2.ledgerHeader.toXdr('base64') === data.headerXdr.toXdr('base64'),
    'Mismatched ledger metadata.'
  );
  const resultSet = new xdr.TransactionResultSet({
    results: metadata.v2.txProcessing.map(({ result }) => result),
  });
  assert(
    Buffer.from(hash(resultSet.toXdr())).equals(data.headerXdr.header.txSetResultHash.toBytes()),
    'Ledger results do not match the header.'
  );
  const row = metadata.v2.txProcessing[tx.applicationOrder - 1];
  assert(
    row &&
      Buffer.from(row.result.transactionHash.toBytes()).toString('hex') === tx.txHash &&
      row.result.result.toXdr('base64') === tx.resultXdr.toXdr('base64'),
    'Receipt differs from the transaction recorded in this ledger.'
  );
  const events = contractEvents(row.txApplyProcessing);
  assert.deepEqual(
    events,
    contractEvents(tx.resultMetaXdr),
    'Mismatched operation events in RPC receipt and ledger.'
  );
  return { ledgerHash: data.hash, events };
}

export async function verifyTestnetSlice(source: ReadOnlyRpc, requestedHash?: string) {
  if (requestedHash !== undefined)
    assert(/^[a-f0-9]{64}$/i.test(requestedHash), 'Expected a 64-character hex transaction hash.');
  const ledger = await readContracts(source);
  const txHash =
    requestedHash?.toLowerCase() ?? (await recentTransaction(source, ledger.latestLedger));
  assert(/^[a-f0-9]{64}$/.test(txHash), 'Invalid RPC transaction hash.');
  const tx = await source.getTransaction(txHash);
  assert(
    tx.status === rpc.Api.GetTransactionStatus.SUCCESS,
    'The transfer has no successful transaction in this testnet RPC history.'
  );
  const envelope = TransactionBuilder.fromXDR(tx.envelopeXdr, Networks.TESTNET);
  assert.equal(Buffer.from(envelope.hash()).toString('hex'), txHash, 'RPC envelope hash mismatch.');
  assert(
    tx.resultXdr.result.type === 'txSuccess' ||
      tx.resultXdr.result.type === 'txFeeBumpInnerSuccess',
    'Transaction result was unsuccessful.'
  );
  const { ledgerHash, events } = await confirmedInclusion(source, tx);
  const { transfer, localReplay } = await replayConfirmedTransfer(txHash, {
    txHash: tx.txHash,
    ledger: tx.ledger,
    ledgerHash,
    status: tx.status,
    createdAt: tx.createdAt,
    events: { contractEventsXdr: events },
  });
  return { liveTestnet: { ...ledger, transfer }, localReplay };
}

if (import.meta.main) {
  try {
    const args = Bun.argv.slice(2);
    assert(
      args.length === 0 || (args.length === 2 && args[0] === '--tx'),
      'Usage: bun --no-env-file scripts/verify-stellar-testnet-slice.ts [--tx <testnet hash>]'
    );
    const proof = await verifyTestnetSlice(
      new rpc.Server(net.sorobanRpcUrl, { timeout: 15000 }),
      args[1]
    );
    console.log(JSON.stringify(proof, null, 2));
  } catch (error) {
    console.error(
      error instanceof assert.AssertionError
        ? error.message
        : 'Testnet RPC or local replay unavailable. Verification failed.'
    );
    process.exitCode = 1;
  }
}
