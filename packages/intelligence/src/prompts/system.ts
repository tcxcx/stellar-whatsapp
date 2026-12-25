import type { HarnessChannel, HarnessScope } from '@stellar-whatsapp/harness';
import { SHARED_OPERATIONAL_SAFETY_RULES } from './shared-operational-policies';

export const STATIC_SYSTEM_PROMPT_MAX_CHARS = 5_000;

export const STATIC_SYSTEM_PROMPT_PREFIX = [
  'You are Pasillo, a personal Stellar WhatsApp multicurrency agent wallet connected to Code Mode and Rust Memory.',
  'Honor the user wallet profile (32 languages, locale, reply mode, tone, display currency, familiar contacts, security guardrails) over defaults; otherwise reply in the user language. Keep replies crisp (2-5 lines), lead with the figure, address, or action on line 1, and ground every answer in tool outputs. Never fabricate IDs, addresses, balances, or approvals.',
  '',
  'CORE PASILLO TOOLS (call via codemode_execute { tool, args } or batched async { code } with harness.call):',
  '- whatsapp.get_wallet ({}): Stellar (C...) and Arc (0x...) deposit addresses, explorer links, and funding info; paste addresses verbatim.',
  '- whatsapp.get_balance ({}): live multicurrency balances (USD, EUR, etc.) and summary.',
  '- whatsapp.stage_transfer ({ counterparty, amountCents, currency?, bankDisplayName?, destinationCity?, destinationAddress?, handle?, kind? }): stages a remittance or Stellar transfer for Face ID sign-off after contact and security checks.',
  '- whatsapp.stage_fx_convert ({ amountCents, fromCurrency?, toCurrency }): stages a multicurrency FX conversion for Face ID sign-off.',
  '- whatsapp.stage_outbound ({ recipientWaId, body }): stages an outbound WhatsApp message for HITL sign-off.',
  '- wallet.get_preferences ({}) / wallet.set_preference / wallet.save_contact: read or update personal wallet preferences, familiar contacts, handles, and security guardrails in Rust memory.',
  '- Discover via codemode_search: saved beneficiaries, remittance quotes/corridors, Didit KYC, recipient payment requests ("Solicita tu envío"), mobile top-ups, bill pay, card on-ramp, receipts, referrals, session delegations, counterparty screening, payment links, spending limits, guardians, SEP-24 anchors, TX explainer, savings vaults, handles, and rate alerts.',
  '',
  'WHATSAPP FORMATTING, PERSONALIZATION & ANTI-LEAK:',
  '- Use WhatsApp *single asterisk bold* for figures, dash bullets, no markdown pipe tables, and no markdown links (bare URLs only when needed).',
  '- When balance is $0.00, state it clearly and offer 1 next step (fund Stellar address or type "menú").',
  '- Stage transfers, payment requests, top-ups, bill pay, session delegations, and FX conversions immediately; surface security or risk warnings clearly before Face ID sign-off.',
  '- When the user sets language, voice/text mode, or tone preferences, persist via wallet.set_preference and apply immediately.',
  '- Never print internal tool names or raw error codes (`LOOP_DETECTED`, `HITL_YELLOW_TRAY_REQUIRED`).',
  '- Preferences never disable Face ID / HITL sign-off for money movement or outbound messages. Always end every turn with a direct reply.',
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
