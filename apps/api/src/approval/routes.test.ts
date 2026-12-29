import { enableReceipts } from '../testing/receipts';
import { applyReceiptStatus } from '../whatsapp-receipts';
import { ceremonyStatus } from './ceremony-status';
import { walletActivity, permissionTerms } from '@stellar-whatsapp/intelligence';
import { permissionHash } from '@stellar-whatsapp/intelligence';
import { savingsRpc } from '../testing/savings-rpc';
import { accountRuleNonce } from './account-rule';
import { createSqliteHarnessStore } from '@stellar-whatsapp/db/sqlite';
import { HARNESS_SIGNATURE_HEADER, signHmacPayload } from '@stellar-whatsapp/harness';
import { createApiApp } from '../app';
import { signServiceRequest } from '../service-auth';
import { testEurSwap, testQuoteReply } from '../testing/swap-quote';
import { swapNonce } from '../fx/quote';
import { stageWithdrawalInstruction } from '../testing/anchor-instruction';
import {
  Account,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import { enrollmentBody, browserRegistration } from './registration-fixture';
import { describe, expect, test } from 'bun:test';
import {
  createMemoryHarnessStore,
  DEMO_USER_ID,
  DEMO_WORKSPACE_ID,
  type HarnessStore,
  hashSecretToken,
} from '@stellar-whatsapp/db';
import {
  bytesToBase64Url,
  type CanonicalTransferIntent,
  computeIntentHash,
  type WalletAccountRecord,
} from '@stellar-whatsapp/wallet-core';
import { createEvmWalletAdapter, ERC20_TRANSFER_EVENT_TOPIC } from '@stellar-whatsapp/wallet-evm';
import {
  createStellarWalletAdapter,
  createOpenZeppelinChannelsRelayerProxy,
  listStellarYieldVaults,
  STELLAR_PINNED_CONTRACTS,
  type StellarRelayerProxy,
  StellarRelayRefused,
} from '@stellar-whatsapp/wallet-stellar';
import { Hono } from 'hono';
import { createDiditKycClient, type DiditKycClient, type ScreenTransactionInput } from '../didit';
import { mountFxRoutes, type FxWorkerEnv } from '../fx/routes';
import {
  assertFiatCustomerCopy,
  createWalletApprovalApp as createRawWalletApprovalApp,
  type CreateWalletApprovalAppOptions,
  getApprovalHealthPayload,
  mountApprovalRoutes,
  type WalletApprovalEnv,
} from './routes';

const TEST_CHAIN_RPC_FETCH: typeof fetch = (async (
  input: RequestInfo | URL,
  init?: RequestInit
) => {
  const body = JSON.parse(String(init?.body ?? '{}')) as { method?: string };
  if (body.method === 'eth_getCode') {
    return Response.json({ jsonrpc: '2.0', id: 1, result: '0x6001' });
  }
  if (body.method === 'eth_chainId') {
    return Response.json({
      jsonrpc: '2.0',
      id: 1,
      result: String(input).includes('rpc.mainnet.arc') ? '0x13b2' : '0x4cef52',
    });
  }
  if (body.method === 'eth_call')
    return Response.json({ jsonrpc: '2.0', id: 1, result: '0x' + '1'.padStart(64, '0') });
  if (body.method === 'eth_estimateGas')
    return Response.json({ jsonrpc: '2.0', id: 1, result: '0xc350' });
  if (body.method === 'eth_gasPrice')
    return Response.json({ jsonrpc: '2.0', id: 1, result: '0x3b9aca00' });
  if (body.method === 'getLatestLedger') {
    return Response.json({ jsonrpc: '2.0', id: 1, result: { sequence: 6_500_000 } });
  }
  if (body.method === 'simulateTransaction') {
    return Response.json({
      jsonrpc: '2.0',
      id: 1,
      result: { latestLedger: 6_499_900, minResourceFee: '145000', results: [{ xdr: 'AAAAAQ==' }] },
    });
  }
  return Response.json({ jsonrpc: '2.0', id: 1, result: { entries: [] } });
}) as unknown as typeof fetch;

function stellarEnvelope(params: { func: string; auth: string[] }) {
  const tx = new TransactionBuilder(new Account(Keypair.random().publicKey(), '0'), {
    networkPassphrase: Networks.TESTNET,
    fee: '100',
  })
    .addOperation(
      Operation.invokeHostFunction({
        func: xdr.HostFunction.fromXdr(params.func, 'base64'),
        auth: params.auth.map((a: string) => xdr.SorobanAuthorizationEntry.fromXdr(a, 'base64')),
      })
    )
    .setTimeout(120)
    .build();
  return {
    hash: Buffer.from(tx.hash()).toString('hex'),
    envelope_xdr: tx.toXDR(),
    ledger: 6401,
    successful: true,
  };
}

function remove(row: object) {
  return { ...row, removed: true };
}

function createTestStellarRelayer(): StellarRelayerProxy {
  let seq = 0;
  return {
    async submitSorobanAuth(input) {
      seq += 1;
      const hash = `${input.intentHash.slice(0, 48)}${String(seq).padStart(16, '0')}`;
      return { txHash: hash, status: 'confirmed', ledger: 6_500_000 + seq };
    },
    async submitHostFunction() {
      seq += 1;
      return {
        txHash: `${String(seq).padStart(64, 'a')}`,
        status: 'confirmed',
        ledger: 6_500_000 + seq,
      };
    },
  };
}

function createTestArcAdapter() {
  return createEvmWalletAdapter({
    fetchImpl: TEST_CHAIN_RPC_FETCH,
    resolveAccount: async () => '0x2222222222222222222222222222222222222222',
  });
}

function createTestStellarAdapter() {
  return createStellarWalletAdapter({
    defaultSignatureExpirationLedger: 6_500_000,
    fetchImpl: TEST_CHAIN_RPC_FETCH,
    relayerProxy: createTestStellarRelayer(),
  });
}

async function prepareTestTransfer(intent: CanonicalTransferIntent) {
  const adapter = createTestStellarAdapter();
  const prepared = await adapter.prepareTransaction({
    intent,
    account: {
      accountId: 'swa_' + intent.customerId,
      customerId: intent.customerId,
      lane: intent.lane,
      family: 'stellar',
      network: intent.network,
      address: intent.walletAddress,
      contractVersion: 'oz-stellar-accounts@0.8.0',
      codeHashOrWasmHash: STELLAR_PINNED_CONTRACTS.accountWasmHashV080,
      primaryPasskeyId: 'cred_' + intent.customerId,
      recoveryGuardianIds: [],
      deployed: true,
      createdAt: intent.createdAt,
    },
  });
  return { prepared, simulation: await adapter.simulateTransaction({ prepared }) };
}

function createWalletApprovalApp(options: CreateWalletApprovalAppOptions = {}) {
  return createRawWalletApprovalApp({
    origin: 'https://approve.pasillo.app',
    fetchImpl: TEST_CHAIN_RPC_FETCH,
    ...(options.stellarAdapter || options.fetchImpl
      ? {}
      : { stellarAdapter: createTestStellarAdapter() }),
    ...options,
  });
}

function stripTagsAndAssets(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

interface FakeDomElement {
  textContent: string;
  hidden: boolean;
  disabled: boolean;
  handlers: Record<string, () => Promise<void>>;
  addEventListener: (ev: string, fn: () => Promise<void>) => void;
}

interface RichFakeDomElement extends FakeDomElement {
  attrs: Record<string, string>;
  setAttribute: (k: string, v: string) => void;
}

function makeFakeDomElement(textContent = '', hidden = false): FakeDomElement {
  return {
    textContent,
    hidden,
    disabled: false,
    handlers: {},
    addEventListener(ev, fn) {
      this.handlers[ev] = fn;
    },
  };
}

function makeRichFakeDomElement(textContent = '', hidden = false): RichFakeDomElement {
  return {
    ...makeFakeDomElement(textContent, hidden),
    attrs: {},
    setAttribute(k, v) {
      this.attrs[k] = v;
    },
  };
}

function decodeBase64UrlToBuffer(val: string): ArrayBuffer {
  const normalized = val.replace(/-/g, '+').replace(/_/g, '/');
  const pad = (4 - (normalized.length % 4)) % 4;
  const bin = atob(normalized + '='.repeat(pad));
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) arr[i] = bin.charCodeAt(i);
  return arr.buffer;
}

function FakePublicKeyCredential() {}

function encodeAsn1DerInteger(unsignedBigEndian: Uint8Array): Uint8Array {
  let start = 0;
  while (start < unsignedBigEndian.length - 1 && unsignedBigEndian[start] === 0x00) {
    start += 1;
  }
  const trimmed = unsignedBigEndian.subarray(start);
  const needsSignByte = ((trimmed[0] ?? 0) & 0x80) !== 0;
  const out = new Uint8Array(2 + (needsSignByte ? 1 : 0) + trimmed.length);
  out[0] = 0x02;
  out[1] = (needsSignByte ? 1 : 0) + trimmed.length;
  if (needsSignByte) {
    out[2] = 0x00;
    out.set(trimmed, 3);
  } else {
    out.set(trimmed, 2);
  }
  return out;
}

function rawP256SignatureToAsn1Der(raw64: Uint8Array): Uint8Array {
  const rDer = encodeAsn1DerInteger(raw64.subarray(0, 32));
  const sDer = encodeAsn1DerInteger(raw64.subarray(32, 64));
  const seq = new Uint8Array(2 + rDer.length + sDer.length);
  seq[0] = 0x30;
  seq[1] = rDer.length + sDer.length;
  seq.set(rDer, 2);
  seq.set(sDer, 2 + rDer.length);
  return seq;
}

async function signPasskeyAssertion(input: {
  readonly privateKey: CryptoKey;
  readonly challenge: string;
  readonly origin: string;
  readonly rpId: string;
  readonly signCount: number;
  readonly format: 'raw' | 'der';
}) {
  const clientDataBytes = new TextEncoder().encode(
    JSON.stringify({
      type: 'webauthn.get',
      challenge: input.challenge,
      origin: input.origin,
    })
  );
  const rpHash = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input.rpId))
  );
  const authData = new Uint8Array(37);
  authData.set(rpHash, 0);
  authData[32] = 0x05;
  new DataView(authData.buffer).setUint32(33, input.signCount, false);
  const clientDataHash = new Uint8Array(await crypto.subtle.digest('SHA-256', clientDataBytes));
  const signedData = new Uint8Array(authData.length + clientDataHash.length);
  signedData.set(authData, 0);
  signedData.set(clientDataHash, authData.length);
  const rawSig = new Uint8Array(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, input.privateKey, signedData)
  );
  const signature = input.format === 'der' ? rawP256SignatureToAsn1Der(rawSig) : rawSig;
  return {
    clientDataJSONBase64Url: bytesToBase64Url(clientDataBytes),
    authenticatorDataBase64Url: bytesToBase64Url(authData),
    signatureBase64Url: bytesToBase64Url(signature),
  };
}

