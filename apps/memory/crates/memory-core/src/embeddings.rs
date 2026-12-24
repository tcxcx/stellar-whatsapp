#![forbid(unsafe_code)]

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fmt;
use worker_wasm_kit::sha256_hex;

pub const EMBEDDING_MODEL_ID: &str = "knowledge-768-v1";
pub const EMBEDDING_DIMS: usize = 768;
pub const QUANTIZED_BYTE_LEN: usize = 4 + EMBEDDING_DIMS;
pub const MAX_CHUNK_CHARS: usize = 1_800;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EmbeddingError {
    InvalidDimensions { expected: usize, actual: usize },
    NonFiniteValue,
    InvalidQuantizedByteLen { expected: usize, actual: usize },
    InvalidQuantizationScale,
}

impl fmt::Display for EmbeddingError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidDimensions { expected, actual } => {
                write!(f, "expected {expected} embedding dimensions, got {actual}")
            }
            Self::NonFiniteValue => write!(f, "embedding vector contains NaN or infinite value"),
            Self::InvalidQuantizedByteLen { expected, actual } => {
                write!(f, "expected {expected} quantized bytes, got {actual}")
            }
            Self::InvalidQuantizationScale => write!(f, "quantization scale must be finite and >= 0"),
        }
    }
}

impl std::error::Error for EmbeddingError {}

/// Unit-normalized 768-dimensional embedding (`knowledge-768-v1`).
#[derive(Debug, Clone, PartialEq)]
pub struct Embedding768 {
    values: [f32; EMBEDDING_DIMS],
}

impl Embedding768 {
    pub fn from_raw(raw: &[f32]) -> Result<Self, EmbeddingError> {
        if raw.len() != EMBEDDING_DIMS {
            return Err(EmbeddingError::InvalidDimensions {
                expected: EMBEDDING_DIMS,
                actual: raw.len(),
            });
        }
        let mut values = [0.0_f32; EMBEDDING_DIMS];
        let mut norm_sq = 0.0_f64;
        for (dst, &val) in values.iter_mut().zip(raw.iter()) {
            if !val.is_finite() {
                return Err(EmbeddingError::NonFiniteValue);
            }
            *dst = val;
            norm_sq += (val as f64) * (val as f64);
        }
        if norm_sq > 0.0 {
            let inv_norm = (1.0 / norm_sq.sqrt()) as f32;
            for v in &mut values {
                *v *= inv_norm;
            }
        }
        Ok(Self { values })
    }

    pub fn as_slice(&self) -> &[f32; EMBEDDING_DIMS] {
        &self.values
    }

    pub fn l2_norm(&self) -> f32 {
        let sum: f64 = self.values.iter().map(|&v| (v as f64) * (v as f64)).sum();
        sum.sqrt() as f32
    }

    pub fn cosine_similarity(&self, other: &Self) -> f32 {
        let dot: f64 = self
            .values
            .iter()
            .zip(other.values.iter())
            .map(|(&a, &b)| (a as f64) * (b as f64))
            .sum();
        (dot as f32).clamp(-1.0, 1.0)
    }

    pub fn quantize(&self) -> QuantizedEmbedding768 {
        let mut max_abs = 0.0_f32;
        for &v in &self.values {
            let a = v.abs();
            if a > max_abs {
                max_abs = a;
            }
        }
        let scale = if max_abs > 0.0 { max_abs / 127.0 } else { 1.0 };
        let inv_scale = 1.0 / scale;
        let mut q = [0_i8; EMBEDDING_DIMS];
        for (dst, &v) in q.iter_mut().zip(self.values.iter()) {
            *dst = (v * inv_scale).round().clamp(-127.0, 127.0) as i8;
        }
        QuantizedEmbedding768 { scale, values: q }
    }
}

/// Calibrated symmetric `i8` quantized 768-dim vector stored in exactly 772 bytes.
#[derive(Debug, Clone, PartialEq)]
pub struct QuantizedEmbedding768 {
    pub scale: f32,
    pub values: [i8; EMBEDDING_DIMS],
}

impl QuantizedEmbedding768 {
    pub fn to_bytes(&self) -> [u8; QUANTIZED_BYTE_LEN] {
        let mut out = [0u8; QUANTIZED_BYTE_LEN];
        out[..4].copy_from_slice(&self.scale.to_le_bytes());
        for (i, &q) in self.values.iter().enumerate() {
            out[4 + i] = q as u8;
        }
        out
    }

