import { describe, expect, it, afterAll } from 'vitest'
import Module from 'node:module'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

describe('toolLoop message adjacency invariant (DeepSeek/OpenAI HTTP 400 guard)', () => {
  const origLoad = Module._load

  afterAll(() => {
    Module._load = origLoad
  })

  it('never inserts loop-guard or semantic-loop system warnings between assistant(tool_calls) and its role:tool results', async () => {
    const capturedCalls: any[][] = []
    let turn = 0

    Module._load = function (request: string, parent: any, ...rest: any[]) {
      if (request === './providerAdapter' || request.endsWith('/providerAdapter')) {
        return {
          completeChatMessage: async ({ messages }: any) => {
            capturedCalls.push(messages.map((m: any) => ({ ...m })))
            turn++
            // Turns 1..4 emit identical tool calls with identical results to trigger
            // both loopGuard 'warn' and semanticLoopDetector 'warn' inside a single run.
            if (turn <= 4) {
              return {
                role: 'assistant',
                content: 'Checking the same command again to verify status.',
                tool_calls: [
                  {
                    id: `call_a_${turn}`,
                    type: 'function',
                    function: { name: 'mock_echo', arguments: JSON.stringify({ msg: 'same' }) },
                  },
                  {
                    id: `call_b_${turn}`,
                    type: 'function',
                    function: { name: 'mock_echo', arguments: JSON.stringify({ msg: 'same' }) },
                  },
                ],
                usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
              }
            }
            return {
              role: 'assistant',
              content: 'Done.',
              usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
            }
          },
          normalizeUsage: (u: any) => u,
        }
      }
      if (request === '../tools/registry' || request.endsWith('/tools/registry')) {
        const real = origLoad.apply(this, [request, parent, ...rest])
        const mockEcho = {
          name: 'mock_echo',
          description: 'Echo helper for unit test',
          parameters: { type: 'object', properties: { msg: { type: 'string' } } },
          risk: 'safe',
          execute: async () => 'identical-output',
        }
        return {
          ...real,
          getMergedTools: () => [...(real.getMergedTools?.() || []), mockEcho],
          getMergedTool: (name: string) => (name === 'mock_echo' ? mockEcho : real.getMergedTool?.(name)),
        }
      }
      return origLoad.apply(this, [request, parent, ...rest])
    }

    const toolLoopPath = require.resolve('../electron/llm/toolLoop')
    delete require.cache[toolLoopPath]
    const { runToolLoop } = require(toolLoopPath)

    await runToolLoop({
      provider: { id: 'mock', api_format: 'openai' },
      model: { model_name: 'deepseek-flash' },
      messages: [{ role: 'user', content: 'run test' }],
      tools: true,
      maxIterations: 6,
      sessionId: 99001,
    })

    expect(capturedCalls.length).toBeGreaterThanOrEqual(2)

    // Verify strict adjacency on every single outbound LLM request:
    // After any assistant message with tool_calls, the very next N messages MUST be
    // role:'tool' responding to each tool_call_id — zero interleaved system/user msgs.
    for (const msgs of capturedCalls) {
      for (let i = 0; i < msgs.length; i++) {
        const m = msgs[i]
        if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
          const expectedIds = new Set(m.tool_calls.map((tc: any) => tc.id))
          const foundIds = new Set<string>()
          for (let j = 1; j <= expectedIds.size; j++) {
            const next = msgs[i + j]
            expect(next, `Missing tool response #${j} right after assistant(tool_calls)`).toBeDefined()
            expect(next.role, `Expected role:'tool' immediately after assistant(tool_calls), got '${next.role}'`).toBe('tool')
            foundIds.add(next.tool_call_id)
          }
          expect(foundIds).toEqual(expectedIds)
        }
      }
    }
  }, 15000)
})
