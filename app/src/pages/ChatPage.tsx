import { useMemo, useState, useEffect, useCallback, useRef } from 'react'
import { useStore } from '@/store'
import ChatWindow from '@/components/chat/ChatWindow'
import ChatInput from '@/components/chat/ChatInput'
import ContextBar from '@/components/chat/ContextBar'
import EmptyState from '@/components/chat/EmptyState'
import Tooltip from '@/components/Tooltip'
import HoverMarquee from '@/components/ui/HoverMarquee'
import CwdNavigator from '@/components/chat/CwdNavigator'
import WorkspaceRail from '@/components/workspace/WorkspaceRail'
import OverviewPanel from '@/components/workspace/OverviewPanel'
import ReviewPanel from '@/components/workspace/ReviewPanel'
import AgentsTasksPanel from '@/components/workspace/AgentsTasksPanel'
import FileWorkspacePane from '@/components/workspace/FileWorkspacePane'
import PreviewPane from '@/components/workspace/PreviewPane'
import TerminalPane from '@/components/workspace/TerminalPane'
import WorkspaceQuickMenu from '@/components/workspace/WorkspaceQuickMenu'
import ArtifactsPopover from '@/components/workspace/ArtifactsPopover'
import { extractArtifactsFromMessages, isValidPreviewKind, loadRailState, openPreviewInRail, saveRailState, setRailWidth, toggleRailWideMode, type PreviewTarget, type WorkspaceRailState, type WorkspaceTab } from '@/components/workspace/workspaceState'
import { aggregateSessionFileChanges } from '@/utils/sessionReview'
import { t } from '@/utils/i18n'
import { Bot, FileDiff, History, PanelRight, Search, Swords, X } from 'lucide-react'

const TRUST_DOT: Record<string, string> = { green: 'var(--success)', yellow: 'var(--warning)', red: 'var(--error)' }
const TRUST_TIP: Record<string, string> = { green: 'trusted', yellow: 'neutral', red: 'cautious' }

function tr(key: string, fallback: string, ...args: (string | number)[]): string {
  const resolved = t(key, ...args)
  if (resolved !== key) return resolved
  return args.length ? fallback.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)] ?? '')) : fallback
}

function formatViewFileDetail(detail: unknown): string {
  if (typeof detail === 'string') return detail.trim()
  if (!detail || typeof detail !== 'object') return ''
  const d = detail as { path?: unknown; line?: unknown; endLine?: unknown }
  const base = typeof d.path === 'string' ? d.path.trim() : ''
  if (!base) return ''
  if (typeof d.line === 'number' && Number.isFinite(d.line)) {
    return typeof d.endLine === 'number' && Number.isFinite(d.endLine) && d.endLine !== d.line
      ? `${base}:L${d.line}-L${d.endLine}`
      : `${base}:L${d.line}`
  }
  return base
}

interface PendingWindowHandoff {
  __aetherPendingOpenTasks?: boolean
  __aetherPendingToggleRail?: boolean
}

const HEADER_ICON_BTN =
  'h-7 w-7 flex items-center justify-center rounded-[6px] border text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none cursor-pointer shrink-0'

const HEADER_PILL_BTN =
  'h-7 flex items-center gap-1.5 rounded-[6px] border text-[11px] font-medium hover:opacity-90 active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none cursor-pointer select-none'

