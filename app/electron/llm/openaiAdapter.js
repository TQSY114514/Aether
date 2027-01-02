const { apiLimit } = require('./concurrency')

// Reasoning markers seen in the wild. Providers either wrap a leg of the answer
// in an XML-ish tag (<think>/<thought>/<scratchpad>) or emit native channel
// markers (`<|channel>thought … <channel|>`, DeepSeek-style). Both are split out
// of the visible answer: a raw special token must never reach the store or the
// DOM. Only *reasoning* channel names are listed — an unknown channel name is
// left intact rather than risk swallowing real answer text.
const REASONING_PAIRS = [
  { open: '<|channel>thought', close: '<channel|>' },
  { open: '<|channel>analysis', close: '<channel|>' },
  { open: '<|channel>reasoning', close: '<channel|>' },
  { open: '<|channel>commentary', close: '<channel|>' },
  { open: '<think>', close: '</think>' },
  { open: '<thought>', close: '</thought>' },
  { open: '<scratchpad>', close: '</scratchpad>' },
]
const MAX_MARKER_LEN = REASONING_PAIRS.reduce((m, p) => Math.max(m, p.open.length), 0)

// Longest tail of `buf` that is still a proper prefix of one of `candidates` —
// those bytes are withheld so a marker split across chunk boundaries is not
// emitted as visible text. Returns 0 when the tail cannot become a marker.
function partialTailLen(buf, candidates) {
  const lower = buf.toLowerCase()
  const max = Math.min(MAX_MARKER_LEN, lower.length)
  for (let len = max; len > 0; len--) {
    const tail = lower.slice(lower.length - len)
    if (candidates.some((c) => c.startsWith(tail))) return len
  }
  return 0
}

class ThinkTagExtractor {
  constructor() {
    this.inThink = false
    this.currentClose = ''
    this.buf = ''
  }
  process(chunk) {
    let content = ''
    let reasoning = ''
    this.buf += chunk
    while (this.buf.length > 0) {
      if (!this.inThink) {
        const lower = this.buf.toLowerCase()
        let best = null
        for (const pair of REASONING_PAIRS) {
          let searchFrom = 0
          while (searchFrom < lower.length) {
            const idx = lower.indexOf(pair.open, searchFrom)
            if (idx === -1) break
            const afterIdx = idx + pair.open.length
            if (pair.open.startsWith('<|channel>')) {
              if (afterIdx >= lower.length) {
                break
              }
              const nextChar = lower[afterIdx]
              if (/[a-z0-9_]/i.test(nextChar)) {
                searchFrom = afterIdx
                continue
              }
            }
            if (best === null || idx < best.idx) best = { idx, pair }
            break
          }
        }
        if (!best) {
          const hold = partialTailLen(this.buf, REASONING_PAIRS.map((p) => p.open))
          content += this.buf.slice(0, this.buf.length - hold)
          this.buf = hold ? this.buf.slice(this.buf.length - hold) : ''
          break
        }
        content += this.buf.slice(0, best.idx)
        this.buf = this.buf.slice(best.idx + best.pair.open.length)
        this.inThink = true
        this.currentClose = best.pair.close
      } else {
        const idx = this.buf.toLowerCase().indexOf(this.currentClose)
        if (idx === -1) {
          const hold = partialTailLen(this.buf, [this.currentClose])
          reasoning += this.buf.slice(0, this.buf.length - hold)
          this.buf = hold ? this.buf.slice(this.buf.length - hold) : ''
          break
        }
        reasoning += this.buf.slice(0, idx)
        this.buf = this.buf.slice(idx + this.currentClose.length)
        this.inThink = false
        this.currentClose = ''
      }
    }
    return { content, reasoning }
  }
  flush() {
    let content = ''
    let reasoning = ''
    if (this.buf.length > 0) {
      if (this.inThink) reasoning = this.buf
      else content = this.buf
      this.buf = ''
    }
    return { content, reasoning }
  }
}

