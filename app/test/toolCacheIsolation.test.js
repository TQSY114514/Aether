import { describe, expect, it } from 'vitest'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const toolCache = require('../electron/llm/toolCache')

describe('toolCache per-loop & workspace isolation', () => {
  it('isolates concurrent cache instances so clearing one never wipes another', () => {
    const cacheA = toolCache.createToolCache()
    const cacheB = toolCache.createToolCache()

    cacheA.set('read_file', { path: 'package.json' }, '{"name":"repo-a"}', '/repo/a')
    cacheB.set('read_file', { path: 'package.json' }, '{"name":"repo-b"}', '/repo/b')

    cacheA.clear()
    expect(cacheA.get('read_file', { path: 'package.json' }, '/repo/a')).toEqual({ hit: false })
    expect(cacheB.get('read_file', { path: 'package.json' }, '/repo/b')).toEqual({ hit: true, result: '{"name":"repo-b"}' })
  })

  it('scopes cache keys by cwd so identical relative paths in different workspaces never collide', () => {
    const cache = toolCache.createToolCache()
    cache.set('git_status', {}, 'branch-a', '/repo/a')
    cache.set('git_status', {}, 'branch-b', '/repo/b')

    expect(cache.get('git_status', {}, '/repo/a')).toEqual({ hit: true, result: 'branch-a' })
    expect(cache.get('git_status', {}, '/repo/b')).toEqual({ hit: true, result: 'branch-b' })
    expect(cache.get('git_status', {}, '/repo/c')).toEqual({ hit: false })
  })

  it('hashes full canonical args to prevent prefix collisions past 200 chars', () => {
    const cache = toolCache.createToolCache()
    const prefix = 'https://example.com/' + 'a'.repeat(220)
    const url1 = `${prefix}/one`
    const url2 = `${prefix}/two`

    cache.set('web_fetch', { url: url1 }, 'BODY_1', '/ws')
    expect(cache.isEnabled()).toBe(true)
    expect(cache.get('web_fetch', { url: url1 }, '/ws')).toEqual({ hit: true, result: 'BODY_1' })
    expect(cache.get('web_fetch', { url: url2 }, '/ws')).toEqual({ hit: false })
  })
})
