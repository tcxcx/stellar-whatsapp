#![forbid(unsafe_code)]

use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fmt;
use subtle::ConstantTimeEq;
use zeroize::{Zeroize, Zeroizing};

type HmacSha256 = Hmac<Sha256>;

pub const ABI_PROTOCOL_VERSION: &str = "worker-wasm-kit/v1";
pub const MEMORY_AUTH_DOMAIN: &str = "memory:brain:v1";
pub const SIGNATURE_HEADER_NAME: &str = "X-Memory-Signature";
pub const DEFAULT_MAX_ALLOC_BYTES: usize = 8 * 1024 * 1024;
pub const DEFAULT_MAX_SLAB_BYTES: usize = 32 * 1024 * 1024;
pub const DEFAULT_MAX_AUTH_SKEW_SECS: u64 = 300;
pub const MIN_ENTROPY_BYTES: usize = 32;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum KitError {
    AllocationLimitExceeded { requested: usize, max: usize },
    SlabCapacityExceeded { used: usize, requested: usize, max: usize },
    InvalidPointer(u32),
    SliceOutOfBounds { ptr: u32, requested: usize, available: usize },
    InsufficientEntropy { provided: usize, required: usize },
    EmptyDomain,
    Codec(String),
}

impl fmt::Display for KitError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::AllocationLimitExceeded { requested, max } => {
                write!(f, "allocation of {requested} bytes exceeds limit {max}")
            }
            Self::SlabCapacityExceeded { used, requested, max } => {
                write!(f, "slab capacity exceeded ({used} + {requested} > {max})")
            }
            Self::InvalidPointer(ptr) => write!(f, "unknown slab pointer {ptr}"),
            Self::SliceOutOfBounds { ptr, requested, available } => {
                write!(f, "slice out of bounds at {ptr}: {requested} > {available}")
            }
            Self::InsufficientEntropy { provided, required } => {
                write!(f, "insufficient host entropy: {provided} < {required} bytes")
            }
            Self::EmptyDomain => write!(f, "CSPRNG domain label must not be empty"),
            Self::Codec(msg) => write!(f, "ABI codec error: {msg}"),
        }
    }
}

impl std::error::Error for KitError {}

struct SlabEntry {
    buf: Zeroizing<Vec<u8>>,
    logical_len: usize,
}

/// Safe linear-memory FFI slab that owns allocated guest buffers and zeroizes them on deallocation.
///
/// Tracking each allocation by its Vec backing address lets a `#![forbid(unsafe_code)]` WASM
/// module export C-ABI `alloc`/`dealloc` entrypoints without dereferencing raw pointers.
pub struct WasmIoState {
    entries: BTreeMap<u32, SlabEntry>,
    total_bytes: usize,
    max_alloc_bytes: usize,
    max_slab_bytes: usize,
}

impl Default for WasmIoState {
    fn default() -> Self {
        Self::new()
    }
}

impl WasmIoState {
    pub fn new() -> Self {
        Self::with_limits(DEFAULT_MAX_ALLOC_BYTES, DEFAULT_MAX_SLAB_BYTES)
    }

    pub fn with_limits(max_alloc_bytes: usize, max_slab_bytes: usize) -> Self {
        Self {
            entries: BTreeMap::new(),
            total_bytes: 0,
            max_alloc_bytes,
            max_slab_bytes,
        }
    }

    pub fn alloc(&mut self, len: usize) -> Result<u32, KitError> {
        if len > self.max_alloc_bytes {
            return Err(KitError::AllocationLimitExceeded {
                requested: len,
                max: self.max_alloc_bytes,
            });
        }
        // Allocate at least 1 byte so zero-length requests still get a distinct non-null address.
        let backing_len = len.max(1);
        if self.total_bytes.saturating_add(backing_len) > self.max_slab_bytes {
            return Err(KitError::SlabCapacityExceeded {
                used: self.total_bytes,
                requested: backing_len,
                max: self.max_slab_bytes,
            });
        }
        let buf = Zeroizing::new(vec![0u8; backing_len]);
        let ptr = buf.as_ptr() as usize as u32;
        self.total_bytes += backing_len;
        self.entries.insert(ptr, SlabEntry { buf, logical_len: len });
        Ok(ptr)
    }

