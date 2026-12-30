import { type PageMessage, pageMessage } from '@stellar-whatsapp/nearby';

const parse = (address: string) => (URL.canParse(address) ? new URL(address) : null);

export function heard(origin: string, from: string, data: string): PageMessage | null {
  // Android's WebMessageListener supplies only the origin. Other bridges include the page URL.
  if (from !== origin && from !== origin + '/') {
    const url = parse(from);
    if (url?.origin !== origin || url.pathname !== '/wallet/phone') return null;
  }
  try {
    return pageMessage.parse(JSON.parse(data));
  } catch {
    return null;
  }
}

type Place = { readonly kind: 'approval' | 'chat' | 'site'; readonly url: string };
/** Where an address from the page leads. Null when the app should not open it. */
export function placeOf(origin: string, address: string): Place | null {
  const url = parse(address);
  if (url?.protocol !== 'https:') return null;
  const isApproval = url.origin === origin && url.pathname.startsWith('/approve/');
  return {
    kind: isApproval ? 'approval' : url.host === 'wa.me' ? 'chat' : 'site',
    url: url.href,
  };
}
