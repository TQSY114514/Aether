// chat-send.handler.js — the chat:send processor, extracted from chat.handler.js
// so the main chat handler stays focused on session lifecycle and auxiliary IPC.
//
// A factory function receives the shared module state (abort controllers, tool
// loop bookkeeping, pending injections, allow-rules) from chat.handler.js so the
// same live objects are used everywhere. `db` is passed in so title generation can
// persist the new title without a module-level dbHandle.

const { streamChat, completeChat, normalizeUsage } = require('../llm/providerAdapter')
const { runToolLoop } = require('../llm/toolLoop')
const { buildReasoningParams, reasoningFamily } = require('../llm/reasoning')
const { maybeCompact, estimateMessagesTokens, estimateTextTokens, foldStaleToolOutputs } = require('../llm/compaction')
const { classifyError } = require('../llm/errorClassify')
const autoMemory = require('../llm/autoMemory')
const habitLearner = require('../llm/habitLearner')
const soulManager = require('../llm/soulManager')
const memoryProjector = require('../llm/memoryProjector')
const { isAuthorizedWorkspace, isWorkspaceTrusted } = require('../tools/sandbox')
const path = require('path')
const fs = require('fs')
const skills = require('../llm/skills')
const { computeCost } = require('../utils/cost')
const modelAdvisor = require('../llm/modelAdvisor')
const log = require('../logger')
const providerHealth = require('../llm/providerHealth')
const { buildToolLoopCallbacks, createLeadingBatcher } = require('./toolLoopCallbacks')
const codeUnderstanding = require('../context/codeUnderstanding')
const { orchestrate } = require('../llm/orchestrator')
const { isComplexRequest } = require('../llm/planning')
const featureFlags = require('../featureFlags')
const { DEFAULT_STREAM_IDLE_TIMEOUT_MS, createIdleTimeout } = require('../llm/streamTimeout')

// ── Overflow self-heal (P0): bounded compact → retry ───────────────────────
const OVERFLOW_MAX_RETRIES = 2            // OpenClaw 同款有界重试
const OVERFLOW_RETRY_COOLDOWN_MS = 10000  // 冷却：压缩无效时不无限打转
const _lastOverflowCompactAt = new Map()  // sessionId -> ts，进程级即可

const DEFAULT_CTX_BUDGET = 32000
const DEFAULT_FALLBACK_TIMEOUT_MS = DEFAULT_STREAM_IDLE_TIMEOUT_MS
const _memoryFileMtimeCache = new Map() // wsRoot -> last seen MEMORY.md mtimeMs

// Shared with the token estimator used elsewhere (same 6-range CJK coverage).
const estimateTokens = estimateTextTokens

// Placeholder titles that indicate a session hasn't been named yet.
// Includes common phrases across all 15 locale files so auto-title
// doesn't churn for non-Chinese/English users.
const PLACEHOLDER_TITLES = new Set([
  // Chinese
  '新会话', '新对话', '新建会话', '新建对话',
  // English
  'New Chat', 'New Conversation', 'New Message',
  // Japanese
  '新しいチャット', '新しい会話',
  // Korean
  '새 채팅', '새 대화',
  // French
  'Nouveau chat', 'Nouvelle conversation',
  // German
  'Neuer Chat', 'Neues Gespräch',
  // Spanish
  'Nuevo chat', 'Nueva conversación',
  // Portuguese
  'Nova conversa', 'Novo chat',
  // Russian
  'Новый чат',
  // Italian
  'Nuova chat',
  // Dutch
  'Nieuwe chat',
  // Turkish
  'Yeni Sohbet',
  // Arabic
  'محادثة جديدة',
  // Polish
  'Nowy czat',
])

// Quick fallback title: the full first user message, whitespace-collapsed,
// capped at 200 chars to stop pathological pastes (code dumps, logs) from
// bloating the title column. The renderer truncates for display (ellipsis);
// the DB keeps the complete first line so search/rename see everything.
function quickTitleOf(content) {
  return String(content || '').replace(/\s+/g, ' ').trim().slice(0, 200)
}

// Pure decision helpers (exported for unit tests):
//   shouldWriteQuickTitle(...) — first message of a placeholder-titled session
//   shouldTryAiSummary(...)    — placeholder OR still the quick-cut shape, so
//                                an aborted/failed first turn can upgrade later
function shouldWriteQuickTitle({ autoTitleOn, sessionTitle, msgsLen }) {
  return !!autoTitleOn && PLACEHOLDER_TITLES.has(String(sessionTitle || '').trim()) && msgsLen === 1
}
function shouldTryAiSummary({ autoTitleOn, sessionTitle, content }) {
  if (!autoTitleOn) return false
  const t = String(sessionTitle || '').trim()
  if (!t) return false // 空标题不视为待摘要（无占位符/quick 形态）
  return PLACEHOLDER_TITLES.has(t) || t === quickTitleOf(content)
}

/**
 * Register the chat:send handler. `ctx` carries the shared live state owned by
 * chat.handler.js (abortControllers, activeToolLoops, pendingInjections,
 * sessionMessagesMap, registerSessionMessages, allowRulesStore).
 */
