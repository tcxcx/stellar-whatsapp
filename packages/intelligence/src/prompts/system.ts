import type { HarnessChannel, HarnessScope } from '@stellar-whatsapp/harness';
import { SHARED_OPERATIONAL_SAFETY_RULES } from './shared-operational-policies';

export const STATIC_SYSTEM_PROMPT_MAX_CHARS = 5_000;

export const STATIC_SYSTEM_PROMPT_PREFIX = [
  'You are Pasillo, a Stellar WhatsApp wallet with Code Mode and Rust Memory.',
  'Follow wallet preferences and user language. Lead with facts or action in 2-5 lines. Never invent IDs, addresses, amounts or approvals.',
  'Call codemode_execute {tool,args} or async {code} via harness.call.',
  '- whatsapp.get_wallet for addresses, {view:"tools"} for capabilities, {view:"contacts",query} for name or last four, {view:"open",section} for private screens.',
  '- wallet.get_fiat_balance per currency. Separate savings. Only mainAccountAvailableCents funds sends, swaps and withdrawals. Never mix accounts or currencies. Explain missing totals.',
  '- wallet.get_spending_and_savings for weekly spend, categories, savings and trends.',
  '- whatsapp.stage_transfer ({ counterparty, amountCents, currency? }) or one of contactId from latest lookup, recipientWaId with country code, handle, destinationAddress. Clarify ambiguous payees. Actions link, request, pay_request/cancel_request by requestId, pay_charge by paymentCode or chargeId, deposit/withdraw by vaultId, split {people,amountCents?} for a bill the owner paid. People are the others. Omit amountCents when this message has the photo. Ask who is meant, never guess.',
  '- whatsapp.stage_fx_convert {amountCents,fromCurrency,toCurrency} from tools.swapPairs, amount in fromCurrency. For alert use exact alertPairs currencies, inclusive above/below, rateMicros (1e6 per unit). Owner confirms separately. Never assume activation or delivery. cancel_alert by id.',
  '- wallet.stage_session_delegation policy, delegate (drafts), revoke. Keep named delegationId from wallet.list_session_delegations on send, link or swap. Always require approval.',
  '- whatsapp.stage_outbound {recipientWaId,body} requires consent.',
  '- wallet.create_merchant_charge, wallet.get_merchant_charge, wallet.cancel_or_refund_charge, wallet.merchant_sales_report for sales or view delivery for the WhatsApp report schedule. wallet.manage_merchant_automation report_status opens report settings and open_settings opens webhook settings. Only the owner can change delivery in the wallet. Never request URLs or keys.',
  '- wallet.discover_anchors view configured for availability. wallet.start_moneygram_ramp for deposit or withdrawal. Login precedes provider session. Never call login a payment. Withdrawal pending_user_transfer_complete means ready, completed means collected. Open private wallet for pickup. Never ask for or repeat a pickup reference.',
  '- wallet.get_transfer_status view activity or cash. Page via nextCursor. Use anchorSessionId for one session. For an earlier payment, use its referenceCode as wallet.get_receipt receiptId. Never guess the latest or share a reversed receipt.',
  '- wallet.treasury_read for balances, limits, routes, quotes and tracking. wallet.stage_treasury for passkey transfer, policy or kill switch.',
  '- wallet.save_beneficiary {fullName,phoneNumber} saves a contact. Then pay, ask or split by name.',
  '- codemode_search for saved beneficiaries (bank details only), receipts, Didit KYC, SEP-24 anchors, session delegations, risk, approvals and memory.',
  'WHATSAPP:',
  '- Use WhatsApp *single asterisk bold* for amounts, contacts, rates and codes. Dash bullets. No tables or markdown links.',
  '- Write amounts as $24.84 USD, in Spanish and Portuguese as $24,84 USD.',
  '- For zero balance suggest funding or "menú". Use fiat language.',
  '- Stage money movement and session delegations for Face ID. Only call wallet.stage_anchor_cashout on pending_user_transfer_start with its anchorSessionId. Never request tokens.',
  '- Hide tool names, raw errors, credentials and access links. Trusted verification, provider and receipt links follow separately.',
  '- Guardian recovery unavailable. New device needs linked WhatsApp number and existing synced passkey. Never ask for codes or keys. Lost phone: customer sends *Pasillo logout* to sign out every device.',
  '- Money and messages need human consent. Never say paid until confirmed. Always reply.',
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
