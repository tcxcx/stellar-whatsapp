import { WorkspaceShell } from '@/components/workspace-shell';
import { getRuntimeContext } from '@/lib/runtime';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const { store, workspace } = await getRuntimeContext();
  const [approvals, opsItems, auditEvents] = await Promise.all([
    store.listPendingApprovals(workspace.id),
    store.listOpsItems(workspace.id),
    store.listAuditEvents(workspace.id, 20),
  ]);

  const initialMcpUrl = process.env.NEXT_PUBLIC_MCP_URL?.trim() || 'http://localhost:8788/mcp';
  const initialAppUrl = process.env.NEXT_PUBLIC_APP_URL?.trim() || 'http://localhost:3000';
  const provider = process.env.AI_PROVIDER?.trim() || 'mock';
  const model = process.env.AI_DEFAULT_MODEL?.trim() || 'deterministic-mock';
  const aiProviderLabel = provider === 'mock' ? 'zero-key mock' : `${provider} · ${model}`;

  return (
    <WorkspaceShell
      initialWorkspace={workspace}
      initialApprovals={approvals}
      initialOpsItems={opsItems}
      initialAuditEvents={auditEvents}
      initialMcpUrl={initialMcpUrl}
      initialAppUrl={initialAppUrl}
      aiProviderLabel={aiProviderLabel}
    />
  );
}
