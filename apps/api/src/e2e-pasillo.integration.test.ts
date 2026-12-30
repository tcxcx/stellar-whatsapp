import { enableReceipts } from './testing/receipts';
import {
  MOTORA_FX_SIGNATURE_HEADER,
  signMotoraFxRequest,
  getCanonicalArcRegistry,
} from './fx/stablefx';
import { receiptLinks } from './receipts';
import { walletIdentity } from './wallet/identity';
import { serviceClient } from './testing/service-client';
import { browserRegistration } from './approval/registration-fixture';
import { describe, expect, test } from 'bun:test';
import { Keypair, nativeToScVal, StrKey } from '@stellar/stellar-sdk';
import { DEMO_WORKSPACE_ID } from '@stellar-whatsapp/db';
import { createSqliteHarnessStore } from '@stellar-whatsapp/db/sqlite';
import {
  HARNESS_SIGNATURE_HEADER,
  signHmacPayload,
  verifyMcpBearerToken,
} from '@stellar-whatsapp/harness';
import type { LanguageModelV4, LanguageModelV4CallOptions } from '@stellar-whatsapp/intelligence';
import { bytesToBase64Url } from '@stellar-whatsapp/wallet-core';
import {
  createStellarWalletAdapter,
  getStellarNetworkContracts,
} from '@stellar-whatsapp/wallet-stellar';
import {
  assertFiatCustomerCopy,
  signWhatsAppPayload,
  type WhatsAppInteractiveReplyPayload,
} from '@stellar-whatsapp/whatsapp';
import { type ApiWorkerEnv } from './app';

const PUBLIC_URL = 'https://pasillo.example.test';
const RP_ID = 'pasillo.example.test';
const WA_APP_SECRET = 'e2e-pasillo-wa-app-secret-0123456789';
const WA_VERIFY_TOKEN = 'e2e-pasillo-verify-token';
const WA_ACCESS_TOKEN = 'e2e-pasillo-meta-access-token';
const WA_PHONE_NUMBER_ID = '998877665544';
const CUSTOMER_WA_ID = '593991234567';
const { customerId: CUSTOMER_ID, workspaceId: PERSONAL_WORKSPACE_ID } =
  await walletIdentity(CUSTOMER_WA_ID);

const STRICT_CRYPTO_JARGON_RE =
  /\b(usdc|eurc|xlm|soroban|arc|evm|gas|wei|gwei|cctp|0x[a-f0-9]{16,}|G[A-Z2-7]{55}|C[A-Z2-7]{55})\b/i;

function stripHtmlTags(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function assertNoCryptoJargon(text: string): void {
  assertFiatCustomerCopy(text);
  expect(STRICT_CRYPTO_JARGON_RE.test(text)).toBe(false);
}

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

async function sendSignedWhatsAppWebhook(input: {
  readonly gatewayFetch: (request: Request) => Promise<Response>;
  readonly messageId: string;
  readonly from: string;
  readonly displayName: string;
  readonly text: string;
}): Promise<Response> {
  const rawBody = JSON.stringify({
    entry: [
      {
        changes: [
          {
            value: {
              contacts: [{ wa_id: input.from, profile: { name: input.displayName } }],
              messages: [
                {
                  id: input.messageId,
                  from: input.from,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  type: 'text',
                  text: { body: input.text },
                },
              ],
            },
          },
        ],
      },
    ],
  });
  const signature = await signWhatsAppPayload(rawBody, WA_APP_SECRET);
  return input.gatewayFetch(
    new Request(`${PUBLIC_URL}/v1/channels/whatsapp/webhook`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': signature,
      },
      body: rawBody,
    })
  );
}

function findLatestUserText(prompt: LanguageModelV4CallOptions['prompt']): string {
  for (let i = prompt.length - 1; i >= 0; i -= 1) {
    const msg = prompt[i];
    if (msg?.role !== 'user') continue;
    return msg.content
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
      .join('\n');
  }
  return '';
}

function findLastToolResult(prompt: LanguageModelV4CallOptions['prompt']): unknown {
  const last = prompt[prompt.length - 1];
  if (last?.role !== 'tool') return undefined;
  const part = last.content[last.content.length - 1];
  if (part && part.type === 'tool-result') {
    const out = part.output;
    return out.type === 'json' ? out.value : out;
  }
  return undefined;
}

