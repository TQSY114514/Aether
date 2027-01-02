// ───────────────────────────────────────────────────────────────────────────
// Reasoning / thinking-effort helpers.
//
// Maps a user-facing effort level ('off'|'minimal'|'low'|'medium'|'high'|'max')
// + thinking toggle to the correct request parameter shape for the model's
// provider family (updated per Alma PM-889 vendor audit).
//
// Families:
//   openai      (o1/o3/o4, gpt-5*)      -> { reasoning_effort } (gpt-5 supports 'none' when off)
//   claude      (claude*)               -> { reasoning_effort, thinking } / { thinking: { type: 'disabled' } }
//   deepseek    (deepseek-r*, reasoner,
//                v3.1/v3.2/v4, chat)    -> { thinking: { type: 'enabled'|'disabled' } }
//   moonshot    (kimi-k2/k3, moonshot*) -> { thinking: { type: 'enabled'|'disabled' }, reasoning_effort? }
//   zai         (glm-4.5+, glm-5*)      -> { thinking: { type: 'enabled'|'disabled' }, reasoning_effort? }
//   volcengine  (doubao*, seed*)        -> { thinking: { type: 'enabled'|'disabled' }, reasoning_effort? }
//   qwen        (qwq*, qwen3*, *-think) -> { enable_thinking, thinking_budget }
//   gemini      (gemini-2.5/3*, *-think)-> { thinking_config, reasoning_effort }
//   hermes      (deephermes, hermes-3/4)-> { enable_thinking, thinking_budget, reasoning }
//   none                                -> {}
//
// Claude thinking forces temperature=1 and drops top_p/top_k — applied by the
// caller when it merges these into the request body.
// ───────────────────────────────────────────────────────────────────────────

const RE_OPENAI = /^o[134]|^gpt-5/i
const RE_GPT5 = /^gpt-5/i
const RE_CLAUDE = /claude/i
const RE_DEEPSEEK_R = /deepseek[_-](r\d|reasoner|v3\.[12]|v4|chat)/i
const RE_MOONSHOT = /(?:^|[/:])(kimi(?:[_-]|$)|moonshot(?:[_-]|$))/i
const RE_KIMI_K3 = /kimi[_-]?k3/i
const RE_ZAI = /(?:^|[/:])glm[_-]?(?:4\.[5-9]|[5-9])/i
const RE_GLM5 = /glm[_-]?5/i
const RE_VOLCENGINE = /(?:^|[/:])(?:doubao|seed)[_-]?(?:1\.[5-9]|[2-9]|thinking|seed)/i
const RE_HERMES = /(deephermes|hermes[_-]?[34]|nous[_-]hermes)/i

function isQwenReasoning(m) {
  if (m.startsWith('qwq') || m.startsWith('qwen3')) return true
  if (m.startsWith('qwen') && (m.includes('-thinking') || m.includes('-reason') || m.includes('_thinking') || m.includes('_reason'))) return true
  return false
}

function isGeminiReasoning(m) {
  if (m.includes('gemini-2.5') || m.includes('gemini-3')) return true
  if (m.includes('gemini') && m.includes('thinking')) return true
  return false
}

function reasoningFamily(modelName = '') {
  const m = String(modelName || '').toLowerCase()
  if (RE_OPENAI.test(m)) return 'openai'
  if (RE_CLAUDE.test(m)) return 'claude'
  if (RE_DEEPSEEK_R.test(m)) return 'deepseek'
  if (RE_MOONSHOT.test(m)) return 'moonshot'
  if (RE_ZAI.test(m)) return 'zai'
  if (RE_VOLCENGINE.test(m)) return 'volcengine'
  if (RE_HERMES.test(m)) return 'hermes'
  if (isQwenReasoning(m)) return 'qwen'
  if (isGeminiReasoning(m)) return 'gemini'
  return 'none'
}

const REASONING_BUDGET_MAP = Object.freeze({
  off: 0,
  minimal: 1024,
  low: 2048,
  medium: 8192,
  high: 16384,
  max: 32768,
})

function getReasoningBudget(level) {
  const key = String(level || 'medium').toLowerCase()
  return REASONING_BUDGET_MAP[key] ?? REASONING_BUDGET_MAP.medium
}

function normalizeEffort(effort) {
  const e = String(effort || 'medium').toLowerCase()
  if (e === 'minimal' || e === 'low' || e === 'medium' || e === 'high' || e === 'max') {
    return e
  }
  return 'medium'
}

// Map 5-tier canonical effort to OpenAI 3-tier reasoning_effort
function toOpenAIEffort(effort) {
  const e = normalizeEffort(effort)
  if (e === 'minimal' || e === 'low') return 'low'
  if (e === 'medium') return 'medium'
  return 'high'
}

/**
 * Return the vendor-supported effort levels for UI selectors / clamping.
 */
