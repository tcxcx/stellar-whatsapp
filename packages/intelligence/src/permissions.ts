import {
  effectiveSpentTodayCents,
  hashSecretToken,
  type CustomerWalletRecord,
  type HarnessStore,
  type PendingApprovalRecord,
  type SessionDelegationRecord,
  type WalletApprovalSessionRecord,
} from '@stellar-whatsapp/db';
import { isSep24Recipient } from '@stellar-whatsapp/wallet-stellar';
import { z } from 'zod';

const transferAction = z.enum([
  'remittance',
  'wallet.prepare_remittance',
  'whatsapp.stage_transfer',
]);
function isSwap(name: string | undefined) {
  return name === 'fx_convert' || name === 'whatsapp.stage_fx_convert';
}

export const preparationBounds = {
  nameLength: 64,
  minCents: 100,
  maxSingleCents: 10_000_000,
  maxDailyCents: 50_000_000,
  minHours: 1,
  maxHours: 720,
  recipients: 50,
  recipientLength: 70,
} as const;

const contact = z
  .string()
  .trim()
  .max(preparationBounds.recipientLength)
  .refine((value) => /^\+?[1-9]\d{6,14}$/.test(value) || isSep24Recipient(value))
  .transform((value) => value.replace(/^\+?(?=\d)/, '+'));
export const scopeInput = z
  .strictObject({
    action: z.literal('delegate').optional(),
    delegateLabel: z
      .string()
      .trim()
      .min(1)
      .max(preparationBounds.nameLength)
      .regex(/^[^\p{Cc}\p{Cf}]+$/u),
    maxPerTxCents: z
      .number()
      .int()
      .min(preparationBounds.minCents)
      .max(preparationBounds.maxSingleCents),
    maxDailyCents: z
      .number()
      .int()
      .min(preparationBounds.minCents)
      .max(preparationBounds.maxDailyCents),
    currency: z.literal('USD').optional(),
    expiresInHours: z
      .number()
      .int()
      .min(preparationBounds.minHours)
      .max(preparationBounds.maxHours)
      .default(168),
    allowedActions: z
      .array(z.union([transferAction, z.enum(['fx_convert', 'whatsapp.stage_fx_convert'])]))
      .length(1)
      .default(['remittance']),
    allowedRecipients: z.array(contact).max(preparationBounds.recipients).default([]),
    recurrence: z.enum(['one_time', 'daily', 'weekly', 'monthly']).default('one_time'),
  })
  .refine(
    (data) =>
      data.maxPerTxCents <= data.maxDailyCents &&
      new Set(data.allowedRecipients).size === data.allowedRecipients.length &&
      (!isSwap(data.allowedActions[0]) || !data.allowedRecipients.length)
  );

export function permissionTerms(row: SessionDelegationRecord) {
  return {
    delegationId: row.id,
    customerId: row.customerId,
    delegateLabel: row.delegateLabel,
    scopeKind: row.scopeKind,
    maxPerTxCents: row.maxPerTxCents,
    maxDailyCents: row.maxDailyCents,
    currency: 'USD',
    allowedRecipients: [...row.allowedCorridors],
    recurrence: row.recurrence,
    expiresAt: row.expiresAt,
    preparationOnly: true,
  } as const;
}

type DraftApproval = Pick<
  PendingApprovalRecord,
  'actionType' | 'summary' | 'amountCents' | 'currency' | 'payload'
>;

export async function createPreparationLimit<T>(
  store: HarnessStore,
  wallet: CustomerWalletRecord,
  now: Date,
  input: z.output<typeof scopeInput>,
  stage: (action: DraftApproval) => Promise<T>
) {
  const { customerId, workspaceId, passkeyPublicKeySpki } = wallet;
  if (!passkeyPublicKeySpki || !wallet.passkeyCredentialId) throw Error('WALLET_NOT_LINKED');
  const at = now.toISOString();
  const row = await store.saveSessionDelegation({
    id: 'del_' + crypto.randomUUID(),
    customerId,
    workspaceId,
    delegatePublicKey: passkeyPublicKeySpki,
    delegateLabel: input.delegateLabel,
    maxPerTxCents: input.maxPerTxCents,
    maxDailyCents: input.maxDailyCents,
    recurrence: input.recurrence,
    scopeKind: isSwap(input.allowedActions[0]) ? 'fx_convert' : 'remittance',
    allowedCorridors: input.allowedRecipients,
    status: 'staged',
    expiresAt: new Date(now.getTime() + input.expiresInHours * 3600000).toISOString(),
    createdAt: at,
    updatedAt: at,
  });
  try {
    const approval = await stage({
      actionType: 'wallet.session_delegation',
      summary: row.delegateLabel,
      amountCents: row.maxDailyCents,
      currency: 'USD',
      payload: permissionTerms(row),
    });
    return { row, approval };
  } catch (error) {
    await store.updateSessionDelegation(row.id, {
      expectedStatus: 'staged',
      status: 'revoked',
      updatedAt: at,
    });
    throw error;
  }
}

export async function revokePreparationLimit(
  store: HarnessStore,
  wallet: CustomerWalletRecord,
  id: string,
  nowIso: string
) {
  const row = await store.getSessionDelegation(id, nowIso);
  if (
    !row ||
    row.workspaceId !== wallet.workspaceId ||
    row.customerId !== wallet.customerId ||
    !['active', 'staged'].includes(row.status) ||
    row.expiresAt <= nowIso
  )
    return false;
  return Boolean(
    await store.updateSessionDelegation(id, {
      expectedStatus: row.status,
      status: 'revoked',
      updatedAt: nowIso,
    })
  );
}

