import { describe, it, expect, beforeEach } from 'vitest'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)

function makeMockIpcMain() {
  const handlers = new Map()
  return {
    handle: (ch, fn) => handlers.set(ch, fn),
    on: () => {},
    invoke: (ch, ...args) => handlers.get(ch)(null, ...args),
    has: (ch) => handlers.has(ch),
  }
}

describe('PR-C: Visual Message Queue & toolLoop injection drain', () => {
  beforeEach(() => {
    delete require.cache[require.resolve('../electron/ipc/chat.handler')]
  })

  it('registers chat:queue:* handlers, persists reorder, emits on remove, supports attachment-only inject, and gates steer on active loop', async () => {
    const ipcMain = makeMockIpcMain()
    const pushed = []
    const db = {
      getSetting: () => null,
      getAuditLog: () => [],
      addAuditLog: () => {},
    }
    const wc = {
      isDestroyed: () => false,
      send: (ch, payload) => pushed.push({ ch, payload }),
    }
    const { registerChatHandlers, activeToolLoops } = require('../electron/ipc/chat.handler')
    const steering = require('../electron/llm/steering')
    steering.clearSession(55)

    registerChatHandlers(ipcMain, db, () => wc)

    const r1 = await ipcMain.invoke('chat:inject', {
      sessionId: 55,
      content: 'first',
      frozenConfig: { modelId: 10, agentMode: 'act', effortLevel: 'high', thinkingEnabled: true },
    })
    const r2 = await ipcMain.invoke('chat:inject', {
      sessionId: 55,
      content: '',
      attachments: [{ name: 'diff.patch', mime: 'text/plain', kind: 'text' }],
    })
    expect(r1.queued).toBe(true)
    expect(r2.queued).toBe(true)
    expect(r1.item.frozenConfig).toEqual({ modelId: 10, agentMode: 'act', effortLevel: 'high', thinkingEnabled: true })

    const reordered = await ipcMain.invoke('chat:queue:reorder', { sessionId: 55, fromIndex: 1, toIndex: 0 })
    expect(reordered.ok).toBe(true)
    const persistedList = await ipcMain.invoke('chat:queue:list', { sessionId: 55 })
    expect(persistedList.items.map((i) => i.id)).toEqual([r2.item.id, r1.item.id])

    const updated = await ipcMain.invoke('chat:queue:update', { sessionId: 55, id: r1.item.id, content: 'first-edited' })
    expect(updated.ok).toBe(true)
    expect(updated.items.find((i) => i.id === r1.item.id).content).toBe('first-edited')

    // Steer must fail closed when no tool loop is active
    const blockedSteer = await ipcMain.invoke('chat:queue:steer', { sessionId: 55, id: r2.item.id })
    expect(blockedSteer.ok).toBe(false)
    expect(blockedSteer.steered).toBe(false)
    expect(blockedSteer.items.map((i) => i.id)).toEqual([r2.item.id, r1.item.id])

    // Steer succeeds when tool loop is active
    activeToolLoops.add(55)
    try {
      const steered = await ipcMain.invoke('chat:queue:steer', { sessionId: 55, id: r2.item.id })
      expect(steered.ok).toBe(true)
      expect(steered.steered).toBe(true)
      expect(steered.items.map((i) => i.content)).toEqual(['first-edited'])
      expect(steering.getPendingInjections(55)).toEqual(['[Attachments: diff.patch]'])
    } finally {
      activeToolLoops.delete(55)
    }

    pushed.length = 0
    const removed = await ipcMain.invoke('chat:queue:remove', { sessionId: 55, id: r1.item.id })
    expect(removed.ok).toBe(true)
    expect(removed.items).toEqual([])
    expect(pushed.some((e) => e.ch === 'chat:queue:updated' && e.payload.sessionId === 55 && e.payload.items.length === 0)).toBe(true)
  })

  it('toolLoop.js drains, deduplicates, and persists caller-provided structured pendingInjections', async () => {
    const toolLoopModPath = require.resolve('../electron/llm/toolLoop')
    const providerAdapterPath = require.resolve('../electron/llm/providerAdapter')
    const origAdapter = require.cache[providerAdapterPath]
    const steering = require('../electron/llm/steering')
    steering.clearSession(77)
    steering.steer(77, 'Please focus on tests\n[Attachments: a.spec.ts]', 'high')
    const seenMessages = []
    const persistedMsgs = []
    require.cache[providerAdapterPath] = {
      id: providerAdapterPath,
      filename: providerAdapterPath,
      loaded: true,
      exports: {
        completeChatMessage: async ({ messages }) => {
          seenMessages.push(messages.map((m) => ({ role: m.role, content: m.content })))
          return { content: 'done', toolCalls: [] }
        },
        streamChat: async ({ messages }) => {
          seenMessages.push(messages.map((m) => ({ role: m.role, content: m.content })))
          return { content: 'done', toolCalls: [] }
        },
      },
    }
    delete require.cache[toolLoopModPath]
    try {
      const { runToolLoop } = require('../electron/llm/toolLoop')
      let queue = [{ id: 1, content: 'Please focus on tests', attachments: [{ name: 'a.spec.ts' }] }]
      let cleared = 0
      await runToolLoop({
        provider: { id: 1, api_url: 'http://localhost', api_format: 'openai', api_key: 'k' },
        model: { id: 1, model_name: 'test-model' },
        messages: [{ role: 'user', content: 'start' }],
        tools: false,
        sessionId: 77,
        db: { addMessage: (m) => persistedMsgs.push(m) },
        getPendingInjections: () => queue,
        clearPendingInjections: () => { cleared++; queue = [] },
      })
      expect(cleared).toBe(1)
      expect(queue).toEqual([])
      expect(persistedMsgs).toHaveLength(1)
      expect(persistedMsgs[0].content).toBe('Please focus on tests\n[Attachments: a.spec.ts]')
      const matches = (JSON.stringify(seenMessages).match(/Please focus on tests/g) || []).length
      expect(matches).toBe(1)
    } finally {
      delete require.cache[toolLoopModPath]
      if (origAdapter) require.cache[providerAdapterPath] = origAdapter
      else delete require.cache[providerAdapterPath]
    }
  })
})
