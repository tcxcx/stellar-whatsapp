import { hashSecretToken } from '@stellar-whatsapp/db';
import { constantTimeEqualHex } from '@stellar-whatsapp/harness';
import { t } from '@stellar-whatsapp/i18n';
import { NextResponse } from 'next/server';
import { resolveRequestLocale } from '@/lib/locale';
import { getRuntimeContext } from '@/lib/runtime';

interface RouteParams {
  params: Promise<{ intentId: string }>;
}

export async function GET(request: Request, { params }: RouteParams) {
  const localeBundle = resolveRequestLocale(request);
  const approvalMsgs = localeBundle.messages.approval;
  const { intentId } = await params;
  const token = new URL(request.url).searchParams.get('token')?.trim() ?? '';
  if (!token) {
    return NextResponse.json({ error: approvalMsgs.errorInvalidBody }, { status: 401 });
  }

  const { store, workspace } = await getRuntimeContext();
  const intent = await store.getApprovalIntent(intentId);
  if (!intent) {
    return NextResponse.json({ error: approvalMsgs.errorNotFoundBody }, { status: 404 });
  }

  const providedHash = await hashSecretToken(token);
  if (!constantTimeEqualHex(providedHash, intent.tokenHash)) {
    return NextResponse.json({ error: approvalMsgs.errorInvalidBody }, { status: 401 });
  }

  const approval = await store.getPendingApproval(intent.approvalId);
  if (!approval) {
    return NextResponse.json({ error: approvalMsgs.errorNotFoundBody }, { status: 404 });
  }

  const nowIso = new Date().toISOString();
  const expired = intent.expiresAt < nowIso;
  const consumed = Boolean(intent.consumedAt);

  return NextResponse.json({
    ok: true,
    workspace: { id: workspace.id, name: workspace.name },
    intent: {
      id: intent.id,
      channel: intent.channel,
      expiresAt: intent.expiresAt,
      consumedAt: intent.consumedAt,
      expired,
      consumed,
    },
    approval,
  });
}

export async function POST(request: Request, { params }: RouteParams) {
  const { intentId } = await params;
  let body: { token?: string; decision?: 'approved' | 'rejected'; locale?: string };
  try {
    body = (await request.json()) as {
      token?: string;
      decision?: 'approved' | 'rejected';
      locale?: string;
    };
  } catch {
    const fallbackLocale = resolveRequestLocale(request);
    return NextResponse.json(
      { error: fallbackLocale.messages.approval.errorInvalidBody },
      { status: 400 }
    );
  }

  const localeBundle = resolveRequestLocale(request, body.locale);
  const approvalMsgs = localeBundle.messages.approval;
  const token = body.token?.trim() ?? '';
  const decision = body.decision;
  if (!token || (decision !== 'approved' && decision !== 'rejected')) {
    return NextResponse.json({ error: approvalMsgs.errorInvalidBody }, { status: 400 });
  }

  const { store } = await getRuntimeContext();
  const tokenHash = await hashSecretToken(token);
  const nowIso = new Date().toISOString();
  const consumed = await store.consumeApprovalIntent(intentId, tokenHash, nowIso);
  if (!consumed) {
    return NextResponse.json({ error: approvalMsgs.errorSessionExpired }, { status: 409 });
  }

  const updated = await store.decideApproval({
    approvalId: consumed.approvalId,
    workspaceId: consumed.workspaceId,
    actorUserId: consumed.userId,
    decision,
  });

  if (!updated) {
    return NextResponse.json(
      { error: t(localeBundle.messages.web.alreadyResolved, { status: 'resolved' }) },
      { status: 409 }
    );
  }

  await store.recordAuditEvent({
    workspaceId: consumed.workspaceId,
    actorUserId: consumed.userId,
    category: 'approval',
    action: `approval.one_tap_${decision}`,
    targetType: 'pending_approval',
    targetId: updated.id,
    metadata: { intentId: consumed.id, channel: consumed.channel },
  });

  return NextResponse.json({ ok: true, approval: updated });
}
