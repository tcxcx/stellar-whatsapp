export const KNOWN_TOOLSETS = ['whatsapp', 'wallet', 'approvals', 'memory', 'session'] as const;
export type KnownToolset = (typeof KNOWN_TOOLSETS)[number];

const TREASURY_CHAIN_ENUM = [
  'stellar-testnet',
  'stellar-mainnet',
  'arc-testnet',
  'arc-mainnet',
  'avalanche-fuji',
  'avalanche-mainnet',
  'ethereum-sepolia',
  'ethereum-mainnet',
  'base-sepolia',
  'base-mainnet',
  'arbitrum-sepolia',
  'arbitrum-mainnet',
  'polygon-mainnet',
] as const;

const TREASURY_ASSET_ENUM = ['USDC', 'USDT0', 'XLM', 'EURC', 'ITS_TOKEN'] as const;
const TREASURY_RAIL_ENUM = ['cctp', 'layerzero', 'axelar'] as const;
const TREASURY_PREFERRED_RAIL_ENUM = ['auto', 'cctp', 'layerzero', 'axelar'] as const;
const TREASURY_MODE_ENUM = ['token_transfer', 'its_transfer', 'gmp_contract_call'] as const;
const TREASURY_FINALITY_ENUM = ['fast', 'standard'] as const;
const TREASURY_TRANSFER_STATUS_ENUM = [
  'quoted',
  'staged_approval',
  'approved',
  'source_submitted',
  'awaiting_l1_finality',
  'attesting_or_verifying',
  'destination_pending_relay',
  'completed',
  'failed',
  'failed_stranded',
  'cancelled',
  'expired',
] as const;

const KNOWN_TOOLSET_SET: ReadonlySet<string> = new Set(KNOWN_TOOLSETS);
const KNOWN_TOOLSET_BIT: Readonly<Record<string, number>> = {
  whatsapp: 1 << 0,
  wallet: 1 << 1,
  approvals: 1 << 2,
  memory: 1 << 3,
  session: 1 << 4,
};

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
  readonly nullable?: boolean;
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

export const WALLET_SECTIONS = [
  'home',
  'activity',
  'balances',
  'send',
  'receive',
  'swap',
  'request',
  'links',
  'contacts',
  'approvals',
  'permissions',
  'limits',
  'security',
  'savings',
  'weekly',
  'rate',
  'alerts',
  'cash',
  'merchant',
  'reports',
  'webhooks',
  'charge',
  'code',
] as const;

