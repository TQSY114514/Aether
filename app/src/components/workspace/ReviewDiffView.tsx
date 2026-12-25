// ─────────────────────────────────────────────────────────────────────────────
// app/src/components/workspace/ReviewDiffView.tsx
//
// File-level diff card: Unified / Split rendering, per-file & per-hunk Git
// Stage / Unstage / Revert (two-step confirm), line-anchored inline review
// comments, and inline AI Code Review finding cards.
// ─────────────────────────────────────────────────────────────────────────────

import { memo, useMemo, useState, useCallback } from 'react'
import { t } from '@/utils/i18n'
import { splitPath } from '@/utils/sessionReview'
import {
  parseDiffHunks, buildSplitDiffRows,
  type DiffHunk, type DiffLine, type InlineComment,
  type ReviewIssue, type ReviewSeverity, type ReviewScope, type ReviewFileItem,
} from '@/utils/diffHunks'
import {
  ChevronDown, ChevronRight, Copy, Check, ExternalLink,
  Plus, Minus, Undo2, X, MessageSquare, AlertTriangle, ShieldAlert, Info,
} from 'lucide-react'

export type { ReviewScope, ReviewFileItem }

export interface ReviewDiffViewProps {
  file: ReviewFileItem
  scope: ReviewScope
  isGitMode: boolean
  viewMode: 'unified' | 'split'
  expanded: boolean
  viewed: boolean
  busyKey: string | null
  comments: InlineComment[]
  findings: ReviewIssue[]
  activeFindingId: string | null
  copiedPath: string | null
  onToggleExpand: (path: string) => void
  onToggleViewed: (path: string) => void
  onCopyPath: (path: string) => void
  onOpenExternal: (path: string) => void
  onStageFile?: (path: string) => void
  onUnstageFile?: (path: string) => void
  onRevertFile?: (path: string) => void
  onStageHunk?: (path: string, hunk: DiffHunk) => void
  onUnstageHunk?: (path: string, hunk: DiffHunk) => void
  onRevertHunk?: (path: string, hunk: DiffHunk) => void
  onAddComment: (comment: Omit<InlineComment, 'id'>) => void
  onRemoveComment: (id: string) => void
  onFixFinding: (finding: ReviewIssue) => void
  onDismissFinding: (id: string) => void
}

/** Localize via i18n when key exists; otherwise format the readable fallback. */
export function tr(key: string, fallback: string, ...args: (string | number)[]): string {
  const translated = t(key, ...args)
  if (translated !== key) return translated
  if (!args.length) return fallback
  return fallback.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)] ?? ''))
}

const STATUS_BADGE: Record<ReviewFileItem['status'], { label: string; color: string }> = {
  created: { label: 'A', color: 'var(--success)' },
  modified: { label: 'M', color: 'var(--warning)' },
  deleted: { label: 'D', color: 'var(--error)' },
  renamed: { label: 'R', color: 'var(--accent)' },
}

export const SEVERITY_COLOR: Record<ReviewSeverity, string> = {
  critical: 'var(--error)',
  high: 'var(--error)',
  medium: 'var(--warning)',
  low: 'var(--text-secondary)',
}

const ICON_BTN =
  'p-1 rounded-[6px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] active:scale-[0.96] disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none cursor-pointer shrink-0'

const MINI_BTN =
  'inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[6px] border border-[var(--border)] bg-[var(--content-bg)] text-[10.5px] font-medium hover:bg-[var(--bg-secondary)] active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none cursor-pointer shrink-0'

const PRIMARY_MINI_BTN =
  'px-2 py-0.5 rounded-[6px] text-[10.5px] font-medium hover:opacity-90 active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-opacity motion-reduce:transition-none cursor-pointer shrink-0'

const LINE_ADD_BTN =
  'w-4 h-4 mt-0.5 mr-1 flex items-center justify-center rounded-[4px] opacity-0 focus-visible:opacity-100 hover:opacity-100 active:scale-[0.95] disabled:opacity-0 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-opacity motion-reduce:transition-none shrink-0 cursor-pointer'

const lineBg = (type: DiffLine['type']) =>
  type === 'add' ? 'color-mix(in srgb, var(--success) 10%, transparent)' : type === 'del' ? 'color-mix(in srgb, var(--error) 10%, transparent)' : 'transparent'

const lineFg = (type: DiffLine['type']) =>
  type === 'add' ? 'var(--success)' : type === 'del' ? 'var(--error)' : 'var(--text-secondary)'