function extractThinkTags(text) {
  if (!text || typeof text !== 'string') return { content: '', reasoning: '' }
  const thinkMatch = text.match(/<(think|thought|scratchpad)>([\s\S]*?)<\/\1>/i)
  if (thinkMatch) {
    const reasoning = thinkMatch[2].trim()
    const content = text.replace(/<(think|thought|scratchpad)>[\s\S]*?<\/\1>/i, '').trim()
    return { content, reasoning }
  }
  const channelMatch = text.match(/<\|channel>\s*(thought|analysis|reasoning|commentary)\b([\s\S]*?)<channel\|>/i)
  if (channelMatch) {
    const reasoning = channelMatch[2].trim()
    const content = text.replace(/<\|channel>\s*(?:thought|analysis|reasoning|commentary)\b[\s\S]*?<channel\|>/gi, '').trim()
    return { content, reasoning }
  }
  // An empty marker pair (`<|channel>thought<channel|>`) or a stray marker with no
  // partner: drop the tokens, keep the answer text around them.
  if (text.indexOf('<|channel>') !== -1 || text.indexOf('<channel|>') !== -1) {
    const content = text
      .replace(/<\|channel>\s*[a-zA-Z]*/gi, '')
      .replace(/<channel\|>/gi, '')
      .trim()
    return { content, reasoning: '' }
  }
  return { content: text, reasoning: '' }
}

﻿// ───────────────────────────────────────────────────────────────────────────
// OpenAI-compatible adapter
//
// Covers OpenAI itself and any proxy that speaks the /chat/completions +
// /models protocol (OpenRouter, Together, DeepSeek, local LM Studio / Ollama's
// OpenAI shim, etc.). This is the format Aether has always used; this file
// extracts that logic out of the handlers so it lives in one place.
// ───────────────────────────────────────────────────────────────────────────

const { baseUrl, normalizeUsage } = require('../utils/llmShared')
const { retryPromise, retryStream } = require('../utils/retry')
const _credentialPool = require('./credentialPool')
const { classifyProviderEndpoint } = require('./providerTopology')
const { DEFAULT_REQUEST_TIMEOUT_MS, createIdleTimeout, withRequestTimeout } = require('./streamTimeout')
const { fetchWithRefusedParamsFallback } = require('./refusedParams')

// Non-streaming request timeout; streaming paths use resettable createIdleTimeout.
const REQUEST_TIMEOUT_MS = DEFAULT_REQUEST_TIMEOUT_MS

function withTimeout(signal) {
  return withRequestTimeout(signal, REQUEST_TIMEOUT_MS)
}

function shouldIncludeStreamUsage(provider, options = {}) {
  if (options && options.stream_options !== undefined) {
    return Boolean(options.stream_options)
  }
  const url = baseUrl(provider)
  const { endpointKind } = classifyProviderEndpoint(url, provider?.name || '')
  return endpointKind === 'official_direct' || endpointKind === 'major_aggregator'
}

function stripInternalStreamOptions(options = {}) {
  const {
    onThinkingDelta: _otd, onStreamDelta: _osd, onToolCall: _otc, onPlanStep: _ops,
    onPlanSnapshot: _opsn, onStatus: _os, onTodoUpdate: _otu, onAskUser: _oau,
    onStream: _ostr, onSubagentEvent: _ose, onThinkingStart: _ots, onThinkingEnd: _ote,
    onUsage: _ou, onBudgetUpdate: _obu, onAudit: _oa, onVerification: _ov,
    idleTimeoutMs: _itm, maxTimeoutMs: _mtm,
    ...restOpts
  } = options
  return restOpts
}

function pickKey(provider) {
  if (provider.id != null) {
    const credential = _credentialPool.pickCredential(provider.id)
    if (credential && credential.api_key) return credential.api_key
  }
  return provider.api_key || ''
}

function headers(provider) {
  return { 'Content-Type': 'application/json', Authorization: `Bearer ${pickKey(provider)}` }
}

// Normalize messages for the wire. OpenAI accepts content as a string or as a
// multimodal parts array. Crucially, preserve tool_calls (on assistant messages
// that requested tools) and tool_call_id + name (on tool-role result messages)
// — dropping either makes the provider 400 on the second round of a tool loop.
function normalizeMessages(messages) {
  return messages.map(m => {
    const out = { role: m.role, content: m.content }
    if (m.tool_calls) out.tool_calls = m.tool_calls
    if (m.tool_call_id) out.tool_call_id = m.tool_call_id
    if (m.name) out.name = m.name
    return out
  })
}

