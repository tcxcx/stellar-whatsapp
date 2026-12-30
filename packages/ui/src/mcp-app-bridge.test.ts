import { expect, test } from 'bun:test';
import { formatMoneyWithCode } from '@stellar-whatsapp/i18n';
import { mcpAppHost } from './testing/mcp-host';
import { renderUiSpecToMcpAppHtml } from './mcp-app-html';

const html = renderUiSpecToMcpAppHtml(
  { version: '1.0', blocks: [] },
  { resourceUri: 'ui://pasillo/app' }
);
const walletBalance = (availableCents: number) => ({
  walletLinked: true,
  currencies: [{ currency: 'USD', availableCents }],
});

test('the app subscribes only on opt-in and drops old notifications on a new tool or teardown', () => {
  const { calls, notify, receive, output, element } = mcpAppHost(html, {
    serverResources: { subscribe: true },
  });
  const balance = 'pasillo://wallet/balance';
  output('wallet.get_fiat_balance', {}, { walletLinked: false });
  expect(calls('resources/subscribe').map((p) => p.params?.uri)).toEqual([balance]);
  notify('notifications/resources/updated', { uri: balance });
  const old = calls('resources/read')[0]!;
  expect(old.params?.uri).toBe(balance);
  const txHash = '0x' + 'cd'.repeat(32);
  const lookup = { txHash, rail: 'arc-testnet' };
  const uri = 'ui://pasillo/transfer-tracker?txHash=' + txHash + '&rail=arc-testnet';
  output('wallet.get_transfer_status', lookup, {
    lookup,
    uiSpec: {
      version: '1.0',
      blocks: [
        { type: 'TransferTimeline', title: 'Current activity', transferId: 'cf_123', steps: [] },
      ],
    },
  });
  expect(calls('resources/unsubscribe').map((p) => p.params?.uri)).toEqual([balance]);
  expect(calls('resources/subscribe').at(-1)?.params?.uri).toBe(uri);
  notify('notifications/resources/updated', { uri: balance });
  receive({ id: old.id, error: { code: -32002 } });
  expect(element('#pasillo-status').textContent).toBe('');
  const before = calls('resources/read').length;
  notify('notifications/resources/updated', { uri });
  expect(calls('resources/read')).toHaveLength(before + 1);
  expect(calls('resources/read').at(-1)?.params?.uri).toBe(uri);
  receive({ id: 'end', method: 'ui/resource-teardown' });
  expect(calls('resources/unsubscribe').at(-1)?.params?.uri).toBe(uri);
  notify('notifications/resources/updated', { uri });
  expect(calls('resources/read')).toHaveLength(before + 1);
});

test('a standard read-capable app checks its own approval, retires actions on return and tracks reversals', () => {
  const { calls, output, review, element, result, document, notify, sent } = mcpAppHost(html, {
    serverResources: {},
    openLinks: {},
  });
  const approval = {
    id: 'apr_local',
    actionType: 'wallet.payment_request',
    status: 'pending',
    summary: 'Dinner',
    amountCents: 200,
    currency: 'USD',
    sourceChannel: 'mcp',
  };
  const action = {
    kind: 'passkey',
    approvalId: approval.id,
    intentId: 'intent',
    expiresAt: new Date(Date.now() + 60000).toISOString(),
    url: 'https://wallet.example/approve/intent?token=private',
  };
  output('whatsapp.stage_transfer', {}, { approval }, [action]);
  expect(calls('resources/subscribe')).toHaveLength(0);
  const check = () => calls('resources/read').at(-1)!;
  const uri = 'pasillo://review/status?approvalId=apr_local';
  expect(check().params?.uri).toBe(uri);
  expect(review.disabled || review.hidden).toBe(true);
  result(check(), { approvalId: approval.id, status: 'pending' });
  expect(review.disabled || review.hidden).toBe(false);
  document.visibilityState = 'hidden';
  document.dispatchEvent(new Event('visibilitychange'));
  document.visibilityState = 'visible';
  document.dispatchEvent(new Event('visibilitychange'));
  expect(calls('resources/read')).toHaveLength(2);
  result(check(), { approvalId: approval.id, status: 'approved' });
  expect(review.hidden).toBe(true);
  expect(element('main').innerHTML).toContain('approved');
  notify('notifications/resources/updated', { uri });
  result(check(), { approvalId: approval.id, status: 'reversed' });
  expect(element('main').innerHTML).toContain('reversed');
  expect(review.hidden).toBe(true);
  expect(JSON.stringify(sent)).not.toContain('private');
  expect(element('#pasillo-ui-spec').textContent).not.toContain('private');
});

