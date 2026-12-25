import {
  type ApprovalStatus,
  type HarnessStore,
  hashSecretToken,
  type OpsItemStatus,
} from '@stellar-whatsapp/db';
import { type HarnessScope, isWriteOrStagingToolName } from '@stellar-whatsapp/harness';
import {
  formatLocaleMoney,
  formatTemplate,
  getMessages,
  LOCALE_CATALOG,
  resolveLanguageCode,
} from '@stellar-whatsapp/i18n';
import {
  createInMemoryPersonalWalletStore,
  formatExplainedTransactionReply,
  loadPersonalWalletProfile,
  normalizeResponseMode,
  normalizeResponseStyle,
  normalizeStellarPathAsset,
  normalizeWalletLanguage,
  type PersonalWalletMemoryStore,
  resolveContactFromProfile,
  resolveScopedStellarEndpoints,
  resolveStellarNetworkArg,
  saveWalletContactAlias,
  screenStellarCounterparty,
  updatePersonalWalletPreferences,
  type WalletEntityTrust,
} from '@stellar-whatsapp/intelligence';
import type { StellarRavenKnowledgeProvider } from '@stellar-whatsapp/stellar-raven';
import {
  detectHandleAddressChange,
  discoverStellarAnchor,
  explainStellarTransaction,
  getStellarYieldVault,
  listStellarYieldVaults,
  listVerifiedStellarAnchors,
  normalizeSafeAnchorDomain,
  quoteNativeStellarPath,
  resolveStellarHandle,
  type StellarNetwork,
} from '@stellar-whatsapp/wallet-stellar';
import {
  type ChannelAdapterConfig,
  downloadWhatsAppMedia,
  transcribeWhatsAppAudio,
  type WhatsAppAudioConfig,
} from '@stellar-whatsapp/whatsapp';

export interface CodeModeDispatchContext {
  readonly store: HarnessStore;
  readonly workspaceId: string;
  readonly actorId: string;
  readonly scope: HarnessScope;
  readonly channel: string;
  readonly readOnly: boolean;
  readonly adapterConfig?: ChannelAdapterConfig;
  readonly audioConfig?: WhatsAppAudioConfig;
  readonly personalWalletStore?: PersonalWalletMemoryStore;
  readonly stellarNetwork?: StellarNetwork;
  readonly sorobanRpcUrl?: string;
  readonly horizonUrl?: string;
  readonly ravenProvider?: StellarRavenKnowledgeProvider | null;
  readonly ravenToken?: string;
  readonly fetchImpl?: typeof fetch;
}

export interface CodeModeCatalogDescriptor {
  readonly name: string;
  readonly toolset: 'whatsapp' | 'wallet' | 'approvals' | 'memory' | 'session';
  readonly readOnly: boolean;
  readonly description: string;
}

export const API_CODEMODE_CATALOG: readonly CodeModeCatalogDescriptor[] = [
  {
    name: 'whatsapp.list_threads',
    toolset: 'whatsapp',
    readOnly: true,
    description: 'List linked WhatsApp threads and identities for the workspace.',
  },
  {
    name: 'whatsapp.list_items',
    toolset: 'whatsapp',
    readOnly: true,
    description:
      'List workspace WhatsApp payment requests and message drafts with optional status filter.',
  },
  {
    name: 'whatsapp.get_summary',
    toolset: 'whatsapp',
    readOnly: true,
    description:
      'Return aggregate counts and totals for linked WhatsApp threads, items, and pending approvals.',
  },
  {
    name: 'whatsapp.draft_message',
    toolset: 'whatsapp',
    readOnly: false,
    description: 'Create a non-sending WhatsApp message draft item.',
  },
  {
    name: 'whatsapp.stage_transfer',
    toolset: 'whatsapp',
    readOnly: false,
    description: 'Stage a Stellar USDC/XLM payment over WhatsApp as a pending HITL approval.',
  },
  {
    name: 'whatsapp.stage_outbound',
    toolset: 'whatsapp',
    readOnly: false,
    description: 'Stage an outbound WhatsApp Cloud API message as a pending HITL approval.',
  },
  {
    name: 'whatsapp.stage_fx_convert',
    toolset: 'whatsapp',
    readOnly: false,
    description:
      'Stage a multicurrency FX conversion (e.g. USD to EUR/MXN) as a pending HITL approval.',
  },
  {
    name: 'whatsapp.transcribe_audio',
    toolset: 'whatsapp',
    readOnly: true,
    description:
      'Download a Meta WhatsApp audio/voice note by mediaId (SSRF-checked, 4 MB cap) and transcribe it.',
  },
  {
    name: 'whatsapp.stage_voice_reply',
    toolset: 'whatsapp',
    readOnly: false,
    description:
      'Stage an outbound WhatsApp native OGG/Opus PTT voice note reply as a pending HITL approval.',
  },
  {
    name: 'wallet.screen_counterparty',
    toolset: 'wallet',
    readOnly: true,
    description:
      'Screen a Stellar address, handle, or recipient against personal security policy and Stellar Raven risk intelligence.',
  },
  {
    name: 'wallet.explain_activity',
    toolset: 'wallet',
    readOnly: true,
    description:
      'Look up a Stellar transaction hash and return a localized plain-language summary without crypto jargon.',
  },
  {
    name: 'wallet.resolve_handle',
    toolset: 'wallet',
    readOnly: true,
    description:
      'Resolve a Stellar SEP-2 federation handle or Soroban .xlm domain and flag destination changes.',
  },
  {
    name: 'wallet.discover_anchors',
    toolset: 'wallet',
    readOnly: true,
    description:
      'List verified Stellar SEP-24 cash-in/cash-out anchors and optionally inspect a live stellar.toml domain.',
  },
  {
    name: 'wallet.list_savings_vaults',
    toolset: 'wallet',
    readOnly: true,
    description:
      'List pinned Stellar savings vaults (DeFindex, Blend) with estimated APY and active customer positions.',
  },
  {
    name: 'wallet.get_spending_policy',
    toolset: 'wallet',
    readOnly: true,
    description:
      'Read the customer on-chain spending limit policy and personal memory security policy.',
  },
  {
    name: 'wallet.list_guardians',
    toolset: 'wallet',
    readOnly: true,
    description: 'List configured social recovery guardians for the customer passkey wallet.',
  },
  {
    name: 'wallet.list_payment_links',
    toolset: 'wallet',
    readOnly: true,
    description: 'List claimable payment links and payment requests created by the customer.',
  },
  {
    name: 'wallet.list_rate_alerts',
    toolset: 'wallet',
    readOnly: true,
    description: 'List FX rate alerts configured for the customer.',
  },
  {
    name: 'wallet.quote_stellar_fx',
    toolset: 'wallet',
    readOnly: true,
    description:
      'Quote a live Stellar-native DEX path payment for supported Stellar pairs (USDC, XLM, EURC).',
  },
  {
    name: 'wallet.stage_payment_link',
    toolset: 'wallet',
    readOnly: false,
    description: 'Stage a claimable payment link or payment request for Face ID approval.',
  },
  {
    name: 'wallet.stage_spending_limit',
    toolset: 'wallet',
    readOnly: false,
    description: 'Stage an on-chain spending policy update for Face ID approval.',
  },
  {
    name: 'wallet.stage_guardian',
    toolset: 'wallet',
    readOnly: false,
    description: 'Stage adding a social recovery guardian for Face ID approval.',
  },
  {
    name: 'wallet.stage_recovery_request',
    toolset: 'wallet',
    readOnly: false,
    description: 'Stage a timelocked passkey wallet recovery request for HITL approval.',
  },
  {
    name: 'wallet.stage_anchor_cashout',
    toolset: 'wallet',
    readOnly: false,
    description: 'Stage a Stellar SEP-24 anchor cash-out session for Face ID approval.',
  },
  {
    name: 'wallet.stage_savings_deposit',
    toolset: 'wallet',
    readOnly: false,
    description:
      'Stage a deposit into a pinned Stellar savings vault (DeFindex or Blend) for Face ID approval.',
  },
  {
    name: 'wallet.stage_savings_withdraw',
    toolset: 'wallet',
    readOnly: false,
    description: 'Stage a withdrawal from a pinned Stellar savings vault for Face ID approval.',
  },
  {
    name: 'wallet.set_rate_alert',
    toolset: 'wallet',
    readOnly: false,
    description:
      'Save an FX rate alert in the store and persist a summary note in personal wallet memory.',
  },
  {
    name: 'wallet.get_preferences',
    toolset: 'memory',
    readOnly: true,
    description:
      'Read the user personal agent wallet preferences, familiar contacts, and adversary guardrails from Rust memory.',
  },
  {
    name: 'wallet.set_preference',
    toolset: 'memory',
    readOnly: false,
    description:
      'Update personal agent wallet settings (language, locale, voice/text reply mode, tone, display currency, or security guardrails) in Rust memory.',
  },
  {
    name: 'wallet.save_contact',
    toolset: 'memory',
    readOnly: false,
    description:
      'Save or update a familiar recipient alias, address, or watched/blocked entity in Rust memory and graph.',
  },
  {
    name: 'approvals.list_pending',
    toolset: 'approvals',
    readOnly: true,
    description: 'List workspace approvals filtered by status (default pending).',
  },
  {
    name: 'approvals.get_status',
    toolset: 'approvals',
    readOnly: true,
    description: 'Inspect one workspace approval by ID.',
  },
  {
    name: 'approvals.cancel_own',
    toolset: 'approvals',
    readOnly: false,
    description: 'Cancel a non-expired pending approval created by the current actor.',
  },
  {
    name: 'session.context',
    toolset: 'session',
    readOnly: true,
    description: 'Return active workspace, actor, scope, and read-only state.',
  },
  {
    name: 'session.self_test',
    toolset: 'session',
    readOnly: true,
    description: 'Zero-side-effect health check for read-only isolation and store access.',
  },
];