// Stream a completion. Yields delta strings. Throws on non-2xx so the caller
// can decide whether to fall back to the next model.
// NOTE: we deliberately do NOT send `stream_options:{include_usage:true}`.
// Many OpenAI-compatible relays (hcnsec, some OpenRouter mirrors) don't
// support it and either drop the stream or return empty — which surfaced as
// "blank output" for the main reply while non-streaming calls (title, arena)
// worked fine. Usage stats are collected on the non-streaming paths instead.
function streamChat({ provider, model, messages, signal, options = {} }) {
  const onThinking = typeof options?.onThinkingDelta === 'function' ? options.onThinkingDelta : null
  const thinkExtractor = new ThinkTagExtractor()
  const restOpts = stripInternalStreamOptions(options)
  if (restOpts.stream_options === undefined && shouldIncludeStreamUsage(provider, options)) {
    restOpts.stream_options = { include_usage: true }
  }
  const gen = (async function* () {
    const idle = createIdleTimeout(signal, { idleMs: options.idleTimeoutMs, maxMs: options.maxTimeoutMs })
    let reader = null
    let streamDone = false
    try {
      const reqBody = { model: model.model_name, messages: normalizeMessages(messages), stream: true, ...restOpts }
      const { res } = await fetchWithRefusedParamsFallback(
        `${baseUrl(provider)}/chat/completions`,
        { method: 'POST', headers: headers(provider), signal: idle.signal },
        reqBody
      )
      try { require('./providerQuota').recordQuotaFromResponse(provider?.id, res?.headers) } catch {}
      if (!res.ok) {
        const errBody = await res.text().catch(() => '')
        const err = new Error(`HTTP ${res.status}: ${errBody.slice(0, 600)}`)
        err.status = res.status
        if (err.status === 429 && provider.id != null) {
          try { _credentialPool.markCooldownForProvider(provider.id) } catch {}
        }
        throw err
      }
      idle.touch()

      reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      while (true) {
        const { done, value } = await reader.read()
        if (done) { streamDone = true; break }
        idle.touch()
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() || '' // keep the partial last line
        for (const line of lines) {
          const { delta, reasoning, usage } = parseSSELine(line)
          if (usage) {
            gen.usage = usage
            try { options?.onUsage?.(usage) } catch {}
          }
          const ext = delta ? thinkExtractor.process(delta) : { reasoning: '', content: '' }
          const hasNativeInterleaved = Boolean(reasoning && ext.content && !ext.reasoning)
          const combinedReasoning = (reasoning || '') + (ext.reasoning || '')
          if (combinedReasoning) {
            try { onThinking?.(combinedReasoning, hasNativeInterleaved ? { sameEventHasContent: true } : undefined) } catch {}
          }
          if (ext.content) { yield ext.content }
        }
      }
      // Flush any trailing buffered line.
      if (buffer.startsWith('data: ')) {
        const { delta, reasoning, usage } = parseSSELine(buffer)
        if (usage) {
          gen.usage = usage
          try { options?.onUsage?.(usage) } catch {}
        }
        const ext = delta ? thinkExtractor.process(delta) : { reasoning: '', content: '' }
        const hasNativeInterleaved = Boolean(reasoning && ext.content && !ext.reasoning)
        const combinedReasoning = (reasoning || '') + (ext.reasoning || '')
        if (combinedReasoning) {
          try { onThinking?.(combinedReasoning, hasNativeInterleaved ? { sameEventHasContent: true } : undefined) } catch {}
        }
        if (ext.content) { yield ext.content }
      }
      const flushed = thinkExtractor.flush()
      if (flushed.reasoning) {
        try { onThinking?.(flushed.reasoning) } catch {}
      }
      if (flushed.content) { yield flushed.content }
    } finally {
      if (reader && !streamDone) {
        try { await reader.cancel().catch(() => {}) } catch {}
      }
      if (reader) {
        try { reader.releaseLock() } catch {}
      }
      idle.cleanup()
    }
  })()
  gen.usage = null
  return gen
}

