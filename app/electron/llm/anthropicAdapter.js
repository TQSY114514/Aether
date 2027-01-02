// ───────────────────────────────────────────────────────────────────────────
// Anthropic Messages API adapter.
//
// For providers that speak the native Claude protocol: POST /messages with
// x-api-key + anthropic-version headers, system as a top-level field, and a
// messages array of {role, content} where content may be string or blocks.
//
// We translate the OpenAI-style message shape Aether uses internally into
// Anthropic's shape, and translate the streaming SSE events back into deltas.
// ───────────────────────────────────────────────────────────────────────────

const ANTHROPIC_VERSION = '2023-06-01'
const _credentialPool = require('./credentialPool')
const { baseUrl, normalizeUsage: _nu } = require('../utils/llmShared')
const { DEFAULT_REQUEST_TIMEOUT_MS, createIdleTimeout, withRequestTimeout } = require('./streamTimeout')

const REQUEST_TIMEOUT_MS = DEFAULT_REQUEST_TIMEOUT_MS

function withTimeout(signal) {
  return withRequestTimeout(signal, REQUEST_TIMEOUT_MS)
}
const { retryPromise, retryStream } = require('../utils/retry')
const { applyAnthropicCache } = require('./cachePolicy')
const { fetchWithRefusedParamsFallback } = require('./refusedParams')
const log = require('../logger')

function headers(provider) {
  // Anthropic uses x-api-key + anthropic-version, NOT Bearer.
  return {
    'Content-Type': 'application/json',
    'x-api-key': _credentialPool.pickCredential(provider.id)?.api_key || provider.api_key || '',
    'anthropic-version': ANTHROPIC_VERSION,
  }
}

// Convert OpenAI-style messages → Anthropic shape.
// - system messages are hoisted to a top-level `system` field (concatenated).
// - tool results (role 'tool') become user messages with tool_result blocks.
// - assistant tool_calls become assistant messages with tool_use blocks.
// - everything else: { role, content } (string or multimodal parts normalized
//   to Anthropic content blocks: text → {type:'text'}, image_url → {type:'image', source:{...}}).
function toAnthropicMessages(messages) {
  let system = ''
  const out = []
  for (const m of messages) {
    if (m.role === 'system') {
      const text = typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '')
      system += (system ? '\n\n' : '') + text
      continue
    }
    if (m.role === 'tool') {
      // tool result → coalesce consecutive tool results into one user message
      // (Anthropic Messages API requires strict user/assistant turn alternation).
      const block = {
        type: 'tool_result',
        tool_use_id: m.tool_call_id,
        content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
      }
      const prev = out[out.length - 1]
      if (prev && prev.role === 'user' && Array.isArray(prev.content) && prev.content.length > 0 && prev.content.every(b => b.type === 'tool_result')) {
        prev.content.push(block)
      } else {
        out.push({ role: 'user', content: [block] })
      }
      continue
    }
    if (m.role === 'assistant' && m.tool_calls && m.tool_calls.length) {
      const blocks = []
      if (m.content) blocks.push({ type: 'text', text: String(m.content) })
      for (const tc of m.tool_calls) {
        const fn = tc.function || {}
        let input = {}
        try { input = typeof fn.arguments === 'string' ? JSON.parse(fn.arguments) : (fn.arguments || {}) } catch {}
        blocks.push({ type: 'tool_use', id: tc.id, name: fn.name, input })
      }
      out.push({ role: 'assistant', content: blocks })
      continue
    }
    // plain user/assistant
    out.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content: normalizeContent(m.content) })
  }
  return { system, messages: out }
}

