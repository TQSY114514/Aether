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

  it('registers chat:queue:* handlers and supports list/reorder/update/remove/steer with structured entries', async () => {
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
    const { registerChatHandlers } = require('../electron/ipc/chat.handler')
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
      content: 'second',
      attachments: [{ name: 'diff.patch', mime: 'text/plain', kind: 'text' }],
    })
    expect(r1.queued).toBe(true)
    expect(r2.queued).toBe(true)
    expect(r1.item.frozenConfig).toEqual({ modelId: 10, agentMode: 'act', effortLevel: 'high', thinkingEnabled: true })

    let list = await ipcMain.invoke('chat:queue:list', { sessionId: 55 })
    expect(list.items.map((i) => i.content)).toEqual(['first', 'second'])

    const reordered = await ipcMain.invoke('chat:queue:reorder', { sessionId: 55, fromIndex: 1, toIndex: 0 })
    expect(reordered.ok).toBe(true)
    expect(reordered.items.map((i) => i.content)).toEqual(['second', 'first'])

    const updated = await ipcMain.invoke('chat:queue:update', { sessionId: 55, id: r1.item.id, content: 'first-edited' })
    expect(updated.ok).toBe(true)
    expect(updated.items.find((i) => i.id === r1.item.id).content).toBe('first-edited')

    const steered = await ipcMain.invoke('chat:queue:steer', { sessionId: 55, id: r2.item.id })
    expect(steered.ok).toBe(true)
    expect(steered.steered).toBe(true)
    expect(steered.items.map((i) => i.content)).toEqual(['first-edited'])
    expect(steering.getPendingInjections(55)).toEqual(['second\n[Attachments: diff.patch]'])

    const removed = await ipcMain.invoke('chat:queue:remove', { sessionId: 55, id: r1.item.id })
    expect(removed.ok).toBe(true)
    expect(removed.items).toEqual([])
    expect(pushed.some((e) => e.ch === 'chat:queue:updated' && e.payload.sessionId === 55)).toBe(true)
  })

  it('toolLoop.js drains caller-provided getPendingInjections and clearPendingInjections for structured entries', async () => {
    const toolLoopModPath = require.resolve('../electron/llm/toolLoop')
    const providerAdapterPath = require.resolve('../electron/llm/providerAdapter')
    const origAdapter = require.cache[providerAdapterPath]
    const seenMessages = []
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
        getPendingInjections: () => queue,
        clearPendingInjections: () => { cleared++; queue = [] },
      })
      expect(cleared).toBe(1)
      expect(queue).toEqual([])
      const flat = JSON.stringify(seenMessages)
      expect(flat).toContain('Please focus on tests')
      expect(flat).toContain('a.spec.ts')
    } finally {
      delete require.cache[toolLoopModPath]
      if (origAdapter) require.cache[providerAdapterPath] = origAdapter
      else delete require.cache[providerAdapterPath]
    }
  })
})