export const CANONICAL_TOOL_CATALOG: readonly CanonicalToolDescriptor[] = [
  {
    name: 'whatsapp.get_summary',
    toolset: 'whatsapp',
    description:
      'Count linked WhatsApp identities, items and pending approvals within the active scope. Report each byCurrency amount separately. Mixed currencies have no combined total or exchange rate.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        locale: {
          type: 'string',
          description: 'Optional language or locale for the summary card.',
        },
      },
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'whatsapp.get_summary(args?: { locale?: string }): Promise<{ workspaceId: string; workspaceName: string; workspaceCurrency: string; mixedCurrencies: boolean; byCurrency: Array<{ currency: string; count: number; totalAmountCents: number }>; currency: string | null; linkedWhatsAppCount: number; itemCount: number; openCount: number; draftCount: number; pendingApprovalsCount: number; totalAmountCents: number | null; formattedTotal: string | null; locale: string; uiSpec: { version: "1.0"; blocks: Array<{ type: "MetricGrid"; title: string; items: Array<{ label: string; value: string }> }> } }>',
    uiResourceUri: 'ui://pasillo/app',
    intentTags: ['whatsapp', 'summary', 'resumen', 'resumo', 'overview', 'totals', 'dashboard'],
  },
  {
    name: 'whatsapp.get_wallet',
    uiResourceUri: 'ui://pasillo/app',
    toolset: 'whatsapp',
    description:
      'Get customer Pasillo wallet account details, Stellar smart account deposit address (C...), Arc address (0x...), explorer URLs, deployment status, and funding info. Use view tools for supported swapPairs and alertPairs, limits, alerts and recent outcomes, paymentLinks, requests and savings vaults. Spending limits cover the last 24 hours in USD.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        view: {
          type: 'string',
          enum: ['overview', 'tools', 'contacts', 'open'],
          description: 'Overview, tools, contacts, or a private link to open a wallet section.',
        },
        section: {
          type: 'string',
          enum: WALLET_SECTIONS,
          description:
            'Required with view open. The owner signs in and reviews changes in Pasillo.',
        },
        query: {
          type: 'string',
          description: 'Contacts only. Filter by part of a name or the final four digits.',
        },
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
      'whatsapp.get_wallet(args?: {view:"open";section:string}|{view:"contacts";query?:string}|{ view?: "overview" | "tools"; network?: "stellar-testnet" | "stellar-mainnet" }): Promise<{view:"open";section:string;userAction:"wallet"}|{view:"contacts";contacts:Array<{contactId:string;name:string;last4:string}>;more:boolean}|{ available: boolean; wallet: { customerId: string; stellarAddress: string; arcAddress?: string; arcDeployed?:true; deployed: boolean; network: string } | null; balances: Array<{ currency: string; availableCents: number }>; accounts: Array<{ account: "primary" | "secondary"; currency: string; availableCents: number }>; savingsBalanceCents: number | null; unquotedCurrencies: string[]; totalDisplayUsdCents: number | null } | {swapPairs:Array<{fromCurrency:string;toCurrency:string;toAsset:string;issuer:string}>;vaults:Array<{id:string;name:string;currency:string;balanceCents:number}>;unavailableSavings:string[];alertPairs:Array<{fromCurrency:string;toCurrency:string}>;alerts:Array<{id:string;fromCurrency:string;toCurrency:string;direction:"above"|"below";rateMicros:number;status:"active"|"unavailable"|"triggered"|"delivery_failed"|"delivery_unconfirmed";observedRateMicros:number|null;lastTriggeredAt:string|null}>;requests:Array<{id:string;amountCents:number;currency:string;expiresAt:string}>;paymentLinks:Array<{id:string;amountCents:number;currency:string;expiresAt:string;status:string}>;limits?:{dailyLimitCents:number;singleTxLimitCents:number;currency:"USD";spentLast24hCents:number|null;maximumSingleCents:number;maximumDailyCents:number}}>',
    intentTags: [
      'contacts',
      'contactos',
      'contatos',
      'agenda',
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
    name: 'whatsapp.stage_transfer',
    toolset: 'whatsapp',
    description:
      'Stage a passkey payment. Send to one WhatsApp phone with country code, saved contact, handle or wallet. Link sends a claimable payment. Request asks for money. Pay an existing request or merchant by ID or payment code. Use amountCents for open charges only. Deposit into savings or withdraw by vaultId. Cancel an open outgoing request by requestId. Split a restaurant bill the owner paid equally with people, from its photo or a total. One approval asks each of them for their part.',
    readOnly: false,
    destructive: true,
    uiResourceUri: 'ui://pasillo/approval-preview',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'send',
            'link',
            'request',
            'pay_request',
            'pay_charge',
            'cancel_request',
            'split',
            'deposit',
            'withdraw',
          ],
          description: 'Default send.',
        },
        delegationId: {
          type: 'string',
          description:
            'Active USD draft limit for send or link. Never omit a limit the owner requested.',
        },
        counterparty: {
          type: 'string',
          description: 'Saved name as the owner says it, phone, wallet address or handle.',
        },
        people: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Split only. The other people, never the owner. Each is a saved name as the owner says it, a phone with country code or a contactId.',
        },
        amountCents: {
          type: 'integer',
          minimum: 1,
          description:
            'Amount in integer cents. For split, the total in words. Omit it when this message has a photo.',
        },
        currency: {
          type: 'string',
          enum: ['USD', 'EUR'],
          description:
            'Send, link, request or split currency. For split, only if the owner says it.',
        },
        asset: {
          type: 'string',
          enum: ['USDC', 'EURC'],
          description: 'Optional asset matching the currency.',
        },
        network: {
          type: 'string',
          enum: ['stellar-testnet', 'stellar-mainnet'],
          description: 'Must match the active wallet.',
        },
        destinationAddress: { type: 'string', description: 'Recipient Stellar address.' },
        contactId: {
          type: 'string',
          description:
            'One saved WhatsApp contact from get_wallet view contacts for send, request or link. Omit other recipient fields.',
        },
        recipientWaId: { type: 'string', description: 'WhatsApp number including country code.' },
        recipientDisplayName: { type: 'string', description: 'Optional recipient label.' },
        handle: { type: 'string', description: 'Stellar federation handle or .xlm domain.' },
        kind: {
          type: 'string',
          enum: ['whatsapp_stellar_transfer'],
          description: 'Direct payment.',
        },
        memo: {
          type: 'string',
          description: 'Optional payment note. For split, the place if the owner names one.',
        },
        requestId: { type: 'string', description: 'Existing payment request.' },
        chargeId: { type: 'string', description: 'Merchant charge ID.' },
        paymentCode: { type: 'string', description: 'Six digits, including any leading zeroes.' },
        vaultId: {
          type: 'string',
          description: 'Savings vault ID from whatsapp.get_wallet view tools.',
        },
      },
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'whatsapp.stage_transfer(args: { action?: "send"; delegationId?:string; amountCents: number; currency?: "USD" | "EUR"; counterparty?: string; contactId?:string; recipientWaId?: string; destinationAddress?: string; handle?: string; recipientDisplayName?: string; asset?: "USDC" | "EURC"; network?: "stellar-testnet" | "stellar-mainnet"; kind?: "whatsapp_stellar_transfer"; memo?: string } | { action: "request" | "link"; delegationId?:string; amountCents: number; currency?: "USD" | "EUR"; memo?: string; contactId?:string; recipientWaId?: string } | { action: "split"; people: string[]; amountCents?: number; currency?: "USD" | "EUR"; memo?: string } | { action: "pay_request" | "cancel_request"; requestId: string } | { action: "pay_charge"; chargeId?: string; paymentCode?: string; amountCents?: number } | { action: "deposit" | "withdraw"; vaultId: string; amountCents: number }): Promise<{ approval?: { id: string; actionType: string; status: string }; blocked?: boolean; request?: {id:string; status:string} }>',
    intentTags: [
      'payment request',
      'cobrar',
      'solicitar',
      'split the bill',
      'dividir la cuenta',
      'dividir a conta',
      'تقسيم الفاتورة',
      'pagar',
      'payment code',
      'codigo de pago',
      'claimable link',
      'enlace',
      'savings',
      'deposit',
      'withdraw',
      'ahorros',
      'ahorrar',
      'retirar',
      'poupanca',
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
    name: 'whatsapp.stage_fx_convert',
    toolset: 'whatsapp',
    description:
      'Stage an available USD conversion for passkey approval. Offer an owner-confirmed one-time WhatsApp alert for an exact alertPairs entry from whatsapp.get_wallet view tools, or cancel by ID. A draft requires wallet confirmation.',
    readOnly: false,
    destructive: true,
    uiResourceUri: 'ui://pasillo/approval-preview',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['swap', 'alert', 'cancel_alert'],
          description: 'Default swap.',
        },
        delegationId: { type: 'string', description: 'Active USD exchange draft limit.' },
        amountCents: { type: 'integer', minimum: 1, description: 'Swap amount in cents.' },
        fromCurrency: { type: 'string', description: 'Three-letter currency code. USD for swaps.' },
        toCurrency: { type: 'string', description: 'Three-letter target currency code.' },
        toAsset: {
          type: 'string',
          description:
            'Use the toAsset value from get_wallet view tools when the customer selects an issuer. Swaps only.',
        },
        rateMicros: {
          type: 'integer',
          minimum: 1,
          description: 'Trigger rate in millionths of the quote currency per base unit.',
        },
        direction: {
          type: 'string',
          enum: ['above', 'below'],
          description:
            'Includes the target rate. Above means at or above. Below means at or below.',
        },
        id: { type: 'string', description: 'Active or unavailable alert ID to cancel.' },
      },
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'whatsapp.stage_fx_convert(args: { action?: "swap"; delegationId?:string; amountCents: number; fromCurrency?: "USD"; toCurrency: string; toAsset?:string } | { action: "alert"; fromCurrency: string; toCurrency: string; rateMicros: number; direction: "above" | "below" } | { action: "cancel_alert"; id: string }): Promise<{approval?: {id:string; actionType:"multicurrency_fx_convert"; status:string}; alert?: {id:string; status:"cancelled"} | {status:"confirmation_required";fromCurrency:string;toCurrency:string;direction:"above"|"below";rateMicros:number}}>',
    intentTags: [
      'rate alert',
      'alerta de cambio',
      'tasa',
      'avísame',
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
    name: 'whatsapp.stage_outbound',
    uiResourceUri: 'ui://pasillo/app',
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
      },
      required: ['recipientWaId', 'body'],
      additionalProperties: false,
    },
    tsSignature:
      'whatsapp.stage_outbound(args: { recipientWaId: string; body: string }): Promise<{ approval: { id: string; actionType: "whatsapp.send_message"; summary: string; amountCents: number; currency: string; status: string; expiresAt: string } }>',
    intentTags: ['outbound', 'message', 'notify', 'whatsapp', 'mensaje', 'enviar mensaje', 'aviso'],
  },
  {
    name: 'wallet.get_fiat_balance',
    toolset: 'wallet',
    uiResourceUri: 'ui://pasillo/app',
    description:
      'Return balances by account and currency. Only the main account funds sends, swaps, savings deposits and cash withdrawals.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        primaryCurrency: {
          type: 'string',
          description:
            'Supported uppercase currency code. Defaults to the first funded currency, or USD for an empty wallet.',
        },
      },
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.get_fiat_balance(args?: { primaryCurrency?: string }): Promise<{ walletLinked: boolean; primaryCurrency: string; totalAvailableCents: number; mainAccountAvailableCents: number; savingsBalanceCents: number | null; accounts: Array<{ account: "primary" | "secondary"; currency: string; availableCents: number }>; currencies: Array<{ currency: string; availableCents: number }> }>',
    intentTags: ['fiat', 'balance', 'saldo', 'usd', 'eur', 'available', 'fondos', 'dinero'],
  },
  {
    name: 'wallet.quote_remittance',
    toolset: 'wallet',
    description:
      'Estimate a cash withdrawal from the customer’s wallet using published MoneyGram fees in configured countries. This estimate cannot be used for a payment or bank transfer.',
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
          description:
            'Optional cash corridor matching the source currency and destination, e.g. US-EC or EU-EC.',
        },
        receiveCountry: {
          type: 'string',
          description: 'Two-letter destination country. Required unless the corridor supplies it.',
        },
        payoutMethod: {
          type: 'string',
          enum: ['cash_pickup'],
          description: 'Only cash pickup is supported.',
        },
      },
      required: ['sendAmountCents'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.quote_remittance(args: { sendAmountCents: number; sendCurrency?: "USD" | "EUR"; corridor?: string; receiveCountry?: string; payoutMethod?: "cash_pickup" }): Promise<{ mode: "estimate"; executable: false; feeCurrency: "USD"; quoteId: string; corridor: string; sendCurrency: "USD" | "EUR"; receiveCurrency: string; sendAmountCents: number; feeCents: number; receiveAmountCents: number; expiresAt: string }>',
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
      'Prepare a passkey withdrawal from the customer’s own wallet. Requires an existing provider-confirmed cash withdrawal session. External bank transfers and payments to a third party are unavailable through this tool.',
    readOnly: false,
    destructive: true,
    uiResourceUri: 'ui://pasillo/approval-preview',
    inputSchema: {
      type: 'object',
      properties: {
        anchorSessionId: {
          type: 'string',
          description: 'Session returned by a withdrawal ready to fund.',
        },
        sendAmountCents: {
          type: 'integer',
          minimum: 1,
          description: 'Must match the confirmed amount.',
        },
        sendCurrency: {
          type: 'string',
          enum: ['USD', 'EUR'],
          description: 'Must match the confirmed currency.',
        },
      },
      required: ['anchorSessionId'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.prepare_remittance(args: { anchorSessionId: string; sendAmountCents?: number; sendCurrency?: "USD" | "EUR" }): Promise<{ approval: { id: string; status: string; summary: string; amountCents: number; currency: string; expiresAt: string }; requiresPasskey: true }>',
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
      'mom',
      'mama',
      'family',
      'familia',
    ],
  },
  {
    name: 'wallet.get_transfer_status',
    toolset: 'wallet',
    description:
      'Read a payment, claim, return or reversal. Use view activity for account history, cash for deposits and withdrawals. Use an outgoing referenceCode as wallet.get_receipt receiptId. Read one withdrawal with anchorSessionId. Only show a pickup action in the wallet.',
    readOnly: true,
    destructive: false,
    uiResourceUri: 'ui://pasillo/transfer-tracker',
    inputSchema: {
      type: 'object',
      properties: {
        view: {
          type: 'string',
          enum: ['transfer', 'activity', 'cash'],
          description: 'Transfer lookup (default), wallet activity or cash history.',
        },
        direction: {
          type: 'string',
          enum: ['inflow', 'outflow'],
          description: 'Activity only. Keep the same direction when loading older entries.',
        },
        anchorSessionId: {
          type: 'string',
          description: 'Exact ID from cash history. Omit cursor.',
        },
        cursor: {
          type: 'string',
          description: 'nextCursor from this view. Omit for the first page.',
        },
        transferId: { type: 'string', description: 'Optional Pasillo remittance or transfer ID.' },
        txHash: { type: 'string', description: 'Optional settlement transaction hash.' },
        approvalId: { type: 'string', description: 'Optional staged approval ID (apr_*).' },
        rail: {
          type: 'string',
          enum: ['stellar-testnet', 'stellar-mainnet', 'arc-testnet', 'arc-mainnet'],
          description: 'Optional settlement rail. Defaults to the connected wallet network.',
        },
      },
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.get_transfer_status(args?: {view:"activity";direction?:"inflow"|"outflow";cursor?:string}|{view:"cash";cursor?:string}|{view?:"cash";anchorSessionId:string}|{view?:"transfer";transferId?: string; txHash?: string; approvalId?: string; rail?: "stellar-testnet" | "stellar-mainnet" | "arc-testnet" | "arc-mainnet" }): Promise<{view:"cash"|"activity";cash?:object[];activity?:object[];nextCursor:string|null}|{view:"cash";found:boolean;status?:string;pickupAvailable?:boolean;anchorSessionId?:string}|{ found: boolean; transferId?: string; txHash?: string; status: "staged" | "pending" | "submitted" | "processing" | "confirmed" | "paid" | "failed" | "cancelled" | "rejected" | "expired" | "open" | "funded" | "redeeming" | "claimed" | "paying" | "returning" | "returned" | "reversed" | "return_reversed" | "funding_reversed" | "reauthorization_required" | "unconfirmed"; stageLabel: string; confirmedAt?: string; expiresAt?: string; lookup?: { transferId?: string; approvalId?: string; txHash?: string; rail?: string } }>',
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
        receiptId: {
          type: 'string',
          description:
            'Receipt ID or exact referenceCode from activity. Omit only for the most recent receipt.',
        },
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
    name: 'wallet.list_beneficiaries',
    uiResourceUri: 'ui://pasillo/app',
    toolset: 'wallet',
    description:
      'List saved bank, cash and mobile wallet details. People to pay by name are in whatsapp.get_wallet view contacts.',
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
    uiResourceUri: 'ui://pasillo/app',
    toolset: 'wallet',
    description:
      'Save a person. A name and phoneNumber make a wallet contact who can be paid, asked or split with by name. Bank or cash details also need countryCode and payoutMethod.',
    readOnly: false,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        beneficiaryId: {
          type: 'string',
          description: 'Optional existing beneficiary ID to update.',
        },
        fullName: { type: 'string', description: 'Name of the person.' },
        alias: {
          type: 'string',
          description:
            'What the owner calls this person (e.g. Mom, Tia Rosa). A contact gets this name.',
        },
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
        phoneNumber: { type: 'string', description: 'WhatsApp number with country code.' },
        city: { type: 'string', description: 'Optional destination city.' },
        stellarAddress: { type: 'string', description: 'Optional Stellar G/C address.' },
      },
      required: ['fullName'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.save_beneficiary(args: { beneficiaryId?: string; fullName: string; alias?: string; countryCode?: string; payoutMethod?: "bank_deposit" | "cash_pickup" | "mobile_wallet" | "stellar_wallet"; bankName?: string; accountType?: "savings" | "checking" | "clabe" | "wallet"; accountNumber?: string; documentId?: string; phoneNumber?: string; city?: string; stellarAddress?: string }): Promise<{ contact?: { name: string; last4: string }; beneficiary?: { id: string; fullName: string; alias?: string; countryCode: string; payoutMethod: string; bankName?: string; accountLast4?: string } }>',
    intentTags: [
      'save beneficiary',
      'save contact',
      'guardar contacto',
      'salvar contato',
      'add recipient',
      'guardar beneficiario',
      'agregar destinatario',
      'cadastrar favorecido',
      'beneficiary',
    ],
  },
  {
    name: 'wallet.get_kyc_status',
    uiResourceUri: 'ui://pasillo/app',
    toolset: 'wallet',
    description: 'Read the customer verification status and any configured daily transfer limit.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.get_kyc_status(): Promise<{ customerId: string; kycStatus: "not_started" | "in_progress" | "in_review" | "approved" | "declined" | "expired"; dailyLimitCents?: number; countryCode?: string; updatedAt?: string }>',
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
    uiResourceUri: 'ui://pasillo/app',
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
      'wallet.start_kyc(args?: { countryCode?: string; locale?: string; callbackUrl?: string }): Promise<{ userAction?: "verification"; status: "not_started" | "in_progress" | "in_review" | "approved" | "declined" | "expired" }>',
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
    name: 'wallet.quote_stellar_fx',
    toolset: 'wallet',
    description:
      'Quote a live Stellar path between supported assets. Provide exactly one of sourceAmount or amountCents.',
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
    name: 'wallet.discover_anchors',
    uiResourceUri: 'ui://pasillo/app',
    toolset: 'wallet',
    description:
      'Use view configured for the connected wallet’s supported cash providers, countries and live limits. Empty modes mean unavailable. The public directory is reference only.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        view: {
          type: 'string',
          enum: ['directory', 'configured'],
          description:
            'Configured uses only your linked wallet. Directory allows optional network and domain filters.',
        },
        network: {
          type: 'string',
          enum: ['stellar-testnet', 'stellar-mainnet'],
          description: 'Directory network.',
        },
        domain: {
          type: 'string',
          description: 'Inspect an exact hostname from this network directory.',
        },
      },
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.discover_anchors(args?: {view:"configured"}|{view?:"directory";network?:"stellar-testnet"|"stellar-mainnet";domain?:string}): Promise<{view:"configured";network:string;count:number;providers:Array<{id:string;name:string;currency:string;modes:string[];requiresPasskey?:boolean;countries?:{deposit:string[];withdraw:string[]};terms:{deposit:object|null;withdraw:object|null;estimates:boolean}|null}>}|{view:"directory";referenceOnly:true;network:string;anchors:Array<{domain:string;assets:string[]}>;count:number}>',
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
    name: 'wallet.stage_anchor_cashout',
    uiResourceUri: 'ui://pasillo/app',
    toolset: 'wallet',
    description:
      'Open a configured SEP-24 deposit or withdrawal with anchorDomain and amountCents. Supply only anchorSessionId after the provider returns pending_user_transfer_start to request passkey approval for a withdrawal.',
    readOnly: false,
    destructive: true,
    inputSchema: {
      type: 'object',
      properties: {
        anchorSessionId: {
          type: 'string',
          description: 'Owned withdrawal session ID returned by the ramp.',
        },
        anchorDomain: { type: 'string', description: 'Verified public anchor domain.' },
        amountCents: {
          type: 'integer',
          minimum: 1,
          description: 'Cash-out amount in integer cents.',
        },
        currency: {
          type: 'string',
          enum: ['USD', 'EUR'],
          description: 'Currency for new sessions. Defaults to USD.',
        },
        destinationCity: {
          type: 'string',
          description:
            'Optional display label for an existing provider withdrawal. Never changes the provider destination.',
        },
        kind: {
          type: 'string',
          enum: ['withdraw', 'deposit'],
          description: 'SEP-24 flow kind (default withdraw).',
        },
      },
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.stage_anchor_cashout(args: { anchorSessionId: string; destinationCity?:string } | { anchorDomain: string; amountCents: number; currency?: "USD" | "EUR"; kind?: "withdraw" | "deposit" }): Promise<{mode:"login";status:"authentication_required";userAction:"ramp"}|{ approval?: { id: string; actionType: "wallet.anchor_cashout"; summary: string; amountCents: number; currency: string; status: string }; userAction?: "passkey" | "ramp"; anchorSession: { id: string; anchorDomain: string; kind: string; amountCents: number; status: string } }>',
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
    name: 'wallet.list_session_delegations',
    uiResourceUri: 'ui://pasillo/app',
    toolset: 'wallet',
    description:
      'List owner-authorized draft limits, status and USD usage. These limits cannot release funds.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['pending', 'active', 'used', 'waiting', 'unavailable', 'expired', 'revoked'],
          description: 'Only active limits allow new drafts.',
        },
      },
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.list_session_delegations(args?: { status?: "pending" | "active" | "waiting" | "used" | "unavailable" | "expired" | "revoked" }): Promise<{ delegations: Array<{ id: string; delegateLabel: string; maxPerTxCents: number; maxDailyCents: number; availableCents: number; resetsAt?: string; currency: string; status: string; expiresAt: string }>; count: number }>',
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
    name: 'wallet.stage_session_delegation',
    toolset: 'wallet',
    description:
      'Stage spending limits or an owner-bound preparation scope with caps and expiry for passkey approval. A preparation scope cannot sign or execute payments. Revoke an existing scope by ID.',
    readOnly: false,
    destructive: true,
    uiResourceUri: 'ui://pasillo/approval-preview',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['delegate', 'revoke', 'policy'],
          description: 'Default delegate.',
        },
        id: { type: 'string', description: 'Existing scope ID to revoke.' },
        dailyLimitCents: {
          type: 'integer',
          minimum: 1,
          description: 'Rolling 24-hour USD limit in cents.',
        },
        singleTxLimitCents: {
          type: 'integer',
          minimum: 1,
          description: 'Per-payment limit in cents.',
        },
        delegateLabel: {
          type: 'string',
          description: 'Label for the preparation scope.',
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
          description: 'One preparation scope, remittance (default) or fx_convert.',
        },
        allowedRecipients: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Optional transfer recipients. Use full WhatsApp numbers with country codes or valid Stellar addresses.',
        },
        recurrence: {
          type: 'string',
          enum: ['one_time', 'daily', 'weekly', 'monthly'],
          description:
            'One draft, daily aggregate, or one draft per ISO week or calendar month in UTC. Does not schedule payments.',
        },
      },
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.stage_session_delegation(args: { action?: "delegate"; delegateLabel: string; maxPerTxCents: number; maxDailyCents: number; currency?: "USD"; expiresInHours?: number; allowedActions?: string[]; allowedRecipients?: string[]; recurrence?: "one_time" | "daily" | "weekly" | "monthly" } | { action: "revoke"; id: string } | { action: "policy"; dailyLimitCents: number; singleTxLimitCents: number }): Promise<{ approval?: {id: string; status:string}; delegationId?: string; expiresAt?: string; status?:string }>',
    intentTags: [
      'session_delegation',
      'session key',
      'delegation',
      'delegate',
      'recurring',
      'spending limits',
      'límites',
      'limites',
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
    name: 'wallet.screen_counterparty',
    uiResourceUri: 'ui://pasillo/app',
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
    name: 'wallet.create_merchant_charge',
    uiResourceUri: 'ui://pasillo/app',
    toolset: 'wallet',
    description:
      'Create a Deuna-style merchant POS charge (dynamic QR, static open-amount QR, link de cobro, or 3-minute fixed-amount single-use 6-digit payment code) with SEP-0007 Stellar URI and QR SVG URL.',
    readOnly: false,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        mode: {
          type: 'string',
          enum: ['dynamic_qr', 'payment_link', 'payment_code', 'static_qr'],
          description:
            'Charge mode: dynamic_qr, payment_link (link de cobro), payment_code (3-minute 6-digit code), or static_qr (open-amount counter QR).',
        },
        amountCents: {
          type: 'integer',
          nullable: true,
          minimum: 1,
          description:
            'Fixed charge amount in integer cents (required and positive for non-static modes; omitted or null for static_qr).',
        },
        currency: {
          type: 'string',
          enum: ['USD', 'EUR'],
          description: 'Charge display currency (default USD).',
        },
        concept: {
          type: 'string',
          description: 'Merchant charge concept shown to the customer (e.g. Almuerzo, Cafe).',
        },
        detail: {
          type: 'string',
          description: 'Optional extra order, table, or receipt detail.',
        },
        branchId: {
          type: 'string',
          description: 'Optional branch identifier (sucursal).',
        },
        registerId: {
          type: 'string',
          description: 'Optional register or POS terminal identifier (caja).',
        },
      },
      required: ['mode', 'concept'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.create_merchant_charge(args: { mode: "dynamic_qr" | "payment_link" | "payment_code" | "static_qr"; amountCents?: number | null; currency?: "USD" | "EUR"; concept: string; detail?: string; branchId?: string; registerId?: string }): Promise<{ charge: { id: string; mode: "dynamic_qr" | "payment_link" | "payment_code" | "static_qr"; status: string; amountCents: number | null; fixedAmount: boolean; currency: string; concept: string; detail: string | null; branchId: string | null; registerId: string | null; paymentCode: string | null; paymentCodeExpiresAt: string | null; stellarUri: string; payUrl: string }; paymentCode: string | null; paymentCodeExpiresAt: string | null; stellarUri: string; payUrl: string; qrSvgUrl: string }>',
    intentTags: [
      'deuna',
      'pos',
      'merchant',
      'charge',
      'cobrar',
      'cobro',
      'cobranca',
      'qr',
      'dynamic qr',
      'qr dinamico',
      'static qr',
      'qr estatico',
      'open amount',
      'payment link',
      'link de cobro',
      'link de pagamento',
      'payment code',
      'codigo unico',
      '6 digitos',
      'sucursal',
      'caja',
      'sep7',
    ],
  },
  {
    name: 'wallet.get_merchant_charge',
    uiResourceUri: 'ui://pasillo/app',
    toolset: 'wallet',
    description:
      'Look up a merchant POS charge by chargeId or 6-digit paymentCode. Omit both to browse your own charges newest first, optionally with search, filter and cursor. Keep the same search and filter when paging.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        chargeId: {
          type: 'string',
          description: 'Optional merchant charge ID (mchg_*).',
        },
        paymentCode: {
          type: 'string',
          description: 'Optional 6-digit single-use payment code.',
        },
        search: {
          type: 'string',
          description: 'Find charges containing this text in the concept or charge ID.',
        },
        filter: {
          type: 'string',
          enum: ['reusable', 'paid'],
          description: 'Show open reusable QR codes or paid charges.',
        },
        cursor: {
          type: 'string',
          description: 'Use nextCursor to request older charges.',
        },
      },
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.get_merchant_charge(args?: { chargeId: string } | { paymentCode: string } | { search?: string; filter?: "reusable" | "paid"; cursor?: string }): Promise<{ found: boolean; charges?: Array<{ chargeId: string; mode: string; concept: string; status: string; receiptDelivery?: string; currency: string; amountCents: number | null; createdAt: string }>; nextCursor?: string | null; chargeId?: string; mode?: string; status?: string; receiptDelivery?: string; branchId?: string | null; registerId?: string | null; concept?: string; detail?: string | null; currency?: string; amountCents?: number | null; paidAmountCents?: number | null; paymentCode?: string | null; paymentCodeExpiresAt?: string | null; remainingTtlSeconds?: number | null; txHash?: string | null; stellarUri?: string; payUrl?: string; qrSvgUrl?: string }>',
    intentTags: [
      'deuna',
      'pos',
      'merchant',
      'charge status',
      'charge history',
      'historial de cobros',
      'histórico de cobranças',
      'سجل التحصيل',
      'estado cobro',
      'consultar cobro',
      'verificar cobro',
      'codigo unico',
      '6 digitos',
      'payment code',
      'sucursal',
      'caja',
    ],
  },
  {
    name: 'wallet.cancel_or_refund_charge',
    toolset: 'wallet',
    description:
      'Atomically cancel an open merchant POS charge, or stage a HITL passkey refund approval in pending_approvals for a paid charge (never sends refund funds unapproved).',
    readOnly: false,
    destructive: true,
    uiResourceUri: 'ui://pasillo/approval-preview',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['cancel', 'refund'],
          description:
            'Action to execute: cancel an open charge or stage a HITL refund for a paid charge.',
        },
        chargeId: {
          type: 'string',
          description: 'Merchant charge ID (mchg_*).',
        },
        reason: {
          type: 'string',
          description: 'Optional cancellation or refund reason for approvers and audit logs.',
        },
      },
      required: ['action', 'chargeId'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.cancel_or_refund_charge(args: { action: "cancel" | "refund"; chargeId: string; reason?: string }): Promise<{ action: "cancel" | "refund"; charge: { id: string; status: string; refundApprovalId: string | null }; approval?: { id: string; actionType: "wallet.merchant_refund"; summary: string; amountCents: number; currency: string; status: string; expiresAt: string }; requiresPasskey?: true }>',
    intentTags: [
      'deuna',
      'pos',
      'merchant',
      'cancel',
      'cancelar',
      'anular',
      'refund',
      'devolucion',
      'reembolso',
      'estorno',
      'revertir',
      'charge',
    ],
  },
  {
    name: 'wallet.merchant_sales_report',
    uiResourceUri: 'ui://pasillo/app',
    toolset: 'wallet',
    description:
      'Aggregate paid merchant POS sales overall or filtered by sucursal (branchId), caja (registerId), and ISO date range, plus daily UTC payout totals by settlementDayIso. Use view delivery alone to read your WhatsApp report schedule and open its private settings.',
    readOnly: true,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        view: {
          type: 'string',
          enum: ['delivery'],
          description: 'Use alone for the signed-in owner’s report schedule.',
        },
        branchId: {
          type: 'string',
          description: 'Optional branch filter (sucursal).',
        },
        registerId: {
          type: 'string',
          description: 'Optional register filter (caja).',
        },
        fromIso: {
          type: 'string',
          description: 'Optional inclusive lower bound ISO-8601 timestamp.',
        },
        toIso: {
          type: 'string',
          description: 'Optional inclusive upper bound ISO-8601 timestamp.',
        },
      },
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.merchant_sales_report(args?: {view:"delivery"}|{ branchId?: string; registerId?: string; fromIso?: string; toIso?: string }): Promise<{ filters: { branchId: string | null; registerId: string | null; fromIso: string | null; toIso: string | null }; sales: { totalCount: number; totalAmountCents: number; byCurrency: Array<{ currency: string; count: number; totalAmountCents: number }>; byBranch: Array<{ branchId: string; count: number; totalAmountCents: number; byCurrency: Record<string, number> }>; byRegister: Array<{ branchId: string; registerId: string; count: number; totalAmountCents: number; byCurrency: Record<string, number> }> }; payouts: Array<{ settlementDayIso: string; currency: string; chargeCount: number; grossAmountCents: number; refundedCount: number; refundedAmountCents: number; netPayoutCents: number; totalAmountCents: number; chargeIds: string[] }> }|{action:"report_status"; section:"reports"; available:boolean; schedule:{active:boolean; cadence:string; nextAt:string|null; lastSentAt:string|null; lastError:string|null}|null; userAction?:"wallet"}>',
    intentTags: [
      'deuna',
      'pos',
      'merchant',
      'sales report',
      'reporte de ventas',
      'relatorio de vendas',
      'payout report',
      'reporte de pagos',
      'liquidacion',
      'cierre de caja',
      'sucursal',
      'caja',
      'ventas',
      'vendas',
      'payouts',
      'consolidated',
    ],
  },
  {
    name: 'wallet.manage_merchant_automation',
    uiResourceUri: 'ui://pasillo/app',
    toolset: 'wallet',
    description:
      'Check active and paused webhook counts and open private merchant settings. The signed-in owner must confirm registration, key rotation, pause, resume or revocation with a passkey. Never ask for a webhook URL or signing key in chat. Use report_status for WhatsApp delivery settings. The owner chooses the schedule in the wallet.',
    readOnly: false,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['open_settings', 'report_status'],
          description:
            'Open webhook settings or check the WhatsApp report schedule for the signed-in owner.',
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.manage_merchant_automation(args: {action:"open_settings"|"report_status"}): Promise<{action:"open_settings";section:"webhooks";active:number;paused:number;userAction:"wallet"}|{action:"report_status";section:"reports";available:boolean;schedule:{active:boolean;cadence:string;nextAt:string|null;lastSentAt:string|null;lastError:string|null}|null;userAction?:"wallet"}>',
    intentTags: [
      'deuna',
      'pos',
      'merchant',
      'webhook',
      'webhooks',
      'scheduled reports',
      'reportes programados',
      'relatorios agendados',
      'جدول التقارير',
      'automation',
      'automatizacion',
      'notificaciones',
    ],
  },
  {
    name: 'wallet.start_moneygram_ramp',
    uiResourceUri: 'ui://pasillo/app',
    toolset: 'wallet',
    description:
      'Request MoneyGram cash-in or cash-out with a positive USD amount. The owner may need to sign in before session creation. Use wallet.get_transfer_status view cash for read-only status. Stage a ready withdrawal separately with wallet.stage_anchor_cashout.',
    readOnly: false,
    destructive: false,
    inputSchema: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: ['deposit', 'withdraw'],
          description: 'Cash-in or cash-out.',
        },
        amount: {
          type: 'string',
          description: 'USD amount to two decimal places for a new session.',
        },
        network: {
          type: 'string',
          enum: ['stellar-testnet', 'stellar-mainnet'],
          description: 'Must match the linked wallet.',
        },
        transactionId: {
          type: 'string',
          description: 'Existing MoneyGram transaction ID. Omit amount when reading a receipt.',
        },
      },
      required: ['kind'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.start_moneygram_ramp(args: { kind:"deposit" | "withdraw"; network?: "stellar-testnet" | "stellar-mainnet"; amount?: string; transactionId?:string }): Promise<{mode:"login";status:"authentication_required";amountCents:number;userAction:"ramp"}|{mode:"session" | "status"; status:string; transactionId:string; userAction?:"ramp"; anchorSession: {id:string; amountCents:number; kind:string; status:string}}>',
    intentTags: [
      'moneygram',
      'moneygram ramps',
      'ramp',
      'ramps',
      'cash in',
      'cash out',
      'deposito efectivo',
      'retiro efectivo',
      'deposito en efectivo',
      'retiro en efectivo',
      'deposit',
      'withdraw',
      'sep10',
      'sep24',
      'usdc',
    ],
  },
  {
    name: 'wallet.get_spending_and_savings',
    toolset: 'wallet',
    description:
      'Return live on-chain weekly spending, daily spending patterns, category breakdown, savings rate, 4-week trend, and total wallet balance (available plus savings) in pure fiat.',
    readOnly: true,
    destructive: false,
    uiResourceUri: 'ui://pasillo/wallet-insights',
    inputSchema: {
      type: 'object',
      properties: {
        tzOffsetMinutes: {
          type: 'integer',
          minimum: -840,
          maximum: 840,
          description: 'Optional caller UTC timezone offset in minutes (-840 to 840, default 0).',
        },
        focus: {
          type: 'string',
          enum: ['overview', 'spending', 'savings'],
          description: 'Optional focus view: overview, spending, or savings (default overview).',
        },
        locale: {
          type: 'string',
          description: 'Optional response language or BCP-47 locale.',
        },
        strictUsd: {
          type: 'boolean',
          description:
            'Optional flag to fail closed instead of excluding unquoted non-USD assets (default false).',
        },
      },
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.get_spending_and_savings(args?: { tzOffsetMinutes?: number; focus?: "overview" | "spending" | "savings"; locale?: string; strictUsd?: boolean }): Promise<{ walletLinked: boolean; balanceStatus: "live" | "unlinked" | "unavailable"; focus: "overview" | "spending" | "savings"; periodLabel: string; netWorthCents: number | null; liquidBalanceCents: number | null; accounts: Array<{ account: "primary" | "secondary"; currency: string; availableCents: number }>; currencies: Array<{ currency: string; availableCents: number }>; savingsBalanceCents: number | null; weeklySpendingCents: number; spendingDeltaPct: number | null; savingsRatePct: number | null; savingsDeltaPct: number | null; dailySpending: Array<{ day: string; spentCents: number; dotHeight: number; isPeak: boolean }>; categories: Array<{ category: string; spentCents: number; sharePct: number }>; weeklyTrend: Array<{ label: string; spentCents: number; savingsRatePct: number | null }>; whatsappCard: string }>',
    intentTags: [
      'spending',
      'weekly spending',
      'savings',
      'savings rate',
      'budget',
      'cashflow',
      'patterns',
      'insights',
      'gastos',
      'gasto semanal',
      'ahorro',
      'tasa de ahorro',
      'patrones',
      'resumen financiero',
      'despesas',
      'poupanca',
      'taxa de poupanca',
    ],
  },
  {
    name: 'wallet.treasury_read',
    toolset: 'wallet',
    description:
      'Read cross-chain treasury spending policy, UTC daily and weekly remaining caps, rail readiness, live quotes across CCTP V2, LayerZero V2 (USDT0 OFT), and Axelar (ITS or GMP), or live transfer tracking across Iris v2, LayerZero Scan, and Axelarscan without side effects.',
    readOnly: true,
    destructive: false,
    uiResourceUri: 'ui://pasillo/treasury-plan',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['status', 'quote', 'track'],
          description: 'Read mode: status (default), quote a live route, or track a transfer.',
        },
        transferId: {
          type: 'string',
          description: 'Treasury transfer ID to live-track.',
        },
        sourceTxHash: {
          type: 'string',
          description: 'Source-chain transaction hash to live-track.',
        },
        sourceChain: {
          type: 'string',
          enum: TREASURY_CHAIN_ENUM,
          description: 'Source blockchain network for quote.',
        },
        destinationChain: {
          type: 'string',
          enum: TREASURY_CHAIN_ENUM,
          description: 'Destination blockchain network for quote.',
        },
        asset: {
          type: 'string',
          enum: TREASURY_ASSET_ENUM,
          description: 'Treasury asset for quote.',
        },
        amountMinor: {
          type: 'string',
          description: 'Exact positive integer source-chain minor units for quote.',
        },
        amountUsdCents: {
          type: 'integer',
          minimum: 1,
          description: 'Optional USD notional in cents for quote.',
        },
        destinationAddress: {
          type: 'string',
          description: 'Destination Stellar G.../C... strkey or 0x EVM address for quote.',
        },
        preferredRail: {
          type: 'string',
          enum: TREASURY_PREFERRED_RAIL_ENUM,
          description: 'Preferred bridge rail (default auto).',
        },
        mode: {
          type: 'string',
          enum: TREASURY_MODE_ENUM,
          description: 'Bridge mode (token_transfer, its_transfer, or gmp_contract_call).',
        },
        itsTokenId: {
          type: 'string',
          description: 'Canonical 32-byte 0x hex Axelar ITS token_id.',
        },
        finalityPreference: {
          type: 'string',
          enum: TREASURY_FINALITY_ENUM,
          description: 'CCTP finality preference (fast or standard).',
        },
        rail: {
          type: 'string',
          enum: TREASURY_RAIL_ENUM,
          description: 'Optional rail filter for status list.',
        },
        status: {
          type: 'string',
          enum: TREASURY_TRANSFER_STATUS_ENUM,
          description: 'Optional status filter for status list.',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          description: 'Maximum recent transfers to return (default 10).',
        },
      },
      required: [],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.treasury_read(args?: { action?: "status" | "quote" | "track"; transferId?: string; sourceTxHash?: string; sourceChain?: string; destinationChain?: string; asset?: "USDC" | "USDT0" | "XLM" | "EURC" | "ITS_TOKEN"; amountMinor?: string; amountUsdCents?: number; destinationAddress?: string; preferredRail?: "auto" | "cctp" | "layerzero" | "axelar"; mode?: "token_transfer" | "its_transfer" | "gmp_contract_call"; itsTokenId?: string; finalityPreference?: "fast" | "standard"; rail?: "cctp" | "layerzero" | "axelar"; status?: "quoted" | "staged_approval" | "approved" | "source_submitted" | "awaiting_l1_finality" | "attesting_or_verifying" | "destination_pending_relay" | "completed" | "failed" | "failed_stranded" | "cancelled" | "expired"; limit?: number }): Promise<{ action: "status" | "quote" | "track"; policy?: { environment: "testnet" | "mainnet"; enabled: boolean; killSwitchEngaged: boolean; allowedRails: string[]; allowedChains: string[]; allowedAssets: string[]; maxSingleTransferUsdCents: number; maxDailyVolumeUsdCents: number; maxWeeklyVolumeUsdCents: number; minLayerZeroDvnCount: number }; usage?: { dailySpentUsdCents: number; dailyRemainingUsdCents: number; weeklySpentUsdCents: number; weeklyRemainingUsdCents: number }; railReadiness?: Array<{ rail: "cctp" | "layerzero" | "axelar"; ready: boolean; reason?: string }>; quote?: { quoteId: string; selectedRail: "cctp" | "layerzero" | "axelar"; mode: "token_transfer" | "its_transfer" | "gmp_contract_call"; sourceChain: string; destinationChain: string; asset: string; amountMinor: string; amountUsdCents: number; bridgeFeeUsdCents: number; nativeGasFeeStroopsOrWei: string; estimatedSeconds: number; policyDecision: { allowed: boolean; reasons: string[] }; expiresAt: string }; transfer?: { id: string; rail: "cctp" | "layerzero" | "axelar"; status: string; sourceChain: string; destinationChain: string; asset: string; amountMinor: string; sourceTxHash?: string | null; destinationTxHash?: string | null; explorerUrl?: string | null }; recentTransfers?: Array<{ id: string; rail: "cctp" | "layerzero" | "axelar"; status: string; sourceChain: string; destinationChain: string; asset: string; amountMinor: string; amountUsdCents?: number | null; createdAt: string }> }>',
    intentTags: [
      'treasury',
      'treasury status',
      'treasury policy',
      'quote treasury',
      'cross chain',
      'cross-chain',
      'spending policy',
      'spending cap',
      'spending limit',
      'rail readiness',
      'bridge',
      'rebalance',
      'rebalancear',
      'cctp',
      'cctp v2',
      'layerzero',
      'usdt0',
      'oft',
      'axelar',
      'its',
      'gmp',
      'evm',
      'base',
      'arbitrum',
      'avalanche',
      'ethereum',
      'polygon',
      'arc',
      'iris',
      'layerzeroscan',
      'axelarscan',
      'kill switch',
      'tesoreria',
      'tesouraria',
      'politica tesoreria',
      'politica tesouraria',
      'limite gasto',
      'limite de gastos',
      'estado tesoreria',
      'puente',
      'ponte',
      'cotizar puente',
      'cotar ponte',
      'rastrear puente',
    ],
  },
  {
    name: 'wallet.stage_treasury',
    toolset: 'wallet',
    description:
      'Stage a policy-checked cross-chain treasury transfer over CCTP V2, LayerZero V2, or Axelar into pending_approvals for passkey sign-off, stage a human-set treasury spending policy update, or engage the emergency kill switch immediately.',
    readOnly: false,
    destructive: true,
    uiResourceUri: 'ui://pasillo/approval-preview',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['transfer', 'policy', 'kill_switch'],
          description:
            'Operation: stage a cross-chain transfer, stage a spending policy update, or engage emergency kill switch.',
        },
        idempotencyKey: {
          type: 'string',
          description: 'Unique idempotency key for transfer staging.',
        },
        sourceChain: {
          type: 'string',
          enum: TREASURY_CHAIN_ENUM,
          description: 'Source blockchain network.',
        },
        destinationChain: {
          type: 'string',
          enum: TREASURY_CHAIN_ENUM,
          description: 'Destination blockchain network.',
        },
        asset: {
          type: 'string',
          enum: TREASURY_ASSET_ENUM,
          description: 'Treasury asset to bridge.',
        },
        amountMinor: {
          type: 'string',
          description: 'Exact positive integer source-chain minor units.',
        },
        amountUsdCents: {
          type: 'integer',
          minimum: 1,
          description: 'Optional USD notional in cents.',
        },
        destinationAddress: {
          type: 'string',
          description: 'Destination Stellar G.../C... strkey or 0x EVM address.',
        },
        preferredRail: {
          type: 'string',
          enum: TREASURY_PREFERRED_RAIL_ENUM,
          description: 'Preferred bridge rail (default auto).',
        },
        mode: {
          type: 'string',
          enum: TREASURY_MODE_ENUM,
          description: 'Bridge mode.',
        },
        itsTokenId: {
          type: 'string',
          description: 'Canonical 32-byte 0x hex Axelar ITS token_id.',
        },
        finalityPreference: {
          type: 'string',
          enum: TREASURY_FINALITY_ENUM,
          description: 'CCTP finality preference.',
        },
        summary: {
          type: 'string',
          description: 'Optional operator memo.',
        },
        locale: {
          type: 'string',
          description: 'Optional BCP-47 locale.',
        },
        environment: {
          type: 'string',
          enum: ['testnet', 'mainnet'],
          description: 'Policy target environment.',
        },
        enabled: {
          type: 'boolean',
          description: 'Enable or disable cross-chain treasury execution.',
        },
        killSwitchEngaged: {
          type: 'boolean',
          description: 'Emergency freeze switch.',
        },
        allowedRails: {
          type: 'array',
          items: { type: 'string' },
          description: 'Allowed bridge rails: cctp, layerzero, axelar.',
        },
        allowedChains: {
          type: 'array',
          items: { type: 'string' },
          description: 'Allowed source and destination chain IDs.',
        },
        allowedAssets: {
          type: 'array',
          items: { type: 'string' },
          description: 'Allowed treasury asset symbols.',
        },
        allowedDestinationAddresses: {
          type: 'array',
          items: { type: 'string' },
          description: 'Allowlisted destination addresses.',
        },
        requireOwnTreasuryDestination: {
          type: 'boolean',
          description: 'Restrict destinations to workspace-owned addresses.',
        },
        maxSingleTransferUsdCents: {
          type: 'integer',
          minimum: 0,
          description: 'Single-move USD cap in cents.',
        },
        maxDailyVolumeUsdCents: {
          type: 'integer',
          minimum: 0,
          description: 'Rolling UTC daily USD cap in cents.',
        },
        maxWeeklyVolumeUsdCents: {
          type: 'integer',
          minimum: 0,
          description: 'Rolling UTC ISO-week USD cap in cents.',
        },
        maxSlippageBps: {
          type: 'integer',
          minimum: 0,
          maximum: 1000,
          description: 'Maximum slippage in basis points.',
        },
        maxBridgeFeeUsdCents: {
          type: 'integer',
          minimum: 0,
          description: 'Maximum bridge token fee in USD cents.',
        },
        maxNativeGasStroops: {
          type: 'string',
          description: 'Maximum native gas payment in stroops or wei.',
        },
        minLayerZeroDvnCount: {
          type: 'integer',
          minimum: 1,
          maximum: 10,
          description: 'Minimum active non-deprecated LayerZero DVNs.',
        },
        requiredLayerZeroDvns: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional pinned 32-byte 0x LayerZero DVN IDs.',
        },
        allowedAxelarItsTokenIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Allowlisted 32-byte 0x Axelar ITS token IDs.',
        },
        cooldownSeconds: {
          type: 'integer',
          minimum: 0,
          description: 'Minimum cooldown seconds between moves.',
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
    tsSignature:
      'wallet.stage_treasury(args: { action: "transfer" | "policy" | "kill_switch"; idempotencyKey?: string; sourceChain?: string; destinationChain?: string; asset?: "USDC" | "USDT0" | "XLM" | "EURC" | "ITS_TOKEN"; amountMinor?: string; amountUsdCents?: number; destinationAddress?: string; preferredRail?: "auto" | "cctp" | "layerzero" | "axelar"; mode?: "token_transfer" | "its_transfer" | "gmp_contract_call"; itsTokenId?: string; finalityPreference?: "fast" | "standard"; summary?: string; locale?: string; environment?: "testnet" | "mainnet"; enabled?: boolean; killSwitchEngaged?: boolean; allowedRails?: string[]; allowedChains?: string[]; allowedAssets?: string[]; allowedDestinationAddresses?: string[]; requireOwnTreasuryDestination?: boolean; maxSingleTransferUsdCents?: number; maxDailyVolumeUsdCents?: number; maxWeeklyVolumeUsdCents?: number; maxSlippageBps?: number; maxBridgeFeeUsdCents?: number; maxNativeGasStroops?: string; minLayerZeroDvnCount?: number; requiredLayerZeroDvns?: string[]; allowedAxelarItsTokenIds?: string[]; cooldownSeconds?: number }): Promise<{ action: "transfer"; transferId: string; idempotencyKey: string; approval: { id: string; actionType: "wallet.execute_treasury_transfer"; summary: string; amountCents: number; currency: string; status: string; expiresAt: string }; rail: "cctp" | "layerzero" | "axelar"; requiresPasskey: true } | { action: "policy" | "kill_switch"; mode: "kill_switch_engaged" | "approval_staged"; killSwitchEngaged: boolean; approval?: { id: string; actionType: "wallet.update_treasury_policy"; summary: string; amountCents: number; currency: string; status: string; expiresAt: string }; requiresPasskey?: true }>',
    intentTags: [
      'treasury',
      'stage treasury',
      'treasury policy',
      'cross chain',
      'cross-chain',
      'bridge',
      'rebalance',
      'rebalancear',
      'move funds',
      'cctp',
      'cctp v2',
      'layerzero',
      'usdt0',
      'oft',
      'axelar',
      'its',
      'gmp',
      'evm',
      'base',
      'arbitrum',
      'avalanche',
      'ethereum',
      'polygon',
      'arc',
      'spending policy',
      'spending limit',
      'spending cap',
      'policy',
      'allowlist',
      'dvn',
      'quorum',
      'kill switch',
      'emergency freeze',
      'puente',
      'ponte',
      'tesoreria',
      'tesouraria',
      'mover tesoreria',
      'transferir tesoreria',
      'politica',
      'politica tesoreria',
      'politica tesouraria',
      'limite gasto',
      'limite de gasto',
      'limite de gastos',
      'tope diario',
      'interruptor emergencia',
      'congelar tesoreria',
    ],
  },
  {
    name: 'approvals.list_pending',
    uiResourceUri: 'ui://pasillo/app',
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
    name: 'memory.recall',
    toolset: 'memory',
    description:
      'Search stored memories in the active personal or workspace scope. An unavailable service raises an error. Only a successful search can return zero matches.',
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
  const allowedToolsets = options.toolsets ? new Set(options.toolsets) : null;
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
  ['send money', ['remittance', 'transfer']],
  ['enviar plata', ['remittance', 'transfer']],
  ['enviar dinero', ['remittance', 'transfer']],
  ['enviar dinheiro', ['remittance', 'transfer']],
  ['mandar plata', ['remittance', 'transfer']],
  ['mandar dinero', ['remittance', 'transfer']],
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
  ['agregar fondos', ['deposit', 'wallet', 'anchor']],
  ['add money', ['deposit', 'wallet', 'anchor']],
  ['codigo unico', ['deuna', 'payment_code', 'create_merchant_charge', 'merchant', 'charge']],
  ['6 digitos', ['deuna', 'payment_code', 'create_merchant_charge', 'merchant', 'charge']],
  ['seis digitos', ['deuna', 'payment_code', 'create_merchant_charge', 'merchant', 'charge']],
  ['qr estatico', ['deuna', 'static_qr', 'create_merchant_charge', 'merchant', 'charge']],
  ['qr dinamico', ['deuna', 'dynamic_qr', 'create_merchant_charge', 'merchant', 'charge']],
  ['link de cobro', ['deuna', 'payment_link', 'create_merchant_charge', 'merchant', 'charge']],
  ['link de pagamento', ['deuna', 'payment_link', 'create_merchant_charge', 'merchant', 'charge']],
  ['reporte de ventas', ['merchant_sales_report', 'sales', 'merchant', 'report']],
  ['reporte de pagos', ['merchant_sales_report', 'payouts', 'merchant', 'report']],
  ['relatorio de vendas', ['merchant_sales_report', 'sales', 'merchant', 'report']],
  ['cierre de caja', ['merchant_sales_report', 'sales', 'register', 'branch']],
  ['programar reporte', ['merchant_sales_report', 'report']],
  ['agendar relatorio', ['merchant_sales_report', 'report']],
  ['registrar webhook', ['manage_merchant_automation', 'webhook']],
  ['cash in', ['moneygram', 'start_moneygram_ramp', 'deposit', 'ramp']],
  ['cash out', ['moneygram', 'start_moneygram_ramp', 'withdraw', 'ramp']],
  ['deposito efectivo', ['moneygram', 'start_moneygram_ramp', 'deposit', 'ramp']],
  ['deposito en efectivo', ['moneygram', 'start_moneygram_ramp', 'deposit', 'ramp']],
  ['retiro efectivo', ['moneygram', 'start_moneygram_ramp', 'withdraw', 'ramp']],
  ['retiro en efectivo', ['moneygram', 'start_moneygram_ramp', 'withdraw', 'ramp']],
  ['weekly spending', ['get_spending_and_savings', 'spending', 'patterns', 'insights']],
  ['savings rate', ['get_spending_and_savings', 'savings', 'patterns', 'insights']],
  ['gasto semanal', ['get_spending_and_savings', 'spending', 'gastos', 'insights']],
  ['tasa de ahorro', ['get_spending_and_savings', 'savings', 'ahorro', 'insights']],
  ['resumen financiero', ['get_spending_and_savings', 'spending', 'savings', 'insights']],
  ['taxa de poupanca', ['get_spending_and_savings', 'savings', 'poupanca', 'insights']],
  ['despesas semanais', ['get_spending_and_savings', 'spending', 'despesas', 'insights']],
  ['cross chain', ['treasury', 'treasury_read', 'stage_treasury']],
  ['treasury policy', ['stage_treasury', 'treasury_read', 'treasury', 'policy']],
  ['spending policy', ['stage_treasury', 'treasury_read', 'treasury', 'policy']],
  ['spending limit', ['stage_treasury', 'treasury_read', 'treasury', 'policy']],
  ['kill switch', ['stage_treasury', 'treasury_read', 'treasury', 'policy']],
  ['emergency freeze', ['stage_treasury', 'treasury_read', 'treasury', 'policy']],
  ['politica de tesoreria', ['stage_treasury', 'treasury_read', 'treasury', 'policy']],
  ['politica tesoreria', ['stage_treasury', 'treasury_read', 'treasury', 'policy']],
  ['politica de tesouraria', ['stage_treasury', 'treasury_read', 'treasury', 'policy']],
  ['politica tesouraria', ['stage_treasury', 'treasury_read', 'treasury', 'policy']],
  ['limite gasto', ['stage_treasury', 'treasury_read', 'treasury', 'policy']],
  ['limite de gasto', ['stage_treasury', 'treasury_read', 'treasury', 'policy']],
  ['limite de gastos', ['stage_treasury', 'treasury_read', 'treasury', 'policy']],
  ['interruptor emergencia', ['stage_treasury', 'treasury_read', 'treasury', 'policy']],
  ['congelar tesoreria', ['stage_treasury', 'treasury_read', 'treasury', 'policy']],
  ['rebalancear tesoreria', ['treasury_read', 'stage_treasury', 'treasury', 'bridge']],
  ['rebalancear tesouraria', ['treasury_read', 'stage_treasury', 'treasury', 'bridge']],
  ['axelar its', ['axelar', 'treasury_read', 'stage_treasury', 'treasury']],
  ['axelar gmp', ['axelar', 'treasury_read', 'stage_treasury', 'treasury']],
  ['layerzero scan', ['treasury_read', 'layerzeroscan', 'layerzero', 'treasury']],
  ['iris v2', ['treasury_read', 'cctp', 'treasury']],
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
  saldo: ['balance'],
  recibo: ['receipt'],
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
  fondear: ['deposit', 'wallet', 'anchor'],
  cambio: ['fx', 'quote', 'convert'],
  divisa: ['fx', 'convert'],
  rastrear: ['status', 'tracking'],
  seguimiento: ['status', 'tracking'],
  aprobacion: ['approvals', 'approval'],
  aprobaciones: ['approvals', 'approval'],
  pendiente: ['pending', 'approvals'],
  pendientes: ['pending', 'approvals'],
  documento: ['kyc', 'identity'],
  estafa: ['risk', 'screen', 'scam'],
  riesgo: ['risk', 'screen'],
  billetera: ['wallet'],
  carteira: ['wallet'],
  direccion: ['address', 'wallet'],
  endereco: ['address', 'wallet'],
  deuna: ['merchant', 'charge', 'pos'],
  cobrar: ['create_merchant_charge', 'merchant', 'charge'],
  cobro: ['merchant', 'charge'],
  cobranca: ['merchant', 'charge'],
  sucursal: ['branch', 'merchant', 'charge'],
  caja: ['register', 'merchant', 'charge'],
  devolucion: ['refund', 'cancel_or_refund_charge', 'merchant'],
  reembolso: ['refund', 'cancel_or_refund_charge', 'merchant'],
  estorno: ['refund', 'cancel_or_refund_charge', 'merchant'],
  anular: ['cancel', 'cancel_or_refund_charge', 'merchant'],
  cancelar: ['cancel', 'cancel_or_refund_charge', 'merchant'],
  ventas: ['sales', 'merchant_sales_report', 'report'],
  vendas: ['sales', 'merchant_sales_report', 'report'],
  liquidacion: ['payouts', 'merchant_sales_report'],
  webhook: ['manage_merchant_automation', 'automation'],
  webhooks: ['manage_merchant_automation', 'automation'],
  moneygram: ['start_moneygram_ramp', 'ramp', 'sep24'],
  spending: ['get_spending_and_savings', 'cashflow', 'insights'],
  spend: ['get_spending_and_savings', 'spending'],
  spent: ['get_spending_and_savings', 'spending'],
  savings: ['get_spending_and_savings', 'insights'],
  budget: ['get_spending_and_savings', 'spending', 'savings'],
  cashflow: ['get_spending_and_savings', 'spending', 'savings'],
  gastos: ['get_spending_and_savings', 'spending'],
  gasto: ['get_spending_and_savings', 'spending'],
  gaste: ['get_spending_and_savings', 'spending'],
  gastei: ['get_spending_and_savings', 'spending'],
  ahorro: ['get_spending_and_savings', 'savings'],
  ahorros: ['get_spending_and_savings', 'savings'],
  ahorre: ['get_spending_and_savings', 'savings'],
  despesas: ['get_spending_and_savings', 'spending'],
  poupanca: ['get_spending_and_savings', 'savings'],
  presupuesto: ['get_spending_and_savings', 'budget', 'spending'],
  orcamento: ['get_spending_and_savings', 'budget', 'spending'],
  patrones: ['get_spending_and_savings', 'patterns', 'insights'],
  padroes: ['get_spending_and_savings', 'patterns', 'insights'],
  treasury: ['treasury_read', 'stage_treasury'],
  tesoreria: ['treasury', 'treasury_read', 'stage_treasury'],
  tesouraria: ['treasury', 'treasury_read', 'stage_treasury'],
  bridge: ['treasury_read', 'stage_treasury', 'treasury'],
  puente: ['bridge', 'treasury_read', 'stage_treasury', 'treasury'],
  ponte: ['bridge', 'treasury_read', 'stage_treasury', 'treasury'],
  rebalance: ['treasury_read', 'stage_treasury', 'treasury'],
  rebalancear: ['rebalance', 'treasury_read', 'stage_treasury', 'treasury'],
  cctp: ['treasury', 'treasury_read', 'stage_treasury'],
  layerzero: ['treasury', 'treasury_read', 'stage_treasury'],
  usdt0: ['layerzero', 'oft', 'treasury_read', 'stage_treasury'],
  oft: ['layerzero', 'usdt0', 'treasury_read', 'stage_treasury'],
  axelar: ['treasury', 'treasury_read', 'stage_treasury'],
  gmp: ['axelar', 'treasury_read', 'stage_treasury'],
  axelarscan: ['treasury_read', 'axelar', 'treasury'],
  layerzeroscan: ['treasury_read', 'layerzero', 'treasury'],
  dvn: ['stage_treasury', 'treasury_read', 'layerzero', 'treasury'],
  dvns: ['stage_treasury', 'treasury_read', 'layerzero', 'treasury'],
  policy: ['stage_treasury', 'treasury_read', 'treasury'],
  politica: ['policy', 'stage_treasury', 'treasury_read'],
  limite: ['policy', 'cap', 'stage_treasury', 'treasury_read'],
  limites: ['policy', 'cap', 'stage_treasury', 'treasury_read'],
  tope: ['policy', 'cap', 'stage_treasury', 'treasury_read'],
  allowlist: ['stage_treasury', 'treasury_read', 'policy'],
  congelar: ['stage_treasury', 'kill', 'treasury'],
};

