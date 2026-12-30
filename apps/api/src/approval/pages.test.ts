import { expect, test } from 'bun:test';
import type { ClaimablePaymentLinkRecord } from '@stellar-whatsapp/db';
import { getLocaleBundle } from '@stellar-whatsapp/i18n';
import {
  extractVisibleHtmlText,
  renderOnboardingPageHtml,
  renderClaimPageHtml,
  renderPayPageHtml,
} from './pages';

const link: ClaimablePaymentLinkRecord = {
  id: 'link:test_3',
  kind: 'claimable_link',
  workspaceId: 'private_space',
  senderCustomerId: 'private_id',
  claimCodeHash: 'private_digest',
  recipientHint: '+15550101010',
  note: 'Cinema <img src=x>',
  assetCode: 'USDC',
  amountCents: 9909,
  currency: 'USD',
  escrowMode: 'wallet',
  onchainEscrowId: null,
  status: 'funded',
  txHash: null,
  claimTxHash: null,
  claimedByCustomerId: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  expiresAt: '2026-01-04T00:00:00Z',
};

function claimPage(search: string) {
  const html = renderClaimPageHtml({ link, senderName: 'Ana <V>', bundle: getLocaleBundle('ar') });
  const markup = html.match(/<a id="claim-btn".*?href="([^"]+)".*?>/)?.[0] ?? '';
  const button = { href: markup.match(/href="([^"]+)"/)?.[1], hidden: markup.includes('hidden') };
  const warning = { hidden: true };
  let cleaned = '';
  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? '';
  new Function('window', 'document', script)(
    {
      location: { search, pathname: '/claim/link:test_3' },
      history: {
        replaceState: (_: null, __: string, path: string) => {
          cleaned = path;
        },
      },
    },
    { getElementById: (id: string) => (id === 'claim-btn' ? button : warning) }
  );
  return { html, button, cleaned, warning };
}

test('claim handoff keeps the code out of HTML, payment queries and referrers', () => {
  const code = 'tka_a61Z1_Db2_859a';
  const { html, button, cleaned } = claimPage('?code=' + code);
  expect(html).toContain('dir="rtl"');
  expect(html).toContain('name="referrer" content="no-referrer"');
  expect(html).toContain('Ana &lt;V&gt;');
  expect(html).toContain('Cinema &lt;img src=x&gt;');
  for (const privateValue of [
    code,
    link.senderCustomerId,
    link.workspaceId,
    link.claimCodeHash,
    link.recipientHint!,
  ]) {
    expect(html).not.toContain(privateValue);
  }
  expect(cleaned).toBe('/claim/link:test_3?lang=ar');
  expect(button).toEqual({
    hidden: false,
    href: '/wallet/?lang=ar#claim?id=link%3Atest_3&code=' + code,
  });
});

test('a missing or ambiguous claim code asks for the complete link instead of attempting a claim', () => {
  for (const query of ['', '?code=abc', '?code=abcdefghijkl&code=abcdefghijkz']) {
    const { button, warning } = claimPage(query);
    expect(button.hidden).toBe(true);
    expect(warning.hidden).toBe(false);
  }
});

test('payment requests take the customer to private review and never accept closed requests', () => {
  const requestLink = { ...link, kind: 'payment_request', status: 'open', currency: 'CHF' };
  const bundle = getLocaleBundle('pt');
  const page = (status: string) =>
    renderPayPageHtml({ requestLink: { ...requestLink, status }, requesterName: 'Sofia', bundle });
  const html = page('open');
  expect(html).toContain('href="/wallet/?lang=pt#pay?id=link%3Atest_3"');
  expect(extractVisibleHtmlText(html)).toContain('99.09 CHF');
  expect(extractVisibleHtmlText(html)).not.toContain('$99.09');
  for (const status of ['cancelled', 'paid', 'expired', 'paying']) {
    expect(page(status)).not.toContain('#pay?');
  }
});

