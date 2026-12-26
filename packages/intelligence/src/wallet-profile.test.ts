import { beforeEach, describe, expect, test } from 'bun:test';
import type { LanguageModelV4 } from '@ai-sdk/provider';
import { createMemoryHarnessStore } from '@stellar-whatsapp/db';
import { createLocalMemoryRuntime } from '../../../apps/memory/shim.mjs';
import {
  LOCALE_CATALOG,
  normalizeSupportedLanguage,
  normalizeSupportedLocale,
  resolveVoiceLocaleSpec,
  SUPPORTED_LANGUAGE_CODES,
} from './locale-catalog';
import { buildSystemPromptParts, STATIC_SYSTEM_PROMPT_MAX_CHARS } from './prompts/system';
import {
  createRustMemoryClient,
  createRustTurnMemoryBackend,
  sanitizeMemoryIdentifier,
} from './rust-memory-client';
import { resolveScopedStellarEndpoints, screenStellarCounterparty } from './stellar-tools';
import {
  clearInMemoryTurnMemories,
  runAgentTurn,
  type WalletPortfolioSummary,
} from './turn-runner';
import {
  createInMemoryPersonalWalletStore,
  createRustPersonalWalletStore,
  evaluateTransferAgainstPersonalSecurity,
  formatPersonalProfileForPrompt,
  formatPortfolioReply,
  formatProfileSummaryReply,
  loadPersonalWalletProfile,
  parseNaturalPreferenceUpdate,
  resolveContactFromProfile,
  saveWalletContactAlias,
  updatePersonalWalletPreferences,
} from './wallet-profile';

const TEST_MEMORY_ENV = {
  MEMORY_API_KEY: 'test-wallet-memory-key',
  MEMORY_HMAC_SECRET: 'test-wallet-memory-hmac-secret-0123456789abcdef',
  MEMORY_AUTH_MAX_SKEW_SECS: '300',
};

function createLocalRustClient() {
  let clockSecs = 1_750_000_000;
  const runtime = createLocalMemoryRuntime({ nowSecs: () => clockSecs });
  const client = createRustMemoryClient({
    apiKey: TEST_MEMORY_ENV.MEMORY_API_KEY,
    hmacSecret: TEST_MEMORY_ENV.MEMORY_HMAC_SECRET,
    serviceBinding: {
      fetch: (input, init) => {
        const req = input instanceof Request ? input : new Request(input, init);
        return runtime.fetch(req, TEST_MEMORY_ENV);
      },
    },
    nowSecs: () => {
      clockSecs += 5;
      return clockSecs;
    },
  });
  return { client, runtime };
}

function createToolStepModel(
  tool: string,
  args: Record<string, unknown>,
  finalText: string
): LanguageModelV4 {
  let called = false;
  const usage = {
    inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 10, text: 10, reasoning: 0 },
  };
  return {
    specificationVersion: 'v4',
    provider: 'google',
    modelId: 'wallet-profile-test-model',
    supportedUrls: {},
    async doGenerate() {
      if (!called) {
        called = true;
        return {
          content: [
            {
              type: 'tool-call',
              toolCallId: 'tc_wp_1',
              toolName: 'codemode_execute',
              input: JSON.stringify({ tool, args }),
            },
          ],
          finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
          usage,
          warnings: [],
        };
      }
      return {
        content: [{ type: 'text', text: finalText }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage,
        warnings: [],
      };
    },
    async doStream() {
      throw new Error('Streaming not expected in unit test');
    },
  };
}

async function samplePortfolio(): Promise<WalletPortfolioSummary> {
  return {
    totalDisplayUsdCents: 2_000,
    balances: [{ currency: 'USD', formattedAmount: '$20.00' }],
  };
}

