import { modelToolResult, type ToolActionLink } from './tool-visibility';
import { describe, expect, test } from 'bun:test';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { createMemoryHarnessStore, type PendingApprovalRecord } from '@stellar-whatsapp/db';
import { CANONICAL_TOOL_CATALOG, renderQrSvg } from '@stellar-whatsapp/harness';
import { parseSep7PayUri, STELLAR_PINNED_CONTRACTS } from '@stellar-whatsapp/wallet-stellar';
import {
  CANONICAL_TOOL_HANDLERS,
  executeCanonicalTool,
  isToolExecutionError,
  type ToolExecutorContext,
} from './tool-executor';
import {
  buildTreasuryApprovalUiSpec,
  buildTreasuryQuoteUiSpec,
  buildTreasuryStatusUiSpec,
  buildTreasuryTrackUiSpec,
  formatTreasuryWhatsAppCard,
  TREASURY_PLAN_UI_RESOURCE_URI,
  type TreasuryUiSpec,
} from './treasury-ui';

const issuePasskey: NonNullable<
  NonNullable<ToolExecutorContext['capabilities']>['createApprovalElicitation']
> = async ({ approval }) => ({
  mode: 'url',
  ceremony: 'webauthn_passkey',
  intentId: approval.id,
  expiresAt: approval.expiresAt,
  url: 'https://wallet.example/approve/' + approval.id,
});

async function createBaseContext(overrides: Partial<ToolExecutorContext> = {}): Promise<{
  readonly ctx: ToolExecutorContext;
  readonly staged: PendingApprovalRecord[];
  readonly called: string[];
}> {
  const store = createMemoryHarnessStore();
  const { workspace, user } = await store.seedDemoWorkspace();
  const staged: PendingApprovalRecord[] = [];
  const called: string[] = [];

  const ctx: ToolExecutorContext = {
    store,
    workspaceId: workspace.id,
    actorId: user.id,
    scope: 'workspace',
    channel: 'mcp',
    readOnly: false,
    currency: workspace.currency,
    onApprovalStaged: (approval) => staged.push(approval),
    onToolCall: (name) => called.push(name),
    ...overrides,
  };

  return { ctx, staged, called };
}

