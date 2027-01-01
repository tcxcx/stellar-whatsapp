export const DEFAULT_REPLYUS_DESK_ORIGIN = 'https://desk.replyus.contact';

const CHANNEL_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export interface SupportPublicEnv {
  readonly ENVIRONMENT?: string;
  readonly REPLYUS_DESK_ORIGIN?: string;
  readonly REPLYUS_PUBLIC_CHANNEL_ID?: string;
}

export interface ReplyUsPublicWidgetConfig {
  readonly deskOrigin: string;
  readonly channelId: string;
}

export function parseReplyUsDeskOrigin(
  raw: string | undefined,
  isProduction: boolean
): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return DEFAULT_REPLYUS_DESK_ORIGIN;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash)
    return null;
  if (parsed.protocol === 'https:') return parsed.origin;
  if (!isProduction && parsed.protocol === 'http:' && LOCAL_HOSTS.has(parsed.hostname))
    return parsed.origin;
  return null;
}

export function parseChannelId(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  return trimmed && CHANNEL_ID_RE.test(trimmed) ? trimmed : null;
}

export function resolveReplyUsPublicConfig(
  env: SupportPublicEnv | undefined
): ReplyUsPublicWidgetConfig | null {
  const channelId = parseChannelId(env?.REPLYUS_PUBLIC_CHANNEL_ID);
  if (!channelId) return null;
  const deskOrigin = parseReplyUsDeskOrigin(
    env?.REPLYUS_DESK_ORIGIN,
    env?.ENVIRONMENT === 'production'
  );
  if (!deskOrigin) return null;
  return { deskOrigin, channelId };
}
