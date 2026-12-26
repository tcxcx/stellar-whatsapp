import { describe, expect, test } from 'bun:test';
import { issueMcpBearerToken, MCP_BEARER_TOKEN_PREFIX, verifyMcpBearerToken } from './mcp-auth';
import { isWriteOrStagingToolName } from './security-guards';
import {
  CANONICAL_TOOL_CATALOG,
  FORBIDDEN_ARBITRARY_CALL_NAMES,
  getCanonicalTool,
  KNOWN_TOOLSETS,
  searchCanonicalCatalog,
} from './tool-catalog';

const EXPECTED_CATALOG_TOOL_NAMES = [
  'whatsapp.list_threads',
  'whatsapp.list_items',
  'whatsapp.get_summary',
  'whatsapp.get_wallet',
  'whatsapp.get_balance',
  'whatsapp.parse_media_document',
  'whatsapp.draft_message',
  'whatsapp.stage_transfer',
  'whatsapp.stage_outbound',
  'whatsapp.stage_fx_convert',
  'whatsapp.transcribe_audio',
  'whatsapp.stage_voice_reply',
  'wallet.get_preferences',
  'wallet.set_preference',
  'wallet.save_contact',
  'approvals.list_pending',
  'approvals.get_status',
  'approvals.cancel_own',
  'memory.recall',
  'memory.remember',
  'session.context',
  'session.self_test',
  'wallet.get_fiat_balance',
  'wallet.quote_remittance',
  'wallet.prepare_remittance',
  'wallet.simulate_remittance',
  'wallet.get_transfer_status',
  'wallet.list_corridors',
  'wallet.list_beneficiaries',
  'wallet.save_beneficiary',
  'wallet.delete_beneficiary',
  'wallet.get_kyc_status',
  'wallet.start_kyc',
  'wallet.stage_payment_request',
  'wallet.get_receipt',
  'wallet.get_referral_summary',
  'wallet.stage_session_delegation',
  'wallet.list_session_delegations',
  'wallet.revoke_session_delegation',
  'wallet.screen_counterparty',
  'wallet.explain_activity',
  'wallet.resolve_handle',
  'wallet.discover_anchors',
  'wallet.list_savings_vaults',
  'wallet.get_spending_policy',
  'wallet.list_guardians',
  'wallet.list_payment_links',
  'wallet.list_rate_alerts',
  'wallet.quote_stellar_fx',
  'wallet.stage_payment_link',
  'wallet.stage_spending_limit',
  'wallet.stage_guardian',
  'wallet.stage_recovery_request',
  'wallet.stage_anchor_cashout',
  'wallet.stage_savings_deposit',
  'wallet.stage_savings_withdraw',
  'wallet.set_rate_alert',
] as const;

describe('canonical tool catalog invariants', () => {
  test('contains all 57 live tools with zero duplicates, strict flat schemas, and zero forbidden arbitrary calls', () => {
    const seen = new Set<string>();
    const knownSet = new Set<string>(KNOWN_TOOLSETS);

    expect(EXPECTED_CATALOG_TOOL_NAMES).toHaveLength(57);
    expect(CANONICAL_TOOL_CATALOG).toHaveLength(EXPECTED_CATALOG_TOOL_NAMES.length);

    for (const expectedName of EXPECTED_CATALOG_TOOL_NAMES) {
      expect(getCanonicalTool(expectedName)).toBeDefined();
    }

    for (const tool of CANONICAL_TOOL_CATALOG) {
      expect(seen.has(tool.name)).toBe(false);
      seen.add(tool.name);

      expect(FORBIDDEN_ARBITRARY_CALL_NAMES.has(tool.name)).toBe(false);
      expect(knownSet.has(tool.toolset)).toBe(true);
      expect(tool.description.trim().length).toBeGreaterThan(10);
      expect(tool.intentTags.length).toBeGreaterThan(0);
      expect(tool.tsSignature).not.toContain('unknown');

      expect(tool.inputSchema.type).toBe('object');
      expect(tool.inputSchema.additionalProperties).toBe(false);
      expect('$schema' in tool.inputSchema).toBe(false);
      expect('anyOf' in tool.inputSchema).toBe(false);
      expect('oneOf' in tool.inputSchema).toBe(false);

      for (const requiredKey of tool.inputSchema.required) {
        expect(requiredKey in tool.inputSchema.properties).toBe(true);
      }

      if (tool.readOnly) {
        expect(tool.destructive).toBe(false);
        expect(isWriteOrStagingToolName(tool.name)).toBe(false);
      } else {
        expect(isWriteOrStagingToolName(tool.name)).toBe(true);
      }
    }

    for (const forbidden of FORBIDDEN_ARBITRARY_CALL_NAMES) {
      expect(seen.has(forbidden)).toBe(false);
      expect(getCanonicalTool(forbidden)).toBeUndefined();
      expect(isWriteOrStagingToolName(forbidden)).toBe(true);
    }
  });

  test('attaches expected MCP Apps uiResourceUri metadata and keeps whatsapp.stage_transfer counterparty canonical', () => {
    expect(getCanonicalTool('wallet.quote_remittance')?.uiResourceUri).toBe(
      'ui://pasillo/quote-card'
    );
    expect(getCanonicalTool('wallet.quote_stellar_fx')?.uiResourceUri).toBe(
      'ui://pasillo/quote-card'
    );
    expect(getCanonicalTool('wallet.get_transfer_status')?.uiResourceUri).toBe(
      'ui://pasillo/transfer-tracker'
    );
    expect(getCanonicalTool('wallet.get_receipt')?.uiResourceUri).toBe('ui://pasillo/receipt');

    for (const approvalTool of [
      'wallet.prepare_remittance',
      'whatsapp.stage_transfer',
      'wallet.stage_payment_request',
      'wallet.stage_session_delegation',
    ]) {
      expect(getCanonicalTool(approvalTool)?.uiResourceUri).toBe('ui://pasillo/approval-preview');
    }

    const stageTransfer = getCanonicalTool('whatsapp.stage_transfer');
    expect(stageTransfer?.inputSchema.required).toEqual(['counterparty', 'amountCents']);
    expect('counterparty' in (stageTransfer?.inputSchema.properties ?? {})).toBe(true);
  });
});

