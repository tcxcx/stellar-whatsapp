#![cfg_attr(not(target_arch = "wasm32"), forbid(unsafe_code))]
#![cfg_attr(target_arch = "wasm32", deny(unsafe_code))]

pub mod embeddings;
pub mod graph;
pub mod ingestion;
pub mod jobs;
pub mod memory;
pub mod retrieval;
pub mod schema;
pub mod scope;
pub mod vault;

use crate::embeddings::{chunk_document_v1, EMBEDDING_MODEL_ID, MAX_CHUNK_CHARS};
use crate::graph::{GraphEdge, GraphNode, GraphStore, TraversalMode};
use crate::ingestion::{IngestKnowledgeInput, IngestionStore, SourceRecord, SourceWithdrawal};
use crate::jobs::{AdvanceJobInput, JobRecordSnapshot, JobSequenceEngine};
use crate::memory::{MemoryRecord, MemoryStore, StoreMemoryInput};
use crate::retrieval::{build_context_packet, ContextBudget, RetrievalCandidate};
use crate::schema::{MODEL_NAMES, SCHEMA_BRAIN_V1_SQL, SCHEMA_VAULT_V1_SQL, SCHEMA_VERSION};
use crate::scope::{
    ConnectionId, RedactionPolicy, ScopeKey, SourceId, UserId, ViewerPrincipal, WorkspaceId,
};
use crate::vault::{MasterKey, SealCredentialInput, VaultSnapshot, VaultStore};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::cell::RefCell;
use worker_wasm_kit::{
    verify_request_auth, DomainCsprng, WasmIoState, DEFAULT_MAX_AUTH_SKEW_SECS,
};

pub const MEMORY_ABI_VERSION: u32 = 1;

