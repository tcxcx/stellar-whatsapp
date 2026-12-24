import type { HarnessStore, PendingApprovalRecord } from '@stellar-whatsapp/db';
import {
  runAgentTurn,
  type RunAgentTurnInput,
  type TurnReactionOutcome,
} from '@stellar-whatsapp/intelligence';
import { whatsappAdapter } from './adapters/whatsapp';
import { ChannelOnboardingCore, type OtpDeliveryPayload } from './onboarding';
import { classifyInboundReaction, OUTCOME_EMOJI_MAP } from './reactions';
import { createMemoryWebhookReplayStore, type WebhookReplayStore } from './replay';
import type {
  ChannelAdapterConfig,
  ChannelCard,
  ChannelReactionOutcome,
  ChannelType,
  ChannelUiAdapter,
  InboundChannelMessage,
  OutboundChannelReply,
} from './types';

export interface ChannelAgentTurnResult {
  readonly text: string;
  readonly toolCalls?: readonly unknown[];
  readonly stagedApprovals?: readonly PendingApprovalRecord[];
  readonly uiSpecs?: readonly unknown[];
  readonly reactionOutcome?: TurnReactionOutcome | ChannelReactionOutcome;
  readonly injectionFlagged?: boolean;
  readonly traceId?: string;
}

export type AgentTurnRunner = (input: RunAgentTurnInput) => Promise<ChannelAgentTurnResult>;

export interface ChannelBotDeps {
  readonly store: HarnessStore;
  readonly appBaseUrl?: string;
  readonly adapterConfig?: ChannelAdapterConfig;
  readonly deliverOtp?: (payload: OtpDeliveryPayload) => Promise<void> | void;
  readonly now?: () => Date;
  readonly runTurn?: AgentTurnRunner;
  readonly replayStore?: WebhookReplayStore;
  readonly replayTtlSeconds?: number;
}

export const CHANNEL_ADAPTERS: Readonly<Record<ChannelType, ChannelUiAdapter>> = {
  whatsapp: whatsappAdapter,
};

export function getChannelAdapter(channel: ChannelType): ChannelUiAdapter {
  return CHANNEL_ADAPTERS[channel];
}

function mapTurnOutcomeToChannelReaction(
  outcome: TurnReactionOutcome | ChannelReactionOutcome | undefined,
  hasStagedApprovals: boolean
): ChannelReactionOutcome {
  if (hasStagedApprovals) return 'pending_approval';
  switch (outcome) {
    case 'done':
    case 'pending_approval':
    case 'celebrate':
    case 'clarify':
    case 'error':
      return outcome;
    case 'completed':
      return 'done';
    case 'approval_staged':
      return 'pending_approval';
    case 'refused_unsafe':
      return 'clarify';
    default:
      return 'done';
  }
}

export interface ChannelBot {
  readonly onboarding: ChannelOnboardingCore;
  handleMessage(message: InboundChannelMessage): Promise<{
    readonly reply: OutboundChannelReply;
    readonly rendered: unknown;
  }>;
  handleWebhookRequest(channel: ChannelType, request: Request): Promise<Response>;
}