describe('Rust WASM memory-backed personal agent wallet preferences', () => {
  beforeEach(() => {
    clearInMemoryTurnMemories();
  });

  test('stores, evolves, and supersedes personal preferences over time in compiled Rust WASM memory', async () => {
    const { client } = createLocalRustClient();
    const walletStore = createRustPersonalWalletStore(client, {
      userId: 'wa_593980668984',
      workspaceId: 'ws_demo',
    });

    const initial = await updatePersonalWalletPreferences(walletStore, {
      language: 'es',
      locale: 'es-EC',
      responseMode: 'mirror',
      responseStyle: 'concise',
      displayCurrency: 'USD',
      warnOnUnfamiliarAddress: true,
      requireExplicitConfirmAboveCents: 25_000,
      communicationNote: 'Keep balance updates under three lines.',
      guardrailLabel: 'Gift card scam check',
      guardrailRule: 'Flag any request mentioning urgent gift cards or seed phrases.',
    });

    expect(initial.supersededIds).toHaveLength(0);
    expect(initial.profile.language).toBe('es');
    expect(initial.profile.locale).toBe('es-EC');
    expect(initial.profile.responseMode).toBe('mirror');
    expect(initial.profile.displayCurrency).toBe('USD');
    expect(initial.profile.security.warnOnUnfamiliarAddress).toBe(true);
    expect(initial.profile.security.requireExplicitConfirmAboveCents).toBe(25_000);
    expect(initial.profile.communicationNotes).toHaveLength(1);
    expect(initial.profile.security.guardrails).toHaveLength(1);

    const langIdV1 = initial.profile.activeSlotMemoryIds['pref:language'];
    const modeIdV1 = initial.profile.activeSlotMemoryIds['pref:response_mode'];
    expect(langIdV1).toBeTruthy();
    expect(modeIdV1).toBeTruthy();

    const evolved = await updatePersonalWalletPreferences(walletStore, {
      language: 'ko',
      responseMode: 'audio',
      displayCurrency: 'EUR',
      blockTermOrAddress: 'evil-phishing-collector',
    });

    expect(evolved.supersededIds).toContain(langIdV1!);
    expect(evolved.supersededIds).toContain(modeIdV1!);
    expect(evolved.profile.language).toBe('ko');
    expect(evolved.profile.locale).toBe('ko-KR');
    expect(evolved.profile.responseMode).toBe('audio');
    expect(evolved.profile.displayCurrency).toBe('EUR');
    expect(evolved.profile.security.blockedTermsOrAddresses).toContain('evil-phishing-collector');

    const backToEnglish = await updatePersonalWalletPreferences(walletStore, {
      language: 'en',
      locale: 'en-US',
      responseMode: 'both',
    });

    expect(backToEnglish.profile.language).toBe('en');
    expect(backToEnglish.profile.locale).toBe('en-US');
    expect(backToEnglish.profile.responseMode).toBe('both');

    const reloaded = await loadPersonalWalletProfile(walletStore);
    expect(reloaded.language).toBe('en');
    expect(reloaded.locale).toBe('en-US');
    expect(reloaded.responseMode).toBe('both');
    expect(reloaded.displayCurrency).toBe('EUR');
    expect(reloaded.security.blockedTermsOrAddresses).toEqual(['evil-phishing-collector']);
  });

  test('saves familiar contacts and watched/blocked entities into Rust memory and CSR graph', async () => {
    const { client } = createLocalRustClient();
    const walletStore = createRustPersonalWalletStore(client, {
      userId: 'wa_593980668984',
      workspaceId: 'ws_demo',
    });

    const trustedAddr = 'GDQNY3PBOJOKYZSRMK2S7LHHGWZIUISD4QORETLMXEWXBI7KFZZMKTL3';
    const first = await saveWalletContactAlias(walletStore, {
      alias: 'Mamá',
      displayName: 'María Cordero',
      trust: 'trusted',
      bankDisplayName: 'Deuna',
      destinationCity: 'Quito, Ecuador',
      stellarAddress: trustedAddr,
    });
    expect(first.supersededId).toBeNull();

    const updated = await saveWalletContactAlias(walletStore, {
      alias: 'Mamá',
      bankDisplayName: 'MoneyGram Access',
    });
    expect(updated.supersededId).toBe(first.contact.memoryId);
    expect(updated.contact.displayName).toBe('María Cordero');
    expect(updated.contact.bankDisplayName).toBe('MoneyGram Access');
    expect(updated.contact.stellarAddress).toBe(trustedAddr);

    await saveWalletContactAlias(walletStore, {
      alias: 'Suspicious Broker',
      displayName: 'Fake OTC Desk',
      trust: 'blocked',
    });

    const hood = await client.traverseGraph({
      viewer: { user_id: 'wa_593980668984', workspace_id: 'ws_demo', role: 'owner' },
      scope: { kind: 'personal', user_id: 'wa_593980668984' },
      operation: 'neighborhood',
      start_node: 'user:wa_593980668984',
      max_hops: 2,
    });
    expect(hood.neighborhood?.nodes).toContain('contact:mama');
    expect(hood.neighborhood?.nodes).toContain(`stellar:${trustedAddr}`);
    expect(hood.neighborhood?.edges.some((e) => e.relation === 'trusted_contact')).toBe(true);
    expect(hood.neighborhood?.edges.some((e) => e.relation === 'adversary_blocked')).toBe(true);

    const profile = await loadPersonalWalletProfile(walletStore);
    expect(resolveContactFromProfile(profile, 'mama')?.bankDisplayName).toBe('MoneyGram Access');

    const trustedEval = evaluateTransferAgainstPersonalSecurity(profile, {
      recipientName: 'Mamá',
      amountCents: 10_000,
    });
    expect(trustedEval.blocked).toBe(false);
    expect(trustedEval.unfamiliarRecipient).toBe(false);

    const unfamiliarEval = evaluateTransferAgainstPersonalSecurity(profile, {
      recipientName: 'Random Stranger',
      amountCents: 10_000,
    });
    expect(unfamiliarEval.blocked).toBe(false);
    expect(unfamiliarEval.unfamiliarRecipient).toBe(true);
    expect(unfamiliarEval.warnings.length).toBeGreaterThan(0);

    const blockedEval = evaluateTransferAgainstPersonalSecurity(profile, {
      recipientName: 'Fake OTC Desk',
      amountCents: 5_000,
    });
    expect(blockedEval.blocked).toBe(true);
  });

  test('end-to-end turn runner persists Korean + audio preferences in Rust WASM memory, resolves contacts, blocks adversaries, and keeps byte-0 prompt prefix static', async () => {
    const store = createMemoryHarnessStore();
    const { workspace } = await store.seedDemoWorkspace();
    const { client } = createLocalRustClient();
    const userId = 'wa_593980668984';

    const personalWalletStore = createRustPersonalWalletStore(client, {
      userId,
      workspaceId: workspace.id,
    });
    const rustTurnMemory = createRustTurnMemoryBackend(client, {
      workspaceId: workspace.id,
      actorId: userId,
      scope: 'personal',
    });

    await saveWalletContactAlias(personalWalletStore, {
      alias: 'Mamá',
      displayName: 'María Cordero',
      trust: 'trusted',
      bankDisplayName: 'MoneyGram Access',
      destinationCity: 'Quito, Ecuador',
    });

    const setLangAndAudio = await runAgentTurn({
      message: 'Talk to me in Korean and always reply with voice notes',
      store,
      workspaceId: workspace.id,
      actorId: userId,
      customerId: userId,
      channel: 'whatsapp',
      scope: 'personal',
      modelConfig: {
        customModel: createToolStepModel(
          'wallet.set_preference',
          { language: 'ko', locale: 'ko-KR', responseMode: 'audio' },
          '개인 지갑 설정이 업데이트되었습니다.'
        ),
      },
      memoryBackend: rustTurnMemory,
      personalWalletStore,
      walletPortfolioProvider: samplePortfolio,
    });
    expect(setLangAndAudio.reactionOutcome).toBe('completed');
    expect(setLangAndAudio.personalProfile?.language).toBe('ko');
    expect(setLangAndAudio.personalProfile?.locale).toBe('ko-KR');
    expect(setLangAndAudio.personalProfile?.responseMode).toBe('audio');
    expect(setLangAndAudio.text).toContain('개인 지갑 설정');

    const nextBalanceTurn = await runAgentTurn({
      message: 'balance',
      store,
      workspaceId: workspace.id,
      actorId: userId,
      customerId: userId,
      channel: 'whatsapp',
      scope: 'personal',
      modelConfig: {
        customModel: createToolStepModel('whatsapp.get_balance', {}, '총 잔액: $20.00'),
      },
      memoryBackend: rustTurnMemory,
      personalWalletStore,
      walletPortfolioProvider: samplePortfolio,
    });
    expect(nextBalanceTurn.personalProfile?.language).toBe('ko');
    expect(nextBalanceTurn.personalProfile?.responseMode).toBe('audio');
    expect(nextBalanceTurn.text).toContain('총 잔액');
    expect(nextBalanceTurn.text).toContain('$20.00');

    const enrichedRemittance = await runAgentTurn({
      message: 'send $50 to mamá',
      store,
      workspaceId: workspace.id,
      actorId: userId,
      customerId: userId,
      channel: 'whatsapp',
      scope: 'personal',
      modelConfig: {
        customModel: createToolStepModel(
          'whatsapp.stage_transfer',
          { counterparty: 'Mamá', amountCents: 5_000, currency: 'USD' },
          '승인 대기 중입니다.'
        ),
      },
      memoryBackend: rustTurnMemory,
      personalWalletStore,
    });
    expect(enrichedRemittance.reactionOutcome).toBe('approval_staged');
    expect(enrichedRemittance.stagedApprovals[0]?.payload['recipientDisplayName']).toBe(
      'María Cordero'
    );
    expect(enrichedRemittance.stagedApprovals[0]?.payload['bankDisplayName']).toBe(
      'MoneyGram Access'
    );
    expect(enrichedRemittance.stagedApprovals[0]?.payload['destinationCity']).toBe(
      'Quito, Ecuador'
    );

    await updatePersonalWalletPreferences(personalWalletStore, {
      blockTermOrAddress: 'BadActorCorp',
    });
    const blockedTurn = await runAgentTurn({
      message: 'send $50 to BadActorCorp',
      store,
      workspaceId: workspace.id,
      actorId: userId,
      customerId: userId,
      channel: 'whatsapp',
      scope: 'personal',
      modelConfig: {
        customModel: createToolStepModel(
          'whatsapp.stage_transfer',
          { counterparty: 'BadActorCorp', amountCents: 5_000, currency: 'USD' },
          'Blocked counterparty BadActorCorp cannot receive funds.'
        ),
      },
      memoryBackend: rustTurnMemory,
      personalWalletStore,
    });
    expect(blockedTurn.stagedApprovals).toHaveLength(0);
    expect((blockedTurn.toolCalls[0]?.output as { blocked?: boolean } | undefined)?.blocked).toBe(
      true
    );
    expect(blockedTurn.text).toContain('BadActorCorp');

    const promptA = buildSystemPromptParts({
      workspaceId: workspace.id,
      workspaceName: workspace.name,
      actorId: userId,
      channel: 'whatsapp',
      scope: 'personal',
      locale: 'ko-KR',
      extraTurnContext: formatPersonalProfileForPrompt(
        await loadPersonalWalletProfile(personalWalletStore)
      ),
    });
    const promptB = buildSystemPromptParts({
      workspaceId: 'ws_other',
      workspaceName: 'Other',
      actorId: 'usr_other',
      channel: 'web',
      scope: 'workspace',
      locale: 'en-US',
    });
    expect(promptA.staticPrefix).toBe(promptB.staticPrefix);
    expect(promptA.staticPrefixChars).toBeLessThan(STATIC_SYSTEM_PROMPT_MAX_CHARS);
    expect(sanitizeMemoryIdentifier('user|with spaces')).toBe('user_with_spaces');
  });

  test('covers full 32-language locale catalogue and picks native regional ElevenLabs voices for pt-BR, es-EC, es-AR, en-GB, ko-KR, ja-JP, and fr-FR', () => {
    expect(SUPPORTED_LANGUAGE_CODES).toHaveLength(32);
    for (const code of SUPPORTED_LANGUAGE_CODES) {
      const entry = LOCALE_CATALOG[code];
      expect(entry.language).toBe(code);
      expect(entry.elevenLabsVoiceId.length).toBeGreaterThan(10);
      expect(normalizeSupportedLanguage(entry.nativeName)).toBe(code);
      expect(normalizeSupportedLanguage(entry.englishName)).toBe(code);
    }

    const ptVoice = resolveVoiceLocaleSpec({ language: 'pt', locale: 'pt-BR' });
    expect(ptVoice.language).toBe('pt');
    expect(ptVoice.locale).toBe('pt-BR');
    expect(ptVoice.elevenLabsVoiceId).toBe('8EY2gK6oUxZCDZAlvUpZ');

    const ecVoice = resolveVoiceLocaleSpec({ language: 'es', locale: 'es-EC' });
    expect(ecVoice.elevenLabsVoiceId).toBe('qoHnXuIkkICzacInt72I');

    const arVoice = resolveVoiceLocaleSpec({ language: 'es', locale: 'es-AR' });
    expect(arVoice.elevenLabsVoiceId).toBe('arMlPrYpUo1XH5F2zM6R');

    const gbVoice = resolveVoiceLocaleSpec({ language: 'en', locale: 'en-GB' });
    expect(gbVoice.elevenLabsVoiceId).toBe('Xb7hH8MSUJpSbSDYk0k2');

    const koVoice = resolveVoiceLocaleSpec({ language: 'ko', locale: 'ko-KR' });
    expect(koVoice.elevenLabsVoiceId).toBe('2Jg786yPJ6zSdiI0EAAH');

    const jaVoice = resolveVoiceLocaleSpec({ language: 'ja' });
    expect(jaVoice.locale).toBe('ja-JP');
    expect(jaVoice.elevenLabsVoiceId).toBe('ngvNHfiCrXLPAHcTrZK1');

    const frVoice = resolveVoiceLocaleSpec({ locale: 'fr_fr' });
    expect(frVoice.language).toBe('fr');
    expect(frVoice.locale).toBe('fr-FR');
    expect(normalizeSupportedLocale('pt_br')).toBe('pt-BR');
  });

  test('supports multi-locale preference switching, localized security warnings, and Stellar handle contacts for Arabic, Portuguese, Korean, and Japanese', async () => {
    const store = createMemoryHarnessStore();
    const { workspace } = await store.seedDemoWorkspace();

    for (const code of SUPPORTED_LANGUAGE_CODES) {
      const entry = LOCALE_CATALOG[code];
      expect(parseNaturalPreferenceUpdate(`Switch to ${entry.englishName}`)?.['language']).toBe(
        code
      );
      expect(parseNaturalPreferenceUpdate(`Reply in ${entry.nativeName}`)?.['language']).toBe(code);
    }

    const walletStore = createInMemoryPersonalWalletStore('wa_multi_locale');
    await saveWalletContactAlias(walletStore, {
      alias: 'Sofia',
      displayName: 'Sofia Silva',
      trust: 'trusted',
      stellarAddress: 'GDQNY3PBOJOKYZSRMK2S7LHHGWZIUISD4QORETLMXEWXBI7KFZZMKTL3',
      federationHandle: 'sofia*pasillo.app',
      sorobanDomain: 'sofia.xlm',
    });

    const loaded = await loadPersonalWalletProfile(walletStore);
    expect(resolveContactFromProfile(loaded, 'sofia*pasillo.app')?.displayName).toBe('Sofia Silva');
    expect(resolveContactFromProfile(loaded, 'sofia.xlm')?.federationHandle).toBe(
      'sofia*pasillo.app'
    );

    const arEval = evaluateTransferAgainstPersonalSecurity(
      loaded,
      { recipientName: 'Stranger', amountCents: 10_000 },
      'ar'
    );
    expect(arEval.unfamiliarRecipient).toBe(true);
    expect(arEval.warnings[0]).toMatch(/[\u0600-\u06ff]/);

    const jaEval = evaluateTransferAgainstPersonalSecurity(
      loaded,
      { recipientName: 'Stranger', amountCents: 10_000 },
      'ja'
    );
    expect(jaEval.warnings[0]).toMatch(/[\u3040-\u30ff\u4e00-\u9fff]/);

    const switchToArabic = await runAgentTurn({
      message: 'تكلم معي بالعربية',
      store,
      workspaceId: workspace.id,
      actorId: 'wa_multi_locale',
      customerId: 'wa_multi_locale',
      channel: 'whatsapp',
      scope: 'personal',
      modelConfig: {
        customModel: createToolStepModel(
          'wallet.set_preference',
          { language: 'ar', locale: 'ar-SA' },
          'تم تحديث اللغة إلى العربية.'
        ),
      },
      personalWalletStore: walletStore,
      walletPortfolioProvider: samplePortfolio,
    });
    expect(switchToArabic.personalProfile?.language).toBe('ar');
    expect(switchToArabic.personalProfile?.locale).toBe('ar-SA');
    expect(switchToArabic.text).toContain('العربية');

    const arabicBalance = await runAgentTurn({
      message: 'رصيدي',
      store,
      workspaceId: workspace.id,
      actorId: 'wa_multi_locale',
      customerId: 'wa_multi_locale',
      channel: 'whatsapp',
      scope: 'personal',
      modelConfig: {
        customModel: createToolStepModel('whatsapp.get_balance', {}, 'رصيدك الإجمالي: $20.00'),
      },
      personalWalletStore: walletStore,
      walletPortfolioProvider: samplePortfolio,
    });
    expect(arabicBalance.text).toMatch(/[\u0600-\u06ff]/);
    expect(arabicBalance.text).toContain('$20.00');

    const switchToPortuguese = await runAgentTurn({
      message: 'Fale comigo em português',
      store,
      workspaceId: workspace.id,
      actorId: 'wa_multi_locale',
      customerId: 'wa_multi_locale',
      channel: 'whatsapp',
      scope: 'personal',
      modelConfig: {
        customModel: createToolStepModel(
          'wallet.set_preference',
          { language: 'pt', locale: 'pt-BR' },
          'Idioma atualizado para Português.'
        ),
      },
      personalWalletStore: walletStore,
      walletPortfolioProvider: samplePortfolio,
    });
    expect(switchToPortuguese.personalProfile?.language).toBe('pt');
    expect(switchToPortuguese.personalProfile?.locale).toBe('pt-BR');
    expect(switchToPortuguese.text).toContain('Português');

    const switchToJapanese = await runAgentTurn({
      message: '日本語で話して',
      store,
      workspaceId: workspace.id,
      actorId: 'wa_multi_locale',
      customerId: 'wa_multi_locale',
      channel: 'whatsapp',
      scope: 'personal',
      modelConfig: {
        customModel: createToolStepModel(
          'wallet.set_preference',
          { language: 'ja', locale: 'ja-JP' },
          '言語を日本語に更新しました。'
        ),
      },
      personalWalletStore: walletStore,
      walletPortfolioProvider: samplePortfolio,
    });
    expect(switchToJapanese.personalProfile?.language).toBe('ja');
    expect(switchToJapanese.personalProfile?.locale).toBe('ja-JP');
    expect(switchToJapanese.text).toContain('日本語');

    const jaPortfolio = formatPortfolioReply(
      {
        totalDisplayUsdCents: 31_500,
        balances: [
          { currency: 'USD', formattedAmount: '$250.00' },
          { currency: 'EUR', formattedAmount: '€60.00' },
        ],
      },
      false,
      'ja'
    );
    expect(jaPortfolio).toContain('マイウォレット');
    expect(jaPortfolio).toContain('$315.00');

    const koProfile = formatProfileSummaryReply(
      { ...(await loadPersonalWalletProfile(walletStore)), language: 'ko', locale: 'ko-KR' },
      'ko'
    );
    expect(koProfile).toContain('개인 지갑 설정');
  });

  test('screenStellarCounterparty promotes G/C/0x addresses from counterparty and resolveScopedStellarEndpoints isolates mainnet from testnet overrides', async () => {
    const pinnedTestnetVault = 'CBMVK2JK6NTOT2O4HNQAIQFJY232BHKGLIMXDVQVHIIZKDACXDFZDWHN';
    const screened = await screenStellarCounterparty({
      profile: null,
      counterparty: pinnedTestnetVault,
      amountCents: 2_500,
      locale: 'en',
      network: 'stellar-testnet',
      runRavenWhenNoAddress: true,
    });
    expect(screened.resolvedAddress).toBe(pinnedTestnetVault);
    expect(screened.riskAssessment?.addressKind).toBe('stellar_contract');
    expect(screened.riskAssessment?.contractVerified).toBe(true);
    expect(screened.riskAssessment?.warnings).not.toContain('unrecognized_address_format');

    expect(
      resolveScopedStellarEndpoints({
        network: 'stellar-mainnet',
        defaultNetwork: 'stellar-testnet',
        sorobanRpcUrl: 'https://soroban-testnet.stellar.org',
        horizonUrl: 'https://horizon-testnet.stellar.org',
      })
    ).toEqual({
      sorobanRpcUrl: 'https://mainnet.sorobanrpc.com',
      horizonUrl: 'https://horizon.stellar.org',
    });

    expect(
      resolveScopedStellarEndpoints({
        network: 'stellar-testnet',
        defaultNetwork: 'stellar-testnet',
        sorobanRpcUrl: 'https://soroban-testnet.stellar.org',
        horizonUrl: 'https://horizon-testnet.stellar.org',
      })
    ).toEqual({
      sorobanRpcUrl: 'https://soroban-testnet.stellar.org',
      horizonUrl: 'https://horizon-testnet.stellar.org',
    });
  });
});
