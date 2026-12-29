import {
  type HarnessStore,
  hashSecretToken,
  type PendingApprovalRecord,
} from '@stellar-whatsapp/db';
import { type HarnessScope, KNOWN_TOOLSETS, type KnownToolset } from '@stellar-whatsapp/harness';
import {
  approvalState,
  merchantHistoryQuery,
  reportDateBound,
  isRemittanceCountryCode,
  listCorridors,
  type LiveCustomerWalletBalances,
  type ToolActionLink,
  type LiveFxRateLookup,
  lookupCustomerWalletForContext,
  ownsApproval,
  readWalletBalanceContext,
  readWalletInsights,
  requireCanonicalToolCall,
  requireAvailableBalances,
  scrubPii,
} from '@stellar-whatsapp/intelligence';
import { isUiSpec, type UiSpec } from '@stellar-whatsapp/ui/json-render';
import {
  MCP_APP_HTML_MIME_TYPE,
  renderUiSpecToMcpAppHtml,
} from '@stellar-whatsapp/ui/mcp-app-html';
import type { StellarNetwork } from '@stellar-whatsapp/wallet-stellar';

import { z } from 'zod';
import {
  walletCard,
  chargesResource,
  salesResource,
  walletResource,
  approvalsResource,
  verificationResource,
  permissionsResource,
} from './wallet-cards';

const TEXT_ENCODER = new TextEncoder();
const FATAL_UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });
const MAX_UTF8_CODEPOINT_BYTES = 4;
const MIN_STASH_CHUNK_LIMIT = MAX_UTF8_CODEPOINT_BYTES;
const DEFAULT_STASH_CHUNK_LIMIT = 16_384;
const MAX_STASH_CHUNK_LIMIT = 30_000;
export const MAX_STASH_RESPONSE_BYTES = 32 * 1024;

export interface McpResourceDescriptor {
  readonly uri: string;
  readonly name: string;
  readonly description: string;
  readonly mimeType: string;
}

export interface McpResourceTemplateDescriptor {
  readonly uriTemplate: string;
  readonly name: string;
  readonly description: string;
  readonly mimeType: string;
}

export interface McpResourceContent {
  readonly _meta?: {
    readonly 'pasillo.app/nextCursor'?: string;
    readonly 'pasillo.app/actions'?: readonly ToolActionLink[];
    readonly ui: {
      readonly csp: {
        readonly connectDomains: readonly string[];
        readonly resourceDomains: readonly string[];
      };
    };
  };
  readonly uri: string;
  readonly mimeType: string;
  readonly text: string;
}

export interface McpPromptArgument {
  readonly name: string;
  readonly description: string;
  readonly required?: boolean;
}

export interface McpPromptDescriptor {
  readonly name: string;
  readonly description: string;
  readonly arguments: readonly McpPromptArgument[];
}

export interface McpPromptMessage {
  readonly role: 'user' | 'assistant';
  readonly content: { readonly type: 'text'; readonly text: string };
}

export interface McpResourceReadContext extends McpResourceGrants {
  readonly checkoutOrigin?: string;
  readonly whatsappNumber?: string;
  readonly readTool?: (
    name: string,
    args: Record<string, unknown>,
    actions?: ToolActionLink[]
  ) => Promise<unknown>;
  readonly store: HarnessStore;
  readonly workspaceId: string;
  readonly actorId: string;
  readonly scope: HarnessScope;
  readonly stellarNetwork?: StellarNetwork;
  readonly resolveBalances: () => Promise<LiveCustomerWalletBalances>;
  readonly fetchLiveFxRate?: LiveFxRateLookup;
  readonly now?: () => Date;
}

export interface Utf8ChunkSlice {
  readonly chunk: string;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly nextOffset: number | null;
}

export const MCP_APP_RESOURCE_URI = 'ui://pasillo/app';
export const REVIEW_STATUS_URI = 'pasillo://review/status';
const cardResources = [
  {
    uri: verificationResource,
    name: 'Identity verification',
    description: 'My identity check and applicable limit. No document or verification link.',
    params: 'locale',
  },
  {
    uri: permissionsResource,
    name: 'Payment preparation',
    description: 'Preparation limits for my wallet. Payments still require my passkey.',
    params: 'status,locale',
  },
  {
    uri: approvalsResource,
    name: 'My approvals',
    description: 'My approval queue with optional decision filter and pagination.',
    params: 'status,limit,cursor,locale',
  },
  {
    uri: walletResource,
    name: 'My wallet',
    description: 'Read my balance, saved contact names and last four digits, or wallet tools.',
    params: 'view,network,locale',
  },
  {
    uri: chargesResource,
    name: 'Merchant charges',
    description: 'Browse my charges or read a checkout by its ID.',
    params: 'chargeId,filter,cursor,locale',
  },
  {
    uri: salesResource,
    name: 'Merchant sales',
    description: 'Read scoped sales totals and payouts for a date range, branch or register.',
    params: 'view,fromIso,toIso,branchId,registerId,locale',
  },
] as const;

