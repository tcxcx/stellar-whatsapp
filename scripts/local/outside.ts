declare const LOCAL_WHATSAPP: string;
/** Empty unless whoever started this gave a key. */
declare const LOCAL_AI_HOSTS: readonly string[];

const TEST_NETWORK = new Set(['horizon-testnet.stellar.org', 'soroban-testnet.stellar.org']);
const network = globalThis.fetch;

/** Pasillo only tells people that something is unavailable. The Worker log also says why. */
async function testNetwork(request: Request, host: string) {
  const answer = await network(request).catch((error) => {
    console.warn(`[local] ${host} did not answer. ${error}`);
    throw error;
  });
  const reason = answer.ok
    ? await answer
        .clone()
        .json()
        .then((body: any) => body?.error?.message ?? body?.result?.error)
        .catch(() => 'The answer is not JSON.')
    : answer.status !== 404 && answer.status;
  if (reason) console.warn(`[local] ${host} answered with a problem. ${reason}`);
  return answer;
}

globalThis.fetch = Object.assign(
  async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.origin === 'https://graph.facebook.com')
      return network(new Request(LOCAL_WHATSAPP + url.pathname + url.search, request));
    if (url.protocol === 'https:' && TEST_NETWORK.has(url.hostname))
      return testNetwork(request, url.hostname);
    if (url.protocol === 'https:' && LOCAL_AI_HOSTS.includes(url.hostname)) return network(request);
    console.warn('[local] refused a call to ' + url.hostname);
    throw new TypeError('Local Pasillo only reaches the Stellar test network.');
  },
  { preconnect() {} }
);
