import { describe, expect, test } from 'bun:test';
import { issueMcpBearerToken, MCP_BEARER_TOKEN_PREFIX, verifyMcpBearerToken } from './mcp-auth';
import { validateDecodedToolArgs } from './meta-guards';
import { isWriteOrStagingToolName } from './security-guards';
import {
  CANONICAL_TOOL_CATALOG,
  filterCanonicalCatalog,
  FORBIDDEN_ARBITRARY_CALL_NAMES,
  getCanonicalTool,
  KNOWN_TOOLSETS,
  searchCanonicalCatalog,
} from './tool-catalog';

const EXPECTED_CATALOG_TOOL_NAMES = [
  'whatsapp.get_summary',
  'whatsapp.get_wallet',
  'whatsapp.stage_transfer',
  'whatsapp.stage_fx_convert',
  'whatsapp.stage_outbound',
  'wallet.get_fiat_balance',
  'wallet.quote_remittance',
  'wallet.prepare_remittance',
  'wallet.get_transfer_status',
  'wallet.get_receipt',
  'wallet.list_beneficiaries',
  'wallet.save_beneficiary',
  'wallet.get_kyc_status',
  'wallet.start_kyc',
  'wallet.quote_stellar_fx',
  'wallet.discover_anchors',
  'wallet.stage_anchor_cashout',
  'wallet.list_session_delegations',
  'wallet.stage_session_delegation',
  'wallet.screen_counterparty',
  'wallet.create_merchant_charge',
  'wallet.get_merchant_charge',
  'wallet.cancel_or_refund_charge',
  'wallet.merchant_sales_report',
  'wallet.manage_merchant_automation',
  'wallet.start_moneygram_ramp',
  'wallet.get_spending_and_savings',
  'wallet.treasury_read',
  'wallet.stage_treasury',
  'approvals.list_pending',
  'memory.recall',
  'session.context',
  'session.self_test',
] as const;

const REMOVED_LEGACY_TOOL_NAMES = [
  'whatsapp.list_threads',
  'whatsapp.list_items',
  'whatsapp.get_balance',
  'whatsapp.parse_media_document',
  'whatsapp.draft_message',
  'whatsapp.transcribe_audio',
  'whatsapp.stage_voice_reply',
  'wallet.get_preferences',
  'wallet.set_preference',
  'wallet.save_contact',
  'approvals.get_status',
  'approvals.cancel_own',
  'memory.remember',
  'wallet.simulate_remittance',
  'wallet.list_corridors',
  'wallet.delete_beneficiary',
  'wallet.stage_payment_request',
  'wallet.get_referral_summary',
  'wallet.revoke_session_delegation',
  'wallet.explain_activity',
  'wallet.resolve_handle',
  'wallet.list_savings_vaults',
  'wallet.get_spending_policy',
  'wallet.list_guardians',
  'wallet.list_payment_links',
  'wallet.list_rate_alerts',
  'wallet.stage_payment_link',
  'wallet.stage_spending_limit',
  'wallet.stage_guardian',
  'wallet.stage_recovery_request',
  'wallet.stage_savings_deposit',
  'wallet.stage_savings_withdraw',
  'wallet.set_rate_alert',
  'wallet.get_treasury_status',
  'wallet.quote_treasury_transfer',
  'wallet.stage_treasury_transfer',
  'wallet.stage_treasury_policy',
] as const;

