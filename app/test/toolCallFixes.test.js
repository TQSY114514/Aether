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

    // Single-file glob exclusion
    const excluded = await grepSearch.run({ pattern: 'alpha', cwd: filePath, glob: '**/*.ts' }, { agentMode: 'act' })
    expect(excluded).toBe('(no matches)')

    // Empty file and trailing newline must not synthesize blank-line matches for ^$
    const emptyFile = path.join(tmpDir, 'sub', 'empty.txt')
    fs.writeFileSync(emptyFile, '', 'utf8')
    expect(await grepSearch.run({ pattern: '^$', cwd: emptyFile }, { agentMode: 'act' })).toBe('(no matches)')

    const trailingNl = path.join(tmpDir, 'sub', 'trailing.txt')
    fs.writeFileSync(trailingNl, 'hello\n', 'utf8')
    expect(await grepSearch.run({ pattern: '^$', cwd: trailingNl }, { agentMode: 'act' })).toBe('(no matches)')
  })

  it('grep_search resolves empty cwd to session workspace root and write_file/edit_file follow it', async () => {
    const sessionId = 999901
    sandbox.setWorkspaceRootForSession(sessionId, tmpDir)
    const writeFile = getTool('write_file')
    const editFile = getTool('edit_file')
    const grepSearch = getTool('grep_search')

    await writeFile.run({ path: 'sub/created.txt', content: 'needle_one\n' }, { sessionId, agentMode: 'act' })
    expect(fs.readFileSync(path.join(tmpDir, 'sub', 'created.txt'), 'utf8')).toBe('needle_one\n')

    await editFile.run({ path: 'sub/created.txt', old_string: 'needle_one', new_string: 'needle_two' }, { sessionId, agentMode: 'act' })
    expect(fs.readFileSync(path.join(tmpDir, 'sub', 'created.txt'), 'utf8')).toBe('needle_two\n')

    process.env.AETHER_DISABLE_RG = '1'
    const hits = await grepSearch.run({ pattern: 'needle_two', cwd: '' }, { sessionId, agentMode: 'act' })
    expect(hits).toContain('created.txt')
  })

  it('grep_search rejects non-existent cwd with ENOENT instead of (no matches)', async () => {
    const grepSearch = getTool('grep_search')
    const missing = path.join(tmpDir, 'does-not-exist')
    await expect(
      grepSearch.run({ pattern: 'alpha', cwd: missing }, { agentMode: 'act' })
    ).rejects.toThrow(/ENOENT/i)
  })

  it('runToolWithTimeout does not retry ENOENT or permission errors, while classifyToolError preserves ENOTFOUND', async () => {
    const { classifyToolError } = require('../electron/llm/toolLoopUtils')
    expect(classifyToolError('getaddrinfo ENOTFOUND api.example.com').kind).not.toBe('env_missing_dependency')
    expect(classifyToolError('ENOENT: no such file or directory').kind).toBe('env_missing_dependency')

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

  it('preserves empty quoted arguments and maps missing commands to exit 127', async () => {
    const tool = getTool('run_command')
    // Empty quoted arg must stay in argv instead of being dropped
    const argOut = await tool.run(
      { command: 'node -e "console.log(JSON.stringify(process.argv.slice(1)))" "" ok', description: 'empty quoted arg', cwd: tmpDir },
      { agentMode: 'act' }
    )
    expect(argOut).toContain('["","ok"]')

    // Missing executable on both streaming and buffered paths reports [COMMAND NOT FOUND]
    const missStream = await tool.run(
      { command: 'definitely_nonexistent_aether_cmd_xyz --version', description: 'missing streaming', cwd: tmpDir },
      { agentMode: 'yolo', onStream: () => {} }
    )
    expect(missStream).toContain('[COMMAND NOT FOUND]')

    const missBuf = await tool.run(
      { command: 'definitely_nonexistent_aether_cmd_xyz --version', description: 'missing buffered', cwd: tmpDir },
      { agentMode: 'yolo' }
    )
    expect(missBuf).toContain('[COMMAND NOT FOUND]')
  })

  it('handles POSIX comments, ..notes folder glob, dash-named files, and colon filenames in grep_search', async () => {
    const tool = getTool('run_command')
    if (process.platform !== 'win32') {
      const commentOut = await tool.run(
        { command: 'echo ready # status_comment', description: 'posix comment', cwd: tmpDir },
        { agentMode: 'act' }
      )
      expect(commentOut).toContain('ready')
      expect(commentOut).not.toContain('status_comment')
    }

    const sessionId = 999901
    sandbox.setWorkspaceRootForSession(sessionId, tmpDir)
    const grepSearch = getTool('grep_search')

    // ..notes folder must not be mistaken for parent traversal '..'
    const dotNotesDir = path.join(tmpDir, '..notes')
    fs.mkdirSync(dotNotesDir, { recursive: true })
    const dotNotesFile = path.join(dotNotesDir, 'log.txt')
    fs.writeFileSync(dotNotesFile, 'needle_dotnotes\n', 'utf8')
    const dotHits = await grepSearch.run(
      { pattern: 'needle_dotnotes', cwd: dotNotesFile, glob: '..notes/*.txt' },
      { sessionId, agentMode: 'act' }
    )
    expect(dotHits).toContain('log.txt:1:')

    // File named '-' must not be treated as stdin by ripgrep
    const dashFile = path.join(tmpDir, 'sub', '-')
    fs.writeFileSync(dashFile, 'needle_dash\n', 'utf8')
    delete process.env.AETHER_DISABLE_RG
    const dashHits = await grepSearch.run({ pattern: 'needle_dash', cwd: dashFile }, { sessionId, agentMode: 'act' })
    expect(dashHits).toContain('-:1:')

    // Filename with colon must keep valid line number
    const colonFile = path.join(tmpDir, 'sub', 'build:debug.log')
    fs.writeFileSync(colonFile, 'header\nneedle_colon\n', 'utf8')
    const colonHits = await grepSearch.run({ pattern: 'needle_colon', cwd: colonFile }, { sessionId, agentMode: 'act' })
    expect(colonHits).toContain('build:debug.log:2:')
  })
})