// Parse one SSE `data:` line into { delta, usage }. delta is the content
// string (or '' / null); usage is set when the chunk carries token usage
// (the final chunk when stream_options.include_usage is on).
function normalizeProviderErrorStatus(rawCode) {
  const num = Number(rawCode)
  if (Number.isInteger(num) && num >= 400 && num < 600) return num
  const s = String(rawCode || '').toLowerCase()
  if (s === 'rate_limit_exceeded' || s === 'rate_limit' || s === 'too_many_requests' || s === 'overloaded') return 429
  if (s === 'invalid_api_key' || s === 'authentication_error' || s === 'unauthorized') return 401
  if (s === 'insufficient_quota' || s === 'permission_denied' || s === 'access_denied') return 403
  if (s === 'model_not_found' || s === 'not_found') return 404
  if (s === 'context_length_exceeded' || s === 'invalid_request_error' || s === 'bad_request') return 400
  return 500
}

function parseSSELine(line) {
  const clean = String(line || '').replace(/\r$/, '')
  if (!clean.startsWith('data:')) return {}
  const data = clean.slice(5).trim()
  if (data === '[DONE]' || data === '') return {}
  let parsed
  try {
    parsed = JSON.parse(data)
  } catch {
    return {} // malformed SSE line — ignore
  }
  if (!parsed || typeof parsed !== 'object') return {}
  if (parsed.error) {
    const errMsg = typeof parsed.error === 'string' ? parsed.error : (parsed.error.message || JSON.stringify(parsed.error))
    const err = new Error(`Provider error: ${errMsg}`)
    err.status = normalizeProviderErrorStatus(parsed.error?.code || parsed.error?.type)
    if (parsed.error?.code != null) err.code = parsed.error.code
    throw err
  }
  const delta = parsed.choices?.[0]?.delta || {}
  const finish_reason = parsed.choices?.[0]?.finish_reason || undefined
  const reasoning = delta.reasoning_content || delta.reasoning || ''
  const content = delta.content || ''
  const tool_calls = delta.tool_calls || undefined
  return {
    delta: content,
    reasoning: reasoning || undefined,
    tool_calls,
    finish_reason,
    usage: parsed.usage ? normalizeUsage(parsed.usage) : null,
  }
}

// Non-streaming completion. Returns the full message content string (empty on
// no-content). Throws on non-2xx.
async function completeChat({ provider, model, messages, signal, options = {} }) {
  const reqBody = { model: model.model_name, messages: normalizeMessages(messages), stream: false, ...options }
  const { res } = await fetchWithRefusedParamsFallback(
    `${baseUrl(provider)}/chat/completions`,
    { method: 'POST', headers: headers(provider), signal: withTimeout(signal) },
    reqBody
  )
  try { require('./providerQuota').recordQuotaFromResponse(provider?.id, res?.headers) } catch {}
  if (!res.ok) {
    const errBody = await res.text().catch(() => '')
    const err = new Error(`HTTP ${res.status}: ${errBody.slice(0, 600)}`)
    err.status = res.status
    throw err
  }
  const data = await res.json()
  return data.choices?.[0]?.message?.content || ''
}

// Non-streaming completion returning the full assistant message object
// ({ content, tool_calls, usage }) so callers (the tool loop) can inspect
function mergeToolCallDeltas(toolCallsMap, toolCalls) {
  if (!Array.isArray(toolCalls)) return
  for (const tc of toolCalls) {
    let idx = tc.index
    if (idx == null) {
      if (tc.id) {
        const existing = Object.keys(toolCallsMap).find((k) => toolCallsMap[k]?.id === tc.id)
        if (existing != null) idx = existing
        else {
          idx = Object.keys(toolCallsMap).length
          while (toolCallsMap[idx] !== undefined) idx++
        }
      } else {
        idx = 0
      }
    }
    if (!toolCallsMap[idx]) {
      toolCallsMap[idx] = {
        id: tc.id || '',
        type: tc.type || 'function',
        function: {
          name: tc.function?.name || '',
          arguments: tc.function?.arguments || ''
        }
      }
    } else {
      if (tc.id) toolCallsMap[idx].id = tc.id
      if (tc.function?.name) toolCallsMap[idx].function.name += tc.function.name
      if (tc.function?.arguments) toolCallsMap[idx].function.arguments += tc.function.arguments
    }
  }
}

