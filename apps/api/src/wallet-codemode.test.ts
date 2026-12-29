import { recordProtocolCashflowEvent } from './cashflow';
import { renderSavedReceipt } from './receipts';
import { testMcpToken } from './testing/mcp-client';
import { permissionHash } from '@stellar-whatsapp/intelligence';
import { Keypair } from '@stellar/stellar-sdk';
import { expect, test } from 'bun:test';
import { executeCanonicalTool, type ToolExecutorContext } from '@stellar-whatsapp/intelligence';
import { createMemoryHarnessStore } from '@stellar-whatsapp/db';
import { createStellarWalletAdapter } from '@stellar-whatsapp/wallet-stellar';
import { createPasilloChannelHooks } from './pasillo-wiring';
import { savingsRpc } from './testing/savings-rpc';
import { signServiceRequest } from './service-auth';
import { createApiApp, type CreateApiAppDeps } from './app';

const domain = 'https://wallet.example';
const owner = {
  customerId: 'owner',
  workspaceId: 'ws_owner',
  whatsappUserId: '15550100001',
  displayName: 'Alex',
  stellarNetwork: 'stellar-testnet',
  stellarAddress: 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S',
  stellarDeployed: true,
  arcNetwork: 'arc-testnet',
  arcAddress: '',
  arcDeployed: false,
  passkeyCredentialId: 'cred',
  passkeyPublicKeySpki: 'spki',
  passkeyRpId: 'wallet.example',
  passkeyCounter: 0,
  holdings: [],
};

async function setup(deps: CreateApiAppDeps = {}, savingsVaults?: string) {
  const store = createMemoryHarnessStore();
  await store.upsertCustomerWallet(owner);
  const secret = crypto.randomUUID();
  const rpc = Object.assign(
    async (_input: RequestInfo | URL, init?: RequestInit) => {
      const rpcBody = JSON.parse(String(init?.body));
      if (rpcBody.method !== 'simulateTransaction') throw new Error('Unexpected network call');
      return Response.json({
        jsonrpc: '2.0',
        id: rpcBody.id,
        result: {
          latestLedger: 5_999_900,
          minResourceFee: '130000',
          results: [{ xdr: 'AAAAAQ==' }],
        },
      });
    },
    { preconnect: () => {} }
  );
  const app = createApiApp({
    store,
    hmacSecret: secret,
    approvalPublicUrl: domain,
    approvalRpId: 'wallet.example',
    liveRpc: false,
    stellarAdapter: createStellarWalletAdapter({
      fetchImpl: rpc,
      defaultSignatureExpirationLedger: 6000000,
    }),
    fetchImpl: rpc,
    ...deps,
  });
  const run = async (
    tool: string,
    args: Record<string, unknown>,
    options: { actorId?: string; workspaceId?: string; readOnly?: boolean } = {}
  ) => {
    const request = new Request(domain + '/internal/codemode/execute', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-workspace-id': options.workspaceId ?? owner.workspaceId,
        'x-actor-id': options.actorId ?? owner.customerId,
        'x-harness-scope': 'personal',
      },
      body: JSON.stringify({ tool, args, readOnly: options.readOnly ?? false }),
    });
    return app.fetch(await signServiceRequest(request, secret, new Date()), {
      HARNESS_HMAC_SECRET: secret,
      STELLAR_SAVINGS_VAULTS: savingsVaults,
    });
  };
  return { app, store, run };
}