test('the balance card names an account it could not read instead of leaving its money out', () => {
  const { output, element } = mcpAppHost(html, {});
  const known = { account: 'primary', currency: 'USD', availableCents: 10_000 };
  const offline = {
    walletLinked: true,
    currencies: [known],
    accounts: [known],
    unavailableAccounts: ['secondary'],
    savingsBalanceCents: 0,
  };
  output('wallet.get_fiat_balance', {}, offline);
  expect(element('main').innerHTML).toContain('$100.00 USD');
  expect(element('main').innerHTML).toContain('View-only account');
  expect(element('main').innerHTML).toContain('Unavailable');
  output('wallet.get_fiat_balance', {}, { ...offline, currencies: [], accounts: [] });
  expect(element('main').innerHTML).toContain('View-only account');
  expect(element('main').innerHTML).toContain('Unavailable');
});

test('the balance card writes money like the rest of Pasillo in every language', () => {
  const currencies = [
    { currency: 'USD', availableCents: 123_450 },
    { currency: 'EUR', availableCents: 1698 },
    { currency: 'JPY', availableCents: 500_000 },
    { currency: 'CHF', availableCents: 10_000 },
  ];
  for (const locale of ['en', 'es', 'pt', 'ar']) {
    const { output, element } = mcpAppHost(html, {}, { locale });
    output('wallet.get_fiat_balance', {}, { walletLinked: true, currencies });
    for (const { currency, availableCents } of currencies)
      expect(element('main').innerHTML).toContain(
        formatMoneyWithCode(availableCents, currency, locale)
      );
  }
});

test('a new notification during a read discards the stale balance and a rejected subscription still permits refresh', () => {
  const { calls, output, element, result, receive, notify } = mcpAppHost(html, {
    serverResources: { subscribe: true },
  });
  const uri = 'pasillo://wallet/balance';
  const read = () => calls('resources/read').at(-1)!;
  output('wallet.get_fiat_balance', {}, walletBalance(1200));
  receive({ id: calls('resources/subscribe')[0]!.id, error: { code: -32601 } });
  expect(element('main').innerHTML).toContain('$12.00');
  element('#pasillo-refresh').dispatchEvent(new Event('click'));
  notify('notifications/resources/updated', { uri });
  notify('notifications/resources/updated', { uri });
  expect(calls('resources/read')).toHaveLength(1);
  result(read(), walletBalance(1400));
  expect(calls('resources/read')).toHaveLength(2);
  expect(element('main').innerHTML).toContain('$12.00');
  result(read(), walletBalance(1600));
  expect(element('main').innerHTML).toContain('$16.00');
  element('#pasillo-refresh').dispatchEvent(new Event('click'));
  receive({ id: read().id, error: { code: -32002, message: 'private' } });
  expect(element('#pasillo-status').textContent).toContain('Update unavailable');
  expect(element('main').innerHTML).toContain('$16.00');
  element('#pasillo-refresh').dispatchEvent(new Event('click'));
  result(read(), walletBalance(1800));
  expect(element('main').innerHTML).toContain('$18.00');
  expect(element('#pasillo-status').textContent).toBe('');
});

