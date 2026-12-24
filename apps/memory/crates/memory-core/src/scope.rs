#![forbid(unsafe_code)]

use serde::{Deserialize, Serialize};
use std::fmt;

pub const MAX_IDENTIFIER_LEN: usize = 128;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScopeError {
    EmptyIdentifier(&'static str),
    IdentifierTooLong { kind: &'static str, len: usize, max: usize },
    InvalidIdentifierChars { kind: &'static str, value: String },
    InvalidCanonicalScope(String),
    AccessDenied(String),
}

impl fmt::Display for ScopeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::EmptyIdentifier(kind) => write!(f, "{kind} must not be empty"),
            Self::IdentifierTooLong { kind, len, max } => {
                write!(f, "{kind} length {len} exceeds maximum {max}")
            }
            Self::InvalidIdentifierChars { kind, value } => {
                write!(f, "{kind} contains invalid characters: '{value}'")
            }
            Self::InvalidCanonicalScope(raw) => write!(f, "invalid canonical scope key: '{raw}'"),
            Self::AccessDenied(reason) => write!(f, "scope access denied: {reason}"),
        }
    }
}

impl std::error::Error for ScopeError {}

fn validate_identifier(kind: &'static str, raw: &str) -> Result<String, ScopeError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(ScopeError::EmptyIdentifier(kind));
    }
    if trimmed.len() > MAX_IDENTIFIER_LEN {
        return Err(ScopeError::IdentifierTooLong {
            kind,
            len: trimmed.len(),
            max: MAX_IDENTIFIER_LEN,
        });
    }
    // Forbidding `|` guarantees vault AAD (`workspace_id|connection_id|key_version`) is injective.
    let valid = trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b':'));
    if !valid {
        return Err(ScopeError::InvalidIdentifierChars {
            kind,
            value: raw.to_string(),
        });
    }
    Ok(trimmed.to_string())
}

macro_rules! branded_id {
    ($name:ident, $label:literal) => {
        #[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
        #[serde(try_from = "String", into = "String")]
        pub struct $name(String);

        impl $name {
            pub fn new(raw: impl AsRef<str>) -> Result<Self, ScopeError> {
                validate_identifier($label, raw.as_ref()).map(Self)
            }

            pub fn as_str(&self) -> &str {
                &self.0
            }
        }

        impl TryFrom<String> for $name {
            type Error = ScopeError;

            fn try_from(value: String) -> Result<Self, Self::Error> {
                Self::new(value)
            }
        }

        impl From<$name> for String {
            fn from(value: $name) -> Self {
                value.0
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(&self.0)
            }
        }
    };
}

branded_id!(WorkspaceId, "workspace_id");
branded_id!(UserId, "user_id");
branded_id!(ConnectionId, "connection_id");
branded_id!(SourceId, "source_id");

/// Constructive isolation boundary: every record belongs to Workspace XOR Personal.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ScopeKey {
    Workspace { workspace_id: WorkspaceId },
    Personal { user_id: UserId },
}

impl ScopeKey {
    pub fn workspace(workspace_id: WorkspaceId) -> Self {
        Self::Workspace { workspace_id }
    }

    pub fn personal(user_id: UserId) -> Self {
        Self::Personal { user_id }
    }

    pub fn canonical_key(&self) -> String {
        match self {
            Self::Workspace { workspace_id } => format!("ws:{}", workspace_id.as_str()),
            Self::Personal { user_id } => format!("usr:{}", user_id.as_str()),
        }
    }

