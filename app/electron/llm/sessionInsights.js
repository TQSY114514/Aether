'use strict'
// ───────────────────────────────────────────────────────────────────────────
// Session Insights (Electron-free CommonJS).
//
// Inspired by Devin Session Insights: analyzes completed/long sessions from
// message history + tool loop metrics to classify session size (XS/S/M/L),
// surface friction/rework patterns, and suggest an improved opening prompt or
// AGENTS.md pitfall entry. Works deterministically without any LLM call.
// ───────────────────────────────────────────────────────────────────────────

function classifySessionSize({ messageCount = 0, toolCalls = 0, totalTokens = 0 } = {}) {
  const msgs = Number(messageCount) || 0
  const tools = Number(toolCalls) || 0
  const toks = Number(totalTokens) || 0
  const score = msgs + tools * 1.5 + toks / 15000
  if (score <= 8) return 'XS'
  if (score <= 25) return 'S'
  if (score <= 60) return 'M'
  return 'L'
}

/**
 * Compute deterministic session insights from messages and optional tool stats.
 * @param {object} opts
 * @param {Array<object>} [opts.messages=[]]
 * @param {Array<object>} [opts.toolEvents=[]]
 * @param {number} [opts.totalTokens=0]
 * @param {number} [opts.costUsd=0]
 * @param {number} [opts.cacheHitRate=0]
 * @returns {object}
 */
function analyzeSessionInsights({
  messages = [],
  toolEvents = [],
  totalTokens = 0,
  costUsd = 0,
  cacheHitRate = 0,
} = {}) {
  const msgs = Array.isArray(messages) ? messages : []
  const events = Array.isArray(toolEvents) ? toolEvents : []
  const userMsgs = msgs.filter((m) => m && m.role === 'user')
  const assistantMsgs = msgs.filter((m) => m && m.role === 'assistant')

  const errorEvents = events.filter((e) => e && (e.error || e.status === 'error' || e.ok === false))
  const toolSuccessRate = events.length > 0
    ? Number(((events.length - errorEvents.length) / events.length).toFixed(3))
    : 1

  // Count repeated failures per target file/tool
  const failByTarget = new Map()
  for (const e of errorEvents) {
    let argPath = null
    if (e.args && typeof e.args === 'object') {
      argPath = e.args.path || e.args.file || null
    } else if (typeof e.args === 'string' && e.args.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(e.args)
        argPath = parsed?.path || parsed?.file || null
      } catch {}
    }
    const key = String(e.path || e.file || argPath || e.tool || e.name || 'unknown')
    failByTarget.set(key, (failByTarget.get(key) || 0) + 1)
  }

  const findings = []
  const suggestions = []

  // Pattern 1: Many user turns with low tool/compute density -> underspecified opening prompt
  if (userMsgs.length >= 4 && events.length <= userMsgs.length * 1.2) {
    findings.push({
      kind: 'underspecified_prompt',
      severity: 'medium',
      detail: `High user steering frequency (${userMsgs.length} user turns vs ${events.length} tool calls).`,
    })
    suggestions.push('Include target file paths, constraints, and expected verification command in the opening prompt.')
  }

  // Pattern 2: Repeated failure on same file or tool (> 2 times)
  for (const [target, count] of failByTarget.entries()) {
    if (count > 2) {
      findings.push({
        kind: 'repeated_failure',
        severity: 'high',
        detail: `${target} failed ${count} times during the session.`,
      })
      suggestions.push(`Document known pitfall or prerequisite for ${target} in AGENTS.md.`)
    }
  }

  // Pattern 3: Oversized session
  const size = classifySessionSize({ messageCount: msgs.length, toolCalls: events.length, totalTokens })
  if (size === 'L') {
    findings.push({
      kind: 'large_session',
      severity: 'low',
      detail: `Session grew large (${msgs.length} messages, ${events.length} tool calls).`,
    })
    suggestions.push('Consider using /handoff or @session digest to start a clean follow-up session.')
  }

  const firstUserText = userMsgs.length > 0
    ? String(typeof userMsgs[0].content === 'string' ? userMsgs[0].content : '').trim()
    : ''

  const improvedPromptDraft = firstUserText
    ? [
        firstUserText.slice(0, 600),
        '',
        'Constraints & Verification:',
        '- Specify exact files/modules to inspect first.',
        '- Run the relevant check/test command and summarize pass/fail output before finishing.',
        ...(findings.some((f) => f.kind === 'repeated_failure')
          ? [`- Watch out for repeated failures observed previously: ${[...failByTarget.entries()].filter(([, c]) => c > 2).map(([k]) => k).join(', ')}.`]
          : []),
      ].join('\n')
    : ''

  return {
    size,
    metrics: {
      messageCount: msgs.length,
      userTurns: userMsgs.length,
      assistantTurns: assistantMsgs.length,
      toolCalls: events.length,
      errorCount: errorEvents.length,
      toolSuccessRate,
      totalTokens: Math.max(0, Number(totalTokens) || 0),
      costUsd: Math.max(0, Number(costUsd) || 0),
      cacheHitRate: Math.max(0, Math.min(1, Number(cacheHitRate) || 0)),
    },
    findings,
    suggestions,
    improvedPromptDraft,
  }
}

module.exports = {
  classifySessionSize,
  analyzeSessionInsights,
}
