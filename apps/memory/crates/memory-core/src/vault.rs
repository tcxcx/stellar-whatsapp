#![forbid(unsafe_code)]

use crate::scope::{ConnectionId, UserId, WorkspaceId};
use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use hkdf::Hkdf;
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::collections::BTreeMap;
use std::fmt;
use worker_wasm_kit::{constant_time_eq, sha256_hex, DomainCsprng};
use zeroize::{Zeroize, Zeroizing};

pub const VAULT_HKDF_SALT: &[u8] = b"memory:vault:hkdf-salt:v1";
pub const AUDIT_GENESIS_HASH: &str =
    "0000000000000000000000000000000000000000000000000000000000000000";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VaultError {
    InvalidMasterKey(String),
    InvalidKeyVersion,
    EmptySecret,
    EncryptionFailed,
    DecryptionFailed,
    CredentialNotFound,
    CredentialRevoked,
    AadMismatch,
    AuditChainBroken { seq: u64, reason: String },
}

impl fmt::Display for VaultError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidMasterKey(msg) => write!(f, "invalid MEMORY_ENCRYPTION_KEY: {msg}"),
            Self::InvalidKeyVersion => write!(f, "key_version must be >= 1"),
            Self::EmptySecret => write!(f, "credential secret payload must not be empty"),
            Self::EncryptionFailed => write!(f, "AES-256-GCM encryption failed"),
            Self::DecryptionFailed => write!(f, "AES-256-GCM authentication or decryption failed"),
            Self::CredentialNotFound => write!(f, "credential not found"),
            Self::CredentialRevoked => write!(f, "credential has been revoked"),
            Self::AadMismatch => write!(f, "credential AAD does not match target workspace/connection"),
            Self::AuditChainBroken { seq, reason } => {
                write!(f, "credential audit chain broken at seq {seq}: {reason}")
            }
        }
    }
}

impl std::error::Error for VaultError {}

/// 32-byte master encryption key parsed from hex (`MEMORY_ENCRYPTION_KEY`), zeroized on drop.
pub struct MasterKey(Zeroizing<[u8; 32]>);

impl MasterKey {
    pub fn from_hex(raw_hex: &str) -> Result<Self, VaultError> {
        let trimmed = raw_hex.trim();
        let decoded = Zeroizing::new(
            hex::decode(trimmed)
                .map_err(|_| VaultError::InvalidMasterKey("must be valid hex".to_string()))?,
        );
        if decoded.len() != 32 {
            return Err(VaultError::InvalidMasterKey(format!(
                "expected 32 bytes (64 hex chars), got {} bytes",
                decoded.len()
            )));
        }
        if decoded.iter().all(|&b| b == 0) {
            return Err(VaultError::InvalidMasterKey(
                "all-zero master key is forbidden".to_string(),
            ));
        }
        let mut arr = Zeroizing::new([0u8; 32]);
        arr.copy_from_slice(&decoded);
        Ok(Self(arr))
    }

    pub fn derive_workspace_subkey(
        &self,
        workspace_id: &WorkspaceId,
        key_version: u32,
    ) -> Result<Zeroizing<[u8; 32]>, VaultError> {
        if key_version == 0 {
            return Err(VaultError::InvalidKeyVersion);
        }
        let hkdf = Hkdf::<Sha256>::new(Some(VAULT_HKDF_SALT), &self.0[..]);
        let info = format!(
            "memory:vault:subkey:v1|{}|{}",
            workspace_id.as_str(),
            key_version
        );
        let mut okm = Zeroizing::new([0u8; 32]);
        hkdf.expand(info.as_bytes(), &mut okm[..])
            .map_err(|_| VaultError::EncryptionFailed)?;
        Ok(okm)
    }
}