export const MCP_STATIC_RESOURCES: readonly McpResourceDescriptor[] = [
  ...cardResources.map(({ uri, name, description }) => ({
    uri,
    name,
    description,
    mimeType: 'application/json',
  })),
  {
    uri: MCP_APP_RESOURCE_URI,
    name: 'Pasillo',
    description: 'Display the current Code Mode result and read authorized wallet updates.',
    mimeType: MCP_APP_HTML_MIME_TYPE,
  },
  {
    uri: 'pasillo://corridors',
    name: 'Remittance Corridors',
    description:
      'Reference only. Read wallet.discover_anchors with view configured to check actual cash services.',
    mimeType: 'application/json',
  },
  {
    uri: 'pasillo://wallet/balance',
    name: 'Live Wallet Balance',
    description:
      'Live Stellar Soroban/Horizon and Arc multicurrency wallet balance for the caller.',
    mimeType: 'application/json',
  },
  {
    uri: 'pasillo://wallet/insights',
    name: 'Wallet Spending & Savings Insights',
    description:
      'Live weekly spending patterns, savings rate, category breakdown, 4-week trend, and total balance context in pure fiat.',
    mimeType: 'application/json',
  },
  {
    uri: 'pasillo://beneficiaries',
    name: 'Saved Beneficiaries',
    description: 'D1-backed saved remittance beneficiaries for the authenticated caller.',
    mimeType: 'application/json',
  },
  {
    uri: 'pasillo://treasury/policy',
    name: 'Cross-Chain Treasury Policy',
    description:
      'Workspace cross-chain treasury spending policy, UTC rolling caps, rail readiness, and recent transfers.',
    mimeType: 'application/json',
  },
  {
    uri: 'ui://pasillo/quote-card',
    name: 'Remittance Quote Card',
    description:
      'MoneyGram cash pickup estimate from the connected provider. A quote does not authorize payment.',
    mimeType: MCP_APP_HTML_MIME_TYPE,
  },
  {
    uri: 'ui://pasillo/receipt',
    name: 'Remittance Receipt',
    description:
      'Interactive MCP App HTML receipt (comprobante) for a customer remittance settlement.',
    mimeType: MCP_APP_HTML_MIME_TYPE,
  },
  {
    uri: 'ui://pasillo/transfer-tracker',
    name: 'Transfer Status Tracker',
    description:
      'Interactive MCP App HTML settlement timeline for an active or completed transfer.',
    mimeType: MCP_APP_HTML_MIME_TYPE,
  },
  {
    uri: 'ui://pasillo/approval-preview',
    name: 'Approval Preview',
    description:
      'Interactive MCP App HTML preview of a pending HITL approval staged by the caller.',
    mimeType: MCP_APP_HTML_MIME_TYPE,
  },
  {
    uri: 'ui://pasillo/wallet-insights',
    name: 'Wallet Spending & Savings Card',
    description:
      'Interactive MCP App HTML card showing weekly spending, daily dot-matrix bars, savings rate, categories, and total balance.',
    mimeType: MCP_APP_HTML_MIME_TYPE,
  },
  {
    uri: 'ui://pasillo/treasury-plan',
    name: 'Cross-Chain Treasury Plan',
    description:
      'Interactive MCP App HTML card showing cross-chain treasury spending policy, rail readiness, and recent rebalance transfers.',
    mimeType: MCP_APP_HTML_MIME_TYPE,
  },
];

export const MCP_RESOURCE_TEMPLATES: readonly McpResourceTemplateDescriptor[] = [
  ...cardResources.map(({ uri, params, name, description }) => ({
    uriTemplate: uri + '{?' + params + '}',
    name,
    description,
    mimeType: 'application/json',
  })),
  {
    uriTemplate: REVIEW_STATUS_URI + '{?approvalId}',
    name: 'Review status',
    description:
      'Check the current decision on one request you staged. Returns only the ID and status.',
    mimeType: 'application/json',
  },
  {
    uriTemplate: 'pasillo://stash/{stashId}',
    name: 'Stashed Tool Output',
    description:
      'Retrieve chunked >32 KB tool responses persisted in D1. Supports ?offset=<bytes>&limit=<bytes>.',
    mimeType: 'application/json',
  },
  {
    uriTemplate:
      'ui://pasillo/quote-card{?sendAmountCents,sendCurrency,corridor,payoutMethod,locale}',
    name: 'Remittance Quote Card (Parameterized)',
    description: 'Render a live HTML QuoteCard for custom send amount, currency, or corridor.',
    mimeType: MCP_APP_HTML_MIME_TYPE,
  },
  {
    uriTemplate: 'ui://pasillo/receipt{?referenceCode,settlementId,locale}',
    name: 'Remittance Receipt (Parameterized)',
    description: 'Render an HTML ReceiptCard for a specific settlement ID or reference code.',
    mimeType: MCP_APP_HTML_MIME_TYPE,
  },
  {
    uriTemplate:
      'ui://pasillo/transfer-tracker{?settlementId,referenceCode,approvalId,txHash,rail,view,anchorSessionId,cursor,direction,locale}',
    name: 'Transfer Status Tracker (Parameterized)',
    description:
      'Track a settlement, reference, payment link, approval or transaction on its original rail.',
    mimeType: MCP_APP_HTML_MIME_TYPE,
  },
  {
    uriTemplate: 'ui://pasillo/approval-preview{?approvalId,locale}',
    name: 'Approval Preview (Parameterized)',
    description: 'Render an HTML ApprovalPreview for a specific pending approval ID.',
    mimeType: MCP_APP_HTML_MIME_TYPE,
  },
  {
    uriTemplate: 'pasillo://wallet/insights{?tzOffsetMinutes,focus,locale,strictUsd}',
    name: 'Wallet Spending & Savings Insights (Parameterized)',
    description: 'Read confirmed activity and current wallet balances in local time.',
    mimeType: 'application/json',
  },
  {
    uriTemplate: 'ui://pasillo/wallet-insights{?tzOffsetMinutes,focus,locale,strictUsd}',
    name: 'Wallet Spending & Savings Card (Parameterized)',
    description:
      'Render an HTML WalletInsightsCard for a caller timezone offset, focus view (overview, spending, savings), and locale.',
    mimeType: MCP_APP_HTML_MIME_TYPE,
  },
];

