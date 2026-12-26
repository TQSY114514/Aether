// ─────────────────────────────────────────────────────────────────────────────
// app/src/components/workspace/WorkspaceQuickMenu.tsx
//
// Antigravity-style top-right Workspace Quick Menu popover rendered via portal.
// Provides live surface search / URL preview launch, primary workspace actions
// (Review, Open File, Terminal, Preview, Plugins), and live Subagents summary.
// Strictly theme-token compliant per docs/ui-design.md.
// ─────────────────────────────────────────────────────────────────────────────

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  AlertCircle, AlertTriangle, Ban, Bot, CheckCircle2, ChevronDown, ChevronRight,
  Eye, FileDiff, FolderOpen, LayoutDashboard, Loader2, Puzzle, Search, Terminal,
} from 'lucide-react'
import { useStore } from '@/store'
import { t } from '@/utils/i18n'
import {
  getSubagentApi, getSubagentStatusTone, isSubagentActive, mergeSubagentSources,
  type SubagentRecord,
} from './agentsHelpers'
import type { WorkspaceTab } from './workspaceState'

export interface WorkspaceQuickMenuProps {
  sessionId?: number | null
  changesCount?: number
  activeTab?: WorkspaceTab
  railOpen?: boolean
  onSelectTab: (tab: WorkspaceTab) => void
  onOpenAgents?: () => void
  onInspectSubagent?: (subagentId: string) => void
  className?: string
}

const tr = (key: string, fallback: string) => {
  const resolved = t(key)
  return resolved !== key ? resolved : fallback
}

function parsePreviewUrl(raw: string): URL | null {
  const trimmed = raw.trim()
  if (!/^https?:\/\//i.test(trimmed)) return null
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed : null
  } catch { return null }
}

const escapeAttr = (val: string) => val.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

function buildUrlPreviewHtml(url: string): string {
  const safe = escapeAttr(url)
  return `<!doctype html><html lang="en"><head><meta charset="utf-8" /><style>html,body{margin:0;height:100%;display:flex;flex-direction:column;font-family:sans-serif}header{padding:6px 10px;border-bottom:1px solid currentColor;font-size:12px;display:flex;justify-content:space-between;gap:8px;opacity:.9}header span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}iframe{flex:1;width:100%;border:0}</style></head><body><header><span>${safe}</span><a href="${safe}" target="_blank" rel="noopener noreferrer">Open</a></header><iframe src="${safe}" referrerpolicy="no-referrer" sandbox="allow-scripts allow-forms allow-same-origin"></iframe></body></html>`
}

function SubagentStatusIcon({ status }: { status: string }) {
  const tone = getSubagentStatusTone(status)
  if (tone === 'accent') return <Loader2 size={13} className="animate-spin motion-reduce:animate-none shrink-0" style={{ color: 'var(--accent)' }} />
  if (tone === 'warning') return <AlertTriangle size={13} className="shrink-0" style={{ color: 'var(--warning)' }} />
  if (tone === 'success') return <CheckCircle2 size={13} className="shrink-0" style={{ color: 'var(--success)' }} />
  if (tone === 'error') return <AlertCircle size={13} className="shrink-0" style={{ color: 'var(--error)' }} />
  return <Ban size={13} className="shrink-0" style={{ color: 'var(--text-muted)' }} />
}

const FOCUS_RING = 'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none'
const ITEM_BTN = `w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-[6px] text-left text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] active:scale-[0.99] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${FOCUS_RING}`
const COUNT_PILL = 'px-1.5 min-w-[18px] h-4 inline-flex items-center justify-center rounded-[4px] bg-[var(--bg-secondary)] border border-[var(--border)] text-[10px] font-mono tabular-nums'

