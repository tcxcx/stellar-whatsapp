declare const LOCAL_WHATSAPP: string;

const TEST_NETWORK = new Set(['horizon-testnet.stellar.org', 'soroban-testnet.stellar.org']);
const network = globalThis.fetch;

globalThis.fetch = Object.assign(
  async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.origin === 'https://graph.facebook.com')
      return network(new Request(LOCAL_WHATSAPP + url.pathname + url.search, request));
    if (url.protocol === 'https:' && TEST_NETWORK.has(url.hostname)) return network(request);
    console.warn('[local] refused a call to ' + url.hostname);
    throw new TypeError('Local Pasillo only reaches the Stellar test network.');
  },
  { preconnect() {} }
);
