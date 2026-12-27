import {
  Account,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import { createMemoryHarnessStore, type HarnessStore } from '@stellar-whatsapp/db';
import { createSqliteHarnessStore } from '@stellar-whatsapp/db/sqlite';
import {
  buildCreateContractV2HostFunction,
  stellarEnvelopeInvocation,
  STELLAR_PINNED_CONTRACTS,
} from '@stellar-whatsapp/wallet-stellar';
import { expect, test } from 'bun:test';
import { createApiApp } from './app';
import { signServiceRequest } from './service-auth';

const network = 'stellar-testnet';
const now = () => new Date('2026-10-12T00:00:00.000Z');
const customerId = 'owner_sponsor_push';
const intentId = 'onboard_sponsor_push';

async function fixture(
  store: HarnessStore,
  phase: 'queued' | 'expected' | 'submitted' | 'inner' | 'empty' = 'queued'
) {
  const key = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ]);
  const { contractAddress, hostFunctionXdrBase64 } = buildCreateContractV2HostFunction({
    credentialId: 'cred_relayer_test',
    publicKeyUncompressed65: new Uint8Array(await crypto.subtle.exportKey('raw', key.publicKey)),
    networkPassphrase: Networks.TESTNET,
    webAuthnVerifier: STELLAR_PINNED_CONTRACTS.testnet.webAuthnVerifier,
  });
  const source = Keypair.random();
  const fee = Keypair.random();
  const inner = new TransactionBuilder(new Account(source.publicKey(), '0'), {
    networkPassphrase: Networks.TESTNET,
    fee: '100',
  })
    .addOperation(
      Operation.invokeHostFunction({
        func: xdr.HostFunction.fromXdr(hostFunctionXdrBase64, 'base64'),
        auth: [],
      })
    )
    .setTimeout(120)
    .build();
  inner.sign(source);
  const wrapped = TransactionBuilder.buildFeeBumpTransaction(
    fee.publicKey(),
    '200',
    inner,
    Networks.TESTNET
  );
  wrapped.sign(fee);
  const feeBump = phase !== 'expected';
  const tx = feeBump ? wrapped : inner;
  const txHash = Buffer.from(tx.hash()).toString('hex');
  const innerHash = Buffer.from(inner.hash()).toString('hex');
  const row = {
    kind: 'stellar_tx',
    network,
    transaction_hash: txHash,
    inner_transaction_hash: feeBump ? innerHash : null,
    account: source.publicKey(),
    fee_account: feeBump ? fee.publicKey() : null,
    successful: true,
    ledger_sequence: 83101,
    ledger_hash: 'a'.repeat(64),
    _gs_op: 'i',
  };
  const invocationHash = stellarEnvelopeInvocation(network, txHash, tx.toXDR());
  expect(invocationHash).toHaveLength(64);
  const workspaceId = 'ws_receipt_push';
  const profile = {
    workspaceId,
    customerId,
    whatsappUserId: null,
    displayName: 'Paz',
    stellarNetwork: network,
    stellarAddress: contractAddress,
    stellarDeployed: false,
    arcNetwork: 'arc-testnet',
    arcAddress: '',
    arcDeployed: false,
    passkeyCredentialId: 'cred_relayer_test',
    passkeyPublicKeySpki: Buffer.from(
      await crypto.subtle.exportKey('spki', key.publicKey)
    ).toString('base64url'),
    passkeyRpId: 'approve.pasillo.app',
    passkeyCounter: 0,
    holdings: [],
  };
  const bound = phase === 'inner' ? innerHash : txHash;
  const journal = { network, profile, startedAt: now().toISOString() };
  if (phase !== 'empty')
    await store.saveWalletApprovalSession({
      intentId,
      workspaceId,
      customerId,
      sessionKind: 'onboarding',
      approvalId: null,
      tokenHash: 'b'.repeat(64),
      channelThreadId: null,
      recipientDisplayName: '',
      bankDisplayName: '',
      destinationCity: '',
      prepared: {},
      simulation: {},
      steps: [],
      locale: 'es',
      createdAt: now().toISOString(),
      expiresAt: now().toISOString(),
      consumedAt: now().toISOString(),
      executionResult:
        phase === 'submitted' || phase === 'inner'
          ? {
              ...journal,
              txHash: bound,
              status: 'deploying',
              deployment: { deployed: false, txHash: bound, status: 'submitted' },
            }
          : {
              ...journal,
              status: 'broadcast_uncertain',
              invocationHash,
              ...(phase === 'expected'
                ? { expectedHash: txHash }
                : { relayTransactionId: 'queued-relay' }),
            },
    });
  const env = {
    STELLAR_NETWORK: network,
    STELLAR_RECEIPT_ACCOUNTS: row.fee_account ?? row.account,
    STELLAR_WEBHOOK_SECRET: 'receipt-goldsky-secret-01-2026',
  };
  const urls: string[] = [];
  const horizon = {
    hash: txHash,
    envelope_xdr: tx.toXDR(),
    ledger: row.ledger_sequence,
    successful: true,
  };
  let reply = () => Response.json(horizon);
  const fetchImpl = (async (url: RequestInfo | URL) => {
    urls.push(String(url));
    return reply();
  }) as typeof fetch;
  const post = (
    payload: unknown = row,
    options: { accounts?: string; auth?: string; path?: string } = {}
  ) =>
    createApiApp({ store, now, fetchImpl, liveRpc: false }).request(
      options.path ?? '/v1/webhooks/stellar-events',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-webhook-secret': options.auth ?? env.STELLAR_WEBHOOK_SECRET,
        },
        body: JSON.stringify(payload),
      },
      { ...env, STELLAR_RECEIPT_ACCOUNTS: options.accounts ?? env.STELLAR_RECEIPT_ACCOUNTS }
    );
  return {
    post,
    fee,
    inner,
    row,
    innerHash,
    horizon,
    txHash,
    urls,
    contractAddress,
    setReply: (next: () => Response) => {
      reply = next;
    },
    latest: async () => (await store.getWalletApprovalSession(intentId))?.executionResult,
  };
}

