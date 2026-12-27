import { z } from 'zod';
import { signedDeskRequest } from '@/lib/desk-session';

const id = z.string().regex(/^[\w-]{1,120}$/);
const operation = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('decide'),
      approvalId: id,
      decision: z.enum(['approved', 'rejected', 'cancelled']),
    })
    .strict(),
  z
    .object({
      action: z.literal('mint_intent'),
      approvalId: id,
      channel: z.literal('whatsapp').optional(),
    })
    .strict(),
]);

const headers = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' };
const mintedIntent = z.object({
  intentId: id,
  expiresAt: z.iso.datetime(),
  approvalUrl: z.url(),
  passkey: z.boolean().optional(),
});
const invalidIntent = () =>
  Response.json({ error: 'INVALID_APPROVAL_RESPONSE' }, { status: 502, headers });

export async function GET(request: Request) {
  return signedDeskRequest(request, '/v1/desk');
}

export async function POST(request: Request) {
  const input = operation.safeParse(await request.json().catch(() => null));
  if (!input.success)
    return Response.json({ error: 'INVALID_APPROVAL_REQUEST' }, { status: 400, headers });
  const data = input.data;
  const path = '/v1/approvals/' + encodeURIComponent(data.approvalId);
  if (data.action === 'decide')
    return signedDeskRequest(request, path + '/decide', { decision: data.decision });
  const response = await signedDeskRequest(request, path + '/intent', { channel: 'whatsapp' });
  if (!response.ok) return response;
  const minted = mintedIntent.safeParse(await response.json().catch(() => null));
  if (!minted.success) return invalidIntent();
  const { intentId, expiresAt, approvalUrl, passkey } = minted.data;
  const link = new URL(approvalUrl);
  const message = link.pathname === '/message/' + intentId;
  const local =
    process.env.NODE_ENV !== 'production' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(link.hostname);
  if (!message && link.pathname !== '/approve/' + intentId) return invalidIntent();
  if (
    link.username ||
    link.password ||
    (link.protocol !== 'https:' && !(local && link.protocol === 'http:'))
  )
    return invalidIntent();
  const approvePath = message || passkey ? link.href : link.pathname + link.search;
  return Response.json(
    {
      ok: true,
      intentId,
      expiresAt,
      approvePath,
      absoluteUrl: new URL(approvePath, request.headers.get('origin') ?? request.url).href,
    },
    { headers }
  );
}
