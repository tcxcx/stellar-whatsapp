#![forbid(unsafe_code)]

pub const SCHEMA_VERSION: u32 = 1;

pub const MODEL_NAMES: [&str; 11] = [
    "memories",
    "documents",
    "knowledge_sources",
    "ingestion_jobs",
    "entities",
    "relationships",
    "embeddings",
    "source_records",
    "source_withdrawals",
    "indexing_status",
    "credential_vault",
];

pub const SCHEMA_BRAIN_V1_SQL: &str = r#"
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS memories (
    id TEXT PRIMARY KEY NOT NULL,
    scope_key TEXT NOT NULL,
    visibility_tier TEXT NOT NULL DEFAULT 'standard' CHECK (visibility_tier IN ('standard', 'admin_private')),
    kind TEXT NOT NULL DEFAULT 'fact',
    content TEXT NOT NULL,
    normalized_hash TEXT NOT NULL,
    confidence REAL NOT NULL DEFAULT 0.8,
    base_salience REAL NOT NULL DEFAULT 0.8,
    salience REAL NOT NULL DEFAULT 0.8,
    recall_count INTEGER NOT NULL DEFAULT 0,
    is_owner_correction INTEGER NOT NULL DEFAULT 0,
    superseded_by TEXT,
    source_id TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    last_recalled_at INTEGER,
    pruned_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_memories_scope_active ON memories (scope_key, pruned_at, superseded_by);
CREATE INDEX IF NOT EXISTS idx_memories_source ON memories (scope_key, source_id);

CREATE TABLE IF NOT EXISTS documents (
    id TEXT PRIMARY KEY NOT NULL,
    scope_key TEXT NOT NULL,
    source_id TEXT NOT NULL,
    title TEXT NOT NULL,
    mime_type TEXT NOT NULL DEFAULT 'text/markdown',
    content_sha256 TEXT NOT NULL,
    chunk_count INTEGER NOT NULL DEFAULT 0,
    byte_size INTEGER NOT NULL DEFAULT 0,
    visibility_tier TEXT NOT NULL DEFAULT 'standard' CHECK (visibility_tier IN ('standard', 'admin_private')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    withdrawn_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_documents_scope_sha ON documents (scope_key, content_sha256);

CREATE TABLE IF NOT EXISTS knowledge_sources (
    id TEXT PRIMARY KEY NOT NULL,
    scope_key TEXT NOT NULL,
    family TEXT NOT NULL,
    external_ref TEXT NOT NULL,
    display_name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'withdrawn')),
    cursor TEXT,
    last_synced_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_knowledge_sources_scope_family ON knowledge_sources (scope_key, family);

CREATE TABLE IF NOT EXISTS ingestion_jobs (
    id TEXT PRIMARY KEY NOT NULL,
    scope_key TEXT NOT NULL,
    job_kind TEXT NOT NULL CHECK (job_kind IN ('memory_ingestion', 'kg_ingestion', 'provider_sync')),
    status TEXT NOT NULL CHECK (status IN ('pending', 'yield_next_step', 'rate_limited', 'retryable_error', 'completed', 'dead_letter')),
    checkpoint_json TEXT NOT NULL,
    attempt_count INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 5,
    next_retry_at INTEGER,
    last_error TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ingestion_jobs_scope_status ON ingestion_jobs (scope_key, status);

CREATE TABLE IF NOT EXISTS entities (
    id TEXT PRIMARY KEY NOT NULL,
    scope_key TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    canonical_name TEXT NOT NULL,
    aliases_json TEXT NOT NULL DEFAULT '[]',
    visibility_tier TEXT NOT NULL DEFAULT 'standard' CHECK (visibility_tier IN ('standard', 'admin_private')),
    source_id TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_entities_scope_name ON entities (scope_key, canonical_name);

CREATE TABLE IF NOT EXISTS relationships (
    id TEXT PRIMARY KEY NOT NULL,
    scope_key TEXT NOT NULL,
    from_entity_id TEXT NOT NULL,
    to_entity_id TEXT NOT NULL,
    relation_type TEXT NOT NULL,
    weight REAL NOT NULL DEFAULT 1.0,
    confidence REAL NOT NULL DEFAULT 1.0,
    visibility_tier TEXT NOT NULL DEFAULT 'standard' CHECK (visibility_tier IN ('standard', 'admin_private')),
    source_id TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (from_entity_id) REFERENCES entities(id) ON DELETE CASCADE,
    FOREIGN KEY (to_entity_id) REFERENCES entities(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_relationships_scope_from ON relationships (scope_key, from_entity_id);
CREATE INDEX IF NOT EXISTS idx_relationships_scope_source ON relationships (scope_key, source_id);

CREATE TABLE IF NOT EXISTS embeddings (
    id TEXT PRIMARY KEY NOT NULL,
    scope_key TEXT NOT NULL,
    owner_kind TEXT NOT NULL CHECK (owner_kind IN ('memory', 'document_chunk', 'source_record')),
    owner_id TEXT NOT NULL,
    model_id TEXT NOT NULL DEFAULT 'knowledge-768-v1',
    dims INTEGER NOT NULL DEFAULT 768,
    quantized_blob BLOB NOT NULL,
    scale_f32 REAL NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_embeddings_owner ON embeddings (scope_key, owner_kind, owner_id, model_id);

CREATE TABLE IF NOT EXISTS source_records (
    id TEXT PRIMARY KEY NOT NULL,
    scope_key TEXT NOT NULL,
    source_id TEXT NOT NULL,
    family TEXT NOT NULL,
    external_id TEXT NOT NULL,
    content_sha256 TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    visibility_tier TEXT NOT NULL DEFAULT 'standard' CHECK (visibility_tier IN ('standard', 'admin_private')),
    prompt_injection_risk TEXT NOT NULL DEFAULT 'none',
    ingested_at INTEGER NOT NULL,
    withdrawn_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_source_records_dedup ON source_records (scope_key, source_id, content_sha256);

CREATE TABLE IF NOT EXISTS source_withdrawals (
    id TEXT PRIMARY KEY NOT NULL,
    scope_key TEXT NOT NULL,
    source_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    withdrawn_by TEXT NOT NULL,
    cascaded_records INTEGER NOT NULL DEFAULT 0,
    cascaded_memories INTEGER NOT NULL DEFAULT 0,
    cascaded_edges INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_source_withdrawals_scope_source ON source_withdrawals (scope_key, source_id);

CREATE TRIGGER IF NOT EXISTS trg_source_withdrawals_no_update
BEFORE UPDATE ON source_withdrawals
BEGIN
    SELECT RAISE(ABORT, 'source_withdrawals is immutable');
END;

CREATE TRIGGER IF NOT EXISTS trg_source_withdrawals_no_delete
BEFORE DELETE ON source_withdrawals
BEGIN
    SELECT RAISE(ABORT, 'source_withdrawals is immutable');
END;

CREATE TABLE IF NOT EXISTS indexing_status (
    scope_key TEXT PRIMARY KEY NOT NULL,
    schema_version INTEGER NOT NULL DEFAULT 1,
    last_indexed_at INTEGER NOT NULL,
    pending_chunks INTEGER NOT NULL DEFAULT 0,
    indexed_documents INTEGER NOT NULL DEFAULT 0,
    indexed_memories INTEGER NOT NULL DEFAULT 0,
    graph_nodes INTEGER NOT NULL DEFAULT 0,
    graph_edges INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
    record_id UNINDEXED,
    scope_key UNINDEXED,
    title,
    content,
    tokenize = 'unicode61'
);

CREATE VIRTUAL TABLE IF NOT EXISTS documents_fts USING fts5(
    chunk_id UNINDEXED,
    document_id UNINDEXED,
    scope_key UNINDEXED,
    heading,
    content,
    tokenize = 'unicode61'
);
"#;

pub const SCHEMA_VAULT_V1_SQL: &str = r#"
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS credential_metadata (
    connection_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    label TEXT NOT NULL,
    scopes_json TEXT NOT NULL DEFAULT '[]',
    key_version INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revoked_at INTEGER,
    PRIMARY KEY (workspace_id, connection_id)
);

CREATE TABLE IF NOT EXISTS credential_secrets (
    connection_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    key_version INTEGER NOT NULL,
    nonce_b64 TEXT NOT NULL,
    ciphertext_b64 TEXT NOT NULL,
    aad TEXT NOT NULL,
    sealed_at INTEGER NOT NULL,
    PRIMARY KEY (workspace_id, connection_id),
    FOREIGN KEY (workspace_id, connection_id)
        REFERENCES credential_metadata(workspace_id, connection_id)
        ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS credential_audit_log (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id TEXT NOT NULL UNIQUE,
    workspace_id TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    action TEXT NOT NULL,
    detail_json TEXT NOT NULL DEFAULT '{}',
    prev_hash TEXT NOT NULL,
    entry_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_credential_audit_workspace ON credential_audit_log (workspace_id, seq);

CREATE TRIGGER IF NOT EXISTS trg_credential_audit_log_no_update
BEFORE UPDATE ON credential_audit_log
BEGIN
    SELECT RAISE(ABORT, 'credential_audit_log is immutable');
END;

CREATE TRIGGER IF NOT EXISTS trg_credential_audit_log_no_delete
BEFORE DELETE ON credential_audit_log
BEGIN
    SELECT RAISE(ABORT, 'credential_audit_log is immutable');
END;
"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn brain_and_vault_ddls_cover_all_eleven_models_fts5_and_immutability_triggers() {
        let brain_tables = [
            "CREATE TABLE IF NOT EXISTS memories",
            "CREATE TABLE IF NOT EXISTS documents",
            "CREATE TABLE IF NOT EXISTS knowledge_sources",
            "CREATE TABLE IF NOT EXISTS ingestion_jobs",
            "CREATE TABLE IF NOT EXISTS entities",
            "CREATE TABLE IF NOT EXISTS relationships",
            "CREATE TABLE IF NOT EXISTS embeddings",
            "CREATE TABLE IF NOT EXISTS source_records",
            "CREATE TABLE IF NOT EXISTS source_withdrawals",
            "CREATE TABLE IF NOT EXISTS indexing_status",
            "CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5",
            "CREATE VIRTUAL TABLE IF NOT EXISTS documents_fts USING fts5",
            "trg_source_withdrawals_no_update",
            "trg_source_withdrawals_no_delete",
        ];
        for needle in brain_tables {
            assert!(
                SCHEMA_BRAIN_V1_SQL.contains(needle),
                "missing brain DDL fragment: {needle}"
            );
        }

        let vault_tables = [
            "CREATE TABLE IF NOT EXISTS credential_metadata",
            "CREATE TABLE IF NOT EXISTS credential_secrets",
            "CREATE TABLE IF NOT EXISTS credential_audit_log",
            "trg_credential_audit_log_no_update",
            "trg_credential_audit_log_no_delete",
        ];
        for needle in vault_tables {
            assert!(
                SCHEMA_VAULT_V1_SQL.contains(needle),
                "missing vault DDL fragment: {needle}"
            );
        }
        assert_eq!(MODEL_NAMES.len(), 11);
    }
}