for (const { toolset, tool, args } of [
  {
    toolset: 'wallet',
    tool: 'wallet.stage_session_delegation',
    args: { delegateLabel: 'Family', maxPerTxCents: 2500, maxDailyCents: 5000 },
  },
  {
    toolset: 'whatsapp',
    tool: 'whatsapp.stage_transfer',
    args: { action: 'request', amountCents: 1200, currency: 'USD' },
  },
] as const) {
  test(`${toolset}-only MCP discovery and staging offer review without granting approval reads`, async () => {
    const secret = crypto.randomUUID();
    const { app, store } = await setup({ authSessionSecret: secret });
    const bearer = await testMcpToken(
      store,
      {
        sub: owner.customerId,
        workspaceId: owner.workspaceId,
        scope: 'personal',
        readOnly: false,
        toolsets: [toolset],
      },
      secret
    );
    const rpc = async (method: string, params: Record<string, unknown>) => {
      const response = await app.request(domain + '/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + bearer.token },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      expect(response.status).toBe(200);
      return (await response.json()) as {
        error?: { code: number };
        result: {
          isError?: boolean;
          content: { text: string }[];
          _meta?: { ui: { resourceUri: string } };
        };
      };
    };
    const call = async (name: string, input: Record<string, unknown>) => {
      const { result } = await rpc('tools/call', { name, arguments: input });
      expect(result.isError).toBe(false);
      expect(JSON.stringify(result)).not.toContain('ui://pasillo/approval-preview');
      return result;
    };
    const search = await call('search', { query: '*', limit: 50 });
    const described = await call('describe', { tool });
    if (tool === 'wallet.stage_session_delegation')
      expect(described.content[0]!.text).not.toMatch(/guardian|signerKey/iu);
    const uri = JSON.parse(described.content[0]!.text).uiResourceUri;
    expect(uri).toBe('ui://pasillo/app');
    expect(JSON.parse(search.content[0]!.text).tools).toContainEqual(
      expect.objectContaining({ name: tool, uiResourceUri: uri })
    );
    expect((await rpc('resources/read', { uri })).error).toBeUndefined();
    expect(
      (await rpc('resources/read', { uri: 'ui://pasillo/approval-preview' })).error
    ).toBeDefined();
    const argsJson = JSON.stringify(args);
    const direct = await call('execute', { tool, argsJson });
    const batch = await call('execute', {
      code: `return await harness.call('${tool}', ${argsJson});`,
    });
    for (const result of [direct, batch]) {
      expect(result['_meta']).toMatchObject({
        ui: { resourceUri: uri },
        'pasillo.app/actions': [{ kind: 'passkey' }],
      });
      expect(result.content[0]!.text).not.toContain('/approve/');
    }
  });
}

test('signed Code Mode opens a real request authorization for the verified owner and does not debit funds', async () => {
  const { app, store, run } = await setup();
  const response = await run('whatsapp.stage_transfer', {
    action: 'request',
    recipientWaId: '+15550100002',
    currency: 'EUR',
    amountCents: 1275,
    memo: 'Tickets',
  });
  expect(response.status).toBe(200);
  const { data } = (await response.json()) as {
    data: { approval: { id: string }; elicitation: { url: string; intentId: string } };
  };
  expect(data.approval).toMatchObject({
    status: 'pending',
    actionType: 'wallet.payment_request',
    currency: 'EUR',
    amountCents: 1275,
  });
  const page = new URL(data.elicitation.url);
  expect(page.origin).toBe(domain);
  const challenge = await app.request(
    '/v1/approvals/' + data.elicitation.intentId + '/prepare' + page.search
  );
  expect(challenge.status).toBe(200);
  expect(await challenge.json()).toMatchObject({
    ok: true,
    sessionKind: 'payment_request',
    hasRegisteredPasskey: true,
  });
  const session = await store.getWalletApprovalForRequest(owner.customerId, data.approval.id);
  expect(session).toMatchObject({
    consumedAt: null,
    prepared: {
      payloadEncoding: 'local-action-json',
      actionMetadata: { mode: 'create', recipientHint: '15550100002', note: 'Tickets' },
    },
  });
});
test('a verified WhatsApp phone and a direct address both stage the selected recipient and keep reviews owner-bound', async () => {
  const { run, store } = await setup();
  const peer = {
    ...owner,
    workspaceId: 'ws_other',
    customerId: 'peer',
    whatsappUserId: '15550100002',
    stellarAddress: Keypair.random().publicKey(),
  };
  await store.upsertCustomerWallet(peer);
  const tool = 'whatsapp.stage_transfer';
  for (const destination of [
    { recipientWaId: '+' + peer.whatsappUserId },
    { destinationAddress: peer.stellarAddress },
  ]) {
    const args = { ...destination, action: 'send', currency: 'USD', amountCents: 1234 };
    expect((await run(tool, args, { workspaceId: 'ws_other' })).status).toBe(403);
    expect((await run(tool, args, { readOnly: true })).status).toBe(403);
    const response = await run(tool, args);
    expect(response.status).toBe(200);
    const { data } = (await response.json()) as {
      data: { approval: { id: string }; elicitation: { intentId: string } };
    };
    const session = await store.getWalletApprovalForRequest(owner.customerId, data.approval.id);
    expect(session).toMatchObject({
      consumedAt: null,
      sessionKind: 'transfer',
      intentId: data.elicitation.intentId,
      prepared: {
        intent: {
          customerId: owner.customerId,
          recipientAddress: peer.stellarAddress,
          amountMinor: '123400000',
          displayCurrency: 'USD',
        },
      },
    });
  }
  expect((await run(tool, { counterparty: 'Unresolved', amountCents: 111 })).status).toBe(400);
  expect(
    (
      await run(tool, {
        counterparty: '15550100004',
        recipientWaId: peer.whatsappUserId,
        amountCents: 111,
      })
    ).status
  ).toBe(400);
  expect(
    (
      await run(tool, {
        recipientWaId: peer.whatsappUserId,
        destinationAddress: owner.stellarAddress,
        amountCents: 111,
      })
    ).status
  ).toBe(400);
  expect((await run(tool, { recipientWaId: '15550100003', amountCents: 111 })).status).toBe(503);
  expect(await store.listPendingApprovals(owner.workspaceId, 'pending')).toHaveLength(2);
});
test('incoming payment requests, merchant codes and variable charges derive identity and price from the original record', async () => {
  let rate: number | null = 1.1;
  const { store, run } = await setup({
    fxService: {
      fetch: async (req) => {
        if (!rate) return new Response(null, { status: 503 });
        const payload = (await new Request(req).json()) as {
          fromAmount: string;
          fromAsset: string;
          toAsset: string;
        };
        return Response.json({
          ok: true,
          providerId: 'stellar-native-dex',
          stellarNativePath: {
            ok: true,
            network: 'stellar-testnet',
            sourceAsset: payload.fromAsset,
            destinationAsset: payload.toAsset,
            sourceAmount: payload.fromAmount,
            destinationAmount: String(Number(payload.fromAmount) * rate),
            effectiveRate: String(rate),
          },
        });
      },
    },
  });
  const peer = {
    ...owner,
    workspaceId: 'ws_peer',
    customerId: 'merchant',
    displayName: 'Shop',
    whatsappUserId: '15550100002',
    stellarAddress: 'CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4',
  };
  await store.upsertCustomerWallet(peer);
  const ends = new Date(Date.now() + 600000).toISOString();
  const link = await store.saveClaimablePaymentLink({
    kind: 'payment_request',
    workspaceId: peer.workspaceId,
    senderCustomerId: peer.customerId,
    claimCodeHash: 'req-private',
    recipientHint: owner.whatsappUserId,
    assetCode: 'EURC',
    currency: 'EUR',
    amountCents: 1900,
    expiresAt: ends,
    status: 'open',
  });
  const base = {
    workspaceId: peer.workspaceId,
    merchantCustomerId: peer.customerId,
    concept: 'Cake',
    stellarUri: 'unavailable',
    payUrl: domain,
    currency: 'EUR',
    metadata: { network: peer.stellarNetwork, destination: peer.stellarAddress },
  };
  const fixed = await store.createMerchantCharge({
    ...base,
    mode: 'payment_code',
    amountCents: 1900,
    paymentCode: '123456',
    paymentCodeExpiresAt: ends,
  });
  const open = await store.createMerchantCharge({ ...base, mode: 'static_qr', fixedAmount: false });
  const tool = 'whatsapp.stage_transfer';
  for (const item of [
    { action: 'pay_request', requestId: link.id },
    { action: 'pay_charge', chargeId: fixed.id },
    { action: 'pay_charge', paymentCode: fixed.paymentCode },
    { action: 'pay_charge', chargeId: open.id, amountCents: 1900 },
  ]) {
    const response = await run(tool, item);
    expect(response.status).toBe(200);
    const { data } = (await response.json()) as { data: { approval: { id: string } } };
    const authorization = await store.getWalletApprovalForRequest(
      owner.customerId,
      data.approval.id
    );
    expect(authorization).toMatchObject({
      prepared: {
        intent: {
          displayCurrency: 'EUR',
          displayAmountCents: 1900,
          recipientAddress: peer.stellarAddress,
        },
      },
      consumedAt: null,
    });
  }
  await store.updateCustomerWalletOnchainPolicy(owner.customerId, {
    dailyLimitCents: 2030,
    singleTxLimitCents: 2000,
  });
  expect(
    (await run(tool, { action: 'pay_charge', chargeId: open.id, amountCents: 1900 })).status
  ).toBe(403);
  rate = null;
  const missing = await run(tool, { action: 'pay_charge', chargeId: open.id, amountCents: 600 });
  expect(missing.status).toBe(503);
  expect(await missing.json()).toMatchObject({ error: { code: 'LIMIT_PRICING_UNAVAILABLE' } });
  expect((await run(tool, { action: 'pay_charge', chargeId: open.id })).status).toBe(400);
  expect(
    (await run(tool, { action: 'pay_charge', chargeId: fixed.id, amountCents: 1 })).status
  ).toBe(409);
  expect(
    (await run(tool, { action: 'pay_request', requestId: link.id, amountCents: 1 })).status
  ).toBe(400);
  await store.updateClaimablePaymentLinkStatus(link.id, {
    status: 'cancelled',
    expectedStatus: 'open',
  });
  expect((await run(tool, { action: 'pay_request', requestId: link.id })).status).toBe(409);
});
test('FX staging requires a supported pair and owner authorization. Alerts listen to signed rate events only', async () => {
  const { run, store } = await setup();
  const tool = 'whatsapp.stage_fx_convert';
  const request = { fromCurrency: 'USD', toCurrency: 'EUR', amountCents: 4500 };
  expect((await run(tool, request)).status).toBe(503);
  expect((await run(tool, { ...request, fromCurrency: 'EUR', toCurrency: 'USD' })).status).toBe(
    400
  );
  expect(await store.listPendingApprovals(owner.workspaceId, 'pending')).toHaveLength(0);
  const ctx: ToolExecutorContext = {
    store,
    workspaceId: owner.workspaceId,
    actorId: owner.customerId,
    scope: 'personal',
    channel: 'mcp',
    readOnly: false,
    capabilities: {
      resolveFxAlerts: async () => ({ pairs: [pair], manageUrl: domain + '/wallet/?view=alerts' }),
      swapPairs: async () => [
        { fromCurrency: 'USD', toCurrency: 'EUR', toAsset: 'EURAU', issuer: 'AllUnity' },
      ],
      createApprovalElicitation: async () => {
        throw new Error('Provider offline');
      },
    },
  };
  const pair = { fromCurrency: 'USD', toCurrency: 'EUR' };
  const alert = { ...pair, action: 'alert', rateMicros: 925000, direction: 'above' };
  expect((await run(tool, alert)).status).toBe(503);
  const draft = await executeCanonicalTool(ctx, tool, alert);
  expect(draft).toMatchObject({
    alert: {
      status: 'confirmation_required',
      reviewUrl: expect.stringContaining('/wallet/?view=alerts#alert?'),
    },
  });
  expect(JSON.stringify(draft)).not.toContain(owner.whatsappUserId);
  expect(await store.listFxRateAlerts()).toHaveLength(0);
  const { id } = await store.createFxRateAlert({
    customerId: owner.customerId,
    workspaceId: owner.workspaceId,
    whatsappUserId: owner.whatsappUserId,
    baseCurrency: pair.fromCurrency,
    quoteCurrency: pair.toCurrency,
    direction: 'above',
    targetRateMicros: alert.rateMicros,
  });
  const tools = await executeCanonicalTool({ ...ctx, readOnly: true }, 'whatsapp.get_wallet', {
    view: 'tools',
  });
  expect(tools).toMatchObject({ alertPairs: [pair], alerts: [{ id, status: 'unavailable' }] });
  await expect(
    executeCanonicalTool({ ...ctx, readOnly: true }, tool, { action: 'cancel_alert', id })
  ).rejects.toMatchObject({ code: 'READ_ONLY_BLOCKED' });
  await executeCanonicalTool(ctx, tool, { action: 'cancel_alert', id });
  expect(
    await store.listFxRateAlerts({ customerId: owner.customerId, status: 'active' })
  ).toHaveLength(0);
  await expect(
    executeCanonicalTool(ctx, tool, { ...request, toAsset: 'EURC' })
  ).rejects.toMatchObject({ code: 'PROVIDER_NOT_CONFIGURED' });
  await expect(executeCanonicalTool(ctx, tool, request)).rejects.toThrow();
  expect(await store.listPendingApprovals(owner.workspaceId, 'pending')).toHaveLength(0);
});
test('if the passkey service cannot prepare a refund the merchant can safely retry', async () => {
  const { store, run } = await setup({
    approvalService: { fetch: async () => Response.json({ ok: false }, { status: 503 }) },
  });
  const charge = await store.createMerchantCharge({
    workspaceId: owner.workspaceId,
    merchantCustomerId: owner.customerId,
    mode: 'dynamic_qr',
    concept: 'Receipt',
    amountCents: 1000,
    stellarUri: 'none',
    payUrl: domain,
    currency: 'USD',
    metadata: { network: owner.stellarNetwork, destination: owner.stellarAddress },
  });
  await store.payMerchantChargeAtomic({
    id: charge.id,
    paidAmountCents: 1000,
    payerAddress: Keypair.random().publicKey(),
    txHash: 'a'.repeat(64),
    nowIso: new Date().toISOString(),
  });
  const failed = await run('wallet.cancel_or_refund_charge', {
    action: 'refund',
    chargeId: charge.id,
  });
  expect(failed.status).toBe(503);
  expect(await store.getMerchantCharge(charge.id)).toMatchObject({
    status: 'paid',
    refundApprovalId: null,
    paidAmountCents: 1000,
  });
  expect(await store.listPendingApprovals(owner.workspaceId, 'pending')).toHaveLength(0);
});
test('Code Mode and the signed stage route cannot grant guardian control', async () => {
  const secret = crypto.randomUUID();
  const { app, store } = await setup({ hmacSecret: secret });
  const signerKey = Keypair.random().publicKey();
  for (const [path, body] of [
    [
      '/internal/codemode/execute',
      {
        tool: 'wallet.stage_session_delegation',
        args: { action: 'guardian', label: 'Partner', signerKey },
      },
    ],
    [
      '/v1/approvals/stage',
      {
        actionType: 'wallet.add_guardian',
        summary: 'Partner',
        amountCents: 0,
        payload: { guardianLabel: 'Partner', signerKey },
      },
    ],
  ] as const) {
    const request = new Request(domain + path, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-workspace-id': owner.workspaceId,
        'x-actor-id': owner.customerId,
        'x-harness-scope': 'personal',
      },
      body: JSON.stringify(body),
    });
    const response = await app.fetch(await signServiceRequest(request, secret, new Date()), {
      HARNESS_HMAC_SECRET: secret,
    });
    expect(response.status).toBe(path === '/v1/approvals/stage' ? 503 : 400);
  }
  expect(await store.listPendingApprovals(owner.workspaceId)).toEqual([]);
  expect(await store.listWalletGuardians(owner.customerId)).toEqual([]);
});