test.each(['memory', 'sqlite'])(
  'a queued deployment survives restart and a fee-bump receipt without any SAC rows in %s',
  async (backend) => {
    const db = backend === 'sqlite' ? createSqliteHarnessStore() : undefined;
    const store = db ?? createMemoryHarnessStore();
    try {
      const f = await fixture(store);
      expect((await f.post()).status).toBe(200);
      expect(await f.latest()).toMatchObject({ status: 'completed', txHash: f.txHash });
      expect(await store.getCustomerWallet(customerId)).toMatchObject({
        stellarDeployed: true,
        stellarAddress: f.contractAddress,
      });
      expect(await store.getChainReceipt(network, f.txHash)).toEqual({
        network,
        txHash: f.txHash,
        status: 'confirmed',
        blockOrLedger: f.row.ledger_sequence,
        blockHash: f.row.ledger_hash,
      });
      expect((await f.post({ ...f.row, _gs_op: 'u' })).status).toBe(200);
      expect(f.urls).toEqual(['https://horizon-testnet.stellar.org/transactions/' + f.txHash]);
      expect(await store.getChainReceipt(network, f.innerHash)).toBeNull();
    } finally {
      db?.close();
    }
  }
);

test('only a configured sponsor and an authenticated single transaction row can advance a deployment', async () => {
  const store = createMemoryHarnessStore();
  const f = await fixture(store);
  expect((await f.post(f.row, { auth: 'wrong' })).status).toBe(401);
  expect((await f.post(f.row, { accounts: '' })).status).toBe(503);
  expect((await f.post(f.row, { accounts: 'wrong' })).status).toBe(503);
  expect((await f.post(f.row, { accounts: Keypair.random().publicKey() })).status).toBe(403);
  expect((await f.post({ ...f.row, network: 'stellar-mainnet' })).status).toBe(409);
  for (const bad of [
    [f.row],
    { ...f.row, ledger_sequence: 0 },
    { ...f.row, ledger_hash: '' },
    { ...f.row, successful: 'false' },
    { ...f.row, _gs_op: 'delete' },
    { ...f.row, fee_account: null },
    { ...f.row, transaction_hash: 'bad' },
    { ...f.row, fee_account: 'bad' },
  ]) {
    expect((await f.post(bad)).status).toBe(400);
  }
  expect(f.urls).toHaveLength(0);
  expect(await store.getChainReceipt(network, f.txHash)).toBeNull();
  expect(await store.getCustomerWallet(customerId)).toBeNull();
});

