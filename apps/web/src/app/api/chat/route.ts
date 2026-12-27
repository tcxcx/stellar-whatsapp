import { WALLET_SECTIONS } from '@stellar-whatsapp/harness';
import { z } from 'zod';
import { approvalSummary } from '@/lib/desk-snapshot';
import { adaptIntelligenceToUiSpec } from '@/lib/chat-ui-adapter';
import { signedDeskRequest } from '@/lib/desk-session';
import { resolveRequestLocale } from '@/lib/locale';
import { deskError, privateHeaders } from '@/lib/runtime';

const chatRequest = z.strictObject({
  message: z.string().trim().min(1).max(16_000),
  readOnly: z.boolean().optional(),
  locale: z.string().max(32).optional(),
  history: z
    .array(
      z.strictObject({
        role: z.enum(['user', 'assistant']),
        content: z.string().max(16_000),
      })
    )
    .max(8)
    .optional(),
});

const chatReply = z.object({
  ok: z.literal(true),
  text: z.string(),
  currency: z.string().min(1),
  provider: z.string().optional(),
  model: z.string().optional(),
  traceId: z.string(),
  reactionOutcome: z.string(),
  injectionFlagged: z.boolean(),
  toolCalls: z.array(
    z.object({
      toolName: z.string(),
      ok: z.boolean(),
      durationMs: z.number(),
      args: z.strictObject({}),
      output: z.unknown().optional(),
    })
  ),
  walletSections: z.array(z.enum(WALLET_SECTIONS)).optional(),
  uiSpecs: z.array(
    z.object({
      type: z.enum(['ops_summary', 'ops_table', 'approval_card', 'approval_queue', 'memory_list']),
      title: z.string(),
      props: z.record(z.string(), z.unknown()),
    })
  ),
  stagedApprovals: z.array(approvalSummary),
});

export async function POST(request: Request) {
  const parsed = chatRequest.safeParse(await request.json().catch(() => null));
  const localeBundle = resolveRequestLocale(request, parsed.data?.locale);
  if (!parsed.success) return deskError(400, localeBundle.messages.approval.errorInvalidBody);
  const response = await signedDeskRequest(request, '/v1/chat', {
    ...parsed.data,
    locale: localeBundle.locale,
    scope: 'workspace',
    channel: 'web',
  });
  if (!response.ok) return response;
  const reply = chatReply.safeParse(await response.json().catch(() => null));
  if (!reply.success) return deskError(502, 'INVALID_CHAT_REPLY');
  const result = reply.data;
  const uiSpec = adaptIntelligenceToUiSpec(result.uiSpecs, {
    injectionFlagged: result.injectionFlagged,
    stagedApprovals: result.stagedApprovals,
    toolCalls: result.toolCalls,
    localeBundle,
    defaultCurrency: result.currency,
  });
  return Response.json(
    {
      text: result.text,
      ...(result.walletSections?.length ? { walletSections: result.walletSections } : {}),
      uiSpec,
      locale: localeBundle.locale,
      language: localeBundle.language,
      traceId: result.traceId,
      toolsUsed: result.toolCalls.map((call) => call.toolName),
      bypassBlocked: result.injectionFlagged,
      reactionOutcome: result.reactionOutcome,
      stagedApprovals: result.stagedApprovals,
      provider: [result.provider, result.model].filter(Boolean).join(' · ') || undefined,
    },
    { headers: privateHeaders }
  );
}
