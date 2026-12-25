import type { OpsItemRecord, PendingApprovalRecord } from '@stellar-whatsapp/db';
import {
  buildSystemPromptParts,
  runAgentTurn,
  sha256HexSync,
  type UiRenderSpec,
} from '@stellar-whatsapp/intelligence';
import type { UiBlock, UiSpec } from '@stellar-whatsapp/ui';
import { NextResponse } from 'next/server';
import { resolveRequestLocale, type WebLocaleBundle } from '@/lib/locale';
import { formatMoneyCents, getRuntimeContext } from '@/lib/runtime';

interface ChatRequestBody {
  message?: string;
  readOnly?: boolean;
  locale?: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
}

function adaptIntelligenceSpecsToUiSpec(
  specs: readonly UiRenderSpec[],
  options: {
    readonly injectionFlagged: boolean;
    readonly stagedApprovals: readonly PendingApprovalRecord[];
    readonly localeBundle: WebLocaleBundle;
    readonly defaultCurrency: string;
  }
): UiSpec | undefined {
  const blocks: UiBlock[] = [];
  const { localeBundle, defaultCurrency } = options;
  const web = localeBundle.messages.web;
  const approvalMsgs = localeBundle.messages.approval;
  const recipientLabel = localeBundle.messages.whatsapp.approvalCards.fieldRecipient;

  if (options.injectionFlagged) {
    blocks.push({
      type: 'AlertBanner',
      tone: 'danger',
      title: approvalMsgs.riskWarningTitle,
      code: 'APPROVAL_BYPASS_BLOCKED',
      body: web.yellowTraySubtitle,
    });
  }

  for (const spec of specs) {
    switch (spec.type) {
      case 'ops_summary': {
        const props = spec.props as {
          itemCount?: number;
          openCount?: number;
          draftCount?: number;
          pendingApprovalsCount?: number;
          formattedTotal?: string;
          items?: OpsItemRecord[];
        };
        const items = Array.isArray(props.items) ? props.items : [];
        const totalCents = items.reduce((sum, item) => sum + item.amountCents, 0);
        const formattedTotal =
          items.length > 0
            ? formatMoneyCents(totalCents, defaultCurrency, localeBundle.locale)
            : (props.formattedTotal ?? formatMoneyCents(0, defaultCurrency, localeBundle.locale));

        blocks.push({
          type: 'MetricGrid',
          title: web.ledgerTitle,
          items: [
            {
              label: web.amountLabel,
              value: formattedTotal,
              delta: String(props.itemCount ?? items.length),
              tone: 'neutral',
            },
            {
              label: web.uiStatusHeader,
              value: `${props.openCount ?? 0} / ${props.draftCount ?? 0}`,
              tone: 'positive',
            },
            {
              label: web.pendingQueue,
              value: String(props.pendingApprovalsCount ?? 0),
              delta: web.oneTapBadge,
              tone: (props.pendingApprovalsCount ?? 0) > 0 ? 'warning' : 'neutral',
            },
          ],
        });
        if (items.length > 0) {
          blocks.push({
            type: 'StatusTable',
            title: web.ledgerTitle,
            columns: [web.stagedPayloadLabel, recipientLabel, web.amountLabel],
            rows: items.map((item) => ({
              id: item.id,
              cells: [
                item.title,
                item.counterparty ?? 'Internal',
                formatMoneyCents(item.amountCents, item.currency, localeBundle.locale),
              ],
              status: item.status,
              tone:
                item.status === 'approved' || item.status === 'executed'
                  ? 'positive'
                  : item.status === 'rejected'
                    ? 'danger'
                    : 'neutral',
            })),
          });
        }
        break;
      }

      case 'ops_table': {
        const items = (spec.props.items as OpsItemRecord[] | undefined) ?? [];
        if (items.length > 0) {
          blocks.push({
            type: 'StatusTable',
            title: web.ledgerTitle,
            columns: [web.stagedPayloadLabel, web.actionTypeLabel, recipientLabel, web.amountLabel],
            rows: items.map((item) => ({
              id: item.id,
              cells: [
                item.title,
                item.kind,
                item.counterparty ?? 'Internal',
                formatMoneyCents(item.amountCents, item.currency, localeBundle.locale),
              ],
              status: item.status,
              tone: item.status === 'open' ? 'positive' : 'neutral',
            })),
          });
        }
        break;
      }

      case 'approval_card': {
        const props = spec.props as {
          approvalId?: string;
          actionType?: string;
          summary?: string;
          amountCents?: number;
          currency?: string;
          status?: PendingApprovalRecord['status'];
          sourceChannel?: string;
        };
        if (props.approvalId) {
          blocks.push({
            type: 'ApprovalPreview',
            approvalId: props.approvalId,
            actionType: props.actionType ?? 'whatsapp.execute_transfer',
            summary: props.summary ?? spec.title,
            amountDisplay: formatMoneyCents(
              props.amountCents ?? 0,
              props.currency ?? defaultCurrency,
              localeBundle.locale
            ),
            sourceChannel: props.sourceChannel ?? 'web',
            status: props.status ?? 'pending',
          });
        }
        break;
      }

      case 'approval_queue': {
        const list = (spec.props.approvals as PendingApprovalRecord[] | undefined) ?? [];
        for (const approval of list) {
          blocks.push({
            type: 'ApprovalPreview',
            approvalId: approval.id,
            actionType: approval.actionType,
            summary: approval.summary,
            amountDisplay: formatMoneyCents(
              approval.amountCents,
              approval.currency,
              localeBundle.locale
            ),
            sourceChannel: approval.sourceChannel,
            status: approval.status,
          });
        }
        break;
      }

      case 'memory_list': {
        const entries =
          (spec.props.entries as
            | Array<{ id: string; content: string; category: string }>
            | undefined) ?? [];
        blocks.push({
          type: 'StatusTable',
          title: spec.title,
          columns: [web.approvalIdLabel, web.actionTypeLabel, web.stagedPayloadLabel],
          rows: entries.map((entry) => ({
            id: entry.id,
            cells: [entry.id, entry.category, entry.content],
            status: 'stored',
            tone: 'neutral',
          })),
        });
        break;
      }
    }
  }

  for (const approval of options.stagedApprovals) {
    const alreadyPresent = blocks.some(
      (block) => block.type === 'ApprovalPreview' && block.approvalId === approval.id
    );
    if (!alreadyPresent) {
      blocks.push({
        type: 'ApprovalPreview',
        approvalId: approval.id,
        actionType: approval.actionType,
        summary: approval.summary,
        amountDisplay: formatMoneyCents(
          approval.amountCents,
          approval.currency,
          localeBundle.locale
        ),
        sourceChannel: approval.sourceChannel,
        status: approval.status,
      });
    }
  }

  if (blocks.length === 0) return undefined;
  return {
    version: '1.0',
    blocks,
  };
}

