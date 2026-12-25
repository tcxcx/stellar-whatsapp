import type { HarnessStore, RemittanceSettlementRecord } from '@stellar-whatsapp/db';
import type { HarnessScope } from '@stellar-whatsapp/harness';
import {
  CORRIDOR_CATALOG,
  isRemittanceCountryCode,
  listCorridors,
  quoteEcuadorOfframp,
  quoteRemittanceCorridor,
} from '@stellar-whatsapp/ramp-core';
import {
  buildQuoteCardUiSpec,
  buildReceiptCardUiSpec,
  buildTransferTimelineUiSpec,
  MCP_APP_HTML_MIME_TYPE,
  renderUiSpecToMcpAppHtml,
} from '@stellar-whatsapp/ui/mcp-app-html';
import type {
  ReceiptCardStatus,
  TransferTimelineStep,
  UiSpec,
} from '@stellar-whatsapp/ui/json-render';
import { getStellarNetworkContracts, type StellarNetwork } from '@stellar-whatsapp/wallet-stellar';
import { resolveLiveCustomerBalances } from './balances';
import type { CatalogProviderConfig } from './catalog';

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder('utf-8', { fatal: false });
const DEFAULT_STASH_CHUNK_LIMIT = 16_384;
const MAX_STASH_CHUNK_LIMIT = 30_000;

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

export interface McpResourceReadContext {
  readonly store: HarnessStore;
  readonly workspaceId: string;
  readonly actorId: string;
  readonly scope: HarnessScope;
  readonly stellarNetwork?: StellarNetwork;
  readonly sorobanRpcUrl?: string;
  readonly horizonUrl?: string;
  readonly providers?: CatalogProviderConfig;
  readonly fetchImpl?: typeof fetch;
}