// Normalize content into Anthropic blocks. String → [{type:'text',text}].
// OpenAI image_url parts → Anthropic image blocks (base64 only; URL images
// aren't supported by the Messages API without fetching).
function normalizeContent(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    const blocks = []
    for (const part of content) {
      if (part && typeof part.text === 'string') blocks.push({ type: 'text', text: part.text })
      else if (part && part.type === 'image_url' && part.image_url) {
        const url = part.image_url.url || ''
        const m = /^data:([^;]+);base64,(.*)$/s.exec(url)
        if (m) {
          const media = m[1].split('/')[1] || 'png'
          blocks.push({ type: 'image', source: { type: 'base64', media_type: media, data: m[2] } })
        }
      }
    }
    return blocks.length ? blocks : ''
  }
  return ''
}

// Map OpenAI-style tools to Anthropic tool format.
// OpenAI: { type: 'function', function: { name, description, parameters } }
// Anthropic: { name, description, input_schema }
function mapToolsToAnthropic(tools) {
  if (!Array.isArray(tools) || !tools.length) return undefined
  return tools
    .filter(t => t?.type === 'function' && t.function)
    .map(t => ({
      name: t.function.name,
      description: t.function.description || '',
      input_schema: t.function.parameters || { type: 'object', properties: {} },
    }))
}

// Map OpenAI-style tool_choice to Anthropic format.
// OpenAI: 'required' | 'auto' | 'none' | { type: 'function', function: { name } }
// Anthropic: { type: 'any' } | { type: 'auto' } | { type: 'none' } | { type: 'tool', name }
function mapToolChoice(choice) {
  if (!choice) return undefined
  if (choice === 'required') return { type: 'any' }
  if (choice === 'auto' || choice === 'none') return { type: choice }
  if (typeof choice === 'object') {
    // OpenAI object form → { type: 'tool', name }.
    if (choice.type === 'function' && choice.function?.name) {
      return { type: 'tool', name: choice.function.name }
    }
    // Already-valid Anthropic choice (e.g. { type: 'tool', name } / { type: 'any' }).
    if (choice.type) return choice
  }
  return { type: 'auto' }
}

// Build the thinking configuration for Anthropic requests based on model capabilities.
// Claude 3.x: legacy { type: 'enabled', budget_tokens: N } with budget < max_tokens.
// Claude 4.x+: adaptive thinking — { type: 'adaptive' } (paired with output_config.effort).
// When reasoningEffort === 'off': explicit { type: 'disabled' }.
function buildThinkingConfig(modelName, reasoningEffort, maxTokens) {
  const eff = String(reasoningEffort || '').toLowerCase()
  if (eff === 'off') return { type: 'disabled' }
  const budgets = { minimal: 1024, low: 1280, medium: 4096, high: 16000, max: 32000 }
  const b = budgets[eff]
  if (!b) return null
  // Claude 4+ appears either as `claude-4…` or (canonical) as
  // `claude-<family>-<gen>-…` like `claude-sonnet-4-20250514`. Match the family
  // segment before the generation number so every Claude 4 variant is detected.
  const isClaude4Plus = /claude-(?:[4-9]|(?:sonnet|opus|haiku)-[4-9])/.test(modelName)
  if (isClaude4Plus) return { type: 'adaptive' }
  // Claude 3.x: budget must be strictly less than max_tokens.
  if (b < maxTokens) return { type: 'enabled', budget_tokens: b }
  return null
}

function applyThinkingOptions(body, modelName, options = {}) {
  const rawEffort = options.thinking?.type === 'disabled'
    ? 'off'
    : options.reasoning_effort
  if (!rawEffort) return
  const eff = String(rawEffort).toLowerCase()
  const thinkingCfg = buildThinkingConfig(modelName, eff, body.max_tokens || 4096)
  if (!thinkingCfg) return
  body.thinking = thinkingCfg
  if (thinkingCfg.type !== 'disabled') {
    body.temperature = 1
    delete body.top_p
  }
  const isClaude4Plus = /claude-(?:[4-9]|(?:sonnet|opus|haiku)-[4-9])/.test(modelName)
  if (isClaude4Plus && thinkingCfg.type === 'adaptive') {
    const mapped = eff === 'minimal' ? 'low' : (eff === 'low' || eff === 'medium' || eff === 'high' || eff === 'max' ? eff : 'medium')
    body.output_config = { effort: mapped }
  }
}

