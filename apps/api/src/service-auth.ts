export { serviceRequestPayload, signServiceRequest } from '@stellar-whatsapp/harness/hmac';

export function requiresServiceAccess(method: string, path: string) {
  if (
    path === '/v1/kyc/didit/webhook' ||
    path === '/v1/corridors' ||
    (path === '/v1/ramp/anchors' && method === 'GET')
  )
    return false;
  if (/^\/v1\/approvals\/[^/]+\/(prepare|authorize)$/.test(path)) return false;
  return (
    /^\/v1\/(?:desk|ops|audit|chat|channels\/otp|onboarding\/sessions|accounts|approve|approvals|beneficiaries|compliance|settlements?|settle|referrals|kyc|recovery|ramp)(?:\/|$)/.test(
      path
    ) ||
    path === '/v1/internal/notifications/settlement' ||
    path === '/v1/deposits' ||
    path === '/v1/mcp/token' ||
    path === '/internal/alerts/evaluate' ||
    path.startsWith('/internal/codemode/')
  );
}
