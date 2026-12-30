import { createD1HarnessStore, ensureD1Schema } from '@stellar-whatsapp/db';
import { signServiceRequest } from '@stellar-whatsapp/harness';
import { createStellarWalletAdapter } from '@stellar-whatsapp/wallet-stellar';
import { signWhatsAppPayload } from '@stellar-whatsapp/whatsapp';
import { createSqliteBackedD1Shim } from '../../../../packages/db/src/d1-test-shim';
import {
  generatePasskeyFixture,
  signWebAuthnChallenge,
} from '../../../../packages/wallet-stellar/src/testing/passkeys';
import { createApiApp } from '../app';

export const origin = 'https://wallet.example';
const encode = (value: Uint8Array) => Buffer.from(value).toString('base64url');

/** A real API on a real SQL store, with customers who sign in through WhatsApp and approve with a passkey. */
export async function walletPeople() {
  const { d1, sqlite, close } = createSqliteBackedD1Shim();
  await ensureD1Schema(d1);
  const store = createD1HarnessStore(d1);
  let nowMs = Date.parse('2026-12-20T21:41:00Z');
  const codes: string[] = [];
  const hmacSecret = crypto.randomUUID();
  const env = {
    DB: d1,
    PASILLO_WALLET_ORIGIN: origin,
    HARNESS_HMAC_SECRET: hmacSecret,
    AUTH_SESSION_SECRET: crypto.randomUUID(),
    APPROVAL_CONTINUATION_SECRET: crypto.randomUUID(),
    STELLAR_NETWORK: 'stellar-testnet' as const,
  };
  const fetchImpl = Object.assign(
    async (_input: RequestInfo | URL, init?: RequestInit) => {
      const call = JSON.parse(String(init?.body));
      if (call.method !== 'simulateTransaction') throw new Error('Unexpected network call');
      return Response.json({
        jsonrpc: '2.0',
        id: call.id,
        result: {
          latestLedger: 5_999_900,
          minResourceFee: '130000',
          results: [{ xdr: 'AAAAAQ==' }],
        },
      });
    },
    { preconnect: () => {} }
  );
  const adapter = createStellarWalletAdapter({
    fetchImpl,
    defaultSignatureExpirationLedger: 6_000_000,
  });
  const chain: { answers: 'confirmed' | 'failed' } = { answers: 'confirmed' };
  let ledger = 6_000_100;
  const app = createApiApp({
    now: () => new Date(nowMs),
    hmacSecret,
    approvalPublicUrl: origin,
    approvalRpId: 'wallet.example',
    liveRpc: true,
    fetchImpl,
    stellarAdapter: {
      ...adapter,
      async getBalances() {
        return [
          {
            asset: 'USDC',
            decimals: 7,
            rawAmount: '10000000000',
            displayCurrency: 'USD',
            displayAmountCents: 100_000,
          },
        ];
      },
      async submitTransaction({ prepared: { intent, intentHash } }) {
        ledger++;
        return {
          intentId: intent.intentId,
          intentHash,
          network: intent.network,
          txHash: ledger.toString(16).padStart(64, '0'),
          ledgerOrBlock: ledger,
          logIndex: 0,
          status: chain.answers,
          explorerUrl: '',
          submittedAt: new Date(nowMs).toISOString(),
        };
      },
    },
    adapterConfig: {
      whatsappAppSecret: 'fixture',
      whatsappAccessToken: 'fixture',
      whatsappPhoneNumberId: 'fixture',
    },
    async sendWhatsAppReplyImpl(payload) {
      const code = payload.text?.body.match(/[A-F0-9]{16}/)?.[0];
      if (code) codes.push(code);
      return { ok: true, status: 200, responseBody: {} };
    },
    runTurn: async () => ({ text: 'Handled' }),
  });

  async function join(name: string, phone: string, stellarAddress: string) {
    const customerId = 'wa_' + phone;
    const workspaceId = 'ws_' + name.toLowerCase();
    const { keyPair, spkiBase64Url } = await generatePasskeyFixture();
    const credentialId = encode(crypto.getRandomValues(new Uint8Array(32)));
    const wallet = await store.upsertCustomerWallet({
      customerId,
      workspaceId,
      displayName: name,
      whatsappUserId: phone,
      stellarNetwork: 'stellar-testnet',
      stellarAddress,
      stellarDeployed: true,
      arcNetwork: 'arc-testnet',
      arcAddress: '',
      arcDeployed: false,
      passkeyCredentialId: credentialId,
      passkeyPublicKeySpki: spkiBase64Url,
      passkeyRpId: 'wallet.example',
      passkeyCounter: 0,
      holdings: [],
    });
    await store.ensurePersonalWorkspace({
      customerId,
      workspaceId,
      displayName: name,
      whatsappUserId: phone,
    });
    let cookie: string | undefined;
    async function signIn() {
      const body = JSON.stringify({
        entry: [
          {
            changes: [
              {
                value: {
                  messages: [
                    {
                      id: crypto.randomUUID(),
                      type: 'text',
                      text: { body: 'Pasillo login en' },
                      timestamp: String(Math.floor(nowMs / 1000)),
                      from: phone,
                    },
                  ],
                },
              },
            ],
          },
        ],
      });
      await app.request(
        '/v1/channels/whatsapp/webhook',
        {
          method: 'POST',
          body,
          headers: {
            'content-type': 'application/json',
            'x-hub-signature-256': await signWhatsAppPayload(body, 'fixture'),
          },
        },
        env
      );
      const entered = await app.request(
        '/v1/wallet/session',
        {
          method: 'POST',
          headers: { origin, 'content-type': 'application/json' },
          body: JSON.stringify({ code: codes.pop() }),
        },
        env
      );
      return entered.headers.get('set-cookie')!.split(';')[0]!;
    }
    let counter = 0;
    return {
      wallet,
      async get(path: string) {
        cookie ??= await signIn();
        return app.request(origin + '/v1/wallet/' + path, { headers: { cookie } }, env);
      },
      async post(path: string, body: object) {
        cookie ??= await signIn();
        return app.request(
          origin + '/v1/wallet/' + path,
          {
            method: 'POST',
            headers: {
              origin,
              cookie,
              'content-type': 'application/json',
              'idempotency-key': crypto.randomUUID(),
            },
            body: JSON.stringify(body),
          },
          env
        );
      },
      async stage(args: Record<string, unknown>, tool = 'whatsapp.stage_transfer') {
        const request = new Request(origin + '/internal/codemode/execute', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-workspace-id': workspaceId,
            'x-actor-id': customerId,
            'x-harness-scope': 'personal',
          },
          body: JSON.stringify({ tool, args, readOnly: false }),
        });
        const response = await app.fetch(
          await signServiceRequest(request, hmacSecret, new Date(nowMs)),
          env
        );
        const body = (await response.json()) as {
          data: { elicitation: { url: string; intentId: string } };
        };
        if (!response.ok) throw new Error(JSON.stringify(body));
        return body.data.elicitation;
      },
      async reject({ url, intentId }: { url: string; intentId: string }) {
        const token = new URL(url).searchParams.get('token')!;
        return app.request(
          origin + '/v1/approvals/' + intentId + '/authorize',
          {
            method: 'POST',
            headers: { origin, 'content-type': 'application/json' },
            body: JSON.stringify({ token, customerId, decision: 'rejected' }),
          },
          env
        );
      },
      async approve({ url, intentId }: { url: string; intentId: string }) {
        const base = origin + '/v1/approvals/' + intentId;
        const token = new URL(url).searchParams.get('token')!;
        const prompt = (await (
          await app.request(base + '/prepare?token=' + encodeURIComponent(token), {}, env)
        ).json()) as { rpId: string; webAuthnChallenge: string };
        const { sig, clientDataBytes, authData } = await signWebAuthnChallenge({
          privateKey: keyPair.privateKey,
          rpId: prompt.rpId,
          origin,
          signCount: ++counter,
          challengeBase64Url: prompt.webAuthnChallenge,
          asDer: true,
        });
        return app.request(
          base + '/authorize',
          {
            method: 'POST',
            headers: { origin, 'content-type': 'application/json' },
            body: JSON.stringify({
              token,
              customerId,
              decision: 'approved',
              passkeyProof: {
                credentialId,
                signatureBase64Url: encode(sig),
                clientDataJSONBase64Url: encode(clientDataBytes),
                authenticatorDataBase64Url: encode(authData),
              },
            }),
          },
          env
        );
      },
    };
  }

  return {
    app,
    env,
    store,
    sqlite,
    chain,
    ana: await join(
      'Ana',
      '15550100001',
      'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S'
    ),
    diego: await join(
      'Diego',
      '15550100002',
      'CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4'
    ),
    now: () => new Date(nowMs),
    advance(ms: number) {
      nowMs += ms;
    },
    [Symbol.dispose]: close,
  };
}