/** Compose the conversation header, message stream, composer, and dockable right WorkspaceRail. */
export default function ChatPage() {
  const currentSessionId = useStore((s) => s.currentSessionId)
  const sessions = useStore((s) => s.sessions)
  const sessionConfigs = useStore((s) => s.sessionConfigs)
  const isStreaming = useStore((s) => Boolean(s.currentSessionId && s.streamingBySession[s.currentSessionId]))
  const messages = useStore((s) => s.messages)
  const fileSummariesByMessage = useStore((s) => s.fileSummariesByMessage)
  const subagentsByMessage = useStore((s) => s.subagentsByMessage)
  const chatMode = useStore((s) => s.chatMode)
  const setChatMode = useStore((s) => s.setChatMode)
  const arenaModelIds = useStore((s) => s.arenaModelIds)
  const setArenaModelIds = useStore((s) => s.setArenaModelIds)
  const arenaTemperatures = useStore((s) => s.arenaTemperatures)
  const setArenaTemperatures = useStore((s) => s.setArenaTemperatures)
  const providers = useStore((s) => s.providers)
  const allModels = useStore((s) => s.allModels)
  const scores = useStore((s) => s.scores)
  const loadScores = useStore((s) => s.loadScores)
  const setCurrentView = useStore((s) => s.setCurrentView)

  useEffect(() => { if (scores.length === 0) loadScores() }, [scores.length, loadScores])

  const currentSession = useMemo(() => sessions.find((s) => s.id === currentSessionId), [sessions, currentSessionId])
  const activeSessionTitle = currentSession?.title || t('chat.new')

  const reviewSummary = useMemo(
    () => aggregateSessionFileChanges(messages, fileSummariesByMessage),
    [messages, fileSummariesByMessage]
  )
  const sessionArtifacts = useMemo(() => extractArtifactsFromMessages(messages), [messages])
  const sessionArtifactsCount = sessionArtifacts.length

  // Persisted right WorkspaceRail state (default collapsed: open = false)
  const [rail, setRail] = useState<WorkspaceRailState>(() => loadRailState())
  const [selectedSubagentId, setSelectedSubagentId] = useState<string | null>(null)
  const [agentsSection, setAgentsSection] = useState<'subagents' | 'tasks'>('subagents')
  const [agentsSectionNonce, setAgentsSectionNonce] = useState(0)
  const [railCloseSignal, setRailCloseSignal] = useState(0)
  const [panelRunningState, setPanelRunningState] = useState<{ sessionId: number | null; count: number } | null>(null)
  const handlePanelRunningCountChange = useCallback((count: number) => {
    setPanelRunningState({ sessionId: currentSessionId, count })
  }, [currentSessionId])
  const [browseDirOverride, setBrowseDirOverride] = useState<string | null>(null)
  const [viewFilePath, setViewFilePath] = useState<string | null>(null)
  const [reviewFocusHint, setReviewFocusHint] = useState<string | null>(null)

  useEffect(() => { saveRailState(rail) }, [rail])

  const openRailTab = useCallback((tab: WorkspaceTab) => {
    setRail((prev) => ({ ...prev, open: true, activeTab: tab }))
  }, [])

  const toggleRailTab = useCallback((tab: WorkspaceTab) => {
    setRail((prev) => (prev.open && prev.activeTab === tab ? { ...prev, open: false } : { ...prev, open: true, activeTab: tab }))
  }, [])

  const handleOpenPreview = useCallback((target: PreviewTarget) => {
    setRail((prev) => openPreviewInRail(prev, target))
  }, [])

  const handleCloseRail = useCallback(() => {
    setRail((prev) => ({ ...prev, open: false, previewTarget: null }))
    setSelectedSubagentId(null)
    setPanelRunningState(null)
    setBrowseDirOverride(null)
    setViewFilePath(null)
    setReviewFocusHint(null)
    const termApi = window.electronAPI?.terminal
    if (termApi?.list && termApi?.kill) {
      termApi.list({ sessionId: currentSessionId ?? undefined }).then((list) => {
        for (const item of list || []) { if (item?.id) termApi.kill({ id: item.id }).catch(() => {}) }
      }).catch(() => {})
    }
  }, [currentSessionId])

  useEffect(() => { setSelectedSubagentId(null) }, [currentSessionId])

  const storeRunningSubagents = useMemo(() => {
    if (currentSessionId == null) return 0
    const activeIds = new Set<string>()
    for (const list of Object.values(subagentsByMessage)) {
      if (!Array.isArray(list)) continue
      for (const item of list) {
        if (!item?.id) continue
        if (item.parentSessionId != null && Number(item.parentSessionId) !== Number(currentSessionId)) continue
        if (item.status === 'running' || item.status === 'stalled_suspected') activeIds.add(item.id)
      }
    }
    return activeIds.size
  }, [subagentsByMessage, currentSessionId])

  const effectiveRunningSubagents = panelRunningState && panelRunningState.sessionId === currentSessionId
    ? panelRunningState.count
    : storeRunningSubagents

  // Arena selectors
  const scoreByModel = useMemo(() => {
    const map: Record<number, number> = {}
    for (const sc of scores) map[sc.model_id] = Math.round(sc.score)
    return map
  }, [scores])

  const allArenaModels = useMemo(() => {
    const providerIds = new Set(providers.map((p) => p.id))
    return allModels.filter((m) => providerIds.has(m.provider_id)).map((m) => ({ id: m.id, name: m.display_name || m.model_name }))
  }, [providers, allModels])

  const [localArenaIds, setLocalArenaIds] = useState<[number | null, number | null]>([arenaModelIds[0] ?? null, arenaModelIds[1] ?? null])
  useEffect(() => { setLocalArenaIds([arenaModelIds[0] ?? null, arenaModelIds[1] ?? null]) }, [arenaModelIds])

  const setModelSlot = useCallback((slot: 0 | 1, modelId: number | null) => {
    setLocalArenaIds((prev) => {
      const next: [number | null, number | null] = slot === 0 ? [modelId, prev[1]] : [prev[0], modelId]
      setArenaModelIds(next.filter((id): id is number => id !== null && id > 0))
      return next
    })
  }, [setArenaModelIds])

  const handleToggleSplitRun = useCallback(() => {
    const nextMode = chatMode === 'arena' ? 'normal' : 'arena'
    if (nextMode === 'arena') {
      const hasTwo = localArenaIds[0] && localArenaIds[1]
      if (!hasTwo && allArenaModels.length >= 2) {
        const m0 = localArenaIds[0] || allArenaModels[0].id
        const m1 = localArenaIds[1] || (allArenaModels.find((m) => m.id !== m0)?.id ?? allArenaModels[1].id)
        setLocalArenaIds([m0, m1])
        setArenaModelIds([m0, m1])
      } else if (!localArenaIds[0] && allArenaModels.length === 1) {
        setLocalArenaIds([allArenaModels[0].id, allArenaModels[0].id])
        setArenaModelIds([allArenaModels[0].id])
      }
    }
    setChatMode(nextMode)
  }, [chatMode, localArenaIds, allArenaModels, setArenaModelIds, setChatMode])

  // Workspace CWD, Git status & live Git diff count
  const [defaultWorkspace, setDefaultWorkspace] = useState<string | null>(null)
  const activeCwd = currentSession?.cwd || (currentSessionId ? sessionConfigs[currentSessionId]?.workspace : null) || defaultWorkspace || null
  const [headerGit, setHeaderGit] = useState<{ branch?: string; isClean?: boolean } | null>(null)
  const [headerRule, setHeaderRule] = useState<{ has: boolean; fileName: string | null } | null>(null)
  const [liveGitDiff, setLiveGitDiff] = useState<{ isGitRepo: boolean; fileCount: number; totalAdded: number; totalRemoved: number } | null>(null)

  const gitRefreshGenRef = useRef(0)
  const prevStreamingRef = useRef(isStreaming)
  const lastPanelReviewCountRef = useRef<number | null>(null)
  const lastFocusRefreshRef = useRef(0)

  const refreshGitState = useCallback(() => {
    const gen = ++gitRefreshGenRef.current
    const sid = currentSessionId ?? undefined

    window.electronAPI?.git?.status?.({ sessionId: sid }).then((res) => {
      if (gitRefreshGenRef.current !== gen) return
      setHeaderGit(res?.success && res.branch ? { branch: res.branch, isClean: (res.dirtyCount ?? 0) === 0 } : null)
    }).catch(() => {})

    window.electronAPI?.git?.diff?.({ sessionId: sid, scope: 'all' }).then((res) => {
      if (gitRefreshGenRef.current !== gen) return
      if (res?.isGitRepo === false) {
        setLiveGitDiff({ isGitRepo: false, fileCount: 0, totalAdded: 0, totalRemoved: 0 })
        return
      }
      if (res?.success && Array.isArray(res.files)) {
        let totalAdded = 0
        let totalRemoved = 0
        for (const f of res.files) {
          totalAdded += Number(f.added) || 0
          totalRemoved += Number(f.removed) || 0
        }
        setLiveGitDiff({ isGitRepo: true, fileCount: res.files.length, totalAdded, totalRemoved })
      }
    }).catch(() => {})
  }, [currentSessionId])

  useEffect(() => {
    let cancelled = false
    setLiveGitDiff(null)
    window.electronAPI?.agent?.getWorkspace?.(currentSessionId ?? undefined).then((ws) => {
      if (!cancelled && ws) setDefaultWorkspace(ws)
    }).catch(() => {})
    window.electronAPI?.agent?.hasProjectInstructions?.(currentSessionId ?? undefined).then((res) => {
      if (!cancelled) setHeaderRule(res?.has ? { has: true, fileName: res.fileName } : null)
    }).catch(() => {})
    refreshGitState()
    return () => { cancelled = true }
  }, [currentSessionId, activeCwd, refreshGitState])

  // Refresh live git diff count on turn end or new turn file summaries
  useEffect(() => {
    const wasStreaming = prevStreamingRef.current
    prevStreamingRef.current = isStreaming
    if (wasStreaming && !isStreaming) refreshGitState()
  }, [isStreaming, refreshGitState])

  useEffect(() => {
    if (reviewSummary.fileCount > 0) refreshGitState()
  }, [reviewSummary.fileCount, reviewSummary.totalAdded, reviewSummary.totalRemoved, refreshGitState])

  // Lightweight window-focus refresh (throttled >= 5s) so external Git edits stay current
  useEffect(() => {
    const onFocus = () => {
      if (isStreaming || !headerGit) return
      const now = Date.now()
      if (now - lastFocusRefreshRef.current < 5000) return
      lastFocusRefreshRef.current = now
      refreshGitState()
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [isStreaming, headerGit, refreshGitState])

  useEffect(() => {
    setSelectedSubagentId(null)
    setBrowseDirOverride(null)
    setViewFilePath(null)
    setReviewFocusHint(null)
    lastPanelReviewCountRef.current = null
  }, [currentSessionId])

  useEffect(() => { setBrowseDirOverride(null) }, [activeCwd])

  const handleReviewFilesCountChange = useCallback((count: number) => {
    const prev = lastPanelReviewCountRef.current
    lastPanelReviewCountRef.current = count
    if (prev !== null && prev !== count) refreshGitState()
  }, [refreshGitState])

  const effectiveReview = useMemo(
    () => (liveGitDiff?.isGitRepo
      ? { fileCount: liveGitDiff.fileCount, totalAdded: liveGitDiff.totalAdded, totalRemoved: liveGitDiff.totalRemoved }
      : { fileCount: reviewSummary.fileCount, totalAdded: reviewSummary.totalAdded, totalRemoved: reviewSummary.totalRemoved }),
    [liveGitDiff, reviewSummary]
  )

  // Consume cross-view handoff flags set by App.tsx (tray "New Task" / Ctrl+Shift+E)
  useEffect(() => {
    const win = window as unknown as PendingWindowHandoff
    if (win.__aetherPendingOpenTasks) {
      win.__aetherPendingOpenTasks = false
      setSelectedSubagentId(null)
      setAgentsSection('tasks')
      openRailTab('agents')
    } else if (win.__aetherPendingToggleRail) {
      win.__aetherPendingToggleRail = false
      setRail((prev) => ({ ...prev, open: !prev.open }))
    }
  }, [openRailTab])

  // Wire workspace CustomEvents -> right-hand WorkspaceRail
  useEffect(() => {
    const handlers: Array<[string, (e: Event) => void]> = [
      ['aether:browse-dir', (e) => {
        const d = (e as CustomEvent<string | { dir?: string; path?: string }>).detail
        const dir = typeof d === 'string' ? d.trim() : (d?.dir || d?.path || '').trim()
        if (dir) setBrowseDirOverride(dir)
        openRailTab('files')
      }],
      ['aether:view-file', (e) => {
        const formatted = formatViewFileDetail((e as CustomEvent).detail)
        if (formatted) setViewFilePath(formatted)
        openRailTab('files')
      }],
      ['aether:inspect-subagent', (e) => {
        const d = (e as CustomEvent<string | { subagentId?: string }>).detail
        const id = typeof d === 'string' ? d.trim() : (d?.subagentId || '').trim()
        setSelectedSubagentId(id || null)
        setAgentsSection('subagents')
        openRailTab('agents')
      }],
      ['aether:preview-artifact', (e) => {
        const d = (e as CustomEvent<PreviewTarget>).detail
        if (!d || typeof d !== 'object' || !isValidPreviewKind(d.kind)) return
        handleOpenPreview({ ...d, title: (typeof d.title === 'string' && d.title.trim()) || d.filePath || 'Preview' })
      }],
      ['aether:open-preview', (e) => {
        const d = (e as CustomEvent<PreviewTarget>).detail
        if (!d || typeof d !== 'object' || !isValidPreviewKind(d.kind)) return
        handleOpenPreview({ ...d, title: (typeof d.title === 'string' && d.title.trim()) || d.filePath || 'Preview' })
      }],
      ['aether:open-review-panel', (e) => {
        const d = (e as CustomEvent<{ autoReview?: boolean; focus?: string } | undefined>).detail
        setReviewFocusHint(typeof d?.focus === 'string' && d.focus.trim() ? d.focus.trim() : null)
        openRailTab('changes')
        refreshGitState()
      }],
      ['aether:open-tasks-panel', () => {
        ;(window as unknown as PendingWindowHandoff).__aetherPendingOpenTasks = false
        setSelectedSubagentId(null)
        setAgentsSection('tasks')
        openRailTab('agents')
      }],
      ['aether:open-terminal', () => {
        openRailTab('terminal')
      }],
      ['aether:toggle-workspace-rail', () => {
        setRail((prev) => ({ ...prev, open: !prev.open }))
      }],
    ]
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'j') {
        e.preventDefault()
        toggleRailTab('terminal')
      }
    }
    for (const [ev, fn] of handlers) window.addEventListener(ev, fn)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      for (const [ev, fn] of handlers) window.removeEventListener(ev, fn)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [openRailTab, toggleRailTab, handleOpenPreview, refreshGitState])

  // Trust badge
  const [trustBadge, setTrustBadge] = useState<{ trust: number; color: string; label: string } | null>(null)
  useEffect(() => {
    if (!currentSessionId) { setTrustBadge(null); return }
    let cancelled = false
    window.electronAPI.trust.badge({ sessionId: currentSessionId }).then((badge: any) => {
      if (!cancelled && badge) setTrustBadge(badge)
    }).catch(() => {})
    return () => { cancelled = true }
  }, [currentSessionId])

  const isChangesActive = rail.open && rail.activeTab === 'changes'
  const isAgentsActive = rail.open && rail.activeTab === 'agents'

  const renderHeaderControls = () => (
    <div className="flex items-center gap-1.5 shrink-0 ml-auto app-no-drag">
      {/* Arena Model A vs Model B Selectors (visible only when Split Run is active) */}
      {chatMode === 'arena' && (
        <div className="flex items-center gap-1 shrink-0 animate-fade-in">
          <div className="h-7 flex items-center gap-1 px-1 rounded-[6px] border" style={{ backgroundColor: 'var(--bg-secondary)', borderColor: 'var(--border)' }}>
            {([0, 1] as const).map((slot) => (
              <div key={slot} className="contents">
                {slot === 1 && <span className="text-[9.5px] font-mono font-semibold px-0.5 select-none" style={{ color: 'var(--text-muted)' }}>VS</span>}
                <select
                  value={localArenaIds[slot] ?? ''} onChange={(e) => setModelSlot(slot, Number(e.target.value) || null)}
                  aria-label={t(slot === 0 ? 'chat.arena.model1' : 'chat.arena.model2')}
                  className="h-5.5 text-[11px] font-medium px-1.5 rounded-[4px] border-0 outline-none max-w-[125px] truncate cursor-pointer transition-colors motion-reduce:transition-none"
                  style={{ backgroundColor: 'var(--content-bg)', color: 'var(--text-primary)' }}
                >
                  <option value="">{t(slot === 0 ? 'chat.arena.model1' : 'chat.arena.model2')}</option>
                  {allArenaModels.map((m) => <option key={m.id} value={m.id}>{m.name}{scoreByModel[m.id] ? ` (${scoreByModel[m.id]})` : ''}</option>)}
                </select>
              </div>
            ))}
          </div>
          <select
            value={arenaTemperatures ? arenaTemperatures.join(',') : ''}
            onChange={(e) => { const v = e.target.value; setArenaTemperatures(v ? v.split(',').map(Number) : null) }}
            title={t('chat.arena.temp_title')}
            className="hidden lg:block h-7 text-[11px] font-medium px-1.5 rounded-[6px] border outline-none max-w-[95px] transition-colors motion-reduce:transition-none cursor-pointer"
            style={{ backgroundColor: 'var(--content-bg)', borderColor: 'var(--border)', color: 'var(--text-secondary)' }}
          >
            <option value="">{t('chat.arena.single')}</option>
            <option value="0.2,0.8">{t('chat.arena.temp_pair')}</option>
            <option value="0.2,0.5,0.8">{t('chat.arena.temp_triple')}</option>
          </select>
        </div>
      )}

      {/* Reactive Git / Session Review Pill -> opens WorkspaceRail Changes tab */}
      {effectiveReview.fileCount > 0 && (
        <Tooltip text={t('chat.review_tooltip')}>
          <button
            type="button" onClick={() => toggleRailTab('changes')} className={`${HEADER_PILL_BTN} px-2.5`}
            style={{
              borderColor: isChangesActive ? 'var(--accent)' : 'var(--border)',
              backgroundColor: isChangesActive ? 'var(--accent)' : 'var(--bg-secondary)',
              color: isChangesActive ? 'var(--accent-fg)' : 'var(--text-primary)',
            }}
            aria-label={t('chat.review_tooltip')} aria-expanded={isChangesActive}
          >
            <FileDiff size={12} className="shrink-0" style={{ color: isChangesActive ? 'currentColor' : 'var(--accent)' }} />
            <span>{t(effectiveReview.fileCount === 1 ? 'chat.review_file_count_one' : 'chat.review_file_count_many', effectiveReview.fileCount)}</span>
            <span className="flex items-center gap-1 font-mono text-[10.5px] font-semibold tabular-nums ms-0.5">
              {effectiveReview.totalAdded > 0 && <span style={{ color: isChangesActive ? 'currentColor' : 'var(--success)' }}>+{effectiveReview.totalAdded}</span>}
              {effectiveReview.totalRemoved > 0 && <span style={{ color: isChangesActive ? 'currentColor' : 'var(--error)' }}>-{effectiveReview.totalRemoved}</span>}
            </span>
          </button>
        </Tooltip>
      )}

      {/* Reactive Subagents Pill (visible when running subagents > 0) */}
      {effectiveRunningSubagents > 0 && (
        <Tooltip text={tr('workspace.subagents_running', '{0} subagent(s) running', effectiveRunningSubagents)}>
          <button
            type="button" onClick={() => { setAgentsSection('subagents'); toggleRailTab('agents') }} className={`${HEADER_PILL_BTN} px-2`}
            style={{
              borderColor: isAgentsActive ? 'var(--accent)' : 'var(--border)',
              backgroundColor: isAgentsActive ? 'var(--accent)' : 'var(--bg-secondary)',
              color: isAgentsActive ? 'var(--accent-fg)' : 'var(--text-primary)',
            }}
            aria-label={tr('workspace.tab.agents', 'Agents')} aria-expanded={isAgentsActive}
          >
            <span className="w-1.5 h-1.5 rounded-full shrink-0 animate-pulse motion-reduce:animate-none" style={{ backgroundColor: isAgentsActive ? 'currentColor' : 'var(--success)' }} />
            <Bot size={12} className="shrink-0" style={{ color: isAgentsActive ? 'currentColor' : 'var(--accent)' }} />
            <span className="font-mono text-[10.5px] font-semibold tabular-nums">{effectiveRunningSubagents}</span>
          </button>
        </Tooltip>
      )}

      {/* CWD Navigator + Git Worktree Switcher */}
      <CwdNavigator activeCwd={activeCwd} headerGit={headerGit} headerRule={headerRule} isStreaming={isStreaming} onFallbackWorkspaceChange={setDefaultWorkspace} />

      {/* Compact Action Cluster: Split Run · Search · Timeline · Workspace Rail */}
      <Tooltip text={chatMode === 'arena' ? t('chat.split_run.exit') : t('chat.split_run.desc')}>
        <button
          type="button" onClick={handleToggleSplitRun} aria-pressed={chatMode === 'arena'} aria-label={t('chat.split_run.label')}
          className={HEADER_ICON_BTN}
          style={chatMode === 'arena'
            ? { backgroundColor: 'var(--accent)', borderColor: 'var(--accent)', color: 'var(--accent-fg)' }
            : { backgroundColor: 'var(--content-bg)', borderColor: 'var(--border)', color: 'var(--text-secondary)' }}
        >
          <Swords size={12} style={{ color: chatMode === 'arena' ? 'currentColor' : 'var(--accent)' }} />
        </button>
      </Tooltip>

      {currentSessionId && (
        <>
          <Tooltip text={t('chat.search_placeholder', '搜索对话内容 (Ctrl+F)')}>
            <button type="button" onClick={() => window.dispatchEvent(new CustomEvent('aether:toggle-chat-search'))} className={HEADER_ICON_BTN} style={{ borderColor: 'var(--border)', backgroundColor: 'var(--content-bg)' }} aria-label={t('chat.search_placeholder', '搜索对话内容')}>
              <Search size={12} />
            </button>
          </Tooltip>
          <Tooltip text={t('agent.timeline.view_toggle', '运行时间线')}>
            <button type="button" onClick={() => window.dispatchEvent(new CustomEvent('aether:toggle-run-timeline'))} className={HEADER_ICON_BTN} style={{ borderColor: 'var(--border)', backgroundColor: 'var(--content-bg)' }} aria-label={t('agent.timeline.view_toggle', '运行时间线')}>
              <History size={12} style={{ color: 'var(--accent)' }} />
            </button>
          </Tooltip>
        </>
      )}

      <ArtifactsPopover key={currentSessionId ?? 'none'}
        sessionId={currentSessionId}
        cwd={activeCwd}
        modifiedFiles={reviewSummary.files}
        artifacts={sessionArtifacts}
        onOpenArtifact={handleOpenPreview}
        onOpenFileInRail={(path) => { setViewFilePath(null); queueMicrotask(() => setViewFilePath(path)); openRailTab('files') }}
      />
      <WorkspaceQuickMenu
        sessionId={currentSessionId}
        changesCount={effectiveReview.fileCount}
        activeTab={rail.activeTab}
        railOpen={rail.open}
        onSelectTab={openRailTab}
        onOpenAgents={() => { setSelectedSubagentId(null); setAgentsSection('subagents'); openRailTab('agents') }}
        onInspectSubagent={(id) => { setSelectedSubagentId(id); setAgentsSection('subagents'); openRailTab('agents') }}
      />

      <Tooltip text={tr('workspace.rail.toggle_tooltip', 'Workspace panel (Ctrl+Shift+E)')}>
        <button
          type="button" onClick={() => setRail((prev) => ({ ...prev, open: !prev.open }))}
          aria-pressed={rail.open} aria-label={tr('workspace.rail.label', 'Workspace panel')} className={HEADER_ICON_BTN}
          style={rail.open
            ? { backgroundColor: 'var(--accent)', borderColor: 'var(--accent)', color: 'var(--accent-fg)' }
            : { backgroundColor: 'var(--content-bg)', borderColor: 'var(--border)', color: 'var(--text-secondary)' }}
        >
          <PanelRight size={12} />
        </button>
      </Tooltip>
    </div>
  )

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-transparent relative overflow-hidden">
      <div className="h-12 border-b flex items-center justify-between px-4 shrink-0 bg-[var(--content-bg)] app-drag wco-pr relative z-30" style={{ borderColor: 'var(--border)' }}>
        {!currentSessionId ? (
          <div className="flex items-center gap-2 min-w-0 mr-3">
            <span className="text-sm font-semibold truncate tracking-tight" style={{ color: 'var(--text-primary)', fontFamily: 'var(--heading-font, var(--font-sans))' }}>{t('chat.new')}</span>
          </div>
        ) : (
          <div className="flex items-center gap-2.5 min-w-0 flex-1 max-w-[360px] mr-3 app-no-drag">
            {trustBadge && (
              <Tooltip text={`Trust: ${trustBadge.trust}/100 · ${TRUST_TIP[trustBadge.color] || trustBadge.label}`}>
                <div className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: TRUST_DOT[trustBadge.color] || 'var(--text-muted)' }} />
              </Tooltip>
            )}
            <HoverMarquee text={activeSessionTitle} className="text-sm font-semibold tracking-tight flex-1 min-w-0" style={{ color: 'var(--text-primary)', fontFamily: 'var(--heading-font, var(--font-sans))' }} />
          </div>
        )}
        {renderHeaderControls()}
      </div>

      {/* Horizontal Split: Center Chat Column + Right Dockable WorkspaceRail */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
          {!currentSessionId ? (
            <>
              <div className="flex-1 min-h-0 flex flex-col overflow-y-auto scroll-bounce px-4 pt-6 pb-4 relative z-[1]">
                <div className="my-auto w-full max-w-3xl mx-auto flex flex-col items-center"><EmptyState /></div>
              </div>
              <div className="relative z-[2]"><ChatInput /></div>
            </>
          ) : (
            <>
              <ContextBar />
              <ChatWindow />
              <div className="relative z-20"><ChatInput /></div>
            </>
          )}
        </div>

        <WorkspaceRail
          open={rail.open} activeTab={rail.activeTab} width={rail.width} wideMode={rail.wideMode}
          onTabChange={openRailTab}
          onWidthChange={(width) => setRail((prev) => setRailWidth(prev, width))}
          onToggleWideMode={() => setRail((prev) => toggleRailWideMode(prev))}
          onHide={() => setRail((prev) => ({ ...prev, open: false }))}
          onClose={handleCloseRail}
          closeSignal={railCloseSignal}
          changesCount={effectiveReview.fileCount}
          runningAgentsCount={effectiveRunningSubagents}
          artifactsCount={sessionArtifactsCount}
          hasActivePreview={Boolean(rail.previewTarget)}
          previewTarget={rail.previewTarget}
          onPreviewTargetChange={(target) => setRail((prev) => ({ ...prev, previewTarget: target }))}
          onOpenPreview={handleOpenPreview}
          sessionId={currentSessionId}
          rootPath={browseDirOverride || activeCwd}
          previewFilePath={viewFilePath}
          overviewNode={(
            <OverviewPanel
              sessionId={currentSessionId}
              cwd={activeCwd}
              branch={headerGit?.branch ?? null}
              isClean={headerGit?.isClean ?? true}
              changesCount={effectiveReview.fileCount}
              totalAdded={effectiveReview.totalAdded}
              totalRemoved={effectiveReview.totalRemoved}
              activeTab={rail.activeTab}
              wideMode={rail.wideMode}
              onSelectTab={openRailTab}
              onOpenAgents={() => { setSelectedSubagentId(null); setAgentsSection('subagents'); setAgentsSectionNonce((n) => n + 1); openRailTab('agents') }}
              onInspectSubagent={(id) => { setSelectedSubagentId(id); setAgentsSection('subagents'); setAgentsSectionNonce((n) => n + 1); openRailTab('agents') }}
              onOpenArtifact={handleOpenPreview}
              onOpenPlugins={() => setCurrentView('skills')}
              onToggleWideMode={() => setRail((prev) => toggleRailWideMode(prev))}
              onClose={() => setRailCloseSignal((n) => n + 1)}
            />
          )}
          changesNode={(
            <div className="h-full flex flex-col min-h-0">
              {reviewFocusHint && (
                <div className="shrink-0 flex items-center justify-between gap-2 px-3 py-1.5 border-b text-[11px]" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-secondary)', color: 'var(--text-secondary)' }}>
                  <span className="truncate" title={reviewFocusHint}>{tr('review.focus_active', 'Focus: {0}', reviewFocusHint)}</span>
                  <button
                    type="button" onClick={() => setReviewFocusHint(null)} aria-label={t('common.dismiss')}
                    className="p-0.5 rounded-[4px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-primary)] active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none cursor-pointer shrink-0"
                  >
                    <X size={11} />
                  </button>
                </div>
              )}
              <ReviewPanel sessionId={currentSessionId} sessionSummary={reviewSummary} initialScope="all" onFilesCountChange={handleReviewFilesCountChange} className="flex-1 min-h-0" />
            </div>
          )}
          agentsNode={(
            <AgentsTasksPanel
              sessionId={currentSessionId}
              selectedSubagentId={selectedSubagentId}
              onSelectSubagent={setSelectedSubagentId}
              onRunningCountChange={handlePanelRunningCountChange}
              initialSection={agentsSection}
              sectionNonce={agentsSectionNonce}
            />
          )}
          filesNode={(
            <FileWorkspacePane
              sessionId={currentSessionId}
              rootPath={browseDirOverride || activeCwd}
              previewFilePath={viewFilePath}
              onPreviewFile={handleOpenPreview}
            />
          )}
          previewNode={(
            <PreviewPane
              target={rail.previewTarget}
              sessionId={currentSessionId}
              onTargetChange={(target) => setRail((prev) => ({ ...prev, previewTarget: target }))}
              onClose={() => setRail((prev) => ({ ...prev, previewTarget: null }))}
            />
          )}
          terminalNode={<TerminalPane sessionId={currentSessionId} cwd={activeCwd} />}
        />
      </div>
    </div>
  )
}
