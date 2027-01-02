import { useState, useMemo, useEffect, useCallback, useRef, useSyncExternalStore, type RefObject } from 'react'
import type { Message } from '@/types'
import type { SlashCommand } from '../slashCommands'
import type { CodeMirrorComposerHandle } from './CodeMirrorComposer'
import {
  computeGhostCompletion,
  extractRecentUserPrompts,
  canRequestIdlePrediction,
  cyclePredictionIndex,
  normalizePredictionAlternatives,
  resolveEffectiveGhostSuffix,
  takeNextGhostWord,
  type ActiveReferenceSuggestion,
  type SlashArgCandidate,
} from '@/utils/ghostCompletion'
import {
  getCombinedPromptHistory,
  getPromptHistoryVersion,
  subscribePromptHistory,
} from '@/utils/composerHistory'
import { buildWordCorpus } from '@/utils/wordCompletion'

interface UseComposerGhostParams {
  input: string
  setInput: (val: string) => void
  setRefCursor: (pos: number) => void
  showSlash: boolean
  setShowSlash: (v: boolean) => void
  slashQuery: string
  setSlashQuery: (q: string) => void
  slashCommands: SlashCommand[]
  messages: Message[]
  editorRef: RefObject<CodeMirrorComposerHandle | null>
  currentSessionId: number | null
  activeModelId: number | null
  isStreaming: boolean
  isArenaRunning: boolean
  nextPromptEnabled: boolean
}

