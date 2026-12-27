import { renderQrSvg } from '../../../packages/harness/src/qr';

export function messageUrl(raw: unknown, text: string): string | null {
  if (typeof raw !== 'string' || !/^\+?[1-9]\d{6,14}$/.test(raw)) return null;
  return 'https://wa.me/' + raw.replace(/^\+/, '') + '?text=' + encodeURIComponent(text);
}

export async function messagingNumber() {
  if (!['http:', 'https:'].includes(location.protocol)) return null;
  try {
    const result = await fetch('/v1/pasillo/config', {
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    if (!result.ok) return null;
    const data = await result.json();
    return data.ok === true && messageUrl(data.whatsappNumber, '') ? data.whatsappNumber : null;
  } catch {
    return null;
  }
}

export function messengerQr(text: string | null, label: string) {
  if (!text) return '';
  return renderQrSvg(text, { fg: '#160a31', sizePx: 512, label });
}
