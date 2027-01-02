import { useState, useMemo, useRef, useEffect, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { m } from 'motion/react'
import { SPRING_SNAPPY } from '@/utils/motion'
import { useStore } from '@/store'
import { cn } from '@/lib/utils'
import InputReference from '@/components/chat/InputReference'
import { Send, Square, Paperclip, Zap, Leaf, MessageSquareDashed, ListPlus, Folder, FolderOpen, ExternalLink, ChevronRight } from 'lucide-react'
import QueueDock from './QueueDock'
import QuestionDialog from './QuestionDialog'
import { t } from '@/utils/i18n'
import { showConfirm } from '@/components/ui/feedback'
import { TEXT_EXTS, MAX_ATTACHMENT_BYTES, PASTE_COLLAPSE_LINES, PASTE_COLLAPSE_CHARS } from '@/utils/constants'
import { estimateTextTokens } from '@/utils/tokenEstimate'
import SessionUsageRollbackBadge from './input/SessionUsageRollbackBadge'
import { useShallow } from 'zustand/react/shallow'
import { useFeatureFlag } from '@/utils/featureFlags'

import { DEFAULT_COMMANDS, executeTypedSlashCommand, type SlashCommand, type AgentMode } from './slashCommands'
import { composePromptWithSnippets } from '@/utils/exportMarkdown'
import type { QueuedMessageItem, EffortLevel } from '@/store/types'
import ModelSelector from './input/ModelSelector'
import PersonaSelector from './input/PersonaSelector'
import EffortControl from './input/EffortControl'
import AgentModeSelector from './input/AgentModeSelector'
import StreamingStatusBar from './input/StreamingStatusBar'
import SlashCommandMenu from './input/SlashCommandMenu'
import CodeMirrorComposer, { type CodeMirrorComposerHandle } from './input/CodeMirrorComposer'
import { useComposerGhost } from './input/useComposerGhost'
import AttachmentBar, { type PendingAttachment, type Snippet, SENSITIVE_FILE_PATTERN } from './input/AttachmentBar'
import {
  createPromptHistoryNavState,
  getPromptHistory,
  recordPromptHistory,
  stepPromptHistory,
  type PromptHistoryNavState,
} from '@/utils/composerHistory'
import type { ActiveReferenceSuggestion } from '@/utils/ghostCompletion'

function classifyFile(file: File): 'text' | 'image' {
  if (file.type.startsWith('image/')) return 'image'
  const ext = file.name.split('.').pop()?.toLowerCase() || ''
  if (TEXT_EXTS.has(ext)) return 'text'
  return 'text'
}

export function applyReferenceReplacement(
  input: string,
  refCursor: number,
  { prefix, replacement }: { prefix: string; replacement: string },
): { next: string; pos: number } | null {
  const before = input.slice(0, refCursor)
  const match = before.match(/([@#!])(?:"([^"\r\n]*)|([^\s]*))$/)
  if (!match) return null
  const start = before.length - match[0].length
  const inserted = prefix + replacement
  let remaining = input.slice(refCursor)
  const wasQuoted = match[2] !== undefined
  if (wasQuoted && remaining.startsWith('"') && (replacement.endsWith('"') || !replacement.startsWith('"'))) {
    remaining = remaining.slice(1)
  }
  const next = input.slice(0, start) + inserted + remaining
  return { next, pos: start + inserted.length }
}

/** Render the chat composer, quick commands, and model controls. */
export default function ChatInput() {
  // Slash commands loaded from IPC (scan CMD.md files). Falls back to defaults.
  const [slashCommands, setSlashCommands] = useState<SlashCommand[]>(DEFAULT_COMMANDS)
  // Cursor position in the textarea, tracked for the @/#/! reference popup.
  const [refCursor, setRefCursor] = useState(0)

  useEffect(() => {
    let cancelled = false
    Promise.all([
      window.electronAPI.commands?.list?.().catch(() => []),
      window.electronAPI.recipe?.list?.().catch(() => []),
    ]).then(([cmds, recipes]: [any, any]) => {
      if (cancelled) return
      const actionCmds = DEFAULT_COMMANDS.filter(c => c.action)
      const baseCmds = (cmds && cmds.length > 0) ? cmds : DEFAULT_COMMANDS.filter(c => !c.action)
      const recipeCmds: SlashCommand[] = (recipes || []).map((r: any) => ({
        id: `recipe:${r.id}`,
        name: `[${t('recipe.title', '配方')}] ${r.title}`,
        description: r.description,
        category: 'session' as const,
        prompt: r.prompt,
      }))
      const merged = [
        ...actionCmds,
        ...baseCmds.filter((c: any) => !actionCmds.some(a => a.id === c.id)),
        ...recipeCmds,
      ]
      setSlashCommands(merged)
    }).catch(() => {
      setSlashCommands(DEFAULT_COMMANDS)
    })
    return () => { cancelled = true }
  }, [])

  // Load arena scores on mount so model selector shows ratings.
  useEffect(() => {
    const { scores, loadScores } = useStore.getState()
    if (scores.length === 0) loadScores()
  }, [])


  // Per-session draft: each conversation has its own input draft persisted to localStorage.
  const [input, setInput] = useState(() => {
    try {
      const sid = useStore.getState().currentSessionId
      return sid ? (localStorage.getItem(`draft:${sid}`) || '') : ''
    } catch { return '' }
  })
  const prevSessionRef = useRef<number | null>(null)
  const [showSlash, setShowSlash] = useState(false)
  const [slashQuery, setSlashQuery] = useState('')
  const poorMode = useFeatureFlag('agent.poorMode')
  const nextPromptEnabled = useFeatureFlag('composer.nextPromptPrediction', true)
  const [pending, setPending] = useState<PendingAttachment[]>([])
  const [snippets, setSnippets] = useState<Snippet[]>([])
  const [fileError, setFileError] = useState<string | null>(null)
  const [stoppedHint, setStoppedHint] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const editorRef = useRef<CodeMirrorComposerHandle>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const dropZoneRef = useRef<HTMLDivElement>(null)

  // Batch store selectors with shallow comparison to reduce re-render triggers.
  const {
    sendMessage, enqueueMessage, removeQueued, stopGeneration,
    isStreaming, currentSessionId, createSession,
    chatMode, arenaModelIds, runArena, effortLevel, setEffortLevel,
    thinkingEnabled, setThinkingEnabled,
    providers, allModels, saveSessionConfig, queuedMessages,
    modelSuggestion, agentMode, setAgentMode, sessionConfigs, scores,
    loopingSessions, btwOpen, toggleBtw,
    personas, workspaceSoul, defaultPersonaId, messages,
  } = useStore(useShallow((s) => ({
    sendMessage: s.sendMessage, enqueueMessage: s.enqueueMessage,
    removeQueued: s.removeQueued, stopGeneration: s.stopGeneration,
    isStreaming: Boolean(s.currentSessionId && s.streamingBySession[s.currentSessionId]),
    currentSessionId: s.currentSessionId, createSession: s.createSession,
    chatMode: s.chatMode, arenaModelIds: s.arenaModelIds,
    runArena: s.runArena, effortLevel: s.effortLevel,
    setEffortLevel: s.setEffortLevel, thinkingEnabled: s.thinkingEnabled,
    setThinkingEnabled: s.setThinkingEnabled, providers: s.providers,
    allModels: s.allModels, saveSessionConfig: s.saveSessionConfig,
    queuedMessages: s.queuedMessages,
    modelSuggestion: s.modelSuggestion, agentMode: s.agentMode, setAgentMode: s.setAgentMode,
    sessionConfigs: s.sessionConfigs, scores: s.scores,
    loopingSessions: s.loopingSessions,
    btwOpen: s.btwOpen,
    toggleBtw: s.toggleBtw,
    personas: s.personas,
    workspaceSoul: s.workspaceSoul,
    defaultPersonaId: s.defaultPersonaId,
    messages: s.messages,
  })))

  // ELO score map for model selector display
  const scoreByModel = useMemo(() => {
    const map: Record<number, number> = {}
    for (const sc of scores) { map[sc.model_id] = Math.round(sc.score) }
    return map
  }, [scores])

  const isArenaRunning = chatMode === 'arena' && isStreaming
  const isLooping = isStreaming && loopingSessions.has(currentSessionId ?? -1)

  // Listen for stop generation event to show stopped hint even after unmount of StreamingStatusBar
  useEffect(() => {
    const handler = () => setStoppedHint(true)
    window.addEventListener('aether:generation-stopped', handler)
    return () => window.removeEventListener('aether:generation-stopped', handler)
  }, [])

  useEffect(() => {
    if (isStreaming) setStoppedHint(false)
  }, [isStreaming])

  const currentPlaceholder = useMemo(() => {
    if (chatMode === 'arena') return t('chat.arena.placeholder')
    if (isLooping) return t('inject.placeholder')
    if (isStreaming) return t('inject.steer_placeholder')
    return t('chat.placeholder')
  }, [chatMode, isStreaming, isLooping])

  const activeModelId = useMemo(() => {
    if (currentSessionId) {
      const cfgModelId = sessionConfigs[currentSessionId]?.modelId
      if (cfgModelId) return cfgModelId
    }
    const primary = allModels.find(m => m.is_primary)
    if (primary) return primary.id
    if (allModels.length > 0) return allModels[0].id
    return null
  }, [currentSessionId, sessionConfigs, allModels])

  const currentPersonaId = currentSessionId
    ? (sessionConfigs[currentSessionId]?.personaId ?? null)
    : defaultPersonaId

  const supportedEfforts = useMemo<EffortLevel[]>(() => {
    if (!activeModelId) return []
    const m = allModels.find(x => x.id === activeModelId)
    const name = (m?.model_name || '').toLowerCase()
    if (!name) return []
    if (/^o[134]|^gpt-5/i.test(name)) return ['off', 'low', 'medium', 'high']
    if (/claude/i.test(name)) return ['off', 'minimal', 'low', 'medium', 'high', 'max']
    if (/deepseek[_-](r\d|reasoner|v3\.[12]|v4|chat)/i.test(name)) return ['off', 'high']
    if (/(?:^|[/:])(kimi(?:[_-]|$)|moonshot(?:[_-]|$))/i.test(name)) {
      return /kimi[_-]?k3/i.test(name) ? ['off', 'low', 'high', 'max'] : ['off', 'high']
    }
    if (/(?:^|[/:])glm[_-]?(?:4\.[5-9]|[5-9])/i.test(name)) {
      return /glm[_-]?5/i.test(name) ? ['off', 'high', 'max'] : ['off', 'high']
    }
    if (/(?:^|[/:])(?:doubao|seed)[_-]?(?:1\.[5-9]|[2-9]|thinking|seed)/i.test(name)) {
      return ['off', 'low', 'medium', 'high']
    }
    if (/deephermes/i.test(name)) return ['off', 'high']
    if (/(hermes[_-]?[34]|nous[_-]hermes)/i.test(name)) return ['off', 'minimal', 'low', 'medium', 'high', 'max']
    if (name.startsWith('qwq') || name.startsWith('qwen3') || (name.startsWith('qwen') && (name.includes('-thinking') || name.includes('-reason') || name.includes('_thinking') || name.includes('_reason')))) return ['off', 'minimal', 'low', 'medium', 'high', 'max']
    if (name.includes('gemini-2.5') || name.includes('gemini-3') || (name.includes('gemini') && name.includes('thinking'))) return ['off', 'minimal', 'low', 'medium', 'high', 'max']
    return []
  }, [activeModelId, allModels])

  const isBinaryReasoning = useMemo(() => {
    const nonOff = supportedEfforts.filter((e) => e !== 'off')
    return nonOff.length === 1 && nonOff[0] === 'high'
  }, [supportedEfforts])

  const supportsReasoningControl = supportedEfforts.length > 0

  const sessionIdRef = useRef(currentSessionId)
  useEffect(() => { sessionIdRef.current = currentSessionId }, [currentSessionId])
  const draftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingDraftRef = useRef<{ key: string; value: string } | null>(null)

  const flushPendingDraft = useCallback(() => {
    if (draftTimerRef.current) {
      clearTimeout(draftTimerRef.current)
      draftTimerRef.current = null
    }
    const pendingDraft = pendingDraftRef.current
    if (!pendingDraft) return
    pendingDraftRef.current = null
    try {
      if (pendingDraft.value.trim()) localStorage.setItem(pendingDraft.key, pendingDraft.value)
      else localStorage.removeItem(pendingDraft.key)
    } catch {}
  }, [])

  useEffect(() => {
    if (draftTimerRef.current) clearTimeout(draftTimerRef.current)
    const sid = sessionIdRef.current
    const key = `draft:${sid ?? 'new'}`
    pendingDraftRef.current = { key, value: input }
    draftTimerRef.current = setTimeout(() => {
      flushPendingDraft()
    }, 250)
    return () => {
      if (draftTimerRef.current) {
        clearTimeout(draftTimerRef.current)
        draftTimerRef.current = null
      }
    }
  }, [input, flushPendingDraft])

  useEffect(() => () => flushPendingDraft(), [flushPendingDraft])

  const historyNavRef = useRef<PromptHistoryNavState>(createPromptHistoryNavState())
  const activeRefOpenRef = useRef(false)

  useEffect(() => {
    const onEditLast = (e: Event) => {
      const { content } = (e as CustomEvent).detail
      historyNavRef.current = createPromptHistoryNavState()
      setInput(content)
      requestAnimationFrame(() => {
        editorRef.current?.focus()
        editorRef.current?.setSelection(content.length)
      })
    }
    const onQuoteMessage = (e: Event) => {
      const { content: quoted } = (e as CustomEvent<{ content?: string }>).detail || {}
      if (!quoted) return
      historyNavRef.current = createPromptHistoryNavState()
      const quoteBlock = quoted
        .split(/\r?\n/)
        .map((line) => `> ${line}`)
        .join('\n')
      setInput((prev) => {
        const trimmedPrev = prev.trimStart()
        const next = trimmedPrev ? `${quoteBlock}\n\n${trimmedPrev}` : `${quoteBlock}\n\n`
        requestAnimationFrame(() => {
          editorRef.current?.focus()
          editorRef.current?.setSelection(next.length)
        })
        return next
      })
    }
    const onSendReviewComments = async (e: Event) => {
      const detail = (e as CustomEvent<{ prompt?: string; autoSend?: boolean }>).detail || {}
      const prompt = typeof detail.prompt === 'string' ? detail.prompt.trim() : ''
      if (!prompt) return
      const autoSend = detail.autoSend !== false
      const st = useStore.getState()
      const sid = st.currentSessionId
      const streaming = Boolean(sid && st.streamingBySession[sid])
      if (!autoSend) {
        historyNavRef.current = createPromptHistoryNavState()
        setInput((prev) => {
          const next = prev.trim() ? `${prev.trimEnd()}\n\n${prompt}` : prompt
          requestAnimationFrame(() => {
            editorRef.current?.focus()
            editorRef.current?.setSelection(next.length)
          })
          return next
        })
        return
      }
      if (streaming) {
        st.enqueueMessage(prompt, sid ?? undefined)
        return
      }
      let targetSid = sid
      if (!targetSid) {
        targetSid = await st.createSession()
      }
      if (!targetSid) {
        historyNavRef.current = createPromptHistoryNavState()
        setInput(prompt)
        requestAnimationFrame(() => {
          editorRef.current?.focus()
          editorRef.current?.setSelection(prompt.length)
        })
        return
      }
      const latest = useStore.getState()
      if (latest.chatMode === 'arena') {
        latest.runArena(prompt)
      } else {
        void latest.sendMessage(prompt)
      }
    }
    window.addEventListener('aether:edit-last-user', onEditLast)
    window.addEventListener('aether:quote-message', onQuoteMessage)
    window.addEventListener('aether:send-review-comments', onSendReviewComments)
    return () => {
      window.removeEventListener('aether:edit-last-user', onEditLast)
      window.removeEventListener('aether:quote-message', onQuoteMessage)
      window.removeEventListener('aether:send-review-comments', onSendReviewComments)
    }
  }, [])

  useEffect(() => {
    if (prevSessionRef.current === currentSessionId) return
    flushPendingDraft()
    prevSessionRef.current = currentSessionId
    historyNavRef.current = createPromptHistoryNavState()
    try {
      const draft = localStorage.getItem(`draft:${currentSessionId ?? 'new'}`) || ''
      if (draft) {
        setInput(draft)
        useStore.getState().triggerToast(t('chat.draft_restored', '已恢复上次未发送的内容'), 'info')
      } else {
        setInput('')
      }
    } catch { setInput('') }
    useStore.getState().refreshModelSuggestion()
  }, [currentSessionId])

  const inputTokens = useMemo(() => estimateTextTokens(input), [input])
  const snippetText = useMemo(() => snippets.map(s => s.content).join('\n'), [snippets])
  const snippetTokens = useMemo(() => estimateTextTokens(snippetText), [snippetText])
  const totalInputTokens = inputTokens + snippetTokens

  const {
    slashIndex, setSlashIndex, slashResults,
    argIndex, setArgIndex, slashArgCandidates,
    isComposing, setIsComposing,
    ghostDismissed,
    setActiveRefSuggestion,
    ghostSuffix, applyComposerText, syncSelection,
    isIdlePrediction, predictionCount, predictionIndex,
    cyclePrediction, acceptGhost, dismissGhost,
    handleSlashSelect, handleSelectSlashArg,
    handleCompletionKeyDown,
  } = useComposerGhost({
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
    nextPromptEnabled: nextPromptEnabled && !poorMode,
  })

  const handleActiveRefChange = useCallback((sug: ActiveReferenceSuggestion | null) => {
    activeRefOpenRef.current = Boolean(sug)
    setActiveRefSuggestion(sug)
  }, [setActiveRefSuggestion])

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (e.dataTransfer.types.includes('Files')) setDragOver(true)
  }, [])

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (e.currentTarget === e.target) setDragOver(false)
  }, [])

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    setDragOver(false)
    const files = Array.from(e.dataTransfer.files || [])
    setFileError(null)
    for (const file of files) {
      if (file.size > MAX_ATTACHMENT_BYTES) { setFileError(t('chat.file_too_large', file.name)); continue }
      const reader = new FileReader()
      reader.onload = () => {
        const dataUrl = reader.result as string
        setPending(prev => [...prev, { name: file.name, mime: file.type || (classifyFile(file) === 'image' ? 'image/png' : 'text/plain'), kind: classifyFile(file), dataUrl }])
      }
      reader.onerror = () => setFileError(t('chat.file_read_failed', file.name))
      reader.readAsDataURL(file)
    }
  }, [])

  const handleSubmit = async (overrides?: { agentMode?: AgentMode }) => {
    const content = input.trim()
    if (!content && pending.length === 0 && snippets.length === 0) return

    if (content.startsWith('/')) {
      const handled = await executeTypedSlashCommand(content, setInput, slashCommands)
      if (handled) return
    }

    historyNavRef.current = createPromptHistoryNavState()
    if (content) {
      recordPromptHistory(content, currentSessionId)
    }
    setStoppedHint(false)

    if (!overrides || overrides.agentMode !== 'plan') {
      if (isArenaRunning) {
        if (content || pending.length > 0 || snippets.length > 0) {
          enqueueMessage(content, currentSessionId ?? undefined, { attachments: pending, snippets })
          setInput('')
          setPending([])
          setSnippets([])
        }
        return
      }
      if (isStreaming) {
        if (pending.length > 0 || snippets.length > 0) {
          enqueueMessage(content, currentSessionId ?? undefined, { attachments: pending, snippets })
          setInput('')
          setPending([])
          setSnippets([])
        } else if (content) {
          useStore.getState().injectMessage(content)
          setInput('')
        }
        return
      }
    }
    if (draftTimerRef.current) {
      clearTimeout(draftTimerRef.current)
      draftTimerRef.current = null
    }
    pendingDraftRef.current = null
    setInput('')
    try { localStorage.removeItem(`draft:${currentSessionId ?? 'new'}`) } catch {}

    let sessionId = currentSessionId
    if (!sessionId) {
      sessionId = await createSession()
      if (!sessionId) return
      if (content) recordPromptHistory(content, sessionId)
    }

    const atts = pending
    setPending([])
    const finalContent = composePromptWithSnippets(content, snippets, (n) => t('paste.snippet_n', n))
    setSnippets([])

    if (chatMode === 'arena') {
      runArena(finalContent)
    } else if (sessionId) {
      sendMessage(finalContent, atts.length > 0 ? atts : undefined, overrides && overrides.agentMode ? { agentMode: overrides.agentMode as AgentMode } : undefined)
    }
  }

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || [])
    setFileError(null)
    for (const file of files) {
      if (file.size > MAX_ATTACHMENT_BYTES) { setFileError(t('chat.file_too_large', file.name)); continue }
      const reader = new FileReader()
      reader.onload = () => {
        const dataUrl = reader.result as string
        setPending(prev => [...prev, { name: file.name, mime: file.type || (classifyFile(file) === 'image' ? 'image/png' : 'text/plain'), kind: classifyFile(file), dataUrl }])
      }
      reader.onerror = () => setFileError(t('chat.file_read_failed', file.name))
      reader.readAsDataURL(file)
    }
    e.target.value = ''
  }

  const handlePaste = (e: ClipboardEvent) => {
    const items = Array.from(e.clipboardData?.items || [])
    const files = Array.from(e.clipboardData?.files || [])
    const imageFiles: File[] = []
    for (const item of items) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const f = item.getAsFile()
        if (f) imageFiles.push(f)
      }
    }
    if (imageFiles.length === 0) {
      for (const file of files) {
        if (file.type.startsWith('image/')) imageFiles.push(file)
      }
    }
    if (imageFiles.length > 0) {
      e.preventDefault()
      setFileError(null)
      for (const file of imageFiles) {
        if (file.size > MAX_ATTACHMENT_BYTES) {
          setFileError(t('chat.file_too_large', file.name || 'image'))
          continue
        }
        const reader = new FileReader()
        reader.onload = () => {
          const dataUrl = reader.result as string
          setPending(prev => [
            ...prev,
            {
              name: file.name || 'pasted-image.png',
              mime: file.type || 'image/png',
              kind: 'image',
              dataUrl,
            },
          ])
        }
        reader.onerror = () => setFileError(t('chat.file_read_failed', file.name || 'image'))
        reader.readAsDataURL(file)
      }
      return
    }

    const text = e.clipboardData?.getData('text')
    if (!text) return
    const lines = text.split('\n').length
    if (lines < PASTE_COLLAPSE_LINES && text.length < PASTE_COLLAPSE_CHARS) return
    e.preventDefault()
    const preview = text.replace(/\s+/g, ' ').trim().slice(0, 40)
    setSnippets(prev => [...prev, { id: Date.now() + Math.random(), content: text, preview: preview + (text.length > 40 ? '…' : '') }])
  }

  const handleComposerChange = useCallback((val: string, pos: number) => {
    historyNavRef.current = createPromptHistoryNavState()
    applyComposerText(val, pos)
  }, [applyComposerText])

  const handleReferenceSelect = ({ prefix, replacement }: { prefix: string; query: string; replacement: string }) => {
    const res = applyReferenceReplacement(input, refCursor, { prefix, replacement })
    if (!res) return
    historyNavRef.current = createPromptHistoryNavState()
    applyComposerText(res.next, res.pos)
  }

  useEffect(() => {
    const onOpenFile = (e: Event) => {
      const p = (e as CustomEvent<string>).detail
      if (!p) return
      historyNavRef.current = createPromptHistoryNavState()
      const before = input.slice(0, refCursor)
      const sp = before && !before.endsWith(' ') ? ' ' : ''
      const next = before + sp + '@' + p + ' ' + input.slice(refCursor)
      applyComposerText(next, (before + sp + '@' + p + ' ').length)
    }
    window.addEventListener('aether:open-file', onOpenFile)
    return () => window.removeEventListener('aether:open-file', onOpenFile)
  }, [input, refCursor, applyComposerText])

  const handleKeyDown = (e: KeyboardEvent): boolean => {
    if (e.isComposing || e.keyCode === 229 || isComposing) return false
    if (handleCompletionKeyDown(e)) return true
    const ed = editorRef.current
    if (
      (e.key === 'ArrowUp' || e.key === 'ArrowDown') &&
      !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey &&
      !showSlash &&
      !(slashArgCandidates.length > 0 && !ghostDismissed) &&
      !activeRefOpenRef.current
    ) {
      const curVal = ed ? ed.getValue() : input
      const sel = ed ? ed.getSelection() : { start: refCursor, end: refCursor }
      const fallbackPrompts = messages
        .filter((m) => m.role === 'user' && typeof m.content === 'string' && m.content.trim().length > 0)
        .map((m) => m.content.trim())
        .reverse()
      const entries = getPromptHistory(currentSessionId, { fallbackPrompts })
      const step = stepPromptHistory({
        direction: e.key === 'ArrowUp' ? 'up' : 'down',
        entries,
        state: historyNavRef.current,
        currentValue: curVal,
        selectionStart: sel.start,
        selectionEnd: sel.end,
      })
      if (step.handled) {
        e.preventDefault()
        historyNavRef.current = step.state
        applyComposerText(step.nextValue, step.cursorPos)
        setShowSlash(false)
        setSlashQuery('')
        return true
      }
    }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
      const key = e.key.toLowerCase()
      if (key === 'u' && ed) {
        e.preventDefault()
        const v = ed.getValue()
        const pos = ed.getSelection().start
        const lineStart = v.lastIndexOf('\n', pos - 1) + 1
        historyNavRef.current = createPromptHistoryNavState()
        applyComposerText(v.slice(0, lineStart) + v.slice(pos), lineStart)
        return true
      }
      if (key === 'enter') { e.preventDefault(); handleSubmit(); return true }
      if (key === 'a' || key === 'k' || key === 'z') return false
      if (key === 'e') {
        e.preventDefault()
        useStore.getState().editLastUserMessage()
        return true
      }
    }
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'c') {
      e.preventDefault()
      if (!ed) return true
      const val = ed.getValue()
      const pos = ed.getSelection().start
      const before = val.slice(0, pos)
      const after = val.slice(pos)
      const codeBlockMatch = before.match(/```[\s\S]*?$/)
      if (codeBlockMatch) {
        const start = before.lastIndexOf('```')
        const endMatch = after.match(/\n```/)
        const end = endMatch ? pos + endMatch.index! + 4 : val.length
        const codeContent = val.slice(start, end)
        try { navigator.clipboard?.writeText(codeContent) } catch {}
      }
      return true
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault()
      handleSubmit()
      return true
    }
    if (e.key === 'Escape') setShowSlash(false)
    return false
  }

  const handleEditQueuedInComposer = async (item: QueuedMessageItem) => {
    if ((input.trim() && input.trim() !== item.content) || pending.length > 0 || snippets.length > 0) {
      const ok = await showConfirm({
        title: t('queue.overwrite_draft_title', '替换当前草稿？'),
        description: t('queue.overwrite_draft_confirm', '当前输入框已有草稿，是否替换为队列消息？'),
        confirmText: t('common.confirm', '确定'),
      })
      if (!ok) return false
    }
    // The current turn may have ended while the confirm dialog was open and
    // the queue may have auto-sent this item already.
    if (!useStore.getState().queuedMessages.some((m) => m.id === item.id)) return false
    historyNavRef.current = createPromptHistoryNavState()
    setInput(item.content)
    setPending(item.attachments ? [...item.attachments] : [])
    setSnippets(item.snippets ? [...item.snippets] : [])
    setTimeout(() => {
      editorRef.current?.focus()
      editorRef.current?.setSelection(item.content.length)
    }, 50)
    return true
  }

  return (
    <div
      className="px-4 pb-3.5 pt-1.5 bg-transparent"
      ref={dropZoneRef}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div className="max-w-3xl mx-auto">
        {dragOver && createPortal(
          <div className="fixed inset-0 flex items-center justify-center bg-black/50 pointer-events-none" style={{ zIndex: 'var(--z-modal, 200)' }}>
            <div className="rounded-lg border-2 border-dashed border-[var(--border)] bg-[var(--bg-secondary)] px-8 py-6 text-center">
              <Paperclip size={32} className="text-[var(--accent)] mx-auto mb-2" />
              <p className="text-sm font-medium text-[var(--text-primary)]">{t('chat.drag_drop_hint')}</p>
            </div>
          </div>,
          document.body
        )}

        <QueueDock onEditInComposer={handleEditQueuedInComposer} />

        <AttachmentBar
          pending={pending}
          onRemovePending={(idx) => setPending(prev => prev.filter((_, j) => j !== idx))}
          onRemoveSensitive={() => setPending(prev => prev.filter(a => !SENSITIVE_FILE_PATTERN.test(a.name)))}
          snippets={snippets}
          onRemoveSnippet={(idx) => setSnippets(prev => prev.filter((_, j) => j !== idx))}
          fileError={fileError}
        />

        <QuestionDialog />

        {/* Unified Floating Composer Card */}
        <div
          className={cn(
            'relative flex flex-col rounded-[10px] border px-3.5 pt-2.5 pb-2 transition-colors input-ring',
            dragOver && 'border-[var(--accent)] ring-1 ring-[var(--accent)]'
          )}
          style={{
            backgroundColor: 'var(--content-bg)',
            borderColor: dragOver ? 'var(--accent)' : 'var(--border)',
            boxShadow: 'var(--shadow-card)',
          }}
        >
          {( (showSlash && slashResults.length > 0) || (slashArgCandidates.length > 0 && !ghostDismissed) ) && (
            <SlashCommandMenu
              commands={showSlash ? slashResults : []}
              isFiltered={Boolean(slashQuery.trim())}
              selectedIndex={slashIndex}
              onSelectIndex={setSlashIndex}
              onSelectCommand={handleSlashSelect}
              argCandidates={!showSlash && !ghostDismissed ? slashArgCandidates : []}
              selectedArgIndex={argIndex}
              onSelectArgIndex={setArgIndex}
              onSelectArg={handleSelectSlashArg}
            />
          )}

          <InputReference
            value={input}
            cursorPos={refCursor}
            visible
            onSelect={handleReferenceSelect}
            onActiveSuggestionChange={handleActiveRefChange}
          />
          <input ref={fileInputRef} type="file" multiple className="hidden" onChange={handleFileSelect} />

          <div className="relative w-full">
            <CodeMirrorComposer
              ref={editorRef}
              value={input}
              sessionId={currentSessionId}
              ghostSuffix={ghostSuffix}
              placeholder={currentPlaceholder}
              disabled={isArenaRunning}
              onChange={handleComposerChange}
              onCursorChange={syncSelection}
              onCompositionStateChange={setIsComposing}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
            />
          </div>

          {isIdlePrediction && ghostSuffix && (
            <div
              className="flex items-center justify-between gap-2 pt-1.5 text-[11px] flex-wrap"
              style={{ color: 'var(--text-muted)' }}
              role="status"
              aria-live="polite"
            >
              <span className="inline-flex items-center gap-1 min-w-0 truncate">
                <ChevronRight size={11} className="shrink-0" style={{ color: 'var(--accent)' }} aria-hidden="true" />
                <span className="truncate">{t('composer.ghost.hint_accept')}</span>
              </span>
              <div className="inline-flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={acceptGhost}
                  className="px-1.5 py-0.5 rounded-[4px] border text-[10.5px] font-medium hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] active:scale-[0.97] disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none motion-reduce:transform-none cursor-pointer"
                  style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)', backgroundColor: 'var(--bg-primary)' }}
                >
                  {t('composer.ghost.accept_btn')}
                </button>
                {predictionCount > 1 && (
                  <button
                    type="button"
                    onClick={() => cyclePrediction(1)}
                    title={t('composer.ghost.next_btn', predictionIndex + 1, predictionCount)}
                    className="px-1.5 py-0.5 rounded-[4px] border text-[10.5px] font-mono tabular-nums hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] active:scale-[0.97] disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none motion-reduce:transform-none cursor-pointer"
                    style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)', backgroundColor: 'var(--bg-primary)' }}
                  >
                    {t('composer.ghost.next_btn', predictionIndex + 1, predictionCount)}
                  </button>
                )}
                <button
                  type="button"
                  onClick={dismissGhost}
                  className="px-1.5 py-0.5 rounded-[4px] border border-transparent text-[10.5px] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] active:scale-[0.97] disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none motion-reduce:transform-none cursor-pointer"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {t('common.dismiss')}
                </button>
              </div>
            </div>
          )}

          {isStreaming && (
            <StreamingStatusBar sessionId={currentSessionId} />
          )}

          {/* Integrated Bottom Toolbar inside Composer */}
          <div className="flex items-center justify-between gap-1.5 pt-1.5 mt-1 flex-nowrap min-w-0">
            <div className="flex items-center gap-1.5 flex-nowrap min-w-0 shrink">
              {/* 1. File Attachment Trigger (far-left, harness convention) */}
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={isStreaming}
                title={t('chat.upload')}
                aria-label={t('chat.upload')}
                className="shrink-0 h-6.5 w-6.5 flex items-center justify-center rounded-[6px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] active:scale-[0.96] transition-colors disabled:opacity-30 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer"
              >
                <Paperclip size={13.5} />
              </button>

              {/* 2. Mode: Plan / Act */}
              <AgentModeSelector mode={agentMode} onChange={setAgentMode} compact />
              {/* 3. Main Model Selector */}
              <ModelSelector
                providers={providers}
                allModels={allModels}
                activeModelId={activeModelId}
                modelSuggestion={modelSuggestion}
                scoreByModel={scoreByModel}
                onSelect={(mid, pid) => {
                  if (currentSessionId) {
                    saveSessionConfig(currentSessionId, { providerId: pid, modelId: mid })
                  } else {
                    useStore.getState().setDefaultModel(mid)
                  }
                }}
              />
              {/* 4. Persona & SOUL Selector */}
              <PersonaSelector
                currentPersonaId={currentPersonaId}
                personas={personas}
                workspaceSoul={workspaceSoul}
                disabled={isArenaRunning}
                onSelect={(pid) => {
                  if (currentSessionId) {
                    saveSessionConfig(currentSessionId, { personaId: pid })
                  } else {
                    useStore.getState().setDefaultPersona(pid)
                  }
                }}
              />
              {/* 5. Thinking Effort Control */}
              <EffortControl
                thinkingEnabled={thinkingEnabled}
                onToggleThinking={setThinkingEnabled}
                level={effortLevel}
                onLevelChange={setEffortLevel}
                isBinary={isBinaryReasoning}
                supportedEfforts={supportedEfforts}
                unsupported={!supportsReasoningControl}
                compact
              />
            </div>

            <div className="flex items-center gap-1.5 min-w-0 shrink-0 ml-auto flex-nowrap">
              {!isStreaming && (
                <SessionUsageRollbackBadge sessionId={currentSessionId} />
              )}

              {/* Side Question (BTW) trigger */}
              <button
                type="button"
                onClick={toggleBtw}
                aria-pressed={btwOpen}
                title={t('btw.btn_tooltip', '旁支提问 (Alt+B)')}
                aria-label={t('btw.btn_tooltip', '旁支提问 (Alt+B)')}
                className={cn(
                  'shrink-0 h-6.5 w-6.5 flex items-center justify-center rounded-[6px] border transition-colors active:scale-[0.96] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer',
                  btwOpen
                    ? 'border-[var(--accent)] bg-[var(--bg-secondary)] text-[var(--accent)]'
                    : 'border-transparent bg-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)]'
                )}
              >
                <MessageSquareDashed size={13.5} />
              </button>

              {isArenaRunning || (isStreaming && !input.trim() && pending.length === 0 && snippets.length === 0) ? (
                <m.button
                  type="button"
                  whileTap={{ scale: 0.94 }}
                  transition={SPRING_SNAPPY}
                  onClick={() => { stopGeneration(); window.dispatchEvent(new CustomEvent('aether:generation-stopped')) }}
                  className="shrink-0 h-6.5 w-6.5 flex items-center justify-center rounded-[6px] bg-[var(--bg-secondary)] border border-[var(--border)] text-[var(--text-primary)] hover:bg-[var(--border)] transition-colors cursor-pointer"
                  title={t('chat.stop')}
                  aria-label={t('chat.stop')}
                >
                  <Square size={11} fill="currentColor" />
                </m.button>
              ) : isStreaming && (input.trim() || pending.length > 0 || snippets.length > 0) ? (
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      const trimmed = input.trim()
                      if (trimmed || pending.length > 0 || snippets.length > 0) {
                        enqueueMessage(trimmed, currentSessionId ?? undefined, { attachments: pending, snippets })
                        setInput('')
                        setPending([])
                        setSnippets([])
                      }
                    }}
                    className="h-6.5 px-2 rounded-[6px] bg-[var(--bg-secondary)] border border-[var(--border)] text-[var(--text-primary)] hover:bg-[var(--border)] transition-colors active:scale-[0.97] text-[11px] flex items-center gap-1 font-medium focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer"
                    title={t('queue.add_tooltip', '加入排队队列')}
                    aria-label={t('queue.add_tooltip', '加入排队队列')}
                  >
                    <ListPlus size={12} />
                    <span className="hidden sm:inline">{t('queue.add_button', '排队')}</span>
                  </button>
                  {input.trim() && pending.length === 0 && snippets.length === 0 && (
                    <button
                      type="button"
                      onClick={() => handleSubmit()}
                      className="h-6.5 px-2 rounded-[6px] bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 transition-opacity active:scale-[0.97] text-[11px] flex items-center gap-1 font-medium cursor-pointer"
                      title={t('inject.send_hint', '立即插队到当前回合')}
                      aria-label={t('inject.send_hint', '立即插队到当前回合')}
                    >
                      <Zap size={12} />
                      <span className="hidden sm:inline">{t('queue.inject_button', '插队')}</span>
                    </button>
                  )}
                </div>
              ) : (
                <m.button
                  type="button"
                  whileTap={{ scale: 0.94 }}
                  transition={SPRING_SNAPPY}
                  onClick={() => handleSubmit()}
                  disabled={(!input.trim() && pending.length === 0 && snippets.length === 0) || (chatMode === 'arena' && arenaModelIds.length < 2)}
                  className="shrink-0 h-6.5 w-6.5 flex items-center justify-center rounded-[6px] bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 transition-opacity disabled:opacity-25 cursor-pointer"
                  title={t('chat.send')}
                  aria-label={t('chat.send')}
                >
                  <Send size={12} />
                </m.button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