test('lagging or mismatched Horizon data asks for redelivery without changing a journal', async () => {
  const store = createMemoryHarnessStore();
  const f = await fixture(store);
  f.setReply(() => new Response(null, { status: 404 }));
  expect((await f.post()).status).toBe(503);
  f.setReply(() => Response.json({ ...f.horizon, ledger: f.horizon.ledger + 1 }));
  expect((await f.post()).status).toBe(503);
  f.setReply(() => Response.json({ ...f.horizon, envelope_xdr: 'AA==' }));
  expect((await f.post()).status).toBe(503);
  f.setReply(() => Response.json(f.horizon));
  expect((await f.post({ ...f.row, account: Keypair.random().publicKey() })).status).toBe(503);
  expect((await f.post({ ...f.row, inner_transaction_hash: 'b'.repeat(64) })).status).toBe(503);
  expect(f.urls).toHaveLength(5);
  expect(await f.latest()).toMatchObject({ status: 'broadcast_uncertain' });
  expect(await store.getChainReceipt(network, f.txHash)).toBeNull();
  expect(await store.getCustomerWallet(customerId)).toBeNull();
  expect((await f.post()).status).toBe(200);
  expect(await f.latest()).toMatchObject({ status: 'completed' });
});

test.each(['submitted', 'expected'] as const)(
  'a failed receipt never links a %s deployment',
  async (phase) => {
    const store = createMemoryHarnessStore();
    const f = await fixture(store, phase);
    f.setReply(() => Response.json({ ...f.horizon, successful: false }));
    expect((await f.post({ ...f.row, successful: false })).status).toBe(200);
    expect(await f.latest()).toMatchObject({ status: 'deploy_failed', txHash: f.txHash });
    expect(await store.getCustomerWallet(customerId)).toBeNull();
  }
);

test('a fee bump of a known inner submission adopts the authenticated outer hash', async () => {
  const store = createMemoryHarnessStore();
  const f = await fixture(store, 'inner');
  expect((await f.post()).status).toBe(200);
  expect(await f.latest()).toMatchObject({ status: 'completed', txHash: f.txHash });
  expect(f.urls).toHaveLength(1);
});

test('a removed sponsor transaction preempts a late receipt for the same ledger only', async () => {
  const store = createMemoryHarnessStore();
  const f = await fixture(store, 'submitted');
  expect((await f.post({ ...f.row, _gs_op: 'd' })).status).toBe(200);
  expect(
    await store.isWalletCashflowRemoved({
      network,
      txHash: f.txHash,
      blockOrLedger: f.row.ledger_sequence,
      blockHash: f.row.ledger_hash,
    })
  ).toBe(true);
  expect((await f.post()).status).toBe(200);
  expect(await store.getCustomerWallet(customerId)).toBeNull();
  expect((await f.post({ ...f.row, ledger_hash: 'f'.repeat(64) })).status).toBe(200);
  expect(await f.latest()).toMatchObject({ status: 'completed' });
});

test('an unrelated sponsor transaction never triggers a Horizon read or creates a wallet receipt', async () => {
  const store = createMemoryHarnessStore();
  const f = await fixture(store, 'empty');
  expect((await f.post()).status).toBe(200);
  expect(f.urls).toHaveLength(0);
  expect(await store.getChainReceipt(network, f.txHash)).toBeNull();
});

