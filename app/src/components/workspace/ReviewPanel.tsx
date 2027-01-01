// ─────────────────────────────────────────────────────────────────────────────
// app/src/components/workspace/ReviewPanel.tsx
//
// Git-backed Code Review Panel: scope bar (Unstaged/Staged/All/Branch/Session),
// file search, Unified/Split toggle, Commit popover, AI Code Review runner +
// findings walk-through + background reviews, and batched inline comments.
// ─────────────────────────────────────────────────────────────────────────────

import { useState, useMemo, useEffect, useCallback, useRef } from 'react'
import { useStore } from '@/store'
import { t } from '@/utils/i18n'
import { aggregateSessionFileChanges, type SessionReviewSummary } from '@/utils/sessionReview'
import {
  buildHunkPatch, formatReviewCommentsPrompt, formatFindingsPrompt,
  findingToInlineComment, countSeverities, matchFindingToFile,
  getFileDiffFingerprint, normalizeBackgroundReviews, sumFileStats,
  sortActiveFindings, readViewedStore, writeViewedStore, toSessionReviewFiles, REVIEW_SCOPES,
  type DiffHunk, type InlineComment, type ReviewIssue, type BackgroundReviewEntry,
  type ReviewScope, type ReviewFileItem, type GitDiffResponse, type ReviewRunResponse,
} from '@/utils/diffHunks'
import ReviewDiffView, { tr, SEVERITY_COLOR } from './ReviewDiffView'
import DiffChaptersView from './DiffChaptersView'
import {
  Search, X, RefreshCw, UnfoldVertical, FoldVertical, GitCommit, Check,
  RotateCcw, Columns2, Rows2, GitBranch, ShieldCheck, ChevronLeft,
  ChevronRight, ChevronDown, Send, AlertTriangle, FileCode, History,
} from 'lucide-react'

export interface ReviewPanelProps {
  sessionId?: number | null
  sessionSummary?: SessionReviewSummary | null
  initialScope?: ReviewScope
  onFilesCountChange?: (count: number) => void
  className?: string
}

const TOOL_BTN =
  'h-7 px-2 inline-flex items-center justify-center gap-1 rounded-[6px] border border-[var(--border)] bg-[var(--content-bg)] text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none cursor-pointer shrink-0'

const PRIMARY_BTN =
  'h-7 px-2.5 inline-flex items-center justify-center gap-1 rounded-[6px] text-[11px] font-medium hover:opacity-90 active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-opacity motion-reduce:transition-none cursor-pointer shrink-0'

const INIT_COMMIT = { open: false, msg: '', crafting: false, committing: false }
const INIT_REVIEW = {
  configOpen: false, modelId: '', focus: '', running: false, error: null as string | null,
  issues: [] as ReviewIssue[], summary: '', ranOnce: false, modelName: '', dismissed: {} as Record<string, boolean>, walkIdx: -1,
}

