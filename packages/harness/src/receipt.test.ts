import { describe, expect, test } from 'bun:test';
import { ExecutionReceiptSchema, runWithTurnLifecycle, ToolBlockedError } from './receipt';

describe('ExecutionReceipt & runWithTurnLifecycle', () => {
  test('produces validated hitl_required receipt when an approval is staged', async () => {
    let observedAfterTurn = false;
    const outcome = await runWithTurnLifecycle(
      {
        scope: 'workspace',
        channel: 'web',
        workspaceId: 'ws_demo',
        actorId: 'usr_1',
        hooks: {
          beforeToolCall: () => ({ allow: true }),
          afterTurn: (receipt) => {
            observedAfterTurn = ExecutionReceiptSchema.safeParse(receipt).success;
          },
        },
      },
      async (ctx) => {
        const res = await ctx.invokeTool('ops.stage_payout', { amountCents: 5000 }, () => ({
          approvalId: 'apr_1234',
        }));
        ctx.markHitlRequired(res.approvalId);
        return res;
      }
    );

    expect(outcome.ok).toBe(true);
    expect(observedAfterTurn).toBe(true);
    expect(outcome.receipt.status).toBe('hitl_required');
    expect(outcome.receipt.stagedApprovalIds).toEqual(['apr_1234']);
    expect(outcome.receipt.toolCalls).toHaveLength(1);
    expect(outcome.receipt.toolCalls[0]?.ok).toBe(true);
  });

  test('fails closed when beforeToolCall denies or throws without invoking tool', async () => {
    let executed = false;
    const denied = await runWithTurnLifecycle(
      {
        scope: 'workspace',
        channel: 'whatsapp',
        workspaceId: 'ws_demo',
        actorId: 'usr_1',
        hooks: {
          beforeToolCall: () => ({ allow: false, reason: 'write blocked', code: 'READ_ONLY' }),
        },
      },
      async (ctx) => {
        await ctx.invokeTool('ops.stage_payout', {}, () => {
          executed = true;
          return 'should-not-run';
        });
      }
    );

    expect(executed).toBe(false);
    expect(denied.ok).toBe(false);
    if (!denied.ok) {
      expect(denied.error).toBeInstanceOf(ToolBlockedError);
      expect(denied.receipt.status).toBe('failed');
      expect(denied.receipt.toolCalls[0]?.blocked).toBe(true);
      expect(denied.receipt.toolCalls[0]?.errorCode).toBe('READ_ONLY');
    }

    const throwingHook = await runWithTurnLifecycle(
      {
        scope: 'personal',
        channel: 'mcp',
        workspaceId: 'ws_demo',
        actorId: 'usr_1',
        hooks: {
          beforeToolCall: () => {
            throw new Error('policy engine unreachable');
          },
        },
      },
      async (ctx) => {
        await ctx.invokeTool('ops.create_draft', {}, () => {
          executed = true;
        });
      }
    );

    expect(executed).toBe(false);
    expect(throwingHook.ok).toBe(false);
    expect(throwingHook.receipt.status).toBe('failed');
  });

  test('records delivery_uncertain status when channel delivery is ambiguous', async () => {
    const outcome = await runWithTurnLifecycle(
      {
        scope: 'workspace',
        channel: 'whatsapp',
        workspaceId: 'ws_demo',
        actorId: 'usr_1',
      },
      async (ctx) => {
        ctx.markDeliveryUncertain('webhook_timeout');
        return 'sent?';
      }
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.receipt.status).toBe('delivery_uncertain');
    expect(outcome.receipt.metadata?.['deliveryUncertainReason']).toBe('webhook_timeout');
  });
});
