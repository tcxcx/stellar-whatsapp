import { expect, test } from 'bun:test';
import { origin, walletPeople } from '../testing/wallet-people';

test('the person asked for money reads the note before paying, on every page that asks them', async () => {
  using f = await walletPeople();
  const { ana, diego } = f;
  const request = await ana.stage({
    action: 'request',
    recipientWaId: diego.wallet.whatsappUserId,
    currency: 'USD',
    amountCents: 1500,
    memo: 'Dinner <b>& wine</b> 0XABCDEF0123456789',
  });
  expect((await ana.approve(request)).status).toBe(200);
  const [link] = await f.store.listClaimablePaymentLinks(ana.wallet.customerId);

  const preview = await diego.get('preview?kind=payment_request&id=' + link!.id);
  expect(await preview.json()).toMatchObject({
    label: 'Ana',
    amountCents: 1500,
    note: 'Dinner <b>& wine</b> 0XABCDEF0123456789',
  });
  const shared = await (await f.app.request(origin + '/pay/' + link!.id, {}, f.env)).text();
  const payment = await diego.stage({ action: 'pay_request', requestId: link!.id });
  const review = await (await f.app.request(payment.url, {}, f.env)).text();
  for (const page of [shared, review]) {
    expect(page).toContain('Dinner &lt;b&gt;&amp; wine&lt;/b&gt; 0XABCD…6789');
    expect(page).not.toContain('<b>& wine');
  }
});

test('a request made without naming anyone can be paid by whoever opens it', async () => {
  using f = await walletPeople();
  const { ana, diego } = f;
  await ana.approve(await ana.stage({ action: 'request', currency: 'USD', amountCents: 900 }));
  const [link] = await f.store.listClaimablePaymentLinks(ana.wallet.customerId);

  const paid = await diego.approve(
    await diego.stage({ action: 'pay_request', requestId: link!.id })
  );
  expect(paid.status).toBe(200);
  expect((await f.store.getClaimablePaymentLink(link!.id))?.status).toBe('claimed');
});
