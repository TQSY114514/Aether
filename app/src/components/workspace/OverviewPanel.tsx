// ─────────────────────────────────────────────────────────────────────────────
// app/src/components/workspace/OverviewPanel.tsx
//
// AGY-inspired Overview panel for the right-hand Workspace Rail combining:
//   - Primary quick actions (Review, Files, Terminal, Plugins)
//   - Live Pull Requests list (via async `git:prs` IPC with graceful fallback)
//   - Live Subagents list (reusing `subagent.list` + store stream state)
//   - Session Artifacts list (reusing `extractArtifactsFromMessages`)
//   - Compact workspace / Git snapshot card
// ─────────────────────────────────────────────────────────────────────────────

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle, AlertTriangle, Ban, Bot, CheckCircle2, ChevronRight, Code2, Copy,
  FileDiff, FileText, FolderOpen, GitBranch, GitMerge, GitPullRequest,
  GitPullRequestClosed, Image as ImageIcon, Loader2, MoreVertical, Puzzle,
  RefreshCw, Table2, Terminal, Workflow,
} from 'lucide-react'
import { useStore } from '@/store'
import { useUI } from '@/components/ui/feedback'
import { getLang, t } from '@/utils/i18n'
import {
  getSubagentApi, getSubagentStatusTone, isSubagentActive, mergeSubagentSources,
  type SubagentRecord,
} from './agentsHelpers'
import {
  extractArtifactsFromMessages,
  type ExtractedArtifact, type PreviewTarget, type WorkspaceTab,
} from './workspaceState'
import {
  extractWorkspaceBasename, getArtifactKindLabel, getPrStateTone, isSafeGitHubPrUrl,
  normalizePullRequests, OVERVIEW_DEFAULT_ARTIFACT_LIMIT, OVERVIEW_DEFAULT_PR_LIMIT,
  OVERVIEW_DEFAULT_SUBAGENT_LIMIT, sliceWithOverflow,
  type OverviewPullRequest,
} from './overviewHelpers'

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
  className?: string
}

function tr(key: string, en: string, zh: string, ...args: (string | number)[]): string {
  const resolved = t(key, ...args)
  if (resolved !== key) return resolved
  const tpl = getLang().startsWith('zh') ? zh : en
  return args.length ? tpl.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)] ?? '')) : tpl
}

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none'

const SECTION_HEADER =
  'flex items-center justify-between gap-2 px-1 py-1 text-[11px] font-medium text-[var(--text-secondary)]'

const COUNT_BADGE =
  'px-1.5 min-w-[18px] h-4 inline-flex items-center justify-center rounded-[4px] bg-[var(--bg-primary)] border border-[var(--border)] text-[10px] font-mono tabular-nums text-[var(--text-secondary)]'

const LIST_ROW_BTN =
  `w-full flex items-center gap-2 px-2 py-1.5 rounded-[6px] text-left text-[12px] text-[var(--text-primary)] hover:bg-[var(--elevated-bg,var(--bg-primary))] active:scale-[0.99] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${FOCUS_RING}`

const QUICK_NAV_BTN =
  `w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[6px] border text-left text-[12.5px] font-medium active:scale-[0.99] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${FOCUS_RING}`

const MENU_ITEM =
  `w-full flex items-center gap-2 px-2.5 py-1.5 text-left text-[11.5px] text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] active:opacity-80 cursor-pointer ${FOCUS_RING}`

function PrStatusIcon({ state, isDraft }: { state: string; isDraft?: boolean }) {
  const tone = getPrStateTone(state, isDraft)
  const color = tone === 'success'
    ? 'var(--success)'
    : tone === 'accent'
      ? 'var(--accent)'
      : tone === 'error'
        ? 'var(--error)'
        : 'var(--text-muted)'
  const upper = String(state || '').toUpperCase()
  if (upper === 'MERGED') return <GitMerge size={13} className="shrink-0" style={{ color }} />
  if (upper === 'CLOSED') return <GitPullRequestClosed size={13} className="shrink-0" style={{ color }} />
  return <GitPullRequest size={13} className="shrink-0" style={{ color }} />
}

