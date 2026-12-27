// Pure streaming text smoother & stable word-level segmentation helpers
// inspired by yetone/alma postmortem/129-chat-streaming-fade.md.

export const INITIAL_BUFFER_MIN_CHARS = 3
export const INITIAL_BUFFER_MAX_CHARS = 8
export const INITIAL_BUFFER_MAX_WAIT_MS = 180
export const MIN_CPS = 28
export const MAX_CPS = 420
const MAX_FRAME_DT_S = 0.1
const MAX_LINK_LOOKAHEAD_CHARS = 120

export interface StreamSmootherState {
  displayedLen: number
  lastTargetLen: number
  lastTargetAtMs: number
  firstTargetAtMs: number
  lastStepAtMs: number
  arrivalCps: number
  charAccum: number
  started: boolean
}

export interface StreamSmootherOptions {
  alignMarkdownLinks?: boolean
}

export function createStreamSmootherState(): StreamSmootherState {
  return {
    displayedLen: 0,
    lastTargetLen: 0,
    lastTargetAtMs: -1,
    firstTargetAtMs: -1,
    lastStepAtMs: -1,
    arrivalCps: MIN_CPS * 1.6,
    charAccum: 0,
    started: false,
  }
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v
}

function alignSurrogateBoundary(text: string, idx: number): number {
  if (idx <= 0 || idx >= text.length) return idx
  const prev = text.charCodeAt(idx - 1)
  const curr = text.charCodeAt(idx)
  // Avoid splitting a UTF-16 surrogate pair (e.g., emoji).
  if (prev >= 0xd800 && prev <= 0xdbff && curr >= 0xdc00 && curr <= 0xdfff) {
    return idx + 1 <= text.length ? idx + 1 : idx - 1
  }
  return idx
}

function alignStreamingMarkdownLinkEnd(text: string, cur: number, end: number): number {
  if (end <= cur || end >= text.length) return end
  // Look back up to 120 chars for an unclosed markdown link `[label](url`
  // and avoid cutting inside it when the closing `)` is already buffered.
  const searchStart = Math.max(0, end - MAX_LINK_LOOKAHEAD_CHARS)
  const slice = text.slice(searchStart, end)
  const openBracket = slice.lastIndexOf('[')
  if (openBracket === -1) return end
  const absOpen = searchStart + openBracket
  const afterOpen = text.slice(absOpen, end)
  if (!afterOpen.includes('\n')) {
    const closeInSlice = afterOpen.indexOf(')')
    const hasLinkSyntax = afterOpen.includes('](')
    const cutBetweenBracketAndParen = afterOpen.endsWith(']') && text.charAt(end) === '('
    if (
      (hasLinkSyntax && closeInSlice === -1) ||
      cutBetweenBracketAndParen ||
      (!afterOpen.includes(']') && absOpen >= cur - 2)
    ) {
      const limit = Math.min(text.length, absOpen + MAX_LINK_LOOKAHEAD_CHARS)
      const closeParen = text.indexOf(')', end)
      if (closeParen !== -1 && closeParen < limit && !text.slice(end, closeParen).includes('\n')) {
        return absOpen > cur ? absOpen : closeParen + 1
      }
    }
  }
  return end
}

/**
 * Advance the smoother state by one animation frame and return the new displayed length.
 */
