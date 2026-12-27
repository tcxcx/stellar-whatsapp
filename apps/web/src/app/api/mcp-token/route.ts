import { KNOWN_TOOLSETS, McpBearerTokenClaimsSchema } from '@stellar-whatsapp/harness';
import { z } from 'zod';
import { signedDeskRequest } from '@/lib/desk-session';
import { deskError, privateHeaders } from '@/lib/runtime';

const requestBody = z.strictObject({
  readOnly: z.boolean().default(true),
  toolsets: z.array(z.enum(KNOWN_TOOLSETS)).min(1).max(KNOWN_TOOLSETS.length).optional(),
  ttlSeconds: z.number().int().min(60).max(86_400).optional(),
});
const revokeBody = z.strictObject({ jti: z.string().regex(/^[\w.-]{1,120}$/) });
const tokenResponse = z.object({
  token: z.string().min(1),
  expiresAt: z.iso.datetime(),
  claims: McpBearerTokenClaimsSchema.extend(revokeBody.shape),
});

export async function POST(request: Request) {
  const result = requestBody.safeParse(await request.json().catch(() => null));
  if (!result.success) return deskError(400, 'INVALID_MCP_TOKEN_REQUEST');
  const response = await signedDeskRequest(request, '/v1/mcp/token', result.data);
  if (!response.ok) return response;
  const issued = tokenResponse.safeParse(await response.json().catch(() => null));
  if (!issued.success) return deskError(502, 'INVALID_MCP_TOKEN_RESPONSE');
  const { token, expiresAt, claims } = issued.data;
  return Response.json(
    { token, expiresAt, claims, headerValue: 'Bearer ' + token },
    { headers: privateHeaders }
  );
}

export async function DELETE(request: Request) {
  const result = revokeBody.safeParse(await request.json().catch(() => null));
  if (!result.success) return deskError(400, 'INVALID_MCP_TOKEN_REQUEST');
  return signedDeskRequest(request, '/v1/mcp/token', result.data);
}