test('owner permissions are bounded preparations. Invalid scopes do not create approvals. Revocation is scoped to the owner.', async () => {
  const { run, store } = await setup();
  const tool = 'wallet.stage_session_delegation';
  const common = { delegateLabel: 'Family', maxPerTxCents: 2500, maxDailyCents: 5000 };
  for (const args of [
    { ...common, allowedActions: ['sign'] },
    { ...common, maxPerTxCents: 5001 },
    { ...common, allowedActions: [] },
    { ...common, allowedRecipients: ['someone'] },
    { ...common, allowedActions: ['fx_convert'], allowedRecipients: ['+15550100002'] },
    { ...common, allowedRecipients: ['+15550100002', '15550100002'] },
    { ...common, delegateLabel: '\u202eOther' },
    { ...common, delegatePublicKey: 'untrusted' },
    { action: 'policy', dailyLimitCents: 1000, singleTxLimitCents: 1200 },
    { action: 'guardian', label: 'Partner', signerKey: 'not-a-public-key' },
  ]) {
    expect((await run(tool, args)).status).toBe(400);
  }
  expect(await store.listSessionDelegations(owner.customerId)).toHaveLength(0);
  const staged = await run(tool, common);
  expect(staged.status).toBe(200);
  const { data } = (await staged.json()) as {
    data: { delegationId: string; approval: { id: string } };
  };
  expect(JSON.stringify(data)).not.toContain('delegatePublicKey');
  expect(await store.getSessionDelegation(data.delegationId)).toMatchObject({
    scopeKind: 'remittance',
    status: 'staged',
    delegatePublicKey: owner.passkeyPublicKeySpki,
  });
  expect(await store.getWalletApprovalForRequest(owner.customerId, data.approval.id)).toMatchObject(
    { sessionKind: 'session_delegation', consumedAt: null }
  );
  const revoke = { action: 'revoke', id: data.delegationId };
  expect((await run(tool, revoke, { workspaceId: 'other' })).status).toBe(403);
  expect((await run(tool, revoke)).status).toBe(200);
  expect(await store.getSessionDelegation(data.delegationId)).toMatchObject({ status: 'revoked' });
  expect((await run(tool, revoke)).status).toBe(409);
});
test('Code Mode values real shares and asks the passkey to withdraw exactly those shares', async () => {
  const vaultId = 'defindex-usdc-testnet';
  const values = { shares: 300_000_000n, underlying: 350_000_000n, liquid: 240_000_000n };
  const fetchImpl = savingsRpc(values);
  const authSessionSecret = crypto.randomUUID();
  const { store, run, app } = await setup(
    {
      authSessionSecret,
      liveRpc: true,
      fetchImpl,
      stellarAdapter: createStellarWalletAdapter({
        fetchImpl,
        defaultSignatureExpirationLedger: 6_000_000,
      }),
    },
    vaultId
  );
  const insights = await run(
    'wallet.get_spending_and_savings',
    { focus: 'savings', locale: 'en' },
    { readOnly: true }
  );
  expect(await insights.json()).toMatchObject({
    data: {
      balanceStatus: 'live',
      netWorthCents: 5900,
      liquidBalanceCents: 2400,
      savingsBalanceCents: 3500,
    },
  });
  const bearer = await testMcpToken(
    store,
    {
      sub: owner.customerId,
      workspaceId: owner.workspaceId,
      scope: 'personal',
      readOnly: true,
      toolsets: ['wallet'],
    },
    authSessionSecret
  );
  const resource = await app.request(
    domain + '/mcp',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + bearer.token },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'resources/read',
        params: { uri: 'ui://pasillo/wallet-insights?focus=savings&locale=en' },
      }),
    },
    { STELLAR_SAVINGS_VAULTS: vaultId }
  );
  expect(resource.status).toBe(200);
  const card = ((await resource.json()) as { result: { contents: { text: string }[] } }).result
    .contents[0]!.text;
  expect(card).toContain('data-block-type="WalletInsightsCard"');
  expect(card).toContain('$35.00');
  expect(card).toContain('$24.00');
  expect(card).not.toContain('APY');
  const tools = await run('whatsapp.get_wallet', { view: 'tools' }, { readOnly: true });
  expect(await tools.json()).toMatchObject({
    data: { vaults: [{ id: vaultId, name: 'DeFindex', currency: 'USD', balanceCents: 3500 }] },
  });
  const request = { action: 'withdraw', vaultId, amountCents: 3500 };
  expect((await run('whatsapp.stage_transfer', { ...request, amountCents: 3501 })).status).toBe(
    422
  );
  expect(await store.listPendingApprovals(owner.workspaceId, 'pending')).toHaveLength(0);
  const response = await run('whatsapp.stage_transfer', request);
  const result = (await response.json()) as { data: { approval: { id: string } } };
  expect(result).toMatchObject({
    data: { approval: { actionType: 'wallet.yield_withdraw', amountCents: 3500 } },
  });
  const session = await store.getWalletApprovalForRequest(
    owner.customerId,
    result.data.approval.id
  );
  expect(session).toMatchObject({
    sessionKind: 'yield_withdraw',
    prepared: { intent: { amountMinor: '350000000' } },
    steps: [{ args: { amountStroops: '300000000', minAmountStroops: '350000000' } }],
  });
  expect(JSON.stringify(session)).not.toContain('apyBps');
  const hooks = createPasilloChannelHooks({
    store,
    savingsVaults: vaultId,
    fetchImpl,
    stellarAdapter: createStellarWalletAdapter({
      fetchImpl,
      defaultSignatureExpirationLedger: 6_000_000,
    }),
    approvalPublicUrl: domain,
    secret: authSessionSecret,
    now: () => new Date(),
    approvalService: {
      fetch: async () => {
        throw new Error('Existing approvals must not be staged twice.');
      },
    },
  });
  const approval = await store.getPendingApproval(result.data.approval.id);
  const reopen = () =>
    hooks.mintPasskeyApprovalCard!({
      approval: approval!,
      userId: owner.customerId,
      customerId: owner.customerId,
      channel: 'whatsapp',
      threadId: owner.whatsappUserId,
      locale: 'en',
    });
  const reopened = await reopen();
  expect(reopened?.intentId).toBe(session?.intentId);
  expect(reopened?.card.title).toBe('Confirm savings withdrawal');
  expect(reopened?.card.body).toContain('$35.00');
  values.underlying = 200_000_000n;
  expect(await reopen()).toBeNull();
});