    pub fn store_bytes(&mut self, mut bytes: Vec<u8>) -> Result<u64, KitError> {
        let logical_len = bytes.len();
        if logical_len > self.max_alloc_bytes {
            bytes.zeroize();
            return Err(KitError::AllocationLimitExceeded {
                requested: logical_len,
                max: self.max_alloc_bytes,
            });
        }
        if bytes.is_empty() {
            bytes.push(0);
        }
        let backing_len = bytes.len();
        if self.total_bytes.saturating_add(backing_len) > self.max_slab_bytes {
            bytes.zeroize();
            return Err(KitError::SlabCapacityExceeded {
                used: self.total_bytes,
                requested: backing_len,
                max: self.max_slab_bytes,
            });
        }
        let buf = Zeroizing::new(bytes);
        let ptr = buf.as_ptr() as usize as u32;
        self.total_bytes += backing_len;
        self.entries.insert(ptr, SlabEntry { buf, logical_len });
        Ok(pack_ptr_len(ptr, logical_len as u32))
    }

    pub fn write_into(&mut self, ptr: u32, data: &[u8]) -> Result<(), KitError> {
        let entry = self.entries.get_mut(&ptr).ok_or(KitError::InvalidPointer(ptr))?;
        if data.len() > entry.logical_len {
            return Err(KitError::SliceOutOfBounds {
                ptr,
                requested: data.len(),
                available: entry.logical_len,
            });
        }
        entry.buf[..data.len()].copy_from_slice(data);
        Ok(())
    }

    pub fn read_slice(&self, ptr: u32, len: usize) -> Result<&[u8], KitError> {
        let entry = self.entries.get(&ptr).ok_or(KitError::InvalidPointer(ptr))?;
        if len > entry.logical_len || len > entry.buf.len() {
            return Err(KitError::SliceOutOfBounds {
                ptr,
                requested: len,
                available: entry.logical_len,
            });
        }
        Ok(&entry.buf[..len])
    }

    pub fn dealloc(&mut self, ptr: u32) -> bool {
        if let Some(entry) = self.entries.remove(&ptr) {
            self.total_bytes = self.total_bytes.saturating_sub(entry.buf.len());
            // Dropping `entry.buf` (`Zeroizing<Vec<u8>>`) wipes its contents before freeing.
            drop(entry);
            true
        } else {
            false
        }
    }

    pub fn clear(&mut self) {
        self.entries.clear();
        self.total_bytes = 0;
    }

    pub fn total_allocated_bytes(&self) -> usize {
        self.total_bytes
    }

    pub fn live_allocations(&self) -> usize {
        self.entries.len()
    }
}

pub const fn pack_ptr_len(ptr: u32, len: u32) -> u64 {
    ((ptr as u64) << 32) | (len as u64)
}

pub const fn unpack_ptr_len(packed: u64) -> (u32, u32) {
    ((packed >> 32) as u32, (packed & 0xffff_ffff) as u32)
}

/// Domain-separated RFC 8439 ChaCha20 + HMAC-SHA256 CSPRNG seeded from host entropy.
pub struct DomainCsprng {
    key: Zeroizing<[u8; 32]>,
    nonce: Zeroizing<[u8; 12]>,
    counter: u32,
    block_buf: Zeroizing<[u8; 64]>,
    block_pos: usize,
}

impl DomainCsprng {
    pub fn from_host_entropy(entropy: &[u8], domain: &[u8]) -> Result<Self, KitError> {
        if entropy.len() < MIN_ENTROPY_BYTES {
            return Err(KitError::InsufficientEntropy {
                provided: entropy.len(),
                required: MIN_ENTROPY_BYTES,
            });
        }
        if domain.is_empty() {
            return Err(KitError::EmptyDomain);
        }

        let key = Zeroizing::new(hmac_derive_32(domain, b"chacha20-csprng-v1:key", entropy));
        let nonce_full =
            Zeroizing::new(hmac_derive_32(domain, b"chacha20-csprng-v1:nonce", entropy));
        let mut nonce = Zeroizing::new([0u8; 12]);
        nonce.copy_from_slice(&nonce_full[..12]);

        Ok(Self {
            key,
            nonce,
            counter: 1,
            block_buf: Zeroizing::new([0u8; 64]),
            block_pos: 64,
        })
    }

