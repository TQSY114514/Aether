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

const RE_LATIN_WORD = /^[A-Za-z_][A-Za-z0-9_.-]{2,}$/
const RE_HEX_HASH = /^[0-9a-f]{7,}$/i
const RE_URL = /https?:\/\/[^\s)]+/gi
const RE_CJK_PHRASE = /[\u4e00-\u9fa5]{2,8}/g
const MAX_IDENT_LEN = 128

function bumpWord(words: Map<string, number>, word: string, weight: number) {
  const clean = word.replace(/[.,;:!?]+$/, '')
  if (clean.length < 3 || clean.length > MAX_IDENT_LEN) return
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
  const text = raw.slice(0, 4000).replace(RE_URL, ' | ')
  // Split into lines so bigrams never join across newlines; keep punctuation tokens
  // attached as boundaries so bigrams only pair directly adjacent words separated by spaces.
  const lines = text.split(/\r?\n/)
  for (const line of lines) {
    const rawTokens = line.split(/[ \t]+/).filter(Boolean)
    let prevLatin: string | null = null
    for (const rawTok of rawTokens) {
      const hasTrailingPunct = /[.,;:!?)]$/.test(rawTok)
      const hasLeadingPunct = /^[(["'`]/.test(rawTok)
      const stripped = rawTok.replace(/^[(["'`]+/, '').replace(/[.,;:!?)"'`]+$/, '')
      const isValidLatin =
        stripped.length >= 3 &&
        stripped.length <= MAX_IDENT_LEN &&
        RE_LATIN_WORD.test(stripped) &&
        !RE_HEX_HASH.test(stripped) &&
        !/^\d+$/.test(stripped)

      if (isValidLatin) {
        bumpWord(corpus.words, stripped, wordWeight)
        if (includeCjkAndBigrams && prevLatin && !hasLeadingPunct) {
          bumpBigram(corpus.bigrams, prevLatin, stripped, 1)
        }
        prevLatin = hasTrailingPunct ? null : stripped
      } else {
        // Still learn identifiers wrapped in punctuation (e.g., parseWidget(), [widgetName]),
        // compact calls (result=parseWidget(), parseWidget($item)), and CJK-adjacent names
        // (调用parseWidget()), while skipping env/secret assignments and not stripping $ / accented prefixes.
        const isSecretAssign =
          /^[A-Z][A-Z0-9_]{2,}[=:]/.test(rawTok) ||
          /^[A-Za-z0-9_.-]*(?:token|secret|key|password|passwd|auth|bearer|cookie|credential)[A-Za-z0-9_.-]*[=:]/i.test(rawTok)
        if (!isSecretAssign) {
          const embedded = rawTok.match(/(?<![A-Za-z0-9_$\u00C0-\u024F])[A-Za-z_][A-Za-z0-9_.-]{2,}/g)
          if (embedded) {
            for (const id of embedded) {
              bumpWord(corpus.words, id, wordWeight)
            }
          }
        }
        prevLatin = null
      }
    }
  }
  if (includeCjkAndBigrams) {
    let m: RegExpExecArray | null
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

  const indexedUserTexts = new Set<string>()
  const recent = messages.slice(-40)
  for (const msg of recent) {
    const content = msg?.content
    if (typeof content !== 'string' || !content) continue
    if (msg.role === 'user') {
      indexedUserTexts.add(content.trim())
      indexText(corpus, content, 4, true)
    } else if (msg.role === 'assistant') {
      indexText(corpus, content, 2, false)
    }
  }

  for (const prompt of promptHistory) {
    if (typeof prompt !== 'string' || !prompt || prompt.trimStart().startsWith('/')) continue
    const norm = prompt.trim()
    if (!norm || indexedUserTexts.has(norm)) continue
    indexedUserTexts.add(norm)
    indexText(corpus, prompt, 5, true)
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

  // Case 3: right after a single space following a standalone word -> bigram next-word suggestion.
  // Require start-of-line or whitespace before the word so paths (src/run), URLs, and @run never trigger.
  const afterSpaceMatch = /(?:^|\s)([A-Za-z_][A-Za-z0-9_.-]{1,127}) $/.exec(lastLine)
  if (afterSpaceMatch) {
    const prevWord = afterSpaceMatch[1]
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
    const prevMatch = /(?:^|\s)([A-Za-z_][A-Za-z0-9_.-]{1,127})\s+[A-Za-z_][A-Za-z0-9_.-]*$/.exec(lastLine)
    const bigramBoostMap = prevMatch ? corpus.bigrams.get(prevMatch[1].toLowerCase()) : undefined

    let bestWord = ''
    let bestScore = -1
    for (const [candidate, baseScore] of corpus.words) {
      if (candidate.length <= prefix.length) continue
      // Preserve exact capitalization on mixed-case identifiers so accepting never yields mismatched casing.
      const isMixedCase = candidate !== candidate.toLowerCase()
      const matches = isMixedCase
        ? candidate.startsWith(prefix)
        : candidate.toLowerCase().startsWith(lowerPrefix)
      if (!matches) continue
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
