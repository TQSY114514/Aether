// ─────────────────────────────────────────────────────────────────────────────
// toolLoopCallbacks.js
// Shared tool-loop callback factory extracted from chat.handler.js so both
// chat turns and background tasks reuse identical logic for onToolCall,
// onAskUser, requestPermission, etc.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Create a session-scoped allow-rules store.
 * Rules are keyed by `${name}:${ruleKey}` within a session Set.
 * Identical granularity to the original inline logic in chat.handler.js:
 *   run_command  → first whitespace token (the binary)
 *   write/edit   → directory of the path
 *   others       → '*' (exact tool name match)
 */
const RULE_DECISIONS = ['allow', 'deny', 'ask']
const SETTINGS_PREFIX = 'permission_rule.'

function normalizeSessionIds(sessionIds) {
  if (!Array.isArray(sessionIds) || sessionIds.length === 0) return null
  const out = []
  const seen = new Set()
  for (const raw of sessionIds) {
    const num = Number(raw)
    if (Number.isFinite(num) && num > 0) {
      if (!seen.has(num)) {
        seen.add(num)
        out.push(num)
      }
    } else if (typeof raw === 'string' && raw.trim()) {
      const s = raw.trim()
      if (!seen.has(s)) {
        seen.add(s)
        out.push(s)
      }
    }
  }
  return out.length > 0 ? out : null
}

function parsePersistedValue(rawValue) {
  if (RULE_DECISIONS.includes(rawValue)) {
    return { decision: rawValue, sessionIds: null }
  }
  if (typeof rawValue === 'string' && rawValue.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(rawValue)
      if (parsed && RULE_DECISIONS.includes(parsed.decision)) {
        return {
          decision: parsed.decision,
          sessionIds: normalizeSessionIds(parsed.sessionIds),
        }
      }
    } catch {}
  }
  return null
}

function serializePersistedValue(dec, sessionIds) {
  const cleanDec = RULE_DECISIONS.includes(dec) ? dec : 'allow'
  const cleanIds = normalizeSessionIds(sessionIds)
  if (cleanIds && cleanIds.length > 0) {
    return JSON.stringify({ decision: cleanDec, sessionIds: cleanIds })
  }
  return cleanDec
}

function loadPersistedRules(db) {
  const out = new Map()
  if (!db || typeof db.prepare !== 'function') return out
  try {
    const rows = db.prepare("SELECT key, value FROM settings WHERE key LIKE 'permission_rule.%'").all()
    for (const r of rows) {
      const rest = String(r.key).slice(SETTINGS_PREFIX.length)
      const idx = rest.indexOf('.')
      if (idx <= 0) continue
      const tool = rest.slice(0, idx)
      const rKey = rest.slice(idx + 1)
      const parsed = parsePersistedValue(r.value)
      if (rKey && parsed) {
        out.set(`${tool}:${rKey}`, parsed)
      }
    }
  } catch {}
  return out
}

function entryAppliesToSession(entry, sessionId) {
  if (!entry) return false
  if (typeof entry === 'string') return true
  if (!Array.isArray(entry.sessionIds) || entry.sessionIds.length === 0) return true
  if (sessionId == null) return false
  const targetNum = Number(sessionId)
  return entry.sessionIds.some((id) => id === sessionId || (Number.isFinite(targetNum) && Number(id) === targetNum))
}

function readEntryDecision(entry, sessionId) {
  if (!entryAppliesToSession(entry, sessionId)) return null
  return typeof entry === 'string' ? entry : entry.decision
}

/**
 * Create a session-scoped & persisted allow-rules store.
 * Multi-layer lookup: Session rules (in-memory) > Persisted rules (settings table, global or session-scoped).
 * Granularity:
 *   run_command  → multi-token subcommand prefix (e.g. 'git status', 'npm test')
 *                  or first binary token, or wildcard '*'
 *   write/edit   → directory of path, or exact path, or wildcard '*'
 *   others       → exact tool name, or wildcard '*'
 */