export const MCP_STATIC_RESOURCES: readonly McpResourceDescriptor[] = [
  {
    uri: 'pasillo://corridors',
    name: 'Remittance Corridors',
    description:
      'Supported LATAM remittance corridors, payout rails, banks/wallets, and fee tiers.',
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
    uri: 'pasillo://beneficiaries',
    name: 'Saved Beneficiaries',
    description: 'D1-backed saved remittance beneficiaries for the authenticated caller.',
    mimeType: 'application/json',
  },
  {
    uri: 'ui://pasillo/quote-card',
    name: 'Remittance Quote Card',
    description:
      'Interactive MCP App HTML quote card showing send amount, fee, FX rate, and receive amount.',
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
];

export const MCP_RESOURCE_TEMPLATES: readonly McpResourceTemplateDescriptor[] = [
  {
    uriTemplate: 'pasillo://stash/{stashId}',
    name: 'Stashed Tool Output',
    description:
      'Retrieve chunked >32 KB tool responses persisted in D1. Supports ?offset=<bytes>&limit=<bytes>.',
    mimeType: 'application/json',
  },
  {
    uriTemplate:
      'ui://pasillo/quote-card{?sendAmountCents,sendCurrency,corridor,recipientName,bankName,locale}',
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
    uriTemplate: 'ui://pasillo/transfer-tracker{?settlementId,referenceCode,locale}',
    name: 'Transfer Status Tracker (Parameterized)',
    description: 'Render an HTML TransferTimeline for a specific settlement ID or reference code.',
    mimeType: MCP_APP_HTML_MIME_TYPE,
  },
  {
    uriTemplate: 'ui://pasillo/approval-preview{?approvalId,locale}',
    name: 'Approval Preview (Parameterized)',
    description: 'Render an HTML ApprovalPreview for a specific pending approval ID.',
    mimeType: MCP_APP_HTML_MIME_TYPE,
  },
];

export const MCP_PROMPTS: readonly McpPromptDescriptor[] = [
  {
    name: 'send_remittance',
    description:
      'Guide a safe, policy-checked remittance flow from quote and simulation to passkey HITL staging.',
    arguments: [
      {
        name: 'recipientName',
        description: 'Recipient full name or saved beneficiary alias.',
        required: true,
      },
      { name: 'amount', description: 'Send amount in major units (e.g. 100.00).', required: true },
      {
        name: 'countryCode',
        description: '2-letter ISO destination country (default EC).',
        required: false,
      },
      {
        name: 'currency',
        description: 'Source fiat currency USD or EUR (default USD).',
        required: false,
      },
      {
        name: 'bankName',
        description: 'Optional destination bank or wallet partner.',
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
    name: 'send_topup',
    description: 'Auto-detect mobile carrier and stage an airtime/data top-up for HITL sign-off.',
    arguments: [
      {
        name: 'phoneNumber',
        description: 'Recipient mobile number in E.164 format.',
        required: true,
      },
      { name: 'amount', description: 'Top-up amount in major units (e.g. 10.00).', required: true },
      { name: 'countryCode', description: 'Optional 2-letter ISO country code.', required: false },
    ],
  },
  {
    name: 'pay_bill',
    description: 'Discover supported utility billers and stage a bill payment for HITL sign-off.',
    arguments: [
      {
        name: 'countryCode',
        description: '2-letter ISO country code (e.g. EC, MX).',
        required: true,
      },
      {
        name: 'billerQuery',
        description: 'Optional utility keyword (e.g. CFE, CNEL, agua, luz).',
        required: false,
      },
      {
        name: 'accountReference',
        description: 'Optional customer contract or meter reference.',
        required: false,
      },
      { name: 'amount', description: 'Optional bill amount in major units.', required: false },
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
      'Configure a bounded Soroban OZ v0.8.0 session key delegation with per-tx and daily caps.',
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

function mapReceiptStatus(status: string): ReceiptCardStatus {
  const lower = status.toLowerCase();
  if (lower === 'paid' || lower === 'confirmed' || lower === 'completed') return 'paid';
  if (lower === 'failed' || lower === 'rejected' || lower === 'cancelled') return 'failed';
  if (lower === 'processing' || lower === 'wallet_submitted' || lower === 'bank_payout_pending') {
    return 'processing';
  }
  return 'pending';
}

function buildSteps(settlement: RemittanceSettlementRecord): TransferTimelineStep[] {
  const status = mapReceiptStatus(settlement.status);
  return [
    {
      id: 'staged',
      label: 'Quote locked & staged',
      status: 'completed',
      timestamp: settlement.createdAt,
      detail: `${formatMoney(settlement.sendAmountCents, settlement.sendCurrency)} via ${settlement.corridor}`,
    },
    {
      id: 'settled_onchain',
      label: 'Passkey signed & settled',
      status:
        settlement.walletTxHash || status === 'paid' || status === 'processing'
          ? 'completed'
          : status === 'failed'
            ? 'failed'
            : 'active',
      ...(settlement.walletTxHash
        ? { detail: `Tx ${settlement.walletTxHash.slice(0, 12)}...` }
        : {}),
    },
    {
      id: 'delivered',
      label: 'Recipient payout',
      status:
        status === 'paid'
          ? 'completed'
          : status === 'failed'
            ? 'failed'
            : status === 'processing'
              ? 'active'
              : 'pending',
      ...(status === 'paid' ? { timestamp: settlement.updatedAt } : {}),
    },
  ];
}

function sliceUtf8Chunk(
  bytes: Uint8Array,
  offset: number,
  limit: number
): { readonly chunk: string; readonly nextOffset: number | null; readonly endOffset: number } {
  const safeOffset = Math.min(bytes.byteLength, Math.max(0, offset));
  let end = Math.min(bytes.byteLength, safeOffset + limit);

  // Back up before any incomplete multi-byte UTF-8 continuation sequence at the cut boundary.
  if (end < bytes.byteLength) {
    let steps = 0;
    while (end > safeOffset && steps < 4 && ((bytes[end] ?? 0) & 0xc0) === 0x80) {
      end -= 1;
      steps += 1;
    }
    if (end === safeOffset) {
      end = Math.min(bytes.byteLength, safeOffset + limit);
    }
  }

  const chunk = TEXT_DECODER.decode(bytes.subarray(safeOffset, end));
  return {
    chunk,
    endOffset: end,
    nextOffset: end < bytes.byteLength ? end : null,
  };
}

export async function readMcpResource(
  rawUri: string,
  ctx: McpResourceReadContext
): Promise<McpResourceContent> {
  let parsed: URL;
  try {
    parsed = new URL(rawUri);
  } catch {
    throw new Error(`RESOURCE_NOT_FOUND: Malformed resource URI "${rawUri}".`);
  }

  const baseUri = `${parsed.protocol}//${parsed.host}${parsed.pathname}`.replace(/\/+$/, '');
  const locale = parsed.searchParams.get('locale')?.trim() || 'en';

  if (baseUri === 'pasillo://corridors') {
    const corridors = listCorridors();
    return {
      uri: rawUri,
      mimeType: 'application/json',
      text: JSON.stringify({ corridors, count: corridors.length }),
    };
  }

  if (baseUri === 'pasillo://wallet/balance') {
    const live = await resolveLiveCustomerBalances({
      store: ctx.store,
      workspaceId: ctx.workspaceId,
      actorId: ctx.actorId,
      scope: ctx.scope,
      stellarNetwork: ctx.stellarNetwork,
      sorobanRpcUrl: ctx.sorobanRpcUrl,
      horizonUrl: ctx.horizonUrl,
      arcRpcUrl: ctx.providers?.arcRpcUrl,
      goldskyEdgeApiKey: ctx.providers?.goldskyEdgeApiKey,
      fetchImpl: ctx.fetchImpl,
    });
    return {
      uri: rawUri,
      mimeType: 'application/json',
      text: JSON.stringify({
        walletLinked: live.walletLinked,
        totalUsdCents: live.totalUsdCents,
        totalEurCents: live.totalEurCents,
        currencies: live.currencies,
        balances: live.balances,
        updatedAt: live.updatedAt,
      }),
    };
  }

  if (baseUri === 'pasillo://beneficiaries') {
    const beneficiaries = await ctx.store.listBeneficiaries(ctx.actorId, ctx.workspaceId);
    return {
      uri: rawUri,
      mimeType: 'application/json',
      text: JSON.stringify({ beneficiaries, count: beneficiaries.length }),
    };
  }

  if (parsed.protocol === 'pasillo:' && parsed.host === 'stash') {
    const stashId = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
    if (!stashId) {
      throw new Error('RESOURCE_NOT_FOUND: Missing stashId in pasillo://stash/{stashId}.');
    }
    const stash = await ctx.store.getMcpStash(stashId, ctx.workspaceId);
    if (!stash) {
      throw new Error(`RESOURCE_NOT_FOUND: Stash "${stashId}" not found in workspace.`);
    }
    if (stash.expiresAt < new Date().toISOString()) {
      throw new Error(`RESOURCE_NOT_FOUND: Stash "${stashId}" has expired.`);
    }
    const offsetRaw = Number.parseInt(parsed.searchParams.get('offset') ?? '0', 10);
    const limitRaw = Number.parseInt(
      parsed.searchParams.get('limit') ?? String(DEFAULT_STASH_CHUNK_LIMIT),
      10
    );
    const offset = Number.isFinite(offsetRaw) && offsetRaw >= 0 ? offsetRaw : 0;
    const limit =
      Number.isFinite(limitRaw) && limitRaw > 0
        ? Math.min(MAX_STASH_CHUNK_LIMIT, limitRaw)
        : DEFAULT_STASH_CHUNK_LIMIT;

    const fullBytes = TEXT_ENCODER.encode(stash.payloadText);
    const sliced = sliceUtf8Chunk(fullBytes, offset, limit);
    return {
      uri: rawUri,
      mimeType: 'application/json',
      text: JSON.stringify({
        stashId: stash.stashId,
        toolName: stash.toolName,
        contentType: stash.contentType,
        totalBytes: fullBytes.byteLength,
        offset,
        limit,
        endOffset: sliced.endOffset,
        nextOffset: sliced.nextOffset,
        hasMore: sliced.nextOffset !== null,
        chunk: sliced.chunk,
      }),
    };
  }

  if (baseUri === 'ui://pasillo/quote-card') {
    const sendAmountRaw = Number.parseInt(
      parsed.searchParams.get('sendAmountCents') ?? '10000',
      10
    );
    const sendAmountCents =
      Number.isFinite(sendAmountRaw) && sendAmountRaw >= 100
        ? Math.min(500_000, sendAmountRaw)
        : 10_000;
    const sendCurrency =
      parsed.searchParams.get('sendCurrency')?.toUpperCase() === 'EUR' ? 'EUR' : 'USD';
    const corridorParam = parsed.searchParams.get('corridor')?.trim().toUpperCase();
    const countryPart = corridorParam?.split('-').pop() ?? 'EC';
    const recipientName = parsed.searchParams.get('recipientName')?.trim() || undefined;
    const bankName = parsed.searchParams.get('bankName')?.trim() || undefined;

    let quoteId: string;
    let corridor: string;
    let deliveryRail = 'bank_deposit';
    let feeCents: number;
    let fxRate: string;
    let receiveAmountCents: number;
    let receiveCurrency: string;
    let expiresAt: string;

    if (
      isRemittanceCountryCode(countryPart) &&
      countryPart !== 'EC' &&
      CORRIDOR_CATALOG[countryPart].receiveCurrency === sendCurrency
    ) {
      const q = quoteRemittanceCorridor({
        sendAmountCents,
        sendCurrency,
        destinationCountry: countryPart,
      });
      quoteId = q.quoteId;
      corridor = q.corridor;
      deliveryRail = q.deliveryRail;
      feeCents = q.feeCents;
      fxRate = q.fxRate;
      receiveAmountCents = q.receiveAmountCents;
      receiveCurrency = q.receiveCurrency;
      expiresAt = q.expiresAt;
    } else {
      const q = quoteEcuadorOfframp({ sendAmountCents, sendCurrency });
      quoteId = q.quoteId;
      corridor = q.corridor;
      feeCents = q.feeCents;
      fxRate = q.fxRate;
      receiveAmountCents = q.receiveAmountCents;
      receiveCurrency = q.receiveCurrency;
      expiresAt = q.expiresAt;
    }

    const spec = buildQuoteCardUiSpec({
      quoteId,
      corridor,
      deliveryRail,
      sendDisplay: formatMoney(sendAmountCents, sendCurrency),
      feeDisplay: formatMoney(feeCents, sendCurrency),
      fxRateDisplay: `1 ${sendCurrency} = ${fxRate} ${receiveCurrency}`,
      receiveDisplay: formatMoney(receiveAmountCents, receiveCurrency),
      expiresAt,
      ...(recipientName ? { recipientName } : {}),
      ...(bankName ? { bankOrPartner: bankName } : {}),
    });

    return {
      uri: rawUri,
      mimeType: MCP_APP_HTML_MIME_TYPE,
      text: renderUiSpecToMcpAppHtml(spec, { locale }),
    };
  }

  if (baseUri === 'ui://pasillo/receipt') {
    const referenceCode = parsed.searchParams.get('referenceCode')?.trim();
    const settlementId = parsed.searchParams.get('settlementId')?.trim();

    let settlement: RemittanceSettlementRecord | null = null;
    if (referenceCode) {
      const found = await ctx.store.getRemittanceSettlementByReference(referenceCode);
      if (found && found.workspaceId === ctx.workspaceId) settlement = found;
    } else if (settlementId) {
      const found = await ctx.store.getRemittanceSettlement(settlementId);
      if (found && found.workspaceId === ctx.workspaceId) settlement = found;
    } else {
      const latest = await ctx.store.listRemittanceSettlements(ctx.actorId, 1);
      if (latest[0] && latest[0].workspaceId === ctx.workspaceId) settlement = latest[0];
    }

    let spec: UiSpec;
    if (settlement) {
      const [beneficiary, referral] = await Promise.all([
        settlement.beneficiaryId
          ? ctx.store.getBeneficiary(settlement.beneficiaryId)
          : Promise.resolve(null),
        ctx.store.getOrCreateReferralCode(ctx.workspaceId, ctx.actorId),
      ]);
      const net = getStellarNetworkContracts(ctx.stellarNetwork ?? 'stellar-testnet');
      spec = buildReceiptCardUiSpec({
        referenceCode: settlement.referenceCode,
        status: mapReceiptStatus(settlement.status),
        recipientName:
          beneficiary?.fullName ??
          (typeof settlement.metadata['recipientName'] === 'string'
            ? settlement.metadata['recipientName']
            : 'Recipient'),
        destinationDisplay:
          beneficiary?.bankName ?? `${settlement.corridor} · ${settlement.deliveryRail}`,
        sendDisplay: formatMoney(settlement.sendAmountCents, settlement.sendCurrency),
        feeDisplay: formatMoney(settlement.feeCents, settlement.sendCurrency),
        fxRateDisplay: `1 ${settlement.sendCurrency} = ${settlement.fxRate} ${settlement.receiveCurrency}`,
        receiveDisplay: formatMoney(settlement.receiveAmountCents, settlement.receiveCurrency),
        settledAt: settlement.updatedAt,
        referralCode: referral.referralCode,
        ...(settlement.walletTxHash
          ? { explorerUrl: `${net.explorerTxBaseUrl}${settlement.walletTxHash}` }
          : {}),
      });
    } else {
      spec = {
        version: '1.0',
        title: 'Pasillo Receipt',
        blocks: [
          {
            type: 'AlertBanner',
            tone: 'info',
            title: 'No receipt found',
            body: 'No remittance settlement matched this request yet.',
          },
        ],
      };
    }

    return {
      uri: rawUri,
      mimeType: MCP_APP_HTML_MIME_TYPE,
      text: renderUiSpecToMcpAppHtml(spec, { locale }),
    };
  }

  if (baseUri === 'ui://pasillo/transfer-tracker') {
    const settlementId = parsed.searchParams.get('settlementId')?.trim();
    const referenceCode = parsed.searchParams.get('referenceCode')?.trim();

    let settlement: RemittanceSettlementRecord | null = null;
    if (settlementId) {
      const found = await ctx.store.getRemittanceSettlement(settlementId);
      if (found && found.workspaceId === ctx.workspaceId) settlement = found;
    } else if (referenceCode) {
      const found = await ctx.store.getRemittanceSettlementByReference(referenceCode);
      if (found && found.workspaceId === ctx.workspaceId) settlement = found;
    } else {
      const latest = await ctx.store.listRemittanceSettlements(ctx.actorId, 1);
      if (latest[0] && latest[0].workspaceId === ctx.workspaceId) settlement = latest[0];
    }

    const spec: UiSpec = settlement
      ? buildTransferTimelineUiSpec({
          transferId: settlement.settlementId,
          title: `Transfer ${settlement.referenceCode} · ${settlement.corridor}`,
          steps: buildSteps(settlement),
        })
      : {
          version: '1.0',
          title: 'Transfer Tracker',
          blocks: [
            {
              type: 'AlertBanner',
              tone: 'info',
              title: 'No active transfers',
              body: 'Stage and approve a transfer to track settlement milestones live.',
            },
          ],
        };

    return {
      uri: rawUri,
      mimeType: MCP_APP_HTML_MIME_TYPE,
      text: renderUiSpecToMcpAppHtml(spec, { locale }),
    };
  }

  if (baseUri === 'ui://pasillo/approval-preview') {
    const approvalId = parsed.searchParams.get('approvalId')?.trim();
    let approval = approvalId ? await ctx.store.getPendingApproval(approvalId) : null;
    if (approval && approval.workspaceId !== ctx.workspaceId) {
      approval = null;
    }
    if (!approval && !approvalId) {
      const pending = await ctx.store.listPendingApprovals(ctx.workspaceId, 'pending');
      approval = pending[0] ?? null;
    }

    const spec: UiSpec = approval
      ? {
          version: '1.0',
          title: 'Approval Preview',
          subtitle: `Pending human sign-off · ${approval.id}`,
          blocks: [
            {
              type: 'ApprovalPreview',
              approvalId: approval.id,
              actionType: approval.actionType,
              summary: approval.summary,
              amountDisplay: formatMoney(approval.amountCents, approval.currency),
              status: approval.status,
              sourceChannel: approval.sourceChannel,
            },
          ],
        }
      : {
          version: '1.0',
          title: 'Approval Preview',
          blocks: [
            {
              type: 'AlertBanner',
              tone: 'info',
              title: 'No pending approvals',
              body: 'There are currently no pending approvals awaiting sign-off.',
            },
          ],
        };

    return {
      uri: rawUri,
      mimeType: MCP_APP_HTML_MIME_TYPE,
      text: renderUiSpecToMcpAppHtml(spec, { locale }),
    };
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

  const args: Record<string, string> = {};
  for (const argDef of descriptor.arguments) {
    const val = rawArgs[argDef.name];
    const str = typeof val === 'string' ? val.trim() : typeof val === 'number' ? String(val) : '';
    if (argDef.required && !str) {
      throw new Error(
        `INVALID_PROMPT_ARGS: Missing required argument "${argDef.name}" for prompt "${name}".`
      );
    }
    if (str) {
      args[argDef.name] = str;
    }
  }

  switch (name) {
    case 'send_remittance': {
      const country = (args['countryCode'] ?? 'EC').toUpperCase();
      const currency = (args['currency'] ?? 'USD').toUpperCase();
      const bankNote = args['bankName'] ? ` at ${args['bankName']}` : '';
      return {
        description: descriptor.description,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `Prepare a safe remittance of ${args['amount']} ${currency} to ${args['recipientName']}${bankNote} (${country}).`,
                '1. Use execute_read to call wallet.list_beneficiaries, wallet.get_fiat_balance, and wallet.simulate_remittance in one Promise.all batch.',
                '2. Verify policyAllowed, kycRequired, and balanceSufficient. If KYC is required, tell the user and offer wallet.start_kyc.',
                '3. Once confirmed, call execute with wallet.prepare_remittance and present the returned URL-mode passkey elicitation link. Never claim funds moved before human passkey sign-off.',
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
                '1. Use execute_read to check wallet.get_fiat_balance and wallet.quote_stellar_fx.',
                '2. Show the live conversion rate and stage the conversion via execute -> whatsapp.stage_fx_convert for human sign-off.',
              ].join('\n'),
            },
          },
        ],
      };
    }

    case 'send_topup': {
      const countryHint = args['countryCode'] ? ` (${args['countryCode'].toUpperCase()})` : '';
      return {
        description: descriptor.description,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `Send a mobile top-up of ${args['amount']} to ${args['phoneNumber']}${countryHint}.`,
                '1. Use execute_read to call wallet.detect_topup_operator and confirm carrier & valid amount bounds.',
                '2. Stage the top-up via execute -> wallet.stage_topup and share the approval elicitation link for passkey confirmation.',
              ].join('\n'),
            },
          },
        ],
      };
    }

    case 'pay_bill': {
      const country = args['countryCode']!.toUpperCase();
      const queryPart = args['billerQuery'] ? ` matching "${args['billerQuery']}"` : '';
      const refPart = args['accountReference'] ? ` for account ${args['accountReference']}` : '';
      const amtPart = args['amount'] ? ` (${args['amount']})` : '';
      return {
        description: descriptor.description,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `Pay a utility bill in ${country}${queryPart}${refPart}${amtPart}.`,
                '1. Use execute_read to call wallet.list_billers for the country and identify the exact billerId.',
                '2. Confirm subscriber accountReference and amount, then stage via execute -> wallet.stage_bill_payment for human sign-off.',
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
                '2. If status is not approved, call execute -> wallet.start_kyc and present the returned Didit URL elicitation link.',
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
                `Create a bounded Soroban OZ v0.8.0 session key delegation "${args['delegateLabel']}" capped at $${args['maxPerTxUsd']}/tx and $${args['maxDailyUsd']}/day for ${hours} hours.`,
                '1. Use execute_read to inspect existing delegations via wallet.list_session_delegations and policy via wallet.get_spending_policy.',
                '2. Stage the bounded delegation via execute -> wallet.stage_session_delegation and return the passkey approval elicitation URL.',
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
