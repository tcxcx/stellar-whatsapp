'use client';

import { MessagePreview } from './message-preview';
import { McpCredentials, mcpCredentialCopy } from './mcp-credentials';

import type { DeskSnapshot } from '@/lib/desk-snapshot';
import { deskCopy } from '@/lib/desk-copy';
import { useDesk } from './use-desk';
import { DeskConnect } from './desk-connect';
import {
  KNOWN_TOOLSETS,
  type KnownToolset,
  type McpBearerTokenClaims,
} from '@stellar-whatsapp/harness';
import {
  formatLocaleMoney,
  formatLocaleTime,
  getLocaleBundle,
  LOCALE_CATALOG,
  MESSAGE_FAILURES,
  MESSAGE_REVIEW,
  resolveLanguageCode,
  SUPPORTED_LANGUAGE_CODES,
  type SupportedLanguageCode,
  t,
} from '@stellar-whatsapp/i18n';
import {
  BrandLogo,
  buildOneClickInstallUrl,
  buildScopedMcpUrl,
  CHANNEL_TARGETS,
  type ConnectorId,
  isUiSpec,
  MCP_CLIENT_TARGETS,
  TOOLSET_METADATA,
  type UiSpec,
  UiSpecRenderer,
} from '@stellar-whatsapp/ui';
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  Copy,
  Download,
  ExternalLink,
  Globe,
  KeyRound,
  LogOut,
  Send,
  Shield,
  Sparkles,
  X,
} from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { buildLocaleCookieHeader } from '@/lib/locale';
import {
  buildAuthenticatedConnectorSnippet,
  buildAuthenticatedGrokBotManifest,
  doesTokenMatchScope,
} from '@/lib/mcp-snippets';

type ActiveTab = 'chat' | 'approvals' | 'connect';

interface ChatMessage {
  readonly id: string;
  readonly role: 'user' | 'assistant';
  readonly text: string;
  readonly uiSpec?: UiSpec;
  readonly walletSections?: readonly string[];
  readonly traceId?: string;
  readonly toolsUsed?: readonly string[];
  readonly bypassBlocked?: boolean;
  readonly provider?: string;
}

interface MintedIntentInfo {
  readonly intentId: string;
  readonly approvePath: string;
  readonly absoluteUrl: string;
  readonly expiresAt: string;
}

interface BusyApprovalAction {
  readonly id: string;
  readonly action: 'approved' | 'rejected' | 'mint';
}

type McpTokenState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'minting' }
  | {
      readonly kind: 'minted';
      readonly headerValue: string;
      readonly expiresAt: string;
      readonly claims: McpBearerTokenClaims;
    }
  | {
      readonly kind: 'error';
      readonly message: string;
    };

const MCP_TOKEN_TTL_OPTIONS: ReadonlyArray<{
  readonly label: string;
  readonly seconds: number;
}> = [
  { label: '15m', seconds: 900 },
  { label: '1h', seconds: 3_600 },
  { label: '4h', seconds: 14_400 },
  { label: '24h', seconds: 86_400 },
];

export interface WorkspaceShellProps {
  readonly initialDesk: DeskSnapshot;
  readonly initialMcpUrl: string;
  readonly initialAppUrl: string;
  readonly initialLocale?: SupportedLanguageCode;
  readonly whatsappNumber?: string;
}

function appendLangToApprovePath(approvePath: string, lang: SupportedLanguageCode): string {
  const url = new URL(approvePath, window.location.origin);
  url.searchParams.set('lang', lang);
  return url.href;
}