function supportedEfforts(modelName = '') {
  const m = String(modelName || '').toLowerCase()
  const fam = reasoningFamily(m)
  if (fam === 'none') return []
  if (fam === 'deepseek' || /deephermes/i.test(m)) return ['off', 'high']
  if (fam === 'moonshot') {
    return RE_KIMI_K3.test(m) ? ['off', 'low', 'high', 'max'] : ['off', 'high']
  }
  if (fam === 'zai') {
    return RE_GLM5.test(m) ? ['off', 'high', 'max'] : ['off', 'high']
  }
  if (fam === 'openai') return ['off', 'low', 'medium', 'high']
  if (fam === 'volcengine') return ['off', 'low', 'medium', 'high']
  return ['off', 'minimal', 'low', 'medium', 'high', 'max']
}

// Build the reasoning params to spread into the request body.
// effort is 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'max'. thinkingEnabled is boolean.
// Returns {} when the model doesn't support reasoning.
function buildReasoningParams(modelName, effort, thinkingEnabled, options) {
  const m = String(modelName || '').toLowerCase()
  const fam = reasoningFamily(m)
  if (fam === 'none') return {}

  const isOff = !thinkingEnabled || String(effort || '').toLowerCase() === 'off'
  if (fam === 'deepseek') {
    return isOff ? { thinking: { type: 'disabled' } } : { thinking: { type: 'enabled' } }
  }
  if (isOff) {
    if (fam === 'qwen') return { enable_thinking: false }
    if (fam === 'gemini') return { thinking_config: { thinking_budget: 0 } }
    if (fam === 'hermes') return { enable_thinking: false, thinking: { type: 'disabled' }, reasoning: { effort: 'none' } }
    if (fam === 'moonshot' || fam === 'zai' || fam === 'volcengine') return { thinking: { type: 'disabled' } }
    if (fam === 'claude') return { thinking: { type: 'disabled' } }
    if (fam === 'openai' && RE_GPT5.test(m)) return { reasoning_effort: 'none' }
    return {}
  }

  const normEffort = normalizeEffort(effort)
  const oaiEffort = toOpenAIEffort(normEffort)
  const maxTokens = typeof options === 'number' ? options : (options?.max_tokens || options?.maxTokens)
  let budget = getReasoningBudget(normEffort)
  if (typeof maxTokens === 'number' && maxTokens > 0 && budget >= maxTokens) {
    budget = Math.max(1, maxTokens - 1)
  }

  if (fam === 'openai') {
    return { reasoning_effort: oaiEffort }
  }
  if (fam === 'claude') {
    return {
      reasoning_effort: oaiEffort,
      thinking: { type: 'enabled', budget_tokens: budget },
    }
  }
  if (fam === 'moonshot') {
    if (RE_KIMI_K3.test(m)) {
      const kimiEffort = normEffort === 'minimal' || normEffort === 'low' ? 'low' : normEffort === 'max' ? 'max' : 'high'
      return { thinking: { type: 'enabled' }, reasoning_effort: kimiEffort }
    }
    return { thinking: { type: 'enabled' } }
  }
  if (fam === 'zai') {
    if (RE_GLM5.test(m)) {
      const glmEffort = normEffort === 'max' ? 'max' : 'high'
      return { thinking: { type: 'enabled' }, reasoning_effort: glmEffort }
    }
    return { thinking: { type: 'enabled' } }
  }
  if (fam === 'volcengine') {
    return { thinking: { type: 'enabled' }, reasoning_effort: oaiEffort }
  }
  if (fam === 'gemini') {
    const geminiBudget = normEffort === 'minimal' ? 1024 : normEffort === 'low' ? 2048 : normEffort === 'medium' ? 4096 : normEffort === 'high' ? 16384 : 32768
    const clampedGemini = (typeof maxTokens === 'number' && maxTokens > 0 && geminiBudget >= maxTokens)
      ? Math.max(1, maxTokens - 1)
      : geminiBudget
    return {
      thinking_config: { thinking_budget: clampedGemini },
      reasoning_effort: oaiEffort,
    }
  }
  if (fam === 'qwen') {
    return {
      enable_thinking: true,
      thinking_budget: budget,
    }
  }
  if (fam === 'hermes') {
    return {
      enable_thinking: true,
      thinking_budget: budget,
      reasoning: { effort: oaiEffort, max_tokens: budget },
    }
  }
  return {}
}

// Whether the model accepts user-controlled reasoning params (drives UI: show/hide slider).
function supportsReasoning(modelName = '') {
  return reasoningFamily(modelName) !== 'none'
}

// Whether the model only supports binary on/off without tiered effort levels.
function isBinaryReasoning(modelName = '') {
  const m = String(modelName || '').toLowerCase()
  const fam = reasoningFamily(m)
  if (fam === 'deepseek') return true
  if (fam === 'moonshot' && !RE_KIMI_K3.test(m)) return true
  if (fam === 'zai' && !RE_GLM5.test(m)) return true
  if (/deephermes/i.test(m)) return true
  return false
}

module.exports = {
  reasoningFamily,
  buildReasoningParams,
  supportsReasoning,
  isBinaryReasoning,
  supportedEfforts,
  normalizeEffort,
  getReasoningBudget,
  REASONING_BUDGET_MAP,
}
