import { completeTrailingWord, type WordCorpus } from './wordCompletion'

export interface GhostCommandLike {
  id: string
  name?: string
  description?: string
  argOptions?: string[]
}

export interface ActiveReferenceSuggestion {
  prefix: '@' | '#' | '!'
  query: string
  replacement: string
  displayText: string
}

export interface SlashArgCandidate {
  commandId: string
  value: string
  prefix: string
}

export interface GhostCompletionInput {
  input: string
  cursorPos: number
  selectionEnd?: number
  isComposing?: boolean
  dismissed?: boolean
  slashCommands?: GhostCommandLike[]
  slashResults?: GhostCommandLike[]
  slashSelectedIndex?: number
  activeReference?: ActiveReferenceSuggestion | null
  recentUserPrompts?: string[]
  wordCorpus?: WordCorpus | null
}

export interface GhostCompletionResult {
  ghostSuffix: string
  source: 'none' | 'slash-cmd' | 'slash-arg' | 'reference' | 'history' | 'word'
  slashArgCandidates: SlashArgCandidate[]
  activeSlashCommandId: string | null
}

const MAX_HISTORY_GHOST_CHARS = 140

/**
 * Extract deduplicated, most-recent-first single-line user prompts for history prefix matching.
 */
export function extractRecentUserPrompts(messages: Array<{ role?: string; content?: string | null }>): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.role !== 'user' || !m.content) continue
    const trimmed = m.content.trim()
    if (!trimmed || trimmed.startsWith('/') || trimmed.startsWith('[File:') || trimmed.startsWith('[Snippet') || trimmed.startsWith('📎 ')) continue
    const firstLine = trimmed.split(/\r?\n/)[0].trim()
    if (!firstLine || firstLine.length < 4 || seen.has(firstLine)) continue
    seen.add(firstLine)
    out.push(firstLine)
    if (out.length >= 30) break
  }
  return out
}

/**
 * Parse discrete `/command [argPrefix]` state on the current line up to cursor.
 * Never falls back to filesystem completion for slash commands (prevents omp #4808).
 */
export function parseSlashArgumentContext(
  beforeCursor: string,
  slashCommands: GhostCommandLike[]
): { command: GhostCommandLike | null; argToken: string; candidates: SlashArgCandidate[] } {
  const lastLine = beforeCursor.split(/\r?\n/).pop() || ''
  const argMatch = /^\/([a-zA-Z0-9:_-]+)\s+([^\s]*)$/.exec(lastLine)
  if (!argMatch) {
    return { command: null, argToken: '', candidates: [] }
  }
  const cmdId = argMatch[1].toLowerCase()
  const argToken = argMatch[2]
  const cmd = slashCommands.find((c) => c.id.toLowerCase() === cmdId) || null
  if (!cmd || !Array.isArray(cmd.argOptions) || cmd.argOptions.length === 0) {
    return { command: cmd, argToken, candidates: [] }
  }
  const lowerArg = argToken.toLowerCase()
  const prefix = `/${cmd.id} `
  const matching = cmd.argOptions.filter((opt) => opt.toLowerCase().startsWith(lowerArg))
  return {
    command: cmd,
    argToken,
    candidates: matching.map((value) => ({ commandId: cmd.id, value, prefix })),
  }
}

/**
 * Compute inline gray ghost-text completion and discrete slash argument options.
 * Always slices against the live cursor token so async debounce races never produce
 * stale or inverted completions (prevents omp #4809).
 */
