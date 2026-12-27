export type TodoItem = {
  id?: string | number
  content: string
  status: 'pending' | 'in_progress' | 'completed'
  activeForm?: string
}

export type PlanStep = {
  step: number
  depth: number
  assistantText: string
  kind?: 'plan' | 'act' | 'observe'
}

export type ToolEntry = {
  name: string
  args: unknown
  result: string | null
  error: string | null
  failureKind?: string | null
  recoveryHint?: { action?: string; hint?: string } | null
  risk?: string | null
  latencyMs?: number | null
  startedAt?: number | null
  checkpointId?: number | null
  diff?: string | null
  afterSnapshot?: { path: string; content: string; truncated: boolean } | null
  liveOutput?: string
  liveOutputDone?: boolean
  exitCode?: number | null
  commandFailed?: boolean
  timedOut?: boolean
  added?: number | null
  removed?: number | null
  depth?: number
}

export type ThinkingSegment = {
  kind: 'thinking'
  seq: number
  depth: number
  text: string
  startedAt?: number | null
  durationMs?: number | null
  streaming?: boolean
}

export type TextSegment = {
  kind: 'text'
  seq: number
  depth: number
  text: string
  step?: number
  stepKind?: 'plan' | 'act' | 'observe'
}

export type ToolSegment = {
  kind: 'tool'
  seq: number
  depth: number
  tool: ToolEntry
}

export type TimelineSegment = ThinkingSegment | TextSegment | ToolSegment

export type TimelineNode =
  | { kind: 'thinking'; key: string; thinking: ThinkingSegment }
  | { kind: 'text'; key: string; text: string; depth?: number; step?: number; stepKind?: 'plan' | 'act' | 'observe' }
  | { kind: 'step'; key: string; step: PlanStep }
  | { kind: 'tool'; key: string; tool: ToolEntry }

export type StepVisualState = 'completed' | 'in_progress' | 'paused' | 'pending'

export type TranslateFn = (key: string, ...args: (string | number)[]) => string