function createAllowRulesStore(initialDb = null) {
  let dbRef = initialDb
  const sessionRules = new Map()   // sessionId -> Map<string, string>
  const persistedRules = new Map() // `${tool}:${ruleKey}` -> { decision, sessionIds: number[] | null }
  if (dbRef) {
    for (const [k, d] of loadPersistedRules(dbRef)) persistedRules.set(k, d)
  }

  function setDb(db) {
    dbRef = db
    if (dbRef) {
      persistedRules.clear()
      for (const [k, d] of loadPersistedRules(dbRef)) persistedRules.set(k, d)
    }
  }

const DESTRUCTIVE_GIT_PATTERN = /(?:^|\s)(?:clean|push|rebase|merge|reset|rm|restore|revert|cherry-pick)(?:\s|$)|(?:^|\s)(?:-[a-zA-Z]*[dDmMfF][a-zA-Z]*|--delete|--force|--hard|--amend|--prune)(?:\s|$)/i

  function ruleKey(name, args) {
    if (name === 'run_command') {
      const cmd = String(args?.command || '').trim()
      if (/(?:&&|\|\||[;&|\n])/.test(cmd) || cmd.includes('$(') || cmd.includes('`') || /(^|[^&])&([^&]|$)/.test(cmd) || /[<>]/.test(cmd)) {
        return cmd
      }
      // Destructive git commands must never collapse to benign prefix rules
      if ((cmd.startsWith('git ') || cmd === 'git') && DESTRUCTIVE_GIT_PATTERN.test(cmd)) {
        return cmd
      }
      const parts = cmd.split(/\s+/)
      const first = parts[0] || ''
      const second = parts[1] || ''
      if (['git', 'npm', 'pnpm', 'yarn', 'bun', 'cargo', 'go', 'docker', 'python', 'python3', 'pytest', 'uv', 'poetry', 'pipenv', 'ruff', 'mvn', 'gradle', 'gradlew', 'staticcheck', 'npx', 'vitest'].includes(first.toLowerCase()) && second && !second.startsWith('-')) {
        return `${first} ${second}`
      }
      return first || '*'
    }
    if (name === 'write_file' || name === 'edit_file') {
      const p = String(args?.path || '')
      const dir = p.includes('/') || p.includes('\\') ? p.replace(/[\\/][^\\/]*$/, '') : p
      return dir || p || '*'
    }
    return '*'
  }

  function checkDecision(layer, name, args, sessionId) {
    if (!layer || layer.size === 0) return null

    let cmd = ''
    if (name === 'run_command') {
      cmd = String(args?.command || '').trim()
      // Command substitutions (e.g. $(...), `...`), background operators, and redirects must never be auto-approved
      if (cmd.includes('$(') || cmd.includes('`') || /(^|[^&])&([^&]|$)/.test(cmd) || /[<>]/.test(cmd)) {
        return null
      }

      // Check for compound command chaining (&&, ||, ;, |, newline)
      if (/(?:&&|\|\||[;&|\n])/.test(cmd)) {
        const subcmds = cmd.split(/(?:&&|\|\||[;&|\n])/).map(s => s.trim()).filter(Boolean)
        if (subcmds.length === 0) return null
        let allAllowed = true
        for (const sub of subcmds) {
          const subDec = checkDecision(layer, name, { command: sub }, sessionId)
          if (subDec === 'deny') return 'deny'
          if (subDec !== 'allow') {
            allAllowed = false
            break
          }
        }
        if (allAllowed) return 'allow'
        return null // Compound command not fully covered by allow rules: require explicit confirmation
      }
    }

    const rk = ruleKey(name, args)
    const exactKey = `${name}:${rk}`
    const exactDec = readEntryDecision(layer.get(exactKey), sessionId)
    if (exactDec != null) return exactDec

    if (name === 'run_command') {
      const firstTok = cmd.split(/\s+/)[0] || cmd
      const firstTokDec = readEntryDecision(layer.get(`${name}:${firstTok}`), sessionId)
      if (firstTokDec != null) return firstTokDec
      const firstWildDec = readEntryDecision(layer.get(`${name}:${firstTok}:*`), sessionId)
      if (firstWildDec != null) return firstWildDec

      for (const [storedKey, entry] of layer.entries()) {
        if (!storedKey.startsWith(`${name}:`)) continue
        const dec = readEntryDecision(entry, sessionId)
        if (dec == null) continue
        const pattern = storedKey.slice(name.length + 1)
        if (pattern === '*') return dec
        if (pattern.endsWith(':*')) {
          const prefix = pattern.slice(0, -2)
          if (cmd === prefix || cmd.startsWith(prefix + ' ') || cmd.startsWith(prefix + '\t')) {
            if (dec === 'allow' && (pattern.startsWith('git ') || pattern === 'git') && DESTRUCTIVE_GIT_PATTERN.test(cmd)) {
              continue
            }
            return dec
          }
        } else if (cmd === pattern || cmd.startsWith(pattern + ' ') || cmd.startsWith(pattern + '\t')) {
          if (dec === 'allow' && (pattern.startsWith('git ') || pattern === 'git') && DESTRUCTIVE_GIT_PATTERN.test(cmd)) {
            continue
          }
          return dec
        }
      }
    }

    const starDec = readEntryDecision(layer.get(`${name}:*`), sessionId)
    if (starDec != null) return starDec
    const emptyDec = readEntryDecision(layer.get(`${name}:`), sessionId)
    if (emptyDec != null) return emptyDec

    return null
  }

  function decision(sessionId, name, args) {
    const sLayer = sessionRules.get(sessionId)
    const sDec = checkDecision(sLayer, name, args, sessionId)
    if (sDec != null) return sDec

    const pDec = checkDecision(persistedRules, name, args, sessionId)
    if (pDec != null) return pDec

    return null
  }

  return {
    setDb,
    ruleKey,
    decision,
    match(sessionId, name, args) {
      return decision(sessionId, name, args) === 'allow'
    },
    add(sessionId, name, args, dec = 'allow') {
      if (!sessionRules.has(sessionId)) sessionRules.set(sessionId, new Map())
      sessionRules.get(sessionId).set(`${name}:${ruleKey(name, args)}`, dec)
    },
    removeSessionRule(sessionId, nameOrKey, rKey) {
      const sMap = sessionRules.get(sessionId)
      if (!sMap) return false
      const fullKey = rKey != null ? `${nameOrKey}:${rKey}` : String(nameOrKey)
      const deleted = sMap.delete(fullKey)
      if (sMap.size === 0) sessionRules.delete(sessionId)
      return deleted
    },
    clear(sessionId) {
      sessionRules.delete(sessionId)
    },
    persist(db, name, rKey, dec = 'allow', sessionIds = null) {
      const targetDb = db || dbRef
      if (!targetDb || typeof targetDb.prepare !== 'function') {
        console.error('[allowRules] Cannot persist rule: no valid db instance available')
        return false
      }
      if (!RULE_DECISIONS.includes(dec)) dec = 'allow'
      const cleanIds = normalizeSessionIds(sessionIds)
      const serialized = serializePersistedValue(dec, cleanIds)
      try {
        targetDb.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
          .run(`${SETTINGS_PREFIX}${name}.${rKey}`, serialized)
      } catch (e) {
        console.error('[allowRules] failed to persist rule:', e)
        return false
      }
      persistedRules.set(`${name}:${rKey}`, { decision: dec, sessionIds: cleanIds })
      return true
    },
    removePersisted(db, name, rKey) {
      const targetDb = db || dbRef
      if (!targetDb || typeof targetDb.prepare !== 'function') {
        console.error('[allowRules] Cannot remove persisted rule: no valid db instance available')
        return false
      }
      try {
        targetDb.prepare('DELETE FROM settings WHERE key = ?').run(`${SETTINGS_PREFIX}${name}.${rKey}`)
      } catch (e) {
        console.error('[allowRules] failed to delete persisted rule:', e)
        return false
      }
      persistedRules.delete(`${name}:${rKey}`)
      return true
    },
    listAll(sessionId) {
      const session = []
      const formatSessionEntry = (sid, k, d) => {
        const idx = k.indexOf(':')
        const tool = idx > -1 ? k.slice(0, idx) : k
        const rk = idx > -1 ? k.slice(idx + 1) : '*'
        return { sessionId: sid, key: k, tool, ruleKey: rk, decision: d }
      }
      if (sessionId != null) {
        const sMap = sessionRules.get(sessionId) || sessionRules.get(Number(sessionId))
        if (sMap) {
          for (const [k, d] of sMap.entries()) session.push(formatSessionEntry(sessionId, k, d))
        }
      } else {
        for (const [sid, sMap] of sessionRules.entries()) {
          for (const [k, d] of sMap.entries()) session.push(formatSessionEntry(sid, k, d))
        }
      }
      const persisted = []
      for (const [k, entry] of persistedRules.entries()) {
        const idx = k.indexOf(':')
        const tool = idx > -1 ? k.slice(0, idx) : k
        const rk = idx > -1 ? k.slice(idx + 1) : '*'
        persisted.push({
          tool,
          ruleKey: rk,
          decision: entry.decision,
          sessionIds: entry.sessionIds || null,
          key: k,
        })
      }
      return { session, persisted }
    },
    applyPreset(db, preset) {
      const validPresets = ['safe_git', 'test_runners', 'read_tools']
      if (!validPresets.includes(preset)) {
        return { ok: false, error: `unsupported preset: ${preset}`, added: 0 }
      }
      const targetDb = db || dbRef
      let rules = []
      if (preset === 'safe_git') {
        rules = [
          { name: 'run_command', ruleKey: 'git status' },
          { name: 'run_command', ruleKey: 'git diff' },
          { name: 'run_command', ruleKey: 'git log' },
          { name: 'run_command', ruleKey: 'git branch' },
          { name: 'run_command', ruleKey: 'git show' },
          { name: 'run_command', ruleKey: 'git rev-parse' },
        ]
      } else if (preset === 'test_runners') {
        const { getAllTestRunnerKeys } = require('../languages/registry')
        const keys = Array.from(new Set(['npm test', 'npm run test', 'pnpm test', 'yarn test', 'cargo test', 'pytest', 'vitest', ...getAllTestRunnerKeys()]))
        rules = keys.map((ruleKey) => ({ name: 'run_command', ruleKey }))
      } else if (preset === 'read_tools') {
        rules = [
          { name: 'read_file', ruleKey: '*' },
          { name: 'list_dir', ruleKey: '*' },
          { name: 'glob_find', ruleKey: '*' },
          { name: 'grep_search', ruleKey: '*' },
        ]
      }
      let added = 0
      for (const r of rules) {
        const ruleId = `${r.name}:${r.ruleKey}`
        // Preserve user's existing deny/ask/session-scoped rules instead of clobbering them.
        if (persistedRules.has(ruleId)) continue
        this.persist(targetDb, r.name, r.ruleKey, 'allow')
        added++
      }
      return { ok: true, added }
    }
  }
}

