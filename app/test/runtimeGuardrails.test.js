import { describe, expect, it } from 'vitest'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)

describe('runtime guardrails (PR #201)', () => {
  it('buildHookPayload forwards permission_mode from permissionMode or agentMode', () => {
    const { buildHookPayload } = require('../electron/llm/hooks')
    const p1 = buildHookPayload('PreToolUse', { toolName: 'run_command', permissionMode: 'plan' })
    expect(p1.permission_mode).toBe('plan')
    const p2 = buildHookPayload('PreToolUse', { toolName: 'run_command', agentMode: 'act' })
    expect(p2.permission_mode).toBe('act')
  })

  it('dryRunEvaluateCommand returns allow/ask/block with matched rule and hint', () => {
    const { dryRunEvaluateCommand } = require('../electron/llm/permissions')
    const rules = [
      { action: 'block', pattern: 'rm -rf *', hint: 'Delete targeted files explicitly instead.' },
      { action: 'allow', pattern: 'npm test' },
    ]
    const blocked = dryRunEvaluateCommand('rm -rf /tmp/foo', rules, { agentMode: 'act' })
    expect(blocked.decision).toBe('block')
    expect(blocked.matchedRule).toBe('rm -rf *')
    expect(blocked.hint).toContain('targeted files')

    const allowed = dryRunEvaluateCommand('npm test', rules, { agentMode: 'act' })
    expect(allowed.decision).toBe('allow')

    const planBlocked = dryRunEvaluateCommand('echo hi', [], { agentMode: 'plan' })
    expect(planBlocked.decision).toBe('block')

    const planOverridesAllow = dryRunEvaluateCommand('npm test', rules, { agentMode: 'plan' })
    expect(planOverridesAllow.decision).toBe('block')

    const compoundRejected = dryRunEvaluateCommand('npm test && rm -rf /tmp/data', [{ action: 'allow', pattern: 'npm test' }], { agentMode: 'act' })
    expect(compoundRejected.decision).toBe('ask')

    const globalRe = [{ action: 'block', pattern: /curl/g }]
    expect(dryRunEvaluateCommand('curl http://example.com', globalRe, { agentMode: 'act' }).decision).toBe('block')
    expect(dryRunEvaluateCommand('curl http://example.com', globalRe, { agentMode: 'act' }).decision).toBe('block')
  })

  it('parseRoleMarkdown rejects tools: all on read-only roles and privileged meta-tools', () => {
    const { parseRoleMarkdown } = require('../electron/llm/agentRoles')
    expect(parseRoleMarkdown('---\nname: bad1\nread-only: true\ntools: all\n---\nhi', 'bad1')).toBeNull()
    expect(parseRoleMarkdown('---\nname: bad2\ntools: [read_file, ExitSpecMode]\n---\nhi', 'bad2')).toBeNull()
    expect(parseRoleMarkdown('---\nname: bad3\ntools: GenerateDroid\n---\nhi', 'bad3')).toBeNull()
    const rw = parseRoleMarkdown('---\nname: rw_build\nread-only: false\ntools: all\n---\nhi', 'rw_build')
    expect(rw).toBeTruthy()
    expect(rw.allowTools).toBeNull()
    const ok = parseRoleMarkdown('---\nname: good\nread-only: true\ntools: [read_file, grep_search]\n---\nhi', 'good')
    expect(ok).toBeTruthy()
    expect(ok.allowTools).toEqual(['read_file', 'grep_search'])
  })

  it('enforces spend cap, allowedModels, and vertical sibling reporting in subagentSupervisor', () => {
    const sup = require('../electron/llm/subagentSupervisor')
    expect(sup.DEFAULT_SPEND_CAP_USD).toBe(1.0)
    expect(sup.checkSpendCap({ spentUsd: 0.5, spendCapUsd: 1.0 }).allowed).toBe(true)
    expect(sup.checkSpendCap({ spentUsd: 1.0, spendCapUsd: 1.0 }).allowed).toBe(false)
    expect(sup.checkSpendCap({ spentUsd: 1.2, spendCapUsd: 1.0 }).reason).toBe('spend_cap_exceeded')

    expect(sup.isModelAllowed('claude-sonnet', ['claude-sonnet', 'gpt-5'])).toBe(true)
    expect(sup.isModelAllowed('grok-4', ['claude-sonnet', 'gpt-5'])).toBe(false)
    expect(sup.isModelAllowed('anything', [])).toBe(true)

    sup.activeSubagents.set('sib_a', { subagentId: 'sib_a', parentSessionId: 'root_1', parentSubagentId: 'p_1' })
    sup.activeSubagents.set('sib_b', { subagentId: 'sib_b', parentSessionId: 'root_1', parentSubagentId: 'p_1' })
    try {
      expect(sup.canSendSubagentMessage({ fromSubagentId: 'sib_a', toSubagentId: 'sib_b', guardrailsEnabled: true }).allowed).toBe(false)
      expect(sup.canSendSubagentMessage({ fromSubagentId: 'sib_a', toSubagentId: 'sib_b', guardrailsEnabled: false }).allowed).toBe(true)
    } finally {
      sup.activeSubagents.delete('sib_a')
      sup.activeSubagents.delete('sib_b')
    }
  })

  it('backgroundTasks urgent bypasses coalescing and claimTaskAtomic prevents double claim', () => {
    const bt = require('../electron/llm/backgroundTasks')
    expect(bt.isUrgentNotification({ status: 'error' })).toBe(true)
    expect(bt.isUrgentNotification({ status: 'done' })).toBe(false)
    expect(bt.isUrgentNotification({ status: 'done', urgent: true })).toBe(true)

    bt.enqueueTaskNotification({ taskId: 1, parentSessionId: 's-urg', status: 'done', finalContent: 'ok' })
    bt.enqueueTaskNotification({ taskId: 2, parentSessionId: 's-urg', status: 'error', error: 'boom' })
    const first = bt.dequeueCompletedBatch('s-urg')
    expect(first.length).toBe(1)
    expect(first[0].taskId).toBe(2)
    const second = bt.dequeueCompletedBatch('s-urg')
    expect(second.length).toBe(1)
    expect(second[0].taskId).toBe(1)

    const row = { id: 42, status: 'queued', owner_id: null }
    const db = {
      prepare: (sql) => ({
        run: (owner, id) => {
          if (sql.startsWith('UPDATE') && id === row.id && row.status === 'queued') {
            row.status = 'running'
            row.owner_id = owner
            return { changes: 1 }
          }
          return { changes: 0 }
        },
        get: (id) => (id === row.id ? { status: row.status, owner_id: row.owner_id } : null),
      }),
    }
    expect(bt.claimTaskAtomic(db, 42, 'worker-A')).toEqual({ ok: true, owner: 'worker-A', taskId: 42 })
    expect(bt.claimTaskAtomic(db, 42, 'worker-B')).toEqual({ ok: false, owner: 'worker-A', status: 'running', error: 'already_claimed' })
  })
})