// Parse a tool_use block from an Anthropic content_block event stream into the
// OpenAI tool_calls shape (so the tool loop in toolLoop.js works unchanged).
function parseToolUses(content) {
  const tool_calls = []
  let text = ''
  if (!Array.isArray(content)) return { text: typeof content === 'string' ? content : '', tool_calls: undefined }
  for (const block of content) {
    if (block.type === 'text') text += block.text || ''
    else if (block.type === 'tool_use') {
      tool_calls.push({ id: block.id, type: 'function', function: { name: block.name, arguments: JSON.stringify(block.input || {}) } })
    }
  }
  return { text, tool_calls: tool_calls.length ? tool_calls : undefined }
}

// Stream. Yields delta strings (text_delta) and thinking block objects
// ({ type: 'thinking', text } for thinking_delta). On content_block_start for
// a thinking block, yields a sentinel { type: 'thinking_start' } so the caller
// can surface a "thinking…" indicator. Throws on non-2xx.
//
// Returns an async generator. Assembled state (thinking blocks and the full
// tool_use array) is attached to the generator INSTANCE so consumers can read
// `stream.thinkingBlocks` / `stream.toolCalls` after the loop. (A generator
// body cannot reference its own instance via `this`, so we build the generator
// here and attach the properties to it — the fetch runs on first iteration.)
function streamChat({ provider, model, messages, signal, options = {} }) {
  const { system, messages: aMsgs } = toAnthropicMessages(messages)
  const body = {
    model: model.model_name,
    messages: aMsgs,
    max_tokens: options.max_tokens || 4096,
    stream: true,
  }
  if (system) body.system = system
  applyAnthropicCache(body)
  if (options.temperature != null) body.temperature = options.temperature
  if (options.top_p != null) body.top_p = options.top_p
  // Forward tool definitions to Anthropic request.
  const anthropicTools = mapToolsToAnthropic(options.tools)
  if (anthropicTools) {
    body.tools = anthropicTools
    const tc = mapToolChoice(options.tool_choice)
    if (tc) body.tool_choice = tc
  }
  // Claude thinking: relay reasoning_effort / disabled thinking → thinking configuration.
  applyThinkingOptions(body, model.model_name, options)

  const gen = (async function* () {
    const idle = createIdleTimeout(signal, { idleMs: options.idleTimeoutMs, maxMs: options.maxTimeoutMs })
    try {
      const { res } = await fetchWithRefusedParamsFallback(
        `${baseUrl(provider)}/messages`,
        { method: 'POST', headers: headers(provider), signal: idle.signal },
        body
      )
      try { require('./providerQuota').recordQuotaFromResponse(provider?.id, res?.headers) } catch {}
      if (!res.ok) {
        const errBody = await res.text().catch(() => '')
        const err = new Error(`HTTP ${res.status}: ${errBody.slice(0, 600)}`)
        err.status = res.status
        if (res.status === 429 && provider.id != null) { try { _credentialPool.markCooldownForProvider(provider.id) } catch {} }
        throw err
      }
      idle.touch()

      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let _thinkingText = ''
      let _thinkingIndex = -1
      // Per-block accumulator keyed by content_block index. A tool_use block's
      // name + id arrive at content_block_start, its input arrives as fragments
      // via input_json_delta, and it is only complete at content_block_stop.
      let initialUsage = null
      let deltaUsage = null
      const _toolBlocks = new Map() // index -> { id, name, inputJson }
      const finalizeToolBlock = (tb) => {
        if (!tb) return
        let argsStr = '{}'
        if (tb.inputJson) {
          try { argsStr = JSON.stringify(JSON.parse(tb.inputJson)) } catch { argsStr = tb.inputJson }
        }
        gen.toolCalls = gen.toolCalls || []
        gen.toolCalls.push({ id: tb.id, type: 'function', function: { name: tb.name, arguments: argsStr } })
      }
      const handleStreamLine = (line) => {
        const evt = parseSSELine(line)
        if (!evt) return null
        if (evt.type === 'error') {
          const errObj = evt.error || {}
          const err = new Error(errObj.message || 'Anthropic API streaming error')
          if (errObj.type) err.type = errObj.type
          if (errObj.type === 'rate_limit_error') err.status = 429
          else if (errObj.type === 'overloaded_error') err.status = 529
          else if (errObj.type === 'authentication_error') err.status = 401
          throw err
        }
        if (evt.type === 'message_start' && evt.usage) initialUsage = evt.usage
        if (evt.type === 'message_delta') {
          if (evt.usage) deltaUsage = evt.usage
          if (evt.stop_reason) gen.stopReason = evt.stop_reason
        }
        if (evt.type === 'content_block_start') {
          const block = evt.block || {}
          if (block.type === 'thinking') _thinkingIndex = evt.index
          else if (block.type === 'tool_use') {
            _toolBlocks.set(evt.index, { id: block.id, name: block.name, inputJson: '' })
          }
          return null
        }
        if (evt.type === 'content_block_delta') {
          const d = evt.delta || {}
          if (d.type === 'thinking_delta') {
            _thinkingText += d.thinking || ''
            gen.thinkingBlocks = [{ text: _thinkingText, ts: Date.now() }]
            if (typeof options?.onThinkingDelta === 'function') {
              try { options.onThinkingDelta(d.thinking || '') } catch {}
            }
          } else if (d.type === 'text_delta') {
            return d.text || ''
          } else if (d.type === 'input_json_delta') {
            const tb = _toolBlocks.get(evt.index)
            if (tb) tb.inputJson += d.partial_json || ''
          }
          return null
        }
        if (evt.type === 'content_block_stop') {
          if (evt.index === _thinkingIndex) { _thinkingIndex = -1; return null }
          const tb = _toolBlocks.get(evt.index)
          if (tb) {
            _toolBlocks.delete(evt.index)
            finalizeToolBlock(tb)
          }
        }
        return null
      }
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        idle.touch()
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() || ''
        for (const line of lines) {
          const txt = handleStreamLine(line)
          if (txt !== null) yield txt
        }
      }
      if (buffer.trim()) {
        const txt = handleStreamLine(buffer)
        if (txt !== null) yield txt
      }
      if (_toolBlocks.size > 0) {
        log.warn?.('anthropicAdapter: dropping unfinished tool_use block(s) at stream EOF:', _toolBlocks.size)
        _toolBlocks.clear()
      }
      const rawUsage = (initialUsage || deltaUsage) ? {
        input_tokens: (initialUsage?.input_tokens || 0),
        output_tokens: (deltaUsage?.output_tokens || initialUsage?.output_tokens || 0),
        cache_read_input_tokens: initialUsage?.cache_read_input_tokens || 0,
        cache_creation_input_tokens: initialUsage?.cache_creation_input_tokens || 0,
      } : null
      gen.usage = rawUsage ? _nu(rawUsage) : null
    } finally {
      idle.cleanup()
    }
  })()

  // Attach accumulated state to the generator instance so consumers reading
  // `stream.thinkingBlocks` / `stream.toolCalls` / `stream.usage` can see them after the loop.
  gen.thinkingBlocks = null
  gen.toolCalls = null
  gen.usage = null
  gen.stopReason = null
  return gen
}