export default function WorkspaceQuickMenu({
  sessionId, changesCount = 0, activeTab, railOpen = false,
  onSelectTab, onOpenAgents, onInspectSubagent, className = '',
}: WorkspaceQuickMenuProps) {
  const subagentsByMessage = useStore((s) => s.subagentsByMessage)
  const setCurrentView = useStore((s) => s.setCurrentView)

  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [ipcSubagents, setIpcSubagents] = useState<Array<Record<string, any>>>([])
  const [loadingSubs, setLoadingSubs] = useState(false)
  const [subsError, setSubsError] = useState<string | null>(null)
  const [coords, setCoords] = useState({ top: 52, left: 16 })

  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)

  const updatePosition = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect()
    if (!rect) return
    const width = 280
    setCoords({
      top: Math.min(rect.bottom + 6, Math.max(8, window.innerHeight - 120)),
      left: Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8)),
    })
  }, [])

  useLayoutEffect(() => {
    if (!open) return
    updatePosition()
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    return () => {
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
    }
  }, [open, updatePosition])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); setOpen(false); triggerRef.current?.focus() }
    }
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null
      if (target && !menuRef.current?.contains(target) && !triggerRef.current?.contains(target)) setOpen(false)
    }
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('mousedown', onPointerDown)
    requestAnimationFrame(() => inputRef.current?.focus())
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('mousedown', onPointerDown)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    if (sessionId == null) { setIpcSubagents([]); setLoadingSubs(false); setSubsError(null); return }
    const api = getSubagentApi()
    if (!api?.list) { setIpcSubagents([]); setLoadingSubs(false); setSubsError(null); return }
    setLoadingSubs(true)
    setSubsError(null)
    api.list({ parentSessionId: sessionId, includeCompleted: true })
      .then((rows) => { if (!cancelled) setIpcSubagents(Array.isArray(rows) ? rows : []) })
      .catch((err) => { if (!cancelled) setSubsError(err instanceof Error ? err.message : tr('workspace.subagents.load_failed', 'Failed to load subagents.')) })
      .finally(() => { if (!cancelled) setLoadingSubs(false) })
    return () => { cancelled = true }
  }, [open, sessionId])

  const mergedSubagents = useMemo<SubagentRecord[]>(() => mergeSubagentSources({
    ipcItems: ipcSubagents, storeByMessage: subagentsByMessage, liveDeltas: {}, activeSessionId: sessionId ?? null, filterScope: 'current',
  }), [ipcSubagents, subagentsByMessage, sessionId])

  const closeMenu = useCallback(() => { setOpen(false); setQuery('') }, [])
  const parsedUrl = useMemo(() => parsePreviewUrl(query), [query])
  const needle = query.trim().toLowerCase()

  const surfaces = useMemo(() => ([
    {
      id: 'overview', label: tr('workspace.overview.title', 'Overview'),
      icon: <LayoutDashboard size={14} className="shrink-0" style={{ color: 'var(--accent)' }} />,
      active: railOpen && activeTab === 'overview',
      badge: null,
      onClick: () => { onSelectTab('overview'); closeMenu() },
    },
    {
      id: 'review', label: tr('workspace.quick.review', 'Review'),
      icon: <FileDiff size={14} className="shrink-0" style={{ color: 'var(--text-secondary)' }} />,
      active: railOpen && activeTab === 'changes',
      badge: changesCount > 0 ? <span className={`${COUNT_PILL} text-[var(--text-primary)]`}>{changesCount}</span> : null,
      onClick: () => { onSelectTab('changes'); closeMenu() },
    },
    {
      id: 'open-file', label: tr('workspace.quick.open_file', 'Open File'),
      icon: <FolderOpen size={14} className="shrink-0" style={{ color: 'var(--text-secondary)' }} />,
      active: railOpen && activeTab === 'files', badge: null,
      onClick: () => { onSelectTab('files'); closeMenu() },
    },
    {
      id: 'terminal', label: tr('workspace.quick.terminal', 'Terminal'),
      icon: <Terminal size={14} className="shrink-0" style={{ color: 'var(--text-secondary)' }} />,
      active: railOpen && activeTab === 'terminal',
      badge: <span className="text-[10px] font-mono text-[var(--text-muted)]">Ctrl+J</span>,
      onClick: () => { onSelectTab('terminal'); closeMenu() },
    },
    {
      id: 'preview', label: tr('workspace.quick.preview', 'Preview'),
      icon: <Eye size={14} className="shrink-0" style={{ color: 'var(--text-secondary)' }} />,
      active: railOpen && activeTab === 'preview', badge: null,
      onClick: () => { onSelectTab('preview'); closeMenu() },
    },
    {
      id: 'plugins', label: tr('workspace.quick.plugins', 'Plugins'),
      icon: <Puzzle size={14} className="shrink-0" style={{ color: 'var(--text-secondary)' }} />,
      active: false, badge: <ChevronRight size={13} className="shrink-0 text-[var(--text-muted)]" />,
      onClick: () => { setCurrentView('skills'); closeMenu() },
    },
  ]), [railOpen, activeTab, changesCount, onSelectTab, setCurrentView, closeMenu])

  const filteredSurfaces = useMemo(
    () => (needle ? surfaces.filter((s) => s.label.toLowerCase().includes(needle) || s.id.includes(needle)) : surfaces),
    [surfaces, needle]
  )
  const filteredSubagents = useMemo(() => {
    const base = needle
      ? mergedSubagents.filter((s) => s.name.toLowerCase().includes(needle) || (s.task || '').toLowerCase().includes(needle) || (s.role || '').toLowerCase().includes(needle))
      : mergedSubagents
    return base.slice(0, 5)
  }, [mergedSubagents, needle])
  const runningCount = useMemo(() => mergedSubagents.filter((s) => isSubagentActive(s.status)).length, [mergedSubagents])

  const handleLaunchUrl = useCallback(() => {
    if (!parsedUrl) return
    window.dispatchEvent(new CustomEvent('aether:preview-artifact', {
      detail: { kind: 'html', title: parsedUrl.host || parsedUrl.href, content: buildUrlPreviewHtml(parsedUrl.href) },
    }))
    closeMenu()
  }, [parsedUrl, closeMenu])

  const handleInputKeyDown = useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return
    if (parsedUrl) { e.preventDefault(); handleLaunchUrl() }
    else if (filteredSurfaces.length > 0) { e.preventDefault(); filteredSurfaces[0].onClick() }
  }, [parsedUrl, handleLaunchUrl, filteredSurfaces])

  const handleInspect = useCallback((id: string) => {
    if (onInspectSubagent) onInspectSubagent(id)
    else window.dispatchEvent(new CustomEvent('aether:inspect-subagent', { detail: { subagentId: id } }))
    closeMenu()
  }, [onInspectSubagent, closeMenu])

  const handleSeeAll = useCallback(() => {
    if (onOpenAgents) onOpenAgents()
    else onSelectTab('agents')
    closeMenu()
  }, [onOpenAgents, onSelectTab, closeMenu])

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={tr('workspace.quick.menu_label', 'Workspace quick menu')}
        title={tr('workspace.quick.menu_label', 'Workspace quick menu')}
        className={`h-7 px-2 inline-flex items-center gap-1 rounded-[6px] border text-[11px] font-medium hover:bg-[var(--bg-secondary)] active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shrink-0 ${FOCUS_RING} ${className}`}
        style={open
          ? { backgroundColor: 'var(--accent)', borderColor: 'var(--accent)', color: 'var(--accent-fg)' }
          : { backgroundColor: 'var(--content-bg)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
      >
        <Terminal size={12} className="shrink-0" style={{ color: open ? 'currentColor' : 'var(--accent)' }} />
        <ChevronDown size={11} className="shrink-0 opacity-70" />
      </button>

      {open && createPortal(
        <div
          ref={menuRef}
          role="menu"
          aria-label={tr('workspace.quick.menu_label', 'Workspace quick menu')}
          className="fixed z-[900] w-[280px] rounded-[12px] border border-[var(--border)] bg-[var(--bg-primary)] text-[var(--text-primary)] shadow-md overflow-hidden"
          style={{ top: coords.top, left: coords.left }}
        >
          <div className="p-2 border-b border-[var(--border)] bg-[var(--bg-secondary)]">
            <div className="relative flex items-center">
              <Search size={12} className="absolute left-2.5 text-[var(--text-muted)] pointer-events-none" />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={handleInputKeyDown}
                placeholder={tr('workspace.quick.search_placeholder', 'Search or enter a URL')}
                aria-label={tr('workspace.quick.search_placeholder', 'Search or enter a URL')}
                className={`w-full h-7 pl-7 pr-2 rounded-[6px] border border-[var(--border)] bg-[var(--bg-primary)] text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] ${FOCUS_RING}`}
              />
            </div>
            {parsedUrl && (
              <button type="button" onClick={handleLaunchUrl} className={`mt-1.5 w-full flex items-center justify-between gap-2 px-2 py-1 rounded-[6px] border border-[var(--border)] bg-[var(--bg-primary)] text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] active:scale-[0.99] cursor-pointer ${FOCUS_RING}`}>
                <span className="truncate font-mono">{parsedUrl.href}</span>
                <span className="text-[10px] font-medium shrink-0" style={{ color: 'var(--accent)' }}>{tr('workspace.quick.open_url', 'Preview')}</span>
              </button>
            )}
          </div>

          <div className="p-1.5 space-y-0.5">
            {filteredSurfaces.length > 0 ? filteredSurfaces.map((item) => (
              <button key={item.id} type="button" role="menuitem" onClick={item.onClick} className={ITEM_BTN} style={item.active ? { backgroundColor: 'var(--bg-secondary)', color: 'var(--accent)' } : undefined}>
                <span className="flex items-center gap-2 min-w-0">{item.icon}<span className="truncate">{item.label}</span></span>
                {item.badge}
              </button>
            )) : !parsedUrl && (
              <div className="px-2.5 py-2 text-[11px] text-[var(--text-muted)]">{tr('workspace.quick.no_match', 'No matching workspace actions.')}</div>
            )}
          </div>

          <div className="border-t border-[var(--border)] p-1.5">
            <div className="flex items-center justify-between px-2.5 py-1">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)]">
                <Bot size={12} className="shrink-0" />
                <span>{tr('workspace.quick.subagents', 'Subagents')}</span>
              </span>
              <span className={`${COUNT_PILL} text-[var(--text-secondary)]`}>{runningCount > 0 ? runningCount : mergedSubagents.length}</span>
            </div>

            {loadingSubs && mergedSubagents.length === 0 ? (
              <div className="px-2.5 py-2 text-[11px] text-[var(--text-muted)] flex items-center gap-1.5">
                <Loader2 size={11} className="animate-spin motion-reduce:animate-none" />
                <span>{tr('common.loading', 'Loading...')}</span>
              </div>
            ) : subsError && mergedSubagents.length === 0 ? (
              <div className="px-2.5 py-2 text-[11px]" style={{ color: 'var(--error)' }}>{subsError}</div>
            ) : filteredSubagents.length === 0 ? (
              <div className="px-2.5 py-2 text-[11px] text-[var(--text-muted)]">{tr('workspace.quick.no_subagents', 'No recent subagents in this session.')}</div>
            ) : (
              <div className="space-y-0.5 max-h-[180px] overflow-y-auto overscroll-contain">
                {filteredSubagents.map((sub) => (
                  <button key={sub.id} type="button" role="menuitem" onClick={() => handleInspect(sub.id)} className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-[6px] text-left hover:bg-[var(--bg-secondary)] active:scale-[0.99] cursor-pointer ${FOCUS_RING}`}>
                    <SubagentStatusIcon status={sub.status} />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[11.5px] font-medium text-[var(--text-primary)] truncate">{sub.name}</span>
                      {sub.task && <span className="block text-[10.5px] text-[var(--text-muted)] truncate">{sub.task}</span>}
                    </span>
                  </button>
                ))}
              </div>
            )}

            <button type="button" role="menuitem" onClick={handleSeeAll} className={`mt-1 w-full px-2.5 py-1.5 rounded-[6px] text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] active:scale-[0.99] cursor-pointer text-left ${FOCUS_RING}`}>
              {tr('workspace.quick.see_all', 'See all')}
            </button>
          </div>
        </div>,
        document.body
      )}
    </>
  )
}
