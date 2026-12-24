'use client';

import type { PendingApprovalRecord } from '@stellar-whatsapp/db';
import { Check, ExternalLink, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';

interface PreparePayload {
  ok: true;
  workspace: { id: string; name: string };
  intent: {
    id: string;
    channel: string;
    expiresAt: string;
    consumedAt: string | null;
    expired: boolean;
    consumed: boolean;
  };
  approval: PendingApprovalRecord;
}

type SheetState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; data: PreparePayload }
  | { kind: 'resolved'; decision: 'approved' | 'rejected'; approval: PendingApprovalRecord };

function formatAmount(cents: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      minimumFractionDigits: 2,
    }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency}`;
  }
}

export function OneTapApproveSheet({
  intentId,
  token,
}: {
  readonly intentId: string;
  readonly token: string;
}) {
  const [state, setState] = useState<SheetState>({ kind: 'loading' });
  const [submitting, setSubmitting] = useState<'approved' | 'rejected' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const loadIntent = useCallback(async () => {
    if (!token) {
      setState({ kind: 'error', message: 'Missing one-time approval token in link.' });
      return;
    }
    try {
      const response = await fetch(
        `/api/approve/${encodeURIComponent(intentId)}/complete?token=${encodeURIComponent(token)}`,
        { cache: 'no-store' }
      );
      const body = (await response.json()) as PreparePayload | { error?: string };
      if (!response.ok || !('ok' in body)) {
        setState({
          kind: 'error',
          message: ('error' in body && body.error) || 'Unable to verify approval link.',
        });
        return;
      }
      setState({ kind: 'ready', data: body });
    } catch {
      setState({ kind: 'error', message: 'Network error while verifying approval intent.' });
    }
  }, [intentId, token]);

  useEffect(() => {
    void loadIntent();
  }, [loadIntent]);

  async function submitDecision(decision: 'approved' | 'rejected') {
    setSubmitting(decision);
    setActionError(null);
    try {
      const response = await fetch(`/api/approve/${encodeURIComponent(intentId)}/complete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token, decision }),
      });
      const body = (await response.json()) as
        | { ok: true; approval: PendingApprovalRecord }
        | { error?: string };
      if (!response.ok || !('ok' in body)) {
        setActionError(('error' in body && body.error) || 'Could not finalize approval.');
        setSubmitting(null);
        return;
      }
      setState({ kind: 'resolved', decision, approval: body.approval });
    } catch {
      setActionError('Network error while submitting decision.');
    } finally {
      setSubmitting(null);
    }
  }

  return (
    <main className="min-h-screen bg-[#F7F6F3] px-4 py-8 flex items-center justify-center">
      <div className="w-full max-w-md bg-white border border-[#E6E4DF] rounded-xl p-6 flex flex-col gap-5">
        <div className="flex items-center justify-between gap-2 border-b border-[#EFECE6] pb-4">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold uppercase tracking-wider bg-[#FBF3DB] text-[#8A5A00]">
              Yellow Tray
            </span>
            <span className="font-code text-[11px] text-[#78766F]">1-Tap Approval</span>
          </div>
          <span className="font-code text-[11px] text-[#78766F]">{intentId}</span>
        </div>

        {state.kind === 'loading' ? (
          <div className="py-8 text-center text-sm text-[#6E6C66]">
            Verifying one-time approval token...
          </div>
        ) : null}

        {state.kind === 'error' ? (
          <div className="flex flex-col gap-4">
            <div className="flex items-start gap-3 rounded-lg border border-[#E9B9BC] bg-[#FDEBEC] p-4 text-[#872422]">
              <ShieldAlert className="w-4 h-4 mt-0.5 shrink-0" />
              <div className="text-sm">{state.message}</div>
            </div>
            <Link
              href="/"
              className="inline-flex items-center justify-center gap-1.5 text-xs font-medium text-[#57554F] hover:text-[#141413]"
            >
              Return to Desk <ExternalLink className="w-3.5 h-3.5" />
            </Link>
          </div>
        ) : null}

        {state.kind === 'resolved' ? (
          <div className="flex flex-col gap-4">
            <div
              className={
                state.decision === 'approved'
                  ? 'flex items-start gap-3 rounded-lg border border-[#BDD5BC] bg-[#EDF3EC] p-4 text-[#26502C]'
                  : 'flex items-start gap-3 rounded-lg border border-[#E6E4DF] bg-[#F6F5F1] p-4 text-[#4B4A46]'
              }
            >
              <ShieldCheck className="w-4 h-4 mt-0.5 shrink-0" />
              <div className="flex flex-col gap-1">
                <div className="text-sm font-semibold">
                  {state.decision === 'approved'
                    ? 'Operation approved and executed'
                    : 'Operation rejected'}
                </div>
                <div className="text-xs opacity-90">{state.approval.summary}</div>
              </div>
            </div>
            <div className="rounded-lg border border-[#EAE8E3] bg-[#FAFAF8] p-3 text-xs text-[#57554F] flex justify-between">
              <span>Approval ID</span>
              <code className="font-code text-[#141413]">{state.approval.id}</code>
            </div>
            <Link
              href="/"
              className="w-full text-center rounded-md border border-[#141413] bg-[#141413] text-white text-xs font-medium py-2.5 hover:bg-[#2A2927]"
            >
              Open Workspace Desk
            </Link>
          </div>
        ) : null}

        {state.kind === 'ready' ? (
          <div className="flex flex-col gap-5">
            <div className="flex flex-col gap-1.5">
              <span className="text-[11px] uppercase tracking-wider text-[#78766F]">
                {state.data.workspace.name} · via {state.data.intent.channel}
              </span>
              <h1 className="font-editorial text-2xl font-medium text-[#141413] leading-snug">
                {state.data.approval.summary}
              </h1>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-lg border border-[#EAE8E3] bg-[#FAFAF8] p-3">
                <div className="text-[11px] text-[#78766F]">Amount</div>
                <div className="text-lg font-semibold text-[#141413] tabular-nums">
                  {formatAmount(state.data.approval.amountCents, state.data.approval.currency)}
                </div>
              </div>
              <div className="rounded-lg border border-[#EAE8E3] bg-[#FAFAF8] p-3">
                <div className="text-[11px] text-[#78766F]">Action Type</div>
                <div className="font-code text-xs font-medium text-[#141413] mt-1 break-all">
                  {state.data.approval.actionType}
                </div>
              </div>
            </div>

            <div className="rounded-lg border border-[#EAE8E3] overflow-hidden">
              <div className="bg-[#F7F6F3] px-3 py-2 text-[11px] font-semibold uppercase tracking-wider text-[#57554F] border-b border-[#EAE8E3]">
                Staged Payload
              </div>
              <div className="divide-y divide-[#F1EFEA] text-xs">
                {Object.entries(state.data.approval.payload).map(([key, value]) => (
                  <div key={key} className="px-3 py-2 flex justify-between gap-4">
                    <span className="font-code text-[#6E6C66]">{key}</span>
                    <span className="text-[#141413] font-medium text-right break-all">
                      {typeof value === 'string' ? value : JSON.stringify(value)}
                    </span>
                  </div>
                ))}
                <div className="px-3 py-2 flex justify-between gap-4">
                  <span className="font-code text-[#6E6C66]">sourceChannel</span>
                  <span className="text-[#141413] font-medium">
                    {state.data.approval.sourceChannel}
                  </span>
                </div>
                <div className="px-3 py-2 flex justify-between gap-4">
                  <span className="font-code text-[#6E6C66]">expiresAt</span>
                  <span className="font-code text-[#141413]">
                    {new Date(state.data.intent.expiresAt).toLocaleTimeString()}
                  </span>
                </div>
              </div>
            </div>

            {actionError ? (
              <div className="rounded-lg border border-[#E9B9BC] bg-[#FDEBEC] px-3 py-2 text-xs text-[#872422]">
                {actionError}
              </div>
            ) : null}

            {state.data.intent.consumed || state.data.approval.status !== 'pending' ? (
              <div className="rounded-lg border border-[#E6E4DF] bg-[#F6F5F1] px-3 py-2.5 text-xs text-[#57554F]">
                This one-time approval intent is already resolved ({state.data.approval.status}).
              </div>
            ) : state.data.intent.expired ? (
              <div className="rounded-lg border border-[#E5CA78] bg-[#FBF3DB] px-3 py-2.5 text-xs text-[#7D5100]">
                This approval link has expired. Request a new approval link in WhatsApp or Desk
                Chat.
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-3 pt-1">
                <button
                  type="button"
                  disabled={submitting !== null}
                  onClick={() => void submitDecision('rejected')}
                  className="inline-flex items-center justify-center gap-1.5 rounded-md border border-[#DFDDD7] bg-white px-4 py-2.5 text-xs font-medium text-[#4B4A46] hover:bg-[#F7F6F3] disabled:opacity-50 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                  {submitting === 'rejected' ? 'Rejecting...' : 'Reject'}
                </button>
                <button
                  type="button"
                  disabled={submitting !== null}
                  onClick={() => void submitDecision('approved')}
                  className="inline-flex items-center justify-center gap-1.5 rounded-md border border-[#141413] bg-[#141413] px-4 py-2.5 text-xs font-medium text-white hover:bg-[#2A2927] disabled:opacity-50 cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" />
                  {submitting === 'approved' ? 'Approving...' : 'Approve'}
                </button>
              </div>
            )}
          </div>
        ) : null}
      </div>
    </main>
  );
}
