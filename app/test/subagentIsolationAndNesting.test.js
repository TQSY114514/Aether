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
})