describe('multilingual BM25 canonical catalog search', () => {
  test('ranks expected tools at the top for EN/ES/PT financial intents', () => {
    const momRes = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'send money to mom',
      limit: 5,
    });
    expect(
      momRes
        .slice(0, 3)
        .some((t) => t.name === 'wallet.prepare_remittance' || t.name === 'whatsapp.stage_transfer')
    ).toBe(true);
    expect(momRes[0]!.score).toBeGreaterThan(0);

    const quitoRes = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'enviar plata a quito',
      limit: 5,
    });
    expect(['wallet.prepare_remittance', 'wallet.quote_remittance']).toContain(quitoRes[0]!.name);
    expect(quitoRes.slice(0, 4).map((t) => t.name)).toContain('wallet.prepare_remittance');
    expect(quitoRes.slice(0, 4).map((t) => t.name)).toContain('wallet.quote_remittance');

    const anchorRes = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'retiro de efectivo anchor sep24',
      limit: 5,
    });
    expect(new Set(anchorRes.slice(0, 2).map((t) => t.name))).toEqual(
      new Set(['wallet.discover_anchors', 'wallet.stage_anchor_cashout'])
    );

    const stellarFxRes = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'tipo de cambio usdc eurc dex',
      limit: 5,
    });
    expect(stellarFxRes[0]?.name).toBe('wallet.quote_stellar_fx');

    const savingsRes = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'ahorro yield vault defindex',
      limit: 5,
    });
    expect(savingsRes.slice(0, 3).map((t) => t.name)).toContain('wallet.list_savings_vaults');
    expect(savingsRes.slice(0, 3).map((t) => t.name)).toContain('wallet.stage_savings_deposit');

    const kycRes = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'kyc verify identity',
      limit: 5,
    });
    expect(new Set(kycRes.slice(0, 2).map((t) => t.name))).toEqual(
      new Set(['wallet.start_kyc', 'wallet.get_kyc_status'])
    );

    const receiptRes = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'comprobante',
      limit: 5,
    });
    expect(receiptRes[0]?.name).toBe('wallet.get_receipt');

    const delegationRes = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'session key delegation',
      limit: 5,
    });
    expect(new Set(delegationRes.slice(0, 3).map((t) => t.name))).toEqual(
      new Set([
        'wallet.stage_session_delegation',
        'wallet.list_session_delegations',
        'wallet.revoke_session_delegation',
      ])
    );
  });

  test('normalizes accents, enforces readOnly and toolsets scope, and preserves catalog order on wildcard queries', () => {
    const accented = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'verificación de cédula e identidad',
      limit: 3,
    });
    expect(accented.slice(0, 2).map((t) => t.name)).toContain('wallet.get_kyc_status');
    expect(accented.slice(0, 2).map((t) => t.name)).toContain('wallet.start_kyc');

    const readOnlyAnchor = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'retiro de efectivo anchor sep24',
      readOnly: true,
      limit: 5,
    });
    expect(readOnlyAnchor.every((t) => t.readOnly)).toBe(true);
    expect(readOnlyAnchor[0]?.name).toBe('wallet.discover_anchors');

    const wildcardApprovals = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: '*',
      toolsets: ['approvals'],
      limit: 10,
    });
    expect(wildcardApprovals.map((t) => t.name)).toEqual([
      'approvals.list_pending',
      'approvals.get_status',
      'approvals.cancel_own',
    ]);

    const emptyQuerySession = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: '   ',
      toolsets: ['session'],
      limit: 10,
    });
    expect(emptyQuerySession.map((t) => t.name)).toEqual(['session.context', 'session.self_test']);

    const exactName = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'wallet.get_transfer_status',
      limit: 3,
    });
    expect(exactName[0]?.name).toBe('wallet.get_transfer_status');

    const noMatch = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'quantum_hyperdrive_flux_capacitor',
      limit: 5,
    });
    expect(noMatch).toEqual([]);
  });
});

