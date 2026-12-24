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
  return `$${(cents / 100).toFixed(2)} ${currency}`;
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
  const consumedNonces = new Set<string>();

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
    return c.json({ ok: true, account }, 201);
  });

  app.post('/v1/approvals/intents', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = StageApprovalSessionSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.message }, 400);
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

    const origin = (
      options.origin ??
      c.env?.APPROVAL_ORIGIN ??
      'https://approve.pasillo.app'
    ).replace(/\/+$/, '');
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

    const challenge = bytesToBase64Url(new TextEncoder().encode(session.prepared.intentHash));
    const receiveCents = Math.max(
      0,
      session.prepared.intent.displayAmountCents - session.prepared.intent.displayFeeCents
    );

    return c.json({
      ok: true,
      intentId: session.intentId,
      customerId: session.customerId,
      webAuthnChallenge: challenge,
      rpId: options.rpId ?? c.env?.APPROVAL_RP_ID ?? 'approve.pasillo.app',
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

    const receiveCents = Math.max(
      0,
      session.prepared.intent.displayAmountCents - session.prepared.intent.displayFeeCents
    );
    const currency = session.prepared.intent.displayCurrency;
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
    .row { display:flex; justify-content:space-between; padding:10px 0; border-bottom:1px solid #F0EFEA; font-size:15px; }
    .row strong { font-weight:600; }
    .cta { margin-top:20px; width:100%; padding:14px; border:0; border-radius:12px; background:#0B5D3B; color:#fff; font-size:16px; font-weight:600; cursor:pointer; }
    .sub { font-size:12px; color:#666; margin-top:12px; }
  </style>
</head>
<body>
  <main class="card">
    <span class="badge">Simulación verificada · Passkey</span>
    <h1>Confirmar envío a ${escapeHtml(session.recipientDisplayName)}</h1>
    <div class="row"><span>Envías</span><strong>${escapeHtml(formatCents(session.prepared.intent.displayAmountCents, currency))}</strong></div>
    <div class="row"><span>Comisión estimada</span><strong>${escapeHtml(formatCents(session.prepared.intent.displayFeeCents, currency))}</strong></div>
    <div class="row"><span>${escapeHtml(session.recipientDisplayName)} recibe</span><strong>${escapeHtml(formatCents(receiveCents, 'USD'))}</strong></div>
    <div class="row"><span>Banco destino</span><strong>${escapeHtml(session.bankDisplayName)} · ${escapeHtml(session.destinationCity)}</strong></div>
    <button class="cta" type="button">Confirmar con huella o Face ID</button>
    <p class="sub">Tu número de WhatsApp nunca autoriza envíos por sí solo. Esta confirmación es de un solo uso.</p>
  </main>
</body>
</html>`;
    return c.html(html, 200);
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

    const expectedOrigin =
      options.origin ?? c.env?.APPROVAL_ORIGIN ?? 'https://approve.pasillo.app';
    const expectedRpId = options.rpId ?? c.env?.APPROVAL_RP_ID ?? 'approve.pasillo.app';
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
