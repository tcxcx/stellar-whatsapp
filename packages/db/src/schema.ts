import { sql } from 'drizzle-orm';
import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

export type WorkspaceRole = 'owner' | 'admin' | 'member' | 'viewer';
export type ChannelKind = 'whatsapp';
export type OpsItemStatus = 'draft' | 'open' | 'approved' | 'executed' | 'rejected';
export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired' | 'cancelled';
export type WalletApprovalSessionKind =
  | 'transfer'
  | 'cctp_convert'
  | 'onboarding'
  | 'claimable_link'
  | 'policy_update'
  | 'guardian_update'
  | 'yield_deposit'
  | 'yield_withdraw'
  | 'anchor_cashout'
  | 'session_delegation'
  | 'payment_request'
  | 'treasury_transfer'
  | 'account_deletion';
export type BeneficiaryDeliveryRail = 'bank_deposit' | 'mobile_wallet' | 'cash_pickup';
export type ReferralStatus = 'issued' | 'claimed' | 'qualified' | 'rewarded' | 'reversed';
export type DraftFrequency = 'one_time' | 'daily' | 'weekly' | 'monthly';
export type SessionDelegationScopeKind = 'remittance' | 'fx_convert' | 'all_bounded';
export type SessionDelegationStatus = 'staged' | 'active' | 'revoked' | 'expired';
export type WhatsAppTurnRole = 'user' | 'assistant';
export type FxRateAlertStatus =
  | 'active'
  | 'triggered'
  | 'delivery_unconfirmed'
  | 'delivery_failed'
  | 'paused'
  | 'cancelled';
export type FxRateAlertDirection = 'above' | 'below';
export type InboundDepositNetwork =
  | 'stellar-testnet'
  | 'stellar-mainnet'
  | 'arc-testnet'
  | 'arc-mainnet';
export type InboundDepositSource =
  | 'webhook'
  | 'goldsky_webhook'
  | 'stellar_webhook'
  | 'stellar_rpc_poll'
  | 'arc_rpc_poll';
export type MerchantChargeMode = 'dynamic_qr' | 'payment_link' | 'payment_code' | 'static_qr';
export type MerchantChargeStatus =
  | 'open'
  | 'processing'
  | 'reversed'
  | 'paid'
  | 'expired'
  | 'cancelled'
  | 'refund_pending'
  | 'refunded';
export const MERCHANT_REPORT_CADENCES = ['daily', 'weekly', 'biweekly', 'monthly'] as const;
export type MerchantReportCadence = (typeof MERCHANT_REPORT_CADENCES)[number];
export type MerchantReportDeliveryChannel = 'whatsapp' | 'webhook' | 'email_export';
export type WalletCashflowDirection = 'inflow' | 'outflow' | 'self';
export type WalletCashflowKind =
  | 'spending_outflow'
  | 'refund_inflow'
  | 'income_inflow'
  | 'savings_deposit'
  | 'savings_withdraw'
  | 'swap_neutral';
export type WalletCashflowCategory =
  | 'remittance'
  | 'merchant_pos'
  | 'peer_transfer'
  | 'cash_out'
  | 'cash_in'
  | 'savings'
  | 'fx_swap'
  | 'other';
export type WalletCashflowFxSource =
  | 'identity_usd'
  | 'settlement_quote'
  | 'stellar_dex_live'
  | 'stablefx_live'
  | 'unquoted';
export type WalletCashflowProvenance =
  | 'goldsky_webhook'
  | 'stellar_webhook'
  | 'stellar_rpc_poll'
  | 'arc_rpc_poll'
  | 'webhook'
  | 'approval_execution'
  | 'merchant_pos'
  | 'remittance_settlement'
  | 'fx_conversion'
  | 'yield_vault'
  | 'anchor_ramp'
  | 'claimable_link'
  | 'chain_backfill'
  | 'treasury_rebalance';

export type TreasuryBridgeRailDb = 'cctp' | 'layerzero' | 'axelar';
export type TreasuryEnvironmentDb = 'testnet' | 'mainnet';
export type TreasuryTransferStatusDb =
  | 'quoted'
  | 'staged_approval'
  | 'approved'
  | 'source_submitted'
  | 'awaiting_l1_finality'
  | 'attesting_or_verifying'
  | 'destination_pending_relay'
  | 'completed'
  | 'failed'
  | 'failed_stranded'
  | 'cancelled'
  | 'expired';

export const workspaces = sqliteTable('workspaces', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  slug: text('slug').notNull(),
  plan: text('plan').notNull().default('starter'),
  currency: text('currency').notNull().default('USD'),
  createdAt: text('created_at').notNull(),
});

