// ─── Terminal IPC Handler Unit Tests ─────────────────────────────────────────
// Covers Hermes 1.0 security & lifecycle invariants for terminal.handler.js:
//   1. Secret environment variable stripping before spawn
//   2. Bounded ring buffer (256 KB cap + multi-chunk eviction)
//   3. Concurrent terminal limit (max 8 running)
//   4. Symlink-resolved CWD validation (rejects /, /etc, sensitive dirs, symlinks to them)
//   5. Full spawn / data / write / exit / list / kill / cleanupAllTerminals lifecycle

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { EventEmitter } from 'events'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const {
  registerTerminalHandlers,
  cleanupAllTerminals,
  sanitizeEnv,
  createRingBuffer,
  appendRingBuffer,
  resolveSafeTerminalCwd,
  MAX_BUFFER_BYTES,
  MAX_CONCURRENT_TERMINALS,
} = require('../electron/ipc/terminal.handler')

function createMockIpc() {
  const handlers = new Map()
  return {
    handle(channel, fn) {
      handlers.set(channel, fn)
    },
    async invoke(channel, event, ...args) {
      const fn = handlers.get(channel)
      if (!fn) throw new Error(`No handler for ${channel}`)
      return await fn(event || {}, ...args)
    },
    has(channel) {
      return handlers.has(channel)
    },
  }
}

function createFakeProcess(pid = 1234) {
  const proc = new EventEmitter()
  proc.pid = pid
  proc.killed = false
  proc.exitCode = null
  proc.stdout = new EventEmitter()
  proc.stderr = new EventEmitter()
  proc.writes = []
  proc.stdin = {
    write(data) {
      proc.writes.push(String(data))
      return true
    },
  }
  proc.kill = (sig) => {
    proc.killed = true
    proc.killSignal = sig || 'SIGTERM'
    return true
  }
  return proc
}

