import { describe, it, expect, beforeEach } from 'vitest'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)

describe('audit bug fixes — tool calling, cancel lease release, and memory', () => {
  it('toolArgs allows empty string for required string params, validates union arrays and anyOf', () => {
    const { validateToolArgs } = require('../electron/llm/toolArgs')
    const editSchema = {
      type: 'object',
      properties: {
        path: { type: 'string', minLength: 1 },
        old_string: { type: 'string' },
        new_string: { type: 'string' },
        providerId: { type: ['string', 'number'] },
        items: { anyOf: [{ type: 'string' }, { type: 'object' }] },
      },
      required: ['path', 'old_string', 'new_string'],
    }
    expect(validateToolArgs({ path: 'a.js', old_string: 'foo', new_string: '' }, editSchema)).toEqual({ ok: true })
    expect(validateToolArgs({ path: '', old_string: 'foo', new_string: '' }, editSchema).ok).toBe(false)
    expect(validateToolArgs({ path: 'a.js', old_string: 'foo' }, editSchema).ok).toBe(false)
    expect(validateToolArgs({ path: 'a.js', old_string: 'x', new_string: '', providerId: 42 }, editSchema).ok).toBe(true)
    expect(validateToolArgs({ path: 'a.js', old_string: 'x', new_string: '', providerId: true }, editSchema).ok).toBe(false)
    expect(validateToolArgs({ path: 'a.js', old_string: 'x', new_string: '', items: { a: 1 } }, editSchema).ok).toBe(true)
    expect(validateToolArgs({ path: 'a.js', old_string: 'x', new_string: '', items: 123 }, editSchema).ok).toBe(false)
  })

  it('responsesAdapter converts tools and assistant tool_calls to Responses API wire format and parses SSE without space', async () => {
    const origFetch = globalThis.fetch
    let capturedBody = null
    globalThis.fetch = async (_url, init) => {
      capturedBody = JSON.parse(init.body)
      return new Response(JSON.stringify({
        output: [
          { type: 'message', content: [{ type: 'output_text', text: 'Calling tool.' }] },
          { type: 'function_call', call_id: 'call_1', name: 'read_file', arguments: '{"path":"a.js"}' },
        ],
        usage: { input_tokens: 10, output_tokens: 5 },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    try {
      const adapter = require('../electron/llm/responsesAdapter')
      const res = await adapter.completeChatMessage({
        provider: { api_url: 'https://example.test/v1', api_key: 'k' },
        model: { model_name: 'gpt-test' },
        messages: [
          { role: 'user', content: 'hi' },
          { role: 'assistant', content: '', tool_calls: [{ id: 'c0', type: 'function', function: { name: 'glob_files', arguments: '{"pattern":"*.js"}' } }] },
          { role: 'tool', tool_call_id: 'c0', content: '["a.js"]' },
        ],
        options: {
          tools: [{ type: 'function', function: { name: 'read_file', description: 'read', parameters: { type: 'object' } } }],
        },
      })
      expect(capturedBody.tools[0]).toEqual({ type: 'function', name: 'read_file', description: 'read', parameters: { type: 'object' }, strict: false })
      const fcItem = capturedBody.input.find((i) => i.type === 'function_call')
      expect(fcItem).toEqual({ type: 'function_call', call_id: 'c0', name: 'glob_files', arguments: '{"pattern":"*.js"}' })
      expect(res.tool_calls[0].function.name).toBe('read_file')
      expect(res.content).toBe('Calling tool.')
    } finally {
      globalThis.fetch = origFetch
    }
  })

  it('openaiAdapter parses SSE data: without space and rejects HTTP 200 JSON error body', async () => {
    const origFetch = globalThis.fetch
    const adapter = require('../electron/llm/openaiAdapter')
    try {
      globalThis.fetch = async () => new Response(
        'data:{"choices":[{"delta":{"tool_calls":[{"id":"t1","function":{"name":"read_file","arguments":"{\\"path\\":\\"a\\"}"}}]}}]}\n' +
        'data:{"choices":[{"delta":{"tool_calls":[{"id":"t2","function":{"name":"grep","arguments":"{\\"q\\":\\"b\\"}"}}]}}]}\n' +
        'data:[DONE]\n',
        { status: 200, headers: { 'content-type': 'text/event-stream' } }
      )
      const res = await adapter.completeChatMessage({
        provider: { api_url: 'https://example.test/v1', api_key: 'k' },
        model: { model_name: 'gpt-test' },
        messages: [{ role: 'user', content: 'go' }],
      })
      expect(res.tool_calls).toHaveLength(2)
      expect(res.tool_calls[0].function.name).toBe('read_file')
      expect(res.tool_calls[1].function.name).toBe('grep')

      globalThis.fetch = async () => new Response(
        JSON.stringify({ error: { message: 'rate limit exploded', code: 429 } }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
      await expect(adapter.completeChatMessage({
        provider: { api_url: 'https://example.test/v1', api_key: 'k' },
        model: { model_name: 'gpt-test' },
        messages: [{ role: 'user', content: 'go' }],
      })).rejects.toThrow(/rate limit exploded/)
    } finally {
      globalThis.fetch = origFetch
    }
  })

  it('anthropicAdapter captures stop_reason, parses data: without space, preserves closed truncated JSON, and drops unclosed EOF blocks', async () => {
    const origFetch = globalThis.fetch
    const adapter = require('../electron/llm/anthropicAdapter')
    try {
      globalThis.fetch = async () => new Response(
        'data:{"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"tu_1","name":"write_file"}}\n' +
        'data:{"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"x.js"}}\n' +
        'data:{"type":"content_block_stop","index":0}\n' +
        'data:{"type":"message_delta","delta":{"stop_reason":"max_tokens"},"usage":{"output_tokens":50}}\n',
        { status: 200, headers: { 'content-type': 'text/event-stream' } }
      )
      const res = await adapter.completeChatMessage({
        provider: { api_url: 'https://example.test/v1', api_key: 'k' },
        model: { model_name: 'claude-test' },
        messages: [{ role: 'user', content: 'write' }],
      })
      expect(res.stop_reason).toBe('max_tokens')
      expect(res.tool_calls).toHaveLength(1)
      expect(res.tool_calls[0].function.arguments).toBe('{"path":"x.js')

      // Unclosed tool_use block truncated mid-stream at EOF must be dropped
      globalThis.fetch = async () => new Response(
        'data:{"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"tu_eof","name":"write_file"}}\n' +
        'data:{"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"x.js"}}\n',
        { status: 200, headers: { 'content-type': 'text/event-stream' } }
      )
      const eofRes = await adapter.completeChatMessage({
        provider: { api_url: 'https://example.test/v1', api_key: 'k' },
        model: { model_name: 'claude-test' },
        messages: [{ role: 'user', content: 'write' }],
      })
      expect(eofRes.tool_calls ?? []).toEqual([])
    } finally {
      globalThis.fetch = origFetch
    }
  })

  it('subagentSupervisor cancel settles record, releases fileOwnership leases, and wakes waiting parent', async () => {
    const supervisor = require('../electron/llm/subagentSupervisor')
    const fileOwnership = require('../electron/llm/fileOwnership')
    const rootId = 'test-cancel-root-1'
    fileOwnership.clearRootLeases(rootId)
    supervisor.activeSubagents.set('parent-c1', {
      subagentId: 'parent-c1',
      parentSessionId: rootId,
      rootSessionId: rootId,
      childSessionId: 'child-sess-parent-c1',
      status: 'waiting',
      abortController: new AbortController(),
      steeringQueue: [],
      completedMessages: [],
      liveBuffer: { appendToolEvent() {}, snapshot() { return { text: '', tools: [] } } },
    })
    supervisor.activeSubagents.set('worker-c1', {
      subagentId: 'worker-c1',
      parentSessionId: 'child-sess-parent-c1',
      parentSubagentId: 'parent-c1',
      rootSessionId: rootId,
      childSessionId: 'child-sess-worker-c1',
      status: 'running',
      abortController: new AbortController(),
      steeringQueue: [],
      completedMessages: [],
      liveBuffer: { appendToolEvent() {}, snapshot() { return { text: '', tools: [] } } },
    })
    const claimed = fileOwnership.claimLeases(rootId, 'worker-c1', ['src/foo.ts'])
    expect(claimed.ok).toBe(true)

    const out = await supervisor.controlSubagent({ subagentId: 'worker-c1', action: 'cancel', callerSessionId: rootId })
    expect(out.ok).toBe(true)
    expect(fileOwnership.listLeases(rootId)).toHaveLength(0)
    expect(supervisor.activeSubagents.get('parent-c1').status).toBe('completed')

    supervisor.activeSubagents.delete('worker-c1')
    supervisor.activeSubagents.delete('parent-c1')
    fileOwnership.clearRootLeases(rootId)
  })
})
