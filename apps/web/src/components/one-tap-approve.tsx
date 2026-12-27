'use client';

import { MessagePreview } from './message-preview';
import { DeskConnect } from './desk-connect';
import { useSessionChange } from './use-desk';

import type { PendingApprovalRecord } from '@stellar-whatsapp/db';
import {
  formatLocaleMoney,
  formatLocaleTime,
  getLocaleBundle,
  MESSAGE_REVIEW,
  resolveLanguageCode,
  type SupportedLanguageCode,
  t,
} from '@stellar-whatsapp/i18n';
import { Check, ExternalLink, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { extractCookieValue, PASILLO_LOCALE_COOKIE, resolveServerWebLocale } from '@/lib/locale';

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
  | { kind: 'authenticate'; reason: 'signed-out' | 'denied' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; data: PreparePayload }
  | { kind: 'resolved'; decision: 'approved' | 'rejected'; approval: PendingApprovalRecord };

type ApprovalError = { error?: string; code?: string; expired?: boolean };

function sessionFailure(status: number, body: ApprovalError | { ok: true }): SheetState | null {
  const code = 'code' in body ? body.code : null;
  if (status === 401 && (code === 'UNAUTHORIZED_DESK_SESSION' || code === 'NOT_CONNECTED'))
    return { kind: 'authenticate', reason: 'signed-out' };
  if (status === 403 && code === 'ROLE_REQUIRED') return { kind: 'authenticate', reason: 'denied' };
  return null;
}

export function OneTapApproveSheet({
  intentId,
  token,
  number,
  initialLocale,
}: {
  readonly intentId: string;
  readonly token: string;
  readonly number?: string;
  readonly initialLocale?: string;
}) {
  const [activeLocale, setActiveLocale] = useState<SupportedLanguageCode>(() =>
    resolveLanguageCode(initialLocale, 'en')
  );
  const [state, setState] = useState<SheetState>({ kind: 'loading' });
  useSessionChange(state.kind === 'ready' || state.kind === 'resolved');
  const [submitting, setSubmitting] = useState<'approved' | 'rejected' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (initialLocale) return;
    const searchLang = new URLSearchParams(window.location.search).get('lang');
    const cookieLang = extractCookieValue(document.cookie, PASILLO_LOCALE_COOKIE);
    const resolved = resolveServerWebLocale({
      searchParamLang: searchLang,
      cookieLang,
      acceptLanguage: navigator.language,
    });
    setActiveLocale(resolved.language);
  }, [initialLocale]);

  const localeBundle = useMemo(() => getLocaleBundle(activeLocale, 'en'), [activeLocale]);
  const web = localeBundle.messages.web;
  const approvalMsgs = localeBundle.messages.approval;

  useEffect(() => {
    document.documentElement.lang = localeBundle.language;
    document.documentElement.dir = localeBundle.dir;
  }, [localeBundle.language, localeBundle.dir]);

  const loadIntent = useCallback(async () => {
    if (!token) {
      setState({ kind: 'error', message: approvalMsgs.errorInvalidBody });
      return;
    }
    try {
      const response = await fetch(
        `/api/approve/${encodeURIComponent(intentId)}/complete?token=${encodeURIComponent(token)}&lang=${encodeURIComponent(activeLocale)}`,
        { cache: 'no-store' }
      );
      const body = (await response.json()) as PreparePayload | ApprovalError;
      const login = sessionFailure(response.status, body);
      if (login) {
        setState(login);
        return;
      }
      if (
        !response.ok ||
        !('ok' in body) ||
        !body.ok ||
        !body.workspace ||
        !body.approval ||
        body.intent?.id !== intentId
      ) {
        setState({
          kind: 'error',
          message:
            'expired' in body && body.expired
              ? web.linkExpired
              : [401, 403, 404, 409].includes(response.status)
                ? approvalMsgs.errorNotFoundBody
                : approvalMsgs.errorGeneric,
        });
        return;
      }
      setState({ kind: 'ready', data: body });
    } catch {
      setState({ kind: 'error', message: approvalMsgs.errorGeneric });
    }
  }, [
    activeLocale,
    approvalMsgs.errorGeneric,
    approvalMsgs.errorInvalidBody,
    approvalMsgs.errorNotFoundBody,
    intentId,
    token,
    web.linkExpired,
  ]);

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
        body: JSON.stringify({ token, decision, locale: localeBundle.locale }),
      });
      const body = (await response.json()) as
        | { ok: true; approval: PendingApprovalRecord }
        | ApprovalError;
      const login = sessionFailure(response.status, body);
      if (login) {
        setState(login);
        return;
      }
      if (
        response.status === 502 &&
        'code' in body &&
        body.code === 'WHATSAPP_SUBMISSION_UNCONFIRMED'
      ) {
        setState({ kind: 'error', message: MESSAGE_REVIEW[activeLocale].failed });
        return;
      }
      if (response.status === 409) {
        setState({ kind: 'error', message: approvalMsgs.errorNotFoundBody });
        return;
      }
      if (
        !response.ok ||
        !('ok' in body) ||
        !body.ok ||
        state.kind !== 'ready' ||
        body.approval?.id !== state.data.approval.id ||
        body.approval.status !== decision
      ) {
        setActionError(approvalMsgs.errorGeneric);
        return;
      }
      setState({ kind: 'resolved', decision, approval: body.approval });
    } catch {
      setActionError(approvalMsgs.errorGeneric);
    } finally {
      setSubmitting(null);
    }
  }

  if (state.kind === 'authenticate')
    return <DeskConnect language={activeLocale} state={state.reason} number={number} />;
  return (
    <main
      dir={localeBundle.dir}
      className="min-h-screen bg-[#F7F6F3] px-4 py-8 flex items-center justify-center"
    >
      <div className="w-full max-w-md bg-white border border-[#E6E4DF] rounded-xl p-6 flex flex-col gap-5">
        <div className="flex items-center justify-between gap-2 border-b border-[#EFECE6] pb-4">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold uppercase tracking-wider bg-[#FBF3DB] text-[#8A5A00]">
              {web.oneTapBadge}
            </span>
            <span className="font-code text-[11px] text-[#78766F]">{web.oneTapTitle}</span>
          </div>
          <span dir="ltr" className="font-code text-[11px] text-[#78766F]">
            {intentId}
          </span>
        </div>

        {state.kind === 'loading' ? (
          <div className="py-8 text-center text-sm text-[#6E6C66]">{web.verifyingToken}</div>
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
              {web.returnToDesk}
              <ExternalLink className="w-3.5 h-3.5 rtl:scale-x-[-1]" />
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
                  {state.approval.actionType === 'whatsapp.send_message'
                    ? MESSAGE_REVIEW[activeLocale][
                        state.decision === 'approved' ? 'accepted' : 'declined'
                      ]
                    : state.decision === 'approved'
                      ? web.opApproved
                      : web.opRejected}
                </div>
                <div className="text-xs opacity-90">{state.approval.summary}</div>
              </div>
            </div>
            <div className="rounded-lg border border-[#EAE8E3] bg-[#FAFAF8] p-3 text-xs text-[#57554F] flex justify-between gap-3">
              <span>{web.approvalIdLabel}</span>
              <code dir="ltr" className="font-code text-[#141413]">
                {state.approval.id}
              </code>
            </div>
            <Link
              href="/"
              className="w-full text-center rounded-md border border-[#141413] bg-[#141413] text-white text-xs font-medium py-2.5 hover:bg-[#2A2927]"
            >
              {web.openWorkspaceDesk}
            </Link>
          </div>
        ) : null}

        {state.kind === 'ready' ? (
          <div className="flex flex-col gap-5">
            <div className="flex flex-col gap-1.5">
              <span className="text-[11px] uppercase tracking-wider text-[#78766F]">
                {state.data.workspace.name} · {web.uiOriginLabel}: {state.data.intent.channel}
              </span>
              <h1 className="font-editorial text-2xl font-medium text-[#141413] leading-snug">
                {state.data.approval.summary}
              </h1>
            </div>

            {state.data.approval.actionType === 'whatsapp.send_message' ? (
              <MessagePreview approval={state.data.approval} locale={activeLocale} />
            ) : (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-lg border border-[#EAE8E3] bg-[#FAFAF8] p-3">
                    <div className="text-[11px] text-[#78766F]">{web.amountLabel}</div>
                    <div dir="ltr" className="text-lg font-semibold text-[#141413] tabular-nums">
                      {formatLocaleMoney(
                        state.data.approval.amountCents,
                        state.data.approval.currency,
                        activeLocale
                      )}
                    </div>
                  </div>
                  <div className="rounded-lg border border-[#EAE8E3] bg-[#FAFAF8] p-3">
                    <div className="text-[11px] text-[#78766F]">{web.actionTypeLabel}</div>
                    <div
                      dir="ltr"
                      className="font-code text-xs font-medium text-[#141413] mt-1 break-all"
                    >
                      {state.data.approval.actionType}
                    </div>
                  </div>
                </div>

                <div className="rounded-lg border border-[#EAE8E3] overflow-hidden">
                  <div className="bg-[#F7F6F3] px-3 py-2 text-[11px] font-semibold uppercase tracking-wider text-[#57554F] border-b border-[#EAE8E3]">
                    {web.stagedPayloadLabel}
                  </div>
                  <div className="divide-y divide-[#F1EFEA] text-xs">
                    {Object.entries(state.data.approval.payload).map(([key, value]) => (
                      <div key={key} className="px-3 py-2 flex justify-between gap-4">
                        <span dir="ltr" className="font-code text-[#6E6C66]">
                          {key}
                        </span>
                        <span dir="ltr" className="text-[#141413] font-medium text-end break-all">
                          {typeof value === 'string' ? value : JSON.stringify(value)}
                        </span>
                      </div>
                    ))}
                    <div className="px-3 py-2 flex justify-between gap-4">
                      <span className="font-code text-[#6E6C66]">{web.uiOriginLabel}</span>
                      <span className="text-[#141413] font-medium text-end">
                        {state.data.approval.sourceChannel}
                      </span>
                    </div>
                    <div className="px-3 py-2 flex justify-between gap-4">
                      <span dir="ltr" className="font-code text-[#6E6C66]">
                        expiresAt
                      </span>
                      <span dir="ltr" className="font-code text-[#141413]">
                        {formatLocaleTime(state.data.intent.expiresAt, activeLocale)}
                      </span>
                    </div>
                  </div>
                </div>
              </>
            )}
            {actionError ? (
              <div className="rounded-lg border border-[#E9B9BC] bg-[#FDEBEC] px-3 py-2 text-xs text-[#872422]">
                {actionError}
              </div>
            ) : null}

            {state.data.intent.consumed || state.data.approval.status !== 'pending' ? (
              <div className="rounded-lg border border-[#E6E4DF] bg-[#F6F5F1] px-3 py-2.5 text-xs text-[#57554F]">
                {t(web.alreadyResolved, { status: state.data.approval.status })}
              </div>
            ) : state.data.intent.expired ? (
              <div className="rounded-lg border border-[#E5CA78] bg-[#FBF3DB] px-3 py-2.5 text-xs text-[#7D5100]">
                {web.linkExpired}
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
                  {submitting === 'rejected' ? web.rejecting : web.reject}
                </button>
                <button
                  type="button"
                  disabled={submitting !== null}
                  onClick={() => void submitDecision('approved')}
                  className="inline-flex items-center justify-center gap-1.5 rounded-md border border-[#141413] bg-[#141413] px-4 py-2.5 text-xs font-medium text-white hover:bg-[#2A2927] disabled:opacity-50 cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" />
                  {submitting === 'approved' ? web.approving : web.approve}
                </button>
              </div>
            )}
          </div>
        ) : null}
      </div>
    </main>
  );
}
