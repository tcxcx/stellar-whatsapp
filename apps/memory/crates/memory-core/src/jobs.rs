#![forbid(unsafe_code)]

use crate::scope::ScopeKey;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JobKind {
    MemoryIngestion,
    KgIngestion,
    ProviderSync,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct JobCheckpoint {
    pub phase: String,
    pub cursor: usize,
    pub total_items: usize,
    pub processed_items: usize,
    pub attempt_count: u32,
    pub max_attempts: u32,
    pub last_updated_secs: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum JobStepOutcome {
    Completed {
        items_processed: usize,
        checkpoint: JobCheckpoint,
    },
    YieldNextStep {
        next_cursor: usize,
        items_processed: usize,
        checkpoint: JobCheckpoint,
    },
    RateLimited {
        retry_after_secs: u64,
        checkpoint: JobCheckpoint,
    },
    RetryableError {
        attempt: u32,
        max_attempts: u32,
        backoff_secs: u64,
        error: String,
        checkpoint: JobCheckpoint,
    },
    DeadLetter {
        attempts: u32,
        reason: String,
        checkpoint: JobCheckpoint,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum StepSignal {
    Ok,
    RateLimited { retry_after_secs: u64 },
    TransientFailure,
}

impl Default for StepSignal {
    fn default() -> Self {
        Self::Ok
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AdvanceJobInput {
    pub job_id: String,
    pub scope: ScopeKey,
    pub kind: JobKind,
    #[serde(default = "default_total_items")]
    pub total_items: usize,
    #[serde(default = "default_batch_size")]
    pub batch_size: usize,
    #[serde(default = "default_max_attempts")]
    pub max_attempts: u32,
    #[serde(default)]
    pub signal: StepSignal,
    #[serde(default)]
    pub error_message: Option<String>,
    pub now_secs: u64,
}

fn default_total_items() -> usize {
    10
}

fn default_batch_size() -> usize {
    5
}

fn default_max_attempts() -> u32 {
    3
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JobRecordSnapshot {
    pub job_id: String,
    pub scope: ScopeKey,
    pub kind: JobKind,
    pub checkpoint: JobCheckpoint,
    pub terminal: Option<JobStepOutcome>,
}

#[derive(Debug, Clone)]
struct JobState {
    scope: ScopeKey,
    kind: JobKind,
    checkpoint: JobCheckpoint,
    terminal: Option<JobStepOutcome>,
}

#[derive(Debug, Default, Clone)]
pub struct JobSequenceEngine {
    jobs: BTreeMap<String, JobState>,
}

impl JobSequenceEngine {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn export_state(&self) -> Vec<JobRecordSnapshot> {
        self.jobs
            .iter()
            .map(|(job_id, st)| JobRecordSnapshot {
                job_id: job_id.clone(),
                scope: st.scope.clone(),
                kind: st.kind,
                checkpoint: st.checkpoint.clone(),
                terminal: st.terminal.clone(),
            })
            .collect()
    }

    pub fn restore_state(&mut self, records: Vec<JobRecordSnapshot>) {
        self.jobs.clear();
        for rec in records {
            self.jobs.insert(
                rec.job_id,
                JobState {
                    scope: rec.scope,
                    kind: rec.kind,
                    checkpoint: rec.checkpoint,
                    terminal: rec.terminal,
                },
            );
        }
    }

    pub fn active_count_for_scope(&self, scope: &ScopeKey) -> usize {
        self.jobs
            .values()
            .filter(|j| &j.scope == scope && j.terminal.is_none())
            .count()
    }

    pub fn total_count_for_scope(&self, scope: &ScopeKey) -> usize {
        self.jobs.values().filter(|j| &j.scope == scope).count()
    }

    pub fn advance(&mut self, input: AdvanceJobInput) -> JobStepOutcome {
        let initial_phase = match input.kind {
            JobKind::MemoryIngestion => "extract_memories",
            JobKind::KgIngestion => "extract_entities_and_edges",
            JobKind::ProviderSync => "sync_connector_pages",
        };
        let state = self
            .jobs
            .entry(input.job_id.clone())
            .or_insert_with(|| JobState {
                scope: input.scope.clone(),
                kind: input.kind,
                checkpoint: JobCheckpoint {
                    phase: initial_phase.to_string(),
                    cursor: 0,
                    total_items: input.total_items,
                    processed_items: 0,
                    attempt_count: 0,
                    max_attempts: input.max_attempts.max(1),
                    last_updated_secs: input.now_secs,
                },
                terminal: None,
            });

        if let Some(done) = &state.terminal {
            return done.clone();
        }

        state.checkpoint.last_updated_secs = input.now_secs;

        match input.signal {
            StepSignal::RateLimited { retry_after_secs } => JobStepOutcome::RateLimited {
                retry_after_secs: retry_after_secs.max(1),
                checkpoint: state.checkpoint.clone(),
            },
            StepSignal::TransientFailure => {
                state.checkpoint.attempt_count = state.checkpoint.attempt_count.saturating_add(1);
                let reason = input
                    .error_message
                    .unwrap_or_else(|| "transient downstream failure".to_string());
                if state.checkpoint.attempt_count >= state.checkpoint.max_attempts {
                    let outcome = JobStepOutcome::DeadLetter {
                        attempts: state.checkpoint.attempt_count,
                        reason,
                        checkpoint: state.checkpoint.clone(),
                    };
                    state.terminal = Some(outcome.clone());
                    outcome
                } else {
                    let shift = (state.checkpoint.attempt_count - 1).min(8);
                    let backoff_secs = (5u64).saturating_mul(1u64 << shift).min(600);
                    JobStepOutcome::RetryableError {
                        attempt: state.checkpoint.attempt_count,
                        max_attempts: state.checkpoint.max_attempts,
                        backoff_secs,
                        error: reason,
                        checkpoint: state.checkpoint.clone(),
                    }
                }
            }
            StepSignal::Ok => {
                let batch = input.batch_size.max(1);
                let remaining = state
                    .checkpoint
                    .total_items
                    .saturating_sub(state.checkpoint.cursor);
                let step_items = remaining.min(batch);
                state.checkpoint.cursor += step_items;
                state.checkpoint.processed_items += step_items;
                state.checkpoint.attempt_count = 0;

                if state.checkpoint.cursor >= state.checkpoint.total_items {
                    state.checkpoint.phase = format!("{}_done", kind_label(state.kind));
                    let outcome = JobStepOutcome::Completed {
                        items_processed: state.checkpoint.processed_items,
                        checkpoint: state.checkpoint.clone(),
                    };
                    state.terminal = Some(outcome.clone());
                    outcome
                } else {
                    JobStepOutcome::YieldNextStep {
                        next_cursor: state.checkpoint.cursor,
                        items_processed: step_items,
                        checkpoint: state.checkpoint.clone(),
                    }
                }
            }
        }
    }
}

fn kind_label(kind: JobKind) -> &'static str {
    match kind {
        JobKind::MemoryIngestion => "memory_ingestion",
        JobKind::KgIngestion => "kg_ingestion",
        JobKind::ProviderSync => "provider_sync",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scope::WorkspaceId;

    #[test]
    fn resumable_job_covers_yield_rate_limit_retry_complete_and_dead_letter() {
        let scope = ScopeKey::workspace(WorkspaceId::new("ws_jobs").unwrap());
        let mut engine = JobSequenceEngine::new();

        let s1 = engine.advance(AdvanceJobInput {
            job_id: "job_sync_1".into(),
            scope: scope.clone(),
            kind: JobKind::ProviderSync,
            total_items: 10,
            batch_size: 4,
            max_attempts: 3,
            signal: StepSignal::Ok,
            error_message: None,
            now_secs: 100,
        });
        assert!(matches!(
            s1,
            JobStepOutcome::YieldNextStep {
                next_cursor: 4,
                items_processed: 4,
                ..
            }
        ));

        let s2 = engine.advance(AdvanceJobInput {
            job_id: "job_sync_1".into(),
            scope: scope.clone(),
            kind: JobKind::ProviderSync,
            total_items: 10,
            batch_size: 4,
            max_attempts: 3,
            signal: StepSignal::RateLimited {
                retry_after_secs: 30,
            },
            error_message: None,
            now_secs: 105,
        });
        assert!(matches!(
            s2,
            JobStepOutcome::RateLimited {
                retry_after_secs: 30,
                ..
            }
        ));

        let s3 = engine.advance(AdvanceJobInput {
            job_id: "job_sync_1".into(),
            scope: scope.clone(),
            kind: JobKind::ProviderSync,
            total_items: 10,
            batch_size: 6,
            max_attempts: 3,
            signal: StepSignal::Ok,
            error_message: None,
            now_secs: 140,
        });
        assert!(matches!(
            s3,
            JobStepOutcome::Completed {
                items_processed: 10,
                ..
            }
        ));
        // Re-advancing a completed job is idempotent.
        let s4 = engine.advance(AdvanceJobInput {
            job_id: "job_sync_1".into(),
            scope: scope.clone(),
            kind: JobKind::ProviderSync,
            total_items: 10,
            batch_size: 6,
            max_attempts: 3,
            signal: StepSignal::Ok,
            error_message: None,
            now_secs: 150,
        });
        assert_eq!(s3, s4);

        let r1 = engine.advance(AdvanceJobInput {
            job_id: "job_kg_fail".into(),
            scope: scope.clone(),
            kind: JobKind::KgIngestion,
            total_items: 5,
            batch_size: 2,
            max_attempts: 2,
            signal: StepSignal::TransientFailure,
            error_message: Some("upstream timeout".into()),
            now_secs: 200,
        });
        assert!(matches!(
            r1,
            JobStepOutcome::RetryableError {
                attempt: 1,
                max_attempts: 2,
                ..
            }
        ));

        let r2 = engine.advance(AdvanceJobInput {
            job_id: "job_kg_fail".into(),
            scope,
            kind: JobKind::KgIngestion,
            total_items: 5,
            batch_size: 2,
            max_attempts: 2,
            signal: StepSignal::TransientFailure,
            error_message: Some("upstream timeout".into()),
            now_secs: 210,
        });
        assert!(matches!(r2, JobStepOutcome::DeadLetter { attempts: 2, .. }));
    }
}
