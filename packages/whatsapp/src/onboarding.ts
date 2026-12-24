import {
  type ChannelIdentityRecord,
  type HarnessStore,
  hashSecretToken,
  type PendingApprovalRecord,
} from '@stellar-whatsapp/db';
import type {
  ChannelCard,
  ChannelType,
  InboundChannelMessage,
  OutboundChannelReply,
} from './types';

export const OTP_HASH_SALT = 'harness:channel-otp:v1';
export const MAX_OTP_TTL_SECONDS = 600;
export const DEFAULT_OTP_MAX_ATTEMPTS = 5;
export const DEFAULT_OTP_START_LIMIT = 3;
export const DEFAULT_OTP_START_WINDOW_MS = 10 * 60 * 1000;
export const DEFAULT_APPROVAL_INTENT_TTL_SECONDS = 300;

export interface OtpDeliveryPayload {
  readonly channel: ChannelType;
  readonly externalUserId: string;
  readonly email: string;
  readonly code: string;
  readonly expiresAt: string;
}

export interface ChannelOnboardingOptions {
  readonly store: HarnessStore;
  readonly appBaseUrl?: string;
  readonly otpTtlSeconds?: number;
  readonly maxOtpAttempts?: number;
  readonly otpStartRateLimit?: number;
  readonly otpStartWindowMs?: number;
  readonly now?: () => Date;
  readonly deliverOtp?: (payload: OtpDeliveryPayload) => Promise<void> | void;
}

export type OnboardingStepOutcome =
  | {
      readonly kind: 'authenticated';
      readonly identity: ChannelIdentityRecord;
    }
  | {
      readonly kind: 'handled';
      readonly reply: OutboundChannelReply;
    };

export interface MintedApprovalIntent {
  readonly intentId: string;
  readonly token: string;
  readonly approvalUrl: string;
  readonly expiresAt: string;
  readonly card: ChannelCard;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SIX_DIGIT_OTP_RE = /^\d{6}$/;
const LIST_WORKSPACES_RE = /^(?:\/workspaces|my\s+workspaces|list\s+workspaces|workspaces)$/i;
const SWITCH_WORKSPACE_RE = /^(?:\/switch|switch\s+workspace|use\s+workspace)\s+(.+)$/i;

function generateSixDigitOtp(): string {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  const value = (bytes[0] ?? 0) % 1_000_000;
  return value.toString().padStart(6, '0');
}

function generateOpaqueToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

function formatCents(amountCents: number, currency: string): string {
  return `${(amountCents / 100).toFixed(2)} ${currency.toUpperCase()}`;
}

export class ChannelOnboardingCore {
  private readonly store: HarnessStore;
  private readonly appBaseUrl: string;
  private readonly otpTtlSeconds: number;
  private readonly maxOtpAttempts: number;
  private readonly otpStartRateLimit: number;
  private readonly otpStartWindowMs: number;
  private readonly now: () => Date;
  private readonly deliverOtp?: (payload: OtpDeliveryPayload) => Promise<void> | void;
  private readonly otpRequestTimestamps = new Map<string, number[]>();

  constructor(options: ChannelOnboardingOptions) {
    this.store = options.store;
    this.appBaseUrl = (options.appBaseUrl ?? 'http://localhost:3000').replace(/\/+$/, '');
    this.otpTtlSeconds = Math.min(
      Math.max(60, options.otpTtlSeconds ?? MAX_OTP_TTL_SECONDS),
      MAX_OTP_TTL_SECONDS
    );
    this.maxOtpAttempts = options.maxOtpAttempts ?? DEFAULT_OTP_MAX_ATTEMPTS;
    this.otpStartRateLimit = options.otpStartRateLimit ?? DEFAULT_OTP_START_LIMIT;
    this.otpStartWindowMs = options.otpStartWindowMs ?? DEFAULT_OTP_START_WINDOW_MS;
    this.now = options.now ?? (() => new Date());
    this.deliverOtp = options.deliverOtp;
  }