function createE2eToolDrivingModel(): LanguageModelV4 {
  let callSeq = 0;

  const zeroUsage = {
    inputTokens: { total: 20, noCache: 20, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 20, text: 20, reasoning: 0 },
  };

  return {
    specificationVersion: 'v4',
    provider: 'google',
    modelId: 'e2e-tool-driver',
    supportedUrls: {},
    async doGenerate(options) {
      const toolResult = findLastToolResult(options.prompt);
      const userText = findLatestUserText(options.prompt);

      if (toolResult !== undefined) {
        const record = toolResult as Record<string, unknown>;
        const rawCurrencies = record['currencies'] as
          | Array<{ currency: string; availableCents?: number }>
          | undefined;
        if (record['walletLinked'] === true && Array.isArray(rawCurrencies)) {
          const lines = rawCurrencies
            .filter((b) => (b.availableCents ?? 0) > 0)
            .map((b) => {
              const prefix = b.currency === 'EUR' ? '€' : '$';
              return `${b.currency}: ${prefix}${((b.availableCents ?? 0) / 100).toFixed(2)}`;
            });
          const total = ((Number(record['totalAvailableCents'] ?? 0) || 0) / 100).toFixed(2);
          return {
            content: [
              { type: 'text', text: `Tu saldo total es $${total} USD.\n${lines.join('\n')}` },
            ],
            finishReason: { unified: 'stop', raw: 'stop' },
            usage: zeroUsage,
            warnings: [],
          };
        }
        return {
          content: [{ type: 'text', text: 'Operación preparada. Confírmala con Face ID.' }],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: zeroUsage,
          warnings: [],
        };
      }

      callSeq += 1;
      if (/saldo|balance/i.test(userText)) {
        return {
          content: [
            {
              type: 'tool-call',
              toolCallId: `e2e_tc_${callSeq}`,
              toolName: 'codemode_execute',
              input: JSON.stringify({ tool: 'wallet.get_fiat_balance', args: {} }),
            },
          ],
          finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
          usage: zeroUsage,
          warnings: [],
        };
      }

      if (/convierte/i.test(userText)) {
        return {
          content: [
            {
              type: 'tool-call',
              toolCallId: `e2e_tc_${callSeq}`,
              toolName: 'codemode_execute',
              input: JSON.stringify({
                tool: 'whatsapp.stage_fx_convert',
                args: {
                  fromCurrency: 'USD',
                  toCurrency: 'EUR',
                  amountCents: 2_000,
                },
              }),
            },
          ],
          finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
          usage: zeroUsage,
          warnings: [],
        };
      }

      if (/env[ií]a/i.test(userText)) {
        return {
          content: [
            {
              type: 'tool-call',
              toolCallId: `e2e_tc_${callSeq}`,
              toolName: 'codemode_execute',
              input: JSON.stringify({
                tool: 'whatsapp.stage_transfer',
                args: {
                  action: 'send',
                  recipientWaId: '+15550100002',
                  amountCents: 5_000,
                  currency: 'USD',
                },
              }),
            },
          ],
          finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
          usage: zeroUsage,
          warnings: [],
        };
      }

      return {
        content: [{ type: 'text', text: 'Hola, ¿en qué te puedo ayudar hoy?' }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: zeroUsage,
        warnings: [],
      };
    },
    async doStream() {
      throw new Error('Streaming not expected in E2E test');
    },
  };
}

describe('Pasillo end-to-end WhatsApp -> Passkey -> Balance -> FX -> Remittance flow', () => {
  test('proves onboarding, balance, multicurrency FX conversion, and remittance with real SQLite and WebAuthn P-256', async () => {
    const store = createSqliteHarnessStore(':memory:');
    const outboundMessages: WhatsAppInteractiveReplyPayload[] = [];

    const arcAccount = '0x' + '1'.repeat(40);
    const eurc = getCanonicalArcRegistry(5042002).assets.EURC!.address.toLowerCase();
    const usdc = Buffer.from(
      StrKey.decodeContract(getStellarNetworkContracts('stellar-testnet').usdcSac)
    );
    const mintTx = '0x' + 'ab'.repeat(32);
    const tradeTx = '0x' + 'ef'.repeat(32);
    let balanceUSDC = 5_000_000_000n;
    let balanceEURC = 0n;
    let tradeCount = 0;
    const mockMetaFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(input, init);
      if (req.url.startsWith('https://graph.facebook.com/')) {
        const authHeader = req.headers.get('authorization');
        expect(authHeader).toBe(`Bearer ${WA_ACCESS_TOKEN}`);
        const payload = (await req.json()) as WhatsAppInteractiveReplyPayload;
        outboundMessages.push(payload);
        return Response.json(
          { messages: [{ id: `wamid.out.${outboundMessages.length}` }] },
          { status: 200 }
        );
      }
      if (req.url === 'https://relay.arc.test/submit') {
        const body = (await req.json()) as {
          action: string;
          network: string;
          customerId: string;
          passkey: { credentialId: string };
        };
        expect(req.headers.get('authorization')).toBe('Bearer relay-token');
        expect(body).toMatchObject({
          action: 'resolve_account',
          network: 'arc-testnet',
          customerId: CUSTOMER_ID,
        });
        return Response.json({
          address: arcAccount,
          network: body.network,
          customerId: body.customerId,
          credentialId: body.passkey.credentialId,
        });
      }
      if (req.url === 'https://dex.arc.test/quote') {
        const body = (await req.json()) as { fromAmount?: string };
        const amt = Number.parseFloat(body.fromAmount ?? '20');
        return Response.json({
          quoteId: 'sfx_q_dex_e2e_1',
          toAmount: (amt * 0.92).toFixed(2),
          minAmountOut: (amt * 0.91).toFixed(2),
          rate: '0.920000',
          feeAmount: '0.03',
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        });
      }
      if (req.url === 'https://dex.arc.test/swap') {
        tradeCount++;
        return Response.json({
          tradeId: 'dex_t_e2e_1',
          status: 'settled',
          amountOut: '18.40',
          txHash: tradeTx,
        });
      }
      if (req.url.includes('soroban') || req.url.includes('rpc.testnet.arc')) {
        const rpcBody = (await req.json()) as {
          method?: string;
          params?: { transaction?: string; 0?: { to?: string } };
        };
        if (rpcBody.method === 'eth_call') {
          const amount = rpcBody.params?.[0]?.to?.toLowerCase() === eurc ? balanceEURC : 0n;
          return Response.json({
            jsonrpc: '2.0',
            id: 1,
            result: '0x' + amount.toString(16).padStart(64, '0'),
          });
        }
        if (rpcBody.method === 'eth_getTransactionReceipt')
          return Response.json({ jsonrpc: '2.0', id: 1, result: null });
        if (rpcBody.method === 'eth_getCode') {
          return Response.json({ jsonrpc: '2.0', id: 1, result: '0x6001' });
        }
        if (rpcBody.method === 'eth_chainId') {
          return Response.json({ jsonrpc: '2.0', id: 1, result: '0x4cef52' });
        }
        if (rpcBody.method === 'getLatestLedger') {
          return Response.json({ jsonrpc: '2.0', id: 1, result: { sequence: 6_500_000 } });
        }
        if (rpcBody.method === 'simulateTransaction') {
          const isUSDC = Buffer.from(rpcBody.params?.transaction ?? '', 'base64').includes(usdc);
          const usdcXdr = nativeToScVal(isUSDC ? balanceUSDC : 0n, { type: 'i128' }).toXdr(
            'base64'
          );
          return Response.json({
            jsonrpc: '2.0',
            id: 1,
            result: {
              latestLedger: 6_499_900,
              minResourceFee: '145000',
              results: [{ xdr: usdcXdr, auth: [] }],
            },
          });
        }
        return Response.json({ jsonrpc: '2.0', id: 1, result: { entries: [] } });
      }
      throw new Error(`Unexpected external network request in offline E2E test: ${req.url}`);
    }) as unknown as typeof fetch;

    let relayerSeq = 0;
    const e2eStellarAdapter = createStellarWalletAdapter({
      defaultSignatureExpirationLedger: 6_500_000,
      fetchImpl: mockMetaFetch,
      relayerProxy: {
        async submitSorobanAuth(input) {
          relayerSeq += 1;
          return {
            txHash: `${input.intentHash.slice(0, 48)}${String(relayerSeq).padStart(16, '0')}`,
            status: 'confirmed',
            ledger: 6_500_000 + relayerSeq,
          };
        },
        async submitHostFunction() {
          relayerSeq += 1;
          return {
            txHash: `${String(relayerSeq).padStart(64, 'b')}`,
            status: 'confirmed',
            ledger: 6_500_000 + relayerSeq,
          };
        },
      },
    });

    const unifiedEnv: ApiWorkerEnv = {
      ENVIRONMENT: 'test',
      APPROVAL_ORIGIN: PUBLIC_URL,
      APPROVAL_RP_ID: RP_ID,
      APPROVAL_PUBLIC_URL: PUBLIC_URL,
      NEXT_PUBLIC_APP_URL: PUBLIC_URL,
      ARC_DEX_API_URL: 'https://dex.arc.test',
      STABLEFX_CHAIN_ID: '5042002',
      STELLAR_NETWORK: 'stellar-testnet',
      STELLAR_LIVE_RPC: 'true',
      STELLAR_ALLOW_CCTP_CONTRACTS: 'true',
      CCTP_LIVE: 'true',
      ARC_SUBMITTER_URL: 'https://relay.arc.test/submit',
      ARC_SUBMITTER_TOKEN: 'relay-token',
      ARC_SPONSOR_PRIVATE_KEY: '0x' + '45'.repeat(32),
      STABLEFX_HMAC_SECRET: 'e2e-stablefx-hmac-secret-32-bytes!',
      GOLDSKY_WEBHOOK_SECRET: crypto.randomUUID(),
      APPROVAL_CONTINUATION_SECRET: 'e2e-test-approval-continuation-key-' + crypto.randomUUID(),
      WHATSAPP_APP_SECRET: WA_APP_SECRET,
      WHATSAPP_VERIFY_TOKEN: WA_VERIFY_TOKEN,
      WHATSAPP_ACCESS_TOKEN: WA_ACCESS_TOKEN,
      WHATSAPP_PHONE_NUMBER_ID: WA_PHONE_NUMBER_ID,
      // An approved exchange asks this server for its own quote, which must not count as a caller.
      REQUEST_LIMITS: { limit: async ({ key }) => ({ success: !key.startsWith('quotes ') }) },
    };

    const unifiedApp = serviceClient({
      store,
      appBaseUrl: PUBLIC_URL,
      approvalPublicUrl: PUBLIC_URL,
      approvalRpId: RP_ID,
      stellarAdapter: e2eStellarAdapter,
      fxBridgeAdapter: {
        async submitBurn(input) {
          if (!input.existingTxHash) throw new Error('Expected signed burn');
          balanceUSDC -= 200_000_000n;
          return { txHash: input.existingTxHash, status: 'submitted' };
        },
        async fetchAttestation() {
          return { attestationHash: '0x' + 'a'.repeat(64), cctpNonce: '42' };
        },
        async mintDestination() {
          return { txHash: mintTx, status: 'submitted' };
        },
        async unwindToSource() {
          throw new Error('Unexpected unwind');
        },
      },
      modelConfig: { customModel: createE2eToolDrivingModel() },
      adapterConfig: {
        whatsappAppSecret: WA_APP_SECRET,
        whatsappVerifyToken: WA_VERIFY_TOKEN,
        whatsappAccessToken: WA_ACCESS_TOKEN,
        whatsappPhoneNumberId: WA_PHONE_NUMBER_ID,
      },
      fetchImpl: mockMetaFetch,
    });

    const gateway = {
      fetch: (request: Request) => Promise.resolve(unifiedApp.fetch(request, unifiedEnv)),
    };

    try {
      const keyPair = await crypto.subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' },
        true,
        ['sign', 'verify']
      );
      const spkiBase64Url = bytesToBase64Url(
        new Uint8Array(await crypto.subtle.exportKey('spki', keyPair.publicKey))
      );
      const credentialId = bytesToBase64Url(new TextEncoder().encode('cred_ana_e2e_p256'));

      const helloRes = await sendSignedWhatsAppWebhook({
        gatewayFetch: gateway.fetch,
        messageId: 'wamid.in.1',
        from: CUSTOMER_WA_ID,
        displayName: 'Ana',
        text: 'Hola',
      });
      expect(helloRes.status).toBe(200);
      const helloJson = (await helloRes.json()) as {
        ok: boolean;
        delivery?: { delivered: boolean; messageId?: string };
      };
      expect(helloJson.ok).toBe(true);
      expect(helloJson.delivery?.delivered).toBe(true);
      expect(outboundMessages).toHaveLength(1);

      const onboardOutbound = outboundMessages[0]!;
      expect(onboardOutbound.to).toBe(CUSTOMER_WA_ID);
      expect(onboardOutbound.type).toBe('interactive');
      expect(onboardOutbound.interactive?.type).toBe('cta_url');
      if (onboardOutbound.interactive?.type !== 'cta_url') {
        throw new Error('Expected cta_url onboarding card');
      }
      expect(onboardOutbound.interactive.action.parameters.display_text).toBe('Activar cuenta');
      assertNoCryptoJargon(
        `${onboardOutbound.interactive.header?.text ?? ''} ${onboardOutbound.interactive.body.text} ${onboardOutbound.interactive.action.parameters.display_text}`
      );

      const onboardingUrl = new URL(onboardOutbound.interactive.action.parameters.url);
      expect(onboardingUrl.origin).toBe(PUBLIC_URL);
      expect(onboardingUrl.pathname).toStartWith('/onboard/onb_');
      const onboardingSessionId = onboardingUrl.pathname.split('/')[2]!;
      const onboardingToken = onboardingUrl.searchParams.get('token')!;
      expect(onboardingToken.length).toBeGreaterThanOrEqual(16);

      const onboardPageRes = await gateway.fetch(new Request(onboardingUrl.toString()));
      expect(onboardPageRes.status).toBe(200);
      expect(onboardPageRes.headers.get('x-frame-options')).toBe('DENY');
      expect(onboardPageRes.headers.get('content-security-policy')).toContain(
        "frame-ancestors 'none'"
      );
      const onboardHtml = await onboardPageRes.text();
      expect(onboardHtml).toContain('Activa tu cuenta Pasillo, Ana');
      assertNoCryptoJargon(stripHtmlTags(onboardHtml));

      const completeOnboardRes = await gateway.fetch(
        new Request(`${PUBLIC_URL}/v1/onboarding/${onboardingSessionId}/complete`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: await browserRegistration(onboardHtml, {
            token: onboardingToken,
            passkey: {
              credentialId,
              publicKeySpkiBase64Url: spkiBase64Url,
              rpId: RP_ID,
            },
          }),
        })
      );
      expect(completeOnboardRes.status).toBe(200);
      const completeOnboardJson = (await completeOnboardRes.json()) as {
        ok: boolean;
        wallet: {
          customerId: string;
          stellarAddress: string;
          arcAddress: string;
          whatsappUserId: string;
        };
        whatsappReceipt?: { ok: boolean };
      };
      expect(completeOnboardJson.ok).toBe(true);
      expect(completeOnboardJson.wallet.customerId).toBe(CUSTOMER_ID);
      expect(completeOnboardJson.wallet.stellarAddress).toMatch(/^C[A-Z2-7]{55}$/);
      expect(completeOnboardJson.wallet.arcAddress).toBe(arcAccount);
      expect(completeOnboardJson.whatsappReceipt?.ok).toBe(true);

      const persistedWallet = await store.getCustomerWalletByWhatsApp(CUSTOMER_WA_ID);
      expect(persistedWallet).not.toBeNull();
      expect(persistedWallet?.stellarAddress).toBe(completeOnboardJson.wallet.stellarAddress);
      expect(persistedWallet?.arcAddress).toBe(completeOnboardJson.wallet.arcAddress);
      expect(persistedWallet?.passkeyCredentialId).toBe(credentialId);

      expect(outboundMessages).toHaveLength(2);
      const welcomeOutbound = outboundMessages[1]!;
      expect(welcomeOutbound.to).toBe(CUSTOMER_WA_ID);
      expect(welcomeOutbound.type).toBe('text');
      expect(welcomeOutbound.text?.body).toContain('cuenta Pasillo quedó activa');
      assertNoCryptoJargon(welcomeOutbound.text?.body ?? '');

      const paidRes = await gateway.fetch(
        new Request(`${PUBLIC_URL}/v1/webhooks/goldsky`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-webhook-secret': unifiedEnv.GOLDSKY_WEBHOOK_SECRET!,
          },
          body: JSON.stringify([
            {
              network: 'stellar-testnet',
              txHash: 'd4'.repeat(32),
              asset: 'USDC',
              logIndex: 0,
              senderAddress: Keypair.random().publicKey(),
              recipientAddress: persistedWallet!.stellarAddress,
              amountMinor: '250000000',
            },
          ]),
        })
      );
      expect(await paidRes.json()).toMatchObject({ notified: 1 });
      const paidOutbound = outboundMessages.pop()!;
      expect(paidOutbound.to).toBe(CUSTOMER_WA_ID);
      expect(paidOutbound.text?.body).toContain('$25.00');
      expect(outboundMessages).toHaveLength(2);

      const replayOnboardRes = await gateway.fetch(
        new Request(`${PUBLIC_URL}/v1/onboarding/${onboardingSessionId}/complete`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: await browserRegistration(onboardHtml, {
            token: onboardingToken,
            passkey: {
              credentialId,
              publicKeySpkiBase64Url: spkiBase64Url,
              rpId: RP_ID,
            },
          }),
        })
      );
      expect(replayOnboardRes.status).toBe(409);

      const balanceRes = await sendSignedWhatsAppWebhook({
        gatewayFetch: gateway.fetch,
        messageId: 'wamid.in.2',
        from: CUSTOMER_WA_ID,
        displayName: 'Ana',
        text: '¿Cuánto tengo de saldo?',
      });
      expect(balanceRes.status).toBe(200);
      expect(outboundMessages).toHaveLength(3);

      const balanceOutbound = outboundMessages[2]!;
      expect(balanceOutbound.to).toBe(CUSTOMER_WA_ID);
      expect(balanceOutbound.type).toBe('text');
      expect(balanceOutbound.text?.body).toContain('$500.00');
      expect(balanceOutbound.text?.body).toContain('USD');
      assertNoCryptoJargon(balanceOutbound.text?.body ?? '');

      const chatBalanceRes = await gateway.fetch(
        new Request(`${PUBLIC_URL}/v1/chat`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            message: '¿Cuánto tengo de saldo?',
            workspaceId: PERSONAL_WORKSPACE_ID,
            actorId: CUSTOMER_ID,
            channel: 'whatsapp',
          }),
        })
      );
      expect(chatBalanceRes.status).toBe(200);
      const chatBalanceJson = (await chatBalanceRes.json()) as { ok: boolean; text: string };
      expect(chatBalanceJson.ok).toBe(true);
      expect(chatBalanceJson.text).toContain('$500.00');
      assertNoCryptoJargon(chatBalanceJson.text);

      const fxWebhookRes = await sendSignedWhatsAppWebhook({
        gatewayFetch: gateway.fetch,
        messageId: 'wamid.in.3',
        from: CUSTOMER_WA_ID,
        displayName: 'Ana',
        text: 'Convierte $20 USD a EUR',
      });
      expect(fxWebhookRes.status).toBe(200);
      expect(outboundMessages).toHaveLength(4);

      const fxCardOutbound = outboundMessages[3]!;
      expect(fxCardOutbound.to).toBe(CUSTOMER_WA_ID);
      expect(fxCardOutbound.type).toBe('interactive');
      expect(fxCardOutbound.interactive?.type).toBe('cta_url');
      if (fxCardOutbound.interactive?.type !== 'cta_url') {
        throw new Error('Expected cta_url FX conversion approval card');
      }
      expect(fxCardOutbound.interactive.header?.text).toBe('Confirmar cambio');
      expect(fxCardOutbound.interactive.action.parameters.display_text).toBe(
        'Confirmar con FaceID'
      );
      expect(fxCardOutbound.interactive.body.text).toContain('$20.00 USD');
      expect(fxCardOutbound.interactive.body.text).toContain('EUR');
      assertNoCryptoJargon(
        `${fxCardOutbound.interactive.header?.text ?? ''} ${fxCardOutbound.interactive.body.text} ${fxCardOutbound.interactive.action.parameters.display_text}`
      );

      const fxApprovalUrl = new URL(fxCardOutbound.interactive.action.parameters.url);
      expect(fxApprovalUrl.origin).toBe(PUBLIC_URL);
      expect(fxApprovalUrl.pathname).toStartWith('/approve/wint_fx_');
      const fxIntentId = fxApprovalUrl.pathname.split('/')[2]!;
      const fxToken = fxApprovalUrl.searchParams.get('token')!;

      const fxPageRes = await gateway.fetch(new Request(fxApprovalUrl.toString()));
      expect(fxPageRes.status).toBe(200);
      expect(fxPageRes.headers.get('x-frame-options')).toBe('DENY');
      expect(fxPageRes.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
      assertNoCryptoJargon(stripHtmlTags(await fxPageRes.text()));

      const fxPrepareRes = await gateway.fetch(
        new Request(
          `${PUBLIC_URL}/v1/approvals/${fxIntentId}/prepare?token=${encodeURIComponent(fxToken)}`
        )
      );
      expect(fxPrepareRes.status).toBe(200);
      const fxPrepareJson = (await fxPrepareRes.json()) as {
        ok: boolean;
        sessionKind: string;
        hasRegisteredPasskey: boolean;
        steps: Array<{ stepIndex: number; kind: string; challengeBase64Url: string }>;
      };
      expect(fxPrepareJson.ok).toBe(true);
      expect(fxPrepareJson.sessionKind).toBe('cctp_convert');
      expect(fxPrepareJson.hasRegisteredPasskey).toBe(true);
      expect(fxPrepareJson.steps).toHaveLength(2);
      expect(fxPrepareJson.steps[0]?.kind).toBe('usdc_approve');
      expect(fxPrepareJson.steps[1]?.kind).toBe('cctp_deposit_for_burn');
      expect(fxPrepareJson.steps[0]?.challengeBase64Url).not.toBe(
        fxPrepareJson.steps[1]?.challengeBase64Url
      );

      const fxStep0Signed = await signPasskeyAssertion({
        privateKey: keyPair.privateKey,
        challenge: fxPrepareJson.steps[0]!.challengeBase64Url,
        origin: PUBLIC_URL,
        rpId: RP_ID,
        signCount: 1,
        format: 'der',
      });
      const fxStep1Signed = await signPasskeyAssertion({
        privateKey: keyPair.privateKey,
        challenge: fxPrepareJson.steps[1]!.challengeBase64Url,
        origin: PUBLIC_URL,
        rpId: RP_ID,
        signCount: 2,
        format: 'raw',
      });

      const fxAuthorizeRequest = new Request(`${PUBLIC_URL}/v1/approvals/${fxIntentId}/authorize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          token: fxToken,
          customerId: CUSTOMER_ID,
          decision: 'approved',
          passkeyProof: { credentialId, ...fxStep0Signed },
          stepProofs: [
            { credentialId, ...fxStep0Signed },
            { credentialId, ...fxStep1Signed },
          ],
        }),
      });
      const paused = await unifiedApp.fetch(fxAuthorizeRequest.clone(), {
        ...unifiedEnv,
        CCTP_LIVE: 'false',
      });
      expect(paused.status).toBe(503);
      expect(await paused.json()).toMatchObject({ code: 'CONVERSION_NOT_CONFIGURED' });
      const fxAuthorizeRes = await gateway.fetch(fxAuthorizeRequest);
      expect(fxAuthorizeRes.status).toBe(202);
      const fxAuthorizeJson = (await fxAuthorizeRes.json()) as {
        fxConversion: { conversionId: string };
      };
      expect(fxAuthorizeJson).toMatchObject({
        ok: true,
        status: 'awaiting_conversion',
        stepSubmissions: [{ kind: 'usdc_approve' }, { kind: 'cctp_deposit_for_burn' }],
        fxConversion: { status: 'mint_submitted', toAsset: 'EURC' },
      });
      const { conversionId } = fxAuthorizeJson.fxConversion;
      const postTransfer = async (
        txHash: string,
        asset: string,
        amountMinor: string,
        senderAddress: string | null,
        logIndex: number,
        recipientAddress = arcAccount
      ) => {
        const path = '/v1/webhooks/fx-events';
        const method = 'POST';
        const body = JSON.stringify({
          kind: 'transfer',
          conversionId,
          network: 'arc-testnet',
          recipientAddress,
          txHash,
          asset,
          amountMinor,
          senderAddress,
          logIndex,
          blockOrLedger: txHash === mintTx ? 100 : 101,
        });
        const signature = await signMotoraFxRequest({
          secret: unifiedEnv.STABLEFX_HMAC_SECRET!,
          path,
          method,
          body,
          timestampSeconds: Math.floor(Date.now() / 1000),
        });
        return gateway.fetch(
          new Request(PUBLIC_URL + path, {
            method,
            body,
            headers: {
              'content-type': 'application/json',
              [MOTORA_FX_SIGNATURE_HEADER]: signature,
            },
          })
        );
      };
      expect(outboundMessages).toHaveLength(4);
      expect(tradeCount).toBe(0);
      const minted = await postTransfer(mintTx, 'USDC', '20000000', null, 1);
      expect(await minted.json()).toMatchObject({ ok: true, status: 'fx_submitted' });
      expect(tradeCount).toBe(1);
      expect(outboundMessages).toHaveLength(4);
      expect((await store.getWalletApprovalSession(fxIntentId))?.executionResult?.['status']).toBe(
        'awaiting_conversion'
      );
      balanceEURC = 18_400_000n;
      const debit = await postTransfer(
        tradeTx,
        'USDC',
        '20000000',
        arcAccount,
        2,
        '0x' + '3'.repeat(40)
      );
      expect(await debit.json()).toMatchObject({ ok: true, status: 'fx_submitted' });
      expect(outboundMessages).toHaveLength(4);
      const settle = () =>
        postTransfer(tradeTx, 'EURC', String(balanceEURC), '0x' + '3'.repeat(40), 3);
      expect(await (await settle()).json()).toMatchObject({ ok: true, status: 'completed' });
      expect((await settle()).status).toBe(200);
      expect((await store.getWalletApprovalSession(fxIntentId))?.executionResult).toMatchObject({
        status: 'approved',
        fxConversion: { actualReceivedAmount: '18.40', toAsset: 'EURC', txHash: tradeTx },
      });
      const walletAfterFx = await store.getCustomerWallet(CUSTOMER_ID);
      expect(walletAfterFx?.passkeyCounter).toBe(2);
      expect(walletAfterFx?.holdings).toHaveLength(0);
      const approvedAfterFx = await store.listPendingApprovals(PERSONAL_WORKSPACE_ID, 'approved');
      expect(
        approvedAfterFx.some((record) => record.actionType === 'multicurrency_fx_convert')
      ).toBe(true);

      expect(outboundMessages).toHaveLength(5);
      const fxReceiptOutbound = outboundMessages[4]!;
      expect(fxReceiptOutbound.to).toBe(CUSTOMER_WA_ID);
      expect(fxReceiptOutbound.type).toBe('text');
      expect(fxReceiptOutbound.text?.body).toContain('EUR');
      expect(fxReceiptOutbound.text?.body).toContain('confirmado');
      assertNoCryptoJargon(fxReceiptOutbound.text?.body ?? '');

      const postFxBalanceRes = await sendSignedWhatsAppWebhook({
        gatewayFetch: gateway.fetch,
        messageId: 'wamid.in.4',
        from: CUSTOMER_WA_ID,
        displayName: 'Ana',
        text: 'saldo',
      });
      expect(postFxBalanceRes.status).toBe(200);
      expect(outboundMessages).toHaveLength(6);

      const postFxBalanceOutbound = outboundMessages[5]!;
      expect(postFxBalanceOutbound.to).toBe(CUSTOMER_WA_ID);
      expect(postFxBalanceOutbound.type).toBe('text');
      expect(postFxBalanceOutbound.text?.body).toContain('USD: $480.00');
      expect(postFxBalanceOutbound.text?.body).toContain('EUR: €18.40');
      assertNoCryptoJargon(postFxBalanceOutbound.text?.body ?? '');

      const peer = await walletIdentity('15550100002');
      await store.ensurePersonalWorkspace({
        ...peer,
        whatsappUserId: '15550100002',
        displayName: 'Mamá',
      });
      const recipientKey = await crypto.subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' },
        true,
        ['sign', 'verify']
      );
      const recipientWallet = await store.upsertCustomerWallet({
        ...peer,
        whatsappUserId: '15550100002',
        displayName: 'Mamá',
        stellarNetwork: persistedWallet!.stellarNetwork,
        stellarAddress: 'GAAH4OT36RRCCAGKARGPN2HLHT2NOBVFHO4GUHA6CF7UKQ4MMV24WQ4N',
        stellarDeployed: true,
        arcNetwork: 'arc-testnet',
        arcAddress: '',
        arcDeployed: false,
        passkeyCredentialId: bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32))),
        passkeyRpId: RP_ID,
        passkeyPublicKeySpki: bytesToBase64Url(
          new Uint8Array(await crypto.subtle.exportKey('spki', recipientKey.publicKey))
        ),
        passkeyCounter: 0,
        holdings: [],
        locale: 'es',
      });
      const sendWebhookRes = await sendSignedWhatsAppWebhook({
        gatewayFetch: gateway.fetch,
        messageId: 'wamid.in.5',
        from: CUSTOMER_WA_ID,
        displayName: 'Ana',
        text: 'Envía $50 a mamá al +15550100002 por Pasillo',
      });
      expect(sendWebhookRes.status).toBe(200);
      expect(outboundMessages).toHaveLength(7);

      const sendCardOutbound = outboundMessages[6]!;
      expect(sendCardOutbound.to).toBe(CUSTOMER_WA_ID);
      expect(sendCardOutbound.type).toBe('interactive');
      expect(sendCardOutbound.interactive?.type).toBe('cta_url');
      if (sendCardOutbound.interactive?.type !== 'cta_url') {
        throw new Error('Expected cta_url remittance approval card');
      }
      expect(sendCardOutbound.interactive.header?.text).toBe('Confirmar envío');
      expect(sendCardOutbound.interactive.action.parameters.display_text).toBe(
        'Confirmar con FaceID'
      );
      expect(sendCardOutbound.interactive.body.text).toContain('Mamá');
      expect(sendCardOutbound.interactive.body.text).toContain('50');
      expect(sendCardOutbound.interactive.body.text).not.toContain('Deuna');
      assertNoCryptoJargon(
        `${sendCardOutbound.interactive.header?.text ?? ''} ${sendCardOutbound.interactive.body.text} ${sendCardOutbound.interactive.action.parameters.display_text}`
      );

      const txApprovalUrl = new URL(sendCardOutbound.interactive.action.parameters.url);
      expect(txApprovalUrl.origin).toBe(PUBLIC_URL);
      expect(txApprovalUrl.pathname).toStartWith('/approve/wint_tx_');
      const txIntentId = txApprovalUrl.pathname.split('/')[2]!;
      const txToken = txApprovalUrl.searchParams.get('token')!;

      const txPageRes = await gateway.fetch(new Request(txApprovalUrl.toString()));
      expect(txPageRes.status).toBe(200);
      expect(txPageRes.headers.get('x-frame-options')).toBe('DENY');
      expect(txPageRes.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
      const txHtml = await txPageRes.text();
      expect(txHtml).toContain('Liquidación confirmada');
      expect(txHtml).toContain('Mamá');
      expect(txHtml).not.toContain('Deuna');
      assertNoCryptoJargon(stripHtmlTags(txHtml));

      const txPrepareRes = await gateway.fetch(
        new Request(
          `${PUBLIC_URL}/v1/approvals/${txIntentId}/prepare?token=${encodeURIComponent(txToken)}`
        )
      );
      expect(txPrepareRes.status).toBe(200);
      const txPrepareJson = (await txPrepareRes.json()) as {
        ok: boolean;
        sessionKind: string;
        webAuthnChallenge: string;
        sorobanAuthDigestChallenge?: string;
        hasRegisteredPasskey: boolean;
      };
      expect(txPrepareJson.ok).toBe(true);
      expect(txPrepareJson.sessionKind).toBe('transfer');
      expect(txPrepareJson.hasRegisteredPasskey).toBe(true);
      expect(txPrepareJson.sorobanAuthDigestChallenge).toBeDefined();
      expect(txPrepareJson.webAuthnChallenge).toBe(txPrepareJson.sorobanAuthDigestChallenge ?? '');

      const txSigned = await signPasskeyAssertion({
        privateKey: keyPair.privateKey,
        challenge: txPrepareJson.webAuthnChallenge,
        origin: PUBLIC_URL,
        rpId: RP_ID,
        signCount: 3,
        format: 'der',
      });

      const txAuthorizeRes = await gateway.fetch(
        new Request(`${PUBLIC_URL}/v1/approvals/${txIntentId}/authorize`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            token: txToken,
            customerId: CUSTOMER_ID,
            decision: 'approved',
            passkeyProof: { credentialId, ...txSigned },
          }),
        })
      );
      expect(txAuthorizeRes.status).toBe(200);
      const txAuthorizeJson = (await txAuthorizeRes.json()) as {
        ok: boolean;
        status: string;
        submission: { txHash: string; status: string };
        whatsappReceipt?: { ok: boolean };
      };
      expect(txAuthorizeJson.ok).toBe(true);
      expect(txAuthorizeJson.status).toBe('approved');
      expect(txAuthorizeJson.submission.status).toBe('confirmed');
      expect(txAuthorizeJson.submission.txHash.length).toBeGreaterThanOrEqual(32);
      expect(txAuthorizeJson.whatsappReceipt?.ok).toBe(true);

      const completed = await store.getWalletApprovalSession(txIntentId);
      const recordedSettlement = completed?.executionResult?.['settlement'] as {
        settlementId: string;
      };
      const repeatedNotice = await gateway.fetch(
        new Request(`${PUBLIC_URL}/v1/internal/notifications/settlement`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ settlementId: recordedSettlement.settlementId }),
        })
      );
      expect(repeatedNotice.status).toBe(200);
      expect(await repeatedNotice.json()).toMatchObject({ ok: true, duplicate: true });
      expect(outboundMessages).toHaveLength(8);
      const txReplayRes = await gateway.fetch(
        new Request(`${PUBLIC_URL}/v1/approvals/${txIntentId}/authorize`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            token: txToken,
            customerId: CUSTOMER_ID,
            decision: 'approved',
            passkeyProof: { credentialId, ...txSigned },
          }),
        })
      );
      expect(txReplayRes.status).toBe(409);

      const walletAfterTx = await store.getCustomerWallet(CUSTOMER_ID);
      expect(walletAfterTx?.passkeyCounter).toBe(3);

      const approvedAfterTx = await store.listPendingApprovals(PERSONAL_WORKSPACE_ID, 'approved');
      expect(
        approvedAfterTx.some(
          (record) =>
            record.actionType === 'whatsapp.execute_transfer' && record.amountCents === 5_000
        )
      ).toBe(true);

      const auditEvents = await store.listAuditEvents(PERSONAL_WORKSPACE_ID, 30);
      expect(auditEvents.some((event) => event.action === 'onboarding.completed')).toBe(true);
      expect(auditEvents.some((event) => event.action === 'approval.cctp_convert.approved')).toBe(
        true
      );
      expect(auditEvents.some((event) => event.action === 'approval.transfer.approved')).toBe(true);

      expect(outboundMessages).toHaveLength(8);
      const txReceiptOutbound = outboundMessages[7]!;
      expect(txReceiptOutbound.to).toBe(CUSTOMER_WA_ID);
      expect(txReceiptOutbound.type).toBe('text');
      expect(txReceiptOutbound.text?.body).toContain('$50.00 USD');
      expect(
        await store.listWalletCashflowByTransaction({
          network: 'stellar-testnet',
          txHash: txAuthorizeJson.submission.txHash,
        })
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            customerId: recipientWallet.customerId,
            direction: 'inflow',
            amountDisplayCents: 5_000,
          }),
          expect.objectContaining({
            customerId: CUSTOMER_ID,
            direction: 'outflow',
            amountDisplayCents: 5_000,
          }),
        ])
      );
      expect(txReceiptOutbound.text?.body).toContain('Mamá');
      expect(txReceiptOutbound.text?.body).not.toContain('Deuna');
      expect(txReceiptOutbound.text?.body).toContain('confirmado');
      assertNoCryptoJargon(txReceiptOutbound.text?.body ?? '');

      const goldsky = async (events: readonly unknown[]) => {
        const response = await gateway.fetch(
          new Request(PUBLIC_URL + '/v1/webhooks/goldsky', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-goldsky-secret': unifiedEnv.GOLDSKY_WEBHOOK_SECRET!,
            },
            body: JSON.stringify({ network: 'arc-testnet', events }),
          })
        );
        expect(response.status).toBe(200);
        return (await store.getWalletApprovalSession(fxIntentId))?.executionResult?.['status'];
      };
      const tx = { tx_hash: tradeTx, block_number: 101 };
      const pool = '0x' + '3'.repeat(40);
      const spent = {
        ...tx,
        log_index: 2,
        asset: 'USDC',
        amount_minor: '20000000',
        sender: arcAccount,
        recipient: pool,
      };
      const received = {
        ...tx,
        log_index: 3,
        asset: 'EURC',
        amount_minor: '18400000',
        sender: pool,
        recipient: arcAccount,
      };
      expect(await goldsky([spent, received])).toBe('approved');
      expect(await goldsky([{ ...tx, log_index: 4, _gs_op: 'd' }])).toBe('approved');
      expect(await goldsky([{ ...spent, _gs_op: 'd' }])).toBe('reversed');
      expect(await goldsky([{ ...spent, _gs_op: 'd' }])).toBe('reversed');
      expect(await goldsky([spent])).toBe('reversed');
      const newDebit = { ...spent, block_number: 102, log_index: 6 };
      const newCredit = { ...received, block_number: 102, log_index: 7 };
      expect(await goldsky([{ ...newDebit, log_index: 5, recipient: '0x' + '4'.repeat(40) }])).toBe(
        'reversed'
      );
      expect(await goldsky([{ ...received, _gs_op: 'd' }, newCredit])).toBe('reversed');
      expect(await goldsky([newDebit])).toBe('approved');
      expect(
        await goldsky([
          { ...spent, _gs_op: 'd' },
          { ...received, _gs_op: 'd' },
        ])
      ).toBe('approved');
      expect(await goldsky([{ ...newCredit, _gs_op: 'd' }])).toBe('reversed');
      expect(tradeCount).toBe(1);
      expect(outboundMessages).toHaveLength(8);
    } finally {
      store.close();
    }
  });

  test('serves approval, fx, ramp, mcp, and api endpoints on ONE unified Worker and supports APPROVAL_BASE_URL HTTP transport', async () => {
    const store = createSqliteHarnessStore(':memory:');
    const unifiedEnv: ApiWorkerEnv = {
      ENVIRONMENT: 'test',
      STELLAR_LIVE_RPC: 'false',
      WHATSAPP_APP_SECRET: WA_APP_SECRET,
      WHATSAPP_VERIFY_TOKEN: WA_VERIFY_TOKEN,
      HARNESS_HMAC_SECRET: crypto.randomUUID(),
    };
    const unifiedApp = serviceClient({
      store,
      appBaseUrl: PUBLIC_URL,
      approvalPublicUrl: PUBLIC_URL,
      approvalRpId: RP_ID,
      liveRpc: false,
      modelConfig: { customModel: createE2eToolDrivingModel() },
      adapterConfig: {
        whatsappAppSecret: WA_APP_SECRET,
        whatsappVerifyToken: WA_VERIFY_TOKEN,
      },
    });
    const gatewayFetch = (request: Request) =>
      Promise.resolve(unifiedApp.fetch(request, unifiedEnv));

    try {
      const [healthRes, fxRes, rampRes, verifyRes] = await Promise.all([
        gatewayFetch(new Request(`${PUBLIC_URL}/health`)),
        gatewayFetch(new Request(`${PUBLIC_URL}/v1/fx/pairs`)),
        gatewayFetch(
          new Request(`${PUBLIC_URL}/v1/ramp/quote`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              sendAmountCents: 20_000,
              sendCurrency: 'USD',
              destinationCountry: 'EC',
            }),
          })
        ),
        gatewayFetch(
          new Request(
            `${PUBLIC_URL}/v1/channels/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=${WA_VERIFY_TOKEN}&hub.challenge=ok_challenge`
          )
        ),
      ]);
      expect(healthRes.status).toBe(200);
      expect(fxRes.status).toBe(200);
      expect(rampRes.status).toBe(503);
      expect(await rampRes.json()).toMatchObject({ code: 'PROVIDER_NOT_CONFIGURED' });
      expect(verifyRes.status).toBe(200);
      expect(await verifyRes.text()).toBe('ok_challenge');

      const forwardedUrls: string[] = [];
      const httpBackedApi = serviceClient({
        hmacSecret: unifiedEnv.HARNESS_HMAC_SECRET,
        store,
        liveRpc: false,
        adapterConfig: { whatsappAppSecret: WA_APP_SECRET },
        fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
          const req = input instanceof Request ? input : new Request(input, init);
          forwardedUrls.push(req.url);
          return unifiedApp.fetch(req, unifiedEnv);
        }) as unknown as typeof fetch,
      });

      const rawBody = JSON.stringify({
        entry: [
          {
            changes: [
              {
                value: {
                  contacts: [{ wa_id: '593990001122', profile: { name: 'Luis' } }],
                  messages: [
                    {
                      id: 'wamid.http.1',
                      from: '593990001122',
                      timestamp: String(Math.floor(Date.now() / 1000)),
                      type: 'text',
                      text: { body: 'Hola' },
                    },
                  ],
                },
              },
            ],
          },
        ],
      });
      const sig = await signWhatsAppPayload(rawBody, WA_APP_SECRET);
      const res = await httpBackedApi.fetch(
        new Request(`${PUBLIC_URL}/v1/channels/whatsapp/webhook`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-hub-signature-256': sig,
          },
          body: rawBody,
        }),
        {
          APPROVAL_BASE_URL: 'https://approval.internal.example',
          APPROVAL_PUBLIC_URL: 'https://pay.pasillo.example',
        }
      );
      expect(res.status).toBe(200);
      expect(forwardedUrls).toEqual(['https://approval.internal.example/v1/onboarding/sessions']);
      const body = (await res.json()) as {
        ok: boolean;
        rendered: WhatsAppInteractiveReplyPayload;
      };
      expect(body.ok).toBe(true);
      expect(body.rendered.interactive?.type).toBe('cta_url');
      if (body.rendered.interactive?.type === 'cta_url') {
        expect(body.rendered.interactive.action.parameters.url).toStartWith(
          'https://pay.pasillo.example/onboard/onb_'
        );
      }
    } finally {
      store.close();
    }
  });

  test('persists SQLite beneficiaries, remittances, MCP bearer tokens, PNG/SVG receipts, and proactive settlement notification end-to-end', async () => {
    const store = createSqliteHarnessStore(':memory:');
    const hmacSecret = 'e2e-sqlite-hmac-secret-0123456789';
    const authSecret = 'e2e-sqlite-mcp-auth-secret-0123456789';
    const metaRequests: Array<{ url: string; contentType: string | null }> = [];

    try {
      await store.seedDemoWorkspace();
      await store.upsertCustomerWallet({
        customerId: CUSTOMER_ID,
        workspaceId: DEMO_WORKSPACE_ID,
        whatsappUserId: CUSTOMER_WA_ID,
        displayName: 'Ana',
        stellarNetwork: 'stellar-testnet',
        stellarAddress: 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S',
        stellarDeployed: true,
        arcNetwork: 'arc-testnet',
        arcAddress: '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01',
        arcDeployed: true,
        passkeyCredentialId: 'cred_ana_sqlite',
        passkeyPublicKeySpki: 'spki_ana_sqlite',
        passkeyRpId: RP_ID,
        passkeyCounter: 1,
        holdings: [
          {
            currencyCode: 'USD',
            tokenSymbol: 'USDC',
            network: 'stellar-testnet',
            decimals: 7,
            rawAmount: '2500000000',
            displayAmount: '250.00',
            usdEquivalentCents: 25_000,
            synthetic: false,
          },
        ],
        locale: 'es-EC',
      });

      const app = serviceClient({
        store,
        hmacSecret,
        authSessionSecret: authSecret,
        appBaseUrl: PUBLIC_URL,
        adapterConfig: {
          whatsappAppSecret: WA_APP_SECRET,
          whatsappAccessToken: WA_ACCESS_TOKEN,
          whatsappPhoneNumberId: WA_PHONE_NUMBER_ID,
        },
        fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
          const req = input instanceof Request ? input : new Request(input, init);
          metaRequests.push({ url: req.url, contentType: req.headers.get('content-type') });
          if (req.url.endsWith('/media')) {
            return Response.json({ id: 'media_png_uploaded_1' }, { status: 200 });
          }
          if (req.url.endsWith('/messages')) {
            const payload = (await req.json()) as {
              type: string;
              image?: { id?: string; caption?: string };
            };
            expect(payload.type).toBe('image');
            expect(payload.image?.id).toBe('media_png_uploaded_1');
            expect(payload.image?.caption).toContain('PASILLO-SQL001');
            assertNoCryptoJargon(payload.image?.caption ?? '');
            return Response.json({ messages: [{ id: 'wamid.e2e.png.1' }] }, { status: 200 });
          }
          throw new Error(`Unexpected fetch URL in SQLite E2E: ${req.url}`);
        }) as unknown as typeof fetch,
      });

      const tokenPayload = JSON.stringify({
        sub: CUSTOMER_ID,
        workspaceId: DEMO_WORKSPACE_ID,
        scope: 'personal',
        readOnly: false,
        toolsets: ['whatsapp', 'wallet'],
      });
      const tokenSig = await signHmacPayload(tokenPayload, hmacSecret, undefined, {
        envelope: { method: 'POST', path: '/v1/mcp/token' },
      });
      const tokenRes = await app.request('/v1/mcp/token', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [HARNESS_SIGNATURE_HEADER]: tokenSig.header,
        },
        body: tokenPayload,
      });
      expect(tokenRes.status).toBe(200);
      const tokenBody = (await tokenRes.json()) as { ok: boolean; token: string };
      expect(tokenBody.ok).toBe(true);
      const verified = await verifyMcpBearerToken(`Bearer ${tokenBody.token}`, authSecret);
      expect(verified.ok).toBe(true);

      const savePayload = JSON.stringify({
        tool: 'wallet.save_beneficiary',
        args: {
          fullName: 'Maria Torres',
          alias: 'Mama',
          countryCode: 'EC',
          payoutMethod: 'cash_pickup',
          bankName: 'MoneyGram Access',
          accountNumber: '2001122334',
          documentId: '1710034065',
          city: 'Quito',
        },
        readOnly: false,
      });
      const saveSig = await signHmacPayload(savePayload, hmacSecret, undefined, {
        envelope: {
          method: 'POST',
          path: '/internal/codemode/execute',
          workspaceId: DEMO_WORKSPACE_ID,
          actorId: CUSTOMER_ID,
          scope: 'personal',
        },
      });
      const saveRes = await app.request('/internal/codemode/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [HARNESS_SIGNATURE_HEADER]: saveSig.header,
          'x-workspace-id': DEMO_WORKSPACE_ID,
          'x-actor-id': CUSTOMER_ID,
          'x-harness-scope': 'personal',
        },
        body: savePayload,
      });
      expect(saveRes.status).toBe(200);
      const savedBenId = ((await saveRes.json()) as { data: { beneficiary: { id: string } } }).data
        .beneficiary.id;

      await enableReceipts(store, CUSTOMER_ID);
      const settlement = await store.saveRemittanceSettlement({
        settlementId: 'stl_sqlite_1',
        workspaceId: DEMO_WORKSPACE_ID,
        customerId: CUSTOMER_ID,
        quoteId: 'q_sqlite_1',
        beneficiaryId: savedBenId,
        corridor: 'US-EC',
        deliveryRail: 'cash_pickup',
        sendCurrency: 'USD',
        receiveCurrency: 'USD',
        sendAmountCents: 10_000,
        feeCents: 40,
        receiveAmountCents: 9_960,
        fxRate: '1.000000',
        sourceChain: 'XLM',
        walletTxHash: 'b'.repeat(64),
        idempotencyKey: 'idem_sqlite_1',
        status: 'paid',
        referenceCode: 'PASILLO-SQL001',
        providerName: 'MoneyGram Access',
      });

      const pngRes = await app.request(
        (await receiptLinks(settlement, authSecret, new Date())).receiptPngUrl
      );
      expect(pngRes.status).toBe(200);
      const pngMagic = Array.from(new Uint8Array(await pngRes.arrayBuffer()).slice(0, 4));
      expect(pngMagic).toEqual([0x89, 0x50, 0x4e, 0x47]);

      const notifBody = JSON.stringify({ settlementId: settlement.settlementId });
      const notifSig = await signHmacPayload(notifBody, hmacSecret, undefined, {
        envelope: { method: 'POST', path: '/v1/internal/notifications/settlement' },
      });
      const notifRes = await app.request('/v1/internal/notifications/settlement', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [HARNESS_SIGNATURE_HEADER]: notifSig.header,
        },
        body: notifBody,
      });
      expect(notifRes.status).toBe(200);
      const notifJson = (await notifRes.json()) as {
        ok: boolean;
        accepted: boolean;
        method: string;
        messageId: string;
      };
      expect(notifJson.ok).toBe(true);
      expect(notifJson.accepted).toBe(true);
      expect(notifJson.method).toBe('image');
      expect(notifJson.messageId).toBe('wamid.e2e.png.1');
      expect(metaRequests).toHaveLength(2);
    } finally {
      store.close();
    }
  });
});
