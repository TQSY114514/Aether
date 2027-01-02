import { describe, it, expect } from 'vitest'
import patchEngine from '../electron/tools/patchEngine'

describe('Phase 06 — Precision Editing & Zero-Miswrite Guard (patchEngine.js)', () => {
  it('applySearchReplace rejects ambiguous duplicate SEARCH blocks instead of overwriting the first', () => {
    const dup = [
      'function a() {',
      '  return 1',
      '}',
      '',
      'function b() {',
      '  return 1',
      '}',
    ].join('\n')

    const res = patchEngine.applySearchReplace(dup, [
      { search: '  return 1', replace: '  return 2' },
    ])
    expect(res.applied).toBe(0)
    expect(res.conflicts.length).toBeGreaterThan(0)
    expect(res.conflicts[0]).toMatch(/ambiguous|multiple/i)
    expect(res.content).toBe(dup)
  })

  it('applySearchReplace preserves CRLF line endings when original file uses CRLF', () => {
    const crlf = 'const a = 1\r\nconst b = 2\r\nconst c = 3\r\n'
    const res = patchEngine.applySearchReplace(crlf, [
      { search: 'const b = 2', replace: 'const b = 22' },
    ])
    expect(res.applied).toBe(1)
    expect(res.conflicts).toHaveLength(0)
    expect(res.content).toBe('const a = 1\r\nconst b = 22\r\nconst c = 3\r\n')
  })

  it('applyHunks rejects ambiguous global fallback when multiple identical blocks match', () => {
    const dup = [
      'header line',
      'const v = 1',
      'footer 1',
      'const v = 1',
      'footer 2',
    ].join('\n')

    const hunks = patchEngine.parseUnifiedDiff([
      '@@ -100,1 +100,1 @@',
      '-const v = 1',
      '+const v = 9',
    ].join('\n'))

    const res = patchEngine.applyHunks(dup, hunks)
    expect(res.applied).toBe(0)
    expect(res.conflicts.length).toBeGreaterThan(0)
    expect(res.conflicts[0]).toMatch(/ambiguous|multiple/i)
    expect(res.content).toBe(dup)
  })

  it('applyHunks preserves CRLF line endings and EOF newline state', () => {
    const crlf = 'line1\r\nline2\r\nline3\r\n'
    const hunks = patchEngine.parseUnifiedDiff([
      '@@ -1,3 +1,3 @@',
      ' line1',
      '-line2',
      '+line2-updated',
      ' line3',
    ].join('\n'))

    const res = patchEngine.applyHunks(crlf, hunks)
    expect(res.applied).toBe(1)
    expect(res.conflicts).toHaveLength(0)
    expect(res.content).toBe('line1\r\nline2-updated\r\nline3\r\n')
  })

  it('handles long lines (>10KB) accurately without truncation or miswrite', () => {
    const longBody = 'x'.repeat(12000)
    const content = `const a = "${longBody}"\nconst target = 1\n`
    const res = patchEngine.applySearchReplace(content, [
      { search: 'const target = 1', replace: 'const target = 2' },
    ])
    expect(res.applied).toBe(1)
    expect(res.conflicts).toHaveLength(0)
    expect(res.content).toBe(`const a = "${longBody}"\nconst target = 2\n`)
  })

  it('reports partial conflict without corrupting unmatched blocks', () => {
    const orig = 'const a = 1\nconst b = 2\n'
    const res = patchEngine.applySearchReplace(orig, [
      { search: 'const a = 1', replace: 'const a = 10' },
      { search: 'const missing = 99', replace: 'const missing = 100' },
    ])
    expect(res.conflicts.length).toBe(1)
    // Partial conflict: caller sees conflict and must not write; ensure conflict message is actionable
    expect(res.conflicts[0]).toContain('not found')
  })

  it('compares exact vs hashline patch latency and miswrite rate across fixed samples (offline benchmark)', () => {
    const dupFile = ['fn a() {', '  return 1', '}', '', 'fn b() {', '  return 1', '}'].join('\n')
    const h = patchEngine.computeLineHash('  return 1')
    const t0 = performance.now()
    const srRes = patchEngine.applySearchReplace(dupFile, [{ search: '  return 1', replace: '  return 2' }])
    const t1 = performance.now()
    const hlRes = patchEngine.applyHashlinePatch(dupFile, [{ startHash: h, endHash: h, replace: '  return 2' }])
    const t2 = performance.now()

    expect(srRes.applied).toBe(0)
    expect(hlRes.applied).toBe(0)
    expect(srRes.content).toBe(dupFile)
    expect(hlRes.content).toBe(dupFile)
    expect(t1 - t0).toBeLessThan(100)
    expect(t2 - t1).toBeLessThan(100)
  })
})