test('savings and active requests come from the verified wallet. Invalid withdrawals, guesses and amountless quotes fail closed.', async () => {
  const { run, store } = await setup();
  const req = await store.saveClaimablePaymentLink({
    kind: 'payment_request',
    workspaceId: owner.workspaceId,
    senderCustomerId: owner.customerId,
    claimCodeHash: 'hidden-request-hash',
    assetCode: 'USDC',
    currency: 'USD',
    amountCents: 450,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    status: 'open',
  });
  const result = await run('whatsapp.get_wallet', { view: 'tools' }, { readOnly: true });
  expect(result.status).toBe(200);
  const { data } = (await result.json()) as {
    data: { vaults: { id: string }[]; requests: { id: string }[] };
  };
  expect(data.requests).toMatchObject([{ id: req.id, amountCents: 450 }]);
  expect(JSON.stringify(data)).not.toContain(req.claimCodeHash);
  expect(data.vaults).toEqual([]);
  const tool = 'whatsapp.stage_transfer';
  expect(
    (await run(tool, { action: 'withdraw', vaultId: 'defindex-usdc-testnet', amountCents: 1 }))
      .status
  ).toBe(503);
  expect((await run(tool, { action: 'deposit', vaultId: 'invented', amountCents: 1 })).status).toBe(
    503
  );
  expect(
    (await run('wallet.quote_stellar_fx', { sourceAsset: 'USDC', destinationAsset: 'EURC' })).status
  ).toBe(400);
  const cancel = { action: 'cancel_request', requestId: req.id };
  expect((await run(tool, cancel)).status).toBe(200);
  expect((await store.getClaimablePaymentLink(req.id))?.status).toBe('cancelled');
  expect((await run(tool, cancel)).status).toBe(409);
  expect(await store.listPendingApprovals(owner.workspaceId, 'pending')).toHaveLength(0);
});
test('saved WhatsApp contacts are resolved only when unique for this owner and consistent with explicit recipients', async () => {
  const { store } = await setup();
  const first = crypto.randomUUID();
  const second = crypto.randomUUID();
  const contacts = [{ id: first, name: 'Luz María', phone: '+15550100002' }];
  const ctx: ToolExecutorContext = {
    store,
    workspaceId: owner.workspaceId,
    actorId: owner.customerId,
    scope: 'personal',
    channel: 'whatsapp',
    readOnly: false,
    capabilities: {
      paymentContacts: async (wallet) => {
        expect(wallet.customerId).toBe(owner.customerId);
        return contacts;
      },
      createApprovalElicitation: async ({ approval }) => ({
        mode: 'url',
        ceremony: 'webauthn_passkey',
        intentId: approval.id,
        expiresAt: approval.expiresAt,
        url: domain + '/approve/' + approval.id,
      }),
    },
  };
  const send = (args: Record<string, unknown>) =>
    executeCanonicalTool(ctx, 'whatsapp.stage_transfer', {
      amountCents: 1450,
      counterparty: 'luz   maría',
      ...args,
    });
  expect(await send({})).toMatchObject({
    approval: { payload: { recipientPhone: '15550100002', recipientDisplayName: 'Luz María' } },
  });
  await expect(send({ recipientWaId: '15550100003' })).rejects.toMatchObject({
    code: 'CONTACT_MISMATCH',
  });
  await expect(send({ destinationAddress: Keypair.random().publicKey() })).rejects.toMatchObject({
    code: 'CONTACT_MISMATCH',
  });
  await expect(send({ recipientDisplayName: 'Fake Label' })).rejects.toMatchObject({
    code: 'RECIPIENT_AMBIGUOUS',
  });
  contacts.push({ id: second, name: 'Luz María', phone: '+15550100004' });
  const find = (args: Record<string, unknown>, scope: ToolExecutorContext['scope'] = 'personal') =>
    executeCanonicalTool({ ...ctx, scope, readOnly: true }, 'whatsapp.get_wallet', {
      view: 'contacts',
      ...args,
    });
  const found = await find({ query: 'Luz' });
  expect(found).toMatchObject({
    contacts: [
      { contactId: first, name: 'Luz María', last4: '0002' },
      { contactId: second, name: 'Luz María', last4: '0004' },
    ],
  });
  expect(JSON.stringify(found)).not.toContain('155501');
  expect(JSON.stringify(await find({ query: '0002' }))).not.toContain(second);
  await expect(find({ network: 'stellar-testnet' })).rejects.toMatchObject({
    code: 'INVALID_ARGS',
  });
  await expect(find({}, 'workspace')).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(send({})).rejects.toMatchObject({ code: 'RECIPIENT_AMBIGUOUS' });
  const byId = (fields: Record<string, unknown>) =>
    executeCanonicalTool(ctx, 'whatsapp.stage_transfer', {
      contactId: second,
      amountCents: 400,
      currency: 'USD',
      ...fields,
    });
  await expect(byId({ recipientWaId: '15550100002' })).rejects.toMatchObject({
    code: 'RECIPIENT_AMBIGUOUS',
  });
  expect(await byId({})).toMatchObject({
    approval: { payload: { recipientPhone: '15550100004', recipientDisplayName: 'Luz María' } },
  });
  expect(await byId({ action: 'request' })).toMatchObject({
    approval: { payload: { payerWaId: '15550100004' } },
  });
  expect(await byId({ action: 'link' })).toMatchObject({
    approval: { payload: { recipientPhone: '15550100004' } },
  });
  contacts.pop();
  await expect(byId({})).rejects.toMatchObject({ code: 'CONTACT_NOT_FOUND' });
  expect(await store.listPendingApprovals(owner.workspaceId, 'pending')).toHaveLength(4);
});