function RevertControl({ confirming, busy, confirmLabel, title, showIcon, onAsk, onConfirm, onCancel }: {
  confirming: boolean; busy: boolean; confirmLabel: string; title?: string; showIcon?: boolean
  onAsk: () => void; onConfirm: () => void; onCancel: () => void
}) {
  if (confirming) {
    return (
      <span className="inline-flex items-center gap-1">
        <button type="button" disabled={busy} onClick={onConfirm} className={PRIMARY_MINI_BTN} style={{ backgroundColor: 'var(--error)', color: 'var(--accent-fg)' }}>{confirmLabel}</button>
        <button type="button" onClick={onCancel} className={MINI_BTN} style={{ color: 'var(--text-secondary)' }}>{t('common.cancel')}</button>
      </span>
    )
  }
  return (
    <button type="button" disabled={busy} onClick={onAsk} title={title} className={MINI_BTN} style={{ color: 'var(--error)' }}>
      {showIcon && <Undo2 size={10} />}<span>{tr('review.revert', 'Revert')}</span>
    </button>
  )
}

function FindingInlineCard({ finding, active, onFix, onDismiss }: {
  finding: ReviewIssue; active: boolean; onFix: (f: ReviewIssue) => void; onDismiss: (id: string) => void
}) {
  const color = SEVERITY_COLOR[finding.severity] || 'var(--text-secondary)'
  const Icon = finding.severity === 'critical' || finding.severity === 'high' ? ShieldAlert : finding.severity === 'medium' ? AlertTriangle : Info
  return (
    <div
      data-finding-id={finding.id}
      className={`mx-2 my-1.5 rounded-[6px] border px-2.5 py-2 text-[11px] font-sans ${active ? 'ring-1 ring-[var(--accent)]' : ''}`}
      style={{ borderColor: active ? 'var(--accent)' : 'var(--border)', backgroundColor: 'var(--bg-secondary)' }}
    >
      <div className="flex items-start gap-2">
        <Icon size={13} className="shrink-0 mt-0.5" style={{ color }} />
        <div className="flex-1 min-w-0 space-y-1">
          <div className="flex items-center flex-wrap gap-1.5">
            <span className="font-mono text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded-[4px] border" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--content-bg)', color }}>{finding.severity}</span>
            <span className="font-mono text-[10px] px-1.5 py-0.5 rounded-[4px] border" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--content-bg)', color: 'var(--text-secondary)' }}>{finding.dimension}</span>
            {finding.line != null && <span className="font-mono text-[10px] tabular-nums" style={{ color: 'var(--text-muted)' }}>L{finding.line}</span>}
          </div>
          <p className="leading-snug" style={{ color: 'var(--text-primary)' }}>{finding.issue}</p>
          {finding.suggestion && (
            <p className="leading-snug text-[10.5px]" style={{ color: 'var(--text-secondary)' }}>{tr('review.suggestion_prefix', 'Fix: {0}', finding.suggestion)}</p>
          )}
          <div className="flex items-center gap-1.5 pt-1">
            <button type="button" onClick={() => onFix(finding)} className={PRIMARY_MINI_BTN} style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}>{tr('review.fix_this', 'Fix this')}</button>
            <button type="button" onClick={() => onDismiss(finding.id)} className={MINI_BTN} style={{ color: 'var(--text-secondary)' }}>{t('common.dismiss')}</button>
          </div>
        </div>
      </div>
    </div>
  )
}

function CommentThread({ items, onRemove }: { items: InlineComment[]; onRemove: (id: string) => void }) {
  if (items.length === 0) return null
  return (
    <div className="mx-2 my-1 space-y-1 font-sans">
      {items.map((c) => (
        <div key={c.id} className="flex items-start justify-between gap-2 rounded-[6px] border px-2.5 py-1.5 text-[11px]" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-secondary)' }}>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-1.5 text-[10px] font-mono tabular-nums mb-0.5" style={{ color: 'var(--text-muted)' }}>
              <MessageSquare size={10} style={{ color: 'var(--accent)' }} /><span>L{c.line} ({c.side})</span>
            </div>
            <p className="whitespace-pre-wrap break-words leading-snug" style={{ color: 'var(--text-primary)' }}>{c.body}</p>
          </div>
          <button type="button" onClick={() => onRemove(c.id)} aria-label={tr('review.remove_comment', 'Remove comment')} title={tr('review.remove_comment', 'Remove comment')} className={ICON_BTN}>
            <X size={11} />
          </button>
        </div>
      ))}
    </div>
  )
}