  private checkOtpStartRateLimit(
    channel: ChannelType,
    externalUserId: string,
    nowMs: number
  ): boolean {
    const key = `${channel}:${externalUserId}`;
    const cutoff = nowMs - this.otpStartWindowMs;
    const recent = (this.otpRequestTimestamps.get(key) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= this.otpStartRateLimit) {
      this.otpRequestTimestamps.set(key, recent);
      return false;
    }
    recent.push(nowMs);
    this.otpRequestTimestamps.set(key, recent);
    return true;
  }

  async startEmailOtp(input: {
    channel: ChannelType;
    externalUserId: string;
    email: string;
  }): Promise<
    | { readonly ok: true; readonly expiresAt: string }
    | { readonly ok: false; readonly reason: 'invalid_email' | 'rate_limited' }
  > {
    const email = input.email.trim().toLowerCase();
    if (!EMAIL_RE.test(email)) {
      return { ok: false, reason: 'invalid_email' };
    }
    const nowDate = this.now();
    if (!this.checkOtpStartRateLimit(input.channel, input.externalUserId, nowDate.getTime())) {
      return { ok: false, reason: 'rate_limited' };
    }

    const code = generateSixDigitOtp();
    const codeHash = await hashSecretToken(code, OTP_HASH_SALT);
    const expiresAt = new Date(nowDate.getTime() + this.otpTtlSeconds * 1000).toISOString();

    await this.store.createChannelOtp({
      channel: input.channel,
      externalUserId: input.externalUserId,
      email,
      codeHash,
      expiresAt,
    });

    if (this.deliverOtp) {
      await this.deliverOtp({
        channel: input.channel,
        externalUserId: input.externalUserId,
        email,
        code,
        expiresAt,
      });
    }

    return { ok: true, expiresAt };
  }

  async verifyEmailOtp(input: {
    channel: ChannelType;
    externalUserId: string;
    code: string;
    displayName?: string;
  }): Promise<
    | {
        readonly ok: true;
        readonly identity: ChannelIdentityRecord;
        readonly workspaceName: string;
      }
    | { readonly ok: false; readonly reason: string }
  > {
    const cleaned = input.code.trim();
    if (!SIX_DIGIT_OTP_RE.test(cleaned)) {
      return { ok: false, reason: 'invalid_format' };
    }
    const codeHash = await hashSecretToken(cleaned, OTP_HASH_SALT);
    const nowIso = this.now().toISOString();
    const result = await this.store.verifyAndConsumeChannelOtp({
      channel: input.channel,
      externalUserId: input.externalUserId,
      codeHash,
      nowIso,
      maxAttempts: this.maxOtpAttempts,
    });
    if (!result.ok) {
      return result;
    }

    const existingUser = await this.store.getUserByEmail(result.email);
    const user =
      existingUser ??
      (await this.store.upsertUserByEmail(
        result.email,
        input.displayName ?? result.email.split('@')[0] ?? 'Operator'
      ));

    let memberships = await this.store.listUserWorkspaces(user.id);
    if (memberships.length === 0) {
      const ws = await this.store.createWorkspace({
        name: `${user.displayName}'s Workspace`,
        ownerUserId: user.id,
      });
      memberships = [
        {
          workspaceId: ws.id,
          workspaceName: ws.name,
          role: 'owner',
          plan: ws.plan,
          currency: ws.currency,
        },
      ];
    }

    const primaryWorkspace = memberships[0]!;
    const secondaryMemberships = memberships.slice(1);
    if (secondaryMemberships.length > 0) {
      await Promise.all(
        secondaryMemberships.map((membership) =>
          this.store.linkChannelIdentity({
            workspaceId: membership.workspaceId,
            userId: user.id,
            channel: input.channel,
            externalUserId: input.externalUserId,
            displayName: input.displayName ?? user.displayName,
            setActive: false,
          })
        )
      );
    }
    const activeIdentity = await this.store.linkChannelIdentity({
      workspaceId: primaryWorkspace.workspaceId,
      userId: user.id,
      channel: input.channel,
      externalUserId: input.externalUserId,
      displayName: input.displayName ?? user.displayName,
      setActive: true,
    });

    await this.store.recordAuditEvent({
      workspaceId: primaryWorkspace.workspaceId,
      actorUserId: user.id,
      category: 'channel_onboarding',
      action: 'channel_linked',
      targetType: 'channel_identity',
      targetId: activeIdentity.id,
      metadata: {
        channel: input.channel,
        externalUserId: input.externalUserId,
      },
    });

    return {
      ok: true,
      identity: activeIdentity,
      workspaceName: primaryWorkspace.workspaceName,
    };
  }

