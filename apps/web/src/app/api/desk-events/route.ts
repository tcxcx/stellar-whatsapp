import { signedDeskRequest } from '@/lib/desk-session';

export async function GET(request: Request) {
  return signedDeskRequest(request, '/v1/desk/events');
}