export const users = sqliteTable(
  'users',
  {
    id: text('id').primaryKey(),
    email: text('email').notNull(),
    displayName: text('display_name').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [uniqueIndex('users_email_idx').on(table.email)]
);

export const workspaceMembers = sqliteTable(
  'workspace_members',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    userId: text('user_id').notNull(),
    role: text('role').$type<WorkspaceRole>().notNull().default('member'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [uniqueIndex('workspace_members_ws_user_idx').on(table.workspaceId, table.userId)]
);

export const channelIdentities = sqliteTable(
  'channel_identities',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    userId: text('user_id').notNull(),
    channel: text('channel').$type<ChannelKind>().notNull(),
    externalUserId: text('external_user_id').notNull(),
    displayName: text('display_name'),
    isActiveWorkspace: integer('is_active_workspace', { mode: 'boolean' }).notNull().default(false),
    optedOutAt: text('opted_out_at'),
    receiptOptIn: integer('receipt_opt_in', { mode: 'boolean' }).notNull().default(false),
    receiptChoiceAt: text('receipt_choice_at'),
    receiptChoiceSource: text('receipt_choice_source').$type<'whatsapp' | 'wallet'>(),
    lastInboundAt: text('last_inbound_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('channel_identities_ws_ch_ext_idx').on(
      table.workspaceId,
      table.channel,
      table.externalUserId
    ),
  ]
);

export const channelOtps = sqliteTable('channel_otps', {
  id: text('id').primaryKey(),
  channel: text('channel').$type<ChannelKind>().notNull(),
  externalUserId: text('external_user_id').notNull(),
  email: text('email').notNull(),
  codeHash: text('code_hash').notNull(),
  attempts: integer('attempts').notNull().default(0),
  expiresAt: text('expires_at').notNull(),
  consumedAt: text('consumed_at'),
  createdAt: text('created_at').notNull(),
});

export const opsItems = sqliteTable('ops_items', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id').notNull(),
  createdByUserId: text('created_by_user_id').notNull(),
  kind: text('kind').notNull(),
  title: text('title').notNull(),
  counterparty: text('counterparty'),
  amountCents: integer('amount_cents').notNull().default(0),
  currency: text('currency').notNull().default('USD'),
  status: text('status').$type<OpsItemStatus>().notNull().default('draft'),
  metadataJson: text('metadata_json').notNull().default('{}'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const pendingApprovals = sqliteTable('pending_approvals', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id').notNull(),
  createdByUserId: text('created_by_user_id').notNull(),
  actionType: text('action_type').notNull(),
  summary: text('summary').notNull(),
  amountCents: integer('amount_cents').notNull().default(0),
  currency: text('currency').notNull().default('USD'),
  payloadJson: text('payload_json').notNull(),
  status: text('status').$type<ApprovalStatus>().notNull().default('pending'),
  sourceChannel: text('source_channel').notNull().default('whatsapp'),
  decidedByUserId: text('decided_by_user_id'),
  decidedAt: text('decided_at'),
  expiresAt: text('expires_at').notNull(),
  createdAt: text('created_at').notNull(),
});

export const approvalIntents = sqliteTable('approval_intents', {
  id: text('id').primaryKey(),
  approvalId: text('approval_id').notNull(),
  workspaceId: text('workspace_id').notNull(),
  userId: text('user_id').notNull(),
  tokenHash: text('token_hash').notNull(),
  channel: text('channel').notNull(),
  channelThreadId: text('channel_thread_id'),
  expiresAt: text('expires_at').notNull(),
  consumedAt: text('consumed_at'),
  createdAt: text('created_at').notNull(),
});

export const auditEvents = sqliteTable('audit_events', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id').notNull(),
  actorUserId: text('actor_user_id'),
  category: text('category').notNull(),
  action: text('action').notNull(),
  targetType: text('target_type').notNull(),
  targetId: text('target_id').notNull(),
  metadataJson: text('metadata_json').notNull().default('{}'),
  createdAt: text('created_at').notNull(),
});

export const customerWallets = sqliteTable(
  'customer_wallets',
  {
    customerId: text('customer_id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    whatsappUserId: text('whatsapp_user_id'),
    displayName: text('display_name'),
    stellarNetwork: text('stellar_network').notNull().default('stellar-testnet'),
    stellarAddress: text('stellar_address').notNull(),
    stellarDeployed: integer('stellar_deployed', { mode: 'boolean' }).notNull().default(false),
    arcNetwork: text('arc_network').notNull().default('arc-testnet'),
    arcAddress: text('arc_address').notNull(),
    arcDeployed: integer('arc_deployed', { mode: 'boolean' }).notNull().default(false),
    passkeyCredentialId: text('passkey_credential_id').notNull(),
    passkeyPublicKeySpki: text('passkey_public_key_spki').notNull(),
    passkeyRpId: text('passkey_rp_id').notNull(),
    passkeyCounter: integer('passkey_counter').notNull().default(0),
    holdingsJson: text('holdings_json').notNull().default('[]'),
    locale: text('locale'),
    onchainPolicyJson: text('onchain_policy_json').notNull().default('{}'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('idx_customer_wallets_whatsapp_user')
      .on(table.whatsappUserId)
      .where(sql`${table.whatsappUserId} IS NOT NULL`),
    index('idx_customer_wallets_ws').on(table.workspaceId),
    index('idx_customer_wallets_stellar').on(table.stellarAddress),
  ]
);

export const walletApprovalSessions = sqliteTable(
  'wallet_approval_sessions',
  {
    intentId: text('intent_id').primaryKey(),
    approvalId: text('approval_id'),
    workspaceId: text('workspace_id').notNull(),
    customerId: text('customer_id').notNull(),
    sessionKind: text('session_kind').$type<WalletApprovalSessionKind>().notNull(),
    tokenHash: text('token_hash').notNull(),
    channelThreadId: text('channel_thread_id'),
    recipientDisplayName: text('recipient_display_name').notNull(),
    bankDisplayName: text('bank_display_name').notNull(),
    destinationCity: text('destination_city').notNull(),
    preparedJson: text('prepared_json').notNull(),
    simulationJson: text('simulation_json').notNull(),
    stepsJson: text('steps_json').notNull().default('[]'),
    executionResultJson: text('execution_result_json'),
    locale: text('locale'),
    expiresAt: text('expires_at').notNull(),
    consumedAt: text('consumed_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_wallet_approval_sessions_customer').on(table.customerId, table.createdAt),
    index('idx_wallet_approval_sessions_approval').on(table.approvalId),
  ]
);

export const fxConversions = sqliteTable(
  'fx_conversions',
  {
    conversionId: text('conversion_id').primaryKey(),
    idempotencyKey: text('idempotency_key').notNull(),
    payloadJson: text('payload_json').notNull(),
    updatedAt: text('updated_at').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('idx_fx_conversions_idempotency_key').on(table.idempotencyKey),
    index('idx_fx_conversions_updated').on(table.updatedAt),
  ]
);

export const customerCompliance = sqliteTable(
  'customer_compliance',
  {
    customerId: text('customer_id').primaryKey(),
    diditSessionId: text('didit_session_id'),
    kycStatus: text('kyc_status').notNull().default('not_started'),
    fullName: text('full_name'),
    documentNumber: text('document_number'),
    countryCode: text('country_code'),
    lastTransactionId: text('last_transaction_id'),
    lastTransactionStatus: text('last_transaction_status'),
    lastTransactionScore: integer('last_transaction_score'),
    lastTransactionRulesJson: text('last_transaction_rules_json').notNull().default('[]'),
    walletAlertsJson: text('wallet_alerts_json').notNull().default('[]'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('idx_customer_compliance_didit_session').on(table.diditSessionId),
    index('idx_customer_compliance_kyc_status').on(table.kycStatus),
  ]
);

export const receiptStatusOrder = ['sent', 'failed', 'delivered', 'read', 'deleted'] as const;
export type ReceiptDeliveryStatus = (typeof receiptStatusOrder)[number];

export const inboundDeposits = sqliteTable(
  'inbound_deposits',
  {
    id: text('id').primaryKey(),
    customerId: text('customer_id').notNull(),
    workspaceId: text('workspace_id').notNull(),
    network: text('network').$type<InboundDepositNetwork>().notNull(),
    asset: text('asset').notNull(),
    amountMinor: text('amount_minor').notNull(),
    amountDisplayCents: integer('amount_display_cents').notNull().default(0),
    currency: text('currency').notNull().default('USD'),
    txHash: text('tx_hash').notNull(),
    logIndex: integer('log_index').notNull().default(0),
    senderAddress: text('sender_address'),
    source: text('source').$type<InboundDepositSource>().notNull(),
    notifiedAt: text('notified_at'),
    whatsappMessageId: text('whatsapp_message_id'),
    whatsappAttempt: text('whatsapp_attempt'),
    whatsappStatus: text('whatsapp_status').$type<ReceiptDeliveryStatus>(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('idx_inbound_deposits_unique_event').on(
      table.network,
      table.txHash,
      table.logIndex
    ),
    index('idx_inbound_deposits_customer_created').on(table.customerId, table.createdAt),
  ]
);

export const claimablePaymentLinks = sqliteTable(
  'claimable_payment_links',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    senderCustomerId: text('sender_customer_id').notNull(),
    kind: text('kind').notNull().default('claimable_link'),
    claimCodeHash: text('claim_code_hash').notNull(),
    recipientHint: text('recipient_hint'),
    note: text('note'),
    assetCode: text('asset_code').notNull().default('USDC'),
    amountCents: integer('amount_cents').notNull(),
    currency: text('currency').notNull().default('USD'),
    escrowMode: text('escrow_mode').notNull().default('soroban_escrow'),
    onchainEscrowId: text('onchain_escrow_id'),
    status: text('status').notNull().default('staged'),
    txHash: text('tx_hash'),
    claimTxHash: text('claim_tx_hash'),
    claimedByCustomerId: text('claimed_by_customer_id'),
    expiresAt: text('expires_at').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('idx_claimable_payment_links_code_hash').on(table.claimCodeHash),
    index('idx_claimable_payment_links_sender_created').on(table.senderCustomerId, table.createdAt),
  ]
);

export const walletGuardians = sqliteTable(
  'wallet_guardians',
  {
    id: text('id').primaryKey(),
    customerId: text('customer_id').notNull(),
    guardianLabel: text('guardian_label').notNull(),
    guardianWaId: text('guardian_wa_id'),
    signerKey: text('signer_key').notNull(),
    policyType: text('policy_type').notNull().default('threshold'),
    contextRuleId: integer('context_rule_id'),
    weight: integer('weight').notNull().default(1),
    status: text('status').notNull().default('pending'),
    recoveryStatus: text('recovery_status'),
    recoveryUnlockAt: text('recovery_unlock_at'),
    recoveryNewPasskeySpki: text('recovery_new_passkey_spki'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('idx_wallet_guardians_customer_status').on(table.customerId, table.status)]
);

export type AnchorNetwork = 'stellar-testnet' | 'stellar-mainnet';

export interface AnchorSettlement {
  readonly providerStatus?: string;
  readonly providerUpdatedAt?: string;
  readonly sealedPickup?: string;
  readonly counterparty?: string;
  readonly intentId?: string;
  readonly confirmedAt?: string;
  readonly logIndex?: number;
  readonly blockHash?: string | null;
  readonly blockOrLedger?: number | null;
}

export const anchorSessions = sqliteTable(
  'anchor_sessions',
  {
    id: text('id').primaryKey(),
    customerId: text('customer_id').notNull(),
    workspaceId: text('workspace_id').notNull(),
    network: text('network').$type<AnchorNetwork>(),
    walletAddress: text('wallet_address'),
    revision: integer('revision').notNull().default(0),
    settlement: text('settlement_json', { mode: 'json' })
      .$type<AnchorSettlement>()
      .notNull()
      .default({}),
    anchorDomain: text('anchor_domain').notNull(),
    kind: text('kind').notNull(),
    externalTxId: text('external_tx_id'),
    interactiveUrl: text('interactive_url'),
    assetCode: text('asset_code').notNull().default('USD'),
    amountCents: integer('amount_cents').notNull().default(0),
    status: text('status').notNull().default('initiated'),
    memo: text('memo'),
    stellarTxHash: text('stellar_tx_hash'),
    expiresAt: text('expires_at').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('idx_anchor_sessions_customer_created').on(table.customerId, table.createdAt),
    uniqueIndex('idx_anchor_external').on(table.network, table.anchorDomain, table.externalTxId),
    uniqueIndex('idx_anchor_transaction').on(
      table.network,
      table.stellarTxHash,
      table.walletAddress,
      table.kind
    ),
  ]
);

export const yieldPositions = sqliteTable(
  'yield_positions',
  {
    id: text('id').primaryKey(),
    customerId: text('customer_id').notNull(),
    protocol: text('protocol').notNull(),
    vaultAddress: text('vault_address').notNull(),
    assetCode: text('asset_code').notNull().default('USDC'),
    principalUnits: text('principal_units').notNull().default('0'),
    sharesUnits: text('shares_units').notNull().default('0'),
    usdEquivalentCents: integer('usd_equivalent_cents').notNull().default(0),
    apyBps: integer('apy_bps').notNull().default(0),
    lastTxHash: text('last_tx_hash'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('idx_yield_positions_customer_vault').on(table.customerId, table.vaultAddress),
  ]
);

export const fxRateAlerts = sqliteTable(
  'fx_rate_alerts',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    customerId: text('customer_id').notNull(),
    whatsappUserId: text('whatsapp_user_id'),
    baseCurrency: text('base_currency').notNull(),
    quoteCurrency: text('quote_currency').notNull(),
    direction: text('direction').$type<FxRateAlertDirection>().notNull(),
    targetRateMicros: integer('target_rate_micros').notNull(),
    consentBinding: text('consent_binding'),
    observedRateMicros: integer('observed_rate_micros'),
    status: text('status').$type<FxRateAlertStatus>().notNull().default('active'),
    cooldownUntil: text('cooldown_until'),
    lastTriggeredAt: text('last_triggered_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('idx_fx_alert_active_consent')
      .on(table.consentBinding)
      .where(sql`status = 'active'`),
    index('idx_fx_alert_customer').on(table.customerId, table.createdAt, table.id),
    index('idx_fx_rate_alerts_status_pair').on(
      table.status,
      table.baseCurrency,
      table.quoteCurrency
    ),
  ]
);

export const beneficiaries = sqliteTable(
  'beneficiaries',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    customerId: text('customer_id').notNull(),
    fullName: text('full_name').notNull(),
    countryCode: text('country_code').notNull(),
    city: text('city'),
    deliveryRail: text('delivery_rail')
      .$type<BeneficiaryDeliveryRail>()
      .notNull()
      .default('bank_deposit'),
    bankCode: text('bank_code'),
    bankName: text('bank_name'),
    accountType: text('account_type'),
    accountNumber: text('account_number'),
    documentId: text('document_id'),
    walletProvider: text('wallet_provider'),
    phoneNumber: text('phone_number'),
    pickupPartner: text('pickup_partner'),
    metadataJson: text('metadata_json').notNull().default('{}'),
    lastUsedAt: text('last_used_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('idx_beneficiaries_customer_last_used').on(table.customerId, table.lastUsedAt),
    index('idx_beneficiaries_workspace_customer').on(table.workspaceId, table.customerId),
  ]
);

export const remittanceSettlements = sqliteTable(
  'remittance_settlements',
  {
    settlementId: text('settlement_id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    customerId: text('customer_id').notNull(),
    quoteId: text('quote_id').notNull(),
    beneficiaryId: text('beneficiary_id'),
    corridor: text('corridor').notNull(),
    deliveryRail: text('delivery_rail')
      .$type<BeneficiaryDeliveryRail>()
      .notNull()
      .default('bank_deposit'),
    sendCurrency: text('send_currency').notNull(),
    receiveCurrency: text('receive_currency').notNull(),
    sendAmountCents: integer('send_amount_cents').notNull(),
    feeCents: integer('fee_cents').notNull(),
    receiveAmountCents: integer('receive_amount_cents').notNull(),
    fxRate: text('fx_rate').notNull().default('1.000000'),
    sourceChain: text('source_chain').notNull().default('XLM'),
    walletTxHash: text('wallet_tx_hash'),
    idempotencyKey: text('idempotency_key').notNull(),
    status: text('status').notNull().default('quoted'),
    referenceCode: text('reference_code').notNull(),
    providerName: text('provider_name'),
    providerReference: text('provider_reference'),
    receiptUrl: text('receipt_url'),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    metadataJson: text('metadata_json').notNull().default('{}'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('idx_remittance_settlements_idempotency_key').on(table.idempotencyKey),
    uniqueIndex('idx_remittance_settlements_reference_code').on(table.referenceCode),
    index('idx_remittance_settlements_customer_created').on(table.customerId, table.createdAt),
    index('idx_remittance_settlements_status').on(table.status),
  ]
);

export const referrals = sqliteTable(
  'referrals',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    referrerCustomerId: text('referrer_customer_id').notNull(),
    referralCode: text('referral_code').notNull(),
    referredCustomerId: text('referred_customer_id'),
    status: text('status').$type<ReferralStatus>().notNull().default('issued'),
    rewardCents: integer('reward_cents').notNull().default(0),
    currency: text('currency').notNull().default('USD'),
    qualifyingSettlementId: text('qualifying_settlement_id'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('idx_referrals_code').on(table.referralCode),
    index('idx_referrals_referrer').on(table.referrerCustomerId),
    uniqueIndex('idx_referrals_referred_unique')
      .on(table.referredCustomerId)
      .where(sql`${table.referredCustomerId} IS NOT NULL`),
  ]
);

export const mcpTokens = sqliteTable(
  'mcp_tokens',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    actorId: text('actor_id').notNull(),
    tokenHash: text('token_hash').notNull(),
    bindingHash: text('binding_hash').notNull(),
    scope: text('scope').$type<'personal' | 'workspace'>().notNull(),
    readOnly: integer('read_only', { mode: 'boolean' }).notNull(),
    toolsets: text('toolsets_json', { mode: 'json' }).$type<readonly string[]>().notNull(),
    issuedAt: integer('issued_at').notNull(),
    expiresAt: integer('expires_at').notNull(),
    revokedAt: integer('revoked_at'),
  },
  (table) => [
    index('idx_mcp_tokens_actor').on(table.workspaceId, table.actorId, table.expiresAt),
    index('idx_mcp_tokens_expiry').on(table.expiresAt),
  ]
);

export type McpTokenRecord = Readonly<typeof mcpTokens.$inferSelect>;

export const mcpStashes = sqliteTable(
  'mcp_stashes',
  {
    stashId: text('stash_id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    actorId: text('actor_id').notNull(),
    sessionId: text('session_id'),
    toolName: text('tool_name').notNull(),
    contentType: text('content_type').notNull().default('application/json'),
    totalBytes: integer('total_bytes').notNull(),
    payloadText: text('payload_text').notNull(),
    expiresAt: text('expires_at').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('idx_mcp_stashes_workspace_created').on(table.workspaceId, table.createdAt)]
);

export const mcpLoopState = sqliteTable('mcp_loop_state', {
  sessionKey: text('session_key').primaryKey(),
  lastFingerprint: text('last_fingerprint').notNull(),
  consecutiveCount: integer('consecutive_count').notNull().default(0),
  lastOk: integer('last_ok', { mode: 'boolean' }).notNull().default(true),
  updatedAt: text('updated_at').notNull(),
});

export const sessionDelegations = sqliteTable(
  'session_delegations',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    customerId: text('customer_id').notNull(),
    delegateLabel: text('delegate_label').notNull(),
    delegatePublicKey: text('delegate_public_key').notNull(),
    scopeKind: text('scope_kind').$type<SessionDelegationScopeKind>().notNull(),
    recurrence: text('recurrence').$type<DraftFrequency>().notNull().default('one_time'),
    termsHash: text('terms_hash'),
    maxPerTxCents: integer('max_per_tx_cents').notNull(),
    maxDailyCents: integer('max_daily_cents').notNull(),
    spentTodayCents: integer('spent_today_cents').notNull().default(0),
    spentDayIso: text('spent_day_iso'),
    allowedCorridorsJson: text('allowed_corridors_json').notNull().default('[]'),
    contextRuleId: integer('context_rule_id'),
    status: text('status').$type<SessionDelegationStatus>().notNull().default('staged'),
    expiresAt: text('expires_at').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('idx_session_delegations_customer_status').on(table.customerId, table.status)]
);

export const whatsappTurnHistory = sqliteTable(
  'whatsapp_turn_history',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    channelThreadId: text('channel_thread_id').notNull(),
    role: text('role').$type<WhatsAppTurnRole>().notNull(),
    content: text('content').notNull(),
    metadataJson: text('metadata_json').notNull().default('{}'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_whatsapp_turn_history_ws_thread_created').on(
      table.workspaceId,
      table.channelThreadId,
      table.createdAt
    ),
  ]
);

export const merchantCharges = sqliteTable(
  'merchant_charges',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    merchantCustomerId: text('merchant_customer_id').notNull(),
    mode: text('mode').$type<MerchantChargeMode>().notNull(),
    branchId: text('branch_id'),
    registerId: text('register_id'),
    concept: text('concept').notNull(),
    detail: text('detail'),
    currency: text('currency').notNull().default('USD'),
    amountCents: integer('amount_cents'),
    fixedAmount: integer('fixed_amount', { mode: 'boolean' }).notNull(),
    paymentCode: text('payment_code'),
    paymentCodeExpiresAt: text('payment_code_expires_at'),
    stellarUri: text('stellar_uri').notNull(),
    payUrl: text('pay_url').notNull(),
    status: text('status').$type<MerchantChargeStatus>().notNull().default('open'),
    paidAmountCents: integer('paid_amount_cents'),
    payerCustomerId: text('payer_customer_id'),
    payerAddress: text('payer_address'),
    txHash: text('tx_hash'),
    settlementDayIso: text('settlement_day_iso'),
    parentStaticChargeId: text('parent_static_charge_id'),
    refundApprovalId: text('refund_approval_id'),
    refundTxHash: text('refund_tx_hash'),
    metadataJson: text('metadata_json').notNull().default('{}'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    paidAt: text('paid_at'),
    cancelledAt: text('cancelled_at'),
    refundedAt: text('refunded_at'),
  },
  (table) => [
    index('idx_merchant_charges_ws_created').on(table.workspaceId, table.createdAt),
    index('idx_merchant_charges_ws_branch_settlement').on(
      table.workspaceId,
      table.branchId,
      table.settlementDayIso
    ),
    index('idx_merchant_customer_created').on(
      table.workspaceId,
      table.merchantCustomerId,
      table.createdAt
    ),
    index('idx_merchant_customer_paid')
      .on(table.workspaceId, table.merchantCustomerId, table.paidAt)
      .where(sql`${table.paidAt} IS NOT NULL`),
    index('idx_merchant_customer_refunded')
      .on(table.workspaceId, table.merchantCustomerId, table.refundedAt)
      .where(sql`${table.refundedAt} IS NOT NULL`),
    index('idx_merchant_charges_code_status').on(table.paymentCode, table.status),
    uniqueIndex('idx_merchant_static_intent').on(
      table.parentStaticChargeId,
      sql`json_extract(${table.metadataJson}, '$.paymentReceipt.intentId')`
    ),
    uniqueIndex('idx_merchant_payment_tx').on(sql`lower(${table.txHash})`),
    uniqueIndex('idx_merchant_refund_tx').on(sql`lower(${table.refundTxHash})`),
    index('idx_merchant_open_destination').on(
      sql`json_extract(${table.metadataJson}, '$.network')`,
      sql`json_extract(${table.metadataJson}, '$.destination')`,
      table.status
    ),
  ]
);

export const merchantWebhooks = sqliteTable(
  'merchant_webhooks',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    url: text('url').notNull(),
    signingSecret: text('signing_secret').notNull(),
    merchantCustomerId: text('merchant_customer_id'),
    revision: integer('revision').notNull().default(1),
    revokedAt: text('revoked_at'),
    lastChangeId: text('last_change_id'),
    lastDeliveryJson: text('last_delivery_json'),
    eventsJson: text('events_json').notNull().default('[]'),
    notifyWhatsappPhone: text('notify_whatsapp_phone'),
    notifyEmail: text('notify_email'),
    active: integer('active', { mode: 'boolean' }).notNull().default(true),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('idx_merchant_webhooks_ws_active').on(table.workspaceId, table.active)]
);

export const merchantReportSchedules = sqliteTable(
  'merchant_report_schedules',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    branchId: text('branch_id'),
    cadence: text('cadence').$type<MerchantReportCadence>().notNull(),
    deliveryChannel: text('delivery_channel').$type<MerchantReportDeliveryChannel>().notNull(),
    destination: text('destination').notNull(),
    active: integer('active', { mode: 'boolean' }).notNull().default(true),
    lastSentAt: text('last_sent_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('idx_merchant_report_schedules_ws_active').on(table.workspaceId, table.active)]
);

export const walletCashflowEvents = sqliteTable(
  'wallet_cashflow_events',
  {
    id: text('id').primaryKey(),
    customerId: text('customer_id').notNull(),
    workspaceId: text('workspace_id').notNull(),
    network: text('network').$type<InboundDepositNetwork>().notNull(),
    txHash: text('tx_hash').notNull(),
    logIndex: integer('log_index').notNull().default(-1),
    blockOrLedger: integer('block_or_ledger'),
    blockHash: text('block_hash'),
    direction: text('direction').$type<WalletCashflowDirection>().notNull(),
    kind: text('kind').$type<WalletCashflowKind>().notNull(),
    category: text('category').$type<WalletCashflowCategory>().notNull().default('other'),
    provenance: text('provenance').$type<WalletCashflowProvenance>().notNull(),
    asset: text('asset').notNull(),
    currency: text('currency').notNull().default('USD'),
    amountMinor: text('amount_minor').notNull(),
    amountDisplayCents: integer('amount_display_cents').notNull(),
    amountUsdCents: integer('amount_usd_cents'),
    fxRateMicros: integer('fx_rate_micros'),
    fxSource: text('fx_source').$type<WalletCashflowFxSource>().notNull().default('unquoted'),
    counterpartyAddress: text('counterparty_address'),
    counterpartyLabel: text('counterparty_label'),
    referenceId: text('reference_id'),
    occurredAtMs: integer('occurred_at_ms').notNull(),
    reorgedAt: text('reorged_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('idx_wallet_cashflow_unique_event').on(
      table.customerId,
      table.network,
      table.txHash,
      table.logIndex,
      table.direction
    ),
    index('idx_wallet_cashflow_active_window')
      .on(table.customerId, table.occurredAtMs)
      .where(sql`${table.reorgedAt} IS NULL`),
    index('idx_wallet_cashflow_chain_tx').on(table.network, table.txHash, table.logIndex),
  ]
);

export const stellarReceiptBindings = sqliteTable(
  'stellar_receipt_bindings',
  {
    network: text('network').$type<InboundDepositNetwork>().notNull(),
    txHash: text('tx_hash').notNull(),
    innerHash: text('inner_hash').notNull(),
    invocationHash: text('invocation_hash'),
    relayTransactionId: text('relay_transaction_id').notNull(),
    blockOrLedger: integer('block_or_ledger').notNull(),
    blockHash: text('block_hash').notNull(),
    status: text('status').$type<'confirmed' | 'failed'>().notNull(),
  },
  (t) => [
    uniqueIndex('idx_stellar_receipt_binding').on(
      t.network,
      t.txHash,
      t.relayTransactionId,
      t.blockOrLedger,
      t.blockHash,
      t.status
    ),
    index('idx_stellar_receipt_inner').on(t.network, t.innerHash, t.txHash),
    index('idx_stellar_receipt_job')
      .on(t.network, t.relayTransactionId, t.invocationHash)
      .where(sql`${t.relayTransactionId} <> ''`),
  ]
);

export const chainReceipts = sqliteTable(
  'chain_receipts',
  {
    network: text('network').$type<InboundDepositNetwork>().notNull(),
    txHash: text('tx_hash').notNull(),
    blockOrLedger: integer('block_or_ledger').notNull(),
    blockHash: text('block_hash'),
    status: text('status').$type<'confirmed' | 'failed'>().notNull(),
  },
  (t) => [uniqueIndex('idx_chain_receipt').on(t.network, t.txHash)]
);

export const walletCashflowInclusions = sqliteTable(
  'wallet_cashflow_inclusions',
  {
    position: integer('position').primaryKey({ autoIncrement: true }),
    network: text('network').$type<InboundDepositNetwork>().notNull(),
    txHash: text('tx_hash').notNull(),
    logIndex: integer('log_index').notNull(),
    blockHash: text('block_hash').notNull(),
    blockOrLedger: integer('block_or_ledger'),
    pendingJson: text('pending_json'),
  },
  (table) => [
    uniqueIndex('idx_wallet_cashflow_inclusion').on(
      table.network,
      table.txHash,
      table.logIndex,
      table.blockHash
    ),
  ]
);

export const walletCashflowRemovals = sqliteTable(
  'wallet_cashflow_removals',
  {
    network: text('network').$type<InboundDepositNetwork>().notNull(),
    txHash: text('tx_hash').notNull(),
    logIndex: integer('log_index').notNull(),
    blockHash: text('block_hash').notNull().default(''),
    blockOrLedger: integer('block_or_ledger'),
    reorgedAt: text('reorged_at').notNull(),
  },
  (table) => [
    uniqueIndex('idx_wallet_cashflow_removal').on(
      table.network,
      table.txHash,
      table.logIndex,
      table.blockHash
    ),
  ]
);

export const treasuryPolicies = sqliteTable(
  'treasury_policies',
  {
    workspaceId: text('workspace_id').primaryKey(),
    customerId: text('customer_id').notNull(),
    policyVersion: integer('policy_version').notNull().default(1),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    killSwitchEngaged: integer('kill_switch_engaged', { mode: 'boolean' }).notNull().default(false),
    environment: text('environment').$type<TreasuryEnvironmentDb>().notNull().default('testnet'),
    allowedRailsJson: text('allowed_rails_json').notNull().default('["cctp"]'),
    allowedChainsJson: text('allowed_chains_json').notNull().default('[]'),
    allowedAssetsJson: text('allowed_assets_json').notNull().default('["USDC"]'),
    allowedDestinationsJson: text('allowed_destinations_json').notNull().default('[]'),
    requireOwnTreasuryDestination: integer('require_own_treasury_destination', { mode: 'boolean' })
      .notNull()
      .default(true),
    maxSingleTransferUsdCents: integer('max_single_transfer_usd_cents').notNull(),
    maxDailyVolumeUsdCents: integer('max_daily_volume_usd_cents').notNull(),
    dailySpentUsdCents: integer('daily_spent_usd_cents').notNull().default(0),
    spentDayUtcIso: text('spent_day_utc_iso'),
    maxWeeklyVolumeUsdCents: integer('max_weekly_volume_usd_cents').notNull(),
    weeklySpentUsdCents: integer('weekly_spent_usd_cents').notNull().default(0),
    spentWeekUtcIso: text('spent_week_utc_iso'),
    requirePasskeyAboveUsdCents: integer('require_passkey_above_usd_cents').notNull().default(0),
    maxSlippageBps: integer('max_slippage_bps').notNull().default(50),
    maxBridgeFeeUsdCents: integer('max_bridge_fee_usd_cents').notNull().default(500),
    maxNativeGasStroops: text('max_native_gas_stroops').notNull().default('50000000'),
    minLayerzeroDvnCount: integer('min_layerzero_dvn_count').notNull().default(2),
    requiredLayerzeroDvnsJson: text('required_layerzero_dvns_json').notNull().default('[]'),
    allowedAxelarItsTokenIdsJson: text('allowed_axelar_its_token_ids_json').notNull().default('[]'),
    cooldownSeconds: integer('cooldown_seconds').notNull().default(0),
    lastExecutedAt: text('last_executed_at'),
    updatedByUserId: text('updated_by_user_id').notNull(),
    updatedByApprovalId: text('updated_by_approval_id'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('idx_treasury_policies_customer').on(table.customerId)]
);

export const treasuryTransfers = sqliteTable(
  'treasury_transfers',
  {
    transferId: text('transfer_id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    customerId: text('customer_id').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    rail: text('rail').$type<TreasuryBridgeRailDb>().notNull(),
    status: text('status').$type<TreasuryTransferStatusDb>().notNull(),
    sourceChain: text('source_chain').notNull(),
    destinationChain: text('destination_chain').notNull(),
    asset: text('asset').notNull(),
    sourceAddress: text('source_address').notNull(),
    destinationAddress: text('destination_address').notNull(),
    isOwnTreasuryRebalance: integer('is_own_treasury_rebalance', { mode: 'boolean' })
      .notNull()
      .default(true),
    amountSourceMinor: text('amount_source_minor').notNull(),
    expectedDestinationMinor: text('expected_destination_minor').notNull(),
    actualDestinationMinor: text('actual_destination_minor'),
    amountUsdCents: integer('amount_usd_cents').notNull(),
    bridgeFeeUsdCents: integer('bridge_fee_usd_cents').notNull().default(0),
    nativeGasFeeMinor: text('native_gas_fee_minor').notNull().default('0'),
    approvalId: text('approval_id'),
    approvalIntentId: text('approval_intent_id'),
    budgetConsumed: integer('budget_consumed', { mode: 'boolean' }).notNull().default(false),
    budgetDayUtcIso: text('budget_day_utc_iso'),
    budgetWeekUtcIso: text('budget_week_utc_iso'),
    sourceTxHash: text('source_tx_hash'),
    externalMessageId: text('external_message_id'),
    destinationTxHash: text('destination_tx_hash'),
    quoteJson: text('quote_json').notNull(),
    preparedPayloadJson: text('prepared_payload_json').notNull(),
    trackingJson: text('tracking_json'),
    historyJson: text('history_json').notNull().default('[]'),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    quoteExpiresAt: text('quote_expires_at').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    completedAt: text('completed_at'),
  },
  (table) => [
    uniqueIndex('idx_treasury_transfers_ws_idempotency').on(
      table.workspaceId,
      table.idempotencyKey
    ),
    index('idx_treasury_transfers_ws_created').on(table.workspaceId, table.createdAt),
    index('idx_treasury_transfers_approval')
      .on(table.approvalId)
      .where(sql`${table.approvalId} IS NOT NULL`),
    index('idx_treasury_transfers_status_updated').on(table.status, table.updatedAt),
    uniqueIndex('idx_treasury_source_tx')
      .on(table.sourceChain, table.sourceTxHash)
      .where(sql`${table.sourceTxHash} IS NOT NULL`),
    uniqueIndex('idx_treasury_destination_tx')
      .on(table.destinationChain, table.destinationTxHash)
      .where(sql`${table.destinationTxHash} IS NOT NULL`),
  ]
);

/** An approved payment in one of these states has not reached its end. */
export const OPEN_APPROVAL_STATUSES = [
  'executing',
  'broadcast_uncertain',
  'submitted',
  'applying',
  'retry_projection',
  'deploying',
  'awaiting_conversion',
  'unverified',
] as const;
export const OPEN_CLAIM_STATUSES = ['redeeming', 'returning', 'review_required'] as const;
const oneOf = (values: readonly string[]) => `IN (${values.map((v) => `'${v}'`).join(', ')})`;
/** SQLite uses a partial index only for a query that repeats its condition word for word. */
export const OPEN_APPROVAL_SQL = `json_extract(execution_result_json, '$.status') ${oneOf(OPEN_APPROVAL_STATUSES)}`;
export const OPEN_CLAIM_SQL = `status ${oneOf(OPEN_CLAIM_STATUSES)}`;
/** A link that holds money. Once it expires, the money belongs back with the sender. */
export const FUNDED_CLAIM_SQL = `status = 'funded'`;

export const SCHEMA_DDL_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS workspaces (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    slug TEXT NOT NULL,
    plan TEXT NOT NULL DEFAULT 'starter',
    currency TEXT NOT NULL DEFAULT 'USD',
    created_at TEXT NOT NULL
  );`,
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    created_at TEXT NOT NULL
  );`,
  `CREATE TABLE IF NOT EXISTS workspace_members (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'member',
    created_at TEXT NOT NULL,
    UNIQUE(workspace_id, user_id)
  );`,
  `CREATE TABLE IF NOT EXISTS channel_identities (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    channel TEXT NOT NULL,
    external_user_id TEXT NOT NULL,
    display_name TEXT,
    is_active_workspace INTEGER NOT NULL DEFAULT 0,
    opted_out_at TEXT,
    receipt_opt_in INTEGER NOT NULL DEFAULT 0,
    receipt_choice_at TEXT,
    receipt_choice_source TEXT,
    last_inbound_at TEXT,
    created_at TEXT NOT NULL,
    UNIQUE(workspace_id, channel, external_user_id)
  );`,
  `CREATE TABLE IF NOT EXISTS channel_otps (
    id TEXT PRIMARY KEY,
    channel TEXT NOT NULL,
    external_user_id TEXT NOT NULL,
    email TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    expires_at TEXT NOT NULL,
    consumed_at TEXT,
    created_at TEXT NOT NULL
  );`,
  `CREATE TABLE IF NOT EXISTS ops_items (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    created_by_user_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    counterparty TEXT,
    amount_cents INTEGER NOT NULL DEFAULT 0,
    currency TEXT NOT NULL DEFAULT 'USD',
    status TEXT NOT NULL DEFAULT 'draft',
    metadata_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,
  `CREATE TABLE IF NOT EXISTS pending_approvals (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    created_by_user_id TEXT NOT NULL,
    action_type TEXT NOT NULL,
    summary TEXT NOT NULL,
    amount_cents INTEGER NOT NULL DEFAULT 0,
    currency TEXT NOT NULL DEFAULT 'USD',
    payload_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    source_channel TEXT NOT NULL DEFAULT 'whatsapp',
    decided_by_user_id TEXT,
    decided_at TEXT,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );`,
  `CREATE TABLE IF NOT EXISTS approval_intents (
    id TEXT PRIMARY KEY,
    approval_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    token_hash TEXT NOT NULL,
    channel TEXT NOT NULL,
    channel_thread_id TEXT,
    expires_at TEXT NOT NULL,
    consumed_at TEXT,
    created_at TEXT NOT NULL
  );`,
  `CREATE TABLE IF NOT EXISTS audit_events (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    actor_user_id TEXT,
    category TEXT NOT NULL,
    action TEXT NOT NULL,
    target_type TEXT NOT NULL,
    target_id TEXT NOT NULL,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );`,
  `CREATE INDEX IF NOT EXISTS idx_channel_identities_ws ON channel_identities (workspace_id, channel);`,
  `CREATE INDEX IF NOT EXISTS idx_pending_approvals_ws_status ON pending_approvals (workspace_id, status);`,
  `CREATE INDEX IF NOT EXISTS idx_audit_events_ws_created ON audit_events (workspace_id, created_at DESC);`,
  `CREATE TABLE IF NOT EXISTS customer_wallets (
    customer_id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    whatsapp_user_id TEXT,
    display_name TEXT,
    stellar_network TEXT NOT NULL DEFAULT 'stellar-testnet',
    stellar_address TEXT NOT NULL,
    stellar_deployed INTEGER NOT NULL DEFAULT 0,
    arc_network TEXT NOT NULL DEFAULT 'arc-testnet',
    arc_address TEXT NOT NULL,
    arc_deployed INTEGER NOT NULL DEFAULT 0,
    passkey_credential_id TEXT NOT NULL,
    passkey_public_key_spki TEXT NOT NULL,
    passkey_rp_id TEXT NOT NULL,
    passkey_counter INTEGER NOT NULL DEFAULT 0,
    holdings_json TEXT NOT NULL DEFAULT '[]',
    locale TEXT,
    onchain_policy_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,
  `CREATE TABLE IF NOT EXISTS fx_principal_quotes (
  quote_hash TEXT PRIMARY KEY NOT NULL,
  terms_hash TEXT NOT NULL,
  sealed_terms TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  execution_key TEXT UNIQUE,
  request_hash TEXT,
  submitted_at INTEGER,
  sealed_outcome TEXT,
  CHECK (
    (execution_key IS NULL AND request_hash IS NULL AND submitted_at IS NULL AND sealed_outcome IS NULL)
    OR (execution_key IS NOT NULL AND request_hash IS NOT NULL AND submitted_at IS NOT NULL)
  )
);`,
  `CREATE INDEX IF NOT EXISTS idx_fx_principal_expiry ON fx_principal_quotes(expires_at) WHERE submitted_at IS NULL;`,
  `CREATE TABLE IF NOT EXISTS wallet_quotes (
     id TEXT PRIMARY KEY NOT NULL,
     owner_hash TEXT NOT NULL,
     terms_json TEXT NOT NULL,
     expires_at INTEGER NOT NULL,
     locked_at INTEGER,
     approval_id TEXT UNIQUE
  );`,
  `CREATE INDEX IF NOT EXISTS idx_wallet_quotes_expiry ON wallet_quotes(expires_at);`,
  `CREATE TABLE IF NOT EXISTS wallet_commands (
  command_id TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  result TEXT
);`,
  `CREATE INDEX IF NOT EXISTS idx_wallet_commands_age ON wallet_commands(created_at) WHERE result IS NOT NULL;`,
  `CREATE TABLE IF NOT EXISTS wallet_contacts (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  phone TEXT NOT NULL,
  name TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (workspace_id, customer_id, phone)
);`,
  `CREATE INDEX IF NOT EXISTS idx_wallet_contacts_owner ON wallet_contacts(workspace_id,customer_id,updated_at DESC);`,
  `CREATE TABLE IF NOT EXISTS wallet_profile_images (
  customer_id TEXT PRIMARY KEY,
  content_type TEXT NOT NULL,
  image BLOB NOT NULL,
  updated_at TEXT NOT NULL
);`,
  `CREATE TABLE IF NOT EXISTS nearby_meetings (
  id TEXT PRIMARY KEY NOT NULL,
  beacon TEXT NOT NULL UNIQUE,
  receiver_customer_id TEXT NOT NULL,
  sender_customer_id TEXT CHECK (sender_customer_id <> receiver_customer_id),
  number INTEGER NOT NULL CHECK (number BETWEEN 100 AND 999),
  choices_json TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('open', 'choosing', 'ready', 'paying', 'closed')),
  closed_reason TEXT CHECK (closed_reason IN ('left', 'number_mismatch', 'expired')),
  amount_cents INTEGER CHECK (amount_cents > 0),
  currency TEXT CHECK (currency IN ('USD', 'EUR')),
  intent_id TEXT UNIQUE,
  expires_at INTEGER NOT NULL,
  CHECK ((state = 'closed') = (closed_reason IS NOT NULL)),
  CHECK (state NOT IN ('choosing', 'ready', 'paying') OR sender_customer_id IS NOT NULL),
  CHECK ((state = 'paying') = (amount_cents IS NOT NULL AND currency IS NOT NULL)),
  CHECK (intent_id IS NULL OR state = 'paying')
);`,
  `CREATE INDEX IF NOT EXISTS idx_nearby_meetings_receiver ON nearby_meetings (receiver_customer_id, state);`,
  `CREATE INDEX IF NOT EXISTS idx_nearby_meetings_expiry ON nearby_meetings (expires_at);`,
  `CREATE TABLE IF NOT EXISTS splits (
    id TEXT PRIMARY KEY NOT NULL,
    host_customer_id TEXT NOT NULL,
    bill_json TEXT NOT NULL,
    beacon TEXT NOT NULL UNIQUE,
    invite_code TEXT NOT NULL UNIQUE,
    number INTEGER NOT NULL CHECK (number BETWEEN 100 AND 999),
    choices_json TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('gathering', 'requested', 'closed')),
    mode TEXT CHECK (mode IN ('items', 'equal')),
    picks_json TEXT NOT NULL DEFAULT '{}',
    table_ends_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    CHECK (state <> 'gathering' OR mode IS NULL),
    CHECK (state <> 'requested' OR mode IS NOT NULL)
  );`,
  `CREATE INDEX IF NOT EXISTS idx_splits_host ON splits (host_customer_id, created_at);`,
  `CREATE INDEX IF NOT EXISTS idx_splits_never_asked ON splits (created_at) WHERE mode IS NULL;`,
  `CREATE TABLE IF NOT EXISTS split_seats (
    id TEXT PRIMARY KEY NOT NULL,
    split_id TEXT NOT NULL,
    position INTEGER,
    phone TEXT NOT NULL,
    name TEXT NOT NULL,
    via TEXT NOT NULL CHECK (via IN ('host', 'nearby', 'link', 'contact')),
    state TEXT NOT NULL CHECK (state IN ('matching', 'seated', 'refused', 'left', 'removed')),
    share_cents INTEGER CHECK (share_cents >= 0),
    request_id TEXT UNIQUE,
    paid_in_cash INTEGER NOT NULL DEFAULT 0 CHECK (paid_in_cash IN (0, 1)),
    let_go_at INTEGER,
    told_at INTEGER,
    newcomer_id TEXT UNIQUE,
    joined_at INTEGER NOT NULL,
    UNIQUE (split_id, phone),
    UNIQUE (split_id, position),
    CHECK (state <> 'seated' OR position IS NOT NULL),
    CHECK (via <> 'host' OR state = 'seated'),
    CHECK (share_cents IS NULL OR state = 'seated'),
    CHECK (request_id IS NULL OR (via <> 'host' AND COALESCE(share_cents, 0) > 0)),
    CHECK (paid_in_cash = 0 OR request_id IS NOT NULL)
  );`,
  `CREATE INDEX IF NOT EXISTS idx_split_seats_phone ON split_seats (phone, state);`,
  `CREATE TABLE IF NOT EXISTS wallet_browser_sessions (
    message_hash TEXT PRIMARY KEY NOT NULL,
    customer_id TEXT NOT NULL,
    binding_hash TEXT NOT NULL,
    credential_hash TEXT UNIQUE NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('code', 'session', 'revoked')),
    expires_at INTEGER NOT NULL,
    ends_at INTEGER,
    idle_seconds INTEGER NOT NULL DEFAULT 0
  );`,
  `CREATE INDEX IF NOT EXISTS idx_wallet_browser_sessions_expires ON wallet_browser_sessions (expires_at);`,
  `CREATE TABLE IF NOT EXISTS wallet_approval_sessions (
    intent_id TEXT PRIMARY KEY,
    approval_id TEXT,
    workspace_id TEXT NOT NULL,
    customer_id TEXT NOT NULL,
    session_kind TEXT NOT NULL,
    token_hash TEXT NOT NULL,
    channel_thread_id TEXT,
    recipient_display_name TEXT NOT NULL,
    bank_display_name TEXT NOT NULL,
    destination_city TEXT NOT NULL,
    prepared_json TEXT NOT NULL,
    simulation_json TEXT NOT NULL,
    steps_json TEXT NOT NULL DEFAULT '[]',
    execution_result_json TEXT,
    locale TEXT,
    expires_at TEXT NOT NULL,
    consumed_at TEXT,
    created_at TEXT NOT NULL
  );`,
  `CREATE TABLE IF NOT EXISTS fx_conversions (
    conversion_id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    payload_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );`,
  `CREATE TABLE IF NOT EXISTS stellar_fee_payer_turns (
  account TEXT PRIMARY KEY NOT NULL,
  sequence INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);`,
  `CREATE TABLE IF NOT EXISTS test_money (
  customer_id TEXT PRIMARY KEY NOT NULL,
  asked_at INTEGER NOT NULL,
  tx_hash TEXT,
  sent_at INTEGER,
  arrived_at INTEGER,
  CHECK ((tx_hash IS NULL) = (sent_at IS NULL)),
  CHECK (arrived_at IS NULL OR tx_hash IS NOT NULL)
);`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_customer_wallets_whatsapp_user ON customer_wallets (whatsapp_user_id) WHERE whatsapp_user_id IS NOT NULL;`,
  `CREATE INDEX IF NOT EXISTS idx_customer_wallets_ws ON customer_wallets (workspace_id);`,
  `CREATE INDEX IF NOT EXISTS idx_customer_wallets_stellar ON customer_wallets (stellar_address);`,
  `CREATE INDEX IF NOT EXISTS idx_wallet_approval_sessions_customer ON wallet_approval_sessions (customer_id, created_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_wallet_approval_sessions_approval ON wallet_approval_sessions (approval_id);`,
  `CREATE INDEX IF NOT EXISTS idx_fx_conversions_updated ON fx_conversions (updated_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_fx_sourceTxHash ON fx_conversions (lower(json_extract(payload_json, '$.sourceTxHash')));`,
  `CREATE INDEX IF NOT EXISTS idx_fx_sourceBurnTxHash ON fx_conversions (lower(json_extract(payload_json, '$.sourceBurnTxHash')));`,
  `CREATE INDEX IF NOT EXISTS idx_fx_destinationMintTxHash ON fx_conversions (lower(json_extract(payload_json, '$.destinationMintTxHash')));`,
  `CREATE INDEX IF NOT EXISTS idx_fx_fxTxHash ON fx_conversions (lower(json_extract(payload_json, '$.fxTxHash')));`,
  `CREATE INDEX IF NOT EXISTS idx_fx_submitting_wallet ON fx_conversions (lower(json_extract(payload_json, '$.arcWalletAddress')), updated_at)
    WHERE coalesce(json_extract(payload_json, '$.reorg.resume'), json_extract(payload_json, '$.status')) IN ('mint_submitting', 'fx_submitting');`,
  `CREATE TABLE IF NOT EXISTS customer_compliance (
    customer_id TEXT PRIMARY KEY,
    didit_session_id TEXT,
    kyc_status TEXT NOT NULL DEFAULT 'not_started',
    full_name TEXT,
    document_number TEXT,
    country_code TEXT,
    last_transaction_id TEXT,
    last_transaction_status TEXT,
    last_transaction_score INTEGER,
    last_transaction_rules_json TEXT NOT NULL DEFAULT '[]',
    wallet_alerts_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,
  `CREATE INDEX IF NOT EXISTS idx_customer_compliance_didit_session ON customer_compliance (didit_session_id);`,
  `CREATE INDEX IF NOT EXISTS idx_customer_compliance_kyc_status ON customer_compliance (kyc_status);`,
  `CREATE TABLE IF NOT EXISTS wallet_verification_links (
  customer_id TEXT PRIMARY KEY REFERENCES customer_compliance(customer_id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  wrapped_url TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);`,
  `CREATE TABLE IF NOT EXISTS inbound_deposits (
    id TEXT PRIMARY KEY,
    customer_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    network TEXT NOT NULL,
    asset TEXT NOT NULL,
    amount_minor TEXT NOT NULL,
    amount_display_cents INTEGER NOT NULL DEFAULT 0,
    currency TEXT NOT NULL DEFAULT 'USD',
    tx_hash TEXT NOT NULL,
    log_index INTEGER NOT NULL DEFAULT 0,
    sender_address TEXT,
    source TEXT NOT NULL,
    notified_at TEXT,
    whatsapp_message_id TEXT,
    whatsapp_attempt TEXT,
    whatsapp_status TEXT,
    created_at TEXT NOT NULL
  );`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_inbound_deposits_unique_event ON inbound_deposits (network, tx_hash, log_index);`,
  `CREATE INDEX IF NOT EXISTS idx_inbound_deposits_customer_created ON inbound_deposits (customer_id, created_at DESC);`,
  `CREATE TABLE IF NOT EXISTS claimable_payment_links (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    sender_customer_id TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'claimable_link',
    claim_code_hash TEXT NOT NULL,
    recipient_hint TEXT,
    note TEXT,
    asset_code TEXT NOT NULL DEFAULT 'USDC',
    amount_cents INTEGER NOT NULL,
    currency TEXT NOT NULL DEFAULT 'USD',
    escrow_mode TEXT NOT NULL DEFAULT 'soroban_escrow',
    onchain_escrow_id TEXT,
    status TEXT NOT NULL DEFAULT 'staged',
    tx_hash TEXT,
    claim_tx_hash TEXT,
    claimed_by_customer_id TEXT,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_claimable_payment_links_code_hash ON claimable_payment_links (claim_code_hash);`,
  `CREATE INDEX IF NOT EXISTS idx_claimable_payment_links_sender_created ON claimable_payment_links (sender_customer_id, created_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_approval_spend ON wallet_approval_sessions (customer_id,consumed_at);`,
  `CREATE INDEX IF NOT EXISTS idx_approval_nonce ON wallet_approval_sessions (customer_id,json_extract(prepared_json,'$.intent.nonce')) WHERE consumed_at IS NOT NULL;`,
  `CREATE INDEX IF NOT EXISTS idx_approval_transaction ON wallet_approval_sessions (json_extract(execution_result_json, '$.network'), lower(json_extract(execution_result_json, '$.txHash')));`,
  `CREATE INDEX IF NOT EXISTS idx_approval_open ON wallet_approval_sessions (consumed_at) WHERE ${OPEN_APPROVAL_SQL};`,
  `CREATE INDEX IF NOT EXISTS idx_claim_open ON claimable_payment_links (updated_at) WHERE ${OPEN_CLAIM_SQL};`,
  `CREATE INDEX IF NOT EXISTS idx_claim_due ON claimable_payment_links (expires_at) WHERE ${FUNDED_CLAIM_SQL};`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_claim_funding ON claimable_payment_links (lower(tx_hash));`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_claim_payout ON claimable_payment_links (lower(claim_tx_hash));`,
  `CREATE INDEX IF NOT EXISTS idx_link_addressed ON claimable_payment_links (recipient_hint) WHERE recipient_hint IS NOT NULL;`,
  `CREATE INDEX IF NOT EXISTS idx_link_claimed ON claimable_payment_links (claimed_by_customer_id) WHERE claimed_by_customer_id IS NOT NULL;`,
  `CREATE INDEX IF NOT EXISTS idx_approval_history ON wallet_approval_sessions (customer_id, coalesce(consumed_at, created_at), intent_id);`,
  `CREATE TABLE IF NOT EXISTS wallet_guardians (
    id TEXT PRIMARY KEY,
    customer_id TEXT NOT NULL,
    guardian_label TEXT NOT NULL,
    guardian_wa_id TEXT,
    signer_key TEXT NOT NULL,
    policy_type TEXT NOT NULL DEFAULT 'threshold',
    context_rule_id INTEGER,
    weight INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'pending',
    recovery_status TEXT,
    recovery_unlock_at TEXT,
    recovery_new_passkey_spki TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,
  `CREATE INDEX IF NOT EXISTS idx_wallet_guardians_customer_status ON wallet_guardians (customer_id, status);`,
  `CREATE TABLE IF NOT EXISTS anchor_sessions (
    id TEXT PRIMARY KEY,
    customer_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    network TEXT,
    wallet_address TEXT,
    revision INTEGER NOT NULL DEFAULT 0,
    settlement_json TEXT NOT NULL DEFAULT '{}',
    anchor_domain TEXT NOT NULL,
    kind TEXT NOT NULL,
    external_tx_id TEXT,
    interactive_url TEXT,
    asset_code TEXT NOT NULL DEFAULT 'USD',
    amount_cents INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'initiated',
    memo TEXT,
    stellar_tx_hash TEXT,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,
  `CREATE INDEX IF NOT EXISTS idx_anchor_sessions_customer_created ON anchor_sessions (customer_id, created_at DESC);`,
  `CREATE TABLE IF NOT EXISTS yield_positions (
    id TEXT PRIMARY KEY,
    customer_id TEXT NOT NULL,
    protocol TEXT NOT NULL,
    vault_address TEXT NOT NULL,
    asset_code TEXT NOT NULL DEFAULT 'USDC',
    principal_units TEXT NOT NULL DEFAULT '0',
    shares_units TEXT NOT NULL DEFAULT '0',
    usd_equivalent_cents INTEGER NOT NULL DEFAULT 0,
    apy_bps INTEGER NOT NULL DEFAULT 0,
    last_tx_hash TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_yield_positions_customer_vault ON yield_positions (customer_id, vault_address);`,
  `CREATE TABLE IF NOT EXISTS fx_rate_alerts (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    customer_id TEXT NOT NULL,
    whatsapp_user_id TEXT,
    base_currency TEXT NOT NULL,
    quote_currency TEXT NOT NULL,
    direction TEXT NOT NULL,
    target_rate_micros INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    cooldown_until TEXT,
    last_triggered_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,
  `CREATE INDEX IF NOT EXISTS idx_fx_rate_alerts_status_pair ON fx_rate_alerts (status, base_currency, quote_currency);`,
  `CREATE TABLE IF NOT EXISTS beneficiaries (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    customer_id TEXT NOT NULL,
    full_name TEXT NOT NULL,
    country_code TEXT NOT NULL,
    city TEXT,
    delivery_rail TEXT NOT NULL DEFAULT 'bank_deposit',
    bank_code TEXT,
    bank_name TEXT,
    account_type TEXT,
    account_number TEXT,
    document_id TEXT,
    wallet_provider TEXT,
    phone_number TEXT,
    pickup_partner TEXT,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    last_used_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,
  `CREATE INDEX IF NOT EXISTS idx_beneficiaries_customer_last_used ON beneficiaries (customer_id, last_used_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_beneficiaries_workspace_customer ON beneficiaries (workspace_id, customer_id);`,
  `CREATE TABLE IF NOT EXISTS remittance_settlements (
    settlement_id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    customer_id TEXT NOT NULL,
    quote_id TEXT NOT NULL,
    beneficiary_id TEXT,
    corridor TEXT NOT NULL,
    delivery_rail TEXT NOT NULL DEFAULT 'bank_deposit',
    send_currency TEXT NOT NULL,
    receive_currency TEXT NOT NULL,
    send_amount_cents INTEGER NOT NULL,
    fee_cents INTEGER NOT NULL,
    receive_amount_cents INTEGER NOT NULL,
    fx_rate TEXT NOT NULL DEFAULT '1.000000',
    source_chain TEXT NOT NULL DEFAULT 'XLM',
    wallet_tx_hash TEXT,
    idempotency_key TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'quoted',
    reference_code TEXT NOT NULL UNIQUE,
    provider_name TEXT,
    provider_reference TEXT,
    receipt_url TEXT,
    error_code TEXT,
    error_message TEXT,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,
  `CREATE INDEX IF NOT EXISTS idx_remittance_settlements_customer_created ON remittance_settlements (customer_id, created_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_remittance_settlements_status ON remittance_settlements (status);`,
  `CREATE INDEX IF NOT EXISTS idx_settlement_tx ON remittance_settlements (lower(wallet_tx_hash));`,
  `CREATE TABLE IF NOT EXISTS referrals (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    referrer_customer_id TEXT NOT NULL,
    referral_code TEXT NOT NULL UNIQUE,
    referred_customer_id TEXT,
    status TEXT NOT NULL DEFAULT 'issued',
    reward_cents INTEGER NOT NULL DEFAULT 0,
    currency TEXT NOT NULL DEFAULT 'USD',
    qualifying_settlement_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,
  `CREATE INDEX IF NOT EXISTS idx_referrals_referrer ON referrals (referrer_customer_id);`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_referrals_referred_unique ON referrals (referred_customer_id) WHERE referred_customer_id IS NOT NULL;`,
  `CREATE TABLE IF NOT EXISTS mcp_tokens (
    id TEXT PRIMARY KEY NOT NULL,
    workspace_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    token_hash TEXT NOT NULL,
    binding_hash TEXT NOT NULL,
    scope TEXT NOT NULL CHECK (scope IN ('personal', 'workspace')),
    read_only INTEGER NOT NULL CHECK (read_only IN (0, 1)),
    toolsets_json TEXT NOT NULL,
    issued_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    revoked_at INTEGER
  );`,
  `CREATE INDEX IF NOT EXISTS idx_mcp_tokens_actor ON mcp_tokens (workspace_id, actor_id, expires_at);`,
  `CREATE INDEX IF NOT EXISTS idx_mcp_tokens_expiry ON mcp_tokens (expires_at);`,
  `CREATE TABLE IF NOT EXISTS mcp_stashes (
    stash_id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    session_id TEXT,
    tool_name TEXT NOT NULL,
    content_type TEXT NOT NULL DEFAULT 'application/json',
    total_bytes INTEGER NOT NULL,
    payload_text TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );`,
  `CREATE INDEX IF NOT EXISTS idx_mcp_stashes_workspace_created ON mcp_stashes (workspace_id, created_at DESC);`,
  `CREATE TABLE IF NOT EXISTS mcp_loop_state (
    session_key TEXT PRIMARY KEY,
    last_fingerprint TEXT NOT NULL,
    consecutive_count INTEGER NOT NULL DEFAULT 0,
    last_ok INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL
  );`,
  `CREATE TABLE IF NOT EXISTS session_delegations (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    customer_id TEXT NOT NULL,
    delegate_label TEXT NOT NULL,
    delegate_public_key TEXT NOT NULL,
    scope_kind TEXT NOT NULL,
    recurrence TEXT NOT NULL DEFAULT 'one_time',
    terms_hash TEXT,
    max_per_tx_cents INTEGER NOT NULL,
    max_daily_cents INTEGER NOT NULL,
    spent_today_cents INTEGER NOT NULL DEFAULT 0,
    spent_day_iso TEXT,
    allowed_corridors_json TEXT NOT NULL DEFAULT '[]',
    context_rule_id INTEGER,
    status TEXT NOT NULL DEFAULT 'staged',
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,
  `CREATE INDEX IF NOT EXISTS idx_session_delegations_customer_status ON session_delegations (customer_id, status);`,
  `CREATE TABLE IF NOT EXISTS whatsapp_turn_history (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    channel_thread_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );`,
  `CREATE INDEX IF NOT EXISTS idx_whatsapp_turn_history_ws_thread_created ON whatsapp_turn_history (workspace_id, channel_thread_id, created_at);`,
  `CREATE TABLE IF NOT EXISTS merchant_charges (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    merchant_customer_id TEXT NOT NULL,
    mode TEXT NOT NULL,
    branch_id TEXT,
    register_id TEXT,
    concept TEXT NOT NULL,
    detail TEXT,
    currency TEXT NOT NULL DEFAULT 'USD',
    amount_cents INTEGER,
    fixed_amount INTEGER NOT NULL,
    payment_code TEXT,
    payment_code_expires_at TEXT,
    stellar_uri TEXT NOT NULL,
    pay_url TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    paid_amount_cents INTEGER,
    payer_customer_id TEXT,
    payer_address TEXT,
    tx_hash TEXT,
    settlement_day_iso TEXT,
    parent_static_charge_id TEXT,
    refund_approval_id TEXT,
    refund_tx_hash TEXT,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    paid_at TEXT,
    cancelled_at TEXT,
    refunded_at TEXT
  );`,
  `CREATE INDEX IF NOT EXISTS idx_merchant_charges_ws_created ON merchant_charges (workspace_id, created_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_merchant_charges_ws_branch_settlement ON merchant_charges (workspace_id, branch_id, settlement_day_iso);`,
  `CREATE INDEX IF NOT EXISTS idx_merchant_charges_code_status ON merchant_charges (payment_code, status);`,
  `CREATE INDEX IF NOT EXISTS idx_merchant_customer_created ON merchant_charges(workspace_id, merchant_customer_id, created_at);`,
  `CREATE INDEX IF NOT EXISTS idx_charge_history ON merchant_charges (merchant_customer_id, coalesce(paid_at, created_at), id);`,
  `CREATE INDEX IF NOT EXISTS idx_merchant_customer_paid ON merchant_charges(workspace_id, merchant_customer_id, paid_at) WHERE paid_at IS NOT NULL;`,
  `CREATE INDEX IF NOT EXISTS idx_merchant_customer_refunded ON merchant_charges(workspace_id, merchant_customer_id, refunded_at) WHERE refunded_at IS NOT NULL;`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_merchant_static_intent ON merchant_charges(parent_static_charge_id, json_extract(metadata_json, '$.paymentReceipt.intentId'));`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_merchant_payment_tx ON merchant_charges(lower(tx_hash));`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_merchant_refund_tx ON merchant_charges(lower(refund_tx_hash));`,
  `CREATE INDEX IF NOT EXISTS idx_merchant_open_destination ON merchant_charges(json_extract(metadata_json, '$.network'), json_extract(metadata_json, '$.destination'), status);`,
  `CREATE TABLE IF NOT EXISTS merchant_webhooks (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    url TEXT NOT NULL,
    signing_secret TEXT NOT NULL,
    merchant_customer_id TEXT,
    revision INTEGER NOT NULL DEFAULT 1,
    revoked_at TEXT,
    last_change_id TEXT,
    last_delivery_json TEXT,
    events_json TEXT NOT NULL DEFAULT '[]',
    notify_whatsapp_phone TEXT,
    notify_email TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,
  `CREATE INDEX IF NOT EXISTS idx_merchant_webhooks_ws_active ON merchant_webhooks (workspace_id, active);`,
  `CREATE TABLE IF NOT EXISTS merchant_report_schedules (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    branch_id TEXT,
    cadence TEXT NOT NULL,
    delivery_channel TEXT NOT NULL,
    destination TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    last_sent_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,
  `CREATE INDEX IF NOT EXISTS idx_merchant_report_schedules_ws_active ON merchant_report_schedules (workspace_id, active);`,
  `CREATE TABLE IF NOT EXISTS wallet_cashflow_events (
    id TEXT PRIMARY KEY NOT NULL,
    customer_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    network TEXT NOT NULL,
    tx_hash TEXT NOT NULL,
    log_index INTEGER NOT NULL DEFAULT -1,
    block_or_ledger INTEGER,
    block_hash TEXT,
    direction TEXT NOT NULL CHECK (direction IN ('inflow', 'outflow', 'self')),
    kind TEXT NOT NULL CHECK (kind IN ('spending_outflow', 'refund_inflow', 'income_inflow', 'savings_deposit', 'savings_withdraw', 'swap_neutral')),
    category TEXT NOT NULL DEFAULT 'other' CHECK (category IN ('remittance', 'merchant_pos', 'peer_transfer', 'cash_out', 'cash_in', 'savings', 'fx_swap', 'other')),
    provenance TEXT NOT NULL,
    asset TEXT NOT NULL,
    currency TEXT NOT NULL DEFAULT 'USD',
    amount_minor TEXT NOT NULL,
    amount_display_cents INTEGER NOT NULL CHECK (amount_display_cents >= 0),
    amount_usd_cents INTEGER CHECK (amount_usd_cents IS NULL OR amount_usd_cents >= 0),
    fx_rate_micros INTEGER CHECK (fx_rate_micros IS NULL OR fx_rate_micros > 0),
    fx_source TEXT NOT NULL DEFAULT 'unquoted' CHECK (fx_source IN ('identity_usd', 'settlement_quote', 'stellar_dex_live', 'stablefx_live', 'unquoted')),
    counterparty_address TEXT,
    counterparty_label TEXT,
    reference_id TEXT,
    occurred_at_ms INTEGER NOT NULL,
    reorged_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_wallet_cashflow_unique_event ON wallet_cashflow_events (customer_id, network, tx_hash, log_index, direction);`,
  `CREATE INDEX IF NOT EXISTS idx_wallet_cashflow_active_window ON wallet_cashflow_events (customer_id, occurred_at_ms DESC) WHERE reorged_at IS NULL;`,
  `CREATE INDEX IF NOT EXISTS idx_wallet_cashflow_chain_tx ON wallet_cashflow_events (network, tx_hash, log_index);`,
  `CREATE INDEX IF NOT EXISTS idx_cashflow_history ON wallet_cashflow_events (customer_id, occurred_at_ms, id);`,
  `CREATE TABLE IF NOT EXISTS whatsapp_replay (
  event_hash TEXT PRIMARY KEY NOT NULL,
  event_kind TEXT NOT NULL CHECK(event_kind IN ('message','sent','delivered','read','failed','deleted')),
  state TEXT NOT NULL CHECK(state IN ('processing','retry','done','terminal')),
  lease_id TEXT,
  lease_until_ms INTEGER NOT NULL,
  expires_at_ms INTEGER NOT NULL,
  sealed_reply TEXT,
  updated_at_ms INTEGER NOT NULL
);`,
  `CREATE INDEX IF NOT EXISTS idx_whatsapp_replay_expiry ON whatsapp_replay(expires_at_ms);`,
  `CREATE TABLE IF NOT EXISTS whatsapp_usage (
  usage_hash TEXT PRIMARY KEY NOT NULL,
  used INTEGER NOT NULL,
  resets_at_ms INTEGER NOT NULL
);`,
  `CREATE INDEX IF NOT EXISTS idx_whatsapp_usage_reset ON whatsapp_usage(resets_at_ms);`,
  `CREATE TABLE IF NOT EXISTS stellar_receipt_bindings (
  network TEXT NOT NULL,
  tx_hash TEXT NOT NULL,
  inner_hash TEXT NOT NULL,
  invocation_hash TEXT,
  relay_transaction_id TEXT NOT NULL,
  block_or_ledger INTEGER NOT NULL CHECK(block_or_ledger > 0),
  block_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('confirmed','failed'))
);`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_stellar_receipt_binding ON stellar_receipt_bindings(network,tx_hash,relay_transaction_id,block_or_ledger,block_hash,status);`,
  `CREATE INDEX IF NOT EXISTS idx_stellar_receipt_inner ON stellar_receipt_bindings(network,inner_hash,tx_hash);`,
  `CREATE INDEX IF NOT EXISTS idx_stellar_receipt_job ON stellar_receipt_bindings(network,relay_transaction_id,invocation_hash) WHERE relay_transaction_id <> '';`,
  `CREATE TABLE IF NOT EXISTS chain_receipts (
    network TEXT NOT NULL,
    tx_hash TEXT NOT NULL,
    block_or_ledger INTEGER NOT NULL CHECK(block_or_ledger > 0),
    block_hash TEXT,
    status TEXT NOT NULL CHECK(status IN ('confirmed','failed'))
  );`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_chain_receipt ON chain_receipts(network,tx_hash);`,
  `CREATE TABLE IF NOT EXISTS wallet_cashflow_inclusions (
  position INTEGER PRIMARY KEY AUTOINCREMENT,
  network TEXT NOT NULL,
  tx_hash TEXT NOT NULL,
  log_index INTEGER NOT NULL,
  block_hash TEXT NOT NULL,
  block_or_ledger INTEGER,
  pending_json TEXT
);`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_wallet_cashflow_inclusion
  ON wallet_cashflow_inclusions (network, tx_hash, log_index, block_hash);`,
  `CREATE TABLE IF NOT EXISTS wallet_cashflow_removals (
    network TEXT NOT NULL,
    tx_hash TEXT NOT NULL,
    log_index INTEGER NOT NULL,
    block_hash TEXT NOT NULL DEFAULT '',
    block_or_ledger INTEGER,
    reorged_at TEXT NOT NULL
  );`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_wallet_cashflow_removal ON wallet_cashflow_removals (network, tx_hash, log_index, block_hash);`,
  `CREATE TABLE IF NOT EXISTS treasury_policies (
    workspace_id TEXT PRIMARY KEY NOT NULL,
    customer_id TEXT NOT NULL,
    policy_version INTEGER NOT NULL DEFAULT 1 CHECK (policy_version >= 1),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    kill_switch_engaged INTEGER NOT NULL DEFAULT 0 CHECK (kill_switch_engaged IN (0, 1)),
    environment TEXT NOT NULL DEFAULT 'testnet' CHECK (environment IN ('testnet', 'mainnet')),
    allowed_rails_json TEXT NOT NULL DEFAULT '["cctp"]',
    allowed_chains_json TEXT NOT NULL DEFAULT '[]',
    allowed_assets_json TEXT NOT NULL DEFAULT '["USDC"]',
    allowed_destinations_json TEXT NOT NULL DEFAULT '[]',
    require_own_treasury_destination INTEGER NOT NULL DEFAULT 1 CHECK (require_own_treasury_destination IN (0, 1)),
    max_single_transfer_usd_cents INTEGER NOT NULL CHECK (max_single_transfer_usd_cents >= 0),
    max_daily_volume_usd_cents INTEGER NOT NULL CHECK (max_daily_volume_usd_cents >= 0),
    daily_spent_usd_cents INTEGER NOT NULL DEFAULT 0 CHECK (daily_spent_usd_cents >= 0),
    spent_day_utc_iso TEXT,
    max_weekly_volume_usd_cents INTEGER NOT NULL CHECK (max_weekly_volume_usd_cents >= 0),
    weekly_spent_usd_cents INTEGER NOT NULL DEFAULT 0 CHECK (weekly_spent_usd_cents >= 0),
    spent_week_utc_iso TEXT,
    require_passkey_above_usd_cents INTEGER NOT NULL DEFAULT 0 CHECK (require_passkey_above_usd_cents >= 0),
    max_slippage_bps INTEGER NOT NULL DEFAULT 50 CHECK (max_slippage_bps >= 0 AND max_slippage_bps <= 1000),
    max_bridge_fee_usd_cents INTEGER NOT NULL DEFAULT 500 CHECK (max_bridge_fee_usd_cents >= 0),
    max_native_gas_stroops TEXT NOT NULL DEFAULT '50000000',
    min_layerzero_dvn_count INTEGER NOT NULL DEFAULT 2 CHECK (min_layerzero_dvn_count >= 1 AND min_layerzero_dvn_count <= 10),
    required_layerzero_dvns_json TEXT NOT NULL DEFAULT '[]',
    allowed_axelar_its_token_ids_json TEXT NOT NULL DEFAULT '[]',
    cooldown_seconds INTEGER NOT NULL DEFAULT 0 CHECK (cooldown_seconds >= 0),
    last_executed_at TEXT,
    updated_by_user_id TEXT NOT NULL,
    updated_by_approval_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,
  `CREATE INDEX IF NOT EXISTS idx_treasury_policies_customer ON treasury_policies (customer_id);`,
  `CREATE TABLE IF NOT EXISTS treasury_transfers (
    transfer_id TEXT PRIMARY KEY NOT NULL,
    workspace_id TEXT NOT NULL,
    customer_id TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    rail TEXT NOT NULL CHECK (rail IN ('cctp', 'layerzero', 'axelar')),
    status TEXT NOT NULL CHECK (status IN ('quoted', 'staged_approval', 'approved', 'source_submitted', 'awaiting_l1_finality', 'attesting_or_verifying', 'destination_pending_relay', 'completed', 'failed', 'failed_stranded', 'cancelled', 'expired')),
    source_chain TEXT NOT NULL,
    destination_chain TEXT NOT NULL,
    asset TEXT NOT NULL,
    source_address TEXT NOT NULL,
    destination_address TEXT NOT NULL,
    is_own_treasury_rebalance INTEGER NOT NULL DEFAULT 1 CHECK (is_own_treasury_rebalance IN (0, 1)),
    amount_source_minor TEXT NOT NULL,
    expected_destination_minor TEXT NOT NULL,
    actual_destination_minor TEXT,
    amount_usd_cents INTEGER NOT NULL CHECK (amount_usd_cents > 0),
    bridge_fee_usd_cents INTEGER NOT NULL DEFAULT 0 CHECK (bridge_fee_usd_cents >= 0),
    native_gas_fee_minor TEXT NOT NULL DEFAULT '0',
    approval_id TEXT,
    approval_intent_id TEXT,
    budget_consumed INTEGER NOT NULL DEFAULT 0 CHECK (budget_consumed IN (0, 1)),
    budget_day_utc_iso TEXT,
    budget_week_utc_iso TEXT,
    source_tx_hash TEXT,
    external_message_id TEXT,
    destination_tx_hash TEXT,
    quote_json TEXT NOT NULL,
    prepared_payload_json TEXT NOT NULL,
    tracking_json TEXT,
    history_json TEXT NOT NULL DEFAULT '[]',
    error_code TEXT,
    error_message TEXT,
    quote_expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT
  );`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_treasury_transfers_ws_idempotency ON treasury_transfers (workspace_id, idempotency_key);`,
  `CREATE INDEX IF NOT EXISTS idx_treasury_transfers_ws_created ON treasury_transfers (workspace_id, created_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_treasury_transfers_approval ON treasury_transfers (approval_id) WHERE approval_id IS NOT NULL;`,
  `CREATE INDEX IF NOT EXISTS idx_treasury_transfers_status_updated ON treasury_transfers (status, updated_at DESC);`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_treasury_source_tx ON treasury_transfers(source_chain, source_tx_hash) WHERE source_tx_hash IS NOT NULL;`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_treasury_destination_tx ON treasury_transfers(destination_chain, destination_tx_hash) WHERE destination_tx_hash IS NOT NULL;`,
];

export const SCHEMA_MIGRATION_ALTER_STATEMENTS: readonly string[] = [
  'ALTER TABLE merchant_webhooks ADD COLUMN merchant_customer_id TEXT;',
  'ALTER TABLE merchant_webhooks ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;',
  'ALTER TABLE merchant_webhooks ADD COLUMN revoked_at TEXT;',
  'ALTER TABLE merchant_webhooks ADD COLUMN last_change_id TEXT;',
  'ALTER TABLE merchant_webhooks ADD COLUMN last_delivery_json TEXT;',
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_merchant_hook_destination ON merchant_webhooks(workspace_id, merchant_customer_id, url) WHERE merchant_customer_id IS NOT NULL AND revoked_at IS NULL;',
  'ALTER TABLE channel_identities ADD COLUMN receipt_opt_in INTEGER NOT NULL DEFAULT 0;',
  'ALTER TABLE channel_identities ADD COLUMN receipt_choice_at TEXT;',
  'ALTER TABLE channel_identities ADD COLUMN receipt_choice_source TEXT;',
  'ALTER TABLE channel_identities ADD COLUMN last_inbound_at TEXT;',
  'ALTER TABLE inbound_deposits ADD COLUMN whatsapp_attempt TEXT;',
  'ALTER TABLE inbound_deposits ADD COLUMN whatsapp_status TEXT;',
  `ALTER TABLE fx_rate_alerts ADD COLUMN consent_binding TEXT;`,
  `ALTER TABLE fx_rate_alerts ADD COLUMN observed_rate_micros INTEGER;`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_fx_alert_active_consent ON fx_rate_alerts (consent_binding) WHERE status = 'active';`,
  `CREATE INDEX IF NOT EXISTS idx_fx_alert_customer ON fx_rate_alerts (customer_id, created_at, id);`,
  `ALTER TABLE session_delegations ADD COLUMN recurrence TEXT NOT NULL DEFAULT 'one_time';`,
  `ALTER TABLE session_delegations ADD COLUMN terms_hash TEXT;`,
  `ALTER TABLE anchor_sessions ADD COLUMN network TEXT;`,
  `ALTER TABLE anchor_sessions ADD COLUMN wallet_address TEXT;`,
  `ALTER TABLE anchor_sessions ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;`,
  `ALTER TABLE anchor_sessions ADD COLUMN settlement_json TEXT NOT NULL DEFAULT '{}';`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_anchor_external ON anchor_sessions (network, anchor_domain, external_tx_id);`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_anchor_transaction ON anchor_sessions (network, stellar_tx_hash, wallet_address, kind);`,
  `ALTER TABLE wallet_cashflow_events ADD COLUMN block_hash TEXT;`,
  `ALTER TABLE customer_wallets ADD COLUMN locale TEXT;`,
  `ALTER TABLE customer_wallets ADD COLUMN onchain_policy_json TEXT NOT NULL DEFAULT '{}';`,
  `ALTER TABLE wallet_approval_sessions ADD COLUMN locale TEXT;`,
  `ALTER TABLE wallet_browser_sessions ADD COLUMN ends_at INTEGER;`,
  `ALTER TABLE wallet_browser_sessions ADD COLUMN idle_seconds INTEGER NOT NULL DEFAULT 0;`,
  `ALTER TABLE nearby_meetings ADD COLUMN let_go_at INTEGER;`,
  `ALTER TABLE claimable_payment_links ADD COLUMN note TEXT;`,
];