// Non-streaming completion returning the full assistant message object
// ({ content, tool_calls, usage }) so callers (the tool loop) can inspect
// tool_calls AND log real server-reported token usage. `tool_calls`/`usage`
// are undefined when the model didn't request any / the provider didn't report.
async function _completeChatMessage({ provider, model, messages, signal, options = {} }) {
  const onThinking = typeof options?.onThinkingDelta === 'function' ? options.onThinkingDelta : null
  const onStream = typeof options?.onStreamDelta === 'function' ? options.onStreamDelta : null
  const thinkExtractor = new ThinkTagExtractor()

  // Use streaming when callbacks are requested, but respect explicit options.stream
  const useStream = options.stream !== false
  // Strip ALL callback functions and internal timeout options from the request body
  // to avoid sending non-serializable or unexpected fields to the API.
  const restOpts = stripInternalStreamOptions(options)
  if (useStream && restOpts.stream_options === undefined && shouldIncludeStreamUsage(provider, options)) {
    restOpts.stream_options = { include_usage: true }
  }
  const idle = useStream
    ? createIdleTimeout(signal, { idleMs: options.idleTimeoutMs, maxMs: options.maxTimeoutMs })
    : null
  let reader = null
  let streamDone = false
  try {
    const reqBody = { model: model.model_name, messages: normalizeMessages(messages), stream: useStream, ...restOpts }
    const { res } = await fetchWithRefusedParamsFallback(
      `${baseUrl(provider)}/chat/completions`,
      { method: 'POST', headers: headers(provider), signal: idle ? idle.signal : withTimeout(signal) },
      reqBody
    )
    try { require('./providerQuota').recordQuotaFromResponse(provider?.id, res?.headers) } catch {}
    if (!res.ok) {
      const errBody = await res.text().catch(() => '')
      const err = new Error(`HTTP ${res.status}: ${errBody.slice(0, 600)}`)
      err.status = res.status
      throw err
    }
    if (idle) idle.touch()

    const contentType = (res.headers.get('content-type') || '').toLowerCase()
    const isSSE = contentType.includes('text/event-stream')

    // Fast path for non-SSE JSON responses (e.g. mock test servers or non-streaming endpoints)
    if (!isSSE && !useStream) {
      const data = await res.json()
      const msg = data.choices?.[0]?.message || {}
      let content = msg.content || ''
      let reasoning = msg.reasoning_content || msg.reasoning || ''
      if (!reasoning && /<(think|thought|scratchpad)>/i.test(content)) {
        const ext = extractThinkTags(content)
        content = ext.content
        reasoning = ext.reasoning
      }
      if (reasoning) { try { onThinking?.(reasoning) } catch {} }
      if (content) { try { onStream?.(content) } catch {} }
      return { content, tool_calls: msg.tool_calls, usage: data.usage, reasoning }
    }

    reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let fullContent = ''
    let fullReasoning = ''
    let finalUsage = null
    let finalFinishReason = undefined
    const toolCallsMap = {}
    let isJsonDetected = false

    while (true) {
      const { done, value } = await reader.read()
      if (done) { streamDone = true; break }
      if (idle) idle.touch()
      buffer += decoder.decode(value, { stream: true })

      // Check if the response is standard JSON rather than SSE
      if (!isJsonDetected && buffer.trim().startsWith('{')) {
        isJsonDetected = true
      }

      if (!isJsonDetected) {
        const lines = buffer.split('\n')
        buffer = lines.pop() || ''
        for (const line of lines) {
          const { delta, reasoning, tool_calls, finish_reason, usage } = parseSSELine(line)
          if (usage) finalUsage = usage
          if (finish_reason) finalFinishReason = finish_reason
          if (reasoning) {
            fullReasoning += reasoning
            try { onThinking?.(reasoning) } catch {}
          }
          if (delta) {
            const ext = thinkExtractor.process(delta)
            if (ext.reasoning) {
              fullReasoning += ext.reasoning
              try { onThinking?.(ext.reasoning) } catch {}
            }
            if (ext.content) {
              fullContent += ext.content
              try { onStream?.(ext.content) } catch {}
            }
          }
          if (tool_calls) {
            mergeToolCallDeltas(toolCallsMap, tool_calls)
          }
        }
      }
    }

    if (isJsonDetected || (buffer.trim().startsWith('{') && !fullContent && Object.keys(toolCallsMap).length === 0)) {
      let data = null
      try {
        data = JSON.parse(buffer.trim())
      } catch (parseErr) {
        if (isJsonDetected) {
          const err = new Error(`Malformed JSON provider response: ${parseErr.message}`)
          err.status = 502
          throw err
        }
      }
      if (data && typeof data === 'object') {
        if (data.error) {
          const errMsg = typeof data.error === 'string' ? data.error : (data.error.message || JSON.stringify(data.error))
          const err = new Error(`Provider error: ${errMsg}`)
          err.status = normalizeProviderErrorStatus(data.error?.code || data.error?.type)
          if (data.error?.code != null) err.code = data.error.code
          throw err
        }
        const msg = data.choices?.[0]?.message || {}
        const finish_reason = data.choices?.[0]?.finish_reason || undefined
        let content = msg.content || ''
        let reasoning = msg.reasoning_content || msg.reasoning || ''
        if (!reasoning && /<(think|thought|scratchpad)>/i.test(content)) {
          const ext = extractThinkTags(content)
          content = ext.content
          reasoning = ext.reasoning
        }
        if (reasoning) { try { onThinking?.(reasoning) } catch {} }
        if (content) { try { onStream?.(content) } catch {} }
        return { content, tool_calls: msg.tool_calls, usage: data.usage, reasoning, finish_reason }
      }
    }

    if (buffer.trim().startsWith('data:')) {
      const { delta, reasoning, tool_calls, finish_reason, usage } = parseSSELine(buffer)
      if (usage) finalUsage = usage
      if (finish_reason) finalFinishReason = finish_reason
      if (reasoning) {
        fullReasoning += reasoning
        try { onThinking?.(reasoning) } catch {}
      }
      if (delta) {
        const ext = thinkExtractor.process(delta)
        if (ext.reasoning) {
          fullReasoning += ext.reasoning
          try { onThinking?.(ext.reasoning) } catch {}
        }
        if (ext.content) {
          fullContent += ext.content
          try { onStream?.(ext.content) } catch {}
        }
      }
      if (tool_calls) {
        mergeToolCallDeltas(toolCallsMap, tool_calls)
      }
    }

    const flushed = thinkExtractor.flush()
    if (flushed.reasoning) {
      fullReasoning += flushed.reasoning
      try { onThinking?.(flushed.reasoning) } catch {}
    }
    if (flushed.content) {
      fullContent += flushed.content
      try { onStream?.(flushed.content) } catch {}
    }

    const toolCallsArray = Object.values(toolCallsMap)
    return {
      content: fullContent,
      tool_calls: toolCallsArray.length > 0 ? toolCallsArray : undefined,
      usage: finalUsage,
      reasoning: fullReasoning,
      finish_reason: finalFinishReason,
    }
  } finally {
    if (reader && !streamDone) {
      try { await reader.cancel().catch(() => {}) } catch {}
    }
    if (reader) {
      try { reader.releaseLock() } catch {}
    }
    if (idle) idle.cleanup()
  }
}