test('a submitted treasury review removes obsolete passkey instructions even when the subscription started during the initial read', () => {
  const { calls, output, receive, element, result } = mcpAppHost(html, {
    serverResources: { subscribe: true },
  });
  const approvalId = 'apr_treasury';
  output(
    'wallet.stage_treasury',
    {},
    {
      approval: { id: approvalId, status: 'pending' },
      uiSpec: {
        version: '1.0',
        title: 'Treasury Approval Preview',
        blocks: [
          {
            type: 'AlertBanner',
            tone: 'warning',
            title: 'Review before signing',
            body: 'Check the destination',
          },
          {
            type: 'ApprovalPreview',
            approvalId,
            status: 'pending',
            summary: 'Transfer',
            amountDisplay: '$21.50',
            actionType: 'wallet.execute_treasury_transfer',
            sourceChannel: 'mcp',
          },
          {
            type: 'TransferTimeline',
            transferId: approvalId,
            title: 'Staged Treasury Execution',
            steps: [
              { id: 'passkey', label: 'Awaiting WebAuthn passkey approval', status: 'active' },
            ],
          },
        ],
      },
    }
  );
  const read = () => calls('resources/read').at(-1)!;
  expect(element('main').innerHTML).toContain('Awaiting WebAuthn');
  receive({ id: calls('resources/subscribe')[0]!.id, result: {} });
  result(read(), { approvalId, status: 'pending' });
  expect(calls('resources/read')).toHaveLength(2);
  result(read(), { approvalId, status: 'submitted' });
  expect(element('main').innerHTML).toContain('submitted');
  expect(element('main').innerHTML).not.toContain('Awaiting WebAuthn');
  expect(element('main').innerHTML).not.toContain('Review before signing');
});

test('a snippet cannot request private identifiers in subscription URIs', () => {
  const { calls, output } = mcpAppHost(html, { serverResources: { subscribe: true } });
  output(
    '',
    {},
    {
      result: {
        lookup: { txHash: '?token=private', rail: 'arc-testnet' },
        uiSpec: {
          version: '1.0',
          blocks: [{ type: 'TransferTimeline', transferId: 'cf_id', title: 'Transfer', steps: [] }],
        },
      },
    }
  );
  expect(calls('resources/subscribe')).toHaveLength(0);
});

test('receipt reversal removes the private download link from the active card', () => {
  const { calls, output, review, notify, receive, element } = mcpAppHost(html, {
    serverResources: {},
    openLinks: {},
  });
  const receipt = {
    type: 'ReceiptCard',
    referenceCode: 'PAS-12345',
    recipientName: 'Sam',
    destinationDisplay: 'Home',
    sendDisplay: '$21.50',
    receiveDisplay: '$21.00',
    feeDisplay: '$0.50',
    fxRateDisplay: '1.00',
  } as const;
  const time = new Date().toISOString();
  output(
    'wallet.get_receipt',
    { receiptId: receipt.referenceCode },
    {
      uiSpec: { version: '1.0', blocks: [{ ...receipt, status: 'paid', settledAt: time }] },
    },
    [{ kind: 'receipt', url: 'https://wallet.example/receipt?token=private' }]
  );
  expect(review.hidden).toBe(false);
  const uri = 'ui://pasillo/receipt?referenceCode=' + receipt.referenceCode;
  notify('notifications/resources/updated', { uri });
  const call = calls('resources/read').at(-1)!;
  expect(call.params!.uri).toBe(uri);
  const text = renderUiSpecToMcpAppHtml(
    { version: '1.0', blocks: [{ ...receipt, status: 'reversed', updatedAt: time }] },
    { resourceUri: uri }
  );
  receive({
    id: call.id,
    result: { contents: [{ uri, mimeType: 'text/html;profile=mcp-app', text }] },
  });
  expect(element('#pasillo-ui-spec').textContent).toContain('reversed');
  expect(review.hidden).toBe(true);
});

