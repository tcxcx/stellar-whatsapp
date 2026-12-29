import {
  hashSecretToken,
  type HarnessStore,
  type PendingApprovalRecord,
} from '@stellar-whatsapp/db';
import { constantTimeEqualHex } from '@stellar-whatsapp/harness';
import { MESSAGE_FAILURES, MESSAGE_REVIEW, resolveLanguageCode } from '@stellar-whatsapp/i18n';
import { ToolExecutionError, type ToolExecutorCapabilities } from '@stellar-whatsapp/intelligence';
import {
  ChannelOnboardingCore,
  formatWhatsAppMarkdown,
  type ChannelAdapterConfig,
  type MintedApprovalIntent,
  sendWhatsAppCloudReply,
} from '@stellar-whatsapp/whatsapp';
import { z } from 'zod';
import { receiptCallback } from './whatsapp-receipts';
import { linkedWhatsAppRecipient } from './whatsapp-template';

const draftSchema = z
  .object({
    channel: z.literal('whatsapp'),
    recipientWaId: z.string().regex(/^[1-9]\d{6,14}$/),
    body: z
      .string()
      .min(1)
      .max(4096)
      .refine(
        (s) =>
          s.trim().length > 0 &&
          !s.includes('\0') &&
          !/[\u202a-\u202e]|[?&](?:token|access_token|signature|approvalToken)=/i.test(s)
      ),
  })
  .strict();