/** Remove ANSI CSI/OSC escape sequences from terminal output. */
export function stripAnsi(text: string): string {
  if (!text) return ''
  return String(text).replace(/[\u001B\u009B][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d\/#&.:=?%@~_]*)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-ntqry=><~]))/g, '')
}

/** Detect non-zero exit codes, timeouts, or missing commands on shell tool calls. */
export function detectCommandFailure(tool: Pick<ToolEntry, 'name' | 'exitCode' | 'error' | 'result' | 'timedOut' | 'commandFailed'>): {
  failed: boolean
  exitCode?: number
  reason: string
} {
  if (tool.name !== 'run_command' && !tool.name.includes('exec') && !tool.name.includes('terminal')) {
    return { failed: false, reason: '' }
  }
  if (tool.exitCode != null && tool.exitCode !== 0) {
    return { failed: true, exitCode: tool.exitCode, reason: `exit ${tool.exitCode}` }
  }
  const text = (tool.error || tool.result || '') + ''
  const exitMatch = text.match(/(?:\[FAILED:\s*exit\s+|exit\s+code:\s*)(-?\d+)/i)
  if (exitMatch) {
    const code = parseInt(exitMatch[1], 10)
    if (code !== 0) return { failed: true, exitCode: code, reason: `exit ${code}` }
  }
  if (text.includes('[TIMED OUT]') || tool.timedOut) {
    return { failed: true, reason: 'timeout' }
  }
  if (text.includes('[COMMAND NOT FOUND]')) {
    return { failed: true, exitCode: 127, reason: 'command not found' }
  }
  if (tool.commandFailed) {
    return { failed: true, reason: 'failed' }
  }
  return { failed: false, reason: '' }
}

/** Format a human-phrased label for a tool call using i18n keys. */
export function formatToolLabel(tool: Pick<ToolEntry, 'name' | 'args'>, tFn: TranslateFn): string {
  const a = (tool.args && typeof tool.args === 'object' ? tool.args : {}) as Record<string, unknown>
  const basename = (p: unknown) => {
    try {
      return String(p).replace(/\\/g, '/').split('/').pop() || String(p)
    } catch {
      return String(p ?? '')
    }
  }
  const first = (s: unknown, n = 40) => {
    const x = String(s || '').trim().replace(/\s+/g, ' ')
    return x.length > n ? x.slice(0, n) + '…' : x
  }
  switch (tool.name) {
    case 'read_file': return a.path ? `${tFn('tool.read_file')} ${basename(a.path)}` : tFn('tool.read_file')
    case 'list_dir': return a.path ? `${tFn('tool.list_dir')} ${basename(a.path)}` : tFn('tool.list_dir')
    case 'glob_find': return a.pattern ? `${tFn('tool.glob_find')} ${first(a.pattern, 30)}` : tFn('tool.glob_find')
    case 'grep_search': return a.pattern ? `${tFn('tool.grep_search')} ${first(a.pattern, 30)}` : tFn('tool.grep_search')
    case 'web_search': return a.query ? `${tFn('tool.web_search')} ${first(a.query)}` : tFn('tool.web_search')
    case 'web_fetch': return a.url ? `${tFn('tool.web_fetch')} ${first(a.url, 40)}` : tFn('tool.web_fetch')
    case 'agent_browser': {
      const act = a.action ? `[${String(a.action)}]` : ''
      const target = a.url ? ` ${first(a.url, 35)}` : (a.ref ? ` ${String(a.ref)}` : (a.selector ? ` ${first(a.selector, 25)}` : ''))
      return `${tFn('tool.agent_browser') || 'Browser'} ${act}${target}`.trim()
    }
    case 'write_file': return a.path ? `${tFn('tool.write_file')} ${basename(a.path)}` : tFn('tool.write_file')
    case 'edit_file': return a.path ? `${tFn('tool.edit_file')} ${basename(a.path)}` : tFn('tool.edit_file')
    case 'run_command': return a.command ? `${tFn('tool.run_command')} ${first(String(a.command).split(' ').slice(0, 3).join(' '), 30)}` : tFn('tool.run_command')
    case 'git_status': return tFn('tool.git_status')
    case 'git_diff': return tFn('tool.git_diff')
    case 'git_log': return a.count ? `${tFn('tool.git_log')} (${String(a.count)})` : tFn('tool.git_log')
    case 'git_commit': return a.message ? `${tFn('tool.git_commit')}: ${first(a.message, 30)}` : tFn('tool.git_commit')
    case 'memory_save': return tFn('tool.memory_save')
    case 'memory_list': return tFn('tool.memory_list')
    case 'use_skill': return a.name ? `${tFn('tool.use_skill')} ${first(a.name, 30)}` : tFn('tool.use_skill')
    case 'ask_user': return tFn('tool.ask_user')
    case 'history_search': return a.query ? `${tFn('tool.history_search')}: ${first(a.query, 30)}` : tFn('tool.history_search')
    case 'todo_write': return tFn('tool.todo_write')
    default: return tool.name
  }
}

/** Format elapsed milliseconds into compact `45s`, `3m`, or `3m 33s` labels. */
export function formatElapsed(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0s'
  if (ms < 60_000) return `${Math.max(1, Math.round(ms / 1000))}s`
  const totalSec = Math.floor(ms / 1000)
  const m = Math.floor(totalSec / 60)
  const s = totalSec % 60
  return s === 0 ? `${m}m` : `${m}m ${s}s`
}

/** Map a todo item + streaming status into its visual step state (including paused). */
export function deriveStepVisualState(todo: Pick<TodoItem, 'status'>, streaming: boolean): StepVisualState {
  if (todo.status === 'completed') return 'completed'
  if (todo.status === 'in_progress') return streaming ? 'in_progress' : 'paused'
  return 'pending'
}

/** Derive live or settled activity duration in milliseconds without extra IPC. */
export function deriveActivityDurationMs(params: {
  toolCalls?: ToolEntry[]
  thinkingDuration?: number | null
  thinkingStartedAt?: number | null
  turnStartedAt?: number | null
  endedAt?: number | null
  latencyMs?: number | null
  now?: number
  streaming?: boolean
}): number | null {
  const { toolCalls, thinkingStartedAt, turnStartedAt, endedAt, latencyMs, now, streaming } = params
  if (streaming) {
    let earliest = Infinity
    if (typeof turnStartedAt === 'number' && turnStartedAt > 0 && turnStartedAt < earliest) {
      earliest = turnStartedAt
    }
    if (typeof thinkingStartedAt === 'number' && thinkingStartedAt > 0 && thinkingStartedAt < earliest) {
      earliest = thinkingStartedAt
    }
    if (toolCalls) {
      for (const tc of toolCalls) {
        if (typeof tc.startedAt === 'number' && tc.startedAt > 0 && tc.startedAt < earliest) {
          earliest = tc.startedAt
        }
      }
    }
    if (!Number.isFinite(earliest)) return null
    return Math.max(0, (now ?? Date.now()) - earliest)
  }

  if (typeof latencyMs === 'number' && latencyMs > 0) {
    return latencyMs
  }
  if (
    typeof turnStartedAt === 'number' &&
    turnStartedAt > 0 &&
    typeof endedAt === 'number' &&
    endedAt > turnStartedAt
  ) {
    return endedAt - turnStartedAt
  }
  return null
}

const FAILURE_LABEL_KEYS: Record<string, string> = {
  timeout: 'tool.failure.timeout',
  permission_denied: 'tool.failure.permission_denied',
  env_missing_dependency: 'tool.failure.env_missing_dependency',
  test_failure: 'tool.failure.test_failure',
  model_invalid_args: 'tool.failure.model_invalid_args',
  command_failed: 'tool.failure.command_failed',
  unknown: 'tool.failure.unknown',
}

/**
 * Derive a translated failure badge label for compact tool rows so non-exit
 * errors (permission denials, invalid args, loop guard) never rely on color alone.
 */
export function deriveCompactFailureBadge(
  tool: Pick<ToolEntry, 'name' | 'exitCode' | 'error' | 'result' | 'timedOut' | 'commandFailed' | 'failureKind'>,
  isCommand: boolean,
  tFn: TranslateFn
): string | null {
  const cmdFailure = detectCommandFailure(tool)
  const isFailed = Boolean(tool.error) || cmdFailure.failed
  if (!isFailed) return null

  const failureKey = tool.failureKind && FAILURE_LABEL_KEYS[tool.failureKind]
    ? FAILURE_LABEL_KEYS[tool.failureKind]
    : null

  if (isCommand && cmdFailure.failed) {
    if (cmdFailure.exitCode != null) {
      return tFn('timeline.exited_with_code', cmdFailure.exitCode)
    }
    return cmdFailure.reason || (failureKey ? tFn(failureKey) : tFn('tool.status.failed'))
  }

  return failureKey ? tFn(failureKey) : tFn('tool.status.failed')
}

/**
 * Resolve the single message ID in `sessionId` that owns the active `session_plan`
 * checklist. Historical messages with older checklists must remain read-only so
 * clicking them cannot mutate a newer turn's plan at the same step index.
 */
export function resolveActiveTodoMessageId(params: {
  sessionId: number | null | undefined
  messages: ReadonlyArray<{ id: number; session_id: number }>
  streamingBySession: Record<number, { messageId: number | null } | undefined>
  todosByMessage: Record<number, ReadonlyArray<unknown> | undefined>
}): number | null {
  const { sessionId, messages, streamingBySession, todosByMessage } = params
  if (sessionId == null) return null

  const streamMid = streamingBySession[sessionId]?.messageId
  if (streamMid != null && (todosByMessage[streamMid]?.length ?? 0) > 0) {
    return streamMid
  }

  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.session_id === sessionId && (todosByMessage[m.id]?.length ?? 0) > 0) {
      return m.id
    }
  }
  return null
}

/**
 * Derive interaction permissions for an InlineStepsCard instance.
 * Historical checklists and null-session/message cards stay read-only so they
 * cannot mutate a newer turn's `session_plan`, and Execute is disabled while
 * any turn in the same session is streaming.
 */
export function deriveInlineStepsCardPermissions(params: {
  streaming: boolean
  sessionId: number | null | undefined
  messageId: number | null | undefined
  messages: ReadonlyArray<{ id: number; session_id: number }>
  streamingBySession: Record<number, { messageId: number | null } | undefined>
  todosByMessage: Record<number, ReadonlyArray<unknown> | undefined>
}): {
  isSessionStreaming: boolean
  isHistorical: boolean
  canMutate: boolean
} {
  const { streaming, sessionId, messageId, messages, streamingBySession, todosByMessage } = params
  const isSessionStreaming = Boolean(sessionId != null && streamingBySession[sessionId])
  const activeTodoMessageId = resolveActiveTodoMessageId({
    sessionId,
    messages,
    streamingBySession,
    todosByMessage,
  })
  const isHistorical =
    sessionId == null ||
    messageId == null ||
    (activeTodoMessageId != null && activeTodoMessageId !== messageId)
  const canMutate = !streaming && !isSessionStreaming && !isHistorical
  return { isSessionStreaming, isHistorical, canMutate }
}

/**
 * Optimistically apply a todo status update for `messageId` and invoke the
 * backing IPC call; rolls `todosByMessage[messageId]` back to `prevTodos` if
 * the IPC call rejects or reports failure. Refuses to run if `sessionId` or
 * `messageId` is null.
 */
export async function applyTodoStepWithRollback(params: {
  sessionId: number | null | undefined
  messageId: number | null | undefined
  stepIndex: number
  nextStatus: 'pending' | 'completed'
  todos: TodoItem[]
  getTodosForMessage: (mid: number) => TodoItem[] | undefined
  setTodosForMessage: (mid: number, list: TodoItem[]) => void
  ipcAction: (current: TodoItem) => Promise<boolean>
}): Promise<boolean> {
  const { sessionId, messageId, stepIndex, nextStatus, todos, getTodosForMessage, setTodosForMessage, ipcAction } = params
  if (sessionId == null || messageId == null) return false
  const current = todos[stepIndex]
  if (!current) return false

  const prevTodos = getTodosForMessage(messageId) ?? todos
  const updated = todos.map((item, i) => (i === stepIndex ? { ...item, status: nextStatus } : item))
  setTodosForMessage(messageId, updated)

  // Roll back only this step, and only if it still holds our optimistic value:
  // another step's edit may have landed while this IPC call was in flight.
  const revertStep = () => {
    const latest = getTodosForMessage(messageId)
    if (!latest || !latest[stepIndex] || latest[stepIndex].status !== nextStatus) return
    setTodosForMessage(
      messageId,
      latest.map((item, i) => (i === stepIndex ? { ...item, status: prevTodos[stepIndex]?.status ?? item.status } : item))
    )
  }

  try {
    const ok = await ipcAction(current)
    if (!ok) {
      revertStep()
      return false
    }
    return true
  } catch {
    revertStep()
    return false
  }
}

/** Derive the single-line live focus summary from active tools, todos, or status lines. */
export function deriveLiveFocusLabel(params: {
  toolCalls?: ToolEntry[]
  todos?: TodoItem[]
  statusLines?: string[]
  tFn: TranslateFn
}): string | null {
  const { toolCalls, todos, statusLines, tFn } = params
  if (toolCalls && toolCalls.length > 0) {
    for (let i = toolCalls.length - 1; i >= 0; i--) {
      const tc = toolCalls[i]
      if (tc.result == null && tc.error == null) {
        return formatToolLabel(tc, tFn)
      }
    }
  }
  if (todos && todos.length > 0) {
    const active = todos.find((item) => item.status === 'in_progress')
    if (active) return (active.activeForm || active.content).trim() || null
  }
  if (statusLines && statusLines.length > 0) {
    for (let i = statusLines.length - 1; i >= 0; i--) {
      const line = statusLines[i]?.trim()
      if (line) return line
    }
  }
  if (toolCalls && toolCalls.length > 0) {
    return formatToolLabel(toolCalls[toolCalls.length - 1], tFn)
  }
  return null
}

/** Merge plan steps and tool calls into display-ordered timeline nodes. */
export function buildTimelineNodes(planSteps?: PlanStep[], toolCalls?: ToolEntry[]): TimelineNode[] {
  const steps = planSteps || []
  const tools = toolCalls || []

  if (steps.length === 0) {
    return tools.map((tool, idx) => ({ kind: 'tool', key: `tool-${idx}`, tool }))
  }
  if (tools.length === 0) {
    return steps.map((step, idx) => ({ kind: 'step', key: `step-${idx}`, step }))
  }

  const hasStepDepth = steps.some((s) => s.depth != null)
  const hasToolDepth = tools.some((t) => t.depth != null)

  if (hasStepDepth && hasToolDepth) {
    const depths = Array.from(
      new Set([...steps.map((s) => s.depth ?? 0), ...tools.map((t) => t.depth ?? 0)])
    ).sort((a, b) => a - b)

    const nodes: TimelineNode[] = []
    for (const d of depths) {
      const actOrPlanSteps = steps.filter((s) => (s.depth ?? 0) === d && s.kind !== 'observe')
      actOrPlanSteps.forEach((step, idx) => {
        nodes.push({ kind: 'step', key: `step-d${d}-${idx}`, step })
      })

      const depthTools = tools.filter((t) => (t.depth ?? 0) === d)
      depthTools.forEach((tool, idx) => {
        nodes.push({ kind: 'tool', key: `tool-d${d}-${idx}`, tool })
      })

      const observeSteps = steps.filter((s) => (s.depth ?? 0) === d && s.kind === 'observe')
      observeSteps.forEach((step, idx) => {
        nodes.push({ kind: 'step', key: `step-obs-d${d}-${idx}`, step })
      })
    }
    return nodes
  }

  const nodes: TimelineNode[] = []
  const maxLen = Math.max(steps.length, tools.length)
  for (let i = 0; i < maxLen; i++) {
    if (i < steps.length) {
      nodes.push({ kind: 'step', key: `step-${i}`, step: steps[i] })
    }
    if (i < tools.length) {
      nodes.push({ kind: 'tool', key: `tool-${i}`, tool: tools[i] })
    }
  }
  return nodes
}

/** Parse persisted `message.timeline_segments` JSON safely. */
export function parseTimelineSegments(raw?: string | null): TimelineSegment[] {
  if (!raw || typeof raw !== 'string') return []
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const out: TimelineSegment[] = []
    for (let i = 0; i < parsed.length; i++) {
      const item = parsed[i]
      if (!item || typeof item !== 'object') continue
      const seq = typeof item.seq === 'number' && Number.isFinite(item.seq) ? item.seq : i + 1
      const depth = typeof item.depth === 'number' && Number.isFinite(item.depth) ? item.depth : 0
      if (item.kind === 'thinking' && typeof item.text === 'string' && item.text.length > 0) {
        out.push({
          kind: 'thinking',
          seq,
          depth,
          text: item.text,
          startedAt: typeof item.startedAt === 'number' ? item.startedAt : null,
          durationMs: typeof item.durationMs === 'number' ? item.durationMs : null,
          streaming: Boolean(item.streaming),
        })
      } else if (item.kind === 'text' && typeof item.text === 'string' && item.text.trim().length > 0) {
        out.push({
          kind: 'text',
          seq,
          depth,
          text: item.text,
          step: typeof item.step === 'number' ? item.step : undefined,
          stepKind: item.stepKind === 'plan' || item.stepKind === 'act' || item.stepKind === 'observe' ? item.stepKind : undefined,
        })
      } else if (item.kind === 'tool' && item.tool && typeof item.tool === 'object' && typeof item.tool.name === 'string') {
        out.push({ kind: 'tool', seq, depth, tool: item.tool as ToolEntry })
      }
    }
    return out.sort((a, b) => a.seq - b.seq)
  } catch {
    return []
  }
}

/** Build strictly chronological timeline nodes from ordered segments. */
export function buildChronologicalTimelineNodes(segments: ReadonlyArray<TimelineSegment>): TimelineNode[] {
  const ordered = [...segments].sort((a, b) => a.seq - b.seq)
  const nodes: TimelineNode[] = []
  for (let i = 0; i < ordered.length; i++) {
    const seg = ordered[i]
    if (seg.kind === 'thinking') {
      if (!seg.text && !seg.streaming) continue
      nodes.push({ kind: 'thinking', key: `seg-think-${seg.seq}-${i}`, thinking: seg })
    } else if (seg.kind === 'text') {
      if (!seg.text.trim()) continue
      nodes.push({
        kind: 'step',
        key: `seg-text-${seg.seq}-${i}`,
        step: {
          step: seg.step ?? seg.depth,
          depth: seg.depth,
          assistantText: seg.text,
          kind: seg.stepKind,
        },
      })
    } else if (seg.kind === 'tool') {
      nodes.push({ kind: 'tool', key: `seg-tool-${seg.seq}-${i}`, tool: seg.tool })
    }
  }
  return nodes
}
