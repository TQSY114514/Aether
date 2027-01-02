/// <reference types="vite/client" />

interface MarketServer {
  name: string
  title: string
  description: string
  version: string
  repositoryUrl: string | null
  installable: boolean
  config: { name: string; command: string; args: string[]; env: Record<string, string> } | null
}

// One row of the agent_execution_log audit table as returned by the
// usage:agent-history IPC (payload parsed into an object).
interface AgentExecutionTurn {
  id: number
  session_id: number
  turn_id: number
  created_at: string
  payload: {
    toolCalls: { name: string; args: unknown; result?: string; error?: string | null; latencyMs?: number }[]
    planId?: string | number | null
    planStatus?: string | null
    totalIterations?: number
    finalStatus?: string
  }
}

// Task status enum (7 states + legacy `pending` alias) — shared by task:*
// IPC shapes below. Mirrors app/electron/llm/eventTypes.js.
type TaskStatus7 = 'queued' | 'running' | 'plan' | 'paused' | 'done' | 'cancelled' | 'error' | 'pending'

// Structured rationale returned by model:suggest — the renderer localizes
// these fields (via i18n) instead of showing the raw English `reason` string.
interface ModelSuggestionReasonParts {
  task?: string
  taskLabel?: string
  confidence?: number
  lowConfidence?: boolean
  family?: string
  heuristic?: number
  eloScore?: number | null
  eloWins?: number
  eloTotal?: number
  eloReliable?: boolean
  eloSigma?: number | null
  arenaElo?: number | null
  useTools?: boolean
  reasonPickUsed?: boolean
  closeRace?: boolean
  gap?: number | null
  runnerUpName?: string | null
  secondary?: { type: string; label: string }[]
  ranked?: number
  noMatch?: boolean
}

interface ModelSuggestion {
  suggestedModelId: number | null
  reason: string
  reasonParts?: ModelSuggestionReasonParts
  heuristicScores?: { modelId: number; modelName: string; family: string; heuristic: number; eloScore: number | null; blended: number }[]
  confidence: number
}

interface Recipe {
  id: string
  category: string
  title: string
  description: string
  prompt: string
  suggestedMode?: 'ask' | 'auto' | 'plan'
  permissions?: string[]
  icon?: string
  custom?: boolean
  filePath?: string
}

interface ProjectConfig {
  defaultModel: string | null
  mode: 'ask' | 'auto' | 'plan' | null
  shadowWorkspace: boolean | null
  tools: {
    deny: string[]
    allow: string[]
  }
  toolchain?: {
    test: string | null
    lint: string | null
    format: string | null
    typecheck: string | null
    build: string | null
  }
  lsp?: Record<string, { command: string; args: string[] }>
  ignorePatterns: string[]
  redactPatterns?: string[]
  routingRules?: Array<{ match: string; model: string }>
  rules: string[]
  customConfigPath: string | null
}

interface FileChangeEntry {
  path: string
  added: number
  removed: number
  status: 'created' | 'modified' | 'deleted'
  diff?: string
}

interface TurnFileSummary {
  files: FileChangeEntry[]
  totalAdded: number
  totalRemoved: number
  fileCount: number
}

interface FsReadFileResult {
  ok: boolean
  content?: string
  size?: number
  truncated?: boolean
  binary?: boolean
  language?: string
  error?: string
}

interface GitDiffFile {
  path: string
  status: 'created' | 'modified' | 'deleted' | 'renamed'
  added: number
  removed: number
  diff: string
  staged?: boolean
  unstaged?: boolean
  untracked?: boolean
}

interface GitDiffResult {
  success: boolean
  isGitRepo?: boolean
  branch?: string
  baseBranch?: string
  files?: GitDiffFile[]
  error?: string
}

interface WorktreeEntry {
  path: string
  name: string
  head: string | null
  branch: string | null
  detached: boolean
  bare: boolean
  isMain: boolean
  isManaged: boolean
  dirty: boolean
  changedFiles: number
}

interface ReviewIssue {
  id: string
  severity: 'critical' | 'high' | 'medium' | 'low'
  dimension: string
  file: string
  line: number | null
  issue: string
  suggestion: string
}

interface BackgroundReviewItem {
  id: number
  sessionId: number | null
  title: string
  status: string
  cwd: string
  files: string[]
  issues: ReviewIssue[]
  summary: string
  error: string | null
  createdAt: string | null
  updatedAt: string | null
}

interface SubagentSummary {
  id: string
  childSessionId: number | null
  parentSessionId: number | null
  name: string
  role: string | null
  task: string
  status: string
  providerName: string | null
  providerId: string | number | null
  endpointKind: string | null
  modelId: string | null
  ttftMs: number | null
  latencyMs: number | null
  startedAt: number | null
  idleSinceLastActivityMs: number | null
  currentTool: string | null
  currentStatus: string | null
  swapHistory: any[]
  output: string | null
  error: string | null
  inputTokens: number
  outputTokens: number
  costUsd: number
  createdAt: string | null
}

interface SubagentTranscriptResult {
  ok: boolean
  messages: Array<{
    id?: number
    role: string
    content: string
    thinking_content?: string | null
    model_used?: string | null
    status?: string | null
    created_at?: string | null
  }>
  toolCalls: any[]
  liveThinkingTail: string
  liveOutputTail: string
  streamEvents: any[]
  error?: string
}

interface PendingQueueEntry {
  id: number
  content: string
  attachments: { name: string; mime: string; kind: 'text' | 'image' }[]
  createdAt: number
  frozenConfig: {
    modelId: number | null
    agentMode: string | null
    effortLevel: string | null
    thinkingEnabled: boolean | null
  } | null
}

