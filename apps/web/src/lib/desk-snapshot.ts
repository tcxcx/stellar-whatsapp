import { KNOWN_TOOLSETS } from '@stellar-whatsapp/harness';
import { z } from 'zod';

const money = { amountCents: z.number().int(), currency: z.string() };
export const approvalSummary = z.object({
  id: z.string(),
  actionType: z.string(),
  summary: z.string(),
  ...money,
  status: z.enum(['pending', 'approved', 'rejected', 'cancelled', 'expired']),
  sourceChannel: z.string(),
});

export const deskSnapshot = z.object({
  actorId: z.string().min(1),
  role: z.enum(['owner', 'admin']),
  expiresAt: z.iso.datetime(),
  workspace: z.object({ id: z.string(), name: z.string(), plan: z.string(), currency: z.string() }),
  mcpTokens: z.array(
    z.object({
      id: z.string().min(1).max(120),
      scope: z.enum(['workspace', 'personal']),
      readOnly: z.boolean(),
      toolsets: z.array(z.enum(KNOWN_TOOLSETS)).min(1),
      issuedAt: z.iso.datetime(),
      expiresAt: z.iso.datetime(),
    })
  ),
  approvals: z.array(
    approvalSummary.extend({
      requiresPasskey: z.boolean(),
      expiresAt: z.string(),
      payload: z.object({ recipientWaId: z.string().optional(), body: z.string().optional() }),
    })
  ),
  opsItems: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      kind: z.string(),
      counterparty: z.string().nullable(),
      ...money,
      status: z.string(),
    })
  ),
  auditEvents: z.array(
    z.object({
      id: z.string(),
      action: z.string(),
      targetType: z.string(),
      targetId: z.string(),
      createdAt: z.string(),
    })
  ),
});
export type DeskSnapshot = z.infer<typeof deskSnapshot>;
