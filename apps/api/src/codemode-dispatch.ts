import type { ApprovalStatus, HarnessStore, OpsItemStatus } from '@stellar-whatsapp/db';
import { type HarnessScope, isWriteOrStagingToolName } from '@stellar-whatsapp/harness';

export interface CodeModeDispatchContext {
  readonly store: HarnessStore;
  readonly workspaceId: string;
  readonly actorId: string;
  readonly scope: HarnessScope;
  readonly channel: string;
  readonly readOnly: boolean;
}

export interface CodeModeCatalogDescriptor {
  readonly name: string;
  readonly toolset: 'whatsapp' | 'approvals' | 'session';
  readonly readOnly: boolean;
  readonly description: string;
}

export const API_CODEMODE_CATALOG: readonly CodeModeCatalogDescriptor[] = [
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
    description:
      'List workspace WhatsApp payment requests and message drafts with optional status filter.',
  },
  {
    name: 'whatsapp.get_summary',
    toolset: 'whatsapp',
    readOnly: true,
    description:
      'Return aggregate counts and totals for linked WhatsApp threads, items, and pending approvals.',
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
    description: 'Stage a Stellar USDC/XLM payment over WhatsApp as a pending HITL approval.',
  },
  {
    name: 'whatsapp.stage_outbound',
    toolset: 'whatsapp',
    readOnly: false,
    description: 'Stage an outbound WhatsApp Cloud API message as a pending HITL approval.',
  },
  {
    name: 'approvals.list_pending',
    toolset: 'approvals',
    readOnly: true,
    description: 'List workspace approvals filtered by status (default pending).',
  },
  {
    name: 'approvals.get_status',
    toolset: 'approvals',
    readOnly: true,
    description: 'Inspect one workspace approval by ID.',
  },
  {
    name: 'approvals.cancel_own',
    toolset: 'approvals',
    readOnly: false,
    description: 'Cancel a non-expired pending approval created by the current actor.',
  },
  {
    name: 'session.context',
    toolset: 'session',
    readOnly: true,
    description: 'Return active workspace, actor, scope, and read-only state.',
  },
  {
    name: 'session.self_test',
    toolset: 'session',
    readOnly: true,
    description: 'Zero-side-effect health check for read-only isolation and store access.',
  },
];

const API_CODEMODE_CATALOG_MAP = new Map<string, CodeModeCatalogDescriptor>(
  API_CODEMODE_CATALOG.map((entry) => [entry.name, entry])
);

export class CodeModeDispatchError extends Error {
  readonly status: 400 | 403 | 404 | 409;
  readonly code: string;

  constructor(message: string, status: 400 | 403 | 404 | 409, code: string) {
    super(message);
    this.name = 'CodeModeDispatchError';
    this.status = status;
    this.code = code;
  }
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function asRequiredString(value: unknown, field: string): string {
  const str = asOptionalString(value);
  if (!str) {
    throw new CodeModeDispatchError(`Missing required field "${field}".`, 400, 'INVALID_ARGS');
  }
  return str;
}

function asOptionalInteger(value: unknown, fallback: number, min = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.round(value));
}

const VALID_OPS_STATUSES = new Set<OpsItemStatus>([
  'draft',
  'open',
  'approved',
  'executed',
  'rejected',
]);

const VALID_APPROVAL_STATUSES = new Set<ApprovalStatus>([
  'pending',
  'approved',
  'rejected',
  'expired',
  'cancelled',
]);

export function searchCodeModeCatalog(input: {
  readonly query: string;
  readonly toolsets?: readonly string[];
  readonly limit?: number;
  readonly readOnly?: boolean;
}): readonly CodeModeCatalogDescriptor[] {
  const q = input.query.trim().toLowerCase();
  const allowedSets = input.toolsets && input.toolsets.length > 0 ? new Set(input.toolsets) : null;
  const limit = Math.min(25, Math.max(1, input.limit ?? 10));

  return API_CODEMODE_CATALOG.filter((entry) => {
    if (input.readOnly && !entry.readOnly) return false;
    if (allowedSets && !allowedSets.has(entry.toolset)) return false;
    if (!q || q === '*') return true;
    return (
      entry.name.toLowerCase().includes(q) ||
      entry.toolset.toLowerCase().includes(q) ||
      entry.description.toLowerCase().includes(q)
    );
  }).slice(0, limit);
}