export function permissionHash(wallet: CustomerWalletRecord, row: SessionDelegationRecord) {
  return hashSecretToken(
    JSON.stringify([
      wallet.workspaceId,
      wallet.stellarAddress,
      wallet.stellarNetwork,
      wallet.passkeyCredentialId,
      row.delegatePublicKey,
      permissionTerms(row),
    ]),
    'pasillo:preparation:v1'
  );
}

export interface DraftLimitView {
  id: string;
  delegateLabel: string;
  scopeKind: 'remittance' | 'fx_convert';
  recurrence: SessionDelegationRecord['recurrence'];
  allowedRecipients: string[];
  status: 'pending' | 'active' | 'expired' | 'revoked' | 'unavailable' | 'used' | 'waiting';
  maxPerTxCents: number;
  maxDailyCents: number;
  spentTodayCents: number;
  availableCents: number;
  expiresAt: string;
  approvalId?: string;
  reviewUntil?: string;
  resetsAt?: string;
}

function nextPeriod(row: SessionDelegationRecord, nowIso: string) {
  if (!row.spentDayIso) return null;
  const start = new Date(row.spentDayIso + 'T00:00:00Z');
  switch (row.recurrence) {
    case 'one_time':
      return 'used';
    case 'daily':
      if (
        effectiveSpentTodayCents(row, nowIso) < row.maxDailyCents &&
        row.spentDayIso <= nowIso.slice(0, 10)
      )
        return null;
      start.setUTCDate(start.getUTCDate() + 1);
      break;
    case 'weekly':
      start.setUTCDate(start.getUTCDate() + 7 - ((start.getUTCDay() + 6) % 7));
      break;
    case 'monthly':
      start.setUTCMonth(start.getUTCMonth() + 1, 1);
      break;
  }
  if (!Number.isFinite(start.getTime())) return 'used';
  const resetsAt = start.toISOString();
  if (resetsAt <= nowIso) return null;
  return resetsAt >= row.expiresAt ? 'used' : resetsAt;
}

export async function draftLimitViews(input: {
  wallet: CustomerWalletRecord | null;
  customerId: string;
  workspaceId: string;
  rows: readonly SessionDelegationRecord[];
  sessions: readonly WalletApprovalSessionRecord[];
  nowIso: string;
}): Promise<DraftLimitView[]> {
  const { rows, wallet, sessions, customerId, workspaceId, nowIso } = input;
  const reviews = new Map<string, WalletApprovalSessionRecord>();
  for (const session of sessions) {
    if (
      session.sessionKind !== 'session_delegation' ||
      session.workspaceId !== workspaceId ||
      session.customerId !== customerId
    )
      continue;
    const meta = session.prepared['actionMetadata'];
    if (
      !meta ||
      typeof meta !== 'object' ||
      !('delegationId' in meta) ||
      typeof meta.delegationId !== 'string'
    )
      continue;
    if (!reviews.has(meta.delegationId)) reviews.set(meta.delegationId, session);
  }
  const result: DraftLimitView[] = [];
  for (const row of rows) {
    if (
      row.workspaceId !== workspaceId ||
      row.customerId !== customerId ||
      row.scopeKind === 'all_bounded'
    )
      continue;
    const { id, delegateLabel, scopeKind, recurrence, maxPerTxCents, maxDailyCents, expiresAt } =
      row;
    const spentTodayCents = effectiveSpentTodayCents(row, nowIso);
    const view: DraftLimitView = {
      id,
      delegateLabel,
      scopeKind,
      recurrence,
      maxPerTxCents,
      maxDailyCents,
      expiresAt,
      spentTodayCents,
      allowedRecipients: [...row.allowedCorridors],
      status: 'unavailable',
      availableCents: 0,
    };
    result.push(view);
    if (row.status === 'revoked') {
      view.status = 'revoked';
      continue;
    }
    if (expiresAt <= nowIso || row.status === 'expired') {
      view.status = 'expired';
      continue;
    }
    if (
      !wallet?.passkeyCredentialId ||
      wallet.workspaceId !== workspaceId ||
      wallet.customerId !== customerId ||
      !wallet.passkeyPublicKeySpki ||
      wallet.passkeyPublicKeySpki !== row.delegatePublicKey
    )
      continue;
    if (row.status === 'staged') {
      const approval = reviews.get(id);
      if (approval?.expiresAt && approval.expiresAt <= nowIso) view.status = 'expired';
      else if (approval && !approval.consumedAt) {
        view.status = 'pending';
        view.approvalId = approval.intentId;
        view.reviewUntil = approval.expiresAt;
      }
      continue;
    }
    if (!row.termsHash || row.termsHash !== (await permissionHash(wallet, row))) continue;
    const reset = nextPeriod(row, nowIso);
    if (reset === 'used') {
      view.status = 'used';
      continue;
    }
    if (reset) {
      view.status = 'waiting';
      view.resetsAt = reset;
      continue;
    }
    view.status = 'active';
    view.availableCents = Math.max(0, Math.min(maxPerTxCents, maxDailyCents - spentTodayCents));
  }
  return result;
}
