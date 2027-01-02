// ─────────────────────────────────────────────────────────────────────────────
// app/src/components/workspace/OverviewSections.tsx
//
// Presentational helpers and sub-sections extracted from OverviewPanel.tsx
// to keep both modules compact and under the component line-count ratchet.
// ─────────────────────────────────────────────────────────────────────────────

import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  AlertCircle, AlertTriangle, Ban, CheckCircle2, ChevronRight, Code2, Copy,
  FileDiff, FileText, FolderOpen, GitBranch, GitMerge, GitPullRequest,
  GitPullRequestClosed, GitPullRequestDraft, Image as ImageIcon, Loader2,
  Puzzle, Table2, Terminal, Workflow, X,
} from 'lucide-react'
import { getLang, t } from '@/utils/i18n'
import { classifySubagentStatus, getSubagentStatusTone } from './agentsHelpers'
import { type ExtractedArtifact, type WorkspaceTab } from './workspaceState'
import { getPrStateLabel, getPrStateTone } from './overviewHelpers'

export function tr(key: string, en: string, zh: string, ...args: (string | number)[]): string {
  const resolved = t(key, ...args)
  if (resolved !== key) return resolved
  const tpl = getLang().startsWith('zh') ? zh : en
  return args.length ? tpl.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)] ?? '')) : tpl
}

export function localizePrStateLabel(state: string, isDraft?: boolean): string {
  const upper = String(state || '').toUpperCase()
  if (upper === 'MERGED') return tr('workspace.overview.pr_merged', 'Merged', '已合并')
  if (upper === 'CLOSED') return tr('workspace.overview.pr_closed', 'Closed', '已关闭')
  if (upper === 'OPEN') {
    return isDraft
      ? tr('workspace.overview.pr_draft', 'Draft', '草稿')
      : tr('workspace.overview.pr_open', 'Open', '进行中')
  }
  return getPrStateLabel(state, isDraft)
}

export function localizeSubagentStatusLabel(status?: string | null): string {
  const raw = String(status || '').trim().toLowerCase()
  if (raw === 'swapping_model') return tr('workspace.subagents.status_swapping', 'Swapping Model', '切换模型中')
  if (raw === 'timeout') return tr('workspace.subagents.status_timeout', 'Timeout', '已超时')
  switch (classifySubagentStatus(status)) {
    case 'stalled': return tr('workspace.subagents.status_stalled', 'Stalled', '疑似卡住')
    case 'done': return tr('workspace.subagents.status_completed', 'Completed', '已完成')
    case 'error': return tr('workspace.subagents.status_failed', 'Failed', '已失败')
    case 'cancelled': return tr('workspace.subagents.status_cancelled', 'Cancelled', '已取消')
    default: return tr('workspace.subagents.status_running', 'Running', '运行中')
  }
}

export const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-[background-color,border-color,color,opacity,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] motion-reduce:transition-none'

export const SECTION_HEADER =
  'flex items-center justify-between gap-2 px-1 py-1 text-[11px] font-medium text-[var(--text-secondary)]'

export const COUNT_BADGE =
  'px-1.5 min-w-[18px] h-4 inline-flex items-center justify-center rounded-[4px] bg-[var(--bg-primary)] border border-[var(--border)] text-[10px] font-mono tabular-nums text-[var(--text-secondary)]'

export const LIST_ROW_BTN =
  `w-full flex items-center gap-2 px-2 py-1.5 rounded-[6px] text-left text-[12px] text-[var(--text-primary)] hover:bg-[var(--elevated-bg,var(--bg-primary))] active:scale-[0.985] motion-reduce:scale-100 motion-reduce:transform-none disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${FOCUS_RING}`

export const QUICK_NAV_BTN =
  `w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[6px] border text-left text-[12.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--elevated-bg,var(--bg-primary))] hover:border-[var(--border)] active:scale-[0.985] motion-reduce:scale-100 motion-reduce:transform-none disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${FOCUS_RING}`

export const MENU_ITEM =
  `w-full flex items-center gap-2 px-2.5 py-1.5 text-left text-[11.5px] text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] active:scale-[0.99] active:opacity-80 motion-reduce:scale-100 motion-reduce:transform-none disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${FOCUS_RING}`

