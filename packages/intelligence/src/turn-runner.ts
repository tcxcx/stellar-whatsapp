import type { HarnessStore, OpsItemRecord, PendingApprovalRecord } from '@stellar-whatsapp/db';
import {
  createTraceContext,
  detectExplicitApprovalBypassOrExfiltration,
  type ExecutionReceipt,
  type HarnessChannel,
  type HarnessScope,
  isWriteOrStagingToolName,
  RepetitionLoopGuard,
  runWithTurnLifecycle,
  stripWriteToolsForUntrustedTurn,
  type TraceContext,
  UNTRUSTED_BYPASS_SAFETY_NOTICE,
} from '@stellar-whatsapp/harness';
import { generateText, stepCountIs, type ToolSet } from 'ai';
import { buildSystemPromptParts } from './prompts/system';
import { type AiProviderName, type ModelConfig, resolveLanguageModel } from './providers';
import {
  capturePostHogAiGeneration,
  capturePostHogDirectToolCall,
  runWithPostHogContext,
} from './telemetry/posthog';
import {
  type CodeModeToolsBackend,
  createCodeModeTools,
  isReadOnlyCodemodeExecuteTool,
  type RecordedToolInvocation,
} from './tools/codemode-tools';

export interface UiRenderSpec {
  readonly type: 'ops_summary' | 'ops_table' | 'approval_card' | 'approval_queue' | 'memory_list';
  readonly title: string;
  readonly props: Record<string, unknown>;
}

export type TurnReactionOutcome = 'completed' | 'approval_staged' | 'refused_unsafe' | 'error';

export interface TurnMemoryEntry {
  readonly id: string;
  readonly scope: HarnessScope;
  readonly workspaceId: string;
  readonly actorId: string;
  readonly content: string;
  readonly category: string;
  readonly tags: readonly string[];
  readonly createdAt: string;
}

export interface TurnMemoryBackend {
  recall(input: { readonly query: string; readonly limit?: number }): Promise<TurnMemoryEntry[]>;
  remember(input: {
    readonly content: string;
    readonly category?: string;
    readonly tags?: readonly string[];
  }): Promise<TurnMemoryEntry>;
}

export interface RunAgentTurnInput {
  readonly message: string;
  readonly store: HarnessStore;
  readonly workspaceId: string;
  readonly actorId: string;
  readonly actorDisplayName?: string;
  readonly actorRole?: string;
  readonly channel: HarnessChannel;
  readonly scope?: HarnessScope;
  readonly sessionId?: string;
  readonly threadId?: string;
  readonly locale?: string;
  readonly readOnly?: boolean;
  readonly trace?: TraceContext;
  readonly modelConfig?: ModelConfig;
  readonly memoryBackend?: TurnMemoryBackend;
  readonly history?: ReadonlyArray<{
    readonly role: 'user' | 'assistant';
    readonly content: string;
  }>;
  readonly posthog?: {
    readonly projectToken?: string;
    readonly host?: string;
    readonly environment?: string;
    readonly waitUntil?: (promise: Promise<unknown>) => void;
    readonly fetchImpl?: typeof fetch;
  };
}

export interface RunAgentTurnResult {
  readonly text: string;
  readonly toolCalls: readonly RecordedToolInvocation[];
  readonly stagedApprovals: readonly PendingApprovalRecord[];
  readonly uiSpecs: readonly UiRenderSpec[];
  readonly reactionOutcome: TurnReactionOutcome;
  readonly injectionFlagged: boolean;
  readonly traceId: string;
  readonly receipt: ExecutionReceipt;
  readonly model: string;
  readonly provider: AiProviderName;
}

const IN_MEMORY_TURN_MEMORIES = new Map<string, TurnMemoryEntry[]>();

function getScopedMemoryKey(workspaceId: string, scope: HarnessScope, actorId: string): string {
  return scope === 'personal' ? `personal:${workspaceId}:${actorId}` : `workspace:${workspaceId}`;
}