function SubagentIcon({ status }: { status: string }) {
  const tone = getSubagentStatusTone(status)
  if (tone === 'accent') return <Loader2 size={12} className="animate-spin motion-reduce:animate-none shrink-0" style={{ color: 'var(--accent)' }} />
  if (tone === 'warning') return <AlertTriangle size={12} className="shrink-0" style={{ color: 'var(--warning)' }} />
  if (tone === 'success') return <CheckCircle2 size={12} className="shrink-0" style={{ color: 'var(--success)' }} />
  if (tone === 'error') return <AlertCircle size={12} className="shrink-0" style={{ color: 'var(--error)' }} />
  return <Ban size={12} className="shrink-0" style={{ color: 'var(--text-muted)' }} />
}

function ArtifactIcon({ kind }: { kind: ExtractedArtifact['kind'] }) {
  if (kind === 'html') return <Code2 size={13} className="shrink-0 text-[var(--accent)]" />
  if (kind === 'svg') return <ImageIcon size={13} className="shrink-0 text-[var(--text-secondary)]" />
  if (kind === 'mermaid') return <Workflow size={13} className="shrink-0 text-[var(--text-secondary)]" />
  if (kind === 'csv') return <Table2 size={13} className="shrink-0 text-[var(--text-secondary)]" />
  return <FileText size={13} className="shrink-0 text-[var(--text-secondary)]" />
}

