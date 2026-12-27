// Lightweight local word & bigram completion engine inspired by oh-my-pi's
// `word-completion.ts`. Zero network calls, instant synchronous lookup.

export interface WordCorpus {
  words: Map<string, number>
  bigrams: Map<string, Map<string, number>>
}

const BASE_VOCAB = [
  'TypeScript', 'JavaScript', 'Electron', 'React', 'Tailwind', 'Vitest', 'SQLite',
  'better-sqlite3', 'refactor', 'architecture', 'benchmark', 'subagent', 'compaction',
  'checkpoint', 'regression', 'performance', 'animation', 'component', 'middleware',
  'verification', 'screenshot', 'popover', 'diff',
  '重构', '优化', '排查', '单元测试', '侧边栏', '工作区', '子代理', '提示词', '快捷键', '上下文', '性能', '动效', '组件', '回归测试',
]

const RE_LATIN_WORD = /[A-Za-z_][A-Za-z0-9_.-]{2,48}/g
const RE_HEX_HASH = /^[0-9a-f]{7,}$/i
const RE_URL = /https?:\/\/[^\s)]+/gi
const RE_CJK_PHRASE = /[\u4e00-\u9fa5]{2,8}/g

function bumpWord(words: Map<string, number>, word: string, weight: number) {
  const clean = word.replace(/[.,;:!?]+$/, '')
  if (clean.length < 3) return
  if (RE_HEX_HASH.test(clean)) return
  if (/^\d+$/.test(clean)) return
  words.set(clean, (words.get(clean) || 0) + weight)
}

function bumpCjk(words: Map<string, number>, phrase: string, weight: number) {
  if (phrase.length < 2) return
  words.set(phrase, (words.get(phrase) || 0) + weight)
}

function bumpBigram(bigrams: Map<string, Map<string, number>>, prev: string, next: string, weight: number) {
  const p = prev.toLowerCase()
  if (!p || !next) return
  let inner = bigrams.get(p)
  if (!inner) {
    inner = new Map()
    bigrams.set(p, inner)
  }
  inner.set(next, (inner.get(next) || 0) + weight)
}

function indexText(
  corpus: WordCorpus,
  raw: string,
  wordWeight: number,
  includeCjkAndBigrams: boolean
) {
  const text = raw.slice(0, 4000).replace(RE_URL, ' ')
  const latinTokens: string[] = []
  let m: RegExpExecArray | null
  RE_LATIN_WORD.lastIndex = 0
  while ((m = RE_LATIN_WORD.exec(text)) !== null) {
    const clean = m[0].replace(/[.,;:!?]+$/, '')
    if (clean.length < 3 || RE_HEX_HASH.test(clean) || /^\d+$/.test(clean)) continue
    bumpWord(corpus.words, clean, wordWeight)
    latinTokens.push(clean)
  }
  if (includeCjkAndBigrams) {
    for (let i = 0; i < latinTokens.length - 1; i++) {
      bumpBigram(corpus.bigrams, latinTokens[i], latinTokens[i + 1], 1)
    }
    RE_CJK_PHRASE.lastIndex = 0
    while ((m = RE_CJK_PHRASE.exec(text)) !== null) {
      bumpCjk(corpus.words, m[0], wordWeight)
    }
  }
}

export function buildWordCorpus(
  messages: ReadonlyArray<{ role?: string; content?: string | null }>,
  promptHistory: readonly string[]
): WordCorpus {
  const corpus: WordCorpus = {
    words: new Map(),
    bigrams: new Map(),
  }

  for (const w of BASE_VOCAB) {
    if (/[\u4e00-\u9fa5]/.test(w)) {
      bumpCjk(corpus.words, w, 1)
    } else {
      bumpWord(corpus.words, w, 1)
    }
  }

  const recent = messages.slice(-40)
  for (const msg of recent) {
    const content = msg?.content
    if (typeof content !== 'string' || !content) continue
    if (msg.role === 'user') {
      indexText(corpus, content, 4, true)
    } else if (msg.role === 'assistant') {
      indexText(corpus, content, 2, false)
    }
  }

  for (const prompt of promptHistory) {
    if (typeof prompt === 'string' && prompt && !prompt.trimStart().startsWith('/')) {
      indexText(corpus, prompt, 5, true)
    }
  }

  return corpus
}