interface Window {
  electronAPI: {
    provider: {
      list: () => Promise<Provider[]>
      get: (id: number) => Promise<Provider>
      create: (data: Omit<Provider, 'id' | 'created_at'>) => Promise<{ lastInsertRowid: number }>
      update: (id: number, data: Partial<Provider>) => Promise<void>
      delete: (id: number) => Promise<void>
      testConnection: (id: number) => Promise<TestConnectionResult>
      testLatency: (id: number, modelName?: string) => Promise<{ success: boolean; latencyMs: number; errorMessage?: string }>
      fetchModels: (id: number) => Promise<{ names: string[]; added: string[]; removed: string[] }>
      detectOllama: () => Promise<{ ok: boolean; providerId?: number; models?: string[]; recommended?: string | null; error?: string }>
      quota: (id: number) => Promise<ProviderQuota | null>
    }
    model: {
      list: (providerId: number) => Promise<Model[]>
      create: (data: Omit<Model, 'id' | 'created_at'>) => Promise<{ lastInsertRowid: number }>
      update: (id: number, data: Partial<Model>) => Promise<void>
      delete: (id: number) => Promise<void>
      fallbackChain: (providerId: number) => Promise<Model[]>
      listAll: () => Promise<Model[]>
      primary: () => Promise<{ id: number; provider_id: number } | null>
      suggest: (params: { sessionId: number; userMessage: string }) => Promise<ModelSuggestion>
    }
    persona: {
      list: () => Promise<Persona[]>
      create: (data: Omit<Persona, 'id' | 'created_at'>) => Promise<{ lastInsertRowid: number }>
      update: (id: number, data: Partial<Persona>) => Promise<void>
      delete: (id: number) => Promise<void>
      import: (data: any) => Promise<{ success: boolean; personId?: number; name?: string; error?: string }>
      export: (id: number) => Promise<any>
      getWorkspaceSoul: (workspaceRoot?: string | null) => Promise<{ path: string; fileName: string; name: string; prompt: string; avatar?: string; description?: string; isWorkspace: boolean } | null>
      writeWorkspaceSoul: (workspaceRoot: string, data: { name?: string; prompt?: string; avatar?: string | null; description?: string }) => Promise<{ success: boolean; path?: string; error?: string }>
      exportSoulMd: (id: number) => Promise<{ name: string; fileName: string; content: string } | null>
    }
    session: {
      list: () => Promise<Session[]>
      create: (data: any) => Promise<{ lastInsertRowid: number }>
      createAndSelect: (opts: { providerId?: number | null; modelId?: number | null; personaId?: number | null; cwd?: string | null; projectId?: number | null; project_id?: number | null }) => Promise<{ session: Session & { id: number; cwd?: string | null }; config: { providerId: number | null; modelId: number | null; personaId: number | null; cwd?: string | null }; messages: Message[] }>
      rename: (id: number, title: string) => Promise<void>
      pin: (id: number, pinned: number) => Promise<void>
      archive: (id: number, archived: number | boolean) => Promise<{ ok: boolean; id?: number; archived?: number; error?: string }>
      fork: (params: { sessionId: number; title?: string }) => Promise<{ id: number; title: string }>
      delete: (id: number) => Promise<{ ok: boolean; shadowRemoved?: boolean; error?: string } | void>
      touch: (id: number) => Promise<void>
      getConfig: (id: number) => Promise<{ providerId: number | null; modelId: number | null; personaId: number | null } | null>
      setConfig: (id: number, config: any) => Promise<void>
      setCwd: (id: number | string, cwd: string) => Promise<string>
      insights: (id: number | string) => Promise<{ ok: boolean; disabled?: boolean; size?: string; metrics?: Record<string, number>; findings?: { kind: string; severity: string; detail: string }[]; suggestions?: string[]; improvedPromptDraft?: string; error?: string }>
      digest: (opts: { sessionId: number | string; goal?: string; maxChars?: number }) => Promise<{ ok: boolean; disabled?: boolean; digest: string; error?: string }>
      onCwdChanged: (cb: (payload: { sessionId: number; cwd: string }) => void) => () => void
    }
    message: {
      list: (sessionId: number) => Promise<Message[]>
      update: (id: number, data: Partial<Message>) => Promise<void>
      deleteAfter: (sessionId: number, afterId: number) => Promise<void>
      deleteArena: (sessionId: number) => Promise<void>
      addNormal: (msg: any) => Promise<{ lastInsertRowid: number }>
    }
    chat: {
      send: (params: { sessionId: number; content: string; modelId: number; mode?: string; personaId?: number | null; regenerate?: boolean; attachments?: { name: string; mime: string; dataUrl: string }[]; useTools?: boolean; agentMode?: 'off' | 'plan' | 'act' | 'ask' | 'auto_confirm' | 'auto' | 'yolo' | 'custom' | 'explore' | 'workspace' | 'auto_review' | 'unrestricted'; effortLevel?: 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'max'; thinkingEnabled?: boolean; genParams?: { maxTokens?: number; temperature?: number; topP?: number }; systemPrefix?: string }) => Promise<{ messageId: number; queued?: boolean; error?: string; aborted?: boolean; modelSuggestion?: ModelSuggestion | null; usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number; cost: number; model_name: string; provider_name: string } }>
      complete: (params: { content: string; modelId?: number | null; sessionId?: number | null; context?: string; systemPrefix?: string }) => Promise<{ content?: string; sessionId?: number; messageId?: number; error?: string }>
      onChunk: (callback: (payload: { messageId: number; delta: string; done: boolean; sessionId?: number; depth?: number; seq?: number }) => void) => () => void
      onToolCall: (callback: (payload: { messageId: number; sessionId: number; seq?: number; tool: { callId?: string | null; id?: string | null; name: string; args: any; result: string | null; error: string | null; failure_kind?: string | null; recovery_hint?: { action: string; hint: string } | null; risk?: string | null; latencyMs?: number | null; startedAt?: number | null; checkpointId?: number | null; diff?: string | null; after_snapshot?: { path: string; content: string; truncated: boolean } | null; exitCode?: number | null; commandFailed?: boolean; timedOut?: boolean; added?: number | null; removed?: number | null; depth?: number | null } }) => void) => () => void
      onPlanStep: (callback: (payload: { messageId: number; sessionId: number; seq?: number; step: { step: number; depth: number; assistantText: string; kind?: 'plan' | 'act' | 'observe' } }) => void) => () => void
      onPlanSnapshot: (callback: (payload: { messageId: number; sessionId: number; plan: { id: string; description: string; tasks: { id: string; description: string; status: string; result?: string | null }[] } }) => void) => () => void
      onTodoUpdate: (callback: (payload: { messageId: number; sessionId: number; todos: { content: string; status: 'pending' | 'in_progress' | 'completed'; activeForm?: string }[] }) => void) => () => void
      onSubagentEvent: (callback: (payload: { messageId: number; sessionId: number; event: { type: 'start' | 'done' | 'error' | 'tool_call' | 'status' | string; id: string; index?: number; task?: string; status?: 'running' | 'done' | 'error' | 'completed' | 'failed' | 'cancelled' | 'stalled_suspected'; startedAt?: number; latencyMs?: number; output?: string; error?: string; childSessionId?: number; taskId?: number; name?: string; tool?: any; text?: string; providerName?: string; providerId?: string | number; endpointKind?: string; baseUrlCategory?: string; modelId?: string; ttftMs?: number | null; idleSinceLastActivityMs?: number; idleSeconds?: number; swapHistory?: any[]; recentThinkingTail?: string; recentTextTail?: string; liveThinkingTail?: string; liveOutputTail?: string; streamEvents?: any[]; events?: any[] } }) => void) => () => void
      onStatus: (callback: (payload: { messageId: number; sessionId: number; text: string; kind?: string }) => void) => () => void
      onQuestion: (callback: (payload: { reqId: string; sessionId: number; questions: { question: string; header?: string; options: { label: string; description?: string }[] }[] }) => void) => () => void
      onQuestionExpired: (callback: (payload: { reqId: string }) => void) => () => void
      replyQuestion: (payload: { reqId: string; answers: { question: string; answer: string }[] }) => Promise<boolean>
      onPermissionRequest: (callback: (payload: { reqId: string; messageId: number; sessionId: number; name: string; args: any; risk: 'safe' | 'dangerous'; reason?: string; impact?: { summary?: string; severity?: string; affectedFiles?: string[]; command?: string; riskTags?: string[]; rollback?: string; alternatives?: string } | null }) => void) => () => void
      onPermissionExpired: (callback: (payload: { reqId: string }) => void) => () => void
      replyPermission: (payload: { reqId: string; allowed: boolean; remember?: boolean | string }) => Promise<boolean>
      listPermissionRules: (sessionId?: number | string) => Promise<{ session: { sessionId?: number | string; key: string; tool?: string; ruleKey?: string; decision: string }[]; persisted: { tool: string; ruleKey: string; decision: string; sessionIds?: number[] | null; key: string }[] }>
      savePermissionRule: (name: string, ruleKey: string, decision?: string, sessionIds?: number[] | null) => Promise<{ ok: boolean; error?: string }>
      removePermissionRule: (name: string, ruleKey: string, opts?: { sessionId?: number | string; scope?: 'session' | 'persisted'; key?: string }) => Promise<{ ok: boolean }>
      applyPermissionPreset: (preset: 'safe_git' | 'test_runners' | 'read_tools') => Promise<{ ok: boolean; added: number }>
      dryRunPermission: (opts: { command: string; mode?: string; sessionId?: number | string }) => Promise<{ decision: string; matchedRule: string | null; reason: string; hint: string | null }>
      onToolStream: (callback: (payload: { messageId: number; sessionId: number; text: string; done: boolean }) => void) => () => void
      onHabitProposed: (callback: (payload: { key: string; imperative: string; reason: string }) => void) => () => void
      confirmHabit: (key: string) => Promise<{ ok: boolean }>
      dismissHabit: (key: string) => Promise<{ ok: boolean }>
      onHabitSuggestion: (callback: (payload: { key: string; imperative: string; reason: string }[]) => void) => () => void
      onContextBudget: (callback: (payload: { text: string }) => void) => () => void
      stop: (sessionId: number) => Promise<void>
      inject: (payload: { sessionId: number; content: string; attachments?: { name: string; mime: string; kind: 'text' | 'image' }[]; frozenConfig?: { modelId?: number | null; agentMode?: string | null; effortLevel?: string | null; thinkingEnabled?: boolean | null } }) => Promise<{ queued: boolean; item?: PendingQueueEntry }>
      onInjectionQueued: (callback: (payload: { sessionId: number; content: string; item?: PendingQueueEntry }) => void) => () => void
      queueList: (sessionId: number) => Promise<{ items: PendingQueueEntry[] }>
      queueReorder: (payload: { sessionId: number; fromIndex: number; toIndex: number }) => Promise<{ ok: boolean; items: PendingQueueEntry[] }>
      queueUpdate: (payload: { sessionId: number; id: number; content: string }) => Promise<{ ok: boolean; items: PendingQueueEntry[] }>
      queueRemove: (payload: { sessionId: number; id: number }) => Promise<{ ok: boolean; items: PendingQueueEntry[] }>
      queueSteer: (payload: { sessionId: number; id: number }) => Promise<{ ok: boolean; steered: boolean; items: PendingQueueEntry[] }>
      onQueueUpdated: (callback: (payload: { sessionId: number; items: PendingQueueEntry[] }) => void) => () => void
      onToolLoopStart: (callback: (payload: { sessionId: number }) => void) => () => void
      onToolLoopEnd: (callback: (payload: { sessionId: number }) => void) => () => void
      onUsage: (callback: (payload: { sessionId: number; messageId: number; inputTokens: number; outputTokens: number; costUsd: number; cacheReadTokens?: number; cacheWriteTokens?: number; tokensPerSec?: number }) => void) => () => void
      compact: (sessionId: number) => Promise<{ ok: boolean; beforeCount?: number; afterCount?: number; beforeTokens?: number; afterTokens?: number; error?: string }>
      onThinkingStart: (callback: (payload: { messageId: number; sessionId: number; startedAt?: number; depth?: number; seq?: number }) => void) => () => void
      onThinkingEnd: (callback: (payload: { messageId: number; sessionId: number; durationMs?: number; depth?: number; seq?: number }) => void) => () => void
      onThinkingChunk: (callback: (payload: { messageId: number; delta: string; done?: boolean; sessionId?: number; depth?: number; seq?: number }) => void) => () => void
      onTurnSummary: (callback: (payload: { messageId: number; sessionId: number; fileSummary: TurnFileSummary | null }) => void) => () => void
      onMemorySaved: (callback: (payload: { sessionId: number; added: number; solidified: number; total: number; text: string; previews: string[] }) => void) => () => void
      onMemoryHits: (callback: (payload: { sessionId: number; messageId: number; hits: MemoryHit[] }) => void) => () => void
      onDistillableWorkflow: (callback: (payload: { sessionId: number; topic: string; clusterIds: number[] }) => void) => () => void
      onSkillPatched: (callback: (payload: { skillName: string; action: string; text: string }) => void) => () => void
      test: (opts?: { cwd?: string; sessionId?: number | string; args?: string }) => Promise<{
        ok: boolean
        passed?: boolean
        command?: string
        output?: string
        exitCode?: number | null
        timedOut?: boolean
        durationMs?: number
        projectType?: string
        suggestedRepairPrompt?: string | null
        error?: string
      }>
      lint: (opts?: { cwd?: string; sessionId?: number | string; args?: string }) => Promise<{
        ok: boolean
        clean?: boolean
        command?: string
        output?: string
        exitCode?: number | null
        timedOut?: boolean
        durationMs?: number
        projectType?: string
        suggestedRepairPrompt?: string | null
        error?: string
      }>
      askSide: (params: { sessionId: number; question: string; modelId?: number | string }) => Promise<{ ok: boolean; answer?: string; error?: string }>
      stopSide: (sessionId: number) => Promise<{ ok: boolean }>
      onSideChunk: (callback: (payload: { sessionId: number; delta: string; done: boolean; fullContent?: string; error?: string }) => void) => () => void
      fork: (params: { sessionId: number; messageId?: number | null; title?: string }) => Promise<{ id: number; title: string }>
      handoffDraft: (params: { sessionId: number; goal?: string }) => Promise<{ ok: boolean; title?: string; draftPrompt?: string; source?: 'llm' | 'fallback'; modelUsed?: string | null; error?: string }>
      handoffCommit: (params: { sessionId: number; prompt: string; title?: string | null; modelId?: number | null; insertInitialMessage?: boolean }) => Promise<{ ok: boolean; id?: number; sessionId?: number; parentSessionId?: number; title?: string; initialPrompt?: string; error?: string }>
      predictNextPrompt: (sessionId: number | string, modelId?: number | string | null) => Promise<{ suggestion: string; alternatives?: string[] }>
    }
    arena: {
      send: (params: { sessionId: number; content: string; modelIds: number[]; personaId?: number | null; temperatures?: number[] | null }) => Promise<{ results: ArenaResult[]; cancelled?: boolean }>
      vote: (data: { prompt: string; winnerModelId: number | null; winnerModelName: string; loserModelIds: number[]; loserModelNames: string[]; intent?: string }) => Promise<{ success: boolean }>
      scores: () => Promise<ModelScore[]>
      metrics: () => Promise<ArenaModelMetrics[]>
      stop: (sessionId?: number) => Promise<void>
      benchmarkList: () => Promise<ArenaBenchmark[]>
      benchmarkSave: (data: { id?: number | null; name: string; tasks: string[]; modelIds: number[] }) => Promise<{ id: number; error?: string }>
      benchmarkDelete: (id: number) => Promise<{ ok: boolean; error?: string }>
      benchmarkRun: (data: { id: number; modelIds: number[] }) => Promise<{ lastRun: string; models: Record<number, { model_name: string; provider_name: string }>; results: Record<number, { wins: number; runs: number; total_ms: number; total_cost: number }>; error?: string }>
      benchmarkStop: (id: number) => Promise<void>
      benchmarkTemplates: () => Promise<{ id: string; name: string; description: string; tasks: any[] }[]>
      objectiveRun: (data: { runId: string; prompt: string; verifyCommand: string; cwd?: string; modelIds: number[]; expectedExitCode?: number; timeoutMs?: number; updateScores?: boolean }) => Promise<{ prompt: string; verifyCommand: string; aborted: boolean; baselineAlreadyPassed: boolean; winnerId: number | null; winnerName: string | null; winnerPatch?: string | null; isTie: boolean; models: Array<{ modelId: number; modelName: string; providerName?: string; passed: boolean; aborted: boolean; exitCode: number; stdout: string; stderr: string; durationMs: number; latencyMs: number; cost: number | null; usageKnown?: boolean; costKnown?: boolean; tokens: number; rawResponse?: string; patchApplied: boolean; filesModified: string[] }>; eloUpdated: boolean; timestamp: string; error?: string }>
      objectiveStop: (data: { runId: string }) => Promise<{ ok: boolean; error?: string }>
      autoRoute: (params?: { prompt?: string; intent?: string }) => Promise<{ intent: string; model_id: number; model_name: string; provider_id: number; provider_name: string; route_reason: string } | null>
      applyPatch: (data: { sessionId?: number | null; content: string; cwd?: string; dryRun?: boolean; expectedHashes?: Record<string, string | null>; modelId?: string | number | null; modelName?: string | null; providerName?: string | null; taskType?: string }) => Promise<{ ok: boolean; dryRun?: boolean; appliedCount?: number; filesModified?: string[]; conflicts?: string[]; beforeHashes?: Record<string, string>; previews?: Array<{ path: string; beforeHash: string | null; afterHash: string | null; before: string; after: string }>; staleFiles?: Array<{ path: string; expected: string | null; actual: string | null }>; error?: string }>
      inferVerify: (data?: { sessionId?: number | null; cwd?: string }) => Promise<{ ok: boolean; workspaceRoot?: string; commands: { command: string; source: string; confidence?: string }[]; error?: string }>
      runEvolution: (data: { sessionId?: number | null; cwd?: string; goal: string; verifyCommand?: string; spendCapUsd?: number; allowedModels?: string[]; modelIds?: number[]; confirmed: boolean; acceptanceCriteria?: string }) => Promise<{ ok: boolean; disabled?: boolean; runId?: string; winner?: any; ranked?: any[]; archivedRefs?: any[]; rejectedCount?: number; spendCapHit?: boolean; spendUnknown?: boolean; spentUsd?: number; aborted?: boolean; error?: string }>
      stopEvolution: (sessionId?: number | null) => Promise<{ ok: boolean; stopped: boolean }>
      listEvolutionRefs: (data?: { sessionId?: number | null; cwd?: string; runId?: string }) => Promise<{ ok: boolean; refs: { ref: string; commitHash: string }[]; error?: string }>
      evidenceSummary: (data?: { taskType?: string; minSamples?: number }) => Promise<{ ok: boolean; outcome: 'winner' | 'tie' | 'no_valid_candidate' | 'insufficient_evidence'; taskType: string; winner: any; tiedModels: string[]; allowManualPick: boolean; summary: string; models: any[]; error?: string }>
      onModelDone: (callback: (payload: { sessionId: number; result: ArenaResult }) => void) => () => void
    }
    mcp: {
      list: () => Promise<{ id: number; name: string; command: string; args: string[]; env: Record<string, string>; enabled: number }[]>
      create: (data: { name: string; command: string; args?: string[]; env?: Record<string, string>; enabled?: number }) => Promise<{ lastInsertRowid?: number; cancelled?: boolean; error?: string }>
      update: (id: number, data: Partial<{ name: string; command: string; args: string[]; env: Record<string, string>; enabled: number }>) => Promise<{ success: boolean }>
      delete: (id: number) => Promise<{ success: boolean }>
      connect: (id: number) => Promise<{ success: boolean; tools?: { name: string; description: string; risk: string }[]; error?: string }>
      status: () => Promise<{ connected: string[] }>
    }
    market: {
      list: () => Promise<{ servers: MarketServer[] }>
      search: (query: string) => Promise<{ servers: MarketServer[] }>
      install: (entry: MarketServer | { name: string; command: string; args?: string[]; env?: Record<string, string> }) => Promise<{ success: boolean; id?: number; error?: string; cancelled?: boolean }>
    }
    settings: {
      get: (key: string) => Promise<string | null>
      set: (key: string, value: string) => Promise<void>
      getAll: () => Promise<Record<string, string>>
      reset: () => Promise<{ success: boolean }>
      import: (data: Record<string, string>) => Promise<{ success: boolean }>
      onChanged: (callback: (key: string | null, value: string | null) => void) => () => void
    }
    flags: {
      list: () => Promise<{ key: string; default: boolean; value: string | null; enabled: boolean; category: string; description: string }[]>
      set: (key: string, value: boolean | string) => Promise<{ ok: boolean; key?: string; value?: string; error?: string }>
      safeMode: () => Promise<{ ok: boolean; written: { key: string; value: string }[] }>
      onChanged: (callback: (key: string, value: string) => void) => () => void
    }
    mainLog: {
      onEntry: (callback: (entry: { level: string; time: string; msg: string }) => void) => () => void
    }
    memory: {
      list: (opts?: { workspace?: string }) => Promise<{ id: number; content: string; type: string; created_at: string; access_count: number; last_accessed_at: string | null; source_session_id: number | null; confidence: number; conflicts_with: number | null; origin: string; workspace?: string | null }[]>
      create: (data: { content: string; type?: string; source_session_id?: number | null; workspace?: string | null }) => Promise<{ lastInsertRowid: number }>
      update: (id: number, data: { content: string }) => Promise<void>
      delete: (id: number) => Promise<void>
      conflicts: () => Promise<{ memoryId: number; content: string; conflictingId: number; conflictingContent: string }[]>
      conflictResolve: (keepId: number, removeId: number) => Promise<{ ok: boolean }>
      access: (id: number) => Promise<void>
      dedupe: () => Promise<{ removed: number }>
      projectWorkspace: (workspace?: string | null) => Promise<{ success: boolean; path?: string; count: number; updated: boolean; error?: string }>
      syncFromFile: (workspace?: string | null) => Promise<{ success: boolean; added: number; removed: number; total: number; error?: string }>
      fileStatus: (workspace?: string | null) => Promise<{ exists: boolean; path: string; mtime: number | null; lineCount: number }>
      pinToAgentsMd: (args: { id: number; content: string; workspace?: string | null }) => Promise<{ success: boolean; targetFile?: string; error?: string }>
      distillSkill: (args: { sessionId: number; clusterIds?: number[] }) => Promise<{ success: boolean; draft?: any; error?: string }>
      consolidate: (opts?: { scopeKey?: string | null; scopeKeys?: (string | null)[] }) => Promise<{ ok: boolean; skipped?: string; yielded?: boolean; consolidated: number; workspaces: number; digestIds?: number[]; errors?: { workspace: string | null; error: string }[]; error?: string }>
      dreamHistory: () => Promise<{ ok: boolean; runs: { id: string; timestamp: string; workspace: string | null; digestId: number | null; count: number; candidateCount: number; rolledBack?: boolean; rolledBackAt?: string }[]; error?: string }>
      dreamRollback: (runId: string) => Promise<{ ok: boolean; id?: string; restored?: number; error?: string }>
    }
    learning: {
      overview: () => Promise<{
        memory: { total: number; assistant: number; user: number; external: number }
        autoSkills: number
        evolution: number
        habits: { total: number; recent: { key: string; imperative: string; occurrences: number }[] }
        replay: { total: number; top: { signature: string; tools: string; count: number }[] }
      }>
      recentAudit: (limit?: number) => Promise<{ id: number; session_id: number; turn_id: number; payload: any; created_at: string }[]>
    }
    kg: {
      graph: (opts?: { nodeLimit?: number; edgeLimit?: number }) => Promise<{ nodes: { id: string; label: string; type: string }[]; edges: { source: string; target: string; relation: string; confidence: number }[] }>
      deleteNode: (entity: string) => Promise<{ ok: boolean; removed?: number; entity?: string; error?: string }>
      renameNode: (entity: string, newEntity: string) => Promise<{ ok: boolean; entity?: string; error?: string }>
      addRelation: (from: string, to: string, relation: string, confidence?: number) => Promise<{ ok: boolean; error?: string }>
      deleteRelation: (from: string, to: string, relation?: string) => Promise<{ ok: boolean; removed?: number; error?: string }>
      wikiArticle: (entity: string) => Promise<{ entity: string; type: string; markdown: string; outgoing: { to: string; relation: string; confidence: number }[]; backlinks: { from: string; relation: string; confidence: number }[]; memories: string[] }>
    }
    background: {
      set: (dataUrl: string | null) => Promise<{ success: boolean; hasImage?: boolean; error?: string }>
      get: () => Promise<string | null>
    }
    gateway: {
      info: () => Promise<{ enabled: boolean; port: number; token: string | null; running: boolean }>
      setEnabled: (enabled: boolean) => Promise<{ ok: boolean; running: boolean }>
    }
    system: {
      pickDirectory: () => Promise<string | null>
      getAutoLaunch: () => Promise<{ enabled: boolean }>
      setAutoLaunch: (enabled: boolean) => Promise<{ ok: boolean; enabled?: boolean; error?: string }>
      notify: (data: { title?: string; body?: string; sessionId?: number; taskId?: string }) => Promise<{ ok: boolean; error?: string }>
      clipboardWrite: (text: string) => Promise<{ ok: boolean; error?: string }>
      clipboardRead: () => Promise<{ ok: boolean; text?: string; error?: string }>
      clipboardWriteImage: (source: string) => Promise<{ ok: boolean; error?: string }>
      saveImage: (opts: { source: string; defaultName?: string }) => Promise<{ ok: boolean; filePath?: string; canceled?: boolean; error?: string }>
      readLocalImage: (targetPath: string) => Promise<{ ok: boolean; dataUrl?: string; error?: string }>
      registerFileAssociations: () => Promise<{ ok: boolean; error?: string }>
      setTitleBarOverlay: (opts?: { color?: string; symbolColor?: string; height?: number }) => Promise<{ ok: boolean; error?: string }>
      onSwitchSession: (cb: (payload: { sessionId: number; taskId?: string }) => void) => () => void
      doctor: (opts?: { cwd?: string; sessionId?: number | string }) => Promise<{
        timestamp: string
        overallStatus: 'healthy' | 'warning' | 'degraded'
        summary: { total: number; passes: number; warnings: number; failures: number }
        runtime: any
        tools: any
        database: any
        workspace: any
        providers: any[]
        checks: Array<{ category: string; name: string; status: 'pass' | 'warn' | 'fail'; message: string }>
        markdownReport: string
        error?: string
      }>
      encryptionStatus: () => Promise<{ ok: boolean; available: boolean; error?: string }>
      openPath: (targetPath: string, opts?: { sessionId?: number | null }) => Promise<{ ok: boolean; error?: string }>
      showItemInFolder: (targetPath: string) => Promise<{ ok: boolean; error?: string }>
    }
    config: {
      export: (opts?: { includeSecrets?: boolean }) => Promise<{ success: boolean; bundle?: any; error?: string }>
      import: (bundle: any) => Promise<{ success: boolean; created?: { providers: number; models: number; personas: number }; skipped?: { providers: number; models: number; personas: number }; error?: string }>
      importExternal: () => Promise<{ created: { providers: number; models: number }; skipped: string[]; errors: string[] }>
      getProject: (workspaceRoot?: string) => Promise<ProjectConfig>
    }
    protocol: {
      // aetherai:// 协议事件(todo 17): open(workspace 路径) / tui / new / chat
      onOpen: (callback: (payload: { action: string; workspace?: string; raw?: string }) => void) => () => void
    }
    fs: {
      listDir: (dir: string, sessionId?: number | null) => Promise<{ ok: boolean; dir?: string; entries?: { name: string; isDir: boolean }[]; error?: string }>
      readFile: (filePath: string, opts?: { sessionId?: number; maxBytes?: number }) => Promise<FsReadFileResult>
      writeFile: (filePath: string, content: string, opts?: { sessionId?: number }) => Promise<{ ok: boolean; error?: string }>
    },
    agent: {
      getWorkspace: (sessionId?: number) => Promise<string>
      setWorkspace: (opts: { dir?: string | null; sessionId?: number }) => Promise<{ success: boolean; root: string }>
      hasProjectInstructions: (sessionId?: string | number) => Promise<{ has: boolean; fileName: string | null; rulesCount?: number; rules?: string[] }>
      reindexProject: () => Promise<{ ok: boolean; stats?: { totalFiles: number; totalEdges: number; languages: string[] }; error?: string }>
      listCheckpoints: (sessionId: number) => Promise<{ id: number; sessionId: number; turnId: number; stepIndex: number; meta: Record<string, unknown>; createdAt: string }[]>
      getCheckpoint: (id: number) => Promise<{ id: number; sessionId: number; turnId: number; stepIndex: number; messages: unknown[]; toolTrace: unknown[]; meta: Record<string, unknown>; createdAt: string } | null>
      deleteCheckpoint: (id: number) => Promise<{ ok: boolean }>
      cleanupCheckpoints: (sessionId: number) => Promise<{ ok: boolean }>
      getAuditLog: (sessionId: number, limit?: number) => Promise<{ id: number; session_id: number; turn_id: number; payload: any; created_at: string }[]>
      takeoverReconcile: (opts: { sessionId: number; taskId: string; cwd?: string }) => Promise<{ ok: boolean; disabled?: boolean; confirmed?: any[]; unknownNeedsReview?: any[]; modifiedExternally?: any[]; hasBlockers?: boolean; error?: string }>
      takeoverPrepare: (opts: { sessionId: number; taskId: string; reason: string; cwd?: string; workspaceRoot?: string; sourceProvider?: any; targetProvider?: any; targetModel?: any; messages?: any[]; goal?: string; constraints?: string[]; artifacts?: any[]; nextStep?: string }) => Promise<{ ok: boolean; disabled?: boolean; mode?: string; reason?: string; reconciliation?: any; packet?: any; sanitized?: any; userMessageDelta?: number; canExecuteImmediately?: boolean; outboundSent?: boolean; error?: string }>
    }
    git: {
      undo: (opts?: string | { cwd?: string; sessionId?: string | number }) => Promise<{ success: boolean; message?: string; undoneCommit?: string | null; error?: string }>
      status: (opts?: string | { cwd?: string; sessionId?: string | number }) => Promise<{ success: boolean; root?: string | null; branch?: string; dirtyCount?: number; status?: string; recent?: string; error?: string }>
      setAutoCommit: (enabled: boolean) => Promise<{ success: boolean; enabled: boolean }>
      getAutoCommit: () => Promise<{ enabled: boolean }>
      craftCommitMessage: (opts?: string | { cwd?: string; sessionId?: string | number }) => Promise<{ success: boolean; suggestedMessage?: string; files?: string[]; error?: string }>
      commit: (opts: { message: string; files?: string[]; cwd?: string; sessionId?: string | number }) => Promise<{ success: boolean; commitHash?: string | null; message?: string; error?: string }>
      getDiffForReview: (opts?: { cwd?: string; sessionId?: string | number; targetRef?: string; maxDiffLines?: number; focus?: string }) => Promise<{
        success: boolean
        branch?: string
        commitHash?: string
        isClean?: boolean
        scopeDesc?: string
        statSummary?: string
        diffText?: string
        isTruncated?: boolean
        totalDiffLines?: number
        suggestedReviewPrompt?: string
        error?: string
      }>
      diff: (opts?: { cwd?: string; sessionId?: number | string; scope?: 'unstaged' | 'staged' | 'all' | 'branch' | 'last-turn'; baseBranch?: string }) => Promise<GitDiffResult>
      stage: (opts?: { cwd?: string; sessionId?: number | string; files?: string[]; patch?: string; all?: boolean }) => Promise<{ success: boolean; error?: string }>
      unstage: (opts?: { cwd?: string; sessionId?: number | string; files?: string[]; patch?: string; all?: boolean }) => Promise<{ success: boolean; error?: string }>
      revert: (opts?: { cwd?: string; sessionId?: number | string; files?: string[]; patch?: string; all?: boolean }) => Promise<{ success: boolean; error?: string }>
      prs: (opts?: { cwd?: string; sessionId?: number | string; limit?: number; state?: 'open' | 'closed' | 'merged' | 'all' }) => Promise<{
        success: boolean
        available: boolean
        prs: Array<{
          number: number
          title: string
          state: 'OPEN' | 'CLOSED' | 'MERGED' | string
          url: string
          headRefName?: string
          updatedAt?: string
          isDraft?: boolean
        }>
        error?: string
      }>
      autoDeliveryGet: (sessionId: number) => Promise<{ ok: boolean; config: AutoDeliveryConfig }>
      autoDeliverySet: (payload: { sessionId: number; enabled?: boolean; allowAutoMerge?: boolean; prNumber?: number | null }) => Promise<{ ok: boolean; disabled?: boolean; config?: AutoDeliveryConfig; error?: string }>
      autoDeliveryEvaluate: (payload: { sessionId: number; sessionBusy?: boolean; pr?: { number?: number; state?: string; isDraft?: boolean; ciStatus?: string; mergeable?: string } | null }) => Promise<{ ok: boolean; disabled?: boolean; action: string; dropStale: boolean; reason: string; prompt: string | null; pendingAction?: any }>
    }
    model: {
      routeTier: (params: { taskType: string; userMessage: string }) => Promise<{ tier: string; modelName: string | null; modelId: number | null; rationale: string; eloScore: number | null; autoMode: boolean }>
    }
    skills: {
      list: () => Promise<{ name: string; description: string; filePath: string; metadata?: Record<string, string>; usage?: { count: number; lastUsedAt: string | null } }[]>
      rescan: () => Promise<{ success: boolean; count: number }>
      stats: () => Promise<{ name: string; totalUses: number; successes: number; successRate: number; lastResult: boolean }[]>
      record: (name: string, success: boolean) => Promise<{ ok: boolean }>
      autoDraft: (name: string, description?: string) => Promise<{ ok: boolean; error?: string }>
      getUsage: () => Promise<{ name: string; use_count: number; last_used_at: string | null; state: string; pinned: number; created_by: string; patch_count: number; last_viewed_at: string | null; archived_at: string | null }[]>
      updateState: (name: string, state: string) => Promise<{ ok: boolean }>
      pin: (name: string, pinned: boolean) => Promise<{ ok: boolean }>
      importDir: () => Promise<{ ok: boolean; count?: number; error?: string }>
      importUrl: (source: string) => Promise<{ ok: boolean; name?: string; filePath?: string; resolvedUrl?: string; error?: string }>
      drafts: {
        list: (opts?: { projectScope?: string }) => Promise<Array<{ id: number; projectScope: string; skillName: string; version: number; versionCount: number; status: string; body: string; evidencePassed: boolean; hadRedaction: boolean; createdAt: string }>>
        enable: (opts: { projectScope: string; skillName: string; userApproved: boolean }) => Promise<{ ok: boolean; status?: string; error?: string }>
        disable: (opts: { projectScope: string; skillName: string }) => Promise<{ ok: boolean; status?: string; error?: string }>
        rollback: (opts: { projectScope: string; skillName: string }) => Promise<{ ok: boolean; newVersion?: number; restoredSourceVersion?: number; error?: string }>
      }
    }
    recipe: {
      list: (workspaceRoot?: string) => Promise<Recipe[]>
      get: (id: string, workspaceRoot?: string) => Promise<Recipe | null>
    }
    search: {
      messages: (query: string, sessionId?: number) => Promise<{ id: number; session_id: number; role: string; content: string; model_used: string | null; created_at: string; session_title?: string; terms?: string[] }[]>
      memories: (query: string) => Promise<{ id: number; content: string; type: string; created_at: string; source_session_id: number | null; confidence: number; terms?: string[] }[]>
      files: (query: string, root?: string) => Promise<{ relPath: string; absPath: string; size: number; ext: string; modified: number }[]>
      unified: (query: string, opts?: { sessionId?: number; root?: string; limit?: number }) => Promise<{
        messages: { id: number; session_id: number; role: string; content: string; model_used: string | null; created_at: string; session_title?: string; terms?: string[] }[]
        memories: { id: number; content: string; type: string; created_at: string; source_session_id: number | null; confidence: number; terms?: string[] }[]
        files: { relPath: string; absPath: string; size: number; ext: string; modified: number; terms?: string[] }[]
      }>
    }
    commands: {
      list: () => Promise<{ id: string; name: string; description: string; prompt: string }[]>
      rescan: () => Promise<{ success: boolean; count: number }>
    }
    updater: {
      check: () => Promise<{ currentVersion?: string; updateInfo?: { version?: string } | null; downloaded?: boolean; error?: string }>
      install: () => Promise<boolean>
      status: () => Promise<{ currentVersion?: string; updateInfo?: { version?: string } | null; downloaded?: boolean }>
      onUpdateAvailable: (cb: (p: { version: string }) => void) => () => void
      onUpdateDownloaded: (cb: (p: { version: string }) => void) => () => void
      onProgress: (cb: (p: { percent: number }) => void) => () => void
      onUpToDate: (cb: (p: { version: string }) => void) => () => void
      onError: (cb: (p: { message: string }) => void) => () => void
    }
    usage: {
      stats: (range?: { since?: string; until?: string }) => Promise<{ requests: number; prompt_tokens: number; completion_tokens: number; total_tokens: number; cache_read_tokens: number; cache_creation_tokens: number; cost: number; latency_avg: number }>
      byProvider: (range?: { since?: string; until?: string }) => Promise<{ provider_name: string; requests: number; total_tokens: number; cost: number }[]>
      byModel: (range?: { since?: string; until?: string }) => Promise<{ model_name: string; requests: number; total_tokens: number; cost: number }[]>
      daily: (range?: { since?: string; until?: string }) => Promise<{ day: string; requests: number; total_tokens: number; cost: number }[]>
      log: (range?: { since?: string; until?: string; limit?: number }) => Promise<any[]>
      toolLoopSummary: (limit?: number) => Promise<{ runs: number; avgDurationMs: number; avgIterations: number; totalInputTokens: number; totalOutputTokens: number; errorRuns: number } | null>
      toolLoopRecent: (limit?: number) => Promise<{ id: number; session_id: number | null; started_at: string; duration_ms: number; iterations: number; input_tokens: number; output_tokens: number; error_kind: string | null }[]>
      toolLoopByTool: (limit?: number) => Promise<{ tool_name: string; calls: number; avg_duration_ms: number; ok: number }[]>
      agentHistory: (sessionId: number, limit?: number) => Promise<AgentExecutionTurn[]>
      agentStats: (sessionId: number) => Promise<{ turns: number; totalToolCalls: number; avgLatencyMs: number }>
    }
    audit: {
      log: (params: { sessionId: number; limit?: number }) => Promise<any[]>
    }
    agentCheckpoint: {
      list: (params: { sessionId: number; messageId?: number | null }) => Promise<any[]>
      rollback: (params: { id: number; sessionId?: number; force?: boolean }) => Promise<{ success: boolean; conflict?: boolean; newerIds?: number[]; restored?: string[]; failed?: { path: string; error: string }[]; error?: string }>
    }
    trust: {
      badge: (params: { sessionId?: number; modelId?: number }) => Promise<{ level: string; score: number; reason: string } | null>
    }
    browser: {
      status: (sessionId?: number | string) => Promise<{ active: boolean; url?: string; title?: string; lastActivity?: number; hasThumbnail?: boolean; thumbnailBase64?: string | null; consoleWarningErrorCount?: number }>
      close: (sessionId?: number | string) => Promise<{ success: boolean }>
      action: (payload: { sessionId?: number | string; args: Record<string, unknown> }) => Promise<{ success: boolean; result?: unknown; error?: string }>
    }
    task: {
      start: (params: { content: string; modelId: number; parentSessionId?: number | null; agentMode?: 'off' | 'plan' | 'act' | 'ask' | 'auto_confirm' | 'auto' | 'yolo'; priority?: number; maxRetry?: number }) => Promise<{ taskId: number; sessionId: number; error?: string }>
      list: () => Promise<{ id: number; sessionId: number; parentSessionId?: number | null; status: TaskStatus7; title: string; createdAt: number; priority: number; attempts: number; maxRetry: number; finalContent?: string | null; error?: string | null }[]>
      cancel: (taskId: number) => Promise<{ ok: boolean }>
      pause: (taskId: number) => Promise<{ ok: boolean }>
      resume: (taskId: number) => Promise<{ ok: boolean }>
      derive: (params: { content: string; modelId: number; parentSessionId?: number | null; agentMode?: 'off' | 'plan' | 'act' | 'ask' | 'auto_confirm' | 'auto' | 'yolo'; priority?: number; maxRetry?: number }) => Promise<{ taskId: number; sessionId: number; error?: string }>
      getResult: (taskId: number) => Promise<{ status: string; finalContent: string | null } | null>
      onStarted: (callback: (payload: { id: number; sessionId: number; parentSessionId?: number | null; status: TaskStatus7; title: string; createdAt: number; priority: number; attempts: number; maxRetry: number; finalContent?: string | null; error?: string | null }) => void) => () => void
      onProgress: (callback: (payload: { taskId: number; type: 'tool-call' | 'plan-step' | 'status' | 'todo-update' | 'chunk' | 'paused' | 'resumed'; payload: unknown }) => void) => () => void
      onDone: (callback: (payload: { taskId: number; sessionId: number; finalContent: string }) => void) => () => void
      onCancelled: (callback: (payload: { taskId: number }) => void) => () => void
      onError: (callback: (payload: { taskId: number; error: string }) => void) => () => void
      // todo 16：托盘"新建任务"→ 打开 TaskPanel
      onOpenTasks: (callback: () => void) => () => void
    }
    cron: {
      list: () => Promise<{ name: string; intervalMs: number; running: boolean }[]>
      runNow: (name: string) => Promise<boolean>
      tasks: {
        list: () => Promise<{ id: number; name: string; type: 'code-review' | 'dependency-check' | 'backup'; interval_ms: number; enabled: boolean; config: Record<string, unknown>; last_run_at: string | null; created_at: string; running: boolean }[]>
        add: (data: { name: string; type: 'code-review' | 'dependency-check' | 'backup'; intervalMs: number; enabled?: boolean; config?: Record<string, unknown> }) => Promise<{ ok: boolean; id?: number; error?: string }>
        remove: (id: number) => Promise<{ ok: boolean; error?: string }>
        runNow: (id: number) => Promise<{ ok: boolean; error?: string }>
      }
    }
    steering: {
      steer: (params: { sessionId: number; text: string; priority?: string }) => Promise<{ text: string; priority: string; timestamp: number; processed: boolean }>
      followUp: (params: { sessionId: number; task: string | { text: string; context?: Record<string, unknown> } }) => Promise<{ id: string; text: string; status: string }>
      listSessions: () => Promise<number[]>
    }
    planControl: {
      skipStep: (params: { sessionId: number; stepId: string }) => Promise<{ stepId: string; action: string }>
      retryStep: (params: { sessionId: number; stepId: string }) => Promise<{ stepId: string; action: string }>
      getPlan: (sessionId: number) => Promise<any>
      savePlan: (params: { sessionId: number; plan: any }) => Promise<{ ok: boolean; error?: string }>
      updateStep: (params: { sessionId: number; stepIndex: number; status: string }) => Promise<{ ok: boolean; error?: string }>
    }
    evolution: {
      strategy: {
        get: () => Promise<{ count: number; chars: number; maxChars: number; needsMerge: boolean; entries: { id: number; text: string }[]; file?: string; error?: string }>
        add: (text: string) => Promise<{ ok: boolean; id?: number; chars?: number; needsMerge?: boolean; reason?: string; duplicateOf?: number }>
        replace: (id: number, text: string) => Promise<{ ok: boolean; id?: number; chars?: number; needsMerge?: boolean; reason?: string; duplicateOf?: number }>
        remove: (id: number) => Promise<{ ok: boolean; removed?: number; chars?: number; needsMerge?: boolean; reason?: string }>
        reflectNow: () => Promise<{ ok: boolean; added?: number[]; replaced?: number[]; removed?: number[]; rejected?: string[]; needsMerge?: boolean; reason?: string; error?: string }>
      }
    }
    trajectory: {
      getStats: (sessionId: number) => Promise<{ totalCompressed: number; turnsSinceCompression: number }>
    }
    worktree: {
      list: (opts?: { cwd?: string; sessionId?: number | string }) => Promise<{ ok: boolean; isGitRepo?: boolean; root?: string; worktrees?: WorktreeEntry[]; error?: string }>
      create: (opts?: { cwd?: string; sessionId?: number | string; taskId?: number | string; name?: string; branch?: string; baseBranch?: string }) => Promise<{ ok: boolean; path?: string; dir?: string; name?: string; branch?: string; reused?: boolean; error?: string }>
      merge: (opts?: { cwd?: string; sessionId?: number | string; taskId?: number | string; name?: string; branch?: string; autoCommit?: boolean; mergeMessage?: string; removeAfter?: boolean }) => Promise<{ ok: boolean; conflicts?: string[]; message?: string; error?: string }>
      remove: (opts?: { cwd?: string; sessionId?: number | string; taskId?: number | string; name?: string; worktreePath?: string; branch?: string; pruneBranch?: boolean; force?: boolean }) => Promise<{ ok: boolean; path?: string; branch?: string | null; error?: string }>
    }
    review: {
      run: (opts?: { cwd?: string; sessionId?: number | string; scope?: 'unstaged' | 'staged' | 'all' | 'branch'; baseBranch?: string; modelId?: number | string; focus?: string; blindMode?: boolean; acceptanceCriteria?: string }) => Promise<{ success: boolean; issues: ReviewIssue[]; summary: string; modelName?: string; blindMode?: boolean; suppressedCount?: number; blocked?: boolean; error?: string }>
      listBackground: (opts?: { sessionId?: number | string; limit?: number }) => Promise<BackgroundReviewItem[]>
      dismissFinding: (opts: { fingerprint: string; reason?: string }) => Promise<{ ok: boolean; fingerprint?: string; error?: string }>
    }
    subagent: {
      list: (opts?: { parentSessionId?: number | string; includeCompleted?: boolean }) => Promise<SubagentSummary[]>
      peek: (opts?: { parentSessionId?: number | string | null; subagentIds?: string | string[]; fromSeq?: number; tailCount?: number }) => Promise<{ ok: boolean; reports?: any[]; error?: string }>
      transcript: (opts?: { parentSessionId?: number | string | null; subagentId?: string; childSessionId?: number | string }) => Promise<SubagentTranscriptResult>
      intervene: (opts: { parentSessionId?: number | string | null; subagentId: string; action: 'steer' | 'hot_swap_model' | 'cancel'; message?: string; steeringMessage?: string; providerId?: number | string; modelId?: number | string; newProviderId?: number | string; newModelId?: number | string; reason?: string; preservePartialDraft?: boolean }) => Promise<{ ok: boolean; report?: any; error?: string }>
      onStream: (cb: (payload: { subagentId: string; parentSessionId?: number | null; childSessionId?: number | null; type: 'thinking' | 'text' | string; delta: string }) => void) => () => void
      onTool: (cb: (payload: { subagentId: string; parentSessionId?: number | null; childSessionId?: number | null; tool: any }) => void) => () => void
      onProgress: (cb: (payload: { subagentId: string; parentSessionId?: number | null; childSessionId?: number | null; [key: string]: any }) => void) => () => void
    }
    terminal: {
      spawn: (opts?: { cwd?: string; sessionId?: number | string; shell?: string; reuse?: boolean }) => Promise<{ ok: boolean; id?: string; sessionId?: number | string | null; cwd?: string; shell?: string; pid?: number | null; status?: 'running' | 'exited'; exitCode?: number | null; exitSignal?: string | null; startedAt?: number; endedAt?: number | null; bufferBytes?: number; buffer?: string; reused?: boolean; error?: string }>
      write: (opts: { id: string; data: string }) => Promise<{ ok: boolean; error?: string }>
      kill: (opts: { id: string }) => Promise<{ ok: boolean; error?: string }>
      list: (opts?: { sessionId?: number | string }) => Promise<Array<{ id: string; sessionId: number | string | null; cwd: string; shell: string; pid: number | null; status: 'running' | 'exited'; exitCode: number | null; exitSignal: string | null; startedAt: number; endedAt: number | null; bufferBytes: number; buffer?: string }>>
      onData: (cb: (payload: { id: string; chunk: string; stream: 'stdout' | 'stderr' }) => void) => () => void
      onExit: (cb: (payload: { id: string; code: number | null; signal: string | null }) => void) => () => void
    }
    externalSessions: {
      list: (opts?: { limit?: number }) => Promise<Array<{ id: string; token: string; source: 'claude-code' | 'codex'; title: string; cwd: string | null; updatedAt: number; sizeBytes: number }>>
      read: (opts: { token: string; tailCount?: number }) => Promise<{ ok: boolean; source?: 'claude-code' | 'codex'; messages: Array<{ role: 'user' | 'assistant'; text: string; timestamp: string | null }>; error?: string }>
    }
    goal: {
      get: (sessionId: number) => Promise<{ ok: boolean; goal: SessionGoal | null }>
      set: (payload: { sessionId: number; objective: string; maxRetries?: number }) => Promise<{ ok: boolean; disabled?: boolean; goal?: SessionGoal; error?: string }>
      pause: (sessionId: number) => Promise<{ ok: boolean; goal: SessionGoal | null }>
      resume: (sessionId: number) => Promise<{ ok: boolean; disabled?: boolean; goal?: SessionGoal; error?: string }>
      clear: (sessionId: number) => Promise<{ ok: boolean; goal: SessionGoal | null }>
      onUpdated: (cb: (payload: { sessionId: number; goal: SessionGoal | null }) => void) => () => void
    }
  }
}

interface SessionGoal {
  objective: string
  status: 'active' | 'paused' | 'cleared'
  retryCount: number
  maxRetries: number
  updatedAt: string
}

interface ProviderQuota {
  providerId: number
  updatedAt: string
  windows: Array<{
    name: string
    remaining: number | null
    limit: number | null
    resetAt: string | null
  }>
}

interface AutoDeliveryConfig {
  enabled: boolean
  allowAutoMerge: boolean
  prNumber: number | null
  pendingAction: { action?: string; prNumber?: number; prompt?: string } | null
}
