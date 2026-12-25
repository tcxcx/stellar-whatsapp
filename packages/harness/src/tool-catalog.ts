export const KNOWN_TOOLSETS = ['whatsapp', 'wallet', 'approvals', 'memory', 'session'] as const;
export type KnownToolset = (typeof KNOWN_TOOLSETS)[number];

const KNOWN_TOOLSET_SET: ReadonlySet<string> = new Set(KNOWN_TOOLSETS);

export function isKnownToolset(value: string): value is KnownToolset {
  return KNOWN_TOOLSET_SET.has(value);
}

export const FORBIDDEN_ARBITRARY_CALL_NAMES: ReadonlySet<string> = new Set([
  'wallet.call_contract',
  'wallet.raw_transaction',
  'wallet.sign_xdr',
  'wallet.sign_raw_hash',
  'wallet.export_private_key',
]);

export const CANONICAL_LANGUAGE_CODES = [
  'en',
  'es',
  'pt',
  'ko',
  'ja',
  'zh',
  'fr',
  'de',
  'it',
  'nl',
  'ru',
  'ar',
  'hi',
  'tr',
  'pl',
  'sv',
  'no',
  'da',
  'fi',
  'cs',
  'sk',
  'hu',
  'ro',
  'bg',
  'hr',
  'el',
  'uk',
  'id',
  'ms',
  'fil',
  'vi',
  'ta',
] as const;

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

export interface CanonicalToolDescriptor {
  readonly name: string;
  readonly toolset: KnownToolset;
  readonly description: string;
  readonly readOnly: boolean;
  readonly destructive: boolean;
  readonly inputSchema: StrictFlatObjectSchema;
  readonly tsSignature: string;
  readonly intentTags: readonly string[];
  readonly uiResourceUri?: string;
}

