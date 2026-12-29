import { type FeeBumpTransaction, Keypair, StrKey, type Transaction } from '@stellar/stellar-sdk';
import { createMemoryHarnessStore, type HarnessStore } from '@stellar-whatsapp/db';
import type { CanonicalTransferIntent } from '@stellar-whatsapp/wallet-core';
import {
  createSorobanRpcRelayerProxy,
  createStellarWalletAdapter,
  STELLAR_PINNED_CONTRACTS,
} from '@stellar-whatsapp/wallet-stellar';
import { expect, setSystemTime } from 'bun:test';
import { PaymentWatcher } from '../approval/payment-checks';
import { testPasskey } from './passkey';
import { serviceClient } from './service-client';
import { stellarNode } from './stellar-node';

export const origin = 'https://approve.pasillo.app';
export const network = 'stellar-testnet';
export const address = (seed: number) => StrKey.encodeContract(new Uint8Array(32).fill(seed));
export const hashOf = (tx: Transaction | FeeBumpTransaction) =>
  Buffer.from(tx.hash()).toString('hex');
export const minutes = 60_000;

/** Runs the durable object by hand, with the clock moved to the moment of each alarm. */
function paymentWatcher(app: ReturnType<typeof serviceClient>, env: () => object) {
  const watched = new Map<string, { at: number | null; object: PaymentWatcher<object> }>();
  class Watcher extends PaymentWatcher<object> {
    protected readonly check = app.runPaymentCheck;
  }
  return {
    namespace: {
      idFromName: (name: string) => name,
      get(id: unknown) {
        const name = String(id);
        const known = watched.get(name);
        if (known) return known.object;
        const kv = new Map();
        const setAlarm = async (at: number) => {
          entry.at = at;
        };
        const entry: { at: number | null; object: PaymentWatcher<object> } = {
          at: null,
          object: new Watcher(
            {
              storage: {
                kv: { get: (key) => kv.get(key), put: (key, value) => void kv.set(key, value) },
                setAlarm,
              },
            },
            env()
          ),
        };
        watched.set(name, entry);
        return entry.object;
      },
    },
    /** Milliseconds until the next check, or null when nothing is left to watch. */
    next() {
      const at = [...watched.values()].flatMap((entry) => entry.at ?? []);
      return at.length ? Math.min(...at) - Date.now() : null;
    },
    async fire() {
      const due = [...watched.values()].find((entry) => entry.at !== null);
      if (!due?.at) throw new Error('No check is scheduled.');
      setSystemTime(new Date(Math.max(Date.now(), due.at)));
      due.at = null;
      await due.object.alarm();
    },
    async fireUntil(at: number) {
      while (this.next() !== null && Date.now() + this.next()! <= at) await this.fire();
    },
  };
}

interface Setup {
  relay?: 'sponsor' | 'channels';
  node?: ReturnType<typeof stellarNode>;
  store?: HarnessStore;
}

export async function pasillo({
  relay = 'sponsor',
  node = stellarNode(),
  store = createMemoryHarnessStore(),
}: Setup = {}) {
  const passkey = await testPasskey(Buffer.from('ana-key').toString('base64url'));
  const adapter = createStellarWalletAdapter({
    fetchImpl: node.fetchImpl,
    relayerProxy: createSorobanRpcRelayerProxy({
      feePayerSecret: Keypair.random().secret(),
      rpcServer: node.rpcServer,
    }),
  });
  const app = serviceClient({
    store,
    ...(relay === 'sponsor' ? { stellarAdapter: adapter } : {}),
    fetchImpl: node.fetchImpl,
    liveRpc: false,
    approvalPublicUrl: origin,
  });
  const escrow = Keypair.random();
  const bindings = {
    STELLAR_HORIZON_URL: 'https://horizon.example',
    STELLAR_CLAIM_ESCROW_SECRET: escrow.secret(),
    STELLAR_CLAIM_ESCROW_ADDRESS: escrow.publicKey(),
    APPROVAL_CONTINUATION_SECRET: 'local-payment-checks',
    ...(relay === 'channels'
      ? { OZ_CHANNELS_API_KEY: 'local', OZ_CHANNELS_BASE_URL: 'https://relay.example' }
      : {}),
  };
  const watcher = paymentWatcher(app, () => bindings);
  const env = { ...bindings, PAYMENT_CHECKS: watcher.namespace };
  const wallet = {
    stellarNetwork: network,
    stellarDeployed: true,
    arcNetwork: 'arc-testnet',
    arcAddress: '',
    arcDeployed: false,
    passkeyRpId: 'approve.pasillo.app',
    passkeyCounter: 0,
    holdings: [],
  };
  await store.upsertCustomerWallet({
    ...wallet,
    customerId: 'ana',
    workspaceId: 'ws_ana',
    whatsappUserId: '15550100001',
    displayName: 'Ana',
    stellarAddress: address(1),
    passkeyCredentialId: passkey.credentialId,
    passkeyPublicKeySpki: passkey.spki,
  });
  await store.upsertCustomerWallet({
    ...wallet,
    customerId: 'beto',
    workspaceId: 'ws_beto',
    whatsappUserId: '15550100002',
    displayName: 'Beto',
    stellarAddress: address(2),
    passkeyCredentialId: 'beto-key',
    passkeyPublicKeySpki: 'beto',
  });
  const lastSent = () => node.sent.at(-1) as Transaction;
  return { node, store, passkey, adapter, app, escrow, watcher, env, lastSent };
}

