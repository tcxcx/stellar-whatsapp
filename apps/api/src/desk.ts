import { subscribeToChanges, type WalletEventRooms } from './wallet-events';
import type { HarnessStore, PendingApprovalRecord } from '@stellar-whatsapp/db';
import type { Context } from 'hono';
import type { ApiWorkerEnv } from './app';
import { readApprovalToken } from './approval/finality';
import { authenticateWalletSessionCookie, walletSessionConfig } from './wallet-session';

export function requiresWalletPasskey(
  approval: Pick<PendingApprovalRecord, 'actionType' | 'payload'>
) {
  return (
    approval.payload['requiresPasskey'] === true ||
    /^(?:wallet\.|whatsapp\.(?:execute_transfer|stage_transfer|stage_fx_convert)|whatsapp_stellar_transfer|remittance_send_usd|multicurrency_fx_convert)/.test(
      approval.actionType
    )
  );
}

export async function existingPasskeyLink(
  store: HarnessStore,
  approval: PendingApprovalRecord,
  actorId: string,
  secret: string | undefined,
  approvalOrigin: string | undefined,
  now: Date
) {
  if (
    !approvalOrigin ||
    approval.createdByUserId !== actorId ||
    approval.status !== 'pending' ||
    approval.expiresAt <= now.toISOString()
  )
    return null;
  const record = await store.getWalletApprovalForRequest(actorId, approval.id);
  if (!record || record.workspaceId !== approval.workspaceId || record.sessionKind === 'onboarding')
    return null;
  const token = await readApprovalToken(secret, record, now);
  if (!token) return null;
  const link = new URL('/approve/' + encodeURIComponent(record.intentId), approvalOrigin);
  link.searchParams.set('token', token);
  return {
    ok: true,
    passkey: true,
    approvalId: approval.id,
    intentId: record.intentId,
    approvalUrl: link.href,
    expiresAt: record.expiresAt,
  };
}

export async function handleDesk<E extends { Bindings: ApiWorkerEnv }>(
  c: Context<E>,
  store: HarnessStore,
  now: () => Date
) {
  const config = walletSessionConfig(c.env);
  if (!config) return c.json({ ok: false, code: 'DESK_UNAVAILABLE' }, 503);
  const auth = await authenticateWalletSessionCookie(c, config, { store, now });
  if (!auth.ok) return c.json({ ok: false, code: 'NOT_CONNECTED' }, auth.status);
  const { customerId: actorId, workspaceId } = auth.wallet;
  const { role } =
    (await store.listUserWorkspaces(actorId)).find((w) => w.workspaceId === workspaceId) ?? {};
  if (role !== 'owner' && role !== 'admin')
    return c.json({ ok: false, code: 'ROLE_REQUIRED' }, 403);
  const session = { actorId, workspaceId, role, expiresAt: auth.expiresAt };
  if (c.req.path === '/v1/desk/session') return c.json(session);
  if (c.req.path === '/v1/desk/events') {
    if (!c.env.WALLET_EVENTS) return c.json({ ok: false, code: 'SUBSCRIPTION_UNAVAILABLE' }, 503);
    return streamDeskEvents(
      c.env.WALLET_EVENTS,
      actorId,
      Date.parse(auth.expiresAt),
      c.req.raw.signal
    );
  }
  const currentTime = now();
  const [workspace, approvals, opsItems, auditEvents, grants] = await Promise.all([
    store.getWorkspace(workspaceId),
    store.listPendingApprovals(workspaceId),
    store.listOpsItems(workspaceId),
    store.listAuditEvents(workspaceId, 20),
    store.listActiveMcpTokens(workspaceId, actorId, Math.floor(currentTime.getTime() / 1000)),
  ]);
  if (!workspace) return c.json({ ok: false, code: 'WORKSPACE_UNAVAILABLE' }, 403);
  const currentIso = currentTime.toISOString();
  return c.json({
    ...session,
    workspace,
    mcpTokens: grants.map(({ id, scope, readOnly, toolsets, issuedAt, expiresAt }) => ({
      id,
      scope,
      readOnly,
      toolsets,
      issuedAt: new Date(issuedAt * 1000).toISOString(),
      expiresAt: new Date(expiresAt * 1000).toISOString(),
    })),
    approvals: approvals
      .filter((a) => a.createdByUserId === actorId)
      .map((a) => {
        const { id, actionType, sourceChannel, summary, amountCents, currency, expiresAt } = a;
        const status = a.status === 'pending' && expiresAt <= currentIso ? 'expired' : a.status;
        const { recipientWaId, body } = a.payload;
        return {
          id,
          actionType,
          sourceChannel,
          summary,
          amountCents,
          currency,
          expiresAt,
          status,
          requiresPasskey: requiresWalletPasskey(a),
          payload:
            actionType === 'whatsapp.send_message' && status === 'pending'
              ? { recipientWaId, body }
              : {},
        };
      }),
    opsItems: opsItems.map(({ id, title, kind, counterparty, amountCents, currency, status }) => ({
      id,
      title,
      kind,
      counterparty,
      amountCents,
      currency,
      status,
    })),
    auditEvents: auditEvents.map(({ id, action, targetType, targetId, createdAt }) => ({
      id,
      action,
      targetType,
      targetId,
      createdAt,
    })),
  });
}

async function streamDeskEvents(
  rooms: WalletEventRooms,
  actorId: string,
  expiresAt: number,
  signal: AbortSignal
) {
  const response = await subscribeToChanges(rooms, `customer:${actorId}`, expiresAt);
  const { webSocket: socket } = response as Response & {
    webSocket?: WebSocket & { accept(): void };
  };
  if (!socket)
    return Response.json({ ok: false, code: 'SUBSCRIPTION_UNAVAILABLE' }, { status: 503 });
  let close: () => void;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let ended = false;
      const finish = (cancelled = false) => {
        if (ended) return;
        ended = true;
        signal.removeEventListener('abort', stop);
        if (!cancelled) controller.close();
        socket.close();
      };
      const stop = () => finish();
      close = () => finish(true);
      const changed = new TextEncoder().encode('data: changed\n\n');
      socket.addEventListener('message', ({ data }) => {
        if (ended || Date.now() >= expiresAt) return stop();
        if ((data === 'ready' || data === 'changed') && (controller.desiredSize ?? 0) > 0)
          controller.enqueue(changed);
      });
      socket.addEventListener('close', stop, { once: true });
      socket.addEventListener('error', stop, { once: true });
      signal.addEventListener('abort', stop, { once: true });
      socket.accept();
      if (signal.aborted) stop();
    },
    cancel() {
      close();
    },
  });
  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream',
      'cache-control': 'private, no-store, no-transform',
    },
  });
}
