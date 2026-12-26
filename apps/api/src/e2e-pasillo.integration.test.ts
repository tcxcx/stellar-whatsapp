import { describe, expect, test } from 'bun:test';
import { nativeToScVal } from '@stellar/stellar-sdk';
import { DEMO_WORKSPACE_ID } from '@stellar-whatsapp/db';
import { createSqliteHarnessStore } from '@stellar-whatsapp/db/sqlite';
import {
  HARNESS_SIGNATURE_HEADER,
  signHmacPayload,
  verifyMcpBearerToken,
} from '@stellar-whatsapp/harness';
import type { LanguageModelV4, LanguageModelV4CallOptions } from '@stellar-whatsapp/intelligence';
import { bytesToBase64Url, type ForeignCurrencyHolding } from '@stellar-whatsapp/wallet-core';
import { createStellarWalletAdapter } from '@stellar-whatsapp/wallet-stellar';
import {
  assertFiatCustomerCopy,
  signWhatsAppPayload,
  type WhatsAppInteractiveReplyPayload,
} from '@stellar-whatsapp/whatsapp';
import { createUnifiedPasilloGateway, resolveGatewayTarget } from '../../../scripts/dev-pasillo';
import { createApiApp } from './app';

const PUBLIC_URL = 'https://pasillo.example.test';
const RP_ID = 'pasillo.example.test';
const WA_APP_SECRET = 'e2e-pasillo-wa-app-secret-0123456789';
const WA_VERIFY_TOKEN = 'e2e-pasillo-verify-token';
const WA_ACCESS_TOKEN = 'e2e-pasillo-meta-access-token';
const WA_PHONE_NUMBER_ID = '998877665544';
const CUSTOMER_WA_ID = '593991234567';
const CUSTOMER_ID = `wa_${CUSTOMER_WA_ID}`;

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
        const portfolio = record['portfolio'] as
          | {
              totalDisplayUsdCents?: number;
              balances?: Array<{ currency: string; formattedAmount: string }>;
            }
          | undefined;
        if (portfolio?.balances) {
          const lines = portfolio.balances.map((b) => `${b.currency}: ${b.formattedAmount}`);
          const total = ((portfolio.totalDisplayUsdCents ?? 0) / 100).toFixed(2);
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
              input: JSON.stringify({ tool: 'whatsapp.get_balance', args: {} }),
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
                  kind: 'remittance_send_usd',
                  counterparty: 'Mamá · Deuna',
                  recipientDisplayName: 'Mamá',
                  bankDisplayName: 'Deuna',
                  destinationCity: 'Ecuador',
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
      if (req.url.startsWith('https://iris.test/v2/messages/27')) {
        return Response.json({
          messages: [
            {
              status: 'complete',
              eventNonce: '77',
              message: `0x${'11'.repeat(32)}`,
              attestation: `0x${'22'.repeat(32)}`,
            },
          ],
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
        });
      }
      if (req.url === 'https://dex.arc.test/swap') {
        return Response.json({
          tradeId: 'dex_t_e2e_1',
          status: 'settled',
          amountOut: '18.40',
          txHash: `0x${'ef'.repeat(32)}`,
        });
      }
      if (req.url.includes('soroban') || req.url.includes('rpc.testnet.arc')) {
        const rpcBody = (await req.json()) as { method?: string };
        if (rpcBody.method === 'eth_getCode') {
          return Response.json({ jsonrpc: '2.0', id: 1, result: '0x' });
        }
        if (rpcBody.method === 'eth_chainId') {
          return Response.json({ jsonrpc: '2.0', id: 1, result: '0x4cef52' });
        }
        if (rpcBody.method === 'getLatestLedger') {
          return Response.json({ jsonrpc: '2.0', id: 1, result: { sequence: 6_500_000 } });
        }
        if (rpcBody.method === 'simulateTransaction') {
          const usdcXdr = nativeToScVal(5_000_000_000n, { type: 'i128' }).toXdr('base64');
          return Response.json({
            jsonrpc: '2.0',
            id: 1,
            result: {
              latestLedger: 6_500_000,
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
            ledger: 6_500_000 + relayerSeq,
          };
        },
        async submitHostFunction() {
          relayerSeq += 1;
          return {
            txHash: `${String(relayerSeq).padStart(64, 'b')}`,
            ledger: 6_500_000 + relayerSeq,
          };
        },
      },
    });

    const gateway = createUnifiedPasilloGateway({
      store,
      publicUrl: PUBLIC_URL,
      rpId: RP_ID,
      stellarAdapter: e2eStellarAdapter,
      modelConfig: { customModel: createE2eToolDrivingModel() },
      env: {
        ENVIRONMENT: 'test',
        ARC_DEX_API_URL: 'https://dex.arc.test',
        IRIS_API_BASE_URL: 'https://iris.test',
        STABLEFX_HMAC_SECRET: 'e2e-stablefx-hmac-secret-32-bytes!',
        WHATSAPP_APP_SECRET: WA_APP_SECRET,
        WHATSAPP_VERIFY_TOKEN: WA_VERIFY_TOKEN,
        WHATSAPP_ACCESS_TOKEN: WA_ACCESS_TOKEN,
        WHATSAPP_PHONE_NUMBER_ID: WA_PHONE_NUMBER_ID,
      },
      fetchImpl: mockMetaFetch,
    });

    try {
      const keyPair = await crypto.subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' },
        true,
        ['sign', 'verify']
      );
      const spkiBase64Url = bytesToBase64Url(
        new Uint8Array(await crypto.subtle.exportKey('spki', keyPair.publicKey))
      );
      const credentialId = 'cred_ana_e2e_p256';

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
          body: JSON.stringify({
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
      expect(completeOnboardJson.wallet.arcAddress).toMatch(/^0x[0-9a-fA-F]{40}$/);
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

      const replayOnboardRes = await gateway.fetch(
        new Request(`${PUBLIC_URL}/v1/onboarding/${onboardingSessionId}/complete`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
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

      const fxAuthorizeRes = await gateway.fetch(
        new Request(`${PUBLIC_URL}/v1/approvals/${fxIntentId}/authorize`, {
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
        })
      );
      expect(fxAuthorizeRes.status).toBe(200);
      const fxAuthorizeJson = (await fxAuthorizeRes.json()) as {
        ok: boolean;
        status: string;
        stepSubmissions: Array<{ kind: string; status: string }>;
        fxConversion: { status: string; syntheticAssetIssued: boolean; toAsset: string };
        whatsappReceipt?: { ok: boolean };
      };
      expect(fxAuthorizeJson.ok).toBe(true);
      expect(fxAuthorizeJson.status).toBe('approved');
      expect(fxAuthorizeJson.stepSubmissions).toHaveLength(2);
      expect(fxAuthorizeJson.fxConversion.status).toBe('completed');
      expect(fxAuthorizeJson.fxConversion.syntheticAssetIssued).toBe(false);
      expect(fxAuthorizeJson.fxConversion.toAsset).toBe('EURC');
      expect(fxAuthorizeJson.whatsappReceipt?.ok).toBe(true);

      const walletAfterFx = await store.getCustomerWallet(CUSTOMER_ID);
      expect(walletAfterFx?.passkeyCounter).toBe(2);
      expect(walletAfterFx?.holdings).toHaveLength(1);
      const eurHolding = walletAfterFx?.holdings[0] as unknown as ForeignCurrencyHolding;
      expect(eurHolding.currencyCode).toBe('EUR');
      expect(eurHolding.tokenSymbol).toBe('EURC');
      expect(eurHolding.synthetic).toBe(false);
      expect(BigInt(eurHolding.rawAmount)).toBeGreaterThan(0n);

      const approvedAfterFx = await store.listPendingApprovals(DEMO_WORKSPACE_ID, 'approved');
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
      expect(postFxBalanceOutbound.text?.body).toContain('USD: $500.00');
      expect(postFxBalanceOutbound.text?.body).toContain('EUR: €');
      assertNoCryptoJargon(postFxBalanceOutbound.text?.body ?? '');

      const sendWebhookRes = await sendSignedWhatsAppWebhook({
        gatewayFetch: gateway.fetch,
        messageId: 'wamid.in.5',
        from: CUSTOMER_WA_ID,
        displayName: 'Ana',
        text: 'Envía $50 a mamá en Deuna',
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
      expect(sendCardOutbound.interactive.body.text).toContain('$50.00 USD');
      expect(sendCardOutbound.interactive.body.text).toContain('Deuna');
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
      expect(txHtml).toContain('Deuna');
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

      const approvedAfterTx = await store.listPendingApprovals(DEMO_WORKSPACE_ID, 'approved');
      expect(
        approvedAfterTx.some(
          (record) =>
            record.actionType === 'whatsapp.execute_transfer' && record.amountCents === 5_000
        )
      ).toBe(true);

      const auditEvents = await store.listAuditEvents(DEMO_WORKSPACE_ID, 30);
      expect(auditEvents.some((event) => event.action === 'onboarding.completed')).toBe(true);
      expect(auditEvents.some((event) => event.action === 'approval.cctp_convert.approved')).toBe(
        true
      );
      expect(auditEvents.some((event) => event.action === 'approval.transfer.approved')).toBe(true);

      expect(outboundMessages).toHaveLength(8);
      const txReceiptOutbound = outboundMessages[7]!;
      expect(txReceiptOutbound.to).toBe(CUSTOMER_WA_ID);
      expect(txReceiptOutbound.type).toBe('text');
      expect(txReceiptOutbound.text?.body).toContain('$49.20 USD');
      expect(txReceiptOutbound.text?.body).toContain('Mamá');
      expect(txReceiptOutbound.text?.body).toContain('Deuna');
      expect(txReceiptOutbound.text?.body).toContain('confirmado');
      assertNoCryptoJargon(txReceiptOutbound.text?.body ?? '');
    } finally {
      store.close();
    }
  });

  test('routes approval, fx, ramp, and api endpoints cleanly and supports APPROVAL_BASE_URL HTTP transport', async () => {
    expect(resolveGatewayTarget('/onboard/onb_1')).toBe('approval');
    expect(resolveGatewayTarget('/approve/wint_1')).toBe('approval');
    expect(resolveGatewayTarget('/v1/onboarding/sessions')).toBe('approval');
    expect(resolveGatewayTarget('/v1/accounts/register')).toBe('approval');
    expect(resolveGatewayTarget('/v1/approvals/intents')).toBe('approval');
    expect(resolveGatewayTarget('/v1/approvals/wint_1/prepare')).toBe('approval');
    expect(resolveGatewayTarget('/v1/approvals/wint_1/authorize')).toBe('approval');
    expect(resolveGatewayTarget('/v1/recovery/initiate')).toBe('approval');
    expect(resolveGatewayTarget('/v1/fx/pairs')).toBe('fx');
    expect(resolveGatewayTarget('/v1/ramp/quote')).toBe('ramp');
    expect(resolveGatewayTarget('/v1/ramp/anchors')).toBe('ramp');
    expect(resolveGatewayTarget('/v1/kyc/didit/session')).toBe('ramp');
    expect(resolveGatewayTarget('/v1/settle/stl_1')).toBe('ramp');
    expect(resolveGatewayTarget('/health')).toBe('api');
    expect(resolveGatewayTarget('/v1/approvals')).toBe('api');
    expect(resolveGatewayTarget('/v1/approvals/apr_1/decide')).toBe('api');
    expect(resolveGatewayTarget('/v1/channels/whatsapp/webhook')).toBe('api');

    const store = createSqliteHarnessStore(':memory:');
    const gateway = createUnifiedPasilloGateway({
      store,
      publicUrl: PUBLIC_URL,
      rpId: RP_ID,
      modelConfig: { customModel: createE2eToolDrivingModel() },
      env: {
        ENVIRONMENT: 'test',
        WHATSAPP_APP_SECRET: WA_APP_SECRET,
        WHATSAPP_VERIFY_TOKEN: WA_VERIFY_TOKEN,
      },
    });

    try {
      const [healthRes, fxRes, rampRes, verifyRes] = await Promise.all([
        gateway.fetch(new Request(`${PUBLIC_URL}/health`)),
        gateway.fetch(new Request(`${PUBLIC_URL}/v1/fx/pairs`)),
        gateway.fetch(
          new Request(`${PUBLIC_URL}/v1/ramp/quote`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sendAmountCents: 20_000, sendCurrency: 'USD' }),
          })
        ),
        gateway.fetch(
          new Request(
            `${PUBLIC_URL}/v1/channels/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=${WA_VERIFY_TOKEN}&hub.challenge=ok_challenge`
          )
        ),
      ]);
      expect(healthRes.status).toBe(200);
      expect(fxRes.status).toBe(200);
      expect(rampRes.status).toBe(200);
      expect(verifyRes.status).toBe(200);
      expect(await verifyRes.text()).toBe('ok_challenge');

      const forwardedUrls: string[] = [];
      const httpBackedApi = createApiApp({
        store,
        adapterConfig: { whatsappAppSecret: WA_APP_SECRET },
        fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
          const req = input instanceof Request ? input : new Request(input, init);
          forwardedUrls.push(req.url);
          return gateway.approvalApp.fetch(req);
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

      const app = createApiApp({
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
      const tokenSig = await signHmacPayload(tokenPayload, hmacSecret);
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
      const saveSig = await signHmacPayload(savePayload, hmacSecret);
      const saveRes = await app.request('/internal/codemode/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [HARNESS_SIGNATURE_HEADER]: saveSig.header,
          'x-workspace-id': DEMO_WORKSPACE_ID,
          'x-actor-id': CUSTOMER_ID,
        },
        body: savePayload,
      });
      expect(saveRes.status).toBe(200);
      const savedBenId = ((await saveRes.json()) as { data: { beneficiary: { id: string } } }).data
        .beneficiary.id;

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

      const pngRes = await app.request('/v1/receipts/PASILLO-SQL001.png');
      expect(pngRes.status).toBe(200);
      const pngMagic = Array.from(new Uint8Array(await pngRes.arrayBuffer()).slice(0, 4));
      expect(pngMagic).toEqual([0x89, 0x50, 0x4e, 0x47]);

      const notifBody = JSON.stringify({ settlementId: settlement.settlementId });
      const notifSig = await signHmacPayload(notifBody, hmacSecret);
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
        delivered: boolean;
        method: string;
        messageId: string;
      };
      expect(notifJson.ok).toBe(true);
      expect(notifJson.delivered).toBe(true);
      expect(notifJson.method).toBe('image');
      expect(notifJson.messageId).toBe('wamid.e2e.png.1');
      expect(metaRequests).toHaveLength(2);
    } finally {
      store.close();
    }
  });
});
