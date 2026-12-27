import { describe, expect, test } from 'bun:test';
import { UNTRUSTED_BYPASS_SAFETY_NOTICE } from '@stellar-whatsapp/harness';
import { buildSystemPromptParts, STATIC_SYSTEM_PROMPT_MAX_CHARS } from './system';

describe('prompt-caching 3-part prefix contract', () => {
  test('staticPrefix stays byte-identical across users, workspaces, channels, locales, and untrusted turns', () => {
    const a = buildSystemPromptParts({
      workspaceId: 'ws_alpha',
      workspaceName: 'Alpha Corp',
      workspacePlan: 'pro',
      currency: 'USD',
      actorId: 'usr_1',
      actorDisplayName: 'Alice',
      actorRole: 'owner',
      channel: 'web',
      scope: 'workspace',
      locale: 'en-US',
      nowIso: '2026-01-01T00:00:00.000Z',
    });

    const b = buildSystemPromptParts({
      workspaceId: 'ws_beta',
      workspaceName: 'Beta Ltda',
      workspacePlan: 'enterprise',
      currency: 'EUR',
      actorId: 'usr_2',
      actorDisplayName: 'Bruno',
      actorRole: 'member',
      channel: 'whatsapp',
      scope: 'personal',
      locale: 'pt-BR',
      nowIso: '2026-12-19T15:30:00.000Z',
      threadId: 'thr_99',
      untrustedNotice: UNTRUSTED_BYPASS_SAFETY_NOTICE,
      availableToolNames: ['codemode_search', 'codemode_execute', 'knowledge_recall'],
    });

    expect(a.staticPrefix).toBe(b.staticPrefix);
    expect(a.staticPrefixChars).toBeGreaterThan(100);
    expect(a.staticPrefixChars).toBeLessThan(STATIC_SYSTEM_PROMPT_MAX_CHARS);
    expect(a.staticPrefix).toContain('Stellar WhatsApp');
    expect(a.staticPrefix).toContain('wallet.get_fiat_balance');
    expect(a.staticPrefix).not.toContain('whatsapp.get_balance');
    expect(a.staticPrefix).toContain('whatsapp.stage_transfer ({ counterparty, amountCents');
    expect(a.staticPrefix).not.toContain('recipientDisplayName');
    expect(a.staticPrefix).toContain('whatsapp.stage_outbound');
    expect(a.staticPrefix).toContain('saved beneficiaries');
    expect(a.staticPrefix).toContain('Didit KYC');
    expect(a.staticPrefix).toContain('SEP-24 anchors');
    expect(a.staticPrefix).toContain('receipts');
    expect(a.staticPrefix).toContain('session delegations');
    expect(a.staticPrefix).toContain('wallet.create_merchant_charge');
    expect(a.staticPrefix).toContain('wallet.get_merchant_charge');
    expect(a.staticPrefix).toContain('wallet.cancel_or_refund_charge');
    expect(a.staticPrefix).toContain('wallet.merchant_sales_report');
    expect(a.staticPrefix).toContain('wallet.manage_merchant_automation');
    expect(a.staticPrefix).toContain('wallet.start_moneygram_ramp');
    expect(a.staticPrefix).toContain('*single asterisk bold*');
    expect(a.staticPrefix).not.toContain('wallet.set_preference');
    expect(a.staticPrefix).not.toContain('mobile top-ups');
    expect(a.staticPrefix).not.toContain('bill pay');
    expect(a.staticPrefix).not.toContain('card on-ramp');
    expect(a.staticPrefix).not.toContain('top-ups');
    expect(a.staticPrefix).not.toContain('ws_alpha');
    expect(b.staticPrefix).not.toContain('ws_beta');
    expect(b.staticPrefix).not.toContain('SECURITY NOTICE');
    expect(b.turnContext).toContain(UNTRUSTED_BYPASS_SAFETY_NOTICE);
    expect(b.sessionContext).toContain('ws_beta');
    expect(b.fullPrompt.startsWith(b.staticPrefix)).toBe(true);
  });
});
