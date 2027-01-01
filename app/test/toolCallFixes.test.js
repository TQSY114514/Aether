import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const require = createRequire(import.meta.url)
const { getTool } = require('../electron/tools/registry')
const sandbox = require('../electron/tools/sandbox')
const { runToolWithTimeout } = require('../electron/llm/toolLoopUtils')

describe('tool call bug fixes', () => {
  let tmpDir
  const origDisableRg = process.env.AETHER_DISABLE_RG

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-tool-fixes-'))
    fs.mkdirSync(path.join(tmpDir, 'sub'), { recursive: true })
    fs.writeFileSync(path.join(tmpDir, 'sub', 'sample.js'), 'const alpha = 1\nmodule.exports = { alpha }\n', 'utf8')
  })

  afterEach(() => {
    if (origDisableRg === undefined) delete process.env.AETHER_DISABLE_RG
    else process.env.AETHER_DISABLE_RG = origDisableRg
    try { sandbox.clearWorkspaceRootForSession?.(999901) } catch {}
    try { sandbox.setWorkspaceRootForSession?.(999901, null) } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('run_command executes simple multi-token commands via streaming path', async () => {
    const tool = getTool('run_command')
    const chunks = []
    const out = await tool.run(
      { command: 'node --version', description: 'check node version', cwd: tmpDir },
      { agentMode: 'act', onStream: (ev) => { if (ev?.text) chunks.push(ev.text) } }
    )
    expect(out).toMatch(/v\d+\.\d+/)
    expect(chunks.join('')).toMatch(/v\d+\.\d+/)
  })

  it('run_command executes simple multi-token commands via buffered path', async () => {
    const tool = getTool('run_command')
    const out = await tool.run(
      { command: 'node --version', description: 'check node version buffered', cwd: tmpDir },
      { agentMode: 'act' }
    )
    expect(out).toMatch(/v\d+\.\d+/)
  })

  it('run_command handles explicit shell binary and preserves quotes on streaming path', async () => {
    const tool = getTool('run_command')
    const cmd = process.platform === 'win32'
      ? 'cmd /c "echo quoted_ok"'
      : 'sh -c "echo quoted_ok"'
    const out = await tool.run(
      { command: cmd, description: 'explicit shell', cwd: tmpDir },
      { agentMode: 'yolo', onStream: () => {} }
    )
    expect(out).toContain('quoted_ok')
  })

  it('read_file and list_dir resolve relative paths against session workspace root', () => {
    const sessionId = 999901
    sandbox.setWorkspaceRootForSession(sessionId, tmpDir)
    expect(process.cwd()).not.toBe(path.resolve(tmpDir))

    const listDir = getTool('list_dir')
    const readFile = getTool('read_file')

    const entries = listDir.run({ path: 'sub' }, { sessionId, agentMode: 'act' })
    expect(entries).toContain('sample.js')

    const content = readFile.run({ path: 'sub/sample.js' }, { sessionId, agentMode: 'act' })
    expect(content).toContain('const alpha = 1')
  })

  it('grep_search searches a single file when cwd points to a file', async () => {
    const grepSearch = getTool('grep_search')
    const filePath = path.join(tmpDir, 'sub', 'sample.js')

    delete process.env.AETHER_DISABLE_RG
    const outWithRg = await grepSearch.run({ pattern: 'module\\.exports', cwd: filePath }, { agentMode: 'act' })
    expect(outWithRg).toContain('sample.js:2:')
    expect(outWithRg).toContain('module.exports')

    process.env.AETHER_DISABLE_RG = '1'
    const outNoRg = await grepSearch.run({ pattern: 'module\\.exports', cwd: filePath }, { agentMode: 'act' })
    expect(outNoRg).toContain('sample.js:2:')
    expect(outNoRg).toContain('module.exports')
  })

  it('grep_search rejects non-existent cwd with ENOENT instead of (no matches)', async () => {
    const grepSearch = getTool('grep_search')
    const missing = path.join(tmpDir, 'does-not-exist')
    await expect(
      grepSearch.run({ pattern: 'alpha', cwd: missing }, { agentMode: 'act' })
    ).rejects.toThrow(/ENOENT/i)
  })

  it('runToolWithTimeout does not retry ENOENT or permission errors', async () => {
    let enoentCalls = 0
    const t0 = Date.now()
    const res1 = await runToolWithTimeout(
      { name: 'read_file', run: async () => { enoentCalls++; throw new Error("ENOENT: no such file or directory, stat 'x'") } },
      { path: 'x' },
      {},
      undefined
    )
    expect(res1.error).toContain('ENOENT')
    expect(enoentCalls).toBe(1)
    expect(Date.now() - t0).toBeLessThan(500)

    let eaccesCalls = 0
    const t1 = Date.now()
    const res2 = await runToolWithTimeout(
      { name: 'read_file', run: async () => { eaccesCalls++; throw new Error('EACCES: permission denied') } },
      { path: 'x' },
      {},
      undefined
    )
    expect(res2.error).toContain('EACCES')
    expect(eaccesCalls).toBe(1)
    expect(Date.now() - t1).toBeLessThan(500)
  })
})