export function PrStatusIcon({ state, isDraft }: { state: string; isDraft?: boolean }) {
  const tone = getPrStateTone(state, isDraft)
  const color = tone === 'success'
    ? 'var(--success)'
    : tone === 'accent'
      ? 'var(--accent)'
      : tone === 'error'
        ? 'var(--error)'
        : 'var(--text-muted)'
  const upper = String(state || '').toUpperCase()
  if (upper === 'MERGED') return <GitMerge size={13} aria-hidden="true" className="shrink-0" style={{ color }} />
  if (upper === 'CLOSED') return <GitPullRequestClosed size={13} aria-hidden="true" className="shrink-0" style={{ color }} />
  if (isDraft) return <GitPullRequestDraft size={13} aria-hidden="true" className="shrink-0" style={{ color }} />
  return <GitPullRequest size={13} aria-hidden="true" className="shrink-0" style={{ color }} />
}

export function SubagentIcon({ status }: { status: string }) {
  const tone = getSubagentStatusTone(status)
  if (tone === 'accent') return <Loader2 size={12} aria-hidden="true" className="animate-spin motion-reduce:animate-none shrink-0" style={{ color: 'var(--accent)' }} />
  if (tone === 'warning') return <AlertTriangle size={12} aria-hidden="true" className="shrink-0" style={{ color: 'var(--warning)' }} />
  if (tone === 'success') return <CheckCircle2 size={12} aria-hidden="true" className="shrink-0" style={{ color: 'var(--success)' }} />
  if (tone === 'error') return <AlertCircle size={12} aria-hidden="true" className="shrink-0" style={{ color: 'var(--error)' }} />
  return <Ban size={12} aria-hidden="true" className="shrink-0" style={{ color: 'var(--text-muted)' }} />
}

export function ArtifactIcon({ kind }: { kind: ExtractedArtifact['kind'] }) {
  if (kind === 'html') return <Code2 size={13} aria-hidden="true" className="shrink-0 text-[var(--accent)]" />
  if (kind === 'svg') return <ImageIcon size={13} aria-hidden="true" className="shrink-0 text-[var(--text-secondary)]" />
  if (kind === 'mermaid') return <Workflow size={13} aria-hidden="true" className="shrink-0 text-[var(--text-secondary)]" />
  if (kind === 'csv') return <Table2 size={13} aria-hidden="true" className="shrink-0 text-[var(--text-secondary)]" />
  return <FileText size={13} aria-hidden="true" className="shrink-0 text-[var(--text-secondary)]" />
}

export interface OverviewQuickActionsProps {
  activeTab?: WorkspaceTab
  changesCount: number
  totalAdded: number
  totalRemoved: number
  hasRepo: boolean
  isClean: boolean
  wsName: string | null
  onSelectTab: (tab: WorkspaceTab) => void
  onOpenPlugins: () => void
}

