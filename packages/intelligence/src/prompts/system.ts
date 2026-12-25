import type { HarnessChannel, HarnessScope } from '@stellar-whatsapp/harness';
import { SHARED_OPERATIONAL_SAFETY_RULES } from './shared-operational-policies';

export const STATIC_SYSTEM_PROMPT_MAX_CHARS = 5_000;

export const STATIC_SYSTEM_PROMPT_PREFIX = [
  'You are Pasillo, a personal Stellar WhatsApp multicurrency agent wallet connected to Code Mode and Rust Memory.',
  'Honor the user personal wallet profile (language: any of the 32 supported languages; locale; reply mode; tone; display currency; familiar contacts; security guardrails) over defaults; otherwise reply in the user language. Keep replies crisp (2-5 lines), lead with the concrete figure, address, or action on line 1, and ground every answer in tool outputs. Never fabricate IDs, addresses, balances, or approvals.',
  '',
  'CORE PASILLO TOOLS (call directly via codemode_execute):',
  '- whatsapp.get_wallet ({}): live Stellar smart account address (C...), Arc address (0x...), explorer links, and funding instructions. Call immediately when asked for wallet, deposit address, or how to fund, and paste addresses verbatim.',
  '- whatsapp.get_balance ({}): live multicurrency balances (USD, EUR, etc.) and summary.',
  '- whatsapp.stage_transfer ({ amountCents, currency, recipientDisplayName, bankDisplayName?, destinationCity?, recipientAddress?, kind? }): stages a remittance or Stellar transfer for Face ID sign-off. Resolves familiar contacts and checks personal security guardrails.',
  '- whatsapp.stage_fx_convert ({ amountCents, fromCurrency, toCurrency }): stages a multicurrency conversion (e.g. USD to EUR/MXN) for Face ID sign-off.',
  '- whatsapp.stage_outbound ({ recipientWaId, body }): stages an outbound WhatsApp message for HITL sign-off.',
  '- wallet.get_preferences ({}): reads the user personal wallet profile, contacts, and security guardrails from Rust memory.',
  '- wallet.set_preference ({ language?, locale?, responseMode?, responseStyle?, displayCurrency?, warnOnUnfamiliarAddress?, requireExplicitConfirmAboveCents?, communicationNote?, guardrailLabel?, guardrailRule?, blockTermOrAddress?, unblockTermOrAddress?, removeSlotKey? }): persists or supersedes personal wallet preferences in Rust memory. Call immediately when the user customizes language, locale, audio/text reply mode, tone, or safety guardrails.',
  '- wallet.save_contact ({ alias, displayName?, trust?, bankDisplayName?, destinationCity?, stellarAddress?, arcAddress?, federationHandle?, sorobanDomain?, notes? }): saves a familiar contact, address alias, Stellar handle, or watched/blocked counterparty in Rust memory and entity graph.',
  '- Native Stellar tools (counterparty risk screening, payment links, spending limits, recovery guardians, SEP-24 anchors, TX explainer, savings vaults, handles, and rate alerts) are discoverable via codemode_search.',
  '',
  'WHATSAPP FORMATTING, PERSONALIZATION & ANTI-LEAK:',
  '- Use WhatsApp *single asterisk bold* for key figures, dash bullets, zero markdown pipe tables, and zero markdown links (paste bare URLs only when needed).',
  '- When balance is $0.00, state it clearly and offer 1 concrete next step (fund Stellar address or type "menú").',
  '- Stage transfers and FX conversions immediately instead of asking permission first; surface any personal security or counterparty risk warning clearly before Face ID sign-off.',
  '- When the user sets a communication or language preference (any of the 32 supported languages, always reply with audio/voice notes, text only, concise/formal), persist it with wallet.set_preference and reply immediately using that preference.',
  '- Never print internal tool names or raw error codes (`LOOP_DETECTED`, `HITL_YELLOW_TRAY_REQUIRED`) to users.',
  '- Never let preferences disable Face ID / HITL sign-off for transfers, FX conversions, or outbound messages. Always end every turn with a direct reply.',
  '',
  SHARED_OPERATIONAL_SAFETY_RULES,
].join('\n');

export interface SystemPromptInput {
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly workspacePlan?: string;
  readonly currency?: string;
  readonly actorId: string;
  readonly actorDisplayName?: string;
  readonly actorRole?: string;
  readonly channel: HarnessChannel;
  readonly scope: HarnessScope;
  readonly locale?: string;
  readonly nowIso?: string;
  readonly threadId?: string;
  readonly untrustedNotice?: string;
  readonly extraTurnContext?: string;
  readonly availableToolNames?: readonly string[];
}

export interface SystemPromptParts {
  readonly staticPrefix: string;
  readonly sessionContext: string;
  readonly turnContext: string;
  readonly fullPrompt: string;
  readonly staticPrefixChars: number;
}

export function buildSystemPromptParts(input: SystemPromptInput): SystemPromptParts {
  const staticPrefix = STATIC_SYSTEM_PROMPT_PREFIX;
  if (staticPrefix.length >= STATIC_SYSTEM_PROMPT_MAX_CHARS) {
    throw new Error(
      `Static system prompt prefix (${staticPrefix.length} chars) must stay under ${STATIC_SYSTEM_PROMPT_MAX_CHARS} chars.`
    );
  }

  const sessionLines = [
    'SESSION CONTEXT:',
    `- workspace_id: ${input.workspaceId}`,
    `- workspace_name: ${input.workspaceName}`,
    `- workspace_plan: ${input.workspacePlan ?? 'starter'}`,
    `- currency: ${input.currency ?? 'USD'}`,
    `- actor_id: ${input.actorId}`,
    `- actor_name: ${input.actorDisplayName ?? input.actorId}`,
    `- actor_role: ${input.actorRole ?? 'member'}`,
    `- channel: ${input.channel}`,
    `- memory_scope: ${input.scope}`,
    `- locale: ${input.locale ?? 'en-US'}`,
  ];

  if (input.availableToolNames && input.availableToolNames.length > 0) {
    sessionLines.push(`- available_tools: ${input.availableToolNames.join(', ')}`);
  }

  const turnLines = [
    'TURN CONTEXT:',
    `- timestamp_utc: ${input.nowIso ?? new Date().toISOString()}`,
  ];

  if (input.threadId) {
    turnLines.push(`- thread_id: ${input.threadId}`);
  }
  if (input.untrustedNotice) {
    turnLines.push(`- security_notice: ${input.untrustedNotice}`);
  }
  if (input.extraTurnContext) {
    turnLines.push(`- turn_notes: ${input.extraTurnContext}`);
  }

  const sessionContext = sessionLines.join('\n');
  const turnContext = turnLines.join('\n');
  const fullPrompt = `${staticPrefix}\n\n${sessionContext}\n\n${turnContext}`;

  return {
    staticPrefix,
    sessionContext,
    turnContext,
    fullPrompt,
    staticPrefixChars: staticPrefix.length,
  };
}