    pub fn parse_canonical(raw: &str) -> Result<Self, ScopeError> {
        if let Some(ws) = raw.strip_prefix("ws:") {
            Ok(Self::Workspace {
                workspace_id: WorkspaceId::new(ws)?,
            })
        } else if let Some(usr) = raw.strip_prefix("usr:") {
            Ok(Self::Personal {
                user_id: UserId::new(usr)?,
            })
        } else {
            Err(ScopeError::InvalidCanonicalScope(raw.to_string()))
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VisibilityTier {
    Standard,
    AdminPrivate,
}

impl Default for VisibilityTier {
    fn default() -> Self {
        Self::Standard
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ViewerRole {
    Member,
    Admin,
    Owner,
}

impl Default for ViewerRole {
    fn default() -> Self {
        Self::Member
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ViewerPrincipal {
    pub user_id: UserId,
    #[serde(default)]
    pub workspace_id: Option<WorkspaceId>,
    #[serde(default)]
    pub role: ViewerRole,
    #[serde(default)]
    pub allow_admin_private: bool,
}

impl ViewerPrincipal {
    pub fn can_read_scope(&self, scope: &ScopeKey) -> bool {
        match scope {
            ScopeKey::Personal { user_id } => &self.user_id == user_id,
            ScopeKey::Workspace { workspace_id } => {
                self.workspace_id.as_ref() == Some(workspace_id)
            }
        }
    }

    pub fn can_read_visibility(&self, tier: VisibilityTier) -> bool {
        match tier {
            VisibilityTier::Standard => true,
            VisibilityTier::AdminPrivate => {
                self.allow_admin_private
                    && matches!(self.role, ViewerRole::Admin | ViewerRole::Owner)
            }
        }
    }

    pub fn authorize(&self, scope: &ScopeKey, tier: VisibilityTier) -> Result<(), ScopeError> {
        if !self.can_read_scope(scope) {
            return Err(ScopeError::AccessDenied(format!(
                "principal '{}' cannot access scope '{}'",
                self.user_id,
                scope.canonical_key()
            )));
        }
        if !self.can_read_visibility(tier) {
            return Err(ScopeError::AccessDenied(
                "principal lacks admin_private clearance".to_string(),
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RedactionMode {
    Strict,
    MaskSensitive,
    None,
}

impl Default for RedactionMode {
    fn default() -> Self {
        Self::MaskSensitive
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum RedactionDecision {
    Allow,
    Redact { reason: String },
    Deny { reason: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RedactionPolicy {
    #[serde(default)]
    pub mode: RedactionMode,
    #[serde(default = "default_mask_emails")]
    pub mask_emails: bool,
    #[serde(default = "default_mask_secrets")]
    pub mask_secrets: bool,
}

fn default_mask_emails() -> bool {
    true
}

fn default_mask_secrets() -> bool {
    true
}

impl Default for RedactionPolicy {
    fn default() -> Self {
        Self {
            mode: RedactionMode::MaskSensitive,
            mask_emails: true,
            mask_secrets: true,
        }
    }
}

impl RedactionPolicy {
    pub fn evaluate(
        &self,
        viewer: &ViewerPrincipal,
        scope: &ScopeKey,
        tier: VisibilityTier,
        contains_sensitive: bool,
    ) -> RedactionDecision {
        if !viewer.can_read_scope(scope) {
            return RedactionDecision::Deny {
                reason: "cross-scope access denied".to_string(),
            };
        }
        if !viewer.can_read_visibility(tier) {
            return RedactionDecision::Deny {
                reason: "admin_private visibility denied".to_string(),
            };
        }
        match self.mode {
            RedactionMode::None => RedactionDecision::Allow,
            RedactionMode::Strict if contains_sensitive => RedactionDecision::Deny {
                reason: "strict redaction policy blocks sensitive content".to_string(),
            },
            RedactionMode::MaskSensitive if contains_sensitive => RedactionDecision::Redact {
                reason: "masking sensitive tokens for standard viewer".to_string(),
            },
            _ => RedactionDecision::Allow,
        }
    }

    pub fn apply(&self, text: &str) -> String {
        if self.mode == RedactionMode::None {
            return text.to_string();
        }
        let mut out = Vec::new();
        for token in text.split_inclusive(|c: char| c.is_whitespace()) {
            let trimmed = token.trim_end();
            let suffix = &token[trimmed.len()..];
            let cleaned = trimmed.trim_matches(|c: char| matches!(c, ',' | ';' | ')' | '(' | '"' | '\''));

            let replaced = if self.mask_secrets && looks_like_secret_token(cleaned) {
                Some("[REDACTED_SECRET]")
            } else if self.mask_emails && looks_like_email(cleaned) {
                Some("[REDACTED_EMAIL]")
            } else {
                None
            };

            if let Some(mask) = replaced {
                out.push(format!("{mask}{suffix}"));
            } else {
                out.push(token.to_string());
            }
        }
        out.concat()
    }
}

fn looks_like_email(token: &str) -> bool {
    let mut parts = token.split('@');
    match (parts.next(), parts.next(), parts.next()) {
        (Some(local), Some(domain), None) => {
            !local.is_empty()
                && domain.contains('.')
                && !domain.starts_with('.')
                && !domain.ends_with('.')
        }
        _ => false,
    }
}

fn looks_like_secret_token(token: &str) -> bool {
    let lower = token.to_ascii_lowercase();
    let has_secret_prefix = lower.starts_with("sk-")
        || lower.starts_with("sk_")
        || lower.starts_with("pk_live_")
        || lower.starts_with("ghp_")
        || lower.starts_with("xoxb-")
        || lower.starts_with("xoxp-");
    if has_secret_prefix && token.len() >= 12 {
        return true;
    }
    token.len() >= 32
        && token.bytes().all(|b| b.is_ascii_hexdigit())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn branded_identifiers_enforce_injective_charset() {
        assert!(WorkspaceId::new("ws_alpha-01").is_ok());
        assert!(UserId::new("usr:42").is_ok());
        assert!(ConnectionId::new("conn_slack.1").is_ok());
        assert!(SourceId::new("src_github_9").is_ok());

        assert!(matches!(WorkspaceId::new(""), Err(ScopeError::EmptyIdentifier(_))));
        assert!(matches!(
            WorkspaceId::new("ws|injected"),
            Err(ScopeError::InvalidIdentifierChars { .. })
        ));
        assert!(matches!(
            ConnectionId::new("conn with space"),
            Err(ScopeError::InvalidIdentifierChars { .. })
        ));
        let too_long = "a".repeat(MAX_IDENTIFIER_LEN + 1);
        assert!(matches!(
            SourceId::new(too_long),
            Err(ScopeError::IdentifierTooLong { .. })
        ));
    }

    #[test]
    fn scope_key_enforces_workspace_xor_personal_and_visibility_isolation() {
        let ws_scope = ScopeKey::workspace(WorkspaceId::new("ws_1").unwrap());
        let personal_scope = ScopeKey::personal(UserId::new("user_1").unwrap());
        assert_eq!(ws_scope.canonical_key(), "ws:ws_1");
        assert_eq!(personal_scope.canonical_key(), "usr:user_1");
        assert_eq!(ScopeKey::parse_canonical("ws:ws_1").unwrap(), ws_scope);
        assert_eq!(ScopeKey::parse_canonical("usr:user_1").unwrap(), personal_scope);

        let member = ViewerPrincipal {
            user_id: UserId::new("user_1").unwrap(),
            workspace_id: Some(WorkspaceId::new("ws_1").unwrap()),
            role: ViewerRole::Member,
            allow_admin_private: true,
        };
        assert!(member.authorize(&ws_scope, VisibilityTier::Standard).is_ok());
        assert!(member.authorize(&personal_scope, VisibilityTier::Standard).is_ok());
        assert!(member.authorize(&ws_scope, VisibilityTier::AdminPrivate).is_err());

        let admin = ViewerPrincipal {
            user_id: UserId::new("admin_1").unwrap(),
            workspace_id: Some(WorkspaceId::new("ws_1").unwrap()),
            role: ViewerRole::Admin,
            allow_admin_private: true,
        };
        assert!(admin.authorize(&ws_scope, VisibilityTier::AdminPrivate).is_ok());
        assert!(admin.authorize(&personal_scope, VisibilityTier::Standard).is_err());
    }

    #[test]
    fn redaction_policy_masks_emails_and_secret_tokens() {
        let policy = RedactionPolicy::default();
        let input = "Contact alice@example.com with token sk-live-secret1234567890 for sync.";
        let masked = policy.apply(input);
        assert!(!masked.contains("alice@example.com"));
        assert!(!masked.contains("sk-live-secret1234567890"));
        assert!(masked.contains("[REDACTED_EMAIL]"));
        assert!(masked.contains("[REDACTED_SECRET]"));
    }
}
