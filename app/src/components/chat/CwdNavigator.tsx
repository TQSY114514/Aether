import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowUp, Check, ChevronDown, ChevronRight, CornerDownLeft, ExternalLink,
  Folder, FolderGit2, FolderOpen, GitBranch, GitMerge, History, Loader2, Plus, Trash2, X,
} from 'lucide-react'
import { useStore } from '@/store'
import Tooltip from '@/components/Tooltip'
import { t } from '@/utils/i18n'

interface WorktreeItem {
  path: string; name: string; head: string | null; branch: string | null
  detached: boolean; bare: boolean; isMain: boolean; isManaged: boolean; dirty: boolean; changedFiles: number
}

function tr(key: string, fallback: string, ...args: (string | number)[]): string {
  const resolved = t(key, ...args)
  if (resolved !== key) return resolved
  return args.length ? fallback.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)] ?? '')) : fallback
}

const RECENT_CWDS_KEY = 'aether:recent_cwds'
const IS_CASE_INSENSITIVE_FS = typeof navigator !== 'undefined' && /win|mac/i.test(navigator.platform || navigator.userAgent)
const IS_WINDOWS = typeof navigator !== 'undefined' && /win/i.test(navigator.platform || navigator.userAgent)

function normalizeComparePath(p: string, windows = IS_WINDOWS): string {
  if (p.length <= 1 || /^[a-zA-Z]:[\\/]$/.test(p)) return p
  // POSIX allows a literal trailing backslash in a directory name; only strip on Windows.
  return windows ? p.replace(/[\\/]+$/, '') : p.replace(/\/+$/, '')
}

export function samePath(a: string, b: string, caseInsensitive = IS_CASE_INSENSITIVE_FS, windows = IS_WINDOWS): boolean {
  const na = normalizeComparePath(a, windows)
  const nb = normalizeComparePath(b, windows)
  return caseInsensitive ? na.toLowerCase() === nb.toLowerCase() : na === nb
}

export function computePopoverPosition(
  rect: { left: number; right: number },
  viewportWidth: number,
): { alignRight: boolean; clampedLeft: number | null } {
  const margin = 16
  const popW = Math.min(390, Math.max(0, viewportWidth - margin * 2))
  const leftFits = rect.left + popW <= viewportWidth - margin
  const rightFits = rect.right - popW >= margin
  if (!leftFits && rightFits) return { alignRight: true, clampedLeft: null }
  if (leftFits) return { alignRight: false, clampedLeft: null }
  const maxViewportLeft = Math.max(margin, viewportWidth - margin - popW)
  return { alignRight: false, clampedLeft: Math.max(margin, Math.min(rect.left, maxViewportLeft)) - rect.left }
}

type Props = {
  activeCwd: string | null
  headerGit: { branch?: string; isClean?: boolean } | null
  headerRule: { has: boolean; fileName: string | null } | null
  isStreaming: boolean
  onFallbackWorkspaceChange?: (dir: string) => void
}

function loadRecentCwds(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_CWDS_KEY) || '[]')
    return Array.isArray(parsed) ? parsed.filter((p): p is string => typeof p === 'string' && p.trim().length > 0) : []
  } catch { return [] }
}

function saveRecentCwd(dir: string) {
  try {
    const next = [dir, ...loadRecentCwds().filter((p) => !samePath(p, dir))].slice(0, 8)
    localStorage.setItem(RECENT_CWDS_KEY, JSON.stringify(next))
  } catch {}
}

