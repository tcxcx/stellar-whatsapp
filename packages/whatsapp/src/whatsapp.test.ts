import { describe, expect, test } from 'bun:test';
import { createMemoryHarnessStore } from '@stellar-whatsapp/db';
import {
  sendWhatsAppCloudReply,
  signWhatsAppPayload,
  truncateWhatsAppLabel,
  whatsappAdapter,
} from './adapters/whatsapp';
import { createWhatsAppBot, handleWhatsAppWebhookRequest } from './bot';
import { formatFiatMinorUnits, parseFiatAmountInput } from './money';
import { ChannelOnboardingCore, type OtpDeliveryPayload } from './onboarding';
import { classifyInboundReaction, OUTCOME_EMOJI_MAP } from './reactions';
import {
  assertFiatCustomerCopy,
  buildRemittanceQuoteCard,
  buildSettlementReceiptCard,
} from './remittance-card';
import { createMemoryWebhookReplayStore } from './replay';
import type { OutboundChannelReply } from './types';

describe('inbound and outcome reaction classification', () => {
  test('classifies audio, image/pdf, transfer, compliance, analytics, and default safely', () => {
    expect(classifyInboundReaction({ text: 'hello', attachments: [{ kind: 'audio' }] })).toEqual({
      receiveEmoji: '🎙️',
      intent: 'audio',
    });
    expect(classifyInboundReaction({ text: '', attachments: [{ kind: 'image' }] })).toEqual({
      receiveEmoji: '🧾',
      intent: 'receipt',
    });
    expect(classifyInboundReaction({ text: '', attachments: [{ kind: 'pdf' }] })).toEqual({
      receiveEmoji: '🧾',
      intent: 'receipt',
    });
    expect(classifyInboundReaction({ text: 'Transfer $500 USDC to Meridian Labs' })).toEqual({
      receiveEmoji: '💸',
      intent: 'transfer',
    });
    expect(classifyInboundReaction({ text: 'Run compliance KYC check' })).toEqual({
      receiveEmoji: '🪪',
      intent: 'compliance',
    });
    expect(classifyInboundReaction({ text: 'Show Q1 cash flow analytics' })).toEqual({
      receiveEmoji: '📊',
      intent: 'analytics',
    });
    expect(classifyInboundReaction({ text: 'Just checking in on things' })).toEqual({
      receiveEmoji: '👀',
      intent: 'default',
    });
  });

  test('never false-matches bare private or privada as a transfer', () => {
    expect(classifyInboundReaction({ text: 'This is a private note for later' })).toEqual({
      receiveEmoji: '👀',
      intent: 'default',
    });
    expect(classifyInboundReaction({ text: 'Guarda esta nota privada por favor' })).toEqual({
      receiveEmoji: '👀',
      intent: 'default',
    });
    expect(classifyInboundReaction({ text: 'Create a private payment for design' })).toEqual({
      receiveEmoji: '💸',
      intent: 'transfer',
    });
    expect(OUTCOME_EMOJI_MAP).toEqual({
      done: '✅',
      pending_approval: '⏳',
      celebrate: '🎉',
      clarify: '🤔',
      error: '⚠️',
    });
  });
});

