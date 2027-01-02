import { describe, it, expect } from 'vitest'
import registry from '../electron/tools/registry'
import mcpManager from '../electron/mcp/manager'
import featureFlags from '../electron/featureFlags'

function makeDb(flagValues = {}) {
  return {
    getSetting(key) {
      return Object.prototype.hasOwnProperty.call(flagValues, key) ? flagValues[key] : null
    },
  }
}

describe('Wave 2 tool surface slimming', () => {
  it('hides superseded overlapping tools from default payloads while keeping getTool() and includeLegacyTools compatibility', () => {
    const legacy = ['glob_find', 'todo_write', 'delegate_task', 'run_agent']
    const defaultNames = registry.toolsPayload('act').map(t => t.function.name)
    const mergedNames = mcpManager.getMergedToolsPayload('act').map(t => t.function.name)
    const optInNames = registry.toolsPayload('act', { includeLegacyTools: true }).map(t => t.function.name)
    const optInMergedNames = mcpManager.getMergedToolsPayload('act', { includeLegacyTools: true }).map(t => t.function.name)

    for (const name of legacy) {
      expect(defaultNames).not.toContain(name)
      expect(mergedNames).not.toContain(name)
      expect(optInNames).toContain(name)
      expect(optInMergedNames).toContain(name)
      expect(registry.getTool(name)).toBeTruthy()
    }

    // Core replacements remain visible
    for (const canonical of ['glob_files', 'session_plan', 'dispatch_subagent', 'workspace_files']) {
      expect(defaultNames).toContain(canonical)
      expect(mergedNames).toContain(canonical)
    }
  })

  it('gates reverse-engineering tools across all 4 surfaces via tools.reverseEngineering (default off)', async () => {
    const reTools = ['inspect_app_bundle', 'extract_asar', 'audit_agent_bundle']
    const offDb = makeDb()
    const onDb = makeDb({ 'feature_flag.tools.reverseEngineering': '1' })

    expect(featureFlags.isEnabled(offDb, 'tools.reverseEngineering')).toBe(false)
    expect(featureFlags.isEnabled(onDb, 'tools.reverseEngineering')).toBe(true)

    // 1. toolsPayload()
    const offPayload = registry.toolsPayload('act', { db: offDb }).map(t => t.function.name)
    const onPayload = registry.toolsPayload('act', { db: onDb }).map(t => t.function.name)
    for (const name of reTools) {
      expect(offPayload).not.toContain(name)
      expect(onPayload).toContain(name)
    }

    // 2. mcp/manager.js:getMergedToolsPayload()
    const offMerged = mcpManager.getMergedToolsPayload('act', { db: offDb }).map(t => t.function.name)
    const onMerged = mcpManager.getMergedToolsPayload('act', { db: onDb }).map(t => t.function.name)
    for (const name of reTools) {
      expect(offMerged).not.toContain(name)
      expect(onMerged).toContain(name)
    }

    // 3. call_extended_tool dispatcher
    const gw = registry.getTool('call_extended_tool')
    for (const name of reTools) {
      const res = await gw.run({ tool_name: name, arguments: {} }, { db: offDb, agentMode: 'act' })
      expect(String(res)).toContain('disabled by feature flag "tools.reverseEngineering"')
    }

    // 4. Each tool's own run()
    for (const name of reTools) {
      const tool = registry.getTool(name)
      const res = await tool.run({}, { db: offDb, agentMode: 'act' })
      expect(String(res)).toContain('disabled by feature flag "tools.reverseEngineering"')
    }
  })

  it('filters hidden legacy and flag-gated tools out of call_extended_tool unknown-tool discovery', async () => {
    const offDb = makeDb()
    const gw = registry.getTool('call_extended_tool')
    const msg = String(await gw.run({ tool_name: 'definitely_not_a_real_tool', arguments: {} }, { db: offDb, agentMode: 'act' }))
    expect(msg).toContain('Available built-in tools:')
    expect(msg).not.toContain('glob_find')
    expect(msg).not.toContain('todo_write')
    expect(msg).not.toContain('delegate_task')
    expect(msg).not.toContain('run_agent')
    expect(msg).not.toContain('inspect_app_bundle')
    expect(msg).not.toContain('extract_asar')
    expect(msg).not.toContain('audit_agent_bundle')
    expect(msg).toContain('glob_files')
  })

  it('uses canonical glob_files in built-in workflow templates', () => {
    const { WORKFLOW_TEMPLATES } = require('../electron/llm/workflow')
    for (const tmpl of Object.values(WORKFLOW_TEMPLATES)) {
      for (const step of tmpl.steps || []) {
        if (Array.isArray(step.tools)) {
          expect(step.tools).not.toContain('glob_find')
        }
      }
    }
  })

  it('treats exact [BLOCKED] runner denials as tool errors without misclassifying read_file content', async () => {
    const { runToolWithTimeout } = require('../electron/llm/toolLoopUtils')
    let calls = 0
    const denial = '[BLOCKED] Tool "inspect_app_bundle" is disabled by feature flag "tools.reverseEngineering".'
    const out = await runToolWithTimeout(
      { name: 'inspect_app_bundle', run: async () => { calls++; return denial } },
      {},
      {},
    )
    expect(out.error).toBe(denial)
    expect(out.result).toBeUndefined()
    expect(calls).toBe(1)

    const readOut = await runToolWithTimeout(
      { name: 'read_file', run: async () => denial },
      {},
      {},
    )
    expect(readOut.error).toBeUndefined()
    expect(readOut.result).toBe(denial)
  })
})