test('part of a saved name finds one person, and two people become a question that names both', async () => {
  const { store } = await setup();
  const contacts = [{ id: crypto.randomUUID(), name: 'Maya López', phone: '+15550100002' }];
  const sofia = Keypair.random().publicKey();
  const remembered = (alias: string, displayName: string, stellarAddress: string) => ({
    id: 'memory_' + alias,
    content: `wp_slot contact:${alias.toLowerCase()} :: ${JSON.stringify({ alias, displayName, stellarAddress })}`,
    updatedAt: '2026-07-16T12:00:00.000Z',
    isOwnerCorrection: true,
  });
  const memories = [
    remembered('Ana', 'Ana Ruiz', Keypair.random().publicKey()),
    remembered('Sofi', 'Sofía Vega', sofia),
  ];
  const ctx: ToolExecutorContext = {
    store,
    workspaceId: owner.workspaceId,
    actorId: owner.customerId,
    scope: 'personal',
    channel: 'whatsapp',
    readOnly: false,
    personalWalletStore: {
      userId: owner.customerId,
      listActiveRecords: async () => memories,
      upsertSlotRecord: async () => {
        throw new Error('unused');
      },
      deleteRecord: async () => false,
    },
    capabilities: {
      paymentContacts: async () => contacts,
      createApprovalElicitation: async ({ approval }) => ({
        mode: 'url',
        ceremony: 'webauthn_passkey',
        intentId: approval.id,
        expiresAt: approval.expiresAt,
        url: domain + '/approve/' + approval.id,
      }),
    },
  };
  const send = (counterparty: string, args: Record<string, unknown> = {}) =>
    executeCanonicalTool(ctx, 'whatsapp.stage_transfer', {
      amountCents: 100,
      counterparty,
      ...args,
    });
  const maya = {
    approval: { payload: { recipientPhone: '15550100002', recipientDisplayName: 'Maya López' } },
  };
  for (const name of ['Maya', 'maya lopez', 'LÓPEZ', 'López, Maya'])
    expect(await send(name), name).toMatchObject(maya);
  expect(await send('Maya', { recipientDisplayName: 'Maya López' })).toMatchObject(maya);
  expect(await send('Maya', { recipientWaId: '15550100002' })).toMatchObject(maya);
  for (const [name, recipientWaId] of [['Maya', '15550100099'], ['+1 (555) 010-0099']])
    expect(await send(name!, recipientWaId ? { recipientWaId } : {}), name).toMatchObject({
      approval: { payload: { recipientPhone: '15550100099', recipientDisplayName: '••••0099' } },
    });
  expect(await send('Sofia')).toMatchObject({
    approval: { payload: { recipientAddress: sofia, recipientDisplayName: 'Sofía Vega' } },
  });
  for (const name of ['May', 'Maya Pérez', 'Mariana', 'Ana Paz'])
    await expect(send(name), name).rejects.toMatchObject({ code: 'RECIPIENT_REQUIRED' });
  const prepared = (await store.listPendingApprovals(owner.workspaceId, 'pending')).length;

  contacts.push(
    { id: crypto.randomUUID(), name: 'Maya Pérez', phone: '+15550100004' },
    { id: crypto.randomUUID(), name: 'Sofía Paz', phone: '+15550100005' }
  );
  const question = (name: string) =>
    send(name).then(
      () => 'nobody was asked',
      (error: { code: string; message: string }) => error.code + ' ' + error.message
    );
  const which = await question('Maya');
  expect(which).toStartWith('RECIPIENT_AMBIGUOUS');
  expect(which).toContain('Maya López (ending 0002)');
  expect(which).toContain('Maya Pérez (ending 0004)');
  expect(which).not.toContain('15550100');
  expect(await question('Sofía')).toMatch(/Sofía Paz \(ending 0005\).*Sofía Vega/);
  expect(await store.listPendingApprovals(owner.workspaceId, 'pending')).toHaveLength(prepared);
  expect(await send('Maya Perez')).toMatchObject({
    approval: { payload: { recipientPhone: '15550100004' } },
  });
  memories.push({
    id: 'memory_blocked',
    content: 'wp_slot block:maya_perez :: ' + JSON.stringify({ term: 'maya perez' }),
    updatedAt: '2026-07-16T12:00:00.000Z',
    isOwnerCorrection: true,
  });
  expect(await send('Pérez')).toMatchObject({ blocked: true });
  expect(
    await executeCanonicalTool({ ...ctx, readOnly: true }, 'whatsapp.get_wallet', {
      view: 'contacts',
      query: 'perez',
    })
  ).toMatchObject({ contacts: [{ name: 'Maya Pérez' }] });
});