export function OverviewQuickActions({
  activeTab, changesCount, totalAdded, totalRemoved, hasRepo, isClean, wsName,
  onSelectTab, onOpenPlugins,
}: OverviewQuickActionsProps) {
  return (
    <section aria-label={t('workspace.overview.actions')} className="grid grid-cols-1 @[360px]/rail:grid-cols-2 gap-1">
      <button
        type="button"
        onClick={() => onSelectTab('changes')}
        title={changesCount > 0 ? `+${totalAdded} -${totalRemoved} (${changesCount})` : undefined}
        className={`${QUICK_NAV_BTN} ${
          activeTab === 'changes'
            ? 'bg-[var(--elevated-bg,var(--bg-primary))] border-[var(--accent)] hover:border-[var(--accent)]'
            : changesCount > 0
              ? 'bg-[var(--elevated-bg,var(--bg-primary))] border-[var(--border)] hover:border-[var(--accent)]'
              : 'bg-transparent border-[var(--border)] hover:border-[var(--accent)]'
        }`}
      >
        <span className="flex items-center gap-2 min-w-0">
          <FileDiff size={14} className="shrink-0 text-[var(--accent)]" />
          <span className="truncate">{t('workspace.overview.review')}</span>
        </span>
        {changesCount > 0 ? (
          <span className="flex items-center gap-1.5 font-mono text-[10.5px] tabular-nums shrink-0">
            {totalAdded > 0 && <span className="@[360px]/rail:sr-only @[440px]/rail:not-sr-only" style={{ color: 'var(--success)' }}>+{totalAdded}</span>}
            {totalRemoved > 0 && <span className="@[360px]/rail:sr-only @[440px]/rail:not-sr-only" style={{ color: 'var(--error)' }}>-{totalRemoved}</span>}
            <span className={COUNT_BADGE}>{changesCount}</span>
          </span>
        ) : hasRepo && isClean ? (
          <span className="font-mono text-[10.5px] text-[var(--text-muted)] shrink-0">
            {t('projects.overview.git_clean')}
          </span>
        ) : null}
      </button>

      <button
        type="button"
        onClick={() => onSelectTab('files')}
        className={`${QUICK_NAV_BTN} bg-transparent border-transparent @[360px]/rail:bg-[var(--elevated-bg,var(--bg-primary))] @[360px]/rail:border-[var(--border)] hover:border-[var(--accent)]`}
      >
        <span className="flex items-center gap-2 min-w-0">
          <FolderOpen size={14} className="shrink-0 text-[var(--text-secondary)]" />
          <span className="truncate">{t('workspace.overview.files')}</span>
        </span>
        {wsName && <span className="font-mono text-[10.5px] text-[var(--text-muted)] truncate max-w-[120px]">{wsName}</span>}
      </button>

      <button
        type="button"
        onClick={() => onSelectTab('terminal')}
        className={`${QUICK_NAV_BTN} bg-transparent border-transparent @[360px]/rail:bg-[var(--elevated-bg,var(--bg-primary))] @[360px]/rail:border-[var(--border)] hover:border-[var(--accent)]`}
      >
        <span className="flex items-center gap-2 min-w-0">
          <Terminal size={14} className="shrink-0 text-[var(--text-secondary)]" />
          <span className="truncate">{t('workspace.overview.terminal')}</span>
        </span>
        <span className="font-mono text-[10px] text-[var(--text-muted)] shrink-0">Ctrl+J</span>
      </button>

      <button
        type="button"
        onClick={onOpenPlugins}
        className={`${QUICK_NAV_BTN} bg-transparent border-transparent @[360px]/rail:bg-[var(--elevated-bg,var(--bg-primary))] @[360px]/rail:border-[var(--border)] hover:border-[var(--accent)]`}
      >
        <span className="flex items-center gap-2 min-w-0">
          <Puzzle size={14} className="shrink-0 text-[var(--text-secondary)]" />
          <span className="truncate">{tr('workspace.quick.plugins', 'Plugins', '插件')}</span>
        </span>
        <ChevronRight size={13} className="shrink-0 text-[var(--text-muted)]" />
      </button>
    </section>
  )
}

export interface OverviewSnapshotCardProps {
  branch?: string | null
  cwd?: string | null
  isClean: boolean
  changesCount: number
  messageCount: number
  onCopyPath: () => void
}

export function OverviewSnapshotCard({
  branch, cwd, isClean, changesCount, messageCount, onCopyPath,
}: OverviewSnapshotCardProps) {
  return (
    <section className="pt-2 border-t border-[var(--border)]">
      <div className="p-2.5 rounded-[10px] border border-[var(--border)] bg-[var(--elevated-bg,var(--bg-primary))] space-y-1.5 text-[11px]">
        <div className="flex items-center justify-between gap-2 min-w-0">
          <span className="inline-flex items-center gap-1 font-mono text-[10.5px] text-[var(--text-muted)] min-w-0 flex-1">
            <GitBranch size={11} className="shrink-0" />
            <span className="truncate" title={branch || undefined}>{branch || t('workspace.overview.no_repo')}</span>
          </span>
          <span
            className="font-mono text-[10px] shrink-0"
            style={{ color: branch ? (isClean && changesCount === 0 ? 'var(--success)' : 'var(--warning)') : 'var(--text-muted)' }}
          >
            {branch
              ? (isClean && changesCount === 0 ? t('projects.overview.git_clean') : t('projects.overview.git_modified', changesCount))
              : t('workspace.overview.msgs', messageCount)}
          </span>
        </div>
        {cwd && (
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[10.5px] text-[var(--text-secondary)] truncate" title={cwd}>{cwd}</span>
            <button
              type="button"
              onClick={onCopyPath}
              aria-label={t('projects.overview.copy_path')}
              className={`p-1 rounded-[4px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] active:scale-95 active:opacity-80 motion-reduce:scale-100 motion-reduce:transform-none disabled:opacity-40 disabled:cursor-not-allowed shrink-0 cursor-pointer ${FOCUS_RING}`}
            >
              <Copy size={11} />
            </button>
          </div>
        )}
      </div>
    </section>
  )
}