export default function ReviewPanel({
  sessionId: sessionIdProp, sessionSummary: sessionSummaryProp,
  initialScope = 'unstaged', onFilesCountChange, className = '',
}: ReviewPanelProps) {
  const storeSessionId = useStore((s) => s.currentSessionId)
  const storeMessages = useStore((s) => s.messages)
  const storeFileSummaries = useStore((s) => s.fileSummariesByMessage)
  const allModels = useStore((s) => s.allModels)
  const sessionId = sessionIdProp !== undefined ? sessionIdProp : storeSessionId

  const fallbackSummary = useMemo<SessionReviewSummary>(
    () => sessionSummaryProp ?? aggregateSessionFileChanges(storeMessages, storeFileSummaries),
    [sessionSummaryProp, storeMessages, storeFileSummaries]
  )

  const [scope, setScope] = useState<ReviewScope>(initialScope)
  const [viewMode, setViewMode] = useState<'unified' | 'split'>('unified')
  const [search, setSearch] = useState('')
  const [expandedPaths, setExpandedPaths] = useState<Record<string, boolean>>({})
  const [viewedMap, setViewedMap] = useState<Record<string, string>>(() => readViewedStore(sessionId))
  const [copiedPath, setCopiedPath] = useState<string | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [diff, setDiff] = useState({ files: [] as ReviewFileItem[], isGitRepo: true, branch: '', baseBranch: '', loading: false, error: null as string | null })
  const [commit, setCommit] = useState(INIT_COMMIT)
  const [review, setReview] = useState(INIT_REVIEW)
  const [bgReviews, setBgReviews] = useState<BackgroundReviewEntry[]>([])
  const [bgOpen, setBgOpen] = useState(false)
  const [chaptersOpen, setChaptersOpen] = useState(false)
  const [comments, setComments] = useState<InlineComment[]>([])

  const panelRef = useRef<HTMLDivElement>(null)
  const diffGenRef = useRef(0)
  const actionGenRef = useRef(0)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const commentSeqRef = useRef(0)
  const baseBranchRef = useRef('')
  baseBranchRef.current = diff.baseBranch

  const gitApi = (window.electronAPI as any)?.git
  const reviewApi = (window.electronAPI as any)?.review

  useEffect(() => () => { if (copyTimerRef.current) clearTimeout(copyTimerRef.current) }, [])

  useEffect(() => {
    setViewedMap(readViewedStore(sessionId))
    setComments([])
    setCommit(INIT_COMMIT)
    setReview(INIT_REVIEW)
    setExpandedPaths({})
  }, [sessionId])

  const loadBackgroundReviews = useCallback(async () => {
    if (typeof reviewApi?.listBackground !== 'function') return
    try {
      setBgReviews(normalizeBackgroundReviews(await reviewApi.listBackground({ sessionId: sessionId ?? undefined, limit: 5 })))
    } catch { setBgReviews([]) }
  }, [reviewApi, sessionId])

  const loadGitDiff = useCallback(async (targetScope: ReviewScope, autoFallback = false) => {
    if (targetScope === 'session') { setDiff((d) => ({ ...d, loading: false, error: null })); return }
    if (typeof gitApi?.diff !== 'function') {
      setDiff((d) => ({ ...d, isGitRepo: false, files: [], loading: false, error: null }))
      if (autoFallback) setScope('session')
      return
    }
    const gen = ++diffGenRef.current
    setDiff((d) => ({ ...d, loading: true, error: null }))
    try {
      const res: GitDiffResponse = await gitApi.diff({ sessionId: sessionId ?? undefined, scope: targetScope, baseBranch: baseBranchRef.current || undefined })
      if (diffGenRef.current !== gen) return
      if (res?.isGitRepo === false) {
        setDiff({ files: [], isGitRepo: false, branch: '', baseBranch: '', loading: false, error: null })
        if (autoFallback) setScope('session')
        return
      }
      if (!res?.success) {
        setDiff((d) => ({ ...d, files: [], loading: false, error: res?.error || tr('review.diff_failed', 'Failed to load git diff.') }))
        return
      }
      const list = Array.isArray(res.files) ? res.files : []
      setDiff((d) => ({ files: list, isGitRepo: true, branch: res.branch || '', baseBranch: res.baseBranch || d.baseBranch, loading: false, error: null }))
      if (list.length === 1) setExpandedPaths((prev) => (Object.keys(prev).length === 0 ? { [list[0].path]: true } : prev))
    } catch (err: any) {
      if (diffGenRef.current !== gen) return
      setDiff((d) => ({ ...d, files: [], loading: false, error: err?.message || tr('review.diff_failed', 'Failed to load git diff.') }))
    }
  }, [gitApi, sessionId])

  useEffect(() => { loadGitDiff(scope, true); loadBackgroundReviews() }, [scope, loadGitDiff, loadBackgroundReviews])

  const sessionFiles = useMemo(() => toSessionReviewFiles(fallbackSummary.files), [fallbackSummary])
  const activeFiles = scope === 'session' ? sessionFiles : diff.files
  const isGitMode = scope !== 'session' && diff.isGitRepo

  useEffect(() => { onFilesCountChange?.(activeFiles.length) }, [activeFiles.length, onFilesCountChange])

  const filteredFiles = useMemo(() => {
    const q = search.trim().toLowerCase()
    return q ? activeFiles.filter((f) => f.path.toLowerCase().includes(q)) : activeFiles
  }, [activeFiles, search])

  const totals = useMemo(() => sumFileStats(activeFiles), [activeFiles])
  const activeFindings = useMemo(() => sortActiveFindings(review.issues, review.dismissed), [review.issues, review.dismissed])
  const sevCounts = useMemo(() => countSeverities(activeFindings), [activeFindings])
  const clampedWalkIdx = activeFindings.length === 0 ? -1 : Math.min(review.walkIdx, activeFindings.length - 1)
  const activeFinding = clampedWalkIdx >= 0 ? activeFindings[clampedWalkIdx] : null
  const allExpanded = filteredFiles.length > 0 && filteredFiles.every((f) => expandedPaths[f.path])

  const toggleAll = useCallback(() => setExpandedPaths(allExpanded ? {} : Object.fromEntries(filteredFiles.map((f) => [f.path, true]))), [allExpanded, filteredFiles])
  const toggleExpand = useCallback((p: string) => setExpandedPaths((prev) => ({ ...prev, [p]: !prev[p] })), [])

  const toggleViewed = useCallback((file: ReviewFileItem) => {
    const fp = getFileDiffFingerprint(file)
    setViewedMap((prev) => {
      const next = { ...prev }
      if (next[file.path] === fp) delete next[file.path]
      else next[file.path] = fp
      writeViewedStore(sessionId, next)
      return next
    })
  }, [sessionId])

  const handleCopyPath = useCallback(async (path: string) => {
    let ok = false
    try {
      if (window.electronAPI?.system?.clipboardWrite) ok = Boolean((await window.electronAPI.system.clipboardWrite(path))?.ok)
      else if (navigator?.clipboard?.writeText) { await navigator.clipboard.writeText(path); ok = true }
    } catch { ok = false }
    if (ok) {
      setCopiedPath(path)
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => setCopiedPath(null), 1800)
    }
  }, [])

  const handleOpenExternal = useCallback(async (path: string) => {
    try {
      const res = await window.electronAPI?.system?.openPath(path, { sessionId })
      if (res && !res.ok && res.error) useStore.getState().triggerToast(res.error, 'error')
    } catch (err: any) {
      useStore.getState().triggerToast(err?.message || tr('review.open_failed', 'Failed to open file'), 'error')
    }
  }, [sessionId])

  const runGitMutation = useCallback(async (
    action: 'stage' | 'unstage' | 'revert',
    payload: { files?: string[]; patch?: string; all?: boolean },
    key: string,
    doneLabel: string
  ) => {
    const fn = gitApi?.[action]
    if (typeof fn !== 'function') { useStore.getState().triggerToast(tr('review.git_unavailable', 'Git action is unavailable.'), 'error'); return }
    setBusyKey(key)
    try {
      const res = await fn({ sessionId: sessionId ?? undefined, ...payload })
      if (res?.success) { useStore.getState().triggerToast(doneLabel, 'success'); await loadGitDiff(scope, false) }
      else useStore.getState().triggerToast(res?.error || tr('review.git_action_failed', 'Git operation failed.'), 'error')
    } catch (err: any) {
      useStore.getState().triggerToast(err?.message || tr('review.git_action_failed', 'Git operation failed.'), 'error')
    } finally { setBusyKey(null) }
  }, [gitApi, sessionId, loadGitDiff, scope])

  const handleHunkOp = useCallback((action: 'stage' | 'unstage' | 'revert', file: ReviewFileItem, hunk: DiffHunk) => {
    const patch = buildHunkPatch(file.path, hunk, { status: file.status })
    const label = action === 'stage' ? tr('review.hunk_staged', 'Staged hunk') : action === 'unstage' ? tr('review.hunk_unstaged', 'Unstaged hunk') : tr('review.hunk_reverted', 'Reverted hunk')
    runGitMutation(action, { patch }, `hunk:${file.path}:${hunk.index}`, label)
  }, [runGitMutation])

  const draftCommitMessage = useCallback(async () => {
    const fallback = `chore: update ${activeFiles.length} files`
    if (sessionId == null || typeof gitApi?.craftCommitMessage !== 'function') { setCommit((c) => ({ ...c, msg: fallback })); return }
    setCommit((c) => ({ ...c, crafting: true }))
    const gen = ++actionGenRef.current
    try {
      const res = await gitApi.craftCommitMessage({ sessionId })
      if (actionGenRef.current === gen) setCommit((c) => ({ ...c, crafting: false, msg: res?.success && res.suggestedMessage ? res.suggestedMessage : fallback }))
    } catch {
      if (actionGenRef.current === gen) setCommit((c) => ({ ...c, crafting: false, msg: fallback }))
    }
  }, [gitApi, sessionId, activeFiles.length])

  const handleCommit = useCallback(async () => {
    const trimmed = commit.msg.trim()
    if (!trimmed || commit.committing || typeof gitApi?.commit !== 'function') return
    setCommit((c) => ({ ...c, committing: true }))
    const gen = ++actionGenRef.current
    try {
      const res = await gitApi.commit({ message: trimmed, files: activeFiles.map((f) => f.path), sessionId: sessionId ?? undefined })
      if (actionGenRef.current !== gen) return
      if (res?.success) {
        setCommit(INIT_COMMIT)
        useStore.getState().triggerToast(t('filesummary.commit_success', res.commitHash ? `${res.commitHash} - ${trimmed}` : trimmed), 'success')
        await loadGitDiff(scope, false)
        return
      }
      useStore.getState().triggerToast(t('filesummary.commit_failed', res?.error || 'Failed'), 'error')
    } catch (err: any) {
      if (actionGenRef.current === gen) useStore.getState().triggerToast(t('filesummary.commit_failed', err?.message || 'Error'), 'error')
    }
    if (actionGenRef.current === gen) setCommit((c) => ({ ...c, committing: false }))
  }, [commit.msg, commit.committing, gitApi, activeFiles, sessionId, loadGitDiff, scope])

  const handleRunReview = useCallback(async () => {
    if (review.running) return
    if (typeof reviewApi?.run !== 'function') { setReview((r) => ({ ...r, error: tr('review.ai_unavailable', 'AI Code Review IPC is unavailable.') })); return }
    setReview((r) => ({ ...r, running: true, error: null }))
    const gen = ++actionGenRef.current
    try {
      const res: ReviewRunResponse = await reviewApi.run({
        sessionId: sessionId ?? undefined, scope: scope === 'session' ? 'all' : scope,
        baseBranch: diff.baseBranch || undefined, modelId: review.modelId ? Number(review.modelId) : undefined,
        focus: review.focus.trim() || undefined,
      })
      if (actionGenRef.current !== gen) return
      if (!res?.success) { setReview((r) => ({ ...r, running: false, error: res?.error || tr('review.ai_failed', 'AI code review failed.') })); return }
      const issues = Array.isArray(res.issues) ? res.issues : []
      setReview((r) => ({ ...r, running: false, configOpen: false, issues, summary: (res.summary || '').trim(), ranOnce: true, modelName: res.modelName || '', dismissed: {}, walkIdx: issues.length > 0 ? 0 : -1 }))
      if (issues.length > 0) {
        setExpandedPaths((prev) => {
          const next = { ...prev }
          for (const f of activeFiles) if (issues.some((iss) => matchFindingToFile(iss.file, f.path))) next[f.path] = true
          return next
        })
      }
    } catch (err: any) {
      if (actionGenRef.current === gen) setReview((r) => ({ ...r, running: false, error: err?.message || tr('review.ai_failed', 'AI code review failed.') }))
    }
  }, [review.running, review.modelId, review.focus, reviewApi, sessionId, scope, diff.baseBranch, activeFiles])

  const stepFinding = useCallback((delta: number) => {
    if (activeFindings.length === 0) return
    const nextIdx = clampedWalkIdx < 0 ? 0 : (clampedWalkIdx + delta + activeFindings.length) % activeFindings.length
    setReview((r) => ({ ...r, walkIdx: nextIdx }))
    const target = activeFindings[nextIdx]
    const matched = activeFiles.find((f) => matchFindingToFile(target.file, f.path))
    if (matched) setExpandedPaths((prev) => ({ ...prev, [matched.path]: true }))
    requestAnimationFrame(() => {
      const candidates = panelRef.current?.querySelectorAll<HTMLElement>('[data-finding-id]')
      const el = candidates ? Array.from(candidates).find((node) => node.getAttribute('data-finding-id') === target.id) : null
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      el?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' })
    })
  }, [activeFindings, clampedWalkIdx, activeFiles])

  const dispatchComments = useCallback((prompt: string, list: InlineComment[], toastText: string) => {
    if (!prompt.trim()) return
    window.dispatchEvent(new CustomEvent('aether:send-review-comments', { detail: { prompt, comments: list } }))
    useStore.getState().triggerToast(toastText, 'success')
  }, [])

  const sendBatchedComments = useCallback(() => {
    if (comments.length === 0) return
    const scopeLabel = REVIEW_SCOPES.find((s) => s.id === scope)?.label
    dispatchComments(formatReviewCommentsPrompt(comments, { scopeLabel }), comments, tr('review.comments_sent', 'Sent {0} review comment(s) to chat', comments.length))
    setComments([])
  }, [comments, scope, dispatchComments])

  return (
    <div
      ref={panelRef}
      onKeyDown={(e) => {
        const tag = (e.target as HTMLElement)?.tagName
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && comments.length > 0 && tag !== 'TEXTAREA' && tag !== 'INPUT') {
          e.preventDefault()
          sendBatchedComments()
        }
      }}
      className={`h-full flex flex-col min-h-0 ${className}`}
      style={{ backgroundColor: 'var(--bg-primary)', color: 'var(--text-primary)' }}
    >
      {/* Header: Scope Bar + View Controls */}
      <div className="px-3 pt-2.5 pb-2 space-y-2 border-b shrink-0" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-secondary)' }}>
        <div className="flex items-center justify-between gap-2">
          <div className="inline-flex items-center rounded-[6px] border p-0.5 gap-0.5 overflow-x-auto" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--content-bg)' }} role="tablist" aria-label={tr('review.scope_label', 'Diff scope')}>
            {REVIEW_SCOPES.map((item) => {
              const active = scope === item.id
              return (
                <button
                  key={item.id} type="button" role="tab" aria-selected={active}
                  disabled={item.id !== 'session' && !diff.isGitRepo}
                  onClick={() => setScope(item.id)}
                  className="px-2 py-0.5 rounded-[4px] text-[11px] font-medium hover:text-[var(--text-primary)] active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none cursor-pointer whitespace-nowrap"
                  style={{ backgroundColor: active ? 'var(--accent)' : 'transparent', color: active ? 'var(--accent-fg)' : 'var(--text-secondary)' }}
                >
                  {tr(item.key, item.label)}
                </button>
              )
            })}
          </div>
          <div className="flex items-center gap-1.5 font-mono text-[10.5px] tabular-nums shrink-0">
            {diff.branch && isGitMode && (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[4px] border max-w-[120px] truncate" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--content-bg)', color: 'var(--text-secondary)' }} title={scope === 'branch' && diff.baseBranch ? `${diff.branch} vs ${diff.baseBranch}` : diff.branch}>
                <GitBranch size={10} className="shrink-0" style={{ color: 'var(--accent)' }} />
                <span className="truncate">{scope === 'branch' && diff.baseBranch ? `${diff.branch} / ${diff.baseBranch}` : diff.branch}</span>
              </span>
            )}
            {totals.added > 0 && <span className="font-semibold" style={{ color: 'var(--success)' }}>+{totals.added}</span>}
            {totals.removed > 0 && <span className="font-semibold" style={{ color: 'var(--error)' }}>-{totals.removed}</span>}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex-1 min-w-[120px] flex items-center gap-1.5 h-7 rounded-[6px] border px-2" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--content-bg)' }}>
            <Search size={12} className="shrink-0 text-[var(--text-muted)]" />
            <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('chat.review_search_placeholder')} className="flex-1 min-w-0 bg-transparent outline-none text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)]" />
            {search && (
              <button type="button" onClick={() => setSearch('')} aria-label={t('common.clear')} className="text-[var(--text-muted)] hover:text-[var(--text-primary)] active:scale-[0.95] disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none rounded-[4px] cursor-pointer"><X size={11} /></button>
            )}
          </div>
          <button type="button" onClick={toggleAll} disabled={filteredFiles.length === 0} title={allExpanded ? t('chat.review_collapse_all') : t('chat.review_expand_all')} aria-label={allExpanded ? t('chat.review_collapse_all') : t('chat.review_expand_all')} className={`${TOOL_BTN} w-7 px-0`}>
            {allExpanded ? <FoldVertical size={12} /> : <UnfoldVertical size={12} />}
          </button>
          <button type="button" onClick={() => setViewMode((m) => (m === 'unified' ? 'split' : 'unified'))} title={viewMode === 'unified' ? tr('review.switch_split', 'Switch to split diff') : tr('review.switch_unified', 'Switch to unified diff')} className={TOOL_BTN}>
            {viewMode === 'unified' ? <Rows2 size={12} /> : <Columns2 size={12} />}
            <span>{viewMode === 'unified' ? tr('review.unified', 'Unified') : tr('review.split', 'Split')}</span>
          </button>
          <button type="button" onClick={() => setChaptersOpen((v) => !v)} aria-pressed={chaptersOpen} className={TOOL_BTN}>
            <span>{tr('review.chapters', 'Chapters')}</span>
          </button>
          <button type="button" onClick={() => { loadGitDiff(scope, false); loadBackgroundReviews() }} disabled={diff.loading} title={tr('review.refresh', 'Refresh diff')} aria-label={tr('review.refresh', 'Refresh diff')} className={`${TOOL_BTN} w-7 px-0`}>
            <RefreshCw size={12} className={diff.loading ? 'animate-spin motion-reduce:animate-none' : ''} />
          </button>
          {diff.isGitRepo && (
            <button type="button" onClick={() => { const next = !commit.open; setCommit((c) => ({ ...c, open: next })); if (next && !commit.msg) draftCommitMessage() }} disabled={activeFiles.length === 0} aria-expanded={commit.open} className={TOOL_BTN}>
              <GitCommit size={12} style={{ color: 'var(--accent)' }} /><span>{t('filesummary.commit')}</span>
            </button>
          )}
          <button type="button" onClick={() => setReview((r) => ({ ...r, configOpen: !r.configOpen }))} disabled={review.running || activeFiles.length === 0} aria-expanded={review.configOpen} className={PRIMARY_BTN} style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}>
            <ShieldCheck size={12} /><span>{review.running ? tr('review.ai_running', 'Reviewing...') : tr('review.ai_review', 'AI Review')}</span>
          </button>
        </div>

        {/* Commit Popover */}
        {commit.open && (
          <div className="rounded-[8px] border p-2 flex items-center gap-1.5" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--content-bg)' }}>
            <input type="text" value={commit.msg} onChange={(e) => setCommit((c) => ({ ...c, msg: e.target.value }))} disabled={commit.crafting || commit.committing} placeholder={commit.crafting ? tr('review.crafting_msg', 'Drafting commit message...') : t('filesummary.commit_input_placeholder')} onKeyDown={(e) => { if (e.key === 'Enter' && commit.msg.trim()) handleCommit() }} className="flex-1 min-w-0 px-2 py-1 text-xs font-mono rounded-[6px] border outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-primary)', color: 'var(--text-primary)' }} />
            <button type="button" onClick={draftCommitMessage} disabled={commit.crafting || commit.committing} title={tr('review.redraft', 'Re-draft commit message')} aria-label={tr('review.redraft', 'Re-draft commit message')} className={TOOL_BTN}><RotateCcw size={11} className={commit.crafting ? 'animate-spin motion-reduce:animate-none' : ''} /></button>
            <button type="button" onClick={handleCommit} disabled={!commit.msg.trim() || commit.crafting || commit.committing} className={PRIMARY_BTN} style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}>
              {commit.committing ? <RotateCcw size={11} className="animate-spin motion-reduce:animate-none" /> : <Check size={11} />}<span>{t('filesummary.commit_confirm')}</span>
            </button>
          </div>
        )}

        {/* AI Review Options */}
        {review.configOpen && (
          <div className="rounded-[8px] border p-2 flex flex-wrap items-center gap-1.5" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--content-bg)' }}>
            <select value={review.modelId} onChange={(e) => setReview((r) => ({ ...r, modelId: e.target.value }))} aria-label={tr('review.model_picker', 'Review model')} className="h-7 px-2 rounded-[6px] border text-[11px] outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] max-w-[180px]" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-primary)', color: 'var(--text-primary)' }}>
              <option value="">{tr('review.default_model', 'Default Model')}</option>
              {allModels.map((m) => <option key={m.id} value={String(m.id)}>{m.display_name || m.model_name}</option>)}
            </select>
            <input type="text" value={review.focus} onChange={(e) => setReview((r) => ({ ...r, focus: e.target.value }))} onKeyDown={(e) => { if (e.key === 'Enter') handleRunReview() }} placeholder={tr('review.focus_placeholder', 'Optional focus (e.g. security, concurrency)...')} className="flex-1 min-w-[140px] h-7 px-2 rounded-[6px] border text-xs outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-primary)', color: 'var(--text-primary)' }} />
            <button type="button" onClick={handleRunReview} disabled={review.running} className={PRIMARY_BTN} style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}>
              {review.running ? <RotateCcw size={11} className="animate-spin motion-reduce:animate-none" /> : <ShieldCheck size={11} />}<span>{tr('review.run_now', 'Run Review')}</span>
            </button>
          </div>
        )}
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto overscroll-contain p-3 space-y-2.5 min-h-0">
        {!diff.isGitRepo && (
          <div className="rounded-[8px] border px-2.5 py-1.5 text-[11px]" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-secondary)', color: 'var(--text-secondary)' }}>
            {tr('review.not_git_notice', 'Not a Git repository. Showing edits recorded in this session.')}
          </div>
        )}

        {review.error && (
          <div className="flex items-center justify-between gap-2 rounded-[8px] border px-2.5 py-2 text-xs" style={{ borderColor: 'var(--error)', backgroundColor: 'var(--bg-secondary)', color: 'var(--error)' }}>
            <span className="flex items-center gap-1.5 min-w-0"><AlertTriangle size={13} className="shrink-0" /><span className="truncate">{review.error}</span></span>
            <button type="button" onClick={handleRunReview} disabled={review.running} className={TOOL_BTN}>{tr('review.retry', 'Retry')}</button>
          </div>
        )}

        {/* AI Review Findings Banner */}
        {review.ranOnce && (
          <div className="rounded-[10px] border p-2.5 space-y-1.5" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-secondary)' }}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center flex-wrap gap-1.5 text-[11px]">
                <ShieldCheck size={13} style={{ color: activeFindings.length > 0 ? 'var(--warning)' : 'var(--success)' }} />
                <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {activeFindings.length > 0 ? tr('review.findings_count', '{0} Findings', activeFindings.length) : tr('review.findings_clean', 'No issues found')}
                </span>
                {(['critical', 'high', 'medium', 'low'] as const).map((sev) => sevCounts[sev] > 0 ? (
                  <span key={sev} className="font-mono text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded-[4px] border tabular-nums" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--content-bg)', color: SEVERITY_COLOR[sev] }}>{sev} {sevCounts[sev]}</span>
                ) : null)}
                {review.modelName && <span className="font-mono text-[10px] truncate max-w-[140px]" style={{ color: 'var(--text-muted)' }}>{review.modelName}</span>}
              </div>
              <div className="flex items-center gap-1">
                {activeFindings.length > 0 && (
                  <>
                    <button type="button" onClick={() => stepFinding(-1)} title={tr('review.prev_finding', 'Previous finding')} aria-label={tr('review.prev_finding', 'Previous finding')} className={`${TOOL_BTN} w-6 h-6 px-0`}><ChevronLeft size={12} /></button>
                    <span className="font-mono text-[10.5px] tabular-nums px-1" style={{ color: 'var(--text-secondary)' }}>{clampedWalkIdx >= 0 ? `${clampedWalkIdx + 1}/${activeFindings.length}` : `0/${activeFindings.length}`}</span>
                    <button type="button" onClick={() => stepFinding(1)} title={tr('review.next_finding', 'Next finding')} aria-label={tr('review.next_finding', 'Next finding')} className={`${TOOL_BTN} w-6 h-6 px-0`}><ChevronRight size={12} /></button>
                    <button type="button" onClick={() => dispatchComments(formatFindingsPrompt(activeFindings), activeFindings.map(findingToInlineComment), tr('review.fixes_sent', 'Sent {0} findings to chat', activeFindings.length))} className={PRIMARY_BTN} style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}>
                      {tr('review.apply_all_fixes', 'Apply All Fixes')}
                    </button>
                  </>
                )}
                <button type="button" onClick={() => setReview((r) => ({ ...r, ranOnce: false, issues: [], summary: '', walkIdx: -1 }))} aria-label={t('common.close')} className={`${TOOL_BTN} w-6 h-6 px-0`}><X size={11} /></button>
              </div>
            </div>
            {review.summary && (
              <p className="text-[11px] leading-snug line-clamp-3 whitespace-pre-line" style={{ color: 'var(--text-secondary)' }} title={review.summary}>
                {review.summary}
              </p>
            )}
          </div>
        )}

        {/* Recent Background Reviews */}
        {bgReviews.length > 0 && (
          <div className="rounded-[10px] border overflow-hidden" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--content-bg)' }}>
            <button type="button" onClick={() => setBgOpen((v) => !v)} aria-expanded={bgOpen} className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11px] font-medium hover:bg-[var(--bg-secondary)] active:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none cursor-pointer" style={{ color: 'var(--text-secondary)' }}>
              <span className="inline-flex items-center gap-1.5"><History size={12} style={{ color: 'var(--accent)' }} /><span>{tr('review.bg_reviews', 'Background Reviews ({0})', bgReviews.length)}</span></span>
              {bgOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            </button>
            {bgOpen && (
              <div className="border-t divide-y" style={{ borderColor: 'var(--border)' }}>
                {bgReviews.map((entry) => (
                  <div key={String(entry.id)} className="px-2.5 py-2 flex items-center justify-between gap-2 text-[11px]" style={{ borderColor: 'var(--border)' }}>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono font-medium truncate" style={{ color: 'var(--text-primary)' }}>{entry.title}</span>
                        <span className="font-mono text-[10px] px-1 rounded-[4px] border tabular-nums shrink-0" style={{ borderColor: 'var(--border)', color: entry.issues.length > 0 ? 'var(--warning)' : 'var(--success)' }}>{entry.issues.length}</span>
                      </div>
                      {entry.summary && <p className="text-[10.5px] truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>{entry.summary.split('\n')[0]}</p>}
                    </div>
                    {entry.issues.length > 0 && (
                      <button type="button" onClick={() => { setReview((r) => ({ ...r, issues: entry.issues, summary: entry.summary || '', ranOnce: true, modelName: entry.title, dismissed: {}, walkIdx: 0 })); setBgOpen(false) }} className={TOOL_BTN}>
                        {tr('review.load_findings', 'Inspect')}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Diff Body States */}
        {diff.loading ? (
          <div className="flex items-center justify-center gap-2 py-14 text-xs" style={{ color: 'var(--text-muted)' }}>
            <RefreshCw size={14} className="animate-spin motion-reduce:animate-none" /><span>{t('common.loading')}</span>
          </div>
        ) : diff.error ? (
          <div className="rounded-[10px] border p-4 text-center space-y-2" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-secondary)' }}>
            <AlertTriangle size={18} className="mx-auto" style={{ color: 'var(--error)' }} />
            <p className="text-xs" style={{ color: 'var(--text-primary)' }}>{diff.error}</p>
            <button type="button" onClick={() => loadGitDiff(scope, false)} className={TOOL_BTN}>{tr('review.retry', 'Retry')}</button>
          </div>
        ) : activeFiles.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-14 text-center px-6 space-y-2">
            <FileCode size={26} style={{ color: 'var(--text-muted)' }} />
            <p className="text-xs font-medium" style={{ color: 'var(--text-primary)' }}>{tr('review.empty_scope', 'No changes in {0}', REVIEW_SCOPES.find((s) => s.id === scope)?.label || scope)}</p>
            <p className="text-[11px] max-w-[260px]" style={{ color: 'var(--text-muted)' }}>{scope === 'session' ? t('chat.review_empty_desc') : tr('review.empty_hint', 'Switch scope or refresh after editing files.')}</p>
            <div className="flex items-center gap-1.5 pt-1">
              <button type="button" onClick={() => loadGitDiff(scope, false)} className={TOOL_BTN}><RefreshCw size={11} /><span>{tr('review.refresh', 'Refresh')}</span></button>
              {scope !== 'all' && diff.isGitRepo && <button type="button" onClick={() => setScope('all')} className={TOOL_BTN}>{tr('review.view_all', 'View All Changes')}</button>}
              {scope !== 'session' && fallbackSummary.fileCount > 0 && <button type="button" onClick={() => setScope('session')} className={TOOL_BTN}>{tr('review.view_session', 'View Session Edits')}</button>}
            </div>
          </div>
        ) : filteredFiles.length === 0 ? (
          <div className="text-center py-10 text-xs" style={{ color: 'var(--text-muted)' }}>{t('common.no_results')}</div>
        ) : chaptersOpen ? (
          <DiffChaptersView
            files={filteredFiles.map((f) => ({ path: f.path, added: f.added, removed: f.removed }))}
            onSelectFile={(p) => { setChaptersOpen(false); setExpandedPaths((prev) => ({ ...prev, [p]: true })) }}
          />
        ) : (
          filteredFiles.map((file) => (
            <ReviewDiffView
              key={file.path} file={file} scope={scope} isGitMode={isGitMode} viewMode={viewMode}
              expanded={Boolean(expandedPaths[file.path])} viewed={viewedMap[file.path] === getFileDiffFingerprint(file)}
              busyKey={busyKey} comments={comments.filter((c) => c.file === file.path)}
              findings={activeFindings.filter((f) => matchFindingToFile(f.file, file.path))}
              activeFindingId={activeFinding?.id ?? null} copiedPath={copiedPath}
              onToggleExpand={toggleExpand} onToggleViewed={() => toggleViewed(file)}
              onCopyPath={handleCopyPath} onOpenExternal={handleOpenExternal}
              onStageFile={(p) => runGitMutation('stage', { files: [p] }, `file:${p}`, tr('review.staged_toast', 'Staged {0}', p))}
              onUnstageFile={(p) => runGitMutation('unstage', { files: [p] }, `file:${p}`, tr('review.unstaged_toast', 'Unstaged {0}', p))}
              onRevertFile={(p) => runGitMutation('revert', { files: [p] }, `file:${p}`, tr('review.reverted_toast', 'Reverted {0}', p))}
              onStageHunk={(_, h) => handleHunkOp('stage', file, h)}
              onUnstageHunk={(_, h) => handleHunkOp('unstage', file, h)}
              onRevertHunk={(_, h) => handleHunkOp('revert', file, h)}
              onAddComment={(entry) => setComments((prev) => [...prev, { ...entry, id: `rc-${Date.now()}-${++commentSeqRef.current}` }])}
              onRemoveComment={(id) => setComments((prev) => prev.filter((c) => c.id !== id))}
              onFixFinding={(f) => dispatchComments(formatFindingsPrompt([f]), [findingToInlineComment(f)], tr('review.fix_sent', 'Sent fix request to chat'))}
              onDismissFinding={(id) => {
                const target = activeFindings.find((f) => f.id === id) as (ReviewIssue & { fingerprint?: string }) | undefined
                if (target?.fingerprint && typeof reviewApi?.dismissFinding === 'function') {
                  void reviewApi.dismissFinding({ fingerprint: target.fingerprint, reason: 'dismissed in review panel' }).catch(() => {})
                }
                setReview((r) => ({ ...r, dismissed: { ...r.dismissed, [id]: true } }))
              }}
            />
          ))
        )}
      </div>

      {/* Sticky Inline Comments Footer Bar */}
      {comments.length > 0 && (
        <div className="shrink-0 border-t px-3 py-2 flex items-center justify-between gap-2" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-secondary)' }}>
          <span className="text-xs font-medium tabular-nums" style={{ color: 'var(--text-primary)' }}>
            {comments.length === 1 ? tr('review.one_comment_ready', '1 comment ready') : tr('review.comments_ready', '{0} comments ready', comments.length)}
          </span>
          <div className="flex items-center gap-1.5">
            <button type="button" onClick={() => setComments([])} className={TOOL_BTN}>{t('common.clear')}</button>
            <button type="button" onClick={sendBatchedComments} className={PRIMARY_BTN} style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}>
              <Send size={11} /><span>{tr('review.send_to_chat', 'Send to Chat (Ctrl+Enter)')}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