// normalizeUsage is imported from ../utils/llmShared


/**
 * List model IDs across OpenAI-compatible response and pagination formats.
 * Falls back to Ollama's tags endpoint when the standard route is unavailable.
 */
async function listModels({ provider, signal }) {
  const modelNames = []
  let url = `${baseUrl(provider)}/models`
  let pages = 0

  while (url && pages < 10) {
    pages++
    try {
      const res = await fetch(url, { headers: headers(provider), signal })
      if (!res.ok) {
        // Fallback for local Ollama endpoints that only expose /api/tags
        if (res.status === 404 && pages === 1) {
          const rawBase = baseUrl(provider).replace(/\/v1\/?$/, '')
          try {
            const tagRes = await fetch(`${rawBase}/api/tags`, { signal })
            if (tagRes.ok) {
              const tagData = await tagRes.json()
              const tagModels = (tagData.models || []).map(m => m.name || m.model).filter(Boolean)
              if (tagModels.length > 0) return Array.from(new Set(tagModels))
            }
          } catch {}
        }
        if (pages > 1) return []
        break
      }

      const data = await res.json()
      const rawList = Array.isArray(data)
        ? data
        : Array.isArray(data.data)
          ? data.data
          : Array.isArray(data.models)
            ? data.models
            : []

      for (const item of rawList) {
        const name = typeof item === 'string' ? item : (item.id || item.name || item.model)
        if (name && typeof name === 'string') modelNames.push(name.trim())
      }

      // Check for pagination (restrict to same origin to prevent credential leakage / SSRF)
      const providerBase = baseUrl(provider)
      const providerOrigin = new URL(providerBase).origin
      let nextUrl = null
      if (data.has_more) {
        if (!data.last_id) return []
        nextUrl = `${providerBase}/models?after=${encodeURIComponent(data.last_id)}`
      } else if (data.next_page) {
        try {
          const candidateUrl = new URL(String(data.next_page), providerBase)
          if (candidateUrl.origin !== providerOrigin) return []
          nextUrl = candidateUrl.href
        } catch {
          return []
        }
      } else {
        url = null
        break
      }

      if (nextUrl === url) return []
      url = nextUrl
    } catch {
      if (pages > 1) return []
      break
    }
  }

  // If loop exited while url still points to an unvisited next page (e.g., hit the 10-page limit),
  // return [] to avoid destructive syncModels pruning on a truncated list.
  if (url) return []

  return Array.from(new Set(modelNames.filter(Boolean)))
}

