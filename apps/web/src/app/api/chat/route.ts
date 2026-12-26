import {
  buildSystemPromptParts,
  isAiProviderNotConfiguredError,
  runAgentTurn,
  sha256HexSync,
} from '@stellar-whatsapp/intelligence';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { adaptIntelligenceToUiSpec } from '@/lib/chat-ui-adapter';
import { resolveRequestLocale } from '@/lib/locale';
import { getRuntimeContext } from '@/lib/runtime';

const ChatRequestSchema = z.object({
  message: z.string().trim().min(1),
  readOnly: z.boolean().optional(),
  locale: z.string().optional(),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string(),
      })
    )
    .optional(),
});

export async function POST(request: Request) {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    const fallbackLocale = resolveRequestLocale(request);
    return NextResponse.json(
      { error: fallbackLocale.messages.approval.errorInvalidBody },
      { status: 400 }
    );
  }

  const localeHint =
    typeof rawBody === 'object' &&
    rawBody !== null &&
    typeof (rawBody as Record<string, unknown>).locale === 'string'
      ? ((rawBody as Record<string, unknown>).locale as string)
      : undefined;
  const localeBundle = resolveRequestLocale(request, localeHint);

  const parsed = ChatRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: localeBundle.messages.approval.errorInvalidBody },
      { status: 400 }
    );
  }

  const { message, readOnly, history } = parsed.data;
  const { store, workspace, user } = await getRuntimeContext();

  const promptParts = buildSystemPromptParts({
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    workspacePlan: workspace.plan,
    currency: workspace.currency,
    actorId: user.id,
    actorDisplayName: user.displayName,
    actorRole: 'owner',
    channel: 'web',
    scope: 'workspace',
    locale: localeBundle.locale,
  });
  const cachePrefixHash = sha256HexSync(promptParts.staticPrefix).slice(0, 12);

  let result;
  try {
    result = await runAgentTurn({
      message,
      store,
      workspaceId: workspace.id,
      actorId: user.id,
      actorDisplayName: user.displayName,
      actorRole: 'owner',
      channel: 'web',
      scope: 'workspace',
      locale: localeBundle.locale,
      readOnly: Boolean(readOnly),
      history: history ? history.slice(-8) : undefined,
    });
  } catch (err) {
    if (isAiProviderNotConfiguredError(err)) {
      return NextResponse.json(
        {
          ok: false,
          code: err.code,
          provider: err.provider,
          missingEnvVars: err.missingEnvVars,
          error: err.message,
        },
        { status: 503 }
      );
    }
    throw err;
  }

  const uiSpec = adaptIntelligenceToUiSpec(result.uiSpecs, {
    injectionFlagged: result.injectionFlagged,
    stagedApprovals: result.stagedApprovals,
    toolCalls: result.toolCalls,
    localeBundle,
    defaultCurrency: workspace.currency,
  });

  return NextResponse.json({
    text: result.text,
    uiSpec,
    locale: localeBundle.locale,
    language: localeBundle.language,
    traceId: result.traceId,
    cachePrefixHash,
    toolsUsed: result.toolCalls.map((call) => call.toolName),
    bypassBlocked: result.injectionFlagged,
    reactionOutcome: result.reactionOutcome,
    stagedApprovals: result.stagedApprovals,
    provider: `${result.provider} · ${result.model}`,
  });
}