const API_CODEMODE_CATALOG_MAP = new Map<string, CodeModeCatalogDescriptor>(
  API_CODEMODE_CATALOG.map((entry) => [entry.name, entry])
);

export class CodeModeDispatchError extends Error {
  readonly status: 400 | 403 | 404 | 409;
  readonly code: string;

  constructor(message: string, status: 400 | 403 | 404 | 409, code: string) {
    super(message);
    this.name = 'CodeModeDispatchError';
    this.status = status;
    this.code = code;
  }
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function asRequiredString(value: unknown, field: string): string {
  const str = asOptionalString(value);
  if (!str) {
    throw new CodeModeDispatchError(`Missing required field "${field}".`, 400, 'INVALID_ARGS');
  }
  return str;
}

function asOptionalInteger(value: unknown, fallback: number, min = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.round(value));
}

function resolveOptionalPositiveCents(rawCents: unknown, rawAmount: unknown): number | undefined {
  if (typeof rawCents === 'number' && Number.isFinite(rawCents) && rawCents > 0) {
    return Math.max(1, Math.round(rawCents));
  }
  if (typeof rawAmount === 'number' && Number.isFinite(rawAmount) && rawAmount > 0) {
    return Math.max(1, Math.round(rawAmount * 100));
  }
  if (typeof rawAmount === 'string') {
    const parsed = Number.parseFloat(rawAmount.replace(/[,$\s€£]/g, ''));
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.max(1, Math.round(parsed * 100));
    }
  }
  return undefined;
}

function sanitizeFiatCurrency(raw: string | undefined, fallback = 'USD'): string {
  const upper = (raw?.trim() || fallback).toUpperCase();
  if (upper === 'USDC') return 'USD';
  if (upper === 'EURC') return 'EUR';
  return upper;
}

const VALID_OPS_STATUSES = new Set<OpsItemStatus>([
  'draft',
  'open',
  'approved',
  'executed',
  'rejected',
]);

const VALID_APPROVAL_STATUSES = new Set<ApprovalStatus>([
  'pending',
  'approved',
  'rejected',
  'expired',
  'cancelled',
]);

export function searchCodeModeCatalog(input: {
  readonly query: string;
  readonly toolsets?: readonly string[];
  readonly limit?: number;
  readonly readOnly?: boolean;
}): readonly CodeModeCatalogDescriptor[] {
  const q = input.query.trim().toLowerCase();
  const allowedSets = input.toolsets && input.toolsets.length > 0 ? new Set(input.toolsets) : null;
  const limit = Math.min(25, Math.max(1, input.limit ?? 10));

  return API_CODEMODE_CATALOG.filter((entry) => {
    if (input.readOnly && !entry.readOnly) return false;
    if (allowedSets && !allowedSets.has(entry.toolset)) return false;
    if (!q || q === '*') return true;
    return (
      entry.name.toLowerCase().includes(q) ||
      entry.toolset.toLowerCase().includes(q) ||
      entry.description.toLowerCase().includes(q)
    );
  }).slice(0, limit);
}