thread_local! {
    static IO_STATE: RefCell<WasmIoState> = RefCell::new(WasmIoState::new());
    static ENGINE: RefCell<MemoryEngine> = RefCell::new(MemoryEngine::new());
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WasmAuthContext {
    pub authorization_header: String,
    pub signature_header: String,
    pub expected_api_key: String,
    pub hmac_secret: String,
    pub raw_body: String,
    #[serde(default = "default_skew")]
    pub max_skew_secs: u64,
}

fn default_skew() -> u64 {
    DEFAULT_MAX_AUTH_SKEW_SECS
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WasmDispatchRequest {
    pub method: String,
    pub path: String,
    #[serde(default)]
    pub body: Value,
    #[serde(default)]
    pub now_secs: u64,
    #[serde(default)]
    pub entropy_hex: Option<String>,
    #[serde(default)]
    pub encryption_key_hex: Option<String>,
    #[serde(default)]
    pub auth: Option<WasmAuthContext>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WasmDispatchResponse {
    pub status: u16,
    pub ok: bool,
    pub data: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl WasmDispatchResponse {
    fn ok(data: Value) -> Self {
        Self {
            status: 200,
            ok: true,
            data,
            error: None,
        }
    }

    fn err(status: u16, message: impl Into<String>) -> Self {
        Self {
            status,
            ok: false,
            data: Value::Null,
            error: Some(message.into()),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EngineSnapshot {
    pub memory_seq: u64,
    pub memories: Vec<MemoryRecord>,
    pub ingestion_seq: u64,
    pub source_records: Vec<SourceRecord>,
    pub source_withdrawals: Vec<SourceWithdrawal>,
    pub graph_nodes: Vec<GraphNode>,
    pub graph_edges: Vec<GraphEdge>,
    pub jobs: Vec<JobRecordSnapshot>,
    pub vault: VaultSnapshot,
}

#[derive(Debug, Default)]
pub struct MemoryEngine {
    pub memories: MemoryStore,
    pub ingestion: IngestionStore,
    pub graph: GraphStore,
    pub vault: VaultStore,
    pub jobs: JobSequenceEngine,
}

impl MemoryEngine {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn handle_request(&mut self, req: WasmDispatchRequest) -> WasmDispatchResponse {
        let method = req.method.to_ascii_uppercase();
        let path = req.path.split('?').next().unwrap_or(&req.path);

        if method == "GET" && path == "/health" {
            return WasmDispatchResponse::ok(json!({
                "service": "memory-core",
                "abi_version": MEMORY_ABI_VERSION,
                "schema_version": SCHEMA_VERSION,
                "embedding_model": EMBEDDING_MODEL_ID,
                "model_count": MODEL_NAMES.len(),
                "models": MODEL_NAMES,
            }));
        }

        if let Some(auth) = &req.auth {
            if let Err(err) = verify_request_auth(
                &auth.authorization_header,
                &auth.signature_header,
                &auth.expected_api_key,
                &auth.hmac_secret,
                &method,
                path,
                auth.raw_body.as_bytes(),
                req.now_secs,
                auth.max_skew_secs,
            ) {
                return WasmDispatchResponse::err(401, err.to_string());
            }
        }

        match (method.as_str(), path) {
            ("GET", "/v1/schema") => WasmDispatchResponse::ok(json!({
                "schema_version": SCHEMA_VERSION,
                "models": MODEL_NAMES,
                "brain_sql": SCHEMA_BRAIN_V1_SQL,
                "vault_sql": SCHEMA_VAULT_V1_SQL,
            })),
            ("POST", "/v1/memories/store") => self.handle_memory_store(req.body, req.now_secs),
            ("POST", "/v1/memories/query") => self.handle_memory_query(req.body, req.now_secs),
            ("POST", "/v1/memories/delete") => self.handle_memory_delete(req.body),
            ("POST", "/v1/memories/dreamcycle") => {
                self.handle_memory_dreamcycle(req.body, req.now_secs)
            }
            ("POST", "/v1/knowledge/ingest") => self.handle_knowledge_ingest(req.body, req.now_secs),
            ("POST", "/v1/knowledge/withdraw") => {
                self.handle_knowledge_withdraw(req.body, req.now_secs)
            }
            ("POST", "/v1/documents/chunk") => self.handle_documents_chunk(req.body),
            ("POST", "/v1/graph/traverse") => self.handle_graph_traverse(req.body),
            ("POST", "/v1/retrieval/context-packet") => self.handle_context_packet(req.body),
            ("POST", "/v1/vault/credentials/seal") => self.handle_vault_seal(
                req.body,
                req.now_secs,
                req.encryption_key_hex.as_deref(),
                req.entropy_hex.as_deref(),
            ),
            ("POST", "/v1/vault/credentials/metadata") => self.handle_vault_metadata(req.body),
            ("POST", "/v1/vault/credentials/revoke") => {
                self.handle_vault_revoke(req.body, req.now_secs)
            }
            ("POST", "/v1/vault/audit/verify") => self.handle_vault_audit_verify(),
            ("POST", "/v1/jobs/sequences/advance") => self.handle_job_advance(req.body, req.now_secs),
            ("POST" | "GET", "/v1/workspace/status") => self.handle_workspace_status(req.body),
            ("POST", "/_internal/snapshot") => self.handle_internal_snapshot(),
            ("POST", "/_internal/restore") => self.handle_internal_restore(req.body),
            _ => WasmDispatchResponse::err(404, format!("unknown route: {method} {path}")),
        }
    }

    fn handle_memory_store(&mut self, body: Value, now_secs: u64) -> WasmDispatchResponse {
        #[derive(Deserialize)]
        struct Req {
            scope: ScopeKey,
            #[serde(default)]
            visibility: crate::scope::VisibilityTier,
            #[serde(default)]
            kind: crate::memory::MemoryKind,
            content: String,
            #[serde(default = "d_conf")]
            confidence: f32,
            #[serde(default = "d_sal")]
            salience: f32,
            #[serde(default)]
            is_owner_correction: bool,
            #[serde(default)]
            supersedes_id: Option<String>,
            #[serde(default)]
            source_id: Option<SourceId>,
            #[serde(default)]
            recent_assistant_turns: Vec<String>,
            #[serde(default)]
            now_secs: Option<u64>,
        }
        fn d_conf() -> f32 {
            0.85
        }
        fn d_sal() -> f32 {
            0.80
        }

        let parsed: Req = match serde_json::from_value(body) {
            Ok(v) => v,
            Err(e) => return WasmDispatchResponse::err(400, format!("invalid request: {e}")),
        };
        if parsed.content.trim().is_empty() {
            return WasmDispatchResponse::err(400, "memory content must not be empty");
        }
        let outcome = self.memories.store_memory(StoreMemoryInput {
            scope: parsed.scope,
            visibility: parsed.visibility,
            kind: parsed.kind,
            content: parsed.content,
            confidence: parsed.confidence,
            salience: parsed.salience,
            is_owner_correction: parsed.is_owner_correction,
            supersedes_id: parsed.supersedes_id,
            source_id: parsed.source_id,
            recent_assistant_turns: parsed.recent_assistant_turns,
            now_secs: parsed.now_secs.unwrap_or(now_secs),
        });
        WasmDispatchResponse::ok(serde_json::to_value(outcome).unwrap_or(Value::Null))
    }

    fn handle_memory_query(&mut self, body: Value, now_secs: u64) -> WasmDispatchResponse {
        #[derive(Deserialize)]
        struct Req {
            viewer: ViewerPrincipal,
            scope: ScopeKey,
            query: String,
            #[serde(default = "d_limit")]
            limit: usize,
            #[serde(default = "d_reinforce")]
            reinforce: bool,
            #[serde(default)]
            now_secs: Option<u64>,
        }
        fn d_limit() -> usize {
            8
        }
        fn d_reinforce() -> bool {
            true
        }

        let parsed: Req = match serde_json::from_value(body) {
            Ok(v) => v,
            Err(e) => return WasmDispatchResponse::err(400, format!("invalid request: {e}")),
        };
        match self.memories.query_memories(
            &parsed.viewer,
            &parsed.scope,
            &parsed.query,
            parsed.limit,
            parsed.now_secs.unwrap_or(now_secs),
            parsed.reinforce,
        ) {
            Ok(hits) => WasmDispatchResponse::ok(json!({ "hits": hits })),
            Err(e) => WasmDispatchResponse::err(403, e.to_string()),
        }
    }

    fn handle_memory_delete(&mut self, body: Value) -> WasmDispatchResponse {
        #[derive(Deserialize)]
        struct Req {
            viewer: ViewerPrincipal,
            scope: ScopeKey,
            memory_id: String,
        }
        let parsed: Req = match serde_json::from_value(body) {
            Ok(v) => v,
            Err(e) => return WasmDispatchResponse::err(400, format!("invalid request: {e}")),
        };
        match self
            .memories
            .delete_memory(&parsed.viewer, &parsed.scope, &parsed.memory_id)
        {
            Ok(deleted) => WasmDispatchResponse::ok(json!({
                "deleted": deleted,
                "memory_id": parsed.memory_id,
            })),
            Err(e) => WasmDispatchResponse::err(403, e.to_string()),
        }
    }

    fn handle_memory_dreamcycle(&mut self, body: Value, now_secs: u64) -> WasmDispatchResponse {
        #[derive(Deserialize)]
        struct Req {
            scope: ScopeKey,
            #[serde(default)]
            now_secs: Option<u64>,
        }
        let parsed: Req = match serde_json::from_value(body) {
            Ok(v) => v,
            Err(e) => return WasmDispatchResponse::err(400, format!("invalid request: {e}")),
        };
        let report = self
            .memories
            .run_dreamcycle(&parsed.scope, parsed.now_secs.unwrap_or(now_secs));
        WasmDispatchResponse::ok(serde_json::to_value(report).unwrap_or(Value::Null))
    }

    fn handle_knowledge_ingest(&mut self, body: Value, now_secs: u64) -> WasmDispatchResponse {
        #[derive(Deserialize)]
        struct Req {
            scope: ScopeKey,
            source_id: SourceId,
            family: crate::ingestion::SourceFamily,
            external_id: String,
            title: String,
            body: String,
            #[serde(default)]
            visibility: crate::scope::VisibilityTier,
            #[serde(default)]
            metadata: std::collections::BTreeMap<String, String>,
            #[serde(default)]
            now_secs: Option<u64>,
        }
        let parsed: Req = match serde_json::from_value(body) {
            Ok(v) => v,
            Err(e) => return WasmDispatchResponse::err(400, format!("invalid request: {e}")),
        };
        let outcome = self.ingestion.ingest(IngestKnowledgeInput {
            scope: parsed.scope,
            source_id: parsed.source_id,
            family: parsed.family,
            external_id: parsed.external_id,
            title: parsed.title,
            body: parsed.body,
            visibility: parsed.visibility,
            metadata: parsed.metadata,
            now_secs: parsed.now_secs.unwrap_or(now_secs),
        });
        WasmDispatchResponse::ok(serde_json::to_value(outcome).unwrap_or(Value::Null))
    }

    fn handle_knowledge_withdraw(&mut self, body: Value, now_secs: u64) -> WasmDispatchResponse {
        #[derive(Deserialize)]
        struct Req {
            scope: ScopeKey,
            source_id: SourceId,
            reason: String,
            withdrawn_by: UserId,
            #[serde(default)]
            now_secs: Option<u64>,
        }
        let parsed: Req = match serde_json::from_value(body) {
            Ok(v) => v,
            Err(e) => return WasmDispatchResponse::err(400, format!("invalid request: {e}")),
        };
        let withdrawal = self.ingestion.withdraw_source(
            &parsed.scope,
            &parsed.source_id,
            &parsed.reason,
            &parsed.withdrawn_by,
            parsed.now_secs.unwrap_or(now_secs),
            &mut self.memories,
            &mut self.graph,
        );
        WasmDispatchResponse::ok(serde_json::to_value(withdrawal).unwrap_or(Value::Null))
    }

    fn handle_documents_chunk(&self, body: Value) -> WasmDispatchResponse {
        #[derive(Deserialize)]
        struct Req {
            text: String,
            #[serde(default = "d_cap")]
            max_chars: usize,
        }
        fn d_cap() -> usize {
            MAX_CHUNK_CHARS
        }
        let parsed: Req = match serde_json::from_value(body) {
            Ok(v) => v,
            Err(e) => return WasmDispatchResponse::err(400, format!("invalid request: {e}")),
        };
        let chunks = chunk_document_v1(&parsed.text, parsed.max_chars);
        WasmDispatchResponse::ok(json!({
            "max_chars_cap": MAX_CHUNK_CHARS,
            "chunk_count": chunks.len(),
            "chunks": chunks,
        }))
    }

    fn handle_graph_traverse(&mut self, body: Value) -> WasmDispatchResponse {
        #[derive(Deserialize)]
        struct Req {
            viewer: ViewerPrincipal,
            scope: ScopeKey,
            #[serde(default)]
            upsert_nodes: Vec<GraphNode>,
            #[serde(default)]
            upsert_edges: Vec<GraphEdge>,
            operation: String,
            #[serde(default)]
            start_node: Option<String>,
            #[serde(default)]
            from_node: Option<String>,
            #[serde(default)]
            to_node: Option<String>,
            #[serde(default)]
            mode: TraversalMode,
            #[serde(default = "d_hops")]
            max_hops: usize,
        }
        fn d_hops() -> usize {
            2
        }

        let parsed: Req = match serde_json::from_value(body) {
            Ok(v) => v,
            Err(e) => return WasmDispatchResponse::err(400, format!("invalid request: {e}")),
        };

        for node in parsed.upsert_nodes {
            self.graph.upsert_node(node);
        }
        for edge in parsed.upsert_edges {
            self.graph.upsert_edge(edge);
        }

        let csr = self.graph.build_csr(&parsed.scope);
        match parsed.operation.as_str() {
            "neighborhood" => {
                let Some(start) = parsed.start_node else {
                    return WasmDispatchResponse::err(400, "start_node is required for neighborhood");
                };
                match csr.neighborhood(&start, parsed.max_hops.min(2) as u8, &parsed.viewer) {
                    Ok(res) => WasmDispatchResponse::ok(json!({
                        "csr_nodes": csr.node_count(),
                        "csr_edges": csr.edge_count(),
                        "neighborhood": res,
                    })),
                    Err(e) => WasmDispatchResponse::err(403, e.to_string()),
                }
            }
            "warm_path" => {
                let (Some(from), Some(to)) = (parsed.from_node, parsed.to_node) else {
                    return WasmDispatchResponse::err(
                        400,
                        "from_node and to_node are required for warm_path",
                    );
                };
                match csr.find_warm_path(&from, &to, parsed.mode, parsed.max_hops, &parsed.viewer) {
                    Ok(path) => WasmDispatchResponse::ok(json!({
                        "csr_nodes": csr.node_count(),
                        "csr_edges": csr.edge_count(),
                        "path": path,
                    })),
                    Err(e) => WasmDispatchResponse::err(403, e.to_string()),
                }
            }
            other => WasmDispatchResponse::err(
                400,
                format!("unsupported graph operation '{other}'; use 'neighborhood' or 'warm_path'"),
            ),
        }
    }

    fn handle_context_packet(&self, body: Value) -> WasmDispatchResponse {
        #[derive(Deserialize)]
        struct Req {
            viewer: ViewerPrincipal,
            scope: ScopeKey,
            query: String,
            #[serde(default)]
            budget: ContextBudget,
            #[serde(default)]
            redaction: RedactionPolicy,
        }
        let parsed: Req = match serde_json::from_value(body) {
            Ok(v) => v,
            Err(e) => return WasmDispatchResponse::err(400, format!("invalid request: {e}")),
        };

        let mut candidates = Vec::new();
        for mem in self.memories.active_for_scope(&parsed.scope) {
            candidates.push(RetrievalCandidate::from_memory(mem));
        }
        for rec in self.ingestion.active_records_for_scope(&parsed.scope) {
            candidates.push(RetrievalCandidate::from_source_record(rec));
        }

        match build_context_packet(
            &parsed.viewer,
            &parsed.scope,
            &parsed.query,
            &candidates,
            parsed.budget,
            &parsed.redaction,
        ) {
            Ok(packet) => WasmDispatchResponse::ok(serde_json::to_value(packet).unwrap_or(Value::Null)),
            Err(e) => WasmDispatchResponse::err(403, e.to_string()),
        }
    }

    fn handle_vault_seal(
        &mut self,
        body: Value,
        now_secs: u64,
        encryption_key_hex: Option<&str>,
        entropy_hex: Option<&str>,
    ) -> WasmDispatchResponse {
        let Some(key_hex) = encryption_key_hex else {
            return WasmDispatchResponse::err(500, "MEMORY_ENCRYPTION_KEY is not configured");
        };
        let Some(ent_hex) = entropy_hex else {
            return WasmDispatchResponse::err(500, "host entropy is required for vault sealing");
        };
        let master = match MasterKey::from_hex(key_hex) {
            Ok(m) => m,
            Err(e) => return WasmDispatchResponse::err(500, e.to_string()),
        };
        let mut csprng = match DomainCsprng::from_hex_entropy(ent_hex, b"memory:vault:seal:v1") {
            Ok(rng) => rng,
            Err(e) => return WasmDispatchResponse::err(500, e.to_string()),
        };

        #[derive(Deserialize)]
        struct Req {
            workspace_id: WorkspaceId,
            connection_id: ConnectionId,
            actor_id: UserId,
            provider: String,
            label: String,
            #[serde(default)]
            scopes: Vec<String>,
            #[serde(default = "d_kv")]
            key_version: u32,
            secret_plaintext: String,
            #[serde(default)]
            now_secs: Option<u64>,
        }
        fn d_kv() -> u32 {
            1
        }

        let parsed: Req = match serde_json::from_value(body) {
            Ok(v) => v,
            Err(e) => return WasmDispatchResponse::err(400, format!("invalid request: {e}")),
        };

        match self.vault.seal_credential(
            &master,
            &mut csprng,
            SealCredentialInput {
                workspace_id: parsed.workspace_id,
                connection_id: parsed.connection_id,
                actor_id: parsed.actor_id,
                provider: parsed.provider,
                label: parsed.label,
                scopes: parsed.scopes,
                key_version: parsed.key_version,
                secret_plaintext: parsed.secret_plaintext,
                now_secs: parsed.now_secs.unwrap_or(now_secs),
            },
        ) {
            Ok((metadata, audit_entry)) => WasmDispatchResponse::ok(json!({
                "metadata": metadata,
                "audit_entry": audit_entry,
            })),
            Err(e) => WasmDispatchResponse::err(400, e.to_string()),
        }
    }

    fn handle_vault_metadata(&self, body: Value) -> WasmDispatchResponse {
        #[derive(Deserialize)]
        struct Req {
            workspace_id: WorkspaceId,
            #[serde(default)]
            connection_id: Option<ConnectionId>,
        }
        let parsed: Req = match serde_json::from_value(body) {
            Ok(v) => v,
            Err(e) => return WasmDispatchResponse::err(400, format!("invalid request: {e}")),
        };

        if let Some(conn_id) = parsed.connection_id {
            match self.vault.get_metadata(&parsed.workspace_id, &conn_id) {
                Some(meta) => WasmDispatchResponse::ok(json!({ "metadata": meta })),
                None => WasmDispatchResponse::err(404, "credential not found"),
            }
        } else {
            let list = self.vault.list_metadata_for_workspace(&parsed.workspace_id);
            WasmDispatchResponse::ok(json!({ "credentials": list }))
        }
    }

    fn handle_vault_revoke(&mut self, body: Value, now_secs: u64) -> WasmDispatchResponse {
        #[derive(Deserialize)]
        struct Req {
            workspace_id: WorkspaceId,
            connection_id: ConnectionId,
            actor_id: UserId,
            #[serde(default = "d_reason")]
            reason: String,
            #[serde(default)]
            now_secs: Option<u64>,
        }
        fn d_reason() -> String {
            "revoked_by_request".to_string()
        }
        let parsed: Req = match serde_json::from_value(body) {
            Ok(v) => v,
            Err(e) => return WasmDispatchResponse::err(400, format!("invalid request: {e}")),
        };

        match self.vault.revoke_credential(
            &parsed.workspace_id,
            &parsed.connection_id,
            &parsed.actor_id,
            &parsed.reason,
            parsed.now_secs.unwrap_or(now_secs),
        ) {
            Ok((metadata, audit_entry)) => WasmDispatchResponse::ok(json!({
                "metadata": metadata,
                "audit_entry": audit_entry,
                "secret_wiped": !self.vault.has_sealed_blob(&parsed.workspace_id, &parsed.connection_id),
            })),
            Err(e) => WasmDispatchResponse::err(404, e.to_string()),
        }
    }

    fn handle_vault_audit_verify(&self) -> WasmDispatchResponse {
        match self.vault.verify_audit_log() {
            Ok(()) => WasmDispatchResponse::ok(json!({
                "valid": true,
                "entry_count": self.vault.audit_log().len(),
                "entries": self.vault.audit_log(),
            })),
            Err(e) => WasmDispatchResponse::err(500, e.to_string()),
        }
    }

    fn handle_job_advance(&mut self, body: Value, now_secs: u64) -> WasmDispatchResponse {
        #[derive(Deserialize)]
        struct Req {
            job_id: String,
            scope: ScopeKey,
            kind: crate::jobs::JobKind,
            #[serde(default = "d_tot")]
            total_items: usize,
            #[serde(default = "d_batch")]
            batch_size: usize,
            #[serde(default = "d_max")]
            max_attempts: u32,
            #[serde(default)]
            signal: crate::jobs::StepSignal,
            #[serde(default)]
            error_message: Option<String>,
            #[serde(default)]
            now_secs: Option<u64>,
        }
        fn d_tot() -> usize {
            10
        }
        fn d_batch() -> usize {
            5
        }
        fn d_max() -> u32 {
            3
        }

        let parsed: Req = match serde_json::from_value(body) {
            Ok(v) => v,
            Err(e) => return WasmDispatchResponse::err(400, format!("invalid request: {e}")),
        };
        let outcome = self.jobs.advance(AdvanceJobInput {
            job_id: parsed.job_id,
            scope: parsed.scope,
            kind: parsed.kind,
            total_items: parsed.total_items,
            batch_size: parsed.batch_size,
            max_attempts: parsed.max_attempts,
            signal: parsed.signal,
            error_message: parsed.error_message,
            now_secs: parsed.now_secs.unwrap_or(now_secs),
        });
        WasmDispatchResponse::ok(serde_json::to_value(outcome).unwrap_or(Value::Null))
    }

    fn handle_workspace_status(&self, body: Value) -> WasmDispatchResponse {
        #[derive(Deserialize)]
        struct Req {
            scope: ScopeKey,
        }
        let parsed: Req = match serde_json::from_value(body) {
            Ok(v) => v,
            Err(e) => return WasmDispatchResponse::err(400, format!("invalid request: {e}")),
        };

        let active_memories = self.memories.active_count_for_scope(&parsed.scope);
        let total_memories = self.memories.total_count_for_scope(&parsed.scope);
        let (active_sources, withdrawals) = self.ingestion.counts_for_scope(&parsed.scope);
        let (graph_nodes, graph_edges) = self.graph.counts_for_scope(&parsed.scope);
        let active_jobs = self.jobs.active_count_for_scope(&parsed.scope);
        let total_jobs = self.jobs.total_count_for_scope(&parsed.scope);
        let vault_credentials = match &parsed.scope {
            ScopeKey::Workspace { workspace_id } => {
                self.vault.list_metadata_for_workspace(workspace_id).len()
            }
            ScopeKey::Personal { .. } => 0,
        };

        WasmDispatchResponse::ok(json!({
            "scope_key": parsed.scope.canonical_key(),
            "schema_version": SCHEMA_VERSION,
            "embedding_model": EMBEDDING_MODEL_ID,
            "active_memories": active_memories,
            "total_memories": total_memories,
            "active_source_records": active_sources,
            "source_withdrawals": withdrawals,
            "graph_nodes": graph_nodes,
            "graph_edges": graph_edges,
            "active_jobs": active_jobs,
            "total_jobs": total_jobs,
            "vault_credentials": vault_credentials,
            "audit_chain_valid": self.vault.verify_audit_log().is_ok(),
        }))
    }

    fn handle_internal_snapshot(&self) -> WasmDispatchResponse {
        let (memory_seq, memories) = self.memories.export_records();
        let (ingestion_seq, source_records, source_withdrawals) = self.ingestion.export_state();
        let (graph_nodes, graph_edges) = self.graph.export_state();
        let snapshot = EngineSnapshot {
            memory_seq,
            memories,
            ingestion_seq,
            source_records,
            source_withdrawals,
            graph_nodes,
            graph_edges,
            jobs: self.jobs.export_state(),
            vault: self.vault.export_snapshot(),
        };
        WasmDispatchResponse::ok(serde_json::to_value(snapshot).unwrap_or(Value::Null))
    }

    fn handle_internal_restore(&mut self, body: Value) -> WasmDispatchResponse {
        let snap: EngineSnapshot = match serde_json::from_value(body) {
            Ok(v) => v,
            Err(e) => return WasmDispatchResponse::err(400, format!("invalid snapshot: {e}")),
        };
        if let Err(e) = self.vault.restore_snapshot(snap.vault) {
            return WasmDispatchResponse::err(400, e.to_string());
        }
        self.memories.restore_records(snap.memory_seq, snap.memories);
        self.ingestion.restore_state(
            snap.ingestion_seq,
            snap.source_records,
            snap.source_withdrawals,
        );
        self.graph.restore_state(snap.graph_nodes, snap.graph_edges);
        self.jobs.restore_state(snap.jobs);
        WasmDispatchResponse::ok(json!({ "restored": true }))
    }
}

#[forbid(unsafe_code)]
pub fn abi_memory_version() -> u32 {
    MEMORY_ABI_VERSION
}

#[forbid(unsafe_code)]
pub fn abi_alloc(len: usize) -> u32 {
    IO_STATE.with(|slab| slab.borrow_mut().alloc(len).unwrap_or(0))
}

#[forbid(unsafe_code)]
pub fn abi_dealloc(ptr: u32, _len: usize) {
    IO_STATE.with(|slab| {
        slab.borrow_mut().dealloc(ptr);
    });
}

#[forbid(unsafe_code)]
pub fn abi_handle_json_request(req_ptr: u32, req_len: u32) -> u64 {
    let raw_req = IO_STATE.with(|slab| {
        slab.borrow()
            .read_slice(req_ptr, req_len as usize)
            .map(|s| s.to_vec())
    });

    let response = match raw_req {
        Ok(bytes) => match serde_json::from_slice::<WasmDispatchRequest>(&bytes) {
            Ok(req) => ENGINE.with(|engine| engine.borrow_mut().handle_request(req)),
            Err(e) => WasmDispatchResponse::err(400, format!("malformed dispatch JSON: {e}")),
        },
        Err(e) => WasmDispatchResponse::err(400, format!("invalid FFI buffer: {e}")),
    };

    let encoded = serde_json::to_vec(&response).unwrap_or_else(|_| {
        b"{\"status\":500,\"ok\":false,\"data\":null,\"error\":\"serialization failure\"}".to_vec()
    });

    IO_STATE.with(|slab| slab.borrow_mut().store_bytes(encoded).unwrap_or(0))
}

// `#[no_mangle]` is required for wasm32 cdylib symbol exports; all bodies delegate to
// `#[forbid(unsafe_code)]` functions with zero unsafe blocks.
#[cfg_attr(target_arch = "wasm32", allow(unsafe_code))]
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn memory_abi_version() -> u32 {
    abi_memory_version()
}

#[cfg_attr(target_arch = "wasm32", allow(unsafe_code))]
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn alloc(len: usize) -> u32 {
    abi_alloc(len)
}

#[cfg_attr(target_arch = "wasm32", allow(unsafe_code))]
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn dealloc(ptr: u32, len: usize) {
    abi_dealloc(ptr, len)
}

#[cfg_attr(target_arch = "wasm32", allow(unsafe_code))]
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn memory_handle_json_request(req_ptr: u32, req_len: u32) -> u64 {
    abi_handle_json_request(req_ptr, req_len)
}

#[cfg(test)]
mod tests {
    use super::*;
    use worker_wasm_kit::{sign_request, unpack_ptr_len};

    const TEST_KEY_HEX: &str =
        "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";
    const TEST_ENTROPY_HEX: &str =
        "aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899";

    fn dispatch_via_ffi(req: &WasmDispatchRequest) -> WasmDispatchResponse {
        let bytes = serde_json::to_vec(req).expect("serialize request");
        let ptr = alloc(bytes.len());
        assert_ne!(ptr, 0);
        IO_STATE.with(|slab| slab.borrow_mut().write_into(ptr, &bytes).expect("write"));

        let packed = memory_handle_json_request(ptr, bytes.len() as u32);
        dealloc(ptr, bytes.len());

        let (resp_ptr, resp_len) = unpack_ptr_len(packed);
        let resp_bytes = IO_STATE.with(|slab| {
            slab.borrow()
                .read_slice(resp_ptr, resp_len as usize)
                .expect("read resp")
                .to_vec()
        });
        dealloc(resp_ptr, resp_len as usize);

        serde_json::from_slice(&resp_bytes).expect("parse response")
    }

    #[test]
    fn wasm_ffi_dispatches_all_core_endpoints_and_enforces_hmac_auth() {
        let health = dispatch_via_ffi(&WasmDispatchRequest {
            method: "GET".into(),
            path: "/health".into(),
            body: Value::Null,
            now_secs: 1_750_000_000,
            entropy_hex: None,
            encryption_key_hex: None,
            auth: None,
        });
        assert!(health.ok);
        assert_eq!(health.status, 200);
        assert_eq!(health.data["embedding_model"], EMBEDDING_MODEL_ID);

        let body_val = json!({
            "scope": { "kind": "workspace", "workspace_id": "ws_ffi_test" },
            "content": "Deployment freeze begins Friday at 18:00 UTC."
        });
        let raw_body = serde_json::to_string(&body_val).unwrap();
        let sig = sign_request(
            "secret-hmac",
            1_750_000_000,
            "POST",
            "/v1/memories/store",
            raw_body.as_bytes(),
        )
        .unwrap();

        let bad_auth = dispatch_via_ffi(&WasmDispatchRequest {
            method: "POST".into(),
            path: "/v1/memories/store".into(),
            body: body_val.clone(),
            now_secs: 1_750_000_000,
            entropy_hex: None,
            encryption_key_hex: None,
            auth: Some(WasmAuthContext {
                authorization_header: "Bearer wrong-key".into(),
                signature_header: sig.clone(),
                expected_api_key: "valid-key".into(),
                hmac_secret: "secret-hmac".into(),
                raw_body: raw_body.clone(),
                max_skew_secs: 300,
            }),
        });
        assert_eq!(bad_auth.status, 401);

        let stored = dispatch_via_ffi(&WasmDispatchRequest {
            method: "POST".into(),
            path: "/v1/memories/store".into(),
            body: body_val,
            now_secs: 1_750_000_000,
            entropy_hex: None,
            encryption_key_hex: None,
            auth: Some(WasmAuthContext {
                authorization_header: "Bearer valid-key".into(),
                signature_header: sig,
                expected_api_key: "valid-key".into(),
                hmac_secret: "secret-hmac".into(),
                raw_body,
                max_skew_secs: 300,
            }),
        });
        assert!(stored.ok);
        assert_eq!(stored.data["status"], "created");

        let sealed = dispatch_via_ffi(&WasmDispatchRequest {
            method: "POST".into(),
            path: "/v1/vault/credentials/seal".into(),
            body: json!({
                "workspace_id": "ws_ffi_test",
                "connection_id": "conn_1",
                "actor_id": "usr_owner",
                "provider": "github",
                "label": "Repo token",
                "secret_plaintext": "ghp_super_secret_token"
            }),
            now_secs: 1_750_000_010,
            entropy_hex: Some(TEST_ENTROPY_HEX.into()),
            encryption_key_hex: Some(TEST_KEY_HEX.into()),
            auth: None,
        });
        assert!(sealed.ok);
        assert_eq!(sealed.data["metadata"]["status"], "active");

        let status = dispatch_via_ffi(&WasmDispatchRequest {
            method: "POST".into(),
            path: "/v1/workspace/status".into(),
            body: json!({
                "scope": { "kind": "workspace", "workspace_id": "ws_ffi_test" }
            }),
            now_secs: 1_750_000_020,
            entropy_hex: None,
            encryption_key_hex: None,
            auth: None,
        });
        assert!(status.ok);
        assert_eq!(status.data["active_memories"], 1);
        assert_eq!(status.data["vault_credentials"], 1);
        assert_eq!(status.data["audit_chain_valid"], true);

        let snap = dispatch_via_ffi(&WasmDispatchRequest {
            method: "POST".into(),
            path: "/_internal/snapshot".into(),
            body: Value::Null,
            now_secs: 1_750_000_025,
            entropy_hex: None,
            encryption_key_hex: None,
            auth: None,
        });
        assert!(snap.ok);

        let mut fresh_engine = MemoryEngine::new();
        let restored = fresh_engine.handle_request(WasmDispatchRequest {
            method: "POST".into(),
            path: "/_internal/restore".into(),
            body: snap.data,
            now_secs: 1_750_000_030,
            entropy_hex: None,
            encryption_key_hex: None,
            auth: None,
        });
        assert!(restored.ok);
        let status_after = fresh_engine.handle_request(WasmDispatchRequest {
            method: "POST".into(),
            path: "/v1/workspace/status".into(),
            body: json!({
                "scope": { "kind": "workspace", "workspace_id": "ws_ffi_test" }
            }),
            now_secs: 1_750_000_031,
            entropy_hex: None,
            encryption_key_hex: None,
            auth: None,
        });
        assert_eq!(status_after.data["active_memories"], 1);
        assert_eq!(status_after.data["vault_credentials"], 1);
    }
}