describe('WhatsApp adapter cryptographic signature verification and UI rendering', () => {
  test('verifies X-Hub-Signature-256, GET hub.challenge, and enforces interactive button limits', async () => {
    const secret = 'wa-app-secret-test';
    const payload = JSON.stringify({
      entry: [
        {
          changes: [
            {
              value: {
                contacts: [{ wa_id: '15551234567', profile: { name: 'Sam' } }],
                messages: [
                  {
                    id: 'wamid.1',
                    from: '15551234567',
                    timestamp: '1700000000',
                    type: 'text',
                    text: { body: 'hello' },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const sig = await signWhatsAppPayload(payload, secret);

    const validReq = new Request('https://api.example/v1/channels/whatsapp/webhook', {
      method: 'POST',
      headers: { 'x-hub-signature-256': sig },
      body: payload,
    });
    expect(
      (await whatsappAdapter.verifyRequest(validReq, payload, { whatsappAppSecret: secret })).ok
    ).toBe(true);

    const tamperedReq = new Request('https://api.example/v1/channels/whatsapp/webhook', {
      method: 'POST',
      headers: { 'x-hub-signature-256': sig },
      body: `${payload} `,
    });
    const tampered = await whatsappAdapter.verifyRequest(tamperedReq, `${payload} `, {
      whatsappAppSecret: secret,
    });
    expect(tampered.ok).toBe(false);

    const challengeReq = new Request(
      'https://api.example/v1/channels/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=chal_999',
      { method: 'GET' }
    );
    expect(
      (
        await whatsappAdapter.verifyRequest(challengeReq, '', {
          whatsappVerifyToken: 'verify-me',
        })
      ).ok
    ).toBe(true);
    const parsedChallenge = await whatsappAdapter.parseWebhook(challengeReq, '', {
      whatsappVerifyToken: 'verify-me',
    });
    expect(parsedChallenge.kind).toBe('challenge');
    if (parsedChallenge.kind === 'challenge') {
      expect(await parsedChallenge.response.text()).toBe('chal_999');
    }

    const renderedButtons = whatsappAdapter.renderReply({
      channel: 'whatsapp',
      threadId: '15551234567',
      text: 'Choose an option',
      card: {
        title: 'Workspaces',
        body: 'Select a workspace',
        actions: [
          { kind: 'reply', id: 'b1', label: 'A Very Long Workspace Label Over Twenty' },
          { kind: 'reply', id: 'b2', label: 'Workspace Two' },
          { kind: 'reply', id: 'b3', label: 'Workspace Three' },
          { kind: 'reply', id: 'b4', label: 'Overflow Fourth' },
        ],
      },
    });
    expect(renderedButtons.type).toBe('interactive');
    expect(renderedButtons.interactive?.type).toBe('button');
    if (renderedButtons.interactive?.type === 'button') {
      expect(renderedButtons.interactive.action.buttons).toHaveLength(3);
      for (const btn of renderedButtons.interactive.action.buttons) {
        expect(btn.reply.title.length).toBeLessThanOrEqual(20);
      }
    }
    expect(truncateWhatsAppLabel('123456789012345678901').length).toBe(20);
  });

  test('sendWhatsAppCloudReply fails closed without credentials and posts to Meta Graph API when configured', async () => {
    const payload = whatsappAdapter.renderReply({
      channel: 'whatsapp',
      threadId: '15551234567',
      text: 'Hello from Stellar WhatsApp',
    });

    const missingCreds = await sendWhatsAppCloudReply(payload, {});
    expect(missingCreds.ok).toBe(false);
    expect(missingCreds.status).toBe(503);

    let capturedUrl = '';
    let capturedAuth = '';
    const okRes = await sendWhatsAppCloudReply(payload, {
      accessToken: 'wa_token_test',
      phoneNumberId: '100200300',
      fetchImpl: (async (url: RequestInfo | URL, init?: RequestInit) => {
        capturedUrl = String(url);
        capturedAuth = new Headers(init?.headers).get('authorization') ?? '';
        return Response.json({ messages: [{ id: 'wamid.out.1' }] }, { status: 200 });
      }) as unknown as typeof fetch,
    });
    expect(okRes.ok).toBe(true);
    expect(capturedUrl).toBe('https://graph.facebook.com/v22.0/100200300/messages');
    expect(capturedAuth).toBe('Bearer wa_token_test');
  });
});

describe('WhatsApp onboarding, OTP replay protection, workspace switching, and approval handoff', () => {
  test('links unlinked WhatsApp user via hashed 6-digit OTP, prevents replay, and switches workspaces', async () => {
    const store = createMemoryHarnessStore();
    const { user, workspace } = await store.seedDemoWorkspace();
    const secondWorkspace = await store.createWorkspace({
      name: 'Stellar Treasury Desk',
      ownerUserId: user.id,
    });

    const delivered: OtpDeliveryPayload[] = [];
    const onboarding = new ChannelOnboardingCore({
      store,
      appBaseUrl: 'https://desk.example.com',
      deliverOtp: (payload) => {
        delivered.push(payload);
      },
    });

    const baseMsg = {
      channel: 'whatsapp' as const,
      externalUserId: '15559876543',
      externalMessageId: 'wamid.evt_1',
      threadId: '15559876543',
      displayName: 'Alex',
      attachments: [],
      timestamp: new Date().toISOString(),
    };

    const promptStep = await onboarding.handleInbound({ ...baseMsg, text: 'hello' });
    expect(promptStep.kind).toBe('handled');
    if (promptStep.kind === 'handled') {
      expect(promptStep.reply.text).toContain('work email');
    }

    const emailStep = await onboarding.handleInbound({ ...baseMsg, text: user.email });
    expect(emailStep.kind).toBe('handled');
    expect(delivered).toHaveLength(1);
    const otpCode = delivered[0]!.code;
    expect(otpCode).toMatch(/^\d{6}$/);

    const wrongCode = otpCode === '000000' ? '111111' : '000000';
    const badVerify = await onboarding.handleInbound({ ...baseMsg, text: wrongCode });
    expect(badVerify.kind).toBe('handled');
    if (badVerify.kind === 'handled') {
      expect(badVerify.reply.text).toContain('Invalid verification code');
    }

    const goodVerify = await onboarding.handleInbound({ ...baseMsg, text: otpCode });
    expect(goodVerify.kind).toBe('handled');
    if (goodVerify.kind === 'handled') {
      expect(goodVerify.reply.outcomeReaction).toBe('celebrate');
      expect(goodVerify.reply.text).toContain(workspace.name);
    }

    const replay = await onboarding.verifyEmailOtp({
      channel: 'whatsapp',
      externalUserId: '15559876543',
      code: otpCode,
    });
    expect(replay.ok).toBe(false);

    const listStep = await onboarding.handleInbound({ ...baseMsg, text: 'my workspaces' });
    expect(listStep.kind).toBe('handled');
    if (listStep.kind === 'handled') {
      expect(listStep.reply.text).toContain(workspace.name);
      expect(listStep.reply.text).toContain(secondWorkspace.name);
    }

    const switchStep = await onboarding.handleInbound({
      ...baseMsg,
      text: 'switch workspace Stellar Treasury Desk',
    });
    expect(switchStep.kind).toBe('handled');
    if (switchStep.kind === 'handled') {
      expect(switchStep.reply.text).toContain('Stellar Treasury Desk');
    }

    const authedStep = await onboarding.handleInbound({ ...baseMsg, text: 'list open items' });
    expect(authedStep.kind).toBe('authenticated');
    if (authedStep.kind === 'authenticated') {
      expect(authedStep.identity.workspaceId).toBe(secondWorkspace.id);
    }
  });

  test('end-to-end WhatsApp webhook mints one-time /approve/:intentId CTA card for staged Stellar transfers', async () => {
    const store = createMemoryHarnessStore();
    const { user, workspace } = await store.seedDemoWorkspace();
    await store.linkChannelIdentity({
      workspaceId: workspace.id,
      userId: user.id,
      channel: 'whatsapp',
      externalUserId: '15551230000',
      setActive: true,
    });

    const appSecret = 'wa-e2e-secret';
    const body = JSON.stringify({
      entry: [
        {
          changes: [
            {
              value: {
                contacts: [{ wa_id: '15551230000', profile: { name: 'Alex' } }],
                messages: [
                  {
                    id: 'wamid.pay.1',
                    from: '15551230000',
                    timestamp: '1750000000',
                    type: 'text',
                    text: { body: 'Transfer $300 USDC to Meridian Labs' },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const sig = await signWhatsAppPayload(body, appSecret);
    const req = new Request('https://api.example/v1/channels/whatsapp/webhook', {
      method: 'POST',
      headers: { 'x-hub-signature-256': sig },
      body,
    });

    const bot = createWhatsAppBot({
      store,
      appBaseUrl: 'https://desk.example.com',
      adapterConfig: { whatsappAppSecret: appSecret },
      runTurn: async (input) => {
        const approval = await input.store.stageApproval({
          workspaceId: input.workspaceId,
          createdByUserId: input.actorId,
          actionType: 'whatsapp.execute_transfer',
          summary: 'Send $300.00 USD (USDC) to Meridian Labs',
          amountCents: 30_000,
          currency: 'USD',
          payload: { counterparty: 'Meridian Labs', asset: 'USDC', network: 'stellar-testnet' },
          sourceChannel: input.channel,
        });
        return {
          text: 'Staged Stellar transfer for your review.',
          stagedApprovals: [approval],
          reactionOutcome: 'approval_staged',
          traceId: 'trace_test_123',
        };
      },
    });

    const res = await bot.handleWebhookRequest('whatsapp', req);
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      reply: OutboundChannelReply;
      rendered: {
        type: string;
        interactive?: {
          type: string;
          action?: { parameters?: { url?: string; display_text?: string } };
        };
      };
    };
    expect(json.ok).toBe(true);
    expect(json.reply.receiveReactionEmoji).toBe('💸');
    expect(json.reply.outcomeReactionEmoji).toBe('⏳');
    expect(json.reply.approvalUrls?.[0]).toStartWith('https://desk.example.com/approve/int_');
    expect(json.rendered.type).toBe('interactive');
    expect(json.rendered.interactive?.type).toBe('cta_url');
    expect(json.rendered.interactive?.action?.parameters?.url).toBe(json.reply.approvalUrls?.[0]);

    const helperRes = await handleWhatsAppWebhookRequest(
      new Request('https://api.example/v1/channels/whatsapp/webhook', {
        method: 'POST',
        headers: { 'x-hub-signature-256': sig },
        body,
      }),
      {
        store,
        appBaseUrl: 'https://desk.example.com',
        adapterConfig: { whatsappAppSecret: appSecret },
        runTurn: async () => ({ text: 'ok' }),
      }
    );
    expect(helperRes.status).toBe(200);
  });

  test('blocks duplicate wamid replays and rejects stale webhook timestamps', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const appSecret = 'wa-replay-secret';
    const nowSec = 1_750_000_100;

    const freshBody = JSON.stringify({
      entry: [
        {
          changes: [
            {
              value: {
                contacts: [{ wa_id: '15550199000', profile: { name: 'Ana' } }],
                messages: [
                  {
                    id: 'wamid.replay_check_1',
                    from: '15550199000',
                    timestamp: String(nowSec - 10),
                    type: 'text',
                    text: { body: 'Quiero enviar $200 a mi mama en Quito' },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const freshSig = await signWhatsAppPayload(freshBody, appSecret);

    let turnCalls = 0;
    const replayStore = createMemoryWebhookReplayStore();
    const bot = createWhatsAppBot({
      store,
      replayStore,
      now: () => new Date(nowSec * 1000),
      adapterConfig: {
        whatsappAppSecret: appSecret,
        nowSeconds: nowSec,
        replayToleranceSeconds: 300,
      },
      runTurn: async () => {
        turnCalls += 1;
        return { text: 'Listo para revisar tu envío.' };
      },
    });

    const first = await bot.handleWebhookRequest(
      'whatsapp',
      new Request('https://api.example/v1/channels/whatsapp/webhook', {
        method: 'POST',
        headers: { 'x-hub-signature-256': freshSig },
        body: freshBody,
      })
    );
    expect(first.status).toBe(200);
    expect(turnCalls).toBe(1);

    const replay = await bot.handleWebhookRequest(
      'whatsapp',
      new Request('https://api.example/v1/channels/whatsapp/webhook', {
        method: 'POST',
        headers: { 'x-hub-signature-256': freshSig },
        body: freshBody,
      })
    );
    expect(replay.status).toBe(200);
    const replayJson = (await replay.json()) as {
      replayBlocked?: boolean;
      duplicate?: boolean;
      reason?: string;
    };
    expect(replayJson.replayBlocked).toBe(true);
    expect(replayJson.duplicate).toBe(true);
    expect(replayJson.reason).toBe('duplicate_message_replay');
    expect(turnCalls).toBe(1);

    const staleBody = JSON.stringify({
      entry: [
        {
          changes: [
            {
              value: {
                messages: [
                  {
                    id: 'wamid.stale_1',
                    from: '15550199000',
                    timestamp: String(nowSec - 601),
                    type: 'text',
                    text: { body: 'Hola' },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const staleSig = await signWhatsAppPayload(staleBody, appSecret);
    const staleRes = await bot.handleWebhookRequest(
      'whatsapp',
      new Request('https://api.example/v1/channels/whatsapp/webhook', {
        method: 'POST',
        headers: { 'x-hub-signature-256': staleSig },
        body: staleBody,
      })
    );
    expect(staleRes.status).toBe(401);
    const staleJson = (await staleRes.json()) as { error?: string };
    expect(staleJson.error).toBe('stale_webhook_timestamp');
    expect(turnCalls).toBe(1);
  });

  test('formats pure-fiat Pasillo remittance cards and rejects leaked blockchain jargon', () => {
    const parsed = parseFiatAmountInput({ raw: '$200.00', currency: 'USD' });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.minorUnits).toBe(20_000n as typeof parsed.minorUnits);
      expect(formatFiatMinorUnits(parsed.minorUnits, 'USD', 'en-US')).toBe('$200.00');
    }

    const quoteCard = buildRemittanceQuoteCard({
      locale: 'es',
      recipientName: 'tu mamá',
      destinationCountry: 'Quito, Ecuador',
      bankName: 'Produbanco',
      sendAmountMinor: 20_000n,
      sendCurrency: 'USD',
      feeAmountMinor: 80n,
      feeCurrency: 'USD',
      receiveAmountMinor: 19_920n,
      receiveCurrency: 'USD',
      approvalUrl: 'https://approve.pasillo.app/approve/int_123?token=abc',
    });
    expect(quoteCard.actions?.[0]).toEqual({
      kind: 'url',
      label: 'Revisar y confirmar',
      url: 'https://approve.pasillo.app/approve/int_123?token=abc',
    });
    expect(quoteCard.fields?.map((f) => f.label)).toContain('Envías');

    const receiptCard = buildSettlementReceiptCard({
      locale: 'es',
      recipientName: 'María',
      bankName: 'Banco Pichincha',
      receiveAmountMinor: 19_920n,
      receiveCurrency: 'USD',
      referenceCode: 'BP-2026-0091',
      receiptUrl: 'https://approve.pasillo.app/receipt/rcpt_1',
      stage: 'processing_bank_deposit',
    });
    expect(receiptCard.title).toBe('Liquidación confirmada');

    expect(() => assertFiatCustomerCopy('Sending 200 USDC via Soroban')).toThrow();
    expect(() => assertFiatCustomerCopy('To 0x1234567890abcdef1234567890abcdef12345678')).toThrow();
  });
});