async function signRawBearerPayload(payloadJson: string, secret: string): Promise<string> {
  const bytes = new TextEncoder().encode(payloadJson);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  const payloadB64 = btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  const signingInput = `${MCP_BEARER_TOKEN_PREFIX}.${payloadB64}`;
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
  const sigB64 = btoa(macBin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  return `${signingInput}.${sigB64}`;
}

describe('canonical tool catalog invariants', () => {
  test('contains all 33 live tools with zero duplicates, strict flat schemas, and zero forbidden arbitrary calls', () => {
    const seen = new Set<string>();
    const knownSet = new Set<string>(KNOWN_TOOLSETS);
    const countsByToolset: Record<string, number> = {};

    expect(EXPECTED_CATALOG_TOOL_NAMES).toHaveLength(33);
    expect(REMOVED_LEGACY_TOOL_NAMES).toHaveLength(37);
    expect(CANONICAL_TOOL_CATALOG).toHaveLength(33);

    for (const expectedName of EXPECTED_CATALOG_TOOL_NAMES) {
      expect(getCanonicalTool(expectedName)).toBeDefined();
    }

    for (const removedName of REMOVED_LEGACY_TOOL_NAMES) {
      expect(getCanonicalTool(removedName)).toBeUndefined();
    }

    for (const tool of CANONICAL_TOOL_CATALOG) {
      expect(seen.has(tool.name)).toBe(false);
      seen.add(tool.name);
      countsByToolset[tool.toolset] = (countsByToolset[tool.toolset] ?? 0) + 1;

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

      for (const propSchema of Object.values(tool.inputSchema.properties)) {
        expect(propSchema.type).not.toBe('object');
        if (propSchema.type === 'array') {
          expect(propSchema.items?.type).toBe('string');
        }
      }

      if (tool.readOnly) {
        expect(tool.destructive).toBe(false);
        expect(isWriteOrStagingToolName(tool.name)).toBe(false);
      } else {
        expect(isWriteOrStagingToolName(tool.name)).toBe(true);
      }
    }

    expect(countsByToolset).toEqual({
      whatsapp: 5,
      wallet: 24,
      approvals: 1,
      memory: 1,
      session: 2,
    });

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
    const tracker = getCanonicalTool('wallet.get_transfer_status')!;
    for (const rail of ['stellar-testnet', 'stellar-mainnet', 'arc-testnet', 'arc-mainnet']) {
      expect(
        validateDecodedToolArgs({ txHash: '0x' + 'a'.repeat(64), rail }, tracker.inputSchema)
      ).toEqual({ ok: true });
      expect(tracker.tsSignature).toContain(`"${rail}"`);
    }
    expect(validateDecodedToolArgs({ rail: 'avalanche-fuji' }, tracker.inputSchema).ok).toBe(false);
    expect(tracker.uiResourceUri).toBe('ui://pasillo/transfer-tracker');
    expect(getCanonicalTool('wallet.get_receipt')?.uiResourceUri).toBe('ui://pasillo/receipt');
    expect(getCanonicalTool('wallet.get_spending_and_savings')?.uiResourceUri).toBe(
      'ui://pasillo/wallet-insights'
    );
    expect(getCanonicalTool('wallet.treasury_read')?.uiResourceUri).toBe(
      'ui://pasillo/treasury-plan'
    );

    const spendingAndSavings = getCanonicalTool('wallet.get_spending_and_savings');
    expect(spendingAndSavings?.readOnly).toBe(true);
    expect(spendingAndSavings?.destructive).toBe(false);
    expect(validateDecodedToolArgs({}, spendingAndSavings!.inputSchema)).toEqual({ ok: true });
    expect(
      validateDecodedToolArgs(
        { tzOffsetMinutes: -300, focus: 'spending', locale: 'es-EC', strictUsd: true },
        spendingAndSavings!.inputSchema
      )
    ).toEqual({ ok: true });
    expect(
      validateDecodedToolArgs({ tzOffsetMinutes: 841 }, spendingAndSavings!.inputSchema).ok
    ).toBe(false);
    expect(
      validateDecodedToolArgs({ tzOffsetMinutes: -841 }, spendingAndSavings!.inputSchema).ok
    ).toBe(false);
    expect(validateDecodedToolArgs({ focus: 'crypto' }, spendingAndSavings!.inputSchema).ok).toBe(
      false
    );

    for (const approvalTool of [
      'wallet.prepare_remittance',
      'whatsapp.stage_transfer',
      'wallet.stage_session_delegation',
      'wallet.cancel_or_refund_charge',
      'wallet.stage_treasury',
    ]) {
      expect(getCanonicalTool(approvalTool)?.uiResourceUri).toBe('ui://pasillo/approval-preview');
    }

    const treasuryRead = getCanonicalTool('wallet.treasury_read')!;
    expect(treasuryRead.readOnly).toBe(true);
    expect(treasuryRead.destructive).toBe(false);
    expect(validateDecodedToolArgs({}, treasuryRead.inputSchema)).toEqual({ ok: true });
    expect(
      validateDecodedToolArgs(
        {
          action: 'status',
          rail: 'cctp',
          status: 'awaiting_l1_finality',
          limit: 25,
        },
        treasuryRead.inputSchema
      )
    ).toEqual({ ok: true });
    expect(
      validateDecodedToolArgs(
        {
          action: 'track',
          transferId: 'tx_tr_01',
          sourceTxHash: '0x' + 'ab'.repeat(32),
        },
        treasuryRead.inputSchema
      )
    ).toEqual({ ok: true });
    expect(
      validateDecodedToolArgs(
        {
          action: 'quote',
          sourceChain: 'stellar-mainnet',
          destinationChain: 'base-mainnet',
          asset: 'USDT0',
          amountMinor: '100000000',
          destinationAddress: '0x1111111111111111111111111111111111111111',
          preferredRail: 'layerzero',
          mode: 'token_transfer',
        },
        treasuryRead.inputSchema
      )
    ).toEqual({ ok: true });
    expect(validateDecodedToolArgs({ action: 'execute' }, treasuryRead.inputSchema).ok).toBe(false);
    expect(validateDecodedToolArgs({ limit: 51 }, treasuryRead.inputSchema).ok).toBe(false);
    expect(validateDecodedToolArgs({ rail: 'wormhole' }, treasuryRead.inputSchema).ok).toBe(false);
    expect(
      validateDecodedToolArgs(
        {
          action: 'quote',
          sourceChain: 'stellar-mainnet',
          destinationChain: 'solana-mainnet',
          asset: 'USDC',
          destinationAddress: '0x1111111111111111111111111111111111111111',
        },
        treasuryRead.inputSchema
      ).ok
    ).toBe(false);

    const stageTreasury = getCanonicalTool('wallet.stage_treasury')!;
    expect(stageTreasury.readOnly).toBe(false);
    expect(stageTreasury.destructive).toBe(true);
    expect(validateDecodedToolArgs({}, stageTreasury.inputSchema).ok).toBe(false);
    expect(validateDecodedToolArgs({ action: 'quote' }, stageTreasury.inputSchema).ok).toBe(false);
    expect(
      validateDecodedToolArgs(
        {
          action: 'transfer',
          idempotencyKey: 'idem_tr_01',
          sourceChain: 'base-mainnet',
          destinationChain: 'stellar-mainnet',
          asset: 'ITS_TOKEN',
          amountMinor: '5000000',
          destinationAddress: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
          preferredRail: 'axelar',
          mode: 'its_transfer',
          itsTokenId: '0x' + 'ab'.repeat(32),
          finalityPreference: 'fast',
          summary: 'Rebalance ITS token to Stellar treasury',
          locale: 'en-US',
        },
        stageTreasury.inputSchema
      )
    ).toEqual({ ok: true });
    expect(
      validateDecodedToolArgs(
        {
          action: 'policy',
          environment: 'mainnet',
          enabled: true,
          killSwitchEngaged: false,
          allowedRails: ['cctp', 'layerzero', 'axelar'],
          allowedChains: ['stellar-mainnet', 'base-mainnet'],
          allowedAssets: ['USDC', 'USDT0'],
          allowedDestinationAddresses: ['0x1111111111111111111111111111111111111111'],
          requireOwnTreasuryDestination: true,
          maxSingleTransferUsdCents: 250_000,
          maxDailyVolumeUsdCents: 1_000_000,
          maxWeeklyVolumeUsdCents: 3_000_000,
          maxSlippageBps: 50,
          maxBridgeFeeUsdCents: 2500,
          maxNativeGasStroops: '100000000',
          minLayerZeroDvnCount: 2,
          requiredLayerZeroDvns: ['0x' + '11'.repeat(32)],
          allowedAxelarItsTokenIds: ['0x' + '22'.repeat(32)],
          cooldownSeconds: 60,
        },
        stageTreasury.inputSchema
      )
    ).toEqual({ ok: true });
    expect(
      validateDecodedToolArgs(
        {
          action: 'kill_switch',
          killSwitchEngaged: true,
        },
        stageTreasury.inputSchema
      )
    ).toEqual({ ok: true });
    expect(
      validateDecodedToolArgs({ action: 'policy', maxSlippageBps: 1001 }, stageTreasury.inputSchema)
        .ok
    ).toBe(false);
    expect(
      validateDecodedToolArgs(
        { action: 'policy', minLayerZeroDvnCount: 0 },
        stageTreasury.inputSchema
      ).ok
    ).toBe(false);

    const createCharge = getCanonicalTool('wallet.create_merchant_charge');
    expect(createCharge?.inputSchema.properties['amountCents']?.nullable).toBe(true);
    expect(
      validateDecodedToolArgs(
        { mode: 'static_qr', concept: 'Caja 1', amountCents: null },
        createCharge!.inputSchema
      )
    ).toEqual({ ok: true });
    expect(
      validateDecodedToolArgs(
        { mode: 'payment_code', concept: 'Almuerzo', amountCents: 1250 },
        createCharge!.inputSchema
      )
    ).toEqual({ ok: true });

    const stageTransfer = getCanonicalTool('whatsapp.stage_transfer');
    for (const args of [
      { action: 'send', recipientWaId: '15550123456', amountCents: 1250 },
      { action: 'request', amountCents: 1250 },
      { action: 'link', amountCents: 1250 },
      { action: 'pay_request', requestId: 'request_1' },
      { action: 'pay_charge', paymentCode: '091282' },
      { action: 'deposit', vaultId: 'vault_1', amountCents: 1250 },
      { action: 'withdraw', vaultId: 'vault_1', amountCents: 1250 },
    ])
      expect(validateDecodedToolArgs(args, stageTransfer!.inputSchema)).toEqual({ ok: true });
    for (const args of [
      { action: 'execute' },
      { counterparty: 'Ana', amountCents: 1, bankDisplayName: 'unused' },
    ]) {
      expect(validateDecodedToolArgs(args, stageTransfer!.inputSchema).ok).toBe(false);
    }
    expect(
      validateDecodedToolArgs(
        {
          action: 'alert',
          fromCurrency: 'USD',
          toCurrency: 'EUR',
          rateMicros: 920000,
          direction: 'below',
        },
        getCanonicalTool('whatsapp.stage_fx_convert')!.inputSchema
      )
    ).toEqual({ ok: true });
    expect(
      validateDecodedToolArgs(
        { action: 'policy', dailyLimitCents: 1900, singleTxLimitCents: 1500 },
        getCanonicalTool('wallet.stage_session_delegation')!.inputSchema
      )
    ).toEqual({ ok: true });
  });
});

describe('multilingual BM25 canonical catalog search', () => {
  test('an explicit empty grant never widens to all tools', () => {
    expect(filterCanonicalCatalog(CANONICAL_TOOL_CATALOG, { toolsets: [] })).toEqual([]);
    for (const query of ['*', 'balance']) {
      expect(searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, { query, toolsets: [] })).toEqual([]);
      expect(searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, { query }).length).toBeGreaterThan(0);
    }
  });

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
    expect(new Set(delegationRes.slice(0, 2).map((t) => t.name))).toEqual(
      new Set(['wallet.stage_session_delegation', 'wallet.list_session_delegations'])
    );

    const ptRemittanceRes = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'enviar dinheiro remessa familia',
      limit: 5,
    });
    expect(
      ptRemittanceRes
        .slice(0, 2)
        .some((t) => t.name === 'wallet.prepare_remittance' || t.name === 'whatsapp.stage_transfer')
    ).toBe(true);

    const deunaCodeRes = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'deuna codigo unico 6 digitos cobrar',
      limit: 5,
    });
    expect(deunaCodeRes[0]?.name).toBe('wallet.create_merchant_charge');

    const staticQrRes = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'qr estatico deuna link de cobro',
      limit: 5,
    });
    expect(staticQrRes[0]?.name).toBe('wallet.create_merchant_charge');

    const chargeStatusRes = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'consultar estado cobro sucursal caja',
      limit: 5,
    });
    expect(chargeStatusRes[0]?.name).toBe('wallet.get_merchant_charge');

    const refundRes = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'devolucion reembolso cobro deuna',
      limit: 5,
    });
    expect(refundRes[0]?.name).toBe('wallet.cancel_or_refund_charge');

    const salesReportRes = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'reporte de ventas reporte de pagos sucursal caja',
      limit: 5,
    });
    expect(salesReportRes[0]?.name).toBe('wallet.merchant_sales_report');

    const ptSalesReportRes = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'relatorio de vendas',
      limit: 5,
    });
    expect(ptSalesReportRes[0]?.name).toBe('wallet.merchant_sales_report');

    const automationRes = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'programar reporte webhook merchant',
      limit: 5,
    });
    expect(automationRes[0]?.name).toBe('wallet.manage_merchant_automation');

    const moneyGramCashInRes = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'moneygram deposito efectivo cash in',
      limit: 5,
    });
    expect(moneyGramCashInRes[0]?.name).toBe('wallet.start_moneygram_ramp');

    const moneyGramCashOutRes = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'moneygram retiro efectivo cash out',
      limit: 5,
    });
    expect(moneyGramCashOutRes[0]?.name).toBe('wallet.start_moneygram_ramp');

    const enSpendingSavings = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'weekly spending and savings rate patterns',
      limit: 5,
    });
    expect(enSpendingSavings.slice(0, 3).map((t) => t.name)).toContain(
      'wallet.get_spending_and_savings'
    );
    expect(enSpendingSavings[0]?.name).toBe('wallet.get_spending_and_savings');

    const enBudgetQuery = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'how much did I spend this week budget',
      readOnly: true,
      limit: 5,
    });
    expect(enBudgetQuery.slice(0, 3).map((t) => t.name)).toContain(
      'wallet.get_spending_and_savings'
    );

    const esSpendingSavings = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'gasto semanal y tasa de ahorro patrones',
      limit: 5,
    });
    expect(esSpendingSavings.slice(0, 3).map((t) => t.name)).toContain(
      'wallet.get_spending_and_savings'
    );
    expect(esSpendingSavings[0]?.name).toBe('wallet.get_spending_and_savings');

    const esResumenFinanciero = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'cuanto gaste esta semana resumen financiero ahorro',
      limit: 5,
    });
    expect(esResumenFinanciero.slice(0, 3).map((t) => t.name)).toContain(
      'wallet.get_spending_and_savings'
    );

    const ptSpendingSavings = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'despesas semanais e taxa de poupanca',
      limit: 5,
    });
    expect(ptSpendingSavings.slice(0, 3).map((t) => t.name)).toContain(
      'wallet.get_spending_and_savings'
    );
    expect(ptSpendingSavings[0]?.name).toBe('wallet.get_spending_and_savings');

    const enTreasuryPolicy = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'cross chain treasury policy',
      limit: 5,
    });
    expect(enTreasuryPolicy.slice(0, 3).map((t) => t.name)).toContain('wallet.treasury_read');
    expect(enTreasuryPolicy.slice(0, 3).map((t) => t.name)).toContain('wallet.stage_treasury');

    const enLayerZeroUsdt0 = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'bridge usdt0 layerzero stellar',
      limit: 5,
    });
    expect(enLayerZeroUsdt0.slice(0, 3).map((t) => t.name)).toContain('wallet.treasury_read');
    expect(enLayerZeroUsdt0.slice(0, 3).map((t) => t.name)).toContain('wallet.stage_treasury');

    const enAxelarIts = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'axelar its transfer stellar base',
      limit: 5,
    });
    expect(enAxelarIts.slice(0, 3).map((t) => t.name)).toContain('wallet.treasury_read');
    expect(enAxelarIts.slice(0, 3).map((t) => t.name)).toContain('wallet.stage_treasury');

    const enAxelarGmp = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'axelar gmp contract call stellar base',
      limit: 5,
    });
    expect(enAxelarGmp.slice(0, 3).map((t) => t.name)).toContain('wallet.treasury_read');
    expect(enAxelarGmp.slice(0, 3).map((t) => t.name)).toContain('wallet.stage_treasury');

    const esRebalanceTreasury = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'rebalancear tesoreria cctp layerzero axelar',
      limit: 5,
    });
    expect(esRebalanceTreasury.slice(0, 3).map((t) => t.name)).toContain('wallet.treasury_read');
    expect(esRebalanceTreasury.slice(0, 3).map((t) => t.name)).toContain('wallet.stage_treasury');

    const esTreasuryLimit = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'limite gasto tesoreria',
      limit: 5,
    });
    expect(esTreasuryLimit.slice(0, 3).map((t) => t.name)).toContain('wallet.treasury_read');
    expect(esTreasuryLimit.slice(0, 3).map((t) => t.name)).toContain('wallet.stage_treasury');

    const ptTreasuryPolicy = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'politica tesouraria limite de gastos',
      limit: 5,
    });
    expect(ptTreasuryPolicy.slice(0, 3).map((t) => t.name)).toContain('wallet.treasury_read');
    expect(ptTreasuryPolicy.slice(0, 3).map((t) => t.name)).toContain('wallet.stage_treasury');

    const ptTreasuryBridge = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'rebalancear tesouraria ponte layerzero usdt0',
      limit: 5,
    });
    expect(ptTreasuryBridge.slice(0, 3).map((t) => t.name)).toContain('wallet.treasury_read');
    expect(ptTreasuryBridge.slice(0, 3).map((t) => t.name)).toContain('wallet.stage_treasury');

    const enKillSwitch = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'emergency kill switch freeze treasury',
      limit: 5,
    });
    expect(enKillSwitch[0]?.name).toBe('wallet.stage_treasury');
    expect(enKillSwitch.slice(0, 3).map((t) => t.name)).toContain('wallet.treasury_read');
    expect(enKillSwitch.slice(0, 3).map((t) => t.name)).toContain('wallet.stage_treasury');

    const readOnlyTreasury = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'rebalancear tesoreria cctp layerzero axelar',
      readOnly: true,
      limit: 5,
    });
    expect(readOnlyTreasury.every((t) => t.readOnly)).toBe(true);
    expect(readOnlyTreasury[0]?.name).toBe('wallet.treasury_read');
    expect(readOnlyTreasury.map((t) => t.name)).not.toContain('wallet.stage_treasury');

    const readOnlyTreasuryPolicy = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'cross chain treasury policy',
      readOnly: true,
      limit: 5,
    });
    expect(readOnlyTreasuryPolicy.every((t) => t.readOnly)).toBe(true);
    expect(readOnlyTreasuryPolicy[0]?.name).toBe('wallet.treasury_read');
    expect(readOnlyTreasuryPolicy.map((t) => t.name)).not.toContain('wallet.stage_treasury');

    const readOnlyKillSwitch = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
      query: 'emergency kill switch freeze treasury',
      readOnly: true,
      limit: 5,
    });
    expect(readOnlyKillSwitch.every((t) => t.readOnly)).toBe(true);
    expect(readOnlyKillSwitch[0]?.name).toBe('wallet.treasury_read');
    expect(readOnlyKillSwitch.map((t) => t.name)).not.toContain('wallet.stage_treasury');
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
    expect(wildcardApprovals.map((t) => t.name)).toEqual(['approvals.list_pending']);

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

  test('INV-03 rejects empty toolsets array in both issuance and verification', async () => {
    await expect(
      issueMcpBearerToken(
        {
          sub: 'usr_daniss_01',
          workspaceId: 'ws_pasillo_01',
          scope: 'workspace',
          readOnly: true,
          toolsets: [],
        },
        secret,
        now
      )
    ).rejects.toThrow(/non-empty/i);

    const emptyToolsetsToken = await signRawBearerPayload(
      JSON.stringify({
        sub: 'usr_daniss_01',
        workspaceId: 'ws_pasillo_01',
        scope: 'workspace',
        readOnly: true,
        toolsets: [],
        iat: now,
        exp: now + 600,
      }),
      secret
    );
    expect(await verifyMcpBearerToken(`Bearer ${emptyToolsetsToken}`, secret, now)).toEqual({
      ok: false,
      reason: 'invalid_claims',
    });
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

    const badToolsetToken = await signRawBearerPayload(
      JSON.stringify({
        sub: 'usr_daniss_01',
        workspaceId: 'ws_pasillo_01',
        scope: 'workspace',
        readOnly: true,
        toolsets: ['admin_root'],
        iat: now,
        exp: now + 600,
      }),
      secret
    );
    expect(await verifyMcpBearerToken(`Bearer ${badToolsetToken}`, secret, now)).toEqual({
      ok: false,
      reason: 'invalid_claims',
    });

    const extraClaimToken = await signRawBearerPayload(
      JSON.stringify({
        sub: 'usr_daniss_01',
        workspaceId: 'ws_pasillo_01',
        scope: 'workspace',
        readOnly: true,
        iat: now,
        exp: now + 600,
        admin: true,
      }),
      secret
    );
    expect(await verifyMcpBearerToken(`Bearer ${extraClaimToken}`, secret, now)).toEqual({
      ok: false,
      reason: 'invalid_claims',
    });

    const invertedWindowToken = await signRawBearerPayload(
      JSON.stringify({
        sub: 'usr_daniss_01',
        workspaceId: 'ws_pasillo_01',
        scope: 'workspace',
        readOnly: true,
        iat: now + 600,
        exp: now + 600,
      }),
      secret
    );
    expect(await verifyMcpBearerToken(`Bearer ${invertedWindowToken}`, secret, now)).toEqual({
      ok: false,
      reason: 'invalid_claims',
    });
  });
});