    pub fn from_hex_entropy(entropy_hex: &str, domain: &[u8]) -> Result<Self, KitError> {
        let entropy = Zeroizing::new(
            hex::decode(entropy_hex.trim())
                .map_err(|e| KitError::Codec(format!("invalid entropy hex: {e}")))?,
        );
        Self::from_host_entropy(&entropy, domain)
    }

    pub fn derive_substream(&self, label: &[u8]) -> Result<Self, KitError> {
        if label.is_empty() {
            return Err(KitError::EmptyDomain);
        }
        let mut seed_material = Zeroizing::new([0u8; 48]);
        seed_material[..32].copy_from_slice(&self.key[..]);
        seed_material[32..44].copy_from_slice(&self.nonce[..]);
        seed_material[44..48].copy_from_slice(&self.counter.to_le_bytes());
        Self::from_host_entropy(&seed_material[..], label)
    }

    pub fn reseed(&mut self, additional_entropy: &[u8]) {
        let mut input = Zeroizing::new(Vec::with_capacity(48 + additional_entropy.len()));
        input.extend_from_slice(&self.key[..]);
        input.extend_from_slice(&self.nonce[..]);
        input.extend_from_slice(&self.counter.to_le_bytes());
        input.extend_from_slice(additional_entropy);

        let next_key = hmac_derive_32(&self.key[..], b"chacha20-csprng-v1:reseed-key", &input);
        let next_nonce =
            Zeroizing::new(hmac_derive_32(&self.key[..], b"chacha20-csprng-v1:reseed-nonce", &input));
        self.key.copy_from_slice(&next_key);
        self.nonce.copy_from_slice(&next_nonce[..12]);
        self.counter = 1;
        self.block_buf.zeroize();
        self.block_pos = 64;
    }

    pub fn fill_bytes(&mut self, dest: &mut [u8]) {
        let mut offset = 0;
        while offset < dest.len() {
            if self.block_pos >= 64 {
                self.refill_block();
            }
            let available = 64 - self.block_pos;
            let take = available.min(dest.len() - offset);
            dest[offset..offset + take]
                .copy_from_slice(&self.block_buf[self.block_pos..self.block_pos + take]);
            self.block_pos += take;
            offset += take;
        }
    }

    pub fn next_bytes<const N: usize>(&mut self) -> [u8; N] {
        let mut out = [0u8; N];
        self.fill_bytes(&mut out);
        out
    }

    pub fn next_u64(&mut self) -> u64 {
        u64::from_le_bytes(self.next_bytes::<8>())
    }

    pub fn next_hex(&mut self, num_bytes: usize) -> String {
        let mut raw = Zeroizing::new(vec![0u8; num_bytes]);
        self.fill_bytes(&mut raw);
        hex::encode(&raw[..])
    }

    fn refill_block(&mut self) {
        if self.counter == u32::MAX {
            self.reseed(b"counter-rollover");
        }
        let block = chacha20_block(&self.key, self.counter, &self.nonce);
        self.counter = self.counter.wrapping_add(1);
        self.block_buf.copy_from_slice(&block);
        self.block_pos = 0;
    }
}

fn hmac_derive_32(key: &[u8], purpose: &[u8], data: &[u8]) -> [u8; 32] {
    let mut mac = HmacSha256::new_from_slice(key).expect("HMAC accepts any key length");
    mac.update(purpose);
    mac.update(&[0x00]);
    mac.update(data);
    let result = mac.finalize().into_bytes();
    let mut out = [0u8; 32];
    out.copy_from_slice(&result);
    out
}