function SplitDiffCell({ line, side, borderRight, onOpenComposer }: {
  line: DiffLine | null; side: 'old' | 'new'; borderRight?: boolean
  onOpenComposer: (lineNum: number, side: 'old' | 'new', text: string) => void
}) {
  const num = side === 'old' ? line?.oldLine ?? null : line?.newLine ?? null
  const prefix = !line ? '' : side === 'old' ? (line.type === 'del' ? '-' : ' ') : (line.type === 'add' ? '+' : ' ')
  return (
    <div
      className={`group/cell flex items-start px-1 py-0.5 leading-[1.5] min-w-0 ${borderRight ? 'border-r' : ''}`}
      style={{ borderColor: borderRight ? 'var(--border)' : undefined, backgroundColor: line ? lineBg(line.type) : 'var(--bg-secondary)', color: line ? lineFg(line.type) : 'var(--text-muted)' }}
    >
      <button
        type="button"
        disabled={num == null}
        onClick={() => num != null && line && onOpenComposer(num, side, line.text)}
        aria-label={tr('review.add_line_comment', 'Add comment on this line')}
        className={`${LINE_ADD_BTN} group-hover/cell:opacity-100`}
        style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
      >
        <Plus size={9} />
      </button>
      <span className="w-7 shrink-0 select-none text-right pr-1.5 text-[10px] tabular-nums" style={{ color: 'var(--text-muted)' }}>{num ?? ''}</span>
      <span className="whitespace-pre-wrap break-all flex-1 min-w-0">{line ? `${prefix}${line.text}` : ''}</span>
    </div>
  )
}