export interface NeedsYouItem {
  id: string
  kind: 'permission' | 'question' | 'interrupted' | 'ready'
  sessionId: number
  sessionTitle: string
  label: string
  subagentId?: string
  reasonTag?: string
}

function getNeedsYouDotColor(kind: NeedsYouItem['kind']): string {
  if (kind === 'permission' || kind === 'interrupted') return 'var(--error)'
  if (kind === 'question') return 'var(--warning)'
  return 'var(--success)'
}

function getNeedsYouReasonLabel(kind: NeedsYouItem['kind'], tag?: string): string {
  if (tag === 'quota') return tr('workspace.overview.reason_quota', 'Quota', '限额')
  if (tag === 'timeout') return tr('workspace.overview.reason_timeout', 'Timeout', '超时')
  if (tag === 'stalled') return tr('workspace.overview.reason_stalled', 'Stalled', '卡住')
  if (kind === 'permission') return tr('workspace.overview.reason_permission', 'Approval', '待授权')
  if (kind === 'question') return tr('workspace.overview.reason_question', 'Input', '待确认')
  if (kind === 'interrupted') return tr('workspace.overview.reason_interrupted', 'Interrupted', '已中断')
  return tr('workspace.overview.reason_ready', 'Ready', '有结果')
}

export function OverviewNeedsYouInbox({
  items,
  onSelectSession,
  onInspectSubagent,
}: {
  items: NeedsYouItem[]
  onSelectSession: (sessionId: number) => void
  onInspectSubagent?: (subagentId: string) => void
}) {
  if (items.length === 0) return null
  return (
    <section
      aria-label={tr('workspace.overview.needs_you', 'Needs you', '待你处理')}
      className="p-2 rounded-[10px] border border-[var(--border)] bg-[var(--elevated-bg,var(--bg-primary))] space-y-1"
    >
      <div className={SECTION_HEADER}>
        <span className="flex items-center gap-1.5 text-[var(--text-primary)]">
          <AlertCircle size={12} className="shrink-0" style={{ color: 'var(--warning)' }} />
          <span>{tr('workspace.overview.needs_you', 'Needs you', '待你处理')}</span>
          <span className={COUNT_BADGE}>{items.length}</span>
        </span>
      </div>
      <div className="space-y-0.5">
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              if (item.subagentId && onInspectSubagent) {
                onInspectSubagent(item.subagentId)
              } else {
                onSelectSession(item.sessionId)
              }
            }}
            className={LIST_ROW_BTN}
          >
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={{ backgroundColor: getNeedsYouDotColor(item.kind) }}
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium text-[11.5px]">{item.label}</span>
              <span className="block truncate text-[10px] text-[var(--text-muted)]">{item.sessionTitle}</span>
            </span>
            <span className="px-1.5 py-0.5 rounded-[4px] border border-[var(--border)] bg-[var(--bg-primary)] text-[9.5px] font-mono text-[var(--text-secondary)] shrink-0">
              {getNeedsYouReasonLabel(item.kind, item.reasonTag)}
            </span>
            <ChevronRight size={11} className="shrink-0 text-[var(--text-muted)]" />
          </button>
        ))}
      </div>
    </section>
  )
}

export interface ExternalSessionSummary {
  id: string
  token: string
  source: 'claude-code' | 'codex'
  title: string
  cwd: string | null
  updatedAt: number
  sizeBytes: number
}