/// Pure RFC 8439 ChaCha20 block function (20 rounds).
pub fn chacha20_block(key: &[u8; 32], counter: u32, nonce: &[u8; 12]) -> [u8; 64] {
    let mut state = [0u32; 16];
    state[0] = 0x6170_7865;
    state[1] = 0x3320_646e;
    state[2] = 0x7962_2d32;
    state[3] = 0x6b20_6574;

    for i in 0..8 {
        let base = i * 4;
        state[4 + i] = u32::from_le_bytes([
            key[base],
            key[base + 1],
            key[base + 2],
            key[base + 3],
        ]);
    }
    state[12] = counter;
    for i in 0..3 {
        let base = i * 4;
        state[13 + i] = u32::from_le_bytes([
            nonce[base],
            nonce[base + 1],
            nonce[base + 2],
            nonce[base + 3],
        ]);
    }

    let mut working = state;
    for _ in 0..10 {
        quarter_round(&mut working, 0, 4, 8, 12);
        quarter_round(&mut working, 1, 5, 9, 13);
        quarter_round(&mut working, 2, 6, 10, 14);
        quarter_round(&mut working, 3, 7, 11, 15);

        quarter_round(&mut working, 0, 5, 10, 15);
        quarter_round(&mut working, 1, 6, 11, 12);
        quarter_round(&mut working, 2, 7, 8, 13);
        quarter_round(&mut working, 3, 4, 9, 14);
    }

    let mut out = [0u8; 64];
    for i in 0..16 {
        let word = working[i].wrapping_add(state[i]).to_le_bytes();
        let base = i * 4;
        out[base..base + 4].copy_from_slice(&word);
    }
    state.zeroize();
    working.zeroize();
    out
}

#[inline]
fn quarter_round(s: &mut [u32; 16], a: usize, b: usize, c: usize, d: usize) {
    s[a] = s[a].wrapping_add(s[b]);
    s[d] ^= s[a];
    s[d] = s[d].rotate_left(16);

    s[c] = s[c].wrapping_add(s[d]);
    s[b] ^= s[c];
    s[b] = s[b].rotate_left(12);

    s[a] = s[a].wrapping_add(s[b]);
    s[d] ^= s[a];
    s[d] = s[d].rotate_left(8);

    s[c] = s[c].wrapping_add(s[d]);
    s[b] ^= s[c];
    s[b] = s[b].rotate_left(7);
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AuthError {
    MissingExpectedSecret,
    MissingBearerPrefix,
    InvalidBearerToken,
    MalformedSignatureHeader,
    TimestampSkewExceeded { signed_at: u64, now_secs: u64, max_skew_secs: u64 },
    InvalidSignature,
}

impl fmt::Display for AuthError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::MissingExpectedSecret => write!(f, "expected auth secret is empty"),
            Self::MissingBearerPrefix => write!(f, "Authorization header must start with 'Bearer '"),
            Self::InvalidBearerToken => write!(f, "invalid Bearer token"),
            Self::MalformedSignatureHeader => write!(f, "malformed X-Memory-Signature header"),
            Self::TimestampSkewExceeded { signed_at, now_secs, max_skew_secs } => {
                write!(f, "signature timestamp {signed_at} exceeds skew {max_skew_secs}s from {now_secs}")
            }
            Self::InvalidSignature => write!(f, "HMAC-SHA256 signature verification failed"),
        }
    }
}

impl std::error::Error for AuthError {}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedSignature {
    pub timestamp_secs: u64,
    pub digest_bytes: [u8; 32],
}

pub fn sha256_bytes(data: &[u8]) -> [u8; 32] {
    let digest = Sha256::digest(data);
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    out
}

pub fn sha256_hex(data: &[u8]) -> String {
    hex::encode(sha256_bytes(data))
}

/// Constant-time equality over arbitrary byte slices.
pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    bool::from(a.ct_eq(b))
}

pub fn verify_bearer_token(auth_header: &str, expected_token: &str) -> Result<(), AuthError> {
    if expected_token.is_empty() {
        return Err(AuthError::MissingExpectedSecret);
    }
    let token = auth_header
        .strip_prefix("Bearer ")
        .ok_or(AuthError::MissingBearerPrefix)?;
    if constant_time_eq(token.as_bytes(), expected_token.as_bytes()) {
        Ok(())
    } else {
        Err(AuthError::InvalidBearerToken)
    }
}

pub fn canonical_signing_message(
    timestamp_secs: u64,
    method: &str,
    path: &str,
    body: &[u8],
) -> String {
    let body_hash = sha256_hex(body);
    format!(
        "{MEMORY_AUTH_DOMAIN}\n{timestamp_secs}\n{}\n{path}\n{body_hash}",
        method.to_ascii_uppercase()
    )
}

