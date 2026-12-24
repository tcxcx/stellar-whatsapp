import { integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

export type WorkspaceRole = 'owner' | 'admin' | 'member' | 'viewer';
export type ChannelKind = 'whatsapp';
export type OpsItemStatus = 'draft' | 'open' | 'approved' | 'executed' | 'rejected';
export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired' | 'cancelled';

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
];