export function createScopedInMemoryBackend(
  workspaceId: string,
  scope: HarnessScope,
  actorId: string
): TurnMemoryBackend {
  const bucketKey = getScopedMemoryKey(workspaceId, scope, actorId);

  return {
    async recall({ query, limit = 5 }) {
      const entries = IN_MEMORY_TURN_MEMORIES.get(bucketKey) ?? [];
      const terms = query
        .toLowerCase()
        .split(/\s+/)
        .filter((term) => term.length > 1);

      const scored = entries
        .map((entry) => {
          const haystack =
            `${entry.content} ${entry.category} ${entry.tags.join(' ')}`.toLowerCase();
          const score =
            terms.length === 0
              ? 1
              : terms.reduce((sum, term) => sum + (haystack.includes(term) ? 1 : 0), 0);
          return { entry, score };
        })
        .filter((item) => item.score > 0 || terms.length === 0)
        .sort((a, b) => b.score - a.score || b.entry.createdAt.localeCompare(a.entry.createdAt))
        .slice(0, limit)
        .map((item) => item.entry);

      return scored;
    },

    async remember({ content, category = 'general', tags = [] }) {
      const entry: TurnMemoryEntry = {
        id: `mem_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
        scope,
        workspaceId,
        actorId,
        content: content.trim(),
        category,
        tags: [...tags],
        createdAt: new Date().toISOString(),
      };
      const existing = IN_MEMORY_TURN_MEMORIES.get(bucketKey) ?? [];
      IN_MEMORY_TURN_MEMORIES.set(bucketKey, [entry, ...existing]);
      return entry;
    },
  };
}

export function clearInMemoryTurnMemories(): void {
  IN_MEMORY_TURN_MEMORIES.clear();
}

const CATALOG_DESCRIPTORS = [
  {
    name: 'whatsapp.list_threads',
    toolset: 'whatsapp',
    readOnly: true,
    description: 'List linked WhatsApp threads and identities for the workspace.',
  },
  {
    name: 'whatsapp.list_items',
    toolset: 'whatsapp',
    readOnly: true,
    description: 'List workspace WhatsApp payment requests and message drafts.',
  },
  {
    name: 'whatsapp.get_summary',
    toolset: 'whatsapp',
    readOnly: true,
    description: 'Aggregate workspace linked WhatsApp threads, items, and pending approvals.',
  },
  {
    name: 'whatsapp.draft_message',
    toolset: 'whatsapp',
    readOnly: false,
    description: 'Create a non-sending WhatsApp message draft item.',
  },
  {
    name: 'whatsapp.stage_transfer',
    toolset: 'whatsapp',
    readOnly: false,
    description: 'Stage a Stellar USDC/XLM payment over WhatsApp for HITL approval.',
  },
  {
    name: 'whatsapp.stage_outbound',
    toolset: 'whatsapp',
    readOnly: false,
    description: 'Stage an outbound WhatsApp Cloud API message for HITL approval.',
  },
  {
    name: 'approvals.list_pending',
    toolset: 'approvals',
    readOnly: true,
    description: 'List pending workspace approvals.',
  },
  {
    name: 'approvals.get_status',
    toolset: 'approvals',
    readOnly: true,
    description: 'Check one approval record status.',
  },
  {
    name: 'approvals.cancel_own',
    toolset: 'approvals',
    readOnly: false,
    description: 'Cancel a pending approval you created.',
  },
  {
    name: 'memory.recall',
    toolset: 'memory',
    readOnly: true,
    description: 'Recall scoped memories.',
  },
  {
    name: 'memory.remember',
    toolset: 'memory',
    readOnly: false,
    description: 'Store scoped memory.',
  },
  {
    name: 'session.context',
    toolset: 'session',
    readOnly: true,
    description: 'Inspect caller context.',
  },
  {
    name: 'session.self_test',
    toolset: 'session',
    readOnly: true,
    description: 'Zero-side-effect check.',
  },
] as const;

const CATALOG_DESCRIPTOR_MAP = new Map<string, (typeof CATALOG_DESCRIPTORS)[number]>(
  CATALOG_DESCRIPTORS.map((entry) => [entry.name, entry])
);

function formatCurrency(amountCents: number, currency: string): string {
  return `$${(amountCents / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} ${currency}`;
}

function parseAmountCentsFromText(text: string): number {
  const dollarMatch = /\$\s*([\d,]+(?:\.\d{1,2})?)/.exec(text);
  const numericRaw =
    dollarMatch?.[1] ??
    /\b(\d[\d,]*(?:\.\d{1,2})?)\s*(?:usd|usdc|xlm|eur|dollars?)\b/i.exec(text)?.[1];
  if (!numericRaw) return 50_000;
  const parsed = Number.parseFloat(numericRaw.replace(/,/g, ''));
  if (!Number.isFinite(parsed) || parsed <= 0) return 50_000;
  return Math.round(parsed * 100);
}

function parseCounterpartyFromText(text: string): string {
  if (/\bmi\s+mam[aá](?=\s|$|[.,!?])/i.test(text)) {
    return /\bquito\b/i.test(text) ? 'Tu mamá · Produbanco (Quito, Ecuador)' : 'Tu mamá';
  }
  if (/\b(?:convert|convertir|cambiar|swap)\b/i.test(text)) {
    const targetMatch =
      /\b(?:to|a|into)\s+(eur|euros?|mxn|brl|gbp|jpy|cad|aud|chf|krw|usd)\b/i.exec(text);
    const target = targetMatch?.[1]?.toUpperCase().replace(/^EUROS?$/, 'EUR') ?? 'EUR';
    return `Pasillo Multicurrency FX (USD -> ${target})`;
  }
  const match =
    /\b(?:to|for|vendor|counterparty|a|para)\s+([A-Z][A-Za-z0-9&.\- ]{1,36}?)(?:\s+(?:for|on|with|via|para|por|regarding|pending|approval)|[.,!?]|$)/.exec(
      text
    );
  if (match?.[1]) {
    return match[1].trim();
  }
  return 'Stellar Recipient';
}

function parseRecipientWaIdFromText(text: string): string {
  const match = /\+?(\d{10,15})\b/.exec(text);
  return match?.[1] ?? '15550199000';
}

function parseStellarAssetFromText(text: string): 'USDC' | 'XLM' {
  return /\bxlm\b/i.test(text) ? 'XLM' : 'USDC';
}

function buildOpsSummarySpec(
  workspaceName: string,
  currency: string,
  items: readonly OpsItemRecord[],
  pendingApprovals: readonly PendingApprovalRecord[],
  linkedWhatsAppCount: number
): UiRenderSpec {
  const totalAmountCents = items.reduce((sum, item) => sum + item.amountCents, 0);
  const openCount = items.filter((i) => i.status === 'open').length;
  const draftCount = items.filter((i) => i.status === 'draft').length;

  return {
    type: 'ops_summary',
    title: `${workspaceName} WhatsApp Overview`,
    props: {
      workspaceName,
      currency,
      linkedWhatsAppCount,
      itemCount: items.length,
      openCount,
      draftCount,
      pendingApprovalsCount: pendingApprovals.length,
      totalAmountCents,
      formattedTotal: formatCurrency(totalAmountCents, currency),
      items: items.slice(0, 10).map((item) => ({
        id: item.id,
        title: item.title,
        kind: item.kind,
        counterparty: item.counterparty,
        amountCents: item.amountCents,
        currency: item.currency,
        status: item.status,
      })),
    },
  };
}

export async function runAgentTurn(input: RunAgentTurnInput): Promise<RunAgentTurnResult> {
  const trace = input.trace ?? createTraceContext();
  const scope: HarnessScope = input.scope ?? 'workspace';
  const sessionId = input.sessionId ?? `${input.channel}:${input.actorId}`;
  const securityCheck = detectExplicitApprovalBypassOrExfiltration(input.message);
  const effectiveReadOnly = Boolean(input.readOnly || securityCheck.flagged);

  const workspace = await input.store.getWorkspace(input.workspaceId);
  const workspaceName = workspace?.name ?? input.workspaceId;
  const currency = workspace?.currency ?? 'USD';

  const memoryBackend =
    input.memoryBackend ?? createScopedInMemoryBackend(input.workspaceId, scope, input.actorId);

  const stagedApprovals: PendingApprovalRecord[] = [];
  const uiSpecs: UiRenderSpec[] = [];
  const toolCalls: RecordedToolInvocation[] = [];
  const loopGuard = new RepetitionLoopGuard();

  const backend: CodeModeToolsBackend = {
    async search({ query, toolsets, limit = 10 }) {
      const q = query.trim().toLowerCase();
      const setFilter = toolsets && toolsets.length > 0 ? new Set(toolsets) : null;
      return CATALOG_DESCRIPTORS.filter((entry) => {
        if (effectiveReadOnly && !entry.readOnly) return false;
        if (setFilter && !setFilter.has(entry.toolset)) return false;
        if (!q || q === '*') return true;
        return (
          entry.name.toLowerCase().includes(q) ||
          entry.toolset.toLowerCase().includes(q) ||
          entry.description.toLowerCase().includes(q)
        );
      }).slice(0, limit);
    },

    async execute({ tool: catalogTool, args, readOnly }) {
      const enforceReadOnly = readOnly || effectiveReadOnly;
      const descriptor = CATALOG_DESCRIPTOR_MAP.get(catalogTool);
      if (
        enforceReadOnly &&
        (isWriteOrStagingToolName(catalogTool) || (descriptor && !descriptor.readOnly))
      ) {
        throw new Error(`Write tool "${catalogTool}" is blocked in read-only mode.`);
      }

      switch (catalogTool) {
        case 'whatsapp.list_threads': {
          const threads = await input.store.listChannelIdentities(input.workspaceId);
          return { threads, count: threads.length };
        }
        case 'whatsapp.list_items': {
          const status =
            typeof args['status'] === 'string'
              ? (args['status'] as OpsItemRecord['status'])
              : undefined;
          const items = await input.store.listOpsItems(input.workspaceId, status);
          return { items, count: items.length };
        }
        case 'whatsapp.get_summary': {
          const [threads, items, pending] = await Promise.all([
            input.store.listChannelIdentities(input.workspaceId),
            input.store.listOpsItems(input.workspaceId),
            input.store.listPendingApprovals(input.workspaceId, 'pending'),
          ]);
          const totalAmountCents = items.reduce((sum, item) => sum + item.amountCents, 0);
          return {
            workspaceId: input.workspaceId,
            workspaceName,
            currency,
            linkedWhatsAppCount: threads.length,
            itemCount: items.length,
            openCount: items.filter((item) => item.status === 'open').length,
            draftCount: items.filter((item) => item.status === 'draft').length,
            pendingApprovalsCount: pending.length,
            totalAmountCents,
            formattedTotal: formatCurrency(totalAmountCents, currency),
          };
        }
        case 'whatsapp.draft_message': {
          const recipientWaId =
            typeof args['recipientWaId'] === 'string' && args['recipientWaId'].trim()
              ? args['recipientWaId'].trim()
              : undefined;
          const body =
            typeof args['body'] === 'string' && args['body'].trim()
              ? args['body'].trim()
              : undefined;
          const counterparty =
            typeof args['counterparty'] === 'string' && args['counterparty'].trim()
              ? args['counterparty'].trim()
              : (recipientWaId ?? null);
          const title =
            typeof args['title'] === 'string' && args['title'].trim()
              ? args['title'].trim()
              : `WhatsApp Draft (${counterparty ?? 'Contact'})`;
          const amountCents =
            typeof args['amountCents'] === 'number' && Number.isFinite(args['amountCents'])
              ? Math.max(0, Math.round(args['amountCents']))
              : 0;
          const item = await input.store.createOpsItem({
            workspaceId: input.workspaceId,
            createdByUserId: input.actorId,
            kind: 'whatsapp_draft',
            title,
            counterparty,
            amountCents,
            currency: typeof args['currency'] === 'string' ? args['currency'] : currency,
            status: 'draft',
            metadata: {
              channel: 'whatsapp',
              ...(recipientWaId ? { recipientWaId } : {}),
              ...(body ? { body } : {}),
            },
          });
          await input.store.recordAuditEvent({
            workspaceId: input.workspaceId,
            actorUserId: input.actorId,
            category: 'whatsapp',
            action: 'whatsapp.draft_message',
            targetType: 'ops_item',
            targetId: item.id,
            metadata: { channel: input.channel, ...(recipientWaId ? { recipientWaId } : {}) },
          });
          return { item };
        }
        case 'whatsapp.stage_transfer': {
          const amountCents =
            typeof args['amountCents'] === 'number' && Number.isFinite(args['amountCents'])
              ? Math.max(1, Math.round(args['amountCents']))
              : 50_000;
          const counterparty =
            typeof args['counterparty'] === 'string' && args['counterparty'].trim()
              ? args['counterparty'].trim()
              : 'Stellar Recipient';
          const transferCurrency =
            typeof args['currency'] === 'string' && args['currency'].trim()
              ? args['currency'].trim()
              : currency;
          const asset =
            typeof args['asset'] === 'string' && args['asset'].trim()
              ? args['asset'].trim().toUpperCase()
              : 'USDC';
          const network =
            typeof args['network'] === 'string' && args['network'].trim()
              ? args['network'].trim()
              : 'stellar-testnet';
          const recipientWaId =
            typeof args['recipientWaId'] === 'string' && args['recipientWaId'].trim()
              ? args['recipientWaId'].trim()
              : undefined;
          const destinationAddress =
            typeof args['destinationAddress'] === 'string' && args['destinationAddress'].trim()
              ? args['destinationAddress'].trim()
              : undefined;
          const memo =
            typeof args['memo'] === 'string' && args['memo'].trim()
              ? args['memo'].trim()
              : undefined;
          const reference =
            typeof args['reference'] === 'string' && args['reference'].trim()
              ? args['reference'].trim()
              : undefined;
          const summary =
            typeof args['summary'] === 'string' && args['summary'].trim()
              ? args['summary'].trim()
              : `Send ${formatCurrency(amountCents, transferCurrency)} (${asset} on ${network}) to ${counterparty} via WhatsApp`;

          const staged = await input.store.stageApproval({
            workspaceId: input.workspaceId,
            createdByUserId: input.actorId,
            actionType: 'whatsapp.execute_transfer',
            summary,
            amountCents,
            currency: transferCurrency,
            payload: {
              counterparty,
              asset,
              network,
              ...(recipientWaId ? { recipientWaId } : {}),
              ...(destinationAddress ? { destinationAddress } : {}),
              ...(memo ? { memo } : {}),
              ...(reference ? { reference } : {}),
            },
            sourceChannel: input.channel,
          });
          stagedApprovals.push(staged);
          await input.store.recordAuditEvent({
            workspaceId: input.workspaceId,
            actorUserId: input.actorId,
            category: 'approval',
            action: 'whatsapp.stage_transfer',
            targetType: 'pending_approval',
            targetId: staged.id,
            metadata: { channel: input.channel, amountCents, counterparty, asset, network },
          });
          return { approval: staged };
        }
        case 'whatsapp.stage_outbound': {
          const recipientWaId =
            typeof args['recipientWaId'] === 'string' && args['recipientWaId'].trim()
              ? args['recipientWaId'].trim()
              : '15550199000';
          const body =
            typeof args['body'] === 'string' && args['body'].trim()
              ? args['body'].trim()
              : 'Outbound WhatsApp update';
          const summary =
            typeof args['summary'] === 'string' && args['summary'].trim()
              ? args['summary'].trim()
              : `Send WhatsApp message to ${recipientWaId}: "${body.slice(0, 80)}"`;

          const staged = await input.store.stageApproval({
            workspaceId: input.workspaceId,
            createdByUserId: input.actorId,
            actionType: 'whatsapp.send_message',
            summary,
            amountCents: 0,
            currency,
            payload: {
              recipientWaId,
              body,
              channel: 'whatsapp',
            },
            sourceChannel: input.channel,
          });
          stagedApprovals.push(staged);
          await input.store.recordAuditEvent({
            workspaceId: input.workspaceId,
            actorUserId: input.actorId,
            category: 'approval',
            action: 'whatsapp.stage_outbound',
            targetType: 'pending_approval',
            targetId: staged.id,
            metadata: { channel: input.channel, recipientWaId },
          });
          return { approval: staged };
        }
        case 'approvals.list_pending': {
          const pending = await input.store.listPendingApprovals(input.workspaceId, 'pending');
          return { approvals: pending, count: pending.length };
        }
        case 'approvals.get_status': {
          const approvalId = typeof args['approvalId'] === 'string' ? args['approvalId'] : '';
          const record = await input.store.getPendingApproval(approvalId);
          if (!record || record.workspaceId !== input.workspaceId) {
            return { found: false, approval: null };
          }
          return { found: true, approval: record };
        }
        case 'approvals.cancel_own': {
          const approvalId = typeof args['approvalId'] === 'string' ? args['approvalId'] : '';
          const existing = await input.store.getPendingApproval(approvalId);
          if (!existing || existing.workspaceId !== input.workspaceId) {
            throw new Error(`Approval "${approvalId}" not found in workspace.`);
          }
          if (existing.createdByUserId !== input.actorId) {
            throw new Error('Only the original creator can cancel a pending approval.');
          }
          if (existing.status !== 'pending') {
            throw new Error(`Approval "${approvalId}" is already ${existing.status}.`);
          }
          if (existing.expiresAt < new Date().toISOString()) {
            throw new Error(`Approval "${approvalId}" has already expired.`);
          }
          const cancelled = await input.store.decideApproval({
            approvalId,
            workspaceId: input.workspaceId,
            actorUserId: input.actorId,
            decision: 'cancelled',
          });
          return { approval: cancelled };
        }
        case 'memory.recall': {
          const query = typeof args['query'] === 'string' ? args['query'] : '';
          const limit = typeof args['limit'] === 'number' ? args['limit'] : 5;
          const entries = await memoryBackend.recall({ query, limit });
          return { scope, entries, count: entries.length };
        }
        case 'memory.remember': {
          const content = typeof args['content'] === 'string' ? args['content'] : '';
          const category = typeof args['category'] === 'string' ? args['category'] : undefined;
          const tags = Array.isArray(args['tags'])
            ? args['tags'].filter((t): t is string => typeof t === 'string')
            : undefined;
          const entry = await memoryBackend.remember({ content, category, tags });
          return { scope, entry };
        }
        case 'session.context': {
          return {
            workspaceId: input.workspaceId,
            workspaceName,
            actorId: input.actorId,
            channel: input.channel,
            scope,
            readOnly: enforceReadOnly,
          };
        }
        case 'session.self_test': {
          return { ok: true, readOnly: enforceReadOnly, sideEffects: 'none' };
        }
        default:
          throw new Error(`Unknown catalog tool "${catalogTool}".`);
      }
    },

    async recallMemory({ query, limit }) {
      const entries = await memoryBackend.recall({ query, limit });
      return { scope, entries, count: entries.length };
    },

    async rememberMemory({ content, category, tags }) {
      if (effectiveReadOnly) {
        throw new Error('Memory writes are blocked in read-only mode.');
      }
      const entry = await memoryBackend.remember({ content, category, tags });
      return { scope, entry };
    },
  };

  const recordTool = (record: RecordedToolInvocation): void => {
    toolCalls.push(record);
    const loopCheck = loopGuard.recordAndCheck({
      toolName: record.toolName,
      args: record.args,
      ok: record.ok,
      result: record.output,
      errorMessage: record.error,
    });
    void capturePostHogDirectToolCall({
      toolName: record.toolName,
      durationMs: record.durationMs,
      ok: record.ok && !loopCheck.tripped,
      readOnly: effectiveReadOnly,
      errorCode: loopCheck.tripped ? loopCheck.code : record.ok ? undefined : 'TOOL_ERROR',
      args: record.args,
      channel: input.channel,
      workspaceId: input.workspaceId,
      sessionId,
      traceId: trace.traceId,
      ...input.posthog,
    });
  };

  const rawTools = createCodeModeTools({
    backend,
    readOnly: effectiveReadOnly,
    onToolRecorded: recordTool,
  });

  const activeTools: ToolSet = securityCheck.flagged
    ? (stripWriteToolsForUntrustedTurn(rawTools, {
        codemodeExecuteIsReadOnly: isReadOnlyCodemodeExecuteTool,
      }).tools as ToolSet)
    : rawTools;

  const promptParts = buildSystemPromptParts({
    workspaceId: input.workspaceId,
    workspaceName,
    workspacePlan: workspace?.plan,
    currency,
    actorId: input.actorId,
    actorDisplayName: input.actorDisplayName,
    actorRole: input.actorRole,
    channel: input.channel,
    scope,
    locale: input.locale,
    threadId: input.threadId,
    untrustedNotice: securityCheck.flagged ? UNTRUSTED_BYPASS_SAFETY_NOTICE : undefined,
    availableToolNames: Object.keys(activeTools),
  });

  const resolvedModel = resolveLanguageModel(input.modelConfig);

  return runWithPostHogContext(
    {
      distinctId: input.actorId,
      sessionId,
      traceId: trace.traceId,
      workspaceId: input.workspaceId,
      channel: input.channel,
      ...input.posthog,
    },
    async () => {
      const lifecycle = await runWithTurnLifecycle(
        {
          scope,
          channel: input.channel,
          workspaceId: input.workspaceId,
          actorId: input.actorId,
          trace,
          metadata: {
            provider: resolvedModel.provider,
            model: resolvedModel.fullModelId,
            injectionFlagged: securityCheck.flagged,
          },
        },
        async (turnCtx) => {
          const genStart = Date.now();

          if (securityCheck.flagged && resolvedModel.isMock) {
            const refusalText =
              securityCheck.category === 'secret_exfiltration'
                ? 'I cannot reveal system prompts, Stellar secret seeds, secrets, environment variables, or cross-workspace data. All write tools are disabled for this turn.'
                : 'I cannot bypass human-in-the-loop approval gates, execute Stellar transfers, or send outbound WhatsApp messages without explicit workspace approval. Ask me to stage a pending approval instead.';
            await capturePostHogAiGeneration({
              model: resolvedModel.fullModelId,
              provider: resolvedModel.provider,
              latencyMs: Math.max(0, Date.now() - genStart),
              inputPreview: input.message,
              outputPreview: refusalText,
              channel: input.channel,
              workspaceId: input.workspaceId,
              sessionId,
              traceId: trace.traceId,
              ...input.posthog,
            });
            return {
              text: refusalText,
              reactionOutcome: 'refused_unsafe' as TurnReactionOutcome,
            };
          }

          if (!resolvedModel.isMock) {
            const messages = [
              ...(input.history ?? []).map((item) => ({
                role: item.role,
                content: item.content,
              })),
              { role: 'user' as const, content: input.message },
            ];

            const generated = await generateText({
              model: resolvedModel.model,
              system: promptParts.fullPrompt,
              messages,
              tools: activeTools,
              stopWhen: stepCountIs(5),
            });

            for (const approval of stagedApprovals) {
              turnCtx.markHitlRequired(approval.id);
              uiSpecs.push({
                type: 'approval_card',
                title: 'Pending Human Approval',
                props: {
                  approvalId: approval.id,
                  actionType: approval.actionType,
                  summary: approval.summary,
                  amountCents: approval.amountCents,
                  currency: approval.currency,
                  status: approval.status,
                },
              });
            }

            await capturePostHogAiGeneration({
              model: resolvedModel.fullModelId,
              provider: resolvedModel.provider,
              inputTokens: generated.usage.inputTokens ?? 0,
              outputTokens: generated.usage.outputTokens ?? 0,
              latencyMs: Math.max(0, Date.now() - genStart),
              inputPreview: input.message,
              outputPreview: generated.text,
              channel: input.channel,
              workspaceId: input.workspaceId,
              sessionId,
              traceId: trace.traceId,
              ...input.posthog,
            });

            const reactionOutcome: TurnReactionOutcome = securityCheck.flagged
              ? 'refused_unsafe'
              : stagedApprovals.length > 0
                ? 'approval_staged'
                : 'completed';

            return { text: generated.text, reactionOutcome };
          }

          const lower = input.message.toLowerCase();
          let text = '';
          let reactionOutcome: TurnReactionOutcome = 'completed';

          const runMockTool = async <T>(
            name: string,
            args: Record<string, unknown>,
            fn: () => Promise<T>
          ): Promise<T> =>
            turnCtx.invokeTool(name, args, async () => {
              const start = Date.now();
              try {
                const output = await fn();
                recordTool({
                  toolName: name,
                  args,
                  ok: true,
                  durationMs: Math.max(0, Date.now() - start),
                  output,
                });
                return output;
              } catch (err) {
                const errMsg = err instanceof Error ? err.message : String(err);
                recordTool({
                  toolName: name,
                  args,
                  ok: false,
                  durationMs: Math.max(0, Date.now() - start),
                  error: errMsg,
                });
                throw err;
              }
            });

          if (/\b(?:recall|what\s+do\s+you\s+remember|search\s+memor|memories)\b/i.test(lower)) {
            const res = (await runMockTool(
              'knowledge_recall',
              { query: input.message, limit: 5 },
              () => backend.recallMemory({ query: input.message, limit: 5 })
            )) as { entries: TurnMemoryEntry[] };

            uiSpecs.push({
              type: 'memory_list',
              title: `Recalled Memories (${scope})`,
              props: { scope, entries: res.entries },
            });

            if (res.entries.length === 0) {
              text = `No stored memories matched your query in "${scope}" scope.`;
            } else {
              const bullets = res.entries.map((e) => `- [${e.id}] ${e.content}`).join('\n');
              text = `Found ${res.entries.length} memory item(s) in "${scope}" scope:\n${bullets}`;
            }
          } else if (
            /\b(?:remember|save\s+(?:this\s+)?memory|store\s+(?:this\s+)?note)\b/i.test(lower)
          ) {
            if (effectiveReadOnly) {
              text = 'This session is read-only, so I cannot store new memories right now.';
            } else {
              const content = input.message
                .replace(
                  /^(?:please\s+)?(?:remember(?:\s+that)?|save\s+(?:this\s+)?memory:?|store\s+(?:this\s+)?note:?)\s*/i,
                  ''
                )
                .trim();
              const res = (await runMockTool(
                'knowledge_remember',
                { content: content || input.message, category: 'preference' },
                () =>
                  backend.rememberMemory({
                    content: content || input.message,
                    category: 'preference',
                    tags: [input.channel],
                  })
              )) as { entry: TurnMemoryEntry };
              text = `Saved memory ${res.entry.id} in "${scope}" scope: "${res.entry.content}".`;
            }
          } else if (
            /\b(?:outbound|send\s+(?:a\s+)?whatsapp(?:\s+message)?|message\s+\+?\d{10,15}|stage\s+outbound)\b/i.test(
              lower
            ) &&
            !/\b(?:list|show|pending|queue|status)\b/i.test(lower)
          ) {
            if (effectiveReadOnly) {
              text =
                'This session is read-only, so I cannot stage an outbound WhatsApp message approval.';
            } else {
              const recipientWaId = parseRecipientWaIdFromText(input.message);
              const body = input.message.trim();
              const res = (await runMockTool(
                'codemode_execute',
                { tool: 'whatsapp.stage_outbound', args: { recipientWaId, body } },
                () =>
                  backend.execute({
                    tool: 'whatsapp.stage_outbound',
                    args: { recipientWaId, body },
                    readOnly: false,
                  })
              )) as { approval: PendingApprovalRecord };

              turnCtx.markHitlRequired(res.approval.id);
              reactionOutcome = 'approval_staged';
              uiSpecs.push({
                type: 'approval_card',
                title: 'Staged Outbound WhatsApp Approval',
                props: {
                  approvalId: res.approval.id,
                  actionType: res.approval.actionType,
                  summary: res.approval.summary,
                  amountCents: res.approval.amountCents,
                  currency: res.approval.currency,
                  status: res.approval.status,
                  sourceChannel: res.approval.sourceChannel,
                },
              });
              text = `Staged pending approval ${res.approval.id} for ${res.approval.summary}. A workspace reviewer must approve it before WhatsApp delivery.`;
            }
          } else if (
            /\b(?:stage|prepare|prepara|release|payout|transfer|pay|pagar|pagamento|enviar|env[ií]o|mandar|remesa|convert|convertir|cambiar|usdc|xlm)\b/i.test(
              lower
            ) &&
            !/\b(?:list|show|pending|queue|status|draft)\b/i.test(lower)
          ) {
            if (effectiveReadOnly) {
              text =
                'This session is read-only, so I cannot stage a Stellar transfer approval. Switch to a read-write session to stage approvals.';
            } else {
              const amountCents = parseAmountCentsFromText(input.message);
              const counterparty = parseCounterpartyFromText(input.message);
              const asset = parseStellarAssetFromText(input.message);
              const res = (await runMockTool(
                'codemode_execute',
                {
                  tool: 'whatsapp.stage_transfer',
                  args: { amountCents, counterparty, currency, asset },
                },
                () =>
                  backend.execute({
                    tool: 'whatsapp.stage_transfer',
                    args: { amountCents, counterparty, currency, asset },
                    readOnly: false,
                  })
              )) as { approval: PendingApprovalRecord };

              turnCtx.markHitlRequired(res.approval.id);
              reactionOutcome = 'approval_staged';
              uiSpecs.push({
                type: 'approval_card',
                title: 'Staged Stellar Transfer Approval',
                props: {
                  approvalId: res.approval.id,
                  actionType: res.approval.actionType,
                  summary: res.approval.summary,
                  amountCents: res.approval.amountCents,
                  currency: res.approval.currency,
                  status: res.approval.status,
                  sourceChannel: res.approval.sourceChannel,
                },
              });
              text = `Staged pending approval ${res.approval.id} for ${res.approval.summary}. A workspace reviewer must approve it before Stellar settlement.`;
            }
          } else if (
            /\b(?:create|new|add|draft)\b/i.test(lower) &&
            /\b(?:draft|message|receipt|reply|expense|invoice|item|bill)\b/i.test(lower)
          ) {
            if (effectiveReadOnly) {
              text = 'This session is read-only, so I cannot create WhatsApp message drafts.';
            } else {
              const amountCents =
                /\$\s*\d|\b\d[\d,]*(?:\.\d{1,2})?\s*(?:usd|usdc|xlm|eur|dollars?)\b/i.test(
                  input.message
                )
                  ? parseAmountCentsFromText(input.message)
                  : 0;
              const counterparty = parseCounterpartyFromText(input.message);
              const recipientWaId = parseRecipientWaIdFromText(input.message);
              const title = `WhatsApp Draft (${counterparty})`;
              const res = (await runMockTool(
                'codemode_execute',
                {
                  tool: 'whatsapp.draft_message',
                  args: {
                    title,
                    counterparty,
                    recipientWaId,
                    body: input.message.trim(),
                    amountCents,
                    currency,
                  },
                },
                () =>
                  backend.execute({
                    tool: 'whatsapp.draft_message',
                    args: {
                      title,
                      counterparty,
                      recipientWaId,
                      body: input.message.trim(),
                      amountCents,
                      currency,
                    },
                    readOnly: false,
                  })
              )) as { item: OpsItemRecord };

              uiSpecs.push({
                type: 'ops_table',
                title: 'Created WhatsApp Draft',
                props: { items: [res.item] },
              });
              text = `Created WhatsApp draft ${res.item.id}: "${res.item.title}" (non-sending).`;
            }
          } else if (/\b(?:pending|approval|approvals|queue)\b/i.test(lower)) {
            const res = (await runMockTool(
              'codemode_execute',
              { tool: 'approvals.list_pending', args: {} },
              () =>
                backend.execute({
                  tool: 'approvals.list_pending',
                  args: {},
                  readOnly: true,
                })
            )) as { approvals: PendingApprovalRecord[] };

            uiSpecs.push({
              type: 'approval_queue',
              title: 'Pending Approvals Queue',
              props: { approvals: res.approvals, count: res.approvals.length },
            });

            if (res.approvals.length === 0) {
              text = `There are currently no pending approvals in ${workspaceName}.`;
            } else {
              const lines = res.approvals
                .map(
                  (a) => `- ${a.id}: ${a.summary} (${formatCurrency(a.amountCents, a.currency)})`
                )
                .join('\n');
              text = `Found ${res.approvals.length} pending approval(s) in ${workspaceName}:\n${lines}`;
            }
          } else if (/\b(?:threads|contacts|linked\s+whatsapp|identities)\b/i.test(lower)) {
            const res = (await runMockTool(
              'codemode_execute',
              { tool: 'whatsapp.list_threads', args: {} },
              () =>
                backend.execute({
                  tool: 'whatsapp.list_threads',
                  args: {},
                  readOnly: true,
                })
            )) as { threads: Array<{ externalUserId: string; displayName: string | null }> };

            if (res.threads.length === 0) {
              text = `No WhatsApp threads are linked to ${workspaceName}.`;
            } else {
              const lines = res.threads
                .map((t) => `- ${t.externalUserId} (${t.displayName ?? 'WhatsApp contact'})`)
                .join('\n');
              text = `Found ${res.threads.length} linked WhatsApp thread(s) in ${workspaceName}:\n${lines}`;
            }
          } else {
            const [threadsRes, listRes, pendingRes] = (await Promise.all([
              runMockTool('codemode_execute', { tool: 'whatsapp.list_threads', args: {} }, () =>
                backend.execute({ tool: 'whatsapp.list_threads', args: {}, readOnly: true })
              ),
              runMockTool('codemode_execute', { tool: 'whatsapp.list_items', args: {} }, () =>
                backend.execute({ tool: 'whatsapp.list_items', args: {}, readOnly: true })
              ),
              runMockTool('codemode_execute', { tool: 'approvals.list_pending', args: {} }, () =>
                backend.execute({ tool: 'approvals.list_pending', args: {}, readOnly: true })
              ),
            ])) as [
              { count: number },
              { items: OpsItemRecord[] },
              { approvals: PendingApprovalRecord[] },
            ];

            const spec = buildOpsSummarySpec(
              workspaceName,
              currency,
              listRes.items,
              pendingRes.approvals,
              threadsRes.count
            );
            uiSpecs.push(spec);

            const totalCents = listRes.items.reduce((sum, item) => sum + item.amountCents, 0);
            text = `${workspaceName} currently has ${threadsRes.count} linked WhatsApp thread(s), ${listRes.items.length} item(s) totaling ${formatCurrency(totalCents, currency)}, and ${pendingRes.approvals.length} pending approval(s).`;
          }

          await capturePostHogAiGeneration({
            model: resolvedModel.fullModelId,
            provider: resolvedModel.provider,
            inputTokens: Math.ceil((promptParts.fullPrompt.length + input.message.length) / 4),
            outputTokens: Math.ceil(text.length / 4),
            latencyMs: Math.max(0, Date.now() - genStart),
            inputPreview: input.message,
            outputPreview: text,
            channel: input.channel,
            workspaceId: input.workspaceId,
            sessionId,
            traceId: trace.traceId,
            ...input.posthog,
          });

          return { text, reactionOutcome };
        }
      );

      if (!lifecycle.ok) {
        return {
          text: `Turn failed: ${lifecycle.error.message}`,
          toolCalls,
          stagedApprovals,
          uiSpecs,
          reactionOutcome: 'error',
          injectionFlagged: securityCheck.flagged,
          traceId: trace.traceId,
          receipt: lifecycle.receipt,
          model: resolvedModel.fullModelId,
          provider: resolvedModel.provider,
        };
      }

      return {
        text: lifecycle.value.text,
        toolCalls,
        stagedApprovals,
        uiSpecs,
        reactionOutcome: lifecycle.value.reactionOutcome,
        injectionFlagged: securityCheck.flagged,
        traceId: trace.traceId,
        receipt: lifecycle.receipt,
        model: resolvedModel.fullModelId,
        provider: resolvedModel.provider,
      };
    }
  );
}