test('a named limit applies to WhatsApp drafts and never authorizes a payment by itself', async () => {
  const { run, store } = await setup();
  const peer = {
    ...owner,
    workspaceId: 'ws_peer',
    customerId: 'peer',
    whatsappUserId: '15550100002',
    stellarAddress: Keypair.random().publicKey(),
  };
  await store.upsertCustomerWallet(peer);
  const scope = await run('wallet.stage_session_delegation', {
    delegateLabel: 'Family',
    allowedRecipients: [peer.whatsappUserId],
    maxPerTxCents: 2500,
    maxDailyCents: 3500,
    recurrence: 'daily',
  });
  const {
    data: { delegationId },
  } = (await scope.json()) as { data: { delegationId: string } };
  const row = await store.getSessionDelegation(delegationId);
  expect(row?.allowedCorridors).toEqual(['+' + peer.whatsappUserId]);
  const draft = (extra: Record<string, unknown> = {}) =>
    run('whatsapp.stage_transfer', {
      delegationId,
      recipientWaId: peer.whatsappUserId,
      currency: 'USD',
      amountCents: 2200,
      ...extra,
    });
  expect((await draft()).status).toBe(409);
  await store.updateSessionDelegation(delegationId, {
    expectedStatus: 'staged',
    status: 'active',
    termsHash: await permissionHash((await store.getCustomerWallet(owner.customerId))!, row!),
  });
  expect(
    (await draft({ recipientWaId: undefined, destinationAddress: peer.stellarAddress })).status
  ).toBe(409);
  expect((await draft({ amountCents: 2501 })).status).toBe(409);
  expect((await store.getSessionDelegation(delegationId))?.spentTodayCents).toBe(0);
  const result = await draft();
  expect(result.status).toBe(200);
  const {
    data: { approval },
  } = (await result.json()) as { data: { approval: { id: string; status: string } } };
  expect(approval.status).toBe('pending');
  expect(
    (await store.getWalletApprovalForRequest(owner.customerId, approval.id))?.consumedAt
  ).toBeNull();
  expect((await draft()).status).toBe(409);
  const limits = await run(
    'wallet.list_session_delegations',
    { status: 'active' },
    { readOnly: true }
  );
  expect(await limits.json()).toMatchObject({
    data: {
      delegations: [
        { id: delegationId, recurrence: 'daily', spentTodayCents: 2200, availableCents: 1300 },
      ],
    },
  });
  expect(
    (await run('wallet.stage_session_delegation', { action: 'revoke', id: delegationId })).status
  ).toBe(200);
  expect((await draft({ amountCents: 100 })).status).toBe(409);
});
test('the status tool follows a transfer from authorization to collection, reversal, and return without exposing the claim secret', async () => {
  const { run, store } = await setup();
  const { workspaceId, customerId } = owner;
  const now = Date.now();
  const approval = await store.stageApproval({
    workspaceId,
    createdByUserId: customerId,
    actionType: 'wallet.claimable_payment_link',
    summary: 'Family',
    amountCents: 2500,
    currency: 'USD',
    sourceChannel: 'whatsapp',
    payload: {},
  });
  const status = async (args: Record<string, string>) => {
    const result = await run('wallet.get_transfer_status', args, { readOnly: true });
    expect(result.status).toBe(200);
    const { data } = (await result.json()) as { data: Record<string, unknown> };
    expect(JSON.stringify(data)).not.toMatch(
      /private|code=|claimCodeHash|recipientHint|tokenHash|passkeyPublicKeySpki/
    );
    return data;
  };
  const ref = { approvalId: approval.id };
  expect(await status(ref)).toMatchObject({ found: true, status: 'staged' });
  const common = {
    workspaceId,
    senderCustomerId: customerId,
    kind: 'claimable_link',
    claimCodeHash: 'link-private',
    assetCode: 'USDC',
    currency: 'USD',
    amountCents: 2500,
    status: 'funded',
    txHash: 'd'.repeat(64),
    expiresAt: new Date(now + 60_000).toISOString(),
  };
  const link = await store.saveClaimablePaymentLink(common);
  const session = await store.saveWalletApprovalSession({
    channelThreadId: null,
    locale: null,
    intentId: 'wint_test_link',
    approvalId: approval.id,
    workspaceId,
    customerId,
    sessionKind: 'claimable_link',
    tokenHash: 'token-private',
    recipientDisplayName: 'Family',
    bankDisplayName: 'Pasillo',
    destinationCity: '',
    prepared: {},
    steps: [],
    simulation: {},
    expiresAt: common.expiresAt,
    consumedAt: new Date().toISOString(),
    executionResult: {
      status: 'approved',
      txHash: common.txHash,
      claimableLink: { id: link.id },
      wrappedLink: 'private',
    },
  });
  await store.decideApproval({
    workspaceId,
    actorUserId: customerId,
    approvalId: approval.id,
    decision: 'approved',
  });
  expect(await status(ref)).toMatchObject({
    found: true,
    status: 'funded',
    transferId: link.id,
    uiSpec: { blocks: [{ type: 'TransferTimeline' }] },
  });
  expect(await status({ transferId: link.id })).toMatchObject({ found: true, status: 'funded' });
  expect(await status({ transferId: link.id, txHash: 'e'.repeat(64) })).toMatchObject({
    found: false,
  });
  const foreign = await store.saveClaimablePaymentLink({
    ...common,
    senderCustomerId: 'foreign',
    id: 'foreign-link',
    txHash: 'f'.repeat(64),
    claimCodeHash: 'other-private',
  });
  expect((await status({ transferId: foreign.id })).found).toBe(false);
  for (const phase of [
    'redeeming',
    'claimed',
    'reversed',
    'returning',
    'returned',
    'return_reversed',
  ]) {
    await store.updateClaimablePaymentLinkStatus(link.id, { status: phase });
    expect(await status(ref)).toMatchObject({ found: true, rawStatus: phase, status: phase });
  }
  const tools = await run('whatsapp.get_wallet', { view: 'tools' }, { readOnly: true });
  const menu = await tools.json();
  expect(menu).toMatchObject({
    data: { paymentLinks: [{ id: link.id, status: 'return_reversed' }] },
  });
  expect(JSON.stringify(menu)).not.toContain('private');
  await store.updateWalletApprovalSessionExecution(session.intentId, {
    status: 'reauthorization_required',
  });
  expect(await status(ref)).toMatchObject({ found: true, status: 'reauthorization_required' });
  await store.updateWalletApprovalSessionExecution(session.intentId, { status: 'unverified' });
  expect(await status(ref)).toMatchObject({ found: true, status: 'unconfirmed' });
});