describe('canonical tool-executor', () => {
  test('cash discovery separates the selected network directory from eligible account services', async () => {
    let probes = 0;
    const { ctx } = await createBaseContext({
      stellarNetwork: 'stellar-mainnet',
      readOnly: true,
      fetchImpl: Object.assign(
        async () => {
          probes++;
          return new Response(null, { status: 503 });
        },
        { preconnect: fetch.preconnect }
      ),
    });
    const discover = (args: Record<string, unknown>) =>
      executeCanonicalTool(ctx, 'wallet.discover_anchors', args);
    const result = (await discover({})) as { anchors: { network: string }[]; count: number };
    expect(result.count).toBeGreaterThan(0);
    expect(new Set(result.anchors.map((a) => a.network))).toEqual(new Set(['stellar-mainnet']));
    expect(result).toMatchObject({ view: 'directory', referenceOnly: true });
    await expect(discover({ domain: 'unlisted.example' })).rejects.toMatchObject({
      code: 'UNKNOWN_ANCHOR',
    });
    await expect(discover({ domain: 'extmgxanchor.moneygram.com' })).rejects.toMatchObject({
      code: 'UNKNOWN_ANCHOR',
    });
    await expect(
      discover({ view: 'configured', domain: 'mgxanchor.moneygram.com' })
    ).rejects.toMatchObject({ code: 'INVALID_ARGS' });
    await expect(discover({ view: 'configured' })).rejects.toMatchObject({
      code: 'WALLET_NOT_LINKED',
    });
    expect(probes).toBe(0);
  });
  test('maintains an exact 33-tool 1:1 bijection with CANONICAL_TOOL_CATALOG', () => {
    const catalogNames = CANONICAL_TOOL_CATALOG.map((tool) => tool.name);
    const handlerNames = Object.keys(CANONICAL_TOOL_HANDLERS);
    expect(catalogNames).toHaveLength(33);
    expect(handlerNames).toHaveLength(33);
    expect(new Set(handlerNames)).toEqual(new Set(catalogNames));
  });

  test('enforces read-only, forbidden-call, and unknown-tool boundaries with typed ToolExecutionError', async () => {
    const { ctx } = await createBaseContext({ readOnly: true });

    await expect(
      executeCanonicalTool(ctx, 'whatsapp.stage_transfer', {
        counterparty: 'Alice',
        amountCents: 1_000,
      })
    ).rejects.toMatchObject({ status: 403, code: 'READ_ONLY_BLOCKED' });

    await expect(executeCanonicalTool(ctx, 'wallet.sign_xdr', {})).rejects.toMatchObject({
      status: 403,
      code: 'SECURITY_BLOCK',
    });

    await expect(executeCanonicalTool(ctx, 'wallet.nonexistent_tool', {})).rejects.toMatchObject({
      status: 404,
      code: 'UNKNOWN_TOOL',
    });

    await expect(executeCanonicalTool(ctx, '   ', {})).rejects.toMatchObject({
      status: 400,
      code: 'MISSING_TOOL',
    });
  });

  test('validates decoded catalog arguments before a tool reaches a backend', async () => {
    const { ctx, called } = await createBaseContext();
    const run = (args: Record<string, unknown>) =>
      executeCanonicalTool(ctx, 'wallet.list_beneficiaries', args);
    await expect(run({ limt: 1 })).rejects.toMatchObject({
      status: 400,
      code: 'UNKNOWN_KEY',
      details: { suggestions: { limt: 'limit' } },
    });
    const exact = '😀'.repeat(16_384);
    await expect(run({ query: exact + 'a' })).rejects.toMatchObject({ code: 'STRING_TOO_LARGE' });
    await expect(run({ query: exact, countryCode: exact })).rejects.toMatchObject({
      code: 'PAYLOAD_TOO_LARGE',
    });
    await expect(run({ limit: '1' })).rejects.toMatchObject({ code: 'INVALID_ARGS' });
    await expect(run({ limit: 101 })).rejects.toMatchObject({ code: 'INVALID_ARGS' });
    await expect(executeCanonicalTool(ctx, 'constructor')).rejects.toMatchObject({
      code: 'UNKNOWN_TOOL',
    });
    await expect(
      executeCanonicalTool(ctx, 'wallet.get_receipt', { referenceCode: 'example' })
    ).rejects.toMatchObject({ code: 'UNKNOWN_KEY' });
    await expect(
      executeCanonicalTool(ctx, 'wallet.screen_counterparty', { amount: 25 })
    ).rejects.toMatchObject({
      code: 'UNKNOWN_KEY',
      details: { suggestions: { amount: 'amountCents' } },
    });
    expect(called).toEqual([]);
    expect(await run({ query: exact, limit: 1 })).toMatchObject({ count: 0 });
    expect(called).toEqual(['wallet.list_beneficiaries']);
  });

  test('validates Ecuador cedula/RUC and Mexican CLABE using inlined ramp-core validators', async () => {
    const { ctx } = await createBaseContext();

    await expect(
      executeCanonicalTool(ctx, 'wallet.save_beneficiary', {
        fullName: 'Invalid EC',
        countryCode: 'EC',
        payoutMethod: 'bank_deposit',
        documentId: '1710034064',
      })
    ).rejects.toMatchObject({ status: 400, code: 'INVALID_ECUADOR_DOCUMENT' });

    await expect(
      executeCanonicalTool(ctx, 'wallet.save_beneficiary', {
        fullName: 'Invalid MX',
        countryCode: 'MX',
        payoutMethod: 'bank_deposit',
        accountType: 'clabe',
        accountNumber: '032180000118359718',
      })
    ).rejects.toMatchObject({ status: 400, code: 'INVALID_MEXICAN_CLABE' });

    const savedEc = await executeCanonicalTool(ctx, 'wallet.save_beneficiary', {
      fullName: 'Carmen Cordero',
      alias: 'Mamá',
      countryCode: 'EC',
      payoutMethod: 'bank_deposit',
      bankName: 'Deuna',
      documentId: '1710034065',
      city: 'Quito',
    });
    expect((savedEc['beneficiary'] as { fullName: string; alias: string }).fullName).toBe(
      'Carmen Cordero'
    );
    expect((savedEc['beneficiary'] as { alias: string }).alias).toBe('Mamá');

    const savedMx = await executeCanonicalTool(ctx, 'wallet.save_beneficiary', {
      fullName: 'Luis Garcia',
      countryCode: 'MX',
      payoutMethod: 'bank_deposit',
      accountType: 'clabe',
      accountNumber: '032180000118359719',
    });
    expect((savedMx['beneficiary'] as { accountLast4: string }).accountLast4).toBe('9719');
  });

  test('requires live remittance and KYC capabilities and rejects bank payouts without instructions', async () => {
    const { ctx, staged } = await createBaseContext();

    await expect(
      executeCanonicalTool(ctx, 'wallet.quote_remittance', {
        sendAmountCents: 20_000,
        receiveCountry: 'EC',
      })
    ).rejects.toMatchObject({ code: 'PROVIDER_NOT_CONFIGURED', status: 503 });

    let caughtFx: unknown;
    try {
      await executeCanonicalTool(ctx, 'wallet.quote_remittance', {
        sendAmountCents: 20_000,
        sendCurrency: 'USD',
        receiveCountry: 'MX',
      });
    } catch (err) {
      caughtFx = err;
    }
    expect(isToolExecutionError(caughtFx)).toBe(true);
    if (isToolExecutionError(caughtFx)) {
      expect(caughtFx.status).toBe(503);
      expect(caughtFx.code).toBe('PROVIDER_NOT_CONFIGURED');
    }

    await expect(executeCanonicalTool(ctx, 'wallet.start_kyc', {})).rejects.toMatchObject({
      status: 503,
      code: 'PROVIDER_NOT_CONFIGURED',
    });

    const capableCtx: ToolExecutorContext = {
      ...ctx,
      capabilities: {
        quoteRemittance: async ({
          sendAmountCents,
          sendCurrency,
          destinationCountry,
          deliveryRail,
        }) => {
          expect(deliveryRail).toBe('cash_pickup');
          expect(destinationCountry).toBe('EC');
          return {
            provider: 'moneygram_ramps',
            mode: 'estimate',
            executable: false,
            quoteId: 'q-1',
            sendAmountCents,
            sendCurrency,
            feeCurrency: 'USD',
            deliveryRail,
            feeCents: 101,
            receiveAmountCents: sendAmountCents - 101,
            corridor: 'US-EC',
            destinationCountry,
            receiveCurrency: 'USD',
            fxRate: '1',
            requiresStableFx: false,
            countryName: 'Ecuador',
            expiresAt: '2026-12-25T10:45:00Z',
          };
        },
        createApprovalElicitation: async ({ approval }) => ({
          mode: 'url',
          url: `https://approve.pasillo.app/approve/int_test?token=tok_${approval.id}`,
          ceremony: 'webauthn_passkey',
          expiresAt: approval.expiresAt,
          intentId: 'int_test',
        }),
        startKycSession: async ({ customerId }) => {
          await ctx.store.upsertCustomerCompliance({
            customerId,
            diditSessionId: 'didit_1',
            kycStatus: 'approved',
          });
          return {
            sessionId: 'didit_1',
            verificationUrl: 'https://verify.didit.me/s/didit_1',
            status: 'in_progress',
          };
        },
        buildUiSpec: (specInput) => ({ renderedKind: specInput.kind }),
      },
    };

    await expect(
      executeCanonicalTool(capableCtx, 'wallet.quote_remittance', { sendAmountCents: 500 })
    ).rejects.toMatchObject({ status: 400, code: 'DESTINATION_REQUIRED' });
    const quote = await executeCanonicalTool(capableCtx, 'wallet.quote_remittance', {
      sendAmountCents: 20_000,
      sendCurrency: 'USD',
      receiveCountry: 'EC',
    });
    expect(quote).toMatchObject({
      corridor: 'US-EC',
      feeCents: 101,
      receiveAmountCents: 19_899,
      uiSpec: { renderedKind: 'quote_card' },
      executable: false,
    });
    for (const args of [
      { sendAmountCents: 50_001.1 },
      { sendAmountCents: 500_001 },
      { liveFxRate: 1.2 },
      { corridor: 'EU-EC', sendCurrency: 'USD' },
    ]) {
      await expect(
        executeCanonicalTool(capableCtx, 'wallet.quote_remittance', {
          sendAmountCents: 10_000,
          ...args,
        })
      ).rejects.toMatchObject({ status: 400 });
    }
    await expect(
      executeCanonicalTool(capableCtx, 'wallet.prepare_remittance', {
        recipientName: 'Carmen Cordero',
        bankName: 'MoneyGram Access',
        sendAmountCents: 5_000,
      })
    ).rejects.toMatchObject({
      status: 400,
      code: 'UNKNOWN_KEY',
      details: { unknownKeys: ['recipientName', 'bankName'] },
    });
    await expect(
      executeCanonicalTool(capableCtx, 'wallet.prepare_remittance', {
        anchorSessionId: '',
        sendAmountCents: 5_000,
      })
    ).rejects.toMatchObject({ status: 503, code: 'PROVIDER_NOT_CONFIGURED' });
    expect(staged).toHaveLength(0);

    const kyc = await executeCanonicalTool(capableCtx, 'wallet.start_kyc', { countryCode: 'EC' });
    expect(kyc['sessionId']).toBe('didit_1');
    const kycStatus = await executeCanonicalTool(capableCtx, 'wallet.get_kyc_status', {});
    expect(kycStatus['kycStatus']).toBe('approved');
    expect(kycStatus['dailyLimitCents']).toBeUndefined();
    expect(kycStatus['tier']).toBeUndefined();
  });

  test('normalizes spentTodayCents with effectiveSpentTodayCents across UTC day rollover (INV-27)', async () => {
    const { ctx } = await createBaseContext({
      now: () => new Date('2026-12-26T12:00:00.000Z'),
    });

    const del = await ctx.store.saveSessionDelegation({
      workspaceId: ctx.workspaceId,
      customerId: ctx.actorId,
      delegateLabel: 'Daily Allowance',
      delegatePublicKey: 'oz_sess_inv27',
      scopeKind: 'remittance',
      maxPerTxCents: 5_000,
      maxDailyCents: 10_000,
      spentTodayCents: 4_500,
      spentDayIso: '2026-12-25',
      status: 'active',
      expiresAt: '2027-01-10T00:00:00.000Z',
    });

    const nextDayList = await executeCanonicalTool(ctx, 'wallet.list_session_delegations', {});
    const rowsNextDay = nextDayList['delegations'] as Array<{
      id: string;
      spentTodayCents: number;
    }>;
    expect(rowsNextDay.find((row) => row.id === del.id)?.spentTodayCents).toBe(0);

    const sameDayCtx: ToolExecutorContext = {
      ...ctx,
      now: () => new Date('2026-12-25T23:59:00.000Z'),
    };
    const sameDayList = await executeCanonicalTool(
      sameDayCtx,
      'wallet.list_session_delegations',
      {}
    );
    const rowsSameDay = sameDayList['delegations'] as Array<{
      id: string;
      spentTodayCents: number;
    }>;
    expect(rowsSameDay.find((row) => row.id === del.id)?.spentTodayCents).toBe(4_500);
  });

  test('merchant POS tools create fixed/static SEP-7 charges, resolve status/TTL/expiry, cancel atomically, stage HITL refunds, and aggregate sales & 1-day UTC payouts', async () => {
    const t0 = new Date('2026-12-26T10:00:00.000Z');
    const { ctx, staged } = await createBaseContext({
      now: () => t0,
      capabilities: { createApprovalElicitation: issuePasskey },
    });

    await expect(
      executeCanonicalTool(ctx, 'wallet.create_merchant_charge', {
        mode: 'payment_code',
        amountCents: 1_250,
        concept: 'Almuerzo',
      })
    ).rejects.toMatchObject({ status: 400, code: 'WALLET_NOT_LINKED' });

    const contract = StrKey.encodeContract(new Uint8Array(32).fill(40));
    await ctx.store.upsertCustomerWallet({
      customerId: ctx.actorId,
      workspaceId: ctx.workspaceId,
      whatsappUserId: '15550199000',
      displayName: 'Cafe Quito POS',
      stellarNetwork: 'stellar-testnet',
      stellarAddress: contract,
      stellarDeployed: false,
      arcNetwork: 'arc-testnet',
      arcAddress: '',
      arcDeployed: false,
      passkeyCredentialId: 'cred_pos_1',
      passkeyPublicKeySpki: 'spki_pos_1',
      passkeyRpId: 'pasillo.app',
      passkeyCounter: 1,
      holdings: [],
    });
    await expect(
      executeCanonicalTool(ctx, 'wallet.create_merchant_charge', {
        mode: 'dynamic_qr',
        amountCents: 300,
        concept: 'Coffee',
      })
    ).rejects.toMatchObject({ code: 'WALLET_NOT_LINKED' });
    expect(await ctx.store.listMerchantCharges(ctx.workspaceId)).toHaveLength(0);

    const merchantAddress = Keypair.random().publicKey();
    await ctx.store.upsertCustomerWallet({
      customerId: ctx.actorId,
      workspaceId: ctx.workspaceId,
      whatsappUserId: '15550199000',
      displayName: 'Cafe Quito POS',
      stellarNetwork: 'stellar-testnet',
      stellarAddress: merchantAddress,
      stellarDeployed: true,
      arcNetwork: 'arc-testnet',
      arcAddress: '0x2222222222222222222222222222222222222222',
      arcDeployed: false,
      passkeyCredentialId: 'cred_pos_1',
      passkeyPublicKeySpki: 'spki_pos_1',
      passkeyRpId: 'pasillo.app',
      passkeyCounter: 1,
      holdings: [],
    });

    await expect(
      executeCanonicalTool(ctx, 'wallet.create_merchant_charge', {
        mode: 'static_qr',
        amountCents: 500,
        concept: 'Invalid static with amount',
      })
    ).rejects.toMatchObject({ status: 400, code: 'INVALID_AMOUNT' });

    await expect(
      executeCanonicalTool(ctx, 'wallet.create_merchant_charge', {
        mode: 'dynamic_qr',
        concept: 'Missing amount',
      })
    ).rejects.toMatchObject({ status: 400, code: 'INVALID_AMOUNT' });

    const codeChargeRes = await executeCanonicalTool(ctx, 'wallet.create_merchant_charge', {
      mode: 'payment_code',
      amountCents: 1_250,
      currency: 'USD',
      concept: 'Almuerzo ejecutivo',
      detail: 'Mesa 4',
      branchId: 'suc_norte',
      registerId: 'caja_01',
    });
    const codeCharge = codeChargeRes['charge'] as {
      id: string;
      status: string;
      fixedAmount: boolean;
      branchId: string;
      registerId: string;
    };
    const paymentCode = codeChargeRes['paymentCode'] as string;
    const stellarUri = codeChargeRes['stellarUri'] as string;
    expect(codeCharge.id.startsWith('mchg_')).toBe(true);
    expect(codeCharge.status).toBe('open');
    expect(codeCharge.fixedAmount).toBe(true);
    expect(paymentCode).toMatch(/^\d{6}$/);
    expect(codeChargeRes['paymentCodeExpiresAt']).toBe('2026-12-26T10:03:00.000Z');
    const reportAtExpiry = await executeCanonicalTool(
      { ...ctx, now: () => new Date('2026-12-26T10:03:00.000Z') },
      'wallet.merchant_sales_report',
      {}
    );
    expect(reportAtExpiry['statusCounts']).toMatchObject({ expired: 1, open: 0 });
    expect(codeChargeRes['payUrl']).toBe(`/pay/m/${codeCharge.id}`);
    expect(codeChargeRes['qrSvgUrl']).toBe(`/v1/merchant/charges/${codeCharge.id}/qr.svg`);

    const stranger = { ...ctx, actorId: 'other_pos', scope: 'personal' as const };
    expect(
      await executeCanonicalTool(stranger, 'wallet.get_merchant_charge', { paymentCode })
    ).toEqual({ found: false, paymentCode });
    expect(
      await executeCanonicalTool(stranger, 'wallet.get_merchant_charge', {
        chargeId: codeCharge.id,
      })
    ).toEqual({ found: false, chargeId: codeCharge.id });
    await expect(
      executeCanonicalTool(stranger, 'wallet.cancel_or_refund_charge', {
        chargeId: codeCharge.id,
        action: 'cancel',
      })
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      executeCanonicalTool(stranger, 'wallet.manage_merchant_automation', {
        action: 'open_settings',
      })
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      executeCanonicalTool({ ...stranger, scope: 'workspace' }, 'wallet.create_merchant_charge', {
        mode: 'dynamic_qr',
        concept: 'unlinked',
        amountCents: 100,
      })
    ).rejects.toMatchObject({ code: 'WALLET_NOT_LINKED' });
    const parsedFixedUri = parseSep7PayUri(stellarUri);
    expect(parsedFixedUri.destination).toBe(merchantAddress);
    expect(parsedFixedUri.amount).toBe('12.50');
    expect(parsedFixedUri.assetCode).toBe('USDC');
    expect(parsedFixedUri.assetIssuer).toBe(STELLAR_PINNED_CONTRACTS.testnet.usdcClassicIssuer);
    expect(parsedFixedUri.memo).toBe(codeCharge.id);
    expect(renderQrSvg(stellarUri)).toContain('<svg');

    const staticChargeRes = await executeCanonicalTool(ctx, 'wallet.create_merchant_charge', {
      mode: 'static_qr',
      amountCents: null,
      currency: 'USD',
      concept: 'Mostrador principal',
      branchId: 'suc_centro',
      registerId: 'caja_02',
    });
    const staticCharge = staticChargeRes['charge'] as { id: string; fixedAmount: boolean };
    const staticUri = staticChargeRes['stellarUri'] as string;
    expect(staticCharge.fixedAmount).toBe(false);
    expect(staticChargeRes['paymentCode']).toBeNull();
    expect(staticChargeRes['paymentCodeExpiresAt']).toBeNull();
    const parsedStaticUri = parseSep7PayUri(staticUri);
    expect(parsedStaticUri.destination).toBe(merchantAddress);
    expect(parsedStaticUri.amount).toBeUndefined();
    expect(parsedStaticUri.assetCode).toBe('USDC');
    expect(renderQrSvg(staticUri)).toContain('<svg');

    const lookupActive = await executeCanonicalTool(
      { ...ctx, now: () => new Date('2026-12-26T10:01:00.000Z') },
      'wallet.get_merchant_charge',
      { paymentCode }
    );
    expect(lookupActive['found']).toBe(true);
    expect(lookupActive['status']).toBe('open');
    expect(lookupActive['remainingTtlSeconds']).toBe(120);
    expect(lookupActive['branchId']).toBe('suc_norte');
    expect(lookupActive['registerId']).toBe('caja_01');
    expect(lookupActive['concept']).toBe('Almuerzo ejecutivo');
    expect(lookupActive['detail']).toBe('Mesa 4');

    const lookupExpired = await executeCanonicalTool(
      { ...ctx, now: () => new Date('2026-12-26T10:04:00.000Z') },
      'wallet.get_merchant_charge',
      { paymentCode }
    );
    expect(lookupExpired['found']).toBe(true);
    expect(lookupExpired['status']).toBe('expired');
    expect(lookupExpired['remainingTtlSeconds']).toBe(0);

    const dynamicChargeRes = await executeCanonicalTool(ctx, 'wallet.create_merchant_charge', {
      mode: 'dynamic_qr',
      amountCents: 2_500,
      currency: 'USD',
      concept: 'Combo desayuno',
      branchId: 'suc_norte',
      registerId: 'caja_01',
    });
    const dynamicCharge = dynamicChargeRes['charge'] as { id: string };
    const cancelledRes = await executeCanonicalTool(ctx, 'wallet.cancel_or_refund_charge', {
      action: 'cancel',
      chargeId: dynamicCharge.id,
      reason: 'Cliente cambio pedido',
    });
    expect((cancelledRes['charge'] as { status: string }).status).toBe('cancelled');

    await expect(
      executeCanonicalTool(ctx, 'wallet.cancel_or_refund_charge', {
        action: 'refund',
        chargeId: codeCharge.id,
        reason: 'Not paid yet',
      })
    ).rejects.toMatchObject({ status: 409, code: 'INVALID_CHARGE_STATE' });

    const payCode = await ctx.store.payMerchantChargeAtomic({
      id: codeCharge.id,
      paidAmountCents: 1_250,
      payerCustomerId: 'cust_buyer_1',
      payerAddress: Keypair.random().publicKey(),
      txHash: 'a'.repeat(64),
      nowIso: '2026-12-26T10:01:30.000Z',
    });
    expect(payCode.ok).toBe(true);

    const controls = {
      manageUrl: 'https://wallet.example/wallet/?view=reports',
      available: true,
      schedule: null,
    };
    const reportTools = {
      resolveMerchantDelivery: async (wallet: { customerId: string }) => {
        expect(wallet.customerId).toBe(ctx.actorId);
        return controls;
      },
    };
    const ownerReport = await executeCanonicalTool(
      { ...ctx, scope: 'personal', capabilities: reportTools },
      'wallet.merchant_sales_report',
      {}
    );
    expect(ownerReport['delivery']).toEqual(controls);
    const merchant = { ...ctx, scope: 'personal' as const, capabilities: reportTools };
    const action = { action: 'report_status' };
    const result = await executeCanonicalTool(
      merchant,
      'wallet.manage_merchant_automation',
      action
    );
    const readonly = await executeCanonicalTool(merchant, 'wallet.merchant_sales_report', {
      view: 'delivery',
    });
    expect(readonly).toEqual(result);
    expect(result).toMatchObject({
      available: true,
      schedule: null,
      section: 'reports',
      walletUrl: controls.manageUrl,
    });
    for (const name of [
      'wallet.manage_merchant_automation',
      'wallet.merchant_sales_report',
    ] as const) {
      const links: ToolActionLink[] = [];
      const visible = modelToolResult(name, result, links);
      expect(visible).toMatchObject({
        action: 'report_status',
        section: 'reports',
        userAction: 'wallet',
        available: true,
        schedule: null,
      });
      expect(JSON.stringify(visible)).not.toContain('wallet.example');
      expect(links).toEqual([{ kind: 'wallet', url: controls.manageUrl }]);
      const args = name === 'wallet.merchant_sales_report' ? { view: 'delivery' } : action;
      await expect(
        executeCanonicalTool({ ...merchant, scope: 'workspace' }, name, args)
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        executeCanonicalTool(merchant, name, { ...args, cadence: 'weekly' })
      ).rejects.toMatchObject({ status: 400 });
    }
    expect(await ctx.store.listMerchantReportSchedules(ctx.workspaceId)).toHaveLength(0);
    const privateReport = await executeCanonicalTool(
      { ...stranger, capabilities: reportTools },
      'wallet.merchant_sales_report',
      {}
    );
    expect(privateReport).not.toHaveProperty('delivery');
    expect(privateReport['statusCounts']).toMatchObject({
      paid: 0,
      open: 0,
      reversed: 0,
      processing: 0,
    });
    await expect(
      executeCanonicalTool(stranger, 'wallet.cancel_or_refund_charge', {
        chargeId: codeCharge.id,
        action: 'refund',
      })
    ).rejects.toMatchObject({ status: 404 });
    const lookupPaid = await executeCanonicalTool(ctx, 'wallet.get_merchant_charge', {
      paymentCode,
    });
    expect(lookupPaid['status']).toBe('paid');
    expect(lookupPaid['paidAmountCents']).toBe(1_250);
    expect(lookupPaid['txHash']).toBe('a'.repeat(64));
    for (const entry of [codeChargeRes, lookupPaid]) {
      for (const key of ['payerCustomerId', 'payerAddress', 'metadata', 'merchantCustomerId'])
        expect(entry['charge']).not.toHaveProperty(key);
    }

    const staticPayDay1 = await ctx.store.payMerchantChargeAtomic({
      id: staticCharge.id,
      paidAmountCents: 800,
      payerCustomerId: 'cust_buyer_2',
      txHash: 'b'.repeat(64),
      nowIso: '2026-12-25T20:00:00.000Z',
    });
    const staticPayDay2 = await ctx.store.payMerchantChargeAtomic({
      id: staticCharge.id,
      paidAmountCents: 1_750,
      payerCustomerId: 'cust_buyer_3',
      txHash: 'c'.repeat(64),
      nowIso: '2026-12-26T14:00:00.000Z',
    });
    expect(staticPayDay1.ok).toBe(true);
    expect(staticPayDay2.ok).toBe(true);

    const fullReport = await executeCanonicalTool(ctx, 'wallet.merchant_sales_report', {});
    const sales = fullReport['sales'] as {
      totalCount: number;
      totalAmountCents: number;
      byBranch: Array<{
        branchId: string;
        count: number;
        totalAmountCents: number | null;
        mixedCurrencies: boolean;
        byCurrency: Record<string, number>;
      }>;
      byRegister: Array<{
        branchId: string;
        registerId: string;
        count: number;
        totalAmountCents: number | null;
        mixedCurrencies: boolean;
        byCurrency: Record<string, number>;
      }>;
    };
    const payouts = fullReport['payouts'] as Array<{
      settlementDayIso: string;
      currency: string;
      chargeCount: number;
      netPayoutCents: number;
    }>;

    expect(sales.totalCount).toBe(3);
    expect(sales.totalAmountCents).toBe(3_800);
    expect(sales.byBranch).toEqual([
      {
        branchId: 'suc_centro',
        count: 2,
        totalAmountCents: 2_550,
        mixedCurrencies: false,
        byCurrency: { USD: 2_550 },
      },
      {
        branchId: 'suc_norte',
        count: 1,
        totalAmountCents: 1_250,
        mixedCurrencies: false,
        byCurrency: { USD: 1_250 },
      },
    ]);
    expect(sales.byRegister).toEqual([
      {
        branchId: 'suc_centro',
        registerId: 'caja_02',
        count: 2,
        totalAmountCents: 2_550,
        mixedCurrencies: false,
        byCurrency: { USD: 2_550 },
      },
      {
        branchId: 'suc_norte',
        registerId: 'caja_01',
        count: 1,
        totalAmountCents: 1_250,
        mixedCurrencies: false,
        byCurrency: { USD: 1_250 },
      },
    ]);
    expect(payouts).toHaveLength(2);
    expect(payouts[0]).toMatchObject({
      settlementDayIso: '2026-12-26',
      currency: 'USD',
      chargeCount: 2,
      netPayoutCents: 3_000,
    });
    expect(payouts[1]).toMatchObject({
      settlementDayIso: '2026-12-25',
      currency: 'USD',
      chargeCount: 1,
      netPayoutCents: 800,
    });

    const branchFiltered = await executeCanonicalTool(ctx, 'wallet.merchant_sales_report', {
      branchId: 'suc_norte',
      registerId: 'caja_01',
    });
    expect((branchFiltered['sales'] as { totalAmountCents: number }).totalAmountCents).toBe(1_250);

    const refundRes = await executeCanonicalTool(ctx, 'wallet.cancel_or_refund_charge', {
      action: 'refund',
      chargeId: codeCharge.id,
      reason: 'Devolucion solicitada en caja',
    });
    expect(refundRes['action']).toBe('refund');
    expect(refundRes['requiresPasskey']).toBe(true);
    expect(staged).toHaveLength(1);
    expect(staged[0]?.actionType).toBe('wallet.merchant_refund');
    expect(staged[0]?.payload).toMatchObject({
      chargeId: codeCharge.id,
      originalTxHash: 'a'.repeat(64),
      recipientAddress: payCode.ok ? payCode.charge.payerAddress : null,
      requiresPasskey: true,
    });
    expect(staged[0]?.amountCents).toBe(1_250);
    expect((refundRes['charge'] as { status: string; refundApprovalId: string }).status).toBe(
      'refund_pending'
    );
    expect(
      (refundRes['charge'] as { status: string; refundApprovalId: string }).refundApprovalId
    ).toBe(staged[0]!.id);

    await expect(
      executeCanonicalTool(ctx, 'wallet.cancel_or_refund_charge', {
        action: 'refund',
        chargeId: codeCharge.id,
      })
    ).rejects.toMatchObject({ status: 409, code: 'INVALID_CHARGE_STATE' });

    const limited = () =>
      executeCanonicalTool(ctx, 'wallet.merchant_sales_report', {
        fromIso: '2026-12-26',
        toIso: '2026-12-26',
      });
    expect((await limited())['totals']).toEqual([
      {
        currency: 'USD',
        salesCount: 2,
        grossCents: 3000,
        refundCount: 0,
        refundCents: 0,
        netCents: 3000,
      },
    ]);
    const approval = await ctx.store.decideApproval({
      workspaceId: ctx.workspaceId,
      approvalId: staged[0]!.id,
      actorUserId: ctx.actorId,
      decision: 'approved',
      now: t0,
    });
    expect(approval?.status).toBe('approved');
    const completed = await ctx.store.completeMerchantChargeRefund(
      codeCharge.id,
      'd'.repeat(64),
      '2026-12-27T10:01:00.000Z'
    );
    expect(completed?.status).toBe('refunded');
    expect((await limited())['totals']).toMatchObject([{ netCents: 3000 }]);
    const next = await executeCanonicalTool(ctx, 'wallet.merchant_sales_report', {
      fromIso: '2026-12-27',
    });
    expect(next['totals']).toMatchObject([
      { currency: 'USD', salesCount: 0, refundCount: 1, netCents: -1250 },
    ]);
    expect(next['payouts']).toMatchObject([
      { settlementDayIso: '2026-12-27', netPayoutCents: -1250 },
    ]);
    await expect(
      executeCanonicalTool(ctx, 'wallet.merchant_sales_report', { fromIso: '2026-02-30' })
    ).rejects.toMatchObject({ status: 400 });
    const otherWorkspaceCtx: ToolExecutorContext = {
      ...ctx,
      workspaceId: 'ws_other_tenant',
    };
    expect(
      await executeCanonicalTool(otherWorkspaceCtx, 'wallet.get_merchant_charge', {
        chargeId: codeCharge.id,
      })
    ).toEqual({ found: false, chargeId: codeCharge.id });
    expect(
      await executeCanonicalTool(otherWorkspaceCtx, 'wallet.get_merchant_charge', {
        paymentCode,
      })
    ).toEqual({ found: false, paymentCode });
    await expect(
      executeCanonicalTool(otherWorkspaceCtx, 'wallet.cancel_or_refund_charge', {
        action: 'cancel',
        chargeId: codeCharge.id,
      })
    ).rejects.toMatchObject({ status: 404, code: 'CHARGE_NOT_FOUND' });
  });

  test('wallet.manage_merchant_automation opens a private wallet without writing a URL or signing key', async () => {
    const name = 'wallet.manage_merchant_automation';
    const { ctx } = await createBaseContext({
      capabilities: {
        merchantSettings: async () => ({ origin: 'https://wallet.example', active: 1, paused: 2 }),
      },
    });
    const open = { action: 'open_settings' };
    await expect(executeCanonicalTool(ctx, name, open)).rejects.toMatchObject({ status: 403 });
    const merchantAddress = Keypair.random().publicKey();
    await ctx.store.upsertCustomerWallet({
      customerId: ctx.actorId,
      workspaceId: ctx.workspaceId,
      whatsappUserId: '15550199000',
      displayName: 'Cafe Quito POS',
      stellarNetwork: 'stellar-testnet',
      stellarAddress: merchantAddress,
      stellarDeployed: true,
      arcNetwork: 'arc-testnet',
      arcAddress: '0x2222222222222222222222222222222222222222',
      arcDeployed: false,
      passkeyCredentialId: 'cred_pos_1',
      passkeyPublicKeySpki: 'spki_pos_1',
      passkeyRpId: 'pasillo.app',
      passkeyCounter: 1,
      holdings: [],
    });
    const handoff = await executeCanonicalTool(ctx, name, open);
    expect(handoff).toEqual({
      action: 'open_settings',
      section: 'webhooks',
      walletUrl: 'https://wallet.example/wallet/?view=webhooks',
      active: 1,
      paused: 2,
    });
    const links: ToolActionLink[] = [];
    expect(modelToolResult(name, handoff, links)).toEqual({
      action: 'open_settings',
      section: 'webhooks',
      active: 1,
      paused: 2,
      userAction: 'wallet',
    });
    expect(links).toEqual([
      { kind: 'wallet', url: 'https://wallet.example/wallet/?view=webhooks' },
    ]);
    for (const input of [
      { action: 'register_webhook', url: 'https://merchant.example/receive' },
      { ...open, notifyEmail: 'orders@example.com' },
      { ...open, signingSecret: 'never-accept' },
      { action: 'schedule_report' },
    ]) {
      await expect(executeCanonicalTool(ctx, name, input)).rejects.toMatchObject({ status: 400 });
    }
    await expect(
      executeCanonicalTool({ ...ctx, actorId: 'another', customerId: ctx.actorId }, name, open)
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      executeCanonicalTool({ ...ctx, capabilities: {} }, name, open)
    ).rejects.toMatchObject({ status: 503 });
    expect(await ctx.store.listMerchantReportSchedules(ctx.workspaceId)).toHaveLength(0);
    expect(await ctx.store.listMerchantWebhooks(ctx.workspaceId)).toHaveLength(0);
  });

  test('MoneyGram uses authenticated capabilities and local receipt status, with passkey staging only for owned signed instructions', async () => {
    const { ctx, staged } = await createBaseContext({ stellarNetwork: 'stellar-testnet' });
    const input = { kind: 'withdraw', amount: '10.50' };
    const tool = 'wallet.start_moneygram_ramp';
    await expect(executeCanonicalTool(ctx, tool, input)).rejects.toMatchObject({
      code: 'WALLET_NOT_LINKED',
    });
    const customerAddress = Keypair.random().publicKey();
    await ctx.store.upsertCustomerWallet({
      customerId: ctx.actorId,
      workspaceId: ctx.workspaceId,
      whatsappUserId: '15550199000',
      displayName: 'Test Customer',
      stellarNetwork: 'stellar-testnet',
      stellarAddress: customerAddress,
      stellarDeployed: true,
      arcNetwork: 'arc-testnet',
      arcAddress: '0x3333333333333333333333333333333333333333',
      arcDeployed: false,
      passkeyCredentialId: 'cred_mg_1',
      passkeyPublicKeySpki: 'spki_mg_1',
      passkeyRpId: 'pasillo.app',
      passkeyCounter: 1,
      holdings: [],
    });

    await expect(executeCanonicalTool(ctx, tool, input)).rejects.toMatchObject({
      code: 'PROVIDER_NOT_CONFIGURED',
      status: 503,
    });
    let count = 0;
    const ready: ToolExecutorContext = {
      ...ctx,
      capabilities: {
        startMoneyGramRamp: async (data) => {
          count++;
          expect(data).toMatchObject({
            ...input,
            customerId: ctx.actorId,
            workspaceId: ctx.workspaceId,
            network: 'stellar-testnet',
          });
          return ctx.store.saveAnchorSession({
            ...data,
            walletAddress: customerAddress,
            anchorDomain: 'extmgxanchor.moneygram.com',
            assetCode: 'USDC',
            amountCents: 1050,
            externalTxId: 'external-1',
            status: 'interactive_ready',
            interactiveUrl: 'https://extmgxanchor.moneygram.com/launch',
            expiresAt: new Date(Date.now() + 300000).toISOString(),
          });
        },
      },
    };
    await expect(
      executeCanonicalTool(ready, tool, { ...input, amount: '10.509' })
    ).rejects.toMatchObject({ code: 'INVALID_AMOUNT' });
    await expect(
      executeCanonicalTool(ready, tool, { ...input, authToken: 'user-provided' })
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      executeCanonicalTool({ ...ready, readOnly: true }, tool, input)
    ).rejects.toMatchObject({ status: 403 });
    const started = await executeCanonicalTool(ready, tool, input);
    expect(started).toMatchObject({
      mode: 'session',
      status: 'interactive_ready',
      transactionId: 'external-1',
      interactiveUrl: 'https://extmgxanchor.moneygram.com/launch',
    });
    const anchorSessionId = (started['anchorSession'] as { id: string }).id;
    const stage = 'wallet.stage_anchor_cashout';
    const native: ToolExecutorContext = {
      ...ready,
      capabilities: {
        ...ready.capabilities,
        contractLoginUrl: () => 'https://pasillo.app/wallet/?view=cash',
      },
    };
    const prior = count;
    for (const [name, params] of [
      [tool, input],
      [
        stage,
        {
          kind: 'withdraw',
          amountCents: 1050,
          currency: 'USD',
          anchorDomain: 'extmgxanchor.moneygram.com',
        },
      ],
    ] as const) {
      const handoff = await executeCanonicalTool(native, name, params);
      const actions: ToolActionLink[] = [];
      const visible = modelToolResult(name, handoff, actions);
      expect(visible).toMatchObject({
        status: 'authentication_required',
        userAction: 'ramp',
        amountCents: 1050,
        kind: 'withdraw',
      });
      expect(JSON.stringify(visible)).not.toContain('pasillo.app');
      expect(visible).not.toHaveProperty('transactionId');
      expect(visible).not.toHaveProperty('anchorSession');
      expect(actions).toEqual([
        {
          kind: 'ramp',
          url: 'https://pasillo.app/wallet/?view=cash#moneygram?kind=withdraw&amountCents=1050',
        },
      ]);
    }
    expect(count).toEqual(prior);
    await expect(
      executeCanonicalTool(
        { ...native, capabilities: { ...native.capabilities, contractLoginUrl: () => null } },
        tool,
        input
      )
    ).rejects.toMatchObject({ code: 'PROVIDER_NOT_CONFIGURED' });

    await expect(executeCanonicalTool(ready, stage, { anchorSessionId })).rejects.toMatchObject({
      status: 409,
    });
    expect(staged).toHaveLength(0);
    await ctx.store.updateAnchorSessionStatus(anchorSessionId, {
      expectedRevision: 0,
      status: 'pending_user_transfer_start',
      settlement: {
        providerStatus: 'pending_user_transfer_start',
        counterparty: Keypair.random().publicKey(),
      },
    });
    const status = await executeCanonicalTool(ready, tool, {
      transactionId: 'external-1',
      kind: 'withdraw',
    });
    expect(status).toMatchObject({ mode: 'status', status: 'pending_user_transfer_start' });
    expect(count).toBe(1);
    await expect(
      executeCanonicalTool(ready, stage, { anchorSessionId, amountCents: 1 })
    ).rejects.toMatchObject({ status: 409 });
    await expect(executeCanonicalTool(ready, stage, { anchorSessionId })).rejects.toMatchObject({
      code: 'APPROVAL_UNAVAILABLE',
    });
    const result = await executeCanonicalTool(
      {
        ...ready,
        capabilities: { ...ready.capabilities, createApprovalElicitation: issuePasskey },
      },
      stage,
      { anchorSessionId }
    );
    expect(result).toMatchObject({ elicitation: { ceremony: 'webauthn_passkey' } });
    expect(staged).toHaveLength(1);
    expect(result).toMatchObject({
      approval: {
        amountCents: 1050,
        status: 'pending',
        payload: { anchorSessionId, customerId: ctx.actorId },
      },
    });
    expect(JSON.stringify(result)).not.toContain(customerAddress);
    await ctx.store.updateAnchorSessionStatus(anchorSessionId, {
      expectedRevision: 1,
      status: 'pending_user_transfer_complete',
      stellarTxHash: 'ce'.repeat(32),
      settlement: {
        providerStatus: 'pending_user_transfer_complete',
        confirmedAt: new Date().toISOString(),
        sealedPickup: 'private-ciphertext',
      },
    });
    const pickupUrl = 'https://wallet.example/wallet/?view=cash';
    const pickup = await executeCanonicalTool(
      { ...ready, capabilities: { ...ready.capabilities, cashPickupUrl: pickupUrl } },
      tool,
      { transactionId: 'external-1', kind: 'withdraw' }
    );
    const links: ToolActionLink[] = [];
    const projection = modelToolResult(tool, pickup, links);
    expect(projection).toMatchObject({
      userAction: 'cash_pickup',
      status: 'pending_user_transfer_complete',
    });
    expect(JSON.stringify(projection)).not.toContain(pickupUrl);
    expect(JSON.stringify(pickup)).not.toContain('private-ciphertext');
    expect(links).toEqual([
      { kind: 'cash_pickup', url: pickupUrl + '#pickup?id=' + anchorSessionId },
    ]);
    const foreign = { ...ready, workspaceId: 'else' };
    await expect(executeCanonicalTool(foreign, stage, { anchorSessionId })).rejects.toMatchObject({
      code: 'WALLET_NOT_LINKED',
    });
    await expect(
      executeCanonicalTool(foreign, tool, { transactionId: 'external-1', kind: 'withdraw' })
    ).rejects.toMatchObject({ code: 'WALLET_NOT_LINKED' });
    expect(staged).toHaveLength(1);
  });

  test('wallet.treasury_read reads policy, rolls UTC caps, rejects deprecated/testnet-USDT0 routes, fails closed with 503 when unconfigured, delegates live quotes, and tracks D1 transfers', async () => {
    const { ctx } = await createBaseContext({
      now: () => new Date('2026-12-26T15:00:00.000Z'),
    });
    const auditsBefore = await ctx.store.listAuditEvents(ctx.workspaceId);

    const emptyStatus = await executeCanonicalTool(ctx, 'wallet.treasury_read', {});
    expect(emptyStatus['action']).toBe('status');
    expect(emptyStatus['configured']).toBe(false);
    expect(emptyStatus['policy']).toBeNull();
    expect(emptyStatus['recentTransfers']).toEqual([]);
    expect(emptyStatus['_meta']).toEqual({ ui: { resourceUri: TREASURY_PLAN_UI_RESOURCE_URI } });
    expect(
      (emptyStatus['railReadiness'] as Array<{ rail: string; ready: boolean }>).map((r) => r.rail)
    ).toEqual(['cctp', 'layerzero', 'axelar']);
    expect(emptyStatus['whatsappCard'] as string).toContain('*Treasury Status*');
    expect(emptyStatus['whatsappCard'] as string).not.toContain('**');
    expect(emptyStatus['whatsappCard'] as string).not.toContain('|');

    const destEvm = '0x1111111111111111111111111111111111111111';
    await expect(
      executeCanonicalTool(ctx, 'wallet.treasury_read', {
        action: 'quote',
        sourceChain: 'stellar-testnet',
        destinationChain: 'arc-testnet',
        asset: 'USDT0',
        destinationAddress: destEvm,
      })
    ).rejects.toMatchObject({ status: 400, code: 'DENY_LZ_USDT0_TESTNET_UNDEPLOYED' });

    await expect(
      executeCanonicalTool(ctx, 'wallet.treasury_read', {
        action: 'quote',
        sourceChain: 'arc-testnet',
        destinationChain: 'stellar-testnet',
        asset: 'USDC',
        preferredRail: 'layerzero',
        destinationAddress: Keypair.random().publicKey(),
      })
    ).rejects.toMatchObject({ status: 400, code: 'DENY_LZ_PATHWAY_DEPRECATED' });

    await expect(
      executeCanonicalTool(ctx, 'wallet.treasury_read', {
        action: 'quote',
        sourceChain: 'stellar-testnet',
        destinationChain: 'base-sepolia',
        asset: 'USDC',
        amountMinor: '100000000',
        destinationAddress: destEvm,
      })
    ).rejects.toMatchObject({ status: 503, code: 'PROVIDER_NOT_CONFIGURED' });

    await ctx.store.upsertTreasuryPolicy({
      expectedPolicyVersion: 0,
      workspaceId: ctx.workspaceId,
      customerId: ctx.actorId,
      environment: 'testnet',
      enabled: true,
      killSwitchEngaged: false,
      allowedRails: ['cctp'],
      allowedChains: ['stellar-testnet', 'base-sepolia'],
      allowedAssets: ['USDC'],
      allowedDestinations: [destEvm],
      maxSingleTransferUsdCents: 25_000,
      maxDailyVolumeUsdCents: 100_000,
      dailySpentUsdCents: 40_000,
      spentDayUtcIso: '2026-12-25',
      maxWeeklyVolumeUsdCents: 300_000,
      weeklySpentUsdCents: 90_000,
      spentWeekUtcIso: '2026-W52',
      updatedByUserId: ctx.actorId,
    });

    await expect(
      executeCanonicalTool(ctx, 'wallet.treasury_read', {
        action: 'quote',
        sourceChain: 'stellar-testnet',
        destinationChain: 'base-sepolia',
        asset: 'USDC',
        preferredRail: 'axelar',
        destinationAddress: destEvm,
      })
    ).rejects.toMatchObject({ status: 403, code: 'DENY_RAIL_NOT_ALLOWED' });

    const savedTransfer = await ctx.store.saveTreasuryTransfer({
      workspaceId: ctx.workspaceId,
      customerId: ctx.actorId,
      idempotencyKey: 'idem_trf_read_1',
      rail: 'cctp',
      status: 'attesting_or_verifying',
      sourceChain: 'stellar-testnet',
      destinationChain: 'base-sepolia',
      asset: 'USDC',
      sourceAddress: Keypair.random().publicKey(),
      destinationAddress: destEvm,
      amountSourceMinor: '100000000',
      expectedDestinationMinor: '10000000',
      amountUsdCents: 1_000,
      sourceTxHash: '0xabcdef1234567890',
      quote: {},
      preparedPayload: {},
      quoteExpiresAt: '2026-12-26T16:00:00.000Z',
    });

    const liveReadCtx: ToolExecutorContext = {
      ...ctx,
      capabilities: {
        resolveTreasuryRailReadiness: async ({ environment }) => [
          { rail: 'cctp', ready: true, reason: `Live Iris v2 active (${environment})` },
          { rail: 'layerzero', ready: false, reason: 'Testnet USDT0 undeployed' },
          { rail: 'axelar', ready: true, reason: 'Axelar testnet gas service ready' },
        ],
        quoteTreasuryTransfer: async (input) => ({
          quote: {
            quoteId: 'qt_cctp_001',
            selectedRail: 'cctp',
            mode: 'token_transfer',
            sourceChain: input.sourceChain,
            destinationChain: input.destinationChain,
            asset: input.asset,
            amountMinor: input.amountMinor ?? '100000000',
            amountUsdCents: 1_000,
            bridgeFeeUsdCents: 50,
            nativeGasFeeStroopsOrWei: '100000',
            estimatedSeconds: 20,
            policyDecision: { allowed: true, reasons: [] },
            expiresAt: '2026-12-26T15:10:00.000Z',
          },
        }),
        trackTreasuryTransfer: async ({ transferId }) => ({
          transfer: {
            id: transferId ?? savedTransfer.transferId,
            rail: 'cctp',
            status: 'completed',
            sourceChain: 'stellar-testnet',
            destinationChain: 'base-sepolia',
            asset: 'USDC',
            amountMinor: '100000000',
            sourceTxHash: '0xabcdef1234567890',
            destinationTxHash: '0x9999999999999999',
          },
        }),
      },
    };

    const configuredStatus = await executeCanonicalTool(liveReadCtx, 'wallet.treasury_read', {
      action: 'status',
      rail: 'cctp',
    });
    expect(configuredStatus['configured']).toBe(true);
    expect(configuredStatus['usage']).toEqual({
      dailySpentUsdCents: 0,
      dailyRemainingUsdCents: 100_000,
      weeklySpentUsdCents: 90_000,
      weeklyRemainingUsdCents: 210_000,
    });
    expect((configuredStatus['recentTransfers'] as unknown[]).length).toBe(1);
    expect(
      (configuredStatus['railReadiness'] as Array<{ rail: string; ready: boolean }>)[0]?.ready
    ).toBe(true);

    const liveQuote = await executeCanonicalTool(liveReadCtx, 'wallet.treasury_read', {
      action: 'quote',
      sourceChain: 'stellar-testnet',
      destinationChain: 'base-sepolia',
      asset: 'USDC',
      amountMinor: '100000000',
      destinationAddress: destEvm,
    });
    expect(liveQuote['action']).toBe('quote');
    expect(liveQuote['selectedRail']).toBe('cctp');
    expect((liveQuote['warnings'] as string[]).length).toBeGreaterThan(0);
    expect(liveQuote['_meta']).toEqual({ ui: { resourceUri: TREASURY_PLAN_UI_RESOURCE_URI } });
    expect(liveQuote['whatsappCard'] as string).toContain('*Treasury Transfer Quote*');
    expect(liveQuote['whatsappCard'] as string).not.toContain('**');

    const storedTrackById = await executeCanonicalTool(ctx, 'wallet.treasury_read', {
      action: 'track',
      transferId: savedTransfer.transferId,
    });
    expect(storedTrackById['liveTrackingAvailable']).toBe(false);
    expect((storedTrackById['transfer'] as { status: string }).status).toBe(
      'attesting_or_verifying'
    );

    const storedTrackByHash = await executeCanonicalTool(ctx, 'wallet.treasury_read', {
      action: 'track',
      sourceTxHash: '0xABCDEF1234567890',
    });
    expect((storedTrackByHash['transfer'] as { id: string }).id).toBe(savedTransfer.transferId);

    const liveTrack = await executeCanonicalTool(liveReadCtx, 'wallet.treasury_read', {
      action: 'track',
      transferId: savedTransfer.transferId,
    });
    expect(liveTrack['liveTrackingAvailable']).toBe(true);
    expect((liveTrack['transfer'] as { status: string }).status).toBe('completed');

    await expect(
      executeCanonicalTool(ctx, 'wallet.treasury_read', {
        action: 'track',
        transferId: 'trf_missing',
      })
    ).rejects.toMatchObject({ status: 404, code: 'TREASURY_TRANSFER_NOT_FOUND' });

    expect((await ctx.store.listAuditEvents(ctx.workspaceId)).length).toBe(auditsBefore.length);
  });

  test('wallet.stage_treasury enforces readOnly, immediate kill_switch, HITL policy loosening vs freeze, and fail-closed transfer staging', async () => {
    const { ctx, staged } = await createBaseContext({
      now: () => new Date('2026-12-26T15:00:00.000Z'),
    });
    const destEvm = '0x2222222222222222222222222222222222222222';

    await expect(
      executeCanonicalTool({ ...ctx, readOnly: true }, 'wallet.stage_treasury', {
        action: 'kill_switch',
      })
    ).rejects.toMatchObject({ status: 403, code: 'READ_ONLY_BLOCKED' });

    const initialPolicyStage = await executeCanonicalTool(ctx, 'wallet.stage_treasury', {
      action: 'policy',
      environment: 'testnet',
      enabled: true,
      allowedRails: ['cctp'],
      allowedChains: ['stellar-testnet', 'base-sepolia'],
      allowedAssets: ['USDC'],
      allowedDestinationAddresses: [destEvm],
      maxSingleTransferUsdCents: 10_000,
      maxDailyVolumeUsdCents: 50_000,
      maxWeeklyVolumeUsdCents: 150_000,
    });
    expect(initialPolicyStage['mode']).toBe('approval_staged');
    expect(initialPolicyStage['requiresPasskey']).toBe(true);
    expect(staged).toHaveLength(1);
    expect(staged[0]?.actionType).toBe('wallet.update_treasury_policy');
    expect(initialPolicyStage['whatsappCard'] as string).toContain('*Treasury Approval Staged*');
    expect(initialPolicyStage['whatsappCard'] as string).not.toContain('**');

    const firstKill = await executeCanonicalTool(ctx, 'wallet.stage_treasury', {
      action: 'kill_switch',
    });
    expect(firstKill['mode']).toBe('kill_switch_engaged');
    expect(firstKill['killSwitchEngaged']).toBe(true);
    expect((await ctx.store.getTreasuryPolicy(ctx.workspaceId))?.killSwitchEngaged).toBe(true);
    expect(firstKill['whatsappCard'] as string).toContain(
      '*Emergency Treasury Kill Switch Engaged*'
    );
    expect(firstKill['whatsappCard'] as string).not.toContain('**');

    await expect(
      executeCanonicalTool(ctx, 'wallet.stage_treasury', {
        action: 'transfer',
        idempotencyKey: 'idem_blocked_killed',
        sourceChain: 'stellar-testnet',
        destinationChain: 'base-sepolia',
        asset: 'USDC',
        destinationAddress: destEvm,
      })
    ).rejects.toMatchObject({ status: 403, code: 'DENY_KILL_SWITCH_ENGAGED' });

    await ctx.store.upsertTreasuryPolicy({
      expectedPolicyVersion: 1,
      workspaceId: ctx.workspaceId,
      customerId: ctx.actorId,
      environment: 'testnet',
      enabled: true,
      killSwitchEngaged: false,
      allowedRails: ['cctp'],
      allowedChains: ['stellar-testnet', 'base-sepolia'],
      allowedAssets: ['USDC'],
      allowedDestinations: [destEvm],
      maxSingleTransferUsdCents: 10_000,
      maxDailyVolumeUsdCents: 50_000,
      maxWeeklyVolumeUsdCents: 150_000,
      updatedByUserId: ctx.actorId,
    });

    const smuggledLoosenWithFreeze = await executeCanonicalTool(ctx, 'wallet.stage_treasury', {
      action: 'policy',
      killSwitchEngaged: true,
      maxDailyVolumeUsdCents: 500_000,
    });
    expect(smuggledLoosenWithFreeze['mode']).toBe('approval_staged');
    expect(smuggledLoosenWithFreeze['isLooseningChange']).toBe(true);
    expect((await ctx.store.getTreasuryPolicy(ctx.workspaceId))?.killSwitchEngaged).toBe(false);

    const immediateFreezeTighten = await executeCanonicalTool(ctx, 'wallet.stage_treasury', {
      action: 'policy',
      enabled: false,
      maxDailyVolumeUsdCents: 25_000,
    });
    expect(immediateFreezeTighten['mode']).toBe('kill_switch_engaged');
    expect((await ctx.store.getTreasuryPolicy(ctx.workspaceId))?.enabled).toBe(false);
    expect((await ctx.store.getTreasuryPolicy(ctx.workspaceId))?.maxDailyVolumeUsdCents).toBe(
      25_000
    );

    const reEnableStage = await executeCanonicalTool(ctx, 'wallet.stage_treasury', {
      action: 'policy',
      enabled: true,
    });
    expect(reEnableStage['mode']).toBe('approval_staged');
    expect(reEnableStage['isLooseningChange']).toBe(true);

    await ctx.store.upsertTreasuryPolicy({
      expectedPolicyVersion: 3,
      workspaceId: ctx.workspaceId,
      customerId: ctx.actorId,
      environment: 'testnet',
      enabled: true,
      killSwitchEngaged: false,
      allowedRails: ['cctp'],
      allowedChains: ['stellar-testnet', 'base-sepolia'],
      allowedAssets: ['USDC'],
      allowedDestinations: [destEvm],
      maxSingleTransferUsdCents: 10_000,
      maxDailyVolumeUsdCents: 50_000,
      maxWeeklyVolumeUsdCents: 150_000,
      updatedByUserId: ctx.actorId,
    });

    await expect(
      executeCanonicalTool(ctx, 'wallet.stage_treasury', {
        action: 'transfer',
        idempotencyKey: 'idem_usdt0_testnet',
        sourceChain: 'stellar-testnet',
        destinationChain: 'base-sepolia',
        asset: 'USDT0',
        destinationAddress: destEvm,
      })
    ).rejects.toMatchObject({ status: 403, code: 'DENY_ASSET_NOT_ALLOWED' });

    await expect(
      executeCanonicalTool(ctx, 'wallet.stage_treasury', {
        action: 'transfer',
        idempotencyKey: 'idem_no_provider',
        sourceChain: 'stellar-testnet',
        destinationChain: 'base-sepolia',
        asset: 'USDC',
        amountMinor: '50000000',
        destinationAddress: destEvm,
      })
    ).rejects.toMatchObject({ status: 503, code: 'PROVIDER_NOT_CONFIGURED' });

    const stagedApprovalFromBridge: PendingApprovalRecord = await ctx.store.stageApproval({
      workspaceId: ctx.workspaceId,
      createdByUserId: ctx.actorId,
      actionType: 'wallet.execute_treasury_transfer',
      summary: 'Bridge $50.00 USDC Stellar Testnet -> Base Sepolia via CCTP V2',
      amountCents: 5_000,
      currency: 'USD',
      payload: { transferId: 'trf_live_1' },
      sourceChannel: ctx.channel,
    });

    const capableCtx: ToolExecutorContext = {
      ...ctx,
      capabilities: {
        stageTreasuryTransfer: async (input) => ({
          transferId: 'trf_live_1',
          idempotencyKey: input.idempotencyKey,
          rail: 'cctp',
          approval: stagedApprovalFromBridge,
          requiresPasskey: true,
        }),
      },
    };

    const delegatedTransfer = await executeCanonicalTool(capableCtx, 'wallet.stage_treasury', {
      action: 'transfer',
      idempotencyKey: 'idem_live_stage_1',
      sourceChain: 'stellar-testnet',
      destinationChain: 'base-sepolia',
      asset: 'USDC',
      amountMinor: '50000000',
      amountUsdCents: 5_000,
      destinationAddress: destEvm,
    });
    expect(delegatedTransfer['action']).toBe('transfer');
    expect(delegatedTransfer['transferId']).toBe('trf_live_1');
    expect(delegatedTransfer['rail']).toBe('cctp');
    expect(delegatedTransfer['requiresPasskey']).toBe(true);
    expect(staged.some((a) => a.id === stagedApprovalFromBridge.id)).toBe(true);
    expect(delegatedTransfer['whatsappCard'] as string).toContain('*Treasury Approval Staged*');
    expect(delegatedTransfer['whatsappCard'] as string).not.toContain('**');

    const policyAfterStage = await ctx.store.getTreasuryPolicy(ctx.workspaceId);
    expect(policyAfterStage?.dailySpentUsdCents).toBe(0);
  });

  test('treasury-ui builders emit only existing UiSpec block types and Felix single-asterisk WhatsApp cards', () => {
    const allowedBlocks = new Set([
      'MetricGrid',
      'StatusTable',
      'AlertBanner',
      'ApprovalPreview',
      'TransferTimeline',
    ]);
    const assertValidSpec = (spec: TreasuryUiSpec): void => {
      expect(spec.version).toBe('1.0');
      expect(spec.blocks.length).toBeGreaterThan(0);
      for (const block of spec.blocks) {
        expect(allowedBlocks.has(block.type)).toBe(true);
      }
    };

    const samplePolicy = {
      environment: 'testnet' as const,
      enabled: true,
      killSwitchEngaged: false,
      allowedRails: ['cctp', 'axelar'] as const,
      allowedChains: ['stellar-testnet', 'base-sepolia'],
      allowedAssets: ['USDC'],
      maxSingleTransferUsdCents: 10_000,
      maxDailyVolumeUsdCents: 50_000,
      maxWeeklyVolumeUsdCents: 150_000,
      policyVersion: 2,
    };
    const sampleReadiness = [
      { rail: 'cctp' as const, ready: true, reason: 'CCTP V2 ready' },
      { rail: 'layerzero' as const, ready: false, reason: 'USDT0 testnet undeployed' },
      { rail: 'axelar' as const, ready: true, reason: 'Axelar ready' },
    ];
    const sampleTransfer = {
      id: 'trf_ui_1',
      rail: 'cctp' as const,
      status: 'attesting_or_verifying',
      sourceChain: 'stellar-testnet',
      destinationChain: 'base-sepolia',
      asset: 'USDC',
      amountMinor: '50000000',
      amountUsdCents: 5_000,
      sourceTxHash: '0x1234567890abcdef',
      createdAt: '2026-12-26T15:00:00.000Z',
    };

    assertValidSpec(
      buildTreasuryStatusUiSpec({
        policy: samplePolicy,
        usage: {
          dailySpentUsdCents: 5_000,
          dailyRemainingUsdCents: 45_000,
          weeklySpentUsdCents: 15_000,
          weeklyRemainingUsdCents: 135_000,
        },
        railReadiness: sampleReadiness,
        recentTransfers: [sampleTransfer],
      })
    );
    assertValidSpec(
      buildTreasuryQuoteUiSpec({
        quoteId: 'qt_ui_1',
        selectedRail: 'cctp',
        mode: 'token_transfer',
        sourceChain: 'stellar-testnet',
        destinationChain: 'base-sepolia',
        asset: 'USDC',
        amountMinor: '50000000',
        amountUsdCents: 5_000,
        bridgeFeeUsdCents: 25,
        estimatedSeconds: 30,
        policyDecision: { allowed: true, reasons: [] },
        warnings: ['Base Sepolia has asymmetric L1 finality.'],
      })
    );
    assertValidSpec(
      buildTreasuryApprovalUiSpec({
        approvalId: 'apr_ui_1',
        actionType: 'wallet.update_treasury_policy',
        summary: 'Raise daily cap to $1,000.00 USD',
        amountCents: 100_000,
        sourceChannel: 'mcp',
        status: 'pending',
        policyChanges: [
          {
            field: 'maxDailyVolumeUsdCents',
            previous: '$500.00 USD',
            next: '$1,000.00 USD',
            loosening: true,
          },
        ],
      })
    );
    assertValidSpec(
      buildTreasuryTrackUiSpec({
        transfer: sampleTransfer,
        liveTrackingAvailable: false,
      })
    );

    const cards = [
      formatTreasuryWhatsAppCard({
        kind: 'status',
        policy: samplePolicy,
        usage: {
          dailySpentUsdCents: 5_000,
          dailyRemainingUsdCents: 45_000,
          weeklySpentUsdCents: 15_000,
          weeklyRemainingUsdCents: 135_000,
        },
        railReadiness: sampleReadiness,
        recentTransfers: [sampleTransfer],
      }),
      formatTreasuryWhatsAppCard({
        kind: 'quote',
        quote: {
          selectedRail: 'cctp',
          sourceChain: 'stellar-testnet',
          destinationChain: 'base-sepolia',
          asset: 'USDC',
          amountUsdCents: 5_000,
          bridgeFeeUsdCents: 25,
          estimatedSeconds: 30,
          policyDecision: { allowed: true },
        },
      }),
      formatTreasuryWhatsAppCard({
        kind: 'track',
        transfer: sampleTransfer,
        liveTrackingAvailable: false,
      }),
      formatTreasuryWhatsAppCard({
        kind: 'approval',
        approvalId: 'apr_ui_1',
        actionType: 'wallet.execute_treasury_transfer',
        summary: 'Rebalance **50 USD** to Base',
        amountDisplay: '$50.00 USD',
        rail: 'cctp',
        sourceChain: 'stellar-testnet',
        destinationChain: 'base-sepolia',
        asset: 'USDC',
      }),
      formatTreasuryWhatsAppCard({
        kind: 'kill_switch',
        policy: { ...samplePolicy, killSwitchEngaged: true },
      }),
      formatTreasuryWhatsAppCard({
        kind: 'policy_frozen',
        policy: { ...samplePolicy, enabled: false },
      }),
    ];

    expect(cards[1]).toContain('$50.00 USD');
    expect(cards[2]).toContain('Waiting for delivery');
    expect(cards[3]).toContain('passkey');
    for (const card of cards) {
      expect(card).not.toMatch(
        /\b(?:Stellar|Base|Sepolia|USDC|CCTP|Axelar|LayerZero|WebAuthn|testnet|mainnet)\b|0x[0-9a-f]{12}|attesting_or_verifying/i
      );
      expect(card).toContain('*');
      expect(card).not.toContain('**');
      expect(card).not.toContain('|');
      expect(card).toContain('\n- ');
    }
  });
});