function normalizeSearchText(raw: string): string {
  for (let i = 0; i < raw.length; i += 1) {
    if (raw.charCodeAt(i) > 127) {
      return raw
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();
    }
  }
  return raw.toLowerCase();
}

function tokenizeNormalized(normalized: string, keepUnderscoreTokens = false): string[] {
  const tokens: string[] = [];
  let start = -1;
  const len = normalized.length;
  for (let i = 0; i < len; i += 1) {
    const code = normalized.charCodeAt(i);
    const isWord =
      (code >= 97 && code <= 122) ||
      (code >= 48 && code <= 57) ||
      (keepUnderscoreTokens && code === 95);
    if (isWord) {
      if (start === -1) start = i;
    } else if (start !== -1) {
      tokens.push(normalized.slice(start, i));
      start = -1;
    }
  }
  if (start !== -1) {
    tokens.push(normalized.slice(start));
  }
  return tokens;
}

interface WeightedQueryTerm {
  readonly term: string;
  readonly weight: number;
}

interface PrecompiledPhraseEntry {
  readonly phrase: string;
  readonly weightedTerms: readonly WeightedQueryTerm[];
}

const PRECOMPILED_TOKEN_SYNONYMS: ReadonlyMap<string, readonly WeightedQueryTerm[]> = (() => {
  const map = new Map<string, readonly WeightedQueryTerm[]>();
  for (const [token, synonyms] of Object.entries(TOKEN_SYNONYMS)) {
    const weights = new Map<string, number>();
    for (const synonym of synonyms) {
      if ((weights.get(synonym) ?? 0) < 0.7) weights.set(synonym, 0.7);
      for (const sub of tokenizeNormalized(synonym, false)) {
        if ((weights.get(sub) ?? 0) < 0.55) weights.set(sub, 0.55);
      }
    }
    map.set(
      token,
      [...weights.entries()].map(([term, weight]) => ({ term, weight }))
    );
  }
  return map;
})();