function registerChatSendHandler({ ipcMain, db, getWebContents, ctx }) {
  _memoryFileMtimeCache.clear()
  const {
    abortControllers,
    activeToolLoops,
    pendingInjections,
    enqueuePendingInjection,
    emitQueueUpdated,
    sessionMessagesMap,
    registerSessionMessages,
    allowRulesStore,
  } = ctx

  // Cache rarely-changing settings at handler registration time. Invalidation
  // happens via the settings:changed event emitted by the settings handler.
  const _s = {}
  const SETTING_DEFAULTS = { autoTitle: '1', titleLanguage: 'auto', auto_memory_enabled: '1', fallback_timeout_ms: String(DEFAULT_FALLBACK_TIMEOUT_MS), agent_max_iterations: '100' }
  ;['autoTitle', 'titleLanguage', 'auto_memory_enabled', 'fallback_timeout_ms', 'agent_max_iterations'].forEach(k => { _s[k] = db.getSetting(k) ?? SETTING_DEFAULTS[k] })

  ipcMain.on('settings:changed', (_e, key) => { if (key in SETTING_DEFAULTS) { _s[key] = db.getSetting(key) ?? SETTING_DEFAULTS[key] } })

// ── Synchronous completion for external clients ──────────────────────────
  // Used by the local gateway (VS Code extension, browser/scripts). Unlike
  // chat:send (which streams to the Electron window), this returns the full
  // text as the invoke result. Reuses an existing session when one is given,
  // otherwise creates a short-lived session so the exchange shows up in Aether.
  // Exported as a named function so the local gateway can proxy it directly
  // (ipcMain.handle channels are invisible to ipcMain.listeners).
  async function handleChatComplete(_event, { content, modelId = null, sessionId = null, context = '', systemPrefix = '' }) {
    const text = String(content || '').trim()
    if (!text) return { error: 'content is required' }
    try { require('../cron/scheduler').noteUserActivity() } catch {}
    const controller = new AbortController()
    ctx.activeCompleteControllers?.add(controller)
    const timeout = setTimeout(() => controller.abort(), 120000)
    try {
      // Resolve model: explicit id, else primary, else first enabled model.
      let model = (modelId && db.getModel(modelId)) || null
      if (!model) {
        const all = db.getAllModels()
        model = all.find(m => m.is_primary === 1) || all[0] || null
      }
      if (!model) return { error: 'no model configured' }
      const provider = db.getProvider(model.provider_id)
      if (!provider) return { error: 'provider not found' }

      // Persist to a session (create a short-lived one when none is provided).
      let sid = sessionId
      if (!sid) {
        sid = db.createSession({ title: quickTitleOf(text) }).lastInsertRowid
      } else {
        db.touchSession(sid)
        try { require('../llm/backgroundTasks').cancelPendingContinuationsForSession(sid, db) } catch {}
      }
      controller._sessionId = sid

      const messages = []
      if (systemPrefix && systemPrefix.trim()) messages.push({ role: 'system', content: systemPrefix.trim() })
      if (context && context.trim()) messages.push({ role: 'system', content: context.trim() })
      messages.push({ role: 'user', content: text })
      db.addMessage({ session_id: sid, role: 'user', content: text })

      const reply = await completeChat({ provider, model, messages, signal: controller.signal, options: { temperature: 0.3 } })
      const replyText = String(reply || '')
      const msg = db.addMessage({
        session_id: sid, role: 'assistant', content: replyText,
        model_used: model.model_name, provider_used: String(provider.id),
        status: replyText ? 'success' : 'error',
      })
      return { content: replyText, sessionId: sid, messageId: msg.lastInsertRowid }
    } catch (e) {
      return { error: e && e.message ? e.message : String(e) }
    } finally {
      clearTimeout(timeout)
      ctx.activeCompleteControllers?.delete(controller)
    }
  }
ipcMain.handle('chat:complete', handleChatComplete)

  ipcMain.handle('chat:send', async (event, { sessionId, content, modelId, mode = 'normal', regenerate = false, personaId = null, attachments = [], useTools = false, agentMode = 'act', effortLevel = 'medium', thinkingEnabled = true, genParams = {}, systemPrefix = '' }) => {
    try { require('../cron/scheduler').noteUserActivity() } catch {}
    // User input wins: cancel pending/running auto-continuations even on the early-return inject path.
    if (!regenerate && sessionId != null) {
      try { require('../llm/backgroundTasks').cancelPendingContinuationsForSession(sessionId, db) } catch {}
    }
    // Backstop guard: if a tool loop is active for this session, buffer the message
    // as an injection instead of starting a new send turn. Prevents race conditions
    // when the renderer's loopingSessions state hasn't caught up with main-process reality.
    const _hasAtts = Array.isArray(attachments) && attachments.length > 0
    if (activeToolLoops.has(sessionId) && (content || _hasAtts) && !regenerate) {
      if (typeof enqueuePendingInjection === 'function') {
        enqueuePendingInjection(sessionId, {
          content: content || '',
          attachments,
          frozenConfig: { modelId, agentMode, effortLevel, thinkingEnabled },
        })
      } else {
        if (!pendingInjections.has(sessionId)) pendingInjections.set(sessionId, [])
        pendingInjections.get(sessionId).push({ id: Date.now(), content: content || '', attachments: [], createdAt: Date.now(), frozenConfig: { modelId, agentMode, effortLevel, thinkingEnabled } })
        try { getWebContents()?.send('chat:injection-queued', { sessionId, content: content || '' }) } catch {}
      }
      return { messageId: 0, queued: true }
    }
    // Save user message
    if (!regenerate) {
      let attachmentJson = null
      if (Array.isArray(attachments) && attachments.length > 0) {
        const first = attachments[0]
        const all = attachments.map(a => ({
          name: a.name || 'image.png',
          preview: a.dataUrl || a.preview || '',
        }))
        attachmentJson = JSON.stringify({
          name: first.name || 'image.png',
          mime: first.mime || 'image/png',
          kind: first.kind || 'image',
          ...(all.length === 0 ? { preview: first.dataUrl || first.preview || '' } : {}),
          all,
        })
      }
      db.addMessage({ session_id: sessionId, role: 'user', content, attachment: attachmentJson })
    } else {
      // On regenerate, drop any assistant messages after the last user message
      // so the discarded reply doesn't resurface on reload.
      db.deleteAssistantAfterLastUser(sessionId)
    }
    db.touchSession(sessionId)
    if (!regenerate && sessionId != null) {
      try {
        require('../llm/backgroundTasks').cancelPendingContinuationsForSession(sessionId, db)
      } catch {}
    }

    // Expand up to 2 @session:<id> digest mentions as explicitly untrusted data (never elevated into systemPrefix)
    if (typeof content === 'string' && /@session:\d+/.test(content)) {
      try {
        const featureFlags = require('../featureFlags')
        if (featureFlags.isEnabled(db, 'ux.sessionInsights')) {
          const { buildCompactSessionDigest } = require('../llm/handoff')
          const ids = [...new Set([...content.matchAll(/@session:(\d+)/g)].map((m) => Number(m[1])).filter((n) => Number.isInteger(n) && n > 0 && n !== Number(sessionId)))].slice(0, 2)
          if (ids.length > 0) {
            const digests = []
            for (const refId of ids) {
              const d = await buildCompactSessionDigest(db, refId, { maxChars: 1200 })
              if (d) {
                const safe = d.replace(/<\/?untrusted_session_digest[^>]*>/gi, '')
                digests.push(`<untrusted_session_digest session_id="${refId}">\n${safe}\n</untrusted_session_digest>`)
              }
            }
            if (digests.length > 0) {
              content = `${content}\n\n${digests.join('\n\n')}`
            }
          }
        }
      } catch {}
    }

    // Get model & provider
    let model = db.getModel(modelId)
    if (!model) {
      db.addMessage({ session_id: sessionId, role: 'assistant', content: '错误: 模型未找到', status: 'error' })
      getWebContents()?.send('chat:stream-chunk', { messageId: 0, delta: '', done: true, sessionId })
      return { messageId: 0, error: 'Model not found' }
    }
    let provider = db.getProvider(model.provider_id)
    if (!provider) {
      db.addMessage({ session_id: sessionId, role: 'assistant', content: '错误: 供应商未找到', status: 'error' })
      getWebContents()?.send('chat:stream-chunk', { messageId: 0, delta: '', done: true, sessionId })
      return { messageId: 0, error: 'Provider not found' }
    }

        // Model suggestion (auto-routing rationale for the renderer).
    let modelSuggestion = null
    try {
      const allModelsForSuggest = typeof db.getAllModelsMetadata === 'function'
        ? db.getAllModelsMetadata()
        : db.getAllModels().filter(m => { const p = db.getProvider(m.provider_id); return p && p.enabled })
      // Check project-level .aether/config.json routingRules override first
      let matchedRule = null
      try {
        const sess = db.getSession(sessionId)
        let wsRoot = null
        if (sess?.config) { try { wsRoot = JSON.parse(sess.config).workspace || null } catch {} }
        if (!wsRoot) wsRoot = sess?.cwd || null
        if (wsRoot) {
          const { loadProjectConfig, compileSafeRegex } = require('../config/projectConfig')
          const pCfg = loadProjectConfig(wsRoot)
          if (pCfg && Array.isArray(pCfg.routingRules) && pCfg.routingRules.length > 0) {
            const msgText = String(content || '').slice(0, 4000)
            for (const rule of pCfg.routingRules) {
              const re = compileSafeRegex(rule.match, 'i')
              if (!re || !re.test(msgText)) continue
              const spec = rule.model
              const target = allModelsForSuggest.find(m => {
                if (String(m.id) === spec) return true
                if (spec.includes(':')) {
                  const idx = spec.indexOf(':')
                  const pid = spec.slice(0, idx)
                  const mname = spec.slice(idx + 1)
                  if (String(m.provider_id) === pid && m.model_name === mname) return true
                }
                if (spec.includes('/')) {
                  const idx = spec.indexOf('/')
                  const pname = spec.slice(0, idx).toLowerCase()
                  const mname = spec.slice(idx + 1)
                  const pName = m.provider_name || db.getProvider(m.provider_id)?.name
                  if (pName && String(pName).toLowerCase() === pname && m.model_name === mname) return true
                }
                return m.model_name === spec
              })
              if (target) { matchedRule = { target, rule }; break }
            }
          }
        }
      } catch {}
      if (matchedRule) {
        modelSuggestion = {
          suggestedModelId: matchedRule.target.id,
          reason: `project routingRule: /${matchedRule.rule.match}/i → ${matchedRule.target.model_name}`,
          reasonParts: {
            task: 'project_rule',
            taskLabel: `Rule: ${matchedRule.rule.match}`,
            confidence: 100,
            lowConfidence: false,
            family: matchedRule.target.model_name,
            heuristic: 100,
            eloScore: null,
            eloWins: 0,
            eloTotal: 0,
            eloSigma: null,
            eloReliable: false,
            arenaElo: null,
            useTools: true,
            reasonPickUsed: false,
            closeRace: false,
            gap: null,
            runnerUpName: null,
            secondary: [],
            ranked: allModelsForSuggest.length,
          },
          confidence: 1,
        }
      } else {
        const intent = db.classifyIntent(content)
        const scores = db.getModelScores()
        const eloData = modelAdvisor.buildEloData(scores, intent)
        const priority = db.getSetting('modelRoutingPriority') || 'quality'
        const result = modelAdvisor.suggestModelExplained({ allModels: allModelsForSuggest, userMessage: content, useTools: true, intent, eloData, routingContext: { priority } })
        if (result) modelSuggestion = { suggestedModelId: result.suggestedModelId, reason: result.reason, reasonParts: result.reasonParts, confidence: result.confidence }
      }
    } catch {}

    // Build fallback chain — skip providers that are in cooldown or have a
    // poor success rate (provider health tracking).
    const fallbackModels = [{ model, provider }]
    const chain = db.getFallbackChain(model.provider_id)
    for (const m of chain) {
      if (m.id !== modelId && providerHealth.isHealthy(m.provider_id)) {
        fallbackModels.push({ model: m, provider: m.provider || provider })
      }
    }

    // Get conversation history (lightweight columns only; selectively load recent user image attachments)
    const rawMsgs = typeof db.getMessagesForContext === 'function'
      ? db.getMessagesForContext(sessionId)
      : db.getMessages(sessionId)
    let msgs = rawMsgs
    if (sessionId != null && Array.isArray(rawMsgs) && rawMsgs.length > 0) {
      try {
        if (featureFlags.isEnabled(db, 'agent.goalControl')) {
          const g = require('../llm/sessionGoal').getSessionGoal(db, sessionId)
          if (g && g.status === 'active' && g.objective) {
            const safeObj = g.objective.replace(/<\/?session_goal[^>]*>/gi, '')
            const goalTag = `\n\n<session_goal status="active" retries="${g.retryCount}/${g.maxRetries}">\n${safeObj}\n</session_goal>`
            const copy = rawMsgs.slice()
            for (let i = copy.length - 1; i >= 0; i--) {
              if (copy[i]?.role === 'user' && typeof copy[i].content === 'string') {
                copy[i] = { ...copy[i], content: `${copy[i].content}${goalTag}` }
                break
              }
            }
            msgs = copy
          }
        }
      } catch {}
    }
    const recentUserImages = typeof db.getRecentUserImageAttachments === 'function'
      ? db.getRecentUserImageAttachments(sessionId)
      : null
    // Fetch the current session once (a direct indexed lookup, far cheaper than
    // the getSessions() full-table-scan-with-subquery that ran here twice before).
    // Used for both the placeholder-title check and the persona_id fallback below.
    const session0 = db.getSession(sessionId)
    // Respect the autoTitle setting (default on) and only summarize the first exchange.
    const autoTitleOn = (_s['autoTitle'] ?? '1') === '1'
    const titleLanguage = _s['titleLanguage'] || 'auto'
    const needsTitle = shouldWriteQuickTitle({ autoTitleOn, sessionTitle: session0 && session0.title, msgsLen: msgs.length })
    // 立即兜底标题（不等 AI 摘要）: 首条消息发送时就同步截取输入前 30 字写入,
    // 保证"标题永远可见"——此前只有 AI 摘要成功后才有标题, 若首轮被中止
    // (aborted) 或上游拒绝摘要请求 (429), 会话标题就永久停留在占位符,
    // 且之后 msgs>=2 导致 needsTitle 永远不再成立（"不自动生成标题"根因）。
    // AI 摘要成功后会异步覆盖为精炼标题（generateSummaryTitle, 见下）。
    if (needsTitle) {
      const quick = quickTitleOf(content)
      if (quick) {
        try { db.renameSession(sessionId, quick) } catch (e) { log.warn('quick title failed:', e.message) }
      }
    }
    // AI 摘要的触发条件: 标题仍是 quick 兜底形态（= 首条输入截断, 特征:
    // 非占位符但可被下面的 quickTitleOf 重新识别）时, 后续成功回复也尝试
    // 用 AI 精炼覆盖。这样首轮中止/失败后, 只要标题还是截断形态,
    // 下一次成功回合仍有机会升级为 AI 摘要——不再受 msgs.length===1 单窗口限制。
    const needsAiSummary = shouldTryAiSummary({ autoTitleOn, sessionTitle: session0 && session0.title, content })
    const buildImageMessageParts = (rawText, imageUrls) => {
      const parts = []
      const text = String(rawText || '')
      // Some providers reject an empty-string text part, so only include it when non-empty.
      if (text) parts.push({ type: 'text', text })
      for (const url of imageUrls) {
        if (url) parts.push({ type: 'image_url', image_url: { url } })
      }
      return parts
    }
    const nonSystemMsgs = msgs.filter(m => m.role !== 'system')
    const lastUserIdx = nonSystemMsgs.map(m => m.role).lastIndexOf('user')
    const apiMsgs = nonSystemMsgs.map((m, idx) => {
      if (m.role === 'user') {
        const isCurrentWithLiveAttachments = idx === lastUserIdx && attachments.length > 0
        if (!isCurrentWithLiveAttachments) {
          const priorUrls = recentUserImages && typeof recentUserImages.get === 'function' && m.id != null
            ? recentUserImages.get(m.id)
            : null
          if (Array.isArray(priorUrls) && priorUrls.length > 0) {
            const parts = buildImageMessageParts(m.content, priorUrls)
            if (parts.length > 0) return { role: m.role, content: parts }
          }
        }
      }
      return { role: m.role, content: m.content }
    })
    // Attach images to the latest user message as OpenAI-compatible multimodal content.
    if (attachments.length > 0 && lastUserIdx >= 0) {
      const urls = attachments.filter(a => a?.mime && a.mime.startsWith('image/')).map(a => a.dataUrl)
      const parts = buildImageMessageParts(apiMsgs[lastUserIdx].content, urls)
      if (parts.length > 0) apiMsgs[lastUserIdx].content = parts
    }
    // Persona & SOUL.md injection:
    // - personaId > 0: explicit SQLite persona
    // - personaId === -1: explicit SOUL.md
    // - personaId === 0: explicit "No persona" (clean slate)
    // - personaId == null: check session.persona_id, else auto-inject workspace SOUL.md if present
    const session = session0
    let wsRoot = session0?.cwd || null
    if (!wsRoot) {
      try { wsRoot = (session0 && session0.config && JSON.parse(session0.config).workspace) || null } catch {}
    }

    const targetPersonaId = (personaId !== undefined && personaId !== null)
      ? Number(personaId)
      : (session && session.persona_id != null ? Number(session.persona_id) : null)

    const isSoulAuthorized = wsRoot && isAuthorizedWorkspace(db, wsRoot)
    const isSoulTrusted = isSoulAuthorized && isWorkspaceTrusted(db, wsRoot, sessionId)

    if (targetPersonaId === -1) {
      if (isSoulAuthorized && isSoulTrusted) {
        const soul = soulManager.getWorkspaceSoul(wsRoot, sessionId)
        if (soul) apiMsgs.unshift({ role: 'system', content: soul.prompt })
      } else {
        const soul = soulManager.getWorkspaceSoul(null, sessionId)
        if (soul) apiMsgs.unshift({ role: 'system', content: soul.prompt })
      }
    } else if (typeof targetPersonaId === 'number' && targetPersonaId > 0) {
      const p = db.getPersona(targetPersonaId)
      if (p) apiMsgs.unshift({ role: 'system', content: p.prompt })
    } else if (targetPersonaId === null) {
      if (isSoulAuthorized && isSoulTrusted) {
        const soul = soulManager.getWorkspaceSoul(wsRoot, sessionId)
        if (soul && soul.isWorkspace) {
          apiMsgs.unshift({ role: 'system', content: soul.prompt })
        }
      }
    }

    // Context compaction: if the estimated token count of the conversation is
    // approaching the model's context window, summarize older history and keep a
    // recent window + active tool-call pairs intact. Prevents long chats from
    // 400-ing on context length. Falls back to hard-truncate if summarization
    // fails. `context_window` may be null if the user didn't set it; default 32k.
    const ctxBudget = (model.context_window && Number(model.context_window) > 0) ? Number(model.context_window) : DEFAULT_CTX_BUDGET
    const beforeCompact = apiMsgs.length
    let compacted
    const releaseCompactPower = (() => {
      try { return require('../powerBlocker').acquire(`compact:${sessionId}`) } catch { return () => {} }
    })()
    try {
      const folded = foldStaleToolOutputs(apiMsgs)
      compacted = await maybeCompact({ provider, model, messages: folded, budget: ctxBudget, sessionId, db, wsRoot })
    } catch (e) {
      compacted = apiMsgs
    } finally {
      releaseCompactPower()
    }
    // If compaction actually shrank the message list, surface a one-line status
    // so the user understands why older context is now summarized.
    if (compacted.length < beforeCompact) {
      try { getWebContents()?.send('chat:status', { messageId: 0, sessionId, text: `🗜 压缩 ${beforeCompact} → ${compacted.length} 条消息` }) } catch {}
    }

    // Auto-title: defer to a real AI summary after the first response (see below).
    // Previously this slice()d the raw user input into the title (a copy-paste,
    // not a summary). Leaving a neutral default until the summary is generated.

    // Merge reasoning params (effort) with advanced generation params from settings.
    const reasoningOpts = buildReasoningParams(model.model_name, effortLevel, thinkingEnabled, genParams.maxTokens)
    const genOpts = {}
    if (genParams.maxTokens && genParams.maxTokens > 0) genOpts.max_tokens = genParams.maxTokens
    if (genParams.temperature && genParams.temperature > 0) genOpts.temperature = genParams.temperature
    if (genParams.topP && genParams.topP > 0) genOpts.top_p = genParams.topP
    const mergedOpts = { ...genOpts, ...reasoningOpts }

    // If Hermes family and thinking is enabled, lift token limit so reasoning does not truncate
    const modelFam = (typeof reasoningFamily === 'function' && model?.model_name) ? reasoningFamily(model.model_name) : 'none'
    if (modelFam === 'hermes' && thinkingEnabled) {
      if (!mergedOpts.max_tokens || mergedOpts.max_tokens < 8192) {
        mergedOpts.max_tokens = 8192
      }
    }

    // Prompt-cache-safe system message placement:
    //   1. Existing leading Persona / SOUL.md stays at index 0.
    //   2. Static post-compaction system blocks (DeepHermes mode, user systemPrefix,
    //      skills index, provider topology) go immediately after leading Persona.
    //   3. Dynamic per-turn blocks (recalled memories, current timestamp) go at
    //      the END of the leading system block (before the first user/assistant turn)
    //      so minute-by-minute clock ticks never bust provider KV/Prompt Cache.
    const insertSystemMessages = (msgs, staticBlocks = [], dynamicBlocks = []) => {
      let leadEnd = 0
      while (leadEnd < msgs.length && msgs[leadEnd]?.role === 'system') leadEnd++
      const toInsert = [...staticBlocks, ...dynamicBlocks].filter(Boolean)
      if (toInsert.length > 0) {
        msgs.splice(leadEnd, 0, ...toInsert)
      }
      return msgs
    }

    const postStaticSystemMsgs = []
    const postDynamicSystemMsgs = []

    // DeepHermes prompt injection for dual-mode thinking models
    if (modelFam === 'hermes' && /deephermes/i.test(model?.model_name || '')) {
      const hasThinkPrompt = compacted.some(m => m.role === 'system' && (m.content.includes('<think>') || m.content.includes('deep thinking')))
      if (thinkingEnabled && !hasThinkPrompt) {
        postStaticSystemMsgs.push({
          role: 'system',
          content: 'You are a deep thinking AI, you may use extremely long chains of thought to deeply reason about problems. Enclose your chain of thought inside <think> and </think> tags.',
        })
      } else if (!thinkingEnabled && !hasThinkPrompt) {
        postStaticSystemMsgs.push({
          role: 'system',
          content: 'Respond directly and concisely. Do not use <think> tags or chain-of-thought.',
        })
      }
    }

    // Prepend a custom system prefix if set (advanced users). Done after compaction
    // so the prefix is never summarized away.
    if (systemPrefix && systemPrefix.trim()) {
      postStaticSystemMsgs.push({ role: 'system', content: '<user_system_prefix>\n' + systemPrefix.trim() + '\n</user_system_prefix>' })
    }
    // Auto-memory prefetch (Hermes-style): inject relevant past memories as a
    // system message so the model can recall context from earlier sessions.
    // Done once here so BOTH the tool path and the plain streaming path inherit it.
    // Gateable via the auto_memory_enabled setting (default on).
    const autoMemoryOn = _s['auto_memory_enabled'] !== '0'
    const isMemoryAuthorized = wsRoot && isAuthorizedWorkspace(db, wsRoot)
    const isMemoryTrusted = isMemoryAuthorized && isWorkspaceTrusted(db, wsRoot, sessionId)
    if (autoMemoryOn && isMemoryAuthorized && isMemoryTrusted) {
      try {
        const memFile = path.join(wsRoot, 'MEMORY.md')
        const st = await fs.promises.stat(memFile).catch(() => null)
        const mtimeMs = st && st.isFile() ? st.mtimeMs : null
        if (mtimeMs != null && _memoryFileMtimeCache.get(wsRoot) !== mtimeMs) {
          const prev = memoryProjector.getLastProjectedContent?.(wsRoot)
          const syncRes = memoryProjector.syncMemoryFileToDb(db, wsRoot, {
            deleteMissing: false,
            baselineContent: prev || null,
          })
          // Cache the mtime only after a successful sync; a transient DB failure
          // must be retried on the next send.
          if (!syncRes || syncRes.success !== false) {
            _memoryFileMtimeCache.set(wsRoot, mtimeMs)
          }
        }
      } catch {}
    }
    const recallWs = isMemoryAuthorized ? wsRoot : null
    let memDetails = { text: '', hits: [] }
    if (autoMemoryOn) {
      if (typeof autoMemory.prefetchWithDetails === 'function') {
        try { memDetails = autoMemory.prefetchWithDetails(db, content, recallWs) || { text: '', hits: [] } } catch {}
      } else if (typeof autoMemory.prefetch === 'function') {
        try {
          const raw = autoMemory.prefetch(db, content, recallWs) || ''
          memDetails = { text: raw, hits: [] }
        } catch {}
      }
    }
    let memBlock = memDetails.text || memDetails.contextBlock || ''
    let memHits = memDetails.hits || []
    if (memBlock) postDynamicSystemMsgs.push({ role: 'system', content: memBlock, cacheHint: 'dynamic' })

    // Inject current date so the model knows "today" without minute-by-minute
    // timestamp ticks busting the provider KV/Prompt Cache across turns.
    try {
      const _now = new Date()
      const _pad = (n) => String(n).padStart(2, '0')
      const _dateStr = `${_now.getFullYear()}-${_pad(_now.getMonth() + 1)}-${_pad(_now.getDate())}`
      const _tzOff = -_now.getTimezoneOffset() / 60
      const _tzStr = `UTC${_tzOff >= 0 ? '+' : ''}${_tzOff}`
      const _weekday = ['日','一','二','三','四','五','六'][_now.getDay()]
      postDynamicSystemMsgs.push({ role: 'system', content: `当前时间：${_dateStr} (${_tzStr}, 星期${_weekday})`, cacheHint: 'dynamic' })
    } catch {}

    insertSystemMessages(compacted, postStaticSystemMsgs, postDynamicSystemMsgs)

    // Proactive habit suggestions (Hermes-style): deferred fire-and-forget match so
    // it never competes with main stream startup on the send hot path.
    if (autoMemoryOn) {
      setImmediate(() => {
        try { habitLearner.proactiveSuggest({ db, provider, model, userMessage: content, onSuggest: (h) => { try { getWebContents()?.send('chat:habit-suggestion', h) } catch {} } }) } catch {}
      })
    }

    const timeoutMs = parseInt(_s['fallback_timeout_ms'] ?? String(DEFAULT_FALLBACK_TIMEOUT_MS), 10)
    const effectiveIdleMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_STREAM_IDLE_TIMEOUT_MS
    let lastError = null

    // Phase 1: Unconstrained CWD execution - do not lock session into sandbox workspace root
    // residual setWorkspaceRootForSession neutralized to prevent sandbox.js:252 containment failure during live chat.

    // Context budget: compute usage before the request so we can report it.
    const budgetBefore = estimateMessagesTokens(compacted)
    const budgetPct = Math.min(100, Math.round((budgetBefore / ctxBudget) * 100))
    if (budgetPct >= 70) {
      try { getWebContents()?.send('chat:status', { messageId: 0, sessionId, text: `⚠️ 上下文使用 ${budgetPct}% (${budgetBefore} / ${ctxBudget} tokens)`, kind: 'context_budget' }) } catch {}
    }

    // Tool-calling path: when the session has tools enabled, run a non-streaming
    // tool loop (detect tool_calls → run built-in tools → re-request). Each tool
    // invocation is streamed to the UI as a tool-call block; the final text is
    // then delivered as the assistant message. Falls through to the normal
    // streaming path when useTools is false.
    if (useTools) {
      // Code understanding(本地、无 LLM):把 workspace 结构持久化进知识图谱,
      // 让跨会话「X 如何连到 Y」的查询可用。延迟 + fire-and-forget,不阻塞回复路径。
      try {
        const ff = require('../featureFlags')
        if (ff.isEnabled(db, 'memory.codeUnderstanding')) {
          let codeWsRoot = session0?.cwd || null
          if (!codeWsRoot) {
            try { codeWsRoot = (session0 && session0.config && JSON.parse(session0.config).workspace) || null } catch {}
          }
          if (codeWsRoot) setImmediate(() => { codeUnderstanding.indexWorkspaceAsync(db, codeWsRoot, { maxFiles: 500 }).catch(() => {}) })
        }
      } catch {}
      // Inject the available-skills list and provider topology snapshot BEFORE
      // dynamic per-turn memory/time blocks so the static prefix stays cacheable.
      const skillsBlock = skills.formatSkillsForPrompt()
      let topoXml = ''
      try {
        const { buildTopologyPromptXml } = require('../llm/providerTopology')
        topoXml = buildTopologyPromptXml(db)
      } catch {}
      const extraSystemMsgs = []
      if (skillsBlock) extraSystemMsgs.push({ role: 'system', content: skillsBlock })
      if (topoXml) extraSystemMsgs.push({ role: 'system', content: topoXml })
      let toolMessages = compacted.slice()
      if (extraSystemMsgs.length > 0) {
        let dynStart = 0
        while (dynStart < toolMessages.length && toolMessages[dynStart]?.role === 'system') {
          const msgObj = toolMessages[dynStart]
          const c = String(msgObj.content || '')
          if (
            msgObj.cacheHint === 'dynamic' ||
            c.startsWith('当前时间：') ||
            c.includes('Relevant memories') ||
            c.startsWith('[Memory') ||
            c.startsWith('Consolidated memory digest:') ||
            c.startsWith('Project knowledge (') ||
            c.startsWith('<untrusted_memory>') ||
            c.startsWith('<relevant_memories>')
          ) break
          dynStart++
        }
        toolMessages.splice(dynStart, 0, ...extraSystemMsgs)
      }
      const asstMsg = db.addMessage({
        session_id: sessionId,
        role: 'assistant',
        content: '',
        model_used: model.model_name,
        provider_used: provider.id,
        status: 'success',
        memory_hits: memHits && memHits.length > 0 ? JSON.stringify(memHits) : null,
      })
      const msgId = asstMsg.lastInsertRowid
      // Track msgId → session mapping for abortControllers cleanup on session delete
      registerSessionMessages(sessionId, [msgId])
      const controller = new AbortController()
      abortControllers.set(msgId, controller)
      const wc = getWebContents()
      if (memHits && memHits.length > 0) {
        try { wc?.send('chat:memory-hits', { sessionId, messageId: msgId, hits: memHits }) } catch {}
      }
      activeToolLoops.add(sessionId)
      const releasePower = (() => {
        try { return require('../powerBlocker').acquire(`tool-loop:${sessionId}`) } catch { return () => {} }
      })()
      try { wc?.send('chat:tool-loop-start', { sessionId }) } catch {}
      let finalContent = ''
      let streamedContent = ''
      let turnFileSummary = null
      let cb = null
      try {
        // Build shared callback bag (onToolCall, onAskUser, requestPermission, etc.)
        // using the extracted factory. Feature B's injection options stay inline below.
        const baseCb = buildToolLoopCallbacks({
          db,
          send: (c, p) => wc?.send(c, p),
          getWc: () => (wc && !wc.isDestroyed() ? wc : null),
          sessionId,
          msgId,
          controller,
          source: 'chat',
          allowRules: allowRulesStore,
          model,
        })
        let isOrchestrating = false
        cb = {
          ...baseCb,
          onStreamDelta: (delta, meta) => {
            if (delta) streamedContent += delta
            baseCb.onStreamDelta?.(delta, meta)
          },
          onToolCall: (entry) => {
            if (!isOrchestrating) streamedContent = ''
            baseCb.onToolCall?.(entry)
          },
          onPlanStep: (step) => {
            if (!isOrchestrating && step?.kind !== 'observe') streamedContent = ''
            baseCb.onPlanStep?.(step)
          },
        }
        // Orchestration:复杂请求走编排器(并行子代理),简单请求走单循环。
        // 任何失败一律回落单循环,聊天主线永不因编排出错而崩溃。
        let runCount = 0
        const runSummaries = new Map()

        const mergeFileSummary = (incoming, runIdx = 0) => {
          if (!incoming || !Array.isArray(incoming.files)) return
          runSummaries.set(runIdx, incoming)

          const fileMap = new Map()
          for (const s of runSummaries.values()) {
            for (const f of s.files) {
              if (!f || !f.path) continue
              fileMap.set(f.path, { ...f })
            }
          }
          const mergedFiles = Array.from(fileMap.values())
          turnFileSummary = {
            totalAdded: mergedFiles.reduce((acc, f) => acc + (f.added || 0), 0),
            totalRemoved: mergedFiles.reduce((acc, f) => acc + (f.removed || 0), 0),
            fileCount: mergedFiles.length,
            files: mergedFiles,
          }
          try {
            wc?.send('chat:turn-summary', {
              messageId: msgId,
              sessionId,
              fileSummary: turnFileSummary,
            })
          } catch {}
        }

        const _verifyState = { hasRunVerify: false, verifyPassed: false }
        const _VERIFY_TOOL_RE = /^(run_tests|lint|typecheck|check|verify_build)$/i
        const _VERIFY_CMD_RE = /\b(npm\s+test|vitest|pytest|cargo\s+test|go\s+test|npm\s+run\s+(check|test|build|lint)|tsc)\b/i
        const runSingleLoop = () => {
          const runIdx = runCount++
          return runToolLoop({
            provider, model, messages: toolMessages, signal: controller.signal,
            options: { ...mergedOpts, idleTimeoutMs: effectiveIdleMs },
            agentMode: agentMode || 'act',
            maxIterations: parseInt(_s['agent_max_iterations'] ?? '100', 10),
            sessionId, messageId: msgId, db,
            autoCommit: true,
            onFileSummary: (summary) => { mergeFileSummary(summary, runIdx) },
            onJournalEntry: (jEntry) => {
              try {
                const name = String(jEntry?.innerTool || jEntry?.tool || '')
                const resStr = typeof jEntry?.result === 'string' ? jEntry.result : ''
                const isVerifyTool = _VERIFY_TOOL_RE.test(name) || (name === 'run_command' && _VERIFY_CMD_RE.test(resStr))
                if (isVerifyTool) {
                  _verifyState.hasRunVerify = true
                  const failed = jEntry?.success === false || /\[FAILED:\s*exit\s+[1-9-]|exit\s+code:\s*[1-9-]/i.test(resStr)
                  _verifyState.verifyPassed = !failed
                }
              } catch {}
            },
            ...cb,
            getPendingInjections: () => pendingInjections.get(sessionId) || [],
            clearPendingInjections: () => {
              pendingInjections.delete(sessionId)
              if (typeof emitQueueUpdated === 'function') emitQueueUpdated(sessionId)
            },
          })
        }
        // ── Overflow self-heal（P0）：compact → retry，三重防误触 ──────────
        // ①分类器只认 context_length；②每会话 10s 冷却；③force 压缩无效即放弃；
        // 外加 OVERFLOW_MAX_RETRIES 有界。
        const runWithOverflowHeal = async () => {
          let overflowRetries = 0
          for (;;) {
            try {
              return await runSingleLoop()
            } catch (err) {
              const cls = classifyError(err)
              const lastAt = _lastOverflowCompactAt.get(sessionId) || 0
              const cooled = Date.now() - lastAt >= OVERFLOW_RETRY_COOLDOWN_MS
              if (cls?.recover?.action !== 'compact_retry' || overflowRetries >= OVERFLOW_MAX_RETRIES || !cooled) throw err
              overflowRetries++
              _lastOverflowCompactAt.set(sessionId, Date.now())
              // 失败循环内已执行的工具调用/结果必须并入压缩输入，否则重试时
              // 这段历史丢失、非幂等工具会被重复执行。runToolLoop 在上下文
              // 超长抛错时会携带 err.convo（完整对话快照，含 skillsBlock 种子
              // 与全部工具历史）——优先用它。无快照时回退 toolMessages 尾部
              //（旧路径：尾部可能不成对，maybeCompact/safeSplitIndex 有配对回退）。
              const failedConvo = Array.isArray(err && err.convo) ? err.convo : null
              let mergeBase
              if (failedConvo) {
                mergeBase = failedConvo
              } else {
                const seedLen = skillsBlock ? 1 : 0
                const loopTail = (Array.isArray(toolMessages) && toolMessages.length > seedLen) ? toolMessages.slice(seedLen) : []
                mergeBase = loopTail.length ? [...compacted, ...loopTail] : [...compacted]
              }
              const forced = await maybeCompact({ provider, model, messages: mergeBase, budget: ctxBudget, sessionId, force: true, db, wsRoot })
              if (!forced) throw err // 压缩无可压 → 原样抛给上层既有处理
              compacted.length = 0
              compacted.push(...forced)
              // failedConvo 已含种子 system 消息——重建时不再 prepend。
              toolMessages = failedConvo
                ? compacted
                : (skillsBlock ? [{ role: 'system', content: skillsBlock }, ...compacted] : compacted)
              try { wc?.send('chat:status', { messageId: msgId, sessionId, text: cls.recover.hint, kind: cls.kind }) } catch {}
            }
          }
        }
        let loopReturned = ''
        let orchestrateFailed = false
        let orchestrateErrorMsg = null
        if (featureFlags.isEnabled(db, 'agent.orchestrator') && isComplexRequest(content, 0)) {
          try {
            isOrchestrating = true
            let orc
            try {
              orc = await orchestrate({ db, request: content, provider, model, signal: controller.signal, agentMode: agentMode || 'ask', parentSessionId: sessionId, callbacks: {
                ...cb,
                onFileSummary: (summary) => { mergeFileSummary(summary) },
              } })
            } finally {
              isOrchestrating = false
            }
            if (orc && orc.ok && orc.summary) {
              const hasFailedSubtask = Array.isArray(orc.results) && orc.results.some(r => r && r.success === false)
              loopReturned = orc.summary
              if (hasFailedSubtask) {
                orchestrateFailed = true
                const failed = orc.results.find(r => r && r.success === false)
                orchestrateErrorMsg = (failed && (failed.error || failed.output)) || 'Orchestration subtask failed'
              }
            } else if (orc && orc.ok === false) {
              orchestrateFailed = true
              orchestrateErrorMsg = orc.error || 'Orchestration failed'
              loopReturned = `[agent error: ${orchestrateErrorMsg}]`
            } else {
              loopReturned = await runWithOverflowHeal()
            }
            finalContent = streamedContent || loopReturned || ''
          } catch (err) {
            orchestrateFailed = true
            orchestrateErrorMsg = (err && err.message) || String(err)
            loopReturned = `[agent error: ${orchestrateErrorMsg}]`
            finalContent = streamedContent || loopReturned || ''
          }
        } else {
          loopReturned = await runWithOverflowHeal()
          // Premature-stop watchdog for active session goals (agent.goalControl).
          // Uses real executed tool results (_verifyState) rather than assistant prose,
          // skips budget/loop safety stops, and never replays stale toolMessages.
          const _retStr = typeof loopReturned === 'string' ? loopReturned.trim() : ''
          const _isSafetyStop = /^\[agent error:/i.test(_retStr) || /max iterations|budget exhausted|no progress|repeated tool|tool output limit/i.test(_retStr)
          if (!controller.signal.aborted && sessionId != null && !_isSafetyStop) {
            try {
              if (featureFlags.isEnabled(db, 'agent.goalControl')) {
                const sg = require('../llm/sessionGoal')
                const cur = sg.getSessionGoal(db, sessionId)
                if (cur && cur.status === 'active' && cur.objective) {
                  const wd = sg.evaluateGoalWatchdog(db, sessionId, _verifyState)
                  if (wd.goal) {
                    try { wc?.send('goal:updated', { sessionId, goal: wd.goal }) } catch {}
                  }
                  if (wd.intercept) {
                    try {
                      wc?.send('chat:status', {
                        messageId: msgId,
                        sessionId,
                        text: `Goal watchdog (${wd.reason}) — retry ${wd.goal.retryCount}/${wd.goal.maxRetries}: verification pending before finishing`,
                        kind: 'goal_watchdog',
                      })
                    } catch {}
                  }
                }
              }
            } catch {}
          }
          finalContent = streamedContent || loopReturned || ''
        }
        const wasAborted = controller.signal.aborted
        const loopError =
          wasAborted
            ? null
            : orchestrateFailed
              ? (orchestrateErrorMsg ? `[agent error: ${orchestrateErrorMsg}]` : '[agent error: Orchestration failed]')
              : (typeof loopReturned === 'string' && /^\[agent error:/i.test(loopReturned.trim()))
                ? loopReturned.trim()
                : (typeof finalContent === 'string' && /^\[agent error:/i.test(finalContent.trim()))
                  ? finalContent.trim()
                  : null
        try { cb?.flushStreams?.() } catch {}
        try { wc?.send('chat:tool-loop-end', { sessionId }) } catch {}
        // Report final context budget.
        const budgetAfter = estimateMessagesTokens(compacted) + estimateTextTokens(finalContent)
        const pctAfter = Math.min(100, Math.round((budgetAfter / ctxBudget) * 100))
        if (pctAfter >= 70) {
          try { wc?.send('chat:status', { messageId: msgId, sessionId, text: `⚠️ 上下文使用 ${pctAfter}% (≈${budgetAfter} / ${ctxBudget} tokens)`, kind: 'context_budget' }) } catch {}
        }
        const tokens = estimateTokens(finalContent)
        const _thinking = cb.getThinkingData ? cb.getThinkingData() : null
        let _timelineJson = null
        try {
          const _segs = cb.getTimelineSegments ? cb.getTimelineSegments() : null
          if (Array.isArray(_segs) && _segs.length > 0) _timelineJson = JSON.stringify(_segs)
        } catch {}
        db.updateMessage(msgId, {
          content: finalContent,
          status: wasAborted ? 'aborted' : (loopError ? 'error' : 'success'),
          ...(loopError ? { error_message: loopError } : {}),
          token_count: tokens,
          thinking_content: _thinking?.content || null,
          thinking_duration_ms: _thinking?.durationMs || null,
          timeline_segments: _timelineJson,
        })
        const isSuccess = !wasAborted && !loopError
        if (isSuccess && needsAiSummary) await generateSummaryTitle({ sessionId, content, fullContent: finalContent, model, provider, titleLanguage, db })
        // Auto-memory sync (Hermes-style): fire-and-forget extraction of facts
        // worth remembering. Not awaited — must never add latency to the reply.
        if (isSuccess && autoMemoryOn) {
          autoMemory.sync({
            db, provider, model, userMessage: content, assistantReply: finalContent, sessionId, workspace: wsRoot,
            onMemorySaved: (payload) => {
              try { wc?.send('chat:memory-saved', payload) } catch {}
            },
          })
          if (memHits.length > 0) {
            try { autoMemory.reinforceEchoes(db, memHits, finalContent) } catch {}
          }
          if (isMemoryAuthorized && isMemoryTrusted) memoryProjector.debounceProjectWorkspaceMemory(db, wsRoot)
        }
        // 回写本次使用的 provider/model：定时反思（strategy-reflect）等
        // 后台 LLM 任务的数据源。fire-and-forget，失败不影响回复。
        try { db.setSetting('llm.lastProvider', String(provider?.id || provider || '')); db.setSetting('llm.lastModel', String(model?.model_name || model?.id || model || '')) } catch {}
        // Habit learner: detect recurring preferences and promote them to a
        // user-habits skill once they repeat. Also fire-and-forget.
        if (isSuccess && autoMemoryOn) habitLearner.detectAndLearn({ db, provider, model, userMessage: content, assistantReply: finalContent, onPropose: (h) => { try { getWebContents()?.send('chat:habit-proposed', h) } catch {} } })
        // Memory → Skill bridge: every 20 messages, run a memory audit to
        // detect patterns and draft new skills from accumulated memories.
        // Fire-and-forget, never blocks the reply.
        if (isSuccess && autoMemoryOn && sessionId && db) {
          try {
            const msgCount = (db.allRows('SELECT COUNT(*) as c FROM message WHERE session_id = ?', [sessionId]) || [])[0]?.c || 0
            if (msgCount > 0 && msgCount % 20 === 0) {
              const bridge = require('../llm/memorySkillBridge')
              const electron = require('electron')
              const app = electron?.app || (typeof electron === 'object' ? electron : null)
              const skillsDir = app?.getPath
                ? path.join(app.getPath('userData'), 'skills')
                : path.join(process.cwd(), '.aetherai', 'skills')
              bridge.runMemoryAudit({ db, provider, model, signal: controller?.signal, skillsDir })
                .then(r => {
                  if (r.drafts > 0) {
                    log.info(`memorySkillBridge: ${r.drafts} draft skills created`)
                    try {
                      wc?.send('chat:skill-patched', {
                        skillName: 'auto-drafted',
                        action: 'created',
                        text: `Self-improvement review: ${r.drafts} skill(s) drafted from memories`
                      })
                    } catch {}
                  }
                })
                .catch(() => {})
            }
          } catch {}
        }
        if (!loopError && autoMemoryOn && sessionId && db) {
          try {
            const bridge = require('../llm/memorySkillBridge')
            const mems = (db.getMemoriesScoped && recallWs) ? db.getMemoriesScoped(recallWs, 30) : (db.getMemories ? db.getMemories(30) : [])
            const clusters = bridge.clusterMemories(mems)
            if (clusters && clusters.length > 0) {
              const topCluster = clusters[0]
              const topic = topCluster[0]?.content?.slice(0, 40) || '可复用工作流'
              wc?.send('chat:distillable-workflow', {
                sessionId,
                topic,
                clusterIds: topCluster.map(m => m.id),
              })
            }
          } catch {}
        }
        // Report and persist turn file summary if any files were created/modified/deleted
        if (turnFileSummary?.fileCount > 0) {
          try {
            db.updateMessage(msgId, { file_summary: JSON.stringify(turnFileSummary) })
            wc?.send('chat:turn-summary', {
              messageId: msgId,
              sessionId,
              fileSummary: turnFileSummary,
            })
          } catch {}
        }
        // End of tool loop streaming: all live deltas were already forwarded via onStreamDelta.
        // Send the terminal done event to close the streaming buffer in the renderer.
        wc?.send('chat:stream-chunk', { messageId: msgId, delta: '', done: true, sessionId })
        abortControllers.delete(msgId)
        // Persist agentMode to session config for next time.
        try { db.setSessionConfig(sessionId, { agentMode }) } catch {}
        if (loopError) {
          return { messageId: msgId, error: loopError, modelSuggestion }
        }
        if (wasAborted) {
          return { messageId: msgId, aborted: true, modelSuggestion }
        }
        return { messageId: msgId, modelSuggestion }
      } catch (err) {
        try { cb?.flushStreams?.() } catch {}
        try { wc?.send('chat:tool-loop-end', { sessionId }) } catch {}
        abortControllers.delete(msgId)
        const isAbort = err.name === 'AbortError' || controller.signal.aborted
        const errMsg = isAbort ? '已中止' : (err.message || String(err))
        // Preserve accumulated content and file summary on abort (tool-loop path)
        const preserved = streamedContent || finalContent || ''
        const _errThinking = cb?.getThinkingData ? cb.getThinkingData() : null
        let _errTimelineJson = null
        try {
          const _segs = cb?.getTimelineSegments ? cb.getTimelineSegments() : null
          if (Array.isArray(_segs) && _segs.length > 0) _errTimelineJson = JSON.stringify(_segs)
        } catch {}
        const updatePayload = {
          content: preserved,
          status: isAbort ? 'aborted' : 'error',
          error_message: errMsg,
          thinking_content: _errThinking?.content || null,
          thinking_duration_ms: _errThinking?.durationMs || null,
          timeline_segments: _errTimelineJson,
        }
        if (turnFileSummary?.fileCount > 0) {
          updatePayload.file_summary = JSON.stringify(turnFileSummary)
          try {
            wc?.send('chat:turn-summary', {
              messageId: msgId,
              sessionId,
              fileSummary: turnFileSummary,
            })
          } catch {}
        }
        db.updateMessage(msgId, updatePayload)
        wc?.send('chat:stream-chunk', { messageId: msgId, delta: '', done: true, sessionId })
        return isAbort
          ? { messageId: msgId, aborted: true, modelSuggestion }
          : { messageId: msgId, error: errMsg, modelSuggestion }
      } finally {
        releasePower()
        activeToolLoops.delete(sessionId)
      }
    }

    const releaseDirectPower = (() => {
      try { return require('../powerBlocker').acquire(`direct-stream:${sessionId}`) } catch { return () => {} }
    })()
    try {
    for (let i = 0; i < fallbackModels.length; i++) {
      const { model: m, provider: p } = fallbackModels[i]
      const isFallback = i > 0

      const asstMsg = db.addMessage({
        session_id: sessionId, role: 'assistant', content: '',
        model_used: m.model_name, provider_used: p.id, status: isFallback ? 'fallback' : 'success',
        memory_hits: memHits && memHits.length > 0 ? JSON.stringify(memHits) : null,
      })
      const msgId = asstMsg.lastInsertRowid
      registerSessionMessages(sessionId, [msgId])
      if (memHits && memHits.length > 0) {
        try { getWebContents()?.send('chat:memory-hits', { sessionId, messageId: msgId, hits: memHits }) } catch {}
      }

      const controller = new AbortController()
      abortControllers.set(msgId, controller)
      const idle = createIdleTimeout(controller.signal, { idleMs: effectiveIdleMs })

      // Declared outside the try so the abort/error catch can preserve whatever
      // content accumulated before the stream stopped (scoping bug: referencing
      // a try-local variable in catch threw ReferenceError, breaking chat:stop).
      let fullContent = ''
      let hasThinking = false
      let thinkingEnded = false
      let thinkingStartedAt = null
      let streamThinkingContent = ''
      let streamThinkingDurationMs = 0
      let directThinkingBatcher = null
      let directStreamBatcher = null
      try {
        const wc = getWebContents()
        directThinkingBatcher = createLeadingBatcher((chunk) => {
          try { wc?.send('chat:thinking-chunk', { messageId: msgId, sessionId, delta: chunk, done: false }) } catch {}
        })
        directStreamBatcher = createLeadingBatcher((chunk) => {
          try { wc?.send('chat:stream-chunk', { messageId: msgId, delta: chunk, done: false, sessionId }) } catch {}
        })
        let thinkingSuppressedClose = false
        const stream = streamChat({
          provider: p,
          model: m,
          messages: compacted,
          signal: idle.signal,
          options: {
            ...mergedOpts,
            idleTimeoutMs: effectiveIdleMs,
            onThinkingDelta: (delta, meta) => {
              if (delta) {
                idle.touch()
                streamThinkingContent += delta
                thinkingSuppressedClose = Boolean(meta?.sameEventHasContent)
                if (!hasThinking || thinkingEnded) {
                  hasThinking = true
                  thinkingEnded = false
                  thinkingStartedAt = Date.now()
                  try { wc?.send('chat:thinking-start', { messageId: msgId, sessionId, startedAt: thinkingStartedAt }) } catch {}
                }
                directThinkingBatcher.push(delta)
              }
            },
          },
        })
        const streamStart = Date.now()
        for await (const delta of stream) {
          idle.touch()
          if (delta) {
            fullContent += delta
            // Defer closing thinking if this same SSE event also carried reasoning deltas;
            // otherwise relays that interleave reasoning+content split every event into a new card.
            if (thinkingSuppressedClose) {
              thinkingSuppressedClose = false
            } else if (hasThinking && !thinkingEnded) {
              thinkingEnded = true
              directThinkingBatcher.flush()
              const durationMs = thinkingStartedAt ? Date.now() - thinkingStartedAt : 0; streamThinkingDurationMs += durationMs
              try { wc?.send('chat:thinking-end', { messageId: msgId, sessionId, durationMs }) } catch {}
            }
            directStreamBatcher.push(delta)
          }
        }
        directThinkingBatcher.flush()
        directStreamBatcher.flush()
        if (hasThinking && !thinkingEnded) {
          thinkingEnded = true
          const durationMs = thinkingStartedAt ? Date.now() - thinkingStartedAt : 0; streamThinkingDurationMs += durationMs
          try { wc?.send('chat:thinking-end', { messageId: msgId, sessionId, durationMs }) } catch {}
        }
        idle.cleanup()
        abortControllers.delete(msgId)

        // Log usage. Prefer server-reported (stream.usage, when the provider
        // returns it); fall back to a client estimate so the usage page isn't
        // stuck at 0 for providers that don't report usage on the stream.
        const serverU = stream.usage ? normalizeUsage(stream.usage) : null
        const u = serverU || {
          prompt_tokens: estimateTokens(compacted.map(m => typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '')).join('')),
          completion_tokens: estimateTokens(fullContent),
          total_tokens: 0,
          cache_read_tokens: 0,
          cache_creation_tokens: 0,
        }
        u.total_tokens = u.total_tokens || (u.prompt_tokens + u.completion_tokens)
        db.logUsage({
          session_id: sessionId, provider_id: p.id, provider_name: p.name,
          model_name: m.model_name, prompt_tokens: u.prompt_tokens, completion_tokens: u.completion_tokens,
          total_tokens: u.total_tokens, cache_read_tokens: u.cache_read_tokens || 0,
          cache_creation_tokens: u.cache_creation_tokens || 0,
          cost: computeCost(m, u), latency_ms: Date.now() - streamStart, status: 200, source: 'chat',
        })

        // Save to DB FIRST, then send done signal
        const tokens = u.total_tokens
        db.updateMessage(msgId, {
          content: fullContent,
          status: isFallback ? 'fallback' : 'success',
          token_count: tokens,
          thinking_content: streamThinkingContent || null,
          thinking_duration_ms: streamThinkingDurationMs || null,
        })
        // Auto-title: summarize the first exchange instead of copy-pasting raw input.
        // 条件用 needsAiSummary（首条占位符 或 仍是 quick 截断形态）——
        // 首轮中止/失败后, 后续成功回合仍有机会升级为 AI 精炼标题。
        if (needsAiSummary) {
          await generateSummaryTitle({ sessionId, content, fullContent, model: m, provider: p, titleLanguage, db })
        }
        // Auto-memory sync (Hermes-style): fire-and-forget fact extraction.
        if (autoMemoryOn) {
          autoMemory.sync({ db, provider: p, model: m, userMessage: content, assistantReply: fullContent, sessionId, workspace: wsRoot })
          if (memHits.length > 0) {
            try { autoMemory.reinforceEchoes(db, memHits, fullContent) } catch {}
          }
          if (isMemoryAuthorized && isMemoryTrusted) memoryProjector.debounceProjectWorkspaceMemory(db, wsRoot)
        }
        try { db.setSetting('llm.lastProvider', String(p?.id ?? p ?? '')); db.setSetting('llm.lastModel', String(m?.model_name || m?.id || (typeof m === 'string' ? m : ''))) } catch {}
        if (autoMemoryOn) habitLearner.detectAndLearn({ db, provider: p, model: m, userMessage: content, assistantReply: fullContent, onPropose: (h) => { try { getWebContents()?.send('chat:habit-proposed', h) } catch {} } })
        if (autoMemoryOn && sessionId && db) {
          try {
            const bridge = require('../llm/memorySkillBridge')
            const mems = (db.getMemoriesScoped && recallWs) ? db.getMemoriesScoped(recallWs, 30) : (db.getMemories ? db.getMemories(30) : [])
            const clusters = bridge.clusterMemories(mems)
            if (clusters && clusters.length > 0) {
              const topCluster = clusters[0]
              const topic = topCluster[0]?.content?.slice(0, 40) || '可复用工作流'
              wc?.send('chat:distillable-workflow', {
                sessionId,
                topic,
                clusterIds: topCluster.map(mc => mc.id),
              })
            }
          } catch {}
        }
        log.info('DB write', msgId, 'len=', fullContent.length, 'tokens=', tokens)
        providerHealth.recordResult(p.id, true)
        providerHealth.recordError(p.id, null)
        wc?.send('chat:stream-chunk', { messageId: msgId, delta: '', done: true, sessionId })

        // 实时用量回传（桌面版打磨 #1）: tokens + 成本, 供 UI 显示本轮开销。
        return {
          messageId: msgId,
          usage: {
            prompt_tokens: u.prompt_tokens,
            completion_tokens: u.completion_tokens,
            total_tokens: u.total_tokens,
            cost: computeCost(m, u),
            model_name: m.model_name,
            provider_name: p.name,
          },
        }

      } catch (err) {
        try { directThinkingBatcher?.flush(); directStreamBatcher?.flush() } catch {}
        idle.cleanup()
        abortControllers.delete(msgId)
        providerHealth.recordResult(p.id, false)
        if (err.status === 429) providerHealth.setCooldown(p.id)
        providerHealth.recordError(p.id, err.message)
        if (hasThinking && !thinkingEnded) {
          thinkingEnded = true
          const durationMs = thinkingStartedAt ? Date.now() - thinkingStartedAt : 0
          streamThinkingDurationMs += durationMs
          try { getWebContents()?.send('chat:thinking-end', { messageId: msgId, sessionId, durationMs }) } catch {}
        }
        const timeoutCode = err?.code || idle.signal.reason?.code || ''
        const isMaxTimeout = timeoutCode === 'STREAM_MAX_TIMEOUT'
        const isIdleTimeout = err?.name === 'TimeoutError' || idle.signal.reason?.name === 'TimeoutError'
        if (err.name === 'AbortError' && !isIdleTimeout) {
          // Preserve accumulated content so the user sees what was produced before stop.
          // Update the message with whatever fullContent was accumulated.
          db.updateMessage(msgId, {
            content: fullContent,
            status: 'aborted',
            error_message: '已中止',
            thinking_content: streamThinkingContent || null,
            thinking_duration_ms: streamThinkingDurationMs || null,
          })
          getWebContents()?.send('chat:stream-chunk', { messageId: msgId, delta: '', done: true, sessionId })
          return { messageId: msgId, aborted: true }
        }
        lastError = isMaxTimeout
          ? `Stream reached max duration cap (${err.message || idle.signal.reason?.message || '30m'}) — please split the task or retry.`
          : isIdleTimeout
            ? `Stream idle timeout (${Math.round(effectiveIdleMs / 1000)}s without new chunks) — retry or increase Stream idle timeout in Settings.`
            : (err.message || String(err))
        db.updateMessage(msgId, {
          content: fullContent,
          status: 'error',
          error_message: lastError,
          thinking_content: streamThinkingContent || null,
          thinking_duration_ms: streamThinkingDurationMs || null,
        })
        // Centralized error classification (auth/rate-limit/network/content-filter etc.)
        const eclass = classifyError(err)
        if (eclass.recover && eclass.recover.hint) {
          try { wc?.send('chat:status', { messageId: msgId, sessionId, text: eclass.recover.hint, kind: eclass.kind }) } catch {}
        }
        const isRetryable = eclass.retryable || err.message.includes('ECONNREFUSED') || err.message.includes('ECONNRESET') ||
          err.message.includes('ENOTFOUND') || err.message.includes('ETIMEDOUT')
        if (isRetryable && i < fallbackModels.length - 1) continue
        break
      }
    }

    if (lastError) getWebContents()?.send('chat:stream-chunk', { messageId: 0, delta: '', done: true, sessionId })
    return { messageId: 0, error: lastError || 'Send failed', modelSuggestion }
    } finally {
      releaseDirectPower()
    }
  })

  // Generate a concise, summarized title for a session's first exchange.
  // Asks the model for a short topic phrase (e.g. asking "新约能天使值不值得抽"
  // → "新约能天使抽取建议"). Falls back to a truncated version of the user's input
  // if the summary call fails or returns nothing useful. Never throws.
  async function generateSummaryTitle({ sessionId, content, fullContent, model, provider, titleLanguage = 'auto', db }) {
    // 摘要失败时的降级标题与发送时的 quick 标题一致（首条输入截断）。
    const fallback = quickTitleOf(content) || '新对话'
    let title = fallback
    // Resolve the language the title should be written in. 'auto' defers to a
    // setting; we just pick a prompt variant per language family.
    const lang = titleLanguage === 'auto' ? 'zh' : titleLanguage
    const prompts = {
      zh: '你是会话主题提炼器。用一个简短的主题短语概括用户的核心诉求，4-12个字，像一个小标题。不要句号、引号、前缀或解释。示例：用户问"新约能天使值不值得抽"→"新约能天使抽取建议"；用户问"这段Python代码为什么报错"→"Python代码排错"。',
      en: 'You are a session topic distiller. Summarize the user\'s core request as a short title (3-7 words), like a heading. No periods, quotes, prefixes, or explanation. Example: user asks "should I pull New Eiyuu Angel" -> "New Eiyuu Angel pull advice".',
      ja: 'セッションの主題を短いフレーズ（4-12字）で要約し、小見出しのように出力せよ。句読点・引用符・接頭辞・説明は不要。',
    }
    const sysPrompt = prompts[lang] || prompts.zh
    try {
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), 15000)
      const modelRouter = require('../llm/modelRouter')
      const onEscalation = (esc) => {
        try {
          getWebContents()?.send('chat:status', {
            messageId: 0,
            sessionId,
            text: esc.uiText,
            kind: 'model_escalation',
            escalation: esc,
          })
        } catch {}
      }
      const aux = modelRouter.resolveAuxiliaryTarget({
        db,
        provider,
        model,
        taskType: 'session-title',
        sessionId,
        onEscalation,
      })
      const titleMsgs = [
        { role: 'system', content: sysPrompt },
        { role: 'user', content: `用户：${content}\n\n助手：${(fullContent || '').slice(0, 800)}` },
      ]
      let text
      try {
        text = await completeChat({
          provider: aux.provider,
          model: aux.model,
          messages: titleMsgs,
          signal: controller.signal,
          options: { max_tokens: 200, temperature: 0.2, reasoning_effort: 'low' },
        })
      } catch (e) {
        if (!aux.escalated && aux.fallbackModel && aux.fallbackModel !== aux.model) {
          modelRouter.recordTierEscalation({
            db,
            sessionId,
            taskType: 'session-title',
            fromTier: 'fast',
            fromModel: aux.model,
            toModel: aux.fallbackModel,
            reason: `fast_model_failed:${e?.message || 'error'}`,
            onEscalation,
          })
          text = await completeChat({
            provider: aux.fallbackProvider || provider,
            model: aux.fallbackModel,
            messages: titleMsgs,
            signal: controller.signal,
            options: { max_tokens: 200, temperature: 0.2, reasoning_effort: 'low' },
          })
        } else {
          throw e
        }
      }
      clearTimeout(timeout)
      // 推理模型的 content 可能带前导换行/空白, 清理后取首行有效短语
      const cleaned = (text || '').trim().replace(/^[“”『]|[“”』]$/g, '').replace(/[。.!！？?]/g, '').trim()
      if (cleaned) title = cleaned.slice(0, 20)
      else log.warn('title summary returned empty content (reasoning model consumed tokens?)')
    } catch (e) {
      log.warn('title summary failed:', e.message)
    }
    try { db.renameSession(sessionId, title) } catch (e) { log.warn('renameSession failed:', e.message) }
  }

  // Expose the synchronous-completion handler so the local gateway can proxy it
  // directly (ipcMain.handle channels are invisible to ipcMain.listeners).
  return { handleChatComplete }
}

module.exports = { registerChatSendHandler, shouldWriteQuickTitle, shouldTryAiSummary, quickTitleOf }
