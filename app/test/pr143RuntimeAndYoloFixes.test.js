import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import Module from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const origLoad = Module._load

describe('PR #143 Runtime, Perf, Security & YOLO/Soft-CWD Fixes', () => {
  it('system.handler resolveImageBuffer streams bytes and aborts immediately when > MAX_IMAGE_BYTES', async () => {
    const fakeBodyChunks = [
      new Uint8Array(12 * 1024 * 1024),
      new Uint8Array(12 * 1024 * 1024), // exceeds 20MB MAX_IMAGE_BYTES on chunk 2
      new Uint8Array(12 * 1024 * 1024),
    ]
    let readCount = 0
    let canceled = false
    const origFetch = globalThis.fetch
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Map([['content-type', 'image/png']]),
      body: {
        getReader() {
          return {
            async read() {
              if (readCount >= fakeBodyChunks.length) return { done: true, value: undefined }
              return { done: false, value: fakeBodyChunks[readCount++] }
            },
            async cancel() { canceled = true },
          }
        },
      },
    })

    const handlers = {}
    const fakeIpcMain = { handle: (ch, fn) => { handlers[ch] = fn } }
    Module._load = function (req, ...args) {
      if (req === 'electron') {
        return {
          app: { getPath: () => os.tmpdir() },
          clipboard: { writeImage: () => {} },
          nativeImage: { createFromBuffer: () => ({ isEmpty: () => false }) },
          dialog: {},
        }
      }
      return origLoad.apply(this, [req, ...args])
    }
    try {
      delete require.cache[require.resolve('../electron/ipc/system.handler')]
      const { registerSystemHandlers } = require('../electron/ipc/system.handler')
      registerSystemHandlers(fakeIpcMain, null, () => null)
      const res = await handlers['system:clipboard-write-image'](null, 'https://example.com/huge.png')
      expect(res.ok).toBe(false)
      expect(res.error).toContain('too large')
      expect(canceled).toBe(true)
      expect(readCount).toBe(2) // stopped reading at chunk 2 without buffering chunk 3
    } finally {
      globalThis.fetch = origFetch
      Module._load = origLoad
    }
  })

  it('registry readFileSliced cleanly truncates single >64KB lines without dropping them', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-read-sliced-'))
    const bigFile = path.join(tmpDir, 'longline.txt')
    try {
      const longLine = 'A'.repeat(70 * 1024)
      fs.writeFileSync(bigFile, `first\n${longLine}\nthird\n`, 'utf-8')
      const { TOOLS } = require('../electron/tools/registry')
      const readTool = TOOLS.find(t => t.name === 'read_file')
      const out = readTool.run({ path: bigFile, offset: 2, limit: 1 }, { agentMode: 'act' })
      expect(out.length).toBeGreaterThan(60 * 1024)
      expect(out).toContain('AAAA')
      expect(out).toContain('truncated')
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('toolLoopCallbacks batches chat:tool-stream chunks at ~50ms and flushes before done', async () => {
    const { buildToolLoopCallbacks } = require('../electron/ipc/toolLoopCallbacks')
    const sent = []
    const callbacks = buildToolLoopCallbacks({
      db: {},
      send: (ch, payload) => sent.push({ ch, payload }),
      getWc: () => null,
      sessionId: 1,
      msgId: 10,
      controller: new AbortController(),
      source: 'user',
      allowRules: [],
      model: {},
    })

    callbacks.onStream({ type: 'stdout', text: 'first-' })
    callbacks.onStream({ type: 'stdout', text: 'second-' })
    callbacks.onStream({ type: 'stdout', text: 'third' })
    // Leading chunk sent immediately; subsequent two chunks coalesced until flush/done
    const preDone = sent.filter(s => s.ch === 'chat:tool-stream')
    expect(preDone.length).toBe(1)
    expect(preDone[0].payload.text).toBe('first-')

    callbacks.onStream({ type: 'done' })
    const allStream = sent.filter(s => s.ch === 'chat:tool-stream')
    expect(allStream.length).toBe(3)
    expect(allStream[1].payload.text).toBe('second-third')
    expect(allStream[1].payload.done).toBe(false)
    expect(allStream[2].payload.done).toBe(true)
  })

  it('fileScanner guards filesystem root and homedir against accidental massive scans', async () => {
    const { scanWorkspace, isGuardedRootDir } = require('../electron/context/fileScanner')
    expect(isGuardedRootDir(os.homedir())).toBe(true)
    expect(isGuardedRootDir(path.parse(os.tmpdir()).root)).toBe(true)
    expect(await scanWorkspace(os.homedir())).toEqual([])
    expect(await scanWorkspace(path.parse(os.tmpdir()).root)).toEqual([])
  })

  it('compaction force=true fallback keeps messages strictly within token budget', async () => {
    const compaction = require('../electron/llm/compaction')
    // Force summarizer failure by providing unreachable/invalid provider so fallback branch executes
    const origAdapter = require('../electron/llm/providerAdapter')
    const origComplete = origAdapter.completeChat
    origAdapter.completeChat = async () => { throw new Error('summarizer failed') }
    try {
      const longText = 'word '.repeat(600)
      const messages = [
        { role: 'system', content: 'sys' },
        { role: 'user', content: `decision: ${longText}` },
        { role: 'assistant', content: `error: ${longText}` },
        { role: 'user', content: `plan: ${longText}` },
        { role: 'assistant', content: `latest answer` },
        { role: 'user', content: `final question` },
      ]
      const budget = 400
      const res = await compaction.maybeCompact({
        provider: { name: 'mock', api_format: 'openai', base_url: 'http://fake' },
        model: { model_name: 'mock', context_window: budget },
        messages,
        budget,
        force: true,
      })
      if (res !== null) {
        const tokens = compaction.estimateMessagesTokens(res)
        expect(tokens).toBeLessThanOrEqual(budget)
      }
    } finally {
      origAdapter.completeChat = origComplete
    }
  })

  it('Soft-CWD allows writing to normal external user dirs in Act mode while blocking system dirs & sensitive files', async () => {
    delete require.cache[require.resolve('../electron/tools/sandbox')]
    delete require.cache[require.resolve('../electron/tools/registry')]
    const sb = require('../electron/tools/sandbox')
    const { TOOLS } = require('../electron/tools/registry')
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-softcwd-ws-'))
    const ext = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-softcwd-ext-'))
    sb.setWorkspaceRoot(ws)
    try {
      const writeFile = TOOLS.find(t => t.name === 'write_file')
      const extTarget = path.join(ext, 'note.txt')
      const okRes = await writeFile.run({ path: extTarget, content: 'soft-cwd' }, { agentMode: 'act' })
      expect(String(okRes)).toContain('wrote')
      expect(fs.readFileSync(extTarget, 'utf-8')).toBe('soft-cwd')

      const sensitiveTarget = path.join(ext, '.git', 'config')
      await expect(writeFile.run({ path: sensitiveTarget, content: 'x' }, { agentMode: 'act' })).rejects.toThrow()
      await expect(writeFile.run({ path: sensitiveTarget, content: 'x' }, { agentMode: 'act' })).rejects.toThrow(/敏感路径/)

      const sysPath = process.platform === 'win32' ? 'C:\\Windows\\System32\\bad.txt' : '/etc/passwd'
      await expect(writeFile.run({ path: sysPath, content: 'x' }, { agentMode: 'yolo' })).rejects.toThrow()
    } finally {
      sb.setWorkspaceRoot(null)
      fs.rmSync(ws, { recursive: true, force: true })
      fs.rmSync(ext, { recursive: true, force: true })
    }
  })

  it('chat:predict-next skips explicitly disabled providers (enabled: 0) while allowing omitted enabled', async () => {
    let completeCalls = 0
    const origAdapter = require('../electron/llm/providerAdapter')
    const origComplete = origAdapter.completeChat
    origAdapter.completeChat = async () => {
      completeCalls++
      return 'Suggested next prompt'
    }
    const ff = require('../electron/featureFlags')
    const origIsEnabled = ff.isEnabled
    ff.isEnabled = (_db, key) => key === 'composer.nextPromptPrediction'
    const origElectron = Module._load
    Module._load = function (req, ...args) {
      if (req === 'electron') return { ipcMain: { handle: () => {} }, app: { getPath: () => os.tmpdir() } }
      return origElectron.apply(this, [req, ...args])
    }
    try {
      delete require.cache[require.resolve('../electron/ipc/chat.handler')]
      const { registerChatHandlers } = require('../electron/ipc/chat.handler')
      const handlers = {}
      const fakeIpcMain = { handle: (ch, fn) => { handlers[ch] = fn }, on: () => {} }
      const makeDb = (prov) => ({
        getSetting: () => null,
        getMessagesForContext: () => [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }],
        getSession: () => ({ id: 1, config: null }),
        getPrimaryModel: () => ({ id: 10, provider_id: 5, model_name: 'gpt-4o' }),
        getModel: () => ({ id: 10, provider_id: 5, model_name: 'gpt-4o' }),
        getProvider: () => prov,
      })

      registerChatHandlers(fakeIpcMain, makeDb({ id: 5, name: 'Disabled', enabled: 0 }), () => null)
      const disabledRes = await handlers['chat:predict-next'](null, { sessionId: 1 })
      expect(disabledRes).toEqual({ suggestion: '', alternatives: [] })
      expect(completeCalls).toBe(0)

      registerChatHandlers(fakeIpcMain, makeDb({ id: 5, name: 'PartialMock' }), () => null)
      const partialRes = await handlers['chat:predict-next'](null, { sessionId: 1 })
      expect(partialRes.suggestion).toBe('Suggested next prompt')
      expect(completeCalls).toBe(1)
    } finally {
      origAdapter.completeChat = origComplete
      ff.isEnabled = origIsEnabled
      Module._load = origElectron
    }
  })
})