export async function dispatchCodeModeTool(
  ctx: CodeModeDispatchContext,
  tool: string,
  args: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const normalizedTool = tool.trim();
  if (!normalizedTool) {
    throw new CodeModeDispatchError('Tool name is required.', 400, 'MISSING_TOOL');
  }
  const descriptor = API_CODEMODE_CATALOG_MAP.get(normalizedTool);
  if (
    ctx.readOnly &&
    (isWriteOrStagingToolName(normalizedTool) || (descriptor && !descriptor.readOnly))
  ) {
    throw new CodeModeDispatchError(
      `Tool "${normalizedTool}" is a write operation and is blocked in read-only mode.`,
      403,
      'READ_ONLY_BLOCKED'
    );
  }

  const defaultStellarNetwork: StellarNetwork = ctx.stellarNetwork ?? 'stellar-testnet';

  async function loadWalletLocaleAndProfile() {
    const walletStore = ctx.personalWalletStore ?? createInMemoryPersonalWalletStore(ctx.actorId);
    const [profile, wallet] = await Promise.all([
      loadPersonalWalletProfile(walletStore),
      ctx.store.getCustomerWallet(ctx.actorId),
    ]);
    const activeLang = resolveLanguageCode(
      asOptionalString(args.locale) ?? profile?.language ?? profile?.locale ?? wallet?.locale,
      'en'
    );
    return { walletStore, profile, wallet, activeLang };
  }

  switch (normalizedTool) {
    case 'whatsapp.list_threads': {
      const threads = await ctx.store.listChannelIdentities(ctx.workspaceId);
      return { threads, count: threads.length };
    }

    case 'whatsapp.list_items': {
      const rawStatus = asOptionalString(args.status);
      const status =
        rawStatus && VALID_OPS_STATUSES.has(rawStatus as OpsItemStatus)
          ? (rawStatus as OpsItemStatus)
          : undefined;
      const items = await ctx.store.listOpsItems(ctx.workspaceId, status);
      return { items, count: items.length };
    }

    case 'whatsapp.get_summary': {
      const [workspace, threads, items, pending] = await Promise.all([
        ctx.store.getWorkspace(ctx.workspaceId),
        ctx.store.listChannelIdentities(ctx.workspaceId),
        ctx.store.listOpsItems(ctx.workspaceId),
        ctx.store.listPendingApprovals(ctx.workspaceId, 'pending'),
      ]);
      const totalAmountCents = items.reduce((sum, item) => sum + item.amountCents, 0);
      return {
        workspaceId: ctx.workspaceId,
        workspaceName: workspace?.name ?? ctx.workspaceId,
        currency: workspace?.currency ?? 'USD',
        linkedWhatsAppCount: threads.length,
        itemCount: items.length,
        openCount: items.filter((item) => item.status === 'open').length,
        draftCount: items.filter((item) => item.status === 'draft').length,
        pendingApprovalsCount: pending.length,
        totalAmountCents,
      };
    }

    case 'whatsapp.draft_message': {
      const title = asRequiredString(args.title, 'title');
      const recipientWaId = asOptionalString(args.recipientWaId);
      const body = asOptionalString(args.body);
      const counterparty = asOptionalString(args.counterparty) ?? recipientWaId ?? null;
      const amountCents = asOptionalInteger(args.amountCents, 0, 0);
      const currency = asOptionalString(args.currency) ?? 'USD';
      const item = await ctx.store.createOpsItem({
        workspaceId: ctx.workspaceId,
        createdByUserId: ctx.actorId,
        kind: 'whatsapp_draft',
        title,
        counterparty,
        amountCents,
        currency,
        status: 'draft',
        metadata: {
          channel: 'whatsapp',
          ...(recipientWaId ? { recipientWaId } : {}),
          ...(body ? { body } : {}),
        },
      });
      await ctx.store.recordAuditEvent({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        category: 'whatsapp',
        action: 'whatsapp.draft_message',
        targetType: 'ops_item',
        targetId: item.id,
        metadata: { channel: ctx.channel, ...(recipientWaId ? { recipientWaId } : {}) },
      });
      return { item };
    }

    case 'whatsapp.stage_transfer': {
      const counterparty = asRequiredString(args.counterparty, 'counterparty');
      const amountCents = asOptionalInteger(args.amountCents, 0, 0);
      if (amountCents < 1) {
        throw new CodeModeDispatchError(
          'amountCents must be a positive integer.',
          400,
          'INVALID_AMOUNT'
        );
      }
      const currency = asOptionalString(args.currency) ?? 'USD';
      const asset = (asOptionalString(args.asset) ?? 'USDC').toUpperCase();
      const network = asOptionalString(args.network) ?? 'stellar-testnet';
      const recipientWaId = asOptionalString(args.recipientWaId);
      const destinationAddress = asOptionalString(args.destinationAddress);
      const memo = asOptionalString(args.memo);
      const reference = asOptionalString(args.reference);
      const summary =
        asOptionalString(args.summary) ??
        `Send $${(amountCents / 100).toFixed(2)} ${currency} (${asset} on ${network}) to ${counterparty} via WhatsApp`;

      const approval = await ctx.store.stageApproval({
        workspaceId: ctx.workspaceId,
        createdByUserId: ctx.actorId,
        actionType: 'whatsapp.execute_transfer',
        summary,
        amountCents,
        currency,
        payload: {
          counterparty,
          asset,
          network,
          ...(recipientWaId ? { recipientWaId } : {}),
          ...(destinationAddress ? { destinationAddress } : {}),
          ...(memo ? { memo } : {}),
          ...(reference ? { reference } : {}),
        },
        sourceChannel: ctx.channel,
      });
      await ctx.store.recordAuditEvent({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        category: 'approval',
        action: 'whatsapp.stage_transfer',
        targetType: 'pending_approval',
        targetId: approval.id,
        metadata: { amountCents, counterparty, asset, network, channel: ctx.channel },
      });
      return { approval };
    }

    case 'whatsapp.stage_outbound': {
      const recipientWaId = asRequiredString(args.recipientWaId, 'recipientWaId');
      const body = asRequiredString(args.body, 'body');
      const summary =
        asOptionalString(args.summary) ??
        `Send WhatsApp message to ${recipientWaId}: "${body.slice(0, 80)}"`;

      const approval = await ctx.store.stageApproval({
        workspaceId: ctx.workspaceId,
        createdByUserId: ctx.actorId,
        actionType: 'whatsapp.send_message',
        summary,
        amountCents: 0,
        currency: 'USD',
        payload: { recipientWaId, body, channel: 'whatsapp' },
        sourceChannel: ctx.channel,
      });
      await ctx.store.recordAuditEvent({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        category: 'approval',
        action: 'whatsapp.stage_outbound',
        targetType: 'pending_approval',
        targetId: approval.id,
        metadata: { recipientWaId, channel: ctx.channel },
      });
      return { approval };
    }

    case 'whatsapp.stage_fx_convert': {
      const amountCents = asOptionalInteger(args.amountCents, 0, 0);
      if (amountCents < 1) {
        throw new CodeModeDispatchError(
          'amountCents must be a positive integer.',
          400,
          'INVALID_AMOUNT'
        );
      }
      const fromCurrency = (asOptionalString(args.fromCurrency) ?? 'USD').toUpperCase();
      const toCurrency = (
        asOptionalString(args.toCurrency) ?? (fromCurrency === 'USD' ? 'EUR' : 'USD')
      ).toUpperCase();
      const direction: 'stellar_to_arc_fx' | 'arc_fx_to_stellar' =
        fromCurrency === 'USD' ? 'stellar_to_arc_fx' : 'arc_fx_to_stellar';
      const summary =
        asOptionalString(args.summary) ??
        `Convert $${(amountCents / 100).toFixed(2)} ${fromCurrency} (${fromCurrency} -> ${toCurrency})`;

      const approval = await ctx.store.stageApproval({
        workspaceId: ctx.workspaceId,
        createdByUserId: ctx.actorId,
        actionType: 'multicurrency_fx_convert',
        summary,
        amountCents,
        currency: fromCurrency,
        payload: {
          kind: 'multicurrency_fx_convert',
          fromCurrency,
          toCurrency,
          amountCents,
          direction,
        },
        sourceChannel: ctx.channel,
      });
      await ctx.store.recordAuditEvent({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        category: 'approval',
        action: 'whatsapp.stage_fx_convert',
        targetType: 'pending_approval',
        targetId: approval.id,
        metadata: { amountCents, fromCurrency, toCurrency, direction, channel: ctx.channel },
      });
      return { approval };
    }

    case 'whatsapp.transcribe_audio': {
      const mediaId = asRequiredString(args.mediaId, 'mediaId');
      const languageHint = asOptionalString(args.languageHint);
      const accessToken = ctx.adapterConfig?.whatsappAccessToken?.trim();
      if (!accessToken) {
        throw new CodeModeDispatchError(
          'WHATSAPP_ACCESS_TOKEN is not configured for media transcription.',
          400,
          'AUDIO_UNCONFIGURED'
        );
      }
      const downloaded = await downloadWhatsAppMedia({
        mediaId,
        accessToken,
        fetchImpl: ctx.audioConfig?.fetchImpl,
      });
      if (!downloaded.ok) {
        throw new CodeModeDispatchError(downloaded.error, 400, downloaded.reason.toUpperCase());
      }
      const transcribed = await transcribeWhatsAppAudio({
        bytes: downloaded.bytes,
        mimeType: downloaded.mimeType,
        languageHint,
        config: ctx.audioConfig,
      });
      if (!transcribed.ok) {
        throw new CodeModeDispatchError(transcribed.error, 400, transcribed.reason.toUpperCase());
      }
      return {
        mediaId,
        transcript: transcribed.transcript,
        provider: transcribed.provider,
        mimeType: downloaded.mimeType,
        sizeBytes: downloaded.sizeBytes,
      };
    }

    case 'whatsapp.stage_voice_reply': {
      const recipientWaId = asRequiredString(args.recipientWaId, 'recipientWaId');
      const text = asRequiredString(args.text, 'text');
      const locale = asOptionalString(args.locale) ?? 'es';
      const summary =
        asOptionalString(args.summary) ??
        `Send WhatsApp voice note (${locale}) to ${recipientWaId}: "${text.slice(0, 80)}"`;

      const approval = await ctx.store.stageApproval({
        workspaceId: ctx.workspaceId,
        createdByUserId: ctx.actorId,
        actionType: 'whatsapp.send_voice_note',
        summary,
        amountCents: 0,
        currency: 'USD',
        payload: {
          recipientWaId,
          text,
          locale,
          channel: 'whatsapp',
          mediaFormat: 'audio/ogg; codecs=opus',
        },
        sourceChannel: ctx.channel,
      });
      await ctx.store.recordAuditEvent({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        category: 'approval',
        action: 'whatsapp.stage_voice_reply',
        targetType: 'pending_approval',
        targetId: approval.id,
        metadata: { recipientWaId, locale, channel: ctx.channel },
      });
      return { approval };
    }

    case 'wallet.screen_counterparty': {
      const { profile, activeLang } = await loadWalletLocaleAndProfile();
      const network = resolveStellarNetworkArg(args.network, defaultStellarNetwork);
      const address =
        asOptionalString(args.address) ??
        asOptionalString(args.recipientAddress) ??
        asOptionalString(args.destinationAddress);
      const handle = asOptionalString(args.handle);
      const counterparty =
        asOptionalString(args.counterparty) ??
        asOptionalString(args.recipientDisplayName) ??
        asOptionalString(args.recipientName);
      const amountCents = resolveOptionalPositiveCents(args.amountCents, args.amount) ?? 0;
      const currency = sanitizeFiatCurrency(
        asOptionalString(args.currency) ?? profile?.displayCurrency,
        'USD'
      );
      const memo = asOptionalString(args.memo);

      const endpoints = resolveScopedStellarEndpoints({
        network,
        defaultNetwork: defaultStellarNetwork,
        sorobanRpcUrl: ctx.sorobanRpcUrl,
        horizonUrl: ctx.horizonUrl,
      });
      const screened = await screenStellarCounterparty({
        profile,
        address,
        handle,
        counterparty,
        amountCents,
        currency,
        memo,
        locale: activeLang,
        network,
        runRavenWhenNoAddress: true,
        ...endpoints,
        ravenProvider: ctx.ravenProvider,
        ravenToken: ctx.ravenToken,
        fetchImpl: ctx.fetchImpl,
      });
      return { ...screened };
    }

    case 'wallet.explain_activity': {
      const txHash = asRequiredString(args.txHash, 'txHash');
      const { profile, wallet, activeLang } = await loadWalletLocaleAndProfile();
      const network = resolveStellarNetworkArg(args.network, defaultStellarNetwork);
      const accountAddress = asOptionalString(args.accountAddress) ?? wallet?.stellarAddress;

      const endpoints = resolveScopedStellarEndpoints({
        network,
        defaultNetwork: defaultStellarNetwork,
        sorobanRpcUrl: ctx.sorobanRpcUrl,
        horizonUrl: ctx.horizonUrl,
      });
      const explained = await explainStellarTransaction({
        txHash,
        network,
        ...(accountAddress ? { accountAddress } : {}),
        ...endpoints,
        ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
      });
      const formatted = formatExplainedTransactionReply(explained, activeLang, profile);
      return {
        found: explained.found,
        title: formatted.title,
        explanation: formatted.explanation,
        transaction: explained,
      };
    }

    case 'wallet.resolve_handle': {
      const handle = asRequiredString(args.handle, 'handle');
      const { profile, activeLang } = await loadWalletLocaleAndProfile();
      const network = resolveStellarNetworkArg(args.network, defaultStellarNetwork);
      const endpoints = resolveScopedStellarEndpoints({
        network,
        defaultNetwork: defaultStellarNetwork,
        sorobanRpcUrl: ctx.sorobanRpcUrl,
      });
      const resolved = await resolveStellarHandle({
        handle,
        network,
        ...(endpoints.sorobanRpcUrl ? { sorobanRpcUrl: endpoints.sorobanRpcUrl } : {}),
        ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
      });
      const savedContact = profile ? resolveContactFromProfile(profile, handle) : null;
      const msgs = getMessages(activeLang, 'en');
      if (!resolved.ok) {
        return {
          ...resolved,
          savedContact,
          warnings: [],
        };
      }
      const addressChange = detectHandleAddressChange({
        handle: resolved.handle,
        previousAddress: savedContact?.stellarAddress,
        resolvedAddress: resolved.accountId,
      });
      const warnings = addressChange.changed
        ? [formatTemplate(msgs.security.handleChangedWarning, { handle: resolved.handle })]
        : [];
      const summary = addressChange.changed
        ? warnings[0]!
        : formatTemplate(msgs.stellar.handleResolvedSummary, { handle: resolved.handle });
      return {
        ...resolved,
        savedContact,
        addressChange,
        ...(addressChange.warningCode ? { warningCode: addressChange.warningCode } : {}),
        warnings,
        summary,
      };
    }

    case 'wallet.discover_anchors': {
      const requestedNetwork = asOptionalString(args.network)
        ? resolveStellarNetworkArg(args.network, defaultStellarNetwork)
        : undefined;
      const anchors = listVerifiedStellarAnchors(requestedNetwork);
      const domain = asOptionalString(args.domain);
      const discovered = domain
        ? await discoverStellarAnchor({
            domain,
            ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
          })
        : undefined;
      return {
        network: requestedNetwork ?? defaultStellarNetwork,
        anchors,
        count: anchors.length,
        ...(discovered ? { discovered } : {}),
      };
    }

    case 'wallet.list_savings_vaults': {
      const network = resolveStellarNetworkArg(args.network, defaultStellarNetwork);
      const vaults = listStellarYieldVaults(network);
      const positions = await ctx.store.listYieldPositions(ctx.actorId);
      return {
        network,
        vaults,
        positions,
        count: vaults.length,
      };
    }

    case 'wallet.get_spending_policy': {
      const { profile, wallet } = await loadWalletLocaleAndProfile();
      return {
        customerId: ctx.actorId,
        walletFound: Boolean(wallet),
        onchainPolicy: wallet?.onchainPolicy ?? {},
        personalSecurity: profile?.security ?? null,
      };
    }

    case 'wallet.list_guardians': {
      const guardians = await ctx.store.listWalletGuardians(ctx.actorId);
      return {
        customerId: ctx.actorId,
        guardians,
        count: guardians.length,
      };
    }

    case 'wallet.list_payment_links': {
      const limit = Math.min(50, asOptionalInteger(args.limit, 20, 1));
      const links = await ctx.store.listClaimablePaymentLinks(ctx.actorId, limit);
      return {
        customerId: ctx.actorId,
        links,
        count: links.length,
      };
    }

    case 'wallet.list_rate_alerts': {
      const statusRaw = asOptionalString(args.status);
      const status =
        statusRaw === 'active' ||
        statusRaw === 'triggered' ||
        statusRaw === 'paused' ||
        statusRaw === 'cancelled'
          ? statusRaw
          : undefined;
      const baseCurrency = asOptionalString(args.baseCurrency)?.toUpperCase();
      const quoteCurrency = asOptionalString(args.quoteCurrency)?.toUpperCase();
      const alerts = await ctx.store.listFxRateAlerts({
        customerId: ctx.actorId,
        ...(status ? { status } : {}),
        ...(baseCurrency ? { baseCurrency } : {}),
        ...(quoteCurrency ? { quoteCurrency } : {}),
      });
      return {
        customerId: ctx.actorId,
        alerts,
        count: alerts.length,
      };
    }

    case 'wallet.quote_stellar_fx': {
      const network = resolveStellarNetworkArg(args.network, defaultStellarNetwork);
      const sourceAsset = normalizeStellarPathAsset(args.sourceAsset) ?? 'USDC';
      const destinationAsset =
        normalizeStellarPathAsset(args.destinationAsset) ??
        (sourceAsset === 'USDC' ? 'EURC' : 'USDC');
      let sourceAmount = '100.00';
      if (typeof args.sourceAmount === 'string' && args.sourceAmount.trim()) {
        sourceAmount = args.sourceAmount.trim();
      } else if (
        typeof args.sourceAmount === 'number' &&
        Number.isFinite(args.sourceAmount) &&
        args.sourceAmount > 0
      ) {
        sourceAmount = args.sourceAmount.toFixed(2);
      } else {
        const amountCents = resolveOptionalPositiveCents(args.amountCents, args.amount);
        if (amountCents !== undefined) {
          sourceAmount = (amountCents / 100).toFixed(2);
        }
      }
      const endpoints = resolveScopedStellarEndpoints({
        network,
        defaultNetwork: defaultStellarNetwork,
        horizonUrl: ctx.horizonUrl,
      });
      const quote = await quoteNativeStellarPath({
        network,
        sourceAsset,
        destinationAsset,
        sourceAmount,
        ...(endpoints.horizonUrl ? { horizonUrl: endpoints.horizonUrl } : {}),
        ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
      });
      return { quote };
    }

    case 'wallet.stage_payment_link': {
      const { profile, activeLang } = await loadWalletLocaleAndProfile();
      const msgs = getMessages(activeLang, 'en');
      const kind = args.kind === 'payment_request' ? 'payment_request' : 'claimable_link';
      const amountCents = resolveOptionalPositiveCents(args.amountCents, args.amount) ?? 2_500;
      const linkCurrency = sanitizeFiatCurrency(
        asOptionalString(args.currency) ?? profile?.displayCurrency,
        'USD'
      );
      const recipientName =
        asOptionalString(args.recipientName) ?? asOptionalString(args.recipientDisplayName);
      const expiresInHours = Math.min(720, asOptionalInteger(args.expiresInHours, 72, 1));
      const expiresAt = new Date(Date.now() + expiresInHours * 3_600_000).toISOString();
      const rawClaimCode = crypto.randomUUID().replace(/-/g, '');
      const claimCodeHash = await hashSecretToken(rawClaimCode, 'pasillo:claim-link:v1');

      const paymentLink = await ctx.store.saveClaimablePaymentLink({
        workspaceId: ctx.workspaceId,
        senderCustomerId: ctx.actorId,
        kind,
        claimCodeHash,
        recipientHint: recipientName ?? null,
        assetCode: linkCurrency === 'EUR' ? 'EURC' : 'USDC',
        amountCents,
        currency: linkCurrency,
        status: 'staged',
        expiresAt,
      });

      const formattedAmount = formatLocaleMoney(
        amountCents,
        linkCurrency,
        LOCALE_CATALOG[activeLang].defaultLocale
      );
      const summary = recipientName
        ? `${msgs.approval.claimLinkHeading}: ${formattedAmount} (${recipientName})`
        : `${msgs.approval.claimLinkHeading}: ${formattedAmount}`;

      const approval = await ctx.store.stageApproval({
        workspaceId: ctx.workspaceId,
        createdByUserId: ctx.actorId,
        actionType: 'wallet.claimable_payment_link',
        summary,
        amountCents,
        currency: linkCurrency,
        payload: {
          kind,
          paymentLinkId: paymentLink.id,
          customerId: ctx.actorId,
          amountCents,
          currency: linkCurrency,
          ...(recipientName ? { recipientName } : {}),
          expiresAt,
        },
        sourceChannel: ctx.channel,
      });
      await ctx.store.recordAuditEvent({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        category: 'approval',
        action: 'wallet.stage_payment_link',
        targetType: 'pending_approval',
        targetId: approval.id,
        metadata: {
          channel: ctx.channel,
          paymentLinkId: paymentLink.id,
          kind,
          amountCents,
          currency: linkCurrency,
        },
      });
      return { approval, paymentLink };
    }

    case 'wallet.stage_spending_limit': {
      const { profile, activeLang } = await loadWalletLocaleAndProfile();
      const msgs = getMessages(activeLang, 'en');
      const dailyLimitCents = resolveOptionalPositiveCents(args.dailyLimitCents, args.dailyLimit);
      const singleTxLimitCents = resolveOptionalPositiveCents(
        args.singleTxLimitCents,
        args.singleTxLimit
      );
      if (dailyLimitCents === undefined && singleTxLimitCents === undefined) {
        throw new CodeModeDispatchError(
          'dailyLimitCents or singleTxLimitCents must be a positive amount.',
          400,
          'INVALID_ARGS'
        );
      }
      const resolvedDaily = dailyLimitCents ?? singleTxLimitCents!;
      const policyCurrency = sanitizeFiatCurrency(
        asOptionalString(args.currency) ?? profile?.displayCurrency,
        'USD'
      );
      const formattedLimit = formatLocaleMoney(
        resolvedDaily,
        policyCurrency,
        LOCALE_CATALOG[activeLang].defaultLocale
      );
      const summary = formatTemplate(msgs.stellar.spendingLimitSummary, {
        limit: formattedLimit,
      });

      const approval = await ctx.store.stageApproval({
        workspaceId: ctx.workspaceId,
        createdByUserId: ctx.actorId,
        actionType: 'wallet.update_spending_policy',
        summary,
        amountCents: resolvedDaily,
        currency: policyCurrency,
        payload: {
          customerId: ctx.actorId,
          dailyLimitCents: resolvedDaily,
          ...(singleTxLimitCents !== undefined ? { singleTxLimitCents } : {}),
          currency: policyCurrency,
        },
        sourceChannel: ctx.channel,
      });
      await ctx.store.recordAuditEvent({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        category: 'approval',
        action: 'wallet.stage_spending_limit',
        targetType: 'pending_approval',
        targetId: approval.id,
        metadata: {
          channel: ctx.channel,
          dailyLimitCents: resolvedDaily,
          ...(singleTxLimitCents !== undefined ? { singleTxLimitCents } : {}),
          currency: policyCurrency,
        },
      });
      return { approval };
    }

    case 'wallet.stage_guardian': {
      const { profile, activeLang } = await loadWalletLocaleAndProfile();
      const msgs = getMessages(activeLang, 'en');
      const guardianLabel =
        asOptionalString(args.guardianLabel) ??
        asOptionalString(args.name) ??
        asOptionalString(args.label);
      if (!guardianLabel) {
        throw new CodeModeDispatchError(
          'guardianLabel is required to stage a recovery guardian.',
          400,
          'INVALID_ARGS'
        );
      }
      const guardianWaId = asOptionalString(args.guardianWaId);
      const contactMatch = profile ? resolveContactFromProfile(profile, guardianLabel) : null;
      const signerKey = asOptionalString(args.signerKey) ?? contactMatch?.stellarAddress;
      if (!signerKey) {
        throw new CodeModeDispatchError(
          'signerKey is required to stage a recovery guardian.',
          400,
          'INVALID_ARGS'
        );
      }
      const threshold = asOptionalInteger(args.threshold, 1, 1);
      const weight = asOptionalInteger(args.weight, 1, 1);

      const guardian = await ctx.store.upsertWalletGuardian({
        customerId: ctx.actorId,
        guardianLabel,
        guardianWaId: guardianWaId ?? null,
        signerKey,
        policyType: threshold > 1 ? 'weighted' : 'threshold',
        weight,
        status: 'pending',
      });

      const summary = formatTemplate(msgs.stellar.guardianAddedSummary, {
        name: guardianLabel,
      });
      const approval = await ctx.store.stageApproval({
        workspaceId: ctx.workspaceId,
        createdByUserId: ctx.actorId,
        actionType: 'wallet.add_guardian',
        summary,
        amountCents: 0,
        currency: 'USD',
        payload: {
          customerId: ctx.actorId,
          guardianId: guardian.id,
          guardianLabel,
          ...(guardianWaId ? { guardianWaId } : {}),
          signerKey,
          threshold,
          weight,
        },
        sourceChannel: ctx.channel,
      });
      await ctx.store.recordAuditEvent({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        category: 'approval',
        action: 'wallet.stage_guardian',
        targetType: 'pending_approval',
        targetId: approval.id,
        metadata: {
          channel: ctx.channel,
          guardianId: guardian.id,
          guardianLabel,
          threshold,
        },
      });
      return { approval, guardian };
    }

    case 'wallet.stage_recovery_request': {
      const { activeLang } = await loadWalletLocaleAndProfile();
      const msgs = getMessages(activeLang, 'en');
      const reason = asOptionalString(args.reason) ?? 'Passkey wallet recovery requested';
      const timelockSeconds =
        typeof args.timelockSeconds === 'number' && Number.isFinite(args.timelockSeconds)
          ? Math.round(args.timelockSeconds)
          : 86_400;
      if (timelockSeconds < 86_400) {
        throw new CodeModeDispatchError(
          'SECURITY_BLOCK: Recovery timelockSeconds must be at least 86400 seconds (24 hours).',
          400,
          'SECURITY_BLOCK'
        );
      }
      const guardianApprovals = Array.isArray(args.guardianApprovals)
        ? args.guardianApprovals.filter((entry): entry is string => typeof entry === 'string')
        : [];
      const unlockAt = new Date(Date.now() + timelockSeconds * 1_000).toISOString();
      const summary = `${msgs.approval.guardianHeading}: ${reason} (${Math.round(timelockSeconds / 3_600)}h timelock)`;

      const approval = await ctx.store.stageApproval({
        workspaceId: ctx.workspaceId,
        createdByUserId: ctx.actorId,
        actionType: 'wallet.initiate_recovery',
        summary,
        amountCents: 0,
        currency: 'USD',
        payload: {
          customerId: ctx.actorId,
          reason,
          guardianApprovals,
          timelockSeconds,
          unlockAt,
        },
        sourceChannel: ctx.channel,
      });
      await ctx.store.recordAuditEvent({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        category: 'approval',
        action: 'wallet.stage_recovery_request',
        targetType: 'pending_approval',
        targetId: approval.id,
        metadata: { channel: ctx.channel, timelockSeconds, reason },
      });
      return { approval };
    }

    case 'wallet.stage_anchor_cashout': {
      const { profile, activeLang } = await loadWalletLocaleAndProfile();
      const msgs = getMessages(activeLang, 'en');
      const defaultDomain =
        defaultStellarNetwork === 'stellar-mainnet' ? 'mykobo.co' : 'testanchor.stellar.org';
      const rawDomain =
        asOptionalString(args.anchorDomain) ?? asOptionalString(args.domain) ?? defaultDomain;
      let anchorDomain: string;
      try {
        anchorDomain = normalizeSafeAnchorDomain(rawDomain);
      } catch (err) {
        throw new CodeModeDispatchError(
          err instanceof Error ? err.message : 'Invalid anchor domain.',
          400,
          'SECURITY_BLOCK'
        );
      }
      const amountCents = resolveOptionalPositiveCents(args.amountCents, args.amount) ?? 5_000;
      const cashoutCurrency = sanitizeFiatCurrency(
        asOptionalString(args.currency) ?? profile?.displayCurrency,
        'USD'
      );
      const destinationCity = asOptionalString(args.destinationCity);
      const anchorKind = args.kind === 'deposit' ? 'deposit' : 'withdraw';
      const expiresAt = new Date(Date.now() + 3_600_000).toISOString();

      const anchorSession = await ctx.store.saveAnchorSession({
        customerId: ctx.actorId,
        workspaceId: ctx.workspaceId,
        anchorDomain,
        kind: anchorKind,
        assetCode: cashoutCurrency,
        amountCents,
        status: 'staged',
        expiresAt,
      });

      const summary = formatTemplate(msgs.stellar.anchorReadySummary, { anchor: anchorDomain });
      const approval = await ctx.store.stageApproval({
        workspaceId: ctx.workspaceId,
        createdByUserId: ctx.actorId,
        actionType: 'wallet.anchor_cashout',
        summary,
        amountCents,
        currency: cashoutCurrency,
        payload: {
          customerId: ctx.actorId,
          anchorSessionId: anchorSession.id,
          anchorDomain,
          kind: anchorKind,
          amountCents,
          currency: cashoutCurrency,
          ...(destinationCity ? { destinationCity } : {}),
        },
        sourceChannel: ctx.channel,
      });
      await ctx.store.recordAuditEvent({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        category: 'approval',
        action: 'wallet.stage_anchor_cashout',
        targetType: 'pending_approval',
        targetId: approval.id,
        metadata: {
          channel: ctx.channel,
          anchorSessionId: anchorSession.id,
          anchorDomain,
          amountCents,
          currency: cashoutCurrency,
        },
      });
      return { approval, anchorSession };
    }

    case 'wallet.stage_savings_deposit':
    case 'wallet.stage_savings_withdraw': {
      const isDeposit = normalizedTool === 'wallet.stage_savings_deposit';
      const { activeLang } = await loadWalletLocaleAndProfile();
      const msgs = getMessages(activeLang, 'en');
      const network = resolveStellarNetworkArg(args.network, defaultStellarNetwork);
      const rawVaultId =
        asOptionalString(args.vaultId) ??
        asOptionalString(args.protocol) ??
        asOptionalString(args.vaultAddress) ??
        '';
      const vault = rawVaultId
        ? getStellarYieldVault(network, rawVaultId)
        : listStellarYieldVaults(network)[0];
      if (!vault) {
        throw new CodeModeDispatchError(
          `SECURITY_BLOCK: Unpinned or unknown Stellar savings vault "${rawVaultId}".`,
          400,
          'SECURITY_BLOCK'
        );
      }
      const amountCents = resolveOptionalPositiveCents(args.amountCents, args.amount) ?? 5_000;
      const savingsCurrency = sanitizeFiatCurrency(asOptionalString(args.currency) ?? vault.asset);
      const formattedAmount = formatLocaleMoney(
        amountCents,
        savingsCurrency,
        LOCALE_CATALOG[activeLang].defaultLocale
      );
      const apy = `${(vault.apyBpsEstimate / 100).toFixed(2)}%`;
      const summary = formatTemplate(msgs.stellar.savingsSummary, {
        vault: vault.name,
        amount: formattedAmount,
        apy,
      });

      const approval = await ctx.store.stageApproval({
        workspaceId: ctx.workspaceId,
        createdByUserId: ctx.actorId,
        actionType: isDeposit ? 'wallet.yield_deposit' : 'wallet.yield_withdraw',
        summary,
        amountCents,
        currency: savingsCurrency,
        payload: {
          customerId: ctx.actorId,
          vaultId: vault.id,
          protocol: vault.protocol,
          vaultAddress: vault.contractId,
          vaultName: vault.name,
          asset: vault.asset,
          apyBpsEstimate: vault.apyBpsEstimate,
          amountCents,
          currency: savingsCurrency,
          network,
          operation: isDeposit ? 'deposit' : 'withdraw',
        },
        sourceChannel: ctx.channel,
      });
      await ctx.store.recordAuditEvent({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        category: 'approval',
        action: normalizedTool,
        targetType: 'pending_approval',
        targetId: approval.id,
        metadata: {
          channel: ctx.channel,
          vaultId: vault.id,
          amountCents,
          currency: savingsCurrency,
          network,
        },
      });
      return { approval, vault };
    }

    case 'wallet.set_rate_alert': {
      const { walletStore, wallet, activeLang } = await loadWalletLocaleAndProfile();
      const msgs = getMessages(activeLang, 'en');
      const baseCurrency = sanitizeFiatCurrency(asOptionalString(args.baseCurrency), 'USD');
      const quoteCurrency = sanitizeFiatCurrency(
        asOptionalString(args.quoteCurrency),
        baseCurrency === 'USD' ? 'EUR' : 'USD'
      );
      const rawDir = asOptionalString(args.direction)?.toLowerCase() ?? '';
      const direction: 'above' | 'below' =
        rawDir === 'below' || rawDir === 'under' || rawDir === 'lower' || rawDir === 'down'
          ? 'below'
          : 'above';

      let targetRateMicros: number | undefined;
      if (
        typeof args.targetRateMicros === 'number' &&
        Number.isFinite(args.targetRateMicros) &&
        args.targetRateMicros > 0
      ) {
        targetRateMicros = Math.round(args.targetRateMicros);
      } else if (
        typeof args.targetRate === 'number' &&
        Number.isFinite(args.targetRate) &&
        args.targetRate > 0
      ) {
        targetRateMicros = Math.round(args.targetRate * 1_000_000);
      } else if (typeof args.targetRate === 'string') {
        const parsedRate = Number.parseFloat(args.targetRate.trim());
        if (Number.isFinite(parsedRate) && parsedRate > 0) {
          targetRateMicros = Math.round(parsedRate * 1_000_000);
        }
      }
      if (!targetRateMicros || targetRateMicros <= 0) {
        throw new CodeModeDispatchError(
          'targetRate or targetRateMicros must be a positive number.',
          400,
          'INVALID_ARGS'
        );
      }

      const alert = await ctx.store.createFxRateAlert({
        workspaceId: ctx.workspaceId,
        customerId: ctx.actorId,
        whatsappUserId: wallet?.whatsappUserId ?? (ctx.channel === 'whatsapp' ? ctx.actorId : null),
        baseCurrency,
        quoteCurrency,
        direction,
        targetRateMicros,
        status: 'active',
      });

      const targetDisplay = (targetRateMicros / 1_000_000).toFixed(4);
      const pair = `${baseCurrency}/${quoteCurrency}`;
      const summary = formatTemplate(msgs.stellar.rateAlertSet, {
        pair,
        direction,
        target: targetDisplay,
      });
      const noteUpdate = await updatePersonalWalletPreferences(walletStore, {
        communicationNote: `FX rate alert ${pair} ${direction} ${targetDisplay} (${alert.id})`,
      });
      await ctx.store.recordAuditEvent({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        category: 'wallet',
        action: 'wallet.set_rate_alert',
        targetType: 'fx_rate_alert',
        targetId: alert.id,
        metadata: {
          channel: ctx.channel,
          baseCurrency,
          quoteCurrency,
          direction,
          targetRateMicros,
        },
      });
      return {
        alert,
        summary,
        profile: noteUpdate.profile,
      };
    }

    case 'wallet.get_preferences': {
      const walletStore = ctx.personalWalletStore ?? createInMemoryPersonalWalletStore(ctx.actorId);
      const profile = await loadPersonalWalletProfile(walletStore);
      return { profile };
    }

    case 'wallet.set_preference': {
      const walletStore = ctx.personalWalletStore ?? createInMemoryPersonalWalletStore(ctx.actorId);
      const language = normalizeWalletLanguage(asOptionalString(args.language));
      const locale = asOptionalString(args.locale);
      const voiceId = args.voiceId === null ? null : asOptionalString(args.voiceId);
      const responseMode = normalizeResponseMode(asOptionalString(args.responseMode));
      const responseStyle = normalizeResponseStyle(asOptionalString(args.responseStyle));
      const displayCurrency = asOptionalString(args.displayCurrency)?.toUpperCase();
      const warnOnUnfamiliarAddress =
        typeof args.warnOnUnfamiliarAddress === 'boolean'
          ? args.warnOnUnfamiliarAddress
          : undefined;
      const requireExplicitConfirmAboveCents =
        args.requireExplicitConfirmAboveCents === null
          ? null
          : typeof args.requireExplicitConfirmAboveCents === 'number' &&
              Number.isFinite(args.requireExplicitConfirmAboveCents)
            ? Math.round(args.requireExplicitConfirmAboveCents)
            : undefined;
      const communicationNote = asOptionalString(args.communicationNote);
      const guardrailLabel = asOptionalString(args.guardrailLabel);
      const guardrailRule = asOptionalString(args.guardrailRule);
      const blockTermOrAddress = asOptionalString(args.blockTermOrAddress);
      const unblockTermOrAddress = asOptionalString(args.unblockTermOrAddress);
      const removeSlotKey = asOptionalString(args.removeSlotKey);

      const updated = await updatePersonalWalletPreferences(walletStore, {
        ...(language ? { language } : {}),
        ...(locale ? { locale } : {}),
        ...(voiceId !== undefined ? { voiceId } : {}),
        ...(responseMode ? { responseMode } : {}),
        ...(responseStyle ? { responseStyle } : {}),
        ...(displayCurrency ? { displayCurrency } : {}),
        ...(warnOnUnfamiliarAddress !== undefined ? { warnOnUnfamiliarAddress } : {}),
        ...(requireExplicitConfirmAboveCents !== undefined
          ? { requireExplicitConfirmAboveCents }
          : {}),
        ...(communicationNote ? { communicationNote } : {}),
        ...(guardrailLabel ? { guardrailLabel } : {}),
        ...(guardrailRule ? { guardrailRule } : {}),
        ...(blockTermOrAddress ? { blockTermOrAddress } : {}),
        ...(unblockTermOrAddress ? { unblockTermOrAddress } : {}),
        ...(removeSlotKey ? { removeSlotKey } : {}),
      });
      await ctx.store.recordAuditEvent({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        category: 'wallet',
        action: 'wallet.set_preference',
        targetType: 'personal_wallet_profile',
        targetId: walletStore.userId,
        metadata: { updatedSlots: updated.updatedSlots, channel: ctx.channel },
      });
      return {
        updatedSlots: updated.updatedSlots,
        supersededIds: updated.supersededIds,
        profile: updated.profile,
      };
    }

    case 'wallet.save_contact': {
      const alias = asRequiredString(args.alias, 'alias');
      const walletStore = ctx.personalWalletStore ?? createInMemoryPersonalWalletStore(ctx.actorId);
      const trustRaw = asOptionalString(args.trust);
      const trust: WalletEntityTrust | undefined =
        trustRaw === 'trusted' || trustRaw === 'watch' || trustRaw === 'blocked'
          ? trustRaw
          : undefined;
      const saved = await saveWalletContactAlias(walletStore, {
        alias,
        ...(asOptionalString(args.displayName)
          ? { displayName: asOptionalString(args.displayName) }
          : {}),
        ...(trust ? { trust } : {}),
        ...(asOptionalString(args.bankDisplayName)
          ? { bankDisplayName: asOptionalString(args.bankDisplayName) }
          : {}),
        ...(asOptionalString(args.destinationCity)
          ? { destinationCity: asOptionalString(args.destinationCity) }
          : {}),
        ...(asOptionalString(args.stellarAddress)
          ? { stellarAddress: asOptionalString(args.stellarAddress) }
          : {}),
        ...(asOptionalString(args.arcAddress)
          ? { arcAddress: asOptionalString(args.arcAddress) }
          : {}),
        ...(asOptionalString(args.federationHandle)
          ? { federationHandle: asOptionalString(args.federationHandle) }
          : {}),
        ...(asOptionalString(args.sorobanDomain)
          ? { sorobanDomain: asOptionalString(args.sorobanDomain) }
          : {}),
        ...(asOptionalString(args.notes) ? { notes: asOptionalString(args.notes) } : {}),
      });
      await ctx.store.recordAuditEvent({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        category: 'wallet',
        action: 'wallet.save_contact',
        targetType: 'wallet_contact',
        targetId: saved.contact.slug,
        metadata: { trust: saved.contact.trust, channel: ctx.channel },
      });
      return {
        contact: saved.contact,
        supersededId: saved.supersededId,
        profile: saved.profile,
      };
    }

    case 'approvals.list_pending': {
      const rawStatus = asOptionalString(args.status) ?? 'pending';
      const status = VALID_APPROVAL_STATUSES.has(rawStatus as ApprovalStatus)
        ? (rawStatus as ApprovalStatus)
        : 'pending';
      const approvals = await ctx.store.listPendingApprovals(ctx.workspaceId, status);
      return { approvals, count: approvals.length };
    }

    case 'approvals.get_status': {
      const approvalId = asRequiredString(args.approvalId, 'approvalId');
      const approval = await ctx.store.getPendingApproval(approvalId);
      if (!approval || approval.workspaceId !== ctx.workspaceId) {
        return { found: false, approval: null };
      }
      return { found: true, approval };
    }

    case 'approvals.cancel_own': {
      const approvalId = asRequiredString(args.approvalId, 'approvalId');
      const existing = await ctx.store.getPendingApproval(approvalId);
      if (!existing || existing.workspaceId !== ctx.workspaceId) {
        throw new CodeModeDispatchError(
          `Approval "${approvalId}" not found.`,
          404,
          'APPROVAL_NOT_FOUND'
        );
      }
      if (existing.createdByUserId !== ctx.actorId) {
        throw new CodeModeDispatchError(
          'Only the creator can cancel a pending approval.',
          403,
          'CREATOR_ONLY'
        );
      }
      if (existing.status !== 'pending') {
        throw new CodeModeDispatchError(
          `Approval "${approvalId}" is already ${existing.status}.`,
          409,
          'ALREADY_DECIDED'
        );
      }
      if (existing.expiresAt < new Date().toISOString()) {
        throw new CodeModeDispatchError(
          `Approval "${approvalId}" has already expired.`,
          409,
          'APPROVAL_EXPIRED'
        );
      }
      const cancelled = await ctx.store.decideApproval({
        approvalId,
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        decision: 'cancelled',
      });
      if (!cancelled) {
        throw new CodeModeDispatchError(
          `Approval "${approvalId}" could not be cancelled.`,
          409,
          'CANCEL_FAILED'
        );
      }
      await ctx.store.recordAuditEvent({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        category: 'approval',
        action: 'approvals.cancel_own',
        targetType: 'pending_approval',
        targetId: cancelled.id,
      });
      return { cancelled: true, approval: cancelled };
    }

    case 'session.context': {
      const workspace = await ctx.store.getWorkspace(ctx.workspaceId);
      return {
        workspaceId: ctx.workspaceId,
        workspaceName: workspace?.name ?? ctx.workspaceId,
        actorId: ctx.actorId,
        scope: ctx.scope,
        channel: ctx.channel,
        readOnly: ctx.readOnly,
      };
    }

    case 'session.self_test': {
      const workspace = await ctx.store.getWorkspace(ctx.workspaceId);
      return {
        ok: true,
        sideEffects: 'none',
        readOnly: ctx.readOnly,
        workspaceReachable: workspace !== null,
      };
    }

    default:
      throw new CodeModeDispatchError(
        `Unknown Code Mode tool "${normalizedTool}".`,
        404,
        'UNKNOWN_TOOL'
      );
  }
}
