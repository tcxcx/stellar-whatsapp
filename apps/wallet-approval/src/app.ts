import {
  bytesToBase64Url,
  type CanonicalTransferIntent,
  type PasskeyAssertionProof,
  type PasskeyPublicCredential,
  type PreparedTransaction,
  type SubmittedTransactionResult,
  type TransactionSimulationResult,
  verifyIntentIntegrity,
  type WalletAdapter,
} from '@stellar-whatsapp/wallet-core';
import { createEvmWalletAdapter } from '@stellar-whatsapp/wallet-evm';
import { evaluateWalletPolicy, type WalletPolicyConfig } from '@stellar-whatsapp/wallet-policy';
import { createStellarWalletAdapter } from '@stellar-whatsapp/wallet-stellar';
import { Hono } from 'hono';
import { z } from 'zod';

export interface WalletApprovalEnv {
  readonly ENVIRONMENT?: string;
  readonly APPROVAL_ORIGIN?: string;
  readonly APPROVAL_RP_ID?: string;
}

interface StoredApprovalSession {
  readonly intentId: string;
  readonly customerId: string;
  readonly tokenHash: string;
  readonly prepared: PreparedTransaction;
  readonly simulation: TransactionSimulationResult;
  readonly recipientDisplayName: string;
  readonly bankDisplayName: string;
  readonly destinationCity: string;
  readonly expiresAt: string;
  consumedAt: string | null;
  submission?: SubmittedTransactionResult;
}

const RegisterAccountSchema = z.object({
  customerId: z.string().min(1).max(120),
  family: z.enum(['stellar', 'evm']).default('stellar'),
  network: z
    .enum([
      'stellar-testnet',
      'stellar-mainnet',
      'arc-testnet',
      'arc-mainnet',
      'avalanche-fuji',
      'avalanche-mainnet',
    ])
    .default('stellar-testnet'),
  passkey: z.object({
    credentialId: z.string().min(1).max(256),
    publicKeySpkiBase64Url: z.string().min(16).max(512),
    rpId: z.string().min(1).max(255),
    counter: z.number().int().min(0).default(0),
    createdAt: z.string().optional(),
  }),
  recoveryGuardianIds: z.array(z.string().min(1)).max(5).default([]),
});

const StageApprovalSessionSchema = z.object({
  customerId: z.string().min(1).max(120),
  recipientDisplayName: z.string().min(1).max(120),
  bankDisplayName: z.string().min(1).max(120),
  destinationCity: z.string().min(1).max(120).default('Quito, Ecuador'),
  ttlSeconds: z.number().int().min(60).max(300).default(300),
  prepared: z.object({
    intent: z.custom<CanonicalTransferIntent>(),
    intentHash: z.string().regex(/^[0-9a-f]{64}$/),
    unsignedPayload: z.string().min(2),
    payloadEncoding: z.enum(['soroban-auth-xdr', 'erc4337-userop-json', 'cctp-v2-burn-json']),
    sponsorMode: z.enum(['oz-channels', 'arc-usdc-paymaster', 'treasury-bridge']),
  }),
  simulation: z.object({
    ok: z.boolean(),
    intentHash: z.string().regex(/^[0-9a-f]{64}$/),
    estimatedFeeStroopsOrWei: z.string(),
    sponsorAbsorbsGas: z.boolean(),
    expectedBalanceDeltaMinor: z.string(),
    warnings: z.array(z.string()),
    error: z.string().optional(),
    simulatedAt: z.string(),
  }),
});

const AuthorizeIntentSchema = z.object({
  token: z.string().min(16).max(256),
  customerId: z.string().min(1).max(120),
  decision: z.enum(['approved', 'rejected']),
  passkeyProof: z
    .object({
      credentialId: z.string().min(1),
      clientDataJSONBase64Url: z.string().min(1),
      authenticatorDataBase64Url: z.string().min(1),
      signatureBase64Url: z.string().min(1),
    })
    .optional(),
});