function escape(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

type MessageDecision = 'approved' | 'rejected' | 'cancelled';
interface MessageContext {
  store: HarnessStore;
  now: () => Date;
  config: ChannelAdapterConfig;
  origin?: string;
  callbackSecret?: string;
  send?: typeof sendWhatsAppCloudReply;
}
interface Owner {
  actorId: string;
  workspaceId: string;
}
function ownerMatches(approval: PendingApprovalRecord, owner: Owner) {
  return approval.createdByUserId === owner.actorId && approval.workspaceId === owner.workspaceId;
}
function draft(approval: PendingApprovalRecord, now: Date) {
  if (
    approval.actionType !== 'whatsapp.send_message' ||
    approval.amountCents !== 0 ||
    approval.status !== 'pending' ||
    !(Date.parse(approval.expiresAt) > now.getTime())
  )
    return;
  return draftSchema.safeParse(approval.payload).data;
}
function deliveryReady(config: ChannelAdapterConfig) {
  return Boolean(config.whatsappAccessToken?.trim() && config.whatsappPhoneNumberId?.trim());
}
const unavailable = { ok: false, status: 409, code: 'APPROVAL_UNAVAILABLE' } as const;

export function whatsAppMessages({
  store,
  config,
  origin,
  now,
  callbackSecret,
  send = sendWhatsAppCloudReply,
}: MessageContext) {
  function submit(to: string, text: string, callbackData?: string) {
    return send(
      {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to,
        type: 'text',
        text: { body: text, preview_url: false },
      },
      {
        accessToken: config.whatsappAccessToken,
        phoneNumberId: config.whatsappPhoneNumberId,
        callbackData,
      }
    ).catch(() => null);
  }

  async function typedStop(phone: string) {
    const identities = await Promise.all(
      [phone, '+' + phone].map((id) => store.getActiveChannelIdentity('whatsapp', id))
    );
    return identities.some((identity) => identity?.optedOutAt);
  }

  async function deliver(approvalId: string, to: string, text: string) {
    if (await typedStop(to)) return 'undelivered';
    const callbackData = await receiptCallback(callbackSecret, config.whatsappPhoneNumberId, to, {
      kind: 'message',
      id: approvalId,
      attempt: approvalId,
    });
    const result = await submit(to, text, callbackData);
    if (result?.ok) return result.messageId ? 'accepted' : 'unconfirmed';
    return result && result.status >= 400 && result.status < 500 ? 'undelivered' : 'unconfirmed';
  }

  /** WhatsApp can accept a message and report later that it never arrived. */
  async function reportUndelivered(approvalId: string) {
    const approval = await store.getPendingApproval(approvalId);
    const message = approval && draftSchema.safeParse(approval.payload).data;
    const sender = approval && (await store.getCustomerWallet(approval.createdByUserId));
    if (!message || sender?.workspaceId !== approval.workspaceId) return;
    const to = await linkedWhatsAppRecipient(store, sender);
    if (!to) return;
    const { undelivered } = MESSAGE_REVIEW[resolveLanguageCode(sender.locale, 'es')];
    if ((await submit(to, undelivered))?.ok) await submit(to, message.body);
  }

  async function mint(approval: PendingApprovalRecord, locale?: string, ttlSeconds?: number) {
    if (!origin || !deliveryReady(config))
      throw new ToolExecutionError(
        'WhatsApp delivery is unavailable.',
        503,
        'PROVIDER_NOT_CONFIGURED'
      );
    if (!draft(approval, now()))
      throw new ToolExecutionError('Message review unavailable.', 409, 'APPROVAL_UNAVAILABLE');
    return new ChannelOnboardingCore({ store, appBaseUrl: origin, now }).createMessageIntentCard({
      approval,
      userId: approval.createdByUserId,
      channel: 'whatsapp',
      ttlSeconds,
      locale,
    });
  }

  function stage(
    owner: Owner & { channel: string; approvalCards?: Map<string, MintedApprovalIntent> }
  ): NonNullable<ToolExecutorCapabilities['stageWhatsAppMessage']> {
    return async ({ recipientWaId, body, locale }) => {
      if (!origin || !deliveryReady(config))
        throw new ToolExecutionError(
          'WhatsApp delivery is unavailable.',
          503,
          'PROVIDER_NOT_CONFIGURED'
        );
      const payload = draftSchema.safeParse({
        channel: 'whatsapp',
        recipientWaId: recipientWaId.replace(/^\+/, ''),
        body: formatWhatsAppMarkdown(body),
      });
      if (!payload.success)
        throw new ToolExecutionError(
          'Provide a valid WhatsApp number and up to 4096 characters without private links.',
          400,
          'INVALID_ARGS'
        );
      const approval = await store.stageApproval({
        workspaceId: owner.workspaceId,
        createdByUserId: owner.actorId,
        actionType: 'whatsapp.send_message',
        amountCents: 0,
        summary: 'WhatsApp · •••• ' + payload.data.recipientWaId.slice(-4),
        sourceChannel: owner.channel,
        payload: payload.data,
        now: now(),
        ttlSeconds: 300,
      });
      try {
        const card = await mint(approval, locale);
        await store.recordAuditEvent({
          workspaceId: owner.workspaceId,
          actorUserId: owner.actorId,
          category: 'approval',
          action: 'whatsapp.stage_outbound',
          targetType: 'pending_approval',
          targetId: approval.id,
        });
        owner.approvalCards?.set(approval.id, card);
        return {
          approval,
          elicitation: {
            mode: 'url',
            url: card.approvalUrl,
            ceremony: 'whatsapp_message',
            expiresAt: card.expiresAt,
            intentId: card.intentId,
          },
        };
      } catch {
        await store.decideApproval({
          approvalId: approval.id,
          workspaceId: owner.workspaceId,
          actorUserId: owner.actorId,
          decision: 'cancelled',
        });
        throw new ToolExecutionError('Message review unavailable.', 503, 'APPROVAL_UNAVAILABLE');
      }
    };
  }

  async function decide(
    approval: PendingApprovalRecord,
    owner: Owner,
    decision: MessageDecision,
    link?: { id: string; tokenHash: string }
  ) {
    if (!ownerMatches(approval, owner))
      return { ok: false, status: 403, code: 'OWNER_MISMATCH' } as const;
    const timestamp = now();
    const message = draft(approval, timestamp);
    if (!message) return unavailable;
    if (decision === 'approved' && !deliveryReady(config))
      return { ok: false, status: 503, code: 'PROVIDER_NOT_CONFIGURED' } as const;
    if (link) {
      const consumed = await store.consumeApprovalIntent(
        link.id,
        link.tokenHash,
        timestamp.toISOString()
      );
      if (
        !consumed ||
        consumed.approvalId !== approval.id ||
        consumed.workspaceId !== owner.workspaceId ||
        consumed.userId !== owner.actorId ||
        consumed.channel !== 'whatsapp'
      )
        return unavailable;
    }
    const updated = await store.decideApproval({
      approvalId: approval.id,
      workspaceId: owner.workspaceId,
      actorUserId: owner.actorId,
      decision,
      now: now(),
    });
    if (!updated) return unavailable;
    const delivery =
      decision === 'approved'
        ? await deliver(approval.id, message.recipientWaId, message.body)
        : 'declined';
    await store.recordAuditEvent({
      workspaceId: owner.workspaceId,
      actorUserId: owner.actorId,
      category: 'approval',
      action: 'whatsapp.message_' + delivery,
      targetType: 'pending_approval',
      targetId: approval.id,
      metadata: { decision },
    });
    if (delivery === 'undelivered')
      return { ok: false, status: 502, code: 'WHATSAPP_NOT_DELIVERED' } as const;
    if (delivery === 'unconfirmed')
      return { ok: false, status: 502, code: 'WHATSAPP_SUBMISSION_UNCONFIRMED' } as const;
    return { ok: true, status: 200, approval: updated, delivery } as const;
  }

  async function page(request: Request, id: string) {
    const url = new URL(request.url);
    const locale = resolveLanguageCode(
      url.searchParams.get('lang') ?? request.headers.get('accept-language')?.split(/[-,;]/)[0],
      'es'
    );
    const l = MESSAGE_REVIEW[locale];
    function html(content: string, status: number) {
      return new Response(
        `<!doctype html><html lang="${locale}" dir="${locale === 'ar' ? 'rtl' : 'ltr'}"><head>
     <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Pasillo · ${l.title}</title>
     <style>body{margin:0;box-sizing:border-box;display:grid;place-items:center;min-height:100svh;padding:20px;background:radial-gradient(ellipse at 0 0,#47218a,transparent 55%),#080510;color:#fff;font:1rem/1.55 system-ui}main{max-width:26rem;width:100%;box-sizing:border-box;padding:28px;border:1px solid #ffffff30;background:#22183acc;border-radius:32px;overflow-wrap:anywhere}small{color:#d5bbff}h1{font-size:1.45rem;margin:16px 0}pre{border:1px solid #ffffff20;border-radius:16px;background:#100c1f;padding:18px;white-space:pre-wrap;font:inherit;unicode-bidi:plaintext}button{cursor:pointer;width:100%;min-height:48px;font:inherit;border-radius:28px;border:1px solid #ffffff45;color:#fff;background:none;margin-top:10px}button:first-of-type{background:#d6bcff;color:#170c27;font-weight:650}</style></head>
     <body><main><small>Pasillo</small><h1>${l.title}</h1>${content}</main></body></html>`,
        {
          status,
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
            'x-robots-tag': 'noindex, nofollow, nosnippet',
            'content-security-policy':
              "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
          },
        }
      );
    }
    if (!origin || url.origin !== origin || !/^int_[\w-]{1,96}$/.test(id))
      return html(l.unavailable, 403);
    let token = url.searchParams.get('token') ?? '';
    let decision: MessageDecision | undefined;
    if (request.method === 'POST') {
      const site = request.headers.get('sec-fetch-site');
      if (request.headers.get('origin') !== origin || (site && site !== 'same-origin'))
        return html(l.unavailable, 403);
      if (
        request.headers.get('content-type')?.split(';')[0] !==
          'application/x-www-form-urlencoded' ||
        Number(request.headers.get('content-length')) > 1024
      )
        return html(l.unavailable, 400);
      const form = new URLSearchParams(await request.text());
      const choice = form.get('decision');
      if (form.size !== 2 || (choice !== 'approved' && choice !== 'rejected'))
        return html(l.unavailable, 400);
      decision = choice;
      token = form.get('token') ?? '';
    }
    if (!token || token.length > 256) return html(l.unavailable, 401);
    const intent = await store.getApprovalIntent(id);
    const tokenHash = await hashSecretToken(token);
    if (!intent || !constantTimeEqualHex(intent.tokenHash, tokenHash))
      return html(l.unavailable, 401);
    if (
      intent.consumedAt ||
      intent.channel !== 'whatsapp' ||
      !(Date.parse(intent.expiresAt) > now().getTime())
    )
      return html(l.unavailable, 409);
    const owner = { actorId: intent.userId, workspaceId: intent.workspaceId };
    const approval = await store.getPendingApproval(intent.approvalId);
    if (!approval || !ownerMatches(approval, owner)) return html(l.unavailable, 403);
    const message = draft(approval, now());
    if (!message) return html(l.unavailable, 409);
    if (!decision) {
      return html(
        `<p>${l.to} <bdi dir="ltr">+${message.recipientWaId}</bdi></p><pre dir="auto">${escape(message.body)}</pre>
       <form method="post" action="/message/${id}?lang=${locale}"><input type="hidden" name="token" value="${escape(token)}">
       <button type="submit" name="decision" value="approved">${l.send}</button>
       <button type="submit" name="decision" value="rejected">${l.cancel}</button></form>`,
        200
      );
    }
    const result = await decide(approval, owner, decision, { id, tokenHash });
    if (result.ok) return html(l[result.delivery], result.status);
    if (result.status !== 502)
      return html(result.status === 503 ? l.offline : l.unavailable, result.status);
    const copy = `<p>${l[MESSAGE_FAILURES[result.code] ?? 'failed']}</p>`;
    return html(
      result.code === 'WHATSAPP_NOT_DELIVERED'
        ? copy + `<pre dir="auto">${escape(message.body)}</pre>`
        : copy,
      result.status
    );
  }
  return { decide, mint, page, reportUndelivered, stage };
}
