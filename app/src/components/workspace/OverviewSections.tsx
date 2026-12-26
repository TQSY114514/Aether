// ─────────────────────────────────────────────────────────────────────────────
// app/src/components/workspace/OverviewSections.tsx
//
// Presentational helpers and sub-sections extracted from OverviewPanel.tsx
// to keep both modules compact and under the component line-count ratchet.
// ─────────────────────────────────────────────────────────────────────────────

import {
  AlertCircle, AlertTriangle, Ban, CheckCircle2, ChevronRight, Code2, Copy,
  FileDiff, FileText, FolderOpen, GitBranch, GitMerge, GitPullRequest,
  GitPullRequestClosed, GitPullRequestDraft, Image as ImageIcon, Loader2,
  Puzzle, Table2, Terminal, Workflow,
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