export function useExternalSessions(railOpen: boolean, activeTab?: WorkspaceTab) {
  const [extSessions, setExtSessions] = useState<ExternalSessionSummary[]>([])
  const [extExpanded, setExtExpanded] = useState(false)
  const [extPreview, setExtPreview] = useState<ExternalSessionSummary | null>(null)
  const [extMessages, setExtMessages] = useState<Array<{ role: 'user' | 'assistant'; text: string; timestamp: string | null }>>([])
  const [extLoading, setExtLoading] = useState(false)
  const [extError, setExtError] = useState<string | null>(null)
  const readSeqRef = useRef(0)

  useEffect(() => {
    if (!railOpen || (activeTab && activeTab !== 'overview')) {
      readSeqRef.current += 1
      setExtPreview(null)
    }
  }, [railOpen, activeTab])

  const loadExternalSessions = useCallback((isStale: () => boolean) => {
    if (typeof window.electronAPI?.externalSessions?.list !== 'function') return
    window.electronAPI.externalSessions.list({ limit: 8 })
      .then((rows) => { if (!isStale() && Array.isArray(rows)) setExtSessions(rows) })
      .catch(() => {})
  }, [])

  const openExternalSession = useCallback((ext: ExternalSessionSummary) => {
    const seq = ++readSeqRef.current
    const fallbackErr = tr('workspace.overview.external_read_error', 'Failed to read session', '读取会话失败')
    setExtPreview(ext); setExtMessages([]); setExtError(null); setExtLoading(true)
    window.electronAPI?.externalSessions?.read?.({ token: ext.token, tailCount: 30 })
      .then((res) => {
        if (readSeqRef.current !== seq) return
        if (res?.ok) { setExtError(null); setExtMessages(res.messages || []) }
        else setExtError(res?.error || fallbackErr)
      })
      .catch((err) => { if (readSeqRef.current === seq) setExtError(err instanceof Error ? err.message : fallbackErr) })
      .finally(() => { if (readSeqRef.current === seq) setExtLoading(false) })
  }, [])

  return {
    extSessions, extExpanded, setExtExpanded,
    extPreview, setExtPreview, extMessages, extLoading, extError,
    loadExternalSessions, openExternalSession,
  }
}

export function OverviewExternalSessionsSection({
  sessions,
  expanded,
  onToggle,
  onOpen,
}: {
  sessions: ExternalSessionSummary[]
  expanded: boolean
  onToggle: () => void
  onOpen: (session: ExternalSessionSummary) => void
}) {
  const firstRevealedRef = useRef<HTMLButtonElement | null>(null)
  const pendingFocusRef = useRef(false)
  useEffect(() => {
    if (expanded && pendingFocusRef.current) {
      pendingFocusRef.current = false
      firstRevealedRef.current?.focus()
    }
  }, [expanded])
  if (sessions.length === 0) return null
  const visible = expanded ? sessions : sessions.slice(0, 3)
  return (
    <section className="pt-2 border-t border-[var(--border)] space-y-1">
      <div className={SECTION_HEADER}>
        <span className="flex items-center gap-1.5">
          <Terminal size={12} className="shrink-0" />
          <span>{tr('workspace.overview.external_cli', 'External CLI sessions', '外部 CLI 会话')}</span>
          <span className={COUNT_BADGE}>{sessions.length}</span>
        </span>
      </div>
      <div className="space-y-0.5">
        {visible.map((ext, idx) => (
          <button
            key={ext.id}
            ref={idx === 3 ? firstRevealedRef : undefined}
            type="button"
            onClick={() => onOpen(ext)}
            className={LIST_ROW_BTN}
            title={ext.cwd || ext.title}
          >
            <span className="px-1 py-0.2 rounded-[4px] border border-[var(--border)] bg-[var(--bg-primary)] font-mono text-[9.5px] text-[var(--text-muted)] shrink-0">
              {ext.source === 'claude-code' ? 'CC' : 'CX'}
            </span>
            <span className="truncate flex-1 min-w-0 font-medium text-[11.5px]">{ext.title}</span>
          </button>
        ))}
        {sessions.length > 3 && (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => {
              if (!expanded) pendingFocusRef.current = true
              onToggle()
            }}
            className={`px-2 py-1 rounded-[6px] text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--elevated-bg,var(--bg-primary))] active:scale-[0.99] disabled:opacity-40 disabled:cursor-not-allowed motion-reduce:scale-100 motion-reduce:transform-none motion-reduce:transition-none cursor-pointer ${FOCUS_RING}`}
          >
            {expanded
              ? tr('sidebar.show_less', 'Show less', '收起')
              : tr('workspace.overview.more_external', '+{0} more sessions', '展开其余 {0} 个会话', sessions.length - 3)}
          </button>
        )}
      </div>
    </section>
  )
}