export function useComposerGhost({
  input,
  setInput,
  setRefCursor,
  showSlash,
  setShowSlash,
  slashQuery,
  setSlashQuery,
  slashCommands,
  messages,
  editorRef,
  currentSessionId,
  activeModelId,
  isStreaming,
  isArenaRunning,
  nextPromptEnabled,
}: UseComposerGhostParams) {
  const [slashIndex, setSlashIndex] = useState(0)
  const [argIndex, setArgIndex] = useState(0)
  const [activeRefSuggestion, setActiveRefSuggestion] = useState<ActiveReferenceSuggestion | null>(null)
  const [isComposing, setIsComposing] = useState(false)
  const [ghostDismissed, setGhostDismissed] = useState(false)
  const [selection, setSelection] = useState<{ start: number; end: number }>({ start: 0, end: 0 })
  const [idleAlternatives, setIdleAlternatives] = useState<string[]>([])
  const [idleAltIndex, setIdleAltIndex] = useState(0)
  const [predictionAnchor, setPredictionAnchor] = useState<string | null>(null)
  const predSeqRef = useRef(0)
  const lastPredictedAnchorRef = useRef<string | null>(null)
  const liveStateRef = useRef({ input, currentSessionId, isStreaming, isArenaRunning, nextPromptEnabled })
  liveStateRef.current = { input, currentSessionId, isStreaming, isArenaRunning, nextPromptEnabled }

  const slashResults = useMemo(() => {
    if (!showSlash) return []
    const q = slashQuery.trim().toLowerCase()
    if (!q) {
      const catRank: Record<string, number> = { agent: 0, dev: 1, session: 2 }
      return slashCommands
        .slice()
        .sort((a, b) => (catRank[a.category] ?? 9) - (catRank[b.category] ?? 9))
    }
    return slashCommands
      .map((cmd) => {
        const haystack = `${cmd.id} ${cmd.name} ${cmd.description}`.toLowerCase()
        const score = cmd.id.toLowerCase().startsWith(q) ? 0 : cmd.name.toLowerCase().startsWith(q) ? 1 : haystack.includes(q) ? 2 : 3
        return { cmd, score }
      })
      .filter((item) => item.score < 3)
      .sort((a, b) => a.score - b.score || a.cmd.id.localeCompare(b.cmd.id))
      .map((item) => item.cmd)
  }, [showSlash, slashQuery, slashCommands])

  useEffect(() => { setSlashIndex(0) }, [slashQuery, showSlash])
  useEffect(() => {
    if (slashIndex >= slashResults.length) setSlashIndex(Math.max(0, slashResults.length - 1))
  }, [slashIndex, slashResults.length])

  const historyVersion = useSyncExternalStore(
    subscribePromptHistory,
    getPromptHistoryVersion,
    getPromptHistoryVersion
  )

  const recentUserPrompts = useMemo(() => {
    const sessionMsgs = extractRecentUserPrompts(messages)
    const combined = getCombinedPromptHistory(currentSessionId)
    const seen = new Set<string>()
    const out: string[] = []
    for (const p of [...sessionMsgs, ...combined]) {
      if (!p || seen.has(p)) continue
      seen.add(p)
      out.push(p)
    }
    return out
  }, [messages, currentSessionId, historyVersion])

  const wordCorpus = useMemo(
    () => buildWordCorpus(messages, recentUserPrompts),
    [messages, recentUserPrompts]
  )

  const clampedStart = Math.min(selection.start, input.length)
  const clampedEnd = Math.min(selection.end, input.length)

  const ghost = useMemo(
    () =>
      computeGhostCompletion({
        input,
        cursorPos: clampedStart,
        selectionEnd: clampedEnd,
        isComposing,
        dismissed: ghostDismissed,
        slashCommands,
        slashResults,
        slashSelectedIndex: showSlash ? slashIndex : argIndex,
        activeReference: activeRefSuggestion,
        recentUserPrompts,
        wordCorpus,
      }),
    [input, clampedStart, clampedEnd, isComposing, ghostDismissed, slashCommands, slashResults, showSlash, slashIndex, argIndex, activeRefSuggestion, recentUserPrompts, wordCorpus]
  )

  const slashArgCandidates = ghost.slashArgCandidates
  useEffect(() => { setArgIndex(0) }, [ghost.activeSlashCommandId])
  useEffect(() => {
    if (argIndex >= slashArgCandidates.length) setArgIndex(Math.max(0, slashArgCandidates.length - 1))
  }, [argIndex, slashArgCandidates.length])

  // Stage 2 idle next-prompt prediction (feature-flagged, guarded by req seq + live session/input)
  useEffect(() => {
    if (input !== '' || isStreaming || isArenaRunning || !nextPromptEnabled) {
      // Keep the text: it is only shown when the live anchor matches, so a
      // session switch hides it and returning to the chat restores it.
      predSeqRef.current += 1
      return
    }
    const gate = canRequestIdlePrediction({
      enabled: nextPromptEnabled,
      input,
      isStreaming,
      isArenaRunning,
      sessionId: currentSessionId,
      modelId: activeModelId,
      messages,
    })
    if (!gate.ok || !gate.anchorKey || lastPredictedAnchorRef.current === gate.anchorKey) {
      return
    }
    const seq = ++predSeqRef.current
    const reqSid = currentSessionId!
    const anchorKey = gate.anchorKey
    const timer = setTimeout(async () => {
      try {
        const res = await window.electronAPI?.chat?.predictNextPrompt?.(reqSid, activeModelId) as { suggestion?: string; alternatives?: string[] } | undefined
        const live = liveStateRef.current
        if (
          predSeqRef.current !== seq ||
          live.currentSessionId !== reqSid ||
          live.input !== '' ||
          live.isStreaming ||
          live.isArenaRunning ||
          !live.nextPromptEnabled
        ) {
          return
        }
        lastPredictedAnchorRef.current = anchorKey
        setPredictionAnchor(anchorKey)
        setIdleAlternatives(normalizePredictionAlternatives(res))
        setIdleAltIndex(0)
        setGhostDismissed(false)
      } catch {
        // Silent fallback on prediction failure
      }
    }, 600)
    return () => clearTimeout(timer)
  }, [nextPromptEnabled, input, isStreaming, isArenaRunning, currentSessionId, activeModelId, messages])

  const cursorAtEnd = input === '' || (clampedStart === input.length && clampedEnd === input.length)
  const turnAnchor = canRequestIdlePrediction({
    enabled: nextPromptEnabled,
    input: '',
    isStreaming,
    isArenaRunning,
    sessionId: currentSessionId,
    modelId: activeModelId,
    messages,
  }).anchorKey
  const anchorMatches = Boolean(predictionAnchor && predictionAnchor === turnAnchor)
  const safeAltIndex = idleAlternatives.length > 0 ? Math.min(Math.max(0, idleAltIndex), idleAlternatives.length - 1) : 0
  const activeIdlePrediction = anchorMatches && idleAlternatives.length > 0 ? idleAlternatives[safeAltIndex] : ''
  const effectiveGhostSuffix = resolveEffectiveGhostSuffix({
    input,
    deterministicGhost: ghost.ghostSuffix,
    // A prediction belongs to the anchor it was generated for.
    idlePrediction: activeIdlePrediction,
    isComposing,
    dismissed: ghostDismissed,
    cursorAtEnd,
  })
  const isIdlePrediction = Boolean(effectiveGhostSuffix && input === '' && activeIdlePrediction)

  const applyComposerText = useCallback((next: string, cursorAt?: number) => {
    const pos = cursorAt ?? next.length
    setInput(next)
    setRefCursor(pos)
    setSelection({ start: pos, end: pos })
    setGhostDismissed(false)
    const lastLine = next.slice(0, pos).split('\n').pop() || ''
    const cmdMatch = /^\/([^\s]*)$/.exec(lastLine)
    if (cmdMatch) { setShowSlash(true); setSlashQuery(cmdMatch[1]) }
    else { setShowSlash(false); setSlashQuery('') }
    requestAnimationFrame(() => {
      const ed = editorRef.current
      if (ed) { ed.focus(); ed.setSelection(pos) }
    })
  }, [setInput, setRefCursor, setShowSlash, setSlashQuery, editorRef])

  const syncSelection = useCallback((start: number, end = start) => {
    setRefCursor(start)
    setSelection((prev) => (prev.start === start && prev.end === end ? prev : { start, end }))
  }, [setRefCursor])

  const handleSlashSelect = useCallback((cmd: SlashCommand) => {
    if (cmd.requiresArg || cmd.argOptions?.length || (!cmd.action && !cmd.prompt)) {
      const lines = input.split('\n')
      lines[lines.length - 1] = `/${cmd.id} `
      applyComposerText(lines.join('\n'))
      return
    }
    if (cmd.action) {
      setShowSlash(false)
      setSlashQuery('')
      applyComposerText('')
      try {
        Promise.resolve(cmd.action()).catch((err) => {
          console.warn('[slash] action failed:', err)
        })
      } catch (err) {
        console.warn('[slash] action failed:', err)
      }
      return
    }
    const lines = input.split('\n')
    lines[lines.length - 1] = cmd.prompt || `/${cmd.id}`
    applyComposerText(lines.join('\n'))
  }, [input, applyComposerText, setShowSlash, setSlashQuery])

  const handleSelectSlashArg = useCallback((cand: SlashArgCandidate) => {
    const lines = input.split('\n')
    lines[lines.length - 1] = `${cand.prefix}${cand.value}${cand.commandId === 'role' ? ' ' : ''}`
    applyComposerText(lines.join('\n'))
  }, [input, applyComposerText])

  const dismissGhost = useCallback(() => {
    setIdleAlternatives([])
    setIdleAltIndex(0)
    setGhostDismissed(true)
  }, [])

  const cyclePrediction = useCallback((delta: 1 | -1 = 1) => {
    setIdleAltIndex((i) => cyclePredictionIndex(i, idleAlternatives.length, delta))
  }, [idleAlternatives.length])

  const acceptGhost = useCallback(() => {
    if (!effectiveGhostSuffix) return
    if (ghost.source === 'slash-cmd') {
      const selected = slashResults[slashIndex] || slashResults[0]
      if (selected) {
        const needsSpace = Boolean(selected.requiresArg || selected.argOptions?.length)
        const lines = input.split('\n')
        lines[lines.length - 1] = needsSpace ? `/${selected.id} ` : `/${selected.id}`
        applyComposerText(lines.join('\n'))
        return
      }
    }
    const extraSpace = ghost.source === 'slash-arg' && ghost.activeSlashCommandId === 'role' ? ' ' : ''
    setIdleAlternatives([])
    setIdleAltIndex(0)
    applyComposerText(input + effectiveGhostSuffix + extraSpace)
  }, [effectiveGhostSuffix, ghost, slashResults, slashIndex, input, applyComposerText])

  const handleCompletionKeyDown = useCallback((e: KeyboardEvent): boolean => {
    if (showSlash && slashResults.length > 0) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setSlashIndex((i) => (i + 1) % slashResults.length); return true }
      if (e.key === 'ArrowUp') { e.preventDefault(); setSlashIndex((i) => (i - 1 + slashResults.length) % slashResults.length); return true }
      if (e.key === 'Tab') {
        e.preventDefault()
        const selected = slashResults[slashIndex] || slashResults[0]
        if (selected) {
          const needsSpace = Boolean(selected.requiresArg || selected.argOptions?.length || selected.paramHint)
          const lines = input.split('\n')
          lines[lines.length - 1] = needsSpace ? `/${selected.id} ` : `/${selected.id}`
          applyComposerText(lines.join('\n'))
        }
        return true
      }
      if (e.key === 'Enter') { e.preventDefault(); handleSlashSelect(slashResults[slashIndex] || slashResults[0]); return true }
      if (e.key === 'Escape') { e.preventDefault(); setShowSlash(false); setGhostDismissed(true); return true }
    }
    if (slashArgCandidates.length > 0 && !ghostDismissed) {
      const selectedArg = slashArgCandidates[argIndex] || slashArgCandidates[0]
      if (e.key === 'ArrowDown') { e.preventDefault(); setArgIndex((i) => (i + 1) % slashArgCandidates.length); return true }
      if (e.key === 'ArrowUp') { e.preventDefault(); setArgIndex((i) => (i - 1 + slashArgCandidates.length) % slashArgCandidates.length); return true }
      if (e.key === 'Tab' && selectedArg) { e.preventDefault(); handleSelectSlashArg(selectedArg); return true }
      if (e.key === 'Enter' && selectedArg) {
        const lastLine = input.split('\n').pop() || ''
        const typedArg = lastLine.slice(selectedArg.prefix.length).trim().toLowerCase()
        if (typedArg !== selectedArg.value.toLowerCase()) { e.preventDefault(); handleSelectSlashArg(selectedArg); return true }
      }
      if (e.key === 'Escape') { setGhostDismissed(true); return true }
    }
    if (effectiveGhostSuffix) {
      if (e.key === 'Tab') { e.preventDefault(); acceptGhost(); return true }
      if (e.key === 'ArrowRight' && cursorAtEnd && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        if (e.altKey) {
          const chunk = takeNextGhostWord(effectiveGhostSuffix)
          if (chunk) {
            e.preventDefault()
            applyComposerText(input + chunk)
            return true
          }
        } else {
          e.preventDefault()
          acceptGhost()
          return true
        }
      }
      if (isIdlePrediction) {
        if (e.altKey && !e.ctrlKey && !e.metaKey && e.key === ']' && idleAlternatives.length > 1) {
          e.preventDefault()
          cyclePrediction(1)
          return true
        }
        if (e.altKey && !e.ctrlKey && !e.metaKey && e.key === '[' && idleAlternatives.length > 1) {
          e.preventDefault()
          cyclePrediction(-1)
          return true
        }
      }
      if (e.key === 'Escape') { e.preventDefault(); dismissGhost(); return true }
    }
    return false
  }, [showSlash, slashResults, slashIndex, input, cursorAtEnd, applyComposerText, handleSlashSelect, setShowSlash, slashArgCandidates, ghostDismissed, argIndex, handleSelectSlashArg, effectiveGhostSuffix, isIdlePrediction, idleAlternatives.length, cyclePrediction, acceptGhost, dismissGhost])

  return {
    slashIndex, setSlashIndex, slashResults,
    argIndex, setArgIndex, slashArgCandidates,
    isComposing, setIsComposing,
    ghostDismissed, setGhostDismissed,
    setActiveRefSuggestion,
    ghostSuffix: effectiveGhostSuffix,
    isIdlePrediction,
    predictionCount: anchorMatches ? idleAlternatives.length : 0,
    predictionIndex: safeAltIndex,
    cyclePrediction,
    acceptGhost,
    dismissGhost,
    applyComposerText, syncSelection,
    handleSlashSelect, handleSelectSlashArg,
    handleCompletionKeyDown,
  }
}
