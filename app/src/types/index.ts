export interface Provider {
  id: number
  name: string
  api_url: string
  api_key: string
  api_format: string
  enabled: number
  created_at: string
}

export interface Model {
  id: number
  provider_id: number
  model_name: string
  is_primary: number
  display_name: string | null
  fallback_order: number | null
  context_window: number | null
  input_price_per_1k: number | null
  output_price_per_1k: number | null
  created_at: string
  // populated by join
  provider_name?: string
  api_url?: string
  api_key?: string
}

export interface PartialModel {
  provider_id: number
  model_name: string
  is_primary?: number
  display_name?: string | null
  fallback_order?: number | null
  context_window?: number | null
  input_price_per_1k?: number | null
  output_price_per_1k?: number | null
}

export interface Persona {
  id: number
  name: string
  prompt: string
  avatar: string | null
  created_at: string
}

export interface Session {
  id: number
  cwd?: string | null
  project_id?: number | null
  title: string | null
  persona_id: number | null
  created_at: string
  last_message?: string
  pinned: number
  archived?: number
  updated_at: string
}

export interface MemoryHit {
  id: number
  content: string
  type: string
  origin: string
  why: string
}

export interface Message {
  id: number
  session_id: number
  role: 'user' | 'assistant' | 'system'
  content: string
  created_at: string
  model_used: string | null
  provider_used: number | null
  token_count: number | null
  latency_ms: number | null
  status: 'success' | 'error' | 'fallback' | 'aborted'
  error_message: string | null
  arena_model?: string | null
  attachment?: { name: string; mime: string; kind: 'text' | 'image'; preview?: string; all?: Array<{ name: string; preview: string }> } | null
  file_summary?: string | null
  thinking_content?: string | null
  thinking_duration_ms?: number | null
  timeline_segments?: string | null
  memory_hits?: string | null
}

export type ViewType = 'chat' | 'arena' | 'settings' | 'models' | 'memory' | 'skills' | 'workspace'

export interface TestConnectionResult {
  success: boolean
  latencyMs?: number
  errorMessage?: string
}

export interface ArenaResult {
  model_id: number
  model_name: string
  provider_name: string
  content: string
  error?: string
  slot_index?: number
  latency_ms?: number
  variant?: string | null
  temperature?: number | null
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number; cost: number }
}

export interface ModelScore {
  id: number
  model_id: number
  intent: string
  score: number
  win_count: number
  total_count: number
  model_name: string
  provider_name: string
}

// Arena 2.0: personal benchmark suite (review P0-3)
export interface ArenaBenchmark {
  id: number
  name: string
  tasks: string[]
  model_ids: number[]
  last_run: string | null
  results: Record<number, { wins: number; runs: number; total_ms: number; total_cost: number }> | null
  created_at: string
}

// Arena 2.0 leaderboard: real-traffic metrics per model (from usage_log).
export interface ArenaModelMetrics {
  model_id: number
  model_name: string
  provider_name: string
  run_count: number
  avg_latency_ms: number | null
  total_cost_usd: number | null
  success_rate: number | null
}

export interface RouteResult {
  model_id: number
  model_name: string
  provider_id?: number
  api_url?: string
  api_key?: string
  route_reason: string
}


