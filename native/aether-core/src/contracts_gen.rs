// AUTO-GENERATED from shared/contracts.schema.json — DO NOT EDIT.
// Regenerate with: node scripts/gen-contracts.mjs
//
// Pure-stdlib mirror of the cross-language wire contracts.
// `any` fields are represented as JSON-encoded `String`.

#[allow(dead_code)]
pub const SCHEMA_VERSION: &str = "2.0.0";

/// Health and capability handshake returned by aether-core ping.
#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq)]
pub struct PingResponse {
    /// Whether the command succeeded.
    pub ok: bool,
    /// Engine identifier (e.g. aether-core).
    pub engine: String,
    /// Engine semantic version.
    pub version: String,
    /// Supported command names.
    pub capabilities: Vec<String>,
    /// True when served by the JS fallback.
    pub fallback: Option<bool>,
}

/// Single file metadata record returned by workspace walking.
#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq)]
pub struct WalkFileEntry {
    /// POSIX-normalized relative path.
    pub path: String,
    /// File size in bytes.
    pub size: u64,
    /// Last modification timestamp in Unix ms. Wire JSON key: `mtimeMs`.
    pub mtime_ms: u64,
}

/// Result payload for the walk command.
#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq)]
pub struct WalkResult {
    pub ok: bool,
    pub files: Vec<WalkFileEntry>,
    /// True if maxFiles cap was hit.
    pub truncated: bool,
    pub fallback: Option<bool>,
    pub error: Option<String>,
}

/// Single text search match returned by workspace grep.
#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq)]
pub struct GrepMatch {
    /// POSIX-normalized relative path.
    pub path: String,
    /// 1-based line number.
    pub line: u64,
    /// 1-based column number.
    pub column: u64,
    /// Matched line text (truncated if long).
    pub text: String,
}

/// Result payload for the grep command.
#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq)]
pub struct GrepResult {
    pub ok: bool,
    pub matches: Vec<GrepMatch>,
    /// True if maxMatches or maxFiles cap was hit.
    pub truncated: bool,
    /// Execution duration in milliseconds. Wire JSON key: `durationMs`.
    pub duration_ms: u64,
    pub fallback: Option<bool>,
    pub error: Option<String>,
}

/// Redacted credential detection entry from scan_secrets.
#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq)]
pub struct SecretFinding {
    /// Detector category (e.g. openai_key, github_token).
    pub kind: String,
    /// 1-based line number.
    pub line: u64,
    /// Redacted line preview; never contains raw secrets.
    pub preview: String,
    /// Optional file path when scanning files.
    pub path: Option<String>,
}

/// Result payload for the scan_secrets command.
#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq)]
pub struct SecretsResult {
    pub ok: bool,
    pub findings: Vec<SecretFinding>,
    pub fallback: Option<bool>,
    pub error: Option<String>,
}

/// Result payload for CJK/ASCII/code-aware token estimation.
#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq)]
pub struct TokensResult {
    pub ok: bool,
    pub tokens: u64,
    pub chars: u64,
    pub lines: u64,
    pub fallback: Option<bool>,
    pub error: Option<String>,
}

/// Result payload for zero-token local N-gram prompt prediction.
#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq)]
pub struct PredictResult {
    pub ok: bool,
    pub suggestions: Vec<String>,
    /// Prediction source identifier (e.g. local_ngram).
    pub source: String,
    /// Execution duration in microseconds. Wire JSON key: `durationUs`.
    pub duration_us: u64,
    pub fallback: Option<bool>,
    pub error: Option<String>,
}

/// Health and circuit-breaker status of a single gateway upstream.
#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq)]
pub struct UpstreamStatus {
    pub url: String,
    pub healthy: bool,
    pub failures: u64,
    /// Wire JSON key: `cooldownUntilMs`.
    pub cooldown_until_ms: Option<u64>,
}

/// Unauthenticated liveness probe returned by GET /healthz.
#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq)]
pub struct GatewayHealthz {
    pub ok: bool,
    pub service: String,
    /// Wire JSON key: `uptimeMs`.
    pub uptime_ms: u64,
    /// Wire JSON key: `activeStreams`.
    pub active_streams: i64,
    pub subscribers: u64,
    pub upstreams: Vec<UpstreamStatus>,
}

/// Authenticated daemon hub status returned by GET /v1/status.
#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq)]
pub struct GatewayStatus {
    pub ok: bool,
    pub service: String,
    /// Wire JSON key: `schemaVersion`.
    pub schema_version: String,
    /// Wire JSON key: `uptimeMs`.
    pub uptime_ms: u64,
    /// Wire JSON key: `activeStreams`.
    pub active_streams: i64,
    pub subscribers: u64,
    /// Wire JSON key: `eventsPublished`.
    pub events_published: u64,
    pub upstreams: Vec<UpstreamStatus>,
}

/// Sanitized event envelope broadcast over the /v1/events SSE stream.
#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq)]
pub struct GatewayEvent {
    /// Wire JSON key: `type`.
    pub r#type: String,
    pub id: Option<String>,
    pub timestamp: i64,
    /// JSON-serializable event payload (redacted prior to broadcast). JSON-encoded value.
    pub data: String,
}

/// Request payload accepted by POST /v1/broadcast.
#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq)]
pub struct BroadcastRequest {
    /// Event type label emitted on the SSE stream. Wire JSON key: `type`.
    pub r#type: String,
    /// Optional caller-supplied event identifier.
    pub id: Option<String>,
    /// Event payload; sensitive keys are recursively redacted. JSON-encoded value.
    pub data: String,
}

/// Acknowledgement returned by POST /v1/broadcast.
#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq)]
pub struct BroadcastResponse {
    pub ok: bool,
    pub id: Option<String>,
    pub subscribers: u64,
}