const PHRASES_BY_FIRST_TOKEN: ReadonlyMap<string, readonly PrecompiledPhraseEntry[]> = (() => {
  const byFirst = new Map<string, PrecompiledPhraseEntry[]>();
  for (const [phrase, expansions] of PHRASE_SYNONYMS) {
    const firstToken = tokenizeNormalized(phrase, false)[0];
    if (!firstToken) continue;
    const weights = new Map<string, number>();
    for (const expansion of expansions) {
      if ((weights.get(expansion) ?? 0) < 0.95) weights.set(expansion, 0.95);
      for (const sub of tokenizeNormalized(expansion, false)) {
        if ((weights.get(sub) ?? 0) < 0.7) weights.set(sub, 0.7);
      }
    }
    const entry: PrecompiledPhraseEntry = {
      phrase,
      weightedTerms: [...weights.entries()].map(([term, weight]) => ({ term, weight })),
    };
    const bucket = byFirst.get(firstToken);
    if (bucket) {
      bucket.push(entry);
    } else {
      byFirst.set(firstToken, [entry]);
    }
  }
  return byFirst;
})();

function buildExpandedQueryTerms(normalizedQuery: string): {
  readonly terms: readonly WeightedQueryTerm[];
  readonly matchedPhrases: readonly string[];
} {
  const rawTokens = tokenizeNormalized(normalizedQuery, false);
  const nonStop: string[] = [];
  for (let i = 0; i < rawTokens.length; i += 1) {
    const token = rawTokens[i]!;
    if (!MULTILINGUAL_STOPWORDS.has(token)) {
      nonStop.push(token);
    }
  }
  const coreTokens = nonStop.length > 0 ? nonStop : rawTokens;

  const weightByTerm = new Map<string, number>();
  const addTerm = (term: string, weight: number) => {
    const existing = weightByTerm.get(term);
    if (existing === undefined || weight > existing) {
      weightByTerm.set(term, weight);
    }
  };

  for (let i = 0; i < coreTokens.length; i += 1) {
    const token = coreTokens[i]!;
    addTerm(token, 1.0);
    const expanded = PRECOMPILED_TOKEN_SYNONYMS.get(token);
    if (expanded) {
      for (let j = 0; j < expanded.length; j += 1) {
        const entry = expanded[j]!;
        addTerm(entry.term, entry.weight);
      }
    }
  }

  if (normalizedQuery.includes('_')) {
    const underscoreTokens = tokenizeNormalized(normalizedQuery, true);
    for (let i = 0; i < underscoreTokens.length; i += 1) {
      const tok = underscoreTokens[i]!;
      if (tok.includes('_')) {
        addTerm(tok, 1.15);
      }
    }
  }

  const matchedPhrases: string[] = [];
  if (rawTokens.length >= 2) {
    let seenPhrases: Set<string> | null = null;
    for (let i = 0; i < rawTokens.length; i += 1) {
      const candidates = PHRASES_BY_FIRST_TOKEN.get(rawTokens[i]!);
      if (!candidates) continue;
      for (let j = 0; j < candidates.length; j += 1) {
        const candidate = candidates[j]!;
        if (seenPhrases?.has(candidate.phrase)) continue;
        if (normalizedQuery.includes(candidate.phrase)) {
          if (!seenPhrases) seenPhrases = new Set<string>();
          seenPhrases.add(candidate.phrase);
          matchedPhrases.push(candidate.phrase);
          for (let k = 0; k < candidate.weightedTerms.length; k += 1) {
            const wt = candidate.weightedTerms[k]!;
            addTerm(wt.term, wt.weight);
          }
        }
      }
    }
  }

  const terms: WeightedQueryTerm[] = [];
  for (const [term, weight] of weightByTerm) {
    terms.push({ term, weight });
  }
  return { terms, matchedPhrases };
}