export function stepStreamSmoother(
  state: StreamSmootherState,
  targetText: string,
  nowMs: number,
  isStreaming: boolean,
  opts?: StreamSmootherOptions
): number {
  const total = targetText.length

  if (!isStreaming) {
    state.displayedLen = total
    state.lastTargetLen = total
    state.lastTargetAtMs = nowMs
    state.lastStepAtMs = nowMs
    state.charAccum = 0
    state.started = total > 0
    return total
  }

  if (total === 0) {
    state.displayedLen = 0
    state.lastTargetLen = 0
    state.lastTargetAtMs = -1
    state.firstTargetAtMs = -1
    state.lastStepAtMs = -1
    state.charAccum = 0
    state.started = false
    return 0
  }

  // Target shrunk (e.g., reset/regenerate/session switch): snap cleanly.
  if (total < state.displayedLen || total < state.lastTargetLen) {
    state.displayedLen = total
    state.lastTargetLen = total
    state.lastTargetAtMs = nowMs
    state.firstTargetAtMs = nowMs
    state.lastStepAtMs = nowMs
    state.charAccum = 0
    state.started = true
    return total
  }

  if (state.firstTargetAtMs < 0) {
    state.firstTargetAtMs = nowMs
  }

  if (total > state.lastTargetLen) {
    const added = total - state.lastTargetLen
    const targetDtS = state.lastTargetAtMs >= 0
      ? clamp((nowMs - state.lastTargetAtMs) / 1000, 0.016, 1.5)
      : 0.1
    const instantCps = clamp(added / targetDtS, MIN_CPS * 0.5, MAX_CPS)
    state.arrivalCps = state.arrivalCps * 0.65 + instantCps * 0.35
    state.lastTargetLen = total
    state.lastTargetAtMs = nowMs
  }

  const backlog = total - state.displayedLen
  if (backlog <= 0) {
    state.lastStepAtMs = nowMs
    return state.displayedLen
  }

  // Brief initial buffer (3-8 chars or 180ms) so early chunks start smoothly.
  if (!state.started) {
    const waitedMs = nowMs - state.firstTargetAtMs
    const ready = backlog >= INITIAL_BUFFER_MAX_CHARS ||
      (backlog >= INITIAL_BUFFER_MIN_CHARS && waitedMs >= INITIAL_BUFFER_MAX_WAIT_MS * 0.4) ||
      waitedMs >= INITIAL_BUFFER_MAX_WAIT_MS
    if (!ready) {
      state.lastStepAtMs = nowMs
      return 0
    }
    state.started = true
  }

  const dtS = state.lastStepAtMs >= 0
    ? clamp((nowMs - state.lastStepAtMs) / 1000, 0, MAX_FRAME_DT_S)
    : 1 / 60
  state.lastStepAtMs = nowMs

  const targetLag = Math.min(20, clamp(Math.round(state.arrivalCps * 0.1), 2, 20))
  const backlogPressure = targetLag > 0 ? backlog / targetLag : 1
  const pressure = clamp(backlogPressure * 0.72, 0.85, 4)
  const burstCps = backlog > 400 ? Math.max(MAX_CPS, Math.ceil(backlog / 0.3)) : 0
  const cps = Math.max(burstCps, clamp(state.arrivalCps * pressure, MIN_CPS, MAX_CPS))

  // Allow draining down to 0 when the upstream stream has been quiet for > 180ms
  // so short responses never get stranded slightly behind targetText.
  const quietMs = nowMs - state.lastTargetAtMs
  const effectiveLag = quietMs > INITIAL_BUFFER_MAX_WAIT_MS ? 0 : targetLag
  const maxReveal = Math.max(0, total - effectiveLag - state.displayedLen)

  state.charAccum += cps * dtS
  const stepChars = Math.min(Math.floor(state.charAccum), backlog, maxReveal)
  if (stepChars < 1) {
    return state.displayedLen
  }

  let nextEnd = alignSurrogateBoundary(targetText, state.displayedLen + stepChars)
  if (opts?.alignMarkdownLinks) {
    nextEnd = alignStreamingMarkdownLinkEnd(targetText, state.displayedLen, nextEnd)
    nextEnd = alignSurrogateBoundary(targetText, nextEnd)
  }

  const advanced = Math.max(0, nextEnd - state.displayedLen)
  if (advanced > 0) {
    state.charAccum = Math.max(0, state.charAccum - advanced)
    state.displayedLen = Math.min(total, nextEnd)
  }
  return state.displayedLen
}

export interface FadeWordSegment {
  start: number
  value: string
  fade: boolean
}

type WordSegmenter = { segment(input: string): Iterable<{ segment: string; index: number }> }
const SegmenterCtor = (Intl as unknown as {
  Segmenter?: new (locale: string, opts: { granularity: 'word' }) => WordSegmenter
}).Segmenter
const wordSegmenter: WordSegmenter | null = SegmenterCtor
  ? new SegmenterCtor('zh', { granularity: 'word' })
  : null

const WHITESPACE_RE = /^\s+$/

/**
 * Segment text into stable word/CJK-phrase tokens tagged with immutable character
 * offsets so existing React nodes keep their keys and never replay fade-in.
 */
export function segmentFadeWords(text: string, baseOffset = 0): FadeWordSegment[] {
  if (!text) return []
  const out: FadeWordSegment[] = []
  if (wordSegmenter) {
    for (const seg of wordSegmenter.segment(text)) {
      if (!seg.segment) continue
      out.push({
        start: baseOffset + seg.index,
        value: seg.segment,
        fade: !WHITESPACE_RE.test(seg.segment),
      })
    }
    return out
  }
  let offset = 0
  for (const part of text.split(/(\s+)/)) {
    if (!part) continue
    out.push({
      start: baseOffset + offset,
      value: part,
      fade: !WHITESPACE_RE.test(part),
    })
    offset += part.length
  }
  return out
}

/**
 * Split streaming text into a plain settled prefix and a bounded active tail
 * so animated DOM spans remain O(1) while preserving stable character offsets.
 */
export function splitSettledTail(
  text: string,
  minTailChars = 240,
  floorOffset = 0
): { settled: string; tail: string; tailOffset: number } {
  if (!text) return { settled: '', tail: '', tailOffset: 0 }
  const safeFloor = alignSurrogateBoundary(text, Math.max(0, Math.min(floorOffset, text.length)))
  const targetCut = text.length - Math.max(0, minTailChars)
  if (targetCut <= safeFloor) {
    return {
      settled: text.slice(0, safeFloor),
      tail: text.slice(safeFloor),
      tailOffset: safeFloor,
    }
  }
  // Prefer snapping backward to a newline or whitespace boundary for clean text layout.
  let cut = targetCut
  const searchFloor = Math.max(safeFloor, targetCut - 64)
  for (let i = targetCut; i >= searchFloor; i -= 1) {
    const ch = text.charAt(i)
    if (ch === '\n' || ch === ' ' || ch === '\t') {
      cut = i + 1
      break
    }
  }
  cut = alignSurrogateBoundary(text, Math.max(safeFloor, cut))
  return {
    settled: text.slice(0, cut),
    tail: text.slice(cut),
    tailOffset: cut,
  }
}
