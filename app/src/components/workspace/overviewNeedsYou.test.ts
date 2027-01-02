import { describe, it, expect } from 'vitest'
import { buildNeedsYouItems } from './overviewHelpers'

describe('Phase 03 — Overview Needs-You pending task priority inbox', () => {
  it('Scenario 1 (ordinary Q&A): stays empty when nothing requires attention', () => {
    const items = buildNeedsYouItems({
      sessions: [{ id: 1, title: 'Quick question' }],
      permissionRequests: [],
      pendingQuestions: [],
      sessionStatusById: {},
      subagents: [],
    })
    expect(items).toEqual([])
  })

  it('Scenario 2 (doc整理 + preview ready): surfaces unread result with ready tag', () => {
    const items = buildNeedsYouItems({
      sessions: [{ id: 2, title: 'Requirements spec' }],
      permissionRequests: [],
      pendingQuestions: [],
      sessionStatusById: { 2: 'unread' },
      subagents: [],
      readyFallbackLabel: 'Result ready',
    })
    expect(items).toHaveLength(1)
    expect(items[0].kind).toBe('ready')
    expect(items[0].sessionId).toBe(2)
    expect(items[0].reasonTag).toBe('ready')
  })

  it('Scenario 3 (3 concurrent agents): orders permission > question > interrupted(quota) > ready with 1-click subagent links', () => {
    const items = buildNeedsYouItems({
      sessions: [{ id: 10, title: 'Refactor task' }, { id: 11, title: 'Other task' }],
      permissionRequests: [
        { reqId: 'p1', sessionId: 10, name: 'write_file' },
      ],
      pendingQuestions: [
        { reqId: 'q1', sessionId: 10, questions: [{ question: 'Keep legacy flag?' }] },
      ],
      sessionStatusById: { 11: 'error' },
      subagents: [
        { id: 'sa-done-1', parentSessionId: 10, name: 'Test Runner', status: 'done' },
        { id: 'sa-quota-1', parentSessionId: 10, name: 'Code Reviewer', status: 'error', error: 'HTTP 429 rate limit exceeded' },
      ],
    })

    expect(items.map((i) => i.kind)).toEqual([
      'permission',
      'question',
      'interrupted',
      'interrupted',
      'ready',
    ])
    const quotaItem = items.find((i) => i.subagentId === 'sa-quota-1')
    expect(quotaItem?.reasonTag).toBe('quota')
    const doneItem = items.find((i) => i.subagentId === 'sa-done-1')
    expect(doneItem?.subagentId).toBe('sa-done-1')
    expect(doneItem?.kind).toBe('ready')
    // Stable unique keys
    expect(new Set(items.map((i) => i.id)).size).toBe(items.length)
  })
})