describe('stellar-whatsapp-approval isolated passkey Worker', () => {
  test('registration cannot enroll a guardian by ID or replace a linked wallet credential', async () => {
    const store = createMemoryHarnessStore();
    const app = createWalletApprovalApp({ store });
    const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const passkey = {
      credentialId: 'cred_initial_owner',
      publicKeySpkiBase64Url: bytesToBase64Url(
        new Uint8Array(await crypto.subtle.exportKey('spki', keys.publicKey))
      ),
      rpId: 'approve.pasillo.app',
      counter: 0,
    };
    const customerId = 'cust_guardian';
    const register = (options: Record<string, unknown>) =>
      app.request('/v1/accounts/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ customerId, workspaceId: DEMO_WORKSPACE_ID, passkey, ...options }),
      });
    const unverified = await register({ recoveryGuardianIds: ['unverified'] });
    expect(unverified.status).toBe(503);
    expect(await unverified.json()).toMatchObject({ code: 'RECOVERY_UNAVAILABLE' });
    expect(await store.getCustomerWallet(customerId)).toBeNull();

    const linked = await register({});
    expect(linked.status).toBe(201);
    expect(await linked.json()).toMatchObject({ account: { recoveryGuardianIds: [] } });
    const before = await store.getCustomerWallet(customerId);
    for (const replacement of [{ credentialId: 'another' }, { counter: 999 }]) {
      const conflict = await register({ passkey: { ...passkey, ...replacement } });
      expect(conflict.status).toBe(409);
      expect(await store.getCustomerWallet(customerId)).toEqual(before);
    }
  });

  test.each(['memory', 'sqlite'] as const)(
    'registration preserves a concurrent owner and passkey counter in %s',
    async (backend) => {
      const sqlite = backend === 'sqlite' ? createSqliteHarnessStore() : undefined;
      const store = sqlite ?? createMemoryHarnessStore();
      const customerId = 'cust_registration_race';
      const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
        'sign',
        'verify',
      ]);
      const passkey = {
        credentialId: bytesToBase64Url(new TextEncoder().encode('registered-owner')),
        publicKeySpkiBase64Url: bytesToBase64Url(
          new Uint8Array(await crypto.subtle.exportKey('spki', keys.publicKey))
        ),
        rpId: 'approve.pasillo.app',
        counter: 0,
      };
      const whatsappUserId = '15550104010';
      let duringLookup: (() => Promise<void>) | undefined;
      const app = createWalletApprovalApp({
        store,
        evmAdapter: createEvmWalletAdapter({
          fetchImpl: TEST_CHAIN_RPC_FETCH,
          resolveAccount: async () => {
            await duringLookup?.();
            return '0x2222222222222222222222222222222222222222';
          },
        }),
      });
      const register = (overrides: Record<string, unknown>) =>
        app.request('/v1/accounts/register', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            customerId,
            workspaceId: DEMO_WORKSPACE_ID,
            whatsappUserId,
            passkey,
            ...overrides,
          }),
        });
      const arc = { family: 'evm', network: 'arc-testnet' };
      try {
        duringLookup = async () => {
          expect((await register({})).status).toBe(201);
        };
        expect(
          (await register({ ...arc, passkey: { ...passkey, credentialId: 'losing-account' } }))
            .status
        ).toBe(409);
        const initial = await store.getCustomerWallet(customerId);
        expect(initial).toMatchObject({
          passkeyCredentialId: passkey.credentialId,
          arcAddress: '',
        });
        duringLookup = async () => {
          expect(
            await store.updateCustomerWalletPasskeyCounter(customerId, 9, passkey.credentialId)
          ).toBe(true);
        };
        expect((await register(arc)).status).toBe(409);
        expect(await store.getCustomerWallet(customerId)).toMatchObject({
          arcAddress: '',
          passkeyCounter: 9,
        });

        duringLookup = undefined;
        expect((await register(arc)).status).toBe(201);
        const linked = await store.getCustomerWallet(customerId);
        expect(linked).toMatchObject({
          stellarAddress: initial!.stellarAddress,
          arcAddress: '0x2222222222222222222222222222222222222222',
          passkeyCounter: 9,
        });
        for (const claim of [
          { customerId: 'unrelated' },
          { whatsappUserId: '15550104011' },
          { workspaceId: 'unrelated' },
          { passkey: { ...passkey, rpId: 'other.example' } },
          { passkey: { ...passkey, publicKeySpkiBase64Url: passkey.publicKeySpkiBase64Url + 'A' } },
        ]) {
          expect((await register(claim)).status).toBe(409);
          expect(await store.getCustomerWallet(customerId)).toEqual(linked);
          expect(await store.getCustomerWallet('unrelated')).toBeNull();
        }
      } finally {
        sqlite?.close();
      }
    }
  );

  test.each(['memory', 'sqlite'] as const)(
    'onboarding cannot claim a wallet linked to another phone during deployment in %s',
    async (backend) => {
      const sqlite = backend === 'sqlite' ? createSqliteHarnessStore() : undefined;
      const store = sqlite ?? createMemoryHarnessStore();
      const stellar = createTestStellarAdapter();
      const customerId = 'cust_concurrent_onboarding';
      const ownerPhone = '15550104020';
      const app = createWalletApprovalApp({
        store,
        stellarAdapter: {
          ...stellar,
          async deployAccount(input) {
            const { account, passkey } = input;
            await store.upsertCustomerWallet(
              {
                customerId,
                workspaceId: DEMO_WORKSPACE_ID,
                whatsappUserId: ownerPhone,
                displayName: 'Owner',
                stellarNetwork: account.network,
                stellarAddress: account.address,
                stellarDeployed: true,
                arcNetwork: 'arc-testnet',
                arcAddress: '',
                arcDeployed: false,
                passkeyCredentialId: passkey.credentialId,
                passkeyPublicKeySpki: passkey.publicKeySpkiBase64Url,
                passkeyRpId: passkey.rpId,
                passkeyCounter: 5,
                holdings: [],
              },
              'insertOnly'
            );
            return stellar.deployAccount(input);
          },
        },
      });
      try {
        const headers = { 'content-type': 'application/json' };
        const start = await app.request('/v1/onboarding/sessions', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            customerId,
            workspaceId: DEMO_WORKSPACE_ID,
            whatsappUserId: '15550104021',
          }),
        });
        const session = (await start.json()) as { sessionId: string; token: string };
        const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
          'sign',
          'verify',
        ]);
        const body = await enrollmentBody(app, session.sessionId, {
          token: session.token,
          passkey: {
            credentialId: bytesToBase64Url(new TextEncoder().encode('concurrent-owner')),
            publicKeySpkiBase64Url: bytesToBase64Url(
              new Uint8Array(await crypto.subtle.exportKey('spki', keys.publicKey))
            ),
            rpId: 'approve.pasillo.app',
          },
        });
        const result = await app.request('/v1/onboarding/' + session.sessionId + '/complete', {
          method: 'POST',
          headers,
          body,
        });
        expect(result.status).toBe(409);
        expect(await result.json()).toEqual({ ok: false, code: 'WALLET_EXISTS' });
        expect(await store.getCustomerWallet(customerId)).toMatchObject({
          whatsappUserId: ownerPhone,
          passkeyCounter: 5,
        });
        expect(await store.getCustomerWalletByWhatsApp('15550104021')).toBeNull();
        const conflict = await store.getWalletApprovalSession(session.sessionId);
        expect(conflict?.executionResult).toMatchObject({ status: 'registration_conflict' });
        expect(ceremonyStatus(conflict!, new Date())).toBe('failed');
        expect(
          (await store.listAuditEvents(DEMO_WORKSPACE_ID)).some(
            (event) => event.action === 'onboarding.completed'
          )
        ).toBe(false);
      } finally {
        sqlite?.close();
      }
    }
  );

  test('registration rejects another deployment network before linking a customer', async () => {
    const store = createMemoryHarnessStore();
    const app = createWalletApprovalApp({ store });
    const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', keys.publicKey))
    );
    const response = await app.request(
      '/v1/accounts/register',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          customerId: 'cust_other_network',
          workspaceId: DEMO_WORKSPACE_ID,
          family: 'stellar',
          network: 'stellar-testnet',
          passkey: {
            credentialId: 'cred_other',
            publicKeySpkiBase64Url: spki,
            rpId: 'approve.pasillo.app',
          },
        }),
      },
      { STELLAR_NETWORK: 'stellar-mainnet' }
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'NETWORK_MISMATCH' });
    expect(await store.getCustomerWallet('cust_other_network')).toBeFalsy();
  });

  test.each([
    'confirmed',
    'submitted',
    'failed',
    'early_confirmation',
    'early_failure',
    'replaced_pending',
    'request_reversal',
    'request_reversal_sql',
    'interrupted_request',
    'interrupted_request_sql',
    'interrupted_failure',
    'interrupted_failure_sql',
    'channels_lost',
    'channels_lost_sql',
    'channels_malformed',
    'channels_bad_hash',
    'channels_503_hash',
    'channels_queued_sql',
    'channels_early_success_sql',
    'channels_early_failure_sql',
    'channels_early_other_sql',
    'channels_early_success',
    'channels_sponsor_sql',
    'channels_replacement_first_sql',
    'channels_removal_first_sql',
    'channels_same_ledger_sql',
    'channels_sibling_log_sql',
    'channels_bid_first_sql',
    'channels_bid_sac_sql',
    'channels_bid_last_sql',
    'channels_bid_last',
    'channels_race_request_sql',
    'channels_race_receipt_sql',
    'simulation_rejected_sql',
  ] as const)(
    'verifies a passkey once, enforces framing, and waits for finality for %s transfers',
    async (scenario) => {
      const interrupted =
        scenario === 'interrupted_request' || scenario === 'interrupted_request_sql';
      const lostFailure =
        scenario === 'interrupted_failure' || scenario === 'interrupted_failure_sql';
      const channels = scenario.startsWith('channels_');
      const noSend = scenario === 'simulation_rejected_sql';
      const race =
        scenario === 'channels_race_request_sql' || scenario === 'channels_race_receipt_sql';
      const sibling = scenario === 'channels_sibling_log_sql';
      const bid = scenario.startsWith('channels_bid_');
      const sponsorPush =
        bid ||
        sibling ||
        race ||
        [
          'channels_sponsor_sql',
          'channels_replacement_first_sql',
          'channels_removal_first_sql',
          'channels_same_ledger_sql',
        ].includes(scenario);
      const earlyRelay = scenario.startsWith('channels_early_');
      const queued = earlyRelay || scenario === 'channels_queued_sql' || sponsorPush;
      const paying =
        channels ||
        noSend ||
        interrupted ||
        lostFailure ||
        scenario === 'request_reversal' ||
        scenario === 'request_reversal_sql';
      const status: 'confirmed' | 'submitted' | 'failed' = paying
        ? 'submitted'
        : scenario === 'early_confirmation'
          ? 'confirmed'
          : scenario === 'early_failure'
            ? 'failed'
            : scenario === 'replaced_pending'
              ? 'submitted'
              : scenario === 'confirmed' || scenario === 'failed'
                ? scenario
                : 'submitted';
      const source = createTestStellarRelayer();
      const sqlite = scenario.endsWith('_sql') ? createSqliteHarnessStore() : undefined;
      const store = sqlite ?? createMemoryHarnessStore();
      let broadcasts = 0;
      let evidence:
        | { hash: string; envelope_xdr: string; ledger: number; successful: boolean }
        | undefined;
      let capturedRedirect: RequestRedirect | undefined;
      const relay = createOpenZeppelinChannelsRelayerProxy({
        baseUrl: 'https://relay.example',
        apiKey: 'testing',
        fetchImpl: (async (_url, init) => {
          broadcasts++;
          capturedRedirect = init?.redirect;
          const { params } = JSON.parse(String(init?.body));
          evidence = stellarEnvelope(params);
          if (earlyRelay) {
            const secret = crypto.randomUUID();
            const receipt = {
              network: 'stellar-testnet',
              txHash: evidence.hash,
              blockOrLedger: evidence.ledger,
              blockHash: 'a'.repeat(64),
              status: scenario === 'channels_early_failure_sql' ? 'failed' : 'confirmed',
              envelopeXdr: evidence.envelope_xdr,
              relayTransactionId:
                scenario === 'channels_early_other_sql' ? 'other-job' : 'oz-queued-123',
            };
            const request = new Request('https://approve.pasillo.app/v1/webhooks/transactions', {
              method: 'POST',
              body: JSON.stringify(receipt),
            });
            const hook = await createApiApp({ store, liveRpc: false }).fetch(
              await signServiceRequest(request, secret, new Date()),
              { STELLAR_NETWORK: 'stellar-testnet', TRANSACTION_RECEIPT_SECRET: secret }
            );
            expect(hook.status).toBe(200);
          }
          if (queued)
            return Response.json({
              success: true,
              data: { hash: null, status: 'pending', transactionId: 'oz-queued-123' },
            });
          if (scenario === 'channels_503_hash')
            return Response.json(
              { success: true, data: { hash: evidence.hash, status: 'confirmed' } },
              { status: 503 }
            );
          if (scenario === 'channels_malformed') return new Response('untrusted response');
          if (scenario === 'channels_bad_hash')
            return Response.json({ success: true, data: { hash: 'invalid', status: 'confirmed' } });
          throw new DOMException('response lost with sensitive data', 'TimeoutError');
        }) as typeof fetch,
      });
      const stellarAdapter = createStellarWalletAdapter({
        fetchImpl: noSend
          ? ((async (url, init) => {
              if (JSON.parse(String(init?.body)).params?.authMode === 'enforce')
                return Response.json({
                  jsonrpc: '2.0',
                  id: 1,
                  result: { error: 'Insufficient balance' },
                });
              return TEST_CHAIN_RPC_FETCH(url, init);
            }) as typeof fetch)
          : TEST_CHAIN_RPC_FETCH,
        relayerProxy:
          channels || noSend
            ? relay
            : {
                ...source,
                async submitSorobanAuth(input) {
                  broadcasts++;
                  const result = await source.submitSorobanAuth(input);
                  if (scenario === 'early_confirmation' || scenario === 'early_failure') {
                    const webhook = createWalletApprovalApp({ store });
                    await webhook.onTransactionFinality({
                      network: 'stellar-testnet',
                      txHash: result.txHash,
                      blockOrLedger: 6401,
                      status: scenario === 'early_failure' ? 'failed' : 'confirmed',
                    });
                    return { ...result, status: 'submitted' };
                  }
                  return { ...result, status };
                },
              },
      });
      const sessionSecret = crypto.randomUUID();
      const app = createWalletApprovalApp({
        store,
        stellarAdapter,
        sessionSecret: () => sessionSecret,
        origin: 'https://approve.pasillo.app',
        rpId: 'approve.pasillo.app',
      });

      const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
        'sign',
        'verify',
      ]);
      const spki = bytesToBase64Url(
        new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
      );

      const regRes = await app.request('/v1/accounts/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
        body: JSON.stringify({
          customerId: 'cust_ana',
          family: 'stellar',
          network: 'stellar-testnet',
          passkey: {
            credentialId: 'cred_ana_passkey',
            publicKeySpkiBase64Url: spki,
            rpId: 'approve.pasillo.app',
            counter: 0,
          },
        }),
      });
      expect(regRes.status).toBe(201);
      expect(regRes.headers.get('x-frame-options')).toBe('DENY');
      expect(regRes.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
      const { account } = (await regRes.json()) as {
        account: { address: string; codeHashOrWasmHash: string; network: 'stellar-testnet' };
      };

      const intent: CanonicalTransferIntent = {
        intentId: 'wint_approve_200',
        customerId: 'cust_ana',
        lane: 'customer_self_custody',
        actionKind: 'p2p_fiat_transfer',
        family: 'stellar',
        network: 'stellar-testnet',
        walletAddress: account.address,
        asset: 'USDC',
        assetDecimals: 7,
        recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
        beneficiaryId: 'ben_mama_quito',
        amountMinor: '2000000000',
        feeMinor: '0',
        displayCurrency: 'USD',
        displayAmountCents: 20_000,
        displayFeeCents: 0,
        nonce: 'approve_nonce_1',
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
        createdAt: new Date().toISOString(),
      };

      if (paying) {
        const owner = await store.getCustomerWallet('cust_ana');
        await store.upsertCustomerWallet({
          ...owner!,
          customerId: 'requester',
          workspaceId: 'requester_space',
          stellarAddress: intent.recipientAddress,
          stellarDeployed: true,
          passkeyCredentialId: 'recipient',
        });
        await store.saveClaimablePaymentLink({
          id: 'dinner',
          senderCustomerId: 'requester',
          workspaceId: 'requester_space',
          kind: 'payment_request',
          claimCodeHash: 'hash',
          amountCents: intent.displayAmountCents,
          currency: intent.displayCurrency,
          assetCode: intent.asset,
          status: 'open',
          expiresAt: intent.expiresAt,
        });
      }

      const prepared = await stellarAdapter.prepareTransaction({
        account: {
          accountId: 'swa_1',
          customerId: 'cust_ana',
          lane: 'customer_self_custody',
          family: 'stellar',
          network: 'stellar-testnet',
          address: account.address,
          contractVersion: 'oz-stellar-accounts@0.8.0',
          codeHashOrWasmHash: account.codeHashOrWasmHash,
          primaryPasskeyId: 'cred_ana_passkey',
          recoveryGuardianIds: [],
          deployed: true,
          createdAt: new Date().toISOString(),
        },
        intent,
      });
      const simulation = await stellarAdapter.simulateTransaction({ prepared });

      const stageRes = await app.request('/v1/approvals/intents', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
        body: JSON.stringify({
          customerId: 'cust_ana',
          ...(paying
            ? {
                sessionKind: 'payment_request',
                actionMetadata: { mode: 'pay', requestId: 'dinner' },
              }
            : {}),
          recipientDisplayName: 'tu mamá',
          bankDisplayName: 'MoneyGram Access',
          destinationCity: 'Quito, Ecuador',
          prepared,
          simulation,
        }),
      });
      expect(stageRes.status).toBe(201);
      const staged = (await stageRes.json()) as {
        intentId: string;
        token: string;
        intentHash: string;
      };

      const prepareRes = await app.request(
        `/v1/approvals/${staged.intentId}/prepare?token=${encodeURIComponent(staged.token)}`
      );
      expect(prepareRes.status).toBe(200);
      const preparedPayload = (await prepareRes.json()) as {
        ok: boolean;
        rpId: string;
        origin: string;
        customerId: string;
        webAuthnChallenge: string;
        sorobanAuthDigestChallenge?: string;
        hasRegisteredPasskey: boolean;
        allowCredentials: Array<{ id: string; type: string }>;
        customerView: {
          recipientName: string;
          bankName: string;
          destinationCity: string;
          sendAmountCents: number;
          feeAmountCents: number;
          receiveAmountCents: number;
          currency: string;
        };
      };
      expect(preparedPayload.ok).toBe(true);
      expect(preparedPayload.rpId).toBe('approve.pasillo.app');
      expect(preparedPayload.origin).toBe('https://approve.pasillo.app');
      expect(preparedPayload.customerId).toBe('cust_ana');
      expect(preparedPayload.sorobanAuthDigestChallenge).toBeDefined();
      expect(preparedPayload.webAuthnChallenge).toBe(
        preparedPayload.sorobanAuthDigestChallenge ?? ''
      );
      expect(preparedPayload.hasRegisteredPasskey).toBe(true);
      expect(preparedPayload.allowCredentials).toEqual([
        { id: 'cred_ana_passkey', type: 'public-key' },
      ]);
      expect(preparedPayload.customerView).toEqual({
        recipientName: 'tu mamá',
        bankName: 'MoneyGram Access',
        destinationCity: 'Quito, Ecuador',
        sendAmountCents: 20_000,
        feeAmountCents: 0,
        receiveAmountCents: 20_000,
        currency: 'USD',
      });

      const htmlRes = await app.request(
        `/approve/${staged.intentId}?token=${encodeURIComponent(staged.token)}`
      );
      expect(htmlRes.status).toBe(200);
      const html = await htmlRes.text();
      expect(html).toContain('Confirmar con huella o Face ID');
      if (!paying) expect(html).toContain('Cancelar envío');
      expect(html).toContain('Envías');
      expect(html).toContain('$200.00 USD');
      if (paying) expect(html).toContain('tu mamá');
      else {
        expect(html).toContain('Comisión estimada');
        expect(html).toContain('$0.00 USD');
        expect(html).toContain('tu mamá recibe');
        expect(html).not.toContain('$199.20 USD');
        expect(html).toContain('MoneyGram Access · Quito, Ecuador');
      }
      const grant = htmlRes.headers.get('set-cookie');
      const path = '/v1/ceremonies/' + staged.intentId + '/';
      expect(grant).toContain('Path=' + path);
      expect(grant).toContain('HttpOnly');
      expect(grant).toContain('Secure');
      expect(grant).toContain('SameSite=Strict');
      expect(grant).not.toContain(staged.token);
      const cookie = grant!.split(';')[0]!;
      const readStatus = () => app.request(path + 'status', { headers: { cookie } });
      expect((await app.request(path + 'status')).status).toBe(401);
      expect(await (await readStatus()).json()).toEqual({ ok: true, status: 'pending' });
      expect(
        (
          await app.request(path + 'events', {
            headers: { cookie, origin: 'https://elsewhere.test', upgrade: 'websocket' },
          })
        ).status
      ).toBe(403);
      expect(
        (await app.request('/v1/ceremonies/other/status', { headers: { cookie } })).status
      ).toBe(401);
      if (!paying) expect(html).toContain('Liquidación confirmada');
      expect(html).not.toContain('navigator.credentials.create');
      expect(html).not.toContain('/v1/accounts/register');
      expect(html).toContain('navigator.credentials.get');
      expect(html).toContain('prepared.webAuthnChallenge');
      expect(html).toContain("userVerification: 'required'");
      expect(html).not.toContain("residentKey: 'required'");
      expect(html).toContain('/v1/approvals/');
      expect(html).toContain('/prepare');
      expect(html).toContain('/authorize');
      expect(html).not.toContain('USDC');

      const visibleText = stripTagsAndAssets(html);
      expect(() => assertFiatCustomerCopy(visibleText)).not.toThrow();

      const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
      expect(scriptMatch?.[1]).toBeDefined();
      expect(() => new Function(scriptMatch?.[1] ?? '')).not.toThrow();

      const noPasskeyRes = await app.request(`/v1/approvals/${staged.intentId}/authorize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          token: staged.token,
          customerId: 'cust_ana',
          decision: 'approved',
        }),
      });
      expect(noPasskeyRes.status).toBe(401);

      const signed = await signPasskeyAssertion({
        privateKey: kp.privateKey,
        challenge: preparedPayload.webAuthnChallenge,
        origin: 'https://approve.pasillo.app',
        rpId: 'approve.pasillo.app',
        signCount: 1,
        format: 'raw',
      });

      const authRes = await app.request(`/v1/approvals/${staged.intentId}/authorize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          token: staged.token,
          customerId: 'cust_ana',
          decision: 'approved',
          passkeyProof: {
            credentialId: 'cred_ana_passkey',
            ...signed,
          },
        }),
      });
      if (noSend || (channels && scenario !== 'channels_503_hash')) {
        const authorization = await authRes.json();
        const record = await store.getWalletApprovalSession(staged.intentId);
        const request = () => store.getClaimablePaymentLink('dinner');
        const spend = () => store.walletSpendSince('cust_ana', new Date(0).toISOString());
        expect(authRes.status).toBe(noSend ? 422 : queued ? 202 : 503);
        if (earlyRelay) {
          const failed = scenario === 'channels_early_failure_sql';
          const other = scenario === 'channels_early_other_sql';
          expect(JSON.stringify(authorization)).not.toContain('oz-queued-123');
          expect(JSON.stringify(record)).not.toContain(evidence!.envelope_xdr);
          expect(record?.executionResult?.['status']).toBe(
            other ? 'broadcast_uncertain' : failed ? 'failed' : 'approved'
          );
          expect((await request())?.status).toBe(other ? 'paying' : failed ? 'open' : 'claimed');
          expect(await spend()).toBe(failed ? 0 : intent.displayAmountCents);
          expect(broadcasts).toBe(1);
          sqlite?.close();
          return;
        }
        if (queued) {
          expect(authorization).toMatchObject({ ok: true, status: 'submitted' });
          expect(record?.executionResult?.['relayTransactionId']).toBe('oz-queued-123');
          expect(JSON.stringify(authorization)).not.toContain('oz-queued-123');
        } else
          expect(authorization).toMatchObject({
            ok: false,
            code: noSend ? 'SIMULATION_FAILED' : 'UNVERIFIED_SUBMISSION',
          });
        expect(JSON.stringify([authorization, record])).not.toContain('sensitive data');
        expect((await readStatus()).status).toBe(200);
        expect(ceremonyStatus(record!, new Date())).toBe(
          noSend ? 'pending' : queued ? 'submitted' : 'unconfirmed'
        );
        expect(await request()).toMatchObject({
          status: noSend ? 'open' : 'paying',
          claimedByCustomerId: noSend ? null : 'cust_ana',
        });
        expect(await spend()).toBe(noSend ? 0 : intent.displayAmountCents);
        expect(broadcasts).toBe(noSend ? 0 : 1);
        if (!noSend) {
          expect(capturedRedirect).toBe('manual');
          const proof = evidence!;
          if (sponsorPush) {
            const inner = TransactionBuilder.fromXdr(proof.envelope_xdr, Networks.TESTNET);
            if ('innerTransaction' in inner) throw new Error('Unexpected fee bump');
            const sponsor = Keypair.random();
            const outer = TransactionBuilder.buildFeeBumpTransaction(
              sponsor.publicKey(),
              '200',
              inner,
              Networks.TESTNET
            );
            outer.sign(sponsor);
            const hash = Buffer.from(outer.hash()).toString('hex');
            const env = {
              STELLAR_NETWORK: 'stellar-testnet',
              APPROVAL_ORIGIN: 'https://approve.pasillo.app',
              STELLAR_RECEIPT_ACCOUNTS: sponsor.publicKey(),
              STELLAR_WEBHOOK_SECRET: crypto.randomUUID(),
              AUTH_SESSION_SECRET: sessionSecret,
            };
            let reads = 0;
            const replacementLedger =
              proof.ledger + Number(!sibling && scenario !== 'channels_same_ledger_sql');
            const replacementBid = TransactionBuilder.buildFeeBumpTransaction(
              sponsor.publicKey(),
              '300',
              inner,
              Networks.TESTNET
            );
            replacementBid.sign(sponsor);
            const targetHash = bid ? Buffer.from(replacementBid.hash()).toString('hex') : hash;
            const push = async (op: string, replacement = false) => {
              const pushedHash = replacement ? targetHash : hash;
              const ledger = replacement ? replacementLedger : proof.ledger;
              const server = createApiApp({
                store,
                liveRpc: false,
                fetchImpl: (async (url) => {
                  if (
                    String(url) !==
                    'https://horizon-testnet.stellar.org/transactions/' + pushedHash
                  )
                    throw new Error('Unexpected read');
                  reads++;
                  return Response.json({
                    ...proof,
                    ledger,
                    hash: pushedHash,
                    envelope_xdr: (bid && replacement ? replacementBid : outer).toXDR(),
                  });
                }) as typeof fetch,
              });
              const res = await server.request(
                '/v1/webhooks/stellar-events',
                {
                  method: 'POST',
                  headers: { 'x-webhook-secret': env.STELLAR_WEBHOOK_SECRET },
                  body: JSON.stringify(
                    op === 'sac'
                      ? {
                          network: env.STELLAR_NETWORK,
                          events: [
                            {
                              txHash: pushedHash,
                              ledger,
                              ledgerHash: '1'.repeat(64),
                              asset: intent.asset,
                              from: intent.walletAddress,
                              to: intent.recipientAddress,
                              amountMinor: intent.amountMinor,
                              logIndex: 3,
                            },
                          ],
                        }
                      : {
                          kind: 'stellar_tx',
                          network: env.STELLAR_NETWORK,
                          transaction_hash: pushedHash,
                          inner_transaction_hash: proof.hash,
                          account: inner.source,
                          fee_account: sponsor.publicKey(),
                          successful: true,
                          ledger_sequence: replacement ? replacementLedger : proof.ledger,
                          ledger_hash: (replacement ? '2' : '1').repeat(64),
                          _gs_op: op,
                        }
                  ),
                },
                env
              );
              expect(res.status, await res.text()).toBe(200);
            };
            if (race) {
              const claim = store.updateClaimablePaymentLinkStatus;
              const save = store.saveRemittanceSettlement;
              const remove = async () => {
                store.updateClaimablePaymentLinkStatus = claim;
                store.saveRemittanceSettlement = save;
                await push('d');
              };
              if (scenario === 'channels_race_request_sql')
                store.updateClaimablePaymentLinkStatus = async (id, change) => {
                  if (change.status === 'claimed') await remove();
                  return claim(id, change);
                };
              else
                store.saveRemittanceSettlement = async (input) => {
                  await remove();
                  return save(input);
                };
              await push('i');
              const settlement = () =>
                store.getRemittanceSettlementByIdempotencyKey('approval:' + staged.intentId);
              expect(
                (await store.getWalletApprovalSession(staged.intentId))?.executionResult?.['status']
              ).toBe('reversed');
              expect((await settlement())?.status).not.toBe('paid');
              expect((await request())?.status).toBe('reversed');
              expect(
                await store.listWalletCashflowByTransaction({
                  network: 'stellar-testnet',
                  txHash: hash,
                })
              ).toHaveLength(0);
              expect(await spend()).toBe(0);
              await push('i', true);
              expect((await settlement())?.status).toBe('paid');
              expect((await request())?.status).toBe('claimed');
              expect(await spend()).toBe(intent.displayAmountCents);
              expect(broadcasts).toBe(1);
              sqlite?.close();
              return;
            }
            if (scenario === 'channels_bid_sac_sql') {
              await push('sac');
              await push('sac');
              expect(await request()).toMatchObject({ status: 'claimed', claimTxHash: hash });
              expect(
                (await store.getStellarReceiptFamily('stellar-testnet', hash))?.innerHash
              ).toBe(proof.hash);
            } else {
              await push('i');
              await push('u');
            }
            expect(await request()).toMatchObject({
              status: 'claimed',
              claimedByCustomerId: 'cust_ana',
              claimTxHash: hash,
            });
            expect(
              (await store.getWalletApprovalSession(staged.intentId))?.executionResult
            ).toMatchObject({ status: 'approved', txHash: hash });
            expect(await spend()).toBe(intent.displayAmountCents);
            expect(broadcasts).toBe(1);
            expect(reads).toBe(1);
            const pushIndexed = async (removed: boolean) => {
              const server = createApiApp({ store, liveRpc: false });
              const leg = removed
                ? { removed, logIndex: 7 }
                : {
                    asset: intent.asset,
                    from: intent.walletAddress,
                    to: intent.recipientAddress,
                    amountMinor: intent.amountMinor,
                    logIndex: 4,
                  };
              const res = await server.request(
                '/v1/webhooks/stellar-events',
                {
                  method: 'POST',
                  headers: { 'x-webhook-secret': env.STELLAR_WEBHOOK_SECRET },
                  body: JSON.stringify({
                    network: env.STELLAR_NETWORK,
                    events: [
                      {
                        txHash: hash,
                        ledger: replacementLedger,
                        ledgerHash: '2'.repeat(64),
                        ...leg,
                      },
                    ],
                  }),
                },
                env
              );
              expect(res.status, await res.text()).toBe(200);
            };
            const first =
              scenario === 'channels_bid_first_sql' ||
              sibling ||
              scenario === 'channels_replacement_first_sql' ||
              scenario === 'channels_same_ledger_sql';
            if (first) await push('i', true);
            if (sibling) await pushIndexed(false);
            await push('d');
            if (sibling) await pushIndexed(true);
            if (!first) {
              expect(
                (await store.getWalletApprovalSession(staged.intentId))?.executionResult
              ).toMatchObject({ status: 'reversed', txHash: hash });
              expect(await spend()).toBe(0);
            }
            if (scenario !== 'channels_sponsor_sql') {
              if (!first) await push('i', true);
              await push('i');
              await push('d');
              expect(await request()).toMatchObject({ status: 'claimed', claimTxHash: targetHash });
              expect(
                (await store.getWalletApprovalSession(staged.intentId))?.executionResult
              ).toMatchObject({
                status: 'approved',
                txHash: targetHash,
                blockOrLedger: replacementLedger,
                blockHash: '2'.repeat(64),
              });
              expect(
                await store.listWalletCashflowByTransaction({
                  network: 'stellar-testnet',
                  txHash: targetHash,
                  customerId: 'cust_ana',
                })
              ).toMatchObject([
                {
                  blockOrLedger: replacementLedger,
                  blockHash: '2'.repeat(64),
                  amountMinor: intent.amountMinor,
                },
              ]);
              expect(await spend()).toBe(intent.displayAmountCents);
              if (bid) {
                const settled = await store.getRemittanceSettlementByIdempotencyKey(
                  'approval:' + staged.intentId
                );
                expect(settled).toMatchObject({
                  status: 'paid',
                  walletTxHash: targetHash,
                  providerReference: targetHash,
                });
                const receipt = (await store.getWalletApprovalSession(staged.intentId))
                  ?.executionResult;
                expect(receipt).toMatchObject({
                  claimableLink: { claimTxHash: targetHash },
                  settlement: { walletTxHash: targetHash, providerReference: targetHash },
                  submission: { txHash: targetHash },
                });
                const owners = async (txHash: string) =>
                  store.listWalletCashflowByTransaction({ network: 'stellar-testnet', txHash });
                expect(await owners(hash)).toHaveLength(0);
                expect((await owners(targetHash)).map((row) => row.direction).sort()).toEqual([
                  'inflow',
                  'outflow',
                ]);
                await push('d', true);
                expect(await owners(targetHash)).toHaveLength(0);
                expect(await spend()).toBe(0);
                expect(await request()).toMatchObject({
                  status: 'reversed',
                  claimTxHash: targetHash,
                });
                expect(broadcasts).toBe(1);
              }
            } else {
              await push('i');
              expect(await spend()).toBe(0);
            }
            expect(broadcasts).toBe(1);
            sqlite?.close();
            return;
          }
          const resumed = createWalletApprovalApp({
            store,
            sessionSecret: () => sessionSecret,
            fetchImpl: (async (url) => {
              if (String(url).endsWith('/transactions/' + proof.hash)) return Response.json(proof);
              throw Error('Unexpected read');
            }) as typeof fetch,
          });
          const event = {
            network: 'stellar-testnet' as const,
            txHash: proof.hash,
            status: 'confirmed' as const,
            blockOrLedger: proof.ledger,
          };
          await resumed.onTransactionFinality({
            ...event,
            txHash: 'e'.repeat(64),
            envelopeXdr: proof.envelope_xdr,
          });
          expect((await request())?.status).toBe('paying');
          const deliver = () =>
            scenario === 'channels_lost_sql'
              ? resumed.onConfirmedTransfer({
                  ...event,
                  asset: intent.asset,
                  currency: intent.displayCurrency,
                  senderAddress: account.address,
                  recipientAddress: intent.recipientAddress,
                  logIndex: 4,
                  occurredAtMs: Date.now(),
                  amountMinor: intent.amountMinor,
                  amountDisplayCents: intent.displayAmountCents,
                })
              : resumed.onTransactionFinality({ ...event, envelopeXdr: proof.envelope_xdr });
          await deliver();
          await deliver();
          expect(await request()).toMatchObject({
            status: 'claimed',
            claimedByCustomerId: 'cust_ana',
          });
          expect(
            await store.listWalletApprovalSessionsByTransaction(event.network, event.txHash)
          ).toHaveLength(1);
          expect(await spend()).toBe(intent.displayAmountCents);
          expect(broadcasts).toBe(1);
        }
        sqlite?.close();
        return;
      }
      expect(authRes.status).toBe(status === 'submitted' ? 202 : status === 'failed' ? 422 : 200);
      const authJson = (await authRes.json()) as {
        ok: boolean;
        status: string;
        submission: { txHash: string; status: string };
      };
      expect(authJson.ok).toBe(status !== 'failed');
      expect(authJson.submission.status).toBe(status);
      const read = () =>
        store.listWalletCashflowByTransaction({
          network: 'stellar-testnet',
          txHash: authJson.submission.txHash,
        });
      expect(await read()).toHaveLength(status === 'confirmed' ? 1 : 0);
      const resumed = createWalletApprovalApp({ store, stellarAdapter });
      const event = {
        network: 'stellar-testnet' as const,
        txHash: authJson.submission.txHash,
        asset: intent.asset,
        currency: intent.displayCurrency,
        senderAddress: account.address,
        recipientAddress: intent.recipientAddress,
        logIndex: 4,
        blockOrLedger: 6401,
        occurredAtMs: Date.now(),
        amountMinor: intent.amountMinor,
        amountDisplayCents: intent.displayAmountCents,
      };
      let interruptedReceipt: Record<string, unknown> | undefined;
      if (lostFailure) {
        const pending = (await store.getWalletApprovalSession(staged.intentId))!.executionResult!;
        await store.updateWalletApprovalSessionExecution(
          staged.intentId,
          {
            ...pending,
            status: 'failed',
            submission: { ...authJson.submission, status: 'failed' },
          },
          pending
        );
        const failed = {
          network: event.network,
          txHash: event.txHash,
          blockOrLedger: event.blockOrLedger,
          status: 'failed' as const,
        };
        await resumed.onTransactionFinality(failed);
        expect(await store.getClaimablePaymentLink('dinner')).toMatchObject({
          status: 'open',
          claimedByCustomerId: null,
        });
        await store.updateClaimablePaymentLinkStatus('dinner', {
          expectedStatus: 'open',
          status: 'paying',
          claimedByCustomerId: intent.customerId,
          updatedAt: new Date(Date.now() + 1000).toISOString(),
        });
        await resumed.onTransactionFinality(failed);
        expect((await store.getClaimablePaymentLink('dinner'))?.status).toBe('paying');
        expect(await read()).toHaveLength(0);
        expect(broadcasts).toBe(1);
        sqlite?.close();
        return;
      }
      if (interrupted) {
        const pending = (await store.getWalletApprovalSession(staged.intentId))!.executionResult!;
        interruptedReceipt = {
          ...pending,
          status: 'applying',
          startedAt: new Date().toISOString(),
          blockOrLedger: event.blockOrLedger,
          logIndex: event.logIndex,
          submission: {
            ...authJson.submission,
            status: 'confirmed',
            ledgerOrBlock: event.blockOrLedger,
          },
        };
        await store.updateWalletApprovalSessionExecution(
          staged.intentId,
          interruptedReceipt,
          pending
        );
        await store.updateClaimablePaymentLinkStatus('dinner', {
          expectedStatus: 'paying',
          status: 'claimed',
          claimTxHash: event.txHash,
        });
      }
      if (scenario === 'replaced_pending') {
        const dropped = { ...event, blockHash: 'a'.repeat(64), blockOrLedger: 6400 };
        await store.tombstoneWalletCashflowEvents({
          ...dropped,
          reorgedAtIso: new Date().toISOString(),
        });
        await resumed.onTransferRemoval(dropped);
        expect(
          (await store.getWalletApprovalSession(staged.intentId))?.executionResult?.['status']
        ).toBe('reversed');
      }
      await resumed.onConfirmedTransfer({ ...event, amountMinor: '1' });
      expect(await read()).toHaveLength(status === 'confirmed' ? 1 : 0);
      await Promise.all([resumed.onConfirmedTransfer(event), resumed.onConfirmedTransfer(event)]);
      expect(await read()).toHaveLength(status === 'failed' ? 0 : paying ? 2 : 1);
      if (interrupted) {
        expect(broadcasts).toBe(1);
        const events = await store.listAuditEvents(DEMO_WORKSPACE_ID);
        expect(
          events.filter(
            ({ targetId, category }) =>
              targetId === staged.intentId && category === 'wallet_approval'
          )
        ).toHaveLength(1);
      }
      const code = await store.getOrCreateReferralCode(DEMO_WORKSPACE_ID, 'inviting_customer');
      const referral = () => store.getReferralByCode(code.referralCode);
      if (status === 'submitted') {
        expect(
          (await store.getWalletApprovalSession(staged.intentId))?.executionResult?.['settlement']
        ).toMatchObject({ status: 'paid' });
        expect(
          (await store.getWalletApprovalSession(staged.intentId))?.executionResult?.['status']
        ).toBe('approved');
        await store.claimReferral(code.referralCode, 'cust_ana');
        const settled = await store.findRemittanceSettlement({
          workspaceId: DEMO_WORKSPACE_ID,
          customerId: 'cust_ana',
          txHash: event.txHash,
        });
        expect((await store.qualifyReferral('cust_ana', settled!.settlementId, 250))?.status).toBe(
          'qualified'
        );
        await resumed.onTransferRemoval({ ...event, logIndex: 8 });
        expect(
          (await store.getWalletApprovalSession(staged.intentId))?.executionResult?.['status']
        ).toBe('approved');
        if (interruptedReceipt)
          await store.updateWalletApprovalSessionExecution(staged.intentId, interruptedReceipt);
        await store.tombstoneWalletCashflowEvents({
          ...event,
          reorgedAtIso: new Date().toISOString(),
        });
        await resumed.onTransferRemoval(event);
        expect(
          (await store.getWalletApprovalSession(staged.intentId))?.executionResult?.['status']
        ).toBe('reversed');
      }

      const projection = (await (await readStatus()).json()) as { status: string };
      expect(projection.status).toBe(
        status === 'failed' ? 'failed' : status === 'submitted' ? 'reversed' : 'approved'
      );
      expect(JSON.stringify(projection)).not.toMatch(
        /txHash|token|assertion|account|sessionId|metadata|intentHash|submission/i
      );
      if (paying) {
        const request = () => store.getClaimablePaymentLink('dinner');
        const receipt = () =>
          store.getRemittanceSettlementByIdempotencyKey('approval:' + staged.intentId);
        expect((await receipt())?.status).toBe('reversed');
        expect((await referral())?.status).toBe('reversed');
        expect(await request()).toMatchObject({ status: 'reversed', claimTxHash: event.txHash });
        await resumed.onConfirmedTransfer(event);
        expect((await request())?.status).toBe('reversed');
        const first = { ...event, blockOrLedger: 6500, blockHash: 'a'.repeat(64) };
        await resumed.onConfirmedTransfer(first);
        expect((await referral())?.status).toBe('qualified');
        expect(await request()).toMatchObject({
          status: 'claimed',
          claimTxHash: event.txHash,
          claimedByCustomerId: 'cust_ana',
        });
        expect(await (await app.request('/pay/dinner?lang=es')).text()).toContain(
          'Este enlace ya se usó'
        );
        await resumed.onTransferRemoval(event);
        expect((await request())?.status).toBe('claimed');
        expect((await receipt())?.status).toBe('paid');
        const now = new Date();
        const history = async (customerId: string, workspaceId: string) =>
          (await walletActivity({ store, wallet: { customerId, workspaceId }, now }))?.activity;
        const reference = (await receipt())!.referenceCode;
        const paid = { kind: 'request', status: 'completed', reference };
        expect(await history('cust_ana', DEMO_WORKSPACE_ID)).toMatchObject([
          { ...paid, flow: 'out', receiptUrl: '/v1/wallet/receipts/' + reference + '.png' },
        ]);
        const [received, ...others] = (await history('requester', 'requester_space'))!;
        expect(received).toMatchObject({ ...paid, flow: 'in' });
        expect(received!.receiptUrl).toBeUndefined();
        expect(others).toEqual([]);
        const hmacSecret = crypto.randomUUID();
        const api = createApiApp({ store, hmacSecret, liveRpc: false, now: () => now });
        const push = async (...rows: object[]) => {
          const body = JSON.stringify(rows);
          const signature = await signHmacPayload(
            body,
            hmacSecret,
            Math.floor(now.getTime() / 1000)
          );
          const response = await api.request('/v1/webhooks/stellar-events', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              [HARNESS_SIGNATURE_HEADER]: signature.header,
            },
            body,
          });
          expect(response.status).toBe(200);
        };
        const original = { ...first, ledger: first.blockOrLedger };
        const replacement = { ...original, blockHash: 'b'.repeat(64) };
        const execution = async () =>
          (await store.getWalletApprovalSession(staged.intentId))?.executionResult;
        await push(original);
        await push(remove(original), replacement);
        expect(await execution()).toMatchObject({
          status: 'approved',
          logIndex: replacement.logIndex,
          blockHash: replacement.blockHash,
        });
        await push(original, remove(original));
        expect((await receipt())?.status).toBe('paid');
        expect((await request())?.status).toBe('claimed');
        const changed = { ...original, blockHash: 'c'.repeat(64), amountMinor: '15000000' };
        await push(remove(replacement), changed);
        expect(await execution()).toMatchObject({ status: 'reversed' });
        expect((await receipt())?.status).toBe('reversed');
        expect((await request())?.status).toBe('reversed');
        const restored = { ...original, blockHash: 'd'.repeat(64), logIndex: 7, ledger: 6501 };
        await push(restored, remove(changed));
        expect(await execution()).toMatchObject({
          status: 'approved',
          blockHash: restored.blockHash,
          blockOrLedger: 6501,
          logIndex: 7,
          submission: { ledgerOrBlock: 6501 },
        });
        expect((await request())?.status).toBe('claimed');
        const inferred = {
          network: event.network,
          txHash: event.txHash,
          logIndex: restored.logIndex,
        };
        await store.tombstoneWalletCashflowEvents({ ...inferred, reorgedAtIso: now.toISOString() });
        const recovered = { ...restored, ledger: 6502, blockHash: 'e'.repeat(64) };
        await push(recovered);
        expect(await execution()).toMatchObject({
          status: 'approved',
          blockHash: recovered.blockHash,
          blockOrLedger: 6502,
        });
        await resumed.onTransferRemoval(inferred);
        expect((await request())?.status).toBe('claimed');
        await push(remove(recovered));
        expect((await receipt())?.status).toBe('reversed');
        expect((await request())?.status).toBe('reversed');
      }
      const replayRes = await app.request(`/v1/approvals/${staged.intentId}/authorize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          token: staged.token,
          customerId: 'cust_ana',
          decision: 'approved',
          passkeyProof: {
            credentialId: 'cred_ana_passkey',
            ...signed,
          },
        }),
      });
      expect(replayRes.status).toBe(409);
      sqlite?.close();
    }
  );

  async function openPayment(input: {
    readonly store: HarnessStore;
    readonly rpcFetch?: typeof fetch;
    readonly relayFetch: typeof fetch;
    readonly now?: () => Date;
    readonly diditClient?: DiditKycClient;
  }) {
    const { store, rpcFetch = TEST_CHAIN_RPC_FETCH, relayFetch, now, diditClient } = input;
    const stellarAdapter = createStellarWalletAdapter({
      fetchImpl: rpcFetch,
      relayerProxy: createOpenZeppelinChannelsRelayerProxy({
        baseUrl: 'https://relay.example',
        apiKey: 'testing',
        fetchImpl: relayFetch,
      }),
    });
    const secret = crypto.randomUUID();
    const app = createWalletApprovalApp({
      store,
      stellarAdapter,
      now,
      diditClient,
      sessionSecret: () => secret,
      rpId: 'approve.pasillo.app',
    });
    const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const credentialId = bytesToBase64Url(new TextEncoder().encode('cred_retry_payment'));
    const post = (path: string, body: object) =>
      app.request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
        body: JSON.stringify(body),
      });
    const registered = await post('/v1/accounts/register', {
      customerId: 'cust_retry',
      family: 'stellar',
      network: 'stellar-testnet',
      passkey: {
        credentialId,
        publicKeySpkiBase64Url: bytesToBase64Url(
          new Uint8Array(await crypto.subtle.exportKey('spki', keys.publicKey))
        ),
        rpId: 'approve.pasillo.app',
        counter: 0,
      },
    });
    expect(registered.status).toBe(201);
    const wallet = (await store.getCustomerWallet('cust_retry'))!;
    const at = now?.().getTime() ?? Date.now();
    const intent: CanonicalTransferIntent = {
      intentId: 'wint_retry_1',
      customerId: 'cust_retry',
      lane: 'customer_self_custody',
      actionKind: 'p2p_fiat_transfer',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: wallet.stellarAddress,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      beneficiaryId: 'ben_dinner',
      amountMinor: '250000000',
      feeMinor: '0',
      displayCurrency: 'USD',
      displayAmountCents: 2_500,
      displayFeeCents: 0,
      nonce: 'retry_nonce_1',
      expiresAt: new Date(at + 300_000).toISOString(),
      createdAt: new Date(at).toISOString(),
    };
    await store.upsertCustomerWallet({
      ...wallet,
      customerId: 'requester',
      workspaceId: 'requester_space',
      stellarAddress: intent.recipientAddress,
      stellarDeployed: true,
      passkeyCredentialId: 'recipient',
    });
    await store.saveClaimablePaymentLink({
      id: 'dinner',
      senderCustomerId: 'requester',
      workspaceId: 'requester_space',
      kind: 'payment_request',
      claimCodeHash: 'hash',
      amountCents: intent.displayAmountCents,
      currency: intent.displayCurrency,
      assetCode: intent.asset,
      status: 'open',
      expiresAt: intent.expiresAt,
    });
    const staged = await post('/v1/approvals/intents', {
      customerId: 'cust_retry',
      sessionKind: 'payment_request',
      actionMetadata: { mode: 'pay', requestId: 'dinner' },
      recipientDisplayName: 'Maya',
      bankDisplayName: 'Pasillo',
      destinationCity: 'Quito',
      ...(await prepareTestTransfer(intent)),
    });
    expect(staged.status).toBe(201);
    const { token } = (await staged.json()) as { token: string };
    const link = `/approve/${intent.intentId}?token=${encodeURIComponent(token)}`;
    const opened = await app.request(link);
    expect(opened.status).toBe(200);
    const cookie = opened.headers.get('set-cookie')!.split(';')[0]!;
    const html = await opened.text();

    const nodes = new Map<string, RichFakeDomElement>();
    const node = (id: string) => {
      if (!nodes.has(id)) nodes.set(id, makeRichFakeDomElement());
      return nodes.get(id)!;
    };
    const challenges: string[] = [];
    const posted: string[] = [];
    let signCount = 0;
    new Function(
      'window',
      'document',
      'navigator',
      'fetch',
      html.match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? ''
    )(
      Object.assign(new EventTarget(), {
        PublicKeyCredential: FakePublicKeyCredential,
        location: { search: link.slice(link.indexOf('?')), origin: 'https://approve.pasillo.app' },
      }),
      { getElementById: node },
      {
        credentials: {
          async get(options: { publicKey: { challenge: Uint8Array } }) {
            const challenge = bytesToBase64Url(options.publicKey.challenge);
            challenges.push(challenge);
            const signed = await signPasskeyAssertion({
              privateKey: keys.privateKey,
              challenge,
              origin: 'https://approve.pasillo.app',
              rpId: 'approve.pasillo.app',
              signCount: ++signCount,
              format: 'der',
            });
            return {
              rawId: decodeBase64UrlToBuffer(credentialId),
              response: {
                clientDataJSON: decodeBase64UrlToBuffer(signed.clientDataJSONBase64Url),
                authenticatorData: decodeBase64UrlToBuffer(signed.authenticatorDataBase64Url),
                signature: decodeBase64UrlToBuffer(signed.signatureBase64Url),
              },
            };
          },
        },
      },
      (path: string, init?: RequestInit) => {
        if (init?.method === 'POST') posted.push(String(init.body));
        return app.request(path, init);
      }
    );
    return {
      intent,
      node,
      challenges,
      posted,
      approve: () => node('approve-btn').handlers['click']!(),
      reopen: () => app.request(link),
      send: (body: string) => post(`/v1/approvals/${intent.intentId}/authorize`, JSON.parse(body)),
      status: async () =>
        (
          (await (
            await app.request(`/v1/ceremonies/${intent.intentId}/status`, { headers: { cookie } })
          ).json()) as { status: string }
        ).status,
      request: async () => (await store.getClaimablePaymentLink('dinner'))?.status,
      spent: () => store.walletSpendSince('cust_retry', new Date(0).toISOString()),
    };
  }

  const relayAccepts = (hash: string) =>
    Response.json({ success: true, data: { hash, status: 'pending', transactionId: 'oz_1' } });

  test.each([
    ['memory', 'the network cannot be reached'],
    ['sqlite', 'the network cannot be reached'],
    ['memory', 'the network refuses it'],
    ['memory', 'the relayer is full'],
    ['sqlite', 'the relayer is full'],
  ] as const)(
    'a payment that never left can be approved again on the same link (%s, %s)',
    async (backend, cause) => {
      const sqlite = backend === 'sqlite' ? createSqliteHarnessStore() : undefined;
      let failing = true;
      const relayed: { func: string; auth: string[] }[] = [];
      const payment = await openPayment({
        store: sqlite ?? createMemoryHarnessStore(),
        rpcFetch: (async (url, init) => {
          const enforced = JSON.parse(String(init?.body)).params?.authMode === 'enforce';
          if (failing && enforced && cause === 'the network cannot be reached')
            throw new TypeError('network down');
          if (failing && enforced && cause === 'the network refuses it')
            return Response.json({
              jsonrpc: '2.0',
              id: 1,
              result: { error: 'Insufficient balance' },
            });
          return TEST_CHAIN_RPC_FETCH(url, init);
        }) as typeof fetch,
        relayFetch: (async (_url, init) => {
          const { params } = JSON.parse(String(init?.body));
          relayed.push(params);
          return failing
            ? Response.json(
                {
                  success: false,
                  data: { code: 'POOL_CAPACITY', details: {} },
                  error: 'Too many transactions queued. Please try again later',
                },
                { status: 503 }
              )
            : relayAccepts('c'.repeat(64));
        }) as typeof fetch,
      });

      await payment.approve();
      expect(payment.node('error-box').textContent).toStartWith('No se envió nada.');
      expect(payment.node('error-box').textContent).toContain('confirmar otra vez');
      expect(payment.node('approve-btn').disabled).toBeFalse();
      expect(payment.node('ceremony-actions').hidden).toBeFalse();
      expect(await payment.status()).toBe('pending');
      expect(await payment.request()).toBe('open');
      expect(await payment.spent()).toBe(0);
      expect((await payment.reopen()).status).toBe(200);

      failing = false;
      const refused = relayed.length;
      expect((await payment.send(payment.posted[0]!)).status).toBe(401);
      expect(relayed).toHaveLength(refused);

      await payment.approve();
      expect(payment.challenges).toHaveLength(2);
      expect(payment.challenges[1]).not.toBe(payment.challenges[0]!);
      expect(relayed).toHaveLength(refused + 1);
      expect(await payment.status()).toBe('submitted');
      expect(await payment.request()).toBe('paying');
      expect(await payment.spent()).toBe(payment.intent.displayAmountCents);
      expect(payment.node('error-box').hidden).toBeTrue();
      const networkNonces = relayed.map(({ auth }) => {
        const { credentials } = xdr.SorobanAuthorizationEntry.fromXdr(auth[0]!, 'base64');
        if (credentials.type !== 'sorobanCredentialsAddress') throw new Error('Unexpected signer');
        return credentials.address.nonce.toString();
      });
      expect(new Set(networkNonces).size).toBe(1);

      expect((await payment.send(payment.posted[1]!)).status).toBe(409);
      expect(relayed).toHaveLength(refused + 1);
      sqlite?.close();
    }
  );

  test('a payment whose result is unknown is never offered again, and its link says so', async () => {
    let sent = 0;
    const payment = await openPayment({
      store: createMemoryHarnessStore(),
      relayFetch: (async () => {
        sent++;
        throw new DOMException('response lost', 'TimeoutError');
      }) as unknown as typeof fetch,
    });
    await payment.approve();
    expect(payment.node('ceremony-actions').hidden).toBeTrue();
    expect(payment.node('status-box').textContent).toContain('Estamos revisando');
    expect(payment.node('status-box').textContent).toContain('No la repitas');

    const reopened = await payment.reopen();
    expect(reopened.status).toBe(409);
    const text = stripTagsAndAssets(await reopened.text());
    expect(text).toContain('Estamos revisando');
    expect(text).not.toContain('Pide un nuevo enlace');
    expect((await payment.send(payment.posted[0]!)).status).toBe(409);
    expect(await payment.request()).toBe('paying');
    expect(sent).toBe(1);
  });

  test('a payment whose safety check could not run is not called blocked, and can be approved again', async () => {
    let down = true;
    let sent = 0;
    const payment = await openPayment({
      store: createMemoryHarnessStore(),
      diditClient: {
        ...createDiditKycClient({}),
        async screenTransaction({ transactionId }) {
          if (down) throw new Error('screening is down');
          const screenedAt = new Date().toISOString();
          return { transactionId, status: 'APPROVED', score: 0, ruleRuns: [], screenedAt };
        },
      },
      relayFetch: (async () => {
        sent++;
        return relayAccepts('d'.repeat(64));
      }) as unknown as typeof fetch,
    });
    await payment.approve();
    expect(payment.node('error-box').textContent).toBe(
      'No se envió nada. Puedes confirmar otra vez.'
    );
    expect(await payment.status()).toBe('pending');
    expect(sent).toBe(0);

    down = false;
    await payment.approve();
    expect(await payment.status()).toBe('submitted');
    expect(sent).toBe(1);
  });

  test('a failed payment is not offered again once its link has expired', async () => {
    let at = Date.now();
    const payment = await openPayment({
      store: createMemoryHarnessStore(),
      now: () => new Date(at),
      rpcFetch: (async (url, init) => {
        if (JSON.parse(String(init?.body)).params?.authMode === 'enforce') {
          at += 10 * 60_000;
          throw new TypeError('network down');
        }
        return TEST_CHAIN_RPC_FETCH(url, init);
      }) as typeof fetch,
      relayFetch: (async () => {
        throw new Error('Unexpected broadcast');
      }) as unknown as typeof fetch,
    });
    await payment.approve();
    expect(payment.node('error-box').textContent).toStartWith('No se envió nada');
    expect(payment.node('error-box').textContent).toContain('Pide uno nuevo en WhatsApp');
    expect(payment.node('ceremony-actions').hidden).toBeTrue();
    const text = stripTagsAndAssets(await (await payment.reopen()).text());
    expect(text).toContain('No se envió nada');
    expect(await payment.request()).toBe('open');
  });

  test('verifies browser ASN.1 DER P-256 signatures, exposes sorobanAuthDigestChallenge and unregistered state, and consumes rejected intents', async () => {
    const stellarAdapter = createTestStellarAdapter();
    const app = createWalletApprovalApp({
      stellarAdapter,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
    });

    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );

    const unregisteredIntent: CanonicalTransferIntent = {
      intentId: 'wint_first_time_1',
      customerId: 'cust_unregistered',
      lane: 'customer_self_custody',
      actionKind: 'p2p_fiat_transfer',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      beneficiaryId: 'ben_first',
      amountMinor: '1000000000',
      feeMinor: '0',
      displayCurrency: 'USD',
      displayAmountCents: 10_000,
      displayFeeCents: 0,
      nonce: 'first_nonce_1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    };
    const { prepared: unregisteredPrepared, simulation: unregisteredSim } =
      await prepareTestTransfer(unregisteredIntent);
    expect(
      (
        await stellarAdapter.simulateTransaction({
          prepared: {
            ...unregisteredPrepared,
            unsignedPayload: JSON.stringify({
              scheme: 'preimage-v1',
              authDigestHex: 'ab'.repeat(32),
            }),
          },
        })
      ).ok
    ).toBe(false);
    const other = await prepareTestTransfer({
      ...unregisteredIntent,
      recipientAddress: Keypair.random().publicKey(),
    });
    const mismatched = await stellarAdapter.simulateTransaction({
      prepared: {
        ...unregisteredPrepared,
        unsignedPayload: JSON.stringify({
          ...JSON.parse(unregisteredPrepared.unsignedPayload),
          hostFunctionXdr: JSON.parse(other.prepared.unsignedPayload).hostFunctionXdr,
        }),
      },
    });
    expect(mismatched.ok).toBe(false);

    const corrupted = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_unregistered',
        recipientDisplayName: 'Test',
        bankDisplayName: 'Pasillo',
        prepared: { ...unregisteredPrepared, unsignedPayload: '{}' },
        simulation: unregisteredSim,
      }),
    });
    expect(corrupted.status).toBe(422);
    expect(await corrupted.json()).toMatchObject({ code: 'SIMULATION_FAILED' });

    const unavailable = createWalletApprovalApp({
      stellarAdapter: createStellarWalletAdapter({
        fetchImpl: Object.assign(async () => new Response(null, { status: 503 }), {
          preconnect: () => {},
        }),
      }),
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
    });
    const down = await unavailable.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_unregistered',
        recipientDisplayName: 'Test',
        bankDisplayName: 'Pasillo',
        prepared: unregisteredPrepared,
        simulation: unregisteredSim,
      }),
    });
    expect(down.status).toBe(503);
    expect(await down.json()).toMatchObject({ code: 'SIMULATION_UNAVAILABLE' });

    const stageUnregisteredRes = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_unregistered',
        recipientDisplayName: 'Carlos',
        bankDisplayName: 'Deuna',
        destinationCity: 'Guayaquil, Ecuador',
        prepared: unregisteredPrepared,
        simulation: unregisteredSim,
      }),
    });
    expect(stageUnregisteredRes.status).toBe(201);
    const stagedUnregistered = (await stageUnregisteredRes.json()) as {
      intentId: string;
      token: string;
    };

    const prepareUnregisteredRes = await app.request(
      `/v1/approvals/${stagedUnregistered.intentId}/prepare?token=${encodeURIComponent(stagedUnregistered.token)}`
    );
    expect(prepareUnregisteredRes.status).toBe(200);
    const preparedUnregistered = (await prepareUnregisteredRes.json()) as {
      hasRegisteredPasskey: boolean;
      allowCredentials: unknown[];
      sorobanAuthDigestChallenge?: string;
    };
    expect(preparedUnregistered.hasRegisteredPasskey).toBe(false);
    expect(preparedUnregistered.allowCredentials).toEqual([]);
    expect(preparedUnregistered.sorobanAuthDigestChallenge).toBe(
      JSON.parse(unregisteredPrepared.unsignedPayload).authDigestBase64Url
    );

    const rejectRes = await app.request(`/v1/approvals/${stagedUnregistered.intentId}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: stagedUnregistered.token,
        customerId: 'cust_unregistered',
        decision: 'rejected',
      }),
    });
    expect(rejectRes.status).toBe(200);
    expect(await rejectRes.json()).toEqual({
      ok: true,
      status: 'rejected',
      intentId: stagedUnregistered.intentId,
    });

    const afterRejectPrepare = await app.request(
      `/v1/approvals/${stagedUnregistered.intentId}/prepare?token=${encodeURIComponent(stagedUnregistered.token)}`
    );
    expect(afterRejectPrepare.status).toBe(409);

    const regRes = await app.request('/v1/accounts/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_der',
        family: 'stellar',
        network: 'stellar-testnet',
        passkey: {
          credentialId: 'cred_der_passkey',
          publicKeySpkiBase64Url: spki,
          rpId: 'approve.pasillo.app',
          counter: 0,
        },
      }),
    });
    expect(regRes.status).toBe(201);
    const { account } = (await regRes.json()) as {
      account: { address: string; codeHashOrWasmHash: string };
    };

    const derIntent: CanonicalTransferIntent = {
      intentId: 'wint_der_200',
      customerId: 'cust_der',
      lane: 'customer_self_custody',
      actionKind: 'p2p_fiat_transfer',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: account.address,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      beneficiaryId: 'ben_der',
      amountMinor: '2000000000',
      feeMinor: '0',
      displayCurrency: 'USD',
      displayAmountCents: 20_000,
      displayFeeCents: 0,
      nonce: 'der_nonce_1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    };
    const derPrepared = await stellarAdapter.prepareTransaction({
      account: {
        accountId: 'swa_der',
        customerId: 'cust_der',
        lane: 'customer_self_custody',
        family: 'stellar',
        network: 'stellar-testnet',
        address: account.address,
        contractVersion: 'oz-stellar-accounts@0.8.0',
        codeHashOrWasmHash: account.codeHashOrWasmHash,
        primaryPasskeyId: 'cred_der_passkey',
        recoveryGuardianIds: [],
        deployed: true,
        createdAt: new Date().toISOString(),
      },
      intent: derIntent,
    });
    const derSim = await stellarAdapter.simulateTransaction({ prepared: derPrepared });

    const jargonStageRes = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_der',
        recipientDisplayName: 'USDC Vault',
        bankDisplayName: 'MoneyGram Access',
        destinationCity: 'Quito, Ecuador',
        prepared: derPrepared,
        simulation: derSim,
      }),
    });
    expect(jargonStageRes.status).toBe(400);

    const derStageRes = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_der',
        recipientDisplayName: 'María',
        bankDisplayName: 'MoneyGram Access',
        destinationCity: 'Quito, Ecuador',
        prepared: derPrepared,
        simulation: derSim,
      }),
    });
    expect(derStageRes.status).toBe(201);
    const stagedDer = (await derStageRes.json()) as {
      intentId: string;
      token: string;
      intentHash: string;
    };

    const derPrepareRes = await app.request(
      `/v1/approvals/${stagedDer.intentId}/prepare?token=${encodeURIComponent(stagedDer.token)}`
    );
    expect(derPrepareRes.status).toBe(200);
    const derPreparedPayload = (await derPrepareRes.json()) as {
      webAuthnChallenge: string;
      sorobanAuthDigestChallenge?: string;
    };
    expect(derPreparedPayload.webAuthnChallenge).toBe(
      derPreparedPayload.sorobanAuthDigestChallenge ?? ''
    );

    const wrongChallengeSigned = await signPasskeyAssertion({
      privateKey: kp.privateKey,
      challenge: bytesToBase64Url(new TextEncoder().encode(stagedDer.intentHash)),
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 1,
      format: 'der',
    });
    const wrongChallengeRes = await app.request(`/v1/approvals/${stagedDer.intentId}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: stagedDer.token,
        customerId: 'cust_der',
        decision: 'approved',
        passkeyProof: {
          credentialId: 'cred_der_passkey',
          ...wrongChallengeSigned,
        },
      }),
    });
    expect(wrongChallengeRes.status).toBe(401);

    const derSigned = await signPasskeyAssertion({
      privateKey: kp.privateKey,
      challenge: derPreparedPayload.webAuthnChallenge,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 2,
      format: 'der',
    });

    const derAuthRes = await app.request(`/v1/approvals/${stagedDer.intentId}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: stagedDer.token,
        customerId: 'cust_der',
        decision: 'approved',
        passkeyProof: {
          credentialId: 'cred_der_passkey',
          ...derSigned,
        },
      }),
    });
    expect(derAuthRes.status).toBe(200);
    const derAuthJson = (await derAuthRes.json()) as {
      ok: boolean;
      status: string;
      submission: { status: string };
    };
    expect(derAuthJson.ok).toBe(true);
    expect(derAuthJson.status).toBe('approved');
    expect(derAuthJson.submission.status).toBe('confirmed');
  });

  test('completes one-tap passkey onboarding, persists the verified wallet in HarnessStore, and sends pure-fiat Spanish WhatsApp welcome', async () => {
    const store = createMemoryHarnessStore();
    const sentReceipts: Array<{ to: string; body: string }> = [];
    const app = createWalletApprovalApp({
      store,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      whatsappConfig: {
        whatsappAccessToken: 'wa_test_token',
        whatsappPhoneNumberId: '100200300',
      },
      sendWhatsAppReceiptImpl: async (input) => {
        sentReceipts.push({ to: input.to, body: input.body });
        return {
          ok: true,
          status: 200,
          messageId: 'wamid.welcome.1',
          responseBody: { messages: [{ id: 'wamid.welcome.1' }] },
        };
      },
    });

    const createSessionRes = await app.request('/v1/onboarding/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_onboard_1',
        workspaceId: DEMO_WORKSPACE_ID,
        whatsappUserId: '593991112233',
        displayName: 'Sofía',
        ttlSeconds: 600,
      }),
    });
    expect(createSessionRes.status).toBe(201);
    const sessionJson = (await createSessionRes.json()) as {
      ok: boolean;
      sessionId: string;
      token: string;
      onboardingUrl: string;
      expiresAt: string;
    };
    expect(sessionJson.ok).toBe(true);
    expect(sessionJson.onboardingUrl).toBe(
      `https://approve.pasillo.app/onboard/${sessionJson.sessionId}?token=${encodeURIComponent(sessionJson.token)}`
    );

    const pageRes = await app.request(
      `/onboard/${sessionJson.sessionId}?token=${encodeURIComponent(sessionJson.token)}`
    );
    expect(pageRes.status).toBe(200);
    expect(pageRes.headers.get('x-robots-tag')).toContain('noindex');
    expect(pageRes.headers.get('x-frame-options')).toBe('DENY');
    expect(pageRes.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    const html = await pageRes.text();
    expect(html).toContain('Pasillo · Crear cuenta');
    expect(html).toContain('navigator.credentials.create');
    expect(html).toContain("userVerification: 'required'");
    expect(html).toContain("residentKey: 'required'");
    expect(html).toContain('alg: -7');
    expect(html).toContain('/complete');
    expect(() => assertFiatCustomerCopy(stripTagsAndAssets(html))).not.toThrow();
    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    expect(scriptMatch?.[1]).toBeDefined();
    expect(() => new Function(scriptMatch?.[1] ?? '')).not.toThrow();

    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );

    const enrolled = await browserRegistration(html, {
      token: sessionJson.token,
      passkey: {
        credentialId: bytesToBase64Url(new TextEncoder().encode('cred_sofia_onboard')),
        publicKeySpkiBase64Url: spki,
        rpId: 'approve.pasillo.app',
      },
    });
    const invalidRegistration = JSON.parse(enrolled);
    invalidRegistration.registration.clientDataJSON = bytesToBase64Url(
      new TextEncoder().encode(
        JSON.stringify({
          type: 'webauthn.create',
          challenge: 'unrelated',
          origin: 'https://approve.pasillo.app',
        })
      )
    );
    const wrong = await app.request(`/v1/onboarding/${sessionJson.sessionId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(invalidRegistration),
    });
    expect(wrong.status).toBe(401);
    expect(await store.getCustomerWallet('cust_onboard_1')).toBeNull();
    const completeRes = await app.request(`/v1/onboarding/${sessionJson.sessionId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: enrolled,
    });
    expect(completeRes.status).toBe(200);
    const completed = (await completeRes.json()) as {
      ok: boolean;
      wallet: {
        customerId: string;
        whatsappUserId: string | null;
        stellarAddress: string;
        arcAddress: string;
        passkeyCredentialId: string;
      };
      deployment: { deployed: boolean };
    };
    expect(completed.ok).toBe(true);
    expect(completed.wallet.customerId).toBe('cust_onboard_1');
    expect(completed.wallet.whatsappUserId).toBe('593991112233');
    expect(completed.wallet.stellarAddress).toStartWith('C');
    expect(completed.wallet.arcAddress).toBe('');
    expect(completed.wallet.passkeyCredentialId).toBe(
      bytesToBase64Url(new TextEncoder().encode('cred_sofia_onboard'))
    );

    const persisted = await store.getCustomerWallet('cust_onboard_1');
    expect(persisted).not.toBeNull();
    expect(persisted?.stellarAddress).toBe(completed.wallet.stellarAddress);
    expect(persisted?.arcAddress).toBe(completed.wallet.arcAddress);
    expect(await store.getCustomerWalletByWhatsApp('593991112233')).not.toBeNull();

    expect(sentReceipts).toHaveLength(1);
    expect(sentReceipts[0]?.to).toBe('593991112233');
    expect(sentReceipts[0]?.body).toContain('Sofía');
    expect(() => assertFiatCustomerCopy(sentReceipts[0]?.body ?? '')).not.toThrow();

    const replayRes = await app.request(`/v1/onboarding/${sessionJson.sessionId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: enrolled,
    });
    expect(replayRes.status).toBe(409);
    const used = await app.request(
      `/onboard/${sessionJson.sessionId}?token=${encodeURIComponent(sessionJson.token)}&lang=es`
    );
    expect(await used.text()).toContain('Este enlace ya se usó');
  });

  test('survives Worker restart across two createWalletApprovalApp instances sharing HarnessStore', async () => {
    const store = createMemoryHarnessStore();
    const prepAdapter = createTestStellarAdapter();
    const appBeforeRestart = createWalletApprovalApp({
      store,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
    });

    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );

    const regRes = await appBeforeRestart.request('/v1/accounts/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_restart_1',
        family: 'stellar',
        network: 'stellar-testnet',
        passkey: {
          credentialId: 'cred_restart_1',
          publicKeySpkiBase64Url: spki,
          rpId: 'approve.pasillo.app',
          counter: 0,
        },
      }),
    });
    expect(regRes.status).toBe(201);
    const { account } = (await regRes.json()) as {
      account: { address: string; codeHashOrWasmHash: string };
    };

    const intent: CanonicalTransferIntent = {
      intentId: 'wint_restart_survive_1',
      customerId: 'cust_restart_1',
      lane: 'customer_self_custody',
      actionKind: 'p2p_fiat_transfer',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: account.address,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      beneficiaryId: 'ben_restart',
      amountMinor: '1500000000',
      feeMinor: '0',
      displayCurrency: 'USD',
      displayAmountCents: 15_000,
      displayFeeCents: 0,
      nonce: 'restart_nonce_1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    };
    const prepared = await prepAdapter.prepareTransaction({
      account: {
        accountId: 'swa_restart',
        customerId: 'cust_restart_1',
        lane: 'customer_self_custody',
        family: 'stellar',
        network: 'stellar-testnet',
        address: account.address,
        contractVersion: 'oz-stellar-accounts@0.8.0',
        codeHashOrWasmHash: account.codeHashOrWasmHash,
        primaryPasskeyId: 'cred_restart_1',
        recoveryGuardianIds: [],
        deployed: true,
        createdAt: new Date().toISOString(),
      },
      intent,
    });
    const simulation = await prepAdapter.simulateTransaction({ prepared });

    const stageRes = await appBeforeRestart.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_restart_1',
        recipientDisplayName: 'Lucía',
        bankDisplayName: 'MoneyGram Access',
        destinationCity: 'Quito, Ecuador',
        prepared,
        simulation,
      }),
    });
    expect(stageRes.status).toBe(201);
    const staged = (await stageRes.json()) as { intentId: string; token: string };

    const appAfterRestart = createWalletApprovalApp({
      store,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
    });

    const prepRes = await appAfterRestart.request(
      `/v1/approvals/${staged.intentId}/prepare?token=${encodeURIComponent(staged.token)}`
    );
    expect(prepRes.status).toBe(200);
    const prepJson = (await prepRes.json()) as {
      webAuthnChallenge: string;
      hasRegisteredPasskey: boolean;
      allowCredentials: Array<{ id: string }>;
    };
    expect(prepJson.hasRegisteredPasskey).toBe(true);
    expect(prepJson.allowCredentials[0]?.id).toBe('cred_restart_1');

    const signed = await signPasskeyAssertion({
      privateKey: kp.privateKey,
      challenge: prepJson.webAuthnChallenge,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 3,
      format: 'der',
    });

    const authRes = await appAfterRestart.request(`/v1/approvals/${staged.intentId}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: staged.token,
        customerId: 'cust_restart_1',
        decision: 'approved',
        passkeyProof: {
          credentialId: 'cred_restart_1',
          ...signed,
        },
      }),
    });
    expect(authRes.status).toBe(200);
    const authJson = (await authRes.json()) as {
      ok: boolean;
      status: string;
      submission: { status: string };
    };
    expect(authJson.ok).toBe(true);
    expect(authJson.status).toBe('approved');
    expect(authJson.submission.status).toBe('confirmed');

    const updatedWallet = await store.getCustomerWallet('cust_restart_1');
    expect(updatedWallet?.passkeyCounter).toBe(3);

    const replayBeforeRestart = await appBeforeRestart.request(
      `/v1/approvals/${staged.intentId}/authorize`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          token: staged.token,
          customerId: 'cust_restart_1',
          decision: 'approved',
          passkeyProof: {
            credentialId: 'cred_restart_1',
            ...signed,
          },
        }),
      }
    );
    expect(replayBeforeRestart.status).toBe(409);
  });

  test.each([
    'stable',
    'busy relayer',
    'price change',
    'redelivered allowance',
    'lost allowance',
    'lost burn',
  ] as const)(
    'waits for mint and settlement before approving a two-step conversion with %s',
    async (scenario) => {
      const store = createMemoryHarnessStore();
      await store.seedDemoWorkspace();
      const hmacSecret = 'pasillo-fx-approval-hmac-secret-32-chars!!';
      const evmAdapter = createTestArcAdapter();
      const fxApp = new Hono<{ Bindings: FxWorkerEnv }>();
      const mintHash = '0x' + 'ab'.repeat(32);
      const tradeHash = '0x' + 'cd'.repeat(32);
      let priceMoved = true;
      let freshPrices = 0;
      let replayAllowance: (() => Promise<void>) | undefined;
      let mints = 0;
      const fxRoutes = mountFxRoutes(fxApp, {
        onConfirmed: (input) => approvalRoutes.onConversionReceipt(input, false),
        onReversed: (input) => approvalRoutes.onConversionReceipt(input, true),
        bridgeAdapter: {
          async submitBurn(input) {
            if (!input.existingTxHash) throw new Error('No signed burn');
            return { txHash: input.existingTxHash, status: 'submitted' };
          },
          async fetchAttestation() {
            return { attestationHash: '0x' + '1'.repeat(64), cctpNonce: '42' };
          },
          async mintDestination() {
            mints++;
            return { txHash: mintHash, status: 'submitted' };
          },
          async unwindToSource() {
            throw new Error('No unwind configured');
          },
        },
        store,
        chainId: 5042002,
        hmacSecret,
        dexApiUrl: 'https://dex.arc.test',
        fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url.endsWith('/quote')) {
            const body = JSON.parse(String(init?.body ?? '{}')) as { fromAmount?: string };
            const amt = Number.parseFloat(body.fromAmount ?? '200');
            if (!priceMoved && freshPrices++ > 0) {
              if (scenario === 'price change') priceMoved = true;
              const replay = replayAllowance;
              replayAllowance = undefined;
              await replay?.();
            }
            const out = (amt * (priceMoved ? 0.88 : 0.92)).toFixed(2);
            return Response.json({
              quoteId: 'sfx_q_dex_cctp_test',
              toAmount: out,
              minAmountOut: (amt * (priceMoved ? 0.87 : 0.91)).toFixed(2),
              rate: '0.920000',
              feeAmount: '0.30',
              expiresAt: new Date(Date.now() + 60_000).toISOString(),
            });
          }
          if (url.endsWith('/swap')) {
            return Response.json({
              tradeId: 'dex_t_cctp_test',
              status: 'settled',
              amountOut: '184.00',
              txHash: tradeHash,
            });
          }
          return new Response('not found', { status: 404 });
        }) as typeof fetch,
      });
      const sentReceipts: Array<{ to: string; body: string }> = [];

      const appStage = createWalletApprovalApp({
        evmAdapter,
        store,
        fxService: {
          fetch: (input, init) => {
            const req = input instanceof Request ? input : new Request(input, init);
            return Promise.resolve(fxApp.fetch(req));
          },
        },
        origin: 'https://approve.pasillo.app',
        rpId: 'approve.pasillo.app',
      });

      const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
        'sign',
        'verify',
      ]);
      const spki = bytesToBase64Url(
        new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
      );

      const onboardSessionRes = await appStage.request('/v1/onboarding/sessions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
        body: JSON.stringify({
          customerId: 'cust_cctp_eur',
          workspaceId: DEMO_WORKSPACE_ID,
          whatsappUserId: '593994445566',
          displayName: 'Mateo',
        }),
      });
      const onboardSession = (await onboardSessionRes.json()) as {
        sessionId: string;
        token: string;
      };
      const onboardCompleteRes = await appStage.request(
        `/v1/onboarding/${onboardSession.sessionId}/complete`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: await enrollmentBody(appStage, onboardSession.sessionId, {
            token: onboardSession.token,
            passkey: {
              credentialId: bytesToBase64Url(new TextEncoder().encode('cred_mateo_cctp')),
              publicKeySpkiBase64Url: spki,
              rpId: 'approve.pasillo.app',
            },
          }),
        }
      );
      expect(onboardCompleteRes.status).toBe(200);
      await enableReceipts(store, 'cust_cctp_eur');
      const { wallet } = (await onboardCompleteRes.json()) as {
        wallet: { stellarAddress: string; arcAddress: string };
      };

      const pendingApproval = await store.stageApproval({
        workspaceId: DEMO_WORKSPACE_ID,
        createdByUserId: DEMO_USER_ID,
        actionType: 'wallet.cctp_convert',
        summary: 'Cambiar $200.00 USD a euros en tu cuenta Pasillo',
        amountCents: 20_000,
        currency: 'USD',
        payload: { fromCurrency: 'USD', toCurrency: 'EUR', amountCents: 20_000 },
        sourceChannel: 'whatsapp',
      });

      const prepStellar = createTestStellarAdapter();
      const reviewedSwap = testEurSwap(wallet.arcAddress, 200);
      const intent: CanonicalTransferIntent = {
        intentId: 'wint_cctp_eur_200',
        customerId: 'cust_cctp_eur',
        lane: 'customer_self_custody',
        actionKind: 'cross_chain_cctp_rebalance',
        family: 'stellar',
        network: 'stellar-testnet',
        walletAddress: wallet.stellarAddress,
        asset: 'USDC',
        assetDecimals: 7,
        recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.tokenMessengerMinter,
        beneficiaryId: 'ben_self_eur',
        amountMinor: '2000000000',
        feeMinor: '8000000',
        displayCurrency: 'USD',
        displayAmountCents: 20_000,
        displayFeeCents: 80,
        nonce: await swapNonce('wint_cctp_eur_200', reviewedSwap),
        expiresAt: reviewedSwap.expiresAt,
        createdAt: new Date().toISOString(),
      };

      const preparedCctp = await prepStellar.prepareCctpBurnSteps({
        account: {
          accountId: 'swa_mateo',
          customerId: 'cust_cctp_eur',
          lane: 'customer_self_custody',
          family: 'stellar',
          network: 'stellar-testnet',
          address: wallet.stellarAddress,
          contractVersion: 'oz-stellar-accounts@0.8.0',
          codeHashOrWasmHash: STELLAR_PINNED_CONTRACTS.accountWasmHashV080,
          primaryPasskeyId: bytesToBase64Url(new TextEncoder().encode('cred_mateo_cctp')),
          recoveryGuardianIds: [],
          deployed: true,
          createdAt: new Date().toISOString(),
        },
        intent,
        arcRecipientAddress: wallet.arcAddress,
      });
      const simulation = await prepStellar.simulateTransaction({ prepared: preparedCctp });

      const mismatch = await appStage.request('/v1/approvals/intents', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          customerId: 'cust_cctp_eur',
          workspaceId: DEMO_WORKSPACE_ID,
          sessionKind: 'cctp_convert',
          recipientDisplayName: 'Mateo',
          bankDisplayName: 'Pasillo',
          destinationCity: 'Zona Euro',
          prepared: preparedCctp,
          simulation,
          steps: preparedCctp.steps,
          conversionMetadata: { ...reviewedSwap, minReceiveAmount: '1.00' },
        }),
      });
      expect(await mismatch.json()).toMatchObject({ code: 'QUOTE_MISMATCH' });
      const stageRes = await appStage.request('/v1/approvals/intents', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
        body: JSON.stringify({
          customerId: 'cust_cctp_eur',
          approvalId: pendingApproval.id,
          workspaceId: DEMO_WORKSPACE_ID,
          channelThreadId: '593994445566',
          sessionKind: 'cctp_convert',
          recipientDisplayName: 'tu saldo en euros',
          bankDisplayName: 'Cuenta multimoneda Pasillo',
          destinationCity: 'Zona Euro',
          prepared: {
            intent: preparedCctp.intent,
            intentHash: preparedCctp.intentHash,
            unsignedPayload: preparedCctp.unsignedPayload,
            payloadEncoding: preparedCctp.payloadEncoding,
            sponsorMode: preparedCctp.sponsorMode,
          },
          simulation,
          steps: preparedCctp.steps,
          conversionMetadata: reviewedSwap,
        }),
      });
      expect(stageRes.status).toBe(201);
      const staged = (await stageRes.json()) as { intentId: string; token: string };

      const appAuthorize = new Hono<{ Bindings: WalletApprovalEnv }>();
      const relayer = createTestStellarRelayer();
      const envelopes: ReturnType<typeof stellarEnvelope>[] = [];
      let broadcasts = 0;
      let busy = scenario === 'busy relayer';
      const lostStep = scenario === 'lost allowance' ? 1 : scenario === 'lost burn' ? 2 : 0;
      const secret = crypto.randomUUID();
      const approvalRoutes = mountApprovalRoutes(appAuthorize, {
        evmAdapter,
        sessionSecret: () => secret,
        stellarAdapter: createStellarWalletAdapter({
          defaultSignatureExpirationLedger: 6_500_000,
          fetchImpl: TEST_CHAIN_RPC_FETCH,
          relayerProxy: lostStep
            ? createOpenZeppelinChannelsRelayerProxy({
                allowCctpContracts: true,
                apiKey: 'testing',
                baseUrl: 'https://relay.example',
                fetchImpl: (async (_url, init) => {
                  const envelope = stellarEnvelope(JSON.parse(String(init?.body)).params);
                  envelopes.push(envelope);
                  broadcasts++;
                  if (broadcasts === lostStep)
                    throw new DOMException('Lost response', 'TimeoutError');
                  return Response.json({
                    success: true,
                    data: { hash: envelope.hash, status: 'confirmed' },
                  });
                }) as typeof fetch,
              })
            : {
                ...relayer,
                async submitHostFunction(input) {
                  if (busy) {
                    busy = false;
                    await input.beforeBroadcast?.('f'.repeat(64));
                    throw new StellarRelayRefused('POOL_CAPACITY');
                  }
                  broadcasts++;
                  return relayer.submitHostFunction!(input);
                },
              },
        }),
        fetchImpl: TEST_CHAIN_RPC_FETCH,
        store,
        fxService: {
          fetch: (input, init) => {
            const req = input instanceof Request ? input : new Request(input, init);
            return Promise.resolve(fxApp.fetch(req));
          },
        },
        origin: 'https://approve.pasillo.app',
        rpId: 'approve.pasillo.app',
        whatsappConfig: {
          whatsappAccessToken: 'wa_test_token',
          whatsappPhoneNumberId: '100200300',
        },
        sendWhatsAppReceiptImpl: async (input) => {
          sentReceipts.push({ to: input.to, body: input.body });
          return {
            ok: true,
            status: 200,
            messageId: 'wamid.cctp.receipt.1',
            responseBody: { messages: [{ id: 'wamid.cctp.receipt.1' }] },
          };
        },
      });

      const prepareRes = await appAuthorize.request(
        `/v1/approvals/${staged.intentId}/prepare?token=${encodeURIComponent(staged.token)}`
      );
      expect(prepareRes.status).toBe(200);
      const preparedPayload = (await prepareRes.json()) as {
        ok: boolean;
        sessionKind: string;
        steps: Array<{ stepIndex: number; kind: string; challengeBase64Url: string }>;
        hasRegisteredPasskey: boolean;
      };
      expect(preparedPayload.ok).toBe(true);
      expect(preparedPayload.sessionKind).toBe('cctp_convert');
      expect(preparedPayload).toMatchObject({
        customerView: {
          feeAmountCents: 30,
          receiveAmountCents: 18400,
          receiveCurrency: 'EUR',
          minReceiveAmount: reviewedSwap.minReceiveAmount,
          feeAmount: reviewedSwap.feeAmount,
          rate: reviewedSwap.rate,
        },
      });
      expect(preparedPayload.hasRegisteredPasskey).toBe(true);
      expect(preparedPayload.steps).toHaveLength(2);
      expect(preparedPayload.steps[0]?.kind).toBe('usdc_approve');
      expect(preparedPayload.steps[1]?.kind).toBe('cctp_deposit_for_burn');

      const htmlRes = await appAuthorize.request(
        `/approve/${staged.intentId}?token=${encodeURIComponent(staged.token)}`
      );
      expect(htmlRes.status).toBe(200);
      const html = await htmlRes.text();
      expect(html).toContain('Confirmar cambio de divisa');
      expect(html).toContain('stepProofs');
      expect(() => assertFiatCustomerCopy(stripTagsAndAssets(html))).not.toThrow();
      const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
      expect(scriptMatch?.[1]).toBeDefined();
      expect(() => new Function(scriptMatch?.[1] ?? '')).not.toThrow();

      let signCount = 0;
      const signedRequest = async () => {
        const fresh = await appAuthorize.request(
          `/v1/approvals/${staged.intentId}/prepare?token=${encodeURIComponent(staged.token)}`
        );
        const { steps } = (await fresh.json()) as typeof preparedPayload;
        const sign = async (challenge: string) => ({
          credentialId: bytesToBase64Url(new TextEncoder().encode('cred_mateo_cctp')),
          ...(await signPasskeyAssertion({
            privateKey: kp.privateKey,
            challenge,
            origin: 'https://approve.pasillo.app',
            rpId: 'approve.pasillo.app',
            signCount: ++signCount,
            format: 'der',
          })),
        });
        const allowance = await sign(steps[0]!.challengeBase64Url);
        const burn = await sign(steps[1]!.challengeBase64Url);
        return new Request(`http://localhost/v1/approvals/${staged.intentId}/authorize`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            token: staged.token,
            customerId: 'cust_cctp_eur',
            decision: 'approved',
            passkeyProof: allowance,
            stepProofs: [allowance, burn],
          }),
        });
      };
      let authReq = await signedRequest();
      const declined = await appAuthorize.fetch(authReq.clone(), {
        STABLEFX_HMAC_SECRET: hmacSecret,
      });
      expect(declined.status).toBe(409);
      expect(await declined.json()).toMatchObject({ code: 'QUOTE_UNAVAILABLE' });
      expect((await store.getWalletApprovalSession(staged.intentId))?.consumedAt).toBeNull();
      priceMoved = false;
      if (busy) {
        const refused = await appAuthorize.fetch(authReq, { STABLEFX_HMAC_SECRET: hmacSecret });
        expect(refused.status).toBe(503);
        expect(await refused.json()).toMatchObject({ ok: false, retry: true });
        expect(broadcasts).toBe(0);
        authReq = await signedRequest();
      }
      if (scenario === 'redelivered allowance') {
        replayAllowance = async () => {
          const allowance = (await store.getWalletApprovalSession(staged.intentId))!
            .executionResult!;
          const receipt = {
            network: 'stellar-testnet' as const,
            txHash: String(allowance['txHash']),
            blockOrLedger: Number(allowance['blockOrLedger']),
            status: 'confirmed' as const,
          };
          await Promise.all([
            approvalRoutes.onTransactionFinality(receipt, { STABLEFX_HMAC_SECRET: hmacSecret }),
            approvalRoutes.onTransactionFinality(receipt, { STABLEFX_HMAC_SECRET: hmacSecret }),
          ]);
        };
      }
      const authRes = await appAuthorize.fetch(authReq, {
        STABLEFX_HMAC_SECRET: hmacSecret,
      });
      if (lostStep) {
        expect(broadcasts).toBe(lostStep);
        expect(authRes.status).toBe(503);
        const unconfirmed = (await store.getWalletApprovalSession(staged.intentId))!
          .executionResult!;
        expect(unconfirmed['status']).toBe('broadcast_uncertain');
        expect(unconfirmed['txHash']).toBeUndefined();
        expect(JSON.stringify(unconfirmed)).not.toContain('signedAuthEntryXdrBase64');
        const push = (proof: ReturnType<typeof stellarEnvelope>) =>
          approvalRoutes.onTransactionFinality(
            {
              network: 'stellar-testnet',
              txHash: proof.hash,
              blockOrLedger: proof.ledger,
              status: 'confirmed',
              envelopeXdr: proof.envelope_xdr,
            },
            { STABLEFX_HMAC_SECRET: hmacSecret }
          );
        if (lostStep === 2) {
          await push(envelopes[0]!);
          expect(
            (await store.getWalletApprovalSession(staged.intentId))?.executionResult?.['status']
          ).toBe('broadcast_uncertain');
        }
        await push(envelopes[lostStep - 1]!);
        await push(envelopes[lostStep - 1]!);
      }
      if (scenario === 'redelivered allowance' || lostStep) {
        if (!lostStep) expect(authRes.status).toBe(202);
        const restored = (await store.getWalletApprovalSession(staged.intentId))?.executionResult;
        expect(restored?.['status']).toBe('awaiting_conversion');
        expect(restored?.['stepSubmissions']).toMatchObject([
          { kind: 'usdc_approve' },
          { kind: 'cctp_deposit_for_burn' },
        ]);
        expect((await store.getCustomerWallet('cust_cctp_eur'))?.passkeyCounter).toBe(2);
        expect(broadcasts).toBe(2);
        expect(sentReceipts).toHaveLength(0);
        return;
      }
      if (scenario === 'price change') {
        const ceremonyCookie = htmlRes.headers.get('set-cookie')!.split(';')[0]!;
        const read = await appAuthorize.request('/v1/ceremonies/' + staged.intentId + '/status', {
          headers: { cookie: ceremonyCookie },
        });
        expect(await read.json()).toEqual({ ok: true, status: 'reauthorization_required' });
        expect(authRes.status).toBe(409);
        expect(await authRes.json()).toMatchObject({ code: 'REAUTHORIZATION_REQUIRED' });
        expect(
          (await store.getWalletApprovalSession(staged.intentId))?.executionResult
        ).toMatchObject({
          status: 'reauthorization_required',
          stepSubmissions: [{ kind: 'usdc_approve', status: 'confirmed' }],
        });
        expect((await store.getCustomerWallet('cust_cctp_eur'))?.passkeyCounter).toBe(1);
        expect(sentReceipts).toHaveLength(0);
        const allowance = (await store.getWalletApprovalSession(staged.intentId))!.executionResult!;
        const legacy = { ...allowance, status: 'applying', projectionId: undefined };
        await store.updateWalletApprovalSessionExecution(staged.intentId, legacy, allowance);
        const receipt = {
          network: 'stellar-testnet' as const,
          txHash: String(allowance['txHash']),
          blockOrLedger: Number(allowance['blockOrLedger']),
          status: 'confirmed' as const,
        };
        await Promise.all([
          approvalRoutes.onTransactionFinality(receipt),
          approvalRoutes.onTransactionFinality(receipt),
        ]);
        expect(
          (await store.getWalletApprovalSession(staged.intentId))?.executionResult
        ).toMatchObject({
          status: 'broadcast_uncertain',
          stepSubmissions: [{ kind: 'usdc_approve' }],
        });
        expect((await store.getCustomerWallet('cust_cctp_eur'))?.passkeyCounter).toBe(1);
        expect(broadcasts).toBe(1);
        return;
      }
      expect(authRes.status).toBe(202);
      const authJson = (await authRes.json()) as {
        ok: boolean;
        status: string;
        submission: { txHash: string; status: string };
        stepSubmissions: Array<{ kind: string; txHash: string }>;
        fxConversion: { conversionId: string; status: string; toAsset: string };
      };
      expect(authJson).toMatchObject({
        ok: true,
        status: 'awaiting_conversion',
        submission: { status: 'confirmed' },
        fxConversion: { status: 'mint_submitted', toAsset: 'EURC' },
      });
      expect(authJson.stepSubmissions.map((step) => step.kind)).toEqual([
        'usdc_approve',
        'cctp_deposit_for_burn',
      ]);
      expect(authJson.submission.txHash).toBe(authJson.stepSubmissions[1]!.txHash);
      expect(
        await store.listWalletCashflowByTransaction({
          network: 'stellar-testnet',
          txHash: authJson.submission.txHash,
        })
      ).toMatchObject([{ kind: 'swap_neutral', category: 'fx_swap', provenance: 'fx_conversion' }]);
      const stored = await store.getFxConversion(authJson.fxConversion.conversionId);
      expect(stored?.payload).toMatchObject({
        sourceBurnTxHash: authJson.submission.txHash,
        authorizationRef: staged.intentId,
        syntheticAssetIssued: false,
      });
      const handoff = (await store.getWalletApprovalSession(staged.intentId))!.executionResult!;
      await store.updateWalletApprovalSessionExecution(
        staged.intentId,
        { ...handoff, fxConversion: undefined },
        handoff
      );
      await approvalRoutes.onTransactionFinality(
        {
          network: 'stellar-testnet',
          status: 'confirmed',
          txHash: authJson.submission.txHash,
          blockOrLedger: 6_500_002,
        },
        { STABLEFX_HMAC_SECRET: hmacSecret }
      );
      const recovered = (await store.getWalletApprovalSession(staged.intentId))!.executionResult!;
      expect(recovered['fxConversion']).toMatchObject({
        conversionId: authJson.fxConversion.conversionId,
      });
      expect(broadcasts).toBe(2);
      expect(mints).toBe(1);
      const history = async () =>
        (
          await walletActivity({
            store,
            wallet: { customerId: 'cust_cctp_eur', workspaceId: DEMO_WORKSPACE_ID },
            now: new Date(),
          })
        )?.activity;
      const exchange = {
        kind: 'exchange',
        flow: 'self',
        amountCents: -20_000,
        currency: 'USD',
        received: { amountCents: 18_400, currency: 'EUR' },
        rate: '0.92',
        feeCents: 30,
      };
      const estimate = await history();
      expect(estimate).toMatchObject([{ ...exchange, status: 'waiting' }]);
      expect((await store.getPendingApproval(pendingApproval.id))?.status).toBe('pending');
      expect(sentReceipts).toHaveLength(0);
      expect(
        await fxRoutes.onTransfer({
          network: 'arc-testnet',
          txHash: mintHash,
          logIndex: 9,
          blockOrLedger: 120,
          asset: 'USDC',
          amountMinor: '200000000',
          senderAddress: null,
          recipientAddress: wallet.arcAddress,
        })
      ).toBe(1);
      expect(sentReceipts).toHaveLength(0);
      expect((await store.getPendingApproval(pendingApproval.id))?.status).toBe('pending');
      const trade = {
        network: 'arc-testnet',
        txHash: tradeHash,
        logIndex: 5,
        blockOrLedger: 121,
        asset: 'EURC',
        amountMinor: '184000000',
        senderAddress: '0x' + '3'.repeat(40),
        recipientAddress: wallet.arcAddress,
      } as const;
      expect(await fxRoutes.onTransfer(trade)).toBe(1);
      expect(await fxRoutes.onTransfer(trade)).toBe(0);
      expect(sentReceipts).toHaveLength(0);
      expect(
        await fxRoutes.onTransfer({
          ...trade,
          logIndex: 4,
          asset: 'USDC',
          amountMinor: '200000000',
          senderAddress: wallet.arcAddress,
          recipientAddress: trade.senderAddress,
        })
      ).toBe(1);
      expect((await store.getPendingApproval(pendingApproval.id))?.status).toBe('approved');
      expect(
        (await store.getWalletApprovalSession(staged.intentId))?.executionResult
      ).toMatchObject({
        status: 'approved',
        fxConversion: { actualReceivedAmount: '184.00', toAsset: 'EURC', txHash: tradeHash },
      });
      expect(await history()).toEqual([
        { ...estimate![0]!, status: 'completed', state: 'confirmed', receiptDelivery: 'accepted' },
      ]);
      const persistedWallet = await store.getCustomerWallet('cust_cctp_eur');
      expect(persistedWallet?.passkeyCounter).toBe(signCount);
      expect(persistedWallet?.holdings).toHaveLength(0);
      expect(sentReceipts[0]?.body).not.toContain('**');
      expect(sentReceipts).toHaveLength(1);
      expect(sentReceipts[0]?.to).toBe('593994445566');
      expect(sentReceipts[0]?.body).toContain('EUR');
      expect(() => assertFiatCustomerCopy(sentReceipts[0]?.body ?? '')).not.toThrow();
      const removal = { network: 'arc-testnet', txHash: tradeHash, removed: true } as const;
      expect(await fxRoutes.onTransfer(removal)).toBe(1);
      expect(await fxRoutes.onTransfer(removal)).toBe(0);
      await approvalRoutes.onTransactionFinality({
        network: 'stellar-testnet',
        status: 'confirmed',
        txHash: authJson.submission.txHash,
        blockOrLedger: 6_500_002,
      });
      expect(
        (await store.getWalletApprovalSession(staged.intentId))?.executionResult?.['status']
      ).toBe('reversed');
      expect(await history()).toMatchObject([{ ...exchange, status: 'failed', state: 'reversed' }]);
      const events = (await store.listAuditEvents(DEMO_WORKSPACE_ID)).filter(
        (event) => event.targetId === staged.intentId && event.category === 'wallet_approval'
      );
      expect(events.filter((e) => e.action === 'approval.cctp_convert.approved')).toHaveLength(1);
      expect(events.filter((e) => e.action === 'approval.cctp_convert.reversed')).toHaveLength(1);
      expect(sentReceipts).toHaveLength(1);
    }
  );

  test('fails closed with 403 DIDIT_TRANSACTION_DECLINED before broadcast and persists screening verdict', async () => {
    const store = createMemoryHarnessStore();
    await store.upsertCustomerCompliance({
      customerId: 'cust_compliance_decline',
      diditSessionId: 'didit_sess_1',
      kycStatus: 'approved',
      fullName: 'Elena Quito',
      countryCode: 'EC',
    });

    const baseAdapter = createTestStellarAdapter();
    let submitCalls = 0;
    const spyAdapter = {
      ...baseAdapter,
      async submitTransaction(
        input: Parameters<typeof baseAdapter.submitTransaction>[0]
      ): Promise<Awaited<ReturnType<typeof baseAdapter.submitTransaction>>> {
        submitCalls += 1;
        return baseAdapter.submitTransaction(input);
      },
    };

    const capturedInputs: ScreenTransactionInput[] = [];
    const baseDidit = createDiditKycClient({});
    const decliningDidit: DiditKycClient = {
      ...baseDidit,
      async screenTransaction(input) {
        capturedInputs.push(input);
        return {
          transactionId: input.transactionId,
          status: 'DECLINED',
          score: 94,
          ruleRuns: [
            {
              ruleId: 'rule_sanctions_block',
              ruleName: 'Sanctions Watchlist',
              matched: true,
              action: 'DECLINE',
              severity: 'CRITICAL',
              scoreDelta: 94,
              reason: 'Counterparty matched sanctions screening.',
            },
          ],
          screenedAt: '2026-12-24T23:45:00.000Z',
        };
      },
    };

    const app = createWalletApprovalApp({
      store,
      stellarAdapter: spyAdapter,
      diditClient: decliningDidit,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
    });

    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );

    const regRes = await app.request('/v1/accounts/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_compliance_decline',
        family: 'stellar',
        network: 'stellar-testnet',
        passkey: {
          credentialId: 'cred_decline_1',
          publicKeySpkiBase64Url: spki,
          rpId: 'approve.pasillo.app',
          counter: 0,
        },
      }),
    });
    expect(regRes.status).toBe(201);
    const { account } = (await regRes.json()) as {
      account: { address: string; codeHashOrWasmHash: string };
    };

    const intent: CanonicalTransferIntent = {
      intentId: 'wint_declined_compliance_1',
      customerId: 'cust_compliance_decline',
      lane: 'customer_self_custody',
      actionKind: 'p2p_fiat_transfer',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: account.address,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      beneficiaryId: 'ben_flagged',
      amountMinor: '2500000000',
      feeMinor: '0',
      displayCurrency: 'USD',
      displayAmountCents: 25_000,
      displayFeeCents: 0,
      nonce: 'decline_nonce_1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    };

    const prepared = await baseAdapter.prepareTransaction({
      account: {
        accountId: 'swa_decline',
        customerId: 'cust_compliance_decline',
        lane: 'customer_self_custody',
        family: 'stellar',
        network: 'stellar-testnet',
        address: account.address,
        contractVersion: 'oz-stellar-accounts@0.8.0',
        codeHashOrWasmHash: account.codeHashOrWasmHash,
        primaryPasskeyId: 'cred_decline_1',
        recoveryGuardianIds: [],
        deployed: true,
        createdAt: new Date().toISOString(),
      },
      intent,
    });
    const simulation = await baseAdapter.simulateTransaction({ prepared });

    const stageRes = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_compliance_decline',
        workspaceId: DEMO_WORKSPACE_ID,
        recipientDisplayName: 'Entidad Bloqueada',
        bankDisplayName: 'MoneyGram Access',
        destinationCity: 'Quito, Ecuador',
        prepared,
        simulation,
      }),
    });
    expect(stageRes.status).toBe(201);
    const staged = (await stageRes.json()) as { intentId: string; token: string };

    const prepRes = await app.request(
      `/v1/approvals/${staged.intentId}/prepare?token=${encodeURIComponent(staged.token)}`
    );
    const prepJson = (await prepRes.json()) as { webAuthnChallenge: string };
    const signed = await signPasskeyAssertion({
      privateKey: kp.privateKey,
      challenge: prepJson.webAuthnChallenge,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 1,
      format: 'der',
    });

    const authRes = await app.request(`/v1/approvals/${staged.intentId}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: staged.token,
        customerId: 'cust_compliance_decline',
        decision: 'approved',
        passkeyProof: {
          credentialId: 'cred_decline_1',
          ...signed,
        },
      }),
    });
    expect(authRes.status).toBe(403);
    const authJson = (await authRes.json()) as {
      ok: boolean;
      code: string;
      screening: { transactionId: string; status: string; score: number };
    };
    expect(authJson.ok).toBe(false);
    expect(authJson.code).toBe('DIDIT_TRANSACTION_DECLINED');
    expect(authJson.screening.transactionId).toBe('wint_declined_compliance_1');
    expect(authJson.screening.status).toBe('DECLINED');
    expect(authJson.screening.score).toBe(94);
    expect(submitCalls).toBe(0);

    expect(capturedInputs).toHaveLength(1);
    expect(capturedInputs[0]).toMatchObject({
      transactionId: 'wint_declined_compliance_1',
      customerId: 'cust_compliance_decline',
      direction: 'outbound',
      amount: 250,
      currency: 'USD',
      category: 'finance',
      subjectFullName: 'Elena Quito',
      counterpartyName: 'Entidad Bloqueada',
      counterpartyWalletAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      chain: 'stellar-testnet',
    });

    const persistedCompliance = await store.getCustomerCompliance('cust_compliance_decline');
    expect(persistedCompliance?.lastTransactionId).toBe('wint_declined_compliance_1');
    expect(persistedCompliance?.lastTransactionStatus).toBe('DECLINED');
    expect(persistedCompliance?.lastTransactionScore).toBe(94);
    expect(persistedCompliance?.lastTransactionRules).toHaveLength(1);

    const audits = await store.listAuditEvents(DEMO_WORKSPACE_ID, 10);
    expect(audits.some((e) => e.action === 'compliance.transaction_declined')).toBe(true);
  });

  test('attaches complianceScreening and persists score when Didit transaction monitoring approves authorization', async () => {
    const store = createMemoryHarnessStore();
    const stellarAdapter = createTestStellarAdapter();
    const baseDidit = createDiditKycClient({});
    const approvingDidit: DiditKycClient = {
      ...baseDidit,
      async screenTransaction(input) {
        return {
          transactionId: input.transactionId,
          status: 'APPROVED',
          score: 8,
          ruleRuns: [
            {
              ruleId: 'rule_baseline_aml',
              ruleName: 'Baseline AML Check',
              matched: false,
              action: 'APPROVE',
              severity: 'LOW',
              scoreDelta: 8,
            },
          ],
          screenedAt: '2026-12-24T23:46:00.000Z',
        };
      },
    };

    const app = createWalletApprovalApp({
      store,
      stellarAdapter,
      diditClient: approvingDidit,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
    });

    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );

    const regRes = await app.request('/v1/accounts/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_compliance_approve',
        family: 'stellar',
        network: 'stellar-testnet',
        passkey: {
          credentialId: 'cred_approve_1',
          publicKeySpkiBase64Url: spki,
          rpId: 'approve.pasillo.app',
          counter: 0,
        },
      }),
    });
    expect(regRes.status).toBe(201);
    const { account } = (await regRes.json()) as {
      account: { address: string; codeHashOrWasmHash: string };
    };

    const intent: CanonicalTransferIntent = {
      intentId: 'wint_approved_compliance_1',
      customerId: 'cust_compliance_approve',
      lane: 'customer_self_custody',
      actionKind: 'p2p_fiat_transfer',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: account.address,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      beneficiaryId: 'ben_clean',
      amountMinor: '1200000000',
      feeMinor: '0',
      displayCurrency: 'USD',
      displayAmountCents: 12_000,
      displayFeeCents: 0,
      nonce: 'approve_compliance_nonce_1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    };

    const prepared = await stellarAdapter.prepareTransaction({
      account: {
        accountId: 'swa_approve_comp',
        customerId: 'cust_compliance_approve',
        lane: 'customer_self_custody',
        family: 'stellar',
        network: 'stellar-testnet',
        address: account.address,
        contractVersion: 'oz-stellar-accounts@0.8.0',
        codeHashOrWasmHash: account.codeHashOrWasmHash,
        primaryPasskeyId: 'cred_approve_1',
        recoveryGuardianIds: [],
        deployed: true,
        createdAt: new Date().toISOString(),
      },
      intent,
    });
    const simulation = await stellarAdapter.simulateTransaction({ prepared });

    const stageRes = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_compliance_approve',
        workspaceId: DEMO_WORKSPACE_ID,
        recipientDisplayName: 'Rosa Delgado',
        bankDisplayName: 'MoneyGram Access',
        destinationCity: 'Quito, Ecuador',
        prepared,
        simulation,
      }),
    });
    expect(stageRes.status).toBe(201);
    const staged = (await stageRes.json()) as { intentId: string; token: string };

    const prepRes = await app.request(
      `/v1/approvals/${staged.intentId}/prepare?token=${encodeURIComponent(staged.token)}`
    );
    const prepJson = (await prepRes.json()) as { webAuthnChallenge: string };
    const signed = await signPasskeyAssertion({
      privateKey: kp.privateKey,
      challenge: prepJson.webAuthnChallenge,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 1,
      format: 'der',
    });

    const authRes = await app.request(`/v1/approvals/${staged.intentId}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: staged.token,
        customerId: 'cust_compliance_approve',
        decision: 'approved',
        passkeyProof: {
          credentialId: 'cred_approve_1',
          ...signed,
        },
      }),
    });
    expect(authRes.status).toBe(200);
    const authJson = (await authRes.json()) as {
      ok: boolean;
      status: string;
      submission: { status: string };
      complianceScreening: { transactionId: string; status: string; score: number };
    };
    expect(authJson.ok).toBe(true);
    expect(authJson.status).toBe('approved');
    expect(authJson.submission.status).toBe('confirmed');
    expect(authJson.complianceScreening.transactionId).toBe('wint_approved_compliance_1');
    expect(authJson.complianceScreening.status).toBe('APPROVED');
    expect(authJson.complianceScreening.score).toBe(8);

    const persistedCompliance = await store.getCustomerCompliance('cust_compliance_approve');
    expect(persistedCompliance?.lastTransactionId).toBe('wint_approved_compliance_1');
    expect(persistedCompliance?.lastTransactionStatus).toBe('APPROVED');
    expect(persistedCompliance?.lastTransactionScore).toBe(8);

    const audits = await store.listAuditEvents(DEMO_WORKSPACE_ID, 10);
    expect(audits.some((e) => e.action === 'compliance.transaction_screened')).toBe(true);
  });

  test('activates hosted OpenZeppelin Testnet Channels relayer when CHANNELS_API_KEY is configured in env', async () => {
    const store = createMemoryHarnessStore();
    const prepAdapter = createTestStellarAdapter();
    const channelsCalls: Array<{ url: string; auth: string | null }> = [];
    const fetchMock = (async (input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('soroban') || url.includes('rpc.testnet.arc')) {
        return TEST_CHAIN_RPC_FETCH(input, init);
      }
      channelsCalls.push({
        url,
        auth: new Headers(init?.headers).get('authorization'),
      });
      return new Response(
        JSON.stringify({
          success: true,
          data: { hash: 'f'.repeat(64), latestLedger: 9_123_456, status: 'CONFIRMED' },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }) as typeof fetch;

    const app = createWalletApprovalApp({
      store,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      fetchImpl: fetchMock,
    });

    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );

    const regRes = await app.request('/v1/accounts/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_channels_env',
        family: 'stellar',
        network: 'stellar-testnet',
        passkey: {
          credentialId: 'cred_channels_env',
          publicKeySpkiBase64Url: spki,
          rpId: 'approve.pasillo.app',
          counter: 0,
        },
      }),
    });
    expect(regRes.status).toBe(201);
    const { account } = (await regRes.json()) as {
      account: { address: string; codeHashOrWasmHash: string };
    };

    const intent: CanonicalTransferIntent = {
      intentId: 'wint_channels_env_1',
      customerId: 'cust_channels_env',
      lane: 'customer_self_custody',
      actionKind: 'p2p_fiat_transfer',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: account.address,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      beneficiaryId: 'ben_channels',
      amountMinor: '1000000000',
      feeMinor: '0',
      displayCurrency: 'USD',
      displayAmountCents: 10_000,
      displayFeeCents: 0,
      nonce: 'channels_env_nonce_1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    };
    const prepared = await prepAdapter.prepareTransaction({
      account: {
        accountId: 'swa_channels_env',
        customerId: 'cust_channels_env',
        lane: 'customer_self_custody',
        family: 'stellar',
        network: 'stellar-testnet',
        address: account.address,
        contractVersion: 'oz-stellar-accounts@0.8.0',
        codeHashOrWasmHash: account.codeHashOrWasmHash,
        primaryPasskeyId: 'cred_channels_env',
        recoveryGuardianIds: [],
        deployed: true,
        createdAt: new Date().toISOString(),
      },
      intent,
    });
    const simulation = await prepAdapter.simulateTransaction({ prepared });

    const stageRes = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_channels_env',
        recipientDisplayName: 'Luis',
        bankDisplayName: 'Deuna',
        destinationCity: 'Guayaquil, Ecuador',
        prepared,
        simulation,
      }),
    });
    expect(stageRes.status).toBe(201);
    const staged = (await stageRes.json()) as { intentId: string; token: string };

    const prepRes = await app.request(
      `/v1/approvals/${staged.intentId}/prepare?token=${encodeURIComponent(staged.token)}`
    );
    const prepJson = (await prepRes.json()) as { webAuthnChallenge: string };
    const signed = await signPasskeyAssertion({
      privateKey: kp.privateKey,
      challenge: prepJson.webAuthnChallenge,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 1,
      format: 'der',
    });

    const authReq = new Request(`http://localhost/v1/approvals/${staged.intentId}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: staged.token,
        customerId: 'cust_channels_env',
        decision: 'approved',
        passkeyProof: {
          credentialId: 'cred_channels_env',
          ...signed,
        },
      }),
    });
    const authRes = await app.fetch(authReq, {
      CHANNELS_API_KEY: 'oz_channels_alias_token',
    });
    expect(authRes.status).toBe(200);
    const authJson = (await authRes.json()) as {
      ok: boolean;
      submission: { txHash: string; ledgerOrBlock?: number; status: string };
    };
    expect(authJson.ok).toBe(true);
    expect(authJson.submission.txHash).toBe('f'.repeat(64));
    expect(authJson.submission.status).toBe('confirmed');
    expect(authJson.submission.ledgerOrBlock).toBeUndefined();
    expect(channelsCalls).toEqual([
      {
        url: 'https://channels.openzeppelin.com/testnet/',
        auth: 'Bearer oz_channels_alias_token',
      },
    ]);
  });

  test('keeps missing wallet links out of search and omits their tokens from metadata', async () => {
    const app = createWalletApprovalApp({ store: createMemoryHarnessStore() });
    const results = await Promise.all(
      ['/approve/missing', '/onboard/missing', '/claim/missing', '/pay/missing'].map(
        async (path) => {
          const res = await app.request(path + '?token=private-demo-token&code=private-demo-code');
          const text = await res.text();
          return { res, text };
        }
      )
    );
    for (const { res, text } of results) {
      expect(res.status).toBe(404);
      expect(res.headers.get('x-robots-tag')).toContain('noindex');
      expect(res.headers.get('referrer-policy')).toBe('no-referrer');
      const head = text.split('</head>')[0]!;
      expect(head).toContain('href="/favicon.ico"');
      expect(head).toContain('href="/apple-touch-icon.png"');
      expect(head).not.toContain('private-demo');
    }
  });

  test('serves privacy, terms, and data-deletion legal pages with strict framing headers', async () => {
    const app = createWalletApprovalApp({
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
    });

    const pages = [
      ['/privacy', 'Pasillo Privacy Policy'],
      ['/terms', 'Pasillo Terms of Service'],
      ['/data-deletion', 'Pasillo User Data Deletion Instructions'],
    ] as const;

    const results = await Promise.all(
      pages.map(async ([path, heading]) => {
        const res = await app.request(path);
        const body = await res.text();
        return { heading, res, body };
      })
    );

    for (const { heading, res, body } of results) {
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('text/html');
      expect(res.headers.get('x-frame-options')).toBe('DENY');
      expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
      expect(res.headers.get('x-robots-tag')).toBeNull();
      expect(body).toContain('name="description"');
      expect(body).toContain('href="/favicon.ico"');
      expect(body).toContain(heading);
      expect(body).toContain('tomas@bufi.tech');
    }
  });

  test.each(['preflight', 'relayer_full', 'after_send'] as const)(
    'retries onboarding only for a failure before broadcast (%s)',
    async (when) => {
      let envelope: ReturnType<typeof stellarEnvelope> | undefined;
      const store = createMemoryHarnessStore();
      await store.seedDemoWorkspace();
      let deployAttempts = 0;
      const baseAdapter = createTestStellarAdapter();
      const flakyAdapter: typeof baseAdapter = {
        ...baseAdapter,
        async deployAccount(input) {
          deployAttempts += 1;
          if (deployAttempts === 1) {
            throw new Error('Simulated transient preflight error');
          }
          return baseAdapter.deployAccount(input);
        },
      };

      const app = createWalletApprovalApp({
        store,
        stellarAdapter:
          when === 'preflight'
            ? flakyAdapter
            : createStellarWalletAdapter({
                fetchImpl: TEST_CHAIN_RPC_FETCH,
                relayerProxy: createOpenZeppelinChannelsRelayerProxy({
                  baseUrl: 'https://relay.example',
                  apiKey: 'test',
                  fetchImpl: (async (_url, init): Promise<Response> => {
                    deployAttempts++;
                    envelope = stellarEnvelope(JSON.parse(String(init?.body)).params);
                    if (when === 'after_send')
                      throw new DOMException('Response lost', 'TimeoutError');
                    return deployAttempts === 1
                      ? Response.json(
                          { success: false, data: { code: 'POOL_CAPACITY', details: {} } },
                          { status: 503 }
                        )
                      : Response.json({
                          success: true,
                          data: { hash: envelope.hash, status: 'confirmed' },
                        });
                  }) as typeof fetch,
                }),
              }),
        origin: 'https://approve.pasillo.app',
        rpId: 'approve.pasillo.app',
      });

      const startRes = await app.request('/v1/onboarding/sessions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
        body: JSON.stringify({
          customerId: 'cust_retry_onboard',
          whatsappUserId: '593980000111',
          displayName: 'Tomás',
        }),
      });
      expect(startRes.status).toBe(201);
      const { sessionId, token } = (await startRes.json()) as { sessionId: string; token: string };

      const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
        'sign',
        'verify',
      ]);
      const spki = bytesToBase64Url(
        new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
      );
      const payload = await enrollmentBody(app, sessionId, {
        token,
        passkey: {
          credentialId: bytesToBase64Url(new TextEncoder().encode('cred_retry_onboard')),
          publicKeySpkiBase64Url: spki,
          rpId: 'approve.pasillo.app',
          counter: 0,
        },
      });

      const firstRes = await app.request(`/v1/onboarding/${sessionId}/complete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: payload,
      });
      expect(firstRes.status).toBe(503);
      expect(await store.getCustomerWallet('cust_retry_onboard')).toBeNull();

      const retryRes = await app.request(`/v1/onboarding/${sessionId}/complete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: payload,
      });
      if (when === 'after_send') {
        expect(retryRes.status).toBe(409);
        expect(deployAttempts).toBe(1);
        const proof = envelope!;
        await app.onTransactionFinality({
          network: 'stellar-testnet',
          txHash: proof.hash,
          blockOrLedger: proof.ledger,
          status: 'confirmed',
          envelopeXdr: proof.envelope_xdr,
        });
      } else expect(retryRes.status).toBe(200);
      expect(await store.getCustomerWallet('cust_retry_onboard')).not.toBeNull();

      const replayRes = await app.request(`/v1/onboarding/${sessionId}/complete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: payload,
      });
      expect(replayRes.status).toBe(409);
    }
  );

  test('screens cctp_convert with wallet displayName fallback and category finance, and renders resilient 2-step Face ID retry UX', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const capturedScreeningInputs: ScreenTransactionInput[] = [];
    const baseDidit = createDiditKycClient({});
    const spyDidit: DiditKycClient = {
      ...baseDidit,
      async screenTransaction(input) {
        capturedScreeningInputs.push(input);
        return {
          transactionId: input.transactionId,
          status: 'APPROVED',
          score: 3,
          ruleRuns: [],
          screenedAt: '2026-12-25T20:00:00.000Z',
        };
      },
    };

    const app = createWalletApprovalApp({
      evmAdapter: createTestArcAdapter(),
      onFxRequest: async (req) =>
        req.path === '/v1/fx/quote'
          ? testQuoteReply(reviewedSwap)
          : {
              ok: true,
              status: 202,
              data: { conversion: { conversionId: 'conv_didit', status: 'attestation_pending' } },
            },
      store,
      diditClient: spyDidit,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
    });

    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );

    const onboardRes = await app.request('/v1/onboarding/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_cctp_didit',
        workspaceId: DEMO_WORKSPACE_ID,
        whatsappUserId: '593995556677',
        displayName: 'Tomás Cordero',
      }),
    });
    const onboard = (await onboardRes.json()) as { sessionId: string; token: string };
    const credId = bytesToBase64Url(new TextEncoder().encode('cred_tomas_cctp'));
    const completeRes = await app.request(`/v1/onboarding/${onboard.sessionId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: await enrollmentBody(app, onboard.sessionId, {
        token: onboard.token,
        passkey: {
          credentialId: credId,
          publicKeySpkiBase64Url: spki,
          rpId: 'approve.pasillo.app',
        },
      }),
    });
    expect(completeRes.status).toBe(200);
    const { wallet } = (await completeRes.json()) as {
      wallet: { stellarAddress: string; arcAddress: string };
    };

    const prepStellar = createTestStellarAdapter();
    const reviewedSwap = testEurSwap(wallet.arcAddress, 5);
    const intent: CanonicalTransferIntent = {
      intentId: 'wint_cctp_didit_5',
      customerId: 'cust_cctp_didit',
      lane: 'customer_self_custody',
      actionKind: 'cross_chain_cctp_rebalance',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: wallet.stellarAddress,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.tokenMessengerMinter,
      beneficiaryId: 'ben_self_eur_didit',
      amountMinor: '50000000',
      feeMinor: '0',
      displayCurrency: 'USD',
      displayAmountCents: 500,
      displayFeeCents: 0,
      nonce: await swapNonce('wint_cctp_didit_5', reviewedSwap),
      expiresAt: reviewedSwap.expiresAt,
      createdAt: new Date().toISOString(),
    };
    const preparedCctp = await prepStellar.prepareCctpBurnSteps({
      account: {
        accountId: 'swa_tomas',
        customerId: 'cust_cctp_didit',
        lane: 'customer_self_custody',
        family: 'stellar',
        network: 'stellar-testnet',
        address: wallet.stellarAddress,
        contractVersion: 'oz-stellar-accounts@0.8.0',
        codeHashOrWasmHash: STELLAR_PINNED_CONTRACTS.accountWasmHashV080,
        primaryPasskeyId: credId,
        recoveryGuardianIds: [],
        deployed: true,
        createdAt: new Date().toISOString(),
      },
      intent,
      arcRecipientAddress: wallet.arcAddress,
    });
    const simulation = await prepStellar.simulateTransaction({ prepared: preparedCctp });

    const stageRes = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_cctp_didit',
        workspaceId: DEMO_WORKSPACE_ID,
        sessionKind: 'cctp_convert',
        recipientDisplayName: 'tu saldo en euros',
        bankDisplayName: 'Cuenta multimoneda Pasillo',
        destinationCity: 'Zona Euro',
        prepared: {
          intent: preparedCctp.intent,
          intentHash: preparedCctp.intentHash,
          unsignedPayload: preparedCctp.unsignedPayload,
          payloadEncoding: preparedCctp.payloadEncoding,
          sponsorMode: preparedCctp.sponsorMode,
        },
        simulation,
        steps: preparedCctp.steps,
        conversionMetadata: reviewedSwap,
      }),
    });
    expect(stageRes.status).toBe(201);
    const staged = (await stageRes.json()) as { intentId: string; token: string };

    const htmlRes = await app.request(
      `/approve/${staged.intentId}?token=${encodeURIComponent(staged.token)}`
    );
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    const review = stripTagsAndAssets(html);
    expect(review).toContain('5,00 USD');
    expect(review).toContain('4,60 EUR');
    expect(review).toContain('4,577 EUR');
    expect(review).toContain('0,0075 USD');
    expect(review).toContain('1 USD = 0,92 EUR');
    expect(review).toContain('Vence');
    expect(html).toContain('/wallet/banknotes/EUR.webp');
    expect(html).toContain('/wallet/banknotes/USD.svg');
    expect(html).toContain('/wallet/banknotes/EUR.svg');
    expect(review).not.toContain(reviewedSwap.toAsset);
    expect(review).not.toContain(reviewedSwap.fromAsset);
    expect(html).toContain('cachedStepProofs');
    expect(html).toContain('Toca de nuevo para confirmar el paso ');
    expect(html).toContain('Confirmar paso ');
    expect(html).toContain('Confirmando con Face ID...');
    expect(html).toContain('Procesando el cambio');
    expect(html).toContain('DIDIT_TRANSACTION_DECLINED');
    expect(html).not.toContain('USDC');
    expect(() => assertFiatCustomerCopy(stripTagsAndAssets(html))).not.toThrow();

    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    expect(scriptMatch?.[1]).toBeDefined();

    const elements: Record<string, FakeDomElement> = {
      'approve-btn': makeFakeDomElement('Confirmar con huella o Face ID'),
      'cancel-btn': makeFakeDomElement('Cancelar operación'),
      'status-box': makeFakeDomElement('', true),
      'error-box': makeFakeDomElement('', true),
      'receipt-box': makeFakeDomElement('', true),
      'receipt-summary': makeFakeDomElement(''),
      'cancelled-box': makeFakeDomElement('', true),
    };

    const prepareRes = await app.request(
      `/v1/approvals/${staged.intentId}/prepare?token=${encodeURIComponent(staged.token)}`
    );
    expect(prepareRes.status).toBe(200);
    const prepPayload = (await prepareRes.json()) as {
      steps: Array<{ stepIndex: number; kind: string; challengeBase64Url: string }>;
    };

    const rawStep0 = await signPasskeyAssertion({
      privateKey: kp.privateKey,
      challenge: prepPayload.steps[0]!.challengeBase64Url,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 1,
      format: 'der',
    });
    const rawStep1 = await signPasskeyAssertion({
      privateKey: kp.privateKey,
      challenge: prepPayload.steps[1]!.challengeBase64Url,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 2,
      format: 'der',
    });

    const credIdBuf = decodeBase64UrlToBuffer(credId);
    let credGetCalls = 0;
    const fakeNavigator = {
      credentials: {
        async get() {
          credGetCalls += 1;
          if (credGetCalls === 1) {
            return {
              rawId: credIdBuf,
              response: {
                clientDataJSON: decodeBase64UrlToBuffer(rawStep0.clientDataJSONBase64Url),
                authenticatorData: decodeBase64UrlToBuffer(rawStep0.authenticatorDataBase64Url),
                signature: decodeBase64UrlToBuffer(rawStep0.signatureBase64Url),
              },
            };
          }
          if (credGetCalls === 2) {
            const err = new Error('The operation is not allowed.');
            err.name = 'NotAllowedError';
            throw err;
          }
          return {
            rawId: credIdBuf,
            response: {
              clientDataJSON: decodeBase64UrlToBuffer(rawStep1.clientDataJSONBase64Url),
              authenticatorData: decodeBase64UrlToBuffer(rawStep1.authenticatorDataBase64Url),
              signature: decodeBase64UrlToBuffer(rawStep1.signatureBase64Url),
            },
          };
        },
      },
    };
    const fakeWindow = {
      PublicKeyCredential: FakePublicKeyCredential,
      location: { search: `?token=${encodeURIComponent(staged.token)}` },
    };
    const fakeDocument = {
      getElementById(id: string) {
        return elements[id];
      },
    };
    const scriptRunner = new Function(
      'window',
      'document',
      'navigator',
      'fetch',
      scriptMatch?.[1] ?? ''
    );
    scriptRunner(fakeWindow, fakeDocument, fakeNavigator, (input: string, init?: RequestInit) =>
      app.request(input, init)
    );

    const onClick = elements['approve-btn']!.handlers['click']!;
    await onClick();
    expect(credGetCalls).toBe(2);
    expect(elements['status-box']!.hidden).toBe(false);
    expect(elements['status-box']!.textContent).toBe(
      'Paso 1 de 2 confirmado. Toca de nuevo para confirmar el paso 2 de 2 con Face ID.'
    );
    expect(elements['approve-btn']!.textContent).toBe('Confirmar paso 2 de 2 con Face ID');
    expect(elements['approve-btn']!.disabled).toBe(false);
    expect(elements['error-box']!.hidden).toBe(true);

    await onClick();
    expect(credGetCalls).toBe(3);
    expect(elements['receipt-box']!.hidden).toBe(true);
    expect(elements['error-box']!.hidden).toBe(true);
    expect(elements['status-box']!.hidden).toBe(false);

    expect(capturedScreeningInputs).toHaveLength(1);
    expect(capturedScreeningInputs[0]).toMatchObject({
      transactionId: 'wint_cctp_didit_5',
      customerId: 'cust_cctp_didit',
      category: 'finance',
      subjectFullName: 'Tomás Cordero',
      amount: 5,
      currency: 'USD',
    });
  });

  test('localizes onboarding, approval, error, legal pages, and receipts across 4 locales (en, es, pt, ar) with Arabic RTL and BiDi isolation', async () => {
    const store = createMemoryHarnessStore();
    const sentReceipts: Array<{ to: string; body: string }> = [];
    const prepAdapter = createTestStellarAdapter();
    const app = createWalletApprovalApp({
      store,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      whatsappConfig: {
        whatsappAccessToken: 'wa_test_token',
        whatsappPhoneNumberId: '100200300',
      },
      sendWhatsAppReceiptImpl: async (input) => {
        sentReceipts.push({ to: input.to, body: input.body });
        return {
          ok: true,
          status: 200,
          messageId: `wamid.i18n.${sentReceipts.length}`,
          responseBody: { messages: [{ id: `wamid.i18n.${sentReceipts.length}` }] },
        };
      },
    });

    const createOnbRes = await app.request('/v1/onboarding/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_i18n_pt',
        workspaceId: DEMO_WORKSPACE_ID,
        whatsappUserId: '5511999990000',
        displayName: 'Lucas',
        locale: 'pt',
      }),
    });
    expect(createOnbRes.status).toBe(201);
    const onb = (await createOnbRes.json()) as { sessionId: string; token: string };

    const ptOnbPageRes = await app.request(
      `/onboard/${onb.sessionId}?token=${encodeURIComponent(onb.token)}`
    );
    expect(ptOnbPageRes.status).toBe(200);
    const ptOnbHtml = await ptOnbPageRes.text();
    expect(ptOnbHtml).toContain('<html lang="pt" dir="ltr">');
    expect(ptOnbHtml).toContain('Pasillo · Criar conta');
    expect(() => assertFiatCustomerCopy(stripTagsAndAssets(ptOnbHtml))).not.toThrow();

    const arOnbPageRes = await app.request(
      `/onboard/${onb.sessionId}?token=${encodeURIComponent(onb.token)}&lang=ar`
    );
    expect(arOnbPageRes.status).toBe(200);
    const arOnbHtml = await arOnbPageRes.text();
    expect(arOnbHtml).toContain('<html lang="ar" dir="rtl">');
    expect(arOnbHtml).toContain(
      '[dir="rtl"] * { letter-spacing: 0 !important; text-transform: none !important; }'
    );
    expect(() => assertFiatCustomerCopy(stripTagsAndAssets(arOnbHtml))).not.toThrow();

    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );

    const completeRes = await app.request(`/v1/onboarding/${onb.sessionId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: await enrollmentBody(app, onb.sessionId, {
        token: onb.token,
        passkey: {
          credentialId: bytesToBase64Url(new TextEncoder().encode('cred_lucas_pt')),
          publicKeySpkiBase64Url: spki,
          rpId: 'approve.pasillo.app',
        },
      }),
    });
    expect(completeRes.status).toBe(200);
    const { wallet } = (await completeRes.json()) as {
      wallet: { stellarAddress: string; locale: string | null };
    };
    expect(wallet.locale).toBe('pt-BR');
    expect(sentReceipts[0]?.body).toContain('Lucas');
    expect(sentReceipts[0]?.body).toContain('Sua conta Pasillo está ativa');

    const intent: CanonicalTransferIntent = {
      intentId: 'wint_i18n_transfer_1',
      customerId: 'cust_i18n_pt',
      lane: 'customer_self_custody',
      actionKind: 'p2p_fiat_transfer',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: wallet.stellarAddress,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      beneficiaryId: 'ben_i18n',
      amountMinor: '500000000',
      feeMinor: '0',
      displayCurrency: 'USD',
      displayAmountCents: 5_000,
      displayFeeCents: 0,
      nonce: 'i18n_nonce_1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    };
    const prepared = await prepAdapter.prepareTransaction({
      account: {
        accountId: 'swa_i18n',
        customerId: 'cust_i18n_pt',
        lane: 'customer_self_custody',
        family: 'stellar',
        network: 'stellar-testnet',
        address: wallet.stellarAddress,
        contractVersion: 'oz-stellar-accounts@0.8.0',
        codeHashOrWasmHash: STELLAR_PINNED_CONTRACTS.accountWasmHashV080,
        primaryPasskeyId: bytesToBase64Url(new TextEncoder().encode('cred_lucas_pt')),
        recoveryGuardianIds: [],
        deployed: true,
        createdAt: new Date().toISOString(),
      },
      intent,
    });
    const simulation = await prepAdapter.simulateTransaction({ prepared });

    const stageRes = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_i18n_pt',
        recipientDisplayName: 'Maria',
        bankDisplayName: 'MoneyGram Access',
        destinationCity: 'Quito',
        prepared,
        simulation,
      }),
    });
    expect(stageRes.status).toBe(201);
    const staged = (await stageRes.json()) as { intentId: string; token: string };

    const walletFallbackRes = await app.request(
      `/approve/${staged.intentId}?token=${encodeURIComponent(staged.token)}`
    );
    expect(walletFallbackRes.status).toBe(200);
    const ptFallbackHtml = await walletFallbackRes.text();
    expect(ptFallbackHtml).toContain('<html lang="pt" dir="ltr">');
    expect(ptFallbackHtml).toContain('Confirmar transferência');
    expect(ptFallbackHtml).toContain('<span dir="ltr">$50.00 USD</span>');
    expect(() => assertFiatCustomerCopy(stripTagsAndAssets(ptFallbackHtml))).not.toThrow();

    const arRes = await app.request(
      `/approve/${staged.intentId}?token=${encodeURIComponent(staged.token)}&lang=ar`
    );
    expect(arRes.status).toBe(200);
    const arHtml = await arRes.text();
    expect(arHtml).toContain('<html lang="ar" dir="rtl">');
    expect(arHtml).toContain('.row strong { font-weight:600; text-align:end; }');
    expect(arHtml).toContain(
      '[dir="rtl"] * { letter-spacing: 0 !important; text-transform: none !important; }'
    );
    expect(arHtml).toContain('<span dir="ltr">$50.00 USD</span>');
    expect(() => assertFiatCustomerCopy(stripTagsAndAssets(arHtml))).not.toThrow();
    const arScript = arHtml.match(/<script>([\s\S]*?)<\/script>/)?.[1];
    expect(arScript).toBeDefined();
    expect(() => new Function(arScript ?? '')).not.toThrow();

    const enRes = await app.request(
      `/approve/${staged.intentId}?token=${encodeURIComponent(staged.token)}&lang=en`
    );
    expect(enRes.status).toBe(200);
    const enHtml = await enRes.text();
    expect(enHtml).toContain('<html lang="en" dir="ltr">');
    expect(enHtml).toContain('You send');

    const esRes = await app.request(
      `/approve/${staged.intentId}?token=${encodeURIComponent(staged.token)}&lang=es`
    );
    expect(esRes.status).toBe(200);
    const esHtml = await esRes.text();
    expect(esHtml).toContain('<html lang="es" dir="ltr">');
    expect(esHtml).toContain('Envías');

    const missingArRes = await app.request('/approve/wint_missing_404?lang=ar');
    expect(missingArRes.status).toBe(404);
    const missingArHtml = await missingArRes.text();
    expect(missingArHtml).toContain('<html lang="ar" dir="rtl">');

    const missingDefaultRes = await app.request('/approve/wint_missing_404');
    expect(missingDefaultRes.status).toBe(404);
    expect(await missingDefaultRes.text()).toContain('Enlace no encontrado');

    const acceptLangHeaderRes = await app.request('/approve/wint_missing_404', {
      headers: { 'accept-language': 'pt-BR,pt;q=0.9,en;q=0.8' },
    });
    expect(acceptLangHeaderRes.status).toBe(404);
    const acceptLangHtml = await acceptLangHeaderRes.text();
    expect(acceptLangHtml).toContain('<html lang="pt" dir="ltr">');
    expect(acceptLangHtml).toContain('Link não encontrado');

    const sessionLocaleIntent: CanonicalTransferIntent = {
      ...intent,
      intentId: 'wint_i18n_session_en',
      nonce: 'i18n_nonce_en_2',
    };
    const sessionLocalePrepared = await prepAdapter.prepareTransaction({
      account: {
        accountId: 'swa_i18n',
        customerId: 'cust_i18n_pt',
        lane: 'customer_self_custody',
        family: 'stellar',
        network: 'stellar-testnet',
        address: wallet.stellarAddress,
        contractVersion: 'oz-stellar-accounts@0.8.0',
        codeHashOrWasmHash: STELLAR_PINNED_CONTRACTS.accountWasmHashV080,
        primaryPasskeyId: bytesToBase64Url(new TextEncoder().encode('cred_lucas_pt')),
        recoveryGuardianIds: [],
        deployed: true,
        createdAt: new Date().toISOString(),
      },
      intent: sessionLocaleIntent,
    });
    const sessionLocaleSim = await prepAdapter.simulateTransaction({
      prepared: sessionLocalePrepared,
    });
    const sessionLocaleStageRes = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_i18n_pt',
        locale: 'en-US',
        recipientDisplayName: 'Maria',
        bankDisplayName: 'MoneyGram Access',
        destinationCity: 'Quito',
        prepared: sessionLocalePrepared,
        simulation: sessionLocaleSim,
      }),
    });
    expect(sessionLocaleStageRes.status).toBe(201);
    const stagedSessionLocale = (await sessionLocaleStageRes.json()) as {
      intentId: string;
      token: string;
    };
    const sessionPriorityRes = await app.request(
      `/approve/${stagedSessionLocale.intentId}?token=${encodeURIComponent(stagedSessionLocale.token)}`,
      { headers: { 'accept-language': 'es-EC' } }
    );
    expect(sessionPriorityRes.status).toBe(200);
    const sessionPriorityHtml = await sessionPriorityRes.text();
    expect(sessionPriorityHtml).toContain('<html lang="en" dir="ltr">');
    expect(sessionPriorityHtml).toContain('You send');

    const arPrivacyRes = await app.request('/privacy?lang=ar');
    expect(arPrivacyRes.status).toBe(200);
    const arPrivacyHtml = await arPrivacyRes.text();
    expect(arPrivacyHtml).toContain('<html lang="ar" dir="rtl">');
    expect(arPrivacyHtml).toContain('الخصوصية');
    expect(arPrivacyHtml).toContain('/terms?lang=ar');

    const ptTermsRes = await app.request('/terms?lang=pt');
    expect(ptTermsRes.status).toBe(200);
    const ptTermsHtml = await ptTermsRes.text();
    expect(ptTermsHtml).toContain('<html lang="pt" dir="ltr">');
    expect(ptTermsHtml).toContain('Termos de Uso do Pasillo');

    const ptDeletionRes = await app.request('/data-deletion?lang=pt');
    expect(ptDeletionRes.status).toBe(200);
    const ptDeletionHtml = await ptDeletionRes.text();
    expect(ptDeletionHtml).toContain('<html lang="pt" dir="ltr">');
    expect(ptDeletionHtml).toContain('Instruções de Exclusão de Dados do Pasillo');
  });

  test('renders pre-sign Stellar Raven and personal security risk warnings above the Face ID button with raw addresses masked', async () => {
    const store = createMemoryHarnessStore();
    const prepAdapter = createTestStellarAdapter();
    const ravenFetchMock = (async (_input: string | URL | Request, init?: RequestInit) => {
      const parsedBody = JSON.parse(String(init?.body ?? '{}')) as {
        id?: number;
        method?: string;
      };
      if (parsedBody.method === 'simulateTransaction') return TEST_CHAIN_RPC_FETCH(_input, init);
      if (parsedBody.method === 'initialize') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: parsedBody.id ?? 1,
            result: { protocolVersion: '2025-03-26', capabilities: {} },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (parsedBody.method === 'notifications/initialized') {
        return new Response('', { status: 200 });
      }
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: parsedBody.id ?? 2,
          result: {
            content: [
              {
                type: 'text',
                text: 'Advisory: phishing drainer reported on counterparty contract.',
              },
            ],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }) as typeof fetch;

    const app = createWalletApprovalApp({
      store,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      fetchImpl: ravenFetchMock,
    });

    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );
    const regRes = await app.request('/v1/accounts/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_risk_1',
        locale: 'en',
        passkey: {
          credentialId: 'cred_risk_1',
          publicKeySpkiBase64Url: spki,
          rpId: 'approve.pasillo.app',
        },
      }),
    });
    expect(regRes.status).toBe(201);
    const { account } = (await regRes.json()) as {
      account: { address: string; codeHashOrWasmHash: string };
    };

    const intent: CanonicalTransferIntent = {
      intentId: 'wint_risk_warn_1',
      customerId: 'cust_risk_1',
      lane: 'customer_self_custody',
      actionKind: 'p2p_fiat_transfer',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: account.address,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      beneficiaryId: 'ben_unfamiliar',
      amountMinor: '3000000000',
      feeMinor: '0',
      displayCurrency: 'USD',
      displayAmountCents: 30_000,
      displayFeeCents: 0,
      nonce: 'risk_nonce_1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    };
    const prepared = await prepAdapter.prepareTransaction({
      account: {
        accountId: 'swa_risk',
        customerId: 'cust_risk_1',
        lane: 'customer_self_custody',
        family: 'stellar',
        network: 'stellar-testnet',
        address: account.address,
        contractVersion: 'oz-stellar-accounts@0.8.0',
        codeHashOrWasmHash: account.codeHashOrWasmHash,
        primaryPasskeyId: 'cred_risk_1',
        recoveryGuardianIds: [],
        deployed: true,
        createdAt: new Date().toISOString(),
      },
      intent,
    });
    const simulation = await prepAdapter.simulateTransaction({ prepared });

    const stageReq = new Request('http://localhost/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_risk_1',
        recipientDisplayName: 'Nuevo Proveedor',
        bankDisplayName: 'Stellar SEP-24 Anchor',
        destinationCity: 'Quito',
        locale: 'en',
        riskLevel: 'high',
        riskWarnings: [
          `Unfamiliar destination ${STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer} and contract ${account.address} with 0x1111222233334444555566667777888899990000 for USDC Soroban transfer`,
        ],
        prepared,
        simulation,
      }),
    });
    const stageRes = await app.fetch(stageReq, {
      STELLAR_RAVEN_OAUTH_TOKEN: 'raven_test_oauth_token',
      STELLAR_RAVEN_MCP_URL: 'https://raven.test.local/mcp',
    });
    expect(stageRes.status).toBe(201);
    const staged = (await stageRes.json()) as {
      intentId: string;
      token: string;
      riskLevel: string;
      riskWarnings: string[];
    };
    expect(staged.riskLevel).toBe('high');
    expect(staged.riskWarnings.length).toBeGreaterThanOrEqual(2);
    expect(staged.riskWarnings.some((w) => w.includes('security advisory matched'))).toBe(true);

    const prepRes = await app.request(
      `/v1/approvals/${staged.intentId}/prepare?token=${encodeURIComponent(staged.token)}`
    );
    expect(prepRes.status).toBe(200);
    const prepJson = (await prepRes.json()) as { riskLevel: string; riskWarnings: string[] };
    expect(prepJson.riskLevel).toBe('high');
    expect(prepJson.riskWarnings.length).toBeGreaterThanOrEqual(2);

    const htmlRes = await app.request(
      `/approve/${staged.intentId}?token=${encodeURIComponent(staged.token)}`
    );
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).toContain('<html lang="en" dir="ltr">');
    expect(html).toContain('id="risk-warning-box"');
    expect(html).toContain('risk-high');
    expect(html).toContain('Security check');
    expect(html).toContain('Review these warnings before signing with Face ID:');
    expect(html.indexOf('id="risk-warning-box"')).toBeLessThan(html.indexOf('id="approve-btn"'));
    expect(html).not.toContain(STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer);
    expect(html).not.toContain(account.address);
    expect(html).not.toContain('0x1111222233334444555566667777888899990000');
    expect(html).not.toContain('USDC');
    expect(() => assertFiatCustomerCopy(stripTagsAndAssets(html))).not.toThrow();
  });

  test.each(['memory', 'sqlite'] as const)(
    'approves limits and savings, blocks guardian enrollment and settles old guardian receipts in %s',
    async (backend) => {
      const sqlite = backend === 'sqlite' ? createSqliteHarnessStore() : undefined;
      const store = sqlite ?? createMemoryHarnessStore();
      const sentReceipts: Array<{ to: string; body: string }> = [];
      const prepAdapter = createTestStellarAdapter();
      const app = createWalletApprovalApp({
        store,
        stellarAdapter: prepAdapter,
        fetchImpl: savingsRpc({
          receipt: (hash) =>
            hash.endsWith('2')
              ? {
                  owner: account.address,
                  action: 'deposit',
                  amount: 1_000_000_000n,
                  ledger: 6_500_002,
                }
              : {
                  owner: account.address,
                  action: 'withdraw',
                  amount: 400_100_001n,
                  ledger: 6_500_003,
                },
        }),
        origin: 'https://approve.pasillo.app',
        rpId: 'approve.pasillo.app',
        whatsappConfig: {
          whatsappAccessToken: 'wa_test_token',
          whatsappPhoneNumberId: '100200300',
        },
        sendWhatsAppReceiptImpl: async (input) => {
          sentReceipts.push({ to: input.to, body: input.body });
          return {
            ok: true,
            status: 200,
            messageId: `wamid.native.${sentReceipts.length}`,
            responseBody: { messages: [{ id: `wamid.native.${sentReceipts.length}` }] },
          };
        },
      });

      const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
        'sign',
        'verify',
      ]);
      const spki = bytesToBase64Url(
        new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
      );
      const passkey = {
        credentialId: 'cred_native_ops',
        publicKeySpkiBase64Url: spki,
        rpId: 'approve.pasillo.app',
        counter: 0,
        createdAt: new Date().toISOString(),
      };

      const regRes = await app.request('/v1/accounts/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
        body: JSON.stringify({
          customerId: 'cust_native_ops',
          whatsappUserId: '593991234000',
          displayName: 'Diego',
          locale: 'en',
          passkey,
        }),
      });
      expect(regRes.status).toBe(201);
      const owner = (await store.getCustomerWallet('cust_native_ops'))!;
      await store.upsertCustomerWallet({ ...owner, stellarDeployed: true });
      await enableReceipts(store, owner.customerId);
      const { account } = (await regRes.json()) as {
        account: {
          accountId: string;
          address: string;
          codeHashOrWasmHash: string;
          network: 'stellar-testnet';
        };
      };
      const walletAccount = {
        accountId: account.accountId,
        customerId: 'cust_native_ops',
        lane: 'customer_self_custody' as const,
        family: 'stellar' as const,
        network: 'stellar-testnet' as const,
        address: account.address,
        contractVersion: 'oz-stellar-accounts@0.8.0',
        codeHashOrWasmHash: account.codeHashOrWasmHash,
        primaryPasskeyId: passkey.credentialId,
        recoveryGuardianIds: [] as readonly string[],
        deployed: true,
        createdAt: passkey.createdAt,
      };
      await prepAdapter.hydratePasskey(account.address, passkey);

      const limits = {
        dailyLimitCents: 50_000,
        singleTxLimitCents: 20_000,
        currency: 'USD' as const,
      };
      const policyNonce = await accountRuleNonce('wint_policy_update_1', limits);
      const policyStep = await prepAdapter.prepareSpendingLimitRule({
        account: walletAccount,
        spendingLimitStroops: '5000000000',
        periodLedgers: 17_280,
        nonce: policyNonce,
      });
      const policyIntent: CanonicalTransferIntent = {
        intentId: 'wint_policy_update_1',
        customerId: 'cust_native_ops',
        lane: 'customer_self_custody',
        actionKind: 'update_spending_policy',
        family: 'stellar',
        network: 'stellar-testnet',
        walletAddress: account.address,
        asset: 'USDC',
        assetDecimals: 7,
        recipientAddress: account.address,
        beneficiaryId: 'self_policy',
        amountMinor: '5000000000',
        feeMinor: '0',
        displayCurrency: 'USD',
        displayAmountCents: 50_000,
        displayFeeCents: 0,
        nonce: policyNonce,
        expiresAt: policyStep.expiresAt,
        createdAt: new Date().toISOString(),
      };
      const policyIntentHash = await computeIntentHash(policyIntent);
      const boundPolicyStep = { ...policyStep, intentHash: policyIntentHash };
      const policyStage = {
        customerId: 'cust_native_ops',
        channelThreadId: '593991234000',
        sessionKind: 'policy_update',
        locale: 'en',
        recipientDisplayName: 'Daily spending limit',
        bankDisplayName: 'Pasillo Account',
        destinationCity: 'Account security',
        prepared: {
          intent: policyIntent,
          intentHash: policyIntentHash,
          unsignedPayload: JSON.stringify(boundPolicyStep),
          payloadEncoding: 'soroban-auth-xdr',
          sponsorMode: 'oz-channels',
        },
        simulation: {
          ok: true,
          intentHash: policyIntentHash,
          estimatedFeeStroopsOrWei: '150000',
          sponsorAbsorbsGas: true,
          expectedBalanceDeltaMinor: '0',
          warnings: [],
          simulatedAt: new Date().toISOString(),
        },
        steps: [boundPolicyStep],
        actionMetadata: {
          dailyLimitCents: 50_000,
          singleTxLimitCents: 20_000,
          currency: 'USD',
        },
      };
      const wrongPolicy = await app.request('/v1/approvals/intents', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
        body: JSON.stringify({
          ...policyStage,
          actionMetadata: { ...policyStage.actionMetadata, singleTxLimitCents: 30_000 },
        }),
      });
      expect(wrongPolicy.status).toBe(409);
      const policyStageRes = await app.request('/v1/approvals/intents', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
        body: JSON.stringify(policyStage),
      });
      expect(policyStageRes.status).toBe(201);
      const stagedPolicy = (await policyStageRes.json()) as { intentId: string; token: string };

      const policyHtmlRes = await app.request(
        `/approve/${stagedPolicy.intentId}?token=${encodeURIComponent(stagedPolicy.token)}`
      );
      expect(policyHtmlRes.status).toBe(200);
      const policyHtml = await policyHtmlRes.text();
      expect(policyHtml).toContain('Confirm spending limit');
      expect(policyHtml).toContain('$500.00 USD');
      expect(() => assertFiatCustomerCopy(stripTagsAndAssets(policyHtml))).not.toThrow();

      const policyPrepRes = await app.request(
        `/v1/approvals/${stagedPolicy.intentId}/prepare?token=${encodeURIComponent(stagedPolicy.token)}`
      );
      const policyPrep = (await policyPrepRes.json()) as {
        steps: Array<{ kind: string; challengeBase64Url: string }>;
      };
      expect(policyPrep).toMatchObject({ validation: 'transaction', simulationVerified: true });
      expect(policyPrep.steps[0]?.kind).toBe('add_spending_limit_rule');

      const policySig = await signPasskeyAssertion({
        privateKey: kp.privateKey,
        challenge: policyPrep.steps[0]!.challengeBase64Url,
        origin: 'https://approve.pasillo.app',
        rpId: 'approve.pasillo.app',
        signCount: 1,
        format: 'der',
      });
      const policyAuthRes = await app.request(`/v1/approvals/${stagedPolicy.intentId}/authorize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          token: stagedPolicy.token,
          customerId: 'cust_native_ops',
          decision: 'approved',
          passkeyProof: { credentialId: passkey.credentialId, ...policySig },
        }),
      });
      expect(policyAuthRes.status).toBe(200);
      const policyAuthJson = (await policyAuthRes.json()) as {
        ok: boolean;
        onchainPolicy: { dailyLimitCents: number; singleTxLimitCents: number; txHash: string };
        stepSubmissions: Array<{ kind: string; status: string }>;
      };
      expect(policyAuthJson.ok).toBe(true);
      expect(policyAuthJson.stepSubmissions[0]?.kind).toBe('add_spending_limit_rule');
      expect(policyAuthJson.onchainPolicy.dailyLimitCents).toBe(50_000);
      expect(policyAuthJson.onchainPolicy.singleTxLimitCents).toBe(20_000);
      const walletAfterPolicy = await store.getCustomerWallet('cust_native_ops');
      expect(walletAfterPolicy?.onchainPolicy['dailyLimitCents']).toBe(50_000);
      expect(sentReceipts[0]?.body).toContain('*$500.00 USD*');
      expect(sentReceipts[0]?.body).not.toContain('**');

      const guardianTerms = {
        guardianLabel: 'Hermana Ana',
        guardianWaId: '593990001122',
        signerKey: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
        threshold: 1 as const,
      };
      const guardianNonce = await hashSecretToken(
        JSON.stringify(['wint_guardian_update_1', guardianTerms]),
        'pasillo:account-rule:v1'
      );
      const guardianStep = await prepAdapter.prepareGuardianRule({
        name: guardianTerms.guardianLabel,
        account: walletAccount,
        guardianSigners: [
          {
            kind: 'delegated',
            address: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
          },
        ],
        threshold: 1,
        remainingDefaultAdminRules: 1,
        remainingActiveAdminSigners: 1,
        nonce: guardianNonce,
      });
      const guardianIntent: CanonicalTransferIntent = {
        intentId: 'wint_guardian_update_1',
        customerId: 'cust_native_ops',
        lane: 'customer_self_custody',
        actionKind: 'manage_signers',
        family: 'stellar',
        network: 'stellar-testnet',
        walletAddress: account.address,
        asset: 'USDC',
        assetDecimals: 7,
        recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
        beneficiaryId: 'guardian_ana',
        amountMinor: '0',
        feeMinor: '0',
        displayCurrency: 'USD',
        displayAmountCents: 0,
        displayFeeCents: 0,
        nonce: guardianNonce,
        expiresAt: guardianStep.expiresAt,
        createdAt: new Date().toISOString(),
      };
      const guardianIntentHash = await computeIntentHash(guardianIntent);
      const boundGuardianStep = { ...guardianStep, intentHash: guardianIntentHash };
      const guardianStage = {
        customerId: 'cust_native_ops',
        sessionKind: 'guardian_update',
        locale: 'en',
        recipientDisplayName: 'Hermana Ana',
        bankDisplayName: 'Recovery Guardian',
        destinationCity: 'Account security',
        prepared: {
          intent: guardianIntent,
          intentHash: guardianIntentHash,
          unsignedPayload: JSON.stringify(boundGuardianStep),
          payloadEncoding: 'soroban-auth-xdr',
          sponsorMode: 'oz-channels',
        },
        simulation: {
          ok: true,
          intentHash: guardianIntentHash,
          estimatedFeeStroopsOrWei: '150000',
          sponsorAbsorbsGas: true,
          expectedBalanceDeltaMinor: '0',
          warnings: [],
          simulatedAt: new Date().toISOString(),
        },
        steps: [boundGuardianStep],
        actionMetadata: {
          guardianLabel: 'Hermana Ana',
          guardianWaId: '593990001122',
          signerKey: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
          threshold: 1,
        },
      };
      const guardianStageRes = await app.request('/v1/approvals/intents', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
        body: JSON.stringify(guardianStage),
      });
      expect(guardianStageRes.status).toBe(503);
      expect(await guardianStageRes.json()).toMatchObject({ code: 'RECOVERY_UNAVAILABLE' });
      expect(await store.getWalletApprovalSession(guardianIntent.intentId)).toBeNull();

      const stagedGuardian = { intentId: guardianIntent.intentId, token: crypto.randomUUID() };
      const tokenHash = new Bun.CryptoHasher('sha256').update(stagedGuardian.token).digest('hex');
      await store.saveWalletApprovalSession({
        ...guardianStage,
        sessionKind: 'guardian_update',
        intentId: stagedGuardian.intentId,
        workspaceId: DEMO_WORKSPACE_ID,
        tokenHash,
        prepared: { ...guardianStage.prepared, actionMetadata: guardianTerms },
        channelThreadId: null,
        approvalId: null,
        executionResult: null,
        consumedAt: null,
        expiresAt: guardianIntent.expiresAt,
        locale: 'en',
      });
      const guardianHtmlRes = await app.request(
        `/approve/${stagedGuardian.intentId}?token=${stagedGuardian.token}`
      );
      expect(guardianHtmlRes.status).toBe(503);
      expect(await guardianHtmlRes.text()).not.toContain('id="approve-btn"');
      const guardianPrepRes = await app.request(
        `/v1/approvals/${stagedGuardian.intentId}/prepare?token=${stagedGuardian.token}`
      );
      expect(guardianPrepRes.status).toBe(503);
      expect(await guardianPrepRes.json()).toEqual({ ok: false, code: 'RECOVERY_UNAVAILABLE' });

      const guardianSig = await signPasskeyAssertion({
        privateKey: kp.privateKey,
        challenge: guardianStep.authDigestBase64Url,
        origin: 'https://approve.pasillo.app',
        rpId: 'approve.pasillo.app',
        signCount: 2,
        format: 'der',
      });
      const guardianAuthRes = await app.request(
        `/v1/approvals/${stagedGuardian.intentId}/authorize`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            token: stagedGuardian.token,
            customerId: 'cust_native_ops',
            decision: 'approved',
            passkeyProof: { credentialId: passkey.credentialId, ...guardianSig },
          }),
        }
      );
      expect(guardianAuthRes.status).toBe(503);
      expect(await guardianAuthRes.json()).toEqual({ ok: false, code: 'RECOVERY_UNAVAILABLE' });
      expect(await store.listWalletGuardians('cust_native_ops')).toEqual([]);
      expect(await store.getCustomerWallet('cust_native_ops')).toEqual(walletAfterPolicy);

      const now = new Date();
      const legacySubmission = {
        intentId: guardianIntent.intentId,
        intentHash: guardianIntentHash,
        network: guardianIntent.network,
        status: 'submitted',
        txHash: 'a'.repeat(64),
        submittedAt: now.toISOString(),
      };
      await store.consumeWalletApprovalSession({
        intentId: stagedGuardian.intentId,
        tokenHash,
        nowIso: now.toISOString(),
        executionResult: {
          status: 'submitted',
          network: guardianIntent.network,
          txHash: legacySubmission.txHash,
          submission: legacySubmission,
          blockOrLedger: 6_499_999,
          stepSubmissions: [{ ...legacySubmission, kind: 'add_guardian_rule' }],
        },
      });
      const secret = crypto.randomUUID();
      const redeliver = async (intentId: string) => {
        const state = (await store.getWalletApprovalSession(intentId))!.executionResult!;
        const { network, txHash, blockOrLedger, submission, stepSubmissions } = state;
        await store.updateWalletApprovalSessionExecution(
          intentId,
          {
            network,
            txHash,
            blockOrLedger,
            submission,
            stepSubmissions,
            status: 'applying',
            startedAt: now.toISOString(),
          },
          state
        );
        const push = async () => {
          const restarted = createApiApp({ store, liveRpc: false, now: () => now });
          const request = new Request('https://approve.pasillo.app/v1/webhooks/transactions', {
            method: 'POST',
            body: JSON.stringify({ network, txHash, blockOrLedger, status: 'confirmed' }),
          });
          const response = await restarted.fetch(await signServiceRequest(request, secret, now), {
            STELLAR_NETWORK: 'stellar-testnet',
            TRANSACTION_RECEIPT_SECRET: secret,
            APPROVAL_ORIGIN: 'https://approve.pasillo.app',
          });
          expect(response.status).toBe(200);
        };
        await Promise.all([push(), push()]);
        expect((await store.getWalletApprovalSession(intentId))?.executionResult?.['status']).toBe(
          'approved'
        );
      };
      await redeliver(stagedGuardian.intentId);
      const guardians = await store.listWalletGuardians('cust_native_ops');
      expect(guardians).toHaveLength(1);
      expect(guardians[0]).toMatchObject({
        guardianLabel: 'Hermana Ana',
        status: 'active',
        signerKey: guardianTerms.signerKey,
      });
      expect((await store.getCustomerWallet('cust_native_ops'))?.passkeyCounter).toBe(1);
      const newerPolicy = {
        dailyLimitCents: 40_000,
        singleTxLimitCents: 15_000,
        currency: 'USD',
        txHash: 'e'.repeat(64),
        blockOrLedger: 6_500_010,
        updatedAt: new Date(now.getTime() + 1000).toISOString(),
      };
      await store.updateCustomerWalletOnchainPolicy('cust_native_ops', newerPolicy);
      await redeliver(stagedPolicy.intentId);
      expect((await store.getCustomerWallet('cust_native_ops'))?.onchainPolicy).toEqual(
        newerPolicy
      );

      const vault = listStellarYieldVaults('stellar-testnet')[0]!;
      const savingsEnv = { STELLAR_SAVINGS_VAULTS: vault.id };
      await store.upsertCustomerWallet({
        ...(await store.getCustomerWallet('cust_native_ops'))!,
        stellarDeployed: true,
      });
      const depositStep = await prepAdapter.prepareYieldVaultStep({
        account: walletAccount,
        vaultAddress: vault.contractId,
        action: 'deposit',
        amountStroops: '1000000000',
        minAmountStroops: '1000000000',
        nonce: 'yield_dep_1',
      });
      const depositIntent: CanonicalTransferIntent = {
        intentId: 'wint_yield_dep_1',
        customerId: 'cust_native_ops',
        lane: 'customer_self_custody',
        actionKind: 'yield_deposit',
        family: 'stellar',
        network: 'stellar-testnet',
        walletAddress: account.address,
        asset: 'USDC',
        assetDecimals: 7,
        recipientAddress: vault.contractId,
        beneficiaryId: 'vault_savings',
        amountMinor: '1000000000',
        feeMinor: '0',
        displayCurrency: 'USD',
        displayAmountCents: 10_000,
        displayFeeCents: 0,
        nonce: depositStep.nonce,
        expiresAt: depositStep.expiresAt,
        createdAt: new Date().toISOString(),
      };
      const depositHash = await computeIntentHash(depositIntent);
      const boundDepositStep = { ...depositStep, intentHash: depositHash };
      const stageDeposit = (step: typeof boundDepositStep, env = savingsEnv) =>
        app.request(
          '/v1/approvals/intents',
          {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
            body: JSON.stringify({
              customerId: 'cust_native_ops',
              sessionKind: 'yield_deposit',
              locale: 'es',
              recipientDisplayName: 'Bóveda de Ahorro',
              bankDisplayName: 'Ahorro Pasillo',
              destinationCity: 'Rendimiento',
              prepared: {
                intent: depositIntent,
                intentHash: depositHash,
                unsignedPayload: JSON.stringify(step),
                payloadEncoding: 'soroban-auth-xdr',
                sponsorMode: 'oz-channels',
              },
              simulation: {
                ok: true,
                intentHash: depositHash,
                estimatedFeeStroopsOrWei: '150000',
                sponsorAbsorbsGas: true,
                expectedBalanceDeltaMinor: '-1000000000',
                warnings: [],
                simulatedAt: new Date().toISOString(),
              },
              steps: [step],
              actionMetadata: {
                vaultAddress: vault.contractId,
                protocol: vault.protocol,
                vaultName: 'Bóveda de Ahorro',
                assetCode: 'USDC',
                amountCents: 10_000,
                apyBps: 520,
              },
            }),
          },
          env
        );
      const different = await prepAdapter.prepareYieldVaultStep({
        account: walletAccount,
        vaultAddress: vault.contractId,
        action: 'deposit',
        amountStroops: '1100000000',
        minAmountStroops: '1100000000',
        nonce: depositStep.nonce,
        expiresAt: depositStep.expiresAt,
        expirationLedger: depositStep.expirationLedger,
      });
      expect((await stageDeposit(boundDepositStep, { STELLAR_SAVINGS_VAULTS: '' })).status).toBe(
        409
      );
      await Promise.all(
        [
          { hostFunctionXdr: different.hostFunctionXdr },
          { authEntryXdr: different.authEntryXdr },
          { authDigestHex: different.authDigestHex },
          { contextRuleIds: [1] },
          { nonce: 'unrelated' },
        ].map(async (change) => {
          const changed = await stageDeposit({ ...boundDepositStep, ...change });
          expect(changed.status).toBe(409);
          expect(await changed.json()).toMatchObject({ code: 'SAVINGS_MISMATCH' });
        })
      );
      expect(await store.getWalletApprovalSession(depositIntent.intentId)).toBeNull();
      const depStageRes = await stageDeposit(boundDepositStep);
      expect(depStageRes.status).toBe(201);
      const stagedDep = (await depStageRes.json()) as { intentId: string; token: string };

      const depHtmlRes = await app.request(
        `/approve/${stagedDep.intentId}?token=${encodeURIComponent(stagedDep.token)}`
      );
      expect(depHtmlRes.status).toBe(200);
      const depHtml = await depHtmlRes.text();
      expect(depHtml).toContain('Confirmar depósito de ahorro');
      expect(depHtml).toContain('$100.00 USD');
      expect(depHtml).not.toContain('5.20%');
      expect(depHtml).toContain(vault.name);
      expect(
        JSON.stringify((await store.getWalletApprovalSession(stagedDep.intentId))?.prepared)
      ).not.toContain('apyBps');
      expect(() => assertFiatCustomerCopy(stripTagsAndAssets(depHtml))).not.toThrow();

      const depPrepRes = await app.request(
        `/v1/approvals/${stagedDep.intentId}/prepare?token=${encodeURIComponent(stagedDep.token)}`
      );
      const depPrep = (await depPrepRes.json()) as {
        steps: Array<{ kind: string; challengeBase64Url: string }>;
      };
      const depSig = await signPasskeyAssertion({
        privateKey: kp.privateKey,
        challenge: depPrep.steps[0]!.challengeBase64Url,
        origin: 'https://approve.pasillo.app',
        rpId: 'approve.pasillo.app',
        signCount: 3,
        format: 'der',
      });
      const depAuthRes = await app.request(
        `/v1/approvals/${stagedDep.intentId}/authorize`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            token: stagedDep.token,
            customerId: 'cust_native_ops',
            decision: 'approved',
            passkeyProof: { credentialId: passkey.credentialId, ...depSig },
          }),
        },
        savingsEnv
      );
      expect(depAuthRes.status).toBe(200);
      expect(await store.listYieldPositions('cust_native_ops')).toEqual([]);
      expect(await depAuthRes.json()).toMatchObject({
        savings: { amountMinor: '1000000000', amountDisplayCents: 10000 },
      });

      const withdrawStep = await prepAdapter.prepareYieldVaultStep({
        account: walletAccount,
        vaultAddress: vault.contractId,
        action: 'withdraw',
        amountStroops: '400000000',
        minAmountStroops: '400000000',
        nonce: 'yield_wdr_1',
      });
      const withdrawIntent: CanonicalTransferIntent = {
        ...depositIntent,
        intentId: 'wint_yield_wdr_1',
        actionKind: 'yield_withdraw',
        amountMinor: '400000000',
        displayAmountCents: 4_000,
        nonce: withdrawStep.nonce,
        expiresAt: withdrawStep.expiresAt,
      };
      const withdrawHash = await computeIntentHash(withdrawIntent);
      const boundWithdrawStep = { ...withdrawStep, intentHash: withdrawHash };
      const wdrStageRes = await app.request(
        '/v1/approvals/intents',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
          body: JSON.stringify({
            customerId: 'cust_native_ops',
            sessionKind: 'yield_withdraw',
            recipientDisplayName: 'Bóveda de Ahorro',
            bankDisplayName: 'Ahorro Pasillo',
            destinationCity: 'Rendimiento',
            prepared: {
              intent: withdrawIntent,
              intentHash: withdrawHash,
              unsignedPayload: JSON.stringify(boundWithdrawStep),
              payloadEncoding: 'soroban-auth-xdr',
              sponsorMode: 'oz-channels',
            },
            simulation: {
              ok: true,
              intentHash: withdrawHash,
              estimatedFeeStroopsOrWei: '150000',
              sponsorAbsorbsGas: true,
              expectedBalanceDeltaMinor: '400000000',
              warnings: [],
              simulatedAt: new Date().toISOString(),
            },
            steps: [boundWithdrawStep],
            actionMetadata: {
              vaultAddress: vault.contractId,
              protocol: vault.protocol,
              amountCents: 4_000,
            },
          }),
        },
        savingsEnv
      );
      expect(wdrStageRes.status).toBe(201);
      const stagedWdr = (await wdrStageRes.json()) as { intentId: string; token: string };
      const wdrPrepRes = await app.request(
        `/v1/approvals/${stagedWdr.intentId}/prepare?token=${encodeURIComponent(stagedWdr.token)}`
      );
      const wdrPrep = (await wdrPrepRes.json()) as {
        steps: Array<{ challengeBase64Url: string }>;
      };
      const wdrSig = await signPasskeyAssertion({
        privateKey: kp.privateKey,
        challenge: wdrPrep.steps[0]!.challengeBase64Url,
        origin: 'https://approve.pasillo.app',
        rpId: 'approve.pasillo.app',
        signCount: 4,
        format: 'der',
      });
      const authorizeWithdrawal = (env: typeof savingsEnv) =>
        app.request(
          `/v1/approvals/${stagedWdr.intentId}/authorize`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              token: stagedWdr.token,
              customerId: 'cust_native_ops',
              decision: 'approved',
              passkeyProof: { credentialId: passkey.credentialId, ...wdrSig },
            }),
          },
          env
        );
      expect((await authorizeWithdrawal({ STELLAR_SAVINGS_VAULTS: '' })).status).toBe(409);
      expect((await store.getWalletApprovalSession(stagedWdr.intentId))?.consumedAt).toBeNull();
      const wdrAuthRes = await authorizeWithdrawal(savingsEnv);
      expect(wdrAuthRes.status).toBe(200);
      expect(await store.listYieldPositions('cust_native_ops')).toEqual([]);
      expect(await wdrAuthRes.json()).toMatchObject({
        savings: { amountMinor: '400100001', amountDisplayCents: 4001 },
      });
      const events = await store.listWalletCashflowEvents({
        customerId: 'cust_native_ops',
        fromMs: 0,
        toMs: Date.now() + 1_000,
      });
      expect(events).toHaveLength(2);
      expect(events.find((event) => event.kind === 'savings_deposit')).toMatchObject({
        amountMinor: '1000000000',
        amountDisplayCents: 10000,
      });
      expect(events.find((event) => event.kind === 'savings_withdraw')).toMatchObject({
        amountMinor: '400100001',
        amountDisplayCents: 4001,
      });
      sqlite?.close();
    }
  );

  test('executes claimable_link and anchor_cashout ceremonies and serves localized /claim/:claimId, /v1/claims/:claimId/redeem, and /pay/:requestId', async () => {
    const store = createMemoryHarnessStore();
    const app = createWalletApprovalApp({
      store,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
    });
    const senderKp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const senderSpki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', senderKp.publicKey))
    );
    const senderReg = await app.request('/v1/accounts/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_link_sender',
        displayName: 'Valentina',
        locale: 'es',
        passkey: {
          credentialId: 'cred_link_sender',
          publicKeySpkiBase64Url: senderSpki,
          rpId: 'approve.pasillo.app',
        },
      }),
    });
    expect(senderReg.status).toBe(201);
    const { account: senderAccount } = (await senderReg.json()) as {
      account: { address: string };
    };

    const escrow = Keypair.random();
    const claimIntent: CanonicalTransferIntent = {
      intentId: 'wint_claimable_1',
      customerId: 'cust_link_sender',
      lane: 'customer_self_custody',
      actionKind: 'claimable_payment_link',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: senderAccount.address,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: escrow.publicKey(),
      beneficiaryId: 'claim_gift',
      amountMinor: '250000000',
      feeMinor: '0',
      displayCurrency: 'USD',
      displayAmountCents: 2_500,
      displayFeeCents: 0,
      nonce: 'claim_nonce_1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    };
    const claimPayment = await prepareTestTransfer(claimIntent);
    const claimStageRes = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_link_sender',
        sessionKind: 'claimable_link',
        recipientDisplayName: 'Regalo para Camila',
        bankDisplayName: 'Enlace Pasillo',
        destinationCity: 'Cobro directo',
        ...claimPayment,
        actionMetadata: {
          claimCode: 'secret_claim_code_42',
          recipientHint: 'Feliz cumple',
          amountCents: 2_500,
          currency: 'USD',
        },
      }),
    });
    expect(claimStageRes.status).toBe(201);
    const stagedClaim = (await claimStageRes.json()) as { intentId: string; token: string };

    const claimApproveHtmlRes = await app.request(
      `/approve/${stagedClaim.intentId}?token=${encodeURIComponent(stagedClaim.token)}`
    );
    expect(claimApproveHtmlRes.status).toBe(200);
    const claimApproveHtml = await claimApproveHtmlRes.text();
    expect(claimApproveHtml).toContain('Confirmar enlace de pago');
    expect(claimApproveHtml).toContain('$25.00 USD');
    expect(() => assertFiatCustomerCopy(stripTagsAndAssets(claimApproveHtml))).not.toThrow();

    const claimPrepRes = await app.request(
      `/v1/approvals/${stagedClaim.intentId}/prepare?token=${encodeURIComponent(stagedClaim.token)}`
    );
    const claimPrep = (await claimPrepRes.json()) as { webAuthnChallenge: string };
    const claimSig = await signPasskeyAssertion({
      privateKey: senderKp.privateKey,
      challenge: claimPrep.webAuthnChallenge,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 1,
      format: 'der',
    });
    const claimAuthRes = await app.request(
      `/v1/approvals/${stagedClaim.intentId}/authorize`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          token: stagedClaim.token,
          customerId: 'cust_link_sender',
          decision: 'approved',
          passkeyProof: { credentialId: 'cred_link_sender', ...claimSig },
        }),
      },
      { STELLAR_CLAIM_ESCROW_SECRET: escrow.secret() }
    );
    expect(claimAuthRes.status).toBe(200);
    const claimAuthJson = (await claimAuthRes.json()) as {
      ok: boolean;
      claimableLink: { id: string; status: string };
      claimUrl: string;
    };
    expect(claimAuthJson.ok).toBe(true);
    expect(claimAuthJson.claimableLink.status).toBe('funded');
    const claimUrl = new URL(claimAuthJson.claimUrl);
    expect(claimUrl.search).toBe('');
    const claimCode = new URLSearchParams(claimUrl.hash.split('?')[1]).get('code');
    expect(claimCode).toMatch(/^[0-9a-f]{48,}$/);
    expect(claimCode).not.toBe('secret_claim_code_42');
    expect(claimAuthJson.claimUrl).toContain(
      `/wallet/#claim?id=${claimAuthJson.claimableLink.id}&code=${claimCode}`
    );

    const wrongCodePageRes = await app.request(
      `/claim/${claimAuthJson.claimableLink.id}?code=wrong_code`
    );
    expect(wrongCodePageRes.status).toBe(401);

    const arClaimPageRes = await app.request(
      `/claim/${claimAuthJson.claimableLink.id}?code=${claimCode}&lang=ar`
    );
    expect(arClaimPageRes.status).toBe(200);
    expect(arClaimPageRes.headers.get('x-robots-tag')).toContain('noindex');
    expect(arClaimPageRes.headers.get('x-frame-options')).toBe('DENY');
    expect(arClaimPageRes.headers.get('content-security-policy')).toContain(
      "frame-ancestors 'none'"
    );
    const arClaimHtml = await arClaimPageRes.text();
    expect(arClaimHtml).toContain('<html lang="ar" dir="rtl">');
    expect(arClaimHtml).toContain('<span dir="ltr">$25.00 USD</span>');
    expect(arClaimHtml).toContain('Valentina');
    expect(() => assertFiatCustomerCopy(stripTagsAndAssets(arClaimHtml))).not.toThrow();
    const claimScript = arClaimHtml.match(/<script>([\s\S]*?)<\/script>/)?.[1];
    expect(claimScript).toBeDefined();
    expect(() => new Function(claimScript ?? '')).not.toThrow();

    const unonboardedRedeemRes = await app.request(
      `/v1/claims/${claimAuthJson.claimableLink.id}/redeem`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          customerId: 'cust_not_onboarded',
          code: claimCode,
        }),
      }
    );
    expect(unonboardedRedeemRes.status).toBe(400);
    const badCodeRedeemRes = await app.request(
      '/v1/claims/' + claimAuthJson.claimableLink.id + '/redeem',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: 'invalid_claim_code_42' }),
      }
    );
    expect(badCodeRedeemRes.status).toBe(401);
    expect((await store.getClaimablePaymentLink(claimAuthJson.claimableLink.id))?.status).toBe(
      'funded'
    );

    const nonRequestPayRes = await app.request(`/pay/${claimAuthJson.claimableLink.id}`);
    expect(nonRequestPayRes.status).toBe(404);

    const payRequest = await store.saveClaimablePaymentLink({
      id: 'preq_dinner_1',
      workspaceId: DEMO_WORKSPACE_ID,
      senderCustomerId: 'cust_link_sender',
      kind: 'payment_request',
      claimCodeHash: 'pay_req_hash_1',
      recipientHint: 'Cena compartida',
      amountCents: 4_500,
      currency: 'USD',
      status: 'open',
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    const ptPayPageRes = await app.request(`/pay/${payRequest.id}?lang=pt`);
    expect(ptPayPageRes.status).toBe(200);
    expect(ptPayPageRes.headers.get('x-robots-tag')).toContain('noindex');
    expect(ptPayPageRes.headers.get('x-frame-options')).toBe('DENY');
    expect(ptPayPageRes.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    const ptPayHtml = await ptPayPageRes.text();
    expect(ptPayHtml).toContain('<html lang="pt" dir="ltr">');
    expect(ptPayHtml).toContain('Pasillo · Solicitação de pagamento');
    expect(ptPayHtml).toContain('<span dir="ltr">$45.00 USD</span>');
    expect(ptPayHtml).toContain('Valentina');
    expect(ptPayHtml).toContain('Revisar pagamento');
    expect(ptPayHtml).toContain('/wallet/?lang=pt#pay?id=preq_dinner_1');
    expect(() => assertFiatCustomerCopy(stripTagsAndAssets(ptPayHtml))).not.toThrow();

    const arPayPageRes = await app.request(`/pay/${payRequest.id}?lang=ar`);
    expect(arPayPageRes.status).toBe(200);
    expect(arPayPageRes.headers.get('x-robots-tag')).toContain('noindex');
    const arPayHtml = await arPayPageRes.text();
    expect(arPayHtml).toContain('<html lang="ar" dir="rtl">');
    expect(arPayHtml).toContain('Pasillo · طلب دفع');
    expect(arPayHtml).toContain('مراجعة الدفعة');
    expect(arPayHtml).toContain('/wallet/?lang=ar#pay?id=preq_dinner_1');
    expect(() => assertFiatCustomerCopy(stripTagsAndAssets(arPayHtml))).not.toThrow();

    const anchorIntent: CanonicalTransferIntent = {
      intentId: 'wint_anchor_cashout_1',
      customerId: 'cust_link_sender',
      lane: 'customer_self_custody',
      actionKind: 'anchor_cashout',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: senderAccount.address,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      beneficiaryId: 'anc_sep24_1',
      amountMinor: '750000000',
      feeMinor: '0',
      displayCurrency: 'USD',
      displayAmountCents: 7_500,
      displayFeeCents: 0,
      nonce: 'anchor_nonce_1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    };
    await stageWithdrawalInstruction(store, anchorIntent, new Date());
    const cashPayment = await prepareTestTransfer(anchorIntent);
    const anchorStageRes = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_link_sender',
        sessionKind: 'anchor_cashout',
        recipientDisplayName: 'Retiro local',
        bankDisplayName: 'Test Anchor',
        destinationCity: 'Quito',
        ...cashPayment,
        actionMetadata: {
          anchorSessionId: anchorIntent.beneficiaryId,
          anchorDomain: 'testanchor.stellar.org',
          kind: 'withdraw',
          assetCode: 'USD',
          amountCents: 7_500,
        },
      }),
    });
    expect(anchorStageRes.status).toBe(201);
    const stagedAnchor = (await anchorStageRes.json()) as { intentId: string; token: string };

    const anchorHtmlRes = await app.request(
      `/approve/${stagedAnchor.intentId}?token=${encodeURIComponent(stagedAnchor.token)}`
    );
    expect(anchorHtmlRes.status).toBe(200);
    const anchorHtml = await anchorHtmlRes.text();
    expect(anchorHtml).toContain('Confirmar retiro local');
    expect(anchorHtml).toContain('$75.00 USD');
    expect(() => assertFiatCustomerCopy(stripTagsAndAssets(anchorHtml))).not.toThrow();

    const anchorPrepRes = await app.request(
      `/v1/approvals/${stagedAnchor.intentId}/prepare?token=${encodeURIComponent(stagedAnchor.token)}`
    );
    const anchorPrep = (await anchorPrepRes.json()) as { webAuthnChallenge: string };
    const anchorSig = await signPasskeyAssertion({
      privateKey: senderKp.privateKey,
      challenge: anchorPrep.webAuthnChallenge,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 2,
      format: 'der',
    });
    const anchorAuthRes = await app.request(`/v1/approvals/${stagedAnchor.intentId}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: stagedAnchor.token,
        customerId: 'cust_link_sender',
        decision: 'approved',
        passkeyProof: { credentialId: 'cred_link_sender', ...anchorSig },
      }),
    });
    expect(anchorAuthRes.status).toBe(200);
    const anchorAuthJson = (await anchorAuthRes.json()) as {
      ok: boolean;
      anchorSession: {
        id: string;
        status: string;
        interactiveUrl: string | null;
        stellarTxHash: string;
      };
    };
    expect(anchorAuthJson.ok).toBe(true);
    expect(anchorAuthJson.anchorSession.id).toBe('anc_sep24_1');
    expect(anchorAuthJson.anchorSession.status).toBe('pending_anchor');
    expect(anchorAuthJson.anchorSession.interactiveUrl).toBeNull();
    const persistedAnchors = await store.listAnchorSessions('cust_link_sender');
    expect(persistedAnchors).toHaveLength(1);
    expect(persistedAnchors[0]?.id).toBe('anc_sep24_1');
    expect(persistedAnchors[0]?.stellarTxHash).toBeTruthy();
  });

  test('persists durable remittance_settlements with PAS-... referenceCode, qualifies referrals, and serves live PNG/SVG receipts', async () => {
    const store = createMemoryHarnessStore();
    const prepAdapter = createTestStellarAdapter();
    const app = createWalletApprovalApp({
      sessionSecret: () => 'test-receipt-grants-for-passkey',
      store,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
    });

    const referrer = await store.getOrCreateReferralCode(DEMO_WORKSPACE_ID, 'cust_referrer_1');
    const claimed = await store.claimReferral(referrer.referralCode, 'cust_referred_sender');
    expect(claimed?.status).toBe('claimed');

    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );
    const credId = bytesToBase64Url(new TextEncoder().encode('cred_referred_sender'));
    const regRes = await app.request('/v1/accounts/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_referred_sender',
        workspaceId: DEMO_WORKSPACE_ID,
        displayName: 'Andrés',
        passkey: {
          credentialId: credId,
          publicKeySpkiBase64Url: spki,
          rpId: 'approve.pasillo.app',
        },
      }),
    });
    expect(regRes.status).toBe(201);
    const { account } = (await regRes.json()) as {
      account: { address: string; codeHashOrWasmHash: string };
    };

    const intent: CanonicalTransferIntent = {
      intentId: 'wint_settlement_ref_1',
      customerId: 'cust_referred_sender',
      lane: 'customer_self_custody',
      actionKind: 'p2p_fiat_transfer',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: account.address,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      beneficiaryId: 'ben_abuela_ec',
      amountMinor: '2000000000',
      feeMinor: '0',
      displayCurrency: 'USD',
      displayAmountCents: 20_000,
      displayFeeCents: 0,
      nonce: 'settlement_ref_nonce_1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    };
    const prepared = await prepAdapter.prepareTransaction({
      account: {
        accountId: 'swa_ref_sender',
        customerId: 'cust_referred_sender',
        lane: 'customer_self_custody',
        family: 'stellar',
        network: 'stellar-testnet',
        address: account.address,
        contractVersion: 'oz-stellar-accounts@0.8.0',
        codeHashOrWasmHash: account.codeHashOrWasmHash,
        primaryPasskeyId: credId,
        recoveryGuardianIds: [],
        deployed: true,
        createdAt: new Date().toISOString(),
      },
      intent,
    });
    const simulation = await prepAdapter.simulateTransaction({ prepared });

    const withFee = { ...intent, feeMinor: '8000000', displayFeeCents: 80 };
    const withFeeHash = await computeIntentHash(withFee);
    const phantomFee = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: intent.customerId,
        workspaceId: DEMO_WORKSPACE_ID,
        recipientDisplayName: 'Abuela Rosa',
        bankDisplayName: 'Pasillo',
        prepared: { ...prepared, intent: withFee, intentHash: withFeeHash },
        simulation: { ...simulation, intentHash: withFeeHash },
      }),
    });
    expect(phantomFee.status).toBe(400);
    expect(await phantomFee.json()).toMatchObject({ code: 'UNSUPPORTED_TRANSFER_FEE' });

    const unsupported = { ...intent, actionKind: 'fiat_remittance_payout' as const };
    const unsupportedHash = await computeIntentHash(unsupported);
    const rejected = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: intent.customerId,
        workspaceId: DEMO_WORKSPACE_ID,
        recipientDisplayName: 'Abuela Rosa',
        bankDisplayName: 'Pasillo',
        prepared: { ...prepared, intent: unsupported, intentHash: unsupportedHash },
        simulation: { ...simulation, intentHash: unsupportedHash },
      }),
    });
    expect(rejected.status).toBe(503);
    expect(await rejected.json()).toMatchObject({ code: 'PAYOUT_PROVIDER_REQUIRED' });
    const stageRes = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_referred_sender',
        workspaceId: DEMO_WORKSPACE_ID,
        recipientDisplayName: 'Abuela Rosa',
        bankDisplayName: 'Pasillo',
        destinationCity: 'Pasillo',
        actionMetadata: {
          corridor: 'US-EC',
          deliveryRail: 'cash_pickup',
          receiveCurrency: 'EUR',
          receiveAmountCents: 19_920,
        },
        prepared,
        simulation,
      }),
    });
    expect(stageRes.status).toBe(201);
    const staged = (await stageRes.json()) as { intentId: string; token: string };

    const prepRes = await app.request(
      `/v1/approvals/${staged.intentId}/prepare?token=${encodeURIComponent(staged.token)}`
    );
    const prepJson = (await prepRes.json()) as { webAuthnChallenge: string };
    const signed = await signPasskeyAssertion({
      privateKey: kp.privateKey,
      challenge: prepJson.webAuthnChallenge,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 1,
      format: 'der',
    });

    const authRes = await app.request(
      `/v1/approvals/${staged.intentId}/authorize`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          token: staged.token,
          customerId: 'cust_referred_sender',
          decision: 'approved',
          passkeyProof: { credentialId: credId, ...signed },
        }),
      },
      { REFERRAL_REWARD_CENTS: '1000' }
    );
    expect(authRes.status).toBe(200);
    const authJson = (await authRes.json()) as {
      ok: boolean;
      referenceCode: string;
      receiptPngUrl: string;
      receiptSvgUrl: string;
      referralCode: string;
      submission: { txHash: string };
      settlement: {
        settlementId: string;
        referenceCode: string;
        walletTxHash: string;
        status: string;
      };
      qualifiedReferral: {
        status: string;
        rewardCents: number;
        qualifyingSettlementId: string;
      };
    };
    expect(authJson.ok).toBe(true);
    expect(authJson.referenceCode).toMatch(/^PAS-[0-9A-F]{8}$/);
    expect(authJson.receiptPngUrl).toStartWith(`/v1/receipts/${authJson.referenceCode}.png?grant=`);
    expect(authJson.receiptSvgUrl).toStartWith(`/v1/receipts/${authJson.referenceCode}.svg?grant=`);
    expect(authJson.referralCode).toMatch(/^INV-[0-9A-F]{16}$/);
    expect(authJson.settlement.status).toBe('paid');
    expect(authJson.settlement.walletTxHash).toBe(authJson.submission.txHash);
    expect(authJson.qualifiedReferral.status).toBe('qualified');
    expect(authJson.qualifiedReferral.rewardCents).toBe(1000);
    expect(authJson.qualifiedReferral.qualifyingSettlementId).toBe(
      authJson.settlement.settlementId
    );

    const persistedSettlement = await store.getRemittanceSettlementByReference(
      authJson.referenceCode
    );
    expect(persistedSettlement).not.toBeNull();
    expect(persistedSettlement?.status).toBe('paid');
    expect(persistedSettlement?.walletTxHash).toBe(authJson.submission.txHash);
    expect(persistedSettlement).toMatchObject({
      deliveryRail: 'mobile_wallet',
      corridor: 'USD-USD',
      providerName: 'Pasillo',
      receiveAmountCents: 20_000,
    });

    const referrerList = await store.listReferralsByReferrer('cust_referrer_1');
    expect(
      referrerList.some((item) => item.status === 'qualified' && item.rewardCents === 1000)
    ).toBe(true);

    const pngRes = await app.request(authJson.receiptPngUrl);
    expect(pngRes.status).toBe(200);
    expect(pngRes.headers.get('content-type')).toBe('image/png');
    expect(pngRes.headers.get('x-robots-tag')).toContain('noindex');
    expect(pngRes.headers.get('x-frame-options')).toBe('DENY');
    expect(pngRes.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    const pngBytes = new Uint8Array(await pngRes.arrayBuffer());
    expect(Array.from(pngBytes.subarray(0, 8))).toEqual([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);

    const svgRes = await app.request(authJson.receiptSvgUrl);
    expect(svgRes.status).toBe(200);
    expect(svgRes.headers.get('x-robots-tag')).toContain('noindex');
    expect(svgRes.headers.get('content-type')).toContain('image/svg+xml');
    const svgText = await svgRes.text();
    expect(svgText).toContain('<svg');
    expect(svgText).toContain(authJson.referenceCode);
    expect(svgText).toContain('Abuela Rosa');
    expect(svgText).toContain(authJson.referralCode);

    const missingReceiptRes = await app.request('/v1/receipts/PAS-UNKNOWN99.png');
    expect(missingReceiptRes.status).toBe(404);
    const badExtRes = await app.request(`/v1/receipts/${authJson.referenceCode}.jpg`);
    expect(badExtRes.status).toBe(404);
  });

  test('renders Felix-grade staged choreography, monospace PAS-... reference, receipt download, and WhatsApp referral CTA on /approve and polishes /pay without crypto jargon', async () => {
    const store = createMemoryHarnessStore();
    const prepAdapter = createTestStellarAdapter();
    const app = createWalletApprovalApp({
      store,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
    });

    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );
    const credId = bytesToBase64Url(new TextEncoder().encode('cred_felix_ui'));
    const regRes = await app.request('/v1/accounts/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_felix_ui',
        workspaceId: DEMO_WORKSPACE_ID,
        displayName: 'Lucía',
        locale: 'es',
        passkey: {
          credentialId: credId,
          publicKeySpkiBase64Url: spki,
          rpId: 'approve.pasillo.app',
        },
      }),
    });
    expect(regRes.status).toBe(201);
    const { account } = (await regRes.json()) as {
      account: { address: string; codeHashOrWasmHash: string };
    };

    const intent: CanonicalTransferIntent = {
      intentId: 'wint_felix_choreo_1',
      customerId: 'cust_felix_ui',
      lane: 'customer_self_custody',
      actionKind: 'p2p_fiat_transfer',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: account.address,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      beneficiaryId: 'ben_mama_felix',
      amountMinor: '1000000000',
      feeMinor: '0',
      displayCurrency: 'USD',
      displayAmountCents: 10_000,
      displayFeeCents: 0,
      nonce: 'felix_choreo_nonce_1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    };
    const prepared = await prepAdapter.prepareTransaction({
      account: {
        accountId: 'swa_felix_ui',
        customerId: 'cust_felix_ui',
        lane: 'customer_self_custody',
        family: 'stellar',
        network: 'stellar-testnet',
        address: account.address,
        contractVersion: 'oz-stellar-accounts@0.8.0',
        codeHashOrWasmHash: account.codeHashOrWasmHash,
        primaryPasskeyId: credId,
        recoveryGuardianIds: [],
        deployed: true,
        createdAt: new Date().toISOString(),
      },
      intent,
    });
    const simulation = await prepAdapter.simulateTransaction({ prepared });
    const stageRes = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_felix_ui',
        workspaceId: DEMO_WORKSPACE_ID,
        recipientDisplayName: 'Mamá Elena',
        bankDisplayName: 'MoneyGram Access',
        destinationCity: 'Quito, Ecuador',
        prepared,
        simulation,
      }),
    });
    const staged = (await stageRes.json()) as { intentId: string; token: string };

    const htmlRes = await app.request(
      `/approve/${staged.intentId}?token=${encodeURIComponent(staged.token)}`
    );
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get('x-frame-options')).toBe('DENY');
    expect(htmlRes.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    const html = await htmlRes.text();
    expect(html).toContain('Verificando identidad con passkey...');
    expect(html).toContain('Enviando en red segura...');
    expect(html).toContain('¡Listo! Tu envío se completó');
    expect(html).toContain('Número de referencia');
    expect(html).toContain('Descargar comprobante');
    expect(html).toContain('Recomendar por WhatsApp');
    expect(html).toContain('https://wa.me/?text=');
    expect(html).not.toContain('USDC');
    expect(() => assertFiatCustomerCopy(stripTagsAndAssets(html))).not.toThrow();

    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    expect(scriptMatch?.[1]).toBeDefined();

    const els: Record<string, RichFakeDomElement> = {
      'approve-btn': makeRichFakeDomElement('Confirmar con huella o Face ID'),
      'cancel-btn': makeRichFakeDomElement('Cancelar envío'),
      'stage-tracker': makeRichFakeDomElement('', true),
      'stage-step-1': makeRichFakeDomElement('Verificando identidad con passkey...'),
      'stage-step-2': makeRichFakeDomElement('Enviando en red segura...'),
      'stage-step-3': makeRichFakeDomElement('¡Listo! Tu envío se completó'),
      'status-box': makeRichFakeDomElement('', true),
      'error-box': makeRichFakeDomElement('', true),
      'receipt-box': makeRichFakeDomElement('', true),
      'receipt-done-headline': makeRichFakeDomElement('¡Listo! Tu envío se completó', true),
      'receipt-summary': makeRichFakeDomElement(''),
      'receipt-ref-wrap': makeRichFakeDomElement('', true),
      'receipt-ref-code': makeRichFakeDomElement(''),
      'receipt-actions': makeRichFakeDomElement('', true),
      'receipt-download-link': makeRichFakeDomElement('Descargar comprobante', true),
      'referral-share-link': makeRichFakeDomElement('Recomendar por WhatsApp', true),
      'cancelled-box': makeRichFakeDomElement('', true),
    };

    const prepRes = await app.request(
      `/v1/approvals/${staged.intentId}/prepare?token=${encodeURIComponent(staged.token)}`
    );
    const prepJson = (await prepRes.json()) as { webAuthnChallenge: string };
    const signed = await signPasskeyAssertion({
      privateKey: kp.privateKey,
      challenge: prepJson.webAuthnChallenge,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 1,
      format: 'der',
    });

    const runner = new Function('window', 'document', 'navigator', 'fetch', scriptMatch?.[1] ?? '');
    runner(
      {
        PublicKeyCredential: FakePublicKeyCredential,
        location: { search: `?token=${encodeURIComponent(staged.token)}` },
      },
      { getElementById: (id: string) => els[id] },
      {
        credentials: {
          async get() {
            return {
              rawId: decodeBase64UrlToBuffer(credId),
              response: {
                clientDataJSON: decodeBase64UrlToBuffer(signed.clientDataJSONBase64Url),
                authenticatorData: decodeBase64UrlToBuffer(signed.authenticatorDataBase64Url),
                signature: decodeBase64UrlToBuffer(signed.signatureBase64Url),
              },
            };
          },
        },
      },
      (input: string, init?: RequestInit) => app.request(input, init)
    );

    await els['approve-btn']!.handlers['click']!();
    expect(els['error-box']!.hidden).toBe(true);
    expect(els['stage-tracker']!.hidden).toBe(false);
    expect(els['stage-step-1']!.attrs['data-state']).toBe('done');
    expect(els['stage-step-2']!.attrs['data-state']).toBe('done');
    expect(els['stage-step-3']!.attrs['data-state']).toBe('done');
    expect(els['receipt-box']!.hidden).toBe(false);
    expect(els['receipt-done-headline']!.hidden).toBe(false);
    expect(els['receipt-ref-wrap']!.hidden).toBe(false);
    expect(els['receipt-ref-code']!.textContent).toMatch(/^PAS-[0-9A-F]{8}$/);
    const renderedRef = els['receipt-ref-code']!.textContent;
    expect(els['receipt-download-link']!.hidden).toBe(false);
    expect(els['receipt-download-link']!.attrs['href']).toBe(
      `/v1/wallet/receipts/${renderedRef}.png`
    );
    expect(els['referral-share-link']!.hidden).toBe(false);
    expect(els['referral-share-link']!.attrs['href']).toStartWith('https://wa.me/?text=');
    expect(decodeURIComponent(els['referral-share-link']!.attrs['href'] ?? '')).toMatch(
      /INV-[0-9A-F]{16}/
    );

    const payReq = await store.saveClaimablePaymentLink({
      id: 'preq_felix_es_1',
      workspaceId: DEMO_WORKSPACE_ID,
      senderCustomerId: 'cust_felix_ui',
      kind: 'payment_request',
      claimCodeHash: 'pay_req_felix_hash_1',
      recipientHint: 'Alquiler enero',
      escrowMode: 'bank_deposit',
      amountCents: 12_500,
      currency: 'USD',
      status: 'open',
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    const esPayRes = await app.request(`/pay/${payReq.id}`);
    expect(esPayRes.status).toBe(200);
    expect(esPayRes.headers.get('x-frame-options')).toBe('DENY');
    expect(esPayRes.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    const esPayHtml = await esPayRes.text();
    expect(esPayHtml).toContain('Solicitud de pago');
    expect(esPayHtml).toContain('Lucía');
    expect(esPayHtml).toContain('$125.00 USD');
    expect(esPayHtml).toContain('Medio de entrega');
    expect(esPayHtml).toContain('Depósito bancario');
    expect(esPayHtml).toContain('Revisar pago');
    expect(() => assertFiatCustomerCopy(stripTagsAndAssets(esPayHtml))).not.toThrow();
    expect(esPayHtml).toContain('/wallet/?lang=es#pay?id=preq_felix_es_1');
    expect(esPayHtml).not.toContain('navigator.credentials.get');
    expect(esPayHtml).not.toContain('writeText');
  });

  test('authorizes a draft limit with no spending key and invalidates altered terms', async () => {
    const store = createMemoryHarnessStore();
    const app = createWalletApprovalApp({
      store,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
    });

    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );
    const regRes = await app.request('/v1/accounts/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_delegator',
        workspaceId: DEMO_WORKSPACE_ID,
        displayName: 'Mateo',
        passkey: {
          credentialId: 'cred_delegator_1',
          publicKeySpkiBase64Url: spki,
          rpId: 'approve.pasillo.app',
        },
      }),
    });
    expect(regRes.status).toBe(201);
    const { account } = (await regRes.json()) as { account: { address: string } };

    const created = Date.now();
    const delegation = await store.saveSessionDelegation({
      workspaceId: DEMO_WORKSPACE_ID,
      customerId: 'cust_delegator',
      delegateLabel: 'Envíos semanales',
      delegatePublicKey: spki,
      scopeKind: 'remittance',
      maxPerTxCents: 2_500,
      maxDailyCents: 10_000,
      allowedCorridors: ['+15550100002'],
      recurrence: 'weekly',
      status: 'staged',
      createdAt: new Date(created).toISOString(),
      expiresAt: new Date(created + 7 * 86_400_000).toISOString(),
    });
    expect(delegation.status).toBe('staged');

    const linkedWallet = await store.getCustomerWallet('cust_delegator');
    const pending = await store.stageApproval({
      createdByUserId: 'cust_delegator',
      workspaceId: DEMO_WORKSPACE_ID,
      actionType: 'wallet.session_delegation',
      summary: delegation.delegateLabel,
      amountCents: delegation.maxDailyCents,
      currency: 'USD',
      payload: permissionTerms(delegation),
      sourceChannel: 'whatsapp',
    });
    const delIntent: CanonicalTransferIntent = {
      intentId: 'wint_session_del_1',
      customerId: 'cust_delegator',
      lane: 'customer_self_custody',
      actionKind: 'delegate_session_key',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: account.address,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: account.address,
      beneficiaryId: delegation.id,
      amountMinor: '1000000000',
      feeMinor: '0',
      displayCurrency: 'USD',
      displayAmountCents: 10_000,
      displayFeeCents: 0,
      nonce: await permissionHash(linkedWallet!, delegation),
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    };
    const delHash = await computeIntentHash(delIntent);

    const stage = (metadata: Record<string, unknown>) =>
      app.request('/v1/approvals/intents', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
        body: JSON.stringify({
          customerId: 'cust_delegator',
          workspaceId: DEMO_WORKSPACE_ID,
          sessionKind: 'session_delegation',
          approvalId: pending.id,
          recipientDisplayName: 'Envíos semanales',
          bankDisplayName: 'Cuenta Pasillo',
          destinationCity: 'Seguridad',
          prepared: {
            intent: delIntent,
            intentHash: delHash,
            unsignedPayload: JSON.stringify({ intentHash: delHash, delegationId: delegation.id }),
            payloadEncoding: 'local-action-json',
            sponsorMode: 'none',
          },
          actionMetadata: metadata,
        }),
      });
    expect((await stage({ ...permissionTerms(delegation), allowedRecipients: [] })).status).toBe(
      409
    );
    expect((await stage({ ...permissionTerms(delegation), contextRuleId: 7 })).status).toBe(409);
    const stageRes = await stage(permissionTerms(delegation));
    expect(stageRes.status).toBe(201);
    const staged = (await stageRes.json()) as { intentId: string; token: string };

    const pageRes = await app.request(
      `/approve/${staged.intentId}?token=${encodeURIComponent(staged.token)}`
    );
    expect(pageRes.status).toBe(200);
    expect(pageRes.headers.get('x-frame-options')).toBe('DENY');
    expect(pageRes.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    const pageHtml = await pageRes.text();
    expect(pageHtml).toContain('Confirmar límite de borradores');
    expect(pageHtml).toContain('+15550100002');
    expect(pageHtml).toContain('Una vez por semana');
    expect(pageHtml).toContain('Cada pago requiere tu autorización');
    const review = await app.request(
      '/v1/approvals/' + staged.intentId + '/prepare?token=' + staged.token
    );
    expect(await review.json()).toMatchObject({
      validation: 'authorization_only',
      simulationVerified: false,
    });
    expect(pageHtml).toContain('Envíos semanales');
    expect(pageHtml).toContain('$25.00 USD');
    expect(pageHtml).toContain('$100.00 USD');
    expect(() => assertFiatCustomerCopy(stripTagsAndAssets(pageHtml))).not.toThrow();

    const noPasskeyRes = await app.request(`/v1/approvals/${staged.intentId}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: staged.token,
        customerId: 'cust_delegator',
        decision: 'approved',
      }),
    });
    expect(noPasskeyRes.status).toBe(401);
    expect((await store.getSessionDelegation(delegation.id))?.status).toBe('staged');

    const prepRes = await app.request(
      `/v1/approvals/${staged.intentId}/prepare?token=${encodeURIComponent(staged.token)}`
    );
    const prepJson = (await prepRes.json()) as { webAuthnChallenge: string };
    const signed = await signPasskeyAssertion({
      privateKey: kp.privateKey,
      challenge: prepJson.webAuthnChallenge,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 1,
      format: 'der',
    });

    const authRes = await app.request(`/v1/approvals/${staged.intentId}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: staged.token,
        customerId: 'cust_delegator',
        decision: 'approved',
        passkeyProof: { credentialId: 'cred_delegator_1', ...signed },
      }),
    });
    expect(authRes.status).toBe(200);
    const authJson = (await authRes.json()) as {
      ok: boolean;
      sessionDelegation: { id: string; status: string; contextRuleId: number | null };
    };
    expect(authJson.ok).toBe(true);
    expect(authJson.sessionDelegation.id).toBe(delegation.id);
    expect(authJson.sessionDelegation.status).toBe('active');
    expect(JSON.stringify(authJson)).not.toContain(spki);
    expect(authJson.sessionDelegation).toMatchObject({
      preparationOnly: true,
      recurrence: 'weekly',
    });

    const updatedDel = await store.getSessionDelegation(delegation.id);
    expect(updatedDel?.status).toBe('active');
    expect(updatedDel?.termsHash).toBe(delIntent.nonce);
    expect(updatedDel?.contextRuleId).toBeNull();
  });

  const arcApprovalTime = () => new Date('2026-12-26T05:00:00Z');
  test.each([
    'before',
    'after',
    'verified',
    'rejected',
    'offline',
    'stale',
    'rotated',
    'relay',
  ] as const)('Arc passkey transfers require matched settlement evidence, %s', async (scenario) => {
    const store = createMemoryHarnessStore();
    const now = arcApprovalTime;
    const network = 'arc-testnet' as const;
    const customerId = 'customer_arc';
    const origin = 'https://approve.pasillo.app';
    const rpId = 'approve.pasillo.app';
    const env = {
      STELLAR_NETWORK: 'stellar-testnet',
      ARC_SUBMITTER_URL: 'https://relay.invalid',
      ARC_SUBMITTER_TOKEN: 'test-only',
    } as const;
    const key = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const publicKeySpkiBase64Url = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', key.publicKey))
    );
    const credentialId = 'cred_arc_customer';
    const walletAddress = '0x' + '2'.repeat(40);
    const recipientAddress = '0x' + '3'.repeat(40);
    const txHash = '0x' + 'bc'.repeat(32);
    const blockHash = '0x' + 'af'.repeat(32);
    const location = { transactionHash: txHash, blockHash, blockNumber: '0x64' };
    const event = {
      network,
      txHash,
      blockHash,
      blockOrLedger: 100,
      logIndex: 3,
      occurredAtMs: now().getTime(),
      senderAddress: walletAddress,
      recipientAddress,
      amountMinor: '1250000',
      amountDisplayCents: 125,
      asset: 'USDC' as const,
      currency: 'USD' as const,
    };
    const receipt = {
      network,
      txHash,
      blockHash,
      blockOrLedger: 100,
      status: 'confirmed' as const,
    };
    let rpcStatus: 'rejected' | 'offline' | 'success' = 'success';
    let resolvedAddress = walletAddress;
    let submissions = 0;
    const synchronized = scenario === 'before' || scenario === 'rotated';
    const fetchImpl = Object.assign(
      async (url: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body));
        if (String(url).startsWith(env.ARC_SUBMITTER_URL)) {
          if (body.action === 'resolve_account') {
            const linked = await store.getCustomerWallet(customerId);
            if (linked && scenario === 'stale')
              await store.updateCustomerWalletPasskeyCounter(customerId, 5, credentialId);
            if (linked && scenario === 'rotated')
              await store.upsertCustomerWallet({ ...linked, passkeyCredentialId: 'replacement' });
            return Response.json({ network, address: resolvedAddress, customerId, credentialId });
          }
          expect(body.action).toBe('submit_transaction');
          submissions++;
          if (scenario === 'relay') throw new Error('relay disconnected');
          return Response.json({
            network,
            txHash,
            intentHash: body.intentHash,
            status: scenario === 'verified' ? 'confirmed' : 'submitted',
          });
        }
        if (body.method === 'eth_call' && rpcStatus === 'rejected')
          return Response.json({ jsonrpc: '2.0', id: 1, result: '0x' + '0'.repeat(64) });
        if (body.method === 'eth_call' && rpcStatus === 'offline')
          return new Response(null, { status: 503 });
        if (body.method === 'eth_getTransactionReceipt')
          return Response.json({
            jsonrpc: '2.0',
            id: 1,
            result: {
              ...location,
              status: '0x1',
              logs: [
                {
                  ...location,
                  address: '0x3600000000000000000000000000000000000000',
                  logIndex: '0x3',
                  removed: false,
                  topics: [
                    ERC20_TRANSFER_EVENT_TOPIC,
                    '0x' + walletAddress.slice(2).padStart(64, '0'),
                    '0x' + recipientAddress.slice(2).padStart(64, '0'),
                  ],
                  data: '0x' + (1_250_000).toString(16).padStart(64, '0'),
                },
              ],
            },
          });
        return TEST_CHAIN_RPC_FETCH(url, init);
      },
      { preconnect: () => {} }
    );
    const app = createWalletApprovalApp({ store, now, origin, rpId, fetchImpl });
    const post = (path: string, body: unknown, config: Partial<typeof env> = env) =>
      app.request(
        path,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
          body: JSON.stringify(body),
        },
        config
      );
    const register = {
      network,
      customerId,
      family: 'evm',
      passkey: { credentialId, rpId, publicKeySpkiBase64Url, counter: synchronized ? 2 : 0 },
    };
    const registration = await post('/v1/accounts/register', register);
    expect(registration.status).toBe(201);
    const { account } = (await registration.json()) as { account: WalletAccountRecord };
    const intent: CanonicalTransferIntent = {
      intentId: 'reviewed_arc_payment',
      customerId,
      lane: 'customer_self_custody',
      actionKind: 'p2p_fiat_transfer',
      family: 'evm',
      network,
      walletAddress,
      recipientAddress,
      asset: event.asset,
      assetDecimals: 6,
      amountMinor: event.amountMinor,
      displayAmountCents: event.amountDisplayCents,
      displayCurrency: event.currency,
      displayFeeCents: 0,
      feeMinor: '0',
      nonce: 'one',
      beneficiaryId: 'recipient',
      expiresAt: new Date(now().getTime() + 300000).toISOString(),
      createdAt: now().toISOString(),
    };
    const prepared = await createEvmWalletAdapter({ now }).prepareTransaction({ account, intent });
    const stage = (config: Partial<typeof env> = env, transaction = prepared) =>
      post(
        '/v1/approvals/intents',
        {
          customerId,
          prepared: transaction,
          recipientDisplayName: 'Ana',
          bankDisplayName: 'Pasillo',
        },
        config
      );
    if (scenario === 'after') {
      const noRelay = { STELLAR_NETWORK: env.STELLAR_NETWORK };
      const unavailable = await post('/v1/accounts/register', register, noRelay);
      expect(unavailable.status).toBe(503);
      expect(await unavailable.json()).toMatchObject({ code: 'EVM_SUBMITTER_NOT_CONFIGURED' });
      resolvedAddress = recipientAddress;
      expect((await post('/v1/accounts/register', register)).status).toBe(409);
      resolvedAddress = '0x' + '0'.repeat(40);
      expect((await post('/v1/accounts/register', register)).status).toBe(503);
      resolvedAddress = walletAddress;
      expect((await store.getCustomerWallet(customerId))?.arcAddress).toBe(walletAddress);
      expect((await stage(noRelay)).status).toBe(503);
      const otherAddress = '0x' + '5'.repeat(40);
      const other = await createEvmWalletAdapter({ now }).prepareTransaction({
        account: { ...account, address: otherAddress },
        intent: { ...intent, walletAddress: otherAddress },
      });
      expect((await stage(env, other)).status).toBe(403);
      rpcStatus = 'offline';
      expect((await stage()).status).toBe(503);
      rpcStatus = 'rejected';
      expect((await stage()).status).toBe(422);
      expect(await store.getWalletApprovalSession(intent.intentId)).toBeNull();
      rpcStatus = 'success';
    }
    const staged = await stage();
    expect(staged.status).toBe(201);
    const { token } = (await staged.json()) as { token: string };
    const path = '/v1/approvals/' + intent.intentId;
    const challenge = (await (
      await app.request(path + '/prepare?token=' + encodeURIComponent(token), {}, env)
    ).json()) as { webAuthnChallenge: string };
    expect(challenge).toMatchObject({ validation: 'first_step', simulationVerified: false });
    const proof = await signPasskeyAssertion({
      privateKey: key.privateKey,
      challenge: challenge.webAuthnChallenge,
      origin,
      rpId,
      signCount: synchronized ? 0 : 5,
      format: 'der',
    });
    if (scenario === 'before') await app.onTransactionFinality(receipt, env);
    if (scenario === 'rejected' || scenario === 'offline') rpcStatus = scenario;
    const authorize = () =>
      post(path + '/authorize', {
        customerId,
        token,
        decision: 'approved',
        passkeyProof: { credentialId, ...proof },
      });
    const approved = await authorize();
    const history = () => store.listWalletCashflowByTransaction({ network, txHash });
    const execution = async () =>
      (await store.getWalletApprovalSession(intent.intentId))?.executionResult;
    if (scenario === 'relay') {
      expect(approved.status).toBe(503);
      expect(await approved.json()).toEqual({ ok: false, code: 'EVM_SUBMISSION_UNAVAILABLE' });
      expect(await execution()).toMatchObject({ status: 'unverified' });
      expect(await history()).toHaveLength(0);
      expect((await authorize()).ok).toBe(false);
      expect(submissions).toBe(1);
      return;
    }
    if (scenario === 'stale' || scenario === 'rotated') {
      expect(approved.status).toBe(409);
      expect(await approved.json()).toMatchObject({ code: 'PASSKEY_CHANGED' });
      expect(submissions).toBe(0);
      expect(await history()).toHaveLength(0);
      return;
    }
    if (scenario === 'rejected' || scenario === 'offline') {
      expect(approved.status).toBe(scenario === 'rejected' ? 422 : 503);
      expect(submissions).toBe(0);
      expect(await history()).toHaveLength(0);
      return;
    }
    expect(approved.status).toBe(scenario === 'verified' ? 200 : 202);
    expect((await store.getCustomerWallet(customerId))?.passkeyCounter).toBe(synchronized ? 2 : 5);
    const restarted = createWalletApprovalApp({ store, now, origin, rpId, fetchImpl });
    if (scenario !== 'verified') {
      await restarted.onTransactionFinality(receipt, env);
      await restarted.onConfirmedTransfer({ ...event, amountMinor: '1' }, env);
      expect(await history()).toHaveLength(0);
      expect(await execution()).toMatchObject({ status: 'submitted' });
    } else {
      expect(await execution()).toMatchObject({ status: 'approved', logIndex: 3, blockHash });
      expect(await history()).toHaveLength(1);
    }
    await Promise.all([
      restarted.onConfirmedTransfer(event, env),
      restarted.onConfirmedTransfer(event, env),
    ]);
    expect(await history()).toHaveLength(1);
    expect(await execution()).toMatchObject({ status: 'approved', logIndex: 3, blockHash });
    await store.tombstoneWalletCashflowEvents({ ...event, reorgedAtIso: now().toISOString() });
    await restarted.onTransferRemoval(event, env);
    expect(await execution()).toMatchObject({ status: 'reversed' });
    expect(submissions).toBe(1);
  });

  test('forwards /v1/kyc/start to RAMP with fail-closed 503 PROVIDER_NOT_CONFIGURED and uses ARC_RPC_URL for EVM mode', async () => {
    const store = createMemoryHarnessStore();
    const appNoRamp = createWalletApprovalApp({ store });

    const kycNoRampRes = await appNoRamp.request('/v1/kyc/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ customerId: 'cust_kyc_1' }),
    });
    expect(kycNoRampRes.status).toBe(503);
    expect(await kycNoRampRes.json()).toMatchObject({
      ok: false,
      code: 'PROVIDER_NOT_CONFIGURED',
    });

    const appWithRampNoCreds = createWalletApprovalApp({
      store,
      rampService: {
        async fetch(input) {
          const req = input instanceof Request ? input : new Request(input);
          expect(new URL(req.url).pathname).toBe('/v1/kyc/didit/session');
          return Response.json(
            {
              ok: false,
              code: 'PROVIDER_NOT_CONFIGURED',
              provider: 'DIDIT_KYC',
              error: 'DIDIT_API_KEY is not configured.',
            },
            { status: 503 }
          );
        },
      },
    });

    const kycRampNoCreds = await appWithRampNoCreds.request('/v1/kyc/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ customerId: 'cust_kyc_1' }),
    });
    expect(kycRampNoCreds.status).toBe(503);
    expect(await kycRampNoCreds.json()).toMatchObject({
      ok: false,
      code: 'PROVIDER_NOT_CONFIGURED',
      provider: 'DIDIT_KYC',
    });

    const rpcCalls: Array<{ url: string; method: string }> = [];
    const appWithRpcSpy = createWalletApprovalApp({
      store,
      fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.startsWith('https://relay.invalid')) {
          expect(JSON.parse(String(init?.body))).toMatchObject({
            action: 'resolve_account',
            network: 'arc-testnet',
            customerId: 'cust_arc_rpc_check',
          });
          return Response.json({
            network: 'arc-testnet',
            customerId: 'cust_arc_rpc_check',
            credentialId: 'cred_arc_rpc_1',
            address: '0x2222222222222222222222222222222222222222',
          });
        }
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { method?: string };
        rpcCalls.push({ url, method: parsed.method ?? '' });
        if (parsed.method === 'eth_chainId')
          return Response.json({ jsonrpc: '2.0', id: 1, result: '0x4cef52' });
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x60016000' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as typeof fetch,
    });
    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );
    const evmRegReq = new Request('http://localhost/v1/accounts/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_arc_rpc_check',
        workspaceId: DEMO_WORKSPACE_ID,
        family: 'evm',
        network: 'arc-testnet',
        passkey: {
          credentialId: 'cred_arc_rpc_1',
          publicKeySpkiBase64Url: spki,
          rpId: 'approve.pasillo.app',
        },
      }),
    });
    const evmRegRes = await appWithRpcSpy.fetch(evmRegReq, {
      ARC_RPC_URL: 'https://rpc-custom.invalid',
      ARC_SUBMITTER_URL: 'https://relay.invalid',
      ARC_SUBMITTER_TOKEN: 'test',
    });
    expect(evmRegRes.status).toBe(201);
    const evmRegJson = (await evmRegRes.json()) as {
      ok: boolean;
      account: { deployed: boolean; address: string };
    };
    expect(evmRegJson.ok).toBe(true);
    expect(evmRegJson.account.address).toBe('0x2222222222222222222222222222222222222222');
    expect(evmRegJson.account.deployed).toBe(true);
    expect(rpcCalls).toEqual([
      { url: 'https://rpc-custom.invalid', method: 'eth_chainId' },
      { url: 'https://rpc-custom.invalid', method: 'eth_getCode' },
    ]);
  });

  test('INV-25: concurrent double POST /v1/approvals/:intentId/authorize executes on-chain submitter exactly once and returns 409 for loser', async () => {
    const store = createMemoryHarnessStore();
    const baseAdapter = createTestStellarAdapter();
    let submitCalls = 0;
    const delayedSpyAdapter: typeof baseAdapter = {
      ...baseAdapter,
      async submitTransaction(input) {
        submitCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 25));
        return baseAdapter.submitTransaction(input);
      },
    };

    const app = createWalletApprovalApp({
      store,
      stellarAdapter: delayedSpyAdapter,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
    });

    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );

    const regRes = await app.request('/v1/accounts/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_inv25_race',
        workspaceId: DEMO_WORKSPACE_ID,
        passkey: {
          credentialId: 'cred_inv25_race',
          publicKeySpkiBase64Url: spki,
          rpId: 'approve.pasillo.app',
          counter: 0,
        },
      }),
    });
    expect(regRes.status).toBe(201);
    const { account } = (await regRes.json()) as {
      account: { address: string; codeHashOrWasmHash: string };
    };

    const intent: CanonicalTransferIntent = {
      intentId: 'wint_inv25_concurrent_1',
      customerId: 'cust_inv25_race',
      lane: 'customer_self_custody',
      actionKind: 'p2p_fiat_transfer',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: account.address,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      beneficiaryId: 'ben_inv25_race',
      amountMinor: '1000000000',
      feeMinor: '0',
      displayCurrency: 'USD',
      displayAmountCents: 10_000,
      displayFeeCents: 0,
      nonce: 'inv25_race_nonce_1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    };
    const prepared = await baseAdapter.prepareTransaction({
      account: {
        accountId: 'swa_inv25_race',
        customerId: 'cust_inv25_race',
        lane: 'customer_self_custody',
        family: 'stellar',
        network: 'stellar-testnet',
        address: account.address,
        contractVersion: 'oz-stellar-accounts@0.8.0',
        codeHashOrWasmHash: account.codeHashOrWasmHash,
        primaryPasskeyId: 'cred_inv25_race',
        recoveryGuardianIds: [],
        deployed: true,
        createdAt: new Date().toISOString(),
      },
      intent,
    });
    const simulation = await baseAdapter.simulateTransaction({ prepared });

    const stageRes = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_inv25_race',
        workspaceId: DEMO_WORKSPACE_ID,
        recipientDisplayName: 'Elena',
        bankDisplayName: 'MoneyGram Access',
        destinationCity: 'Quito, Ecuador',
        prepared,
        simulation,
      }),
    });
    expect(stageRes.status).toBe(201);
    const staged = (await stageRes.json()) as { intentId: string; token: string };

    const prepRes = await app.request(
      `/v1/approvals/${staged.intentId}/prepare?token=${encodeURIComponent(staged.token)}`
    );
    const prepJson = (await prepRes.json()) as { webAuthnChallenge: string };
    const signed = await signPasskeyAssertion({
      privateKey: kp.privateKey,
      challenge: prepJson.webAuthnChallenge,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 1,
      format: 'der',
    });

    const authBody = JSON.stringify({
      token: staged.token,
      customerId: 'cust_inv25_race',
      decision: 'approved',
      passkeyProof: { credentialId: 'cred_inv25_race', ...signed },
    });

    const [resA, resB] = await Promise.all([
      app.request(`/v1/approvals/${staged.intentId}/authorize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: authBody,
      }),
      app.request(`/v1/approvals/${staged.intentId}/authorize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: authBody,
      }),
    ]);

    const statuses = [Math.min(resA.status, resB.status), Math.max(resA.status, resB.status)];
    expect(statuses).toEqual([200, 409]);
    expect(submitCalls).toBe(1);

    const settlements = await store.listRemittanceSettlements('cust_inv25_race', 20);
    expect(settlements).toHaveLength(1);

    let deployCalls = 0;
    const delayedDeployAdapter: typeof baseAdapter = {
      ...baseAdapter,
      async deployAccount(input) {
        deployCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 25));
        return baseAdapter.deployAccount(input);
      },
    };
    const appOnboardRace = createWalletApprovalApp({
      store,
      stellarAdapter: delayedDeployAdapter,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
    });
    const onbStart = await appOnboardRace.request('/v1/onboarding/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_inv25_onb_race',
        displayName: 'Sofia',
      }),
    });
    const onbSession = (await onbStart.json()) as { sessionId: string; token: string };
    const onbPayload = await enrollmentBody(appOnboardRace, onbSession.sessionId, {
      token: onbSession.token,
      passkey: {
        credentialId: bytesToBase64Url(new TextEncoder().encode('cred_inv25_onb_race')),
        publicKeySpkiBase64Url: spki,
        rpId: 'approve.pasillo.app',
      },
    });
    const [onbA, onbB] = await Promise.all([
      appOnboardRace.request(`/v1/onboarding/${onbSession.sessionId}/complete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: onbPayload,
      }),
      appOnboardRace.request(`/v1/onboarding/${onbSession.sessionId}/complete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: onbPayload,
      }),
    ]);
    expect([Math.min(onbA.status, onbB.status), Math.max(onbA.status, onbB.status)]).toEqual([
      200, 409,
    ]);
    expect(deployCalls).toBe(1);
  });

  test('INV-25: durable nonce deduplication blocks replay across Worker restarts', async () => {
    const store = createMemoryHarnessStore();
    const prepAdapter = createTestStellarAdapter();
    const appBeforeRestart = createWalletApprovalApp({
      store,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
    });

    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );
    const regRes = await appBeforeRestart.request('/v1/accounts/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_inv25_nonce',
        workspaceId: DEMO_WORKSPACE_ID,
        passkey: {
          credentialId: 'cred_inv25_nonce',
          publicKeySpkiBase64Url: spki,
          rpId: 'approve.pasillo.app',
        },
      }),
    });
    const { account } = (await regRes.json()) as {
      account: { address: string; codeHashOrWasmHash: string };
    };
    const walletAccount = {
      accountId: 'swa_inv25_nonce',
      customerId: 'cust_inv25_nonce',
      lane: 'customer_self_custody' as const,
      family: 'stellar' as const,
      network: 'stellar-testnet' as const,
      address: account.address,
      contractVersion: 'oz-stellar-accounts@0.8.0',
      codeHashOrWasmHash: account.codeHashOrWasmHash,
      primaryPasskeyId: 'cred_inv25_nonce',
      recoveryGuardianIds: [] as readonly string[],
      deployed: true,
      createdAt: new Date().toISOString(),
    };

    const makeIntent = (intentId: string): CanonicalTransferIntent => ({
      intentId,
      customerId: 'cust_inv25_nonce',
      lane: 'customer_self_custody',
      actionKind: 'p2p_fiat_transfer',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: account.address,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
      beneficiaryId: 'ben_inv25_nonce',
      amountMinor: '500000000',
      feeMinor: '0',
      displayCurrency: 'USD',
      displayAmountCents: 5_000,
      displayFeeCents: 0,
      nonce: 'durable_shared_nonce_42',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    });

    const prepared1 = await prepAdapter.prepareTransaction({
      account: walletAccount,
      intent: makeIntent('wint_nonce_first'),
    });
    const sim1 = await prepAdapter.simulateTransaction({ prepared: prepared1 });
    const stage1 = await appBeforeRestart.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_inv25_nonce',
        recipientDisplayName: 'Carlos',
        bankDisplayName: 'MoneyGram Access',
        destinationCity: 'Quito',
        prepared: prepared1,
        simulation: sim1,
      }),
    });
    expect(stage1.status).toBe(201);
    const staged1 = (await stage1.json()) as { intentId: string; token: string };

    const prepared2 = await prepAdapter.prepareTransaction({
      account: walletAccount,
      intent: makeIntent('wint_nonce_prestaged_second'),
    });
    const sim2 = await prepAdapter.simulateTransaction({ prepared: prepared2 });
    const stage2 = await appBeforeRestart.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_inv25_nonce',
        recipientDisplayName: 'Carlos',
        bankDisplayName: 'MoneyGram Access',
        destinationCity: 'Quito',
        prepared: prepared2,
        simulation: sim2,
      }),
    });
    expect(stage2.status).toBe(201);
    const staged2 = (await stage2.json()) as { intentId: string; token: string };

    const prep1Res = await appBeforeRestart.request(
      `/v1/approvals/${staged1.intentId}/prepare?token=${encodeURIComponent(staged1.token)}`
    );
    const prep1Json = (await prep1Res.json()) as { webAuthnChallenge: string };
    const sig1 = await signPasskeyAssertion({
      privateKey: kp.privateKey,
      challenge: prep1Json.webAuthnChallenge,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 1,
      format: 'der',
    });
    const auth1 = await appBeforeRestart.request(`/v1/approvals/${staged1.intentId}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: staged1.token,
        customerId: 'cust_inv25_nonce',
        decision: 'approved',
        passkeyProof: { credentialId: 'cred_inv25_nonce', ...sig1 },
      }),
    });
    expect(auth1.status).toBe(200);

    const appAfterRestart = createWalletApprovalApp({
      store,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
    });

    const prepared3 = await prepAdapter.prepareTransaction({
      account: walletAccount,
      intent: makeIntent('wint_nonce_after_restart_stage'),
    });
    const sim3 = await prepAdapter.simulateTransaction({ prepared: prepared3 });
    const replayStageRes = await appAfterRestart.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_inv25_nonce',
        recipientDisplayName: 'Carlos',
        bankDisplayName: 'MoneyGram Access',
        destinationCity: 'Quito',
        prepared: prepared3,
        simulation: sim3,
      }),
    });
    expect(replayStageRes.status).toBe(403);
    expect(await replayStageRes.json()).toMatchObject({ ok: false, code: 'DENY_NONCE_REPLAYED' });

    const prep2Res = await appAfterRestart.request(
      `/v1/approvals/${staged2.intentId}/prepare?token=${encodeURIComponent(staged2.token)}`
    );
    const prep2Json = (await prep2Res.json()) as { webAuthnChallenge: string };
    const sig2 = await signPasskeyAssertion({
      privateKey: kp.privateKey,
      challenge: prep2Json.webAuthnChallenge,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 2,
      format: 'der',
    });
    const replayAuthRes = await appAfterRestart.request(
      `/v1/approvals/${staged2.intentId}/authorize`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          token: staged2.token,
          customerId: 'cust_inv25_nonce',
          decision: 'approved',
          passkeyProof: { credentialId: 'cred_inv25_nonce', ...sig2 },
        }),
      }
    );
    expect(replayAuthRes.status).toBe(403);
    expect(await replayAuthRes.json()).toMatchObject({ ok: false, code: 'DENY_NONCE_REPLAYED' });
  });

  test('INV-25: enforces live rolling 24h daily spend across transfers, merges wallet.onchainPolicy, and permits stellar-mainnet and arc-mainnet', async () => {
    const store = createMemoryHarnessStore();
    const nowMs = Date.parse('2026-12-26T12:00:00.000Z');
    const nowFn = () => new Date(nowMs);
    const prepAdapter = createTestStellarAdapter();
    const app = createWalletApprovalApp({
      evmAdapter: createTestArcAdapter(),
      store,
      now: nowFn,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      policy: {
        maxSingleTransferCents: 20_000,
        maxDailyVolumeCents: 25_000,
        dailySpentCents: 0,
        requirePasskeyAboveCents: 5_000,
        allowedNetworks: ['stellar-testnet', 'stellar-mainnet', 'arc-testnet', 'arc-mainnet'],
      },
    });

    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );
    const regMainnetRes = await app.request('/v1/accounts/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_inv25_daily',
        workspaceId: DEMO_WORKSPACE_ID,
        family: 'stellar',
        network: 'stellar-mainnet',
        passkey: {
          credentialId: 'cred_inv25_daily',
          publicKeySpkiBase64Url: spki,
          rpId: 'approve.pasillo.app',
        },
      }),
    });
    expect(regMainnetRes.status).toBe(201);
    const { account: stellarMainnetAccount } = (await regMainnetRes.json()) as {
      account: { address: string; codeHashOrWasmHash: string };
    };

    const regArcMainnetRes = await app.request('/v1/accounts/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_inv25_daily',
        workspaceId: DEMO_WORKSPACE_ID,
        family: 'evm',
        network: 'arc-mainnet',
        passkey: {
          credentialId: 'cred_inv25_daily',
          publicKeySpkiBase64Url: spki,
          rpId: 'approve.pasillo.app',
        },
      }),
    });
    expect(regArcMainnetRes.status).toBe(201);
    const { account: arcMainnetAccount } = (await regArcMainnetRes.json()) as {
      account: WalletAccountRecord;
    };

    await store.saveRemittanceSettlement({
      settlementId: 'stl_old_26h',
      workspaceId: DEMO_WORKSPACE_ID,
      customerId: 'cust_inv25_daily',
      quoteId: 'q_old',
      corridor: 'US-EC',
      sendCurrency: 'USD',
      receiveCurrency: 'USD',
      sendAmountCents: 20_000,
      feeCents: 0,
      receiveAmountCents: 20_000,
      idempotencyKey: 'old_26h_key',
      status: 'paid',
      referenceCode: 'PAS-OLD26H01',
      createdAt: new Date(nowMs - 26 * 60 * 60 * 1000).toISOString(),
      updatedAt: new Date(nowMs - 26 * 60 * 60 * 1000).toISOString(),
    });
    await store.saveRemittanceSettlement({
      settlementId: 'stl_failed_1h',
      workspaceId: DEMO_WORKSPACE_ID,
      customerId: 'cust_inv25_daily',
      quoteId: 'q_fail',
      corridor: 'US-EC',
      sendCurrency: 'USD',
      receiveCurrency: 'USD',
      sendAmountCents: 20_000,
      feeCents: 0,
      receiveAmountCents: 20_000,
      idempotencyKey: 'failed_1h_key',
      status: 'failed',
      referenceCode: 'PAS-FAIL0101',
      createdAt: new Date(nowMs - 60 * 60 * 1000).toISOString(),
      updatedAt: new Date(nowMs - 60 * 60 * 1000).toISOString(),
    });

    const arcMainnetIntent: CanonicalTransferIntent = {
      intentId: 'wint_arc_mainnet_ok',
      customerId: 'cust_inv25_daily',
      lane: 'customer_self_custody',
      actionKind: 'p2p_fiat_transfer',
      family: 'evm',
      network: 'arc-mainnet',
      walletAddress: arcMainnetAccount.address,
      asset: 'USDC',
      assetDecimals: 6,
      recipientAddress: '0x1111111111111111111111111111111111111111',
      beneficiaryId: 'ben_arc_main',
      amountMinor: '50000000',
      feeMinor: '0',
      displayCurrency: 'USD',
      displayAmountCents: 5_000,
      displayFeeCents: 0,
      nonce: 'arc_mainnet_nonce_1',
      expiresAt: new Date(nowMs + 300_000).toISOString(),
      createdAt: nowFn().toISOString(),
    };
    const arcMainnetHash = await computeIntentHash(arcMainnetIntent);
    const evmMainnet = createEvmWalletAdapter({
      now: nowFn,
      fetchImpl: TEST_CHAIN_RPC_FETCH,
    });
    const defaultPolicyApp = createWalletApprovalApp({
      evmAdapter: evmMainnet,
      store,
      now: nowFn,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
    });
    const stageArcMainnetRes = await defaultPolicyApp.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_inv25_daily',
        recipientDisplayName: 'Ana Mainnet',
        bankDisplayName: 'Pasillo',
        destinationCity: 'Quito',
        prepared: await evmMainnet.prepareTransaction({
          account: arcMainnetAccount,
          intent: arcMainnetIntent,
        }),
        simulation: {
          ok: true,
          intentHash: arcMainnetHash,
          estimatedFeeStroopsOrWei: '0',
          sponsorAbsorbsGas: true,
          expectedBalanceDeltaMinor: '-50000000',
          warnings: [],
          simulatedAt: nowFn().toISOString(),
        },
      }),
    });
    expect(stageArcMainnetRes.status).toBe(201);

    const stellarMainnetWallet = {
      accountId: 'swa_inv25_main',
      customerId: 'cust_inv25_daily',
      lane: 'customer_self_custody' as const,
      family: 'stellar' as const,
      network: 'stellar-mainnet' as const,
      address: stellarMainnetAccount.address,
      contractVersion: 'oz-stellar-accounts@0.8.0',
      codeHashOrWasmHash: stellarMainnetAccount.codeHashOrWasmHash,
      primaryPasskeyId: 'cred_inv25_daily',
      recoveryGuardianIds: [] as readonly string[],
      deployed: true,
      createdAt: nowFn().toISOString(),
    };

    const runStellarTransfer = async (
      intentId: string,
      amountCents: number,
      nonce: string,
      signCount: number
    ) => {
      const intent: CanonicalTransferIntent = {
        intentId,
        customerId: 'cust_inv25_daily',
        lane: 'customer_self_custody',
        actionKind: 'p2p_fiat_transfer',
        family: 'stellar',
        network: 'stellar-mainnet',
        walletAddress: stellarMainnetAccount.address,
        asset: 'USDC',
        assetDecimals: 7,
        recipientAddress: STELLAR_PINNED_CONTRACTS.mainnet.usdcClassicIssuer,
        beneficiaryId: 'ben_daily_ec',
        amountMinor: (BigInt(amountCents) * 100_000n).toString(),
        feeMinor: '0',
        displayCurrency: 'USD',
        displayAmountCents: amountCents,
        displayFeeCents: 0,
        nonce,
        expiresAt: new Date(nowMs + 300_000).toISOString(),
        createdAt: nowFn().toISOString(),
      };
      const prepared = await prepAdapter.prepareTransaction({
        account: stellarMainnetWallet,
        intent,
      });
      const simulation = await prepAdapter.simulateTransaction({ prepared });
      const stageRes = await app.request('/v1/approvals/intents', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
        body: JSON.stringify({
          customerId: 'cust_inv25_daily',
          workspaceId: DEMO_WORKSPACE_ID,
          recipientDisplayName: 'Mama Quito',
          bankDisplayName: 'MoneyGram Access',
          destinationCity: 'Quito, Ecuador',
          prepared,
          simulation,
        }),
      });
      if (stageRes.status !== 201) {
        return { stageRes };
      }
      const staged = (await stageRes.json()) as { intentId: string; token: string };
      const prepRes = await app.request(
        `/v1/approvals/${staged.intentId}/prepare?token=${encodeURIComponent(staged.token)}`
      );
      const prepJson = (await prepRes.json()) as { webAuthnChallenge: string };
      const signed = await signPasskeyAssertion({
        privateKey: kp.privateKey,
        challenge: prepJson.webAuthnChallenge,
        origin: 'https://approve.pasillo.app',
        rpId: 'approve.pasillo.app',
        signCount,
        format: 'der',
      });
      const authRes = await app.request(`/v1/approvals/${staged.intentId}/authorize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          token: staged.token,
          customerId: 'cust_inv25_daily',
          decision: 'approved',
          passkeyProof: { credentialId: 'cred_inv25_daily', ...signed },
        }),
      });
      return { stageRes, authRes };
    };

    const tx1 = await runStellarTransfer('wint_daily_1', 15_000, 'daily_nonce_1', 1);
    expect(tx1.stageRes.status).toBe(201);
    expect(tx1.authRes?.status).toBe(200);

    const tx2 = await runStellarTransfer('wint_daily_2', 8_000, 'daily_nonce_2', 2);
    expect(tx2.stageRes.status).toBe(201);
    expect(tx2.authRes?.status).toBe(200);

    const tx3 = await runStellarTransfer('wint_daily_3', 5_000, 'daily_nonce_3', 3);
    expect(tx3.stageRes.status).toBe(403);
    expect(await tx3.stageRes.json()).toMatchObject({ ok: false, code: 'DENY_DAILY_LIMIT' });

    await store.updateCustomerWalletOnchainPolicy('cust_inv25_daily', {
      dailyLimitCents: 24_000,
      singleTxLimitCents: 500,
    });
    const tx4 = await runStellarTransfer('wint_daily_4', 1_000, 'daily_nonce_4', 4);
    expect(tx4.stageRes.status).toBe(403);
    expect(await tx4.stageRes.json()).toMatchObject({ ok: false, code: 'DENY_SINGLE_TX_LIMIT' });
  });

  test('INV-26: rejects yield_deposit, policy_update, and guardian_update steps with unbound step.intentHash in both stage and authorize', async () => {
    const store = createMemoryHarnessStore();
    const prepAdapter = createTestStellarAdapter();
    let stepSubmitCalls = 0;
    const spyAdapter: typeof prepAdapter = {
      ...prepAdapter,
      async submitSignedSorobanStep(input) {
        stepSubmitCalls += 1;
        return prepAdapter.submitSignedSorobanStep(input);
      },
    };
    const app = createWalletApprovalApp({
      store,
      stellarAdapter: spyAdapter,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
    });

    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );
    const passkey = {
      credentialId: 'cred_inv26_1',
      publicKeySpkiBase64Url: spki,
      rpId: 'approve.pasillo.app',
      counter: 0,
      createdAt: new Date().toISOString(),
    };
    const regRes = await app.request('/v1/accounts/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_inv26_1',
        passkey,
      }),
    });
    const { account } = (await regRes.json()) as {
      account: { accountId: string; address: string; codeHashOrWasmHash: string };
    };
    const walletAccount = {
      accountId: account.accountId,
      customerId: 'cust_inv26_1',
      lane: 'customer_self_custody' as const,
      family: 'stellar' as const,
      network: 'stellar-testnet' as const,
      address: account.address,
      contractVersion: 'oz-stellar-accounts@0.8.0',
      codeHashOrWasmHash: account.codeHashOrWasmHash,
      primaryPasskeyId: passkey.credentialId,
      recoveryGuardianIds: [] as readonly string[],
      deployed: true,
      createdAt: passkey.createdAt,
    };
    await prepAdapter.hydratePasskey(account.address, passkey);

    const vault = listStellarYieldVaults('stellar-testnet')[0]!;
    const unboundYieldStep = await prepAdapter.prepareYieldVaultStep({
      account: walletAccount,
      vaultAddress: vault.contractId,
      action: 'deposit',
      amountStroops: '1000000000',
      nonce: 'inv26_yield_step_nonce',
    });
    const yieldIntent: CanonicalTransferIntent = {
      intentId: 'wint_inv26_yield_mismatch',
      customerId: 'cust_inv26_1',
      lane: 'customer_self_custody',
      actionKind: 'yield_deposit',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: account.address,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: vault.contractId,
      beneficiaryId: 'vault_inv26',
      amountMinor: '1000000000',
      feeMinor: '0',
      displayCurrency: 'USD',
      displayAmountCents: 10_000,
      displayFeeCents: 0,
      nonce: 'inv26_yield_intent_nonce',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    };
    const yieldIntentHash = await computeIntentHash(yieldIntent);
    expect(unboundYieldStep.intentHash).not.toBe(yieldIntentHash);

    const yieldStageRes = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_inv26_1',
        sessionKind: 'yield_deposit',
        recipientDisplayName: 'Savings Vault',
        bankDisplayName: 'Pasillo Savings',
        destinationCity: 'Savings',
        prepared: {
          intent: yieldIntent,
          intentHash: yieldIntentHash,
          unsignedPayload: JSON.stringify(unboundYieldStep),
          payloadEncoding: 'soroban-auth-xdr',
          sponsorMode: 'oz-channels',
        },
        simulation: {
          ok: true,
          intentHash: yieldIntentHash,
          estimatedFeeStroopsOrWei: '150000',
          sponsorAbsorbsGas: true,
          expectedBalanceDeltaMinor: '-1000000000',
          warnings: [],
          simulatedAt: new Date().toISOString(),
        },
        steps: [unboundYieldStep],
      }),
    });
    expect(yieldStageRes.status).toBe(400);
    expect(await yieldStageRes.json()).toMatchObject({
      ok: false,
      code: 'STEP_INTENT_HASH_MISMATCH',
    });

    const unboundPolicyStep = await prepAdapter.prepareSpendingLimitRule({
      account: walletAccount,
      spendingLimitStroops: '5000000000',
      periodLedgers: 17_280,
      nonce: 'inv26_policy_step_nonce',
    });
    const policyIntent: CanonicalTransferIntent = {
      intentId: 'wint_inv26_policy_mismatch',
      customerId: 'cust_inv26_1',
      lane: 'customer_self_custody',
      actionKind: 'update_spending_policy',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: account.address,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: account.address,
      beneficiaryId: 'self_policy',
      amountMinor: '5000000000',
      feeMinor: '0',
      displayCurrency: 'USD',
      displayAmountCents: 50_000,
      displayFeeCents: 0,
      nonce: 'inv26_policy_intent_nonce',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      createdAt: new Date().toISOString(),
    };
    const policyIntentHash = await computeIntentHash(policyIntent);
    expect(unboundPolicyStep.intentHash).not.toBe(policyIntentHash);

    const policyStageRes = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_inv26_1',
        sessionKind: 'policy_update',
        recipientDisplayName: 'Daily spending limit',
        bankDisplayName: 'Pasillo Account',
        destinationCity: 'Account security',
        prepared: {
          intent: policyIntent,
          intentHash: policyIntentHash,
          unsignedPayload: JSON.stringify(unboundPolicyStep),
          payloadEncoding: 'soroban-auth-xdr',
          sponsorMode: 'oz-channels',
        },
        simulation: {
          ok: true,
          intentHash: policyIntentHash,
          estimatedFeeStroopsOrWei: '150000',
          sponsorAbsorbsGas: true,
          expectedBalanceDeltaMinor: '0',
          warnings: [],
          simulatedAt: new Date().toISOString(),
        },
        steps: [unboundPolicyStep],
      }),
    });
    expect(policyStageRes.status).toBe(400);
    expect(await policyStageRes.json()).toMatchObject({
      ok: false,
      code: 'STEP_INTENT_HASH_MISMATCH',
    });

    const rawToken = 'tampered_session_token_0123456789abcdef';
    const tokenHashDigest = new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rawToken))
    );
    const tokenHashHex = Array.from(tokenHashDigest)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    await store.saveWalletApprovalSession({
      intentId: yieldIntent.intentId,
      approvalId: null,
      workspaceId: DEMO_WORKSPACE_ID,
      customerId: 'cust_inv26_1',
      sessionKind: 'yield_deposit',
      tokenHash: tokenHashHex,
      channelThreadId: null,
      recipientDisplayName: 'Savings Vault',
      bankDisplayName: 'Pasillo Savings',
      destinationCity: 'Savings',
      prepared: {
        intent: yieldIntent,
        intentHash: yieldIntentHash,
        unsignedPayload: JSON.stringify(unboundYieldStep),
        payloadEncoding: 'soroban-auth-xdr',
        sponsorMode: 'oz-channels',
      },
      simulation: {
        ok: true,
        intentHash: yieldIntentHash,
        estimatedFeeStroopsOrWei: '150000',
        sponsorAbsorbsGas: true,
        expectedBalanceDeltaMinor: '-1000000000',
        warnings: [],
        simulatedAt: new Date().toISOString(),
      },
      steps: [unboundYieldStep as unknown as Record<string, unknown>],
      executionResult: null,
      locale: 'en',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      consumedAt: null,
    });

    const tamperedSig = await signPasskeyAssertion({
      privateKey: kp.privateKey,
      challenge: unboundYieldStep.authDigestBase64Url,
      origin: 'https://approve.pasillo.app',
      rpId: 'approve.pasillo.app',
      signCount: 1,
      format: 'der',
    });
    const tamperedAuthRes = await app.request(`/v1/approvals/${yieldIntent.intentId}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: rawToken,
        customerId: 'cust_inv26_1',
        decision: 'approved',
        passkeyProof: { credentialId: passkey.credentialId, ...tamperedSig },
      }),
    });
    expect(tamperedAuthRes.status).toBe(400);
    expect(await tamperedAuthRes.json()).toMatchObject({
      ok: false,
      code: 'STEP_INTENT_HASH_MISMATCH',
    });
    expect(stepSubmitCalls).toBe(0);
  });

  test('mountApprovalRoutes with skipSharedRoutes skips shared routes and dispatches onFxRequest/onRampRequest in-process without HTTP hops', async () => {
    const store = createMemoryHarnessStore();
    const hostApp = new Hono<{ Bindings: WalletApprovalEnv }>();
    const fxInProcessCalls: Array<{ path: string; body?: Record<string, unknown> }> = [];
    const rampInProcessCalls: Array<{ path: string; body?: Record<string, unknown> }> = [];

    hostApp.get('/health', (c) =>
      c.json({ ok: true, service: 'unified-api', approval: getApprovalHealthPayload() })
    );

    mountApprovalRoutes(hostApp, {
      origin: 'https://approve.pasillo.app',
      evmAdapter: createTestArcAdapter(),
      store,
      skipSharedRoutes: true,
      stellarAdapter: createTestStellarAdapter(),
      fetchImpl: TEST_CHAIN_RPC_FETCH,
      onFxRequest: async (req) => {
        if (req.path === '/v1/fx/quote') return testQuoteReply(reviewedSwap);
        fxInProcessCalls.push({ path: req.path, body: req.body });
        if (req.path === '/v1/fx/conversions') {
          return {
            ok: true,
            status: 201,
            data: { conversion: { conversionId: 'conv_inproc_1', toAsset: 'EURC' } },
          };
        }
        return {
          ok: true,
          status: 200,
          data: {
            conversion: {
              conversionId: 'conv_inproc_1',
              status: 'attestation_pending',
              toAsset: 'EURC',
            },
          },
        };
      },
      onRampRequest: async (req) => {
        rampInProcessCalls.push({ path: req.path, body: req.body });
        return {
          ok: true,
          status: 200,
          data: { ok: true, verificationUrl: 'https://verify.didit.me/inproc' },
        };
      },
    });

    const healthRes = await hostApp.request('/health');
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toEqual({
      ok: true,
      service: 'unified-api',
      approval: {
        ok: true,
        service: 'stellar-whatsapp-approval',
        passkeyRequired: true,
        frameAncestors: 'none',
      },
    });

    const receiptRes = await hostApp.request('/v1/receipts/PAS-ANY00001.png');
    expect(receiptRes.status).toBe(404);

    const privacyRes = await hostApp.request('/privacy');
    expect(privacyRes.status).toBe(200);
    expect(privacyRes.headers.get('x-frame-options')).toBe('DENY');
    expect(privacyRes.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(privacyRes.headers.get('x-robots-tag')).toBeNull();

    const kycRes = await hostApp.request('/v1/kyc/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ customerId: 'cust_inproc_kyc' }),
    });
    expect(kycRes.status).toBe(200);
    expect(await kycRes.json()).toEqual({
      ok: true,
      verificationUrl: 'https://verify.didit.me/inproc',
    });
    expect(rampInProcessCalls).toEqual([
      { path: '/v1/kyc/didit/session', body: { customerId: 'cust_inproc_kyc' } },
    ]);

    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spki = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
    );
    const onbStart = await hostApp.request('/v1/onboarding/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({ customerId: 'cust_inproc_fx', displayName: 'Elena' }),
    });
    const onb = (await onbStart.json()) as { sessionId: string; token: string };
    const onbDone = await hostApp.request(`/v1/onboarding/${onb.sessionId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: await enrollmentBody(hostApp, onb.sessionId, {
        token: onb.token,
        passkey: {
          credentialId: bytesToBase64Url(new TextEncoder().encode('cred_inproc_fx')),
          publicKeySpkiBase64Url: spki,
          rpId: 'approve.pasillo.app',
        },
      }),
    });
    const { wallet } = (await onbDone.json()) as {
      wallet: { stellarAddress: string; arcAddress: string };
    };
    const prepStellar = createTestStellarAdapter();
    const reviewedSwap = testEurSwap(wallet.arcAddress, 100);
    const fxIntent: CanonicalTransferIntent = {
      intentId: 'wint_inproc_fx_1',
      customerId: 'cust_inproc_fx',
      lane: 'customer_self_custody',
      actionKind: 'cross_chain_cctp_rebalance',
      family: 'stellar',
      network: 'stellar-testnet',
      walletAddress: wallet.stellarAddress,
      asset: 'USDC',
      assetDecimals: 7,
      recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.tokenMessengerMinter,
      beneficiaryId: 'ben_self_eur',
      amountMinor: '1000000000',
      feeMinor: '0',
      displayCurrency: 'USD',
      displayAmountCents: 10_000,
      displayFeeCents: 0,
      nonce: await swapNonce('wint_inproc_fx_1', reviewedSwap),
      expiresAt: reviewedSwap.expiresAt,
      createdAt: new Date().toISOString(),
    };
    const preparedCctp = await prepStellar.prepareCctpBurnSteps({
      account: {
        accountId: 'swa_inproc_fx',
        customerId: 'cust_inproc_fx',
        lane: 'customer_self_custody',
        family: 'stellar',
        network: 'stellar-testnet',
        address: wallet.stellarAddress,
        contractVersion: 'oz-stellar-accounts@0.8.0',
        codeHashOrWasmHash: STELLAR_PINNED_CONTRACTS.accountWasmHashV080,
        primaryPasskeyId: bytesToBase64Url(new TextEncoder().encode('cred_inproc_fx')),
        recoveryGuardianIds: [],
        deployed: true,
        createdAt: new Date().toISOString(),
      },
      intent: fxIntent,
      arcRecipientAddress: wallet.arcAddress,
    });
    const fxSim = await prepStellar.simulateTransaction({ prepared: preparedCctp });
    const stageFxRes = await hostApp.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
      body: JSON.stringify({
        customerId: 'cust_inproc_fx',
        sessionKind: 'cctp_convert',
        recipientDisplayName: 'tu saldo en euros',
        bankDisplayName: 'Cuenta Pasillo',
        destinationCity: 'Zona Euro',
        prepared: {
          intent: preparedCctp.intent,
          intentHash: preparedCctp.intentHash,
          unsignedPayload: preparedCctp.unsignedPayload,
          payloadEncoding: preparedCctp.payloadEncoding,
          sponsorMode: preparedCctp.sponsorMode,
        },
        simulation: fxSim,
        steps: preparedCctp.steps,
        conversionMetadata: reviewedSwap,
      }),
    });
    expect(stageFxRes.status).toBe(201);
    const stagedFx = (await stageFxRes.json()) as { intentId: string; token: string };
    const prepFxRes = await hostApp.request(
      `/v1/approvals/${stagedFx.intentId}/prepare?token=${encodeURIComponent(stagedFx.token)}`
    );
    const prepFx = (await prepFxRes.json()) as {
      steps: Array<{ challengeBase64Url: string }>;
    };
    const [s0, s1] = await Promise.all([
      signPasskeyAssertion({
        privateKey: kp.privateKey,
        challenge: prepFx.steps[0]!.challengeBase64Url,
        origin: 'https://approve.pasillo.app',
        rpId: 'approve.pasillo.app',
        signCount: 1,
        format: 'der',
      }),
      signPasskeyAssertion({
        privateKey: kp.privateKey,
        challenge: prepFx.steps[1]!.challengeBase64Url,
        origin: 'https://approve.pasillo.app',
        rpId: 'approve.pasillo.app',
        signCount: 2,
        format: 'der',
      }),
    ]);
    const authFxRes = await hostApp.request(`/v1/approvals/${stagedFx.intentId}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: stagedFx.token,
        customerId: 'cust_inproc_fx',
        decision: 'approved',
        passkeyProof: {
          credentialId: bytesToBase64Url(new TextEncoder().encode('cred_inproc_fx')),
          ...s0,
        },
        stepProofs: [
          { credentialId: bytesToBase64Url(new TextEncoder().encode('cred_inproc_fx')), ...s0 },
          { credentialId: bytesToBase64Url(new TextEncoder().encode('cred_inproc_fx')), ...s1 },
        ],
      }),
    });
    expect(authFxRes.status).toBe(202);
    expect(await authFxRes.json()).toMatchObject({ status: 'awaiting_conversion' });
    expect(fxInProcessCalls[0]?.body).toMatchObject({
      authorizationRef: stagedFx.intentId,
      idempotencyKey: 'conv_' + stagedFx.intentId,
    });
    expect(fxInProcessCalls[0]?.body?.['sourceBurnTxHash']).toMatch(/^[a-f0-9]{64}$/i);
    expect(fxInProcessCalls.map((call) => call.path)).toEqual([
      '/v1/fx/conversions',
      '/v1/fx/conversions/conv_inproc_1/advance',
    ]);
  });

  test.each([
    'accepted',
    'retryable',
    'terminal',
    'ambiguous',
    'removed_during_send',
    'early_read',
  ] as const)(
    'formats transfer WhatsApp settlement receipts and handles %s delivery on a repeated push',
    async (delivery) => {
      const store = createSqliteHarnessStore();
      const secret = crypto.randomUUID();
      const callbacks: (string | undefined)[] = [];
      const deliveryEvent = (recipientId: string, callbackData?: string) => ({
        recipientId,
        callbackData,
        receivingPhoneNumberId: '100200300',
        id: 'wamid.transfer.felix.1',
        status: 'read' as const,
        timestamp: String(Math.floor(Date.now() / 1000)),
      });
      const sentReceipts: Array<{ to: string; body: string }> = [];
      const stellarAdapter = createTestStellarAdapter();
      const app = createWalletApprovalApp({
        store,
        stellarAdapter,
        origin: 'https://approve.pasillo.app',
        rpId: 'approve.pasillo.app',
        sessionSecret: () => secret,
        whatsappConfig: {
          whatsappAccessToken: 'wa_test_token',
          whatsappPhoneNumberId: '100200300',
        },
        sendWhatsAppReceiptImpl: async (input) => {
          sentReceipts.push({ to: input.to, body: input.body });
          callbacks.push(input.callbackData);
          if (delivery === 'early_read') {
            await applyReceiptStatus(
              store,
              secret,
              '100200300',
              deliveryEvent(input.to, input.callbackData)
            );
            throw new Error('Response lost after read callback');
          }
          if (sentReceipts.length === 1) {
            if (delivery === 'ambiguous') throw new Error('connection lost after send');
            if (delivery === 'removed_during_send') {
              const state = (await store.getWalletApprovalSession('wint_felix_xfer_1'))!
                .executionResult!;
              const removal = {
                network: 'stellar-testnet' as const,
                txHash: String(state['txHash']),
                blockOrLedger: Number(state['blockOrLedger']),
              };
              await store.tombstoneWalletCashflowEvents({
                ...removal,
                reorgedAtIso: new Date().toISOString(),
              });
              await createWalletApprovalApp({ store }).onTransferRemoval(removal);
            } else if (delivery !== 'accepted')
              return {
                ok: false,
                status: delivery === 'retryable' ? 503 : 400,
                error: 'provider failure',
              };
          }
          return {
            ok: true,
            status: 200,
            messageId: 'wamid.transfer.felix.1',
            responseBody: { messages: [{ id: 'wamid.transfer.felix.1' }] },
          };
        },
      });

      const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
        'sign',
        'verify',
      ]);
      const spki = bytesToBase64Url(
        new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey))
      );

      const regRes = await app.request('/v1/accounts/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
        body: JSON.stringify({
          customerId: 'cust_felix_xfer',
          whatsappUserId: '593991230001',
          displayName: 'Camila',
          locale: 'es',
          passkey: {
            credentialId: 'cred_felix_xfer',
            publicKeySpkiBase64Url: spki,
            rpId: 'approve.pasillo.app',
            counter: 0,
          },
        }),
      });
      expect(regRes.status).toBe(201);
      const owner = (await store.getCustomerWallet('cust_felix_xfer'))!;
      await store.upsertCustomerWallet({ ...owner, stellarDeployed: true });
      await enableReceipts(store, owner.customerId);
      const { account } = (await regRes.json()) as {
        account: { address: string; codeHashOrWasmHash: string };
      };

      const intent: CanonicalTransferIntent = {
        intentId: 'wint_felix_xfer_1',
        customerId: 'cust_felix_xfer',
        lane: 'customer_self_custody',
        actionKind: 'p2p_fiat_transfer',
        family: 'stellar',
        network: 'stellar-testnet',
        walletAddress: account.address,
        asset: 'USDC',
        assetDecimals: 7,
        recipientAddress: STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer,
        beneficiaryId: 'ben_felix_mama',
        amountMinor: '1000000000',
        feeMinor: '0',
        displayCurrency: 'USD',
        displayAmountCents: 10_000,
        displayFeeCents: 0,
        nonce: 'felix_xfer_nonce_1',
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
        createdAt: new Date().toISOString(),
      };

      const prepared = await stellarAdapter.prepareTransaction({
        account: {
          accountId: 'swa_felix_xfer',
          customerId: 'cust_felix_xfer',
          lane: 'customer_self_custody',
          family: 'stellar',
          network: 'stellar-testnet',
          address: account.address,
          contractVersion: 'oz-stellar-accounts@0.8.0',
          codeHashOrWasmHash: account.codeHashOrWasmHash,
          primaryPasskeyId: 'cred_felix_xfer',
          recoveryGuardianIds: [],
          deployed: true,
          createdAt: new Date().toISOString(),
        },
        intent,
      });
      const simulation = await stellarAdapter.simulateTransaction({ prepared });

      const stageRes = await app.request('/v1/approvals/intents', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-workspace-id': DEMO_WORKSPACE_ID },
        body: JSON.stringify({
          customerId: 'cust_felix_xfer',
          channelThreadId: '593991230001',
          locale: 'es',
          recipientDisplayName: 'Elena Vera',
          bankDisplayName: 'MoneyGram Access',
          destinationCity: 'Quito, Ecuador',
          prepared,
          simulation,
        }),
      });
      expect(stageRes.status).toBe(201);
      const staged = (await stageRes.json()) as { intentId: string; token: string };

      const prepareRes = await app.request(
        `/v1/approvals/${staged.intentId}/prepare?token=${encodeURIComponent(staged.token)}`
      );
      const preparedPayload = (await prepareRes.json()) as { webAuthnChallenge: string };
      const signed = await signPasskeyAssertion({
        privateKey: kp.privateKey,
        challenge: preparedPayload.webAuthnChallenge,
        origin: 'https://approve.pasillo.app',
        rpId: 'approve.pasillo.app',
        signCount: 1,
        format: 'der',
      });

      const authRes = await app.request(`/v1/approvals/${staged.intentId}/authorize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          token: staged.token,
          customerId: 'cust_felix_xfer',
          decision: 'approved',
          passkeyProof: { credentialId: 'cred_felix_xfer', ...signed },
        }),
      });
      if (delivery === 'removed_during_send') {
        expect(
          (await store.getWalletApprovalSession(intent.intentId))?.executionResult?.['status']
        ).toBe('reversed');
        expect(
          (await store.getRemittanceSettlementByIdempotencyKey('approval:' + intent.intentId))
            ?.status
        ).toBe('reversed');
        expect(authRes.status).toBe(409);
        expect(await authRes.json()).toMatchObject({ ok: false, status: 'reversed' });
        expect(sentReceipts).toHaveLength(1);
        store.close();
        return;
      }
      expect(authRes.status).toBe(200);
      const authJson = (await authRes.json()) as {
        referenceCode?: string;
        submission: { txHash: string; ledgerOrBlock: number };
      };
      expect(authJson.referenceCode).toBeDefined();
      expect(sentReceipts).toHaveLength(1);
      const receiptBody = sentReceipts[0]!.body;
      expect(receiptBody).toContain('*$100.00 USD*');
      expect(receiptBody).toContain('*Elena Vera*');
      expect(receiptBody).toContain(`Referencia: *${authJson.referenceCode}*`);
      expect(receiptBody).not.toContain('**');
      expect(() => assertFiatCustomerCopy(receiptBody)).not.toThrow();
      const execution = async () =>
        (await store.getWalletApprovalSession(intent.intentId))?.executionResult;
      expect(await execution()).toMatchObject({
        status: 'approved',
        whatsappReceipt: { ok: delivery === 'early_read' || delivery === 'accepted' },
      });
      const receipt = {
        network: 'stellar-testnet' as const,
        status: 'confirmed' as const,
        txHash: authJson.submission.txHash,
        blockOrLedger: authJson.submission.ledgerOrBlock,
      };
      await app.onTransactionFinality({ ...receipt, blockOrLedger: receipt.blockOrLedger - 1 });
      expect(sentReceipts).toHaveLength(1);
      await Promise.all([app.onTransactionFinality(receipt), app.onTransactionFinality(receipt)]);
      await app.onTransactionFinality(receipt);
      expect(sentReceipts).toHaveLength(delivery === 'retryable' ? 2 : 1);
      expect(sentReceipts.at(-1)).toEqual(sentReceipts[0]);
      expect(await execution()).toMatchObject({
        status: 'approved',
        whatsappReceipt: {
          ok: delivery === 'early_read' || delivery === 'accepted' || delivery === 'retryable',
        },
      });
      expect(callbacks[0]).toMatch(/^pasillo:v1:/);
      expect(JSON.stringify(authJson)).not.toContain(callbacks[0]!);
      const update = deliveryEvent(sentReceipts[0]!.to, callbacks.at(-1));
      const apply = (event: Parameters<typeof applyReceiptStatus>[3]) =>
        applyReceiptStatus(store, secret, '100200300', event);
      const before = await execution();
      if (delivery === 'early_read') {
        expect(before?.['whatsappReceipt']).toMatchObject({ ok: true, delivery: 'read' });
      }
      await apply({ ...update, recipientId: '00000000' });
      if (delivery === 'accepted') await apply({ ...update, id: 'wamid.different' });
      if (delivery === 'retryable') await apply({ ...update, callbackData: callbacks[0] });
      expect(await execution()).toEqual(before);
      if (delivery !== 'terminal') {
        await apply(update);
        await apply({ ...update, status: 'failed' });
        expect((await execution())?.['whatsappReceipt']).toMatchObject({
          ok: true,
          delivery: 'read',
        });
      }
      expect(await store.listWalletCashflowByTransaction(receipt)).toHaveLength(1);
      expect(
        (await store.listAuditEvents(DEMO_WORKSPACE_ID)).filter(
          ({ category, targetId }) => category === 'wallet_approval' && targetId === intent.intentId
        )
      ).toHaveLength(1);
      store.close();
    }
  );
});