pub fn compute_request_mac(
    secret: &str,
    timestamp_secs: u64,
    method: &str,
    path: &str,
    body: &[u8],
) -> Result<[u8; 32], AuthError> {
    if secret.is_empty() {
        return Err(AuthError::MissingExpectedSecret);
    }
    let message = canonical_signing_message(timestamp_secs, method, path, body);
    let mut mac = HmacSha256::new_from_slice(secret.as_bytes())
        .map_err(|_| AuthError::MissingExpectedSecret)?;
    mac.update(message.as_bytes());
    let bytes = mac.finalize().into_bytes();
    let mut out = [0u8; 32];
    out.copy_from_slice(&bytes);
    Ok(out)
}

pub fn sign_request(
    secret: &str,
    timestamp_secs: u64,
    method: &str,
    path: &str,
    body: &[u8],
) -> Result<String, AuthError> {
    let mac = compute_request_mac(secret, timestamp_secs, method, path, body)?;
    Ok(format!("t={timestamp_secs},v1={}", hex::encode(mac)))
}

pub fn parse_signature_header(header: &str) -> Result<ParsedSignature, AuthError> {
    let mut timestamp: Option<u64> = None;
    let mut digest: Option<[u8; 32]> = None;

    for part in header.split(',') {
        let part = part.trim();
        if let Some(raw_ts) = part.strip_prefix("t=") {
            if timestamp.is_some() || raw_ts.is_empty() || !raw_ts.bytes().all(|b| b.is_ascii_digit())
            {
                return Err(AuthError::MalformedSignatureHeader);
            }
            timestamp = Some(
                raw_ts
                    .parse::<u64>()
                    .map_err(|_| AuthError::MalformedSignatureHeader)?,
            );
        } else if let Some(raw_sig) = part.strip_prefix("v1=") {
            if digest.is_some() || raw_sig.len() != 64 {
                return Err(AuthError::MalformedSignatureHeader);
            }
            let decoded = hex::decode(raw_sig).map_err(|_| AuthError::MalformedSignatureHeader)?;
            if decoded.len() != 32 {
                return Err(AuthError::MalformedSignatureHeader);
            }
            let mut arr = [0u8; 32];
            arr.copy_from_slice(&decoded);
            digest = Some(arr);
        } else {
            return Err(AuthError::MalformedSignatureHeader);
        }
    }

    match (timestamp, digest) {
        (Some(timestamp_secs), Some(digest_bytes)) => Ok(ParsedSignature {
            timestamp_secs,
            digest_bytes,
        }),
        _ => Err(AuthError::MalformedSignatureHeader),
    }
}

pub fn verify_hmac_signature(
    secret: &str,
    signature_header: &str,
    method: &str,
    path: &str,
    body: &[u8],
    now_secs: u64,
    max_skew_secs: u64,
) -> Result<u64, AuthError> {
    let parsed = parse_signature_header(signature_header)?;
    if now_secs.abs_diff(parsed.timestamp_secs) > max_skew_secs {
        return Err(AuthError::TimestampSkewExceeded {
            signed_at: parsed.timestamp_secs,
            now_secs,
            max_skew_secs,
        });
    }
    let expected = compute_request_mac(secret, parsed.timestamp_secs, method, path, body)?;
    if bool::from(expected.ct_eq(&parsed.digest_bytes)) {
        Ok(parsed.timestamp_secs)
    } else {
        Err(AuthError::InvalidSignature)
    }
}