test('cash history receives only its page and a reversal retires the exact pickup action', () => {
  const { calls, output, review, notify, receive, element } = mcpAppHost(html, {
    serverResources: { subscribe: true },
    openLinks: {},
  });
  const uri = 'ui://pasillo/transfer-tracker?view=cash&anchorSessionId=anc_22';
  const lookup = { view: 'cash', anchorSessionId: 'anc_22' };
  const card = (ready: boolean) => ({
    version: '1.0' as const,
    blocks: [
      {
        type: 'TransferTimeline' as const,
        title: 'MoneyGram',
        transferId: lookup.anchorSessionId,
        steps: [
          {
            id: ready ? 'pickup_ready' : 'reversed',
            status: ready ? ('active' as const) : ('failed' as const),
            label: ready ? 'Ready' : 'Reversed',
          },
        ],
      },
    ],
  });
  output(
    'wallet.get_transfer_status',
    lookup,
    {
      userAction: 'cash_pickup',
      lookup,
      pickupAvailable: true,
      status: 'pending_user_transfer_complete',
      uiSpec: card(true),
    },
    [{ kind: 'cash_pickup', url: 'https://wallet.example/wallet/?view=cash#pickup?id=anc_22' }]
  );
  expect(review.hidden).toBe(false);
  expect(calls('resources/subscribe').at(-1)?.params?.uri).toBe(uri);
  for (const ready of [true, false]) {
    notify('notifications/resources/updated', { uri });
    const read = calls('resources/read').at(-1)!;
    expect(read.params!.uri).toBe(uri);
    const text = renderUiSpecToMcpAppHtml(card(ready), { resourceUri: uri });
    const _meta = {
      'pasillo.app/actions': [
        { kind: 'cash_pickup', url: 'https://wallet.example/wallet/?view=cash#pickup?id=anc_22' },
      ],
    };
    receive({
      id: read.id,
      result: { contents: [{ uri, mimeType: 'text/html;profile=mcp-app', text, _meta }] },
    });
    expect(review.hidden).toBe(!ready);
  }
  expect(element('#pasillo-ui-spec').textContent).toContain('reversed');
  const args = { view: 'activity', direction: 'inflow', cursor: 'ew_41-test' };
  output('wallet.get_transfer_status', args, {
    lookup: args,
    uiSpec: {
      version: '1.0',
      blocks: [
        {
          type: 'StatusTable',
          columns: ['Amount'],
          rows: [{ id: 'entry', cells: ['USD 123.00'] }],
        },
      ],
    },
  });
  expect(calls('resources/subscribe').at(-1)?.params?.uri).toBe(
    'ui://pasillo/transfer-tracker?view=activity&direction=inflow&cursor=ew_41-test'
  );
  expect(element('#pasillo-ui-spec').textContent).toContain('123.00');
});

test('merchant setup is a private, non-authorizing host action that accepts only the matching wallet view', () => {
  const { output, review, calls } = mcpAppHost(html, { openLinks: {} });
  const url = 'https://wallet.example/wallet/?view=webhooks';
  const invoke = (target: string, section = 'webhooks') =>
    output(
      'wallet.manage_merchant_automation',
      { action: 'open_settings' },
      { userAction: 'wallet', action: 'open_settings', section, active: 1, paused: 0 },
      [{ kind: 'wallet', url: target }]
    );
  for (const target of [
    url + '#key',
    url + '&token=secret',
    url.replace('webhooks', 'cash'),
    'https://wallet.example/anything?view=webhooks',
  ]) {
    invoke(target);
    expect(review.hidden).toBe(true);
  }
  invoke(url.replace('webhooks', 'cash'), 'cash');
  expect(review.hidden).toBe(true);
  invoke(url);
  expect(review.hidden).toBe(false);
  review.click();
  expect(calls('ui/open-link').at(-1)?.params).toEqual({ url });
});