export function computeGhostCompletion(opts: GhostCompletionInput): GhostCompletionResult {
  const {
    input,
    cursorPos,
    selectionEnd = cursorPos,
    isComposing = false,
    dismissed = false,
    slashCommands = [],
    slashResults = [],
    slashSelectedIndex = 0,
    activeReference = null,
    recentUserPrompts = [],
    wordCorpus = null,
  } = opts

  const beforeCursor = input.slice(0, Math.max(0, Math.min(cursorPos, input.length)))
  const lastLine = beforeCursor.split(/\r?\n/).pop() || ''
  const argCtx = parseSlashArgumentContext(beforeCursor, slashCommands)

  const cursorAtEnd = cursorPos === input.length && selectionEnd === input.length
  if (isComposing || dismissed || !cursorAtEnd) {
    return {
      ghostSuffix: '',
      source: 'none',
      // Argument candidates replace the last line; only offer them at the end
      // of the input, otherwise Tab would overwrite unrelated trailing text.
      slashArgCandidates: [],
      activeSlashCommandId: argCtx.command?.id ?? null,
    }
  }

  // 1. Slash command name completion (/comp -> act)
  const cmdNameMatch = /^\/([^\s]*)$/.exec(lastLine)
  if (cmdNameMatch) {
    const liveQuery = cmdNameMatch[1]
    const pool = slashResults.length > 0 ? slashResults : slashCommands
    const selected = pool[slashSelectedIndex] || pool[0]
    if (
      selected &&
      selected.id.toLowerCase().startsWith(liveQuery.toLowerCase()) &&
      selected.id.length > liveQuery.length
    ) {
      return {
        ghostSuffix: selected.id.slice(liveQuery.length),
        source: 'slash-cmd',
        slashArgCandidates: [],
        activeSlashCommandId: null,
      }
    }
    return {
      ghostSuffix: '',
      source: 'none',
      slashArgCandidates: [],
      activeSlashCommandId: null,
    }
  }

  // 2. Discrete slash argument completion (/mode p -> lan); strictly opt-in via argOptions
  if (lastLine.startsWith('/')) {
    if (argCtx.candidates.length > 0) {
      const idx = Math.max(0, Math.min(slashSelectedIndex, argCtx.candidates.length - 1))
      const picked = argCtx.candidates[idx] || argCtx.candidates[0]
      if (
        picked &&
        picked.value.toLowerCase().startsWith(argCtx.argToken.toLowerCase()) &&
        picked.value.length > argCtx.argToken.length
      ) {
        return {
          ghostSuffix: picked.value.slice(argCtx.argToken.length),
          source: 'slash-arg',
          slashArgCandidates: argCtx.candidates,
          activeSlashCommandId: argCtx.command?.id ?? null,
        }
      }
    }
    return {
      ghostSuffix: '',
      source: 'none',
      slashArgCandidates: argCtx.candidates,
      activeSlashCommandId: argCtx.command?.id ?? null,
    }
  }

  // 3. @ / # / ! reference suffix (live-token verified against debounced suggestion)
  if (activeReference) {
    const refMatch = /([@#!])([^\s]*)$/.exec(beforeCursor)
    if (refMatch && refMatch[1] === activeReference.prefix) {
      const liveToken = refMatch[2]
      const lowerLive = liveToken.toLowerCase()
      const candidate = activeReference.displayText.toLowerCase().startsWith(lowerLive)
        ? activeReference.displayText
        : activeReference.replacement.toLowerCase().startsWith(lowerLive)
          ? activeReference.replacement
          : ''
      if (candidate && candidate.length > liveToken.length) {
        return {
          ghostSuffix: candidate.slice(liveToken.length),
          source: 'reference',
          slashArgCandidates: [],
          activeSlashCommandId: null,
        }
      }
    }
  }

  // 4. Session user-history prefix ghost text (single-line, >= 2 chars, non-slash)
  const trimmedStart = input.trimStart()
  if (trimmedStart.length >= 2 && !trimmedStart.startsWith('/') && !input.includes('\n')) {
    const lowerInput = input.toLowerCase()
    for (const hist of recentUserPrompts) {
      if (!hist || hist.length <= input.length) continue
      const singleLine = hist.split(/\r?\n/)[0]
      if (singleLine.length <= input.length) continue
      if (singleLine.toLowerCase().startsWith(lowerInput)) {
        const suffix = singleLine.slice(input.length, input.length + MAX_HISTORY_GHOST_CHARS)
        if (suffix) {
          return {
            ghostSuffix: suffix,
            source: 'history',
            slashArgCandidates: [],
            activeSlashCommandId: null,
          }
        }
      }
    }
  }

  // 5. Session/history word & bigram completion (oh-my-pi style)
  if (wordCorpus) {
    const wordHit = completeTrailingWord(beforeCursor, wordCorpus)
    if (wordHit && wordHit.suffix) {
      return {
        ghostSuffix: wordHit.suffix,
        source: 'word',
        slashArgCandidates: [],
        activeSlashCommandId: null,
      }
    }
  }

  return {
    ghostSuffix: '',
    source: 'none',
    slashArgCandidates: [],
    activeSlashCommandId: null,
  }
}

/**
 * Return the next logical word/chunk from a ghost suffix for word-by-word acceptance (Alt+ArrowRight).
 */
export function takeNextGhostWord(ghostSuffix: string): string {
  if (!ghostSuffix) return ''
  const match = /^\s*(?:[\u4e00-\u9fa5]{1,2}|[A-Za-z0-9_.-]+|\S)/u.exec(ghostSuffix)
  return match ? match[0] : ghostSuffix
}

/**
 * Determine whether an idle composer should request a Stage 2 next-prompt prediction.
 */
export function canRequestIdlePrediction(opts: {
  enabled: boolean
  input: string
  isStreaming: boolean
  isArenaRunning: boolean
  sessionId: number | null
  modelId: number | null
  messages: Array<{ id?: number; role?: string; status?: string; content?: string | null }>
}): { ok: boolean; anchorKey: string | null } {
  const { enabled, input, isStreaming, isArenaRunning, sessionId, modelId, messages } = opts
  if (!enabled || input !== '' || isStreaming || isArenaRunning || !sessionId || !modelId || messages.length === 0) {
    return { ok: false, anchorKey: null }
  }
  const last = messages[messages.length - 1]
  if (!last || last.role !== 'assistant' || last.status === 'error' || last.status === 'aborted' || !String(last.content || '').trim()) {
    return { ok: false, anchorKey: null }
  }
  return { ok: true, anchorKey: `${sessionId}:${last.id ?? messages.length}` }
}

const MAX_IDLE_PREDICTION_ALTERNATIVES = 3
const MAX_IDLE_PREDICTION_CHARS = 160

/**
 * Normalize a Stage 2 prediction IPC payload into up to 3 unique single-line alternatives.
 * Falls back to `[res.suggestion]` when `res.alternatives` is absent or empty.
 */
export function normalizePredictionAlternatives(
  res?: { suggestion?: string; alternatives?: string[] } | null
): string[] {
  const source = Array.isArray(res?.alternatives) && res.alternatives.length > 0
    ? res.alternatives
    : (res?.suggestion ? [res.suggestion] : [])
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of source) {
    if (typeof item !== 'string') continue
    let line = item.split(/\r?\n/).map((p) => p.trim()).find(Boolean) || ''
    line = line.replace(/^(?:\d+[.)]\s+|[-*•]\s+)/, '').trim()
    line = line.replace(/^["'`“”‘’]+|["'`“”‘’]+$/g, '').trim()
    if (!line || /^none$/i.test(line)) continue
    const clipped = line.slice(0, MAX_IDLE_PREDICTION_CHARS).trim()
    if (!clipped) continue
    const key = clipped.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(clipped)
    if (out.length >= MAX_IDLE_PREDICTION_ALTERNATIVES) break
  }
  return out
}

/**
 * Wrap-around index step for cycling through idle prediction alternatives.
 */
export function cyclePredictionIndex(current: number, length: number, delta: 1 | -1): number {
  if (length <= 0) return 0
  return ((current + delta) % length + length) % length
}

/**
 * Combine deterministic ghost suffix with Stage 2 idle prediction when composer is empty.
 */
export function resolveEffectiveGhostSuffix(opts: {
  input: string
  deterministicGhost: string
  idlePrediction: string
  isComposing: boolean
  dismissed: boolean
  cursorAtEnd: boolean
}): string {
  const { input, deterministicGhost, idlePrediction, isComposing, dismissed, cursorAtEnd } = opts
  if (isComposing || dismissed || !cursorAtEnd) return ''
  if (idlePrediction) {
    if (input === '') return idlePrediction
    if (
      input.length < idlePrediction.length &&
      idlePrediction.startsWith(input) &&
      !input.trimStart().startsWith('/') &&
      !/[@#!][^\s]*$/.test(input)
    ) {
      return idlePrediction.slice(input.length)
    }
  }
  if (deterministicGhost) return deterministicGhost
  return ''
}