// Anthropic SSE: `event: <type>` then `data: {json}` (space after `:` is optional per SSE spec).
function parseSSELine(line) {
  const clean = String(line || '').replace(/\r$/, '')
  if (!clean.startsWith('data:')) return null
  const data = clean.slice(5).trim()
  if (!data || data === '[DONE]') return null
  try {
    const parsed = JSON.parse(data)
    const idx = parsed.index != null ? parsed.index : -1
    if (parsed.type === 'content_block_start') {
      return { type: 'content_block_start', index: idx, block: parsed.content_block || {} }
    }
    if (parsed.type === 'content_block_delta') {
      return { type: 'content_block_delta', index: idx, delta: parsed.delta || {} }
    }
    if (parsed.type === 'content_block_stop') {
      return { type: 'content_block_stop', index: idx }
    }
    if (parsed.type === 'message_start') {
      return { type: 'message_start', usage: parsed.message?.usage || parsed.usage }
    }
    if (parsed.type === 'message_delta') {
      return { type: 'message_delta', usage: parsed.usage, stop_reason: parsed.delta?.stop_reason }
    }
    if (parsed.type === 'error') {
      return { type: 'error', error: parsed.error || {} }
    }
  } catch {}
  return null
}

// Non-streaming. Returns the full text content string.
async function completeChat({ provider, model, messages, signal, options = {} }) {
  const { system, messages: aMsgs } = toAnthropicMessages(messages)
  const body = {
    model: model.model_name,
    messages: aMsgs,
    max_tokens: options.max_tokens || 4096,
  }
  if (system) body.system = system
  applyAnthropicCache(body)
  if (options.temperature != null) body.temperature = options.temperature
  if (options.top_p != null) body.top_p = options.top_p
  const { res } = await fetchWithRefusedParamsFallback(
    `${baseUrl(provider)}/messages`,
    { method: 'POST', headers: headers(provider), signal: withTimeout(signal) },
    body
  )
  try { require('./providerQuota').recordQuotaFromResponse(provider?.id, res?.headers) } catch {}
  if (!res.ok) {
    const errBody = await res.text().catch(() => '')
    const err = new Error(`HTTP ${res.status}: ${errBody.slice(0, 600)}`)
    err.status = res.status
    throw err
  }
  const data = await res.json()
  // Anthropic returns content as an array of blocks; concatenate text blocks.
  if (Array.isArray(data.content)) {
    return data.content.filter(b => b.type === 'text').map(b => b.text || '').join('')
  }
  return ''
}

