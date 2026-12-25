// AUTO-GENERATED from shared/contracts.schema.json — DO NOT EDIT.
// Regenerate with: node scripts/gen-contracts.mjs

export declare const SCHEMA_VERSION: "2.0.0"

/** Health and capability handshake returned by aether-core ping. */
export interface PingResponse {
  /** Whether the command succeeded. */
  ok: boolean
  /** Engine identifier (e.g. aether-core). */
  engine: string
  /** Engine semantic version. */
  version: string
  /** Supported command names. */
  capabilities: string[]
  /** True when served by the JS fallback. */
  fallback?: boolean
}

/** Single file metadata record returned by workspace walking. */
export interface WalkFileEntry {
  /** POSIX-normalized relative path. */
  path: string
  /** File size in bytes. */
  size: number
  /** Last modification timestamp in Unix ms. */
  mtimeMs: number
}

/** Result payload for the walk command. */
export interface WalkResult {
  ok: boolean
  files: WalkFileEntry[]
  /** True if maxFiles cap was hit. */
  truncated: boolean
  fallback?: boolean
  error?: string
}

/** Single text search match returned by workspace grep. */
export interface GrepMatch {
  /** POSIX-normalized relative path. */
  path: string
  /** 1-based line number. */
  line: number
  /** 1-based column number. */
  column: number
  /** Matched line text (truncated if long). */
  text: string
}

/** Result payload for the grep command. */
export interface GrepResult {
  ok: boolean
  matches: GrepMatch[]
  /** True if maxMatches or maxFiles cap was hit. */
  truncated: boolean
  /** Execution duration in milliseconds. */
  durationMs: number
  fallback?: boolean
  error?: string
}

/** Redacted credential detection entry from scan_secrets. */
export interface SecretFinding {
  /** Detector category (e.g. openai_key, github_token). */
  kind: string
  /** 1-based line number. */
  line: number
  /** Redacted line preview; never contains raw secrets. */
  preview: string
  /** Optional file path when scanning files. */
  path?: string
}

/** Result payload for the scan_secrets command. */
export interface SecretsResult {
  ok: boolean
  findings: SecretFinding[]
  fallback?: boolean
  error?: string
}

/** Result payload for CJK/ASCII/code-aware token estimation. */
export interface TokensResult {
  ok: boolean
  tokens: number
  chars: number
  lines: number
  fallback?: boolean
  error?: string
}

/** Result payload for zero-token local N-gram prompt prediction. */
export interface PredictResult {
  ok: boolean
  suggestions: string[]
  /** Prediction source identifier (e.g. local_ngram). */
  source: string
  /** Execution duration in microseconds. */
  durationUs: number
  fallback?: boolean
  error?: string
}

/** Health and circuit-breaker status of a single gateway upstream. */
export interface UpstreamStatus {
  url: string
  healthy: boolean
  failures: number
  cooldownUntilMs?: number
}

/** Unauthenticated liveness probe returned by GET /healthz. */
export interface GatewayHealthz {
  ok: boolean
  service: string
  uptimeMs: number
  activeStreams: number
  subscribers: number
  upstreams: UpstreamStatus[]
}

/** Authenticated daemon hub status returned by GET /v1/status. */
export interface GatewayStatus {
  ok: boolean
  service: string
  schemaVersion: string
  uptimeMs: number
  activeStreams: number
  subscribers: number
  eventsPublished: number
  upstreams: UpstreamStatus[]
}

/** Sanitized event envelope broadcast over the /v1/events SSE stream. */
export interface GatewayEvent {
  type: string
  id?: string
  timestamp: number
  /** JSON-serializable event payload (redacted prior to broadcast). */
  data: unknown
}

/** Request payload accepted by POST /v1/broadcast. */
export interface BroadcastRequest {
  /** Event type label emitted on the SSE stream. */
  type: string
  /** Optional caller-supplied event identifier. */
  id?: string
  /** Event payload; sensitive keys are recursively redacted. */
  data: unknown
}

/** Acknowledgement returned by POST /v1/broadcast. */
export interface BroadcastResponse {
  ok: boolean
  id?: string
  subscribers: number
}
