import { z } from 'zod';
import { signedDeskRequest } from '@/lib/desk-session';

interface RouteParams {
  params: Promise<{ intentId: string }>;
}

const id = z.string().regex(/^[\w-]{1,120}$/);
const token = z.string().min(1).max(256);
const form = z
  .object({
    token,
    decision: z.enum(['approved', 'rejected']),
    locale: z.string().max(24).optional(),
  })
  .strict();
function invalid() {
  return Response.json(
    { error: 'INVALID_APPROVAL_REQUEST' },
    { status: 400, headers: { 'cache-control': 'no-store' } }
  );
}

export async function GET(request: Request, { params }: RouteParams) {
  const { intentId } = await params;
  const parsed = token.safeParse(new URL(request.url).searchParams.get('token'));
  if (!id.safeParse(intentId).success || !parsed.success) return invalid();
  return signedDeskRequest(
    request,
    '/v1/approve/' +
      encodeURIComponent(intentId) +
      '/prepare?token=' +
      encodeURIComponent(parsed.data)
  );
}

export async function POST(request: Request, { params }: RouteParams) {
  const { intentId } = await params;
  const parsed = form.safeParse(await request.json().catch(() => null));
  if (!id.safeParse(intentId).success || !parsed.success) return invalid();
  return signedDeskRequest(request, '/v1/approve/' + encodeURIComponent(intentId) + '/complete', {
    token: parsed.data.token,
    decision: parsed.data.decision,
  });
}