const RecoverySchema = z.object({
  customerId: z.string().min(1).max(120),
  family: z.enum(['stellar', 'evm']).default('stellar'),
  accountAddress: z.string().min(16).max(128),
  network: z
    .enum([
      'stellar-testnet',
      'stellar-mainnet',
      'arc-testnet',
      'arc-mainnet',
      'avalanche-fuji',
      'avalanche-mainnet',
    ])
    .default('stellar-testnet'),
  newPasskey: z.object({
    credentialId: z.string().min(1),
    publicKeySpkiBase64Url: z.string().min(16),
    rpId: z.string().min(1),
    counter: z.number().int().min(0).default(0),
    createdAt: z.string().optional(),
  }),
  guardianApprovals: z.array(z.string().min(1)).min(1),
  timelockSeconds: z.number().int().min(86_400).default(86_400),
  reason: z.enum(['lost_device', 'phone_reassignment', 'compromised_passkey']),
});

async function sha256Hex(raw: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function randomTokenHex(byteLen = 24): string {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatCents(cents: number, currency: string): string {
  const symbol = currency === 'EUR' ? '€' : '$';
  return `${symbol}${(cents / 100).toFixed(2)} ${currency}`;
}

const CRYPTO_JARGON_RE =
  /\b(usdc|eurc|xlm|soroban|evm|gas|wei|gwei|cctp|passkey_hash|0x[a-f0-9]{16,}|G[A-Z2-7]{55}|C[A-Z2-7]{55})\b/i;

export function assertFiatCustomerCopy(text: string): void {
  if (CRYPTO_JARGON_RE.test(text)) {
    throw new Error(
      `Customer-facing approval copy leaked blockchain jargon or raw address: "${text.slice(0, 120)}"`
    );
  }
}

function extractVisibleHtmlText(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function safeJsonForInlineScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function extractSorobanAuthDigestChallenge(unsignedPayload: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(unsignedPayload);
    if (typeof parsed !== 'object' || parsed === null) return undefined;
    const scheme = 'scheme' in parsed ? parsed.scheme : undefined;
    const authDigestHex = 'authDigestHex' in parsed ? parsed.authDigestHex : undefined;
    if (scheme !== 'preimage-v1' || typeof authDigestHex !== 'string') return undefined;
    if (!/^[0-9a-fA-F]{64}$/.test(authDigestHex)) return undefined;
    const digestBytes = new Uint8Array(32);
    for (let i = 0; i < 32; i += 1) {
      digestBytes[i] = Number.parseInt(authDigestHex.slice(i * 2, i * 2 + 2), 16);
    }
    return bytesToBase64Url(digestBytes);
  } catch {
    return undefined;
  }
}

function renderApprovalPageHtml(session: StoredApprovalSession): string {
  const receiveCents = Math.max(
    0,
    session.prepared.intent.displayAmountCents - session.prepared.intent.displayFeeCents
  );
  const currency = session.prepared.intent.displayCurrency;
  const sendFormatted = formatCents(session.prepared.intent.displayAmountCents, currency);
  const feeFormatted = formatCents(session.prepared.intent.displayFeeCents, currency);
  const receiveFormatted = formatCents(receiveCents, 'USD');
  const destinationLabel = `${session.bankDisplayName} · ${session.destinationCity}`;
  const intentIdJson = safeJsonForInlineScript(session.intentId);

  const html = `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Pasillo · Confirmar envío</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; background:#F5F5F2; color:#171717; margin:0; padding:24px; display:flex; justify-content:center; }
    .card { width:100%; max-width:420px; background:#fff; border:1px solid #E5E5E0; border-radius:16px; padding:24px; }
    .badge { display:inline-block; font-size:12px; font-weight:600; color:#0B5D3B; background:#E7F6EE; padding:4px 10px; border-radius:999px; }
    h1 { font-size:20px; margin:12px 0 8px; }
    h2 { font-size:18px; margin:0 0 8px; }
    .row { display:flex; justify-content:space-between; gap:12px; padding:10px 0; border-bottom:1px solid #F0EFEA; font-size:15px; }
    .row strong { font-weight:600; text-align:right; }
    .actions { margin-top:20px; display:flex; flex-direction:column; gap:10px; }
    .cta { width:100%; padding:14px; border:0; border-radius:12px; background:#0B5D3B; color:#fff; font-size:16px; font-weight:600; cursor:pointer; }
    .cta:disabled, .secondary:disabled { opacity:0.55; cursor:not-allowed; }
    .secondary { width:100%; padding:12px; border:1px solid #D4D4CE; border-radius:12px; background:#fff; color:#333; font-size:15px; font-weight:600; cursor:pointer; }
    .sub { font-size:12px; color:#666; margin-top:12px; line-height:1.45; }
    .error { color:#9B1C1C; background:#FEF2F2; border:1px solid #FECACA; border-radius:10px; padding:10px 12px; font-size:13px; margin-top:12px; }
    .receipt { margin-top:16px; background:#E7F6EE; border:1px solid #B7E4CC; border-radius:12px; padding:14px; color:#0B5D3B; }
    .cancelled { margin-top:16px; background:#F5F5F2; border:1px solid #D4D4CE; border-radius:12px; padding:14px; color:#333; }
  </style>
</head>
<body>
  <main class="card">
    <span class="badge">Simulación verificada · Passkey</span>
    <h1>Confirmar envío a ${escapeHtml(session.recipientDisplayName)}</h1>
    <div class="row"><span>Envías</span><strong>${escapeHtml(sendFormatted)}</strong></div>
    <div class="row"><span>Comisión estimada</span><strong>${escapeHtml(feeFormatted)}</strong></div>
    <div class="row"><span>${escapeHtml(session.recipientDisplayName)} recibe</span><strong>${escapeHtml(receiveFormatted)}</strong></div>
    <div class="row"><span>Banco destino</span><strong>${escapeHtml(destinationLabel)}</strong></div>
    <div class="actions">
      <button id="approve-btn" class="cta" type="button">Confirmar con huella o Face ID</button>
      <button id="cancel-btn" class="secondary" type="button">Cancelar envío</button>
    </div>
    <p id="error-box" class="error" hidden role="alert"></p>
    <section id="receipt-box" class="receipt" hidden aria-live="polite">
      <h2>Liquidación confirmada</h2>
      <p id="receipt-summary">Tu envío de ${escapeHtml(receiveFormatted)} para ${escapeHtml(session.recipientDisplayName)} en ${escapeHtml(destinationLabel)} fue confirmado. Estamos acreditando el depósito bancario.</p>
    </section>
    <section id="cancelled-box" class="cancelled" hidden aria-live="polite">
      <h2>Envío cancelado</h2>
      <p>No se realizó ningún cargo. Puedes cerrar esta ventana y volver a WhatsApp.</p>
    </section>
    <p class="sub">Tu número de WhatsApp nunca autoriza envíos por sí solo. Esta confirmación es de un solo uso.</p>
  </main>
  <script>
    (function () {
      const intentId = ${intentIdJson};
      const approveBtn = document.getElementById('approve-btn');
      const cancelBtn = document.getElementById('cancel-btn');
      const errorBox = document.getElementById('error-box');
      const receiptBox = document.getElementById('receipt-box');
      const receiptSummary = document.getElementById('receipt-summary');
      const cancelledBox = document.getElementById('cancelled-box');

      function base64UrlToUint8Array(value) {
        const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
        const padLen = (4 - (normalized.length % 4)) % 4;
        const binary = atob(normalized + '='.repeat(padLen));
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) {
          bytes[i] = binary.charCodeAt(i);
        }
        return bytes;
      }

      function uint8ArrayToBase64Url(bytes) {
        let binary = '';
        for (let i = 0; i < bytes.length; i += 1) {
          binary += String.fromCharCode(bytes[i]);
        }
        return btoa(binary).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/g, '');
      }

      function formatFiatAmount(cents, currency) {
        const symbol = currency === 'EUR' ? '€' : '$';
        return symbol + (cents / 100).toFixed(2) + ' ' + currency;
      }

      function setBusy(busy) {
        approveBtn.disabled = busy;
        cancelBtn.disabled = busy;
      }

      function showError(message) {
        errorBox.textContent = message;
        errorBox.hidden = false;
      }

      function clearError() {
        errorBox.textContent = '';
        errorBox.hidden = true;
      }

      function getToken() {
        return new URLSearchParams(window.location.search).get('token') || '';
      }

      async function loadPrepared(token) {
        const res = await fetch(
          '/v1/approvals/' + encodeURIComponent(intentId) + '/prepare?token=' + encodeURIComponent(token),
          { method: 'GET', headers: { accept: 'application/json' } }
        );
        const data = await res.json().catch(function () { return null; });
        if (!res.ok || !data || !data.ok) {
          throw new Error('Este enlace ya fue usado, expiró o no es válido.');
        }
        return data;
      }

      approveBtn.addEventListener('click', async function () {
        clearError();
        if (!window.PublicKeyCredential || !navigator.credentials) {
          showError('Tu dispositivo o navegador no soporta huella o Face ID.');
          return;
        }
        const token = getToken();
        if (!token) {
          showError('Falta el código de seguridad del enlace.');
          return;
        }
        setBusy(true);
        try {
          const prepared = await loadPrepared(token);
          const challenge = base64UrlToUint8Array(prepared.webAuthnChallenge);
          let allowCredentials = Array.isArray(prepared.allowCredentials)
            ? prepared.allowCredentials.map(function (cred) {
                return { id: base64UrlToUint8Array(cred.id), type: 'public-key' };
              })
            : [];

          if (!prepared.hasRegisteredPasskey || allowCredentials.length === 0) {
            const created = await navigator.credentials.create({
              publicKey: {
                challenge: challenge,
                rp: { id: prepared.rpId, name: 'Pasillo' },
                user: {
                  id: new TextEncoder().encode(prepared.customerId),
                  name: prepared.customerId,
                  displayName: 'Cliente Pasillo',
                },
                pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
                authenticatorSelection: {
                  residentKey: 'required',
                  requireResidentKey: true,
                  userVerification: 'required',
                },
                timeout: 60000,
              },
            });
            if (!created || !created.response || typeof created.response.getPublicKey !== 'function') {
              throw new Error('No pudimos activar tu acceso biométrico.');
            }
            const spkiBuffer = created.response.getPublicKey();
            if (!spkiBuffer) {
              throw new Error('Tu navegador no devolvió la llave de acceso.');
            }
            const newCredentialId = uint8ArrayToBase64Url(new Uint8Array(created.rawId));
            const regRes = await fetch('/v1/accounts/register', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                customerId: prepared.customerId,
                family: prepared.family,
                network: prepared.network,
                passkey: {
                  credentialId: newCredentialId,
                  publicKeySpkiBase64Url: uint8ArrayToBase64Url(new Uint8Array(spkiBuffer)),
                  rpId: prepared.rpId,
                  counter: 0,
                },
              }),
            });
            if (!regRes.ok) {
              throw new Error('No pudimos registrar tu huella o Face ID.');
            }
            allowCredentials = [{ id: new Uint8Array(created.rawId), type: 'public-key' }];
          }

          const assertion = await navigator.credentials.get({
            publicKey: {
              challenge: challenge,
              rpId: prepared.rpId,
              userVerification: 'required',
              allowCredentials: allowCredentials,
              timeout: 60000,
            },
          });
          if (!assertion || !assertion.response) {
            throw new Error('No se completó la verificación biométrica.');
          }

          const passkeyProof = {
            credentialId: uint8ArrayToBase64Url(new Uint8Array(assertion.rawId)),
            clientDataJSONBase64Url: uint8ArrayToBase64Url(new Uint8Array(assertion.response.clientDataJSON)),
            authenticatorDataBase64Url: uint8ArrayToBase64Url(new Uint8Array(assertion.response.authenticatorData)),
            signatureBase64Url: uint8ArrayToBase64Url(new Uint8Array(assertion.response.signature)),
          };

          const authRes = await fetch(
            '/v1/approvals/' + encodeURIComponent(intentId) + '/authorize',
            {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                token: token,
                customerId: prepared.customerId,
                decision: 'approved',
                passkeyProof: passkeyProof,
              }),
            }
          );
          const authData = await authRes.json().catch(function () { return null; });
          if (!authRes.ok || !authData || !authData.ok) {
            throw new Error('No pudimos confirmar el envío. Intenta de nuevo.');
          }

          const view = prepared.customerView;
          const netFormatted = formatFiatAmount(view.receiveAmountCents, 'USD');
          receiptSummary.textContent =
            'Tu envío de ' +
            netFormatted +
            ' para ' +
            view.recipientName +
            ' en ' +
            view.bankName +
            ' · ' +
            view.destinationCity +
            ' fue confirmado. Estamos acreditando el depósito bancario.';
          receiptBox.hidden = false;
          setBusy(true);
        } catch (err) {
          showError(err instanceof Error ? err.message : 'No pudimos completar la confirmación.');
          setBusy(false);
        }
      });

      cancelBtn.addEventListener('click', async function () {
        clearError();
        const token = getToken();
        if (!token) {
          showError('Falta el código de seguridad del enlace.');
          return;
        }
        setBusy(true);
        try {
          const prepared = await loadPrepared(token);
          const rejectRes = await fetch(
            '/v1/approvals/' + encodeURIComponent(intentId) + '/authorize',
            {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                token: token,
                customerId: prepared.customerId,
                decision: 'rejected',
              }),
            }
          );
          const rejectData = await rejectRes.json().catch(function () { return null; });
          if (!rejectRes.ok || !rejectData || !rejectData.ok) {
            throw new Error('No pudimos cancelar el envío.');
          }
          cancelledBox.hidden = false;
          setBusy(true);
        } catch (err) {
          showError(err instanceof Error ? err.message : 'No pudimos cancelar el envío.');
          setBusy(false);
        }
      });
    })();
  </script>
</body>
</html>`;

  assertFiatCustomerCopy(extractVisibleHtmlText(html));
  return html;
}

export interface CreateWalletApprovalAppOptions {
  readonly stellarAdapter?: WalletAdapter;
  readonly evmAdapter?: WalletAdapter;
  readonly origin?: string;
  readonly rpId?: string;
  readonly policy?: WalletPolicyConfig;
  readonly now?: () => Date;
}

const DEFAULT_POLICY: WalletPolicyConfig = {
  maxSingleTransferCents: 250_000,
  maxDailyVolumeCents: 1_000_000,
  dailySpentCents: 0,
  requirePasskeyAboveCents: 5_000,
  allowedNetworks: ['stellar-testnet', 'arc-testnet', 'avalanche-fuji'],
};

export function createWalletApprovalApp(options: CreateWalletApprovalAppOptions = {}) {
  const app = new Hono<{ Bindings: WalletApprovalEnv }>();
  const stellarAdapter =
    options.stellarAdapter ?? createStellarWalletAdapter({ mode: 'deterministic' });
  const evmAdapter = options.evmAdapter ?? createEvmWalletAdapter({ mode: 'deterministic' });
  const policy = options.policy ?? DEFAULT_POLICY;
  const nowFn = options.now ?? (() => new Date());

  const sessions = new Map<string, StoredApprovalSession>();
  const registeredCredentialsByCustomer = new Map<string, Set<string>>();
  const consumedNonces = new Set<string>();

  function resolveOrigin(env?: WalletApprovalEnv): string {
    return (options.origin ?? env?.APPROVAL_ORIGIN ?? 'https://approve.pasillo.app').replace(
      /\/+$/,
      ''
    );
  }

  function resolveRpId(env?: WalletApprovalEnv): string {
    return options.rpId ?? env?.APPROVAL_RP_ID ?? 'approve.pasillo.app';
  }

  app.use('*', async (c, next) => {
    await next();
    c.header('x-frame-options', 'DENY');
    c.header(
      'content-security-policy',
      "default-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
    );
    c.header('referrer-policy', 'no-referrer');
    c.header('cache-control', 'no-store');
  });

  app.get('/health', (c) =>
    c.json({
      ok: true,
      service: 'stellar-whatsapp-approval',
      passkeyRequired: true,
      frameAncestors: 'none',
    })
  );

  app.post('/v1/accounts/register', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = RegisterAccountSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }
    const adapter = parsed.data.family === 'evm' ? evmAdapter : stellarAdapter;
    const passkey: PasskeyPublicCredential = {
      ...parsed.data.passkey,
      createdAt: parsed.data.passkey.createdAt ?? nowFn().toISOString(),
    };
    const account = await adapter.createAccount({
      customerId: parsed.data.customerId,
      network: parsed.data.network,
      passkey,
      recoveryGuardianIds: parsed.data.recoveryGuardianIds,
    });
    let customerCreds = registeredCredentialsByCustomer.get(parsed.data.customerId);
    if (!customerCreds) {
      customerCreds = new Set<string>();
      registeredCredentialsByCustomer.set(parsed.data.customerId, customerCreds);
    }
    customerCreds.add(passkey.credentialId);
    return c.json({ ok: true, account }, 201);
  });

  app.post('/v1/approvals/intents', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = StageApprovalSessionSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }

    try {
      assertFiatCustomerCopy(
        `${parsed.data.recipientDisplayName} ${parsed.data.bankDisplayName} ${parsed.data.destinationCity}`
      );
    } catch (err) {
      return c.json(
        { ok: false, error: err instanceof Error ? err.message : 'Invalid customer-facing copy.' },
        400
      );
    }

    const { prepared, simulation } = parsed.data;
    if (!simulation.ok || simulation.intentHash !== prepared.intentHash) {
      return c.json(
        { ok: false, error: 'Refusing to stage approval without a matching passing simulation.' },
        400
      );
    }

    const integrityOk = await verifyIntentIntegrity(prepared.intent, prepared.intentHash);
    if (!integrityOk) {
      return c.json({ ok: false, error: 'Intent hash does not match canonical payload.' }, 400);
    }

    const policyCheck = evaluateWalletPolicy({
      intent: prepared.intent,
      authMethod: 'passkey_webauthn',
      policy,
      seenNonces: consumedNonces,
      now: nowFn(),
    });
    if (!policyCheck.allowed) {
      return c.json({ ok: false, code: policyCheck.code, error: policyCheck.reason }, 403);
    }

    const token = randomTokenHex(24);
    const tokenHash = await sha256Hex(token);
    const expiresAt = new Date(nowFn().getTime() + parsed.data.ttlSeconds * 1000).toISOString();
    const session: StoredApprovalSession = {
      intentId: prepared.intent.intentId,
      customerId: parsed.data.customerId,
      tokenHash,
      prepared,
      simulation,
      recipientDisplayName: parsed.data.recipientDisplayName,
      bankDisplayName: parsed.data.bankDisplayName,
      destinationCity: parsed.data.destinationCity,
      expiresAt,
      consumedAt: null,
    };
    sessions.set(session.intentId, session);

    const origin = resolveOrigin(c.env);
    return c.json(
      {
        ok: true,
        intentId: session.intentId,
        intentHash: prepared.intentHash,
        token,
        approvalUrl: `${origin}/approve/${session.intentId}?token=${encodeURIComponent(token)}`,
        expiresAt,
      },
      201
    );
  });

  app.get('/v1/approvals/:intentId/prepare', async (c) => {
    const intentId = c.req.param('intentId');
    const token = c.req.query('token')?.trim() ?? '';
    const session = sessions.get(intentId);
    if (!session) {
      return c.json({ ok: false, error: 'Approval intent not found' }, 404);
    }
    const providedHash = await sha256Hex(token);
    if (!constantTimeEqual(providedHash, session.tokenHash)) {
      return c.json({ ok: false, error: 'Invalid approval token' }, 401);
    }
    if (session.consumedAt || session.expiresAt <= nowFn().toISOString()) {
      return c.json({ ok: false, error: 'Approval link expired or already consumed' }, 409);
    }

    const sorobanAuthDigestChallenge = extractSorobanAuthDigestChallenge(
      session.prepared.unsignedPayload
    );
    const challenge =
      sorobanAuthDigestChallenge ??
      bytesToBase64Url(new TextEncoder().encode(session.prepared.intentHash));
    const registeredCreds = registeredCredentialsByCustomer.get(session.customerId);
    const allowCredentials = registeredCreds
      ? [...registeredCreds].map((id) => ({ id, type: 'public-key' as const }))
      : [];
    const receiveCents = Math.max(
      0,
      session.prepared.intent.displayAmountCents - session.prepared.intent.displayFeeCents
    );

    return c.json({
      ok: true,
      intentId: session.intentId,
      customerId: session.customerId,
      family: session.prepared.intent.family,
      network: session.prepared.intent.network,
      webAuthnChallenge: challenge,
      ...(sorobanAuthDigestChallenge ? { sorobanAuthDigestChallenge } : {}),
      rpId: resolveRpId(c.env),
      origin: resolveOrigin(c.env),
      allowCredentials,
      hasRegisteredPasskey: allowCredentials.length > 0,
      expiresAt: session.expiresAt,
      simulationVerified: session.simulation.ok,
      customerView: {
        recipientName: session.recipientDisplayName,
        bankName: session.bankDisplayName,
        destinationCity: session.destinationCity,
        sendAmountCents: session.prepared.intent.displayAmountCents,
        feeAmountCents: session.prepared.intent.displayFeeCents,
        receiveAmountCents: receiveCents,
        currency: session.prepared.intent.displayCurrency,
      },
    });
  });

  app.get('/approve/:intentId', async (c) => {
    const intentId = c.req.param('intentId');
    const token = c.req.query('token')?.trim() ?? '';
    const session = sessions.get(intentId);
    if (!session) {
      return c.html('<h1>Enlace no encontrado</h1>', 404);
    }
    const providedHash = await sha256Hex(token);
    if (!constantTimeEqual(providedHash, session.tokenHash)) {
      return c.html('<h1>Enlace inválido</h1>', 401);
    }
    if (session.consumedAt || session.expiresAt <= nowFn().toISOString()) {
      return c.html('<h1>Este enlace ya fue usado o expiró</h1>', 409);
    }

    return c.html(renderApprovalPageHtml(session), 200);
  });

  app.post('/v1/approvals/:intentId/authorize', async (c) => {
    const intentId = c.req.param('intentId');
    const raw = await c.req.json().catch(() => null);
    const parsed = AuthorizeIntentSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }

    const session = sessions.get(intentId);
    if (!session) {
      return c.json({ ok: false, error: 'Approval intent not found' }, 404);
    }
    const providedHash = await sha256Hex(parsed.data.token);
    if (!constantTimeEqual(providedHash, session.tokenHash)) {
      return c.json({ ok: false, error: 'Invalid approval token' }, 401);
    }
    if (session.customerId !== parsed.data.customerId) {
      return c.json({ ok: false, error: 'Approval intent is bound to a different customer' }, 403);
    }
    if (session.consumedAt || session.expiresAt <= nowFn().toISOString()) {
      return c.json({ ok: false, error: 'Approval intent expired or already consumed' }, 409);
    }

    if (parsed.data.decision === 'rejected') {
      session.consumedAt = nowFn().toISOString();
      return c.json({ ok: true, status: 'rejected', intentId }, 200);
    }

    if (!parsed.data.passkeyProof) {
      return c.json(
        { ok: false, error: 'WebAuthn passkey assertion is required to authorize transfers.' },
        401
      );
    }

    const policyCheck = evaluateWalletPolicy({
      intent: session.prepared.intent,
      authMethod: 'passkey_webauthn',
      policy,
      seenNonces: consumedNonces,
      now: nowFn(),
    });
    if (!policyCheck.allowed) {
      return c.json({ ok: false, code: policyCheck.code, error: policyCheck.reason }, 403);
    }

    const expectedOrigin = resolveOrigin(c.env);
    const expectedRpId = resolveRpId(c.env);
    const proof: PasskeyAssertionProof = {
      ...parsed.data.passkeyProof,
      expectedOrigin,
      expectedRpId,
    };

    const adapter = session.prepared.intent.family === 'evm' ? evmAdapter : stellarAdapter;
    let submitted: SubmittedTransactionResult;
    try {
      submitted = await adapter.submitTransaction({
        prepared: session.prepared,
        simulation: session.simulation,
        authorization: {
          method: 'passkey_webauthn',
          proof,
        },
      });
    } catch (err) {
      return c.json(
        {
          ok: false,
          error: err instanceof Error ? err.message : 'Passkey authorization failed',
        },
        401
      );
    }

    session.consumedAt = nowFn().toISOString();
    session.submission = submitted;
    consumedNonces.add(session.prepared.intent.nonce);

    return c.json(
      {
        ok: true,
        status: 'approved',
        intentId,
        submission: submitted,
      },
      200
    );
  });

  app.post('/v1/recovery/initiate', async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = RecoverySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
    }
    const adapter = parsed.data.family === 'evm' ? evmAdapter : stellarAdapter;
    const plan = await adapter.initiateRecovery({
      customerId: parsed.data.customerId,
      accountAddress: parsed.data.accountAddress,
      network: parsed.data.network,
      newPasskey: {
        ...parsed.data.newPasskey,
        createdAt: parsed.data.newPasskey.createdAt ?? nowFn().toISOString(),
      },
      guardianApprovals: parsed.data.guardianApprovals,
      timelockSeconds: parsed.data.timelockSeconds,
      reason: parsed.data.reason,
    });
    return c.json({ ok: true, recovery: plan }, 201);
  });

  return app;
}
