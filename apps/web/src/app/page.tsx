import { resolveLanguageModel } from '@stellar-whatsapp/intelligence';
import { cookies, headers } from 'next/headers';
import { WorkspaceShell } from '@/components/workspace-shell';
import { PASILLO_LOCALE_COOKIE, resolveServerWebLocale } from '@/lib/locale';
import { getRuntimeContext } from '@/lib/runtime';

export const dynamic = 'force-dynamic';

interface HomePageProps {
  readonly searchParams: Promise<{ readonly lang?: string | string[] }>;
}

export default async function HomePage({ searchParams }: HomePageProps) {
  const [query, cookieStore, headerStore, { store, workspace }] = await Promise.all([
    searchParams,
    cookies(),
    headers(),
    getRuntimeContext(),
  ]);

  const localeBundle = resolveServerWebLocale({
    searchParamLang: query.lang,
    cookieLang: cookieStore.get(PASILLO_LOCALE_COOKIE)?.value,
    acceptLanguage: headerStore.get('accept-language'),
  });

  const [approvals, opsItems, auditEvents] = await Promise.all([
    store.listPendingApprovals(workspace.id),
    store.listOpsItems(workspace.id),
    store.listAuditEvents(workspace.id, 20),
  ]);

  const initialMcpUrl = process.env.NEXT_PUBLIC_MCP_URL?.trim() || 'http://localhost:8788/mcp';
  const initialAppUrl = process.env.NEXT_PUBLIC_APP_URL?.trim() || 'http://localhost:3000';
  let aiProviderLabel = 'unconfigured AI key';
  try {
    const resolvedModel = resolveLanguageModel();
    aiProviderLabel = `${resolvedModel.provider} · ${resolvedModel.modelId}`;
  } catch {}

  return (
    <WorkspaceShell
      initialWorkspace={workspace}
      initialApprovals={approvals}
      initialOpsItems={opsItems}
      initialAuditEvents={auditEvents}
      initialMcpUrl={initialMcpUrl}
      initialAppUrl={initialAppUrl}
      aiProviderLabel={aiProviderLabel}
      initialLocale={localeBundle.language}
    />
  );
}
