// ─────────────────────────────────────────────────────────────────────────────
// app/src/components/workspace/OverviewPanel.tsx
//
// AGY-inspired Overview panel for the right-hand Workspace Rail combining:
//   - Primary quick actions (Review, Files, Terminal, Plugins)
//   - Live Pull Requests list (via async `git:prs` IPC with graceful fallback)
//   - Live Subagents list (reusing `subagent.list` + live progress deltas)
//   - Session Artifacts list (reusing `extractArtifactsFromMessages`)
//   - Compact workspace / Git snapshot card
// ─────────────────────────────────────────────────────────────────────────────

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Bot, Copy, FolderOpen, Loader2, MoreVertical, RefreshCw,
} from 'lucide-react'
import { useStore } from '@/store'
import { useUI } from '@/components/ui/feedback'
import { t } from '@/utils/i18n'
import {
  applySubagentProgressDelta, applySubagentStreamDelta, applySubagentToolDelta,
  flattenStoreSubagents, getSubagentApi, isSubagentActive, mergeSubagentSources,
  type SubagentRecord,
} from './agentsHelpers'
import {
  extractArtifactsFromMessages,
  type PreviewTarget, type WorkspaceTab,
} from './workspaceState'
import {
  extractWorkspaceBasename, getArtifactKindLabel,
  isSafeGitHubPrUrl, normalizePullRequests, OVERVIEW_DEFAULT_ARTIFACT_LIMIT,
  OVERVIEW_DEFAULT_PR_LIMIT, OVERVIEW_DEFAULT_SUBAGENT_LIMIT, sliceWithOverflow,
  type OverviewPullRequest,
} from './overviewHelpers'
import {
  ArtifactIcon, COUNT_BADGE, ExternalSessionPreviewModal, FOCUS_RING, LIST_ROW_BTN,
  localizePrStateLabel, localizeSubagentStatusLabel, MENU_ITEM,
  OverviewExternalSessionsSection, OverviewNeedsYouInbox, OverviewQuickActions,
  OverviewSnapshotCard, PrStatusIcon, SECTION_HEADER, SubagentIcon, tr,
  type ExternalSessionSummary, type NeedsYouItem,
} from './OverviewSections'

export interface OverviewPanelProps {
  sessionId?: number | null
  cwd?: string | null
  branch?: string | null
  isClean?: boolean
  changesCount?: number
  totalAdded?: number
  totalRemoved?: number
  activeTab?: WorkspaceTab
  wideMode?: boolean
  onSelectTab: (tab: WorkspaceTab) => void
  onOpenAgents: () => void
  onInspectSubagent: (subagentId: string) => void
  onOpenArtifact: (target: PreviewTarget) => void
  onOpenPlugins: () => void
  onToggleWideMode?: () => void
  onClose?: () => void
  className?: string
}