// Streaming-backed completion returning { content, tool_calls, usage, reasoning }
// while streaming deltas in real time via options.onThinkingDelta and options.onStreamDelta.
async function completeChatMessage({ provider, model, messages, signal, options = {} }) {
  const onThinking = typeof options?.onThinkingDelta === 'function' ? options.onThinkingDelta : null
  const onStream = typeof options?.onStreamDelta === 'function' ? options.onStreamDelta : null
  const { system, messages: aMsgs } = toAnthropicMessages(messages)
  const useStream = options.stream !== false
  const body = {
    model: model.model_name,
    messages: aMsgs,
    max_tokens: options.max_tokens || 4096,
    stream: useStream,
  }
  if (system) body.system = system
  applyAnthropicCache(body)
  if (options.temperature != null) body.temperature = options.temperature
  if (options.top_p != null) body.top_p = options.top_p
  // Forward tool definitions to Anthropic request.
  const anthropicTools = mapToolsToAnthropic(options.tools)
  if (anthropicTools) {
    body.tools = anthropicTools
    const tc = mapToolChoice(options.tool_choice)
    if (tc) body.tool_choice = tc
  }
  applyThinkingOptions(body, model.model_name, options)

  const idle = useStream
    ? createIdleTimeout(signal, { idleMs: options.idleTimeoutMs, maxMs: options.maxTimeoutMs })
    : null
  try {
    const { res } = await fetchWithRefusedParamsFallback(
      `${baseUrl(provider)}/messages`,
      { method: 'POST', headers: headers(provider), signal: idle ? idle.signal : withTimeout(signal) },
      body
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

    if (!useStream || !isSSE) {
      const data = await res.json()
      // Handle both array and object content formats for compatibility
      const content = Array.isArray(data.content) ? data.content : 
                      (data.content && typeof data.content === 'object' ? [data.content] : [])
      const { text, tool_calls } = parseToolUses(content)
      const usage = data.usage ? _nu(data.usage) : null
      const reasoning = content
        .filter(b => b.type === 'thinking' && b.thinking)
        .map(b => b.thinking)
        .join('')
      if (reasoning) { try { onThinking?.(reasoning) } catch {} }
      if (text) { try { onStream?.(text) } catch {} }
      return { content: text, tool_calls, usage, reasoning, stop_reason: data.stop_reason }
    }

    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let fullContent = ''
    let fullReasoning = ''
    let initialUsage = null
    let deltaUsage = null
    let stopReason = undefined
    const _toolBlocks = new Map()
    const toolCalls = []
    let _thinkingIndex = -1

    const finalizeToolBlock = (tb) => {
      if (!tb) return
      let argsStr = '{}'
      if (tb.inputJson) {
        try { argsStr = JSON.stringify(JSON.parse(tb.inputJson)) } catch { argsStr = tb.inputJson }
      }
      toolCalls.push({ id: tb.id, type: 'function', function: { name: tb.name, arguments: argsStr } })
    }
    const handleLine = (line) => {
      const evt = parseSSELine(line)
      if (!evt) return
      if (evt.type === 'error') {
        const errObj = evt.error || {}
        const err = new Error(errObj.message || 'Anthropic API streaming error')
        if (errObj.type) err.type = errObj.type
        if (errObj.type === 'rate_limit_error') err.status = 429
        else if (errObj.type === 'overloaded_error') err.status = 529
        else if (errObj.type === 'authentication_error') err.status = 401
        throw err
      }
      if (evt.type === 'message_start' && evt.usage) initialUsage = evt.usage
      if (evt.type === 'message_delta') {
        if (evt.usage) deltaUsage = evt.usage
        if (evt.stop_reason) stopReason = evt.stop_reason
      }
      if (evt.type === 'content_block_start') {
        const block = evt.block || {}
        if (block.type === 'thinking') _thinkingIndex = evt.index
        else if (block.type === 'tool_use') {
          _toolBlocks.set(evt.index, { id: block.id, name: block.name, inputJson: '' })
        }
        return
      }
      if (evt.type === 'content_block_delta') {
        const d = evt.delta || {}
        if (d.type === 'thinking_delta') {
          fullReasoning += d.thinking || ''
          try { onThinking?.(d.thinking || '') } catch {}
        } else if (d.type === 'text_delta') {
          fullContent += d.text || ''
          try { onStream?.(d.text || '') } catch {}
        } else if (d.type === 'input_json_delta') {
          const tb = _toolBlocks.get(evt.index)
          if (tb) tb.inputJson += d.partial_json || ''
        }
        return
      }
      if (evt.type === 'content_block_stop') {
        if (evt.index === _thinkingIndex) { _thinkingIndex = -1; return }
        const tb = _toolBlocks.get(evt.index)
        if (tb) {
          _toolBlocks.delete(evt.index)
          finalizeToolBlock(tb)
        }
      }
    }

    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (idle) idle.touch()
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() || ''
      for (const line of lines) handleLine(line)
    }
    if (buffer.trim()) handleLine(buffer)
    if (_toolBlocks.size > 0) {
      log.warn?.('anthropicAdapter: dropping unfinished tool_use block(s) at stream EOF:', _toolBlocks.size)
      _toolBlocks.clear()
    }

    const rawUsage = (initialUsage || deltaUsage) ? {
      input_tokens: (initialUsage?.input_tokens || 0),
      output_tokens: (deltaUsage?.output_tokens || initialUsage?.output_tokens || 0),
      cache_read_input_tokens: initialUsage?.cache_read_input_tokens || 0,
      cache_creation_input_tokens: initialUsage?.cache_creation_input_tokens || 0,
    } : null

    return {
      content: fullContent,
      tool_calls: toolCalls.length ? toolCalls : undefined,
      usage: rawUsage ? _nu(rawUsage) : null,
      reasoning: fullReasoning,
      stop_reason: stopReason,
    }
  } finally {
    if (idle) idle.cleanup()
  }
}

