// subagent.handler.js — IPC surface for Subagent Inspector & Live Control,
// delegating to llm/subagentSupervisor.js and SQLite session/message queries.
// Follows the IPC trio contract (handler + preload.js + env.d.ts).

const subagentSupervisor = require('../llm/subagentSupervisor')
const { classifyProviderEndpoint } = require('../llm/providerTopology')

const TERMINAL_STATUSES = new Set(['completed', 'done', 'failed', 'error', 'cancelled', 'timeout'])
const VALID_ACTIONS = new Set(['steer', 'hot_swap_model', 'cancel'])

function sanitizeProviderMeta(provider) {
  if (!provider || typeof provider !== 'object') return null
  const { api_key, apiKey, ...rest } = provider
  return rest
}

function sanitizeReport(report) {
  if (!report || typeof report !== 'object') return report
  const out = { ...report }
  if (out.provider) out.provider = sanitizeProviderMeta(out.provider)
  return out
}

function parseSessionIdFromSyntheticId(subagentId) {
  if (typeof subagentId !== 'string') return null
  const m = subagentId.match(/^session_(\d+)$/)
  return m ? Number(m[1]) : null
}

function parseTimestampMs(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return val
  if (!val) return null
  const ms = new Date(val).getTime()
  return Number.isFinite(ms) ? ms : null
}

function buildProviderMap(db) {
  const map = new Map()
  if (!db) return map
  try {
    const rows = typeof db.getProvidersMetadata === 'function'
      ? db.getProvidersMetadata()
      : (typeof db.getProviders === 'function' ? db.getProviders() : [])
    for (const p of rows || []) {
      if (p && p.id != null) map.set(Number(p.id), p)
    }
  } catch {}
  return map
}

function buildSubagentTaskMap(db) {
  const map = new Map()
  if (!db) return map
  try {
    let rows = []
    if (typeof db.prepare === 'function') {
      rows = db
        .prepare("SELECT * FROM agent_task WHERE kind = 'subagent' AND session_id IS NOT NULL ORDER BY id DESC LIMIT 200")
        .all()
    } else if (typeof db.listAgentTasks === 'function') {
      rows = (db.listAgentTasks(200) || []).filter((r) => r && r.kind === 'subagent' && r.session_id != null)
    }
    for (const r of rows || []) {
      const sid = Number(r.session_id)
      if (Number.isFinite(sid) && !map.has(sid)) map.set(sid, r)
    }
  } catch {}
  return map
}

function resolveEndpointKind(providerObj, dbProvider) {
  const url = providerObj?.api_url || providerObj?.baseUrl || providerObj?.base_url || dbProvider?.api_url || ''
  const name = providerObj?.name || dbProvider?.name || ''
  if (!url && !name) return null
  try {
    return classifyProviderEndpoint(url, name).endpointKind
  } catch {
    return null
  }
}

function getUsageForSession(db, sessionId) {
  if (!db || sessionId == null || typeof db.prepare !== 'function') {
    return { inputTokens: 0, outputTokens: 0, costUsd: 0 }
  }
  try {
    const row = db
      .prepare('SELECT COALESCE(SUM(prompt_tokens), 0) AS inp, COALESCE(SUM(completion_tokens), 0) AS outp, COALESCE(SUM(cost), 0) AS cost FROM usage_log WHERE session_id = ?')
      .get(Number(sessionId))
    if (!row) return { inputTokens: 0, outputTokens: 0, costUsd: 0 }
    return {
      inputTokens: Number(row.inp || 0),
      outputTokens: Number(row.outp || 0),
      costUsd: Number(row.cost || 0),
    }
  } catch {
    return { inputTokens: 0, outputTokens: 0, costUsd: 0 }
  }
}