export default function OverviewPanel({
  sessionId, cwd, branch, isClean = true, changesCount = 0, totalAdded = 0, totalRemoved = 0,
  activeTab, wideMode, onSelectTab, onOpenAgents, onInspectSubagent, onOpenArtifact,
  onOpenPlugins, onToggleWideMode, onClose, className = '',
}: OverviewPanelProps) {
  const messages = useStore((s) => s.messages)
  const subagentsByMessage = useStore((s) => s.subagentsByMessage)
  const permissionRequests = useStore((s) => s.permissionRequests)
  const pendingQuestions = useStore((s) => s.pendingQuestions)
  const sessions = useStore((s) => s.sessions)
  const selectSession = useStore((s) => s.selectSession)
  const { toast } = useUI()

  const [extSessions, setExtSessions] = useState<ExternalSessionSummary[]>([])
  const [extExpanded, setExtExpanded] = useState(false)
  const [extPreview, setExtPreview] = useState<ExternalSessionSummary | null>(null)
  const [extMessages, setExtMessages] = useState<Array<{ role: 'user' | 'assistant'; text: string; timestamp: string | null }>>([])
  const [extLoading, setExtLoading] = useState(false)
  const [extError, setExtError] = useState<string | null>(null)

  const [prs, setPrs] = useState<OverviewPullRequest[]>([])
  const [prsLoading, setPrsLoading] = useState(false)
  const [prsAvailable, setPrsAvailable] = useState(true)
  const [prsError, setPrsError] = useState<string | null>(null)
  const [prsExpanded, setPrsExpanded] = useState(false)

  const [ipcSubagents, setIpcSubagents] = useState<Array<Record<string, any>>>([])
  const [liveDeltas, setLiveDeltas] = useState<Record<string, Partial<SubagentRecord>>>({})
  const [subsLoading, setSubsLoading] = useState(false)
  const [subsError, setSubsError] = useState<string | null>(null)
  const [artifactsExpanded, setArtifactsExpanded] = useState(false)

  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const refreshSeqRef = useRef(0)

  const needsYouItems = useMemo<NeedsYouItem[]>(() => {
    const titleById = new Map(sessions.map((s) => [s.id, s.title || `#${s.id}`]))
    const out: NeedsYouItem[] = []
    for (const r of permissionRequests) {
      out.push({ id: `perm:${r.reqId}`, kind: 'permission', sessionId: r.sessionId, sessionTitle: titleById.get(r.sessionId) || `#${r.sessionId}`, label: `${r.name}` })
    }
    for (const q of pendingQuestions) {
      if (q.sessionId == null) continue
      out.push({ id: `q:${q.reqId}`, kind: 'question', sessionId: q.sessionId, sessionTitle: titleById.get(q.sessionId) || `#${q.sessionId}`, label: q.questions[0]?.question || 'Question' })
    }
    return out
  }, [permissionRequests, pendingQuestions, sessions])

  const openExternalSession = useCallback((ext: ExternalSessionSummary) => {
    setExtPreview(ext); setExtMessages([]); setExtError(null); setExtLoading(true)
    window.electronAPI?.externalSessions?.read?.({ path: ext.path, tailCount: 30 })
      .then((res) => { if (res?.ok) setExtMessages(res.messages || []); else setExtError(res?.error || 'Failed to read session') })
      .catch((err) => setExtError(err instanceof Error ? err.message : 'Failed to read session'))
      .finally(() => setExtLoading(false))
  }, [])

  useEffect(() => {
    if (!menuOpen) return
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false)
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenuOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [menuOpen])

  // Subscribe to supervisor progress/stream/tool events so running subagents settle live
  useEffect(() => {
    const api = getSubagentApi()
    if (!api) return
    const unsubs: Array<() => void> = []
    if (api.onStream) unsubs.push(api.onStream((p) => setLiveDeltas((prev) => applySubagentStreamDelta(prev, p))))
    if (api.onTool) unsubs.push(api.onTool((p) => setLiveDeltas((prev) => applySubagentToolDelta(prev, p))))
    if (api.onProgress) unsubs.push(api.onProgress((p) => setLiveDeltas((prev) => applySubagentProgressDelta(prev, p))))
    return () => { unsubs.forEach((fn) => { try { fn() } catch {} }) }
  }, [])

  const loadLiveData = useCallback(async (clearStale = false) => {
    const seq = ++refreshSeqRef.current
    if (typeof window.electronAPI?.externalSessions?.list === 'function') {
      window.electronAPI.externalSessions.list({ limit: 8 })
        .then((rows) => { if (refreshSeqRef.current === seq && Array.isArray(rows)) setExtSessions(rows) })
        .catch(() => {})
    }
    if (clearStale) {
      setPrs([])
      setPrsError(null)
      setPrsExpanded(false)
      setIpcSubagents([])
      setLiveDeltas({})
      setSubsError(null)
    }

    // Pull Requests via non-blocking git:prs IPC
    const prsApi = window.electronAPI?.git?.prs
    if (typeof prsApi === 'function') {
      setPrsLoading(true)
      setPrsError(null)
      prsApi({ sessionId: sessionId ?? undefined, cwd: cwd ?? undefined, limit: 12, state: 'all' })
        .then((res) => {
          if (refreshSeqRef.current !== seq) return
          if (res?.success) {
            setPrsAvailable(Boolean(res.available))
            setPrs(normalizePullRequests(res.prs))
            setPrsError(null)
          } else {
            setPrsAvailable(Boolean(res?.available))
            setPrs([])
            setPrsError(res?.error || null)
          }
        })
        .catch(() => {
          if (refreshSeqRef.current !== seq) return
          setPrsAvailable(false)
          setPrs([])
        })
        .finally(() => {
          if (refreshSeqRef.current === seq) setPrsLoading(false)
        })
    } else {
      setPrsAvailable(false)
      setPrs([])
      setPrsLoading(false)
    }

    // Subagents: never leak other sessions' subagents into a brand-new unsaved chat
    if (sessionId == null) {
      setIpcSubagents([])
      setSubsLoading(false)
      setSubsError(null)
      return
    }
    const subApi = getSubagentApi()
    if (subApi?.list) {
      setSubsLoading(true)
      setSubsError(null)
      subApi.list({ parentSessionId: sessionId, includeCompleted: true })
        .then((rows) => {
          if (refreshSeqRef.current !== seq) return
          setIpcSubagents(Array.isArray(rows) ? rows : [])
        })
        .catch((err) => {
          if (refreshSeqRef.current !== seq) return
          setSubsError(err instanceof Error ? err.message : tr('workspace.subagents.load_failed', 'Failed to load subagents.', '加载子智能体失败'))
        })
        .finally(() => {
          if (refreshSeqRef.current === seq) setSubsLoading(false)
        })
    } else {
      setIpcSubagents([])
      setSubsLoading(false)
    }
  }, [sessionId, cwd])

  useEffect(() => {
    void loadLiveData(true)
  }, [loadLiveData])

  const mergedSubagents = useMemo<SubagentRecord[]>(() => {
    if (sessionId == null) return []
    const knownIds = new Set<string>()
    const knownChildSessions = new Set<number>()
    for (const raw of ipcSubagents) {
      if (!raw || typeof raw !== 'object') continue
      if (typeof raw.id === 'string' && raw.id) knownIds.add(raw.id)
      if (raw.childSessionId != null && Number.isFinite(Number(raw.childSessionId))) {
        knownChildSessions.add(Number(raw.childSessionId))
      }
    }
    for (const rec of flattenStoreSubagents(subagentsByMessage, sessionId)) {
      if (rec.id) knownIds.add(rec.id)
      if (rec.childSessionId != null) knownChildSessions.add(Number(rec.childSessionId))
    }
    const scopedDeltas: Record<string, Partial<SubagentRecord>> = {}
    for (const [id, patch] of Object.entries(liveDeltas)) {
      if (!id || !patch) continue
      const matchesParent = patch.parentSessionId != null && Number(patch.parentSessionId) === Number(sessionId)
      const matchesChild = patch.childSessionId != null && knownChildSessions.has(Number(patch.childSessionId))
      if (knownIds.has(id) || matchesChild || matchesParent) {
        scopedDeltas[id] = patch
      }
    }
    return mergeSubagentSources({
      ipcItems: ipcSubagents,
      storeByMessage: subagentsByMessage,
      liveDeltas: scopedDeltas,
      activeSessionId: sessionId,
      filterScope: 'current',
    })
  }, [ipcSubagents, subagentsByMessage, liveDeltas, sessionId])

  const runningSubagents = useMemo(
    () => mergedSubagents.filter((s) => isSubagentActive(s.status)).length,
    [mergedSubagents]
  )

  // Poll subagent.list while any subagent is active so terminal transitions
  // (done/failed/cancelled) settle even without a dedicated completion event.
  useEffect(() => {
    if (sessionId == null || runningSubagents === 0) return
    const subApi = getSubagentApi()
    if (!subApi?.list) return
    let cancelled = false
    const timer = window.setInterval(() => {
      const seq = refreshSeqRef.current
      subApi.list({ parentSessionId: sessionId, includeCompleted: true })
        .then((rows) => {
          if (cancelled || refreshSeqRef.current !== seq) return
          setIpcSubagents(Array.isArray(rows) ? rows : [])
        })
        .catch(() => {})
    }, 3000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [sessionId, runningSubagents])

  const artifacts = useMemo(() => extractArtifactsFromMessages(messages), [messages])

  const prSlice = useMemo(
    () => sliceWithOverflow(prs, OVERVIEW_DEFAULT_PR_LIMIT, prsExpanded),
    [prs, prsExpanded]
  )
  const subSlice = useMemo(
    () => sliceWithOverflow(mergedSubagents, OVERVIEW_DEFAULT_SUBAGENT_LIMIT, false),
    [mergedSubagents]
  )
  const artifactSlice = useMemo(
    () => sliceWithOverflow(artifacts, OVERVIEW_DEFAULT_ARTIFACT_LIMIT, artifactsExpanded),
    [artifacts, artifactsExpanded]
  )

  const wsName = extractWorkspaceBasename(cwd)
  const hasRepo = Boolean(branch)

  const handleCopyPath = useCallback(async () => {
    if (!cwd) return
    try {
      const write = window.electronAPI?.system?.clipboardWrite
      if (typeof write !== 'function') throw new Error('clipboard unavailable')
      const res = await write(cwd)
      if (res && typeof res === 'object' && 'ok' in res && !res.ok) {
        throw new Error('clipboard write failed')
      }
      toast(t('projects.overview.path_copied'), { type: 'success' })
    } catch {
      toast(t('common.copy_failed'), { type: 'error' })
    }
    setMenuOpen(false)
  }, [cwd, toast])

  const handleRevealExplorer = useCallback(async () => {
    if (!cwd) return
    try {
      await window.electronAPI?.system?.showItemInFolder?.(cwd)
    } catch {}
    setMenuOpen(false)
  }, [cwd])

  const handleOpenPr = useCallback(async (pr: OverviewPullRequest) => {
    if (!isSafeGitHubPrUrl(pr.url)) return
    try {
      window.open(pr.url, '_blank', 'noopener,noreferrer')
    } catch {
      try {
        const write = window.electronAPI?.system?.clipboardWrite
        if (typeof write === 'function') {
          const res = await write(pr.url)
          if (!res || typeof res !== 'object' || !('ok' in res) || res.ok) {
            toast(t('workspace.overview.pr_url_copied'), { type: 'success' })
          }
        }
      } catch {}
    }
  }, [toast])

  return (
    <div className={`h-full flex flex-col min-h-0 bg-[var(--bg-secondary)] text-[var(--text-primary)] ${className}`}>
      {/* Header */}
      <div className="h-10 shrink-0 flex items-center justify-between gap-2 px-3 border-b border-[var(--border)] bg-[var(--elevated-bg,var(--bg-primary))]">
        <h2
          className="text-[13px] font-semibold tracking-tight truncate"
          style={{ fontFamily: 'var(--heading-font, var(--font-sans))' }}
        >
          {t('workspace.overview.title')}
        </h2>

        <div className="flex items-center gap-0.5 shrink-0" ref={menuRef}>
          <button
            type="button"
            onClick={() => void loadLiveData(false)}
            disabled={prsLoading || subsLoading}
            aria-label={t('common.refresh')}
            title={t('common.refresh')}
            className={`h-6 w-6 inline-flex items-center justify-center rounded-[6px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] active:scale-95 motion-reduce:scale-100 motion-reduce:transform-none disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${FOCUS_RING}`}
          >
            <RefreshCw size={12} className={prsLoading || subsLoading ? 'animate-spin motion-reduce:animate-none' : ''} />
          </button>

          <div className="relative">
            <button
              type="button"
              onClick={() => setMenuOpen((v) => !v)}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              aria-label={t('workspace.overview.more')}
              className={`h-6 w-6 inline-flex items-center justify-center rounded-[6px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] active:scale-95 motion-reduce:scale-100 motion-reduce:transform-none disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${FOCUS_RING}`}
            >
              <MoreVertical size={13} />
            </button>
            {menuOpen && (
              <div
                role="menu"
                className="popover-enter-tr absolute right-0 top-7 z-40 min-w-[168px] py-1 rounded-[10px] border border-[var(--border)] bg-[var(--elevated-bg,var(--bg-primary))]"
                style={{ boxShadow: 'var(--shadow-md)' }}
              >
                {onToggleWideMode && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => { onToggleWideMode(); setMenuOpen(false) }}
                    className={MENU_ITEM}
                  >
                    <span>{wideMode ? tr('workspace.rail.compact', 'Compact width', '切回紧凑宽度') : tr('workspace.rail.expand', 'Wide width', '切换宽屏视图')}</span>
                  </button>
                )}
                {cwd && (
                  <>
                    <button type="button" role="menuitem" onClick={() => void handleCopyPath()} className={MENU_ITEM}>
                      <Copy size={12} className="shrink-0 text-[var(--text-muted)]" />
                      <span>{t('projects.overview.copy_path')}</span>
                    </button>
                    <button type="button" role="menuitem" onClick={() => void handleRevealExplorer()} className={MENU_ITEM}>
                      <FolderOpen size={12} className="shrink-0 text-[var(--text-muted)]" />
                      <span>{t('projects.overview.reveal_explorer')}</span>
                    </button>
                  </>
                )}
                {onClose && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => { setMenuOpen(false); onClose() }}
                    className={MENU_ITEM}
                  >
                    <span>{tr('workspace.rail.close', 'Close panel', '关闭面板')}</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Scrollable Overview content */}
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-2.5 py-2.5 space-y-3">
        <OverviewNeedsYouInbox items={needsYouItems} onSelectSession={(sid) => void selectSession(sid)} />
        {/* Primary AGY-style action list */}
        <OverviewQuickActions
          activeTab={activeTab}
          changesCount={changesCount}
          totalAdded={totalAdded}
          totalRemoved={totalRemoved}
          hasRepo={hasRepo}
          isClean={isClean}
          wsName={wsName}
          onSelectTab={onSelectTab}
          onOpenPlugins={onOpenPlugins}
        />

        {/* Pull Requests section */}
        <section className="pt-2 border-t border-[var(--border)] space-y-1">
          <div className={SECTION_HEADER}>
            <span className="flex items-center gap-1.5">
              <span>{t('workspace.overview.prs')}</span>
              {prs.length > 0 && <span className={COUNT_BADGE}>{prs.length}</span>}
            </span>
          </div>

          {prsLoading && prs.length === 0 ? (
            <div className="px-2 py-2 flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
              <Loader2 size={11} className="animate-spin motion-reduce:animate-none" />
              <span>{t('common.loading')}</span>
            </div>
          ) : !prsAvailable && prs.length === 0 ? (
            prsError && /unauthorized|permission|forbidden/i.test(prsError) ? (
              <div className="px-2 py-1.5 text-[11px] leading-relaxed" style={{ color: 'var(--error)' }}>{prsError}</div>
            ) : (
              <div className="px-2 py-1.5 text-[11px] text-[var(--text-muted)] leading-relaxed">
                {t('workspace.overview.prs_unavailable')}
              </div>
            )
          ) : prsError && prs.length === 0 ? (
            <div className="px-2 py-1.5 text-[11px] leading-relaxed" style={{ color: 'var(--error)' }}>{prsError}</div>
          ) : prs.length === 0 ? (
            <div className="px-2 py-1.5 text-[11px] text-[var(--text-muted)]">
              {t('workspace.overview.prs_empty')}
            </div>
          ) : (
            <div className="space-y-0.5">
              {prSlice.visible.map((pr) => {
                const stateLabel = localizePrStateLabel(pr.state, pr.isDraft)
                return (
                  <button
                    key={pr.number}
                    type="button"
                    onClick={() => void handleOpenPr(pr)}
                    disabled={!pr.url}
                    title={`#${pr.number} [${stateLabel}] ${pr.title}`}
                    aria-label={`#${pr.number} ${stateLabel}: ${pr.title}`}
                    className={LIST_ROW_BTN}
                  >
                    <PrStatusIcon state={pr.state} isDraft={pr.isDraft} />
                    <span className="font-mono text-[11px] tabular-nums text-[var(--text-muted)] shrink-0">#{pr.number}</span>
                    <span className="truncate flex-1 min-w-0">{pr.title}</span>
                    {pr.isDraft && (
                      <span className="font-mono text-[9.5px] px-1 rounded-[3px] border border-[var(--border)] text-[var(--text-muted)] shrink-0">
                        {t('workspace.overview.pr_draft')}
                      </span>
                    )}
                  </button>
                )
              })}
              {prs.length > OVERVIEW_DEFAULT_PR_LIMIT && (
                <button
                  type="button"
                  onClick={() => setPrsExpanded((v) => !v)}
                  className={`px-2 py-1 rounded-[6px] text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--elevated-bg,var(--bg-primary))] active:scale-[0.99] active:opacity-80 motion-reduce:scale-100 motion-reduce:transform-none disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${FOCUS_RING}`}
                >
                  {prsExpanded
                    ? tr('sidebar.show_less', 'Show less', '收起')
                    : t('workspace.overview.more_subagents', prs.length)}
                </button>
              )}
            </div>
          )}
        </section>

        {/* Subagents section */}
        <section className="pt-2 border-t border-[var(--border)] space-y-1">
          <div className={SECTION_HEADER}>
            <span className="flex items-center gap-1.5">
              <Bot size={12} className="shrink-0" />
              <span>{t('workspace.overview.subagents')}</span>
              <span className={COUNT_BADGE}>
                {runningSubagents > 0 && (
                  <span className="w-1.5 h-1.5 rounded-full mr-1 bg-[var(--success)] animate-pulse motion-reduce:animate-none" />
                )}
                {mergedSubagents.length}
              </span>
            </span>
            {mergedSubagents.length > 0 && (
              <button
                type="button"
                onClick={onOpenAgents}
                className={`text-[10.5px] font-medium text-[var(--text-muted)] hover:text-[var(--accent)] active:scale-[0.98] active:opacity-80 motion-reduce:scale-100 motion-reduce:transform-none disabled:opacity-40 disabled:cursor-not-allowed px-1 rounded-[4px] cursor-pointer ${FOCUS_RING}`}
              >
                {tr('workspace.quick.see_all', 'See all', '查看全部')}
              </button>
            )}
          </div>

          {subsLoading && mergedSubagents.length === 0 ? (
            <div className="px-2 py-2 flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
              <Loader2 size={11} className="animate-spin motion-reduce:animate-none" />
              <span>{t('common.loading')}</span>
            </div>
          ) : subsError && mergedSubagents.length === 0 ? (
            <div className="px-2 py-1.5 text-[11px]" style={{ color: 'var(--error)' }}>{subsError}</div>
          ) : mergedSubagents.length === 0 ? (
            <div className="px-2 py-1.5 text-[11px] text-[var(--text-muted)]">
              {tr('workspace.quick.no_subagents', 'No recent subagents in this session.', '当前会话暂无子智能体。')}
            </div>
          ) : (
            <div className="space-y-0.5">
              {subSlice.visible.map((sub) => (
                <button
                  key={sub.id}
                  type="button"
                  onClick={() => onInspectSubagent(sub.id)}
                  aria-label={`${sub.name} (${localizeSubagentStatusLabel(sub.status)})${sub.task ? `: ${sub.task}` : ''}`}
                  className={LIST_ROW_BTN}
                >
                  <SubagentIcon status={sub.status} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-[11.5px]">{sub.name}</span>
                    {sub.task && <span className="block truncate text-[10.5px] text-[var(--text-muted)]">{sub.task}</span>}
                  </span>
                </button>
              ))}
              {subSlice.hiddenCount > 0 && (
                <button
                  type="button"
                  onClick={onOpenAgents}
                  className={`px-2 py-1 rounded-[6px] text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--elevated-bg,var(--bg-primary))] active:scale-[0.99] active:opacity-80 motion-reduce:scale-100 motion-reduce:transform-none disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${FOCUS_RING}`}
                >
                  {t('workspace.overview.more_subagents', mergedSubagents.length)}
                </button>
              )}
            </div>
          )}
        </section>

        {/* Artifacts section */}
        <section className="pt-2 border-t border-[var(--border)] space-y-1">
          <div className={SECTION_HEADER}>
            <span className="flex items-center gap-1.5">
              <span>{t('workspace.overview.artifacts')}</span>
              <span className={COUNT_BADGE}>{artifacts.length}</span>
            </span>
          </div>

          {artifacts.length === 0 ? (
            <div className="px-2 py-1.5 text-[11px] text-[var(--text-muted)] leading-relaxed">
              {t('workspace.overview.artifacts_empty')}
            </div>
          ) : (
            <div className="space-y-0.5">
              {artifactSlice.visible.map((art) => (
                <button
                  key={art.id}
                  type="button"
                  onClick={() => onOpenArtifact({
                    kind: art.kind,
                    title: art.title,
                    content: art.content,
                    language: art.language,
                    sourceMessageId: art.messageId,
                  })}
                  className={LIST_ROW_BTN}
                >
                  <ArtifactIcon kind={art.kind} />
                  <span className="truncate flex-1 min-w-0 font-medium text-[11.5px]">{art.title}</span>
                  <span className="font-mono text-[9.5px] text-[var(--text-muted)] shrink-0">{getArtifactKindLabel(art.kind)}</span>
                </button>
              ))}
              {artifacts.length > OVERVIEW_DEFAULT_ARTIFACT_LIMIT && (
                <button
                  type="button"
                  onClick={() => setArtifactsExpanded((v) => !v)}
                  className={`px-2 py-1 rounded-[6px] text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--elevated-bg,var(--bg-primary))] active:scale-[0.99] active:opacity-80 motion-reduce:scale-100 motion-reduce:transform-none disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${FOCUS_RING}`}
                >
                  {artifactsExpanded
                    ? tr('sidebar.show_less', 'Show less', '收起')
                    : t('workspace.overview.more_artifacts', artifacts.length)}
                </button>
              )}
            </div>
          )}
        </section>

        {/* Compact Workspace / Session snapshot card */}
        <OverviewSnapshotCard
          branch={branch}
          cwd={cwd}
          isClean={isClean}
          changesCount={changesCount}
          messageCount={messages.length}
          onCopyPath={() => void handleCopyPath()}
        />
        <OverviewExternalSessionsSection
          sessions={extSessions}
          expanded={extExpanded}
          onToggle={() => setExtExpanded((v) => !v)}
          onOpen={openExternalSession}
        />
      </div>
      {extPreview && (
        <ExternalSessionPreviewModal
          session={extPreview}
          messages={extMessages}
          loading={extLoading}
          error={extError}
          onClose={() => setExtPreview(null)}
        />
      )}
    </div>
  )
}