export function createChannelBot(deps: ChannelBotDeps): ChannelBot {
  const appBaseUrl = (deps.appBaseUrl ?? 'http://localhost:3000').replace(/\/+$/, '');
  const onboarding = new ChannelOnboardingCore({
    store: deps.store,
    appBaseUrl,
    deliverOtp: deps.deliverOtp,
    now: deps.now,
  });
  const adapterConfig: ChannelAdapterConfig = deps.adapterConfig ?? {};
  const runTurn: AgentTurnRunner = deps.runTurn ?? ((input) => runAgentTurn(input));
  const nowFn = deps.now ?? (() => new Date());
  const replayStore = deps.replayStore ?? createMemoryWebhookReplayStore();
  const replayTtlSeconds = deps.replayTtlSeconds ?? 86_400;

  async function handleMessage(message: InboundChannelMessage): Promise<{
    readonly reply: OutboundChannelReply;
    readonly rendered: unknown;
  }> {
    const adapter = getChannelAdapter(message.channel);
    const reactionPlan = classifyInboundReaction({
      text: message.text,
      attachments: message.attachments,
    });

    const step = await onboarding.handleInbound(message);
    if (step.kind === 'handled') {
      const outcome = step.reply.outcomeReaction ?? 'done';
      const reply: OutboundChannelReply = {
        ...step.reply,
        receiveReactionEmoji: reactionPlan.receiveEmoji,
        outcomeReaction: outcome,
        outcomeReactionEmoji: OUTCOME_EMOJI_MAP[outcome],
      };
      return {
        reply,
        rendered: adapter.renderReply(reply),
      };
    }

    const turn = await runTurn({
      message: message.text,
      store: deps.store,
      workspaceId: step.identity.workspaceId,
      actorId: step.identity.userId,
      actorDisplayName: step.identity.displayName ?? message.displayName,
      scope: 'workspace',
      channel: message.channel,
      sessionId: `${message.channel}:${message.threadId}`,
      threadId: message.threadId,
    });

    const stagedList = turn.stagedApprovals ?? [];
    const mintedIntents = await Promise.all(
      stagedList.map(async (approval) => {
        const resolved =
          approval && typeof approval.id === 'string'
            ? ((await deps.store.getPendingApproval(approval.id)) ?? approval)
            : null;
        if (!resolved) return null;
        return onboarding.createApprovalIntentCard({
          approval: resolved,
          userId: step.identity.userId,
          channel: message.channel,
          threadId: message.threadId,
        });
      })
    );
    const cards: ChannelCard[] = [];
    const approvalUrls: string[] = [];
    for (const minted of mintedIntents) {
      if (!minted) continue;
      cards.push(minted.card);
      approvalUrls.push(minted.approvalUrl);
    }

    const outcome = mapTurnOutcomeToChannelReaction(turn.reactionOutcome, cards.length > 0);

    const reply: OutboundChannelReply = {
      channel: message.channel,
      threadId: message.threadId,
      text: turn.text,
      ...(cards.length === 1 ? { card: cards[0] } : {}),
      ...(cards.length > 0 ? { cards } : {}),
      ...(approvalUrls.length > 0 ? { approvalUrls } : {}),
      receiveReactionEmoji: reactionPlan.receiveEmoji,
      outcomeReaction: outcome,
      outcomeReactionEmoji: OUTCOME_EMOJI_MAP[outcome],
      traceId: turn.traceId,
    };

    return {
      reply,
      rendered: adapter.renderReply(reply),
    };
  }

  async function handleWebhookRequest(channel: ChannelType, request: Request): Promise<Response> {
    const adapter = getChannelAdapter(channel);
    const rawBody = request.method.toUpperCase() === 'GET' ? '' : await request.text();

    const verified = await adapter.verifyRequest(request, rawBody, adapterConfig);
    if (!verified.ok) {
      return new Response(JSON.stringify({ ok: false, channel, error: verified.reason }), {
        status: verified.status,
        headers: { 'content-type': 'application/json' },
      });
    }

    const parsed = await adapter.parseWebhook(request, rawBody, adapterConfig);
    if (parsed.kind === 'challenge') {
      return parsed.response;
    }
    if (parsed.kind === 'ignored') {
      return new Response(
        JSON.stringify({ ok: true, channel, ignored: true, reason: parsed.reason }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }
      );
    }

    const isFresh = await replayStore.markIfFresh(
      parsed.message.externalMessageId,
      replayTtlSeconds,
      nowFn().getTime()
    );
    if (!isFresh) {
      return new Response(
        JSON.stringify({
          ok: true,
          channel,
          ignored: true,
          duplicate: true,
          replayBlocked: true,
          reason: 'duplicate_message_replay',
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }
      );
    }

    const { reply, rendered } = await handleMessage(parsed.message);
    return new Response(
      JSON.stringify({
        ok: true,
        channel,
        reply,
        rendered,
      }),
      {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }
    );
  }

  return {
    onboarding,
    handleMessage,
    handleWebhookRequest,
  };
}

export async function handleChannelWebhookRequest(
  channel: ChannelType,
  request: Request,
  deps: ChannelBotDeps
): Promise<Response> {
  const bot = createChannelBot(deps);
  return bot.handleWebhookRequest(channel, request);
}

export const createWhatsAppBot = createChannelBot;

export async function handleWhatsAppWebhookRequest(
  request: Request,
  deps: ChannelBotDeps
): Promise<Response> {
  return handleChannelWebhookRequest('whatsapp', request, deps);
}