export const MCP_PROMPTS: readonly McpPromptDescriptor[] = [
  {
    name: 'send_remittance',
    description:
      'Guide a MoneyGram cash pickup, from a live estimate through a customer-owned session and passkey approval.',
    arguments: [
      {
        name: 'recipientName',
        description: 'Recipient full name or saved beneficiary alias.',
        required: true,
      },
      { name: 'amount', description: 'Send amount in major units (e.g. 100.00).', required: true },
      {
        name: 'countryCode',
        description: '2-letter ISO destination country.',
        required: true,
      },
      {
        name: 'currency',
        description: 'Source fiat currency USD or EUR (default USD).',
        required: false,
      },
    ],
  },
  {
    name: 'convert_fx',
    description: 'Quote and stage a multicurrency FX conversion for passkey HITL approval.',
    arguments: [
      {
        name: 'amount',
        description: 'Amount to convert in major units (e.g. 50.00).',
        required: true,
      },
      {
        name: 'toCurrency',
        description: 'Target 3-letter currency code (e.g. EUR, MXN).',
        required: true,
      },
      {
        name: 'fromCurrency',
        description: 'Source 3-letter currency code (default USD).',
        required: false,
      },
    ],
  },
  {
    name: 'complete_kyc',
    description:
      'Check Didit KYC status and launch a hosted identity verification session if required.',
    arguments: [
      {
        name: 'countryCode',
        description: 'Optional 2-letter ISO issuing country code.',
        required: false,
      },
      {
        name: 'locale',
        description: 'Optional BCP-47 locale for the verification ceremony.',
        required: false,
      },
    ],
  },
  {
    name: 'delegate_session_key',
    description:
      'Prepare an owner-bound, time-limited permission for drafting payments with per-payment and daily caps.',
    arguments: [
      {
        name: 'delegateLabel',
        description: 'Human-readable label for the delegated session.',
        required: true,
      },
      {
        name: 'maxPerTxUsd',
        description: 'Maximum per-transaction cap in USD (e.g. 25).',
        required: true,
      },
      { name: 'maxDailyUsd', description: 'Maximum daily cap in USD (e.g. 100).', required: true },
      {
        name: 'expiresInHours',
        description: 'Optional expiry window in hours (default 168).',
        required: false,
      },
    ],
  },
];

function formatMoney(cents: number, currency: string): string {
  const code = currency.trim().toUpperCase();
  const sym = code === 'EUR' ? '€' : '$';
  return `${sym}${(cents / 100).toFixed(2)} ${code}`;
}

function isUtf8ContinuationByte(byte: number): boolean {
  return (byte & 0xc0) === 0x80;
}

function advanceToUtf8LeadByte(bytes: Uint8Array, offset: number): number {
  let cursor = offset;
  while (cursor < bytes.byteLength && isUtf8ContinuationByte(bytes[cursor]!)) {
    cursor += 1;
  }
  return cursor;
}

function retreatToUtf8LeadByte(bytes: Uint8Array, startOffset: number, endOffset: number): number {
  let cursor = endOffset;
  while (cursor > startOffset && isUtf8ContinuationByte(bytes[cursor]!)) {
    cursor -= 1;
  }
  return cursor;
}

export function sliceUtf8Chunk(bytes: Uint8Array, offset: number, limit: number): Utf8ChunkSlice {
  const effectiveLimit = Math.max(MIN_STASH_CHUNK_LIMIT, Math.floor(limit));
  const clampedOffset = Math.min(bytes.byteLength, Math.max(0, Math.floor(offset)));
  const safeOffset = advanceToUtf8LeadByte(bytes, clampedOffset);

  if (safeOffset >= bytes.byteLength) {
    return {
      chunk: '',
      startOffset: safeOffset,
      endOffset: safeOffset,
      nextOffset: null,
    };
  }

  let end = Math.min(bytes.byteLength, safeOffset + effectiveLimit);
  if (end < bytes.byteLength) {
    end = retreatToUtf8LeadByte(bytes, safeOffset, end);
  }

  const chunk = FATAL_UTF8_DECODER.decode(bytes.subarray(safeOffset, end));
  return {
    chunk,
    startOffset: safeOffset,
    endOffset: end,
    nextOffset: end < bytes.byteLength ? end : null,
  };
}

interface EncodedStashEnvelope {
  readonly text: string;
  readonly byteLength: number;
}