export function ExternalSessionPreviewModal({
  session,
  messages,
  loading,
  error,
  onClose,
}: {
  session: ExternalSessionSummary
  messages: Array<{ role: 'user' | 'assistant'; text: string; timestamp: string | null }>
  loading: boolean
  error: string | null
  onClose: () => void
}) {
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const closeBtnRef = useRef<HTMLButtonElement | null>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeBtnRef.current?.focus()
    const isTopDialog = () => {
      const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]'))
      const myOverlay = dialogRef.current?.parentElement
      return dialogs.length === 0 || !myOverlay || dialogs[dialogs.length - 1] === myOverlay
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (!isTopDialog()) return
        e.preventDefault()
        e.stopPropagation()
        onCloseRef.current()
        return
      }
      if (e.key === 'Tab' && dialogRef.current) {
        if (!isTopDialog()) return
        const focusables = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        ))
        if (focusables.length === 0) { e.preventDefault(); return }
        const first = focusables[0]
        const last = focusables[focusables.length - 1]
        const active = document.activeElement
        if (!dialogRef.current.contains(active)) {
          e.preventDefault()
          ;(e.shiftKey ? last : first).focus()
        } else if (e.shiftKey && active === first) {
          e.preventDefault()
          last.focus()
        } else if (!e.shiftKey && active === last) {
          e.preventDefault()
          first.focus()
        }
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      prev?.focus?.()
    }
  }, [session.id])
  if (typeof document === 'undefined') return null
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={session.title}
      className="fixed inset-0 z-[90] flex items-center justify-center p-4 bg-black/45"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        className="w-full max-w-2xl max-h-[80vh] flex flex-col rounded-[12px] border border-[var(--border)] bg-[var(--elevated-bg,var(--bg-primary))] overflow-hidden"
        style={{ boxShadow: 'var(--shadow-lg)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 px-4 py-2.5 border-b border-[var(--border)]">
          <div className="min-w-0 flex items-center gap-2">
            <span className="px-1.5 py-0.5 rounded-[4px] border border-[var(--border)] bg-[var(--bg-secondary)] font-mono text-[10px] text-[var(--text-secondary)] shrink-0">
              {session.source === 'claude-code' ? 'Claude Code' : 'Codex'}
            </span>
            <h3 className="text-[13px] font-semibold truncate text-[var(--text-primary)]">{session.title}</h3>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className={`h-6 w-6 inline-flex items-center justify-center rounded-[6px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] active:scale-[0.96] disabled:opacity-40 disabled:cursor-not-allowed motion-reduce:scale-100 motion-reduce:transform-none motion-reduce:transition-none cursor-pointer ${FOCUS_RING}`}
          >
            <X size={14} />
          </button>
        </div>
        <div
          tabIndex={0}
          aria-label={session.title}
          className={`flex-1 min-h-0 overflow-y-auto p-4 space-y-2.5 ${FOCUS_RING}`}
        >
          {loading ? (
            <div className="flex items-center gap-2 text-[12px] text-[var(--text-muted)]">
              <Loader2 size={13} className="animate-spin motion-reduce:animate-none" />
              <span>{t('common.loading')}</span>
            </div>
          ) : error ? (
            <div className="text-[12px]" style={{ color: 'var(--error)' }}>{error}</div>
          ) : messages.length === 0 ? (
            <div className="text-[12px] text-[var(--text-muted)]">{tr('workspace.overview.external_empty', 'No readable messages in tail.', '末尾暂无可读消息。')}</div>
          ) : (
            messages.map((m, idx) => (
              <div
                key={idx}
                className="p-2.5 rounded-[8px] border border-[var(--border)] bg-[var(--bg-primary)] space-y-1"
              >
                <div className="text-[10px] font-mono uppercase text-[var(--text-muted)]">
                  {m.role === 'user'
                    ? tr('workspace.overview.external_role_user', 'User', '用户')
                    : tr('workspace.overview.external_role_assistant', 'Assistant', '助手')}
                </div>
                <pre className="text-[12px] whitespace-pre-wrap break-words font-sans text-[var(--text-primary)] leading-relaxed">{m.text}</pre>
              </div>
            ))
          )}
        </div>
      </div>
    </div>,
    document.body
  )
}