describe('MCP bearer HMAC-SHA256 auth', () => {
  const secret = 'mcp-bearer-signing-secret-2026';
  const now = 1_760_000_000;

  test('issues and verifies valid tokens while preserving readOnly, toolsets, scope, and jti', async () => {
    const issued = await issueMcpBearerToken(
      {
        sub: 'usr_daniss_01',
        workspaceId: 'ws_pasillo_01',
        scope: 'workspace',
        readOnly: true,
        toolsets: ['whatsapp', 'wallet'],
        jti: 'tok_abc123',
        ttlSeconds: 900,
      },
      secret,
      now
    );

    expect(issued.token.startsWith(`${MCP_BEARER_TOKEN_PREFIX}.`)).toBe(true);
    expect(issued.token.split('.')).toHaveLength(3);
    expect(issued.expiresAt).toBe(new Date((now + 900) * 1000).toISOString());
    expect(issued.claims).toEqual({
      sub: 'usr_daniss_01',
      workspaceId: 'ws_pasillo_01',
      scope: 'workspace',
      readOnly: true,
      toolsets: ['whatsapp', 'wallet'],
      jti: 'tok_abc123',
      iat: now,
      exp: now + 900,
    });

    const verified = await verifyMcpBearerToken(`Bearer ${issued.token}`, secret, now + 300);
    expect(verified).toEqual({ ok: true, claims: issued.claims });
  });

  test('rejects missing header, malformed header, tampered payload/signature, wrong secret, expired token, and invalid claims fail-closed', async () => {
    const issued = await issueMcpBearerToken(
      {
        sub: 'usr_daniss_01',
        workspaceId: 'ws_pasillo_01',
        scope: 'personal',
        readOnly: false,
        ttlSeconds: 600,
      },
      secret,
      now
    );

    expect(await verifyMcpBearerToken(undefined, secret, now)).toEqual({
      ok: false,
      reason: 'missing_header',
    });
    expect(await verifyMcpBearerToken('   ', secret, now)).toEqual({
      ok: false,
      reason: 'missing_header',
    });
    expect(await verifyMcpBearerToken(`Basic ${issued.token}`, secret, now)).toEqual({
      ok: false,
      reason: 'invalid_format',
    });
    expect(await verifyMcpBearerToken('Bearer wrong_prefix.abc.def', secret, now)).toEqual({
      ok: false,
      reason: 'invalid_format',
    });
    expect(await verifyMcpBearerToken('Bearer pas_mcp_v1.onlytwo', secret, now)).toEqual({
      ok: false,
      reason: 'invalid_format',
    });

    const [prefix, payloadB64, sigB64] = issued.token.split('.') as [string, string, string];
    const tamperedPayload = `${prefix}.${payloadB64.slice(0, -1)}${payloadB64.endsWith('A') ? 'B' : 'A'}.${sigB64}`;
    expect(await verifyMcpBearerToken(`Bearer ${tamperedPayload}`, secret, now)).toEqual({
      ok: false,
      reason: 'invalid_signature',
    });

    const tamperedSig = `${prefix}.${payloadB64}.${sigB64.slice(0, -1)}${sigB64.endsWith('A') ? 'B' : 'A'}`;
    expect(await verifyMcpBearerToken(`Bearer ${tamperedSig}`, secret, now)).toEqual({
      ok: false,
      reason: 'invalid_signature',
    });

    expect(await verifyMcpBearerToken(`Bearer ${issued.token}`, 'wrong-secret', now)).toEqual({
      ok: false,
      reason: 'invalid_signature',
    });
    expect(await verifyMcpBearerToken(`Bearer ${issued.token}`, '', now)).toEqual({
      ok: false,
      reason: 'invalid_signature',
    });

    expect(await verifyMcpBearerToken(`Bearer ${issued.token}`, secret, now + 600)).toEqual({
      ok: false,
      reason: 'expired',
    });
    expect(await verifyMcpBearerToken(`Bearer ${issued.token}`, secret, now + 601)).toEqual({
      ok: false,
      reason: 'expired',
    });

    const badClaimsJson = JSON.stringify({
      sub: 'usr_daniss_01',
      workspaceId: 'ws_pasillo_01',
      scope: 'workspace',
      readOnly: true,
      toolsets: ['admin_root'],
      iat: now,
      exp: now + 600,
    });
    const badPayloadB64 = btoa(badClaimsJson)
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/g, '');
    const signingInput = `${MCP_BEARER_TOKEN_PREFIX}.${badPayloadB64}`;
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const mac = new Uint8Array(
      await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(signingInput))
    );
    let macBin = '';
    for (const b of mac) macBin += String.fromCharCode(b);
    const badSigB64 = btoa(macBin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');

    expect(await verifyMcpBearerToken(`Bearer ${signingInput}.${badSigB64}`, secret, now)).toEqual({
      ok: false,
      reason: 'invalid_claims',
    });
  });
});