    pub fn from_bytes(bytes: &[u8]) -> Result<Self, EmbeddingError> {
        if bytes.len() != QUANTIZED_BYTE_LEN {
            return Err(EmbeddingError::InvalidQuantizedByteLen {
                expected: QUANTIZED_BYTE_LEN,
                actual: bytes.len(),
            });
        }
        let scale = f32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
        if !scale.is_finite() || scale < 0.0 {
            return Err(EmbeddingError::InvalidQuantizationScale);
        }
        let mut values = [0_i8; EMBEDDING_DIMS];
        for (dst, &b) in values.iter_mut().zip(bytes[4..].iter()) {
            *dst = b as i8;
        }
        Ok(Self { scale, values })
    }

    pub fn dequantize(&self) -> Embedding768 {
        let mut raw = [0.0_f32; EMBEDDING_DIMS];
        for (dst, &q) in raw.iter_mut().zip(self.values.iter()) {
            *dst = (q as f32) * self.scale;
        }
        Embedding768::from_raw(&raw).expect("dequantized values are finite")
    }

    pub fn approx_cosine(&self, other: &Self) -> f32 {
        let mut dot: i64 = 0;
        for (&a, &b) in self.values.iter().zip(other.values.iter()) {
            dot += (a as i64) * (b as i64);
        }
        ((dot as f64) * (self.scale as f64) * (other.scale as f64))
            .clamp(-1.0, 1.0) as f32
    }

    /// Exact `f32` cosine re-scoring against a full-precision unit query embedding.
    pub fn rescore_cosine_f32(&self, query: &Embedding768) -> f32 {
        self.dequantize().cosine_similarity(query)
    }
}

pub fn tokenize_normalized(text: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    for ch in text.chars() {
        if ch.is_alphanumeric() {
            for lc in ch.to_lowercase() {
                current.push(lc);
            }
        } else if !current.is_empty() {
            tokens.push(std::mem::take(&mut current));
        }
    }
    if !current.is_empty() {
        tokens.push(current);
    }
    tokens
}

fn fnv1a_64(bytes: &[u8], seed_mix: u64) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325_u64 ^ seed_mix;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

fn project_feature(accum: &mut [f32; EMBEDDING_DIMS], feature: &str, weight: f32) {
    let h1 = fnv1a_64(feature.as_bytes(), 0x9e37_79b9_7f4a_7c15);
    let h2 = fnv1a_64(feature.as_bytes(), 0xbf58_476d_1ce4_e5b9);
    let idx1 = (h1 as usize) % EMBEDDING_DIMS;
    let sign1 = if (h1 >> 63) == 0 { 1.0_f32 } else { -1.0_f32 };
    let idx2 = (h2 as usize) % EMBEDDING_DIMS;
    let sign2 = if (h2 >> 63) == 0 { 1.0_f32 } else { -1.0_f32 };
    accum[idx1] += sign1 * weight;
    accum[idx2] += sign2 * (weight * 0.5);
}