test('an account that was not created can be tried again on the same page', async () => {
  const html = renderOnboardingPageHtml({
    sessionId: 'start_2',
    customerId: 'customer',
    displayName: 'Olivia',
    challengeBase64Url: 'YmVnaW4',
    rpId: 'wallet.example',
    bundle: getLocaleBundle('en'),
  });
  const nodes = new Map<string, EventTarget & { hidden: boolean; disabled: boolean }>();
  const getElementById = (id: string) => {
    if (!nodes.has(id))
      nodes.set(
        id,
        Object.assign(new EventTarget(), { hidden: true, disabled: false, textContent: '' })
      );
    return nodes.get(id)!;
  };
  const requests: string[] = [];
  const bytes = new Uint8Array([1]);
  new Function(
    'window',
    'document',
    'navigator',
    'fetch',
    html.match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? ''
  )(
    Object.assign(new EventTarget(), {
      PublicKeyCredential: {},
      location: { origin: 'https://wallet.example', search: '?token=private-grant' },
    }),
    { getElementById },
    {
      credentials: {
        create: async () => ({
          rawId: bytes,
          response: { attestationObject: bytes, clientDataJSON: bytes },
        }),
      },
    },
    async (path: string) => {
      requests.push(path);
      return Response.json({ ok: false, code: 'DEPLOYMENT_UNAVAILABLE' }, { status: 503 });
    }
  );
  getElementById('create-btn').dispatchEvent(new Event('click'));
  await Bun.sleep(0);
  expect(getElementById('error-box')).toMatchObject({
    hidden: false,
    textContent: 'Could not activate your account. Please try again.',
  });
  expect(getElementById('create-btn').disabled).toBeFalse();
  expect(requests).toEqual(['/v1/onboarding/start_2/complete']);
});

test('activation listens for finality, ignores duplicate events after completion and never repeats the registration', async () => {
  const html = renderOnboardingPageHtml({
    sessionId: 'start_1',
    customerId: 'customer',
    displayName: 'Olivia',
    challengeBase64Url: 'YmVnaW4',
    rpId: 'wallet.example',
    bundle: getLocaleBundle('en'),
  });
  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? '';
  class Element extends EventTarget {
    hidden = true;
    textContent = '';
    disabled = false;
    click() {
      this.dispatchEvent(new Event('click'));
    }
  }
  const nodes = new Map<string, Element>();
  const getElementById = (id: string) => {
    if (!nodes.has(id)) nodes.set(id, new Element());
    return nodes.get(id)!;
  };
  const socket = new EventTarget();
  let subscriptions = 0;
  let closed = false;
  const signal = (data: string) => socket.dispatchEvent(new MessageEvent('message', { data }));
  const browser = Object.assign(new EventTarget(), {
    PublicKeyCredential: {},
    location: { origin: 'https://wallet.example', search: '?token=private-grant' },
    WebSocket: class {
      constructor(url: URL) {
        subscriptions++;
        expect(url.href).toBe('wss://wallet.example/v1/ceremonies/start_1/events');
      }
      addEventListener = socket.addEventListener.bind(socket);
      close() {
        closed = true;
      }
    },
  });
  const requests: string[] = [];
  let confirmed = false;
  const serve = async (path: string, init: RequestInit) => {
    requests.push(path);
    if (path === '/v1/onboarding/start_1/complete') {
      expect(init.method).toBe('POST');
      return Response.json({ ok: true, status: 'deploying' }, { status: 202 });
    }
    expect(path).toBe('/v1/ceremonies/start_1/status');
    expect(init.credentials).toBe('same-origin');
    return Response.json({
      ok: true,
      status: confirmed ? 'completed' : 'submitted',
      whatsappReceipt: { ok: false },
    });
  };
  const bytes = new Uint8Array([1]);
  new Function('window', 'document', 'navigator', 'fetch', script)(
    browser,
    { getElementById },
    {
      credentials: {
        create: async ({ publicKey }: CredentialCreationOptions) => {
          // Phones show `name` when they ask for the passkey, so it must be the person's own.
          expect(publicKey?.user.name).toBe('Olivia');
          expect(new TextDecoder().decode(publicKey?.user.id)).toBe('customer');
          return {
            rawId: bytes,
            response: { attestationObject: bytes, clientDataJSON: bytes },
          };
        },
      },
    },
    serve
  );
  getElementById('create-btn').click();
  await Bun.sleep(0);
  expect(getElementById('done-box').hidden).toBeTrue();
  expect(subscriptions).toBe(1);
  expect(requests).toHaveLength(1);
  signal('ready');
  await Bun.sleep(0);
  expect(requests).toHaveLength(2);
  expect(getElementById('done-box').hidden).toBeTrue();
  signal('unknown');
  await Bun.sleep(0);
  expect(requests).toHaveLength(2);
  confirmed = true;
  signal('changed');
  await Bun.sleep(0);
  expect(getElementById('done-box').hidden).toBeFalse();
  expect(getElementById('welcome-missing').hidden).toBeFalse();
  expect(getElementById('refresh-status').hidden).toBeTrue();
  expect(closed).toBeTrue();
  signal('changed');
  await Bun.sleep(0);
  expect(requests).toEqual([
    '/v1/onboarding/start_1/complete',
    '/v1/ceremonies/start_1/status',
    '/v1/ceremonies/start_1/status',
  ]);
});
