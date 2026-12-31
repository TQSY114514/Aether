import { describe, expect, it, afterEach } from 'vitest'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const supervisor = require('../electron/llm/subagentSupervisor')

function waitLoop() {
  return new Promise((resolve) => setTimeout(resolve, 60))
}

afterEach(() => {
  for (const [, rec] of supervisor.activeSubagents.entries()) {
    try { rec.abortController?.abort('USER_CANCELLED') } catch {}
  }
  supervisor.activeSubagents.clear()
})

describe('subagent isolation, parallel tool tracking, and controlled nesting', () => {
  it('blocks cross-session peek (* or explicit id), list, and control', async () => {
    const runToolLoop = async ({ signal }) => new Promise((resolve) => {
      signal.addEventListener('abort', () => resolve({ finalText: 'aborted' }), { once: true })
    })
    const a = await supervisor.spawnSupervisedSubagent(
      { parentSessionId: 101, role: 'explore', taskPrompt: 'Session A task', waitMode: 'async_immediate' },
      { runToolLoop }
    )
    const b = await supervisor.spawnSupervisedSubagent(
      { parentSessionId: 202, role: 'explore', taskPrompt: 'Session B secret', waitMode: 'async_immediate' },
      { runToolLoop }
    )

    // Wildcard peek only sees caller's own session
    const peekStar = supervisor.peekSubagentStream({ subagentIds: '*', callerSessionId: 101 })
    expect(peekStar.map((r) => r.subagentId)).toEqual([a.subagentId])

    // Explicit cross-session peek is denied as not_found
    const peekCross = supervisor.peekSubagentStream({ subagentIds: [b.subagentId], callerSessionId: 101 })
    expect(peekCross[0].status).toBe('not_found')

    // List only returns caller's own session
    expect(supervisor.listSubagentsForCaller({ callerSessionId: 101 }).map((r) => r.subagentId)).toEqual([a.subagentId])

    // Cross-session steer and cancel fail closed
    const steerCross = await supervisor.controlSubagent({ subagentId: b.subagentId, action: 'steer', steeringMessage: 'hijack', callerSessionId: 101 })
    expect(steerCross.ok).toBe(false)
    const cancelCross = await supervisor.controlSubagent({ subagentId: b.subagentId, action: 'cancel', callerSessionId: 101 })
    expect(cancelCross.ok).toBe(false)
    expect(supervisor.activeSubagents.get(b.subagentId)?.status).toBe('running')
  })

  it('tracks parallel active tools, touchedFiles, and toolHistory accurately', () => {
    const buf = new supervisor.SubagentLiveBuffer(50)
    buf.appendToolEvent('tool_call_start', { callId: 'c1', name: 'read_file', args: { path: 'src/a.ts' } })
    buf.appendToolEvent('tool_call_start', { callId: 'c2', name: 'edit_file', args: { path: 'src/b.ts' } })
    buf.appendToolEvent('tool_result', { callId: 'c1', name: 'read_file', args: { path: 'src/a.ts' }, latencyMs: 12 })

    const mid = buf.snapshot()
    expect(mid.activeTools).toEqual(['edit_file'])
    expect(mid.currentTool).toBe('edit_file')
    expect(mid.toolCallsCompleted).toBe(1)
    expect(mid.touchedFiles).toContain('src/a.ts')
    expect(mid.toolHistory[0]).toMatchObject({ name: 'read_file', target: 'src/a.ts', status: 'ok', latencyMs: 12 })
    buf.recordTurnComplete()
    expect(buf.snapshot().completedTurnCount).toBe(1)
  })

  it('enforces maxSubagentDepth=2, strips spawn tools at leaf depth, narrows agentMode, and cascades cancel', async () => {
    let leafTools = null
    let childMode = null
    const runToolLoop = async ({ signal, tools, agentMode }) => {
      if (agentMode) childMode = agentMode
      if (tools) leafTools = tools
      return new Promise((resolve) => {
        signal.addEventListener('abort', () => resolve({ finalText: 'aborted' }), { once: true })
      })
    }

    const parent = await supervisor.spawnSupervisedSubagent(
      { parentSessionId: 500, role: 'build', agentMode: 'plan', taskPrompt: 'parent', waitMode: 'async_immediate' },
      { runToolLoop }
    )
    expect(parent.depth).toBe(1)
    expect(supervisor.activeSubagents.get(parent.subagentId)?.agentMode).toBe('plan')

    const child = await supervisor.spawnSupervisedSubagent(
      {
        parentSessionId: 500,
        parentSubagentId: parent.subagentId,
        role: 'build',
        agentMode: 'auto', // must narrow down to plan!
        tools: [
          { type: 'function', function: { name: 'read_file' } },
          { type: 'function', function: { name: 'spawn_subagent' } },
          { type: 'function', function: { name: 'dispatch_subagent' } },
        ],
        taskPrompt: 'leaf child',
        waitMode: 'async_immediate',
      },
      { runToolLoop }
    )
    await waitLoop()
    expect(child.depth).toBe(2)
    expect(child.parentSubagentId).toBe(parent.subagentId)
    expect(childMode).toBe('plan')
    expect(leafTools.map((t) => t.function.name)).toEqual(['read_file'])

    // Depth 3 must be hard-rejected
    const grandchild = await supervisor.spawnSupervisedSubagent(
      { parentSessionId: 500, parentSubagentId: child.subagentId, role: 'explore', taskPrompt: 'too deep', waitMode: 'async_immediate' },
      { runToolLoop }
    )
    expect(grandchild.status).toBe('failed')
    expect(grandchild.error).toMatch(/max_subagent_depth_exceeded/)

    // Cancelling parent must cascade-cancel child
    const cancelRes = await supervisor.controlSubagent({ subagentId: parent.subagentId, action: 'cancel', callerSessionId: 500 })
    expect(cancelRes.ok).toBe(true)
    expect(supervisor.activeSubagents.get(child.subagentId)?.status).toBe('cancelled')
  })

  it('keeps completedTurnCount monotonic, unwraps call_extended_tool, and flags commandFailed/timedOut', () => {
    const buf = new supervisor.SubagentLiveBuffer(50)
    buf.appendToolEvent('tool_result', {
      name: 'call_extended_tool',
      args: { tool_name: 'apply_patch', arguments: JSON.stringify({ path: 'src/patched.ts' }) },
      latencyMs: 9,
    })
    buf.appendToolEvent('tool_result', { name: 'run_command', args: { command: 'npm test' }, commandFailed: true, exitCode: 1 })
    buf.appendToolEvent('tool_result', { name: 'run_command', args: { command: 'sleep 99' }, timedOut: true })

    expect(buf.snapshot().completedTurnCount).toBe(3)
    buf.recordTurnComplete()
    // Must never jump backwards to 1
    expect(buf.snapshot().completedTurnCount).toBe(3)
    expect(buf.snapshot().touchedFiles).toContain('src/patched.ts')
    expect(buf.snapshot().toolHistory[0]).toMatchObject({ name: 'apply_patch', target: 'src/patched.ts', status: 'ok' })
    expect(buf.snapshot().toolHistory[1]).toMatchObject({ name: 'run_command', status: 'error', error: 'exit_1' })
    expect(buf.snapshot().toolHistory[2]).toMatchObject({ name: 'run_command', status: 'error', error: 'timed_out' })
  })

  it('enforces null-root active cap, normalizes review/yolo mode narrowing, and prunes dead childSubagentIds', async () => {
    const runToolLoop = async ({ signal }) => new Promise((resolve) => {
      signal.addEventListener('abort', () => resolve({ finalText: 'aborted' }), { once: true })
    })

    // Null-root sessionless runs still obey MAX_ACTIVE_PER_ROOT
    for (let i = 0; i < supervisor.MAX_ACTIVE_PER_ROOT; i++) {
      const ok = await supervisor.spawnSupervisedSubagent(
        { role: 'explore', taskPrompt: `sessless-${i}`, waitMode: 'async_immediate' },
        { runToolLoop }
      )
      expect(ok.status).toBe('running')
    }
    const overflow = await supervisor.spawnSupervisedSubagent(
      { role: 'explore', taskPrompt: 'overflow', waitMode: 'async_immediate' },
      { runToolLoop }
    )
    expect(overflow.status).toBe('failed')
    expect(overflow.error).toMatch(/max_active_subagents_exceeded/)

    // Mode narrowing: review -> plan blocks yolo escalation
    const revParent = await supervisor.spawnSupervisedSubagent(
      { parentSessionId: 777, role: 'review', agentMode: 'review', taskPrompt: 'rev', waitMode: 'async_immediate' },
      { runToolLoop }
    )
    const revChild = await supervisor.spawnSupervisedSubagent(
      { parentSessionId: 777, parentSubagentId: revParent.subagentId, role: 'build', agentMode: 'yolo', taskPrompt: 'child', waitMode: 'async_immediate' },
      { runToolLoop }
    )
    expect(supervisor.activeSubagents.get(revChild.subagentId)?.agentMode).toBe('review')
    expect(supervisor.isAtMaxSubagentDepth(revChild.subagentId, null)).toBe(true)

    // Pruning an expired child removes its ID from surviving parent's childSubagentIds
    const childRec = supervisor.activeSubagents.get(revChild.subagentId)
    childRec.status = 'completed'
    childRec.completedAt = Date.now() - 60 * 60 * 1000
    supervisor.pruneCompletedSubagents()
    expect(supervisor.activeSubagents.get(revParent.subagentId)?.childSubagentIds).not.toContain(revChild.subagentId)
  })

  it('treats empty-string tool result as completion and clears stale activeTools on loop restart', async () => {
    let cbTool = null
    const runToolLoop = async ({ signal, onToolCall }) => {
      cbTool = onToolCall
      return new Promise((resolve) => {
        signal.addEventListener('abort', () => resolve({ finalText: 'aborted' }), { once: true })
      })
    }
    const rec = await supervisor.spawnSupervisedSubagent(
      { parentSessionId: 888, role: 'explore', taskPrompt: 'empty result test', waitMode: 'async_immediate' },
      { runToolLoop }
    )
    await waitLoop()
    // Start + complete with empty string result ('') must clear activeTools
    cbTool({ callId: 'c_empty', name: 'read_file', args: { path: 'empty.txt' }, result: null, error: null, latencyMs: null })
    expect(supervisor.activeSubagents.get(rec.subagentId).liveBuffer.currentTool).toBe('read_file')
    cbTool({ callId: 'c_empty', name: 'read_file', args: { path: 'empty.txt' }, result: '', error: null, latencyMs: 3 })
    expect(supervisor.activeSubagents.get(rec.subagentId).liveBuffer.currentTool).toBeNull()

    // In-flight tool before restart must be cleared when loop restarts
    cbTool({ callId: 'c_stale', name: 'grep_search', args: { query: 'x' }, result: null, error: null, latencyMs: null })
    expect(supervisor.activeSubagents.get(rec.subagentId).liveBuffer.currentTool).toBe('grep_search')
    supervisor.activeSubagents.get(rec.subagentId)._restartLoop()
    await waitLoop()
    expect(supervisor.activeSubagents.get(rec.subagentId).liveBuffer.currentTool).toBeNull()
  })
})
