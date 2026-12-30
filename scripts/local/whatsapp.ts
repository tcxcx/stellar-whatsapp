import { createHmac } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { certificate, type Home, type Keys } from './home';

export const phoneNumberId = 'pasillo-local';
export const sendFormId = 'pasillo-local-send';

export interface Message {
  readonly id: string;
  readonly at: string;
  readonly phone: string;
  readonly from: 'person' | 'pasillo';
  readonly type: string;
  readonly text: string;
  readonly link?: string;
  readonly choices?: readonly { readonly id: string; readonly title: string }[];
  readonly formToken?: string;
  readonly image?: string;
}

export interface Said {
  readonly phone: string;
  readonly name?: string;
  readonly text?: string;
  readonly choose?: { readonly id: string; readonly title: string };
  readonly form?: Readonly<Record<string, string>>;
}

export const digits = (phone: string) => phone.replaceAll(/\D/g, '');

function inbound({ text, choose, form }: Said) {
  if (choose)
    return { type: 'interactive', interactive: { type: 'list_reply', list_reply: choose } };
  if (form)
    return {
      type: 'interactive',
      interactive: {
        type: 'nfm_reply',
        nfm_reply: { name: 'flow', body: 'Sent', response_json: JSON.stringify(form) },
      },
    };
  return { type: 'text', text: { body: text ?? '' } };
}

/** Posts to the Worker exactly as Meta does, signed with the app secret. */
export async function postWebhook(origin: string, keys: Keys, value: object) {
  const body = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'pasillo-local',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { phone_number_id: phoneNumberId },
              ...value,
            },
          },
        ],
      },
    ],
  });
  const signature = createHmac('sha256', keys.secrets.WHATSAPP_APP_SECRET)
    .update(body)
    .digest('hex');
  return fetch(origin + '/v1/channels/whatsapp/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=' + signature },
    body,
    tls: { ca: Bun.file(certificate.authority) },
  });
}

const seconds = () => String(Math.floor(Date.now() / 1000));

export async function say(origin: string, keys: Keys, said: Said) {
  const from = digits(said.phone);
  const id = 'wamid.local.' + crypto.randomUUID();
  const response = await postWebhook(origin, keys, {
    contacts: [{ wa_id: from, profile: { name: said.name ?? from } }],
    messages: [{ id, from, timestamp: seconds(), ...inbound(said) }],
  });
  if (response.status === 503)
    throw new Error(
      'Pasillo could not answer. Free wording needs an AI model, and none runs here. Write "menu" instead.'
    );
  if (!response.ok)
    throw new Error(`Pasillo answered ${response.status}. ${await response.text()}`);
  return id;
}

type Json = { readonly [key: string]: any };

function outbound(
  payload: Json
): Pick<Message, 'text' | 'link' | 'choices' | 'formToken' | 'image'> {
  const { interactive, image, template, reaction } = payload;
  if (reaction) return { text: reaction.emoji };
  if (image) return { text: image.caption ?? '', image: image.id ?? image.link };
  if (template) {
    const values = (template.components ?? []).flatMap((part: Json) =>
      (part.parameters ?? []).map((item: Json) => item.text ?? '')
    );
    return { text: [template.name, ...values].join('\n') };
  }
  if (!interactive) return { text: payload.text?.body ?? '' };
  const { header, body, footer, action } = interactive;
  const text = [header?.text, body?.text, footer?.text].filter(Boolean).join('\n\n');
  const { url, flow_token: formToken } = action.parameters ?? {};
  const rows = action.sections?.flatMap((section: Json) => section.rows);
  const choices = (rows ?? action.buttons?.map((button: Json) => button.reply))?.map(
    ({ id, title }: Json) => ({ id, title })
  );
  return {
    text,
    ...(url && { link: url }),
    ...(formToken && { formToken }),
    ...(choices && { choices }),
  };
}

const refuse = (status: number, message: string) =>
  Response.json({ error: { message } }, { status });

export interface WhatsAppInput {
  readonly port: number;
  readonly origin: string;
  readonly home: Home;
  readonly keys: Keys;
  readonly fund: (phone: string, dollars: number) => Promise<object>;
  readonly print?: (line: string) => void;
}

