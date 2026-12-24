import { hashSecretToken } from '@stellar-whatsapp/db';
import { constantTimeEqualHex } from '@stellar-whatsapp/harness';
import { NextResponse } from 'next/server';
import { getRuntimeContext } from '@/lib/runtime';

interface RouteParams {
  params: Promise<{ intentId: string }>;
}

export async function GET(request: Request, { params }: RouteParams) {
  const { intentId } = await params;
  const token = new URL(request.url).searchParams.get('token')?.trim() ?? '';
  if (!token) {
    return NextResponse.json({ error: 'Missing one-time approval token' }, { status: 401 });
  }

  const { store, workspace } = await getRuntimeContext();
  const intent = await store.getApprovalIntent(intentId);
  if (!intent) {
    return NextResponse.json({ error: 'Approval link not found' }, { status: 404 });
  }

  const providedHash = await hashSecretToken(token);
  if (!constantTimeEqualHex(providedHash, intent.tokenHash)) {
    return NextResponse.json({ error: 'Invalid approval token' }, { status: 401 });
  }

  const approval = await store.getPendingApproval(intent.approvalId);
  if (!approval) {
    return NextResponse.json({ error: 'Underlying approval missing' }, { status: 404 });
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
  let body: { token?: string; decision?: 'approved' | 'rejected' };
  try {
    body = (await request.json()) as { token?: string; decision?: 'approved' | 'rejected' };
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body' }, { status: 400 });
  }

  const token = body.token?.trim() ?? '';
  const decision = body.decision;
  if (!token || (decision !== 'approved' && decision !== 'rejected')) {
    return NextResponse.json(
      { error: 'Token and decision (approved | rejected) are required' },
      { status: 400 }
    );
  }

  const { store } = await getRuntimeContext();
  const tokenHash = await hashSecretToken(token);
  const nowIso = new Date().toISOString();
  const consumed = await store.consumeApprovalIntent(intentId, tokenHash, nowIso);
  if (!consumed) {
    return NextResponse.json(
      { error: 'Approval token is invalid, expired, or already used' },
      { status: 409 }
    );
  }

  const updated = await store.decideApproval({
    approvalId: consumed.approvalId,
    workspaceId: consumed.workspaceId,
    actorUserId: consumed.userId,
    decision,
  });

  if (!updated) {
    return NextResponse.json(
      { error: 'Approval was already resolved outside this link' },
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
