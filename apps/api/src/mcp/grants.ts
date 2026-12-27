import { hashSecretToken, type HarnessStore, type McpTokenRecord } from '@stellar-whatsapp/db';
import {
  type HarnessScope,
  type IssueMcpBearerTokenInput,
  issueMcpBearerToken,
  KNOWN_TOOLSETS,
  verifyMcpBearerToken,
} from '@stellar-whatsapp/harness';
import { lookupCustomerWalletForContext } from '@stellar-whatsapp/intelligence';
import { stellarNetwork, walletOnNetwork } from '../chain-config';

interface Principal {
  readonly actorId: string;
  readonly workspaceId: string;
  readonly scope: HarnessScope;
}

interface Network {
  readonly STELLAR_NETWORK?: string;
  readonly ENVIRONMENT?: string;
}

export async function mcpAccess(store: HarnessStore, principal: Principal, env?: Network) {
  const { workspaceId, scope } = principal;
  const wallet = await lookupCustomerWalletForContext({ store, ...principal });
  if (
    wallet &&
    (env?.STELLAR_NETWORK || env?.ENVIRONMENT === 'production') &&
    !walletOnNetwork(wallet, stellarNetwork(env))
  )
    return null;
  const actorId = wallet?.customerId ?? principal.actorId;
  const role = (await store.listUserWorkspaces(actorId)).find(
    (m) => m.workspaceId === workspaceId
  )?.role;
  if (!role && !(scope === 'personal' && wallet?.whatsappUserId)) return null;
  return { actorId, wallet, role };
}

async function grantOwner(store: HarnessStore, principal: Principal, env?: Network) {
  const access = await mcpAccess(store, principal, env);
  if (!access || (access.role && access.role !== 'owner' && access.role !== 'admin')) return null;
  const { actorId, wallet } = access;
  const bindingHash = await hashSecretToken(
    JSON.stringify([
      principal.workspaceId,
      actorId,
      principal.scope,
      access.role ?? null,
      wallet?.whatsappUserId,
      wallet?.passkeyCredentialId,
      wallet?.stellarNetwork,
      wallet?.stellarAddress,
      wallet?.arcNetwork,
      wallet?.arcAddress,
    ]),
    'pasillo:mcp-binding:v1'
  );
  return { actorId, bindingHash };
}

export async function issueMcpGrant(
  store: HarnessStore,
  input: IssueMcpBearerTokenInput,
  secret: string,
  nowSeconds: number,
  env?: Network
) {
  const { workspaceId, scope, readOnly } = input;
  const owner = await grantOwner(store, { workspaceId, actorId: input.sub, scope }, env);
  if (!owner) return { ok: false, status: 403, code: 'WORKSPACE_ACCESS_DENIED' } as const;
  const jti = input.jti ?? 'mcp_' + crypto.randomUUID().replaceAll('-', '');
  const toolsets = [...new Set(input.toolsets ?? KNOWN_TOOLSETS)];
  const issued = await issueMcpBearerToken(
    { ...input, sub: owner.actorId, toolsets, jti },
    secret,
    nowSeconds
  );
  const registered = await store.registerMcpToken({
    id: jti,
    workspaceId,
    ...owner,
    scope,
    readOnly,
    toolsets,
    issuedAt: issued.claims.iat,
    expiresAt: issued.claims.exp,
    revokedAt: null,
    tokenHash: await hashSecretToken(issued.token, 'pasillo:mcp-token:v1'),
  });
  if (!registered) return { ok: false, status: 409, code: 'MCP_TOKEN_ID_IN_USE' } as const;
  return { ok: true, issued, jti } as const;
}

export async function verifyMcpGrant(
  store: HarnessStore,
  authorization: string,
  secret: string,
  nowSeconds: number,
  env?: Network
) {
  const verified = await verifyMcpBearerToken(authorization, secret, nowSeconds);
  if (!verified.ok) return { ...verified, status: 401 } as const;
  const { claims } = verified;
  const { jti, workspaceId, sub: actorId } = claims;
  const inactive = { ok: false, status: 401, reason: 'inactive_token' } as const;
  if (!jti || claims.iat > nowSeconds) return inactive;
  const record = await store.getActiveMcpToken(jti, nowSeconds);
  if (!record || record.workspaceId !== workspaceId || record.actorId !== actorId) return inactive;
  const token = authorization.trim().replace(/^Bearer\s+/i, '');
  if (record.tokenHash !== (await hashSecretToken(token, 'pasillo:mcp-token:v1'))) return inactive;
  if (!(await hasCurrentMcpBinding(store, record, env))) {
    return { ok: false, status: 403, reason: 'access_changed' } as const;
  }
  return { ok: true, claims, jti } as const;
}

export async function hasCurrentMcpBinding(
  store: HarnessStore,
  record: McpTokenRecord,
  env?: Network
) {
  const owner = await grantOwner(store, record, env);
  return owner?.bindingHash === record.bindingHash;
}
