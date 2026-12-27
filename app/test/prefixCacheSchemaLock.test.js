import { describe, expect, it } from 'vitest'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const {
  CORE_10_TOOLS,
  getFixedCorePayload,
  buildExtendedToolIndex,
} = require('../electron/llm/toolRouter')

const EXPECTED_CORE_10 = [
  'read_file',
  'edit_file',
  'write_file',
  'grep_search',
  'glob_files',
  'run_command',
  'ask_user',
  'session_plan',
  'dispatch_subagent',
  'call_extended_tool',
]

describe('prefix-cache CORE_10_TOOLS schema lock', () => {
  it('locks the exact 10 core tool names and order to protect KV-cache prefixes', () => {
    expect(Array.from(CORE_10_TOOLS)).toEqual(EXPECTED_CORE_10)
    expect(Object.isFrozen(CORE_10_TOOLS)).toBe(true)
  })

  it('produces an identical ordered prefix regardless of input ordering or extra extended tools', () => {
    const mk = (name) => ({ type: 'function', function: { name, description: `desc:${name}`, parameters: { type: 'object' } } })
    const orderA = [...EXPECTED_CORE_10, 'github_pr_create', 'agent_browser'].map(mk)
    const orderB = ['custom_mcp_tool', 'lsp_definition', ...[...EXPECTED_CORE_10].reverse()].map(mk)
    expect(getFixedCorePayload(orderA, 'act')).toEqual(getFixedCorePayload(orderB, 'act'))
    expect(getFixedCorePayload(orderA, 'act').map((t) => t.function.name)).toEqual(EXPECTED_CORE_10)
  })

  it('excludes dangerous core tools in plan/read-only mode without reordering safe tools', () => {
    const payload = EXPECTED_CORE_10.map((name) => ({ type: 'function', function: { name } }))
    const planNames = getFixedCorePayload(payload, 'plan').map((t) => t.function.name)
    expect(planNames).toEqual([
      'read_file',
      'grep_search',
      'glob_files',
      'ask_user',
      'session_plan',
      'call_extended_tool',
    ])
  })

  it('keeps extended tools solely in the tail index string', () => {
    const index = buildExtendedToolIndex([...EXPECTED_CORE_10, 'github_pr_create', 'lsp_diagnostics'])
    expect(index).toContain('github_pr_create')
    expect(index).toContain('lsp_diagnostics')
    expect(index).not.toContain('read_file')
    expect(index).not.toContain('edit_file')
  })
})
