// Shared contract types for Aether polyglot workbench foundations.
// Consumed incrementally by app/tsconfig.electron.json (checkJs: true)
// and future TypeScript main-process modules.

export interface RustPingResult {
  ok: boolean
  engine: string
  version: string
  capabilities: string[]
  fallback?: boolean
}

export interface RustWalkFile {
  path: string
  size: number
  mtimeMs: number
}

export interface RustWalkResult {
  ok: boolean
  files: RustWalkFile[]
  truncated: boolean
  fallback?: boolean
  error?: string
}

export interface RustGrepMatch {
  path: string
  line: number
  column: number
  text: string
}

export interface RustGrepResult {
  ok: boolean
  matches: RustGrepMatch[]
  truncated: boolean
  durationMs: number
  fallback?: boolean
  error?: string
}

export interface RustSecretFinding {
  kind: string
  line: number
  preview: string
  path?: string
}

export interface RustScanSecretsResult {
  ok: boolean
  findings: RustSecretFinding[]
  fallback?: boolean
  error?: string
}

export interface RustEstimateTokensResult {
  ok: boolean
  tokens: number
  chars: number
  lines: number
  fallback?: boolean
  error?: string
}

export interface RustWalkOptions {
  root: string
  maxFiles?: number
  includeIgnored?: boolean
  skipHidden?: boolean
}

export interface RustGrepOptions {
  root: string
  query: string
  caseSensitive?: boolean
  extensions?: string[]
  maxMatches?: number
  maxFiles?: number
  includeIgnored?: boolean
  skipHidden?: boolean
}

export interface RustScanSecretsOptions {
  text?: string
  paths?: string[]
}

export interface GoGatewayUpstreamStatus {
  url: string
  healthy: boolean
  failures: number
  cooldownUntilMs?: number
}

export interface GoGatewayHealthz {
  ok: boolean
  service: string
  uptimeMs: number
  activeStreams: number
  subscribers: number
  upstreams: GoGatewayUpstreamStatus[]
}

export interface GoGatewayStartOptions {
  listen?: string
  token?: string
  upstreams?: string[]
  webhookSecret?: string
  cooldownMs?: number
  parentWatch?: boolean
  readyTimeoutMs?: number
}

export interface GoGatewayHandle {
  addr: string
  url: string
  pid: number | undefined
  binPath: string
  healthz: () => Promise<GoGatewayHealthz>
  stop: () => Promise<void>
}

// Terminal IPC contract (shared between main PTY/exec handlers and renderer xterm)
export interface TerminalCreateRequest {
  sessionId?: string | number
  cwd?: string
  shell?: string
  cols?: number
  rows?: number
}

export interface TerminalSessionInfo {
  id: string
  cwd: string
  pid?: number
  alive: boolean
}

export interface TerminalDataEvent {
  id: string
  data: string
}

// Prediction API contract (next-action / prompt completion suggestions)
export interface PredictionRequest {
  sessionId?: string | number
  prefix: string
  cwd?: string
  maxSuggestions?: number
}

export interface PredictionCandidate {
  text: string
  confidence: number
  source: 'history' | 'model' | 'heuristic'
}

export interface PredictionResponse {
  ok: boolean
  candidates: PredictionCandidate[]
  latencyMs?: number
}