export function WorkspaceShell({
  initialDesk,
  initialMcpUrl,
  initialAppUrl,
  initialLocale = 'en',
  whatsappNumber,
}: WorkspaceShellProps) {
  const [activeLocale, setActiveLocale] = useState<SupportedLanguageCode>(() =>
    resolveLanguageCode(initialLocale, 'en')
  );
  const [activeTab, setActiveTab] = useState<ActiveTab>('chat');

  const {
    snapshot,
    refresh: refreshWorkspace,
    access,
    request,
    logout,
    offline,
  } = useDesk(initialDesk);
  const [focusApproval, setFocusApproval] = useState<string | null>(null);
  const { workspace, approvals, opsItems, auditEvents } = snapshot;
  const copy = deskCopy[activeLocale];
  const [mintedIntents, setMintedIntents] = useState<Record<string, MintedIntentInfo>>({});
  const [chatMessages, setChatMessages] = useState<readonly ChatMessage[]>([]);

  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [approvalNotice, setApprovalNotice] = useState<string | null>(null);
  const [busyApproval, setBusyApproval] = useState<BusyApprovalAction | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [readOnlyMode, setReadOnlyMode] = useState(true);
  const [selectedToolsets, setSelectedToolsets] = useState<readonly KnownToolset[]>([
    ...KNOWN_TOOLSETS,
  ]);
  const [tokenTtlSeconds, setTokenTtlSeconds] = useState<number>(3_600);
  const [mcpTokenState, setMcpTokenState] = useState<McpTokenState>({ kind: 'idle' });
  const [inspectedConnector, setInspectedConnector] = useState<ConnectorId>('grok-bot');

  useEffect(() => {
    setMcpTokenState((state) => {
      if (access !== 'connected') return { kind: 'idle' };
      if (state.kind !== 'minted') return state;
      return snapshot.mcpTokens.some((token) => token.id === state.claims.jti)
        ? state
        : { kind: 'idle' };
    });
  }, [snapshot.mcpTokens, access]);

  useEffect(() => {
    if (mcpTokenState.kind !== 'minted') return;
    const timer = window.setTimeout(
      () => setMcpTokenState({ kind: 'idle' }),
      Math.max(0, Date.parse(mcpTokenState.expiresAt) - Date.now())
    );
    return () => window.clearTimeout(timer);
  }, [mcpTokenState]);
  const localeBundle = useMemo(() => getLocaleBundle(activeLocale, 'en'), [activeLocale]);
  const web = localeBundle.messages.web;
  const connector = mcpCredentialCopy[activeLocale];

  useEffect(() => {
    document.documentElement.lang = localeBundle.language;
    document.documentElement.dir = localeBundle.dir;
  }, [localeBundle.language, localeBundle.dir]);

  const handleLocaleChange = useCallback((nextRaw: string) => {
    const nextLang = resolveLanguageCode(nextRaw, 'en');
    const nextBundle = getLocaleBundle(nextLang, 'en');
    setActiveLocale(nextLang);
    document.documentElement.lang = nextBundle.language;
    document.documentElement.dir = nextBundle.dir;
    document.cookie = buildLocaleCookieHeader(nextLang);
    const url = new URL(window.location.href);
    url.searchParams.set('lang', nextLang);
    window.history.replaceState(window.history.state, '', url);
  }, []);

  const pendingApprovals = useMemo(
    () => approvals.filter((item) => item.status === 'pending'),
    [approvals]
  );
  const resolvedApprovals = useMemo(
    () => approvals.filter((item) => item.status !== 'pending'),
    [approvals]
  );

  const overview: UiSpec = {
    version: '1.0',
    title: workspace.name,
    subtitle: web.yellowTraySubtitle,
    blocks: [
      {
        type: 'MetricGrid',
        items: [
          { label: web.ledgerTitle, value: String(opsItems.length), tone: 'neutral' },
          {
            label: web.tabApprovals,
            value: String(pendingApprovals.length),
            tone: pendingApprovals.length ? 'warning' : 'neutral',
          },
          { label: web.auditTrailTitle, value: String(auditEvents.length), tone: 'neutral' },
        ],
      },
    ],
  };
  const transcript = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = transcript.current;
    if (box && chatMessages.length) box.scrollTop = box.scrollHeight;
  }, [chatMessages, activeTab]);

  const mintedTokenMatchesScope = useMemo(() => {
    if (mcpTokenState.kind !== 'minted') return false;
    return doesTokenMatchScope(mcpTokenState.claims, {
      readOnly: readOnlyMode,
      toolsets: selectedToolsets,
    });
  }, [mcpTokenState, readOnlyMode, selectedToolsets]);

  const activeAuthorizationHeader =
    mcpTokenState.kind === 'minted' && mintedTokenMatchesScope
      ? mcpTokenState.headerValue
      : undefined;

  const baseConnectionOptions = useMemo(
    () => ({
      mcpUrl: initialMcpUrl,
      appUrl: initialAppUrl,
      readOnly: readOnlyMode,
      toolsets: selectedToolsets,
    }),
    [initialMcpUrl, initialAppUrl, readOnlyMode, selectedToolsets]
  );

  const scopedMcpUrl = useMemo(
    () => buildScopedMcpUrl(baseConnectionOptions),
    [baseConnectionOptions]
  );

  const safeConnectionOptions = useMemo(
    () => ({
      mcpUrl: scopedMcpUrl,
      appUrl: initialAppUrl,
      readOnly: readOnlyMode,
      toolsets: selectedToolsets,
      ...(activeAuthorizationHeader ? { authorizationHeader: activeAuthorizationHeader } : {}),
    }),
    [scopedMcpUrl, initialAppUrl, readOnlyMode, selectedToolsets, activeAuthorizationHeader]
  );

  const inspectedConnectorSnippet = useMemo(
    () => buildAuthenticatedConnectorSnippet(inspectedConnector, safeConnectionOptions),
    [inspectedConnector, safeConnectionOptions]
  );

  const grokBotManifestJson = useMemo(
    () => JSON.stringify(buildAuthenticatedGrokBotManifest(safeConnectionOptions), null, 2),
    [safeConnectionOptions]
  );

  const preview = (value: string) =>
    activeAuthorizationHeader
      ? value.replaceAll(activeAuthorizationHeader, 'Bearer ••••••••')
      : value;

  const latestTelemetry = useMemo(() => {
    for (let idx = chatMessages.length - 1; idx >= 0; idx -= 1) {
      const msg = chatMessages[idx];
      if (msg && msg.role === 'assistant' && msg.traceId) {
        return msg;
      }
    }
    return null;
  }, [chatMessages]);

  const copyText = useCallback(async (key: string, value: string) => {
    if (!navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => {
        setCopiedKey((current) => (current === key ? null : current));
      }, 1600);
    } catch {
      setCopiedKey(null);
    }
  }, []);

  useEffect(() => {
    if (activeTab === 'approvals' || activeTab === 'connect') {
      void refreshWorkspace();
    }
  }, [activeTab, refreshWorkspace]);
  useEffect(() => {
    if (activeTab !== 'approvals' || !focusApproval) return;
    const row = document.getElementById('approval-' + focusApproval);
    if (row) {
      row.focus();
      setFocusApproval(null);
    }
  }, [activeTab, focusApproval, approvals]);

  const sendPrompt = useCallback(
    async (promptText: string) => {
      const trimmed = promptText.trim();
      if (!trimmed || sending) return;

      const userMessage: ChatMessage = {
        id: `usr_${crypto.randomUUID().slice(0, 8)}`,
        role: 'user',
        text: trimmed,
      };
      setChatMessages((prev) => [...prev, userMessage]);
      setDraft('');
      setSending(true);

      try {
        const response = await request('/api/chat', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            message: trimmed,
            locale: localeBundle.locale,
            history: chatMessages
              .slice(-8)
              .map((item) => ({ role: item.role, content: item.text })),
          }),
        });

        if (!response.ok) throw new Error('CHAT_UNAVAILABLE');
        const payload = (await response.json()) as {
          text?: string;
          uiSpec?: unknown;
          walletSections?: string[];
          traceId?: string;
          toolsUsed?: string[];
          bypassBlocked?: boolean;
          provider?: string;
          error?: string;
        };

        const assistantMessage: ChatMessage = {
          id: `ast_${crypto.randomUUID().slice(0, 8)}`,
          role: 'assistant',
          text: payload.text || payload.error || localeBundle.messages.whatsapp.bot.unfinished,
          uiSpec: isUiSpec(payload.uiSpec) ? payload.uiSpec : undefined,
          traceId: payload.traceId,
          walletSections: payload.walletSections,
          toolsUsed: payload.toolsUsed,
          bypassBlocked: payload.bypassBlocked,
          provider: payload.provider,
        };

        setChatMessages((prev) => [...prev, assistantMessage]);
        await refreshWorkspace();
      } catch {
        setChatMessages((prev) => [
          ...prev,
          {
            id: `err_${crypto.randomUUID().slice(0, 8)}`,
            role: 'assistant',
            text: localeBundle.messages.approval.errorGeneric,
          },
        ]);
      } finally {
        setSending(false);
      }
    },
    [chatMessages, localeBundle, refreshWorkspace, request, sending]
  );

  const handleChatSubmit = (event: FormEvent) => {
    event.preventDefault();
    void sendPrompt(draft);
  };

  const handleApprovalDecision = useCallback(
    async (approvalId: string, decision: 'approved' | 'rejected') => {
      setApprovalNotice(null);
      setBusyApproval({ id: approvalId, action: decision });
      try {
        const response = await request('/api/approvals', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'decide', approvalId, decision }),
        });
        const outcome = (await response.json()) as { delivery?: string; code?: string };
        const review = MESSAGE_REVIEW[activeLocale];
        if (outcome.delivery === 'accepted' || outcome.delivery === 'declined')
          setApprovalNotice(review[outcome.delivery]);
        else if (!response.ok) {
          const failure = MESSAGE_FAILURES[outcome.code ?? ''];
          setApprovalNotice(
            failure ? review[failure] : localeBundle.messages.approval.errorGeneric
          );
        }
        await refreshWorkspace();
      } catch {
        setApprovalNotice(localeBundle.messages.approval.errorGeneric);
      } finally {
        setBusyApproval(null);
      }
    },
    [refreshWorkspace, request, activeLocale, localeBundle.messages.approval.errorGeneric]
  );

  const handleMintOneTapSheet = useCallback(
    async (approvalId: string, openTab = false) => {
      setApprovalNotice(null);
      setBusyApproval({ id: approvalId, action: 'mint' });
      try {
        const response = await request('/api/approvals', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'mint_intent', approvalId, channel: 'whatsapp' }),
        });
        if (!response.ok) {
          setApprovalNotice(localeBundle.messages.approval.errorGeneric);
          return;
        }
        const payload = (await response.json()) as MintedIntentInfo & { ok: true };

        if (openTab) {
          window.location.assign(appendLangToApprovePath(payload.approvePath, activeLocale));
          return;
        }
        setMintedIntents((prev) => ({ ...prev, [approvalId]: payload }));
        void refreshWorkspace();
      } catch {
        setApprovalNotice(localeBundle.messages.approval.errorGeneric);
      } finally {
        setBusyApproval(null);
      }
    },
    [activeLocale, refreshWorkspace, request, localeBundle.messages.approval.errorGeneric]
  );

  const toggleToolset = (toolset: KnownToolset) => {
    setSelectedToolsets((prev) => {
      if (prev.includes(toolset)) {
        return prev.length === 1 ? prev : prev.filter((item) => item !== toolset);
      }
      return KNOWN_TOOLSETS.filter(
        (candidate) => candidate === toolset || prev.includes(candidate)
      );
    });
  };

  const selectAllToolsets = () => {
    setSelectedToolsets([...KNOWN_TOOLSETS]);
  };

  const handleMintMcpBearerToken = useCallback(async () => {
    setMcpTokenState({ kind: 'minting' });
    try {
      const response = await request('/api/mcp-token', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          readOnly: readOnlyMode,
          toolsets: selectedToolsets,
          ttlSeconds: tokenTtlSeconds,
        }),
      });
      const payload = (await response.json()) as {
        token?: string;
        expiresAt?: string;
        claims?: McpBearerTokenClaims;
        headerValue?: string;
      };

      if (
        !response.ok ||
        typeof payload.token !== 'string' ||
        typeof payload.headerValue !== 'string' ||
        typeof payload.expiresAt !== 'string' ||
        !payload.claims
      ) {
        setMcpTokenState({
          kind: 'error',
          message: localeBundle.messages.approval.errorGeneric,
        });
        return;
      }

      setMcpTokenState({
        kind: 'minted',
        headerValue: payload.headerValue,
        expiresAt: payload.expiresAt,
        claims: payload.claims,
      });
      void refreshWorkspace();
    } catch {
      setMcpTokenState({
        kind: 'error',
        message: localeBundle.messages.approval.errorGeneric,
      });
    }
  }, [
    request,
    readOnlyMode,
    selectedToolsets,
    tokenTtlSeconds,
    refreshWorkspace,
    localeBundle.messages.approval.errorGeneric,
  ]);

  const revokeMcpToken = async (id: string) => {
    try {
      const response = await request('/api/mcp-token', {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jti: id }),
      });
      if (!response.ok && response.status !== 404) return false;
      setMcpTokenState((state) =>
        state.kind === 'minted' && state.claims.jti === id ? { kind: 'idle' } : state
      );
      await refreshWorkspace();
      return true;
    } catch {
      return false;
    }
  };

  const downloadGrokBotManifest = () => {
    const blob = new Blob([`${grokBotManifestJson}\n`], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'stellar-whatsapp-grok-bot.mcp.json';
    link.click();
    URL.revokeObjectURL(url);
  };

  if (access !== 'connected')
    return (
      <DeskConnect
        language={activeLocale}
        state={access}
        onSignOut={logout}
        number={whatsappNumber}
      />
    );
  return (
    <div dir={localeBundle.dir} className="min-h-screen flex flex-col bg-[#F7F6F3] text-[#141413]">
      <header className="sticky top-0 z-20 bg-[#F7F6F3]/95 backdrop-blur-sm border-b border-[#E6E4DF]">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 min-h-16 py-2 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <img src="/icon-192.png" height="38" width="38" alt="Pasillo" className="rounded-xl" />
            <div className="min-w-0">
              <div className="font-editorial text-lg leading-tight truncate">{web.headerTitle}</div>
              <div className="text-[11px] text-[#6E6C66] truncate">{workspace.name}</div>
            </div>
          </div>

          <nav
            aria-label={web.headerTitle}
            className="order-last sm:order-none flex w-full sm:w-auto justify-between max-w-full items-stretch gap-1 bg-white border border-[#E6E4DF] rounded-lg p-1"
          >
            <button
              type="button"
              aria-pressed={activeTab === 'chat'}
              onClick={() => setActiveTab('chat')}
              className={`px-1 sm:px-3 py-2 sm:py-1.5 justify-center flex-1 sm:flex-none rounded-md text-xs font-medium cursor-pointer ${
                activeTab === 'chat'
                  ? 'bg-[#141413] text-white'
                  : 'text-[#57554F] hover:text-[#141413]'
              }`}
            >
              {web.tabChat}
            </button>
            <button
              type="button"
              aria-pressed={activeTab === 'approvals'}
              onClick={() => setActiveTab('approvals')}
              className={`px-1 sm:px-3 py-2 sm:py-1.5 justify-center flex-1 sm:flex-none rounded-md text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'approvals'
                  ? 'bg-[#141413] text-white'
                  : 'text-[#57554F] hover:text-[#141413]'
              }`}
            >
              {web.tabApprovals}
              <span
                className={`px-1.5 py-0.5 rounded-full text-[10px] font-semibold tabular-nums ${
                  pendingApprovals.length > 0
                    ? 'bg-[#FBF3DB] text-[#8A5A00]'
                    : 'bg-[#F1EFE9] text-[#6E6C66]'
                }`}
              >
                {pendingApprovals.length}
              </span>
            </button>
            <button
              type="button"
              aria-pressed={activeTab === 'connect'}
              onClick={() => setActiveTab('connect')}
              className={`px-1 sm:px-3 py-2 sm:py-1.5 justify-center flex-1 sm:flex-none rounded-md text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'connect'
                  ? 'bg-[#141413] text-white'
                  : 'text-[#57554F] hover:text-[#141413]'
              }`}
            >
              {web.tabConnect}
              <span className="px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-[#F1EFE9] text-[#57554F] tabular-nums">
                {MCP_CLIENT_TARGETS.length + CHANNEL_TARGETS.length}
              </span>
            </button>
          </nav>

          <div className="flex items-center gap-2">
            <label className="inline-flex items-center gap-1.5 rounded-md border border-[#E6E4DF] bg-white px-2 py-1 text-xs text-[#57554F]">
              <Globe className="w-3.5 h-3.5 shrink-0 text-[#6E6C66]" aria-hidden="true" />
              <span className="sr-only">{web.languageLabel}</span>
              <select
                aria-label={web.languageLabel}
                value={activeLocale}
                onChange={(event) => handleLocaleChange(event.target.value)}
                className="bg-transparent text-xs font-medium text-[#141413] focus:outline-none cursor-pointer"
              >
                {SUPPORTED_LANGUAGE_CODES.map((code) => (
                  <option key={code} value={code}>
                    {LOCALE_CATALOG[code].nativeName}
                  </option>
                ))}
              </select>
            </label>

            <button
              type="button"
              onClick={() => void logout()}
              className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-[#DFDDD7] bg-white px-3 py-2 text-xs font-medium"
            >
              <LogOut size={15} aria-hidden="true" />
              {copy.signOut}
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-8">
        {offline && (
          <div
            role="status"
            className="mb-4 text-sm flex items-center justify-between gap-3 rounded-lg bg-amber-50 border border-amber-200 px-4 py-3"
          >
            {copy.offline}
            <button
              className="cursor-pointer underline"
              type="button"
              onClick={() => window.location.reload()}
            >
              {copy.retry}
            </button>
          </div>
        )}
        {activeTab === 'chat' ? (
          <section className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_310px] gap-6 items-start">
            <div className="min-w-0 bg-white border border-[#E6E4DF] rounded-xl flex flex-col lg:min-h-[550px]">
              <div className="px-5 py-3.5 border-b border-[#EFECE6] flex items-center justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h1 className="font-editorial text-xl font-medium">{web.chatTitle}</h1>
                    <span className="font-code text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full bg-[#FBF3DB] text-[#8A5A00] border border-[#E5CA78]">
                      {workspace.currency}
                    </span>
                  </div>
                  <p className="text-xs text-[#6E6C66]">{web.chatSubtitle}</p>
                </div>
                <span
                  dir="ltr"
                  className="font-code text-[11px] px-2 py-0.5 rounded-full bg-[#F6F5F1] text-[#57554F] border border-[#E6E4DF] shrink-0"
                >
                  {snapshot.role}
                </span>
              </div>

              <div
                ref={transcript}
                role="log"
                aria-live="polite"
                className="flex-1 p-5 flex flex-col gap-4 overflow-y-auto max-h-[540px]"
              >
                <UiSpecRenderer spec={overview} locale={activeLocale} />
                {chatMessages.map((msg) => (
                  <article
                    key={msg.id}
                    className={`flex flex-col gap-2 ${
                      msg.role === 'user' ? 'items-end' : 'items-start'
                    }`}
                  >
                    <div
                      className={
                        msg.role === 'user'
                          ? 'max-w-[85%] rounded-lg bg-[#141413] text-white px-4 py-2.5 text-sm leading-relaxed'
                          : 'w-full rounded-lg border border-[#EAE8E3] bg-[#FAFAF8] px-4 py-3 text-sm text-[#141413] leading-relaxed flex flex-col gap-3'
                      }
                    >
                      <div className="whitespace-pre-wrap [overflow-wrap:anywhere]">{msg.text}</div>

                      {msg.walletSections?.map((section) => {
                        const target = new URL('/wallet/', initialMcpUrl);
                        target.searchParams.set('view', section);
                        target.searchParams.set('lang', activeLocale);
                        return (
                          <a
                            key={section}
                            href={target.href}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex w-fit items-center gap-2 rounded-full bg-[#211631] px-4 py-2 text-sm text-white"
                          >
                            {copy.openWallet}
                            {section === 'webhooks' ? ' · Webhooks' : ''}
                            <ExternalLink size={14} aria-hidden />
                          </a>
                        );
                      })}
                      {msg.uiSpec ? (
                        <UiSpecRenderer
                          spec={msg.uiSpec}
                          locale={activeLocale}

                          onOpenApproval={(id) => {
                            setFocusApproval(id);
                            setActiveTab('approvals');
                          }}
                        />
                      ) : null}

                      {msg.role === 'assistant' && (msg.traceId || msg.bypassBlocked) ? (
                        <div
                          dir="ltr"
                          className="flex flex-wrap items-center gap-2 pt-1 border-t border-[#ECEAE4] text-[11px] font-code text-[#6E6C66]"
                        >
                          {msg.traceId ? <span>trace: {msg.traceId}</span> : null}
                          {msg.toolsUsed && msg.toolsUsed.length > 0 ? (
                            <span>tools: {msg.toolsUsed.join(', ')}</span>
                          ) : null}
                          {msg.bypassBlocked ? (
                            <span className="px-2 py-0.5 rounded-full bg-[#FDEBEC] text-[#9F2F2D] font-semibold">
                              APPROVAL_BYPASS_BLOCKED
                            </span>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  </article>
                ))}
              </div>

              <form
                onSubmit={handleChatSubmit}
                className="p-4 border-t border-[#EFECE6] flex items-center gap-2.5"
              >
                <input
                  type="text"
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  aria-label={web.chatTitle}
                  placeholder={web.chatPlaceholder}
                  maxLength={16000}
                  className="min-w-0 flex-1 rounded-md border border-[#DFDDD7] bg-[#FAFAF8] px-3.5 py-2.5 text-sm text-[#141413] placeholder:text-[#8E8B82] focus:outline-none focus:border-[#141413] focus:bg-white"
                />
                <button
                  type="submit"
                  disabled={sending || draft.trim().length === 0}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[#141413] text-white px-4 py-2.5 text-xs font-medium hover:bg-[#2A2927] disabled:opacity-45 cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5 rtl:scale-x-[-1]" />
                  {sending ? web.chatRunning : web.chatSend}
                </button>
              </form>
            </div>

            <aside className="flex flex-col gap-4">
              <div className="bg-white border border-[#E6E4DF] rounded-xl p-4 flex flex-col gap-3">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#57554F]">
                  <Sparkles className="w-3.5 h-3.5" />
                  {web.quickPromptsTitle}
                </div>
                <div className="flex flex-col gap-2">
                  {copy.prompts.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      disabled={sending}
                      onClick={() => void sendPrompt(prompt)}
                      className="flex items-center justify-between gap-3 text-start rounded-lg border border-[#EAE8E3] bg-[#FAFAF8] hover:bg-[#F3F1EC] hover:border-[#D5D2C9] p-3 text-[13px] cursor-pointer disabled:opacity-50"
                    >
                      {prompt}
                      <ArrowUpRight size={15} className="shrink-0 rtl:scale-x-[-1]" />
                    </button>
                  ))}
                </div>
              </div>

              <div className="bg-white border border-[#E6E4DF] rounded-xl p-4 flex flex-col gap-3">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#57554F]">
                  <Shield className="w-3.5 h-3.5" />
                  {web.traceTitle}
                </div>
                <dl className="grid grid-cols-1 gap-2 text-xs">
                  <div className="flex justify-between gap-2 py-1 border-b border-[#F1EFEA]">
                    <dt className="text-[#6E6C66]">AI</dt>
                    <dd dir="ltr" className="font-code text-[#141413] text-end">
                      {latestTelemetry?.provider || '-'}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2 py-1 border-b border-[#F1EFEA]">
                    <dt className="text-[#6E6C66]">Latest Trace ID</dt>
                    <dd dir="ltr" className="font-code text-[#141413] break-all">
                      {latestTelemetry?.traceId ?? '-'}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2 py-1 border-b border-[#F1EFEA]">
                    <dt className="text-[#6E6C66]">Tools Used</dt>
                    <dd dir="ltr" className="font-code text-[#141413] text-end">
                      {latestTelemetry?.toolsUsed?.length
                        ? latestTelemetry.toolsUsed.join(', ')
                        : '-'}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2 py-1 border-b border-[#F1EFEA]">
                    <dt className="text-[#6E6C66]">{web.pendingQueue}</dt>
                    <dd dir="ltr" className="font-code text-[#8A5A00] font-semibold">
                      {pendingApprovals.length}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2 py-1">
                    <dt className="text-[#6E6C66]">{web.auditTrailTitle}</dt>
                    <dd dir="ltr" className="font-code text-[#141413]">
                      {auditEvents.length}
                    </dd>
                  </div>
                </dl>
              </div>
            </aside>
          </section>
        ) : null}

        {activeTab === 'approvals' ? (
          <section className="flex flex-col gap-6">
            <div className="rounded-xl border border-[#E5CA78] bg-[#FBF3DB] px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h1 className="font-editorial text-2xl font-medium text-[#5E3C00]">
                  {web.yellowTrayTitle}
                </h1>
                <p className="text-xs text-[#7D5100] mt-0.5">{web.yellowTraySubtitle}</p>
              </div>
              <span className="self-start sm:self-center font-code text-xs px-3 py-1 rounded-full bg-white/80 text-[#7D5100] border border-[#E5CA78]">
                {t(web.awaitingReview, { count: pendingApprovals.length })}
              </span>
            </div>

            <div className="flex flex-col gap-3">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-[#57554F]">
                {web.pendingQueue}
              </h2>
              {approvalNotice && (
                <p role="status" className="text-sm">
                  {approvalNotice}
                </p>
              )}
              {pendingApprovals.length === 0 ? (
                <div className="bg-white border border-[#E6E4DF] rounded-xl p-8 text-center text-sm text-[#6E6C66]">
                  {web.noPendingApprovals}
                </div>
              ) : (
                pendingApprovals.map((item) => {
                  const message = item.actionType === 'whatsapp.send_message';
                  const minted = mintedIntents[item.id];
                  const isBusy = busyApproval?.id === item.id;
                  const isApproving = isBusy && busyApproval.action === 'approved';
                  const isRejecting = isBusy && busyApproval.action === 'rejected';
                  return (
                    <div
                      key={item.id}
                      id={'approval-' + item.id}
                      tabIndex={-1}
                      className="bg-white border border-[#E5CA78] scroll-mt-36 focus:outline-2 focus:outline-amber-700 rounded-xl p-5 flex flex-col gap-4"
                    >
                      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                        <div className="flex flex-col gap-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wider bg-[#FBF3DB] text-[#8A5A00]">
                              {web.oneTapBadge}
                            </span>
                            <code dir="ltr" className="font-code text-xs text-[#57554F]">
                              {item.actionType}
                            </code>
                            <span className="text-xs text-[#78766F]">
                              {web.uiOriginLabel}: {item.sourceChannel}
                            </span>
                          </div>
                          <div className="text-base font-medium text-[#141413]">{item.summary}</div>
                          {message && <MessagePreview approval={item} locale={activeLocale} />}
                          <div dir="ltr" className="font-code text-[11px] text-[#6E6C66] break-all">
                            {web.approvalIdLabel}: {item.id}
                          </div>
                        </div>

                        <div
                          dir="ltr"
                          className="text-xl font-semibold tabular-nums text-[#141413] shrink-0"
                        >
                          {message
                            ? 'WhatsApp'
                            : formatLocaleMoney(item.amountCents, item.currency, activeLocale)}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-[#F1EFEA]">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleMintOneTapSheet(item.id, item.requiresPasskey)}
                          className="inline-flex items-center gap-1.5 rounded-md border border-[#D9B75A] bg-[#FBF3DB] px-3 py-1.5 text-xs font-medium text-[#7D5100] hover:bg-[#F6E9BE] cursor-pointer disabled:opacity-50"
                        >
                          <ExternalLink className="w-3.5 h-3.5 rtl:scale-x-[-1]" />
                          {item.requiresPasskey ? copy.passkey : web.openOneTapSheet}
                        </button>

                        {!item.requiresPasskey && (
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleApprovalDecision(item.id, 'rejected')}
                              className="rounded-md border border-[#DFDDD7] bg-white px-3.5 py-1.5 text-xs font-medium text-[#4B4A46] hover:bg-[#F7F6F3] cursor-pointer disabled:opacity-50"
                            >
                              {isRejecting ? web.rejecting : web.reject}
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleApprovalDecision(item.id, 'approved')}
                              className="rounded-md border border-[#141413] bg-[#141413] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#2A2927] cursor-pointer disabled:opacity-50"
                            >
                              {isApproving
                                ? web.approving
                                : message
                                  ? MESSAGE_REVIEW[activeLocale].send
                                  : web.approve}
                            </button>
                          </div>
                        )}
                      </div>

                      {minted ? (
                        <div className="rounded-lg border border-[#EAE8E3] bg-[#FAFAF8] p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                          <div className="min-w-0">
                            <div className="text-[11px] font-medium text-[#57554F]">
                              {web.oneTapTitle} (
                              <span dir="ltr">
                                {formatLocaleTime(minted.expiresAt, activeLocale)}
                              </span>
                              )
                            </div>
                            <code
                              dir="ltr"
                              className="block font-code text-[11px] text-[#141413] break-all"
                            >
                              {minted.intentId}
                            </code>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => void copyText(`mint_${item.id}`, minted.absoluteUrl)}
                              className="inline-flex items-center gap-1 rounded-md border border-[#DFDDD7] bg-white px-2.5 py-1 text-[11px] font-medium text-[#141413] hover:bg-[#F1EFE9] cursor-pointer"
                            >
                              {copiedKey === `mint_${item.id}` ? (
                                <Check className="w-3 h-3" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                              {copiedKey === `mint_${item.id}` ? web.copied : web.copy}
                            </button>
                            <a
                              href={appendLangToApprovePath(minted.approvePath, activeLocale)}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 rounded-md bg-[#141413] text-white px-2.5 py-1 text-[11px] font-medium hover:bg-[#2A2927]"
                            >
                              {web.uiOpenSheet}
                              <ArrowUpRight className="w-3 h-3 rtl:scale-x-[-1]" />
                            </a>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  );
                })
              )}
            </div>

            {resolvedApprovals.length > 0 ? (
              <div className="flex flex-col gap-3">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-[#57554F]">
                  {web.resolvedHistory}
                </h2>
                <div className="bg-white border border-[#E6E4DF] rounded-xl overflow-hidden">
                  <table className="w-full text-start text-xs border-collapse">
                    <thead>
                      <tr className="bg-[#F7F6F3] border-b border-[#EAE8E3] text-[#57554F]">
                        <th className="py-2.5 px-4 font-semibold">{web.stagedPayloadLabel}</th>
                        <th className="py-2.5 px-4 font-semibold">{web.actionTypeLabel}</th>
                        <th className="py-2.5 px-4 font-semibold">{web.amountLabel}</th>
                        <th className="py-2.5 px-4 font-semibold text-end">{web.uiStatusHeader}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F1EFEA]">
                      {resolvedApprovals.map((item) => (
                        <tr key={item.id}>
                          <td className="py-2.5 px-4 text-[#141413] font-medium">{item.summary}</td>
                          <td dir="ltr" className="py-2.5 px-4 font-code text-[#57554F]">
                            {item.actionType}
                          </td>
                          <td className="py-2.5 px-4 tabular-nums">
                            <span dir="ltr">
                              {formatLocaleMoney(item.amountCents, item.currency, activeLocale)}
                            </span>
                          </td>
                          <td className="py-2.5 px-4 text-end">
                            <span
                              className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wider ${
                                item.status === 'approved'
                                  ? 'bg-[#EDF3EC] text-[#2E5D34]'
                                  : 'bg-[#FDEBEC] text-[#9F2F2D]'
                              }`}
                            >
                              {item.status}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : null}

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="bg-white border border-[#E6E4DF] rounded-xl overflow-hidden">
                <div className="px-4 py-3 border-b border-[#EFECE6] text-xs font-semibold uppercase tracking-wider text-[#57554F]">
                  {web.ledgerTitle}
                </div>
                <div className="divide-y divide-[#F1EFEA]">
                  {opsItems.length === 0 && (
                    <p className="px-4 py-6 text-xs text-[#6E6C66]">{copy.noHistory}</p>
                  )}
                  {opsItems.map((item) => (
                    <div
                      key={item.id}
                      className="px-4 py-3 flex items-center justify-between gap-4"
                    >
                      <div>
                        <div className="text-xs font-medium text-[#141413]">{item.title}</div>
                        <div className="text-[11px] text-[#6E6C66]">
                          {item.kind} · {item.counterparty ?? 'Internal'}
                        </div>
                      </div>
                      <div className="text-end">
                        <div dir="ltr" className="text-xs font-semibold tabular-nums">
                          {formatLocaleMoney(item.amountCents, item.currency, activeLocale)}
                        </div>
                        <div className="text-[10px] uppercase tracking-wider text-[#6E6C66]">
                          {item.status}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="bg-white border border-[#E6E4DF] rounded-xl overflow-hidden">
                <div className="px-4 py-3 border-b border-[#EFECE6] text-xs font-semibold uppercase tracking-wider text-[#57554F]">
                  {web.auditTrailTitle}
                </div>
                <div className="divide-y divide-[#F1EFEA] max-h-60 overflow-y-auto">
                  {auditEvents.length === 0 ? (
                    <div className="px-4 py-6 text-xs text-[#6E6C66]">{copy.noHistory}</div>
                  ) : (
                    auditEvents.map((evt) => (
                      <div
                        key={evt.id}
                        className="px-4 py-2.5 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <code dir="ltr" className="font-code text-[11px] text-[#141413]">
                            {evt.action}
                          </code>
                          <div dir="ltr" className="text-[11px] text-[#6E6C66] truncate">
                            {evt.targetType}: {evt.targetId}
                          </div>
                        </div>
                        <span dir="ltr" className="font-code text-[10px] text-[#78766F] shrink-0">
                          {formatLocaleTime(evt.createdAt, activeLocale)}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          </section>
        ) : null}

        {activeTab === 'connect' ? (
          <section className="flex flex-col gap-8">
            <div className="bg-white border border-[#E6E4DF] rounded-xl p-5 flex flex-col gap-4">
              <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                <div>
                  <h1 className="font-editorial text-2xl font-medium">{web.connectTitle}</h1>
                  <p className="text-xs text-[#6E6C66] mt-0.5">{web.connectSubtitle}</p>
                </div>
                <div
                  dir="ltr"
                  className="font-code text-[11px] px-2.5 py-1 rounded-md bg-[#FAFAF8] border border-[#E6E4DF] text-[#4B4A46] self-start sm:self-auto"
                >
                  {readOnlyMode
                    ? 'search · describe · execute_read'
                    : 'search · describe · execute_read · execute'}
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_auto] gap-3 items-center">
                <div className="flex items-center gap-2 rounded-md border border-[#DFDDD7] bg-[#FAFAF8] px-3 py-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[#6E6C66] shrink-0">
                    MCP URL
                  </span>
                  <input
                    dir="ltr"
                    type="text"
                    readOnly
                    aria-label="MCP URL"
                    value={initialMcpUrl}
                    className="flex-1 bg-transparent font-code text-xs text-[#141413] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void copyText('scoped_url', scopedMcpUrl)}
                    className="inline-flex items-center gap-1 rounded border border-[#DFDDD7] bg-white px-2 py-1 text-[11px] font-medium text-[#141413] hover:bg-[#F1EFE9] cursor-pointer"
                  >
                    {copiedKey === 'scoped_url' ? (
                      <Check className="w-3 h-3" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                    {copiedKey === 'scoped_url' ? web.copied : web.copy}
                  </button>
                </div>

                <label className="inline-flex items-center gap-2 rounded-md border border-[#DFDDD7] bg-white px-3 py-2 text-xs font-medium text-[#141413] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={readOnlyMode}
                    onChange={(event) => setReadOnlyMode(event.target.checked)}
                    className="accent-[#141413]"
                  />
                  <span>{connector.read}</span>
                </label>
              </div>

              <div className="flex flex-col gap-3 pt-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span dir="ltr" className="font-code text-[11px] text-[#6E6C66]">
                      ?toolsets= ({selectedToolsets.length}/{KNOWN_TOOLSETS.length})
                    </span>
                    {selectedToolsets.length < KNOWN_TOOLSETS.length ? (
                      <button
                        type="button"
                        onClick={selectAllToolsets}
                        className="text-[11px] font-medium text-[#57554F] underline hover:text-[#141413] cursor-pointer"
                      >
                        Select all {KNOWN_TOOLSETS.length}
                      </button>
                    ) : null}
                  </div>
                  <code dir="ltr" className="font-code text-[11px] text-[#57554F] break-all">
                    {scopedMcpUrl}
                  </code>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
                  {TOOLSET_METADATA.map((meta) => {
                    const active = selectedToolsets.includes(meta.id);
                    return (
                      <button
                        key={meta.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => toggleToolset(meta.id)}
                        className={`text-start rounded-lg border px-3 py-2.5 flex flex-col gap-1 cursor-pointer ${
                          active
                            ? 'bg-[#141413] text-white border-[#141413]'
                            : 'bg-[#FAFAF8] text-[#141413] border-[#DFDDD7] hover:bg-[#F3F1EC]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span
                            dir="ltr"
                            className={`font-code text-[11px] font-semibold ${
                              active ? 'text-white' : 'text-[#141413]'
                            }`}
                          >
                            {meta.id}
                          </span>
                          <span
                            className={`text-[10px] px-1.5 py-0.5 rounded-full ${
                              active ? 'bg-white/15 text-white' : 'bg-[#EFECE6] text-[#6E6C66]'
                            }`}
                          >
                            {active ? 'on' : 'off'}
                          </span>
                        </div>
                        <span
                          className={`text-[11px] font-medium leading-tight ${
                            active ? 'text-[#F1EFE9]' : 'text-[#4B4A46]'
                          }`}
                        >
                          {meta.label}
                        </span>
                        <span
                          className={`text-[10px] leading-snug line-clamp-2 ${
                            active ? 'text-[#C8C5BC]' : 'text-[#6E6C66]'
                          }`}
                        >
                          {meta.summary}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="rounded-lg border border-[#EAE8E3] bg-[#FAFAF8] p-4 flex flex-col gap-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    <div className="w-8 h-8 rounded-md border border-[#E6E4DF] bg-white flex items-center justify-center text-[#141413] shrink-0">
                      <KeyRound className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="text-xs font-semibold text-[#141413]">{connector.token}</div>
                      <p className="text-[11px] text-[#6E6C66]">
                        {mcpTokenState.kind === 'minted' ? connector.save : connector.choose}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <label className="inline-flex items-center gap-1.5 rounded-md border border-[#DFDDD7] bg-white px-2.5 py-1.5 text-[11px] text-[#57554F]">
                      <span>TTL</span>
                      <select
                        aria-label="MCP Bearer token TTL"
                        value={tokenTtlSeconds}
                        onChange={(event) => setTokenTtlSeconds(Number(event.target.value))}
                        className="bg-transparent font-code text-[11px] font-medium text-[#141413] focus:outline-none cursor-pointer"
                      >
                        {MCP_TOKEN_TTL_OPTIONS.map((option) => (
                          <option key={option.seconds} value={option.seconds}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </label>

                    <button
                      type="button"
                      disabled={mcpTokenState.kind === 'minting'}
                      onClick={() => void handleMintMcpBearerToken()}
                      className="inline-flex items-center gap-1.5 rounded-md bg-[#141413] text-white px-3 py-1.5 text-xs font-medium hover:bg-[#2A2927] disabled:opacity-50 cursor-pointer"
                    >
                      <KeyRound className="w-3.5 h-3.5" />
                      {mcpTokenState.kind === 'minting'
                        ? connector.generating
                        : mcpTokenState.kind === 'minted'
                          ? connector.another
                          : connector.mint}
                    </button>

                    {mcpTokenState.kind === 'minted' ? (
                      <button
                        type="button"
                        onClick={() => setMcpTokenState({ kind: 'idle' })}
                        className="inline-flex items-center gap-1 rounded-md border border-[#DFDDD7] bg-white px-2.5 py-1.5 text-xs font-medium text-[#57554F] hover:text-[#141413] cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                        {connector.clear}
                      </button>
                    ) : null}
                  </div>
                </div>

                {mcpTokenState.kind === 'error' ? (
                  <div
                    role="alert"
                    className="rounded-md border border-[#E9B9BC] bg-[#FDEBEC] px-3 py-2.5 text-xs text-[#872422] flex items-start gap-2"
                  >
                    <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                    <div className="flex flex-col gap-0.5">
                      <span>{mcpTokenState.message}</span>
                    </div>
                  </div>
                ) : null}

                {mcpTokenState.kind === 'minted' ? (
                  <div className="flex flex-col gap-2">
                    {!mintedTokenMatchesScope ? (
                      <div
                        role="status"
                        className="rounded-md border border-[#E5CA78] bg-[#FBF3DB] px-3 py-2 text-xs text-[#7D5100] flex items-center gap-2"
                      >
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        <span>{connector.changed}</span>
                      </div>
                    ) : null}

                    <div className="rounded-md border border-[#DFDDD7] bg-white px-3 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="min-w-0 flex flex-col gap-1">
                        <div className="flex flex-wrap items-center gap-2 text-[11px]">
                          <span
                            className={`px-2 py-0.5 rounded-full font-semibold ${
                              mintedTokenMatchesScope
                                ? 'bg-[#EDF3EC] text-[#2E5D34]'
                                : 'bg-[#FBF3DB] text-[#8A5A00]'
                            }`}
                          >
                            {mintedTokenMatchesScope ? connector.embedded : connector.stale}
                          </span>
                          <span dir="ltr" className="font-code text-[#57554F]">
                            …{mcpTokenState.claims.jti?.slice(-8)} ·{' '}
                            {mcpTokenState.claims.readOnly ? 'read_only' : 'read_write'}
                          </span>
                          <span dir="ltr" className="font-code text-[#57554F]">
                            toolsets: {(mcpTokenState.claims.toolsets ?? KNOWN_TOOLSETS).join(', ')}
                          </span>
                          <span dir="ltr" className="font-code text-[#6E6C66]">
                            expires: {formatLocaleTime(mcpTokenState.expiresAt, activeLocale)}
                          </span>
                        </div>
                        <code dir="ltr" className="font-code text-[11px] text-[#141413] break-all">
                          Authorization: Bearer ••••••••
                        </code>
                      </div>
                      <button
                        type="button"
                        disabled={!mintedTokenMatchesScope}
                        onClick={() =>
                          void copyText(
                            'mcp_auth_header',
                            `Authorization: ${mcpTokenState.headerValue}`
                          )
                        }
                        className="inline-flex items-center gap-1 rounded-md border border-[#DFDDD7] bg-[#FAFAF8] px-2.5 py-1.5 text-[11px] font-medium text-[#141413] hover:bg-[#F1EFE9] cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shrink-0 self-start sm:self-center"
                      >
                        {copiedKey === 'mcp_auth_header' ? (
                          <Check className="w-3 h-3" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                        {copiedKey === 'mcp_auth_header' ? web.copied : connector.header}
                      </button>
                    </div>
                  </div>
                ) : null}
                <McpCredentials
                  tokens={snapshot.mcpTokens}
                  locale={activeLocale}
                  onRevoke={revokeMcpToken}
                />
              </div>
            </div>

            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-[#57554F]">
                  MCP Agent Clients ({MCP_CLIENT_TARGETS.length})
                </h2>
                <span className="text-[11px] text-[#6E6C66]">Streamable HTTP · Bearer</span>
              </div>
              <p className="text-xs text-[#57554F]">{connector.instructions}</p>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {MCP_CLIENT_TARGETS.map((target) => {
                  const installUrl = buildOneClickInstallUrl(target.id, baseConnectionOptions);
                  const isSelected = inspectedConnector === target.id;
                  return (
                    <article
                      key={target.id}
                      className={`bg-white border rounded-xl p-4 flex flex-col justify-between gap-4 ${
                        isSelected ? 'border-[#141413]' : 'border-[#E6E4DF]'
                      }`}
                    >
                      <div className="flex flex-col gap-2.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2.5">
                            <div className="w-9 h-9 rounded-lg border border-[#EAE8E3] bg-[#FAFAF8] flex items-center justify-center text-[#141413]">
                              <BrandLogo id={target.id} size={19} title={target.label} />
                            </div>
                            <div>
                              <h3 className="text-sm font-semibold text-[#141413]">
                                {target.label}
                              </h3>
                              <code
                                dir="ltr"
                                className="font-code text-[10px] [overflow-wrap:anywhere] text-[#78766F]"
                              >
                                {target.configPath}
                              </code>
                            </div>
                          </div>
                          <span
                            dir="ltr"
                            className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-[#F2F1ED] text-[#57554F]"
                          >
                            HTTP MCP
                          </span>
                        </div>
                        <p className="text-xs text-[#57554F] leading-relaxed">{target.summary}</p>
                      </div>

                      <div className="flex flex-col gap-2 pt-2 border-t border-[#F1EFEA]">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {installUrl ? (
                            <a
                              href={installUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 rounded-md bg-[#141413] text-white px-2.5 py-1.5 text-[11px] font-medium hover:bg-[#2A2927]"
                            >
                              {connector.setup}
                              <ArrowUpRight className="w-3 h-3 rtl:scale-x-[-1]" />
                            </a>
                          ) : null}

                          <button
                            type="button"
                            disabled={!activeAuthorizationHeader}
                            onClick={() =>
                              void copyText(
                                `config_${target.id}`,
                                buildAuthenticatedConnectorSnippet(target.id, safeConnectionOptions)
                              )
                            }
                            className="inline-flex items-center gap-1 rounded-md border border-[#DFDDD7] bg-white px-2.5 py-1.5 text-[11px] font-medium text-[#141413] hover:bg-[#F7F6F3] cursor-pointer disabled:opacity-50"
                          >
                            {copiedKey === `config_${target.id}` ? (
                              <Check className="w-3 h-3" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                            {copiedKey === `config_${target.id}` ? web.copied : connector.config}
                          </button>

                          <button
                            type="button"
                            onClick={() => setInspectedConnector(target.id)}
                            className="inline-flex items-center gap-1 rounded-md border border-[#EAE8E3] bg-[#FAFAF8] px-2.5 py-1.5 text-[11px] font-medium text-[#57554F] hover:text-[#141413] cursor-pointer"
                          >
                            Snippet
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="bg-white border border-[#E6E4DF] rounded-xl overflow-hidden flex flex-col">
                <div className="px-4 py-3 border-b border-[#EFECE6] flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <BrandLogo id={inspectedConnector} size={16} />
                    <span className="text-xs font-semibold text-[#141413]">
                      Selected Config (<span dir="ltr">{inspectedConnector}</span>)
                    </span>
                    {activeAuthorizationHeader && inspectedConnector !== 'whatsapp' ? (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#EDF3EC] text-[#2E5D34]">
                        Bearer Auth
                      </span>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    disabled={inspectedConnector !== 'whatsapp' && !activeAuthorizationHeader}
                    onClick={() =>
                      void copyText(`snippet_${inspectedConnector}`, inspectedConnectorSnippet)
                    }
                    className="inline-flex items-center gap-1 rounded-md border border-[#DFDDD7] bg-white px-2.5 py-1 text-[11px] font-medium text-[#141413] hover:bg-[#F7F6F3] cursor-pointer"
                  >
                    {copiedKey === `snippet_${inspectedConnector}` ? (
                      <Check className="w-3 h-3" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                    {copiedKey === `snippet_${inspectedConnector}` ? web.copied : web.copy}
                  </button>
                </div>
                <pre
                  dir="ltr"
                  className="m-0 p-4 font-code text-[11px] leading-relaxed text-[#2F2E2B] bg-[#FAFAF8] overflow-x-auto flex-1"
                >
                  {preview(inspectedConnectorSnippet)}
                </pre>
              </div>

              <div className="bg-white border border-[#E6E4DF] rounded-xl overflow-hidden flex flex-col">
                <div className="px-4 py-3 border-b border-[#EFECE6] flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <BrandLogo id="grok-bot" size={16} />
                    <span className="text-xs font-semibold text-[#141413]">
                      Grok Bot MCP Manifest JSON
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={!activeAuthorizationHeader}
                      onClick={() => void copyText('grok_manifest', grokBotManifestJson)}
                      className="inline-flex items-center gap-1 rounded-md border border-[#DFDDD7] bg-white px-2.5 py-1 text-[11px] font-medium text-[#141413] hover:bg-[#F7F6F3] cursor-pointer"
                    >
                      {copiedKey === 'grok_manifest' ? (
                        <Check className="w-3 h-3" />
                      ) : (
                        <Copy className="w-3 h-3" />
                      )}
                      {copiedKey === 'grok_manifest' ? web.copied : `${web.copy} JSON`}
                    </button>
                    <button
                      type="button"
                      disabled={!activeAuthorizationHeader}
                      onClick={downloadGrokBotManifest}
                      className="inline-flex items-center gap-1 rounded-md bg-[#141413] text-white px-2.5 py-1 text-[11px] font-medium hover:bg-[#2A2927] cursor-pointer"
                    >
                      <Download className="w-3 h-3" />
                      Download
                    </button>
                  </div>
                </div>
                <pre
                  dir="ltr"
                  className="m-0 p-4 font-code text-[11px] leading-relaxed text-[#2F2E2B] bg-[#FAFAF8] overflow-x-auto flex-1 max-h-72"
                >
                  {preview(grokBotManifestJson)}
                </pre>
              </div>
            </div>

            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-[#57554F]">
                  WhatsApp Channel ({CHANNEL_TARGETS.length})
                </h2>
                <span className="text-[11px] text-[#6E6C66]">
                  Fail-closed Meta HMAC-SHA256 webhook verification
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {CHANNEL_TARGETS.map((channel) => {
                  const webhookUrl = `${initialAppUrl.replace(/\/$/, '')}${channel.configPath}`;
                  return (
                    <article
                      key={channel.id}
                      className="bg-white border border-[#E6E4DF] rounded-xl p-4 flex flex-col gap-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2.5">
                          <div className="w-9 h-9 rounded-lg border border-[#EAE8E3] bg-[#FAFAF8] flex items-center justify-center text-[#141413]">
                            <BrandLogo id={channel.id} size={19} title={channel.label} />
                          </div>
                          <div>
                            <h3 className="text-sm font-semibold text-[#141413]">
                              {channel.label}
                            </h3>
                            <code
                              dir="ltr"
                              className="font-code text-[11px] [overflow-wrap:anywhere] text-[#6E6C66]"
                            >
                              {webhookUrl}
                            </code>
                          </div>
                        </div>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-[#EDF3EC] text-[#2E5D34]">
                          Webhook
                        </span>
                      </div>

                      <p className="text-xs text-[#57554F]">{channel.summary}</p>
                      <p className="text-[11px] text-[#78766F]">{channel.docsNote}</p>

                      <div className="flex items-center gap-2 pt-2 border-t border-[#F1EFEA]">
                        <button
                          type="button"
                          onClick={() => void copyText(`wh_${channel.id}`, webhookUrl)}
                          className="inline-flex items-center gap-1 rounded-md border border-[#DFDDD7] bg-white px-2.5 py-1.5 text-[11px] font-medium text-[#141413] hover:bg-[#F7F6F3] cursor-pointer"
                        >
                          {copiedKey === `wh_${channel.id}` ? (
                            <Check className="w-3 h-3" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                          {copiedKey === `wh_${channel.id}` ? web.copied : web.copy}
                        </button>
                        <button
                          type="button"
                          onClick={() => setInspectedConnector(channel.id)}
                          className="inline-flex items-center gap-1 rounded-md border border-[#EAE8E3] bg-[#FAFAF8] px-2.5 py-1.5 text-[11px] font-medium text-[#57554F] hover:text-[#141413] cursor-pointer"
                        >
                          Snippet
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>
          </section>
        ) : null}
      </main>
    </div>
  );
}