/** Fetch and deduplicate the model identifiers exposed by an Anthropic endpoint. */
async function listModels({ provider, signal } = {}) {
  try {
    const allNames = []
    let afterId = null
    let hasMore = true
    const MAX_PAGES = 20  // ~2000 models maximum; guards against infinite loops

    for (let page = 0; page < MAX_PAGES && hasMore; page++) {
      const url = new URL(`${baseUrl(provider)}/models`)
      url.searchParams.set('limit', '100')
      if (afterId) url.searchParams.set('after_id', afterId)

      const res = await fetch(url.toString(), { headers: headers(provider), signal })
      if (res.status === 404) {
        // /models endpoint unsupported — preserve manually configured models
        return []
      }
      if (!res.ok) {
        const errText = await res.text().catch(() => '')
        throw new Error(`Failed to list Anthropic models (HTTP ${res.status}): ${errText.slice(0, 100)}`)
      }
      const data = await res.json()
      const list = Array.isArray(data) ? data : (data.data || data.models || [])
      const names = list.map(m => typeof m === 'string' ? m : (m.id || m.name)).filter(Boolean)
      allNames.push(...names)

      // Anthropic pagination fields
      hasMore = Boolean(data.has_more)
      const nextId = data.last_id || (list.length > 0 && (list[list.length - 1]?.id)) || null
      // Stop if cursor didn't advance (broken endpoint returning same page repeatedly)
      if (!nextId || nextId === afterId) hasMore = false
      afterId = nextId
    }

    // If hasMore is still true we hit the page cap with pages remaining — the list
    // is incomplete. Throw rather than returning a partial result, which would cause
    // syncModels to treat remaining models as "deleted by the provider".
    if (hasMore) {
      throw new Error('Anthropic model list exceeded page limit; synchronization aborted to prevent data loss')
    }

    return allNames.length > 0 ? Array.from(new Set(allNames)) : []
  } catch (err) {
    if (err.name === 'AbortError') throw err
    throw err
  }
}

