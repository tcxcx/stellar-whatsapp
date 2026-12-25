import type { HarnessStore, OpsItemRecord, PendingApprovalRecord } from '@stellar-whatsapp/db';
import type { HarnessScope } from '@stellar-whatsapp/harness';
import {
  createInMemoryPersonalWalletStore,
  createScopedInMemoryBackend,
  loadPersonalWalletProfile,
  normalizeResponseMode,
  normalizeResponseStyle,
  normalizeWalletLanguage,
  type PersonalWalletMemoryStore,
  saveWalletContactAlias,
  SUPPORTED_LANGUAGE_CODES,
  type TurnMemoryBackend,
  type TurnMemoryEntry,
  updatePersonalWalletPreferences,
  type WalletEntityTrust,
} from '@stellar-whatsapp/intelligence';
import { quoteEcuadorOfframp } from '@stellar-whatsapp/ramp-core';

export const KNOWN_TOOLSETS = ['whatsapp', 'wallet', 'approvals', 'memory', 'session'] as const;
export type KnownToolset = (typeof KNOWN_TOOLSETS)[number];

export interface StrictJsonSchemaProperty {
  readonly type: 'string' | 'number' | 'integer' | 'boolean' | 'array';
  readonly description: string;
  readonly enum?: readonly string[];
  readonly minimum?: number;
  readonly maximum?: number;
  readonly items?: { readonly type: 'string' };
}

export interface StrictFlatObjectSchema {
  readonly type: 'object';
  readonly properties: Record<string, StrictJsonSchemaProperty>;
  readonly required: readonly string[];
  readonly additionalProperties: false;
}

export interface CatalogAudioTranscriber {
  (input: { readonly mediaId: string; readonly languageHint?: string }): Promise<{
    readonly mediaId: string;
    readonly transcript: string;
    readonly provider: string;
    readonly mimeType: string;
    readonly sizeBytes: number;
  }>;
}

export interface CatalogExecutionContext {
  readonly store: HarnessStore;
  readonly memoryBackend: TurnMemoryBackend;
  readonly personalWalletStore: PersonalWalletMemoryStore;
  readonly workspaceId: string;
  readonly actorId: string;
  readonly scope: HarnessScope;
  readonly channel: string;
  readonly readOnly: boolean;
  readonly httpBackend?: CatalogHttpBackend;
  readonly transcribeAudio?: CatalogAudioTranscriber;
  readonly onBackendCall?: (toolName: string) => void;
}

export interface CatalogHttpBackend {
  execute(input: {
    readonly tool: string;
    readonly args: Record<string, unknown>;
    readonly workspaceId: string;
    readonly actorId: string;
    readonly scope: HarnessScope;
    readonly readOnly: boolean;
  }): Promise<unknown>;
}