test('Code Mode exposes a matching paid reference for each outgoing payment, never for a removed debit', async () => {
  const { run, store } = await setup();
  const network = 'stellar-testnet';
  for (const n of [1, 2]) {
    const txHash = String(n).repeat(64);
    const createdAt = new Date(Date.UTC(2026, 4, n));
    const amount = 200 * n;
    const row = await store.saveRemittanceSettlement({
      workspaceId: owner.workspaceId,
      customerId: owner.customerId,
      quoteId: 'q' + n,
      corridor: 'USD-USD',
      deliveryRail: 'mobile_wallet',
      sendCurrency: 'USD',
      receiveCurrency: 'USD',
      sendAmountCents: amount,
      receiveAmountCents: amount,
      feeCents: 0,
      fxRate: '1',
      sourceChain: 'XLM',
      walletTxHash: txHash,
      idempotencyKey: 'paid' + n,
      status: 'paid',
      createdAt: createdAt.toISOString(),
      updatedAt: createdAt.toISOString(),
      referenceCode: 'PAS-RV123' + n,
    });
    await store.upsertWalletCashflowEvent({
      workspaceId: owner.workspaceId,
      customerId: owner.customerId,
      network,
      txHash,
      logIndex: 2,
      blockOrLedger: 500 + n,
      direction: 'outflow',
      kind: 'spending_outflow',
      provenance: 'approval_execution',
      asset: 'USDC',
      currency: 'USD',
      amountMinor: String(100000 * amount),
      amountDisplayCents: amount,
      occurredAtMs: +createdAt,
      referenceId: row.settlementId,
    });
  }
  const history = async () =>
    (
      await run('wallet.get_transfer_status', { view: 'activity' }, { readOnly: true })
    ).json() as Promise<{ data: { activity: { referenceCode?: string; reversed: boolean }[] } }>;
  const first = await history();
  expect(first).toMatchObject({
    data: {
      uiSpec: {
        blocks: [
          {
            type: 'StatusTable',
            rows: [
              { detail: { kind: 'receipt', id: 'PAS-RV1232' } },
              { detail: { kind: 'receipt', id: 'PAS-RV1231' } },
            ],
          },
        ],
      },
    },
  });
  expect(first.data.activity.map((r) => r.referenceCode)).toEqual(['PAS-RV1232', 'PAS-RV1231']);
  const receipt = await run(
    'wallet.get_receipt',
    { receiptId: first.data.activity[1]!.referenceCode },
    { readOnly: true }
  );
  expect(await receipt.json()).toMatchObject({
    data: { receipt: { referenceCode: 'PAS-RV1231', sendAmountCents: 200 } },
  });
  await store.tombstoneWalletCashflowEvents({
    network,
    txHash: '1'.repeat(64),
    blockOrLedger: 501,
    logIndex: 2,
    reorgedAtIso: new Date().toISOString(),
  });
  const next = await history();
  expect(next.data.activity[1]?.reversed).toBe(true);
  expect(next.data.activity[1]?.referenceCode).toBeUndefined();
  expect(JSON.stringify(next)).not.toContain('PAS-RV1231');
});

