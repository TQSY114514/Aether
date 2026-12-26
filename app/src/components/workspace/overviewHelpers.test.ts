import { describe, it, expect } from 'vitest'
import {
  extractWorkspaceBasename,
  getArtifactKindLabel,
  getPrStateLabel,
  getPrStateTone,
  isSafeGitHubPrUrl,
  normalizePullRequests,
  sliceWithOverflow,
} from './overviewHelpers'

describe('overviewHelpers', () => {
  it('validates GitHub PR URLs strictly', () => {
    expect(isSafeGitHubPrUrl('https://github.com/TQSY114514/Aether/pull/161')).toBe(true)
    expect(isSafeGitHubPrUrl('https://github.com/TQSY114514/Aether/pull/161/files')).toBe(true)
    expect(isSafeGitHubPrUrl('http://github.com/TQSY114514/Aether/pull/161')).toBe(false)
    expect(isSafeGitHubPrUrl('https://evil.example/TQSY114514/Aether/pull/161')).toBe(false)
    expect(isSafeGitHubPrUrl('javascript:alert(1)')).toBe(false)
    expect(isSafeGitHubPrUrl('')).toBe(false)
  })

  it('maps PR states to non-purple theme tones and labels', () => {
    expect(getPrStateTone('OPEN')).toBe('success')
    expect(getPrStateTone('OPEN', true)).toBe('muted')
    expect(getPrStateTone('MERGED')).toBe('accent')
    expect(getPrStateTone('CLOSED')).toBe('error')

    expect(getPrStateLabel('OPEN', true)).toBe('DRAFT')
    expect(getPrStateLabel('MERGED')).toBe('MERGED')
  })

  it('normalizes PR payloads and strips unsafe URLs', () => {
    const out = normalizePullRequests([
      { number: 161, title: 'feat: polyglot', state: 'merged', url: 'https://github.com/TQSY114514/Aether/pull/161' },
      { number: 162, title: 'bad url', state: 'open', url: 'https://evil.com/org/repo/pull/1' },
      { number: 'nope', title: 'invalid' },
      null,
    ])
    expect(out).toHaveLength(2)
    expect(out[0].state).toBe('MERGED')
    expect(out[0].url).toBe('https://github.com/TQSY114514/Aether/pull/161')
    expect(out[1].url).toBe('')
  })

  it('slices lists with overflow counts and extracts workspace basename', () => {
    expect(sliceWithOverflow([1, 2, 3, 4, 5, 6], 4, false)).toEqual({ visible: [1, 2, 3, 4], hiddenCount: 2 })
    expect(sliceWithOverflow([1, 2, 3, 4, 5, 6], 4, true)).toEqual({ visible: [1, 2, 3, 4, 5, 6], hiddenCount: 0 })
    expect(getArtifactKindLabel('mermaid')).toBe('MMD')
    expect(getArtifactKindLabel('markdown')).toBe('MD')
    expect(extractWorkspaceBasename('/home/dev/Aether/')).toBe('Aether')
    expect(extractWorkspaceBasename('D:\\code\\Aether\\')).toBe('Aether')
  })
})
