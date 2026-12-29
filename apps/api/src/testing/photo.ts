import type { tableFixture } from './table';

export const google = 'generativelanguage.googleapis.com';
export const openai = 'api.openai.com';
export const bytes = (start: string, size = 64) => {
  const file = new Uint8Array(size);
  for (let i = 0; i < start.length; i += 1) file[i] = start.charCodeAt(i);
  return file;
};
export const JPEG = bytes('\xff\xd8\xff\xe0 a photo of a bill');

export const row = (kind: string, text: string) => ({ kind, text });
export const dinnerPhoto = {
  kind: 'receipt',
  rows: [
    row('title', 'MANGO & MINT'),
    row('other', '48 Garden Row, Austin'),
    row('item', 'Grilled salmon 21.00'),
    row('item', 'Truffle pasta 18.50'),
    row('item', 'Mango salad 12.00'),
    row('item', 'Mint lemonade x3 13.50'),
    row('subtotal', 'Subtotal 65.00'),
    row('tax', 'Tax 8% 5.20'),
    row('total', 'TOTAL 70.20'),
    row('payment', 'Card **** 3068 70.20'),
  ],
};

/** Stands in for WhatsApp's photos and the providers that read them, and remembers who was asked. */
export function reader(
  f: Awaited<ReturnType<typeof tableFixture>>,
  answers: { [host: string]: unknown }
) {
  const asked: string[] = [];
  const sent: string[] = [];
  f.env.GOOGLE_GENERATIVE_AI_API_KEY = google in answers ? 'fixture' : undefined;
  f.env.OPENAI_API_KEY = openai in answers ? 'fixture' : undefined;
  f.outside((url, init) => {
    if (url.host === 'graph.facebook.com')
      return Response.json({ url: 'https://lookaside.fbsbx.com/photo', mime_type: 'image/jpeg' });
    if (url.host === 'lookaside.fbsbx.com')
      return new Response(JPEG, { headers: { 'content-type': 'image/jpeg' } });
    const answer = answers[url.host];
    if (answer === undefined) return;
    asked.push(url.host);
    sent.push(String(init?.body));
    if (typeof answer === 'number') return new Response('', { status: answer });
    const text = typeof answer === 'string' ? answer : JSON.stringify(answer);
    return Response.json(
      url.host === google
        ? { candidates: [{ content: { parts: [{ text }] } }] }
        : { choices: [{ message: { content: text } }] }
    );
  });
  return { asked, sent };
}