/// Deterministic local feature-hash 768-dim embedding (unigrams + bigrams + char 3-grams).
pub fn embed_text_local(text: &str) -> Embedding768 {
    let tokens = tokenize_normalized(text);
    let mut accum = [0.0_f32; EMBEDDING_DIMS];
    if tokens.is_empty() {
        return Embedding768 { values: accum };
    }

    let mut term_counts: BTreeMap<String, u32> = BTreeMap::new();
    for tok in &tokens {
        *term_counts.entry(format!("w:{tok}")).or_insert(0) += 1;
        let chars: Vec<char> = tok.chars().collect();
        if chars.len() >= 3 {
            for win in chars.windows(3) {
                let trigram: String = win.iter().collect();
                *term_counts.entry(format!("c:{trigram}")).or_insert(0) += 1;
            }
        }
    }
    for pair in tokens.windows(2) {
        *term_counts
            .entry(format!("b:{}_{}", pair[0], pair[1]))
            .or_insert(0) += 1;
    }

    for (feat, count) in term_counts {
        let tf = 1.0_f32 + (count as f32).ln();
        let kind_weight = if feat.starts_with("w:") {
            1.6_f32
        } else if feat.starts_with("b:") {
            1.0_f32
        } else {
            0.35_f32
        };
        project_feature(&mut accum, &feat, tf * kind_weight);
    }

    Embedding768::from_raw(&accum).expect("projected local embedding is finite")
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DocumentChunk {
    pub index: usize,
    pub heading_path: Vec<String>,
    pub text: String,
    pub char_count: usize,
    pub byte_offset_start: usize,
    pub byte_offset_end: usize,
    pub content_sha256: String,
}

fn parse_markdown_heading(line: &str) -> Option<(usize, String)> {
    let trimmed = line.trim_start();
    let hashes = trimmed.bytes().take_while(|&b| b == b'#').count();
    if !(1..=6).contains(&hashes) {
        return None;
    }
    let rest = &trimmed[hashes..];
    if !rest.starts_with(' ') {
        return None;
    }
    let title = rest.trim().trim_end_matches('#').trim();
    if title.is_empty() {
        None
    } else {
        Some((hashes, title.to_string()))
    }
}

fn split_to_char_cap(text: &str, max_chars: usize) -> Vec<String> {
    if text.chars().count() <= max_chars {
        return vec![text.to_string()];
    }
    let mut parts = Vec::new();
    let mut current = String::new();
    let mut current_chars = 0usize;

    for paragraph in text.split("\n\n") {
        let para = paragraph.trim();
        if para.is_empty() {
            continue;
        }
        let para_chars = para.chars().count();
        let sep_len = if current.is_empty() { 0 } else { 2 };
        if current_chars + sep_len + para_chars <= max_chars {
            if !current.is_empty() {
                current.push_str("\n\n");
                current_chars += 2;
            }
            current.push_str(para);
            current_chars += para_chars;
            continue;
        }
        if !current.is_empty() {
            parts.push(std::mem::take(&mut current));
            current_chars = 0;
        }
        if para_chars <= max_chars {
            current.push_str(para);
            current_chars = para_chars;
            continue;
        }

        // Split oversized paragraph on whitespace boundaries, then hard UTF-8 char slices if needed.
        for word in para.split_whitespace() {
            let word_chars = word.chars().count();
            if word_chars > max_chars {
                if !current.is_empty() {
                    parts.push(std::mem::take(&mut current));
                    current_chars = 0;
                }
                let mut slice = String::new();
                let mut slice_len = 0usize;
                for ch in word.chars() {
                    if slice_len >= max_chars {
                        parts.push(std::mem::take(&mut slice));
                        slice_len = 0;
                    }
                    slice.push(ch);
                    slice_len += 1;
                }
                if !slice.is_empty() {
                    current = slice;
                    current_chars = slice_len;
                }
                continue;
            }
            let space = if current.is_empty() { 0 } else { 1 };
            if current_chars + space + word_chars > max_chars {
                parts.push(std::mem::take(&mut current));
                current_chars = 0;
            }
            if !current.is_empty() {
                current.push(' ');
                current_chars += 1;
            }
            current.push_str(word);
            current_chars += word_chars;
        }
    }
    if !current.is_empty() {
        parts.push(current);
    }
    parts
}

/// Heading-aware markdown document chunker strictly capped at `MAX_CHUNK_CHARS` (1,800 chars).
pub fn chunk_document_v1(text: &str, max_chars: usize) -> Vec<DocumentChunk> {
    let cap = max_chars.clamp(1, MAX_CHUNK_CHARS);
    if text.trim().is_empty() {
        return Vec::new();
    }

    struct Section {
        heading_path: Vec<String>,
        body: String,
        byte_start: usize,
        byte_end: usize,
    }

    let mut sections: Vec<Section> = Vec::new();
    let mut heading_stack: Vec<(usize, String)> = Vec::new();
    let mut cur_body = String::new();
    let mut cur_start = 0usize;
    let mut offset = 0usize;

    for raw_line in text.split_inclusive('\n') {
        let line = raw_line.trim_end_matches(['\r', '\n']);
        if let Some((level, title)) = parse_markdown_heading(line) {
            if !cur_body.trim().is_empty() {
                sections.push(Section {
                    heading_path: heading_stack.iter().map(|(_, t)| t.clone()).collect(),
                    body: std::mem::take(&mut cur_body),
                    byte_start: cur_start,
                    byte_end: offset,
                });
            } else {
                cur_body.clear();
            }
            while heading_stack.last().is_some_and(|(lvl, _)| *lvl >= level) {
                heading_stack.pop();
            }
            heading_stack.push((level, title));
            cur_start = offset;
            cur_body.push_str(raw_line);
        } else {
            if cur_body.is_empty() {
                cur_start = offset;
            }
            cur_body.push_str(raw_line);
        }
        offset += raw_line.len();
    }
    if !cur_body.trim().is_empty() {
        sections.push(Section {
            heading_path: heading_stack.iter().map(|(_, t)| t.clone()).collect(),
            body: cur_body,
            byte_start: cur_start,
            byte_end: text.len(),
        });
    }

    let mut chunks = Vec::new();
    for section in sections {
        let trimmed = section.body.trim();
        let pieces = split_to_char_cap(trimmed, cap);
        let mut cursor_byte = section.byte_start;
        for piece in pieces {
            let piece_len = piece.len();
            let start = cursor_byte.min(section.byte_end);
            let end = (start + piece_len).min(section.byte_end);
            cursor_byte = end;
            let char_count = piece.chars().count();
            let content_sha256 = sha256_hex(piece.as_bytes());
            chunks.push(DocumentChunk {
                index: chunks.len(),
                heading_path: section.heading_path.clone(),
                text: piece,
                char_count,
                byte_offset_start: start,
                byte_offset_end: end,
                content_sha256,
            });
        }
    }
    chunks
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quantized_embedding_is_772_bytes_and_preserves_high_cosine_accuracy() {
        let a = embed_text_local("Cloudflare Durable Objects provide strongly consistent SQLite storage");
        let b = embed_text_local("Cloudflare Durable Objects offer consistent SQLite storage");
        let c = embed_text_local("Bananas and tropical smoothies for summer breakfast");

        assert!((a.l2_norm() - 1.0).abs() < 1e-4);
        let qa = a.quantize();
        let bytes = qa.to_bytes();
        assert_eq!(bytes.len(), QUANTIZED_BYTE_LEN);
        assert_eq!(bytes.len(), 772);

        let decoded = QuantizedEmbedding768::from_bytes(&bytes).expect("decode");
        let exact_ab = a.cosine_similarity(&b);
        let rescored_ab = decoded.rescore_cosine_f32(&b);
        let exact_ac = a.cosine_similarity(&c);

        assert!((exact_ab - rescored_ab).abs() < 0.02);
        assert!(exact_ab > 0.70, "related sentences cosine={exact_ab}");
        assert!(exact_ac < 0.35, "unrelated sentences cosine={exact_ac}");
    }

    #[test]
    fn local_embeddings_are_deterministic() {
        let e1 = embed_text_local("Deterministic memory retrieval across wasm isolates");
        let e2 = embed_text_local("Deterministic memory retrieval across wasm isolates");
        assert_eq!(e1, e2);
        assert!((e1.cosine_similarity(&e2) - 1.0).abs() < 1e-5);
    }

    #[test]
    fn heading_aware_chunker_tracks_hierarchy_and_enforces_1800_char_cap() {
        let big_para = "Rust WASM memory engine handles deterministic chunking. ".repeat(60);
        let doc = format!(
            "# Architecture\n\nIntro paragraph.\n\n## Storage Layer\n\n{big_para}\n\n### Triggers\n\nAudit tables are immutable.\n"
        );
        let chunks = chunk_document_v1(&doc, 5_000);
        assert!(chunks.len() >= 3);
        assert_eq!(chunks[0].heading_path, vec!["Architecture"]);
        assert!(chunks
            .iter()
            .any(|c| c.heading_path == vec!["Architecture", "Storage Layer"]));
        assert!(chunks
            .iter()
            .any(|c| c.heading_path == vec!["Architecture", "Storage Layer", "Triggers"]));
        for chunk in &chunks {
            assert!(
                chunk.char_count <= MAX_CHUNK_CHARS,
                "chunk {} exceeded 1800 chars: {}",
                chunk.index,
                chunk.char_count
            );
            assert_eq!(chunk.content_sha256.len(), 64);
        }
    }

    #[test]
    fn validates_embedding_boundaries_and_chunks_multibyte_utf8_safely() {
        assert!(matches!(
            Embedding768::from_raw(&[0.0; 10]),
            Err(EmbeddingError::InvalidDimensions { .. })
        ));
        let mut with_nan = [0.0_f32; EMBEDDING_DIMS];
        with_nan[0] = f32::NAN;
        assert_eq!(
            Embedding768::from_raw(&with_nan),
            Err(EmbeddingError::NonFiniteValue)
        );
        assert!(matches!(
            QuantizedEmbedding768::from_bytes(&[0u8; 100]),
            Err(EmbeddingError::InvalidQuantizedByteLen { .. })
        ));

        let unicode_token = "日本語テスト🚀".repeat(400);
        let chunks = chunk_document_v1(&unicode_token, MAX_CHUNK_CHARS);
        assert!(chunks.len() >= 2);
        assert!(chunks.iter().all(|c| c.char_count <= MAX_CHUNK_CHARS));
    }
}
