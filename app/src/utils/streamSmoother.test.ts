import { describe, expect, it } from 'vitest'
import {
  createStreamSmootherState,
  segmentFadeWords,
  splitSettledTail,
  stepStreamSmoother,
} from './streamSmoother'

describe('streamSmoother', () => {
  it('buffers tiny early chunks briefly then starts smoothly', () => {
    const st = createStreamSmootherState()
    expect(stepStreamSmoother(st, 'Hi', 0, true)).toBe(0)
    expect(stepStreamSmoother(st, 'Hi', 60, true)).toBe(0)
    // After 180ms max wait, releases once upstream goes quiet
    const released = stepStreamSmoother(st, 'Hi', 200, true)
    expect(released).toBeGreaterThanOrEqual(1)
  })

  it('smoothly catches up under bursty chunks without dumping instantly', () => {
    const st = createStreamSmootherState()
    const payload = '这是一段突发到达的流式回复文本，用于验证平滑吐字器不会一帧全部瞬跳出来。'.repeat(3)
    const first = stepStreamSmoother(st, payload, 0, true)
    expect(first).toBeGreaterThan(0)
    expect(first).toBeLessThan(payload.length)

    let prev = first
    for (let t = 16; t <= 480; t += 16) {
      const next = stepStreamSmoother(st, payload, t, true)
      expect(next).toBeGreaterThanOrEqual(prev)
      prev = next
    }
    expect(prev).toBeGreaterThan(first)
  })

  it('flushes immediately when streaming ends', () => {
    const st = createStreamSmootherState()
    const payload = 'Final response content'
    stepStreamSmoother(st, payload, 0, true)
    expect(stepStreamSmoother(st, payload, 20, false)).toBe(payload.length)
  })

  it('resets cleanly when target text shrinks', () => {
    const st = createStreamSmootherState()
    const longText = 'Alpha beta gamma delta epsilon zeta'
    stepStreamSmoother(st, longText, 0, false)
    expect(st.displayedLen).toBe(longText.length)
    expect(stepStreamSmoother(st, 'New', 50, true)).toBe(3)
    expect(st.displayedLen).toBe(3)
  })

  it('never splits UTF-16 emoji surrogate pairs', () => {
    const st = createStreamSmootherState()
    const text = 'Hi 🚀🔥✨ world done'
    let now = 0
    for (let i = 0; i < 40; i += 1) {
      now += 24
      const len = stepStreamSmoother(st, text, now, true)
      if (len > 0 && len < text.length) {
        const prev = text.charCodeAt(len - 1)
        expect(prev >= 0xd800 && prev <= 0xdbff).toBe(false)
      }
    }
  })

  it('segmentFadeWords preserves immutable character offsets for EN and ZH text', () => {
    const prefix = '你好 world'
    const extended = '你好 world，测试'
    const seg1 = segmentFadeWords(prefix, 10)
    const seg2 = segmentFadeWords(extended, 10)
    expect(seg1.length).toBeGreaterThan(0)
    expect(seg1[0].start).toBe(10)
    expect(seg1[0].fade).toBe(true)
    expect(seg2[0].start).toBe(seg1[0].start)
    expect(seg2[0].value).toBe(seg1[0].value)
    const ws = seg1.find((s) => /^\s+$/.test(s.value))
    expect(ws?.fade).toBe(false)
  })

  it('splitSettledTail keeps tail bounded and respects floorOffset', () => {
    const text = 'word '.repeat(120)
    const split = splitSettledTail(text, 120, 50)
    expect(split.settled + split.tail).toBe(text)
    expect(split.tailOffset).toBe(split.settled.length)
    expect(split.tailOffset).toBeGreaterThanOrEqual(50)
    expect(split.tail.length).toBeLessThanOrEqual(190)

    const preMounted = splitSettledTail('short text', 240, 10)
    expect(preMounted.settled).toBe('short text')
    expect(preMounted.tail).toBe('')
    expect(preMounted.tailOffset).toBe(10)
  })
})