/// Injective AAD binding ciphertext strictly to `(workspace_id, connection_id, key_version)`.
///
/// `WorkspaceId` and `ConnectionId` reject `|` at construction, so no two distinct tuples collide.
pub fn build_injective_aad(
    workspace_id: &WorkspaceId,
    connection_id: &ConnectionId,
    key_version: u32,
) -> String {
    format!(
        "{}|{}|{}",
        workspace_id.as_str(),
        connection_id.as_str(),
        key_version
    )
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SealedCredentialBlob {
    pub key_version: u32,
    pub nonce_b64: String,
    pub ciphertext_b64: String,
    pub aad: String,
}

impl SealedCredentialBlob {
    fn wipe(&mut self) {
        self.nonce_b64.zeroize();
        self.ciphertext_b64.zeroize();
        self.aad.zeroize();
    }
}

pub fn seal_secret(
    master: &MasterKey,
    csprng: &mut DomainCsprng,
    workspace_id: &WorkspaceId,
    connection_id: &ConnectionId,
    key_version: u32,
    plaintext: &[u8],
) -> Result<SealedCredentialBlob, VaultError> {
    if plaintext.is_empty() {
        return Err(VaultError::EmptySecret);
    }
    let subkey = master.derive_workspace_subkey(workspace_id, key_version)?;
    let cipher = Aes256Gcm::new_from_slice(&subkey[..]).map_err(|_| VaultError::EncryptionFailed)?;
    let nonce_bytes = Zeroizing::new(csprng.next_bytes::<12>());
    let nonce = Nonce::from_slice(&nonce_bytes[..]);
    let aad = build_injective_aad(workspace_id, connection_id, key_version);

    let ciphertext = cipher
        .encrypt(
            nonce,
            Payload {
                msg: plaintext,
                aad: aad.as_bytes(),
            },
        )
        .map_err(|_| VaultError::EncryptionFailed)?;

    Ok(SealedCredentialBlob {
        key_version,
        nonce_b64: BASE64.encode(&nonce_bytes[..]),
        ciphertext_b64: BASE64.encode(&ciphertext),
        aad,
    })
}

pub fn unseal_secret(
    master: &MasterKey,
    workspace_id: &WorkspaceId,
    connection_id: &ConnectionId,
    blob: &SealedCredentialBlob,
) -> Result<Zeroizing<Vec<u8>>, VaultError> {
    let expected_aad = build_injective_aad(workspace_id, connection_id, blob.key_version);
    if !constant_time_eq(expected_aad.as_bytes(), blob.aad.as_bytes()) {
        return Err(VaultError::AadMismatch);
    }
    let subkey = master.derive_workspace_subkey(workspace_id, blob.key_version)?;
    let cipher = Aes256Gcm::new_from_slice(&subkey[..]).map_err(|_| VaultError::DecryptionFailed)?;

    let nonce_raw = BASE64
        .decode(blob.nonce_b64.as_bytes())
        .map_err(|_| VaultError::DecryptionFailed)?;
    if nonce_raw.len() != 12 {
        return Err(VaultError::DecryptionFailed);
    }
    let ciphertext = BASE64
        .decode(blob.ciphertext_b64.as_bytes())
        .map_err(|_| VaultError::DecryptionFailed)?;

    let plaintext = cipher
        .decrypt(
            Nonce::from_slice(&nonce_raw),
            Payload {
                msg: &ciphertext,
                aad: expected_aad.as_bytes(),
            },
        )
        .map_err(|_| VaultError::DecryptionFailed)?;
    Ok(Zeroizing::new(plaintext))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CredentialStatus {
    Active,
    Revoked,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CredentialMetadata {
    pub workspace_id: WorkspaceId,
    pub connection_id: ConnectionId,
    pub provider: String,
    pub label: String,
    pub scopes: Vec<String>,
    pub key_version: u32,
    pub status: CredentialStatus,
    pub created_at_secs: u64,
    pub updated_at_secs: u64,
    pub revoked_at_secs: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CredentialAuditEntry {
    pub seq: u64,
    pub event_id: String,
    pub workspace_id: WorkspaceId,
    pub connection_id: ConnectionId,
    pub actor_id: UserId,
    pub action: String,
    pub detail_json: String,
    pub prev_hash: String,
    pub entry_hash: String,
    pub created_at_secs: u64,
}

fn compute_audit_entry_hash(entry: &CredentialAuditEntry) -> String {
    let canonical = format!(
        "{}|{}|{}|{}|{}|{}|{}|{}|{}",
        entry.seq,
        entry.event_id,
        entry.workspace_id.as_str(),
        entry.connection_id.as_str(),
        entry.actor_id.as_str(),
        entry.action,
        entry.detail_json,
        entry.prev_hash,
        entry.created_at_secs
    );
    sha256_hex(canonical.as_bytes())
}

pub fn verify_audit_chain(entries: &[CredentialAuditEntry]) -> Result<(), VaultError> {
    let mut expected_prev = AUDIT_GENESIS_HASH.to_string();
    for (idx, entry) in entries.iter().enumerate() {
        let expected_seq = (idx as u64) + 1;
        if entry.seq != expected_seq {
            return Err(VaultError::AuditChainBroken {
                seq: entry.seq,
                reason: format!("expected seq {expected_seq}"),
            });
        }
        if !constant_time_eq(entry.prev_hash.as_bytes(), expected_prev.as_bytes()) {
            return Err(VaultError::AuditChainBroken {
                seq: entry.seq,
                reason: "prev_hash linkage mismatch".to_string(),
            });
        }
        let recomputed = compute_audit_entry_hash(entry);
        if !constant_time_eq(entry.entry_hash.as_bytes(), recomputed.as_bytes()) {
            return Err(VaultError::AuditChainBroken {
                seq: entry.seq,
                reason: "entry_hash digest mismatch".to_string(),
            });
        }
        expected_prev = entry.entry_hash.clone();
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SealCredentialInput {
    pub workspace_id: WorkspaceId,
    pub connection_id: ConnectionId,
    pub actor_id: UserId,
    pub provider: String,
    pub label: String,
    #[serde(default)]
    pub scopes: Vec<String>,
    #[serde(default = "default_key_version")]
    pub key_version: u32,
    pub secret_plaintext: String,
    pub now_secs: u64,
}

fn default_key_version() -> u32 {
    1
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VaultSnapshot {
    pub metadata: Vec<CredentialMetadata>,
    pub sealed_blobs: Vec<(WorkspaceId, ConnectionId, SealedCredentialBlob)>,
    pub audit_log: Vec<CredentialAuditEntry>,
}

#[derive(Debug, Default, Clone)]
pub struct VaultStore {
    metadata: BTreeMap<(WorkspaceId, ConnectionId), CredentialMetadata>,
    secrets: BTreeMap<(WorkspaceId, ConnectionId), SealedCredentialBlob>,
    audit_log: Vec<CredentialAuditEntry>,
}

impl VaultStore {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn export_snapshot(&self) -> VaultSnapshot {
        VaultSnapshot {
            metadata: self.metadata.values().cloned().collect(),
            sealed_blobs: self
                .secrets
                .iter()
                .map(|((ws, conn), blob)| (ws.clone(), conn.clone(), blob.clone()))
                .collect(),
            audit_log: self.audit_log.clone(),
        }
    }

    pub fn restore_snapshot(&mut self, snap: VaultSnapshot) -> Result<(), VaultError> {
        verify_audit_chain(&snap.audit_log)?;
        self.metadata.clear();
        self.secrets.clear();
        for meta in snap.metadata {
            self.metadata
                .insert((meta.workspace_id.clone(), meta.connection_id.clone()), meta);
        }
        for (ws, conn, blob) in snap.sealed_blobs {
            self.secrets.insert((ws, conn), blob);
        }
        self.audit_log = snap.audit_log;
        Ok(())
    }

    pub fn seal_credential(
        &mut self,
        master: &MasterKey,
        csprng: &mut DomainCsprng,
        input: SealCredentialInput,
    ) -> Result<(CredentialMetadata, CredentialAuditEntry), VaultError> {
        let secret_buf = Zeroizing::new(input.secret_plaintext.into_bytes());
        let blob = seal_secret(
            master,
            csprng,
            &input.workspace_id,
            &input.connection_id,
            input.key_version,
            &secret_buf[..],
        )?;
        let key = (input.workspace_id.clone(), input.connection_id.clone());
        let created_at = self
            .metadata
            .get(&key)
            .map(|m| m.created_at_secs)
            .unwrap_or(input.now_secs);

        let meta = CredentialMetadata {
            workspace_id: input.workspace_id.clone(),
            connection_id: input.connection_id.clone(),
            provider: input.provider,
            label: input.label,
            scopes: input.scopes,
            key_version: input.key_version,
            status: CredentialStatus::Active,
            created_at_secs: created_at,
            updated_at_secs: input.now_secs,
            revoked_at_secs: None,
        };
        self.metadata.insert(key.clone(), meta.clone());
        if let Some(mut old_blob) = self.secrets.insert(key, blob) {
            old_blob.wipe();
        }

        let detail = format!("{{\"key_version\":{}}}", input.key_version);
        let audit = self.append_audit(
            &input.workspace_id,
            &input.connection_id,
            &input.actor_id,
            "seal",
            &detail,
            input.now_secs,
        );
        Ok((meta, audit))
    }

    pub fn get_metadata(
        &self,
        workspace_id: &WorkspaceId,
        connection_id: &ConnectionId,
    ) -> Option<&CredentialMetadata> {
        self.metadata
            .get(&(workspace_id.clone(), connection_id.clone()))
    }

    pub fn list_metadata_for_workspace(&self, workspace_id: &WorkspaceId) -> Vec<CredentialMetadata> {
        self.metadata
            .values()
            .filter(|m| &m.workspace_id == workspace_id)
            .cloned()
            .collect()
    }

    pub fn unseal_credential(
        &mut self,
        master: &MasterKey,
        workspace_id: &WorkspaceId,
        connection_id: &ConnectionId,
        actor_id: &UserId,
        now_secs: u64,
    ) -> Result<Zeroizing<Vec<u8>>, VaultError> {
        let key = (workspace_id.clone(), connection_id.clone());
        let meta = self
            .metadata
            .get(&key)
            .ok_or(VaultError::CredentialNotFound)?;
        if meta.status == CredentialStatus::Revoked {
            return Err(VaultError::CredentialRevoked);
        }
        let blob = self
            .secrets
            .get(&key)
            .ok_or(VaultError::CredentialNotFound)?
            .clone();
        let plaintext = unseal_secret(master, workspace_id, connection_id, &blob)?;
        self.append_audit(
            workspace_id,
            connection_id,
            actor_id,
            "unseal",
            "{}",
            now_secs,
        );
        Ok(plaintext)
    }

    pub fn revoke_credential(
        &mut self,
        workspace_id: &WorkspaceId,
        connection_id: &ConnectionId,
        actor_id: &UserId,
        reason: &str,
        now_secs: u64,
    ) -> Result<(CredentialMetadata, CredentialAuditEntry), VaultError> {
        let key = (workspace_id.clone(), connection_id.clone());
        let Some(meta) = self.metadata.get_mut(&key) else {
            return Err(VaultError::CredentialNotFound);
        };
        if let Some(mut blob) = self.secrets.remove(&key) {
            blob.wipe();
        }
        meta.status = CredentialStatus::Revoked;
        meta.updated_at_secs = now_secs;
        meta.revoked_at_secs = Some(now_secs);
        let updated = meta.clone();

        let detail = serde_json::json!({ "reason": reason, "wiped": true }).to_string();
        let audit = self.append_audit(
            workspace_id,
            connection_id,
            actor_id,
            "revoke",
            &detail,
            now_secs,
        );
        Ok((updated, audit))
    }

    pub fn has_sealed_blob(&self, workspace_id: &WorkspaceId, connection_id: &ConnectionId) -> bool {
        self.secrets
            .contains_key(&(workspace_id.clone(), connection_id.clone()))
    }

    pub fn audit_log(&self) -> &[CredentialAuditEntry] {
        &self.audit_log
    }

    pub fn verify_audit_log(&self) -> Result<(), VaultError> {
        verify_audit_chain(&self.audit_log)
    }

    fn append_audit(
        &mut self,
        workspace_id: &WorkspaceId,
        connection_id: &ConnectionId,
        actor_id: &UserId,
        action: &str,
        detail_json: &str,
        now_secs: u64,
    ) -> CredentialAuditEntry {
        let seq = (self.audit_log.len() as u64) + 1;
        let prev_hash = self
            .audit_log
            .last()
            .map(|e| e.entry_hash.clone())
            .unwrap_or_else(|| AUDIT_GENESIS_HASH.to_string());
        let mut entry = CredentialAuditEntry {
            seq,
            event_id: format!("evt_vault_{seq}"),
            workspace_id: workspace_id.clone(),
            connection_id: connection_id.clone(),
            actor_id: actor_id.clone(),
            action: action.to_string(),
            detail_json: detail_json.to_string(),
            prev_hash,
            entry_hash: String::new(),
            created_at_secs: now_secs,
        };
        entry.entry_hash = compute_audit_entry_hash(&entry);
        self.audit_log.push(entry.clone());
        entry
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TEST_MASTER_HEX: &str =
        "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";

    #[test]
    fn hkdf_aes_gcm_seal_unseal_cross_workspace_rejection_revocation_and_audit_chain() {
        let master = MasterKey::from_hex(TEST_MASTER_HEX).expect("master key");
        let mut rng = DomainCsprng::from_host_entropy(&[0x55u8; 32], b"vault:test").unwrap();

        let ws_a = WorkspaceId::new("ws_alpha").unwrap();
        let ws_b = WorkspaceId::new("ws_beta").unwrap();
        let conn = ConnectionId::new("conn_crm_1").unwrap();
        let actor = UserId::new("usr_owner").unwrap();

        let sub_a_v1 = master.derive_workspace_subkey(&ws_a, 1).unwrap();
        let sub_a_v2 = master.derive_workspace_subkey(&ws_a, 2).unwrap();
        let sub_b_v1 = master.derive_workspace_subkey(&ws_b, 1).unwrap();
        assert_ne!(&sub_a_v1[..], &sub_a_v2[..]);
        assert_ne!(&sub_a_v1[..], &sub_b_v1[..]);

        let blob = seal_secret(&master, &mut rng, &ws_a, &conn, 1, b"top-secret-token").unwrap();
        assert_eq!(blob.aad, "ws_alpha|conn_crm_1|1");
        let plain = unseal_secret(&master, &ws_a, &conn, &blob).unwrap();
        assert_eq!(&plain[..], b"top-secret-token");

        // Cross-workspace decryption must fail AAD + subkey check.
        assert!(unseal_secret(&master, &ws_b, &conn, &blob).is_err());

        let mut vault = VaultStore::new();
        let (meta, _) = vault
            .seal_credential(
                &master,
                &mut rng,
                SealCredentialInput {
                    workspace_id: ws_a.clone(),
                    connection_id: conn.clone(),
                    actor_id: actor.clone(),
                    provider: "crm".into(),
                    label: "Primary CRM".into(),
                    scopes: vec!["contacts:read".into()],
                    key_version: 1,
                    secret_plaintext: "oauth_refresh_secret_value".into(),
                    now_secs: 1_000,
                },
            )
            .expect("seal");
        assert_eq!(meta.status, CredentialStatus::Active);
        assert!(vault.has_sealed_blob(&ws_a, &conn));

        let unsealed = vault
            .unseal_credential(&master, &ws_a, &conn, &actor, 1_100)
            .expect("unseal");
        assert_eq!(&unsealed[..], b"oauth_refresh_secret_value");

        let (revoked_meta, _) = vault
            .revoke_credential(&ws_a, &conn, &actor, "rotated", 1_200)
            .expect("revoke");
        assert_eq!(revoked_meta.status, CredentialStatus::Revoked);
        assert!(!vault.has_sealed_blob(&ws_a, &conn));
        assert_eq!(
            vault.unseal_credential(&master, &ws_a, &conn, &actor, 1_300),
            Err(VaultError::CredentialRevoked)
        );

        assert!(vault.verify_audit_log().is_ok());
        assert_eq!(vault.audit_log().len(), 3);

        // Tampering any audit log entry must break SHA-256 chain verification.
        let mut tampered = vault.audit_log().to_vec();
        tampered[1].action = "tampered".to_string();
        assert!(matches!(
            verify_audit_chain(&tampered),
            Err(VaultError::AuditChainBroken { seq: 2, .. })
        ));
    }

    #[test]
    fn rejects_invalid_master_keys_and_tampered_ciphertext() {
        assert!(MasterKey::from_hex("not-hex").is_err());
        assert!(MasterKey::from_hex("00112233").is_err());
        assert!(MasterKey::from_hex(&"00".repeat(32)).is_err());

        let master = MasterKey::from_hex(TEST_MASTER_HEX).unwrap();
        let mut rng = DomainCsprng::from_host_entropy(&[0x33u8; 32], b"vault:tamper").unwrap();
        let ws = WorkspaceId::new("ws_sec").unwrap();
        let conn = ConnectionId::new("conn_1").unwrap();

        let mut blob = seal_secret(&master, &mut rng, &ws, &conn, 1, b"api-secret").unwrap();
        let mut raw_ct = BASE64.decode(&blob.ciphertext_b64).unwrap();
        raw_ct[0] ^= 0xff;
        blob.ciphertext_b64 = BASE64.encode(raw_ct);
        assert_eq!(
            unseal_secret(&master, &ws, &conn, &blob),
            Err(VaultError::DecryptionFailed)
        );
    }
}