#[allow(clippy::too_many_arguments)]
pub fn verify_request_auth(
    auth_header: &str,
    signature_header: &str,
    expected_api_key: &str,
    hmac_secret: &str,
    method: &str,
    path: &str,
    body: &[u8],
    now_secs: u64,
    max_skew_secs: u64,
) -> Result<u64, AuthError> {
    verify_bearer_token(auth_header, expected_api_key)?;
    verify_hmac_signature(
        hmac_secret,
        signature_header,
        method,
        path,
        body,
        now_secs,
        max_skew_secs,
    )
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", content = "value", rename_all = "snake_case")]
pub enum SqlParam {
    Null,
    Integer(i64),
    Real(f64),
    Text(String),
    BlobBase64(String),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SqlQuery {
    pub sql: String,
    #[serde(default)]
    pub params: Vec<SqlParam>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SqlRow {
    pub columns: Vec<String>,
    pub values: Vec<SqlParam>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SqlExecResult {
    pub rows_affected: u64,
    pub last_insert_rowid: Option<i64>,
    #[serde(default)]
    pub rows: Vec<SqlRow>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SqlBatchRequest {
    pub statements: Vec<SqlQuery>,
    #[serde(default = "default_true")]
    pub transactional: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HostHttpRequest {
    pub method: String,
    pub url: String,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default = "default_timeout_ms")]
    pub timeout_ms: u32,
}

fn default_timeout_ms() -> u32 {
    10_000
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HostHttpResponse {
    pub status: u16,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    pub body: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HostAbiEnvelope<T> {
    pub protocol_version: String,
    pub request_id: String,
    pub payload: T,
}

impl<T> HostAbiEnvelope<T> {
    pub fn new(request_id: impl Into<String>, payload: T) -> Self {
        Self {
            protocol_version: ABI_PROTOCOL_VERSION.to_string(),
            request_id: request_id.into(),
            payload,
        }
    }
}

pub fn encode_abi_envelope<T: Serialize>(envelope: &HostAbiEnvelope<T>) -> Result<Vec<u8>, KitError> {
    serde_json::to_vec(envelope).map_err(|e| KitError::Codec(e.to_string()))
}

pub fn decode_abi_envelope<T: for<'de> Deserialize<'de>>(
    bytes: &[u8],
) -> Result<HostAbiEnvelope<T>, KitError> {
    let envelope: HostAbiEnvelope<T> =
        serde_json::from_slice(bytes).map_err(|e| KitError::Codec(e.to_string()))?;
    if envelope.protocol_version != ABI_PROTOCOL_VERSION {
        return Err(KitError::Codec(format!(
            "unsupported ABI protocol version '{}'",
            envelope.protocol_version
        )));
    }
    Ok(envelope)
}

pub trait HostSqlBridge {
    fn exec_sql(&mut self, query: &SqlQuery) -> Result<SqlExecResult, KitError>;

    fn exec_batch(&mut self, batch: &SqlBatchRequest) -> Result<Vec<SqlExecResult>, KitError> {
        let mut results = Vec::with_capacity(batch.statements.len());
        for stmt in &batch.statements {
            results.push(self.exec_sql(stmt)?);
        }
        Ok(results)
    }
}

pub trait HostHttpBridge {
    fn send_http(&mut self, req: &HostHttpRequest) -> Result<HostHttpResponse, KitError>;
}

/// Deterministic recording bridge for testing host SQLite ABI calls without a live DO runtime.
#[derive(Debug, Default)]
pub struct RecordingSqlBridge {
    pub recorded: Vec<SqlQuery>,
    pub canned_results: Vec<SqlExecResult>,
}

impl HostSqlBridge for RecordingSqlBridge {
    fn exec_sql(&mut self, query: &SqlQuery) -> Result<SqlExecResult, KitError> {
        self.recorded.push(query.clone());
        if !self.canned_results.is_empty() {
            Ok(self.canned_results.remove(0))
        } else {
            Ok(SqlExecResult {
                rows_affected: 0,
                last_insert_rowid: None,
                rows: Vec::new(),
            })
        }
    }
}

/// Deterministic recording bridge for testing host HTTP ABI calls without external network access.
#[derive(Debug, Default)]
pub struct RecordingHttpBridge {
    pub recorded: Vec<HostHttpRequest>,
    pub canned_responses: Vec<HostHttpResponse>,
}

impl HostHttpBridge for RecordingHttpBridge {
    fn send_http(&mut self, req: &HostHttpRequest) -> Result<HostHttpResponse, KitError> {
        self.recorded.push(req.clone());
        if !self.canned_responses.is_empty() {
            Ok(self.canned_responses.remove(0))
        } else {
            Ok(HostHttpResponse {
                status: 200,
                headers: BTreeMap::new(),
                body: "{}".to_string(),
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slab_alloc_write_read_and_dealloc_roundtrip() {
        let mut slab = WasmIoState::with_limits(1024, 2048);
        let ptr = slab.alloc(16).expect("alloc succeeds");
        assert_ne!(ptr, 0);
        assert_eq!(slab.live_allocations(), 1);
        assert_eq!(slab.total_allocated_bytes(), 16);

        let payload = b"hello-wasm-world";
        slab.write_into(ptr, payload).expect("write succeeds");
        assert_eq!(slab.read_slice(ptr, payload.len()).expect("read"), payload);
        assert!(matches!(
            slab.read_slice(ptr, 17),
            Err(KitError::SliceOutOfBounds { .. })
        ));

        assert!(slab.dealloc(ptr));
        assert!(!slab.dealloc(ptr));
        assert_eq!(slab.live_allocations(), 0);
        assert_eq!(slab.total_allocated_bytes(), 0);
    }

    #[test]
    fn slab_store_bytes_packs_pointer_and_length_and_enforces_limits() {
        let mut slab = WasmIoState::with_limits(32, 48);
        let packed = slab
            .store_bytes(b"{\"ok\":true}".to_vec())
            .expect("store succeeds");
        let (ptr, len) = unpack_ptr_len(packed);
        assert_eq!(len, 11);
        assert_eq!(
            slab.read_slice(ptr, len as usize).expect("read"),
            b"{\"ok\":true}"
        );

        assert!(matches!(
            slab.alloc(33),
            Err(KitError::AllocationLimitExceeded { .. })
        ));
        assert!(matches!(
            slab.alloc(40),
            Err(KitError::AllocationLimitExceeded { .. })
        ));
        assert!(matches!(
            slab.store_bytes(vec![1u8; 32]).and_then(|_| slab.store_bytes(vec![2u8; 16])),
            Err(KitError::SlabCapacityExceeded { .. })
        ));
    }

    #[test]
    fn chacha20_matches_rfc8439_section_2_3_2_test_vector() {
        let key: [u8; 32] = [
            0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d,
            0x0e, 0x0f, 0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x1b,
            0x1c, 0x1d, 0x1e, 0x1f,
        ];
        let nonce: [u8; 12] = [
            0x00, 0x00, 0x00, 0x09, 0x00, 0x00, 0x00, 0x4a, 0x00, 0x00, 0x00, 0x00,
        ];
        let block = chacha20_block(&key, 1, &nonce);
        let expected_first_16: [u8; 16] = [
            0x10, 0xf1, 0xe7, 0xe4, 0xd1, 0x3b, 0x59, 0x15, 0x50, 0x0f, 0xdd, 0x1f, 0xa3, 0x20,
            0x71, 0xc4,
        ];
        let expected_last_16: [u8; 16] = [
            0xb5, 0x12, 0x9c, 0xd1, 0xde, 0x16, 0x4e, 0xb9, 0xcb, 0xd0, 0x83, 0xe8, 0xa2, 0x50,
            0x3c, 0x4e,
        ];
        assert_eq!(&block[..16], &expected_first_16);
        assert_eq!(&block[48..64], &expected_last_16);
    }

    #[test]
    fn domain_csprng_is_deterministic_domain_separated_and_rejects_short_entropy() {
        let short = [0x42u8; 16];
        assert!(matches!(
            DomainCsprng::from_host_entropy(&short, b"vault:nonce"),
            Err(KitError::InsufficientEntropy { .. })
        ));
        let seed = [0xab_u8; 32];
        assert!(matches!(
            DomainCsprng::from_host_entropy(&seed, b""),
            Err(KitError::EmptyDomain)
        ));

        let mut a1 = DomainCsprng::from_host_entropy(&seed, b"domain-a").expect("rng a1");
        let mut a2 = DomainCsprng::from_host_entropy(&seed, b"domain-a").expect("rng a2");
        let mut b1 = DomainCsprng::from_host_entropy(&seed, b"domain-b").expect("rng b1");

        let out_a1 = a1.next_bytes::<96>();
        let out_a2 = a2.next_bytes::<96>();
        let out_b1 = b1.next_bytes::<96>();
        assert_eq!(out_a1, out_a2);
        assert_ne!(out_a1, out_b1);

        let mut sub1 = a1.derive_substream(b"sub-1").expect("sub1");
        let mut sub2 = a1.derive_substream(b"sub-2").expect("sub2");
        assert_ne!(sub1.next_u64(), sub2.next_u64());

        let before_reseed = a1.next_u64();
        a2.next_u64();
        a1.reseed(b"fresh-host-entropy");
        assert_ne!(a1.next_u64(), a2.next_u64());
        assert_ne!(before_reseed, a1.next_u64());
    }

    #[test]
    fn bearer_and_hmac_signature_verify_and_reject_tampering_or_skew() {
        let api_key = "test-memory-api-key";
        let secret = "test-memory-hmac-secret";
        let body = br#"{"scope":{"kind":"workspace","workspace_id":"ws_1"}}"#;
        let ts = 1_750_000_000u64;

        let sig = sign_request(secret, ts, "POST", "/v1/memories/store", body).expect("sign");
        assert!(sig.starts_with("t=1750000000,v1="));

        let verified_ts = verify_request_auth(
            &format!("Bearer {api_key}"),
            &sig,
            api_key,
            secret,
            "post",
            "/v1/memories/store",
            body,
            ts + 30,
            DEFAULT_MAX_AUTH_SKEW_SECS,
        )
        .expect("valid auth passes");
        assert_eq!(verified_ts, ts);

        assert_eq!(
            verify_request_auth(
                "Bearer wrong-key",
                &sig,
                api_key,
                secret,
                "POST",
                "/v1/memories/store",
                body,
                ts,
                300,
            ),
            Err(AuthError::InvalidBearerToken)
        );
        assert_eq!(
            verify_hmac_signature(
                secret,
                &sig,
                "POST",
                "/v1/memories/store",
                br#"{"tampered":true}"#,
                ts,
                300,
            ),
            Err(AuthError::InvalidSignature)
        );
        assert!(matches!(
            verify_hmac_signature(
                secret,
                &sig,
                "POST",
                "/v1/memories/store",
                body,
                ts + 301,
                300,
            ),
            Err(AuthError::TimestampSkewExceeded { .. })
        ));
        assert_eq!(
            parse_signature_header("t=123,v1=not-hex"),
            Err(AuthError::MalformedSignatureHeader)
        );
    }

    #[test]
    fn host_sqlite_and_http_abi_envelopes_roundtrip_deterministically() {
        let batch = SqlBatchRequest {
            statements: vec![SqlQuery {
                sql: "INSERT INTO memories (id, content) VALUES (?, ?)".to_string(),
                params: vec![
                    SqlParam::Text("mem_1".to_string()),
                    SqlParam::Text("hello".to_string()),
                ],
            }],
            transactional: true,
        };
        let env = HostAbiEnvelope::new("req_sql_1", batch.clone());
        let encoded = encode_abi_envelope(&env).expect("encode");
        let decoded: HostAbiEnvelope<SqlBatchRequest> =
            decode_abi_envelope(&encoded).expect("decode");
        assert_eq!(decoded, env);

        let mut sql_bridge = RecordingSqlBridge::default();
        let results = sql_bridge.exec_batch(&batch).expect("exec_batch");
        assert_eq!(results.len(), 1);
        assert_eq!(sql_bridge.recorded.len(), 1);

        let http_req = HostHttpRequest {
            method: "POST".to_string(),
            url: "https://example.invalid/webhook".to_string(),
            headers: BTreeMap::from([("content-type".to_string(), "application/json".to_string())]),
            body: Some("{\"ping\":true}".to_string()),
            timeout_ms: 5_000,
        };
        let http_env = HostAbiEnvelope::new("req_http_1", http_req.clone());
        let http_decoded: HostAbiEnvelope<HostHttpRequest> =
            decode_abi_envelope(&encode_abi_envelope(&http_env).expect("encode")).expect("decode");
        assert_eq!(http_decoded, http_env);

        let mut http_bridge = RecordingHttpBridge {
            recorded: Vec::new(),
            canned_responses: vec![HostHttpResponse {
                status: 202,
                headers: BTreeMap::new(),
                body: "{\"accepted\":true}".to_string(),
            }],
        };
        let resp = http_bridge.send_http(&http_req).expect("send_http");
        assert_eq!(resp.status, 202);
        assert_eq!(http_bridge.recorded.len(), 1);
    }
}