test.each(['memory', 'sqlite'])(
  'an orphaned branch and an incomplete receipt do not mask a replacement in %s',
  async (backend) => {
    const db = backend === 'sqlite' ? createSqliteHarnessStore() : undefined;
    const store = db ?? createMemoryHarnessStore();
    try {
      const f = await fixture(store, 'submitted');
      const receipt = {
        network,
        txHash: f.txHash,
        status: 'confirmed' as const,
        blockOrLedger: f.row.ledger_sequence,
      } as const;
      await store.recordChainReceipt({ ...receipt, blockHash: null });
      await store.recordChainReceipt({ ...receipt, blockHash: f.row.ledger_hash });
      expect((await store.getChainReceipt(network, f.txHash))?.blockHash).toBe(f.row.ledger_hash);
      const replacement = { ...f.row, ledger_hash: 'e'.repeat(64) };
      await store.recordChainReceipt({
        ...receipt,
        blockHash: replacement.ledger_hash,
        status: 'failed',
      });
      expect((await store.getChainReceipt(network, f.txHash))?.status).toBe('confirmed');
      expect((await f.post({ ...f.row, _gs_op: 'd' })).status).toBe(200);
      expect((await f.post(replacement)).status).toBe(200);
      expect((await store.getChainReceipt(network, f.txHash))?.blockHash).toBe(
        replacement.ledger_hash
      );
      expect(await f.latest()).toMatchObject({ status: 'completed' });
    } finally {
      db?.close();
    }
  }
);

test('a failed invocation needs its exact signed relay job before a queued reservation is released', async () => {
  const store = createMemoryHarnessStore();
  const f = await fixture(store);
  f.setReply(() => Response.json({ ...f.horizon, successful: false }));
  expect((await f.post({ ...f.row, successful: false })).status).toBe(200);
  expect(await f.latest()).toMatchObject({ status: 'broadcast_uncertain' });
  const secret = crypto.randomUUID();
  const push = async (relayTransactionId: string) => {
    const event = {
      network,
      txHash: f.txHash,
      blockOrLedger: f.row.ledger_sequence,
      blockHash: f.row.ledger_hash,
      status: 'failed',
      envelopeXdr: f.horizon.envelope_xdr,
      relayTransactionId,
    };
    const req = new Request('https://approve.pasillo.app/v1/webhooks/transactions', {
      method: 'POST',
      body: JSON.stringify(event),
    });
    return createApiApp({ store, liveRpc: false, now }).fetch(
      await signServiceRequest(req, secret, now()),
      { STELLAR_NETWORK: network, TRANSACTION_RECEIPT_SECRET: secret }
    );
  };
  expect((await push('unrelated-relay')).status).toBe(200);
  expect(await f.latest()).toMatchObject({ status: 'broadcast_uncertain' });
  expect((await push('queued-relay')).status).toBe(200);
  expect(await f.latest()).toMatchObject({ status: 'deploy_failed', txHash: f.txHash });
  expect(await store.getCustomerWallet(customerId)).toBeNull();
});

test.each(['memory', 'sqlite'])(
  'deployment removal suspends the proven wallet until a surviving ledger confirms it in %s',
  async (backend) => {
    const db = backend === 'sqlite' ? createSqliteHarnessStore() : undefined;
    const store = db ?? createMemoryHarnessStore();
    try {
      const f = await fixture(store);
      const removed = { ...f.row, _gs_op: 'd' };
      expect((await f.post()).status).toBe(200);
      const owner = await store.getCustomerWallet(customerId);
      expect(owner?.stellarDeployed).toBe(true);
      await store.updateCustomerWalletPasskeyCounter(customerId, 8, owner!.passkeyCredentialId);
      expect((await f.post({ ...removed, ledger_hash: '5'.repeat(64) })).status).toBe(200);
      expect((await store.getCustomerWallet(customerId))?.stellarDeployed).toBe(true);
      expect((await f.post(removed)).status).toBe(200);
      expect((await f.post(removed)).status).toBe(200);
      expect((await f.post()).status).toBe(200);
      expect(await f.latest()).toMatchObject({ status: 'reversed' });
      expect(await store.getCustomerWallet(customerId)).toMatchObject({
        stellarDeployed: false,
        stellarAddress: f.contractAddress,
        passkeyCounter: 8,
      });
      const restored = {
        ...f.row,
        ledger_sequence: f.row.ledger_sequence + 1,
        ledger_hash: 'b'.repeat(64),
      };
      expect((await f.post(restored)).status).toBe(200);
      expect((await f.post(removed)).status).toBe(200);
      expect(await f.latest()).toMatchObject({
        status: 'completed',
        blockOrLedger: restored.ledger_sequence,
        blockHash: restored.ledger_hash,
      });
      expect(await store.getCustomerWallet(customerId)).toMatchObject({
        stellarDeployed: true,
        stellarAddress: f.contractAddress,
        passkeyCounter: 8,
      });
    } finally {
      db?.close();
    }
  }
);

