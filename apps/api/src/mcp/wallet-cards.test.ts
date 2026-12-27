import { expect, test } from 'bun:test';
import { createMemoryHarnessStore } from '@stellar-whatsapp/db';
import { encodeQrMatrix } from '@stellar-whatsapp/harness';
import { mcpAppHost } from '../../../../packages/ui/src/testing/mcp-host';
import { createSignedMcpApp } from '../testing/mcp-client';

const owner = 'merchant',
  workspaceId = 'family',
  origin = 'https://wallet.example';
async function setup() {
  const store = createMemoryHarnessStore();
  await store.createWorkspace({ id: workspaceId, name: 'Family', ownerUserId: owner });
  const wallet = await store.upsertCustomerWallet({
    customerId: owner,
    workspaceId,
    whatsappUserId: '15550101001',
    displayName: 'Seller',
    stellarNetwork: 'stellar-testnet',
    stellarAddress: 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S',
    stellarDeployed: true,
    arcNetwork: 'arc-testnet',
    arcAddress: '',
    arcDeployed: false,
    passkeyCredentialId: 'example',
    passkeyPublicKeySpki: 'example',
    passkeyRpId: 'wallet.example',
    passkeyCounter: 0,
    holdings: [],
  });
  const contact = { id: crypto.randomUUID(), name: 'Luz María', phone: '15550100002' };
  let clock = Date.now();
  let sending = true;
  const app = createSignedMcpApp({
    store,
    now: () => new Date(clock),
    capabilities: {
      resolveMerchantDelivery: async () => ({
        available: true,
        manageUrl: origin + '/wallet/?view=reports',
        schedule: {
          active: sending,
          cadence: 'weekly',
          nextAt: sending ? '2027-01-03T00:00:00Z' : null,
          lastSentAt: null,
          lastError: null,
        },
      }),
      startKycSession: async ({ customerId }) => {
        await store.upsertCustomerCompliance({
          customerId,
          kycStatus: 'in_progress',
          diditSessionId: 'private-session',
        });
        return {
          sessionId: 'private-session',
          status: 'in_progress',
          verificationUrl: 'https://verify.example/check?token=private-session',
        };
      },
      cashAvailability: async () => [
        {
          id: 'cash',
          name: 'Local Anchor',
          modes: ['deposit'],
          currency: 'USD',
          terms: {
            deposit: { minimumCents: 4321, maximumCents: 40000 },
            withdraw: null,
            estimates: true,
          },
        },
      ],
      walletOrigin: origin,
      paymentContacts: async () => [contact],
      resolveSavings: async () => ({
        vaults: [
          { id: 'defindex-usdc-testnet', name: 'DeFindex', currency: 'USD', balanceCents: 1700 },
        ],
        unavailableSavings: [],
      }),
      createApprovalElicitation: async () => {
        throw Error('No checkout expected');
      },
      canSubmitStellar: () => true,
    },
    providers: { approvalPublicUrl: origin },
  });
  const rpc = async (
    method: string,
    params: object,
    grant = 'wallet,whatsapp,approvals',
    actor = owner,
    lang = 'en'
  ) => {
    const response = await app.request('/mcp?toolsets=' + grant, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-actor-id': actor,
        'x-workspace-id': workspaceId,
        'x-harness-scope': 'personal',
        'accept-language': lang,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    return response.json();
  };
  const call = async (tool: string, args: object, write = false, lang = 'en') => {
    const input = { tool, argsJson: JSON.stringify(args) };
    const { result } = await rpc(
      'tools/call',
      { name: write ? 'execute' : 'execute_read', arguments: input },
      undefined,
      undefined,
      lang
    );
    expect(result.isError).toBe(false);
    return {
      input,
      result,
      data: JSON.parse(result.content[0].text),
      card: result._meta?.['pasillo.app/result']?.card,
    };
  };
  const resource = await rpc('resources/read', { uri: 'ui://pasillo/app' });
  const host = mcpAppHost(resource.result.contents[0].text, {
    serverResources: { subscribe: true },
    openLinks: {},
  });
  function render(out: Awaited<ReturnType<typeof call>>) {
    host.notify('ui/notifications/tool-input', { arguments: out.input });
    host.notify('ui/notifications/tool-result', out.result);
    return host.element('main');
  }
  return {
    wallet,
    store,
    rpc,
    call,
    host,
    render,
    pause: () => {
      sending = false;
    },
    advance: (ms: number) => (clock += ms),
  };
}

test('a QR checkout in the signed MCP App opens only its configured origin and disappears on a cancellation push', async () => {
  const { call, host, rpc, render } = await setup();
  const created = await call(
    'wallet.create_merchant_charge',
    { mode: 'dynamic_qr', concept: 'Pan dulce', amountCents: 420 },
    true,
    'es-EC'
  );
  const chargeId = created.data.charge.id;
  const uri = 'pasillo://wallet/charges?chargeId=' + chargeId + '&locale=es';
  expect(created.card).toMatchObject({ locale: 'es', uri });
  expect(JSON.stringify(created.result.content)).not.toContain('PaymentQr');
  const qr = encodeQrMatrix(origin + '/pay/m/' + chargeId);
  expect(created.card.uiSpec.blocks).toContainEqual(
    expect.objectContaining({
      type: 'PaymentQr',
      rows: qr.modules.map((row) => row.map((v) => Number(v)).join('')),
    })
  );
  const main = render(created);
  expect(main.innerHTML).toContain('PaymentQr');
  expect(main.innerHTML).toContain('Pan dulce');
  expect(main.innerHTML).not.toContain('web+stellar');
  expect(host.calls('resources/subscribe').at(-1)?.params?.uri).toBe(uri);
  const ro = await rpc('resources/read', { uri }, 'wallet&read_only=true');
  expect(ro.result.contents[0].text).toContain('PaymentQr');
  expect((await rpc('resources/read', { uri }, 'whatsapp')).error).toBeTruthy();
  expect(JSON.stringify(await rpc('resources/read', { uri }, 'wallet', 'other'))).not.toMatch(
    /PaymentQr|Pan dulce/
  );
  await call('wallet.cancel_or_refund_charge', { chargeId, action: 'cancel' }, true);
  host.notify('notifications/resources/updated', { uri });
  const request = host.calls('resources/read').at(-1)!;
  const { result } = await rpc('resources/read', { uri });
  host.receive({ id: request.id, result });
  expect(main.innerHTML).not.toContain('PaymentQr');
  expect(main.innerHTML).toContain('Cancelado');
});

test('private contacts render only masked matches and a filtered result never broadens on refresh', async () => {
  const { call, host, rpc, render } = await setup();
  const out = await call('whatsapp.get_wallet', { view: 'contacts' }, false, 'pt-BR');
  const main = render(out);
  expect(main.innerHTML).toContain('Luz María');
  expect(main.innerHTML).toContain('0002');
  expect(JSON.stringify(out)).not.toContain('15550100002');
  expect(out.card.uri).toBe('pasillo://whatsapp/wallet?view=contacts&locale=pt');
  const granted = await rpc('resources/read', { uri: out.card.uri }, 'whatsapp&read_only=true');
  expect(granted.result.contents[0].text).toContain('Luz María');
  expect((await rpc('resources/read', { uri: out.card.uri }, 'wallet')).error).toBeTruthy();
  const before = host.calls('resources/subscribe').length;
  const filter = await call('whatsapp.get_wallet', { view: 'contacts', query: 'Someone else' });
  expect(render(filter).innerHTML).toContain('No matching contacts');
  expect(host.calls('resources/subscribe').length).toBe(before);
  expect(JSON.stringify(filter.card)).not.toContain('Someone else');
  const tools = await call('whatsapp.get_wallet', { view: 'tools' });
  expect(render(tools).innerHTML).toContain('DeFindex');
});

test('only an unchanged single Code Mode result receives a card and an exact read resource', async () => {
  const { rpc, host } = await setup();
  const source = 'const rows=await harness.call("whatsapp.get_wallet",{view:"contacts"});';
  for (const [trusted, expression] of [
    [true, 'rows'],
    [false, '{...rows,more:!rows.more}'],
  ] as const) {
    const input = { code: source + 'return ' + expression + ';' };
    const packet = await rpc('tools/call', { name: 'execute_read', arguments: input });
    const before = host.calls('resources/subscribe').length;
    host.notify('ui/notifications/tool-input', { arguments: input });
    host.notify('ui/notifications/tool-result', packet.result);
    expect(Boolean(packet.result._meta?.['pasillo.app/result']?.card)).toBe(trusted);
    expect(host.calls('resources/subscribe').length).toBe(before + (trusted ? 1 : 0));
  }
});

test('a payment code expires locally and never reappears from a stale detail response', async () => {
  const { call, host, render, advance, rpc } = await setup();
  const out = await call(
    'wallet.create_merchant_charge',
    { mode: 'payment_code', amountCents: 230, concept: 'Café' },
    true
  );
  const code = out.data.paymentCode;
  const uri = out.card.uri;
  const main = render(out);
  expect(code).toMatch(/^\d{6}$/);
  expect(uri).not.toContain('paymentCode=');
  expect(main.innerHTML).toContain(code);
  expect(host.timers.size).toBe(1);
  const reads = host.calls('resources/read').length;
  host.expire();
  expect(main.innerHTML).not.toContain(code);
  expect(host.calls('resources/read')).toHaveLength(reads);
  advance(6 * 3600 * 1000);
  const state = await rpc('resources/read', { uri });
  const card = JSON.parse(state.result.contents[0].text);
  expect(JSON.stringify(card.uiSpec)).not.toContain(code);
  expect(JSON.stringify(card.uiSpec)).toContain('Expired');
});

test('a merchant filter cannot leak into a resource or request an unrelated charge', async () => {
  const { call, host, rpc, render } = await setup();
  await call(
    'wallet.create_merchant_charge',
    { mode: 'dynamic_qr', concept: 'Móvil 703', amountCents: 234 },
    true
  );
  const page = await call('wallet.get_merchant_charge', { search: '703' });
  const main = render(page);
  expect(page.card.uri).toBeUndefined();
  expect(main.innerHTML).toContain('Móvil 703');
  expect(host.calls('resources/subscribe')).toHaveLength(0);
  const button = host.element('detail');
  button.dataset.detail = 'charge:' + page.data.charges[0].chargeId;
  button.parentElement = main;
  button.click();
  const target = host.calls('resources/read').at(-1)!;
  expect(target.params?.uri).toBe(
    'pasillo://wallet/charges?chargeId=' + page.data.charges[0].chargeId + '&locale=en'
  );
  const { result } = await rpc('resources/read', target.params!);
  host.receive({ id: target.id, result });
  expect(main.innerHTML).toContain('PaymentQr');
  host.element('#pasillo-back').click();
  expect(main.innerHTML).toContain('Móvil 703');
  expect(main.innerHTML).not.toContain('PaymentQr');
  for (const suffix of [
    'charges?paymentCode=000000',
    'charges?chargeId=000000',
    'charges?search=703',
    'charges?chargeId=mchg_x&filter=paid',
    'charges?filter=paid&filter=paid',
    'sales?fromIso=2026-02-29',
    'sales?fromIso=2026-10-01&toIso=2026-01-01',
  ])
    expect((await rpc('resources/read', { uri: 'pasillo://wallet/' + suffix })).error).toBeTruthy();
  const sales = await call('wallet.merchant_sales_report', {
    fromIso: '2025-01-02',
    branchId: 'z9',
  });
  expect(render(sales).innerHTML).toContain('No settled sales');
  expect(JSON.stringify(sales.data)).not.toContain('?view=reports');
  expect(sales.card.uri).toBe('pasillo://wallet/sales?fromIso=2025-01-02&branchId=z9&locale=en');
});

test('the private verification action retires on the status notification without exposing the session', async () => {
  const { store, host, call, render, rpc } = await setup();
  const before = await call('wallet.get_kyc_status', {});
  expect(render(before).innerHTML).toContain('Not started');
  const next = await call('wallet.start_kyc', {}, true, 'es');
  const main = render(next);
  expect(main.innerHTML).toContain('En curso');
  expect(host.review.hidden).toBeFalse();
  expect(main.innerHTML + JSON.stringify(next.result.content)).not.toContain('private-session');
  const uri = 'pasillo://wallet/verification?locale=es';
  expect(host.calls('resources/subscribe').at(-1)?.params?.uri).toBe(uri);
  await store.upsertCustomerCompliance({
    customerId: owner,
    kycStatus: 'approved',
    fullName: 'Private Name',
    documentNumber: 'private-id',
  });
  host.notify('notifications/resources/updated', { uri });
  const { result } = await rpc('resources/read', { uri });
  expect(JSON.stringify(result)).not.toMatch(/Private Name|private-id|private-session/);
  host.receive({ id: host.calls('resources/read').at(-1)!.id, result });
  expect(main.innerHTML).toContain('Aprobada');
  expect(host.review.hidden).toBeTrue();
  expect((await rpc('resources/read', { uri }, 'approvals')).error).toBeTruthy();
});

test('the configured cash services show only enabled directions and distinguish a directory entry', async () => {
  const { call, render } = await setup();
  const services = await call('wallet.discover_anchors', { view: 'configured' });
  const html = render(services).innerHTML;
  expect(html).toContain('Local Anchor');
  expect(html).toContain('43.21');
  expect(html).toContain('400.00');
  expect(html).not.toContain('Withdraw');
  const directory = await call('wallet.discover_anchors', { view: 'directory' });
  const ref = render(directory).innerHTML;
  expect(ref).toContain('Reference only');
  expect(ref).toContain(directory.data.anchors[0].domain);
  expect(ref).not.toContain('Local Anchor');
});

test('permissions, saved records and approvals show scoped data and real empty states', async () => {
  const { call, render, rpc } = await setup();
  const limits = await call('wallet.list_session_delegations', { status: 'revoked' });
  expect(render(limits).innerHTML).toContain('No matching permissions');
  expect(limits.card.uri).toBe('pasillo://wallet/permissions?status=revoked&locale=en');
  const saved = await call(
    'wallet.save_beneficiary',
    {
      fullName: 'Olivia Torres',
      countryCode: 'EC',
      payoutMethod: 'bank_deposit',
      bankName: 'Private',
      accountNumber: '000012341234',
      accountType: 'savings',
    },
    true
  );
  expect(render(saved).innerHTML).toContain('Olivia Torres');
  const lookup = await call('wallet.list_beneficiaries', {});
  const html = render(lookup).innerHTML;
  expect(html).not.toContain('000012341234');
  expect(html).toContain('1234');
  expect(html).toContain('Saved records');
  const approvals = await call('approvals.list_pending', {});
  expect(render(approvals).innerHTML).toContain('No matching approvals');
  expect(approvals.card.uri).toBe('pasillo://approvals/list?locale=en');
  expect(
    (await rpc('resources/read', { uri: approvals.card.uri }, 'approvals&read_only=true')).result
      .contents[0].text
  ).toContain('No matching approvals');
  expect((await rpc('resources/read', { uri: approvals.card.uri }, 'wallet')).error).toBeTruthy();
});

test('a private sales report action follows owner consent in the wallet', async () => {
  const { rpc, call, host, render, pause } = await setup();
  const live = await call(
    'wallet.manage_merchant_automation',
    { action: 'report_status' },
    true,
    'es'
  );
  const main = render(live);
  expect(main.innerHTML).toContain('Semanal');
  expect(host.review.hidden).toBe(false);
  host.review.click();
  expect(host.calls('ui/open-link').at(-1)?.params).toEqual({
    url: origin + '/wallet/?view=reports',
  });
  const uri = 'pasillo://wallet/sales?view=delivery&locale=es';
  expect(host.calls('resources/subscribe').at(-1)?.params?.uri).toBe(uri);
  pause();
  host.notify('notifications/resources/updated', { uri });
  const read = host.calls('resources/read').at(-1)!;
  const update = await rpc('resources/read', { uri });
  expect(JSON.stringify(update)).not.toContain('?view=reports');
  host.receive({ id: read.id, result: update.result });
  expect(main.innerHTML).toContain('En pausa');
  expect(host.review.hidden).toBe(false);
  host.notify('notifications/resources/updated', { uri });
  const forbidden = await rpc('resources/read', { uri }, 'wallet', 'other');
  expect(forbidden.error).toBeDefined();
  host.receive({ id: host.calls('resources/read').at(-1)!.id, error: forbidden.error });
  expect(host.review.hidden).toBe(true);
  expect(main.innerHTML).not.toContain('En pausa');
  const direct = await call('wallet.merchant_sales_report', { view: 'delivery' });
  expect(direct.data).toMatchObject({ schedule: { active: false }, section: 'reports' });
  expect(JSON.stringify(direct.data)).not.toContain(origin);
  expect((await rpc('resources/read', { uri: uri + '&branchId=other' })).error).toBeDefined();
  expect((await rpc('resources/read', { uri }, 'wallet', 'other')).error).toBeDefined();
});