export async function POST(request: Request) {
  let body: ChatRequestBody;
  try {
    body = (await request.json()) as ChatRequestBody;
  } catch {
    const fallbackLocale = resolveRequestLocale(request);
    return NextResponse.json(
      { error: fallbackLocale.messages.approval.errorInvalidBody },
      { status: 400 }
    );
  }

  const localeBundle = resolveRequestLocale(request, body.locale);
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (!message) {
    return NextResponse.json(
      { error: localeBundle.messages.approval.errorInvalidBody },
      { status: 400 }
    );
  }

  const { store, workspace, user } = await getRuntimeContext();

  const promptParts = buildSystemPromptParts({
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    workspacePlan: workspace.plan,
    currency: workspace.currency,
    actorId: user.id,
    actorDisplayName: user.displayName,
    actorRole: 'owner',
    channel: 'web',
    scope: 'workspace',
    locale: localeBundle.locale,
  });
  const cachePrefixHash = sha256HexSync(promptParts.staticPrefix).slice(0, 12);

  const result = await runAgentTurn({
    message,
    store,
    workspaceId: workspace.id,
    actorId: user.id,
    actorDisplayName: user.displayName,
    actorRole: 'owner',
    channel: 'web',
    scope: 'workspace',
    locale: localeBundle.locale,
    readOnly: Boolean(body.readOnly),
    history: Array.isArray(body.history) ? body.history.slice(-8) : undefined,
  });

  const uiSpec = adaptIntelligenceSpecsToUiSpec(result.uiSpecs, {
    injectionFlagged: result.injectionFlagged,
    stagedApprovals: result.stagedApprovals,
    localeBundle,
    defaultCurrency: workspace.currency,
  });

  return NextResponse.json({
    text: result.text,
    uiSpec,
    locale: localeBundle.locale,
    language: localeBundle.language,
    traceId: result.traceId,
    cachePrefixHash,
    toolsUsed: result.toolCalls.map((call) => call.toolName),
    bypassBlocked: result.injectionFlagged,
    reactionOutcome: result.reactionOutcome,
    stagedApprovals: result.stagedApprovals,
    provider: `${result.provider} · ${result.model}`,
  });
}