const BM25_K1 = 1.5;
const BM25_B = 0.75;

interface PrecomputedToolDoc {
  readonly docIdx: number;
  readonly toolset: KnownToolset;
  readonly toolsetBit: number;
  readonly readOnly: boolean;
  readonly normalizedName: string;
  readonly shortName: string;
  readonly weightedLength: number;
}

interface PostingsEntry {
  readonly docIdx: number;
  readonly tf: number;
  readonly bm25Component: number;
}

interface PrecomputedCatalogIndex {
  readonly docCount: number;
  readonly avgDocLen: number;
  readonly docs: readonly PrecomputedToolDoc[];
  readonly postings: ReadonlyMap<string, readonly PostingsEntry[]>;
  readonly docFreq: ReadonlyMap<string, number>;
  readonly idfByTerm: ReadonlyMap<string, number>;
  readonly byNormalizedName: ReadonlyMap<string, readonly number[]>;
  readonly byShortName: ReadonlyMap<string, readonly number[]>;
  readonly byNormalizedTag: ReadonlyMap<string, readonly number[]>;
}

const CATALOG_INDEX_CACHE = new WeakMap<
  readonly CanonicalToolDescriptor[],
  PrecomputedCatalogIndex
>();

function pushIndexList(map: Map<string, number[]>, key: string, docIdx: number): void {
  const existing = map.get(key);
  if (existing) {
    if (existing[existing.length - 1] !== docIdx) {
      existing.push(docIdx);
    }
  } else {
    map.set(key, [docIdx]);
  }
}