/**
 * Suggest a trailing word/phrase or next-word bigram completion for `beforeCursor`.
 * Returns `null` on slash lines, URLs, paths, or `@`/`#`/`!` reference tokens.
 */
export function completeTrailingWord(
  beforeCursor: string,
  corpus: WordCorpus
): { suffix: string; word: string } | null {
  if (!beforeCursor) return null
  const lastLine = beforeCursor.split(/\r?\n/).pop() || ''
  if (!lastLine || lastLine.trimStart().startsWith('/')) return null

  // Skip URLs, paths, and active @/#/! reference tokens.
  if (/https?:\/\/[^\s]*$/i.test(lastLine)) return null
  if (/[@#!][^\s]*$/.test(lastLine)) return null

  // Case 3: right after a single space following a known word -> bigram next-word suggestion.
  const afterSpaceMatch = /([A-Za-z_][A-Za-z0-9_.-]{1,48}) $/.exec(lastLine)
  if (afterSpaceMatch) {
    const prevWord = afterSpaceMatch[1]
    if (/[\\/]/.test(prevWord)) return null
    const nextMap = corpus.bigrams.get(prevWord.toLowerCase())
    if (!nextMap) return null
    let bestWord = ''
    let bestCount = 0
    for (const [candidate, count] of nextMap) {
      if (count >= 2 && count > bestCount) {
        bestCount = count
        bestWord = candidate
      }
    }
    return bestWord ? { suffix: bestWord, word: bestWord } : null
  }

  // Case 1: trailing Latin/identifier token >= 2 chars (ignore path segments containing / or \).
  const latinMatch = /(?:^|\s)([A-Za-z_][A-Za-z0-9_.-]*)$/.exec(lastLine)
  if (latinMatch) {
    const prefix = latinMatch[1]
    if (prefix.length < 2 || /[\\/]/.test(prefix)) return null
    const lowerPrefix = prefix.toLowerCase()
    const prevMatch = /([A-Za-z_][A-Za-z0-9_.-]{1,48})\s+[A-Za-z_][A-Za-z0-9_.-]*$/.exec(lastLine)
    const bigramBoostMap = prevMatch ? corpus.bigrams.get(prevMatch[1].toLowerCase()) : undefined

    let bestWord = ''
    let bestScore = -1
    for (const [candidate, baseScore] of corpus.words) {
      if (candidate.length <= prefix.length) continue
      if (!candidate.toLowerCase().startsWith(lowerPrefix)) continue
      const boost = bigramBoostMap ? (bigramBoostMap.get(candidate) || 0) * 6 : 0
      const score = baseScore + boost
      if (score > bestScore || (score === bestScore && candidate.length < bestWord.length)) {
        bestScore = score
        bestWord = candidate
      }
    }
    if (bestWord) {
      return { suffix: bestWord.slice(prefix.length), word: bestWord }
    }
    return null
  }

  // Case 2: trailing CJK token >= 2 chars.
  const cjkMatch = /([\u4e00-\u9fa5]{2,})$/.exec(lastLine)
  if (cjkMatch) {
    const prefix = cjkMatch[1]
    let bestWord = ''
    let bestScore = -1
    for (const [candidate, score] of corpus.words) {
      if (candidate.length <= prefix.length) continue
      if (!candidate.startsWith(prefix)) continue
      if (score > bestScore || (score === bestScore && candidate.length < bestWord.length)) {
        bestScore = score
        bestWord = candidate
      }
    }
    if (bestWord) {
      return { suffix: bestWord.slice(prefix.length), word: bestWord }
    }
  }

  return null
}