  async createApprovalIntentCard(input: {
    approval: PendingApprovalRecord;
    userId: string;
    channel: ChannelType;
    threadId?: string | null;
    ttlSeconds?: number;
  }): Promise<MintedApprovalIntent> {
    const token = generateOpaqueToken();
    const tokenHash = await hashSecretToken(token);
    const intent = await this.store.createApprovalIntent({
      approvalId: input.approval.id,
      workspaceId: input.approval.workspaceId,
      userId: input.userId,
      tokenHash,
      channel: input.channel,
      channelThreadId: input.threadId ?? null,
      ttlSeconds: input.ttlSeconds ?? DEFAULT_APPROVAL_INTENT_TTL_SECONDS,
    });
    const approvalUrl = `${this.appBaseUrl}/approve/${intent.id}?token=${encodeURIComponent(token)}`;
    const card: ChannelCard = {
      title: 'Approval Required',
      subtitle: input.approval.actionType,
      body: input.approval.summary,
      severity: 'warning',
      fields: [
        {
          label: 'Amount',
          value: formatCents(input.approval.amountCents, input.approval.currency),
        },
        { label: 'Approval ID', value: input.approval.id },
        { label: 'Expires', value: intent.expiresAt },
      ],
      actions: [
        {
          kind: 'url',
          label: 'Review & Approve',
          url: approvalUrl,
        },
      ],
    };

    return {
      intentId: intent.id,
      token,
      approvalUrl,
      expiresAt: intent.expiresAt,
      card,
    };
  }

