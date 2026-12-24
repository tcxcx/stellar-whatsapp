#![forbid(unsafe_code)]

use crate::embeddings::{embed_text_local, tokenize_normalized, Embedding768, QuantizedEmbedding768};
use crate::scope::{ScopeError, ScopeKey, SourceId, ViewerPrincipal, VisibilityTier};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use worker_wasm_kit::sha256_hex;

pub const DEDUP_COSINE_THRESHOLD: f32 = 0.85;
pub const DREAMCYCLE_MERGE_COSINE: f32 = 0.90;
pub const DREAMCYCLE_CONTRADICTION_MIN: f32 = 0.75;
pub const DREAMCYCLE_CONTRADICTION_MAX: f32 = 0.90;
pub const DECAY_PERIOD_SECS: u64 = 30 * 86_400;
pub const DECAY_FACTOR_PER_30D: f32 = 0.95;
pub const PRUNE_SALIENCE_THRESHOLD: f32 = 0.10;
pub const RECALL_SALIENCE_BOOST: f32 = 0.08;
pub const RECALL_CONFIDENCE_BOOST: f32 = 0.02;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MemoryKind {
    Fact,
    Preference,
    Decision,
    Procedure,
    Correction,
}

impl Default for MemoryKind {
    fn default() -> Self {
        Self::Fact
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MemoryRecord {
    pub id: String,
    pub scope: ScopeKey,
    pub visibility: VisibilityTier,
    pub kind: MemoryKind,
    pub content: String,
    pub content_sha256: String,
    #[serde(skip)]
    pub embedding: Option<QuantizedEmbedding768>,
    pub confidence: f32,
    pub base_salience: f32,
    pub salience: f32,
    pub recall_count: u32,
    pub is_owner_correction: bool,
    pub superseded_by: Option<String>,
    pub source_id: Option<SourceId>,
    pub created_at_secs: u64,
    pub updated_at_secs: u64,
    pub last_recalled_at_secs: Option<u64>,
    pub pruned: bool,
}

impl MemoryRecord {
    pub fn is_active(&self) -> bool {
        !self.pruned && self.superseded_by.is_none()
    }

    pub fn quantized_embedding(&self) -> QuantizedEmbedding768 {
        self.embedding
            .clone()
            .unwrap_or_else(|| embed_text_local(&self.content).quantize())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoreMemoryInput {
    pub scope: ScopeKey,
    #[serde(default)]
    pub visibility: VisibilityTier,
    #[serde(default)]
    pub kind: MemoryKind,
    pub content: String,
    #[serde(default = "default_confidence")]
    pub confidence: f32,
    #[serde(default = "default_salience")]
    pub salience: f32,
    #[serde(default)]
    pub is_owner_correction: bool,
    #[serde(default)]
    pub supersedes_id: Option<String>,
    #[serde(default)]
    pub source_id: Option<SourceId>,
    #[serde(default)]
    pub recent_assistant_turns: Vec<String>,
    pub now_secs: u64,
}

fn default_confidence() -> f32 {
    0.85
}

fn default_salience() -> f32 {
    0.80
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum StoreMemoryOutcome {
    Created {
        memory: MemoryRecord,
    },
    Deduplicated {
        existing_id: String,
        similarity: f32,
    },
    Corrected {
        memory: MemoryRecord,
        superseded_id: Option<String>,
    },
    SkippedEcho {
        reason: String,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MemoryHit {
    pub memory: MemoryRecord,
    pub score: f32,
    pub cosine_similarity: f32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DreamcycleReport {
    pub scope_key: String,
    pub merged_count: usize,
    pub superseded_contradictions: usize,
    pub decayed_count: usize,
    pub pruned_count: usize,
    pub active_remaining: usize,
}

/// Suppresses memories that merely parrot recent assistant utterances back into durable memory.
pub fn is_assistant_recited_echo(candidate: &str, recent_assistant_turns: &[String]) -> bool {
    let cand_norm = normalize_whitespace_lower(candidate);
    if cand_norm.is_empty() || recent_assistant_turns.is_empty() {
        return false;
    }
    let cand_tokens = tokenize_normalized(&cand_norm);
    if cand_tokens.len() < 4 {
        return false;
    }

    let meta_recitation = cand_norm.starts_with("as an ai")
        || cand_norm.starts_with("i previously mentioned")
        || cand_norm.starts_with("according to my earlier")
        || cand_norm.starts_with("as i stated earlier");

    let cand_set: BTreeSet<&str> = cand_tokens.iter().map(String::as_str).collect();
    let cand_4grams: BTreeSet<String> = cand_tokens
        .windows(4)
        .map(|w| format!("{} {} {} {}", w[0], w[1], w[2], w[3]))
        .collect();

    for turn in recent_assistant_turns {
        let turn_norm = normalize_whitespace_lower(turn);
        if turn_norm.is_empty() {
            continue;
        }
        if turn_norm.contains(&cand_norm) && cand_norm.len() >= 20 {
            return true;
        }
        let turn_tokens = tokenize_normalized(&turn_norm);
        if turn_tokens.is_empty() {
            continue;
        }
        let turn_set: BTreeSet<&str> = turn_tokens.iter().map(String::as_str).collect();
        let overlap = cand_set.intersection(&turn_set).count();
        let containment = overlap as f32 / (cand_set.len().max(1) as f32);
        if meta_recitation && containment >= 0.50 {
            return true;
        }
        if !cand_4grams.is_empty() && turn_tokens.len() >= 4 {
            let turn_4grams: BTreeSet<String> = turn_tokens
                .windows(4)
                .map(|w| format!("{} {} {} {}", w[0], w[1], w[2], w[3]))
                .collect();
            let shared_4 = cand_4grams.intersection(&turn_4grams).count();
            let ratio_4 = shared_4 as f32 / (cand_4grams.len() as f32);
            if ratio_4 >= 0.70 || containment >= 0.85 {
                return true;
            }
        }
    }
    false
}

fn normalize_whitespace_lower(s: &str) -> String {
    s.split_whitespace()
        .map(|w| w.to_ascii_lowercase())
        .collect::<Vec<_>>()
        .join(" ")
}

fn has_contradiction_signal(a: &str, b: &str) -> bool {
    let negations = [
        "not", "never", "no", "none", "disabled", "disable", "deprecated", "stopped", "cannot",
        "cant", "dont", "wont", "avoid", "forbidden", "off", "false",
    ];
    let tok_a = tokenize_normalized(a);
    let tok_b = tokenize_normalized(b);
    let neg_a = tok_a.iter().any(|t| negations.contains(&t.as_str()));
    let neg_b = tok_b.iter().any(|t| negations.contains(&t.as_str()));
    if neg_a != neg_b {
        return true;
    }

    let antonym_pairs = [
        ("enabled", "disabled"),
        ("enable", "disable"),
        ("allow", "deny"),
        ("allowed", "denied"),
        ("true", "false"),
        ("yes", "no"),
        ("on", "off"),
        ("increase", "decrease"),
        ("public", "private"),
        ("sync", "async"),
    ];
    let set_a: BTreeSet<&str> = tok_a.iter().map(String::as_str).collect();
    let set_b: BTreeSet<&str> = tok_b.iter().map(String::as_str).collect();
    for (left, right) in antonym_pairs {
        if (set_a.contains(left) && set_b.contains(right))
            || (set_a.contains(right) && set_b.contains(left))
        {
            return true;
        }
    }

    let nums_a: Vec<&str> = tok_a
        .iter()
        .filter(|t| t.bytes().all(|b| b.is_ascii_digit()))
        .map(String::as_str)
        .collect();
    let nums_b: Vec<&str> = tok_b
        .iter()
        .filter(|t| t.bytes().all(|b| b.is_ascii_digit()))
        .map(String::as_str)
        .collect();
    !nums_a.is_empty() && !nums_b.is_empty() && nums_a != nums_b
}

#[derive(Debug, Default, Clone)]
pub struct MemoryStore {
    records: BTreeMap<String, MemoryRecord>,
    seq: u64,
}

impl MemoryStore {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn get(&self, id: &str) -> Option<&MemoryRecord> {
        self.records.get(id)
    }

    pub fn export_records(&self) -> (u64, Vec<MemoryRecord>) {
        (self.seq, self.records.values().cloned().collect())
    }

    pub fn restore_records(&mut self, seq: u64, records: Vec<MemoryRecord>) {
        self.seq = seq;
        self.records.clear();
        for mut rec in records {
            if rec.embedding.is_none() && !rec.content.is_empty() {
                rec.embedding = Some(embed_text_local(&rec.content).quantize());
            }
            self.records.insert(rec.id.clone(), rec);
        }
    }

    pub fn active_for_scope(&self, scope: &ScopeKey) -> Vec<&MemoryRecord> {
        self.records
            .values()
            .filter(|r| &r.scope == scope && r.is_active())
            .collect()
    }

    pub fn active_count_for_scope(&self, scope: &ScopeKey) -> usize {
        self.records
            .values()
            .filter(|r| &r.scope == scope && r.is_active())
            .count()
    }

    pub fn total_count_for_scope(&self, scope: &ScopeKey) -> usize {
        self.records.values().filter(|r| &r.scope == scope).count()
    }

    pub fn store_memory(&mut self, input: StoreMemoryInput) -> StoreMemoryOutcome {
        self.store_memory_with_embedding(input, None)
    }

    pub fn store_memory_with_embedding(
        &mut self,
        input: StoreMemoryInput,
        explicit_embedding: Option<Embedding768>,
    ) -> StoreMemoryOutcome {
        let trimmed = input.content.trim().to_string();
        if !input.is_owner_correction
            && is_assistant_recited_echo(&trimmed, &input.recent_assistant_turns)
        {
            return StoreMemoryOutcome::SkippedEcho {
                reason: "candidate matches recent assistant turn recitation".to_string(),
            };
        }

        let emb = explicit_embedding.unwrap_or_else(|| embed_text_local(&trimmed));
        let normalized_hash = sha256_hex(normalize_whitespace_lower(&trimmed).as_bytes());

        if input.is_owner_correction {
            let target_id = input.supersedes_id.clone().or_else(|| {
                self.find_best_match(&input.scope, &emb, 0.65)
                    .map(|(id, _)| id)
            });

            let new_id = self.next_id(&input.scope);
            let record = MemoryRecord {
                id: new_id.clone(),
                scope: input.scope,
                visibility: input.visibility,
                kind: MemoryKind::Correction,
                content: trimmed,
                content_sha256: normalized_hash,
                embedding: Some(emb.quantize()),
                confidence: 1.0,
                base_salience: 1.0,
                salience: 1.0,
                recall_count: 0,
                is_owner_correction: true,
                superseded_by: None,
                source_id: input.source_id,
                created_at_secs: input.now_secs,
                updated_at_secs: input.now_secs,
                last_recalled_at_secs: None,
                pruned: false,
            };

            if let Some(ref old_id) = target_id {
                if let Some(old) = self.records.get_mut(old_id) {
                    old.superseded_by = Some(new_id.clone());
                    old.updated_at_secs = input.now_secs;
                }
            }
            self.records.insert(new_id, record.clone());
            return StoreMemoryOutcome::Corrected {
                memory: record,
                superseded_id: target_id,
            };
        }

        if let Some((existing_id, sim)) =
            self.find_best_match(&input.scope, &emb, DEDUP_COSINE_THRESHOLD)
        {
            if let Some(existing) = self.records.get_mut(&existing_id) {
                existing.base_salience = (existing.base_salience + 0.05).min(1.0);
                existing.salience = existing.base_salience;
                existing.confidence = existing.confidence.max(input.confidence.clamp(0.0, 1.0));
                existing.updated_at_secs = input.now_secs;
            }
            return StoreMemoryOutcome::Deduplicated {
                existing_id,
                similarity: sim,
            };
        }

        let new_id = self.next_id(&input.scope);
        let init_salience = input.salience.clamp(0.05, 1.0);
        let record = MemoryRecord {
            id: new_id.clone(),
            scope: input.scope,
            visibility: input.visibility,
            kind: input.kind,
            content: trimmed,
            content_sha256: normalized_hash,
            embedding: Some(emb.quantize()),
            confidence: input.confidence.clamp(0.0, 1.0),
            base_salience: init_salience,
            salience: init_salience,
            recall_count: 0,
            is_owner_correction: false,
            superseded_by: None,
            source_id: input.source_id,
            created_at_secs: input.now_secs,
            updated_at_secs: input.now_secs,
            last_recalled_at_secs: None,
            pruned: false,
        };
        self.records.insert(new_id, record.clone());
        StoreMemoryOutcome::Created { memory: record }
    }

    pub fn insert_raw_for_consolidation(&mut self, record: MemoryRecord) {
        self.records.insert(record.id.clone(), record);
    }

    pub fn recall_reinforce(&mut self, memory_id: &str, now_secs: u64) -> Option<MemoryRecord> {
        let rec = self.records.get_mut(memory_id)?;
        if !rec.is_active() {
            return None;
        }
        rec.recall_count = rec.recall_count.saturating_add(1);
        rec.last_recalled_at_secs = Some(now_secs);
        rec.updated_at_secs = now_secs;
        rec.base_salience = (rec.base_salience + RECALL_SALIENCE_BOOST).min(1.0);
        rec.salience = rec.base_salience;
        rec.confidence = (rec.confidence + RECALL_CONFIDENCE_BOOST).min(1.0);
        Some(rec.clone())
    }

    pub fn query_memories(
        &mut self,
        viewer: &ViewerPrincipal,
        scope: &ScopeKey,
        query: &str,
        limit: usize,
        now_secs: u64,
        reinforce: bool,
    ) -> Result<Vec<MemoryHit>, ScopeError> {
        viewer.authorize(scope, VisibilityTier::Standard)?;
        let query_emb = embed_text_local(query);

        let mut scored: Vec<(String, f32, f32)> = self
            .records
            .values()
            .filter(|rec| {
                &rec.scope == scope
                    && rec.is_active()
                    && viewer.can_read_visibility(rec.visibility)
            })
            .map(|rec| {
                let cos = rec.quantized_embedding().rescore_cosine_f32(&query_emb);
                let usage = (1.0 + rec.recall_count as f32).ln() * 0.04;
                let score = cos * 0.78 + rec.salience * 0.18 + usage;
                (rec.id.clone(), score, cos)
            })
            .collect();

        scored.sort_by(|a, b| {
            b.1.total_cmp(&a.1)
                .then_with(|| a.0.cmp(&b.0))
        });
        scored.truncate(limit.max(1));

        let mut hits = Vec::with_capacity(scored.len());
        for (id, score, cos) in scored {
            let record = if reinforce {
                self.recall_reinforce(&id, now_secs)
            } else {
                self.records.get(&id).cloned()
            };
            if let Some(memory) = record {
                hits.push(MemoryHit {
                    memory,
                    score,
                    cosine_similarity: cos,
                });
            }
        }
        Ok(hits)
    }

    pub fn delete_memory(
        &mut self,
        viewer: &ViewerPrincipal,
        scope: &ScopeKey,
        memory_id: &str,
    ) -> Result<bool, ScopeError> {
        viewer.authorize(scope, VisibilityTier::Standard)?;
        let Some(rec) = self.records.get(memory_id) else {
            return Ok(false);
        };
        if &rec.scope != scope {
            return Err(ScopeError::AccessDenied(
                "memory belongs to a different scope".to_string(),
            ));
        }
        viewer.authorize(scope, rec.visibility)?;
        Ok(self.records.remove(memory_id).is_some())
    }

    pub fn withdraw_by_source(&mut self, scope: &ScopeKey, source_id: &SourceId, now_secs: u64) -> usize {
        let mut cascaded = 0usize;
        for rec in self.records.values_mut() {
            if &rec.scope == scope && rec.source_id.as_ref() == Some(source_id) && !rec.pruned {
                rec.pruned = true;
                rec.content.clear();
                rec.updated_at_secs = now_secs;
                cascaded += 1;
            }
        }
        cascaded
    }

    /// Idempotent consolidation: merge `> 0.90`, supersede contradictions in `0.75..=0.90`,
    /// apply 30-day `0.95` decay from last activity, and prune memories `< 0.10` salience.
    pub fn run_dreamcycle(&mut self, scope: &ScopeKey, now_secs: u64) -> DreamcycleReport {
        let active_ids: Vec<String> = self
            .records
            .values()
            .filter(|r| &r.scope == scope && r.is_active())
            .map(|r| r.id.clone())
            .collect();

        let mut merged_count = 0usize;
        let mut superseded_contradictions = 0usize;

        let embeddings: BTreeMap<String, Embedding768> = active_ids
            .iter()
            .filter_map(|id| {
                self.records
                    .get(id)
                    .map(|r| (id.clone(), r.quantized_embedding().dequantize()))
            })
            .collect();

        for i in 0..active_ids.len() {
            let id_a = &active_ids[i];
            if !self.records.get(id_a).is_some_and(MemoryRecord::is_active) {
                continue;
            }
            for id_b in active_ids.iter().skip(i + 1) {
                if !self.records.get(id_b).is_some_and(MemoryRecord::is_active) {
                    continue;
                }
                let (Some(emb_a), Some(emb_b)) = (embeddings.get(id_a), embeddings.get(id_b))
                else {
                    continue;
                };
                let sim = emb_a.cosine_similarity(emb_b);

                if sim > DREAMCYCLE_MERGE_COSINE {
                    let (winner_id, loser_id) = self.pick_merge_survivor(id_a, id_b);
                    let (loser_recalls, loser_salience) = {
                        let loser = &self.records[&loser_id];
                        (loser.recall_count, loser.base_salience)
                    };
                    if let Some(winner) = self.records.get_mut(&winner_id) {
                        winner.recall_count = winner.recall_count.saturating_add(loser_recalls);
                        winner.base_salience = winner.base_salience.max(loser_salience);
                        winner.updated_at_secs = now_secs;
                    }
                    if let Some(loser) = self.records.get_mut(&loser_id) {
                        loser.superseded_by = Some(winner_id.clone());
                        loser.updated_at_secs = now_secs;
                    }
                    merged_count += 1;
                    if loser_id == *id_a {
                        break;
                    }
                } else if (DREAMCYCLE_CONTRADICTION_MIN..=DREAMCYCLE_CONTRADICTION_MAX)
                    .contains(&sim)
                {
                    let contradicts = {
                        let a = &self.records[id_a];
                        let b = &self.records[id_b];
                        has_contradiction_signal(&a.content, &b.content)
                    };
                    if contradicts {
                        let (winner_id, loser_id) = self.pick_contradiction_winner(id_a, id_b);
                        if let Some(loser) = self.records.get_mut(&loser_id) {
                            loser.superseded_by = Some(winner_id.clone());
                            loser.updated_at_secs = now_secs;
                        }
                        superseded_contradictions += 1;
                        if loser_id == *id_a {
                            break;
                        }
                    }
                }
            }
        }

        let mut decayed_count = 0usize;
        let mut pruned_count = 0usize;

        for rec in self.records.values_mut() {
            if &rec.scope != scope || !rec.is_active() {
                continue;
            }
            let anchor = rec.last_recalled_at_secs.unwrap_or(rec.created_at_secs);
            let elapsed_secs = now_secs.saturating_sub(anchor);
            let periods = (elapsed_secs as f64) / (DECAY_PERIOD_SECS as f64);
            // Computing decay from `(base_salience, anchor)` makes repeated runs at `now_secs` idempotent.
            let decayed = ((rec.base_salience as f64)
                * (DECAY_FACTOR_PER_30D as f64).powf(periods)) as f32;
            if (decayed - rec.salience).abs() > 1e-6 {
                rec.salience = decayed;
                decayed_count += 1;
            }
            if !rec.is_owner_correction && rec.salience < PRUNE_SALIENCE_THRESHOLD {
                rec.pruned = true;
                rec.updated_at_secs = now_secs;
                pruned_count += 1;
            }
        }

        let active_remaining = self.active_count_for_scope(scope);
        DreamcycleReport {
            scope_key: scope.canonical_key(),
            merged_count,
            superseded_contradictions,
            decayed_count,
            pruned_count,
            active_remaining,
        }
    }

    fn find_best_match(
        &self,
        scope: &ScopeKey,
        query: &Embedding768,
        min_cosine: f32,
    ) -> Option<(String, f32)> {
        let mut best: Option<(String, f32)> = None;
        for rec in self.records.values() {
            if &rec.scope != scope || !rec.is_active() {
                continue;
            }
            let sim = rec.quantized_embedding().rescore_cosine_f32(query);
            if sim >= min_cosine && best.as_ref().is_none_or(|(_, s)| sim > *s) {
                best = Some((rec.id.clone(), sim));
            }
        }
        best
    }

    fn pick_merge_survivor(&self, id_a: &str, id_b: &str) -> (String, String) {
        let a = &self.records[id_a];
        let b = &self.records[id_b];
        let a_wins = (a.is_owner_correction, a.confidence.to_bits(), a.created_at_secs)
            >= (b.is_owner_correction, b.confidence.to_bits(), b.created_at_secs);
        if a_wins {
            (id_a.to_string(), id_b.to_string())
        } else {
            (id_b.to_string(), id_a.to_string())
        }
    }

    fn pick_contradiction_winner(&self, id_a: &str, id_b: &str) -> (String, String) {
        let a = &self.records[id_a];
        let b = &self.records[id_b];
        let a_wins = (a.is_owner_correction, a.created_at_secs, a.confidence.to_bits())
            >= (b.is_owner_correction, b.created_at_secs, b.confidence.to_bits());
        if a_wins {
            (id_a.to_string(), id_b.to_string())
        } else {
            (id_b.to_string(), id_a.to_string())
        }
    }

    fn next_id(&mut self, scope: &ScopeKey) -> String {
        self.seq += 1;
        format!("mem_{}_{}", scope.canonical_key().replace(':', "_"), self.seq)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scope::{UserId, ViewerRole, WorkspaceId};

    fn test_scope() -> ScopeKey {
        ScopeKey::workspace(WorkspaceId::new("ws_acme").unwrap())
    }

    fn test_viewer() -> ViewerPrincipal {
        ViewerPrincipal {
            user_id: UserId::new("usr_1").unwrap(),
            workspace_id: Some(WorkspaceId::new("ws_acme").unwrap()),
            role: ViewerRole::Admin,
            allow_admin_private: true,
        }
    }

    #[test]
    fn suppresses_assistant_recited_echoes_but_keeps_distinct_facts() {
        let turns = vec![
            "I recommend enabling connection pooling with max 32 connections in staging first."
                .to_string(),
        ];
        assert!(is_assistant_recited_echo(
            "I recommend enabling connection pooling with max 32 connections in staging first.",
            &turns
        ));
        assert!(!is_assistant_recited_echo(
            "Production deploys run every Wednesday at 14:00 UTC.",
            &turns
        ));

        let mut store = MemoryStore::new();
        let outcome = store.store_memory(StoreMemoryInput {
            scope: test_scope(),
            visibility: VisibilityTier::Standard,
            kind: MemoryKind::Fact,
            content: "I recommend enabling connection pooling with max 32 connections in staging first."
                .to_string(),
            confidence: 0.9,
            salience: 0.9,
            is_owner_correction: false,
            supersedes_id: None,
            source_id: None,
            recent_assistant_turns: turns,
            now_secs: 1_000,
        });
        assert!(matches!(outcome, StoreMemoryOutcome::SkippedEcho { .. }));
    }

    #[test]
    fn deduplicates_above_085_supports_owner_correction_and_recall_reinforcement() {
        let mut store = MemoryStore::new();
        let scope = test_scope();

        let first = store.store_memory(StoreMemoryInput {
            scope: scope.clone(),
            visibility: VisibilityTier::Standard,
            kind: MemoryKind::Decision,
            content: "Primary region for worker deployments is us-east-1 with automatic failover"
                .to_string(),
            confidence: 0.85,
            salience: 0.70,
            is_owner_correction: false,
            supersedes_id: None,
            source_id: None,
            recent_assistant_turns: vec![],
            now_secs: 1_000,
        });
        let first_id = match first {
            StoreMemoryOutcome::Created { memory } => memory.id,
            other => panic!("expected Created, got {other:?}"),
        };

        let dup = store.store_memory(StoreMemoryInput {
            scope: scope.clone(),
            visibility: VisibilityTier::Standard,
            kind: MemoryKind::Decision,
            content: "Primary region for worker deployments is us-east-1 with automatic failover!"
                .to_string(),
            confidence: 0.85,
            salience: 0.70,
            is_owner_correction: false,
            supersedes_id: None,
            source_id: None,
            recent_assistant_turns: vec![],
            now_secs: 1_100,
        });
        assert!(matches!(dup, StoreMemoryOutcome::Deduplicated { .. }));

        let reinforced = store.recall_reinforce(&first_id, 1_200).expect("reinforced");
        assert_eq!(reinforced.recall_count, 1);
        assert!(reinforced.salience > 0.75);

        let corrected = store.store_memory(StoreMemoryInput {
            scope: scope.clone(),
            visibility: VisibilityTier::Standard,
            kind: MemoryKind::Correction,
            content: "Primary region for worker deployments is eu-west-1 with automatic failover"
                .to_string(),
            confidence: 1.0,
            salience: 1.0,
            is_owner_correction: true,
            supersedes_id: Some(first_id.clone()),
            source_id: None,
            recent_assistant_turns: vec![],
            now_secs: 1_300,
        });
        assert!(matches!(
            corrected,
            StoreMemoryOutcome::Corrected {
                superseded_id: Some(ref old),
                ..
            } if old == &first_id
        ));
        assert!(store.get(&first_id).unwrap().superseded_by.is_some());

        let hits = store
            .query_memories(&test_viewer(), &scope, "worker deployments region", 5, 1_400, true)
            .expect("query");
        assert_eq!(hits.len(), 1);
        assert!(hits[0].memory.content.contains("eu-west-1"));
        assert_eq!(hits[0].memory.recall_count, 1);
    }

    #[test]
    fn dreamcycle_merges_supersedes_contradictions_decays_prunes_and_is_idempotent() {
        let mut store = MemoryStore::new();
        let scope = test_scope();

        // Construct controlled unit vectors for exact boundary verification:
        // v1 & v2 have cosine ~0.96 (>0.90 merge); v3 & v4 have cosine ~0.82 (0.75..0.90 contradiction).
        let mut raw_a = [0.0_f32; 768];
        raw_a[0] = 1.0;
        let emb_a = Embedding768::from_raw(&raw_a).unwrap();

        let mut raw_a_near = [0.0_f32; 768];
        raw_a_near[0] = 0.96;
        raw_a_near[1] = (1.0_f32 - 0.96 * 0.96).sqrt();
        let emb_a_near = Embedding768::from_raw(&raw_a_near).unwrap();

        let mut raw_c1 = [0.0_f32; 768];
        raw_c1[10] = 1.0;
        let emb_c1 = Embedding768::from_raw(&raw_c1).unwrap();

        let mut raw_c2 = [0.0_f32; 768];
        raw_c2[10] = 0.82;
        raw_c2[11] = (1.0_f32 - 0.82 * 0.82).sqrt();
        let emb_c2 = Embedding768::from_raw(&raw_c2).unwrap();

        let mut raw_old = [0.0_f32; 768];
        raw_old[50] = 1.0;
        let emb_old = Embedding768::from_raw(&raw_old).unwrap();

        let make_rec = |id: &str, content: &str, emb: Embedding768, sal: f32, ts: u64| MemoryRecord {
            id: id.to_string(),
            scope: scope.clone(),
            visibility: VisibilityTier::Standard,
            kind: MemoryKind::Fact,
            content: content.to_string(),
            content_sha256: sha256_hex(content.as_bytes()),
            embedding: Some(emb.quantize()),
            confidence: 0.8,
            base_salience: sal,
            salience: sal,
            recall_count: 1,
            is_owner_correction: false,
            superseded_by: None,
            source_id: None,
            created_at_secs: ts,
            updated_at_secs: ts,
            last_recalled_at_secs: None,
            pruned: false,
        };

        store.insert_raw_for_consolidation(make_rec("m1", "Cache TTL is 60s", emb_a, 0.8, 1_000));
        store.insert_raw_for_consolidation(make_rec(
            "m2",
            "Cache TTL is 60 seconds",
            emb_a_near,
            0.85,
            2_000,
        ));
        store.insert_raw_for_consolidation(make_rec(
            "m3",
            "Feature flag beta search is enabled",
            emb_c1,
            0.8,
            1_000,
        ));
        store.insert_raw_for_consolidation(make_rec(
            "m4",
            "Feature flag beta search is disabled",
            emb_c2,
            0.8,
            3_000,
        ));
        // Salience 0.11 decays below 0.10 after 90 days (3 * 30d: 0.11 * 0.95^3 = 0.0943 < 0.10).
        store.insert_raw_for_consolidation(make_rec(
            "m5",
            "Old low salience note",
            emb_old,
            0.11,
            1_000,
        ));

        let run_at = 1_000 + 90 * 86_400;
        let first = store.run_dreamcycle(&scope, run_at);
        assert_eq!(first.merged_count, 1);
        assert_eq!(first.superseded_contradictions, 1);
        assert_eq!(first.pruned_count, 1);
        assert_eq!(first.active_remaining, 2);
        assert!(store.get("m3").unwrap().superseded_by.as_deref() == Some("m4"));
        assert!(store.get("m5").unwrap().pruned);

        let second = store.run_dreamcycle(&scope, run_at);
        assert_eq!(second.merged_count, 0);
        assert_eq!(second.superseded_contradictions, 0);
        assert_eq!(second.decayed_count, 0);
        assert_eq!(second.pruned_count, 0);
        assert_eq!(second.active_remaining, first.active_remaining);
    }

    #[test]
    fn delete_enforces_scope_isolation_and_owner_correction_bypasses_echo_suppression() {
        let mut store = MemoryStore::new();
        let scope = test_scope();
        let other_scope = ScopeKey::workspace(WorkspaceId::new("ws_other").unwrap());

        let turns = vec!["The production database port is 5432 in every environment.".to_string()];
        let corrected = store.store_memory(StoreMemoryInput {
            scope: scope.clone(),
            visibility: VisibilityTier::Standard,
            kind: MemoryKind::Correction,
            content: "The production database port is 5432 in every environment.".to_string(),
            confidence: 1.0,
            salience: 1.0,
            is_owner_correction: true,
            supersedes_id: None,
            source_id: None,
            recent_assistant_turns: turns,
            now_secs: 500,
        });
        let id = match corrected {
            StoreMemoryOutcome::Corrected { memory, .. } => memory.id,
            other => panic!("expected Corrected, got {other:?}"),
        };

        let other_viewer = ViewerPrincipal {
            user_id: UserId::new("usr_other").unwrap(),
            workspace_id: Some(WorkspaceId::new("ws_other").unwrap()),
            role: ViewerRole::Admin,
            allow_admin_private: true,
        };
        assert!(store.delete_memory(&other_viewer, &other_scope, &id).is_err());
        assert_eq!(store.delete_memory(&test_viewer(), &scope, &id).unwrap(), true);
        assert_eq!(store.delete_memory(&test_viewer(), &scope, &id).unwrap(), false);
    }
}
