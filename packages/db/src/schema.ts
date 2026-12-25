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
  | 'topup'
  | 'bill_pay'
  | 'session_delegation'
  | 'payment_request';
export type BeneficiaryDeliveryRail = 'bank_deposit' | 'mobile_wallet' | 'cash_pickup';
export type ServiceOrderKind = 'topup' | 'bill_pay';
export type ReferralStatus = 'issued' | 'claimed' | 'qualified' | 'rewarded';
export type SessionDelegationScopeKind = 'topup' | 'remittance' | 'fx_convert' | 'all_bounded';
export type SessionDelegationStatus = 'staged' | 'active' | 'revoked' | 'expired';
export type WhatsAppTurnRole = 'user' | 'assistant';
export type FxRateAlertStatus = 'active' | 'triggered' | 'paused' | 'cancelled';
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
  sourceChannel: text('source_channel').notNull().default('web'),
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

export const anchorSessions = sqliteTable(
  'anchor_sessions',
  {
    id: text('id').primaryKey(),
    customerId: text('customer_id').notNull(),
    workspaceId: text('workspace_id').notNull(),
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
  (table) => [index('idx_anchor_sessions_customer_created').on(table.customerId, table.createdAt)]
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
    status: text('status').$type<FxRateAlertStatus>().notNull().default('active'),
    cooldownUntil: text('cooldown_until'),
    lastTriggeredAt: text('last_triggered_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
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

export const serviceOrders = sqliteTable(
  'service_orders',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    customerId: text('customer_id').notNull(),
    kind: text('kind').$type<ServiceOrderKind>().notNull(),
    countryCode: text('country_code').notNull(),
    providerName: text('provider_name').notNull(),
    operatorOrBillerId: text('operator_or_biller_id').notNull(),
    operatorOrBillerName: text('operator_or_biller_name').notNull(),
    targetReference: text('target_reference').notNull(),
    amountCents: integer('amount_cents').notNull(),
    currency: text('currency').notNull().default('USD'),
    feeCents: integer('fee_cents').notNull().default(0),
    idempotencyKey: text('idempotency_key').notNull(),
    approvalId: text('approval_id'),
    walletTxHash: text('wallet_tx_hash'),
    externalOrderId: text('external_order_id'),
    status: text('status').notNull().default('staged'),
    receiptCode: text('receipt_code').notNull(),
    metadataJson: text('metadata_json').notNull().default('{}'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('idx_service_orders_idempotency_key').on(table.idempotencyKey),
    uniqueIndex('idx_service_orders_receipt_code').on(table.receiptCode),
    index('idx_service_orders_customer_kind_created').on(
      table.customerId,
      table.kind,
      table.createdAt
    ),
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
    index('idx_referrals_referred').on(table.referredCustomerId),
  ]
);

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
    source_channel TEXT NOT NULL DEFAULT 'web',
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
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_customer_wallets_whatsapp_user ON customer_wallets (whatsapp_user_id) WHERE whatsapp_user_id IS NOT NULL;`,
  `CREATE INDEX IF NOT EXISTS idx_customer_wallets_ws ON customer_wallets (workspace_id);`,
  `CREATE INDEX IF NOT EXISTS idx_wallet_approval_sessions_customer ON wallet_approval_sessions (customer_id, created_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_wallet_approval_sessions_approval ON wallet_approval_sessions (approval_id);`,
  `CREATE INDEX IF NOT EXISTS idx_fx_conversions_updated ON fx_conversions (updated_at DESC);`,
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
  `CREATE TABLE IF NOT EXISTS service_orders (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    customer_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    country_code TEXT NOT NULL,
    provider_name TEXT NOT NULL,
    operator_or_biller_id TEXT NOT NULL,
    operator_or_biller_name TEXT NOT NULL,
    target_reference TEXT NOT NULL,
    amount_cents INTEGER NOT NULL,
    currency TEXT NOT NULL DEFAULT 'USD',
    fee_cents INTEGER NOT NULL DEFAULT 0,
    idempotency_key TEXT NOT NULL UNIQUE,
    approval_id TEXT,
    wallet_tx_hash TEXT,
    external_order_id TEXT,
    status TEXT NOT NULL DEFAULT 'staged',
    receipt_code TEXT NOT NULL UNIQUE,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,
  `CREATE INDEX IF NOT EXISTS idx_service_orders_customer_kind_created ON service_orders (customer_id, kind, created_at DESC);`,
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
  `CREATE INDEX IF NOT EXISTS idx_referrals_referred ON referrals (referred_customer_id);`,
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
];

export const SCHEMA_MIGRATION_ALTER_STATEMENTS: readonly string[] = [
  `ALTER TABLE customer_wallets ADD COLUMN locale TEXT;`,
  `ALTER TABLE customer_wallets ADD COLUMN onchain_policy_json TEXT NOT NULL DEFAULT '{}';`,
  `ALTER TABLE wallet_approval_sessions ADD COLUMN locale TEXT;`,
];