// Connectivity probe: try /models first; if 404 (proxy without /models), fall
// back to a 1-token chat ping. Reports auth errors specifically.
async function testConnection({ provider }) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 10000)
  const start = Date.now()
  try {
    const res = await fetch(`${baseUrl(provider)}/models`, { headers: headers(provider), signal: controller.signal })
    clearTimeout(timeout)
    if (res.ok) return { success: true, latencyMs: Date.now() - start }
    if (res.status === 404) {
      // Some proxies only implement /chat/completions. Ping with a 1-token request.
      const res2 = await fetch(`${baseUrl(provider)}/chat/completions`, {
        method: 'POST', headers: headers(provider),
        body: JSON.stringify({ model: 'gpt-3.5-turbo', messages: [{ role: 'user', content: 'ping' }], max_tokens: 1 }),
        signal: controller.signal,
      })
      if (res2.ok) return { success: true, latencyMs: Date.now() - start }
      const e2 = await res2.text().catch(() => '')
      if (res2.status === 401 || res2.status === 403) return { success: false, errorMessage: 'API Key 无效' }
      return { success: false, errorMessage: `HTTP ${res2.status}: ${e2.slice(0, 200)}` }
    }
    const e1 = await res.text().catch(() => '')
    if (res.status === 401 || res.status === 403) return { success: false, errorMessage: 'API Key 无效' }
    return { success: false, errorMessage: `HTTP ${res.status}: ${e1.slice(0, 200)}` }
  } catch (err) {
    clearTimeout(timeout)
    if (err.name === 'AbortError') return { success: false, errorMessage: '连接超时（10秒）' }
    return { success: false, errorMessage: `网络错误: ${err.message}` }
  }
}

// ─── Credential-rotation retry ───────────────────────────────────────────────
// Wraps the streaming and non-streaming calls so that 429 / 5xx / network errors
// automatically try a different API key before giving up. Uses shared helpers
// from utils/retry.js for the retry loop logic.
// ───────────────────────────────────────────────────────────────────────────

const _markCooldown = () => { try { _credentialPool.markCooldownForProvider(_credentialPool.providerId) } catch {} }

async function* streamChatWithRetry({ provider, model, messages, signal, options = {} }) {
  yield* retryStream(
    () => streamChat({ provider, model, messages, signal, options }),
    () => { try { _credentialPool.markCooldownForProvider(provider.id) } catch {} }
  )
}

async function completeChatWithRetry({ provider, model, messages, signal, options = {} }) {
  return retryPromise(
    () => completeChat({ provider, model, messages, signal, options }),
    () => { try { _credentialPool.markCooldownForProvider(provider.id) } catch {} }
  )
}

async function completeChatMessageWithRetry({ provider, model, messages, signal, options = {} }) {
  return retryPromise(
    () => completeChatMessage({ provider, model, messages, signal, options }),
    () => { try { _credentialPool.markCooldownForProvider(provider.id) } catch {} }
  )
}

async function streamChatMessage(args) { return apiLimit.run(() => _streamChatMessage(args)) }
async function completeChatMessage(args) { return apiLimit.run(() => _completeChatMessage(args)) }
module.exports = {
  streamChat, completeChat, completeChatMessage, listModels, testConnection, normalizeUsage,
  normalizeMessages, parseSSELine, ThinkTagExtractor, extractThinkTags, shouldIncludeStreamUsage,
  streamChatWithRetry, completeChatWithRetry, completeChatMessageWithRetry,
}