test('tools do not announce a bank payout for a direct payment or a success after reversal', async () => {
  const { run, store } = await setup();
  const row = await store.saveRemittanceSettlement({
    workspaceId: owner.workspaceId,
    customerId: owner.customerId,
    quoteId: 'q_reversed',
    corridor: 'USD-USD',
    deliveryRail: 'mobile_wallet',
    sendCurrency: 'USD',
    receiveCurrency: 'USD',
    status: 'paid',
    sendAmountCents: 2400,
    feeCents: 0,
    receiveAmountCents: 2400,
    fxRate: '1',
    sourceChain: 'XLM',
    walletTxHash: 'a'.repeat(64),
    idempotencyKey: 'settled_transfer',
    referenceCode: 'PAS-RV1234',
  });
  const status = async (tool = 'wallet.get_transfer_status') =>
    (await run(tool, { transferId: row.settlementId }, { readOnly: true })).json();
  const paid = await status();
  expect(paid).toMatchObject({ data: { status: 'paid' } });
  expect(JSON.stringify(paid)).not.toMatch(/local bank|on-chain|Payout|Tx /i);
  const network = 'stellar-testnet';
  const debit = {
    store,
    network,
    customerId: owner.customerId,
    workspaceId: owner.workspaceId,
    txHash: row.walletTxHash!,
    logIndex: 0,
    blockOrLedger: 550,
    occurredAtMs: Date.now(),
    asset: 'USDC',
    currency: row.sendCurrency,
    amountDisplayCents: row.sendAmountCents,
    direction: 'outflow',
    kind: 'spending_outflow',
    category: 'peer_transfer',
    provenance: 'stellar_webhook',
  } as const;
  const render = async () =>
    (await renderSavedReceipt({ store, now: new Date(), owner, file: row.referenceCode + '.svg' }))
      .status;
  await recordProtocolCashflowEvent(debit);
  expect(await render()).toBe(200);
  await store.tombstoneWalletCashflowEvents({
    network,
    txHash: debit.txHash,
    blockOrLedger: 550,
    logIndex: 0,
    reorgedAtIso: new Date().toISOString(),
  });
  expect(await render()).toBe(404);
  expect(await status()).toMatchObject({ data: { status: 'reversed' } });
  expect(await status('wallet.get_receipt')).toMatchObject({
    data: { receipt: { status: 'reversed' } },
  });
  await recordProtocolCashflowEvent({
    ...debit,
    logIndex: 1,
    direction: 'inflow',
    kind: 'income_inflow',
    blockOrLedger: 552,
  });
  await recordProtocolCashflowEvent({
    ...debit,
    logIndex: 2,
    amountDisplayCents: 2399,
    blockOrLedger: 552,
  });
  expect(await status()).toMatchObject({ data: { status: 'reversed' } });
  expect(await render()).toBe(404);
  await recordProtocolCashflowEvent({ ...debit, blockOrLedger: 552 });
  expect(await render()).toBe(200);
  expect(await status()).toMatchObject({ data: { status: 'paid' } });
  expect(await status('wallet.get_receipt')).toMatchObject({
    data: { receipt: { status: 'paid' } },
  });
  await store.updateRemittanceSettlement(row.settlementId, { status: 'reversed' });
  const reversed = await status();
  expect(reversed).toMatchObject({ data: { status: 'reversed' } });
  expect(JSON.stringify(reversed)).not.toMatch(
    /awaiting authorization|Paid to recipient|Delivered to recipient|confirmedAt/i
  );
  const receipt = await status('wallet.get_receipt');
  expect(receipt).toMatchObject({
    data: {
      receipt: { status: 'reversed' },
      uiSpec: { blocks: [{ type: 'ReceiptCard', status: 'reversed' }] },
    },
  });
  expect(JSON.stringify(receipt)).not.toMatch(/receiptImageUrl|\.png|settledAt/);
  expect(receipt).toMatchObject({
    data: { uiSpec: { blocks: [{ updatedAt: expect.any(String) }] } },
  });
});

test('Code Mode and WhatsApp find earlier merchant charges without an ID and keep writes explicit', async () => {
  const { store, run } = await setup();
  const tool = 'wallet.get_merchant_charge';
  const ctx: ToolExecutorContext = {
    store,
    workspaceId: owner.workspaceId,
    actorId: owner.whatsappUserId,
    scope: 'personal',
    channel: 'whatsapp',
    readOnly: true,
  };
  const template = {
    workspaceId: owner.workspaceId,
    merchantCustomerId: owner.customerId,
    mode: 'static_qr',
    concept: 'Caja café',
    stellarUri: '',
    payUrl: domain,
    createdAt: '2026-02-01T01:02:03.000Z',
  } as const;
  const qr = await store.createMerchantCharge(template);
  const foreign = await store.createMerchantCharge({ ...template, merchantCustomerId: 'other' });
  await Promise.all(
    Array.from({ length: 25 }, () =>
      store.createMerchantCharge({
        ...template,
        mode: 'payment_link',
        amountCents: 165,
        createdAt: '2026-02-02T01:02:03.000Z',
      })
    )
  );
  const first = await run(tool, {}, { readOnly: true });
  expect(first.status).toBe(200);
  const { data } = (await first.json()) as {
    data: { charges: { chargeId: string }[]; nextCursor: string };
  };
  expect(data.nextCursor).toBeTruthy();
  expect(data.charges.some((row) => row.chargeId === qr.id || row.chargeId === foreign.id)).toBe(
    false
  );
  const history = await executeCanonicalTool(ctx, tool, {
    cursor: data.nextCursor,
    search: 'café',
  });
  expect(history).toMatchObject({
    charges: [{ chargeId: qr.id, mode: 'static_qr', concept: 'Caja café', status: 'open' }],
    nextCursor: null,
  });
  expect(JSON.stringify(history)).not.toMatch(
    /payerAddress|txHash|stellarUri|merchantCustomerId|metadata/
  );
  expect(await executeCanonicalTool(ctx, tool, { filter: 'reusable' })).toEqual(history);
  expect(await executeCanonicalTool(ctx, tool, { chargeId: qr.id })).toMatchObject({
    found: true,
    chargeId: qr.id,
  });
  expect(await executeCanonicalTool(ctx, tool, { filter: 'paid' })).toMatchObject({ charges: [] });
  const invalid = [
    { chargeId: '' },
    { paymentCode: 'invalid' },
    { paymentCode: '123456', chargeId: qr.id },
    { search: 'café', chargeId: qr.id },
    { cursor: foreign.id },
    { search: 'a'.repeat(161) },
    { merchantCustomerId: 'other' },
  ];
  await Promise.all(
    invalid.map(async (args) => {
      expect((await run(tool, args, { readOnly: true })).status).toBe(400);
    })
  );
  expect((await run('wallet.cancel_or_refund_charge', { action: 'cancel' })).status).toBe(400);
  expect(
    (
      await run(
        'wallet.cancel_or_refund_charge',
        { action: 'cancel', chargeId: qr.id },
        { readOnly: true }
      )
    ).status
  ).toBe(403);
  expect((await store.getMerchantCharge(qr.id))?.status).toBe('open');
});