/** Ana approves Beto's request of 25 dollars, and no outside event ever reports the result. */
export async function request(setup?: Setup) {
  const f = await pasillo(setup);
  const { store, app, adapter, passkey, env } = f;
  const expiresAt = new Date(Date.now() + 5 * minutes).toISOString();
  await store.saveClaimablePaymentLink({
    id: 'dinner',
    senderCustomerId: 'beto',
    workspaceId: 'ws_beto',
    kind: 'payment_request',
    claimCodeHash: 'hash',
    amountCents: 2_500,
    currency: 'USD',
    assetCode: 'USDC',
    status: 'open',
    expiresAt,
  });
  const intent: CanonicalTransferIntent = {
    intentId: 'pay_dinner',
    customerId: 'ana',
    lane: 'customer_self_custody',
    actionKind: 'p2p_fiat_transfer',
    family: 'stellar',
    network,
    walletAddress: address(1),
    asset: 'USDC',
    assetDecimals: 7,
    recipientAddress: address(2),
    beneficiaryId: 'beto',
    amountMinor: '250000000',
    feeMinor: '0',
    displayCurrency: 'USD',
    displayAmountCents: 2_500,
    displayFeeCents: 0,
    nonce: 'dinner',
    expiresAt,
    createdAt: new Date().toISOString(),
  };
  const prepared = await adapter.prepareTransaction({
    intent,
    account: {
      accountId: 'swa_ana',
      customerId: 'ana',
      lane: 'customer_self_custody',
      family: 'stellar',
      network,
      address: address(1),
      contractVersion: 'oz-stellar-accounts@0.8.0',
      codeHashOrWasmHash: STELLAR_PINNED_CONTRACTS.accountWasmHashV080,
      primaryPasskeyId: passkey.credentialId,
      recoveryGuardianIds: [],
      deployed: true,
      createdAt: intent.createdAt,
    },
  });
  const staged = await app.request(
    '/v1/approvals/intents',
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-workspace-id': 'ws_ana',
        'x-actor-id': 'ana',
      },
      body: JSON.stringify({
        customerId: 'ana',
        sessionKind: 'payment_request',
        actionMetadata: { mode: 'pay', requestId: 'dinner' },
        recipientDisplayName: 'Beto',
        bankDisplayName: 'Pasillo',
        destinationCity: 'Quito',
        prepared,
        simulation: await adapter.simulateTransaction({ prepared }),
      }),
    },
    env
  );
  expect(staged.status, await staged.clone().text()).toBe(201);
  const { token } = (await staged.json()) as { token: string };
  return {
    ...f,
    async approve(extra: object = {}) {
      const bindings = { ...env, ...extra };
      const path = '/v1/approvals/pay_dinner/';
      const review = await app.request(path + 'prepare?token=' + token, {}, bindings);
      const { webAuthnChallenge } = (await review.json()) as { webAuthnChallenge: string };
      const passkeyProof = await passkey.sign(webAuthnChallenge, origin);
      return app.request(
        path + 'authorize',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ token, customerId: 'ana', decision: 'approved', passkeyProof }),
        },
        bindings
      );
    },
    async status() {
      const session = await store.getWalletApprovalSession('pay_dinner');
      const link = await store.getClaimablePaymentLink('dinner');
      return { payment: session?.executionResult?.['status'] ?? 'waiting', request: link?.status };
    },
  };
}