export async function dispatchCodeModeTool(
  ctx: CodeModeDispatchContext,
  tool: string,
  args: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const normalizedTool = tool.trim();
  if (!normalizedTool) {
    throw new CodeModeDispatchError('Tool name is required.', 400, 'MISSING_TOOL');
  }
  const descriptor = API_CODEMODE_CATALOG_MAP.get(normalizedTool);
  if (
    ctx.readOnly &&
    (isWriteOrStagingToolName(normalizedTool) || (descriptor && !descriptor.readOnly))
  ) {
    throw new CodeModeDispatchError(
      `Tool "${normalizedTool}" is a write operation and is blocked in read-only mode.`,
      403,
      'READ_ONLY_BLOCKED'
    );
  }

  switch (normalizedTool) {
    case 'whatsapp.list_threads': {
      const threads = await ctx.store.listChannelIdentities(ctx.workspaceId);
      return { threads, count: threads.length };
    }

    case 'whatsapp.list_items': {
      const rawStatus = asOptionalString(args.status);
      const status =
        rawStatus && VALID_OPS_STATUSES.has(rawStatus as OpsItemStatus)
          ? (rawStatus as OpsItemStatus)
          : undefined;
      const items = await ctx.store.listOpsItems(ctx.workspaceId, status);
      return { items, count: items.length };
    }

    case 'whatsapp.get_summary': {
      const [workspace, threads, items, pending] = await Promise.all([
        ctx.store.getWorkspace(ctx.workspaceId),
        ctx.store.listChannelIdentities(ctx.workspaceId),
        ctx.store.listOpsItems(ctx.workspaceId),
        ctx.store.listPendingApprovals(ctx.workspaceId, 'pending'),
      ]);
      const totalAmountCents = items.reduce((sum, item) => sum + item.amountCents, 0);
      return {
        workspaceId: ctx.workspaceId,
        workspaceName: workspace?.name ?? ctx.workspaceId,
        currency: workspace?.currency ?? 'USD',
        linkedWhatsAppCount: threads.length,
        itemCount: items.length,
        openCount: items.filter((item) => item.status === 'open').length,
        draftCount: items.filter((item) => item.status === 'draft').length,
        pendingApprovalsCount: pending.length,
        totalAmountCents,
      };
    }

    case 'whatsapp.draft_message': {
      const title = asRequiredString(args.title, 'title');
      const recipientWaId = asOptionalString(args.recipientWaId);
      const body = asOptionalString(args.body);
      const counterparty = asOptionalString(args.counterparty) ?? recipientWaId ?? null;
      const amountCents = asOptionalInteger(args.amountCents, 0, 0);
      const currency = asOptionalString(args.currency) ?? 'USD';
      const item = await ctx.store.createOpsItem({
        workspaceId: ctx.workspaceId,
        createdByUserId: ctx.actorId,
        kind: 'whatsapp_draft',
        title,
        counterparty,
        amountCents,
        currency,
        status: 'draft',
        metadata: {
          channel: 'whatsapp',
          ...(recipientWaId ? { recipientWaId } : {}),
          ...(body ? { body } : {}),
        },
      });
      await ctx.store.recordAuditEvent({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        category: 'whatsapp',
        action: 'whatsapp.draft_message',
        targetType: 'ops_item',
        targetId: item.id,
        metadata: { channel: ctx.channel, ...(recipientWaId ? { recipientWaId } : {}) },
      });
      return { item };
    }

    case 'whatsapp.stage_transfer': {
      const counterparty = asRequiredString(args.counterparty, 'counterparty');
      const amountCents = asOptionalInteger(args.amountCents, 0, 0);
      if (amountCents < 1) {
        throw new CodeModeDispatchError(
          'amountCents must be a positive integer.',
          400,
          'INVALID_AMOUNT'
        );
      }
      const currency = asOptionalString(args.currency) ?? 'USD';
      const asset = (asOptionalString(args.asset) ?? 'USDC').toUpperCase();
      const network = asOptionalString(args.network) ?? 'stellar-testnet';
      const recipientWaId = asOptionalString(args.recipientWaId);
      const destinationAddress = asOptionalString(args.destinationAddress);
      const memo = asOptionalString(args.memo);
      const reference = asOptionalString(args.reference);
      const summary =
        asOptionalString(args.summary) ??
        `Send $${(amountCents / 100).toFixed(2)} ${currency} (${asset} on ${network}) to ${counterparty} via WhatsApp`;

      const approval = await ctx.store.stageApproval({
        workspaceId: ctx.workspaceId,
        createdByUserId: ctx.actorId,
        actionType: 'whatsapp.execute_transfer',
        summary,
        amountCents,
        currency,
        payload: {
          counterparty,
          asset,
          network,
          ...(recipientWaId ? { recipientWaId } : {}),
          ...(destinationAddress ? { destinationAddress } : {}),
          ...(memo ? { memo } : {}),
          ...(reference ? { reference } : {}),
        },
        sourceChannel: ctx.channel,
      });
      await ctx.store.recordAuditEvent({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        category: 'approval',
        action: 'whatsapp.stage_transfer',
        targetType: 'pending_approval',
        targetId: approval.id,
        metadata: { amountCents, counterparty, asset, network, channel: ctx.channel },
      });
      return { approval };
    }

    case 'whatsapp.stage_outbound': {
      const recipientWaId = asRequiredString(args.recipientWaId, 'recipientWaId');
      const body = asRequiredString(args.body, 'body');
      const summary =
        asOptionalString(args.summary) ??
        `Send WhatsApp message to ${recipientWaId}: "${body.slice(0, 80)}"`;

      const approval = await ctx.store.stageApproval({
        workspaceId: ctx.workspaceId,
        createdByUserId: ctx.actorId,
        actionType: 'whatsapp.send_message',
        summary,
        amountCents: 0,
        currency: 'USD',
        payload: { recipientWaId, body, channel: 'whatsapp' },
        sourceChannel: ctx.channel,
      });
      await ctx.store.recordAuditEvent({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        category: 'approval',
        action: 'whatsapp.stage_outbound',
        targetType: 'pending_approval',
        targetId: approval.id,
        metadata: { recipientWaId, channel: ctx.channel },
      });
      return { approval };
    }

    case 'approvals.list_pending': {
      const rawStatus = asOptionalString(args.status) ?? 'pending';
      const status = VALID_APPROVAL_STATUSES.has(rawStatus as ApprovalStatus)
        ? (rawStatus as ApprovalStatus)
        : 'pending';
      const approvals = await ctx.store.listPendingApprovals(ctx.workspaceId, status);
      return { approvals, count: approvals.length };
    }

    case 'approvals.get_status': {
      const approvalId = asRequiredString(args.approvalId, 'approvalId');
      const approval = await ctx.store.getPendingApproval(approvalId);
      if (!approval || approval.workspaceId !== ctx.workspaceId) {
        return { found: false, approval: null };
      }
      return { found: true, approval };
    }

    case 'approvals.cancel_own': {
      const approvalId = asRequiredString(args.approvalId, 'approvalId');
      const existing = await ctx.store.getPendingApproval(approvalId);
      if (!existing || existing.workspaceId !== ctx.workspaceId) {
        throw new CodeModeDispatchError(
          `Approval "${approvalId}" not found.`,
          404,
          'APPROVAL_NOT_FOUND'
        );
      }
      if (existing.createdByUserId !== ctx.actorId) {
        throw new CodeModeDispatchError(
          'Only the creator can cancel a pending approval.',
          403,
          'CREATOR_ONLY'
        );
      }
      if (existing.status !== 'pending') {
        throw new CodeModeDispatchError(
          `Approval "${approvalId}" is already ${existing.status}.`,
          409,
          'ALREADY_DECIDED'
        );
      }
      if (existing.expiresAt < new Date().toISOString()) {
        throw new CodeModeDispatchError(
          `Approval "${approvalId}" has already expired.`,
          409,
          'APPROVAL_EXPIRED'
        );
      }
      const cancelled = await ctx.store.decideApproval({
        approvalId,
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        decision: 'cancelled',
      });
      if (!cancelled) {
        throw new CodeModeDispatchError(
          `Approval "${approvalId}" could not be cancelled.`,
          409,
          'CANCEL_FAILED'
        );
      }
      await ctx.store.recordAuditEvent({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        category: 'approval',
        action: 'approvals.cancel_own',
        targetType: 'pending_approval',
        targetId: cancelled.id,
      });
      return { cancelled: true, approval: cancelled };
    }

    case 'session.context': {
      const workspace = await ctx.store.getWorkspace(ctx.workspaceId);
      return {
        workspaceId: ctx.workspaceId,
        workspaceName: workspace?.name ?? ctx.workspaceId,
        actorId: ctx.actorId,
        scope: ctx.scope,
        channel: ctx.channel,
        readOnly: ctx.readOnly,
      };
    }

    case 'session.self_test': {
      const workspace = await ctx.store.getWorkspace(ctx.workspaceId);
      return {
        ok: true,
        sideEffects: 'none',
        readOnly: ctx.readOnly,
        workspaceReachable: workspace !== null,
      };
    }

    default:
      throw new CodeModeDispatchError(
        `Unknown Code Mode tool "${normalizedTool}".`,
        404,
        'UNKNOWN_TOOL'
      );
  }
}