function buildPrecomputedCatalogIndex(
  catalog: readonly CanonicalToolDescriptor[]
): PrecomputedCatalogIndex {
  const docCount = catalog.length;
  const docs: PrecomputedToolDoc[] = [];
  const rawPostings = new Map<string, Array<{ readonly docIdx: number; readonly tf: number }>>();
  const byNormalizedName = new Map<string, number[]>();
  const byShortName = new Map<string, number[]>();
  const byNormalizedTag = new Map<string, number[]>();
  let totalWeightedLength = 0;

  for (let i = 0; i < docCount; i += 1) {
    const tool = catalog[i]!;
    const tf = new Map<string, number>();
    let weightedLength = 0;

    const addTokens = (tokens: readonly string[], fieldWeight: number) => {
      for (let t = 0; t < tokens.length; t += 1) {
        const token = tokens[t]!;
        tf.set(token, (tf.get(token) ?? 0) + fieldWeight);
        weightedLength += fieldWeight;
      }
    };

    const normalizedName = normalizeSearchText(tool.name);
    const dotIdx = normalizedName.indexOf('.');
    const shortName = dotIdx >= 0 ? normalizedName.slice(dotIdx + 1) : normalizedName;

    pushIndexList(byNormalizedName, normalizedName, i);
    pushIndexList(byShortName, shortName, i);

    addTokens(tokenizeNormalized(normalizedName, false), 3.0);
    if (shortName.includes('_')) {
      addTokens([shortName], 3.5);
    }
    addTokens(tokenizeNormalized(normalizeSearchText(tool.toolset), false), 1.5);

    for (let j = 0; j < tool.intentTags.length; j += 1) {
      const normTag = normalizeSearchText(tool.intentTags[j]!);
      pushIndexList(byNormalizedTag, normTag, i);
      if (normTag.includes('_')) {
        addTokens([normTag], 2.6);
      }
      addTokens(tokenizeNormalized(normTag, false), 2.2);
    }

    const descTokens = tokenizeNormalized(normalizeSearchText(tool.description), false);
    for (let j = 0; j < descTokens.length; j += 1) {
      const token = descTokens[j]!;
      if (!MULTILINGUAL_STOPWORDS.has(token)) {
        tf.set(token, (tf.get(token) ?? 0) + 1.0);
        weightedLength += 1.0;
      }
    }

    for (const propKey of Object.keys(tool.inputSchema.properties)) {
      const camelSplit = propKey.replace(/([a-z])([A-Z])/g, '$1 $2');
      addTokens(tokenizeNormalized(normalizeSearchText(camelSplit), false), 0.75);
    }

    const clampedLen = Math.max(1, weightedLength);
    totalWeightedLength += clampedLen;
    docs.push({
      docIdx: i,
      toolset: tool.toolset,
      toolsetBit: KNOWN_TOOLSET_BIT[tool.toolset] ?? 0,
      readOnly: tool.readOnly,
      normalizedName,
      shortName,
      weightedLength: clampedLen,
    });

    for (const [term, termTf] of tf) {
      const list = rawPostings.get(term);
      if (list) {
        list.push({ docIdx: i, tf: termTf });
      } else {
        rawPostings.set(term, [{ docIdx: i, tf: termTf }]);
      }
    }
  }

  const avgDocLen = totalWeightedLength / Math.max(1, docCount);
  const postings = new Map<string, readonly PostingsEntry[]>();
  const docFreq = new Map<string, number>();
  const idfByTerm = new Map<string, number>();

  for (const [term, entries] of rawPostings) {
    const df = entries.length;
    const idf = Math.log(1 + (docCount - df + 0.5) / (df + 0.5));
    docFreq.set(term, df);
    idfByTerm.set(term, idf);

    const compiled: PostingsEntry[] = [];
    for (let i = 0; i < df; i += 1) {
      const entry = entries[i]!;
      const doc = docs[entry.docIdx]!;
      const denom = entry.tf + BM25_K1 * (1 - BM25_B + BM25_B * (doc.weightedLength / avgDocLen));
      compiled.push({
        docIdx: entry.docIdx,
        tf: entry.tf,
        bm25Component: idf * ((entry.tf * (BM25_K1 + 1)) / denom),
      });
    }
    postings.set(term, compiled);
  }

  return {
    docCount,
    avgDocLen,
    docs,
    postings,
    docFreq,
    idfByTerm,
    byNormalizedName,
    byShortName,
    byNormalizedTag,
  };
}