// Connectivity probe: a minimal /messages request with max_tokens:1.
async function testConnection({ provider }) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 10000)
  const start = Date.now()
  try {
    const res = await fetch(`${baseUrl(provider)}/messages`, {
      method: 'POST', headers: headers(provider),
      body: JSON.stringify({ model: 'claude-3-5-haiku-20241022', max_tokens: 1, messages: [{ role: 'user', content: 'ping' }] }),
      signal: controller.signal,
    })
    clearTimeout(timeout)
    if (res.ok) return { success: true, latencyMs: Date.now() - start }
    const e = await res.text().catch(() => '')
    if (res.status === 401 || res.status === 403) return { success: false, errorMessage: 'API Key 无效' }
    return { success: false, errorMessage: `HTTP ${res.status}: ${e.slice(0, 200)}` }
  } catch (err) {
    clearTimeout(timeout)
    if (err.name === 'AbortError') return { success: false, errorMessage: '连接超时（10秒）' }
    return { success: false, errorMessage: `网络错误: ${err.message}` }
  }
}

// ─── Credential-rotation retry wrappers ──────────────────────────────────────
// Uses shared retryStream / retryPromise from utils/retry.js. The retry loop
// logic (MAX_CRED_RETRIES, retryable error detection, cooldown on 429) is
// centralized there.
// ───────────────────────────────────────────────────────────────────────────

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

module.exports = {
  streamChat, completeChat, completeChatMessage, listModels, testConnection,
  toAnthropicMessages, parseToolUses, parseSSELine,
  streamChatWithRetry, completeChatWithRetry, completeChatMessageWithRetry,
}


