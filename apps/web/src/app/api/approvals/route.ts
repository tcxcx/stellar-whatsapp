import { hashSecretToken } from '@stellar-whatsapp/db';
import { NextResponse } from 'next/server';
import { resolveRequestLocale } from '@/lib/locale';
import { generateRandomTokenHex, getRuntimeContext, resolveRequestOrigin } from '@/lib/runtime';

export async function GET() {
  const { store, workspace } = await getRuntimeContext();
  const [approvals, opsItems, auditEvents] = await Promise.all([
    store.listPendingApprovals(workspace.id),
    store.listOpsItems(workspace.id),
    store.listAuditEvents(workspace.id, 20),
  ]);

  return NextResponse.json({
    workspace,
    approvals,
    opsItems,
    auditEvents,
  });
}

interface DecideBody {
  action: 'decide';
  approvalId: string;
  decision: 'approved' | 'rejected' | 'cancelled';
}

interface MintIntentBody {
  action: 'mint_intent';
  approvalId: string;
  channel?: string;
}

type ApprovalsPostBody = DecideBody | MintIntentBody;

export async function POST(request: Request) {
  const localeBundle = resolveRequestLocale(request);
  const approvalMsgs = localeBundle.messages.approval;
  const { store, workspace, user } = await getRuntimeContext();
  let body: ApprovalsPostBody;
  try {
    body = (await request.json()) as ApprovalsPostBody;
  } catch {
    return NextResponse.json({ error: approvalMsgs.errorInvalidBody }, { status: 400 });
  }

  if (body.action === 'decide') {
    if (
      typeof body.approvalId !== 'string' ||
      !['approved', 'rejected', 'cancelled'].includes(body.decision)
    ) {
      return NextResponse.json({ error: approvalMsgs.errorInvalidBody }, { status: 400 });
    }

    const updated = await store.decideApproval({
      approvalId: body.approvalId,
      workspaceId: workspace.id,
      actorUserId: user.id,
      decision: body.decision,
    });

    if (!updated) {
      return NextResponse.json({ error: approvalMsgs.errorNotFoundBody }, { status: 404 });
    }

    await store.recordAuditEvent({
      workspaceId: workspace.id,
      actorUserId: user.id,
      category: 'approval',
      action: `approval.${body.decision}`,
      targetType: 'pending_approval',
      targetId: updated.id,
      metadata: { source: 'web-desk', actionType: updated.actionType },
    });

    const approvals = await store.listPendingApprovals(workspace.id);
    return NextResponse.json({ ok: true, approval: updated, approvals });
  }

  if (body.action === 'mint_intent') {
    if (typeof body.approvalId !== 'string' || body.approvalId.trim().length === 0) {
      return NextResponse.json({ error: approvalMsgs.errorInvalidBody }, { status: 400 });
    }

    const approval = await store.getPendingApproval(body.approvalId);
    if (!approval || approval.workspaceId !== workspace.id || approval.status !== 'pending') {
      return NextResponse.json({ error: approvalMsgs.errorNotFoundBody }, { status: 404 });
    }

    const rawToken = generateRandomTokenHex(24);
    const tokenHash = await hashSecretToken(rawToken);
    const intent = await store.createApprovalIntent({
      approvalId: approval.id,
      workspaceId: workspace.id,
      userId: user.id,
      tokenHash,
      channel: body.channel?.trim() || 'whatsapp',
      ttlSeconds: 300,
    });

    await store.recordAuditEvent({
      workspaceId: workspace.id,
      actorUserId: user.id,
      category: 'approval',
      action: 'approval.intent_minted',
      targetType: 'approval_intent',
      targetId: intent.id,
      metadata: { approvalId: approval.id, channel: intent.channel },
    });

    const approvePath = `/approve/${encodeURIComponent(intent.id)}?token=${encodeURIComponent(rawToken)}`;
    const absoluteUrl = `${resolveRequestOrigin(request)}${approvePath}`;

    return NextResponse.json({
      ok: true,
      intentId: intent.id,
      approvePath,
      absoluteUrl,
      expiresAt: intent.expiresAt,
    });
  }

  return NextResponse.json({ error: approvalMsgs.errorInvalidBody }, { status: 400 });
}
