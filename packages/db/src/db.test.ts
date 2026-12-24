import { describe, expect, test } from 'bun:test';
import { createMemoryHarnessStore } from './memory-store';
import { createSqliteHarnessStore } from './sqlite-store';
import { hashSecretToken } from './store';

describe('@stellar-whatsapp/db stores (memory + sqlite)', () => {
  for (const [label, create] of [
    ['memory', () => createMemoryHarnessStore()],
    ['sqlite', () => createSqliteHarnessStore(':memory:')],
  ] as const) {
    test(`${label}: seeds workspace, runs OTP verification, stages HITL approval, and consumes one-time intent`, async () => {
      const store = create();
      const { workspace, user } = await store.seedDemoWorkspace();
      expect(workspace.name).toBe('Stellar WhatsApp Studio');
      const identities = await store.listChannelIdentities(workspace.id);
      expect(identities.length).toBeGreaterThanOrEqual(1);
      expect(identities[0]?.channel).toBe('whatsapp');

      const codeHash = await hashSecretToken('123456', 'otp');
      const now = new Date();
      await store.createChannelOtp({
        channel: 'whatsapp',
        externalUserId: 'wa_user_1',
        email: user.email,
        codeHash,
        expiresAt: new Date(now.getTime() + 60_000).toISOString(),
      });

      const bad = await store.verifyAndConsumeChannelOtp({
        channel: 'whatsapp',
        externalUserId: 'wa_user_1',
        codeHash: await hashSecretToken('999999', 'otp'),
        nowIso: now.toISOString(),
      });
      expect(bad).toEqual({ ok: false, reason: 'invalid_code' });

      const good = await store.verifyAndConsumeChannelOtp({
        channel: 'whatsapp',
        externalUserId: 'wa_user_1',
        codeHash,
        nowIso: now.toISOString(),
      });
      expect(good).toEqual({ ok: true, email: user.email });

      const replay = await store.verifyAndConsumeChannelOtp({
        channel: 'whatsapp',
        externalUserId: 'wa_user_1',
        codeHash,
        nowIso: now.toISOString(),
      });
      expect(replay.ok).toBe(false);

      const staged = await store.stageApproval({
        workspaceId: workspace.id,
        createdByUserId: user.id,
        actionType: 'ops.send_invoice',
        summary: 'Send Q1 invoice to Northwind',
        amountCents: 420_000,
        payload: { invoiceId: 'inv_1' },
        sourceChannel: 'whatsapp',
      });
      const intentTokenHash = await hashSecretToken('secret_one_tap_token', 'intent');
      const intent = await store.createApprovalIntent({
        approvalId: staged.id,
        workspaceId: workspace.id,
        userId: user.id,
        tokenHash: intentTokenHash,
        channel: 'whatsapp',
      });

      const consumed = await store.consumeApprovalIntent(
        intent.id,
        intentTokenHash,
        now.toISOString()
      );
      expect(consumed?.id).toBe(intent.id);
      const secondConsume = await store.consumeApprovalIntent(
        intent.id,
        intentTokenHash,
        now.toISOString()
      );
      expect(secondConsume).toBeNull();

      const decided = await store.decideApproval({
        approvalId: staged.id,
        workspaceId: workspace.id,
        actorUserId: user.id,
        decision: 'approved',
      });
      expect(decided?.status).toBe('approved');

      if ('close' in store && typeof store.close === 'function') {
        store.close();
      }
    });
  }
});