describe('terminal.handler.js', () => {
  let tmpDir
  let workspaceDir
  let ipc
  let sentEvents
  let spawnedRecords
  let nextPid
  let mockDb

  beforeEach(() => {
    cleanupAllTerminals()
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-term-test-'))
    workspaceDir = path.join(tmpDir, 'workspace')
    fs.mkdirSync(workspaceDir, { recursive: true })

    ipc = createMockIpc()
    sentEvents = []
    spawnedRecords = []
    nextPid = 5000
    mockDb = {
      prepare() {
        return {
          get() {
            return { cwd: workspaceDir }
          },
        }
      },
    }

    const mockWebContents = {
      isDestroyed: () => false,
      send(channel, payload) {
        sentEvents.push({ channel, payload })
      },
    }

    registerTerminalHandlers(ipc, mockDb, () => mockWebContents, {
      env: {
        PATH: process.env.PATH || '/usr/bin',
        HOME: tmpDir,
        SAFE_VAR: 'keep-me',
        OPENAI_API_KEY: 'sk-secret-openai',
        ANTHROPIC_API_KEY: 'sk-ant-secret',
        GEMINI_API_KEY: 'gm-secret',
        DEEPSEEK_API_KEY: 'ds-secret',
        GH_TOKEN: 'ghp-secret',
        GITHUB_TOKEN: 'ghp-secret-2',
        AWS_SECRET_ACCESS_KEY: 'aws-secret',
        CUSTOM_API_KEY: 'strip-me',
        SERVICE_TOKEN: 'strip-me',
        DB_PASSWORD: 'strip-me',
        APP_SECRET: 'strip-me',
        SSH_PRIVATE_KEY: 'strip-me',
      },
      spawn(cmd, args, options) {
        const proc = createFakeProcess(nextPid++)
        spawnedRecords.push({ cmd, args, options, proc })
        return proc
      },
    })
  })

  afterEach(() => {
    cleanupAllTerminals()
    try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch {}
  })

  it('strips secret environment variables matching Hermes 1.0 rules', () => {
    const clean = sanitizeEnv({
      PATH: '/usr/bin',
      NODE_ENV: 'test',
      OPENAI_API_KEY: 'x',
      ANTHROPIC_API_KEY: 'x',
      GEMINI_API_KEY: 'x',
      DEEPSEEK_API_KEY: 'x',
      GH_TOKEN: 'x',
      GITHUB_TOKEN: 'x',
      AWS_SECRET_ACCESS_KEY: 'x',
      MY_CUSTOM_API_KEY: 'x',
      AUTH_TOKEN: 'x',
      WEBHOOK_SECRET: 'x',
      PG_PASSWORD: 'x',
      TLS_PRIVATE_KEY: 'x',
      PUBLIC_APP_NAME: 'Aether',
    })

    expect(clean.PATH).toBe('/usr/bin')
    expect(clean.NODE_ENV).toBe('test')
    expect(clean.PUBLIC_APP_NAME).toBe('Aether')
    expect(clean.OPENAI_API_KEY).toBeUndefined()
    expect(clean.ANTHROPIC_API_KEY).toBeUndefined()
    expect(clean.GEMINI_API_KEY).toBeUndefined()
    expect(clean.DEEPSEEK_API_KEY).toBeUndefined()
    expect(clean.GH_TOKEN).toBeUndefined()
    expect(clean.GITHUB_TOKEN).toBeUndefined()
    expect(clean.AWS_SECRET_ACCESS_KEY).toBeUndefined()
    expect(clean.MY_CUSTOM_API_KEY).toBeUndefined()
    expect(clean.AUTH_TOKEN).toBeUndefined()
    expect(clean.WEBHOOK_SECRET).toBeUndefined()
    expect(clean.PG_PASSWORD).toBeUndefined()
    expect(clean.TLS_PRIVATE_KEY).toBeUndefined()
  })

  it('caps ring buffer strictly at maxBytes (256 KB default)', () => {
    expect(MAX_BUFFER_BYTES).toBe(256 * 1024)
    const ring = createRingBuffer(100)
    ring.append('a'.repeat(60))
    ring.append('b'.repeat(60))
    expect(ring.getByteLength()).toBe(100)
    expect(ring.getText()).toBe('a'.repeat(40) + 'b'.repeat(60))

    ring.append('c'.repeat(250))
    expect(ring.getByteLength()).toBe(100)
    expect(ring.getText()).toBe('c'.repeat(100))

    const capped = appendRingBuffer('x'.repeat(200), 'y'.repeat(100), 120)
    expect(Buffer.byteLength(capped, 'utf8')).toBe(120)
    expect(capped).toBe('x'.repeat(20) + 'y'.repeat(100))
  })

  it('validates CWD safely and rejects dangerous roots or symlink escapes', () => {
    const valid = resolveSafeTerminalCwd(mockDb, { cwd: workspaceDir })
    expect(valid.ok).toBe(true)
    expect(valid.cwd).toBe(fs.realpathSync(workspaceDir))

    const fromSession = resolveSafeTerminalCwd(mockDb, { sessionId: 42 })
    expect(fromSession.ok).toBe(true)
    expect(fromSession.cwd).toBe(fs.realpathSync(workspaceDir))

    const rootDir = process.platform === 'win32' ? 'C:\\' : '/'
    expect(resolveSafeTerminalCwd(mockDb, { cwd: rootDir }).ok).toBe(false)

    if (process.platform !== 'win32') {
      expect(resolveSafeTerminalCwd(mockDb, { cwd: '/etc' }).ok).toBe(false)
      const linkPath = path.join(tmpDir, 'etc-link')
      fs.symlinkSync('/etc', linkPath)
      const escaped = resolveSafeTerminalCwd(mockDb, { cwd: linkPath })
      expect(escaped.ok).toBe(false)
      expect(escaped.error).toBe('restricted_cwd')
    }

    expect(resolveSafeTerminalCwd(mockDb, { cwd: path.join(tmpDir, 'missing-dir') }).ok).toBe(false)
  })

  it('handles spawn, stripped env, data streaming, write, exit, list, kill, and cleanup lifecycle', async () => {
    const res = await ipc.invoke('terminal:spawn', {}, { sessionId: 7, cwd: workspaceDir })
    expect(res.ok).toBe(true)
    expect(res.id).toMatch(/^term_/)
    expect(res.status).toBe('running')
    expect(res.cwd).toBe(fs.realpathSync(workspaceDir))

    // Verify secrets were stripped from child spawn env
    const childEnv = spawnedRecords[0].options.env
    expect(childEnv.SAFE_VAR).toBe('keep-me')
    expect(childEnv.OPENAI_API_KEY).toBeUndefined()
    expect(childEnv.CUSTOM_API_KEY).toBeUndefined()
    expect(childEnv.GH_TOKEN).toBeUndefined()
    expect(childEnv.DB_PASSWORD).toBeUndefined()

    // Reuse existing running terminal when requested
    const reused = await ipc.invoke('terminal:spawn', {}, { sessionId: 7, reuse: true })
    expect(reused.ok).toBe(true)
    expect(reused.id).toBe(res.id)
    expect(reused.reused).toBe(true)
    expect(spawnedRecords).toHaveLength(1)

    // Write stdin
    const wr = await ipc.invoke('terminal:write', {}, { id: res.id, data: 'echo hi\n' })
    expect(wr.ok).toBe(true)
    expect(spawnedRecords[0].proc.writes).toEqual(['echo hi\n'])

    // Reject oversized write (> 64 KB)
    const big = await ipc.invoke('terminal:write', {}, { id: res.id, data: 'a'.repeat(64 * 1024 + 1) })
    expect(big.ok).toBe(false)
    expect(big.error).toBe('write_too_large')
    expect(spawnedRecords[0].proc.writes).toEqual(['echo hi\n'])

    // Emit stdout/stderr chunks
    spawnedRecords[0].proc.stdout.emit('data', Buffer.from('hi\n'))
    spawnedRecords[0].proc.stderr.emit('data', 'warn\n')
    expect(sentEvents).toEqual([
      { channel: 'terminal:data', payload: { id: res.id, chunk: 'hi\n', stream: 'stdout' } },
      { channel: 'terminal:data', payload: { id: res.id, chunk: 'warn\n', stream: 'stderr' } },
    ])

    // List preserves buffered output
    const listed = await ipc.invoke('terminal:list', {}, { sessionId: 7 })
    expect(listed).toHaveLength(1)
    expect(listed[0].buffer).toBe('hi\nwarn\n')

    // Process exit emits terminal:exit and blocks further writes
    spawnedRecords[0].proc.emit('close', 0, null)
    expect(sentEvents[2]).toEqual({
      channel: 'terminal:exit',
      payload: { id: res.id, code: 0, signal: null },
    })
    const wrAfterExit = await ipc.invoke('terminal:write', {}, { id: res.id, data: 'ls\n' })
    expect(wrAfterExit.ok).toBe(false)
    expect(wrAfterExit.error).toBe('terminal_exited')

    // Kill removes terminal record
    const killed = await ipc.invoke('terminal:kill', {}, { id: res.id })
    expect(killed.ok).toBe(true)
    expect(await ipc.invoke('terminal:list', {}, {})).toEqual([])
  })

  it('enforces max concurrent terminal limit (8) and cleans up all running processes', async () => {
    expect(MAX_CONCURRENT_TERMINALS).toBe(8)
    const ids = []
    for (let i = 0; i < MAX_CONCURRENT_TERMINALS; i++) {
      const r = await ipc.invoke('terminal:spawn', {}, { sessionId: i + 1, cwd: workspaceDir })
      expect(r.ok).toBe(true)
      ids.push(r.id)
    }

    const overflow = await ipc.invoke('terminal:spawn', {}, { sessionId: 99, cwd: workspaceDir })
    expect(overflow.ok).toBe(false)
    expect(overflow.error).toBe('max_terminals_reached')

    // Killing one frees a slot
    expect((await ipc.invoke('terminal:kill', {}, { id: ids[0] })).ok).toBe(true)
    expect(spawnedRecords[0].proc.killed).toBe(true)

    const replacement = await ipc.invoke('terminal:spawn', {}, { sessionId: 99, cwd: workspaceDir })
    expect(replacement.ok).toBe(true)

    cleanupAllTerminals()
    for (const rec of spawnedRecords) {
      expect(rec.proc.killed).toBe(true)
    }
    expect(await ipc.invoke('terminal:list', {}, {})).toEqual([])
  })
})