const ReviewDiffView = memo(function ReviewDiffView({
  file, scope, isGitMode, viewMode, expanded, viewed, busyKey, comments, findings,
  activeFindingId, copiedPath, onToggleExpand, onToggleViewed, onCopyPath, onOpenExternal,
  onStageFile, onUnstageFile, onRevertFile, onStageHunk, onUnstageHunk, onRevertHunk,
  onAddComment, onRemoveComment, onFixFinding, onDismissFinding,
}: ReviewDiffViewProps) {
  const [composer, setComposer] = useState<{ line: number; side: 'old' | 'new'; codeSnippet: string } | null>(null)
  const [draftBody, setDraftBody] = useState('')
  const [confirmTarget, setConfirmTarget] = useState<string | null>(null)

  const { dir, fileName } = useMemo(() => splitPath(file.path), [file.path])
  const badge = STATUS_BADGE[file.status] || STATUS_BADGE.modified
  const hunks = useMemo(() => (expanded && file.diff ? parseDiffHunks(file.diff) : []), [expanded, file.diff])

  const canGitMutate = isGitMode && scope !== 'branch' && scope !== 'session'
  const showStage = canGitMutate && (scope === 'unstaged' || (scope === 'all' && (file.unstaged || file.untracked || !file.staged)))
  const showUnstage = canGitMutate && (scope === 'staged' || (scope === 'all' && Boolean(file.staged)))
  const showRevert = canGitMutate && (scope === 'unstaged' || (scope === 'all' && (file.unstaged || file.untracked || !file.staged)))
  const fileBusy = busyKey === `file:${file.path}`

  const { anchoredFindings, fileLevelFindings, commentsByKey } = useMemo(() => {
    const visibleNew = new Set<number>()
    for (const h of hunks) for (const l of h.lines) if (l.newLine != null) visibleNew.add(l.newLine)
    const anchored = new Map<number, ReviewIssue[]>()
    const topLevel: ReviewIssue[] = []
    for (const f of findings) {
      if (f.line != null && visibleNew.has(f.line)) {
        const list = anchored.get(f.line)
        if (list) list.push(f)
        else anchored.set(f.line, [f])
      } else {
        topLevel.push(f)
      }
    }
    const cMap = new Map<string, InlineComment[]>()
    for (const c of comments) {
      const k = `${c.side}:${c.line}`
      const list = cMap.get(k)
      if (list) list.push(c)
      else cMap.set(k, [c])
    }
    return { anchoredFindings: anchored, fileLevelFindings: topLevel, commentsByKey: cMap }
  }, [hunks, findings, comments])

  const openComposer = useCallback((line: number, side: 'old' | 'new', codeSnippet: string) => {
    setComposer({ line, side, codeSnippet })
    setDraftBody('')
  }, [])

  const submitComment = useCallback(() => {
    const trimmed = draftBody.trim()
    if (!composer || !trimmed) return
    onAddComment({ file: file.path, line: composer.line, side: composer.side, codeSnippet: composer.codeSnippet, body: trimmed })
    setComposer(null)
    setDraftBody('')
  }, [composer, draftBody, file.path, onAddComment])

  const renderComposer = (targetLine: number | null, targetSide: 'old' | 'new') => {
    if (!composer || targetLine == null || composer.line !== targetLine || composer.side !== targetSide) return null
    return (
      <div className="mx-2 my-1.5 rounded-[6px] border p-2 font-sans space-y-1.5" style={{ borderColor: 'var(--accent)', backgroundColor: 'var(--bg-secondary)' }}>
        <div className="flex items-center justify-between text-[10.5px] font-mono tabular-nums" style={{ color: 'var(--text-secondary)' }}>
          <span>{fileName}:L{composer.line} ({composer.side})</span>
          <button type="button" onClick={() => setComposer(null)} className={ICON_BTN} aria-label={t('common.cancel')}><X size={11} /></button>
        </div>
        <textarea
          rows={2}
          autoFocus
          value={draftBody}
          onChange={(e) => setDraftBody(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); submitComment() }
            else if (e.key === 'Escape') { e.preventDefault(); setComposer(null) }
          }}
          placeholder={tr('review.comment_placeholder', 'Add review comment... (Ctrl+Enter to save)')}
          className="w-full resize-none rounded-[6px] border px-2 py-1.5 text-xs outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
          style={{ borderColor: 'var(--border)', backgroundColor: 'var(--content-bg)', color: 'var(--text-primary)' }}
        />
        <div className="flex items-center justify-end gap-1.5">
          <button type="button" onClick={() => setComposer(null)} className={MINI_BTN} style={{ color: 'var(--text-secondary)' }}>{t('common.cancel')}</button>
          <button type="button" onClick={submitComment} disabled={!draftBody.trim()} className={PRIMARY_MINI_BTN} style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}>
            {tr('review.add_comment', 'Add Comment')}
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="rounded-[10px] border overflow-hidden" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--content-bg)' }}>
      {/* File Header */}
      <div className="flex flex-wrap items-center gap-1.5 px-2.5 py-2 hover:bg-[var(--bg-secondary)] transition-colors motion-reduce:transition-none">
        <button
          type="button"
          onClick={() => onToggleExpand(file.path)}
          aria-expanded={expanded}
          className="flex-1 min-w-[140px] flex items-center gap-2 text-left rounded-[6px] py-0.5 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] active:scale-[0.99] transition-colors motion-reduce:transition-none cursor-pointer"
        >
          {expanded ? <ChevronDown size={13} className="shrink-0 text-[var(--text-muted)]" /> : <ChevronRight size={13} className="shrink-0 text-[var(--text-muted)]" />}
          <span className="font-mono text-[10px] font-bold w-4 h-4 rounded-[4px] flex items-center justify-center shrink-0 border" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-secondary)', color: badge.color }}>
            {badge.label}
          </span>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="font-mono text-xs font-medium truncate" style={{ color: viewed && !expanded ? 'var(--text-secondary)' : 'var(--text-primary)' }}>
                {fileName}
              </span>
              {file.turnsCount && file.turnsCount > 1 && (
                <span className="font-mono text-[9.5px] px-1 rounded-[4px] shrink-0" style={{ backgroundColor: 'var(--bg-secondary)', color: 'var(--text-muted)' }}>
                  {t('chat.review_turns_touched', file.turnsCount)}
                </span>
              )}
              {findings.length > 0 && (
                <span className="font-mono text-[10px] font-semibold px-1.5 rounded-[4px] border tabular-nums shrink-0" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-secondary)', color: 'var(--warning)' }}>
                  {findings.length}
                </span>
              )}
              {comments.length > 0 && (
                <span className="inline-flex items-center gap-0.5 font-mono text-[10px] px-1 rounded-[4px] border tabular-nums shrink-0" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-secondary)', color: 'var(--accent)' }}>
                  <MessageSquare size={9} />{comments.length}
                </span>
              )}
            </div>
            {dir && <div className="font-mono text-[10px] truncate" style={{ color: 'var(--text-muted)' }} title={file.path}>{dir}</div>}
          </div>
        </button>

        {/* Stats + Quick Actions */}
        <div className="flex items-center gap-1 shrink-0">
          <span className="flex items-center gap-1 font-mono text-[11px] font-semibold tabular-nums mr-1">
            {file.added > 0 && <span style={{ color: 'var(--success)' }}>+{file.added}</span>}
            {file.removed > 0 && <span style={{ color: 'var(--error)' }}>-{file.removed}</span>}
          </span>
          <label
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[6px] border text-[10.5px] select-none hover:bg-[var(--bg-primary)] focus-within:ring-1 focus-within:ring-[var(--accent)] transition-colors motion-reduce:transition-none cursor-pointer"
            style={{ borderColor: viewed ? 'var(--success)' : 'var(--border)', backgroundColor: 'var(--content-bg)', color: viewed ? 'var(--success)' : 'var(--text-secondary)' }}
          >
            <input type="checkbox" checked={viewed} onChange={() => onToggleViewed(file.path)} className="w-3 h-3 accent-[var(--accent)] cursor-pointer" />
            <span>{tr('review.viewed', 'Viewed')}</span>
          </label>
          <button type="button" onClick={() => onCopyPath(file.path)} title={copiedPath === file.path ? t('chat.review_path_copied') : t('chat.review_copy_path')} aria-label={copiedPath === file.path ? t('chat.review_path_copied') : t('chat.review_copy_path')} className={ICON_BTN}>
            {copiedPath === file.path ? <Check size={12} style={{ color: 'var(--success)' }} /> : <Copy size={12} />}
          </button>
          <button type="button" onClick={() => onOpenExternal(file.path)} title={tr('review.open_external', 'Open in external editor')} aria-label={tr('review.open_external', 'Open in external editor')} className={ICON_BTN}>
            <ExternalLink size={12} />
          </button>
          {showStage && onStageFile && (
            <button type="button" onClick={() => onStageFile(file.path)} disabled={fileBusy} title={tr('review.stage_file', 'Stage file')} className={MINI_BTN} style={{ color: 'var(--text-primary)' }}>
              <Plus size={10} /><span>{tr('review.stage', 'Stage')}</span>
            </button>
          )}
          {showUnstage && onUnstageFile && (
            <button type="button" onClick={() => onUnstageFile(file.path)} disabled={fileBusy} title={tr('review.unstage_file', 'Unstage file')} className={MINI_BTN} style={{ color: 'var(--text-primary)' }}>
              <Minus size={10} /><span>{tr('review.unstage', 'Unstage')}</span>
            </button>
          )}
          {showRevert && onRevertFile && (
            <RevertControl confirming={confirmTarget === 'file'} busy={fileBusy} confirmLabel={tr('review.confirm_revert', 'Confirm Revert')} title={tr('review.revert_file', 'Revert file changes')} showIcon onAsk={() => setConfirmTarget('file')} onConfirm={() => { setConfirmTarget(null); onRevertFile(file.path) }} onCancel={() => setConfirmTarget(null)} />
          )}
        </div>
      </div>

      {/* Expanded Diff Body */}
      {expanded && (
        <div className="border-t font-mono text-[11px] overflow-x-auto" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-primary)' }}>
          {fileLevelFindings.map((f) => (
            <FindingInlineCard key={f.id} finding={f} active={f.id === activeFindingId} onFix={onFixFinding} onDismiss={onDismissFinding} />
          ))}

          {hunks.length === 0 ? (
            <div className="px-3 py-3 text-[11px] font-sans" style={{ color: 'var(--text-muted)' }}>{t('chat.review_no_diff')}</div>
          ) : (
            hunks.map((hunk) => {
              const hunkKey = `hunk:${file.path}:${hunk.index}`
              const hunkBusy = busyKey === hunkKey
              const splitRows = viewMode === 'split' ? buildSplitDiffRows(hunk.lines) : null
              return (
                <div key={hunk.index}>
                  <div className="flex items-center justify-between gap-2 px-2.5 py-1 border-y text-[10.5px]" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-secondary)' }}>
                    <span className="truncate tabular-nums" style={{ color: 'var(--accent)' }} title={hunk.header}>{hunk.header}</span>
                    {canGitMutate && (
                      <div className="flex items-center gap-1 shrink-0 font-sans">
                        {showStage && onStageHunk && (
                          <button type="button" disabled={hunkBusy} onClick={() => onStageHunk(file.path, hunk)} className={MINI_BTN} style={{ color: 'var(--text-primary)' }}>{tr('review.stage', 'Stage')}</button>
                        )}
                        {showUnstage && onUnstageHunk && (
                          <button type="button" disabled={hunkBusy} onClick={() => onUnstageHunk(file.path, hunk)} className={MINI_BTN} style={{ color: 'var(--text-primary)' }}>{tr('review.unstage', 'Unstage')}</button>
                        )}
                        {showRevert && onRevertHunk && (
                          <RevertControl confirming={confirmTarget === hunkKey} busy={hunkBusy} confirmLabel={t('common.confirm')} onAsk={() => setConfirmTarget(hunkKey)} onConfirm={() => { setConfirmTarget(null); onRevertHunk(file.path, hunk) }} onCancel={() => setConfirmTarget(null)} />
                        )}
                      </div>
                    )}
                  </div>

                  {viewMode === 'unified' && hunk.lines.map((line, idx) => {
                    const side: 'old' | 'new' = line.type === 'del' ? 'old' : 'new'
                    const num = side === 'old' ? line.oldLine : line.newLine
                    const lineComments = num != null ? commentsByKey.get(`${side}:${num}`) || [] : []
                    const lineFindings = line.newLine != null ? anchoredFindings.get(line.newLine) || [] : []
                    const prefix = line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '
                    return (
                      <div key={idx}>
                        <div className="group/line flex items-start px-1.5 py-0.5 leading-[1.55] hover:bg-[var(--bg-secondary)] transition-colors motion-reduce:transition-none" style={{ backgroundColor: lineBg(line.type), color: lineFg(line.type) }}>
                          <button
                            type="button"
                            disabled={num == null}
                            onClick={() => num != null && openComposer(num, side, line.text)}
                            title={tr('review.add_line_comment', 'Add comment on this line')}
                            aria-label={tr('review.add_line_comment', 'Add comment on this line')}
                            className={`${LINE_ADD_BTN} group-hover/line:opacity-100`}
                            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
                          >
                            <Plus size={10} />
                          </button>
                          <span className="w-8 shrink-0 select-none text-right pr-1.5 text-[10px] tabular-nums" style={{ color: 'var(--text-muted)' }}>{line.oldLine ?? ''}</span>
                          <span className="w-8 shrink-0 select-none text-right pr-2 mr-2 border-r text-[10px] tabular-nums" style={{ color: 'var(--text-muted)', borderColor: 'var(--border)' }}>{line.newLine ?? ''}</span>
                          <span className="select-none w-3 shrink-0">{prefix}</span>
                          <span className="whitespace-pre-wrap break-all flex-1">{line.text}</span>
                        </div>
                        {lineFindings.map((f) => (
                          <FindingInlineCard key={f.id} finding={f} active={f.id === activeFindingId} onFix={onFixFinding} onDismiss={onDismissFinding} />
                        ))}
                        <CommentThread items={lineComments} onRemove={onRemoveComment} />
                        {renderComposer(num, side)}
                      </div>
                    )
                  })}

                  {viewMode === 'split' && splitRows && splitRows.map((row, rIdx) => {
                    const leftComments = row.left?.oldLine != null ? commentsByKey.get(`old:${row.left.oldLine}`) || [] : []
                    const rightComments = row.right?.newLine != null ? commentsByKey.get(`new:${row.right.newLine}`) || [] : []
                    const rowFindings = row.right?.newLine != null ? anchoredFindings.get(row.right.newLine) || [] : []
                    return (
                      <div key={rIdx}>
                        <div className="grid grid-cols-2 border-b last:border-b-0" style={{ borderColor: 'var(--border)' }}>
                          <SplitDiffCell line={row.left} side="old" borderRight onOpenComposer={openComposer} />
                          <SplitDiffCell line={row.right} side="new" onOpenComposer={openComposer} />
                        </div>
                        {rowFindings.map((f) => (
                          <FindingInlineCard key={f.id} finding={f} active={f.id === activeFindingId} onFix={onFixFinding} onDismiss={onDismissFinding} />
                        ))}
                        <CommentThread items={[...leftComments, ...rightComments]} onRemove={onRemoveComment} />
                        {renderComposer(row.left?.oldLine ?? null, 'old')}
                        {renderComposer(row.right?.newLine ?? null, 'new')}
                      </div>
                    )
                  })}
                </div>
              )
            })
          )}
        </div>
      )}
    </div>
  )
})

export default ReviewDiffView