function parseLiveToolEvents(streamEvents) {
  const toolEvents = []
  for (const ev of streamEvents || []) {
    if (!ev || typeof ev !== 'object') continue
    if (
      ev.type === 'tool_call_start' ||
      ev.type === 'tool_start' ||
      ev.type === 'tool_result' ||
      ev.type === 'tool_end' ||
      ev.type === 'tool_error'
    ) {
      let parsed = null
      if (typeof ev.content === 'string') {
        try { parsed = JSON.parse(ev.content) } catch { parsed = { raw: ev.content } }
      } else if (ev.content && typeof ev.content === 'object') {
        parsed = ev.content
      }
      toolEvents.push({
        seq: ev.seq,
        type: ev.type,
        timestamp: ev.timestamp,
        elapsedMs: ev.elapsedMs,
        name: parsed?.name || parsed?.toolName || parsed?.tool?.name || 'tool',
        args: parsed?.args ?? parsed?.tool?.args ?? null,
        result: parsed?.result ?? parsed?.tool?.result ?? null,
        error: parsed?.error ?? parsed?.tool?.error ?? null,
        latencyMs: parsed?.latencyMs ?? parsed?.tool?.latencyMs ?? null,
      })
    }
  }
  return toolEvents
}

function resolveModelAndProviderForSwap(db, rawProviderId, rawModelId) {
  let model = null
  let provider = null

  if (db) {
    // 1. Try numeric model id first
    const numMid = Number(rawModelId)
    if (Number.isInteger(numMid) && numMid > 0 && typeof db.getModel === 'function') {
      try { model = db.getModel(numMid) } catch {}
    }
    // 2. Fallback: match by model_name
    if (!model && rawModelId != null && String(rawModelId).trim() !== '') {
      try {
        const all = typeof db.getAllModelsMetadata === 'function'
          ? db.getAllModelsMetadata()
          : (typeof db.getAllModels === 'function' ? db.getAllModels() : [])
        const targetName = String(rawModelId).trim()
        const pidFilter = rawProviderId != null && rawProviderId !== '' ? Number(rawProviderId) : null
        model = (all || []).find((m) =>
          m.model_name === targetName && (pidFilter == null || !Number.isFinite(pidFilter) || Number(m.provider_id) === pidFilter)
        ) || (all || []).find((m) => m.model_name === targetName) || null
      } catch {}
    }

    const effectiveProviderId = rawProviderId != null && rawProviderId !== ''
      ? rawProviderId
      : (model ? model.provider_id : null)

    if (effectiveProviderId != null && effectiveProviderId !== '') {
      const pid = Number(effectiveProviderId)
      const lookupId = Number.isInteger(pid) && pid > 0 ? pid : effectiveProviderId
      try {
        if (typeof db.getProviderDecrypted === 'function') {
          provider = db.getProviderDecrypted(lookupId)
        } else if (typeof db.getProvider === 'function') {
          provider = db.getProvider(lookupId)
        }
      } catch {}
    }
  }

  return { model, provider }
}

