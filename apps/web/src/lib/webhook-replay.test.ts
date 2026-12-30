import { describe, expect, test } from 'bun:test';
import { signWhatsAppPayload, WHATSAPP_REDELIVERY_SECONDS } from '@stellar-whatsapp/whatsapp';
import { POST as whatsappWebhookPost } from '../app/api/webhook/whatsapp/route';

import { setup } from './desk-test-worker';
import { GET as challenge } from '../app/api/webhook/whatsapp/route';
function buildWebhookPayload(messageId: string, timestampSeconds: number): string {
  return JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'entry_1',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: '15550001111',
                phone_number_id: 'pn_1',
              },
              contacts: [
                {
                  profile: { name: 'Elena' },
                  wa_id: '15559990001',
                },
              ],
              messages: [
                {
                  from: '15559990001',
                  id: messageId,
                  timestamp: String(timestampSeconds),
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
}

describe('POST /api/webhook/whatsapp INV-08 replay protection', () => {
  test('answers a late delivery once and refuses its replay across separate requests', async () => {
    const appSecret = 'wa-web-replay-secret-0123456789';
    using fixture = await setup({
      adapterConfig: {
        whatsappAppSecret: appSecret,
        whatsappVerifyToken: 'verified',
      },
      dispatchOutboundWhatsApp: false,
    });
    const url =
      'https://desk.example/api/webhook/whatsapp?hub.mode=subscribe&hub.challenge=verified-challenge&hub.verify_token=';
    expect(await (await challenge(new Request(url + 'verified'))).text()).toBe(
      'verified-challenge'
    );
    expect((await challenge(new Request(url + 'bad'))).ok).toBe(false);
    const nowSeconds = Math.floor(Date.now() / 1000);
    const uniqueMessageId = `wamid.web_inv08_${crypto.randomUUID().slice(0, 12)}`;
    const freshBody = buildWebhookPayload(uniqueMessageId, nowSeconds - 600);
    const freshSig = await signWhatsAppPayload(freshBody, appSecret);

    const firstRes = await whatsappWebhookPost(
      new Request('http://localhost:3000/api/webhook/whatsapp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-hub-signature-256': freshSig,
        },
        body: freshBody,
      })
    );
    expect(firstRes.status).toBe(200);
    const firstJson = (await firstRes.json()) as {
      ok?: boolean;
      duplicate?: boolean;
      replayBlocked?: boolean;
    };
    expect(firstJson.ok).toBe(true);
    expect(firstJson.replayBlocked).toBeUndefined();

    const replayRes = await whatsappWebhookPost(
      new Request('http://localhost:3000/api/webhook/whatsapp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-hub-signature-256': freshSig,
        },
        body: freshBody,
      })
    );
    expect(replayRes.status).toBe(200);
    const replayJson = (await replayRes.json()) as {
      ok?: boolean;
      ignored?: boolean;
      duplicate?: boolean;
      replayBlocked?: boolean;
      reason?: string;
    };
    expect(replayJson.ok).toBe(true);
    expect(replayJson.ignored).toBe(true);
    expect(replayJson.duplicate).toBe(true);
    expect(replayJson.replayBlocked).toBe(true);
    expect(replayJson.reason).toBe('duplicate_message_replay');
    expect(fixture.sqlite.query('SELECT COUNT(*) AS n FROM whatsapp_replay').get()).toMatchObject({
      n: 1,
    });

    const staleBody = buildWebhookPayload(
      `wamid.web_stale_${crypto.randomUUID().slice(0, 12)}`,
      nowSeconds - WHATSAPP_REDELIVERY_SECONDS - 60
    );
    const staleSig = await signWhatsAppPayload(staleBody, appSecret);
    const staleRes = await whatsappWebhookPost(
      new Request('http://localhost:3000/api/webhook/whatsapp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-hub-signature-256': staleSig,
        },
        body: staleBody,
      })
    );
    expect(staleRes.status).toBe(401);
  });
});
