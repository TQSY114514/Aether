import { useMemo, useState, useEffect, useCallback, useRef } from 'react'
import { useStore } from '@/store'
import ChatHeader from '@/components/chat/ChatHeader'
import SessionGoalBanner from '@/components/chat/SessionGoalBanner'
import ChatWindow from '@/components/chat/ChatWindow'
import ChatInput from '@/components/chat/ChatInput'
import ContextBar from '@/components/chat/ContextBar'
import EmptyState from '@/components/chat/EmptyState'
import WorkspaceRail from '@/components/workspace/WorkspaceRail'
import OverviewPanel from '@/components/workspace/OverviewPanel'
import ReviewPanel from '@/components/workspace/ReviewPanel'
import AgentsTasksPanel from '@/components/workspace/AgentsTasksPanel'
import FileWorkspacePane from '@/components/workspace/FileWorkspacePane'
import PreviewPane from '@/components/workspace/PreviewPane'
import TerminalPane from '@/components/workspace/TerminalPane'
import { extractArtifactsFromMessages, isValidPreviewKind, loadRailState, openPreviewInRail, saveRailState, setRailWidth, toggleRailWideMode, type PreviewTarget, type WorkspaceRailState, type WorkspaceTab } from '@/components/workspace/workspaceState'
import { aggregateSessionFileChanges } from '@/utils/sessionReview'
import { t } from '@/utils/i18n'
import { X } from 'lucide-react'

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

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-transparent relative overflow-hidden">
      <ChatHeader
        currentSessionId={currentSessionId}
        activeSessionTitle={activeSessionTitle}
        trustBadge={trustBadge}
        chatMode={chatMode}
        localArenaIds={localArenaIds}
        allArenaModels={allArenaModels}
        scoreByModel={scoreByModel}
        arenaTemperatures={arenaTemperatures}
        onSetModelSlot={setModelSlot}
        onSetArenaTemperatures={setArenaTemperatures}
        onToggleSplitRun={handleToggleSplitRun}
        effectiveReview={effectiveReview}
        reviewSummary={reviewSummary}
        effectiveRunningSubagents={effectiveRunningSubagents}
        activeCwd={activeCwd}
        headerGit={headerGit}
        headerRule={headerRule}
        isStreaming={isStreaming}
        onFallbackWorkspaceChange={setDefaultWorkspace}
        railOpen={rail.open}
        railActiveTab={rail.activeTab}
        sessionArtifacts={sessionArtifacts}
        onToggleRailTab={toggleRailTab}
        onOpenRailTab={openRailTab}
        onToggleRailOpen={() => setRail((prev) => ({ ...prev, open: !prev.open }))}
        onToggleAgents={() => { setAgentsSection('subagents'); toggleRailTab('agents') }}
        onOpenAgents={() => { setSelectedSubagentId(null); setAgentsSection('subagents'); openRailTab('agents') }}
        onInspectSubagent={(id) => { setSelectedSubagentId(id); setAgentsSection('subagents'); openRailTab('agents') }}
        onOpenArtifact={handleOpenPreview}
        onOpenFileInRail={(path) => { setViewFilePath(null); queueMicrotask(() => setViewFilePath(path)); openRailTab('files') }}
      />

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
              <SessionGoalBanner />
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
              railOpen={rail.open}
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