function registerSubagentHandlers(ipcMain, db, deps = {}) {
  const supervisor = deps.subagentSupervisor || subagentSupervisor

  ipcMain.handle('subagent:list', (_e, opts = {}) => {
    if (opts != null && (typeof opts !== 'object' || Array.isArray(opts))) {
      return []
    }
    const o = opts || {}
    const filterParentId = o.parentSessionId != null && o.parentSessionId !== ''
      ? Number(o.parentSessionId)
      : null
    if (filterParentId != null && !Number.isFinite(filterParentId)) return []
    const includeCompleted = o.includeCompleted !== false

    const providerMap = buildProviderMap(db)
    const taskMap = buildSubagentTaskMap(db)
    const items = []
    const byChildSessionId = new Map()

    // 1. Live subagent records from subagentSupervisor
    const activeRecords = typeof supervisor.listActiveSubagents === 'function'
      ? supervisor.listActiveSubagents()
      : Array.from((supervisor.activeSubagents && supervisor.activeSubagents.values()) || [])

    for (const rec of activeRecords) {
      if (!rec) continue
      const recParent = rec.parentSessionId != null ? Number(rec.parentSessionId) : null
      const recRoot = rec.rootSessionId != null ? Number(rec.rootSessionId) : null
      if (filterParentId != null && recParent !== filterParentId && recRoot !== filterParentId) continue

      const snap = rec.liveBuffer && typeof rec.liveBuffer.snapshot === 'function'
        ? rec.liveBuffer.snapshot({ tailCount: 1 })
        : null

      let effectiveStatus = rec.status || 'running'
      if (
        effectiveStatus === 'running' &&
        snap &&
        rec.stallTimeoutMs > 0 &&
        snap.idleSinceLastActivityMs >= rec.stallTimeoutMs &&
        !snap.currentTool
      ) {
        effectiveStatus = 'stalled_suspected'
      }

      if (!includeCompleted && TERMINAL_STATUSES.has(effectiveStatus)) continue

      const numProvId = Number(rec.providerId)
      const dbProv = Number.isInteger(numProvId) ? providerMap.get(numProvId) : null
      const providerName = rec.provider?.name || dbProv?.name || (rec.providerId != null ? String(rec.providerId) : null)
      const endpointKind = resolveEndpointKind(rec.provider, dbProv)
      const modelId = rec.model?.model_name || rec.model?.display_name || (rec.modelId != null ? String(rec.modelId) : null)
      const childSid = rec.childSessionId != null ? Number(rec.childSessionId) : null
      const usage = childSid != null ? getUsageForSession(db, childSid) : { inputTokens: 0, outputTokens: 0, costUsd: 0 }
      const outputTokens = usage.outputTokens > 0 ? usage.outputTokens : (snap?.estimatedTokens || 0)
      const latencyMs = rec.completedAt && rec.startedAt
        ? Math.max(0, rec.completedAt - rec.startedAt)
        : (snap ? snap.elapsedMs : (rec.startedAt ? Math.max(0, Date.now() - rec.startedAt) : null))
      const currentTool = snap?.currentTool || null
      const currentStatus = currentTool ? `Running ${currentTool}` : effectiveStatus

      const entry = {
        id: String(rec.subagentId),
        childSessionId: childSid,
        parentSessionId: recParent,
        name: rec.name || rec.role || String(rec.subagentId),
        role: rec.role || null,
        task: String(rec.taskPrompt || ''),
        status: effectiveStatus,
        providerName,
        providerId: rec.providerId ?? null,
        endpointKind,
        modelId,
        ttftMs: snap ? (snap.ttftMs ?? null) : null,
        latencyMs,
        startedAt: rec.startedAt || null,
        idleSinceLastActivityMs: snap ? snap.idleSinceLastActivityMs : null,
        currentTool,
        currentStatus,
        swapHistory: Array.isArray(rec.swapHistory) ? rec.swapHistory : [],
        output: rec.finalOutput || (snap?.recentTextTail || null),
        error: rec.error || null,
        inputTokens: usage.inputTokens,
        outputTokens,
        costUsd: usage.costUsd,
        createdAt: rec.startedAt ? new Date(rec.startedAt).toISOString() : null,
      }
      items.push(entry)
      if (childSid != null) byChildSessionId.set(childSid, entry)
    }

    // 2. Persisted subagent sessions from SQLite
    let persistedRows = []
    if (db && typeof db.listSubagentSessions === 'function') {
      try {
        persistedRows = db.listSubagentSessions(filterParentId, 100) || []
      } catch {
        persistedRows = []
      }
    }

    for (const s of persistedRows) {
      if (!s || s.id == null) continue
      const sid = Number(s.id)
      const existingLive = byChildSessionId.get(sid)
      if (existingLive) {
        if (!existingLive.inputTokens && s.input_tokens) existingLive.inputTokens = Number(s.input_tokens)
        if (!existingLive.costUsd && s.cost_usd) existingLive.costUsd = Number(s.cost_usd)
        if (!existingLive.createdAt && s.created_at) existingLive.createdAt = s.created_at
        continue
      }

      const taskRow = taskMap.get(sid) || null
      let status = 'completed'
      if (taskRow && taskRow.status) {
        status = taskRow.status === 'done' ? 'completed' : String(taskRow.status)
      } else if (s.last_assistant_status === 'error') {
        status = 'error'
      } else if (s.last_assistant_status === 'aborted') {
        status = 'cancelled'
      } else if (s.status && s.status !== 'active') {
        status = String(s.status)
      }

      if (!includeCompleted && TERMINAL_STATUSES.has(status)) continue

      const provId = s.last_provider_used != null ? Number(s.last_provider_used) : null
      const dbProv = provId != null ? providerMap.get(provId) : null
      const titleStr = String(s.title || '').trim()
      const cleanName = titleStr.replace(/^subagent[:\-\s]+/i, '').trim() || `subagent-${sid}`

      items.push({
        id: `session_${sid}`,
        childSessionId: sid,
        parentSessionId: s.parent_session_id != null ? Number(s.parent_session_id) : null,
        name: cleanName.slice(0, 60),
        role: null,
        task: String(s.first_user_message || (taskRow && taskRow.content) || titleStr || ''),
        status,
        providerName: dbProv ? dbProv.name : null,
        providerId: provId,
        endpointKind: dbProv ? resolveEndpointKind(null, dbProv) : null,
        modelId: s.last_model_used || null,
        ttftMs: null,
        latencyMs: s.total_latency_ms ? Number(s.total_latency_ms) : null,
        startedAt: parseTimestampMs(s.created_at),
        idleSinceLastActivityMs: null,
        currentTool: null,
        currentStatus: status,
        swapHistory: [],
        output: s.last_assistant_message || (taskRow && taskRow.result) || null,
        error: s.last_error_message || (taskRow && taskRow.error) || null,
        inputTokens: Number(s.input_tokens || 0),
        outputTokens: Number(s.output_tokens || 0),
        costUsd: Number(s.cost_usd || 0),
        createdAt: s.created_at || null,
      })
    }

    // Sort active/running first, then newest startedAt first
    items.sort((a, b) => {
      const aActive = !TERMINAL_STATUSES.has(a.status) ? 1 : 0
      const bActive = !TERMINAL_STATUSES.has(b.status) ? 1 : 0
      if (aActive !== bActive) return bActive - aActive
      return (b.startedAt || 0) - (a.startedAt || 0)
    })

    return items
  })

  ipcMain.handle('subagent:peek', (_e, opts = {}) => {
    if (opts != null && (typeof opts !== 'object' || Array.isArray(opts))) {
      return { ok: false, reports: [], error: 'invalid options' }
    }
    try {
      const o = opts || {}
      const callerSessionId = o.parentSessionId != null && o.parentSessionId !== ''
        ? o.parentSessionId
        : null
      const reports = supervisor.peekSubagentStream({ ...o, callerSessionId })
      return {
        ok: true,
        reports: Array.isArray(reports) ? reports.map(sanitizeReport) : [],
      }
    } catch (e) {
      return { ok: false, reports: [], error: (e && e.message) || 'peek failed' }
    }
  })

  ipcMain.handle('subagent:transcript', (_e, opts = {}) => {
    if (opts != null && (typeof opts !== 'object' || Array.isArray(opts))) {
      return {
        ok: false,
        messages: [],
        toolCalls: [],
        liveThinkingTail: '',
        liveOutputTail: '',
        streamEvents: [],
        error: 'invalid options',
      }
    }
    const o = opts || {}
    const callerSessionId = o.parentSessionId != null && o.parentSessionId !== ''
      ? o.parentSessionId
      : null
    const subagentId = o.subagentId ? String(o.subagentId) : null
    let childSessionId = o.childSessionId != null && o.childSessionId !== ''
      ? Number(o.childSessionId)
      : null
    if (childSessionId != null && !Number.isFinite(childSessionId)) {
      childSessionId = null
    }

    // Locate live record by subagentId or childSessionId
    const activeRecords = typeof supervisor.listActiveSubagents === 'function'
      ? supervisor.listActiveSubagents()
      : Array.from((supervisor.activeSubagents && supervisor.activeSubagents.values()) || [])

    let liveRecord = null
    if (subagentId && supervisor.activeSubagents && supervisor.activeSubagents.has(subagentId)) {
      liveRecord = supervisor.activeSubagents.get(subagentId)
    } else if (childSessionId != null) {
      liveRecord = activeRecords.find((r) => r && Number(r.childSessionId) === childSessionId) || null
    }

    if (childSessionId == null) {
      if (liveRecord && liveRecord.childSessionId != null) {
        childSessionId = Number(liveRecord.childSessionId)
      } else if (subagentId) {
        childSessionId = parseSessionIdFromSyntheticId(subagentId)
      }
    }

    const denyTranscript = () => ({
      ok: false,
      messages: [],
      toolCalls: [],
      liveThinkingTail: '',
      liveOutputTail: '',
      streamEvents: [],
      error: 'subagent not found',
    })

    if (!liveRecord && childSessionId == null) {
      return denyTranscript()
    }

    // Fail-closed session ownership verification for both live records and persisted child sessions
    if (liveRecord) {
      if (typeof supervisor.canAccessSubagent === 'function' && !supervisor.canAccessSubagent(liveRecord, callerSessionId)) {
        return denyTranscript()
      }
    } else if (childSessionId != null) {
      if (callerSessionId == null || !db) return denyTranscript()
      let cursor = childSessionId
      let authorized = false
      for (let hop = 0; hop < 4 && cursor != null; hop++) {
        let ownerParentId = null
        try {
          if (typeof db.getSession === 'function') {
            ownerParentId = db.getSession(cursor)?.parent_session_id ?? null
          } else if (typeof db.prepare === 'function') {
            ownerParentId = db.prepare('SELECT parent_session_id FROM session WHERE id = ?').get(cursor)?.parent_session_id ?? null
          }
        } catch {}
        if (ownerParentId == null) break
        if (Number(ownerParentId) === Number(callerSessionId)) {
          authorized = true
          break
        }
        cursor = ownerParentId
      }
      if (!authorized) {
        return denyTranscript()
      }
    }

    let messages = []
    if (childSessionId != null && db) {
      try {
        const rows = typeof db.getSessionMessages === 'function'
          ? db.getSessionMessages(childSessionId)
          : (typeof db.getMessages === 'function' ? db.getMessages(childSessionId) : [])
        messages = (rows || []).map((m) => ({
          id: Number(m.id),
          role: m.role,
          content: m.content || '',
          thinking_content: m.thinking_content || null,
          model_used: m.model_used || null,
          status: m.status || 'success',
          created_at: m.created_at || null,
        }))
      } catch {}
    }

    // Fallback to in-memory completedMessages when live subagent has not persisted messages yet
    if (messages.length === 0 && liveRecord && Array.isArray(liveRecord.completedMessages)) {
      messages = liveRecord.completedMessages
        .filter((m) => m && m.role !== 'system')
        .map((m, idx) => ({
          id: idx + 1,
          role: m.role || 'assistant',
          content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content || ''),
          thinking_content: null,
          model_used: liveRecord.model?.model_name || liveRecord.modelId || null,
          status: 'success',
          created_at: null,
        }))
    }

    // Persisted tool calls from agent_execution_log
    const persistedToolCalls = []
    if (childSessionId != null && db && typeof db.getAuditLog === 'function') {
      try {
        const logs = db.getAuditLog(childSessionId, 100) || []
        for (const entry of logs.slice().reverse()) {
          const calls = entry && entry.payload && Array.isArray(entry.payload.toolCalls)
            ? entry.payload.toolCalls
            : []
          for (const tc of calls) {
            persistedToolCalls.push(tc)
          }
        }
      } catch {}
    }

    const snap = liveRecord && liveRecord.liveBuffer && typeof liveRecord.liveBuffer.snapshot === 'function'
      ? liveRecord.liveBuffer.snapshot({ tailCount: 200 })
      : null

    const streamEvents = snap && Array.isArray(snap.streamEvents) ? snap.streamEvents : []
    const liveToolCalls = parseLiveToolEvents(streamEvents)
    const toolCalls = persistedToolCalls.length > 0 ? persistedToolCalls : liveToolCalls

    return {
      ok: true,
      messages,
      toolCalls,
      liveThinkingTail: snap ? String(snap.recentThinkingTail || '') : '',
      liveOutputTail: snap ? String(snap.recentTextTail || '') : '',
      streamEvents,
    }
  })

  ipcMain.handle('subagent:intervene', async (_e, opts = {}) => {
    if (!opts || typeof opts !== 'object' || Array.isArray(opts)) {
      return { ok: false, error: 'invalid options' }
    }
    const subagentId = opts.subagentId ? String(opts.subagentId).trim() : ''
    const action = opts.action ? String(opts.action).trim() : ''

    if (!subagentId) return { ok: false, error: 'subagentId is required' }
    if (!VALID_ACTIONS.has(action)) {
      return { ok: false, error: `invalid intervention action: ${action}` }
    }

    const callerSessionId = opts.parentSessionId != null && opts.parentSessionId !== ''
      ? opts.parentSessionId
      : null

    if (action === 'cancel') {
      const res = await supervisor.controlSubagent({ subagentId, action: 'cancel', callerSessionId })
      return {
        ok: !!res.ok,
        report: sanitizeReport(res),
        error: res.ok ? undefined : (res.error || 'cancel failed'),
      }
    }

    if (action === 'steer') {
      const msg = String(opts.message ?? opts.steeringMessage ?? '').trim()
      if (!msg) return { ok: false, error: 'steering message is required' }
      const res = await supervisor.controlSubagent({
        subagentId,
        action: 'steer',
        steeringMessage: msg,
        callerSessionId,
      })
      return {
        ok: !!res.ok,
        report: sanitizeReport(res),
        error: res.ok ? undefined : (res.error || 'steer failed'),
      }
    }

    // hot_swap_model
    const rawProviderId = opts.providerId ?? opts.newProviderId
    const rawModelId = opts.modelId ?? opts.newModelId
    if ((rawProviderId == null || rawProviderId === '') && (rawModelId == null || rawModelId === '')) {
      return { ok: false, error: 'providerId or modelId is required for hot_swap_model' }
    }

    const { model, provider } = resolveModelAndProviderForSwap(db, rawProviderId, rawModelId)
    if (!provider) {
      return { ok: false, error: `target provider not found: ${rawProviderId ?? 'unspecified'}` }
    }
    const effectiveModelId = model?.model_name || (rawModelId != null ? String(rawModelId) : '')
    if (!effectiveModelId) {
      return { ok: false, error: 'target modelId is required for hot_swap_model' }
    }

    try {
      const res = await supervisor.controlSubagent({
        subagentId,
        action: 'hot_swap_model',
        newProviderId: provider.id,
        newModelId: effectiveModelId,
        newProvider: provider,
        newModel: model || { id: rawModelId, model_name: effectiveModelId, display_name: effectiveModelId },
        steeringMessage: String(opts.message ?? opts.steeringMessage ?? opts.reason ?? '').trim() || undefined,
        preservePartialDraft: opts.preservePartialDraft !== false,
        callerSessionId,
        db,
      })
      return {
        ok: !!res.ok,
        report: sanitizeReport(res),
        error: res.ok ? undefined : (res.error || 'hot swap failed'),
      }
    } catch (e) {
      return { ok: false, error: (e && e.message) || 'hot swap failed' }
    }
  })
}

module.exports = {
  registerSubagentHandlers,
  sanitizeReport,
  resolveModelAndProviderForSwap,
}