export function startWhatsApp({ port, origin, home, keys, fund, print }: WhatsAppInput) {
  mkdirSync(home.media, { recursive: true });
  const messages: Message[] = existsSync(home.messages)
    ? readFileSync(home.messages, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Message)
    : [];
  const names = new Map<string, string>();
  const store = (message: Omit<Message, 'at'>) => {
    const saved = { at: new Date().toISOString(), ...message };
    messages.push(saved);
    appendFileSync(home.messages, JSON.stringify(saved) + '\n', { mode: 0o600 });
    if (saved.type === 'reaction') return;
    const person = `${names.get(saved.phone) ?? ''} +${saved.phone}`.trim();
    const speaker = saved.from === 'pasillo' ? `Pasillo to ${person}` : person;
    const choices = saved.choices?.map(({ id, title }) => `[${title}] ${id}`) ?? [];
    print?.(
      [`\n${saved.at.slice(11, 19)}  ${speaker}`, saved.text, saved.link, saved.image, ...choices]
        .filter(Boolean)
        .join('\n')
        .replaceAll('\n', '\n          ')
    );
  };
  const isPasillo = (request: Request) =>
    request.headers.get('authorization') === 'Bearer ' + keys.secrets.WHATSAPP_ACCESS_TOKEN;
  // A website open on this Mac must not be able to write as one of these people.
  const isForeign = (request: Request) =>
    ![null, `http://127.0.0.1:${port}`, `http://localhost:${port}`].includes(
      request.headers.get('origin')
    );
  const conversation = (phone: string) =>
    messages.filter((message) => message.phone === phone && message.type !== 'reaction');

  return Bun.serve({
    hostname: '127.0.0.1',
    port,
    idleTimeout: 120,
    routes: {
      '/:version/:number/messages': {
        async POST(request) {
          if (!isPasillo(request)) return refuse(401, 'Unknown access token');
          const payload = (await request.json()) as Json;
          if (payload.status === 'read') return Response.json({ success: true });
          const phone = digits(String(payload.to));
          const id = 'wamid.local.' + crypto.randomUUID();
          store({ id, phone, from: 'pasillo', type: payload.type, ...outbound(payload) });
          const callback = payload.biz_opaque_callback_data;
          if (callback)
            void postWebhook(origin, keys, {
              statuses: [
                {
                  id,
                  status: 'delivered',
                  timestamp: seconds(),
                  recipient_id: phone,
                  biz_opaque_callback_data: callback,
                },
              ],
            }).catch((error) => console.error('Delivery notice failed.', error));
          return Response.json({
            messaging_product: 'whatsapp',
            contacts: [{ input: phone, wa_id: phone }],
            messages: [{ id }],
          });
        },
      },
      '/:version/:number/media': {
        async POST(request) {
          if (!isPasillo(request)) return refuse(401, 'Unknown access token');
          const file = (await request.formData()).get('file');
          if (!(file instanceof Blob)) return refuse(400, 'Missing file');
          const id = crypto.randomUUID() + '.' + file.type.split(/[/;]/)[1];
          await Bun.write(join(home.media, id), file);
          return Response.json({ id });
        },
      },
      '/media/:id': (request) => {
        const { id } = request.params;
        return /^[a-f0-9-]{36}\.[a-z0-9]+$/.test(id)
          ? new Response(Bun.file(join(home.media, id)))
          : refuse(404, 'Unknown file');
      },
      '/messages': (request) => {
        const phone = new URL(request.url).searchParams.get('phone');
        return Response.json(phone ? conversation(digits(phone)) : messages);
      },
      '/say': {
        async POST(request) {
          if (isForeign(request)) return refuse(403, 'Write from this page.');
          const said = (await request.json()) as Said;
          const phone = digits(said.phone ?? '');
          if (!/^[1-9]\d{6,14}$/.test(phone))
            return refuse(400, 'Give a phone with its country code.');
          if (said.name) names.set(phone, said.name);
          const text = said.text ?? said.choose?.title ?? JSON.stringify(said.form);
          store({ id: crypto.randomUUID(), phone, from: 'person', type: 'text', text });
          const before = messages.length;
          try {
            await say(origin, keys, { name: names.get(phone), ...said });
          } catch (error) {
            return refuse(502, error instanceof Error ? error.message : String(error));
          }
          return Response.json(
            messages
              .slice(before)
              .filter((message) => message.phone === phone && message.type !== 'reaction')
          );
        },
      },
      '/fund': {
        async POST(request) {
          if (isForeign(request)) return refuse(403, 'Write from this page.');
          const { phone, dollars = 25 } = (await request.json()) as {
            phone: string;
            dollars?: number;
          };
          try {
            return Response.json(await fund(digits(phone), dollars));
          } catch (error) {
            return refuse(409, error instanceof Error ? error.message : String(error));
          }
        },
      },
      '/': new Response(Bun.file(join(import.meta.dir, 'whatsapp.html'))),
    },
  });
}