function findLargestChunkWithinEncodedByteBudget(
  encodeEnvelope: (chunkLimit: number) => EncodedStashEnvelope,
  minLimit: number,
  maxLimit: number,
  maxResponseBytes: number
): EncodedStashEnvelope {
  let low = minLimit;
  let high = maxLimit;
  let best = encodeEnvelope(low);

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const candidate = encodeEnvelope(mid);
    if (candidate.byteLength <= maxResponseBytes) {
      best = candidate;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  return best;
}

function serializeCappedStashChunk(input: {
  readonly stashId: string;
  readonly toolName: string;
  readonly contentType: string;
  readonly fullBytes: Uint8Array;
  readonly offset: number;
  readonly requestedLimit: number;
  readonly maxResponseBytes?: number;
}): string {
  const maxResponseBytes = input.maxResponseBytes ?? MAX_STASH_RESPONSE_BYTES;
  const maxChunkLimit = Math.max(
    MIN_STASH_CHUNK_LIMIT,
    Math.min(MAX_STASH_CHUNK_LIMIT, Math.floor(input.requestedLimit))
  );

  const encodeEnvelope = (chunkLimit: number): EncodedStashEnvelope => {
    const sliced = sliceUtf8Chunk(input.fullBytes, input.offset, chunkLimit);
    const text = JSON.stringify({
      stashId: input.stashId,
      toolName: input.toolName,
      contentType: input.contentType,
      totalBytes: input.fullBytes.byteLength,
      offset: sliced.startOffset,
      limit: chunkLimit,
      endOffset: sliced.endOffset,
      nextOffset: sliced.nextOffset,
      hasMore: sliced.nextOffset !== null,
      chunk: sliced.chunk,
    });
    return { text, byteLength: TEXT_ENCODER.encode(text).byteLength };
  };

  const initial = encodeEnvelope(maxChunkLimit);
  if (initial.byteLength <= maxResponseBytes) {
    return initial.text;
  }

  return findLargestChunkWithinEncodedByteBudget(
    encodeEnvelope,
    MIN_STASH_CHUNK_LIMIT,
    maxChunkLimit - 1,
    maxResponseBytes
  ).text;
}

interface McpResourceGrants {
  readonly grantId?: string;
  readonly scope: HarnessScope;
  readonly toolsets?: readonly KnownToolset[];
  readonly readOnly?: boolean;
  readonly sessionId?: string;
}

export function allowsMcpResource(rawUri: string, caller: McpResourceGrants): boolean {
  const base = rawUri.split(/[?{]/, 1)[0]!.replace(/\/+$/, '');
  if (base === 'pasillo://stash' || base.startsWith('pasillo://stash/'))
    return caller.toolsets?.length !== 0;
  if (base === approvalsResource) return !caller.toolsets || caller.toolsets.includes('approvals');
  if (base === walletResource) return !caller.toolsets || caller.toolsets.includes('whatsapp');
  if (base === REVIEW_STATUS_URI)
    return (
      !caller.toolsets ||
      caller.toolsets.includes('approvals') ||
      (!caller.readOnly &&
        caller.toolsets.some((scope) => scope === 'wallet' || scope === 'whatsapp'))
    );
  if (!MCP_STATIC_RESOURCES.some((resource) => resource.uri === base)) return false;
  if (
    (base === 'pasillo://treasury/policy' || base === 'ui://pasillo/treasury-plan') &&
    caller.scope !== 'workspace'
  )
    return false;
  if (base === MCP_APP_RESOURCE_URI)
    return (
      !caller.toolsets ||
      caller.toolsets.some(
        (scope) => scope === 'wallet' || scope === 'approvals' || scope === 'whatsapp'
      )
    );
  return (
    !caller.toolsets ||
    caller.toolsets.includes(base === 'ui://pasillo/approval-preview' ? 'approvals' : 'wallet')
  );
}

export function allowsMcpPrompt(name: string, caller: McpResourceGrants) {
  return (
    !caller.readOnly &&
    (!caller.toolsets ||
      (caller.toolsets.includes('wallet') &&
        (name !== 'convert_fx' || caller.toolsets.includes('whatsapp'))))
  );
}

export async function stashGrantKey(caller: McpResourceGrants) {
  const grants = JSON.stringify([
    caller.grantId ?? null,
    caller.scope,
    caller.sessionId ?? null,
    Boolean(caller.readOnly),
    KNOWN_TOOLSETS.filter((name) => !caller.toolsets || caller.toolsets.includes(name)),
  ]);
  return 'grants:' + (await hashSecretToken(grants, 'pasillo:mcp-grants:v1'));
}

function parseResourceUri(raw: string, ctx: McpResourceGrants) {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('RESOURCE_NOT_FOUND: Malformed resource URI.');
  }
  const baseUri = `${parsed.protocol}//${parsed.host}${parsed.pathname}`.replace(/\/+$/, '');
  if (
    raw.length > 2048 ||
    parsed.hash ||
    parsed.username ||
    parsed.password ||
    !allowsMcpResource(baseUri, ctx)
  ) {
    throw new Error('RESOURCE_NOT_FOUND: Unknown or inaccessible resource.');
  }
  const template = MCP_RESOURCE_TEMPLATES.find((t) => t.uriTemplate.startsWith(baseUri + '{?'));
  const names = baseUri.startsWith('pasillo://stash/')
    ? ['offset', 'limit']
    : (template?.uriTemplate.split('{?')[1]?.slice(0, -1).split(',') ?? ['locale']);
  const seen = new Set<string>();
  parsed.searchParams.forEach((value, name) => {
    if (
      !names.includes(name) ||
      seen.has(name) ||
      !value.trim() ||
      value.length > 256 ||
      (name === 'txHash' && !/^(?:0x)?[0-9a-f]{64}$/i.test(value)) ||
      (['approvalId', 'settlementId', 'referenceCode', 'anchorSessionId'].includes(name) &&
        !/^[A-Za-z0-9_:-]{1,128}$/.test(value)) ||
      /\p{Cc}/u.test(value)
    ) {
      throw new Error('INVALID_PARAMS: Invalid or repeated resource parameter.');
    }
    seen.add(name);
  });
  const locale = parsed.searchParams.get('locale')?.trim();
  if (locale && !/^[a-z]{2,3}(?:-[a-z0-9]{2,8}){0,3}$/i.test(locale)) {
    throw new Error('INVALID_PARAMS: Invalid locale.');
  }
  return { parsed, baseUri, locale: locale ?? 'en' };
}

function transferLookup(params: URLSearchParams) {
  const transferId = params.get('settlementId') ?? params.get('referenceCode');
  const approvalId = params.get('approvalId');
  const txHash = params.get('txHash');
  const rail = params.get('rail');
  const id = params.get('anchorSessionId');
  const cursor = params.get('cursor');
  const direction = params.get('direction');
  const view = params.get('view') ?? (id ? 'cash' : undefined);
  if (view || cursor || direction) {
    if (
      transferId ||
      approvalId ||
      txHash ||
      rail ||
      (view !== 'activity' && view !== 'cash') ||
      (direction && (view !== 'activity' || (direction !== 'outflow' && direction !== 'inflow'))) ||
      (id && (view !== 'cash' || cursor)) ||
      (cursor && !/^[a-zA-Z0-9_-]+$/.test(cursor))
    )
      throw new Error('INVALID_PARAMS: Choose one history page or cash session.');
    return {
      view,
      ...(direction ? { direction } : {}),
      ...(id ? { anchorSessionId: id } : {}),
      ...(cursor ? { cursor } : {}),
    };
  }
  if (params.has('settlementId') && params.has('referenceCode'))
    throw new Error('INVALID_PARAMS: Specify a single transfer identifier.');
  if (!transferId && !approvalId && !txHash) {
    if (rail) throw new Error('INVALID_PARAMS: Specify a transfer for this rail.');
    return;
  }
  return {
    ...(transferId ? { transferId } : {}),
    ...(approvalId ? { approvalId } : {}),
    ...(txHash ? { txHash } : {}),
    ...(rail ? { rail } : {}),
  };
}

type ReviewContext = McpResourceGrants &
  Pick<McpResourceReadContext, 'store' | 'workspaceId' | 'actorId' | 'now'>;

const reviewToolsets = new Map<string, KnownToolset>([
  ['whatsapp.send_message', 'whatsapp'],
  ['whatsapp.execute_transfer', 'whatsapp'],
  ['multicurrency_fx_convert', 'whatsapp'],
  ['wallet.payment_request', 'whatsapp'],
  ['wallet.split_bill', 'whatsapp'],
  ['wallet.claimable_payment_link', 'whatsapp'],
  ['wallet.pay_request', 'whatsapp'],
  ['wallet.pay_charge', 'whatsapp'],
  ['wallet.yield_deposit', 'whatsapp'],
  ['wallet.yield_withdraw', 'whatsapp'],
  ['wallet.anchor_cashout', 'wallet'],
  ['wallet.session_delegation', 'wallet'],
  ['wallet.update_spending_policy', 'wallet'],
  ['wallet.merchant_refund', 'wallet'],
  ['wallet.update_treasury_policy', 'wallet'],
  ['wallet.execute_treasury_transfer', 'wallet'],
]);

async function ownedReview(ctx: ReviewContext, customerId: string, id: string) {
  const approval = await ctx.store.getPendingApproval(id);
  if (!approval || !ownsApproval(ctx, customerId, approval)) return null;
  if (!ctx.toolsets || ctx.toolsets.includes('approvals')) return approval;
  const toolset = reviewToolsets.get(approval.actionType);
  return !ctx.readOnly &&
    approval.sourceChannel === 'mcp' &&
    toolset &&
    ctx.toolsets.includes(toolset)
    ? approval
    : null;
}

async function reviewStatus(
  ctx: ReviewContext,
  customerId: string,
  approval: PendingApprovalRecord
) {
  const now = ctx.now?.() ?? new Date();
  const session = await ctx.store.getWalletApprovalForRequest(customerId, approval.id);
  if (
    session &&
    session.workspaceId === ctx.workspaceId &&
    session.customerId === customerId &&
    session.approvalId === approval.id
  ) {
    const status = approvalState(session, now);
    if (status !== 'pending') return status;
  }
  return approval.status === 'pending' && approval.expiresAt <= now.toISOString()
    ? 'expired'
    : approval.status;
}

const chargeQuery = z.union([
  merchantHistoryQuery.omit({ search: true }),
  z.strictObject({ chargeId: z.string().regex(/^mchg_[A-Za-z0-9_-]{1,120}$/) }),
]);
const walletQuery = z.strictObject({
  view: z.enum(['overview', 'contacts', 'tools']).optional(),
  network: z.enum(['stellar-mainnet', 'stellar-testnet']).optional(),
});
const location = z.string().trim().min(1).max(120).optional();
const salesQuery = z.union([
  z.strictObject({ view: z.literal('delivery') }),
  z
    .strictObject({
      fromIso: z.string().optional(),
      toIso: z.string().optional(),
      branchId: location,
      registerId: location,
    })
    .refine((args) => {
      const start = reportDateBound(args.fromIso, 'from');
      const end = reportDateBound(args.toIso, 'to');
      return start !== 'invalid' && end !== 'invalid' && (!start || !end || start <= end);
    }),
]);
const permissionQuery = z.strictObject({
  status: z
    .enum(['pending', 'active', 'used', 'waiting', 'unavailable', 'expired', 'revoked'])
    .optional(),
});
const approvalQuery = z.strictObject({
  status: z.enum(['pending', 'approved', 'rejected', 'expired', 'cancelled']).optional(),
  cursor: z
    .string()
    .regex(/^(0|[1-9]\d{0,8})$/)
    .optional(),
  limit: z
    .string()
    .regex(/^[1-9]\d{0,2}$/)
    .transform(Number)
    .pipe(z.number().max(100))
    .optional(),
});
function cardRead(base: string, params: URLSearchParams) {
  const { locale: _, ...input } = Object.fromEntries(params);
  const request =
    base === walletResource
      ? { tool: 'whatsapp.get_wallet', parsed: walletQuery.safeParse(input) }
      : base === chargesResource
        ? { tool: 'wallet.get_merchant_charge', parsed: chargeQuery.safeParse(input) }
        : base === salesResource
          ? { tool: 'wallet.merchant_sales_report', parsed: salesQuery.safeParse(input) }
          : base === verificationResource
            ? { tool: 'wallet.get_kyc_status', parsed: z.strictObject({}).safeParse(input) }
            : base === permissionsResource
              ? {
                  tool: 'wallet.list_session_delegations',
                  parsed: permissionQuery.safeParse(input),
                }
              : base === approvalsResource
                ? { tool: 'approvals.list_pending', parsed: approvalQuery.safeParse(input) }
                : null;
  if (!request) return;
  if (!request.parsed.success) throw new Error('INVALID_PARAMS: Invalid wallet view.');
  const args = request.parsed.data;
  requireCanonicalToolCall(request.tool, args, { readOnly: true });
  return { tool: request.tool, args };
}

export async function subscribedUri(raw: string, caller: ReviewContext, subscribe: boolean) {
  if (raw.length > 512) throw new Error('Invalid URI.');
  const { parsed, baseUri } = parseResourceUri(raw, caller);
  const request = cardRead(baseUri, parsed.searchParams);
  if (request) {
    if (subscribe && 'chargeId' in request.args) {
      const wallet = await lookupCustomerWalletForContext(caller);
      const charge = await caller.store.getMerchantCharge(request.args.chargeId);
      if (
        !wallet ||
        !charge ||
        charge.workspaceId !== caller.workspaceId ||
        charge.merchantCustomerId !== wallet.customerId
      )
        throw new Error('Unavailable charge.');
    }
  } else if (
    baseUri === 'ui://pasillo/wallet-insights' ||
    baseUri === 'pasillo://wallet/insights'
  ) {
    parseInsightParams(parsed.searchParams);
  } else if (baseUri === 'ui://pasillo/receipt' || baseUri === 'ui://pasillo/transfer-tracker') {
    const lookup = transferLookup(parsed.searchParams);
    if (lookup) requireCanonicalToolCall('wallet.get_transfer_status', lookup, { readOnly: true });
    const sessionId = parsed.searchParams.get('anchorSessionId');
    if (subscribe && sessionId) {
      const wallet = await lookupCustomerWalletForContext(caller);
      const session = await caller.store.getAnchorSession(sessionId);
      if (
        !wallet ||
        !session?.externalTxId ||
        wallet.customerId !== session.customerId ||
        session.workspaceId !== caller.workspaceId ||
        wallet.stellarNetwork !== session.network ||
        wallet.stellarAddress !== session.walletAddress
      )
        throw new Error('Unavailable cash session.');
    }
  } else if (baseUri === REVIEW_STATUS_URI || baseUri === 'ui://pasillo/approval-preview') {
    const id = parsed.searchParams.get('approvalId');
    if (baseUri === REVIEW_STATUS_URI && !id) throw new Error('Missing approval.');
    if (subscribe && id) {
      const customerId =
        (await lookupCustomerWalletForContext(caller))?.customerId ?? caller.actorId;
      if (!(await ownedReview(caller, customerId, id))) throw new Error('Unavailable approval.');
    }
  } else if (baseUri !== 'pasillo://wallet/balance') {
    throw new Error('Unsupported subscription.');
  }
  return raw;
}

function parseInsightParams(params: URLSearchParams) {
  const strict = params.get('strictUsd') ?? 'false';
  const rawTz = params.get('tzOffsetMinutes') ?? '0';
  const tzOffsetMinutes = Number(rawTz);
  const focus = params.get('focus') ?? 'overview';
  const locale = params.get('locale') ?? undefined;
  if (
    !/^-?\d+$/.test(rawTz) ||
    Math.abs(tzOffsetMinutes) > 840 ||
    !['true', 'false'].includes(strict) ||
    (focus !== 'overview' && focus !== 'spending' && focus !== 'savings')
  ) {
    throw new Error('Invalid wallet insights parameters.');
  }
  return { tzOffsetMinutes, focus, locale, strictUsd: strict === 'true' } as const;
}

function emptyCard(title: string, body: string): UiSpec {
  return { version: '1.0', blocks: [{ type: 'AlertBanner', tone: 'info', title, body }] };
}

function resultCard(value: unknown): UiSpec {
  if (!isUiSpec(value))
    throw new Error('RESOURCE_UNAVAILABLE: The tool did not return a displayable result.');
  return value;
}

export async function readMcpResource(
  rawUri: string,
  ctx: McpResourceReadContext
): Promise<McpResourceContent> {
  const { parsed, baseUri, locale } = parseResourceUri(rawUri, ctx);
  const params = parsed.searchParams;
  const html = (spec: UiSpec, language = locale, nextCursor?: unknown): McpResourceContent => ({
    uri: rawUri,
    mimeType: MCP_APP_HTML_MIME_TYPE,
    text: renderUiSpecToMcpAppHtml(spec, {
      locale: language,
      resourceUri: rawUri,
      whatsappNumber: ctx.whatsappNumber,
    }),
    _meta: {
      ui: { csp: { connectDomains: [], resourceDomains: [] } },
      ...(typeof nextCursor === 'string' && /^[a-zA-Z0-9_-]{1,256}$/.test(nextCursor)
        ? { 'pasillo.app/nextCursor': nextCursor }
        : {}),
    },
  });
  if (baseUri === MCP_APP_RESOURCE_URI)
    return html(emptyCard('Pasillo', 'Waiting for this request.'));
  const json = (data: unknown): McpResourceContent => ({
    uri: rawUri,
    mimeType: 'application/json',
    text: JSON.stringify(data),
  });
  const read = async (
    name: string,
    args: Record<string, unknown> = {},
    actions?: ToolActionLink[]
  ) => {
    const data = await ctx.readTool?.(name, args, actions);
    if (!data || typeof data !== 'object' || Array.isArray(data))
      throw new Error('RESOURCE_UNAVAILABLE: A wallet read is unavailable.');
    return data as Record<string, unknown>;
  };

  const cardRequest = cardRead(baseUri, params);
  if (cardRequest) {
    const { tool, args } = cardRequest;
    const value = await read(tool, args);
    const card = walletCard(tool, args, value, {
      now: ctx.now?.() ?? new Date(),
      checkoutOrigin: ctx.checkoutOrigin,
      locale,
    });
    if (!card) throw new Error('RESOURCE_UNAVAILABLE: This view is unavailable.');
    return json(card);
  }

  if (baseUri === 'pasillo://corridors') {
    const corridors = listCorridors().map(({ countryCode, countryName, receiveCurrency }) => ({
      countryCode,
      countryName,
      receiveCurrency,
      referenceOnly: true,
    }));
    return json({
      corridors,
      count: corridors.length,
      referenceOnly: true,
      availability: { tool: 'wallet.discover_anchors', args: { view: 'configured' } },
      estimateTool: 'wallet.quote_remittance',
    });
  }

  if (baseUri === 'pasillo://wallet/balance') {
    const live = await ctx.resolveBalances();
    requireAvailableBalances(live);
    const value = await readWalletBalanceContext(live);
    return json({
      walletLinked: live.walletLinked,
      accounts: value.accounts,
      savingsBalanceCents: value.savingsVaultsUsdCents,
      totalUsdCents: live.totalUsdCents,
      totalEurCents: live.totalEurCents,
      currencies: live.currencies,
      balances: live.balances,
      updatedAt: live.updatedAt,
    });
  }

  if (baseUri === 'pasillo://wallet/insights' || baseUri === 'ui://pasillo/wallet-insights') {
    const data = await readWalletInsights({
      store: ctx.store,
      workspaceId: ctx.workspaceId,
      liveBalances: await ctx.resolveBalances(),
      now: ctx.now,
      fetchLiveFxRate: ctx.fetchLiveFxRate,
      ...parseInsightParams(params),
    });
    return baseUri === 'pasillo://wallet/insights' ? json(data) : html(data.uiSpec, data.locale);
  }

  if (baseUri === 'pasillo://beneficiaries')
    return json(await read('wallet.list_beneficiaries', { limit: 100 }));

  if (baseUri === 'pasillo://treasury/policy' || baseUri === 'ui://pasillo/treasury-plan') {
    const snapshot = await read('wallet.treasury_read', { action: 'status' });
    return baseUri === 'pasillo://treasury/policy'
      ? json({ ...snapshot, workspaceId: ctx.workspaceId })
      : html(resultCard(snapshot.uiSpec));
  }

  if (parsed.protocol === 'pasillo:' && parsed.host === 'stash') {
    const stashId = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
    if (!stashId) {
      throw new Error('RESOURCE_NOT_FOUND: Missing stashId in pasillo://stash/{stashId}.');
    }
    const nowIso = (ctx.now ? ctx.now() : new Date()).toISOString();
    const stash = await ctx.store.getMcpStash(stashId, ctx.workspaceId, {
      actorId: ctx.actorId,
      nowIso,
    });
    if (!stash || stash.actorId !== ctx.actorId || stash.expiresAt <= nowIso) {
      throw new Error(
        `RESOURCE_NOT_FOUND: Stash "${stashId}" not found, expired, or inaccessible.`
      );
    }

    if (stash.sessionId !== (await stashGrantKey(ctx)))
      throw new Error('RESOURCE_NOT_FOUND: Unknown or inaccessible resource.');
    const offsetRaw = Number.parseInt(parsed.searchParams.get('offset') ?? '0', 10);
    const limitRaw = Number.parseInt(
      parsed.searchParams.get('limit') ?? String(DEFAULT_STASH_CHUNK_LIMIT),
      10
    );
    const offset = Number.isFinite(offsetRaw) && offsetRaw >= 0 ? offsetRaw : 0;
    const requestedLimit =
      Number.isFinite(limitRaw) && limitRaw > 0
        ? Math.max(MIN_STASH_CHUNK_LIMIT, Math.min(MAX_STASH_CHUNK_LIMIT, limitRaw))
        : DEFAULT_STASH_CHUNK_LIMIT;

    const fullBytes = TEXT_ENCODER.encode(stash.payloadText);
    const text = serializeCappedStashChunk({
      stashId: stash.stashId,
      toolName: stash.toolName,
      contentType: stash.contentType,
      fullBytes,
      offset,
      requestedLimit,
    });
    return {
      uri: rawUri,
      mimeType: 'application/json',
      text,
    };
  }

  if (baseUri === 'ui://pasillo/quote-card') {
    const amount = params.get('sendAmountCents');
    const corridor = params.get('corridor')?.toUpperCase();
    if (!amount || !corridor)
      return html(
        emptyCard('Remittance quote', 'Choose an amount and destination to request a quote.')
      );
    const sendCurrency =
      params.get('sendCurrency')?.toUpperCase() ?? (corridor.startsWith('EU-') ? 'EUR' : 'USD');
    const payoutMethod = params.get('payoutMethod') ?? 'cash_pickup';
    if (
      !/^\d+$/.test(amount) ||
      Number(amount) < 100 ||
      Number(amount) > 500000 ||
      !/^(US|EU)-[A-Z]{2}$/.test(corridor) ||
      !isRemittanceCountryCode(corridor.slice(3)) ||
      sendCurrency !== (corridor.startsWith('EU-') ? 'EUR' : 'USD') ||
      payoutMethod !== 'cash_pickup'
    ) {
      throw new Error('INVALID_PARAMS: Check the amount, currency, corridor and payout method.');
    }
    const quote = await read('wallet.quote_remittance', {
      sendAmountCents: Number(amount),
      sendCurrency,
      corridor,
      payoutMethod,
    });
    return html(resultCard(quote.uiSpec));
  }

  const customerId = (await lookupCustomerWalletForContext(ctx))?.customerId ?? ctx.actorId;
  if (baseUri === 'ui://pasillo/receipt' || baseUri === 'ui://pasillo/transfer-tracker') {
    const specified = transferLookup(params);
    const latest = specified
      ? null
      : await ctx.store.findRemittanceSettlement({ workspaceId: ctx.workspaceId, customerId });
    const lookup = specified ?? (latest ? { transferId: latest.settlementId } : null);
    const receipt = baseUri === 'ui://pasillo/receipt';
    const actions: ToolActionLink[] = [];
    const data = lookup
      ? await read(receipt ? 'wallet.get_receipt' : 'wallet.get_transfer_status', lookup, actions)
      : null;
    const card = html(
      data?.found
        ? resultCard(data.uiSpec)
        : emptyCard(
            receipt ? 'No receipt available' : 'No transfer available',
            specified
              ? 'Check the transfer reference and your connected wallet.'
              : 'Your first transfer will appear here.'
          ),
      locale,
      data?.nextCursor
    );
    const id = params.get('anchorSessionId');
    if (
      receipt ||
      !id ||
      !card._meta ||
      !data?.found ||
      data.kind !== 'withdraw' ||
      data.pickupAvailable !== true ||
      data.status !== 'pending_user_transfer_complete' ||
      data.userAction !== 'cash_pickup' ||
      data.anchorSessionId !== id
    )
      return card;
    const pickup = actions.find(
      (item) =>
        item.kind === 'cash_pickup' &&
        new URL(item.url).hash === '#pickup?' + new URLSearchParams({ id })
    );
    return pickup ? { ...card, _meta: { ...card._meta, 'pasillo.app/actions': [pickup] } } : card;
  }

  if (baseUri === 'ui://pasillo/approval-preview' || baseUri === REVIEW_STATUS_URI) {
    const approvalId = parsed.searchParams.get('approvalId')?.trim();
    let approval = approvalId ? await ownedReview(ctx, customerId, approvalId) : null;
    if (baseUri === REVIEW_STATUS_URI) {
      if (!approval) throw new Error('RESOURCE_NOT_FOUND: Unknown or inaccessible resource.');
      return json({
        approvalId: approval.id,
        status: await reviewStatus(ctx, customerId, approval),
      });
    }
    if (!approval && !approvalId) {
      const pending = await ctx.store.listPendingApprovals(ctx.workspaceId, 'pending');
      approval = pending.find((item) => ownsApproval(ctx, customerId, item)) ?? null;
    }

    if (!approval)
      return html(
        emptyCard(
          'No pending approvals',
          'There are currently no pending approvals awaiting sign-off.'
        )
      );
    const status = await reviewStatus(ctx, customerId, approval);
    return html({
      version: '1.0',
      title: 'Approval Preview',
      subtitle: `${status} · ${approval.id}`,
      blocks: [
        {
          type: 'ApprovalPreview',
          approvalId: approval.id,
          actionType: approval.actionType,
          summary: scrubPii(approval.summary),
          amountDisplay: formatMoney(approval.amountCents, approval.currency),
          status,
          sourceChannel: approval.sourceChannel,
        },
      ],
    });
  }

  throw new Error(`RESOURCE_NOT_FOUND: Unknown MCP resource URI "${rawUri}".`);
}

export function getMcpPrompt(
  name: string,
  rawArgs: Record<string, unknown> = {}
): { readonly description: string; readonly messages: readonly McpPromptMessage[] } {
  const descriptor = MCP_PROMPTS.find((p) => p.name === name);
  if (!descriptor) {
    throw new Error(`PROMPT_NOT_FOUND: Unknown MCP prompt "${name}".`);
  }

  const allowed = new Set(descriptor.arguments.map((arg) => arg.name));
  if (Object.keys(rawArgs).some((key) => !allowed.has(key)))
    throw new Error('INVALID_PROMPT_ARGS: Unknown prompt argument.');
  const args: Record<string, string> = {};
  for (const argDef of descriptor.arguments) {
    const val = rawArgs[argDef.name];
    const str = typeof val === 'string' ? val.trim() : typeof val === 'number' ? String(val) : '';
    if (val !== undefined && (!str || str.length > 128 || /\p{Cc}/u.test(str)))
      throw new Error('INVALID_PROMPT_ARGS: Invalid prompt argument.');
    if (
      ['amount', 'maxDailyUsd', 'maxPerTxUsd'].includes(argDef.name) &&
      (!/^\d{1,9}(?:\.\d{1,2})?$/.test(str) || Number(str) <= 0)
    )
      throw new Error('INVALID_PROMPT_ARGS: Expected a positive amount.');
    if (
      str &&
      ['currency', 'fromCurrency', 'toCurrency'].includes(argDef.name) &&
      !/^[A-Z]{3}$/i.test(str)
    )
      throw new Error('INVALID_PROMPT_ARGS: Expected a currency code.');
    if (str && argDef.name === 'countryCode' && !/^[A-Z]{2}$/i.test(str))
      throw new Error('INVALID_PROMPT_ARGS: Expected a country code.');
    if (str && argDef.name === 'expiresInHours' && !/^[1-9]\d{0,3}$/.test(str))
      throw new Error('INVALID_PROMPT_ARGS: Expected a positive number of hours.');
    if (argDef.required && !str) {
      throw new Error(
        `INVALID_PROMPT_ARGS: Missing required argument "${argDef.name}" for prompt "${name}".`
      );
    }
    if (str) {
      args[argDef.name] = ['recipientName', 'delegateLabel'].includes(argDef.name)
        ? JSON.stringify(str)
        : str;
    }
  }

  switch (name) {
    case 'send_remittance': {
      const country = args['countryCode']!.toUpperCase();
      const currency = (args['currency'] ?? 'USD').toUpperCase();

      return {
        description: descriptor.description,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `Prepare a safe remittance of ${args['amount']} ${currency} to ${args['recipientName']} (${country}).`,
                '1. Use execute_read with wallet.discover_anchors view configured, wallet.get_fiat_balance and wallet.get_kyc_status. Only the linked owner can withdraw. Stop if the recipient is a third party or the provider has no withdrawal available.',
                '2. Request wallet.quote_remittance only when estimates are available. Verify the main USDC balance, fee, FX rate and KYC status. If KYC is required, tell the user and offer wallet.start_kyc.',
                '3. Share only an available estimate. If fees are unpublished, send the user to the private provider flow to review fees. Stop if the provider is disabled. After customer confirmation, open wallet.start_moneygram_ramp for the customer’s own USD wallet. MoneyGram confirms the final amount and location.',
                '4. If authentication is required, the owner must finish sign-in and review the provider terms in Pasillo. Check wallet.get_transfer_status with view cash. Call wallet.prepare_remittance only for pending_user_transfer_start with the returned anchorSessionId. Ask the customer to review the passkey request in Pasillo. Report success only after confirmed settlement.',
                '5. On a requested status check use wallet.get_transfer_status with anchorSessionId. For pending_user_transfer_complete, use the private wallet action to view the reference. Never request or display the number in chat. Cash is collected only on completed.',
              ].join('\n'),
            },
          },
        ],
      };
    }

    case 'convert_fx': {
      const fromCurrency = (args['fromCurrency'] ?? 'USD').toUpperCase();
      const toCurrency = args['toCurrency']!.toUpperCase();
      return {
        description: descriptor.description,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `Convert ${args['amount']} ${fromCurrency} to ${toCurrency}.`,
                '1. Use execute_read for wallet.get_fiat_balance and whatsapp.get_wallet with view tools. Only proceed for a listed USD swap pair.',
                '2. Stage the conversion via execute -> whatsapp.stage_fx_convert with amountCents and toCurrency. Ask the owner to check the quoted minimum and authorize with their passkey. Stop if the pair or provider is unavailable.',
              ].join('\n'),
            },
          },
        ],
      };
    }

    case 'complete_kyc': {
      const countryPart = args['countryCode'] ? ` for ${args['countryCode'].toUpperCase()}` : '';
      return {
        description: descriptor.description,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `Check and complete identity verification (Didit KYC)${countryPart}.`,
                '1. Use execute_read to call wallet.get_kyc_status.',
                '2. If status is not approved, call execute -> wallet.start_kyc and direct the customer to the private verification button. Never request identity documents in chat.',
              ].join('\n'),
            },
          },
        ],
      };
    }

    case 'delegate_session_key': {
      const hours = args['expiresInHours'] ?? '168';
      return {
        description: descriptor.description,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `Prepare a limited payment drafting permission ${args['delegateLabel']} capped at $${args['maxPerTxUsd']}/tx and $${args['maxDailyUsd']}/day for ${hours} hours.`,
                '1. Use execute_read to inspect existing delegations and caps via wallet.list_session_delegations.',
                '2. Stage the bounded delegation via execute -> wallet.stage_session_delegation and direct the owner to the passkey review. This cannot sign, send funds or schedule payments.',
              ].join('\n'),
            },
          },
        ],
      };
    }

    default:
      throw new Error(`PROMPT_NOT_FOUND: Unknown MCP prompt "${name}".`);
  }
}
