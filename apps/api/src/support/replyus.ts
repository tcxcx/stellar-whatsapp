import { z } from 'zod';
import type { SupportFaqItem } from './faq';

export const DEFAULT_REPLYUS_DESK_ORIGIN = 'https://desk.replyus.contact';
export const REPLYUS_JWT_TTL_SECONDS = 300;
export const SUPPORT_MESSAGE_MAX_CHARS = 2000;

const CHANNEL_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const encoder = new TextEncoder();

export interface SupportEnv {
  readonly ENVIRONMENT?: string;
  readonly REPLYUS_DESK_ORIGIN?: string;
  readonly REPLYUS_PUBLIC_CHANNEL_ID?: string;
  readonly REPLYUS_APP_CHANNEL_ID?: string;
  readonly REPLYUS_APP_SIGNING_KEY?: string;
}

export interface ReplyUsPublicWidgetConfig {
  readonly deskOrigin: string;
  readonly channelId: string;
}

export interface ReplyUsAppChannelConfig {
  readonly deskOrigin: string;
  readonly channelId: string;
  readonly signingKey: string;
}

export const supportMessageInputSchema = z.strictObject({
  id: z.string().uuid(),
  text: z.string().trim().min(1).max(SUPPORT_MESSAGE_MAX_CHARS),
});

export type SupportMessageInput = z.infer<typeof supportMessageInputSchema>;

export const supportMessageSchema = z.object({
  id: z.string().min(1).max(200),
  role: z.enum(['customer', 'agent', 'notice']),
  text: z.string(),
  at: z.string().min(1),
  ai: z.boolean().optional(),
});

export const supportGuideSchema = z.object({
  title: z.string().min(1).max(300),
  summary: z.string().min(1).max(1000),
});

export const replyUsTranscriptSchema = z.object({
  business: z.object({
    name: z.string().min(1).max(200),
    accent: z.string().max(64).nullable().optional(),
  }),
  messages: z.array(supportMessageSchema),
  handoff: z.boolean(),
  checking: z.boolean().optional(),
  replyDueAt: z.string().min(1).optional(),
  guides: z.array(supportGuideSchema).optional(),
});

export type SupportMessage = {
  readonly id: string;
  readonly role: 'customer' | 'agent' | 'notice';
  readonly text: string;
  readonly at: string;
  readonly ai?: true;
};

export type SupportGuide = z.infer<typeof supportGuideSchema>;

export interface SupportTranscript {
  readonly business: { readonly name: string; readonly accent: string | null };
  readonly messages: readonly SupportMessage[];
  readonly handoff: boolean;
  readonly checking: boolean;
  readonly replyDueAt?: string;
  readonly guides?: readonly SupportGuide[];
}

export type SupportTicketUnavailableReason =
  | 'rate_limited'
  | 'channel_unavailable'
  | 'upstream_error';

export type SupportTicketState =
  | { readonly status: 'unconfigured' }
  | { readonly status: 'unavailable'; readonly reason: SupportTicketUnavailableReason }
  | { readonly status: 'ready'; readonly transcript: SupportTranscript };

export interface WalletSupportSnapshot {
  readonly ok: true;
  readonly contactEmail: string;
  readonly faq: readonly SupportFaqItem[];
  readonly ticket: SupportTicketState;
}

export interface WalletSupportSendResult {
  readonly ok: true;
  readonly ticket: Extract<SupportTicketState, { readonly status: 'ready' }>;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/g, '');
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

function parseChannelId(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  return trimmed && CHANNEL_ID_RE.test(trimmed) ? trimmed : null;
}

export function resolveReplyUsPublicConfig(
  env: SupportEnv | undefined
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

export function resolveReplyUsAppConfig(
  env: SupportEnv | undefined
): ReplyUsAppChannelConfig | null {
  const channelId = parseChannelId(env?.REPLYUS_APP_CHANNEL_ID);
  const signingKey = env?.REPLYUS_APP_SIGNING_KEY?.trim();
  if (!channelId || !signingKey || signingKey.length < 16) return null;
  const deskOrigin = parseReplyUsDeskOrigin(
    env?.REPLYUS_DESK_ORIGIN,
    env?.ENVIRONMENT === 'production'
  );
  if (!deskOrigin) return null;
  return { deskOrigin, channelId, signingKey };
}

export async function mintReplyUsSessionToken(input: {
  readonly userId: string;
  readonly workspaceId: string;
  readonly channelId: string;
  readonly signingKey: string;
  readonly now?: Date;
}): Promise<string> {
  const userId = input.userId.trim();
  const workspaceId = input.workspaceId.trim();
  if (!userId || userId.length > 200 || !workspaceId || workspaceId.length > 200)
    throw new Error('INVALID_SUPPORT_IDENTITY');
  const iat = Math.floor((input.now ?? new Date()).getTime() / 1000);
  const header = toBase64Url(encoder.encode(JSON.stringify({ alg: 'HS256' })));
  const payload = toBase64Url(
    encoder.encode(
      JSON.stringify({
        sub: userId,
        workspace: workspaceId,
        aud: input.channelId,
        iat,
        exp: iat + REPLYUS_JWT_TTL_SECONDS,
      })
    )
  );
  const signingInput = `${header}.${payload}`;
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(input.signingKey),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(signingInput));
  return `${signingInput}.${toBase64Url(new Uint8Array(signature))}`;
}

export async function callReplyUsWidget(input: {
  readonly config: ReplyUsAppChannelConfig;
  readonly userId: string;
  readonly workspaceId: string;
  readonly message?: SupportMessageInput;
  readonly includeGuides?: boolean;
  readonly now?: Date;
  readonly fetchImpl?: typeof fetch;
}): Promise<SupportTicketState> {
  const token = await mintReplyUsSessionToken({
    userId: input.userId,
    workspaceId: input.workspaceId,
    channelId: input.config.channelId,
    signingKey: input.config.signingKey,
    now: input.now,
  });
  const endpoint = `${input.config.deskOrigin}/api/widget/${encodeURIComponent(input.config.channelId)}`;
  const body = {
    token,
    ...(input.message ? { message: input.message } : {}),
    ...(input.includeGuides ? { guides: true } : {}),
  };
  const init: RequestInit = {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify(body),
  };
  let response: Response;
  try {
    response = input.fetchImpl
      ? await input.fetchImpl(endpoint, init)
      : await globalThis.fetch(endpoint, init);
  } catch {
    return { status: 'unavailable', reason: 'upstream_error' };
  }
  if (response.status === 429) return { status: 'unavailable', reason: 'rate_limited' };
  if (response.status === 404) return { status: 'unavailable', reason: 'channel_unavailable' };
  if (!response.ok) return { status: 'unavailable', reason: 'upstream_error' };
  const raw = await response.json().catch(() => null);
  const parsed = replyUsTranscriptSchema.safeParse(raw);
  if (!parsed.success) return { status: 'unavailable', reason: 'upstream_error' };
  const data = parsed.data;
  const transcript: SupportTranscript = {
    business: { name: data.business.name, accent: data.business.accent ?? null },
    messages: data.messages.map((item) => ({
      id: item.id,
      role: item.role,
      text: item.text,
      at: item.at,
      ...(item.ai ? { ai: true as const } : {}),
    })),
    handoff: data.handoff,
    checking: data.checking === true,
    ...(data.replyDueAt ? { replyDueAt: data.replyDueAt } : {}),
    ...(data.guides ? { guides: data.guides } : {}),
  };
  return { status: 'ready', transcript };
}