test('cash links stay bound to the current session and leave the provider when the customer has finished', () => {
  const { calls, output, review, notify, receive } = mcpAppHost(html, {
    serverResources: { subscribe: true },
    openLinks: {},
  });
  const lookup = { view: 'cash', anchorSessionId: 'anc_22' };
  const card = (id: string) => ({
    version: '1.0' as const,
    blocks: [
      {
        type: 'TransferTimeline' as const,
        title: 'MoneyGram',
        transferId: lookup.anchorSessionId,
        steps: [{ id, status: 'active' as const, label: 'Review' }],
      },
    ],
  });
  output(
    'wallet.get_transfer_status',
    lookup,
    {
      userAction: 'cash_pickup',
      lookup,
      pickupAvailable: true,
      status: 'pending_user_transfer_complete',
      uiSpec: card('pickup_ready'),
    },
    [{ kind: 'cash_pickup', url: 'https://wallet.example/wallet/?view=cash#pickup?id=other' }]
  );
  expect(review.hidden).toBe(true);
  output(
    'wallet.start_moneygram_ramp',
    { kind: 'withdraw', amount: '30.00' },
    {
      userAction: 'ramp',
      lookup,
      status: 'interactive_ready',
      anchorSession: {
        id: lookup.anchorSessionId,
        expiresAt: new Date(Date.now() + 60000).toISOString(),
      },
      uiSpec: card('interactive_ready'),
    },
    [{ kind: 'ramp', url: 'https://merchant.example/provider' }]
  );
  expect(review.hidden).toBe(false);
  const uri = 'ui://pasillo/transfer-tracker?view=cash&anchorSessionId=anc_22';
  notify('notifications/resources/updated', { uri });
  const read = calls('resources/read').at(-1)!;
  const text = renderUiSpecToMcpAppHtml(card('pickup_ready'), { resourceUri: uri });
  const pickup = 'https://wallet.example/wallet/?view=cash#pickup?id=anc_22';
  const respond = (id: unknown, url?: string) => {
    const _meta = url ? { 'pasillo.app/actions': [{ kind: 'cash_pickup', url }] } : {};
    receive({
      id,
      result: { contents: [{ uri, mimeType: 'text/html;profile=mcp-app', text, _meta }] },
    });
  };
  respond(read.id, pickup);
  expect(review.hidden).toBe(false);
  review.click();
  expect(calls('ui/open-link').at(-1)?.params).toEqual({ url: pickup });
  const update = () => {
    notify('notifications/resources/updated', { uri });
    return calls('resources/read').at(-1)!.id;
  };
  respond(update(), pickup.replace('anc_22', 'other'));
  expect(review.hidden).toBe(true);
  respond(update(), pickup);
  expect(review.hidden).toBe(false);
  receive({ id: update(), error: { code: -32602, message: 'Permission revoked' } });
  expect(review.hidden).toBe(true);
  respond(update(), pickup);
  expect(review.hidden).toBe(false);
  respond(update());
  expect(review.hidden).toBe(true);
});

test('the receipt button requests its exact reference, discards stale pages and reopens the same activity filter', () => {
  const { calls, output, receive, element, notify } = mcpAppHost(html, {
    serverResources: { subscribe: true },
  });
  const lookup = { view: 'activity', direction: 'outflow' };
  const page = 'ui://pasillo/transfer-tracker?view=activity&direction=outflow';
  const receipt = 'ui://pasillo/receipt?referenceCode=PAID-1';
  const uiSpec = {
    version: '1.0',
    blocks: [
      {
        type: 'StatusTable',
        columns: ['Amount'],
        rows: [2, 1].map((n) => ({
          id: 'row-' + n,
          cells: ['$' + n],
          status: 'Confirmed',
          detail: { kind: 'receipt', id: 'PAID-' + n },
        })),
      },
    ],
  };
  output('wallet.get_transfer_status', lookup, { lookup, uiSpec });
  const main = element('main');
  expect(main.innerHTML).toContain('data-detail="receipt:PAID-1"');
  notify('notifications/resources/updated', { uri: page });
  const old = calls('resources/read').at(-1)!;
  const button = element('older-receipt');
  button.dataset.detail = 'receipt:PAID-1';
  button.parentElement = main;
  button.click();
  expect(calls('resources/unsubscribe').at(-1)?.params?.uri).toBe(page);
  expect(calls('resources/subscribe').at(-1)?.params?.uri).toBe(receipt);
  const exact = calls('resources/read').at(-1)!;
  expect(exact.params?.uri).toBe(receipt);
  receive({
    id: old.id,
    result: {
      contents: [{ uri: page, mimeType: 'application/json', text: JSON.stringify({ uiSpec }) }],
    },
  });
  expect(main.innerHTML).not.toContain('PAID-2');
  receive({
    id: exact.id,
    result: {
      contents: [
        {
          uri: receipt,
          mimeType: 'text/html;profile=mcp-app',
          text: renderUiSpecToMcpAppHtml({
            version: '1.0',
            blocks: [
              { type: 'AlertBanner', tone: 'info', title: 'Receipt PAID-1', body: 'Recorded' },
            ],
          }),
        },
      ],
    },
  });
  expect(main.innerHTML).toContain('Receipt PAID-1');
  const back = element('#pasillo-back');
  expect(back.hidden).toBe(false);
  back.click();
  expect(calls('resources/read').at(-1)?.params?.uri).toBe(page);
  expect(back.hidden).toBe(true);
  const passive = mcpAppHost(html, {});
  passive.output('wallet.get_transfer_status', lookup, { lookup, uiSpec });
  expect(passive.element('main').innerHTML).toContain('PAID-1');
  expect(passive.element('main').innerHTML).not.toContain('data-detail=');
});