export const CANONICAL_TOOL_CATALOG: readonly CanonicalToolDescriptor[] = [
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
    intentTags: [
      'whatsapp',
      'threads',
      'chats',
      'conversaciones',
      'conversas',
      'identities',
      'contacts',
    ],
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
    intentTags: ['whatsapp', 'items', 'drafts', 'borradores', 'rascunhos', 'queue', 'requests'],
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
    intentTags: ['whatsapp', 'summary', 'resumen', 'resumo', 'overview', 'totals', 'dashboard'],
  },
  {
    name: 'whatsapp.get_wallet',
    toolset: 'whatsapp',
    description:
      'Get customer Pasillo wallet account details, Stellar smart account deposit address (C...), Arc address (0x...), explorer URLs, deployment status, and funding info.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        network: {
          type: 'string',
          enum: ['stellar-testnet', 'stellar-mainnet'],
          description: 'Optional Stellar network target.',
        },
      },
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'whatsapp.get_wallet(args?: { network?: "stellar-testnet" | "stellar-mainnet" }): Promise<{ available: boolean; wallet: { customerId: string; stellarAddress: string; arcAddress?: string; deployed: boolean; network: string } | null; balances: Array<{ currency: string; availableCents: number }>; totalDisplayUsdCents: number }>',
    intentTags: [
      'wallet',
      'deposit',
      'address',
      'receive',
      'billetera',
      'carteira',
      'direccion',
      'endereco',
      'recibir',
      'receber',
      'cuenta',
      'funding',
    ],
  },
  {
    name: 'whatsapp.get_balance',
    toolset: 'whatsapp',
    description:
      'Read customer multicurrency wallet balances (USD, EUR, etc.) and portfolio summary.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        currency: {
          type: 'string',
          description: 'Optional preferred 3-letter display currency (e.g. USD, EUR).',
        },
      },
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'whatsapp.get_balance(args?: { currency?: string }): Promise<{ available: boolean; totalDisplayUsdCents: number; balances: Array<{ currency: string; availableCents: number; assetCode?: string }> }>',
    intentTags: [
      'balance',
      'saldo',
      'funds',
      'fondos',
      'portfolio',
      'disponible',
      'cuanto tengo',
      'quanto tenho',
    ],
  },
  {
    name: 'whatsapp.parse_media_document',
    toolset: 'whatsapp',
    description:
      'Download and parse a WhatsApp image or PDF document (bank slip, utility bill, receipt, or ID) into structured fields.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        mediaId: {
          type: 'string',
          description: 'Meta WhatsApp media identifier for an image or PDF document.',
        },
        documentHint: {
          type: 'string',
          enum: ['bank_slip', 'utility_bill', 'id_document', 'receipt', 'general'],
          description: 'Optional expected document type hint.',
        },
        languageHint: {
          type: 'string',
          description: 'Optional ISO language hint (e.g. es, en, pt).',
        },
      },
      required: ['mediaId'],
      additionalProperties: false,
    },
    tsSignature:
      'whatsapp.parse_media_document(args: { mediaId: string; documentHint?: "bank_slip" | "utility_bill" | "id_document" | "receipt" | "general"; languageHint?: string }): Promise<{ mediaId: string; mimeType: string; documentType: string; extractedFields: Record<string, string>; summary: string }>',
    intentTags: [
      'media',
      'document',
      'ocr',
      'parse',
      'photo',
      'image',
      'pdf',
      'scan',
      'foto',
      'imagen',
      'imagem',
      'documento',
      'escanear',
      'boleta',
    ],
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
    intentTags: ['draft', 'message', 'borrador', 'mensaje', 'rascunho', 'mensagem', 'whatsapp'],
  },
  {
    name: 'whatsapp.stage_transfer',
    toolset: 'whatsapp',
    description:
      'Stage a Stellar USDC/XLM payment or remittance over WhatsApp as a pending HITL approval using canonical counterparty; never executes funds.',
    readOnly: false,
    destructive: true,
    uiResourceUri: 'ui://pasillo/approval-preview',
    inputSchema: {
      type: 'object',
      properties: {
        counterparty: {
          type: 'string',
          description: 'Canonical recipient contact, handle, or merchant display name.',
        },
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
        destinationAddress: { type: 'string', description: 'Optional Stellar G/C address.' },
        recipientWaId: { type: 'string', description: 'Optional recipient WhatsApp ID.' },
        recipientDisplayName: {
          type: 'string',
          description: 'Optional display name alias matching canonical counterparty.',
        },
        bankDisplayName: {
          type: 'string',
          description: 'Optional destination bank name for bank remittances.',
        },
        destinationCity: {
          type: 'string',
          description: 'Optional destination city or country.',
        },
        handle: {
          type: 'string',
          description: 'Optional Stellar federation handle or .xlm domain.',
        },
        kind: {
          type: 'string',
          enum: ['whatsapp_stellar_transfer', 'remittance_send_usd'],
          description: 'Optional transfer flow kind.',
        },
        memo: { type: 'string', description: 'Optional Stellar transaction memo.' },
        summary: { type: 'string', description: 'Human-readable summary shown to approvers.' },
        reference: { type: 'string', description: 'Optional remittance reference.' },
      },
      required: ['counterparty', 'amountCents'],
      additionalProperties: false,
    },
    tsSignature:
      'whatsapp.stage_transfer(args: { counterparty: string; amountCents: number; currency?: string; asset?: "USDC" | "XLM"; network?: "stellar-testnet" | "stellar-mainnet"; destinationAddress?: string; recipientWaId?: string; recipientDisplayName?: string; bankDisplayName?: string; destinationCity?: string; handle?: string; kind?: "whatsapp_stellar_transfer" | "remittance_send_usd"; memo?: string; summary?: string; reference?: string }): Promise<{ approval: { id: string; actionType: "whatsapp.execute_transfer"; summary: string; amountCents: number; currency: string; status: string; expiresAt: string } }>',
    intentTags: [
      'transfer',
      'remittance',
      'send',
      'send money',
      'pay',
      'enviar',
      'enviar plata',
      'enviar dinero',
      'enviar dinheiro',
      'plata',
      'dinero',
      'remesa',
      'remessa',
      'transferir',
      'mandar',
      'mom',
      'mama',
      'family',
      'familia',
    ],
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
    intentTags: ['outbound', 'message', 'notify', 'whatsapp', 'mensaje', 'enviar mensaje', 'aviso'],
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
    intentTags: [
      'fx',
      'convert',
      'exchange',
      'swap',
      'currency',
      'cambiar',
      'convertir',
      'cambio',
      'divisa',
      'moeda',
      'euros',
      'dolares',
    ],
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
    intentTags: [
      'audio',
      'voice',
      'transcribe',
      'speech',
      'voz',
      'nota de voz',
      'transcribir',
      'transcrever',
    ],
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
    intentTags: ['voice', 'audio', 'reply', 'tts', 'voz', 'nota de voz', 'responder audio'],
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
    intentTags: [
      'preferences',
      'settings',
      'profile',
      'language',
      'locale',
      'preferencias',
      'configuracion',
      'idioma',
      'perfil',
    ],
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
          enum: [...CANONICAL_LANGUAGE_CODES],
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
    intentTags: [
      'preference',
      'settings',
      'language',
      'tone',
      'guardrail',
      'idioma',
      'preferencia',
      'configurar',
      'bloquear',
    ],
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
        alias: { type: 'string', description: 'Short familiar alias (e.g. Mama, Cold Vault).' },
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
        federationHandle: {
          type: 'string',
          description: 'Optional SEP-2 federation handle (name*domain).',
        },
        sorobanDomain: {
          type: 'string',
          description: 'Optional Soroban .xlm domain name.',
        },
        notes: { type: 'string', description: 'Optional personal note.' },
      },
      required: ['alias'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.save_contact(args: { alias: string; displayName?: string; trust?: "trusted" | "watch" | "blocked"; bankDisplayName?: string; destinationCity?: string; stellarAddress?: string; arcAddress?: string; federationHandle?: string; sorobanDomain?: string; notes?: string }): Promise<{ contact: { slug: string; alias: string; displayName: string; trust: string }; supersededId: string | null }>',
    intentTags: [
      'contact',
      'alias',
      'address book',
      'contacto',
      'guardar contacto',
      'contato',
      'trust',
      'whitelist',
      'blocklist',
    ],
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
    intentTags: [
      'approvals',
      'pending',
      'hitl',
      'review',
      'aprobaciones',
      'pendientes',
      'aprovacoes',
      'pendentes',
    ],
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
    intentTags: ['approval', 'status', 'estado aprobacion', 'aprovacao'],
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
    intentTags: ['cancel', 'approval', 'abort', 'cancelar', 'anular', 'aprobacion'],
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
    intentTags: ['memory', 'recall', 'remember', 'history', 'memoria', 'recordar', 'lembrar'],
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
    intentTags: ['memory', 'remember', 'note', 'save note', 'recordar', 'guardar nota', 'anotar'],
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
    intentTags: ['session', 'context', 'whoami', 'workspace', 'actor', 'sesion', 'contexto'],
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
    intentTags: ['health', 'ping', 'selftest', 'diagnostics', 'diagnostico', 'salud'],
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
    intentTags: ['fiat', 'balance', 'saldo', 'usd', 'eur', 'available', 'fondos', 'dinero'],
  },
  {
    name: 'wallet.quote_remittance',
    toolset: 'wallet',
    description:
      'Quote an international remittance (Ecuador, Mexico, Colombia, LATAM corridors) in pure fiat showing send amount, fee, FX rate, and receive amount.',
    readOnly: true,
    destructive: false,
    uiResourceUri: 'ui://pasillo/quote-card',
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
        corridor: {
          type: 'string',
          description: 'Optional remittance corridor code (e.g. US-EC, EU-EC, US-MX, US-CO).',
        },
        receiveCountry: {
          type: 'string',
          description: 'Optional 2-letter ISO destination country code (default EC).',
        },
        payoutMethod: {
          type: 'string',
          enum: ['bank_deposit', 'cash_pickup', 'mobile_wallet', 'stellar_wallet'],
          description: 'Optional payout delivery method (default bank_deposit).',
        },
      },
      required: ['sendAmountCents'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.quote_remittance(args: { sendAmountCents: number; sendCurrency?: "USD" | "EUR"; corridor?: string; receiveCountry?: string; payoutMethod?: "bank_deposit" | "cash_pickup" | "mobile_wallet" | "stellar_wallet" }): Promise<{ quoteId: string; corridor: string; sendCurrency: "USD" | "EUR"; receiveCurrency: string; sendAmountCents: number; feeCents: number; receiveAmountCents: number; expiresAt: string }>',
    intentTags: [
      'quote',
      'remittance',
      'send money',
      'transfer',
      'fee',
      'cotizar',
      'remesa',
      'remessa',
      'enviar plata',
      'enviar dinero',
      'quito',
      'ecuador',
      'latam',
      'comision',
    ],
  },
  {
    name: 'wallet.prepare_remittance',
    toolset: 'wallet',
    description:
      'Stage a policy-checked fiat remittance (Ecuador Produbanco/Banco Pichincha or supported LATAM corridor) for WebAuthn passkey approval; never moves funds autonomously.',
    readOnly: false,
    destructive: true,
    uiResourceUri: 'ui://pasillo/approval-preview',
    inputSchema: {
      type: 'object',
      properties: {
        recipientName: { type: 'string', description: 'Recipient full name or contact alias.' },
        bankName: {
          type: 'string',
          description:
            'Destination bank or payout partner (e.g. Produbanco, Banco Pichincha, BBVA, Bancolombia).',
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
        corridor: {
          type: 'string',
          description: 'Optional remittance corridor code (e.g. US-EC, EU-EC, US-MX).',
        },
        beneficiaryId: {
          type: 'string',
          description: 'Optional saved beneficiary identifier.',
        },
        payoutMethod: {
          type: 'string',
          enum: ['bank_deposit', 'cash_pickup', 'mobile_wallet', 'stellar_wallet'],
          description: 'Optional payout delivery method (default bank_deposit).',
        },
        locale: {
          type: 'string',
          description: 'Optional customer locale for the approval preview (default es).',
        },
      },
      required: ['recipientName', 'bankName', 'sendAmountCents'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.prepare_remittance(args: { recipientName: string; bankName: string; destinationCity?: string; sendAmountCents: number; sendCurrency?: "USD" | "EUR"; corridor?: string; beneficiaryId?: string; payoutMethod?: "bank_deposit" | "cash_pickup" | "mobile_wallet" | "stellar_wallet"; locale?: string }): Promise<{ approval: { id: string; status: string; summary: string; amountCents: number; currency: string; expiresAt: string }; quote: { quoteId: string; feeCents: number; receiveAmountCents: number }; requiresPasskey: true }>',
    intentTags: [
      'remittance',
      'send money',
      'send',
      'transfer',
      'prepare',
      'enviar',
      'enviar plata',
      'enviar dinero',
      'enviar dinheiro',
      'plata',
      'dinero',
      'remesa',
      'remessa',
      'quito',
      'ecuador',
      'produbanco',
      'pichincha',
      'mom',
      'mama',
      'family',
      'familia',
    ],
  },
  {
    name: 'wallet.simulate_remittance',
    toolset: 'wallet',
    description:
      'Simulate policy checks, FX quote, compliance screening, and settlement route for a remittance without staging or moving funds.',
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
          description: 'Source 3-letter fiat currency code (default USD).',
        },
        corridor: {
          type: 'string',
          description: 'Optional remittance corridor code (e.g. US-EC, US-MX, EU-EC).',
        },
        receiveCountry: {
          type: 'string',
          description: 'Optional 2-letter destination ISO country code.',
        },
        payoutMethod: {
          type: 'string',
          enum: ['bank_deposit', 'cash_pickup', 'mobile_wallet', 'stellar_wallet'],
          description: 'Optional payout delivery method.',
        },
        recipientName: { type: 'string', description: 'Optional recipient display name.' },
        bankName: { type: 'string', description: 'Optional destination bank or payout partner.' },
        beneficiaryId: { type: 'string', description: 'Optional saved beneficiary ID.' },
      },
      required: ['sendAmountCents'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.simulate_remittance(args: { sendAmountCents: number; sendCurrency?: string; corridor?: string; receiveCountry?: string; payoutMethod?: "bank_deposit" | "cash_pickup" | "mobile_wallet" | "stellar_wallet"; recipientName?: string; bankName?: string; beneficiaryId?: string }): Promise<{ ok: boolean; corridor: string; sendAmountCents: number; feeCents: number; receiveAmountCents: number; receiveCurrency: string; policyAllowed: boolean; kycRequired: boolean; estimatedEtaMinutes: number; warnings: string[] }>',
    intentTags: [
      'simulate',
      'dry run',
      'preview',
      'remittance',
      'simular',
      'remesa',
      'remessa',
      'check limits',
    ],
  },
  {
    name: 'wallet.get_transfer_status',
    toolset: 'wallet',
    description:
      'Check live settlement status, delivery milestones, and payout tracking for a customer transfer or remittance.',
    readOnly: true,
    destructive: false,
    uiResourceUri: 'ui://pasillo/transfer-tracker',
    inputSchema: {
      type: 'object',
      properties: {
        transferId: { type: 'string', description: 'Optional Pasillo remittance or transfer ID.' },
        txHash: { type: 'string', description: 'Optional settlement transaction hash.' },
        approvalId: { type: 'string', description: 'Optional staged approval ID (apr_*).' },
        rail: {
          type: 'string',
          enum: ['stellar-testnet', 'stellar-mainnet', 'arc-testnet', 'avalanche-fuji'],
          description: 'Optional internal settlement rail (default stellar-testnet).',
        },
      },
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.get_transfer_status(args?: { transferId?: string; txHash?: string; approvalId?: string; rail?: "stellar-testnet" | "stellar-mainnet" | "arc-testnet" | "avalanche-fuji" }): Promise<{ found: boolean; transferId?: string; txHash?: string; status: "staged" | "pending" | "processing" | "confirmed" | "paid" | "failed"; stageLabel: string; confirmedAt?: string; failureReason?: string }>',
    intentTags: [
      'transfer status',
      'track',
      'tracker',
      'tracking',
      'where is my money',
      'estado envio',
      'rastrear',
      'seguimiento',
      'acompanhar',
      'llego el dinero',
    ],
  },
  {
    name: 'wallet.list_corridors',
    toolset: 'wallet',
    description:
      'List supported remittance corridors, payout countries, delivery rails (bank deposit, cash pickup, mobile wallet), fees, and transfer limits.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        sourceCountry: {
          type: 'string',
          description: 'Optional 2-letter ISO source country filter (e.g. US, ES).',
        },
        destinationCountry: {
          type: 'string',
          description: 'Optional 2-letter ISO destination country filter (e.g. EC, MX, CO).',
        },
        payoutMethod: {
          type: 'string',
          enum: ['bank_deposit', 'cash_pickup', 'mobile_wallet', 'stellar_wallet'],
          description: 'Optional payout method filter.',
        },
      },
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.list_corridors(args?: { sourceCountry?: string; destinationCountry?: string; payoutMethod?: "bank_deposit" | "cash_pickup" | "mobile_wallet" | "stellar_wallet" }): Promise<{ corridors: Array<{ code: string; sourceCountry: string; destinationCountry: string; sendCurrency: string; receiveCurrency: string; feeBps: number; minAmountCents: number; maxAmountCents: number; payoutMethods: string[] }>; count: number }>',
    intentTags: [
      'corridors',
      'countries',
      'routes',
      'corredores',
      'paises',
      'destinos',
      'where can i send',
      'a donde enviar',
    ],
  },
  {
    name: 'wallet.list_beneficiaries',
    toolset: 'wallet',
    description:
      'List saved remittance beneficiaries and payout destinations (bank accounts, cash pickup, mobile wallets) for the customer.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        countryCode: {
          type: 'string',
          description: 'Optional 2-letter ISO destination country filter.',
        },
        query: {
          type: 'string',
          description: 'Optional name, alias, or bank filter.',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          description: 'Max beneficiaries to return (default 25).',
        },
      },
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.list_beneficiaries(args?: { countryCode?: string; query?: string; limit?: number }): Promise<{ beneficiaries: Array<{ id: string; fullName: string; alias?: string; countryCode: string; payoutMethod: string; bankName?: string; accountLast4?: string; city?: string }>; count: number }>',
    intentTags: [
      'beneficiaries',
      'recipients',
      'beneficiarios',
      'destinatarios',
      'favorecidos',
      'saved recipients',
    ],
  },
  {
    name: 'wallet.save_beneficiary',
    toolset: 'wallet',
    description:
      'Save or update a remittance beneficiary with bank account, cash pickup, or mobile wallet payout details.',
    readOnly: false,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        beneficiaryId: {
          type: 'string',
          description: 'Optional existing beneficiary ID to update.',
        },
        fullName: { type: 'string', description: 'Beneficiary legal full name.' },
        alias: { type: 'string', description: 'Optional short nickname (e.g. Mom, Tia Rosa).' },
        countryCode: {
          type: 'string',
          description: '2-letter ISO destination country code (e.g. EC, MX, CO).',
        },
        payoutMethod: {
          type: 'string',
          enum: ['bank_deposit', 'cash_pickup', 'mobile_wallet', 'stellar_wallet'],
          description: 'Payout delivery rail.',
        },
        bankName: { type: 'string', description: 'Optional destination bank or cash network.' },
        accountType: {
          type: 'string',
          enum: ['savings', 'checking', 'clabe', 'wallet'],
          description: 'Optional bank account type.',
        },
        accountNumber: { type: 'string', description: 'Optional bank account, CLABE, or IBAN.' },
        documentId: {
          type: 'string',
          description: 'Optional national ID, cedula, RUC, CURP, or CPF.',
        },
        phoneNumber: { type: 'string', description: 'Optional beneficiary E.164 phone number.' },
        city: { type: 'string', description: 'Optional destination city.' },
        stellarAddress: { type: 'string', description: 'Optional Stellar G/C address.' },
      },
      required: ['fullName', 'countryCode', 'payoutMethod'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.save_beneficiary(args: { beneficiaryId?: string; fullName: string; alias?: string; countryCode: string; payoutMethod: "bank_deposit" | "cash_pickup" | "mobile_wallet" | "stellar_wallet"; bankName?: string; accountType?: "savings" | "checking" | "clabe" | "wallet"; accountNumber?: string; documentId?: string; phoneNumber?: string; city?: string; stellarAddress?: string }): Promise<{ beneficiary: { id: string; fullName: string; alias?: string; countryCode: string; payoutMethod: string; bankName?: string; accountLast4?: string } }>',
    intentTags: [
      'save beneficiary',
      'add recipient',
      'guardar beneficiario',
      'agregar destinatario',
      'cadastrar favorecido',
      'beneficiary',
    ],
  },
  {
    name: 'wallet.delete_beneficiary',
    toolset: 'wallet',
    description: 'Delete a saved remittance beneficiary belonging to the customer.',
    readOnly: false,
    destructive: true,
    inputSchema: {
      type: 'object',
      properties: {
        beneficiaryId: { type: 'string', description: 'Beneficiary identifier to remove.' },
      },
      required: ['beneficiaryId'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.delete_beneficiary(args: { beneficiaryId: string }): Promise<{ deleted: boolean; beneficiaryId: string }>',
    intentTags: [
      'delete beneficiary',
      'remove recipient',
      'eliminar beneficiario',
      'borrar destinatario',
      'excluir favorecido',
    ],
  },
  {
    name: 'wallet.get_kyc_status',
    toolset: 'wallet',
    description:
      'Read the customer identity verification (KYC) status, Didit compliance tier, and daily transfer limits.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.get_kyc_status(): Promise<{ customerId: string; kycStatus: "not_started" | "in_progress" | "in_review" | "approved" | "declined" | "expired"; tier: string; dailyLimitCents: number; countryCode?: string; updatedAt?: string }>',
    intentTags: [
      'kyc',
      'identity',
      'verify',
      'verification',
      'didit',
      'compliance',
      'identidad',
      'identidade',
      'verificar',
      'verificacion',
      'verificacao',
      'cedula',
      'pasaporte',
    ],
  },
  {
    name: 'wallet.start_kyc',
    toolset: 'wallet',
    description:
      'Start or resume a Didit identity verification (KYC) session and return a hosted verification URL.',
    readOnly: false,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        countryCode: {
          type: 'string',
          description: 'Optional 2-letter ISO issuing country code (e.g. EC, US, MX).',
        },
        locale: {
          type: 'string',
          description: 'Optional language or BCP-47 locale for the Didit flow.',
        },
        callbackUrl: {
          type: 'string',
          description: 'Optional HTTPS redirect URL after verification completes.',
        },
      },
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.start_kyc(args?: { countryCode?: string; locale?: string; callbackUrl?: string }): Promise<{ sessionId: string; verificationUrl: string; status: "not_started" | "in_progress" | "in_review" | "approved" | "declined" | "expired" }>',
    intentTags: [
      'kyc',
      'start kyc',
      'verify identity',
      'identity',
      'verification',
      'didit',
      'verificar identidad',
      'verificar identidade',
      'identidad',
      'verificacion',
      'documento',
      'cedula',
      'pasaporte',
    ],
  },
  {
    name: 'wallet.stage_payment_request',
    toolset: 'wallet',
    description:
      'Stage a peer-to-peer payment request (cobro) to collect funds from a contact over WhatsApp or shareable link for HITL approval.',
    readOnly: false,
    destructive: true,
    uiResourceUri: 'ui://pasillo/approval-preview',
    inputSchema: {
      type: 'object',
      properties: {
        amountCents: {
          type: 'integer',
          minimum: 1,
          description: 'Requested amount in integer cents.',
        },
        currency: {
          type: 'string',
          description: '3-letter fiat currency code (default USD).',
        },
        payerName: {
          type: 'string',
          description: 'Optional name or alias of the person being requested to pay.',
        },
        payerWaId: {
          type: 'string',
          description: 'Optional payer WhatsApp ID (E.164 digits).',
        },
        memo: {
          type: 'string',
          description: 'Optional note describing what the payment request is for.',
        },
        expiresInHours: {
          type: 'integer',
          minimum: 1,
          maximum: 720,
          description: 'Optional expiry window in hours (default 72).',
        },
      },
      required: ['amountCents'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.stage_payment_request(args: { amountCents: number; currency?: string; payerName?: string; payerWaId?: string; memo?: string; expiresInHours?: number }): Promise<{ approval: { id: string; actionType: "wallet.payment_request"; summary: string; amountCents: number; currency: string; status: string }; requestId: string }>',
    intentTags: [
      'payment_request',
      'payment request',
      'request money',
      'collect',
      'cobrar',
      'cobro',
      'pedir dinero',
      'pedir plata',
      'solicitar pago',
      'cobranca',
    ],
  },
  {
    name: 'wallet.detect_topup_operator',
    toolset: 'wallet',
    description:
      'Detect the mobile carrier operator and available airtime or data top-up amounts for a phone number (e.g. Claro, Movistar, Telcel, Tigo).',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        phoneNumber: {
          type: 'string',
          description: 'Recipient phone number in E.164 or local format.',
        },
        countryCode: {
          type: 'string',
          description: 'Optional 2-letter ISO country code hint (e.g. EC, MX, CO).',
        },
      },
      required: ['phoneNumber'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.detect_topup_operator(args: { phoneNumber: string; countryCode?: string }): Promise<{ phoneNumber: string; countryCode: string; operatorId: string; operatorName: string; currency: string; suggestedAmountsCents: number[]; minAmountCents: number; maxAmountCents: number }>',
    intentTags: [
      'topup',
      'airtime',
      'mobile',
      'carrier',
      'operator',
      'recarga',
      'recargar',
      'saldo',
      'tiempo aire',
      'claro',
      'movistar',
      'telcel',
      'tigo',
      'tuenti',
      'celular',
      'operadora',
    ],
  },
  {
    name: 'wallet.stage_topup',
    toolset: 'wallet',
    description:
      'Stage a mobile airtime or data top-up (recarga de saldo) for Face ID / HITL approval; never charges funds autonomously.',
    readOnly: false,
    destructive: true,
    uiResourceUri: 'ui://pasillo/approval-preview',
    inputSchema: {
      type: 'object',
      properties: {
        phoneNumber: {
          type: 'string',
          description: 'Recipient mobile phone number in E.164 or local format.',
        },
        amountCents: {
          type: 'integer',
          minimum: 100,
          description: 'Top-up amount in integer cents.',
        },
        currency: {
          type: 'string',
          description: '3-letter currency code (default USD).',
        },
        operatorId: {
          type: 'string',
          description: 'Optional carrier operator ID from wallet.detect_topup_operator.',
        },
        countryCode: {
          type: 'string',
          description: 'Optional 2-letter ISO country code.',
        },
        recipientName: {
          type: 'string',
          description: 'Optional recipient display name.',
        },
      },
      required: ['phoneNumber', 'amountCents'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.stage_topup(args: { phoneNumber: string; amountCents: number; currency?: string; operatorId?: string; countryCode?: string; recipientName?: string }): Promise<{ approval: { id: string; actionType: "wallet.mobile_topup"; summary: string; amountCents: number; currency: string; status: string }; operatorName: string }>',
    intentTags: [
      'topup',
      'airtime',
      'mobile',
      'recharge',
      'recarga',
      'recargar',
      'saldo',
      'tiempo aire',
      'claro',
      'movistar',
      'telcel',
      'tigo',
      'tuenti',
      'celular',
      'datos',
    ],
  },
  {
    name: 'wallet.list_billers',
    toolset: 'wallet',
    description:
      'Search supported utility, electricity, water, internet, gas, and telecom billers by country or category.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        countryCode: {
          type: 'string',
          description: 'Optional 2-letter ISO country code filter (e.g. EC, MX, CO).',
        },
        category: {
          type: 'string',
          enum: ['electricity', 'water', 'internet', 'telecom', 'gas', 'tv', 'government', 'other'],
          description: 'Optional utility category filter.',
        },
        query: {
          type: 'string',
          description: 'Optional biller name or keyword filter (e.g. CFE, CNEL, agua, luz).',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          description: 'Max billers to return (default 20).',
        },
      },
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.list_billers(args?: { countryCode?: string; category?: "electricity" | "water" | "internet" | "telecom" | "gas" | "tv" | "government" | "other"; query?: string; limit?: number }): Promise<{ billers: Array<{ id: string; name: string; countryCode: string; category: string; currency: string; accountReferenceLabel: string }>; count: number }>',
    intentTags: [
      'bill',
      'biller',
      'billers',
      'utility',
      'utilities',
      'electricity',
      'water',
      'internet',
      'luz',
      'agua',
      'recibo',
      'factura',
      'servicio',
      'servicios',
      'conta',
      'boleto',
      'cfe',
      'cnel',
    ],
  },
  {
    name: 'wallet.stage_bill_payment',
    toolset: 'wallet',
    description:
      'Stage a utility or service bill payment (luz, agua, internet, telefono) for Face ID / HITL approval; never debits funds autonomously.',
    readOnly: false,
    destructive: true,
    uiResourceUri: 'ui://pasillo/approval-preview',
    inputSchema: {
      type: 'object',
      properties: {
        billerId: {
          type: 'string',
          description: 'Biller identifier from wallet.list_billers.',
        },
        accountReference: {
          type: 'string',
          description: 'Customer service contract, meter, or bill reference number.',
        },
        amountCents: {
          type: 'integer',
          minimum: 100,
          description: 'Bill payment amount in integer cents.',
        },
        currency: {
          type: 'string',
          description: '3-letter currency code (default USD).',
        },
        countryCode: {
          type: 'string',
          description: 'Optional 2-letter ISO country code.',
        },
        billerName: {
          type: 'string',
          description: 'Optional human-readable biller display name.',
        },
      },
      required: ['billerId', 'accountReference', 'amountCents'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.stage_bill_payment(args: { billerId: string; accountReference: string; amountCents: number; currency?: string; countryCode?: string; billerName?: string }): Promise<{ approval: { id: string; actionType: "wallet.bill_payment"; summary: string; amountCents: number; currency: string; status: string }; billerId: string }>',
    intentTags: [
      'bill',
      'biller',
      'pay bill',
      'utility',
      'electricity',
      'water',
      'internet',
      'luz',
      'agua',
      'recibo',
      'recibo de luz',
      'factura',
      'servicio',
      'servicios',
      'pagar luz',
      'pagar agua',
      'pagar factura',
      'pagar conta',
    ],
  },
  {
    name: 'wallet.stage_card_onramp',
    toolset: 'wallet',
    description:
      'Stage a debit card, Apple Pay, or Google Pay on-ramp session to fund the customer wallet in USD or EUR for HITL confirmation.',
    readOnly: false,
    destructive: true,
    inputSchema: {
      type: 'object',
      properties: {
        amountCents: {
          type: 'integer',
          minimum: 500,
          description: 'Funding amount in integer cents (minimum 500).',
        },
        currency: {
          type: 'string',
          enum: ['USD', 'EUR'],
          description: 'Source fiat currency (default USD).',
        },
        paymentMethod: {
          type: 'string',
          enum: ['debit_card', 'apple_pay', 'google_pay', 'bank_ach'],
          description: 'Funding payment method (default debit_card).',
        },
        countryCode: {
          type: 'string',
          description: 'Optional 2-letter ISO billing country code.',
        },
      },
      required: ['amountCents'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.stage_card_onramp(args: { amountCents: number; currency?: "USD" | "EUR"; paymentMethod?: "debit_card" | "apple_pay" | "google_pay" | "bank_ach"; countryCode?: string }): Promise<{ approval: { id: string; actionType: "wallet.card_onramp"; summary: string; amountCents: number; currency: string; status: string }; checkoutSessionId: string }>',
    intentTags: [
      'onramp',
      'card',
      'debit card',
      'apple pay',
      'google pay',
      'fund',
      'add money',
      'deposit',
      'tarjeta',
      'cartao',
      'fondear',
      'depositar',
      'agregar fondos',
    ],
  },
  {
    name: 'wallet.get_receipt',
    toolset: 'wallet',
    description:
      'Fetch a shareable payment or remittance receipt (comprobante) with reference code, fees, FX rate, and settlement timestamp.',
    readOnly: true,
    destructive: false,
    uiResourceUri: 'ui://pasillo/receipt',
    inputSchema: {
      type: 'object',
      properties: {
        receiptId: { type: 'string', description: 'Optional receipt identifier.' },
        transferId: { type: 'string', description: 'Optional transfer or remittance ID.' },
        approvalId: { type: 'string', description: 'Optional approval identifier (apr_*).' },
        txHash: { type: 'string', description: 'Optional settlement transaction hash.' },
        locale: { type: 'string', description: 'Optional receipt language or BCP-47 locale.' },
      },
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.get_receipt(args?: { receiptId?: string; transferId?: string; approvalId?: string; txHash?: string; locale?: string }): Promise<{ found: boolean; receipt: { receiptId: string; referenceCode: string; status: string; recipientName: string; sendAmountCents: number; sendCurrency: string; feeCents: number; receiveAmountCents: number; receiveCurrency: string; createdAt: string; shareableUrl?: string } | null }>',
    intentTags: [
      'receipt',
      'voucher',
      'proof of payment',
      'comprobante',
      'comprovante',
      'constancia',
      'justificante',
      'resguardo',
    ],
  },
  {
    name: 'wallet.get_referral_summary',
    toolset: 'wallet',
    description:
      'Read the customer referral invite code, shareable link, invited friends count, and fee-free reward credits.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.get_referral_summary(): Promise<{ customerId: string; referralCode: string; shareUrl: string; invitedCount: number; qualifiedCount: number; rewardCreditCents: number; currency: string }>',
    intentTags: [
      'referral',
      'referrals',
      'invite',
      'reward',
      'bonus',
      'referido',
      'referidos',
      'invitar',
      'invitacion',
      'indicacao',
      'recompensa',
    ],
  },
  {
    name: 'wallet.stage_session_delegation',
    toolset: 'wallet',
    description:
      'Stage a scoped Soroban session key delegation with per-tx cap, daily cap, allowed actions, and expiry for passkey HITL approval.',
    readOnly: false,
    destructive: true,
    uiResourceUri: 'ui://pasillo/approval-preview',
    inputSchema: {
      type: 'object',
      properties: {
        delegateLabel: {
          type: 'string',
          description: 'Human-readable label for the delegated session or recurring rule.',
        },
        maxPerTxCents: {
          type: 'integer',
          minimum: 100,
          description: 'Per-transaction spending cap in integer cents.',
        },
        maxDailyCents: {
          type: 'integer',
          minimum: 100,
          description: 'Daily aggregate spending cap in integer cents.',
        },
        currency: {
          type: 'string',
          description: '3-letter currency code (default USD).',
        },
        expiresInHours: {
          type: 'integer',
          minimum: 1,
          maximum: 720,
          description: 'Delegation expiry in hours (default 168).',
        },
        allowedActions: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional allowlist of permitted action scopes.',
        },
        allowedRecipients: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional allowlist of beneficiary IDs or addresses.',
        },
        recurrence: {
          type: 'string',
          enum: ['one_time', 'daily', 'weekly', 'monthly'],
          description: 'Optional recurring cadence.',
        },
      },
      required: ['delegateLabel', 'maxPerTxCents', 'maxDailyCents'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.stage_session_delegation(args: { delegateLabel: string; maxPerTxCents: number; maxDailyCents: number; currency?: string; expiresInHours?: number; allowedActions?: string[]; allowedRecipients?: string[]; recurrence?: "one_time" | "daily" | "weekly" | "monthly" }): Promise<{ approval: { id: string; actionType: "wallet.session_delegation"; summary: string; amountCents: number; currency: string; status: string }; delegationId: string; expiresAt: string }>',
    intentTags: [
      'session_delegation',
      'session key',
      'delegation',
      'delegate',
      'recurring',
      'autopay',
      'permission',
      'allowance',
      'delegar',
      'delegacion',
      'delegacao',
      'permiso',
      'permissao',
      'recurrente',
      'recorrente',
      'pago recurrente',
    ],
  },
  {
    name: 'wallet.list_session_delegations',
    toolset: 'wallet',
    description:
      'List active, pending, expired, or revoked Soroban session key delegations and recurring spending permissions.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['pending', 'active', 'expired', 'revoked'],
          description: 'Optional delegation status filter.',
        },
      },
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.list_session_delegations(args?: { status?: "pending" | "active" | "expired" | "revoked" }): Promise<{ delegations: Array<{ id: string; delegateLabel: string; maxPerTxCents: number; maxDailyCents: number; currency: string; status: string; expiresAt: string }>; count: number }>',
    intentTags: [
      'session_delegation',
      'session key',
      'delegation',
      'delegations',
      'permissions',
      'recurring',
      'delegaciones',
      'permisos',
      'permissoes',
      'recurrente',
    ],
  },
  {
    name: 'wallet.revoke_session_delegation',
    toolset: 'wallet',
    description:
      'Revoke an active or pending Soroban session key delegation immediately so delegated spending stops.',
    readOnly: false,
    destructive: true,
    inputSchema: {
      type: 'object',
      properties: {
        delegationId: { type: 'string', description: 'Session delegation identifier to revoke.' },
        reason: { type: 'string', description: 'Optional reason for revocation.' },
      },
      required: ['delegationId'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.revoke_session_delegation(args: { delegationId: string; reason?: string }): Promise<{ revoked: boolean; delegationId: string; status: "revoked" }>',
    intentTags: [
      'session_delegation',
      'session key',
      'revoke',
      'delegation',
      'cancel permission',
      'revocar',
      'revogar',
      'quitar permiso',
      'cancelar recurrente',
    ],
  },
  {
    name: 'wallet.screen_counterparty',
    toolset: 'wallet',
    description:
      'Screen a Stellar address, handle, or recipient against personal policy, saved handles, and Stellar Raven risk intelligence.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        address: { type: 'string', description: 'Optional Stellar G/C or EVM 0x address.' },
        handle: {
          type: 'string',
          description: 'Optional SEP-2 federation handle or .xlm domain.',
        },
        counterparty: { type: 'string', description: 'Optional counterparty name or alias.' },
        amountCents: {
          type: 'integer',
          minimum: 0,
          description: 'Optional transfer amount in integer cents.',
        },
        currency: { type: 'string', description: 'Optional 3-letter currency code.' },
        memo: { type: 'string', description: 'Optional transaction memo.' },
        network: {
          type: 'string',
          enum: ['stellar-testnet', 'stellar-mainnet'],
          description: 'Optional Stellar network target.',
        },
        locale: { type: 'string', description: 'Optional response language or BCP-47 locale.' },
      },
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.screen_counterparty(args?: { address?: string; handle?: string; counterparty?: string; amountCents?: number; currency?: string; memo?: string; network?: "stellar-testnet" | "stellar-mainnet"; locale?: string }): Promise<{ blocked: boolean; riskLevel: "low" | "medium" | "high"; resolvedAddress?: string; handle?: string; securityWarnings: string[] }>',
    intentTags: [
      'screen',
      'risk',
      'fraud',
      'scam',
      'security',
      'raven',
      'counterparty',
      'riesgo',
      'estafa',
      'seguridad',
      'golpe',
    ],
  },
  {
    name: 'wallet.explain_activity',
    toolset: 'wallet',
    description:
      'Look up a Stellar transaction hash and return a localized plain-language explanation with zero crypto jargon.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        txHash: { type: 'string', description: '64-character Stellar transaction hash.' },
        accountAddress: {
          type: 'string',
          description: 'Optional viewer Stellar G/C account address.',
        },
        network: {
          type: 'string',
          enum: ['stellar-testnet', 'stellar-mainnet'],
          description: 'Optional Stellar network target.',
        },
        locale: { type: 'string', description: 'Optional response language or BCP-47 locale.' },
      },
      required: ['txHash'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.explain_activity(args: { txHash: string; accountAddress?: string; network?: "stellar-testnet" | "stellar-mainnet"; locale?: string }): Promise<{ found: boolean; title: string; explanation: string; transaction: { found: boolean; txHash: string; network: string; status: string; kind: string; explorerUrl: string } }>',
    intentTags: [
      'explain',
      'activity',
      'transaction',
      'txhash',
      'explicar',
      'movimiento',
      'transaccion',
      'transacao',
    ],
  },
  {
    name: 'wallet.resolve_handle',
    toolset: 'wallet',
    description:
      'Resolve a Stellar SEP-2 federation handle (name*domain) or Soroban .xlm domain and flag destination changes.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        handle: { type: 'string', description: 'Federation handle or .xlm domain.' },
        network: {
          type: 'string',
          enum: ['stellar-testnet', 'stellar-mainnet'],
          description: 'Optional Stellar network target.',
        },
        locale: { type: 'string', description: 'Optional response language or BCP-47 locale.' },
      },
      required: ['handle'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.resolve_handle(args: { handle: string; network?: "stellar-testnet" | "stellar-mainnet"; locale?: string }): Promise<{ ok: boolean; handle: string; accountId?: string; warnings: string[]; summary?: string }>',
    intentTags: ['handle', 'federation', 'domain', 'xlm', 'resolver', 'dominio', 'sep2'],
  },
  {
    name: 'wallet.discover_anchors',
    toolset: 'wallet',
    description:
      'List verified Stellar SEP-24 cash-in/cash-out anchors and optionally inspect a live anchor stellar.toml.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        network: {
          type: 'string',
          enum: ['stellar-testnet', 'stellar-mainnet'],
          description: 'Optional Stellar network filter.',
        },
        domain: {
          type: 'string',
          description: 'Optional public anchor hostname to inspect via stellar.toml.',
        },
      },
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.discover_anchors(args?: { network?: "stellar-testnet" | "stellar-mainnet"; domain?: string }): Promise<{ network: string; anchors: Array<{ id: string; name: string; domain: string; network: string; region: string; assets: string[] }>; count: number }>',
    intentTags: [
      'anchor',
      'anchors',
      'cash',
      'cashout',
      'sep24',
      'efectivo',
      'tienda',
      'retiro',
      'retirar',
      'saque',
      'ventanilla',
    ],
  },
  {
    name: 'wallet.list_savings_vaults',
    toolset: 'wallet',
    description:
      'List pinned Stellar savings vaults (DeFindex, Blend) with estimated APY and active customer positions.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        network: {
          type: 'string',
          enum: ['stellar-testnet', 'stellar-mainnet'],
          description: 'Optional Stellar network filter.',
        },
      },
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.list_savings_vaults(args?: { network?: "stellar-testnet" | "stellar-mainnet" }): Promise<{ network: string; vaults: Array<{ id: string; protocol: string; name: string; contractId: string; asset: string; apyBpsEstimate: number }>; positions: Array<{ id: string; protocol: string; vaultAddress: string; usdEquivalentCents: number; apyBps: number }>; count: number }>',
    intentTags: [
      'savings',
      'vault',
      'yield',
      'apy',
      'defindex',
      'blend',
      'ahorro',
      'ahorros',
      'poupanca',
      'rendimiento',
    ],
  },
  {
    name: 'wallet.get_spending_policy',
    toolset: 'wallet',
    description:
      'Read the customer on-chain spending limit policy and personal memory security policy.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.get_spending_policy(): Promise<{ customerId: string; walletFound: boolean; onchainPolicy: Record<string, string | number | boolean | null>; personalSecurity: { warnOnUnfamiliarAddress: boolean; requireExplicitConfirmAboveCents?: number } | null }>',
    intentTags: ['spending', 'limit', 'policy', 'cap', 'limite', 'tope', 'gasto', 'politica'],
  },
  {
    name: 'wallet.list_guardians',
    toolset: 'wallet',
    description: 'List configured social recovery guardians for the customer passkey wallet.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.list_guardians(): Promise<{ customerId: string; guardians: Array<{ id: string; guardianLabel: string; signerKey: string; policyType: string; weight: number; status: string }>; count: number }>',
    intentTags: ['guardians', 'recovery', 'social recovery', 'guardianes', 'guardioes', 'respaldo'],
  },
  {
    name: 'wallet.list_payment_links',
    toolset: 'wallet',
    description: 'List claimable payment links and payment requests created by the customer.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          description: 'Max links to return (default 20).',
        },
      },
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.list_payment_links(args?: { limit?: number }): Promise<{ customerId: string; links: Array<{ id: string; kind: string; amountCents: number; currency: string; status: string; expiresAt: string }>; count: number }>',
    intentTags: ['payment links', 'claimable', 'links', 'enlaces de pago', 'links de pagamento'],
  },
  {
    name: 'wallet.list_rate_alerts',
    toolset: 'wallet',
    description: 'List FX rate alerts configured for the customer.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['active', 'triggered', 'paused', 'cancelled'],
          description: 'Optional status filter.',
        },
        baseCurrency: { type: 'string', description: 'Optional 3-letter base currency filter.' },
        quoteCurrency: { type: 'string', description: 'Optional 3-letter quote currency filter.' },
      },
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.list_rate_alerts(args?: { status?: "active" | "triggered" | "paused" | "cancelled"; baseCurrency?: string; quoteCurrency?: string }): Promise<{ customerId: string; alerts: Array<{ id: string; baseCurrency: string; quoteCurrency: string; direction: "above" | "below"; targetRateMicros: number; status: string }>; count: number }>',
    intentTags: ['rate alerts', 'fx alert', 'alertas', 'tipo de cambio', 'tasa', 'cotacao'],
  },
  {
    name: 'wallet.quote_stellar_fx',
    toolset: 'wallet',
    description:
      'Quote a live Stellar-native DEX path payment for supported Stellar pairs (USDC, XLM, EURC).',
    readOnly: true,
    destructive: false,
    uiResourceUri: 'ui://pasillo/quote-card',
    inputSchema: {
      type: 'object',
      properties: {
        sourceAsset: {
          type: 'string',
          enum: ['USDC', 'XLM', 'EURC', 'USD', 'EUR'],
          description: 'Source asset code.',
        },
        destinationAsset: {
          type: 'string',
          enum: ['USDC', 'XLM', 'EURC', 'USD', 'EUR'],
          description: 'Destination asset code.',
        },
        sourceAmount: { type: 'string', description: 'Source decimal amount (e.g. "100.00").' },
        amountCents: {
          type: 'integer',
          minimum: 1,
          description: 'Alternative integer cents amount.',
        },
        network: {
          type: 'string',
          enum: ['stellar-testnet', 'stellar-mainnet'],
          description: 'Optional Stellar network target.',
        },
      },
      required: ['sourceAsset', 'destinationAsset'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.quote_stellar_fx(args: { sourceAsset: string; destinationAsset: string; sourceAmount?: string; amountCents?: number; network?: "stellar-testnet" | "stellar-mainnet" }): Promise<{ quote: { ok: boolean; routeKind: "stellar_native_path"; network: string; sourceAsset: string; destinationAsset: string; sourceAmount: string; destinationAmount: string; effectiveRate: string; hopCount: number; settlementSeconds: 5 } }>',
    intentTags: [
      'fx',
      'quote',
      'rate',
      'swap',
      'dex',
      'cotizar',
      'tipo de cambio',
      'tasa de cambio',
      'usdc',
      'eurc',
      'xlm',
    ],
  },
  {
    name: 'wallet.stage_payment_link',
    toolset: 'wallet',
    description:
      'Stage a claimable payment link or payment request for Face ID approval; never moves funds autonomously.',
    readOnly: false,
    destructive: true,
    inputSchema: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: ['claimable_link', 'payment_request'],
          description: 'Link kind (default claimable_link).',
        },
        amountCents: {
          type: 'integer',
          minimum: 1,
          description: 'Payment amount in integer cents.',
        },
        currency: { type: 'string', description: '3-letter currency code (default USD).' },
        recipientName: { type: 'string', description: 'Optional recipient display hint.' },
        expiresInHours: {
          type: 'integer',
          minimum: 1,
          maximum: 720,
          description: 'Link expiry in hours (default 72).',
        },
      },
      required: ['amountCents'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.stage_payment_link(args: { kind?: "claimable_link" | "payment_request"; amountCents: number; currency?: string; recipientName?: string; expiresInHours?: number }): Promise<{ approval: { id: string; actionType: "wallet.claimable_payment_link"; summary: string; amountCents: number; currency: string; status: string }; paymentLink: { id: string; kind: string; amountCents: number; currency: string; status: string; expiresAt: string } }>',
    intentTags: [
      'payment link',
      'claimable link',
      'share link',
      'enlace de pago',
      'link de pagamento',
    ],
  },
  {
    name: 'wallet.stage_spending_limit',
    toolset: 'wallet',
    description:
      'Stage an on-chain spending policy update for Face ID approval; never updates on-chain rules autonomously.',
    readOnly: false,
    destructive: true,
    inputSchema: {
      type: 'object',
      properties: {
        dailyLimitCents: {
          type: 'integer',
          minimum: 1,
          description: 'Daily spending cap in integer cents.',
        },
        singleTxLimitCents: {
          type: 'integer',
          minimum: 1,
          description: 'Optional per-transaction cap in integer cents.',
        },
        currency: { type: 'string', description: '3-letter currency code (default USD).' },
      },
      required: ['dailyLimitCents'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.stage_spending_limit(args: { dailyLimitCents: number; singleTxLimitCents?: number; currency?: string }): Promise<{ approval: { id: string; actionType: "wallet.update_spending_policy"; summary: string; amountCents: number; currency: string; status: string } }>',
    intentTags: ['spending limit', 'daily limit', 'cap', 'limite diario', 'tope de gasto'],
  },
  {
    name: 'wallet.stage_guardian',
    toolset: 'wallet',
    description:
      'Stage adding a social recovery guardian for Face ID approval; never alters wallet signers autonomously.',
    readOnly: false,
    destructive: true,
    inputSchema: {
      type: 'object',
      properties: {
        guardianLabel: { type: 'string', description: 'Human-readable guardian name.' },
        guardianWaId: { type: 'string', description: 'Optional guardian WhatsApp ID.' },
        signerKey: { type: 'string', description: 'Guardian Stellar G/C signer address.' },
        threshold: {
          type: 'integer',
          minimum: 1,
          maximum: 15,
          description: 'Optional recovery signer threshold (default 1).',
        },
        weight: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          description: 'Optional guardian voting weight (default 1).',
        },
      },
      required: ['guardianLabel', 'signerKey'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.stage_guardian(args: { guardianLabel: string; guardianWaId?: string; signerKey: string; threshold?: number; weight?: number }): Promise<{ approval: { id: string; actionType: "wallet.add_guardian"; summary: string; status: string }; guardian: { id: string; guardianLabel: string; signerKey: string; status: string } }>',
    intentTags: ['guardian', 'add guardian', 'social recovery', 'agregar guardian', 'guardiao'],
  },
  {
    name: 'wallet.stage_recovery_request',
    toolset: 'wallet',
    description:
      'Stage a timelocked passkey wallet recovery request (timelockSeconds >= 86400) for HITL approval.',
    readOnly: false,
    destructive: true,
    inputSchema: {
      type: 'object',
      properties: {
        reason: { type: 'string', description: 'Reason for initiating wallet recovery.' },
        guardianApprovals: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of guardian approval references.',
        },
        timelockSeconds: {
          type: 'integer',
          minimum: 86_400,
          description: 'Timelock delay in seconds (minimum 86400).',
        },
      },
      required: ['reason'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.stage_recovery_request(args: { reason: string; guardianApprovals?: string[]; timelockSeconds?: number }): Promise<{ approval: { id: string; actionType: "wallet.initiate_recovery"; summary: string; status: string } }>',
    intentTags: ['recovery', 'lost phone', 'passkey recovery', 'recuperar cuenta', 'recuperacao'],
  },
  {
    name: 'wallet.stage_anchor_cashout',
    toolset: 'wallet',
    description:
      'Stage a Stellar SEP-24 anchor cash-out session for Face ID approval; never moves funds autonomously.',
    readOnly: false,
    destructive: true,
    inputSchema: {
      type: 'object',
      properties: {
        anchorDomain: { type: 'string', description: 'Verified public anchor domain.' },
        amountCents: {
          type: 'integer',
          minimum: 1,
          description: 'Cash-out amount in integer cents.',
        },
        currency: { type: 'string', description: '3-letter currency code (default USD).' },
        destinationCity: { type: 'string', description: 'Optional destination city or country.' },
        kind: {
          type: 'string',
          enum: ['withdraw', 'deposit'],
          description: 'SEP-24 flow kind (default withdraw).',
        },
      },
      required: ['anchorDomain', 'amountCents'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.stage_anchor_cashout(args: { anchorDomain: string; amountCents: number; currency?: string; destinationCity?: string; kind?: "withdraw" | "deposit" }): Promise<{ approval: { id: string; actionType: "wallet.anchor_cashout"; summary: string; amountCents: number; currency: string; status: string }; anchorSession: { id: string; anchorDomain: string; kind: string; amountCents: number; status: string } }>',
    intentTags: [
      'cashout',
      'cash',
      'anchor',
      'withdraw',
      'pickup',
      'efectivo',
      'retiro',
      'retirar',
      'tienda',
      'saque',
      'sep24',
    ],
  },
  {
    name: 'wallet.stage_savings_deposit',
    toolset: 'wallet',
    description:
      'Stage a deposit into a pinned Stellar savings vault (DeFindex or Blend) for Face ID approval.',
    readOnly: false,
    destructive: true,
    inputSchema: {
      type: 'object',
      properties: {
        vaultId: {
          type: 'string',
          description: 'Pinned vault ID, protocol name (defindex/blend), or contract address.',
        },
        amountCents: {
          type: 'integer',
          minimum: 1,
          description: 'Deposit amount in integer cents.',
        },
        currency: { type: 'string', description: 'Optional 3-letter currency code (default USD).' },
        network: {
          type: 'string',
          enum: ['stellar-testnet', 'stellar-mainnet'],
          description: 'Optional Stellar network target.',
        },
      },
      required: ['vaultId', 'amountCents'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.stage_savings_deposit(args: { vaultId: string; amountCents: number; currency?: string; network?: "stellar-testnet" | "stellar-mainnet" }): Promise<{ approval: { id: string; actionType: "wallet.yield_deposit"; summary: string; amountCents: number; currency: string; status: string }; vault: { id: string; protocol: string; name: string; contractId: string; apyBpsEstimate: number } }>',
    intentTags: [
      'savings',
      'deposit',
      'yield',
      'vault',
      'earn',
      'ahorrar',
      'ahorro',
      'poupanca',
      'depositar ahorro',
    ],
  },
  {
    name: 'wallet.stage_savings_withdraw',
    toolset: 'wallet',
    description:
      'Stage a withdrawal from a pinned Stellar savings vault for Face ID approval; never moves funds autonomously.',
    readOnly: false,
    destructive: true,
    inputSchema: {
      type: 'object',
      properties: {
        vaultId: {
          type: 'string',
          description: 'Pinned vault ID, protocol name (defindex/blend), or contract address.',
        },
        amountCents: {
          type: 'integer',
          minimum: 1,
          description: 'Withdrawal amount in integer cents.',
        },
        currency: { type: 'string', description: 'Optional 3-letter currency code (default USD).' },
        network: {
          type: 'string',
          enum: ['stellar-testnet', 'stellar-mainnet'],
          description: 'Optional Stellar network target.',
        },
      },
      required: ['vaultId', 'amountCents'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.stage_savings_withdraw(args: { vaultId: string; amountCents: number; currency?: string; network?: "stellar-testnet" | "stellar-mainnet" }): Promise<{ approval: { id: string; actionType: "wallet.yield_withdraw"; summary: string; amountCents: number; currency: string; status: string }; vault: { id: string; protocol: string; name: string; contractId: string; apyBpsEstimate: number } }>',
    intentTags: ['savings', 'withdraw', 'yield', 'vault', 'retirar ahorro', 'resgatar poupanca'],
  },
  {
    name: 'wallet.set_rate_alert',
    toolset: 'wallet',
    description:
      'Save an FX rate alert in the store and persist a summary note in personal wallet memory.',
    readOnly: false,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        baseCurrency: { type: 'string', description: 'Base 3-letter currency code (e.g. USD).' },
        quoteCurrency: { type: 'string', description: 'Quote 3-letter currency code (e.g. EUR).' },
        direction: {
          type: 'string',
          enum: ['above', 'below'],
          description: 'Trigger direction relative to target rate.',
        },
        targetRate: { type: 'number', description: 'Target decimal exchange rate (e.g. 0.92).' },
        targetRateMicros: {
          type: 'integer',
          minimum: 1,
          description: 'Alternative target rate in millionths (rate * 1,000,000).',
        },
      },
      required: ['baseCurrency', 'quoteCurrency', 'direction'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.set_rate_alert(args: { baseCurrency: string; quoteCurrency: string; direction: "above" | "below"; targetRate?: number; targetRateMicros?: number }): Promise<{ alert: { id: string; baseCurrency: string; quoteCurrency: string; direction: "above" | "below"; targetRateMicros: number; status: string }; summary: string }>',
    intentTags: [
      'rate alert',
      'fx alert',
      'notify rate',
      'alerta cambio',
      'avisar tasa',
      'alerta cotacao',
    ],
  },
] as const;

export const CANONICAL_TOOL_BY_NAME: ReadonlyMap<string, CanonicalToolDescriptor> = new Map(
  CANONICAL_TOOL_CATALOG.map((tool) => [tool.name, tool])
);

export function getCanonicalTool(name: string): CanonicalToolDescriptor | undefined {
  return CANONICAL_TOOL_BY_NAME.get(name);
}

export function filterCanonicalCatalog<T extends CanonicalToolDescriptor>(
  catalog: readonly T[],
  options: {
    readonly toolsets?: readonly KnownToolset[];
    readonly readOnly?: boolean;
  }
): T[] {
  const allowedToolsets =
    options.toolsets && options.toolsets.length > 0 ? new Set<string>(options.toolsets) : null;
  return catalog.filter((tool) => {
    if (options.readOnly && !tool.readOnly) return false;
    if (allowedToolsets && !allowedToolsets.has(tool.toolset)) return false;
    return true;
  });
}

const MULTILINGUAL_STOPWORDS: ReadonlySet<string> = new Set([
  'a',
  'al',
  'an',
  'and',
  'as',
  'at',
  'by',
  'com',
  'con',
  'da',
  'das',
  'de',
  'del',
  'do',
  'dos',
  'e',
  'el',
  'em',
  'en',
  'for',
  'from',
  'i',
  'in',
  'is',
  'la',
  'las',
  'le',
  'lo',
  'los',
  'me',
  'meu',
  'mi',
  'minha',
  'mis',
  'my',
  'na',
  'no',
  'o',
  'of',
  'on',
  'or',
  'os',
  'para',
  'por',
  'que',
  'the',
  'to',
  'um',
  'uma',
  'un',
  'una',
  'with',
  'y',
]);

const PHRASE_SYNONYMS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['tiempo aire', ['topup', 'airtime', 'mobile']],
  ['send money', ['remittance', 'transfer']],
  ['enviar plata', ['remittance', 'transfer']],
  ['enviar dinero', ['remittance', 'transfer']],
  ['enviar dinheiro', ['remittance', 'transfer']],
  ['mandar plata', ['remittance', 'transfer']],
  ['mandar dinero', ['remittance', 'transfer']],
  ['recibo de luz', ['bill', 'biller', 'electricity']],
  ['recibo de agua', ['bill', 'biller', 'water']],
  ['pago de servicios', ['bill', 'biller', 'utility']],
  ['pagar servicios', ['bill', 'biller', 'utility']],
  ['session key', ['session_delegation', 'delegation']],
  ['llave de sesion', ['session_delegation', 'delegation']],
  ['chave de sessao', ['session_delegation', 'delegation']],
  ['pago recurrente', ['session_delegation', 'delegation', 'recurring']],
  ['tipo de cambio', ['fx', 'quote', 'rate']],
  ['tasa de cambio', ['fx', 'quote', 'rate']],
  ['retiro de efectivo', ['cash', 'anchor', 'cashout']],
  ['verificar identidad', ['kyc', 'identity', 'verification']],
  ['verificar identidade', ['kyc', 'identity', 'verification']],
  ['verify identity', ['kyc', 'identity', 'verification']],
  ['pedir dinero', ['payment_request', 'collect']],
  ['pedir plata', ['payment_request', 'collect']],
  ['request money', ['payment_request', 'collect']],
  ['agregar fondos', ['onramp', 'card', 'deposit']],
  ['add money', ['onramp', 'card', 'deposit']],
  ['nota de voz', ['voice', 'audio']],
];

const TOKEN_SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  plata: ['remittance', 'transfer'],
  dinero: ['remittance', 'transfer'],
  dinheiro: ['remittance', 'transfer'],
  remesa: ['remittance', 'transfer'],
  remesas: ['remittance', 'transfer'],
  remessa: ['remittance', 'transfer'],
  remessas: ['remittance', 'transfer'],
  send: ['remittance', 'transfer'],
  enviar: ['remittance', 'transfer'],
  mandar: ['remittance', 'transfer'],
  money: ['remittance', 'transfer'],
  transferencia: ['remittance', 'transfer'],
  transferir: ['remittance', 'transfer'],
  mom: ['remittance', 'transfer', 'beneficiary'],
  mama: ['remittance', 'transfer', 'beneficiary'],
  quito: ['remittance', 'ecuador'],
  ecuador: ['remittance', 'corridor'],
  recarga: ['topup', 'operator', 'mobile'],
  recargar: ['topup', 'operator', 'mobile'],
  recargas: ['topup', 'operator', 'mobile'],
  saldo: ['topup', 'balance'],
  airtime: ['topup', 'mobile'],
  claro: ['topup', 'operator'],
  movistar: ['topup', 'operator'],
  telcel: ['topup', 'operator'],
  tigo: ['topup', 'operator'],
  tuenti: ['topup', 'operator'],
  operadora: ['topup', 'operator'],
  carrier: ['topup', 'operator'],
  luz: ['bill', 'biller', 'electricity'],
  agua: ['bill', 'biller', 'water'],
  recibo: ['bill', 'receipt'],
  factura: ['bill', 'biller'],
  facturas: ['bill', 'biller'],
  servicio: ['bill', 'biller', 'utility'],
  servicios: ['bill', 'biller', 'utility'],
  conta: ['bill', 'biller'],
  boleto: ['bill', 'biller'],
  electricidad: ['bill', 'electricity'],
  efectivo: ['cash', 'anchor', 'cashout'],
  tienda: ['cash', 'anchor', 'cashout'],
  retiro: ['cash', 'anchor', 'cashout'],
  retirar: ['cash', 'anchor', 'cashout', 'withdraw'],
  saque: ['cash', 'anchor', 'cashout'],
  comprobante: ['receipt'],
  comprovante: ['receipt'],
  voucher: ['receipt'],
  constancia: ['receipt'],
  justificante: ['receipt'],
  identidad: ['kyc', 'identity', 'verification'],
  identidade: ['kyc', 'identity', 'verification'],
  verificar: ['kyc', 'verify', 'verification'],
  verificacion: ['kyc', 'verification'],
  verificacao: ['kyc', 'verification'],
  identity: ['kyc', 'verification'],
  verify: ['kyc', 'verification'],
  cedula: ['kyc', 'identity'],
  pasaporte: ['kyc', 'identity'],
  cobrar: ['payment_request', 'collect'],
  cobro: ['payment_request', 'collect'],
  cobranca: ['payment_request', 'collect'],
  pedir: ['payment_request', 'request'],
  delegar: ['session_delegation', 'delegation'],
  delegacion: ['session_delegation', 'delegation'],
  delegacao: ['session_delegation', 'delegation'],
  delegation: ['session_delegation'],
  delegations: ['session_delegation', 'delegation'],
  permiso: ['session_delegation', 'delegation'],
  permisos: ['session_delegation', 'delegation'],
  permissao: ['session_delegation', 'delegation'],
  recurrente: ['session_delegation', 'delegation', 'recurring'],
  recorrente: ['session_delegation', 'delegation', 'recurring'],
  beneficiario: ['beneficiary', 'beneficiaries'],
  beneficiarios: ['beneficiary', 'beneficiaries'],
  destinatario: ['beneficiary'],
  favorecido: ['beneficiary'],
  corredor: ['corridor', 'corridors'],
  corredores: ['corridor', 'corridors'],
  paises: ['corridors'],
  tarjeta: ['onramp', 'card'],
  cartao: ['onramp', 'card'],
  fondear: ['onramp', 'deposit'],
  referido: ['referral'],
  referidos: ['referral'],
  invitar: ['referral', 'invite'],
  indicacao: ['referral', 'invite'],
  ahorro: ['savings', 'vault', 'yield'],
  ahorros: ['savings', 'vault', 'yield'],
  poupanca: ['savings', 'vault', 'yield'],
  cambio: ['fx', 'quote', 'convert'],
  divisa: ['fx', 'convert'],
  rastrear: ['status', 'tracking'],
  seguimiento: ['status', 'tracking'],
  aprobacion: ['approvals', 'approval'],
  aprobaciones: ['approvals', 'approval'],
  pendiente: ['pending', 'approvals'],
  pendientes: ['pending', 'approvals'],
  voz: ['voice', 'audio'],
  transcribir: ['transcribe', 'audio'],
  foto: ['media', 'document', 'ocr'],
  imagen: ['media', 'document', 'ocr'],
  documento: ['media', 'document', 'kyc'],
  estafa: ['risk', 'screen', 'scam'],
  riesgo: ['risk', 'screen'],
  billetera: ['wallet'],
  carteira: ['wallet'],
  direccion: ['address', 'wallet'],
  endereco: ['address', 'wallet'],
};

function normalizeSearchText(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function tokenizeNormalized(normalized: string, keepUnderscoreTokens = false): string[] {
  const splitPattern = keepUnderscoreTokens ? /[^a-z0-9_]+/ : /[^a-z0-9]+/;
  return normalized.split(splitPattern).filter((token) => token.length > 0);
}

interface WeightedQueryTerm {
  readonly term: string;
  readonly weight: number;
}

function buildExpandedQueryTerms(normalizedQuery: string): {
  readonly terms: readonly WeightedQueryTerm[];
  readonly matchedPhrases: readonly string[];
} {
  const rawTokens = tokenizeNormalized(normalizedQuery, false);
  const nonStop = rawTokens.filter((token) => !MULTILINGUAL_STOPWORDS.has(token));
  const coreTokens = nonStop.length > 0 ? nonStop : rawTokens;

  const weightByTerm = new Map<string, number>();
  const addTerm = (term: string, weight: number) => {
    const existing = weightByTerm.get(term) ?? 0;
    if (weight > existing) {
      weightByTerm.set(term, weight);
    }
  };

  for (const token of coreTokens) {
    addTerm(token, 1.0);
    const expanded = TOKEN_SYNONYMS[token];
    if (expanded) {
      for (const synonym of expanded) {
        addTerm(synonym, 0.7);
        for (const sub of tokenizeNormalized(synonym, false)) {
          addTerm(sub, 0.55);
        }
      }
    }
  }

  for (const rawWithUnderscore of tokenizeNormalized(normalizedQuery, true)) {
    if (rawWithUnderscore.includes('_')) {
      addTerm(rawWithUnderscore, 1.15);
    }
  }

  const matchedPhrases: string[] = [];
  for (const [phrase, expansions] of PHRASE_SYNONYMS) {
    if (normalizedQuery.includes(phrase)) {
      matchedPhrases.push(phrase);
      for (const expansion of expansions) {
        addTerm(expansion, 0.95);
        for (const sub of tokenizeNormalized(expansion, false)) {
          addTerm(sub, 0.7);
        }
      }
    }
  }

  return {
    terms: [...weightByTerm.entries()].map(([term, weight]) => ({ term, weight })),
    matchedPhrases,
  };
}

interface IndexedToolDoc {
  readonly normalizedName: string;
  readonly shortName: string;
  readonly normalizedTags: readonly string[];
  readonly tf: ReadonlyMap<string, number>;
  readonly weightedLength: number;
}

function indexToolDescriptor(tool: CanonicalToolDescriptor): IndexedToolDoc {
  const tf = new Map<string, number>();
  let weightedLength = 0;

  const addTokens = (tokens: readonly string[], fieldWeight: number) => {
    for (const token of tokens) {
      tf.set(token, (tf.get(token) ?? 0) + fieldWeight);
      weightedLength += fieldWeight;
    }
  };

  const normalizedName = normalizeSearchText(tool.name);
  const dotIdx = normalizedName.indexOf('.');
  const shortName = dotIdx >= 0 ? normalizedName.slice(dotIdx + 1) : normalizedName;

  addTokens(tokenizeNormalized(normalizedName, false), 3.0);
  if (shortName.includes('_')) {
    addTokens([shortName], 3.5);
  }
  addTokens(tokenizeNormalized(normalizeSearchText(tool.toolset), false), 1.5);

  const normalizedTags: string[] = [];
  for (const tag of tool.intentTags) {
    const normTag = normalizeSearchText(tag);
    normalizedTags.push(normTag);
    if (normTag.includes('_')) {
      addTokens([normTag], 2.6);
    }
    addTokens(tokenizeNormalized(normTag, false), 2.2);
  }

  const descTokens = tokenizeNormalized(normalizeSearchText(tool.description), false).filter(
    (t) => !MULTILINGUAL_STOPWORDS.has(t)
  );
  addTokens(descTokens, 1.0);

  for (const propKey of Object.keys(tool.inputSchema.properties)) {
    const camelSplit = propKey.replace(/([a-z])([A-Z])/g, '$1 $2');
    addTokens(tokenizeNormalized(normalizeSearchText(camelSplit), false), 0.75);
  }

  return {
    normalizedName,
    shortName,
    normalizedTags,
    tf,
    weightedLength: Math.max(1, weightedLength),
  };
}

export interface SearchCanonicalCatalogOptions {
  readonly query: string;
  readonly toolsets?: readonly KnownToolset[];
  readonly readOnly?: boolean;
  readonly limit?: number;
}

const BM25_K1 = 1.5;
const BM25_B = 0.75;

export function searchCanonicalCatalog<T extends CanonicalToolDescriptor>(
  catalog: readonly T[],
  options: SearchCanonicalCatalogOptions
): Array<T & { score: number }> {
  const scoped = filterCanonicalCatalog(catalog, {
    toolsets: options.toolsets,
    readOnly: options.readOnly,
  });

  const maxLimit = Math.max(100, scoped.length);
  const limit =
    typeof options.limit === 'number' && Number.isFinite(options.limit)
      ? Math.min(maxLimit, Math.max(1, Math.floor(options.limit)))
      : 10;

  const trimmedQuery = options.query.trim();
  if (!trimmedQuery || trimmedQuery === '*') {
    const out: Array<T & { score: number }> = [];
    const count = Math.min(limit, scoped.length);
    for (let i = 0; i < count; i += 1) {
      out.push(Object.assign({}, scoped[i]!, { score: 1 }));
    }
    return out;
  }

  if (scoped.length === 0) {
    return [];
  }

  const normalizedQuery = normalizeSearchText(trimmedQuery);
  const { terms, matchedPhrases } = buildExpandedQueryTerms(normalizedQuery);
  const docs = scoped.map((tool) => indexToolDescriptor(tool));

  const docCount = docs.length;
  const avgDocLen = docs.reduce((sum, doc) => sum + doc.weightedLength, 0) / Math.max(1, docCount);

  const docFreq = new Map<string, number>();
  for (const { term } of terms) {
    let df = 0;
    for (const doc of docs) {
      if (doc.tf.has(term)) {
        df += 1;
      }
    }
    docFreq.set(term, df);
  }

  const scored: Array<{ readonly tool: T; readonly score: number; readonly index: number }> = [];

  for (let i = 0; i < scoped.length; i += 1) {
    const tool = scoped[i]!;
    const doc = docs[i]!;
    let score = 0;

    for (const { term, weight } of terms) {
      const tf = doc.tf.get(term) ?? 0;
      if (tf <= 0) continue;
      const df = docFreq.get(term) ?? 0;
      const idf = Math.log(1 + (docCount - df + 0.5) / (df + 0.5));
      const denom = tf + BM25_K1 * (1 - BM25_B + BM25_B * (doc.weightedLength / avgDocLen));
      score += weight * idf * ((tf * (BM25_K1 + 1)) / denom);
    }

    if (doc.normalizedName === normalizedQuery) {
      score += 25;
    } else if (doc.shortName === normalizedQuery) {
      score += 15;
    } else if (normalizedQuery.length >= 3 && doc.normalizedName.includes(normalizedQuery)) {
      score += 4;
    }

    for (const tag of doc.normalizedTags) {
      if (tag === normalizedQuery) {
        score += 6;
        break;
      }
    }

    for (const phrase of matchedPhrases) {
      if (doc.normalizedTags.includes(phrase)) {
        score += 4;
      }
    }

    if (score > 0) {
      scored.push({ tool, score: Math.round(score * 10_000) / 10_000, index: i });
    }
  }

  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.index - b.index));

  const out: Array<T & { score: number }> = [];
  const count = Math.min(limit, scored.length);
  for (let i = 0; i < count; i += 1) {
    const entry = scored[i]!;
    out.push(Object.assign({}, entry.tool, { score: entry.score }));
  }
  return out;
}