export default function OverviewPanel({
  sessionId, cwd, branch, isClean = true, changesCount = 0, totalAdded = 0, totalRemoved = 0,
  activeTab, wideMode, onSelectTab, onOpenAgents, onInspectSubagent, onOpenArtifact,
  onOpenPlugins, onToggleWideMode, className = '',
}: OverviewPanelProps) {
  const messages = useStore((s) => s.messages)
  const subagentsByMessage = useStore((s) => s.subagentsByMessage)
  const { toast } = useUI()

  const [prs, setPrs] = useState<OverviewPullRequest[]>([])
  const [prsLoading, setPrsLoading] = useState(false)
  const [prsAvailable, setPrsAvailable] = useState(true)
  const [prsError, setPrsError] = useState<string | null>(null)
  const [prsExpanded, setPrsExpanded] = useState(false)

  const [ipcSubagents, setIpcSubagents] = useState<Array<Record<string, any>>>([])
  const [subsLoading, setSubsLoading] = useState(false)
  const [subsError, setSubsError] = useState<string | null>(null)
  const [artifactsExpanded, setArtifactsExpanded] = useState(false)

  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const refreshSeqRef = useRef(0)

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

  const loadLiveData = useCallback(async () => {
    const seq = ++refreshSeqRef.current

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

    // Subagents via subagent.list IPC
    const subApi = getSubagentApi()
    if (subApi?.list) {
      setSubsLoading(true)
      setSubsError(null)
      subApi.list({ parentSessionId: sessionId ?? undefined, includeCompleted: true })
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
    void loadLiveData()
  }, [loadLiveData])

  const mergedSubagents = useMemo<SubagentRecord[]>(() => mergeSubagentSources({
    ipcItems: ipcSubagents,
    storeByMessage: subagentsByMessage,
    liveDeltas: {},
    activeSessionId: sessionId ?? null,
    filterScope: sessionId != null ? 'current' : 'all',
  }), [ipcSubagents, subagentsByMessage, sessionId])

  const runningSubagents = useMemo(
    () => mergedSubagents.filter((s) => isSubagentActive(s.status)).length,
    [mergedSubagents]
  )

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

  const handleCopyPath = useCallback(async () => {
    if (!cwd) return
    try {
      await window.electronAPI?.system?.clipboardWrite?.(cwd)
      toast(tr('projects.overview.path_copied', 'Workspace path copied', '已复制工作区路径'), { type: 'success' })
    } catch {
      toast(tr('common.copy_failed', 'Copy failed', '复制失败'), { type: 'error' })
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
        await window.electronAPI?.system?.clipboardWrite?.(pr.url)
        toast(tr('workspace.overview.pr_url_copied', 'PR URL copied', '已复制 PR 链接'), { type: 'success' })
      } catch {}
    }
  }, [toast])

  return (
    <div className={`h-full flex flex-col min-h-0 bg-[var(--bg-secondary)] text-[var(--text-primary)] ${className}`}>
      {/* Header */}
      <div className="shrink-0 flex items-center justify-between gap-2 px-3 py-2 border-b border-[var(--border)] bg-[var(--elevated-bg,var(--bg-primary))]">
        <h2
          className="text-[13px] font-semibold tracking-tight truncate"
          style={{ fontFamily: 'var(--heading-font, var(--font-sans))' }}
        >
          {tr('workspace.overview.title', 'Overview', '概览')}
        </h2>

        <div className="flex items-center gap-0.5 shrink-0" ref={menuRef}>
          <button
            type="button"
            onClick={() => void loadLiveData()}
            disabled={prsLoading || subsLoading}
            aria-label={tr('common.refresh', 'Refresh', '刷新')}
            title={tr('common.refresh', 'Refresh', '刷新')}
            className={`h-6 w-6 inline-flex items-center justify-center rounded-[6px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] active:scale-95 disabled:opacity-40 cursor-pointer ${FOCUS_RING}`}
          >
            <RefreshCw size={12} className={prsLoading || subsLoading ? 'animate-spin motion-reduce:animate-none' : ''} />
          </button>

          <div className="relative">
            <button
              type="button"
              onClick={() => setMenuOpen((v) => !v)}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              aria-label={tr('workspace.overview.more', 'More actions', '更多操作')}
              className={`h-6 w-6 inline-flex items-center justify-center rounded-[6px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] active:scale-95 cursor-pointer ${FOCUS_RING}`}
            >
              <MoreVertical size={13} />
            </button>
            {menuOpen && (
              <div
                role="menu"
                className="absolute right-0 top-7 z-40 min-w-[168px] py-1 rounded-[10px] border border-[var(--border)] bg-[var(--elevated-bg,var(--bg-primary))]"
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
                      <span>{tr('projects.overview.copy_path', 'Copy Path', '复制路径')}</span>
                    </button>
                    <button type="button" role="menuitem" onClick={() => void handleRevealExplorer()} className={MENU_ITEM}>
                      <FolderOpen size={12} className="shrink-0 text-[var(--text-muted)]" />
                      <span>{tr('projects.overview.reveal_explorer', 'Reveal in File Explorer', '在文件管理器中打开')}</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Scrollable Overview content */}
      <div className="flex-1 min-h-0 overflow-y-auto px-2.5 py-2.5 space-y-3">
        {/* Primary AGY-style action list */}
        <section aria-label={tr('workspace.overview.actions', 'Quick Actions', '快捷入口')} className="space-y-1">
          <button
            type="button"
            onClick={() => onSelectTab('changes')}
            className={QUICK_NAV_BTN}
            style={{
              backgroundColor: activeTab === 'changes' || changesCount > 0 ? 'var(--elevated-bg, var(--bg-primary))' : 'transparent',
              borderColor: activeTab === 'changes' ? 'var(--accent)' : 'var(--border)',
              color: 'var(--text-primary)',
            }}
          >
            <span className="flex items-center gap-2 min-w-0">
              <FileDiff size={14} className="shrink-0 text-[var(--accent)]" />
              <span className="truncate">{tr('workspace.overview.review', 'Review', '审查')}</span>
            </span>
            {changesCount > 0 ? (
              <span className="flex items-center gap-1.5 font-mono text-[10.5px] tabular-nums shrink-0">
                {totalAdded > 0 && <span style={{ color: 'var(--success)' }}>+{totalAdded}</span>}
                {totalRemoved > 0 && <span style={{ color: 'var(--error)' }}>-{totalRemoved}</span>}
                <span className={COUNT_BADGE}>{changesCount}</span>
              </span>
            ) : (
              <span className="font-mono text-[10.5px] text-[var(--text-muted)] shrink-0">
                {tr('projects.overview.git_clean', 'Clean', '干净')}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => onSelectTab('files')}
            className={QUICK_NAV_BTN}
            style={{ backgroundColor: 'transparent', borderColor: 'transparent', color: 'var(--text-primary)' }}
          >
            <span className="flex items-center gap-2 min-w-0">
              <FolderOpen size={14} className="shrink-0 text-[var(--text-secondary)]" />
              <span className="truncate">{tr('workspace.overview.files', 'Files', '文件')}</span>
            </span>
            {wsName && <span className="font-mono text-[10.5px] text-[var(--text-muted)] truncate max-w-[120px]">{wsName}</span>}
          </button>

          <button
            type="button"
            onClick={() => onSelectTab('terminal')}
            className={QUICK_NAV_BTN}
            style={{ backgroundColor: 'transparent', borderColor: 'transparent', color: 'var(--text-primary)' }}
          >
            <span className="flex items-center gap-2 min-w-0">
              <Terminal size={14} className="shrink-0 text-[var(--text-secondary)]" />
              <span className="truncate">{tr('workspace.overview.terminal', 'Terminal', '终端')}</span>
            </span>
            <span className="font-mono text-[10px] text-[var(--text-muted)] shrink-0">Ctrl+J</span>
          </button>

          <button
            type="button"
            onClick={onOpenPlugins}
            className={QUICK_NAV_BTN}
            style={{ backgroundColor: 'transparent', borderColor: 'transparent', color: 'var(--text-primary)' }}
          >
            <span className="flex items-center gap-2 min-w-0">
              <Puzzle size={14} className="shrink-0 text-[var(--text-secondary)]" />
              <span className="truncate">{tr('workspace.quick.plugins', 'Plugins', '插件')}</span>
            </span>
            <ChevronRight size={13} className="shrink-0 text-[var(--text-muted)]" />
          </button>
        </section>

        {/* Pull Requests section */}
        <section className="pt-2 border-t border-[var(--border)] space-y-1">
          <div className={SECTION_HEADER}>
            <span className="flex items-center gap-1.5">
              <span>{tr('workspace.overview.prs', 'Pull Request', 'Pull Request')}</span>
              {prs.length > 0 && <span className={COUNT_BADGE}>{prs.length}</span>}
            </span>
          </div>

          {prsLoading && prs.length === 0 ? (
            <div className="px-2 py-2 flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
              <Loader2 size={11} className="animate-spin motion-reduce:animate-none" />
              <span>{tr('common.loading', 'Loading...', '加载中...')}</span>
            </div>
          ) : !prsAvailable && prs.length === 0 ? (
            <div className="px-2 py-1.5 text-[11px] text-[var(--text-muted)] leading-relaxed">
              {tr('workspace.overview.prs_unavailable', 'Connect a GitHub repo with gh CLI to list pull requests.', '绑定 GitHub 仓库并登录 gh CLI 后可查看 Pull Request。')}
            </div>
          ) : prsError && prs.length === 0 ? (
            <div className="px-2 py-1.5 text-[11px]" style={{ color: 'var(--error)' }}>{prsError}</div>
          ) : prs.length === 0 ? (
            <div className="px-2 py-1.5 text-[11px] text-[var(--text-muted)]">
              {tr('workspace.overview.prs_empty', 'No pull requests found.', '暂无 Pull Request。')}
            </div>
          ) : (
            <div className="space-y-0.5">
              {prSlice.visible.map((pr) => (
                <button
                  key={pr.number}
                  type="button"
                  onClick={() => void handleOpenPr(pr)}
                  disabled={!pr.url}
                  title={`#${pr.number} ${pr.title}`}
                  className={LIST_ROW_BTN}
                >
                  <PrStatusIcon state={pr.state} isDraft={pr.isDraft} />
                  <span className="font-mono text-[11px] tabular-nums text-[var(--text-muted)] shrink-0">#{pr.number}</span>
                  <span className="truncate flex-1 min-w-0">{pr.title}</span>
                </button>
              ))}
              {prs.length > OVERVIEW_DEFAULT_PR_LIMIT && (
                <button
                  type="button"
                  onClick={() => setPrsExpanded((v) => !v)}
                  className={`px-2 py-1 rounded-[6px] text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--elevated-bg,var(--bg-primary))] cursor-pointer ${FOCUS_RING}`}
                >
                  {prsExpanded
                    ? tr('sidebar.show_less', 'Show less', '收起')
                    : tr('workspace.quick.see_all', 'See all ({0})', '查看全部 ({0})', prs.length)}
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
              <span>{tr('workspace.overview.subagents', 'Subagents', '子智能体')}</span>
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
                className={`text-[10.5px] font-medium text-[var(--text-muted)] hover:text-[var(--accent)] px-1 rounded-[4px] cursor-pointer ${FOCUS_RING}`}
              >
                {tr('workspace.quick.see_all', 'See all', '查看全部')}
              </button>
            )}
          </div>

          {subsLoading && mergedSubagents.length === 0 ? (
            <div className="px-2 py-2 flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
              <Loader2 size={11} className="animate-spin motion-reduce:animate-none" />
              <span>{tr('common.loading', 'Loading...', '加载中...')}</span>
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
                  className={`px-2 py-1 rounded-[6px] text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--elevated-bg,var(--bg-primary))] cursor-pointer ${FOCUS_RING}`}
                >
                  {tr('workspace.overview.more_subagents', 'See all {0}', '查看全部 {0}', mergedSubagents.length)}
                </button>
              )}
            </div>
          )}
        </section>

        {/* Artifacts section */}
        <section className="pt-2 border-t border-[var(--border)] space-y-1">
          <div className={SECTION_HEADER}>
            <span className="flex items-center gap-1.5">
              <span>{tr('workspace.overview.artifacts', 'Artifacts', '产物')}</span>
              <span className={COUNT_BADGE}>{artifacts.length}</span>
            </span>
          </div>

          {artifacts.length === 0 ? (
            <div className="px-2 py-1.5 text-[11px] text-[var(--text-muted)] leading-relaxed">
              {tr('workspace.overview.artifacts_empty', 'HTML, SVG, Mermaid, CSV, and Markdown docs from this session appear here.', '会话中生成的 HTML、SVG、Mermaid、CSV 与 Markdown 文档会集中出现在这里。')}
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
                  className={`px-2 py-1 rounded-[6px] text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--elevated-bg,var(--bg-primary))] cursor-pointer ${FOCUS_RING}`}
                >
                  {artifactsExpanded
                    ? tr('sidebar.show_less', 'Show less', '收起')
                    : tr('workspace.overview.more_artifacts', 'Show all {0}', '显示全部 {0}', artifacts.length)}
                </button>
              )}
            </div>
          )}
        </section>

        {/* Compact Workspace / Session snapshot card */}
        <section className="pt-2 border-t border-[var(--border)]">
          <div className="p-2.5 rounded-[10px] border border-[var(--border)] bg-[var(--elevated-bg,var(--bg-primary))] space-y-1.5 text-[11px]">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 font-mono text-[10.5px] text-[var(--text-muted)]">
                <GitBranch size={11} className="shrink-0" />
                <span>{branch || tr('workspace.overview.no_repo', 'No repo', '无仓库')}</span>
              </span>
              <span
                className="font-mono text-[10px]"
                style={{ color: branch ? (isClean ? 'var(--success)' : 'var(--warning)') : 'var(--text-muted)' }}
              >
                {branch
                  ? (isClean ? tr('projects.overview.git_clean', 'Clean', '干净') : tr('projects.overview.git_modified', '{0} modified', '{0} 个未提交', changesCount))
                  : `${messages.length} msgs`}
              </span>
            </div>
            {cwd && (
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[10.5px] text-[var(--text-secondary)] truncate" title={cwd}>{cwd}</span>
                <button
                  type="button"
                  onClick={() => void handleCopyPath()}
                  aria-label={tr('projects.overview.copy_path', 'Copy Path', '复制路径')}
                  className={`p-1 rounded-[4px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] shrink-0 cursor-pointer ${FOCUS_RING}`}
                >
                  <Copy size={11} />
                </button>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  )
}