  async handleInbound(message: InboundChannelMessage): Promise<OnboardingStepOutcome> {
    const trimmed = message.text.trim();
    const activeIdentity = await this.store.getActiveChannelIdentity(
      message.channel,
      message.externalUserId
    );

    if (!activeIdentity) {
      if (SIX_DIGIT_OTP_RE.test(trimmed)) {
        const verified = await this.verifyEmailOtp({
          channel: message.channel,
          externalUserId: message.externalUserId,
          code: trimmed,
          displayName: message.displayName,
        });
        if (!verified.ok) {
          const reasonCopy =
            verified.reason === 'too_many_attempts'
              ? 'Too many incorrect attempts. Send your work email again to request a fresh code.'
              : verified.reason === 'expired'
                ? 'That verification code expired. Send your work email again for a fresh code.'
                : 'Invalid verification code. Double-check the 6-digit code or send your work email to start over.';
          return {
            kind: 'handled',
            reply: {
              channel: message.channel,
              threadId: message.threadId,
              text: reasonCopy,
              outcomeReaction: 'clarify',
            },
          };
        }

        return {
          kind: 'handled',
          reply: {
            channel: message.channel,
            threadId: message.threadId,
            text: `Linked to ${verified.workspaceName}. Ask anything, or say "my workspaces" to switch workspaces.`,
            outcomeReaction: 'celebrate',
            card: {
              title: 'Channel Linked',
              body: `Active workspace: ${verified.workspaceName}`,
              severity: 'success',
              actions: [
                {
                  kind: 'reply',
                  id: 'list_workspaces',
                  label: 'My Workspaces',
                  value: 'my workspaces',
                },
              ],
            },
          },
        };
      }

      if (EMAIL_RE.test(trimmed)) {
        const started = await this.startEmailOtp({
          channel: message.channel,
          externalUserId: message.externalUserId,
          email: trimmed,
        });
        if (!started.ok && started.reason === 'rate_limited') {
          return {
            kind: 'handled',
            reply: {
              channel: message.channel,
              threadId: message.threadId,
              text: 'Too many verification requests. Please wait a few minutes before requesting another code.',
              outcomeReaction: 'error',
            },
          };
        }
        return {
          kind: 'handled',
          reply: {
            channel: message.channel,
            threadId: message.threadId,
            text: 'If that email can access a workspace, a 6-digit verification code has been sent. Reply with the 6-digit code within 10 minutes.',
            outcomeReaction: 'clarify',
          },
        };
      }

      return {
        kind: 'handled',
        reply: {
          channel: message.channel,
          threadId: message.threadId,
          text: 'Welcome! Reply with your work email to receive a one-time 6-digit code and link your workspace.',
          outcomeReaction: 'clarify',
          card: {
            title: 'Link Your Workspace',
            body: 'Send your work email address here to start one-time 6-digit verification.',
            severity: 'info',
          },
        },
      };
    }

    if (LIST_WORKSPACES_RE.test(trimmed)) {
      const workspaces = await this.store.listUserWorkspaces(activeIdentity.userId);
      const lines = workspaces.map((ws) => {
        const marker = ws.workspaceId === activeIdentity.workspaceId ? ' (active)' : '';
        return `- ${ws.workspaceName}${marker} [${ws.role}]`;
      });
      const switchActions = workspaces
        .filter((ws) => ws.workspaceId !== activeIdentity.workspaceId)
        .slice(0, 3)
        .map((ws) => ({
          kind: 'reply' as const,
          id: `switch_${ws.workspaceId}`,
          label: ws.workspaceName.slice(0, 20),
          value: `switch workspace ${ws.workspaceName}`,
        }));

      return {
        kind: 'handled',
        reply: {
          channel: message.channel,
          threadId: message.threadId,
          text:
            lines.length > 0
              ? `Your workspaces:\n${lines.join('\n')}\nReply "switch workspace <name>" to switch.`
              : 'No workspaces found for your account.',
          outcomeReaction: 'done',
          card: {
            title: 'Workspaces',
            body: lines.join('\n') || 'No workspaces found.',
            severity: 'info',
            actions: switchActions,
          },
        },
      };
    }

    const switchMatch = SWITCH_WORKSPACE_RE.exec(trimmed);
    if (switchMatch) {
      const query = (switchMatch[1] ?? '').trim().toLowerCase();
      const memberships = await this.store.listUserWorkspaces(activeIdentity.userId);
      const target = memberships.find(
        (ws) =>
          ws.workspaceName.toLowerCase() === query ||
          ws.workspaceId.toLowerCase() === query ||
          ws.workspaceName.toLowerCase().includes(query)
      );
      if (!target) {
        return {
          kind: 'handled',
          reply: {
            channel: message.channel,
            threadId: message.threadId,
            text: `Workspace "${switchMatch[1]?.trim()}" not found. Reply "my workspaces" to view your available workspaces.`,
            outcomeReaction: 'clarify',
          },
        };
      }

      await this.store.linkChannelIdentity({
        workspaceId: target.workspaceId,
        userId: activeIdentity.userId,
        channel: message.channel,
        externalUserId: message.externalUserId,
        displayName: activeIdentity.displayName,
        setActive: true,
      });
      await this.store.setActiveWorkspaceForChannel(
        message.channel,
        message.externalUserId,
        target.workspaceId
      );
      await this.store.recordAuditEvent({
        workspaceId: target.workspaceId,
        actorUserId: activeIdentity.userId,
        category: 'channel_onboarding',
        action: 'workspace_switched',
        targetType: 'workspace',
        targetId: target.workspaceId,
        metadata: {
          channel: message.channel,
          externalUserId: message.externalUserId,
        },
      });

      return {
        kind: 'handled',
        reply: {
          channel: message.channel,
          threadId: message.threadId,
          text: `Switched active workspace to ${target.workspaceName}.`,
          outcomeReaction: 'done',
        },
      };
    }

    return {
      kind: 'authenticated',
      identity: activeIdentity,
    };
  }
}