/**
 * Build the callbacks object for runToolLoop.
 *
 * @param {object}       opts
 * @param {object}       opts.db               database handle
 * @param {function}     opts.send             (channel, payload) → void  outgoing events
 * @param {function}     [opts.getWc]          () → WebContents|null  for reply listeners
 * @param {string|number} opts.sessionId
 * @param {number}       opts.msgId
 * @param {AbortController} opts.controller
 * @param {string}       opts.source           'chat' | 'task'
 * @param {object}       opts.allowRules       createAllowRulesStore() instance
 * @param {object}       [opts.model]          resolved model (for price columns)
 * @returns {object} callbacks bag — spread directly into runToolLoop options
 */
function createLeadingBatcher(flushFn, delayMs = 16) {
  let pending = ''
  let timer = null
  const flush = () => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    if (!pending) return
    const chunk = pending
    pending = ''
    flushFn(chunk)
  }
  const push = (delta) => {
    if (!delta) return
    if (!timer) {
      flushFn(delta)
      timer = setTimeout(() => {
        timer = null
        if (pending) flush()
      }, delayMs)
      if (typeof timer.unref === 'function') timer.unref()
    } else {
      pending += delta
    }
  }
  return { push, flush }
}

function buildToolLoopCallbacks({ db, send, getWc, sessionId, msgId, controller, source, allowRules, model }) {
  // Wrap every outgoing send in try/catch so a dead renderer never throws.
  const safeSend = (c, p) => { try { send(c, p) } catch {} }

  const callbacks = {}

  let thinkingStartedAt = null
  let accumulatedThinking = ''
  let thinkingDurationMs = 0
  let roundStartedAt = Date.now()
  let roundFirstTokenAt = null
  let lastReportedOutputTokens = 0

  let timelineSegments = []
  let nextSeq = 0
  let activeThinkingSeg = null
  let currentRoundDepth = 0
  let activeStreamSeq = null

  const stripInlineImages = (s) =>
    s.replace(/data:image\/[^;\s"']+;base64,[A-Za-z0-9+/=]+/g, '[image omitted]')
  const redactText = (s) => {
    try {
      const { redactMiddleware } = require('../llm/toolResultMiddleware')
      return redactMiddleware(s, { db })
    } catch {
      return s
    }
  }
  const capText = (v, max = 4000) => {
    if (v == null) return null
    let str
    if (typeof v === 'string') {
      str = v
    } else if (Array.isArray(v)) {
      const parts = v.map((part) => {
        if (typeof part === 'string') return part
        if (part && typeof part === 'object') {
          if (typeof part.text === 'string') return part.text
          if (part.type === 'image' || part.type === 'image_url') return '[image omitted]'
        }
        try { return JSON.stringify(part) } catch { return String(part) }
      })
      str = parts.join('\n')
    } else {
      try { str = JSON.stringify(v) } catch { str = String(v) }
    }
    str = redactText(stripInlineImages(str))
    return str.length > max ? str.slice(0, max) + '\n…[truncated]' : str
  }
  const jsonLen = (v) => {
    try { return JSON.stringify(v)?.length ?? 0 } catch { return String(v).length }
  }
  const PRIORITY_ARG_KEYS = ['path', 'file_path', 'command', 'tool_name']
  const MAX_ARGS_BUDGET = 16000
  const redactArgs = (args, depth = 0, ctx = { toolName: '', budget: MAX_ARGS_BUDGET, key: '' }) => {
    if (args == null) { ctx.budget -= 4; return args }
    if (typeof args === 'string') {
      const perFieldCap = ctx.toolName === 'run_command' && ctx.key === 'command' && depth <= 1 ? 12000 : 2000
      const cap = Math.min(perFieldCap, Math.max(0, ctx.budget - 2))
      if (cap === 0) return '…[truncated]'
      const val = capText(args, cap)
      ctx.budget -= jsonLen(val)
      return val
    }
    if (depth > 4) { ctx.budget -= 10; return '[nested]' }
    if (ctx.budget <= 0) { ctx.budget -= 13; return '[truncated]' }
    if (Array.isArray(args)) {
      const out = []
      const prevKey = ctx.key
      ctx.key = ''
      ctx.budget -= 2
      let processed = 0
      const markerReserve = jsonLen(`…[+${args.length} truncated]`) + 2
      for (const item of args.slice(0, 40)) {
        if (ctx.budget <= markerReserve) break
        ctx.budget -= 1
        out.push(redactArgs(item, depth + 1, ctx))
        processed++
      }
      if (args.length > processed) {
        const marker = `…[+${args.length - processed} truncated]`
        ctx.budget -= jsonLen(marker) + 1
        out.push(marker)
      }
      ctx.key = prevKey
      return out
    }
    if (typeof args === 'object') {
      const entries = Object.entries(args)
      entries.sort(([a], [b]) => {
        const ai = PRIORITY_ARG_KEYS.indexOf(a)
        const bi = PRIORITY_ARG_KEYS.indexOf(b)
        if (ai !== -1 && bi !== -1) return ai - bi
        if (ai !== -1) return -1
        if (bi !== -1) return 1
        return 0
      })
      const out = {}
      const prevKey = ctx.key
      ctx.budget -= 2
      for (const [k, val] of entries) {
        const keyCost = jsonLen(k) + 2
        if (ctx.budget <= keyCost && !PRIORITY_ARG_KEYS.includes(k)) {
          break
        }
        ctx.budget -= keyCost
        ctx.key = k
        out[k] = redactArgs(val, depth + 1, ctx)
      }
      ctx.key = prevKey
      return out
    }
    ctx.budget -= jsonLen(args)
    return args
  }
  const TRUNC_MARKER_RE = /^…\[\+(\d+) truncated\]$/
  const shrinkNestedArgs = (v, maxStr = 256, maxArr = 5, depth = 0, key = '') => {
    if (typeof v === 'string') {
      return v.length > maxStr ? v.slice(0, maxStr) + '\n…[truncated]' : v
    }
    if (depth > 4 || v == null || typeof v !== 'object') return v
    if (Array.isArray(v)) {
      let priorOmitted = 0
      let rawItems = v
      const last = v.length > 0 ? v[v.length - 1] : null
      const markerMatch = typeof last === 'string' ? TRUNC_MARKER_RE.exec(last) : null
      if (markerMatch) {
        priorOmitted = Number(markerMatch[1]) || 0
        rawItems = v.slice(0, -1)
      }
      const limit = key === 'write_paths' ? Math.max(maxArr, 25) : maxArr
      const items = rawItems.slice(0, limit).map((item) => shrinkNestedArgs(item, maxStr, maxArr, depth + 1, ''))
      const totalOmitted = priorOmitted + Math.max(0, rawItems.length - limit)
      if (totalOmitted > 0) {
        items.push(`…[+${totalOmitted} truncated]`)
      }
      return items
    }
    const out = {}
    for (const [k, val] of Object.entries(v)) {
      out[k] = shrinkNestedArgs(val, maxStr, maxArr, depth + 1, k)
    }
    return out
  }
  const compactArgsForDb = (tool) => {
    const compacted = redactArgs(tool.args, 0, { toolName: tool.name, budget: MAX_ARGS_BUDGET, key: '' })
    if (compacted && typeof compacted === 'object' && !Array.isArray(compacted) && jsonLen(compacted) > MAX_ARGS_BUDGET) {
      for (const maxStr of [256, 96]) {
        if (jsonLen(compacted) <= MAX_ARGS_BUDGET) break
        for (const k of Object.keys(compacted)) {
          if (jsonLen(compacted) <= MAX_ARGS_BUDGET) break
          if (PRIORITY_ARG_KEYS.includes(k)) continue
          compacted[k] = shrinkNestedArgs(compacted[k], maxStr, 5, 0, k)
        }
      }
      const keys = Object.keys(compacted)
      for (let i = keys.length - 1; i >= 0 && jsonLen(compacted) > MAX_ARGS_BUDGET; i--) {
        if (!PRIORITY_ARG_KEYS.includes(keys[i])) delete compacted[keys[i]]
      }
    }
    return compacted
  }
  const compactToolForDb = (tool) => ({
    name: tool.name,
    args: compactArgsForDb(tool),
    result: capText(tool.result),
    error: capText(tool.error, 2000),
    failureKind: tool.failure_kind ?? tool.failureKind ?? null,
    recoveryHint: tool.recovery_hint ?? tool.recoveryHint ?? null,
    risk: tool.risk ?? null,
    latencyMs: tool.latencyMs ?? null,
    startedAt: tool.startedAt ?? null,
    checkpointId: tool.checkpointId ?? null,
    diff: capText(tool.diff, 4000),
    exitCode: tool.exitCode ?? null,
    commandFailed: tool.commandFailed ?? false,
    timedOut: tool.timedOut ?? false,
    added: tool.added ?? null,
    removed: tool.removed ?? null,
    depth: tool.depth ?? null,
  })
  const upsertToolSegment = (entry) => {
    const d = typeof entry?.depth === 'number' ? entry.depth : currentRoundDepth
    const isCompletion = entry?.result != null || entry?.error != null
    const entryId = entry?.callId ?? entry?.id ?? null
    // Only match a pending start when the incoming event is a completion (or shares an explicit callId);
    // concurrent duplicate starts must each allocate their own segment so neither overwrites the other.
    if (isCompletion || entryId != null) {
      for (let i = 0; i < timelineSegments.length; i++) {
        const seg = timelineSegments[i]
        if (seg.kind !== 'tool' || seg.tool.result != null || seg.tool.error != null) continue
        const segId = seg.tool?.callId ?? seg.tool?.id ?? null
        const sameCall = entryId != null && segId != null
          ? entryId === segId
          : (entryId == null && segId == null && seg.depth === d && seg.tool.name === entry.name)
        if (sameCall) {
          seg.tool = entry
          return seg.seq
        }
      }
    }
    const seq = ++nextSeq
    timelineSegments.push({ kind: 'tool', seq, depth: d, tool: entry })
    return seq
  }

  let pendingThinkMeta = { depth: 0, seq: undefined }
  let pendingStreamMeta = { depth: 0, seq: undefined }

  const thinkingBatcher = createLeadingBatcher((delta) => {
    safeSend('chat:thinking-chunk', {
      messageId: msgId,
      sessionId,
      delta,
      done: false,
      depth: pendingThinkMeta.depth,
      seq: pendingThinkMeta.seq,
    })
  })
  const streamBatcher = createLeadingBatcher((delta) => {
    safeSend('chat:stream-chunk', {
      messageId: msgId,
      sessionId,
      delta,
      done: false,
      depth: pendingStreamMeta.depth,
      seq: pendingStreamMeta.seq,
    })
  })
  const toolStreamBatcher = createLeadingBatcher((text) => {
    safeSend('chat:tool-stream', { messageId: msgId, sessionId, text, done: false })
  }, 50)

  callbacks.flushStreams = () => {
    thinkingBatcher.flush()
    streamBatcher.flush()
    toolStreamBatcher.flush()
  }
  if (controller?.signal) {
    controller.signal.addEventListener('abort', () => callbacks.flushStreams(), { once: true })
  }

  // Always hook up thinking start/end/delta for all models so any model with reasoning or <think> tags streams live
  callbacks.onThinkingStart = (meta) => {
    thinkingBatcher.flush()
    streamBatcher.flush()
    activeStreamSeq = null
    const d = typeof meta?.depth === 'number' ? meta.depth : currentRoundDepth
    currentRoundDepth = d
    thinkingStartedAt = Date.now()
    if (roundFirstTokenAt == null) roundFirstTokenAt = thinkingStartedAt
    const seq = ++nextSeq
    activeThinkingSeg = { kind: 'thinking', seq, depth: d, text: '', startedAt: thinkingStartedAt, durationMs: 0 }
    pendingThinkMeta = { depth: d, seq }
    timelineSegments.push(activeThinkingSeg)
    safeSend('chat:thinking-start', { messageId: msgId, sessionId, startedAt: thinkingStartedAt, depth: d, seq })
  }
  callbacks.onThinkingEnd = (meta) => {
    thinkingBatcher.flush()
    const d = typeof meta?.depth === 'number' ? meta.depth : (activeThinkingSeg?.depth ?? currentRoundDepth)
    const durationMs = thinkingStartedAt ? Date.now() - thinkingStartedAt : 0
    thinkingDurationMs += durationMs
    const seq = activeThinkingSeg?.seq
    if (activeThinkingSeg) {
      activeThinkingSeg.durationMs = durationMs
      if (!activeThinkingSeg.text) {
        timelineSegments = timelineSegments.filter((s) => s !== activeThinkingSeg)
      }
      activeThinkingSeg = null
    }
    thinkingStartedAt = null
    safeSend('chat:thinking-end', { messageId: msgId, sessionId, durationMs, depth: d, seq })
  }
  callbacks.onThinkingDelta = (text, meta) => {
    const d = typeof meta?.depth === 'number' ? meta.depth : currentRoundDepth
    currentRoundDepth = d
    if (text) {
      if (roundFirstTokenAt == null) roundFirstTokenAt = Date.now()
      accumulatedThinking += text
      if (!activeThinkingSeg) {
        const seq = ++nextSeq
        activeThinkingSeg = { kind: 'thinking', seq, depth: d, text: '', startedAt: thinkingStartedAt || Date.now(), durationMs: 0 }
        timelineSegments.push(activeThinkingSeg)
      }
      activeThinkingSeg.text += text
      pendingThinkMeta = { depth: activeThinkingSeg.depth, seq: activeThinkingSeg.seq }
    }
    thinkingBatcher.push(text)
  }
  callbacks.getThinkingData = () => ({
    content: accumulatedThinking,
    durationMs: thinkingDurationMs + (thinkingStartedAt ? Date.now() - thinkingStartedAt : 0),
  })
  callbacks.getTimelineSegments = () => {
    const now = Date.now()
    const out = []
    for (const seg of timelineSegments) {
      if (seg.kind === 'thinking') {
        if (!seg.text) continue
        const durationMs = seg === activeThinkingSeg && thinkingStartedAt
          ? Math.max(0, now - thinkingStartedAt)
          : (seg.durationMs || 0)
        out.push({ kind: 'thinking', seq: seg.seq, depth: seg.depth, text: seg.text, startedAt: seg.startedAt, durationMs })
      } else if (seg.kind === 'text') {
        if (!seg.text) continue
        out.push({ kind: 'text', seq: seg.seq, depth: seg.depth, text: seg.text, step: seg.step, stepKind: seg.stepKind })
      } else if (seg.kind === 'tool') {
        out.push({ kind: 'tool', seq: seg.seq, depth: seg.depth, tool: compactToolForDb(seg.tool) })
      }
    }
    return out.sort((a, b) => a.seq - b.seq)
  }
  callbacks.onStreamDelta = (delta, meta) => {
    const d = typeof meta?.depth === 'number' ? meta.depth : currentRoundDepth
    if (d !== currentRoundDepth) {
      streamBatcher.flush()
      currentRoundDepth = d
      activeStreamSeq = null
    }
    if (delta) {
      if (roundFirstTokenAt == null) roundFirstTokenAt = Date.now()
      if (activeStreamSeq == null) activeStreamSeq = ++nextSeq
      pendingStreamMeta = { depth: d, seq: activeStreamSeq }
    }
    streamBatcher.push(delta)
  }

  callbacks.onToolCall = (entry) => {
    callbacks.flushStreams()
    activeStreamSeq = null
    const seq = upsertToolSegment(entry)
    safeSend('chat:tool-call', { messageId: msgId, sessionId, tool: entry, seq })
  }

  callbacks.onPlanStep = (step) => {
    callbacks.flushStreams()
    const d = typeof step?.depth === 'number' ? step.depth : currentRoundDepth
    const text = step?.assistantText || ''
    const isObserve = step?.kind === 'observe'
    const seq = !isObserve && activeStreamSeq != null ? activeStreamSeq : ++nextSeq
    if (!isObserve) activeStreamSeq = null
    if (text) {
      const seg = { kind: 'text', seq, depth: d, text, step: step.step, stepKind: step.kind }
      if (isObserve) {
        timelineSegments.push(seg)
      } else {
        const existingIdx = timelineSegments.findIndex(
          (s) => s.kind === 'text' && s.depth === d && s.step === step.step && s.stepKind === step.kind
        )
        if (existingIdx >= 0) {
          timelineSegments[existingIdx] = { ...seg, seq: timelineSegments[existingIdx].seq }
        } else {
          timelineSegments.push(seg)
        }
      }
    }
    safeSend('chat:plan-step', { messageId: msgId, sessionId, step, seq })
  }

  callbacks.onStatus = (s) => {
    if (s.kind === 'budget_exhausted') {
      safeSend('chat:status', { messageId: msgId, sessionId, text: s.text, kind: 'budget_exhausted' })
    } else {
      safeSend('chat:status', { messageId: msgId, sessionId, text: s.text, kind: s.kind || 'step' })
    }
  }

  callbacks.onTodoUpdate = (todos) =>
    safeSend('chat:todo-update', { messageId: msgId, sessionId, todos })

  callbacks.onPlanSnapshot = (plan) =>
    safeSend('chat:plan-snapshot', { messageId: msgId, sessionId, plan })

  callbacks.onSubagentEvent = (event) =>
    safeSend('chat:subagent-event', { messageId: msgId, sessionId, event })

  // Live token/cost reporting: toolLoop calls onUsage({input, output, ...}) after
  // each model round with the loop-accumulated totals. Compute the USD cost
  // from the resolved model's price columns (0 when unpriced), extract any
  // prompt cache & throughput telemetry, and emit a chat:usage event.
  callbacks.onUsage = (usage) => {
    const now = Date.now()
    const inputTokens = Number(usage?.input ?? usage?.prompt_tokens ?? usage?.input_tokens) || 0
    const outputTokens = Number(usage?.output ?? usage?.completion_tokens ?? usage?.output_tokens) || 0
    const cacheReadTokens = Number(
      usage?.cacheReadTokens ??
      usage?.cache_read_tokens ??
      usage?.cache_read_input_tokens ??
      usage?.cached_tokens ??
      usage?.prompt_tokens_details?.cached_tokens ??
      0
    ) || 0
    const cacheWriteTokens = Number(
      usage?.cacheWriteTokens ??
      usage?.cache_write_tokens ??
      usage?.cache_creation_tokens ??
      usage?.cache_creation_input_tokens ??
      0
    ) || 0

    const deltaOutput = Math.max(0, outputTokens - lastReportedOutputTokens)
    lastReportedOutputTokens = Math.max(lastReportedOutputTokens, outputTokens)

    let tokensPerSec
    const explicitTps = Number(usage?.tokensPerSec)
    if (Number.isFinite(explicitTps) && explicitTps > 0) {
      tokensPerSec = Math.round(explicitTps * 10) / 10
    } else {
      const explicitMs = Number(usage?.latencyMs ?? usage?.durationMs)
      const measuredMs = Number.isFinite(explicitMs) && explicitMs > 0
        ? explicitMs
        : (now - (roundFirstTokenAt ?? roundStartedAt))
      const tokForRate = deltaOutput > 0 ? deltaOutput : outputTokens
      if (tokForRate > 0 && measuredMs >= 50) {
        const computed = tokForRate / (measuredMs / 1000)
        if (Number.isFinite(computed) && computed > 0) {
          tokensPerSec = Math.round(computed * 10) / 10
        }
      }
    }
    roundStartedAt = now
    roundFirstTokenAt = null

    let costUsd = 0
    try {
      const { computeCost } = require('../utils/cost')
      costUsd = computeCost(model, {
        prompt_tokens: inputTokens,
        completion_tokens: outputTokens,
        cache_read_tokens: cacheReadTokens,
      })
    } catch {}
    const payload = {
      sessionId,
      messageId: msgId,
      inputTokens,
      outputTokens,
      costUsd,
      cacheReadTokens,
      cacheWriteTokens,
    }
    if (tokensPerSec !== undefined) {
      payload.tokensPerSec = tokensPerSec
    }
    safeSend('chat:usage', payload)
  }

  // Stream tool output (run_command stdout, etc.) in real-time with 50ms leading batching.
  // Flush buffered chunks before emitting the done signal so no trailing output is lost.
  callbacks.onStream = (chunk) => {
    if (chunk?.text) {
      toolStreamBatcher.push(String(chunk.text))
    }
    if (chunk?.type === 'done') {
      toolStreamBatcher.flush()
      safeSend('chat:tool-stream', { messageId: msgId, sessionId, text: '', done: true })
    }
  }

  // Audit log + learning observation sink. There is intentionally one learning
  // curator now: strategy reflection. The older GEP cycle used to run beside it,
  // producing a second, opaque guidance path with different semantics.
  callbacks.onAudit = (trace) => {
    try { db.addAuditLog({ sessionId, turnId: msgId, payload: trace }) } catch {}
    // The Evolution page toggles this single flag. When paused, do not collect
    // or run automatic learning work; manual reflection remains available.
    try {
      const featureFlags = require('../featureFlags')
      if (!featureFlags.isEnabled(db, 'skills.selfEvolution')) return
    } catch {
      return
    }
    try {
      const reflect = require('../evolution/reflect')
      const queued = reflect.noteTrace(trace)
      if (!queued.queued) return

      const overCapacity = require('../evolution/strategyStore').stats().needsMerge
      const highSignalFailure = String(trace?.finalStatus || '') !== 'success'
      if (
        (queued.count >= reflect.REFLECT_EVERY_N_TRACES || overCapacity || highSignalFailure) &&
        reflect.canAutoReflect(db)
      ) {
        const scheduler = require('../cron/scheduler')
        scheduler.nudgeIdleTask?.('strategy-reflect', db)
      }
    } catch {}
  }

  // AskUserQuestion: surface a structured question dialog and await the user's
  // choice. Returns a JSON string of answers as the tool result.
  callbacks.onAskUser = (questions) => new Promise((resolve) => {
    const reqId = `${msgId}:q:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`
    const safeWc = getWc ? getWc() : null
    let settled = false
    const finish = (val) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      controller.signal.removeEventListener('abort', onAbort)
      safeWc?.removeListener('chat:question-reply', onReply)
      resolve(val)
    }
    const onReply  = (_e, r) => { if (r && r.reqId === reqId) finish(JSON.stringify(r.answers || [])) }
    const onAbort  = () => {
      safeSend('chat:question-expired', { reqId })
      finish(JSON.stringify([{ question: questions[0]?.question, answer: '(aborted)' }]))
    }
    const onTimeout = () => {
      safeSend('chat:question-expired', { reqId })
      finish(JSON.stringify([{ answer: '(no response)' }]))
    }
    const timer = setTimeout(onTimeout, 300000) // 5 min
    controller.signal.addEventListener('abort', onAbort)
    if (!safeWc) { finish(JSON.stringify([{ answer: '(no window)' }])); return }
    safeWc.on('chat:question-reply', onReply)
    safeSend('chat:question', { reqId, messageId: msgId, sessionId, questions })
  })

  callbacks.checkSavedRule = (name, args) => {
    if (!allowRules) return null
    return typeof allowRules.decision === 'function'
      ? allowRules.decision(sessionId, name, args)
      : (allowRules.match(sessionId, name, args) ? 'allow' : null)
  }

  // requestPermission: check allow-rules first; otherwise prompt the user via
  // the permission dialog. 60s timeout. `source` field tells the renderer
  // whether this is a 'chat' turn or a 'task' background run. `reason` (when
  // present) carries the policy attribution, e.g. capability axis ask.
  callbacks.requestPermission = ({ name, args, risk, reason, diff, isTainted, taintReason }) => {
    const ruleDec = allowRules
      ? (typeof allowRules.decision === 'function'
          ? allowRules.decision(sessionId, name, args)
          : (allowRules.match(sessionId, name, args) ? 'allow' : null))
      : null
    if (ruleDec === 'deny') return Promise.resolve(false)
    // If not tainted, respect persisted/session allow-rules. If tainted by external untrusted input, require explicit confirmation!
    if (!isTainted && ruleDec === 'allow') return Promise.resolve(true)
    let impactPreview = null
    try { impactPreview = require('../tools/toolImpact').toolImpact(name, args) } catch {}
    let diffPreview = diff || null
    if (!diffPreview && ['write_file', 'edit_file', 'apply_patch'].includes(name)) {
      try { diffPreview = require('../tools/toolImpact').generateDiff(name, args)?.diff } catch {}
    }
    return new Promise((resolve) => {
      const reqId = `${msgId}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`
      const safeWc = getWc ? getWc() : null
      let settled = false
      const finish = (val) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        controller.signal.removeEventListener('abort', onAbort)
        safeWc?.removeListener('chat:permission-reply', onReply)
        resolve(val)
      }
      const onReply = (_e, r) => {
        if (!r || r.reqId !== reqId) return
        if (r.allowed && r.remember && !isTainted) {
          const isPermanent = r.remember === 'remember' || r.remember === 'permanent' || r.remember === true
          const rKey = allowRules.ruleKey(name, args)
          let persisted = false
          if (isPermanent && typeof allowRules.persist === 'function') {
            try {
              persisted = !!allowRules.persist(db, name, rKey, 'allow')
            } catch (e) {
              console.error('[permission-reply] failed to persist rule:', e)
            }
          }
          if (!isPermanent || !persisted) {
            allowRules.add(sessionId, name, args)
          }
        }
        finish(!!r.allowed)
      }
      const onAbort   = () => {
        safeSend('chat:permission-expired', { reqId })
        finish(false)
      }
      const onTimeout = () => {
        safeSend('chat:permission-expired', { reqId })
        finish(false)
      }
      const timer = setTimeout(onTimeout, 60000)
      controller.signal.addEventListener('abort', onAbort)
      if (!safeWc) { finish(false); return }
      safeWc.on('chat:permission-reply', onReply)
      safeSend('chat:permission-request', {
        reqId, messageId: msgId, sessionId, name, args, risk,
        impact: impactPreview,
        diff: diffPreview,
        isTainted: !!isTainted,
        taintReason: taintReason || undefined,
        source,
        reason: reason || undefined,
      })
    })
  }

  return callbacks
}

module.exports = { createAllowRulesStore, buildToolLoopCallbacks, createLeadingBatcher }