function buildBreadcrumbs(cwd: string | null): { label: string; fullPath: string }[] {
  if (!cwd) return []
  if (/^[a-zA-Z]:/.test(cwd) || cwd.includes('\\')) {
    const norm = cwd.replace(/\//g, '\\')
    const m = norm.match(/^([a-zA-Z]:)\\?(.*)$/)
    if (!m) return [{ label: norm, fullPath: norm }]
    const drive = m[1] + '\\'
    const crumbs: { label: string; fullPath: string }[] = [{ label: m[1], fullPath: drive }]
    let acc = drive
    for (const seg of m[2].split('\\').filter(Boolean)) {
      acc = acc.endsWith('\\') ? `${acc}${seg}` : `${acc}\\${seg}`
      crumbs.push({ label: seg, fullPath: acc })
    }
    return crumbs
  }
  const crumbs: { label: string; fullPath: string }[] = [{ label: '/', fullPath: '/' }]
  let acc = ''
  for (const seg of cwd.split('/').filter(Boolean)) {
    acc += '/' + seg
    crumbs.push({ label: seg, fullPath: acc })
  }
  return crumbs
}

function splitNameAndParent(p: string): { name: string; parent: string } {
  const clean = p.replace(/[\\/]+$/, '')
  const idx = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'))
  if (idx < 0) return { name: clean || p, parent: '' }
  return { name: clean.slice(idx + 1) || clean, parent: clean.slice(0, idx) || clean.slice(0, idx + 1) }
}

/** Minimal top-bar CWD pill + terminal-style path navigator & Git worktree switcher popover. */
export default function CwdNavigator({ activeCwd, headerGit, headerRule, isStreaming, onFallbackWorkspaceChange }: Props) {
  const currentSessionId = useStore((s) => s.currentSessionId)
  const setSessionCwd = useStore((s) => s.setSessionCwd)

  const [open, setOpen] = useState(false)
  const [popoverPos, setPopoverPos] = useState<{ alignRight: boolean; clampedLeft: number | null }>({ alignRight: true, clampedLeft: null })
  const [draft, setDraft] = useState(activeCwd || '')
  const [error, setError] = useState<string | null>(null)
  const [recentCwds, setRecentCwds] = useState<string[]>([])
  const [wtExpanded, setWtExpanded] = useState(false)
  const [wtList, setWtList] = useState<WorktreeItem[]>([])
  const [wtRepoRoot, setWtRepoRoot] = useState<string | null>(null)
  const [wtLoading, setWtLoading] = useState(false)
  const [wtError, setWtError] = useState<string | null>(null)
  const [wtCreateOpen, setWtCreateOpen] = useState(false)
  const [wtNewBranch, setWtNewBranch] = useState('')
  const [wtSwitchAfter, setWtSwitchAfter] = useState(true)
  const [wtBusyKey, setWtBusyKey] = useState<string | null>(null)
  const [wtPending, setWtPending] = useState<{ path: string; kind: 'merge' | 'remove'; label: string } | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const wtGenRef = useRef(0)
  const wtToggledRef = useRef(false)

  useEffect(() => {
    setDraft(activeCwd || '')
    setError(null)
    if (!open) { setWtPending(null); setWtError(null); setWtCreateOpen(false) }
  }, [activeCwd, open])

  const loadWorktrees = useCallback(async () => {
    const api = window.electronAPI?.worktree
    if (!headerGit || !api?.list) { setWtList([]); setWtRepoRoot(null); return }
    const gen = ++wtGenRef.current
    setWtLoading(true)
    setWtError(null)
    try {
      let res = await api.list({ cwd: activeCwd || undefined, sessionId: currentSessionId ?? undefined })
      if (wtGenRef.current !== gen) return
      if (res?.ok && res.isGitRepo !== false && Array.isArray(res.worktrees)) {
        // When inside a linked worktree, entry [0] from `git worktree list` is the primary checkout;
        // re-list from it so `isMain` / `isManaged` reflect the true repository root.
        const primary = res.worktrees[0]?.path
        if (primary && res.root && !samePath(primary, res.root)) {
          const fromPrimary = await api.list({ cwd: primary, sessionId: currentSessionId ?? undefined }).catch(() => null)
          if (wtGenRef.current !== gen) return
          if (fromPrimary?.ok && Array.isArray(fromPrimary.worktrees)) res = fromPrimary
        }
        const list = (res.worktrees || []).filter((w) => !w.bare)
        setWtList(list)
        setWtRepoRoot(res.root || list[0]?.path || activeCwd || null)
        if (list.length > 1 && !wtToggledRef.current) setWtExpanded(true)
      } else {
        setWtList([])
        setWtRepoRoot(null)
        if (res && !res.ok && res.error) setWtError(res.error)
      }
    } catch (err: any) {
      if (wtGenRef.current === gen) setWtError(err?.message || tr('cwd.wt_load_failed', 'Failed to list worktrees'))
    } finally {
      if (wtGenRef.current === gen) setWtLoading(false)
    }
  }, [headerGit, activeCwd, currentSessionId])

  useEffect(() => {
    if (!open) return
    setRecentCwds(loadRecentCwds())
    if (headerGit) void loadWorktrees()
    const updatePosition = () => {
      if (containerRef.current && typeof window !== 'undefined') {
        setPopoverPos(computePopoverPosition(containerRef.current.getBoundingClientRect(), window.innerWidth))
      }
    }
    updatePosition()
    requestAnimationFrame(() => inputRef.current?.select())
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    return () => { window.removeEventListener('resize', updatePosition); window.removeEventListener('scroll', updatePosition, true) }
  }, [open, headerGit, loadWorktrees])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (wtPending) { setWtPending(null); return }
      if (wtCreateOpen) { setWtCreateOpen(false); return }
      setOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('mousedown', onPointerDown); document.removeEventListener('keydown', onKeyDown) }
  }, [open, wtPending, wtCreateOpen])

  const displayFolder = useMemo(() => {
    if (!activeCwd) return t('cwd.default_short')
    const clean = activeCwd.replace(/[\\/]+$/, '')
    const parts = clean.replace(/\\/g, '/').split('/').filter(Boolean)
    return parts[parts.length - 1] || clean || '/'
  }, [activeCwd])

  const breadcrumbs = useMemo(() => buildBreadcrumbs(activeCwd), [activeCwd])
  const parentCwd = breadcrumbs.length > 1 ? breadcrumbs[breadcrumbs.length - 2].fullPath : null
  const mainWtPath = useMemo(() => wtList.find((w) => w.isMain)?.path || wtList[0]?.path || wtRepoRoot || activeCwd, [wtList, wtRepoRoot, activeCwd])

  const applyPath = async (target: string, closeOnSuccess = true) => {
    const trimmed = target.trim()
    if (!trimmed || isStreaming) return
    setError(null)
    try {
      if (currentSessionId) {
        await setSessionCwd(trimmed)
      } else {
        const res = await window.electronAPI?.agent?.setWorkspace?.({ dir: trimmed })
        const canonical = res?.root || trimmed
        saveRecentCwd(canonical)
        onFallbackWorkspaceChange?.(canonical)
      }
      setRecentCwds(loadRecentCwds())
      if (closeOnSuccess) setOpen(false)
    } catch (err: any) {
      setError(err?.message || t('cwd.invalid_path'))
    }
  }

  const handleCreateWorktree = async () => {
    const trimmed = wtNewBranch.trim()
    const api = window.electronAPI?.worktree
    if (!trimmed || isStreaming || wtBusyKey || !api?.create) return
    setWtBusyKey('__create__')
    setWtError(null)
    try {
      const res = await api.create({ cwd: mainWtPath || undefined, sessionId: currentSessionId ?? undefined, branch: trimmed })
      const createdPath = res?.path || res?.dir
      if (!res?.ok || !createdPath) {
        const msg = res?.error || tr('cwd.wt_create_failed', 'Failed to create worktree')
        setWtError(msg)
        useStore.getState().triggerToast(msg, 'error')
        return
      }
      setWtNewBranch('')
      setWtCreateOpen(false)
      useStore.getState().triggerToast(tr('cwd.wt_created', 'Worktree ready: {0}', res.branch || trimmed), 'success')
      if (wtSwitchAfter) await applyPath(createdPath, true)
      else await loadWorktrees()
    } catch (err: any) {
      const msg = err?.message || tr('cwd.wt_create_failed', 'Failed to create worktree')
      setWtError(msg)
      useStore.getState().triggerToast(msg, 'error')
    } finally { setWtBusyKey(null) }
  }

  const handleConfirmWorktreeAction = async (wt: WorktreeItem, kind: 'merge' | 'remove') => {
    const api = window.electronAPI?.worktree
    if (isStreaming || wtBusyKey || !api) return
    setWtBusyKey(wt.path)
    setWtError(null)
    try {
      if (kind === 'merge') {
        const res = await api.merge({
          cwd: mainWtPath || undefined, sessionId: currentSessionId ?? undefined,
          name: wt.isManaged ? wt.name : undefined, branch: wt.branch || undefined,
        })
        if (!res?.ok) {
          const msg = res?.conflicts?.length
            ? tr('cwd.wt_merge_conflicts', 'Merge conflicts: {0}', res.conflicts.slice(0, 3).join(', '))
            : res?.error || tr('cwd.wt_merge_failed', 'Failed to merge worktree')
          setWtError(msg)
          useStore.getState().triggerToast(msg, 'error')
          return
        }
        setWtPending(null)
        useStore.getState().triggerToast(tr('cwd.wt_merged', 'Merged {0}', wt.branch || wt.name), 'success')
        await loadWorktrees()
      } else {
        if (activeCwd && samePath(wt.path, activeCwd) && mainWtPath && !samePath(mainWtPath, wt.path)) {
          await applyPath(mainWtPath, false)
        }
        const res = await api.remove({
          cwd: mainWtPath || undefined, sessionId: currentSessionId ?? undefined,
          name: wt.isManaged ? wt.name : undefined, worktreePath: wt.path, branch: wt.branch || undefined, pruneBranch: true,
        })
        if (!res?.ok) {
          const msg = res?.error || tr('cwd.wt_remove_failed', 'Failed to remove worktree')
          setWtError(msg)
          useStore.getState().triggerToast(msg, 'error')
          return
        }
        setWtPending(null)
        useStore.getState().triggerToast(tr('cwd.wt_removed', 'Removed worktree {0}', wt.branch || wt.name), 'success')
        await loadWorktrees()
      }
    } catch (err: any) {
      const msg = err?.message || tr('cwd.wt_action_failed', 'Worktree operation failed')
      setWtError(msg)
      useStore.getState().triggerToast(msg, 'error')
    } finally { setWtBusyKey(null) }
  }

  const handleBrowse = async () => {
    if (isStreaming) return
    try {
      const picked = await window.electronAPI?.system?.pickDirectory?.()
      if (picked) await applyPath(picked)
    } catch (err: any) {
      setError(err?.message || t('cwd.invalid_path'))
    }
  }

  const handleReveal = async () => {
    const target = activeCwd || (await window.electronAPI?.agent?.getWorkspace?.(currentSessionId ?? undefined))
    if (target) window.electronAPI?.system?.openPath?.(target)
  }

  const iconBtn = 'h-6 w-6 rounded-[5px] border flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--content-bg)] active:scale-[0.96] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none'

  return (
    <div ref={containerRef} className="relative flex items-center">
      <Tooltip text={`${activeCwd || '~'}${headerGit?.branch ? ` (${headerGit.branch})` : ''} · ${t('cwd.click_to_navigate')}`}>
        <button
          type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-haspopup="dialog" aria-label={t('cwd.navigator_title')}
          className="h-7 flex items-center gap-1.5 px-2.5 rounded-[6px] border text-xs transition-colors motion-reduce:transition-none hover:bg-[var(--bg-secondary)] active:scale-[0.99] disabled:opacity-45 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer"
          style={{ backgroundColor: open ? 'var(--bg-secondary)' : 'var(--content-bg)', borderColor: open ? 'var(--accent)' : 'var(--border)', color: 'var(--text-primary)' }}
        >
          {headerGit ? <FolderGit2 size={12} className="text-[var(--accent)] shrink-0" /> : <Folder size={12} className="text-[var(--accent)] shrink-0" />}
          <span className="truncate max-w-[130px] text-[11px] font-medium font-mono">{displayFolder}</span>
          {headerGit?.branch && (
            <span className="font-mono text-[10px] text-[var(--text-muted)] flex items-center gap-1 pl-0.5">
              <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: headerGit.isClean ? 'var(--success)' : 'var(--warning)' }} />
              <span className="truncate max-w-[65px]">{headerGit.branch}</span>
            </span>
          )}
          <ChevronDown size={11} className={`text-[var(--text-muted)] shrink-0 transition-transform duration-150 motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} />
        </button>
      </Tooltip>

      {open && (
        <div
          role="dialog" aria-label={t('cwd.navigator_title')}
          className={`popover-scale-up absolute top-full ${popoverPos.clampedLeft === null ? (popoverPos.alignRight ? 'right-0' : 'left-0') : ''} mt-1.5 w-[390px] max-w-[calc(100vw-32px)] max-h-[min(520px,80vh)] overflow-y-auto rounded-[10px] border z-50 p-3 flex flex-col gap-2.5`}
          style={{ backgroundColor: 'var(--bg-secondary)', borderColor: 'var(--border)', boxShadow: 'var(--shadow-card)', ...(popoverPos.clampedLeft !== null ? { left: `${popoverPos.clampedLeft}px` } : {}) }}
        >
          {/* Header + quiet rules badge + quick actions */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">{t('cwd.navigator_title')}</span>
              {headerRule?.has && (
                <span className="px-1.5 py-0.5 rounded-[4px] border font-mono text-[10px] text-[var(--accent)] truncate" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--content-bg)' }}>
                  {headerRule.fileName || 'AGENTS.md'}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1 shrink-0">
              {parentCwd && (
                <Tooltip text={t('cwd.parent_dir')}>
                  <button type="button" disabled={isStreaming} onClick={() => applyPath(parentCwd, false)}
                    className="h-6 px-1.5 rounded-[5px] border flex items-center gap-0.5 text-[10px] font-mono text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--content-bg)] active:scale-[0.96] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none"
                    style={{ borderColor: 'var(--border)' }}
                  >
                    <ArrowUp size={11} /><span>..</span>
                  </button>
                </Tooltip>
              )}
              <Tooltip text={t('cwd.browse_folder')}>
                <button type="button" disabled={isStreaming} onClick={handleBrowse} className={iconBtn} style={{ borderColor: 'var(--border)' }} aria-label={t('cwd.browse_folder')}>
                  <FolderOpen size={12} />
                </button>
              </Tooltip>
              <Tooltip text={t('cwd.reveal')}>
                <button type="button" onClick={handleReveal} className={iconBtn} style={{ borderColor: 'var(--border)' }} aria-label={t('cwd.reveal')}>
                  <ExternalLink size={12} />
                </button>
              </Tooltip>
            </div>
          </div>

          {/* Terminal address bar input */}
          <form onSubmit={(e) => { e.preventDefault(); applyPath(draft) }} className="flex items-center gap-1.5">
            <input
              ref={inputRef} type="text" value={draft}
              onChange={(e) => { setDraft(e.target.value); if (error) setError(null) }}
              disabled={isStreaming} placeholder={t('cwd.input_placeholder')}
              className="flex-1 h-7 px-2 rounded-[6px] border font-mono text-[11px] bg-[var(--content-bg)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)] disabled:opacity-50"
              style={{ borderColor: error ? 'var(--error)' : 'var(--border)' }}
            />
            <button
              type="submit" disabled={isStreaming || !draft.trim()} aria-label={t('cwd.go')}
              className="h-7 px-2 rounded-[6px] border text-[11px] font-medium flex items-center gap-1 transition-colors motion-reduce:transition-none hover:bg-[var(--content-bg)] active:scale-[0.97] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
              style={{ borderColor: 'var(--border)', color: 'var(--text-primary)' }}
            >
              <CornerDownLeft size={11} /><span>{t('cwd.go')}</span>
            </button>
          </form>

          {error && <p role="alert" className="text-[11px] text-[var(--error)] leading-snug">{error}</p>}

          {/* Clickable ancestor breadcrumbs */}
          {breadcrumbs.length > 0 && (
            <div className="flex items-center gap-0.5 overflow-x-auto no-scrollbar pb-0.5 border-b" style={{ borderColor: 'var(--border)' }}>
              {breadcrumbs.map((crumb, idx) => {
                const isLast = idx === breadcrumbs.length - 1
                return (
                  <div key={crumb.fullPath} className="flex items-center shrink-0">
                    {idx > 0 && <span className="text-[10px] text-[var(--text-muted)] px-0.5">/</span>}
                    <button
                      type="button" disabled={isStreaming || isLast} onClick={() => applyPath(crumb.fullPath, false)}
                      className={`px-1 py-0.5 rounded-[4px] font-mono text-[10px] transition-colors motion-reduce:transition-none active:scale-[0.98] disabled:opacity-40 disabled:cursor-default focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] ${
                        isLast ? 'text-[var(--text-primary)] font-medium cursor-default' : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--content-bg)] cursor-pointer'
                      }`}
                    >
                      {crumb.label}
                    </button>
                  </div>
                )
              })}
            </div>
          )}

          {/* Collapsible Git Worktree Switcher (shown only in Git repos) */}
          {headerGit && (
            <div className="flex flex-col gap-1.5 pb-1.5 border-b" style={{ borderColor: 'var(--border)' }}>
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button" aria-expanded={wtExpanded}
                  onClick={() => { wtToggledRef.current = true; setWtExpanded((v) => !v) }}
                  className="inline-flex items-center gap-1 text-[10px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] rounded-[4px] transition-colors motion-reduce:transition-none cursor-pointer"
                >
                  {wtExpanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                  <GitBranch size={10} className="text-[var(--accent)]" />
                  <span>{tr('cwd.worktrees', 'Worktrees')}</span>
                  {wtList.length > 0 && <span className="font-mono tabular-nums px-1 rounded-[4px] bg-[var(--content-bg)] text-[var(--text-secondary)]">{wtList.length}</span>}
                </button>
                <button
                  type="button" disabled={isStreaming || Boolean(wtBusyKey)}
                  onClick={() => { wtToggledRef.current = true; setWtExpanded(true); setWtCreateOpen((v) => !v); setWtError(null) }}
                  className="inline-flex items-center gap-0.5 h-5 px-1.5 rounded-[5px] border text-[10px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--content-bg)] active:scale-[0.97] disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none cursor-pointer"
                  style={{ borderColor: 'var(--border)' }}
                >
                  <Plus size={10} /><span>{tr('cwd.wt_new', 'New Worktree')}</span>
                </button>
              </div>

              {wtExpanded && (
                <div className="flex flex-col gap-1.5">
                  {wtCreateOpen && (
                    <form onSubmit={(e) => { e.preventDefault(); void handleCreateWorktree() }} className="rounded-[6px] border p-2 flex flex-col gap-1.5 bg-[var(--content-bg)]" style={{ borderColor: 'var(--border)' }}>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text" value={wtNewBranch} autoFocus disabled={isStreaming || Boolean(wtBusyKey)}
                          onChange={(e) => { setWtNewBranch(e.target.value); if (wtError) setWtError(null) }}
                          placeholder={tr('cwd.wt_branch_placeholder', 'Branch or name (e.g. feat/auth)')}
                          className="flex-1 min-w-0 h-6 px-2 rounded-[5px] border font-mono text-[11px] bg-[var(--bg-secondary)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)] disabled:opacity-50"
                          style={{ borderColor: 'var(--border)' }}
                        />
                        <button
                          type="submit" disabled={isStreaming || !wtNewBranch.trim() || Boolean(wtBusyKey)}
                          className="h-6 px-2 rounded-[5px] text-[10.5px] font-medium bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 active:scale-[0.97] disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-opacity motion-reduce:transition-none cursor-pointer shrink-0 inline-flex items-center gap-1"
                        >
                          {wtBusyKey === '__create__' ? <Loader2 size={10} className="animate-spin motion-reduce:animate-none" /> : <Plus size={10} />}
                          <span>{tr('cwd.wt_create', 'Create')}</span>
                        </button>
                        <button type="button" disabled={Boolean(wtBusyKey)} onClick={() => { setWtCreateOpen(false); setWtNewBranch('') }} className="h-6 w-6 rounded-[5px] flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none cursor-pointer shrink-0" aria-label={t('common.cancel')}>
                          <X size={11} />
                        </button>
                      </div>
                      <label className="inline-flex items-center gap-1.5 text-[10px] text-[var(--text-secondary)] cursor-pointer select-none">
                        <input type="checkbox" checked={wtSwitchAfter} onChange={(e) => setWtSwitchAfter(e.target.checked)} className="accent-[var(--accent)]" />
                        <span>{tr('cwd.wt_switch_after', 'Switch session CWD after create')}</span>
                      </label>
                    </form>
                  )}

                  {wtError && <p role="alert" className="text-[10.5px] text-[var(--error)] leading-snug">{wtError}</p>}

                  {wtLoading && wtList.length === 0 ? (
                    <div className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] py-1">
                      <Loader2 size={11} className="animate-spin motion-reduce:animate-none" /><span>{t('common.loading')}</span>
                    </div>
                  ) : wtList.length === 0 ? (
                    <div className="text-[11px] text-[var(--text-muted)] py-0.5">{tr('cwd.wt_empty', 'No worktrees found.')}</div>
                  ) : (
                    <div className="flex flex-col gap-1 max-h-[164px] overflow-y-auto">
                      {wtList.map((wt) => {
                        const isCurrent = !!activeCwd && samePath(wt.path, activeCwd)
                        const label = wt.branch || (wt.head ? wt.head.slice(0, 7) : wt.name)
                        const isBusy = wtBusyKey === wt.path
                        const pending = wtPending?.path === wt.path ? wtPending : null
                        return (
                          <div key={wt.path} className="flex flex-col gap-1">
                            <div className={`flex items-center gap-1 rounded-[5px] px-1.5 py-1 border ${isCurrent ? 'bg-[var(--content-bg)] border-[var(--accent)]' : 'border-transparent hover:bg-[var(--content-bg)]'} transition-colors motion-reduce:transition-none`}>
                              <button
                                type="button" disabled={isStreaming || isCurrent || Boolean(wtBusyKey)} onClick={() => applyPath(wt.path)} title={wt.path}
                                className="flex-1 min-w-0 flex items-center gap-1.5 text-left hover:text-[var(--text-primary)] active:scale-[0.99] disabled:opacity-60 disabled:cursor-default cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] rounded-[4px] transition-colors motion-reduce:transition-none"
                              >
                                {isCurrent ? <Check size={11} className="shrink-0 text-[var(--accent)]" /> : <GitBranch size={11} className="shrink-0 text-[var(--text-muted)]" />}
                                <span className={`truncate font-mono text-[11px] font-medium ${isCurrent ? 'text-[var(--accent)]' : 'text-[var(--text-primary)]'}`}>{label}</span>
                                {wt.isMain && <span className="px-1 py-0.2 rounded-[4px] border border-[var(--border)] bg-[var(--bg-secondary)] font-mono text-[9.5px] text-[var(--text-muted)] shrink-0">main</span>}
                                {wt.dirty && <span className="font-mono text-[9.5px] tabular-nums shrink-0" style={{ color: 'var(--warning)' }} title={`${wt.changedFiles} changed`}>*{wt.changedFiles}</span>}
                              </button>
                              {!wt.isMain && (
                                <div className="flex items-center gap-0.5 shrink-0">
                                  {wt.branch && (
                                    <Tooltip text={tr('cwd.wt_merge_tip', 'Merge into main')}>
                                      <button
                                        type="button" disabled={isStreaming || Boolean(wtBusyKey)}
                                        onClick={() => setWtPending(pending?.kind === 'merge' ? null : { path: wt.path, kind: 'merge', label })}
                                        className="h-5 px-1.5 rounded-[4px] border border-[var(--border)] text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none cursor-pointer inline-flex items-center gap-0.5"
                                        aria-label={tr('cwd.wt_merge', 'Merge')}
                                      >
                                        <GitMerge size={10} /><span>{tr('cwd.wt_merge', 'Merge')}</span>
                                      </button>
                                    </Tooltip>
                                  )}
                                  {wt.isManaged && (
                                    <Tooltip text={tr('cwd.wt_remove_tip', 'Remove worktree')}>
                                      <button
                                        type="button" disabled={isStreaming || Boolean(wtBusyKey)}
                                        onClick={() => setWtPending(pending?.kind === 'remove' ? null : { path: wt.path, kind: 'remove', label })}
                                        className="h-5 w-5 rounded-[4px] border border-[var(--border)] flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--error)] hover:bg-[var(--bg-secondary)] active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--error)] transition-colors motion-reduce:transition-none cursor-pointer"
                                        aria-label={tr('cwd.wt_remove', 'Remove')}
                                      >
                                        <Trash2 size={10} />
                                      </button>
                                    </Tooltip>
                                  )}
                                </div>
                              )}
                            </div>
                            {pending && (
                              <div className="flex items-center justify-between gap-2 px-2 py-1 rounded-[5px] border bg-[var(--content-bg)] text-[10.5px]" style={{ borderColor: pending.kind === 'remove' ? 'var(--error)' : 'var(--accent)' }}>
                                <span className="truncate text-[var(--text-secondary)]">
                                  {pending.kind === 'merge' ? tr('cwd.wt_confirm_merge', 'Merge {0}?', pending.label) : tr('cwd.wt_confirm_remove', 'Remove {0}?', pending.label)}
                                </span>
                                <div className="flex items-center gap-1 shrink-0">
                                  <button type="button" disabled={isBusy} onClick={() => setWtPending(null)} className="h-5 px-1.5 rounded-[4px] border border-[var(--border)] text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none">
                                    {t('common.cancel')}
                                  </button>
                                  <button
                                    type="button" disabled={isBusy} onClick={() => void handleConfirmWorktreeAction(wt, pending.kind)}
                                    className="h-5 px-1.5 rounded-[4px] text-[10px] font-medium hover:opacity-90 active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-opacity motion-reduce:transition-none inline-flex items-center gap-1"
                                    style={pending.kind === 'remove' ? { backgroundColor: 'var(--error)', color: 'var(--accent-fg)' } : { backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
                                  >
                                    {isBusy && <Loader2 size={9} className="animate-spin motion-reduce:animate-none" />}
                                    <span>{pending.kind === 'merge' ? tr('cwd.wt_merge', 'Merge') : tr('cwd.wt_remove', 'Remove')}</span>
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Recent directories */}
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-1 text-[10px] font-medium text-[var(--text-muted)]">
              <History size={10} /><span>{t('cwd.recent')}</span>
            </div>
            {recentCwds.length === 0 ? (
              <div className="text-[11px] text-[var(--text-muted)] py-1">{t('cwd.empty_recent')}</div>
            ) : (
              <div className="flex flex-col gap-0.5 max-h-[156px] overflow-y-auto">
                {recentCwds.slice(0, 6).map((dir) => {
                  const { name, parent } = splitNameAndParent(dir)
                  const isCurrent = !!activeCwd && samePath(dir, activeCwd)
                  return (
                    <button
                      key={dir} type="button" disabled={isStreaming || isCurrent} onClick={() => applyPath(dir)}
                      className={`w-full flex items-center justify-between gap-2 px-2 py-1 rounded-[5px] text-left transition-colors motion-reduce:transition-none active:scale-[0.99] disabled:opacity-40 disabled:cursor-default focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] ${
                        isCurrent ? 'bg-[var(--content-bg)] text-[var(--accent)] cursor-default' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--content-bg)] cursor-pointer'
                      }`}
                    >
                      <span className="flex items-center gap-1.5 min-w-0">
                        <Folder size={11} className="shrink-0 opacity-75" />
                        <span className="truncate font-mono text-[11px] font-medium">{name}</span>
                      </span>
                      <span className="truncate font-mono text-[10px] text-[var(--text-muted)] max-w-[190px]">{parent}</span>
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