function getOrBuildCatalogIndex(
  catalog: readonly CanonicalToolDescriptor[]
): PrecomputedCatalogIndex {
  let cached = CATALOG_INDEX_CACHE.get(catalog);
  if (!cached) {
    cached = buildPrecomputedCatalogIndex(catalog);
    CATALOG_INDEX_CACHE.set(catalog, cached);
  }
  return cached;
}

let scratchScores = new Float64Array(64);
let scratchTouched = new Int32Array(64);

function ensureScratchCapacity(size: number): void {
  if (size > scratchScores.length) {
    const nextCap = Math.max(size, scratchScores.length * 2);
    scratchScores = new Float64Array(nextCap);
    scratchTouched = new Int32Array(nextCap);
  }
}

export interface SearchCanonicalCatalogOptions {
  readonly query: string;
  readonly toolsets?: readonly KnownToolset[];
  readonly readOnly?: boolean;
  readonly limit?: number;
}

export function searchCanonicalCatalog<T extends CanonicalToolDescriptor>(
  catalog: readonly T[],
  options: SearchCanonicalCatalogOptions
): Array<T & { score: number }> {
  if (catalog.length === 0 || options.toolsets?.length === 0) {
    return [];
  }

  const readOnly = Boolean(options.readOnly);
  const requestedToolsets = options.toolsets;
  let allowedToolsetMask = 0;
  let customToolsetFilter: ReadonlySet<string> | null = null;
  if (requestedToolsets) {
    for (let i = 0; i < requestedToolsets.length; i += 1) {
      const ts = requestedToolsets[i]!;
      const bit = KNOWN_TOOLSET_BIT[ts];
      if (bit !== undefined) {
        allowedToolsetMask |= bit;
      } else {
        customToolsetFilter = new Set<string>(requestedToolsets);
        break;
      }
    }
  }

  const maxLimit = Math.max(100, catalog.length);
  const limit =
    typeof options.limit === 'number' && Number.isFinite(options.limit)
      ? Math.min(maxLimit, Math.max(1, Math.floor(options.limit)))
      : 10;

  const trimmedQuery = options.query.trim();
  if (!trimmedQuery || trimmedQuery === '*') {
    const out: Array<T & { score: number }> = [];
    for (let i = 0; i < catalog.length && out.length < limit; i += 1) {
      const tool = catalog[i]!;
      if (readOnly && !tool.readOnly) continue;
      if (customToolsetFilter) {
        if (!customToolsetFilter.has(tool.toolset)) continue;
      } else if (allowedToolsetMask !== 0) {
        if (((KNOWN_TOOLSET_BIT[tool.toolset] ?? 0) & allowedToolsetMask) === 0) continue;
      }
      out.push(Object.assign({}, tool, { score: 1 }));
    }
    return out;
  }

  const index = getOrBuildCatalogIndex(catalog);
  const normalizedQuery = normalizeSearchText(trimmedQuery);
  const { terms, matchedPhrases } = buildExpandedQueryTerms(normalizedQuery);

  const isAllowed = (doc: PrecomputedToolDoc): boolean => {
    if (readOnly && !doc.readOnly) return false;
    if (customToolsetFilter) return customToolsetFilter.has(doc.toolset);
    if (allowedToolsetMask !== 0) return (doc.toolsetBit & allowedToolsetMask) !== 0;
    return true;
  };

  ensureScratchCapacity(index.docCount);
  const scores = scratchScores;
  const touched = scratchTouched;
  let touchedCount = 0;

  const addScore = (docIdx: number, delta: number) => {
    if (delta <= 0) return;
    if (scores[docIdx] === 0) {
      touched[touchedCount] = docIdx;
      touchedCount += 1;
    }
    scores[docIdx] = scores[docIdx]! + delta;
  };

  try {
    for (let i = 0; i < terms.length; i += 1) {
      const termEntry = terms[i]!;
      const postings = index.postings.get(termEntry.term);
      if (!postings) continue;
      const weight = termEntry.weight;
      for (let j = 0; j < postings.length; j += 1) {
        const posting = postings[j]!;
        const doc = index.docs[posting.docIdx]!;
        if (isAllowed(doc)) {
          addScore(posting.docIdx, weight * posting.bm25Component);
        }
      }
    }

    const exactNameMatches = index.byNormalizedName.get(normalizedQuery);
    if (exactNameMatches) {
      for (let i = 0; i < exactNameMatches.length; i += 1) {
        const docIdx = exactNameMatches[i]!;
        if (isAllowed(index.docs[docIdx]!)) {
          addScore(docIdx, 25);
        }
      }
    }

    const shortNameMatches = index.byShortName.get(normalizedQuery);
    if (shortNameMatches) {
      for (let i = 0; i < shortNameMatches.length; i += 1) {
        const docIdx = shortNameMatches[i]!;
        const doc = index.docs[docIdx]!;
        if (doc.normalizedName !== normalizedQuery && isAllowed(doc)) {
          addScore(docIdx, 15);
        }
      }
    }

    if (normalizedQuery.length >= 3) {
      for (let i = 0; i < index.docCount; i += 1) {
        const doc = index.docs[i]!;
        if (
          doc.normalizedName !== normalizedQuery &&
          doc.shortName !== normalizedQuery &&
          doc.normalizedName.includes(normalizedQuery) &&
          isAllowed(doc)
        ) {
          addScore(i, 4);
        }
      }
    }

    const exactTagMatches = index.byNormalizedTag.get(normalizedQuery);
    if (exactTagMatches) {
      for (let i = 0; i < exactTagMatches.length; i += 1) {
        const docIdx = exactTagMatches[i]!;
        if (isAllowed(index.docs[docIdx]!)) {
          addScore(docIdx, 6);
        }
      }
    }

    for (let p = 0; p < matchedPhrases.length; p += 1) {
      const phraseMatches = index.byNormalizedTag.get(matchedPhrases[p]!);
      if (!phraseMatches) continue;
      for (let i = 0; i < phraseMatches.length; i += 1) {
        const docIdx = phraseMatches[i]!;
        if (isAllowed(index.docs[docIdx]!)) {
          addScore(docIdx, 4);
        }
      }
    }

    if (touchedCount === 0) {
      return [];
    }

    const scored: Array<{ readonly index: number; readonly score: number }> = [];
    for (let i = 0; i < touchedCount; i += 1) {
      const docIdx = touched[i]!;
      scored.push({
        index: docIdx,
        score: Math.round(scores[docIdx]! * 10_000) / 10_000,
      });
    }

    scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.index - b.index));

    const count = Math.min(limit, scored.length);
    const out: Array<T & { score: number }> = [];
    for (let i = 0; i < count; i += 1) {
      const entry = scored[i]!;
      out.push(Object.assign({}, catalog[entry.index]!, { score: entry.score }));
    }
    return out;
  } finally {
    for (let i = 0; i < touchedCount; i += 1) {
      scores[touched[i]!] = 0;
    }
  }
}