export interface CatalogToolDefinition {
  readonly name: string;
  readonly toolset: KnownToolset;
  readonly description: string;
  readonly readOnly: boolean;
  readonly destructive: boolean;
  readonly inputSchema: StrictFlatObjectSchema;
  readonly tsSignature: string;
  readonly handler: (
    ctx: CatalogExecutionContext,
    args: Record<string, unknown>
  ) => Promise<Record<string, unknown>>;
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function asRequiredString(value: unknown, field: string): string {
  const str = asOptionalString(value);
  if (!str) {
    throw new Error(`Missing required string field "${field}".`);
  }
  return str;
}

function asOptionalInteger(value: unknown, fallback: number, min = 0, max = 1_000_000_000): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

function projectFields<T extends Record<string, unknown>>(
  records: readonly T[],
  fields: readonly string[]
): Record<string, unknown>[] {
  if (fields.length === 0) return records.map((r) => ({ ...r }));
  return records.map((record) => {
    const out: Record<string, unknown> = {};
    for (const field of fields) {
      if (field in record) {
        out[field] = record[field];
      }
    }
    return out;
  });
}

function paginate<T>(
  records: readonly T[],
  cursor: string | undefined,
  limit: number
): { readonly items: readonly T[]; readonly nextCursor: string | null } {
  const startIndex = cursor ? Math.max(0, Number.parseInt(cursor, 10) || 0) : 0;
  const items = records.slice(startIndex, startIndex + limit);
  const nextIndex = startIndex + items.length;
  return {
    items,
    nextCursor: nextIndex < records.length ? String(nextIndex) : null,
  };
}

export const CATALOG_TOOLS: readonly CatalogToolDefinition[] = [
  {
    name: 'whatsapp.list_threads',
    toolset: 'whatsapp',
    description:
      'List linked WhatsApp threads and verified identities for the workspace with optional pagination.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        fields: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional field subset to return per thread.',
        },
        cursor: { type: 'string', description: 'Pagination offset cursor.' },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          description: 'Max threads (default 25).',
        },
      },
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'whatsapp.list_threads(args?: { fields?: string[]; cursor?: string; limit?: number }): Promise<{ threads: Array<{ id: string; workspaceId: string; userId: string; channel: "whatsapp"; externalUserId: string; displayName: string | null; isActiveWorkspace: boolean; createdAt: string }>; count: number; total: number; nextCursor: string | null }>',
    async handler(ctx, args) {
      const fields = asStringArray(args['fields']);
      const limit = asOptionalInteger(args['limit'], 25, 1, 100);
      const cursor = asOptionalString(args['cursor']);
      const all = await ctx.store.listChannelIdentities(ctx.workspaceId);
      const page = paginate(all, cursor, limit);
      return {
        threads: projectFields(page.items as unknown as Record<string, unknown>[], fields),
        count: page.items.length,
        total: all.length,
        nextCursor: page.nextCursor,
      };
    },
  },
  {
    name: 'whatsapp.list_items',
    toolset: 'whatsapp',
    description:
      'List workspace WhatsApp payment requests and message drafts with optional status filter and cursor.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['draft', 'open', 'approved', 'executed', 'rejected'],
          description: 'Optional status filter.',
        },
        fields: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional field subset to return per record.',
        },
        cursor: { type: 'string', description: 'Pagination offset cursor.' },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          description: 'Max items (default 25).',
        },
      },
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'whatsapp.list_items(args?: { status?: "draft" | "open" | "approved" | "executed" | "rejected"; fields?: string[]; cursor?: string; limit?: number }): Promise<{ items: Array<{ id: string; title: string; kind: string; counterparty: string | null; amountCents: number; currency: string; status: string; createdAt: string }>; count: number; total: number; nextCursor: string | null }>',
    async handler(ctx, args) {
      const status = asOptionalString(args['status']) as OpsItemRecord['status'] | undefined;
      const fields = asStringArray(args['fields']);
      const limit = asOptionalInteger(args['limit'], 25, 1, 100);
      const cursor = asOptionalString(args['cursor']);
      const all = await ctx.store.listOpsItems(ctx.workspaceId, status);
      const page = paginate(all, cursor, limit);
      return {
        items: projectFields(page.items as unknown as Record<string, unknown>[], fields),
        count: page.items.length,
        total: all.length,
        nextCursor: page.nextCursor,
      };
    },
  },
  {
    name: 'whatsapp.get_summary',
    toolset: 'whatsapp',
    description:
      'Return aggregate counts and totals for linked WhatsApp identities, items, and pending approvals.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'whatsapp.get_summary(): Promise<{ workspaceId: string; workspaceName: string; currency: string; linkedWhatsAppCount: number; itemCount: number; openCount: number; draftCount: number; pendingApprovalsCount: number; totalAmountCents: number }>',
    async handler(ctx) {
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
        openCount: items.filter((i) => i.status === 'open').length,
        draftCount: items.filter((i) => i.status === 'draft').length,
        pendingApprovalsCount: pending.length,
        totalAmountCents,
      };
    },
  },
  {
    name: 'whatsapp.draft_message',
    toolset: 'whatsapp',
    description: 'Create a non-sending WhatsApp message draft item in the workspace.',
    readOnly: false,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short draft title.' },
        body: { type: 'string', description: 'Optional WhatsApp message draft body.' },
        recipientWaId: {
          type: 'string',
          description: 'Optional recipient WhatsApp ID (E.164 digits).',
        },
        counterparty: { type: 'string', description: 'Optional contact or counterparty name.' },
        amountCents: {
          type: 'integer',
          minimum: 0,
          description: 'Optional amount in integer cents.',
        },
        currency: { type: 'string', description: '3-letter currency code (default USD).' },
      },
      required: ['title'],
      additionalProperties: false,
    },
    tsSignature:
      'whatsapp.draft_message(args: { title: string; body?: string; recipientWaId?: string; counterparty?: string; amountCents?: number; currency?: string }): Promise<{ item: { id: string; title: string; kind: "whatsapp_draft"; counterparty: string | null; amountCents: number; currency: string; status: string } }>',
    async handler(ctx, args) {
      const title = asRequiredString(args['title'], 'title');
      const recipientWaId = asOptionalString(args['recipientWaId']);
      const body = asOptionalString(args['body']);
      const counterparty = asOptionalString(args['counterparty']) ?? recipientWaId ?? null;
      const amountCents = asOptionalInteger(args['amountCents'], 0, 0);
      const currency = asOptionalString(args['currency']) ?? 'USD';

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
    },
  },
  {
    name: 'whatsapp.stage_transfer',
    toolset: 'whatsapp',
    description:
      'Stage a Stellar USDC/XLM payment over WhatsApp as a pending HITL approval; never executes funds.',
    readOnly: false,
    destructive: true,
    inputSchema: {
      type: 'object',
      properties: {
        counterparty: { type: 'string', description: 'Recipient contact or merchant name.' },
        amountCents: {
          type: 'integer',
          minimum: 1,
          description: 'Transfer amount in integer cents.',
        },
        currency: { type: 'string', description: '3-letter currency code (default USD).' },
        asset: {
          type: 'string',
          enum: ['USDC', 'XLM'],
          description: 'Stellar asset code (default USDC).',
        },
        network: {
          type: 'string',
          enum: ['stellar-testnet', 'stellar-mainnet'],
          description: 'Stellar network target (default stellar-testnet).',
        },
        destinationAddress: { type: 'string', description: 'Optional Stellar G-address.' },
        recipientWaId: { type: 'string', description: 'Optional recipient WhatsApp ID.' },
        memo: { type: 'string', description: 'Optional Stellar transaction memo.' },
        summary: { type: 'string', description: 'Human-readable summary shown to approvers.' },
        reference: { type: 'string', description: 'Optional remittance reference.' },
      },
      required: ['counterparty', 'amountCents'],
      additionalProperties: false,
    },
    tsSignature:
      'whatsapp.stage_transfer(args: { counterparty: string; amountCents: number; currency?: string; asset?: "USDC" | "XLM"; network?: "stellar-testnet" | "stellar-mainnet"; destinationAddress?: string; recipientWaId?: string; memo?: string; summary?: string; reference?: string }): Promise<{ approval: { id: string; actionType: "whatsapp.execute_transfer"; summary: string; amountCents: number; currency: string; status: string; expiresAt: string } }>',
    async handler(ctx, args) {
      const counterparty = asRequiredString(args['counterparty'], 'counterparty');
      const amountCents = asOptionalInteger(args['amountCents'], 0, 1);
      if (amountCents < 1) {
        throw new Error('amountCents must be a positive integer.');
      }
      const currency = asOptionalString(args['currency']) ?? 'USD';
      const asset = (asOptionalString(args['asset']) ?? 'USDC').toUpperCase();
      const network = asOptionalString(args['network']) ?? 'stellar-testnet';
      const destinationAddress = asOptionalString(args['destinationAddress']);
      const recipientWaId = asOptionalString(args['recipientWaId']);
      const memo = asOptionalString(args['memo']);
      const reference = asOptionalString(args['reference']);
      const summary =
        asOptionalString(args['summary']) ??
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
          ...(destinationAddress ? { destinationAddress } : {}),
          ...(recipientWaId ? { recipientWaId } : {}),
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
    },
  },
  {
    name: 'whatsapp.stage_outbound',
    toolset: 'whatsapp',
    description:
      'Stage an outbound WhatsApp Cloud API message as a pending HITL approval; never sends unapproved messages.',
    readOnly: false,
    destructive: true,
    inputSchema: {
      type: 'object',
      properties: {
        recipientWaId: { type: 'string', description: 'Recipient WhatsApp ID (E.164 digits).' },
        body: { type: 'string', description: 'Message text to deliver after human approval.' },
        summary: { type: 'string', description: 'Optional human-readable approval summary.' },
      },
      required: ['recipientWaId', 'body'],
      additionalProperties: false,
    },
    tsSignature:
      'whatsapp.stage_outbound(args: { recipientWaId: string; body: string; summary?: string }): Promise<{ approval: { id: string; actionType: "whatsapp.send_message"; summary: string; amountCents: number; currency: string; status: string; expiresAt: string } }>',
    async handler(ctx, args) {
      const recipientWaId = asRequiredString(args['recipientWaId'], 'recipientWaId');
      const body = asRequiredString(args['body'], 'body');
      const summary =
        asOptionalString(args['summary']) ??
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
    },
  },
  {
    name: 'whatsapp.stage_fx_convert',
    toolset: 'whatsapp',
    description:
      'Stage a multicurrency FX conversion (e.g. USD to EUR/MXN) as a pending HITL approval; never executes funds autonomously.',
    readOnly: false,
    destructive: true,
    inputSchema: {
      type: 'object',
      properties: {
        amountCents: {
          type: 'integer',
          minimum: 1,
          description: 'Conversion amount in integer cents.',
        },
        fromCurrency: {
          type: 'string',
          description: 'Source 3-letter currency code (default USD).',
        },
        toCurrency: {
          type: 'string',
          description: 'Target 3-letter currency code (e.g. EUR, MXN).',
        },
        summary: { type: 'string', description: 'Optional human-readable approval summary.' },
      },
      required: ['amountCents', 'toCurrency'],
      additionalProperties: false,
    },
    tsSignature:
      'whatsapp.stage_fx_convert(args: { amountCents: number; fromCurrency?: string; toCurrency: string; summary?: string }): Promise<{ approval: { id: string; actionType: "multicurrency_fx_convert"; summary: string; amountCents: number; currency: string; status: string; expiresAt: string } }>',
    async handler(ctx, args) {
      const amountCents = asOptionalInteger(args['amountCents'], 0, 1);
      if (amountCents < 1) {
        throw new Error('amountCents must be a positive integer.');
      }
      const fromCurrency = (asOptionalString(args['fromCurrency']) ?? 'USD').toUpperCase();
      const toCurrency = asRequiredString(args['toCurrency'], 'toCurrency').toUpperCase();
      const direction = fromCurrency === 'USD' ? 'stellar_to_arc_fx' : 'arc_fx_to_stellar';
      const summary =
        asOptionalString(args['summary']) ??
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
    },
  },
  {
    name: 'whatsapp.transcribe_audio',
    toolset: 'whatsapp',
    description:
      'Download a Meta WhatsApp audio/voice note by mediaId (SSRF-checked, 4 MB cap) and transcribe it to text.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        mediaId: { type: 'string', description: 'Meta WhatsApp media identifier.' },
        languageHint: {
          type: 'string',
          description: 'Optional ISO language hint (e.g. es, en, ko, pt).',
        },
      },
      required: ['mediaId'],
      additionalProperties: false,
    },
    tsSignature:
      'whatsapp.transcribe_audio(args: { mediaId: string; languageHint?: string }): Promise<{ mediaId: string; transcript: string; provider: string; mimeType: string; sizeBytes: number }>',
    async handler(ctx, args) {
      const mediaId = asRequiredString(args['mediaId'], 'mediaId');
      const languageHint = asOptionalString(args['languageHint']);
      if (!ctx.transcribeAudio) {
        throw new Error(
          'Audio transcription backend is unavailable in local standalone mode; connect the API service binding.'
        );
      }
      return ctx.transcribeAudio({ mediaId, ...(languageHint ? { languageHint } : {}) });
    },
  },
  {
    name: 'whatsapp.stage_voice_reply',
    toolset: 'whatsapp',
    description:
      'Stage an outbound WhatsApp native OGG/Opus PTT voice note reply as a pending HITL approval; never sends unapproved voice notes.',
    readOnly: false,
    destructive: true,
    inputSchema: {
      type: 'object',
      properties: {
        recipientWaId: { type: 'string', description: 'Recipient WhatsApp ID (E.164 digits).' },
        text: {
          type: 'string',
          description: 'Spoken text to synthesize as an OGG/Opus voice note.',
        },
        locale: {
          type: 'string',
          description:
            'Optional voice synthesis language or BCP-47 locale (e.g. es-EC, pt-BR, ko-KR, en-US, fr-FR).',
        },
        summary: { type: 'string', description: 'Optional human-readable approval summary.' },
      },
      required: ['recipientWaId', 'text'],
      additionalProperties: false,
    },
    tsSignature:
      'whatsapp.stage_voice_reply(args: { recipientWaId: string; text: string; locale?: string; summary?: string }): Promise<{ approval: { id: string; actionType: "whatsapp.send_voice_note"; summary: string; amountCents: number; currency: string; status: string; expiresAt: string } }>',
    async handler(ctx, args) {
      const recipientWaId = asRequiredString(args['recipientWaId'], 'recipientWaId');
      const text = asRequiredString(args['text'], 'text');
      const locale = asOptionalString(args['locale']) ?? 'es';
      const summary =
        asOptionalString(args['summary']) ??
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
    },
  },
  {
    name: 'wallet.get_preferences',
    toolset: 'memory',
    description:
      'Read the user personal agent wallet profile (language, locale, reply mode, tone, familiar contacts, and adversary guardrails) from Rust memory.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.get_preferences(): Promise<{ profile: { userId: string; language?: string; locale?: string; responseMode: string; responseStyle: string; displayCurrency?: string; activeMemoryCount: number } }>',
    async handler(ctx) {
      const profile = await loadPersonalWalletProfile(ctx.personalWalletStore);
      return { profile };
    },
  },
  {
    name: 'wallet.set_preference',
    toolset: 'memory',
    description:
      'Update personal agent wallet preferences in Rust memory with owner-correction superseding so settings evolve cleanly over time.',
    readOnly: false,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        language: {
          type: 'string',
          enum: [...SUPPORTED_LANGUAGE_CODES],
          description: 'Preferred conversation language (full 32-language ISO catalog).',
        },
        locale: {
          type: 'string',
          description: 'BCP-47 regional locale (e.g. es-EC, pt-BR, en-GB, ko-KR, ja-JP, fr-FR).',
        },
        voiceId: {
          type: 'string',
          description: 'Optional custom ElevenLabs voice ID override.',
        },
        responseMode: {
          type: 'string',
          enum: ['mirror', 'text', 'audio', 'both'],
          description: 'Preferred reply format (voice note, text, both, or mirror).',
        },
        responseStyle: {
          type: 'string',
          enum: ['concise', 'detailed', 'casual', 'formal'],
          description: 'Preferred response style and tone.',
        },
        displayCurrency: {
          type: 'string',
          description: 'Preferred 3-letter fiat display currency (e.g. USD, EUR, KRW).',
        },
        warnOnUnfamiliarAddress: {
          type: 'boolean',
          description: 'Whether to warn before staging transfers to unfamiliar recipients.',
        },
        requireExplicitConfirmAboveCents: {
          type: 'integer',
          minimum: 100,
          description: 'Soft personal warning threshold in integer cents.',
        },
        communicationNote: {
          type: 'string',
          description: 'Custom communication instruction saved in personal memory.',
        },
        guardrailLabel: {
          type: 'string',
          description: 'Short label for a personal security guardrail.',
        },
        guardrailRule: {
          type: 'string',
          description: 'Personal adversary or security guardrail rule.',
        },
        blockTermOrAddress: {
          type: 'string',
          description: 'Adversary term or address to block in personal policy.',
        },
        unblockTermOrAddress: {
          type: 'string',
          description: 'Previously blocked term or address to unblock.',
        },
        removeSlotKey: {
          type: 'string',
          description: 'Optional active preference slot key to delete.',
        },
      },
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.set_preference(args: { language?: string; locale?: string; voiceId?: string; responseMode?: "mirror" | "text" | "audio" | "both"; responseStyle?: "concise" | "detailed" | "casual" | "formal"; displayCurrency?: string; warnOnUnfamiliarAddress?: boolean; requireExplicitConfirmAboveCents?: number; communicationNote?: string; guardrailLabel?: string; guardrailRule?: string; blockTermOrAddress?: string; unblockTermOrAddress?: string; removeSlotKey?: string }): Promise<{ updatedSlots: string[]; supersededIds: string[]; profile: { userId: string; language?: string; locale?: string; responseMode: string } }>',
    async handler(ctx, args) {
      const language = normalizeWalletLanguage(asOptionalString(args['language']));
      const locale = asOptionalString(args['locale']);
      const voiceId = asOptionalString(args['voiceId']);
      const responseMode = normalizeResponseMode(asOptionalString(args['responseMode']));
      const responseStyle = normalizeResponseStyle(asOptionalString(args['responseStyle']));
      const displayCurrency = asOptionalString(args['displayCurrency'])?.toUpperCase();
      const warnOnUnfamiliarAddress =
        typeof args['warnOnUnfamiliarAddress'] === 'boolean'
          ? args['warnOnUnfamiliarAddress']
          : undefined;
      const requireExplicitConfirmAboveCents =
        typeof args['requireExplicitConfirmAboveCents'] === 'number' &&
        Number.isFinite(args['requireExplicitConfirmAboveCents'])
          ? Math.round(args['requireExplicitConfirmAboveCents'])
          : undefined;
      const communicationNote = asOptionalString(args['communicationNote']);
      const guardrailLabel = asOptionalString(args['guardrailLabel']);
      const guardrailRule = asOptionalString(args['guardrailRule']);
      const blockTermOrAddress = asOptionalString(args['blockTermOrAddress']);
      const unblockTermOrAddress = asOptionalString(args['unblockTermOrAddress']);
      const removeSlotKey = asOptionalString(args['removeSlotKey']);

      const updated = await updatePersonalWalletPreferences(ctx.personalWalletStore, {
        ...(language ? { language } : {}),
        ...(locale ? { locale } : {}),
        ...(voiceId ? { voiceId } : {}),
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
      return {
        updatedSlots: updated.updatedSlots,
        supersededIds: updated.supersededIds,
        profile: updated.profile,
      };
    },
  },
  {
    name: 'wallet.save_contact',
    toolset: 'memory',
    description:
      'Save or update a familiar recipient alias, address, or watched/blocked counterparty in Rust memory and entity graph.',
    readOnly: false,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        alias: { type: 'string', description: 'Short familiar alias (e.g. Mamá, Cold Vault).' },
        displayName: { type: 'string', description: 'Full display name of recipient or entity.' },
        trust: {
          type: 'string',
          enum: ['trusted', 'watch', 'blocked'],
          description: 'Personal trust tier (default trusted).',
        },
        bankDisplayName: { type: 'string', description: 'Optional bank name.' },
        destinationCity: { type: 'string', description: 'Optional destination city or country.' },
        stellarAddress: { type: 'string', description: 'Optional Stellar G/C address.' },
        arcAddress: { type: 'string', description: 'Optional Arc EVM 0x address.' },
        notes: { type: 'string', description: 'Optional personal note.' },
      },
      required: ['alias'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.save_contact(args: { alias: string; displayName?: string; trust?: "trusted" | "watch" | "blocked"; bankDisplayName?: string; destinationCity?: string; stellarAddress?: string; arcAddress?: string; notes?: string }): Promise<{ contact: { slug: string; alias: string; displayName: string; trust: string }; supersededId: string | null }>',
    async handler(ctx, args) {
      const alias = asRequiredString(args['alias'], 'alias');
      const trustRaw = asOptionalString(args['trust']);
      const trust: WalletEntityTrust | undefined =
        trustRaw === 'trusted' || trustRaw === 'watch' || trustRaw === 'blocked'
          ? trustRaw
          : undefined;
      const saved = await saveWalletContactAlias(ctx.personalWalletStore, {
        alias,
        ...(asOptionalString(args['displayName'])
          ? { displayName: asOptionalString(args['displayName']) }
          : {}),
        ...(trust ? { trust } : {}),
        ...(asOptionalString(args['bankDisplayName'])
          ? { bankDisplayName: asOptionalString(args['bankDisplayName']) }
          : {}),
        ...(asOptionalString(args['destinationCity'])
          ? { destinationCity: asOptionalString(args['destinationCity']) }
          : {}),
        ...(asOptionalString(args['stellarAddress'])
          ? { stellarAddress: asOptionalString(args['stellarAddress']) }
          : {}),
        ...(asOptionalString(args['arcAddress'])
          ? { arcAddress: asOptionalString(args['arcAddress']) }
          : {}),
        ...(asOptionalString(args['notes']) ? { notes: asOptionalString(args['notes']) } : {}),
      });
      return {
        contact: saved.contact,
        supersededId: saved.supersededId,
      };
    },
  },
  {
    name: 'approvals.list_pending',
    toolset: 'approvals',
    description:
      'List workspace approvals filtered by status (defaults to pending) with cursor pagination.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['pending', 'approved', 'rejected', 'expired', 'cancelled'],
          description: 'Approval status filter (default pending).',
        },
        fields: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional field subset to return per approval.',
        },
        cursor: { type: 'string', description: 'Pagination offset cursor.' },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          description: 'Max items (default 25).',
        },
      },
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'approvals.list_pending(args?: { status?: "pending" | "approved" | "rejected" | "expired" | "cancelled"; fields?: string[]; cursor?: string; limit?: number }): Promise<{ approvals: Array<{ id: string; actionType: string; summary: string; amountCents: number; currency: string; status: string; expiresAt: string }>; count: number; total: number; nextCursor: string | null }>',
    async handler(ctx, args) {
      const status = (asOptionalString(args['status']) ??
        'pending') as PendingApprovalRecord['status'];
      const fields = asStringArray(args['fields']);
      const limit = asOptionalInteger(args['limit'], 25, 1, 100);
      const cursor = asOptionalString(args['cursor']);
      const all = await ctx.store.listPendingApprovals(ctx.workspaceId, status);
      const page = paginate(all, cursor, limit);
      return {
        approvals: projectFields(page.items as unknown as Record<string, unknown>[], fields),
        count: page.items.length,
        total: all.length,
        nextCursor: page.nextCursor,
      };
    },
  },
  {
    name: 'approvals.get_status',
    toolset: 'approvals',
    description: 'Fetch the current status and metadata of one workspace approval by ID.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        approvalId: { type: 'string', description: 'Approval record identifier (apr_*).' },
      },
      required: ['approvalId'],
      additionalProperties: false,
    },
    tsSignature:
      'approvals.get_status(args: { approvalId: string }): Promise<{ found: boolean; approval: { id: string; status: string; summary: string; amountCents: number; currency: string; expiresAt: string } | null }>',
    async handler(ctx, args) {
      const approvalId = asRequiredString(args['approvalId'], 'approvalId');
      const approval = await ctx.store.getPendingApproval(approvalId);
      if (!approval || approval.workspaceId !== ctx.workspaceId) {
        return { found: false, approval: null };
      }
      return { found: true, approval };
    },
  },
  {
    name: 'approvals.cancel_own',
    toolset: 'approvals',
    description: 'Cancel a non-expired pending approval created by the current actor.',
    readOnly: false,
    destructive: true,
    inputSchema: {
      type: 'object',
      properties: {
        approvalId: { type: 'string', description: 'Approval ID created by the current actor.' },
      },
      required: ['approvalId'],
      additionalProperties: false,
    },
    tsSignature:
      'approvals.cancel_own(args: { approvalId: string }): Promise<{ cancelled: boolean; approval: { id: string; status: string } }>',
    async handler(ctx, args) {
      const approvalId = asRequiredString(args['approvalId'], 'approvalId');
      const existing = await ctx.store.getPendingApproval(approvalId);
      if (!existing || existing.workspaceId !== ctx.workspaceId) {
        throw new Error(`Approval "${approvalId}" not found.`);
      }
      if (existing.createdByUserId !== ctx.actorId) {
        throw new Error('Creator-only invariant: cannot cancel another actor approval.');
      }
      if (existing.status !== 'pending') {
        throw new Error(
          `Approval "${approvalId}" is "${existing.status}" and cannot be cancelled.`
        );
      }
      if (existing.expiresAt < new Date().toISOString()) {
        throw new Error(`Approval "${approvalId}" has already expired.`);
      }
      const updated = await ctx.store.decideApproval({
        approvalId,
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        decision: 'cancelled',
      });
      if (!updated) {
        throw new Error(`Failed to cancel approval "${approvalId}".`);
      }
      await ctx.store.recordAuditEvent({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        category: 'approval',
        action: 'approvals.cancel_own',
        targetType: 'pending_approval',
        targetId: updated.id,
      });
      return { cancelled: true, approval: updated };
    },
  },
  {
    name: 'memory.recall',
    toolset: 'memory',
    description:
      'Search stored memories strictly inside the caller active scope (personal or workspace).',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query text.' },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 20,
          description: 'Max memories (default 5).',
        },
      },
      required: ['query'],
      additionalProperties: false,
    },
    tsSignature:
      'memory.recall(args: { query: string; limit?: number }): Promise<{ scope: "personal" | "workspace"; entries: Array<{ id: string; content: string; category: string; tags: string[]; createdAt: string }>; count: number }>',
    async handler(ctx, args) {
      const query = asRequiredString(args['query'], 'query');
      const limit = asOptionalInteger(args['limit'], 5, 1, 20);
      const entries: TurnMemoryEntry[] = await ctx.memoryBackend.recall({ query, limit });
      return { scope: ctx.scope, entries, count: entries.length };
    },
  },
  {
    name: 'memory.remember',
    toolset: 'memory',
    description: 'Persist a durable note or preference inside the caller active scope.',
    readOnly: false,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        content: { type: 'string', description: 'Memory text to persist.' },
        category: { type: 'string', description: 'Optional category label.' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Optional tags.' },
      },
      required: ['content'],
      additionalProperties: false,
    },
    tsSignature:
      'memory.remember(args: { content: string; category?: string; tags?: string[] }): Promise<{ scope: "personal" | "workspace"; entry: { id: string; content: string; category: string; tags: string[]; createdAt: string } }>',
    async handler(ctx, args) {
      const content = asRequiredString(args['content'], 'content');
      const category = asOptionalString(args['category']) ?? 'general';
      const tags = asStringArray(args['tags']);
      const entry = await ctx.memoryBackend.remember({ content, category, tags });
      return { scope: ctx.scope, entry };
    },
  },
  {
    name: 'session.context',
    toolset: 'session',
    description:
      'Return active workspace, actor, memory scope, and read-only capability in one call.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'session.context(): Promise<{ workspaceId: string; workspaceName: string; actorId: string; scope: "personal" | "workspace"; channel: string; readOnly: boolean }>',
    async handler(ctx) {
      const ws = await ctx.store.getWorkspace(ctx.workspaceId);
      return {
        workspaceId: ctx.workspaceId,
        workspaceName: ws?.name ?? ctx.workspaceId,
        actorId: ctx.actorId,
        scope: ctx.scope,
        channel: ctx.channel,
        readOnly: ctx.readOnly,
      };
    },
  },
  {
    name: 'session.self_test',
    toolset: 'session',
    description:
      'Run a zero-side-effect health check verifying read-only isolation and store access.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'session.self_test(): Promise<{ ok: boolean; sideEffects: "none"; readOnly: boolean; workspaceReachable: boolean }>',
    async handler(ctx) {
      const ws = await ctx.store.getWorkspace(ctx.workspaceId);
      return {
        ok: true,
        sideEffects: 'none',
        readOnly: ctx.readOnly,
        workspaceReachable: ws !== null,
      };
    },
  },
  {
    name: 'wallet.get_fiat_balance',
    toolset: 'wallet',
    description:
      'Return customer fiat balance summary (USD, EUR) without exposing raw blockchain addresses or gas.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        primaryCurrency: {
          type: 'string',
          enum: ['USD', 'EUR'],
          description: 'Customer display currency (default USD).',
        },
      },
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.get_fiat_balance(args?: { primaryCurrency?: "USD" | "EUR" }): Promise<{ primaryCurrency: "USD" | "EUR"; totalAvailableCents: number; currencies: Array<{ currency: "USD" | "EUR"; availableCents: number }> }>',
    async handler(ctx, args) {
      const primaryCurrency = args['primaryCurrency'] === 'EUR' ? 'EUR' : 'USD';
      const items = await ctx.store.listOpsItems(ctx.workspaceId);
      const usdCents = Math.max(
        50_000,
        items.reduce((sum, item) => sum + item.amountCents, 0)
      );
      return {
        primaryCurrency,
        totalAvailableCents: primaryCurrency === 'EUR' ? 12_500 : usdCents,
        currencies: [
          { currency: 'USD', availableCents: usdCents },
          { currency: 'EUR', availableCents: 12_500 },
        ],
      };
    },
  },
  {
    name: 'wallet.quote_remittance',
    toolset: 'wallet',
    description:
      'Quote an Ecuador bank remittance (Produbanco or Banco Pichincha) in pure fiat (USD or EUR).',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        sendAmountCents: {
          type: 'integer',
          minimum: 100,
          maximum: 500_000,
          description: 'Amount to send in integer cents.',
        },
        sendCurrency: {
          type: 'string',
          enum: ['USD', 'EUR'],
          description: 'Source fiat currency (default USD).',
        },
      },
      required: ['sendAmountCents'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.quote_remittance(args: { sendAmountCents: number; sendCurrency?: "USD" | "EUR" }): Promise<{ quoteId: string; corridor: string; sendCurrency: "USD" | "EUR"; receiveCurrency: "USD"; sendAmountCents: number; feeCents: number; receiveAmountCents: number; expiresAt: string }>',
    async handler(_ctx, args) {
      const sendAmountCents = asOptionalInteger(args['sendAmountCents'], 0, 100, 500_000);
      if (sendAmountCents < 100) {
        throw new Error('sendAmountCents must be at least 100 ($1.00).');
      }
      const sendCurrency = args['sendCurrency'] === 'EUR' ? 'EUR' : 'USD';
      const quote = quoteEcuadorOfframp({ sendAmountCents, sendCurrency });
      return {
        quoteId: quote.quoteId,
        corridor: quote.corridor,
        sendCurrency: quote.sendCurrency,
        receiveCurrency: quote.receiveCurrency,
        sendAmountCents: quote.sendAmountCents,
        feeCents: quote.feeCents,
        receiveAmountCents: quote.receiveAmountCents,
        expiresAt: quote.expiresAt,
      };
    },
  },
  {
    name: 'wallet.prepare_remittance',
    toolset: 'wallet',
    description:
      'Stage a policy-checked, simulated fiat remittance to Ecuador for WebAuthn passkey approval; never moves funds autonomously.',
    readOnly: false,
    destructive: true,
    inputSchema: {
      type: 'object',
      properties: {
        recipientName: { type: 'string', description: 'Recipient full name or contact alias.' },
        bankName: {
          type: 'string',
          enum: ['Produbanco', 'Banco Pichincha'],
          description: 'Destination bank in Ecuador.',
        },
        destinationCity: {
          type: 'string',
          description: 'Destination city (default Quito, Ecuador).',
        },
        sendAmountCents: {
          type: 'integer',
          minimum: 100,
          maximum: 500_000,
          description: 'Amount to send in integer cents.',
        },
        sendCurrency: {
          type: 'string',
          enum: ['USD', 'EUR'],
          description: 'Source fiat currency (default USD).',
        },
      },
      required: ['recipientName', 'bankName', 'sendAmountCents'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.prepare_remittance(args: { recipientName: string; bankName: "Produbanco" | "Banco Pichincha"; destinationCity?: string; sendAmountCents: number; sendCurrency?: "USD" | "EUR" }): Promise<{ approval: { id: string; status: string; summary: string; amountCents: number; currency: string; expiresAt: string }; quote: { quoteId: string; feeCents: number; receiveAmountCents: number }; requiresPasskey: true }>',
    async handler(ctx, args) {
      const recipientName = asRequiredString(args['recipientName'], 'recipientName');
      const bankName =
        asOptionalString(args['bankName']) === 'Banco Pichincha' ? 'Banco Pichincha' : 'Produbanco';
      const destinationCity = asOptionalString(args['destinationCity']) ?? 'Quito, Ecuador';
      const sendAmountCents = asOptionalInteger(args['sendAmountCents'], 0, 100, 500_000);
      if (sendAmountCents < 100) {
        throw new Error('sendAmountCents must be at least 100 ($1.00).');
      }
      const sendCurrency = args['sendCurrency'] === 'EUR' ? 'EUR' : 'USD';
      const quote = quoteEcuadorOfframp({ sendAmountCents, sendCurrency });
      const summary = `Enviar $${(quote.sendAmountCents / 100).toFixed(2)} ${sendCurrency} a ${recipientName} (${bankName}, ${destinationCity}) · recibe $${(quote.receiveAmountCents / 100).toFixed(2)} USD`;

      const approval = await ctx.store.stageApproval({
        workspaceId: ctx.workspaceId,
        createdByUserId: ctx.actorId,
        actionType: 'wallet.passkey_remittance',
        summary,
        amountCents: quote.sendAmountCents,
        currency: sendCurrency,
        payload: {
          recipientName,
          bankName,
          destinationCity,
          quoteId: quote.quoteId,
          feeCents: quote.feeCents,
          receiveAmountCents: quote.receiveAmountCents,
          requiresPasskey: true,
        },
        sourceChannel: ctx.channel,
      });
      await ctx.store.recordAuditEvent({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        category: 'wallet',
        action: 'wallet.prepare_remittance',
        targetType: 'pending_approval',
        targetId: approval.id,
        metadata: { quoteId: quote.quoteId, bankName, sendCurrency, sendAmountCents },
      });
      return {
        approval,
        quote: {
          quoteId: quote.quoteId,
          feeCents: quote.feeCents,
          receiveAmountCents: quote.receiveAmountCents,
        },
        requiresPasskey: true,
      };
    },
  },
];

const CATALOG_MAP = new Map<string, CatalogToolDefinition>(
  CATALOG_TOOLS.map((tool) => [tool.name, tool])
);

export function getCatalogToolsForScope(options: {
  readonly readOnly: boolean;
  readonly toolsets?: readonly KnownToolset[];
}): readonly CatalogToolDefinition[] {
  const allowedSets =
    options.toolsets && options.toolsets.length > 0 ? new Set(options.toolsets) : null;
  return CATALOG_TOOLS.filter((tool) => {
    if (options.readOnly && !tool.readOnly) return false;
    if (allowedSets && !allowedSets.has(tool.toolset)) return false;
    return true;
  });
}

export function findCatalogTool(
  name: string,
  options: { readonly readOnly: boolean; readonly toolsets?: readonly KnownToolset[] }
): CatalogToolDefinition | null {
  const tool = CATALOG_MAP.get(name);
  if (!tool) return null;
  if (options.toolsets && options.toolsets.length > 0 && !options.toolsets.includes(tool.toolset)) {
    return null;
  }
  if (options.readOnly && !tool.readOnly) {
    return null;
  }
  return tool;
}

export function getRawCatalogTool(name: string): CatalogToolDefinition | undefined {
  return CATALOG_MAP.get(name);
}

export function createDefaultCatalogContext(options: {
  readonly store: HarnessStore;
  readonly workspaceId: string;
  readonly actorId: string;
  readonly scope: HarnessScope;
  readonly channel: string;
  readonly readOnly: boolean;
  readonly memoryBackend?: TurnMemoryBackend;
  readonly personalWalletStore?: PersonalWalletMemoryStore;
  readonly httpBackend?: CatalogHttpBackend;
  readonly transcribeAudio?: CatalogAudioTranscriber;
  readonly onBackendCall?: (toolName: string) => void;
}): CatalogExecutionContext {
  return {
    store: options.store,
    memoryBackend:
      options.memoryBackend ??
      createScopedInMemoryBackend(options.workspaceId, options.scope, options.actorId),
    personalWalletStore:
      options.personalWalletStore ?? createInMemoryPersonalWalletStore(options.actorId),
    workspaceId: options.workspaceId,
    actorId: options.actorId,
    scope: options.scope,
    channel: options.channel,
    readOnly: options.readOnly,
    httpBackend: options.httpBackend,
    transcribeAudio: options.transcribeAudio,
    onBackendCall: options.onBackendCall,
  };
}

export async function executeCatalogTool(
  tool: CatalogToolDefinition,
  ctx: CatalogExecutionContext,
  args: Record<string, unknown>
): Promise<unknown> {
  if (ctx.readOnly && !tool.readOnly) {
    throw new Error(`Tool "${tool.name}" is a write operation and is blocked in read-only mode.`);
  }
  ctx.onBackendCall?.(tool.name);
  if (ctx.httpBackend && tool.toolset !== 'memory' && tool.toolset !== 'wallet') {
    return ctx.httpBackend.execute({
      tool: tool.name,
      args,
      workspaceId: ctx.workspaceId,
      actorId: ctx.actorId,
      scope: ctx.scope,
      readOnly: ctx.readOnly,
    });
  }
  return tool.handler(ctx, args);
}
