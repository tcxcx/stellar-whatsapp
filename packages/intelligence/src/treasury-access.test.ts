import { expect, test } from 'bun:test';
import { createMemoryHarnessStore } from '@stellar-whatsapp/db';
import { executeCanonicalTool, type ToolExecutorContext } from './tool-executor';

test('a Code Mode treasury freeze preserves the latest rules and defeats a concurrent tightening', async () => {
  const store = createMemoryHarnessStore();
  const { workspace, user } = await store.seedDemoWorkspace();
  const context: ToolExecutorContext = {
    store,
    actorId: user.id,
    workspaceId: workspace.id,
    channel: 'mcp',
    scope: 'workspace',
    readOnly: false,
  };
  await store.upsertTreasuryPolicy({
    workspaceId: workspace.id,
    expectedPolicyVersion: 0,
    customerId: user.id,
    updatedByUserId: user.id,
    maxSingleTransferUsdCents: 100,
    maxDailyVolumeUsdCents: 500,
    maxWeeklyVolumeUsdCents: 1_000,
  });
  const racing: ToolExecutorContext = {
    ...context,
    store: {
      ...store,
      async upsertTreasuryPolicy(input) {
        await executeCanonicalTool(context, 'wallet.stage_treasury', {
          action: 'kill_switch',
          maxDailyVolumeUsdCents: 1_000_000,
        });
        return store.upsertTreasuryPolicy(input);
      },
    },
  };
  await expect(
    executeCanonicalTool(racing, 'wallet.stage_treasury', {
      action: 'policy',
      enabled: false,
      maxDailyVolumeUsdCents: 400,
    })
  ).rejects.toMatchObject({ code: 'TREASURY_POLICY_CHANGED', status: 409 });
  expect(await store.getTreasuryPolicy(workspace.id)).toMatchObject({
    customerId: user.id,
    enabled: true,
    policyVersion: 2,
    killSwitchEngaged: true,
    maxDailyVolumeUsdCents: 500,
  });
});

test('the workspace owner can review treasury status but personal wallets cannot use company funds', async () => {
  const store = createMemoryHarnessStore();
  const { workspace, user } = await store.seedDemoWorkspace();
  const initial = await store.listPendingApprovals(workspace.id);
  const context: ToolExecutorContext = {
    store,
    actorId: user.id,
    workspaceId: workspace.id,
    channel: 'mcp',
    scope: 'workspace',
    readOnly: true,
  };
  const result = await executeCanonicalTool(context, 'wallet.treasury_read');
  expect(result).toMatchObject({ action: 'status', policy: null, recentTransfers: [] });
  const personal: ToolExecutorContext = {
    ...context,
    scope: 'personal',
    capabilities: { treasuryWorkspaceId: workspace.id },
  };
  await expect(executeCanonicalTool(personal, 'wallet.treasury_read')).rejects.toMatchObject({
    status: 403,
  });
  await expect(
    executeCanonicalTool({ ...context, actorId: 'other' }, 'wallet.treasury_read')
  ).rejects.toMatchObject({ status: 403 });
  await expect(
    executeCanonicalTool(context, 'wallet.stage_treasury', { action: 'policy' })
  ).rejects.toMatchObject({ status: 403 });
  await expect(
    executeCanonicalTool({ ...context, readOnly: false }, 'wallet.stage_treasury', {
      action: 'transfer',
    })
  ).rejects.toMatchObject({ status: 503 });
  expect(await store.listPendingApprovals(workspace.id)).toEqual(initial);
});
