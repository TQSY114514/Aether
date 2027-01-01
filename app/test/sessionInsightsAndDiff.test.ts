import { describe, expect, it } from 'vitest'
import { createRequire } from 'module'
import { groupDiffIntoChapters, classifyDiffRisk, isGeneratedDiffPath } from '../src/utils/diffChapters'

const require = createRequire(import.meta.url)

describe('session insights & guided diff chapters (PR #204)', () => {
  it('classifies session size and surfaces underspecified prompt + repeated failure findings', () => {
    const { classifySessionSize, analyzeSessionInsights } = require('../electron/llm/sessionInsights')
    expect(classifySessionSize({ messageCount: 2, toolCalls: 1, totalTokens: 500 })).toBe('XS')
    expect(classifySessionSize({ messageCount: 40, toolCalls: 30, totalTokens: 80000 })).toBe('L')

    const res = analyzeSessionInsights({
      messages: [
        { role: 'user', content: 'fix it' },
        { role: 'assistant', content: 'checking' },
        { role: 'user', content: 'no not that file' },
        { role: 'user', content: 'still broken' },
        { role: 'user', content: 'try again' },
      ],
      toolEvents: [
        { tool: 'run_command', file: 'auth.js', error: 'fail' },
        { tool: 'run_command', file: 'auth.js', error: 'fail' },
        { tool: 'run_command', file: 'auth.js', error: 'fail' },
      ],
      totalTokens: 12000,
    })
    expect(res.findings.some((f) => f.kind === 'underspecified_prompt')).toBe(true)
    expect(res.findings.some((f) => f.kind === 'repeated_failure')).toBe(true)
    expect(res.metrics.toolSuccessRate).toBe(0)
    expect(res.improvedPromptDraft).toContain('fix it')
    expect(res.improvedPromptDraft).toContain('Constraints & Verification:')

    const auditRes = analyzeSessionInsights({
      toolEvents: [
        { name: 'read_file', ok: false, args: { path: 'src/app.js' } },
        { name: 'edit_file', ok: false, args: JSON.stringify({ path: 'src/app.js' }) },
        { name: 'write_file', ok: false, args: { path: 'src/app.js' } },
      ],
    })
    expect(auditRes.findings.some((f) => f.kind === 'repeated_failure' && f.detail.includes('src/app.js'))).toBe(true)
  })

  it('groups diffs into risk-ordered chapters and folds generated/lock files last', () => {
    expect(isGeneratedDiffPath('app/package-lock.json')).toBe(true)
    expect(isGeneratedDiffPath('app/src/utils/i18n.ts')).toBe(true)
    expect(classifyDiffRisk('app/electron/llm/permissions.js')).toBe('high')
    expect(classifyDiffRisk('app/tui/authStore.js')).toBe('high')
    expect(classifyDiffRisk('app/electron/llm/securityAudit.js')).toBe('high')
    expect(classifyDiffRisk('app/electron/tools/sandboxExecutor.js')).toBe('high')
    expect(classifyDiffRisk('.env.production')).toBe('high')
    expect(classifyDiffRisk('app/src/components/Authors.tsx')).toBe('medium')
    expect(classifyDiffRisk('docs/README.md')).toBe('low')

    const chapters = groupDiffIntoChapters([
      { path: 'app/package-lock.json', added: 500, removed: 200 },
      { path: 'app/src/components/Foo.tsx', added: 20, removed: 5 },
      { path: 'app/electron/ipc/chat.handler.js', added: 15, removed: 3 },
      { path: 'docs/notes.md', added: 10, removed: 0 },
    ])
    expect(chapters.map((c) => c.risk)).toEqual(['high', 'medium', 'low', 'low'])
    expect(chapters[chapters.length - 1].generated).toBe(true)
    expect(chapters[chapters.length - 1].title).toBe('Generated & Lockfiles')
  })

  it('returns empty string for invalid session in buildCompactSessionDigest without throwing', async () => {
    const { buildCompactSessionDigest } = require('../electron/llm/handoff')
    await expect(buildCompactSessionDigest(null, 1)).resolves.toBe('')
    await expect(buildCompactSessionDigest({}, -5)).resolves.toBe('')
  })
})