test.each(['memory', 'sqlite'])(
  'a later deployment confirmation survives delayed removal of the prior ledger in %s',
  async (backend) => {
    const db = backend === 'sqlite' ? createSqliteHarnessStore() : undefined;
    const store = db ?? createMemoryHarnessStore();
    try {
      const f = await fixture(store, 'submitted');
      const next = {
        ...f.row,
        ledger_sequence: f.row.ledger_sequence + 1,
        ledger_hash: 'c'.repeat(64),
      };
      expect((await f.post()).status).toBe(200);
      expect((await f.post(next)).status).toBe(200);
      expect((await f.post({ ...f.row, _gs_op: 'd' })).status).toBe(200);
      expect(await f.latest()).toMatchObject({
        status: 'completed',
        blockOrLedger: next.ledger_sequence,
        blockHash: next.ledger_hash,
      });
      expect((await store.getCustomerWallet(customerId))?.stellarDeployed).toBe(true);
    } finally {
      db?.close();
    }
  }
);

for (const binding of ['inner', 'queued'] as const) {
  test.each(['replacement-first', 'removal-first'])(
    'deployment bound by ' + binding + ' survives a new fee bid for the same transaction, %s',
    async (order) => {
      const store = createSqliteHarnessStore();
      try {
        const f = await fixture(store, binding);
        const replacement = TransactionBuilder.buildFeeBumpTransaction(
          f.fee.publicKey(),
          '300',
          f.inner,
          Networks.TESTNET
        );
        replacement.sign(f.fee);
        const hash = Buffer.from(replacement.hash()).toString('hex');
        expect(hash).not.toBe(f.txHash);
        expect((await f.post()).status).toBe(200);
        await store.updateCustomerWalletPasskeyCounter(customerId, 7, 'cred_relayer_test');
        const remove = () => f.post({ ...f.row, _gs_op: 'd' });
        const row = {
          ...f.row,
          transaction_hash: hash,
          ledger_hash: 'b'.repeat(64),
          ledger_sequence: f.row.ledger_sequence + 1,
        };
        f.setReply(() =>
          Response.json({
            hash,
            ledger: row.ledger_sequence,
            envelope_xdr: replacement.toXDR(),
            successful: true,
          })
        );
        if (order === 'removal-first') {
          expect((await remove()).status).toBe(200);
          expect((await f.latest())?.['status']).toBe('reversed');
        }
        expect((await f.post(row)).status).toBe(200);
        if (order === 'replacement-first') expect((await remove()).status).toBe(200);
        expect(await f.latest()).toMatchObject({
          txHash: hash,
          status: 'completed',
          blockHash: row.ledger_hash,
        });
        expect((await remove()).status).toBe(200);
        expect((await f.post()).status).toBe(200);
        expect(await store.getCustomerWallet(customerId)).toMatchObject({
          stellarDeployed: true,
          passkeyCounter: 7,
        });
        expect(await f.latest()).toMatchObject({ txHash: hash, status: 'completed' });
        expect((await f.post({ ...row, _gs_op: 'd' })).status).toBe(200);
        expect((await store.getCustomerWallet(customerId))?.stellarDeployed).toBe(false);
      } finally {
        store.close();
      }
    }
  );
}
